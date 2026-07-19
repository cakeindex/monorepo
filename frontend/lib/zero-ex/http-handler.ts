import type { Address } from "viem";

import {
  findSupportedSellToken,
  type RuntimeConfig,
  type RuntimeEnvironment,
} from "./config";
import { asOnboardingError, OnboardingError, publicErrorBody } from "./errors";
import { fetchZeroExQuote } from "./quote-service";
import type { RegistryReader } from "./registry";
import { quoteRequestSchema } from "./schemas";

const MAX_REQUEST_BODY_BYTES = 4_096;

export interface QuoteRateLimiter {
  limit(scope: "ip" | "taker", key: string): Promise<boolean>;
}

export interface QuoteHttpHandlerDependencies {
  loadConfig(env: RuntimeEnvironment): RuntimeConfig;
  env: RuntimeEnvironment;
  rateLimiter: QuoteRateLimiter;
  createRegistry(config: RuntimeConfig): RegistryReader;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

function jsonResponse(
  body: unknown,
  status: number,
  retryAfterSeconds?: number,
): Response {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, max-age=0",
    pragma: "no-cache",
    "x-content-type-options": "nosniff",
  });
  if (retryAfterSeconds !== undefined) {
    headers.set("retry-after", String(retryAfterSeconds));
  }
  return new Response(JSON.stringify(body), { status, headers });
}

function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  let parsedOrigin: string;
  try {
    parsedOrigin = origin ? new URL(origin).origin : "";
  } catch {
    parsedOrigin = "";
  }

  if (
    !origin ||
    parsedOrigin !== new URL(request.url).origin ||
    (site !== null && site !== "same-origin")
  ) {
    throw new OnboardingError(
      "ORIGIN_FORBIDDEN",
      "Quote requests must come from this application.",
      { status: 403 },
    );
  }
}

async function parseRequestBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new OnboardingError(
      "INVALID_REQUEST",
      "Quote requests must use application/json.",
      { status: 415 },
    );
  }

  const declaredLength = Number.parseInt(
    request.headers.get("content-length") ?? "0",
    10,
  );
  if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) {
    throw new OnboardingError("INVALID_REQUEST", "Quote request is too large.", {
      status: 413,
    });
  }

  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let byteLength = 0;
  let text = "";
  if (reader) {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        byteLength += chunk.value.byteLength;
        if (byteLength > MAX_REQUEST_BODY_BYTES) {
          await reader.cancel();
          throw new OnboardingError(
            "INVALID_REQUEST",
            "Quote request is too large.",
            { status: 413 },
          );
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new OnboardingError("INVALID_REQUEST", "Quote request is not valid JSON.", {
      status: 400,
    });
  }
}

function assertRequestPolicy(
  config: RuntimeConfig,
  request: {
    sellToken: Address;
    sellAmount: string;
    slippageBps: number;
  },
) {
  if (!config.onboarding.enabled) {
    throw new OnboardingError(
      "CONFIGURATION_ERROR",
      "Token onboarding is currently disabled.",
      { status: 503 },
    );
  }
  if (
    request.slippageBps < config.onboarding.slippageBps.min ||
    request.slippageBps > config.onboarding.slippageBps.max
  ) {
    throw new OnboardingError(
      "INVALID_REQUEST",
      "Slippage is outside the configured safety range.",
      { status: 422 },
    );
  }

  const token = findSupportedSellToken(config, request.sellToken);
  if (!token) {
    throw new OnboardingError(
      "UNSUPPORTED_TOKEN",
      "This sell token is not on the HyperEVM onboarding allowlist.",
      { status: 422 },
    );
  }
  const amount = BigInt(request.sellAmount);
  if (
    amount < BigInt(token.minSellAmount) ||
    amount > BigInt(token.maxSellAmount)
  ) {
    throw new OnboardingError(
      "INVALID_REQUEST",
      "Sell amount is outside the configured token limits.",
      { status: 422 },
    );
  }
  return token;
}

export function createQuoteHttpHandler(dependencies: QuoteHttpHandlerDependencies) {
  return async function handleQuoteRequest(request: Request): Promise<Response> {
    try {
      assertSameOrigin(request);

      const ip = request.headers.get("cf-connecting-ip") ?? "local-development";
      if (!(await dependencies.rateLimiter.limit("ip", ip))) {
        throw new OnboardingError(
          "RATE_LIMITED",
          "Too many quote requests from this connection. Retry in one minute.",
          { status: 429, retryAfterSeconds: 60 },
        );
      }

      const rawBody = await parseRequestBody(request);
      const parsed = quoteRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        throw new OnboardingError(
          "INVALID_REQUEST",
          "Quote request failed schema validation.",
          { status: 400 },
        );
      }

      if (!(await dependencies.rateLimiter.limit("taker", parsed.data.taker))) {
        throw new OnboardingError(
          "RATE_LIMITED",
          "This wallet requested too many quotes. Retry in one minute.",
          { status: 429, retryAfterSeconds: 60 },
        );
      }

      let config: RuntimeConfig;
      try {
        config = dependencies.loadConfig(dependencies.env);
      } catch (error) {
        throw new OnboardingError(
          "CONFIGURATION_ERROR",
          "Token onboarding is not configured for this deployment.",
          { cause: error, status: 503 },
        );
      }

      const token = assertRequestPolicy(config, parsed.data);
      const envelope = await fetchZeroExQuote(parsed.data, token, {
        config,
        registry: dependencies.createRegistry(config),
        fetchImpl: dependencies.fetchImpl,
        now: dependencies.now,
      });
      return jsonResponse(envelope, 200);
    } catch (error) {
      const onboardingError = asOnboardingError(error);
      return jsonResponse(
        publicErrorBody(onboardingError),
        onboardingError.status,
        onboardingError.retryAfterSeconds,
      );
    }
  };
}
