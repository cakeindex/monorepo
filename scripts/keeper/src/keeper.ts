import { keccak256, toHex, type Hex } from "viem";

import {
  ACTION_NAMES,
  PHASE_NAMES,
  actionName,
  phaseName,
  type Clock,
  type CoreVerification,
  type DeploymentValidation,
  type EpochSnapshot,
  type ProtocolGateway,
  type SignedAction,
  systemClock,
} from "./domain.ts";
import { type KeeperConfig, gasCapForAction } from "./config.ts";
import {
  KeeperError,
  errorClass,
  sanitizedErrorMessage,
  type FailureReason,
} from "./errors.ts";
import { type JournalRecord, KeeperJournal } from "./journal.ts";
import {
  type StructuredLogger,
  fieldsForAction,
  fieldsForSnapshot,
} from "./observability/logger.ts";
import { KeeperMetrics } from "./observability/metrics.ts";
import { type RetryOptions, withRetry } from "./retry.ts";

export type AlertType =
  | "accounting_read_failure"
  | "core_action_delayed"
  | "core_action_rejected"
  | "drawdown_risk_trip"
  | "low_gas"
  | "missed_rebalance_window"
  | "nonce_conflict"
  | "paused"
  | "repeated_failures"
  | "role_loss"
  | "stale_plan";

export interface KeeperAlert {
  readonly type: AlertType;
  readonly key: string;
  readonly severity: "warning" | "critical";
  readonly summary: string;
  readonly fields: Readonly<Record<string, unknown>>;
}

export interface AlertEmitter {
  emit(alert: KeeperAlert): Promise<void>;
  resolve?(key: string): Promise<void>;
  recordFailure?(input: {
    readonly context?: Readonly<Record<string, unknown>>;
    readonly failureKey: string;
    readonly reason: FailureReason;
    readonly severity?: "warning" | "critical";
    readonly summary?: string;
    readonly threshold: number;
  }): Promise<{ readonly consecutiveFailures: number }>;
  recordSuccess?(failureKey: string): Promise<void>;
}

export type CycleOutcome =
  | "dry_run"
  | "idle"
  | "submitted"
  | "verified"
  | "waiting"
  | "blocked";

export interface KeeperHooks {
  /** Test-only failpoint used to prove signed-before-broadcast recovery. */
  afterSignedPersisted?(record: JournalRecord): void | Promise<void>;
  /** Test-only failpoint used to prove mined-before-verification recovery. */
  afterMinedPersisted?(record: JournalRecord): void | Promise<void>;
}

export interface RebalanceKeeperOptions {
  /** False stops new signing/broadcast while allowing receipt/Core reconciliation. */
  readonly admissionAllowed?: () => boolean;
  readonly alerts: AlertEmitter;
  readonly clock?: Clock;
  readonly config: KeeperConfig;
  readonly gateway: ProtocolGateway;
  readonly hooks?: KeeperHooks;
  readonly journal: KeeperJournal;
  readonly logger: StructuredLogger;
  readonly metrics: KeeperMetrics;
  readonly random?: () => number;
}

const RECOVERY_ACTIONS = new Set([4, 6]); // cancel_stale, expire
const QUARANTINED_ADMISSION_REASONS = new Set<FailureReason>([
  "contract_revert",
  "deployment_mismatch",
  "gas_cap_exceeded",
  "invalid_configuration",
  "unknown_action",
]);

function admissionStateKey(snapshot: EpochSnapshot): Hex {
  return keccak256(
    toHex(
      JSON.stringify({
        action: snapshot.action,
        epoch: snapshot.epoch.toString(),
        phase: snapshot.phase,
        planHash: snapshot.planHash.toLowerCase(),
        stateHash: snapshot.stateHash.toLowerCase(),
        stateVersion: snapshot.stateVersion.toString(),
      }),
    ),
  );
}

function admissionPolicyKey(config: KeeperConfig): Hex {
  return keccak256(
    toHex(
      JSON.stringify({
        capsByAction: Object.entries(config.gas.capsByAction)
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([action, cap]) => [action, cap.toString()]),
        dryRun: config.dryRun,
        limitBufferBps: config.gas.limitBufferBps,
        maxFeePerGasWei: config.gas.maxFeePerGasWei.toString(),
        maxOperationsPerTransaction:
          config.gas.maxOperationsPerTransaction,
        minimumHypeBalanceWei: config.gas.minimumHypeBalanceWei.toString(),
      }),
    ),
  );
}

function failureFrom(error: unknown): {
  readonly reason: FailureReason;
  readonly retryable: boolean;
} {
  return error instanceof KeeperError
    ? { reason: error.reason, retryable: error.retryable }
    : { reason: "repeated_failure", retryable: false };
}

function sameObservedState(left: EpochSnapshot, right: EpochSnapshot): boolean {
  return (
    left.epoch === right.epoch &&
    left.phase === right.phase &&
    left.action === right.action &&
    left.stateVersion === right.stateVersion &&
    left.planHash.toLowerCase() === right.planHash.toLowerCase() &&
    left.stateHash.toLowerCase() === right.stateHash.toLowerCase()
  );
}

function actionMatchesSnapshot(record: JournalRecord, snapshot: EpochSnapshot): boolean {
  return (
    record.epoch === snapshot.epoch &&
    record.phase === snapshot.phase &&
    record.action === snapshot.action &&
    record.stateVersion === snapshot.stateVersion &&
    record.planHash.toLowerCase() === snapshot.planHash.toLowerCase() &&
    record.stateHash.toLowerCase() === snapshot.stateHash.toLowerCase()
  );
}

function simulatedActionMatchesRecord(
  record: JournalRecord,
  action: Awaited<ReturnType<ProtocolGateway["simulateAction"]>>,
): boolean {
  return (
    record.epoch === action.epoch &&
    record.phase === action.phase &&
    record.action === action.action &&
    record.stateVersion === action.stateVersion &&
    record.planHash.toLowerCase() === action.planHash.toLowerCase() &&
    record.stateHash.toLowerCase() === action.stateHash.toLowerCase() &&
    record.actionKey.toLowerCase() === action.actionKey.toLowerCase() &&
    record.maxOperations === action.maxOperations
  );
}

function receiptMatches(
  stored: NonNullable<JournalRecord["receipt"]>,
  canonical: NonNullable<JournalRecord["receipt"]>,
): boolean {
  return (
    canonical.confirmed &&
    stored.transactionHash.toLowerCase() === canonical.transactionHash.toLowerCase() &&
    stored.blockHash.toLowerCase() === canonical.blockHash.toLowerCase() &&
    stored.blockNumber === canonical.blockNumber &&
    stored.success === canonical.success &&
    stored.gasUsed === canonical.gasUsed &&
    stored.effectiveGasPrice === canonical.effectiveGasPrice
  );
}

function deploymentIdentity(validation: DeploymentValidation): string {
  return JSON.stringify({
    chainId: validation.chainId,
    checkpointBlockHash: validation.checkpointBlockHash?.toLowerCase() ?? null,
    checkpointBlockNumber:
      validation.checkpointBlockNumber?.toString() ?? null,
    controller: validation.controller.toLowerCase(),
    controllerCodeHash: validation.controllerCodeHash.toLowerCase(),
    coreWriter: validation.coreWriter.toLowerCase(),
    coreWriterAccount: validation.coreWriterAccount.toLowerCase(),
    interfaceVersion: validation.interfaceVersion.toString(),
    keeper: validation.keeper.toLowerCase(),
    schema: 1,
    vault: validation.vault.toLowerCase(),
    vaultCodeHash: validation.vaultCodeHash.toLowerCase(),
  });
}

function secondsFromMilliseconds(milliseconds: number): bigint {
  return BigInt(Math.ceil(milliseconds / 1_000));
}

export class RebalanceKeeper {
  readonly #admissionAllowed: () => boolean;
  readonly #alerts: AlertEmitter;
  readonly #clock: Clock;
  readonly #config: KeeperConfig;
  readonly #gateway: ProtocolGateway;
  readonly #hooks: KeeperHooks;
  readonly #journal: KeeperJournal;
  readonly #logger: StructuredLogger;
  readonly #metrics: KeeperMetrics;
  readonly #random: () => number;
  readonly #admissionPolicyKey: Hex;
  #consecutiveFailures = 0;
  #accountingReadFailures = 0;
  #failureRecordedInCycle = false;
  #lastChainBlockNumber: bigint | undefined;
  #lastChainBlockTimestamp: bigint | undefined;
  #lastChainProgressAtMs: number | undefined;
  #cycleSnapshot: EpochSnapshot | undefined;
  #validation: DeploymentValidation | undefined;

  constructor(options: RebalanceKeeperOptions) {
    this.#admissionAllowed = options.admissionAllowed ?? (() => true);
    this.#alerts = options.alerts;
    this.#clock = options.clock ?? systemClock;
    this.#config = options.config;
    this.#gateway = options.gateway;
    this.#hooks = options.hooks ?? {};
    this.#journal = options.journal;
    this.#logger = options.logger;
    this.#metrics = options.metrics;
    this.#random = options.random ?? Math.random;
    this.#admissionPolicyKey = admissionPolicyKey(options.config);
  }

  async initialize(signal?: AbortSignal): Promise<DeploymentValidation> {
    if (this.#validation !== undefined) return this.#validation;
    const validation = await this.#rpc(
      "deployment_validation",
      () => this.#gateway.validateDeployment(),
      signal,
    );
    this.#journal.bindDeployment(deploymentIdentity(validation));
    this.#validation = validation;
    this.#logger.info("deployment_validated", {
      chainId: validation.chainId,
      checkpointBlockHash: validation.checkpointBlockHash,
      checkpointBlockNumber: validation.checkpointBlockNumber,
      controller: validation.controller,
      coreAccountExists: validation.coreAccountExists,
      coreWriter: validation.coreWriter,
      coreWriterAccount: validation.coreWriterAccount,
      interfaceVersion: validation.interfaceVersion,
      keeper: validation.keeper,
      vault: validation.vault,
      vaultCodeHash: validation.vaultCodeHash,
    });
    return validation;
  }

  async runCycle(signal?: AbortSignal): Promise<CycleOutcome> {
    this.#cycleSnapshot = undefined;
    await this.initialize(signal);
    this.#failureRecordedInCycle = false;
    try {
      return await this.#runCycle(signal);
    } catch (error) {
      const active = this.#journal.getActive();
      if (
        active === null &&
        this.#cycleSnapshot !== undefined &&
        error instanceof KeeperError &&
        !error.retryable &&
        QUARANTINED_ADMISSION_REASONS.has(error.reason)
      ) {
        await this.#quarantineAdmission(this.#cycleSnapshot, error);
      }
      if (!this.#failureRecordedInCycle) {
        await this.#recordFailure(error, active ?? this.#cycleSnapshot);
      }
      throw error;
    }
  }

  async #runCycle(signal?: AbortSignal): Promise<CycleOutcome> {
    this.#journal.heartbeatProcessLock();
    this.#metrics.setJournalBacklog(this.#journal.getActive() === null ? 0 : 1);

    let snapshot: EpochSnapshot;
    let decodedSnapshot: EpochSnapshot | undefined;
    const discoveryStartedAt = this.#clock.nowMs();
    try {
      snapshot = await this.#rpc(
        "keeper_state_read",
        () => this.#gateway.readSnapshot(),
        signal,
      );
      decodedSnapshot = snapshot;
      this.#cycleSnapshot = snapshot;
      this.#validateChainHead(snapshot);
      this.#metrics.markChainRead(true, this.#clock.nowMs());
      this.#metrics.observeLatency(
        "discovery",
        this.#clock.nowMs() - discoveryStartedAt,
      );
    } catch (error) {
      this.#metrics.markChainRead(false);
      this.#metrics.incrementAccountingReadFailure();
      this.#accountingReadFailures += 1;
      await this.#emitAlert({
        fields: {
          ...(decodedSnapshot === undefined
            ? {}
            : fieldsForSnapshot(decodedSnapshot)),
          consecutiveFailures: this.#accountingReadFailures,
          failureReason: "accounting_read_failure",
        },
        key: "accounting_read_failure",
        severity:
          this.#accountingReadFailures >=
          this.#config.alerts.accountingFailureThreshold
            ? "critical"
            : "warning",
        summary: "Keeper cannot read canonical accounting/rebalance state",
        type: "accounting_read_failure",
      });
      await this.#recordFailure(error, decodedSnapshot);
      throw error;
    }

    this.#accountingReadFailures = 0;
    await this.#resolveAlert("accounting_read_failure");
    const quarantinedAdmission = this.#journal.getAdmissionQuarantine();
    const currentAdmissionStateKey = admissionStateKey(snapshot);
    const admissionIsQuarantined =
      quarantinedAdmission !== null &&
      quarantinedAdmission.stateKey.toLowerCase() ===
        currentAdmissionStateKey.toLowerCase() &&
      quarantinedAdmission.policyKey.toLowerCase() ===
        this.#admissionPolicyKey.toLowerCase();
    this.#metrics.setAdmissionQuarantined(admissionIsQuarantined);

    if (!admissionIsQuarantined && ACTION_NAMES[snapshot.action] === undefined) {
      const error = new KeeperError(
        `Controller returned unsupported action ${snapshot.action}`,
        "unknown_action",
        false,
      );
      await this.#recordFailure(error, snapshot);
      throw error;
    }
    if (!admissionIsQuarantined && PHASE_NAMES[snapshot.phase] === undefined) {
      const error = new KeeperError(
        `Controller returned unsupported phase ${snapshot.phase}`,
        "deployment_mismatch",
        false,
      );
      await this.#recordFailure(error, snapshot);
      throw error;
    }
    this.#observeSnapshot(snapshot);

    const active = this.#journal.getActive();
    this.#metrics.setPendingTransactionAgeSeconds(
      active === null
        ? 0
        : Math.max(0, (this.#clock.nowMs() - active.createdAtMs) / 1_000),
    );
    const safety = await this.#evaluateSafety(snapshot, signal);
    if (active?.status === "mined") {
      return await this.#reconcileMined(active, signal);
    }
    if (active !== null) {
      return await this.#reconcileSubmitted(
        active,
        snapshot,
        safety.canSubmit && !this.#config.dryRun,
        signal,
      );
    }
    if (quarantinedAdmission !== null) {
      if (admissionIsQuarantined) {
        this.#logger.warn("admission_quarantine_active", {
          ...fieldsForSnapshot(snapshot),
          failureReason: quarantinedAdmission.failureReason,
          quarantinedAtMs: quarantinedAdmission.createdAtMs,
        });
        return "blocked";
      }
      this.#journal.clearAdmissionQuarantine();
      this.#metrics.setAdmissionQuarantined(false);
      await this.#resolveAlert(
        `admission_quarantine:${quarantinedAdmission.stateKey.slice(2)}`,
      );
      this.#logger.info("admission_quarantine_released", {
        ...fieldsForSnapshot(snapshot),
        previousFailureReason: quarantinedAdmission.failureReason,
      });
      await this.#clearFailureStreak();
    }
    if (!safety.canSubmit) return "blocked";

    if (snapshot.action === 0) {
      this.#logger.debug("no_action_due", fieldsForSnapshot(snapshot));
      await this.#clearFailureStreak();
      return snapshot.pendingCoreWriterActions > 0 ? "waiting" : "idle";
    }
    if (
      snapshot.windowOpensAt !== 0n &&
      snapshot.blockTimestamp < snapshot.windowOpensAt
    ) {
      this.#logger.debug("rebalance_window_not_open", {
        ...fieldsForSnapshot(snapshot),
        windowOpensAt: snapshot.windowOpensAt,
      });
      await this.#clearFailureStreak();
      return "waiting";
    }
    if (snapshot.blockTimestamp < snapshot.nextActionAfter) {
      this.#logger.debug("action_not_yet_due", {
        ...fieldsForSnapshot(snapshot),
        nextActionAfter: snapshot.nextActionAfter,
      });
      await this.#clearFailureStreak();
      return "waiting";
    }

    const planExpired =
      snapshot.planExpiresAt !== 0n &&
      snapshot.blockTimestamp >= snapshot.planExpiresAt;
    const windowClosed =
      snapshot.windowClosesAt !== 0n &&
      snapshot.blockTimestamp >= snapshot.windowClosesAt;
    if ((planExpired || windowClosed) && !RECOVERY_ACTIONS.has(snapshot.action)) {
      await this.#emitAlert({
        fields: {
          ...fieldsForSnapshot(snapshot),
          planExpired,
          windowClosed,
        },
        key: "stale_plan",
        severity: "critical",
        summary: "Rebalance plan is stale and exposes no safe recovery action",
        type: "stale_plan",
      });
      this.#logger.error("stale_plan_blocked", fieldsForSnapshot(snapshot));
      return "blocked";
    }

    return await this.#prepareAndSubmit(snapshot, signal);
  }

  async #evaluateSafety(
    snapshot: EpochSnapshot,
    signal?: AbortSignal,
  ): Promise<{ readonly canSubmit: boolean; readonly hasRole: boolean; readonly balance: bigint }> {
    this.#metrics.setSafetySignal("paused", snapshot.paused);
    this.#metrics.setSafetySignal("risk_tripped", snapshot.riskTripped);
    this.#metrics.setSafetySignal("accounting_healthy", snapshot.accountingHealthy);
    const planExpired =
      snapshot.planExpiresAt !== 0n &&
      snapshot.blockTimestamp >= snapshot.planExpiresAt;
    const windowClosed =
      snapshot.windowClosesAt !== 0n &&
      snapshot.blockTimestamp >= snapshot.windowClosesAt;
    const staleNonRecoveryAction =
      (planExpired || windowClosed) &&
      snapshot.action !== 0 &&
      !RECOVERY_ACTIONS.has(snapshot.action);

    if (snapshot.drawdownBps >= this.#config.alerts.drawdownBps) {
      await this.#emitAlert({
        fields: {
          ...fieldsForSnapshot(snapshot),
          configuredThresholdBps: this.#config.alerts.drawdownBps,
          drawdownBps: snapshot.drawdownBps,
        },
        key: "drawdown",
        severity: snapshot.riskTripped ? "critical" : "warning",
        summary: "On-chain drawdown threshold reached",
        type: "drawdown_risk_trip",
      });
    } else {
      await this.#resolveAlert("drawdown");
    }

    if (snapshot.paused) {
      await this.#emitAlert({
        fields: fieldsForSnapshot(snapshot),
        key: "controller_paused",
        severity: "warning",
        summary: "Rebalance controller is paused; submissions disabled",
        type: "paused",
      });
    } else {
      await this.#resolveAlert("controller_paused");
    }
    if (snapshot.riskTripped) {
      await this.#emitAlert({
        fields: fieldsForSnapshot(snapshot),
        key: "risk_tripped",
        severity: "critical",
        summary: "On-chain risk trip is active; submissions disabled",
        type: "drawdown_risk_trip",
      });
    } else {
      await this.#resolveAlert("risk_tripped");
    }
    if (!snapshot.accountingHealthy) {
      await this.#emitAlert({
        fields: fieldsForSnapshot(snapshot),
        key: "accounting_unhealthy",
        severity: "critical",
        summary: "On-chain accounting health check failed",
        type: "accounting_read_failure",
      });
    } else {
      await this.#resolveAlert("accounting_unhealthy");
    }
    if (staleNonRecoveryAction) {
      await this.#emitAlert({
        fields: {
          ...fieldsForSnapshot(snapshot),
          planExpired,
          windowClosed,
        },
        key: "stale_plan",
        severity: "critical",
        summary: "Rebalance plan expired before a safe recovery action became available",
        type: "stale_plan",
      });
    } else {
      await this.#resolveAlert("stale_plan");
    }

    const [hasRole, balance] = await Promise.all([
      this.#rpc("keeper_role_read", () => this.#gateway.hasKeeperRole(), signal),
      this.#rpc("keeper_balance_read", () => this.#gateway.getBalance(), signal),
    ]);
    this.#metrics.setSafetySignal("has_role", hasRole);
    this.#metrics.setSignerBalanceWei(balance);

    if (!hasRole) {
      await this.#emitAlert({
        fields: fieldsForSnapshot(snapshot),
        key: "keeper_role_lost",
        severity: "critical",
        summary: "Keeper signer no longer has the required on-chain role",
        type: "role_loss",
      });
    } else {
      await this.#resolveAlert("keeper_role_lost");
    }
    if (balance <= this.#config.alerts.lowGasBalanceWei) {
      await this.#emitAlert({
        fields: {
          ...fieldsForSnapshot(snapshot),
          balanceWei: balance,
          warningThresholdWei: this.#config.alerts.lowGasBalanceWei,
        },
        key: "low_gas",
        severity:
          balance < this.#config.gas.minimumHypeBalanceWei
            ? "critical"
            : "warning",
        summary: "Keeper HYPE gas balance is low",
        type: "low_gas",
      });
    } else {
      await this.#resolveAlert("low_gas");
    }

    await this.#checkMissedWindow(snapshot);
    return {
      balance,
      canSubmit:
        !snapshot.paused &&
        !snapshot.riskTripped &&
        snapshot.accountingHealthy &&
        !staleNonRecoveryAction &&
        hasRole &&
        balance >= this.#config.gas.minimumHypeBalanceWei,
      hasRole,
    };
  }

  async #prepareAndSubmit(
    snapshot: EpochSnapshot,
    signal?: AbortSignal,
  ): Promise<CycleOutcome> {
    const gasCap = gasCapForAction(this.#config, snapshot.action);
    this.#metrics.incrementPhaseAttempt(snapshot.phase, snapshot.action);
    const simulationStartedAt = this.#clock.nowMs();
    const action = await this.#rpc(
      "rebalance_simulation",
      () =>
        this.#gateway.simulateAction(
          snapshot,
          this.#config.gas.maxOperationsPerTransaction,
          gasCap,
        ),
      signal,
    );
    this.#metrics.observeLatency(
      "simulation",
      this.#clock.nowMs() - simulationStartedAt,
    );
    this.#metrics.observeGas("estimate", action.gasEstimate);
    const priorAttempt = this.#journal.get(action.actionKey);
    if (priorAttempt !== null) {
      const error = new KeeperError(
        `On-chain action is unchanged after journal status ${priorAttempt.status}`,
        priorAttempt.status === "verified"
          ? "deployment_mismatch"
          : priorAttempt.failureReason ?? "repeated_failure",
        false,
      );
      await this.#quarantineAdmission(snapshot, error);
      await this.#recordFailure(error, priorAttempt);
      return "blocked";
    }

    const gasLimit =
      (action.gasEstimate * BigInt(this.#config.gas.limitBufferBps) + 9_999n) /
      10_000n;
    if (gasLimit > gasCap) {
      const error = new KeeperError(
        `Buffered gas estimate ${gasLimit} exceeds ${actionName(snapshot.action)} cap ${gasCap}`,
        "gas_cap_exceeded",
        false,
      );
      await this.#recordFailure(error, snapshot);
      throw error;
    }
    this.#metrics.observeGas("limit", gasLimit);

    const balance = await this.#rpc(
      "pre_sign_balance_read",
      () => this.#gateway.getBalance(),
      signal,
    );
    const requiredBalance =
      this.#config.gas.minimumHypeBalanceWei +
      gasLimit * this.#config.gas.maxFeePerGasWei;
    if (balance < requiredBalance) {
      const error = new KeeperError(
        "Keeper HYPE balance cannot fund the bounded transaction and reserve",
        "insufficient_gas_balance",
        false,
      );
      await this.#emitAlert({
        fields: {
          ...fieldsForSnapshot(snapshot),
          balanceWei: balance,
          requiredBalanceWei: requiredBalance,
        },
        key: "low_gas",
        severity: "critical",
        summary: "Keeper cannot fund the next bounded phase",
        type: "low_gas",
      });
      await this.#recordFailure(error, snapshot);
      throw error;
    }

    this.#logger.info("simulation_succeeded", {
      ...fieldsForAction(action),
      destination: action.to,
      dryRun: this.#config.dryRun,
      gasCap,
      gasEstimate: action.gasEstimate,
      gasLimit,
      value: action.value,
    });
    if (this.#config.dryRun) {
      this.#metrics.incrementPhaseResult(snapshot.phase, snapshot.action, "success");
      await this.#clearFailureStreak();
      return "dry_run";
    }

    const freshSnapshot = await this.#rpc(
      "pre_sign_state_read",
      () => this.#gateway.readSnapshot(),
      signal,
    );
    if (!sameObservedState(snapshot, freshSnapshot)) {
      this.#logger.warn("state_changed_before_signing", {
        previous: fieldsForSnapshot(snapshot),
        current: fieldsForSnapshot(freshSnapshot),
      });
      this.#metrics.incrementPhaseResult(snapshot.phase, snapshot.action, "superseded");
      await this.#clearFailureStreak();
      return "waiting";
    }
    const freshSafety = await this.#evaluateSafety(freshSnapshot, signal);
    if (!freshSafety.canSubmit) {
      this.#logger.warn(
        "safety_state_changed_before_signing",
        fieldsForSnapshot(freshSnapshot),
      );
      return "blocked";
    }

    const nonce = await this.#rpc(
      "pending_nonce_read",
      () => this.#gateway.getPendingNonce(),
      signal,
    );
    if (!this.#admissionAllowed()) {
      this.#logger.warn(
        "admission_closed_before_signing",
        fieldsForSnapshot(freshSnapshot),
      );
      return "waiting";
    }
    const signed = await this.#rpc(
      "transaction_signing",
      () => this.#gateway.signAction(action, nonce, gasLimit),
      signal,
    );
    const record = this.#journal.persistSigned(signed);
    this.#metrics.setJournalBacklog(1);
    this.#metrics.setPendingTransactionAgeSeconds(0);
    this.#logger.info("transaction_signed_and_journaled", {
      ...fieldsForAction(record),
      gasLimit: record.gasLimit,
      nonce: record.nonce,
      txHash: record.transactionHash,
    });
    await this.#hooks.afterSignedPersisted?.(record);
    return await this.#reconcileSubmitted(record, freshSnapshot, true, signal);
  }

  async #reconcileSubmitted(
    initial: JournalRecord,
    snapshot: EpochSnapshot,
    canSubmit: boolean,
    signal?: AbortSignal,
  ): Promise<CycleOutcome> {
    let record = initial;
    let sawUnconfirmedReceipt = false;
    const existingReceipt = await this.#rpc(
      "receipt_recovery_read",
      () => this.#gateway.getReceipt(record.transactionHash),
      signal,
    );
    if (existingReceipt !== null) {
      if (existingReceipt.confirmed) {
        record = this.#journal.markMined(record.actionKey, existingReceipt);
        await this.#resolveAlert(`receipt_timeout:${record.actionKey}`);
        await this.#resolveAlert(`nonce_conflict:${record.nonce}`);
        await this.#hooks.afterMinedPersisted?.(record);
        return await this.#afterReceipt(record, signal);
      }
      sawUnconfirmedReceipt = true;
      this.#logger.info("transaction_receipt_unconfirmed", {
        ...fieldsForAction(record),
        confirmations: existingReceipt.confirmations,
        txHash: record.transactionHash,
      });
    }

    let stateMatches = actionMatchesSnapshot(record, snapshot);
    if (!sawUnconfirmedReceipt && !stateMatches) {
      if (record.status === "signed") {
        const latestNonce = await this.#rpc(
          "latest_nonce_read",
          () => this.#gateway.getLatestNonce(),
          signal,
        );
        if (latestNonce <= record.nonce) {
          this.#journal.markSuperseded(
            record.actionKey,
            "on-chain state changed before the signed transaction was observed",
          );
          this.#setJournalResolvedMetrics();
          this.#metrics.incrementPhaseResult(record.phase, record.action, "superseded");
          this.#logger.warn("signed_action_superseded", fieldsForAction(record));
          await this.#clearFailureStreak();
          return "waiting";
        }
        await this.#nonceConflict(record, latestNonce);
        return "blocked";
      }
      this.#logger.warn("broadcast_action_state_changed", {
        ...fieldsForAction(record),
        observed: fieldsForSnapshot(snapshot),
        txHash: record.transactionHash,
      });
    }

    if (record.status === "signed" && !sawUnconfirmedReceipt && !canSubmit) {
      this.#logger.warn("signed_action_held_by_safety_guard", fieldsForAction(record));
      return "blocked";
    }

    let mayBroadcast =
      !sawUnconfirmedReceipt &&
      canSubmit &&
      stateMatches &&
      (record.status === "signed" || record.status === "broadcast");

    if (mayBroadcast && !this.#admissionAllowed()) {
      mayBroadcast = false;
      this.#logger.warn("admission_closed_before_broadcast", {
        ...fieldsForAction(record),
        txHash: record.transactionHash,
      });
      if (record.status === "signed") return "waiting";
    }

    if (mayBroadcast) {
      const currentGasCap = gasCapForAction(this.#config, record.action);
      if (
        record.gasLimit > currentGasCap ||
        record.maxFeePerGas > this.#config.gas.maxFeePerGasWei ||
        record.maxOperations > this.#config.gas.maxOperationsPerTransaction
      ) {
        throw new KeeperError(
          "Journaled transaction exceeds the currently approved gas, fee, or operation bounds",
          "deployment_mismatch",
          false,
        );
      }
      const freshSnapshot = await this.#rpc(
        "pre_rebroadcast_state_read",
        () => this.#gateway.readSnapshot(),
        signal,
      );
      stateMatches = actionMatchesSnapshot(record, freshSnapshot);
      if (!stateMatches) {
        mayBroadcast = false;
        if (record.status === "signed") {
          this.#journal.markSuperseded(
            record.actionKey,
            "on-chain state changed during recovered transaction admission",
          );
          this.#setJournalResolvedMetrics();
          this.#metrics.incrementPhaseResult(record.phase, record.action, "superseded");
          this.#logger.warn("signed_action_superseded", fieldsForAction(record));
          await this.#clearFailureStreak();
          return "waiting";
        }
        this.#logger.warn("broadcast_action_changed_before_rebroadcast", {
          ...fieldsForAction(record),
          observed: fieldsForSnapshot(freshSnapshot),
          txHash: record.transactionHash,
        });
      } else {
        const freshSafety = await this.#evaluateSafety(freshSnapshot, signal);
        if (!freshSafety.canSubmit || this.#config.dryRun) {
          mayBroadcast = false;
          if (record.status === "signed") return "blocked";
        } else {
          const requiredBalance =
            this.#config.gas.minimumHypeBalanceWei +
            record.gasLimit * record.maxFeePerGas;
          if (freshSafety.balance < requiredBalance) {
            mayBroadcast = false;
            await this.#emitAlert({
              fields: {
                ...fieldsForAction(record),
                balanceWei: freshSafety.balance,
                requiredBalanceWei: requiredBalance,
              },
              key: "low_gas",
              severity: "critical",
              summary: "Keeper cannot fund the journaled bounded transaction",
              type: "low_gas",
            });
            if (record.status === "signed") return "blocked";
          } else {
            const simulated = await this.#rpc(
              "recovered_transaction_simulation",
              () =>
                this.#gateway.simulateAction(
                  freshSnapshot,
                  record.maxOperations,
                  record.gasLimit,
                ),
              signal,
            );
            if (
              !simulatedActionMatchesRecord(record, simulated) ||
              simulated.gasEstimate > record.gasLimit
            ) {
              throw new KeeperError(
                "Recovered transaction no longer matches an exact successful bounded simulation",
                "deployment_mismatch",
                false,
              );
            }
            await this.#gateway.validateSignedAction(record);
          }
        }
      }
    }

    if (mayBroadcast) {
      if (!this.#admissionAllowed()) {
        this.#logger.warn("admission_closed_at_broadcast_boundary", {
          ...fieldsForAction(record),
          txHash: record.transactionHash,
        });
        return "waiting";
      }
      const broadcastStartedAt = this.#clock.nowMs();
      let hash: Hex | undefined;
      // Persist the ambiguous-broadcast boundary before any network I/O. A
      // crash or disconnected response can only lead to the same raw bytes
      // being queried or resubmitted.
      record = this.#journal.markBroadcast(
        record.actionKey,
        record.transactionHash,
      );
      try {
        hash = await this.#rpc(
          "transaction_broadcast",
          () => this.#gateway.broadcast(record.rawTransaction),
          signal,
        );
      } catch (error) {
        if (!(error instanceof KeeperError) || error.reason !== "nonce_conflict") {
          throw error;
        }
        const racedReceipt = await this.#rpc(
          "receipt_after_nonce_race",
          () => this.#gateway.getReceipt(record.transactionHash),
          signal,
        );
        if (racedReceipt?.confirmed === true) {
          record = this.#journal.markMined(record.actionKey, racedReceipt);
          await this.#resolveAlert(`receipt_timeout:${record.actionKey}`);
          await this.#resolveAlert(`nonce_conflict:${record.nonce}`);
          await this.#hooks.afterMinedPersisted?.(record);
          return await this.#afterReceipt(record, signal);
        }
        if (racedReceipt !== null) {
          sawUnconfirmedReceipt = true;
        } else {
          const latestNonce = await this.#rpc(
            "latest_nonce_after_broadcast_conflict",
            () => this.#gateway.getLatestNonce(),
            signal,
          );
          await this.#nonceConflict(record, latestNonce);
          return "blocked";
        }
      }
      if (!sawUnconfirmedReceipt && hash !== undefined) {
        if (hash.toLowerCase() !== record.transactionHash.toLowerCase()) {
          throw new KeeperError(
            "RPC returned a different hash for the persisted raw transaction",
            "deployment_mismatch",
            false,
          );
        }
        this.#metrics.observeLatency(
          "broadcast",
          this.#clock.nowMs() - broadcastStartedAt,
        );
        this.#logger.info("transaction_broadcast", {
          ...fieldsForAction(record),
          broadcastAttempts: record.broadcastAttempts,
          nonce: record.nonce,
          txHash: record.transactionHash,
        });
      }
    }

    const receiptStartedAt = Math.min(
      record.broadcastAtMs ?? record.createdAtMs,
      this.#clock.nowMs(),
    );
    while (this.#clock.nowMs() - receiptStartedAt < this.#config.timing.receiptTimeoutMs) {
      this.#metrics.setPendingTransactionAgeSeconds(
        Math.max(0, (this.#clock.nowMs() - record.createdAtMs) / 1_000),
      );
      const receipt = await this.#rpc(
        "receipt_poll",
        () => this.#gateway.getReceipt(record.transactionHash),
        signal,
      );
      if (receipt !== null) {
        if (receipt.confirmed) {
          record = this.#journal.markMined(record.actionKey, receipt);
          await this.#resolveAlert(`receipt_timeout:${record.actionKey}`);
          await this.#resolveAlert(`nonce_conflict:${record.nonce}`);
          await this.#hooks.afterMinedPersisted?.(record);
          this.#metrics.observeLatency(
            "receipt",
            this.#clock.nowMs() - receiptStartedAt,
          );
          return await this.#afterReceipt(record, signal);
        }
        sawUnconfirmedReceipt = true;
      }
      await this.#clock.sleep(this.#config.timing.receiptPollIntervalMs, signal);
    }

    const latestNonce = await this.#rpc(
      "latest_nonce_after_timeout",
      () => this.#gateway.getLatestNonce(),
      signal,
    );
    if (!sawUnconfirmedReceipt && latestNonce > record.nonce) {
      await this.#nonceConflict(record, latestNonce);
      return "blocked";
    }
    await this.#emitAlert({
      fields: {
        ...fieldsForAction(record),
        nonce: record.nonce,
        txHash: record.transactionHash,
      },
      key: `receipt_timeout:${record.actionKey}`,
      severity: "warning",
      summary: "Journaled keeper transaction has no confirmed receipt",
      type: "repeated_failures",
    });
    this.#logger.warn("receipt_wait_timeout", {
      ...fieldsForAction(record),
      txHash: record.transactionHash,
    });
    await this.#recordFailure(
      new KeeperError(
        "Journaled transaction exceeded the confirmed-receipt timeout",
        "receipt_timeout",
        true,
      ),
      record,
    );
    return "waiting";
  }

  async #afterReceipt(
    record: JournalRecord,
    signal?: AbortSignal,
    observeReceipt = true,
  ): Promise<CycleOutcome> {
    const receipt = record.receipt;
    if (receipt === null) {
      throw new KeeperError(
        "Mined journal record is missing its receipt",
        "invalid_configuration",
        false,
      );
    }
    if (observeReceipt) {
      this.#metrics.incrementReceipt(
        record.phase,
        receipt.success ? "success" : "reverted",
      );
      this.#metrics.observeGas("used", receipt.gasUsed);
      this.#metrics.observeTransactionFeeWei(
        receipt.gasUsed * receipt.effectiveGasPrice,
      );
      this.#logger.info("transaction_receipt", {
        ...fieldsForAction(record),
        blockHash: receipt.blockHash,
        blockNumber: receipt.blockNumber,
        confirmations: receipt.confirmations,
        effectiveGasPrice: receipt.effectiveGasPrice,
        gasUsed: receipt.gasUsed,
        outcome: receipt.success ? "success" : "reverted",
        txHash: receipt.transactionHash,
      });
    }
    if (!receipt.success) {
      const canonical = await this.#ensureCanonicalReceipt(record, signal);
      if (canonical === null) return "waiting";
      this.#journal.markFailed(canonical.actionKey, "receipt_reverted");
      this.#setJournalResolvedMetrics();
      const error = new KeeperError(
        "Keeper transaction reverted",
        "receipt_reverted",
        false,
      );
      if (
        this.#cycleSnapshot !== undefined &&
        actionMatchesSnapshot(record, this.#cycleSnapshot)
      ) {
        await this.#quarantineAdmission(this.#cycleSnapshot, error);
      }
      await this.#recordFailure(error, record);
      return "blocked";
    }
    return await this.#verifyMined(record, signal);
  }

  async #reconcileMined(
    record: JournalRecord,
    signal?: AbortSignal,
  ): Promise<CycleOutcome> {
    const canonical = await this.#ensureCanonicalReceipt(record, signal);
    if (canonical === null) return "waiting";
    return await this.#afterReceipt(canonical, signal, false);
  }

  async #ensureCanonicalReceipt(
    record: JournalRecord,
    signal?: AbortSignal,
  ): Promise<JournalRecord | null> {
    const stored = record.receipt;
    if (stored === null) {
      throw new KeeperError(
        "Mined journal record is missing its receipt",
        "invalid_configuration",
        false,
      );
    }
    const canonical = await this.#rpc(
      "canonical_receipt_recheck",
      () => this.#gateway.getReceipt(record.transactionHash),
      signal,
    );
    if (canonical !== null && receiptMatches(stored, canonical)) {
      await this.#resolveAlert(`receipt_reorg:${record.actionKey}`);
      return record;
    }

    const reorged = this.#journal.markReorged(
      record.actionKey,
      "canonical receipt is absent, changed, or below the configured confirmation policy",
    );
    await this.#emitAlert({
      fields: {
        ...fieldsForAction(record),
        canonicalBlockHash: canonical?.blockHash,
        canonicalConfirmations: canonical?.confirmations ?? 0,
        persistedBlockHash: stored.blockHash,
        txHash: record.transactionHash,
      },
      key: `receipt_reorg:${record.actionKey}`,
      severity: "critical",
      summary: "A previously confirmed keeper receipt is no longer canonical",
      type: "repeated_failures",
    });
    this.#logger.error("transaction_receipt_reorged", {
      ...fieldsForAction(reorged),
      canonicalBlockHash: canonical?.blockHash,
      persistedBlockHash: stored.blockHash,
      txHash: record.transactionHash,
    });
    return null;
  }

  async #verifyMined(
    record: JournalRecord,
    signal?: AbortSignal,
  ): Promise<CycleOutcome> {
    const startedAt = Math.min(
      record.minedAtMs ?? this.#clock.nowMs(),
      this.#clock.nowMs(),
    );
    let firstObservation = true;
    while (
      firstObservation ||
      this.#clock.nowMs() - startedAt < this.#config.timing.coreActionTimeoutMs
    ) {
      firstObservation = false;
      const verification = await this.#rpc(
        "core_state_verification",
        () => this.#gateway.verifyCoreState(record),
        signal,
      );
      this.#recordCoreObservation(record, verification);
      if (verification.status === "satisfied") {
        const canonical = await this.#ensureCanonicalReceipt(record, signal);
        if (canonical === null) return "waiting";
        this.#journal.markVerified(canonical.actionKey);
        this.#setJournalResolvedMetrics();
        this.#metrics.incrementPhaseResult(record.phase, record.action, "success");
        this.#metrics.observeLatency(
          "core_verification",
          this.#clock.nowMs() - startedAt,
        );
        if (record.action === 5 || record.action === 6) {
          this.#metrics.setLastCompletedEpoch(record.epoch);
        }
        this.#logger.info("core_state_verified", {
          ...fieldsForAction(record),
          ...this.#coreFields(verification),
          txHash: record.transactionHash,
        });
        await this.#resolveAlert(`core_delayed:${record.actionKey}`);
        await this.#clearFailureStreak();
        return "verified";
      }
      if (verification.status === "rejected") {
        const canonical = await this.#ensureCanonicalReceipt(record, signal);
        if (canonical === null) return "waiting";
        await this.#resolveAlert(`core_delayed:${record.actionKey}`);
        this.#journal.markFailed(
          canonical.actionKey,
          "core_action_rejected",
          verification.reason,
        );
        this.#setJournalResolvedMetrics();
        const error = new KeeperError(
          `HyperCore rejected the enqueued action${verification.reason === undefined ? "" : ` (${verification.reason})`}`,
          "core_action_rejected",
          false,
        );
        if (
          this.#cycleSnapshot !== undefined &&
          actionMatchesSnapshot(record, this.#cycleSnapshot)
        ) {
          await this.#quarantineAdmission(this.#cycleSnapshot, error);
        }
        await this.#emitAlert({
          fields: {
            ...fieldsForAction(record),
            ...this.#coreFields(verification),
            txHash: record.transactionHash,
          },
          key: `core_rejected:${record.actionKey}`,
          severity: "critical",
          summary: "HyperCore rejected an EVM-enqueued rebalance action",
          type: "core_action_rejected",
        });
        await this.#recordFailure(error, record);
        return "blocked";
      }
      const remainingMs =
        this.#config.timing.coreActionTimeoutMs -
        (this.#clock.nowMs() - startedAt);
      if (remainingMs <= 0) break;
      await this.#clock.sleep(
        Math.min(this.#config.timing.corePollIntervalMs, remainingMs),
        signal,
      );
    }

    await this.#emitAlert({
      fields: {
        ...fieldsForAction(record),
        txHash: record.transactionHash,
        waitedMs: this.#clock.nowMs() - startedAt,
      },
      key: `core_delayed:${record.actionKey}`,
      severity: "warning",
      summary: "CoreWriter action remains unverified after its EVM receipt",
      type: "core_action_delayed",
    });
    this.#logger.warn("core_verification_timeout", {
      ...fieldsForAction(record),
      txHash: record.transactionHash,
    });
    await this.#recordFailure(
      new KeeperError(
        "CoreWriter action exceeded its post-receipt verification timeout",
        "core_verification_timeout",
        true,
      ),
      record,
    );
    return "waiting";
  }

  #recordCoreObservation(
    record: JournalRecord,
    verification: CoreVerification,
  ): void {
    this.#metrics.incrementCoreVerification(record.phase, verification.status);
    this.#metrics.setOrderOutcome("open", verification.openOrders);
    this.#metrics.setOrderOutcome("partial", verification.partialFillOrders);
    this.#metrics.setOrderOutcome("filled", verification.filledOrders);
    this.#metrics.setOrderOutcome("canceled", verification.canceledOrders);
    this.#metrics.setOrderOutcome("rejected", verification.rejectedOrders);
    this.#logger.info("core_state_observed", {
      ...fieldsForAction(record),
      ...this.#coreFields(verification),
      orderOutcome:
        verification.rejectedOrders > 0
          ? "rejected"
          : verification.partialFillOrders > 0
            ? "partial"
            : verification.openOrders > 0
              ? "open"
              : verification.filledOrders > 0
                ? "filled"
                : "unknown",
      txHash: record.transactionHash,
    });
  }

  #setJournalResolvedMetrics(): void {
    this.#metrics.setJournalBacklog(0);
    this.#metrics.setPendingTransactionAgeSeconds(0);
  }

  #coreFields(verification: CoreVerification): Readonly<Record<string, unknown>> {
    return {
      canceledOrders: verification.canceledOrders,
      coreBlockNumber: verification.coreBlockNumber,
      coreVerification: verification.status,
      filledOrders: verification.filledOrders,
      openOrders: verification.openOrders,
      partialFillOrders: verification.partialFillOrders,
      reason: verification.reason,
      rejectedOrders: verification.rejectedOrders,
    };
  }

  async #nonceConflict(record: JournalRecord, latestNonce: number): Promise<void> {
    const error = new KeeperError(
      "Keeper nonce was consumed but the journaled transaction has no receipt",
      "nonce_conflict",
      false,
    );
    await this.#emitAlert({
      fields: {
        ...fieldsForAction(record),
        journalNonce: record.nonce,
        latestNonce,
        txHash: record.transactionHash,
      },
      key: `nonce_conflict:${record.nonce}`,
      severity: "critical",
      summary: "Keeper signer nonce cannot be reconciled",
      type: "nonce_conflict",
    });
    await this.#recordFailure(error, record);
  }

  async #rpc<T>(
    operation: string,
    call: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    const retryOptions: RetryOptions = {
      clock: this.#clock,
      onRetry: ({ delayMs, error, failedAttempt, nextAttempt }) => {
        const classification = failureFrom(error);
        this.#metrics.incrementFailure(classification.reason, true);
        this.#logger.warn("operation_retry", {
          delayMs,
          errorClass: errorClass(error),
          failureReason: classification.reason,
          failedAttempt,
          nextAttempt,
          operation,
        });
      },
      policy: this.#config.retry,
      random: this.#random,
      ...(signal === undefined ? {} : { signal }),
    };
    return await withRetry(call, retryOptions);
  }

  #observeSnapshot(snapshot: EpochSnapshot): void {
    this.#metrics.setCurrentState(
      snapshot.epoch,
      snapshot.phase,
      snapshot.action,
    );
    const remainingBigInt =
      snapshot.windowClosesAt === 0n
        ? 0n
        : snapshot.windowClosesAt - snapshot.blockTimestamp;
    const remaining = Number(
      remainingBigInt > BigInt(Number.MAX_SAFE_INTEGER)
        ? BigInt(Number.MAX_SAFE_INTEGER)
        : remainingBigInt,
    );
    this.#metrics.setWindowRemainingSeconds(Math.max(0, remaining));
    this.#logger.info("epoch_discovered", {
      ...fieldsForSnapshot(snapshot),
      actionName: actionName(snapshot.action),
      phaseName: phaseName(snapshot.phase),
      orderOutcome:
        snapshot.rejectedOrders > 0
          ? "rejected"
          : snapshot.partialFillOrders > 0
            ? "partial"
            : snapshot.openOrders > 0
              ? "open"
              : snapshot.filledOrders > 0
                ? "filled"
                : "unknown",
    });
  }

  #validateChainHead(snapshot: EpochSnapshot): void {
    const nowMs = this.#clock.nowMs();
    const nowMsBigInt = BigInt(Math.floor(nowMs));
    const blockTimestampMs = snapshot.blockTimestamp * 1_000n;
    const futureSkewMs = blockTimestampMs - nowMsBigInt;
    if (futureSkewMs > BigInt(this.#config.timing.maxChainFutureSkewMs)) {
      throw new KeeperError(
        "On-chain keeper snapshot timestamp is too far in the future",
        "accounting_read_failure",
        true,
      );
    }
    const ageMs = nowMsBigInt - blockTimestampMs;
    if (ageMs > BigInt(this.#config.timing.maxChainHeadAgeMs)) {
      throw new KeeperError(
        "On-chain keeper snapshot is older than the configured head-age limit",
        "accounting_read_failure",
        true,
      );
    }

    if (
      this.#lastChainBlockNumber !== undefined &&
      snapshot.blockNumber < this.#lastChainBlockNumber
    ) {
      throw new KeeperError(
        "On-chain keeper snapshot block number regressed",
        "accounting_read_failure",
        true,
      );
    }
    if (
      this.#lastChainBlockNumber === snapshot.blockNumber &&
      this.#lastChainBlockTimestamp !== undefined &&
      snapshot.blockTimestamp !== this.#lastChainBlockTimestamp
    ) {
      throw new KeeperError(
        "RPC returned different timestamps for the same on-chain block",
        "accounting_read_failure",
        true,
      );
    }
    if (
      this.#lastChainBlockNumber === snapshot.blockNumber &&
      this.#lastChainProgressAtMs !== undefined &&
      nowMs - this.#lastChainProgressAtMs >
        this.#config.timing.maxChainHeadStallMs
    ) {
      throw new KeeperError(
        "On-chain keeper snapshot block has not advanced within the stall limit",
        "accounting_read_failure",
        true,
      );
    }
    if (
      this.#lastChainBlockTimestamp !== undefined &&
      snapshot.blockNumber > (this.#lastChainBlockNumber ?? 0n) &&
      snapshot.blockTimestamp < this.#lastChainBlockTimestamp
    ) {
      throw new KeeperError(
        "On-chain keeper snapshot timestamp regressed",
        "accounting_read_failure",
        true,
      );
    }

    if (this.#lastChainBlockNumber !== snapshot.blockNumber) {
      this.#lastChainProgressAtMs = nowMs;
    }
    this.#lastChainBlockNumber = snapshot.blockNumber;
    this.#lastChainBlockTimestamp = snapshot.blockTimestamp;
    this.#lastChainProgressAtMs ??= nowMs;
    this.#metrics.setChainHead(
      snapshot.blockTimestamp,
      Number(ageMs > 0n ? ageMs : 0n),
    );
  }

  async #quarantineAdmission(
    snapshot: EpochSnapshot,
    error: KeeperError,
  ): Promise<void> {
    const stateKey = admissionStateKey(snapshot);
    const quarantine = this.#journal.recordAdmissionQuarantine(
      {
        action: snapshot.action,
        epoch: snapshot.epoch,
        phase: snapshot.phase,
        planHash: snapshot.planHash,
        policyKey: this.#admissionPolicyKey,
        stateHash: snapshot.stateHash,
        stateKey,
        stateVersion: snapshot.stateVersion,
      },
      error.reason,
      error,
    );
    this.#metrics.setAdmissionQuarantined(true);
    this.#logger.error("admission_quarantined", {
      ...fieldsForSnapshot(snapshot),
      failureReason: quarantine.failureReason,
      quarantinedAtMs: quarantine.createdAtMs,
    });
    await this.#emitAlert({
      fields: {
        ...fieldsForSnapshot(snapshot),
        failureReason: quarantine.failureReason,
      },
      key: `admission_quarantine:${stateKey.slice(2)}`,
      severity: "critical",
      summary:
        "Deterministic keeper admission failure requires state or policy change",
      type: "repeated_failures",
    });
  }

  async #checkMissedWindow(snapshot: EpochSnapshot): Promise<void> {
    if (snapshot.windowClosesAt === 0n || snapshot.phase === 6) {
      await this.#resolveAlert("missed_window");
      return;
    }
    const warningAt =
      snapshot.windowClosesAt -
      secondsFromMilliseconds(this.#config.alerts.missedWindowGraceMs);
    if (snapshot.blockTimestamp < warningAt) {
      await this.#resolveAlert("missed_window");
      return;
    }
    await this.#emitAlert({
      fields: {
        ...fieldsForSnapshot(snapshot),
        deadline: snapshot.windowClosesAt,
      },
      key: "missed_window",
      severity:
        snapshot.blockTimestamp >= snapshot.windowClosesAt
          ? "critical"
          : "warning",
      summary: "Rebalance epoch is near or beyond its on-chain deadline",
      type: "missed_rebalance_window",
    });
  }

  async #recordFailure(
    error: unknown,
    context?: EpochSnapshot | JournalRecord,
  ): Promise<void> {
    this.#failureRecordedInCycle = true;
    const classification = failureFrom(error);
    const contextFields =
      context === undefined
        ? {}
        : "blockNumber" in context
          ? fieldsForSnapshot(context)
          : fieldsForAction(context);
    let persisted: { readonly consecutiveFailures: number } | undefined;
    try {
      persisted = await this.#alerts.recordFailure?.({
        context: contextFields,
        failureKey: "keeper_cycle",
        reason: classification.reason,
        severity: "critical",
        summary: "Keeper exceeded the consecutive failure threshold",
        threshold: this.#config.alerts.repeatedFailureThreshold,
      });
    } catch (alertError) {
      this.#logger.error("failure_counter_persistence_failed", {
        errorClass: errorClass(alertError),
        errorMessage: sanitizedErrorMessage(alertError),
      });
    }
    this.#consecutiveFailures =
      persisted?.consecutiveFailures ?? this.#consecutiveFailures + 1;
    this.#metrics.setConsecutiveFailures(this.#consecutiveFailures);
    this.#metrics.incrementFailure(
      classification.reason,
      classification.retryable,
    );
    if (context !== undefined) {
      this.#metrics.incrementPhaseResult(
        context.phase,
        context.action,
        classification.retryable
          ? "transient_failure"
          : "deterministic_failure",
      );
    }
    this.#logger.error("keeper_failure", {
      ...(context === undefined
        ? {}
        : "blockNumber" in context
          ? fieldsForSnapshot(context)
          : fieldsForAction(context)),
      consecutiveFailures: this.#consecutiveFailures,
      errorClass: errorClass(error),
      errorMessage: sanitizedErrorMessage(error),
      failureReason: classification.reason,
      retryable: classification.retryable,
    });

    if (
      persisted === undefined &&
      this.#consecutiveFailures >=
      this.#config.alerts.repeatedFailureThreshold
    ) {
      await this.#emitAlert({
        fields: {
          ...(context === undefined
            ? {}
            : "blockNumber" in context
              ? fieldsForSnapshot(context)
              : fieldsForAction(context)),
          consecutiveFailures: this.#consecutiveFailures,
          failureReason: classification.reason,
        },
        key: `repeated_failures:${context?.epoch ?? "global"}:${context?.phase ?? "global"}`,
        severity: "critical",
        summary: "Keeper exceeded the consecutive failure threshold",
        type: "repeated_failures",
      });
    }
  }

  async #clearFailureStreak(): Promise<void> {
    this.#consecutiveFailures = 0;
    this.#metrics.setConsecutiveFailures(0);
    try {
      await this.#alerts.recordSuccess?.("keeper_cycle");
      await this.#resolveAlert("repeated_failure:keeper_cycle");
    } catch (error) {
      this.#logger.warn("failure_streak_resolution_failed", {
        errorClass: errorClass(error),
        errorMessage: sanitizedErrorMessage(error),
      });
    }
  }

  async #emitAlert(alert: KeeperAlert): Promise<void> {
    try {
      await this.#alerts.emit(alert);
    } catch (error) {
      this.#logger.error("alert_delivery_failed", {
        alertType: alert.type,
        errorClass: errorClass(error),
        errorMessage: sanitizedErrorMessage(error),
      });
    }
  }

  async #resolveAlert(key: string): Promise<void> {
    try {
      await this.#alerts.resolve?.(key);
    } catch (error) {
      this.#logger.warn("alert_resolution_failed", {
        alertKey: key,
        errorClass: errorClass(error),
        errorMessage: sanitizedErrorMessage(error),
      });
    }
  }
}
