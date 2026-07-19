import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  AmountInputError,
  divideRoundingUp,
  formatExactTokenAmount,
  formatOwnership,
  formatTokenAmount,
  maximumInput,
  minimumOutput,
  parseTokenAmount,
} from "../amounts";
import {
  TransactionCoordinator,
  type PendingSubmissionInput,
} from "../coordinator";
import { FlowError } from "../errors";
import type {
  Address,
  AllowanceRequirement,
  ApprovalSimulationProof,
  AtomicQuote,
  BlockReference,
  CanonicalReceipt,
  DeploymentConfig,
  DeploymentVerification,
  ExpectedEffect,
  GasQuote,
  Hash,
  HistoryPage,
  PositionGateway,
  PositionSnapshot,
  PreparedCall,
  ProtocolVerification,
  RiskAcknowledgement,
  SettlementRequest,
  SimulationProof,
  TransactionProgress,
  TransactionReplacement,
  VaultCapabilities,
  VaultIntent,
  VaultQuote,
} from "../model";
import { createBrowserResumeStore } from "../resume-store";
import {
  validateDeploymentConfig,
  validateHistoryPage,
  validateReview,
} from "../validation";

const ACCOUNT = "0x1111111111111111111111111111111111111111" as Address;
const VAULT = "0x2222222222222222222222222222222222222222" as Address;
const ASSET = "0x3333333333333333333333333333333333333333" as Address;
const SHARE = "0x4444444444444444444444444444444444444444" as Address;
const REWARD = "0x5555555555555555555555555555555555555555" as Address;
const REWARDS = "0x6666666666666666666666666666666666666666" as Address;
const ROUTER = "0x7777777777777777777777777777777777777777" as Address;
const HASH_A = `0x${"a".repeat(64)}` as Hash;
const HASH_B = `0x${"b".repeat(64)}` as Hash;
const BLOCK_HASH = `0x${"c".repeat(64)}` as Hash;
const FINGERPRINT = `0x${"d".repeat(64)}` as Hash;
const CALL_FINGERPRINT = `0x${"e".repeat(64)}` as Hash;

const config: DeploymentConfig = {
  id: "hyper-evm-main",
  chainId: 999,
  chainName: "HyperEVM",
  vaultAddress: VAULT,
  asset: { address: ASSET, symbol: "USDC", decimals: 6 },
  share: { address: SHARE, symbol: "CAKE", decimals: 18 },
  reward: { address: REWARD, symbol: "HYPE", decimals: 18 },
  rewardsAddress: REWARDS,
  vaultCallTargets: [VAULT, ROUTER],
  nativeTokenSymbol: "HYPE",
  nativeTokenDecimals: 18,
  explorerBaseUrl: "https://explorer.example",
  finalityConfirmations: 2,
  minimumDeadlineSeconds: 60,
  maximumDeadlineSeconds: 3_600,
};

function block(number = 100n, timestamp = 1_000n): BlockReference {
  return { number, timestamp, hash: BLOCK_HASH };
}

function gas(): GasQuote {
  return {
    gasUnits: 50_000n,
    maxFeePerGas: 2n,
    maxCost: 100_000n,
    observedAt: block(),
  };
}

function position(overrides: Partial<PositionSnapshot> = {}): PositionSnapshot {
  return {
    deploymentId: config.id,
    account: ACCOUNT,
    observedAt: block(),
    cakeBalance: 10n * 10n ** 18n,
    cakeAssetValue: 12_000_000n,
    totalCakeSupply: 100n * 10n ** 18n,
    walletAssetBalance: 25_000_000n,
    nativeGasBalance: 10n ** 18n,
    claimableReward: 2n * 10n ** 18n,
    rewardCheckpoint: {
      id: "checkpoint-10",
      label: "Epoch 10",
      observedAt: block(),
    },
    ...overrides,
  };
}

function quote(overrides: Partial<AtomicQuote> = {}): AtomicQuote {
  return {
    id: "quote-1",
    deploymentId: config.id,
    account: ACCOUNT,
    observedAt: block(),
    expiresAt: 1_800n,
    fee: { kind: "included-unitemized", explanation: "Included in preview" },
    gas: gas(),
    protection: {
      kind: "enforced",
      slippageBps: 50,
      deadline: 1_900n,
      target: VAULT,
      limit: { kind: "minimum-output", amount: 995n * 10n ** 15n },
    },
    fingerprint: FINGERPRINT,
    execution: "atomic",
    action: "deposit",
    assetsIn: 1_000_000n,
    expectedSharesOut: 10n ** 18n,
    maximumAssets: 20_000_000n,
    ...overrides,
  } as AtomicQuote;
}

function asyncDepositQuote(): VaultQuote {
  return {
    id: "request-quote-1",
    deploymentId: config.id,
    account: ACCOUNT,
    observedAt: block(),
    expiresAt: 1_800n,
    fee: { kind: "included-unitemized", explanation: "Included in preview" },
    gas: gas(),
    protection: {
      kind: "enforced",
      slippageBps: 50,
      deadline: 1_900n,
      target: VAULT,
      limit: { kind: "minimum-output", amount: 995n * 10n ** 15n },
    },
    fingerprint: FINGERPRINT,
    execution: "erc7540-request",
    action: "deposit",
    requestedAssets: 1_000_000n,
    indicativeShares: 10n ** 18n,
    requestMaximum: 20_000_000n,
  };
}

function intent(overrides: Partial<VaultIntent> = {}): VaultIntent {
  return {
    action: "deposit",
    amount: 1_000_000n,
    account: ACCOUNT,
    receiver: ACCOUNT,
    owner: ACCOUNT,
    controller: ACCOUNT,
    ...overrides,
  };
}

function acknowledgement(): RiskAcknowledgement {
  return {
    termsVersion: "cake-transaction-risk-v1",
    quoteFingerprint: FINGERPRINT,
    acceptedAt: 1_000n,
  };
}

function depositEffect(
  eventSender: Address = ACCOUNT,
): Extract<ExpectedEffect, { kind: "position-updated" }> {
  return {
    kind: "position-updated",
    account: ACCOUNT,
    eventSender,
    action: "deposit",
    receiver: ACCOUNT,
    assetsIn: 1_000_000n,
    minimumSharesOut: 995n * 10n ** 15n,
  };
}

function rewardEffect(): Extract<
  ExpectedEffect,
  { kind: "reward-checkpoint-advanced" }
> {
  return {
    kind: "reward-checkpoint-advanced",
    account: ACCOUNT,
    previousCheckpointId: "checkpoint-10",
    receiver: ACCOUNT,
    rewardToken: REWARD,
    claimableAmount: 2n * 10n ** 18n,
  };
}

function settlementEffect(): Extract<ExpectedEffect, { kind: "request-claimed" }> {
  return {
    kind: "request-claimed",
    account: ACCOUNT,
    eventSender: ACCOUNT,
    direction: "deposit",
    operation: "deposit",
    controller: ACCOUNT,
    receiver: ACCOUNT,
    assets: 1_000_000n,
    shares: 10n ** 18n,
  };
}

describe("strict token amount handling", () => {
  test("parses exact token precision without floating point", () => {
    assert.equal(parseTokenAmount("12.345678", 6), 12_345_678n);
    assert.equal(parseTokenAmount("0.000001", 6), 1n);
    assert.equal(formatTokenAmount(12_345_678n, 6), "12.345678");
    assert.equal(formatExactTokenAmount(1n, 18), "0.000000000000000001");
  });

  test("rejects silent rounding, exponent notation, negative, and zero", () => {
    for (const [input, code] of [
      ["1.0000001", "too-many-decimals"],
      ["1e6", "invalid-format"],
      ["-1", "invalid-format"],
      ["0", "non-positive"],
      ["   ", "empty"],
    ] as const) {
      assert.throws(
        () => parseTokenAmount(input, 6),
        (error) => error instanceof AmountInputError && error.code === code,
      );
    }
  });

  test("rejects uint256 overflow", () => {
    assert.throws(
      () => parseTokenAmount((1n << 256n).toString(), 0),
      (error) => error instanceof AmountInputError && error.code === "overflow",
    );
  });
});

describe("directional bounds and ownership", () => {
  test("floors minimum output and ceils maximum input", () => {
    assert.equal(minimumOutput(101n, 100), 99n);
    assert.equal(maximumInput(101n, 100), 103n);
    assert.equal(divideRoundingUp(10n, 3n), 4n);
  });

  test("ownership never divides by zero or overstates precision", () => {
    assert.equal(formatOwnership(0n, 0n), "0%");
    assert.equal(formatOwnership(1n, 3n), "33.3333%");
    assert.equal(formatOwnership(1n, 100_000n), "0.001%");
  });
});

describe("pre-signature validation", () => {
  test("accepts a coherent protected review", () => {
    assert.doesNotThrow(() =>
      validateReview({
        config,
        session: { status: "connected", account: ACCOUNT, chainId: config.chainId },
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
    );
  });

  test("blocks a wrong chain, changed acknowledgement, and unsupported protection", () => {
    const common = {
      config,
      position: position(),
      intent: intent(),
      acknowledgement: acknowledgement(),
    };
    assert.throws(
      () =>
        validateReview({
          ...common,
          session: { status: "connected", account: ACCOUNT, chainId: 998 },
          quote: quote(),
        }),
      hasFlowCode("wrong-chain"),
    );
    assert.throws(
      () =>
        validateReview({
          ...common,
          session: { status: "connected", account: ACCOUNT, chainId: 999 },
          quote: quote(),
          acknowledgement: { ...acknowledgement(), quoteFingerprint: HASH_A },
        }),
      hasFlowCode("quote-stale"),
    );
    assert.throws(
      () =>
        validateReview({
          ...common,
          session: { status: "connected", account: ACCOUNT, chainId: 999 },
          quote: quote({
            protection: {
              kind: "unsupported",
              reason: "Raw ERC-4626 has no deadline.",
            },
          }),
        }),
      hasFlowCode("unsupported-flow"),
    );
  });

  test("distinguishes cap, USDC, CAKE, and HYPE failures", () => {
    const session = { status: "connected" as const, account: ACCOUNT, chainId: 999 };
    const validate = (nextPosition: PositionSnapshot, nextQuote = quote()) =>
      validateReview({
        config,
        session,
        position: nextPosition,
        intent: intent(),
        quote: nextQuote,
        acknowledgement: acknowledgement(),
      });

    assert.throws(
      () => validate(position(), quote({ maximumAssets: 999_999n })),
      hasFlowCode("cap-exceeded"),
    );
    assert.throws(
      () => validate(position({ walletAssetBalance: 999_999n })),
      hasFlowCode("insufficient-usdc"),
    );
    assert.throws(
      () => validate(position({ nativeGasBalance: 99_999n })),
      hasFlowCode("insufficient-hype"),
    );
    assert.throws(
      () =>
        validateReview({
          config,
          session,
          position: position({ cakeBalance: 0n }),
          intent: intent({ action: "redeem", amount: 1n }),
          quote: quote({
            action: "redeem",
            sharesIn: 1n,
            expectedAssetsOut: 1n,
            maximumShares: 1n,
            protection: {
              kind: "enforced",
              slippageBps: 50,
              deadline: 1_900n,
              target: VAULT,
              limit: { kind: "minimum-output", amount: 1n },
            },
          }),
          acknowledgement: acknowledgement(),
        }),
      hasFlowCode("insufficient-shares"),
    );
  });

  test("validates deployment addresses and deadline configuration", () => {
    assert.doesNotThrow(() => validateDeploymentConfig(config));
    assert.throws(
      () => validateDeploymentConfig({ ...config, vaultAddress: `0x${"0".repeat(40)}` }),
      hasFlowCode("invalid-contract"),
    );
  });

  test("rejects malformed quote arithmetic and out-of-range values", () => {
    const common = {
      config,
      session: { status: "connected" as const, account: ACCOUNT, chainId: 999 },
      position: position(),
      intent: intent(),
      acknowledgement: acknowledgement(),
    };
    assert.throws(
      () =>
        validateReview({
          ...common,
          quote: quote({ gas: { ...gas(), maxCost: gas().maxCost + 1n } }),
        }),
      hasFlowCode("invalid-amount"),
    );
    assert.throws(
      () =>
        validateReview({
          ...common,
          quote: quote({ expectedSharesOut: 1n << 256n }),
        }),
      hasFlowCode("invalid-amount"),
    );
  });

  test("rejects indexed history from another account or with negative amounts", () => {
    const query = { deploymentId: config.id, account: ACCOUNT, first: 10 };
    const baseItem = {
      id: "event-1",
      chainId: config.chainId,
      deploymentId: config.id,
      account: ACCOUNT,
      transactionHash: HASH_A,
      block: block(),
      transactionIndex: 0,
      logIndex: 0,
      finality: "finalized" as const,
      kind: "deposit" as const,
      operation: "deposit" as const,
      phase: "atomic" as const,
      assets: 1_000_000n,
      shares: 10n ** 18n,
    };
    const page: HistoryPage = {
      deploymentId: config.id,
      chainId: config.chainId,
      account: ACCOUNT,
      items: [baseItem],
      nextCursor: null,
      anchor: block(),
      indexedThrough: block(),
    };
    assert.doesNotThrow(() => validateHistoryPage(page, query, config));
    assert.throws(
      () => validateHistoryPage({ ...page, account: ROUTER }, query, config),
      hasFlowCode("invalid-contract"),
    );
    assert.throws(
      () =>
        validateHistoryPage(
          { ...page, items: [{ ...baseItem, assets: -1n }] },
          query,
          config,
        ),
      hasFlowCode("invalid-amount"),
    );
  });
});

describe("transaction coordinator", () => {
  test("does not declare success until canonical receipt and protocol effect", async () => {
    const gateway = new FakeGateway();
    gateway.verifications = [
      { status: "pending" },
      observedVerification(depositEffect(), gateway.receipt),
    ];
    const progress: TransactionProgress[] = [];
    const coordinator = coordinatorFor(gateway, progress);

    const result = await coordinator.executeVaultAction({
      position: position(),
      intent: intent(),
      quote: quote(),
      acknowledgement: acknowledgement(),
    });

    assert.equal(result.receipt.transactionHash, HASH_A);
    assert.equal(gateway.verifyCalls, 2);
    assert.equal(progress.at(-1)?.stage, "succeeded");
    assert.ok(progress.some((item) => item.stage === "verifying"));
    assert.equal(gateway.sentCalls[0]?.walletRequest.id, "deposit");
    assert.equal(gateway.sentCalls[0]?.to, VAULT);
    assert.equal(
      progress.findIndex((item) => item.stage === "succeeded") >
        progress.findIndex((item) => item.stage === "verifying"),
      true,
    );
  });

  test("accepts a newer same-fingerprint quote after the original review", async () => {
    const gateway = new FakeGateway();
    gateway.currentQuote = quote({
      observedAt: block(101n, 1_100n),
    });
    gateway.verifications = [observedVerification(depositEffect(), gateway.receipt)];

    const result = await coordinatorFor(gateway).executeVaultAction({
      position: position(),
      intent: intent(),
      quote: quote(),
      acknowledgement: acknowledgement(),
    });

    assert.equal(result.receipt.transactionHash, HASH_A);
    assert.equal(gateway.sendCalls, 1);
  });

  test("rejected signatures remain retryable and never become submitted", async () => {
    const gateway = new FakeGateway();
    gateway.sendError = Object.assign(new Error("User rejected request"), { code: 4001 });
    const progress: TransactionProgress[] = [];
    const coordinator = coordinatorFor(gateway, progress);

    await assert.rejects(
      coordinator.executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("user-rejected"),
    );
    assert.equal(progress.some((item) => item.stage === "submitted"), false);
    assert.equal(progress.some((item) => item.stage === "succeeded"), false);
  });

  test("keeps a no-hash guard when the wallet submission result is ambiguous", async () => {
    const gateway = new FakeGateway();
    gateway.sendError = new Error("wallet transport lost");
    const pending: PendingSubmissionInput[] = [];
    const rejected: Hash[] = [];
    const broadcasts: Hash[] = [];
    const coordinator = new TransactionCoordinator({
      config,
      gateway,
      getSession: () => ({ status: "connected", account: ACCOUNT, chainId: 999 }),
      onSignaturePending: (input) => pending.push(input),
      onSignatureRejected: (fingerprint) => rejected.push(fingerprint),
      onBroadcast: (input) => broadcasts.push(input.hash),
      verificationPollMilliseconds: 0,
      maximumVerificationAttempts: 3,
    });
    await assert.rejects(
      coordinator.executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("submission-uncertain"),
    );
    assert.equal(pending.length, 1);
    assert.deepEqual(rejected, []);
    assert.deepEqual(broadcasts, []);
  });

  test("blocks non-canonical receipts and changed replacements", async () => {
    const reorged = new FakeGateway();
    reorged.receipt = { ...reorged.receipt, canonical: false };
    await assert.rejects(
      coordinatorFor(reorged).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("reorg"),
    );
    assert.equal(reorged.verifyCalls, 0);

    const replaced = new FakeGateway();
    replaced.receipt = {
      ...replaced.receipt,
      transactionHash: HASH_B,
      replacements: [
        {
          reason: "replaced",
          previousHash: HASH_A,
          transactionHash: HASH_B,
          sameSemanticCall: false,
        },
      ],
    };
    await assert.rejects(
      coordinatorFor(replaced).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("transaction-replaced"),
    );
  });

  test("cleans resumable hashes for proven terminal non-execution", async () => {
    const cases: readonly {
      code: FlowError["code"];
      receipt: CanonicalReceipt;
    }[] = [
      {
        code: "transaction-reverted",
        receipt: { ...new FakeGateway().receipt, status: "reverted" },
      },
      {
        code: "transaction-cancelled",
        receipt: {
          ...new FakeGateway().receipt,
          transactionHash: HASH_B,
          replacements: [
            {
              reason: "cancelled",
              previousHash: HASH_A,
              transactionHash: HASH_B,
              sameSemanticCall: false,
            },
          ],
        },
      },
      {
        code: "transaction-replaced",
        receipt: {
          ...new FakeGateway().receipt,
          transactionHash: HASH_B,
          replacements: [
            {
              reason: "replaced",
              previousHash: HASH_A,
              transactionHash: HASH_B,
              sameSemanticCall: false,
            },
          ],
        },
      },
    ];
    for (const item of cases) {
      const gateway = new FakeGateway();
      gateway.receipt = item.receipt;
      const finalized: CanonicalReceipt[] = [];
      const coordinator = new TransactionCoordinator({
        config,
        gateway,
        getSession: () => ({ status: "connected", account: ACCOUNT, chainId: 999 }),
        onFinalized: (receipt) => finalized.push(receipt),
        verificationPollMilliseconds: 0,
        maximumVerificationAttempts: 3,
      });
      await assert.rejects(
        coordinator.executeVaultAction({
          position: position(),
          intent: intent(),
          quote: quote(),
          acknowledgement: acknowledgement(),
        }),
        hasFlowCode(item.code),
      );
      assert.equal(finalized.length, 1);
    }
  });

  test("resets a nonzero allowance, approves exactly, then re-simulates the action", async () => {
    const gateway = new FakeGateway();
    const requirement: AllowanceRequirement = {
      token: config.asset,
      owner: ACCOUNT,
      spender: VAULT,
      current: 50n,
      required: 1_000_000n,
      observedAt: block(),
    };
    gateway.currentQuote = quote({ allowance: requirement });
    gateway.allowanceReads = [50n, 0n, 1_000_000n];
    const coordinator = coordinatorFor(gateway);

    await coordinator.executeVaultAction({
      position: position(),
      intent: intent(),
      quote: gateway.currentQuote,
      acknowledgement: acknowledgement(),
    });

    assert.deepEqual(gateway.approvalAmounts, [0n, 1_000_000n]);
    assert.equal(gateway.sendCalls, 3);
    assert.equal(gateway.simulateVaultCalls, 1);
  });

  test("reconciliation waits on an existing hash without resending", async () => {
    const gateway = new FakeGateway();
    const coordinator = coordinatorFor(gateway);
    const effect: ExpectedEffect = {
      ...depositEffect(),
    };
    await coordinator.reconcile({
      hash: HASH_A,
      callFingerprint: CALL_FINGERPRINT,
      expectedEffect: effect,
    });
    assert.equal(gateway.sendCalls, 0);
    assert.equal(gateway.receiptCalls, 2);
    assert.equal(gateway.verifyCalls, 1);
  });

  test("rejects canonical event output below the reviewed bound", async () => {
    const gateway = new FakeGateway();
    const observed = observedVerification(depositEffect(), gateway.receipt);
    assert.equal(observed.evidence.kind, "position");
    if (observed.evidence.kind === "position") {
      observed.evidence.shares = 995n * 10n ** 15n - 1n;
    }
    gateway.verifications = [observed];
    await assert.rejects(
      coordinatorFor(gateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("verification-timeout"),
    );
  });

  test("rejects wrong event origin and a reorg during protocol verification", async () => {
    const wrongEmitter = new FakeGateway();
    const observed = observedVerification(depositEffect(), wrongEmitter.receipt);
    if (observed.evidence.kind === "position") {
      observed.evidence.event = {
        ...observed.evidence.event,
        emitter: ROUTER,
      };
    }
    wrongEmitter.verifications = [observed];
    await assert.rejects(
      coordinatorFor(wrongEmitter).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("verification-timeout"),
    );

    const reorged = new FakeGateway();
    reorged.recheckReceipt = { ...reorged.receipt, canonical: false };
    await assert.rejects(
      coordinatorFor(reorged).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("reorg"),
    );
  });

  test("requires re-review when simulated gas rises above the displayed maximum", async () => {
    const gateway = new FakeGateway();
    gateway.simulationGas = { ...gas(), maxCost: gas().maxCost + 1n };
    await assert.rejects(
      coordinatorFor(gateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("quote-stale"),
    );
    assert.equal(gateway.sendCalls, 0);
  });

  test("requires a true ERC-20 approval simulation result", async () => {
    const gateway = new FakeGateway();
    const requirement: AllowanceRequirement = {
      token: config.asset,
      owner: ACCOUNT,
      spender: VAULT,
      current: 0n,
      required: 1_000_000n,
      observedAt: block(),
    };
    gateway.currentQuote = quote({ allowance: requirement });
    gateway.allowanceReads = [0n];
    gateway.approvalResult = false;
    await assert.rejects(
      coordinatorFor(gateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: gateway.currentQuote,
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("simulation-reverted"),
    );
    assert.equal(gateway.sendCalls, 0);
  });

  test("stops when allowance changes between quote and approval", async () => {
    const gateway = new FakeGateway();
    gateway.currentQuote = quote({
      allowance: {
        token: config.asset,
        owner: ACCOUNT,
        spender: VAULT,
        current: 0n,
        required: 1_000_000n,
        observedAt: block(),
      },
    });
    gateway.allowanceReads = [1n];
    await assert.rejects(
      coordinatorFor(gateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: gateway.currentQuote,
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("allowance-changed"),
    );
    assert.equal(gateway.sendCalls, 0);
  });

  test("represents an ERC-7540 request as settlement pending, not completed", async () => {
    const gateway = new FakeGateway();
    gateway.currentQuote = asyncDepositQuote();
    const progress: TransactionProgress[] = [];
    const result = await coordinatorFor(gateway, progress).executeVaultAction({
      position: position(),
      intent: intent(),
      quote: gateway.currentQuote,
      acknowledgement: acknowledgement(),
    });
    assert.equal(result.verification.evidence.kind, "request");
    assert.equal(progress.at(-1)?.stage, "request-recorded");
    assert.equal(progress.some((item) => item.stage === "succeeded"), false);
  });

  test("binds reward and settlement claims to their reviewed simulations", async () => {
    const rewardsGateway = new FakeGateway();
    const rewardResult = await coordinatorFor(rewardsGateway).executeRewardClaim({
      position: position(),
      reviewedEffect: rewardEffect(),
      reviewedGasMax: gas().maxCost,
    });
    assert.equal(rewardResult.verification.evidence.kind, "reward");

    const settlementGateway = new FakeGateway();
    const settlementResult = await coordinatorFor(
      settlementGateway,
    ).executeSettlementClaim({
      position: position(),
      request: settlementGateway.settlementRequest,
      reviewedEffect: settlementEffect(),
      reviewedGasMax: gas().maxCost,
    });
    assert.equal(settlementResult.verification.evidence.kind, "settlement");
  });

  test("classifies verification RPC failure and abort as reconcile-only uncertainty", async () => {
    const failedGateway = new FakeGateway();
    failedGateway.verifyError = new Error("RPC timeout");
    await assert.rejects(
      coordinatorFor(failedGateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("submission-uncertain"),
    );

    const abortedGateway = new FakeGateway();
    const controller = new AbortController();
    abortedGateway.verifications = [{ status: "pending" }];
    abortedGateway.onVerify = () => controller.abort();
    await assert.rejects(
      coordinatorFor(abortedGateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
        signal: controller.signal,
      }),
      hasFlowCode("submission-uncertain"),
    );
  });

  test("normalizes raw simulation reverts before any signature", async () => {
    const gateway = new FakeGateway();
    gateway.simulateVaultError = Object.assign(new Error("execution reverted"), {
      code: -32000,
    });
    await assert.rejects(
      coordinatorFor(gateway).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("simulation-reverted"),
    );
    assert.equal(gateway.sendCalls, 0);

    const paused = new FakeGateway();
    paused.simulateVaultError = new Error("execution reverted: vault is paused");
    await assert.rejects(
      coordinatorFor(paused).executeVaultAction({
        position: position(),
        intent: intent(),
        quote: quote(),
        acknowledgement: acknowledgement(),
      }),
      hasFlowCode("operation-unavailable"),
    );
  });

  test("supports an authorized protected router as the canonical event sender", async () => {
    const gateway = new FakeGateway();
    gateway.vaultCallTarget = ROUTER;
    gateway.eventSender = ROUTER;
    gateway.currentQuote = quote({
      protection: {
        kind: "enforced",
        slippageBps: 50,
        deadline: 1_900n,
        target: ROUTER,
        limit: { kind: "minimum-output", amount: 995n * 10n ** 15n },
      },
    });
    const result = await coordinatorFor(gateway).executeVaultAction({
      position: position(),
      intent: intent(),
      quote: gateway.currentQuote,
      acknowledgement: acknowledgement(),
    });
    assert.equal(result.receipt.status, "success");
    assert.equal(gateway.sentCalls[0]?.to, ROUTER);
  });

  test("persists a same-semantic replacement as the active resumable hash", async () => {
    const gateway = new FakeGateway();
    gateway.receipt = {
      ...gateway.receipt,
      transactionHash: HASH_B,
      replacements: [
        {
          reason: "repriced",
          previousHash: HASH_A,
          transactionHash: HASH_B,
          sameSemanticCall: true,
        },
      ],
    };
    const replacements: { previous: Hash; next: Hash }[] = [];
    const coordinator = new TransactionCoordinator({
      config,
      gateway,
      getSession: () => ({ status: "connected", account: ACCOUNT, chainId: 999 }),
      onReplacement: (previous, input) =>
        replacements.push({ previous, next: input.hash }),
      verificationPollMilliseconds: 0,
      maximumVerificationAttempts: 3,
    });
    const result = await coordinator.executeVaultAction({
      position: position(),
      intent: intent(),
      quote: quote(),
      acknowledgement: acknowledgement(),
    });
    assert.equal(result.receipt.transactionHash, HASH_B);
    assert.deepEqual(replacements, [{ previous: HASH_A, next: HASH_B }]);
  });
});

describe("resumable storage", () => {
  test("round-trips every bigint-rich effect and discards records after finality", () => {
    const storage = new MemoryStorage();
    const store = createBrowserResumeStore(config, ACCOUNT, storage);
    const effects: ExpectedEffect[] = [
      depositEffect(),
      {
        kind: "request-recorded",
        account: ACCOUNT,
        eventSender: ACCOUNT,
        controller: ACCOUNT,
        owner: ACCOUNT,
        direction: "deposit",
        requestedAssets: 1_000_000n,
        deadline: 1_900n,
        limit: { kind: "minimum-output", amount: 995n * 10n ** 15n },
      },
      {
        kind: "request-claimed",
        account: ACCOUNT,
        eventSender: ACCOUNT,
        direction: "deposit",
        operation: "deposit",
        controller: ACCOUNT,
        receiver: ACCOUNT,
        assets: 1_000_000n,
        shares: 10n ** 18n,
      },
      {
        kind: "reward-checkpoint-advanced",
        account: ACCOUNT,
        previousCheckpointId: "checkpoint-10",
        receiver: ACCOUNT,
        rewardToken: REWARD,
        claimableAmount: 2n * 10n ** 18n,
      },
      {
        kind: "allowance-at-least",
        token: ASSET,
        owner: ACCOUNT,
        spender: VAULT,
        required: 1_000_000n,
      },
      {
        kind: "allowance-equals",
        token: ASSET,
        owner: ACCOUNT,
        spender: VAULT,
        amount: 0n,
      },
    ];
    for (const effect of effects) {
      store.save({
        hash: HASH_A,
        callFingerprint: CALL_FINGERPRINT,
        expectedEffect: effect,
      });
      const [restored] = store.list();
      assert.deepEqual(restored.expectedEffect, effect);
      store.remove(HASH_A);
    }
    assert.deepEqual(store.list(), []);
  });

  test("atomically replaces a repriced hash", () => {
    const store = createBrowserResumeStore(config, ACCOUNT, new MemoryStorage());
    store.save({ hash: HASH_A, callFingerprint: CALL_FINGERPRINT, expectedEffect: depositEffect() });
    store.replace(HASH_A, {
      hash: HASH_B,
      callFingerprint: CALL_FINGERPRINT,
      expectedEffect: depositEffect(),
    });
    assert.deepEqual(store.list().map((item) => item.hash), [HASH_B]);
  });

  test("promotes a pending wallet guard to a known transaction hash", () => {
    const store = createBrowserResumeStore(config, ACCOUNT, new MemoryStorage());
    store.savePending({
      callFingerprint: CALL_FINGERPRINT,
      expectedEffect: depositEffect(),
    });
    assert.equal(store.listPending().length, 1);
    store.promote({
      hash: HASH_A,
      callFingerprint: CALL_FINGERPRINT,
      expectedEffect: depositEffect(),
    });
    assert.deepEqual(store.listPending(), []);
    assert.deepEqual(store.list().map((item) => item.hash), [HASH_A]);
  });

  test("keeps transaction execution usable when browser storage rejects writes", () => {
    const storage = new MemoryStorage();
    storage.throwOnWrite = true;
    const store = createBrowserResumeStore(config, ACCOUNT, storage);
    assert.doesNotThrow(() =>
      store.save({
        hash: HASH_A,
        callFingerprint: CALL_FINGERPRINT,
        expectedEffect: depositEffect(),
      }),
    );
    assert.deepEqual(store.list(), []);
  });
});

class FakeGateway implements PositionGateway<{ id: string }> {
  currentQuote: VaultQuote = quote();
  currentPosition: PositionSnapshot = position();
  settlementRequest: SettlementRequest = {
    key: { chainId: 999, vault: VAULT, controller: ACCOUNT, requestId: 0n },
    direction: "deposit",
    sourceTransactionHash: HASH_B,
    status: "claimable",
    pendingAssets: 0n,
    claimableAssets: 1_000_000n,
    observedAt: block(),
  };
  receipt: CanonicalReceipt = {
    transactionHash: HASH_A,
    block: block(101n, 1_010n),
    status: "success",
    confirmations: 2,
    canonical: true,
    replacements: [],
  };
  recheckReceipt: CanonicalReceipt | undefined;
  verifications: ProtocolVerification[] = [];
  allowanceReads: bigint[] = [];
  allowanceState: bigint | undefined;
  approvalAmounts: bigint[] = [];
  approvalResult = true;
  sendError: unknown;
  sentCalls: PreparedCall<{ id: string }>[] = [];
  simulationGas = gas();
  vaultCallTarget: Address = VAULT;
  eventSender: Address = ACCOUNT;
  simulateVaultError: unknown;
  verifyError: unknown;
  onVerify?: () => void;
  sendCalls = 0;
  receiptCalls = 0;
  verifyCalls = 0;
  simulateVaultCalls = 0;

  async verifyDeployment(): Promise<DeploymentVerification> {
    return {
      vaultAsset: ASSET,
      vaultShare: SHARE,
      assetDecimals: 6,
      shareDecimals: 18,
      rewardDecimals: 18,
      observedAt: block(),
    };
  }

  async getCapabilities(): Promise<VaultCapabilities> {
    return {
      entry: { mode: "atomic", supportedActions: ["deposit", "mint"] },
      exit: { mode: "atomic", supportedActions: ["withdraw", "redeem"] },
    };
  }

  async readPosition(): Promise<PositionSnapshot> {
    return this.currentPosition;
  }

  async readSettlementRequests(): Promise<readonly SettlementRequest[]> {
    return [];
  }

  async refreshSettlementRequest(): Promise<SettlementRequest | null> {
    return this.settlementRequest;
  }

  async quoteVaultAction(): Promise<VaultQuote> {
    if (this.currentQuote.allowance && this.allowanceState !== undefined) {
      return {
        ...this.currentQuote,
        allowance: {
          ...this.currentQuote.allowance,
          current: this.allowanceState,
        },
      } as VaultQuote;
    }
    return this.currentQuote;
  }

  async readAllowance(requirement: AllowanceRequirement): Promise<bigint> {
    const value =
      this.allowanceReads.shift() ?? this.allowanceState ?? requirement.required;
    this.allowanceState = value;
    return value;
  }

  async getCode(): Promise<`0x${string}`> {
    return "0x6000";
  }

  async simulateApproval(
    requirement: AllowanceRequirement,
    amount: bigint,
  ): Promise<ApprovalSimulationProof<{ id: string }>> {
    this.approvalAmounts.push(amount);
    const effect: ExpectedEffect =
      amount === 0n
        ? {
            kind: "allowance-equals",
            token: requirement.token.address,
            owner: requirement.owner,
            spender: requirement.spender,
            amount: 0n,
          }
        : {
            kind: "allowance-at-least",
            token: requirement.token.address,
            owner: requirement.owner,
            spender: requirement.spender,
            required: amount,
          };
    return {
      ...simulation({
      action: "approve",
      to: ASSET,
      expectedEffect: effect,
      quoteFingerprint: undefined,
      walletRequest: { id: `approve-${amount}` },
      }),
      result: this.approvalResult,
    };
  }

  async simulateVaultAction(): Promise<SimulationProof<{ id: string }>> {
    this.simulateVaultCalls += 1;
    if (this.simulateVaultError) throw this.simulateVaultError;
    if (this.currentQuote.execution === "erc7540-request") {
      if (this.currentQuote.action !== "deposit") {
        throw new Error("Fake gateway only models deposit requests.");
      }
      return simulation({
        action: "requestDeposit",
        to: this.vaultCallTarget,
        expectedEffect: {
          kind: "request-recorded",
          account: ACCOUNT,
          eventSender: this.eventSender,
          controller: ACCOUNT,
          owner: ACCOUNT,
          direction: "deposit",
          requestedAssets: this.currentQuote.requestedAssets,
          deadline: 1_900n,
          limit: { kind: "minimum-output", amount: 995n * 10n ** 15n },
        },
        gas: this.simulationGas,
        walletRequest: { id: "request-deposit" },
      });
    }
    return simulation({
      action: "deposit",
      to: this.vaultCallTarget,
      expectedEffect: {
        ...depositEffect(this.eventSender),
      },
      gas: this.simulationGas,
      walletRequest: { id: "deposit" },
    });
  }

  async simulateRewardClaim(): Promise<SimulationProof<{ id: string }>> {
    return simulation({
      action: "claimRewards",
      to: REWARDS,
      expectedEffect: rewardEffect(),
      quoteFingerprint: undefined,
      walletRequest: { id: "rewards" },
    });
  }

  async simulateSettlementClaim(): Promise<SimulationProof<{ id: string }>> {
    return simulation({
      action: "claimDeposit",
      to: VAULT,
      validUntil: undefined,
      quoteFingerprint: undefined,
      expectedEffect: settlementEffect(),
      walletRequest: { id: "claim-deposit" },
    });
  }

  async sendTransaction(call: PreparedCall<{ id: string }>): Promise<Hash> {
    this.sendCalls += 1;
    this.sentCalls.push(call);
    if (this.sendError) throw this.sendError;
    return this.sendCalls === 1 ? HASH_A : HASH_B;
  }

  async waitForCanonicalReceipt(
    _hash: Hash,
    options: {
      confirmations: number;
      callFingerprint: Hash;
      onReplacement?: (replacement: TransactionReplacement) => void;
      signal?: AbortSignal;
    },
  ): Promise<CanonicalReceipt> {
    this.receiptCalls += 1;
    const selected =
      options.onReplacement === undefined && this.recheckReceipt
        ? this.recheckReceipt
        : this.receipt;
    for (const replacement of selected.replacements) {
      options.onReplacement?.(replacement);
    }
    if (
      selected.transactionHash === HASH_A &&
      _hash !== HASH_A &&
      selected.replacements.length === 0
    ) {
      return { ...selected, transactionHash: _hash };
    }
    return selected;
  }

  async verifyProtocolEffect(
    effect: ExpectedEffect,
    receipt: CanonicalReceipt,
  ): Promise<ProtocolVerification> {
    this.verifyCalls += 1;
    if (this.verifyError) throw this.verifyError;
    this.onVerify?.();
    return this.verifications.shift() ?? observedVerification(effect, receipt);
  }

  async readHistory(): Promise<HistoryPage> {
    return {
      deploymentId: config.id,
      chainId: config.chainId,
      account: ACCOUNT,
      items: [],
      nextCursor: null,
      anchor: block(),
      indexedThrough: block(),
    };
  }
}

function simulation(
  overrides: Partial<PreparedCall<{ id: string }>> &
    Pick<PreparedCall<{ id: string }>, "action" | "to" | "expectedEffect" | "walletRequest">,
): SimulationProof<{ id: string }> {
  return {
    call: {
      chainId: overrides.chainId ?? 999,
      from: overrides.from ?? ACCOUNT,
      to: overrides.to,
      data: overrides.data ?? "0x1234",
      value: overrides.value ?? 0n,
      action: overrides.action,
      quoteFingerprint:
        overrides.quoteFingerprint === undefined &&
        (overrides.action === "deposit" || overrides.action === "requestDeposit")
          ? FINGERPRINT
          : overrides.quoteFingerprint,
      callFingerprint: overrides.callFingerprint ?? CALL_FINGERPRINT,
      validUntil: "validUntil" in overrides ? overrides.validUntil : 1_900n,
      expectedEffect: overrides.expectedEffect,
      gas: overrides.gas ?? gas(),
      walletRequest: overrides.walletRequest,
    },
    simulatedAt: block(100n, 1_001n),
  };
}

function observedVerification(
  effect: ExpectedEffect,
  receipt: CanonicalReceipt,
): Extract<ProtocolVerification, { status: "observed" }> {
  const observedPosition = position({
    observedAt: receipt.block,
    rewardCheckpoint: {
      id: "checkpoint-11",
      label: "Epoch 11",
      observedAt: receipt.block,
    },
  });
  switch (effect.kind) {
    case "position-updated":
      return {
        status: "observed",
        evidence: {
          kind: "position",
          action: effect.action,
          caller: effect.eventSender,
          receiver: effect.receiver,
          owner:
            effect.action === "deposit" || effect.action === "mint"
              ? effect.receiver
              : effect.owner,
          assets:
            effect.action === "deposit"
              ? effect.assetsIn
              : effect.action === "mint"
                ? effect.maximumAssetsIn
                : effect.action === "withdraw"
                  ? effect.assetsOut
                  : effect.minimumAssetsOut,
          shares:
            effect.action === "deposit"
              ? effect.minimumSharesOut
              : effect.action === "mint"
                ? effect.sharesOut
                : effect.action === "withdraw"
                  ? effect.maximumSharesIn
                  : effect.sharesIn,
          event: eventReference(VAULT, receipt),
          position: observedPosition,
        },
      };
    case "request-recorded":
      return {
        status: "observed",
        evidence: {
          kind: "request",
          direction: effect.direction,
          caller: effect.eventSender,
          controller: effect.controller,
          owner: effect.owner,
          requestedAmount:
            effect.direction === "deposit"
              ? effect.requestedAssets
              : effect.requestedShares,
          deadline: effect.deadline,
          limit: effect.limit,
          event: eventReference(VAULT, receipt),
          request:
            effect.direction === "deposit"
              ? {
                  key: {
                    chainId: config.chainId,
                    vault: VAULT,
                    controller: ACCOUNT,
                    requestId: 0n,
                  },
                  direction: "deposit",
                  sourceTransactionHash: receipt.transactionHash,
                  status: "pending",
                  pendingAssets: effect.requestedAssets,
                  claimableAssets: 0n,
                  observedAt: receipt.block,
                }
              : {
                  key: {
                    chainId: config.chainId,
                    vault: VAULT,
                    controller: ACCOUNT,
                    requestId: 0n,
                  },
                  direction: "redeem",
                  sourceTransactionHash: receipt.transactionHash,
                  status: "pending",
                  pendingShares: effect.requestedShares,
                  claimableShares: 0n,
                  observedAt: receipt.block,
                },
        },
      };
    case "request-claimed":
      return {
        status: "observed",
        evidence: {
          kind: "settlement",
          direction: effect.direction,
          operation: effect.operation,
          caller: effect.eventSender,
          controller: effect.controller,
          receiver: effect.receiver,
          assets: effect.assets,
          shares: effect.shares,
          event: eventReference(VAULT, receipt),
          position: observedPosition,
          request: null,
        },
      };
    case "reward-checkpoint-advanced":
      return {
        status: "observed",
        evidence: {
          kind: "reward",
          account: effect.account,
          receiver: effect.receiver,
          rewardToken: effect.rewardToken,
          claimedAmount: effect.claimableAmount,
          previousCheckpointId: effect.previousCheckpointId,
          event: eventReference(REWARDS, receipt),
          position: observedPosition,
          checkpoint: observedPosition.rewardCheckpoint,
        },
      };
    case "allowance-at-least":
      return {
        status: "observed",
        evidence: {
          kind: "allowance",
          token: effect.token,
          owner: effect.owner,
          spender: effect.spender,
          approvedAmount: effect.required,
          event: eventReference(effect.token, receipt),
          allowance: effect.required,
        },
      };
    case "allowance-equals":
      return {
        status: "observed",
        evidence: {
          kind: "allowance",
          token: effect.token,
          owner: effect.owner,
          spender: effect.spender,
          approvedAmount: effect.amount,
          event: eventReference(effect.token, receipt),
          allowance: effect.amount,
        },
      };
  }
}

function eventReference(emitter: Address, receipt: CanonicalReceipt) {
  return {
    emitter,
    transactionHash: receipt.transactionHash,
    block: receipt.block,
    logIndex: 0,
  };
}

function coordinatorFor(
  gateway: FakeGateway,
  progress: TransactionProgress[] = [],
): TransactionCoordinator<{ id: string }> {
  return new TransactionCoordinator({
    config,
    gateway,
    getSession: () => ({ status: "connected", account: ACCOUNT, chainId: 999 }),
    onProgress: (next) => progress.push(next),
    verificationPollMilliseconds: 0,
    maximumVerificationAttempts: 3,
  });
}

function hasFlowCode(code: FlowError["code"]) {
  return (error: unknown) => error instanceof FlowError && error.code === code;
}

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  throwOnWrite = false;

  get length(): number {
    return this.values.size;
  }

  clear(): void {
    this.values.clear();
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  setItem(key: string, value: string): void {
    if (this.throwOnWrite) throw new DOMException("Quota exceeded", "QuotaExceededError");
    this.values.set(key, value);
  }
}
