import { describe, expect, test } from "bun:test";

import { UNRESOLVED_ASSET_REGISTRY, validateAssetRegistry } from "./registry";

describe("asset registry", () => {
  test("retains exactly 68 unresolved slots without fabricating metadata", () => {
    expect(UNRESOLVED_ASSET_REGISTRY).toHaveLength(68);
    expect(validateAssetRegistry(UNRESOLVED_ASSET_REGISTRY)).toHaveLength(68);
    expect(UNRESOLVED_ASSET_REGISTRY.every((asset) => asset.name === null)).toBe(true);
    expect(UNRESOLVED_ASSET_REGISTRY.every((asset) => asset.marketId === null)).toBe(true);
  });

  test("rejects incomplete and duplicate registries", () => {
    expect(() => validateAssetRegistry(UNRESOLVED_ASSET_REGISTRY.slice(0, 67))).toThrow(
      "must contain 68",
    );
    const duplicate = [...UNRESOLVED_ASSET_REGISTRY];
    duplicate[67] = { ...duplicate[67], slot: 0 };
    expect(() => validateAssetRegistry(duplicate)).toThrow("Duplicate");
  });
});
