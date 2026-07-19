import { FlowError, normalizeFlowError } from "./errors";
import type {
  Address,
  AllowanceRequirement,
  CanonicalReceipt,
  DeploymentConfig,
  ExpectedEffect,
  EventReference,
  Hash,
  PositionGateway,
  PositionSnapshot,
  ProtocolAction,
  ProtocolEvidence,
  ProtocolVerification,
  RiskAcknowledgement,
  SettlementRequest,
  SimulationProof,
  TransactionProgress,
  TransactionReplacement,
  VaultAction,
  VaultIntent,
  VaultQuote,
  WalletSession,
} from "./model";
import {
  sameAddress,
  isAddress,
  isHash,
  validateConnectedSession,
  validateContractCode,
  validateDeploymentConfig,
  validatePosition,
  validatePreparedCall,
  validateReview,
  validateSettlementRequests,
  validateVerifiedDeployment,
} from "./validation";

const UINT256_MAX = (1n << 256n) - 1n;

export interface CoordinatorOptions<WalletRequest> {
  config: DeploymentConfig;
  gateway: PositionGateway<WalletRequest>;
  getSession: () => WalletSession;
  onProgress?: (progress: TransactionProgress) => void;
  onSignaturePending?: (input: PendingSubmissionInput) => void;
  onSignatureRejected?: (callFingerprint: Hash) => void;
  /** Atomically promote any pending-signature guard to this known hash. */
  onBroadcast?: (input: ReconciliationInput) => void;
  onReplacement?: (previousHash: Hash, input: ReconciliationInput) => void;
  onFinalized?: (receipt: CanonicalReceipt) => void;
  verificationPollMilliseconds?: number;
  maximumVerificationAttempts?: number;
}

export interface TransactionResult {
  receipt: CanonicalReceipt;
  verification: Extract<ProtocolVerification, { status: "observed" }>;
}

export interface ReconciliationInput {
  hash: Hash;
  callFingerprint: Hash;
  expectedEffect: ExpectedEffect;
}

export interface PendingSubmissionInput {
  callFingerprint: Hash;
  expectedEffect: ExpectedEffect;
}

interface SendOptions {
  stage: "approval" | "action";
  allowedTargets: readonly Address[];
  expectedActions: ProtocolAction | readonly ProtocolAction[];
  expectedQuoteFingerprint?: Hash;
  expectedDeadline?: bigint;
  nativeGasBalance: bigint;
  signal?: AbortSignal;
}

export class TransactionCoordinator<WalletRequest> {
  private readonly pollMilliseconds: number;
  private readonly maximumAttempts: number;

  constructor(private readonly options: CoordinatorOptions<WalletRequest>) {
    this.pollMilliseconds = options.verificationPollMilliseconds ?? 2_000;
    this.maximumAttempts = options.maximumVerificationAttempts ?? 60;
    validateDeploymentConfig(options.config);
  }

  async executeVaultAction(input: {
    position: PositionSnapshot;
    intent: VaultIntent;
    quote: VaultQuote;
    acknowledgement: RiskAcknowledgement;
    signal?: AbortSignal;
  }): Promise<TransactionResult> {
    const { config, gateway } = this.options;
    const { position, intent, acknowledgement, signal } = input;
    let quote = input.quote;
    const reviewedGasMax = input.quote.gas.maxCost;

    try {
      this.progress("validating", "Checking the latest account and contract state…");
      this.assertNotAborted(signal);
      const session = this.connectedSession(intent.account);
      validatePosition(config, session.account, position);
      validateReview({ config, session, position, intent, quote, acknowledgement });
      await this.verifyDeploymentAndCode([config.vaultAddress], signal);

      const constraints = {
        slippageBps:
          quote.protection.kind === "enforced" ? quote.protection.slippageBps : 0,
        deadline: quote.protection.kind === "enforced" ? quote.protection.deadline : 0n,
      };

      // First refresh selects the authoritative, current allowance requirement and
      // catches balance/cap/pause changes before an approval is considered.
      let latestPosition = await gateway.readPosition(intent.account, signal);
      quote = await gateway.quoteVaultAction(intent, constraints, signal);
      this.assertQuoteStillAccepted(
        quote,
        acknowledgement,
        latestPosition,
        intent,
      );
      if (quote.allowance) {
        latestPosition = await this.ensureAllowance(
          quote.allowance,
          latestPosition,
          signal,
        );
        this.progress(
          "validating",
          "Allowance confirmed. Refreshing vault state before simulation…",
        );
      }

      // Refresh every quote immediately before the primary simulation. Approval may
      // have consumed time/gas, and balance, cap, allowance, or pause state may have
      // changed since review. The fingerprint changes only when review-critical terms do.
      latestPosition = await gateway.readPosition(intent.account, signal);
      quote = await gateway.quoteVaultAction(intent, constraints, signal);
      this.assertQuoteStillAccepted(
        quote,
        acknowledgement,
        latestPosition,
        intent,
      );
      if (quote.allowance) {
        const latestAllowance = await gateway.readAllowance(quote.allowance, signal);
        if (
          latestAllowance < quote.allowance.required ||
          latestAllowance !== quote.allowance.current
        ) {
          throw new FlowError(
            "allowance-changed",
            "approval",
            "The asset allowance changed after review. Approve again before signing.",
            ["reapprove", "refresh-quote"],
            true,
          );
        }
      }

      this.progress("simulating", "Simulating the exact transaction…");
      const simulation = await gateway
        .simulateVaultAction(intent, quote, acknowledgement, signal)
        .catch((error: unknown) => {
          throw normalizeFlowError(error, "simulation");
        });
      const expectedActions = expectedVaultActions(quote);
      this.validateSimulationEffect(simulation.call.expectedEffect, intent, quote);
      validateSimulatedEventSender(
        simulation.call.expectedEffect,
        intent.account,
        simulation.call.to,
      );
      if (simulation.call.gas.maxCost > reviewedGasMax) {
        throw new FlowError(
          "quote-stale",
          "simulation",
          "The maximum network fee increased after review. Review the refreshed quote before signing.",
          ["refresh-quote"],
          true,
        );
      }

      const receipt = await this.sendSimulation(simulation, {
        stage: "action",
        allowedTargets: [
          quote.protection.kind === "enforced"
            ? quote.protection.target
            : config.vaultAddress,
        ],
        expectedActions,
        expectedQuoteFingerprint: quote.fingerprint,
        expectedDeadline:
          quote.protection.kind === "enforced" ? quote.protection.deadline : undefined,
        nativeGasBalance: latestPosition.nativeGasBalance,
        signal,
      });
      const verification = await this.waitForProtocolEffect(
        simulation.call.expectedEffect,
        receipt,
        simulation.call.callFingerprint,
        signal,
      );
      if (simulation.call.expectedEffect.kind !== "request-recorded") {
        this.finalized(receipt);
      }
      this.progress(
        quote.execution === "erc7540-request" ? "request-recorded" : "succeeded",
        quote.execution === "erc7540-request"
          ? "Request recorded on-chain. Settlement status is ready to resume."
          : `${titleCase(quote.action)} complete and verified on-chain.`,
        receipt.transactionHash,
        receipt.replacements,
      );
      return { receipt, verification };
    } catch (error) {
      throw this.fail(error, currentErrorStage(error));
    }
  }

  async executeRewardClaim(input: {
    position: PositionSnapshot;
    reviewedEffect: Extract<ExpectedEffect, { kind: "reward-checkpoint-advanced" }>;
    reviewedGasMax: bigint;
    signal?: AbortSignal;
  }): Promise<TransactionResult> {
    const { config, gateway } = this.options;
    const { position, signal } = input;
    try {
      this.progress("validating", "Checking the latest reward checkpoint…");
      const session = this.connectedSession(position.account);
      validatePosition(config, session.account, position);
      if (position.claimableReward <= 0n) {
        throw new FlowError(
          "operation-unavailable",
          "validation",
          "There are no rewards available to claim.",
          ["wait"],
          true,
        );
      }
      await this.verifyDeploymentAndCode([config.rewardsAddress], signal);

      // Re-read immediately before simulation so a competing claim or checkpoint
      // update cannot be signed using stale availability.
      const latest = await gateway.readPosition(session.account, signal);
      validatePosition(config, session.account, latest);
      if (
        latest.claimableReward <= 0n ||
        latest.claimableReward !== position.claimableReward ||
        latest.rewardCheckpoint.id !== position.rewardCheckpoint.id
      ) {
        throw new FlowError(
          "quote-stale",
          "validation",
          "The reward checkpoint changed. Refresh before claiming.",
          ["refresh-quote"],
          true,
        );
      }

      this.progress("simulating", "Estimating gas and simulating the reward claim…");
      const simulation = await gateway
        .simulateRewardClaim(latest, signal)
        .catch((error: unknown) => {
          throw normalizeFlowError(error, "simulation");
        });
      const effect = simulation.call.expectedEffect;
      if (
        effect.kind !== "reward-checkpoint-advanced" ||
        !sameAddress(effect.account, session.account) ||
        effect.previousCheckpointId !== latest.rewardCheckpoint.id ||
        !sameAddress(effect.receiver, session.account) ||
        !sameAddress(effect.rewardToken, config.reward.address) ||
        effect.claimableAmount !== latest.claimableReward
      ) {
        throw semanticSimulationError("The reward claim does not match this checkpoint.");
      }
      if (
        !sameExpectedEffect(effect, input.reviewedEffect) ||
        simulation.call.gas.maxCost > input.reviewedGasMax
      ) {
        throw new FlowError(
          "quote-stale",
          "simulation",
          "The reward amount, destination, or maximum gas changed. Review the refreshed claim before signing.",
          ["refresh-quote"],
          true,
        );
      }

      const receipt = await this.sendSimulation(simulation, {
        stage: "action",
        allowedTargets: [config.rewardsAddress],
        expectedActions: "claimRewards",
        nativeGasBalance: latest.nativeGasBalance,
        signal,
      });
      const verification = await this.waitForProtocolEffect(
        effect,
        receipt,
        simulation.call.callFingerprint,
        signal,
      );
      if (verification.evidence.kind !== "reward") {
        throw new FlowError(
          "verification-timeout",
          "verification",
          "The receipt is final, but the updated reward checkpoint is not visible yet.",
          ["reconcile-transaction", "wait"],
          true,
        );
      }
      this.finalized(receipt);
      this.progress(
        "succeeded",
        "Reward claim and updated checkpoint verified on-chain.",
        receipt.transactionHash,
        receipt.replacements,
      );
      return { receipt, verification };
    } catch (error) {
      throw this.fail(error, currentErrorStage(error));
    }
  }

  async executeSettlementClaim(input: {
    position: PositionSnapshot;
    request: SettlementRequest;
    reviewedEffect: Extract<ExpectedEffect, { kind: "request-claimed" }>;
    reviewedGasMax: bigint;
    signal?: AbortSignal;
  }): Promise<TransactionResult> {
    const { config, gateway } = this.options;
    const { position, request, signal } = input;
    try {
      this.progress("validating", "Checking whether this request is claimable…");
      const session = this.connectedSession(position.account);
      validatePosition(config, session.account, position);
      validateSettlementIdentity(request, config, session.account);
      validateSettlementRequests([request], config, session.account);
      await this.verifyDeploymentAndCode([config.vaultAddress], signal);

      const latest = await gateway.refreshSettlementRequest(request.key, signal);
      if (!latest) {
        throw new FlowError(
          "operation-unavailable",
          "validation",
          "This request is not claimable yet. Refresh its settlement status later.",
          ["wait", "retry-rpc"],
          true,
        );
      }
      validateSettlementRequests([latest], config, session.account);
      if (!isClaimable(latest)) {
        throw new FlowError(
          "operation-unavailable",
          "validation",
          "This request is not claimable yet. Refresh its settlement status later.",
          ["wait", "retry-rpc"],
          true,
        );
      }

      const latestPosition = await gateway.readPosition(session.account, signal);
      validatePosition(config, session.account, latestPosition);

      this.progress("simulating", "Simulating the settlement claim…");
      const simulation = await gateway
        .simulateSettlementClaim(latest, signal)
        .catch((error: unknown) => {
          throw normalizeFlowError(error, "simulation");
        });
      const effect = simulation.call.expectedEffect;
      if (
        effect.kind !== "request-claimed" ||
        !sameAddress(effect.account, session.account) ||
        effect.direction !== latest.direction ||
        !sameAddress(effect.controller, session.account) ||
        !sameAddress(effect.receiver, session.account) ||
        effect.assets <= 0n ||
        effect.shares <= 0n ||
        simulation.call.action !== settlementProtocolAction(effect.operation) ||
        (latest.direction === "deposit" &&
          !["deposit", "mint"].includes(effect.operation)) ||
        (latest.direction === "redeem" &&
          !["withdraw", "redeem"].includes(effect.operation))
      ) {
        throw semanticSimulationError("The settlement claim does not match this request.");
      }
      validateSimulatedEventSender(effect, session.account, simulation.call.to);
      const claimsFullPool =
        latest.direction === "deposit"
          ? effect.assets === latest.claimableAssets
          : effect.shares === latest.claimableShares;
      if (
        !claimsFullPool ||
        !sameExpectedEffect(effect, input.reviewedEffect) ||
        simulation.call.gas.maxCost > input.reviewedGasMax
      ) {
        throw new FlowError(
          "quote-stale",
          "simulation",
          "The claimable amount, settlement method, destination, or maximum gas changed. Review the refreshed claim before signing.",
          ["refresh-quote"],
          true,
        );
      }

      const receipt = await this.sendSimulation(simulation, {
        stage: "action",
        allowedTargets: config.vaultCallTargets,
        expectedActions:
          latest.direction === "deposit"
            ? ["claimDeposit", "claimMint"]
            : ["claimWithdraw", "claimRedeem"],
        nativeGasBalance: latestPosition.nativeGasBalance,
        signal,
      });
      const verification = await this.waitForProtocolEffect(
        effect,
        receipt,
        simulation.call.callFingerprint,
        signal,
      );
      this.finalized(receipt);
      this.progress(
        "succeeded",
        "Settlement claim verified on-chain.",
        receipt.transactionHash,
        receipt.replacements,
      );
      return { receipt, verification };
    } catch (error) {
      throw this.fail(error, currentErrorStage(error));
    }
  }

  /** Reconciles a persisted hash without ever submitting a second transaction. */
  async reconcile(
    input: ReconciliationInput,
    signal?: AbortSignal,
  ): Promise<TransactionResult> {
    try {
      this.connectedSession(effectAccount(input.expectedEffect));
      this.progress("confirming", "Resuming confirmation from the existing transaction…", input.hash);
      const receipt = await this.waitForReceipt(
        input.hash,
        input.callFingerprint,
        input.expectedEffect,
        signal,
      );
      const verification = await this.waitForProtocolEffect(
        input.expectedEffect,
        receipt,
        input.callFingerprint,
        signal,
      );
      if (input.expectedEffect.kind !== "request-recorded") {
        this.finalized(receipt);
      }
      this.progress(
        input.expectedEffect.kind === "request-recorded"
          ? "request-recorded"
          : "succeeded",
        input.expectedEffect.kind === "request-recorded"
          ? "Request confirmed on-chain. Settlement remains pending or claimable."
          : "Existing transaction reconciled and verified on-chain.",
        receipt.transactionHash,
        receipt.replacements,
      );
      return { receipt, verification };
    } catch (error) {
      throw this.fail(error, currentErrorStage(error));
    }
  }

  private async ensureAllowance(
    requirement: AllowanceRequirement,
    position: PositionSnapshot,
    signal?: AbortSignal,
  ): Promise<PositionSnapshot> {
    const { config, gateway } = this.options;
    const session = this.connectedSession(requirement.owner);
    let allowance = await gateway.readAllowance(requirement, signal);
    if (allowance !== requirement.current) {
      throw new FlowError(
        "allowance-changed",
        "approval",
        "The asset allowance changed after the quote was prepared. Refresh before signing.",
        ["reapprove", "refresh-quote"],
        true,
      );
    }
    if (allowance >= requirement.required) return position;

    await this.verifyDeploymentAndCode([requirement.token.address], signal);

    // ERC-20 advises resetting a non-zero allowance before changing it to a new
    // non-zero amount. This also makes the user's exact-allowance choice explicit.
    if (allowance > 0n) {
      this.progress("approving", "Resetting the previous allowance safely…");
      const reset = await gateway
        .simulateApproval(requirement, 0n, signal)
        .catch((error: unknown) => {
          throw normalizeFlowError(error, "approval");
        });
      if (reset.result !== true) {
        throw semanticSimulationError("The token rejected the allowance reset simulation.");
      }
      validateApprovalEffect(reset.call.expectedEffect, requirement, 0n);
      const resetReceipt = await this.sendSimulation(reset, {
        stage: "approval",
        allowedTargets: [requirement.token.address],
        expectedActions: "approve",
        nativeGasBalance: position.nativeGasBalance,
        signal,
      });
      allowance = await gateway.readAllowance(requirement, signal);
      if (allowance !== 0n) {
        throw new FlowError(
          "allowance-changed",
          "approval",
          "The token allowance did not reset to zero. Refresh before trying again.",
          ["reapprove", "refresh-quote"],
          true,
        );
      }
      this.finalized(resetReceipt);
      position = await gateway.readPosition(session.account, signal);
    }

    this.progress("approving", "Requesting an exact asset allowance…");
    const approval = await gateway
      .simulateApproval(
        { ...requirement, current: allowance },
        requirement.required,
        signal,
      )
      .catch((error: unknown) => {
        throw normalizeFlowError(error, "approval");
      });
    if (approval.result !== true) {
      throw semanticSimulationError("The token rejected the approval simulation.");
    }
    validateApprovalEffect(approval.call.expectedEffect, requirement, requirement.required);
    const approvalReceipt = await this.sendSimulation(approval, {
      stage: "approval",
      allowedTargets: [requirement.token.address],
      expectedActions: "approve",
      nativeGasBalance: position.nativeGasBalance,
      signal,
    });

    const updatedAllowance = await gateway.readAllowance(requirement, signal);
    if (updatedAllowance !== requirement.required) {
      throw new FlowError(
        "allowance-changed",
        "approval",
        "The exact approved allowance was not observed before the vault transaction.",
        ["reapprove", "refresh-quote"],
        true,
      );
    }
    this.finalized(approvalReceipt);
    const latestPosition = await gateway.readPosition(session.account, signal);
    validatePosition(config, session.account, latestPosition);
    return latestPosition;
  }

  private async sendSimulation(
    simulation: SimulationProof<WalletRequest>,
    options: SendOptions,
  ): Promise<CanonicalReceipt> {
    const { config, gateway } = this.options;
    this.assertNotAborted(options.signal);
    const session = this.connectedSession(simulation.call.from);
    validatePreparedCall({
      call: simulation.call,
      simulatedAt: simulation.simulatedAt,
      config,
      session,
      allowedTargets: options.allowedTargets,
      expectedAction: options.expectedActions,
      expectedQuoteFingerprint: options.expectedQuoteFingerprint,
      nativeGasBalance: options.nativeGasBalance,
    });
    if (
      simulation.call.validUntil !== undefined &&
      simulation.call.validUntil <= simulation.simulatedAt.timestamp
    ) {
      throw new FlowError(
        "deadline-expired",
        "simulation",
        "The transaction deadline expired before signature.",
        ["refresh-quote"],
        true,
      );
    }
    if (
      options.expectedDeadline !== undefined &&
      simulation.call.validUntil !== options.expectedDeadline
    ) {
      throw semanticSimulationError(
        "The decoded transaction deadline does not match the reviewed deadline.",
      );
    }

    const code = await gateway.getCode(simulation.call.to, options.signal);
    validateContractCode(code, "transaction target");
    this.connectedSession(simulation.call.from);

    this.progress(
      "awaiting-signature",
      options.stage === "approval"
        ? "Review the exact allowance in your wallet."
        : "Review the simulated transaction in your wallet.",
    );
    this.signaturePending({
      callFingerprint: simulation.call.callFingerprint,
      expectedEffect: simulation.call.expectedEffect,
    });

    let hash: Hash;
    try {
      hash = await gateway.sendTransaction(simulation.call, options.signal);
    } catch (error) {
      const normalized = normalizeFlowError(error, "signature");
      if (normalized.code === "user-rejected") {
        this.signatureRejected(simulation.call.callFingerprint);
      }
      throw normalized;
    }
    this.progress(
      "submitted",
      options.stage === "approval"
        ? "Allowance submitted. Waiting for a canonical receipt…"
        : "Transaction submitted. Waiting for a canonical receipt…",
      hash,
    );
    this.broadcast({
      hash,
      callFingerprint: simulation.call.callFingerprint,
      expectedEffect: simulation.call.expectedEffect,
    });
    return this.waitForReceipt(
      hash,
      simulation.call.callFingerprint,
      simulation.call.expectedEffect,
      options.signal,
    );
  }

  private async waitForReceipt(
    hash: Hash,
    callFingerprint: Hash,
    expectedEffect: ExpectedEffect,
    signal?: AbortSignal,
  ): Promise<CanonicalReceipt> {
    const replacements: TransactionReplacement[] = [];
    const persistedReplacementHashes = new Set<string>();
    let activeHash = hash;
    this.progress("confirming", "Confirming on-chain…", activeHash, replacements);
    let receipt: CanonicalReceipt;
    try {
      receipt = await this.options.gateway.waitForCanonicalReceipt(hash, {
        confirmations: this.options.config.finalityConfirmations,
        callFingerprint,
        signal,
        onReplacement: (replacement) => {
          replacements.push(replacement);
          activeHash = replacement.transactionHash;
          if (replacement.sameSemanticCall && replacement.reason !== "cancelled") {
            this.replaced(replacement.previousHash, {
              hash: replacement.transactionHash,
              callFingerprint,
              expectedEffect,
            });
            persistedReplacementHashes.add(
              replacement.transactionHash.toLowerCase(),
            );
          }
          const message =
            replacement.reason === "cancelled"
              ? "Wallet replacement cancelled the transaction."
              : replacement.reason === "repriced"
                ? "Transaction repriced. Confirming the replacement…"
                : "Transaction replaced. Verifying the replacement…";
          this.progress("confirming", message, activeHash, [...replacements]);
        },
      });
    } catch (error) {
      const normalized = normalizeFlowError(error, "receipt");
      this.progress("failed", normalized.message, activeHash, replacements, normalized);
      throw normalized;
    }

    validateCanonicalReceiptShape(receipt);
    const lineage = receipt.replacements.length ? receipt.replacements : replacements;
    for (const replacement of lineage) {
      if (replacement.sameSemanticCall && replacement.reason !== "cancelled") {
        if (persistedReplacementHashes.has(replacement.transactionHash.toLowerCase())) {
          continue;
        }
        this.replaced(replacement.previousHash, {
          hash: replacement.transactionHash,
          callFingerprint,
          expectedEffect,
        });
      }
    }
    const terminalHash = lineage.at(-1)?.transactionHash ?? hash;
    if (receipt.transactionHash !== terminalHash) {
      throw new FlowError(
        "submission-uncertain",
        "receipt",
        "The canonical receipt does not match the terminal replacement hash. Reconcile before retrying.",
        ["reconcile-transaction", "wait"],
        true,
      );
    }
    if (!receipt.canonical) {
      throw new FlowError(
        "reorg",
        "finality",
        "The transaction receipt was removed by a chain reorganization. Its status needs reconciliation.",
        ["reconcile-transaction", "wait"],
        true,
      );
    }
    if (receipt.confirmations < this.options.config.finalityConfirmations) {
      throw new FlowError(
        "transaction-dropped",
        "finality",
        "The transaction has not reached the configured finality threshold.",
        ["reconcile-transaction", "wait"],
        true,
      );
    }
    const normalizedReceipt = { ...receipt, replacements: lineage };
    const cancelled = lineage.find((item) => item.reason === "cancelled");
    if (cancelled) {
      this.finalized(normalizedReceipt);
      throw new FlowError(
        "transaction-cancelled",
        "receipt",
        "The transaction was cancelled by a canonical wallet replacement.",
        ["retry-simulation", "refresh-quote"],
        true,
      );
    }
    const changed = lineage.find((item) => !item.sameSemanticCall);
    if (changed) {
      this.finalized(normalizedReceipt);
      throw new FlowError(
        "transaction-replaced",
        "receipt",
        "A canonical replacement changed the transaction details. The original action did not execute.",
        ["refresh-quote"],
        true,
      );
    }
    if (receipt.status !== "success") {
      this.finalized(normalizedReceipt);
      throw new FlowError(
        "transaction-reverted",
        "receipt",
        "The canonical transaction reverted. Your form values are still available.",
        ["refresh-quote", "retry-simulation"],
        true,
      );
    }
    return normalizedReceipt;
  }

  private async waitForProtocolEffect(
    effect: ExpectedEffect,
    receipt: CanonicalReceipt,
    callFingerprint: Hash,
    signal?: AbortSignal,
  ): Promise<Extract<ProtocolVerification, { status: "observed" }>> {
    this.progress(
      "verifying",
      "Receipt confirmed. Verifying the final protocol state…",
      receipt.transactionHash,
      receipt.replacements,
    );
    for (let attempt = 0; attempt < this.maximumAttempts; attempt += 1) {
      this.assertNotAborted(signal, "verification");
      const result = await this.options.gateway.verifyProtocolEffect(
        effect,
        receipt,
        signal,
      ).catch((error: unknown) => {
        throw normalizeFlowError(error, "verification");
      });
      if (result.status === "observed") {
        validateProtocolEvidence(effect, result.evidence, receipt, this.options.config);
        const rechecked = await this.options.gateway
          .waitForCanonicalReceipt(receipt.transactionHash, {
            confirmations: this.options.config.finalityConfirmations,
            callFingerprint,
            signal,
          })
          .catch((error: unknown) => {
            throw normalizeFlowError(error, "verification");
          });
        validateCanonicalReceiptShape(rechecked);
        if (
          !rechecked.canonical ||
          rechecked.status !== "success" ||
          rechecked.confirmations < this.options.config.finalityConfirmations ||
          rechecked.transactionHash.toLowerCase() !==
            receipt.transactionHash.toLowerCase() ||
          rechecked.block.number !== receipt.block.number ||
          rechecked.block.hash.toLowerCase() !== receipt.block.hash.toLowerCase()
        ) {
          throw new FlowError(
            "reorg",
            "verification",
            "The receipt changed while protocol state was being verified. Reconcile its canonical status before retrying.",
            ["reconcile-transaction", "wait"],
            true,
          );
        }
        return result;
      }
      if (result.status === "contradicted") {
        throw new FlowError(
          "protocol-contradicted",
          "verification",
          result.message,
          ["reconcile-transaction", "contact-support"],
          true,
        );
      }
      if (attempt + 1 < this.maximumAttempts) {
        try {
          await abortableDelay(this.pollMilliseconds, signal);
        } catch (error) {
          throw normalizeFlowError(error, "verification");
        }
      }
    }
    throw new FlowError(
      "verification-timeout",
      "verification",
      "The receipt is final, but the protocol state is still processing. Resume verification before sending another transaction.",
      ["reconcile-transaction", "wait"],
      true,
    );
  }

  private async verifyDeploymentAndCode(
    addresses: readonly Address[],
    signal?: AbortSignal,
  ): Promise<void> {
    const verification = await this.options.gateway.verifyDeployment(signal);
    validateVerifiedDeployment(this.options.config, verification);
    for (const address of addresses) {
      const code = await this.options.gateway.getCode(address, signal);
      validateContractCode(code, "contract");
    }
  }

  private assertQuoteStillAccepted(
    quote: VaultQuote,
    acknowledgement: RiskAcknowledgement,
    position: PositionSnapshot,
    intent: VaultIntent,
  ): void {
    if (quote.fingerprint !== acknowledgement.quoteFingerprint) {
      throw new FlowError(
        "quote-stale",
        "validation",
        "On-chain values changed since review. Review the refreshed quote before signing.",
        ["refresh-quote"],
        true,
      );
    }
    validateReview(
      {
        config: this.options.config,
        session: this.connectedSession(intent.account),
        position,
        intent,
        quote,
        acknowledgement,
      },
      {
        // executeVaultAction already validated the acknowledgement against the
        // quote the user actually reviewed. A later same-fingerprint quote may be
        // observed in a newer block without changing any confirmation-critical term.
        acknowledgementAlreadyValidated: true,
      },
    );
  }

  private broadcast(input: ReconciliationInput): void {
    try {
      this.options.onBroadcast?.(input);
    } catch {
      // Device persistence is best-effort and must never interrupt a transaction
      // that the wallet has already broadcast. The hash remains in progress state.
    }
  }

  private signaturePending(input: PendingSubmissionInput): void {
    try {
      this.options.onSignaturePending?.(input);
    } catch {
      // The UI also keeps an in-memory lock; persistence is best-effort.
    }
  }

  private signatureRejected(callFingerprint: Hash): void {
    try {
      this.options.onSignatureRejected?.(callFingerprint);
    } catch {
      // A definitive wallet rejection is not changed by local cleanup failure.
    }
  }

  private replaced(previousHash: Hash, input: ReconciliationInput): void {
    try {
      if (this.options.onReplacement) {
        this.options.onReplacement(previousHash, input);
      } else {
        this.options.onBroadcast?.(input);
      }
    } catch {
      // Persistence cannot change the status of an already broadcast replacement.
    }
  }

  private finalized(receipt: CanonicalReceipt): void {
    try {
      this.options.onFinalized?.(receipt);
    } catch {
      // Local cleanup failure cannot invalidate an already verified protocol effect.
    }
  }

  private validateSimulationEffect(
    effect: ExpectedEffect,
    intent: VaultIntent,
    quote: VaultQuote,
  ): void {
    if (quote.execution === "atomic") {
      if (effect.kind !== "position-updated" || !sameAddress(effect.account, intent.account)) {
        throw semanticSimulationError("The simulated position change does not match the review.");
      }
      if (quote.protection.kind !== "enforced") {
        throw semanticSimulationError("The simulated action has no enforced transaction bound.");
      }
      const limit = quote.protection.limit;
      const matches =
        (quote.action === "deposit" &&
          effect.action === "deposit" &&
          limit.kind === "minimum-output" &&
          effect.assetsIn === quote.assetsIn &&
          effect.minimumSharesOut === limit.amount &&
          sameAddress(effect.receiver, intent.receiver)) ||
        (quote.action === "mint" &&
          effect.action === "mint" &&
          limit.kind === "maximum-input" &&
          effect.sharesOut === quote.sharesOut &&
          effect.maximumAssetsIn === limit.amount &&
          sameAddress(effect.receiver, intent.receiver)) ||
        (quote.action === "withdraw" &&
          effect.action === "withdraw" &&
          limit.kind === "maximum-input" &&
          effect.assetsOut === quote.assetsOut &&
          effect.maximumSharesIn === limit.amount &&
          sameAddress(effect.receiver, intent.receiver) &&
          sameAddress(effect.owner, intent.owner)) ||
        (quote.action === "redeem" &&
          effect.action === "redeem" &&
          limit.kind === "minimum-output" &&
          effect.sharesIn === quote.sharesIn &&
          effect.minimumAssetsOut === limit.amount &&
          sameAddress(effect.receiver, intent.receiver) &&
          sameAddress(effect.owner, intent.owner));
      if (!matches) {
        throw semanticSimulationError(
          "The decoded amount, roles, or slippage bound do not match the review.",
        );
      }
      return;
    }
    const direction = quote.action === "deposit" ? "deposit" : "redeem";
    if (quote.protection.kind !== "enforced") {
      throw semanticSimulationError("The request has no decoded on-chain protection.");
    }
    if (
      effect.kind !== "request-recorded" ||
      effect.direction !== direction ||
      !sameAddress(effect.account, intent.account) ||
      !sameAddress(effect.controller, intent.controller) ||
      !sameAddress(effect.owner, intent.owner) ||
      effect.deadline !== quote.protection.deadline ||
      effect.limit.kind !== quote.protection.limit.kind ||
      effect.limit.amount !== quote.protection.limit.amount ||
      (effect.direction === "deposit" &&
        (quote.action !== "deposit" || effect.requestedAssets !== quote.requestedAssets)) ||
      (effect.direction === "redeem" &&
        (quote.action !== "redeem" || effect.requestedShares !== quote.requestedShares))
    ) {
      throw semanticSimulationError("The simulated request does not match the review.");
    }
  }

  private connectedSession(
    expectedAccount?: Address,
  ): Extract<WalletSession, { status: "connected" }> {
    const session = this.options.getSession();
    validateConnectedSession(session, this.options.config, expectedAccount);
    return session;
  }

  private progress(
    stage: TransactionProgress["stage"],
    message: string,
    transactionHash?: Hash,
    replacements?: readonly TransactionReplacement[],
    error?: FlowError,
  ): void {
    try {
      this.options.onProgress?.({
        stage,
        message,
        transactionHash,
        replacements,
        error,
      });
    } catch {
      // Rendering callbacks are outside the transaction trust boundary.
    }
  }

  private fail(error: unknown, stage: Parameters<typeof normalizeFlowError>[1]): FlowError {
    const normalized = normalizeFlowError(error, stage);
    this.progress("failed", normalized.message, undefined, undefined, normalized);
    return normalized;
  }

  private assertNotAborted(
    signal?: AbortSignal,
    stage: "validation" | "verification" = "validation",
  ): void {
    if (!signal?.aborted) return;
    if (stage === "verification") {
      throw new FlowError(
        "submission-uncertain",
        "verification",
        "Verification was interrupted after submission. Reconcile the existing transaction before sending again.",
        ["reconcile-transaction", "wait"],
        true,
      );
    }
    throw new FlowError(
      "rpc-unavailable",
      "validation",
      "The request was stopped. Your form values are still available.",
      ["retry-rpc"],
      true,
    );
  }
}

function expectedVaultActions(quote: VaultQuote): readonly ProtocolAction[] {
  if (quote.execution === "atomic") return [quote.action];
  return [quote.action === "deposit" ? "requestDeposit" : "requestRedeem"];
}

function validateApprovalEffect(
  effect: ExpectedEffect,
  requirement: AllowanceRequirement,
  required: bigint,
): void {
  const amountMatches =
    required === 0n
      ? effect.kind === "allowance-equals" && effect.amount === 0n
      : effect.kind === "allowance-at-least" && effect.required === required;
  const identityMatches =
    (effect.kind === "allowance-at-least" || effect.kind === "allowance-equals") &&
    sameAddress(effect.token, requirement.token.address) &&
    sameAddress(effect.owner, requirement.owner) &&
    sameAddress(effect.spender, requirement.spender);
  if (!amountMatches || !identityMatches) {
    throw semanticSimulationError("The simulated approval does not match the reviewed allowance.");
  }
}

function validateSettlementIdentity(
  request: SettlementRequest,
  config: DeploymentConfig,
  account: Address,
): void {
  if (
    request.key.chainId !== config.chainId ||
    !sameAddress(request.key.vault, config.vaultAddress) ||
    !sameAddress(request.key.controller, account)
  ) {
    throw new FlowError(
      "invalid-contract",
      "validation",
      "This settlement request belongs to a different account, chain, or vault.",
      ["reconnect-wallet", "contact-support"],
      false,
    );
  }
}

function effectAccount(effect: ExpectedEffect): Address {
  return effect.kind === "allowance-at-least" || effect.kind === "allowance-equals"
    ? effect.owner
    : effect.account;
}

function isClaimable(request: SettlementRequest): boolean {
  return request.direction === "deposit"
    ? request.claimableAssets > 0n
    : request.claimableShares > 0n;
}

function validateSimulatedEventSender(
  effect: ExpectedEffect,
  account: Address,
  callTarget: Address,
): void {
  if (
    effect.kind !== "position-updated" &&
    effect.kind !== "request-recorded" &&
    effect.kind !== "request-claimed"
  ) {
    return;
  }
  if (
    !sameAddress(effect.eventSender, account) &&
    !sameAddress(effect.eventSender, callTarget)
  ) {
    throw semanticSimulationError(
      "The simulated vault event sender is not the account or reviewed protected entry point.",
    );
  }
}

function settlementProtocolAction(operation: VaultAction): ProtocolAction {
  switch (operation) {
    case "deposit":
      return "claimDeposit";
    case "mint":
      return "claimMint";
    case "withdraw":
      return "claimWithdraw";
    case "redeem":
      return "claimRedeem";
  }
}

function validateProtocolEvidence(
  expected: ExpectedEffect,
  evidence: ProtocolEvidence,
  receipt: CanonicalReceipt,
  config: DeploymentConfig,
): void {
  switch (expected.kind) {
    case "position-updated": {
      if (evidence.kind !== "position") {
        throw verificationMismatch("The updated vault position was not proven.");
      }
      assertEvidenceEvent(evidence.event, receipt, config.vaultAddress);
      validatePosition(config, expected.account, evidence.position);
      assertEvidenceBlock(evidence.position.observedAt.number, receipt);
      const identityMatches =
        evidence.action === expected.action &&
        sameAddress(evidence.caller, expected.eventSender) &&
        sameAddress(evidence.receiver, expected.receiver) &&
        sameAddress(
          evidence.owner,
          expected.action === "deposit" || expected.action === "mint"
            ? expected.receiver
            : expected.owner,
        );
      const amountsMatch =
        (expected.action === "deposit" &&
          evidence.assets === expected.assetsIn &&
          evidence.shares >= expected.minimumSharesOut) ||
        (expected.action === "mint" &&
          evidence.shares === expected.sharesOut &&
          evidence.assets <= expected.maximumAssetsIn) ||
        (expected.action === "withdraw" &&
          evidence.assets === expected.assetsOut &&
          evidence.shares <= expected.maximumSharesIn) ||
        (expected.action === "redeem" &&
          evidence.shares === expected.sharesIn &&
          evidence.assets >= expected.minimumAssetsOut);
      if (
        !identityMatches ||
        !amountsMatch ||
        evidence.assets <= 0n ||
        evidence.shares <= 0n ||
        !isUint256(evidence.assets) ||
        !isUint256(evidence.shares)
      ) {
        throw verificationMismatch(
          "The canonical vault event does not satisfy the reviewed amount and slippage bounds.",
        );
      }
      return;
    }
    case "request-recorded": {
      if (evidence.kind !== "request") {
        throw verificationMismatch("The settlement request was not proven.");
      }
      assertEvidenceEvent(evidence.event, receipt, config.vaultAddress);
      validateSettlementIdentity(evidence.request, config, expected.account);
      validateSettlementRequests([evidence.request], config, expected.account);
      assertEvidenceBlock(evidence.request.observedAt.number, receipt);
      const requestedAmount =
        expected.direction === "deposit"
          ? expected.requestedAssets
          : expected.requestedShares;
      if (
        evidence.direction !== expected.direction ||
        !sameAddress(evidence.caller, expected.eventSender) ||
        !sameAddress(evidence.controller, expected.controller) ||
        !sameAddress(evidence.owner, expected.owner) ||
        evidence.requestedAmount !== requestedAmount ||
        !isUint256(evidence.requestedAmount) ||
        !isUint256(evidence.deadline) ||
        !isUint256(evidence.limit.amount) ||
        evidence.deadline !== expected.deadline ||
        evidence.limit.kind !== expected.limit.kind ||
        evidence.limit.amount !== expected.limit.amount ||
        evidence.request.direction !== expected.direction ||
        evidence.request.sourceTransactionHash.toLowerCase() !==
          receipt.transactionHash.toLowerCase()
      ) {
        throw verificationMismatch(
          "The indexed request does not belong to this canonical transaction.",
        );
      }
      const representedAmount =
        evidence.request.direction === "deposit"
          ? evidence.request.pendingAssets + evidence.request.claimableAssets
          : evidence.request.pendingShares + evidence.request.claimableShares;
      if (representedAmount < requestedAmount) {
        throw verificationMismatch(
          "The indexed request does not yet include the submitted amount.",
        );
      }
      return;
    }
    case "request-claimed":
      if (evidence.kind !== "settlement") {
        throw verificationMismatch("The settlement state change was not proven.");
      }
      assertEvidenceEvent(evidence.event, receipt, config.vaultAddress);
      validatePosition(config, expected.account, evidence.position);
      assertEvidenceBlock(evidence.position.observedAt.number, receipt);
      if (
        evidence.direction !== expected.direction ||
        evidence.operation !== expected.operation ||
        !sameAddress(evidence.caller, expected.eventSender) ||
        !sameAddress(evidence.controller, expected.controller) ||
        !sameAddress(evidence.receiver, expected.receiver) ||
        evidence.assets !== expected.assets ||
        evidence.shares !== expected.shares ||
        !isUint256(evidence.assets) ||
        !isUint256(evidence.shares)
      ) {
        throw verificationMismatch(
          "The canonical settlement event does not match the reviewed claim.",
        );
      }
      if (evidence.request) {
        validateSettlementIdentity(evidence.request, config, expected.account);
        validateSettlementRequests([evidence.request], config, expected.account);
        if (evidence.request.direction !== expected.direction) {
          throw verificationMismatch("The remaining request has a different direction.");
        }
      }
      return;
    case "reward-checkpoint-advanced":
      if (evidence.kind !== "reward") {
        throw verificationMismatch("The updated reward checkpoint was not proven.");
      }
      assertEvidenceEvent(evidence.event, receipt, config.rewardsAddress);
      validatePosition(config, expected.account, evidence.position);
      assertEvidenceBlock(evidence.checkpoint.observedAt.number, receipt);
      if (
        !sameAddress(evidence.account, expected.account) ||
        !sameAddress(evidence.receiver, expected.receiver) ||
        !sameAddress(evidence.rewardToken, expected.rewardToken) ||
        evidence.claimedAmount !== expected.claimableAmount ||
        !isUint256(evidence.claimedAmount) ||
        evidence.previousCheckpointId !== expected.previousCheckpointId ||
        evidence.checkpoint.id === expected.previousCheckpointId ||
        evidence.position.rewardCheckpoint.id !== evidence.checkpoint.id
      ) {
        throw verificationMismatch("The reward checkpoint did not advance.");
      }
      return;
    case "allowance-at-least":
      if (
        evidence.kind !== "allowance" ||
        !sameAddress(evidence.token, expected.token) ||
        !sameAddress(evidence.owner, expected.owner) ||
        !sameAddress(evidence.spender, expected.spender) ||
        evidence.approvedAmount !== expected.required ||
        evidence.allowance < expected.required ||
        !isUint256(evidence.approvedAmount) ||
        !isUint256(evidence.allowance)
      ) {
        throw verificationMismatch("The requested allowance was not observed.");
      }
      assertEvidenceEvent(evidence.event, receipt, expected.token);
      return;
    case "allowance-equals":
      if (
        evidence.kind !== "allowance" ||
        !sameAddress(evidence.token, expected.token) ||
        !sameAddress(evidence.owner, expected.owner) ||
        !sameAddress(evidence.spender, expected.spender) ||
        evidence.approvedAmount !== expected.amount ||
        evidence.allowance !== expected.amount ||
        !isUint256(evidence.approvedAmount) ||
        !isUint256(evidence.allowance)
      ) {
        throw verificationMismatch("The exact allowance was not observed.");
      }
      assertEvidenceEvent(evidence.event, receipt, expected.token);
      return;
  }
}

function sameExpectedEffect(a: ExpectedEffect, b: ExpectedEffect): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "position-updated": {
      if (b.kind !== "position-updated" || a.action !== b.action) return false;
      const base =
        sameAddress(a.account, b.account) &&
        sameAddress(a.eventSender, b.eventSender) &&
        sameAddress(a.receiver, b.receiver);
      if (!base) return false;
      switch (a.action) {
        case "deposit":
          return (
            b.action === "deposit" &&
            a.assetsIn === b.assetsIn &&
            a.minimumSharesOut === b.minimumSharesOut
          );
        case "mint":
          return (
            b.action === "mint" &&
            a.sharesOut === b.sharesOut &&
            a.maximumAssetsIn === b.maximumAssetsIn
          );
        case "withdraw":
          return (
            b.action === "withdraw" &&
            sameAddress(a.owner, b.owner) &&
            a.assetsOut === b.assetsOut &&
            a.maximumSharesIn === b.maximumSharesIn
          );
        case "redeem":
          return (
            b.action === "redeem" &&
            sameAddress(a.owner, b.owner) &&
            a.sharesIn === b.sharesIn &&
            a.minimumAssetsOut === b.minimumAssetsOut
          );
      }
    }
    case "request-recorded":
      return (
        b.kind === "request-recorded" &&
        a.direction === b.direction &&
        sameAddress(a.account, b.account) &&
        sameAddress(a.eventSender, b.eventSender) &&
        sameAddress(a.controller, b.controller) &&
        sameAddress(a.owner, b.owner) &&
        a.deadline === b.deadline &&
        a.limit.kind === b.limit.kind &&
        a.limit.amount === b.limit.amount &&
        (a.direction === "deposit"
          ? b.direction === "deposit" && a.requestedAssets === b.requestedAssets
          : b.direction === "redeem" && a.requestedShares === b.requestedShares)
      );
    case "request-claimed":
      return (
        b.kind === "request-claimed" &&
        sameAddress(a.account, b.account) &&
        sameAddress(a.eventSender, b.eventSender) &&
        a.direction === b.direction &&
        a.operation === b.operation &&
        sameAddress(a.controller, b.controller) &&
        sameAddress(a.receiver, b.receiver) &&
        a.assets === b.assets &&
        a.shares === b.shares
      );
    case "reward-checkpoint-advanced":
      return (
        b.kind === "reward-checkpoint-advanced" &&
        sameAddress(a.account, b.account) &&
        a.previousCheckpointId === b.previousCheckpointId &&
        sameAddress(a.receiver, b.receiver) &&
        sameAddress(a.rewardToken, b.rewardToken) &&
        a.claimableAmount === b.claimableAmount
      );
    case "allowance-at-least":
      return (
        b.kind === "allowance-at-least" &&
        sameAddress(a.token, b.token) &&
        sameAddress(a.owner, b.owner) &&
        sameAddress(a.spender, b.spender) &&
        a.required === b.required
      );
    case "allowance-equals":
      return (
        b.kind === "allowance-equals" &&
        sameAddress(a.token, b.token) &&
        sameAddress(a.owner, b.owner) &&
        sameAddress(a.spender, b.spender) &&
        a.amount === b.amount
      );
  }
}

function assertEvidenceBlock(observedBlock: bigint, receipt: CanonicalReceipt): void {
  if (observedBlock < receipt.block.number) {
    throw verificationMismatch(
      "The supplied state snapshot predates the canonical transaction receipt.",
    );
  }
}

function validateCanonicalReceiptShape(receipt: CanonicalReceipt): void {
  const validReplacement = (replacement: TransactionReplacement) =>
    ["repriced", "replaced", "cancelled"].includes(replacement.reason) &&
    isHash(replacement.previousHash) &&
    isHash(replacement.transactionHash) &&
    typeof replacement.sameSemanticCall === "boolean";
  if (
    !isHash(receipt.transactionHash) ||
    !isHash(receipt.block.hash) ||
    !isUint256(receipt.block.number) ||
    !isUint256(receipt.block.timestamp) ||
    !["success", "reverted"].includes(receipt.status) ||
    !Number.isSafeInteger(receipt.confirmations) ||
    receipt.confirmations < 0 ||
    typeof receipt.canonical !== "boolean" ||
    !Array.isArray(receipt.replacements) ||
    !receipt.replacements.every(validReplacement)
  ) {
    throw new FlowError(
      "submission-uncertain",
      "receipt",
      "The RPC returned a malformed transaction receipt. Reconcile the known hash before retrying.",
      ["reconcile-transaction", "retry-rpc"],
      true,
    );
  }
}

function isUint256(value: unknown): value is bigint {
  return typeof value === "bigint" && value >= 0n && value <= UINT256_MAX;
}

function assertEvidenceEvent(
  event: EventReference,
  receipt: CanonicalReceipt,
  expectedEmitter: Address,
): void {
  if (
    !isHash(event.transactionHash) ||
    !isAddress(event.emitter) ||
    !isHash(event.block.hash) ||
    event.transactionHash.toLowerCase() !== receipt.transactionHash.toLowerCase() ||
    !sameAddress(event.emitter, expectedEmitter) ||
    event.block.number !== receipt.block.number ||
    event.block.hash.toLowerCase() !== receipt.block.hash.toLowerCase() ||
    event.block.timestamp !== receipt.block.timestamp ||
    !Number.isSafeInteger(event.logIndex) ||
    event.logIndex < 0
  ) {
    throw verificationMismatch(
      "The protocol evidence does not match the canonical receipt event origin.",
    );
  }
}

function verificationMismatch(message: string): FlowError {
  return new FlowError(
    "verification-timeout",
    "verification",
    message,
    ["reconcile-transaction", "contact-support"],
    true,
  );
}

function semanticSimulationError(message: string): FlowError {
  return new FlowError(
    "simulation-reverted",
    "simulation",
    message,
    ["refresh-quote", "contact-support"],
    false,
  );
}

function titleCase(value: string): string {
  return `${value.charAt(0).toUpperCase()}${value.slice(1)}`;
}

function currentErrorStage(error: unknown): Parameters<typeof normalizeFlowError>[1] {
  return error instanceof FlowError ? error.stage : "validation";
}

function abortableDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timeout = globalThis.setTimeout(resolve, milliseconds);
    signal?.addEventListener(
      "abort",
      () => {
        globalThis.clearTimeout(timeout);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}
