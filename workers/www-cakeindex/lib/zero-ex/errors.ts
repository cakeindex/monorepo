export const onboardingErrorCodes = [
  "ACCOUNT_CHANGED",
  "ALLOWANCE_CHANGED",
  "ALLOWANCE_FAILED",
  "CONFIGURATION_ERROR",
  "DEPOSIT_FAILED",
  "INSUFFICIENT_BALANCE",
  "INSUFFICIENT_GAS_RESERVE",
  "INSUFFICIENT_LIQUIDITY",
  "INVALID_QUOTE",
  "INVALID_REQUEST",
  "MALFORMED_UPSTREAM_RESPONSE",
  "NETWORK_ERROR",
  "ORIGIN_FORBIDDEN",
  "QUOTE_EXPIRED",
  "RATE_LIMITED",
  "RPC_ERROR",
  "SIMULATION_INCOMPLETE",
  "SWAP_FAILED",
  "SWAP_OUTPUT_NOT_OBSERVED",
  "TAXED_TOKEN",
  "TRANSACTION_CANCELLED",
  "TRANSACTION_REPLACED",
  "TRANSACTION_REVERTED",
  "UNSUPPORTED_TOKEN",
  "UPSTREAM_ERROR",
  "UPSTREAM_RATE_LIMITED",
  "WRONG_NETWORK",
] as const;

export type OnboardingErrorCode = (typeof onboardingErrorCodes)[number];

export class OnboardingError extends Error {
  readonly code: OnboardingErrorCode;
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(
    code: OnboardingErrorCode,
    message: string,
    options: { cause?: unknown; status?: number; retryAfterSeconds?: number } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "OnboardingError";
    this.code = code;
    this.status = options.status ?? 400;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export interface PublicErrorBody {
  error: {
    code: OnboardingErrorCode;
    message: string;
    retryAfterSeconds?: number;
  };
}

export function publicErrorBody(error: OnboardingError): PublicErrorBody {
  return {
    error: {
      code: error.code,
      message: error.message,
      ...(error.retryAfterSeconds === undefined
        ? {}
        : { retryAfterSeconds: error.retryAfterSeconds }),
    },
  };
}

export function asOnboardingError(error: unknown): OnboardingError {
  if (error instanceof OnboardingError) {
    return error;
  }

  return new OnboardingError(
    "NETWORK_ERROR",
    "The request could not be completed. Check your connection and retry.",
    { cause: error, status: 502 },
  );
}
