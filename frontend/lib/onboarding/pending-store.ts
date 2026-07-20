import type { Address, Hash } from "viem";
import { z } from "zod";

import type { SupportedChainId } from "@/lib/contracts/deployments";
import type { SubmittedDeposit, SubmittedSwap } from "./flow";
import {
  HYPEREVM_CHAIN_ID,
  MAX_UINT256,
  normalizeAddress,
} from "@/lib/zero-ex/constants";
import { addressSchema } from "@/lib/zero-ex/schemas";

export const PENDING_ONBOARDING_STORAGE_KEY =
  "cake:zero-ex-onboarding:pending:v1:999";

export function pendingOnboardingStorageKey(chainId: SupportedChainId): string {
  return `cake:zero-ex-onboarding:pending:v1:${chainId}`;
}

const uintStringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/)
  .refine((value) => BigInt(value) <= MAX_UINT256);
const positiveUintStringSchema = uintStringSchema.refine(
  (value) => BigInt(value) > 0n,
);
const hashSchema = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/)
  .transform((value) => value.toLowerCase() as Hash);

function storedStateSchema(chainId: SupportedChainId) {
  return z
    .object({
      version: z.literal(1),
      chainId: z.literal(chainId),
      swap: z
        .object({
          account: addressSchema,
          hash: hashSchema,
          preSwapUsdcBalance: uintStringSchema,
          minimumUsdc: positiveUintStringSchema,
        })
        .strict()
        .nullable(),
      deposit: z
        .object({
          account: addressSchema,
          hash: hashSchema,
          assets: positiveUintStringSchema,
          previewedShares: positiveUintStringSchema,
        })
        .strict()
        .nullable(),
    })
    .strict();
}

export interface PendingOnboardingState {
  swap: SubmittedSwap | null;
  deposit: SubmittedDeposit | null;
}

export function parsePendingOnboardingState(
  raw: string | null,
  chainId: SupportedChainId = HYPEREVM_CHAIN_ID,
): PendingOnboardingState {
  if (!raw || raw.length > 4_096) return { swap: null, deposit: null };
  try {
    const parsed = storedStateSchema(chainId).safeParse(
      JSON.parse(raw) as unknown,
    );
    if (!parsed.success) return { swap: null, deposit: null };
    return {
      swap: parsed.data.swap
        ? {
            account: normalizeAddress(parsed.data.swap.account as Address),
            hash: parsed.data.swap.hash,
            preSwapUsdcBalance: BigInt(parsed.data.swap.preSwapUsdcBalance),
            minimumUsdc: BigInt(parsed.data.swap.minimumUsdc),
          }
        : null,
      deposit: parsed.data.deposit
        ? {
            account: normalizeAddress(parsed.data.deposit.account as Address),
            hash: parsed.data.deposit.hash,
            assets: BigInt(parsed.data.deposit.assets),
            previewedShares: BigInt(parsed.data.deposit.previewedShares),
          }
        : null,
    };
  } catch {
    return { swap: null, deposit: null };
  }
}

export function serializePendingOnboardingState(
  state: PendingOnboardingState,
  chainId: SupportedChainId = HYPEREVM_CHAIN_ID,
): string {
  return JSON.stringify({
    version: 1,
    chainId,
    swap: state.swap
      ? {
          account: state.swap.account,
          hash: state.swap.hash,
          preSwapUsdcBalance: state.swap.preSwapUsdcBalance.toString(),
          minimumUsdc: state.swap.minimumUsdc.toString(),
        }
      : null,
    deposit: state.deposit
      ? {
          account: state.deposit.account,
          hash: state.deposit.hash,
          assets: state.deposit.assets.toString(),
          previewedShares: state.deposit.previewedShares.toString(),
        }
      : null,
  });
}
