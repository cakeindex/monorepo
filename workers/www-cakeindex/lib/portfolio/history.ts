import {
  ready,
  unavailable,
  type Datum,
  type FixedPoint,
  type HistoricalRate,
} from "./types";

const SECONDS_PER_YEAR = BigInt(365 * 24 * 60 * 60);

type SourceMetadata = {
  source: string;
  sourceUrl: string;
  windowStartedAt: number;
  asOf: number;
};

function sameScale(...values: FixedPoint[]): boolean {
  return values.every((value) => value.decimals === values[0]?.decimals);
}

export function calculate24hChange(input: SourceMetadata & {
  openingIndexValue: FixedPoint;
  closingIndexValue: FixedPoint;
}): Datum<HistoricalRate> {
  const { openingIndexValue, closingIndexValue } = input;
  if (!sameScale(openingIndexValue, closingIndexValue)) {
    return unavailable("24h observations use different decimal scales");
  }
  if (openingIndexValue.value <= BigInt(0)) {
    return unavailable("24h change requires a positive opening index value");
  }
  if (input.asOf <= input.windowStartedAt) {
    return unavailable("24h change requires an ordered observation window");
  }

  return ready({
    bps:
      ((closingIndexValue.value - openingIndexValue.value) * BigInt(10_000)) /
      openingIndexValue.value,
    source: input.source,
    sourceUrl: input.sourceUrl,
    asOf: input.asOf,
    windowStartedAt: input.windowStartedAt,
    methodology:
      "Simple percentage change between independently indexed CAKE share-price observations; not an historical eth_call.",
  });
}

export function estimateSimpleFeeApy(input: SourceMetadata & {
  feesAccrued: FixedPoint;
  openingEquity: FixedPoint;
  closingEquity: FixedPoint;
}): Datum<HistoricalRate> {
  const { feesAccrued, openingEquity, closingEquity } = input;
  if (!sameScale(feesAccrued, openingEquity, closingEquity)) {
    return unavailable("Fee and equity observations use different decimal scales");
  }
  const elapsed = input.asOf - input.windowStartedAt;
  if (!Number.isSafeInteger(elapsed) || elapsed <= 0) {
    return unavailable("Fee APY requires a positive observation window");
  }
  if (feesAccrued.value < BigInt(0)) {
    return unavailable("Accrued fees cannot be negative");
  }
  const averageEquity =
    (openingEquity.value + closingEquity.value) / BigInt(2);
  if (averageEquity <= BigInt(0)) {
    return unavailable("Fee APY requires positive average vault equity");
  }

  return ready({
    bps:
      (feesAccrued.value * SECONDS_PER_YEAR * BigInt(10_000)) /
      (averageEquity * BigInt(elapsed)),
    source: input.source,
    sourceUrl: input.sourceUrl,
    asOf: input.asOf,
    windowStartedAt: input.windowStartedAt,
    methodology:
      "Estimated simple, non-compounded APY: indexed fees accrued during the stated window divided by average indexed vault equity, annualized over 365 days. Excludes trading PnL, slippage, funding, and gas unless the source records them as fees.",
  });
}
