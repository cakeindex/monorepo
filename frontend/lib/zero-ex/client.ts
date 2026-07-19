import { z } from "zod";

import { onboardingErrorCodes, OnboardingError } from "./errors";
import {
  zeroExQuoteEnvelopeSchema,
  type QuoteRequest,
  type ZeroExQuoteEnvelope,
} from "./schemas";

const errorResponseSchema = z
  .object({
    error: z
      .object({
        code: z.enum(onboardingErrorCodes),
        message: z.string().min(1).max(240),
        retryAfterSeconds: z.number().int().positive().max(300).optional(),
      })
      .strict(),
  })
  .strict();

export async function requestZeroExQuote(
  request: QuoteRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<ZeroExQuoteEnvelope> {
  let response: Response;
  try {
    response = await fetchImpl("/api/zero-ex/quote", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      cache: "no-store",
      credentials: "same-origin",
    });
  } catch (error) {
    throw new OnboardingError(
      "NETWORK_ERROR",
      "Could not reach the quote endpoint. Check your connection and retry.",
      { cause: error },
    );
  }

  let json: unknown;
  try {
    const text = await response.text();
    if (text.length > 1_048_576) throw new Error("Oversized response");
    json = JSON.parse(text) as unknown;
  } catch (error) {
    throw new OnboardingError(
      "MALFORMED_UPSTREAM_RESPONSE",
      "The quote endpoint returned malformed data. Refresh and retry.",
      { cause: error },
    );
  }

  if (!response.ok) {
    const parsedError = errorResponseSchema.safeParse(json);
    if (parsedError.success) {
      throw new OnboardingError(
        parsedError.data.error.code,
        parsedError.data.error.message,
        {
          status: response.status,
          retryAfterSeconds: parsedError.data.error.retryAfterSeconds,
        },
      );
    }
    throw new OnboardingError(
      response.status === 429 ? "RATE_LIMITED" : "UPSTREAM_ERROR",
      response.status === 429
        ? "Quote requests are rate limited. Wait briefly, then retry."
        : "The quote endpoint is temporarily unavailable.",
      { status: response.status },
    );
  }

  const parsed = zeroExQuoteEnvelopeSchema.safeParse(json);
  if (!parsed.success) {
    throw new OnboardingError(
      "MALFORMED_UPSTREAM_RESPONSE",
      "The quote endpoint returned data that failed validation.",
    );
  }
  return parsed.data;
}
