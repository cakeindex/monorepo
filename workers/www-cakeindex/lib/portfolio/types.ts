import type { Address, Hex } from "viem";

export const LAYERS = [
  "models",
  "infrastructure",
  "tooling",
  "applications",
  "services",
] as const;

export type LayerId = (typeof LAYERS)[number];

export type FixedPoint = {
  value: bigint;
  decimals: number;
};

export type Datum<T> =
  | { status: "ready"; value: T }
  | { status: "unavailable"; reason: string }
  | { status: "unsupported"; reason: string }
  | { status: "error"; reason: string };

export const ready = <T>(value: T): Datum<T> => ({ status: "ready", value });
export const unavailable = <T>(reason: string): Datum<T> => ({
  status: "unavailable",
  reason,
});
export const unsupported = <T>(reason: string): Datum<T> => ({
  status: "unsupported",
  reason,
});
export const failed = <T>(reason: string): Datum<T> => ({
  status: "error",
  reason,
});

export type AssetDefinition = {
  slot: number;
  id: string;
  name: string | null;
  symbol: string | null;
  layer: LayerId | null;
  marketId: number | null;
  sizeDecimals: number | null;
};

export type AssetPosition = AssetDefinition & {
  currentSize: Datum<FixedPoint>;
  targetBps: Datum<bigint>;
  portfolioBps: Datum<bigint>;
  leverageBps: Datum<bigint>;
  isIsolated: Datum<boolean>;
};

export type HistoricalRate = {
  bps: bigint;
  source: string;
  sourceUrl: string;
  asOf: number;
  windowStartedAt: number;
  methodology: string;
};

export type RewardBalance = {
  symbol: string;
  amount: FixedPoint;
};

export type VoteSummary = {
  votingPower: FixedPoint;
  activeVotes: number;
  lastVoteAt: number | null;
};

export type RebalanceState = {
  phase: "idle" | "voting" | "queued" | "executing" | "cooldown";
  progressBps: bigint;
  startedAt: number | null;
  executableAt: number | null;
  completedAt: number | null;
};

export type SnapshotIssue = {
  field: string;
  code: "call_failed" | "source_failed" | "source_stale" | "snapshot_mismatch";
  message: string;
};

export type SnapshotMeta = {
  chainId: number;
  deploymentRelease: string;
  blockNumber: bigint;
  hyperCoreBlockNumber: bigint;
  blockTimestamp: number;
  parentBlockHash: Hex | null;
  fetchedAt: number;
  consistency: "atomic-latest";
  rpcHistoricalState: false;
};

export type PortfolioSnapshot = {
  meta: SnapshotMeta;
  account: Address;
  vault: {
    assetSymbol: string;
    shareSymbol: string;
    equity: Datum<FixedPoint>;
    indexValue: Datum<FixedPoint>;
    change24h: Datum<HistoricalRate>;
    feeApy: Datum<HistoricalRate>;
    paused: Datum<boolean>;
  };
  owner: {
    nativeBalance: Datum<FixedPoint>;
    shares: Datum<FixedPoint>;
    underlyingBalance: Datum<FixedPoint>;
    ownershipBps: Datum<bigint>;
    rewards: Datum<RewardBalance[]>;
    votes: Datum<VoteSummary>;
  };
  positions: AssetPosition[];
  rebalance: Datum<RebalanceState>;
  issues: SnapshotIssue[];
};

export type HistoricalMetrics = {
  change24h: Datum<HistoricalRate>;
  feeApy: Datum<HistoricalRate>;
  targets: ReadonlyMap<string, bigint>;
  votes: Datum<VoteSummary>;
  rebalance: Datum<RebalanceState>;
  currentEvmBlockNumber: bigint | null;
};

export interface HistoricalMetricsReader {
  readonly providerName: string;
  read(input: {
    account: Address;
    chainId: number;
    signal?: AbortSignal;
  }): Promise<HistoricalMetrics>;
}
