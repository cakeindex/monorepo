import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PublicWeb3Config } from "@/lib/web3/config";
import { CORE_WRITER_RUNTIME } from "@/test/web3-fixtures";

import { WalletConsole } from "./wallet-console";

type FakeWallet = {
  type: "ethereum";
  address: `0x${string}`;
  walletClientType: string;
  disconnect: ReturnType<typeof vi.fn>;
  isConnected: ReturnType<typeof vi.fn>;
  getEthereumProvider: ReturnType<typeof vi.fn>;
};

type LoginCallbacks = {
  onComplete?: () => void;
  onError?: (error: unknown) => void;
};

type ConnectCallbacks = {
  onSuccess?: (input: { wallet: FakeWallet }) => void;
  onError?: (error: unknown) => void;
};

type LifecycleCallbacks = {
  onSuccess?: () => void;
  onError?: (error: unknown) => void;
};

type CreateCallbacks = {
  onSuccess?: (input: { wallet: FakeWallet }) => void;
  onError?: (error: unknown) => void;
};

const mocks = vi.hoisted(() => ({
  state: {
    auth: {
      ready: true,
      authenticated: false,
      user: null as { id: string } | null,
      error: null as Error | null,
    },
    wallets: [] as FakeWallet[],
    walletsReady: true,
    modalOpen: false,
    account: {
      address: undefined as `0x${string}` | undefined,
      chainId: undefined as number | undefined,
      status: "disconnected",
    },
    reconnectConnectors: [] as object[],
  },
  callbacks: {
    login: undefined as unknown,
    logout: undefined as unknown,
    connect: undefined as unknown,
    create: undefined as unknown,
    sign: undefined as unknown,
  },
  login: vi.fn(),
  logout: vi.fn(async () => undefined),
  connectWallet: vi.fn(),
  createWallet: vi.fn(async () => ({ address: "0xembedded" })),
  signMessage: vi.fn(async () => ({ signature: "0xsignature" })),
  setActiveWallet: vi.fn(async () => undefined),
  reconnectAsync: vi.fn(async () => undefined),
}));

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => mocks.state.auth,
  useWallets: () => ({
    wallets: mocks.state.wallets,
    ready: mocks.state.walletsReady,
  }),
  useModalStatus: () => ({ isOpen: mocks.state.modalOpen }),
  useLogin: (callbacks: unknown) => {
    mocks.callbacks.login = callbacks;
    return { login: mocks.login };
  },
  useLogout: (callbacks: unknown) => {
    mocks.callbacks.logout = callbacks;
    return { logout: mocks.logout };
  },
  useConnectWallet: (callbacks: unknown) => {
    mocks.callbacks.connect = callbacks;
    return { connectWallet: mocks.connectWallet };
  },
  useCreateWallet: (callbacks: unknown) => {
    mocks.callbacks.create = callbacks;
    return { createWallet: mocks.createWallet };
  },
  useSignMessage: (callbacks: unknown) => {
    mocks.callbacks.sign = callbacks;
    return { signMessage: mocks.signMessage };
  },
}));

vi.mock("@privy-io/wagmi", () => ({
  useSetActiveWallet: () => ({ setActiveWallet: mocks.setActiveWallet }),
}));

vi.mock("wagmi", () => ({
  useAccount: () => mocks.state.account,
  useReconnect: () => ({
    connectors: mocks.state.reconnectConnectors,
    reconnectAsync: mocks.reconnectAsync,
  }),
}));

const CONFIG: PublicWeb3Config = {
  privy: { appId: "privy-app-id-123456789012" },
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

function createWallet(options?: {
  address?: `0x${string}`;
  providerChainId?: number;
  providerUnavailable?: boolean;
  disconnectSupported?: boolean;
}): FakeWallet {
  const address =
    options?.address ?? "0x00000000000000000000000000000000000000bb";
  let connected = true;
  const request = vi.fn(
    async ({ method, params }: { method: string; params?: readonly unknown[] }) => {
      if (method === "eth_chainId") {
        return `0x${(
          options?.providerChainId ??
          mocks.state.account.chainId ??
          999
        ).toString(16)}`;
      }
      if (method === "eth_getCode") return CORE_WRITER_RUNTIME;
      if (method === "wallet_switchEthereumChain") {
        const parameter = params?.[0] as { chainId?: string } | undefined;
        mocks.state.account.chainId = parameter?.chainId
          ? Number.parseInt(parameter.chainId.slice(2), 16)
          : 999;
        return null;
      }
      throw new Error(`unexpected provider method ${method}`);
    },
  );

  const wallet: FakeWallet = {
    type: "ethereum",
    address,
    walletClientType: "metamask",
    disconnect: vi.fn(() => {
      if (options?.disconnectSupported !== false) {
        connected = false;
        mocks.state.wallets = [];
        mocks.state.account.address = undefined;
        mocks.state.account.chainId = undefined;
        mocks.state.account.status = "disconnected";
      }
    }),
    isConnected: vi.fn(async () => connected),
    getEthereumProvider: options?.providerUnavailable
      ? vi.fn(async () => {
          throw new Error("provider unavailable");
        })
      : vi.fn(async () => ({ request })),
  };
  return wallet;
}

function authenticateWith(wallet?: FakeWallet, chainId = 999) {
  mocks.state.auth.authenticated = true;
  mocks.state.auth.user = { id: "did:privy:test-user" };
  mocks.state.wallets = wallet ? [wallet] : [];
  mocks.state.account.address = wallet?.address;
  mocks.state.account.chainId = wallet ? chainId : undefined;
  mocks.state.account.status = wallet ? "connected" : "disconnected";
}

beforeEach(() => {
  mocks.state.auth.ready = true;
  mocks.state.auth.authenticated = false;
  mocks.state.auth.user = null;
  mocks.state.auth.error = null;
  mocks.state.wallets = [];
  mocks.state.walletsReady = true;
  mocks.state.modalOpen = false;
  mocks.state.account.address = undefined;
  mocks.state.account.chainId = undefined;
  mocks.state.account.status = "disconnected";
  mocks.state.reconnectConnectors = [];
  mocks.callbacks.login = undefined;
  mocks.callbacks.logout = undefined;
  mocks.callbacks.connect = undefined;
  mocks.callbacks.create = undefined;
  mocks.callbacks.sign = undefined;
  vi.clearAllMocks();
  mocks.logout.mockResolvedValue(undefined);
  mocks.createWallet.mockResolvedValue({ address: "0xembedded" });
  mocks.signMessage.mockResolvedValue({ signature: "0xsignature" });
  mocks.setActiveWallet.mockResolvedValue(undefined);
  mocks.reconnectAsync.mockResolvedValue(undefined);
});

describe("WalletConsole integration states", () => {
  it("opens login and renders the authenticated state after completion", async () => {
    const user = userEvent.setup();
    const view = render(<WalletConsole config={CONFIG} />);

    await user.click(screen.getByRole("button", { name: /log in or connect/i }));
    expect(mocks.login).toHaveBeenCalledOnce();

    authenticateWith();
    act(() => {
      (mocks.callbacks.login as LoginCallbacks).onComplete?.();
    });
    view.rerender(<WalletConsole config={CONFIG} />);

    expect(screen.getByText(/login complete/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /connect external wallet/i })).toBeEnabled();
  });

  it("connects an external wallet and verifies the resulting account", async () => {
    const user = userEvent.setup();
    authenticateWith();
    const view = render(<WalletConsole config={CONFIG} />);

    await user.click(
      screen.getByRole("button", { name: /connect external wallet/i }),
    );
    expect(mocks.connectWallet).toHaveBeenCalledOnce();

    const wallet = createWallet();
    authenticateWith(wallet);
    act(() => {
      (mocks.callbacks.connect as ConnectCallbacks).onSuccess?.({ wallet });
    });
    view.rerender(<WalletConsole config={CONFIG} />);

    await waitFor(() =>
      expect(screen.getByText(/hyperevm \(999\) is verified/i)).toBeInTheDocument(),
    );
    expect(screen.getByText(/external wallet .* connected/i)).toBeInTheDocument();
  });

  it("unlocks wallet controls when the external-wallet modal is closed", async () => {
    const user = userEvent.setup();
    authenticateWith();
    const view = render(<WalletConsole config={CONFIG} />);

    await user.click(
      screen.getByRole("button", { name: /connect external wallet/i }),
    );
    expect(screen.getByRole("button", { name: /create embedded wallet/i })).toBeDisabled();

    mocks.state.modalOpen = true;
    view.rerender(<WalletConsole config={CONFIG} />);
    mocks.state.modalOpen = false;
    view.rerender(<WalletConsole config={CONFIG} />);

    expect(
      await screen.findByText(/wallet connection was closed before it finished/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create embedded wallet/i })).toBeEnabled();
  });

  it("blocks signing on the wrong chain and safely switches before enabling it", async () => {
    const user = userEvent.setup();
    const wallet = createWallet();
    authenticateWith(wallet, 1);
    render(<WalletConsole config={CONFIG} />);

    expect(await screen.findByText(/wrong network \(1\)/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /test signature/i })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: /switch to hyperevm/i }));

    await waitFor(() =>
      expect(screen.getByText(/hyperevm \(999\) is verified/i)).toBeInTheDocument(),
    );
    expect(screen.getByRole("button", { name: /test signature/i })).toBeEnabled();
    expect(mocks.signMessage).not.toHaveBeenCalled();
  });

  it("reports disconnect and offers reconnect without ending the Privy session", async () => {
    const user = userEvent.setup();
    const wallet = createWallet();
    authenticateWith(wallet);
    render(<WalletConsole config={CONFIG} />);

    await waitFor(() =>
      expect(screen.getByText(/hyperevm \(999\) is verified/i)).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: /disconnect wallet/i }));

    expect(wallet.disconnect).toHaveBeenCalledOnce();
    expect(await screen.findByText(/wallet disconnected/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /reconnect wallet/i })).toBeEnabled();
  });

  it("does not claim a fire-and-forget provider disconnect was ignored", async () => {
    const user = userEvent.setup();
    const wallet = createWallet({ disconnectSupported: false });
    authenticateWith(wallet);
    render(<WalletConsole config={CONFIG} />);

    await waitFor(() =>
      expect(screen.getByText(/hyperevm \(999\) is verified/i)).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: /disconnect wallet/i }));

    expect(screen.getByText(/disconnect requested/i)).toBeInTheDocument();
    expect(screen.queryByText(/does not support app-initiated/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /test signature/i })).toBeDisabled();
  });

  it("shows a provider-unavailable state with safe alternatives", async () => {
    const wallet = createWallet({ providerUnavailable: true });
    authenticateWith(wallet);
    render(<WalletConsole config={CONFIG} />);

    expect(
      await screen.findByText(/active wallet provider is unavailable/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /test signature/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /connect external wallet/i })).toBeEnabled();
  });

  it("never falls back to a different Privy wallet while accounts reconcile", async () => {
    const wallet = createWallet({
      address: "0x00000000000000000000000000000000000000cc",
    });
    authenticateWith(wallet);
    mocks.state.account.address =
      "0x00000000000000000000000000000000000000bb";
    render(<WalletConsole config={CONFIG} />);

    expect(
      await screen.findByText(/active account and privy wallet are out of sync/i),
    ).toBeInTheDocument();
    expect(wallet.getEthereumProvider).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /test signature/i })).toBeDisabled();
  });

  it("reports the provider's wrong chain even when wagmi is briefly stale", async () => {
    const wallet = createWallet({ providerChainId: 1 });
    authenticateWith(wallet, 999);
    render(<WalletConsole config={CONFIG} />);

    expect(await screen.findByText(/wrong network \(1\)/i)).toBeInTheDocument();
    expect(screen.queryByText(/wrong network \(999\)/i)).not.toBeInTheDocument();
  });

  it("treats a rejected signature as cancellation and sends nothing", async () => {
    const user = userEvent.setup();
    const wallet = createWallet();
    authenticateWith(wallet);
    mocks.signMessage.mockRejectedValue({ code: 4001 });
    render(<WalletConsole config={CONFIG} />);

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /test signature/i })).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: /test signature/i }));

    expect(
      await screen.findByText(/request rejected in your wallet.*nothing was signed or sent/i),
    ).toBeInTheDocument();
    expect(mocks.signMessage).toHaveBeenCalledOnce();
  });

  it("serializes wallet mutations while a signature request is pending", async () => {
    const user = userEvent.setup();
    const wallet = createWallet();
    authenticateWith(wallet);
    let finishSignature: (() => void) | undefined;
    mocks.signMessage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSignature = () => resolve({ signature: "0xsignature" });
        }),
    );
    render(<WalletConsole config={CONFIG} />);

    const signatureButton = await screen.findByRole("button", {
      name: /test signature/i,
    });
    await waitFor(() => expect(signatureButton).toBeEnabled());
    await user.click(signatureButton);
    await waitFor(() => expect(mocks.signMessage).toHaveBeenCalledOnce());

    expect(screen.getByRole("button", { name: /log out/i })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: /connect external wallet/i }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: /disconnect wallet/i })).toBeDisabled();

    await act(async () => finishSignature?.());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /log out/i })).toBeEnabled(),
    );
  });

  it("retries a prior connector when the wallet is disconnected", async () => {
    const user = userEvent.setup();
    authenticateWith();
    mocks.state.reconnectConnectors = [{}];
    render(<WalletConsole config={CONFIG} />);

    await user.click(screen.getByRole("button", { name: /reconnect wallet/i }));

    expect(mocks.reconnectAsync).toHaveBeenCalledOnce();
    expect(screen.getByText(/wallet reconnected/i)).toBeInTheDocument();
  });

  it("reports account review after disconnecting and reconnecting as another account", async () => {
    const firstWallet = createWallet({
      address: "0x00000000000000000000000000000000000000aa",
    });
    authenticateWith(firstWallet);
    const view = render(<WalletConsole config={CONFIG} />);

    mocks.state.wallets = [];
    mocks.state.account.address = undefined;
    mocks.state.account.chainId = undefined;
    mocks.state.account.status = "disconnected";
    view.rerender(<WalletConsole config={CONFIG} />);
    expect(await screen.findByText(/wallet disconnected/i)).toBeInTheDocument();

    const secondWallet = createWallet({
      address: "0x00000000000000000000000000000000000000bb",
    });
    authenticateWith(secondWallet);
    view.rerender(<WalletConsole config={CONFIG} />);

    expect(
      await screen.findByText(/active account changed to .*00bb.*review/i),
    ).toBeInTheDocument();
  });

  it("shows embedded-wallet creation success and preserves Privy's specific failure", async () => {
    const user = userEvent.setup();
    authenticateWith();
    const view = render(<WalletConsole config={CONFIG} />);

    await user.click(screen.getByRole("button", { name: /create embedded wallet/i }));
    expect(mocks.createWallet).toHaveBeenCalledOnce();
    act(() => {
      (mocks.callbacks.create as CreateCallbacks).onSuccess?.({
        wallet: createWallet({
          address: "0x00000000000000000000000000000000000000dd",
        }),
      });
    });
    expect(screen.getByText(/embedded wallet created/i)).toBeInTheDocument();

    mocks.createWallet.mockImplementationOnce(async () => {
      (mocks.callbacks.create as CreateCallbacks).onError?.({
        privyErrorCode: "embedded_wallet_create_error",
      });
      throw new Error("generic SDK rejection");
    });
    view.rerender(<WalletConsole config={CONFIG} />);
    await user.click(screen.getByRole("button", { name: /create embedded wallet/i }));
    expect(
      await screen.findByText(/embedded wallet could not be created/i),
    ).toBeInTheDocument();
    expect(screen.queryByText(/check your provider/i)).not.toBeInTheDocument();
  });

  it("logs out without coupling the public-facing wallet route to a session", async () => {
    const user = userEvent.setup();
    authenticateWith();
    const view = render(<WalletConsole config={CONFIG} />);

    await user.click(screen.getByRole("button", { name: /log out/i }));
    expect(mocks.logout).toHaveBeenCalledOnce();
    act(() => {
      (mocks.callbacks.logout as LifecycleCallbacks).onSuccess?.();
      mocks.state.auth.authenticated = false;
      mocks.state.auth.user = null;
    });
    view.rerender(<WalletConsole config={CONFIG} />);

    expect(screen.getByText(/logged out.*public cake content/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /log in or connect/i })).toBeEnabled();
  });
});
