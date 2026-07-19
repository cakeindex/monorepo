import type { DecimalString, RawUsdc6 } from "./types";

const DECIMAL_INTEGER = /^-?(?:0|[1-9]\d*)$/;

export interface FixedFormatOptions {
  minimumFractionDigits?: number;
  maximumFractionDigits?: number;
  signDisplay?: "auto" | "always" | "exceptZero";
  useGrouping?: boolean;
}

function powerOfTen(exponent: number): bigint {
  return 10n ** BigInt(exponent);
}

function assertDigitCount(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new RangeError(`${name} must be an integer between 0 and 100`);
  }
}

function groupInteger(value: string): string {
  return value.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function roundToScale(
  absoluteValue: bigint,
  sourceDecimals: number,
  targetDecimals: number,
): bigint {
  if (targetDecimals >= sourceDecimals) {
    return absoluteValue * powerOfTen(targetDecimals - sourceDecimals);
  }

  const divisor = powerOfTen(sourceDecimals - targetDecimals);
  const quotient = absoluteValue / divisor;
  const remainder = absoluteValue % divisor;
  return remainder * 2n >= divisor ? quotient + 1n : quotient;
}

function divideRoundHalfAwayFromZero(
  numerator: bigint,
  denominator: bigint,
): bigint {
  if (denominator <= 0n) {
    throw new RangeError("denominator must be positive");
  }

  const negative = numerator < 0n;
  const absoluteNumerator = negative ? -numerator : numerator;
  const rounded =
    (absoluteNumerator + denominator / 2n) / denominator;
  return negative ? -rounded : rounded;
}

export function parseDecimalString(value: DecimalString): bigint {
  if (!DECIMAL_INTEGER.test(value)) {
    throw new TypeError(`Invalid decimal integer: ${value}`);
  }

  return BigInt(value);
}

/**
 * Formats a scaled integer without ever converting the amount to a Number.
 * Values discarded at the requested precision are rounded half away from zero.
 */
export function formatFixed(
  rawValue: DecimalString | bigint,
  decimals: number,
  options: FixedFormatOptions = {},
): string {
  assertDigitCount(decimals, "decimals");

  const minimumFractionDigits = options.minimumFractionDigits ?? 0;
  const maximumFractionDigits = options.maximumFractionDigits ?? decimals;
  assertDigitCount(minimumFractionDigits, "minimumFractionDigits");
  assertDigitCount(maximumFractionDigits, "maximumFractionDigits");

  if (minimumFractionDigits > maximumFractionDigits) {
    throw new RangeError(
      "minimumFractionDigits cannot exceed maximumFractionDigits",
    );
  }

  const value =
    typeof rawValue === "bigint" ? rawValue : parseDecimalString(rawValue);
  const absoluteValue = value < 0n ? -value : value;
  const scaledValue = roundToScale(
    absoluteValue,
    decimals,
    maximumFractionDigits,
  );
  const displayScale = powerOfTen(maximumFractionDigits);
  const integerPart = scaledValue / displayScale;
  const fractionPart = scaledValue % displayScale;
  const integerText = options.useGrouping === false
    ? integerPart.toString()
    : groupInteger(integerPart.toString());

  let fractionText = maximumFractionDigits === 0
    ? ""
    : fractionPart.toString().padStart(maximumFractionDigits, "0");

  while (
    fractionText.length > minimumFractionDigits &&
    fractionText.endsWith("0")
  ) {
    fractionText = fractionText.slice(0, -1);
  }

  // Determine the sign after rounding so tiny negative values render as zero,
  // never as the misleading string "-0".
  const isZero = scaledValue === 0n;
  const signDisplay = options.signDisplay ?? "auto";
  const sign = value < 0n && !isZero
    ? "-"
    : value > 0n &&
        (signDisplay === "always" || signDisplay === "exceptZero")
      ? "+"
      : isZero && signDisplay === "always"
        ? "+"
        : "";

  return `${sign}${integerText}${fractionText ? `.${fractionText}` : ""}`;
}

export function formatUsdc6(
  value: RawUsdc6,
  options: FixedFormatOptions = {},
): string {
  return formatFixed(value, 6, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    ...options,
  });
}

export function formatUsdc6Currency(
  value: RawUsdc6,
  options: FixedFormatOptions = {},
): string {
  const formatted = formatUsdc6(value, options);
  return formatted.startsWith("-")
    ? `-$${formatted.slice(1)}`
    : formatted.startsWith("+")
      ? `+$${formatted.slice(1)}`
    : `$${formatted}`;
}

export function formatBasisPoints(
  value: DecimalString | bigint,
  options: FixedFormatOptions = {},
): string {
  return `${formatFixed(value, 2, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
    signDisplay: "exceptZero",
    ...options,
  })}%`;
}

/** Returns signed basis points, rounded half away from zero. */
export function calculatePercentageChangeBps(
  start: RawUsdc6 | null,
  end: RawUsdc6 | null,
): bigint | null {
  if (start === null || end === null) {
    return null;
  }

  const startValue = parseDecimalString(start);
  if (startValue <= 0n) {
    return null;
  }

  const endValue = parseDecimalString(end);
  return divideRoundHalfAwayFromZero(
    (endValue - startValue) * 10_000n,
    startValue,
  );
}

export function formatPercentageChange(
  start: RawUsdc6 | null,
  end: RawUsdc6 | null,
): string | null {
  const change = calculatePercentageChangeBps(start, end);
  return change === null ? null : formatBasisPoints(change);
}

export function formatInteger(value: DecimalString): string {
  return formatFixed(value, 0);
}

export function formatSnapshotTimestamp(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    return timestamp;
  }

  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}

export function formatSnapshotDay(timestamp: string): string {
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) {
    return timestamp;
  }

  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(date);
}

export function formatAgeSeconds(value: DecimalString): string {
  const seconds = parseDecimalString(value);
  if (seconds < 0n) {
    return "unknown";
  }

  const units = [
    { seconds: 86_400n, singular: "day", plural: "days" },
    { seconds: 3_600n, singular: "hour", plural: "hours" },
    { seconds: 60n, singular: "minute", plural: "minutes" },
    { seconds: 1n, singular: "second", plural: "seconds" },
  ] as const;

  for (const unit of units) {
    if (seconds >= unit.seconds || unit.seconds === 1n) {
      const count = seconds / unit.seconds;
      return `${formatFixed(count, 0)} ${count === 1n ? unit.singular : unit.plural}`;
    }
  }

  return "0 seconds";
}
