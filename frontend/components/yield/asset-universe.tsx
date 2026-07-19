import { ASSET_CATALOG, CATALOG_LAYERS } from "@/lib/hyperliquid/catalog";
import { getMarketData, type AssetMarket } from "@/lib/hyperliquid/market-data";

import styles from "./asset-universe.module.css";

const usdCompact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});

function formatPrice(value: number): string {
  const decimals = value >= 100 ? 2 : value >= 1 ? 4 : 6;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimals,
  });
}

function formatChange(change: number): string {
  const pct = change * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(2)}%`;
}

function formatFunding(funding: number): string {
  const pct = funding * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(4)}%`;
}

type RowStatus = "active" | "candidate" | "unlisted";

function rowStatus(
  active: boolean,
  market: AssetMarket | undefined,
): RowStatus {
  if (active) return "active";
  return market ? "candidate" : "unlisted";
}

const STATUS_LABEL: Record<RowStatus, string> = {
  active: "Active",
  candidate: "Candidate",
  unlisted: "Not listed",
};

function AssetRow({
  displayName,
  venueSymbol,
  active,
  market,
}: {
  displayName: string;
  venueSymbol: string;
  active: boolean;
  market: AssetMarket | undefined;
}) {
  const status = rowStatus(active, market);
  const changeClass = market
    ? market.change24h > 0
      ? styles.up
      : market.change24h < 0
        ? styles.down
        : ""
    : "";

  return (
    <tr>
      <td>
        <span className={styles.assetName}>{displayName}</span>
        <span className={styles.assetSymbol}>{venueSymbol}</span>
      </td>
      <td className={styles.num}>
        {market ? formatPrice(market.markPx) : "—"}
      </td>
      <td className={`${styles.num} ${changeClass}`}>
        {market ? formatChange(market.change24h) : "—"}
      </td>
      <td className={styles.num}>
        {market ? usdCompact.format(market.dayNtlVlm) : "—"}
      </td>
      <td className={styles.num}>
        {market ? formatFunding(market.funding) : "—"}
      </td>
      <td>
        <span className={`${styles.badge} ${styles[`badge--${status}`]}`}>
          {STATUS_LABEL[status]}
        </span>
      </td>
    </tr>
  );
}

/**
 * The full canonical asset universe with live Hyperliquid market data.
 * Server component; market reads are cached for ~1 minute. Renders honestly
 * when the Info API is down (em dashes + a notice) and marks assets with no
 * listed market (e.g. ANON, KITE) as "Not listed".
 */
export async function AssetUniverse() {
  const markets = await getMarketData();

  return (
    <section
      className={styles.universe}
      aria-labelledby="asset-universe-heading"
    >
      <div className={styles.heading}>
        <div>
          <p className={styles.eyebrow}>Asset universe</p>
          <h2 id="asset-universe-heading">Every layer, every candidate.</h2>
        </div>
        <p className={styles.source}>
          {markets
            ? "Live market data from Hyperliquid · refreshes about every minute"
            : "Hyperliquid market data is unavailable right now — showing the canonical roster without prices"}
        </p>
      </div>

      {CATALOG_LAYERS.map((layer) => {
        const assets = ASSET_CATALOG.filter((a) => a.layer === layer);
        const activeCount = assets.filter((a) => a.active).length;
        return (
          <div className={styles.layer} key={layer}>
            <div className={styles.layerHeading}>
              <h3>{layer}</h3>
              <p>
                {assets.length} candidates · {activeCount} active
              </p>
            </div>
            <div className={styles.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Asset</th>
                    <th className={styles.num}>Mark</th>
                    <th className={styles.num}>24h</th>
                    <th className={styles.num}>24h volume</th>
                    <th className={styles.num}>Funding (1h)</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((asset) => (
                    <AssetRow
                      key={asset.id}
                      displayName={asset.displayName}
                      venueSymbol={asset.venueSymbol}
                      active={asset.active}
                      market={markets?.get(asset.venueSymbol)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </section>
  );
}
