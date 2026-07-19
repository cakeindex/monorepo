import {
  ACTION_NAMES,
  PHASE_NAMES,
  actionName,
  phaseName,
  type NetworkName,
} from "../domain.ts";
import {
  sanitizedErrorMessage,
  type FailureReason,
} from "../errors.ts";

export type MetricLabels = Readonly<Record<string, string>>;
export type LabelPolicy = Readonly<Record<string, readonly string[]>>;

interface MetricDefinition {
  readonly help: string;
  readonly labels: readonly string[];
  readonly allowedValues: ReadonlyMap<string, ReadonlySet<string>>;
  readonly maxSeries: number;
  readonly name: string;
  readonly type: "counter" | "gauge" | "histogram";
}

interface ScalarSeries {
  readonly labels: readonly string[];
  value: number;
}

interface HistogramSeries {
  readonly bucketCounts: number[];
  count: number;
  readonly labels: readonly string[];
  sum: number;
}

const METRIC_NAME_PATTERN = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/u;
const LABEL_NAME_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/u;

function assertMetricName(name: string): void {
  if (!METRIC_NAME_PATTERN.test(name)) {
    throw new TypeError(`invalid Prometheus metric name: ${name}`);
  }
}

function assertHelp(help: string): void {
  if (help.length === 0 || help.includes("\0")) {
    throw new TypeError("metric help must be non-empty and contain no NUL bytes");
  }
}

function resolveLabelPolicy(policy: LabelPolicy): {
  readonly labels: readonly string[];
  readonly allowedValues: ReadonlyMap<string, ReadonlySet<string>>;
} {
  const labels = Object.keys(policy);
  const allowedValues = new Map<string, ReadonlySet<string>>();

  for (const label of labels) {
    if (!LABEL_NAME_PATTERN.test(label) || label === "le") {
      throw new TypeError(`invalid or reserved Prometheus label name: ${label}`);
    }
    const values = policy[label];
    if (values === undefined || values.length === 0) {
      throw new TypeError(`label ${label} must have at least one allowed value`);
    }
    if (new Set(values).size !== values.length) {
      throw new TypeError(`label ${label} has duplicate allowed values`);
    }
    for (const value of values) {
      if (value.length === 0 || value.length > 100 || value.includes("\0")) {
        throw new TypeError(`label ${label} contains an invalid allowed value`);
      }
    }
    allowedValues.set(label, new Set(values));
  }

  return { allowedValues, labels };
}

function finiteNumber(value: number | bigint, field: string): number {
  const numeric = typeof value === "bigint" ? Number(value) : value;
  if (!Number.isFinite(numeric)) {
    throw new RangeError(`${field} must be finite`);
  }
  return numeric;
}

function escapeHelp(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\n", "\\n");
}

function escapeLabel(value: string): string {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll('"', '\\"');
}

function sampleValue(value: number): string {
  return Object.is(value, -0) ? "0" : String(value);
}

function formatLabels(names: readonly string[], values: readonly string[]): string {
  if (names.length === 0) {
    return "";
  }
  return `{${names
    .map((name, index) => `${name}="${escapeLabel(values[index] ?? "")}"`)
    .join(",")}}`;
}

abstract class MetricBase {
  readonly definition: MetricDefinition;

  constructor(definition: MetricDefinition) {
    this.definition = definition;
  }

  protected labelValues(labels: MetricLabels): readonly string[] {
    const providedNames = Object.keys(labels);
    if (
      providedNames.length !== this.definition.labels.length ||
      providedNames.some((label) => !this.definition.allowedValues.has(label))
    ) {
      throw new TypeError(
        `${this.definition.name} requires exactly these labels: ${this.definition.labels.join(", ") || "(none)"}`,
      );
    }

    return this.definition.labels.map((label) => {
      const value = labels[label];
      const allowed = this.definition.allowedValues.get(label);
      if (value === undefined || allowed === undefined || !allowed.has(value)) {
        throw new RangeError(
          `${this.definition.name} label ${label} has an unapproved value`,
        );
      }
      return value;
    });
  }

  protected seriesKey(values: readonly string[]): string {
    return JSON.stringify(values);
  }

  protected assertSeriesCapacity(size: number, exists: boolean): void {
    if (!exists && size >= this.definition.maxSeries) {
      throw new RangeError(
        `${this.definition.name} reached its bounded series limit`,
      );
    }
  }

  abstract renderSamples(): readonly string[];
}

export class CounterMetric extends MetricBase {
  readonly #series = new Map<string, ScalarSeries>();

  increment(labels: MetricLabels = {}, amount: number = 1): void {
    if (!Number.isFinite(amount) || amount < 0) {
      throw new RangeError("counter increment must be a finite non-negative number");
    }
    const values = this.labelValues(labels);
    const key = this.seriesKey(values);
    const current = this.#series.get(key);
    this.assertSeriesCapacity(this.#series.size, current !== undefined);
    if (current === undefined) {
      this.#series.set(key, { labels: values, value: amount });
      return;
    }
    current.value += amount;
  }

  renderSamples(): readonly string[] {
    return [...this.#series.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([, series]) =>
          `${this.definition.name}${formatLabels(this.definition.labels, series.labels)} ${sampleValue(series.value)}`,
      );
  }
}

export class GaugeMetric extends MetricBase {
  readonly #series = new Map<string, ScalarSeries>();

  set(labels: MetricLabels = {}, value: number | bigint): void {
    const numeric = finiteNumber(value, "gauge value");
    const values = this.labelValues(labels);
    const key = this.seriesKey(values);
    const current = this.#series.get(key);
    this.assertSeriesCapacity(this.#series.size, current !== undefined);
    if (current === undefined) {
      this.#series.set(key, { labels: values, value: numeric });
      return;
    }
    current.value = numeric;
  }

  increment(labels: MetricLabels = {}, amount: number = 1): void {
    if (!Number.isFinite(amount)) {
      throw new RangeError("gauge increment must be finite");
    }
    const values = this.labelValues(labels);
    const key = this.seriesKey(values);
    const current = this.#series.get(key);
    this.assertSeriesCapacity(this.#series.size, current !== undefined);
    if (current === undefined) {
      this.#series.set(key, { labels: values, value: amount });
      return;
    }
    current.value += amount;
  }

  renderSamples(): readonly string[] {
    return [...this.#series.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(
        ([, series]) =>
          `${this.definition.name}${formatLabels(this.definition.labels, series.labels)} ${sampleValue(series.value)}`,
      );
  }
}

export class HistogramMetric extends MetricBase {
  readonly #buckets: readonly number[];
  readonly #series = new Map<string, HistogramSeries>();

  constructor(definition: MetricDefinition, buckets: readonly number[]) {
    super(definition);
    if (
      buckets.length === 0 ||
      buckets.some((bucket) => !Number.isFinite(bucket) || bucket <= 0) ||
      buckets.some((bucket, index) => index > 0 && bucket <= (buckets[index - 1] ?? 0))
    ) {
      throw new TypeError("histogram buckets must be finite, positive, and strictly increasing");
    }
    this.#buckets = [...buckets];
  }

  observe(labels: MetricLabels = {}, value: number | bigint): void {
    const numeric = finiteNumber(value, "histogram observation");
    if (numeric < 0) {
      throw new RangeError("histogram observation must be non-negative");
    }
    const values = this.labelValues(labels);
    const key = this.seriesKey(values);
    let series = this.#series.get(key);
    this.assertSeriesCapacity(this.#series.size, series !== undefined);
    if (series === undefined) {
      series = {
        bucketCounts: this.#buckets.map(() => 0),
        count: 0,
        labels: values,
        sum: 0,
      };
      this.#series.set(key, series);
    }

    series.count += 1;
    series.sum += numeric;
    this.#buckets.forEach((bucket, index) => {
      if (numeric <= bucket) {
        series.bucketCounts[index] = (series.bucketCounts[index] ?? 0) + 1;
      }
    });
  }

  renderSamples(): readonly string[] {
    const lines: string[] = [];
    for (const [, series] of [...this.#series.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      this.#buckets.forEach((bucket, index) => {
        lines.push(
          `${this.definition.name}_bucket${formatLabels(
            [...this.definition.labels, "le"],
            [...series.labels, String(bucket)],
          )} ${series.bucketCounts[index] ?? 0}`,
        );
      });
      lines.push(
        `${this.definition.name}_bucket${formatLabels(
          [...this.definition.labels, "le"],
          [...series.labels, "+Inf"],
        )} ${series.count}`,
      );
      lines.push(
        `${this.definition.name}_sum${formatLabels(this.definition.labels, series.labels)} ${sampleValue(series.sum)}`,
      );
      lines.push(
        `${this.definition.name}_count${formatLabels(this.definition.labels, series.labels)} ${series.count}`,
      );
    }
    return lines;
  }
}

export interface PrometheusRegistryOptions {
  readonly maxSeriesPerMetric?: number;
}

export class PrometheusRegistry {
  readonly #maxSeriesPerMetric: number;
  readonly #metrics = new Map<string, MetricBase>();

  constructor(options: PrometheusRegistryOptions = {}) {
    this.#maxSeriesPerMetric = options.maxSeriesPerMetric ?? 512;
    if (!Number.isSafeInteger(this.#maxSeriesPerMetric) || this.#maxSeriesPerMetric < 1) {
      throw new RangeError("maxSeriesPerMetric must be a positive safe integer");
    }
  }

  counter(name: string, help: string, labels: LabelPolicy = {}): CounterMetric {
    const definition = this.#definition(name, help, "counter", labels);
    const metric = new CounterMetric(definition);
    this.#register(metric);
    return metric;
  }

  gauge(name: string, help: string, labels: LabelPolicy = {}): GaugeMetric {
    const definition = this.#definition(name, help, "gauge", labels);
    const metric = new GaugeMetric(definition);
    this.#register(metric);
    return metric;
  }

  histogram(
    name: string,
    help: string,
    buckets: readonly number[],
    labels: LabelPolicy = {},
  ): HistogramMetric {
    const definition = this.#definition(name, help, "histogram", labels);
    const metric = new HistogramMetric(definition, buckets);
    this.#register(metric);
    return metric;
  }

  render(): string {
    const lines: string[] = [];
    for (const [, metric] of [...this.#metrics.entries()].sort(([left], [right]) =>
      left.localeCompare(right),
    )) {
      lines.push(
        `# HELP ${metric.definition.name} ${escapeHelp(metric.definition.help)}`,
      );
      lines.push(`# TYPE ${metric.definition.name} ${metric.definition.type}`);
      lines.push(...metric.renderSamples());
    }
    return `${lines.join("\n")}\n`;
  }

  #definition(
    name: string,
    help: string,
    type: MetricDefinition["type"],
    labels: LabelPolicy,
  ): MetricDefinition {
    assertMetricName(name);
    assertHelp(help);
    const policy = resolveLabelPolicy(labels);
    return {
      ...policy,
      help,
      maxSeries: this.#maxSeriesPerMetric,
      name,
      type,
    };
  }

  #register(metric: MetricBase): void {
    if (this.#metrics.has(metric.definition.name)) {
      throw new TypeError(`metric already registered: ${metric.definition.name}`);
    }
    this.#metrics.set(metric.definition.name, metric);
  }
}

export type KeeperMode = "dry-run" | "testnet" | "mainnet";
export type PhaseResult =
  | "success"
  | "transient_failure"
  | "deterministic_failure"
  | "superseded";
export type ReceiptOutcome = "success" | "reverted";
export type OrderOutcome =
  | "open"
  | "partial"
  | "filled"
  | "canceled"
  | "rejected"
  | "expired"
  | "unknown";
export type LatencyOperation =
  | "discovery"
  | "simulation"
  | "broadcast"
  | "receipt"
  | "core_verification"
  | "epoch"
  | "accounting_read";
export type GasObservation = "estimate" | "limit" | "used" | "fee_paid";
export type SafetySignal =
  | "paused"
  | "risk_tripped"
  | "accounting_healthy"
  | "has_role";

const FAILURE_REASON_LABEL_MAP: Readonly<Record<FailureReason, FailureReason>> = {
  accounting_read_failure: "accounting_read_failure",
  chain_mismatch: "chain_mismatch",
  contract_revert: "contract_revert",
  core_action_rejected: "core_action_rejected",
  core_verification_timeout: "core_verification_timeout",
  deployment_mismatch: "deployment_mismatch",
  gas_cap_exceeded: "gas_cap_exceeded",
  gas_price_exceeded: "gas_price_exceeded",
  insufficient_gas_balance: "insufficient_gas_balance",
  invalid_configuration: "invalid_configuration",
  missed_window: "missed_window",
  nonce_conflict: "nonce_conflict",
  paused: "paused",
  plan_stale: "plan_stale",
  receipt_reverted: "receipt_reverted",
  receipt_timeout: "receipt_timeout",
  repeated_failure: "repeated_failure",
  risk_tripped: "risk_tripped",
  role_lost: "role_lost",
  rpc_failure: "rpc_failure",
  shutdown: "shutdown",
  unknown_action: "unknown_action",
};

export const FAILURE_REASON_LABELS = Object.freeze(
  Object.values(FAILURE_REASON_LABEL_MAP),
);

const PHASE_LABELS = [...PHASE_NAMES, "unknown"] as const;
const ACTION_LABELS = [...ACTION_NAMES, "unknown"] as const;
const LATENCY_BUCKETS_SECONDS = [
  0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120, 300,
] as const;
const GAS_BUCKETS = [
  21_000, 50_000, 100_000, 250_000, 500_000, 1_000_000, 2_500_000,
  5_000_000,
] as const;

function boundedPhase(value: number | string): string {
  const name = typeof value === "number" ? phaseName(value) : value;
  return (PHASE_NAMES as readonly string[]).includes(name) ? name : "unknown";
}

function boundedAction(value: number | string): string {
  const name = typeof value === "number" ? actionName(value) : value;
  return (ACTION_NAMES as readonly string[]).includes(name) ? name : "unknown";
}

export interface KeeperMetricsOptions {
  readonly mode: KeeperMode;
  readonly network: NetworkName;
  readonly namespace?: string;
  readonly registry?: PrometheusRegistry;
}

/**
 * Stable, bounded-cardinality keeper metrics. Epochs, transaction hashes, order
 * IDs, and revert text intentionally never appear as metric labels.
 */
export class KeeperMetrics {
  readonly registry: PrometheusRegistry;
  readonly #accountingReadFailures: CounterMetric;
  readonly #admissionQuarantined: GaugeMetric;
  readonly #chainReadTimestamp: GaugeMetric;
  readonly #chainReads: CounterMetric;
  readonly #consecutiveFailures: GaugeMetric;
  readonly #coreVerifications: CounterMetric;
  readonly #currentAction: GaugeMetric;
  readonly #currentEpoch: GaugeMetric;
  readonly #currentPhase: GaugeMetric;
  readonly #failures: CounterMetric;
  readonly #gas: HistogramMetric;
  readonly #chainHeadAge: GaugeMetric;
  readonly #chainHeadTimestamp: GaugeMetric;
  readonly #info: GaugeMetric;
  readonly #journalBacklog: GaugeMetric;
  readonly #lastCompletedEpoch: GaugeMetric;
  readonly #latency: HistogramMetric;
  readonly #orderOutcomes: GaugeMetric;
  readonly #pendingAlertDeliveries: GaugeMetric;
  readonly #pendingTransactionAge: GaugeMetric;
  readonly #phaseAttempts: CounterMetric;
  readonly #phaseResults: CounterMetric;
  readonly #receipts: CounterMetric;
  readonly #safety: GaugeMetric;
  readonly #signerBalance: GaugeMetric;
  readonly #transactionFee: HistogramMetric;
  readonly #windowRemaining: GaugeMetric;

  constructor(options: KeeperMetricsOptions) {
    this.registry = options.registry ?? new PrometheusRegistry();
    const metric = (suffix: string): string =>
      `${options.namespace ?? "cake_keeper"}_${suffix}`;
    this.#info = this.registry.gauge(
      metric("info"),
      "Static keeper process information.",
      { mode: ["dry-run", "testnet", "mainnet"], network: ["testnet", "mainnet"] },
    );
    this.#chainReads = this.registry.counter(
      metric("chain_reads_total"),
      "Canonical chain read attempts by result.",
      { result: ["success", "failure"] },
    );
    this.#admissionQuarantined = this.registry.gauge(
      metric("admission_quarantined"),
      "Whether deterministic admission is quarantined pending state or policy change.",
    );
    this.#chainReadTimestamp = this.registry.gauge(
      metric("last_successful_chain_read_timestamp_seconds"),
      "Unix timestamp of the last successful canonical chain read.",
    );
    this.#chainHeadTimestamp = this.registry.gauge(
      metric("chain_head_timestamp_seconds"),
      "Timestamp reported by the latest validated on-chain keeper snapshot.",
    );
    this.#chainHeadAge = this.registry.gauge(
      metric("chain_head_age_seconds"),
      "Wall-clock age of the latest validated on-chain keeper snapshot.",
    );
    this.#currentEpoch = this.registry.gauge(
      metric("current_epoch"),
      "Current epoch returned by the on-chain keeper state.",
    );
    this.#currentPhase = this.registry.gauge(
      metric("current_phase_code"),
      "Current numeric on-chain rebalance phase.",
    );
    this.#currentAction = this.registry.gauge(
      metric("current_action_code"),
      "Current numeric on-chain keeper action.",
    );
    this.#consecutiveFailures = this.registry.gauge(
      metric("consecutive_failures"),
      "Consecutive keeper cycle failures since the last verified success.",
    );
    this.#pendingAlertDeliveries = this.registry.gauge(
      metric("pending_alert_sink_deliveries"),
      "Durable alert-to-sink deliveries that remain incomplete.",
    );
    this.#lastCompletedEpoch = this.registry.gauge(
      metric("last_completed_epoch"),
      "Most recent epoch verified complete by the keeper.",
    );
    this.#phaseAttempts = this.registry.counter(
      metric("phase_attempts_total"),
      "State-machine phase attempts.",
      { action: ACTION_LABELS, phase: PHASE_LABELS },
    );
    this.#phaseResults = this.registry.counter(
      metric("phase_results_total"),
      "State-machine phase outcomes.",
      {
        action: ACTION_LABELS,
        phase: PHASE_LABELS,
        result: ["success", "transient_failure", "deterministic_failure", "superseded"],
      },
    );
    this.#failures = this.registry.counter(
      metric("failures_total"),
      "Keeper failures by stable reason and retry classification.",
      { reason: FAILURE_REASON_LABELS, retryable: ["true", "false"] },
    );
    this.#receipts = this.registry.counter(
      metric("transaction_receipts_total"),
      "Transaction receipts by phase and status.",
      { phase: PHASE_LABELS, status: ["success", "reverted"] },
    );
    this.#coreVerifications = this.registry.counter(
      metric("core_verifications_total"),
      "HyperCore verification observations by phase and status.",
      { phase: PHASE_LABELS, status: ["pending", "satisfied", "rejected"] },
    );
    this.#orderOutcomes = this.registry.gauge(
      metric("order_state"),
      "Latest canonical HyperCore order counts by outcome.",
      { outcome: ["open", "partial", "filled", "canceled", "rejected", "expired", "unknown"] },
    );
    this.#latency = this.registry.histogram(
      metric("operation_latency_seconds"),
      "Keeper operation latency in seconds.",
      LATENCY_BUCKETS_SECONDS,
      {
        operation: [
          "discovery",
          "simulation",
          "broadcast",
          "receipt",
          "core_verification",
          "epoch",
          "accounting_read",
        ],
      },
    );
    this.#gas = this.registry.histogram(
      metric("gas_units"),
      "Gas units observed for keeper transactions.",
      GAS_BUCKETS,
      { kind: ["estimate", "limit", "used"] },
    );
    this.#transactionFee = this.registry.histogram(
      metric("transaction_fee_wei"),
      "Transaction fees paid in wei.",
      [
        1e12,
        1e13,
        1e14,
        1e15,
        1e16,
        1e17,
        1e18,
        1e19,
        1e20,
      ],
    );
    this.#signerBalance = this.registry.gauge(
      metric("signer_balance_wei"),
      "Keeper signer native HYPE balance in wei.",
    );
    this.#windowRemaining = this.registry.gauge(
      metric("window_remaining_seconds"),
      "Seconds remaining in the current on-chain rebalance window.",
    );
    this.#pendingTransactionAge = this.registry.gauge(
      metric("pending_transaction_age_seconds"),
      "Age of the oldest unresolved keeper transaction in seconds, or zero.",
    );
    this.#journalBacklog = this.registry.gauge(
      metric("journal_backlog"),
      "Unresolved durable journal intents.",
    );
    this.#safety = this.registry.gauge(
      metric("safety_state"),
      "Boolean safety and authorization state (one means true).",
      {
        signal: ["paused", "risk_tripped", "accounting_healthy", "has_role"],
      },
    );
    this.#accountingReadFailures = this.registry.counter(
      metric("accounting_read_failures_total"),
      "Canonical accounting read failures.",
    );

    this.#info.set({ mode: options.mode, network: options.network }, 1);
    this.#consecutiveFailures.set({}, 0);
  }

  incrementPhaseAttempt(phase: number | string, action: number | string): void {
    this.#phaseAttempts.increment({
      action: boundedAction(action),
      phase: boundedPhase(phase),
    });
  }

  incrementPhaseResult(
    phase: number | string,
    action: number | string,
    result: PhaseResult,
  ): void {
    this.#phaseResults.increment({
      action: boundedAction(action),
      phase: boundedPhase(phase),
      result,
    });
  }

  incrementFailure(reason: FailureReason, retryable: boolean): void {
    this.#failures.increment({ reason, retryable: String(retryable) });
  }

  incrementReceipt(phase: number | string, outcome: ReceiptOutcome): void {
    this.#receipts.increment({ phase: boundedPhase(phase), status: outcome });
  }

  incrementCoreVerification(
    phase: number | string,
    status: "pending" | "satisfied" | "rejected",
  ): void {
    this.#coreVerifications.increment({ phase: boundedPhase(phase), status });
  }

  setOrderOutcome(outcome: OrderOutcome, amount: number = 0): void {
    if (!Number.isSafeInteger(amount) || amount < 0) {
      throw new RangeError("order outcome count must be a non-negative safe integer");
    }
    this.#orderOutcomes.set({ outcome }, amount);
  }

  observeLatency(operation: LatencyOperation, milliseconds: number): void {
    if (!Number.isFinite(milliseconds) || milliseconds < 0) {
      throw new RangeError("latency must be a finite non-negative number of milliseconds");
    }
    this.#latency.observe({ operation }, milliseconds / 1_000);
  }

  observeGas(kind: GasObservation, amount: number | bigint): void {
    if (kind === "fee_paid") {
      this.#transactionFee.observe({}, amount);
      return;
    }
    this.#gas.observe({ kind }, amount);
  }

  observeTransactionFeeWei(amount: number | bigint): void {
    this.#transactionFee.observe({}, amount);
  }

  markChainRead(success: boolean, observedAtMs: number = Date.now()): void {
    this.#chainReads.increment({ result: success ? "success" : "failure" });
    if (success) {
      if (!Number.isFinite(observedAtMs) || observedAtMs < 0) {
        throw new RangeError("observedAtMs must be finite and non-negative");
      }
      this.#chainReadTimestamp.set({}, observedAtMs / 1_000);
    }
  }

  setChainHead(blockTimestamp: bigint, ageMs: number): void {
    if (!Number.isFinite(ageMs) || ageMs < 0) {
      throw new RangeError("chain head age must be finite and non-negative");
    }
    this.#chainHeadTimestamp.set({}, blockTimestamp);
    this.#chainHeadAge.set({}, ageMs / 1_000);
  }

  setPendingAlertDeliveries(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new RangeError(
        "pending alert deliveries must be a non-negative safe integer",
      );
    }
    this.#pendingAlertDeliveries.set({}, count);
  }

  setAdmissionQuarantined(quarantined: boolean): void {
    this.#admissionQuarantined.set({}, quarantined ? 1 : 0);
  }

  incrementAccountingReadFailure(): void {
    this.#accountingReadFailures.increment();
  }

  setLastCompletedEpoch(epoch: number | bigint): void {
    this.#lastCompletedEpoch.set({}, epoch);
  }

  setCurrentState(epoch: number | bigint, phase: number, action: number): void {
    this.#currentEpoch.set({}, epoch);
    this.#currentPhase.set({}, phase);
    this.#currentAction.set({}, action);
  }

  setConsecutiveFailures(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new RangeError("consecutive failures must be a non-negative safe integer");
    }
    this.#consecutiveFailures.set({}, count);
  }

  setSignerBalanceWei(balance: number | bigint): void {
    this.#signerBalance.set({}, balance);
  }

  setWindowRemainingSeconds(seconds: number): void {
    this.#windowRemaining.set({}, seconds);
  }

  setPendingTransactionAgeSeconds(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new RangeError("pending transaction age must be finite and non-negative");
    }
    this.#pendingTransactionAge.set({}, seconds);
  }

  setJournalBacklog(count: number): void {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new RangeError("journal backlog must be a non-negative safe integer");
    }
    this.#journalBacklog.set({}, count);
  }

  setSafetySignal(signal: SafetySignal, value: boolean): void {
    this.#safety.set({ signal }, value ? 1 : 0);
  }
}

export interface HealthSnapshot {
  readonly checked_at: string;
  readonly reason?: string;
  readonly status: "ok" | "unhealthy" | "not_ready";
}

export interface HealthStateOptions {
  readonly now?: () => Date;
}

function sanitizedHealthReason(reason: string | Error): string {
  return sanitizedErrorMessage(reason).replace(
    /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+/giu,
    "[redacted-url]",
  );
}

export class HealthState {
  readonly #now: () => Date;
  #healthy = true;
  #healthReason: string | undefined;
  #ready = false;
  #readinessReason: string | undefined = "startup_checks_pending";

  constructor(options: HealthStateOptions = {}) {
    this.#now = options.now ?? (() => new Date());
  }

  setHealthy(): void {
    this.#healthy = true;
    this.#healthReason = undefined;
  }

  setUnhealthy(reason: string | Error): void {
    this.#healthy = false;
    this.#healthReason = sanitizedHealthReason(reason);
  }

  setReady(): void {
    this.#ready = true;
    this.#readinessReason = undefined;
  }

  setNotReady(reason: string | Error): void {
    this.#ready = false;
    this.#readinessReason = sanitizedHealthReason(reason);
  }

  health(): HealthSnapshot {
    return this.#snapshot(this.#healthy ? "ok" : "unhealthy", this.#healthReason);
  }

  readiness(): HealthSnapshot {
    if (!this.#healthy) {
      return this.#snapshot("unhealthy", this.#healthReason);
    }
    return this.#snapshot(this.#ready ? "ok" : "not_ready", this.#readinessReason);
  }

  #snapshot(status: HealthSnapshot["status"], reason?: string): HealthSnapshot {
    return reason === undefined
      ? { checked_at: this.#now().toISOString(), status }
      : { checked_at: this.#now().toISOString(), reason, status };
  }
}

export interface MetricsHandlerOptions {
  readonly health: HealthState;
  readonly metricsPath?: string;
  readonly registry: PrometheusRegistry;
}

const PROMETHEUS_CONTENT_TYPE =
  "text/plain; version=0.0.4; charset=utf-8";

function responseBody(request: Request, body: string): string | null {
  return request.method === "HEAD" ? null : body;
}

export function createMetricsHandler(
  options: MetricsHandlerOptions,
): (request: Request) => Response {
  const metricsPath = options.metricsPath ?? "/metrics";
  if (!/^\/[a-zA-Z0-9/_-]*$/u.test(metricsPath)) {
    throw new TypeError("metricsPath must be an absolute URL path");
  }
  return (request) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response(null, {
        headers: { Allow: "GET, HEAD", "Cache-Control": "no-store" },
        status: 405,
      });
    }

    const path = new URL(request.url).pathname;
    if (path === metricsPath) {
      const body = options.registry.render();
      return new Response(responseBody(request, body), {
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": PROMETHEUS_CONTENT_TYPE,
          "X-Content-Type-Options": "nosniff",
        },
        status: 200,
      });
    }

    if (path === "/healthz" || path === "/readyz") {
      const snapshot =
        path === "/healthz" ? options.health.health() : options.health.readiness();
      const body = `${JSON.stringify(snapshot)}\n`;
      return new Response(responseBody(request, body), {
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "application/json; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        },
        status: snapshot.status === "ok" ? 200 : 503,
      });
    }

    return new Response(null, {
      headers: { "Cache-Control": "no-store" },
      status: 404,
    });
  };
}

export interface MetricsServerOptions extends MetricsHandlerOptions {
  readonly hostname?: string;
  readonly port?: number;
}

export function startMetricsServer(
  options: MetricsServerOptions,
): Bun.Server<undefined> {
  const port = options.port ?? 9_464;
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new RangeError("metrics server port must be an integer from 0 through 65535");
  }

  return Bun.serve({
    development: false,
    fetch: createMetricsHandler(options),
    hostname: options.hostname ?? "127.0.0.1",
    port,
  });
}
