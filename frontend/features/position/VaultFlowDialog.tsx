"use client";

import { useMemo, useState } from "react";
import { AccessibleDialog } from "./AccessibleDialog";
import {
  AmountInputError,
  formatExactTokenAmount,
  formatTokenAmount,
  parseTokenAmount,
} from "./amounts";
import { FlowError, normalizeFlowError } from "./errors";
import type {
  DeploymentConfig,
  PositionGateway,
  PositionSnapshot,
  RiskAcknowledgement,
  TransactionProgress,
  VaultAction,
  VaultCapabilities,
  VaultIntent,
  VaultQuote,
} from "./model";
import {
  validateContractCode,
  validatePosition,
  validateReview,
  validateVaultQuote,
  validateVerifiedDeployment,
} from "./validation";
import styles from "./position.module.css";

interface VaultFlowDialogProps<WalletRequest> {
  open: boolean;
  group: "entry" | "exit";
  config: DeploymentConfig;
  account: `0x${string}`;
  gateway: PositionGateway<WalletRequest>;
  position: PositionSnapshot;
  capabilities: VaultCapabilities;
  progress: TransactionProgress;
  onPositionRead: (position: PositionSnapshot) => void;
  onResetProgress: () => void;
  onConfirm: (input: {
    position: PositionSnapshot;
    intent: VaultIntent;
    quote: VaultQuote;
    acknowledgement: RiskAcknowledgement;
  }) => Promise<void>;
  onClose: () => void;
}

export function VaultFlowDialog<WalletRequest>({
  open,
  group,
  config,
  account,
  gateway,
  position,
  capabilities,
  progress,
  onPositionRead,
  onResetProgress,
  onConfirm,
  onClose,
}: VaultFlowDialogProps<WalletRequest>) {
  const actions = useMemo(
    () => availableActions(capabilities, group),
    [capabilities, group],
  );
  const [action, setAction] = useState<VaultAction>(actions[0] ?? "deposit");
  const [amount, setAmount] = useState("");
  const [slippage, setSlippage] = useState("0.50");
  const deadlineOptions = useMemo(
    () => buildDeadlineOptions(config.minimumDeadlineSeconds, config.maximumDeadlineSeconds),
    [config.maximumDeadlineSeconds, config.minimumDeadlineSeconds],
  );
  const [deadlineSeconds, setDeadlineSeconds] = useState(deadlineOptions[0]);
  const [quote, setQuote] = useState<VaultQuote | null>(null);
  const [quotedPosition, setQuotedPosition] = useState<PositionSnapshot | null>(null);
  const [riskAccepted, setRiskAccepted] = useState(false);
  const [quoting, setQuoting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const busy = isBusy(progress.stage) || quoting;
  const inputToken = action === "deposit" || action === "withdraw" ? config.asset : config.share;

  function invalidateQuote() {
    setQuote(null);
    setQuotedPosition(null);
    setRiskAccepted(false);
    setLocalError(null);
  }

  async function review() {
    onResetProgress();
    setQuoting(true);
    setLocalError(null);
    setRiskAccepted(false);
    try {
      const rawAmount = parseTokenAmount(amount, inputToken.decimals);
      const slippageBps = parseSlippageBps(slippage);
      const latestPosition = await gateway.readPosition(account);
      validatePosition(config, account, latestPosition);
      const intent: VaultIntent = {
        action,
        amount: rawAmount,
        account,
        receiver: account,
        owner: account,
        controller: account,
      };
      const [nextQuote, deployment] = await Promise.all([
        gateway.quoteVaultAction(intent, {
          slippageBps,
          deadline: latestPosition.observedAt.timestamp + BigInt(deadlineSeconds),
        }),
        gateway.verifyDeployment(),
      ]);
      validateVaultQuote(nextQuote);
      validateVerifiedDeployment(config, deployment);
      if (
        nextQuote.deploymentId !== config.id ||
        nextQuote.account.toLowerCase() !== account.toLowerCase() ||
        nextQuote.action !== action
      ) {
        throw new FlowError(
          "quote-stale",
          "validation",
          "The quote response does not match this account or action.",
          ["refresh-quote", "contact-support"],
          false,
        );
      }
      const target =
        nextQuote.protection.kind === "enforced"
          ? nextQuote.protection.target
          : config.vaultAddress;
      validateContractCode(await gateway.getCode(target), "vault entry point");
      if (nextQuote.protection.kind === "enforced") {
        validateReview({
          config,
          session: { status: "connected", account, chainId: config.chainId },
          position: latestPosition,
          intent,
          quote: nextQuote,
          acknowledgement: {
            termsVersion: "cake-transaction-risk-v1",
            quoteFingerprint: nextQuote.fingerprint,
            acceptedAt: nextQuote.observedAt.timestamp,
          },
        });
      }
      setQuotedPosition(latestPosition);
      onPositionRead(latestPosition);
      setQuote(nextQuote);
    } catch (reason) {
      if (reason instanceof AmountInputError) setLocalError(reason.message);
      else setLocalError(normalizeFlowError(reason, "validation").message);
    } finally {
      setQuoting(false);
    }
  }

  async function confirm() {
    if (!quote || !quotedPosition || !riskAccepted) return;
    const rawAmount = parseTokenAmount(amount, inputToken.decimals);
    await onConfirm({
      position: quotedPosition,
      intent: {
        action,
        amount: rawAmount,
        account,
        receiver: account,
        owner: account,
        controller: account,
      },
      quote,
      acknowledgement: {
        termsVersion: "cake-transaction-risk-v1",
        quoteFingerprint: quote.fingerprint,
        acceptedAt: BigInt(Math.floor(Date.now() / 1_000)),
      },
    });
  }

  return (
    <AccessibleDialog
      open={open}
      title={group === "entry" ? "Add to your position" : "Exit your position"}
      description={
        quote
          ? "Confirm every value below before opening your wallet."
          : "Choose the exact asset or share amount, then review a fresh on-chain quote."
      }
      busy={busy}
      preventClose={quoting || blocksClose(progress.stage)}
      onClose={onClose}
    >
      <div className={styles.dialogScroll}>
        <div className={styles.segmentedControl} aria-label="Transaction type">
          {actions.map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={item === action}
              className={item === action ? styles.segmentActive : undefined}
              disabled={busy}
              onClick={() => {
                setAction(item);
                setAmount("");
                invalidateQuote();
              }}
            >
              {actionLabel(item)}
            </button>
          ))}
        </div>

        {actions.length === 1 && isAsyncGroup(capabilities, group) ? (
          <div className={styles.phaseNotice}>
            <strong>Two-phase settlement</strong>
            <span>
              This vault records a request first. The final rate can change before it becomes
              claimable, and claiming always requires a separate transaction.
            </span>
          </div>
        ) : null}

        {!quote ? (
          <form
            className={styles.flowForm}
            onSubmit={(event) => {
              event.preventDefault();
              void review();
            }}
          >
            <label className={styles.amountField}>
              <span>{actionPrompt(action)}</span>
              <div>
                <input
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder="0.00"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    invalidateQuote();
                  }}
                  aria-describedby="available-amount"
                  disabled={busy}
                />
                <strong>{inputToken.symbol}</strong>
              </div>
              <small id="available-amount">
                Available: {formatAvailable(action, position, config)}
              </small>
            </label>

            <div className={styles.settingsGrid}>
              <label>
                <span>Maximum slippage</span>
                <div className={styles.suffixInput}>
                  <input
                    inputMode="decimal"
                    value={slippage}
                    onChange={(event) => {
                      setSlippage(event.target.value);
                      invalidateQuote();
                    }}
                    disabled={busy}
                    aria-label="Maximum slippage percent"
                  />
                  <span>%</span>
                </div>
              </label>
              <label>
                <span>On-chain deadline</span>
                <select
                  value={deadlineSeconds}
                  onChange={(event) => {
                    setDeadlineSeconds(Number(event.target.value));
                    invalidateQuote();
                  }}
                  disabled={busy || blocksResubmit(progress)}
                >
                  {deadlineOptions.map((seconds) => (
                    <option key={seconds} value={seconds}>
                      {formatDuration(seconds)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {localError ? (
              <p className={styles.inlineError} role="alert">
                {localError}
              </p>
            ) : null}

            <button className={styles.primaryButton} type="submit" disabled={busy || !amount.trim()}>
              {quoting ? "Reading latest state…" : "Review transaction"}
            </button>
          </form>
        ) : (
          <QuoteReview quote={quote} config={config} />
        )}

        {quote && progress.stage === "failed" && progress.error ? (
          <div className={styles.recoveryPanel} role="alert">
            <strong>Transaction needs attention</strong>
            <span>{progress.error.message}</span>
            <small>{recoveryCopy(progress.error.recoveries)}</small>
          </div>
        ) : null}

        {quote && progress.stage !== "idle" && progress.stage !== "failed" ? (
          <ProgressPanel progress={progress} />
        ) : null}
      </div>

      {quote ? (
        <footer className={styles.confirmationFooter}>
          <div className={styles.footerCriticalSummary}>
            <span>{quoteSummary(quote, config).input}</span>
            <strong>→ {quoteSummary(quote, config).output}</strong>
          </div>
          {!["succeeded", "request-recorded"].includes(progress.stage) ? (
            <label className={styles.riskConfirmation}>
              <input
                type="checkbox"
                checked={riskAccepted}
                disabled={busy || quote.protection.kind !== "enforced"}
                onChange={(event) => setRiskAccepted(event.target.checked)}
              />
              <span>
                I verified the amount, receiver, fee disclosure, enforced slippage bound,
                deadline
                {quote.execution === "erc7540-request"
                  ? ", and two-phase settlement risk"
                  : ", and atomic execution"} shown above.
              </span>
            </label>
          ) : null}
          {quote.protection.kind === "unsupported" ? (
            <p className={styles.securityBlock} role="alert">
              Signing blocked: {quote.protection.reason}
            </p>
          ) : null}
          {blocksResubmit(progress) ? (
            <p className={styles.securityBlock} role="alert">
              Do not submit another transaction. Close this dialog and resume verification
              from the existing transaction hash.
            </p>
          ) : null}
          <div className={styles.footerActions}>
            {["succeeded", "request-recorded"].includes(progress.stage) ? (
              <button className={styles.primaryButton} type="button" onClick={onClose}>
                Done
              </button>
            ) : (
              <>
                <button
                  className={styles.secondaryButton}
                  type="button"
                  onClick={() => {
                    setQuote(null);
                    setQuotedPosition(null);
                    setRiskAccepted(false);
                  }}
                  disabled={busy || blocksResubmit(progress)}
                >
                  Edit
                </button>
                <button
                  className={styles.primaryButton}
                  type="button"
                  onClick={() =>
                    void (progress.stage === "failed" ? review() : confirm())
                  }
                  disabled={
                    busy ||
                    (progress.stage !== "failed" && !riskAccepted) ||
                    quote.protection.kind !== "enforced" ||
                    blocksResubmit(progress)
                  }
                >
                  {confirmLabel(progress, quote)}
                </button>
              </>
            )}
          </div>
        </footer>
      ) : null}
    </AccessibleDialog>
  );
}

function QuoteReview({ quote, config }: { quote: VaultQuote; config: DeploymentConfig }) {
  const summary = quoteSummary(quote, config);
  return (
    <div className={styles.reviewPanel}>
      <div className={styles.exchangeSummary}>
        <div>
          <span>{summary.inputLabel}</span>
          <strong>{summary.input}</strong>
        </div>
        <span className={styles.exchangeArrow} aria-hidden="true">
          →
        </span>
        <div>
          <span>{summary.outputLabel}</span>
          <strong>{summary.output}</strong>
        </div>
      </div>

      <dl className={styles.reviewRows}>
        <ReviewRow label="Receiver" value={shortAddress(quote.account)} mono />
        <ReviewRow
          label="Protected entry point"
          value={
            quote.protection.kind === "enforced"
              ? shortAddress(quote.protection.target)
              : "Unavailable"
          }
          mono
        />
        <ReviewRow label="Execution" value={summary.execution} />
        <ReviewRow label="Fee" value={feeSummary(quote, config)} />
        <ReviewRow label="Slippage bound" value={protectionSummary(quote, config)} />
        <ReviewRow label="Deadline" value={deadlineSummary(quote)} />
        <ReviewRow label="Allowance" value={allowanceSummary(quote, config)} />
        {quote.allowance ? (
          <ReviewRow label="Approval spender" value={shortAddress(quote.allowance.spender)} mono />
        ) : null}
        <ReviewRow label="Current cap" value={summary.cap} />
        <ReviewRow
          label="Vault action maximum gas"
          value={`${formatExactTokenAmount(quote.gas.maxCost, config.nativeTokenDecimals)} ${config.nativeTokenSymbol}`}
        />
        <ReviewRow label="Quote block" value={`#${quote.observedAt.number}`} mono />
      </dl>

      {quote.execution === "erc7540-request" ? (
        <p className={styles.reviewCaution}>
          The output is indicative only. ERC-7540 settlement has a separate claimable phase;
          this request cannot be treated as completed until its later claim is verified.
        </p>
      ) : null}
    </div>
  );
}

function ReviewRow({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? styles.mono : undefined}>{value}</dd>
    </div>
  );
}

export function ProgressPanel({ progress }: { progress: TransactionProgress }) {
  const requestRecorded = progress.stage === "request-recorded";
  return (
    <div
      className={`${styles.progressPanel} ${progress.stage === "succeeded" ? styles.progressSuccess : ""} ${requestRecorded ? styles.progressPending : ""}`}
      aria-live="polite"
    >
      <span className={styles.progressGlyph} aria-hidden="true">
        {progress.stage === "succeeded" ? "✓" : requestRecorded ? "↺" : "◌"}
      </span>
      <div>
        <strong>{stageLabel(progress.stage)}</strong>
        <span>{progress.message}</span>
        {progress.replacements?.length ? (
          <small>
            Wallet replacement followed: {progress.replacements.at(-1)?.reason}
          </small>
        ) : null}
      </div>
    </div>
  );
}

function availableActions(
  capabilities: VaultCapabilities,
  group: "entry" | "exit",
): VaultAction[] {
  const capability = group === "entry" ? capabilities.entry : capabilities.exit;
  if (capability.mode === "erc7540") {
    return capability.direction === "deposit" ? ["deposit"] : ["redeem"];
  }
  const allowed = group === "entry" ? ["deposit", "mint"] : ["withdraw", "redeem"];
  return allowed.filter((action): action is VaultAction =>
    capability.supportedActions.includes(action as VaultAction),
  );
}

function isAsyncGroup(
  capabilities: VaultCapabilities,
  group: "entry" | "exit",
): boolean {
  return (group === "entry" ? capabilities.entry : capabilities.exit).mode === "erc7540";
}

function actionLabel(action: VaultAction): string {
  return {
    deposit: "Deposit assets",
    mint: "Mint shares",
    withdraw: "Withdraw assets",
    redeem: "Redeem shares",
  }[action];
}

function actionPrompt(action: VaultAction): string {
  return {
    deposit: "Assets to deposit",
    mint: "Shares to mint",
    withdraw: "Assets to withdraw",
    redeem: "Shares to redeem",
  }[action];
}

function formatAvailable(
  action: VaultAction,
  position: PositionSnapshot,
  config: DeploymentConfig,
): string {
  const token = action === "deposit" || action === "mint" ? config.asset : config.share;
  const raw = action === "deposit" || action === "mint" ? position.walletAssetBalance : position.cakeBalance;
  return `${formatTokenAmount(raw, token.decimals)} ${token.symbol}`;
}

function parseSlippageBps(value: string): number {
  const input = value.trim();
  if (!/^(?:0|[1-9]\d?)(?:\.\d{1,2})?$/.test(input)) {
    throw new AmountInputError(
      "invalid-format",
      "Slippage must be a percentage with at most two decimal places.",
    );
  }
  const [whole, fraction = ""] = input.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0") || "0");
  if (bps < 1 || bps > 500) {
    throw new AmountInputError("invalid-format", "Choose slippage from 0.01% to 5.00%.");
  }
  return bps;
}

function buildDeadlineOptions(minimum: number, maximum: number): number[] {
  const defaults = [300, 900, 1_800];
  const inRange = defaults.filter((seconds) => seconds >= minimum && seconds <= maximum);
  return inRange.length ? inRange : [minimum];
}

function formatDuration(seconds: number): string {
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} sec`;
}

function quoteSummary(quote: VaultQuote, config: DeploymentConfig) {
  if (quote.execution === "erc7540-request") {
    if (quote.action === "deposit") {
      return {
        inputLabel: "Request",
        input: `${formatExactTokenAmount(quote.requestedAssets, config.asset.decimals)} ${config.asset.symbol}`,
        outputLabel: "Indicative shares",
        output:
          quote.indicativeShares === undefined
            ? "Set at settlement"
            : `≈ ${formatExactTokenAmount(quote.indicativeShares, config.share.decimals)} ${config.share.symbol}`,
        execution: "Request → claimable → separate claim",
        cap:
          quote.requestMaximum === undefined
            ? "Validated by simulation"
            : `${formatExactTokenAmount(quote.requestMaximum, config.asset.decimals)} ${config.asset.symbol}`,
      };
    }
    return {
      inputLabel: "Request",
      input: `${formatExactTokenAmount(quote.requestedShares, config.share.decimals)} ${config.share.symbol}`,
      outputLabel: "Indicative assets",
      output:
        quote.indicativeAssets === undefined
          ? "Set at settlement"
          : `≈ ${formatExactTokenAmount(quote.indicativeAssets, config.asset.decimals)} ${config.asset.symbol}`,
      execution: "Request → claimable → separate claim",
      cap:
        quote.requestMaximum === undefined
          ? "Validated by simulation"
          : `${formatExactTokenAmount(quote.requestMaximum, config.share.decimals)} ${config.share.symbol}`,
    };
  }

  switch (quote.action) {
    case "deposit":
      return {
        inputLabel: "You deposit",
        input: `${formatExactTokenAmount(quote.assetsIn, config.asset.decimals)} ${config.asset.symbol}`,
        outputLabel: "Expected shares",
        output: `${formatExactTokenAmount(quote.expectedSharesOut, config.share.decimals)} ${config.share.symbol}`,
        execution: "Atomic deposit",
        cap: `${formatExactTokenAmount(quote.maximumAssets, config.asset.decimals)} ${config.asset.symbol}`,
      };
    case "mint":
      return {
        inputLabel: "Expected assets",
        input: `${formatExactTokenAmount(quote.expectedAssetsIn, config.asset.decimals)} ${config.asset.symbol}`,
        outputLabel: "You mint",
        output: `${formatExactTokenAmount(quote.sharesOut, config.share.decimals)} ${config.share.symbol}`,
        execution: "Atomic mint",
        cap: `${formatExactTokenAmount(quote.maximumShares, config.share.decimals)} ${config.share.symbol}`,
      };
    case "withdraw":
      return {
        inputLabel: "Expected shares",
        input: `${formatExactTokenAmount(quote.expectedSharesIn, config.share.decimals)} ${config.share.symbol}`,
        outputLabel: "You withdraw",
        output: `${formatExactTokenAmount(quote.assetsOut, config.asset.decimals)} ${config.asset.symbol}`,
        execution: "Atomic withdrawal",
        cap: `${formatExactTokenAmount(quote.maximumAssets, config.asset.decimals)} ${config.asset.symbol}`,
      };
    case "redeem":
      return {
        inputLabel: "You redeem",
        input: `${formatExactTokenAmount(quote.sharesIn, config.share.decimals)} ${config.share.symbol}`,
        outputLabel: "Expected assets",
        output: `${formatExactTokenAmount(quote.expectedAssetsOut, config.asset.decimals)} ${config.asset.symbol}`,
        execution: "Atomic redemption",
        cap: `${formatExactTokenAmount(quote.maximumShares, config.share.decimals)} ${config.share.symbol}`,
      };
  }
}

function feeSummary(quote: VaultQuote, config: DeploymentConfig): string {
  if (quote.fee.kind === "verified-none") return "None (verified on-chain)";
  if (quote.fee.kind === "included-unitemized") return `Included · ${quote.fee.explanation}`;
  return quote.fee.lines
    .map((line) => {
      const rate = line.rateBps === undefined ? "" : ` ${formatBasisPoints(line.rateBps)}`;
      const amount =
        line.amount === undefined
          ? ""
          : ` ${formatExactTokenAmount(line.amount, (line.token ?? config.asset).decimals)} ${(line.token ?? config.asset).symbol}`;
      return `${line.label}${rate}${amount}`.trim();
    })
    .join(" + ");
}

function protectionSummary(quote: VaultQuote, config: DeploymentConfig): string {
  if (quote.protection.kind === "unsupported") return "Not enforced — signing blocked";
  const { limit } = quote.protection;
  const token =
    quote.action === "deposit" || quote.action === "withdraw"
      ? config.share
      : config.asset;
  return `${formatBasisPoints(quote.protection.slippageBps)} · ${
    limit.kind === "minimum-output" ? "minimum" : "maximum"
  } ${formatExactTokenAmount(limit.amount, token.decimals)} ${token.symbol}`;
}

function deadlineSummary(quote: VaultQuote): string {
  if (quote.protection.kind === "unsupported") return "Not enforced — signing blocked";
  const timestamp = Number(quote.protection.deadline) * 1_000;
  return new Intl.DateTimeFormat("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(timestamp));
}

function allowanceSummary(quote: VaultQuote, config: DeploymentConfig): string {
  const requirement = quote.allowance;
  if (!requirement || requirement.current >= requirement.required) return "Sufficient";
  return `Exact approval required in ${requirement.current > 0n ? "two" : "one"} separate wallet transaction${requirement.current > 0n ? "s" : ""} (additional network fee) · current ${formatExactTokenAmount(requirement.current, config.asset.decimals)}, set ${formatExactTokenAmount(requirement.required, config.asset.decimals)} ${config.asset.symbol}${requirement.current > 0n ? " (reset to zero first)" : ""}`;
}

function formatBasisPoints(bps: number): string {
  const whole = Math.floor(bps / 100);
  const fraction = String(bps % 100).padStart(2, "0").replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""}%`;
}

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function stageLabel(stage: TransactionProgress["stage"]): string {
  return {
    idle: "Ready",
    validating: "Validating",
    approving: "Allowance required",
    simulating: "Simulating",
    "awaiting-signature": "Wallet confirmation",
    submitted: "Submitted",
    confirming: "Confirming",
    verifying: "Protocol processing",
    "request-recorded": "Request confirmed · settlement pending",
    succeeded: "Verified complete",
    failed: "Needs attention",
  }[stage];
}

function confirmLabel(progress: TransactionProgress, quote: VaultQuote): string {
  if (isBusy(progress.stage)) return stageLabel(progress.stage);
  if (progress.stage === "failed") return "Refresh quote";
  if (quote.allowance && quote.allowance.current < quote.allowance.required) {
    return "Approve exact amount & continue";
  }
  return quote.execution === "erc7540-request" ? "Submit request" : `Confirm ${quote.action}`;
}

function isBusy(stage: TransactionProgress["stage"]): boolean {
  return !["idle", "failed", "request-recorded", "succeeded"].includes(stage);
}

function blocksResubmit(progress: TransactionProgress): boolean {
  if (progress.stage !== "failed") return false;
  return [
    "submission-uncertain",
    "verification-timeout",
    "transaction-dropped",
    "protocol-contradicted",
    "reorg",
  ].includes(progress.error?.code ?? "");
}

function blocksClose(stage: TransactionProgress["stage"]): boolean {
  return [
    "validating",
    "approving",
    "simulating",
    "awaiting-signature",
  ].includes(stage);
}

function recoveryCopy(recoveries: readonly string[]): string {
  const labels: Record<string, string> = {
    "edit-amount": "Edit the amount",
    "switch-chain": "Switch chain",
    "reconnect-wallet": "Reconnect the wallet",
    "fund-usdc": "Add vault assets",
    "fund-hype": "Add HYPE for gas",
    "refresh-quote": "Refresh the quote",
    reapprove: "Approve again",
    "retry-simulation": "Simulate again",
    "reconcile-transaction": "Resume status",
    "retry-rpc": "Retry the network request",
    wait: "Wait and retry",
    "contact-support": "Contact support",
  };
  return recoveries.map((item) => labels[item] ?? item).join(" · ");
}
