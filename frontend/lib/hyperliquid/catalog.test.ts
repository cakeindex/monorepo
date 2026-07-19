import { describe, expect, it } from "bun:test";

import { ASSET_CATALOG, CATALOG_LAYERS } from "@/lib/hyperliquid/catalog";

describe("ASSET_CATALOG", () => {
  it("contains 68 assets with sequential ids", () => {
    expect(ASSET_CATALOG).toHaveLength(68);
    ASSET_CATALOG.forEach((asset, index) => expect(asset.id).toBe(index));
  });

  it("matches the Five Layer Cake layer sizes", () => {
    const expected = {
      ENERGY: 6,
      CHIPS: 21,
      INFRASTRUCTURE: 18,
      MODELS: 9,
      APPLICATIONS: 14,
    } as const;
    for (const layer of CATALOG_LAYERS) {
      expect(ASSET_CATALOG.filter((a) => a.layer === layer)).toHaveLength(
        expected[layer],
      );
    }
  });

  it("has at most 2 active assets per layer", () => {
    for (const layer of CATALOG_LAYERS) {
      const active = ASSET_CATALOG.filter((a) => a.layer === layer && a.active);
      expect(active.length).toBeLessThanOrEqual(2);
    }
  });

  it("uses unique venue symbols", () => {
    const symbols = ASSET_CATALOG.map((a) => a.venueSymbol);
    expect(new Set(symbols).size).toBe(symbols.length);
  });
});
