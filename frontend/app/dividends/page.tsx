import type { Metadata } from "next";
import { Suspense } from "react";

import { DividendsTracker } from "@/components/dividends/dividends-tracker";

import styles from "@/components/dividends/dividends.module.css";

export const metadata: Metadata = {
  title: "CAKE Dividends · Fee Accrual",
  description:
    "Track unclaimed CAKE dividends, compound them back into more CAKE, or withdraw — plus the live fee flow of every active asset.",
};

export default function DividendsPage() {
  return (
    <main className={styles.page}>
      <div className={styles.hero}>
        <p className={styles.eyebrow}>Dividends</p>
        <h1>Fees, streaming in.</h1>
        <p>
          Every rebalance fee flows into the holder rewards pool and accrues to
          CAKE holders pro rata. Claim your balance, or compound it straight
          back into more CAKE.
        </p>
      </div>
      <Suspense fallback={null}>
        <DividendsTracker />
      </Suspense>
    </main>
  );
}
