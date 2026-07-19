export type Address = `0x${string}`;
export type Hash = `0x${string}`;
export type Hex = `0x${string}`;

export interface BlockReference {
  number: bigint;
  hash: Hash;
  timestamp: bigint;
}

export interface TokenMetadata {
  address: Address;
  symbol: string;
  decimals: number;
}

export interface DeploymentConfig {
  id: string;
  chainId: number;
  chainName: string;
  vaultAddress: Address;
  asset: TokenMetadata;
  share: TokenMetadata;
  reward: TokenMetadata;
  rewardsAddress: Address;
  /** A protected vault entry point or router may be different from the vault. */
  vaultCallTargets: readonly Address[];
  nativeTokenSymbol: string;
  nativeTokenDecimals: number;
  explorerBaseUrl: string;
  finalityConfirmations: number;
  minimumDeadlineSeconds: number;
  maximumDeadlineSeconds: number;
}

export type WalletSession =
  | { status: "disconnected" }
  | { status: "connecting" }
  | {
      status: "connected";
      account: Address;
      chainId: number;
    };

export interface RewardCheckpoint {
  /** Opaque, stable identity supplied by the rewards adapter. */
  id: string;
  label: string;
  observedAt: BlockReference;
}

export interface PositionSnapshot {
  deploymentId: string;
  account: Address;
  observedAt: BlockReference;
  cakeBalance: bigint;
  /** `convertToAssets(cakeBalance)`, not guaranteed redeem proceeds. */
  cakeAssetValue: bigint;
  totalCakeSupply: bigint;
  walletAssetBalance: bigint;
  nativeGasBalance: bigint;
  claimableReward: bigint;
  rewardCheckpoint: RewardCheckpoint;
}

export interface DeploymentVerification {
  vaultAsset: Address;
  /** Vault address for ERC-4626, or `share()` for ERC-7575/7540 vaults. */
  vaultShare: Address;
  assetDecimals: number;
  shareDecimals: number;
  rewardDecimals: number;
  observedAt: BlockReference;
}

export type VaultAction = "deposit" | "mint" | "withdraw" | "redeem";

export type VaultCapability =
  | {
      mode: "atomic";
      supportedActions: readonly VaultAction[];
    }
  | {
      mode: "erc7540";
      direction: "deposit" | "redeem";
      interfaceId: "0xce3bbe50" | "0x620ee8e4";
    };

export interface VaultCapabilities {
  entry: VaultCapability;
  exit: VaultCapability;
}

export interface VaultIntent {
  action: VaultAction;
  amount: bigint;
  account: Address;
  receiver: Address;
  owner: Address;
  controller: Address;
}

export interface GasQuote {
  gasUnits: bigint;
  maxFeePerGas: bigint;
  maxCost: bigint;
  observedAt: BlockReference;
}

export type FeeDisclosure =
  | {
      kind: "itemized";
      lines: readonly {
        label: string;
        amount?: bigint;
        token?: TokenMetadata;
        rateBps?: number;
      }[];
    }
  | {
      kind: "included-unitemized";
      explanation: string;
    }
  | {
      kind: "verified-none";
      observedAt: BlockReference;
    };

export interface AllowanceRequirement {
  token: TokenMetadata;
  owner: Address;
  spender: Address;
  current: bigint;
  required: bigint;
  observedAt: BlockReference;
}

export type OnchainProtection =
  | {
      kind: "enforced";
      slippageBps: number;
      deadline: bigint;
      target: Address;
      limit:
        | { kind: "minimum-output"; amount: bigint }
        | { kind: "maximum-input"; amount: bigint };
    }
  | {
      kind: "unsupported";
      reason: string;
    };

interface QuoteBase {
  id: string;
  deploymentId: string;
  account: Address;
  observedAt: BlockReference;
  expiresAt: bigint;
  fee: FeeDisclosure;
  gas: GasQuote;
  allowance?: AllowanceRequirement;
  protection: OnchainProtection;
  /** Binds the acknowledgement and simulated calldata to this exact quote. */
  fingerprint: Hash;
}

export type AtomicQuote = QuoteBase &
  (
    | {
        execution: "atomic";
        action: "deposit";
        assetsIn: bigint;
        expectedSharesOut: bigint;
        maximumAssets: bigint;
      }
    | {
        execution: "atomic";
        action: "mint";
        sharesOut: bigint;
        expectedAssetsIn: bigint;
        maximumShares: bigint;
      }
    | {
        execution: "atomic";
        action: "withdraw";
        assetsOut: bigint;
        expectedSharesIn: bigint;
        maximumAssets: bigint;
      }
    | {
        execution: "atomic";
        action: "redeem";
        sharesIn: bigint;
        expectedAssetsOut: bigint;
        maximumShares: bigint;
      }
  );

export type AsyncRequestQuote = QuoteBase &
  (
    | {
        execution: "erc7540-request";
        action: "deposit";
        requestedAssets: bigint;
        indicativeShares?: bigint;
        requestMaximum?: bigint;
      }
    | {
        execution: "erc7540-request";
        action: "redeem";
        requestedShares: bigint;
        indicativeAssets?: bigint;
        requestMaximum?: bigint;
      }
  );

export type VaultQuote = AtomicQuote | AsyncRequestQuote;

export interface RiskAcknowledgement {
  termsVersion: string;
  quoteFingerprint: Hash;
  /** Client-recorded Unix time when the user confirmed the reviewed fingerprint. */
  acceptedAt: bigint;
}

export type ProtocolAction =
  | "approve"
  | VaultAction
  | "requestDeposit"
  | "requestRedeem"
  | "claimDeposit"
  | "claimMint"
  | "claimWithdraw"
  | "claimRedeem"
  | "claimRewards";
// `claimDeposit`…`claimRedeem` are lifecycle labels. ERC-7540 adapters map
// them to the standard overloaded deposit/mint/withdraw/redeem methods.

export type ExpectedEffect =
  | ({
      kind: "position-updated";
      account: Address;
      /** Sender expected in the canonical ERC-4626 event (EOA or protected router). */
      eventSender: Address;
    } & (
      | {
          action: "deposit";
          receiver: Address;
          assetsIn: bigint;
          minimumSharesOut: bigint;
        }
      | {
          action: "mint";
          receiver: Address;
          sharesOut: bigint;
          maximumAssetsIn: bigint;
        }
      | {
          action: "withdraw";
          receiver: Address;
          owner: Address;
          assetsOut: bigint;
          maximumSharesIn: bigint;
        }
      | {
          action: "redeem";
          receiver: Address;
          owner: Address;
          sharesIn: bigint;
          minimumAssetsOut: bigint;
        }
    ))
  | ({
      kind: "request-recorded";
      account: Address;
      eventSender: Address;
      controller: Address;
      owner: Address;
      /** Present only when a non-standard protected request entry point decoded it. */
      deadline: bigint;
      limit:
        | { kind: "minimum-output"; amount: bigint }
        | { kind: "maximum-input"; amount: bigint };
    } & (
      | { direction: "deposit"; requestedAssets: bigint }
      | { direction: "redeem"; requestedShares: bigint }
    ))
  | {
      kind: "request-claimed";
      account: Address;
      eventSender: Address;
      /** Standard ERC-7540 claims are controller-pool scoped, not request-ID scoped. */
      direction: "deposit" | "redeem";
      operation: VaultAction;
      controller: Address;
      receiver: Address;
      /** Exact assets and shares decoded/returned by the successful claim simulation. */
      assets: bigint;
      shares: bigint;
    }
  | {
      kind: "reward-checkpoint-advanced";
      account: Address;
      previousCheckpointId: string;
      receiver: Address;
      rewardToken: Address;
      claimableAmount: bigint;
    }
  | {
      kind: "allowance-at-least";
      token: Address;
      owner: Address;
      spender: Address;
      required: bigint;
    }
  | {
      kind: "allowance-equals";
      token: Address;
      owner: Address;
      spender: Address;
      amount: bigint;
    };

export interface PreparedCall<WalletRequest = unknown> {
  chainId: number;
  from: Address;
  to: Address;
  data: Hex;
  value: bigint;
  action: ProtocolAction;
  quoteFingerprint?: Hash;
  callFingerprint: Hash;
  /** Deadline decoded from calldata; not a client-only expiry label. */
  validUntil?: bigint;
  /**
   * Must be populated from decoded `data` and the simulation result, rather than
   * echoed from UI inputs. The coordinator compares it with the reviewed quote.
   */
  expectedEffect: ExpectedEffect;
  gas: GasQuote;
  walletRequest: WalletRequest;
}

export interface SimulationProof<WalletRequest = unknown> {
  call: PreparedCall<WalletRequest>;
  simulatedAt: BlockReference;
}

export interface ApprovalSimulationProof<WalletRequest = unknown>
  extends SimulationProof<WalletRequest> {
  /** The decoded ERC-20 `approve` return value from the simulation. */
  result: boolean;
}

export interface TransactionReplacement {
  reason: "repriced" | "replaced" | "cancelled";
  previousHash: Hash;
  transactionHash: Hash;
  sameSemanticCall: boolean;
}

export interface CanonicalReceipt {
  transactionHash: Hash;
  block: BlockReference;
  status: "success" | "reverted";
  confirmations: number;
  canonical: boolean;
  replacements: readonly TransactionReplacement[];
}

export interface EventReference {
  emitter: Address;
  transactionHash: Hash;
  block: BlockReference;
  logIndex: number;
}

export type ProtocolEvidence =
  | {
      kind: "position";
      action: VaultAction;
      caller: Address;
      receiver: Address;
      owner: Address;
      /** Exact canonical Deposit/Withdraw event amounts. */
      assets: bigint;
      shares: bigint;
      event: EventReference;
      position: PositionSnapshot;
    }
  | {
      kind: "request";
      direction: "deposit" | "redeem";
      caller: Address;
      controller: Address;
      owner: Address;
      requestedAmount: bigint;
      /** Decoded from the protected request calldata. */
      deadline: bigint;
      limit:
        | { kind: "minimum-output"; amount: bigint }
        | { kind: "maximum-input"; amount: bigint };
      event: EventReference;
      request: SettlementRequest;
    }
  | {
      kind: "settlement";
      direction: "deposit" | "redeem";
      operation: VaultAction;
      caller: Address;
      controller: Address;
      receiver: Address;
      assets: bigint;
      shares: bigint;
      event: EventReference;
      position: PositionSnapshot;
      /** Null means no active request row remains for this controller/direction. */
      request: SettlementRequest | null;
    }
  | {
      kind: "reward";
      account: Address;
      receiver: Address;
      rewardToken: Address;
      claimedAmount: bigint;
      previousCheckpointId: string;
      event: EventReference;
      position: PositionSnapshot;
      checkpoint: RewardCheckpoint;
    }
  | {
      kind: "allowance";
      token: Address;
      owner: Address;
      spender: Address;
      approvedAmount: bigint;
      event: EventReference;
      allowance: bigint;
    };

export type ProtocolVerification =
  | { status: "observed"; evidence: ProtocolEvidence }
  | { status: "pending" }
  | { status: "contradicted"; message: string };

export interface SettlementRequestKey {
  chainId: number;
  vault: Address;
  controller: Address;
  requestId: bigint;
}

export type SettlementRequest =
  | {
      key: SettlementRequestKey;
      direction: "deposit";
      sourceTransactionHash: Hash;
      status: "pending" | "claimable" | "mixed";
      pendingAssets: bigint;
      claimableAssets: bigint;
      observedAt: BlockReference;
    }
  | {
      key: SettlementRequestKey;
      direction: "redeem";
      sourceTransactionHash: Hash;
      status: "pending" | "claimable" | "mixed";
      pendingShares: bigint;
      claimableShares: bigint;
      observedAt: BlockReference;
    };

export type HistoryFinality =
  | "pending"
  | "confirmed"
  | "finalized"
  | "removed";

interface HistoryBase {
  id: string;
  chainId: number;
  deploymentId: string;
  account: Address;
  transactionHash: Hash;
  block: BlockReference;
  transactionIndex: number;
  logIndex: number;
  finality: HistoryFinality;
}

export type HistoryItem =
  | (HistoryBase & {
      kind: "deposit";
      operation?: "deposit" | "mint";
      phase: "atomic" | "async-claim";
      assets: bigint;
      shares: bigint;
    })
  | (HistoryBase & {
      kind: "deposit-request";
      requestId: bigint;
      assets: bigint;
    })
  | (HistoryBase & {
      kind: "withdrawal-request";
      requestId: bigint;
      shares: bigint;
    })
  | (HistoryBase & {
      kind: "withdrawal-claim";
      operation?: "withdraw" | "redeem";
      phase: "atomic" | "async-claim";
      assets: bigint;
      shares: bigint;
    })
  | (HistoryBase & {
      kind: "reward-claim";
      reward: bigint;
      checkpointLabel?: string;
    })
  | (HistoryBase & {
      kind: "vote";
      proposalId: string;
      weight?: bigint;
    })
  | (HistoryBase & {
      kind: "rebalance";
      rebalanceId: string;
      epoch?: bigint;
    });

export interface HistoryPage {
  deploymentId: string;
  chainId: number;
  account: Address;
  items: readonly HistoryItem[];
  nextCursor: string | null;
  anchor: BlockReference;
  indexedThrough: BlockReference;
}

export interface HistoryQuery {
  deploymentId: string;
  account: Address;
  first: number;
  after?: string;
}

export interface PositionGateway<WalletRequest = unknown> {
  verifyDeployment(signal?: AbortSignal): Promise<DeploymentVerification>;
  getCapabilities(signal?: AbortSignal): Promise<VaultCapabilities>;
  readPosition(account: Address, signal?: AbortSignal): Promise<PositionSnapshot>;
  readSettlementRequests(
    account: Address,
    signal?: AbortSignal,
  ): Promise<readonly SettlementRequest[]>;
  refreshSettlementRequest(
    key: SettlementRequestKey,
    signal?: AbortSignal,
  ): Promise<SettlementRequest | null>;
  quoteVaultAction(
    intent: VaultIntent,
    constraints: { slippageBps: number; deadline: bigint },
    signal?: AbortSignal,
  ): Promise<VaultQuote>;
  readAllowance(
    requirement: AllowanceRequirement,
    signal?: AbortSignal,
  ): Promise<bigint>;
  getCode(address: Address, signal?: AbortSignal): Promise<Hex>;
  simulateApproval(
    requirement: AllowanceRequirement,
    amount: bigint,
    signal?: AbortSignal,
  ): Promise<ApprovalSimulationProof<WalletRequest>>;
  simulateVaultAction(
    intent: VaultIntent,
    quote: VaultQuote,
    acknowledgement: RiskAcknowledgement,
    signal?: AbortSignal,
  ): Promise<SimulationProof<WalletRequest>>;
  simulateRewardClaim(
    position: PositionSnapshot,
    signal?: AbortSignal,
  ): Promise<SimulationProof<WalletRequest>>;
  simulateSettlementClaim(
    request: SettlementRequest,
    signal?: AbortSignal,
  ): Promise<SimulationProof<WalletRequest>>;
  sendTransaction(
    /** Submit the exact wallet request carried by this validated simulation proof. */
    call: PreparedCall<WalletRequest>,
    signal?: AbortSignal,
  ): Promise<Hash>;
  /**
   * Re-fetch the receipt block and compare its hash with the canonical block at
   * the configured confirmation depth. A mined receipt alone is insufficient.
   */
  waitForCanonicalReceipt(
    hash: Hash,
    options: {
      confirmations: number;
      callFingerprint: Hash;
      onReplacement?: (replacement: TransactionReplacement) => void;
      signal?: AbortSignal;
    },
  ): Promise<CanonicalReceipt>;
  /** Return only event/state evidence decoded from the canonical receipt path. */
  verifyProtocolEffect(
    effect: ExpectedEffect,
    receipt: CanonicalReceipt,
    signal?: AbortSignal,
  ): Promise<ProtocolVerification>;
  readHistory(query: HistoryQuery, signal?: AbortSignal): Promise<HistoryPage>;
}

export type FlowStage =
  | "idle"
  | "validating"
  | "approving"
  | "simulating"
  | "awaiting-signature"
  | "submitted"
  | "confirming"
  | "verifying"
  | "request-recorded"
  | "succeeded"
  | "failed";

export interface TransactionProgress {
  stage: FlowStage;
  message: string;
  transactionHash?: Hash;
  replacements?: readonly TransactionReplacement[];
  error?: import("./errors").FlowError;
}
