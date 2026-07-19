"use client";

import type { PublicWeb3Config } from "@/lib/web3/config";

import { WalletConsole } from "./wallet-console";

export default function WalletClient({ config }: { config: PublicWeb3Config }) {
  return <WalletConsole config={config} />;
}
