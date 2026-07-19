import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { PublicWeb3Config } from "@/lib/web3/config";

const providerMocks = {
  privyProps: undefined as Record<string, unknown> | undefined,
  queryOptions: undefined as Record<string, unknown> | undefined,
  wagmiInput: undefined as Record<string, unknown> | undefined,
  wagmiProviderConfig: undefined as unknown,
};

mock.module("@privy-io/react-auth", () => ({
  PrivyProvider: ({
    children,
    ...props
  }: Record<string, unknown> & { children: ReactNode }) => {
    providerMocks.privyProps = props;
    return <div data-testid="privy-provider">{children}</div>;
  },
}));

mock.module("@privy-io/wagmi", () => ({
  createConfig: (input: Record<string, unknown>) => {
    providerMocks.wagmiInput = input;
    return { marker: "configured-wagmi-adapter" };
  },
  WagmiProvider: ({
    children,
    config,
  }: {
    children: ReactNode;
    config: unknown;
  }) => {
    providerMocks.wagmiProviderConfig = config;
    return <div data-testid="wagmi-provider">{children}</div>;
  },
}));

mock.module("@tanstack/react-query", () => ({
  QueryClient: class QueryClient {
    constructor(options: Record<string, unknown>) {
      providerMocks.queryOptions = options;
    }
  },
  QueryClientProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="query-provider">{children}</div>
  ),
}));

const { WalletProviders } = await import("@/components/wallet-providers");

const CONFIG: PublicWeb3Config = {
  privy: {
    appId: "privy-app-id-123456789012",
    clientId: "public-app-client-id",
  },
  network: "mainnet",
  chain: {
    id: 999,
    name: "HyperEVM",
    rpcUrl: "https://rpc.hyperliquid.xyz/evm",
    explorerUrl: "https://hyperevmscan.io",
  },
  allowedContractAddresses: [],
  gasSponsorship: { mode: "disabled" },
};

beforeEach(() => {
  providerMocks.privyProps = undefined;
  providerMocks.queryOptions = undefined;
  providerMocks.wagmiInput = undefined;
  providerMocks.wagmiProviderConfig = undefined;
});

describe("WalletProviders integration contract", () => {
  test("wires Privy, Query, and wagmi with the complete login and wallet policy", () => {
    const html = renderToStaticMarkup(
      <WalletProviders config={CONFIG}>
        <span>protected wallet child</span>
      </WalletProviders>,
    );

    expect(html).toContain('data-testid="privy-provider"');
    expect(html).toContain('data-testid="query-provider"');
    expect(html).toContain('data-testid="wagmi-provider"');
    expect(html.indexOf("privy-provider")).toBeLessThan(
      html.indexOf("query-provider"),
    );
    expect(html.indexOf("query-provider")).toBeLessThan(
      html.indexOf("wagmi-provider"),
    );
    expect(html).toContain("protected wallet child");

    expect(providerMocks.privyProps).toMatchObject({
      appId: CONFIG.privy.appId,
      clientId: CONFIG.privy.clientId,
      config: {
        loginMethods: ["email", "google", "apple", "wallet"],
        appearance: {
          walletChainType: "ethereum-only",
          walletList: [
            "detected_ethereum_wallets",
            "metamask",
            "coinbase_wallet",
            "rainbow",
            "wallet_connect",
          ],
        },
        embeddedWallets: {
          ethereum: { createOnLogin: "users-without-wallets" },
        },
        defaultChain: expect.objectContaining({ id: 999 }),
        supportedChains: [expect.objectContaining({ id: 999 })],
      },
    });
    expect(providerMocks.wagmiInput).toMatchObject({
      chains: [
        expect.objectContaining({
          id: 999,
          rpcUrls: {
            default: { http: ["https://rpc.hyperliquid.xyz/evm"] },
          },
        }),
      ],
      transports: { 999: expect.any(Function) },
    });
    expect(providerMocks.wagmiProviderConfig).toEqual({
      marker: "configured-wagmi-adapter",
    });
    expect(providerMocks.queryOptions).toMatchObject({
      defaultOptions: {
        queries: { retry: 1 },
        mutations: { retry: false },
      },
    });
  });
});
