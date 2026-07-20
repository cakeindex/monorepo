"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
} from "react";
import { formatUnits, parseUnits, type Address } from "viem";

import { createBrowserAnalytics } from "@/lib/onboarding/analytics";
import {
  confirmSubmittedDeposit,
  confirmSubmittedSwap,
  ensureExactSwapAllowance,
  readExistingUsdcAndPreview,
  readSwapOutputAndPreview,
  submitSwapAndConfirm,
  submitVaultDeposit,
  type AnalyticsOutcome,
  type ConfirmedSwap,
  type SubmittedDeposit,
  type SubmittedSwap,
  type VaultDepositPlan,
} from "@/lib/onboarding/flow";
import {
  parsePendingOnboardingState,
  pendingOnboardingStorageKey,
  serializePendingOnboardingState,
} from "@/lib/onboarding/pending-store";
import {
  createBrowserWallet,
  type BrowserProvider,
  type WalletPort,
} from "@/lib/onboarding/wallet";
import { requestZeroExQuote } from "@/lib/zero-ex/client";
import type {
  PublicOnboardingConfig,
  SupportedSellToken,
} from "@/lib/zero-ex/config";
import { sameAddress } from "@/lib/zero-ex/constants";
import { asOnboardingError, OnboardingError } from "@/lib/zero-ex/errors";
import type { ZeroExQuoteEnvelope } from "@/lib/zero-ex/schemas";

import styles from "./ZeroExOnboarding.module.css";

interface ZeroExOnboardingProps {
  config: PublicOnboardingConfig;
}

type BusyStage =
  | "connecting"
  | "pricing"
  | "quoting"
  | "approving"
  | "swapping"
  | "checking-output"
  | "depositing"
  | null;

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function formatAmount(
  value: string | bigint,
  decimals: number,
  precision = 6,
): string {
  const formatted = formatUnits(BigInt(value), decimals);
  const [whole, fraction = ""] = formatted.split(".");
  const trimmed = fraction.slice(0, precision).replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole;
}

function feeLabel(
  fee: { amount: string; token: Address } | null,
  envelope: ZeroExQuoteEnvelope,
  token: SupportedSellToken,
  config: PublicOnboardingConfig,
): string {
  if (!fee) return "None";
  if (sameAddress(fee.token, config.canonicalUsdc.address)) {
    return `${formatAmount(fee.amount, config.canonicalUsdc.decimals)} USDC`;
  }
  if (sameAddress(fee.token, token.address)) {
    return `${formatAmount(fee.amount, token.decimals)} ${token.symbol}`;
  }
  const routeToken = envelope.quote.route.tokens.find((entry) =>
    sameAddress(entry.address, fee.token),
  );
  return `${fee.amount} base units ${routeToken?.symbol ?? shortAddress(fee.token)}`;
}

function errorRecovery(error: OnboardingError, swapConfirmed: boolean): string {
  if (error.code === "QUOTE_EXPIRED") return "Refresh the firm quote.";
  if (error.code === "WRONG_NETWORK") return "Switch to HyperEVM and retry.";
  if (error.code === "ACCOUNT_CHANGED")
    return "Reconnect and request a new quote.";
  if (error.code === "RATE_LIMITED" || error.code === "UPSTREAM_RATE_LIMITED") {
    return "Wait for the displayed retry window, then refresh.";
  }
  if (error.code === "TRANSACTION_REVERTED" && !swapConfirmed) {
    return "The swap may have failed its slippage check. Your sell token remains in the wallet; request a new quote.";
  }
  if (error.code === "RPC_ERROR") {
    return "Check wallet transaction history before retrying; the pending transaction may still confirm.";
  }
  if (swapConfirmed) {
    return "The swap is already confirmed. Do not swap again; retry the USDC check or normal deposit.";
  }
  return "Review the wallet state, then retry this stage.";
}

function routeLabel(envelope: ZeroExQuoteEnvelope): string {
  const sources = new Map<string, bigint>();
  for (const fill of envelope.quote.route.fills) {
    sources.set(
      fill.source,
      (sources.get(fill.source) ?? 0n) + BigInt(fill.proportionBps ?? "0"),
    );
  }
  if (sources.size === 0) return "0x aggregated route";
  return [...sources.entries()]
    .map(([source, bps]) =>
      bps > 0n ? `${source} (${Number(bps) / 100}%)` : source,
    )
    .join(" → ");
}

export function ZeroExOnboarding({ config }: ZeroExOnboardingProps) {
  const [provider, setProvider] = useState<BrowserProvider | null>(null);
  const [wallet, setWallet] = useState<WalletPort | null>(null);
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [selectedAddress, setSelectedAddress] = useState<Address>(
    config.sellTokens[0].address,
  );
  const [amount, setAmount] = useState("");
  const [slippageBps, setSlippageBps] = useState(config.slippageBps.default);
  const [balance, setBalance] = useState<bigint | null>(null);
  const [envelope, setEnvelope] = useState<ZeroExQuoteEnvelope | null>(null);
  const [busy, setBusy] = useState<BusyStage>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<OnboardingError | null>(null);
  const [submittedSwap, setSubmittedSwap] = useState<SubmittedSwap | null>(
    null,
  );
  const [confirmedSwap, setConfirmedSwap] = useState<ConfirmedSwap | null>(
    null,
  );
  const [depositPlan, setDepositPlan] = useState<VaultDepositPlan | null>(null);
  const [submittedDeposit, setSubmittedDeposit] =
    useState<SubmittedDeposit | null>(null);
  const [depositHash, setDepositHash] = useState<string | null>(null);
  const [usdcBalance, setUsdcBalance] = useState<bigint | null>(null);
  const [usdcDepositAmount, setUsdcDepositAmount] = useState("");
  const [clock, setClock] = useState(0);
  const [pendingHydrated, setPendingHydrated] = useState(false);

  const analytics = useMemo(
    () => (typeof window === "undefined" ? null : createBrowserAnalytics()),
    [],
  );
  const token = useMemo(
    () =>
      config.sellTokens.find((candidate) =>
        sameAddress(candidate.address, selectedAddress),
      ) ?? config.sellTokens[0],
    [config.sellTokens, selectedAddress],
  );

  const amountBaseUnits = useMemo(() => {
    try {
      if (!amount.trim()) return null;
      const parsed = parseUnits(amount.trim(), token.decimals);
      if (
        parsed < BigInt(token.minSellAmount) ||
        parsed > BigInt(token.maxSellAmount)
      ) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }, [amount, token]);

  const usdcDepositBaseUnits = useMemo(() => {
    try {
      if (!usdcDepositAmount.trim() || usdcBalance === null) return null;
      const parsed = parseUnits(
        usdcDepositAmount.trim(),
        config.canonicalUsdc.decimals,
      );
      return parsed > 0n && parsed <= usdcBalance ? parsed : null;
    } catch {
      return null;
    }
  }, [config.canonicalUsdc.decimals, usdcBalance, usdcDepositAmount]);

  const expiresIn = envelope
    ? Math.max(0, Math.ceil((Date.parse(envelope.expiresAt) - clock) / 1_000))
    : null;
  const quoteExpired = expiresIn === 0;
  const wrongNetwork = chainId !== null && chainId !== config.chainId;
  const pendingStorageKey = pendingOnboardingStorageKey(config.chainId);

  const trackQuote = useCallback(
    (outcome: AnalyticsOutcome, errorCode?: OnboardingError["code"]) => {
      analytics?.track({
        stage: "quote",
        outcome,
        chainId: config.chainId,
        tokenKind: token.kind,
        ...(errorCode ? { errorCode } : {}),
      });
    },
    [analytics, config.chainId, token.kind],
  );

  const refreshBalance = useCallback(
    async (
      walletPort: WalletPort,
      owner: Address,
      selected: SupportedSellToken,
    ) => {
      const nextBalance =
        selected.kind === "native"
          ? await walletPort.getNativeBalance(owner)
          : await walletPort.getTokenBalance(selected.address, owner);
      setBalance(nextBalance);
    },
    [],
  );

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const ethereum = (
        window as typeof window & { ethereum?: BrowserProvider }
      ).ethereum;
      if (!ethereum) return;
      setProvider(ethereum);
      setWallet(createBrowserWallet(ethereum, config.chainId));
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [config.chainId]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      let stored = { swap: null, deposit: null } as ReturnType<
        typeof parsePendingOnboardingState
      >;
      try {
        stored = parsePendingOnboardingState(
          window.sessionStorage.getItem(pendingStorageKey),
          config.chainId,
        );
      } catch {
        // Storage can be unavailable in privacy-restricted browser contexts.
      }
      setSubmittedSwap(stored.swap);
      setSubmittedDeposit(stored.deposit);
      if (stored.swap || stored.deposit) {
        setNotice(
          "A previously submitted transaction needs confirmation. Do not submit it again.",
        );
      }
      setPendingHydrated(true);
    }, 0);
    return () => window.clearTimeout(timeout);
  }, [config.chainId, pendingStorageKey]);

  useEffect(() => {
    if (!pendingHydrated) return;
    try {
      if (!submittedSwap && !submittedDeposit) {
        window.sessionStorage.removeItem(pendingStorageKey);
      } else {
        window.sessionStorage.setItem(
          pendingStorageKey,
          serializePendingOnboardingState(
            {
              swap: submittedSwap,
              deposit: submittedDeposit,
            },
            config.chainId,
          ),
        );
      }
    } catch {
      // In-memory locking remains active when browser storage is unavailable.
    }
  }, [
    config.chainId,
    pendingHydrated,
    pendingStorageKey,
    submittedDeposit,
    submittedSwap,
  ]);

  useEffect(() => {
    if (!provider) return;
    const handleWalletChange = () => {
      setEnvelope(null);
      setError(null);
      setUsdcBalance(null);
      setUsdcDepositAmount("");
      if (!submittedDeposit) setDepositPlan(null);
      setNotice(
        "Wallet account or network changed. Quotes were cleared for safety.",
      );
      void wallet?.getContext().then((context) => {
        setAccount(context.account);
        setChainId(context.chainId);
        if (context.account)
          void refreshBalance(wallet, context.account, token);
      });
    };
    provider.on?.("accountsChanged", handleWalletChange);
    provider.on?.("chainChanged", handleWalletChange);
    return () => {
      provider.removeListener?.("accountsChanged", handleWalletChange);
      provider.removeListener?.("chainChanged", handleWalletChange);
    };
  }, [provider, refreshBalance, submittedDeposit, token, wallet]);

  useEffect(() => {
    const interval = window.setInterval(() => setClock(Date.now()), 1_000);
    return () => window.clearInterval(interval);
  }, []);

  function clearQuoteForInputChange() {
    setEnvelope(null);
    setError(null);
    setNotice(null);
  }

  async function connect() {
    if (!wallet) return;
    setBusy("connecting");
    setError(null);
    try {
      const context = await wallet.connect();
      setAccount(context.account);
      setChainId(context.chainId);
      if (context.account && context.chainId === config.chainId) {
        await refreshBalance(wallet, context.account, token);
      }
    } catch (caught) {
      setError(asOnboardingError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function switchNetwork() {
    if (!wallet) return;
    setBusy("connecting");
    setError(null);
    try {
      await wallet.switchToHyperEvm();
      const context = await wallet.getContext();
      setAccount(context.account);
      setChainId(context.chainId);
      setEnvelope(null);
    } catch (caught) {
      setError(asOnboardingError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function requestQuote(kind: "price" | "quote") {
    if (!config.enabled || !account || !amountBaseUnits || wrongNetwork) return;
    setBusy(kind === "price" ? "pricing" : "quoting");
    setError(null);
    setNotice(null);
    trackQuote("started");
    try {
      const result = await requestZeroExQuote({
        kind,
        taker: account,
        sellToken: token.address,
        sellAmount: amountBaseUnits.toString(),
        slippageBps,
      });
      setEnvelope(result);
      setClock(Date.now());
      trackQuote("succeeded");
    } catch (caught) {
      const onboardingError = asOnboardingError(caught);
      setEnvelope(null);
      setError(onboardingError);
      trackQuote("failed", onboardingError.code);
    } finally {
      setBusy(null);
    }
  }

  async function approveAndRefresh() {
    if (!wallet || !envelope) return;
    setBusy("approving");
    setError(null);
    let refreshingQuote = false;
    try {
      await ensureExactSwapAllowance({
        wallet,
        envelope,
        token,
        config,
        analytics: analytics ?? undefined,
      });
      setNotice("Exact approval confirmed. A fresh firm quote is shown below.");
      refreshingQuote = true;
      trackQuote("started");
      const refreshed = await requestZeroExQuote({
        kind: "quote",
        taker: envelope.request.taker,
        sellToken: token.address,
        sellAmount: envelope.request.sellAmount,
        slippageBps,
      });
      setEnvelope(refreshed);
      setClock(Date.now());
      trackQuote("succeeded");
    } catch (caught) {
      const onboardingError = asOnboardingError(caught);
      setError(onboardingError);
      if (refreshingQuote) trackQuote("failed", onboardingError.code);
    } finally {
      setBusy(null);
    }
  }

  async function swap() {
    if (!wallet || !envelope) return;
    setBusy("swapping");
    setError(null);
    setNotice(null);
    try {
      const confirmed = await submitSwapAndConfirm({
        wallet,
        envelope,
        token,
        config,
        analytics: analytics ?? undefined,
        onSubmitted: setSubmittedSwap,
      });
      setSubmittedSwap(null);
      setConfirmedSwap(confirmed);
      setEnvelope(null);
      setNotice(
        "Swap confirmed. Reading the actual canonical USDC balance before enabling deposit.",
      );
      setBusy("checking-output");
      const actualOutput = await readSwapOutputAndPreview({
        wallet,
        confirmedSwap: confirmed,
        config,
      });
      setDepositPlan(actualOutput);
      setNotice("Actual USDC output confirmed. The CAKE deposit is ready.");
    } catch (caught) {
      const onboardingError = asOnboardingError(caught);
      setError(onboardingError);
      if (
        onboardingError.code === "ALLOWANCE_CHANGED" ||
        onboardingError.code === "QUOTE_EXPIRED"
      ) {
        setEnvelope(null);
      }
      if (
        onboardingError.code === "TRANSACTION_REVERTED" ||
        onboardingError.code === "TRANSACTION_CANCELLED" ||
        onboardingError.code === "TRANSACTION_REPLACED"
      ) {
        setSubmittedSwap(null);
        setEnvelope(null);
        if (onboardingError.code === "TRANSACTION_REPLACED") {
          setNotice(
            "The original swap was replaced. Re-read token and USDC balances before requesting another quote.",
          );
        }
      }
    } finally {
      setBusy(null);
    }
  }

  async function retryOutputCheck() {
    if (!wallet || !confirmedSwap) return;
    setBusy("checking-output");
    setError(null);
    try {
      const actualOutput = await readSwapOutputAndPreview({
        wallet,
        confirmedSwap,
        config,
      });
      setDepositPlan(actualOutput);
      setNotice("Actual USDC output confirmed. The CAKE deposit is ready.");
    } catch (caught) {
      setError(asOnboardingError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function retrySwapConfirmation() {
    if (!wallet || !submittedSwap) return;
    setBusy("swapping");
    setError(null);
    try {
      const confirmed = await confirmSubmittedSwap({
        wallet,
        submitted: submittedSwap,
        chainId: config.chainId,
      });
      try {
        analytics?.track({
          stage: "swap",
          outcome: "succeeded",
          chainId: config.chainId,
          tokenKind: token.kind,
        });
      } catch {
        // Analytics never changes transaction recovery semantics.
      }
      setSubmittedSwap(null);
      setConfirmedSwap(confirmed);
      setEnvelope(null);
      setBusy("checking-output");
      const actualOutput = await readSwapOutputAndPreview({
        wallet,
        confirmedSwap: confirmed,
        config,
      });
      setDepositPlan(actualOutput);
      setNotice("Swap and actual canonical USDC output confirmed.");
    } catch (caught) {
      const onboardingError = asOnboardingError(caught);
      setError(onboardingError);
      if (
        onboardingError.code === "TRANSACTION_REVERTED" ||
        onboardingError.code === "TRANSACTION_CANCELLED" ||
        onboardingError.code === "TRANSACTION_REPLACED"
      ) {
        setSubmittedSwap(null);
        setEnvelope(null);
        if (onboardingError.code === "TRANSACTION_REPLACED") {
          setNotice(
            "The original swap was replaced. Re-read token and USDC balances before requesting another quote.",
          );
        }
      }
    } finally {
      setBusy(null);
    }
  }

  async function loadExistingUsdc() {
    if (!wallet || !account || wrongNetwork) return;
    setBusy("checking-output");
    setError(null);
    try {
      const actualBalance = await wallet.getTokenBalance(
        config.canonicalUsdc.address,
        account,
      );
      if (actualBalance <= 0n) {
        throw new OnboardingError(
          "INSUFFICIENT_BALANCE",
          "This wallet has no canonical USDC available to deposit.",
          { status: 422 },
        );
      }
      setUsdcBalance(actualBalance);
      setUsdcDepositAmount(
        formatUnits(actualBalance, config.canonicalUsdc.decimals),
      );
      setNotice(
        "Actual canonical USDC balance loaded. Choose an amount, then preview the CAKE shares.",
      );
    } catch (caught) {
      setError(asOnboardingError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function previewExistingUsdc() {
    if (!wallet || !usdcDepositBaseUnits) return;
    setBusy("checking-output");
    setError(null);
    try {
      const plan = await readExistingUsdcAndPreview({
        wallet,
        config,
        assets: usdcDepositBaseUnits,
      });
      setUsdcBalance(plan.actualUsdcBalance);
      setDepositPlan(plan);
      setNotice("Actual USDC and the CAKE share preview are ready.");
    } catch (caught) {
      setError(asOnboardingError(caught));
    } finally {
      setBusy(null);
    }
  }

  async function deposit() {
    if (!wallet || !depositPlan) return;
    setBusy("depositing");
    setError(null);
    try {
      const completed = await submitVaultDeposit({
        wallet,
        output: depositPlan,
        config,
        tokenKind:
          depositPlan.source === "existing-usdc" ? "erc20" : token.kind,
        analytics: analytics ?? undefined,
        onSubmitted: setSubmittedDeposit,
      });
      setSubmittedDeposit(null);
      setDepositHash(completed.transaction.hash);
      setNotice("CAKE deposit confirmed.");
    } catch (caught) {
      const onboardingError = asOnboardingError(caught);
      setError(onboardingError);
      if (
        onboardingError.code === "TRANSACTION_REVERTED" ||
        onboardingError.code === "TRANSACTION_CANCELLED" ||
        onboardingError.code === "TRANSACTION_REPLACED" ||
        onboardingError.code === "DEPOSIT_FAILED"
      ) {
        setSubmittedDeposit(null);
        if (onboardingError.code === "TRANSACTION_REPLACED") {
          setDepositPlan(null);
          setUsdcBalance(null);
          setNotice(
            "The original deposit was replaced. Re-read canonical USDC before submitting anything else.",
          );
        }
      }
    } finally {
      setBusy(null);
    }
  }

  async function retryDepositConfirmation() {
    if (!wallet || !submittedDeposit) return;
    setBusy("depositing");
    setError(null);
    try {
      const completed = await confirmSubmittedDeposit({
        wallet,
        submitted: submittedDeposit,
        chainId: config.chainId,
      });
      try {
        analytics?.track({
          stage: "vault-deposit",
          outcome: "succeeded",
          chainId: config.chainId,
          tokenKind:
            depositPlan?.source === "swap-output" ? token.kind : "erc20",
        });
      } catch {
        // Analytics never changes transaction recovery semantics.
      }
      setSubmittedDeposit(null);
      setDepositHash(completed.transaction.hash);
      setNotice("CAKE deposit confirmed.");
    } catch (caught) {
      const onboardingError = asOnboardingError(caught);
      setError(onboardingError);
      if (
        onboardingError.code === "TRANSACTION_REVERTED" ||
        onboardingError.code === "TRANSACTION_CANCELLED" ||
        onboardingError.code === "TRANSACTION_REPLACED"
      ) {
        setSubmittedDeposit(null);
        if (onboardingError.code === "TRANSACTION_REPLACED") {
          setDepositPlan(null);
          setUsdcBalance(null);
          setNotice(
            "The original deposit was replaced. Re-read canonical USDC before submitting anything else.",
          );
        }
      }
    } finally {
      setBusy(null);
    }
  }

  function useErc20Balance() {
    if (token.kind !== "erc20" || balance === null) return;
    const bounded =
      balance > BigInt(token.maxSellAmount)
        ? BigInt(token.maxSellAmount)
        : balance;
    setAmount(formatUnits(bounded, token.decimals));
    clearQuoteForInputChange();
  }

  const approvalNeeded =
    token.kind === "erc20" &&
    envelope?.kind === "quote" &&
    envelope.quote.issues.allowance !== null;
  const priceHasBalanceIssue =
    envelope?.kind === "price" && envelope.quote.issues.balance !== null;

  return (
    <main className={styles.shell}>
      <section className={styles.intro}>
        <div className={styles.introTopline}>
          <p className={styles.eyebrow}>USDC onboarding</p>
          <div className={styles.networkPill}>
            {config.network === "testnet" ? "HyperEVM Testnet" : "HyperEVM"} ·{" "}
            {config.chainId}
          </div>
        </div>
        <h1 className={styles.title}>Fund a CAKE deposit from HyperEVM.</h1>
        <p className={styles.lede}>
          {config.enabled
            ? "Swap an allowlisted token through 0x, confirm the canonical USDC that actually arrived, then deposit it into the vault in a separate step."
            : "Use canonical test USDC already on this network to exercise the complete CAKE vault deposit flow."}
        </p>
        <p className={styles.scopeNote}>
          Same-chain swaps only. Cross-chain, HyperCore, and gasless routes are
          disabled.{" "}
          {!config.enabled
            ? "0x swaps are currently paused; standard USDC deposits remain available."
            : ""}
        </p>
      </section>

      <div className={styles.grid}>
        <section className={styles.card} aria-labelledby="fund-heading">
          <div className={styles.cardHeading}>
            <span className={styles.step}>1</span>
            <div>
              <h2 id="fund-heading">
                {config.enabled
                  ? "Swap to canonical USDC"
                  : "Connect testnet wallet"}
              </h2>
              <p>
                {config.enabled
                  ? "0x AllowanceHolder · exact approvals only"
                  : "0x is unavailable on chain 998 · direct USDC only"}
              </p>
            </div>
          </div>

          {!provider ? (
            <div className={styles.callout} role="status">
              Install or open an EIP-1193 compatible wallet to continue.
            </div>
          ) : !account ? (
            <button
              type="button"
              className={styles.primaryButton}
              onClick={() => void connect()}
              disabled={busy !== null}
            >
              {busy === "connecting" ? "Connecting…" : "Connect wallet"}
            </button>
          ) : (
            <>
              <div className={styles.walletRow}>
                <span>Wallet</span>
                <strong>{shortAddress(account)}</strong>
              </div>
              {!config.enabled ? (
                <div className={styles.callout} role="status">
                  0x onboarding is paused by the deployment circuit breaker.
                  Existing canonical USDC can still be deposited below.
                </div>
              ) : null}
              {wrongNetwork ? (
                <button
                  type="button"
                  className={styles.warningButton}
                  onClick={() => void switchNetwork()}
                  disabled={busy !== null}
                >
                  Switch to HyperEVM
                </button>
              ) : null}

              <fieldset
                className={styles.formFields}
                disabled={
                  busy !== null ||
                  !config.enabled ||
                  submittedSwap !== null ||
                  confirmedSwap !== null
                }
              >
                <label>
                  <span>Sell token</span>
                  <select
                    value={selectedAddress}
                    onChange={(event: ChangeEvent<HTMLSelectElement>) => {
                      const nextAddress = event.target.value as Address;
                      const nextToken =
                        config.sellTokens.find((candidate) =>
                          sameAddress(candidate.address, nextAddress),
                        ) ?? config.sellTokens[0];
                      setSelectedAddress(nextAddress);
                      setAmount("");
                      clearQuoteForInputChange();
                      if (wallet && account && !wrongNetwork) {
                        void refreshBalance(wallet, account, nextToken).catch(
                          () => setBalance(null),
                        );
                      } else {
                        setBalance(null);
                      }
                    }}
                  >
                    {config.sellTokens.map((candidate) => (
                      <option key={candidate.address} value={candidate.address}>
                        {candidate.symbol}
                        {candidate.kind === "erc20"
                          ? ` · ${candidate.name}`
                          : " · native gas token"}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  <span className={styles.labelRow}>
                    Sell amount
                    {balance !== null ? (
                      <small>
                        Balance: {formatAmount(balance, token.decimals)}{" "}
                        {token.symbol}
                      </small>
                    ) : null}
                  </span>
                  <div className={styles.amountRow}>
                    <input
                      value={amount}
                      inputMode="decimal"
                      placeholder="0.0"
                      onChange={(event) => {
                        setAmount(event.target.value);
                        clearQuoteForInputChange();
                      }}
                      aria-invalid={
                        amount.length > 0 && amountBaseUnits === null
                      }
                    />
                    {token.kind === "erc20" ? (
                      <button type="button" onClick={useErc20Balance}>
                        Use balance
                      </button>
                    ) : null}
                  </div>
                  <small>
                    Allowed: {formatAmount(token.minSellAmount, token.decimals)}
                    –{formatAmount(token.maxSellAmount, token.decimals)}{" "}
                    {token.symbol}
                  </small>
                </label>

                {token.kind === "native" ? (
                  <p className={styles.reserveNote}>
                    No “max” is offered for native HYPE. The app protects at
                    least {formatAmount(config.nativeGasReserveWei, 18)} HYPE,
                    plus the submitted EIP-1559 fee cap, for transaction gas and
                    the later deposit.
                  </p>
                ) : null}

                <label>
                  <span className={styles.labelRow}>
                    Slippage
                    <small>{slippageBps / 100}%</small>
                  </span>
                  <input
                    type="range"
                    min={config.slippageBps.min}
                    max={config.slippageBps.max}
                    step={5}
                    value={slippageBps}
                    onChange={(event) => {
                      setSlippageBps(Number(event.target.value));
                      clearQuoteForInputChange();
                    }}
                  />
                </label>
              </fieldset>

              {config.enabled &&
              !wrongNetwork &&
              !confirmedSwap &&
              !submittedSwap ? (
                <div className={styles.actions}>
                  {!envelope ? (
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={!amountBaseUnits || busy !== null}
                      onClick={() => void requestQuote("price")}
                    >
                      {busy === "pricing"
                        ? "Checking price…"
                        : "Check indicative price"}
                    </button>
                  ) : envelope.kind === "price" ? (
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={
                        priceHasBalanceIssue || busy !== null || quoteExpired
                      }
                      onClick={() => void requestQuote("quote")}
                    >
                      {busy === "quoting"
                        ? "Building firm quote…"
                        : "Get firm quote"}
                    </button>
                  ) : approvalNeeded ? (
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={busy !== null || quoteExpired}
                      onClick={() => void approveAndRefresh()}
                    >
                      {busy === "approving"
                        ? "Confirming exact approval…"
                        : `Approve exactly ${formatAmount(envelope.request.sellAmount, token.decimals)} ${token.symbol}`}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className={styles.primaryButton}
                      disabled={busy !== null || quoteExpired}
                      onClick={() => void swap()}
                    >
                      {busy === "swapping"
                        ? "Confirming swap…"
                        : "Swap for USDC"}
                    </button>
                  )}
                  {quoteExpired && envelope ? (
                    <button
                      type="button"
                      className={styles.secondaryButton}
                      disabled={busy !== null}
                      onClick={() => void requestQuote(envelope.kind)}
                    >
                      Refresh stale {envelope.kind}
                    </button>
                  ) : null}
                </div>
              ) : null}
            </>
          )}

          {envelope ? (
            <div className={styles.quotePanel}>
              <div className={styles.quoteTitleRow}>
                <strong>
                  {envelope.kind === "price"
                    ? "Indicative price"
                    : "Firm quote"}
                </strong>
                <span className={quoteExpired ? styles.expired : styles.live}>
                  {quoteExpired ? "Stale" : `${expiresIn}s local validity`}
                </span>
              </div>
              <dl className={styles.details}>
                <div>
                  <dt>Sell amount</dt>
                  <dd>
                    {formatAmount(envelope.quote.sellAmount, token.decimals)}{" "}
                    {token.symbol}
                  </dd>
                </div>
                <div>
                  <dt>Minimum received</dt>
                  <dd>
                    {formatAmount(
                      envelope.quote.minBuyAmount,
                      config.canonicalUsdc.decimals,
                    )}{" "}
                    USDC
                  </dd>
                </div>
                <div>
                  <dt>Route</dt>
                  <dd>{routeLabel(envelope)}</dd>
                </div>
                <div>
                  <dt>Liquidity</dt>
                  <dd>Available for this quoted amount</dd>
                </div>
                <div>
                  <dt>Price impact</dt>
                  <dd>
                    Unavailable — 0x Swap API v2 does not publish an estimate
                  </dd>
                </div>
                <div>
                  <dt>0x fee</dt>
                  <dd>
                    {feeLabel(
                      envelope.quote.fees.zeroEx,
                      envelope,
                      token,
                      config,
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Integrator fee</dt>
                  <dd>
                    {envelope.quote.fees.integrator.length === 0
                      ? "None"
                      : envelope.quote.fees.integrator
                          .map((fee) => feeLabel(fee, envelope, token, config))
                          .join(", ")}
                  </dd>
                </div>
                <div>
                  <dt>Estimated gas</dt>
                  <dd>
                    {Number(envelope.quote.estimatedGas).toLocaleString()} units
                  </dd>
                </div>
                <div>
                  <dt>Estimated network fee</dt>
                  <dd>
                    {envelope.quote.totalNetworkFee
                      ? `${formatAmount(envelope.quote.totalNetworkFee, 18, 8)} HYPE`
                      : "Not supplied"}
                  </dd>
                </div>
                <div>
                  <dt>Slippage protection</dt>
                  <dd>{envelope.request.slippageBps / 100}%</dd>
                </div>
                <div>
                  <dt>Quote expiry</dt>
                  <dd>
                    {new Date(envelope.expiresAt).toLocaleTimeString()} · CAKE
                    local staleness window
                  </dd>
                </div>
              </dl>
              {priceHasBalanceIssue ? (
                <p className={styles.inlineWarning}>
                  0x reports insufficient balance. Reduce the sell amount, wait
                  for pending transfers, then refresh.
                </p>
              ) : null}
            </div>
          ) : null}
        </section>

        <section className={styles.card} aria-labelledby="deposit-heading">
          <div className={styles.cardHeading}>
            <span className={styles.step}>2</span>
            <div>
              <h2 id="deposit-heading">Deposit actual USDC</h2>
              <p>Standard ERC4626 deposit · separate transaction</p>
            </div>
          </div>

          {submittedDeposit ? (
            <div className={styles.recoveryBox}>
              <strong>Deposit submitted — confirmation unresolved</strong>
              <p>
                Transaction {shortAddress(submittedDeposit.hash)} may have
                deposited the USDC. Do not submit it again.
              </p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void retryDepositConfirmation()}
                disabled={busy !== null}
              >
                {busy === "depositing"
                  ? "Checking receipt…"
                  : "Retry deposit confirmation"}
              </button>
            </div>
          ) : !depositPlan && submittedSwap ? (
            <div className={styles.recoveryBox}>
              <strong>Swap submitted — confirmation unresolved</strong>
              <p>
                Transaction {shortAddress(submittedSwap.hash)} may still
                confirm. Do not submit another swap; retry confirmation for this
                hash.
              </p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void retrySwapConfirmation()}
                disabled={busy !== null}
              >
                {busy === "swapping"
                  ? "Checking receipt…"
                  : "Retry swap confirmation"}
              </button>
            </div>
          ) : !depositPlan && confirmedSwap ? (
            <div className={styles.recoveryBox}>
              <strong>Swap confirmed</strong>
              <p>
                Transaction {shortAddress(confirmedSwap.transaction.hash)}. The
                quote output is not depositable; read the actual USDC balance.
              </p>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void retryOutputCheck()}
                disabled={busy !== null}
              >
                {busy === "checking-output"
                  ? "Reading USDC…"
                  : "Retry actual USDC check"}
              </button>
            </div>
          ) : !depositPlan ? (
            <div className={styles.recoveryBox}>
              <strong>Already have canonical USDC?</strong>
              <p>
                Load the wallet’s actual balance to preview the standard CAKE
                deposit. This recovery path works after a refresh and never
                relies on a 0x quote.
              </p>
              {usdcBalance !== null ? (
                <label className={styles.formFields}>
                  <span className={styles.labelRow}>
                    USDC deposit amount
                    <small>
                      Balance:{" "}
                      {formatAmount(usdcBalance, config.canonicalUsdc.decimals)}{" "}
                      USDC
                    </small>
                  </span>
                  <div className={styles.amountRow}>
                    <input
                      value={usdcDepositAmount}
                      inputMode="decimal"
                      onChange={(event) => {
                        setUsdcDepositAmount(event.target.value);
                        setDepositPlan(null);
                      }}
                      aria-invalid={
                        usdcDepositAmount.length > 0 &&
                        usdcDepositBaseUnits === null
                      }
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setUsdcDepositAmount(
                          formatUnits(
                            usdcBalance,
                            config.canonicalUsdc.decimals,
                          ),
                        )
                      }
                    >
                      Use balance
                    </button>
                  </div>
                </label>
              ) : null}
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => void loadExistingUsdc()}
                disabled={
                  busy !== null ||
                  !account ||
                  wrongNetwork ||
                  submittedSwap !== null
                }
              >
                {busy === "checking-output"
                  ? "Reading USDC…"
                  : usdcBalance === null
                    ? "Load actual USDC balance"
                    : "Refresh actual USDC balance"}
              </button>
              {usdcBalance !== null ? (
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => void previewExistingUsdc()}
                  disabled={busy !== null || usdcDepositBaseUnits === null}
                >
                  Preview CAKE shares
                </button>
              ) : null}
            </div>
          ) : (
            <div className={styles.depositReady}>
              <dl className={styles.details}>
                <div>
                  <dt>
                    {depositPlan.source === "swap-output"
                      ? "Actual USDC received"
                      : "USDC deposit amount"}
                  </dt>
                  <dd>
                    {formatAmount(
                      depositPlan.assets,
                      config.canonicalUsdc.decimals,
                    )}{" "}
                    USDC
                  </dd>
                </div>
                <div>
                  <dt>Current USDC balance</dt>
                  <dd>
                    {formatAmount(
                      depositPlan.actualUsdcBalance,
                      config.canonicalUsdc.decimals,
                    )}{" "}
                    USDC
                  </dd>
                </div>
                <div>
                  <dt>CAKE share preview</dt>
                  <dd>
                    ≈{" "}
                    {formatAmount(
                      depositPlan.cakeSharesPreview,
                      config.cakeVault.decimals,
                    )}{" "}
                    CAKE
                  </dd>
                </div>
                <div>
                  <dt>Vault</dt>
                  <dd>{shortAddress(config.cakeVault.address)}</dd>
                </div>
              </dl>
              {depositPlan.source === "existing-usdc" && !depositHash ? (
                <button
                  type="button"
                  className={styles.secondaryButton}
                  onClick={() => setDepositPlan(null)}
                  disabled={busy !== null}
                >
                  Change USDC amount
                </button>
              ) : null}
              {depositHash ? (
                <div className={styles.successBox} role="status">
                  <strong>Deposit confirmed</strong>
                  <span>{shortAddress(depositHash)}</span>
                </div>
              ) : (
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => void deposit()}
                  disabled={busy !== null}
                >
                  {busy === "depositing"
                    ? "Confirming CAKE deposit…"
                    : "Deposit actual USDC into CAKE"}
                </button>
              )}
              <p className={styles.recoveryNote}>
                If the deposit reverts, the USDC stays in your wallet. If
                confirmation is uncertain, retry the same transaction hash —
                never submit the deposit twice.
              </p>
            </div>
          )}
        </section>
      </div>

      <div className={styles.statusRegion} aria-live="polite">
        {notice ? <div className={styles.notice}>{notice}</div> : null}
        {error ? (
          <div className={styles.error} role="alert">
            <strong>{error.message}</strong>
            <span>{errorRecovery(error, confirmedSwap !== null)}</span>
          </div>
        ) : null}
      </div>

      <footer className={styles.footer}>
        <p>
          The vault accepts canonical USDC only. 0x quote data is never used for
          CAKE accounting, share pricing, or total assets.
        </p>
        <p>
          AllowanceHolder {shortAddress(config.zeroExContracts.allowanceHolder)}
        </p>
      </footer>
    </main>
  );
}
