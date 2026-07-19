const UINT256_MAX = (1n << 256n) - 1n;
const TEN_THOUSAND = 10_000n;

export class AmountInputError extends Error {
  constructor(
    readonly code:
      | "empty"
      | "invalid-format"
      | "non-positive"
      | "too-many-decimals"
      | "overflow",
    message: string,
  ) {
    super(message);
    this.name = "AmountInputError";
  }
}

export function parseTokenAmount(value: string, decimals: number): bigint {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 255) {
    throw new AmountInputError("invalid-format", "Token decimals are invalid.");
  }

  const input = value.trim();
  if (input.length === 0) {
    throw new AmountInputError("empty", "Enter an amount.");
  }

  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(input)) {
    throw new AmountInputError(
      "invalid-format",
      "Use a positive decimal amount without commas or exponent notation.",
    );
  }

  const [whole, fraction = ""] = input.split(".");
  if (fraction.length > decimals) {
    throw new AmountInputError(
      "too-many-decimals",
      `This token supports at most ${decimals} decimal places.`,
    );
  }

  const scale = 10n ** BigInt(decimals);
  const raw = BigInt(whole) * scale + BigInt(fraction.padEnd(decimals, "0") || "0");
  if (raw === 0n) {
    throw new AmountInputError("non-positive", "Amount must be greater than zero.");
  }
  if (raw > UINT256_MAX) {
    throw new AmountInputError("overflow", "Amount exceeds the contract limit.");
  }
  return raw;
}

export function formatTokenAmount(
  value: bigint,
  decimals: number,
  options: { maximumFractionDigits?: number; trim?: boolean } = {},
): string {
  const { maximumFractionDigits = Math.min(decimals, 6), trim = true } = options;
  const safeMaximum = Math.max(0, Math.min(decimals, maximumFractionDigits));
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const scale = 10n ** BigInt(decimals);
  const whole = absolute / scale;
  const fraction = (absolute % scale).toString().padStart(decimals, "0");
  let visibleFraction = fraction.slice(0, safeMaximum);
  if (trim) visibleFraction = visibleFraction.replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole.toLocaleString("en-US")}${
    visibleFraction ? `.${visibleFraction}` : ""
  }`;
}

/** Use for confirmation-critical values so a non-zero base unit is never shown as zero. */
export function formatExactTokenAmount(value: bigint, decimals: number): string {
  return formatTokenAmount(value, decimals, {
    maximumFractionDigits: decimals,
    trim: true,
  });
}

export function formatCompactTokenAmount(value: bigint, decimals: number): string {
  const scale = 10n ** BigInt(decimals);
  const whole = value / scale;
  const thresholds: readonly [bigint, string][] = [
    [1_000_000_000n, "B"],
    [1_000_000n, "M"],
    [1_000n, "K"],
  ];

  for (const [threshold, suffix] of thresholds) {
    if (whole >= threshold) {
      const scaledTenths = (value * 10n) / (scale * threshold);
      const integer = scaledTenths / 10n;
      const decimal = scaledTenths % 10n;
      return `${integer}${decimal === 0n ? "" : `.${decimal}`}${suffix}`;
    }
  }

  return formatTokenAmount(value, decimals, { maximumFractionDigits: 4 });
}

export function minimumOutput(expected: bigint, slippageBps: number): bigint {
  assertSlippage(slippageBps);
  return (expected * (TEN_THOUSAND - BigInt(slippageBps))) / TEN_THOUSAND;
}

export function maximumInput(expected: bigint, slippageBps: number): bigint {
  assertSlippage(slippageBps);
  const numerator = expected * (TEN_THOUSAND + BigInt(slippageBps));
  return divideRoundingUp(numerator, TEN_THOUSAND);
}

export function divideRoundingUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("Denominator must be positive.");
  if (numerator < 0n) throw new RangeError("Numerator must not be negative.");
  if (numerator === 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

export function ownershipParts(
  balance: bigint,
  totalSupply: bigint,
): { numerator: bigint; denominator: bigint } | null {
  if (totalSupply <= 0n || balance <= 0n) return null;
  return { numerator: balance, denominator: totalSupply };
}

export function formatOwnership(balance: bigint, totalSupply: bigint): string {
  const ownership = ownershipParts(balance, totalSupply);
  if (!ownership) return "0%";

  // Four decimal places of percent, floored so the UI never overstates ownership.
  const percentTenThousandths =
    (ownership.numerator * 1_000_000n) / ownership.denominator;
  const whole = percentTenThousandths / 10_000n;
  const fraction = (percentTenThousandths % 10_000n)
    .toString()
    .padStart(4, "0")
    .replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""}%`;
}

function assertSlippage(slippageBps: number): void {
  if (!Number.isSafeInteger(slippageBps) || slippageBps < 0 || slippageBps >= 10_000) {
    throw new RangeError("Slippage must be an integer from 0 to 9,999 bps.");
  }
}
