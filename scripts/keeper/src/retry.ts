import { systemClock, type Clock } from "./domain.ts";
import { KeeperError } from "./errors.ts";

export interface RetryPolicy {
  /** Total operation invocations, including the initial attempt. */
  readonly maxAttempts: number;
  /** Delay after the first failed attempt, before jitter. */
  readonly initialDelayMs: number;
  /** Upper bound applied before jitter. */
  readonly maxDelayMs: number;
  /** 20_000 means each unjittered delay is twice the previous delay. */
  readonly multiplierBps: number;
  /**
   * Downward jitter window. 2_000 samples 80%-100% of the unjittered delay;
   * 10_000 is full jitter from zero to the unjittered delay.
   */
  readonly jitterBps: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 6,
  initialDelayMs: 1_000,
  maxDelayMs: 30_000,
  multiplierBps: 20_000,
  jitterBps: 2_000,
};

export interface RetryEvent {
  readonly error: unknown;
  readonly failedAttempt: number;
  readonly nextAttempt: number;
  readonly maxAttempts: number;
  readonly delayMs: number;
}

export interface RetryOptions {
  readonly policy?: Partial<RetryPolicy>;
  readonly clock?: Clock;
  readonly random?: () => number;
  readonly signal?: AbortSignal;
  readonly shouldRetry?: (error: unknown, failedAttempt: number) => boolean;
  readonly onRetry?: (event: RetryEvent) => void | Promise<void>;
}

export class RetryAbortedError extends Error {
  constructor(message = "retry aborted", options?: ErrorOptions) {
    super(message, options);
    this.name = "RetryAbortedError";
  }
}

function assertSafeInteger(value: number, field: string, minimum: number): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${field} must be a safe integer >= ${minimum}`);
  }
}

export function normalizeRetryPolicy(policy: Partial<RetryPolicy> = {}): RetryPolicy {
  const normalized: RetryPolicy = {
    maxAttempts: policy.maxAttempts ?? DEFAULT_RETRY_POLICY.maxAttempts,
    initialDelayMs: policy.initialDelayMs ?? DEFAULT_RETRY_POLICY.initialDelayMs,
    maxDelayMs: policy.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs,
    multiplierBps: policy.multiplierBps ?? DEFAULT_RETRY_POLICY.multiplierBps,
    jitterBps: policy.jitterBps ?? DEFAULT_RETRY_POLICY.jitterBps,
  };

  assertSafeInteger(normalized.maxAttempts, "maxAttempts", 1);
  assertSafeInteger(normalized.initialDelayMs, "initialDelayMs", 0);
  assertSafeInteger(normalized.maxDelayMs, "maxDelayMs", 0);
  assertSafeInteger(normalized.multiplierBps, "multiplierBps", 10_000);
  assertSafeInteger(normalized.jitterBps, "jitterBps", 0);
  if (normalized.maxDelayMs < normalized.initialDelayMs) {
    throw new RangeError("maxDelayMs must be greater than or equal to initialDelayMs");
  }
  if (normalized.jitterBps > 10_000) {
    throw new RangeError("jitterBps must be less than or equal to 10000");
  }

  return normalized;
}

/**
 * Returns a capped exponential delay for a one-indexed failed attempt.
 *
 * With a 20_000 bps multiplier and no jitter, failures 1, 2, 3 yield the
 * initial delay, 2*initial, 4*initial. A jitter value of 10_000 bps samples
 * uniformly from the inclusive integer range [0, cappedDelay].
 */
export function calculateBackoffMs(
  failedAttempt: number,
  policy: RetryPolicy | Partial<RetryPolicy> = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random,
): number {
  assertSafeInteger(failedAttempt, "failedAttempt", 1);
  const normalized = normalizeRetryPolicy(policy);
  const maxDelay = BigInt(normalized.maxDelayMs);
  const multiplier = BigInt(normalized.multiplierBps);
  let unjitteredDelay = BigInt(normalized.initialDelayMs);
  for (let step = 1; step < failedAttempt && unjitteredDelay < maxDelay; step += 1) {
    // Round up so a multiplier greater than one always progresses at small
    // millisecond values.
    unjitteredDelay = (unjitteredDelay * multiplier + 9_999n) / 10_000n;
  }
  const cappedDelay = Number(unjitteredDelay > maxDelay ? maxDelay : unjitteredDelay);

  if (normalized.jitterBps === 0 || cappedDelay === 0) {
    return cappedDelay;
  }

  const sample = random();
  if (!Number.isFinite(sample) || sample < 0 || sample >= 1) {
    throw new RangeError("retry random source must return a finite value in [0, 1)");
  }
  const jitterWindow = Math.floor((cappedDelay * normalized.jitterBps) / 10_000);
  const minimumDelay = cappedDelay - jitterWindow;
  return minimumDelay + Math.floor(sample * (jitterWindow + 1));
}

/** Unknown failures are fail-closed unless a caller provides another classifier. */
export function isRetryableKeeperError(error: unknown): boolean {
  return error instanceof KeeperError && error.retryable;
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted !== true) {
    return;
  }
  if (signal.reason instanceof Error) {
    throw signal.reason;
  }
  throw new RetryAbortedError();
}

/**
 * Executes an operation with bounded exponential backoff.
 *
 * `maxAttempts` counts the initial invocation. The original final error is
 * rethrown so retrying never erases its failure classification.
 */
export async function withRetry<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const policy = normalizeRetryPolicy(options.policy);
  const clock = options.clock ?? systemClock;
  const random = options.random ?? Math.random;
  const shouldRetry = options.shouldRetry ?? isRetryableKeeperError;

  for (let attempt = 1; attempt <= policy.maxAttempts; attempt += 1) {
    throwIfAborted(options.signal);
    try {
      return await operation(attempt);
    } catch (error) {
      const exhausted = attempt >= policy.maxAttempts;
      if (exhausted || !shouldRetry(error, attempt)) {
        throw error;
      }

      const delayMs = calculateBackoffMs(attempt, policy, random);
      if (options.onRetry !== undefined) {
        await options.onRetry({
          error,
          failedAttempt: attempt,
          nextAttempt: attempt + 1,
          maxAttempts: policy.maxAttempts,
          delayMs,
        });
      }

      throwIfAborted(options.signal);
      if (delayMs > 0) {
        await clock.sleep(delayMs, options.signal);
      }
    }
  }

  // The loop always returns or throws. Keeping a hard failure here protects the
  // invariant if its bounds are changed during future maintenance.
  throw new Error("retry loop exited unexpectedly");
}

export { withRetry as retry };
