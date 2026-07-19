#!/usr/bin/env bun

import { mkdir, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { basename } from "node:path";
import {
  DeploymentError,
  addressWord,
  decodeAbiString,
  decodePerpAssetInfo,
  infoApi,
  invariant,
  keccakHex,
  loadJson,
  normalizeAddress,
  normalizeHex,
  quantity,
  rejectSecretLikeKeys,
  rpc,
  rpcBatch,
  sha256File,
  sha256Text,
  word,
} from "./lib/deployment-utils";

interface NetworkManifest {
  schemaVersion: number;
  network: {
    name: string;
    slug: string;
    environment: "mainnet" | "testnet";
    chainId: number;
    rpcUrl: string;
    infoApiUrl: string;
  };
  deterministicDeployment: {
    factory: { address: string; runtimeCodeHash: string };
    registrySalt: string;
    vaultSalt: string;
    dualBlockDeployment: {
      usingBigBlocksRpcMethod: "eth_usingBigBlocks";
      bigBlockGasPriceRpcMethod: "eth_bigBlockGasPrice";
      bigBlockGasLimit: number;
      maxDeploymentGas: number;
      gasEstimateMultiplierPercent: number;
      recentBlockLookback: number;
    };
  };
  usdc: {
    address: string;
    decimals: number;
    name: string;
    symbol: string;
    proxyRuntimeCodeHash: string;
    implementationSlot: string;
    implementationAddress: string;
    implementationRuntimeCodeHash: string;
  };
  hyperCore: {
    coreWriter: { address: string; runtimeCodeHash: string };
    precompiles: {
      l1BlockNumber: { address: string };
      perpAssetInfo: { address: string };
      oraclePrice: { address: string };
      coreUserExists: { address: string };
    };
    perpDex: {
      name: string;
      index: number;
      observedUniverseCount: number;
      perpDexsResponseSha256: string;
      metaResponseSha256: string;
    };
  };
  canonicalAssets: {
    snapshotPath: string;
    snapshotSha256: string;
    manifestRoot: string;
    expectedCount: number;
    availableCount: number;
    canonicalAssetsAvailable: boolean;
    missingMarkets: string[];
  };
  roles: {
    requireDistinctAddresses: boolean;
    admin: RoleRule;
    manager: RoleRule;
    keeper: RoleRule;
    pauser: RoleRule;
    feeRecipient: RoleRule;
  };
  deploymentPolicy: {
    dryRunOnly: boolean;
    requireCleanGit: boolean;
    requireCodeHashMatch: boolean;
    requireHyperCoreActivation: boolean;
  };
  safetyDefaults: {
    launchModeValue: number;
    governanceDelaySeconds: number;
    rebalanceCooldownSeconds: number;
    withdrawalCooldownSeconds: number;
    maxDrawdownBps: number;
    maxDailyLossBps: number;
    minMarginBps: number;
    maxLeverageBps: number;
    maxGrossExposureUsd: number | string;
    maxPriceAge: number;
    defaultMarketCapUsd: number | string;
  };
}

interface RoleRule {
  addressEnv: string;
  mustHaveCode: boolean;
}

interface CanonicalAssetSnapshot {
  schemaVersion: number;
  chainId: number;
  venue: string;
  perpDexIndex: number;
  universeLength: number;
  manifestRoot: string;
  sourceMetadataSha256: string;
  assetCount: number;
  initialGrossExposureBps: number;
  initialNetExposureBps: number;
  source: { perpDexsSha256: string; metaSha256: string };
  assets: CanonicalAsset[];
}

interface CanonicalAsset {
  id: number;
  layer: number;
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
  onlyIsolated: boolean;
  isDelisted: boolean;
  initialTargetWeightBps: number;
  risk: {
    maxAbsWeightBps: number;
    minLeverageBps: number;
    maxLeverageBps: number;
    maxSlippageBps: number;
    enabled: boolean;
  };
}

interface MetaAsset {
  name: string;
  szDecimals: number;
  maxLeverage: number;
  marginTableId: number;
  onlyIsolated?: boolean;
  isDelisted?: boolean;
  marginMode?: string;
}

interface MetaResponse {
  universe: MetaAsset[];
  collateralToken: number;
}

interface RpcBlock {
  number: string;
  hash: string;
  timestamp: string;
  gasLimit: string;
}

interface FoundryBuildArtifact {
  bytecode: { object: string };
  metadata: {
    compiler: { version: string };
    language: string;
    settings: {
      optimizer: { enabled: boolean; runs: number };
      metadata: { bytecodeHash: string; appendCBOR: boolean };
      compilationTarget: Record<string, string>;
      evmVersion: string;
      viaIR: boolean;
    };
  };
}

async function writeExclusiveJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  let file: Awaited<ReturnType<typeof open>> | undefined;
  try {
    file = await open(path, "wx", 0o600);
    await file.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
    await file.sync();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new DeploymentError(`refusing to overwrite existing preflight attestation ${path}`);
    }
    throw error;
  } finally {
    await file?.close();
  }
}

const contractsDir = resolve(import.meta.dir, "..");
const repositoryRoot = resolve(contractsDir, "..");

function parseArguments(argv: string[]): { network: string; out?: string; checkOnly: boolean } {
  let network = "";
  let out: string | undefined;
  let checkOnly = false;
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    if (arg === "--network") network = argv[++i] ?? "";
    else if (arg === "--out") out = argv[++i];
    else if (arg === "--check-only") checkOnly = true;
    else throw new DeploymentError(`unknown argument ${arg}`);
  }
  invariant(network.length > 0, "--network is required");
  return { network, out, checkOnly };
}

function manifestPath(network: string): string {
  const normalized = network.toLowerCase();
  if (normalized === "mainnet" || normalized === "999" || normalized === "hyperevm-mainnet") {
    return resolve(contractsDir, "config/networks/hyperevm-mainnet.json");
  }
  if (normalized === "testnet" || normalized === "998" || normalized === "hyperevm-testnet") {
    return resolve(contractsDir, "config/networks/hyperevm-testnet.json");
  }
  throw new DeploymentError(`unsupported network ${network}`);
}

function checkedSnapshotPath(path: string): string {
  const resolved = resolve(repositoryRoot, path);
  invariant(resolved.startsWith(`${contractsDir}/`), "asset snapshot must remain inside contracts/");
  return resolved;
}

function concatHex(left: string, right: string): string {
  return `0x${normalizeHex(left).slice(2)}${normalizeHex(right).slice(2)}`;
}

function artifactOutputPath(artifact: string): string {
  const separator = artifact.lastIndexOf(":");
  invariant(separator > 0 && separator < artifact.length - 1, `malformed Foundry artifact name ${artifact}`);
  const source = artifact.slice(0, separator);
  const contract = artifact.slice(separator + 1);
  invariant(
    !source.startsWith("/") && !source.split("/").includes("..") && source.endsWith(".sol"),
    "Foundry artifact source must be a relative Solidity path",
  );
  invariant(/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(contract), "malformed Foundry contract name");
  return resolve(contractsDir, "out", basename(source), `${contract}.json`);
}

function validateBuildArtifact(artifact: FoundryBuildArtifact, artifactName: string, label: string): void {
  const creationCode = normalizeHex(artifact.bytecode.object);
  invariant(creationCode !== "0x", `${label} build artifact has empty creation code`);
  const separator = artifactName.lastIndexOf(":");
  const source = artifactName.slice(0, separator);
  const contract = artifactName.slice(separator + 1);
  const settings = artifact.metadata.settings;
  invariant(artifact.metadata.language === "Solidity", `${label} build artifact language mismatch`);
  invariant(artifact.metadata.compiler.version.startsWith("0.8.26+"), `${label} build artifact compiler mismatch`);
  invariant(settings.evmVersion === "cancun" && settings.viaIR, `${label} build artifact EVM settings mismatch`);
  invariant(
    settings.optimizer.enabled && settings.optimizer.runs === 200,
    `${label} build artifact optimizer settings mismatch`,
  );
  invariant(
    settings.metadata.bytecodeHash === "none" && !settings.metadata.appendCBOR,
    `${label} build artifact metadata settings mismatch`,
  );
  invariant(
    Object.keys(settings.compilationTarget).length === 1 && settings.compilationTarget[source] === contract,
    `${label} build artifact compilation target mismatch`,
  );
}

function create2Address(factory: string, salt: string, initCodeHash: string): string {
  const digest = keccakHex(
    `0xff${normalizeAddress(factory).slice(2)}${normalizeHex(salt).slice(2)}${normalizeHex(initCodeHash).slice(2)}`,
  );
  return normalizeAddress(`0x${digest.slice(-40)}`);
}

function forceReviewedBuild(): void {
  const build = Bun.spawnSync(["forge", "build", "--force"], {
    cwd: contractsDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  invariant(build.exitCode === 0, "clean Foundry rebuild failed; run forge build --force for diagnostics");
}

function encodeVaultConstructorArguments(
  manifest: NetworkManifest,
  registry: string,
  recipients: Record<string, string>,
): string {
  const safety = manifest.safetyDefaults;
  const encodedWords = [
    addressWord(manifest.usdc.address),
    addressWord(registry),
    addressWord(recipients.admin),
    addressWord(recipients.manager),
    addressWord(recipients.keeper),
    addressWord(recipients.pauser),
    addressWord(recipients.feeRecipient),
    word(BigInt(safety.governanceDelaySeconds)),
    word(BigInt(safety.rebalanceCooldownSeconds)),
    word(BigInt(safety.withdrawalCooldownSeconds)),
    word(BigInt(safety.launchModeValue)),
    word(BigInt(safety.maxDrawdownBps)),
    word(BigInt(safety.maxDailyLossBps)),
    word(BigInt(safety.minMarginBps)),
    word(BigInt(safety.maxLeverageBps)),
    word(BigInt(safety.maxGrossExposureUsd)),
    word(BigInt(safety.maxPriceAge)),
    word(BigInt(safety.defaultMarketCapUsd)),
  ];
  return `0x${encodedWords.join("")}`;
}

async function deploymentIntent(manifest: NetworkManifest, recipients: Record<string, string>) {
  const registryArtifact =
    process.env.CAKE_ASSET_REGISTRY_ARTIFACT ?? "src/registry/CakeAssetRegistry.sol:CakeAssetRegistry";
  const vaultArtifact = process.env.CAKE_VAULT_ARTIFACT ?? "src/CakeVault.sol:CakeVault";
  const registryBuildPath = artifactOutputPath(registryArtifact);
  const vaultBuildPath = artifactOutputPath(vaultArtifact);
  const [registryBuild, vaultBuild] = await Promise.all([
    loadJson<FoundryBuildArtifact>(registryBuildPath),
    loadJson<FoundryBuildArtifact>(vaultBuildPath),
  ]);
  validateBuildArtifact(registryBuild, registryArtifact, "registry");
  validateBuildArtifact(vaultBuild, vaultArtifact, "vault");
  const registryConstructorArguments = `0x${addressWord(recipients.admin)}`;
  const registryInitCode = concatHex(registryBuild.bytecode.object, registryConstructorArguments);
  const registryInitCodeHash = keccakHex(registryInitCode);
  const registry = create2Address(
    manifest.deterministicDeployment.factory.address,
    manifest.deterministicDeployment.registrySalt,
    registryInitCodeHash,
  );
  const vaultConstructorArguments = encodeVaultConstructorArguments(manifest, registry, recipients);
  const vaultInitCode = concatHex(vaultBuild.bytecode.object, vaultConstructorArguments);
  const vaultInitCodeHash = keccakHex(vaultInitCode);
  const vault = create2Address(
    manifest.deterministicDeployment.factory.address,
    manifest.deterministicDeployment.vaultSalt,
    vaultInitCodeHash,
  );
  return {
    factory: normalizeAddress(manifest.deterministicDeployment.factory.address),
    registry: {
      artifact: registryArtifact,
      salt: normalizeHex(manifest.deterministicDeployment.registrySalt),
      initCodeHash: registryInitCodeHash,
      predictedAddress: registry,
      buildArtifactSha256: await sha256File(registryBuildPath),
      factoryCalldata: concatHex(manifest.deterministicDeployment.registrySalt, registryInitCode),
    },
    vault: {
      artifact: vaultArtifact,
      salt: normalizeHex(manifest.deterministicDeployment.vaultSalt),
      initCodeHash: vaultInitCodeHash,
      predictedAddress: vault,
      buildArtifactSha256: await sha256File(vaultBuildPath),
      factoryCalldata: concatHex(manifest.deterministicDeployment.vaultSalt, vaultInitCode),
    },
  };
}

interface DeploymentGasCheck {
  alreadyDeployed: boolean;
  estimatedGas: string | null;
}

async function validateDualBlockDeployment(
  manifest: NetworkManifest,
  rpcUrl: string,
  latestBlock: number,
  deployer: string | null,
  intent: Awaited<ReturnType<typeof deploymentIntent>> | null,
): Promise<{
  usingBigBlocks: boolean | null;
  bigBlockGasPrice: string;
  observedBigBlock: { number: number; hash: string; gasLimit: number };
  registry: DeploymentGasCheck | null;
  vault: DeploymentGasCheck | null;
}> {
  const policy = manifest.deterministicDeployment.dualBlockDeployment;
  invariant(policy.bigBlockGasLimit === 30_000_000, "checked big-block gas limit changed");
  invariant(policy.maxDeploymentGas > 0 && policy.maxDeploymentGas < policy.bigBlockGasLimit, "invalid deployment gas ceiling");
  invariant(
    policy.gasEstimateMultiplierPercent >= 100 &&
      Math.ceil((policy.maxDeploymentGas * policy.gasEstimateMultiplierPercent) / 100) <= policy.bigBlockGasLimit,
    "deployment gas ceiling and multiplier exceed a big block",
  );
  invariant(
    Number.isSafeInteger(policy.recentBlockLookback) && policy.recentBlockLookback >= 64 && policy.recentBlockLookback <= 512,
    "invalid big-block observation window",
  );

  const blockNumbers = Array.from({ length: Math.min(policy.recentBlockLookback, latestBlock) }, (_, index) =>
    latestBlock - index,
  );
  const blocks = await rpcBatch<RpcBlock>(
    rpcUrl,
    blockNumbers.map((number) => ({ method: "eth_getBlockByNumber", params: [`0x${number.toString(16)}`, false] })),
  );
  const observed = blocks.find((block) => quantity(block.gasLimit, "block gas limit") === BigInt(policy.bigBlockGasLimit));
  invariant(observed, `no ${policy.bigBlockGasLimit}-gas HyperEVM big block was observed in the checked window`);
  const observedNumber = Number(quantity(observed.number, "big block number"));
  invariant(Number.isSafeInteger(observedNumber), "big block number is too large");
  const observedHash = normalizeHex(observed.hash);
  invariant(observedHash.length === 66, "big block hash is malformed");

  const bigBlockGasPriceHex = await rpc<string>(rpcUrl, policy.bigBlockGasPriceRpcMethod, []);
  const bigBlockGasPrice = quantity(bigBlockGasPriceHex, "big-block gas price");
  invariant(bigBlockGasPrice > 0n, "big-block gas price is zero");
  // Probe the address-scoped method even in check-only mode so a non-HyperEVM RPC fails closed.
  const probeAddress = deployer ?? manifest.deterministicDeployment.factory.address;
  const usingBigBlocksResult = await rpc<boolean>(rpcUrl, policy.usingBigBlocksRpcMethod, [probeAddress]);
  invariant(typeof usingBigBlocksResult === "boolean", "eth_usingBigBlocks returned a non-boolean result");

  if (!deployer || !intent) {
    return {
      usingBigBlocks: null,
      bigBlockGasPrice: bigBlockGasPrice.toString(),
      observedBigBlock: { number: observedNumber, hash: observedHash, gasLimit: policy.bigBlockGasLimit },
      registry: null,
      vault: null,
    };
  }
  invariant(usingBigBlocksResult, "deployment signer is not opted into HyperEVM big blocks");
  const deployerExistsResult = normalizeHex(
    await rpc<string>(rpcUrl, "eth_call", [
      { to: manifest.hyperCore.precompiles.coreUserExists.address, data: `0x${addressWord(deployer)}` },
      "latest",
    ]),
  );
  invariant(
    deployerExistsResult.length === 66 && BigInt(deployerExistsResult) === 1n,
    "deployment signer must already be a HyperCore user before enabling big blocks",
  );

  async function estimate(target: { predictedAddress: string; factoryCalldata: string }, label: string): Promise<DeploymentGasCheck> {
    const code = normalizeHex(await rpc<string>(rpcUrl, "eth_getCode", [target.predictedAddress, "latest"]));
    if (code !== "0x") return { alreadyDeployed: true, estimatedGas: null };
    const estimate = quantity(
      await rpc<string>(rpcUrl, "eth_estimateGas", [
        {
          from: deployer,
          to: manifest.deterministicDeployment.factory.address,
          data: target.factoryCalldata,
          value: "0x0",
          gasPrice: bigBlockGasPriceHex,
        },
      ]),
      `${label} deployment gas estimate`,
    );
    invariant(estimate > 0n && estimate <= BigInt(policy.maxDeploymentGas), `${label} deployment exceeds the checked gas ceiling`);
    return { alreadyDeployed: false, estimatedGas: estimate.toString() };
  }

  const [registry, vault] = await Promise.all([
    estimate(intent.registry, "registry"),
    estimate(intent.vault, "vault"),
  ]);
  return {
    usingBigBlocks: true,
    bigBlockGasPrice: bigBlockGasPrice.toString(),
    observedBigBlock: { number: observedNumber, hash: observedHash, gasLimit: policy.bigBlockGasLimit },
    registry,
    vault,
  };
}

export function validateCanonicalSnapshot(snapshot: CanonicalAssetSnapshot): void {
  invariant(snapshot.schemaVersion === 1, "unsupported canonical asset snapshot schema");
  invariant(snapshot.chainId === 999, "canonical asset snapshot must be sourced from mainnet");
  invariant(snapshot.venue === "xyz", "canonical asset venue must be xyz");
  invariant(snapshot.perpDexIndex === 1, "canonical XYZ dex index must be 1");
  invariant(snapshot.assetCount === 68 && snapshot.assets.length === 68, "canonical asset count must be exactly 68");
  invariant(snapshot.initialGrossExposureBps === 10_000, "initial gross target must equal 10,000 bps");
  invariant(snapshot.initialNetExposureBps === 10_000, "initial net target must equal 10,000 bps");
  invariant(
    snapshot.source.metaSha256.toLowerCase() === snapshot.sourceMetadataSha256.replace(/^0x/, "").toLowerCase(),
    "snapshot metadata hash does not match its source record",
  );

  const symbols = new Set<string>();
  const readIndexes = new Set<number>();
  const actionIds = new Set<number>();
  const layerTargets = [0, 0, 0, 0, 0];
  let gross = 0;
  let net = 0;
  for (const [index, asset] of snapshot.assets.entries()) {
    invariant(asset.id === index, `asset ${index} has a noncanonical ID`);
    invariant(asset.layer >= 0 && asset.layer < 5, `asset ${index} has an invalid layer`);
    invariant(asset.perpDexIndex === snapshot.perpDexIndex, `asset ${index} has the wrong dex index`);
    invariant(asset.perpIndex >= 0 && asset.perpIndex < snapshot.universeLength, `asset ${index} has an invalid perp index`);
    invariant(asset.readPerpIndex === asset.perpDexIndex * 10_000 + asset.perpIndex, `asset ${index} has a wrong read index`);
    invariant(asset.actionAssetId === 100_000 + asset.readPerpIndex, `asset ${index} has a wrong action asset ID`);
    invariant(asset.sizeDecimals >= 0 && asset.sizeDecimals <= 6, `asset ${index} has invalid size decimals`);
    invariant(asset.maxPriceDecimals === 6 - asset.sizeDecimals, `asset ${index} has invalid price decimals`);
    invariant(asset.venueMaxLeverage > 0, `asset ${index} has invalid venue leverage`);
    invariant(asset.marginMode >= 0 && asset.marginMode <= 2, `asset ${index} has an invalid margin mode`);
    invariant((asset.marginMode === 0) !== asset.onlyIsolated, `asset ${index} has inconsistent isolation flags`);
    invariant(
      new TextEncoder().encode(asset.displayName).length > 0 && new TextEncoder().encode(asset.displayName).length <= 64,
      `asset ${index} has an invalid display name`,
    );
    invariant(/^[A-Z0-9]{1,32}$/.test(asset.symbol), `asset ${index} has an invalid symbol`);
    invariant(asset.venueSymbol === `xyz:${asset.symbol}`, `asset ${index} has an invalid venue symbol`);
    invariant(asset.initialTargetWeightBps >= 0, `asset ${index} has a negative launch target`);
    invariant(asset.risk.enabled, `asset ${index} is disabled with a launch target`);
    invariant(
      asset.initialTargetWeightBps <= asset.risk.maxAbsWeightBps,
      `asset ${index} launch target exceeds its cap`,
    );
    invariant(asset.risk.minLeverageBps <= asset.risk.maxLeverageBps, `asset ${index} has an inverted leverage band`);
    invariant(
      asset.risk.maxLeverageBps <= asset.venueMaxLeverage * 10_000,
      `asset ${index} risk leverage exceeds the venue cap`,
    );
    invariant(asset.risk.maxSlippageBps <= 500, `asset ${index} has excessive slippage`);
    invariant(!asset.isDelisted, `asset ${index} is delisted in the checked snapshot`);
    invariant(!symbols.has(asset.symbol), `duplicate canonical symbol ${asset.symbol}`);
    invariant(!readIndexes.has(asset.readPerpIndex), `duplicate read perp index ${asset.readPerpIndex}`);
    invariant(!actionIds.has(asset.actionAssetId), `duplicate action asset ID ${asset.actionAssetId}`);
    symbols.add(asset.symbol);
    readIndexes.add(asset.readPerpIndex);
    actionIds.add(asset.actionAssetId);
    gross += Math.abs(asset.initialTargetWeightBps);
    net += asset.initialTargetWeightBps;
    layerTargets[asset.layer] += asset.initialTargetWeightBps;
  }
  invariant(gross === 10_000 && net === 10_000, "canonical target vector must sum to 10,000 bps");
  invariant(layerTargets.every((value) => value === 2_000), "each canonical layer must target exactly 2,000 bps");
}

async function validateCode(url: string, address: string, expectedHash: string, label: string): Promise<string> {
  const code = normalizeHex(await rpc<string>(url, "eth_getCode", [address, "latest"]));
  invariant(code !== "0x", `${label} has no code`);
  const actualHash = keccakHex(code);
  invariant(actualHash === expectedHash.toLowerCase(), `${label} runtime code hash changed`);
  return actualHash;
}

async function validateRecipients(
  manifest: NetworkManifest,
  url: string,
  checkOnly: boolean,
): Promise<Record<string, string>> {
  if (checkOnly) return {};
  const rules: Array<[string, RoleRule]> = [
    ["admin", manifest.roles.admin],
    ["manager", manifest.roles.manager],
    ["keeper", manifest.roles.keeper],
    ["pauser", manifest.roles.pauser],
    ["feeRecipient", manifest.roles.feeRecipient],
  ];
  const recipients: Record<string, string> = {};
  for (const [role, rule] of rules) {
    recipients[role] = normalizeAddress(process.env[rule.addressEnv] ?? "", `${role} recipient`);
  }
  if (manifest.roles.requireDistinctAddresses) {
    invariant(new Set(Object.values(recipients)).size === rules.length, "role recipients must be pairwise distinct");
  }

  const codeResults = await rpcBatch<string>(
    url,
    rules.map(([role]) => ({
      method: "eth_getCode",
      params: [recipients[role], "latest"],
    })),
  );
  rules.forEach(([role, rule], index) => {
    if (rule.mustHaveCode) invariant(normalizeHex(codeResults[index]) !== "0x", `${role} recipient must be a contract`);
  });
  return recipients;
}

async function validateLiveAssets(
  manifest: NetworkManifest,
  snapshot: CanonicalAssetSnapshot,
  rpcUrl: string,
  validateCanonicalAssets: boolean,
): Promise<void> {
  const perpDexs = await infoApi<Array<{ name?: string } | null>>(manifest.network.infoApiUrl, { type: "perpDexs" });
  invariant(
    sha256Text(perpDexs.raw).slice(2) === manifest.hyperCore.perpDex.perpDexsResponseSha256.toLowerCase(),
    "perp DEX metadata response changed from the reviewed snapshot",
  );
  const dexIndex = perpDexs.value.findIndex((entry) => entry?.name === manifest.hyperCore.perpDex.name);
  invariant(dexIndex === manifest.hyperCore.perpDex.index, "XYZ perp DEX index changed");

  const meta = await infoApi<MetaResponse>(manifest.network.infoApiUrl, {
    type: "meta",
    dex: manifest.hyperCore.perpDex.name,
  });
  invariant(
    sha256Text(meta.raw).slice(2) === manifest.hyperCore.perpDex.metaResponseSha256.toLowerCase(),
    "XYZ metadata response changed from the reviewed snapshot",
  );
  invariant(meta.value.universe.length === manifest.hyperCore.perpDex.observedUniverseCount, "XYZ universe length changed");
  if (!validateCanonicalAssets) return;

  const metadataCalls = snapshot.assets.map((asset) => ({
    method: "eth_call",
    params: [
      { to: manifest.hyperCore.precompiles.perpAssetInfo.address, data: `0x${word(BigInt(asset.readPerpIndex))}` },
      "latest",
    ],
  }));
  const oracleCalls = snapshot.assets.map((asset) => ({
    method: "eth_call",
    params: [
      { to: manifest.hyperCore.precompiles.oraclePrice.address, data: `0x${word(BigInt(asset.readPerpIndex))}` },
      "latest",
    ],
  }));
  const [metadataResults, oracleResults] = await Promise.all([
    rpcBatch<string>(rpcUrl, metadataCalls),
    rpcBatch<string>(rpcUrl, oracleCalls),
  ]);

  snapshot.assets.forEach((asset, index) => {
    const live = meta.value.universe[asset.perpIndex];
    invariant(live, `canonical market ${asset.symbol} is missing at index ${asset.perpIndex}`);
    invariant(live.name === asset.venueSymbol, `canonical market ${asset.symbol} moved or was replaced`);
    invariant(live.szDecimals === asset.sizeDecimals, `${asset.symbol} size decimals changed`);
    invariant(live.marginTableId === asset.marginTableId, `${asset.symbol} margin table changed`);
    invariant(live.maxLeverage === asset.venueMaxLeverage, `${asset.symbol} max leverage changed`);
    invariant(Boolean(live.onlyIsolated) === asset.onlyIsolated, `${asset.symbol} isolated flag changed`);
    invariant(Boolean(live.isDelisted) === asset.isDelisted, `${asset.symbol} delisting status changed`);

    const precompile = decodePerpAssetInfo(metadataResults[index]);
    invariant(precompile.coin === asset.venueSymbol, `${asset.symbol} precompile name mismatch`);
    invariant(precompile.sizeDecimals === asset.sizeDecimals, `${asset.symbol} precompile decimals mismatch`);
    invariant(precompile.marginTableId === asset.marginTableId, `${asset.symbol} precompile margin table mismatch`);
    invariant(precompile.maxLeverage === asset.venueMaxLeverage, `${asset.symbol} precompile leverage mismatch`);
    invariant(precompile.onlyIsolated === asset.onlyIsolated, `${asset.symbol} precompile isolated flag mismatch`);

    const oracle = normalizeHex(oracleResults[index]);
    invariant(oracle.length === 66 && BigInt(oracle) > 0n, `${asset.symbol} oracle is unavailable`);
  });
}

async function run(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const checkedManifestPath = manifestPath(args.network);
  const manifest = await loadJson<NetworkManifest>(checkedManifestPath);
  invariant(manifest.schemaVersion === 1, "unsupported network manifest schema");

  const snapshotPath = checkedSnapshotPath(manifest.canonicalAssets.snapshotPath);
  const snapshot = await loadJson<CanonicalAssetSnapshot>(snapshotPath);
  validateCanonicalSnapshot(snapshot);
  const actualSnapshotSha256 = (await sha256File(snapshotPath)).slice(2);
  invariant(actualSnapshotSha256 === manifest.canonicalAssets.snapshotSha256.toLowerCase(), "canonical asset file hash changed");
  invariant(snapshot.manifestRoot.toLowerCase() === manifest.canonicalAssets.manifestRoot.toLowerCase(), "manifest root mismatch");
  invariant(snapshot.assetCount === manifest.canonicalAssets.expectedCount, "network manifest has the wrong asset count");
  invariant(manifest.canonicalAssets.expectedCount === 68, "network manifest must preserve all 68 assets");
  invariant(
    manifest.canonicalAssets.availableCount + manifest.canonicalAssets.missingMarkets.length ===
      manifest.canonicalAssets.expectedCount,
    "network manifest available/missing asset counts disagree",
  );
  invariant(
    manifest.canonicalAssets.canonicalAssetsAvailable === (manifest.canonicalAssets.missingMarkets.length === 0),
    "network manifest canonical availability flag is inconsistent",
  );

  const sourceCommitProcess = Bun.spawnSync(["git", "rev-parse", "HEAD"], {
    cwd: repositoryRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  invariant(sourceCommitProcess.exitCode === 0, "cannot resolve the source commit");
  const sourceCommit = sourceCommitProcess.stdout.toString().trim();
  invariant(/^[0-9a-f]{40}$/.test(sourceCommit), "git returned a malformed source commit");
  const statusProcess = Bun.spawnSync(["git", "status", "--porcelain", "--untracked-files=normal"], {
    cwd: repositoryRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  invariant(statusProcess.exitCode === 0, "cannot inspect git worktree state");
  const gitDirty = statusProcess.stdout.length > 0;
  if (!args.checkOnly && manifest.deploymentPolicy.requireCleanGit) {
    invariant(!gitDirty, "deployment preflight requires a clean git worktree");
  }

  const rpcUrl = process.env.CAKE_RPC_URL || manifest.network.rpcUrl;
  const chainId = Number(quantity(await rpc<string>(rpcUrl, "eth_chainId", []), "chain ID"));
  invariant(chainId === manifest.network.chainId, `connected chain ${chainId} does not match checked chain ${manifest.network.chainId}`);

  const latest = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", ["latest", false]);
  const evmBlockNumber = Number(quantity(latest.number, "EVM block number"));
  const blockTimestamp = Number(quantity(latest.timestamp, "EVM block timestamp"));
  invariant(Number.isSafeInteger(evmBlockNumber) && evmBlockNumber > 0, "invalid EVM block number");
  invariant(Math.abs(Date.now() / 1000 - blockTimestamp) <= 3_600, "latest EVM block is stale");

  const codeHashes = {
    create2Factory: await validateCode(
      rpcUrl,
      manifest.deterministicDeployment.factory.address,
      manifest.deterministicDeployment.factory.runtimeCodeHash,
      "CREATE2 factory",
    ),
    coreWriter: await validateCode(
      rpcUrl,
      manifest.hyperCore.coreWriter.address,
      manifest.hyperCore.coreWriter.runtimeCodeHash,
      "CoreWriter",
    ),
    usdcProxy: await validateCode(rpcUrl, manifest.usdc.address, manifest.usdc.proxyRuntimeCodeHash, "Circle USDC proxy"),
    usdcImplementation: await validateCode(
      rpcUrl,
      manifest.usdc.implementationAddress,
      manifest.usdc.implementationRuntimeCodeHash,
      "Circle USDC implementation",
    ),
  };

  const implementationSlot = normalizeHex(
    await rpc<string>(rpcUrl, "eth_getStorageAt", [manifest.usdc.address, manifest.usdc.implementationSlot, "latest"]),
  );
  invariant(implementationSlot.length === 66, "USDC implementation slot returned malformed data");
  invariant(
    normalizeAddress(`0x${implementationSlot.slice(-40)}`, "USDC implementation") ===
      normalizeAddress(manifest.usdc.implementationAddress),
    "USDC proxy implementation changed",
  );

  const [decimalsResult, nameResult, symbolResult, l1BlockResult, coreUserExistsResult] = await Promise.all([
    rpc<string>(rpcUrl, "eth_call", [{ to: manifest.usdc.address, data: "0x313ce567" }, "latest"]),
    rpc<string>(rpcUrl, "eth_call", [{ to: manifest.usdc.address, data: "0x06fdde03" }, "latest"]),
    rpc<string>(rpcUrl, "eth_call", [{ to: manifest.usdc.address, data: "0x95d89b41" }, "latest"]),
    rpc<string>(rpcUrl, "eth_call", [{ to: manifest.hyperCore.precompiles.l1BlockNumber.address, data: "0x" }, "latest"]),
    rpc<string>(rpcUrl, "eth_call", [
      {
        to: manifest.hyperCore.precompiles.coreUserExists.address,
        data: `0x${addressWord(manifest.deterministicDeployment.factory.address)}`,
      },
      "latest",
    ]),
  ]);
  invariant(Number(BigInt(decimalsResult)) === manifest.usdc.decimals, "USDC decimals changed");
  invariant(decodeAbiString(nameResult) === manifest.usdc.name, "USDC name changed");
  invariant(decodeAbiString(symbolResult) === manifest.usdc.symbol, "USDC symbol changed");
  const l1Block = normalizeHex(l1BlockResult);
  invariant(l1Block.length === 66 && BigInt(l1Block) > 0n, "HyperCore L1 block precompile is unavailable");
  const coreUserExists = normalizeHex(coreUserExistsResult);
  invariant(coreUserExists.length === 66, "coreUserExists precompile returned malformed data");
  invariant(BigInt(coreUserExists) <= 1n, "coreUserExists precompile returned a noncanonical bool");

  const recipients = await validateRecipients(manifest, rpcUrl, args.checkOnly);

  const broadcastable =
    manifest.canonicalAssets.canonicalAssetsAvailable && !manifest.deploymentPolicy.dryRunOnly;
  await validateLiveAssets(manifest, snapshot, rpcUrl, broadcastable);
  if (!broadcastable && !args.checkOnly) {
    throw new DeploymentError(
      `checked ${manifest.network.slug} is dry-run-only: ${manifest.canonicalAssets.missingMarkets.length} canonical markets are missing`,
    );
  }

  let deployer: string | null = null;
  let deployerBalance = 0n;
  let checkedDeploymentIntent: Awaited<ReturnType<typeof deploymentIntent>> | null = null;
  if (!args.checkOnly) {
    forceReviewedBuild();
    deployer = normalizeAddress(process.env.CAKE_DEPLOYER ?? "", "deployment signer");
    invariant(!Object.values(recipients).includes(deployer), "deployment signer must not retain a configured role");
    deployerBalance = quantity(await rpc<string>(rpcUrl, "eth_getBalance", [deployer, "latest"]), "deployer balance");
    invariant(deployerBalance > 0n, "deployment signer has no native gas balance");
    checkedDeploymentIntent = await deploymentIntent(manifest, recipients);
  }
  const dualBlockDeployment = await validateDualBlockDeployment(
    manifest,
    rpcUrl,
    evmBlockNumber,
    deployer,
    checkedDeploymentIntent,
  );
  if (deployer) {
    const estimates = [dualBlockDeployment.registry?.estimatedGas, dualBlockDeployment.vault?.estimatedGas]
      .filter((value): value is string => value !== null && value !== undefined)
      .map((value) => BigInt(value));
    const estimatedGas = estimates.reduce((sum, value) => sum + value, 0n);
    const multiplier = BigInt(manifest.deterministicDeployment.dualBlockDeployment.gasEstimateMultiplierPercent);
    const requiredGas = (estimatedGas * multiplier + 99n) / 100n;
    invariant(
      deployerBalance >= requiredGas * BigInt(dualBlockDeployment.bigBlockGasPrice),
      "deployment signer balance cannot cover both checked big-block deployments",
    );
  }
  const archivedDeploymentIntent = checkedDeploymentIntent
    ? {
        factory: checkedDeploymentIntent.factory,
        registry: {
          artifact: checkedDeploymentIntent.registry.artifact,
          salt: checkedDeploymentIntent.registry.salt,
          initCodeHash: checkedDeploymentIntent.registry.initCodeHash,
          predictedAddress: checkedDeploymentIntent.registry.predictedAddress,
          buildArtifactSha256: checkedDeploymentIntent.registry.buildArtifactSha256,
        },
        vault: {
          artifact: checkedDeploymentIntent.vault.artifact,
          salt: checkedDeploymentIntent.vault.salt,
          initCodeHash: checkedDeploymentIntent.vault.initCodeHash,
          predictedAddress: checkedDeploymentIntent.vault.predictedAddress,
          buildArtifactSha256: checkedDeploymentIntent.vault.buildArtifactSha256,
        },
      }
    : null;

  const attestation = {
    schemaVersion: 1,
    kind: "cake-broadcast-preflight",
    valid: !args.checkOnly && broadcastable,
    broadcastReady: !args.checkOnly && broadcastable,
    checkOnly: args.checkOnly,
    dryRunOnly: !broadcastable,
    network: manifest.network.slug,
    chainId: manifest.network.chainId,
    evmBlockNumber,
    evmBlockHash: latest.hash,
    evmBlockTimestamp: blockTimestamp,
    l1BlockNumber: Number(BigInt(l1Block)),
    assetCount: snapshot.assetCount,
    sourceMetadataSha256: `0x${snapshot.sourceMetadataSha256.replace(/^0x/, "")}`,
    networkManifestSha256: await sha256File(checkedManifestPath),
    assetSnapshotSha256: `0x${actualSnapshotSha256}`,
    validatedCodeHashes: codeHashes,
    deployer,
    recipients,
    deploymentIntent: archivedDeploymentIntent,
    dualBlockDeployment,
    sourceCommit,
    gitDirty,
    missingMarkets: manifest.canonicalAssets.missingMarkets,
    validatedAt: new Date().toISOString(),
  };
  rejectSecretLikeKeys(attestation);
  const outputPath = resolve(
    args.out ?? resolve(contractsDir, `deployments/attestations/${manifest.network.slug}-${evmBlockNumber}.json`),
  );
  invariant(outputPath.startsWith(`${contractsDir}/`), "attestation output must remain inside contracts/");
  await writeExclusiveJson(outputPath, attestation);
  const status = attestation.broadcastReady ? "broadcast-ready" : "checked, not broadcastable";
  process.stdout.write(`preflight ${status} for ${manifest.network.slug} at EVM block ${evmBlockNumber}\n`);
  process.stdout.write(`attestation: ${outputPath}\n`);
}

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown preflight failure";
    process.stderr.write(`preflight failed: ${message}\n`);
    process.exit(1);
  }
}
