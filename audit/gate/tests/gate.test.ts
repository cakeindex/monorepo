import { afterEach, describe, expect, test } from "bun:test";
import {
  createHash,
  generateKeyPairSync,
  sign as signBytes,
} from "node:crypto";
import {
  mkdir,
  mkdtemp,
  open as openFile,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import type { ArtifactRef, GateName, ReleaseEvidence } from "../src/types";
import { validateEvidenceFile, validateReleaseEvidence } from "../src/validate";

const FINAL_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const OTHER_COMMIT = "89abcdef0123456789abcdef0123456789abcdef";
const NOW = new Date("2026-07-18T12:00:00Z");
const temporaryDirectories: string[] = [];

interface Bundle {
  directory: string;
  manifestPath: string;
  evidence: ReleaseEvidence;
  artifactPaths: Map<string, string>;
  phaseOnePublicKeyPem?: string;
  writeManifest(): Promise<void>;
}

afterEach(async () => {
  const directories = temporaryDirectories.splice(0);
  await Promise.all(
    directories.map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("CAKE launch gate", () => {
  test("passes a complete mainnet-canary bundle with significant TVL locked", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const result = await validateEvidenceFile(bundle.manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("pass");
    expect(result.requestedGate).toBe("mainnet-canary");
    expect(result.errors).toEqual([]);
    expect(result.checkedArtifactCount).toBeGreaterThan(20);
  });

  test("passes a locked significant-TVL proposal only after audit approval and canary", async () => {
    const bundle = await makeBundle("significant-tvl");
    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      bundle.phaseOnePublicKeyPem,
    );

    expect(result.verdict).toBe("pass");
    expect(result.requestedGate).toBe("significant-tvl");
    expect(result.errors).toEqual([]);
  });

  test("fails closed when phase two lacks the independently trusted key", async () => {
    const bundle = await makeBundle("significant-tvl");
    const result = await validateEvidenceFile(bundle.manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("PHASE_ONE_PUBLIC_KEY_MISSING");
  });

  test("rejects a different Ed25519 phase-one trust key", async () => {
    const bundle = await makeBundle("significant-tvl");
    const { publicKey } = generateKeyPairSync("ed25519");
    const unrelatedKey = publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      unrelatedKey,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("PHASE_ONE_ATTESTATION_INVALID");
  });

  test("rejects a non-Ed25519 phase-one trust key", async () => {
    const bundle = await makeBundle("significant-tvl");
    const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const wrongKeyType = publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      wrongKeyType,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("PHASE_ONE_ATTESTATION_INVALID");
  });

  test("requires the canary-start decision to bind the attesting key", async () => {
    const bundle = await makeBundle("significant-tvl");
    const startDecision = bundle.evidence.controls.canary.startDecision;
    if (startDecision === undefined) {
      throw new Error("synthetic phase-one start decision is missing");
    }
    startDecision.phaseOneKeyId = "0".repeat(64);

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_START_DECISION_BINDING_MISMATCH");
  });

  test("rejects a re-sealed but invalid phase-one signature", async () => {
    const bundle = await makeBundle("significant-tvl");
    const signaturePath = bundle.artifactPaths.get(
      "prior-mainnet-canary-signature",
    );
    const priorGate = bundle.evidence.controls.canary.mainnetCanaryGate;
    const startDecision = bundle.evidence.controls.canary.startDecision;
    if (signaturePath === undefined || priorGate === undefined || startDecision === undefined) {
      throw new Error("synthetic phase-one attestation is incomplete");
    }
    const invalidSignature = Buffer.alloc(64, 0x5a);
    const invalidDigest = createHash("sha256")
      .update(invalidSignature)
      .digest("hex");
    await writeFile(signaturePath, invalidSignature);
    priorGate.signature.sha256 = invalidDigest;
    startDecision.phaseOneSignatureSha256 = invalidDigest;
    await bundle.writeManifest();

    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      bundle.phaseOnePublicKeyPem,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("PHASE_ONE_ATTESTATION_INVALID");
  });

  test("fails when the independently supplied checkout commit differs", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const result = await validateEvidenceFile(bundle.manifestPath, OTHER_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("COMMIT_MISMATCH");
    expect(result.checkedArtifactCount).toBe(0);
  });

  test("detects evidence artifact tampering", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const compilerSettings = bundle.artifactPaths.get("compiler-settings");
    if (compilerSettings === undefined) {
      throw new Error("test fixture did not create compiler settings evidence");
    }
    await writeFile(compilerSettings, "tampered after approval\n", "utf8");

    const result = await validateEvidenceFile(bundle.manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("ARTIFACT_HASH_MISMATCH");
  });

  test("rejects a symlink substituted for evidence", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const compilerSettings = bundle.artifactPaths.get("compiler-settings");
    const dependencyManifest = bundle.artifactPaths.get("dependency-manifest");
    if (compilerSettings === undefined || dependencyManifest === undefined) {
      throw new Error("test fixture did not create required evidence files");
    }
    await rm(compilerSettings);
    await symlink(dependencyManifest, compilerSettings);

    const result = await validateEvidenceFile(bundle.manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("ARTIFACT_UNAVAILABLE");
  });

  test("rejects an oversized evidence artifact before hashing", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const compilerSettings = bundle.artifactPaths.get("compiler-settings");
    if (compilerSettings === undefined) {
      throw new Error("test fixture did not create compiler settings evidence");
    }
    const handle = await openFile(compilerSettings, "r+");
    try {
      await handle.truncate(256 * 1024 * 1024 + 1);
    } finally {
      await handle.close();
    }

    const result = await validateEvidenceFile(bundle.manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("ARTIFACT_UNAVAILABLE");
  });

  test("rejects traversal paths before accessing artifacts", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.scope.compiler.settings.path = "../outside.json";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("STRING_FORMAT_INVALID");
    expect(result.checkedArtifactCount).toBe(0);
  });

  test("rejects duplicate JSON keys instead of accepting last-value wins", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const serialized = await readFile(bundle.manifestPath, "utf8");
    await writeFile(
      bundle.manifestPath,
      serialized.replace('"schemaVersion": 1,', '"schemaVersion": 1, "schemaVersion": 1,'),
      "utf8",
    );

    const result = await validateEvidenceFile(bundle.manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("MANIFEST_READ_OR_PARSE_FAILED");
    expect(result.errors[0]?.message).toContain("duplicate JSON key");
  });

  test("blocks accepted critical and high findings", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.reviews.findings[0].severity = "high";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CRITICAL_OR_HIGH_BLOCKER");
  });

  test("requires every source-reported finding in the tracking register", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.reviews.sources[1].findingIds.push("MANUAL-UNTRACKED-1");

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("AUDIT_FINDING_UNTRACKED");
  });

  test("requires resolved-finding retests against the exact final commit", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const resolved = bundle.evidence.reviews.findings[1];
    if (resolved.retest === undefined) {
      throw new Error("test fixture resolved finding is missing a retest");
    }
    resolved.retest.commit = OTHER_COMMIT;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("COMMIT_MISMATCH");
  });

  test("rejects a review run scoped to a stale commit", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.reviews.sources[0].scopeCommit = OTHER_COMMIT;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("COMMIT_MISMATCH");
  });

  test("blocks underfunded or non-independent keepers", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.keepers.keepers[0].balance = "99";
    bundle.evidence.controls.keepers.keepers[1].operator =
      bundle.evidence.controls.keepers.keepers[0].operator;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("KEEPER_UNDERFUNDED");
    expect(errorCodes(result)).toContain("DUPLICATE_VALUE");
  });

  test("rejects whitespace-padded keeper operator identities", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.keepers.keepers[1].operator = "operator-a ";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("STRING_FORMAT_INVALID");
  });

  test("blocks stale drills and alert tests", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.monitoring.lastAlertTest.testedAt =
      "2026-07-01T00:00:00Z";
    bundle.evidence.controls.monitoring.maxAlertTestAgeSeconds = 86_400;
    bundle.evidence.controls.withdrawalDrill.completedAt = "2026-07-01T00:00:00Z";
    bundle.evidence.controls.withdrawalDrill.maxAgeSeconds = 86_400;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result).filter((code) => code === "EVIDENCE_STALE")).toHaveLength(2);
  });

  test("blocks stale governance and significant-TVL guard observations", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.governance.observedAt = "2026-07-01T00:00:00Z";
    bundle.evidence.controls.significantTvlGuard.observedAt =
      "2026-07-01T00:00:00Z";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result).filter((code) => code === "EVIDENCE_STALE")).toHaveLength(2);
  });

  test("blocks significant-TVL approval before canary completion", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined) {
      throw new Error("significant-TVL test fixture is missing its proposal");
    }
    proposal.approvedAt = "2026-07-13T00:00:00Z";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("TVL_APPROVAL_PRECEDES_CANARY_COMPLETION");
  });

  test("requires significant-TVL approval to be strictly after canary completion", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined || bundle.evidence.controls.canary.completedAt === undefined) {
      throw new Error("significant-TVL test fixture is incomplete");
    }
    proposal.approvedAt = bundle.evidence.controls.canary.completedAt;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("TVL_APPROVAL_PRECEDES_CANARY_COMPLETION");
  });

  test("requires a result for every approved canary criterion", async () => {
    const bundle = await makeBundle("significant-tvl");
    bundle.evidence.controls.canary.criterionResults?.pop();

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_CRITERION_RESULT_MISSING");
  });

  test("blocks significant TVL when a canary safety criterion triggered", async () => {
    const bundle = await makeBundle("significant-tvl");
    const rollbackResult = bundle.evidence.controls.canary.criterionResults?.find(
      (result) => result.action === "rollback",
    );
    if (rollbackResult === undefined) {
      throw new Error("synthetic rollback criterion result is missing");
    }
    rollbackResult.decisionValue = "1";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_SAFETY_CRITERION_TRIGGERED");
  });

  test("requires the approved minimum canary activity", async () => {
    const bundle = await makeBundle("significant-tvl");
    bundle.evidence.controls.canary.observedActivityCount = 9;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_ACTIVITY_INSUFFICIENT");
  });

  test("blocks a significant-TVL proposal above its approved maximum", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined) {
      throw new Error("significant-TVL test fixture is missing its proposal");
    }
    proposal.proposedLimit = "201";
    proposal.riskApprovedMaximum = "200";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain(
      "TVL_PROPOSED_LIMIT_EXCEEDS_APPROVED_MAXIMUM",
    );
  });

  test("binds the numeric proposal to the canonical execution configuration", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined) {
      throw new Error("significant-TVL test fixture is missing its proposal");
    }
    proposal.proposedLimit = "149000000000000000000";
    await bundle.writeManifest();

    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      bundle.phaseOnePublicKeyPem,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("TVL_CONFIGURATION_BINDING_INVALID");
  });

  test("requires the significant-TVL target to be a source-verified deployment", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined) {
      throw new Error("significant-TVL test fixture is missing its proposal");
    }
    proposal.guardAddress = addressOf("9");

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("TVL_GUARD_DEPLOYMENT_UNVERIFIED");
  });

  test("requires significant-TVL activation to rotate the operational epoch", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined) {
      throw new Error("significant-TVL test fixture is missing its proposal");
    }
    proposal.proposedOperationalEpoch = proposal.currentOperationalEpoch;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("TVL_PROPOSED_EPOCH_NOT_NEW");
  });

  test("rejects a proposal whose bytes equal the locked canary configuration", async () => {
    const bundle = await makeBundle("significant-tvl");
    const proposal = bundle.evidence.controls.significantTvlGuard.activationProposal;
    if (proposal === undefined) {
      throw new Error("significant-TVL test fixture is missing its proposal");
    }
    proposal.configuration = {
      path: "evidence/copied-canary-configuration.txt",
      sha256: bundle.evidence.controls.canary.configuration.sha256,
    };

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("TVL_PROPOSED_CONFIGURATION_NOT_NEW");
  });

  test("binds the canary plan to the fresh observed on-chain cap", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.canary.maximumTvl = "999";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_CAP_BINDING_MISMATCH");
  });

  test("rejects an invented token address for native HYPE", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.caps.entries[0].address = addressOf("4");

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CAP_ASSET_IDENTITY_INVALID");
  });

  test("accepts an explicit HyperCore token-index cap identity", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const entry = bundle.evidence.controls.caps.entries[0];
    entry.asset = "PURR";
    entry.kind = "hypercore";
    entry.decimals = 5;
    entry.unit = "hypercore-asset-base-units";
    entry.hypercoreIndex = 1;
    entry.hypercoreIndexType = "token";
    entry.linkedEvmAddress = addressOf("4");

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("pass");
  });

  test("rejects controls mixed across operational epochs", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.monitoring.operationalEpoch = "unrelated-epoch";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("OPERATIONAL_BINDING_MISMATCH");
  });

  test("requires distinct multisig and timelock governance layers", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.governance.timelock.address =
      bundle.evidence.controls.governance.multisig.address;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("GOVERNANCE_LAYERS_NOT_DISTINCT");
  });

  test("allows a separately authorized recovery canary in a rotated epoch", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const incident = bundle.evidence.controls.incidentResponse;
    incident.riskMode = "recovery-canary";
    incident.recoveryDecision = {
      approved: true,
      commit: FINAL_COMMIT,
      deploymentId: incident.deploymentId,
      priorOperationalEpoch: "pre-incident-epoch",
      newOperationalEpoch: incident.operationalEpoch,
      canaryPlanSha256: bundle.evidence.controls.canary.plan.sha256,
      canaryConfigurationSha256:
        bundle.evidence.controls.canary.configuration.sha256,
      approvedBy: "incident-commander",
      approvedAt: "2026-07-17T00:00:00Z",
      evidence: incident.incidentLedger,
    };

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("pass");
  });

  test("blocks recovery-canary mode without a new-epoch recovery decision", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.incidentResponse.riskMode = "recovery-canary";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("RECOVERY_DECISION_MISSING");
  });

  test("rejects a recovery decision for a different deployment", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const incident = bundle.evidence.controls.incidentResponse;
    incident.riskMode = "recovery-canary";
    incident.recoveryDecision = {
      approved: true,
      commit: FINAL_COMMIT,
      deploymentId: "different-deployment",
      priorOperationalEpoch: "pre-incident-epoch",
      newOperationalEpoch: incident.operationalEpoch,
      canaryPlanSha256: bundle.evidence.controls.canary.plan.sha256,
      canaryConfigurationSha256:
        bundle.evidence.controls.canary.configuration.sha256,
      approvedBy: "incident-commander",
      approvedAt: "2026-07-17T00:00:00Z",
      evidence: incident.incidentLedger,
    };

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("RECOVERY_DEPLOYMENT_MISMATCH");
  });

  test("rejects a canary control set changed after its start decision", async () => {
    const bundle = await makeBundle("significant-tvl");
    bundle.evidence.controls.keepers.keepers[0].operator = "replacement-operator";
    await bundle.writeManifest();

    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      bundle.phaseOnePublicKeyPem,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_START_DECISION_BINDING_MISMATCH");
  });

  test("rejects phase-one evidence that was stale when the canary started", async () => {
    const bundle = await makeBundle("significant-tvl");
    bundle.evidence.controls.canary.startedAt = "2026-07-10T13:00:00Z";
    bundle.evidence.controls.canary.criterionResults?.forEach((result) => {
      result.observedFrom = "2026-07-10T13:00:00Z";
    });
    await bundle.writeManifest();

    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      bundle.phaseOnePublicKeyPem,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("PRIOR_GATE_STALE_AT_CANARY_START");
  });

  test("fingerprints cap freshness policy across phase boundaries", async () => {
    const bundle = await makeBundle("significant-tvl");
    bundle.evidence.controls.caps.freshnessWindowSeconds = 172_800;
    const probe = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });
    const startDecision = bundle.evidence.controls.canary.startDecision;
    if (probe.operationalFingerprint === null || startDecision === undefined) {
      throw new Error("synthetic fingerprint fixture is incomplete");
    }
    startDecision.operationalFingerprint = probe.operationalFingerprint;
    await bundle.writeManifest();

    const result = await validateEvidenceFile(
      bundle.manifestPath,
      FINAL_COMMIT,
      NOW,
      bundle.phaseOnePublicKeyPem,
    );

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("PRIOR_GATE_BINDING_MISMATCH");
  });

  test("requires mainnet-canary authorization before the canary starts", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.canary.status = "in-progress";
    bundle.evidence.controls.canary.startedAt = "2026-07-17T00:00:00Z";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_ALREADY_STARTED");
  });

  test("rejects an already-enabled guard at the significant-TVL gate", async () => {
    const bundle = await makeBundle("significant-tvl");
    (bundle.evidence.controls.significantTvlGuard as unknown as { mode: string }).mode =
      "enabled";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("LITERAL_VALUE_INVALID");
  });

  test("rejects a canary that started before professional audit approval", async () => {
    const bundle = await makeBundle("significant-tvl");
    bundle.evidence.controls.canary.startedAt = "2026-07-01T12:00:00Z";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("CANARY_STARTED_BEFORE_AUDIT_APPROVAL");
  });

  test("rejects unknown fields to prevent misspelled controls", async () => {
    const bundle = await makeBundle("mainnet-canary");
    const monitoring = bundle.evidence.controls.monitoring as unknown as Record<
      string,
      unknown
    >;
    monitoring.moniteringEnabled = true;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("UNKNOWN_PROPERTY");
  });

  test("rejects testnet deployments at the mainnet gate", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.sourceVerification.deployments[0].chainId = 998;

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("LITERAL_VALUE_INVALID");
  });

  test("rejects zero addresses for every address-bearing control", async () => {
    const bundle = await makeBundle("mainnet-canary");
    bundle.evidence.controls.sourceVerification.deployments[0].address =
      "0x0000000000000000000000000000000000000000";

    const result = await validateReleaseEvidence(bundle.evidence, {
      expectedCommit: FINAL_COMMIT,
      manifestPath: bundle.manifestPath,
      now: NOW,
    });

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("STRING_FORMAT_INVALID");
  });

  test("rejects an oversized manifest before parsing it", async () => {
    const directory = await mkdtemp(join(tmpdir(), "cake-launch-gate-large-"));
    temporaryDirectories.push(directory);
    const manifestPath = join(directory, "release-evidence.json");
    await writeFile(manifestPath, Buffer.alloc(16 * 1024 * 1024 + 1, 0x20));

    const result = await validateEvidenceFile(manifestPath, FINAL_COMMIT, NOW);

    expect(result.verdict).toBe("fail");
    expect(errorCodes(result)).toContain("MANIFEST_TOO_LARGE");
  });
});

async function makeBundle(requestedGate: GateName): Promise<Bundle> {
  const directory = await mkdtemp(join(tmpdir(), "cake-launch-gate-"));
  temporaryDirectories.push(directory);
  const evidenceDirectory = join(directory, "evidence");
  await mkdir(evidenceDirectory);

  const refs = new Map<string, ArtifactRef>();
  const artifactPaths = new Map<string, string>();
  const writes: Promise<void>[] = [];
  const refWithContents = (
    label: string,
    contents: string | Buffer,
    extension = "txt",
  ): ArtifactRef => {
    const existing = refs.get(label);
    if (existing !== undefined) {
      return existing;
    }
    const relativePath = `evidence/${label}.${extension}`;
    const absolutePath = join(directory, relativePath);
    const created = {
      path: relativePath,
      sha256: createHash("sha256").update(contents).digest("hex"),
    };
    refs.set(label, created);
    artifactPaths.set(label, absolutePath);
    writes.push(writeFile(absolutePath, contents));
    return created;
  };
  const ref = (label: string): ArtifactRef =>
    refWithContents(
      label,
      `Synthetic launch-gate test evidence for ${label}.\n`,
    );

  const professionalReport = ref("professional-audit-report");
  const canaryCompletion =
    requestedGate === "significant-tvl"
      ? {
          startedAt: "2026-07-10T00:00:00Z",
          completedAt: "2026-07-14T00:00:00Z",
          outcome: "passed" as const,
          resultEvidence: ref("canary-results"),
          observedActivityCount: 12,
          activityEvidence: ref("canary-activity-ledger"),
          criterionResults: [
            {
              criterionId: "canary-success",
              action: "continue" as const,
              decisionValue: "1",
              observedFrom: "2026-07-10T00:00:00Z",
              observedUntil: "2026-07-14T00:00:00Z",
              evidence: ref("canary-success-result"),
            },
            {
              criterionId: "canary-rollback",
              action: "rollback" as const,
              decisionValue: "0",
              observedFrom: "2026-07-10T00:00:00Z",
              observedUntil: "2026-07-14T00:00:00Z",
              evidence: ref("canary-rollback-result"),
            },
            {
              criterionId: "canary-withdraw-only",
              action: "withdraw-only" as const,
              decisionValue: "0",
              observedFrom: "2026-07-10T00:00:00Z",
              observedUntil: "2026-07-14T00:00:00Z",
              evidence: ref("canary-withdraw-only-result"),
            },
          ],
          startDecision: {
            approved: true as const,
            deploymentId: "hyperevm-mainnet-release-1",
            operationalEpoch: "canary-epoch-1",
            phaseOneReleaseId: "pending-phase-one-release",
            phaseOneManifestSha256: "0".repeat(64),
            phaseOneResultSha256: "0".repeat(64),
            phaseOneSignatureSha256: "0".repeat(64),
            phaseOneKeyId: "0".repeat(64),
            operationalFingerprint: "0".repeat(64),
            approvedBy: "release-council",
            approvedAt: "2026-07-09T18:00:00Z",
            evidence: ref("mainnet-canary-start-decision"),
          },
        }
      : {};
  const tvlProposal =
    requestedGate === "significant-tvl"
      ? (() => {
          const executionPayload = ref("significant-tvl-execution-payload");
          const encodingVerification = ref(
            "significant-tvl-encoding-verification",
          );
          const approvalEvidence = ref("significant-tvl-exact-limit-approval");
          const canonicalConfiguration = {
            schemaVersion: 1,
            commit: FINAL_COMMIT,
            deploymentId: "hyperevm-mainnet-release-1",
            currentOperationalEpoch: "canary-epoch-1",
            proposedOperationalEpoch: "significant-tvl-epoch-2",
            guardAddress: addressOf("1"),
            chainId: 999,
            accountingAsset: addressOf("8"),
            decimals: 18,
            unit: "accounting-asset-base-units",
            proposedLimit: "150000000000000000000",
            riskApprovedMaximum: "200000000000000000000",
            approvedBy: "risk-council",
            approvedAt: "2026-07-15T00:00:00Z",
            executionPayloadSha256: executionPayload.sha256,
            encodingVerificationSha256: encodingVerification.sha256,
            approvalEvidenceSha256: approvalEvidence.sha256,
          };
          return {
          mode: "locked" as const,
          activationProposal: {
            guardAddress: addressOf("1"),
            chainId: 999 as const,
            deploymentId: "hyperevm-mainnet-release-1",
            currentOperationalEpoch: "canary-epoch-1",
            proposedOperationalEpoch: "significant-tvl-epoch-2",
            proposedLimit: "150000000000000000000",
            accountingAsset: addressOf("8"),
            decimals: 18,
            unit: "accounting-asset-base-units" as const,
            riskApprovedMaximum: "200000000000000000000",
            approvedBy: "risk-council",
            approvedAt: "2026-07-15T00:00:00Z",
            configuration: refWithContents(
              "significant-tvl-configuration-proposal",
              `${JSON.stringify(canonicalConfiguration, null, 2)}\n`,
              "json",
            ),
            executionPayload,
            encodingVerification,
            approvalEvidence,
          },
        };
        })()
      : { mode: "locked" as const };

  const evidence: ReleaseEvidence = {
    schemaVersion: 1,
    release: {
      id: `cake-${requestedGate}-synthetic-test`,
      requestedGate,
      finalCommit: FINAL_COMMIT,
      createdAt: "2026-07-18T11:00:00Z",
    },
    scope: {
      commit: FINAL_COMMIT,
      compiler: {
        name: "solc",
        version: "0.8.30+commit.73712a01",
        settings: ref("compiler-settings"),
      },
      dependencies: {
        manifests: [ref("dependency-manifest")],
        lockfiles: [ref("dependency-lockfile")],
      },
      deployments: ref("deployments"),
      privilegedRoles: ref("privileged-roles"),
      assetManifest: ref("asset-manifest"),
      excludedComponents: ref("excluded-components"),
    },
    auditPackage: {
      protocolAdr: ref("protocol-adr"),
      threatModel: ref("threat-model"),
      invariants: ref("invariants"),
      accountingEquations: ref("accounting-equations"),
      stateDiagrams: ref("state-diagrams"),
      testMatrix: ref("test-matrix"),
      testResults: ref("test-results"),
      gasReport: ref("gas-report"),
      sizeReport: ref("size-report"),
      knownLimitations: ref("known-limitations"),
      buildInstructions: ref("build-instructions"),
      simulatorFixtures: [ref("simulator-fixture")],
    },
    reviews: {
      triageReport: ref("triage-report"),
      sources: [
        {
          id: "static-slither",
          type: "static-analysis",
          name: "slither",
          versionOrRevision: "0.11.3",
          scopeCommit: FINAL_COMMIT,
          completedAt: "2026-07-01T00:00:00Z",
          report: ref("static-analysis-report"),
          findingIds: ["STATIC-1"],
        },
        {
          id: "manual-security-review",
          type: "manual-review",
          name: "internal-security-review",
          versionOrRevision: "review-2026-07-01",
          scopeCommit: FINAL_COMMIT,
          completedAt: "2026-07-01T00:00:00Z",
          report: ref("manual-review-report"),
          findingIds: [],
        },
        {
          id: "independent-audit",
          type: "professional-audit",
          name: "Synthetic-Auditor",
          versionOrRevision: "final-v1",
          scopeCommit: FINAL_COMMIT,
          completedAt: "2026-07-01T00:00:00Z",
          report: professionalReport,
          findingIds: ["AUDIT-C-1"],
        },
      ],
      findings: [
        {
          id: "STATIC-1",
          sourceId: "static-slither",
          severity: "medium",
          owner: "protocol-team",
          status: "accepted",
          tracking: ref("finding-static-1"),
          riskAcceptance: {
            approvedBy: "security-council",
            expiresAt: "2027-01-01T00:00:00Z",
            evidence: ref("finding-static-1-acceptance"),
          },
        },
        {
          id: "AUDIT-C-1",
          sourceId: "independent-audit",
          severity: "critical",
          owner: "protocol-team",
          status: "resolved",
          tracking: ref("finding-audit-c-1"),
          resolutionCommit: FINAL_COMMIT,
          retest: {
            status: "passed",
            commit: FINAL_COMMIT,
            testedAt: "2026-07-17T00:00:00Z",
            evidence: ref("finding-audit-c-1-retest"),
          },
        },
      ],
    },
    professionalAudit: {
      completed: true,
      auditor: "Synthetic-Auditor",
      scopeCommit: FINAL_COMMIT,
      completedAt: "2026-07-01T00:00:00Z",
      report: professionalReport,
      approved: true,
      approvedBy: "security-council",
      approvedAt: "2026-07-02T00:00:00Z",
      approvalEvidence: ref("professional-audit-approval"),
    },
    controls: {
      sourceVerification: {
        verified: true,
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        freshnessWindowSeconds: 172_800,
        deployments: [
          {
            name: "CakeVault",
            address: addressOf("1"),
            chainId: 999,
            verifiedAt: "2026-07-17T00:00:00Z",
            evidence: ref("verified-source"),
          },
        ],
      },
      governance: {
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        freshnessWindowSeconds: 86_400,
        observedAt: "2026-07-18T11:00:00Z",
        policy: ref("governance-policy"),
        multisig: {
          active: true,
          address: addressOf("2"),
          threshold: 2,
          signerCount: 3,
          signerTopology: ref("multisig-signer-topology"),
          evidence: ref("multisig"),
        },
        timelock: {
          active: true,
          address: addressOf("3"),
          delaySeconds: 172_800,
          policyMinimumDelaySeconds: 86_400,
          evidence: ref("timelock"),
        },
      },
      caps: {
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        approved: true,
        approvedBy: "risk-council",
        approvedAt: "2026-07-02T00:00:00Z",
        freshnessWindowSeconds: 86_400,
        policy: ref("caps-policy"),
        canaryTvl: {
          guardAddress: addressOf("1"),
          chainId: 999,
          accountingAsset: addressOf("8"),
          decimals: 18,
          unit: "accounting-asset-base-units",
          configuredMaximumTvl: "100000000000000000000",
          riskApprovedMaximumTvl: "200000000000000000000",
          observedAt: "2026-07-18T11:00:00Z",
          configuration: ref("canary-configuration"),
          evidence: ref("observed-canary-cap"),
        },
        entries: [
          {
            asset: "HYPE",
            kind: "native",
            chainId: 999,
            decimals: 18,
            unit: "native-base-units",
            configuredCap: "1000000000000000000000",
            riskApprovedMaximum: "2000000000000000000000",
            observedAt: "2026-07-18T11:00:00Z",
            evidence: ref("configured-caps"),
          },
        ],
      },
      keepers: {
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        fundingAsset: {
          kind: "native",
          symbol: "HYPE",
          chainId: 999,
          decimals: 18,
          unit: "native-base-units",
        },
        requiredCount: 2,
        freshnessWindowSeconds: 86_400,
        keepers: [
          {
            id: "keeper-a",
            operator: "operator-a",
            address: addressOf("5"),
            enabled: true,
            balance: "1000",
            minimumRequiredBalance: "100",
            observedAt: "2026-07-18T11:00:00Z",
            evidence: ref("keeper-a"),
          },
          {
            id: "keeper-b",
            operator: "operator-b",
            address: addressOf("6"),
            enabled: true,
            balance: "1000",
            minimumRequiredBalance: "100",
            observedAt: "2026-07-18T11:00:00Z",
            evidence: ref("keeper-b"),
          },
        ],
      },
      monitoring: {
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        enabled: true,
        maxAlertTestAgeSeconds: 86_400,
        dashboards: [ref("monitoring-dashboard")],
        alertRoutes: [
          { id: "pager", enabled: true, evidence: ref("pager-route") },
        ],
        lastAlertTest: {
          passed: true,
          testedAt: "2026-07-18T11:00:00Z",
          evidence: ref("alert-test"),
        },
      },
      incidentResponse: {
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        freshnessWindowSeconds: 86_400,
        observedAt: "2026-07-18T11:00:00Z",
        riskMode: "normal",
        activeIncidentCount: 0,
        incidentLedger: ref("incident-ledger"),
        onCallConfigured: true,
        maxTestAgeSeconds: 86_400,
        runbook: ref("incident-runbook"),
        onCallEvidence: ref("on-call"),
        rollbackPlan: ref("rollback-plan"),
        withdrawOnlyModeTest: {
          passed: true,
          commit: FINAL_COMMIT,
          testedAt: "2026-07-18T11:00:00Z",
          evidence: ref("withdraw-only-test"),
        },
      },
      withdrawalDrill: {
        passed: true,
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        completedAt: "2026-07-18T11:00:00Z",
        maxAgeSeconds: 86_400,
        evidence: ref("withdrawal-drill"),
      },
      significantTvlGuard: {
        enforced: true,
        auditCompletionRequired: true,
        auditApprovalRequired: true,
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        freshnessWindowSeconds: 86_400,
        observedAt: "2026-07-18T11:00:00Z",
        evidence: ref("significant-tvl-guard"),
        ...tvlProposal,
      },
      canary: {
        commit: FINAL_COMMIT,
        deploymentId: "hyperevm-mainnet-release-1",
        operationalEpoch: "canary-epoch-1",
        guardAddress: addressOf("1"),
        chainId: 999,
        accountingAsset: addressOf("8"),
        decimals: 18,
        unit: "accounting-asset-base-units",
        status: requestedGate === "significant-tvl" ? "completed" : "not-started",
        durationSeconds: 259_200,
        policyMinimumDurationSeconds: 172_800,
        minimumActivityCount: 10,
        maximumTvl: "100000000000000000000",
        riskApprovedMaximumTvl: "200000000000000000000",
        configuration: ref("canary-configuration"),
        plan: ref("canary-plan"),
        successCriteria: [
          {
            id: "canary-success",
            metric: "accounting-drift-bps",
            comparator: "lte",
            threshold: "1",
            observationWindowSeconds: 3_600,
            action: "continue",
          },
        ],
        rollbackCriteria: [
          {
            id: "canary-rollback",
            metric: "failed-rebalances",
            comparator: "gt",
            threshold: "0",
            observationWindowSeconds: 3_600,
            action: "rollback",
          },
        ],
        withdrawOnlyCriteria: [
          {
            id: "canary-withdraw-only",
            metric: "share-insolvency-bps",
            comparator: "gt",
            threshold: "0",
            observationWindowSeconds: 60,
            action: "withdraw-only",
          },
        ],
        ...canaryCompletion,
      },
    },
  };

  await Promise.all(writes);
  let phaseOnePublicKeyPem: string | undefined;
  if (requestedGate === "significant-tvl") {
    const prior = structuredClone(evidence);
    prior.release.id = "cake-mainnet-canary-prior-test";
    prior.release.requestedGate = "mainnet-canary";
    prior.release.createdAt = "2026-07-09T12:00:00Z";
    prior.controls.canary.status = "not-started";
    delete prior.controls.canary.startedAt;
    delete prior.controls.canary.completedAt;
    delete prior.controls.canary.outcome;
    delete prior.controls.canary.resultEvidence;
    delete prior.controls.canary.observedActivityCount;
    delete prior.controls.canary.activityEvidence;
    delete prior.controls.canary.criterionResults;
    delete prior.controls.canary.startDecision;
    delete prior.controls.canary.mainnetCanaryGate;
    delete prior.controls.significantTvlGuard.activationProposal;
    prior.controls.sourceVerification.deployments[0].verifiedAt =
      "2026-07-09T12:00:00Z";
    prior.controls.governance.observedAt = "2026-07-09T12:00:00Z";
    prior.controls.caps.canaryTvl.observedAt = "2026-07-09T12:00:00Z";
    prior.controls.caps.entries[0].observedAt = "2026-07-09T12:00:00Z";
    prior.controls.keepers.keepers.forEach((keeper) => {
      keeper.observedAt = "2026-07-09T12:00:00Z";
    });
    prior.controls.monitoring.lastAlertTest.testedAt = "2026-07-09T12:00:00Z";
    prior.controls.incidentResponse.withdrawOnlyModeTest.testedAt =
      "2026-07-09T12:00:00Z";
    prior.controls.incidentResponse.observedAt = "2026-07-09T12:00:00Z";
    prior.controls.significantTvlGuard.observedAt = "2026-07-09T12:00:00Z";
    prior.controls.withdrawalDrill.completedAt = "2026-07-09T12:00:00Z";
    const resolvedFinding = prior.reviews.findings.find(
      (finding) => finding.status === "resolved",
    );
    if (resolvedFinding?.retest !== undefined) {
      resolvedFinding.retest.testedAt = "2026-07-04T12:00:00Z";
    }

    const priorContents = `${JSON.stringify(prior, null, 2)}\n`;
    const priorRelativePath = "prior-mainnet-canary.json";
    const priorAbsolutePath = join(directory, priorRelativePath);
    await writeFile(priorAbsolutePath, priorContents, "utf8");
    artifactPaths.set("prior-mainnet-canary-manifest", priorAbsolutePath);
    const priorResult = await validateEvidenceFile(
      priorAbsolutePath,
      FINAL_COMMIT,
      new Date(prior.release.createdAt),
    );
    if (priorResult.verdict !== "pass" || priorResult.operationalFingerprint === null) {
      throw new Error(
        `synthetic phase-one gate did not pass: ${JSON.stringify(priorResult.errors)}`,
      );
    }
    const resultBytes = Buffer.from(`${JSON.stringify(priorResult, null, 2)}\n`);
    const resultRelativePath = "prior-mainnet-canary-result.json";
    const resultAbsolutePath = join(directory, resultRelativePath);
    await writeFile(resultAbsolutePath, resultBytes);
    artifactPaths.set("prior-mainnet-canary-result", resultAbsolutePath);

    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    const signatureBytes = signBytes(null, resultBytes, privateKey);
    const signatureRelativePath = "prior-mainnet-canary-result.sig";
    const signatureAbsolutePath = join(directory, signatureRelativePath);
    await writeFile(signatureAbsolutePath, signatureBytes);
    artifactPaths.set("prior-mainnet-canary-signature", signatureAbsolutePath);
    phaseOnePublicKeyPem = publicKey
      .export({ type: "spki", format: "pem" })
      .toString();
    const keyId = createHash("sha256")
      .update(publicKey.export({ type: "spki", format: "der" }))
      .digest("hex");
    const manifestSha256 = createHash("sha256")
      .update(priorContents)
      .digest("hex");
    const resultSha256 = createHash("sha256").update(resultBytes).digest("hex");
    const signatureSha256 = createHash("sha256")
      .update(signatureBytes)
      .digest("hex");
    evidence.controls.canary.mainnetCanaryGate = {
      releaseId: prior.release.id,
      deploymentId: prior.controls.canary.deploymentId,
      operationalEpoch: prior.controls.canary.operationalEpoch,
      evaluatedAt: prior.release.createdAt,
      manifest: {
        path: priorRelativePath,
        sha256: manifestSha256,
      },
      result: { path: resultRelativePath, sha256: resultSha256 },
      signature: { path: signatureRelativePath, sha256: signatureSha256 },
      keyId,
    };
    const startDecision = evidence.controls.canary.startDecision;
    if (startDecision === undefined) {
      throw new Error("synthetic significant-TVL fixture lacks a start decision");
    }
    startDecision.phaseOneReleaseId = prior.release.id;
    startDecision.phaseOneManifestSha256 = manifestSha256;
    startDecision.phaseOneResultSha256 = resultSha256;
    startDecision.phaseOneSignatureSha256 = signatureSha256;
    startDecision.phaseOneKeyId = keyId;
    startDecision.operationalFingerprint = priorResult.operationalFingerprint;
  }
  const manifestPath = join(directory, "release-evidence.json");
  const writeManifest = () =>
    writeFile(manifestPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");
  await writeManifest();
  return {
    directory,
    manifestPath,
    evidence,
    artifactPaths,
    phaseOnePublicKeyPem,
    writeManifest,
  };
}

function addressOf(digit: string): string {
  return `0x${digit.repeat(40)}`;
}

function errorCodes(result: Awaited<ReturnType<typeof validateEvidenceFile>>): string[] {
  return result.errors.map((error) => error.code);
}
