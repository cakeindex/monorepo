import { describe, expect, it } from "bun:test";

import {
  indexDexResponse,
  type AssetMarket,
} from "@/lib/hyperliquid/market-data";

function response(
  names: string[],
  ctxs: Record<string, string>[],
): [{ universe: { name: string }[] }, Record<string, string>[]] {
  return [{ universe: names.map((name) => ({ name })) }, ctxs];
}

describe("indexDexResponse", () => {
  it("indexes markets by venue symbol with computed 24h change", () => {
    const index = new Map<string, AssetMarket>();
    indexDexResponse(
      index,
      response(
        ["xyz:NVDA", "NEAR"],
        [
          {
            markPx: "180.5",
            prevDayPx: "175.0",
            dayNtlVlm: "1234567.89",
            funding: "0.0000125",
          },
          {
            markPx: "2.0",
            prevDayPx: "2.5",
            dayNtlVlm: "100",
            funding: "-0.0001",
          },
        ],
      ),
    );

    const nvda = index.get("xyz:NVDA");
    expect(nvda?.markPx).toBe(180.5);
    expect(nvda?.change24h).toBeCloseTo(0.031428, 4);
    expect(nvda?.dayNtlVlm).toBeCloseTo(1234567.89);
    expect(nvda?.funding).toBeCloseTo(0.0000125);

    const near = index.get("NEAR");
    expect(near?.change24h).toBeCloseTo(-0.2, 6);
  });

  it("skips entries with missing or non-numeric context", () => {
    const index = new Map<string, AssetMarket>();
    indexDexResponse(
      index,
      response(
        ["xyz:CL", "KITE"],
        [{ markPx: "oops", prevDayPx: "60" }, undefined as never],
      ),
    );
    expect(index.size).toBe(0);
  });

  it("treats a zero previous day price as zero change", () => {
    const index = new Map<string, AssetMarket>();
    indexDexResponse(
      index,
      response(["NEW"], [{ markPx: "1.5", prevDayPx: "0" }]),
    );
    expect(index.get("NEW")?.change24h).toBe(0);
  });
});
