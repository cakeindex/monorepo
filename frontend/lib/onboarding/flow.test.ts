import { describe, expect, test } from "bun:test";
import { encodeFunctionData, type Address, type Hash, type Hex } from "viem";

import type {
  PublicOnboardingConfig,
  SupportedSellToken,
} from "@/lib/zero-ex/config";
import {
  HYPEREVM_CHAIN_ID,
  NATIVE_HYPE_ADDRESS,
  ZERO_EX_ALLOWANCE_HOLDER,
  ZERO_EX_SETTLER_REGISTRY,
  allowanceHolderAbi,
  settlerExecuteAbi,
} from "@/lib/zero-ex/constants";
import { OnboardingError } from "@/lib/zero-ex/errors";
import type {
  NormalizedTransaction,
  ZeroExQuoteEnvelope,
} from "@/lib/zero-ex/schemas";

import {
  calculateNativeRequiredBalance,
  confirmSubmittedDeposit,
  confirmSubmittedSwap,
  ensureExactSwapAllowance,
  nativeSafeMaximum,
  readExistingUsdcAndPreview,
  readSwapOutputAndPreview,
  submitSwapAndConfirm,
  submitVaultDeposit,
  type AnalyticsPort,
  type OnboardingAnalyticsEvent,
  type SubmittedDeposit,
  type SubmittedSwap,
} from "./flow";
import type { ConfirmedTransaction, WalletContext, WalletPort } from "./wallet";

const ACCOUNT = "0x1000000000000000000000000000000000000001" as Address;
const OTHER_ACCOUNT = "0x1000000000000000000000000000000000000002" as Address;
const SELL_TOKEN = "0x2000000000000000000000000000000000000002" as Address;
const USDC = "0x3000000000000000000000000000000000000003" as Address;
const VAULT = "0x4000000000000000000000000000000000000004" as Address;
const SETTLER = "0x5000000000000000000000000000000000000005" as Address;
const MALICIOUS = "0x6000000000000000000000000000000000000006" as Address;

const SELL_AMOUNT = 1_000_000_000_000_000_000n;
const MIN_BUY_AMOUNT = 900_000n;
const BUY_AMOUNT = 950_000n;
const ISSUED_AT = "2026-07-18T12:00:00.000Z";
const EXPIRES_AT = "2026-07-18T12:00:30.000Z";
const FRESH_NOW_MS = Date.parse(ISSUED_AT) + 1_000;

const ERC20_TOKEN: SupportedSellToken = {
  kind: "erc20",
  name: "Wrapped HYPE",
  symbol: "WHYPE",
  decimals: 18,
  address: SELL_TOKEN,
  minSellAmount: "1",
  maxSellAmount: "1000000000000000000000",
};

const NATIVE_TOKEN: SupportedSellToken = {
  kind: "native",
  symbol: "HYPE",
  decimals: 18,
  address: NATIVE_HYPE_ADDRESS,
  minSellAmount: "1",
  maxSellAmount: "1000000000000000000000",
};

const CONFIG: PublicOnboardingConfig = {
  chainId: HYPEREVM_CHAIN_ID,
  network: "mainnet",
  enabled: true,
  canonicalUsdc: { symbol: "USDC", decimals: 6, address: USDC },
  cakeVault: { symbol: "CAKE", decimals: 18, address: VAULT },
  sellTokens: [ERC20_TOKEN, NATIVE_TOKEN],
  quoteTtlSeconds: 30,
  nativeGasReserveWei: "10000000000000000",
  slippageBps: { min: 1, default: 50, max: 500 },
  zeroExContracts: {
    allowanceHolder: ZERO_EX_ALLOWANCE_HOLDER,
    settlerRegistry: ZERO_EX_SETTLER_REGISTRY,
  },
  capabilities: { crossChain: false, gasless: false },
};

interface PendingTransaction {
  kind: "approval" | "swap" | "deposit";
  confirm(): void;
}

interface SentApproval {
  token: Address;
  spender: Address;
  amount: bigint;
  account: Address;
}

class FakeWallet implements WalletPort {
  context: WalletContext = { account: ACCOUNT, chainId: HYPEREVM_CHAIN_ID };
  nativeBalance = 100n * 10n ** 18n;
  previewMultiplier = 2n;
  sentApprovals: SentApproval[] = [];
  sentSwaps: Array<{ transaction: NormalizedTransaction; account: Address }> =
    [];
  sentDeposits: Array<{
    vault: Address;
    assets: bigint;
    receiver: Address;
  }> = [];
  contextReads = 0;
  tokenBalanceReads = 0;
  previewReads = 0;
  nextReceiptError: unknown = null;
  nextReceiptReplacement: ConfirmedTransaction | null = null;
  afterReceipt: ((kind: PendingTransaction["kind"]) => void) | null = null;
  onSwapConfirmed: (() => void) | null = null;

  private hashCounter = 1n;
  private readonly pending = new Map<Hash, PendingTransaction>();
  private readonly tokenBalances = new Map<string, bigint>();
  private readonly allowances = new Map<string, bigint>();

  async connect(): Promise<WalletContext> {
    return this.getContext();
  }

  async getContext(): Promise<WalletContext> {
    this.contextReads += 1;
    return { ...this.context };
  }

  async switchToHyperEvm(): Promise<void> {
    this.context.chainId = HYPEREVM_CHAIN_ID;
  }

  async getNativeBalance(): Promise<bigint> {
    return this.nativeBalance;
  }

  async getEip1559FeeCap() {
    return { maxFeePerGas: 2n, maxPriorityFeePerGas: 0n };
  }

  async getTokenBalance(token: Address, account: Address): Promise<bigint> {
    this.tokenBalanceReads += 1;
    return this.tokenBalances.get(this.balanceKey(token, account)) ?? 0n;
  }

  setTokenBalance(token: Address, account: Address, amount: bigint): void {
    this.tokenBalances.set(this.balanceKey(token, account), amount);
  }

  async getAllowance(
    token: Address,
    owner: Address,
    spender: Address,
  ): Promise<bigint> {
    return this.allowances.get(this.allowanceKey(token, owner, spender)) ?? 0n;
  }

  setAllowance(
    token: Address,
    owner: Address,
    spender: Address,
    amount: bigint,
  ): void {
    this.allowances.set(this.allowanceKey(token, owner, spender), amount);
  }

  async sendApproval(
    token: Address,
    spender: Address,
    amount: bigint,
    account: Address,
  ): Promise<Hash> {
    this.sentApprovals.push({ token, spender, amount, account });
    return this.addPending("approval", () => {
      this.setAllowance(token, account, spender, amount);
    });
  }

  async sendSwap(
    transaction: NormalizedTransaction,
    account: Address,
  ): Promise<Hash> {
    this.sentSwaps.push({ transaction, account });
    return this.addPending("swap", () => this.onSwapConfirmed?.());
  }

  async previewDeposit(_vault: Address, assets: bigint): Promise<bigint> {
    this.previewReads += 1;
    return assets * this.previewMultiplier;
  }

  async sendDeposit(
    vault: Address,
    assets: bigint,
    receiver: Address,
  ): Promise<Hash> {
    this.sentDeposits.push({ vault, assets, receiver });
    return this.addPending("deposit", () => {});
  }

  async waitForReceipt(hash: Hash): Promise<ConfirmedTransaction> {
    const transaction = this.pending.get(hash);
    if (!transaction) throw new Error(`Unknown transaction ${hash}`);

    if (this.nextReceiptError !== null) {
      const error = this.nextReceiptError;
      this.nextReceiptError = null;
      throw error;
    }

    transaction.confirm();
    this.pending.delete(hash);
    this.afterReceipt?.(transaction.kind);

    if (this.nextReceiptReplacement) {
      const replacement = this.nextReceiptReplacement;
      this.nextReceiptReplacement = null;
      return replacement;
    }
    return { hash, replacementReason: null };
  }

  async readGenuineSettlers(): Promise<ReadonlySet<Address>> {
    return new Set([SETTLER]);
  }

  private addPending(
    kind: PendingTransaction["kind"],
    confirm: () => void,
  ): Hash {
    const hash = `0x${this.hashCounter.toString(16).padStart(64, "0")}` as Hash;
    this.hashCounter += 1n;
    this.pending.set(hash, { kind, confirm });
    return hash;
  }

  private balanceKey(token: Address, account: Address): string {
    return `${token.toLowerCase()}:${account.toLowerCase()}`;
  }

  private allowanceKey(
    token: Address,
    owner: Address,
    spender: Address,
  ): string {
    return `${token.toLowerCase()}:${owner.toLowerCase()}:${spender.toLowerCase()}`;
  }
}

function allowanceHolderCalldata(options?: {
  sellToken?: Address;
  sellAmount?: bigint;
  operator?: Address;
  target?: Address;
  data?: Hex;
}): Hex {
  return encodeFunctionData({
    abi: allowanceHolderAbi,
    functionName: "exec",
    args: [
      options?.operator ?? SETTLER,
      options?.sellToken ?? SELL_TOKEN,
      options?.sellAmount ?? SELL_AMOUNT,
      options?.target ?? SETTLER,
      options?.data ?? settlerCalldata(),
    ],
  });
}

function settlerCalldata(options?: {
  recipient?: Address;
  buyToken?: Address;
  minAmountOut?: bigint;
}): Hex {
  return encodeFunctionData({
    abi: settlerExecuteAbi,
    functionName: "execute",
    args: [
      {
        recipient: options?.recipient ?? ACCOUNT,
        buyToken: options?.buyToken ?? USDC,
        minAmountOut: options?.minAmountOut ?? MIN_BUY_AMOUNT,
      },
      [],
      `0x${"00".repeat(32)}`,
    ],
  });
}

function quoteEnvelope(
  token: SupportedSellToken = ERC20_TOKEN,
  options: { allowanceIssue?: boolean; expiresAt?: string } = {},
): ZeroExQuoteEnvelope {
  const isNative = token.kind === "native";
  const sellAmount = SELL_AMOUNT.toString();
  return {
    kind: "quote",
    issuedAt: ISSUED_AT,
    expiresAt: options.expiresAt ?? EXPIRES_AT,
    expiryBasis: "local-staleness-window",
    request: {
      chainId: HYPEREVM_CHAIN_ID,
      taker: ACCOUNT,
      recipient: ACCOUNT,
      sellToken: token.address,
      buyToken: USDC,
      sellAmount,
      slippageBps: 50,
    },
    quote: {
      allowanceTarget: isNative ? null : ZERO_EX_ALLOWANCE_HOLDER,
      blockNumber: "12345",
      buyAmount: BUY_AMOUNT.toString(),
      minBuyAmount: MIN_BUY_AMOUNT.toString(),
      sellAmount,
      buyToken: USDC,
      sellToken: token.address,
      fees: { integrator: [], zeroEx: null, gas: null },
      issues: {
        allowance:
          !isNative && options.allowanceIssue
            ? { actual: "0", spender: ZERO_EX_ALLOWANCE_HOLDER }
            : null,
        balance: null,
        simulationIncomplete: false,
        invalidSourcesPassed: [],
      },
      route: {
        fills: [
          {
            from: token.address,
            to: USDC,
            source: "HyperSwap",
            proportionBps: "10000",
          },
        ],
        tokens: [
          { address: token.address, symbol: token.symbol },
          { address: USDC, symbol: "USDC" },
        ],
      },
      tokenMetadata: {
        buyToken: {
          buyTaxBps: "0",
          sellTaxBps: null,
          transferTaxBps: null,
        },
        sellToken: {
          buyTaxBps: null,
          sellTaxBps: "0",
          transferTaxBps: null,
        },
      },
      totalNetworkFee: "200000",
      estimatedGas: "100000",
      gasPrice: "2",
      transaction: {
        to: isNative ? SETTLER : ZERO_EX_ALLOWANCE_HOLDER,
        data: isNative ? settlerCalldata() : allowanceHolderCalldata(),
        gas: "100000",
        gasPrice: "2",
        value: isNative ? sellAmount : "0",
      },
      zid: "0xabc123",
    },
    priceImpact: {
      status: "unavailable",
      reason: "0x Swap API v2 does not provide a price-impact estimate",
    },
  };
}

function withQuote(
  envelope: ZeroExQuoteEnvelope,
  quote: Partial<ZeroExQuoteEnvelope["quote"]>,
): ZeroExQuoteEnvelope {
  return { ...envelope, quote: { ...envelope.quote, ...quote } };
}

function analyticsRecorder(): {
  analytics: AnalyticsPort;
  events: OnboardingAnalyticsEvent[];
} {
  const events: OnboardingAnalyticsEvent[] = [];
  return { analytics: { track: (event) => events.push(event) }, events };
}

async function expectCode(
  promise: Promise<unknown>,
  code: OnboardingError["code"],
): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code });
}

describe("0x onboarding wallet-independent flow", () => {
  describe("ERC20 allowance", () => {
    test("approves the exact sell amount only to the quote's audited AllowanceHolder", async () => {
      const wallet = new FakeWallet();
      // A firm quote can omit issues.allowance after a race; allowanceTarget is
      // still the only permitted fallback spender.
      const envelope = quoteEnvelope(ERC20_TOKEN);

      const result = await ensureExactSwapAllowance({
        wallet,
        envelope,
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });

      expect(result).toEqual({ approvalSent: true, zeroResetSent: false });
      expect(wallet.sentApprovals).toEqual([
        {
          token: SELL_TOKEN,
          spender: ZERO_EX_ALLOWANCE_HOLDER,
          amount: SELL_AMOUNT,
          account: ACCOUNT,
        },
      ]);
      expect(
        await wallet.getAllowance(
          SELL_TOKEN,
          ACCOUNT,
          ZERO_EX_ALLOWANCE_HOLDER,
        ),
      ).toBe(SELL_AMOUNT);
      expect(wallet.sentApprovals[0]?.spender).not.toBe(SETTLER);
    });

    test("uses zero-first approval when a nonzero allowance is insufficient", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(SELL_TOKEN, ACCOUNT, ZERO_EX_ALLOWANCE_HOLDER, 7n);

      const result = await ensureExactSwapAllowance({
        wallet,
        envelope: quoteEnvelope(ERC20_TOKEN, { allowanceIssue: true }),
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });

      expect(result).toEqual({ approvalSent: true, zeroResetSent: true });
      expect(wallet.sentApprovals.map(({ amount }) => amount)).toEqual([
        0n,
        SELL_AMOUNT,
      ]);
      expect(
        wallet.sentApprovals.every(
          ({ spender }) => spender === ZERO_EX_ALLOWANCE_HOLDER,
        ),
      ).toBe(true);
    });

    test("detects an allowance race after the approval receipt", async () => {
      const wallet = new FakeWallet();
      wallet.afterReceipt = (kind) => {
        if (kind === "approval") {
          wallet.setAllowance(
            SELL_TOKEN,
            ACCOUNT,
            ZERO_EX_ALLOWANCE_HOLDER,
            0n,
          );
        }
      };

      await expectCode(
        ensureExactSwapAllowance({
          wallet,
          envelope: quoteEnvelope(ERC20_TOKEN, { allowanceIssue: true }),
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "ALLOWANCE_CHANGED",
      );
      expect(wallet.sentApprovals).toHaveLength(1);
    });
  });

  describe("native HYPE safety", () => {
    test("never requests approval and protects the configured gas reserve", async () => {
      const wallet = new FakeWallet();
      const envelope = quoteEnvelope(NATIVE_TOKEN);

      expect(
        await ensureExactSwapAllowance({
          wallet,
          envelope,
          token: NATIVE_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
      ).toEqual({ approvalSent: false, zeroResetSent: false });
      expect(wallet.sentApprovals).toHaveLength(0);

      const required = calculateNativeRequiredBalance(
        envelope,
        BigInt(CONFIG.nativeGasReserveWei),
      );
      expect(required).toBe(
        SELL_AMOUNT + 100_000n * 2n + BigInt(CONFIG.nativeGasReserveWei),
      );
      wallet.nativeBalance = required - 1n;
      await expectCode(
        submitSwapAndConfirm({
          wallet,
          envelope,
          token: NATIVE_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "INSUFFICIENT_GAS_RESERVE",
      );
      expect(wallet.sentSwaps).toHaveLength(0);

      wallet.nativeBalance = required;
      const confirmed = await submitSwapAndConfirm({
        wallet,
        envelope,
        token: NATIVE_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });
      expect(confirmed.account).toBe(ACCOUNT);
      expect(wallet.sentSwaps).toHaveLength(1);
      expect(wallet.sentSwaps[0]?.transaction.value).toBe(
        SELL_AMOUNT.toString(),
      );
      expect(wallet.sentApprovals).toHaveLength(0);
    });

    test("computes a safe maximum only when gas and reserve remain", () => {
      expect(nativeSafeMaximum(1_000n, 100n, 300n)).toBe(600n);
      expect(nativeSafeMaximum(400n, 100n, 300n)).toBeNull();
      expect(nativeSafeMaximum(399n, 100n, 300n)).toBeNull();
    });
  });

  describe("firm quote validation", () => {
    test("rejects a stale quote before reading or submitting wallet state", async () => {
      const wallet = new FakeWallet();
      const stale = quoteEnvelope();

      await expectCode(
        ensureExactSwapAllowance({
          wallet,
          envelope: stale,
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: Date.parse(EXPIRES_AT),
        }),
        "QUOTE_EXPIRED",
      );
      expect(wallet.contextReads).toBe(0);
      expect(wallet.sentApprovals).toHaveLength(0);
    });

    test("rejects malicious approval spenders and never sends approval", async () => {
      const wallet = new FakeWallet();
      const envelope = quoteEnvelope(ERC20_TOKEN, { allowanceIssue: true });
      const malicious = withQuote(envelope, {
        issues: {
          ...envelope.quote.issues,
          allowance: { actual: "0", spender: MALICIOUS },
        },
      });

      await expectCode(
        ensureExactSwapAllowance({
          wallet,
          envelope: malicious,
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "INVALID_QUOTE",
      );
      expect(wallet.sentApprovals).toHaveLength(0);
    });

    test("rejects AllowanceHolder calldata that delegates to an unregistered target", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      const envelope = quoteEnvelope();
      const transaction = envelope.quote.transaction!;
      const malicious = withQuote(envelope, {
        transaction: {
          ...transaction,
          data: allowanceHolderCalldata({ target: MALICIOUS }),
        },
      });

      await expectCode(
        submitSwapAndConfirm({
          wallet,
          envelope: malicious,
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "INVALID_QUOTE",
      );
      expect(wallet.sentSwaps).toHaveLength(0);
    });

    test("rejects malformed firm quote fields before submission", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      const envelope = quoteEnvelope();
      const malformed = withQuote(envelope, {
        buyToken: MALICIOUS,
        transaction: null,
      });

      await expectCode(
        submitSwapAndConfirm({
          wallet,
          envelope: malformed,
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "INVALID_QUOTE",
      );
      expect(wallet.sentSwaps).toHaveLength(0);
    });
  });

  describe("swap confirmation and observed output", () => {
    test("confirms the swap, re-reads actual USDC delta, and previews CAKE shares", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      wallet.setTokenBalance(USDC, ACCOUNT, 10_000n);
      wallet.onSwapConfirmed = () => {
        wallet.setTokenBalance(USDC, ACCOUNT, 10_000n + BUY_AMOUNT);
      };

      const confirmedSwap = await submitSwapAndConfirm({
        wallet,
        envelope: quoteEnvelope(),
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });
      const output = await readSwapOutputAndPreview({
        wallet,
        confirmedSwap,
        config: CONFIG,
      });

      expect(confirmedSwap.preSwapUsdcBalance).toBe(10_000n);
      expect(confirmedSwap.minimumUsdc).toBe(MIN_BUY_AMOUNT);
      expect(output.actualUsdcBalance).toBe(10_000n + BUY_AMOUNT);
      expect(output.receivedUsdc).toBe(BUY_AMOUNT);
      expect(output.cakeSharesPreview).toBe(BUY_AMOUNT * 2n);
      expect(wallet.sentSwaps).toHaveLength(1);
    });

    test("reports a reverted/slippage-failed swap without enabling deposit", async () => {
      const revertedWallet = new FakeWallet();
      revertedWallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      revertedWallet.nextReceiptError = new OnboardingError(
        "TRANSACTION_REVERTED",
        "Swap reverted at the protected minimum.",
      );

      await expectCode(
        submitSwapAndConfirm({
          wallet: revertedWallet,
          envelope: quoteEnvelope(),
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "TRANSACTION_REVERTED",
      );

      const shortOutputWallet = new FakeWallet();
      shortOutputWallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      shortOutputWallet.onSwapConfirmed = () => {
        shortOutputWallet.setTokenBalance(USDC, ACCOUNT, MIN_BUY_AMOUNT - 1n);
      };
      const confirmed = await submitSwapAndConfirm({
        wallet: shortOutputWallet,
        envelope: quoteEnvelope(),
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });
      await expectCode(
        readSwapOutputAndPreview({
          wallet: shortOutputWallet,
          confirmedSwap: confirmed,
          config: CONFIG,
        }),
        "SWAP_OUTPUT_NOT_OBSERVED",
      );
      expect(shortOutputWallet.sentDeposits).toHaveLength(0);
      expect(shortOutputWallet.previewReads).toBe(0);
    });

    test("recovers swap-only completion by retrying the balance read, not the swap", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      const confirmedSwap = await submitSwapAndConfirm({
        wallet,
        envelope: quoteEnvelope(),
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });

      await expectCode(
        readSwapOutputAndPreview({ wallet, confirmedSwap, config: CONFIG }),
        "SWAP_OUTPUT_NOT_OBSERVED",
      );
      wallet.setTokenBalance(USDC, ACCOUNT, BUY_AMOUNT);
      const output = await readSwapOutputAndPreview({
        wallet,
        confirmedSwap,
        config: CONFIG,
      });

      expect(output.receivedUsdc).toBe(BUY_AMOUNT);
      expect(wallet.sentSwaps).toHaveLength(1);
      expect(wallet.sentDeposits).toHaveLength(0);
    });

    test("exposes a submitted swap hash before an RPC timeout and confirms that same hash", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      wallet.nextReceiptError = new OnboardingError(
        "RPC_ERROR",
        "Receipt RPC timed out.",
      );
      const submissions: SubmittedSwap[] = [];

      await expectCode(
        submitSwapAndConfirm({
          wallet,
          envelope: quoteEnvelope(),
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
          onSubmitted: (value) => {
            submissions.push(value);
          },
        }),
        "RPC_ERROR",
      );
      const submitted = submissions[0];
      if (!submitted) throw new Error("Expected submitted swap recovery state");
      const confirmed = await confirmSubmittedSwap({ wallet, submitted });

      expect(confirmed.transaction.hash).toBe(submitted.hash);
      expect(wallet.sentSwaps).toHaveLength(1);
    });

    test("follows a successfully repriced transaction hash", async () => {
      const wallet = new FakeWallet();
      const replacementHash = `0x${"f".repeat(64)}` as Hash;
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      wallet.nextReceiptReplacement = {
        hash: replacementHash,
        replacementReason: "repriced",
      };

      const confirmed = await submitSwapAndConfirm({
        wallet,
        envelope: quoteEnvelope(),
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });

      expect(confirmed.transaction).toEqual({
        hash: replacementHash,
        replacementReason: "repriced",
      });
    });

    test("does not treat a different replacement transaction as swap success", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      wallet.nextReceiptReplacement = {
        hash: `0x${"e".repeat(64)}` as Hash,
        replacementReason: "replaced",
      };

      await expectCode(
        submitSwapAndConfirm({
          wallet,
          envelope: quoteEnvelope(),
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "TRANSACTION_REPLACED",
      );
    });
  });

  describe("recoverable vault deposit", () => {
    test("retains USDC after deposit failure and retries deposit without another swap", async () => {
      const wallet = new FakeWallet();
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );
      wallet.onSwapConfirmed = () => {
        wallet.setTokenBalance(USDC, ACCOUNT, BUY_AMOUNT);
      };
      const confirmedSwap = await submitSwapAndConfirm({
        wallet,
        envelope: quoteEnvelope(),
        token: ERC20_TOKEN,
        config: CONFIG,
        nowMs: FRESH_NOW_MS,
      });
      const output = await readSwapOutputAndPreview({
        wallet,
        confirmedSwap,
        config: CONFIG,
      });
      wallet.setAllowance(USDC, ACCOUNT, VAULT, output.receivedUsdc);
      wallet.nextReceiptError = new OnboardingError(
        "TRANSACTION_REVERTED",
        "Vault deposit reverted.",
      );

      await expectCode(
        submitVaultDeposit({
          wallet,
          output,
          config: CONFIG,
          tokenKind: "erc20",
        }),
        "DEPOSIT_FAILED",
      );
      expect(await wallet.getTokenBalance(USDC, ACCOUNT)).toBe(BUY_AMOUNT);
      expect(wallet.sentSwaps).toHaveLength(1);

      const completed = await submitVaultDeposit({
        wallet,
        output,
        config: CONFIG,
        tokenKind: "erc20",
      });
      expect(completed.assets).toBe(BUY_AMOUNT);
      expect(completed.previewedShares).toBe(BUY_AMOUNT * 2n);
      expect(wallet.sentDeposits).toHaveLength(2);
      expect(wallet.sentSwaps).toHaveLength(1);
    });

    test("previews and deposits a user-selected existing-USDC amount while swaps are disabled", async () => {
      const wallet = new FakeWallet();
      wallet.setTokenBalance(USDC, ACCOUNT, 5_000_000n);
      const disabledConfig = { ...CONFIG, enabled: false };
      const plan = await readExistingUsdcAndPreview({
        wallet,
        config: disabledConfig,
        assets: 2_000_000n,
      });

      expect(plan).toMatchObject({
        account: ACCOUNT,
        actualUsdcBalance: 5_000_000n,
        assets: 2_000_000n,
        cakeSharesPreview: 4_000_000n,
        source: "existing-usdc",
      });
      const completed = await submitVaultDeposit({
        wallet,
        output: plan,
        config: disabledConfig,
        tokenKind: "erc20",
      });
      expect(completed.assets).toBe(2_000_000n);
      expect(wallet.sentSwaps).toHaveLength(0);
      expect(wallet.sentDeposits).toHaveLength(1);
    });

    test("uses chain 998 for the isolated testnet direct-deposit flow", async () => {
      const wallet = new FakeWallet();
      wallet.context.chainId = 998;
      wallet.setTokenBalance(USDC, ACCOUNT, 3_000_000n);
      const testnetConfig: PublicOnboardingConfig = {
        ...CONFIG,
        chainId: 998,
        network: "testnet",
        enabled: false,
      };

      const plan = await readExistingUsdcAndPreview({
        wallet,
        config: testnetConfig,
        assets: 1_000_000n,
      });
      const completed = await submitVaultDeposit({
        wallet,
        output: plan,
        config: testnetConfig,
        tokenKind: "erc20",
      });

      expect(completed.assets).toBe(1_000_000n);
      expect(wallet.sentSwaps).toHaveLength(0);
      expect(wallet.sentDeposits).toHaveLength(1);
    });

    test("rejects a zero-share preview before approval or deposit", async () => {
      const wallet = new FakeWallet();
      wallet.setTokenBalance(USDC, ACCOUNT, 1_000_000n);
      wallet.previewMultiplier = 0n;

      await expectCode(
        readExistingUsdcAndPreview({
          wallet,
          config: CONFIG,
          assets: 1_000_000n,
        }),
        "DEPOSIT_FAILED",
      );
      expect(wallet.sentApprovals).toHaveLength(0);
      expect(wallet.sentDeposits).toHaveLength(0);
    });

    test("exposes a submitted deposit hash before an RPC timeout and confirms that same hash", async () => {
      const wallet = new FakeWallet();
      wallet.setTokenBalance(USDC, ACCOUNT, 2_000_000n);
      wallet.setAllowance(USDC, ACCOUNT, VAULT, 2_000_000n);
      const plan = await readExistingUsdcAndPreview({
        wallet,
        config: CONFIG,
        assets: 2_000_000n,
      });
      wallet.nextReceiptError = new OnboardingError(
        "RPC_ERROR",
        "Receipt RPC timed out.",
      );
      const submissions: SubmittedDeposit[] = [];

      await expectCode(
        submitVaultDeposit({
          wallet,
          output: plan,
          config: CONFIG,
          tokenKind: "erc20",
          onSubmitted: (value) => {
            submissions.push(value);
          },
        }),
        "RPC_ERROR",
      );
      const submitted = submissions[0];
      if (!submitted)
        throw new Error("Expected submitted deposit recovery state");
      const completed = await confirmSubmittedDeposit({ wallet, submitted });

      expect(completed.transaction.hash).toBe(submitted.hash);
      expect(wallet.sentDeposits).toHaveLength(1);
    });
  });

  describe("wallet context changes", () => {
    test("blocks the wrong network before sending a transaction", async () => {
      const wallet = new FakeWallet();
      wallet.context.chainId = 1;
      wallet.setAllowance(
        SELL_TOKEN,
        ACCOUNT,
        ZERO_EX_ALLOWANCE_HOLDER,
        SELL_AMOUNT,
      );

      await expectCode(
        submitSwapAndConfirm({
          wallet,
          envelope: quoteEnvelope(),
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        }),
        "WRONG_NETWORK",
      );
      expect(wallet.sentSwaps).toHaveLength(0);
    });

    test("retains confirmed swap state across account and chain changes", async () => {
      for (const changedContext of [
        { account: OTHER_ACCOUNT, chainId: HYPEREVM_CHAIN_ID },
        { account: ACCOUNT, chainId: 1 },
      ] satisfies WalletContext[]) {
        const wallet = new FakeWallet();
        wallet.setAllowance(
          SELL_TOKEN,
          ACCOUNT,
          ZERO_EX_ALLOWANCE_HOLDER,
          SELL_AMOUNT,
        );
        wallet.afterReceipt = (kind) => {
          if (kind === "swap") wallet.context = changedContext;
        };

        const confirmed = await submitSwapAndConfirm({
          wallet,
          envelope: quoteEnvelope(),
          token: ERC20_TOKEN,
          config: CONFIG,
          nowMs: FRESH_NOW_MS,
        });
        await expectCode(
          readSwapOutputAndPreview({
            wallet,
            confirmedSwap: confirmed,
            config: CONFIG,
          }),
          changedContext.account === OTHER_ACCOUNT
            ? "ACCOUNT_CHANGED"
            : "WRONG_NETWORK",
        );
        expect(wallet.sentSwaps).toHaveLength(1);
        expect(wallet.sentDeposits).toHaveLength(0);
      }
    });
  });

  test("analytics events expose only privacy-minimized stage metadata", async () => {
    const wallet = new FakeWallet();
    const { analytics, events } = analyticsRecorder();

    await ensureExactSwapAllowance({
      wallet,
      envelope: quoteEnvelope(ERC20_TOKEN, { allowanceIssue: true }),
      token: ERC20_TOKEN,
      config: CONFIG,
      analytics,
      nowMs: FRESH_NOW_MS,
    });
    wallet.onSwapConfirmed = () => {
      wallet.setTokenBalance(USDC, ACCOUNT, BUY_AMOUNT);
    };
    const confirmedSwap = await submitSwapAndConfirm({
      wallet,
      envelope: quoteEnvelope(),
      token: ERC20_TOKEN,
      config: CONFIG,
      analytics,
      nowMs: FRESH_NOW_MS,
    });
    const output = await readSwapOutputAndPreview({
      wallet,
      confirmedSwap,
      config: CONFIG,
    });
    wallet.setAllowance(USDC, ACCOUNT, VAULT, output.receivedUsdc);
    await submitVaultDeposit({
      wallet,
      output,
      config: CONFIG,
      tokenKind: "erc20",
      analytics,
    });

    expect(events).toEqual([
      {
        stage: "approval",
        outcome: "started",
        chainId: HYPEREVM_CHAIN_ID,
        tokenKind: "erc20",
      },
      {
        stage: "approval",
        outcome: "succeeded",
        chainId: HYPEREVM_CHAIN_ID,
        tokenKind: "erc20",
      },
      {
        stage: "swap",
        outcome: "started",
        chainId: HYPEREVM_CHAIN_ID,
        tokenKind: "erc20",
      },
      {
        stage: "swap",
        outcome: "succeeded",
        chainId: HYPEREVM_CHAIN_ID,
        tokenKind: "erc20",
      },
      {
        stage: "vault-deposit",
        outcome: "started",
        chainId: HYPEREVM_CHAIN_ID,
        tokenKind: "erc20",
      },
      {
        stage: "vault-deposit",
        outcome: "succeeded",
        chainId: HYPEREVM_CHAIN_ID,
        tokenKind: "erc20",
      },
    ]);
    const serialized = JSON.stringify(events).toLowerCase();
    for (const sensitiveValue of [
      ACCOUNT,
      SELL_AMOUNT.toString(),
      BUY_AMOUNT.toString(),
      "api-key",
      "calldata",
      "transactionhash",
    ]) {
      expect(serialized).not.toContain(sensitiveValue.toLowerCase());
    }
    expect(events.every((event) => Object.keys(event).length === 4)).toBe(true);
  });
});
