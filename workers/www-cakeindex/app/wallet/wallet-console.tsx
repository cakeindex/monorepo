"use client";

import {
  useConnectWallet,
  useCreateWallet,
  useLogin,
  useLogout,
  useModalStatus,
  usePrivy,
  useSignMessage,
  useWallets,
  type ConnectedWallet,
} from "@privy-io/react-auth";
import { useSetActiveWallet } from "@privy-io/wagmi";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAccount, useReconnect } from "wagmi";

import type { PublicWeb3Config } from "@/lib/web3/config";
import {
  switchToConfiguredChain,
  verifyHyperEvmProvider,
  walletErrorMessage,
  WalletSafetyError,
  type NetworkVerification,
} from "@/lib/web3/wallet-safety";

import styles from "./wallet.module.css";

type VerificationState =
  | NetworkVerification
  | { status: "account-mismatch" | "idle" | "verifying" };

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function sameAddress(left: string | undefined, right: string | undefined) {
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase());
}

function verificationCopy(
  verification: VerificationState,
  expectedChainName: string,
  expectedChainId: number,
): { tone: "good" | "neutral" | "warning"; text: string } {
  switch (verification.status) {
    case "verified":
      return {
        tone: "good",
        text: `${expectedChainName} (${expectedChainId}) is verified.`,
      };
    case "wrong-chain":
      return {
        tone: "warning",
        text: `Wrong network${verification.actualChainId ? ` (${verification.actualChainId})` : ""}. Switch to ${expectedChainName} before signing or sending.`,
      };
    case "identity-mismatch":
      return {
        tone: "warning",
        text: `Chain ${expectedChainId} is configured as another network in this wallet. Remove or edit that wallet network before continuing.`,
      };
    case "provider-unavailable":
      return {
        tone: "warning",
        text: "The active wallet provider is unavailable. Reconnect it, connect another wallet, or use an embedded wallet.",
      };
    case "account-mismatch":
      return {
        tone: "warning",
        text: "The active account and Privy wallet are out of sync. Select the matching wallet or reconnect before continuing.",
      };
    case "verifying":
      return {
        tone: "neutral",
        text: "Verifying the active provider against HyperEVM…",
      };
    default:
      return {
        tone: "neutral",
        text: "Connect a wallet to verify its account and network.",
      };
  }
}

export function WalletConsole({ config }: { config: PublicWeb3Config }) {
  const { ready, authenticated, user, error: privyInitializationError } =
    usePrivy();
  const { wallets, ready: walletsReady } = useWallets();
  const { isOpen: isPrivyModalOpen } = useModalStatus();
  const { address, chainId, status: accountStatus } = useAccount();
  const reconnect = useReconnect();
  const { setActiveWallet } = useSetActiveWallet();
  const [feedback, setFeedback] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const [busyAction, setBusyAction] = useState<string>();
  const [verification, setVerification] =
    useState<VerificationState>({ status: "idle" });
  const [verificationEpoch, setVerificationEpoch] = useState(0);
  const previousAddress = useRef<string | undefined>(undefined);
  const previousAddressInitialized = useRef(false);
  const announcedAddressChange = useRef<string | undefined>(undefined);
  const connectModalWasOpened = useRef(false);
  const actionLock = useRef(false);

  function beginExclusiveAction(name: string): boolean {
    if (actionLock.current) {
      setActionError(
        "Another wallet request is already in progress. Finish or reject it first.",
      );
      return false;
    }
    actionLock.current = true;
    setBusyAction(name);
    setActionError(undefined);
    return true;
  }

  function endExclusiveAction() {
    actionLock.current = false;
    setBusyAction(undefined);
  }

  const activeWallet = useMemo(
    () => wallets.find((wallet) => sameAddress(wallet.address, address)),
    [address, wallets],
  );
  const embeddedWallet = wallets.find(
    (wallet) => wallet.walletClientType === "privy",
  );

  const { login } = useLogin({
    onComplete: () => {
      endExclusiveAction();
      setActionError(undefined);
      setFeedback("Login complete. Your wallet state is being verified.");
    },
    onError: (error) => {
      endExclusiveAction();
      setActionError(walletErrorMessage(error));
    },
  });
  const { logout } = useLogout({
    onSuccess: () => {
      setFeedback("Logged out. Public CAKE content remains available.");
      setActionError(undefined);
      setVerification({ status: "idle" });
    },
  });
  const { connectWallet } = useConnectWallet({
    onSuccess: ({ wallet }) => {
      endExclusiveAction();
      announcedAddressChange.current = wallet.address;
      setActionError(undefined);
      setFeedback(
        wallet.type === "ethereum"
          ? `External wallet ${shortAddress(wallet.address)} connected.`
          : "Wallet connected.",
      );
    },
    onError: (error) => {
      endExclusiveAction();
      setActionError(walletErrorMessage(error));
    },
  });
  const { createWallet } = useCreateWallet({
    onSuccess: ({ wallet }) => {
      announcedAddressChange.current = wallet.address;
      setActionError(undefined);
      setFeedback("Embedded wallet created and ready for network verification.");
    },
    onError: (error) => setActionError(walletErrorMessage(error)),
  });
  const { signMessage } = useSignMessage({
    onSuccess: () => {
      setActionError(undefined);
      setFeedback("Signature completed. No transaction was sent.");
    },
    onError: (error) => setActionError(walletErrorMessage(error)),
  });

  useEffect(() => {
    if (!previousAddressInitialized.current) {
      previousAddressInitialized.current = true;
      previousAddress.current = address;
      return;
    }
    if (previousAddress.current !== address) {
      const alreadyAnnounced = sameAddress(
        announcedAddressChange.current,
        address,
      );
      announcedAddressChange.current = undefined;
      if (!alreadyAnnounced) {
        setFeedback(
          address
            ? `Active account changed to ${shortAddress(address)}. Review any pending action again.`
            : "Wallet disconnected. Reconnect or choose another wallet to continue.",
        );
      }
      setActionError(undefined);
      setVerification({ status: "idle" });
      previousAddress.current = address;
    }
  }, [address]);

  useEffect(() => {
    if (busyAction !== "connect") {
      connectModalWasOpened.current = false;
      return;
    }
    if (isPrivyModalOpen) {
      connectModalWasOpened.current = true;
      return;
    }
    if (connectModalWasOpened.current) {
      connectModalWasOpened.current = false;
      actionLock.current = false;
      setBusyAction(undefined);
      setFeedback(
        "Wallet connection was closed before it finished. You can try again when ready.",
      );
    }
  }, [busyAction, isPrivyModalOpen]);

  useEffect(() => {
    let cancelled = false;

    async function verifyNetwork() {
      if (!ready || !authenticated || !walletsReady || !activeWallet) {
        setVerification(
          { status: address && walletsReady ? "account-mismatch" : "idle" },
        );
        return;
      }
      if (chainId !== undefined && chainId !== config.chain.id) {
        setVerification({ status: "wrong-chain", actualChainId: chainId });
        return;
      }

      setVerification({ status: "verifying" });
      try {
        const provider = await activeWallet.getEthereumProvider();
        const result = await verifyHyperEvmProvider(provider, config);
        if (!cancelled) {
          setVerification(result);
        }
      } catch {
        if (!cancelled) {
          setVerification({ status: "provider-unavailable" });
        }
      }
    }

    void verifyNetwork();
    return () => {
      cancelled = true;
    };
  }, [
    activeWallet,
    address,
    authenticated,
    chainId,
    config,
    ready,
    verificationEpoch,
    walletsReady,
  ]);

  async function runAction(name: string, action: () => Promise<void>) {
    if (!beginExclusiveAction(name)) {
      return;
    }
    try {
      await action();
    } catch (error) {
      // Privy callbacks can provide a more specific error before the returned
      // promise rejects with a generic SDK error. Keep that specific copy.
      setActionError((current) => current ?? walletErrorMessage(error));
    } finally {
      endExclusiveAction();
    }
  }

  function handleLogin() {
    if (!beginExclusiveAction("login")) {
      return;
    }
    try {
      login();
    } catch (error) {
      endExclusiveAction();
      setActionError(walletErrorMessage(error));
    }
  }

  function handleConnectWallet() {
    if (!beginExclusiveAction("connect")) {
      return;
    }
    try {
      connectWallet();
    } catch (error) {
      endExclusiveAction();
      setActionError(walletErrorMessage(error));
    }
  }

  async function handleSwitchNetwork() {
    if (!activeWallet) {
      setActionError(
        "No wallet provider is available. Connect an external or embedded wallet first.",
      );
      return;
    }

    await runAction("switch", async () => {
      const provider = await activeWallet.getEthereumProvider();
      await switchToConfiguredChain(
        provider,
        config,
        () => activeWallet.getEthereumProvider(),
      );
      setFeedback(
        `${config.chain.name} is active and verified. Review your action before continuing.`,
      );
      setVerificationEpoch((epoch) => epoch + 1);
    });
  }

  async function handleSignature() {
    if (!activeWallet || !address) {
      setActionError("Select an active wallet before requesting a signature.");
      return;
    }

    await runAction("sign", async () => {
      const provider = await activeWallet.getEthereumProvider();
      const currentVerification = await verifyHyperEvmProvider(provider, config);
      if (currentVerification.status !== "verified") {
        setVerification(currentVerification);
        throw new WalletSafetyError(
          "The active network could not be verified as HyperEVM. Nothing was signed.",
          currentVerification.status === "provider-unavailable"
            ? "provider-unavailable"
            : currentVerification.status === "wrong-chain"
              ? "unexpected-chain"
              : "unverified-network",
        );
      }

      const nonce = globalThis.crypto.randomUUID();
      await signMessage(
        {
          message: [
            "CAKE wallet connectivity check",
            `Chain ID: ${config.chain.id}`,
            `Nonce: ${nonce}`,
            "This signature does not authorize a transaction.",
          ].join("\n"),
        },
        { address },
      );
    });
  }

  async function handleDisconnect() {
    if (!activeWallet) {
      return;
    }
    await runAction("disconnect", async () => {
      activeWallet.disconnect();
      setFeedback(
        "Disconnect requested. If the address remains connected, disconnect in the wallet itself or log out of CAKE.",
      );
      setVerification({ status: "idle" });
    });
  }

  async function handleReconnect() {
    if (!reconnect.connectors.length) {
      handleConnectWallet();
      setFeedback("Choose an external wallet provider to reconnect.");
      return;
    }
    await runAction("reconnect", async () => {
      await reconnect.reconnectAsync();
      setFeedback("Wallet reconnected. Account and network are being verified.");
      setVerificationEpoch((epoch) => epoch + 1);
    });
  }

  async function handleSelectWallet(wallet: ConnectedWallet) {
    await runAction("select", async () => {
      await setActiveWallet(wallet);
      setFeedback(
        `Active wallet changed to ${shortAddress(wallet.address)}. Review any pending action again.`,
      );
      setVerificationEpoch((epoch) => epoch + 1);
    });
  }

  if (!ready) {
    return (
      <section className={styles.panel} aria-live="polite">
        <h2>Wallet access</h2>
        <p>Initializing secure login…</p>
      </section>
    );
  }

  if (privyInitializationError) {
    return (
      <section className={styles.panel} aria-live="polite">
        <h2>Wallet access unavailable</h2>
        <p>
          Privy could not initialize. Public CAKE content is still available; try
          again later or use another browser.
        </p>
      </section>
    );
  }

  if (!authenticated) {
    return (
      <section className={styles.panel}>
        <p className={styles.kicker}>Optional account</p>
        <h2>Sign in when you need a wallet</h2>
        <p>
          Browse CAKE without an account. Email, Google, Apple, and external-wallet
          login are available when you choose to continue.
        </p>
        {actionError ? (
          <p className={styles.error} role="alert">
            {actionError}
          </p>
        ) : null}
        {feedback ? (
          <p className={styles.feedback} role="status">
            {feedback}
          </p>
        ) : null}
        <button
          className={styles.primaryButton}
          type="button"
          disabled={Boolean(busyAction)}
          onClick={handleLogin}
        >
          Log in or connect
        </button>
      </section>
    );
  }

  const networkStatus = verificationCopy(
    verification,
    config.chain.name,
    config.chain.id,
  );
  const canSign =
    verification.status === "verified" &&
    Boolean(activeWallet) &&
    Boolean(address) &&
    accountStatus === "connected";

  return (
    <section className={styles.panel}>
      <div className={styles.panelHeading}>
        <div>
          <p className={styles.kicker}>Authenticated</p>
          <h2>Wallet access</h2>
        </div>
        <button
          className={styles.textButton}
          type="button"
          disabled={Boolean(busyAction)}
          onClick={() => void runAction("logout", logout)}
        >
          Log out
        </button>
      </div>

      <dl className={styles.details}>
        <div>
          <dt>Privy account</dt>
          <dd>{user?.id ? `${user.id.slice(0, 12)}…` : "Ready"}</dd>
        </div>
        <div>
          <dt>Active address</dt>
          <dd>{address ? shortAddress(address) : "Not connected"}</dd>
        </div>
        <div>
          <dt>Wallet type</dt>
          <dd>
            {activeWallet
              ? activeWallet.walletClientType === "privy"
                ? "Privy embedded"
                : activeWallet.walletClientType
              : "None"}
          </dd>
        </div>
      </dl>

      <div
        className={`${styles.networkStatus} ${styles[networkStatus.tone]}`}
        role={networkStatus.tone === "warning" ? "alert" : "status"}
      >
        {networkStatus.text}
      </div>

      {feedback ? (
        <p className={styles.feedback} role="status">
          {feedback}
        </p>
      ) : null}
      {actionError ? (
        <p className={styles.error} role="alert">
          {actionError}
        </p>
      ) : null}

      {wallets.length > 1 ? (
        <div className={styles.walletList} aria-label="Connected wallets">
          <p>Choose active wallet</p>
          {wallets.map((wallet) => (
            <button
              className={styles.walletButton}
              type="button"
              key={`${wallet.walletClientType}:${wallet.address}`}
              aria-pressed={sameAddress(wallet.address, address)}
              disabled={Boolean(busyAction)}
              onClick={() => void handleSelectWallet(wallet)}
            >
              {shortAddress(wallet.address)} · {wallet.walletClientType}
            </button>
          ))}
        </div>
      ) : null}

      <div className={styles.actions}>
        <button
          className={styles.secondaryButton}
          type="button"
          disabled={Boolean(busyAction)}
          onClick={handleConnectWallet}
        >
          Connect external wallet
        </button>
        {!embeddedWallet ? (
          <button
            className={styles.secondaryButton}
            type="button"
            disabled={!walletsReady || Boolean(busyAction)}
            onClick={() => void runAction("create", async () => void (await createWallet()))}
          >
            Create embedded wallet
          </button>
        ) : null}
        {verification.status === "wrong-chain" ? (
          <button
            className={styles.primaryButton}
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleSwitchNetwork()}
          >
            Switch to {config.chain.name}
          </button>
        ) : null}
        {activeWallet ? (
          <button
            className={styles.secondaryButton}
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleDisconnect()}
          >
            Disconnect wallet
          </button>
        ) : (
          <button
            className={styles.secondaryButton}
            type="button"
            disabled={Boolean(busyAction)}
            onClick={() => void handleReconnect()}
          >
            Reconnect wallet
          </button>
        )}
      </div>

      <div className={styles.signatureCheck}>
        <div>
          <strong>Signature check</strong>
          <p>Confirms wallet UX only. It never authorizes or sends a transaction.</p>
        </div>
        <button
          className={styles.primaryButton}
          type="button"
          disabled={!canSign || Boolean(busyAction)}
          onClick={() => void handleSignature()}
        >
          Test signature
        </button>
      </div>

      <p className={styles.boundaryNote}>
        Writes are restricted to chain {config.chain.id} and {" "}
        {config.allowedContractAddresses.length} startup-validated contract
        {config.allowedContractAddresses.length === 1 ? "" : "s"}. Gas sponsorship is
        disabled; users pay network gas in HYPE.
      </p>
    </section>
  );
}
