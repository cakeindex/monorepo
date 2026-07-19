import {
  BIAS_MAX_BPS,
  BIAS_MIN_BPS,
  type AggregateState,
  type AssetDefinition,
  type AssetId,
  type BiasBps,
  type LayerId,
  type ReviewContext,
  type ScopedBallot,
  type VoteDraft,
  type VoteOperation,
  type VotingSnapshot,
  type VotingUniverse,
} from "./types";

const truncatingDivide = (numerator: bigint, denominator: bigint): bigint => {
  if (denominator === 0n) return 0n;
  return numerator / denominator;
};

export const clampBiasBps = (value: number): BiasBps =>
  Math.max(BIAS_MIN_BPS, Math.min(BIAS_MAX_BPS, Math.round(value)));

export const addBiasBps = (layerBias: BiasBps, assetBias: BiasBps): BiasBps =>
  clampBiasBps(layerBias + assetBias);

export const isBallotActive = (value: BiasBps | null | undefined): value is BiasBps =>
  value !== null && value !== undefined;

export const draftFromSnapshot = (
  snapshot: VotingSnapshot,
  universe: VotingUniverse,
): VoteDraft => ({
  layers: Object.fromEntries(
    universe.layers.map(({ id }) => [
      id,
      snapshot.layerVotes[id].active ? snapshot.layerVotes[id].biasBps : null,
    ]),
  ) as Record<LayerId, BiasBps | null>,
  assets: Object.fromEntries(
    universe.assets.map(({ id }) => [
      id,
      snapshot.assetVotes[id]?.active ? snapshot.assetVotes[id].biasBps : null,
    ]),
  ),
});

export const reviewContextFromSnapshot = (snapshot: VotingSnapshot): ReviewContext => ({
  chainId: snapshot.chainId,
  account: requireVotingAccount(snapshot).address,
  epochId: snapshot.epoch.id,
  checkpointBlock: snapshot.epoch.checkpointBlock,
  checkpointedPowerShares: requireVotingAccount(snapshot).checkpointedPowerShares,
  liveShareBalance: requireVotingAccount(snapshot).liveShareBalance,
  shareDecimals: requireVotingAccount(snapshot).shareDecimals,
  sourceBlock: snapshot.blockNumber,
  currentBallotFingerprint: ballotFingerprintFromSnapshot(snapshot),
});

const requireVotingAccount = (snapshot: VotingSnapshot) => {
  if (!snapshot.account) {
    throw new Error("A connected account is required to create a vote review context");
  }
  return snapshot.account;
};

export const ballotFingerprintFromSnapshot = (snapshot: VotingSnapshot) =>
  [
    ...Object.entries(snapshot.layerVotes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, vote]) => `${id}:${vote.active ? `${vote.biasBps}:${vote.powerShares}` : "abstain"}`),
    ...Object.entries(snapshot.assetVotes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([id, vote]) => `${id}:${vote.active ? `${vote.biasBps}:${vote.powerShares}` : "abstain"}`),
  ].join("|");

export const ballotValue = (ballot: ScopedBallot): BiasBps | null =>
  ballot.active ? ballot.biasBps : null;

const valuesMatch = (
  current: BiasBps | null | undefined,
  proposed: BiasBps | null | undefined,
) => (current ?? null) === (proposed ?? null);

export const buildVoteOperations = (
  snapshot: VotingSnapshot,
  draft: VoteDraft,
  universe: VotingUniverse,
): VoteOperation[] => {
  const operations: VoteOperation[] = [];

  for (const layer of universe.layers) {
    const current = ballotValue(snapshot.layerVotes[layer.id]);
    const proposed = draft.layers[layer.id] ?? null;
    if (valuesMatch(current, proposed)) continue;
    operations.push(
      proposed === null
        ? { kind: "abstain-layer", layerId: layer.id }
        : { kind: "cast-layer", layerId: layer.id, biasBps: clampBiasBps(proposed) },
    );
  }

  for (const asset of universe.assets) {
    const current = snapshot.assetVotes[asset.id]
      ? ballotValue(snapshot.assetVotes[asset.id])
      : null;
    const proposed = draft.assets[asset.id] ?? null;
    if (valuesMatch(current, proposed)) continue;
    operations.push(
      proposed === null
        ? { kind: "abstain-asset", assetId: asset.id }
        : { kind: "cast-asset", assetId: asset.id, biasBps: clampBiasBps(proposed) },
    );
  }

  return operations;
};

export type VoteFlowKind = "submit" | "replace" | "neutralize" | "withdraw" | "unchanged";

const hasActiveBallot = (draft: VoteDraft) =>
  Object.values(draft.layers).some(isBallotActive) ||
  Object.values(draft.assets).some(isBallotActive);

const isNeutralDraft = (draft: VoteDraft) =>
  hasActiveBallot(draft) &&
  [...Object.values(draft.layers), ...Object.values(draft.assets)].every(
    (value) => !isBallotActive(value) || value === 0,
  );

export const getVoteFlowKind = (
  snapshot: VotingSnapshot,
  draft: VoteDraft,
  operations: readonly VoteOperation[],
): VoteFlowKind => {
  if (operations.length === 0) return "unchanged";
  const currentHasVote =
    Object.values(snapshot.layerVotes).some(({ active }) => active) ||
    Object.values(snapshot.assetVotes).some(({ active }) => active);
  if (!hasActiveBallot(draft)) return "withdraw";
  if (isNeutralDraft(draft)) return "neutralize";
  return currentHasVote ? "replace" : "submit";
};

export const applyAssetSignalToLayer = (
  draft: VoteDraft,
  asset: AssetDefinition,
): VoteDraft => {
  const layerBias = draft.layers[asset.layerId] ?? 0;
  const refinement = draft.assets[asset.id] ?? 0;
  const effective = addBiasBps(layerBias, refinement);

  return {
    layers: { ...draft.layers, [asset.layerId]: effective },
    assets: { ...draft.assets, [asset.id]: null },
  };
};

export const neutralizeDraft = (draft: VoteDraft, universe: VotingUniverse): VoteDraft => ({
  layers: Object.fromEntries(
    universe.layers.map(({ id }) => [id, isBallotActive(draft.layers[id]) ? 0 : null]),
  ) as Record<LayerId, BiasBps | null>,
  assets: Object.fromEntries(
    universe.assets.map(({ id }) => [id, isBallotActive(draft.assets[id]) ? 0 : null]),
  ),
});

export const withdrawDraft = (universe: VotingUniverse): VoteDraft => ({
  layers: Object.fromEntries(universe.layers.map(({ id }) => [id, null])) as Record<
    LayerId,
    null
  >,
  assets: Object.fromEntries(universe.assets.map(({ id }) => [id, null])),
});

export const filterAssets = (
  assets: readonly AssetDefinition[],
  query: string,
  layerId: LayerId | "all" = "all",
  refinements?: Record<AssetId, BiasBps | null>,
  onlyRefined = false,
) => {
  const normalized = query.trim().toLocaleLowerCase("en-US");
  return assets.filter((asset) => {
    if (layerId !== "all" && asset.layerId !== layerId) return false;
    if (onlyRefined && !isBallotActive(refinements?.[asset.id])) return false;
    return (
      normalized.length === 0 ||
      asset.symbol.toLocaleLowerCase("en-US").includes(normalized) ||
      asset.name.toLocaleLowerCase("en-US").includes(normalized)
    );
  });
};

export interface ProjectedAggregate extends AggregateState {
  changed: boolean;
}

export const projectLayerAggregate = (
  aggregate: AggregateState,
  current: ScopedBallot,
  proposed: BiasBps | null,
  proposedPowerShares: bigint,
): ProjectedAggregate => {
  const currentValue = ballotValue(current);
  if (valuesMatch(currentValue, proposed)) return { ...aggregate, changed: false };

  let weightedBiasShares = aggregate.weightedBiasShares;
  let participatingShares = aggregate.participatingShares;
  let voterCount = aggregate.voterCount;

  if (current.active) {
    weightedBiasShares -= BigInt(current.biasBps) * current.powerShares;
    participatingShares -= current.powerShares;
    voterCount -= 1n;
  }

  if (isBallotActive(proposed)) {
    weightedBiasShares += BigInt(clampBiasBps(proposed)) * proposedPowerShares;
    participatingShares += proposedPowerShares;
    voterCount += 1n;
  }

  if (participatingShares < 0n) participatingShares = 0n;
  if (voterCount < 0n) voterCount = 0n;

  const rawBiasBps = clampBiasBps(
    Number(truncatingDivide(weightedBiasShares, participatingShares)),
  );
  const participationBps = aggregate.eligibleShares === 0n
    ? 0
    : Number(
        truncatingDivide(participatingShares * 10_000n, aggregate.eligibleShares),
      );
  const quorumMet = participationBps >= aggregate.quorumBps;

  return {
    ...aggregate,
    weightedBiasShares,
    participatingShares,
    voterCount,
    rawBiasBps,
    qualifiedBiasBps: quorumMet ? rawBiasBps : 0,
    participationBps,
    quorumMet,
    changed: true,
  };
};

export const projectAllLayerAggregates = (
  snapshot: VotingSnapshot,
  draft: VoteDraft,
  universe: VotingUniverse,
): Record<LayerId, ProjectedAggregate> =>
  Object.fromEntries(
    universe.layers.map(({ id }) => [
      id,
      projectLayerAggregate(
        snapshot.layerAggregates[id],
        snapshot.layerVotes[id],
        draft.layers[id] ?? null,
        snapshot.account?.checkpointedPowerShares ?? 0n,
      ),
    ]),
  ) as Record<LayerId, ProjectedAggregate>;

export const operationKey = (operation: VoteOperation) =>
  operation.kind === "cast-layer" || operation.kind === "abstain-layer"
    ? `layer:${operation.layerId}`
    : `asset:${operation.assetId}`;

export const operationLabel = (
  operation: VoteOperation,
  universe: VotingUniverse,
) => {
  if (operation.kind === "cast-layer" || operation.kind === "abstain-layer") {
    const layer = universe.layers.find(({ id }) => id === operation.layerId);
    return `${layer?.name ?? operation.layerId} layer`;
  }
  const asset = universe.assets.find(({ id }) => id === operation.assetId);
  return asset ? `${asset.symbol} refinement` : operation.assetId;
};
