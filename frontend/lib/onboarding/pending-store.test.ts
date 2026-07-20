import { describe, expect, test } from "bun:test";
import type { Address, Hash } from "viem";

import {
  parsePendingOnboardingState,
  pendingOnboardingStorageKey,
  serializePendingOnboardingState,
} from "./pending-store";

const ACCOUNT = "0x1000000000000000000000000000000000000001" as Address;
const SWAP_HASH = `0x${"11".repeat(32)}` as Hash;
const DEPOSIT_HASH = `0x${"22".repeat(32)}` as Hash;

describe("pending onboarding transaction storage", () => {
  test("round-trips swap and deposit hashes without losing bigint fields", () => {
    const state = {
      swap: {
        account: ACCOUNT,
        hash: SWAP_HASH,
        preSwapUsdcBalance: 0n,
        minimumUsdc: 9_000_000n,
      },
      deposit: {
        account: ACCOUNT,
        hash: DEPOSIT_HASH,
        assets: 10_000_000n,
        previewedShares: 20_000_000n,
      },
    };

    expect(
      parsePendingOnboardingState(serializePendingOnboardingState(state)),
    ).toEqual(state);
  });

  test("fails closed on malformed, oversized, or wrong-chain browser data", () => {
    expect(parsePendingOnboardingState("not-json")).toEqual({
      swap: null,
      deposit: null,
    });
    expect(parsePendingOnboardingState("x".repeat(4_097))).toEqual({
      swap: null,
      deposit: null,
    });
    expect(
      parsePendingOnboardingState(
        JSON.stringify({ version: 1, chainId: 1, swap: null, deposit: null }),
      ),
    ).toEqual({ swap: null, deposit: null });
  });

  test("rejects zero amounts and non-transaction hashes", () => {
    expect(
      parsePendingOnboardingState(
        JSON.stringify({
          version: 1,
          chainId: 999,
          swap: {
            account: ACCOUNT,
            hash: "0x1234",
            preSwapUsdcBalance: "0",
            minimumUsdc: "0",
          },
          deposit: null,
        }),
      ),
    ).toEqual({ swap: null, deposit: null });
  });

  test("namespaces and validates pending state by product network", () => {
    const state = {
      swap: null,
      deposit: {
        account: ACCOUNT,
        hash: DEPOSIT_HASH,
        assets: 1n,
        previewedShares: 2n,
      },
    };
    const testnet = serializePendingOnboardingState(state, 998);

    expect(pendingOnboardingStorageKey(998)).not.toBe(
      pendingOnboardingStorageKey(999),
    );
    expect(parsePendingOnboardingState(testnet, 998)).toEqual(state);
    expect(parsePendingOnboardingState(testnet, 999)).toEqual({
      swap: null,
      deposit: null,
    });
  });
});
