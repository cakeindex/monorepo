import { describe, expect, test } from "bun:test";

import {
  encodeFunctionData,
  getAddress,
  keccak256,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { ViemProtocolGateway } from "../src/chain/viem-gateway.ts";
import { rebalanceControllerAbi } from "../src/chain/abi.ts";
import type { SignedAction } from "../src/domain.ts";

const PRIVATE_KEY = `0x${"00".repeat(31)}01` as Hex;
const OTHER_PRIVATE_KEY = `0x${"00".repeat(31)}02` as Hex;
const account = privateKeyToAccount(PRIVATE_KEY);
const controller = getAddress("0x1000000000000000000000000000000000000001");
const vault = getAddress("0x2000000000000000000000000000000000000002");
const stateHash = keccak256(toHex("state"));

function gateway(keeper = account.address): ViemProtocolGateway {
  return new ViemProtocolGateway({
    confirmations: 2,
    controller,
    expectedInterfaceVersion: 1n,
    keeper,
    maximumFeePerGas: 10_000_000_000n,
    network: "testnet",
    rpcTimeoutMs: 1_000,
    rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
    vault,
  });
}

async function signedAction(
  privateKey: Hex = PRIVATE_KEY,
  chainId = 998,
): Promise<SignedAction> {
  const signer = privateKeyToAccount(privateKey);
  const maxOperations = 8;
  const data = encodeFunctionData({
    abi: rebalanceControllerAbi,
    args: [stateHash, maxOperations],
    functionName: "advanceRebalance",
  });
  const rawTransaction = await signer.signTransaction({
    chainId,
    data,
    gas: 500_000n,
    maxFeePerGas: 10_000_000_000n,
    maxPriorityFeePerGas: 0n,
    nonce: 7,
    to: controller,
    type: "eip1559",
    value: 0n,
  });
  return {
    action: 2,
    actionKey: keccak256(toHex("action")),
    epoch: 42n,
    gasLimit: 500_000n,
    maxFeePerGas: 10_000_000_000n,
    maxOperations,
    nonce: 7,
    phase: 2,
    planHash: keccak256(toHex("plan")),
    rawTransaction,
    stateHash,
    stateVersion: 3n,
    transactionHash: keccak256(rawTransaction),
  };
}

describe("ViemProtocolGateway persisted transaction policy", () => {
  test("accepts only exact approved signer, chain, destination, calldata, and bounds", async () => {
    const action = await signedAction();
    await expect(gateway().validateSignedAction(action)).resolves.toBeUndefined();

    await expect(
      gateway().validateSignedAction({
        ...action,
        stateHash: keccak256(toHex("different state")),
      }),
    ).rejects.toMatchObject({ reason: "deployment_mismatch" });
    await expect(
      gateway().validateSignedAction({ ...action, gasLimit: action.gasLimit + 1n }),
    ).rejects.toMatchObject({ reason: "deployment_mismatch" });
  });

  test("rejects bytes signed by another keeper or for another chain", async () => {
    await expect(
      gateway().validateSignedAction(await signedAction(OTHER_PRIVATE_KEY)),
    ).rejects.toMatchObject({ reason: "deployment_mismatch" });
    await expect(
      gateway().validateSignedAction(await signedAction(PRIVATE_KEY, 999)),
    ).rejects.toMatchObject({ reason: "deployment_mismatch" });
  });
});

describe("ViemProtocolGateway chain checkpoint policy", () => {
  test("rejects an RPC whose historical checkpoint hash differs", async () => {
    const expectedHash = keccak256(toHex("approved checkpoint"));
    const observedHash = keccak256(toHex("fork checkpoint"));
    const zeroHash = `0x${"00".repeat(32)}`;
    const logsBloom = `0x${"00".repeat(256)}`;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const body = (await request.json()) as {
          id: number;
          method: string;
        };
        const result =
          body.method === "eth_chainId"
            ? "0x3e6"
            : {
                baseFeePerGas: "0x1",
                difficulty: "0x0",
                extraData: "0x",
                gasLimit: "0x1e8480",
                gasUsed: "0x0",
                hash: observedHash,
                logsBloom,
                miner: "0x0000000000000000000000000000000000000000",
                mixHash: zeroHash,
                nonce: "0x0000000000000000",
                number: "0x7b",
                parentHash: zeroHash,
                receiptsRoot: zeroHash,
                sha3Uncles: zeroHash,
                size: "0x1",
                stateRoot: zeroHash,
                timestamp: "0x1",
                totalDifficulty: "0x0",
                transactions: [],
                transactionsRoot: zeroHash,
                uncles: [],
              };
        return Response.json({ id: body.id, jsonrpc: "2.0", result });
      },
    });
    try {
      const checkpointGateway = new ViemProtocolGateway({
        confirmations: 1,
        controller,
        expectedCheckpoint: {
          blockHash: expectedHash,
          blockNumber: 123n,
        },
        expectedInterfaceVersion: 1n,
        keeper: account.address,
        maximumFeePerGas: 10_000_000_000n,
        network: "testnet",
        rpcTimeoutMs: 1_000,
        rpcUrl: `http://127.0.0.1:${server.port}`,
        vault,
      });
      await expect(checkpointGateway.validateDeployment()).rejects.toMatchObject({
        reason: "chain_mismatch",
        retryable: false,
      });
    } finally {
      await server.stop(true);
    }
  });
});
