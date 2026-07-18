"use client";

import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePublicClient } from "wagmi";
import type { Address } from "viem";

import {
  getDeploymentManifest,
  isSupportedChainId,
} from "@/lib/contracts/deployments";
import {
  PORTFOLIO_GC_TIME_MS,
  PORTFOLIO_REFRESH_INTERVAL_MS,
  PORTFOLIO_STALE_TIME_MS,
  portfolioQueryKey,
} from "@/lib/portfolio/query";
import {
  createViemAtomicCallExecutor,
  readPortfolioSnapshot,
} from "@/lib/portfolio/read-snapshot";
import { UNRESOLVED_ASSET_REGISTRY } from "@/lib/portfolio/registry";

export function usePortfolioSnapshot(input: {
  account: Address | undefined;
  chainId: number;
}) {
  const { account, chainId } = input;
  const deployment = getDeploymentManifest(chainId);
  const publicClient = usePublicClient({
    chainId: isSupportedChainId(chainId) ? chainId : undefined,
  });
  const queryClient = useQueryClient();
  const previousAccount = useRef<Address | undefined>(undefined);

  useEffect(() => {
    const previous = previousAccount.current;
    if (previous && previous.toLowerCase() !== account?.toLowerCase()) {
      queryClient.removeQueries({
        predicate: (query) =>
          query.queryKey[0] === "portfolio-snapshot" &&
          query.queryKey[3] === previous.toLowerCase(),
      });
    }
    previousAccount.current = account;
  }, [account, queryClient]);

  const enabled = Boolean(
    account &&
      publicClient &&
      deployment &&
      deployment.status === "deployed" &&
      deployment.contracts.vault,
  );

  const fallbackAccount =
    account ?? "0x0000000000000000000000000000000000000001";
  const query = useQuery({
    queryKey: portfolioQueryKey({
      chainId,
      deploymentRelease: deployment?.release ?? "unsupported",
      account: fallbackAccount,
    }),
    enabled,
    queryFn: ({ signal }) => {
      if (!account || !publicClient || !deployment) {
        throw new Error("Portfolio query started without an active deployment");
      }
      return readPortfolioSnapshot({
        account,
        deployment,
        assets: UNRESOLVED_ASSET_REGISTRY,
        execute: createViemAtomicCallExecutor(publicClient),
        signal,
      });
    },
    staleTime: PORTFOLIO_STALE_TIME_MS,
    gcTime: PORTFOLIO_GC_TIME_MS,
    refetchInterval: PORTFOLIO_REFRESH_INTERVAL_MS,
    retry: 2,
    retryDelay: (attempt) => Math.min(1_000 * 2 ** attempt, 8_000),
    structuralSharing: false,
  });

  return { deployment, query };
}
