import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

type JsonObject = Record<string, unknown>;

type RiskConfig = {
  maxAbsWeightBps: number;
  minLeverageBps: number;
  maxLeverageBps: number;
  maxSlippageBps: number;
  enabled: boolean;
};

type AssetConfig = {
  id: number;
  layer: number;
  layerName: string;
  displayName: string;
  symbol: string;
  venueSymbol: string;
  perpDexIndex: number;
  perpIndex: number;
  readPerpIndex: number;
  actionAssetId: number;
  marginTableId: number;
  sizeDecimals: number;
  maxPriceDecimals: number;
  venueMaxLeverage: number;
  marginMode: number;
  marginModeName: string;
  onlyIsolated: boolean;
  isDelisted: boolean;
  initialTargetWeightBps: number;
  risk: RiskConfig;
};

type Snapshot = {
  manifestRoot: string;
  sourceMetadataSha256: string;
  assetCount: number;
  assets: AssetConfig[];
};

const scriptDirectory = dirname(fileURLToPath(import.meta.url));
const contractsDirectory = resolve(scriptDirectory, "..");
const inputPath = resolve(contractsDirectory, "config/canonical-assets.json");
const outputPath = resolve(
  contractsDirectory,
  "script/deploy/CanonicalDeploymentAssets.sol",
);

const EXPECTED_ASSET_COUNT = 68;
const BPS = 10_000;
const PERP_DEX_STRIDE = 10_000;
const ACTION_ASSET_OFFSET = 100_000;
const MAX_SLIPPAGE_BPS = 500;

const layers = [
  { id: 0, name: "ENERGY", count: 6, targetWeightBps: 2_000 },
  { id: 1, name: "CHIPS", count: 21, targetWeightBps: 2_000 },
  { id: 2, name: "INFRASTRUCTURE", count: 18, targetWeightBps: 2_000 },
  { id: 3, name: "MODELS", count: 9, targetWeightBps: 2_000 },
  { id: 4, name: "APPLICATIONS", count: 14, targetWeightBps: 2_000 },
] as const;

const marginModes = [
  { id: 0, name: "CROSS" },
  { id: 1, name: "NO_CROSS" },
  { id: 2, name: "STRICT_ISOLATED" },
] as const;

function fail(message: string): never {
  throw new Error("canonical asset validation failed: " + message);
}

function asObject(value: unknown, path: string): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail(path + " must be an object");
  }
  return value as JsonObject;
}

function asArray(value: unknown, path: string): unknown[] {
  if (!Array.isArray(value)) fail(path + " must be an array");
  return value;
}

function asString(value: unknown, path: string): string {
  if (typeof value !== "string") fail(path + " must be a string");
  return value;
}

function asBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(path + " must be a boolean");
  return value;
}

function asInteger(
  value: unknown,
  path: string,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    fail(
      path +
        " must be an integer in [" +
        String(minimum) +
        ", " +
        String(maximum) +
        "]",
    );
  }
  return value;
}

function assertExactKeys(
  value: JsonObject,
  expected: readonly string[],
  path: string,
): void {
  const actual = Object.keys(value).sort();
  const wanted = [...expected].sort();
  if (
    actual.length !== wanted.length ||
    actual.some((key, index) => key !== wanted[index])
  ) {
    fail(path + " keys must be exactly: " + wanted.join(", "));
  }
}

function assertEqual<T>(actual: T, expected: T, path: string): void {
  if (actual !== expected) {
    fail(path + " is " + String(actual) + "; expected " + String(expected));
  }
}

function assertBytes32(value: string, path: string, prefix: boolean): void {
  const pattern = prefix ? /^0x[0-9a-f]{64}$/ : /^[0-9a-f]{64}$/;
  if (!pattern.test(value)) {
    fail(
      path +
        " must be a lowercase 32-byte hex value" +
        (prefix ? "" : " without 0x"),
    );
  }
}

function requireUnique<T>(set: Set<T>, value: T, path: string): void {
  if (set.has(value)) fail(path + " duplicates " + String(value));
  set.add(value);
}

function parseRisk(value: unknown, path: string): RiskConfig {
  const risk = asObject(value, path);
  assertExactKeys(
    risk,
    [
      "maxAbsWeightBps",
      "minLeverageBps",
      "maxLeverageBps",
      "maxSlippageBps",
      "enabled",
    ],
    path,
  );

  return {
    maxAbsWeightBps: asInteger(
      risk.maxAbsWeightBps,
      path + ".maxAbsWeightBps",
      0,
      BPS,
    ),
    minLeverageBps: asInteger(
      risk.minLeverageBps,
      path + ".minLeverageBps",
      BPS,
      1_000_000,
    ),
    maxLeverageBps: asInteger(
      risk.maxLeverageBps,
      path + ".maxLeverageBps",
      BPS,
      1_000_000,
    ),
    maxSlippageBps: asInteger(
      risk.maxSlippageBps,
      path + ".maxSlippageBps",
      0,
      MAX_SLIPPAGE_BPS,
    ),
    enabled: asBoolean(risk.enabled, path + ".enabled"),
  };
}

function parseAsset(value: unknown, index: number): AssetConfig {
  const path = "assets[" + String(index) + "]";
  const asset = asObject(value, path);
  assertExactKeys(
    asset,
    [
      "id",
      "layer",
      "layerName",
      "displayName",
      "symbol",
      "venueSymbol",
      "perpDexIndex",
      "perpIndex",
      "readPerpIndex",
      "actionAssetId",
      "marginTableId",
      "sizeDecimals",
      "maxPriceDecimals",
      "venueMaxLeverage",
      "marginMode",
      "marginModeName",
      "onlyIsolated",
      "isDelisted",
      "initialTargetWeightBps",
      "risk",
    ],
    path,
  );

  const parsed: AssetConfig = {
    id: asInteger(asset.id, path + ".id", 0, 65_535),
    layer: asInteger(asset.layer, path + ".layer", 0, layers.length - 1),
    layerName: asString(asset.layerName, path + ".layerName"),
    displayName: asString(asset.displayName, path + ".displayName"),
    symbol: asString(asset.symbol, path + ".symbol"),
    venueSymbol: asString(asset.venueSymbol, path + ".venueSymbol"),
    perpDexIndex: asInteger(asset.perpDexIndex, path + ".perpDexIndex", 0, 255),
    perpIndex: asInteger(asset.perpIndex, path + ".perpIndex", 0, 65_535),
    readPerpIndex: asInteger(
      asset.readPerpIndex,
      path + ".readPerpIndex",
      0,
      4_294_967_295,
    ),
    actionAssetId: asInteger(
      asset.actionAssetId,
      path + ".actionAssetId",
      0,
      4_294_967_295,
    ),
    marginTableId: asInteger(
      asset.marginTableId,
      path + ".marginTableId",
      0,
      4_294_967_295,
    ),
    sizeDecimals: asInteger(asset.sizeDecimals, path + ".sizeDecimals", 0, 255),
    maxPriceDecimals: asInteger(
      asset.maxPriceDecimals,
      path + ".maxPriceDecimals",
      0,
      255,
    ),
    venueMaxLeverage: asInteger(
      asset.venueMaxLeverage,
      path + ".venueMaxLeverage",
      1,
      255,
    ),
    marginMode: asInteger(
      asset.marginMode,
      path + ".marginMode",
      0,
      marginModes.length - 1,
    ),
    marginModeName: asString(asset.marginModeName, path + ".marginModeName"),
    onlyIsolated: asBoolean(asset.onlyIsolated, path + ".onlyIsolated"),
    isDelisted: asBoolean(asset.isDelisted, path + ".isDelisted"),
    initialTargetWeightBps: asInteger(
      asset.initialTargetWeightBps,
      path + ".initialTargetWeightBps",
      -2_147_483_648,
      2_147_483_647,
    ),
    risk: parseRisk(asset.risk, path + ".risk"),
  };

  if (!/^[A-Z0-9]{1,32}$/.test(parsed.symbol)) {
    fail(path + ".symbol must be 1-32 uppercase ASCII letters or digits");
  }
  if (Buffer.byteLength(parsed.displayName, "utf8") === 0 || Buffer.byteLength(parsed.displayName, "utf8") > 64) {
    fail(path + ".displayName must be 1-64 UTF-8 bytes");
  }
  assertEqual(parsed.venueSymbol, "xyz:" + parsed.symbol, path + ".venueSymbol");

  assertEqual(parsed.layerName, layers[parsed.layer].name, path + ".layerName");
  assertEqual(
    parsed.marginModeName,
    marginModes[parsed.marginMode].name,
    path + ".marginModeName",
  );

  if ((parsed.marginMode === 0) === parsed.onlyIsolated) {
    fail(
      path +
        ".onlyIsolated must be false for CROSS and true for isolated modes",
    );
  }
  if (parsed.sizeDecimals + parsed.maxPriceDecimals !== 6) {
    fail(path + " price and size decimals must sum to 6");
  }
  if (parsed.risk.minLeverageBps > parsed.risk.maxLeverageBps) {
    fail(path + ".risk leverage minimum exceeds its maximum");
  }
  if (parsed.risk.maxLeverageBps > parsed.venueMaxLeverage * BPS) {
    fail(path + ".risk leverage exceeds the venue maximum");
  }
  if (Math.abs(parsed.initialTargetWeightBps) > parsed.risk.maxAbsWeightBps) {
    fail(path + " initial target exceeds its absolute-weight cap");
  }
  if (
    (!parsed.risk.enabled || parsed.isDelisted) &&
    parsed.initialTargetWeightBps !== 0
  ) {
    fail(path + " disabled or delisted assets must have a zero target");
  }

  return parsed;
}

function readLayerMap(value: unknown, path: string): Record<string, number> {
  const record = asObject(value, path);
  assertExactKeys(
    record,
    layers.map((layer) => layer.name),
    path,
  );

  return Object.fromEntries(
    layers.map((layer) => [
      layer.name,
      asInteger(record[layer.name], path + "." + layer.name, 0, 65_535),
    ]),
  );
}

function validateSnapshot(raw: unknown): Snapshot {
  const root = asObject(raw, "root");
  assertExactKeys(
    root,
    [
      "schemaVersion",
      "source",
      "network",
      "chainId",
      "venue",
      "venuePrefix",
      "perpDexIndex",
      "universeLength",
      "collateralToken",
      "manifestRoot",
      "sourceMetadataSha256",
      "assetCount",
      "initialGrossExposureBps",
      "initialNetExposureBps",
      "layerCounts",
      "layerTargetWeightBps",
      "assets",
    ],
    "root",
  );

  assertEqual(
    asInteger(root.schemaVersion, "schemaVersion", 1, 1),
    1,
    "schemaVersion",
  );
  assertEqual(asString(root.network, "network"), "HyperEVM Mainnet", "network");
  assertEqual(
    asInteger(root.chainId, "chainId", 0, Number.MAX_SAFE_INTEGER),
    999,
    "chainId",
  );
  assertEqual(asString(root.venue, "venue"), "xyz", "venue");
  assertEqual(asString(root.venuePrefix, "venuePrefix"), "xyz:", "venuePrefix");

  const perpDexIndex = asInteger(root.perpDexIndex, "perpDexIndex", 0, 255);
  assertEqual(perpDexIndex, 1, "perpDexIndex");
  const universeLength = asInteger(
    root.universeLength,
    "universeLength",
    1,
    65_535,
  );
  assertEqual(
    asInteger(root.collateralToken, "collateralToken", 0, 4_294_967_295),
    0,
    "collateralToken",
  );

  const manifestRoot = asString(root.manifestRoot, "manifestRoot");
  assertBytes32(manifestRoot, "manifestRoot", true);
  const sourceMetadataSha256 = asString(
    root.sourceMetadataSha256,
    "sourceMetadataSha256",
  );
  assertBytes32(sourceMetadataSha256, "sourceMetadataSha256", true);

  const source = asObject(root.source, "source");
  assertExactKeys(
    source,
    [
      "upstreamIssue",
      "upstreamPath",
      "upstreamSchemaVersion",
      "generatedAt",
      "endpoint",
      "perpDexsRequest",
      "metaRequest",
      "perpDexsSha256",
      "metaSha256",
      "note",
    ],
    "source",
  );
  assertEqual(
    asInteger(source.upstreamIssue, "source.upstreamIssue", 1, 1_000_000),
    5,
    "source.upstreamIssue",
  );
  assertEqual(
    asString(source.upstreamPath, "source.upstreamPath"),
    "contracts/deployments/hypercore-mainnet/asset-registry.manifest.json",
    "source.upstreamPath",
  );
  assertEqual(
    asInteger(
      source.upstreamSchemaVersion,
      "source.upstreamSchemaVersion",
      1,
      1_000,
    ),
    3,
    "source.upstreamSchemaVersion",
  );
  const generatedAt = asString(source.generatedAt, "source.generatedAt");
  if (!Number.isFinite(Date.parse(generatedAt))) {
    fail("source.generatedAt must be an ISO-8601 timestamp");
  }
  assertEqual(
    asString(source.endpoint, "source.endpoint"),
    "https://api.hyperliquid.xyz/info",
    "source.endpoint",
  );

  const perpDexsRequest = asObject(
    source.perpDexsRequest,
    "source.perpDexsRequest",
  );
  assertExactKeys(perpDexsRequest, ["type"], "source.perpDexsRequest");
  assertEqual(
    asString(perpDexsRequest.type, "source.perpDexsRequest.type"),
    "perpDexs",
    "source.perpDexsRequest.type",
  );
  const metaRequest = asObject(source.metaRequest, "source.metaRequest");
  assertExactKeys(metaRequest, ["type", "dex"], "source.metaRequest");
  assertEqual(
    asString(metaRequest.type, "source.metaRequest.type"),
    "meta",
    "source.metaRequest.type",
  );
  assertEqual(
    asString(metaRequest.dex, "source.metaRequest.dex"),
    "xyz",
    "source.metaRequest.dex",
  );
  assertBytes32(
    asString(source.perpDexsSha256, "source.perpDexsSha256"),
    "source.perpDexsSha256",
    false,
  );
  const nestedSourceSha256 = asString(source.metaSha256, "source.metaSha256");
  assertBytes32(nestedSourceSha256, "source.metaSha256", false);
  assertEqual(
    sourceMetadataSha256,
    "0x" + nestedSourceSha256,
    "sourceMetadataSha256",
  );
  if (asString(source.note, "source.note").length === 0) {
    fail("source.note must preserve the upstream provenance warning");
  }

  const assetCount = asInteger(root.assetCount, "assetCount", 0, 65_535);
  assertEqual(assetCount, EXPECTED_ASSET_COUNT, "assetCount");
  const declaredLayerCounts = readLayerMap(root.layerCounts, "layerCounts");
  const declaredLayerWeights = readLayerMap(
    root.layerTargetWeightBps,
    "layerTargetWeightBps",
  );

  const rawAssets = asArray(root.assets, "assets");
  assertEqual(rawAssets.length, assetCount, "assets.length");
  const assets = rawAssets.map(parseAsset);

  const symbols = new Set<string>();
  const perpIndexes = new Set<number>();
  const readIndexes = new Set<number>();
  const actionIndexes = new Set<number>();
  const actualLayerCounts = Array<number>(layers.length).fill(0);
  const actualLayerWeights = Array<number>(layers.length).fill(0);
  let grossWeight = 0;
  let netWeight = 0;

  for (const [index, asset] of assets.entries()) {
    const path = "assets[" + String(index) + "]";
    assertEqual(asset.id, index, path + ".id");
    assertEqual(asset.perpDexIndex, perpDexIndex, path + ".perpDexIndex");
    if (asset.perpIndex >= universeLength) {
      fail(path + ".perpIndex is outside the checked universe");
    }
    assertEqual(
      asset.readPerpIndex,
      asset.perpDexIndex * PERP_DEX_STRIDE + asset.perpIndex,
      path + ".readPerpIndex",
    );
    assertEqual(
      asset.actionAssetId,
      ACTION_ASSET_OFFSET + asset.readPerpIndex,
      path + ".actionAssetId",
    );

    requireUnique(symbols, asset.symbol, path + ".symbol");
    requireUnique(perpIndexes, asset.perpIndex, path + ".perpIndex");
    requireUnique(readIndexes, asset.readPerpIndex, path + ".readPerpIndex");
    requireUnique(actionIndexes, asset.actionAssetId, path + ".actionAssetId");

    actualLayerCounts[asset.layer] += 1;
    actualLayerWeights[asset.layer] += asset.initialTargetWeightBps;
    grossWeight += Math.abs(asset.initialTargetWeightBps);
    netWeight += asset.initialTargetWeightBps;
  }

  for (const layer of layers) {
    assertEqual(
      declaredLayerCounts[layer.name],
      layer.count,
      "layerCounts." + layer.name,
    );
    assertEqual(
      actualLayerCounts[layer.id],
      layer.count,
      "actual layer count " + layer.name,
    );
    assertEqual(
      declaredLayerWeights[layer.name],
      layer.targetWeightBps,
      "layerTargetWeightBps." + layer.name,
    );
    assertEqual(
      actualLayerWeights[layer.id],
      layer.targetWeightBps,
      "actual layer target " + layer.name,
    );
  }

  const declaredGross = asInteger(
    root.initialGrossExposureBps,
    "initialGrossExposureBps",
    0,
    BPS,
  );
  const declaredNet = asInteger(
    root.initialNetExposureBps,
    "initialNetExposureBps",
    -BPS,
    BPS,
  );
  assertEqual(declaredGross, BPS, "initialGrossExposureBps");
  assertEqual(declaredNet, BPS, "initialNetExposureBps");
  assertEqual(grossWeight, declaredGross, "computed gross target weight");
  assertEqual(netWeight, declaredNet, "computed net target weight");

  return {
    manifestRoot,
    sourceMetadataSha256,
    assetCount,
    assets,
  };
}

function solidityInteger(value: number): string {
  const sign = value < 0 ? "-" : "";
  const digits = String(Math.abs(value));
  return sign + digits.replace(/\B(?=(\d{3})+(?!\d))/g, "_");
}

function generateSolidity(snapshot: Snapshot): string {
  const lines = [
    "// SPDX-License-Identifier: MIT",
    "// This file is generated by contracts/scripts/generate-deployment-assets.ts.",
    "// Source: contracts/config/canonical-assets.json. Do not edit manually.",
    "pragma solidity >=0.8.24 <0.9.0;",
    "",
    'import { DeploymentTypes } from "./DeploymentTypes.sol";',
    "",
    "library CanonicalDeploymentAssets {",
    "    uint16 internal constant ASSET_COUNT = " +
      String(snapshot.assetCount) +
      ";",
    "    bytes32 internal constant MANIFEST_ROOT = " +
      snapshot.manifestRoot +
      ";",
    "    bytes32 internal constant SOURCE_METADATA_SHA256 =",
    "        " + snapshot.sourceMetadataSha256 + ";",
    "",
    "    function all() internal pure returns (DeploymentTypes.AssetConfig[] memory assets) {",
    "        assets = new DeploymentTypes.AssetConfig[](ASSET_COUNT);",
  ];

  for (const asset of snapshot.assets) {
    lines.push(
      "        assets[" +
        String(asset.id) +
        "] = DeploymentTypes.AssetConfig({",
      "            id: " + String(asset.id) + ",",
      "            layer: " + String(asset.layer) + ",",
      "            perpDexIndex: " + String(asset.perpDexIndex) + ",",
      "            perpIndex: " + solidityInteger(asset.perpIndex) + ",",
      "            readPerpIndex: " +
        solidityInteger(asset.readPerpIndex) +
        ",",
      "            actionAssetId: " +
        solidityInteger(asset.actionAssetId) +
        ",",
      "            marginTableId: " +
        solidityInteger(asset.marginTableId) +
        ",",
      "            sizeDecimals: " + String(asset.sizeDecimals) + ",",
      "            maxPriceDecimals: " + String(asset.maxPriceDecimals) + ",",
      "            venueMaxLeverage: " + String(asset.venueMaxLeverage) + ",",
      "            marginMode: " + String(asset.marginMode) + ",",
      "            onlyIsolated: " + String(asset.onlyIsolated) + ",",
      "            isDelisted: " + String(asset.isDelisted) + ",",
      "            displayName: " + JSON.stringify(asset.displayName) + ",",
      "            symbol: " + JSON.stringify(asset.symbol) + ",",
      "            venueSymbol: " + JSON.stringify(asset.venueSymbol) + ",",
      "            initialTargetWeightBps: " +
        solidityInteger(asset.initialTargetWeightBps) +
        ",",
      "            maxAbsWeightBps: " +
        solidityInteger(asset.risk.maxAbsWeightBps) +
        ",",
      "            minLeverageBps: " +
        solidityInteger(asset.risk.minLeverageBps) +
        ",",
      "            maxLeverageBps: " +
        solidityInteger(asset.risk.maxLeverageBps) +
        ",",
      "            maxSlippageBps: " +
        solidityInteger(asset.risk.maxSlippageBps) +
        ",",
      "            enabled: " + String(asset.risk.enabled),
      "        });",
    );
  }

  lines.push("    }", "}", "");
  return lines.join("\n");
}

function main(): void {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.length > 1 ||
    (arguments_.length === 1 && arguments_[0] !== "--check")
  ) {
    throw new Error(
      "usage: bun contracts/scripts/generate-deployment-assets.ts [--check]",
    );
  }

  const parsed = JSON.parse(readFileSync(inputPath, "utf8")) as unknown;
  const snapshot = validateSnapshot(parsed);
  const generated = generateSolidity(snapshot);

  if (arguments_[0] === "--check") {
    let current: string;
    try {
      current = readFileSync(outputPath, "utf8");
    } catch {
      throw new Error(
        outputPath + " is missing; run the generator without --check",
      );
    }
    if (current !== generated) {
      throw new Error(
        outputPath + " is stale; run the generator without --check",
      );
    }
    console.log(
      "canonical deployment assets are current: " +
        String(snapshot.assetCount) +
        " assets, source " +
        snapshot.sourceMetadataSha256,
    );
    return;
  }

  writeFileSync(outputPath, generated);
  console.log(
    "generated " +
      String(snapshot.assetCount) +
      " canonical deployment assets at " +
      outputPath,
  );
}

main();
