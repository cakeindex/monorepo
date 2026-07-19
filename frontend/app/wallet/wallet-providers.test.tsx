import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PublicWeb3Config } from "@/lib/web3/config";

import { WalletProviders } from "./wallet-providers";

const providerMocks = vi.hoisted(() => ({
  privyProps: undefined as Record<string, unknown> | undefined,
  queryOptions: undefined as Record<string, unknown> | undefined,
  wagmiInput: undefined as Record<string, unknown> | undefined,
  wagmiProviderConfig: undefined as unknown,
}));

vi.mock("@privy-io/react-auth", () => ({
  PrivyProvider: ({
    children,
    ...props
  }: Record<string, unknown> & { children: ReactNode }) => {
    providerMocks.privyProps = props;
    return <div data-testid="privy-provider">{children}</div>;
  },
}));

vi.mock("@privy-io/wagmi", () => ({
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

vi.mock("@tanstack/react-query", () => ({
  QueryClient: class QueryClient {
    constructor(options: Record<string, unknown>) {
      providerMocks.queryOptions = options;
    }
  },
  QueryClientProvider: ({ children }: { children: ReactNode }) => (
    <div data-testid="query-provider">{children}</div>
  ),
}));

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
  it("wires Privy, Query, and wagmi with the complete login and wallet policy", () => {
    render(
      <WalletProviders config={CONFIG}>
        <span>protected wallet child</span>
      </WalletProviders>,
    );

    expect(screen.getByTestId("privy-provider")).toContainElement(
      screen.getByTestId("query-provider"),
    );
    expect(screen.getByTestId("query-provider")).toContainElement(
      screen.getByTestId("wagmi-provider"),
    );
    expect(screen.getByTestId("wagmi-provider")).toHaveTextContent(
      "protected wallet child",
    );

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
