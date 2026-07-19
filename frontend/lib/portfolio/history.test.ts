import { describe, expect, test } from "bun:test";

import { calculate24hChange, estimateSimpleFeeApy } from "./history";

const source = {
  source: "Test observations",
  sourceUrl: "https://example.com/methodology",
  windowStartedAt: 1_700_000_000,
  asOf: 1_700_086_400,
};

describe("historical metrics", () => {
  test("calculates signed 24h change and retains source metadata", () => {
    const result = calculate24hChange({
      ...source,
      openingIndexValue: { value: BigInt(1_000_000), decimals: 6 },
      closingIndexValue: { value: BigInt(975_000), decimals: 6 },
    });
    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.value.bps).toBe(BigInt(-250));
      expect(result.value.source).toBe("Test observations");
      expect(result.value.methodology).toContain("not an historical eth_call");
    }
  });

  test("estimates simple fee APY with bigint math and explicit methodology", () => {
    const result = estimateSimpleFeeApy({
      ...source,
      feesAccrued: { value: BigInt(100_000), decimals: 6 },
      openingEquity: { value: BigInt(100_000_000), decimals: 6 },
      closingEquity: { value: BigInt(100_000_000), decimals: 6 },
    });
    expect(result.status).toBe("ready");
    if (result.status === "ready") {
      expect(result.value.bps).toBe(BigInt(3_650));
      expect(result.value.methodology).toContain("non-compounded");
      expect(result.value.methodology).toContain("average indexed vault equity");
    }
  });

  test("does not fabricate values for zero equity, zero opening index, or scale mismatch", () => {
    expect(
      calculate24hChange({
        ...source,
        openingIndexValue: { value: BigInt(0), decimals: 6 },
        closingIndexValue: { value: BigInt(1), decimals: 6 },
      }).status,
    ).toBe("unavailable");
    expect(
      estimateSimpleFeeApy({
        ...source,
        feesAccrued: { value: BigInt(1), decimals: 6 },
        openingEquity: { value: BigInt(0), decimals: 6 },
        closingEquity: { value: BigInt(0), decimals: 6 },
      }).status,
    ).toBe("unavailable");
    expect(
      estimateSimpleFeeApy({
        ...source,
        feesAccrued: { value: BigInt(1), decimals: 18 },
        openingEquity: { value: BigInt(1), decimals: 6 },
        closingEquity: { value: BigInt(1), decimals: 6 },
      }).status,
    ).toBe("unavailable");
  });
});
