import { createHash, createPublicKey, verify as verifySignature } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import { parseStrictJson } from "./strict-json";
import type {
  ArtifactRef,
  Finding,
  GateError,
  GateName,
  GateResult,
  ReleaseEvidence,
  ValidationOptions,
} from "./types";

type SchemaNode =
  | {
      kind: "object";
      required: Record<string, SchemaNode>;
      optional: Record<string, SchemaNode>;
    }
  | { kind: "array"; items: SchemaNode; minItems: number }
  | {
      kind: "string";
      minLength: number;
      maxLength: number;
      pattern?: RegExp;
      values?: readonly string[];
    }
  | { kind: "integer"; minimum: number; maximum: number }
  | { kind: "boolean" }
  | { kind: "literal"; value: string | number | boolean }
  | { kind: "artifact" };

interface ArtifactUse {
  path: string;
  ref: ArtifactRef;
}

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const ADDRESS_PATTERN = /^0x(?!0{40}$)[0-9a-fA-F]{40}$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const PINNED_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+:-]{0,127}$/;
const SOLC_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:\+commit\.[0-9a-fA-F]{8})?$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const UINT_PATTERN = /^(?:0|[1-9]\d*)$/;
const ARTIFACT_PATH_PATTERN = /^(?!\/)(?!.*\\)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\/\/)[^\0]+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const MAX_SAFE_SECONDS = 315_360_000;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_PHASE_ONE_RESULT_BYTES = 1024 * 1024;
const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;

const text = (
  pattern?: RegExp,
  minLength = 1,
  maxLength = 512,
): SchemaNode => ({ kind: "string", minLength, maxLength, pattern });
const humanText = text(/^(?=\S(?:.*\S)?$)[^\r\n]+$/, 1, 128);
const oneOf = (values: readonly string[]): SchemaNode => ({
  kind: "string",
  minLength: 1,
  maxLength: 128,
  values,
});
const integer = (minimum = 0, maximum = Number.MAX_SAFE_INTEGER): SchemaNode => ({
  kind: "integer",
  minimum,
  maximum,
});
const boolean: SchemaNode = { kind: "boolean" };
const artifact: SchemaNode = { kind: "artifact" };
const array = (items: SchemaNode, minItems = 0): SchemaNode => ({
  kind: "array",
  items,
  minItems,
});
const object = (
  required: Record<string, SchemaNode>,
  optional: Record<string, SchemaNode> = {},
): SchemaNode => ({ kind: "object", required, optional });

const commit = text(COMMIT_PATTERN, 40, 40);
const address = text(ADDRESS_PATTERN, 42, 42);
const identifier = text(IDENTIFIER_PATTERN, 1, 128);
const timestamp = text(TIMESTAMP_PATTERN, 20, 20);
const uintString = text(UINT_PATTERN, 1, 256);
const seconds = integer(1, MAX_SAFE_SECONDS);

const reviewSourceSchema = object({
  id: identifier,
  type: oneOf(["static-analysis", "manual-review", "professional-audit"]),
  name: humanText,
  versionOrRevision: text(PINNED_VERSION_PATTERN, 1, 128),
  scopeCommit: commit,
  completedAt: timestamp,
  report: artifact,
  findingIds: array(identifier),
});

const findingSchema = object(
  {
    id: identifier,
    sourceId: identifier,
    severity: oneOf(["critical", "high", "medium", "low", "informational"]),
    owner: humanText,
    status: oneOf(["open", "accepted", "resolved"]),
    tracking: artifact,
  },
  {
    resolutionCommit: commit,
    retest: object({
      status: oneOf(["passed", "failed"]),
      commit,
      testedAt: timestamp,
      evidence: artifact,
    }),
    riskAcceptance: object({
      approvedBy: humanText,
      expiresAt: timestamp,
      evidence: artifact,
    }),
  },
);

const criterionSchema = object({
  id: identifier,
  metric: humanText,
  comparator: oneOf(["lt", "lte", "eq", "gte", "gt"]),
  threshold: uintString,
  observationWindowSeconds: seconds,
  action: oneOf(["continue", "rollback", "withdraw-only"]),
});

const criterionResultSchema = object({
  criterionId: identifier,
  action: oneOf(["continue", "rollback", "withdraw-only"]),
  decisionValue: uintString,
  observedFrom: timestamp,
  observedUntil: timestamp,
  evidence: artifact,
});

const activationConfigurationSchema = object({
  schemaVersion: { kind: "literal", value: 1 },
  commit,
  deploymentId: identifier,
  currentOperationalEpoch: identifier,
  proposedOperationalEpoch: identifier,
  guardAddress: address,
  chainId: { kind: "literal", value: 999 },
  accountingAsset: address,
  decimals: integer(0, 255),
  unit: { kind: "literal", value: "accounting-asset-base-units" },
  proposedLimit: uintString,
  riskApprovedMaximum: uintString,
  approvedBy: humanText,
  approvedAt: timestamp,
  executionPayloadSha256: text(SHA256_PATTERN, 64, 64),
  encodingVerificationSha256: text(SHA256_PATTERN, 64, 64),
  approvalEvidenceSha256: text(SHA256_PATTERN, 64, 64),
});

const RELEASE_EVIDENCE_SCHEMA: SchemaNode = object({
  schemaVersion: { kind: "literal", value: 1 },
  release: object({
    id: identifier,
    requestedGate: oneOf(["mainnet-canary", "significant-tvl"]),
    finalCommit: commit,
    createdAt: timestamp,
  }),
  scope: object({
    commit,
    compiler: object({
      name: { kind: "literal", value: "solc" },
      version: text(SOLC_VERSION_PATTERN, 5, 64),
      settings: artifact,
    }),
    dependencies: object({
      manifests: array(artifact, 1),
      lockfiles: array(artifact, 1),
    }),
    deployments: artifact,
    privilegedRoles: artifact,
    assetManifest: artifact,
    excludedComponents: artifact,
  }),
  auditPackage: object({
    protocolAdr: artifact,
    threatModel: artifact,
    invariants: artifact,
    accountingEquations: artifact,
    stateDiagrams: artifact,
    testMatrix: artifact,
    testResults: artifact,
    gasReport: artifact,
    sizeReport: artifact,
    knownLimitations: artifact,
    buildInstructions: artifact,
    simulatorFixtures: array(artifact, 1),
  }),
  reviews: object({
    triageReport: artifact,
    sources: array(reviewSourceSchema, 3),
    findings: array(findingSchema),
  }),
  professionalAudit: object({
    completed: boolean,
    auditor: humanText,
    scopeCommit: commit,
    completedAt: timestamp,
    report: artifact,
    approved: boolean,
    approvedBy: humanText,
    approvedAt: timestamp,
    approvalEvidence: artifact,
  }),
  controls: object({
    sourceVerification: object({
      verified: boolean,
      commit,
      deploymentId: identifier,
      operationalEpoch: identifier,
      freshnessWindowSeconds: seconds,
      deployments: array(
        object({
          name: identifier,
          address,
          chainId: { kind: "literal", value: 999 },
          verifiedAt: timestamp,
          evidence: artifact,
        }),
        1,
      ),
    }),
    governance: object({
      commit,
      deploymentId: identifier,
      operationalEpoch: identifier,
      freshnessWindowSeconds: seconds,
      observedAt: timestamp,
      policy: artifact,
      multisig: object({
        active: boolean,
        address,
        threshold: integer(1, 1024),
        signerCount: integer(1, 1024),
        signerTopology: artifact,
        evidence: artifact,
      }),
      timelock: object({
        active: boolean,
        address,
        delaySeconds: seconds,
        policyMinimumDelaySeconds: seconds,
        evidence: artifact,
      }),
    }),
    caps: object({
      commit,
      deploymentId: identifier,
      operationalEpoch: identifier,
      approved: boolean,
      approvedBy: humanText,
      approvedAt: timestamp,
      freshnessWindowSeconds: seconds,
      policy: artifact,
      canaryTvl: object({
        guardAddress: address,
        chainId: { kind: "literal", value: 999 },
        accountingAsset: address,
        decimals: integer(0, 255),
        unit: { kind: "literal", value: "accounting-asset-base-units" },
        configuredMaximumTvl: uintString,
        riskApprovedMaximumTvl: uintString,
        observedAt: timestamp,
        configuration: artifact,
        evidence: artifact,
      }),
      entries: array(
        object(
          {
            asset: identifier,
            kind: oneOf(["erc20", "native", "hypercore"]),
            chainId: { kind: "literal", value: 999 },
            decimals: integer(0, 255),
            unit: oneOf([
              "token-base-units",
              "native-base-units",
              "hypercore-asset-base-units",
            ]),
            configuredCap: uintString,
            riskApprovedMaximum: uintString,
            observedAt: timestamp,
            evidence: artifact,
          },
          {
            address,
            hypercoreIndex: integer(0, Number.MAX_SAFE_INTEGER),
            hypercoreIndexType: oneOf(["asset", "token"]),
            linkedEvmAddress: address,
          },
        ),
        1,
      ),
    }),
    keepers: object({
      commit,
      deploymentId: identifier,
      operationalEpoch: identifier,
      fundingAsset: object({
        kind: { kind: "literal", value: "native" },
        symbol: { kind: "literal", value: "HYPE" },
        chainId: { kind: "literal", value: 999 },
        decimals: { kind: "literal", value: 18 },
        unit: { kind: "literal", value: "native-base-units" },
      }),
      requiredCount: integer(2, 1024),
      freshnessWindowSeconds: seconds,
      keepers: array(
        object({
          id: identifier,
          operator: humanText,
          address,
          enabled: boolean,
          balance: uintString,
          minimumRequiredBalance: uintString,
          observedAt: timestamp,
          evidence: artifact,
        }),
        2,
      ),
    }),
    monitoring: object({
      commit,
      deploymentId: identifier,
      operationalEpoch: identifier,
      enabled: boolean,
      maxAlertTestAgeSeconds: seconds,
      dashboards: array(artifact, 1),
      alertRoutes: array(
        object({
          id: identifier,
          enabled: boolean,
          evidence: artifact,
        }),
        1,
      ),
      lastAlertTest: object({
        passed: boolean,
        testedAt: timestamp,
        evidence: artifact,
      }),
    }),
    incidentResponse: object(
      {
        commit,
        deploymentId: identifier,
        operationalEpoch: identifier,
        freshnessWindowSeconds: seconds,
        observedAt: timestamp,
        riskMode: oneOf(["normal", "withdraw-only", "incident-response", "recovery-canary"]),
        activeIncidentCount: integer(0, 1_000_000),
        incidentLedger: artifact,
        onCallConfigured: boolean,
        maxTestAgeSeconds: seconds,
        runbook: artifact,
        onCallEvidence: artifact,
        rollbackPlan: artifact,
        withdrawOnlyModeTest: object({
          passed: boolean,
          commit,
          testedAt: timestamp,
          evidence: artifact,
        }),
      },
      {
        recoveryDecision: object({
          approved: { kind: "literal", value: true },
          commit,
          deploymentId: identifier,
          priorOperationalEpoch: identifier,
          newOperationalEpoch: identifier,
          canaryPlanSha256: text(SHA256_PATTERN, 64, 64),
          canaryConfigurationSha256: text(SHA256_PATTERN, 64, 64),
          approvedBy: humanText,
          approvedAt: timestamp,
          evidence: artifact,
        }),
      },
    ),
    withdrawalDrill: object({
      passed: boolean,
      commit,
      deploymentId: identifier,
      operationalEpoch: identifier,
      completedAt: timestamp,
      maxAgeSeconds: seconds,
      evidence: artifact,
    }),
    significantTvlGuard: object(
      {
        enforced: boolean,
        auditCompletionRequired: boolean,
        auditApprovalRequired: boolean,
        commit,
        deploymentId: identifier,
        operationalEpoch: identifier,
        freshnessWindowSeconds: seconds,
        observedAt: timestamp,
        mode: { kind: "literal", value: "locked" },
        evidence: artifact,
      },
      {
        activationProposal: object({
          guardAddress: address,
          chainId: { kind: "literal", value: 999 },
          deploymentId: identifier,
          currentOperationalEpoch: identifier,
          proposedOperationalEpoch: identifier,
          proposedLimit: uintString,
          accountingAsset: address,
          decimals: integer(0, 255),
          unit: { kind: "literal", value: "accounting-asset-base-units" },
          riskApprovedMaximum: uintString,
          approvedBy: humanText,
          approvedAt: timestamp,
          configuration: artifact,
          executionPayload: artifact,
          encodingVerification: artifact,
          approvalEvidence: artifact,
        }),
      },
    ),
    canary: object(
      {
        commit,
        deploymentId: identifier,
        operationalEpoch: identifier,
        guardAddress: address,
        chainId: { kind: "literal", value: 999 },
        accountingAsset: address,
        decimals: integer(0, 255),
        unit: { kind: "literal", value: "accounting-asset-base-units" },
        status: oneOf(["not-started", "in-progress", "completed"]),
        durationSeconds: seconds,
        policyMinimumDurationSeconds: seconds,
        minimumActivityCount: integer(1, 1_000_000_000),
        maximumTvl: uintString,
        riskApprovedMaximumTvl: uintString,
        configuration: artifact,
        plan: artifact,
        successCriteria: array(criterionSchema, 1),
        rollbackCriteria: array(criterionSchema, 1),
        withdrawOnlyCriteria: array(criterionSchema, 1),
      },
      {
        startedAt: timestamp,
        completedAt: timestamp,
        outcome: oneOf(["passed", "failed"]),
        resultEvidence: artifact,
        observedActivityCount: integer(0, 1_000_000_000),
        activityEvidence: artifact,
        criterionResults: array(criterionResultSchema, 1),
        mainnetCanaryGate: object({
          releaseId: identifier,
          deploymentId: identifier,
          operationalEpoch: identifier,
          evaluatedAt: timestamp,
          manifest: artifact,
          result: artifact,
          signature: artifact,
          keyId: text(SHA256_PATTERN, 64, 64),
        }),
        startDecision: object({
          approved: { kind: "literal", value: true },
          deploymentId: identifier,
          operationalEpoch: identifier,
          phaseOneReleaseId: identifier,
          phaseOneManifestSha256: text(SHA256_PATTERN, 64, 64),
          phaseOneResultSha256: text(SHA256_PATTERN, 64, 64),
          phaseOneSignatureSha256: text(SHA256_PATTERN, 64, 64),
          phaseOneKeyId: text(SHA256_PATTERN, 64, 64),
          operationalFingerprint: text(SHA256_PATTERN, 64, 64),
          approvedBy: humanText,
          approvedAt: timestamp,
          evidence: artifact,
        }),
      },
    ),
  }),
});

export async function validateEvidenceFile(
  manifestPath: string,
  expectedCommit: string,
  now = new Date(),
  phaseOnePublicKeyPem?: string,
): Promise<GateResult> {
  const absoluteManifestPath = resolve(manifestPath);
  try {
    const manifestStats = await lstat(absoluteManifestPath);
    if (!manifestStats.isFile() || manifestStats.isSymbolicLink()) {
      return failedResult(expectedCommit, [
        {
          code: "MANIFEST_NOT_REGULAR_FILE",
          path: "$",
          message: "the manifest must be a regular file and not a symbolic link",
        },
      ]);
    }
    if (manifestStats.size > MAX_MANIFEST_BYTES) {
      return failedResult(expectedCommit, [
        {
          code: "MANIFEST_TOO_LARGE",
          path: "$",
          message: `manifest exceeds the ${MAX_MANIFEST_BYTES}-byte limit`,
        },
      ]);
    }
    const contents = (
      await readRegularFileNoFollow(absoluteManifestPath, MAX_MANIFEST_BYTES)
    ).toString("utf8");
    const parsed = parseStrictJson(contents);
    return await validateReleaseEvidence(parsed, {
      expectedCommit,
      manifestPath: absoluteManifestPath,
      now,
      manifestSha256: createHash("sha256").update(contents).digest("hex"),
      phaseOnePublicKeyPem,
    });
  } catch (error) {
    return failedResult(expectedCommit, [
      {
        code: "MANIFEST_READ_OR_PARSE_FAILED",
        path: "$",
        message: safeErrorMessage(error),
      },
    ]);
  }
}

export async function validateReleaseEvidence(
  value: unknown,
  options: ValidationOptions,
): Promise<GateResult> {
  const errors: GateError[] = [];
  const artifacts: ArtifactUse[] = [];
  validateNode(value, RELEASE_EVIDENCE_SCHEMA, "$", errors, artifacts);
  const requestedTime = options.now ?? new Date();
  const evaluationTime = Number.isFinite(requestedTime.getTime())
    ? new Date(Math.floor(requestedTime.getTime() / 1000) * 1000)
    : requestedTime;

  const expectedCommit = options.expectedCommit;
  if (!COMMIT_PATTERN.test(expectedCommit)) {
    errors.push({
      code: "EXPECTED_COMMIT_INVALID",
      path: "$expectedCommit",
      message: "expectedCommit must be an independently sourced lowercase 40-hex commit",
    });
  }

  let requestedGate: GateName | null = null;
  let releaseId: string | null = null;
  let deploymentId: string | null = null;
  let operationalEpoch: string | null = null;
  let operationalFingerprintValue: string | null = null;
  if (errors.length === 0) {
    const evidence = value as ReleaseEvidence;
    requestedGate = evidence.release.requestedGate;
    releaseId = evidence.release.id;
    deploymentId = evidence.controls.canary.deploymentId;
    operationalEpoch = evidence.controls.canary.operationalEpoch;
    operationalFingerprintValue = operationalFingerprint(evidence);
    validateSemantics(evidence, evaluationTime, expectedCommit, errors);
  }

  let checkedArtifactCount = 0;
  if (errors.length === 0) {
    checkedArtifactCount = await verifyArtifacts(
      artifacts,
      options.manifestPath,
      errors,
    );
  }

  if (errors.length === 0 && requestedGate === "significant-tvl") {
    await verifyActivationConfiguration(
      value as ReleaseEvidence,
      options.manifestPath,
      errors,
    );
  }

  if (errors.length === 0 && requestedGate === "significant-tvl") {
    try {
      await verifyPriorCanaryGate(
        value as ReleaseEvidence,
        options,
        operationalFingerprintValue as string,
        errors,
      );
    } catch (error) {
      errors.push({
        code: "PRIOR_GATE_EVIDENCE_UNAVAILABLE",
        path: "$.controls.canary.mainnetCanaryGate",
        message: safeErrorMessage(error),
      });
    }
  }

  return {
    schemaVersion: 1,
    verdict: errors.length === 0 ? "pass" : "fail",
    requestedGate,
    releaseId,
    deploymentId,
    operationalEpoch,
    evaluatedAt: Number.isFinite(evaluationTime.getTime())
      ? evaluationTime.toISOString().replace(".000Z", "Z")
      : null,
    manifestSha256: options.manifestSha256 ?? null,
    operationalFingerprint: operationalFingerprintValue,
    expectedCommit,
    checkedArtifactCount,
    errors,
  };
}

function validateNode(
  value: unknown,
  schema: SchemaNode,
  path: string,
  errors: GateError[],
  artifacts: ArtifactUse[],
): void {
  if (schema.kind === "artifact") {
    const before = errors.length;
    const artifactSchema = object({
      path: text(ARTIFACT_PATH_PATTERN, 1, 1024),
      sha256: text(SHA256_PATTERN, 64, 64),
    });
    validateNode(value, artifactSchema, path, errors, artifacts);
    if (errors.length === before) {
      artifacts.push({ path, ref: value as ArtifactRef });
    }
    return;
  }

  if (schema.kind === "object") {
    if (!isRecord(value)) {
      typeError(path, "object", errors);
      return;
    }
    const allowed = new Set([
      ...Object.keys(schema.required),
      ...Object.keys(schema.optional),
    ]);
    for (const key of Object.keys(value)) {
      if (!allowed.has(key)) {
        errors.push({
          code: "UNKNOWN_PROPERTY",
          path: `${path}.${key}`,
          message: "unknown properties are rejected",
        });
      }
    }
    for (const [key, child] of Object.entries(schema.required)) {
      if (!Object.hasOwn(value, key)) {
        errors.push({
          code: "REQUIRED_PROPERTY_MISSING",
          path: `${path}.${key}`,
          message: "required property is missing",
        });
      } else {
        validateNode(value[key], child, `${path}.${key}`, errors, artifacts);
      }
    }
    for (const [key, child] of Object.entries(schema.optional)) {
      if (Object.hasOwn(value, key)) {
        validateNode(value[key], child, `${path}.${key}`, errors, artifacts);
      }
    }
    return;
  }

  if (schema.kind === "array") {
    if (!Array.isArray(value)) {
      typeError(path, "array", errors);
      return;
    }
    if (value.length < schema.minItems) {
      errors.push({
        code: "ARRAY_TOO_SHORT",
        path,
        message: `expected at least ${schema.minItems} item(s)`,
      });
    }
    value.forEach((item, index) =>
      validateNode(item, schema.items, `${path}[${index}]`, errors, artifacts),
    );
    return;
  }

  if (schema.kind === "string") {
    if (typeof value !== "string") {
      typeError(path, "string", errors);
      return;
    }
    if (value.length < schema.minLength || value.length > schema.maxLength) {
      errors.push({
        code: "STRING_LENGTH_INVALID",
        path,
        message: `string length must be ${schema.minLength}..${schema.maxLength}`,
      });
    }
    if (schema.pattern !== undefined && !schema.pattern.test(value)) {
      errors.push({
        code: "STRING_FORMAT_INVALID",
        path,
        message: "string does not match the required format",
      });
    }
    if (schema.values !== undefined && !schema.values.includes(value)) {
      errors.push({
        code: "ENUM_VALUE_INVALID",
        path,
        message: `expected one of: ${schema.values.join(", ")}`,
      });
    }
    return;
  }

  if (schema.kind === "integer") {
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < schema.minimum ||
      value > schema.maximum
    ) {
      errors.push({
        code: "INTEGER_INVALID",
        path,
        message: `expected a safe integer in ${schema.minimum}..${schema.maximum}`,
      });
    }
    return;
  }

  if (schema.kind === "boolean") {
    if (typeof value !== "boolean") {
      typeError(path, "boolean", errors);
    }
    return;
  }

  if (value !== schema.value) {
    errors.push({
      code: "LITERAL_VALUE_INVALID",
      path,
      message: `expected ${JSON.stringify(schema.value)}`,
    });
  }
}

function validateSemantics(
  evidence: ReleaseEvidence,
  now: Date,
  expectedCommit: string,
  errors: GateError[],
): void {
  if (!Number.isFinite(now.getTime())) {
    errors.push({
      code: "EVALUATION_TIME_INVALID",
      path: "$now",
      message: "the evaluation time is invalid",
    });
    return;
  }

  const finalCommit = evidence.release.finalCommit;
  equalCommit(finalCommit, expectedCommit, "$.release.finalCommit", errors);
  equalCommit(evidence.scope.commit, finalCommit, "$.scope.commit", errors);
  equalCommit(
    evidence.professionalAudit.scopeCommit,
    finalCommit,
    "$.professionalAudit.scopeCommit",
    errors,
  );
  const commitBindings: Array<[string, string]> = [
    ["$.controls.sourceVerification.commit", evidence.controls.sourceVerification.commit],
    ["$.controls.governance.commit", evidence.controls.governance.commit],
    ["$.controls.caps.commit", evidence.controls.caps.commit],
    ["$.controls.keepers.commit", evidence.controls.keepers.commit],
    ["$.controls.monitoring.commit", evidence.controls.monitoring.commit],
    ["$.controls.incidentResponse.commit", evidence.controls.incidentResponse.commit],
    ["$.controls.incidentResponse.withdrawOnlyModeTest.commit", evidence.controls.incidentResponse.withdrawOnlyModeTest.commit],
    ["$.controls.withdrawalDrill.commit", evidence.controls.withdrawalDrill.commit],
    ["$.controls.significantTvlGuard.commit", evidence.controls.significantTvlGuard.commit],
    ["$.controls.canary.commit", evidence.controls.canary.commit],
  ];
  for (const [path, boundCommit] of commitBindings) {
    equalCommit(boundCommit, finalCommit, path, errors);
  }

  ensureNotFuture(evidence.release.createdAt, "$.release.createdAt", now, errors);
  validateReviews(evidence, now, finalCommit, errors);
  validateProfessionalAudit(evidence, now, errors);
  validateControls(evidence, now, finalCommit, errors);
}

function validateReviews(
  evidence: ReleaseEvidence,
  now: Date,
  finalCommit: string,
  errors: GateError[],
): void {
  const { sources, findings } = evidence.reviews;
  uniqueBy(sources, (source) => source.id, "$.reviews.sources", "review source id", errors);
  const requiredTypes = ["static-analysis", "manual-review", "professional-audit"] as const;
  for (const type of requiredTypes) {
    if (!sources.some((source) => source.type === type)) {
      errors.push({
        code: "REVIEW_SOURCE_MISSING",
        path: "$.reviews.sources",
        message: `at least one ${type} source is required`,
      });
    }
  }

  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const declaredFindingIds = new Map<string, string>();
  sources.forEach((source, sourceIndex) => {
    equalCommit(
      source.scopeCommit,
      finalCommit,
      `$.reviews.sources[${sourceIndex}].scopeCommit`,
      errors,
    );
    ensureNotFuture(
      source.completedAt,
      `$.reviews.sources[${sourceIndex}].completedAt`,
      now,
      errors,
    );
    const local = new Set<string>();
    source.findingIds.forEach((findingId, findingIndex) => {
      if (local.has(findingId)) {
        errors.push({
          code: "DUPLICATE_FINDING_ID",
          path: `$.reviews.sources[${sourceIndex}].findingIds[${findingIndex}]`,
          message: "a review source cannot declare a finding twice",
        });
      }
      local.add(findingId);
      const prior = declaredFindingIds.get(findingId);
      if (prior !== undefined && prior !== source.id) {
        errors.push({
          code: "FINDING_DECLARED_BY_MULTIPLE_SOURCES",
          path: `$.reviews.sources[${sourceIndex}].findingIds[${findingIndex}]`,
          message: `finding is already declared by source ${prior}`,
        });
      }
      declaredFindingIds.set(findingId, source.id);
    });
  });

  uniqueBy(findings, (finding) => finding.id, "$.reviews.findings", "finding id", errors);
  const trackedIds = new Set<string>();
  findings.forEach((finding, index) => {
    const path = `$.reviews.findings[${index}]`;
    trackedIds.add(finding.id);
    const source = sourceById.get(finding.sourceId);
    if (source === undefined) {
      errors.push({
        code: "FINDING_SOURCE_UNKNOWN",
        path: `${path}.sourceId`,
        message: "finding sourceId does not identify a review source",
      });
    }
    const declaredSource = declaredFindingIds.get(finding.id);
    if (declaredSource === undefined) {
      errors.push({
        code: "FINDING_NOT_DECLARED_BY_SOURCE",
        path: `${path}.id`,
        message: "tracked finding is absent from all source findingIds",
      });
    } else if (declaredSource !== finding.sourceId) {
      errors.push({
        code: "FINDING_SOURCE_MISMATCH",
        path: `${path}.sourceId`,
        message: `source report declares this finding under ${declaredSource}`,
      });
    }
    validateFinding(finding, path, now, finalCommit, errors);
  });

  for (const [findingId] of declaredFindingIds) {
    if (!trackedIds.has(findingId)) {
      errors.push({
        code: "AUDIT_FINDING_UNTRACKED",
        path: "$.reviews.findings",
        message: `source finding ${findingId} is not in the tracking register`,
      });
    }
  }

  const matchingProfessionalSource = sources.some(
    (source) =>
      source.type === "professional-audit" &&
      sameArtifact(source.report, evidence.professionalAudit.report),
  );
  if (!matchingProfessionalSource) {
    errors.push({
      code: "PROFESSIONAL_REPORT_NOT_REGISTERED",
      path: "$.reviews.sources",
      message: "the professional audit report must also be a registered review source",
    });
  }
}

function validateFinding(
  finding: Finding,
  path: string,
  now: Date,
  finalCommit: string,
  errors: GateError[],
): void {
  if (finding.status === "open") {
    errors.push({
      code: "FINDING_UNTRIAGED",
      path: `${path}.status`,
      message: "open findings do not pass the launch gate",
    });
  }
  if (
    (finding.severity === "critical" || finding.severity === "high") &&
    finding.status !== "resolved"
  ) {
    errors.push({
      code: "CRITICAL_OR_HIGH_BLOCKER",
      path: `${path}.status`,
      message: `${finding.severity} findings must be resolved before launch`,
    });
  }

  if (finding.status === "resolved") {
    if (finding.resolutionCommit === undefined) {
      errors.push({
        code: "RESOLUTION_COMMIT_MISSING",
        path: `${path}.resolutionCommit`,
        message: "resolved findings must identify the resolution commit",
      });
    } else {
      equalCommit(finding.resolutionCommit, finalCommit, `${path}.resolutionCommit`, errors);
    }
    if (finding.retest === undefined) {
      errors.push({
        code: "FINAL_COMMIT_RETEST_MISSING",
        path: `${path}.retest`,
        message: "resolved findings must be retested against the final commit",
      });
    } else {
      if (finding.retest.status !== "passed") {
        errors.push({
          code: "FINAL_COMMIT_RETEST_FAILED",
          path: `${path}.retest.status`,
          message: "the finding retest did not pass",
        });
      }
      equalCommit(finding.retest.commit, finalCommit, `${path}.retest.commit`, errors);
      ensureNotFuture(finding.retest.testedAt, `${path}.retest.testedAt`, now, errors);
    }
    if (finding.riskAcceptance !== undefined) {
      errors.push({
        code: "UNEXPECTED_RISK_ACCEPTANCE",
        path: `${path}.riskAcceptance`,
        message: "resolved findings cannot also rely on risk acceptance",
      });
    }
  } else if (finding.status === "accepted") {
    if (finding.resolutionCommit !== undefined || finding.retest !== undefined) {
      errors.push({
        code: "UNEXPECTED_RESOLUTION_DATA",
        path,
        message: "accepted findings cannot claim resolution or retest data",
      });
    }
    if (finding.riskAcceptance === undefined) {
      errors.push({
        code: "RISK_ACCEPTANCE_MISSING",
        path: `${path}.riskAcceptance`,
        message: "accepted findings require documented, unexpired approval",
      });
    } else {
      ensureAfter(
        finding.riskAcceptance.expiresAt,
        now,
        `${path}.riskAcceptance.expiresAt`,
        "RISK_ACCEPTANCE_EXPIRED",
        errors,
      );
    }
  }
}

function validateProfessionalAudit(
  evidence: ReleaseEvidence,
  now: Date,
  errors: GateError[],
): void {
  const audit = evidence.professionalAudit;
  if (!audit.completed) {
    errors.push({
      code: "PROFESSIONAL_AUDIT_INCOMPLETE",
      path: "$.professionalAudit.completed",
      message: "an independent professional audit must be complete",
    });
  }
  if (!audit.approved) {
    errors.push({
      code: "PROFESSIONAL_AUDIT_UNAPPROVED",
      path: "$.professionalAudit.approved",
      message: "professional audit completion must be explicitly approved",
    });
  }
  const completed = ensureNotFuture(
    audit.completedAt,
    "$.professionalAudit.completedAt",
    now,
    errors,
  );
  const approved = ensureNotFuture(
    audit.approvedAt,
    "$.professionalAudit.approvedAt",
    now,
    errors,
  );
  if (completed !== null && approved !== null && approved < completed) {
    errors.push({
      code: "AUDIT_APPROVAL_PRECEDES_COMPLETION",
      path: "$.professionalAudit.approvedAt",
      message: "audit approval cannot predate audit completion",
    });
  }
}

function validateControls(
  evidence: ReleaseEvidence,
  now: Date,
  finalCommit: string,
  errors: GateError[],
): void {
  const controls = evidence.controls;
  validateOperationalBindings(controls, errors);
  const verification = controls.sourceVerification;
  if (!verification.verified) {
    requiredTrue("$.controls.sourceVerification.verified", "source verification", errors);
  }
  uniqueBy(
    verification.deployments,
    (deployment) => `${deployment.chainId}:${deployment.address.toLowerCase()}`,
    "$.controls.sourceVerification.deployments",
    "deployment address",
    errors,
  );
  verification.deployments.forEach((deployment, index) =>
    ensureFresh(
      deployment.verifiedAt,
      verification.freshnessWindowSeconds,
      `$.controls.sourceVerification.deployments[${index}].verifiedAt`,
      now,
      errors,
    ),
  );

  const governance = controls.governance;
  ensureFresh(
    governance.observedAt,
    governance.freshnessWindowSeconds,
    "$.controls.governance.observedAt",
    now,
    errors,
  );
  if (!governance.multisig.active) {
    requiredTrue("$.controls.governance.multisig.active", "multisig activation", errors);
  }
  if (governance.multisig.threshold < 2 || governance.multisig.signerCount < 3) {
    errors.push({
      code: "MULTISIG_NOT_MULTIPARTY",
      path: "$.controls.governance.multisig",
      message: "launch requires at least a 2-of-3 multisig",
    });
  }
  if (governance.multisig.threshold > governance.multisig.signerCount) {
    errors.push({
      code: "MULTISIG_THRESHOLD_INVALID",
      path: "$.controls.governance.multisig.threshold",
      message: "multisig threshold exceeds signer count",
    });
  }
  if (
    governance.multisig.address.toLowerCase() ===
    governance.timelock.address.toLowerCase()
  ) {
    errors.push({
      code: "GOVERNANCE_LAYERS_NOT_DISTINCT",
      path: "$.controls.governance",
      message: "the multisig and timelock must be distinct deployed controls",
    });
  }
  if (!governance.timelock.active) {
    requiredTrue("$.controls.governance.timelock.active", "timelock activation", errors);
  }
  if (governance.timelock.delaySeconds < governance.timelock.policyMinimumDelaySeconds) {
    errors.push({
      code: "TIMELOCK_BELOW_POLICY",
      path: "$.controls.governance.timelock.delaySeconds",
      message: "configured delay is below the documented policy minimum",
    });
  }

  const caps = controls.caps;
  if (!caps.approved) {
    requiredTrue("$.controls.caps.approved", "risk-approved conservative caps", errors);
  }
  ensureNotFuture(caps.approvedAt, "$.controls.caps.approvedAt", now, errors);
  const canaryTvl = caps.canaryTvl;
  if (BigInt(canaryTvl.configuredMaximumTvl) <= 0n) {
    errors.push({
      code: "CANARY_CAP_NOT_POSITIVE",
      path: "$.controls.caps.canaryTvl.configuredMaximumTvl",
      message: "the observed on-chain canary TVL cap must be positive",
    });
  }
  if (BigInt(canaryTvl.riskApprovedMaximumTvl) <= 0n) {
    errors.push({
      code: "CANARY_APPROVED_MAXIMUM_NOT_POSITIVE",
      path: "$.controls.caps.canaryTvl.riskApprovedMaximumTvl",
      message: "the independently approved canary maximum must be positive",
    });
  }
  if (
    BigInt(canaryTvl.configuredMaximumTvl) >
    BigInt(canaryTvl.riskApprovedMaximumTvl)
  ) {
    errors.push({
      code: "CANARY_CAP_EXCEEDS_APPROVED_MAXIMUM",
      path: "$.controls.caps.canaryTvl.configuredMaximumTvl",
      message: "the observed canary TVL cap exceeds the approved maximum",
    });
  }
  ensureFresh(
    canaryTvl.observedAt,
    caps.freshnessWindowSeconds,
    "$.controls.caps.canaryTvl.observedAt",
    now,
    errors,
  );
  if (
    !verification.deployments.some(
      (deployment) =>
        deployment.chainId === canaryTvl.chainId &&
        deployment.address.toLowerCase() === canaryTvl.guardAddress.toLowerCase(),
    )
  ) {
    errors.push({
      code: "CANARY_GUARD_DEPLOYMENT_UNVERIFIED",
      path: "$.controls.caps.canaryTvl.guardAddress",
      message: "the observed canary cap must belong to a source-verified deployment",
    });
  }
  uniqueBy(
    caps.entries,
    capAssetIdentity,
    "$.controls.caps.entries",
    "cap asset identity",
    errors,
  );
  caps.entries.forEach((entry, index) => {
    const path = `$.controls.caps.entries[${index}]`;
    validateCapAssetIdentity(entry, path, errors);
    if (BigInt(entry.configuredCap) <= 0n) {
      errors.push({
        code: "CAP_NOT_POSITIVE",
        path: `${path}.configuredCap`,
        message: "configured cap must be positive",
      });
    }
    if (BigInt(entry.configuredCap) > BigInt(entry.riskApprovedMaximum)) {
      errors.push({
        code: "CAP_EXCEEDS_APPROVED_MAXIMUM",
        path: `${path}.configuredCap`,
        message: "configured cap exceeds the risk-approved maximum",
      });
    }
    ensureFresh(
      entry.observedAt,
      caps.freshnessWindowSeconds,
      `${path}.observedAt`,
      now,
      errors,
    );
  });

  const keepers = controls.keepers;
  if (keepers.keepers.length < keepers.requiredCount) {
    errors.push({
      code: "KEEPER_REDUNDANCY_INSUFFICIENT",
      path: "$.controls.keepers.keepers",
      message: `requires ${keepers.requiredCount} independently operated keepers`,
    });
  }
  uniqueBy(keepers.keepers, (keeper) => keeper.id, "$.controls.keepers.keepers", "keeper id", errors);
  uniqueBy(keepers.keepers, (keeper) => keeper.operator.trim().toLowerCase(), "$.controls.keepers.keepers", "keeper operator", errors);
  uniqueBy(keepers.keepers, (keeper) => keeper.address.toLowerCase(), "$.controls.keepers.keepers", "keeper address", errors);
  keepers.keepers.forEach((keeper, index) => {
    const path = `$.controls.keepers.keepers[${index}]`;
    if (!keeper.enabled) {
      requiredTrue(`${path}.enabled`, "keeper enablement", errors);
    }
    if (BigInt(keeper.minimumRequiredBalance) <= 0n) {
      errors.push({
        code: "KEEPER_MINIMUM_BALANCE_ZERO",
        path: `${path}.minimumRequiredBalance`,
        message: "funding policy must require a positive balance",
      });
    }
    if (BigInt(keeper.balance) < BigInt(keeper.minimumRequiredBalance)) {
      errors.push({
        code: "KEEPER_UNDERFUNDED",
        path: `${path}.balance`,
        message: "keeper balance is below its required minimum",
      });
    }
    ensureFresh(
      keeper.observedAt,
      keepers.freshnessWindowSeconds,
      `${path}.observedAt`,
      now,
      errors,
    );
  });

  const monitoring = controls.monitoring;
  if (!monitoring.enabled) {
    requiredTrue("$.controls.monitoring.enabled", "monitoring", errors);
  }
  monitoring.alertRoutes.forEach((route, index) => {
    if (!route.enabled) {
      requiredTrue(
        `$.controls.monitoring.alertRoutes[${index}].enabled`,
        "alert route",
        errors,
      );
    }
  });
  uniqueBy(monitoring.alertRoutes, (route) => route.id, "$.controls.monitoring.alertRoutes", "alert route", errors);
  if (!monitoring.lastAlertTest.passed) {
    requiredTrue("$.controls.monitoring.lastAlertTest.passed", "alert delivery test", errors);
  }
  ensureFresh(
    monitoring.lastAlertTest.testedAt,
    monitoring.maxAlertTestAgeSeconds,
    "$.controls.monitoring.lastAlertTest.testedAt",
    now,
    errors,
  );

  const incident = controls.incidentResponse;
  ensureFresh(
    incident.observedAt,
    incident.freshnessWindowSeconds,
    "$.controls.incidentResponse.observedAt",
    now,
    errors,
  );
  if (incident.activeIncidentCount !== 0) {
    errors.push({
      code: "ACTIVE_INCIDENT",
      path: "$.controls.incidentResponse.activeIncidentCount",
      message: "a launch transition requires zero active incidents",
    });
  }
  validateIncidentState(evidence, now, errors);
  if (!incident.onCallConfigured) {
    requiredTrue("$.controls.incidentResponse.onCallConfigured", "on-call coverage", errors);
  }
  if (!incident.withdrawOnlyModeTest.passed) {
    requiredTrue(
      "$.controls.incidentResponse.withdrawOnlyModeTest.passed",
      "withdraw-only mode test",
      errors,
    );
  }
  ensureFresh(
    incident.withdrawOnlyModeTest.testedAt,
    incident.maxTestAgeSeconds,
    "$.controls.incidentResponse.withdrawOnlyModeTest.testedAt",
    now,
    errors,
  );

  const drill = controls.withdrawalDrill;
  if (!drill.passed) {
    requiredTrue("$.controls.withdrawalDrill.passed", "withdrawal drill", errors);
  }
  ensureFresh(
    drill.completedAt,
    drill.maxAgeSeconds,
    "$.controls.withdrawalDrill.completedAt",
    now,
    errors,
  );

  const tvl = controls.significantTvlGuard;
  ensureFresh(
    tvl.observedAt,
    tvl.freshnessWindowSeconds,
    "$.controls.significantTvlGuard.observedAt",
    now,
    errors,
  );
  if (!tvl.enforced || !tvl.auditCompletionRequired || !tvl.auditApprovalRequired) {
    errors.push({
      code: "SIGNIFICANT_TVL_GUARD_NOT_ENFORCED",
      path: "$.controls.significantTvlGuard",
      message: "the guard must enforce both audit completion and approval",
    });
  }

  validateCanary(evidence, now, finalCommit, errors);
}

function validateIncidentState(
  evidence: ReleaseEvidence,
  now: Date,
  errors: GateError[],
): void {
  const incident = evidence.controls.incidentResponse;
  const recovery = incident.recoveryDecision;
  if (evidence.release.requestedGate === "significant-tvl") {
    if (incident.riskMode !== "normal") {
      errors.push({
        code: "SIGNIFICANT_TVL_REQUIRES_NORMAL_MODE",
        path: "$.controls.incidentResponse.riskMode",
        message: "significant-TVL readiness is forbidden in withdraw-only, incident, or recovery-canary mode",
      });
    }
  } else if (
    incident.riskMode !== "normal" &&
    incident.riskMode !== "recovery-canary"
  ) {
    errors.push({
      code: "CANARY_START_MODE_INVALID",
      path: "$.controls.incidentResponse.riskMode",
      message: "canary entry is allowed only from normal or separately authorized recovery-canary mode",
    });
  }

  if (incident.riskMode === "recovery-canary" && recovery === undefined) {
    errors.push({
      code: "RECOVERY_DECISION_MISSING",
      path: "$.controls.incidentResponse.recoveryDecision",
      message: "recovery-canary entry requires a separately authorized new-epoch recovery decision",
    });
    return;
  }
  if (recovery === undefined) {
    return;
  }
  equalCommit(
    recovery.commit,
    evidence.release.finalCommit,
    "$.controls.incidentResponse.recoveryDecision.commit",
    errors,
  );
  if (recovery.deploymentId !== incident.deploymentId) {
    errors.push({
      code: "RECOVERY_DEPLOYMENT_MISMATCH",
      path: "$.controls.incidentResponse.recoveryDecision.deploymentId",
      message: "the recovery decision must target the exact release deployment",
    });
  }
  if (recovery.newOperationalEpoch !== incident.operationalEpoch) {
    errors.push({
      code: "RECOVERY_EPOCH_MISMATCH",
      path: "$.controls.incidentResponse.recoveryDecision.newOperationalEpoch",
      message: "the recovery decision must authorize the exact current operational epoch",
    });
  }
  if (recovery.priorOperationalEpoch === recovery.newOperationalEpoch) {
    errors.push({
      code: "RECOVERY_EPOCH_NOT_ROTATED",
      path: "$.controls.incidentResponse.recoveryDecision.priorOperationalEpoch",
      message: "recovery must rotate the operational epoch before a new canary",
    });
  }
  if (recovery.canaryPlanSha256 !== evidence.controls.canary.plan.sha256) {
    errors.push({
      code: "RECOVERY_CANARY_PLAN_MISMATCH",
      path: "$.controls.incidentResponse.recoveryDecision.canaryPlanSha256",
      message: "the recovery decision must bind the exact new canary plan",
    });
  }
  if (
    recovery.canaryConfigurationSha256 !==
    evidence.controls.canary.configuration.sha256
  ) {
    errors.push({
      code: "RECOVERY_CANARY_CONFIGURATION_MISMATCH",
      path: "$.controls.incidentResponse.recoveryDecision.canaryConfigurationSha256",
      message: "the recovery decision must bind the exact new canary configuration",
    });
  }
  ensureNotFuture(
    recovery.approvedAt,
    "$.controls.incidentResponse.recoveryDecision.approvedAt",
    now,
    errors,
  );
}

function validateOperationalBindings(
  controls: ReleaseEvidence["controls"],
  errors: GateError[],
): void {
  const deploymentId = controls.caps.deploymentId;
  const operationalEpoch = controls.caps.operationalEpoch;
  const bindings: Array<[string, string, string]> = [
    ["sourceVerification.deploymentId", controls.sourceVerification.deploymentId, deploymentId],
    ["sourceVerification.operationalEpoch", controls.sourceVerification.operationalEpoch, operationalEpoch],
    ["governance.deploymentId", controls.governance.deploymentId, deploymentId],
    ["governance.operationalEpoch", controls.governance.operationalEpoch, operationalEpoch],
    ["keepers.deploymentId", controls.keepers.deploymentId, deploymentId],
    ["keepers.operationalEpoch", controls.keepers.operationalEpoch, operationalEpoch],
    ["monitoring.deploymentId", controls.monitoring.deploymentId, deploymentId],
    ["monitoring.operationalEpoch", controls.monitoring.operationalEpoch, operationalEpoch],
    ["incidentResponse.deploymentId", controls.incidentResponse.deploymentId, deploymentId],
    ["incidentResponse.operationalEpoch", controls.incidentResponse.operationalEpoch, operationalEpoch],
    ["withdrawalDrill.deploymentId", controls.withdrawalDrill.deploymentId, deploymentId],
    ["withdrawalDrill.operationalEpoch", controls.withdrawalDrill.operationalEpoch, operationalEpoch],
    ["significantTvlGuard.deploymentId", controls.significantTvlGuard.deploymentId, deploymentId],
    ["significantTvlGuard.operationalEpoch", controls.significantTvlGuard.operationalEpoch, operationalEpoch],
    ["canary.deploymentId", controls.canary.deploymentId, deploymentId],
    ["canary.operationalEpoch", controls.canary.operationalEpoch, operationalEpoch],
  ];
  for (const [field, value, expected] of bindings) {
    if (value !== expected) {
      errors.push({
        code: "OPERATIONAL_BINDING_MISMATCH",
        path: `$.controls.${field}`,
        message: "every mutable control must target the same deployment and operational epoch",
      });
    }
  }
}

function validateCanary(
  evidence: ReleaseEvidence,
  now: Date,
  _finalCommit: string,
  errors: GateError[],
): void {
  const canary = evidence.controls.canary;
  const tvl = evidence.controls.significantTvlGuard;
  const caps = evidence.controls.caps;
  const observedCanaryTvl = caps.canaryTvl;
  const bindingMismatches: Array<[string, boolean]> = [
    ["deploymentId", canary.deploymentId !== caps.deploymentId],
    ["operationalEpoch", canary.operationalEpoch !== caps.operationalEpoch],
    [
      "guardAddress",
      canary.guardAddress.toLowerCase() !== observedCanaryTvl.guardAddress.toLowerCase(),
    ],
    ["chainId", canary.chainId !== observedCanaryTvl.chainId],
    [
      "accountingAsset",
      canary.accountingAsset.toLowerCase() !==
        observedCanaryTvl.accountingAsset.toLowerCase(),
    ],
    ["decimals", canary.decimals !== observedCanaryTvl.decimals],
    ["unit", canary.unit !== observedCanaryTvl.unit],
    ["maximumTvl", canary.maximumTvl !== observedCanaryTvl.configuredMaximumTvl],
    [
      "riskApprovedMaximumTvl",
      canary.riskApprovedMaximumTvl !== observedCanaryTvl.riskApprovedMaximumTvl,
    ],
    [
      "configuration",
      !sameArtifact(canary.configuration, observedCanaryTvl.configuration),
    ],
  ];
  for (const [field, mismatched] of bindingMismatches) {
    if (mismatched) {
      errors.push({
        code: "CANARY_CAP_BINDING_MISMATCH",
        path: `$.controls.canary.${field}`,
        message: "the canary plan must exactly match fresh observed cap configuration",
      });
    }
  }
  const canaryStartedAt =
    canary.startedAt === undefined ? null : timestampValue(canary.startedAt);
  const auditApprovedAt = timestampValue(evidence.professionalAudit.approvedAt);
  if (
    canaryStartedAt !== null &&
    auditApprovedAt !== null &&
    canaryStartedAt <= auditApprovedAt
  ) {
    errors.push({
      code: "CANARY_STARTED_BEFORE_AUDIT_APPROVAL",
      path: "$.controls.canary.startedAt",
      message: "post-deploy canary cannot start before professional audit approval",
    });
  }
  if (canary.durationSeconds < canary.policyMinimumDurationSeconds) {
    errors.push({
      code: "CANARY_DURATION_BELOW_POLICY",
      path: "$.controls.canary.durationSeconds",
      message: "canary duration is below the documented policy minimum",
    });
  }
  if (BigInt(canary.maximumTvl) <= 0n) {
    errors.push({
      code: "CANARY_TVL_NOT_POSITIVE",
      path: "$.controls.canary.maximumTvl",
      message: "canary TVL limit must be positive",
    });
  }
  if (BigInt(canary.maximumTvl) > BigInt(canary.riskApprovedMaximumTvl)) {
    errors.push({
      code: "CANARY_TVL_EXCEEDS_APPROVED_MAXIMUM",
      path: "$.controls.canary.maximumTvl",
      message: "canary TVL exceeds the risk-approved maximum",
    });
  }

  validateCriteria(canary.successCriteria, "continue", "successCriteria", errors);
  validateCriteria(canary.rollbackCriteria, "rollback", "rollbackCriteria", errors);
  validateCriteria(
    canary.withdrawOnlyCriteria,
    "withdraw-only",
    "withdrawOnlyCriteria",
    errors,
  );
  const allCriteria = [
    ...canary.successCriteria,
    ...canary.rollbackCriteria,
    ...canary.withdrawOnlyCriteria,
  ];
  uniqueBy(allCriteria, (criterion) => criterion.id, "$.controls.canary", "criterion id", errors);

  if (evidence.release.requestedGate === "mainnet-canary") {
    if (tvl.activationProposal !== undefined) {
      errors.push({
        code: "PREMATURE_TVL_ACTIVATION_PROPOSAL",
        path: "$.controls.significantTvlGuard.activationProposal",
        message: "significant-TVL approval depends on completed canary evidence",
      });
    }
    if (canary.status !== "not-started") {
      errors.push({
        code: "CANARY_ALREADY_STARTED",
        path: "$.controls.canary.status",
        message: "the mainnet-canary gate must pass before the canary starts",
      });
    }
    if (canary.mainnetCanaryGate !== undefined || canary.startDecision !== undefined) {
      errors.push({
        code: "PREMATURE_CANARY_AUTHORIZATION_DATA",
        path: "$.controls.canary",
        message: "the current gate result and separate start decision do not exist before this gate passes",
      });
    }
    if (
      canary.startedAt !== undefined ||
      canary.completedAt !== undefined ||
      canary.outcome !== undefined ||
      canary.resultEvidence !== undefined ||
      canary.observedActivityCount !== undefined ||
      canary.activityEvidence !== undefined ||
      canary.criterionResults !== undefined
    ) {
      errors.push({
        code: "PREMATURE_CANARY_TIMESTAMPS",
        path: "$.controls.canary",
        message: "a not-started canary cannot include execution fields",
      });
    }
    return;
  }

  if (canary.status !== "completed") {
    errors.push({
      code: "CANARY_NOT_COMPLETE",
      path: "$.controls.canary.status",
      message: "significant-TVL activation requires a completed canary",
    });
  } else {
    validateCompletedCanary(canary, now, errors);
  }
  validateCanaryEntryChain(evidence, now, errors);
  validateSignificantTvlProposal(evidence, now, errors);
}

function validateCanaryEntryChain(
  evidence: ReleaseEvidence,
  now: Date,
  errors: GateError[],
): void {
  const canary = evidence.controls.canary;
  const priorGate = canary.mainnetCanaryGate;
  const startDecision = canary.startDecision;
  if (priorGate === undefined) {
    errors.push({
      code: "MAINNET_CANARY_GATE_RESULT_MISSING",
      path: "$.controls.canary.mainnetCanaryGate",
      message: "phase two requires the hash-pinned passing phase-one gate result",
    });
  }
  if (startDecision === undefined) {
    errors.push({
      code: "CANARY_START_DECISION_MISSING",
      path: "$.controls.canary.startDecision",
      message: "phase two requires the separately authorized canary-start decision",
    });
  }
  if (priorGate === undefined || startDecision === undefined) {
    return;
  }

  const epochBindings: Array<[string, string, string]> = [
    ["mainnetCanaryGate.deploymentId", priorGate.deploymentId, canary.deploymentId],
    [
      "mainnetCanaryGate.operationalEpoch",
      priorGate.operationalEpoch,
      canary.operationalEpoch,
    ],
    ["startDecision.deploymentId", startDecision.deploymentId, canary.deploymentId],
    [
      "startDecision.operationalEpoch",
      startDecision.operationalEpoch,
      canary.operationalEpoch,
    ],
  ];
  for (const [field, value, expected] of epochBindings) {
    if (value !== expected) {
      errors.push({
        code: "CANARY_OPERATIONAL_EPOCH_MISMATCH",
        path: `$.controls.canary.${field}`,
        message: "phase-one gate, start decision, cap evidence, and canary result must share one operational epoch",
      });
    }
  }
  const decisionBindings: Array<[string, string, string]> = [
    ["phaseOneReleaseId", startDecision.phaseOneReleaseId, priorGate.releaseId],
    [
      "phaseOneManifestSha256",
      startDecision.phaseOneManifestSha256,
      priorGate.manifest.sha256,
    ],
    [
      "phaseOneResultSha256",
      startDecision.phaseOneResultSha256,
      priorGate.result.sha256,
    ],
    [
      "phaseOneSignatureSha256",
      startDecision.phaseOneSignatureSha256,
      priorGate.signature.sha256,
    ],
    ["phaseOneKeyId", startDecision.phaseOneKeyId, priorGate.keyId],
    [
      "operationalFingerprint",
      startDecision.operationalFingerprint,
      operationalFingerprint(evidence),
    ],
  ];
  for (const [field, value, expected] of decisionBindings) {
    if (value !== expected) {
      errors.push({
        code: "CANARY_START_DECISION_BINDING_MISMATCH",
        path: `$.controls.canary.startDecision.${field}`,
        message: "the start decision must bind the signed phase-one result and exact canary control set",
      });
    }
  }

  const gateAt = ensureNotFuture(
    priorGate.evaluatedAt,
    "$.controls.canary.mainnetCanaryGate.evaluatedAt",
    now,
    errors,
  );
  const decisionAt = ensureNotFuture(
    startDecision.approvedAt,
    "$.controls.canary.startDecision.approvedAt",
    now,
    errors,
  );
  const startedAt =
    canary.startedAt === undefined ? null : timestampValue(canary.startedAt);
  if (gateAt !== null && decisionAt !== null && decisionAt <= gateAt) {
    errors.push({
      code: "CANARY_DECISION_PRECEDES_GATE",
      path: "$.controls.canary.startDecision.approvedAt",
      message: "the separate start decision cannot predate the passing phase-one gate",
    });
  }
  if (decisionAt !== null && startedAt !== null && startedAt <= decisionAt) {
    errors.push({
      code: "CANARY_STARTED_BEFORE_DECISION",
      path: "$.controls.canary.startedAt",
      message: "the canary cannot start before its separate authorization",
    });
  }
}

function validateSignificantTvlProposal(
  evidence: ReleaseEvidence,
  now: Date,
  errors: GateError[],
): void {
  const proposal = evidence.controls.significantTvlGuard.activationProposal;
  if (proposal === undefined) {
    errors.push({
      code: "TVL_ACTIVATION_PROPOSAL_MISSING",
      path: "$.controls.significantTvlGuard.activationProposal",
      message: "the pre-activation gate requires an exact approved configuration proposal",
    });
    return;
  }

  if (BigInt(proposal.proposedLimit) <= 0n) {
    errors.push({
      code: "TVL_PROPOSED_LIMIT_NOT_POSITIVE",
      path: "$.controls.significantTvlGuard.activationProposal.proposedLimit",
      message: "the proposed significant-TVL limit must be positive",
    });
  }
  if (BigInt(proposal.riskApprovedMaximum) <= 0n) {
    errors.push({
      code: "TVL_APPROVED_MAXIMUM_NOT_POSITIVE",
      path: "$.controls.significantTvlGuard.activationProposal.riskApprovedMaximum",
      message: "the independently approved maximum must be positive",
    });
  }
  if (BigInt(proposal.proposedLimit) > BigInt(proposal.riskApprovedMaximum)) {
    errors.push({
      code: "TVL_PROPOSED_LIMIT_EXCEEDS_APPROVED_MAXIMUM",
      path: "$.controls.significantTvlGuard.activationProposal.proposedLimit",
      message: "the proposed significant-TVL limit exceeds the approved maximum",
    });
  }

  const canary = evidence.controls.canary;
  const proposalBindings: Array<[string, boolean]> = [
    ["deploymentId", proposal.deploymentId !== canary.deploymentId],
    [
      "currentOperationalEpoch",
      proposal.currentOperationalEpoch !== canary.operationalEpoch,
    ],
    [
      "guardAddress",
      proposal.guardAddress.toLowerCase() !== canary.guardAddress.toLowerCase(),
    ],
    ["chainId", proposal.chainId !== canary.chainId],
    [
      "accountingAsset",
      proposal.accountingAsset.toLowerCase() !== canary.accountingAsset.toLowerCase(),
    ],
    ["decimals", proposal.decimals !== canary.decimals],
    ["unit", proposal.unit !== canary.unit],
  ];
  for (const [field, mismatched] of proposalBindings) {
    if (mismatched) {
      errors.push({
        code: "TVL_PROPOSAL_EPOCH_BINDING_MISMATCH",
        path: `$.controls.significantTvlGuard.activationProposal.${field}`,
        message: "the proposal must be bound to the exact completed-canary deployment and operational epoch",
      });
    }
  }
  if (proposal.proposedOperationalEpoch === proposal.currentOperationalEpoch) {
    errors.push({
      code: "TVL_PROPOSED_EPOCH_NOT_NEW",
      path: "$.controls.significantTvlGuard.activationProposal.proposedOperationalEpoch",
      message: "activation must create a new operational epoch so old canary evidence cannot be replayed",
    });
  }
  if (sameArtifact(proposal.configuration, canary.configuration)) {
    errors.push({
      code: "TVL_PROPOSED_CONFIGURATION_NOT_NEW",
      path: "$.controls.significantTvlGuard.activationProposal.configuration",
      message: "the proposed activation configuration must be distinct from the locked canary configuration",
    });
  }

  const matchingDeployment = evidence.controls.sourceVerification.deployments.some(
    (deployment) =>
      deployment.chainId === proposal.chainId &&
      deployment.address.toLowerCase() === proposal.guardAddress.toLowerCase(),
  );
  if (!matchingDeployment) {
    errors.push({
      code: "TVL_GUARD_DEPLOYMENT_UNVERIFIED",
      path: "$.controls.significantTvlGuard.activationProposal.guardAddress",
      message: "the activation target must be a source-verified deployment in this bundle",
    });
  }

  const proposalApprovedAt = ensureNotFuture(
    proposal.approvedAt,
    "$.controls.significantTvlGuard.activationProposal.approvedAt",
    now,
    errors,
  );
  const approvedAt = timestampValue(evidence.professionalAudit.approvedAt);
  const releaseCreatedAt = timestampValue(evidence.release.createdAt);
  const canaryCompletedAt =
    canary.completedAt === undefined
      ? null
      : timestampValue(canary.completedAt);
  if (
    proposalApprovedAt !== null &&
    approvedAt !== null &&
    proposalApprovedAt <= approvedAt
  ) {
    errors.push({
      code: "TVL_APPROVAL_PRECEDES_AUDIT_APPROVAL",
      path: "$.controls.significantTvlGuard.activationProposal.approvedAt",
      message: "the exact-limit approval cannot predate professional-audit approval",
    });
  }
  if (
    proposalApprovedAt !== null &&
    canaryCompletedAt !== null &&
    proposalApprovedAt <= canaryCompletedAt
  ) {
    errors.push({
      code: "TVL_APPROVAL_PRECEDES_CANARY_COMPLETION",
      path: "$.controls.significantTvlGuard.activationProposal.approvedAt",
      message: "the exact-limit approval cannot predate completed canary evidence",
    });
  }
  if (
    proposalApprovedAt !== null &&
    releaseCreatedAt !== null &&
    proposalApprovedAt > releaseCreatedAt
  ) {
    errors.push({
      code: "RELEASE_RECORD_PRECEDES_TVL_APPROVAL",
      path: "$.release.createdAt",
      message: "the release evidence record cannot predate its exact-limit approval",
    });
  }
}

function validateCompletedCanary(
  canary: ReleaseEvidence["controls"]["canary"],
  now: Date,
  errors: GateError[],
): void {
  for (const field of [
    "startedAt",
    "completedAt",
    "outcome",
    "resultEvidence",
    "observedActivityCount",
    "activityEvidence",
    "criterionResults",
  ] as const) {
    if (canary[field] === undefined) {
      missingCanaryField(field, errors);
    }
  }
  if (canary.outcome !== undefined && canary.outcome !== "passed") {
    errors.push({
      code: "CANARY_FAILED",
      path: "$.controls.canary.outcome",
      message: "canary outcome must pass",
    });
  }
  if (
    canary.observedActivityCount !== undefined &&
    canary.observedActivityCount < canary.minimumActivityCount
  ) {
    errors.push({
      code: "CANARY_ACTIVITY_INSUFFICIENT",
      path: "$.controls.canary.observedActivityCount",
      message: "completed canary activity is below the approved minimum",
    });
  }
  const started =
    canary.startedAt === undefined
      ? null
      : ensureNotFuture(canary.startedAt, "$.controls.canary.startedAt", now, errors);
  const completed =
    canary.completedAt === undefined
      ? null
      : ensureNotFuture(canary.completedAt, "$.controls.canary.completedAt", now, errors);
  if (started !== null && completed !== null) {
    if (completed < started) {
      errors.push({
        code: "CANARY_TIME_ORDER_INVALID",
        path: "$.controls.canary.completedAt",
        message: "canary completion precedes its start",
      });
    } else if (completed - started < canary.durationSeconds * 1_000) {
      errors.push({
        code: "CANARY_PERIOD_TOO_SHORT",
        path: "$.controls.canary.completedAt",
        message: "observed canary period is shorter than the configured duration",
      });
    }
  }
  validateCanaryCriterionResults(canary, started, completed, errors);
}

function validateCanaryCriterionResults(
  canary: ReleaseEvidence["controls"]["canary"],
  started: number | null,
  completed: number | null,
  errors: GateError[],
): void {
  const results = canary.criterionResults;
  if (results === undefined) {
    return;
  }
  const criteria = [
    ...canary.successCriteria,
    ...canary.rollbackCriteria,
    ...canary.withdrawOnlyCriteria,
  ];
  const byId = new Map(criteria.map((criterion) => [criterion.id, criterion]));
  uniqueBy(
    results,
    (result) => result.criterionId,
    "$.controls.canary.criterionResults",
    "criterion result",
    errors,
  );
  for (const criterion of criteria) {
    if (!results.some((result) => result.criterionId === criterion.id)) {
      errors.push({
        code: "CANARY_CRITERION_RESULT_MISSING",
        path: "$.controls.canary.criterionResults",
        message: `no completed-canary result exists for criterion ${criterion.id}`,
      });
    }
  }
  results.forEach((result, index) => {
    const path = `$.controls.canary.criterionResults[${index}]`;
    const criterion = byId.get(result.criterionId);
    if (criterion === undefined) {
      errors.push({
        code: "CANARY_CRITERION_RESULT_UNKNOWN",
        path: `${path}.criterionId`,
        message: "criterion result does not correspond to the approved canary plan",
      });
      return;
    }
    if (result.action !== criterion.action) {
      errors.push({
        code: "CANARY_CRITERION_RESULT_ACTION_MISMATCH",
        path: `${path}.action`,
        message: "criterion result action does not match the approved criterion",
      });
    }
    const condition = compareUnsigned(
      BigInt(result.decisionValue),
      BigInt(criterion.threshold),
      criterion.comparator,
    );
    if (criterion.action === "continue" && !condition) {
      errors.push({
        code: "CANARY_SUCCESS_CRITERION_NOT_MET",
        path: `${path}.decisionValue`,
        message: "the recorded value does not satisfy the approved success criterion",
      });
    }
    if (criterion.action !== "continue" && condition) {
      errors.push({
        code: "CANARY_SAFETY_CRITERION_TRIGGERED",
        path: `${path}.decisionValue`,
        message: `the ${criterion.action} condition was triggered during canary`,
      });
    }
    const observedFrom = timestampValue(result.observedFrom);
    const observedUntil = timestampValue(result.observedUntil);
    if (
      started !== null &&
      completed !== null &&
      (observedFrom !== started || observedUntil !== completed)
    ) {
      errors.push({
        code: "CANARY_CRITERION_COVERAGE_INCOMPLETE",
        path,
        message: "each criterion result must cover the full finalized canary period",
      });
    }
    if (
      observedFrom !== null &&
      observedUntil !== null &&
      observedUntil - observedFrom < criterion.observationWindowSeconds * 1_000
    ) {
      errors.push({
        code: "CANARY_CRITERION_WINDOW_TOO_SHORT",
        path: `${path}.observedUntil`,
        message: "criterion evidence is shorter than its approved observation window",
      });
    }
  });
}

function compareUnsigned(
  left: bigint,
  right: bigint,
  comparator: ReleaseEvidence["controls"]["canary"]["successCriteria"][number]["comparator"],
): boolean {
  switch (comparator) {
    case "lt":
      return left < right;
    case "lte":
      return left <= right;
    case "eq":
      return left === right;
    case "gte":
      return left >= right;
    case "gt":
      return left > right;
  }
}

function validateCriteria(
  criteria: ReleaseEvidence["controls"]["canary"]["successCriteria"],
  action: "continue" | "rollback" | "withdraw-only",
  field: string,
  errors: GateError[],
): void {
  criteria.forEach((criterion, index) => {
    if (criterion.action !== action) {
      errors.push({
        code: "CANARY_CRITERION_ACTION_INVALID",
        path: `$.controls.canary.${field}[${index}].action`,
        message: `${field} criteria must use the ${action} action`,
      });
    }
  });
}

function operationalFingerprint(evidence: ReleaseEvidence): string {
  const controls = evidence.controls;
  const byJson = <T>(values: T[]): T[] =>
    [...values].sort((left, right) => {
      const serializedLeft = JSON.stringify(left);
      const serializedRight = JSON.stringify(right);
      return serializedLeft < serializedRight
        ? -1
        : serializedLeft > serializedRight
          ? 1
          : 0;
    });
  const fingerprintInput = {
    commit: evidence.release.finalCommit,
    deploymentId: controls.canary.deploymentId,
    operationalEpoch: controls.canary.operationalEpoch,
    scope: {
      deployments: evidence.scope.deployments.sha256,
      privilegedRoles: evidence.scope.privilegedRoles.sha256,
      assetManifest: evidence.scope.assetManifest.sha256,
    },
    deployments: byJson(
      controls.sourceVerification.deployments.map((deployment) => ({
        name: deployment.name,
        address: deployment.address.toLowerCase(),
        chainId: deployment.chainId,
      })),
    ),
    sourceVerificationFreshnessWindowSeconds:
      controls.sourceVerification.freshnessWindowSeconds,
    governance: {
      freshnessWindowSeconds: controls.governance.freshnessWindowSeconds,
      policy: controls.governance.policy.sha256,
      multisig: {
        active: controls.governance.multisig.active,
        address: controls.governance.multisig.address.toLowerCase(),
        threshold: controls.governance.multisig.threshold,
        signerCount: controls.governance.multisig.signerCount,
        signerTopology: controls.governance.multisig.signerTopology.sha256,
      },
      timelock: {
        active: controls.governance.timelock.active,
        address: controls.governance.timelock.address.toLowerCase(),
        delaySeconds: controls.governance.timelock.delaySeconds,
        policyMinimumDelaySeconds:
          controls.governance.timelock.policyMinimumDelaySeconds,
      },
    },
    caps: {
      freshnessWindowSeconds: controls.caps.freshnessWindowSeconds,
      policy: controls.caps.policy.sha256,
      canaryTvl: {
        guardAddress: controls.caps.canaryTvl.guardAddress.toLowerCase(),
        chainId: controls.caps.canaryTvl.chainId,
        accountingAsset: controls.caps.canaryTvl.accountingAsset.toLowerCase(),
        decimals: controls.caps.canaryTvl.decimals,
        unit: controls.caps.canaryTvl.unit,
        configuredMaximumTvl: controls.caps.canaryTvl.configuredMaximumTvl,
        riskApprovedMaximumTvl: controls.caps.canaryTvl.riskApprovedMaximumTvl,
        configuration: controls.caps.canaryTvl.configuration.sha256,
      },
      entries: byJson(
        controls.caps.entries.map((entry) => ({
          asset: entry.asset,
          kind: entry.kind,
          chainId: entry.chainId,
          address: entry.address?.toLowerCase() ?? null,
          hypercoreIndex: entry.hypercoreIndex ?? null,
          hypercoreIndexType: entry.hypercoreIndexType ?? null,
          linkedEvmAddress: entry.linkedEvmAddress?.toLowerCase() ?? null,
          decimals: entry.decimals,
          unit: entry.unit,
          configuredCap: entry.configuredCap,
          riskApprovedMaximum: entry.riskApprovedMaximum,
        })),
      ),
    },
    keepers: {
      requiredCount: controls.keepers.requiredCount,
      freshnessWindowSeconds: controls.keepers.freshnessWindowSeconds,
      fundingAsset: {
        kind: controls.keepers.fundingAsset.kind,
        symbol: controls.keepers.fundingAsset.symbol,
        chainId: controls.keepers.fundingAsset.chainId,
        decimals: controls.keepers.fundingAsset.decimals,
        unit: controls.keepers.fundingAsset.unit,
      },
      keepers: byJson(
        controls.keepers.keepers.map((keeper) => ({
          id: keeper.id,
          operator: keeper.operator,
          address: keeper.address.toLowerCase(),
          enabled: keeper.enabled,
          minimumRequiredBalance: keeper.minimumRequiredBalance,
        })),
      ),
    },
    monitoring: {
      enabled: controls.monitoring.enabled,
      maxAlertTestAgeSeconds: controls.monitoring.maxAlertTestAgeSeconds,
      dashboards: controls.monitoring.dashboards.map((item) => item.sha256).sort(),
      alertRoutes: byJson(
        controls.monitoring.alertRoutes.map((route) => ({
          id: route.id,
          enabled: route.enabled,
          evidence: route.evidence.sha256,
        })),
      ),
    },
    incidentResponse: {
      incidentLedger: controls.incidentResponse.incidentLedger.sha256,
      freshnessWindowSeconds: controls.incidentResponse.freshnessWindowSeconds,
      recoveryDecision:
        controls.incidentResponse.recoveryDecision === undefined
          ? null
          : {
              priorOperationalEpoch:
                controls.incidentResponse.recoveryDecision.priorOperationalEpoch,
              newOperationalEpoch:
                controls.incidentResponse.recoveryDecision.newOperationalEpoch,
              commit: controls.incidentResponse.recoveryDecision.commit,
              deploymentId:
                controls.incidentResponse.recoveryDecision.deploymentId,
              canaryPlanSha256:
                controls.incidentResponse.recoveryDecision.canaryPlanSha256,
              canaryConfigurationSha256:
                controls.incidentResponse.recoveryDecision.canaryConfigurationSha256,
              evidence: controls.incidentResponse.recoveryDecision.evidence.sha256,
            },
      maxTestAgeSeconds: controls.incidentResponse.maxTestAgeSeconds,
      runbook: controls.incidentResponse.runbook.sha256,
      onCallEvidence: controls.incidentResponse.onCallEvidence.sha256,
      rollbackPlan: controls.incidentResponse.rollbackPlan.sha256,
    },
    withdrawalDrill: {
      maxAgeSeconds: controls.withdrawalDrill.maxAgeSeconds,
    },
    significantTvlGuard: {
      enforced: controls.significantTvlGuard.enforced,
      auditCompletionRequired: controls.significantTvlGuard.auditCompletionRequired,
      auditApprovalRequired: controls.significantTvlGuard.auditApprovalRequired,
      freshnessWindowSeconds:
        controls.significantTvlGuard.freshnessWindowSeconds,
      mode: controls.significantTvlGuard.mode,
    },
    canary: {
      guardAddress: controls.canary.guardAddress.toLowerCase(),
      chainId: controls.canary.chainId,
      accountingAsset: controls.canary.accountingAsset.toLowerCase(),
      decimals: controls.canary.decimals,
      unit: controls.canary.unit,
      durationSeconds: controls.canary.durationSeconds,
      policyMinimumDurationSeconds: controls.canary.policyMinimumDurationSeconds,
      minimumActivityCount: controls.canary.minimumActivityCount,
      maximumTvl: controls.canary.maximumTvl,
      riskApprovedMaximumTvl: controls.canary.riskApprovedMaximumTvl,
      configuration: controls.canary.configuration.sha256,
      plan: controls.canary.plan.sha256,
      successCriteria: controls.canary.successCriteria,
      rollbackCriteria: controls.canary.rollbackCriteria,
      withdrawOnlyCriteria: controls.canary.withdrawOnlyCriteria,
    },
  };
  return createHash("sha256")
    .update(JSON.stringify(fingerprintInput))
    .digest("hex");
}

interface ActivationConfiguration {
  schemaVersion: 1;
  commit: string;
  deploymentId: string;
  currentOperationalEpoch: string;
  proposedOperationalEpoch: string;
  guardAddress: string;
  chainId: 999;
  accountingAsset: string;
  decimals: number;
  unit: "accounting-asset-base-units";
  proposedLimit: string;
  riskApprovedMaximum: string;
  approvedBy: string;
  approvedAt: string;
  executionPayloadSha256: string;
  encodingVerificationSha256: string;
  approvalEvidenceSha256: string;
}

async function verifyActivationConfiguration(
  evidence: ReleaseEvidence,
  manifestPath: string,
  errors: GateError[],
): Promise<void> {
  const proposal = evidence.controls.significantTvlGuard.activationProposal;
  if (proposal === undefined) {
    return;
  }
  const path = "$.controls.significantTvlGuard.activationProposal.configuration";
  try {
    const absolutePath = resolve(dirname(manifestPath), proposal.configuration.path);
    const bytes = await readRegularFileNoFollow(
      absolutePath,
      MAX_PHASE_ONE_RESULT_BYTES,
    );
    if (
      createHash("sha256").update(bytes).digest("hex") !==
      proposal.configuration.sha256
    ) {
      throw new Error("canonical activation configuration digest changed");
    }
    const parsed = parseStrictJson(bytes.toString("utf8"));
    const structuralErrors: GateError[] = [];
    validateNode(
      parsed,
      activationConfigurationSchema,
      "$activationConfiguration",
      structuralErrors,
      [],
    );
    if (structuralErrors.length > 0) {
      throw new Error(
        `canonical activation configuration is invalid: ${structuralErrors[0].code} at ${structuralErrors[0].path}`,
      );
    }
    const configuration = parsed as ActivationConfiguration;
    const expected: Record<keyof ActivationConfiguration, string | number> = {
      schemaVersion: 1,
      commit: evidence.release.finalCommit,
      deploymentId: proposal.deploymentId,
      currentOperationalEpoch: proposal.currentOperationalEpoch,
      proposedOperationalEpoch: proposal.proposedOperationalEpoch,
      guardAddress: proposal.guardAddress,
      chainId: proposal.chainId,
      accountingAsset: proposal.accountingAsset,
      decimals: proposal.decimals,
      unit: proposal.unit,
      proposedLimit: proposal.proposedLimit,
      riskApprovedMaximum: proposal.riskApprovedMaximum,
      approvedBy: proposal.approvedBy,
      approvedAt: proposal.approvedAt,
      executionPayloadSha256: proposal.executionPayload.sha256,
      encodingVerificationSha256: proposal.encodingVerification.sha256,
      approvalEvidenceSha256: proposal.approvalEvidence.sha256,
    };
    for (const key of Object.keys(expected) as Array<keyof ActivationConfiguration>) {
      if (configuration[key] !== expected[key]) {
        throw new Error(
          `canonical activation configuration field ${key} does not match the gated proposal`,
        );
      }
    }
  } catch (error) {
    errors.push({
      code: "TVL_CONFIGURATION_BINDING_INVALID",
      path,
      message: safeErrorMessage(error),
    });
  }
}

async function verifyPriorCanaryGate(
  evidence: ReleaseEvidence,
  options: ValidationOptions,
  currentFingerprint: string,
  errors: GateError[],
): Promise<void> {
  const prior = evidence.controls.canary.mainnetCanaryGate;
  if (prior === undefined) {
    return;
  }
  if (options.phaseOnePublicKeyPem === undefined) {
    errors.push({
      code: "PHASE_ONE_PUBLIC_KEY_MISSING",
      path: "$trusted.phaseOnePublicKey",
      message: "significant-TVL verification requires the independently trusted Ed25519 phase-one attestation key",
    });
    return;
  }
  const currentManifest = await realpath(resolve(options.manifestPath));
  const priorManifest = resolve(dirname(options.manifestPath), prior.manifest.path);
  const priorManifestReal = await realpath(priorManifest);
  if (priorManifestReal === currentManifest) {
    errors.push({
      code: "PRIOR_GATE_MANIFEST_RECURSIVE",
      path: "$.controls.canary.mainnetCanaryGate.manifest",
      message: "the phase-one manifest cannot be the current phase-two manifest",
    });
    return;
  }

  const priorResult = await validateEvidenceFile(
    priorManifestReal,
    evidence.release.finalCommit,
    new Date(prior.evaluatedAt),
  );
  if (priorResult.verdict !== "pass" || priorResult.requestedGate !== "mainnet-canary") {
    errors.push({
      code: "PRIOR_MAINNET_CANARY_GATE_FAILED",
      path: "$.controls.canary.mainnetCanaryGate.manifest",
      message: "the exact hash-pinned phase-one manifest does not reproduce a passing mainnet-canary gate",
    });
    return;
  }

  try {
    const publicKey = createPublicKey(options.phaseOnePublicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") {
      throw new Error("trusted phase-one key is not Ed25519");
    }
    const publicKeyDer = publicKey.export({ type: "spki", format: "der" });
    const keyId = createHash("sha256").update(publicKeyDer).digest("hex");
    if (keyId !== prior.keyId) {
      throw new Error("trusted phase-one key ID does not match the manifest");
    }

    const resultPath = resolve(dirname(options.manifestPath), prior.result.path);
    const signaturePath = resolve(
      dirname(options.manifestPath),
      prior.signature.path,
    );
    const [resultBytes, signatureBytes] = await Promise.all([
      readRegularFileNoFollow(resultPath, MAX_PHASE_ONE_RESULT_BYTES),
      readRegularFileNoFollow(signaturePath, 64),
    ]);
    if (resultBytes.length === 0 || resultBytes.length > MAX_PHASE_ONE_RESULT_BYTES) {
      throw new Error("signed phase-one result has an invalid size");
    }
    if (signatureBytes.length !== 64) {
      throw new Error("Ed25519 phase-one signature must be exactly 64 bytes");
    }
    if (
      createHash("sha256").update(resultBytes).digest("hex") !==
      prior.result.sha256
    ) {
      throw new Error("phase-one result bytes no longer match their sealed digest");
    }
    if (
      createHash("sha256").update(signatureBytes).digest("hex") !==
      prior.signature.sha256
    ) {
      throw new Error("phase-one signature bytes no longer match their sealed digest");
    }
    if (!verifySignature(null, resultBytes, publicKey, signatureBytes)) {
      throw new Error("phase-one result signature verification failed");
    }
    const archivedResult = parseStrictJson(resultBytes.toString("utf8"));
    if (JSON.stringify(archivedResult) !== JSON.stringify(priorResult)) {
      throw new Error("signed phase-one result does not equal the reproduced result");
    }
  } catch (error) {
    errors.push({
      code: "PHASE_ONE_ATTESTATION_INVALID",
      path: "$.controls.canary.mainnetCanaryGate.signature",
      message: safeErrorMessage(error),
    });
    return;
  }

  const canaryStartedAt = evidence.controls.canary.startedAt;
  if (canaryStartedAt !== undefined) {
    const startTimeResult = await validateEvidenceFile(
      priorManifestReal,
      evidence.release.finalCommit,
      new Date(canaryStartedAt),
    );
    if (
      startTimeResult.verdict !== "pass" ||
      startTimeResult.requestedGate !== "mainnet-canary"
    ) {
      errors.push({
        code: "PRIOR_GATE_STALE_AT_CANARY_START",
        path: "$.controls.canary.startedAt",
        message: "the exact phase-one manifest no longer passed when the canary started",
      });
    }
  }

  const comparisons: Array<[string, unknown, unknown]> = [
    ["releaseId", priorResult.releaseId, prior.releaseId],
    ["deploymentId", priorResult.deploymentId, prior.deploymentId],
    ["operationalEpoch", priorResult.operationalEpoch, prior.operationalEpoch],
    ["evaluatedAt", priorResult.evaluatedAt, prior.evaluatedAt],
    ["manifestSha256", priorResult.manifestSha256, prior.manifest.sha256],
    ["operationalFingerprint", priorResult.operationalFingerprint, currentFingerprint],
  ];
  for (const [field, actual, expected] of comparisons) {
    if (actual !== expected) {
      errors.push({
        code: "PRIOR_GATE_BINDING_MISMATCH",
        path: `$.controls.canary.mainnetCanaryGate.${field}`,
        message: "the reproduced phase-one result does not bind to the current deployment, epoch, or control set",
      });
    }
  }
}

async function verifyArtifacts(
  artifacts: ArtifactUse[],
  manifestPath: string,
  errors: GateError[],
): Promise<number> {
  const manifestDirectory = dirname(resolve(manifestPath));
  let realDirectory: string;
  try {
    realDirectory = await realpath(manifestDirectory);
  } catch (error) {
    errors.push({
      code: "EVIDENCE_ROOT_UNAVAILABLE",
      path: "$",
      message: safeErrorMessage(error),
    });
    return 0;
  }

  const hashes = new Map<string, string>();
  const attempted = new Set<string>();
  const sorted = [...artifacts].sort((left, right) => left.path.localeCompare(right.path));
  for (const use of sorted) {
    const target = resolve(manifestDirectory, use.ref.path);
    attempted.add(target);
    try {
      if (isAbsolute(use.ref.path)) {
        throw new Error("absolute evidence paths are forbidden");
      }
      const targetStats = await lstat(target);
      if (!targetStats.isFile() || targetStats.isSymbolicLink()) {
        throw new Error("evidence target must be a regular file and not a symbolic link");
      }
      const realTarget = await realpath(target);
      const relativeTarget = relative(realDirectory, realTarget);
      if (
        relativeTarget === "" ||
        relativeTarget === ".." ||
        relativeTarget.startsWith(`..${sep}`) ||
        isAbsolute(relativeTarget)
      ) {
        throw new Error("evidence target escapes the manifest directory");
      }
      let actualHash = hashes.get(realTarget);
      if (actualHash === undefined) {
        if (targetStats.size === 0) {
          throw new Error("evidence target is empty");
        }
        actualHash = await sha256RegularFile(target, targetStats);
        hashes.set(realTarget, actualHash);
      }
      if (actualHash !== use.ref.sha256) {
        errors.push({
          code: "ARTIFACT_HASH_MISMATCH",
          path: `${use.path}.sha256`,
          message: `SHA-256 mismatch for ${use.ref.path}`,
        });
      }
    } catch (error) {
      errors.push({
        code: "ARTIFACT_UNAVAILABLE",
        path: `${use.path}.path`,
        message: `${use.ref.path}: ${safeErrorMessage(error)}`,
      });
    }
  }
  return attempted.size;
}

interface FileSnapshot {
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
  ctimeMs: number;
}

function sameFileSnapshot(left: FileSnapshot, right: FileSnapshot): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs
  );
}

async function readRegularFileNoFollow(
  path: string,
  maximumBytes: number,
): Promise<Buffer> {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error("target must be a regular file and not a symbolic link");
  }
  if (before.size === 0 || before.size > maximumBytes) {
    throw new Error(`target size must be between 1 and ${maximumBytes} bytes`);
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameFileSnapshot(before, opened)) {
      throw new Error("target changed between path validation and open");
    }
    const contents = await handle.readFile();
    const afterHandle = await handle.stat();
    const afterPath = await lstat(path);
    if (
      contents.length !== opened.size ||
      !sameFileSnapshot(opened, afterHandle) ||
      afterPath.isSymbolicLink() ||
      !sameFileSnapshot(opened, afterPath)
    ) {
      throw new Error("target changed while it was being read");
    }
    return contents;
  } finally {
    await handle.close();
  }
}

async function sha256RegularFile(
  path: string,
  expected: FileSnapshot,
): Promise<string> {
  if (expected.size === 0 || expected.size > MAX_ARTIFACT_BYTES) {
    throw new Error(
      `evidence target size must be between 1 and ${MAX_ARTIFACT_BYTES} bytes`,
    );
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameFileSnapshot(expected, opened)) {
      throw new Error("evidence target changed between validation and open");
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let position = 0;
    while (position < opened.size) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, opened.size - position),
        position,
      );
      if (bytesRead === 0) {
        throw new Error("evidence target ended before its recorded size");
      }
      hash.update(buffer.subarray(0, bytesRead));
      position += bytesRead;
    }
    const afterHandle = await handle.stat();
    const afterPath = await lstat(path);
    if (
      !sameFileSnapshot(opened, afterHandle) ||
      afterPath.isSymbolicLink() ||
      !sameFileSnapshot(opened, afterPath)
    ) {
      throw new Error("evidence target changed while it was being hashed");
    }
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}

function ensureNotFuture(
  value: string,
  path: string,
  now: Date,
  errors: GateError[],
): number | null {
  const parsed = timestampValue(value);
  if (parsed === null) {
    errors.push({
      code: "TIMESTAMP_INVALID",
      path,
      message: "timestamp is not a real canonical UTC date",
    });
    return null;
  }
  if (parsed > now.getTime()) {
    errors.push({
      code: "TIMESTAMP_IN_FUTURE",
      path,
      message: "evidence timestamp is in the future",
    });
  }
  return parsed;
}

function ensureFresh(
  value: string,
  maxAgeSeconds: number,
  path: string,
  now: Date,
  errors: GateError[],
): void {
  const parsed = ensureNotFuture(value, path, now, errors);
  if (parsed !== null && now.getTime() - parsed > maxAgeSeconds * 1_000) {
    errors.push({
      code: "EVIDENCE_STALE",
      path,
      message: `evidence is older than ${maxAgeSeconds} seconds`,
    });
  }
}

function ensureAfter(
  value: string,
  boundary: Date,
  path: string,
  code: string,
  errors: GateError[],
): void {
  const parsed = timestampValue(value);
  if (parsed === null) {
    errors.push({ code: "TIMESTAMP_INVALID", path, message: "timestamp is invalid" });
  } else if (parsed <= boundary.getTime()) {
    errors.push({ code, path, message: "approval expiry must be after evaluation time" });
  }
}

function timestampValue(value: string): number | null {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) {
    return null;
  }
  const canonical = new Date(parsed).toISOString().replace(".000Z", "Z");
  return canonical === value ? parsed : null;
}

function equalCommit(
  actual: string,
  expected: string,
  path: string,
  errors: GateError[],
): void {
  if (actual !== expected) {
    errors.push({
      code: "COMMIT_MISMATCH",
      path,
      message: `expected final commit ${expected}`,
    });
  }
}

function requiredTrue(path: string, control: string, errors: GateError[]): void {
  errors.push({
    code: "CONTROL_NOT_READY",
    path,
    message: `${control} must be evidenced as ready`,
  });
}

function missingCanaryField(field: string, errors: GateError[]): void {
  errors.push({
    code: "CANARY_COMPLETION_FIELD_MISSING",
    path: `$.controls.canary.${field}`,
    message: "completed canary evidence is incomplete",
  });
}

type CapEntry = ReleaseEvidence["controls"]["caps"]["entries"][number];

function capAssetIdentity(entry: CapEntry): string {
  if (entry.kind === "erc20") {
    return `erc20:${entry.chainId}:${entry.address?.toLowerCase() ?? "missing"}`;
  }
  if (entry.kind === "native") {
    return `native:${entry.chainId}:${entry.asset}`;
  }
  return `hypercore:${entry.hypercoreIndexType ?? "missing"}:${entry.hypercoreIndex ?? "missing"}`;
}

function validateCapAssetIdentity(
  entry: CapEntry,
  path: string,
  errors: GateError[],
): void {
  const invalid = (message: string): void => {
    errors.push({ code: "CAP_ASSET_IDENTITY_INVALID", path, message });
  };
  if (entry.kind === "erc20") {
    if (
      entry.address === undefined ||
      entry.unit !== "token-base-units" ||
      entry.hypercoreIndex !== undefined ||
      entry.hypercoreIndexType !== undefined ||
      entry.linkedEvmAddress !== undefined
    ) {
      invalid("ERC-20 caps require only a HyperEVM token address and token-base-units");
    }
    return;
  }
  if (entry.kind === "native") {
    if (
      entry.asset !== "HYPE" ||
      entry.decimals !== 18 ||
      entry.unit !== "native-base-units" ||
      entry.address !== undefined ||
      entry.hypercoreIndex !== undefined ||
      entry.hypercoreIndexType !== undefined ||
      entry.linkedEvmAddress !== undefined
    ) {
      invalid("native caps must identify HYPE with 18 decimals and no invented token address");
    }
    return;
  }
  if (
    entry.hypercoreIndex === undefined ||
    entry.hypercoreIndexType === undefined ||
    entry.unit !== "hypercore-asset-base-units" ||
    entry.address !== undefined
  ) {
    invalid("HyperCore caps require an explicit asset/token index type and index; only a linked EVM address is optional");
  }
}

function uniqueBy<T>(
  values: T[],
  key: (value: T) => string,
  path: string,
  label: string,
  errors: GateError[],
): void {
  const seen = new Set<string>();
  values.forEach((value, index) => {
    const itemKey = key(value);
    if (seen.has(itemKey)) {
      errors.push({
        code: "DUPLICATE_VALUE",
        path: `${path}[${index}]`,
        message: `duplicate ${label}: ${itemKey}`,
      });
    }
    seen.add(itemKey);
  });
}

function sameArtifact(left: ArtifactRef, right: ArtifactRef): boolean {
  return left.sha256 === right.sha256;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeError(path: string, expected: string, errors: GateError[]): void {
  errors.push({
    code: "TYPE_INVALID",
    path,
    message: `expected ${expected}`,
  });
}

function safeErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "unknown error";
}

function failedResult(expectedCommit: string, errors: GateError[]): GateResult {
  return {
    schemaVersion: 1,
    verdict: "fail",
    requestedGate: null,
    releaseId: null,
    deploymentId: null,
    operationalEpoch: null,
    evaluatedAt: null,
    manifestSha256: null,
    operationalFingerprint: null,
    expectedCommit,
    checkedArtifactCount: 0,
    errors,
  };
}
