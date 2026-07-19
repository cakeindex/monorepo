import { NextResponse } from "next/server";

import {
  readSnapshotIndexerConfig,
  SnapshotConfigurationError,
} from "@/lib/snapshots/config";
import {
  backfillDailySnapshots,
  SnapshotIntegrityError,
} from "@/lib/snapshots/indexer";
import type {
  SnapshotApiResponse,
  SnapshotPoint,
} from "@/lib/snapshots/types";
import { createViemSnapshotReader } from "@/lib/snapshots/viem-reader";

export const dynamic = "force-dynamic";

function timestampToIso(timestamp: bigint): string {
  const milliseconds = Number(timestamp) * 1_000;
  const date = new Date(milliseconds);
  if (!Number.isSafeInteger(Number(timestamp)) || Number.isNaN(date.getTime())) {
    throw new SnapshotIntegrityError(
      `On-chain timestamp ${timestamp} cannot be represented as an RFC 3339 date.`,
    );
  }
  return date.toISOString();
}

function toPoint(
  snapshot: Awaited<ReturnType<typeof backfillDailySnapshots>>["points"][number],
): SnapshotPoint {
  const timestamp = timestampToIso(snapshot.timestamp);
  return {
    sequence: snapshot.sequence.toString(),
    rebalanceId: snapshot.rebalanceId.toString(),
    timestamp,
    day: timestamp.slice(0, 10),
    indexValue: snapshot.hasSupply ? snapshot.indexValue.toString() : null,
    equity: snapshot.equity.toString(),
    grossExposure: snapshot.grossExposure.toString(),
    netExposure: snapshot.netExposure.toString(),
    cumulativeFees: snapshot.cumulativeFees.toString(),
    aggregateBiasBps: snapshot.aggregateBiasBps.toString(),
    provenance: {
      blockNumber: snapshot.blockNumber.toString(),
      blockHash: snapshot.blockHash,
      transactionHash: snapshot.transactionHash,
      logIndex: snapshot.logIndex.toString(),
      verified: snapshot.verified,
    },
  };
}

export async function GET(): Promise<NextResponse> {
  try {
    const config = readSnapshotIndexerConfig();
    const reader = createViemSnapshotReader({
      rpcUrl: config.rpcUrl,
      address: config.contractAddress,
    });
    const result = await backfillDailySnapshots(reader, {
      deploymentBlock: config.deploymentBlock,
      confirmations: config.confirmations,
      logBlockSpan: config.logBlockSpan,
      maxBackfillBlocks: config.maxBackfillBlocks,
      staleAfterSeconds: config.staleAfterSeconds,
    });

    const response: SnapshotApiResponse = {
      points: result.points.map(toPoint),
      freshness: {
        indexedAt: result.checkedAt.toISOString(),
        sync: {
          latestIndexedBlock: result.indexedThroughBlock.toString(),
          latestChainBlock: result.headBlock.toString(),
          lagBlocks: (result.headBlock - result.indexedThroughBlock).toString(),
          status: result.complete ? "fresh" : "stale",
        },
        observation: {
          latestSnapshotTimestamp:
            result.latestSnapshotTimestamp === null
              ? null
              : timestampToIso(result.latestSnapshotTimestamp),
          ageSeconds: result.observationAgeSeconds?.toString() ?? null,
          status:
            result.observationStale === null
              ? "unknown"
              : result.observationStale
                ? "stale"
                : "fresh",
        },
      },
      backfill: {
        fromBlock: result.fromBlock.toString(),
        deploymentBlock: result.deploymentBlock.toString(),
        indexedThroughBlock: result.indexedThroughBlock.toString(),
        complete: result.complete,
        verifiedEventCount: result.points.length,
        verifiedRetainedCount: result.verifiedRetainedCount,
      },
    };

    return NextResponse.json(response, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
      },
    });
  } catch (error) {
    if (error instanceof SnapshotConfigurationError) {
      return NextResponse.json(
        {
          error: {
            code: "SNAPSHOT_INDEXER_NOT_CONFIGURED",
            message: error.message,
          },
        },
        { status: 503 },
      );
    }
    if (error instanceof SnapshotIntegrityError) {
      return NextResponse.json(
        {
          error: {
            code: "SNAPSHOT_INTEGRITY_CHECK_FAILED",
            message: error.message,
          },
        },
        { status: 502 },
      );
    }

    // RPC errors can embed authenticated provider URLs. Keep secrets out of
    // Worker logs while retaining a useful error class for operations.
    console.error(
      "Snapshot backfill failed",
      error instanceof Error ? error.name : "UnknownError",
    );
    return NextResponse.json(
      {
        error: {
          code: "SNAPSHOT_RPC_UNAVAILABLE",
          message: "Snapshot history is temporarily unavailable.",
        },
      },
      { status: 502 },
    );
  }
}
