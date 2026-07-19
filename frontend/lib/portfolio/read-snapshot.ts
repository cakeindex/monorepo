import {
  decodeFunctionResult,
  encodeFunctionData,
  multicall3Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import type { DeploymentManifest } from "@/lib/contracts/deployments";
import {
  cakeRewardsAbi,
  cakeVaultAbi,
} from "@/lib/contracts/generated";
import {
  decodeAccountMarginSummaryRead,
  decodeL1BlockNumberRead,
  decodeOraclePriceRead,
  decodePositionRead,
  encodeAccountMarginSummaryRead,
  encodeOraclePriceRead,
  encodePositionRead,
  HYPERCORE_READ_PRECOMPILES,
} from "@/lib/contracts/hypercore";

import { validateAssetRegistry } from "./registry";
import {
  failed,
  ready,
  unavailable,
  unsupported,
  type AssetDefinition,
  type AssetPosition,
  type Datum,
  type FixedPoint,
  type HistoricalMetrics,
  type HistoricalMetricsReader,
  type PortfolioSnapshot,
  type SnapshotIssue,
} from "./types";

const multicallMetadataAbi = [
  {
    type: "function",
    name: "getBlockNumber",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "blockNumber", type: "uint256" }],
  },
  {
    type: "function",
    name: "getCurrentBlockTimestamp",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "timestamp", type: "uint256" }],
  },
  {
    type: "function",
    name: "getLastBlockHash",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "blockHash", type: "bytes32" }],
  },
  {
    type: "function",
    name: "getEthBalance",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "balance", type: "uint256" }],
  },
] as const;

export type AtomicCall = {
  target: Address;
  allowFailure: boolean;
  callData: Hex;
};

export type AtomicReadRequest = {
  multicallAddress: Address;
  blockTag: "latest";
  calls: readonly AtomicCall[];
  labels: readonly string[];
};

export type AtomicCallResult = {
  success: boolean;
  returnData: Hex;
};

export type AtomicCallExecutor = (
  request: AtomicReadRequest,
) => Promise<readonly AtomicCallResult[]>;

type Decoder = (data: Hex) => unknown;

type ReadDescriptor = AtomicCall & {
  label: string;
  decode: Decoder;
};

type ResolvedRead =
  | { status: "ready"; value: unknown }
  | { status: "error"; reason: string };

function pow10(decimals: number): bigint {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new Error(`Invalid token decimals: ${decimals}`);
  }
  return BigInt(10) ** BigInt(decimals);
}

function decodeMetadata(
  functionName:
    | "getBlockNumber"
    | "getCurrentBlockTimestamp"
    | "getLastBlockHash"
    | "getEthBalance",
  data: Hex,
) {
  return decodeFunctionResult({
    abi: multicallMetadataAbi,
    functionName,
    data,
  });
}

function makeReadPlan(input: {
  account: Address;
  deployment: DeploymentManifest;
  assets: readonly AssetDefinition[];
}): ReadDescriptor[] {
  const { account, deployment, assets } = input;
  const vault = deployment.contracts.vault;
  if (vault === null) {
    throw new Error("Cannot construct a read plan without a vault deployment");
  }
  const multicallAddress = deployment.infrastructure.multicall3.address;
  const reads: ReadDescriptor[] = [
    {
      label: "meta.blockNumber",
      target: multicallAddress,
      allowFailure: false,
      callData: encodeFunctionData({
        abi: multicallMetadataAbi,
        functionName: "getBlockNumber",
      }),
      decode: (data) => decodeMetadata("getBlockNumber", data),
    },
    {
      label: "meta.blockTimestamp",
      target: multicallAddress,
      allowFailure: false,
      callData: encodeFunctionData({
        abi: multicallMetadataAbi,
        functionName: "getCurrentBlockTimestamp",
      }),
      decode: (data) => decodeMetadata("getCurrentBlockTimestamp", data),
    },
    {
      label: "meta.parentBlockHash",
      target: multicallAddress,
      allowFailure: false,
      callData: encodeFunctionData({
        abi: multicallMetadataAbi,
        functionName: "getLastBlockHash",
      }),
      decode: (data) => decodeMetadata("getLastBlockHash", data),
    },
    {
      label: "meta.hyperCoreBlockNumber",
      target: HYPERCORE_READ_PRECOMPILES.l1BlockNumber,
      allowFailure: false,
      callData: "0x",
      decode: decodeL1BlockNumberRead,
    },
    {
      label: "owner.nativeBalance",
      target: multicallAddress,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: multicallMetadataAbi,
        functionName: "getEthBalance",
        args: [account],
      }),
      decode: (data) => decodeMetadata("getEthBalance", data),
    },
    {
      label: "vault.totalAssets",
      target: vault.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeVaultAbi,
        functionName: "totalAssets",
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeVaultAbi,
          functionName: "totalAssets",
          data,
        }),
    },
    {
      label: "vault.totalSupply",
      target: vault.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeVaultAbi,
        functionName: "totalSupply",
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeVaultAbi,
          functionName: "totalSupply",
          data,
        }),
    },
    {
      label: "owner.shares",
      target: vault.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeVaultAbi,
        functionName: "balanceOf",
        args: [account],
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeVaultAbi,
          functionName: "balanceOf",
          data,
        }),
    },
    {
      label: "vault.indexValue",
      target: vault.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeVaultAbi,
        functionName: "convertToAssets",
        args: [pow10(vault.shareDecimals)],
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeVaultAbi,
          functionName: "convertToAssets",
          data,
        }),
    },
    {
      label: "owner.underlyingBalance",
      target: vault.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeVaultAbi,
        functionName: "maxWithdraw",
        args: [account],
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeVaultAbi,
          functionName: "maxWithdraw",
          data,
        }),
    },
    {
      label: "vault.paused",
      target: vault.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeVaultAbi,
        functionName: "paused",
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeVaultAbi,
          functionName: "paused",
          data,
        }),
    },
    {
      label: "hypercore.marginSummary",
      target: HYPERCORE_READ_PRECOMPILES.accountMarginSummary,
      allowFailure: true,
      callData: encodeAccountMarginSummaryRead(
        vault.perpDexIndex,
        vault.hyperCoreAccount,
      ),
      decode: decodeAccountMarginSummaryRead,
    },
  ];

  if (deployment.contracts.rewards !== null) {
    const rewards = deployment.contracts.rewards;
    reads.push({
      label: "owner.rewards",
      target: rewards.address,
      allowFailure: true,
      callData: encodeFunctionData({
        abi: cakeRewardsAbi,
        functionName: "earned",
        args: [account],
      }),
      decode: (data) =>
        decodeFunctionResult({
          abi: cakeRewardsAbi,
          functionName: "earned",
          data,
        }),
    });
  }

  for (const asset of assets) {
    if (asset.marketId === null || asset.sizeDecimals === null) continue;
    reads.push(
      {
        label: `position.${asset.id}`,
        target: HYPERCORE_READ_PRECOMPILES.position,
        allowFailure: true,
        callData: encodePositionRead(vault.hyperCoreAccount, asset.marketId),
        decode: decodePositionRead,
      },
      {
        label: `oracle.${asset.id}`,
        target: HYPERCORE_READ_PRECOMPILES.oraclePrice,
        allowFailure: true,
        callData: encodeOraclePriceRead(asset.marketId),
        decode: decodeOraclePriceRead,
      },
    );
  }

  return reads;
}

export function createViemAtomicCallExecutor(
  client: PublicClient,
): AtomicCallExecutor {
  return async (request) => {
    // The official HyperEVM RPC supports eth_call only at latest. The request
    // type deliberately exposes no blockNumber, and this must stay one call.
    const data = encodeFunctionData({
      abi: multicall3Abi,
      functionName: "aggregate3",
      args: [request.calls],
    });
    const response = await client.call({
      to: request.multicallAddress,
      data,
      gas: BigInt(2_000_000),
      blockTag: request.blockTag,
      batch: false,
    });
    if (!response.data) throw new Error("Multicall3 returned no data");
    return decodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      data: response.data,
    });
  };
}

function resolveReads(
  descriptors: readonly ReadDescriptor[],
  results: readonly AtomicCallResult[],
): { values: Map<string, ResolvedRead>; issues: SnapshotIssue[] } {
  if (results.length !== descriptors.length) {
    throw new Error(
      `Multicall response length mismatch: expected ${descriptors.length}, received ${results.length}`,
    );
  }

  const values = new Map<string, ResolvedRead>();
  const issues: SnapshotIssue[] = [];
  descriptors.forEach((descriptor, index) => {
    const result = results[index];
    if (!result.success) {
      const reason = `The ${descriptor.label} read reverted`;
      values.set(descriptor.label, { status: "error", reason });
      issues.push({
        field: descriptor.label,
        code: "call_failed",
        message: reason,
      });
      return;
    }
    try {
      values.set(descriptor.label, {
        status: "ready",
        value: descriptor.decode(result.returnData),
      });
    } catch {
      const reason = `The ${descriptor.label} response could not be decoded`;
      values.set(descriptor.label, { status: "error", reason });
      issues.push({
        field: descriptor.label,
        code: "call_failed",
        message: reason,
      });
    }
  });
  return { values, issues };
}

function requiredValue<T>(values: Map<string, ResolvedRead>, key: string): T {
  const result = values.get(key);
  if (!result || result.status !== "ready") {
    throw new Error(`Atomic snapshot is missing required metadata: ${key}`);
  }
  return result.value as T;
}

function datumValue<T>(
  values: Map<string, ResolvedRead>,
  key: string,
  map: (value: unknown) => T,
): Datum<T> {
  const result = values.get(key);
  if (!result) return unavailable(`No ${key} read was configured`);
  if (result.status === "error") return failed(result.reason);
  try {
    return ready(map(result.value));
  } catch {
    return failed(`The ${key} value was invalid`);
  }
}

function asBigInt(value: unknown): bigint {
  if (typeof value !== "bigint") throw new Error("Expected bigint");
  return value;
}

function computeOwnership(
  shares: Datum<FixedPoint>,
  totalSupply: Datum<bigint>,
): Datum<bigint> {
  if (shares.status !== "ready") return shares;
  if (totalSupply.status !== "ready") return totalSupply;
  if (totalSupply.value === BigInt(0)) {
    return shares.value.value === BigInt(0)
      ? ready(BigInt(0))
      : unavailable("Ownership is undefined while total supply is zero");
  }
  return ready((shares.value.value * BigInt(10_000)) / totalSupply.value);
}

function positionFromReads(input: {
  asset: AssetDefinition;
  values: Map<string, ResolvedRead>;
  accountValue: bigint | null;
}): AssetPosition {
  const { asset, values, accountValue } = input;
  if (asset.marketId === null || asset.sizeDecimals === null) {
    const reason = "Canonical registry metadata has not been published";
    return {
      ...asset,
      currentSize: unavailable(reason),
      targetBps: unavailable(reason),
      portfolioBps: unavailable(reason),
      leverageBps: unavailable(reason),
      isIsolated: unavailable(reason),
    };
  }

  const position = datumValue(
    values,
    `position.${asset.id}`,
    (value) =>
      value as ReturnType<typeof decodePositionRead>,
  );
  const oracle = datumValue(values, `oracle.${asset.id}`, asBigInt);

  const currentSize: Datum<FixedPoint> =
    position.status === "ready"
      ? ready({ value: position.value.szi, decimals: asset.sizeDecimals })
      : position;
  const leverageBps: Datum<bigint> =
    position.status === "ready"
      ? ready(BigInt(position.value.leverage) * BigInt(10_000))
      : position;
  const isIsolated: Datum<boolean> =
    position.status === "ready" ? ready(position.value.isIsolated) : position;

  let portfolioBps: Datum<bigint>;
  if (position.status !== "ready") portfolioBps = position;
  else if (oracle.status !== "ready") portfolioBps = oracle;
  else if (accountValue === null || accountValue <= BigInt(0)) {
    portfolioBps = unavailable("Portfolio percentage requires positive equity");
  } else {
    // HyperCore position size and oracle price scales cancel to 1e6 USD;
    // accountValue is also 1e6 USD, so this ratio remains exact bigint math.
    portfolioBps = ready(
      (position.value.szi * oracle.value * BigInt(10_000)) / accountValue,
    );
  }

  return {
    ...asset,
    currentSize,
    targetBps: unavailable("Target allocations require the governance snapshot source"),
    portfolioBps,
    leverageBps,
    isIsolated,
  };
}

function mergeHistorical(
  snapshot: PortfolioSnapshot,
  history: HistoricalMetrics,
): PortfolioSnapshot {
  const issues = [...snapshot.issues];
  let positions = snapshot.positions;
  let votes = history.votes;
  let rebalance = history.rebalance;

  if (
    history.currentEvmBlockNumber !== null &&
    history.currentEvmBlockNumber === snapshot.meta.blockNumber
  ) {
    positions = positions.map((position) => ({
      ...position,
      targetBps: history.targets.has(position.id)
        ? ready(history.targets.get(position.id) as bigint)
        : unavailable("No target was returned for this asset"),
    }));
  } else if (history.currentEvmBlockNumber !== null) {
    const reason =
      "Governance state was not merged because its block does not match the atomic chain snapshot";
    votes = unavailable(reason);
    rebalance = unavailable(reason);
    issues.push({
      field: "governance",
      code: "snapshot_mismatch",
      message: reason,
    });
  }

  return {
    ...snapshot,
    vault: {
      ...snapshot.vault,
      change24h: history.change24h,
      feeApy: history.feeApy,
    },
    owner: { ...snapshot.owner, votes },
    positions,
    rebalance,
    issues,
  };
}

export async function readPortfolioSnapshot(input: {
  account: Address;
  deployment: DeploymentManifest;
  assets: readonly AssetDefinition[];
  execute: AtomicCallExecutor;
  history?: HistoricalMetricsReader;
  signal?: AbortSignal;
  now?: () => number;
}): Promise<PortfolioSnapshot> {
  const { account, deployment, execute, history, signal } = input;
  if (deployment.status !== "deployed" || deployment.contracts.vault === null) {
    throw new Error(`CAKE ${deployment.release} is not deployed on chain ${deployment.chainId}`);
  }
  const assets = validateAssetRegistry(input.assets);
  const descriptors = makeReadPlan({ account, deployment, assets });
  const historyPromise = history
    ?.read({
      account,
      chainId: deployment.chainId,
      signal,
    })
    .then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );

  const results = await execute({
    multicallAddress: deployment.infrastructure.multicall3.address,
    blockTag: "latest",
    calls: descriptors.map(({ target, allowFailure, callData }) => ({
      target,
      allowFailure,
      callData,
    })),
    labels: descriptors.map(({ label }) => label),
  });
  const { values, issues } = resolveReads(descriptors, results);
  const vault = deployment.contracts.vault;

  const blockNumber = requiredValue<bigint>(values, "meta.blockNumber");
  const hyperCoreBlockNumber = requiredValue<bigint>(
    values,
    "meta.hyperCoreBlockNumber",
  );
  const blockTimestampRaw = requiredValue<bigint>(values, "meta.blockTimestamp");
  if (blockTimestampRaw > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("Block timestamp is outside the safe date range");
  }
  const blockTimestamp = Number(blockTimestampRaw);
  const parentBlockHash = requiredValue<Hex>(values, "meta.parentBlockHash");

  const totalAssets = datumValue(values, "vault.totalAssets", (value) => ({
    value: asBigInt(value),
    decimals: vault.assetDecimals,
  }));
  const totalSupply = datumValue(values, "vault.totalSupply", asBigInt);
  const shares = datumValue(values, "owner.shares", (value) => ({
    value: asBigInt(value),
    decimals: vault.shareDecimals,
  }));
  const margin = datumValue(
    values,
    "hypercore.marginSummary",
    (value) => value as ReturnType<typeof decodeAccountMarginSummaryRead>,
  );
  const accountValue = margin.status === "ready" ? margin.value.accountValue : null;

  let rewards: PortfolioSnapshot["owner"]["rewards"];
  if (deployment.contracts.rewards === null) {
    rewards = unsupported("No rewards contract is configured for this deployment");
  } else {
    const rewardContract = deployment.contracts.rewards;
    rewards = datumValue(values, "owner.rewards", (value) => [
      {
        symbol: rewardContract.tokenSymbol,
        amount: {
          value: asBigInt(value),
          decimals: rewardContract.tokenDecimals,
        },
      },
    ]);
  }

  let snapshot: PortfolioSnapshot = {
    meta: {
      chainId: deployment.chainId,
      deploymentRelease: deployment.release,
      blockNumber,
      hyperCoreBlockNumber,
      blockTimestamp,
      parentBlockHash,
      fetchedAt: input.now?.() ?? Date.now(),
      consistency: "atomic-latest",
      rpcHistoricalState: false,
    },
    account,
    vault: {
      assetSymbol: vault.assetSymbol,
      shareSymbol: vault.shareSymbol,
      equity: totalAssets,
      indexValue: datumValue(values, "vault.indexValue", (value) => ({
        value: asBigInt(value),
        decimals: vault.assetDecimals,
      })),
      change24h: unsupported(
        "24h change requires the deployment's documented indexer; the default RPC has no historical state",
      ),
      feeApy: unsupported(
        "Fee APY requires indexed fee and equity observations with a published methodology",
      ),
      paused: datumValue(values, "vault.paused", (value) => {
        if (typeof value !== "boolean") throw new Error("Expected boolean");
        return value;
      }),
    },
    owner: {
      nativeBalance: datumValue(values, "owner.nativeBalance", (value) => ({
        value: asBigInt(value),
        decimals: 18,
      })),
      shares,
      underlyingBalance: datumValue(
        values,
        "owner.underlyingBalance",
        (value) => ({
          value: asBigInt(value),
          decimals: vault.assetDecimals,
        }),
      ),
      ownershipBps: computeOwnership(shares, totalSupply),
      rewards,
      votes: unsupported("No block-aligned governance snapshot source is configured"),
    },
    positions: assets.map((asset) =>
      positionFromReads({ asset, values, accountValue }),
    ),
    rebalance: unsupported("No block-aligned rebalance snapshot source is configured"),
    issues,
  };

  if (historyPromise) {
    const historyResult = await historyPromise;
    if (historyResult.ok) {
      snapshot = mergeHistorical(snapshot, historyResult.value);
    } else {
      const error = historyResult.error;
      snapshot.issues.push({
        field: "history",
        code: "source_failed",
        message:
          error instanceof Error
            ? error.message
            : "Historical metrics provider failed",
      });
    }
  }

  return snapshot;
}
