import { describe, expect, it } from "vitest";

import { parseWeb3Environment } from "@/lib/web3/config";

describe("parseWeb3Environment", () => {
  it("keeps wallet access disabled when no public auth config exists", () => {
    expect(parseWeb3Environment({})).toEqual({ status: "disabled" });
  });

  it("selects testnet explicitly and uses the official RPC", () => {
    const result = parseWeb3Environment({
      NEXT_PUBLIC_PRIVY_APP_ID: "privy-app-id-123456789012",
      NEXT_PUBLIC_HYPEREVM_NETWORK: "testnet",
      NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES:
        "0x00000000000000000000000000000000000000aa",
    });

    expect(result).toMatchObject({
      status: "enabled",
      config: {
        network: "testnet",
        chain: {
          id: 998,
          rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
        },
        gasSponsorship: { mode: "disabled" },
      },
    });
    if (result.status === "enabled") {
      expect(result.config.chain.explorerUrl).toBeUndefined();
      expect(result.config.allowedContractAddresses).toEqual([
        "0x00000000000000000000000000000000000000AA",
      ]);
    }
  });

  it("defines HyperEVM mainnet with its official RPC and explorer", () => {
    const result = parseWeb3Environment({
      NEXT_PUBLIC_PRIVY_APP_ID: "privy-app-id-123456789012",
      NEXT_PUBLIC_PRIVY_CLIENT_ID: "privy-public-client-id",
      NEXT_PUBLIC_HYPEREVM_NETWORK: "mainnet",
    });

    expect(result).toMatchObject({
      status: "enabled",
      config: {
        privy: { clientId: "privy-public-client-id" },
        network: "mainnet",
        chain: {
          id: 999,
          rpcUrl: "https://rpc.hyperliquid.xyz/evm",
          explorerUrl: "https://hyperevmscan.io",
        },
      },
    });
  });

  it("rejects partial, insecure, or sponsorship configuration", () => {
    const result = parseWeb3Environment({
      NEXT_PUBLIC_HYPEREVM_NETWORK: "production",
      NEXT_PUBLIC_HYPEREVM_RPC_URL: "http://rpc.example.com",
      NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES: "not-an-address",
      NEXT_PUBLIC_GAS_SPONSORSHIP_MODE: "enabled",
    });

    expect(result.status).toBe("invalid");
    if (result.status === "invalid") {
      expect(result.issues.map((issue) => issue.field)).toEqual(
        expect.arrayContaining([
          "NEXT_PUBLIC_PRIVY_APP_ID",
          "NEXT_PUBLIC_HYPEREVM_NETWORK",
          "NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES",
          "NEXT_PUBLIC_GAS_SPONSORSHIP_MODE",
        ]),
      );
    }
  });

  it("rejects credentials embedded in a browser-visible RPC URL", () => {
    const result = parseWeb3Environment({
      NEXT_PUBLIC_PRIVY_APP_ID: "privy-app-id-123456789012",
      NEXT_PUBLIC_HYPEREVM_NETWORK: "mainnet",
      NEXT_PUBLIC_HYPEREVM_RPC_URL: "https://user:password@rpc.example.com",
    });

    expect(result).toMatchObject({
      status: "invalid",
      issues: [
        expect.objectContaining({
          field: "NEXT_PUBLIC_HYPEREVM_RPC_URL",
          message: "must not contain URL credentials",
        }),
      ],
    });
  });

  it("rejects the zero address as a transaction target", () => {
    const result = parseWeb3Environment({
      NEXT_PUBLIC_PRIVY_APP_ID: "privy-app-id-123456789012",
      NEXT_PUBLIC_HYPEREVM_NETWORK: "mainnet",
      NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES:
        "0x0000000000000000000000000000000000000000",
    });

    expect(result).toMatchObject({
      status: "invalid",
      issues: [
        expect.objectContaining({
          field: "NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES",
          message: "contains the zero address at item 1",
        }),
      ],
    });
  });

  it("rejects an App ID that Privy would throw on during initialization", () => {
    const result = parseWeb3Environment({
      NEXT_PUBLIC_PRIVY_APP_ID: "too-short",
      NEXT_PUBLIC_HYPEREVM_NETWORK: "mainnet",
    });

    expect(result).toMatchObject({
      status: "invalid",
      issues: [
        expect.objectContaining({
          field: "NEXT_PUBLIC_PRIVY_APP_ID",
          message: "must be exactly 25 characters as required by the Privy SDK",
        }),
      ],
    });
  });
});
