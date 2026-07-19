export type FlowErrorCode =
  | "wallet-disconnected"
  | "wrong-chain"
  | "account-changed"
  | "invalid-contract"
  | "invalid-amount"
  | "invalid-decimals"
  | "deadline-expired"
  | "quote-stale"
  | "cap-exceeded"
  | "operation-unavailable"
  | "insufficient-usdc"
  | "insufficient-shares"
  | "insufficient-hype"
  | "allowance-changed"
  | "simulation-reverted"
  | "user-rejected"
  | "submission-uncertain"
  | "transaction-cancelled"
  | "transaction-replaced"
  | "protocol-contradicted"
  | "transaction-reverted"
  | "transaction-dropped"
  | "reorg"
  | "rpc-unavailable"
  | "rpc-rate-limited"
  | "verification-timeout"
  | "unsupported-flow";

export type FlowErrorStage =
  | "validation"
  | "approval"
  | "simulation"
  | "signature"
  | "broadcast"
  | "receipt"
  | "finality"
  | "verification";

export type RecoveryAction =
  | "edit-amount"
  | "switch-chain"
  | "reconnect-wallet"
  | "fund-usdc"
  | "fund-hype"
  | "refresh-quote"
  | "reapprove"
  | "retry-simulation"
  | "reconcile-transaction"
  | "retry-rpc"
  | "wait"
  | "contact-support";

export class FlowError extends Error {
  constructor(
    readonly code: FlowErrorCode,
    readonly stage: FlowErrorStage,
    message: string,
    readonly recoveries: readonly RecoveryAction[],
    readonly retryable: boolean,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "FlowError";
  }
}

export function normalizeFlowError(
  error: unknown,
  stage: FlowErrorStage,
): FlowError {
  if (error instanceof FlowError) return error;

  const code = readErrorCode(error);
  const message = readErrorMessage(error).toLowerCase();

  if (code === 4001 || code === "ACTION_REJECTED" || message.includes("user rejected")) {
    return new FlowError(
      "user-rejected",
      "signature",
      "You rejected the wallet request. Your form values are still here.",
      ["retry-simulation"],
      true,
      error,
    );
  }

  const afterBroadcast = ["broadcast", "receipt", "finality", "verification"].includes(
    stage,
  );
  if (afterBroadcast) {
    return new FlowError(
      "submission-uncertain",
      stage,
      "The transaction was submitted, but its final status could not be verified. Reconcile the existing hash before sending again.",
      ["reconcile-transaction", "wait"],
      true,
      error,
    );
  }

  if (code === 429 || code === -32005 || message.includes("rate limit")) {
    return new FlowError(
      "rpc-rate-limited",
      stage,
      "The network endpoint is busy. Wait a moment, then retry.",
      ["retry-rpc", "wait"],
      true,
      error,
    );
  }

  if (
    message.includes("insufficient funds for gas") ||
    message.includes("insufficient funds for transfer") ||
    message.includes("gas * price + value")
  ) {
    return new FlowError(
      "insufficient-hype",
      stage,
      "Your wallet does not have enough HYPE for the maximum network fee.",
      ["fund-hype", "retry-simulation"],
      true,
      error,
    );
  }

  if (
    stage === "simulation" &&
    (message.includes("paused") || message.includes("operation is paused"))
  ) {
    return new FlowError(
      "operation-unavailable",
      "simulation",
      "This vault operation is currently paused. Keep the reviewed values and try again after the protocol resumes.",
      ["wait", "refresh-quote"],
      true,
      error,
    );
  }

  if (
    stage === "simulation" &&
    (message.includes("insufficient allowance") ||
      message.includes("erc20insufficientallowance"))
  ) {
    return new FlowError(
      "allowance-changed",
      "simulation",
      "The asset allowance changed before execution. Re-read it and approve again.",
      ["reapprove", "refresh-quote"],
      true,
      error,
    );
  }

  if (
    (stage === "simulation" || stage === "approval") &&
    (code === -32603 ||
      code === -32000 ||
      message.includes("execution reverted") ||
      message.includes("simulation failed"))
  ) {
    return new FlowError(
      "simulation-reverted",
      "simulation",
      "The latest on-chain simulation failed. Refresh the quote before trying again.",
      ["refresh-quote", "retry-simulation"],
      true,
      error,
    );
  }

  if (
    message.includes("fetch") ||
    message.includes("network") ||
    message.includes("timeout") ||
    message.includes("rpc")
  ) {
    const signatureUncertain = stage === "signature";
    return new FlowError(
      signatureUncertain ? "submission-uncertain" : "rpc-unavailable",
      stage,
      signatureUncertain
        ? "The wallet response was interrupted after signature may have begun. Check wallet activity before retrying."
        : "The network endpoint is unavailable. Your form values are safe; retry shortly.",
      signatureUncertain
        ? ["reconcile-transaction", "wait"]
        : ["retry-rpc", "wait"],
      true,
      error,
    );
  }

  if (stage === "signature") {
    return new FlowError(
      "submission-uncertain",
      stage,
      "The wallet did not return a definitive result. Check wallet activity before retrying.",
      ["reconcile-transaction", "wait"],
      true,
      error,
    );
  }

  return new FlowError(
    stage === "simulation" ? "simulation-reverted" : "rpc-unavailable",
    stage,
    stage === "simulation"
      ? "The transaction could not be simulated against the latest state."
      : "The request could not be completed. Retry, or contact support if it persists.",
    stage === "simulation"
      ? ["refresh-quote", "retry-simulation"]
      : ["retry-rpc", "contact-support"],
    true,
    error,
  );
}

function readErrorCode(error: unknown): string | number | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" || typeof code === "number" ? code : undefined;
}

function readErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return "";
}
