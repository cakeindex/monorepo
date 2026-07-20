import { PREVIEW_UNIVERSE } from "./catalog";
import { ballotFingerprintFromSnapshot, projectLayerAggregate } from "./model";
import {
  type AggregateState,
  type AssetId,
  type LayerId,
  type ReviewContext,
  type ScopedBallot,
  type SimulatedVoteOperation,
  type VoteOperation,
  type VoteReceipt,
  type VotingGateway,
  VotingGatewayError,
  type VotingSnapshot,
} from "./types";

const CAKE = 10n ** 18n;
const shares = (whole: number) => BigInt(whole) * CAKE;
const PREVIEW_ACCOUNT = "0x71C4a31C7a9d20aACF3848cD2a7425A5f791d93d" as const;

const emptyBallot = (): ScopedBallot => ({
  active: false,
  biasBps: 0,
  powerShares: 0n,
});

const ballot = (biasBps: number): ScopedBallot => ({
  active: true,
  biasBps,
  powerShares: shares(12_480),
});

const aggregate = (
  biasBps: number,
  participating: number,
  voterCount: number,
  quorumBps = 2_000,
): AggregateState => {
  const participatingShares = shares(participating);
  const eligibleShares = shares(2_400_000);
  const participationBps = Number(
    (participatingShares * 10_000n) / eligibleShares,
  );
  return {
    weightedBiasShares: BigInt(biasBps) * participatingShares,
    participatingShares,
    eligibleShares,
    voterCount: BigInt(voterCount),
    rawBiasBps: biasBps,
    qualifiedBiasBps: participationBps >= quorumBps ? biasBps : 0,
    participationBps,
    quorumBps,
    quorumMet: participationBps >= quorumBps,
  };
};

const layerVotes: Record<LayerId, ScopedBallot> = {
  models: ballot(1_500),
  infrastructure: ballot(-500),
  tooling: ballot(0),
  applications: ballot(2_500),
  services: emptyBallot(),
};

const assetVotes = Object.fromEntries(
  PREVIEW_UNIVERSE.assets.map(({ id }) => [id, emptyBallot()]),
) as Record<AssetId, ScopedBallot>;
assetVotes["infrastructure:render"] = ballot(-1_000);
assetVotes["applications:virtual"] = ballot(2_000);

const assetAggregates = Object.fromEntries(
  PREVIEW_UNIVERSE.assets.map(({ id }, index) => [
    id,
    aggregate(
      ((index % 9) - 4) * 140,
      304_800 + (index % 7) * 9_600,
      540 + (index % 11) * 13,
      1_200,
    ),
  ]),
) as Record<AssetId, AggregateState>;

const INITIAL_SNAPSHOT: VotingSnapshot = {
  chainId: 999,
  blockNumber: 12_984_221n,
  observedAt: "2026-07-18T18:42:00.000Z",
  epoch: {
    id: 42n,
    phase: "voting",
    checkpointBlock: 12_940_008n,
    votingEndsAt: "2026-07-22T20:00:00.000Z",
    signalExpiresAt: "2026-07-29T20:00:00.000Z",
  },
  account: {
    address: PREVIEW_ACCOUNT,
    shareDecimals: 18,
    liveShareBalance: shares(12_980),
    checkpointedPowerShares: shares(12_480),
  },
  layerVotes,
  assetVotes,
  layerAggregates: {
    models: aggregate(850, 628_800, 1_248),
    infrastructure: aggregate(-320, 544_800, 1_083),
    tooling: aggregate(120, 429_600, 904),
    applications: aggregate(1_140, 688_800, 1_362),
    services: aggregate(-610, 499_200, 997),
  },
  assetAggregates,
  rebalance: {
    epochId: 41n,
    phase: "VerifyOpens",
    lastCompletedAt: "2026-07-16T09:32:00.000Z",
    lastCompletionHash:
      "0xb719e79da7e90e50acefcbe58ca314cf6ba3e31708cd7f020ef6b6d615381f24",
    nextEligibleAt: null,
    nextEligibleReason: "active-rebalance",
    cooldownSeconds: 86_400,
    accounting: null,
  },
};

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => globalThis.setTimeout(resolve, milliseconds));

const contextMismatch = (
  snapshot: VotingSnapshot,
  context: ReviewContext,
  includeBallotFingerprint: boolean,
): VotingGatewayError | null => {
  if (snapshot.chainId !== context.chainId) {
    return new VotingGatewayError(
      "CHAIN_CHANGED",
      "The connected network changed after review.",
    );
  }
  if (!snapshot.account || snapshot.account.address !== context.account) {
    return new VotingGatewayError(
      "ACCOUNT_CHANGED",
      "The connected account changed after review.",
    );
  }
  if (snapshot.epoch.id !== context.epochId) {
    return new VotingGatewayError(
      "STALE_EPOCH",
      "A new voting epoch started after review.",
    );
  }
  if (snapshot.epoch.checkpointBlock !== context.checkpointBlock) {
    return new VotingGatewayError(
      "STALE_EPOCH",
      "The epoch checkpoint changed after review.",
    );
  }
  if (snapshot.epoch.phase !== "voting") {
    return new VotingGatewayError(
      "VOTING_CLOSED",
      "This epoch is no longer accepting votes.",
    );
  }
  if (
    snapshot.account.checkpointedPowerShares !== context.checkpointedPowerShares
  ) {
    return new VotingGatewayError(
      "CHECKPOINT_POWER_CHANGED",
      "Checkpointed voting power changed after review.",
    );
  }
  if (snapshot.account.liveShareBalance !== context.liveShareBalance) {
    return new VotingGatewayError(
      "LIVE_BALANCE_CHANGED",
      "The live CAKE balance changed after review. Checkpoint power must be refreshed.",
    );
  }
  if (snapshot.account.shareDecimals !== context.shareDecimals) {
    return new VotingGatewayError(
      "ACCOUNT_CHANGED",
      "The connected share token metadata changed after review.",
    );
  }
  if (
    includeBallotFingerprint &&
    ballotFingerprintFromSnapshot(snapshot) !== context.currentBallotFingerprint
  ) {
    return new VotingGatewayError(
      "BALLOT_CHANGED",
      "A confirmed ballot changed after review. The remaining writes were not sent.",
    );
  }
  return null;
};

const scopeFingerprint = (
  snapshot: VotingSnapshot,
  operation: VoteOperation,
) => {
  const ballot =
    operation.kind === "cast-layer" || operation.kind === "abstain-layer"
      ? snapshot.layerVotes[operation.layerId]
      : snapshot.assetVotes[operation.assetId];
  return ballot?.active
    ? `active:${ballot.biasBps}:${ballot.powerShares}`
    : "abstain";
};

export class PreviewVotingGateway implements VotingGateway {
  readonly capabilities = {
    kind: "scoped-additive-v1",
    participation: "per-scope",
    precedence: "additive",
    applyToLayer: "copy-effective-and-abstain-selected",
    atomicBallot: false,
  } as const;

  private snapshot: VotingSnapshot;
  private readonly listeners = new Set<() => void>();
  private requestSequence = 0;
  private receiptSequence = 0;

  constructor(chainId: 998 | 999 = 999) {
    this.snapshot = { ...structuredClone(INITIAL_SNAPSHOT), chainId };
  }

  getSnapshot = () => this.snapshot;

  getServerSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async simulate(
    operation: VoteOperation,
    context: ReviewContext,
  ): Promise<SimulatedVoteOperation> {
    await wait(180);
    const mismatch = contextMismatch(this.snapshot, context, true);
    if (mismatch) throw mismatch;
    this.requestSequence += 1;
    return {
      operation,
      context,
      requestId: `preview-simulation-${this.requestSequence}`,
      expectedScopeFingerprint: scopeFingerprint(this.snapshot, operation),
    };
  }

  async submit(simulation: SimulatedVoteOperation): Promise<VoteReceipt> {
    const mismatch = contextMismatch(this.snapshot, simulation.context, false);
    if (mismatch) throw mismatch;
    if (
      scopeFingerprint(this.snapshot, simulation.operation) !==
      simulation.expectedScopeFingerprint
    ) {
      throw new VotingGatewayError(
        "BALLOT_CHANGED",
        "This scope changed after simulation. Confirmed writes were kept and the queue stopped.",
      );
    }
    await wait(420);

    this.applyOperation(simulation.operation);
    this.receiptSequence += 1;
    this.snapshot = {
      ...this.snapshot,
      blockNumber: this.snapshot.blockNumber + 1n,
      observedAt: new Date().toISOString(),
    };
    this.emit();

    return {
      kind: "preview",
      operation: simulation.operation,
      receiptId: `PREVIEW-${this.snapshot.epoch.id}-${this.receiptSequence}`,
      blockNumber: this.snapshot.blockNumber,
    };
  }

  private applyOperation(operation: VoteOperation) {
    const powerShares = this.snapshot.account?.checkpointedPowerShares;
    if (powerShares === undefined) {
      throw new VotingGatewayError(
        "ACCOUNT_CHANGED",
        "The wallet disconnected before the transaction was submitted.",
      );
    }

    if (operation.kind === "cast-layer" || operation.kind === "abstain-layer") {
      const current = this.snapshot.layerVotes[operation.layerId];
      const proposed =
        operation.kind === "cast-layer" ? operation.biasBps : null;
      const projected = projectLayerAggregate(
        this.snapshot.layerAggregates[operation.layerId],
        current,
        proposed,
        powerShares,
      );
      const { changed: _changed, ...nextAggregate } = projected;
      void _changed;
      this.snapshot = {
        ...this.snapshot,
        layerVotes: {
          ...this.snapshot.layerVotes,
          [operation.layerId]:
            proposed === null
              ? emptyBallot()
              : { active: true, biasBps: proposed, powerShares },
        },
        layerAggregates: {
          ...this.snapshot.layerAggregates,
          [operation.layerId]: nextAggregate,
        },
      };
      return;
    }

    const current =
      this.snapshot.assetVotes[operation.assetId] ?? emptyBallot();
    const proposed = operation.kind === "cast-asset" ? operation.biasBps : null;
    const projected = projectLayerAggregate(
      this.snapshot.assetAggregates[operation.assetId],
      current,
      proposed,
      powerShares,
    );
    const { changed: _changed, ...nextAggregate } = projected;
    void _changed;
    this.snapshot = {
      ...this.snapshot,
      assetVotes: {
        ...this.snapshot.assetVotes,
        [operation.assetId]:
          proposed === null
            ? emptyBallot()
            : { active: true, biasBps: proposed, powerShares },
      },
      assetAggregates: {
        ...this.snapshot.assetAggregates,
        [operation.assetId]: nextAggregate,
      },
    };
  }

  private emit() {
    for (const listener of this.listeners) listener();
  }
}

export const createPreviewVotingGateway = (chainId: 998 | 999 = 999) =>
  new PreviewVotingGateway(chainId);
