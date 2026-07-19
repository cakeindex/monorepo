import { isAddress, type Address, type Hex } from "viem";
import { z } from "zod";

import {
  HYPEREVM_CHAIN_ID,
  MAX_UINT256,
  ZERO_ADDRESS,
  normalizeAddress,
  sameAddress,
} from "./constants";

export const addressSchema = z
  .string()
  .refine((value) => isAddress(value, { strict: false }), "Invalid address")
  .refine((value) => !sameAddress(value, ZERO_ADDRESS), "Zero address is forbidden")
  .transform((value) => normalizeAddress(value as Address));

export const uintStringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/, "Expected an unsigned base-10 integer")
  .refine((value) => BigInt(value) <= MAX_UINT256, "Value exceeds uint256");

export const positiveUintStringSchema = uintStringSchema.refine(
  (value) => BigInt(value) > 0n,
  "Value must be positive",
);

export const hexDataSchema = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})+$/, "Expected non-empty hex calldata")
  .max(262_146)
  .transform((value) => value.toLowerCase() as Hex);

export const quoteRequestSchema = z
  .object({
    kind: z.enum(["price", "quote"]),
    taker: addressSchema,
    sellToken: addressSchema,
    sellAmount: positiveUintStringSchema,
    slippageBps: z.number().int().min(1).max(500),
  })
  .strict();

const feeSchema = z
  .object({
    amount: uintStringSchema.nullable(),
    token: addressSchema,
    type: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/),
  })
  .strip();

const allowanceIssueSchema = z
  .object({
    actual: uintStringSchema.nullable(),
    spender: addressSchema,
  })
  .strip();

const balanceIssueSchema = z
  .object({
    token: addressSchema,
    actual: uintStringSchema.nullable(),
    expected: uintStringSchema.nullable(),
  })
  .strip();

const routeSchema = z
  .object({
    fills: z
      .array(
        z
          .object({
            from: addressSchema,
            to: addressSchema,
            source: z.string().trim().min(1).max(64),
            proportionBps: uintStringSchema.nullable(),
          })
          .strip(),
      )
      .max(256),
    tokens: z
      .array(
        z
          .object({
            address: addressSchema,
            symbol: z.string().trim().min(1).max(24),
          })
          .strip(),
      )
      .max(128),
  })
  .strip();

const taxMetadataSchema = z
  .object({
    buyTaxBps: uintStringSchema.nullable().optional(),
    sellTaxBps: uintStringSchema.nullable().optional(),
    transferTaxBps: uintStringSchema.nullable().optional(),
  })
  .strip();

const transactionSchema = z
  .object({
    to: addressSchema,
    data: hexDataSchema,
    gas: positiveUintStringSchema.nullable(),
    gasPrice: positiveUintStringSchema.nullable(),
    value: uintStringSchema.nullable(),
  })
  .strip();

export const upstreamSwapResponseSchema = z
  .object({
    allowanceTarget: addressSchema.nullable().optional(),
    blockNumber: uintStringSchema.nullable().optional(),
    buyAmount: positiveUintStringSchema.nullable().optional(),
    buyToken: addressSchema.optional(),
    fees: z
      .object({
        integratorFee: feeSchema.nullable().optional(),
        integratorFees: z.array(feeSchema).max(16).nullable().optional(),
        zeroExFee: feeSchema.nullable().optional(),
        gasFee: feeSchema.nullable().optional(),
      })
      .strip()
      .optional(),
    gas: positiveUintStringSchema.nullable().optional(),
    gasPrice: positiveUintStringSchema.nullable().optional(),
    issues: z
      .object({
        allowance: allowanceIssueSchema.nullable().optional(),
        balance: balanceIssueSchema.nullable().optional(),
        simulationIncomplete: z.boolean().optional(),
        invalidSourcesPassed: z.array(z.string().max(64)).max(64).optional(),
      })
      .strip()
      .optional(),
    liquidityAvailable: z.boolean(),
    minBuyAmount: positiveUintStringSchema.nullable().optional(),
    mode: z.string().max(24).optional(),
    route: routeSchema.optional(),
    sellAmount: positiveUintStringSchema.nullable().optional(),
    sellToken: addressSchema.optional(),
    tokenMetadata: z
      .object({
        buyToken: taxMetadataSchema,
        sellToken: taxMetadataSchema,
      })
      .strip()
      .optional(),
    totalNetworkFee: uintStringSchema.nullable().optional(),
    transaction: transactionSchema.optional(),
    zid: z.string().regex(/^0x[0-9a-fA-F]{1,128}$/).optional(),
  })
  .strip();

export type QuoteRequest = z.infer<typeof quoteRequestSchema>;
export type UpstreamSwapResponse = z.infer<typeof upstreamSwapResponseSchema>;

export interface RequestEnvelope {
  chainId: typeof HYPEREVM_CHAIN_ID;
  taker: Address;
  recipient: Address;
  sellToken: Address;
  buyToken: Address;
  sellAmount: string;
  slippageBps: number;
}

export interface NormalizedFee {
  amount: string;
  token: Address;
  type: string;
}

export interface NormalizedIssues {
  allowance: { actual: string | null; spender: Address } | null;
  balance: {
    token: Address;
    actual: string | null;
    expected: string | null;
  } | null;
  simulationIncomplete: boolean;
  invalidSourcesPassed: string[];
}

export interface NormalizedRoute {
  fills: Array<{
    from: Address;
    to: Address;
    source: string;
    proportionBps: string | null;
  }>;
  tokens: Array<{ address: Address; symbol: string }>;
}

export interface NormalizedTransaction {
  to: Address;
  data: Hex;
  gas: string;
  gasPrice: string;
  value: string;
}

const normalizedFeeSchema = z
  .object({
    amount: uintStringSchema,
    token: addressSchema,
    type: z.string().regex(/^[A-Za-z0-9._-]{1,32}$/),
  })
  .strict();

const normalizedTaxMetadataSchema = z
  .object({
    buyTaxBps: uintStringSchema.nullable(),
    sellTaxBps: uintStringSchema.nullable(),
    transferTaxBps: uintStringSchema.nullable(),
  })
  .strict();

export const zeroExQuoteEnvelopeSchema = z
  .object({
    kind: z.enum(["price", "quote"]),
    issuedAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
    expiresAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
    expiryBasis: z.literal("local-staleness-window"),
    request: z
      .object({
        chainId: z.literal(HYPEREVM_CHAIN_ID),
        taker: addressSchema,
        recipient: addressSchema,
        sellToken: addressSchema,
        buyToken: addressSchema,
        sellAmount: positiveUintStringSchema,
        slippageBps: z.number().int().min(1).max(500),
      })
      .strict(),
    quote: z
      .object({
        allowanceTarget: addressSchema.nullable(),
        blockNumber: uintStringSchema.nullable(),
        buyAmount: positiveUintStringSchema,
        minBuyAmount: positiveUintStringSchema,
        sellAmount: positiveUintStringSchema,
        buyToken: addressSchema,
        sellToken: addressSchema,
        fees: z
          .object({
            integrator: z.array(normalizedFeeSchema).max(16),
            zeroEx: normalizedFeeSchema.nullable(),
            gas: normalizedFeeSchema.nullable(),
          })
          .strict(),
        issues: z
          .object({
            allowance: z
              .object({
                actual: uintStringSchema.nullable(),
                spender: addressSchema,
              })
              .strict()
              .nullable(),
            balance: z
              .object({
                token: addressSchema,
                actual: uintStringSchema.nullable(),
                expected: uintStringSchema.nullable(),
              })
              .strict()
              .nullable(),
            simulationIncomplete: z.boolean(),
            invalidSourcesPassed: z.array(z.string().max(64)).max(64),
          })
          .strict(),
        route: z
          .object({
            fills: z
              .array(
                z
                  .object({
                    from: addressSchema,
                    to: addressSchema,
                    source: z.string().trim().min(1).max(64),
                    proportionBps: uintStringSchema.nullable(),
                  })
                  .strict(),
              )
              .max(256),
            tokens: z
              .array(
                z
                  .object({
                    address: addressSchema,
                    symbol: z.string().trim().min(1).max(24),
                  })
                  .strict(),
              )
              .max(128),
          })
          .strict(),
        tokenMetadata: z
          .object({
            buyToken: normalizedTaxMetadataSchema,
            sellToken: normalizedTaxMetadataSchema,
          })
          .strict(),
        totalNetworkFee: uintStringSchema.nullable(),
        estimatedGas: positiveUintStringSchema,
        gasPrice: positiveUintStringSchema,
        transaction: z
          .object({
            to: addressSchema,
            data: hexDataSchema,
            gas: positiveUintStringSchema,
            gasPrice: positiveUintStringSchema,
            value: uintStringSchema,
          })
          .strict()
          .nullable(),
        zid: z.string().regex(/^0x[0-9a-fA-F]{1,128}$/).nullable(),
      })
      .strict(),
    priceImpact: z
      .object({
        status: z.literal("unavailable"),
        reason: z.literal(
          "0x Swap API v2 does not provide a price-impact estimate",
        ),
      })
      .strict(),
  })
  .strict()
  .superRefine((envelope, context) => {
    const issuedAt = Date.parse(envelope.issuedAt);
    const expiresAt = Date.parse(envelope.expiresAt);
    const lifetime = expiresAt - issuedAt;
    if (lifetime < 10_000 || lifetime > 30_000) {
      context.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message: "Quote staleness window must be between 10 and 30 seconds",
      });
    }
  });

export type ZeroExQuoteEnvelope = z.infer<typeof zeroExQuoteEnvelopeSchema>;
