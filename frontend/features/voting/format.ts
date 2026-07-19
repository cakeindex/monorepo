import type { BiasBps } from "./types";

const groupWhole = (value: bigint) => {
  const digits = value.toString();
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

export const formatBias = (biasBps: BiasBps, compact = false) => {
  if (biasBps === 0) return compact ? "0%" : "Neutral · 0%";
  const sign = biasBps > 0 ? "+" : "−";
  const absolute = Math.abs(biasBps);
  const whole = Math.floor(absolute / 100);
  const fraction = absolute % 100;
  const percentage = fraction === 0
    ? `${whole}%`
    : `${whole}.${fraction.toString().padStart(2, "0").replace(/0$/, "")}%`;
  return `${sign}${percentage}`;
};

export const formatParticipation = (basisPoints: number) => {
  const whole = Math.floor(basisPoints / 100);
  const fraction = Math.abs(basisPoints % 100);
  return fraction === 0 ? `${whole}%` : `${whole}.${fraction.toString().padStart(2, "0").replace(/0$/, "")}%`;
};

export const formatShares = (value: bigint, decimals = 18, fractionDigits = 2) => {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const remainder = value % scale;
  const precisionScale = 10n ** BigInt(fractionDigits);
  const fraction = (remainder * precisionScale) / scale;
  return `${groupWhole(whole)}.${fraction.toString().padStart(fractionDigits, "0")}`;
};

export const formatUsdMicros = (value: bigint) => {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 1_000_000n;
  const cents = (absolute % 1_000_000n) / 10_000n;
  return `${negative ? "−" : ""}$${groupWhole(whole)}.${cents.toString().padStart(2, "0")}`;
};

export const formatUtc = (isoTimestamp: string) => {
  const date = new Date(isoTimestamp);
  if (Number.isNaN(date.getTime())) return "Unavailable";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
};

export const shortenAddress = (address: string) =>
  address.length <= 12 ? address : `${address.slice(0, 6)}…${address.slice(-4)}`;

export const pluralize = (count: number, singular: string, plural = `${singular}s`) =>
  `${count} ${count === 1 ? singular : plural}`;
