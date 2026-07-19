import { LAYERS, type AssetDefinition, type LayerId } from "./types";

export const LAYER_LABELS: Record<LayerId, string> = {
  models: "Models",
  infrastructure: "Infrastructure",
  tooling: "Tooling",
  applications: "Applications",
  services: "Services",
};

// Issue #5 owns the canonical registry. Until it is merged, keep 68 explicit
// structural slots so missing metadata remains visible instead of being dropped.
// All 68 slots are voter-eligible candidates; at most 2 assets per layer are
// active (nonzero target weight) at any time, chosen by the crowd signal.
export const UNRESOLVED_ASSET_REGISTRY: readonly AssetDefinition[] = Array.from(
  { length: 68 },
  (_, index) => ({
    slot: index,
    id: `registry-slot-${String(index + 1).padStart(2, "0")}`,
    name: null,
    symbol: null,
    layer: null,
    marketId: null,
    sizeDecimals: null,
  }),
);

export function validateAssetRegistry(
  assets: readonly AssetDefinition[],
): readonly AssetDefinition[] {
  if (assets.length !== 68) {
    throw new Error(
      `CAKE asset registry must contain 68 entries; received ${assets.length}`,
    );
  }

  const slots = new Set<number>();
  const ids = new Set<string>();
  for (const asset of assets) {
    if (!Number.isInteger(asset.slot) || asset.slot < 0 || asset.slot >= 68) {
      throw new Error(`Invalid registry slot ${asset.slot}`);
    }
    if (slots.has(asset.slot) || ids.has(asset.id)) {
      throw new Error(`Duplicate asset registry entry at slot ${asset.slot}`);
    }
    if (asset.layer !== null && !LAYERS.includes(asset.layer)) {
      throw new Error(`Invalid layer for asset ${asset.id}`);
    }
    if (
      asset.marketId !== null &&
      (!Number.isInteger(asset.marketId) || asset.marketId < 0)
    ) {
      throw new Error(`Invalid HyperCore market id for asset ${asset.id}`);
    }
    slots.add(asset.slot);
    ids.add(asset.id);
  }

  return [...assets].sort((a, b) => a.slot - b.slot);
}
