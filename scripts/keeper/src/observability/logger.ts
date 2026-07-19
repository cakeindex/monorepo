import {
  actionName,
  phaseName,
  type ActionIdentity,
  type EpochSnapshot,
} from "../domain.ts";
import {
  KeeperError,
  errorClass,
  redactInlineSecrets,
  sanitizedErrorMessage,
} from "../errors.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, unknown>>;

export interface StructuredLogger {
  debug(event: string, fields?: LogFields): void;
  info(event: string, fields?: LogFields): void;
  warn(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
  log(level: LogLevel, event: string, fields?: LogFields): void;
  child(fields: LogFields): StructuredLogger;
}

export interface JsonLoggerOptions {
  readonly baseFields?: LogFields;
  readonly minimumLevel?: LogLevel;
  readonly now?: () => Date;
  readonly output?: (line: string, level: LogLevel) => void;
  readonly service?: string;
}

export interface RedactionOptions {
  readonly maxArrayItems?: number;
  readonly maxDepth?: number;
  readonly maxObjectKeys?: number;
  readonly maxStringLength?: number;
}

const DEFAULT_REDACTION_OPTIONS = {
  maxArrayItems: 100,
  maxDepth: 12,
  maxObjectKeys: 100,
  maxStringLength: 4_000,
} as const;

const LEVEL_PRIORITY: Readonly<Record<LogLevel, number>> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEYS = new Set([
  "accesstoken",
  "apikey",
  "authorization",
  "bearertoken",
  "clientsecret",
  "cookie",
  "mnemonic",
  "passphrase",
  "password",
  "privatekey",
  "proxyauthorization",
  "rawtransaction",
  "rawtx",
  "refreshtoken",
  "secret",
  "seed",
  "seedphrase",
  "setcookie",
  "signature",
  "signedtransaction",
  "token",
]);

const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+/giu;
const RAW_TRANSACTION_PATTERN = /\b0x[a-f\d]{128,}\b/giu;
function normalizedKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z\d]/gu, "");
}

function isSensitiveKey(key: string | undefined): boolean {
  return key !== undefined && SENSITIVE_KEYS.has(normalizedKey(key));
}

function redactString(value: string, maxLength: number): string {
  const redacted = value
    .replace(URL_PATTERN, "[redacted-url]")
    .replace(RAW_TRANSACTION_PATTERN, "[redacted-raw-transaction]");
  const secretsRedacted = redactInlineSecrets(redacted);

  if (secretsRedacted.length <= maxLength) {
    return secretsRedacted;
  }

  return `${secretsRedacted.slice(0, maxLength)}...[truncated:${secretsRedacted.length - maxLength}]`;
}

interface ResolvedRedactionOptions {
  readonly maxArrayItems: number;
  readonly maxDepth: number;
  readonly maxObjectKeys: number;
  readonly maxStringLength: number;
}

function resolveRedactionOptions(options: RedactionOptions): ResolvedRedactionOptions {
  const resolved = { ...DEFAULT_REDACTION_OPTIONS, ...options };

  for (const [name, value] of Object.entries(resolved)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive safe integer`);
    }
  }

  return resolved;
}

function redactValue(
  value: unknown,
  key: string | undefined,
  depth: number,
  seen: WeakSet<object>,
  options: ResolvedRedactionOptions,
): unknown {
  if (isSensitiveKey(key)) {
    return "[redacted]";
  }

  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    return redactString(value, options.maxStringLength);
  }

  if (typeof value === "bigint") {
    return value.toString();
  }

  if (typeof value === "undefined") {
    return "[undefined]";
  }

  if (typeof value === "symbol" || typeof value === "function") {
    return `[${typeof value}]`;
  }

  if (depth >= options.maxDepth) {
    return "[max-depth]";
  }

  if (value instanceof URL) {
    return "[redacted-url]";
  }

  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "[invalid-date]" : value.toISOString();
  }

  if (value instanceof Uint8Array) {
    return `[binary:${value.byteLength}]`;
  }

  if (typeof Headers !== "undefined" && value instanceof Headers) {
    return "[redacted-headers]";
  }

  if (seen.has(value)) {
    return "[circular]";
  }
  seen.add(value);

  if (value instanceof Error) {
    const errorFields: Record<string, unknown> = {
      class: errorClass(value),
      message: sanitizedErrorMessage(value),
      name: redactString(value.name, options.maxStringLength),
    };

    if (value instanceof KeeperError) {
      errorFields.reason = value.reason;
      errorFields.retryable = value.retryable;
    }
    if (value.stack !== undefined) {
      errorFields.stack = redactString(value.stack, options.maxStringLength);
    }
    if (value.cause !== undefined) {
      errorFields.cause = redactValue(
        value.cause,
        "cause",
        depth + 1,
        seen,
        options,
      );
    }
    return errorFields;
  }

  if (Array.isArray(value)) {
    const result = value
      .slice(0, options.maxArrayItems)
      .map((item) => redactValue(item, undefined, depth + 1, seen, options));
    if (value.length > options.maxArrayItems) {
      result.push(`[truncated-items:${value.length - options.maxArrayItems}]`);
    }
    return result;
  }

  if (value instanceof Map) {
    const entries = [...value.entries()].slice(0, options.maxObjectKeys);
    const result = entries.map(([mapKey, mapValue]) => [
      redactValue(mapKey, undefined, depth + 1, seen, options),
      redactValue(mapValue, String(mapKey), depth + 1, seen, options),
    ]);
    if (value.size > options.maxObjectKeys) {
      result.push([
        "[truncated-entries]",
        value.size - options.maxObjectKeys,
      ]);
    }
    return result;
  }

  if (value instanceof Set) {
    const entries = [...value.values()].slice(0, options.maxArrayItems);
    const result = entries.map((entry) =>
      redactValue(entry, undefined, depth + 1, seen, options),
    );
    if (value.size > options.maxArrayItems) {
      result.push(`[truncated-items:${value.size - options.maxArrayItems}]`);
    }
    return result;
  }

  const result: Record<string, unknown> = {};
  const entries = Object.entries(value).slice(0, options.maxObjectKeys);
  for (const [objectKey, objectValue] of entries) {
    result[objectKey] = redactValue(
      objectValue,
      objectKey,
      depth + 1,
      seen,
      options,
    );
  }
  const objectKeyCount = Object.keys(value).length;
  if (objectKeyCount > options.maxObjectKeys) {
    result._truncatedKeys = objectKeyCount - options.maxObjectKeys;
  }
  return result;
}

/**
 * Converts arbitrary values into JSON-safe data while recursively removing
 * signer material, credentials, URLs, and raw signed transactions.
 */
export function redactForLogging(
  value: unknown,
  options: RedactionOptions = {},
): unknown {
  return redactValue(
    value,
    undefined,
    0,
    new WeakSet(),
    resolveRedactionOptions(options),
  );
}

export function epochLogFields(
  state: EpochSnapshot | ActionIdentity,
): LogFields {
  return {
    action: actionName(state.action),
    actionCode: state.action,
    epoch: state.epoch.toString(),
    phase: phaseName(state.phase),
    phaseCode: state.phase,
    planHash: state.planHash,
    stateHash: state.stateHash,
    stateVersion: state.stateVersion.toString(),
  };
}

export function fieldsForAction(action: ActionIdentity): LogFields {
  return {
    ...epochLogFields(action),
    actionKey: action.actionKey,
    maxOperations: action.maxOperations,
  };
}

export function fieldsForSnapshot(snapshot: EpochSnapshot): LogFields {
  return {
    ...epochLogFields(snapshot),
    accountingHealthy: snapshot.accountingHealthy,
    blockNumber: snapshot.blockNumber.toString(),
    blockTimestamp: snapshot.blockTimestamp.toString(),
    canceledOrders: snapshot.canceledOrders,
    drawdownBps: snapshot.drawdownBps,
    filledOrders: snapshot.filledOrders,
    nextActionAfter: snapshot.nextActionAfter.toString(),
    openOrders: snapshot.openOrders,
    partialFillOrders: snapshot.partialFillOrders,
    paused: snapshot.paused,
    pendingCoreWriterActions: snapshot.pendingCoreWriterActions,
    planExpiresAt: snapshot.planExpiresAt.toString(),
    rejectedOrders: snapshot.rejectedOrders,
    riskTripped: snapshot.riskTripped,
    windowClosesAt: snapshot.windowClosesAt.toString(),
    windowOpensAt: snapshot.windowOpensAt.toString(),
  };
}

export function errorLogFields(error: unknown): LogFields {
  if (error instanceof KeeperError) {
    return {
      error,
      error_class: errorClass(error),
      failure_reason: error.reason,
      retryable: error.retryable,
    };
  }

  return {
    error,
    error_class: errorClass(error),
  };
}

class JsonLogger implements StructuredLogger {
  readonly #baseFields: LogFields;
  readonly #minimumLevel: LogLevel;
  readonly #now: () => Date;
  readonly #output: (line: string, level: LogLevel) => void;
  readonly #service: string;

  constructor(options: JsonLoggerOptions) {
    this.#baseFields = options.baseFields ?? {};
    this.#minimumLevel = options.minimumLevel ?? "info";
    this.#now = options.now ?? (() => new Date());
    this.#output = options.output ?? defaultOutput;
    this.#service = options.service ?? "cake-keeper";
  }

  debug(event: string, fields?: LogFields): void {
    this.log("debug", event, fields);
  }

  info(event: string, fields?: LogFields): void {
    this.log("info", event, fields);
  }

  warn(event: string, fields?: LogFields): void {
    this.log("warn", event, fields);
  }

  error(event: string, fields?: LogFields): void {
    this.log("error", event, fields);
  }

  log(level: LogLevel, event: string, fields: LogFields = {}): void {
    if (LEVEL_PRIORITY[level] < LEVEL_PRIORITY[this.#minimumLevel]) {
      return;
    }
    if (event.length === 0) {
      throw new TypeError("log event must not be empty");
    }

    const record = redactForLogging({
      ...this.#baseFields,
      ...fields,
      event,
      level,
      service: this.#service,
      timestamp: this.#now().toISOString(),
    });
    this.#output(JSON.stringify(record), level);
  }

  child(fields: LogFields): StructuredLogger {
    return new JsonLogger({
      baseFields: { ...this.#baseFields, ...fields },
      minimumLevel: this.#minimumLevel,
      now: this.#now,
      output: this.#output,
      service: this.#service,
    });
  }
}

function defaultOutput(line: string, level: LogLevel): void {
  if (level === "error" || level === "warn") {
    console.error(line);
    return;
  }
  console.log(line);
}

export function createLogger(options: JsonLoggerOptions = {}): StructuredLogger {
  return new JsonLogger(options);
}
