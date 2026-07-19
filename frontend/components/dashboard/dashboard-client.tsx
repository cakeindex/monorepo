"use client";

import { useAccount, useChainId, useConnect, useDisconnect } from "wagmi";

import { usePortfolioSnapshot } from "@/hooks/use-portfolio-snapshot";

import { PortfolioDashboard, type DashboardViewState } from "./portfolio-dashboard";

export function DashboardClient() {
  const account = useAccount();
  const configuredChainId = useChainId();
  const chainId = account.chainId ?? configuredChainId;
  const { connectors, connect, error: connectError, isPending: connecting } =
    useConnect();
  const { disconnect } = useDisconnect();
  const { deployment, query } = usePortfolioSnapshot({
    account: account.address,
    chainId,
  });

  let state: DashboardViewState;
  if (account.status === "connecting" || account.status === "reconnecting") {
    state = { kind: "loading" };
  } else if (!account.isConnected || !account.address) {
    state = {
      kind: "unauthenticated",
      connecting,
      error: connectError?.message,
      onConnect:
        connectors.length > 0
          ? () => connect({ connector: connectors[0] })
          : undefined,
    };
  } else if (!deployment || deployment.status !== "deployed") {
    state = {
      kind: "unsupported",
      chainName: deployment?.network ?? `Chain ${chainId}`,
      message: deployment
        ? `The ${deployment.release} deployment manifest is intentionally marked undeployed. No placeholder contract address will be queried.`
        : "Switch to HyperEVM mainnet or testnet. This dashboard does not query unknown networks.",
      onDisconnect: disconnect,
    };
  } else if (query.isPending) {
    state = { kind: "loading" };
  } else if (query.isError) {
    state = {
      kind: "error",
      message:
        query.error instanceof Error
          ? query.error.message
          : "The HyperEVM RPC returned an unknown error.",
      onRetry: () => void query.refetch(),
      onDisconnect: disconnect,
    };
  } else if (query.data) {
    state = {
      kind: "ready",
      snapshot: query.data,
      refreshing: query.isFetching,
      onRefresh: () => void query.refetch(),
      onDisconnect: disconnect,
    };
  } else {
    state = { kind: "loading" };
  }

  return <PortfolioDashboard state={state} />;
}
