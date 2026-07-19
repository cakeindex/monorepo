import type { Abi } from "viem";

const snapshotComponents = [
  { name: "equity", type: "uint128" },
  { name: "rebalanceId", type: "uint64" },
  { name: "timestamp", type: "uint48" },
  { name: "zeroSupply", type: "bool" },
  { name: "grossExposure", type: "uint128" },
  { name: "netExposure", type: "int128" },
  { name: "cumulativeFees", type: "uint128" },
  { name: "totalSupply", type: "uint128" },
  { name: "indexValue", type: "uint128" },
  { name: "aggregateBiasBps", type: "int32" },
  { name: "utcDay", type: "uint32" },
  { name: "sequence", type: "uint64" },
] as const;

/**
 * The deliberately small read ABI exposed by DailySnapshotStore.
 *
 * Keeping it next to the indexer makes any mismatch between emitted history and
 * retained storage visible in review. The live vault ABI is intentionally not
 * imported: historical analytics must not become an accounting dependency.
 */
export const dailySnapshotAbi = [
  {
    type: "event",
    name: "DailySnapshotRecorded",
    anonymous: false,
    inputs: [
      { name: "sequence", type: "uint64", indexed: true },
      { name: "rebalanceId", type: "uint64", indexed: true },
      { name: "utcDay", type: "uint32", indexed: true },
      { name: "timestamp", type: "uint48", indexed: false },
      { name: "indexValue", type: "uint128", indexed: false },
      { name: "equity", type: "uint128", indexed: false },
      { name: "totalSupply", type: "uint128", indexed: false },
      { name: "grossExposure", type: "uint128", indexed: false },
      { name: "netExposure", type: "int128", indexed: false },
      { name: "cumulativeFees", type: "uint128", indexed: false },
      { name: "aggregateBiasBps", type: "int32", indexed: false },
      { name: "zeroSupply", type: "bool", indexed: false },
    ],
  },
  {
    type: "function",
    name: "retainedSnapshotCount",
    stateMutability: "view",
    inputs: [],
    outputs: [{ name: "", type: "uint8" }],
  },
  {
    type: "function",
    name: "dailySnapshots",
    stateMutability: "view",
    inputs: [
      { name: "cursor", type: "uint64" },
      { name: "limit", type: "uint8" },
    ],
    outputs: [
      {
        name: "page",
        type: "tuple[]",
        components: snapshotComponents,
      },
      { name: "nextCursor", type: "uint64" },
    ],
  },
] as const satisfies Abi;

export const dailySnapshotRecordedEvent = dailySnapshotAbi[0];
