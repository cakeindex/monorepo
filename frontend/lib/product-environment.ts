import type { HyperEvmNetwork } from "@/lib/web3/chains";

export interface ProductEnvironment {
  network: HyperEvmNetwork | null;
  siteUrl: string;
  indexable: boolean;
}

export function getProductEnvironment(
  environment: Record<string, string | undefined> = process.env,
): ProductEnvironment {
  const configuredNetwork = environment.NEXT_PUBLIC_HYPEREVM_NETWORK?.trim();
  const network: HyperEvmNetwork | null =
    configuredNetwork === "mainnet" || configuredNetwork === "testnet"
      ? configuredNetwork
      : null;
  const defaultUrl =
    network === "testnet"
      ? "https://testnet.cakeindex.com"
      : "https://cakeindex.com";

  let url: URL;
  try {
    url = new URL(environment.NEXT_PUBLIC_APP_URL?.trim() || defaultUrl);
  } catch {
    throw new Error("NEXT_PUBLIC_APP_URL must be an absolute HTTPS URL");
  }
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      "NEXT_PUBLIC_APP_URL must be a credential-free HTTPS origin",
    );
  }

  return {
    network,
    siteUrl: url.origin,
    indexable: network !== "testnet",
  };
}
