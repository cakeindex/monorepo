"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { RewardClaimDialog, SettlementClaimDialog } from "./ClaimDialogs";
import { formatCompactTokenAmount, formatOwnership, formatTokenAmount } from "./amounts";
import {
  TransactionCoordinator,
  type PendingSubmissionInput,
  type ReconciliationInput,
  type TransactionResult,
} from "./coordinator";
import { normalizeFlowError } from "./errors";
import type {
  CanonicalReceipt,
  DeploymentConfig,
  PositionGateway,
  PositionSnapshot,
  SettlementRequest,
  TransactionProgress,
  VaultCapabilities,
  WalletSession,
} from "./model";
import { createBrowserResumeStore, type ResumeStore } from "./resume-store";
import { TransactionHistory } from "./TransactionHistory";
import {
  transactionExplorerUrl,
  validateContractCode,
  validateDeploymentConfig,
  validatePosition,
  validateSettlementRequests,
  validateVerifiedDeployment,
} from "./validation";
import { VaultFlowDialog } from "./VaultFlowDialog";
import styles from "./position.module.css";

const IDLE_PROGRESS: TransactionProgress = {
  stage: "idle",
  message: "Ready for review.",
};

export interface PositionExperienceProps<WalletRequest> {
  config: DeploymentConfig;
  session: WalletSession;
  /** Supplied by the wallet/contract integration. It is not needed while disconnected. */
  gateway?: PositionGateway<WalletRequest>;
  onConnect?: () => void | Promise<void>;
  onSwitchChain?: (chainId: number) => void | Promise<void>;
  onPositionChange?: (position: PositionSnapshot) => void;
}

export interface PositionExperienceUnavailableProps {
  availability: "unavailable";
  title: string;
  detail: string;
}

export function PositionExperience<WalletRequest>(
  props:
    | PositionExperienceProps<WalletRequest>
    | PositionExperienceUnavailableProps,
) {
  if ("availability" in props) {
    return (
      <PositionFrame>
        <ConnectionIssue title={props.title} detail={props.detail} />
      </PositionFrame>
    );
  }

  return <AvailablePositionExperience {...props} />;
}

function AvailablePositionExperience<WalletRequest>({
  config,
  session,
  gateway,
  onConnect,
  onSwitchChain,
  onPositionChange,
}: PositionExperienceProps<WalletRequest>) {
  const [position, setPosition] = useState<PositionSnapshot | null>(null);
  const [capabilities, setCapabilities] = useState<VaultCapabilities | null>(null);
  const [requests, setRequests] = useState<readonly SettlementRequest[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshingRequests, setRefreshingRequests] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<
    "entry" | "exit" | "reward" | "settlement" | null
  >(null);
  const [selectedRequest, setSelectedRequest] = useState<SettlementRequest | null>(null);
  const [progress, setProgress] = useState<TransactionProgress>(IDLE_PROGRESS);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [toastVisible, setToastVisible] = useState(false);
  const [resumeRecords, setResumeRecords] = useState<readonly ReconciliationInput[]>([]);
  const [pendingSubmissions, setPendingSubmissions] = useState<
    readonly PendingSubmissionInput[]
  >([]);
  const [verifiedRequestHashes, setVerifiedRequestHashes] = useState<
    readonly string[]
  >([]);
  const [flowAccount, setFlowAccount] = useState<string | null>(null);
  const [verifiedCheckpointLabel, setVerifiedCheckpointLabel] = useState<string | null>(
    null,
  );
  const latestSessionRef = useRef(session);
  const activeFlow = useRef<AbortController | null>(null);

  const connected = session.status === "connected" ? session : null;
  const connectedAccount = connected?.account;
  const correctChain = connected?.chainId === config.chainId;
  const sessionIdentity =
    session.status === "connected"
      ? `${session.account.toLowerCase()}:${session.chainId}`
      : session.status;

  useLayoutEffect(() => {
    latestSessionRef.current = session;
  }, [session]);

  useLayoutEffect(() => {
    activeFlow.current?.abort();
    activeFlow.current = null;
  }, [gateway, sessionIdentity]);
  const resumeStore = useMemo<ResumeStore | null>(() => {
    if (!connectedAccount) return null;
    return createBrowserResumeStore(config, connectedAccount);
  }, [config, connectedAccount]);

  const updateProgress = useCallback(
    (next: TransactionProgress) => {
      setProgress((current) => {
        const hashBackedStage = [
          "submitted",
          "confirming",
          "verifying",
          "request-recorded",
          "succeeded",
          "failed",
        ].includes(next.stage);
        return {
          ...next,
          transactionHash: hashBackedStage
            ? (next.transactionHash ?? current.transactionHash)
            : next.transactionHash,
          replacements: hashBackedStage
            ? (next.replacements ?? current.replacements)
            : next.replacements,
        };
      });
      if (
        [
          "submitted",
          "confirming",
          "verifying",
          "request-recorded",
          "succeeded",
          "failed",
        ].includes(
          next.stage,
        )
      ) {
        setToastVisible(true);
      }
    },
    [setProgress, setToastVisible],
  );

  const getCoordinator = useCallback(() => {
    if (!gateway || !resumeStore) return null;
    return new TransactionCoordinator<WalletRequest>({
      config,
      gateway,
      getSession: () => latestSessionRef.current,
      onProgress: updateProgress,
      onSignaturePending: (input) => {
        resumeStore.savePending(input);
        setPendingSubmissions((current) =>
          mergePendingSubmissions(current, resumeStore.listPending(), [input]),
        );
      },
      onSignatureRejected: (callFingerprint) => {
        resumeStore.removePending(callFingerprint);
        setPendingSubmissions((current) =>
          current.filter((item) => item.callFingerprint !== callFingerprint),
        );
      },
      onBroadcast: (input) => {
        resumeStore.promote(input);
        setPendingSubmissions((current) =>
          current.filter(
            (item) => item.callFingerprint !== input.callFingerprint,
          ),
        );
        setResumeRecords((current) =>
          mergeResumeRecords(current, resumeStore.list(), [input]),
        );
      },
      onReplacement: (previousHash, input) => {
        resumeStore.replace(previousHash, input);
        setResumeRecords((current) =>
          mergeResumeRecords(
            current.filter((record) => record.hash !== previousHash),
            resumeStore.list(),
            [input],
          ),
        );
      },
      onFinalized: (receipt) => {
        resumeStore.remove(receipt.transactionHash);
        for (const replacement of receipt.replacements) {
          resumeStore.remove(replacement.previousHash);
          resumeStore.remove(replacement.transactionHash);
        }
        setResumeRecords((current) =>
          current.filter(
            (record) => !receiptHashes(receipt).has(record.hash.toLowerCase()),
          ),
        );
      },
    });
  }, [config, gateway, resumeStore, setResumeRecords, updateProgress]);

  const applyPosition = useCallback(
    (next: PositionSnapshot) => {
      setPosition(next);
      onPositionChange?.(next);
    },
    [onPositionChange, setPosition],
  );

  const loadDashboard = useCallback(
    async (signal?: AbortSignal) => {
      if (!gateway || !connected || connected.chainId !== config.chainId) return;
      await Promise.resolve();
      if (signal?.aborted) return;
      setLoading(true);
      setLoadError(null);
      try {
        const [
          nextPosition,
          nextCapabilities,
          nextRequests,
          deployment,
          vaultCode,
          rewardsCode,
        ] = await Promise.all([
          gateway.readPosition(connected.account, signal),
          gateway.getCapabilities(signal),
          gateway.readSettlementRequests(connected.account, signal),
          gateway.verifyDeployment(signal),
          gateway.getCode(config.vaultAddress, signal),
          gateway.getCode(config.rewardsAddress, signal),
        ]);
        validateDeploymentConfig(config);
        validateVerifiedDeployment(config, deployment);
        validateContractCode(vaultCode, "vault");
        validateContractCode(rewardsCode, "rewards contract");
        validatePosition(config, connected.account, nextPosition);
        validateSettlementRequests(nextRequests, config, connected.account);
        validateCapabilities(nextCapabilities);
        applyPosition(nextPosition);
        setCapabilities(nextCapabilities);
        setRequests(nextRequests);
        const stored = resumeStore?.list() ?? [];
        for (const record of stored) {
          if (
            record.expectedEffect.kind === "request-recorded" &&
            nextRequests.some(
              (request) => request.sourceTransactionHash === record.hash,
            )
          ) {
            resumeStore?.remove(record.hash);
          }
        }
        setResumeRecords((current) =>
          removeIndexedRequestRecords(
            mergeResumeRecords(current, resumeStore?.list() ?? []),
            nextRequests,
          ),
        );
      } catch (reason) {
        if (!signal?.aborted) {
          setLoadError(normalizeFlowError(reason, "validation").message);
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [
      applyPosition,
      config,
      connected,
      gateway,
      resumeStore,
      setCapabilities,
      setLoading,
      setLoadError,
      setRequests,
      setResumeRecords,
    ],
  );

  useEffect(() => {
    if (!connected || !correctChain || !gateway) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      gateway.readPosition(connected.account, signal),
      gateway.getCapabilities(signal),
      gateway.readSettlementRequests(connected.account, signal),
      gateway.verifyDeployment(signal),
      gateway.getCode(config.vaultAddress, signal),
      gateway.getCode(config.rewardsAddress, signal),
    ])
      .then(([
        nextPosition,
        nextCapabilities,
        nextRequests,
        deployment,
        vaultCode,
        rewardsCode,
      ]) => {
        if (signal.aborted) return;
        validateDeploymentConfig(config);
        validateVerifiedDeployment(config, deployment);
        validateContractCode(vaultCode, "vault");
        validateContractCode(rewardsCode, "rewards contract");
        validatePosition(config, connected.account, nextPosition);
        validateSettlementRequests(nextRequests, config, connected.account);
        validateCapabilities(nextCapabilities);
        applyPosition(nextPosition);
        setCapabilities(nextCapabilities);
        setRequests(nextRequests);
        setResumeRecords((current) =>
          mergeResumeRecords(current, resumeStore?.list() ?? []),
        );
        setLoadError(null);
      })
      .catch((reason: unknown) => {
        if (!signal.aborted) {
          setLoadError(normalizeFlowError(reason, "validation").message);
        }
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [
    applyPosition,
    config,
    connected,
    correctChain,
    gateway,
    resumeStore,
    setCapabilities,
    setLoading,
    setLoadError,
    setRequests,
    setResumeRecords,
  ]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        setResumeRecords(resumeStore?.list() ?? []);
        setPendingSubmissions(resumeStore?.listPending() ?? []);
        setVerifiedRequestHashes([]);
      }
    });
    return () => {
      active = false;
    };
  }, [resumeStore, setResumeRecords]);

  const refreshAfterTransaction = useCallback(
    async (result: TransactionResult) => {
      if (!gateway || !connected) return;
      const refreshIssues: string[] = [];
      const evidence = result.verification.evidence;
      if (evidence.kind === "request") {
        setVerifiedRequestHashes((current) => [
          ...new Set([
            ...current,
            ...receiptHashes(result.receipt),
          ]),
        ]);
      }
      let latestPosition =
        evidence.kind === "position" ||
        evidence.kind === "settlement" ||
        evidence.kind === "reward"
          ? evidence.position
          : undefined;
      if (!latestPosition) {
        try {
          latestPosition = await gateway.readPosition(connected.account);
          validatePosition(config, connected.account, latestPosition);
        } catch {
          refreshIssues.push("position balances");
        }
      }
      if (latestPosition) applyPosition(latestPosition);
      if (evidence.kind === "reward") {
        setVerifiedCheckpointLabel(evidence.checkpoint.label);
      }

      let indexedRequests: readonly SettlementRequest[] = [];
      try {
        indexedRequests = await gateway.readSettlementRequests(connected.account);
        validateSettlementRequests(indexedRequests, config, connected.account);
      } catch {
        refreshIssues.push("settlement index");
      }
      const verifiedRequest =
        evidence.kind === "request"
          ? evidence.request
          : evidence.kind === "settlement"
            ? evidence.request
            : null;
      const mergedRequests = verifiedRequest
        ? mergeRequests(indexedRequests, [verifiedRequest])
        : indexedRequests;
      setRequests(mergedRequests);

      if (
        verifiedRequest &&
        indexedRequests.some(
          (request) =>
            request.sourceTransactionHash ===
            verifiedRequest.sourceTransactionHash,
        )
      ) {
        removeReceiptRecords(resumeStore, result.receipt);
        setResumeRecords((current) =>
          current.filter(
            (record) =>
              !receiptHashes(result.receipt).has(record.hash.toLowerCase()),
          ),
        );
      }
      setHistoryRefreshKey((value) => value + 1);
      setLoadError(
        refreshIssues.length > 0
          ? `Transaction verified, but fresh ${refreshIssues.join(" and ")} data is temporarily unavailable. Refresh before starting another transaction.`
          : null,
      );
    },
    [
      applyPosition,
      config,
      connected,
      gateway,
      resumeStore,
      setHistoryRefreshKey,
      setLoadError,
      setRequests,
      setResumeRecords,
      setVerifiedCheckpointLabel,
    ],
  );

  async function refreshRequests() {
    if (!gateway || !connected) return;
    setRefreshingRequests(true);
    try {
      const nextRequests = await gateway.readSettlementRequests(connected.account);
      validateSettlementRequests(nextRequests, config, connected.account);
      setRequests(nextRequests);
      const indexedHashes = new Set(
        nextRequests.map((request) => request.sourceTransactionHash.toLowerCase()),
      );
      for (const record of resumeStore?.list() ?? []) {
        if (
          record.expectedEffect.kind === "request-recorded" &&
          indexedHashes.has(record.hash.toLowerCase())
        ) {
          resumeStore?.remove(record.hash);
        }
      }
      setResumeRecords((current) =>
        removeIndexedRequestRecords(current, nextRequests),
      );
      setVerifiedRequestHashes((current) =>
        current.filter((hash) => !indexedHashes.has(hash)),
      );
    } catch (reason) {
      updateProgress({
        stage: "failed",
        message: normalizeFlowError(reason, "validation").message,
        error: normalizeFlowError(reason, "validation"),
      });
    } finally {
      setRefreshingRequests(false);
    }
  }

  const verifiedRequestSet = new Set(verifiedRequestHashes);
  const blockingResumeRecords = resumeRecords.filter(
    (record) =>
      record.expectedEffect.kind !== "request-recorded" ||
      !verifiedRequestSet.has(record.hash.toLowerCase()),
  );
  const transactionsBlocked =
    pendingSubmissions.length > 0 || blockingResumeRecords.length > 0;

  async function resumeTransaction(input: ReconciliationInput) {
    const coordinator = getCoordinator();
    if (!coordinator) return;
    setFlowAccount(connected?.account.toLowerCase() ?? null);
    setProgress(IDLE_PROGRESS);
    const controller = new AbortController();
    activeFlow.current?.abort();
    activeFlow.current = controller;
    try {
      const result = await coordinator.reconcile(input, controller.signal);
      await refreshAfterTransaction(result);
    } catch {
      // The coordinator emits a recoverable, user-facing state and preserves the hash.
    } finally {
      if (activeFlow.current === controller) activeFlow.current = null;
    }
  }

  const openFlow = useCallback(
    (next: "entry" | "exit" | "reward") => {
      if (transactionsBlocked) return;
      setProgress(IDLE_PROGRESS);
      setToastVisible(false);
      if (next === "reward") setVerifiedCheckpointLabel(null);
      setFlowAccount(
        session.status === "connected" ? session.account.toLowerCase() : null,
      );
      setDialog(next);
    },
    [
      transactionsBlocked,
      session,
      setDialog,
      setFlowAccount,
      setProgress,
      setToastVisible,
      setVerifiedCheckpointLabel,
    ],
  );

  const closeDialog = useCallback(() => {
    activeFlow.current?.abort();
    activeFlow.current = null;
    setDialog(null);
    setSelectedRequest(null);
  }, [setDialog, setSelectedRequest]);

  if (!connected) {
    return (
      <PositionFrame>
        <DisconnectedPanel
          status={session.status === "connecting" ? "connecting" : "disconnected"}
          onConnect={onConnect}
        />
      </PositionFrame>
    );
  }

  if (!correctChain) {
    return (
      <PositionFrame>
        <ConnectionIssue
          title="Switch network to continue"
          detail={`Your wallet is connected to chain ${connected.chainId}. CAKE transactions are configured for ${config.chainName} (${config.chainId}).`}
          actionLabel={`Switch to ${config.chainName}`}
          onAction={onSwitchChain ? () => onSwitchChain(config.chainId) : undefined}
        />
      </PositionFrame>
    );
  }

  if (!gateway) {
    return (
      <PositionFrame>
        <ConnectionIssue
          title="Position connection unavailable"
          detail="The wallet is connected, but the contract and indexed-data adapter has not been provided."
        />
      </PositionFrame>
    );
  }

  const currentPosition =
    position &&
    position.deploymentId === config.id &&
    position.account.toLowerCase() === connected.account.toLowerCase()
      ? position
      : null;
  const currentRequests = requests.filter(
    (request) =>
      request.key.chainId === config.chainId &&
      request.key.vault.toLowerCase() === config.vaultAddress.toLowerCase() &&
      request.key.controller.toLowerCase() === connected.account.toLowerCase(),
  );
  const currentDialog =
    flowAccount === connected.account.toLowerCase() ? dialog : null;

  return (
    <PositionFrame>
      <div className={styles.positionHeader}>
        <div>
          <p className={styles.kicker}>Your vault position</p>
          <h1>CAKE position</h1>
          <span className={styles.accountLine}>
            <span className={styles.statusDot} aria-hidden="true" />
            {shortAddress(connected.account)} on {config.chainName}
          </span>
        </div>
        <button
          type="button"
          className={styles.tertiaryButton}
          onClick={() => void loadDashboard()}
          disabled={loading}
        >
          {loading ? "Refreshing…" : "Refresh position"}
        </button>
      </div>

      {loadError ? (
        <div className={styles.connectionError} role="alert">
          <div>
            <strong>Position data could not be refreshed</strong>
            <span>{loadError}</span>
          </div>
          <button type="button" onClick={() => void loadDashboard()}>
            Retry
          </button>
        </div>
      ) : null}

      {pendingSubmissions.length > 0 ? (
        <section className={styles.resumeBanner} aria-labelledby="wallet-result-title">
          <div>
            <strong id="wallet-result-title">Wallet submission result is unknown</strong>
            <span>
              No transaction hash was returned. Check wallet activity before allowing
              another signature for this action.
            </span>
          </div>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => {
              const pending = pendingSubmissions[0];
              resumeStore?.removePending(pending.callFingerprint);
              setPendingSubmissions((current) =>
                current.filter(
                  (item) => item.callFingerprint !== pending.callFingerprint,
                ),
              );
              setProgress(IDLE_PROGRESS);
              setToastVisible(false);
            }}
            disabled={isProgressBusy(progress)}
          >
            I checked wallet activity
          </button>
        </section>
      ) : null}

      {resumeRecords.length > 0 ? (
        <section className={styles.resumeBanner} aria-labelledby="resume-title">
          <div>
            <strong id="resume-title">
              {blockingResumeRecords.length > 0
                ? `${blockingResumeRecords.length} transaction${blockingResumeRecords.length === 1 ? "" : "s"} need status reconciliation`
                : "Verified request is waiting for index synchronization"}
            </strong>
            <span>
              {blockingResumeRecords.length > 0
                ? "Resume from the existing hash. CAKE will not submit a duplicate transaction."
                : "The request is confirmed on-chain; other actions remain available while indexed status catches up."}
            </span>
          </div>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() =>
              void (blockingResumeRecords[0]
                ? resumeTransaction(blockingResumeRecords[0])
                : refreshRequests())
            }
            disabled={isProgressBusy(progress)}
          >
            {blockingResumeRecords.length > 0 ? "Resume status" : "Check indexed status"}
          </button>
        </section>
      ) : null}

      {!currentPosition && !loadError ? (
        <PositionSkeleton />
      ) : currentPosition && capabilities ? (
        <>
          <section className={styles.positionGrid} aria-label="Position balances">
            <Metric
              label={`${config.share.symbol} balance`}
              value={formatTokenAmount(currentPosition.cakeBalance, config.share.decimals)}
              suffix={config.share.symbol}
              detail={`At block #${currentPosition.observedAt.number}`}
            />
            <Metric
              label="Estimated asset value"
              value={`≈ ${formatTokenAmount(currentPosition.cakeAssetValue, config.asset.decimals)}`}
              suffix={config.asset.symbol}
              detail="Average conversion estimate, not redeem proceeds"
            />
            <Metric
              label="Vault ownership"
              value={formatOwnership(currentPosition.cakeBalance, currentPosition.totalCakeSupply)}
              detail={`Supply ${formatCompactTokenAmount(currentPosition.totalCakeSupply, config.share.decimals)} ${config.share.symbol}`}
            />
            <Metric
              label={`Wallet ${config.asset.symbol}`}
              value={formatTokenAmount(currentPosition.walletAssetBalance, config.asset.decimals)}
              suffix={config.asset.symbol}
              detail="Available for deposits and minting"
            />
          </section>

          <div className={styles.primaryActions}>
            <button
              className={styles.primaryButton}
              type="button"
              onClick={() => openFlow("entry")}
              disabled={
                transactionsBlocked ||
                capabilityActions(capabilities, "entry").length === 0
              }
            >
              Deposit or mint
            </button>
            <button
              className={styles.secondaryButton}
              type="button"
              onClick={() => openFlow("exit")}
              disabled={
                transactionsBlocked ||
                currentPosition.cakeBalance === 0n ||
                capabilityActions(capabilities, "exit").length === 0
              }
            >
              Withdraw or redeem
            </button>
          </div>

          <section className={styles.rewardCard} aria-labelledby="reward-title">
            <div className={styles.rewardIdentity}>
              <span className={styles.rewardMark} aria-hidden="true">◆</span>
              <div>
                <p className={styles.kicker}>Separately claimable</p>
                <h2 id="reward-title">Protocol rewards</h2>
                <span>Checkpoint: {currentPosition.rewardCheckpoint.label}</span>
              </div>
            </div>
            <div className={styles.rewardBalance}>
              <strong>
                {formatTokenAmount(currentPosition.claimableReward, config.reward.decimals)}
              </strong>
              <span>{config.reward.symbol}</span>
            </div>
            <button
              className={styles.secondaryButton}
              type="button"
              disabled={
                transactionsBlocked || currentPosition.claimableReward === 0n
              }
              onClick={() => openFlow("reward")}
            >
              Claim reward
            </button>
          </section>

          <SettlementRequests
            requests={currentRequests}
            config={config}
            refreshing={refreshingRequests}
            onRefresh={() => void refreshRequests()}
            onClaim={(request) => {
              setProgress(IDLE_PROGRESS);
              setFlowAccount(connected.account.toLowerCase());
              setSelectedRequest(request);
              setDialog("settlement");
            }}
            asynchronous={
              capabilities.entry.mode === "erc7540" || capabilities.exit.mode === "erc7540"
            }
            transactionsBlocked={transactionsBlocked}
          />

          <TransactionHistory
            key={`${config.id}:${connected.account.toLowerCase()}`}
            account={connected.account}
            config={config}
            gateway={gateway}
            refreshKey={historyRefreshKey}
          />

          {currentDialog === "entry" || currentDialog === "exit" ? (
            <VaultFlowDialog
              open
              group={currentDialog}
              config={config}
              account={connected.account}
              gateway={gateway}
              position={currentPosition}
              capabilities={capabilities}
              progress={progress}
              onPositionRead={applyPosition}
              onResetProgress={() => setProgress(IDLE_PROGRESS)}
              onConfirm={async (input) => {
                const coordinator = getCoordinator();
                if (!coordinator) return;
                const controller = new AbortController();
                activeFlow.current?.abort();
                activeFlow.current = controller;
                try {
                  const result = await coordinator.executeVaultAction({
                    ...input,
                    signal: controller.signal,
                  });
                  await refreshAfterTransaction(result);
                } catch {
                  // Progress contains the normalized recovery state.
                } finally {
                  if (activeFlow.current === controller) activeFlow.current = null;
                }
              }}
              onClose={closeDialog}
            />
          ) : null}

          {currentDialog === "reward" ? (
            <RewardClaimDialog
              open
              config={config}
              gateway={gateway}
              position={currentPosition}
              verifiedCheckpointLabel={verifiedCheckpointLabel}
              progress={progress}
              onConfirm={async (review) => {
                const coordinator = getCoordinator();
                if (!coordinator) return;
                const controller = new AbortController();
                activeFlow.current?.abort();
                activeFlow.current = controller;
                try {
                  const result = await coordinator.executeRewardClaim({
                    position: currentPosition,
                    ...review,
                    signal: controller.signal,
                  });
                  await refreshAfterTransaction(result);
                } catch {
                  // Progress contains the normalized recovery state.
                } finally {
                  if (activeFlow.current === controller) activeFlow.current = null;
                }
              }}
              onClose={closeDialog}
            />
          ) : null}

          {currentDialog === "settlement" ? (
            <SettlementClaimDialog
              key={selectedRequest ? requestKey(selectedRequest) : "no-request"}
              request={selectedRequest}
              position={currentPosition}
              config={config}
              gateway={gateway}
              progress={progress}
              onConfirm={async (review) => {
                const coordinator = getCoordinator();
                if (!coordinator) return;
                const controller = new AbortController();
                activeFlow.current?.abort();
                activeFlow.current = controller;
                try {
                  const result = await coordinator.executeSettlementClaim({
                    position: currentPosition,
                    ...review,
                    signal: controller.signal,
                  });
                  await refreshAfterTransaction(result);
                } catch {
                  // Progress contains the normalized recovery state.
                } finally {
                  if (activeFlow.current === controller) activeFlow.current = null;
                }
              }}
              onClose={closeDialog}
            />
          ) : null}
        </>
      ) : null}

      {toastVisible &&
      progress.stage !== "idle" &&
      flowAccount === connected.account.toLowerCase() ? (
        <TransactionToast
          progress={progress}
          config={config}
          onClose={() => setToastVisible(false)}
        />
      ) : null}
    </PositionFrame>
  );

}

function PositionFrame({ children }: { children: React.ReactNode }) {
  return <section className={styles.experience}>{children}</section>;
}

function DisconnectedPanel({
  status,
  onConnect,
}: {
  status: "disconnected" | "connecting";
  onConnect?: () => void | Promise<void>;
}) {
  return (
    <div className={styles.disconnectedPanel}>
      <span className={styles.cakeMark} aria-hidden="true">C</span>
      <p className={styles.kicker}>Private wallet view</p>
      <h1>Your CAKE position, in one place.</h1>
      <p>
        Connect a wallet to see shares, estimated asset value, ownership, available assets,
        separately claimable rewards, pending settlements, and indexed history.
      </p>
      <button
        className={styles.primaryButton}
        type="button"
        onClick={() => void onConnect?.()}
        disabled={!onConnect || status === "connecting"}
      >
        {status === "connecting" ? "Connecting…" : "Connect wallet"}
      </button>
    </div>
  );
}

function ConnectionIssue({
  title,
  detail,
  actionLabel,
  onAction,
}: {
  title: string;
  detail: string;
  actionLabel?: string;
  onAction?: () => void | Promise<void>;
}) {
  return (
    <div className={styles.connectionIssue} role="alert">
      <span aria-hidden="true">!</span>
      <div>
        <h2>{title}</h2>
        <p>{detail}</p>
      </div>
      {actionLabel && onAction ? (
        <button className={styles.primaryButton} type="button" onClick={() => void onAction()}>
          {actionLabel}
        </button>
      ) : null}
    </div>
  );
}

function Metric({
  label,
  value,
  suffix,
  detail,
}: {
  label: string;
  value: string;
  suffix?: string;
  detail: string;
}) {
  return (
    <article className={styles.metricCard}>
      <span>{label}</span>
      <strong>
        {value} {suffix ? <small>{suffix}</small> : null}
      </strong>
      <p>{detail}</p>
    </article>
  );
}

function SettlementRequests({
  requests,
  config,
  refreshing,
  onRefresh,
  onClaim,
  asynchronous,
  transactionsBlocked,
}: {
  requests: readonly SettlementRequest[];
  config: DeploymentConfig;
  refreshing: boolean;
  onRefresh: () => void;
  onClaim: (request: SettlementRequest) => void;
  asynchronous: boolean;
  transactionsBlocked: boolean;
}) {
  if (!asynchronous && requests.length === 0) return null;
  return (
    <section className={styles.requestsCard} aria-labelledby="settlement-title">
      <div className={styles.sectionHeader}>
        <div>
          <p className={styles.kicker}>Resumable lifecycle</p>
          <h2 id="settlement-title">Settlement requests</h2>
        </div>
        <button className={styles.tertiaryButton} type="button" onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "Checking…" : "Check status"}
        </button>
      </div>
      {requests.length === 0 ? (
        <div className={styles.emptyRequest}>
          <span aria-hidden="true">○</span>
          <p>No pending or claimable requests.</p>
        </div>
      ) : (
        <ul className={styles.requestList}>
          {requests.map((request) => {
            const claimable =
              request.direction === "deposit"
                ? request.claimableAssets > 0n
                : request.claimableShares > 0n;
            const pending =
              request.direction === "deposit"
                ? request.pendingAssets
                : request.pendingShares;
            const claimableAmount =
              request.direction === "deposit"
                ? request.claimableAssets
                : request.claimableShares;
            const token = request.direction === "deposit" ? config.asset : config.share;
            return (
              <li key={requestKey(request)}>
                <div className={styles.requestStatus}>
                  <span className={claimable ? styles.claimableDot : styles.pendingDot} />
                  <div>
                    <strong>{claimable ? "Ready to claim" : "Settlement pending"}</strong>
                    <span>
                      Request {request.key.requestId.toString()}
                      {request.key.requestId === 0n ? " · pooled by controller" : ""}
                    </span>
                  </div>
                </div>
                <dl>
                  <div>
                    <dt>Pending</dt>
                    <dd>{formatTokenAmount(pending, token.decimals)} {token.symbol}</dd>
                  </div>
                  <div>
                    <dt>Claimable</dt>
                    <dd>{formatTokenAmount(claimableAmount, token.decimals)} {token.symbol}</dd>
                  </div>
                </dl>
                <button
                  className={styles.secondaryButton}
                  type="button"
                  disabled={!claimable || transactionsBlocked}
                  onClick={() => onClaim(request)}
                >
                  {transactionsBlocked
                    ? "Reconcile transaction first"
                    : claimable
                      ? "Review claim"
                      : "Not claimable yet"}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function TransactionToast({
  progress,
  config,
  onClose,
}: {
  progress: TransactionProgress;
  config: DeploymentConfig;
  onClose: () => void;
}) {
  const success = progress.stage === "succeeded";
  const failed = progress.stage === "failed";
  const explorer = progress.transactionHash
    ? transactionExplorerUrl(config, progress.transactionHash)
    : "";
  return (
    <aside
      className={`${styles.toast} ${success ? styles.toastSuccess : ""} ${failed ? styles.toastError : ""}`}
      aria-live={failed ? "assertive" : "polite"}
      aria-atomic="true"
    >
      <span className={styles.toastIcon} aria-hidden="true">
        {success ? "✓" : failed ? "!" : "◌"}
      </span>
      <div>
        <strong>{toastTitle(progress.stage)}</strong>
        <span>{progress.message}</span>
        {explorer ? (
          <a href={explorer} target="_blank" rel="noreferrer">
            View current transaction ↗
          </a>
        ) : null}
      </div>
      <button type="button" aria-label="Dismiss transaction update" onClick={onClose}>
        ×
      </button>
    </aside>
  );
}

function PositionSkeleton() {
  return (
    <div className={styles.positionSkeleton} aria-label="Loading position">
      <span />
      <span />
      <span />
      <span />
    </div>
  );
}

function validateCapabilities(capabilities: VaultCapabilities): void {
  if (
    (capabilities.entry.mode === "erc7540" &&
      (capabilities.entry.direction !== "deposit" ||
        capabilities.entry.interfaceId !== "0xce3bbe50")) ||
    (capabilities.exit.mode === "erc7540" &&
      (capabilities.exit.direction !== "redeem" ||
        capabilities.exit.interfaceId !== "0x620ee8e4"))
  ) {
    throw new Error("Vault capability direction or interface ID does not match ERC-7540.");
  }
  if (
    (capabilities.entry.mode === "atomic" &&
      (new Set(capabilities.entry.supportedActions).size !==
        capabilities.entry.supportedActions.length ||
        capabilities.entry.supportedActions.some(
          (action) => action !== "deposit" && action !== "mint",
        ))) ||
    (capabilities.exit.mode === "atomic" &&
      (new Set(capabilities.exit.supportedActions).size !==
        capabilities.exit.supportedActions.length ||
        capabilities.exit.supportedActions.some(
          (action) => action !== "withdraw" && action !== "redeem",
        )))
  ) {
    throw new Error("Vault atomic capabilities contain an invalid or duplicate action.");
  }
}

function capabilityActions(
  capabilities: VaultCapabilities,
  group: "entry" | "exit",
): readonly string[] {
  const capability = group === "entry" ? capabilities.entry : capabilities.exit;
  if (capability.mode === "erc7540") return [capability.direction];
  const expected = group === "entry" ? ["deposit", "mint"] : ["withdraw", "redeem"];
  return capability.supportedActions.filter((action) => expected.includes(action));
}

function requestKey(request: SettlementRequest): string {
  return `${request.key.chainId}:${request.key.vault.toLowerCase()}:${request.key.controller.toLowerCase()}:${request.key.requestId}:${request.direction}`;
}

function mergeRequests(
  primary: readonly SettlementRequest[],
  additional: readonly SettlementRequest[],
): readonly SettlementRequest[] {
  return [
    ...new Map(
      [...additional, ...primary].map((request) => [requestKey(request), request]),
    ).values(),
  ];
}

function removeReceiptRecords(
  store: ResumeStore | null,
  receipt: CanonicalReceipt,
): void {
  if (!store) return;
  store.remove(receipt.transactionHash);
  for (const replacement of receipt.replacements) {
    store.remove(replacement.previousHash);
    store.remove(replacement.transactionHash);
  }
}

function mergeResumeRecords(
  ...groups: readonly (readonly ReconciliationInput[])[]
): readonly ReconciliationInput[] {
  return [
    ...new Map(
      groups.flat().map((record) => [record.hash.toLowerCase(), record]),
    ).values(),
  ];
}

function mergePendingSubmissions(
  ...groups: readonly (readonly PendingSubmissionInput[])[]
): readonly PendingSubmissionInput[] {
  return [
    ...new Map(
      groups
        .flat()
        .map((item) => [item.callFingerprint.toLowerCase(), item]),
    ).values(),
  ];
}

function removeIndexedRequestRecords(
  records: readonly ReconciliationInput[],
  requests: readonly SettlementRequest[],
): readonly ReconciliationInput[] {
  const indexedHashes = new Set(
    requests.map((request) => request.sourceTransactionHash.toLowerCase()),
  );
  return records.filter(
    (record) =>
      record.expectedEffect.kind !== "request-recorded" ||
      !indexedHashes.has(record.hash.toLowerCase()),
  );
}

function receiptHashes(receipt: CanonicalReceipt): ReadonlySet<string> {
  return new Set([
    receipt.transactionHash,
    ...receipt.replacements.flatMap((replacement) => [
      replacement.previousHash,
      replacement.transactionHash,
    ]),
  ].map((hash) => hash.toLowerCase()));
}

function shortAddress(value: string): string {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

function isProgressBusy(progress: TransactionProgress): boolean {
  return !["idle", "failed", "request-recorded", "succeeded"].includes(
    progress.stage,
  );
}

function toastTitle(stage: TransactionProgress["stage"]): string {
  if (stage === "succeeded") return "Verified complete";
  if (stage === "request-recorded") return "Request confirmed · settlement pending";
  if (stage === "failed") return "Transaction needs attention";
  if (stage === "verifying") return "Receipt confirmed · protocol processing";
  if (stage === "confirming") return "Transaction confirming";
  return "Transaction submitted";
}
