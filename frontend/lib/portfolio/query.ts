import type { Address } from "viem";

export const PORTFOLIO_STALE_TIME_MS = 15_000;
export const PORTFOLIO_REFRESH_INTERVAL_MS = 30_000;
export const PORTFOLIO_GC_TIME_MS = 5 * 60_000;

export function portfolioQueryKey(input: {
  chainId: number;
  deploymentRelease: string;
  account: Address;
}) {
  return [
    "portfolio-snapshot",
    input.chainId,
    input.deploymentRelease,
    input.account.toLowerCase(),
  ] as const;
}
