/** A base-10 integer encoded as JSON-safe text. */
export type DecimalString = string;

/** A signed or unsigned value using the vault's six-decimal accounting scale. */
export type RawUsdc6 = DecimalString;

/** An RFC 3339 timestamp normalized with `Date.prototype.toISOString()`. */
export type IsoTimestamp = string;

/** A UTC calendar day in YYYY-MM-DD form. */
export type UtcDay = string;

export type HexString = `0x${string}`;

export const PERFORMANCE_RANGES = ["7D", "30D", "90D", "1Y", "ALL"] as const;

export type PerformanceRange = (typeof PERFORMANCE_RANGES)[number];

export interface SnapshotProvenance {
  blockNumber: DecimalString;
  blockHash: HexString;
  transactionHash: HexString;
  logIndex: DecimalString;
  verified: boolean;
}

/**
 * JSON representation of a canonical on-chain daily snapshot.
 *
 * Every integer remains a decimal string so neither the API nor React can lose
 * EVM integer precision. `indexValue` is null when the snapshot had zero share
 * supply and therefore no meaningful per-share value.
 */
export interface SnapshotPoint {
  sequence: DecimalString;
  rebalanceId: DecimalString;
  timestamp: IsoTimestamp;
  day: UtcDay;
  indexValue: RawUsdc6 | null;
  equity: RawUsdc6;
  grossExposure: RawUsdc6;
  netExposure: RawUsdc6;
  cumulativeFees: RawUsdc6;
  aggregateBiasBps: DecimalString;
  provenance: SnapshotProvenance;
}

export type FreshnessStatus = "fresh" | "stale" | "unknown";

/** Chain synchronization health, independent from snapshot frequency. */
export interface SnapshotSyncFreshness {
  latestIndexedBlock: DecimalString | null;
  latestChainBlock: DecimalString | null;
  lagBlocks: DecimalString | null;
  status: FreshnessStatus;
}

/** Age of the latest observed rebalance snapshot, independent from sync lag. */
export interface SnapshotObservationFreshness {
  latestSnapshotTimestamp: IsoTimestamp | null;
  ageSeconds: DecimalString | null;
  status: FreshnessStatus;
}

export interface SnapshotFreshness {
  indexedAt: IsoTimestamp;
  sync: SnapshotSyncFreshness;
  observation: SnapshotObservationFreshness;
}

export interface SnapshotBackfillStatus {
  fromBlock: DecimalString;
  deploymentBlock: DecimalString;
  indexedThroughBlock: DecimalString;
  complete: boolean;
  verifiedEventCount: number;
  verifiedRetainedCount: number;
}

export interface SnapshotApiResponse {
  points: SnapshotPoint[];
  freshness: SnapshotFreshness;
  backfill: SnapshotBackfillStatus;
}
