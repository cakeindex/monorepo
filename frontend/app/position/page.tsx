import type { Metadata } from "next";
import Link from "next/link";

import { PositionExperience } from "@/features/position";

import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Manage CAKE position",
  description:
    "Review CAKE deposit, withdrawal, reward, settlement, and transaction-history controls.",
};

export default function PositionPage() {
  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <Link className={styles.brand} href="/" aria-label="CAKE home">
          <span aria-hidden="true">C</span>
          <strong>$CAKE</strong>
        </Link>
        <nav aria-label="Application navigation">
          <Link href="/dashboard">Portfolio</Link>
          <Link href="/deposit">Fund a deposit</Link>
          <Link href="/vote">Vote</Link>
        </nav>
      </header>

      <PositionExperience
        availability="unavailable"
        title="Position management is not available yet"
        detail="The versioned vault, rewards, and indexed-history deployment metadata needed by the transaction adapter has not been published. This page will not request a wallet connection or transaction until that deployment is verified."
      />
    </main>
  );
}
