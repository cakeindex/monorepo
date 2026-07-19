import {
  createPublicClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import {
  dailySnapshotAbi,
  dailySnapshotRecordedEvent,
} from "./abi";
import type {
  ChainBlock,
  SnapshotChainReader,
  SnapshotEvent,
  SnapshotValues,
} from "./indexer";

function required<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) {
    throw new Error(`RPC returned a snapshot log without ${label}.`);
  }
  return value;
}

function toSnapshotValues(value: {
  equity: bigint;
  sequence: bigint;
  rebalanceId: bigint;
  timestamp: number;
  utcDay: number;
  aggregateBiasBps: number;
  zeroSupply: boolean;
  indexValue: bigint;
  grossExposure: bigint;
  netExposure: bigint;
  cumulativeFees: bigint;
  totalSupply: bigint;
}): SnapshotValues {
  return {
    sequence: value.sequence,
    rebalanceId: value.rebalanceId,
    timestamp: BigInt(value.timestamp),
    day: BigInt(value.utcDay),
    hasSupply: !value.zeroSupply,
    indexValue: value.indexValue,
    equity: value.equity,
    grossExposure: value.grossExposure,
    netExposure: value.netExposure,
    cumulativeFees: value.cumulativeFees,
    totalSupply: value.totalSupply,
    aggregateBiasBps: BigInt(value.aggregateBiasBps),
  };
}

/** Creates the production RPC adapter used by the stateless backfill route. */
export function createViemSnapshotReader(options: {
  rpcUrl: string;
  address: Address;
}): SnapshotChainReader {
  // A chain descriptor is unnecessary for read-only standard JSON-RPC actions.
  const client: PublicClient = createPublicClient({
    transport: http(options.rpcUrl, {
      retryCount: 2,
      timeout: 15_000,
    }),
  });

  async function getBlock(blockNumber: bigint): Promise<ChainBlock> {
    const block = await client.getBlock({ blockNumber });
    return {
      number: required(block.number, "a block number"),
      hash: required(block.hash, "a block hash") as Hex,
      timestamp: block.timestamp,
    };
  }

  return {
    getHeadBlock: () => client.getBlockNumber(),
    getBlock,
    async getSnapshotEvents(fromBlock, toBlock) {
      const logs = await client.getLogs({
        address: options.address,
        event: dailySnapshotRecordedEvent,
        fromBlock,
        toBlock,
        strict: true,
      });

      return logs.map((log): SnapshotEvent => {
        const args = log.args;
        return {
          sequence: args.sequence,
          rebalanceId: args.rebalanceId,
          timestamp: BigInt(args.timestamp),
          day: BigInt(args.utcDay),
          hasSupply: !args.zeroSupply,
          indexValue: args.indexValue,
          equity: args.equity,
          grossExposure: args.grossExposure,
          netExposure: args.netExposure,
          cumulativeFees: args.cumulativeFees,
          totalSupply: args.totalSupply,
          aggregateBiasBps: BigInt(args.aggregateBiasBps),
          blockNumber: required(log.blockNumber, "a block number"),
          blockHash: required(log.blockHash, "a block hash"),
          transactionHash: required(
            log.transactionHash,
            "a transaction hash",
          ),
          transactionIndex: required(
            log.transactionIndex,
            "a transaction index",
          ),
          logIndex: required(log.logIndex, "a log index"),
        };
      });
    },
    async getRetainedSnapshots(blockNumber) {
      const count = await client.readContract({
        address: options.address,
        abi: dailySnapshotAbi,
        functionName: "retainedSnapshotCount",
        blockNumber,
      });
      if (count === 0) {
        return [];
      }

      const [page] = await client.readContract({
        address: options.address,
        abi: dailySnapshotAbi,
        functionName: "dailySnapshots",
        args: [0n, count],
        blockNumber,
      });
      return page.map(toSnapshotValues);
    },
  };
}
