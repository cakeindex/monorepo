import type { Hex } from "viem";

const SHARE_UNIT = 10n ** 18n;
const MAX_BIAS_BPS = 10_000n;
const SNAPSHOT_RETENTION = 32;

export interface SnapshotValues {
  sequence: bigint;
  rebalanceId: bigint;
  timestamp: bigint;
  day: bigint;
  hasSupply: boolean;
  indexValue: bigint;
  equity: bigint;
  grossExposure: bigint;
  netExposure: bigint;
  cumulativeFees: bigint;
  totalSupply: bigint;
  aggregateBiasBps: bigint;
}

export interface SnapshotEvent extends SnapshotValues {
  blockNumber: bigint;
  blockHash: Hex;
  transactionHash: Hex;
  transactionIndex: number;
  logIndex: number;
}

export interface ChainBlock {
  number: bigint;
  hash: Hex;
  timestamp: bigint;
}

export interface SnapshotChainReader {
  getHeadBlock(): Promise<bigint>;
  getBlock(blockNumber: bigint): Promise<ChainBlock>;
  getSnapshotEvents(fromBlock: bigint, toBlock: bigint): Promise<SnapshotEvent[]>;
  getRetainedSnapshots(blockNumber: bigint): Promise<SnapshotValues[]>;
}

export interface IndexedSnapshot extends SnapshotEvent {
  verified: true;
}

export interface SnapshotBackfillOptions {
  deploymentBlock: bigint;
  confirmations: bigint;
  logBlockSpan: bigint;
  /** Zero means scan all the way back to deployment. */
  maxBackfillBlocks?: bigint;
  now?: Date;
  staleAfterSeconds?: bigint;
}

export interface SnapshotBackfillResult {
  points: IndexedSnapshot[];
  checkedAt: Date;
  headBlock: bigint;
  indexedThroughBlock: bigint;
  indexedThroughTimestamp: bigint;
  fromBlock: bigint;
  deploymentBlock: bigint;
  complete: boolean;
  latestSnapshotTimestamp: bigint | null;
  observationAgeSeconds: bigint | null;
  observationStale: boolean | null;
  verifiedRetainedCount: number;
}

export class SnapshotIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotIntegrityError";
  }
}

function compareEventPosition(left: SnapshotEvent, right: SnapshotEvent): number {
  if (left.blockNumber !== right.blockNumber) {
    return left.blockNumber < right.blockNumber ? -1 : 1;
  }
  if (left.transactionIndex !== right.transactionIndex) {
    return left.transactionIndex - right.transactionIndex;
  }
  return left.logIndex - right.logIndex;
}

function eventIdentity(event: SnapshotEvent): string {
  return `${event.blockHash}:${event.transactionHash}:${event.logIndex}`;
}

function sameEvent(left: SnapshotEvent, right: SnapshotEvent): boolean {
  return (
    sameValues(left, right) &&
    left.blockNumber === right.blockNumber &&
    left.blockHash === right.blockHash &&
    left.transactionHash === right.transactionHash &&
    left.transactionIndex === right.transactionIndex &&
    left.logIndex === right.logIndex
  );
}

function sameValues(left: SnapshotValues, right: SnapshotValues): boolean {
  return (
    left.sequence === right.sequence &&
    left.rebalanceId === right.rebalanceId &&
    left.timestamp === right.timestamp &&
    left.day === right.day &&
    left.hasSupply === right.hasSupply &&
    left.indexValue === right.indexValue &&
    left.equity === right.equity &&
    left.grossExposure === right.grossExposure &&
    left.netExposure === right.netExposure &&
    left.cumulativeFees === right.cumulativeFees &&
    left.totalSupply === right.totalSupply &&
    left.aggregateBiasBps === right.aggregateBiasBps
  );
}

function assertSnapshotMath(snapshot: SnapshotValues): void {
  const expectedDay = snapshot.timestamp / 86_400n;
  if (snapshot.day !== expectedDay) {
    throw new SnapshotIntegrityError(
      `Snapshot ${snapshot.sequence} has UTC day ${snapshot.day}, expected ${expectedDay}.`,
    );
  }

  if (snapshot.hasSupply !== (snapshot.totalSupply > 0n)) {
    throw new SnapshotIntegrityError(
      `Snapshot ${snapshot.sequence} has an inconsistent supply flag.`,
    );
  }

  const expectedIndexValue = snapshot.hasSupply
    ? (snapshot.equity * SHARE_UNIT) / snapshot.totalSupply
    : 0n;
  if (snapshot.indexValue !== expectedIndexValue) {
    throw new SnapshotIntegrityError(
      `Snapshot ${snapshot.sequence} has index value ${snapshot.indexValue}, expected ${expectedIndexValue}.`,
    );
  }

  const absoluteNet =
    snapshot.netExposure < 0n ? -snapshot.netExposure : snapshot.netExposure;
  if (absoluteNet > snapshot.grossExposure) {
    throw new SnapshotIntegrityError(
      `Snapshot ${snapshot.sequence} has net exposure greater than gross exposure.`,
    );
  }

  if (
    snapshot.aggregateBiasBps < -MAX_BIAS_BPS ||
    snapshot.aggregateBiasBps > MAX_BIAS_BPS
  ) {
    throw new SnapshotIntegrityError(
      `Snapshot ${snapshot.sequence} has aggregate bias outside ±10,000 bps.`,
    );
  }
}

async function getEventsWithAdaptiveSplit(
  reader: SnapshotChainReader,
  fromBlock: bigint,
  toBlock: bigint,
): Promise<SnapshotEvent[]> {
  try {
    return await reader.getSnapshotEvents(fromBlock, toBlock);
  } catch (error) {
    const message = error instanceof Error ? error.message.toLowerCase() : "";
    const providerRejectedRange =
      /block range|range.{0,24}(?:wide|large)|too many (?:results|logs)|query returned more than|response size|limit exceeded|exceed(?:s|ed).{0,24}limit|timed? ?out|timeout|gateway timeout|request entity too large|\b413\b/.test(
        message,
      );
    if (fromBlock === toBlock || !providerRejectedRange) {
      throw error;
    }

    const midpoint = fromBlock + (toBlock - fromBlock) / 2n;
    // Keep retries sequential so a provider range error cannot fan out into a
    // burst of simultaneous requests and turn into rate limiting.
    const left = await getEventsWithAdaptiveSplit(reader, fromBlock, midpoint);
    const right = await getEventsWithAdaptiveSplit(
      reader,
      midpoint + 1n,
      toBlock,
    );
    return [...left, ...right];
  }
}

async function readEventRange(
  reader: SnapshotChainReader,
  fromBlock: bigint,
  toBlock: bigint,
  blockSpan: bigint,
): Promise<SnapshotEvent[]> {
  const events: SnapshotEvent[] = [];

  for (let cursor = fromBlock; cursor <= toBlock; cursor += blockSpan) {
    const chunkEnd =
      cursor + blockSpan - 1n < toBlock ? cursor + blockSpan - 1n : toBlock;
    events.push(
      ...(await getEventsWithAdaptiveSplit(reader, cursor, chunkEnd)),
    );
  }

  return events;
}

function deduplicateAndSort(events: SnapshotEvent[]): SnapshotEvent[] {
  const identities = new Map<string, SnapshotEvent>();

  for (const event of events) {
    const identity = eventIdentity(event);
    const existing = identities.get(identity);
    if (existing && !sameEvent(existing, event)) {
      throw new SnapshotIntegrityError(
        `Conflicting event payloads share identity ${identity}.`,
      );
    }
    identities.set(identity, existing ?? event);
  }

  return [...identities.values()].sort(compareEventPosition);
}

async function verifyCanonicalEvents(
  reader: SnapshotChainReader,
  events: SnapshotEvent[],
  complete: boolean,
): Promise<IndexedSnapshot[]> {
  const uniqueBlocks = [...new Set(events.map((event) => event.blockNumber))];
  const canonicalBlocks = new Map<bigint, ChainBlock>();

  for (let offset = 0; offset < uniqueBlocks.length; offset += 8) {
    await Promise.all(
      uniqueBlocks.slice(offset, offset + 8).map(async (blockNumber) => {
        canonicalBlocks.set(blockNumber, await reader.getBlock(blockNumber));
      }),
    );
  }

  let previous: SnapshotEvent | undefined;
  const sequences = new Set<bigint>();

  return events.map((event, index) => {
    const canonicalBlock = canonicalBlocks.get(event.blockNumber);
    if (
      !canonicalBlock ||
      canonicalBlock.number !== event.blockNumber ||
      canonicalBlock.hash !== event.blockHash
    ) {
      throw new SnapshotIntegrityError(
        `Snapshot ${event.sequence} belongs to a non-canonical block.`,
      );
    }
    if (event.timestamp !== canonicalBlock.timestamp) {
      throw new SnapshotIntegrityError(
        `Snapshot ${event.sequence} timestamp does not match its canonical block.`,
      );
    }

    assertSnapshotMath(event);

    if (sequences.has(event.sequence)) {
      throw new SnapshotIntegrityError(
        `Sequence ${event.sequence} was emitted more than once.`,
      );
    }
    sequences.add(event.sequence);

    if (index === 0 && complete && event.sequence !== 1n) {
      throw new SnapshotIntegrityError(
        `Complete history starts at sequence ${event.sequence}, not one.`,
      );
    }

    if (previous) {
      if (event.sequence !== previous.sequence + 1n) {
        throw new SnapshotIntegrityError(
          `Sequence jumps from ${previous.sequence} to ${event.sequence}.`,
        );
      }
      if (event.day <= previous.day) {
        throw new SnapshotIntegrityError(
          `Snapshot day ${event.day} is not later than ${previous.day}.`,
        );
      }
      if (event.rebalanceId <= previous.rebalanceId) {
        throw new SnapshotIntegrityError(
          `Rebalance ${event.rebalanceId} is not later than ${previous.rebalanceId}.`,
        );
      }
      if (event.cumulativeFees < previous.cumulativeFees) {
        throw new SnapshotIntegrityError(
          `Cumulative fees decrease at sequence ${event.sequence}.`,
        );
      }
    }

    previous = event;
    return { ...event, verified: true };
  });
}

function verifyRetainedSnapshots(
  retained: SnapshotValues[],
  events: IndexedSnapshot[],
  complete: boolean,
): number {
  if (retained.length > SNAPSHOT_RETENTION) {
    throw new SnapshotIntegrityError(
      `Retained ring returned ${retained.length} records; maximum is ${SNAPSHOT_RETENTION}.`,
    );
  }
  if (complete) {
    const expectedLength = Math.min(events.length, SNAPSHOT_RETENTION);
    if (retained.length !== expectedLength) {
      throw new SnapshotIntegrityError(
        `Retained ring has ${retained.length} records, expected ${expectedLength}.`,
      );
    }
  }
  if (
    events.length > 0 &&
    retained.length > 0 &&
    retained.at(-1)?.sequence !== events.at(-1)?.sequence
  ) {
    throw new SnapshotIntegrityError(
      "The retained ring does not end at the newest indexed event.",
    );
  }

  const eventsBySequence = new Map(events.map((event) => [event.sequence, event]));
  const firstSequence = events.at(0)?.sequence;
  const lastSequence = events.at(-1)?.sequence;
  let verified = 0;
  let previousSequence: bigint | undefined;

  for (const snapshot of retained) {
    assertSnapshotMath(snapshot);
    if (previousSequence !== undefined && snapshot.sequence !== previousSequence + 1n) {
      throw new SnapshotIntegrityError(
        `Retained ring jumps from sequence ${previousSequence} to ${snapshot.sequence}.`,
      );
    }
    previousSequence = snapshot.sequence;

    const event = eventsBySequence.get(snapshot.sequence);
    const shouldHaveEvent =
      complete ||
      (firstSequence !== undefined &&
        lastSequence !== undefined &&
        snapshot.sequence >= firstSequence &&
        snapshot.sequence <= lastSequence);

    if (!event) {
      if (shouldHaveEvent) {
        throw new SnapshotIntegrityError(
          `Retained sequence ${snapshot.sequence} has no matching event.`,
        );
      }
      continue;
    }
    if (!sameValues(snapshot, event)) {
      throw new SnapshotIntegrityError(
        `Retained sequence ${snapshot.sequence} differs from its event.`,
      );
    }
    verified += 1;
  }

  return verified;
}

/**
 * Rebuilds snapshot history exclusively from finalized event logs and checks
 * every point against its canonical block. Recent points are additionally
 * compared field-for-field with the contract's bounded ring.
 */
export async function backfillDailySnapshots(
  reader: SnapshotChainReader,
  options: SnapshotBackfillOptions,
): Promise<SnapshotBackfillResult> {
  if (options.confirmations < 0n) {
    throw new RangeError("confirmations cannot be negative");
  }
  if (options.logBlockSpan <= 0n) {
    throw new RangeError("logBlockSpan must be positive");
  }

  const checkedAt = options.now ?? new Date();
  const checkedAtMilliseconds = checkedAt.getTime();
  if (!Number.isFinite(checkedAtMilliseconds)) {
    throw new RangeError("now must be a valid Date");
  }
  const checkedAtSeconds = BigInt(Math.floor(checkedAtMilliseconds / 1_000));
  const headBlock = await reader.getHeadBlock();
  const indexedThroughBlock =
    headBlock > options.confirmations ? headBlock - options.confirmations : 0n;

  if (indexedThroughBlock < options.deploymentBlock) {
    const indexedBlock = await reader.getBlock(indexedThroughBlock);
    return {
      points: [],
      checkedAt,
      headBlock,
      indexedThroughBlock,
      indexedThroughTimestamp: indexedBlock.timestamp,
      fromBlock: options.deploymentBlock,
      deploymentBlock: options.deploymentBlock,
      complete: true,
      latestSnapshotTimestamp: null,
      observationAgeSeconds: null,
      observationStale: null,
      verifiedRetainedCount: 0,
    };
  }

  const requestedBlocks = indexedThroughBlock - options.deploymentBlock + 1n;
  const maxBackfillBlocks = options.maxBackfillBlocks ?? 0n;
  const isCapped = maxBackfillBlocks > 0n && requestedBlocks > maxBackfillBlocks;
  const fromBlock = isCapped
    ? indexedThroughBlock - maxBackfillBlocks + 1n
    : options.deploymentBlock;

  const rawEvents = await readEventRange(
    reader,
    fromBlock,
    indexedThroughBlock,
    options.logBlockSpan,
  );
  const complete = !isCapped;
  const events = await verifyCanonicalEvents(
    reader,
    deduplicateAndSort(rawEvents),
    complete,
  );
  const retained = await reader.getRetainedSnapshots(indexedThroughBlock);
  const verifiedRetainedCount = verifyRetainedSnapshots(retained, events, complete);
  const indexedBlock = await reader.getBlock(indexedThroughBlock);
  const latestSnapshotTimestamp = events.at(-1)?.timestamp ?? null;
  const observationAgeSeconds = latestSnapshotTimestamp !== null
    ? checkedAtSeconds > latestSnapshotTimestamp
      ? checkedAtSeconds - latestSnapshotTimestamp
      : 0n
    : null;
  const staleAfterSeconds = options.staleAfterSeconds ?? 129_600n;

  return {
    points: events,
    checkedAt,
    headBlock,
    indexedThroughBlock,
    indexedThroughTimestamp: indexedBlock.timestamp,
    fromBlock,
    deploymentBlock: options.deploymentBlock,
    complete,
    latestSnapshotTimestamp,
    observationAgeSeconds,
    observationStale:
      observationAgeSeconds === null
        ? null
        : observationAgeSeconds > staleAfterSeconds,
    verifiedRetainedCount,
  };
}
