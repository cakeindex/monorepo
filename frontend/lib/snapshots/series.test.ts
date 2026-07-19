import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  deduplicateSnapshotsByDay,
  filterSnapshotsByRange,
  getPerformanceEndpoints,
  getSnapshotValueExtent,
  splitSnapshotSegments,
} from "./series";
import type { SnapshotPoint } from "./types";

const HASH_A = `0x${"a".repeat(64)}` as const;
const HASH_B = `0x${"b".repeat(64)}` as const;

function point(
  day: string,
  sequence: number,
  options: {
    hour?: number;
    indexValue?: string | null;
    verified?: boolean;
    blockNumber?: string;
    transactionHash?: `0x${string}`;
  } = {},
): SnapshotPoint {
  const hour = options.hour ?? 12;
  return {
    sequence: sequence.toString(),
    rebalanceId: sequence.toString(),
    timestamp: `${day}T${hour.toString().padStart(2, "0")}:00:00.000Z`,
    day,
    indexValue: options.indexValue === undefined
      ? `${1_000_000 + sequence}`
      : options.indexValue,
    equity: "500000000",
    grossExposure: "600000000",
    netExposure: "400000000",
    cumulativeFees: "1000000",
    aggregateBiasBps: "-25",
    provenance: {
      blockNumber: options.blockNumber ?? `${100 + sequence}`,
      blockHash: HASH_A,
      transactionHash: options.transactionHash ?? HASH_A,
      logIndex: "0",
      verified: options.verified ?? true,
    },
  };
}

describe("snapshot series", () => {
  it("uses inclusive true-timestamp range boundaries", () => {
    const anchor = "2026-02-08T12:00:00.000Z";
    const points = [
      point("2026-02-01", 1, { hour: 11 }),
      point("2026-02-01", 2, { hour: 12 }),
      point("2026-02-02", 3, { hour: 12 }),
      point("2026-02-08", 4, { hour: 12 }),
      point("2026-02-09", 5, { hour: 12 }),
    ];

    const result = filterSnapshotsByRange(points, "7D", anchor);
    assert.deepEqual(
      result.map((snapshot) => snapshot.sequence),
      ["2", "3", "4"],
    );
  });

  it("anchors a range to the latest observation instead of fabricating recency", () => {
    const result = filterSnapshotsByRange(
      [point("2024-01-01", 1), point("2024-01-31", 2)],
      "7D",
    );
    assert.deepEqual(result.map((snapshot) => snapshot.sequence), ["2"]);
  });

  it("returns an empty short range when an explicit freshness anchor is stale", () => {
    const result = filterSnapshotsByRange(
      [point("2024-01-01", 1), point("2024-01-02", 2)],
      "7D",
      "2024-02-01T12:00:00.000Z",
    );
    assert.deepEqual(result, []);
  });

  it("resolves duplicate days deterministically", () => {
    const unverifiedLatest = point("2026-03-01", 9, {
      verified: false,
      blockNumber: "999",
      transactionHash: HASH_B,
    });
    const verifiedOlder = point("2026-03-01", 2, {
      verified: true,
      blockNumber: "102",
    });
    const verifiedNewer = point("2026-03-01", 3, {
      verified: true,
      blockNumber: "103",
      transactionHash: HASH_B,
    });

    assert.deepEqual(
      deduplicateSnapshotsByDay([
        unverifiedLatest,
        verifiedOlder,
        verifiedNewer,
      ]).map((snapshot) => snapshot.sequence),
      ["3"],
    );
    assert.deepEqual(
      deduplicateSnapshotsByDay([
        verifiedNewer,
        unverifiedLatest,
        verifiedOlder,
      ]).map((snapshot) => snapshot.sequence),
      ["3"],
    );
  });

  it("uses a payload tie-breaker when duplicate provenance conflicts", () => {
    const lowerValue = point("2026-03-02", 4, { indexValue: "100" });
    const higherValue = point("2026-03-02", 4, { indexValue: "200" });

    assert.equal(
      deduplicateSnapshotsByDay([lowerValue, higherValue])[0].indexValue,
      "200",
    );
    assert.equal(
      deduplicateSnapshotsByDay([higherValue, lowerValue])[0].indexValue,
      "200",
    );
  });

  it("splits delayed days and zero-supply values without interpolating", () => {
    const points = [
      point("2026-04-01", 1),
      point("2026-04-02", 2),
      point("2026-04-04", 3),
      point("2026-04-05", 4, { indexValue: null }),
      point("2026-04-06", 5),
    ];

    const segments = splitSnapshotSegments(points);
    assert.deepEqual(
      segments.map((segment) =>
        segment.map((snapshot) => snapshot.sequence)
      ),
      [["1", "2"], ["3"], ["5"]],
    );
    assert.deepEqual(
      segments.flat().map((snapshot) => snapshot.sequence),
      ["1", "2", "3", "5"],
    );
  });

  it("calculates change only after the latest zero-supply discontinuity", () => {
    assert.deepEqual(
      getPerformanceEndpoints([
        point("2026-04-01", 1, { indexValue: "900000" }),
        point("2026-04-02", 2, { indexValue: null }),
        point("2026-04-03", 3, { indexValue: "1000000" }),
        point("2026-04-04", 4, { indexValue: "1100000" }),
      ]),
      { start: "1000000", end: "1100000" },
    );
    assert.deepEqual(
      getPerformanceEndpoints([
        point("2026-04-01", 1, { indexValue: "900000" }),
        point("2026-04-02", 2, { indexValue: null }),
        point("2026-04-03", 3, { indexValue: "1000000" }),
      ]),
      { start: null, end: null },
    );
    assert.deepEqual(
      getPerformanceEndpoints([
        point("2026-04-01", 1, { indexValue: "900000" }),
        point("2026-04-02", 2, { indexValue: "1000000" }),
        point("2026-04-03", 3, { indexValue: null }),
      ]),
      { start: null, end: null },
    );
  });

  it("keeps exact observed endpoints across a delayed snapshot day", () => {
    assert.deepEqual(
      getPerformanceEndpoints([
        point("2026-04-10", 10, { indexValue: "1000000" }),
        point("2026-04-13", 11, { indexValue: "950000" }),
      ]),
      { start: "1000000", end: "950000" },
    );
  });

  it("calculates exact bigint extents across profit and loss", () => {
    assert.deepEqual(
      getSnapshotValueExtent([
        point("2026-05-01", 1, { indexValue: "1200000" }),
        point("2026-05-02", 2, { indexValue: null }),
        point("2026-05-03", 3, { indexValue: "800000" }),
        point("2026-05-04", 4, { indexValue: "1500000" }),
      ]),
      { minimum: 800000n, maximum: 1500000n },
    );
    assert.equal(
      getSnapshotValueExtent([
        point("2026-05-01", 1, { indexValue: null }),
      ]),
      null,
    );
  });
});
