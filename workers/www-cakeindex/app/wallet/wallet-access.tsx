"use client";

import dynamic from "next/dynamic";

import type { PublicWeb3Config } from "@/lib/web3/config";

import styles from "./wallet.module.css";

const WalletClient = dynamic(() => import("./wallet-client"), {
  ssr: false,
  loading: () => (
    <section className={styles.panel} aria-live="polite">
      <h2>Wallet access</h2>
      <p>Loading secure wallet support…</p>
    </section>
  ),
});

export function WalletAccess({ config }: { config: PublicWeb3Config }) {
  return <WalletClient config={config} />;
}
