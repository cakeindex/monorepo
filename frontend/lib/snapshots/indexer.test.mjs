import { describe, expect, test } from "bun:test";

import {
  backfillDailySnapshots,
  SnapshotIntegrityError,
} from "./indexer.ts";

const hash = (value) => `0x${value.toString(16).padStart(64, "0")}`;

function snapshotValues(item) {
  return {
    sequence: item.sequence,
    rebalanceId: item.rebalanceId,
    timestamp: item.timestamp,
    day: item.day,
    hasSupply: item.hasSupply,
    indexValue: item.indexValue,
    equity: item.equity,
    grossExposure: item.grossExposure,
    netExposure: item.netExposure,
    cumulativeFees: item.cumulativeFees,
    totalSupply: item.totalSupply,
    aggregateBiasBps: item.aggregateBiasBps,
  };
}

function event({
  sequence,
  day,
  blockNumber,
  equity = 1_000_000_000n,
  totalSupply = 1_000n * 10n ** 18n,
  blockHash = hash(blockNumber),
}) {
  return {
    sequence,
    rebalanceId: sequence * 10n,
    timestamp: day * 86_400n,
    day,
    hasSupply: totalSupply > 0n,
    indexValue:
      totalSupply === 0n ? 0n : (equity * 10n ** 18n) / totalSupply,
    equity,
    grossExposure: 700_000_000n,
    netExposure: -100_000_000n,
    cumulativeFees: sequence * 1_000_000n,
    totalSupply,
    aggregateBiasBps: -125n,
    blockNumber,
    blockHash,
    transactionHash: hash(10_000n + sequence),
    transactionIndex: Number(sequence),
    logIndex: Number(sequence),
  };
}

class FakeReader {
  constructor({ headBlock, events, retained = events, maxRange = null }) {
    this.headBlock = headBlock;
    this.events = events;
    this.retained = retained;
    this.maxRange = maxRange;
    this.calls = [];
    this.blocks = new Map();

    for (const item of events) {
      this.blocks.set(item.blockNumber, {
        number: item.blockNumber,
        hash: item.blockHash,
        timestamp: item.timestamp,
      });
    }
    if (!this.blocks.has(headBlock)) {
      this.blocks.set(headBlock, {
        number: headBlock,
        hash: hash(headBlock),
        timestamp: 50n * 86_400n,
      });
    }
  }

  async getHeadBlock() {
    return this.headBlock;
  }

  async getBlock(blockNumber) {
    const block = this.blocks.get(blockNumber);
    if (block) return block;
    return {
      number: blockNumber,
      hash: hash(blockNumber),
      timestamp: 50n * 86_400n,
    };
  }

  async getSnapshotEvents(fromBlock, toBlock) {
    this.calls.push([fromBlock, toBlock]);
    if (this.maxRange !== null && toBlock - fromBlock + 1n > this.maxRange) {
      throw new Error("provider block range exceeded");
    }
    return this.events.filter(
      (item) => item.blockNumber >= fromBlock && item.blockNumber <= toBlock,
    );
  }

  async getRetainedSnapshots() {
    return this.retained.map(snapshotValues);
  }
}

describe("backfillDailySnapshots", () => {
  test("orders and verifies profit/loss events while preserving missed days", async () => {
    const loss = event({ sequence: 1n, day: 10n, blockNumber: 101n });
    const profit = event({
      sequence: 2n,
      day: 13n,
      blockNumber: 103n,
      equity: 1_200_000_000n,
    });
    const reader = new FakeReader({
      headBlock: 110n,
      // Deliberately unordered with an exact replay from an overlapping source.
      events: [profit, loss, { ...loss }],
      retained: [loss, profit],
    });

    const result = await backfillDailySnapshots(reader, {
      deploymentBlock: 100n,
      confirmations: 0n,
      logBlockSpan: 50n,
      now: new Date("2026-01-01T00:00:00.000Z"),
    });

    expect(result.points.map((point) => point.sequence)).toEqual([1n, 2n]);
    expect(result.points.map((point) => point.day)).toEqual([10n, 13n]);
    expect(result.points[1].indexValue).toBe(1_200_000n);
    expect(result.verifiedRetainedCount).toBe(2);
    expect(result.complete).toBe(true);
  });

  test("accepts a zero-supply observation without fabricating a price", async () => {
    const empty = event({
      sequence: 1n,
      day: 10n,
      blockNumber: 101n,
      equity: 0n,
      totalSupply: 0n,
    });
    const reader = new FakeReader({ headBlock: 101n, events: [empty] });

    const result = await backfillDailySnapshots(reader, {
      deploymentBlock: 100n,
      confirmations: 0n,
      logBlockSpan: 100n,
    });

    expect(result.points[0].hasSupply).toBe(false);
    expect(result.points[0].indexValue).toBe(0n);
  });

  test("measures observation freshness from wall clock time", async () => {
    const point = event({ sequence: 1n, day: 10n, blockNumber: 101n });
    const reader = new FakeReader({ headBlock: 101n, events: [point] });

    const result = await backfillDailySnapshots(reader, {
      deploymentBlock: 100n,
      confirmations: 0n,
      logBlockSpan: 100n,
      now: new Date(Number(20n * 86_400n * 1_000n)),
      staleAfterSeconds: 5n * 86_400n,
    });

    expect(result.indexedThroughTimestamp).toBe(10n * 86_400n);
    expect(result.observationAgeSeconds).toBe(10n * 86_400n);
    expect(result.observationStale).toBe(true);
  });

  test("adaptively splits provider-limited log ranges", async () => {
    const point = event({ sequence: 1n, day: 10n, blockNumber: 101n });
    const reader = new FakeReader({
      headBlock: 120n,
      events: [point],
      maxRange: 4n,
    });

    const result = await backfillDailySnapshots(reader, {
      deploymentBlock: 100n,
      confirmations: 0n,
      logBlockSpan: 100n,
    });

    expect(result.points).toHaveLength(1);
    expect(reader.calls.some(([from, to]) => to - from + 1n <= 4n)).toBe(true);
  });

  test("does not multiply requests for non-range RPC failures", async () => {
    const reader = new FakeReader({ headBlock: 120n, events: [] });
    reader.getSnapshotEvents = async (fromBlock, toBlock) => {
      reader.calls.push([fromBlock, toBlock]);
      throw new Error("HTTP 401 Unauthorized");
    };

    await expect(
      backfillDailySnapshots(reader, {
        deploymentBlock: 100n,
        confirmations: 0n,
        logBlockSpan: 100n,
      }),
    ).rejects.toThrow("401 Unauthorized");
    expect(reader.calls).toHaveLength(1);
  });

  test("discloses a capped backfill instead of claiming complete history", async () => {
    const recent = event({ sequence: 9n, day: 20n, blockNumber: 198n });
    const reader = new FakeReader({ headBlock: 200n, events: [recent] });

    const result = await backfillDailySnapshots(reader, {
      deploymentBlock: 100n,
      confirmations: 0n,
      logBlockSpan: 20n,
      maxBackfillBlocks: 10n,
    });

    expect(result.complete).toBe(false);
    expect(result.fromBlock).toBe(191n);
    expect(result.points[0].sequence).toBe(9n);
  });

  test("rejects a retained record that disagrees with its event", async () => {
    const canonical = event({ sequence: 1n, day: 10n, blockNumber: 101n });
    const changed = { ...canonical, equity: canonical.equity + 1n };
    const reader = new FakeReader({
      headBlock: 101n,
      events: [canonical],
      retained: [changed],
    });

    await expect(
      backfillDailySnapshots(reader, {
        deploymentBlock: 100n,
        confirmations: 0n,
        logBlockSpan: 100n,
      }),
    ).rejects.toBeInstanceOf(SnapshotIntegrityError);
  });

  test("rejects an event from a non-canonical block hash", async () => {
    const orphaned = event({ sequence: 1n, day: 10n, blockNumber: 101n });
    const reader = new FakeReader({ headBlock: 101n, events: [orphaned] });
    reader.blocks.set(101n, {
      number: 101n,
      hash: hash(999n),
      timestamp: orphaned.timestamp,
    });

    await expect(
      backfillDailySnapshots(reader, {
        deploymentBlock: 100n,
        confirmations: 0n,
        logBlockSpan: 100n,
      }),
    ).rejects.toThrow("non-canonical block");
  });
});
