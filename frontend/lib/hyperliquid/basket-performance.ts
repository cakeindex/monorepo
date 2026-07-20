import type { CatalogAsset } from "./catalog";

export const BASKET_PERFORMANCE_RANGES = [
  "24H",
  "7D",
  "1M",
  "3M",
  "ALL",
] as const;

export type BasketPerformanceRange = (typeof BASKET_PERFORMANCE_RANGES)[number];

export const BASKET_STARTING_NOTIONAL_USD = 10_000;
export const MAX_BASKET_CHART_POINTS = 320;

export interface MarketCandle {
  timestamp: number;
  close: number;
}

export interface AssetCandleSeries {
  asset: Pick<CatalogAsset, "displayName" | "venueSymbol">;
  candles: readonly MarketCandle[];
}

export interface BasketPnlPoint {
  timestamp: number;
  pnlUsd: number;
}

export interface BasketAssetPnl {
  displayName: string;
  venueSymbol: string;
  startPrice: number;
  endPrice: number;
  pnlUsd: number;
  returnPct: number;
}

export interface BasketPerformanceResponse {
  range: BasketPerformanceRange;
  generatedAt: string;
  source: "Hyperliquid candleSnapshot";
  methodology: "equal-weight-price-return";
  startingNotionalUsd: number;
  allocationPerAssetUsd: number;
  startTimestamp: number;
  endTimestamp: number;
  endingPnlUsd: number;
  returnPct: number;
  points: BasketPnlPoint[];
  assets: BasketAssetPnl[];
}

export class BasketPerformanceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BasketPerformanceError";
  }
}

function round(value: number, fractionDigits = 8): number {
  const scale = 10 ** fractionDigits;
  return Math.round((value + Number.EPSILON) * scale) / scale;
}

function normalizeCandles(candles: readonly MarketCandle[]): MarketCandle[] {
  const byTimestamp = new Map<number, MarketCandle>();

  for (const candle of candles) {
    if (
      !Number.isSafeInteger(candle.timestamp) ||
      candle.timestamp < 0 ||
      !Number.isFinite(candle.close) ||
      candle.close <= 0
    ) {
      continue;
    }
    byTimestamp.set(candle.timestamp, candle);
  }

  return [...byTimestamp.values()].sort(
    (left, right) => left.timestamp - right.timestamp,
  );
}

export function downsampleBasketPoints(
  points: readonly BasketPnlPoint[],
  maximum = MAX_BASKET_CHART_POINTS,
): BasketPnlPoint[] {
  if (maximum < 2) {
    throw new RangeError("A basket chart needs at least two retained points");
  }
  if (points.length <= maximum) return [...points];

  const sampled: BasketPnlPoint[] = [];
  let previousIndex = -1;
  for (let sample = 0; sample < maximum; sample += 1) {
    const index = Math.round((sample * (points.length - 1)) / (maximum - 1));
    if (index !== previousIndex) {
      sampled.push(points[index]);
      previousIndex = index;
    }
  }
  return sampled;
}

/**
 * Builds a price-only equal-weight basket and rebases it to $0 at the first
 * timestamp for which every selected asset has a valid close. Each asset gets
 * the same starting dollar allocation, so high-priced markets do not dominate
 * the consolidated P&L merely because one unit costs more.
 */
export function aggregateEqualWeightPnl(
  input: readonly AssetCandleSeries[],
  startingNotionalUsd = BASKET_STARTING_NOTIONAL_USD,
): Omit<
  BasketPerformanceResponse,
  "range" | "generatedAt" | "source" | "methodology"
> {
  if (input.length === 0) {
    throw new BasketPerformanceError("No selected assets were provided");
  }
  if (!Number.isFinite(startingNotionalUsd) || startingNotionalUsd <= 0) {
    throw new BasketPerformanceError("Starting notional must be positive");
  }

  const normalized = input.map((series) => ({
    asset: series.asset,
    candles: normalizeCandles(series.candles),
  }));
  const missing = normalized.find((series) => series.candles.length === 0);
  if (missing) {
    throw new BasketPerformanceError(
      `No valid candles were returned for ${missing.asset.venueSymbol}`,
    );
  }

  const startTimestamp = Math.max(
    ...normalized.map((series) => series.candles[0].timestamp),
  );
  const timestamps = [
    ...new Set(
      normalized.flatMap((series) =>
        series.candles
          .filter((candle) => candle.timestamp >= startTimestamp)
          .map((candle) => candle.timestamp),
      ),
    ),
  ].sort((left, right) => left - right);

  if (timestamps.length < 2) {
    throw new BasketPerformanceError(
      "The selected assets do not have enough overlapping candle history",
    );
  }

  const allocationPerAssetUsd = startingNotionalUsd / normalized.length;
  const cursors = normalized.map((series) => {
    let index = 0;
    while (
      index + 1 < series.candles.length &&
      series.candles[index + 1].timestamp <= startTimestamp
    ) {
      index += 1;
    }
    return {
      ...series,
      index,
      baselinePrice: series.candles[index].close,
    };
  });

  const points = timestamps.map((timestamp, timestampIndex) => {
    let pnlUsd = 0;
    for (const cursor of cursors) {
      while (
        cursor.index + 1 < cursor.candles.length &&
        cursor.candles[cursor.index + 1].timestamp <= timestamp
      ) {
        cursor.index += 1;
      }
      pnlUsd +=
        allocationPerAssetUsd *
        (cursor.candles[cursor.index].close / cursor.baselinePrice - 1);
    }

    return {
      timestamp,
      pnlUsd: timestampIndex === 0 ? 0 : round(pnlUsd),
    };
  });

  const assets = cursors.map((cursor) => {
    const endPrice = cursor.candles[cursor.index].close;
    const returnPct = (endPrice / cursor.baselinePrice - 1) * 100;
    return {
      displayName: cursor.asset.displayName,
      venueSymbol: cursor.asset.venueSymbol,
      startPrice: cursor.baselinePrice,
      endPrice,
      pnlUsd: round(allocationPerAssetUsd * (returnPct / 100)),
      returnPct: round(returnPct),
    };
  });
  const endingPnlUsd = round(
    assets.reduce((total, asset) => total + asset.pnlUsd, 0),
  );

  return {
    startingNotionalUsd,
    allocationPerAssetUsd,
    startTimestamp,
    endTimestamp: points[points.length - 1].timestamp,
    endingPnlUsd,
    returnPct: round((endingPnlUsd / startingNotionalUsd) * 100),
    points: downsampleBasketPoints(points),
    assets,
  };
}

export function isBasketPerformanceRange(
  value: string | null,
): value is BasketPerformanceRange {
  return BASKET_PERFORMANCE_RANGES.includes(value as BasketPerformanceRange);
}
