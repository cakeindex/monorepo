import type { EIP1193Provider } from "@privy-io/react-auth";
import { describe, expect, it, vi } from "vitest";

import type { PublicWeb3Config } from "@/lib/web3/config";
import {
  sendGuardedTransaction,
  switchToConfiguredChain,
  verifyHyperEvmProvider,
  walletErrorMessage,
} from "@/lib/web3/wallet-safety";
import { CORE_WRITER_RUNTIME } from "@/test/web3-fixtures";

const allowedTarget = "0x00000000000000000000000000000000000000AA";
const activeAccount = "0x00000000000000000000000000000000000000bb";

function mainnetConfig(): PublicWeb3Config {
  return {
    privy: { appId: "privy-app-id-123456789012" },
    network: "mainnet",
    chain: {
      id: 999,
      name: "HyperEVM",
      rpcUrl: "https://rpc.hyperliquid.xyz/evm",
      explorerUrl: "https://hyperevmscan.io",
    },
    allowedContractAddresses: [allowedTarget],
    gasSponsorship: { mode: "disabled" },
  };
}

function asProvider(request: ReturnType<typeof vi.fn>): EIP1193Provider {
  return {
    request,
    on: vi.fn(),
    removeListener: vi.fn(),
  } as unknown as EIP1193Provider;
}

describe("HyperEVM provider safety", () => {
  it("verifies the expected chain and CoreWriter runtime fingerprint", async () => {
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        throw new Error("unexpected method");
      }),
    );

    await expect(verifyHyperEvmProvider(provider, mainnetConfig())).resolves.toEqual({
      status: "verified",
    });
    expect(provider.request).toHaveBeenNthCalledWith(2, {
      method: "eth_getCode",
      params: ["0x3333333333333333333333333333333333333333", "latest"],
    });
  });

  it("rejects a chain-id collision without the HyperEVM system contract", async () => {
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) =>
        method === "eth_chainId" ? "0x3e7" : "0x",
      ),
    );

    await expect(verifyHyperEvmProvider(provider, mainnetConfig())).resolves.toEqual({
      status: "identity-mismatch",
    });
  });

  it("adds an unknown network with exact configured metadata, switches, then re-verifies", async () => {
    const requests: Array<{ method: string; params?: readonly unknown[] }> = [];
    let switchAttempts = 0;
    const provider = asProvider(
      vi.fn(async (request: { method: string; params?: readonly unknown[] }) => {
        requests.push(request);
        if (request.method === "eth_chainId") return "0x1";
        if (request.method === "wallet_switchEthereumChain") {
          switchAttempts += 1;
          if (switchAttempts === 1) throw { code: 4902 };
          return null;
        }
        if (request.method === "wallet_addEthereumChain") return null;
        throw new Error("unexpected method");
      }),
    );
    const freshProvider = asProvider(
      vi.fn(async ({ method }: { method: string }) =>
        method === "eth_chainId" ? "0x3e7" : CORE_WRITER_RUNTIME,
      ),
    );

    await switchToConfiguredChain(
      provider,
      mainnetConfig(),
      async () => freshProvider,
    );

    expect(requests.map((request) => request.method)).toEqual([
      "eth_chainId",
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "wallet_switchEthereumChain",
    ]);
    expect(requests[2]?.params?.[0]).toEqual({
      chainId: "0x3e7",
      chainName: "HyperEVM",
      nativeCurrency: { name: "HYPE", symbol: "HYPE", decimals: 18 },
      rpcUrls: ["https://rpc.hyperliquid.xyz/evm"],
      blockExplorerUrls: ["https://hyperevmscan.io"],
    });
  });

  it("never tries to overwrite a colliding chain ID with the wrong runtime", async () => {
    const request = vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_chainId") return "0x3e7";
      if (method === "eth_getCode") return "0x";
      throw new Error(`unexpected method ${method}`);
    });
    const provider = asProvider(request);

    await expect(
      switchToConfiguredChain(provider, mainnetConfig()),
    ).rejects.toMatchObject({ reason: "unverified-network" });
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "wallet_switchEthereumChain" }),
    );
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "wallet_addEthereumChain" }),
    );
  });

  it("fails closed when a switched provider has the right ID but wrong identity", async () => {
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return "0x1";
        if (method === "wallet_switchEthereumChain") return null;
        throw new Error(`unexpected method ${method}`);
      }),
    );
    const freshProvider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return "0x";
        throw new Error(`unexpected method ${method}`);
      }),
    );

    await expect(
      switchToConfiguredChain(
        provider,
        mainnetConfig(),
        async () => freshProvider,
      ),
    ).rejects.toMatchObject({ reason: "unverified-network" });
  });

  it("never calls the provider when a transaction target is not allowlisted", async () => {
    const request = vi.fn();
    const provider = asProvider(request);

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: "0x00000000000000000000000000000000000000cc",
      }),
    ).rejects.toMatchObject({
      reason: "target-not-allowed",
    });
    expect(request).not.toHaveBeenCalled();
  });

  it("rechecks the chain after account lookup and blocks a chain-change race", async () => {
    const methods: string[] = [];
    let chainReads = 0;
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        methods.push(method);
        if (method === "eth_accounts") return [activeAccount];
        if (method === "eth_chainId") {
          chainReads += 1;
          return chainReads < 3 ? "0x3e7" : "0x1";
        }
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        throw new Error("unexpected method");
      }),
    );

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toMatchObject({ reason: "unexpected-chain" });
    expect(methods).toEqual([
      "eth_accounts",
      "eth_chainId",
      "eth_getCode",
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
    ]);
    expect(methods).not.toContain("eth_sendTransaction");
    expect(provider.removeListener).toHaveBeenCalledTimes(2);
  });

  it("checks account and network immediately before an allowlisted send", async () => {
    const methods: string[] = [];
    const transactionHash = `0x${"ab".repeat(32)}`;
    const request = vi.fn(async ({ method }: { method: string }) => {
        methods.push(method);
        if (method === "eth_accounts") return [activeAccount];
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        if (method === "eth_sendTransaction") return transactionHash;
        throw new Error("unexpected method");
      });
    const provider = asProvider(request);

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).resolves.toBe(transactionHash);
    expect(methods).toEqual([
      "eth_accounts",
      "eth_chainId",
      "eth_getCode",
      "eth_chainId",
      "eth_accounts",
      "eth_chainId",
      "eth_getCode",
      "eth_chainId",
      "eth_sendTransaction",
    ]);
    expect(request).toHaveBeenLastCalledWith({
      method: "eth_sendTransaction",
      params: [
        {
          from: "0x00000000000000000000000000000000000000bb",
          to: "0x00000000000000000000000000000000000000AA",
        },
      ],
    });
    expect(provider.on).toHaveBeenCalledTimes(2);
    expect(provider.removeListener).toHaveBeenCalledTimes(2);
  });

  it("invalidates a send when the provider emits an account change", async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    let accountReads = 0;
    const request = vi.fn(async ({ method }: { method: string }) => {
      if (method === "eth_accounts") {
        accountReads += 1;
        if (accountReads === 2) listeners.get("accountsChanged")?.([activeAccount]);
        return [activeAccount];
      }
      if (method === "eth_chainId") return "0x3e7";
      if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
      throw new Error(`unexpected method ${method}`);
    });
    const provider = {
      request,
      on: vi.fn((event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener);
      }),
      removeListener: vi.fn(
        (event: string, listener: (...args: unknown[]) => void) => {
          if (listeners.get(event) === listener) listeners.delete(event);
        },
      ),
    } as unknown as EIP1193Provider;

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toMatchObject({ reason: "account-changed" });
    expect(request).not.toHaveBeenCalledWith(
      expect.objectContaining({ method: "eth_sendTransaction" }),
    );
    expect(provider.removeListener).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it("fails locally for a wrong prepared chain or active account", async () => {
    const provider = asProvider(vi.fn());

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 998,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toMatchObject({ reason: "unexpected-chain" });
    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: "0x00000000000000000000000000000000000000cc",
        to: allowedTarget,
      }),
    ).rejects.toMatchObject({ reason: "account-changed" });
    expect(provider.request).not.toHaveBeenCalled();
  });

  it("marks an invalid post-submission hash as an unknown outcome", async () => {
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [activeAccount];
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        if (method === "eth_sendTransaction") return "invalid";
        throw new Error(`unexpected method ${method}`);
      }),
    );

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toMatchObject({ reason: "submission-outcome-unknown" });
  });

  it("marks a disconnect after submission begins as an unknown outcome", async () => {
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [activeAccount];
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        if (method === "eth_sendTransaction") throw { code: 4900 };
        throw new Error(`unexpected method ${method}`);
      }),
    );

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toMatchObject({
      reason: "submission-outcome-unknown",
      message: expect.stringMatching(/do not retry.*explorer/i),
    });
  });

  it("preserves an explicit user rejection as a definite non-submission", async () => {
    const rejection = { code: 4001 };
    const provider = asProvider(
      vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [activeAccount];
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        if (method === "eth_sendTransaction") throw rejection;
        throw new Error(`unexpected method ${method}`);
      }),
    );

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toBe(rejection);
  });

  it("never lets listener cleanup hide a successful transaction result", async () => {
    const transactionHash = `0x${"cd".repeat(32)}`;
    const provider = {
      request: vi.fn(async ({ method }: { method: string }) => {
        if (method === "eth_accounts") return [activeAccount];
        if (method === "eth_chainId") return "0x3e7";
        if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
        if (method === "eth_sendTransaction") return transactionHash;
        throw new Error(`unexpected method ${method}`);
      }),
      on: vi.fn(),
      removeListener: vi.fn(() => {
        throw new Error("broken injected-wallet cleanup");
      }),
    } as unknown as EIP1193Provider;

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).resolves.toBe(transactionHash);
    expect(provider.removeListener).toHaveBeenCalledTimes(2);
  });

  it("cleans up the first listener if the second subscription fails", async () => {
    const provider = {
      request: vi.fn(),
      on: vi
        .fn()
        .mockImplementationOnce(() => undefined)
        .mockImplementationOnce(() => {
          throw new Error("broken chain event adapter");
        }),
      removeListener: vi.fn(),
    } as unknown as EIP1193Provider;

    await expect(
      sendGuardedTransaction(provider, mainnetConfig(), activeAccount, {
        chainId: 999,
        from: activeAccount,
        to: allowedTarget,
      }),
    ).rejects.toThrow("broken chain event adapter");
    expect(provider.request).not.toHaveBeenCalled();
    expect(provider.removeListener).toHaveBeenCalledTimes(1);
  });

  it("maps Privy error objects without hiding provider rejection copy", () => {
    expect(
      walletErrorMessage({ privyErrorCode: "embedded_wallet_create_error" }),
    ).toMatch(/embedded wallet could not be created/i);
    expect(walletErrorMessage({ privyErrorCode: "unable_to_sign" })).toMatch(
      /signature was not created/i,
    );
  });
});
