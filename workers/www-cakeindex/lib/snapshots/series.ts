import { parseDecimalString } from "./format";
import type { PerformanceRange, SnapshotPoint } from "./types";

const MILLISECONDS_PER_DAY = 86_400_000;

const RANGE_DAYS: Record<Exclude<PerformanceRange, "ALL">, number> = {
  "7D": 7,
  "30D": 30,
  "90D": 90,
  "1Y": 365,
};

function timestampMilliseconds(point: SnapshotPoint): number {
  const milliseconds = Date.parse(point.timestamp);
  if (!Number.isFinite(milliseconds)) {
    throw new TypeError(`Invalid snapshot timestamp: ${point.timestamp}`);
  }

  return milliseconds;
}

function utcDayNumber(day: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) {
    throw new TypeError(`Invalid UTC snapshot day: ${day}`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const milliseconds = Date.UTC(year, month - 1, date);
  const normalized = new Date(milliseconds).toISOString().slice(0, 10);

  if (normalized !== day) {
    throw new TypeError(`Invalid UTC snapshot day: ${day}`);
  }

  return milliseconds / MILLISECONDS_PER_DAY;
}

function compareBigIntStrings(left: string, right: string): number {
  const leftValue = parseDecimalString(left);
  const rightValue = parseDecimalString(right);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function compareNullableBigIntStrings(
  left: string | null,
  right: string | null,
): number {
  if (left === null || right === null) {
    return left === right ? 0 : left === null ? -1 : 1;
  }

  return compareBigIntStrings(left, right);
}

/**
 * Provides a total ordering for conflicting same-day records. Verified data is
 * preferred, followed by the latest sequence and canonical log provenance.
 */
function compareDuplicatePreference(
  left: SnapshotPoint,
  right: SnapshotPoint,
): number {
  if (left.provenance.verified !== right.provenance.verified) {
    return left.provenance.verified ? 1 : -1;
  }

  const comparisons = [
    compareBigIntStrings(left.sequence, right.sequence),
    compareBigIntStrings(
      left.provenance.blockNumber,
      right.provenance.blockNumber,
    ),
    compareBigIntStrings(left.provenance.logIndex, right.provenance.logIndex),
    timestampMilliseconds(left) - timestampMilliseconds(right),
    left.provenance.transactionHash.localeCompare(
      right.provenance.transactionHash,
    ),
    compareBigIntStrings(left.rebalanceId, right.rebalanceId),
    left.provenance.blockHash.localeCompare(right.provenance.blockHash),
    compareNullableBigIntStrings(left.indexValue, right.indexValue),
    compareBigIntStrings(left.equity, right.equity),
    compareBigIntStrings(left.grossExposure, right.grossExposure),
    compareBigIntStrings(left.netExposure, right.netExposure),
    compareBigIntStrings(left.cumulativeFees, right.cumulativeFees),
    compareBigIntStrings(left.aggregateBiasBps, right.aggregateBiasBps),
  ];

  return comparisons.find((comparison) => comparison !== 0) ?? 0;
}

/**
 * Returns one deterministic point per UTC day without mutating the input.
 * The API should normally have resolved duplicates already; this is a final UI
 * safety boundary for retries or overlapping backfill windows.
 */
export function deduplicateSnapshotsByDay(
  points: readonly SnapshotPoint[],
): SnapshotPoint[] {
  const byDay = new Map<string, SnapshotPoint>();

  for (const point of points) {
    utcDayNumber(point.day);
    const existing = byDay.get(point.day);
    if (
      existing === undefined ||
      compareDuplicatePreference(point, existing) > 0
    ) {
      byDay.set(point.day, point);
    }
  }

  return [...byDay.values()].sort((left, right) => {
    const timestampComparison =
      timestampMilliseconds(left) - timestampMilliseconds(right);
    if (timestampComparison !== 0) {
      return timestampComparison;
    }

    return compareDuplicatePreference(left, right);
  });
}

/**
 * Filters by real timestamps using an inclusive trailing-time boundary. The
 * newest canonical point is the default anchor, keeping stale history useful
 * while freshness is reported independently.
 */
export function filterSnapshotsByRange(
  points: readonly SnapshotPoint[],
  range: PerformanceRange,
  anchorTimestamp?: string,
): SnapshotPoint[] {
  const canonicalPoints = deduplicateSnapshotsByDay(points);
  if (range === "ALL" || canonicalPoints.length === 0) {
    return canonicalPoints;
  }

  const anchorMilliseconds = anchorTimestamp === undefined
    ? timestampMilliseconds(canonicalPoints[canonicalPoints.length - 1])
    : Date.parse(anchorTimestamp);

  if (!Number.isFinite(anchorMilliseconds)) {
    throw new TypeError(`Invalid range anchor timestamp: ${anchorTimestamp}`);
  }

  const startMilliseconds =
    anchorMilliseconds - RANGE_DAYS[range] * MILLISECONDS_PER_DAY;

  return canonicalPoints.filter((point) => {
    const pointMilliseconds = timestampMilliseconds(point);
    return (
      pointMilliseconds >= startMilliseconds &&
      pointMilliseconds <= anchorMilliseconds
    );
  });
}

/**
 * Splits line segments at null values and at missed UTC days. Every returned
 * item is an original observed point; this function never inserts samples.
 */
export function splitSnapshotSegments(
  points: readonly SnapshotPoint[],
): SnapshotPoint[][] {
  const canonicalPoints = deduplicateSnapshotsByDay(points);
  const segments: SnapshotPoint[][] = [];
  let currentSegment: SnapshotPoint[] = [];
  let previousDay: number | null = null;

  const finishSegment = () => {
    if (currentSegment.length > 0) {
      segments.push(currentSegment);
      currentSegment = [];
    }
  };

  for (const point of canonicalPoints) {
    const pointDay = utcDayNumber(point.day);

    if (point.indexValue === null) {
      finishSegment();
      previousDay = null;
      continue;
    }

    if (previousDay !== null && pointDay - previousDay > 1) {
      finishSegment();
    }

    currentSegment.push(point);
    previousDay = pointDay;
  }

  finishSegment();
  return segments;
}

export interface SnapshotValueExtent {
  minimum: bigint;
  maximum: bigint;
}

export function getSnapshotValueExtent(
  points: readonly SnapshotPoint[],
): SnapshotValueExtent | null {
  let minimum: bigint | null = null;
  let maximum: bigint | null = null;

  for (const point of points) {
    if (point.indexValue === null) {
      continue;
    }

    const value = parseDecimalString(point.indexValue);
    minimum = minimum === null || value < minimum ? value : minimum;
    maximum = maximum === null || value > maximum ? value : maximum;
  }

  return minimum === null || maximum === null ? null : { minimum, maximum };
}

export function getPerformanceEndpoints(
  points: readonly SnapshotPoint[],
): { start: string | null; end: string | null } {
  const canonicalPoints = deduplicateSnapshotsByDay(points);
  if (canonicalPoints.at(-1)?.indexValue == null) {
    return { start: null, end: null };
  }

  const lastUnavailableIndex = canonicalPoints.findLastIndex(
    (point) => point.indexValue === null,
  );
  const latestAvailableRun = canonicalPoints.slice(lastUnavailableIndex + 1);
  if (latestAvailableRun.length < 2) {
    return { start: null, end: null };
  }

  return {
    start: latestAvailableRun[0].indexValue,
    end: latestAvailableRun[latestAvailableRun.length - 1].indexValue,
  };
}
