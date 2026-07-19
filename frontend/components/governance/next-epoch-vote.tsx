"use client";

import { useState } from "react";

import { ASSET_CATALOG, CATALOG_LAYERS } from "@/lib/hyperliquid/catalog";

import styles from "./governance.module.css";

const MAX_ACTIVE_PER_LAYER = 2;

/**
 * Section 2 of governance: choose the 2 assets per layer that should be
 * active for the next 28-day epoch. The top 2 per layer by crowd signal win;
 * everyone else stays a zero-weight candidate. Preview only.
 */
export function NextEpochVote() {
  // Selections keyed by layer, holding venue symbols in pick order.
  const [selections, setSelections] = useState<Record<string, string[]>>(() =>
    Object.fromEntries(
      CATALOG_LAYERS.map((layer) => [
        layer,
        ASSET_CATALOG.filter((a) => a.layer === layer && a.active).map(
          (a) => a.venueSymbol,
        ),
      ]),
    ),
  );

  const toggle = (layer: string, venueSymbol: string) =>
    setSelections((prev) => {
      const current = prev[layer] ?? [];
      if (current.includes(venueSymbol)) {
        return {
          ...prev,
          [layer]: current.filter((symbol) => symbol !== venueSymbol),
        };
      }
      if (current.length >= MAX_ACTIVE_PER_LAYER) {
        // Replace the oldest pick so the control never dead-ends.
        return { ...prev, [layer]: [current[1], venueSymbol] };
      }
      return { ...prev, [layer]: [...current, venueSymbol] };
    });

  const changedLayers = CATALOG_LAYERS.filter((layer) => {
    const currentActive = ASSET_CATALOG.filter(
      (a) => a.layer === layer && a.active,
    ).map((a) => a.venueSymbol);
    const picks = selections[layer] ?? [];
    return (
      picks.length !== currentActive.length ||
      picks.some((symbol) => !currentActive.includes(symbol))
    );
  });

  return (
    <section className={styles.section} aria-labelledby="epoch-vote-heading">
      <div className={styles.sectionHeading}>
        <div>
          <p className={styles.eyebrow}>Section 2 · Choose the next actives</p>
          <h2 id="epoch-vote-heading">Pick 2 per layer for the next epoch.</h2>
        </div>
        <p className={styles.sectionNote}>
          28-day epochs · top 2 per layer by crowd signal go active at the next
          vault roll
        </p>
      </div>

      <div className={styles.currentSet} aria-label="Current active set">
        <span className={styles.currentSetLabel}>Current active set</span>
        {CATALOG_LAYERS.map((layer) => {
          const actives = ASSET_CATALOG.filter(
            (a) => a.layer === layer && a.active,
          );
          return (
            <div className={styles.currentSetLayer} key={layer}>
              <span className={styles.currentSetName}>{layer}</span>
              {actives.map((asset) => (
                <span
                  className={styles.currentSetAsset}
                  key={asset.venueSymbol}
                >
                  {asset.displayName}
                </span>
              ))}
            </div>
          );
        })}
      </div>

      <div className={styles.epochGrid}>
        {CATALOG_LAYERS.map((layer) => {
          const assets = ASSET_CATALOG.filter((a) => a.layer === layer);
          const picks = selections[layer] ?? [];
          return (
            <div className={styles.epochLayer} key={layer}>
              <div className={styles.layerGroupHeading}>
                <h3>{layer}</h3>
                <span>
                  {picks.length}/{MAX_ACTIVE_PER_LAYER} picked
                </span>
              </div>
              <ul className={styles.candidateList}>
                {assets.map((asset) => {
                  const picked = picks.includes(asset.venueSymbol);
                  return (
                    <li key={asset.venueSymbol}>
                      <button
                        type="button"
                        className={`${styles.candidate} ${
                          picked ? styles.candidatePicked : ""
                        }`}
                        aria-pressed={picked}
                        onClick={() => toggle(layer, asset.venueSymbol)}
                      >
                        <span className={styles.candidateName}>
                          {asset.displayName}
                        </span>
                        <span className={styles.candidateSymbol}>
                          {asset.venueSymbol}
                          {asset.active ? " · active" : ""}
                        </span>
                        <span
                          className={styles.candidateCheck}
                          aria-hidden="true"
                        >
                          {picked ? "✓" : ""}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>

      <div className={styles.boardFooter}>
        <p>
          {changedLayers.length === 0
            ? "Your ballot matches the current active set."
            : `Ballot changes ${changedLayers.length} layer${
                changedLayers.length === 1 ? "" : "s"
              }: ${changedLayers.join(", ")}.`}{" "}
          Votes are weighted by your CAKE shares at the epoch checkpoint.
        </p>
        <div className={styles.boardTotals}>
          <button
            type="button"
            className={styles.submitButton}
            disabled
            title="Interface preview — does not broadcast transactions"
          >
            Submit epoch ballot
          </button>
        </div>
      </div>
    </section>
  );
}
