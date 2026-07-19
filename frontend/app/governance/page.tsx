import type { Metadata } from "next";

import { BasketWeightBoard } from "@/components/governance/basket-weight-board";
import { NextEpochVote } from "@/components/governance/next-epoch-vote";

import styles from "@/components/governance/governance.module.css";

export const metadata: Metadata = {
  title: "Governance · Weight & Epoch Votes | CAKE Index",
  description:
    "Weight the CAKE basket across its active assets and pick the 2 assets per layer for the next 28-day epoch.",
};

export default function GovernancePage() {
  return (
    <main className={styles.page}>
      <div className={styles.hero}>
        <p className={styles.eyebrow}>Crowd governance</p>
        <h1>Steer the cake.</h1>
        <p>
          Two signals shape the index: how the active assets are weighted, and
          which 2 assets per layer go active at the next 28-day epoch. Votes are
          weighted by your CAKE shares — preview only, nothing is broadcast.
        </p>
      </div>
      <BasketWeightBoard />
      <NextEpochVote />
    </main>
  );
}
