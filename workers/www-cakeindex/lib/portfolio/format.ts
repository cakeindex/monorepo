import type { Datum, FixedPoint } from "./types";

const MINUS = "−";

type FormatFixedOptions = {
  maxFractionDigits?: number;
  minFractionDigits?: number;
  showPlus?: boolean;
  group?: boolean;
};

function checkedDigits(value: number, label: string, max = 255): number {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`${label} must be an integer from 0 to ${max}`);
  }
  return value;
}

function groupWhole(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

export function formatFixed(
  fixed: FixedPoint,
  options: FormatFixedOptions = {},
): string {
  const decimals = checkedDigits(fixed.decimals, "decimals");
  const maxFractionDigits = checkedDigits(
    options.maxFractionDigits ?? Math.min(decimals, 4),
    "maxFractionDigits",
    20,
  );
  const minFractionDigits = checkedDigits(
    options.minFractionDigits ?? 0,
    "minFractionDigits",
    20,
  );
  if (minFractionDigits > maxFractionDigits) {
    throw new Error("minFractionDigits cannot exceed maxFractionDigits");
  }

  const displayedDecimals = Math.min(decimals, maxFractionDigits);
  const negative = fixed.value < BigInt(0);
  const absolute = negative ? -fixed.value : fixed.value;
  const removedDecimals = decimals - displayedDecimals;
  const roundingScale = BigInt(10) ** BigInt(removedDecimals);
  const rounded =
    removedDecimals === 0
      ? absolute
      : (absolute + roundingScale / BigInt(2)) / roundingScale;

  if (absolute !== BigInt(0) && rounded === BigInt(0)) {
    const threshold =
      displayedDecimals === 0
        ? "1"
        : `0.${"0".repeat(displayedDecimals - 1)}1`;
    return negative ? `>${MINUS}${threshold}` : `<${threshold}`;
  }

  const displayScale = BigInt(10) ** BigInt(displayedDecimals);
  const wholeRaw = (rounded / displayScale).toString();
  const whole = options.group === false ? wholeRaw : groupWhole(wholeRaw);
  let fraction =
    displayedDecimals === 0
      ? ""
      : (rounded % displayScale).toString().padStart(displayedDecimals, "0");

  while (
    fraction.length > minFractionDigits &&
    fraction.endsWith("0")
  ) {
    fraction = fraction.slice(0, -1);
  }

  const sign =
    rounded === BigInt(0)
      ? ""
      : negative
        ? MINUS
        : options.showPlus
          ? "+"
          : "";
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}

export function formatDatum<T>(
  datum: Datum<T>,
  format: (value: T) => string,
): string {
  return datum.status === "ready" ? format(datum.value) : "—";
}

export function formatToken(
  datum: Datum<FixedPoint>,
  symbol?: string,
  options?: FormatFixedOptions,
): string {
  return formatDatum(datum, (value) => {
    const formatted = formatFixed(value, options);
    return symbol ? `${formatted} ${symbol}` : formatted;
  });
}

export function formatBps(
  datum: Datum<bigint>,
  options: { showPlus?: boolean } = {},
): string {
  return formatDatum(datum, (value) =>
    `${formatFixed(
      { value, decimals: 2 },
      {
        maxFractionDigits: 2,
        minFractionDigits: 0,
        showPlus: options.showPlus,
      },
    )}%`,
  );
}

export function formatLeverage(datum: Datum<bigint>): string {
  return formatDatum(
    datum,
    (value) =>
      `${formatFixed(
        { value, decimals: 4 },
        { maxFractionDigits: 2, minFractionDigits: 0 },
      )}×`,
  );
}

export type Freshness =
  | { status: "fresh"; ageMs: number }
  | { status: "stale"; ageMs: number }
  | { status: "clock-skew"; ageMs: number }
  | { status: "unknown"; ageMs: null };

export function getFreshness(
  timestampSeconds: number | null | undefined,
  nowMs = Date.now(),
  staleAfterMs = 60_000,
  futureToleranceMs = 30_000,
): Freshness {
  if (
    timestampSeconds === null ||
    timestampSeconds === undefined ||
    !Number.isFinite(timestampSeconds) ||
    timestampSeconds <= 0
  ) {
    return { status: "unknown", ageMs: null };
  }
  const ageMs = nowMs - timestampSeconds * 1_000;
  if (ageMs < -futureToleranceMs) return { status: "clock-skew", ageMs };
  if (ageMs > staleAfterMs) return { status: "stale", ageMs };
  return { status: "fresh", ageMs: Math.max(0, ageMs) };
}

export function formatFreshness(freshness: Freshness): string {
  if (freshness.status === "unknown") return "Timestamp unavailable";
  if (freshness.status === "clock-skew") return "Clock mismatch";
  const seconds = Math.floor(freshness.ageMs / 1_000);
  if (seconds < 5) return freshness.status === "stale" ? "Stale" : "Just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

export function formatTimestamp(timestampSeconds: number | null): string {
  if (timestampSeconds === null || !Number.isFinite(timestampSeconds)) return "—";
  return new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(timestampSeconds * 1_000));
}

export function formatAddress(address: string): string {
  return address.length > 12
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address;
}

export function datumReason<T>(datum: Datum<T>): string | undefined {
  return datum.status === "ready" ? undefined : datum.reason;
}
