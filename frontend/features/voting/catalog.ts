import type { LayerDefinition, VotingUniverse } from "./types";

export const PREVIEW_LAYERS = [
  {
    id: "models",
    contractIndex: 0,
    name: "Models",
    shortName: "Models",
    description: "Model networks and intelligence protocols",
    accent: "#a7c957",
  },
  {
    id: "infrastructure",
    contractIndex: 1,
    name: "Infrastructure",
    shortName: "Infra",
    description: "Compute, storage, and data availability",
    accent: "#6ea58d",
  },
  {
    id: "tooling",
    contractIndex: 2,
    name: "Tooling",
    shortName: "Tools",
    description: "Data, orchestration, and developer primitives",
    accent: "#d7a86e",
  },
  {
    id: "applications",
    contractIndex: 3,
    name: "Applications",
    shortName: "Apps",
    description: "Consumer and agent products",
    accent: "#b88ab8",
  },
  {
    id: "services",
    contractIndex: 4,
    name: "Services",
    shortName: "Services",
    description: "Identity, markets, and coordination services",
    accent: "#7699c9",
  },
] as const satisfies readonly LayerDefinition[];

const asset = (
  symbol: string,
  name: string,
  layerId: LayerDefinition["id"],
) => ({
  id: `${layerId}:${symbol.toLowerCase()}`,
  symbol,
  name,
  layerId,
  eligible: true,
});

/**
 * Preview-only registry used until the canonical epoch registry is supplied by the
 * on-chain data package. The UI consumes VotingUniverse, not this constant.
 */
export const PREVIEW_ASSETS = [
  asset("TAO", "Bittensor", "models"),
  asset("FET", "Artificial Superintelligence Alliance", "models"),
  asset("OLAS", "Autonolas", "models"),
  asset("ORAI", "Oraichain", "models"),
  asset("NMR", "Numeraire", "models"),
  asset("PAAL", "PAAL AI", "models"),
  asset("CGPT", "ChainGPT", "models"),
  asset("AGI", "Delysium", "models"),
  asset("ALI", "Artificial Liquid Intelligence", "models"),
  asset("PHB", "Phoenix", "models"),
  asset("LAI", "LayerAI", "models"),
  asset("VAI", "Vaiot", "models"),

  asset("RENDER", "Render", "infrastructure"),
  asset("AKT", "Akash Network", "infrastructure"),
  asset("IO", "io.net", "infrastructure"),
  asset("ATH", "Aethir", "infrastructure"),
  asset("NOS", "Nosana", "infrastructure"),
  asset("AIOZ", "AIOZ Network", "infrastructure"),
  asset("FIL", "Filecoin", "infrastructure"),
  asset("AR", "Arweave", "infrastructure"),
  asset("FLUX", "Flux", "infrastructure"),
  asset("GLM", "Golem", "infrastructure"),
  asset("LPT", "Livepeer", "infrastructure"),
  asset("THETA", "Theta Network", "infrastructure"),
  asset("HNT", "Helium", "infrastructure"),
  asset("STORJ", "Storj", "infrastructure"),

  asset("GRT", "The Graph", "tooling"),
  asset("LINK", "Chainlink", "tooling"),
  asset("TRAC", "OriginTrail", "tooling"),
  asset("API3", "API3", "tooling"),
  asset("BAND", "Band Protocol", "tooling"),
  asset("RSS3", "RSS3", "tooling"),
  asset("ARKM", "Arkham", "tooling"),
  asset("SAFE", "Safe", "tooling"),
  asset("ALEPH", "Aleph.im", "tooling"),
  asset("POND", "Marlin", "tooling"),
  asset("CQT", "Covalent", "tooling"),
  asset("NKN", "NKN", "tooling"),
  asset("DIA", "DIA", "tooling"),
  asset("DATA", "Streamr", "tooling"),

  asset("VIRTUAL", "Virtuals Protocol", "applications"),
  asset("AI16Z", "ai16z", "applications"),
  asset("AIXBT", "aixbt", "applications"),
  asset("COOKIE", "Cookie DAO", "applications"),
  asset("GRASS", "Grass", "applications"),
  asset("KAITO", "Kaito", "applications"),
  asset("ZEREBRO", "Zerebro", "applications"),
  asset("GOAT", "Goatseus Maximus", "applications"),
  asset("ACT", "Act I: The AI Prophecy", "applications"),
  asset("GRIFFAIN", "Griffain", "applications"),
  asset("AVA", "Ava AI", "applications"),
  asset("TURBO", "Turbo", "applications"),
  asset("DEGEN", "Degen", "applications"),
  asset("NPC", "Non-Playable Coin", "applications"),
  asset("GAME", "GAME by Virtuals", "applications"),
  asset("LMWR", "LimeWire", "applications"),

  asset("WLD", "Worldcoin", "services"),
  asset("RLC", "iExec RLC", "services"),
  asset("OCEAN", "Ocean Protocol", "services"),
  asset("DBC", "DeepBrain Chain", "services"),
  asset("MDT", "Measurable Data Token", "services"),
  asset("CPOOL", "Clearpool", "services"),
  asset("GPU", "Node AI", "services"),
  asset("DIMO", "DIMO", "services"),
  asset("SWASH", "Swash", "services"),
  asset("MASA", "Masa", "services"),
  asset("CARV", "CARV", "services"),
  asset("NYM", "Nym", "services"),
] as const;

export const assertVotingUniverse = (universe: VotingUniverse): VotingUniverse => {
  if (!universe.registryVersion.trim()) {
    throw new Error("Voting universe must include a registry version");
  }
  if (universe.layers.length !== 5) {
    throw new Error(`Voting universe must contain five layers, received ${universe.layers.length}`);
  }
  if (universe.assets.length !== 68) {
    throw new Error(`Voting universe must contain 68 assets, received ${universe.assets.length}`);
  }

  const layerIds = new Set(universe.layers.map(({ id }) => id));
  const layerIndices = new Set(universe.layers.map(({ contractIndex }) => contractIndex));
  const assetIds = new Set(universe.assets.map(({ id }) => id));
  if (layerIds.size !== 5 || layerIndices.size !== 5) {
    throw new Error("Voting universe contains duplicate layer IDs or contract indices");
  }
  if (universe.layers.some(({ contractIndex }, position) => contractIndex !== position)) {
    throw new Error("Voting universe layers must be ordered by contract index 0 through 4");
  }
  if (assetIds.size !== universe.assets.length) {
    throw new Error("Voting universe contains duplicate asset IDs");
  }
  if (universe.assets.some(({ layerId }) => !layerIds.has(layerId))) {
    throw new Error("Voting universe contains an asset assigned to an unknown layer");
  }
  return universe;
};

export const PREVIEW_UNIVERSE: VotingUniverse = assertVotingUniverse({
  registryVersion: "preview-epoch-42",
  layers: PREVIEW_LAYERS,
  assets: PREVIEW_ASSETS,
});
