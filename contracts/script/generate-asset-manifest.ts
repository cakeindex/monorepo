#!/usr/bin/env bun

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdirSync } from "node:fs";

type Layer = "ENERGY" | "CHIPS" | "INFRASTRUCTURE" | "MODELS" | "APPLICATIONS";

interface RiskParameters {
  maxAbsWeightBps: number;
  minLeverageBps: number;
  maxLeverageBps: number;
  maxSlippageBps: number;
  enabled: boolean;
}

interface CatalogAsset {
  layer: Layer;
  displayName: string;
  symbol: string;
}

interface Catalog {
  schemaVersion: number;
  chainId: number;
  venue: string;
  venuePrefix: string;
  layerTargetBps: number;
  defaultRisk: RiskParameters;
  assets: CatalogAsset[];
}

interface PerpDex {
  name: string;
  fullName?: string;
}

interface MetaAsset {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  isDelisted?: boolean;
  onlyIsolated?: boolean;
  marginMode?: string;
  marginTableId?: number;
}

interface MetaResponse {
  universe: MetaAsset[];
  collateralToken: number;
}

interface ManifestAsset extends CatalogAsset {
  id: number;
  dexName: string;
  venueSymbol: string;
  perpDexIndex: number;
  perpIndex: number;
  readPerpIndex: number;
  actionAssetId: number;
  collateralToken: number;
  sizeDecimals: number;
  maxPriceDecimals: number;
  venueMaxLeverage: number;
  onlyIsolated: boolean;
  isDelisted: boolean;
  marginMode: string | null;
  marginTableId: number;
  metadataSnapshotSha256: string;
  initialTargetWeightBps: number;
  risk: RiskParameters;
}

interface Manifest {
  schemaVersion: number;
  network: string;
  chainId: number;
  generatedAt: string;
  source: {
    endpoint: string;
    perpDexsRequest: { type: "perpDexs" };
    metaRequest: { type: "meta"; dex: string };
    perpDexsSha256: string;
    metaSha256: string;
    note: string;
  };
  venue: string;
  venuePrefix: string;
  perpDexIndex: number;
  universeLength: number;
  collateralToken: number;
  layerCounts: Record<Layer, number>;
  initialGrossExposureBps: number;
  initialNetExposureBps: number;
  manifestRoot: string;
  assets: ManifestAsset[];
}

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CONTRACTS_DIR = dirname(SCRIPT_DIR);
const SPEC_PATH = join(CONTRACTS_DIR, "config/assets.spec.json");
const DEPLOYMENT_DIR = join(CONTRACTS_DIR, "deployments/hypercore-mainnet");
const RAW_DIR = join(DEPLOYMENT_DIR, "raw");
const PERP_DEXS_PATH = join(RAW_DIR, "perp-dexs.json");
const META_PATH = join(RAW_DIR, "xyz-meta.json");
const MANIFEST_PATH = join(DEPLOYMENT_DIR, "asset-registry.manifest.json");
const GENERATED_SOL_PATH = join(CONTRACTS_DIR, "src/generated/CanonicalAssets.sol");
const INFO_ENDPOINT = "https://api.hyperliquid.xyz/info";
const LAYERS: readonly Layer[] = ["ENERGY", "CHIPS", "INFRASTRUCTURE", "MODELS", "APPLICATIONS"];
const EXPECTED_LAYER_COUNTS: Record<Layer, number> = {
  ENERGY: 6,
  CHIPS: 21,
  INFRASTRUCTURE: 18,
  MODELS: 9,
  APPLICATIONS: 14,
};
const MANIFEST_DOMAIN_TEXT = "CAKE_ASSET_MANIFEST_V2";
// Mirrors AssetRegistry.MAX_ACTIVE_PER_LAYER: each layer's weight budget is
// split across exactly this many default active assets; every other registered
// candidate starts at zero and can only become active through a target update.
const MAX_ACTIVE_PER_LAYER = 2;
const DEFAULT_ACTIVE_SYMBOLS: Record<Layer, readonly string[]> = {
  ENERGY: ["CL", "XLE"],
  CHIPS: ["NVDA", "TSM"],
  INFRASTRUCTURE: ["IBM", "ORCL"],
  MODELS: ["MSFT", "GOOGL"],
  APPLICATIONS: ["TSLA", "PLTR"],
};

function fail(message: string): never {
  throw new Error(message);
}

async function readJson<T>(file: string): Promise<T> {
  return JSON.parse(await Bun.file(file).text()) as T;
}

function pretty(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function canonical(value: unknown): string {
  return JSON.stringify(value);
}

function sha256(value: string): string {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

function utf8Hex(value: string): string {
  return [...new TextEncoder().encode(value)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function keccakHex(hex: string): string {
  const result = Bun.spawnSync(["cast", "keccak", `0x${hex}`], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    fail(`cast keccak failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString().trim().replace(/^0x/, "");
}

function keccakText(value: string): string {
  return keccakHex(utf8Hex(value));
}

function uintWord(value: number | bigint): string {
  const converted = BigInt(value);
  if (converted < 0n) fail(`negative value passed to uintWord: ${value}`);
  return converted.toString(16).padStart(64, "0");
}

function intWord(value: number): string {
  return BigInt.asUintN(256, BigInt(value)).toString(16).padStart(64, "0");
}

function marginModeCode(value: string | null): number {
  if (value === null) return 0;
  if (value === "noCross") return 1;
  if (value === "strictIsolated") return 2;
  return fail(`unsupported margin mode ${value}`);
}

function bytes32Word(value: string): string {
  const normalized = value.replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/i.test(normalized)) fail(`invalid bytes32 value: ${value}`);
  return normalized.toLowerCase();
}

function keccakWords(words: string[]): string {
  return keccakHex(words.join(""));
}

async function fetchInfo<T>(body: object): Promise<T> {
  const response = await fetch(INFO_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) fail(`Hyperliquid info request failed: HTTP ${response.status}`);
  return (await response.json()) as T;
}

function validateCatalog(catalog: Catalog): void {
  if (catalog.schemaVersion !== 1) fail(`unsupported catalog schema ${catalog.schemaVersion}`);
  if (catalog.chainId !== 999) fail(`canonical manifest must target HyperEVM mainnet (999)`);
  if (catalog.venuePrefix !== `${catalog.venue}:`) fail(`venuePrefix must be <venue>:`);
  if (catalog.assets.length !== 68) fail(`catalog must contain exactly 68 assets`);

  const counts = Object.fromEntries(LAYERS.map((layer) => [layer, 0])) as Record<Layer, number>;
  const names = new Set<string>();
  const symbols = new Set<string>();
  let previousLayer = -1;
  let previousSymbol = "";
  for (const [index, asset] of catalog.assets.entries()) {
    const layer = LAYERS.indexOf(asset.layer);
    if (layer < 0) fail(`asset ${index} has invalid layer ${asset.layer}`);
    if (!asset.displayName || !asset.symbol) fail(`asset ${index} has an empty identity field`);
    if (names.has(asset.displayName)) fail(`duplicate display name ${asset.displayName}`);
    if (symbols.has(asset.symbol)) fail(`duplicate symbol ${asset.symbol}`);
    if (layer < previousLayer || (layer === previousLayer && asset.symbol <= previousSymbol)) {
      fail(`catalog is not deterministically sorted at ${asset.symbol}`);
    }
    names.add(asset.displayName);
    symbols.add(asset.symbol);
    counts[asset.layer] += 1;
    previousLayer = layer;
    previousSymbol = asset.symbol;
  }
  for (const layer of LAYERS) {
    if (counts[layer] !== EXPECTED_LAYER_COUNTS[layer]) {
      fail(`${layer} count ${counts[layer]} != ${EXPECTED_LAYER_COUNTS[layer]}`);
    }
  }

  const risk = catalog.defaultRisk;
  if (
    risk.maxAbsWeightBps <= 0 ||
    risk.maxAbsWeightBps > 10_000 ||
    risk.minLeverageBps < 10_000 ||
    risk.minLeverageBps > risk.maxLeverageBps ||
    risk.maxLeverageBps > 10_000 ||
    risk.maxSlippageBps > 500 ||
    !risk.enabled
  ) {
    fail(`catalog default risk parameters are outside registry bounds`);
  }
  if (catalog.layerTargetBps <= 0 || catalog.layerTargetBps * LAYERS.length > 10_000) {
    fail(`catalog layer targets exceed the at-most-1x gross exposure bound`);
  }
}

function weightsById(catalog: Catalog): number[] {
  const weights = new Array<number>(catalog.assets.length).fill(0);
  for (const layer of LAYERS) {
    const defaults = DEFAULT_ACTIVE_SYMBOLS[layer];
    if (defaults.length !== MAX_ACTIVE_PER_LAYER) {
      fail(`${layer} must declare exactly ${MAX_ACTIVE_PER_LAYER} default active assets`);
    }
    const ids = catalog.assets
      .map((asset, id) => ({ asset, id }))
      .filter(({ asset }) => asset.layer === layer)
      .map(({ id }) => id);
    const defaultIds = defaults.map((symbol) => {
      const match = catalog.assets.findIndex(
        (asset) => asset.layer === layer && asset.symbol === symbol,
      );
      if (match < 0) fail(`default active asset ${layer}:${symbol} is not in the catalog`);
      return match;
    });
    if (new Set(defaultIds).size !== defaultIds.length) {
      fail(`${layer} declares duplicate default active assets`);
    }
    const base = Math.floor(catalog.layerTargetBps / defaultIds.length);
    const remainder = catalog.layerTargetBps - base * defaultIds.length;
    defaultIds.forEach((id, index) => {
      weights[id] = base + (index < remainder ? 1 : 0);
    });
    if (ids.length < MAX_ACTIVE_PER_LAYER) {
      fail(`${layer} has fewer candidates than the active cap`);
    }
  }
  return weights;
}

function manifestRoot(manifest: Omit<Manifest, "manifestRoot">): string {
  const sourceHash = manifest.source.metaSha256;
  let rolling = keccakWords([
    keccakText(MANIFEST_DOMAIN_TEXT),
    uintWord(manifest.chainId),
    keccakText(manifest.venue),
    keccakText(manifest.venuePrefix),
    uintWord(manifest.perpDexIndex),
    uintWord(manifest.universeLength),
    uintWord(manifest.collateralToken),
    bytes32Word(sourceHash),
    uintWord(manifest.assets.length),
  ]);

  for (const asset of manifest.assets) {
    const riskHash = keccakWords([
      uintWord(asset.risk.maxAbsWeightBps),
      uintWord(asset.risk.minLeverageBps),
      uintWord(asset.risk.maxLeverageBps),
      uintWord(asset.risk.maxSlippageBps),
      uintWord(asset.risk.enabled ? 1 : 0),
    ]);
    const rowHash = keccakWords([
      uintWord(asset.id),
      uintWord(LAYERS.indexOf(asset.layer)),
      uintWord(asset.perpDexIndex),
      uintWord(asset.perpIndex),
      uintWord(asset.readPerpIndex),
      uintWord(asset.actionAssetId),
      uintWord(asset.marginTableId),
      uintWord(asset.collateralToken),
      uintWord(asset.sizeDecimals),
      uintWord(asset.maxPriceDecimals),
      uintWord(asset.venueMaxLeverage),
      uintWord(marginModeCode(asset.marginMode)),
      uintWord(asset.onlyIsolated ? 1 : 0),
      uintWord(asset.isDelisted ? 1 : 0),
      keccakText(asset.dexName),
      keccakText(asset.displayName),
      keccakText(asset.symbol),
      keccakText(asset.venueSymbol),
      bytes32Word(asset.metadataSnapshotSha256),
      riskHash,
      intWord(asset.initialTargetWeightBps),
    ]);
    rolling = keccakWords([rolling, rowHash]);
  }
  return `0x${rolling}`;
}

function buildManifest(
  catalog: Catalog,
  perpDexs: Array<PerpDex | null>,
  meta: MetaResponse,
  generatedAt: string,
): Manifest {
  validateCatalog(catalog);
  const dexMatches = perpDexs
    .map((dex, index) => ({ dex, index }))
    .filter(({ dex }) => dex?.name === catalog.venue);
  if (dexMatches.length !== 1) fail(`expected exactly one ${catalog.venue} perp DEX`);
  const dexIndex = dexMatches[0]!.index;
  if (dexIndex <= 0 || dexIndex > 255) fail(`HIP-3 DEX index does not fit uint8: ${dexIndex}`);
  if (
    !Array.isArray(meta.universe) ||
    meta.universe.length === 0 ||
    meta.universe.length > 10_000
  ) {
    fail(`invalid ${catalog.venue} universe length`);
  }
  if (meta.collateralToken !== 0) {
    fail(`${catalog.venue} must use USDC collateral token 0, got ${meta.collateralToken}`);
  }

  const nameToRows = new Map<string, Array<{ row: MetaAsset; index: number }>>();
  meta.universe.forEach((row, index) => {
    const rows = nameToRows.get(row.name) ?? [];
    rows.push({ row, index });
    nameToRows.set(row.name, rows);
  });
  const weights = weightsById(catalog);
  const metadataSnapshotSha256 = sha256(canonical(meta));
  const seenPerpIndexes = new Set<number>();
  const seenReadIndexes = new Set<number>();
  const seenActionIds = new Set<number>();

  const assets: ManifestAsset[] = catalog.assets.map((asset, id) => {
    const venueSymbol = `${catalog.venuePrefix}${asset.symbol}`;
    const matches = nameToRows.get(venueSymbol) ?? [];
    if (matches.length !== 1)
      fail(`${venueSymbol} appears ${matches.length} times in official metadata`);
    const { row, index: localIndex } = matches[0]!;
    if (row.isDelisted === true) fail(`${venueSymbol} is delisted`);
    if (!Number.isInteger(row.szDecimals) || row.szDecimals < 0 || row.szDecimals > 6) {
      fail(`${venueSymbol} has invalid szDecimals ${row.szDecimals}`);
    }
    if (!Number.isInteger(row.maxLeverage) || row.maxLeverage <= 0) {
      fail(`${venueSymbol} has invalid maxLeverage ${row.maxLeverage}`);
    }
    if (!Number.isInteger(row.marginTableId) || (row.marginTableId ?? 0) <= 0) {
      fail(`${venueSymbol} has invalid marginTableId ${row.marginTableId}`);
    }
    const onlyIsolated = row.onlyIsolated === true;
    const marginMode = row.marginMode ?? null;
    if (
      (!onlyIsolated && marginMode !== null) ||
      (onlyIsolated && marginMode !== "noCross" && marginMode !== "strictIsolated")
    ) {
      fail(`${venueSymbol} has inconsistent margin mode ${marginMode}`);
    }
    if (catalog.defaultRisk.maxLeverageBps > row.maxLeverage * 10_000) {
      fail(`${venueSymbol} venue leverage is below configured maximum`);
    }

    const readPerpIndex = dexIndex * 10_000 + localIndex;
    const actionAssetId = 100_000 + dexIndex * 10_000 + localIndex;
    if (localIndex > 65_535) fail(`${venueSymbol} metadata index does not fit uint16`);
    if (readPerpIndex > 4_294_967_295) {
      fail(`${venueSymbol} L1Read index does not fit uint32`);
    }
    if (actionAssetId > 4_294_967_295) fail(`${venueSymbol} action asset ID does not fit uint32`);
    if (seenPerpIndexes.has(localIndex)) fail(`duplicate metadata perp index ${localIndex}`);
    if (seenReadIndexes.has(readPerpIndex)) {
      fail(`duplicate L1Read perp index ${readPerpIndex}`);
    }
    if (seenActionIds.has(actionAssetId)) fail(`duplicate action asset ID ${actionAssetId}`);
    seenPerpIndexes.add(localIndex);
    seenReadIndexes.add(readPerpIndex);
    seenActionIds.add(actionAssetId);

    return {
      id,
      ...asset,
      dexName: catalog.venue,
      venueSymbol,
      perpDexIndex: dexIndex,
      perpIndex: localIndex,
      readPerpIndex,
      actionAssetId,
      collateralToken: meta.collateralToken,
      sizeDecimals: row.szDecimals,
      maxPriceDecimals: 6 - row.szDecimals,
      venueMaxLeverage: row.maxLeverage,
      onlyIsolated,
      isDelisted: false,
      marginMode,
      marginTableId: row.marginTableId!,
      metadataSnapshotSha256,
      initialTargetWeightBps: weights[id]!,
      risk: { ...catalog.defaultRisk },
    };
  });

  const layerCounts = Object.fromEntries(
    LAYERS.map((layer) => [layer, assets.filter((asset) => asset.layer === layer).length]),
  ) as Record<Layer, number>;
  const initialGrossExposureBps = assets.reduce(
    (total, asset) => total + Math.abs(asset.initialTargetWeightBps),
    0,
  );
  const initialNetExposureBps = assets.reduce(
    (total, asset) => total + asset.initialTargetWeightBps,
    0,
  );

  const withoutRoot: Omit<Manifest, "manifestRoot"> = {
    schemaVersion: 3,
    network: "HyperEVM Mainnet",
    chainId: catalog.chainId,
    generatedAt,
    source: {
      endpoint: INFO_ENDPOINT,
      perpDexsRequest: { type: "perpDexs" },
      metaRequest: { type: "meta", dex: catalog.venue },
      perpDexsSha256: sha256(canonical(perpDexs)),
      metaSha256: metadataSnapshotSha256,
      note: "The Info API does not provide a signed checkpoint or block height. Hashes make this reviewed response reproducible; live semantic verification is required before deployment.",
    },
    venue: catalog.venue,
    venuePrefix: catalog.venuePrefix,
    perpDexIndex: dexIndex,
    universeLength: meta.universe.length,
    collateralToken: meta.collateralToken,
    layerCounts,
    initialGrossExposureBps,
    initialNetExposureBps,
    assets,
  };
  return { ...withoutRoot, manifestRoot: manifestRoot(withoutRoot) };
}

function solidityString(value: string): string {
  return JSON.stringify(value);
}

function generateSolidity(manifest: Manifest): string {
  const assignments = manifest.assets
    .map(
      (asset) => `        assets[${asset.id}] = T.AssetInit({
            id: ${asset.id},
            layer: ${LAYERS.indexOf(asset.layer)},
            perpDexIndex: ${asset.perpDexIndex},
            perpIndex: ${asset.perpIndex},
            readPerpIndex: ${asset.readPerpIndex},
            marginTableId: ${asset.marginTableId},
            sizeDecimals: ${asset.sizeDecimals},
            maxPriceDecimals: ${asset.maxPriceDecimals},
            venueMaxLeverage: ${asset.venueMaxLeverage},
            marginMode: ${marginModeCode(asset.marginMode)},
            onlyIsolated: ${asset.onlyIsolated},
            isDelisted: ${asset.isDelisted},
            displayName: ${solidityString(asset.displayName)},
            symbol: ${solidityString(asset.symbol)},
            venueSymbol: ${solidityString(asset.venueSymbol)},
            risk: T.RiskParameters({
                maxAbsWeightBps: ${asset.risk.maxAbsWeightBps},
                minLeverageBps: ${asset.risk.minLeverageBps},
                maxLeverageBps: ${asset.risk.maxLeverageBps},
                maxSlippageBps: ${asset.risk.maxSlippageBps},
                enabled: ${asset.risk.enabled}
            }),
            targetWeightBps: ${asset.initialTargetWeightBps}
        });`,
    )
    .join("\n");

  return `// SPDX-License-Identifier: MIT
// This file is generated by script/generate-asset-manifest.ts. Do not edit manually.
pragma solidity 0.8.28;

import { AssetRegistryTypes as T } from "../registry/AssetRegistryTypes.sol";

library CanonicalAssets {
    uint256 internal constant CHAIN_ID = ${manifest.chainId};
    uint16 internal constant ASSET_COUNT = ${manifest.assets.length};
    uint8 internal constant PERP_DEX_INDEX = ${manifest.perpDexIndex};
    uint16 internal constant UNIVERSE_LENGTH = ${manifest.universeLength};
    uint64 internal constant COLLATERAL_TOKEN = ${manifest.collateralToken};
    bytes32 internal constant MANIFEST_ROOT = ${manifest.manifestRoot};
    bytes32 internal constant SOURCE_METADATA_SHA256 = 0x${manifest.source.metaSha256};
    string internal constant DEX_NAME = ${solidityString(manifest.venue)};
    string internal constant VENUE_PREFIX = ${solidityString(manifest.venuePrefix)};

    function all() internal pure returns (T.AssetInit[] memory assets) {
        assets = new T.AssetInit[](${manifest.assets.length});
${assignments}
    }
}
`;
}

function formatSolidity(source: string): string {
  const result = Bun.spawnSync(["forge", "fmt", "--raw", "-"], {
    cwd: CONTRACTS_DIR,
    stdin: new TextEncoder().encode(source),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    fail(`forge fmt failed: ${result.stderr.toString().trim()}`);
  }
  return result.stdout.toString();
}

async function liveVerify(manifest: Manifest): Promise<void> {
  const [liveDexs, liveMeta] = await Promise.all([
    fetchInfo<Array<PerpDex | null>>({ type: "perpDexs" }),
    fetchInfo<MetaResponse>({ type: "meta", dex: manifest.venue }),
  ]);
  if (liveDexs[manifest.perpDexIndex]?.name !== manifest.venue) {
    fail(`live DEX index no longer maps to ${manifest.venue}`);
  }
  if (liveMeta.collateralToken !== manifest.collateralToken) {
    fail(
      `live collateral token changed from ${manifest.collateralToken} to ${liveMeta.collateralToken}`,
    );
  }
  for (const asset of manifest.assets) {
    const live = liveMeta.universe[asset.perpIndex];
    if (
      live?.name !== asset.venueSymbol ||
      live.szDecimals !== asset.sizeDecimals ||
      live.maxLeverage !== asset.venueMaxLeverage ||
      (live.onlyIsolated === true) !== asset.onlyIsolated ||
      (live.marginMode ?? null) !== asset.marginMode ||
      (live.marginTableId ?? null) !== asset.marginTableId ||
      live.isDelisted === true
    ) {
      fail(`live metadata mismatch for ${asset.venueSymbol} at perp index ${asset.perpIndex}`);
    }
  }
  console.log(`live verification passed for ${manifest.assets.length} selected markets`);
}

async function refresh(offline: boolean): Promise<void> {
  const catalog = await readJson<Catalog>(SPEC_PATH);
  validateCatalog(catalog);
  let perpDexs: Array<PerpDex | null>;
  let meta: MetaResponse;
  let generatedAt: string;
  if (offline) {
    // Rebuild from the checked metadata snapshot without touching the network.
    // Provenance (hashes and generatedAt) is preserved; only derived weights change.
    [perpDexs, meta] = await Promise.all([
      readJson<Array<PerpDex | null>>(PERP_DEXS_PATH),
      readJson<MetaResponse>(META_PATH),
    ]);
    generatedAt = (await readJson<Manifest>(MANIFEST_PATH)).generatedAt;
  } else {
    [perpDexs, meta] = await Promise.all([
      fetchInfo<Array<PerpDex | null>>({ type: "perpDexs" }),
      fetchInfo<MetaResponse>({ type: "meta", dex: catalog.venue }),
    ]);
    generatedAt = new Date().toISOString();
  }
  const manifest = buildManifest(catalog, perpDexs, meta, generatedAt);
  mkdirSync(RAW_DIR, { recursive: true });
  mkdirSync(dirname(GENERATED_SOL_PATH), { recursive: true });
  if (!offline) {
    await Bun.write(PERP_DEXS_PATH, pretty(perpDexs));
    await Bun.write(META_PATH, pretty(meta));
  }
  await Bun.write(MANIFEST_PATH, pretty(manifest));
  await Bun.write(GENERATED_SOL_PATH, formatSolidity(generateSolidity(manifest)));
  console.log(`refreshed ${manifest.assets.length} assets; root ${manifest.manifestRoot}`);
}

async function check(checkLive: boolean): Promise<void> {
  const [catalog, perpDexs, meta, checkedManifest] = await Promise.all([
    readJson<Catalog>(SPEC_PATH),
    readJson<Array<PerpDex | null>>(PERP_DEXS_PATH),
    readJson<MetaResponse>(META_PATH),
    readJson<Manifest>(MANIFEST_PATH),
  ]);
  const regenerated = buildManifest(catalog, perpDexs, meta, checkedManifest.generatedAt);
  const expectedManifest = pretty(regenerated);
  const actualManifest = await Bun.file(MANIFEST_PATH).text();
  if (actualManifest !== expectedManifest) fail(`checked manifest is stale; run with --refresh`);
  const expectedSolidity = formatSolidity(generateSolidity(regenerated));
  const actualSolidity = await Bun.file(GENERATED_SOL_PATH).text();
  if (actualSolidity !== expectedSolidity) fail(`generated Solidity is stale; run with --refresh`);
  console.log(
    `offline manifest check passed: ${regenerated.assets.length} assets, root ${regenerated.manifestRoot}`,
  );
  if (checkLive) await liveVerify(regenerated);
}

const args = new Set(Bun.argv.slice(2));
if (args.has("--refresh")) {
  await refresh(false);
} else if (args.has("--refresh-offline")) {
  await refresh(true);
} else {
  await check(args.has("--live"));
}
