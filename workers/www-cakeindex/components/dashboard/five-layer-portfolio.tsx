"use client";

import { useMemo, useState } from "react";

import {
  formatBps,
  formatFixed,
  formatLeverage,
} from "@/lib/portfolio/format";
import { LAYER_LABELS } from "@/lib/portfolio/registry";
import {
  LAYERS,
  type AssetPosition,
  type LayerId,
} from "@/lib/portfolio/types";

import styles from "./dashboard.module.css";

export type DirectionFilter = "all" | "long" | "short" | "flat" | "unknown";
export type LayerFilter = "all" | LayerId | "unclassified";

export function assetDirection(
  asset: AssetPosition,
): Exclude<DirectionFilter, "all"> {
  if (asset.currentSize.status !== "ready") return "unknown";
  if (asset.currentSize.value.value > BigInt(0)) return "long";
  if (asset.currentSize.value.value < BigInt(0)) return "short";
  return "flat";
}

export function filterAssetPositions(
  assets: readonly AssetPosition[],
  input: {
    query: string;
    layer: LayerFilter;
    direction: DirectionFilter;
  },
): AssetPosition[] {
  const query = input.query.trim().toLocaleLowerCase();
  return assets.filter((asset) => {
    const fallbackName = `Registry slot ${String(asset.slot + 1).padStart(2, "0")}`;
    const matchesQuery =
      query === "" ||
      (asset.name ?? fallbackName).toLocaleLowerCase().includes(query) ||
      (asset.symbol ?? "").toLocaleLowerCase().includes(query);
    const matchesLayer =
      input.layer === "all" ||
      (input.layer === "unclassified"
        ? asset.layer === null
        : asset.layer === input.layer);
    const matchesDirection =
      input.direction === "all" || assetDirection(asset) === input.direction;
    return matchesQuery && matchesLayer && matchesDirection;
  });
}

function CurrentPosition({ asset }: { asset: AssetPosition }) {
  const direction = assetDirection(asset);
  if (asset.currentSize.status !== "ready") return <span title={asset.currentSize.reason}>—</span>;
  return (
    <span className={styles[direction]}>
      <strong>{direction[0].toUpperCase() + direction.slice(1)}</strong>{" "}
      {formatFixed(asset.currentSize.value, {
        maxFractionDigits: 4,
        showPlus: false,
      })}
    </span>
  );
}

function AssetRow({ asset }: { asset: AssetPosition }) {
  const name =
    asset.name ?? `Registry slot ${String(asset.slot + 1).padStart(2, "0")}`;
  const symbol = asset.symbol ?? "Unknown";
  return (
    <div className={styles.assetRow} role="row" data-asset-id={asset.id}>
      <div className={styles.assetIdentity} role="cell">
        <span className={styles.assetName}>{name}</span>
        <span className={styles.assetSymbol}>{symbol}</span>
      </div>
      <div className={styles.assetCell} role="cell">
        <span className={styles.mobileLabel}>Current direction / size</span>
        <CurrentPosition asset={asset} />
      </div>
      <div className={styles.assetCell} role="cell" title={asset.targetBps.status === "ready" ? undefined : asset.targetBps.reason}>
        <span className={styles.mobileLabel}>Target</span>
        {formatBps(asset.targetBps, { showPlus: true })}
      </div>
      <div className={styles.assetCell} role="cell" title={asset.portfolioBps.status === "ready" ? undefined : asset.portfolioBps.reason}>
        <span className={styles.mobileLabel}>Portfolio percentage</span>
        {formatBps(asset.portfolioBps, { showPlus: true })}
      </div>
      <div className={styles.assetCell} role="cell" title={asset.leverageBps.status === "ready" ? undefined : asset.leverageBps.reason}>
        <span className={styles.mobileLabel}>Leverage</span>
        {formatLeverage(asset.leverageBps)}
        {asset.isIsolated.status === "ready" && asset.isIsolated.value ? (
          <span className={styles.riskTag}>Isolated</span>
        ) : null}
      </div>
    </div>
  );
}

function AssetHeader() {
  return (
    <div className={styles.assetHeader} role="row">
      <span role="columnheader">Name / symbol</span>
      <span role="columnheader">Current direction / size</span>
      <span role="columnheader">Target</span>
      <span role="columnheader">Portfolio %</span>
      <span role="columnheader">Leverage</span>
    </div>
  );
}

function LayerTable({
  label,
  assets,
  open,
}: {
  label: string;
  assets: readonly AssetPosition[];
  open?: boolean;
}) {
  return (
    <details className={styles.layer} open={open}>
      <summary>
        <span>{label}</span>
        <span className={styles.layerCount}>{assets.length} assets</span>
      </summary>
      <div className={styles.assetTable} role="table" aria-label={`${label} assets`}>
        <div role="rowgroup">
          <AssetHeader />
        </div>
        <div role="rowgroup">
          {assets.map((asset) => (
            <AssetRow asset={asset} key={asset.id} />
          ))}
        </div>
      </div>
    </details>
  );
}

export function FiveLayerPortfolio({
  assets,
  initialQuery = "",
  initialLayer = "all",
  initialDirection = "all",
}: {
  assets: readonly AssetPosition[];
  initialQuery?: string;
  initialLayer?: LayerFilter;
  initialDirection?: DirectionFilter;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [layer, setLayer] = useState<LayerFilter>(initialLayer);
  const [direction, setDirection] = useState<DirectionFilter>(initialDirection);
  const filtered = useMemo(
    () => filterAssetPositions(assets, { query, layer, direction }),
    [assets, direction, layer, query],
  );

  return (
    <section className={styles.portfolioSection} aria-labelledby="portfolio-heading">
      <div className={styles.sectionHeading}>
        <div>
          <p className={styles.sectionEyebrow}>The five layers</p>
          <h2 id="portfolio-heading">Portfolio composition</h2>
        </div>
        <p>
          {filtered.length} of {assets.length} assets
        </p>
      </div>
      <div className={styles.filters} role="search">
        <label>
          <span>Search assets</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Name or symbol"
          />
        </label>
        <label>
          <span>Layer</span>
          <select
            value={layer}
            onChange={(event) => setLayer(event.target.value as LayerFilter)}
          >
            <option value="all">All layers</option>
            {LAYERS.map((layerId) => (
              <option value={layerId} key={layerId}>
                {LAYER_LABELS[layerId]}
              </option>
            ))}
            <option value="unclassified">Unclassified</option>
          </select>
        </label>
        <label>
          <span>Direction</span>
          <select
            value={direction}
            onChange={(event) =>
              setDirection(event.target.value as DirectionFilter)
            }
          >
            <option value="all">All directions</option>
            <option value="long">Long</option>
            <option value="short">Short</option>
            <option value="flat">Flat</option>
            <option value="unknown">Unknown</option>
          </select>
        </label>
      </div>

      {filtered.length === 0 ? (
        <div className={styles.noResults} role="status">
          <strong>No assets match these filters.</strong>
          <span>Clear the search or choose a different layer or direction.</span>
        </div>
      ) : (
        <div className={styles.layers}>
          {LAYERS.map((layerId) => {
            const layerAssets = filtered.filter((asset) => asset.layer === layerId);
            return layerAssets.length > 0 ? (
              <LayerTable
                label={LAYER_LABELS[layerId]}
                assets={layerAssets}
                open
                key={layerId}
              />
            ) : null;
          })}
          {filtered.some((asset) => asset.layer === null) ? (
            <LayerTable
              label="Unclassified · registry unavailable"
              assets={filtered.filter((asset) => asset.layer === null)}
              open
            />
          ) : null}
        </div>
      )}
    </section>
  );
}
