export type FailureReason =
  | "accounting_read_failure"
  | "chain_mismatch"
  | "contract_revert"
  | "core_action_rejected"
  | "core_verification_timeout"
  | "deployment_mismatch"
  | "gas_cap_exceeded"
  | "gas_price_exceeded"
  | "insufficient_gas_balance"
  | "invalid_configuration"
  | "missed_window"
  | "nonce_conflict"
  | "paused"
  | "plan_stale"
  | "receipt_reverted"
  | "receipt_timeout"
  | "repeated_failure"
  | "risk_tripped"
  | "role_lost"
  | "rpc_failure"
  | "shutdown"
  | "unknown_action";

export class KeeperError extends Error {
  constructor(
    message: string,
    readonly reason: FailureReason,
    readonly retryable: boolean,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "KeeperError";
  }
}

export function errorClass(error: unknown): string {
  return error instanceof Error ? error.constructor.name : "UnknownError";
}

const COOKIE_HEADER_PATTERN =
  /\b(?:cookie|set-cookie)\s*[:=]\s*[^\r\n]*/giu;
const NAMED_SECRET_PATTERN =
  /\b(private[_ -]?key|authorization|proxy[_ -]?authorization|api[_ -]?key|x-api-key|access[_ -]?token|refresh[_ -]?token|password|passphrase|mnemonic|seed(?:[_ -]?phrase)?|token|secret)\s*[:=]\s*(?:(?:bearer|basic)\s+)?[^,;\r\n]+/giu;
const STANDALONE_AUTH_PATTERN =
  /\b(?:bearer|basic)\s+[^\s,;'"\\]+/giu;

/**
 * Removes inline credentials from arbitrary provider and transport messages.
 * Named values deliberately consume through a record delimiter rather than a
 * single token so multi-word seed phrases and authorization values cannot leak.
 */
export function redactInlineSecrets(value: string): string {
  return value
    .replace(COOKIE_HEADER_PATTERN, "cookie=[redacted]")
    .replace(NAMED_SECRET_PATTERN, "$1=[redacted]")
    .replace(STANDALONE_AUTH_PATTERN, "authorization=[redacted]");
}

export function sanitizedErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactInlineSecrets(message
    .replace(/https?:\/\/[^\s"']+/giu, "[redacted-url]")
    .replace(/0x[a-f\d]{128,}/giu, "[redacted-hex]"))
    .slice(0, 500);
}
