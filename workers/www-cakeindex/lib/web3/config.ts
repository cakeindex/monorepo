import { getAddress, zeroAddress, type Address } from "viem";

import {
  HYPEREVM_CHAINS,
  type HyperEvmNetwork,
} from "@/lib/web3/chains";

export const WEB3_ENVIRONMENT_KEYS = [
  "NEXT_PUBLIC_PRIVY_APP_ID",
  "NEXT_PUBLIC_PRIVY_CLIENT_ID",
  "NEXT_PUBLIC_HYPEREVM_NETWORK",
  "NEXT_PUBLIC_HYPEREVM_RPC_URL",
  "NEXT_PUBLIC_HYPEREVM_EXPLORER_URL",
  "NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES",
  "NEXT_PUBLIC_GAS_SPONSORSHIP_MODE",
] as const;

export type Web3EnvironmentKey = (typeof WEB3_ENVIRONMENT_KEYS)[number];

export type PublicWeb3Config = {
  privy: {
    appId: string;
    clientId?: string;
  };
  network: HyperEvmNetwork;
  chain: {
    id: 998 | 999;
    name: string;
    rpcUrl: string;
    explorerUrl?: string;
  };
  allowedContractAddresses: Address[];
  gasSponsorship: {
    mode: "disabled";
  };
};

export type Web3ConfigIssue = {
  field: Web3EnvironmentKey;
  message: string;
};

export type Web3ConfigResult =
  | { status: "disabled" }
  | { status: "invalid"; issues: Web3ConfigIssue[] }
  | { status: "enabled"; config: PublicWeb3Config };

type PublicWeb3Environment = Partial<
  Record<Web3EnvironmentKey, string | undefined>
>;

function trimmed(value: string | undefined): string | undefined {
  const result = value?.trim();
  return result ? result : undefined;
}

function validatePublicIdentifier(
  field: "NEXT_PUBLIC_PRIVY_APP_ID" | "NEXT_PUBLIC_PRIVY_CLIENT_ID",
  value: string | undefined,
  required: boolean,
  issues: Web3ConfigIssue[],
): string | undefined {
  const identifier = trimmed(value);
  if (!identifier) {
    if (required) {
      issues.push({ field, message: "is required when wallet access is enabled" });
    }
    return undefined;
  }

  if (field === "NEXT_PUBLIC_PRIVY_APP_ID" && identifier.length !== 25) {
    issues.push({
      field,
      message: "must be exactly 25 characters as required by the Privy SDK",
    });
    return undefined;
  }

  if (identifier.length > 256 || /\s/.test(identifier)) {
    issues.push({
      field,
      message: "must be a non-whitespace public Privy identifier",
    });
    return undefined;
  }

  return identifier;
}

function validateHttpsUrl(
  field: "NEXT_PUBLIC_HYPEREVM_RPC_URL" | "NEXT_PUBLIC_HYPEREVM_EXPLORER_URL",
  value: string,
  issues: Web3ConfigIssue[],
): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") {
      issues.push({ field, message: "must use HTTPS" });
      return undefined;
    }
    if (url.username || url.password) {
      issues.push({ field, message: "must not contain URL credentials" });
      return undefined;
    }
    if (url.hash) {
      issues.push({ field, message: "must not contain a URL fragment" });
      return undefined;
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    issues.push({ field, message: "must be a valid absolute URL" });
    return undefined;
  }
}

function parseContractAddresses(
  value: string | undefined,
  issues: Web3ConfigIssue[],
): Address[] {
  const entries = trimmed(value)
    ?.split(",")
    .map((address) => address.trim())
    .filter(Boolean);

  if (!entries?.length) {
    return [];
  }

  const addresses = new Map<string, Address>();
  for (const [index, entry] of entries.entries()) {
    try {
      const address = getAddress(entry);
      if (address === zeroAddress) {
        issues.push({
          field: "NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES",
          message: `contains the zero address at item ${index + 1}`,
        });
        continue;
      }
      addresses.set(address.toLowerCase(), address);
    } catch {
      issues.push({
        field: "NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES",
        message: `contains an invalid EVM address at item ${index + 1}`,
      });
    }
  }
  return [...addresses.values()];
}

export function parseWeb3Environment(
  environment: PublicWeb3Environment,
): Web3ConfigResult {
  const hasConfiguration = WEB3_ENVIRONMENT_KEYS.some((key) =>
    Boolean(trimmed(environment[key])),
  );
  if (!hasConfiguration) {
    return { status: "disabled" };
  }

  const issues: Web3ConfigIssue[] = [];
  const appId = validatePublicIdentifier(
    "NEXT_PUBLIC_PRIVY_APP_ID",
    environment.NEXT_PUBLIC_PRIVY_APP_ID,
    true,
    issues,
  );
  const clientId = validatePublicIdentifier(
    "NEXT_PUBLIC_PRIVY_CLIENT_ID",
    environment.NEXT_PUBLIC_PRIVY_CLIENT_ID,
    false,
    issues,
  );

  const networkValue = trimmed(environment.NEXT_PUBLIC_HYPEREVM_NETWORK);
  const network: HyperEvmNetwork | undefined =
    networkValue === "mainnet" || networkValue === "testnet"
      ? networkValue
      : undefined;
  if (!network) {
    issues.push({
      field: "NEXT_PUBLIC_HYPEREVM_NETWORK",
      message: 'must explicitly be "mainnet" or "testnet"',
    });
  }

  const baseChain = network ? HYPEREVM_CHAINS[network] : undefined;
  const configuredRpc = trimmed(environment.NEXT_PUBLIC_HYPEREVM_RPC_URL);
  const rpcUrl = baseChain
    ? validateHttpsUrl(
        "NEXT_PUBLIC_HYPEREVM_RPC_URL",
        configuredRpc ?? baseChain.rpcUrls.default.http[0],
        issues,
      )
    : undefined;

  const configuredExplorer = trimmed(
    environment.NEXT_PUBLIC_HYPEREVM_EXPLORER_URL,
  );
  const defaultExplorer = baseChain?.blockExplorers?.default.url;
  const explorerUrl =
    configuredExplorer || defaultExplorer
      ? validateHttpsUrl(
          "NEXT_PUBLIC_HYPEREVM_EXPLORER_URL",
          configuredExplorer ?? defaultExplorer!,
          issues,
        )
      : undefined;

  const allowedContractAddresses = parseContractAddresses(
    environment.NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES,
    issues,
  );

  const gasSponsorshipMode =
    trimmed(environment.NEXT_PUBLIC_GAS_SPONSORSHIP_MODE) ?? "disabled";
  if (gasSponsorshipMode !== "disabled") {
    issues.push({
      field: "NEXT_PUBLIC_GAS_SPONSORSHIP_MODE",
      message:
        'must be "disabled"; Privy native sponsorship does not support HyperEVM',
    });
  }

  if (issues.length || !appId || !network || !baseChain || !rpcUrl) {
    return { status: "invalid", issues };
  }

  return {
    status: "enabled",
    config: {
      privy: {
        appId,
        ...(clientId ? { clientId } : {}),
      },
      network,
      chain: {
        id: baseChain.id,
        name: baseChain.name,
        rpcUrl,
        ...(explorerUrl ? { explorerUrl } : {}),
      },
      allowedContractAddresses,
      gasSponsorship: { mode: "disabled" },
    },
  };
}
