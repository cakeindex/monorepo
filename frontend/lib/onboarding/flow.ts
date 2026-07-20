import type { Address, Hash } from "viem";

import type { SupportedChainId } from "@/lib/contracts/deployments";
import type {
  PublicOnboardingConfig,
  SupportedSellToken,
} from "@/lib/zero-ex/config";
import {
  HYPEREVM_CHAIN_ID,
  ZERO_EX_ALLOWANCE_HOLDER,
  sameAddress,
} from "@/lib/zero-ex/constants";
import {
  asOnboardingError,
  OnboardingError,
  type OnboardingErrorCode,
} from "@/lib/zero-ex/errors";
import {
  assertEnvelopeMatchesWallet,
  assertExecutableEnvelopePolicy,
  assertFreshEnvelope,
  envelopeSettlerCandidates,
} from "@/lib/zero-ex/policy";
import type { ZeroExQuoteEnvelope } from "@/lib/zero-ex/schemas";

import type {
  ConfirmedTransaction,
  Eip1559FeeCap,
  WalletContext,
  WalletPort,
} from "./wallet";

export type AnalyticsStage = "quote" | "approval" | "swap" | "vault-deposit";
export type AnalyticsOutcome = "started" | "succeeded" | "failed";

export interface OnboardingAnalyticsEvent {
  stage: AnalyticsStage;
  outcome: AnalyticsOutcome;
  chainId: SupportedChainId;
  tokenKind: "erc20" | "native";
  errorCode?: OnboardingErrorCode;
}

export interface AnalyticsPort {
  track(event: OnboardingAnalyticsEvent): void;
}

export const noopAnalytics: AnalyticsPort = { track() {} };

export interface ApprovalResult {
  approvalSent: boolean;
  zeroResetSent: boolean;
}

export interface ConfirmedSwap {
  account: Address;
  transaction: ConfirmedTransaction;
  preSwapUsdcBalance: bigint;
  minimumUsdc: bigint;
}

export interface SubmittedSwap {
  account: Address;
  hash: Hash;
  preSwapUsdcBalance: bigint;
  minimumUsdc: bigint;
}

export interface VaultDepositPlan {
  account: Address;
  actualUsdcBalance: bigint;
  assets: bigint;
  cakeSharesPreview: bigint;
  source: "swap-output" | "existing-usdc";
}

export interface SwapOutput extends VaultDepositPlan {
  confirmedSwap: ConfirmedSwap;
  receivedUsdc: bigint;
  source: "swap-output";
}

export interface CompletedDeposit {
  transaction: ConfirmedTransaction;
  assets: bigint;
  previewedShares: bigint;
}

export interface SubmittedDeposit {
  account: Address;
  hash: Hash;
  assets: bigint;
  previewedShares: bigint;
}

function trackSafely(
  analytics: AnalyticsPort,
  event: OnboardingAnalyticsEvent,
): void {
  try {
    analytics.track(event);
  } catch {
    // Analytics must never block an approval, swap, or vault deposit.
  }
}

async function assertExpectedContext(
  wallet: WalletPort,
  expectedAccount: Address,
  expectedChainId: SupportedChainId,
): Promise<WalletContext> {
  const context = await wallet.getContext();
  if (context.chainId !== expectedChainId) {
    throw new OnboardingError(
      "WRONG_NETWORK",
      `Switch the wallet to HyperEVM chain ${expectedChainId}, then retry.`,
      { status: 409 },
    );
  }
  if (!context.account || !sameAddress(context.account, expectedAccount)) {
    throw new OnboardingError(
      "ACCOUNT_CHANGED",
      "The connected wallet account changed. Request a fresh quote.",
      { status: 409 },
    );
  }
  return context;
}

async function validateWalletAction(
  wallet: WalletPort,
  envelope: ZeroExQuoteEnvelope,
  token: SupportedSellToken,
  config: PublicOnboardingConfig,
  options: { allowAllowanceIssue: boolean; nowMs?: number },
): Promise<Address> {
  assertFreshEnvelope(envelope, options.nowMs);
  const context = await wallet.getContext();
  if (!context.account) {
    throw new OnboardingError(
      "ACCOUNT_CHANGED",
      "Connect the wallet that requested this quote.",
      { status: 409 },
    );
  }
  assertEnvelopeMatchesWallet(envelope, {
    chainId: context.chainId,
    account: context.account,
    sellToken: token.address,
    sellAmount: envelope.request.sellAmount,
    buyToken: config.canonicalUsdc.address,
  });
  if (
    !sameAddress(
      config.zeroExContracts.allowanceHolder,
      ZERO_EX_ALLOWANCE_HOLDER,
    )
  ) {
    throw new OnboardingError(
      "CONFIGURATION_ERROR",
      "The configured 0x AllowanceHolder does not match the audited HyperEVM deployment.",
    );
  }
  if (
    envelope.request.slippageBps < config.slippageBps.min ||
    envelope.request.slippageBps > config.slippageBps.max
  ) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "The quote slippage is outside the configured safety range.",
      { status: 409 },
    );
  }
  const settlers = await wallet.readGenuineSettlers(
    envelopeSettlerCandidates(envelope, token),
  );
  assertExecutableEnvelopePolicy(envelope, token, settlers, options);
  return context.account;
}

async function confirmApproval(
  wallet: WalletPort,
  token: Address,
  spender: Address,
  amount: bigint,
  account: Address,
  chainId: SupportedChainId,
): Promise<ConfirmedTransaction> {
  const hash = await wallet.sendApproval(token, spender, amount, account);
  const receipt = await wallet.waitForReceipt(hash);
  await assertExpectedContext(wallet, account, chainId);
  return receipt;
}

export async function ensureExactSwapAllowance(options: {
  wallet: WalletPort;
  envelope: ZeroExQuoteEnvelope;
  token: SupportedSellToken;
  config: PublicOnboardingConfig;
  analytics?: AnalyticsPort;
  nowMs?: number;
}): Promise<ApprovalResult> {
  const { wallet, envelope, token, config } = options;
  const analytics = options.analytics ?? noopAnalytics;
  if (token.kind === "native") {
    return { approvalSent: false, zeroResetSent: false };
  }

  const account = await validateWalletAction(wallet, envelope, token, config, {
    allowAllowanceIssue: true,
    nowMs: options.nowMs,
  });
  const spender =
    envelope.quote.issues.allowance?.spender ?? envelope.quote.allowanceTarget;
  if (!spender || !sameAddress(spender, ZERO_EX_ALLOWANCE_HOLDER)) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "The quote does not contain the audited AllowanceHolder spender.",
    );
  }

  const requiredAmount = BigInt(envelope.request.sellAmount);
  const current = await wallet.getAllowance(token.address, account, spender);
  if (current >= requiredAmount) {
    return { approvalSent: false, zeroResetSent: false };
  }

  trackSafely(analytics, {
    stage: "approval",
    outcome: "started",
    chainId: config.chainId,
    tokenKind: token.kind,
  });
  let zeroResetSent = false;
  try {
    if (current > 0n) {
      await confirmApproval(
        wallet,
        token.address,
        spender,
        0n,
        account,
        config.chainId,
      );
      zeroResetSent = true;
      assertFreshEnvelope(envelope, options.nowMs);
    }
    // This application never emits maxUint256 approvals. The spender receives
    // exactly the firm quote's sell amount.
    await confirmApproval(
      wallet,
      token.address,
      spender,
      requiredAmount,
      account,
      config.chainId,
    );
    const confirmedAllowance = await wallet.getAllowance(
      token.address,
      account,
      spender,
    );
    if (confirmedAllowance < requiredAmount) {
      throw new OnboardingError(
        "ALLOWANCE_CHANGED",
        "The confirmed allowance is still insufficient. Refresh state and retry.",
      );
    }
    trackSafely(analytics, {
      stage: "approval",
      outcome: "succeeded",
      chainId: config.chainId,
      tokenKind: token.kind,
    });
    return { approvalSent: true, zeroResetSent };
  } catch (error) {
    const onboardingError = asOnboardingError(error);
    trackSafely(analytics, {
      stage: "approval",
      outcome: "failed",
      chainId: config.chainId,
      tokenKind: token.kind,
      errorCode: onboardingError.code,
    });
    throw onboardingError;
  }
}

export function calculateNativeRequiredBalance(
  envelope: ZeroExQuoteEnvelope,
  configuredReserveWei: bigint,
  submittedFeeCapPerGas: bigint = BigInt(
    envelope.quote.transaction?.gasPrice ?? "0",
  ),
): bigint {
  if (!envelope.quote.transaction) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "Firm swap transaction is missing.",
    );
  }
  const transaction = envelope.quote.transaction;
  const estimatedGasCost = BigInt(transaction.gas) * submittedFeeCapPerGas;
  return BigInt(transaction.value) + estimatedGasCost + configuredReserveWei;
}

export async function submitSwapAndConfirm(options: {
  wallet: WalletPort;
  envelope: ZeroExQuoteEnvelope;
  token: SupportedSellToken;
  config: PublicOnboardingConfig;
  analytics?: AnalyticsPort;
  nowMs?: number;
  onSubmitted?: (submitted: SubmittedSwap) => void;
}): Promise<ConfirmedSwap> {
  const { wallet, envelope, token, config } = options;
  const analytics = options.analytics ?? noopAnalytics;
  const account = await validateWalletAction(wallet, envelope, token, config, {
    allowAllowanceIssue: false,
    nowMs: options.nowMs,
  });
  const transaction = envelope.quote.transaction;
  if (!transaction) {
    throw new OnboardingError(
      "INVALID_QUOTE",
      "Firm swap transaction is missing.",
    );
  }
  const feeCap: Eip1559FeeCap = await wallet.getEip1559FeeCap();
  if (
    feeCap.maxFeePerGas <= 0n ||
    feeCap.maxFeePerGas > 1_000_000_000_000_000n ||
    feeCap.maxPriorityFeePerGas < 0n ||
    feeCap.maxPriorityFeePerGas > feeCap.maxFeePerGas
  ) {
    throw new OnboardingError(
      "RPC_ERROR",
      "The wallet returned an invalid HyperEVM fee cap.",
      { status: 502 },
    );
  }

  if (token.kind === "erc20") {
    const allowance = await wallet.getAllowance(
      token.address,
      account,
      ZERO_EX_ALLOWANCE_HOLDER,
    );
    if (allowance < BigInt(envelope.request.sellAmount)) {
      throw new OnboardingError(
        "ALLOWANCE_CHANGED",
        "The token allowance changed. Approve the exact amount again.",
        { status: 409 },
      );
    }
  } else {
    const balance = await wallet.getNativeBalance(account);
    const required = calculateNativeRequiredBalance(
      envelope,
      BigInt(config.nativeGasReserveWei),
      feeCap.maxFeePerGas,
    );
    if (balance < required) {
      throw new OnboardingError(
        "INSUFFICIENT_GAS_RESERVE",
        "This HYPE amount would leave too little gas for the swap and CAKE deposit.",
        { status: 422 },
      );
    }
  }

  const preSwapUsdcBalance = await wallet.getTokenBalance(
    config.canonicalUsdc.address,
    account,
  );
  await assertExpectedContext(wallet, account, config.chainId);
  assertFreshEnvelope(envelope, options.nowMs);

  trackSafely(analytics, {
    stage: "swap",
    outcome: "started",
    chainId: config.chainId,
    tokenKind: token.kind,
  });
  try {
    const hash = await wallet.sendSwap(transaction, account, feeCap);
    const submitted: SubmittedSwap = {
      account,
      hash,
      preSwapUsdcBalance,
      minimumUsdc: BigInt(envelope.quote.minBuyAmount),
    };
    // Expose the hash before waiting so the UI can lock repeat submission and
    // recover from an RPC timeout without losing track of a broadcast swap.
    try {
      options.onSubmitted?.(submitted);
    } catch {
      // UI persistence must never change transaction semantics.
    }
    const confirmed = await confirmSubmittedSwap({
      wallet,
      submitted,
      chainId: config.chainId,
    });
    trackSafely(analytics, {
      stage: "swap",
      outcome: "succeeded",
      chainId: config.chainId,
      tokenKind: token.kind,
    });
    return confirmed;
  } catch (error) {
    const onboardingError = asOnboardingError(error);
    trackSafely(analytics, {
      stage: "swap",
      outcome: "failed",
      chainId: config.chainId,
      tokenKind: token.kind,
      errorCode: onboardingError.code,
    });
    throw onboardingError;
  }
}

export async function confirmSubmittedSwap(options: {
  wallet: WalletPort;
  submitted: SubmittedSwap;
  chainId?: SupportedChainId;
}): Promise<ConfirmedSwap> {
  const { wallet, submitted } = options;
  // A chain/account change before polling is recoverable: switch back and retry
  // this same hash. Once the receipt is observed, it remains confirmed even if
  // the injected wallet changes account while the poll is in flight.
  await assertExpectedContext(
    wallet,
    submitted.account,
    options.chainId ?? HYPEREVM_CHAIN_ID,
  );
  const transaction = await wallet.waitForReceipt(submitted.hash);
  if (transaction.replacementReason === "replaced") {
    throw new OnboardingError(
      "TRANSACTION_REPLACED",
      "The swap was replaced with different wallet instructions. Re-read balances before retrying.",
      { status: 409 },
    );
  }
  return {
    account: submitted.account,
    transaction,
    preSwapUsdcBalance: submitted.preSwapUsdcBalance,
    minimumUsdc: submitted.minimumUsdc,
  };
}

export async function readSwapOutputAndPreview(options: {
  wallet: WalletPort;
  confirmedSwap: ConfirmedSwap;
  config: PublicOnboardingConfig;
}): Promise<SwapOutput> {
  const { wallet, confirmedSwap, config } = options;
  await assertExpectedContext(wallet, confirmedSwap.account, config.chainId);
  const actualUsdcBalance = await wallet.getTokenBalance(
    config.canonicalUsdc.address,
    confirmedSwap.account,
  );
  if (actualUsdcBalance <= confirmedSwap.preSwapUsdcBalance) {
    throw new OnboardingError(
      "SWAP_OUTPUT_NOT_OBSERVED",
      "The swap confirmed, but new canonical USDC is not visible yet. Retry the balance check; do not repeat the swap.",
      { status: 409 },
    );
  }
  const receivedUsdc = actualUsdcBalance - confirmedSwap.preSwapUsdcBalance;
  if (receivedUsdc < confirmedSwap.minimumUsdc) {
    throw new OnboardingError(
      "SWAP_OUTPUT_NOT_OBSERVED",
      "The observed USDC balance change is below the protected minimum. Keep the USDC and review wallet activity before depositing.",
      { status: 409 },
    );
  }
  const cakeSharesPreview = await wallet.previewDeposit(
    config.cakeVault.address,
    receivedUsdc,
  );
  if (cakeSharesPreview <= 0n) {
    throw new OnboardingError(
      "DEPOSIT_FAILED",
      "The vault preview returned zero CAKE shares. Keep the USDC and retry the normal deposit later.",
      { status: 422 },
    );
  }
  return {
    account: confirmedSwap.account,
    confirmedSwap,
    actualUsdcBalance,
    assets: receivedUsdc,
    receivedUsdc,
    cakeSharesPreview,
    source: "swap-output",
  };
}

export async function readExistingUsdcAndPreview(options: {
  wallet: WalletPort;
  config: PublicOnboardingConfig;
  assets?: bigint;
}): Promise<VaultDepositPlan> {
  const { wallet, config } = options;
  const context = await wallet.getContext();
  if (context.chainId !== config.chainId) {
    throw new OnboardingError(
      "WRONG_NETWORK",
      `Switch the wallet to HyperEVM chain ${config.chainId} before depositing USDC.`,
      { status: 409 },
    );
  }
  if (!context.account) {
    throw new OnboardingError(
      "ACCOUNT_CHANGED",
      "Connect the wallet that owns the canonical USDC.",
      { status: 409 },
    );
  }
  const actualUsdcBalance = await wallet.getTokenBalance(
    config.canonicalUsdc.address,
    context.account,
  );
  const assets = options.assets ?? actualUsdcBalance;
  if (assets <= 0n || assets > actualUsdcBalance) {
    throw new OnboardingError(
      "INSUFFICIENT_BALANCE",
      "Choose a positive deposit amount no greater than the actual canonical USDC balance.",
      { status: 422 },
    );
  }
  const cakeSharesPreview = await wallet.previewDeposit(
    config.cakeVault.address,
    assets,
  );
  if (cakeSharesPreview <= 0n) {
    throw new OnboardingError(
      "DEPOSIT_FAILED",
      "The vault preview returned zero CAKE shares. Choose a larger amount or retry later.",
      { status: 422 },
    );
  }
  return {
    account: context.account,
    actualUsdcBalance,
    assets,
    cakeSharesPreview,
    source: "existing-usdc",
  };
}

export async function submitVaultDeposit(options: {
  wallet: WalletPort;
  output: VaultDepositPlan;
  config: PublicOnboardingConfig;
  tokenKind: "erc20" | "native";
  analytics?: AnalyticsPort;
  onSubmitted?: (submitted: SubmittedDeposit) => void;
}): Promise<CompletedDeposit> {
  const { wallet, output, config, tokenKind } = options;
  const analytics = options.analytics ?? noopAnalytics;
  const account = output.account;
  await assertExpectedContext(wallet, account, config.chainId);

  trackSafely(analytics, {
    stage: "vault-deposit",
    outcome: "started",
    chainId: config.chainId,
    tokenKind,
  });
  try {
    const currentBalance = await wallet.getTokenBalance(
      config.canonicalUsdc.address,
      account,
    );
    if (currentBalance < output.assets) {
      throw new OnboardingError(
        "INSUFFICIENT_BALANCE",
        "The USDC balance changed. Keep the remaining USDC and retry with the normal deposit flow.",
        { status: 409 },
      );
    }

    const previewedShares = await wallet.previewDeposit(
      config.cakeVault.address,
      output.assets,
    );
    if (previewedShares <= 0n) {
      throw new OnboardingError(
        "DEPOSIT_FAILED",
        "The vault preview returned zero CAKE shares. No approval or deposit was submitted.",
        { status: 422 },
      );
    }
    const allowance = await wallet.getAllowance(
      config.canonicalUsdc.address,
      account,
      config.cakeVault.address,
    );
    if (allowance < output.assets) {
      if (allowance > 0n) {
        await confirmApproval(
          wallet,
          config.canonicalUsdc.address,
          config.cakeVault.address,
          0n,
          account,
          config.chainId,
        );
      }
      await confirmApproval(
        wallet,
        config.canonicalUsdc.address,
        config.cakeVault.address,
        output.assets,
        account,
        config.chainId,
      );
      const confirmedAllowance = await wallet.getAllowance(
        config.canonicalUsdc.address,
        account,
        config.cakeVault.address,
      );
      if (confirmedAllowance < output.assets) {
        throw new OnboardingError(
          "ALLOWANCE_CHANGED",
          "The vault allowance did not confirm. Your USDC remains in the wallet.",
        );
      }
    }

    await assertExpectedContext(wallet, account, config.chainId);
    const hash = await wallet.sendDeposit(
      config.cakeVault.address,
      output.assets,
      account,
    );
    const submitted: SubmittedDeposit = {
      account,
      hash,
      assets: output.assets,
      previewedShares,
    };
    try {
      options.onSubmitted?.(submitted);
    } catch {
      // UI persistence must never change transaction semantics.
    }
    const completed = await confirmSubmittedDeposit({
      wallet,
      submitted,
      chainId: config.chainId,
    });
    trackSafely(analytics, {
      stage: "vault-deposit",
      outcome: "succeeded",
      chainId: config.chainId,
      tokenKind,
    });
    return completed;
  } catch (error) {
    const onboardingError = asOnboardingError(error);
    trackSafely(analytics, {
      stage: "vault-deposit",
      outcome: "failed",
      chainId: config.chainId,
      tokenKind,
      errorCode: onboardingError.code,
    });
    throw new OnboardingError(
      onboardingError.code === "TRANSACTION_REVERTED"
        ? "DEPOSIT_FAILED"
        : onboardingError.code,
      onboardingError.code === "TRANSACTION_REVERTED"
        ? "The vault deposit reverted. Your USDC remains in the wallet; retry the deposit without swapping again."
        : onboardingError.message,
      { cause: onboardingError, status: onboardingError.status },
    );
  }
}

export async function confirmSubmittedDeposit(options: {
  wallet: WalletPort;
  submitted: SubmittedDeposit;
  chainId?: SupportedChainId;
}): Promise<CompletedDeposit> {
  const { wallet, submitted } = options;
  await assertExpectedContext(
    wallet,
    submitted.account,
    options.chainId ?? HYPEREVM_CHAIN_ID,
  );
  const transaction = await wallet.waitForReceipt(submitted.hash);
  if (transaction.replacementReason === "replaced") {
    throw new OnboardingError(
      "TRANSACTION_REPLACED",
      "The deposit was replaced with different wallet instructions. Re-read canonical USDC before retrying.",
      { status: 409 },
    );
  }
  return {
    transaction,
    assets: submitted.assets,
    previewedShares: submitted.previewedShares,
  };
}

export function nativeSafeMaximum(
  balance: bigint,
  configuredReserveWei: bigint,
  estimatedGasCostWei: bigint,
): bigint | null {
  const protectedAmount = configuredReserveWei + estimatedGasCostWei;
  return balance > protectedAmount ? balance - protectedAmount : null;
}

export type TransactionHash = Hash;
