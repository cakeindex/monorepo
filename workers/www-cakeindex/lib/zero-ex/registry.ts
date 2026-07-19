import {
  decodeFunctionResult,
  encodeFunctionData,
  isAddress,
  type Address,
  type Hex,
} from "viem";
import { z } from "zod";

import {
  ZERO_EX_SETTLER_REGISTRY,
  ZERO_EX_TAKER_SETTLER_FEATURE_ID,
  ZERO_ADDRESS,
  normalizeAddress,
} from "./constants";
import { OnboardingError } from "./errors";
import { settlerRegistryAbi } from "./constants";

export interface RegistryReader {
  readGenuineSettlers(
    candidates?: ReadonlySet<Address>,
  ): Promise<ReadonlySet<Address>>;
}

export interface RpcCallPort {
  call(to: Address, data: Hex): Promise<Hex>;
}

const rpcResponseSchema = z.union([
  z.object({
    jsonrpc: z.literal("2.0"),
    id: z.number(),
    result: z.string().regex(/^0x[0-9a-fA-F]*$/),
  }),
  z.object({
    jsonrpc: z.literal("2.0"),
    id: z.number(),
    error: z.object({ code: z.number(), message: z.string() }),
  }),
]);

export function createHttpRpcCallPort(
  rpcUrl: string,
  fetchImpl: typeof fetch = fetch,
): RpcCallPort {
  let nextId = 1;

  return {
    async call(to, data) {
      const id = nextId++;
      let response: Response;
      try {
        response = await fetchImpl(rpcUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "eth_call",
            params: [{ to, data }, "latest"],
          }),
          cache: "no-store",
          signal: AbortSignal.timeout(8_000),
        });
      } catch (error) {
        throw new OnboardingError(
          "RPC_ERROR",
          "Could not verify the current 0x Settler deployment.",
          { cause: error, status: 502 },
        );
      }

      if (!response.ok) {
        throw new OnboardingError(
          "RPC_ERROR",
          "Could not verify the current 0x Settler deployment.",
          { status: 502 },
        );
      }

      let json: unknown;
      try {
        json = JSON.parse(await response.text()) as unknown;
      } catch (error) {
        throw new OnboardingError(
          "RPC_ERROR",
          "The HyperEVM RPC returned an invalid response.",
          { cause: error, status: 502 },
        );
      }

      const parsed = rpcResponseSchema.safeParse(json);
      if (!parsed.success || "error" in parsed.data) {
        throw new OnboardingError(
          "RPC_ERROR",
          "0x Settler verification failed closed; retry before swapping.",
          { status: 502 },
        );
      }

      return parsed.data.result as Hex;
    },
  };
}

export function createRegistryReader(rpc: RpcCallPort): RegistryReader {
  return {
    async readGenuineSettlers(candidates = new Set<Address>()) {
      const ownerData = encodeFunctionData({
        abi: settlerRegistryAbi,
        functionName: "ownerOf",
        args: [ZERO_EX_TAKER_SETTLER_FEATURE_ID],
      });
      // ownerOf reverting means 0x has paused the feature. Do not proceed.
      const ownerResult = await rpc.call(ZERO_EX_SETTLER_REGISTRY, ownerData);

      let current: Address;
      try {
        current = decodeFunctionResult({
          abi: settlerRegistryAbi,
          functionName: "ownerOf",
          data: ownerResult,
        });
      } catch (error) {
        throw new OnboardingError(
          "RPC_ERROR",
          "The 0x Settler registry returned malformed contract data.",
          { cause: error, status: 502 },
        );
      }

      if (
        !isAddress(current) ||
        current.toLowerCase() === ZERO_ADDRESS
      ) {
        throw new OnboardingError(
          "RPC_ERROR",
          "The 0x Settler registry returned an invalid address.",
          { status: 502 },
        );
      }

      const normalizedCurrent = normalizeAddress(current);
      const genuine = new Set<Address>([normalizedCurrent]);
      const needsPrevious = [...candidates].some(
        (candidate) => normalizeAddress(candidate) !== normalizedCurrent,
      );
      if (!needsPrevious) return genuine;

      // The deployed HyperEVM registry can revert for prev(2) when there is no
      // dwell-window predecessor. Only consult it when the quote is not using
      // ownerOf(2); a revert then correctly rejects that non-current target.
      const previousData = encodeFunctionData({
        abi: settlerRegistryAbi,
        functionName: "prev",
        args: [ZERO_EX_TAKER_SETTLER_FEATURE_ID],
      });
      const previousResult = await rpc.call(
        ZERO_EX_SETTLER_REGISTRY,
        previousData,
      );
      let previous: Address;
      try {
        previous = decodeFunctionResult({
          abi: settlerRegistryAbi,
          functionName: "prev",
          data: previousResult,
        });
      } catch (error) {
        throw new OnboardingError(
          "RPC_ERROR",
          "The 0x Settler registry returned malformed contract data.",
          { cause: error, status: 502 },
        );
      }
      if (!isAddress(previous) || previous.toLowerCase() === ZERO_ADDRESS) {
        throw new OnboardingError(
          "RPC_ERROR",
          "The 0x Settler registry returned an invalid previous address.",
          { status: 502 },
        );
      }
      genuine.add(normalizeAddress(previous));
      return genuine;
    },
  };
}
