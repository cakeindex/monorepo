import { isAddress, type Address } from "viem";
import { z } from "zod";

import type { SupportedChainId } from "@/lib/contracts/deployments";
import {
  MAX_UINT256,
  NATIVE_HYPE_ADDRESS,
  ZERO_EX_HYPEREVM_CHAIN_ID,
  ZERO_EX_ALLOWANCE_HOLDER,
  ZERO_EX_SETTLER_REGISTRY,
  ZERO_ADDRESS,
  normalizeAddress,
  sameAddress,
} from "./constants";

const addressSchema = z
  .string()
  .refine((value) => isAddress(value, { strict: false }), "Invalid address")
  .refine(
    (value) => !sameAddress(value, ZERO_ADDRESS),
    "Zero address is forbidden",
  )
  .transform((value) => normalizeAddress(value as Address));

const uintStringSchema = z
  .string()
  .regex(/^(0|[1-9][0-9]*)$/, "Expected an unsigned base-10 integer")
  .refine((value) => BigInt(value) <= MAX_UINT256, "Value exceeds uint256");

const positiveUintStringSchema = uintStringSchema.refine(
  (value) => BigInt(value) > 0n,
  "Value must be positive",
);

const tokenDisplaySchema = z.object({
  symbol: z.string().regex(/^[A-Za-z0-9._-]{1,12}$/),
  decimals: z.number().int().min(0).max(36),
});

export const deploymentManifestSchema = z
  .object({
    chainId: z.union([z.literal(998), z.literal(999)]),
    rpcUrl: z
      .url()
      .refine(
        (value) => value.startsWith("https://"),
        "RPC URL must use HTTPS",
      ),
    canonicalUsdc: tokenDisplaySchema.extend({
      symbol: z.literal("USDC"),
      address: addressSchema,
    }),
    cakeVault: tokenDisplaySchema.extend({
      symbol: z.literal("CAKE"),
      address: addressSchema,
    }),
  })
  .strict();

const nativeTokenSchema = tokenDisplaySchema
  .extend({
    kind: z.literal("native"),
    symbol: z.literal("HYPE"),
    decimals: z.literal(18),
    address: z
      .string()
      .transform((value) => value.toLowerCase())
      .pipe(z.literal(NATIVE_HYPE_ADDRESS)),
    minSellAmount: positiveUintStringSchema,
    maxSellAmount: positiveUintStringSchema,
  })
  .strict();

const erc20TokenSchema = tokenDisplaySchema
  .extend({
    kind: z.literal("erc20"),
    name: z.string().trim().min(1).max(40),
    address: addressSchema,
    minSellAmount: positiveUintStringSchema,
    maxSellAmount: positiveUintStringSchema,
  })
  .strict();

const sellTokenSchema = z.discriminatedUnion("kind", [
  nativeTokenSchema,
  erc20TokenSchema,
]);

export const zeroExOnboardingConfigSchema = z
  .object({
    enabled: z.boolean(),
    quoteTtlSeconds: z.number().int().min(10).max(30),
    nativeGasReserveWei: positiveUintStringSchema,
    slippageBps: z
      .object({
        min: z.number().int().min(1).max(500),
        default: z.number().int().min(1).max(500),
        max: z.number().int().min(1).max(500),
      })
      .strict(),
    sellTokens: z.array(sellTokenSchema).min(1).max(32),
  })
  .strict()
  .superRefine((config, context) => {
    if (
      config.slippageBps.min > config.slippageBps.default ||
      config.slippageBps.default > config.slippageBps.max
    ) {
      context.addIssue({
        code: "custom",
        path: ["slippageBps"],
        message: "Expected min <= default <= max",
      });
    }

    const addresses = new Set<string>();
    config.sellTokens.forEach((token, index) => {
      if (BigInt(token.minSellAmount) > BigInt(token.maxSellAmount)) {
        context.addIssue({
          code: "custom",
          path: ["sellTokens", index],
          message: "minSellAmount exceeds maxSellAmount",
        });
      }

      const normalized = token.address.toLowerCase();
      if (addresses.has(normalized)) {
        context.addIssue({
          code: "custom",
          path: ["sellTokens", index, "address"],
          message: "Duplicate sell token",
        });
      }
      addresses.add(normalized);
    });
  });

export type DeploymentManifest = z.infer<typeof deploymentManifestSchema>;
export type ZeroExOnboardingConfig = z.infer<
  typeof zeroExOnboardingConfigSchema
>;
export type SupportedSellToken = ZeroExOnboardingConfig["sellTokens"][number];

export interface RuntimeConfig {
  apiKey: string;
  deployment: DeploymentManifest;
  onboarding: ZeroExOnboardingConfig;
}

export interface PublicOnboardingConfig {
  chainId: SupportedChainId;
  network: "mainnet" | "testnet";
  enabled: boolean;
  canonicalUsdc: DeploymentManifest["canonicalUsdc"];
  cakeVault: DeploymentManifest["cakeVault"];
  sellTokens: SupportedSellToken[];
  quoteTtlSeconds: number;
  nativeGasReserveWei: string;
  slippageBps: ZeroExOnboardingConfig["slippageBps"];
  zeroExContracts: {
    allowanceHolder: Address;
    settlerRegistry: Address;
  };
  capabilities: {
    crossChain: false;
    gasless: false;
  };
}

export interface RuntimeEnvironment {
  ZERO_EX_API_KEY?: string;
  CAKE_DEPLOYMENT_MANIFEST_JSON?: string;
  ZERO_EX_ONBOARDING_CONFIG_JSON?: string;
}

export class RuntimeConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RuntimeConfigError";
  }
}

function parseJson(value: string | undefined, name: string): unknown {
  if (!value) {
    throw new RuntimeConfigError(`${name} is not configured`);
  }

  try {
    return JSON.parse(value) as unknown;
  } catch {
    throw new RuntimeConfigError(`${name} is not valid JSON`);
  }
}

export function loadRuntimeConfig(env: RuntimeEnvironment): RuntimeConfig {
  const deployment = deploymentManifestSchema.safeParse(
    parseJson(
      env.CAKE_DEPLOYMENT_MANIFEST_JSON,
      "CAKE_DEPLOYMENT_MANIFEST_JSON",
    ),
  );
  if (!deployment.success) {
    throw new RuntimeConfigError("Deployment manifest failed validation");
  }

  const onboarding = zeroExOnboardingConfigSchema.safeParse(
    parseJson(
      env.ZERO_EX_ONBOARDING_CONFIG_JSON,
      "ZERO_EX_ONBOARDING_CONFIG_JSON",
    ),
  );
  if (!onboarding.success) {
    throw new RuntimeConfigError("0x onboarding config failed validation");
  }

  const apiKey = env.ZERO_EX_API_KEY?.trim();
  if (onboarding.data.enabled && !apiKey) {
    throw new RuntimeConfigError("ZERO_EX_API_KEY is not configured");
  }
  if (
    onboarding.data.enabled &&
    deployment.data.chainId !== ZERO_EX_HYPEREVM_CHAIN_ID
  ) {
    throw new RuntimeConfigError(
      "0x onboarding can only be enabled on supported HyperEVM mainnet",
    );
  }

  if (
    onboarding.data.sellTokens.some((token) =>
      sameAddress(token.address, deployment.data.canonicalUsdc.address),
    )
  ) {
    throw new RuntimeConfigError("Canonical USDC cannot be a 0x sell token");
  }

  return {
    apiKey: apiKey ?? "",
    deployment: deployment.data,
    onboarding: onboarding.data,
  };
}

export function toPublicOnboardingConfig(
  runtime: RuntimeConfig,
): PublicOnboardingConfig {
  return {
    chainId: runtime.deployment.chainId,
    network:
      runtime.deployment.chainId === ZERO_EX_HYPEREVM_CHAIN_ID
        ? "mainnet"
        : "testnet",
    enabled: runtime.onboarding.enabled,
    canonicalUsdc: runtime.deployment.canonicalUsdc,
    cakeVault: runtime.deployment.cakeVault,
    sellTokens: runtime.onboarding.sellTokens,
    quoteTtlSeconds: runtime.onboarding.quoteTtlSeconds,
    nativeGasReserveWei: runtime.onboarding.nativeGasReserveWei,
    slippageBps: runtime.onboarding.slippageBps,
    zeroExContracts: {
      allowanceHolder: ZERO_EX_ALLOWANCE_HOLDER,
      settlerRegistry: ZERO_EX_SETTLER_REGISTRY,
    },
    capabilities: { crossChain: false, gasless: false },
  };
}

export function findSupportedSellToken(
  runtime: RuntimeConfig,
  address: Address,
): SupportedSellToken | undefined {
  return runtime.onboarding.sellTokens.find((token) =>
    sameAddress(token.address, address),
  );
}
