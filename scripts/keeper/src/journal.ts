import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
} from "node:fs";
import { hostname as systemHostname } from "node:os";
import { dirname } from "node:path";

import { Database } from "bun:sqlite";
import { keccak256, type Hex } from "viem";

import type { SignedAction, TransactionReceipt } from "./domain.ts";
import {
  KeeperError,
  sanitizedErrorMessage,
  type FailureReason,
} from "./errors.ts";

export const ACTION_STATUSES = [
  "signed",
  "broadcast",
  "mined",
  "verified",
  "failed",
  "superseded",
] as const;

export type ActionStatus = (typeof ACTION_STATUSES)[number];

export const NONTERMINAL_ACTION_STATUSES = [
  "signed",
  "broadcast",
  "mined",
] as const satisfies readonly ActionStatus[];

export const TERMINAL_ACTION_STATUSES = [
  "verified",
  "failed",
  "superseded",
] as const satisfies readonly ActionStatus[];

export interface JournalRecord extends SignedAction {
  readonly status: ActionStatus;
  readonly broadcastAttempts: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly broadcastAtMs: number | null;
  readonly minedAtMs: number | null;
  readonly terminalAtMs: number | null;
  readonly receipt: TransactionReceipt | null;
  readonly failureReason: FailureReason | null;
  readonly failureDetail: string | null;
}

export interface ProcessLockInfo {
  readonly token: string;
  readonly hostname: string;
  readonly hostIdentity: string;
  readonly pid: number;
  readonly processStartedAtMs: number;
  readonly acquiredAtMs: number;
  readonly heartbeatAtMs: number;
  readonly recoveredStaleLock: boolean;
  readonly fencedCrossHostTakeover: boolean;
}

export interface AlertState {
  readonly key: string;
  readonly active: boolean;
  readonly emissionCount: number;
  readonly lastEmittedAtMs: number | null;
  readonly resolvedAtMs: number | null;
}

export interface AdmissionQuarantineInput {
  readonly action: number;
  readonly epoch: bigint;
  readonly phase: number;
  readonly planHash: Hex;
  readonly policyKey: Hex;
  readonly stateHash: Hex;
  readonly stateKey: Hex;
  readonly stateVersion: bigint;
}

export interface AdmissionQuarantine extends AdmissionQuarantineInput {
  readonly createdAtMs: number;
  readonly failureDetail: string;
  readonly failureReason: FailureReason;
}

export interface JournalOptions {
  readonly acquireProcessLock?: boolean;
  /** Requires the operator to have externally fenced the prior host. */
  readonly allowFencedCrossHostTakeover?: boolean;
  readonly busyTimeoutMs?: number;
  readonly hostname?: string;
  /** Stable, host-local identity that must not be copied with journal backups. */
  readonly hostIdentity: string;
  readonly pid?: number;
  readonly processStartedAtMs?: number;
  readonly now?: () => number;
  readonly isProcessAlive?: (pid: number) => boolean;
  readonly tokenFactory?: () => string;
}

export interface CloseJournalOptions {
  readonly releaseProcessLock?: boolean;
}

interface ActionRow {
  action_key: string;
  epoch: string;
  phase: number;
  action_code: number;
  state_version: string;
  plan_hash: string;
  state_hash: string;
  max_operations: number;
  nonce: number;
  raw_transaction: string;
  transaction_hash: string;
  gas_limit: string;
  max_fee_per_gas: string;
  status: string;
  broadcast_attempts: number;
  created_at_ms: number;
  updated_at_ms: number;
  broadcast_at_ms: number | null;
  mined_at_ms: number | null;
  terminal_at_ms: number | null;
  receipt_block_number: string | null;
  receipt_block_hash: string | null;
  receipt_confirmations: number | null;
  receipt_success: number | null;
  receipt_gas_used: string | null;
  receipt_effective_gas_price: string | null;
  failure_reason: string | null;
  failure_detail: string | null;
}

interface ProcessLockRow {
  token: string;
  hostname: string;
  host_identity: string | null;
  pid: number;
  process_started_at_ms: number;
  acquired_at_ms: number;
  heartbeat_at_ms: number;
}

interface AlertRow {
  alert_key: string;
  active: number;
  emission_count: number;
  last_emitted_at_ms: number | null;
  resolved_at_ms: number | null;
}

interface AdmissionQuarantineRow {
  action_code: number;
  created_at_ms: number;
  epoch: string;
  failure_detail: string;
  failure_reason: string;
  phase: number;
  plan_hash: string;
  policy_key: string;
  state_hash: string;
  state_key: string;
  state_version: string;
}

const SCHEMA_VERSION = 3;
const ACTIVE_SLOT = 1;
const DEFAULT_BUSY_TIMEOUT_MS = 5_000;

const ACTION_COLUMNS = `
  action_key,
  epoch,
  phase,
  action_code,
  state_version,
  plan_hash,
  state_hash,
  max_operations,
  nonce,
  raw_transaction,
  transaction_hash,
  gas_limit,
  max_fee_per_gas,
  status,
  broadcast_attempts,
  created_at_ms,
  updated_at_ms,
  broadcast_at_ms,
  mined_at_ms,
  terminal_at_ms,
  receipt_block_number,
  receipt_block_hash,
  receipt_confirmations,
  receipt_success,
  receipt_gas_used,
  receipt_effective_gas_price,
  failure_reason,
  failure_detail
`;

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return false;
    }
    // EPERM means the process exists but cannot be signaled. Unknown failures are
    // treated as live so a lock is never stolen without positive evidence.
    return true;
  }
}

function assertSafeInteger(value: number, field: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new JournalInvariantError(`${field} must be a safe integer >= ${minimum}`);
  }
}

function isActionStatus(value: string): value is ActionStatus {
  return ACTION_STATUSES.some((status) => status === value);
}

function isFailureReason(value: string): value is FailureReason {
  // Failure reasons are intentionally stored as text so adding a reason does not
  // require a schema migration. Rows are only written through typed methods.
  return value.length > 0;
}

function toRecord(row: ActionRow): JournalRecord {
  if (!isActionStatus(row.status)) {
    throw new JournalInvariantError(`unknown persisted action status: ${row.status}`);
  }

  let receipt: TransactionReceipt | null = null;
  const hasAnyReceiptField =
    row.receipt_block_number !== null ||
    row.receipt_block_hash !== null ||
    row.receipt_confirmations !== null ||
    row.receipt_success !== null ||
    row.receipt_gas_used !== null ||
    row.receipt_effective_gas_price !== null;
  const hasEveryReceiptField =
    row.receipt_block_number !== null &&
    row.receipt_block_hash !== null &&
    row.receipt_confirmations !== null &&
    row.receipt_success !== null &&
    row.receipt_gas_used !== null &&
    row.receipt_effective_gas_price !== null;

  if (hasAnyReceiptField && !hasEveryReceiptField) {
    throw new JournalInvariantError(`partial receipt persisted for ${row.action_key}`);
  }
  if (
    hasEveryReceiptField &&
    row.receipt_block_number !== null &&
    row.receipt_confirmations !== null &&
    row.receipt_success !== null &&
    row.receipt_gas_used !== null &&
    row.receipt_effective_gas_price !== null
  ) {
    receipt = {
      transactionHash: row.transaction_hash as Hex,
      blockHash: row.receipt_block_hash as Hex,
      blockNumber: BigInt(row.receipt_block_number),
      success: row.receipt_success === 1,
      confirmed: true,
      confirmations: row.receipt_confirmations,
      gasUsed: BigInt(row.receipt_gas_used),
      effectiveGasPrice: BigInt(row.receipt_effective_gas_price),
    };
  }

  const failureReason = row.failure_reason;
  if (failureReason !== null && !isFailureReason(failureReason)) {
    throw new JournalInvariantError(`invalid failure reason for ${row.action_key}`);
  }

  return {
    epoch: BigInt(row.epoch),
    phase: row.phase,
    action: row.action_code,
    stateVersion: BigInt(row.state_version),
    planHash: row.plan_hash as Hex,
    stateHash: row.state_hash as Hex,
    actionKey: row.action_key as Hex,
    maxOperations: row.max_operations,
    nonce: row.nonce,
    rawTransaction: row.raw_transaction as Hex,
    transactionHash: row.transaction_hash as Hex,
    gasLimit: BigInt(row.gas_limit),
    maxFeePerGas: BigInt(row.max_fee_per_gas),
    status: row.status,
    broadcastAttempts: row.broadcast_attempts,
    createdAtMs: row.created_at_ms,
    updatedAtMs: row.updated_at_ms,
    broadcastAtMs: row.broadcast_at_ms,
    minedAtMs: row.mined_at_ms,
    terminalAtMs: row.terminal_at_ms,
    receipt,
    failureReason,
    failureDetail: row.failure_detail,
  };
}

function toAdmissionQuarantine(
  row: AdmissionQuarantineRow,
): AdmissionQuarantine {
  if (!isFailureReason(row.failure_reason)) {
    throw new JournalInvariantError("persisted admission quarantine has no failure reason");
  }
  return {
    action: row.action_code,
    createdAtMs: row.created_at_ms,
    epoch: BigInt(row.epoch),
    failureDetail: row.failure_detail,
    failureReason: row.failure_reason,
    phase: row.phase,
    planHash: row.plan_hash as Hex,
    policyKey: row.policy_key as Hex,
    stateHash: row.state_hash as Hex,
    stateKey: row.state_key as Hex,
    stateVersion: BigInt(row.state_version),
  };
}

function immutableActionFieldsMatch(record: JournalRecord, action: SignedAction): boolean {
  return (
    record.epoch === action.epoch &&
    record.phase === action.phase &&
    record.action === action.action &&
    record.stateVersion === action.stateVersion &&
    record.planHash.toLowerCase() === action.planHash.toLowerCase() &&
    record.stateHash.toLowerCase() === action.stateHash.toLowerCase() &&
    record.actionKey.toLowerCase() === action.actionKey.toLowerCase() &&
    record.maxOperations === action.maxOperations &&
    record.nonce === action.nonce &&
    record.rawTransaction.toLowerCase() === action.rawTransaction.toLowerCase() &&
    record.transactionHash.toLowerCase() === action.transactionHash.toLowerCase() &&
    record.gasLimit === action.gasLimit &&
    record.maxFeePerGas === action.maxFeePerGas
  );
}

export class JournalInvariantError extends KeeperError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "invalid_configuration", false, options);
    this.name = "JournalInvariantError";
  }
}

export class JournalLockError extends KeeperError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "repeated_failure", false, options);
    this.name = "JournalLockError";
  }
}

export class ActiveActionError extends KeeperError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "nonce_conflict", false, options);
    this.name = "ActiveActionError";
  }
}

/**
 * Durable keeper state.
 *
 * A signed transaction is committed with SQLite `synchronous=FULL` before
 * `persistSigned` returns. Callers must not broadcast until it returns. On a
 * restart, `getActive()` provides the exact raw bytes to query or rebroadcast.
 */
export class KeeperJournal {
  readonly databasePath: string;

  private readonly database: Database;
  private readonly now: () => number;
  private readonly hostname: string;
  private readonly hostIdentity: string;
  private readonly pid: number;
  private readonly processStartedAtMs: number;
  private readonly isProcessAlive: (pid: number) => boolean;
  private readonly tokenFactory: () => string;
  private readonly allowFencedCrossHostTakeover: boolean;
  private lockToken: string | null = null;
  private lockInfo: ProcessLockInfo | null = null;
  private closed = false;

  constructor(databasePath: string, options: JournalOptions) {
    if (databasePath.length === 0) {
      throw new JournalInvariantError("journal database path must not be empty");
    }

    const busyTimeoutMs = options.busyTimeoutMs ?? DEFAULT_BUSY_TIMEOUT_MS;
    assertSafeInteger(busyTimeoutMs, "busyTimeoutMs");

    this.databasePath = databasePath;
    this.now = options.now ?? Date.now;
    this.hostname = options.hostname ?? systemHostname();
    this.hostIdentity = options.hostIdentity;
    this.pid = options.pid ?? process.pid;
    this.processStartedAtMs =
      options.processStartedAtMs ?? Math.max(0, Math.floor(Date.now() - process.uptime() * 1_000));
    this.isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
    this.tokenFactory = options.tokenFactory ?? randomUUID;
    this.allowFencedCrossHostTakeover =
      options.allowFencedCrossHostTakeover ?? false;

    assertSafeInteger(this.pid, "pid", 1);
    assertSafeInteger(this.processStartedAtMs, "processStartedAtMs");
    if (this.hostname.length === 0) {
      throw new JournalInvariantError("hostname must not be empty");
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{15,127}$/u.test(this.hostIdentity)) {
      throw new JournalInvariantError(
        "hostIdentity must be a 16-128 character host-local identifier",
      );
    }

    if (databasePath !== ":memory:" && !databasePath.startsWith("file:")) {
      this.prepareSecureFilesystemPath(databasePath);
    }

    this.database = new Database(databasePath, { create: true, strict: true });

    try {
      this.database.exec(`PRAGMA busy_timeout = ${busyTimeoutMs}`);
      this.database.exec("PRAGMA journal_mode = WAL");
      this.database.exec("PRAGMA synchronous = FULL");
      this.database.exec("PRAGMA foreign_keys = ON");
      this.initializeSchema();

      if (databasePath !== ":memory:" && !databasePath.startsWith("file:")) {
        this.secureDatabaseFiles();
      }

      if (options.acquireProcessLock !== false) {
        this.acquireProcessLock();
      }
    } catch (error) {
      this.database.close(false);
      throw error;
    }
  }

  get processLock(): ProcessLockInfo | null {
    return this.lockInfo;
  }

  get journalMode(): string {
    this.assertOpen();
    const row = this.database.query("PRAGMA journal_mode").get() as
      | { journal_mode: string }
      | null;
    return row?.journal_mode ?? "unknown";
  }

  /**
   * Permanently binds this journal to a validated deployment and signer. An
   * unbound journal containing transaction history is rejected: operators must
   * explicitly migrate or archive it instead of guessing its origin.
   */
  bindDeployment(identity: string): void {
    this.assertOwnsProcessLock();
    if (
      identity.length === 0 ||
      identity.length > 2_048 ||
      identity.includes("\0") ||
      /[\r\n]/u.test(identity)
    ) {
      throw new JournalInvariantError(
        "deployment identity must contain 1-2048 printable characters",
      );
    }

    this.immediateTransaction(() => {
      const row = this.database
        .query("SELECT identity FROM deployment_binding WHERE singleton = 1")
        .get() as { identity: string } | null;
      if (row !== null) {
        if (row.identity !== identity) {
          throw new JournalInvariantError(
            "journal belongs to a different chain, deployment, code identity, or signer",
          );
        }
        return;
      }

      const count = this.database
        .query(
          `SELECT
             (SELECT COUNT(*) FROM action_attempts) +
             (SELECT COUNT(*) FROM admission_quarantine) AS count`,
        )
        .get() as { count: number };
      if (count.count !== 0) {
        throw new JournalInvariantError(
          "journal has transaction history but no deployment binding; archive or explicitly migrate it",
        );
      }
      this.database
        .query(
          "INSERT INTO deployment_binding (singleton, identity) VALUES (1, ?)",
        )
        .run(identity);
    });
  }

  getDeploymentBinding(): string | null {
    this.assertOpen();
    const row = this.database
      .query("SELECT identity FROM deployment_binding WHERE singleton = 1")
      .get() as { identity: string } | null;
    return row?.identity ?? null;
  }

  getAdmissionQuarantine(): AdmissionQuarantine | null {
    this.assertOpen();
    const row = this.database
      .query(
        `SELECT state_key, policy_key, epoch, phase, action_code, state_version,
                plan_hash, state_hash, failure_reason, failure_detail, created_at_ms
         FROM admission_quarantine
         WHERE singleton = 1`,
      )
      .get() as AdmissionQuarantineRow | null;
    return row === null ? null : toAdmissionQuarantine(row);
  }

  recordAdmissionQuarantine(
    input: AdmissionQuarantineInput,
    reason: FailureReason,
    detail: unknown,
  ): AdmissionQuarantine {
    this.assertOwnsProcessLock();
    assertSafeInteger(input.action, "admission action");
    assertSafeInteger(input.phase, "admission phase");
    if (input.epoch < 0n || input.stateVersion < 0n) {
      throw new JournalInvariantError(
        "admission epoch and state version must be non-negative",
      );
    }
    for (const [field, value] of [
      ["planHash", input.planHash],
      ["policyKey", input.policyKey],
      ["stateHash", input.stateHash],
      ["stateKey", input.stateKey],
    ] as const) {
      if (!/^0x[a-fA-F0-9]{64}$/u.test(value)) {
        throw new JournalInvariantError(`${field} must be a bytes32 value`);
      }
    }
    const createdAtMs = this.currentTimeMs();
    const failureDetail = sanitizedErrorMessage(detail);

    return this.immediateTransaction(() => {
      const existing = this.getAdmissionQuarantine();
      if (
        existing !== null &&
        existing.stateKey.toLowerCase() === input.stateKey.toLowerCase() &&
        existing.policyKey.toLowerCase() === input.policyKey.toLowerCase()
      ) {
        return existing;
      }
      this.database
        .query(
          `INSERT INTO admission_quarantine (
             singleton, state_key, policy_key, epoch, phase, action_code,
             state_version, plan_hash, state_hash, failure_reason,
             failure_detail, created_at_ms
           ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(singleton) DO UPDATE SET
             state_key = excluded.state_key,
             policy_key = excluded.policy_key,
             epoch = excluded.epoch,
             phase = excluded.phase,
             action_code = excluded.action_code,
             state_version = excluded.state_version,
             plan_hash = excluded.plan_hash,
             state_hash = excluded.state_hash,
             failure_reason = excluded.failure_reason,
             failure_detail = excluded.failure_detail,
             created_at_ms = excluded.created_at_ms`,
        )
        .run(
          input.stateKey,
          input.policyKey,
          input.epoch.toString(),
          input.phase,
          input.action,
          input.stateVersion.toString(),
          input.planHash,
          input.stateHash,
          reason,
          failureDetail,
          createdAtMs,
        );
      const recorded = this.getAdmissionQuarantine();
      if (recorded === null) {
        throw new JournalInvariantError("failed to persist admission quarantine");
      }
      return recorded;
    });
  }

  clearAdmissionQuarantine(): AdmissionQuarantine | null {
    this.assertOwnsProcessLock();
    return this.immediateTransaction(() => {
      const existing = this.getAdmissionQuarantine();
      if (existing !== null) {
        this.database
          .query("DELETE FROM admission_quarantine WHERE singleton = 1")
          .run();
      }
      return existing;
    });
  }

  acquireProcessLock(): ProcessLockInfo {
    this.assertOpen();
    if (this.lockInfo !== null) {
      return this.lockInfo;
    }

    const token = this.tokenFactory();
    if (token.length === 0) {
      throw new JournalInvariantError("process lock token must not be empty");
    }
    const nowMs = this.currentTimeMs();

    const result = this.immediateTransaction(() => {
      const current = this.readProcessLock();
      let recoveredStaleLock = false;
      let fencedCrossHostTakeover = false;

      if (current !== null) {
        if (current.host_identity !== this.hostIdentity) {
          if (!this.allowFencedCrossHostTakeover) {
            throw new JournalLockError(
              `keeper journal is locked by pid ${current.pid} under a different host identity (${current.hostname})`,
            );
          }
          this.database.query("DELETE FROM process_lock WHERE singleton = 1").run();
          recoveredStaleLock = true;
          fencedCrossHostTakeover = true;
        } else {
          const definitelyReusedCurrentPid =
            current.pid === this.pid &&
            current.process_started_at_ms !== this.processStartedAtMs;
          if (!definitelyReusedCurrentPid && this.isProcessAlive(current.pid)) {
            throw new JournalLockError(
              `keeper journal is locked by live pid ${current.pid} on this host`,
            );
          }

          this.database.query("DELETE FROM process_lock WHERE singleton = 1").run();
          recoveredStaleLock = true;
        }
      }

      this.database
        .query(
          `INSERT INTO process_lock (
             singleton, token, hostname, host_identity, pid, process_started_at_ms,
             acquired_at_ms, heartbeat_at_ms
           ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          token,
          this.hostname,
          this.hostIdentity,
          this.pid,
          this.processStartedAtMs,
          nowMs,
          nowMs,
        );

      return {
        token,
        hostname: this.hostname,
        hostIdentity: this.hostIdentity,
        pid: this.pid,
        processStartedAtMs: this.processStartedAtMs,
        acquiredAtMs: nowMs,
        heartbeatAtMs: nowMs,
        recoveredStaleLock,
        fencedCrossHostTakeover,
      } satisfies ProcessLockInfo;
    });

    this.lockToken = token;
    this.lockInfo = result;
    return result;
  }

  heartbeatProcessLock(): ProcessLockInfo {
    this.assertOwnsProcessLock();
    const nowMs = this.currentTimeMs();
    const result = this.database
      .query(
        `UPDATE process_lock
         SET heartbeat_at_ms = ?
         WHERE singleton = 1 AND token = ? AND host_identity = ? AND pid = ?`,
      )
      .run(nowMs, this.lockToken, this.hostIdentity, this.pid);

    if (result.changes !== 1) {
      this.lockToken = null;
      this.lockInfo = null;
      throw new JournalLockError("keeper journal process lock was lost");
    }

    const updated = {
      ...this.lockInfo,
      heartbeatAtMs: nowMs,
    } as ProcessLockInfo;
    this.lockInfo = updated;
    return updated;
  }

  releaseProcessLock(): void {
    this.assertOpen();
    if (this.lockToken === null) {
      return;
    }

    const token = this.lockToken;
    const result = this.database
      .query(
        "DELETE FROM process_lock WHERE singleton = 1 AND token = ? AND host_identity = ?",
      )
      .run(token, this.hostIdentity);
    this.lockToken = null;
    this.lockInfo = null;

    if (result.changes !== 1) {
      throw new JournalLockError("keeper journal process lock was lost before release");
    }
  }

  persistSigned(action: SignedAction): JournalRecord {
    this.assertOwnsProcessLock();
    this.validateSignedAction(action);
    const nowMs = this.currentTimeMs();

    return this.immediateTransaction(() => {
      const existing = this.get(action.actionKey);
      if (existing !== null) {
        if (!immutableActionFieldsMatch(existing, action)) {
          throw new JournalInvariantError(
            `action key ${action.actionKey} was reused with different signed transaction data`,
          );
        }
        return existing;
      }

      const active = this.getActive();
      if (active !== null) {
        throw new ActiveActionError(
          `cannot persist ${action.actionKey}; ${active.actionKey} is still ${active.status}`,
        );
      }

      this.database
        .query(
          `INSERT INTO action_attempts (
             action_key, epoch, phase, action_code, state_version, plan_hash, state_hash,
             max_operations, nonce, raw_transaction, transaction_hash, gas_limit,
             max_fee_per_gas, status, active_slot, broadcast_attempts, created_at_ms,
             updated_at_ms
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'signed', ?, 0, ?, ?)`,
        )
        .run(
          action.actionKey,
          action.epoch.toString(),
          action.phase,
          action.action,
          action.stateVersion.toString(),
          action.planHash,
          action.stateHash,
          action.maxOperations,
          action.nonce,
          action.rawTransaction,
          action.transactionHash,
          action.gasLimit.toString(),
          action.maxFeePerGas.toString(),
          ACTIVE_SLOT,
          nowMs,
          nowMs,
        );
      this.database
        .query("DELETE FROM admission_quarantine WHERE singleton = 1")
        .run();

      return this.require(action.actionKey);
    });
  }

  get(actionKey: Hex): JournalRecord | null {
    this.assertOpen();
    const row = this.database
      .query(`SELECT ${ACTION_COLUMNS} FROM action_attempts WHERE action_key = ?`)
      .get(actionKey) as ActionRow | null;
    return row === null ? null : toRecord(row);
  }

  require(actionKey: Hex): JournalRecord {
    const record = this.get(actionKey);
    if (record === null) {
      throw new JournalInvariantError(`journal action not found: ${actionKey}`);
    }
    return record;
  }

  getActive(): JournalRecord | null {
    this.assertOpen();
    const row = this.database
      .query(`SELECT ${ACTION_COLUMNS} FROM action_attempts WHERE active_slot = ?`)
      .get(ACTIVE_SLOT) as ActionRow | null;
    return row === null ? null : toRecord(row);
  }

  list(limit = 100): readonly JournalRecord[] {
    this.assertOpen();
    assertSafeInteger(limit, "limit", 1);
    const rows = this.database
      .query(
        `SELECT ${ACTION_COLUMNS}
         FROM action_attempts
         ORDER BY created_at_ms DESC, rowid DESC
         LIMIT ?`,
      )
      .all(limit) as ActionRow[];
    return rows.map(toRecord);
  }

  markBroadcast(
    actionKey: Hex,
    transactionHash?: Hex,
    broadcastAtMs = this.currentTimeMs(),
  ): JournalRecord {
    this.assertOwnsProcessLock();
    assertSafeInteger(broadcastAtMs, "broadcastAtMs");

    return this.immediateTransaction(() => {
      const current = this.require(actionKey);
      if (
        transactionHash !== undefined &&
        transactionHash.toLowerCase() !== current.transactionHash.toLowerCase()
      ) {
        throw new JournalInvariantError(
          `RPC returned ${transactionHash} for persisted transaction ${current.transactionHash}`,
        );
      }

      if (current.status === "mined" || current.status === "verified") {
        return current;
      }
      if (current.status === "failed" || current.status === "superseded") {
        throw new JournalInvariantError(
          `cannot mark terminal action ${actionKey} as broadcast (${current.status})`,
        );
      }

      this.database
        .query(
          `UPDATE action_attempts
           SET status = 'broadcast', broadcast_attempts = broadcast_attempts + 1,
               broadcast_at_ms = COALESCE(broadcast_at_ms, ?), updated_at_ms = ?
           WHERE action_key = ?`,
        )
        .run(broadcastAtMs, broadcastAtMs, actionKey);
      return this.require(actionKey);
    });
  }

  markMined(
    actionKey: Hex,
    receipt: TransactionReceipt,
    minedAtMs = this.currentTimeMs(),
  ): JournalRecord {
    this.assertOwnsProcessLock();
    assertSafeInteger(minedAtMs, "minedAtMs");
    assertSafeInteger(receipt.confirmations, "receipt.confirmations", 1);
    if (!receipt.confirmed) {
      throw new JournalInvariantError(
        `cannot persist unconfirmed receipt for ${actionKey}`,
      );
    }

    return this.immediateTransaction(() => {
      const current = this.require(actionKey);
      if (receipt.transactionHash.toLowerCase() !== current.transactionHash.toLowerCase()) {
        throw new JournalInvariantError(
          `receipt hash ${receipt.transactionHash} does not match ${current.transactionHash}`,
        );
      }
      if (current.status === "failed" || current.status === "superseded") {
        throw new JournalInvariantError(
          `cannot mark terminal action ${actionKey} as mined (${current.status})`,
        );
      }
      if (current.status === "verified") {
        return current;
      }

      this.database
        .query(
          `UPDATE action_attempts
           SET status = 'mined', mined_at_ms = COALESCE(mined_at_ms, ?), updated_at_ms = ?,
               receipt_block_number = ?, receipt_block_hash = ?, receipt_confirmations = ?,
               receipt_success = ?, receipt_gas_used = ?,
               receipt_effective_gas_price = ?
           WHERE action_key = ?`,
        )
        .run(
          minedAtMs,
          minedAtMs,
          receipt.blockNumber.toString(),
          receipt.blockHash,
          receipt.confirmations,
          receipt.success ? 1 : 0,
          receipt.gasUsed.toString(),
          receipt.effectiveGasPrice.toString(),
          actionKey,
        );
      return this.require(actionKey);
    });
  }

  /** Returns a formerly mined action to receipt reconciliation after a reorg. */
  markReorged(
    actionKey: Hex,
    detail?: unknown,
    observedAtMs = this.currentTimeMs(),
  ): JournalRecord {
    this.assertOwnsProcessLock();
    assertSafeInteger(observedAtMs, "observedAtMs");

    return this.immediateTransaction(() => {
      const current = this.require(actionKey);
      if (current.status !== "mined") {
        throw new JournalInvariantError(
          `cannot reconcile a reorg for ${actionKey} from status ${current.status}`,
        );
      }
      const failureDetail = detail === undefined ? null : sanitizedErrorMessage(detail);
      this.database
        .query(
          `UPDATE action_attempts
           SET status = 'broadcast', mined_at_ms = NULL, updated_at_ms = ?,
               receipt_block_number = NULL, receipt_block_hash = NULL,
               receipt_confirmations = NULL, receipt_success = NULL,
               receipt_gas_used = NULL, receipt_effective_gas_price = NULL,
               failure_detail = ?
           WHERE action_key = ?`,
        )
        .run(observedAtMs, failureDetail, actionKey);
      return this.require(actionKey);
    });
  }

  markVerified(actionKey: Hex, verifiedAtMs = this.currentTimeMs()): JournalRecord {
    this.assertOwnsProcessLock();
    assertSafeInteger(verifiedAtMs, "verifiedAtMs");

    return this.immediateTransaction(() => {
      const current = this.require(actionKey);
      if (current.status === "verified") {
        return current;
      }
      if (current.status !== "mined") {
        throw new JournalInvariantError(
          `cannot verify action ${actionKey} from status ${current.status}`,
        );
      }
      if (current.receipt?.success !== true) {
        throw new JournalInvariantError(`cannot verify action ${actionKey} with reverted receipt`);
      }

      this.database
        .query(
          `UPDATE action_attempts
           SET status = 'verified', active_slot = NULL, terminal_at_ms = ?, updated_at_ms = ?
           WHERE action_key = ?`,
        )
        .run(verifiedAtMs, verifiedAtMs, actionKey);
      return this.require(actionKey);
    });
  }

  markFailed(
    actionKey: Hex,
    reason: FailureReason,
    detail?: unknown,
    failedAtMs = this.currentTimeMs(),
  ): JournalRecord {
    this.assertOwnsProcessLock();
    assertSafeInteger(failedAtMs, "failedAtMs");

    return this.immediateTransaction(() => {
      const current = this.require(actionKey);
      if (current.status === "failed") {
        return current;
      }
      if (current.status === "verified" || current.status === "superseded") {
        throw new JournalInvariantError(
          `cannot fail terminal action ${actionKey} from status ${current.status}`,
        );
      }

      const failureDetail = detail === undefined ? null : sanitizedErrorMessage(detail);
      this.database
        .query(
          `UPDATE action_attempts
           SET status = 'failed', active_slot = NULL, terminal_at_ms = ?, updated_at_ms = ?,
               failure_reason = ?, failure_detail = ?
           WHERE action_key = ?`,
        )
        .run(failedAtMs, failedAtMs, reason, failureDetail, actionKey);
      return this.require(actionKey);
    });
  }

  markSuperseded(
    actionKey: Hex,
    detail?: unknown,
    supersededAtMs = this.currentTimeMs(),
  ): JournalRecord {
    this.assertOwnsProcessLock();
    assertSafeInteger(supersededAtMs, "supersededAtMs");

    return this.immediateTransaction(() => {
      const current = this.require(actionKey);
      if (current.status === "superseded") {
        return current;
      }
      if (
        current.status === "verified" ||
        current.status === "failed" ||
        current.status === "mined"
      ) {
        throw new JournalInvariantError(
          `cannot supersede terminal action ${actionKey} from status ${current.status}`,
        );
      }

      const failureDetail = detail === undefined ? null : sanitizedErrorMessage(detail);
      this.database
        .query(
          `UPDATE action_attempts
           SET status = 'superseded', active_slot = NULL, terminal_at_ms = ?, updated_at_ms = ?,
               failure_detail = ?
           WHERE action_key = ?`,
        )
        .run(supersededAtMs, supersededAtMs, failureDetail, actionKey);
      return this.require(actionKey);
    });
  }

  /** Atomically claims an alert emission, including cooldown deduplication. */
  claimAlert(key: string, cooldownMs: number, emittedAtMs = this.currentTimeMs()): boolean {
    this.assertOwnsProcessLock();
    this.validateAlertKey(key);
    assertSafeInteger(cooldownMs, "cooldownMs");
    assertSafeInteger(emittedAtMs, "emittedAtMs");

    return this.immediateTransaction(() => {
      const current = this.readAlert(key);
      const shouldEmit =
        current === null ||
        current.active === 0 ||
        current.last_emitted_at_ms === null ||
        emittedAtMs - current.last_emitted_at_ms >= cooldownMs;

      if (!shouldEmit) {
        return false;
      }

      this.database
        .query(
          `INSERT INTO alert_state (
             alert_key, active, emission_count, last_emitted_at_ms, resolved_at_ms
           ) VALUES (?, 1, 1, ?, NULL)
           ON CONFLICT(alert_key) DO UPDATE SET
             active = 1,
             emission_count = alert_state.emission_count + 1,
             last_emitted_at_ms = excluded.last_emitted_at_ms,
             resolved_at_ms = NULL`,
        )
        .run(key, emittedAtMs);
      return true;
    });
  }

  resolveAlert(key: string, resolvedAtMs = this.currentTimeMs()): AlertState | null {
    this.assertOwnsProcessLock();
    this.validateAlertKey(key);
    assertSafeInteger(resolvedAtMs, "resolvedAtMs");

    return this.immediateTransaction(() => {
      const current = this.readAlert(key);
      if (current === null) {
        return null;
      }
      this.database
        .query(
          `UPDATE alert_state
           SET active = 0, resolved_at_ms = ?
           WHERE alert_key = ?`,
        )
        .run(resolvedAtMs, key);
      return this.getAlertState(key);
    });
  }

  getAlertState(key: string): AlertState | null {
    this.assertOpen();
    this.validateAlertKey(key);
    const row = this.readAlert(key);
    if (row === null) {
      return null;
    }
    return {
      key: row.alert_key,
      active: row.active === 1,
      emissionCount: row.emission_count,
      lastEmittedAtMs: row.last_emitted_at_ms,
      resolvedAtMs: row.resolved_at_ms,
    };
  }

  close(options: CloseJournalOptions = {}): void {
    if (this.closed) {
      return;
    }

    let releaseError: unknown;
    try {
      if (options.releaseProcessLock !== false && this.lockToken !== null) {
        this.releaseProcessLock();
      }
    } catch (error) {
      releaseError = error;
    } finally {
      this.database.close(false);
      this.closed = true;
      this.lockToken = null;
      this.lockInfo = null;
    }

    if (releaseError !== undefined) {
      throw releaseError;
    }
  }

  private initializeSchema(): void {
    const versionRow = this.database.query("PRAGMA user_version").get() as
      | { user_version: number }
      | null;
    const version = versionRow?.user_version ?? 0;
    if (
      version !== 0 &&
      version !== 1 &&
      version !== 2 &&
      version !== SCHEMA_VERSION
    ) {
      throw new JournalInvariantError(
        `unsupported journal schema version ${version}; expected ${SCHEMA_VERSION}`,
      );
    }

    if (version === 1 || version === 2) {
      // A pre-v3 lock cannot prove which machine owns it. Keep the value NULL so
      // acquisition requires an explicitly fenced takeover.
      this.database.exec(
        "ALTER TABLE process_lock ADD COLUMN host_identity TEXT",
      );
    }

    this.database.exec(`
      CREATE TABLE IF NOT EXISTS action_attempts (
        action_key TEXT PRIMARY KEY NOT NULL,
        epoch TEXT NOT NULL,
        phase INTEGER NOT NULL,
        action_code INTEGER NOT NULL,
        state_version TEXT NOT NULL,
        plan_hash TEXT NOT NULL,
        state_hash TEXT NOT NULL,
        max_operations INTEGER NOT NULL,
        nonce INTEGER NOT NULL,
        raw_transaction TEXT NOT NULL,
        transaction_hash TEXT NOT NULL,
        gas_limit TEXT NOT NULL,
        max_fee_per_gas TEXT NOT NULL,
        status TEXT NOT NULL CHECK (
          status IN ('signed', 'broadcast', 'mined', 'verified', 'failed', 'superseded')
        ),
        active_slot INTEGER,
        broadcast_attempts INTEGER NOT NULL DEFAULT 0,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL,
        broadcast_at_ms INTEGER,
        mined_at_ms INTEGER,
        terminal_at_ms INTEGER,
        receipt_block_number TEXT,
        receipt_block_hash TEXT,
        receipt_confirmations INTEGER,
        receipt_success INTEGER CHECK (receipt_success IN (0, 1)),
        receipt_gas_used TEXT,
        receipt_effective_gas_price TEXT,
        failure_reason TEXT,
        failure_detail TEXT,
        CHECK (
          (status IN ('signed', 'broadcast', 'mined') AND active_slot = 1)
          OR
          (status IN ('verified', 'failed', 'superseded') AND active_slot IS NULL)
        )
      );

      CREATE UNIQUE INDEX IF NOT EXISTS one_active_action
        ON action_attempts(active_slot)
        WHERE active_slot IS NOT NULL;

      CREATE INDEX IF NOT EXISTS action_attempts_epoch
        ON action_attempts(epoch, created_at_ms);

      CREATE TABLE IF NOT EXISTS process_lock (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        token TEXT NOT NULL,
        hostname TEXT NOT NULL,
        host_identity TEXT NOT NULL,
        pid INTEGER NOT NULL,
        process_started_at_ms INTEGER NOT NULL,
        acquired_at_ms INTEGER NOT NULL,
        heartbeat_at_ms INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deployment_binding (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        identity TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_state (
        alert_key TEXT PRIMARY KEY NOT NULL,
        active INTEGER NOT NULL CHECK (active IN (0, 1)),
        emission_count INTEGER NOT NULL,
        last_emitted_at_ms INTEGER,
        resolved_at_ms INTEGER
      );

      CREATE TABLE IF NOT EXISTS admission_quarantine (
        singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
        state_key TEXT NOT NULL,
        policy_key TEXT NOT NULL,
        epoch TEXT NOT NULL,
        phase INTEGER NOT NULL,
        action_code INTEGER NOT NULL,
        state_version TEXT NOT NULL,
        plan_hash TEXT NOT NULL,
        state_hash TEXT NOT NULL,
        failure_reason TEXT NOT NULL,
        failure_detail TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL
      );

      PRAGMA user_version = ${SCHEMA_VERSION};
    `);
  }

  private validateSignedAction(action: SignedAction): void {
    assertSafeInteger(action.phase, "phase");
    assertSafeInteger(action.action, "action");
    assertSafeInteger(action.maxOperations, "maxOperations", 1);
    assertSafeInteger(action.nonce, "nonce");
    if (action.gasLimit <= 0n) {
      throw new JournalInvariantError("gasLimit must be positive");
    }
    if (action.maxFeePerGas <= 0n) {
      throw new JournalInvariantError("maxFeePerGas must be positive");
    }
    if (keccak256(action.rawTransaction).toLowerCase() !== action.transactionHash.toLowerCase()) {
      throw new JournalInvariantError(
        `transaction hash does not match signed raw transaction for ${action.actionKey}`,
      );
    }
  }

  private validateAlertKey(key: string): void {
    if (key.length === 0 || key.length > 256) {
      throw new JournalInvariantError("alert key must contain between 1 and 256 characters");
    }
  }

  private readProcessLock(): ProcessLockRow | null {
    return this.database
      .query(
        `SELECT token, hostname, host_identity, pid, process_started_at_ms,
                acquired_at_ms, heartbeat_at_ms
         FROM process_lock
         WHERE singleton = 1`,
      )
      .get() as ProcessLockRow | null;
  }

  private readAlert(key: string): AlertRow | null {
    return this.database
      .query(
        `SELECT alert_key, active, emission_count, last_emitted_at_ms, resolved_at_ms
         FROM alert_state
         WHERE alert_key = ?`,
      )
      .get(key) as AlertRow | null;
  }

  private immediateTransaction<T>(operation: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.database.exec("ROLLBACK");
      } catch {
        // Preserve the causal error. SQLite will release the transaction when the
        // connection closes if rollback itself fails.
      }
      throw error;
    }
  }

  private assertOwnsProcessLock(): void {
    this.assertOpen();
    if (this.lockToken === null) {
      throw new JournalLockError("keeper journal mutation requires the process lock");
    }

    const current = this.readProcessLock();
    if (
      current === null ||
      current.token !== this.lockToken ||
      current.host_identity !== this.hostIdentity ||
      current.pid !== this.pid
    ) {
      this.lockToken = null;
      this.lockInfo = null;
      throw new JournalLockError("keeper journal process lock is not owned by this process");
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new JournalInvariantError("keeper journal is closed");
    }
  }

  private prepareSecureFilesystemPath(databasePath: string): void {
    const parent = dirname(databasePath);
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    const parentStat = lstatSync(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) {
      throw new JournalInvariantError(
        "journal parent must be a real directory, not a symlink",
      );
    }
    if ((parentStat.mode & 0o077) !== 0) {
      throw new JournalInvariantError(
        "journal parent permissions must deny all group and other access (mode 0700)",
      );
    }
    const getuid = process.getuid;
    if (getuid !== undefined && parentStat.uid !== getuid.call(process)) {
      throw new JournalInvariantError("journal parent must be owned by the keeper user");
    }
    if (existsSync(databasePath)) {
      const databaseStat = lstatSync(databasePath);
      if (!databaseStat.isFile() || databaseStat.isSymbolicLink()) {
        throw new JournalInvariantError(
          "journal database must be a regular file, not a symlink",
        );
      }
      if (getuid !== undefined && databaseStat.uid !== getuid.call(process)) {
        throw new JournalInvariantError("journal database must be owned by the keeper user");
      }
    }
  }

  private secureDatabaseFiles(): void {
    for (const path of [
      this.databasePath,
      `${this.databasePath}-wal`,
      `${this.databasePath}-shm`,
    ]) {
      if (existsSync(path)) chmodSync(path, 0o600);
    }
  }

  private currentTimeMs(): number {
    const value = this.now();
    assertSafeInteger(value, "current time");
    return value;
  }
}

export { KeeperJournal as Journal };
