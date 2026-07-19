"use client";

import type { PublicWeb3Config } from "@/lib/web3/config";

import { WalletConsole } from "./wallet-console";
import { WalletProviders } from "./wallet-providers";

export default function WalletClient({ config }: { config: PublicWeb3Config }) {
  return (
    <WalletProviders config={config}>
      <WalletConsole config={config} />
    </WalletProviders>
  );
}
