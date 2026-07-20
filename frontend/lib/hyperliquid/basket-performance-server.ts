import "server-only";

import { ASSET_CATALOG } from "./catalog";
import {
  aggregateEqualWeightPnl,
  BasketPerformanceError,
  type BasketPerformanceRange,
  type BasketPerformanceResponse,
  type MarketCandle,
} from "./basket-performance";

const INFO_URL = "https://api.hyperliquid.xyz/info";
const DAY_MS = 86_400_000;

const RANGE_REQUEST: Record<
  BasketPerformanceRange,
  { interval: string; lookbackMs: number | null }
> = {
  "24H": { interval: "15m", lookbackMs: DAY_MS },
  "7D": { interval: "1h", lookbackMs: 7 * DAY_MS },
  "1M": { interval: "4h", lookbackMs: 30 * DAY_MS },
  "3M": { interval: "12h", lookbackMs: 90 * DAY_MS },
  ALL: { interval: "1d", lookbackMs: null },
};

interface HyperliquidCandle {
  t: number;
  c: string;
}

function isHyperliquidCandle(value: unknown): value is HyperliquidCandle {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    Number.isSafeInteger(record.t) &&
    typeof record.c === "string" &&
    record.c.trim() !== "" &&
    Number.isFinite(Number(record.c)) &&
    Number(record.c) > 0
  );
}

async function fetchCandles(
  coin: string,
  range: BasketPerformanceRange,
  endTime: number,
): Promise<MarketCandle[]> {
  const request = RANGE_REQUEST[range];
  const startTime =
    request.lookbackMs === null ? 0 : endTime - request.lookbackMs;
  const response = await fetch(INFO_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "candleSnapshot",
      req: { coin, interval: request.interval, startTime, endTime },
    }),
    next: { revalidate: range === "24H" ? 60 : 300 },
  });

  if (!response.ok) {
    throw new BasketPerformanceError(
      `Hyperliquid returned HTTP ${response.status} for ${coin}`,
    );
  }
  const payload: unknown = await response.json();
  if (!Array.isArray(payload)) {
    throw new BasketPerformanceError(
      `Hyperliquid returned an invalid candle response for ${coin}`,
    );
  }

  return payload.filter(isHyperliquidCandle).map((candle) => ({
    timestamp: candle.t,
    close: Number(candle.c),
  }));
}

export async function getBasketPerformance(
  range: BasketPerformanceRange,
  now = new Date(),
): Promise<BasketPerformanceResponse> {
  const selectedAssets = ASSET_CATALOG.filter((asset) => asset.active);
  if (selectedAssets.length !== 10) {
    throw new BasketPerformanceError(
      `Expected 10 selected assets, found ${selectedAssets.length}`,
    );
  }

  const endTime = now.getTime();
  const candleSeries = await Promise.all(
    selectedAssets.map(async (asset) => ({
      asset,
      candles: await fetchCandles(asset.venueSymbol, range, endTime),
    })),
  );
  const aggregate = aggregateEqualWeightPnl(candleSeries);

  return {
    range,
    generatedAt: now.toISOString(),
    source: "Hyperliquid candleSnapshot",
    methodology: "equal-weight-price-return",
    ...aggregate,
  };
}
