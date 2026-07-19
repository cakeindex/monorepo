import { describe, expect, test } from "bun:test";
import {
  encodeAbiParameters,
  encodeFunctionResult,
  multicall3Abi,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";

import type { DeploymentManifest } from "@/lib/contracts/deployments";
import { makeAssetPositions, TEST_ACCOUNT } from "@/test/fixtures";

import {
  createViemAtomicCallExecutor,
  readPortfolioSnapshot,
  type AtomicCallExecutor,
  type AtomicReadRequest,
} from "./read-snapshot";
import {
  ready,
  type AssetDefinition,
  type HistoricalMetricsReader,
} from "./types";

const MULTICALL =
  "0xcA11bde05977b3631167028862bE2a173976CA11" as Address;
const VAULT = "0x2222222222222222222222222222222222222222" as Address;
const GOVERNOR = "0x3333333333333333333333333333333333333333" as Address;
const REWARDS = "0x4444444444444444444444444444444444444444" as Address;

const deployment: DeploymentManifest = {
  schemaVersion: 1,
  release: "v1",
  chainId: 999,
  network: "HyperEVM",
  status: "deployed",
  rpc: {
    defaultUrl: "https://rpc.hyperliquid.xyz/evm",
    historicalState: false,
    webSocket: false,
  },
  infrastructure: {
    multicall3: { address: MULTICALL, blockCreated: 13_051 },
  },
  contracts: {
    vault: {
      address: VAULT,
      abi: "CakeVault@v1",
      assetDecimals: 6,
      assetSymbol: "USDC",
      shareDecimals: 18,
      shareSymbol: "CAKE",
      hyperCoreAccount: VAULT,
      perpDexIndex: 0,
    },
    governor: { address: GOVERNOR, abi: "CakeGovernor@v1" },
    rewards: {
      address: REWARDS,
      abi: "CakeRewards@v1",
      tokenDecimals: 18,
      tokenSymbol: "HYPE",
    },
  },
  assetRegistryVersion: "v1-test",
  historyProvider: {
    name: "Test observations",
    documentationUrl: "https://example.com/methodology",
  },
};

const assets: AssetDefinition[] = makeAssetPositions().map(
  ({
    slot,
    id,
    name,
    symbol,
    layer,
    marketId,
    sizeDecimals,
  }) => ({ slot, id, name, symbol, layer, marketId, sizeDecimals }),
);

function encodedUint(value: bigint, bits: 64 | 256 = 256): Hex {
  return encodeAbiParameters([{ type: `uint${bits}` }], [value]);
}

function resultForLabel(label: string): Hex {
  if (label === "meta.blockNumber") return encodedUint(BigInt(123));
  if (label === "meta.blockTimestamp") return encodedUint(BigInt(1_700_000_000));
  if (label === "meta.parentBlockHash") {
    return encodeAbiParameters(
      [{ type: "bytes32" }],
      [`0x${"ab".repeat(32)}`],
    );
  }
  if (label === "meta.hyperCoreBlockNumber") return encodedUint(BigInt(789), 64);
  if (label === "owner.nativeBalance") return encodedUint(BigInt("2000000000000000000"));
  if (label === "vault.totalAssets") return encodedUint(BigInt(1_000_000_000));
  if (label === "vault.totalSupply") return encodedUint(BigInt("1000000000000000000000"));
  if (label === "owner.shares") return encodedUint(BigInt("250000000000000000000"));
  if (label === "vault.indexValue") return encodedUint(BigInt(1_050_000));
  if (label === "owner.underlyingBalance") return encodedUint(BigInt(250_000_000));
  if (label === "vault.paused") {
    return encodeAbiParameters([{ type: "bool" }], [false]);
  }
  if (label === "owner.rewards") return encodedUint(BigInt("500000000000000000"));
  if (label === "hypercore.marginSummary") {
    return encodeAbiParameters(
      [
        { type: "int64" },
        { type: "uint64" },
        { type: "uint64" },
        { type: "int64" },
      ],
      [BigInt(1_000_000_000), BigInt(100_000_000), BigInt(400_000_000), BigInt(0)],
    );
  }
  if (label.startsWith("position.")) {
    return encodeAbiParameters(
      [
        { type: "int64" },
        { type: "uint64" },
        { type: "int64" },
        { type: "uint32" },
        { type: "bool" },
      ],
      [BigInt(100), BigInt(20_000_000), BigInt(0), 2, false],
    );
  }
  if (label.startsWith("oracle.")) return encodedUint(BigInt(2_000_000), 64);
  throw new Error(`No mock result for ${label}`);
}

function mockExecutor(options: { fail?: string } = {}) {
  const requests: AtomicReadRequest[] = [];
  const execute: AtomicCallExecutor = async (request) => {
    requests.push(request);
    return request.labels.map((label) => ({
      success: label !== options.fail,
      returnData: label === options.fail ? "0x" : resultForLabel(label),
    }));
  };
  return { execute, requests };
}

describe("atomic portfolio reads", () => {
  test("reads all contract and 68 position/oracle pairs in one latest-only call", async () => {
    const mock = mockExecutor();
    const snapshot = await readPortfolioSnapshot({
      account: TEST_ACCOUNT,
      deployment,
      assets,
      execute: mock.execute,
      now: () => 1_700_000_001_000,
    });

    expect(mock.requests).toHaveLength(1);
    const request = mock.requests[0];
    expect(request.blockTag).toBe("latest");
    expect("blockNumber" in request).toBe(false);
    expect(request.multicallAddress).toBe(MULTICALL);
    expect(request.labels.filter((label) => label.startsWith("position."))).toHaveLength(68);
    expect(request.labels.filter((label) => label.startsWith("oracle."))).toHaveLength(68);
    expect(snapshot.positions).toHaveLength(68);
    expect(snapshot.meta.blockNumber).toBe(BigInt(123));
    expect(snapshot.meta.hyperCoreBlockNumber).toBe(BigInt(789));
    expect(snapshot.meta.consistency).toBe("atomic-latest");
    expect(snapshot.owner.ownershipBps).toEqual(ready(BigInt(2_500)));
    expect(snapshot.owner.underlyingBalance).toEqual(
      ready({ value: BigInt(250_000_000), decimals: 6 }),
    );

    const firstPositionCall = request.calls[
      request.labels.findIndex((label) => label.startsWith("position."))
    ];
    expect(firstPositionCall.callData).toHaveLength(130);
  });

  test("retains a partial inner failure without discarding successful values", async () => {
    const mock = mockExecutor({ fail: "vault.paused" });
    const snapshot = await readPortfolioSnapshot({
      account: TEST_ACCOUNT,
      deployment,
      assets,
      execute: mock.execute,
    });
    expect(snapshot.vault.equity.status).toBe("ready");
    expect(snapshot.vault.paused.status).toBe("error");
    expect(snapshot.issues.some((issue) => issue.field === "vault.paused")).toBe(true);
  });

  test("rejects snapshots without in-call block identity", async () => {
    const mock = mockExecutor({ fail: "meta.blockNumber" });
    await expect(
      readPortfolioSnapshot({
        account: TEST_ACCOUNT,
        deployment,
        assets,
        execute: mock.execute,
      }),
    ).rejects.toThrow("missing required metadata");
  });

  test("merges historical performance but rejects mismatched current governance state", async () => {
    const mock = mockExecutor();
    const history: HistoricalMetricsReader = {
      providerName: "Test indexer",
      async read() {
        return {
          change24h: ready({
            bps: BigInt(100),
            source: "Test indexer",
            sourceUrl: "https://example.com/methodology",
            asOf: 1_700_000_000,
            windowStartedAt: 1_699_913_600,
            methodology: "Indexed observations",
          }),
          feeApy: ready({
            bps: BigInt(25),
            source: "Test indexer",
            sourceUrl: "https://example.com/methodology",
            asOf: 1_700_000_000,
            windowStartedAt: 1_699_913_600,
            methodology: "Indexed fee accrual divided by average equity",
          }),
          targets: new Map([["asset-1", BigInt(500)]]),
          votes: ready({
            votingPower: { value: BigInt(1), decimals: 18 },
            activeVotes: 1,
            lastVoteAt: null,
          }),
          rebalance: ready({
            phase: "queued",
            progressBps: BigInt(0),
            startedAt: null,
            executableAt: null,
            completedAt: null,
          }),
          currentEvmBlockNumber: BigInt(122),
        };
      },
    };

    const snapshot = await readPortfolioSnapshot({
      account: TEST_ACCOUNT,
      deployment,
      assets,
      execute: mock.execute,
      history,
    });
    expect(snapshot.vault.change24h.status).toBe("ready");
    expect(snapshot.positions[0].targetBps.status).toBe("unavailable");
    expect(snapshot.owner.votes.status).toBe("unavailable");
    expect(snapshot.rebalance.status).toBe("unavailable");
    expect(snapshot.issues.some((issue) => issue.code === "snapshot_mismatch")).toBe(true);
  });

  test("isolates history provider failures from the current snapshot", async () => {
    const mock = mockExecutor();
    const history: HistoricalMetricsReader = {
      providerName: "Broken indexer",
      async read() {
        throw new Error("Indexer unavailable");
      },
    };
    const snapshot = await readPortfolioSnapshot({
      account: TEST_ACCOUNT,
      deployment,
      assets,
      execute: mock.execute,
      history,
    });
    expect(snapshot.vault.equity.status).toBe("ready");
    expect(snapshot.vault.change24h.status).toBe("unsupported");
    expect(snapshot.issues.some((issue) => issue.field === "history")).toBe(true);
  });
});

describe("viem executor", () => {
  test("sends one unbatched latest eth_call with no historical tag", async () => {
    let callArguments: Record<string, unknown> | undefined;
    const data = encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result: [{ success: true, returnData: "0x" }],
    });
    const client = {
      async call(args: Record<string, unknown>) {
        callArguments = args;
        return { data };
      },
    } as unknown as PublicClient;
    const execute = createViemAtomicCallExecutor(client);
    const result = await execute({
      multicallAddress: MULTICALL,
      blockTag: "latest",
      calls: [{ target: VAULT, allowFailure: true, callData: "0x" }],
      labels: ["test"],
    });

    expect(result).toHaveLength(1);
    expect(callArguments?.blockTag).toBe("latest");
    expect(callArguments?.batch).toBe(false);
    expect(callArguments?.gas).toBe(BigInt(2_000_000));
    expect("blockNumber" in (callArguments ?? {})).toBe(false);
  });
});
