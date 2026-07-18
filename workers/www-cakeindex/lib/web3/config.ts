import { createConfig, http } from "wagmi";
import { injected } from "wagmi/connectors";
import { defineChain } from "viem";
import { hyperEvm, hyperliquidEvmTestnet } from "viem/chains";

import { getDeploymentManifest } from "@/lib/contracts/deployments";

const testnetDeployment = getDeploymentManifest(998);
if (!testnetDeployment) throw new Error("Missing HyperEVM testnet manifest");

export const cakeHyperEvmTestnet = defineChain({
  ...hyperliquidEvmTestnet,
  contracts: {
    multicall3: {
      address: testnetDeployment.infrastructure.multicall3.address,
      blockCreated: testnetDeployment.infrastructure.multicall3.blockCreated,
    },
  },
});

export const wagmiConfig = createConfig({
  chains: [hyperEvm, cakeHyperEvmTestnet],
  connectors: [injected()],
  transports: {
    [hyperEvm.id]: http(),
    [cakeHyperEvmTestnet.id]: http(),
  },
  ssr: true,
});

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig;
  }
}
