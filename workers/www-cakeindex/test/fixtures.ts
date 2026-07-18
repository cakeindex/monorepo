import type { Address } from "viem";

import {
  LAYERS,
  ready,
  unavailable,
  type AssetPosition,
  type PortfolioSnapshot,
} from "@/lib/portfolio/types";

export const TEST_ACCOUNT =
  "0x1111111111111111111111111111111111111111" as Address;

export function makeAssetPositions(): AssetPosition[] {
  return Array.from({ length: 68 }, (_, index) => {
    const direction = index % 3;
    const size =
      direction === 0
        ? BigInt(index + 1) * BigInt(-100)
        : direction === 1
          ? BigInt(0)
          : BigInt(index + 1) * BigInt(100);
    return {
      slot: index,
      id: `asset-${index + 1}`,
      name: `${LAYERS[index % LAYERS.length]} asset ${index + 1}`,
      symbol: `A${index + 1}`,
      layer: LAYERS[index % LAYERS.length],
      marketId: index,
      sizeDecimals: 2,
      currentSize: ready({ value: size, decimals: 2 }),
      targetBps: ready(BigInt((index % 9) - 4) * BigInt(100)),
      portfolioBps: ready(BigInt((index % 7) - 3) * BigInt(75)),
      leverageBps: ready(BigInt((index % 5) + 1) * BigInt(10_000)),
      isIsolated: ready(index % 8 === 0),
    };
  });
}

export function makeSnapshot(
  overrides: Partial<PortfolioSnapshot> = {},
): PortfolioSnapshot {
  const snapshot: PortfolioSnapshot = {
    meta: {
      chainId: 999,
      deploymentRelease: "v1",
      blockNumber: BigInt(40_800_000),
      hyperCoreBlockNumber: BigInt(700_000_000),
      blockTimestamp: Math.floor(Date.now() / 1_000),
      parentBlockHash: `0x${"11".repeat(32)}`,
      fetchedAt: Date.now(),
      consistency: "atomic-latest",
      rpcHistoricalState: false,
    },
    account: TEST_ACCOUNT,
    vault: {
      assetSymbol: "USDC",
      shareSymbol: "CAKE",
      equity: ready({ value: BigInt("987654321000"), decimals: 6 }),
      indexValue: ready({ value: BigInt("1234567"), decimals: 6 }),
      change24h: ready({
        bps: BigInt(245),
        source: "CAKE observations",
        sourceUrl: "https://example.com/methodology",
        asOf: Math.floor(Date.now() / 1_000),
        windowStartedAt: Math.floor(Date.now() / 1_000) - 86_400,
        methodology: "Change between independently indexed share-price observations.",
      }),
      feeApy: ready({
        bps: BigInt(84),
        source: "CAKE observations",
        sourceUrl: "https://example.com/methodology",
        asOf: Math.floor(Date.now() / 1_000),
        windowStartedAt: Math.floor(Date.now() / 1_000) - 86_400,
        methodology:
          "Simple non-compounded annualization of fees divided by average equity.",
      }),
      paused: ready(false),
    },
    owner: {
      nativeBalance: ready({ value: BigInt("2000000000000000000"), decimals: 18 }),
      shares: ready({ value: BigInt("125000000000000000000"), decimals: 18 }),
      underlyingBalance: ready({ value: BigInt("154320000"), decimals: 6 }),
      ownershipBps: ready(BigInt(125)),
      rewards: ready([
        { symbol: "HYPE", amount: { value: BigInt("425000000000000000"), decimals: 18 } },
      ]),
      votes: ready({
        votingPower: { value: BigInt("125000000000000000000"), decimals: 18 },
        activeVotes: 2,
        lastVoteAt: Math.floor(Date.now() / 1_000) - 3_600,
      }),
    },
    positions: makeAssetPositions(),
    rebalance: ready({
      phase: "executing",
      progressBps: BigInt(5_500),
      startedAt: Math.floor(Date.now() / 1_000) - 900,
      executableAt: Math.floor(Date.now() / 1_000) - 600,
      completedAt: null,
    }),
    issues: [],
  };

  return { ...snapshot, ...overrides };
}

export function makePartialSnapshot(): PortfolioSnapshot {
  const snapshot = makeSnapshot();
  return {
    ...snapshot,
    owner: {
      ...snapshot.owner,
      rewards: unavailable("Rewards endpoint reverted"),
    },
    issues: [
      {
        field: "owner.rewards",
        code: "call_failed",
        message: "Rewards endpoint reverted",
      },
    ],
  };
}
