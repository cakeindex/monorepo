import "server-only";

import {
  parseWeb3Environment,
  type Web3ConfigResult,
  type Web3EnvironmentKey,
} from "@/lib/web3/config";

function readPublicWeb3Environment(): Partial<
  Record<Web3EnvironmentKey, string | undefined>
> {
  return {
    NEXT_PUBLIC_PRIVY_APP_ID: process.env.NEXT_PUBLIC_PRIVY_APP_ID,
    NEXT_PUBLIC_PRIVY_CLIENT_ID: process.env.NEXT_PUBLIC_PRIVY_CLIENT_ID,
    NEXT_PUBLIC_HYPEREVM_NETWORK:
      process.env.NEXT_PUBLIC_HYPEREVM_NETWORK,
    NEXT_PUBLIC_HYPEREVM_RPC_URL:
      process.env.NEXT_PUBLIC_HYPEREVM_RPC_URL,
    NEXT_PUBLIC_HYPEREVM_EXPLORER_URL:
      process.env.NEXT_PUBLIC_HYPEREVM_EXPLORER_URL,
    NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES:
      process.env.NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES,
    NEXT_PUBLIC_GAS_SPONSORSHIP_MODE:
      process.env.NEXT_PUBLIC_GAS_SPONSORSHIP_MODE,
  };
}

export function getPublicWeb3Config(): Web3ConfigResult {
  return parseWeb3Environment(readPublicWeb3Environment());
}

export function assertPublicWeb3Config(): void {
  const result = getPublicWeb3Config();
  if (result.status !== "invalid") {
    return;
  }

  const details = result.issues
    .map(({ field, message }) => `${field} ${message}`)
    .join("; ");
  throw new Error(`Invalid public wallet configuration: ${details}`);
}
