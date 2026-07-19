#!/usr/bin/env bun

import { createHash } from "node:crypto";
import { mkdir, open, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import {
  BYTES32_PATTERN,
  DeploymentError,
  addressWord,
  infoApi,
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
} from "./lib/deployment-utils";

interface ActivationNetworkManifest {
  network: { slug: string; chainId: number; rpcUrl: string; infoApiUrl: string };
  compiler: {
    language: string;
    version: string;
    evmVersion: string;
    viaIR: boolean;
    optimizer: { enabled: boolean; runs: number };
    metadata: { bytecodeHash: string };
  };
  hyperCore: {
    precompiles: {
      l1BlockNumber: { address: string };
      coreUserExists: { address: string };
    };
  };
}

interface UserRoleResponse {
  role: string;
}

interface Arguments {
  network: string;
  vault: string;
  expect: "active" | "inactive";
  broadcast: string;
  before?: string;
  out?: string;
}

interface FoundryArtifact {
  bytecode: { object: string };
  deployedBytecode: { object: string };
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
  transaction: {
    from: string;
    to?: string | null;
    nonce: string | number;
    value: string | number;
    input?: string;
    data?: string;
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
  number: string | null;
  hash: string | null;
  timestamp: string;
}

interface RpcTransaction {
  hash: string;
  from: string;
  to: string | null;
  input: string;
  nonce: string;
  value: string;
  chainId?: string;
  blockNumber: string | null;
  blockHash: string | null;
  transactionIndex: string | null;
}

interface RpcLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  blockHash: string;
  transactionHash: string;
  transactionIndex: string;
  logIndex: string;
  removed?: boolean;
}

interface RpcReceipt {
  transactionHash: string;
  from: string;
  to: string | null;
  contractAddress: string | null;
  blockNumber: string;
  blockHash: string;
  transactionIndex: string;
  gasUsed: string;
  status: string;
  logs: RpcLog[];
}

interface VerifiedTransaction {
  hash: string;
  from: string;
  to: string | null;
  input: string;
  nonce: bigint;
  value: bigint;
  blockNumber: bigint;
  blockHash: string;
  transactionIndex: bigint;
  gasUsed: bigint;
  contractAddress: string | null;
  logs: RpcLog[];
}

interface AttestorDeploymentEvidence {
  transactionHash: string;
  deployer: string;
  nonce: string;
  value: string;
  blockNumber: string;
  blockHash: string;
  transactionIndex: string;
  status: 1;
  gasUsed: string;
  contractAddress: string;
  initCodeHash: string;
  runtimeCodeHash: string;
}

interface ObservationTransactionEvidence {
  transactionHash: string;
  from: string;
  to: string;
  nonce: string;
  value: string;
  input: string;
  blockNumber: string;
  blockHash: string;
  transactionIndex: string;
  status: 1;
  gasUsed: string;
  eventLogIndex: string;
}

export interface ActivationEvidence {
  schemaVersion: 3;
  network: string;
  chainId: number;
  vault: string;
  attestor: string;
  observer: string;
  active: boolean;
  hyperCoreRole: string;
  sourceBroadcastSha256: string;
  attestorDeployment: AttestorDeploymentEvidence | null;
  observationTransaction: ObservationTransactionEvidence;
  observedEvmBlockNumber: number;
  observedEvmBlockHash: string;
  observedEvmBlockTimestamp: number;
  observedL1Block: number;
  preActivationObservedEvmBlock: number | null;
  preActivationObservedL1Block: number | null;
  preActivationEvidenceSha256: string | null;
  checkedAt: string;
  networkManifestSha256: string;
}

const contractsDir = resolve(import.meta.dir, "..");
const stagingDirectory = resolve(contractsDir, "deployments/staging");
const observationScript = "ObserveHyperCoreActivation.s.sol";
const attestorSource = "src/deployment/HyperCoreActivationAttestor.sol";
const attestorName = "HyperCoreActivationAttestor";
const attestorArtifactPath = resolve(contractsDir, "out/HyperCoreActivationAttestor.sol/HyperCoreActivationAttestor.json");
const OBSERVE_SELECTOR = "0xe8f1d23f";
const OBSERVATION_EVENT_TOPIC = "0x8c63bb7644628740b19203db37ca01faaf6eac58ff1cead55a46a44c8147cafd";
const L1_BLOCK_NUMBER_PRECOMPILE = "0x0000000000000000000000000000000000000809";
const CORE_USER_EXISTS_PRECOMPILE = "0x0000000000000000000000000000000000000810";

const EVIDENCE_KEYS = [
  "active",
  "attestor",
  "attestorDeployment",
  "chainId",
  "checkedAt",
  "hyperCoreRole",
  "network",
  "networkManifestSha256",
  "observationTransaction",
  "observedEvmBlockHash",
  "observedEvmBlockNumber",
  "observedEvmBlockTimestamp",
  "observedL1Block",
  "observer",
  "preActivationEvidenceSha256",
  "preActivationObservedEvmBlock",
  "preActivationObservedL1Block",
  "schemaVersion",
  "sourceBroadcastSha256",
  "vault",
] as const;

const DEPLOYMENT_KEYS = [
  "blockHash",
  "blockNumber",
  "contractAddress",
  "deployer",
  "gasUsed",
  "initCodeHash",
  "nonce",
  "runtimeCodeHash",
  "status",
  "transactionHash",
  "transactionIndex",
  "value",
] as const;

const OBSERVATION_KEYS = [
  "blockHash",
  "blockNumber",
  "eventLogIndex",
  "from",
  "gasUsed",
  "input",
  "nonce",
  "status",
  "to",
  "transactionHash",
  "transactionIndex",
  "value",
] as const;

function parseArguments(argv: string[]): Arguments {
  const result: Partial<Arguments> = { expect: "active" };
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    if (arg === "--network") result.network = argv[++i];
    else if (arg === "--vault") result.vault = argv[++i];
    else if (arg === "--expect") {
      const expected = argv[++i];
      invariant(expected === "active" || expected === "inactive", "--expect must be active or inactive");
      result.expect = expected;
    } else if (arg === "--broadcast") result.broadcast = argv[++i];
    else if (arg === "--before") result.before = argv[++i];
    else if (arg === "--out") result.out = argv[++i];
    else throw new DeploymentError(`unknown argument ${arg}`);
  }
  invariant(result.network, "--network is required");
  invariant(result.vault, "--vault is required");
  invariant(result.broadcast, "--broadcast immutable Foundry run is required");
  if (result.expect === "active") invariant(result.before, "--before inactive evidence is required for active verification");
  else invariant(result.before === undefined, "--before is only valid with --expect active");
  return result as Arguments;
}

function checkedManifestPath(network: string): string {
  const normalized = network.toLowerCase();
  if (normalized === "mainnet" || normalized === "999" || normalized === "hyperevm-mainnet") {
    return resolve(contractsDir, "config/networks/hyperevm-mainnet.json");
  }
  if (normalized === "testnet" || normalized === "998" || normalized === "hyperevm-testnet") {
    return resolve(contractsDir, "config/networks/hyperevm-testnet.json");
  }
  throw new DeploymentError(`unsupported network ${network}`);
}

async function checkedBroadcastPath(path: string, chainId: number): Promise<string> {
  invariant(/^run-\d+\.json$/.test(basename(path)), "run-latest.json is not immutable activation evidence");
  const broadcastDirectory = await realpath(resolve(contractsDir, `broadcast/${observationScript}/${chainId}`));
  const broadcastPath = await realpath(resolve(path));
  const relativePath = relative(broadcastDirectory, broadcastPath);
  invariant(
    relativePath !== "" && relativePath !== ".." && !relativePath.startsWith("../") && !isAbsolute(relativePath),
    `activation broadcast must remain inside broadcast/${observationScript}/${chainId}`,
  );
  invariant(/^run-\d+\.json$/.test(basename(broadcastPath)), "activation broadcast must be immutable");
  return broadcastPath;
}

async function checkedBeforePath(path: string): Promise<string> {
  const [stagingRealPath, evidenceRealPath] = await Promise.all([realpath(stagingDirectory), realpath(resolve(path))]);
  const pathWithinStaging = relative(stagingRealPath, evidenceRealPath);
  invariant(
    pathWithinStaging !== "" &&
      pathWithinStaging !== ".." &&
      !pathWithinStaging.startsWith("../") &&
      !isAbsolute(pathWithinStaging),
    "--before must be a file inside contracts/deployments/staging",
  );
  invariant(evidenceRealPath.endsWith(".json"), "--before must reference a JSON evidence file");
  return evidenceRealPath;
}

function exactKeys(value: unknown, expected: readonly string[], label: string): Record<string, unknown> {
  invariant(value !== null && typeof value === "object" && !Array.isArray(value), `${label} must be an object`);
  const object = value as Record<string, unknown>;
  invariant(
    JSON.stringify(Object.keys(object).sort()) === JSON.stringify([...expected].sort()),
    `${label} has missing or unexpected fields`,
  );
  return object;
}

function asQuantity(value: unknown, label: string): bigint {
  if (typeof value === "number") {
    invariant(Number.isSafeInteger(value) && value >= 0, `${label} is not a safe unsigned integer`);
    return BigInt(value);
  }
  invariant(typeof value === "string", `${label} is not an integer`);
  if (/^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value);
  invariant(/^(0|[1-9][0-9]*)$/.test(value), `${label} is not an unsigned integer`);
  return BigInt(value);
}

function hash32(value: unknown, label: string): string {
  invariant(typeof value === "string" && BYTES32_PATTERN.test(value), `${label} is not a 32-byte hash`);
  return value.toLowerCase();
}

function safePositiveInteger(value: unknown, label: string): number {
  invariant(typeof value === "number" && Number.isSafeInteger(value) && value > 0, `${label} is invalid`);
  return value;
}

function decimalString(value: unknown, label: string, positive = false): string {
  invariant(typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value), `${label} is invalid`);
  if (positive) invariant(BigInt(value) > 0n, `${label} must be positive`);
  return value;
}

function transactionInput(entry: FoundryTransaction): string {
  return normalizeHex(entry.transaction.input ?? entry.transaction.data ?? "0x");
}

function transactionHash(entry: FoundryTransaction): string {
  invariant(entry.hash, "Foundry activation transaction omitted its hash");
  return hash32(entry.hash, "Foundry activation transaction hash");
}

function expectedObservationInput(vault: string): string {
  return `${OBSERVE_SELECTOR}${addressWord(vault)}`;
}

function assertManifestAndCompiler(manifest: ActivationNetworkManifest): void {
  invariant(
    normalizeAddress(manifest.hyperCore.precompiles.l1BlockNumber.address) === L1_BLOCK_NUMBER_PRECOMPILE &&
      normalizeAddress(manifest.hyperCore.precompiles.coreUserExists.address) === CORE_USER_EXISTS_PRECOMPILE,
    "network manifest activation precompiles do not match the reviewed attestor",
  );
  invariant(
    manifest.compiler.language === "Solidity" &&
      manifest.compiler.version === "0.8.26" &&
      manifest.compiler.evmVersion === "cancun" &&
      manifest.compiler.viaIR === true &&
      manifest.compiler.optimizer.enabled === true &&
      manifest.compiler.optimizer.runs === 200 &&
      manifest.compiler.metadata.bytecodeHash === "none",
    "network manifest compiler settings do not match the reviewed attestor build",
  );
}

function forceReviewedBuild(): void {
  const build = Bun.spawnSync(["forge", "build", "--force"], {
    cwd: contractsDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  invariant(build.exitCode === 0, "forge build --force failed while rebuilding the activation attestor");
}

async function loadReviewedArtifact(): Promise<{ creationCode: string; runtimeCode: string }> {
  const artifact = await loadJson<FoundryArtifact>(attestorArtifactPath);
  const creationCode = normalizeHex(artifact.bytecode.object);
  const runtimeCode = normalizeHex(artifact.deployedBytecode.object);
  invariant(creationCode.length > 2 && runtimeCode.length > 2, "activation attestor artifact has empty bytecode");
  const compilationTarget = artifact.metadata.settings.compilationTarget;
  invariant(
    Object.keys(compilationTarget).length === 1 && compilationTarget[attestorSource] === attestorName,
    "activation attestor artifact compilation target mismatch",
  );
  invariant(
    artifact.metadata.language === "Solidity" &&
      artifact.metadata.compiler.version.startsWith("0.8.26+") &&
      artifact.metadata.settings.evmVersion === "cancun" &&
      artifact.metadata.settings.viaIR === true &&
      artifact.metadata.settings.optimizer.enabled === true &&
      artifact.metadata.settings.optimizer.runs === 200 &&
      artifact.metadata.settings.metadata.bytecodeHash === "none" &&
      artifact.metadata.settings.metadata.appendCBOR === false,
    "activation attestor artifact compiler settings mismatch",
  );
  return { creationCode, runtimeCode };
}

function validateFoundryBroadcast(broadcast: FoundryBroadcast, expectedTransactionCount: number): void {
  invariant(Array.isArray(broadcast.transactions) && Array.isArray(broadcast.receipts), "malformed activation broadcast");
  invariant((broadcast.pending ?? []).length === 0, "activation broadcast contains pending transactions");
  invariant(
    broadcast.transactions.length === expectedTransactionCount && broadcast.receipts.length === expectedTransactionCount,
    `activation broadcast must contain exactly ${expectedTransactionCount} mined transaction(s)`,
  );
  const transactionHashes = broadcast.transactions.map(transactionHash);
  invariant(new Set(transactionHashes).size === transactionHashes.length, "activation broadcast contains duplicate transactions");
  const receiptHashes = broadcast.receipts.map((receipt) => hash32(receipt.transactionHash, "Foundry receipt hash"));
  invariant(new Set(receiptHashes).size === receiptHashes.length, "activation broadcast contains duplicate receipts");
  invariant(
    transactionHashes.every((hash) => receiptHashes.includes(hash)),
    "activation broadcast transaction is missing its receipt",
  );
}

async function verifyFoundryTransaction(
  rpcUrl: string,
  chainId: number,
  entry: FoundryTransaction,
  foundryReceipt: FoundryReceipt,
): Promise<VerifiedTransaction> {
  const hash = transactionHash(entry);
  invariant(hash32(foundryReceipt.transactionHash, "Foundry activation receipt hash") === hash, "receipt order mismatch");
  const [transaction, receipt] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "eth_getTransactionByHash", [hash]),
    rpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [hash]),
  ]);
  invariant(transaction && receipt, `RPC omitted activation transaction or receipt ${hash}`);
  invariant(
    hash32(transaction.hash, "RPC activation transaction hash") === hash &&
      hash32(receipt.transactionHash, "RPC activation receipt hash") === hash,
    "activation transaction hash mismatch",
  );
  const from = normalizeAddress(entry.transaction.from, "Foundry activation sender");
  invariant(
    normalizeAddress(transaction.from, "RPC activation sender") === from &&
      normalizeAddress(receipt.from, "RPC activation receipt sender") === from &&
      normalizeAddress(foundryReceipt.from, "Foundry activation receipt sender") === from,
    "activation sender mismatch",
  );
  const foundryTo = entry.transaction.to ? normalizeAddress(entry.transaction.to, "Foundry activation destination") : null;
  const rpcTo = transaction.to ? normalizeAddress(transaction.to, "RPC activation destination") : null;
  const receiptTo = receipt.to ? normalizeAddress(receipt.to, "RPC activation receipt destination") : null;
  const foundryReceiptTo = foundryReceipt.to
    ? normalizeAddress(foundryReceipt.to, "Foundry activation receipt destination")
    : null;
  invariant(foundryTo === rpcTo && foundryTo === receiptTo && foundryTo === foundryReceiptTo, "activation destination mismatch");
  const input = transactionInput(entry);
  invariant(normalizeHex(transaction.input) === input, "activation calldata mismatch");
  const nonce = asQuantity(entry.transaction.nonce, "Foundry activation nonce");
  const value = asQuantity(entry.transaction.value, "Foundry activation value");
  invariant(
    quantity(transaction.nonce, "RPC activation nonce") === nonce &&
      quantity(transaction.value, "RPC activation value") === value &&
      value === 0n,
    "activation nonce or value mismatch",
  );
  if (entry.transaction.chainId !== undefined) {
    invariant(asQuantity(entry.transaction.chainId, "Foundry activation chain ID") === BigInt(chainId), "wrong Foundry chain ID");
  }
  if (transaction.chainId !== undefined) {
    invariant(quantity(transaction.chainId, "RPC activation chain ID") === BigInt(chainId), "wrong RPC transaction chain ID");
  }
  invariant(
    transaction.blockNumber !== null && transaction.blockHash !== null && transaction.transactionIndex !== null,
    "activation transaction is not mined",
  );
  const blockNumber = quantity(transaction.blockNumber, "RPC activation block number");
  const blockHash = hash32(transaction.blockHash, "RPC activation block hash");
  const transactionIndex = quantity(transaction.transactionIndex, "RPC activation transaction index");
  invariant(
    quantity(receipt.blockNumber, "RPC activation receipt block") === blockNumber &&
      asQuantity(foundryReceipt.blockNumber, "Foundry activation receipt block") === blockNumber &&
      hash32(receipt.blockHash, "RPC activation receipt block hash") === blockHash &&
      hash32(foundryReceipt.blockHash, "Foundry activation receipt block hash") === blockHash &&
      quantity(receipt.transactionIndex, "RPC activation receipt transaction index") === transactionIndex,
    "activation block provenance mismatch",
  );
  const gasUsed = quantity(receipt.gasUsed, "RPC activation gas used");
  invariant(
    quantity(receipt.status, "RPC activation status") === 1n &&
      asQuantity(foundryReceipt.status, "Foundry activation status") === 1n &&
      asQuantity(foundryReceipt.gasUsed, "Foundry activation gas used") === gasUsed,
    "activation transaction failed or gas evidence changed",
  );
  const contractAddress = receipt.contractAddress
    ? normalizeAddress(receipt.contractAddress, "RPC activation contract address")
    : null;
  const foundryContractAddress = foundryReceipt.contractAddress
    ? normalizeAddress(foundryReceipt.contractAddress, "Foundry activation contract address")
    : null;
  invariant(contractAddress === foundryContractAddress, "activation contract address mismatch");
  return {
    hash,
    from,
    to: foundryTo,
    input,
    nonce,
    value,
    blockNumber,
    blockHash,
    transactionIndex,
    gasUsed,
    contractAddress,
    logs: receipt.logs,
  };
}

function decodeTopicAddress(topic: string, label: string): string {
  const normalized = hash32(topic, label);
  invariant(normalized.slice(2, 26) === "0".repeat(24), `${label} has noncanonical address padding`);
  return normalizeAddress(`0x${normalized.slice(26)}`, label);
}

function decodeObservationLog(
  logs: RpcLog[],
  transaction: VerifiedTransaction,
  attestor: string,
  vault: string,
  expectedActive: boolean,
): { l1Block: number; logIndex: bigint } {
  invariant(logs.length === 1, "activation observation receipt must contain exactly one log");
  const log = logs[0]!;
  invariant(log.removed !== true, "activation observation log was removed");
  invariant(normalizeAddress(log.address, "activation log emitter") === attestor, "activation log emitter mismatch");
  invariant(log.topics.length === 3, "activation observation log topic count mismatch");
  invariant(hash32(log.topics[0], "activation event topic") === OBSERVATION_EVENT_TOPIC, "activation event signature mismatch");
  invariant(decodeTopicAddress(log.topics[1]!, "activation target topic") === vault, "activation event target mismatch");
  invariant(
    decodeTopicAddress(log.topics[2]!, "activation observer topic") === transaction.from,
    "activation event observer mismatch",
  );
  const data = normalizeHex(log.data);
  invariant(data.length === 130, "activation event data is malformed");
  const activeWord = BigInt(`0x${data.slice(2, 66)}`);
  const l1Word = BigInt(`0x${data.slice(66, 130)}`);
  invariant(activeWord <= 1n && (activeWord === 1n) === expectedActive, "activation event state mismatch");
  invariant(l1Word > 0n && l1Word <= (1n << 64n) - 1n, "activation event L1 block is invalid");
  invariant(
    hash32(log.transactionHash, "activation log transaction hash") === transaction.hash &&
      hash32(log.blockHash, "activation log block hash") === transaction.blockHash &&
      quantity(log.blockNumber, "activation log block number") === transaction.blockNumber &&
      quantity(log.transactionIndex, "activation log transaction index") === transaction.transactionIndex,
    "activation log transaction provenance mismatch",
  );
  const l1Block = Number(l1Word);
  invariant(Number.isSafeInteger(l1Block), "activation L1 block is too large to archive safely");
  return { l1Block, logIndex: quantity(log.logIndex, "activation event log index") };
}

async function verifyCanonicalBlock(
  rpcUrl: string,
  blockNumber: bigint,
  expectedHash: string,
): Promise<{ number: number; hash: string; timestamp: number }> {
  invariant(blockNumber > 0n && blockNumber <= BigInt(Number.MAX_SAFE_INTEGER), "activation EVM block is too large");
  const blockTag = `0x${blockNumber.toString(16)}`;
  const block = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [blockTag, false]);
  invariant(block.number !== null && block.hash !== null, "RPC omitted the canonical activation block");
  const number = Number(quantity(block.number, "activation EVM block number"));
  const hash = hash32(block.hash, "activation EVM block hash");
  const timestamp = Number(quantity(block.timestamp, "activation EVM block timestamp"));
  invariant(
    number === Number(blockNumber) && hash === expectedHash && Number.isSafeInteger(timestamp) && timestamp > 0,
    "activation observation does not match the canonical EVM block",
  );
  return { number, hash, timestamp };
}

function positionAfter(later: { blockNumber: bigint; transactionIndex: bigint }, earlier: { blockNumber: bigint; transactionIndex: bigint }): boolean {
  return later.blockNumber > earlier.blockNumber ||
    (later.blockNumber === earlier.blockNumber && later.transactionIndex > earlier.transactionIndex);
}

function deploymentEvidence(transaction: VerifiedTransaction, creationCode: string, runtimeCode: string): AttestorDeploymentEvidence {
  invariant(transaction.to === null && transaction.contractAddress, "attestor deployment transaction did not create a contract");
  return {
    transactionHash: transaction.hash,
    deployer: transaction.from,
    nonce: transaction.nonce.toString(),
    value: transaction.value.toString(),
    blockNumber: transaction.blockNumber.toString(),
    blockHash: transaction.blockHash,
    transactionIndex: transaction.transactionIndex.toString(),
    status: 1,
    gasUsed: transaction.gasUsed.toString(),
    contractAddress: transaction.contractAddress,
    initCodeHash: keccakHex(creationCode),
    runtimeCodeHash: keccakHex(runtimeCode),
  };
}

function observationEvidence(transaction: VerifiedTransaction, eventLogIndex: bigint): ObservationTransactionEvidence {
  invariant(transaction.to, "activation observation transaction omitted its destination");
  return {
    transactionHash: transaction.hash,
    from: transaction.from,
    to: transaction.to,
    nonce: transaction.nonce.toString(),
    value: transaction.value.toString(),
    input: transaction.input,
    blockNumber: transaction.blockNumber.toString(),
    blockHash: transaction.blockHash,
    transactionIndex: transaction.transactionIndex.toString(),
    status: 1,
    gasUsed: transaction.gasUsed.toString(),
    eventLogIndex: eventLogIndex.toString(),
  };
}

function validateDeploymentEvidence(value: unknown, expectedInitCodeHash: string, expectedRuntimeCodeHash: string): AttestorDeploymentEvidence {
  const deployment = exactKeys(value, DEPLOYMENT_KEYS, "attestor deployment evidence");
  hash32(deployment.transactionHash, "attestor deployment transaction hash");
  normalizeAddress(deployment.deployer as string, "attestor deployer");
  decimalString(deployment.nonce, "attestor deployment nonce");
  invariant(decimalString(deployment.value, "attestor deployment value") === "0", "attestor deployment sent value");
  decimalString(deployment.blockNumber, "attestor deployment block", true);
  hash32(deployment.blockHash, "attestor deployment block hash");
  decimalString(deployment.transactionIndex, "attestor deployment transaction index");
  invariant(deployment.status === 1, "attestor deployment did not succeed");
  decimalString(deployment.gasUsed, "attestor deployment gas used", true);
  normalizeAddress(deployment.contractAddress as string, "deployed attestor");
  invariant(hash32(deployment.initCodeHash, "attestor init-code hash") === expectedInitCodeHash, "attestor init-code hash mismatch");
  invariant(hash32(deployment.runtimeCodeHash, "attestor runtime-code hash") === expectedRuntimeCodeHash, "attestor runtime-code hash mismatch");
  return deployment as unknown as AttestorDeploymentEvidence;
}

function validateObservationEvidence(value: unknown, attestor: string, vault: string): ObservationTransactionEvidence {
  const observation = exactKeys(value, OBSERVATION_KEYS, "activation observation transaction evidence");
  hash32(observation.transactionHash, "activation observation transaction hash");
  normalizeAddress(observation.from as string, "activation observer");
  invariant(normalizeAddress(observation.to as string, "activation attestor") === attestor, "activation attestor mismatch");
  decimalString(observation.nonce, "activation observation nonce");
  invariant(decimalString(observation.value, "activation observation value") === "0", "activation observation sent value");
  invariant(
    normalizeHex(observation.input as string) === expectedObservationInput(vault),
    "activation observation calldata mismatch",
  );
  decimalString(observation.blockNumber, "activation observation block", true);
  hash32(observation.blockHash, "activation observation block hash");
  decimalString(observation.transactionIndex, "activation observation transaction index");
  invariant(observation.status === 1, "activation observation transaction did not succeed");
  decimalString(observation.gasUsed, "activation observation gas used", true);
  decimalString(observation.eventLogIndex, "activation observation log index");
  return observation as unknown as ObservationTransactionEvidence;
}

function validateInactiveEvidence(
  value: unknown,
  manifest: ActivationNetworkManifest,
  manifestSha256: string,
  vault: string,
  creationCode: string,
  runtimeCode: string,
): ActivationEvidence {
  const evidence = exactKeys(value, EVIDENCE_KEYS, "inactive evidence");
  invariant(evidence.schemaVersion === 3, "inactive evidence schema version mismatch");
  invariant(evidence.network === manifest.network.slug && evidence.chainId === manifest.network.chainId, "inactive evidence network mismatch");
  invariant(normalizeAddress(evidence.vault as string, "inactive evidence vault") === vault, "inactive evidence vault mismatch");
  const attestor = normalizeAddress(evidence.attestor as string, "inactive evidence attestor");
  invariant(evidence.active === false && evidence.hyperCoreRole === "missing", "inactive evidence did not record a missing account");
  hash32(evidence.sourceBroadcastSha256, "inactive source broadcast SHA-256");
  const expectedInitCodeHash = keccakHex(creationCode);
  const expectedRuntimeCodeHash = keccakHex(runtimeCode);
  const deployment = validateDeploymentEvidence(evidence.attestorDeployment, expectedInitCodeHash, expectedRuntimeCodeHash);
  invariant(normalizeAddress(deployment.contractAddress) === attestor, "inactive evidence deployment address mismatch");
  const observation = validateObservationEvidence(evidence.observationTransaction, attestor, vault);
  invariant(normalizeAddress(evidence.observer as string, "inactive observer") === normalizeAddress(observation.from), "inactive observer mismatch");
  safePositiveInteger(evidence.observedEvmBlockNumber, "inactive evidence EVM block number");
  hash32(evidence.observedEvmBlockHash, "inactive evidence EVM block hash");
  safePositiveInteger(evidence.observedEvmBlockTimestamp, "inactive evidence EVM block timestamp");
  safePositiveInteger(evidence.observedL1Block, "inactive evidence L1 block number");
  invariant(
    evidence.observedEvmBlockNumber === Number(observation.blockNumber) &&
      evidence.observedEvmBlockHash === observation.blockHash,
    "inactive evidence observation block mismatch",
  );
  invariant(
    evidence.preActivationObservedEvmBlock === null &&
      evidence.preActivationObservedL1Block === null &&
      evidence.preActivationEvidenceSha256 === null,
    "inactive evidence must not reference earlier evidence",
  );
  invariant(hash32(evidence.networkManifestSha256, "inactive manifest SHA-256") === manifestSha256, "inactive evidence network manifest mismatch");
  const checkedAt = Date.parse(evidence.checkedAt as string);
  invariant(
    Number.isFinite(checkedAt) &&
      new Date(checkedAt).toISOString() === evidence.checkedAt &&
      Math.floor(checkedAt / 1000) >= Number(evidence.observedEvmBlockTimestamp) &&
      Math.floor(checkedAt / 1000) - Number(evidence.observedEvmBlockTimestamp) <= 3600,
    "inactive evidence checkedAt is not contemporaneous with its observation block",
  );
  return evidence as unknown as ActivationEvidence;
}

async function verifyArchivedDeployment(
  rpcUrl: string,
  chainId: number,
  evidence: AttestorDeploymentEvidence,
  creationCode: string,
  runtimeCode: string,
): Promise<VerifiedTransaction> {
  const [transaction, receipt] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "eth_getTransactionByHash", [evidence.transactionHash]),
    rpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [evidence.transactionHash]),
  ]);
  invariant(transaction && receipt, "RPC omitted archived attestor deployment");
  invariant(transaction.to === null && receipt.to === null, "archived attestor deployment has a destination");
  invariant(
    hash32(transaction.hash, "archived deployment RPC transaction hash") === evidence.transactionHash &&
      hash32(receipt.transactionHash, "archived deployment RPC receipt hash") === evidence.transactionHash,
    "archived attestor deployment hash mismatch",
  );
  invariant(
    normalizeAddress(transaction.from) === evidence.deployer && normalizeAddress(receipt.from) === evidence.deployer,
    "archived attestor deployer mismatch",
  );
  invariant(normalizeHex(transaction.input) === creationCode, "archived attestor creation bytecode mismatch");
  invariant(
    quantity(transaction.nonce, "archived deployment nonce").toString() === evidence.nonce &&
      quantity(transaction.value, "archived deployment value") === 0n,
    "archived attestor deployment nonce or value mismatch",
  );
  if (transaction.chainId !== undefined) {
    invariant(quantity(transaction.chainId, "archived deployment chain ID") === BigInt(chainId), "archived deployment wrong chain");
  }
  invariant(transaction.blockNumber && transaction.blockHash && transaction.transactionIndex, "archived deployment is not mined");
  invariant(
    quantity(transaction.blockNumber, "archived deployment block").toString() === evidence.blockNumber &&
      quantity(receipt.blockNumber, "archived deployment receipt block").toString() === evidence.blockNumber &&
      hash32(transaction.blockHash, "archived deployment block hash") === evidence.blockHash &&
      hash32(receipt.blockHash, "archived deployment receipt block hash") === evidence.blockHash &&
      quantity(transaction.transactionIndex, "archived deployment index").toString() === evidence.transactionIndex &&
      quantity(receipt.transactionIndex, "archived deployment receipt index").toString() === evidence.transactionIndex,
    "archived attestor deployment block provenance mismatch",
  );
  invariant(
    quantity(receipt.status, "archived deployment status") === 1n &&
      quantity(receipt.gasUsed, "archived deployment gas").toString() === evidence.gasUsed,
    "archived attestor deployment receipt mismatch",
  );
  invariant(
    receipt.contractAddress !== null && normalizeAddress(receipt.contractAddress) === evidence.contractAddress,
    "archived attestor contract address mismatch",
  );
  await verifyCanonicalBlock(rpcUrl, BigInt(evidence.blockNumber), evidence.blockHash);
  const runtimeAtLatest = normalizeHex(await rpc<string>(rpcUrl, "eth_getCode", [evidence.contractAddress, "latest"]));
  invariant(runtimeAtLatest === runtimeCode, "deployed activation attestor runtime bytecode mismatch");
  return {
    hash: evidence.transactionHash,
    from: evidence.deployer,
    to: null,
    input: creationCode,
    nonce: BigInt(evidence.nonce),
    value: 0n,
    blockNumber: BigInt(evidence.blockNumber),
    blockHash: evidence.blockHash,
    transactionIndex: BigInt(evidence.transactionIndex),
    gasUsed: BigInt(evidence.gasUsed),
    contractAddress: evidence.contractAddress,
    logs: receipt.logs,
  };
}

async function verifyArchivedObservation(
  rpcUrl: string,
  chainId: number,
  evidence: ActivationEvidence,
  runtimeCode: string,
): Promise<VerifiedTransaction> {
  const archived = evidence.observationTransaction;
  const [transaction, receipt] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "eth_getTransactionByHash", [archived.transactionHash]),
    rpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [archived.transactionHash]),
  ]);
  invariant(transaction && receipt, "RPC omitted archived activation observation");
  invariant(
    hash32(transaction.hash, "archived observation RPC transaction hash") === archived.transactionHash &&
      hash32(receipt.transactionHash, "archived observation RPC receipt hash") === archived.transactionHash,
    "archived observation transaction hash mismatch",
  );
  invariant(
    normalizeAddress(transaction.from) === archived.from && normalizeAddress(receipt.from) === archived.from,
    "archived observation sender mismatch",
  );
  invariant(
    transaction.to !== null &&
      receipt.to !== null &&
      normalizeAddress(transaction.to) === evidence.attestor &&
      normalizeAddress(receipt.to) === evidence.attestor,
    "archived observation destination mismatch",
  );
  invariant(normalizeHex(transaction.input) === archived.input, "archived observation calldata mismatch");
  invariant(
    quantity(transaction.nonce, "archived observation nonce").toString() === archived.nonce &&
      quantity(transaction.value, "archived observation value") === 0n,
    "archived observation nonce or value mismatch",
  );
  if (transaction.chainId !== undefined) {
    invariant(quantity(transaction.chainId, "archived observation chain ID") === BigInt(chainId), "archived observation wrong chain");
  }
  invariant(transaction.blockNumber && transaction.blockHash && transaction.transactionIndex, "archived observation is not mined");
  invariant(
    quantity(transaction.blockNumber, "archived observation block").toString() === archived.blockNumber &&
      quantity(receipt.blockNumber, "archived observation receipt block").toString() === archived.blockNumber &&
      hash32(transaction.blockHash, "archived observation block hash") === archived.blockHash &&
      hash32(receipt.blockHash, "archived observation receipt block hash") === archived.blockHash &&
      quantity(transaction.transactionIndex, "archived observation index").toString() === archived.transactionIndex &&
      quantity(receipt.transactionIndex, "archived observation receipt index").toString() === archived.transactionIndex,
    "archived observation block provenance mismatch",
  );
  invariant(
    quantity(receipt.status, "archived observation status") === 1n &&
      quantity(receipt.gasUsed, "archived observation gas").toString() === archived.gasUsed,
    "archived observation receipt mismatch",
  );
  const verified: VerifiedTransaction = {
    hash: archived.transactionHash,
    from: archived.from,
    to: evidence.attestor,
    input: archived.input,
    nonce: BigInt(archived.nonce),
    value: 0n,
    blockNumber: BigInt(archived.blockNumber),
    blockHash: archived.blockHash,
    transactionIndex: BigInt(archived.transactionIndex),
    gasUsed: BigInt(archived.gasUsed),
    contractAddress: null,
    logs: receipt.logs,
  };
  const decoded = decodeObservationLog(receipt.logs, verified, evidence.attestor, evidence.vault, evidence.active);
  invariant(decoded.l1Block === evidence.observedL1Block && decoded.logIndex.toString() === archived.eventLogIndex, "archived observation event mismatch");
  const block = await verifyCanonicalBlock(rpcUrl, verified.blockNumber, verified.blockHash);
  invariant(block.timestamp === evidence.observedEvmBlockTimestamp, "archived observation timestamp mismatch");
  // The successful, reviewed attestor transaction itself proves target.code.length was non-zero
  // before it emitted the observation. HyperEVM's public RPC does not promise historical eth_getCode.
  const attestorCode = await rpc<string>(rpcUrl, "eth_getCode", [evidence.attestor, "latest"]);
  invariant(normalizeHex(attestorCode) === runtimeCode, "activation attestor runtime bytecode changed");
  return verified;
}

function validateActiveEvidence(
  value: unknown,
  manifest: ActivationNetworkManifest,
  manifestSha256: string,
  vault: string,
  inactive: ActivationEvidence,
  inactiveSha256: string,
): ActivationEvidence {
  const evidence = exactKeys(value, EVIDENCE_KEYS, "active evidence");
  invariant(evidence.schemaVersion === 3, "active evidence schema version mismatch");
  invariant(evidence.network === manifest.network.slug && evidence.chainId === manifest.network.chainId, "active evidence network mismatch");
  invariant(normalizeAddress(evidence.vault as string, "active evidence vault") === vault, "active evidence vault mismatch");
  invariant(normalizeAddress(evidence.attestor as string, "active evidence attestor") === inactive.attestor, "active evidence used a different attestor");
  invariant(
    evidence.active === true &&
      typeof evidence.hyperCoreRole === "string" &&
      evidence.hyperCoreRole.length > 0 &&
      evidence.hyperCoreRole === evidence.hyperCoreRole.toLowerCase() &&
      evidence.hyperCoreRole !== "missing",
    "active evidence did not record a canonical active role",
  );
  hash32(evidence.sourceBroadcastSha256, "active source broadcast SHA-256");
  invariant(evidence.attestorDeployment === null, "active evidence must reuse the inactive observation attestor");
  const observation = validateObservationEvidence(evidence.observationTransaction, inactive.attestor, vault);
  invariant(normalizeAddress(evidence.observer as string, "active observer") === normalizeAddress(observation.from), "active observer mismatch");
  safePositiveInteger(evidence.observedEvmBlockNumber, "active evidence EVM block number");
  hash32(evidence.observedEvmBlockHash, "active evidence EVM block hash");
  safePositiveInteger(evidence.observedEvmBlockTimestamp, "active evidence EVM block timestamp");
  safePositiveInteger(evidence.observedL1Block, "active evidence L1 block number");
  invariant(
    evidence.observedEvmBlockNumber === Number(observation.blockNumber) && evidence.observedEvmBlockHash === observation.blockHash,
    "active evidence observation block mismatch",
  );
  invariant(
    evidence.preActivationObservedEvmBlock === inactive.observedEvmBlockNumber &&
      evidence.preActivationObservedL1Block === inactive.observedL1Block &&
      hash32(evidence.preActivationEvidenceSha256, "inactive evidence SHA-256") === hash32(inactiveSha256, "supplied inactive evidence SHA-256"),
    "active evidence does not bind the supplied inactive observation",
  );
  invariant(hash32(evidence.networkManifestSha256, "active manifest SHA-256") === manifestSha256, "active evidence network manifest mismatch");
  const checkedAt = Date.parse(evidence.checkedAt as string);
  invariant(
    Number.isFinite(checkedAt) &&
      new Date(checkedAt).toISOString() === evidence.checkedAt &&
      Math.floor(checkedAt / 1000) >= Number(evidence.observedEvmBlockTimestamp) &&
      Math.floor(checkedAt / 1000) - Number(evidence.observedEvmBlockTimestamp) <= 3600,
    "active evidence checkedAt is not contemporaneous with its observation block",
  );
  return evidence as unknown as ActivationEvidence;
}

export async function verifyArchivedActivationPair(args: {
  network: string;
  vault: string;
  inactive: unknown;
  active: unknown;
  inactiveSha256: string;
  expectedManifestSha256: string;
  rpcUrl?: string;
}): Promise<{ inactive: ActivationEvidence; active: ActivationEvidence }> {
  const manifestPath = checkedManifestPath(args.network);
  const manifest = await loadJson<ActivationNetworkManifest>(manifestPath);
  const manifestSha256 = await sha256File(manifestPath);
  invariant(hash32(manifestSha256, "activation manifest SHA-256") === hash32(args.expectedManifestSha256, "expected manifest SHA-256"), "activation manifest changed");
  assertManifestAndCompiler(manifest);
  const vault = normalizeAddress(args.vault, "activation vault");
  const rpcUrl = args.rpcUrl ?? manifest.network.rpcUrl;
  invariant(Number(quantity(await rpc<string>(rpcUrl, "eth_chainId", []), "activation chain ID")) === manifest.network.chainId, "activation replay connected to the wrong chain");
  forceReviewedBuild();
  const { creationCode, runtimeCode } = await loadReviewedArtifact();
  const inactive = validateInactiveEvidence(args.inactive, manifest, manifestSha256, vault, creationCode, runtimeCode);
  const active = validateActiveEvidence(args.active, manifest, manifestSha256, vault, inactive, args.inactiveSha256);
  const deployment = await verifyArchivedDeployment(rpcUrl, manifest.network.chainId, inactive.attestorDeployment!, creationCode, runtimeCode);
  const inactiveObservation = await verifyArchivedObservation(rpcUrl, manifest.network.chainId, inactive, runtimeCode);
  const activeObservation = await verifyArchivedObservation(rpcUrl, manifest.network.chainId, active, runtimeCode);
  invariant(positionAfter(inactiveObservation, deployment), "inactive observation did not follow the attestor deployment");
  invariant(positionAfter(activeObservation, inactiveObservation), "active observation did not follow the inactive observation");
  invariant(active.observedL1Block > inactive.observedL1Block, "active observation did not reach a later L1 block");
  const roleResult = await infoApi<UserRoleResponse>(manifest.network.infoApiUrl, { type: "userRole", user: vault });
  invariant(typeof roleResult.value.role === "string", "current HyperCore role is malformed");
  const currentRole = roleResult.value.role.toLowerCase();
  invariant(currentRole !== "missing" && currentRole === active.hyperCoreRole, "current HyperCore role differs from active evidence");
  return { inactive, active };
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
      throw new DeploymentError(`refusing to overwrite existing activation evidence ${path}`);
    }
    throw error;
  } finally {
    await file?.close();
  }
}

async function run(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const manifestPath = checkedManifestPath(args.network);
  const manifest = await loadJson<ActivationNetworkManifest>(manifestPath);
  const manifestSha256 = await sha256File(manifestPath);
  assertManifestAndCompiler(manifest);
  const vault = normalizeAddress(args.vault, "vault");
  const rpcUrl = requireCheckedRpcUrl(manifest.network.rpcUrl, process.env.CAKE_RPC_URL);
  const chainId = Number(quantity(await rpc<string>(rpcUrl, "eth_chainId", []), "chain ID"));
  invariant(chainId === manifest.network.chainId, "activation check connected to the wrong chain");

  forceReviewedBuild();
  const { creationCode, runtimeCode } = await loadReviewedArtifact();
  const broadcastPath = await checkedBroadcastPath(args.broadcast, chainId);
  const [broadcast, sourceBroadcastSha256] = await Promise.all([
    loadJson<FoundryBroadcast>(broadcastPath),
    sha256File(broadcastPath),
  ]);
  const expectedActive = args.expect === "active";
  validateFoundryBroadcast(broadcast, expectedActive ? 1 : 2);

  let beforeEvidence: ActivationEvidence | undefined;
  let beforeEvidenceSha256: string | undefined;
  let trustedAttestor: string | undefined;
  let priorObservation: VerifiedTransaction | undefined;
  if (expectedActive) {
    const beforePath = await checkedBeforePath(args.before!);
    const beforeBytes = await readFile(beforePath);
    let beforeValue: unknown;
    try {
      beforeValue = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(beforeBytes)) as unknown;
    } catch {
      throw new DeploymentError("--before is not valid UTF-8 JSON");
    }
    beforeEvidence = validateInactiveEvidence(
      beforeValue,
      manifest,
      manifestSha256,
      vault,
      creationCode,
      runtimeCode,
    );
    const priorDeployment = await verifyArchivedDeployment(
      rpcUrl,
      chainId,
      beforeEvidence.attestorDeployment!,
      creationCode,
      runtimeCode,
    );
    priorObservation = await verifyArchivedObservation(rpcUrl, chainId, beforeEvidence, runtimeCode);
    invariant(positionAfter(priorObservation, priorDeployment), "inactive observation did not follow attestor deployment");
    trustedAttestor = beforeEvidence.attestor;
    beforeEvidenceSha256 = `0x${createHash("sha256").update(beforeBytes).digest("hex")}`;
  }

  const receiptByHash = new Map(
    broadcast.receipts.map((receipt) => [hash32(receipt.transactionHash, "Foundry activation receipt hash"), receipt]),
  );
  let deployment: VerifiedTransaction | undefined;
  let observationEntry: FoundryTransaction;
  if (expectedActive) {
    observationEntry = broadcast.transactions[0]!;
  } else {
    const deploymentEntry = broadcast.transactions[0]!;
    invariant(
      deploymentEntry.transactionType === "CREATE" && deploymentEntry.contractName === attestorName,
      "inactive activation broadcast must first deploy the reviewed attestor",
    );
    invariant(transactionInput(deploymentEntry) === creationCode, "attestor deployment init code does not match reviewed bytecode");
    deployment = await verifyFoundryTransaction(
      rpcUrl,
      chainId,
      deploymentEntry,
      receiptByHash.get(transactionHash(deploymentEntry))!,
    );
    invariant(deployment.to === null && deployment.contractAddress, "inactive broadcast did not deploy the attestor");
    trustedAttestor = deployment.contractAddress;
    observationEntry = broadcast.transactions[1]!;
  }

  invariant(observationEntry.transactionType === "CALL", "activation observation must be a contract call");
  invariant(transactionInput(observationEntry) === expectedObservationInput(vault), "activation observation calldata mismatch");
  invariant(
    observationEntry.transaction.to !== undefined &&
      observationEntry.transaction.to !== null &&
      normalizeAddress(observationEntry.transaction.to) === trustedAttestor,
    "activation observation did not use the trusted attestor",
  );
  const observation = await verifyFoundryTransaction(
    rpcUrl,
    chainId,
    observationEntry,
    receiptByHash.get(transactionHash(observationEntry))!,
  );
  invariant(observation.to === trustedAttestor, "activation observation destination mismatch");
  if (deployment) {
    invariant(deployment.from === observation.from, "attestor deployer and inactive observer differ");
    invariant(positionAfter(observation, deployment), "inactive observation did not follow attestor deployment");
  }
  if (priorObservation) {
    invariant(positionAfter(observation, priorObservation), "active observation is not later than the inactive observation");
  }

  const decodedEvent = decodeObservationLog(observation.logs, observation, trustedAttestor!, vault, expectedActive);
  const observedBlock = await verifyCanonicalBlock(rpcUrl, observation.blockNumber, observation.blockHash);
  const [vaultCode, attestorCode, roleResult] = await Promise.all([
    rpc<string>(rpcUrl, "eth_getCode", [vault, "latest"]),
    rpc<string>(rpcUrl, "eth_getCode", [trustedAttestor, "latest"]),
    infoApi<UserRoleResponse>(manifest.network.infoApiUrl, { type: "userRole", user: vault }),
  ]);
  invariant(normalizeHex(vaultCode) !== "0x", "activation target had no bytecode at the observation block");
  invariant(normalizeHex(attestorCode) === runtimeCode, "activation observation used unreviewed attestor bytecode");
  invariant(typeof roleResult.value.role === "string", "userRole response omitted the role");
  const role = roleResult.value.role.toLowerCase();
  invariant(role.length > 0, "userRole response omitted the role");
  invariant(expectedActive === (role !== "missing"), "transaction-backed observation and current userRole disagree");
  if (beforeEvidence) {
    invariant(decodedEvent.l1Block > beforeEvidence.observedL1Block, "active observation did not reach a later L1 block");
  }

  const evidence: ActivationEvidence = {
    schemaVersion: 3,
    network: manifest.network.slug,
    chainId: manifest.network.chainId,
    vault,
    attestor: trustedAttestor!,
    observer: observation.from,
    active: expectedActive,
    hyperCoreRole: role,
    sourceBroadcastSha256,
    attestorDeployment: deployment ? deploymentEvidence(deployment, creationCode, runtimeCode) : null,
    observationTransaction: observationEvidence(observation, decodedEvent.logIndex),
    observedEvmBlockNumber: observedBlock.number,
    observedEvmBlockHash: observedBlock.hash,
    observedEvmBlockTimestamp: observedBlock.timestamp,
    observedL1Block: decodedEvent.l1Block,
    preActivationObservedEvmBlock: beforeEvidence?.observedEvmBlockNumber ?? null,
    preActivationObservedL1Block: beforeEvidence?.observedL1Block ?? null,
    preActivationEvidenceSha256: beforeEvidenceSha256 ?? null,
    checkedAt: new Date().toISOString(),
    networkManifestSha256: manifestSha256,
  };
  rejectSecretLikeKeys(evidence);

  const suffix = expectedActive ? "active" : "activation-request";
  const outputPath = resolve(
    args.out ?? resolve(contractsDir, `deployments/staging/${manifest.network.slug}-${vault}-${suffix}.json`),
  );
  invariant(
    outputPath.startsWith(`${stagingDirectory}/`) && dirname(outputPath) === stagingDirectory,
    "activation evidence must be a direct file inside contracts/deployments/staging/",
  );
  await writeExclusiveJson(outputPath, evidence);

  process.stdout.write(
    `HyperCore account observation recorded ${expectedActive ? "active" : "inactive"} at EVM block ${observedBlock.number} and L1 block ${decodedEvent.l1Block}\n`,
  );
  process.stdout.write(`attestor: ${trustedAttestor}\n`);
  process.stdout.write(`evidence: ${outputPath}\n`);
}

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown activation-check failure";
    process.stderr.write(`activation check failed: ${message}\n`);
    process.exit(1);
  }
}
