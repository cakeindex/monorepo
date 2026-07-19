import {
  datumReason,
  formatAddress,
  formatBps,
  formatDatum,
  formatFixed,
  formatTimestamp,
  formatToken,
} from "@/lib/portfolio/format";
import type {
  Datum,
  HistoricalRate,
  PortfolioSnapshot,
} from "@/lib/portfolio/types";

import styles from "./dashboard.module.css";

function MetricCard({
  label,
  value,
  detail,
  title,
  accent,
}: {
  label: string;
  value: string;
  detail: React.ReactNode;
  title?: string;
  accent?: "positive" | "negative";
}) {
  return (
    <article className={styles.metricCard} title={title}>
      <p className={styles.metricLabel}>{label}</p>
      <p className={`${styles.metricValue} ${accent ? styles[accent] : ""}`}>
        {value}
      </p>
      <div className={styles.metricDetail}>{detail}</div>
    </article>
  );
}

function RateDetail({ datum }: { datum: Datum<HistoricalRate> }) {
  if (datum.status !== "ready") return <span>{datum.reason}</span>;
  return (
    <details>
      <summary>
        {datum.value.source} · as of {formatTimestamp(datum.value.asOf)}
      </summary>
      <p>{datum.value.methodology}</p>
      <a href={datum.value.sourceUrl} target="_blank" rel="noreferrer">
        Source methodology
      </a>
    </details>
  );
}

function rateAccent(
  datum: Datum<HistoricalRate>,
): "positive" | "negative" | undefined {
  if (datum.status !== "ready" || datum.value.bps === BigInt(0))
    return undefined;
  return datum.value.bps > BigInt(0) ? "positive" : "negative";
}

function VaultMetricCards({ snapshot }: { snapshot: PortfolioSnapshot }) {
  return (
    <>
      <MetricCard
        label="Vault equity"
        value={formatToken(snapshot.vault.equity, snapshot.vault.assetSymbol, {
          maxFractionDigits: 2,
        })}
        detail="ERC-4626 total managed assets"
        title={datumReason(snapshot.vault.equity)}
      />
      <MetricCard
        label="Index value"
        value={formatToken(
          snapshot.vault.indexValue,
          snapshot.vault.assetSymbol,
          { maxFractionDigits: 4 },
        )}
        detail={`Assets per 1 ${snapshot.vault.shareSymbol}`}
        title={datumReason(snapshot.vault.indexValue)}
      />
      <MetricCard
        label="24h change"
        value={formatDatum(snapshot.vault.change24h, ({ bps }) =>
          formatBps({ status: "ready", value: bps }, { showPlus: true }),
        )}
        detail={<RateDetail datum={snapshot.vault.change24h} />}
        accent={rateAccent(snapshot.vault.change24h)}
        title={datumReason(snapshot.vault.change24h)}
      />
      <MetricCard
        label="Estimated fee APY"
        value={formatDatum(snapshot.vault.feeApy, ({ bps }) =>
          formatBps({ status: "ready", value: bps }),
        )}
        detail={<RateDetail datum={snapshot.vault.feeApy} />}
        title={datumReason(snapshot.vault.feeApy)}
      />
    </>
  );
}

/** Index-level metrics only; used by the /yield analytics page. */
export function IndexMetricGrid({ snapshot }: { snapshot: PortfolioSnapshot }) {
  return (
    <section className={styles.metricGrid} aria-label="Index metrics">
      <VaultMetricCards snapshot={snapshot} />
    </section>
  );
}

export function MetricGrid({ snapshot }: { snapshot: PortfolioSnapshot }) {
  const rewards = formatDatum(snapshot.owner.rewards, (items) =>
    items.length === 0
      ? "0"
      : items
          .map(
            ({ amount, symbol }) =>
              `${formatFixed(amount, { maxFractionDigits: 4 })} ${symbol}`,
          )
          .join(", "),
  );
  const votingPower = formatDatum(snapshot.owner.votes, ({ votingPower }) =>
    formatFixed(votingPower, { maxFractionDigits: 4 }),
  );

  return (
    <section className={styles.metricGrid} aria-label="Portfolio metrics">
      <VaultMetricCards snapshot={snapshot} />
      <MetricCard
        label="Your ownership"
        value={formatBps(snapshot.owner.ownershipBps)}
        detail={`Account ${formatAddress(snapshot.account)}`}
        title={datumReason(snapshot.owner.ownershipBps)}
      />
      <MetricCard
        label={`${snapshot.vault.shareSymbol} balance`}
        value={formatToken(snapshot.owner.shares, snapshot.vault.shareSymbol, {
          maxFractionDigits: 4,
        })}
        detail="ERC-4626 shares held by this wallet"
        title={datumReason(snapshot.owner.shares)}
      />
      <MetricCard
        label={`${snapshot.vault.assetSymbol} balance`}
        value={formatToken(
          snapshot.owner.underlyingBalance,
          snapshot.vault.assetSymbol,
          { maxFractionDigits: 4 },
        )}
        detail="Maximum ERC-4626 assets currently withdrawable"
        title={datumReason(snapshot.owner.underlyingBalance)}
      />
      <MetricCard
        label="HYPE balance"
        value={formatToken(snapshot.owner.nativeBalance, "HYPE", {
          maxFractionDigits: 4,
        })}
        detail="Native HyperEVM wallet balance"
        title={datumReason(snapshot.owner.nativeBalance)}
      />
      <MetricCard
        label="Claimable rewards"
        value={rewards}
        detail="Read-only; claiming is not available here"
        title={datumReason(snapshot.owner.rewards)}
      />
      <MetricCard
        label="Voting power"
        value={votingPower}
        detail={formatDatum(
          snapshot.owner.votes,
          ({ activeVotes }) =>
            `${activeVotes} active vote${activeVotes === 1 ? "" : "s"}`,
        )}
        title={datumReason(snapshot.owner.votes)}
      />
    </section>
  );
}
