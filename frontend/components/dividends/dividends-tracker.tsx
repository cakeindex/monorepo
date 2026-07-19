import { ASSET_CATALOG } from "@/lib/hyperliquid/catalog";
import { getMarketData } from "@/lib/hyperliquid/market-data";

import styles from "./dividends.module.css";

const ACTIVE_ASSETS = ASSET_CATALOG.filter((asset) => asset.active);

/**
 * Base-tier Hyperliquid taker fee (4.5 bps), used only to estimate the fee
 * flow each market generates per day. Clearly labelled as an estimate —
 * actual dividends come from vault fees and are not derivable from venue data.
 */
const ASSUMED_TAKER_FEE = 0.00045;

const usdCompact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  maximumFractionDigits: 2,
});

const usdExact = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatFunding(funding: number): string {
  const pct = funding * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(4)}%`;
}

/**
 * Dividends tracker: the user's unclaimed balance with compound/withdraw
 * actions, plus the per-asset fee table for the active basket. The counter
 * and actions are honestly static until the vault is deployed; the table is
 * live Hyperliquid market data.
 */
export async function DividendsTracker() {
  const markets = await getMarketData();

  return (
    <section className={styles.tracker} aria-labelledby="dividends-heading">
      <div className={styles.counter}>
        <p className={styles.eyebrow}>Unclaimed dividends</p>
        <p className={styles.balance} id="dividends-heading">
          $0.000000
        </p>
        <p className={styles.rate}>≈ $0.00/day from vault fees</p>
      </div>

      <div className={styles.actions}>
        <button
          type="button"
          className={styles.primaryAction}
          disabled
          title="Vault contracts are not live yet — both actions unlock at launch"
        >
          Compound CAKE
        </button>
        <button
          type="button"
          className={styles.secondaryAction}
          disabled
          title="Vault contracts are not live yet — both actions unlock at launch"
        >
          Withdraw
        </button>
        <p className={styles.actionsNote}>
          Vault contracts are not live yet — both actions unlock at launch.
          Compounding reinvests claimed fees back into more CAKE.
        </p>
      </div>

      <div className={styles.tableBlock}>
        <div className={styles.tableHeading}>
          <h2>Fee flow per asset</h2>
          <p>
            {markets
              ? "Live Hyperliquid market data for the 10 active assets · refreshes about every minute"
              : "Hyperliquid market data is unavailable right now"}
          </p>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th>Asset</th>
                <th className={styles.num}>Funding (1h)</th>
                <th className={styles.num}>24h volume</th>
                <th className={styles.num}>Taker fee (est.)</th>
                <th className={styles.num}>Est. fees/day</th>
              </tr>
            </thead>
            <tbody>
              {ACTIVE_ASSETS.map((asset) => {
                const market = markets?.get(asset.venueSymbol);
                return (
                  <tr key={asset.venueSymbol}>
                    <td>
                      <span className={styles.assetName}>
                        {asset.displayName}
                      </span>
                      <span className={styles.assetSymbol}>
                        {asset.venueSymbol}
                      </span>
                    </td>
                    <td className={styles.num}>
                      {market ? formatFunding(market.funding) : "—"}
                    </td>
                    <td className={styles.num}>
                      {market ? usdCompact.format(market.dayNtlVlm) : "—"}
                    </td>
                    <td className={styles.num}>
                      {market
                        ? `${(ASSUMED_TAKER_FEE * 100).toFixed(3)}%`
                        : "—"}
                    </td>
                    <td className={`${styles.num} ${styles.fees}`}>
                      {market
                        ? usdExact.format(market.dayNtlVlm * ASSUMED_TAKER_FEE)
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className={styles.tableFootnote}>
          Estimates assume the base-tier taker fee on 24h venue volume; actual
          CAKE dividends are the vault&apos;s realized fees, distributed pro
          rata — nothing here is a promise of yield.
        </p>
      </div>
    </section>
  );
}
