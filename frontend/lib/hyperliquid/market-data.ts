/**
 * Server-side reads of Hyperliquid's public Info API for live market data.
 * Used by the /yield asset universe — this is venue market data, independent
 * of the vault's deployment state. Responses are cached per the revalidate
 * window; a failed fetch yields `null` so the UI can say so honestly.
 */

const INFO_URL = "https://api.hyperliquid.xyz/info";
/** Main DEX ("") hosts the native perps; xyz/para are HIP-3 DEXes. */
const DEXES = ["", "xyz", "para"] as const;
export const MARKET_DATA_REVALIDATE_SECONDS = 60;

export type AssetMarket = {
  markPx: number;
  prevDayPx: number;
  /** Fractional 24h change, e.g. 0.023 for +2.3%. */
  change24h: number;
  dayNtlVlm: number;
  /** Hourly funding rate as a fraction. */
  funding: number;
};

type MetaAndAssetCtxsResponse = [
  { universe: { name: string }[] },
  Record<string, string>[],
];

async function fetchDex(dex: string): Promise<MetaAndAssetCtxsResponse | null> {
  try {
    const res = await fetch(INFO_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(
        dex === ""
          ? { type: "metaAndAssetCtxs" }
          : { type: "metaAndAssetCtxs", dex },
      ),
      next: { revalidate: MARKET_DATA_REVALIDATE_SECONDS },
    });
    if (!res.ok) return null;
    return (await res.json()) as MetaAndAssetCtxsResponse;
  } catch {
    return null;
  }
}

/** Pure: merge one DEX response into the index. Exported for tests. */
export function indexDexResponse(
  index: Map<string, AssetMarket>,
  response: MetaAndAssetCtxsResponse,
): void {
  const [meta, ctxs] = response;
  meta.universe.forEach((asset, i) => {
    const ctx = ctxs[i];
    if (!ctx) return;
    const markPx = Number(ctx.markPx);
    const prevDayPx = Number(ctx.prevDayPx);
    if (!Number.isFinite(markPx) || !Number.isFinite(prevDayPx)) return;
    index.set(asset.name, {
      markPx,
      prevDayPx,
      change24h: prevDayPx === 0 ? 0 : (markPx - prevDayPx) / prevDayPx,
      dayNtlVlm: Number(ctx.dayNtlVlm) || 0,
      funding: Number(ctx.funding) || 0,
    });
  });
}

/**
 * Live market data keyed by venue symbol ("xyz:NVDA", "para:CRDO", "NEAR").
 * Returns null when the Info API could not be read at all.
 */
export async function getMarketData(): Promise<Map<
  string,
  AssetMarket
> | null> {
  const responses = await Promise.all(DEXES.map(fetchDex));
  const ok = responses.filter((r): r is MetaAndAssetCtxsResponse => r !== null);
  if (ok.length === 0) return null;
  const index = new Map<string, AssetMarket>();
  for (const response of ok) indexDexResponse(index, response);
  return index;
}
