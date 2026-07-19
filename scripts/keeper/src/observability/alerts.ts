import { randomUUID } from "node:crypto";
import {
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname } from "node:path";

import { actionName, phaseName } from "../domain.ts";
import {
  KeeperError,
  sanitizedErrorMessage,
  type FailureReason,
} from "../errors.ts";
import {
  redactForLogging,
  type StructuredLogger,
} from "./logger.ts";

export type AlertSeverity = "info" | "warning" | "critical";
export type AlertContext = Readonly<Record<string, unknown>>;

export interface AlertNotification {
  readonly alert_id: string;
  readonly context: Readonly<Record<string, unknown>>;
  readonly dedupe_key: string;
  readonly failure_reason: FailureReason;
  readonly observed_at: string;
  readonly occurrence_count: number;
  readonly severity: AlertSeverity;
  readonly summary: string;
  readonly suppressed_since_last: number;
}

export interface AlertInput {
  readonly context?: AlertContext;
  readonly cooldownMs?: number;
  readonly dedupeKey?: string;
  readonly reason: FailureReason;
  readonly severity: AlertSeverity;
  readonly summary: string;
}

export interface AlertSink {
  /** Stable identifier persisted with pending delivery state. */
  readonly name: string;
  send(alert: AlertNotification): Promise<void>;
}

interface PendingAlert {
  readonly alert: AlertNotification;
  readonly createdAtMs: number;
  lastAttemptAtMs?: number;
  remainingSinks: string[];
}

interface NotificationState {
  lastObservedAtMs: number;
  lastSentAtMs?: number;
  pending?: PendingAlert;
  suppressedSinceLast: number;
  totalOccurrences: number;
}

interface RepeatedFailureState {
  consecutiveFailures: number;
  firstFailureAtMs: number;
  lastFailureAtMs: number;
  lastReason: FailureReason;
}

export interface AlertManagerState {
  readonly failures: Record<string, RepeatedFailureState>;
  readonly notifications: Record<string, NotificationState>;
  readonly version: 1;
}

export interface AlertStateStore {
  load(): Promise<AlertManagerState>;
  save(state: AlertManagerState): Promise<void>;
}

function emptyState(): AlertManagerState {
  return { failures: {}, notifications: {}, version: 1 };
}

function cloneState(state: AlertManagerState): AlertManagerState {
  return structuredClone(state);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

const KNOWN_FAILURE_REASONS: Readonly<Record<FailureReason, true>> = {
  accounting_read_failure: true,
  chain_mismatch: true,
  contract_revert: true,
  core_action_rejected: true,
  core_verification_timeout: true,
  deployment_mismatch: true,
  gas_cap_exceeded: true,
  gas_price_exceeded: true,
  insufficient_gas_balance: true,
  invalid_configuration: true,
  missed_window: true,
  nonce_conflict: true,
  paused: true,
  plan_stale: true,
  receipt_reverted: true,
  receipt_timeout: true,
  repeated_failure: true,
  risk_tripped: true,
  role_lost: true,
  rpc_failure: true,
  shutdown: true,
  unknown_action: true,
};

function isFailureReason(value: unknown): value is FailureReason {
  return (
    typeof value === "string" &&
    Object.hasOwn(KNOWN_FAILURE_REASONS, value)
  );
}

function invalidState(message: string): KeeperError {
  return new KeeperError(
    `Invalid alert state: ${message}`,
    "invalid_configuration",
    false,
  );
}

function validateAlert(value: unknown): value is AlertNotification {
  if (!isRecord(value) || !isRecord(value.context)) {
    return false;
  }
  return (
    typeof value.alert_id === "string" &&
    typeof value.dedupe_key === "string" &&
    isFailureReason(value.failure_reason) &&
    typeof value.observed_at === "string" &&
    isNonNegativeInteger(value.occurrence_count) &&
    (value.severity === "info" ||
      value.severity === "warning" ||
      value.severity === "critical") &&
    typeof value.summary === "string" &&
    isNonNegativeInteger(value.suppressed_since_last)
  );
}

function validateState(value: unknown): AlertManagerState {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isRecord(value.notifications) ||
    !isRecord(value.failures)
  ) {
    throw invalidState("unsupported schema");
  }

  for (const [key, rawNotification] of Object.entries(value.notifications)) {
    if (!isRecord(rawNotification)) {
      throw invalidState(`notification ${key} is not an object`);
    }
    if (
      !isNonNegativeInteger(rawNotification.lastObservedAtMs) ||
      !isNonNegativeInteger(rawNotification.suppressedSinceLast) ||
      !isNonNegativeInteger(rawNotification.totalOccurrences) ||
      (rawNotification.lastSentAtMs !== undefined &&
        !isNonNegativeInteger(rawNotification.lastSentAtMs))
    ) {
      throw invalidState(`notification ${key} has invalid counters`);
    }
    if (rawNotification.pending !== undefined) {
      if (
        !isRecord(rawNotification.pending) ||
        !validateAlert(rawNotification.pending.alert) ||
        !isNonNegativeInteger(rawNotification.pending.createdAtMs) ||
        (rawNotification.pending.lastAttemptAtMs !== undefined &&
          !isNonNegativeInteger(rawNotification.pending.lastAttemptAtMs)) ||
        !Array.isArray(rawNotification.pending.remainingSinks) ||
        rawNotification.pending.remainingSinks.some(
          (sink) => typeof sink !== "string",
        )
      ) {
        throw invalidState(`notification ${key} has invalid pending delivery`);
      }
    }
  }

  for (const [key, rawFailure] of Object.entries(value.failures)) {
    if (
      !isRecord(rawFailure) ||
      !isNonNegativeInteger(rawFailure.consecutiveFailures) ||
      !isNonNegativeInteger(rawFailure.firstFailureAtMs) ||
      !isNonNegativeInteger(rawFailure.lastFailureAtMs) ||
      !isFailureReason(rawFailure.lastReason)
    ) {
      throw invalidState(`failure counter ${key} is invalid`);
    }
  }

  return cloneState(value as unknown as AlertManagerState);
}

export class MemoryAlertStateStore implements AlertStateStore {
  #state: AlertManagerState;

  constructor(initialState: AlertManagerState = emptyState()) {
    this.#state = validateState(initialState);
  }

  async load(): Promise<AlertManagerState> {
    return cloneState(this.#state);
  }

  async save(state: AlertManagerState): Promise<void> {
    this.#state = validateState(state);
  }
}

export class FileAlertStateStore implements AlertStateStore {
  readonly #path: string;

  constructor(path: string) {
    if (path.length === 0 || path.includes("\0")) {
      throw new TypeError("alert state path must be non-empty and contain no NUL bytes");
    }
    this.#path = path;
  }

  async load(): Promise<AlertManagerState> {
    let contents: string;
    try {
      contents = await readFile(this.#path, "utf8");
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return emptyState();
      }
      throw error;
    }

    try {
      return validateState(JSON.parse(contents));
    } catch (error) {
      if (error instanceof KeeperError) {
        throw error;
      }
      throw invalidState("file is not valid JSON");
    }
  }

  async save(state: AlertManagerState): Promise<void> {
    const validated = validateState(state);
    const directory = dirname(this.#path);
    await mkdir(directory, { mode: 0o700, recursive: true });
    const temporaryPath = `${this.#path}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(validated)}\n`, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, this.#path);
    } catch (error) {
      await unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}

export class LogAlertSink implements AlertSink {
  readonly name: string;
  readonly #logger: StructuredLogger;

  constructor(logger: StructuredLogger, name: string = "structured-log") {
    assertSinkName(name);
    this.name = name;
    this.#logger = logger;
  }

  async send(alert: AlertNotification): Promise<void> {
    const level =
      alert.severity === "critical"
        ? "error"
        : alert.severity === "warning"
          ? "warn"
          : "info";
    this.#logger.log(level, "keeper_alert", {
      alert_id: alert.alert_id,
      context: alert.context,
      dedupe_key: alert.dedupe_key,
      failure_reason: alert.failure_reason,
      observed_at: alert.observed_at,
      occurrence_count: alert.occurrence_count,
      severity: alert.severity,
      summary: alert.summary,
      suppressed_since_last: alert.suppressed_since_last,
    });
  }
}

export interface WebhookAlertSinkOptions {
  readonly allowInsecureHttp?: boolean;
  readonly fetch?: typeof fetch;
  readonly headers?: Readonly<Record<string, string>>;
  readonly name?: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly url: string | URL;
}

export class WebhookAlertSink implements AlertSink {
  readonly name: string;
  readonly #fetch: typeof fetch;
  readonly #headers: Headers;
  readonly #timeoutMs: number;
  readonly #url: URL;
  readonly #shutdownSignal: AbortSignal | undefined;

  constructor(options: WebhookAlertSinkOptions) {
    this.#url = new URL(options.url);
    if (
      this.#url.protocol !== "https:" &&
      !(options.allowInsecureHttp === true && this.#url.protocol === "http:")
    ) {
      throw new TypeError("webhook URL must use HTTPS");
    }
    this.name = options.name ?? "webhook";
    assertSinkName(this.name);
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#headers = new Headers(options.headers);
    this.#headers.set("Content-Type", "application/json");
    this.#timeoutMs = options.timeoutMs ?? 10_000;
    this.#shutdownSignal = options.signal;
    if (!Number.isSafeInteger(this.#timeoutMs) || this.#timeoutMs < 1) {
      throw new RangeError("webhook timeoutMs must be a positive safe integer");
    }
  }

  async send(alert: AlertNotification): Promise<void> {
    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), this.#timeoutMs);
    try {
      const signal =
        this.#shutdownSignal === undefined
          ? abortController.signal
          : AbortSignal.any([
              abortController.signal,
              this.#shutdownSignal,
            ]);
      const response = await this.#fetch(this.#url, {
        body: JSON.stringify(alert),
        headers: this.#headers,
        method: "POST",
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        throw new Error(`Alert webhook returned HTTP ${response.status}`);
      }
    } finally {
      clearTimeout(timeout);
    }
  }
}

function assertSinkName(name: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/u.test(name)) {
    throw new TypeError("alert sink name must be 1-64 safe identifier characters");
  }
}

export interface AlertManagerOptions {
  readonly cooldownMs?: number;
  readonly nowMs?: () => number;
  readonly sinks: readonly AlertSink[];
  readonly store?: AlertStateStore;
}

export type AlertDispatchStatus = "delivered" | "suppressed" | "pending";

export interface AlertDispatchResult {
  readonly alert: AlertNotification;
  readonly cooldownRemainingMs: number;
  readonly remainingSinks: readonly string[];
  readonly status: AlertDispatchStatus;
}

export interface RepeatedFailureInput {
  readonly context?: AlertContext;
  readonly cooldownMs?: number;
  readonly failureKey: string;
  readonly reason: FailureReason;
  readonly severity?: AlertSeverity;
  readonly summary?: string;
  readonly threshold: number;
}

export interface RepeatedFailureResult {
  readonly alert?: AlertDispatchResult;
  readonly consecutiveFailures: number;
}

export type OperationalAlertType =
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

export interface OperationalAlert {
  readonly fields: AlertContext;
  readonly key: string;
  readonly severity: "warning" | "critical";
  readonly summary: string;
  readonly type: OperationalAlertType;
}

const OPERATIONAL_FAILURE_REASON: Readonly<
  Record<OperationalAlertType, FailureReason>
> = {
  accounting_read_failure: "accounting_read_failure",
  core_action_delayed: "core_verification_timeout",
  core_action_rejected: "core_action_rejected",
  drawdown_risk_trip: "risk_tripped",
  low_gas: "insufficient_gas_balance",
  missed_rebalance_window: "missed_window",
  nonce_conflict: "nonce_conflict",
  paused: "paused",
  repeated_failures: "repeated_failure",
  role_loss: "role_lost",
  stale_plan: "plan_stale",
};

function assertCooldown(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("alert cooldown must be a non-negative safe integer");
  }
}

function assertStateKey(value: string, field: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9:_.-]{0,255}$/u.test(value)) {
    throw new TypeError(
      `${field} must be a 1-256 character identifier without secrets or whitespace`,
    );
  }
}

function sanitizedContext(context: AlertContext | undefined): Record<string, unknown> {
  const enriched: Record<string, unknown> = { ...(context ?? {}) };
  if (typeof enriched.phase === "number") {
    enriched.phase_name = phaseName(enriched.phase);
  }
  if (typeof enriched.action === "number") {
    enriched.action_name = actionName(enriched.action);
  }

  const redacted = redactForLogging(enriched);
  return isRecord(redacted) ? redacted : { value: redacted };
}

function defaultDedupeKey(
  reason: FailureReason,
  context: Readonly<Record<string, unknown>>,
): string {
  const epoch = stableDedupePart(context.epoch);
  const phase = stableDedupePart(context.phase_name ?? context.phase);
  return `${reason}:${epoch}:${phase}`;
}

function stableDedupePart(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
    return "global";
  }
  const normalized = String(value).replace(/[^a-zA-Z0-9_.-]/gu, "_").slice(0, 64);
  return normalized.length === 0 ? "global" : normalized;
}

function sanitizedSummary(summary: string): string {
  if (summary.length === 0) {
    throw new TypeError("alert summary must not be empty");
  }
  const redacted = redactForLogging(sanitizedErrorMessage(summary), {
    maxStringLength: 500,
  });
  return typeof redacted === "string" ? redacted : "[redacted-alert-summary]";
}

/**
 * Alert coordinator with persisted dedupe/repeated-failure state and a durable
 * pending-delivery record. Sink consumers should deduplicate by alert_id: a
 * crash after delivery but before acknowledgement can cause at-least-once
 * replay with the same ID.
 */
export class AlertManager {
  readonly #cooldownMs: number;
  readonly #nowMs: () => number;
  readonly #sinks: ReadonlyMap<string, AlertSink>;
  readonly #store: AlertStateStore;
  #tail: Promise<void> = Promise.resolve();

  constructor(options: AlertManagerOptions) {
    if (options.sinks.length === 0) {
      throw new TypeError("at least one alert sink is required");
    }
    const sinks = new Map<string, AlertSink>();
    for (const sink of options.sinks) {
      assertSinkName(sink.name);
      if (sinks.has(sink.name)) {
        throw new TypeError(`duplicate alert sink name: ${sink.name}`);
      }
      sinks.set(sink.name, sink);
    }
    this.#sinks = sinks;
    this.#cooldownMs = options.cooldownMs ?? 300_000;
    assertCooldown(this.#cooldownMs);
    this.#nowMs = options.nowMs ?? Date.now;
    this.#store = options.store ?? new MemoryAlertStateStore();
  }

  trigger(input: AlertInput): Promise<AlertDispatchResult> {
    return this.#exclusive(async () => {
      const state = await this.#store.load();
      return this.#triggerLocked(state, input);
    });
  }

  /** Adapter for the keeper core's operational alert shape. */
  async emit(alert: OperationalAlert): Promise<void> {
    const result = await this.trigger({
      context: { ...alert.fields, alert_type: alert.type },
      dedupeKey: alert.key,
      reason: OPERATIONAL_FAILURE_REASON[alert.type],
      severity: alert.severity,
      summary: alert.summary,
    });
    if (result.status === "pending") {
      throw new KeeperError(
        `Alert delivery remains pending for configured sinks: ${result.remainingSinks.join(",")}`,
        "rpc_failure",
        true,
      );
    }
  }

  recordFailure(input: RepeatedFailureInput): Promise<RepeatedFailureResult> {
    return this.#exclusive(async () => {
      assertStateKey(input.failureKey, "failureKey");
      if (!Number.isSafeInteger(input.threshold) || input.threshold < 1) {
        throw new RangeError("repeated failure threshold must be a positive safe integer");
      }

      const state = await this.#store.load();
      const now = this.#safeNow();
      const prior = state.failures[input.failureKey];
      const consecutiveFailures = (prior?.consecutiveFailures ?? 0) + 1;
      state.failures[input.failureKey] = {
        consecutiveFailures,
        firstFailureAtMs: prior?.firstFailureAtMs ?? now,
        lastFailureAtMs: now,
        lastReason: input.reason,
      };
      await this.#store.save(state);

      if (consecutiveFailures < input.threshold) {
        return { consecutiveFailures };
      }

      const result = await this.#triggerLocked(state, {
        context: {
          ...(input.context ?? {}),
          consecutive_failures: consecutiveFailures,
          original_failure_reason: input.reason,
        },
        ...(input.cooldownMs === undefined
          ? {}
          : { cooldownMs: input.cooldownMs }),
        dedupeKey: `repeated_failure:${input.failureKey}`,
        reason: "repeated_failure",
        severity: input.severity ?? "warning",
        summary:
          input.summary ??
          `Repeated keeper failure threshold reached for ${input.failureKey}`,
      });
      return { alert: result, consecutiveFailures };
    });
  }

  recordSuccess(failureKey: string): Promise<void> {
    return this.#exclusive(async () => {
      assertStateKey(failureKey, "failureKey");
      const state = await this.#store.load();
      if (state.failures[failureKey] !== undefined) {
        delete state.failures[failureKey];
        await this.#store.save(state);
      }
    });
  }

  /** Clears a resolved alert and cancels any no-longer-actionable pending delivery. */
  resolve(dedupeKey: string): Promise<void> {
    return this.#exclusive(async () => {
      assertStateKey(dedupeKey, "dedupeKey");
      const state = await this.#store.load();
      if (state.notifications[dedupeKey] !== undefined) {
        delete state.notifications[dedupeKey];
        await this.#store.save(state);
      }
    });
  }

  /** Retry durable, incomplete sink deliveries after startup or sink recovery. */
  flushPending(): Promise<readonly AlertDispatchResult[]> {
    return this.#exclusive(async () => {
      const state = await this.#store.load();
      const results: AlertDispatchResult[] = [];
      for (const dedupeKey of Object.keys(state.notifications).sort()) {
        const notification = state.notifications[dedupeKey];
        if (notification?.pending !== undefined) {
          results.push(await this.#deliverPending(state, dedupeKey, true));
        }
      }
      return results;
    });
  }

  async #triggerLocked(
    state: AlertManagerState,
    input: AlertInput,
  ): Promise<AlertDispatchResult> {
    const now = this.#safeNow();
    const cooldown = input.cooldownMs ?? this.#cooldownMs;
    assertCooldown(cooldown);
    const context = sanitizedContext(input.context);
    const dedupeKey = input.dedupeKey ?? defaultDedupeKey(input.reason, context);
    assertStateKey(dedupeKey, "dedupeKey");

    let notification = state.notifications[dedupeKey];
    if (notification === undefined) {
      notification = {
        lastObservedAtMs: now,
        suppressedSinceLast: 0,
        totalOccurrences: 0,
      };
      state.notifications[dedupeKey] = notification;
    }
    notification.lastObservedAtMs = now;
    notification.totalOccurrences += 1;

    if (notification.pending !== undefined) {
      notification.suppressedSinceLast += 1;
      await this.#store.save(state);
      const sinceAttempt = now - (notification.pending.lastAttemptAtMs ?? 0);
      if (sinceAttempt < cooldown) {
        return {
          alert: notification.pending.alert,
          cooldownRemainingMs: cooldown - sinceAttempt,
          remainingSinks: [...notification.pending.remainingSinks],
          status: "suppressed",
        };
      }
      return this.#deliverPending(state, dedupeKey, false);
    }

    const elapsed = now - (notification.lastSentAtMs ?? Number.NEGATIVE_INFINITY);
    if (elapsed < cooldown) {
      notification.suppressedSinceLast += 1;
      await this.#store.save(state);
      return {
        alert: this.#notification(
          input,
          context,
          dedupeKey,
          notification,
          now,
        ),
        cooldownRemainingMs: cooldown - elapsed,
        remainingSinks: [],
        status: "suppressed",
      };
    }

    const alert = this.#notification(
      input,
      context,
      dedupeKey,
      notification,
      now,
    );
    notification.pending = {
      alert,
      createdAtMs: now,
      remainingSinks: [...this.#sinks.keys()],
    };
    await this.#store.save(state);
    return this.#deliverPending(state, dedupeKey, true);
  }

  #notification(
    input: AlertInput,
    context: Readonly<Record<string, unknown>>,
    dedupeKey: string,
    state: NotificationState,
    now: number,
  ): AlertNotification {
    return {
      alert_id: randomUUID(),
      context,
      dedupe_key: dedupeKey,
      failure_reason: input.reason,
      observed_at: new Date(now).toISOString(),
      occurrence_count: state.totalOccurrences,
      severity: input.severity,
      summary: sanitizedSummary(input.summary),
      suppressed_since_last: state.suppressedSinceLast,
    };
  }

  async #deliverPending(
    state: AlertManagerState,
    dedupeKey: string,
    force: boolean,
  ): Promise<AlertDispatchResult> {
    const notification = state.notifications[dedupeKey];
    const pending = notification?.pending;
    if (notification === undefined || pending === undefined) {
      throw invalidState(`pending notification ${dedupeKey} disappeared`);
    }

    const now = this.#safeNow();
    pending.lastAttemptAtMs = now;
    await this.#store.save(state);

    for (const sinkName of [...pending.remainingSinks]) {
      const sink = this.#sinks.get(sinkName);
      if (sink === undefined) {
        // A deployment removed a sink while it still had durable work. Keep the
        // record pending until configuration is restored or explicitly migrated.
        continue;
      }
      try {
        await sink.send(pending.alert);
        pending.remainingSinks = pending.remainingSinks.filter(
          (remaining) => remaining !== sinkName,
        );
        await this.#store.save(state);
      } catch {
        // Sink errors are reflected as a pending result. The caller's logger or
        // metrics layer can report the sink name without leaking response data.
      }
    }

    if (pending.remainingSinks.length === 0) {
      notification.lastSentAtMs = now;
      notification.suppressedSinceLast = Math.max(
        0,
        notification.totalOccurrences - pending.alert.occurrence_count,
      );
      delete notification.pending;
      await this.#store.save(state);
      return {
        alert: pending.alert,
        cooldownRemainingMs: 0,
        remainingSinks: [],
        status: "delivered",
      };
    }

    return {
      alert: pending.alert,
      cooldownRemainingMs: force ? 0 : this.#cooldownMs,
      remainingSinks: [...pending.remainingSinks],
      status: "pending",
    };
  }

  #safeNow(): number {
    const now = this.#nowMs();
    if (!Number.isSafeInteger(now) || now < 0) {
      throw new RangeError("alert clock must return non-negative integer milliseconds");
    }
    return now;
  }

  #exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#tail.then(operation, operation);
    this.#tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}

export interface CreateAlertManagerOptions {
  readonly additionalSinks?: readonly AlertSink[];
  readonly cooldownMs?: number;
  readonly logger: StructuredLogger;
  readonly nowMs?: () => number;
  readonly store?: AlertStateStore;
  readonly webhook?: WebhookAlertSinkOptions;
}

/** Creates a manager with a structured-log sink and an optional webhook sink. */
export function createAlertManager(
  options: CreateAlertManagerOptions,
): AlertManager {
  const sinks: AlertSink[] = [new LogAlertSink(options.logger)];
  if (options.webhook !== undefined) {
    sinks.push(new WebhookAlertSink(options.webhook));
  }
  sinks.push(...(options.additionalSinks ?? []));

  return new AlertManager({
    ...(options.cooldownMs === undefined
      ? {}
      : { cooldownMs: options.cooldownMs }),
    ...(options.nowMs === undefined ? {} : { nowMs: options.nowMs }),
    sinks,
    ...(options.store === undefined ? {} : { store: options.store }),
  });
}
