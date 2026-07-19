"use client";

import { useLogin } from "@privy-io/react-auth";
import { useAccount, useChainId } from "wagmi";

import { usePortfolioSnapshot } from "@/hooks/use-portfolio-snapshot";

import { YieldView, type YieldViewState } from "./yield-view";

/**
 * Index analytics for /yield. When the global web3 providers were skipped
 * (config missing or invalid) this renders the static pre-launch view and
 * never touches the Privy or wagmi hooks.
 */
export function YieldClient({ web3Enabled }: { web3Enabled: boolean }) {
  if (!web3Enabled) {
    return <YieldView state={{ kind: "prelaunch" }} />;
  }

  return <YieldAnalytics />;
}

function YieldAnalytics() {
  const account = useAccount();
  const configuredChainId = useChainId();
  const chainId = account.chainId ?? configuredChainId;
  const { login } = useLogin();
  const { deployment, query } = usePortfolioSnapshot({
    account: account.address,
    chainId,
  });

  let state: YieldViewState;
  if (!deployment || deployment.status !== "deployed") {
    state = {
      kind: "prelaunch",
      detail: deployment
        ? `The ${deployment.release} deployment manifest is intentionally marked undeployed. No placeholder contract address will be queried.`
        : "This network has no CAKE deployment manifest, so no contract address will be queried.",
    };
  } else if (!account.address) {
    state = { kind: "connect", onConnect: login };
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
    };
  } else if (query.data) {
    state = {
      kind: "ready",
      snapshot: query.data,
      refreshing: query.isFetching,
      onRefresh: () => void query.refetch(),
    };
  } else {
    state = { kind: "loading" };
  }

  return <YieldView state={state} />;
}
