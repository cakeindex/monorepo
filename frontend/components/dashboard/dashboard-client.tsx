"use client";

import {
  useLogin,
  useLogout,
  useModalStatus,
  usePrivy,
} from "@privy-io/react-auth";
import { useState } from "react";
import { useAccount, useChainId } from "wagmi";

import { usePortfolioSnapshot } from "@/hooks/use-portfolio-snapshot";
import { walletErrorMessage } from "@/lib/web3/wallet-safety";

import { PortfolioDashboard, type DashboardViewState } from "./portfolio-dashboard";

export function DashboardClient() {
  const { ready: privyReady, authenticated } = usePrivy();
  const { isOpen: isPrivyModalOpen } = useModalStatus();
  const account = useAccount();
  const configuredChainId = useChainId();
  const chainId = account.chainId ?? configuredChainId;
  const [authError, setAuthError] = useState<string>();
  const { login } = useLogin({
    onComplete: () => setAuthError(undefined),
    onError: (error) => setAuthError(walletErrorMessage(error)),
  });
  const { logout } = useLogout({
    onSuccess: () => setAuthError(undefined),
  });
  const { deployment, query } = usePortfolioSnapshot({
    account: account.address,
    chainId,
  });
  const disconnect = () => void logout();

  let state: DashboardViewState;
  if (
    !privyReady ||
    account.status === "connecting" ||
    account.status === "reconnecting"
  ) {
    state = { kind: "loading" };
  } else if (!authenticated || !account.isConnected || !account.address) {
    state = {
      kind: "unauthenticated",
      connecting: isPrivyModalOpen,
      error:
        authError ??
        (authenticated
          ? "Your Privy session has no active EVM wallet. Open the login dialog to select or create one."
          : undefined),
      onConnect: login,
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
