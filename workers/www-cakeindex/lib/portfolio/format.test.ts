import { describe, expect, test } from "bun:test";

import {
  formatBps,
  formatDatum,
  formatFixed,
  formatFreshness,
  formatLeverage,
  getFreshness,
} from "./format";
import { ready, unavailable } from "./types";

describe("fixed-point formatting", () => {
  test("formats zero and 0/6/8/18 decimal values without Number conversion", () => {
    expect(formatFixed({ value: BigInt(0), decimals: 18 })).toBe("0");
    expect(formatFixed({ value: BigInt(1_234), decimals: 0 })).toBe("1,234");
    expect(
      formatFixed(
        { value: BigInt(1_234_567), decimals: 6 },
        { maxFractionDigits: 2 },
      ),
    ).toBe("1.23");
    expect(
      formatFixed(
        { value: BigInt("12345678901234567890123456"), decimals: 8 },
        { maxFractionDigits: 4 },
      ),
    ).toBe("123,456,789,012,345,678.9012");
    expect(
      formatFixed(
        { value: BigInt("2000000000000000001"), decimals: 18 },
        { maxFractionDigits: 4 },
      ),
    ).toBe("2");
  });

  test("preserves signed values, rounds half-up, and carries into the whole part", () => {
    expect(
      formatFixed(
        { value: BigInt(-12_345), decimals: 2 },
        { maxFractionDigits: 2 },
      ),
    ).toBe("−123.45");
    expect(
      formatFixed(
        { value: BigInt(999_999), decimals: 6 },
        { maxFractionDigits: 2 },
      ),
    ).toBe("1");
    expect(
      formatFixed(
        { value: BigInt(1_235), decimals: 3 },
        { maxFractionDigits: 2 },
      ),
    ).toBe("1.24");
  });

  test("does not turn a tiny non-zero value into zero or negative zero", () => {
    expect(
      formatFixed(
        { value: BigInt(1), decimals: 18 },
        { maxFractionDigits: 4 },
      ),
    ).toBe("<0.0001");
    expect(
      formatFixed(
        { value: BigInt(-1), decimals: 18 },
        { maxFractionDigits: 4 },
      ),
    ).toBe(">−0.0001");
  });

  test("keeps zero distinct from unknown", () => {
    expect(formatDatum(ready(BigInt(0)), String)).toBe("0");
    expect(formatDatum(unavailable<bigint>("not indexed"), String)).toBe("—");
    expect(formatBps(ready(BigInt(0)))).toBe("0%");
    expect(formatBps(unavailable("not indexed"))).toBe("—");
  });

  test("formats signed percentages and leverage", () => {
    expect(formatBps(ready(BigInt(123)), { showPlus: true })).toBe("+1.23%");
    expect(formatBps(ready(BigInt(-123)), { showPlus: true })).toBe("−1.23%");
    expect(formatLeverage(ready(BigInt(15_000)))).toBe("1.5×");
  });
});

describe("freshness", () => {
  const now = 2_000_000;

  test("handles the fresh/stale boundary and clock skew", () => {
    expect(getFreshness(1_940, now, 60_000).status).toBe("fresh");
    expect(getFreshness(1_939, now, 60_000).status).toBe("stale");
    expect(getFreshness(2_031, now, 60_000, 30_000).status).toBe("clock-skew");
  });

  test("handles missing timestamps", () => {
    const freshness = getFreshness(null, now);
    expect(freshness.status).toBe("unknown");
    expect(formatFreshness(freshness)).toBe("Timestamp unavailable");
  });
});
