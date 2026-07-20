"use client";

import { BasketPnlChart } from "@/components/yield/basket-pnl-chart";
import {
  formatFreshness,
  formatTimestamp,
  getFreshness,
} from "@/lib/portfolio/format";
import type { PortfolioSnapshot } from "@/lib/portfolio/types";

import {
  DashboardSkeleton,
  StatePanel,
  StatusBanner,
} from "@/components/dashboard/dashboard-states";
import styles from "@/components/dashboard/dashboard.module.css";
import { FiveLayerPortfolio } from "@/components/dashboard/five-layer-portfolio";
import { IndexMetricGrid } from "@/components/dashboard/metric-grid";

export type YieldViewState =
  | { kind: "prelaunch"; detail?: string }
  | { kind: "connect"; onConnect?: () => void }
  | { kind: "loading" }
  | { kind: "error"; message: string; onRetry?: () => void }
  | {
      kind: "ready";
      snapshot: PortfolioSnapshot;
      refreshing?: boolean;
      onRefresh?: () => void;
    };

function YieldHeader() {
  return (
    <div className={styles.snapshotHeader}>
      <div>
        <p className={styles.heroEyebrow}>Index analytics</p>
        <h1>CAKE yield</h1>
        <p className={styles.snapshotMethod}>
          Consolidated market P&amp;L for the selected basket, index-level
          metrics, and the full five-layer composition. Vault values appear only
          from verified snapshot reads.
        </p>
      </div>
    </div>
  );
}

function ReadyYield({
  state,
}: {
  state: Extract<YieldViewState, { kind: "ready" }>;
}) {
  const { snapshot } = state;
  const freshness = getFreshness(snapshot.meta.blockTimestamp);
  const freshnessClass =
    freshness.status === "fresh" ? "" : styles[freshness.status];
  const isPaused =
    snapshot.vault.paused.status === "ready" && snapshot.vault.paused.value;

  return (
    <>
      <div className={styles.snapshotHeader}>
        <div>
          <p className={styles.heroEyebrow}>Index analytics</p>
          <h1>CAKE yield</h1>
          <p className={styles.snapshotLine}>
            <span className={`${styles.freshDot} ${freshnessClass}`} />
            {formatFreshness(freshness)} · EVM block{" "}
            {snapshot.meta.blockNumber.toString()} · HyperCore block{" "}
            {snapshot.meta.hyperCoreBlockNumber.toString()}
          </p>
          <p className={styles.snapshotMethod}>
            Atomic latest-state snapshot at{" "}
            {formatTimestamp(snapshot.meta.blockTimestamp)} UTC. Historical
            market P&amp;L identifies its source and methodology separately.
          </p>
        </div>
        {state.onRefresh ? (
          <button
            className={styles.refreshButton}
            type="button"
            onClick={state.onRefresh}
            disabled={state.refreshing}
          >
            {state.refreshing ? "Refreshing…" : "Refresh snapshot"}
          </button>
        ) : null}
      </div>
      {isPaused ? (
        <StatusBanner tone="warning" title="Contract paused">
          Read data remains available, but vault actions may be disabled. Check
          governance notices before relying on execution timing.
        </StatusBanner>
      ) : null}
      {freshness.status === "stale" || freshness.status === "clock-skew" ? (
        <StatusBanner tone="warning" title="Snapshot may be stale">
          The dashboard is preserving one coherent snapshot and will not
          silently mix newer values into it.
        </StatusBanner>
      ) : null}
      {snapshot.issues.length > 0 ? (
        <StatusBanner tone="info" title="Partial data">
          {snapshot.issues.length} source or contract read
          {snapshot.issues.length === 1 ? "" : "s"} failed. Available values
          still belong to the block shown above.
        </StatusBanner>
      ) : null}
      <IndexMetricGrid snapshot={snapshot} />
      <FiveLayerPortfolio assets={snapshot.positions} />
      <BasketPnlChart />
    </>
  );
}

export function YieldView({ state }: { state: YieldViewState }) {
  return (
    <main className={styles.dashboardPage}>
      {state.kind === "ready" ? (
        <ReadyYield state={state} />
      ) : (
        <>
          <YieldHeader />
          {state.kind === "prelaunch" ? (
            <StatePanel
              eyebrow="Protocol pre-launch"
              title="Index analytics are not live yet"
              message={
                state.detail ??
                "The CAKE vault is not deployed on this network, so there is no verified onchain data to report. Metrics appear only after a verified deployment."
              }
            />
          ) : null}
          {state.kind === "connect" ? (
            <StatePanel
              eyebrow="Live index data"
              title="Connect to load index analytics"
              message="Live vault reads require a connected wallet on HyperEVM. Read access only; no transaction is requested."
              action={
                state.onConnect ? (
                  <button
                    className={styles.primaryButton}
                    type="button"
                    onClick={state.onConnect}
                  >
                    Connect wallet
                  </button>
                ) : null
              }
            />
          ) : null}
          {state.kind === "loading" ? <DashboardSkeleton /> : null}
          {state.kind === "error" ? (
            <StatePanel
              eyebrow="RPC error"
              title="The snapshot could not be loaded"
              message={state.message}
              action={
                state.onRetry ? (
                  <button
                    className={styles.primaryButton}
                    type="button"
                    onClick={state.onRetry}
                  >
                    Retry atomic snapshot
                  </button>
                ) : null
              }
            />
          ) : null}
          <BasketPnlChart />
        </>
      )}
    </main>
  );
}
