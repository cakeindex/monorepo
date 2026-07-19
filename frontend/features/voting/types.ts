export const BIAS_MIN_BPS = -10_000;
export const BIAS_MAX_BPS = 10_000;
export const BIAS_STEP_BPS = 500;

export type LayerId = "models" | "infrastructure" | "tooling" | "applications" | "services";
export type AssetId = string;
export type BiasBps = number;

export interface LayerDefinition {
  id: LayerId;
  contractIndex: number;
  name: string;
  shortName: string;
  description: string;
  accent: string;
}

export interface AssetDefinition {
  id: AssetId;
  symbol: string;
  name: string;
  layerId: LayerId;
  eligible: boolean;
}

export interface VotingUniverse {
  registryVersion: string;
  layers: readonly LayerDefinition[];
  assets: readonly AssetDefinition[];
}

export interface ScopedBallot {
  active: boolean;
  biasBps: BiasBps;
  powerShares: bigint;
}

export interface AggregateState {
  weightedBiasShares: bigint;
  participatingShares: bigint;
  eligibleShares: bigint;
  voterCount: bigint;
  rawBiasBps: BiasBps;
  qualifiedBiasBps: BiasBps;
  participationBps: number;
  quorumBps: number;
  quorumMet: boolean;
}

export interface EpochState {
  id: bigint;
  phase: "pending" | "voting" | "ready" | "expired";
  checkpointBlock: bigint;
  votingEndsAt: string;
  signalExpiresAt: string;
}

export interface AccountVotingState {
  address: `0x${string}`;
  shareDecimals: number;
  liveShareBalance: bigint;
  checkpointedPowerShares: bigint;
}

export interface VerifiedAccountingSummary {
  netPnlUsdMicros: bigint;
  feesUsdMicros: bigint;
  sourceBlock: bigint;
  transactionHash: `0x${string}`;
  explorerUrl?: string;
}

export type RebalancePhase =
  | "Idle"
  | "Cancelling"
  | "VerifyCancels"
  | "Closing"
  | "VerifyCloses"
  | "Opening"
  | "VerifyOpens"
  | "Finalizing"
  | "Aborting"
  | "VerifyAbort"
  | "Failed"
  | "Completed";

export interface RebalanceState {
  epochId: bigint;
  phase: RebalancePhase;
  lastCompletedAt: string | null;
  lastCompletionHash: `0x${string}` | null;
  lastCompletionExplorerUrl?: string;
  nextEligibleAt: string | null;
  nextEligibleReason: "onchain-timestamp" | "active-rebalance" | "unavailable";
  cooldownSeconds: number | null;
  accounting: VerifiedAccountingSummary | null;
}

export interface VotingSnapshot {
  chainId: number;
  blockNumber: bigint;
  observedAt: string;
  epoch: EpochState;
  account: AccountVotingState | null;
  layerVotes: Record<LayerId, ScopedBallot>;
  assetVotes: Record<AssetId, ScopedBallot>;
  layerAggregates: Record<LayerId, AggregateState>;
  assetAggregates: Record<AssetId, AggregateState>;
  rebalance: RebalanceState;
}

export interface VoteDraft {
  /** null means abstain; 0 is an explicit neutral ballot that counts for quorum. */
  layers: Record<LayerId, BiasBps | null>;
  /** Missing/null means no asset refinement. Asset refinements add to the layer signal. */
  assets: Record<AssetId, BiasBps | null>;
}

export type VoteOperation =
  | { kind: "cast-layer"; layerId: LayerId; biasBps: BiasBps }
  | { kind: "abstain-layer"; layerId: LayerId }
  | { kind: "cast-asset"; assetId: AssetId; biasBps: BiasBps }
  | { kind: "abstain-asset"; assetId: AssetId };

export interface ReviewContext {
  chainId: number;
  account: `0x${string}`;
  epochId: bigint;
  checkpointBlock: bigint;
  checkpointedPowerShares: bigint;
  liveShareBalance: bigint;
  shareDecimals: number;
  sourceBlock: bigint;
  currentBallotFingerprint: string;
}

export interface SimulatedVoteOperation {
  operation: VoteOperation;
  context: ReviewContext;
  requestId: string;
  expectedScopeFingerprint: string;
}

export type VoteReceipt =
  | {
      kind: "chain";
      operation: VoteOperation;
      transactionHash: `0x${string}`;
      blockNumber: bigint;
      explorerUrl: string;
    }
  | {
      kind: "preview";
      operation: VoteOperation;
      receiptId: string;
      blockNumber: bigint;
    };

export interface VotingCapabilities {
  kind: "scoped-additive-v1";
  participation: "per-scope";
  precedence: "additive";
  applyToLayer: "copy-effective-and-abstain-selected";
  atomicBallot: false;
}

export type VotingGatewayErrorCode =
  | "STALE_EPOCH"
  | "CHECKPOINT_POWER_CHANGED"
  | "LIVE_BALANCE_CHANGED"
  | "BALLOT_CHANGED"
  | "ACCOUNT_CHANGED"
  | "CHAIN_CHANGED"
  | "VOTING_CLOSED"
  | "WALLET_REJECTED"
  | "SIMULATION_REVERTED"
  | "TRANSACTION_REVERTED";

export class VotingGatewayError extends Error {
  constructor(
    public readonly code: VotingGatewayErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VotingGatewayError";
  }
}

export interface VotingGateway {
  readonly capabilities: VotingCapabilities;
  getSnapshot: () => VotingSnapshot;
  getServerSnapshot: () => VotingSnapshot;
  subscribe: (listener: () => void) => () => void;
  simulate: (
    operation: VoteOperation,
    context: ReviewContext,
  ) => Promise<SimulatedVoteOperation>;
  submit: (simulation: SimulatedVoteOperation) => Promise<VoteReceipt>;
}
