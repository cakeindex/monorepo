"use client";

import { useEffect, useState } from "react";
import { AccessibleDialog } from "./AccessibleDialog";
import { formatExactTokenAmount } from "./amounts";
import { FlowError, normalizeFlowError } from "./errors";
import type {
  DeploymentConfig,
  ExpectedEffect,
  PositionGateway,
  PositionSnapshot,
  SettlementRequest,
  TransactionProgress,
} from "./model";
import { ProgressPanel } from "./VaultFlowDialog";
import {
  transactionExplorerUrl,
  validateContractCode,
  validatePreparedCall,
} from "./validation";
import styles from "./position.module.css";

interface RewardClaimDialogProps<WalletRequest> {
  open: boolean;
  config: DeploymentConfig;
  gateway: PositionGateway<WalletRequest>;
  position: PositionSnapshot;
  verifiedCheckpointLabel?: string | null;
  progress: TransactionProgress;
  onConfirm: (review: {
    reviewedEffect: Extract<
      ExpectedEffect,
      { kind: "reward-checkpoint-advanced" }
    >;
    reviewedGasMax: bigint;
  }) => Promise<void>;
  onClose: () => void;
}

export function RewardClaimDialog<WalletRequest>({
  open,
  config,
  gateway,
  position,
  verifiedCheckpointLabel,
  progress,
  onConfirm,
  onClose,
}: RewardClaimDialogProps<WalletRequest>) {
  const [claimPosition] = useState(position);
  const [startingCheckpoint] = useState(position.rewardCheckpoint);
  const [gasCost, setGasCost] = useState<bigint | null>(null);
  const [reviewedEffect, setReviewedEffect] = useState<Extract<
    ExpectedEffect,
    { kind: "reward-checkpoint-advanced" }
  > | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(true);
  const busy = simulating || isBusy(progress.stage);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void gateway
      .simulateRewardClaim(claimPosition, controller.signal)
      .then(async (simulation) => {
        validatePreparedCall({
          call: simulation.call,
          simulatedAt: simulation.simulatedAt,
          config,
          session: {
            status: "connected",
            account: claimPosition.account,
            chainId: config.chainId,
          },
          allowedTargets: [config.rewardsAddress],
          expectedAction: "claimRewards",
          nativeGasBalance: claimPosition.nativeGasBalance,
        });
        validateContractCode(
          await gateway.getCode(simulation.call.to, controller.signal),
          "reward claim target",
        );
        const effect = simulation.call.expectedEffect;
        if (
          effect.kind !== "reward-checkpoint-advanced" ||
          !sameIdentity(effect.account, claimPosition.account) ||
          !sameIdentity(effect.receiver, claimPosition.account) ||
          !sameIdentity(effect.rewardToken, config.reward.address) ||
          effect.previousCheckpointId !== startingCheckpoint.id ||
          effect.claimableAmount !== claimPosition.claimableReward
        ) {
          throw previewMismatch("The simulated reward claim does not match this checkpoint.");
        }
        if (simulation.call.gas.maxCost > claimPosition.nativeGasBalance) {
          throw new FlowError(
            "insufficient-hype",
            "simulation",
            `Add ${config.nativeTokenSymbol} to cover the displayed maximum gas.`,
            ["fund-hype", "retry-simulation"],
            true,
          );
        }
        setReviewedEffect(effect);
        setGasCost(simulation.call.gas.maxCost);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setError(normalizeFlowError(reason, "simulation").message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSimulating(false);
    });
    return () => controller.abort();
  }, [
    claimPosition,
    config,
    gateway,
    open,
    startingCheckpoint.id,
  ]);

  return (
    <AccessibleDialog
      open={open}
      title="Claim rewards"
      description="The claim is complete only after its receipt and updated reward checkpoint are both verified."
      busy={busy}
      preventClose={blocksClose(progress.stage)}
      onClose={onClose}
    >
      <div className={styles.dialogScroll}>
        <div className={styles.rewardAmount}>
          <span>Available reward</span>
          <strong>
            {formatExactTokenAmount(claimPosition.claimableReward, config.reward.decimals)}{" "}
            <small>{config.reward.symbol}</small>
          </strong>
          <p>Separate from the estimated asset value of your CAKE position.</p>
        </div>

        <dl className={styles.reviewRows}>
          <div>
            <dt>Current checkpoint</dt>
            <dd>{startingCheckpoint.label}</dd>
          </div>
          <div>
            <dt>Expected maximum gas</dt>
            <dd>
              {simulating
                ? "Simulating…"
                : gasCost === null
                  ? "Unavailable"
                  : `${formatExactTokenAmount(gasCost, config.nativeTokenDecimals)} ${config.nativeTokenSymbol}`}
            </dd>
          </div>
          <div>
            <dt>Destination</dt>
            <dd className={styles.mono}>{shortAddress(claimPosition.account)}</dd>
          </div>
          <div>
            <dt>Final state</dt>
            <dd>Checkpoint advanced and reward balance refreshed</dd>
          </div>
        </dl>

        {error ? (
          <p className={styles.inlineError} role="alert">
            {error}
          </p>
        ) : null}
        {progress.stage !== "idle" ? <ProgressPanel progress={progress} /> : null}
        {progress.stage === "succeeded" ? (
          <div className={styles.checkpointUpdate}>
            <span>Updated checkpoint</span>
            <strong>{verifiedCheckpointLabel ?? "Refreshing verified checkpoint…"}</strong>
          </div>
        ) : null}
      </div>

      <footer className={styles.confirmationFooter}>
        {progress.stage !== "succeeded" ? (
          <div className={styles.footerCriticalSummary}>
            <span>Claim exactly</span>
            <strong>
              {formatExactTokenAmount(claimPosition.claimableReward, config.reward.decimals)} {config.reward.symbol}
            </strong>
          </div>
        ) : null}
        {blocksResubmit(progress) ? (
          <p className={styles.securityBlock} role="alert">
            Do not submit another claim. Resume verification of the existing transaction.
          </p>
        ) : null}
        {progress.stage === "succeeded" ? (
          <button className={styles.primaryButton} type="button" onClick={onClose}>
            Done
          </button>
        ) : (
          <button
            className={styles.primaryButton}
            type="button"
            disabled={
              busy ||
              error !== null ||
              gasCost === null ||
              reviewedEffect === null ||
              blocksResubmit(progress) ||
              claimPosition.claimableReward <= 0n
            }
            onClick={() => {
              if (reviewedEffect && gasCost !== null) {
                void onConfirm({ reviewedEffect, reviewedGasMax: gasCost });
              }
            }}
          >
            {isBusy(progress.stage) ? "Claim in progress…" : "Confirm reward claim"}
          </button>
        )}
      </footer>
    </AccessibleDialog>
  );
}

interface SettlementClaimDialogProps<WalletRequest> {
  request: SettlementRequest | null;
  position: PositionSnapshot;
  config: DeploymentConfig;
  gateway: PositionGateway<WalletRequest>;
  progress: TransactionProgress;
  onConfirm: (review: {
    request: SettlementRequest;
    reviewedEffect: Extract<ExpectedEffect, { kind: "request-claimed" }>;
    reviewedGasMax: bigint;
  }) => Promise<void>;
  onClose: () => void;
}

export function SettlementClaimDialog<WalletRequest>({
  request,
  position,
  config,
  gateway,
  progress,
  onConfirm,
  onClose,
}: SettlementClaimDialogProps<WalletRequest>) {
  const [gasCost, setGasCost] = useState<bigint | null>(null);
  const [reviewedEffect, setReviewedEffect] = useState<Extract<
    ExpectedEffect,
    { kind: "request-claimed" }
  > | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [simulating, setSimulating] = useState(true);
  const busy = simulating || isBusy(progress.stage);

  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    void gateway
      .simulateSettlementClaim(request, controller.signal)
      .then(async (simulation) => {
        validatePreparedCall({
          call: simulation.call,
          simulatedAt: simulation.simulatedAt,
          config,
          session: {
            status: "connected",
            account: position.account,
            chainId: config.chainId,
          },
          allowedTargets: config.vaultCallTargets,
          expectedAction:
            request.direction === "deposit"
              ? ["claimDeposit", "claimMint"]
              : ["claimWithdraw", "claimRedeem"],
          nativeGasBalance: position.nativeGasBalance,
        });
        validateContractCode(
          await gateway.getCode(simulation.call.to, controller.signal),
          "settlement claim target",
        );
        const effect = simulation.call.expectedEffect;
        const operationMatches =
          effect.kind === "request-claimed" &&
          ((request.direction === "deposit" &&
            ["deposit", "mint"].includes(effect.operation)) ||
            (request.direction === "redeem" &&
              ["withdraw", "redeem"].includes(effect.operation)));
        const fullPool =
          effect.kind === "request-claimed" &&
          (request.direction === "deposit"
            ? effect.assets === request.claimableAssets
            : effect.shares === request.claimableShares);
        if (
          effect.kind !== "request-claimed" ||
          effect.direction !== request.direction ||
          !operationMatches ||
          !fullPool ||
          !sameIdentity(effect.account, request.key.controller) ||
          !sameIdentity(effect.controller, request.key.controller) ||
          !sameIdentity(effect.receiver, request.key.controller) ||
          effect.assets <= 0n ||
          effect.shares <= 0n
        ) {
          throw previewMismatch("The simulated claim does not match this controller pool.");
        }
        if (simulation.call.gas.maxCost > position.nativeGasBalance) {
          throw new FlowError(
            "insufficient-hype",
            "simulation",
            `Add ${config.nativeTokenSymbol} to cover the displayed maximum gas.`,
            ["fund-hype", "retry-simulation"],
            true,
          );
        }
        setReviewedEffect(effect);
        setGasCost(simulation.call.gas.maxCost);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) {
          setError(normalizeFlowError(reason, "simulation").message);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSimulating(false);
      });
    return () => controller.abort();
  }, [config, gateway, position, request]);

  if (!request) return null;
  const amount =
    request.direction === "deposit"
      ? `${formatExactTokenAmount(request.claimableAssets, config.asset.decimals)} ${config.asset.symbol}`
      : `${formatExactTokenAmount(request.claimableShares, config.share.decimals)} ${config.share.symbol}`;

  return (
    <AccessibleDialog
      open
      title="Claim settled request"
      description="Review the controller-scoped claimable pool and exact simulated settlement before signing."
      busy={busy}
      preventClose={blocksClose(progress.stage)}
      onClose={onClose}
    >
      <div className={styles.dialogScroll}>
        <div className={styles.phaseTimeline} aria-label="Settlement phases">
          <span className={styles.phaseComplete}>Request confirmed</span>
          <span className={styles.phaseComplete}>Claimable</span>
          <span className={progress.stage === "succeeded" ? styles.phaseComplete : styles.phaseCurrent}>
            Claimed
          </span>
        </div>
        <dl className={styles.reviewRows}>
          <div>
            <dt>Tracking request ID</dt>
            <dd className={styles.mono}>{request.key.requestId.toString()}</dd>
          </div>
          <div>
            <dt>Claimable pool</dt>
            <dd>{amount}</dd>
          </div>
          <div>
            <dt>Controller</dt>
            <dd className={styles.mono}>{shortAddress(request.key.controller)}</dd>
          </div>
          <div>
            <dt>Settlement method</dt>
            <dd>{reviewedEffect ? settlementMethodLabel(reviewedEffect.operation) : "Simulating…"}</dd>
          </div>
          <div>
            <dt>Exact assets</dt>
            <dd>
              {reviewedEffect
                ? `${formatExactTokenAmount(reviewedEffect.assets, config.asset.decimals)} ${config.asset.symbol}`
                : "Simulating…"}
            </dd>
          </div>
          <div>
            <dt>Exact shares</dt>
            <dd>
              {reviewedEffect
                ? `${formatExactTokenAmount(reviewedEffect.shares, config.share.decimals)} ${config.share.symbol}`
                : "Simulating…"}
            </dd>
          </div>
          <div>
            <dt>Receiver</dt>
            <dd className={styles.mono}>
              {reviewedEffect ? shortAddress(reviewedEffect.receiver) : "Simulating…"}
            </dd>
          </div>
          <div>
            <dt>Vault event sender</dt>
            <dd className={styles.mono}>
              {reviewedEffect ? shortAddress(reviewedEffect.eventSender) : "Simulating…"}
            </dd>
          </div>
          <div>
            <dt>Expected maximum gas</dt>
            <dd>
              {simulating
                ? "Simulating…"
                : gasCost === null
                  ? "Unavailable"
                  : `${formatExactTokenAmount(gasCost, config.nativeTokenDecimals)} ${config.nativeTokenSymbol}`}
            </dd>
          </div>
          <div>
            <dt>Request transaction</dt>
            <dd>
              <a
                href={transactionExplorerUrl(config, request.sourceTransactionHash)}
                target="_blank"
                rel="noreferrer"
              >
                {shortAddress(request.sourceTransactionHash)} ↗
              </a>
            </dd>
          </div>
        </dl>
        {error ? (
          <p className={styles.inlineError} role="alert">
            {error}
          </p>
        ) : null}
        {progress.stage !== "idle" ? <ProgressPanel progress={progress} /> : null}
      </div>
      <footer className={styles.confirmationFooter}>
        <div className={styles.footerCriticalSummary}>
          <span>Controller-scoped claim</span>
          <strong>{amount}</strong>
        </div>
        {progress.stage !== "succeeded" ? (
          <label className={styles.riskConfirmation}>
            <input
              type="checkbox"
              checked={accepted}
              disabled={busy}
              onChange={(event) => setAccepted(event.target.checked)}
            />
            <span>
              I verified the tracking request, controller pool, exact assets and shares,
              receiver, settlement method, and gas estimate.
            </span>
          </label>
        ) : null}
        {blocksResubmit(progress) ? (
          <p className={styles.securityBlock} role="alert">
            Do not submit another claim. Resume verification of the existing transaction.
          </p>
        ) : null}
        <button
          className={styles.primaryButton}
          type="button"
          disabled={
            busy ||
            !accepted ||
            gasCost === null ||
            reviewedEffect === null ||
            error !== null ||
            blocksResubmit(progress)
          }
          onClick={
            progress.stage === "succeeded"
              ? onClose
              : () => {
                  if (reviewedEffect && gasCost !== null) {
                    void onConfirm({
                      request,
                      reviewedEffect,
                      reviewedGasMax: gasCost,
                    });
                  }
                }
          }
        >
          {progress.stage === "succeeded"
            ? "Done"
            : isBusy(progress.stage)
              ? "Claim in progress…"
              : "Confirm settlement claim"}
        </button>
      </footer>
    </AccessibleDialog>
  );
}

function isBusy(stage: TransactionProgress["stage"]): boolean {
  return !["idle", "failed", "request-recorded", "succeeded"].includes(stage);
}

function blocksClose(stage: TransactionProgress["stage"]): boolean {
  return [
    "validating",
    "approving",
    "simulating",
    "awaiting-signature",
  ].includes(stage);
}

function shortAddress(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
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

function sameIdentity(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function settlementMethodLabel(operation: string): string {
  return {
    deposit: "deposit assets (ERC-7540 claim)",
    mint: "mint shares (ERC-7540 claim)",
    withdraw: "withdraw assets (ERC-7540 claim)",
    redeem: "redeem shares (ERC-7540 claim)",
  }[operation] ?? operation;
}

function previewMismatch(message: string): FlowError {
  return new FlowError(
    "simulation-reverted",
    "simulation",
    message,
    ["refresh-quote", "contact-support"],
    false,
  );
}
