// The canonical CAKE product roster: the Five Layer Cake asset list.
// HAND-AUTHORED from the product specification — NOTE: this roster diverges
// from the current on-chain canonical registry (contracts/config/canonical-assets.json),
// which was generated from an earlier xyz-DEX-only market scan and is missing
// the crypto-native perps (NEAR, GRASS, TAO, …) and para-DEX names below.
// Reconciliation of the on-chain registry with this roster is tracked
// separately; until then this file is the display source of truth for /yield.
//
// venueSymbol is the Hyperliquid market name: "xyz:"/"para:" prefixed for
// HIP-3 DEXes, bare for main-DEX native perps. ANON and KITE have no listed
// perp market today and render as "Not listed".

export type CatalogAsset = {
  /** Position within the roster (0-67). */
  id: number;
  /** Five Layer Cake layer. */
  layer: (typeof CATALOG_LAYERS)[number];
  displayName: string;
  /** Hyperliquid market name, e.g. "xyz:NVDA" or "NEAR". */
  venueSymbol: string;
  /** True when the asset is in the layer's default active set (max 2 per layer). */
  active: boolean;
};

export const CATALOG_LAYERS = [
  "ENERGY",
  "CHIPS",
  "INFRASTRUCTURE",
  "MODELS",
  "APPLICATIONS",
] as const;

type RosterEntry = [displayName: string, venueSymbol: string, active?: boolean];

const ROSTER: Record<(typeof CATALOG_LAYERS)[number], RosterEntry[]> = {
  ENERGY: [
    ["WTI Crude Oil", "xyz:CL", true],
    ["Brent Crude Oil", "xyz:BRENTOIL"],
    ["Natural Gas", "xyz:NATGAS"],
    ["Bloom Energy", "xyz:BE"],
    ["Energy Select Sector SPDR Fund", "xyz:XLE", true],
    ["Uranium Miners ETF", "xyz:URNM"],
  ],
  CHIPS: [
    ["SK Hynix", "xyz:SKHX"],
    ["SanDisk", "xyz:SNDK"],
    ["Micron", "xyz:MU"],
    ["DRAM Memory Index", "xyz:DRAM"],
    ["Samsung", "xyz:SMSN"],
    ["Marvell", "xyz:MRVL"],
    ["NVIDIA", "xyz:NVDA", true],
    ["Intel", "xyz:INTC"],
    ["AMD", "xyz:AMD"],
    ["Cerebras", "xyz:CBRS"],
    ["CXMT", "xyz:CXMT"],
    ["TSMC", "xyz:TSM", true],
    ["Kioxia", "xyz:KIOXIA"],
    ["Arm", "xyz:ARM"],
    ["Western Digital", "xyz:WDC"],
    ["VanEck Semiconductor ETF", "xyz:SMH"],
    ["Broadcom", "xyz:AVGO"],
    ["Qualcomm", "xyz:QCOM"],
    ["Applied Materials", "xyz:AMAT"],
    ["Credo", "para:CRDO"],
    ["ASML", "xyz:ASML"],
  ],
  INFRASTRUCTURE: [
    ["Nebius Group", "xyz:NBIS"],
    ["Oracle", "xyz:ORCL", true],
    ["NEAR Protocol", "NEAR"],
    ["Amazon", "xyz:AMZN", true],
    ["CoreWeave", "xyz:CRWV"],
    ["Copper", "xyz:COPPER"],
    ["Lumentum", "xyz:LITE"],
    ["Dell", "xyz:DELL"],
    ["Nokia", "xyz:NOK"],
    ["Grass", "GRASS"],
    ["USD.AI", "CHIP"],
    ["Nillion", "NIL"],
    ["io.net", "IO"],
    ["0G", "0G"],
    ["Render", "RENDER"],
    ["Kite", "KITE"],
    ["Coherent", "para:COHR"],
    ["Corning", "para:GLW"],
  ],
  MODELS: [
    ["Meta", "xyz:META"],
    ["Microsoft", "xyz:MSFT", true],
    ["Alphabet", "xyz:GOOGL", true],
    ["Venice AI", "VVV"],
    ["Bittensor", "TAO"],
    ["Alibaba", "xyz:BABA"],
    ["Zhipu AI", "xyz:ZHIPU"],
    ["Artificial Superintelligence Alliance", "FET"],
    ["MiniMax", "xyz:MINIMAX"],
  ],
  APPLICATIONS: [
    ["Tesla", "xyz:TSLA", true],
    ["Worldcoin", "WLD"],
    ["Kaito", "KAITO"],
    ["Hyundai", "xyz:HYUNDAI"],
    ["Palantir", "xyz:PLTR", true],
    ["Virtuals Protocol", "VIRTUAL"],
    ["ServiceNow", "xyz:NOW"],
    ["Hims & Hers", "xyz:HIMS"],
    ["RoboStrategy", "xyz:BOT"],
    ["Eli Lilly", "xyz:LLY"],
    ["Rivian", "xyz:RIVN"],
    ["GRIFFAIN", "GRIFFAIN"],
    ["aixbt", "AIXBT"],
    ["Hey Anon", "ANON"],
  ],
};

export const ASSET_CATALOG: readonly CatalogAsset[] = CATALOG_LAYERS.flatMap(
  (layer) =>
    ROSTER[layer].map(([displayName, venueSymbol, active]) => ({
      layer,
      displayName,
      venueSymbol,
      active: active === true,
    })),
).map((asset, id) => ({ id, ...asset }));
