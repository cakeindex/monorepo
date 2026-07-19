"use client";

import { useCallback, useEffect, useState } from "react";
import { formatTokenAmount } from "./amounts";
import { normalizeFlowError } from "./errors";
import type {
  Address,
  BlockReference,
  DeploymentConfig,
  HistoryItem,
  PositionGateway,
} from "./model";
import { transactionExplorerUrl, validateHistoryPage } from "./validation";
import styles from "./position.module.css";

interface TransactionHistoryProps<WalletRequest> {
  account: Address;
  config: DeploymentConfig;
  gateway: PositionGateway<WalletRequest>;
  refreshKey?: number;
}

export function TransactionHistory<WalletRequest>({
  account,
  config,
  gateway,
  refreshKey = 0,
}: TransactionHistoryProps<WalletRequest>) {
  const [items, setItems] = useState<readonly HistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [anchorHash, setAnchorHash] = useState<`0x${string}` | null>(null);
  const [indexedThrough, setIndexedThrough] = useState<BlockReference | null>(null);

  const loadPage = useCallback(
    async (after: string | undefined, replace: boolean, signal?: AbortSignal) => {
      await Promise.resolve();
      if (signal?.aborted) return;
      setLoading(true);
      setError(null);
      try {
        const query = { deploymentId: config.id, account, first: 10, after };
        const page = await gateway.readHistory(query, signal);
        validateHistoryPage(
          page,
          query,
          config,
          replace ? undefined : (anchorHash ?? undefined),
        );
        setItems((current) => {
          const next = replace ? page.items : [...current, ...page.items];
          return deduplicateHistoryItems(next);
        });
        setCursor(page.nextCursor);
        if (replace) setAnchorHash(page.anchor.hash);
        setIndexedThrough(page.indexedThrough);
      } catch (reason) {
        if (signal?.aborted) return;
        setError(normalizeFlowError(reason, "validation").message);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [account, anchorHash, config, gateway],
  );

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = {
      deploymentId: config.id,
      account,
      first: 10,
      after: undefined,
    };
    void gateway
      .readHistory(query, signal)
      .then((page) => {
        if (signal.aborted) return;
        validateHistoryPage(page, query, config);
        setItems(deduplicateHistoryItems(page.items));
        setCursor(page.nextCursor);
        setAnchorHash(page.anchor.hash);
        setIndexedThrough(page.indexedThrough);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (!signal.aborted) {
          setError(normalizeFlowError(reason, "validation").message);
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [account, config, gateway, refreshKey]);

  return (
    <section className={styles.historyCard} aria-labelledby="position-history-title">
      <div className={styles.sectionHeader}>
        <div>
          <p className={styles.kicker}>Indexed activity</p>
          <h2 id="position-history-title">Transaction history</h2>
          {indexedThrough ? (
            <span className={styles.indexWatermark}>
              Indexed through block #{indexedThrough.number.toString()}
            </span>
          ) : null}
        </div>
        <button
          type="button"
          className={styles.tertiaryButton}
          onClick={() => void loadPage(undefined, true)}
          disabled={loading}
        >
          Refresh
        </button>
      </div>

      {error ? (
        <div className={styles.inlineError} role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => void loadPage(undefined, true)}>
            Retry
          </button>
        </div>
      ) : null}

      {!loading && items.length === 0 && !error ? (
        <div className={styles.emptyState}>
          <span aria-hidden="true">↗</span>
          <p>No indexed activity for this account yet.</p>
          <small>Deposits, withdrawal requests and claims, rewards, votes, and rebalances appear here.</small>
        </div>
      ) : null}

      <ol className={styles.historyList} aria-busy={loading}>
        {items.map((item) => (
          <HistoryRow key={canonicalHistoryKey(item)} item={item} config={config} />
        ))}
      </ol>

      {loading && items.length === 0 ? (
        <div className={styles.historySkeleton} aria-label="Loading transaction history">
          <span />
          <span />
          <span />
        </div>
      ) : null}

      {cursor ? (
        <button
          className={styles.loadMoreButton}
          type="button"
          onClick={() => void loadPage(cursor, false)}
          disabled={loading}
        >
          {loading ? "Loading…" : "Load older activity"}
        </button>
      ) : items.length > 0 ? (
        <p className={styles.historyEnd}>You’ve reached the end of indexed activity.</p>
      ) : null}
    </section>
  );
}

function HistoryRow({ item, config }: { item: HistoryItem; config: DeploymentConfig }) {
  const presentation = historyPresentation(item, config);
  const explorerUrl = transactionExplorerUrl(config, item.transactionHash);
  const removed = item.finality === "removed";
  const title = removed ? `Removed: ${presentation.title}` : presentation.title;
  return (
    <li className={styles.historyRow}>
      <span className={styles.historyIcon} aria-hidden="true">
        {presentation.icon}
      </span>
      <div className={styles.historyMain}>
        <div className={styles.historyTitleLine}>
          <strong>{title}</strong>
          <span className={`${styles.finality} ${styles[`finality_${item.finality}`]}`}>
            {removed ? "Removed by reorg" : item.finality}
          </span>
        </div>
        <span>
          {removed ? "No longer canonical · " : ""}
          {presentation.detail}
        </span>
        <time dateTime={blockDate(item.block.timestamp).toISOString()}>
          {formatBlockTime(item.block.timestamp)}
        </time>
      </div>
      <a
        className={styles.explorerLink}
        href={explorerUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={`View ${title} transaction in explorer`}
      >
        {shortHash(item.transactionHash)} ↗
      </a>
    </li>
  );
}

function historyPresentation(item: HistoryItem, config: DeploymentConfig) {
  switch (item.kind) {
    case "deposit":
      return {
        icon: "+",
        title:
          item.operation === "mint"
            ? "Minted CAKE"
            : item.operation === "deposit"
              ? "Deposited"
              : item.phase === "async-claim"
                ? "Deposit settled"
                : "Deposit",
        detail: `${formatTokenAmount(item.assets, config.asset.decimals)} ${config.asset.symbol} · ${formatTokenAmount(item.shares, config.share.decimals)} ${config.share.symbol}`,
      };
    case "deposit-request":
      return {
        icon: "…",
        title: "Deposit requested",
        detail: `${formatTokenAmount(item.assets, config.asset.decimals)} ${config.asset.symbol} · Request ${item.requestId}`,
      };
    case "withdrawal-request":
      return {
        icon: "…",
        title: "Withdrawal requested",
        detail: `${formatTokenAmount(item.shares, config.share.decimals)} ${config.share.symbol} · Request ${item.requestId}`,
      };
    case "withdrawal-claim":
      return {
        icon: "−",
        title:
          item.operation === "redeem"
            ? item.phase === "async-claim"
              ? "Redemption claimed"
              : "Redeemed"
            : item.operation === "withdraw"
              ? item.phase === "async-claim"
                ? "Withdrawal claimed"
                : "Withdrew"
              : item.phase === "async-claim"
                ? "Withdrawal settled"
                : "Withdrawal",
        detail: `${formatTokenAmount(item.assets, config.asset.decimals)} ${config.asset.symbol} · ${formatTokenAmount(item.shares, config.share.decimals)} ${config.share.symbol}`,
      };
    case "reward-claim":
      return {
        icon: "◆",
        title: "Rewards claimed",
        detail: `${formatTokenAmount(item.reward, config.reward.decimals)} ${config.reward.symbol}${item.checkpointLabel ? ` · ${item.checkpointLabel}` : ""}`,
      };
    case "vote":
      return {
        icon: "✓",
        title: "Allocation vote",
        detail: `Proposal ${item.proposalId}${item.weight === undefined ? "" : ` · weight ${formatTokenAmount(item.weight, config.share.decimals)} ${config.share.symbol}`}`,
      };
    case "rebalance":
      return {
        icon: "↻",
        title: "Index rebalanced",
        detail: `Rebalance ${item.rebalanceId}${item.epoch === undefined ? "" : ` · epoch ${item.epoch}`}`,
      };
  }
}

function canonicalHistoryKey(item: HistoryItem): string {
  return `${item.chainId}:${item.transactionHash.toLowerCase()}:${item.logIndex}`;
}

function deduplicateHistoryItems(items: readonly HistoryItem[]): HistoryItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = canonicalHistoryKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function blockDate(timestamp: bigint): Date {
  const milliseconds = timestamp > 8_640_000_000_000n ? 8_640_000_000_000 : Number(timestamp) * 1_000;
  return new Date(milliseconds);
}

function formatBlockTime(timestamp: bigint): string {
  const date = blockDate(timestamp);
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

function shortHash(hash: string): string {
  return `${hash.slice(0, 6)}…${hash.slice(-4)}`;
}
