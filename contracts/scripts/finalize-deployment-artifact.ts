#!/usr/bin/env bun

import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import {
  DeploymentError,
  addressWord,
  deploymentReceiptIsFresh,
  invariant,
  keccakHex,
  loadJson,
  normalizeAddress,
  normalizeHex,
  quantity,
  rejectSecretLikeKeys,
  requireCheckedRpcUrl,
  rpc,
  sha256File,
  word,
} from "./lib/deployment-utils";
import {
  REVIEWED_CROWD_VOTING_ARTIFACT,
  rebuildReviewedCrowdVoting,
} from "./lib/reviewed-crowd-voting";
import {
  type ActivationEvidence,
  verifyArchivedActivationPair,
} from "./verify-hypercore-activation";

interface Arguments {
  network: string;
  broadcasts: string[];
  preflight: string;
  plan: string;
  activationRequest: string;
  activation: string;
  activationRequestBroadcast: string;
  activationBroadcast: string;
  smoke?: string;
  out?: string;
}

interface NetworkManifest {
  network: { slug: string; environment: "mainnet" | "testnet"; chainId: number; rpcUrl: string };
  compiler: Record<string, unknown>;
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
  usdc: { address: string; proxyRuntimeCodeHash: string; implementationRuntimeCodeHash: string };
  hyperCore: {
    coreWriter: { runtimeCodeHash: string };
    precompiles: {
      l1BlockNumber: { address: string };
      coreUserExists: { address: string };
    };
    perpDex: { metaResponseSha256: string };
  };
  canonicalAssets: { snapshotPath: string; snapshotSha256: string; manifestRoot: string; expectedCount: number };
  deploymentPolicy: { requireCleanGit: boolean };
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
    [key: string]: unknown;
  };
}

interface BroadcastPreflight {
  schemaVersion: number;
  kind: string;
  valid: boolean;
  broadcastReady: boolean;
  checkOnly: boolean;
  dryRunOnly: boolean;
  network: string;
  chainId: number;
  evmBlockNumber: number;
  evmBlockHash: string;
  l1BlockNumber: number;
  assetCount: number;
  networkManifestSha256: string;
  assetSnapshotSha256: string;
  sourceCommit: string;
  gitDirty: boolean;
  deployer: string | null;
  recipients: Record<"admin" | "manager" | "keeper" | "pauser" | "feeRecipient", string>;
  deploymentIntent: {
    factory: string;
    registry: {
      artifact: string;
      salt: string;
      initCodeHash: string;
      predictedAddress: string;
      buildArtifactSha256: string;
    };
    vault: {
      artifact: string;
      salt: string;
      initCodeHash: string;
      predictedAddress: string;
      buildArtifactSha256: string;
    };
  };
  validatedCodeHashes: {
    create2Factory: string;
    coreWriter: string;
    usdcProxy: string;
    usdcImplementation: string;
  };
  dualBlockDeployment: {
    usingBigBlocks: boolean;
    bigBlockGasPrice: string;
    observedBigBlock: { number: number; hash: string; gasLimit: number };
    registry: { alreadyDeployed: boolean; estimatedGas: string | null };
    vault: { alreadyDeployed: boolean; estimatedGas: string | null };
  };
}

interface DeploymentPlan {
  schemaVersion: number;
  network: string;
  chainId: number;
  deployer: string;
  create2Factory: string;
  asset: string;
  launchMode: number;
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
  canonicalAssetCount: number;
  canonicalAssetConfigHash: string;
  sourceMetadataSha256: string;
  registryArtifact: string;
  registrySalt: string;
  registryInitCodeHash: string;
  registry: string;
  registryCreated: boolean;
  registryConstructorArguments: string;
  vaultArtifact: string;
  vaultSalt: string;
  vaultInitCodeHash: string;
  vault: string;
  vaultCreated: boolean;
  vaultConstructorArguments: string;
  admin: string;
  manager: string;
  keeper: string;
  pauser: string;
  feeRecipient: string;
}

interface SmokePhaseEvidence {
  actor: string;
  phase: string;
  operation: string;
  transactionSent: boolean;
  resultA: number | string;
  resultB: number | string;
  passed: boolean;
  sourceEvidenceSha256: string;
  sourceBroadcastSha256: string;
  transactionHashes: string[];
  observedBlockNumber: string;
  observedBlockHash: string;
  resultLogs: Array<{ address: string; topics: string[]; data: string; logIndex: string }>;
  derivedResultA: string;
  derivedResultB: string;
}

interface SmokeEvidence {
  schemaVersion: number;
  network: string;
  chainId: number;
  vault: string;
  voting: string;
  rebalancer: string;
  runtimeCodeHashes: { vault: string; voting: string; rebalancer: string };
  reviewedVoting: {
    artifact: string;
    buildArtifactSha256: string;
    shareToken: string;
    runtimeCodeHash: string;
  };
  rebalancePolicy: {
    epoch: string;
    planHash: string;
    deadline: string;
    startBlockTimestamp: string;
    retryDelayL1Blocks: string;
    maxSlippageBps: string;
    maxAttempts: string;
    confirmationL1Blocks: string;
    leg: { asset: string; targetSzi: string; maxOrderSzi: string; toleranceSzi: string };
    cancellationCount: string;
    advanceActionBudget: string;
  };
  stateReads: {
    accounting: {
      blockNumber: string;
      blockHash: string;
      depositTransactionHash: string;
      actor: string;
      mintedShares: string;
      actorShares: string;
      totalAssets: string;
      convertedAssets: string;
    };
    rebalance: Array<{
      operation: "start" | "advance";
      blockNumber: string;
      blockHash: string;
      transactionHash: string;
      phase: string;
      lastCompletedEpoch: string;
      active: boolean;
    }>;
  };
  passed: boolean;
  activationRequestEvidenceSha256: string;
  activationEvidenceSha256: string;
  activationObservedEvmBlock: number;
  sourceBroadcastSha256s: string[];
  transactions: ArchivedTransaction[];
  phases: SmokePhaseEvidence[];
}

interface ArchivedTransaction {
  hash: string;
  from: string;
  to: string;
  input: string;
  blockNumber: string;
  blockHash: string;
  transactionIndex: string;
  status: 1;
  gasUsed: string;
}

interface FoundryArtifact {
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

interface FoundryTransaction {
  hash?: string;
  transactionType?: string;
  contractName?: string;
  contractAddress?: string;
  function?: string;
  arguments?: unknown[];
  transaction: {
    from: string;
    to?: string;
    nonce: string | number;
    value: string | number;
    input?: string;
    data?: string;
    gas?: string | number;
    chainId?: string | number;
  };
}

interface FoundryReceipt {
  transactionHash: string;
  blockHash: string;
  blockNumber: string | number;
  from: string;
  to?: string | null;
  contractAddress?: string | null;
  gasUsed: string | number;
  status: string | number;
}

interface FoundryBroadcast {
  transactions: FoundryTransaction[];
  receipts: FoundryReceipt[];
  pending?: unknown[];
}

interface RpcBlock {
  number: string;
  hash: string;
  timestamp: string;
  gasLimit: string;
  transactions?: Array<{ hash: string; to: string | null; transactionIndex: string | null }> | string[];
}

interface RpcTransaction {
  hash: string;
  type?: string;
  from: string;
  to: string | null;
  input: string;
  nonce: string;
  value: string;
  blockHash: string | null;
  blockNumber: string | null;
  transactionIndex: string | null;
}

interface RpcReceipt {
  transactionHash: string;
  blockHash: string;
  blockNumber: string;
  from: string;
  to: string | null;
  gasUsed: string;
  status: string;
  transactionIndex: string;
  logs: Array<{
    address: string;
    topics: string[];
    data: string;
    logIndex: string;
    removed: boolean;
  }>;
}

interface VerifiedRpcTransaction {
  rpcTransaction: RpcTransaction;
  rpcReceipt: RpcReceipt;
}

const contractsDir = resolve(import.meta.dir, "..");
const repositoryRoot = resolve(contractsDir, "..");
const CANONICAL_ASSET_CONFIG_HASH = "0x8830b4ce3656e294034e3369897215fd3c8acc672cb7590ba21cb22dbb8c4b41";

function parseArguments(argv: string[]): Arguments {
  const result: Partial<Arguments> = { broadcasts: [] };
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    if (arg === "--network") result.network = argv[++i];
    else if (arg === "--broadcast") result.broadcasts!.push(argv[++i]);
    else if (arg === "--preflight") result.preflight = argv[++i];
    else if (arg === "--plan") result.plan = argv[++i];
    else if (arg === "--activation-request") result.activationRequest = argv[++i];
    else if (arg === "--activation") result.activation = argv[++i];
    else if (arg === "--activation-request-broadcast") result.activationRequestBroadcast = argv[++i];
    else if (arg === "--activation-broadcast") result.activationBroadcast = argv[++i];
    else if (arg === "--smoke") result.smoke = argv[++i];
    else if (arg === "--out") result.out = argv[++i];
    else throw new DeploymentError(`unknown argument ${arg}`);
  }
  invariant(result.network, "--network is required");
  invariant(result.broadcasts && result.broadcasts.length > 0, "at least one --broadcast immutable timestamped Foundry run is required");
  invariant(result.preflight, "--preflight is required");
  invariant(result.plan, "--plan is required");
  invariant(result.activationRequest, "--activation-request inactive evidence is required");
  invariant(result.activation, "--activation evidence is required");
  invariant(result.activationRequestBroadcast, "--activation-request-broadcast immutable Foundry run is required");
  invariant(result.activationBroadcast, "--activation-broadcast immutable Foundry run is required");
  for (const broadcast of result.broadcasts) {
    invariant(/^run-\d+\.json$/.test(basename(broadcast)), `${broadcast} is not an immutable timestamped Foundry run`);
  }
  return result as Arguments;
}

function checkedActivationBroadcastPath(input: string, chainId: number): string {
  const directory = resolve(contractsDir, `broadcast/ObserveHyperCoreActivation.s.sol/${chainId}`);
  const path = checkedInputPath(input, directory, "activation Foundry broadcast");
  invariant(/^run-\d+\.json$/.test(basename(path)), "run-latest.json is not immutable activation provenance");
  return path;
}

function verifyActivationBroadcastSource(
  evidence: ActivationEvidence,
  broadcast: FoundryBroadcast,
  sourceSha256: string,
  includesDeployment: boolean,
): void {
  invariant(
    hash32(evidence.sourceBroadcastSha256, "activation source broadcast SHA-256") ===
      hash32(sourceSha256, "supplied activation broadcast SHA-256"),
    "activation evidence source broadcast hash mismatch",
  );
  const expectedHashes = includesDeployment
    ? [evidence.attestorDeployment!.transactionHash, evidence.observationTransaction.transactionHash]
    : [evidence.observationTransaction.transactionHash];
  invariant(
    Array.isArray(broadcast.transactions) &&
      Array.isArray(broadcast.receipts) &&
      (broadcast.pending ?? []).length === 0 &&
      broadcast.transactions.length === expectedHashes.length &&
      broadcast.receipts.length === expectedHashes.length,
    "activation source broadcast has an unexpected transaction set",
  );
  invariant(
    broadcast.transactions.every((transaction, index) => transactionHash(transaction) === expectedHashes[index]) &&
      broadcast.receipts.every(
        (receipt, index) => hash32(receipt.transactionHash, "activation Foundry receipt hash") === expectedHashes[index],
      ),
    "activation source broadcast does not contain the archived transactions in order",
  );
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

function checkedInputPath(input: string, directory: string, label: string): string {
  const path = resolve(input);
  invariant(path.startsWith(`${directory}/`), `${label} must remain inside ${directory}`);
  return path;
}

function command(command: string[], cwd = repositoryRoot): string {
  const process = Bun.spawnSync(command, { cwd, stdout: "pipe", stderr: "pipe" });
  invariant(process.exitCode === 0, `${command[0]} command failed`);
  return process.stdout.toString().trim();
}

function verifyPinnedProtocolState(
  manifest: NetworkManifest,
  plan: DeploymentPlan,
  verificationBlock: bigint,
): void {
  const rpcAlias = manifest.network.chainId === 999 ? "hyperevm_mainnet" : "hyperevm_testnet";
  const verification = Bun.spawnSync(
    [
      "forge",
      "script",
      "script/deploy/VerifyCake.s.sol:VerifyCake",
      "--rpc-url",
      rpcAlias,
      "--fork-block-number",
      verificationBlock.toString(),
    ],
    {
      cwd: contractsDir,
      env: {
        ...process.env,
        CAKE_VERIFY_REGISTRY: normalizeAddress(plan.registry),
        CAKE_VERIFY_VAULT: normalizeAddress(plan.vault),
        CAKE_VERIFY_DEPLOYER: normalizeAddress(plan.deployer),
        CAKE_VERIFY_ADMIN: normalizeAddress(plan.admin),
        CAKE_VERIFY_MANAGER: normalizeAddress(plan.manager),
        CAKE_VERIFY_KEEPER: normalizeAddress(plan.keeper),
        CAKE_VERIFY_PAUSER: normalizeAddress(plan.pauser),
        CAKE_VERIFY_FEE_RECIPIENT: normalizeAddress(plan.feeRecipient),
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  invariant(
    verification.exitCode === 0,
    "pinned post-deployment protocol verification failed; rerun VerifyCake at the recorded block for diagnostics",
  );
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

function asQuantity(value: string | number, label: string): bigint {
  if (typeof value === "number") {
    invariant(Number.isSafeInteger(value) && value >= 0, `${label} is not a safe integer`);
    return BigInt(value);
  }
  if (/^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value);
  invariant(/^\d+$/.test(value), `${label} is not an integer`);
  return BigInt(value);
}

function boundedQuantity(value: string | number, bits: number, label: string): bigint {
  const parsed = asQuantity(value, label);
  invariant(parsed < 1n << BigInt(bits), `${label} exceeds uint${bits}`);
  return parsed;
}

function hash32(value: string, label: string): string {
  invariant(/^0x[0-9a-fA-F]{64}$/.test(value), `${label} is not a 32-byte hash`);
  return value.toLowerCase();
}

async function verifyArchivedTransaction(rpcUrl: string, archived: ArchivedTransaction): Promise<RpcReceipt> {
  const hash = hash32(archived.hash, "archived smoke transaction hash");
  const [transaction, receipt] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "eth_getTransactionByHash", [hash]),
    rpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [hash]),
  ]);
  invariant(transaction && receipt, `RPC omitted archived smoke transaction ${hash}`);
  invariant(
    hash32(transaction.hash, "RPC smoke transaction hash") === hash &&
      hash32(receipt.transactionHash, "RPC smoke receipt hash") === hash,
    "archived smoke transaction hash mismatch",
  );
  invariant(transaction.to && receipt.to, "archived smoke transaction destination missing");
  invariant(
    normalizeAddress(transaction.from) === normalizeAddress(archived.from) &&
      normalizeAddress(receipt.from) === normalizeAddress(archived.from) &&
      normalizeAddress(transaction.to) === normalizeAddress(archived.to) &&
      normalizeAddress(receipt.to) === normalizeAddress(archived.to),
    "archived smoke sender or destination mismatch",
  );
  invariant(normalizeHex(transaction.input) === normalizeHex(archived.input), "archived smoke calldata mismatch");
  invariant(transaction.blockNumber && transaction.blockHash, "archived smoke transaction is not mined");
  invariant(
    quantity(transaction.blockNumber, "RPC smoke transaction block") === asQuantity(archived.blockNumber, "archived smoke block") &&
      quantity(receipt.blockNumber, "RPC smoke receipt block") === asQuantity(archived.blockNumber, "archived smoke block") &&
      hash32(transaction.blockHash, "RPC smoke transaction block hash") ===
        hash32(archived.blockHash, "archived smoke block hash") &&
      hash32(receipt.blockHash, "RPC smoke receipt block hash") === hash32(archived.blockHash, "archived smoke block hash"),
    "archived smoke block provenance mismatch",
  );
  invariant(
    transaction.transactionIndex !== null &&
      quantity(transaction.transactionIndex, "RPC smoke transaction index") ===
        quantity(receipt.transactionIndex, "RPC smoke receipt transaction index") &&
      quantity(receipt.transactionIndex, "RPC smoke receipt transaction index") ===
        asQuantity(archived.transactionIndex, "archived smoke transaction index"),
    "archived smoke transaction index mismatch",
  );
  invariant(
    quantity(receipt.status, "RPC smoke status") === 1n &&
      archived.status === 1 &&
      quantity(receipt.gasUsed, "RPC smoke gas") === asQuantity(archived.gasUsed, "archived smoke gas"),
    "archived smoke receipt mismatch",
  );
  return receipt;
}

function selector(signature: string): string {
  return keccakHex(utf8Hex(signature)).slice(0, 10);
}

function requireArchivedCall(
  transactions: ArchivedTransaction[],
  signature: string,
  destination?: string,
): void {
  const expectedSelector = selector(signature);
  invariant(
    transactions.some(
      (transaction) =>
        normalizeHex(transaction.input).startsWith(expectedSelector) &&
        (destination === undefined || normalizeAddress(transaction.to) === normalizeAddress(destination)),
    ),
    `smoke evidence omitted ${signature}`,
  );
}

function archivedInputWord(input: string, index: number, label: string): bigint {
  const normalized = normalizeHex(input);
  const start = 10 + index * 64;
  invariant(start + 64 <= normalized.length, `${label} calldata is too short`);
  return BigInt(`0x${normalized.slice(start, start + 64)}`);
}

function archivedLogWord(data: string, index: number, label: string): bigint {
  const normalized = normalizeHex(data);
  const start = 2 + index * 64;
  invariant(start + 64 <= normalized.length, `${label} log data is too short`);
  return BigInt(`0x${normalized.slice(start, start + 64)}`);
}

function canonicalSigned64(value: bigint, label: string): bigint {
  const decoded = BigInt.asIntN(64, value);
  invariant(BigInt.asUintN(256, decoded) === value, `${label} is not canonical int64 ABI data`);
  return decoded;
}

function validateArchivedRebalancePolicy(
  smoke: SmokeEvidence,
  startTransaction: ArchivedTransaction,
  plannedLog: SmokePhaseEvidence["resultLogs"][number],
): void {
  const input = normalizeHex(startTransaction.input);
  invariant(
    input.slice(0, 10) === selector("startRebalance((uint64,uint32,uint16,uint8,uint8,(uint32,int64,uint64,uint64)[],(uint32,uint128)[]))") &&
      input.length === 10 + 14 * 64,
    "archived rebalance start calldata is not the canonical one-leg tuple",
  );
  invariant(archivedInputWord(input, 0, "rebalance tuple offset") === 32n, "rebalance tuple offset is noncanonical");
  const deadline = archivedInputWord(input, 1, "rebalance deadline");
  const retryDelay = archivedInputWord(input, 2, "rebalance retry delay");
  const slippage = archivedInputWord(input, 3, "rebalance slippage");
  const attempts = archivedInputWord(input, 4, "rebalance attempts");
  const confirmation = archivedInputWord(input, 5, "rebalance confirmation");
  invariant(deadline < 1n << 64n, "rebalance deadline is noncanonical uint64 data");
  invariant(retryDelay < 1n << 32n && retryDelay === 5n, "rebalance retry delay is not the reviewed value");
  invariant(slippage < 1n << 16n && slippage === 100n, "rebalance slippage is not the reviewed value");
  invariant(attempts < 1n << 8n && attempts === 2n, "rebalance attempts are not the reviewed value");
  invariant(confirmation < 1n << 8n && confirmation === 5n, "rebalance confirmation is not the reviewed value");
  invariant(archivedInputWord(input, 6, "rebalance legs offset") === 7n * 32n, "rebalance legs offset is noncanonical");
  invariant(
    archivedInputWord(input, 7, "rebalance cancellations offset") === 12n * 32n,
    "rebalance cancellations offset is noncanonical",
  );
  invariant(archivedInputWord(input, 8, "rebalance leg count") === 1n, "rebalance did not contain exactly one leg");
  const asset = archivedInputWord(input, 9, "rebalance asset");
  const targetSzi = canonicalSigned64(archivedInputWord(input, 10, "rebalance target"), "rebalance target");
  const maxOrderSzi = archivedInputWord(input, 11, "rebalance maximum order size");
  const toleranceSzi = archivedInputWord(input, 12, "rebalance tolerance");
  invariant(asset < 1n << 32n, "rebalance asset is noncanonical uint32 data");
  invariant(maxOrderSzi > 0n && maxOrderSzi < 1n << 64n, "rebalance maximum order size is invalid");
  invariant(
    toleranceSzi < 1n << 64n && toleranceSzi <= maxOrderSzi,
    "rebalance tolerance is invalid or exceeds maximum order size",
  );
  invariant(
    archivedInputWord(input, 13, "rebalance cancellation count") === 0n,
    "rebalance included initial cancellations",
  );
  const policy = smoke.rebalancePolicy;
  invariant(
    BigInt(policy.deadline) === deadline &&
      policy.retryDelayL1Blocks === "5" &&
      policy.maxSlippageBps === "100" &&
      policy.maxAttempts === "2" &&
      policy.confirmationL1Blocks === "5" &&
      BigInt(policy.leg.asset) === asset &&
      BigInt(policy.leg.targetSzi) === targetSzi &&
      BigInt(policy.leg.maxOrderSzi) === maxOrderSzi &&
      BigInt(policy.leg.toleranceSzi) === toleranceSzi &&
      policy.cancellationCount === "0" &&
      policy.advanceActionBudget === "1",
    "archived rebalance policy does not reproduce the transaction calldata",
  );
  const planHash = keccakHex(`0x${input.slice(10)}`);
  invariant(hash32(policy.planHash, "archived rebalance plan hash") === planHash, "rebalance plan hash mismatch");
  invariant(
    plannedLog.topics.length === 3 &&
      hash32(plannedLog.topics[2], "RebalancePlanned plan hash") === planHash &&
      normalizeHex(plannedLog.data).length === 2 + 4 * 64 &&
      archivedLogWord(plannedLog.data, 0, "planned deadline") === deadline &&
      archivedLogWord(plannedLog.data, 1, "planned L1 block") > 0n &&
      archivedLogWord(plannedLog.data, 2, "planned leg count") === 1n &&
      archivedLogWord(plannedLog.data, 3, "planned cancellation count") === 0n &&
      BigInt(policy.epoch) === BigInt(plannedLog.topics[1]),
    "RebalancePlanned does not commit to the archived reviewed plan",
  );
}

function validateSmokeBindings(
  smoke: SmokeEvidence,
  receipts: Map<string, RpcReceipt>,
  activeEvidenceSha256: string,
  activeObservationBlock: number,
  accountingAsset: string,
): void {
  invariant(
    hash32(smoke.activationEvidenceSha256, "smoke activation evidence SHA-256") ===
      hash32(activeEvidenceSha256, "active evidence SHA-256") &&
      smoke.activationObservedEvmBlock === activeObservationBlock,
    "smoke evidence is not bound to the supplied activation evidence",
  );
  const transactions = new Map(
    smoke.transactions.map((transaction) => [hash32(transaction.hash, "smoke transaction hash"), transaction]),
  );
  invariant(transactions.size === smoke.transactions.length, "smoke transaction archive contains duplicates");
  const consumed = new Set<string>();
  const phaseBroadcasts = new Set<string>();
  invariant(
    smoke.phases.length >= 5 &&
      smoke.phases[0].phase === "deposit-vote" && smoke.phases[0].operation === "deposit-and-vote" &&
      smoke.phases[1].phase === "rebalance" && smoke.phases[1].operation === "start" &&
      smoke.phases.slice(2, -2).every((phase) => phase.phase === "rebalance" && phase.operation === "advance") &&
      smoke.phases.at(-2)?.phase === "request-withdrawal" && smoke.phases.at(-2)?.operation === "request" &&
      smoke.phases.at(-1)?.phase === "claim" && smoke.phases.at(-1)?.operation === "claim" &&
      normalizeAddress(smoke.phases.at(-2)!.actor) === normalizeAddress(smoke.phases.at(-1)!.actor),
    "smoke phases are not a single ordered request-to-claim lifecycle",
  );
  const expectedSelectors = [
    ["deposit-vote", "deposit-and-vote", [selector("approve(address,uint256)"), selector("deposit(uint256,address)"), selector("castLayerVote(uint64,uint8,int16)")]],
    ["rebalance", "start", [selector("startRebalance((uint64,uint32,uint16,uint8,uint8,(uint32,int64,uint64,uint64)[],(uint32,uint128)[]))")]],
    ["rebalance", "advance", [selector("advanceRebalance(uint8)")]],
    ["request-withdrawal", "request", [selector("requestRedeem(uint256,address,address,uint256,uint48)")]],
    ["claim", "claim", [selector("claimWithdrawal(uint256)")]],
  ] as const;
  const expectedDestinations = (phase: SmokePhaseEvidence): string[] => {
    if (phase.phase === "deposit-vote") return [accountingAsset, smoke.vault, smoke.voting];
    if (phase.phase === "rebalance") return [smoke.rebalancer];
    return [smoke.vault];
  };

  let previousLatestPosition = -1n;
  for (const phase of smoke.phases) {
    const broadcastHash = hash32(phase.sourceBroadcastSha256, "phase broadcast SHA-256");
    invariant(!phaseBroadcasts.has(broadcastHash), "a smoke broadcast was assigned to more than one phase");
    phaseBroadcasts.add(broadcastHash);
    invariant(phase.transactionHashes.length > 0, "smoke phase omitted its transaction binding");
    const bound = phase.transactionHashes.map((hashValue) => {
      const hash = hash32(hashValue, "phase transaction hash");
      invariant(!consumed.has(hash), "smoke transaction was assigned to more than one phase");
      consumed.add(hash);
      const transaction = transactions.get(hash);
      invariant(transaction, "smoke phase references an unarchived transaction");
      invariant(normalizeAddress(transaction.from) === normalizeAddress(phase.actor), "smoke phase actor mismatch");
      invariant(BigInt(transaction.blockNumber) > BigInt(activeObservationBlock), "smoke phase predates activation");
      return transaction;
    });
    const spec = expectedSelectors.find(([phaseName, operation]) => phaseName === phase.phase && operation === phase.operation);
    invariant(spec, `unsupported smoke binding ${phase.phase}:${phase.operation}`);
    invariant(bound.length === spec[2].length, `smoke phase ${phase.phase}:${phase.operation} has an unexpected call count`);
    const destinations = expectedDestinations(phase);
    let previousCallPosition = -1n;
    spec[2].forEach((expectedSelector, index) => {
      const matches = bound.filter(
        (transaction) =>
          normalizeHex(transaction.input).startsWith(expectedSelector) &&
          (destinations[index] === "" || normalizeAddress(transaction.to) === normalizeAddress(destinations[index])),
      );
      invariant(matches.length === 1, `smoke phase ${phase.phase}:${phase.operation} omitted checked calldata`);
      const callPosition = BigInt(matches[0].blockNumber) * (1n << 64n) + BigInt(matches[0].transactionIndex);
      invariant(callPosition > previousCallPosition, `smoke phase ${phase.phase}:${phase.operation} calls were reordered`);
      previousCallPosition = callPosition;
    });
    const latest = bound.reduce((current, transaction) => {
      const currentPosition = BigInt(current.blockNumber) * (1n << 64n) + BigInt(current.transactionIndex);
      const transactionPosition = BigInt(transaction.blockNumber) * (1n << 64n) + BigInt(transaction.transactionIndex);
      return transactionPosition > currentPosition ? transaction : current;
    });
    const earliestPosition = bound
      .map((transaction) => BigInt(transaction.blockNumber) * (1n << 64n) + BigInt(transaction.transactionIndex))
      .reduce((minimum, value) => (value < minimum ? value : minimum));
    const latestPosition = BigInt(latest.blockNumber) * (1n << 64n) + BigInt(latest.transactionIndex);
    invariant(earliestPosition > previousLatestPosition, "smoke phases were not mined in lifecycle order");
    previousLatestPosition = latestPosition;
    invariant(
      phase.observedBlockNumber === latest.blockNumber &&
        hash32(phase.observedBlockHash, "phase block hash") === hash32(latest.blockHash, "transaction block hash"),
      "phase observation block is not its final bound transaction block",
    );
    for (const archivedLog of phase.resultLogs) {
      const matchingLogs = bound.flatMap((transaction) => receipts.get(transaction.hash)?.logs ?? []).filter(
        (log) =>
          !log.removed &&
          normalizeAddress(log.address) === normalizeAddress(archivedLog.address) &&
          normalizeHex(log.data) === normalizeHex(archivedLog.data) &&
          quantity(log.logIndex, "RPC smoke log index") === BigInt(archivedLog.logIndex) &&
          log.topics.length === archivedLog.topics.length &&
          log.topics.every((topic, index) => hash32(topic, "RPC smoke log topic") === hash32(archivedLog.topics[index], "archived smoke log topic")),
      );
      invariant(matchingLogs.length === 1, "phase result log does not match a unique RPC receipt log");
    }
  }
  invariant(consumed.size === transactions.size, "smoke archive contains an unassigned transaction");
  invariant(
    phaseBroadcasts.size === smoke.sourceBroadcastSha256s.length &&
      smoke.sourceBroadcastSha256s.every((hash) => phaseBroadcasts.has(hash32(hash, "smoke source broadcast SHA-256"))),
    "smoke source broadcasts are not paired one-to-one with phases",
  );
  const requestedTopic = keccakHex(utf8Hex("WithdrawalRequested(uint256,address,address,uint256,uint256,uint48)"));
  const claimedTopic = keccakHex(utf8Hex("WithdrawalClaimed(uint256,address,uint256)"));
  const requestPhase = smoke.phases.at(-2)!;
  const claimPhase = smoke.phases.at(-1)!;
  const requestLog = requestPhase.resultLogs.filter((log) => log.topics[0] === requestedTopic);
  const claimLog = claimPhase.resultLogs.filter((log) => log.topics[0] === claimedTopic);
  invariant(requestLog.length === 1 && claimLog.length === 1, "withdrawal phases omitted their canonical events");
  const requestId = BigInt(requestLog[0].topics[1]);
  invariant(
    BigInt(claimLog[0].topics[1]) === requestId &&
      BigInt(requestPhase.derivedResultA) === requestId &&
      BigInt(claimPhase.derivedResultA) === requestId,
    "smoke claim is not bound to the request created by this lifecycle",
  );
  const completedTopic = keccakHex(utf8Hex("RebalanceCompleted(uint64,bytes32,uint64,uint64)"));
  const plannedTopic = keccakHex(utf8Hex("RebalancePlanned(uint64,bytes32,uint64,uint64,uint256,uint256)"));
  const planned = smoke.phases[1].resultLogs.filter((log) => log.topics[0] === plannedTopic);
  const terminal = smoke.phases.filter(
    (phase) => phase.resultLogs.some((log) => log.topics[0] === completedTopic),
  );
  invariant(
    planned.length === 1 && terminal.length === 1 && terminal[0].phase === "rebalance" && terminal[0].operation === "advance" &&
      terminal[0].derivedResultA === "11" &&
      BigInt(terminal[0].derivedResultB) === BigInt(planned[0].topics[1]) &&
      BigInt(terminal[0].resultLogs.find((log) => log.topics[0] === completedTopic)!.topics[1]) ===
        BigInt(planned[0].topics[1]),
    "smoke archive lacks one event-proven terminal rebalance",
  );
  invariant(smoke.phases[1].transactionHashes.length === 1, "rebalance start must bind exactly one transaction");
  const startTransaction = transactions.get(hash32(smoke.phases[1].transactionHashes[0], "rebalance start hash"));
  invariant(startTransaction && planned.length === 1, "rebalance start transaction or planned event is missing");
  validateArchivedRebalancePolicy(smoke, startTransaction, planned[0]);
  for (const phase of smoke.phases.slice(2, -2)) {
    invariant(phase.transactionHashes.length === 1, "rebalance advance must bind exactly one transaction");
    const advance = transactions.get(hash32(phase.transactionHashes[0], "rebalance advance hash"));
    invariant(advance, "rebalance advance transaction is missing");
    const input = normalizeHex(advance.input);
    invariant(
      input.slice(0, 10) === selector("advanceRebalance(uint8)") &&
        input.length === 10 + 64 &&
        archivedInputWord(input, 0, "rebalance advance budget") === 1n,
      "rebalance advance did not use the exact action budget of one",
    );
  }
}

function callWord(value: bigint, label: string): string {
  invariant(value >= 0n && value < 1n << 256n, `${label} exceeds one ABI word`);
  return value.toString(16).padStart(64, "0");
}

function callAddress(value: string): string {
  return normalizeAddress(value).slice(2).padStart(64, "0");
}

async function replayUintCall(
  rpcUrl: string,
  destination: string,
  data: string,
  blockNumber: string,
  label: string,
): Promise<bigint> {
  const result = normalizeHex(
    await rpc<string>(rpcUrl, "eth_call", [
      { to: normalizeAddress(destination), data: normalizeHex(data) },
      `0x${BigInt(blockNumber).toString(16)}`,
    ]),
  );
  invariant(result.length === 66, `${label} did not return one canonical ABI word`);
  return BigInt(result);
}

async function verifyCanonicalReadBlock(
  rpcUrl: string,
  transaction: ArchivedTransaction,
  blockNumber: string,
  blockHash: string,
  relevantTarget: string,
  label: string,
): Promise<RpcBlock> {
  invariant(
    transaction.blockNumber === blockNumber &&
      hash32(transaction.blockHash, `${label} transaction block hash`) === hash32(blockHash, `${label} read block hash`),
    `${label} is not pinned to its state-changing transaction block`,
  );
  const block = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [
    `0x${BigInt(blockNumber).toString(16)}`,
    true,
  ]);
  invariant(
    quantity(block.number, `${label} block number`) === BigInt(blockNumber) &&
      hash32(block.hash, `${label} canonical block hash`) === hash32(blockHash, `${label} archived block hash`),
    `${label} block is no longer canonical`,
  );
  invariant(
    Array.isArray(block.transactions) && block.transactions.every((entry) => typeof entry !== "string"),
    `${label} RPC omitted full block transactions`,
  );
  const fullTransactions = block.transactions as Array<{
    hash: string;
    to: string | null;
    transactionIndex: string | null;
  }>;
  const matches = fullTransactions.filter(
    (entry) =>
      hash32(entry.hash, `${label} block transaction hash`) === hash32(transaction.hash, `${label} transaction hash`) &&
      entry.transactionIndex !== null &&
      quantity(entry.transactionIndex, `${label} block transaction index`) === BigInt(transaction.transactionIndex),
  );
  invariant(matches.length === 1, `${label} transaction is not uniquely present in its canonical block`);
  invariant(
    fullTransactions.every(
      (entry) =>
        entry.to === null ||
        entry.transactionIndex === null ||
        quantity(entry.transactionIndex, `${label} later transaction index`) <= BigInt(transaction.transactionIndex) ||
        normalizeAddress(entry.to, `${label} later transaction target`) !== normalizeAddress(relevantTarget),
    ),
    `${label} was followed by another call to its state-read target in the same block`,
  );
  return block;
}

async function confirmReadBlock(rpcUrl: string, blockNumber: string, blockHash: string, label: string): Promise<void> {
  const block = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [
    `0x${BigInt(blockNumber).toString(16)}`,
    false,
  ]);
  invariant(
    quantity(block.number, `${label} confirmation block`) === BigInt(blockNumber) &&
      hash32(block.hash, `${label} confirmation hash`) === hash32(blockHash, `${label} archived hash`),
    `${label} block changed during deployment finalization`,
  );
}

async function replaySmokeStateReads(rpcUrl: string, smoke: SmokeEvidence): Promise<void> {
  const transactions = new Map(
    smoke.transactions.map((transaction) => [hash32(transaction.hash, "state-read transaction hash"), transaction]),
  );
  const accounting = smoke.stateReads.accounting;
  const deposit = transactions.get(hash32(accounting.depositTransactionHash, "accounting deposit hash"));
  invariant(deposit, "accounting reads reference an unarchived deposit transaction");
  invariant(
    normalizeAddress(accounting.actor, "accounting actor") === normalizeAddress(smoke.phases[0].actor) &&
      accounting.mintedShares === String(smoke.phases[0].resultA) &&
      accounting.totalAssets === String(smoke.phases[0].resultB),
    "accounting reads do not reproduce deposit phase results",
  );
  const accountingBlock = await verifyCanonicalReadBlock(
    rpcUrl,
    deposit,
    accounting.blockNumber,
    accounting.blockHash,
    smoke.vault,
    "accounting read",
  );
  const mintedShares = BigInt(accounting.mintedShares);
  const [actorShares, totalAssets, convertedAssets] = await Promise.all([
    replayUintCall(
      rpcUrl,
      smoke.vault,
      `${selector("balanceOf(address)")}${callAddress(accounting.actor)}`,
      accounting.blockNumber,
      "archived balanceOf",
    ),
    replayUintCall(rpcUrl, smoke.vault, selector("totalAssets()"), accounting.blockNumber, "archived totalAssets"),
    replayUintCall(
      rpcUrl,
      smoke.vault,
      `${selector("convertToAssets(uint256)")}${callWord(mintedShares, "accounting minted shares")}`,
      accounting.blockNumber,
      "archived convertToAssets",
    ),
  ]);
  invariant(
    mintedShares > 0n &&
      actorShares === BigInt(accounting.actorShares) &&
      actorShares >= mintedShares &&
      totalAssets === BigInt(accounting.totalAssets) &&
      convertedAssets === BigInt(accounting.convertedAssets) &&
      convertedAssets > 0n,
    "block-pinned accounting reads changed or do not match their archive",
  );
  await confirmReadBlock(rpcUrl, accounting.blockNumber, accountingBlock.hash, "accounting read");

  const rebalancePhases = smoke.phases.slice(1, -2);
  invariant(
    smoke.stateReads.rebalance.length === rebalancePhases.length,
    "rebalance state reads are not paired one-to-one with transaction-bearing phases",
  );
  for (let index = 0; index < rebalancePhases.length; ++index) {
    const phaseEvidence = rebalancePhases[index];
    const stateRead = smoke.stateReads.rebalance[index];
    invariant(
      phaseEvidence.transactionHashes.length === 1 && stateRead.operation === phaseEvidence.operation,
      "rebalance state read operation or transaction cardinality mismatch",
    );
    const transactionHash = hash32(phaseEvidence.transactionHashes[0], "rebalance state transaction hash");
    invariant(
      hash32(stateRead.transactionHash, "rebalance archived state transaction hash") === transactionHash,
      "rebalance state read references the wrong phase transaction",
    );
    const transaction = transactions.get(transactionHash);
    invariant(transaction, "rebalance state read references an unarchived transaction");
    const block = await verifyCanonicalReadBlock(
      rpcUrl,
      transaction,
      stateRead.blockNumber,
      stateRead.blockHash,
      smoke.rebalancer,
      `rebalance ${stateRead.operation} read`,
    );
    const [phaseValue, lastCompletedEpoch, activeWord] = await Promise.all([
      replayUintCall(rpcUrl, smoke.rebalancer, selector("phase()"), stateRead.blockNumber, "archived rebalance phase"),
      replayUintCall(
        rpcUrl,
        smoke.rebalancer,
        selector("lastCompletedEpoch()"),
        stateRead.blockNumber,
        "archived completed epoch",
      ),
      replayUintCall(
        rpcUrl,
        smoke.rebalancer,
        selector("isRebalanceActive()"),
        stateRead.blockNumber,
        "archived rebalance activity",
      ),
    ]);
    invariant(
      phaseValue === BigInt(stateRead.phase) &&
        lastCompletedEpoch === BigInt(stateRead.lastCompletedEpoch) &&
        activeWord === (stateRead.active ? 1n : 0n) &&
        phaseValue === asQuantity(phaseEvidence.resultA, "rebalance phase result") &&
        lastCompletedEpoch === asQuantity(phaseEvidence.resultB, "rebalance completed epoch result"),
      "block-pinned rebalance state changed or does not match its phase evidence",
    );
    invariant(
      (phaseValue === 11n && activeWord === 0n) || (phaseValue >= 1n && phaseValue <= 9n && activeWord === 1n),
      "block-pinned rebalance activity does not match its active or completed phase",
    );
    if (index === 0) {
      const timestamp = quantity(block.timestamp, "rebalance start block timestamp");
      invariant(
        timestamp === BigInt(smoke.rebalancePolicy.startBlockTimestamp) &&
          BigInt(smoke.rebalancePolicy.deadline) >= timestamp + 11n * 60n * 60n &&
          BigInt(smoke.rebalancePolicy.deadline) <= timestamp + 12n * 60n * 60n,
        "rebalance deadline is not bound to the canonical start block timestamp",
      );
    }
    await confirmReadBlock(rpcUrl, stateRead.blockNumber, block.hash, `rebalance ${stateRead.operation} read`);
  }
}

function requireEqualQuantity(
  actual: string | number,
  expected: string | number,
  label: string,
): void {
  invariant(asQuantity(actual, `plan ${label}`) === asQuantity(expected, `manifest ${label}`), `plan ${label} does not match the checked safety default`);
}

function verifySafetyDefaults(plan: DeploymentPlan, manifest: NetworkManifest): void {
  const defaults = manifest.safetyDefaults;
  requireEqualQuantity(plan.launchMode, defaults.launchModeValue, "launch mode");
  requireEqualQuantity(plan.governanceDelaySeconds, defaults.governanceDelaySeconds, "governance delay");
  requireEqualQuantity(plan.rebalanceCooldownSeconds, defaults.rebalanceCooldownSeconds, "rebalance cooldown");
  requireEqualQuantity(plan.withdrawalCooldownSeconds, defaults.withdrawalCooldownSeconds, "withdrawal cooldown");
  requireEqualQuantity(plan.maxDrawdownBps, defaults.maxDrawdownBps, "maximum drawdown");
  requireEqualQuantity(plan.maxDailyLossBps, defaults.maxDailyLossBps, "maximum daily loss");
  requireEqualQuantity(plan.minMarginBps, defaults.minMarginBps, "minimum margin");
  requireEqualQuantity(plan.maxLeverageBps, defaults.maxLeverageBps, "maximum leverage");
  requireEqualQuantity(plan.maxGrossExposureUsd, defaults.maxGrossExposureUsd, "maximum gross exposure");
  requireEqualQuantity(plan.maxPriceAge, defaults.maxPriceAge, "maximum price age");
  requireEqualQuantity(plan.defaultMarketCapUsd, defaults.defaultMarketCapUsd, "default market cap");
}

function expectedRegistryConstructorArguments(plan: DeploymentPlan): string {
  return `0x${addressWord(plan.admin)}`;
}

function expectedVaultConstructorArguments(plan: DeploymentPlan): string {
  const encodedWords = [
    addressWord(plan.asset),
    addressWord(plan.registry),
    addressWord(plan.admin),
    addressWord(plan.manager),
    addressWord(plan.keeper),
    addressWord(plan.pauser),
    addressWord(plan.feeRecipient),
    word(boundedQuantity(plan.governanceDelaySeconds, 48, "governance delay")),
    word(boundedQuantity(plan.rebalanceCooldownSeconds, 48, "rebalance cooldown")),
    word(boundedQuantity(plan.withdrawalCooldownSeconds, 48, "withdrawal cooldown")),
    word(boundedQuantity(plan.launchMode, 8, "launch mode")),
    word(boundedQuantity(plan.maxDrawdownBps, 16, "drawdown limit")),
    word(boundedQuantity(plan.maxDailyLossBps, 16, "daily loss limit")),
    word(boundedQuantity(plan.minMarginBps, 32, "minimum margin")),
    word(boundedQuantity(plan.maxLeverageBps, 32, "maximum leverage")),
    word(boundedQuantity(plan.maxGrossExposureUsd, 128, "gross exposure cap")),
    word(boundedQuantity(plan.maxPriceAge, 48, "maximum price age")),
    word(boundedQuantity(plan.defaultMarketCapUsd, 256, "default market cap")),
  ];
  return `0x${encodedWords.join("")}`;
}

function utf8Hex(value: string): string {
  return `0x${Buffer.from(value, "utf8").toString("hex")}`;
}

function concatHex(left: string, right: string): string {
  return `0x${normalizeHex(left).slice(2)}${normalizeHex(right).slice(2)}`;
}

function predictedCreate2(factory: string, salt: string, initCodeHash: string): string {
  const digest = keccakHex(`0xff${normalizeAddress(factory).slice(2)}${normalizeHex(salt).slice(2)}${normalizeHex(initCodeHash).slice(2)}`);
  return normalizeAddress(`0x${digest.slice(-40)}`);
}

function verifyInitCode(
  artifact: FoundryArtifact,
  constructorArguments: string,
  expectedHash: string,
  label: string,
): void {
  const creationCode = normalizeHex(artifact.bytecode.object);
  invariant(creationCode !== "0x", `${label} artifact has empty creation code`);
  const actualHash = keccakHex(concatHex(creationCode, constructorArguments));
  invariant(actualHash === normalizeHex(expectedHash), `${label} init code hash does not match its build artifact`);
}

function verifyBuildSettings(artifact: FoundryArtifact, artifactName: string, label: string): void {
  const metadata = artifact.metadata;
  invariant(metadata.language === "Solidity", `${label} artifact language mismatch`);
  invariant(metadata.compiler.version.startsWith("0.8.26+"), `${label} artifact compiler mismatch`);
  invariant(metadata.settings.evmVersion === "cancun", `${label} artifact EVM version mismatch`);
  invariant(metadata.settings.viaIR, `${label} artifact did not use viaIR`);
  invariant(
    metadata.settings.optimizer.enabled && metadata.settings.optimizer.runs === 200,
    `${label} artifact optimizer settings mismatch`,
  );
  invariant(
    metadata.settings.metadata.bytecodeHash === "none" && !metadata.settings.metadata.appendCBOR,
    `${label} artifact metadata settings mismatch`,
  );
  const separator = artifactName.lastIndexOf(":");
  const source = artifactName.slice(0, separator);
  const contract = artifactName.slice(separator + 1);
  invariant(
    Object.keys(metadata.settings.compilationTarget).length === 1 &&
      metadata.settings.compilationTarget[source] === contract,
    `${label} artifact compilation target mismatch`,
  );
}

function verifyDeploymentTransaction(
  entry: FoundryTransaction | undefined,
  factory: string,
  salt: string,
  initCodeHash: string,
  label: string,
): void {
  if (!entry) return;
  invariant(entry.transaction.to, `${label} deployment transaction omitted the factory destination`);
  invariant(normalizeAddress(entry.transaction.to) === normalizeAddress(factory), `${label} was not sent to the checked factory`);
  const input = normalizeHex(entry.transaction.input ?? entry.transaction.data ?? "0x");
  const saltBody = normalizeHex(salt).slice(2);
  invariant(input.slice(2, 66) === saltBody, `${label} transaction salt mismatch`);
  invariant(keccakHex(`0x${input.slice(66)}`) === normalizeHex(initCodeHash), `${label} transaction init code mismatch`);
}

function locateDeploymentTransaction(
  transactions: FoundryTransaction[],
  salt: string,
  required: boolean,
  label: string,
): FoundryTransaction | undefined {
  const prefix = salt.toLowerCase().replace(/^0x/, "");
  const matches = transactions.filter((entry) => {
    const input = (entry.transaction.input ?? entry.transaction.data ?? "").toLowerCase().replace(/^0x/, "");
    return input.startsWith(prefix);
  });
  if (required) invariant(matches.length === 1, `${label} deployment transaction was not uniquely identified`);
  else invariant(matches.length <= 1, `${label} deployment transaction appeared more than once`);
  return matches[0];
}

function transactionHash(entry: FoundryTransaction | undefined): string | null {
  if (!entry) return null;
  invariant(entry.hash && /^0x[0-9a-fA-F]{64}$/.test(entry.hash), "Foundry transaction omitted a valid hash");
  return entry.hash.toLowerCase();
}

async function verifyRpcTransaction(
  rpcUrl: string,
  entry: FoundryTransaction,
  receipt: FoundryReceipt,
): Promise<VerifiedRpcTransaction> {
  const foundryHash = transactionHash(entry)!;
  const [rpcTransaction, rpcReceipt] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "eth_getTransactionByHash", [foundryHash]),
    rpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [foundryHash]),
  ]);
  invariant(rpcTransaction, `RPC has no transaction ${foundryHash}`);
  invariant(rpcReceipt, `RPC has no receipt ${foundryHash}`);

  invariant(hash32(rpcTransaction.hash, "RPC transaction hash") === foundryHash, `RPC transaction hash mismatch for ${foundryHash}`);
  invariant(
    hash32(receipt.transactionHash, "Foundry receipt transaction hash") === foundryHash &&
      hash32(rpcReceipt.transactionHash, "RPC receipt transaction hash") === foundryHash,
    `receipt transaction hash mismatch for ${foundryHash}`,
  );
  invariant(
    normalizeAddress(rpcTransaction.from, "RPC transaction sender") ===
      normalizeAddress(entry.transaction.from, "Foundry transaction sender") &&
      normalizeAddress(rpcReceipt.from, "RPC receipt sender") === normalizeAddress(receipt.from, "Foundry receipt sender") &&
      normalizeAddress(rpcReceipt.from, "RPC receipt sender") === normalizeAddress(rpcTransaction.from, "RPC transaction sender"),
    `sender mismatch for ${foundryHash}`,
  );

  invariant(entry.transaction.to && receipt.to && rpcTransaction.to && rpcReceipt.to, `factory destination missing for ${foundryHash}`);
  const foundryDestination = normalizeAddress(entry.transaction.to, "Foundry transaction destination");
  invariant(
    normalizeAddress(receipt.to, "Foundry receipt destination") === foundryDestination &&
      normalizeAddress(rpcTransaction.to, "RPC transaction destination") === foundryDestination &&
      normalizeAddress(rpcReceipt.to, "RPC receipt destination") === foundryDestination,
    `destination mismatch for ${foundryHash}`,
  );

  invariant(
    normalizeHex(rpcTransaction.input) === normalizeHex(entry.transaction.input ?? entry.transaction.data ?? "0x"),
    `input mismatch for ${foundryHash}`,
  );
  invariant(
    quantity(rpcTransaction.nonce, "RPC transaction nonce") === asQuantity(entry.transaction.nonce, "Foundry transaction nonce"),
    `nonce mismatch for ${foundryHash}`,
  );
  invariant(
    quantity(rpcTransaction.value, "RPC transaction value") === asQuantity(entry.transaction.value, "Foundry transaction value"),
    `value mismatch for ${foundryHash}`,
  );

  invariant(rpcTransaction.blockHash && rpcTransaction.blockNumber, `RPC transaction ${foundryHash} is not mined`);
  const foundryBlockHash = hash32(receipt.blockHash, "Foundry receipt block hash");
  invariant(
    hash32(rpcTransaction.blockHash, "RPC transaction block hash") === foundryBlockHash &&
      hash32(rpcReceipt.blockHash, "RPC receipt block hash") === foundryBlockHash,
    `block hash mismatch for ${foundryHash}`,
  );
  const foundryBlockNumber = asQuantity(receipt.blockNumber, "Foundry receipt block number");
  invariant(
    quantity(rpcTransaction.blockNumber, "RPC transaction block number") === foundryBlockNumber &&
      quantity(rpcReceipt.blockNumber, "RPC receipt block number") === foundryBlockNumber,
    `block number mismatch for ${foundryHash}`,
  );
  invariant(
    quantity(rpcReceipt.status, "RPC receipt status") === asQuantity(receipt.status, "Foundry receipt status"),
    `status mismatch for ${foundryHash}`,
  );
  invariant(
    quantity(rpcReceipt.gasUsed, "RPC receipt gas used") === asQuantity(receipt.gasUsed, "Foundry receipt gas used"),
    `gas used mismatch for ${foundryHash}`,
  );

  return { rpcTransaction, rpcReceipt };
}

async function run(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const checkedManifestPath = manifestPath(args.network);
  const manifest = await loadJson<NetworkManifest>(checkedManifestPath);
  const networkManifestSha256 = await sha256File(checkedManifestPath);
  const stagingDirectory = resolve(contractsDir, "deployments/staging");
  const preflightPath = checkedInputPath(
    args.preflight,
    resolve(contractsDir, "deployments/attestations"),
    "broadcast preflight",
  );
  const planPath = checkedInputPath(args.plan, stagingDirectory, "deployment plan");
  const activationRequestPath = checkedInputPath(
    args.activationRequest,
    stagingDirectory,
    "inactive activation evidence",
  );
  const activationPath = checkedInputPath(args.activation, stagingDirectory, "activation evidence");
  const smokePath = args.smoke ? checkedInputPath(args.smoke, stagingDirectory, "smoke evidence") : undefined;
  const preflight = await loadJson<BroadcastPreflight>(preflightPath);
  const plan = await loadJson<DeploymentPlan>(planPath);
  const activationRequest = await loadJson<ActivationEvidence>(activationRequestPath);
  const activation = await loadJson<ActivationEvidence>(activationPath);
  const activationRequestBroadcastPath = checkedActivationBroadcastPath(
    args.activationRequestBroadcast,
    manifest.network.chainId,
  );
  const activationBroadcastPath = checkedActivationBroadcastPath(args.activationBroadcast, manifest.network.chainId);
  invariant(
    activationRequestBroadcastPath !== activationBroadcastPath,
    "inactive and active observations must use distinct immutable broadcasts",
  );
  const [activationRequestBroadcast, activeObservationBroadcast, activationRequestBroadcastSha256, activationBroadcastSha256] =
    await Promise.all([
      loadJson<FoundryBroadcast>(activationRequestBroadcastPath),
      loadJson<FoundryBroadcast>(activationBroadcastPath),
      sha256File(activationRequestBroadcastPath),
      sha256File(activationBroadcastPath),
    ]);
  verifyActivationBroadcastSource(activationRequest, activationRequestBroadcast, activationRequestBroadcastSha256, true);
  verifyActivationBroadcastSource(activation, activeObservationBroadcast, activationBroadcastSha256, false);
  const broadcastPaths = args.broadcasts.map((broadcast) =>
    checkedInputPath(broadcast, resolve(contractsDir, "broadcast"), "Foundry broadcast"),
  );
  invariant(new Set(broadcastPaths).size === broadcastPaths.length, "the same Foundry broadcast was supplied more than once");
  const [broadcasts, foundryBroadcastSha256s] = await Promise.all([
    Promise.all(broadcastPaths.map((broadcastPath) => loadJson<FoundryBroadcast>(broadcastPath))),
    Promise.all(broadcastPaths.map((broadcastPath) => sha256File(broadcastPath))),
  ]);
  invariant(
    new Set(foundryBroadcastSha256s).size === foundryBroadcastSha256s.length,
    "duplicate Foundry broadcast contents were supplied",
  );
  for (const entry of broadcasts) {
    invariant(Array.isArray(entry.transactions) && Array.isArray(entry.receipts), "malformed Foundry broadcast");
    invariant(entry.pending === undefined || Array.isArray(entry.pending), "malformed Foundry pending transaction list");
  }
  const broadcast: FoundryBroadcast = {
    transactions: broadcasts.flatMap((entry) => entry.transactions),
    receipts: broadcasts.flatMap((entry) => entry.receipts),
    pending: broadcasts.flatMap((entry) => entry.pending ?? []),
  };
  const smoke = smokePath ? await loadJson<SmokeEvidence>(smokePath) : undefined;

  invariant(plan.schemaVersion === 1, "unsupported deployment plan schema");
  invariant(
    preflight.schemaVersion === 1 &&
      preflight.kind === "cake-broadcast-preflight" &&
      preflight.valid &&
      preflight.broadcastReady &&
      !preflight.checkOnly &&
      !preflight.dryRunOnly,
    "a broadcast-ready preflight attestation is required",
  );
  invariant(
    preflight.network === manifest.network.slug && preflight.chainId === manifest.network.chainId,
    "preflight network mismatch",
  );
  invariant(preflight.assetCount === manifest.canonicalAssets.expectedCount, "preflight asset count mismatch");
  invariant(
    Number.isSafeInteger(preflight.evmBlockNumber) &&
      preflight.evmBlockNumber > 0 &&
      Number.isSafeInteger(preflight.l1BlockNumber) &&
      preflight.l1BlockNumber > 0,
    "preflight block evidence is invalid",
  );
  invariant(!preflight.gitDirty, "preflight was produced from a dirty worktree");
  invariant(
    normalizeHex(preflight.networkManifestSha256) === normalizeHex(networkManifestSha256),
    "preflight used a different network manifest",
  );
  invariant(
    normalizeHex(preflight.assetSnapshotSha256) === normalizeHex(await sha256File(resolve(repositoryRoot, manifest.canonicalAssets.snapshotPath))),
    "preflight used a different canonical asset snapshot",
  );
  invariant(
    normalizeHex(preflight.validatedCodeHashes.create2Factory) ===
      normalizeHex(manifest.deterministicDeployment.factory.runtimeCodeHash) &&
      normalizeHex(preflight.validatedCodeHashes.coreWriter) ===
        normalizeHex(manifest.hyperCore.coreWriter.runtimeCodeHash) &&
      normalizeHex(preflight.validatedCodeHashes.usdcProxy) === normalizeHex(manifest.usdc.proxyRuntimeCodeHash) &&
      normalizeHex(preflight.validatedCodeHashes.usdcImplementation) ===
        normalizeHex(manifest.usdc.implementationRuntimeCodeHash),
    "preflight code hashes do not match the checked manifest",
  );
  const dualBlockPolicy = manifest.deterministicDeployment.dualBlockDeployment;
  const dualBlockEvidence = preflight.dualBlockDeployment;
  invariant(
    dualBlockPolicy.usingBigBlocksRpcMethod === "eth_usingBigBlocks" &&
      dualBlockPolicy.bigBlockGasPriceRpcMethod === "eth_bigBlockGasPrice" &&
      dualBlockPolicy.bigBlockGasLimit === 30_000_000 &&
      dualBlockPolicy.maxDeploymentGas > 0 &&
      dualBlockPolicy.maxDeploymentGas < dualBlockPolicy.bigBlockGasLimit &&
      dualBlockPolicy.gasEstimateMultiplierPercent >= 100 &&
      Math.ceil((dualBlockPolicy.maxDeploymentGas * dualBlockPolicy.gasEstimateMultiplierPercent) / 100) <=
        dualBlockPolicy.bigBlockGasLimit,
    "checked dual-block deployment policy is unsafe",
  );
  invariant(dualBlockEvidence.usingBigBlocks === true, "preflight did not verify big-block routing for the deployer");
  invariant(/^[1-9][0-9]*$/.test(dualBlockEvidence.bigBlockGasPrice), "preflight big-block gas price is invalid");
  invariant(
    Number.isSafeInteger(dualBlockEvidence.observedBigBlock.number) &&
      dualBlockEvidence.observedBigBlock.number > 0 &&
      hash32(dualBlockEvidence.observedBigBlock.hash, "observed big-block hash") &&
      dualBlockEvidence.observedBigBlock.gasLimit === dualBlockPolicy.bigBlockGasLimit,
    "preflight big-block observation is invalid",
  );
  for (const [label, evidence] of [
    ["registry", dualBlockEvidence.registry],
    ["vault", dualBlockEvidence.vault],
  ] as const) {
    invariant(!evidence.alreadyDeployed, `${label} was already deployed at preflight; use the original immutable broadcast`);
    invariant(evidence.estimatedGas !== null && /^[1-9][0-9]*$/.test(evidence.estimatedGas), `${label} gas estimate is invalid`);
    invariant(BigInt(evidence.estimatedGas) <= BigInt(dualBlockPolicy.maxDeploymentGas), `${label} gas estimate exceeds policy`);
  }
  invariant(plan.network === manifest.network.slug && plan.chainId === manifest.network.chainId, "plan network mismatch");
  invariant(normalizeAddress(plan.create2Factory) === normalizeAddress(manifest.deterministicDeployment.factory.address), "factory mismatch");
  invariant(
    hash32(plan.registrySalt, "plan registry salt") ===
      hash32(manifest.deterministicDeployment.registrySalt, "manifest registry salt"),
    "plan registry salt does not match the checked manifest",
  );
  invariant(
    hash32(plan.vaultSalt, "plan vault salt") === hash32(manifest.deterministicDeployment.vaultSalt, "manifest vault salt"),
    "plan vault salt does not match the checked manifest",
  );
  invariant(hash32(plan.registrySalt, "plan registry salt") !== hash32(plan.vaultSalt, "plan vault salt"), "deployment salts collide");
  invariant(preflight.deploymentIntent, "preflight omitted its deployment intent");
  invariant(
    preflight.deploymentIntent.registry && preflight.deploymentIntent.vault,
    "preflight deployment intent omitted a target",
  );
  invariant(
    normalizeAddress(preflight.deploymentIntent.factory, "preflight intent factory") === normalizeAddress(plan.create2Factory),
    "preflight deployment intent factory mismatch",
  );
  invariant(
    preflight.deploymentIntent.registry.artifact === plan.registryArtifact &&
      hash32(preflight.deploymentIntent.registry.salt, "preflight registry salt") === hash32(plan.registrySalt, "plan registry salt") &&
      hash32(preflight.deploymentIntent.registry.initCodeHash, "preflight registry init code hash") ===
        hash32(plan.registryInitCodeHash, "plan registry init code hash") &&
      normalizeAddress(preflight.deploymentIntent.registry.predictedAddress, "preflight registry prediction") ===
        normalizeAddress(plan.registry),
    "preflight registry deployment intent mismatch",
  );
  invariant(
    preflight.deploymentIntent.vault.artifact === plan.vaultArtifact &&
      hash32(preflight.deploymentIntent.vault.salt, "preflight vault salt") === hash32(plan.vaultSalt, "plan vault salt") &&
      hash32(preflight.deploymentIntent.vault.initCodeHash, "preflight vault init code hash") ===
        hash32(plan.vaultInitCodeHash, "plan vault init code hash") &&
      normalizeAddress(preflight.deploymentIntent.vault.predictedAddress, "preflight vault prediction") ===
        normalizeAddress(plan.vault),
    "preflight vault deployment intent mismatch",
  );
  invariant(normalizeAddress(plan.asset) === normalizeAddress(manifest.usdc.address), "plan accounting asset mismatch");
  invariant(plan.canonicalAssetCount === manifest.canonicalAssets.expectedCount, "plan asset count mismatch");
  invariant(
    normalizeHex(plan.canonicalAssetConfigHash) === CANONICAL_ASSET_CONFIG_HASH,
    "plan canonical asset configuration hash mismatch",
  );
  invariant(
    normalizeHex(plan.sourceMetadataSha256) === `0x${manifest.hyperCore.perpDex.metaResponseSha256.toLowerCase()}`,
    "plan metadata source hash mismatch",
  );
  invariant(
    normalizeHex(plan.registryConstructorArguments) === expectedRegistryConstructorArguments(plan),
    "registry named constructor arguments do not match their ABI encoding",
  );
  invariant(
    normalizeHex(plan.vaultConstructorArguments) === expectedVaultConstructorArguments(plan),
    "vault named constructor arguments do not match their ABI encoding",
  );
  verifySafetyDefaults(plan, manifest);
  invariant(preflight.deployer && normalizeAddress(preflight.deployer) === normalizeAddress(plan.deployer), "preflight signer mismatch");
  for (const role of ["admin", "manager", "keeper", "pauser", "feeRecipient"] as const) {
    invariant(
      normalizeAddress(preflight.recipients[role], `preflight ${role}`) === normalizeAddress(plan[role]),
      `preflight ${role} recipient mismatch`,
    );
  }
  const [activationRequestSha256, activationSha256] = await Promise.all([
    sha256File(activationRequestPath),
    sha256File(activationPath),
  ]);
  if (manifest.network.environment === "testnet") {
    invariant(smoke, "testnet deployment artifacts require complete smoke evidence");
  }
  if (smoke) {
    invariant(smoke.schemaVersion === 2 && smoke.passed, "smoke evidence did not pass");
    invariant(
      smoke.reviewedVoting && smoke.rebalancePolicy && smoke.stateReads?.accounting &&
        Array.isArray(smoke.stateReads.rebalance),
      "smoke evidence omitted reviewed contract, policy, or pinned state-read evidence",
    );
    invariant(smoke.network === plan.network && smoke.chainId === plan.chainId, "smoke network mismatch");
    invariant(normalizeAddress(smoke.vault) === normalizeAddress(plan.vault), "smoke target mismatch");
    normalizeAddress(smoke.voting, "smoke voting contract");
    invariant(
      normalizeAddress(smoke.rebalancer, "smoke rebalancer") === normalizeAddress(plan.vault),
      "smoke rebalancer is not the integrated vault",
    );
    hash32(smoke.runtimeCodeHashes.vault, "smoke vault runtime code hash");
    hash32(smoke.runtimeCodeHashes.voting, "smoke voting runtime code hash");
    hash32(smoke.runtimeCodeHashes.rebalancer, "smoke rebalancer runtime code hash");
    invariant(
      smoke.reviewedVoting.artifact === REVIEWED_CROWD_VOTING_ARTIFACT &&
        normalizeAddress(smoke.reviewedVoting.shareToken, "reviewed voting share token") === normalizeAddress(plan.vault) &&
        hash32(smoke.reviewedVoting.runtimeCodeHash, "reviewed voting runtime code hash") ===
          hash32(smoke.runtimeCodeHashes.voting, "smoke voting runtime code hash") &&
        hash32(smoke.runtimeCodeHashes.rebalancer, "smoke rebalancer runtime code hash") ===
          hash32(smoke.runtimeCodeHashes.vault, "smoke vault runtime code hash"),
      "smoke dependencies are not the reviewed vault-integrated voting and rebalance contracts",
    );
    hash32(smoke.reviewedVoting.buildArtifactSha256, "reviewed voting build artifact SHA-256");
    invariant(
      hash32(smoke.activationRequestEvidenceSha256, "smoke inactive evidence SHA-256") ===
        hash32(activationRequestSha256, "inactive evidence SHA-256") &&
      hash32(smoke.activationEvidenceSha256, "smoke activation evidence SHA-256") ===
        hash32(activationSha256, "activation evidence SHA-256") &&
        smoke.activationObservedEvmBlock === activation.observedEvmBlockNumber,
      "smoke evidence used a different activation observation",
    );
    invariant(
      Array.isArray(smoke.sourceBroadcastSha256s) &&
        smoke.sourceBroadcastSha256s.length >= 5 &&
        new Set(smoke.sourceBroadcastSha256s.map((hash) => hash32(hash, "smoke broadcast SHA-256"))).size ===
          smoke.sourceBroadcastSha256s.length,
      "smoke evidence has invalid broadcast provenance",
    );
    invariant(Array.isArray(smoke.transactions) && smoke.transactions.length >= 7, "smoke transaction evidence is incomplete");
    invariant(
      new Set(smoke.transactions.map((transaction) => hash32(transaction.hash, "smoke transaction hash"))).size ===
        smoke.transactions.length,
      "smoke transaction evidence contains duplicates",
    );
    const smokeActors = new Set(smoke.phases.map((entry) => normalizeAddress(entry.actor, "smoke actor")));
    invariant(
      smoke.transactions.every((transaction) => smokeActors.has(normalizeAddress(transaction.from, "smoke sender"))),
      "smoke transaction evidence contains an unknown sender",
    );
    requireArchivedCall(smoke.transactions, "approve(address,uint256)", plan.asset);
    requireArchivedCall(smoke.transactions, "deposit(uint256,address)", plan.vault);
    requireArchivedCall(smoke.transactions, "castLayerVote(uint64,uint8,int16)", smoke.voting);
    requireArchivedCall(
      smoke.transactions,
      "startRebalance((uint64,uint32,uint16,uint8,uint8,(uint32,int64,uint64,uint64)[],(uint32,uint128)[]))",
      smoke.rebalancer,
    );
    requireArchivedCall(smoke.transactions, "advanceRebalance(uint8)", smoke.rebalancer);
    requireArchivedCall(smoke.transactions, "requestRedeem(uint256,address,address,uint256,uint48)", plan.vault);
    requireArchivedCall(smoke.transactions, "claimWithdrawal(uint256)", plan.vault);
    const requiredOperations = [
      ["deposit-vote", "deposit-and-vote"],
      ["rebalance", "start"],
      ["rebalance", "advance"],
      ["request-withdrawal", "request"],
      ["claim", "claim"],
    ];
    for (const [phase, operation] of requiredOperations) {
      invariant(
        smoke.phases.some(
          (entry) => entry.passed && entry.transactionSent && entry.phase === phase && entry.operation === operation,
        ),
        `smoke evidence omitted ${phase}:${operation}`,
      );
    }
    invariant(
      smoke.phases.some(
        (entry) =>
          entry.passed &&
          entry.transactionSent &&
          entry.phase === "rebalance" &&
          entry.operation === "advance" &&
          asQuantity(entry.resultA, "terminal rebalance phase") === 11n &&
          asQuantity(entry.resultB, "completed rebalance epoch") > 0n,
      ),
      "smoke evidence never reached the completed rebalance phase",
    );
  }

  const roleRecipients = [plan.admin, plan.manager, plan.keeper, plan.pauser, plan.feeRecipient].map((recipient) =>
    normalizeAddress(recipient),
  );
  invariant(new Set(roleRecipients).size === roleRecipients.length, "plan role recipients are not distinct");
  invariant(!roleRecipients.includes(normalizeAddress(plan.deployer)), "deployment signer retained a configured role");
  if (manifest.network.environment === "mainnet") {
    invariant(plan.launchMode === 3, "mainnet plan is not WithdrawOnly");
    invariant(asQuantity(plan.maxGrossExposureUsd, "gross exposure cap") === 0n, "mainnet gross exposure is enabled");
    invariant(asQuantity(plan.defaultMarketCapUsd, "market cap") === 0n, "mainnet market exposure is enabled");
    invariant(plan.governanceDelaySeconds >= 172_800, "mainnet governance delay is too short");
    invariant(plan.rebalanceCooldownSeconds >= 86_400, "mainnet rebalance cooldown is too short");
    invariant(plan.withdrawalCooldownSeconds >= 86_400, "mainnet withdrawal cooldown is too short");
  }

  invariant(Array.isArray(broadcast.transactions) && Array.isArray(broadcast.receipts), "malformed Foundry broadcast");
  invariant(plan.registryCreated && plan.vaultCreated, "finalization requires the original deployment run, not an idempotent replay");
  invariant((broadcast.pending ?? []).length === 0, "Foundry broadcast still has pending transactions");
  invariant(broadcast.transactions.length === 2, "combined Foundry broadcasts must contain exactly two deployment transactions");
  invariant(broadcast.receipts.length === broadcast.transactions.length, "Foundry receipt count mismatch");
  const receiptByHash = new Map(
    broadcast.receipts.map((receipt) => [hash32(receipt.transactionHash, "Foundry receipt transaction hash"), receipt]),
  );
  invariant(receiptByHash.size === broadcast.receipts.length, "Foundry broadcast contains duplicate receipts");
  const foundryTransactionHashes = broadcast.transactions.map((transaction) => transactionHash(transaction)!);
  invariant(
    new Set(foundryTransactionHashes).size === foundryTransactionHashes.length,
    "combined Foundry broadcasts contain a duplicate transaction",
  );
  const preflightBlock = BigInt(preflight.evmBlockNumber);
  for (const receipt of broadcast.receipts) {
    invariant(asQuantity(receipt.status, "receipt status") === 1n, `transaction ${receipt.transactionHash} failed`);
    const receiptBlock = asQuantity(receipt.blockNumber, "receipt block");
    invariant(
      deploymentReceiptIsFresh(preflightBlock, receiptBlock),
      `transaction ${receipt.transactionHash} was not mined within the 64-block preflight validity window`,
    );
  }
  for (const transaction of broadcast.transactions) {
    const hash = transactionHash(transaction);
    invariant(hash && receiptByHash.has(hash), `transaction ${hash ?? "unknown"} has no receipt`);
    invariant(normalizeAddress(transaction.transaction.from) === normalizeAddress(plan.deployer), "transaction signer mismatch");
    const receipt = receiptByHash.get(hash)!;
    invariant(normalizeAddress(receipt.from) === normalizeAddress(plan.deployer), "receipt signer mismatch");
    invariant(transaction.transaction.to && receipt.to, "factory transaction or receipt omitted its destination");
    invariant(
      normalizeAddress(transaction.transaction.to) === normalizeAddress(receipt.to),
      "transaction and receipt destinations disagree",
    );
    if (transaction.transaction.chainId !== undefined) {
      invariant(asQuantity(transaction.transaction.chainId, "transaction chain ID") === BigInt(plan.chainId), "transaction chain mismatch");
    }
  }

  const registryTx = locateDeploymentTransaction(
    broadcast.transactions,
    plan.registrySalt,
    true,
    "registry",
  );
  const vaultTx = locateDeploymentTransaction(broadcast.transactions, plan.vaultSalt, true, "vault");
  verifyDeploymentTransaction(registryTx, plan.create2Factory, plan.registrySalt, plan.registryInitCodeHash, "registry");
  verifyDeploymentTransaction(vaultTx, plan.create2Factory, plan.vaultSalt, plan.vaultInitCodeHash, "vault");
  const registryTxHash = transactionHash(registryTx);
  const vaultTxHash = transactionHash(vaultTx);
  invariant(registryTxHash !== vaultTxHash, "registry and vault resolve to the same deployment transaction");
  for (const [label, hash, estimate] of [
    ["registry", registryTxHash!, BigInt(dualBlockEvidence.registry.estimatedGas!)],
    ["vault", vaultTxHash!, BigInt(dualBlockEvidence.vault.estimatedGas!)],
  ] as const) {
    const used = asQuantity(receiptByHash.get(hash)!.gasUsed, `${label} deployment gas used`);
    invariant(used <= BigInt(dualBlockPolicy.maxDeploymentGas), `${label} deployment exceeded the checked gas ceiling`);
    invariant(
      used * 100n <= estimate * BigInt(dualBlockPolicy.gasEstimateMultiplierPercent),
      `${label} deployment exceeded its attested gas estimate multiplier`,
    );
  }

  invariant(
    predictedCreate2(plan.create2Factory, plan.registrySalt, plan.registryInitCodeHash) === normalizeAddress(plan.registry),
    "registry address is not its CREATE2 prediction",
  );
  invariant(
    predictedCreate2(plan.create2Factory, plan.vaultSalt, plan.vaultInitCodeHash) === normalizeAddress(plan.vault),
    "vault address is not its CREATE2 prediction",
  );

  const commit = command(["git", "rev-parse", "HEAD"]);
  invariant(/^[0-9a-f]{40}$/.test(commit), "git returned a malformed source commit");
  invariant(preflight.sourceCommit === commit, "preflight source commit does not match the finalized source");
  const gitStatus = command(["git", "status", "--porcelain", "--untracked-files=normal"]);
  const gitDirty = gitStatus.length > 0;
  if (manifest.deploymentPolicy.requireCleanGit) invariant(!gitDirty, "broadcast artifacts require a clean git worktree");
  command(["forge", "build", "--force"], contractsDir);
  const reviewedVotingBuild = smoke ? await rebuildReviewedCrowdVoting(plan.vault) : undefined;
  if (smoke && reviewedVotingBuild) {
    invariant(
      hash32(smoke.reviewedVoting.buildArtifactSha256, "archived voting build artifact SHA-256") ===
        hash32(reviewedVotingBuild.buildArtifactSha256, "rebuilt voting artifact SHA-256") &&
        hash32(smoke.reviewedVoting.runtimeCodeHash, "archived reviewed voting runtime hash") ===
          reviewedVotingBuild.expectedRuntimeCodeHash &&
        normalizeAddress(smoke.reviewedVoting.shareToken) === reviewedVotingBuild.shareToken,
      "reviewed CrowdVoting build or SHARE_TOKEN binding changed since smoke finalization",
    );
  }

  const rpcUrl = requireCheckedRpcUrl(manifest.network.rpcUrl, process.env.CAKE_RPC_URL);
  const chainId = Number(quantity(await rpc<string>(rpcUrl, "eth_chainId", []), "chain ID"));
  invariant(chainId === plan.chainId, "artifact finalizer connected to the wrong chain");
  const canonicalPreflightBlock = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [
    `0x${BigInt(preflight.evmBlockNumber).toString(16)}`,
    false,
  ]);
  invariant(
    quantity(canonicalPreflightBlock.number, "canonical preflight block number") === BigInt(preflight.evmBlockNumber) &&
      hash32(canonicalPreflightBlock.hash, "canonical preflight block hash") ===
        hash32(preflight.evmBlockHash, "attested preflight block hash"),
    "preflight EVM block is not canonical",
  );
  const usingBigBlocks = await rpc<boolean>(
    rpcUrl,
    dualBlockPolicy.usingBigBlocksRpcMethod,
    [normalizeAddress(plan.deployer)],
  );
  invariant(usingBigBlocks === false, "deployment signer is still opted into big blocks; disable it before finalization");
  const deploymentBlocks = await Promise.all(
    broadcast.receipts.map((receipt) => {
      const number = asQuantity(receipt.blockNumber, "deployment receipt block");
      return rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [`0x${number.toString(16)}`, false]);
    }),
  );
  deploymentBlocks.forEach((block, index) => {
    const receipt = broadcast.receipts[index];
    invariant(
      quantity(block.gasLimit, "deployment block gas limit") === BigInt(dualBlockPolicy.bigBlockGasLimit) &&
        hash32(block.hash, "deployment block hash") === hash32(receipt.blockHash, "deployment receipt block hash"),
      `deployment transaction ${receipt.transactionHash} was not mined in an attested HyperEVM big block`,
    );
  });
  const replayedActivation = await verifyArchivedActivationPair({
    network: manifest.network.slug,
    vault: plan.vault,
    inactive: activationRequest,
    active: activation,
    inactiveSha256: activationRequestSha256,
    expectedManifestSha256: networkManifestSha256,
    rpcUrl,
  });
  invariant(
    replayedActivation.inactive.observedEvmBlockNumber === activationRequest.observedEvmBlockNumber &&
      replayedActivation.active.observedEvmBlockNumber === activation.observedEvmBlockNumber,
    "activation replay returned different observations",
  );
  let smokeRpcReceipts: RpcReceipt[] = [];
  if (smoke) {
    smokeRpcReceipts = await Promise.all(
      smoke.transactions.map((transaction) => verifyArchivedTransaction(rpcUrl, transaction)),
    );
    validateSmokeBindings(
      smoke,
      new Map(smokeRpcReceipts.map((receipt) => [hash32(receipt.transactionHash, "smoke receipt hash"), receipt])),
      activationSha256,
      activation.observedEvmBlockNumber,
      plan.asset,
    );
    await replaySmokeStateReads(rpcUrl, smoke);
  }
  const verifiedRpcTransactions = await Promise.all(
    broadcast.transactions.map((entry) => {
      const hash = transactionHash(entry)!;
      return verifyRpcTransaction(rpcUrl, entry, receiptByHash.get(hash)!);
    }),
  );
  const verifiedVaultDeployment = verifiedRpcTransactions.find(
    ({ rpcTransaction }) => hash32(rpcTransaction.hash, "vault RPC transaction hash") === vaultTxHash,
  );
  invariant(
    verifiedVaultDeployment?.rpcTransaction.blockNumber &&
      verifiedVaultDeployment.rpcTransaction.transactionIndex !== null,
    "verified vault deployment omitted its block position",
  );
  const vaultDeploymentPosition =
    quantity(verifiedVaultDeployment.rpcTransaction.blockNumber, "vault deployment block") * (1n << 64n) +
    quantity(verifiedVaultDeployment.rpcTransaction.transactionIndex, "vault deployment transaction index");
  const inactiveObservationPosition =
    BigInt(activationRequest.observationTransaction.blockNumber) * (1n << 64n) +
    BigInt(activationRequest.observationTransaction.transactionIndex);
  invariant(
    inactiveObservationPosition > vaultDeploymentPosition,
    "inactive HyperCore observation did not occur after the vault deployment transaction",
  );
  const latest = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", ["latest", false]);
  const verificationBlock = quantity(latest.number, "verification block");
  const verificationBlockTag = `0x${verificationBlock.toString(16)}`;
  const [registryCode, vaultCode, factoryCode, votingCode, rebalancerCode] = await Promise.all([
    rpc<string>(rpcUrl, "eth_getCode", [plan.registry, verificationBlockTag]),
    rpc<string>(rpcUrl, "eth_getCode", [plan.vault, verificationBlockTag]),
    rpc<string>(rpcUrl, "eth_getCode", [plan.create2Factory, verificationBlockTag]),
    smoke ? rpc<string>(rpcUrl, "eth_getCode", [smoke.voting, verificationBlockTag]) : Promise.resolve("0x"),
    smoke ? rpc<string>(rpcUrl, "eth_getCode", [smoke.rebalancer, verificationBlockTag]) : Promise.resolve("0x"),
  ]);
  invariant(normalizeHex(registryCode) !== "0x", "deployed registry has no code");
  invariant(normalizeHex(vaultCode) !== "0x", "deployed vault has no code");
  invariant(
    keccakHex(factoryCode) === manifest.deterministicDeployment.factory.runtimeCodeHash.toLowerCase(),
    "CREATE2 factory changed before finalization",
  );
  if (smoke) {
    invariant(
      keccakHex(vaultCode) === hash32(smoke.runtimeCodeHashes.vault, "smoke vault runtime code hash") &&
        normalizeHex(votingCode) !== "0x" &&
        reviewedVotingBuild !== undefined &&
        normalizeHex(votingCode) === reviewedVotingBuild.expectedRuntimeCode &&
        keccakHex(votingCode) === hash32(smoke.runtimeCodeHashes.voting, "smoke voting runtime code hash") &&
        normalizeHex(rebalancerCode) !== "0x" &&
        keccakHex(rebalancerCode) === hash32(smoke.runtimeCodeHashes.rebalancer, "smoke rebalancer runtime code hash"),
      "a smoke dependency runtime changed before deployment finalization",
    );
    const shareTokenResult = normalizeHex(
      await rpc<string>(rpcUrl, "eth_call", [
        { to: normalizeAddress(smoke.voting), data: selector("SHARE_TOKEN()") },
        verificationBlockTag,
      ]),
    );
    invariant(shareTokenResult.length === 66, "CrowdVoting SHARE_TOKEN returned malformed ABI data");
    const shareTokenWord = BigInt(shareTokenResult);
    invariant(
      shareTokenWord < 1n << 160n &&
        normalizeAddress(`0x${shareTokenWord.toString(16).padStart(40, "0")}`) === normalizeAddress(plan.vault),
      "CrowdVoting SHARE_TOKEN is not the finalized vault",
    );
  }
  verifyPinnedProtocolState(manifest, plan, verificationBlock);
  const confirmedVerificationBlock = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [verificationBlockTag, false]);
  invariant(
    quantity(confirmedVerificationBlock.number, "confirmed verification block") === verificationBlock &&
      hash32(confirmedVerificationBlock.hash, "confirmed verification block hash") ===
        hash32(latest.hash, "verification block hash"),
    "verification block changed during finalization; retry after the chain stabilizes",
  );

  const vaultArtifactPath = artifactOutputPath(plan.vaultArtifact);
  const registryArtifactPath = artifactOutputPath(plan.registryArtifact);
  const [
    vaultBuildArtifact,
    registryBuildArtifact,
    vaultBuildArtifactSha256,
    registryBuildArtifactSha256,
    activationAttestorBuildArtifactSha256,
  ] = await Promise.all([
    loadJson<FoundryArtifact>(vaultArtifactPath),
    loadJson<FoundryArtifact>(registryArtifactPath),
    sha256File(vaultArtifactPath),
    sha256File(registryArtifactPath),
    sha256File(resolve(contractsDir, "out/HyperCoreActivationAttestor.sol/HyperCoreActivationAttestor.json")),
  ]);
  invariant(
    hash32(preflight.deploymentIntent.registry.buildArtifactSha256, "preflight registry build artifact SHA-256") ===
      hash32(registryBuildArtifactSha256, "registry build artifact SHA-256"),
    "preflight registry build artifact changed before finalization",
  );
  invariant(
    hash32(preflight.deploymentIntent.vault.buildArtifactSha256, "preflight vault build artifact SHA-256") ===
      hash32(vaultBuildArtifactSha256, "vault build artifact SHA-256"),
    "preflight vault build artifact changed before finalization",
  );
  verifyBuildSettings(registryBuildArtifact, plan.registryArtifact, "registry");
  verifyBuildSettings(vaultBuildArtifact, plan.vaultArtifact, "vault");
  invariant(
    registryBuildArtifact.metadata.compiler.version === vaultBuildArtifact.metadata.compiler.version,
    "registry and vault artifacts used different compiler builds",
  );
  verifyInitCode(
    registryBuildArtifact,
    plan.registryConstructorArguments,
    plan.registryInitCodeHash,
    "registry",
  );
  verifyInitCode(vaultBuildArtifact, plan.vaultConstructorArguments, plan.vaultInitCodeHash, "vault");

  if (manifest.network.environment === "mainnet") {
    const contractRecipients = [plan.admin, plan.manager, plan.pauser, plan.feeRecipient];
    const recipientCode = await Promise.all(
      contractRecipients.map((recipient) => rpc<string>(rpcUrl, "eth_getCode", [recipient, verificationBlockTag])),
    );
    invariant(recipientCode.every((code) => normalizeHex(code) !== "0x"), "a mainnet control recipient is no longer a contract");
  }
  const forgeVersion = command(["forge", "--version"], contractsDir).split("\n")[0];
  const canonicalSnapshotPath = resolve(repositoryRoot, manifest.canonicalAssets.snapshotPath);

  const roles = [
    { name: "DEFAULT_ADMIN_ROLE", id: `0x${"0".repeat(64)}`, holder: plan.admin },
    { name: "MANAGER_ROLE", id: keccakHex(utf8Hex("MANAGER_ROLE")), holder: plan.manager },
    { name: "KEEPER_ROLE", id: keccakHex(utf8Hex("KEEPER_ROLE")), holder: plan.keeper },
    { name: "PAUSER_ROLE", id: keccakHex(utf8Hex("PAUSER_ROLE")), holder: plan.pauser },
    {
      name: "FEE_RECIPIENT_ROLE",
      id: keccakHex(utf8Hex("FEE_RECIPIENT_ROLE")),
      holder: plan.feeRecipient,
    },
  ].map((role) => ({
    ...role,
    contract: normalizeAddress(plan.vault),
    assignment: "constructor",
    assignmentTransactionHash: vaultTxHash,
  }));

  const transactions = verifiedRpcTransactions.map(({ rpcTransaction, rpcReceipt }) => {
    invariant(rpcTransaction.to, `RPC transaction ${rpcTransaction.hash} omitted its checked destination`);
    return {
      hash: hash32(rpcTransaction.hash, "RPC transaction hash"),
      type: rpcTransaction.type ?? null,
      from: normalizeAddress(rpcTransaction.from),
      to: normalizeAddress(rpcTransaction.to),
      nonce: quantity(rpcTransaction.nonce, "RPC transaction nonce").toString(),
      value: quantity(rpcTransaction.value, "RPC transaction value").toString(),
      input: normalizeHex(rpcTransaction.input),
      blockNumber: quantity(rpcReceipt.blockNumber, "RPC receipt block").toString(),
      blockHash: hash32(rpcReceipt.blockHash, "RPC receipt block hash"),
      status: 1,
      gasUsed: quantity(rpcReceipt.gasUsed, "RPC receipt gas used").toString(),
    };
  });

  const artifact = {
    schemaVersion: 1,
    release: `${manifest.network.slug}:${normalizeAddress(plan.vault)}`,
    network: manifest.network.slug,
    chainId: manifest.network.chainId,
    source: {
      commit,
      gitDirty,
      preflightAttestationSha256: await sha256File(preflightPath),
      deploymentPlanSha256: await sha256File(planPath),
      activationRequestEvidenceSha256: activationRequestSha256,
      activationEvidenceSha256: activationSha256,
      smokeEvidenceSha256: smokePath ? await sha256File(smokePath) : null,
      networkManifestSha256,
      canonicalAssetSnapshotSha256: await sha256File(canonicalSnapshotPath),
      foundryConfigSha256: await sha256File(resolve(contractsDir, "foundry.toml")),
      vaultBuildArtifactSha256,
      registryBuildArtifactSha256,
      activationAttestorBuildArtifactSha256,
      activationFoundryBroadcastSha256s: [activationRequestBroadcastSha256, activationBroadcastSha256],
      foundryBroadcastSha256s,
    },
    toolchain: {
      forge: forgeVersion,
      bun: Bun.version,
      solc: vaultBuildArtifact.metadata.compiler.version,
      compiler: manifest.compiler,
    },
    deterministicDeployment: {
      factory: normalizeAddress(plan.create2Factory),
      factoryRuntimeCodeHash: keccakHex(factoryCode),
      registrySalt: plan.registrySalt,
      registryInitCodeHash: plan.registryInitCodeHash,
      vaultSalt: plan.vaultSalt,
      vaultInitCodeHash: plan.vaultInitCodeHash,
      dualBlockDeployment: {
        policy: dualBlockPolicy,
        preflight: dualBlockEvidence,
        deployerUsingBigBlocksAfterDeployment: usingBigBlocks,
      },
    },
    constructorArguments: {
      registry: {
        named: { admin: normalizeAddress(plan.admin) },
        abiEncoded: plan.registryConstructorArguments,
      },
      vault: {
        named: {
          asset: normalizeAddress(plan.asset),
          assetRegistry: normalizeAddress(plan.registry),
          roles: {
            admin: normalizeAddress(plan.admin),
            manager: normalizeAddress(plan.manager),
            keeper: normalizeAddress(plan.keeper),
            pauser: normalizeAddress(plan.pauser),
            feeRecipient: normalizeAddress(plan.feeRecipient),
          },
          governanceDelaySeconds: plan.governanceDelaySeconds,
          rebalanceCooldownSeconds: plan.rebalanceCooldownSeconds,
          withdrawalCooldownSeconds: plan.withdrawalCooldownSeconds,
          initialMode: plan.launchMode,
          riskLimits: {
            maxDrawdownBps: plan.maxDrawdownBps,
            maxDailyLossBps: plan.maxDailyLossBps,
            minMarginBps: plan.minMarginBps,
            maxLeverageBps: plan.maxLeverageBps,
            maxGrossExposureUsd: String(plan.maxGrossExposureUsd),
            maxPriceAge: plan.maxPriceAge,
          },
          defaultMarketCapUsd: String(plan.defaultMarketCapUsd),
        },
        abiEncoded: plan.vaultConstructorArguments,
      },
    },
    addresses: {
      registry: normalizeAddress(plan.registry),
      registryRuntimeCodeHash: keccakHex(registryCode),
      vault: normalizeAddress(plan.vault),
      vaultRuntimeCodeHash: keccakHex(vaultCode),
    },
    transactions,
    roles,
    authorities: [
      {
        name: "ASSET_REGISTRY_ADMIN",
        contract: normalizeAddress(plan.registry),
        holder: normalizeAddress(plan.admin),
        assignment: "constructor",
        assignmentTransactionHash: registryTxHash,
      },
      {
        name: "FEE_RECIPIENT",
        contract: normalizeAddress(plan.vault),
        holder: normalizeAddress(plan.feeRecipient),
        assignment: "constructor-configuration",
        assignmentTransactionHash: vaultTxHash,
      },
    ],
    effectiveConfiguration: {
      launchMode: plan.launchMode,
      governanceDelaySeconds: plan.governanceDelaySeconds,
      rebalanceCooldownSeconds: plan.rebalanceCooldownSeconds,
      withdrawalCooldownSeconds: plan.withdrawalCooldownSeconds,
      canonicalAssetCount: plan.canonicalAssetCount,
      canonicalAssetConfigHash: plan.canonicalAssetConfigHash,
      canonicalManifestRoot: manifest.canonicalAssets.manifestRoot,
      sourceMetadataSha256: plan.sourceMetadataSha256,
      safetyDefaults: manifest.safetyDefaults,
    },
    activationRequest,
    activation,
    smoke: smoke ?? null,
    verification: {
      blockNumber: Number(quantity(latest.number, "verification block")),
      blockHash: latest.hash,
      blockTimestamp: Number(quantity(latest.timestamp, "verification timestamp")),
    },
    mainnetHandoff: {
      required: manifest.network.environment === "mainnet",
      finalRolesAssignedAtConstruction: true,
      deployerRetainsRole: false,
      vaultRemainsRestricted: plan.launchMode !== 0,
      unpauseIncluded: false,
      status: manifest.network.environment === "mainnet" ? "awaiting-multisig-verification" : "not-applicable",
    },
  };
  rejectSecretLikeKeys(artifact);

  const outputPath = resolve(
    args.out ?? resolve(contractsDir, `deployments/${manifest.network.slug}/${normalizeAddress(plan.vault)}.json`),
  );
  const networkDirectory = resolve(contractsDir, `deployments/${manifest.network.slug}`);
  invariant(outputPath.startsWith(`${networkDirectory}/`), "deployment artifact must remain in its checked network directory");
  await mkdir(dirname(outputPath), { recursive: true });
  try {
    await writeFile(outputPath, `${JSON.stringify(artifact, null, 2)}\n`, { flag: "wx", mode: 0o644 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new DeploymentError(`refusing to overwrite deployment artifact ${outputPath}`);
    }
    throw error;
  }
  process.stdout.write(`deployment artifact finalized: ${outputPath}\n`);
}

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown finalization failure";
    process.stderr.write(`artifact finalization failed: ${message}\n`);
    process.exit(1);
  }
}
