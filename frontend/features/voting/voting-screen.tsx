"use client";

import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { assertVotingUniverse, PREVIEW_UNIVERSE } from "./catalog";
import {
  formatBias,
  formatParticipation,
  formatShares,
  formatUtc,
  formatUsdMicros,
  pluralize,
  shortenAddress,
} from "./format";
import {
  addBiasBps,
  applyAssetSignalToLayer,
  buildVoteOperations,
  draftFromSnapshot,
  filterAssets,
  getVoteFlowKind,
  isBallotActive,
  neutralizeDraft,
  operationKey,
  operationLabel,
  projectAllLayerAggregates,
  projectLayerAggregate,
  reviewContextFromSnapshot,
  withdrawDraft,
} from "./model";
import { createPreviewVotingGateway } from "./preview-gateway";
import {
  BIAS_MAX_BPS,
  BIAS_MIN_BPS,
  BIAS_STEP_BPS,
  type AssetDefinition,
  type BiasBps,
  type LayerDefinition,
  type LayerId,
  type ReviewContext,
  type SimulatedVoteOperation,
  type VoteDraft,
  type VoteOperation,
  type VoteReceipt,
  type VotingGateway,
  VotingGatewayError,
  type VotingSnapshot,
  type VotingUniverse,
} from "./types";
import styles from "./voting.module.css";

type EditorMode = "simple" | "advanced";

type FlowState =
  | { status: "idle" }
  | { status: "simulating" }
  | { status: "ready"; simulations: SimulatedVoteOperation[] }
  | {
      status: "submitting";
      simulations: SimulatedVoteOperation[];
      completed: number;
      receipts: VoteReceipt[];
    }
  | { status: "complete"; receipts: VoteReceipt[] }
  | {
      status: "error";
      message: string;
      code?: string;
      simulations: SimulatedVoteOperation[];
      receipts: VoteReceipt[];
    };

const flowIsBusy = (flow: FlowState) =>
  flow.status === "simulating" || flow.status === "submitting";

const snapshotGuard = (snapshot: VotingSnapshot, universe: VotingUniverse) =>
  [
    snapshot.chainId,
    snapshot.account?.address ?? "read-only",
    snapshot.epoch.id.toString(),
    snapshot.epoch.phase,
    snapshot.epoch.checkpointBlock.toString(),
    snapshot.account?.checkpointedPowerShares.toString() ?? "0",
    snapshot.account?.liveShareBalance.toString() ?? "0",
    snapshot.account?.shareDecimals.toString() ?? "0",
    ...universe.layers.map(({ id }) => {
      const vote = snapshot.layerVotes[id];
      return `${id}:${vote.active ? vote.biasBps : "abstain"}`;
    }),
    ...universe.assets.map(({ id }) => {
      const vote = snapshot.assetVotes[id];
      return `${id}:${vote?.active ? vote.biasBps : "abstain"}`;
    }),
  ].join("|");

const draftAnchor = (snapshot: VotingSnapshot, universe: VotingUniverse) =>
  `${universe.registryVersion}|${snapshotGuard(snapshot, universe)}`;

const valueFromOperation = (operation: VoteOperation): BiasBps | null =>
  operation.kind === "cast-layer" || operation.kind === "cast-asset"
    ? operation.biasBps
    : null;

const currentValueForOperation = (
  operation: VoteOperation,
  snapshot: VotingSnapshot,
): BiasBps | null => {
  if (operation.kind === "cast-layer" || operation.kind === "abstain-layer") {
    const ballot = snapshot.layerVotes[operation.layerId];
    return ballot.active ? ballot.biasBps : null;
  }
  const ballot = snapshot.assetVotes[operation.assetId];
  return ballot?.active ? ballot.biasBps : null;
};

const displayBallot = (value: BiasBps | null) =>
  value === null ? "Not participating" : formatBias(value);

export interface VotingScreenProps {
  /** Canonical epoch registry supplied by the on-chain data adapter. */
  universe?: VotingUniverse;
  /** Client-side adapter that owns reads, simulations, guarded sends, and event refreshes. */
  gateway?: VotingGateway;
  /** Opens the product wallet flow when a read-only visitor elects to review a draft. */
  onRequestWallet?: () => void;
  /** Chain identity used by the non-broadcast preview adapter. */
  previewChainId?: 998 | 999;
}

export function VotingScreen({
  universe = PREVIEW_UNIVERSE,
  gateway: suppliedGateway,
  onRequestWallet,
  previewChainId = 999,
}: VotingScreenProps = {}) {
  assertVotingUniverse(universe);
  const [previewGateway] = useState(() =>
    createPreviewVotingGateway(previewChainId),
  );
  const gateway = suppliedGateway ?? previewGateway;
  const isPreview = suppliedGateway === undefined;
  const snapshot = useSyncExternalStore(
    gateway.subscribe,
    gateway.getSnapshot,
    gateway.getServerSnapshot,
  );
  const [draft, setDraft] = useState<VoteDraft>(() =>
    draftFromSnapshot(gateway.getSnapshot(), universe),
  );
  const [draftAnchorValue, setDraftAnchorValue] = useState(() =>
    draftAnchor(gateway.getSnapshot(), universe),
  );
  const [mode, setMode] = useState<EditorMode>("simple");
  const [controlsVisible, setControlsVisible] = useState(true);
  const [reviewSnapshot, setReviewSnapshot] = useState<VotingSnapshot | null>(
    null,
  );
  const [reviewContext, setReviewContext] = useState<ReviewContext | null>(
    null,
  );
  const [reviewOperations, setReviewOperations] = useState<VoteOperation[]>([]);
  const [flow, setFlow] = useState<FlowState>({ status: "idle" });
  const [notice, setNotice] = useState<string | null>(null);
  const reviewHeadingRef = useRef<HTMLHeadingElement>(null);
  const reviewTriggerRef = useRef<HTMLButtonElement>(null);
  const submissionLockRef = useRef(false);

  const operations = useMemo(
    () => buildVoteOperations(snapshot, draft, universe),
    [snapshot, draft, universe],
  );
  const projected = useMemo(
    () => projectAllLayerAggregates(snapshot, draft, universe),
    [snapshot, draft, universe],
  );
  const flowKind = getVoteFlowKind(snapshot, draft, operations);
  const hasVotingPower = (snapshot.account?.checkpointedPowerShares ?? 0n) > 0n;
  const editorContextChanged =
    draftAnchorValue !== draftAnchor(snapshot, universe);
  const inReview = reviewSnapshot !== null && reviewContext !== null;
  const reviewIsStale = Boolean(
    reviewSnapshot &&
    flow.status !== "submitting" &&
    flow.status !== "complete" &&
    snapshotGuard(reviewSnapshot, universe) !==
      snapshotGuard(snapshot, universe),
  );

  useEffect(() => {
    if (inReview) reviewHeadingRef.current?.focus();
  }, [inReview]);

  const setLayerBias = (layerId: LayerId, value: BiasBps | null) => {
    setDraft((current) => ({
      ...current,
      layers: { ...current.layers, [layerId]: value },
    }));
    setNotice(null);
  };

  const openReview = () => {
    if (
      !snapshot.account ||
      !hasVotingPower ||
      editorContextChanged ||
      snapshot.epoch.phase !== "voting"
    )
      return;
    const nextOperations = buildVoteOperations(snapshot, draft, universe);
    if (nextOperations.length === 0) return;
    setReviewSnapshot(snapshot);
    setReviewContext(reviewContextFromSnapshot(snapshot));
    setReviewOperations(nextOperations);
    setFlow({ status: "idle" });
    setNotice(null);
  };

  const closeReview = () => {
    if (flowIsBusy(flow)) return;
    if (flow.status === "complete") {
      setDraft(draftFromSnapshot(snapshot, universe));
      setDraftAnchorValue(draftAnchor(snapshot, universe));
    }
    setReviewSnapshot(null);
    setReviewContext(null);
    setReviewOperations([]);
    setFlow({ status: "idle" });
    window.requestAnimationFrame(() => reviewTriggerRef.current?.focus());
  };

  const hideVotingControls = () => {
    if (flowIsBusy(flow)) return;
    setControlsVisible(false);
    setReviewSnapshot(null);
    setReviewContext(null);
    setReviewOperations([]);
    setFlow({ status: "idle" });
  };

  const refreshReview = () => {
    if (!snapshot.account || snapshot.epoch.phase !== "voting") {
      setReviewSnapshot(null);
      setReviewContext(null);
      setReviewOperations([]);
      setDraftAnchorValue(draftAnchor(snapshot, universe));
      setFlow({ status: "idle" });
      setNotice(
        snapshot.account
          ? `${epochStatusLabel(snapshot.epoch.phase)}. Draft preserved; submission is unavailable.`
          : "Wallet disconnected. Draft preserved in read-only mode.",
      );
      return;
    }
    const nextOperations = buildVoteOperations(snapshot, draft, universe);
    setReviewSnapshot(snapshot);
    setReviewContext(reviewContextFromSnapshot(snapshot));
    setReviewOperations(nextOperations);
    setDraftAnchorValue(draftAnchor(snapshot, universe));
    setFlow({ status: "idle" });
  };

  const simulateReview = async () => {
    if (!reviewContext || reviewIsStale || reviewOperations.length === 0)
      return;
    setFlow({ status: "simulating" });
    try {
      const simulations: SimulatedVoteOperation[] = [];
      for (const operation of reviewOperations) {
        simulations.push(await gateway.simulate(operation, reviewContext));
      }
      setFlow({ status: "ready", simulations });
    } catch (error) {
      const gatewayError = error instanceof VotingGatewayError ? error : null;
      setFlow({
        status: "error",
        message:
          gatewayError?.message ??
          "The vote could not be simulated. No transaction was sent.",
        code: gatewayError?.code,
        simulations: [],
        receipts: [],
      });
    }
  };

  const submitSimulations = async (
    simulations: SimulatedVoteOperation[],
    existingReceipts: VoteReceipt[] = [],
  ) => {
    if (submissionLockRef.current) return;
    submissionLockRef.current = true;
    const receipts = [...existingReceipts];
    setFlow({
      status: "submitting",
      simulations,
      completed: receipts.length,
      receipts,
    });

    try {
      for (
        let index = receipts.length;
        index < simulations.length;
        index += 1
      ) {
        const receipt = await gateway.submit(simulations[index]);
        receipts.push(receipt);
        setFlow({
          status: "submitting",
          simulations,
          completed: receipts.length,
          receipts: [...receipts],
        });
      }
      setFlow({ status: "complete", receipts });
    } catch (error) {
      const gatewayError = error instanceof VotingGatewayError ? error : null;
      setFlow({
        status: "error",
        message:
          gatewayError?.message ??
          "Submission stopped. Confirmed writes remain on-chain; the rest were not retried.",
        code: gatewayError?.code,
        simulations,
        receipts,
      });
    } finally {
      submissionLockRef.current = false;
    }
  };

  const handleReviewKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && !flowIsBusy(flow)) closeReview();
  };

  const activeScopeCount =
    Object.values(snapshot.layerVotes).filter(({ active }) => active).length +
    Object.values(snapshot.assetVotes).filter(({ active }) => active).length;

  return (
    <main className={styles.screen}>
      <div className={styles.pageMeta}>
        {isPreview ? (
          <span className={styles.previewPill}>Interface preview</span>
        ) : null}
        <span className={styles.accountPill}>
          <span
            className={snapshot.account ? styles.statusDot : styles.readOnlyDot}
            aria-hidden="true"
          />
          {snapshot.account
            ? shortenAddress(snapshot.account.address)
            : "Read-only"}
        </span>
      </div>

      <section className={styles.hero} aria-labelledby="vote-title">
        <div>
          <p className={styles.kicker}>
            Crowd signal · Epoch {snapshot.epoch.id.toString()}
          </p>
          <h1 id="vote-title" className={styles.title}>
            Shape the next slice.
          </h1>
          <p className={styles.subtitle}>
            Express an allocation preference across the five-layer index. Each
            layer holds at most 2 active assets, chosen by the crowd signal;
            your CAKE shares stay in the default basket and voting never changes
            what you hold.
          </p>
        </div>
        <EpochSummary snapshot={snapshot} />
      </section>

      {isPreview ? (
        <div className={styles.previewDisclosure} role="note">
          <span className={styles.previewIcon} aria-hidden="true">
            P
          </span>
          <p>
            <strong>Preview data.</strong> The controls are fully interactive,
            but this adapter does not broadcast transactions. Canonical assets,
            addresses, and live receipts connect at integration.
          </p>
        </div>
      ) : null}

      {controlsVisible ? (
        <section
          className={styles.optionalNote}
          aria-label="Voting is optional"
        >
          <div className={styles.optionalSymbol} aria-hidden="true">
            ○
          </div>
          <div>
            <strong>Voting is optional.</strong>
            <p>
              Holding CAKE continues to follow the default basket whether or not
              you vote. The crowd signal picks the top 2 active assets per
              layer; every other registered asset stays a candidate at zero
              weight.
              {activeScopeCount > 0
                ? ` Hiding these controls will not withdraw your ${pluralize(activeScopeCount, "active ballot")}.`
                : " You can inspect the crowd signal without connecting a wallet."}
            </p>
          </div>
          <button
            type="button"
            className={styles.textButton}
            disabled={flowIsBusy(flow)}
            onClick={hideVotingControls}
          >
            Hide controls
          </button>
        </section>
      ) : (
        <section
          className={styles.collapsedVoting}
          aria-label="Optional voting controls hidden"
        >
          <div>
            <span className={styles.mutedLabel}>Optional</span>
            <strong>Shape the index</strong>
            <p>Your default basket exposure is unchanged.</p>
          </div>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => setControlsVisible(true)}
          >
            Show voting controls
          </button>
        </section>
      )}

      <div className={styles.dashboardGrid}>
        {controlsVisible ? (
          <section
            className={styles.editorCard}
            aria-labelledby="ballot-heading"
          >
            {!inReview ? (
              <>
                <div className={styles.cardHeader}>
                  <div>
                    <p className={styles.cardEyebrow}>Your allocation signal</p>
                    <h2 id="ballot-heading">Set a measured bias</h2>
                  </div>
                  <ModeSwitch mode={mode} onChange={setMode} />
                </div>

                {editorContextChanged ? (
                  <div className={styles.contextAlert} role="alert">
                    <WarningIcon />
                    <div>
                      <strong>Voting context changed</strong>
                      <p>
                        The account, epoch, registry, balance, power, or a
                        confirmed ballot changed. Choose whether to carry this
                        draft forward or reload confirmed ballots.
                      </p>
                    </div>
                    <div>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => {
                          setDraft(draftFromSnapshot(snapshot, universe));
                          setDraftAnchorValue(draftAnchor(snapshot, universe));
                          setNotice(
                            "Loaded confirmed ballots for the current voting context.",
                          );
                        }}
                      >
                        Load confirmed
                      </button>
                      <button
                        type="button"
                        className={styles.smallPrimary}
                        onClick={() => {
                          setDraftAnchorValue(draftAnchor(snapshot, universe));
                          setNotice(
                            "Draft carried forward. Review it against the current epoch before confirming.",
                          );
                        }}
                      >
                        Use as template
                      </button>
                    </div>
                  </div>
                ) : null}

                {snapshot.epoch.phase !== "voting" ? (
                  <div className={styles.phaseNotice} role="status">
                    <InfoIcon />
                    <p>
                      <strong>{epochStatusLabel(snapshot.epoch.phase)}.</strong>{" "}
                      Controls remain available as a template, but no review or
                      transaction can start in this phase.
                    </p>
                  </div>
                ) : null}

                {snapshot.account && !hasVotingPower ? (
                  <div className={styles.phaseNotice} role="status">
                    <InfoIcon />
                    <p>
                      <strong>No checkpointed vote power.</strong> You can
                      prepare a template, but shares acquired after block{" "}
                      {snapshot.epoch.checkpointBlock.toLocaleString("en-US")}{" "}
                      become eligible in a later epoch.
                    </p>
                  </div>
                ) : null}

                {mode === "simple" ? (
                  <SimpleBallot
                    universe={universe}
                    snapshot={snapshot}
                    draft={draft}
                    onChange={setLayerBias}
                  />
                ) : (
                  <AdvancedBallot
                    universe={universe}
                    draft={draft}
                    onChange={setDraft}
                  />
                )}

                <div className={styles.ballotUtilities}>
                  <button
                    type="button"
                    className={styles.textButton}
                    onClick={() => {
                      setDraft(draftFromSnapshot(snapshot, universe));
                      setDraftAnchorValue(draftAnchor(snapshot, universe));
                      setNotice("Draft reset to the latest confirmed ballots.");
                    }}
                  >
                    Reset draft
                  </button>
                  <span className={styles.utilityDivider} aria-hidden="true" />
                  <button
                    type="button"
                    className={styles.textButton}
                    onClick={() => {
                      setDraft((current) => neutralizeDraft(current, universe));
                      setNotice(
                        "Active scopes are set to explicit neutral. They still count toward quorum.",
                      );
                    }}
                  >
                    Neutralize vote
                  </button>
                  <button
                    type="button"
                    className={styles.textButton}
                    onClick={() => {
                      setDraft(withdrawDraft(universe));
                      setNotice(
                        "Draft set to abstain. This removes your power from each active scope.",
                      );
                    }}
                  >
                    Stop participating
                  </button>
                </div>

                {notice ? (
                  <p className={styles.inlineNotice} role="status">
                    {notice}
                  </p>
                ) : null}

                <div className={styles.actionBar}>
                  <div>
                    <span className={styles.actionCount}>
                      {editorContextChanged
                        ? "Context refresh required"
                        : snapshot.epoch.phase !== "voting"
                          ? epochStatusLabel(snapshot.epoch.phase)
                          : operations.length === 0
                            ? "No changes"
                            : pluralize(operations.length, "on-chain write")}
                    </span>
                    <small>
                      {editorContextChanged
                        ? "Choose how to rebase the draft"
                        : snapshot.epoch.phase !== "voting"
                          ? "No transaction can start now"
                          : operations.length > 1
                            ? "Each scope confirms separately"
                            : "Simulated before confirmation"}
                    </small>
                  </div>
                  <button
                    ref={reviewTriggerRef}
                    type="button"
                    className={styles.primaryButton}
                    disabled={
                      operations.length === 0 ||
                      editorContextChanged ||
                      snapshot.epoch.phase !== "voting" ||
                      (Boolean(snapshot.account) && !hasVotingPower) ||
                      (!snapshot.account && !onRequestWallet)
                    }
                    onClick={snapshot.account ? openReview : onRequestWallet}
                  >
                    {snapshot.account
                      ? hasVotingPower
                        ? `Review ${flowKind === "unchanged" ? "vote" : flowKind}`
                        : "No epoch vote power"
                      : "Connect to review"}
                    <ArrowIcon />
                  </button>
                </div>
              </>
            ) : (
              <ReviewStep
                universe={universe}
                reviewSnapshot={reviewSnapshot}
                currentSnapshot={snapshot}
                context={reviewContext}
                draft={draft}
                operations={reviewOperations}
                flow={flow}
                stale={reviewIsStale}
                headingRef={reviewHeadingRef}
                onBack={closeReview}
                onRefresh={refreshReview}
                onSimulate={simulateReview}
                onSubmit={(simulations, receipts) =>
                  void submitSimulations(simulations, receipts)
                }
                onKeyDown={handleReviewKeyDown}
              />
            )}
          </section>
        ) : null}

        <AggregateCard
          snapshot={snapshot}
          universe={universe}
          projected={projected}
          showDraft={operations.length > 0}
          pending={flow.status === "submitting"}
          wide={!controlsVisible}
        />
      </div>

      <RebalanceCard snapshot={snapshot} />
    </main>
  );
}

function EpochSummary({ snapshot }: { snapshot: VotingSnapshot }) {
  const votingOpen = snapshot.epoch.phase === "voting";
  return (
    <aside className={styles.epochSummary} aria-label="Current voting epoch">
      <div className={styles.epochTopline}>
        <span
          className={`${styles.liveBadge} ${!votingOpen ? styles.inactiveBadge : ""}`}
        >
          <span aria-hidden="true" /> {epochStatusLabel(snapshot.epoch.phase)}
        </span>
        <span>Block {snapshot.blockNumber.toLocaleString("en-US")}</span>
      </div>
      <dl className={styles.epochFacts}>
        <div>
          <dt>Checkpoint power</dt>
          <dd>
            {snapshot.account
              ? `${formatShares(snapshot.account.checkpointedPowerShares, snapshot.account.shareDecimals)} CAKE`
              : "Connect to view"}
          </dd>
        </div>
        <div>
          <dt>{votingOpen ? "Voting closes" : "Voting window"}</dt>
          <dd>
            <time dateTime={snapshot.epoch.votingEndsAt}>
              {formatUtc(snapshot.epoch.votingEndsAt)}
            </time>
          </dd>
        </div>
      </dl>
      <p>
        Shares acquired after block{" "}
        {snapshot.epoch.checkpointBlock.toLocaleString("en-US")} apply next
        epoch.
      </p>
    </aside>
  );
}

const epochStatusLabel = (phase: VotingSnapshot["epoch"]["phase"]) =>
  ({
    pending: "Voting pending",
    voting: "Voting open",
    ready: "Voting closed · signal ready",
    expired: "Signal expired",
  })[phase];

function ModeSwitch({
  mode,
  onChange,
}: {
  mode: EditorMode;
  onChange: (mode: EditorMode) => void;
}) {
  return (
    <div className={styles.modeSwitch} aria-label="Voting detail level">
      <button
        type="button"
        aria-pressed={mode === "simple"}
        onClick={() => onChange("simple")}
      >
        Simple
      </button>
      <button
        type="button"
        aria-pressed={mode === "advanced"}
        onClick={() => onChange("advanced")}
      >
        Advanced
      </button>
    </div>
  );
}

function SimpleBallot({
  universe,
  snapshot,
  draft,
  onChange,
}: {
  universe: VotingUniverse;
  snapshot: VotingSnapshot;
  draft: VoteDraft;
  onChange: (layerId: LayerId, value: BiasBps | null) => void;
}) {
  return (
    <div className={styles.layerList}>
      <div className={styles.scaleLegend} aria-hidden="true">
        <span>Reduce exposure</span>
        <span>Neutral</span>
        <span>Increase exposure</span>
      </div>
      {universe.layers.map((layer, index) => (
        <LayerBiasControl
          key={layer.id}
          layer={layer}
          index={index}
          current={
            snapshot.layerVotes[layer.id].active
              ? snapshot.layerVotes[layer.id].biasBps
              : null
          }
          proposed={draft.layers[layer.id] ?? null}
          onChange={(value) => onChange(layer.id, value)}
        />
      ))}
      <div className={styles.neutralExplainer}>
        <InfoIcon />
        <p>
          <strong>Neutral is still participation.</strong> A 0% ballot counts
          your checkpointed shares toward quorum. Choose “Abstain” to remove
          them from a layer.
        </p>
      </div>
    </div>
  );
}

function LayerBiasControl({
  layer,
  index,
  current,
  proposed,
  onChange,
}: {
  layer: LayerDefinition;
  index: number;
  current: BiasBps | null;
  proposed: BiasBps | null;
  onChange: (value: BiasBps | null) => void;
}) {
  const inputId = useId();
  const sliderValue = proposed ?? 0;
  return (
    <article
      className={styles.layerControl}
      style={{ "--layer-accent": layer.accent } as CSSProperties}
    >
      <div className={styles.layerIdentity}>
        <span className={styles.layerNumber}>
          {String(index + 1).padStart(2, "0")}
        </span>
        <div>
          <label htmlFor={inputId}>{layer.name}</label>
          <p>{layer.description}</p>
        </div>
      </div>
      <div className={styles.biasReadout}>
        <output
          htmlFor={inputId}
          className={proposed === null ? styles.abstainValue : undefined}
        >
          {displayBallot(proposed)}
        </output>
        <small>On-chain: {displayBallot(current)}</small>
      </div>
      <div
        className={styles.quickBias}
        aria-label={`${layer.name} quick values`}
      >
        <button
          type="button"
          onClick={() => onChange(-2_500)}
          aria-label={`Reduce ${layer.name} by 25 percent`}
        >
          Reduce
        </button>
        <button
          type="button"
          onClick={() => onChange(0)}
          aria-label={`Set ${layer.name} neutral`}
        >
          Neutral
        </button>
        <button
          type="button"
          onClick={() => onChange(2_500)}
          aria-label={`Increase ${layer.name} by 25 percent`}
        >
          Increase
        </button>
      </div>
      <div className={styles.rangeRow}>
        <button
          type="button"
          className={styles.stepButton}
          aria-label={`Decrease ${layer.name}`}
          onClick={() =>
            onChange(Math.max(BIAS_MIN_BPS, sliderValue - BIAS_STEP_BPS))
          }
        >
          −
        </button>
        <input
          id={inputId}
          type="range"
          min={BIAS_MIN_BPS}
          max={BIAS_MAX_BPS}
          step={BIAS_STEP_BPS}
          value={sliderValue}
          aria-valuetext={
            proposed === null
              ? "Abstaining; use the Neutral button to cast an explicit zero percent ballot"
              : formatBias(sliderValue)
          }
          onChange={(event) => onChange(Number(event.currentTarget.value))}
          style={
            {
              "--range-value": `${(sliderValue - BIAS_MIN_BPS) / 200}%`,
            } as CSSProperties
          }
        />
        <button
          type="button"
          className={styles.stepButton}
          aria-label={`Increase ${layer.name}`}
          onClick={() =>
            onChange(Math.min(BIAS_MAX_BPS, sliderValue + BIAS_STEP_BPS))
          }
        >
          +
        </button>
        <button
          type="button"
          className={styles.abstainButton}
          onClick={() => onChange(null)}
        >
          Abstain
        </button>
      </div>
    </article>
  );
}

function AdvancedBallot({
  universe,
  draft,
  onChange,
}: {
  universe: VotingUniverse;
  draft: VoteDraft;
  onChange: (draft: VoteDraft | ((current: VoteDraft) => VoteDraft)) => void;
}) {
  const [query, setQuery] = useState("");
  const [layerFilter, setLayerFilter] = useState<LayerId | "all">("all");
  const [onlyRefined, setOnlyRefined] = useState(false);
  const [selectedId, setSelectedId] = useState<AssetDefinition["id"]>(
    universe.assets[0].id,
  );
  const [confirmApplyId, setConfirmApplyId] = useState<string | null>(null);
  const searchId = useId();
  const filteredAssets = useMemo(
    () =>
      filterAssets(
        universe.assets,
        query,
        layerFilter,
        draft.assets,
        onlyRefined,
      ),
    [universe.assets, query, layerFilter, draft.assets, onlyRefined],
  );
  const selected =
    filteredAssets.find(({ id }) => id === selectedId) ??
    filteredAssets[0] ??
    null;
  const selectedLayer = selected
    ? (universe.layers.find(({ id }) => id === selected.layerId) ?? null)
    : null;

  const setAssetBias = (
    assetId: AssetDefinition["id"],
    value: BiasBps | null,
  ) => {
    onChange((current) => ({
      ...current,
      assets: { ...current.assets, [assetId]: value },
    }));
    setConfirmApplyId(null);
  };

  return (
    <div className={styles.advanced}>
      <div className={styles.advancedIntro}>
        <InfoIcon />
        <p>
          Asset refinements are <strong>added to</strong> their qualified layer
          signal, then capped at ±100%. They do not replace the layer vote.
        </p>
      </div>

      <div className={styles.assetToolbar}>
        <div className={styles.searchField}>
          <SearchIcon />
          <label htmlFor={searchId}>Search all 68 assets</label>
          <input
            id={searchId}
            type="search"
            value={query}
            placeholder="Symbol or asset name"
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <span>{filteredAssets.length} shown</span>
        </div>
        <div className={styles.filterRow} aria-label="Filter assets by layer">
          <button
            type="button"
            aria-pressed={layerFilter === "all"}
            onClick={() => setLayerFilter("all")}
          >
            All
          </button>
          {universe.layers.map((layer) => (
            <button
              key={layer.id}
              type="button"
              aria-pressed={layerFilter === layer.id}
              onClick={() => setLayerFilter(layer.id)}
            >
              {layer.shortName}
            </button>
          ))}
          <label className={styles.refinedToggle}>
            <input
              type="checkbox"
              checked={onlyRefined}
              onChange={(event) => setOnlyRefined(event.currentTarget.checked)}
            />
            My refinements
          </label>
        </div>
      </div>

      <div className={styles.assetWorkspace}>
        <div
          className={styles.assetList}
          aria-label={`${filteredAssets.length} matching assets`}
        >
          {filteredAssets.length > 0 ? (
            filteredAssets.map((asset) => {
              const refinement = draft.assets[asset.id];
              return (
                <button
                  key={asset.id}
                  type="button"
                  className={styles.assetRow}
                  aria-pressed={selected?.id === asset.id}
                  tabIndex={selected?.id === asset.id ? 0 : -1}
                  data-asset-row
                  onClick={() => {
                    setSelectedId(asset.id);
                    setConfirmApplyId(null);
                  }}
                  onKeyDown={(event) => {
                    const currentIndex = filteredAssets.findIndex(
                      ({ id }) => id === asset.id,
                    );
                    let nextIndex = currentIndex;
                    if (event.key === "ArrowDown")
                      nextIndex = Math.min(
                        filteredAssets.length - 1,
                        currentIndex + 1,
                      );
                    if (event.key === "ArrowUp")
                      nextIndex = Math.max(0, currentIndex - 1);
                    if (event.key === "Home") nextIndex = 0;
                    if (event.key === "End")
                      nextIndex = filteredAssets.length - 1;
                    if (
                      !["ArrowDown", "ArrowUp", "Home", "End"].includes(
                        event.key,
                      )
                    )
                      return;
                    event.preventDefault();
                    if (nextIndex === currentIndex) return;
                    setSelectedId(filteredAssets[nextIndex].id);
                    setConfirmApplyId(null);
                    const rows =
                      event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                        "[data-asset-row]",
                      );
                    rows?.[nextIndex]?.focus();
                  }}
                >
                  <span className={styles.assetMonogram} aria-hidden="true">
                    {asset.symbol.slice(0, 2)}
                  </span>
                  <span className={styles.assetName}>
                    <strong>{asset.symbol}</strong>
                    <small>{asset.name}</small>
                  </span>
                  <span className={styles.assetSignal}>
                    {isBallotActive(refinement)
                      ? formatBias(refinement, true)
                      : "Layer only"}
                  </span>
                </button>
              );
            })
          ) : (
            <div className={styles.emptyAssets}>
              <SearchIcon />
              <strong>No assets found</strong>
              <p>Try another name, symbol, or layer.</p>
            </div>
          )}
        </div>

        {selected && selectedLayer ? (
          <AssetEditor
            asset={selected}
            layer={selectedLayer}
            layerBias={draft.layers[selected.layerId] ?? 0}
            refinement={draft.assets[selected.id] ?? null}
            confirmingApply={confirmApplyId === selected.id}
            onChange={(value) => setAssetBias(selected.id, value)}
            onRequestApply={() => setConfirmApplyId(selected.id)}
            onCancelApply={() => setConfirmApplyId(null)}
            onConfirmApply={() => {
              onChange((current) => applyAssetSignalToLayer(current, selected));
              setConfirmApplyId(null);
            }}
          />
        ) : null}
      </div>
    </div>
  );
}

function AssetEditor({
  asset,
  layer,
  layerBias,
  refinement,
  confirmingApply,
  onChange,
  onRequestApply,
  onCancelApply,
  onConfirmApply,
}: {
  asset: AssetDefinition;
  layer: LayerDefinition;
  layerBias: BiasBps;
  refinement: BiasBps | null;
  confirmingApply: boolean;
  onChange: (value: BiasBps | null) => void;
  onRequestApply: () => void;
  onCancelApply: () => void;
  onConfirmApply: () => void;
}) {
  const rangeId = useId();
  const refinementValue = refinement ?? 0;
  const effective = addBiasBps(layerBias, refinementValue);
  return (
    <section
      className={styles.assetEditor}
      aria-labelledby={`${rangeId}-title`}
    >
      <div className={styles.assetEditorHeader}>
        <span className={styles.largeMonogram} aria-hidden="true">
          {asset.symbol.slice(0, 2)}
        </span>
        <div>
          <p>{layer.name} · Asset refinement</p>
          <h3 id={`${rangeId}-title`}>
            {asset.symbol} <span>{asset.name}</span>
          </h3>
        </div>
      </div>

      <div
        className={styles.equation}
        aria-label={`Effective signal ${formatBias(effective)}`}
      >
        <div>
          <span>Layer baseline</span>
          <strong>{formatBias(layerBias, true)}</strong>
        </div>
        <b aria-hidden="true">+</b>
        <div>
          <span>Refinement</span>
          <strong>
            {refinement === null ? "None" : formatBias(refinement, true)}
          </strong>
        </div>
        <b aria-hidden="true">=</b>
        <div className={styles.effectiveSignal}>
          <span>Effective</span>
          <strong>{formatBias(effective, true)}</strong>
        </div>
      </div>

      <label htmlFor={rangeId} className={styles.refinementLabel}>
        {asset.symbol} refinement
        <output htmlFor={rangeId}>{displayBallot(refinement)}</output>
      </label>
      <div className={styles.assetRange}>
        <button
          type="button"
          className={styles.stepButton}
          onClick={() =>
            onChange(Math.max(BIAS_MIN_BPS, refinementValue - BIAS_STEP_BPS))
          }
          aria-label={`Decrease ${asset.symbol} refinement`}
        >
          −
        </button>
        <input
          id={rangeId}
          type="range"
          min={BIAS_MIN_BPS}
          max={BIAS_MAX_BPS}
          step={BIAS_STEP_BPS}
          value={refinementValue}
          aria-valuetext={
            refinement === null
              ? `No ${asset.symbol} refinement; this asset follows the ${layer.name} layer`
              : formatBias(refinementValue)
          }
          onChange={(event) => onChange(Number(event.currentTarget.value))}
          style={
            {
              "--range-value": `${(refinementValue - BIAS_MIN_BPS) / 200}%`,
            } as CSSProperties
          }
        />
        <button
          type="button"
          className={styles.stepButton}
          onClick={() =>
            onChange(Math.min(BIAS_MAX_BPS, refinementValue + BIAS_STEP_BPS))
          }
          aria-label={`Increase ${asset.symbol} refinement`}
        >
          +
        </button>
      </div>
      <div className={styles.assetPresets}>
        <button type="button" onClick={() => onChange(-2_500)}>
          Reduce −25%
        </button>
        <button type="button" onClick={() => onChange(0)}>
          Neutral 0%
        </button>
        <button type="button" onClick={() => onChange(2_500)}>
          Increase +25%
        </button>
      </div>
      <p className={styles.assetHelp}>
        {refinement === null
          ? "No separate asset ballot. This asset follows its layer if that layer reaches quorum."
          : refinement === 0
            ? "Explicit neutral refinement: counts toward the asset quorum without changing its layer signal."
            : "This refinement has its own participation threshold before it can affect the layer signal."}
      </p>

      {confirmingApply ? (
        <div className={styles.applyConfirm} role="alert">
          <p>
            Apply <strong>{formatBias(effective, true)}</strong> to {layer.name}
            ? This changes the baseline for every eligible asset in the layer
            and removes {asset.symbol}’s separate refinement to avoid
            double-counting.
          </p>
          <small>
            The final state requires separate layer and asset confirmations.
          </small>
          <div>
            <button
              type="button"
              className={styles.textButton}
              onClick={onCancelApply}
            >
              Cancel
            </button>
            <button
              type="button"
              className={styles.smallPrimary}
              onClick={onConfirmApply}
            >
              Apply to layer
            </button>
          </div>
        </div>
      ) : (
        <div className={styles.assetEditorActions}>
          <button
            type="button"
            className={styles.secondaryButton}
            onClick={() => onChange(null)}
          >
            Use layer only
          </button>
          <button
            type="button"
            className={styles.applyButton}
            onClick={onRequestApply}
          >
            Apply effective signal to layer
            <ArrowUpRightIcon />
          </button>
        </div>
      )}
    </section>
  );
}

function AggregateCard({
  snapshot,
  universe,
  projected,
  showDraft,
  pending,
  wide,
}: {
  snapshot: VotingSnapshot;
  universe: VotingUniverse;
  projected: ReturnType<typeof projectAllLayerAggregates>;
  showDraft: boolean;
  pending: boolean;
  wide: boolean;
}) {
  return (
    <aside
      className={`${styles.aggregateCard} ${wide ? styles.aggregateWide : ""}`}
      aria-labelledby="aggregate-heading"
    >
      <div className={styles.cardHeader}>
        <div>
          <p className={styles.cardEyebrow}>Collective allocation preference</p>
          <h2 id="aggregate-heading">Crowd bias</h2>
        </div>
        <span className={styles.chainBadge}>
          <span aria-hidden="true" /> On-chain
        </span>
      </div>
      <div className={styles.aggregateLegend}>
        <span>
          <i className={styles.confirmedMarker} /> Confirmed · block{" "}
          {snapshot.blockNumber.toLocaleString("en-US")}
        </span>
        {showDraft ? (
          <span>
            <i className={styles.draftMarker} />{" "}
            {pending ? "Your pending writes" : "Draft estimate"}
          </span>
        ) : null}
      </div>

      <div className={styles.aggregateList}>
        {universe.layers.map((layer) => {
          const confirmed = snapshot.layerAggregates[layer.id];
          const estimate = projected[layer.id];
          return (
            <article key={layer.id} className={styles.aggregateRow}>
              <div className={styles.aggregateLabel}>
                <span style={{ background: layer.accent }} aria-hidden="true" />
                <strong>{layer.name}</strong>
                <output>{formatBias(confirmed.qualifiedBiasBps, true)}</output>
              </div>
              <div
                className={styles.biasTrack}
                style={
                  {
                    "--confirmed-position": `${(confirmed.qualifiedBiasBps - BIAS_MIN_BPS) / 200}%`,
                    "--draft-position": `${(estimate.qualifiedBiasBps - BIAS_MIN_BPS) / 200}%`,
                  } as CSSProperties
                }
                aria-label={`${layer.name}: confirmed ${formatBias(confirmed.qualifiedBiasBps)}, ${showDraft ? `draft ${formatBias(estimate.qualifiedBiasBps)}` : "no draft change"}`}
              >
                <i className={styles.trackCenter} aria-hidden="true" />
                <i className={styles.confirmedPoint} aria-hidden="true" />
                {showDraft && estimate.changed ? (
                  <i className={styles.draftPoint} aria-hidden="true" />
                ) : null}
              </div>
              <div className={styles.participationLine}>
                <span>
                  Participation{" "}
                  {formatParticipation(confirmed.participationBps)}
                </span>
                <span
                  className={
                    confirmed.quorumMet
                      ? styles.quorumMet
                      : styles.quorumPending
                  }
                >
                  {confirmed.quorumMet ? "Quorum met" : "Below quorum"} ·{" "}
                  {formatParticipation(confirmed.quorumBps)} required
                </span>
              </div>
            </article>
          );
        })}
      </div>

      <div className={styles.aggregateFootnote}>
        <InfoIcon />
        <p>
          Confirmed values refresh from vote events and atomic state reads.
          Draft and pending marks never replace the last confirmed block.
        </p>
      </div>
    </aside>
  );
}

function ReviewStep({
  universe,
  reviewSnapshot,
  currentSnapshot,
  context,
  draft,
  operations,
  flow,
  stale,
  headingRef,
  onBack,
  onRefresh,
  onSimulate,
  onSubmit,
  onKeyDown,
}: {
  universe: VotingUniverse;
  reviewSnapshot: VotingSnapshot;
  currentSnapshot: VotingSnapshot;
  context: ReviewContext;
  draft: VoteDraft;
  operations: VoteOperation[];
  flow: FlowState;
  stale: boolean;
  headingRef: React.RefObject<HTMLHeadingElement | null>;
  onBack: () => void;
  onRefresh: () => void;
  onSimulate: () => void;
  onSubmit: (
    simulations: SimulatedVoteOperation[],
    receipts?: VoteReceipt[],
  ) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const estimate = projectAllLayerAggregates(reviewSnapshot, draft, universe);
  const action = getVoteFlowKind(reviewSnapshot, draft, operations);
  const changedAssetIds = operations.flatMap((operation) =>
    operation.kind === "cast-asset" || operation.kind === "abstain-asset"
      ? [operation.assetId]
      : [],
  );
  return (
    <section
      className={styles.review}
      aria-labelledby="review-heading"
      onKeyDown={onKeyDown}
    >
      <div className={styles.reviewTopline}>
        <button
          type="button"
          className={styles.backButton}
          onClick={onBack}
          disabled={flowIsBusy(flow)}
        >
          <BackIcon /> Edit vote
        </button>
        <span>Step 2 of 2</span>
      </div>
      <div className={styles.reviewHeading}>
        <div>
          <p className={styles.cardEyebrow}>{action} allocation signal</p>
          <h2 id="review-heading" ref={headingRef} tabIndex={-1}>
            Review before confirming
          </h2>
        </div>
        <span className={styles.operationBadge}>
          {pluralize(operations.length, "write")}
        </span>
      </div>

      {stale ? (
        <div className={styles.staleAlert} role="alert">
          <WarningIcon />
          <div>
            <strong>On-chain context changed</strong>
            <p>
              Your draft is preserved, but the epoch, account, balance, power,
              or confirmed ballot changed after this review opened. Refresh
              before simulation.
            </p>
          </div>
          <button
            type="button"
            className={styles.smallPrimary}
            onClick={onRefresh}
          >
            Refresh review
          </button>
        </div>
      ) : null}

      <dl className={styles.reviewFacts}>
        <div>
          <dt>Epoch</dt>
          <dd>{context.epochId.toString()}</dd>
          <small>
            Checkpoint block {context.checkpointBlock.toLocaleString("en-US")}
          </small>
        </div>
        <div>
          <dt>Share-based vote power</dt>
          <dd>
            {formatShares(
              context.checkpointedPowerShares,
              context.shareDecimals,
            )}{" "}
            CAKE
          </dd>
          <small>
            Live balance{" "}
            {formatShares(context.liveShareBalance, context.shareDecimals)} CAKE
          </small>
        </div>
        <div>
          <dt>Voting closes</dt>
          <dd>
            <time dateTime={reviewSnapshot.epoch.votingEndsAt}>
              {formatUtc(reviewSnapshot.epoch.votingEndsAt)}
            </time>
          </dd>
          <small>Transactions must confirm before close</small>
        </div>
        <div>
          <dt>Signal expiry</dt>
          <dd>
            <time dateTime={reviewSnapshot.epoch.signalExpiresAt}>
              {formatUtc(reviewSnapshot.epoch.signalExpiresAt)}
            </time>
          </dd>
          <small>After expiry, the base basket applies</small>
        </div>
      </dl>

      <section
        className={styles.changeSection}
        aria-labelledby="changes-heading"
      >
        <div className={styles.sectionHeading}>
          <h3 id="changes-heading">Current vs proposed</h3>
          <span>Per-scope participation</span>
        </div>
        <div
          className={styles.changeTable}
          role="table"
          aria-label="Vote changes"
        >
          <div className={styles.changeTableHead} role="row">
            <span role="columnheader">Scope</span>
            <span role="columnheader">Current</span>
            <span role="columnheader">Proposed</span>
          </div>
          {operations.map((operation) => {
            const current = currentValueForOperation(operation, reviewSnapshot);
            const proposed = valueFromOperation(operation);
            const scopeAggregate =
              operation.kind === "cast-layer" ||
              operation.kind === "abstain-layer"
                ? reviewSnapshot.layerAggregates[operation.layerId]
                : reviewSnapshot.assetAggregates[operation.assetId];
            return (
              <div
                key={operationKey(operation)}
                className={styles.changeRow}
                role="row"
              >
                <span role="cell">
                  <strong>{operationLabel(operation, universe)}</strong>
                  <small>
                    {operation.kind.includes("asset") ? "Asset" : "Layer"}{" "}
                    participation{" "}
                    {formatParticipation(scopeAggregate.participationBps)} ·
                    quorum {formatParticipation(scopeAggregate.quorumBps)}
                  </small>
                </span>
                <span role="cell">{displayBallot(current)}</span>
                <span role="cell" className={styles.proposedValue}>
                  {displayBallot(proposed)}
                </span>
              </div>
            );
          })}
        </div>
      </section>

      <section
        className={styles.estimateSection}
        aria-labelledby="estimate-heading"
      >
        <div className={styles.sectionHeading}>
          <h3 id="estimate-heading">Resulting aggregate estimate</h3>
          <span>
            If voting closed at block{" "}
            {context.sourceBlock.toLocaleString("en-US")}
          </span>
        </div>
        <div className={styles.estimateGrid}>
          {universe.layers.map((layer) => (
            <div key={layer.id}>
              <span>
                <i style={{ background: layer.accent }} />
                {layer.shortName}
              </span>
              <strong>
                {formatBias(estimate[layer.id].qualifiedBiasBps, true)}
              </strong>
              <small>
                {formatParticipation(estimate[layer.id].participationBps)}{" "}
                participation ·{" "}
                {estimate[layer.id].quorumMet ? "qualified" : "below quorum"}
              </small>
            </div>
          ))}
        </div>
        {changedAssetIds.length > 0 ? (
          <div className={styles.assetEstimateList}>
            {changedAssetIds.map((assetId) => {
              const asset = universe.assets.find(({ id }) => id === assetId);
              if (!asset) return null;
              const current = reviewSnapshot.assetVotes[assetId];
              const assetEstimate = projectLayerAggregate(
                reviewSnapshot.assetAggregates[assetId],
                current,
                draft.assets[assetId] ?? null,
                context.checkpointedPowerShares,
              );
              const effective = addBiasBps(
                estimate[asset.layerId].qualifiedBiasBps,
                assetEstimate.qualifiedBiasBps,
              );
              return (
                <div key={assetId}>
                  <span>
                    <strong>{asset.symbol} effective crowd signal</strong>
                    <small>
                      Layer{" "}
                      {formatBias(
                        estimate[asset.layerId].qualifiedBiasBps,
                        true,
                      )}{" "}
                      + asset {formatBias(assetEstimate.qualifiedBiasBps, true)}
                    </small>
                  </span>
                  <output>{formatBias(effective, true)}</output>
                  <span
                    className={
                      assetEstimate.quorumMet
                        ? styles.quorumMet
                        : styles.quorumPending
                    }
                  >
                    {formatParticipation(assetEstimate.participationBps)}{" "}
                    participation ·{" "}
                    {assetEstimate.quorumMet
                      ? "asset quorum met"
                      : `${formatParticipation(assetEstimate.quorumBps)} required`}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}
      </section>

      {operations.length > 1 ? (
        <div className={styles.multiWriteNote}>
          <StackIcon />
          <p>
            <strong>This is not an atomic ballot.</strong> The contract stores
            each layer and asset separately, so your wallet will request{" "}
            {operations.length} confirmations. Confirmed writes remain valid if
            a later write is rejected; this screen can resume the rest.
          </p>
        </div>
      ) : null}

      <div
        className={styles.transactionBox}
        id="transaction-status"
        aria-live="polite"
      >
        {flow.status === "idle" ? (
          <>
            <div>
              <strong>Ready to simulate</strong>
              <p>
                No wallet prompt yet. Each call is checked against epoch{" "}
                {context.epochId.toString()} and your checkpoint power.
              </p>
            </div>
            <button
              type="button"
              className={styles.primaryButton}
              onClick={onSimulate}
              disabled={stale}
            >
              Simulate {pluralize(operations.length, "write")}
              <ArrowIcon />
            </button>
          </>
        ) : null}

        {flow.status === "simulating" ? (
          <div className={styles.progressState}>
            <SpinnerIcon />
            <div>
              <strong>Simulating every scope</strong>
              <p>
                Checking epoch, power, participation, and contract execution.
              </p>
            </div>
          </div>
        ) : null}

        {flow.status === "ready" ? (
          <>
            <div className={styles.successState}>
              <CheckIcon />
              <div>
                <strong>
                  All {flow.simulations.length} simulations passed
                </strong>
                <p>Review complete. Wallet confirmations are next.</p>
              </div>
            </div>
            <button
              type="button"
              className={styles.primaryButton}
              disabled={stale}
              onClick={() => onSubmit(flow.simulations)}
            >
              Confirm {pluralize(flow.simulations.length, "write")}
              <ArrowIcon />
            </button>
          </>
        ) : null}

        {flow.status === "submitting" ? (
          <div className={styles.submissionProgress}>
            <div className={styles.progressState}>
              <SpinnerIcon />
              <div>
                <strong>
                  {flow.completed === flow.simulations.length
                    ? "Reconciling confirmed state"
                    : `Confirming write ${flow.completed + 1} of ${flow.simulations.length}`}
                </strong>
                <p>
                  Confirmed crowd values stay visible while pending estimates
                  are outlined.
                </p>
              </div>
            </div>
            <ProgressDots
              total={flow.simulations.length}
              completed={flow.completed}
            />
          </div>
        ) : null}

        {flow.status === "complete" ? (
          <div className={styles.completeState}>
            <div className={styles.successState}>
              <CheckIcon />
              <div>
                <strong>Vote reconciled</strong>
                <p>
                  {pluralize(flow.receipts.length, "receipt")} confirmed against
                  the latest state.
                </p>
              </div>
            </div>
            <ReceiptList receipts={flow.receipts} universe={universe} />
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={onBack}
            >
              Return to controls
            </button>
          </div>
        ) : null}

        {flow.status === "error" ? (
          <div className={styles.errorState}>
            <div className={styles.errorCopy}>
              <WarningIcon />
              <div>
                <strong>
                  {flow.code
                    ? flow.code.replaceAll("_", " ")
                    : "Submission stopped"}
                </strong>
                <p>{flow.message}</p>
              </div>
            </div>
            {flow.receipts.length > 0 ? (
              <ReceiptList receipts={flow.receipts} universe={universe} />
            ) : null}
            <div className={styles.errorActions}>
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={onRefresh}
              >
                Re-read state
              </button>
              {flow.code === "WALLET_REJECTED" &&
              flow.simulations.length > flow.receipts.length ? (
                <button
                  type="button"
                  className={styles.primaryButton}
                  onClick={() => onSubmit(flow.simulations, flow.receipts)}
                >
                  Resume remaining
                </button>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>

      <p className={styles.reviewAnchor}>
        Review anchored to chain {context.chainId}, account{" "}
        {shortenAddress(context.account)}, and block{" "}
        {context.sourceBlock.toLocaleString("en-US")} · registry{" "}
        {universe.registryVersion}.
        {currentSnapshot.blockNumber > context.sourceBlock
          ? ` Latest confirmed block ${currentSnapshot.blockNumber.toLocaleString("en-US")}.`
          : ""}
      </p>
    </section>
  );
}

function ProgressDots({
  total,
  completed,
}: {
  total: number;
  completed: number;
}) {
  return (
    <ol
      className={styles.progressDots}
      aria-label={`${completed} of ${total} writes confirmed`}
    >
      {Array.from({ length: total }, (_, index) => (
        <li
          key={index}
          className={
            index < completed
              ? styles.dotComplete
              : index === completed
                ? styles.dotCurrent
                : ""
          }
        >
          <span className={styles.srOnly}>
            Write {index + 1}:{" "}
            {index < completed
              ? "confirmed"
              : index === completed
                ? "current"
                : "waiting"}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ReceiptList({
  receipts,
  universe,
}: {
  receipts: VoteReceipt[];
  universe: VotingUniverse;
}) {
  return (
    <ul className={styles.receiptList}>
      {receipts.map((receipt) => (
        <li
          key={
            receipt.kind === "chain"
              ? receipt.transactionHash
              : receipt.receiptId
          }
        >
          <CheckIcon />
          <span>
            <strong>{operationLabel(receipt.operation, universe)}</strong>
            <small>
              Confirmed at block {receipt.blockNumber.toLocaleString("en-US")}
            </small>
          </span>
          {receipt.kind === "chain" ? (
            <a
              href={receipt.explorerUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open receipt for ${operationLabel(receipt.operation, universe)} in block explorer`}
            >
              Receipt <ArrowUpRightIcon />
            </a>
          ) : (
            <a
              href="#transaction-status"
              aria-label={`Open preview receipt ${receipt.receiptId}`}
            >
              {receipt.receiptId}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

const phaseLabels: Record<VotingSnapshot["rebalance"]["phase"], string> = {
  Idle: "Idle",
  Cancelling: "Cancelling orders",
  VerifyCancels: "Verifying cancellations",
  Closing: "Closing positions",
  VerifyCloses: "Verifying closes",
  Opening: "Opening target positions",
  VerifyOpens: "Verifying opens",
  Finalizing: "Finalizing",
  Aborting: "Aborting safely",
  VerifyAbort: "Verifying abort",
  Failed: "Action required",
  Completed: "Completed",
};

const phaseDescriptions: Record<VotingSnapshot["rebalance"]["phase"], string> =
  {
    Idle: "No rebalance is executing. Eligibility comes directly from the on-chain schedule.",
    Cancelling:
      "Open HyperCore orders are being cancelled before positions can change.",
    VerifyCancels:
      "Cancellation state is being verified on HyperCore before closes begin.",
    Closing: "Positions above their target allocations are being reduced.",
    VerifyCloses:
      "Closed positions are being verified before new exposure is opened.",
    Opening: "Verified proceeds are being moved into the new target positions.",
    VerifyOpens:
      "Target positions are being verified before the epoch can finalize.",
    Finalizing: "Final balances and completion evidence are being recorded.",
    Aborting: "The rebalancer is unwinding incomplete work to a safe state.",
    VerifyAbort: "The safe abort state is being verified on HyperCore.",
    Failed:
      "Execution stopped with an on-chain failure state. No progress is inferred by this client.",
    Completed:
      "The latest rebalance completion is finalized with on-chain receipt evidence.",
  };

const rebalanceIsActive = (phase: VotingSnapshot["rebalance"]["phase"]) =>
  !["Idle", "Failed", "Completed"].includes(phase);

const formatCooldown = (seconds: number | null) => {
  if (seconds === null) return "configured";
  if (seconds % 86_400 === 0) return `${seconds / 86_400}-day`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600}-hour`;
  return `${seconds.toLocaleString("en-US")}-second`;
};

function RebalanceCard({ snapshot }: { snapshot: VotingSnapshot }) {
  const { rebalance } = snapshot;
  const accounting = rebalance.accounting;
  const active = rebalanceIsActive(rebalance.phase);
  return (
    <section
      className={styles.rebalanceCard}
      aria-labelledby="rebalance-heading"
    >
      <div className={styles.rebalanceHeader}>
        <div>
          <p className={styles.cardEyebrow}>Execution status</p>
          <h2 id="rebalance-heading">Rebalance</h2>
        </div>
        <span
          className={`${styles.phaseBadge} ${rebalance.phase === "Failed" ? styles.failedBadge : ""}`}
        >
          {active ? (
            <SpinnerIcon />
          ) : rebalance.phase === "Failed" ? (
            <WarningIcon />
          ) : (
            <CheckIcon />
          )}
          {phaseLabels[rebalance.phase]}
        </span>
      </div>

      <div className={styles.rebalanceBody}>
        <div className={styles.phasePanel}>
          <div className={styles.phaseVisual} aria-hidden="true">
            <span
              className={`${styles.phaseRing} ${rebalance.phase === "Failed" ? styles.failedRing : ""}`}
            >
              {active ? (
                <i />
              ) : rebalance.phase === "Failed" ? (
                <WarningIcon />
              ) : (
                <CheckIcon />
              )}
            </span>
          </div>
          <div>
            <span className={styles.mutedLabel}>
              Current phase · Epoch {rebalance.epochId.toString()}
            </span>
            <strong>{phaseLabels[rebalance.phase]}</strong>
            <p>
              {phaseDescriptions[rebalance.phase]} Phase changes come from the
              rebalancer; this is not a client-estimated progress bar.
            </p>
          </div>
        </div>

        <dl className={styles.rebalanceFacts}>
          <div>
            <dt>Last completion</dt>
            <dd>
              {rebalance.lastCompletedAt ? (
                <time dateTime={rebalance.lastCompletedAt}>
                  {formatUtc(rebalance.lastCompletedAt)}
                </time>
              ) : (
                "Unavailable"
              )}
            </dd>
            <small>
              {rebalance.lastCompletionHash
                ? `Receipt ${shortenAddress(rebalance.lastCompletionHash)}`
                : "No verified completion receipt"}
            </small>
          </div>
          <div>
            <dt>Verified net PnL</dt>
            <dd>
              {accounting
                ? formatUsdMicros(accounting.netPnlUsdMicros)
                : "Unavailable"}
            </dd>
            <small>
              {accounting
                ? `Evidence at block ${accounting.sourceBlock.toLocaleString("en-US")}`
                : "No correlated accounting evidence"}
            </small>
          </div>
          <div>
            <dt>Verified fees</dt>
            <dd>
              {accounting
                ? formatUsdMicros(accounting.feesUsdMicros)
                : "Unavailable"}
            </dd>
            <small>
              {accounting
                ? "Included in verified summary"
                : "Never inferred from browser prices"}
            </small>
          </div>
          <div>
            <dt>Next eligible time</dt>
            <dd>
              {rebalance.nextEligibleAt ? (
                <time dateTime={rebalance.nextEligibleAt}>
                  {formatUtc(rebalance.nextEligibleAt)}
                </time>
              ) : rebalance.nextEligibleReason === "active-rebalance" ? (
                "Known after completion"
              ) : (
                "Unavailable"
              )}
            </dd>
            <small>
              {rebalance.nextEligibleReason === "active-rebalance"
                ? `The ${formatCooldown(rebalance.cooldownSeconds)} cooldown begins at verified completion`
                : rebalance.nextEligibleReason === "onchain-timestamp"
                  ? "Authoritative on-chain timestamp · no client countdown"
                  : "No authoritative eligibility timestamp is available"}
            </small>
          </div>
        </dl>
      </div>

      <div className={styles.rebalanceFooter}>
        <span>
          <i /> Confirmed state · block{" "}
          {snapshot.blockNumber.toLocaleString("en-US")}
        </span>
        {accounting?.explorerUrl ? (
          <a href={accounting.explorerUrl} target="_blank" rel="noreferrer">
            View accounting evidence <ArrowUpRightIcon />
          </a>
        ) : (
          <span>
            Accounting values remain hidden until evidence is available
          </span>
        )}
      </div>
    </section>
  );
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 8h9M9 4l4 4-4 4" />
    </svg>
  );
}

function ArrowUpRightIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4 12 12 4M6 4h6v6" />
    </svg>
  );
}

function BackIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13 8H4m3-4L3 8l4 4" />
    </svg>
  );
}

function InfoIcon() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <path d="M9 8v5M9 5.2v.1" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="8" cy="8" r="5" />
      <path d="m12 12 4 4" />
    </svg>
  );
}

function WarningIcon() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <path d="M9 2 2 15h14L9 2Z" />
      <path d="M9 6.5v4M9 13v.1" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <path d="m5.5 9 2.2 2.2 4.8-5" />
    </svg>
  );
}

function SpinnerIcon() {
  return (
    <svg className={styles.spinner} viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <path d="M9 2a7 7 0 0 1 7 7" />
    </svg>
  );
}

function StackIcon() {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true">
      <path d="m9 2 7 4-7 4-7-4 7-4Z" />
      <path d="m2 10 7 4 7-4M2 7.8l7 4 7-4" />
    </svg>
  );
}
