import { describe, expect, test } from "bun:test";

import type { Clock } from "../src/domain.ts";
import { KeeperError } from "../src/errors.ts";
import {
  calculateBackoffMs,
  isRetryableKeeperError,
  normalizeRetryPolicy,
  RetryAbortedError,
  withRetry,
} from "../src/retry.ts";

class FakeClock implements Clock {
  readonly sleeps: number[] = [];
  private timeMs = 0;

  nowMs(): number {
    return this.timeMs;
  }

  async sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted === true) {
      throw signal.reason instanceof Error ? signal.reason : new RetryAbortedError();
    }
    this.sleeps.push(ms);
    this.timeMs += ms;
  }
}

describe("retry", () => {
  test("uses capped exponential backoff and succeeds without another delay", async () => {
    const clock = new FakeClock();
    const retryEvents: number[] = [];
    const transient = new KeeperError("temporary RPC outage", "rpc_failure", true);
    let calls = 0;

    const result = await withRetry(
      async (attempt) => {
        calls += 1;
        if (attempt < 4) {
          throw transient;
        }
        return "verified";
      },
      {
        clock,
        policy: {
          maxAttempts: 5,
          initialDelayMs: 100,
          maxDelayMs: 250,
          multiplierBps: 20_000,
          jitterBps: 0,
        },
        onRetry: ({ delayMs }) => {
          retryEvents.push(delayMs);
        },
      },
    );

    expect(result).toBe("verified");
    expect(calls).toBe(4);
    expect(clock.sleeps).toEqual([100, 200, 250]);
    expect(retryEvents).toEqual(clock.sleeps);
  });

  test("rethrows the original retryable error after the final attempt", async () => {
    const clock = new FakeClock();
    const transient = new KeeperError("still offline", "rpc_failure", true);
    let calls = 0;
    let caught: unknown;

    try {
      await withRetry(
        async () => {
          calls += 1;
          throw transient;
        },
        {
          clock,
          policy: {
            maxAttempts: 3,
            initialDelayMs: 10,
            maxDelayMs: 100,
            multiplierBps: 20_000,
            jitterBps: 0,
          },
        },
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBe(transient);
    expect(calls).toBe(3);
    expect(clock.sleeps).toEqual([10, 20]);
  });

  test("fails closed for deterministic and unclassified errors", async () => {
    const clock = new FakeClock();
    const deterministic = new KeeperError("stale plan", "plan_stale", false);
    let deterministicCalls = 0;

    await expect(
      withRetry(
        async () => {
          deterministicCalls += 1;
          throw deterministic;
        },
        { clock },
      ),
    ).rejects.toBe(deterministic);
    expect(deterministicCalls).toBe(1);

    const unknown = new Error("not classified");
    let unknownCalls = 0;
    await expect(
      withRetry(
        async () => {
          unknownCalls += 1;
          throw unknown;
        },
        { clock },
      ),
    ).rejects.toBe(unknown);
    expect(unknownCalls).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  test("allows an explicit classifier for already-sanitized transport errors", async () => {
    const clock = new FakeClock();
    let calls = 0;

    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls === 1) {
          throw new TypeError("fetch failed");
        }
        return 42;
      },
      {
        clock,
        shouldRetry: (error) => error instanceof TypeError,
        policy: {
          maxAttempts: 2,
          initialDelayMs: 5,
          maxDelayMs: 5,
          multiplierBps: 20_000,
          jitterBps: 0,
        },
      },
    );

    expect(result).toBe(42);
    expect(clock.sleeps).toEqual([5]);
  });

  test("calculates deterministic full-jitter boundaries", () => {
    const policy = {
      maxAttempts: 5,
      initialDelayMs: 100,
      maxDelayMs: 1_000,
      multiplierBps: 20_000,
      jitterBps: 10_000,
    };

    expect(calculateBackoffMs(1, policy, () => 0)).toBe(0);
    expect(calculateBackoffMs(1, policy, () => 0.999_999)).toBe(100);
    expect(calculateBackoffMs(4, policy, () => 0.5)).toBe(400);
    expect(calculateBackoffMs(20, policy, () => 0.999_999)).toBe(1_000);
    expect(() => calculateBackoffMs(1, policy, () => 1)).toThrow(RangeError);
  });

  test("honors configurable multipliers and bounded proportional jitter", () => {
    const policy = {
      maxAttempts: 5,
      initialDelayMs: 100,
      maxDelayMs: 1_000,
      multiplierBps: 15_000,
      jitterBps: 2_000,
    };

    // Unjittered third delay is 225ms. A 20% downward window is 45ms.
    expect(calculateBackoffMs(3, policy, () => 0)).toBe(180);
    expect(calculateBackoffMs(3, policy, () => 0.999_999)).toBe(225);
  });

  test("stops before sleeping when aborted by the retry hook", async () => {
    const clock = new FakeClock();
    const controller = new AbortController();
    const abortReason = new Error("safe shutdown");
    const transient = new KeeperError("temporary", "rpc_failure", true);
    let calls = 0;

    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw transient;
        },
        {
          clock,
          signal: controller.signal,
          policy: {
            maxAttempts: 3,
            initialDelayMs: 10,
            maxDelayMs: 10,
            multiplierBps: 20_000,
            jitterBps: 0,
          },
          onRetry: () => {
            controller.abort(abortReason);
          },
        },
      ),
    ).rejects.toBe(abortReason);

    expect(calls).toBe(1);
    expect(clock.sleeps).toEqual([]);
  });

  test("validates policies and keeper retry classification", () => {
    expect(() => normalizeRetryPolicy({ maxAttempts: 0 })).toThrow(RangeError);
    expect(() => normalizeRetryPolicy({ initialDelayMs: 10, maxDelayMs: 9 })).toThrow(
      RangeError,
    );
    expect(() => normalizeRetryPolicy({ multiplierBps: 9_999 })).toThrow(RangeError);
    expect(() => normalizeRetryPolicy({ jitterBps: 10_001 })).toThrow(RangeError);
    expect(isRetryableKeeperError(new KeeperError("rpc", "rpc_failure", true))).toBe(true);
    expect(isRetryableKeeperError(new KeeperError("pause", "paused", false))).toBe(false);
    expect(isRetryableKeeperError(new Error("unknown"))).toBe(false);
  });
});
