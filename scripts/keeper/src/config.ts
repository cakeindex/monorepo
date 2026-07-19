import {
  closeSync,
  constants as fsConstants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs";
import { resolve } from "node:path";

import { getAddress, zeroAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import {
  ACTION_NAMES,
  CORE_WRITER_ADDRESS,
  HYPEREVM_FAST_BLOCK_GAS_LIMIT,
  NETWORKS,
  type ChainCheckpoint,
  type NetworkName,
} from "./domain.ts";
import { KeeperError } from "./errors.ts";

export const MAINNET_LIVE_ACKNOWLEDGEMENT =
  "I_ACKNOWLEDGE_MAINNET_KEEPER_TRANSACTIONS";

const PRIVATE_KEY_PATTERN = /^0x[a-fA-F0-9]{64}$/u;
const BYTES32_PATTERN = /^0x[a-fA-F0-9]{64}$/u;
const ZERO_BYTES32 = `0x${"00".repeat(32)}`;
const SECRET_REDACTION = "[redacted]";
const inspectSymbol = Symbol.for("nodejs.util.inspect.custom");

const EXECUTABLE_ACTION_NAMES = [
  "start",
  "submit_orders",
  "sync_fills",
  "cancel_stale",
  "finalize",
  "expire",
] as const satisfies readonly Exclude<(typeof ACTION_NAMES)[number], "none">[];

export type ExecutableActionName = (typeof EXECUTABLE_ACTION_NAMES)[number];
export type LogLevel = "debug" | "info" | "warn" | "error";
export type KeeperEnvironment = Readonly<Record<string, string | undefined>>;

/**
 * Keeps credentials out of JSON, string interpolation, and standard Node/Bun
 * object inspection. Calling reveal is an explicit trust boundary for the
 * signer or alert transport.
 */
export class SecretValue<T extends string> {
  readonly #value: T;

  constructor(value: T) {
    this.#value = value;
    Object.freeze(this);
  }

  reveal(): T {
    return this.#value;
  }

  toJSON(): string {
    return SECRET_REDACTION;
  }

  toString(): string {
    return SECRET_REDACTION;
  }

  [Symbol.toPrimitive](): string {
    return SECRET_REDACTION;
  }

  [inspectSymbol](): string {
    return SECRET_REDACTION;
  }
}

export interface ContractConfig {
  readonly controller: Address;
  readonly vault: Address;
  readonly keeper: Address;
  readonly coreWriter: typeof CORE_WRITER_ADDRESS;
  readonly expectedControllerCodeHash?: Hex;
  readonly expectedVaultCodeHash?: Hex;
  readonly expectedInterfaceVersion: 1n;
}

export interface GasConfig {
  readonly capsByAction: Readonly<Record<ExecutableActionName, bigint>>;
  readonly limitBufferBps: number;
  readonly maxFeePerGasWei: bigint;
  readonly minimumHypeBalanceWei: bigint;
  readonly maxOperationsPerTransaction: number;
}

export interface RetryConfig {
  readonly maxAttempts: number;
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly multiplierBps: number;
  readonly jitterBps: number;
}

export interface TimingConfig {
  readonly maxChainFutureSkewMs: number;
  readonly maxChainHeadAgeMs: number;
  readonly maxChainHeadStallMs: number;
  readonly loopIntervalMs: number;
  readonly rpcTimeoutMs: number;
  readonly receiptPollIntervalMs: number;
  readonly receiptTimeoutMs: number;
  readonly receiptConfirmations: number;
  readonly corePollIntervalMs: number;
  readonly coreActionTimeoutMs: number;
  readonly shutdownGraceMs: number;
}

export interface MetricsConfig {
  readonly enabled: boolean;
  readonly host: string;
  readonly port: number;
  readonly path: string;
  readonly namespace: string;
}

export interface AlertConfig {
  readonly enabled: boolean;
  readonly webhookUrl?: SecretValue<string>;
  readonly repeatedFailureThreshold: number;
  readonly accountingFailureThreshold: number;
  readonly missedWindowGraceMs: number;
  readonly cooldownMs: number;
  readonly lowGasBalanceWei: bigint;
  readonly drawdownBps: number;
}

export type SigningConfig =
  | { readonly mode: "disabled" }
  | {
      readonly mode: "private-key";
      readonly privateKey: SecretValue<Hex>;
      readonly source: "environment" | "file";
    };

interface BaseKeeperConfig {
  readonly network: NetworkName;
  readonly chainId: 998 | 999;
  readonly checkpoint?: ChainCheckpoint;
  readonly networkName: string;
  readonly deploymentNamespace: string;
  readonly hostIdentity: string;
  readonly journalPath: string;
  readonly rpcUrl: string;
  readonly infoUrl: string;
  readonly contracts: ContractConfig;
  readonly gas: GasConfig;
  readonly retry: RetryConfig;
  readonly timing: TimingConfig;
  readonly metrics: MetricsConfig;
  readonly alerts: AlertConfig;
  readonly logLevel: LogLevel;
}

export type KeeperConfig = BaseKeeperConfig &
  (
    | { readonly dryRun: true; readonly signing: { readonly mode: "disabled" } }
    | {
        readonly dryRun: false;
        readonly signing: Extract<SigningConfig, { readonly mode: "private-key" }>;
      }
  );

export class ConfigurationError extends KeeperError {
  constructor(message: string) {
    super(message, "invalid_configuration", false);
    this.name = "ConfigurationError";
  }
}

export function loadConfig(
  environment: KeeperEnvironment = process.env,
): KeeperConfig {
  const network = parseNetwork(environment);
  const dryRun = parseRequiredBoolean(environment, "DRY_RUN");
  const rpcUrl = parseRpcUrl(required(environment, "RPC_URL"), network);
  const controller = parseAddress(environment, "CONTROLLER_ADDRESS");
  const vault = parseAddress(environment, "VAULT_ADDRESS");
  const keeper = parseAddress(environment, "KEEPER_ADDRESS");
  const deploymentNamespace = parseDeploymentNamespace(environment, network);
  const hostIdentity = parseHostIdentity(environment);
  const journalPath = parseJournalPath(environment, deploymentNamespace);
  const expectedControllerCodeHash = parseOptionalBytes32(
    environment,
    "EXPECTED_CONTROLLER_CODE_HASH",
  );
  const expectedVaultCodeHash = parseOptionalBytes32(
    environment,
    "EXPECTED_VAULT_CODE_HASH",
  );
  const checkpointBlockValue = optional(
    environment,
    "EXPECTED_CHECKPOINT_BLOCK",
  );
  const checkpointBlockHash = parseOptionalBytes32(
    environment,
    "EXPECTED_CHECKPOINT_HASH",
  );
  if ((checkpointBlockValue === undefined) !== (checkpointBlockHash === undefined)) {
    throw configurationError(
      "EXPECTED_CHECKPOINT_BLOCK and EXPECTED_CHECKPOINT_HASH must be set together",
    );
  }
  const checkpoint: ChainCheckpoint | undefined =
    checkpointBlockValue === undefined || checkpointBlockHash === undefined
      ? undefined
      : Object.freeze({
          blockHash: checkpointBlockHash,
          blockNumber: parseBigInt(
            environment,
            "EXPECTED_CHECKPOINT_BLOCK",
            0n,
            1n,
            18_446_744_073_709_551_615n,
          ),
        });
  const expectedInterfaceVersion = parseBigInt(
    environment,
    "EXPECTED_INTERFACE_VERSION",
    1n,
    1n,
    1n,
  );

  if (expectedInterfaceVersion !== 1n) {
    // The bounds above make this unreachable, but keep the invariant local if
    // supported versions become a set in a future interface revision.
    throw configurationError(
      "EXPECTED_INTERFACE_VERSION must match supported interface version 1",
    );
  }

  if (
    network === "mainnet" &&
    !dryRun &&
    optional(environment, "MAINNET_LIVE_ACK") !==
      MAINNET_LIVE_ACKNOWLEDGEMENT
  ) {
    throw configurationError(
      `MAINNET_LIVE_ACK must equal ${MAINNET_LIVE_ACKNOWLEDGEMENT} for live mainnet`,
    );
  }

  const minimumHypeBalanceWei = parseBigInt(
    environment,
    "MINIMUM_HYPE_BALANCE_WEI",
    50_000_000_000_000_000n,
    1n,
    1_000_000_000_000_000_000_000n,
  );

  const capsByAction = Object.freeze({
    start: parseGasCap(environment, "GAS_CAP_START", 1_000_000n),
    submit_orders: parseGasCap(
      environment,
      "GAS_CAP_SUBMIT_ORDERS",
      2_000_000n,
    ),
    sync_fills: parseGasCap(environment, "GAS_CAP_SYNC_FILLS", 2_000_000n),
    cancel_stale: parseGasCap(
      environment,
      "GAS_CAP_CANCEL_STALE",
      2_000_000n,
    ),
    finalize: parseGasCap(environment, "GAS_CAP_FINALIZE", 2_000_000n),
    expire: parseGasCap(environment, "GAS_CAP_EXPIRE", 1_000_000n),
  });
  const maxFeePerGasWei = parseBigInt(
    environment,
    "MAX_FEE_PER_GAS_WEI",
    1_000_000_000_000n,
    1n,
    100_000_000_000_000n,
  );

  const gas = Object.freeze({
    capsByAction,
    limitBufferBps: parseInteger(
      environment,
      "GAS_LIMIT_BUFFER_BPS",
      12_000,
      10_000,
      20_000,
    ),
    maxFeePerGasWei,
    minimumHypeBalanceWei,
    maxOperationsPerTransaction: parseInteger(
      environment,
      "MAX_OPERATIONS_PER_TRANSACTION",
      32,
      1,
      1_000,
    ),
  } satisfies GasConfig);

  const retryInitialDelayMs = parseInteger(
    environment,
    "RETRY_INITIAL_DELAY_MS",
    1_000,
    50,
    60_000,
  );
  const retryMaxDelayMs = parseInteger(
    environment,
    "RETRY_MAX_DELAY_MS",
    30_000,
    50,
    600_000,
  );
  if (retryMaxDelayMs < retryInitialDelayMs) {
    throw configurationError(
      "RETRY_MAX_DELAY_MS must be greater than or equal to RETRY_INITIAL_DELAY_MS",
    );
  }

  const retry = Object.freeze({
    maxAttempts: parseInteger(
      environment,
      "RETRY_MAX_ATTEMPTS",
      6,
      1,
      20,
    ),
    initialDelayMs: retryInitialDelayMs,
    maxDelayMs: retryMaxDelayMs,
    multiplierBps: parseInteger(
      environment,
      "RETRY_MULTIPLIER_BPS",
      20_000,
      10_001,
      100_000,
    ),
    jitterBps: parseInteger(
      environment,
      "RETRY_JITTER_BPS",
      2_000,
      0,
      5_000,
    ),
  } satisfies RetryConfig);

  const receiptPollIntervalMs = parseInteger(
    environment,
    "RECEIPT_POLL_INTERVAL_MS",
    1_000,
    100,
    60_000,
  );
  const receiptTimeoutMs = parseInteger(
    environment,
    "RECEIPT_TIMEOUT_MS",
    120_000,
    1_000,
    1_800_000,
  );
  ensurePollingWindow(
    "RECEIPT_TIMEOUT_MS",
    receiptTimeoutMs,
    "RECEIPT_POLL_INTERVAL_MS",
    receiptPollIntervalMs,
  );

  const corePollIntervalMs = parseInteger(
    environment,
    "CORE_POLL_INTERVAL_MS",
    2_000,
    250,
    60_000,
  );
  const coreActionTimeoutMs = parseInteger(
    environment,
    "CORE_ACTION_TIMEOUT_MS",
    180_000,
    1_000,
    3_600_000,
  );
  ensurePollingWindow(
    "CORE_ACTION_TIMEOUT_MS",
    coreActionTimeoutMs,
    "CORE_POLL_INTERVAL_MS",
    corePollIntervalMs,
  );

  const timing = Object.freeze({
    maxChainFutureSkewMs: parseInteger(
      environment,
      "MAX_CHAIN_FUTURE_SKEW_MS",
      15_000,
      0,
      120_000,
    ),
    maxChainHeadAgeMs: parseInteger(
      environment,
      "MAX_CHAIN_HEAD_AGE_MS",
      30_000,
      1_000,
      600_000,
    ),
    maxChainHeadStallMs: parseInteger(
      environment,
      "MAX_CHAIN_HEAD_STALL_MS",
      60_000,
      1_000,
      900_000,
    ),
    loopIntervalMs: parseInteger(
      environment,
      "LOOP_INTERVAL_MS",
      5_000,
      100,
      300_000,
    ),
    rpcTimeoutMs: parseInteger(
      environment,
      "RPC_TIMEOUT_MS",
      15_000,
      500,
      120_000,
    ),
    receiptPollIntervalMs,
    receiptTimeoutMs,
    receiptConfirmations: parseInteger(
      environment,
      "RECEIPT_CONFIRMATIONS",
      1,
      1,
      64,
    ),
    corePollIntervalMs,
    coreActionTimeoutMs,
    shutdownGraceMs: parseInteger(
      environment,
      "SHUTDOWN_GRACE_MS",
      30_000,
      1_000,
      300_000,
    ),
  } satisfies TimingConfig);

  const metrics = Object.freeze({
    enabled: parseBoolean(environment, "METRICS_ENABLED", true),
    host: parseMetricsHost(environment),
    port: parseInteger(environment, "METRICS_PORT", 9_464, 1, 65_535),
    path: parseMetricsPath(environment),
    namespace: parseMetricsNamespace(environment),
  } satisfies MetricsConfig);

  const maximumGasCap = Object.values(capsByAction).reduce(
    (maximum, cap) => (cap > maximum ? cap : maximum),
    0n,
  );
  const minimumWarningBalanceWei =
    minimumHypeBalanceWei + maximumGasCap * maxFeePerGasWei;
  const lowGasBalanceWei = parseBigInt(
    environment,
    "ALERT_LOW_GAS_BALANCE_WEI",
    minimumWarningBalanceWei,
    1n,
    1_000_000_000_000_000_000_000n,
  );
  if (lowGasBalanceWei < minimumWarningBalanceWei) {
    throw configurationError(
      "ALERT_LOW_GAS_BALANCE_WEI must cover MINIMUM_HYPE_BALANCE_WEI plus the largest gas cap at MAX_FEE_PER_GAS_WEI",
    );
  }

  const alertsEnabled = parseBoolean(environment, "ALERTS_ENABLED", false);
  const webhookUrl = parseAlertWebhook(environment);
  if (alertsEnabled && webhookUrl === undefined) {
    throw configurationError(
      "ALERT_WEBHOOK_URL is required when ALERTS_ENABLED is true",
    );
  }

  const alertValues = {
    enabled: alertsEnabled,
    repeatedFailureThreshold: parseInteger(
      environment,
      "ALERT_REPEATED_FAILURE_THRESHOLD",
      3,
      1,
      100,
    ),
    accountingFailureThreshold: parseInteger(
      environment,
      "ALERT_ACCOUNTING_FAILURE_THRESHOLD",
      2,
      1,
      100,
    ),
    missedWindowGraceMs: parseInteger(
      environment,
      "ALERT_MISSED_WINDOW_GRACE_MS",
      60_000,
      0,
      3_600_000,
    ),
    cooldownMs: parseInteger(
      environment,
      "ALERT_COOLDOWN_MS",
      300_000,
      0,
      86_400_000,
    ),
    lowGasBalanceWei,
    drawdownBps: parseInteger(
      environment,
      "ALERT_DRAWDOWN_BPS",
      1_000,
      1,
      10_000,
    ),
  };
  const alerts: AlertConfig = Object.freeze(
    webhookUrl === undefined
      ? alertValues
      : { ...alertValues, webhookUrl: new SecretValue(webhookUrl) },
  );

  const contractsBase = {
    controller,
    vault,
    keeper,
    coreWriter: CORE_WRITER_ADDRESS,
    expectedInterfaceVersion: 1n,
  } as const;
  const contracts: ContractConfig = Object.freeze({
    ...contractsBase,
    ...(expectedControllerCodeHash === undefined
      ? {}
      : { expectedControllerCodeHash }),
    ...(expectedVaultCodeHash === undefined ? {} : { expectedVaultCodeHash }),
  });

  const base = {
    network,
    chainId: NETWORKS[network].chainId,
    ...(checkpoint === undefined ? {} : { checkpoint }),
    networkName: NETWORKS[network].name,
    deploymentNamespace,
    hostIdentity,
    journalPath,
    rpcUrl,
    infoUrl: NETWORKS[network].infoUrl,
    contracts,
    gas,
    retry,
    timing,
    metrics,
    alerts,
    logLevel: parseLogLevel(environment),
  } satisfies BaseKeeperConfig;

  if (dryRun) {
    assertNoDryRunKey(environment);
    return Object.freeze({
      ...base,
      dryRun: true,
      signing: Object.freeze({ mode: "disabled" as const }),
    });
  }

  const signing = loadLiveSigningConfig(environment, keeper);
  if (network === "mainnet") {
    if (expectedControllerCodeHash === undefined) {
      throw configurationError(
        "EXPECTED_CONTROLLER_CODE_HASH is required for live mainnet",
      );
    }
    if (expectedVaultCodeHash === undefined) {
      throw configurationError(
        "EXPECTED_VAULT_CODE_HASH is required for live mainnet",
      );
    }
    if (checkpoint === undefined) {
      throw configurationError(
        "EXPECTED_CHECKPOINT_BLOCK and EXPECTED_CHECKPOINT_HASH are required for live mainnet",
      );
    }
    if (signing.source !== "file") {
      throw configurationError(
        "live mainnet requires KEEPER_PRIVATE_KEY_FILE on a protected secret mount",
      );
    }
  }
  return Object.freeze({ ...base, dryRun: false, signing });
}

export function gasCapForAction(
  config: KeeperConfig,
  action: number,
): bigint {
  const name = ACTION_NAMES[action];
  if (name === undefined || name === "none") {
    throw configurationError(`action ${action} does not have a transaction gas cap`);
  }
  return config.gas.capsByAction[name];
}

function parseNetwork(environment: KeeperEnvironment): NetworkName {
  const value = required(environment, "NETWORK");
  if (value !== "testnet" && value !== "mainnet") {
    throw configurationError("NETWORK must be either testnet or mainnet");
  }
  return value;
}

function parseAddress(
  environment: KeeperEnvironment,
  name: string,
): Address {
  const value = required(environment, name);
  let address: Address;
  try {
    address = getAddress(value);
  } catch {
    throw configurationError(`${name} must be a valid EVM address`);
  }
  if (address === zeroAddress) {
    throw configurationError(`${name} must not be the zero address`);
  }
  return address;
}

function parseRpcUrl(value: string, network: NetworkName): string {
  const url = parseUrl("RPC_URL", value);
  if (url.protocol !== "https:" && !isLoopback(url)) {
    throw configurationError(
      "RPC_URL must use HTTPS unless it targets a loopback host",
    );
  }
  if (network === "mainnet" && url.protocol !== "https:") {
    throw configurationError("mainnet RPC_URL must use HTTPS");
  }
  return url.toString();
}

function parseAlertWebhook(
  environment: KeeperEnvironment,
): string | undefined {
  const value = optional(environment, "ALERT_WEBHOOK_URL");
  if (value === undefined) return undefined;
  const url = parseUrl("ALERT_WEBHOOK_URL", value);
  if (url.protocol !== "https:") {
    throw configurationError("ALERT_WEBHOOK_URL must use HTTPS");
  }
  return url.toString();
}

function parseUrl(name: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw configurationError(`${name} must be a valid absolute HTTP(S) URL`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw configurationError(`${name} must use HTTP or HTTPS`);
  }
  if (url.username !== "" || url.password !== "") {
    throw configurationError(`${name} must not contain URL credentials`);
  }
  if (url.hash !== "") {
    throw configurationError(`${name} must not contain a URL fragment`);
  }
  return url;
}

function isLoopback(url: URL): boolean {
  return (
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]" ||
    url.hostname === "::1"
  );
}

function parseOptionalBytes32(
  environment: KeeperEnvironment,
  name: string,
): Hex | undefined {
  const value = optional(environment, name);
  if (value === undefined) return undefined;
  if (!BYTES32_PATTERN.test(value) || value.toLowerCase() === ZERO_BYTES32) {
    throw configurationError(`${name} must be a nonzero 32-byte hex value`);
  }
  return value.toLowerCase() as Hex;
}

function parseGasCap(
  environment: KeeperEnvironment,
  name: string,
  fallback: bigint,
): bigint {
  return parseBigInt(
    environment,
    name,
    fallback,
    21_000n,
    HYPEREVM_FAST_BLOCK_GAS_LIMIT,
  );
}

function parseInteger(
  environment: KeeperEnvironment,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  const value = optional(environment, name);
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value)) {
    throw configurationError(`${name} must be an integer`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw configurationError(
      `${name} must be between ${minimum} and ${maximum}`,
    );
  }
  return parsed;
}

function parseBigInt(
  environment: KeeperEnvironment,
  name: string,
  fallback: bigint,
  minimum: bigint,
  maximum: bigint,
): bigint {
  const value = optional(environment, name);
  if (value === undefined) return fallback;
  if (!/^\d+$/u.test(value)) {
    throw configurationError(`${name} must be an unsigned base-10 integer`);
  }
  const parsed = BigInt(value);
  if (parsed < minimum || parsed > maximum) {
    throw configurationError(
      `${name} must be between ${minimum.toString()} and ${maximum.toString()}`,
    );
  }
  return parsed;
}

function parseRequiredBoolean(
  environment: KeeperEnvironment,
  name: string,
): boolean {
  const value = required(environment, name);
  if (value === "true") return true;
  if (value === "false") return false;
  throw configurationError(`${name} must be exactly true or false`);
}

function parseBoolean(
  environment: KeeperEnvironment,
  name: string,
  fallback: boolean,
): boolean {
  const value = optional(environment, name);
  if (value === undefined) return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw configurationError(`${name} must be exactly true or false`);
}

function ensurePollingWindow(
  timeoutName: string,
  timeoutMs: number,
  intervalName: string,
  intervalMs: number,
): void {
  if (timeoutMs < intervalMs * 2) {
    throw configurationError(
      `${timeoutName} must allow at least two ${intervalName} intervals`,
    );
  }
}

function parseMetricsHost(environment: KeeperEnvironment): string {
  const host = optional(environment, "METRICS_HOST") ?? "127.0.0.1";
  if (!/^[a-zA-Z\d.:[\]_-]{1,253}$/u.test(host)) {
    throw configurationError("METRICS_HOST is invalid");
  }
  return host;
}

function parseDeploymentNamespace(
  environment: KeeperEnvironment,
  network: NetworkName,
): string {
  const namespace =
    optional(environment, "DEPLOYMENT_NAMESPACE") ?? `cake-${network}`;
  if (!/^[a-zA-Z\d][a-zA-Z\d_-]{0,63}$/u.test(namespace)) {
    throw configurationError(
      "DEPLOYMENT_NAMESPACE must contain 1-64 alphanumeric, underscore, or hyphen characters",
    );
  }
  return namespace;
}

function parseHostIdentity(environment: KeeperEnvironment): string {
  const identity = required(environment, "HOST_INSTANCE_ID");
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{15,127}$/u.test(identity)) {
    throw configurationError(
      "HOST_INSTANCE_ID must be a 16-128 character host-local identifier",
    );
  }
  return identity;
}

function parseJournalPath(
  environment: KeeperEnvironment,
  deploymentNamespace: string,
): string {
  const path =
    optional(environment, "JOURNAL_PATH") ??
    `./keeper-state/${deploymentNamespace}.sqlite`;
  if (
    path === ":memory:" ||
    path.startsWith("file:") ||
    path.includes("\0") ||
    /[\r\n]/u.test(path)
  ) {
    throw configurationError(
      "JOURNAL_PATH must identify a persistent filesystem path",
    );
  }
  return resolve(path);
}

function parseMetricsPath(environment: KeeperEnvironment): string {
  const path = optional(environment, "METRICS_PATH") ?? "/metrics";
  if (!/^\/[a-zA-Z\d/_-]*$/u.test(path)) {
    throw configurationError(
      "METRICS_PATH must be an absolute path without query or fragment",
    );
  }
  return path;
}

function parseMetricsNamespace(environment: KeeperEnvironment): string {
  const namespace = optional(environment, "METRICS_NAMESPACE") ?? "cake_keeper";
  if (!/^[a-zA-Z_:][a-zA-Z\d_:]*$/u.test(namespace)) {
    throw configurationError("METRICS_NAMESPACE is not a valid metric prefix");
  }
  return namespace;
}

function parseLogLevel(environment: KeeperEnvironment): LogLevel {
  const value = optional(environment, "LOG_LEVEL") ?? "info";
  if (
    value !== "debug" &&
    value !== "info" &&
    value !== "warn" &&
    value !== "error"
  ) {
    throw configurationError("LOG_LEVEL must be debug, info, warn, or error");
  }
  return value;
}

function assertNoDryRunKey(environment: KeeperEnvironment): void {
  if (
    optional(environment, "KEEPER_PRIVATE_KEY") !== undefined ||
    optional(environment, "KEEPER_PRIVATE_KEY_FILE") !== undefined
  ) {
    throw configurationError(
      "dry-run configuration must not include KEEPER_PRIVATE_KEY or KEEPER_PRIVATE_KEY_FILE",
    );
  }
}

function loadLiveSigningConfig(
  environment: KeeperEnvironment,
  expectedKeeper: Address,
): Extract<SigningConfig, { readonly mode: "private-key" }> {
  const inlineKey = optional(environment, "KEEPER_PRIVATE_KEY");
  const keyFile = optional(environment, "KEEPER_PRIVATE_KEY_FILE");
  if (inlineKey !== undefined && keyFile !== undefined) {
    throw configurationError(
      "set exactly one of KEEPER_PRIVATE_KEY or KEEPER_PRIVATE_KEY_FILE",
    );
  }
  if (inlineKey === undefined && keyFile === undefined) {
    throw configurationError(
      "live mode requires KEEPER_PRIVATE_KEY or KEEPER_PRIVATE_KEY_FILE",
    );
  }

  const source = inlineKey === undefined ? "file" : "environment";
  const candidate = inlineKey ?? readMode0600KeyFile(keyFile as string);
  const privateKey = parsePrivateKey(candidate);
  let signerAddress: Address;
  try {
    signerAddress = privateKeyToAccount(privateKey).address;
  } catch {
    throw configurationError("configured keeper private key is invalid");
  }
  if (signerAddress !== expectedKeeper) {
    throw configurationError(
      "configured keeper private key does not match KEEPER_ADDRESS",
    );
  }

  return Object.freeze({
    mode: "private-key" as const,
    privateKey: new SecretValue(privateKey),
    source,
  });
}

function readMode0600KeyFile(path: string): string {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(
      path,
      fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0),
    );
    const metadata = fstatSync(descriptor);
    if (!metadata.isFile()) {
      throw configurationError("KEEPER_PRIVATE_KEY_FILE must be a regular file");
    }
    if ((metadata.mode & 0o7777) !== 0o600) {
      throw configurationError(
        "KEEPER_PRIVATE_KEY_FILE permissions must be exactly 0600",
      );
    }
    if (metadata.nlink !== 1) {
      throw configurationError(
        "KEEPER_PRIVATE_KEY_FILE must have exactly one filesystem link",
      );
    }
    const processUserId = process.getuid?.();
    if (processUserId !== undefined && metadata.uid !== processUserId) {
      throw configurationError(
        "KEEPER_PRIVATE_KEY_FILE must be owned by the keeper process user",
      );
    }
    if (metadata.size < 64 || metadata.size > 256) {
      throw configurationError("KEEPER_PRIVATE_KEY_FILE has an invalid size");
    }
    return readFileSync(descriptor, "utf8").trim();
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    throw configurationError("unable to securely read KEEPER_PRIVATE_KEY_FILE");
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function parsePrivateKey(value: string): Hex {
  if (!PRIVATE_KEY_PATTERN.test(value) || value.toLowerCase() === ZERO_BYTES32) {
    throw configurationError(
      "keeper private key must be a nonzero 32-byte 0x-prefixed hex value",
    );
  }
  return value.toLowerCase() as Hex;
}

function required(environment: KeeperEnvironment, name: string): string {
  const value = optional(environment, name);
  if (value === undefined) {
    throw configurationError(`${name} is required`);
  }
  return value;
}

function optional(
  environment: KeeperEnvironment,
  name: string,
): string | undefined {
  const value = environment[name]?.trim();
  return value === "" ? undefined : value;
}

function configurationError(message: string): ConfigurationError {
  return new ConfigurationError(message);
}
