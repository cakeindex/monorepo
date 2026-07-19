export type CommitHash = string;

export interface ArtifactRef {
  path: string;
  sha256: string;
}

export type GateName = "mainnet-canary" | "significant-tvl";
export type FindingSeverity =
  | "critical"
  | "high"
  | "medium"
  | "low"
  | "informational";

export interface ReleaseEvidence {
  schemaVersion: 1;
  release: {
    id: string;
    requestedGate: GateName;
    finalCommit: CommitHash;
    createdAt: string;
  };
  scope: {
    commit: CommitHash;
    compiler: {
      name: "solc";
      version: string;
      settings: ArtifactRef;
    };
    dependencies: {
      manifests: ArtifactRef[];
      lockfiles: ArtifactRef[];
    };
    deployments: ArtifactRef;
    privilegedRoles: ArtifactRef;
    assetManifest: ArtifactRef;
    excludedComponents: ArtifactRef;
  };
  auditPackage: {
    protocolAdr: ArtifactRef;
    threatModel: ArtifactRef;
    invariants: ArtifactRef;
    accountingEquations: ArtifactRef;
    stateDiagrams: ArtifactRef;
    testMatrix: ArtifactRef;
    testResults: ArtifactRef;
    gasReport: ArtifactRef;
    sizeReport: ArtifactRef;
    knownLimitations: ArtifactRef;
    buildInstructions: ArtifactRef;
    simulatorFixtures: ArtifactRef[];
  };
  reviews: {
    triageReport: ArtifactRef;
    sources: ReviewSource[];
    findings: Finding[];
  };
  professionalAudit: {
    completed: boolean;
    auditor: string;
    scopeCommit: CommitHash;
    completedAt: string;
    report: ArtifactRef;
    approved: boolean;
    approvedBy: string;
    approvedAt: string;
    approvalEvidence: ArtifactRef;
  };
  controls: {
    sourceVerification: SourceVerification;
    governance: GovernanceControls;
    caps: CapControls;
    keepers: KeeperControls;
    monitoring: MonitoringControls;
    incidentResponse: IncidentControls;
    withdrawalDrill: WithdrawalDrill;
    significantTvlGuard: SignificantTvlGuard;
    canary: CanaryControls;
  };
}

export interface ReviewSource {
  id: string;
  type: "static-analysis" | "manual-review" | "professional-audit";
  name: string;
  versionOrRevision: string;
  scopeCommit: CommitHash;
  completedAt: string;
  report: ArtifactRef;
  findingIds: string[];
}

export interface Finding {
  id: string;
  sourceId: string;
  severity: FindingSeverity;
  owner: string;
  status: "open" | "accepted" | "resolved";
  tracking: ArtifactRef;
  resolutionCommit?: CommitHash;
  retest?: {
    status: "passed" | "failed";
    commit: CommitHash;
    testedAt: string;
    evidence: ArtifactRef;
  };
  riskAcceptance?: {
    approvedBy: string;
    expiresAt: string;
    evidence: ArtifactRef;
  };
}

export interface SourceVerification {
  verified: boolean;
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  freshnessWindowSeconds: number;
  deployments: Array<{
    name: string;
    address: string;
    chainId: 999;
    verifiedAt: string;
    evidence: ArtifactRef;
  }>;
}

export interface GovernanceControls {
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  freshnessWindowSeconds: number;
  observedAt: string;
  policy: ArtifactRef;
  multisig: {
    active: boolean;
    address: string;
    threshold: number;
    signerCount: number;
    signerTopology: ArtifactRef;
    evidence: ArtifactRef;
  };
  timelock: {
    active: boolean;
    address: string;
    delaySeconds: number;
    policyMinimumDelaySeconds: number;
    evidence: ArtifactRef;
  };
}

export interface CapControls {
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  approved: boolean;
  approvedBy: string;
  approvedAt: string;
  freshnessWindowSeconds: number;
  policy: ArtifactRef;
  canaryTvl: {
    guardAddress: string;
    chainId: 999;
    accountingAsset: string;
    decimals: number;
    unit: "accounting-asset-base-units";
    configuredMaximumTvl: string;
    riskApprovedMaximumTvl: string;
    observedAt: string;
    configuration: ArtifactRef;
    evidence: ArtifactRef;
  };
  entries: CapEntry[];
}

interface CapEntryCommon {
  asset: string;
  chainId: 999;
  decimals: number;
  configuredCap: string;
  riskApprovedMaximum: string;
  observedAt: string;
  evidence: ArtifactRef;
}

export type CapEntry = CapEntryCommon &
  (
    | {
        kind: "erc20";
        address: string;
        hypercoreIndex?: never;
        hypercoreIndexType?: never;
        linkedEvmAddress?: never;
        unit: "token-base-units";
      }
    | {
        kind: "native";
        address?: never;
        hypercoreIndex?: never;
        hypercoreIndexType?: never;
        linkedEvmAddress?: never;
        unit: "native-base-units";
      }
    | {
        kind: "hypercore";
        address?: never;
        hypercoreIndex: number;
        hypercoreIndexType: "asset" | "token";
        linkedEvmAddress?: string;
        unit: "hypercore-asset-base-units";
      }
  );

export interface KeeperControls {
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  fundingAsset: {
    kind: "native";
    symbol: "HYPE";
    chainId: 999;
    decimals: 18;
    unit: "native-base-units";
  };
  requiredCount: number;
  freshnessWindowSeconds: number;
  keepers: Array<{
    id: string;
    operator: string;
    address: string;
    enabled: boolean;
    balance: string;
    minimumRequiredBalance: string;
    observedAt: string;
    evidence: ArtifactRef;
  }>;
}

export interface MonitoringControls {
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  enabled: boolean;
  maxAlertTestAgeSeconds: number;
  dashboards: ArtifactRef[];
  alertRoutes: Array<{
    id: string;
    enabled: boolean;
    evidence: ArtifactRef;
  }>;
  lastAlertTest: {
    passed: boolean;
    testedAt: string;
    evidence: ArtifactRef;
  };
}

export interface IncidentControls {
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  freshnessWindowSeconds: number;
  observedAt: string;
  riskMode: "normal" | "withdraw-only" | "incident-response" | "recovery-canary";
  activeIncidentCount: number;
  incidentLedger: ArtifactRef;
  recoveryDecision?: {
    approved: true;
    commit: CommitHash;
    deploymentId: string;
    priorOperationalEpoch: string;
    newOperationalEpoch: string;
    canaryPlanSha256: string;
    canaryConfigurationSha256: string;
    approvedBy: string;
    approvedAt: string;
    evidence: ArtifactRef;
  };
  onCallConfigured: boolean;
  maxTestAgeSeconds: number;
  runbook: ArtifactRef;
  onCallEvidence: ArtifactRef;
  rollbackPlan: ArtifactRef;
  withdrawOnlyModeTest: {
    passed: boolean;
    commit: CommitHash;
    testedAt: string;
    evidence: ArtifactRef;
  };
}

export interface WithdrawalDrill {
  passed: boolean;
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  completedAt: string;
  maxAgeSeconds: number;
  evidence: ArtifactRef;
}

export interface SignificantTvlGuard {
  enforced: boolean;
  auditCompletionRequired: boolean;
  auditApprovalRequired: boolean;
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  freshnessWindowSeconds: number;
  observedAt: string;
  mode: "locked";
  evidence: ArtifactRef;
  activationProposal?: {
    guardAddress: string;
    chainId: 999;
    deploymentId: string;
    currentOperationalEpoch: string;
    proposedOperationalEpoch: string;
    proposedLimit: string;
    accountingAsset: string;
    decimals: number;
    unit: "accounting-asset-base-units";
    riskApprovedMaximum: string;
    approvedBy: string;
    approvedAt: string;
    configuration: ArtifactRef;
    executionPayload: ArtifactRef;
    encodingVerification: ArtifactRef;
    approvalEvidence: ArtifactRef;
  };
}

export interface CanaryCriterion {
  id: string;
  metric: string;
  comparator: "lt" | "lte" | "eq" | "gte" | "gt";
  threshold: string;
  observationWindowSeconds: number;
  action: "continue" | "rollback" | "withdraw-only";
}

export interface CanaryCriterionResult {
  criterionId: string;
  action: "continue" | "rollback" | "withdraw-only";
  decisionValue: string;
  observedFrom: string;
  observedUntil: string;
  evidence: ArtifactRef;
}

export interface CanaryControls {
  commit: CommitHash;
  deploymentId: string;
  operationalEpoch: string;
  guardAddress: string;
  chainId: 999;
  accountingAsset: string;
  decimals: number;
  unit: "accounting-asset-base-units";
  status: "not-started" | "in-progress" | "completed";
  durationSeconds: number;
  policyMinimumDurationSeconds: number;
  minimumActivityCount: number;
  maximumTvl: string;
  riskApprovedMaximumTvl: string;
  configuration: ArtifactRef;
  plan: ArtifactRef;
  successCriteria: CanaryCriterion[];
  rollbackCriteria: CanaryCriterion[];
  withdrawOnlyCriteria: CanaryCriterion[];
  startedAt?: string;
  completedAt?: string;
  outcome?: "passed" | "failed";
  resultEvidence?: ArtifactRef;
  observedActivityCount?: number;
  activityEvidence?: ArtifactRef;
  criterionResults?: CanaryCriterionResult[];
  mainnetCanaryGate?: {
    releaseId: string;
    deploymentId: string;
    operationalEpoch: string;
    evaluatedAt: string;
    manifest: ArtifactRef;
    result: ArtifactRef;
    signature: ArtifactRef;
    keyId: string;
  };
  startDecision?: {
    approved: true;
    deploymentId: string;
    operationalEpoch: string;
    phaseOneReleaseId: string;
    phaseOneManifestSha256: string;
    phaseOneResultSha256: string;
    phaseOneSignatureSha256: string;
    phaseOneKeyId: string;
    operationalFingerprint: string;
    approvedBy: string;
    approvedAt: string;
    evidence: ArtifactRef;
  };
}

export interface GateError {
  code: string;
  path: string;
  message: string;
}

export interface GateResult {
  schemaVersion: 1;
  verdict: "pass" | "fail";
  requestedGate: GateName | null;
  releaseId: string | null;
  deploymentId: string | null;
  operationalEpoch: string | null;
  evaluatedAt: string | null;
  manifestSha256: string | null;
  operationalFingerprint: string | null;
  expectedCommit: string;
  checkedArtifactCount: number;
  errors: GateError[];
}

export interface ValidationOptions {
  expectedCommit: string;
  manifestPath: string;
  now?: Date;
  manifestSha256?: string;
  phaseOnePublicKeyPem?: string;
}
