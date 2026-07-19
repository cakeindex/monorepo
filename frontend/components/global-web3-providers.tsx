"use client";

import type { ReactNode } from "react";

import { WalletProviders } from "@/components/wallet-providers";
import type { PublicWeb3Config } from "@/lib/web3/config";

/**
 * Global wallet provider boundary. When the public web3 configuration is not
 * enabled (missing or invalid), children render without Privy/wagmi so the
 * public site keeps working instead of crashing behind a config error.
 */
export function GlobalWeb3Providers({
  children,
  config,
}: {
  children: ReactNode;
  config: PublicWeb3Config | null;
}) {
  if (!config) {
    return <>{children}</>;
  }

  return <WalletProviders config={config}>{children}</WalletProviders>;
}
