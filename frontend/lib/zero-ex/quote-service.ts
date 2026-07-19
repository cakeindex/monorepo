import { z } from "zod";

import type { RuntimeConfig, SupportedSellToken } from "./config";
import { HYPEREVM_CHAIN_ID } from "./constants";
import { OnboardingError } from "./errors";
import {
  normalizeAndValidateQuote,
  upstreamSettlerCandidates,
} from "./policy";
import type { RegistryReader } from "./registry";
import {
  upstreamSwapResponseSchema,
  type QuoteRequest,
  type RequestEnvelope,
  type ZeroExQuoteEnvelope,
} from "./schemas";

const ZERO_EX_API_BASE = "https://api.0x.org";
const MAX_UPSTREAM_BODY_BYTES = 1_048_576;

const upstreamErrorSchema = z
  .object({
    code: z.string().max(80).optional(),
    reason: z.string().max(80).optional(),
    name: z.string().max(80).optional(),
    message: z.string().max(256).optional(),
    data: z
      .object({
        reason: z.string().max(80).optional(),
      })
      .passthrough()
      .optional(),
  })
  .strip();

export interface QuoteServiceDependencies {
  config: RuntimeConfig;
  registry: RegistryReader;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function parseRetryAfter(response: Response): number {
  const parsed = Number.parseInt(response.headers.get("retry-after") ?? "", 10);
  return Number.isFinite(parsed) && parsed >= 1 && parsed <= 60 ? parsed : 2;
}

async function readBoundedText(
  response: Response,
  maximumBytes: number,
): Promise<string | null> {
  const declaredLength = Number.parseInt(
    response.headers.get("content-length") ?? "0",
    10,
  );
  if (Number.isFinite(declaredLength) && declaredLength > maximumBytes) {
    return null;
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let byteLength = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      byteLength += chunk.value.byteLength;
      if (byteLength > maximumBytes) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

async function parseUpstreamError(response: Response): Promise<never> {
  const retryAfterSeconds = parseRetryAfter(response);
  if (response.status === 429) {
    throw new OnboardingError(
      "UPSTREAM_RATE_LIMITED",
      "0x is temporarily rate limited. Wait briefly, then refresh the quote.",
      { status: 429, retryAfterSeconds },
    );
  }

  let parsedError: z.infer<typeof upstreamErrorSchema> | undefined;
  try {
    const text = await readBoundedText(response, 16_384);
    if (text !== null) {
      const parsed = upstreamErrorSchema.safeParse(JSON.parse(text) as unknown);
      if (parsed.success) parsedError = parsed.data;
    }
  } catch {
    // Only stable, locally-authored errors are returned to the browser.
  }

  const reason =
    parsedError?.data?.reason ??
    parsedError?.reason ??
    parsedError?.code ??
    parsedError?.name;
  if (
    reason === "TOKEN_NOT_SUPPORTED" ||
    reason === "BUY_TOKEN_NOT_AUTHORIZED_FOR_TRADE" ||
    reason === "SELL_TOKEN_NOT_AUTHORIZED_FOR_TRADE"
  ) {
    throw new OnboardingError(
      "UNSUPPORTED_TOKEN",
      "0x does not currently support this token on HyperEVM.",
      { status: 422 },
    );
  }
  if (response.status === 400 || response.status === 422) {
    throw new OnboardingError(
      "UPSTREAM_ERROR",
      "0x could not build this route. Check the amount and try again.",
      { status: 422 },
    );
  }

  throw new OnboardingError(
    "UPSTREAM_ERROR",
    "The 0x quote service is temporarily unavailable.",
    { status: 502 },
  );
}

export async function fetchZeroExQuote(
  request: QuoteRequest,
  token: SupportedSellToken,
  dependencies: QuoteServiceDependencies,
): Promise<ZeroExQuoteEnvelope> {
  const { config, registry } = dependencies;
  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const requestEnvelope: RequestEnvelope = {
    chainId: HYPEREVM_CHAIN_ID,
    taker: request.taker,
    recipient: request.taker,
    sellToken: request.sellToken,
    buyToken: config.deployment.canonicalUsdc.address,
    sellAmount: request.sellAmount,
    slippageBps: request.slippageBps,
  };

  const params = new URLSearchParams({
    chainId: String(HYPEREVM_CHAIN_ID),
    taker: request.taker,
    recipient: request.taker,
    sellToken: request.sellToken,
    buyToken: config.deployment.canonicalUsdc.address,
    sellAmount: request.sellAmount,
    slippageBps: String(request.slippageBps),
  });
  const endpoint = `/swap/allowance-holder/${request.kind}`;

  let response: Response;
  try {
    response = await fetchImpl(`${ZERO_EX_API_BASE}${endpoint}?${params}`, {
      method: "GET",
      headers: {
        "0x-api-key": config.apiKey,
        "0x-version": "v2",
        accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    const isTimeout = error instanceof DOMException && error.name === "TimeoutError";
    throw new OnboardingError(
      "NETWORK_ERROR",
      isTimeout
        ? "The 0x quote request timed out. Retry when the network is stable."
        : "Could not reach 0x. Check the connection and retry.",
      { cause: error, status: isTimeout ? 504 : 502 },
    );
  }

  if (!response.ok) {
    return parseUpstreamError(response);
  }

  const rawText = await readBoundedText(response, MAX_UPSTREAM_BODY_BYTES);
  if (rawText === null) {
    throw new OnboardingError(
      "MALFORMED_UPSTREAM_RESPONSE",
      "0x returned an oversized quote response.",
      { status: 502 },
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(rawText) as unknown;
  } catch (error) {
    throw new OnboardingError(
      "MALFORMED_UPSTREAM_RESPONSE",
      "0x returned malformed quote data.",
      { cause: error, status: 502 },
    );
  }

  const parsed = upstreamSwapResponseSchema.safeParse(json);
  if (!parsed.success) {
    throw new OnboardingError(
      "MALFORMED_UPSTREAM_RESPONSE",
      "0x returned quote data that failed schema validation.",
      { status: 502 },
    );
  }

  // The local quote lifetime starts when the 0x response is received, not
  // after the subsequent on-chain Settler verification finishes.
  const receivedAt = dependencies.now?.() ?? new Date();

  const genuineSettlers =
    request.kind === "quote" && parsed.data.liquidityAvailable
      ? await registry.readGenuineSettlers(
          upstreamSettlerCandidates(parsed.data, token),
        )
      : undefined;

  return normalizeAndValidateQuote({
    kind: request.kind,
    response: parsed.data,
    request: requestEnvelope,
    token,
    quoteTtlSeconds: config.onboarding.quoteTtlSeconds,
    now: receivedAt,
    genuineSettlers,
  });
}
