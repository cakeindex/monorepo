"use client";

import { useMemo, useState } from "react";

import { ASSET_CATALOG, CATALOG_LAYERS } from "@/lib/hyperliquid/catalog";

import { applyWeightChange, initialBoardState, TOTAL } from "./rebalance";
import styles from "./governance.module.css";

const CASH_LEG = {
  displayName: "USDC",
  venueSymbol: "USDC",
  cash: true,
} as const;

const ACTIVE_ASSETS = ASSET_CATALOG.filter((asset) => asset.active);
/** The board's shares: the USDC cash leg on top, then the 10 active assets. */
const SHARES = [CASH_LEG, ...ACTIVE_ASSETS];

type Direction = "long" | "short";

function formatWeight(value: number): string {
  return `${value.toFixed(1)}%`;
}

/**
 * Section 1 of governance: weight the basket — the USDC cash leg plus the
 * 10 active assets (2 per layer). Dragging one slider rebalances the rest
 * around it — ∞ shares keep their ratios, others split evenly, locked shares
 * are pinned. Preview only: no transactions are broadcast.
 */
export function BasketWeightBoard() {
  const [board, setBoard] = useState(() => initialBoardState(SHARES.length));
  const [directions, setDirections] = useState<Direction[]>(() =>
    SHARES.map(() => "long"),
  );

  const layerGroups = useMemo(
    () =>
      CATALOG_LAYERS.map((layer) => ({
        layer,
        entries: SHARES.map((share, index) => ({ share, index })).filter(
          ({ share }) => "layer" in share && share.layer === layer,
        ),
      })),
    [],
  );

  const setWeight = (index: number, value: number) =>
    setBoard((prev) => ({
      ...prev,
      weights: applyWeightChange(prev, index, value),
    }));

  const toggleFlag = (key: "locked" | "keepRatio", index: number) =>
    setBoard((prev) => ({
      ...prev,
      [key]: prev[key].map((flag, i) => (i === index ? !flag : flag)),
    }));

  const toggleDirection = (index: number) =>
    setDirections((prev) =>
      prev.map((dir, i) =>
        i === index ? (dir === "long" ? "short" : "long") : dir,
      ),
    );

  // Net directional exposure across the risk assets; the cash leg is neutral.
  const netLong = board.weights.reduce(
    (sum, w, i) =>
      "cash" in SHARES[i] ? sum : sum + (directions[i] === "long" ? w : -w),
    0,
  );

  const renderRow = (index: number) => {
    const share = SHARES[index];
    const isCash = "cash" in share;
    const locked = board.locked[index];
    const keepRatio = board.keepRatio[index];
    const direction = directions[index];
    return (
      <div
        className={`${styles.row} ${locked ? styles.rowLocked : ""}`}
        key={share.venueSymbol}
      >
        <div className={styles.rowAsset}>
          <span className={styles.assetName}>{share.displayName}</span>
          <span className={styles.assetSymbol}>{share.venueSymbol}</span>
        </div>

        {isCash ? (
          <span className={styles.cashBadge}>Cash</span>
        ) : (
          <div
            className={styles.directionToggle}
            role="group"
            aria-label={`Direction for ${share.displayName}`}
          >
            <button
              type="button"
              className={direction === "long" ? styles.directionActive : ""}
              aria-pressed={direction === "long"}
              onClick={() => direction !== "long" && toggleDirection(index)}
              title="Long"
            >
              ↑
            </button>
            <button
              type="button"
              className={direction === "short" ? styles.directionActive : ""}
              aria-pressed={direction === "short"}
              onClick={() => direction !== "short" && toggleDirection(index)}
              title="Short"
            >
              ↓
            </button>
          </div>
        )}

        <input
          className={styles.slider}
          type="range"
          min={0}
          max={TOTAL}
          step={0.5}
          value={board.weights[index]}
          disabled={locked}
          aria-label={`Weight for ${share.displayName}`}
          onChange={(event) => setWeight(index, Number(event.target.value))}
        />

        <span className={styles.weightValue}>
          {!isCash && direction === "short" ? "−" : ""}
          {formatWeight(board.weights[index])}
        </span>

        <div className={styles.rowFlags}>
          <button
            type="button"
            className={`${styles.flagButton} ${
              keepRatio ? styles.flagActive : ""
            }`}
            aria-pressed={keepRatio}
            onClick={() => toggleFlag("keepRatio", index)}
            title="Keep ratio when others change (∞)"
          >
            ∞
          </button>
          <button
            type="button"
            className={`${styles.flagButton} ${locked ? styles.flagActive : ""}`}
            aria-pressed={locked}
            onClick={() => toggleFlag("locked", index)}
            title="Lock this share"
          >
            {locked ? "■" : "□"}
          </button>
        </div>
      </div>
    );
  };

  return (
    <section className={styles.section} aria-labelledby="basket-board-heading">
      <div className={styles.sectionHeading}>
        <div>
          <p className={styles.eyebrow}>Section 1 · Weight the basket</p>
          <h2 id="basket-board-heading">Tune the active ten.</h2>
        </div>
        <p className={styles.sectionNote}>
          USDC cash leg + {ACTIVE_ASSETS.length} active assets · 2 per layer ·
          gross always {TOTAL}%
        </p>
      </div>

      <div className={styles.board}>
        <div className={styles.cashRow}>{renderRow(0)}</div>

        {layerGroups.map(({ layer, entries }) => {
          const layerTotal = entries.reduce(
            (sum, { index }) => sum + board.weights[index],
            0,
          );
          return (
            <div className={styles.layerGroup} key={layer}>
              <div className={styles.layerGroupHeading}>
                <h3>{layer}</h3>
                <span>{formatWeight(layerTotal)}</span>
              </div>
              {entries.map(({ index }) => renderRow(index))}
            </div>
          );
        })}

        <div className={styles.boardFooter}>
          <p>
            Drag a slider to vote your shares — the rest rebalance around it: ∞
            shares keep their ratios, others split evenly. Lock a share to pin
            it. USDC is the neutral cash leg.
          </p>
          <div className={styles.boardTotals}>
            <span>
              Net {netLong >= 0 ? "long" : "short"}{" "}
              {formatWeight(Math.abs(netLong))}
            </span>
            <button
              type="button"
              className={styles.submitButton}
              disabled
              title="Interface preview — does not broadcast transactions"
            >
              Submit weight signal
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
