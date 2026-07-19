import { defineChain, type Chain } from "viem";

import { getDeploymentManifest } from "@/lib/contracts/deployments";

export type HyperEvmNetwork = "mainnet" | "testnet";

export const HYPEREVM_CORE_WRITER_ADDRESS =
  "0x3333333333333333333333333333333333333333" as const;

// Observed on both official HyperEVM RPCs on 2026-07-18. Pinning this
// fingerprint distinguishes HyperEVM mainnet from other networks using id 999.
export const HYPEREVM_CORE_WRITER_RUNTIME_HASH =
  "0xba098fb2aaeb70bd4ec2ee44904a14009e95de0d93010f20026dcc1570e6a291" as const;

const mainnetDeployment = getDeploymentManifest(999);
const testnetDeployment = getDeploymentManifest(998);

if (!mainnetDeployment || !testnetDeployment) {
  throw new Error("Missing a required HyperEVM deployment manifest");
}

export const hyperEvmMainnet = defineChain({
  id: 999,
  name: mainnetDeployment.network,
  nativeCurrency: {
    name: "HYPE",
    symbol: "HYPE",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [mainnetDeployment.rpc.defaultUrl],
    },
  },
  blockExplorers: {
    default: {
      name: "HyperEVMScan",
      url: "https://hyperevmscan.io",
    },
  },
  contracts: {
    multicall3: {
      address: mainnetDeployment.infrastructure.multicall3.address,
      blockCreated: mainnetDeployment.infrastructure.multicall3.blockCreated,
    },
  },
});

export const hyperEvmTestnet = defineChain({
  id: 998,
  name: testnetDeployment.network,
  nativeCurrency: {
    name: "HYPE",
    symbol: "HYPE",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: [testnetDeployment.rpc.defaultUrl],
    },
  },
  contracts: {
    multicall3: {
      address: testnetDeployment.infrastructure.multicall3.address,
      blockCreated: testnetDeployment.infrastructure.multicall3.blockCreated,
    },
  },
  testnet: true,
});

// Compatibility aliases for the contract-data branch. These point to the
// same canonical objects used by Privy and wagmi.
export const cakeHyperEvm = hyperEvmMainnet;
export const cakeHyperEvmTestnet = hyperEvmTestnet;

export const HYPEREVM_CHAINS = {
  mainnet: hyperEvmMainnet,
  testnet: hyperEvmTestnet,
} as const satisfies Record<HyperEvmNetwork, Chain>;

export function createConfiguredChain(input: {
  network: HyperEvmNetwork;
  rpcUrl: string;
  explorerUrl?: string;
}): Chain {
  const baseChain = HYPEREVM_CHAINS[input.network];

  return defineChain({
    ...baseChain,
    rpcUrls: {
      default: {
        http: [input.rpcUrl],
      },
    },
    ...(input.explorerUrl
      ? {
          blockExplorers: {
            default: {
              name:
                input.network === "mainnet"
                  ? "HyperEVMScan"
                  : "Configured explorer",
              url: input.explorerUrl,
            },
          },
        }
      : { blockExplorers: undefined }),
  });
}
