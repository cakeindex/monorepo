#!/usr/bin/env bun

import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import {
  DeploymentError,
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
import { rebuildReviewedCrowdVoting } from "./lib/reviewed-crowd-voting";
import { verifyArchivedActivationPair } from "./verify-hypercore-activation";

interface Arguments {
  phases: string[];
  broadcasts: string[];
  activationRequest: string;
  activation: string;
  out?: string;
}

interface FoundryTransaction {
  hash?: string;
  function?: string;
  transaction: {
    from: string;
    to?: string;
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
  gasUsed: string | number;
  status: string | number;
}

interface FoundryBroadcast {
  transactions: FoundryTransaction[];
  receipts: FoundryReceipt[];
  pending?: unknown[];
}

interface RpcTransaction {
  hash: string;
  from: string;
  to: string | null;
  input: string;
  nonce: string;
  value: string;
  blockHash: string | null;
  blockNumber: string | null;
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
  removed: boolean;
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
  logs: RpcLog[];
}

interface RpcBlockTransaction {
  hash: string;
  to: string | null;
  transactionIndex: string | null;
}

interface RpcBlock {
  number: string;
  hash: string;
  timestamp: string;
  transactions: RpcBlockTransaction[] | string[];
}

interface TestnetManifest {
  network: { chainId: number; rpcUrl: string };
  usdc: { address: string };
}

interface ActivationEvidence {
  network: string;
  chainId: number;
  vault: string;
  active: boolean;
  observedEvmBlockNumber: number;
}

interface PhaseEvidence {
  schemaVersion: number;
  network: string;
  chainId: number;
  vault: string;
  actor: string;
  voting: string;
  rebalancer: string;
  phase: string;
  operation: string;
  transactionSent: boolean;
  resultA: number | string;
  resultB: number | string;
  passed: boolean;
}

interface RebalancePolicyEvidence {
  epoch: string;
  planHash: string;
  deadline: string;
  startBlockTimestamp: string;
  retryDelayL1Blocks: "5";
  maxSlippageBps: "100";
  maxAttempts: "2";
  confirmationL1Blocks: "5";
  leg: {
    asset: string;
    targetSzi: string;
    maxOrderSzi: string;
    toleranceSzi: string;
  };
  cancellationCount: "0";
  advanceActionBudget: "1";
}

interface AccountingReadEvidence {
  blockNumber: string;
  blockHash: string;
  depositTransactionHash: string;
  actor: string;
  mintedShares: string;
  actorShares: string;
  totalAssets: string;
  convertedAssets: string;
}

interface RebalanceStateReadEvidence {
  operation: "start" | "advance";
  blockNumber: string;
  blockHash: string;
  transactionHash: string;
  phase: string;
  lastCompletedEpoch: string;
  active: boolean;
}

const contractsDir = resolve(import.meta.dir, "..");
const stagingDirectory = resolve(contractsDir, "deployments/staging");
const smokeBroadcastDirectory = resolve(contractsDir, "broadcast/SmokeCake.s.sol/998");

function checkedPhasePath(path: string): string {
  const resolved = resolve(path);
  invariant(resolved.startsWith(`${stagingDirectory}/`), "phase evidence must remain inside deployments/staging");
  return resolved;
}

function uintString(value: number | string, label: string): string {
  if (typeof value === "number") {
    invariant(Number.isSafeInteger(value) && value >= 0, `${label} is not a safe unsigned integer`);
    return String(value);
  }
  invariant(/^(0|[1-9][0-9]*)$/.test(value), `${label} is not an unsigned integer`);
  return value;
}

function asQuantity(value: number | string, label: string): bigint {
  if (typeof value === "number") {
    invariant(Number.isSafeInteger(value) && value >= 0, `${label} is not a safe unsigned integer`);
    return BigInt(value);
  }
  if (/^0x[0-9a-fA-F]+$/.test(value)) return BigInt(value);
  invariant(/^(0|[1-9][0-9]*)$/.test(value), `${label} is not an unsigned integer`);
  return BigInt(value);
}

function hash32(value: string, label: string): string {
  invariant(/^0x[0-9a-fA-F]{64}$/.test(value), `${label} is not a 32-byte hash`);
  return value.toLowerCase();
}

function checkedBroadcastPath(path: string): string {
  const resolved = resolve(path);
  invariant(
    resolved.startsWith(`${smokeBroadcastDirectory}/`),
    "smoke broadcast must remain inside broadcast/SmokeCake.s.sol/998",
  );
  invariant(/^run-\d+\.json$/.test(basename(resolved)), "run-latest.json is not immutable smoke evidence");
  return resolved;
}

function transactionHash(entry: FoundryTransaction): string {
  invariant(entry.hash, "Foundry smoke transaction omitted its hash");
  return hash32(entry.hash, "Foundry smoke transaction hash");
}

async function verifySmokeTransaction(
  rpcUrl: string,
  entry: FoundryTransaction,
  receipt: FoundryReceipt,
): Promise<{
  hash: string;
  from: string;
  to: string;
  input: string;
  blockNumber: string;
  blockHash: string;
  blockTimestamp: string;
  transactionIndex: string;
  status: 1;
  gasUsed: string;
  logs: RpcLog[];
}> {
  const hash = transactionHash(entry);
  const [chainTransaction, chainReceipt] = await Promise.all([
    rpc<RpcTransaction | null>(rpcUrl, "eth_getTransactionByHash", [hash]),
    rpc<RpcReceipt | null>(rpcUrl, "eth_getTransactionReceipt", [hash]),
  ]);
  invariant(chainTransaction && chainReceipt, `RPC omitted smoke transaction or receipt ${hash}`);
  invariant(hash32(chainTransaction.hash, "RPC smoke transaction hash") === hash, "smoke transaction hash mismatch");
  invariant(
    hash32(receipt.transactionHash, "Foundry smoke receipt hash") === hash &&
      hash32(chainReceipt.transactionHash, "RPC smoke receipt hash") === hash,
    "smoke receipt hash mismatch",
  );
  invariant(entry.transaction.to && receipt.to && chainTransaction.to && chainReceipt.to, "smoke destination missing");
  const from = normalizeAddress(entry.transaction.from, "Foundry smoke sender");
  const to = normalizeAddress(entry.transaction.to, "Foundry smoke destination");
  invariant(
    normalizeAddress(receipt.from, "Foundry smoke receipt sender") === from &&
      normalizeAddress(chainTransaction.from, "RPC smoke sender") === from &&
      normalizeAddress(chainReceipt.from, "RPC smoke receipt sender") === from,
    "smoke sender mismatch",
  );
  invariant(
    normalizeAddress(receipt.to, "Foundry smoke receipt destination") === to &&
      normalizeAddress(chainTransaction.to, "RPC smoke destination") === to &&
      normalizeAddress(chainReceipt.to, "RPC smoke receipt destination") === to,
    "smoke destination mismatch",
  );
  const input = normalizeHex(entry.transaction.input ?? entry.transaction.data ?? "0x");
  invariant(normalizeHex(chainTransaction.input) === input, "smoke calldata mismatch");
  invariant(
    quantity(chainTransaction.nonce, "RPC smoke nonce") === asQuantity(entry.transaction.nonce, "Foundry smoke nonce") &&
      quantity(chainTransaction.value, "RPC smoke value") === asQuantity(entry.transaction.value, "Foundry smoke value"),
    "smoke nonce or value mismatch",
  );
  invariant(chainTransaction.blockHash && chainTransaction.blockNumber, "smoke transaction is not mined");
  const blockHash = hash32(receipt.blockHash, "Foundry smoke block hash");
  const blockNumber = asQuantity(receipt.blockNumber, "Foundry smoke block number");
  invariant(
    hash32(chainTransaction.blockHash, "RPC smoke transaction block hash") === blockHash &&
      hash32(chainReceipt.blockHash, "RPC smoke receipt block hash") === blockHash &&
      quantity(chainTransaction.blockNumber, "RPC smoke transaction block") === blockNumber &&
      quantity(chainReceipt.blockNumber, "RPC smoke receipt block") === blockNumber,
    "smoke block provenance mismatch",
  );
  const chainBlock = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [
    `0x${blockNumber.toString(16)}`,
    false,
  ]);
  invariant(
    quantity(chainBlock.number, "RPC smoke block number") === blockNumber &&
      hash32(chainBlock.hash, "RPC smoke block hash") === blockHash,
    "smoke transaction block is not canonical",
  );
  const blockTimestamp = quantity(chainBlock.timestamp, "RPC smoke block timestamp");
  invariant(blockTimestamp > 0n, "smoke transaction block has an invalid timestamp");
  invariant(
    chainTransaction.transactionIndex !== null &&
      quantity(chainTransaction.transactionIndex, "RPC smoke transaction index") ===
        quantity(chainReceipt.transactionIndex, "RPC smoke receipt transaction index"),
    "smoke transaction index mismatch",
  );
  for (const log of chainReceipt.logs) {
    invariant(
      !log.removed &&
        hash32(log.transactionHash, "smoke log transaction hash") === hash &&
        hash32(log.blockHash, "smoke log block hash") === blockHash &&
        quantity(log.blockNumber, "smoke log block number") === blockNumber &&
        quantity(log.transactionIndex, "smoke log transaction index") ===
          quantity(chainReceipt.transactionIndex, "smoke receipt transaction index"),
      "smoke receipt contains a removed or misbound log",
    );
  }
  invariant(
    asQuantity(receipt.status, "Foundry smoke status") === 1n &&
      quantity(chainReceipt.status, "RPC smoke status") === 1n &&
      quantity(chainReceipt.gasUsed, "RPC smoke gas used") === asQuantity(receipt.gasUsed, "Foundry smoke gas used"),
    "smoke transaction failed or gas evidence changed",
  );
  return {
    hash,
    from,
    to,
    input,
    blockNumber: blockNumber.toString(),
    blockHash,
    blockTimestamp: blockTimestamp.toString(),
    transactionIndex: quantity(chainReceipt.transactionIndex, "RPC smoke transaction index").toString(),
    status: 1,
    gasUsed: quantity(chainReceipt.gasUsed, "RPC smoke gas used").toString(),
    logs: chainReceipt.logs,
  };
}

function validateExactPhase(entry: PhaseEvidence): void {
  const expectedKeys = [
    "actor",
    "chainId",
    "network",
    "operation",
    "passed",
    "phase",
    "rebalancer",
    "resultA",
    "resultB",
    "schemaVersion",
    "transactionSent",
    "vault",
    "voting",
  ];
  invariant(
    JSON.stringify(Object.keys(entry as unknown as Record<string, unknown>).sort()) === JSON.stringify(expectedKeys),
    "phase evidence has unknown or missing fields",
  );
}

function utf8Hex(value: string): string {
  return `0x${Buffer.from(value, "utf8").toString("hex")}`;
}

function selector(signature: string): string {
  return keccakHex(utf8Hex(signature)).slice(0, 10);
}

const CALL = {
  approve: selector("approve(address,uint256)"),
  deposit: selector("deposit(uint256,address)"),
  vote: selector("castLayerVote(uint64,uint8,int16)"),
  start: selector("startRebalance((uint64,uint32,uint16,uint8,uint8,(uint32,int64,uint64,uint64)[],(uint32,uint128)[]))"),
  advance: selector("advanceRebalance(uint8)"),
  request: selector("requestRedeem(uint256,address,address,uint256,uint48)"),
  claim: selector("claimWithdrawal(uint256)"),
} as const;

const EVENT = {
  deposit: keccakHex(utf8Hex("Deposit(address,address,uint256,uint256)")),
  vote: keccakHex(
    utf8Hex("LayerVoteUpdated(uint64,address,uint8,bool,int16,bool,int16,uint256,uint256,uint256,int256)"),
  ),
  rebalancePlanned: keccakHex(utf8Hex("RebalancePlanned(uint64,bytes32,uint64,uint64,uint256,uint256)")),
  rebalanceCompleted: keccakHex(utf8Hex("RebalanceCompleted(uint64,bytes32,uint64,uint64)")),
  withdrawalRequested: keccakHex(
    utf8Hex("WithdrawalRequested(uint256,address,address,uint256,uint256,uint48)"),
  ),
  withdrawalClaimed: keccakHex(utf8Hex("WithdrawalClaimed(uint256,address,uint256)")),
} as const;

type VerifiedSmokeTransaction = Awaited<ReturnType<typeof verifySmokeTransaction>>;

function transactionPosition(transaction: VerifiedSmokeTransaction): bigint {
  return BigInt(transaction.blockNumber) * (1n << 64n) + BigInt(transaction.transactionIndex);
}

function inputWord(input: string, index: number, label: string): bigint {
  const normalized = normalizeHex(input);
  const start = 10 + index * 64;
  invariant(start + 64 <= normalized.length, `${label} calldata is too short`);
  return BigInt(`0x${normalized.slice(start, start + 64)}`);
}

function inputAddress(input: string, index: number, label: string): string {
  const raw = inputWord(input, index, label);
  invariant(raw < 1n << 160n, `${label} address word is not canonical`);
  return normalizeAddress(`0x${raw.toString(16).padStart(40, "0")}`, label);
}

function signed16(value: bigint, label: string): bigint {
  const decoded = BigInt.asIntN(16, value);
  invariant(BigInt.asUintN(256, decoded) === value, `${label} is not canonical int16 ABI data`);
  return decoded;
}

function signed64(value: bigint, label: string): bigint {
  const decoded = BigInt.asIntN(64, value);
  invariant(BigInt.asUintN(256, decoded) === value, `${label} is not canonical int64 ABI data`);
  return decoded;
}

function decodeRebalanceStart(
  transaction: VerifiedSmokeTransaction,
): Omit<RebalancePolicyEvidence, "epoch"> {
  const input = normalizeHex(transaction.input);
  invariant(input.slice(0, 10) === CALL.start, "rebalance start selector mismatch");
  invariant(input.length === 10 + 14 * 64, "rebalance start calldata has trailing or missing ABI words");
  invariant(inputWord(input, 0, "rebalance plan offset") === 32n, "rebalance plan tuple offset is noncanonical");
  const deadline = inputWord(input, 1, "rebalance deadline");
  const retryDelayL1Blocks = inputWord(input, 2, "rebalance retry delay");
  const maxSlippageBps = inputWord(input, 3, "rebalance slippage");
  const maxAttempts = inputWord(input, 4, "rebalance attempts");
  const confirmationL1Blocks = inputWord(input, 5, "rebalance confirmation blocks");
  invariant(deadline < 1n << 64n, "rebalance deadline is not canonical uint64 ABI data");
  invariant(retryDelayL1Blocks < 1n << 32n, "rebalance retry delay is not canonical uint32 ABI data");
  invariant(maxSlippageBps < 1n << 16n, "rebalance slippage is not canonical uint16 ABI data");
  invariant(maxAttempts < 1n << 8n, "rebalance attempts is not canonical uint8 ABI data");
  invariant(confirmationL1Blocks < 1n << 8n, "rebalance confirmation blocks are not canonical uint8 ABI data");
  invariant(
    retryDelayL1Blocks === 5n &&
      maxSlippageBps === 100n &&
      maxAttempts === 2n &&
      confirmationL1Blocks === 5n,
    "rebalance calldata does not use the reviewed retry, slippage, attempt, and confirmation policy",
  );
  invariant(inputWord(input, 6, "rebalance legs offset") === 7n * 32n, "rebalance legs offset is noncanonical");
  invariant(
    inputWord(input, 7, "rebalance cancellations offset") === 12n * 32n,
    "rebalance cancellations offset is noncanonical",
  );
  invariant(inputWord(input, 8, "rebalance leg count") === 1n, "smoke rebalance must have exactly one leg");
  const asset = inputWord(input, 9, "rebalance leg asset");
  const targetSzi = signed64(inputWord(input, 10, "rebalance target size"), "rebalance target size");
  const maxOrderSzi = inputWord(input, 11, "rebalance maximum order size");
  const toleranceSzi = inputWord(input, 12, "rebalance tolerance");
  invariant(asset < 1n << 32n, "rebalance asset is not canonical uint32 ABI data");
  invariant(maxOrderSzi > 0n && maxOrderSzi < 1n << 64n, "rebalance maximum order size is invalid uint64 data");
  invariant(
    toleranceSzi < 1n << 64n && toleranceSzi <= maxOrderSzi,
    "rebalance tolerance is invalid or exceeds the maximum order size",
  );
  invariant(
    inputWord(input, 13, "rebalance cancellation count") === 0n,
    "smoke rebalance must not include initial cancellations",
  );
  const startTimestamp = BigInt(transaction.blockTimestamp);
  invariant(
    deadline >= startTimestamp + 11n * 60n * 60n && deadline <= startTimestamp + 12n * 60n * 60n,
    "rebalance deadline is not a contemporaneous twelve-hour SmokeCake deadline",
  );
  return {
    planHash: keccakHex(`0x${input.slice(10)}`),
    deadline: deadline.toString(),
    startBlockTimestamp: startTimestamp.toString(),
    retryDelayL1Blocks: "5",
    maxSlippageBps: "100",
    maxAttempts: "2",
    confirmationL1Blocks: "5",
    leg: {
      asset: asset.toString(),
      targetSzi: targetSzi.toString(),
      maxOrderSzi: maxOrderSzi.toString(),
      toleranceSzi: toleranceSzi.toString(),
    },
    cancellationCount: "0",
    advanceActionBudget: "1",
  };
}

function logWord(log: RpcLog, index: number, label: string): bigint {
  const data = normalizeHex(log.data);
  const start = 2 + index * 64;
  invariant(start + 64 <= data.length, `${label} log data is too short`);
  return BigInt(`0x${data.slice(start, start + 64)}`);
}

function topicUint(log: RpcLog, index: number, label: string): bigint {
  invariant(log.topics.length > index, `${label} omitted indexed topic ${index}`);
  return BigInt(hash32(log.topics[index], `${label} topic`));
}

function topicAddress(log: RpcLog, index: number, label: string): string {
  const raw = topicUint(log, index, label);
  invariant(raw < 1n << 160n, `${label} indexed address is not canonical`);
  return normalizeAddress(`0x${raw.toString(16).padStart(40, "0")}`, label);
}

function requireLog(
  transaction: VerifiedSmokeTransaction,
  address: string,
  eventTopic: string,
  label: string,
): RpcLog {
  const matches = transaction.logs.filter(
    (log) =>
      !log.removed &&
      normalizeAddress(log.address, `${label} log address`) === normalizeAddress(address) &&
      log.topics.length > 0 &&
      hash32(log.topics[0], `${label} signature`) === eventTopic,
  );
  invariant(matches.length === 1, `${label} event was not uniquely emitted by its checked transaction`);
  return matches[0];
}

function callBySelector(
  transactions: VerifiedSmokeTransaction[],
  expectedSelector: string,
  destination: string,
  label: string,
): VerifiedSmokeTransaction {
  const matches = transactions.filter(
    (transaction) =>
      normalizeAddress(transaction.to) === normalizeAddress(destination) && transaction.input.slice(0, 10) === expectedSelector,
  );
  invariant(matches.length === 1, `${label} calldata was not uniquely present in its paired broadcast`);
  return matches[0];
}

function archiveLog(log: RpcLog) {
  invariant(!log.removed, "removed log cannot be archived as smoke evidence");
  return {
    address: normalizeAddress(log.address),
    topics: log.topics.map((topic) => hash32(topic, "smoke log topic")),
    data: normalizeHex(log.data),
    logIndex: quantity(log.logIndex, "smoke log index").toString(),
  };
}

function abiWord(value: bigint, label: string): string {
  invariant(value >= 0n && value < 1n << 256n, `${label} does not fit an ABI word`);
  return value.toString(16).padStart(64, "0");
}

function abiAddress(value: string): string {
  return normalizeAddress(value).slice(2).padStart(64, "0");
}

async function uintCallAtBlock(
  rpcUrl: string,
  destination: string,
  data: string,
  blockNumber: string,
  label: string,
): Promise<bigint> {
  const blockTag = blockNumber === "latest" ? "latest" : `0x${BigInt(blockNumber).toString(16)}`;
  const result = normalizeHex(
    await rpc<string>(rpcUrl, "eth_call", [
      { to: normalizeAddress(destination), data: normalizeHex(data) },
      blockTag,
    ]),
  );
  invariant(result.length === 66, `${label} did not return one canonical ABI word`);
  return BigInt(result);
}

async function canonicalPostTransactionBlock(
  rpcUrl: string,
  transaction: VerifiedSmokeTransaction,
  relevantTarget: string,
  label: string,
): Promise<RpcBlock> {
  const block = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [
    `0x${BigInt(transaction.blockNumber).toString(16)}`,
    true,
  ]);
  invariant(
    quantity(block.number, `${label} block number`) === BigInt(transaction.blockNumber) &&
      hash32(block.hash, `${label} block hash`) === transaction.blockHash,
    `${label} block is no longer canonical`,
  );
  invariant(
    Array.isArray(block.transactions) && block.transactions.every((entry) => typeof entry !== "string"),
    `${label} RPC omitted full block transactions`,
  );
  const fullTransactions = block.transactions as RpcBlockTransaction[];
  const matching = fullTransactions.filter(
    (entry) =>
      hash32(entry.hash, `${label} transaction hash`) === transaction.hash &&
      entry.transactionIndex !== null &&
      quantity(entry.transactionIndex, `${label} transaction index`) === BigInt(transaction.transactionIndex),
  );
  invariant(matching.length === 1, `${label} transaction is not uniquely present in its canonical block`);
  const laterRelevant = fullTransactions.filter(
    (entry) =>
      entry.to !== null &&
      entry.transactionIndex !== null &&
      quantity(entry.transactionIndex, `${label} later transaction index`) > BigInt(transaction.transactionIndex) &&
      normalizeAddress(entry.to, `${label} later destination`) === normalizeAddress(relevantTarget),
  );
  invariant(
    laterRelevant.length === 0,
    `${label} is followed by another call to the state-read target in the same block`,
  );
  return block;
}

async function confirmCanonicalBlock(rpcUrl: string, blockNumber: string, blockHash: string, label: string): Promise<void> {
  const confirmed = await rpc<RpcBlock>(rpcUrl, "eth_getBlockByNumber", [
    `0x${BigInt(blockNumber).toString(16)}`,
    false,
  ]);
  invariant(
    quantity(confirmed.number, `${label} confirmed block number`) === BigInt(blockNumber) &&
      hash32(confirmed.hash, `${label} confirmed block hash`) === hash32(blockHash, `${label} archived block hash`),
    `${label} block changed while collecting state reads`,
  );
}

async function collectAccountingReads(
  rpcUrl: string,
  vault: string,
  phase: PhaseEvidence,
  transactions: VerifiedSmokeTransaction[],
): Promise<AccountingReadEvidence> {
  const deposit = callBySelector(transactions, CALL.deposit, vault, "accounting deposit");
  const block = await canonicalPostTransactionBlock(rpcUrl, deposit, vault, "accounting deposit");
  const actor = normalizeAddress(phase.actor, "accounting actor");
  const mintedShares = BigInt(uintString(phase.resultA, "accounting phase minted shares"));
  const [actorShares, totalAssets, convertedAssets] = await Promise.all([
    uintCallAtBlock(rpcUrl, vault, `${selector("balanceOf(address)")}${abiAddress(actor)}`, deposit.blockNumber, "balanceOf"),
    uintCallAtBlock(rpcUrl, vault, selector("totalAssets()"), deposit.blockNumber, "totalAssets"),
    uintCallAtBlock(
      rpcUrl,
      vault,
      `${selector("convertToAssets(uint256)")}${abiWord(mintedShares, "accounting minted shares")}`,
      deposit.blockNumber,
      "convertToAssets",
    ),
  ]);
  invariant(
    mintedShares > 0n && actorShares >= mintedShares,
    "block-pinned balanceOf is smaller than the shares minted by the smoke deposit",
  );
  invariant(
    totalAssets === BigInt(uintString(phase.resultB, "accounting phase total assets")),
    "block-pinned totalAssets does not match the smoke accounting result",
  );
  invariant(convertedAssets > 0n, "block-pinned convertToAssets returned zero");
  await confirmCanonicalBlock(rpcUrl, deposit.blockNumber, block.hash, "accounting read");
  return {
    blockNumber: deposit.blockNumber,
    blockHash: hash32(block.hash, "accounting block hash"),
    depositTransactionHash: deposit.hash,
    actor,
    mintedShares: mintedShares.toString(),
    actorShares: actorShares.toString(),
    totalAssets: totalAssets.toString(),
    convertedAssets: convertedAssets.toString(),
  };
}

async function collectRebalanceStateReads(
  rpcUrl: string,
  rebalancer: string,
  phases: PhaseEvidence[],
  verifiedRuns: VerifiedSmokeTransaction[][],
): Promise<RebalanceStateReadEvidence[]> {
  return Promise.all(
    phases.slice(1, -2).map(async (phase, offset) => {
      invariant(phase.operation === "start" || phase.operation === "advance", "unexpected rebalance state-read operation");
      const transaction = verifiedRuns[offset + 1][0];
      invariant(transaction, "rebalance phase omitted its transaction");
      const block = await canonicalPostTransactionBlock(rpcUrl, transaction, rebalancer, `rebalance ${phase.operation}`);
      const [phaseValue, lastCompletedEpoch, activeWord] = await Promise.all([
        uintCallAtBlock(rpcUrl, rebalancer, selector("phase()"), transaction.blockNumber, "rebalance phase"),
        uintCallAtBlock(
          rpcUrl,
          rebalancer,
          selector("lastCompletedEpoch()"),
          transaction.blockNumber,
          "last completed epoch",
        ),
        uintCallAtBlock(
          rpcUrl,
          rebalancer,
          selector("isRebalanceActive()"),
          transaction.blockNumber,
          "rebalance active state",
        ),
      ]);
      invariant(activeWord === 0n || activeWord === 1n, "isRebalanceActive returned a noncanonical bool");
      invariant(
        phaseValue === BigInt(uintString(phase.resultA, "rebalance phase result")) &&
          lastCompletedEpoch === BigInt(uintString(phase.resultB, "rebalance completed epoch result")),
        `block-pinned rebalance state does not match ${phase.operation} phase evidence`,
      );
      invariant(
        (phaseValue === 11n && activeWord === 0n) || (phaseValue >= 1n && phaseValue <= 9n && activeWord === 1n),
        "block-pinned rebalance activity does not match its active or completed phase",
      );
      await confirmCanonicalBlock(rpcUrl, transaction.blockNumber, block.hash, `rebalance ${phase.operation} read`);
      return {
        operation: phase.operation,
        blockNumber: transaction.blockNumber,
        blockHash: hash32(block.hash, "rebalance state block hash"),
        transactionHash: transaction.hash,
        phase: phaseValue.toString(),
        lastCompletedEpoch: lastCompletedEpoch.toString(),
        active: activeWord === 1n,
      };
    }),
  );
}

function bindPhase(
  phase: PhaseEvidence,
  transactions: VerifiedSmokeTransaction[],
  accountingAsset: string,
): {
  transactionHashes: string[];
  resultLogs: ReturnType<typeof archiveLog>[];
  derivedResultA: string;
  derivedResultB: string;
  rebalancePolicy?: RebalancePolicyEvidence;
} {
  const actor = normalizeAddress(phase.actor, "smoke actor");
  invariant(transactions.every((transaction) => transaction.from === actor), "paired smoke broadcast used the wrong actor");
  const resultA = BigInt(uintString(phase.resultA, "smoke resultA"));
  const resultB = BigInt(uintString(phase.resultB, "smoke resultB"));
  const resultLogs: RpcLog[] = [];
  let derivedResultA = resultA;
  let derivedResultB = resultB;
  let rebalancePolicy: RebalancePolicyEvidence | undefined;

  if (phase.phase === "deposit-vote" && phase.operation === "deposit-and-vote") {
    invariant(transactions.length === 3, "deposit-and-vote broadcast must contain exactly approve, deposit, and vote");
    const approve = callBySelector(transactions, CALL.approve, accountingAsset, "USDC approval");
    const deposit = callBySelector(transactions, CALL.deposit, phase.vault, "vault deposit");
    const vote = callBySelector(transactions, CALL.vote, phase.voting, "layer vote");
    invariant(
      transactionPosition(approve) < transactionPosition(deposit) &&
        transactionPosition(deposit) < transactionPosition(vote),
      "deposit-and-vote calls were mined out of order",
    );
    const amount = inputWord(approve.input, 1, "USDC approval");
    invariant(inputAddress(approve.input, 0, "USDC approval spender") === normalizeAddress(phase.vault), "approval spender is not the vault");
    invariant(amount > 0n && inputWord(deposit.input, 0, "vault deposit") === amount, "approval and deposit amounts differ");
    invariant(inputAddress(deposit.input, 1, "vault deposit receiver") === actor, "deposit receiver is not the smoke actor");
    const depositLog = requireLog(deposit, phase.vault, EVENT.deposit, "ERC4626 Deposit");
    invariant(topicAddress(depositLog, 1, "deposit sender") === actor, "deposit event sender mismatch");
    invariant(topicAddress(depositLog, 2, "deposit owner") === actor, "deposit event owner mismatch");
    invariant(logWord(depositLog, 0, "deposit assets") === amount, "deposit event assets mismatch");
    const shares = logWord(depositLog, 1, "deposit shares");
    invariant(shares > 0n && shares === resultA, "phase shares are not the shares emitted by Deposit");

    const voteEpoch = inputWord(vote.input, 0, "layer vote epoch");
    const voteLayer = inputWord(vote.input, 1, "layer vote layer");
    const voteBias = signed16(inputWord(vote.input, 2, "layer vote bias"), "layer vote bias");
    invariant(voteEpoch > 0n && voteEpoch < 1n << 64n && voteLayer < 5n && voteBias >= -10_000n && voteBias <= 10_000n, "layer vote calldata is out of bounds");
    const voteLog = requireLog(vote, phase.voting, EVENT.vote, "LayerVoteUpdated");
    invariant(topicUint(voteLog, 1, "vote epoch") === voteEpoch, "vote event epoch mismatch");
    invariant(topicAddress(voteLog, 2, "vote voter") === actor, "vote event voter mismatch");
    invariant(topicUint(voteLog, 3, "vote layer") === voteLayer, "vote event layer mismatch");
    invariant(logWord(voteLog, 2, "vote new-active") === 1n, "vote event did not activate a vote");
    invariant(signed16(logWord(voteLog, 3, "vote new bias"), "vote event new bias") === voteBias, "vote event bias mismatch");
    invariant(logWord(voteLog, 4, "vote power") > 0n, "vote event recorded zero stake power");
    resultLogs.push(depositLog, voteLog);
    derivedResultA = shares;
    invariant(resultB > 0n, "phase accounting totalAssets read was zero");
  } else if (phase.phase === "rebalance" && phase.operation === "start") {
    invariant(transactions.length === 1, "rebalance start broadcast must contain exactly one transaction");
    const start = callBySelector(transactions, CALL.start, phase.rebalancer, "rebalance start");
    const decodedPolicy = decodeRebalanceStart(start);
    const planned = requireLog(start, phase.rebalancer, EVENT.rebalancePlanned, "RebalancePlanned");
    const epoch = topicUint(planned, 1, "planned epoch");
    invariant(planned.topics.length === 3, "RebalancePlanned indexed fields are noncanonical");
    invariant(
      hash32(planned.topics[2], "planned plan hash") === decodedPolicy.planHash,
      "RebalancePlanned plan hash does not commit to the checked calldata",
    );
    invariant(normalizeHex(planned.data).length === 2 + 4 * 64, "RebalancePlanned data is noncanonical");
    invariant(logWord(planned, 0, "planned deadline") === BigInt(decodedPolicy.deadline), "planned deadline mismatch");
    invariant(logWord(planned, 1, "planned L1 block") > 0n, "planned L1 block is zero");
    invariant(logWord(planned, 2, "planned leg count") === 1n, "planned event did not record one leg");
    invariant(logWord(planned, 3, "planned cancellation count") === 0n, "planned event recorded cancellations");
    invariant(epoch > resultB, "planned epoch did not advance beyond the baseline completed epoch");
    invariant(resultA >= 1n && resultA <= 9n, "rebalance start phase result is not an active phase");
    resultLogs.push(planned);
    derivedResultA = epoch;
    derivedResultB = resultB;
    rebalancePolicy = { epoch: epoch.toString(), ...decodedPolicy };
  } else if (phase.phase === "rebalance" && phase.operation === "advance") {
    invariant(transactions.length === 1, "rebalance advance broadcast must contain exactly one transaction");
    const advance = callBySelector(transactions, CALL.advance, phase.rebalancer, "rebalance advance");
    invariant(normalizeHex(advance.input).length === 10 + 64, "rebalance advance calldata has trailing ABI data");
    invariant(inputWord(advance.input, 0, "rebalance advance budget") === 1n, "rebalance advance budget is not exactly one");
    const completed = advance.logs.filter(
      (log) =>
        !log.removed &&
        normalizeAddress(log.address) === normalizeAddress(phase.rebalancer) &&
        log.topics.length > 0 &&
        hash32(log.topics[0], "rebalance event signature") === EVENT.rebalanceCompleted,
    );
    if (completed.length > 0) {
      invariant(completed.length === 1, "terminal advance emitted multiple RebalanceCompleted events");
      const epoch = topicUint(completed[0], 1, "completed epoch");
      invariant(resultA === 11n && resultB === epoch, "terminal phase results do not match RebalanceCompleted");
      resultLogs.push(completed[0]);
      derivedResultA = 11n;
      derivedResultB = epoch;
    } else {
      invariant(resultA >= 1n && resultA <= 9n, "nonterminal advance did not report an active phase");
    }
  } else if (phase.phase === "request-withdrawal" && phase.operation === "request") {
    invariant(transactions.length === 1, "withdrawal request broadcast must contain exactly one transaction");
    const request = callBySelector(transactions, CALL.request, phase.vault, "withdrawal request");
    const shares = inputWord(request.input, 0, "withdrawal shares");
    invariant(shares > 0n && shares === resultB, "withdrawal shares do not match phase evidence");
    invariant(inputAddress(request.input, 1, "withdrawal receiver") === actor, "withdrawal receiver mismatch");
    invariant(inputAddress(request.input, 2, "withdrawal owner") === actor, "withdrawal owner mismatch");
    const requested = requireLog(request, phase.vault, EVENT.withdrawalRequested, "WithdrawalRequested");
    const requestId = topicUint(requested, 1, "withdrawal request ID");
    invariant(topicAddress(requested, 2, "withdrawal owner") === actor, "withdrawal event owner mismatch");
    invariant(topicAddress(requested, 3, "withdrawal receiver") === actor, "withdrawal event receiver mismatch");
    invariant(logWord(requested, 0, "withdrawal event shares") === shares, "withdrawal event shares mismatch");
    invariant(requestId === resultA, "withdrawal request ID does not match its event");
    resultLogs.push(requested);
    derivedResultA = requestId;
    derivedResultB = shares;
  } else if (phase.phase === "claim" && phase.operation === "claim") {
    invariant(transactions.length === 1, "withdrawal claim broadcast must contain exactly one transaction");
    const claim = callBySelector(transactions, CALL.claim, phase.vault, "withdrawal claim");
    const requestId = inputWord(claim.input, 0, "claim request ID");
    const claimed = requireLog(claim, phase.vault, EVENT.withdrawalClaimed, "WithdrawalClaimed");
    invariant(topicUint(claimed, 1, "claimed request ID") === requestId, "claim event request ID mismatch");
    invariant(topicAddress(claimed, 2, "claim receiver") === actor, "claim receiver mismatch");
    const assets = logWord(claimed, 0, "claimed assets");
    invariant(assets > 0n && resultA === requestId && resultB === assets, "claim phase results do not match WithdrawalClaimed");
    resultLogs.push(claimed);
    derivedResultA = requestId;
    derivedResultB = assets;
  } else {
    throw new DeploymentError(`unsupported transaction-bearing smoke phase ${phase.phase}:${phase.operation}`);
  }

  return {
    transactionHashes: transactions.map((transaction) => transaction.hash),
    resultLogs: resultLogs.map(archiveLog),
    derivedResultA: derivedResultA.toString(),
    derivedResultB: derivedResultB.toString(),
    ...(rebalancePolicy ? { rebalancePolicy } : {}),
  };
}

function parseArguments(argv: string[]): Arguments {
  const result: Arguments = { phases: [], broadcasts: [], activationRequest: "", activation: "" };
  for (let i = 0; i < argv.length; ++i) {
    const arg = argv[i];
    if (arg === "--phase") result.phases.push(argv[++i] ?? "");
    else if (arg === "--broadcast") result.broadcasts.push(argv[++i] ?? "");
    else if (arg === "--activation-request") result.activationRequest = argv[++i] ?? "";
    else if (arg === "--activation") result.activation = argv[++i] ?? "";
    else if (arg === "--out") result.out = argv[++i];
    else throw new DeploymentError(`unknown argument ${arg}`);
  }
  invariant(result.phases.length >= 5, "at least five phase evidence files are required");
  invariant(result.phases.every(Boolean), "--phase requires a path");
  invariant(result.broadcasts.length > 0, "at least one immutable --broadcast is required");
  invariant(result.broadcasts.every(Boolean), "--broadcast requires a path");
  invariant(result.activation, "--activation active evidence is required");
  invariant(result.activationRequest, "--activation-request inactive evidence is required");
  invariant(result.phases.length === result.broadcasts.length, "each phase must be paired positionally with one immutable broadcast");
  return result;
}

async function run(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  const inputs = await Promise.all(
    args.phases.map(async (path) => {
      const checkedPath = checkedPhasePath(path);
      return {
        path: checkedPath,
        evidence: await loadJson<PhaseEvidence>(checkedPath),
        sourceEvidenceSha256: await sha256File(checkedPath),
      };
    }),
  );
  const phases = inputs.map(({ evidence }) => evidence);
  const first = phases[0];
  invariant(first, "phase evidence is empty");
  const vault = normalizeAddress(first.vault, "smoke vault");
  const voting = normalizeAddress(first.voting, "smoke voting contract");
  const rebalancer = normalizeAddress(first.rebalancer, "smoke rebalancer");
  invariant(rebalancer === vault, "the integrated smoke rebalancer must be the deployed vault");

  for (const entry of phases) {
    validateExactPhase(entry);
    invariant(entry.schemaVersion === 1 && entry.passed, "a smoke phase did not pass");
    invariant(entry.network === "hyperevm-testnet" && entry.chainId === 998, "smoke phase is not testnet evidence");
    invariant(normalizeAddress(entry.vault, "smoke vault") === vault, "smoke phases target different vaults");
    normalizeAddress(entry.actor, "smoke actor");
    invariant(normalizeAddress(entry.voting, "smoke voting contract") === voting, "smoke phases use different voting contracts");
    invariant(
      normalizeAddress(entry.rebalancer, "smoke rebalancer") === rebalancer,
      "smoke phases use different rebalancers",
    );
    uintString(entry.resultA, "smoke resultA");
    uintString(entry.resultB, "smoke resultB");
    invariant(
      ["deposit-vote", "rebalance", "request-withdrawal", "claim"].includes(entry.phase),
      `unknown smoke phase ${entry.phase}`,
    );
    invariant(entry.transactionSent, "aggregation requires the original transaction-bearing phase evidence");
  }
  invariant(
    phases[0].phase === "deposit-vote" && phases[0].operation === "deposit-and-vote" &&
      phases[1].phase === "rebalance" && phases[1].operation === "start" &&
      phases.slice(2, -2).length > 0 &&
      phases.slice(2, -2).every((entry) => entry.phase === "rebalance" && entry.operation === "advance") &&
      phases.at(-2)?.phase === "request-withdrawal" && phases.at(-2)?.operation === "request" &&
      phases.at(-1)?.phase === "claim" && phases.at(-1)?.operation === "claim",
    "smoke inputs must be ordered deposit/vote, start, one or more advances, request, then claim",
  );
  invariant(
    normalizeAddress(phases.at(-2)!.actor, "withdrawal request actor") ===
      normalizeAddress(phases.at(-1)!.actor, "withdrawal claim actor"),
    "withdrawal request and claim must use the same actor",
  );

  const broadcastPaths = args.broadcasts.map(checkedBroadcastPath);
  invariant(new Set(broadcastPaths).size === broadcastPaths.length, "the same smoke broadcast was supplied twice");
  const activationPath = checkedPhasePath(args.activation);
  const activationRequestPath = checkedPhasePath(args.activationRequest);
  const [
    broadcasts,
    sourceBroadcastSha256s,
    manifest,
    activationRequest,
    activation,
    activationRequestEvidenceSha256,
    activationEvidenceSha256,
    networkManifestSha256,
  ] = await Promise.all([
    Promise.all(broadcastPaths.map((path) => loadJson<FoundryBroadcast>(path))),
    Promise.all(broadcastPaths.map((path) => sha256File(path))),
    loadJson<TestnetManifest>(resolve(contractsDir, "config/networks/hyperevm-testnet.json")),
    loadJson<unknown>(activationRequestPath),
    loadJson<ActivationEvidence>(activationPath),
    sha256File(activationRequestPath),
    sha256File(activationPath),
    sha256File(resolve(contractsDir, "config/networks/hyperevm-testnet.json")),
  ]);
  invariant(
    activation.network === "hyperevm-testnet" &&
      activation.chainId === 998 &&
      activation.active === true &&
      normalizeAddress(activation.vault, "activation vault") === vault &&
      Number.isSafeInteger(activation.observedEvmBlockNumber) &&
      activation.observedEvmBlockNumber > 0,
    "active HyperCore evidence does not match the smoke release",
  );
  invariant(new Set(sourceBroadcastSha256s).size === sourceBroadcastSha256s.length, "duplicate smoke broadcast contents");
  const transactionsByRun = broadcasts.map((entry) => {
    invariant(Array.isArray(entry.transactions) && Array.isArray(entry.receipts), "malformed smoke broadcast");
    invariant(entry.transactions.length > 0, "transaction-bearing smoke phase has an empty broadcast");
    invariant((entry.pending ?? []).length === 0, "smoke broadcast has pending transactions");
    invariant(entry.receipts.length === entry.transactions.length, "smoke broadcast receipt count mismatch");
    return entry.transactions;
  });
  const transactions = transactionsByRun.flat();
  const receipts = broadcasts.flatMap((entry) => entry.receipts);
  const receiptByHash = new Map(receipts.map((receipt) => [hash32(receipt.transactionHash, "smoke receipt hash"), receipt]));
  invariant(receiptByHash.size === receipts.length, "smoke broadcasts contain duplicate receipts");
  const transactionHashes = transactions.map(transactionHash);
  invariant(new Set(transactionHashes).size === transactionHashes.length, "smoke broadcasts contain duplicate transactions");
  invariant(transactions.length >= 7, "smoke broadcasts contain too few lifecycle transactions");
  const actors = new Set(phases.map((phase) => normalizeAddress(phase.actor, "smoke actor")));
  for (const entry of transactions) {
    invariant(actors.has(normalizeAddress(entry.transaction.from, "smoke transaction sender")), "unknown smoke sender");
    if (entry.transaction.chainId !== undefined) {
      invariant(asQuantity(entry.transaction.chainId, "smoke transaction chain ID") === 998n, "wrong smoke chain ID");
    }
    invariant(receiptByHash.has(transactionHash(entry)), "smoke transaction has no receipt");
  }
  const accountingAsset = normalizeAddress(manifest.usdc.address, "checked testnet USDC");

  invariant(manifest.network.chainId === 998, "checked smoke manifest has the wrong chain ID");
  const rpcUrl = requireCheckedRpcUrl(manifest.network.rpcUrl, process.env.CAKE_RPC_URL);
  invariant(Number(quantity(await rpc<string>(rpcUrl, "eth_chainId", []), "smoke RPC chain ID")) === 998, "smoke RPC is on the wrong chain");
  await verifyArchivedActivationPair({
    network: "hyperevm-testnet",
    vault,
    inactive: activationRequest,
    active: activation,
    inactiveSha256: activationRequestEvidenceSha256,
    expectedManifestSha256: networkManifestSha256,
    rpcUrl,
  });
  const verifiedRuns = await Promise.all(
    transactionsByRun.map((run) =>
      Promise.all(run.map((entry) => verifySmokeTransaction(rpcUrl, entry, receiptByHash.get(transactionHash(entry))!))),
    ),
  );
  const verifiedTransactions = verifiedRuns.flat();
  for (const run of verifiedRuns) {
    for (let index = 1; index < run.length; ++index) {
      invariant(transactionPosition(run[index - 1]) < transactionPosition(run[index]), "a smoke phase was mined out of nonce order");
    }
  }
  for (let index = 1; index < verifiedRuns.length; ++index) {
    const previousMaximum = verifiedRuns[index - 1]
      .map(transactionPosition)
      .reduce((maximum, value) => (value > maximum ? value : maximum));
    const currentMinimum = verifiedRuns[index]
      .map(transactionPosition)
      .reduce((minimum, value) => (value < minimum ? value : minimum));
    invariant(
      previousMaximum < currentMinimum,
      "smoke broadcasts were not mined in the supplied lifecycle order",
    );
  }
  invariant(
    verifiedTransactions.every((transaction) => BigInt(transaction.blockNumber) > BigInt(activation.observedEvmBlockNumber)),
    "smoke transaction predates the verified HyperCore activation observation",
  );
  const bindings = phases.map((phase, index) => bindPhase(phase, verifiedRuns[index], accountingAsset));
  invariant(bindings[1].rebalancePolicy, "rebalance start did not produce decoded policy evidence");
  const terminalBindings = bindings.slice(2, -2).filter((binding) =>
    binding.resultLogs.some((log) => log.topics[0] === EVENT.rebalanceCompleted),
  );
  invariant(terminalBindings.length === 1, "exactly one supplied advance must emit RebalanceCompleted");
  const plannedEpoch = BigInt(bindings[1].derivedResultA);
  const completedEpoch = BigInt(terminalBindings[0].derivedResultB);
  invariant(plannedEpoch === completedEpoch, "completed rebalance epoch does not match the tested RebalancePlanned epoch");
  const requestId = BigInt(bindings.at(-2)!.derivedResultA);
  invariant(BigInt(bindings.at(-1)!.derivedResultA) === requestId, "claim does not consume the request created by this smoke run");

  const [accountingReads, rebalanceStateReads, reviewedVoting] = await Promise.all([
    collectAccountingReads(rpcUrl, vault, phases[0], verifiedRuns[0]),
    collectRebalanceStateReads(rpcUrl, rebalancer, phases, verifiedRuns),
    rebuildReviewedCrowdVoting(vault),
  ]);

  const [vaultCode, votingCode, rebalancerCode] = await Promise.all([
    rpc<string>(rpcUrl, "eth_getCode", [vault, "latest"]),
    rpc<string>(rpcUrl, "eth_getCode", [voting, "latest"]),
    rpc<string>(rpcUrl, "eth_getCode", [rebalancer, "latest"]),
  ]);
  invariant([vaultCode, votingCode, rebalancerCode].every((code) => normalizeHex(code) !== "0x"), "a smoke target has no code");
  invariant(
    normalizeHex(votingCode) === reviewedVoting.expectedRuntimeCode,
    "deployed voting runtime is not the force-rebuilt reviewed CrowdVoting linked to this vault",
  );
  const shareTokenWord = await uintCallAtBlock(rpcUrl, voting, selector("SHARE_TOKEN()"), "latest", "CrowdVoting SHARE_TOKEN");
  invariant(shareTokenWord < 1n << 160n, "CrowdVoting SHARE_TOKEN returned a noncanonical address");
  invariant(
    normalizeAddress(`0x${shareTokenWord.toString(16).padStart(40, "0")}`) === vault,
    "CrowdVoting SHARE_TOKEN is not the deployed vault",
  );

  const evidence = {
    schemaVersion: 2,
    network: "hyperevm-testnet",
    chainId: 998,
    vault,
    voting,
    rebalancer,
    runtimeCodeHashes: {
      vault: keccakHex(vaultCode),
      voting: keccakHex(votingCode),
      rebalancer: keccakHex(rebalancerCode),
    },
    reviewedVoting: {
      artifact: reviewedVoting.artifact,
      buildArtifactSha256: reviewedVoting.buildArtifactSha256,
      shareToken: reviewedVoting.shareToken,
      runtimeCodeHash: reviewedVoting.expectedRuntimeCodeHash,
    },
    rebalancePolicy: bindings[1].rebalancePolicy,
    stateReads: {
      accounting: accountingReads,
      rebalance: rebalanceStateReads,
    },
    passed: true,
    completedAt: new Date().toISOString(),
    activationRequestEvidenceSha256,
    activationEvidenceSha256,
    activationObservedEvmBlock: activation.observedEvmBlockNumber,
    sourceBroadcastSha256s,
    transactions: verifiedTransactions.map(({ logs: _logs, blockTimestamp: _blockTimestamp, ...transaction }) => transaction),
    phases: inputs.map(({ evidence: entry, sourceEvidenceSha256 }, index) => ({
      schemaVersion: 1,
      network: entry.network,
      chainId: entry.chainId,
      vault: normalizeAddress(entry.vault),
      actor: normalizeAddress(entry.actor),
      voting: normalizeAddress(entry.voting),
      rebalancer: normalizeAddress(entry.rebalancer),
      phase: entry.phase,
      operation: entry.operation,
      transactionSent: entry.transactionSent,
      resultA: uintString(entry.resultA, "smoke resultA"),
      resultB: uintString(entry.resultB, "smoke resultB"),
      passed: entry.passed,
      sourceEvidenceSha256,
      sourceBroadcastSha256: sourceBroadcastSha256s[index],
      transactionHashes: bindings[index].transactionHashes,
      observedBlockNumber: verifiedRuns[index].at(-1)!.blockNumber,
      observedBlockHash: verifiedRuns[index].at(-1)!.blockHash,
      resultLogs: bindings[index].resultLogs,
      derivedResultA: bindings[index].derivedResultA,
      derivedResultB: bindings[index].derivedResultB,
    })),
  };
  rejectSecretLikeKeys(evidence);

  const outputPath = resolve(
    args.out ?? resolve(contractsDir, `deployments/staging/hyperevm-testnet-${vault}-smoke.json`),
  );
  invariant(outputPath.startsWith(`${stagingDirectory}/`), "smoke evidence output must remain inside deployments/staging/");
  await mkdir(dirname(outputPath), { recursive: true });
  try {
    await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, { flag: "wx", mode: 0o644 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new DeploymentError(`refusing to overwrite smoke evidence ${outputPath}`);
    }
    throw error;
  }
  process.stdout.write(`smoke evidence finalized: ${outputPath}\n`);
}

if (import.meta.main) {
  try {
    await run();
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown smoke finalization failure";
    process.stderr.write(`smoke finalization failed: ${message}\n`);
    process.exit(1);
  }
}
