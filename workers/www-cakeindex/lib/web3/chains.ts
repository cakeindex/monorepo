import { defineChain, type Chain } from "viem";

export type HyperEvmNetwork = "mainnet" | "testnet";

export const HYPEREVM_CORE_WRITER_ADDRESS =
  "0x3333333333333333333333333333333333333333" as const;

// Observed on both official HyperEVM RPCs on 2026-07-18. Pinning this
// fingerprint distinguishes HyperEVM mainnet from other networks using id 999.
export const HYPEREVM_CORE_WRITER_RUNTIME_HASH =
  "0xba098fb2aaeb70bd4ec2ee44904a14009e95de0d93010f20026dcc1570e6a291" as const;

export const hyperEvmMainnet = defineChain({
  id: 999,
  name: "HyperEVM",
  nativeCurrency: {
    name: "HYPE",
    symbol: "HYPE",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: ["https://rpc.hyperliquid.xyz/evm"],
    },
  },
  blockExplorers: {
    default: {
      name: "HyperEVMScan",
      url: "https://hyperevmscan.io",
    },
  },
});

export const hyperEvmTestnet = defineChain({
  id: 998,
  name: "Hyperliquid EVM Testnet",
  nativeCurrency: {
    name: "HYPE",
    symbol: "HYPE",
    decimals: 18,
  },
  rpcUrls: {
    default: {
      http: ["https://rpc.hyperliquid-testnet.xyz/evm"],
    },
  },
  testnet: true,
});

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
