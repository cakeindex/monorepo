"use client";

import { PrivyProvider } from "@privy-io/react-auth";
import { createConfig, WagmiProvider } from "@privy-io/wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { http } from "viem";

import { createConfiguredChain } from "@/lib/web3/chains";
import type { PublicWeb3Config } from "@/lib/web3/config";

export function WalletProviders({
  children,
  config,
}: {
  children: ReactNode;
  config: PublicWeb3Config;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: 1 },
          mutations: { retry: false },
        },
      }),
  );
  const chain = useMemo(
    () =>
      createConfiguredChain({
        network: config.network,
        rpcUrl: config.chain.rpcUrl,
        explorerUrl: config.chain.explorerUrl,
      }),
    [config],
  );
  const wagmiConfig = useMemo(
    () =>
      createConfig({
        chains: [chain],
        transports: {
          [chain.id]: http(config.chain.rpcUrl),
        },
        ssr: true,
      }),
    [chain, config.chain.rpcUrl],
  );

  return (
    <PrivyProvider
      appId={config.privy.appId}
      clientId={config.privy.clientId}
      config={{
        loginMethods: ["email", "google", "apple", "wallet"],
        appearance: {
          theme: "light",
          accentColor: "#76b900",
          landingHeader: "Sign in to CAKE",
          loginMessage: "Choose email, Google, Apple, or a wallet.",
          walletChainType: "ethereum-only",
          walletList: [
            "detected_ethereum_wallets",
            "metamask",
            "coinbase_wallet",
            "rainbow",
            "wallet_connect",
          ],
        },
        embeddedWallets: {
          ethereum: {
            createOnLogin: "users-without-wallets",
          },
        },
        defaultChain: chain,
        supportedChains: [chain],
      }}
    >
      <QueryClientProvider client={queryClient}>
        <WagmiProvider config={wagmiConfig}>
          {children}
        </WagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
}
