"use client";

import Link from "next/link";

import { PerformanceChart } from "@/app/components/performance-chart";
import {
  formatAddress,
  formatBps,
  formatFreshness,
  formatTimestamp,
  getFreshness,
} from "@/lib/portfolio/format";
import { UNRESOLVED_ASSET_REGISTRY } from "@/lib/portfolio/registry";
import {
  unavailable,
  type AssetDefinition,
  type AssetPosition,
  type PortfolioSnapshot,
} from "@/lib/portfolio/types";

import { DashboardSkeleton, StatePanel, StatusBanner } from "./dashboard-states";
import { FiveLayerPortfolio } from "./five-layer-portfolio";
import { MetricGrid } from "./metric-grid";
import styles from "./dashboard.module.css";

export type DashboardViewState =
  | { kind: "loading" }
  | {
      kind: "unauthenticated";
      onConnect?: () => void;
      connecting?: boolean;
      error?: string;
    }
  | {
      kind: "unsupported";
      chainName: string;
      message: string;
      onDisconnect?: () => void;
    }
  | { kind: "error"; message: string; onRetry?: () => void; onDisconnect?: () => void }
  | {
      kind: "ready";
      snapshot: PortfolioSnapshot;
      refreshing?: boolean;
      onRefresh?: () => void;
      onDisconnect?: () => void;
    };

export function unresolvedPositions(
  registry: readonly AssetDefinition[],
): AssetPosition[] {
  return registry.map((asset) => ({
    ...asset,
    currentSize: unavailable("Current position is unavailable"),
    targetBps: unavailable("Target allocation is unavailable"),
    portfolioBps: unavailable("Portfolio percentage is unavailable"),
    leverageBps: unavailable("Leverage is unavailable"),
    isIsolated: unavailable("Margin mode is unavailable"),
  }));
}

function DashboardHeader({
  account,
  onDisconnect,
}: {
  account?: string;
  onDisconnect?: () => void;
}) {
  return (
    <header className={styles.dashboardHeader}>
      <Link className={styles.brand} href="/" aria-label="CAKE home">
        <span className={styles.brandMark}>C</span>
        <span>
          <strong>$CAKE</strong>
          <small>Portfolio</small>
        </span>
      </Link>
      <nav className={styles.dashboardNav} aria-label="Application navigation">
        <Link href="/position">Position</Link>
        <Link href="/deposit">Fund</Link>
        <Link href="/vote">Vote</Link>
      </nav>
      {account ? (
        <div className={styles.accountControls}>
          <span>{formatAddress(account)}</span>
          {onDisconnect ? (
            <button className={styles.quietButton} onClick={onDisconnect} type="button">
              Disconnect
            </button>
          ) : null}
        </div>
      ) : (
        <span className={styles.readOnlyPill}>Read only</span>
      )}
    </header>
  );
}

function SnapshotHeader({
  snapshot,
  refreshing,
  onRefresh,
}: {
  snapshot: PortfolioSnapshot;
  refreshing?: boolean;
  onRefresh?: () => void;
}) {
  const freshness = getFreshness(snapshot.meta.blockTimestamp);
  const freshnessClass =
    freshness.status === "fresh" ? "" : styles[freshness.status];
  return (
    <div className={styles.snapshotHeader}>
      <div>
        <p className={styles.heroEyebrow}>Your slice of the index</p>
        <h1>Portfolio overview</h1>
        <p className={styles.snapshotLine}>
          <span className={`${styles.freshDot} ${freshnessClass}`} />
          {formatFreshness(freshness)} · EVM block {snapshot.meta.blockNumber.toString()} ·
          HyperCore block {snapshot.meta.hyperCoreBlockNumber.toString()}
        </p>
        <p className={styles.snapshotMethod}>
          Atomic latest-state snapshot at {formatTimestamp(snapshot.meta.blockTimestamp)} UTC.
          Historical values identify their own source and timestamp.
        </p>
      </div>
      {onRefresh ? (
        <button
          className={styles.refreshButton}
          type="button"
          onClick={onRefresh}
          disabled={refreshing}
        >
          {refreshing ? "Refreshing…" : "Refresh snapshot"}
        </button>
      ) : null}
    </div>
  );
}

function RebalancePanel({ snapshot }: { snapshot: PortfolioSnapshot }) {
  return (
    <section className={styles.rebalancePanel} aria-labelledby="rebalance-heading">
      <div>
        <p className={styles.sectionEyebrow}>Strategy state</p>
        <h2 id="rebalance-heading">Rebalance</h2>
      </div>
      {snapshot.rebalance.status === "ready" ? (
        <div className={styles.rebalanceData}>
          <strong>{snapshot.rebalance.value.phase}</strong>
          <span>{formatBps({ status: "ready", value: snapshot.rebalance.value.progressBps })} complete</span>
          <span>
            Executable {formatTimestamp(snapshot.rebalance.value.executableAt)}
          </span>
        </div>
      ) : (
        <p className={styles.unavailableValue} title={snapshot.rebalance.reason}>
          Rebalance state unavailable · {snapshot.rebalance.reason}
        </p>
      )}
    </section>
  );
}

function ReadyDashboard({
  state,
}: {
  state: Extract<DashboardViewState, { kind: "ready" }>;
}) {
  const { snapshot } = state;
  const freshness = getFreshness(snapshot.meta.blockTimestamp);
  const isPaused = snapshot.vault.paused.status === "ready" && snapshot.vault.paused.value;
  const isEmpty =
    snapshot.owner.shares.status === "ready" &&
    snapshot.owner.shares.value.value === BigInt(0);

  return (
    <>
      <DashboardHeader account={snapshot.account} onDisconnect={state.onDisconnect} />
      <SnapshotHeader
        snapshot={snapshot}
        refreshing={state.refreshing}
        onRefresh={state.onRefresh}
      />
      {isPaused ? (
        <StatusBanner tone="warning" title="Contract paused">
          Read data remains available, but vault actions may be disabled. Check governance notices before relying on execution timing.
        </StatusBanner>
      ) : null}
      {freshness.status === "stale" || freshness.status === "clock-skew" ? (
        <StatusBanner tone="warning" title="Snapshot may be stale">
          The dashboard is preserving one coherent snapshot and will not silently mix newer values into it.
        </StatusBanner>
      ) : null}
      {snapshot.issues.length > 0 ? (
        <StatusBanner tone="info" title="Partial data">
          {snapshot.issues.length} source or contract read{snapshot.issues.length === 1 ? "" : "s"} failed. Available values still belong to the block shown above.
        </StatusBanner>
      ) : null}
      {isEmpty ? (
        <StatusBanner tone="info" title="No CAKE shares in this wallet">
          Your balances are zero. The complete index composition remains visible below.
        </StatusBanner>
      ) : null}
      <MetricGrid snapshot={snapshot} />
      <RebalancePanel snapshot={snapshot} />
      <FiveLayerPortfolio assets={snapshot.positions} />
      <PerformanceChart />
    </>
  );
}

export function PortfolioDashboard({
  state,
  registry = UNRESOLVED_ASSET_REGISTRY,
}: {
  state: DashboardViewState;
  registry?: readonly AssetDefinition[];
}) {
  if (state.kind === "ready") {
    return (
      <main className={styles.dashboardPage}>
        <ReadyDashboard state={state} />
      </main>
    );
  }

  return (
    <main className={styles.dashboardPage}>
      <DashboardHeader
        onDisconnect={
          state.kind === "unsupported" || state.kind === "error"
            ? state.onDisconnect
            : undefined
        }
      />
      {state.kind === "loading" ? <DashboardSkeleton /> : null}
      {state.kind === "unauthenticated" ? (
        <StatePanel
          eyebrow="Authenticated dashboard"
          title="Connect to see your portfolio"
          message={
            state.error ??
            "Connect the wallet that holds your CAKE shares. This dashboard requests read access only and never asks you to sign a transaction."
          }
          action={
            state.onConnect ? (
              <button
                className={styles.primaryButton}
                type="button"
                onClick={state.onConnect}
                disabled={state.connecting}
              >
                {state.connecting ? "Connecting…" : "Connect wallet"}
              </button>
            ) : null
          }
        />
      ) : null}
      {state.kind === "error" ? (
        <StatePanel
          eyebrow="RPC error"
          title="The snapshot could not be loaded"
          message={state.message}
          action={
            state.onRetry ? (
              <button className={styles.primaryButton} type="button" onClick={state.onRetry}>
                Retry atomic snapshot
              </button>
            ) : null
          }
        />
      ) : null}
      {state.kind === "unsupported" ? (
        <>
          <StatePanel
            eyebrow="Unsupported market"
            title={`${state.chainName} is not ready for CAKE`}
            message={state.message}
          />
          <StatusBanner tone="info" title="Registry data unavailable">
            All 68 registry slots are retained below. Names, symbols, positions, targets, percentages, and leverage stay unknown until a versioned registry is published.
          </StatusBanner>
          <FiveLayerPortfolio assets={unresolvedPositions(registry)} />
        </>
      ) : null}
      <PerformanceChart />
    </main>
  );
}
