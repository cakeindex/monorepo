import { basename, resolve } from "node:path";
import {
  DeploymentError,
  invariant,
  keccakHex,
  loadJson,
  normalizeAddress,
  normalizeHex,
  sha256File,
} from "./deployment-utils";

export const REVIEWED_CROWD_VOTING_ARTIFACT = "src/governance/CrowdVoting.sol:CrowdVoting";

const contractsDir = resolve(import.meta.dir, "../..");
const reviewedSource = "src/governance/CrowdVoting.sol";
const reviewedName = "CrowdVoting";
const artifactPath = resolve(contractsDir, "out", basename(reviewedSource), `${reviewedName}.json`);

interface ImmutableReference {
  start: number;
  length: number;
}

interface CrowdVotingArtifact {
  deployedBytecode: {
    object: string;
    immutableReferences: Record<string, ImmutableReference[]>;
  };
  metadata: {
    compiler: { version: string };
    language: string;
    settings: {
      optimizer: { enabled: boolean; runs: number };
      metadata: { bytecodeHash: string; appendCBOR: boolean };
      compilationTarget: Record<string, string>;
      evmVersion: string;
      viaIR: boolean;
    };
  };
}

export interface ReviewedCrowdVotingBuild {
  artifact: typeof REVIEWED_CROWD_VOTING_ARTIFACT;
  buildArtifactSha256: string;
  shareToken: string;
  expectedRuntimeCode: string;
  expectedRuntimeCodeHash: string;
}

function forceReviewedBuild(): void {
  const build = Bun.spawnSync(["forge", "build", "--force", reviewedSource], {
    cwd: contractsDir,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (build.exitCode !== 0) {
    throw new DeploymentError(
      `reviewed CrowdVoting integration is unavailable; expected ${REVIEWED_CROWD_VOTING_ARTIFACT} to build with the checked Foundry profile`,
    );
  }
}

function patchShareToken(runtimeCode: string, references: ImmutableReference[], shareToken: string): string {
  const raw = normalizeHex(runtimeCode).slice(2);
  const replacement = normalizeAddress(shareToken, "CrowdVoting SHARE_TOKEN").slice(2).padStart(64, "0");
  const ordered = [...references].sort((left, right) => left.start - right.start);
  invariant(ordered.length > 0, "reviewed CrowdVoting artifact omitted SHARE_TOKEN immutable references");
  let previousEnd = -1;
  let patched = raw;
  for (const reference of ordered) {
    invariant(
      Number.isSafeInteger(reference.start) && reference.start >= 0 && reference.length === 32,
      "reviewed CrowdVoting SHARE_TOKEN immutable reference is malformed",
    );
    invariant(reference.start >= previousEnd, "reviewed CrowdVoting immutable references overlap");
    const start = reference.start * 2;
    const end = start + reference.length * 2;
    invariant(end <= raw.length, "reviewed CrowdVoting immutable reference exceeds runtime bytecode");
    invariant(/^0+$/.test(raw.slice(start, end)), "reviewed CrowdVoting immutable placeholder is not zeroed");
    patched = `${patched.slice(0, start)}${replacement}${patched.slice(end)}`;
    previousEnd = reference.start + reference.length;
  }
  return `0x${patched}`;
}

export async function rebuildReviewedCrowdVoting(shareToken: string): Promise<ReviewedCrowdVotingBuild> {
  forceReviewedBuild();
  let artifact: CrowdVotingArtifact;
  try {
    artifact = await loadJson<CrowdVotingArtifact>(artifactPath);
  } catch {
    throw new DeploymentError(
      `reviewed CrowdVoting build did not emit ${artifactPath}; integrate ${REVIEWED_CROWD_VOTING_ARTIFACT} before finalizing smoke evidence`,
    );
  }
  const compilationTarget = artifact.metadata.settings.compilationTarget;
  invariant(
    Object.keys(compilationTarget).length === 1 && compilationTarget[reviewedSource] === reviewedName,
    "reviewed CrowdVoting compilation target mismatch",
  );
  invariant(
    artifact.metadata.language === "Solidity" &&
      artifact.metadata.compiler.version.startsWith("0.8.26+") &&
      artifact.metadata.settings.evmVersion === "cancun" &&
      artifact.metadata.settings.viaIR === true &&
      artifact.metadata.settings.optimizer.enabled === true &&
      artifact.metadata.settings.optimizer.runs === 200 &&
      artifact.metadata.settings.metadata.bytecodeHash === "none" &&
      artifact.metadata.settings.metadata.appendCBOR === false,
    "reviewed CrowdVoting compiler settings do not match the checked deployment profile",
  );
  const referenceGroups = Object.values(artifact.deployedBytecode.immutableReferences ?? {});
  invariant(
    referenceGroups.length === 1,
    "reviewed CrowdVoting must have exactly one immutable variable (SHARE_TOKEN)",
  );
  const expectedRuntimeCode = patchShareToken(
    artifact.deployedBytecode.object,
    referenceGroups[0],
    shareToken,
  );
  invariant(expectedRuntimeCode.length > 2, "reviewed CrowdVoting runtime bytecode is empty");
  return {
    artifact: REVIEWED_CROWD_VOTING_ARTIFACT,
    buildArtifactSha256: await sha256File(artifactPath),
    shareToken: normalizeAddress(shareToken, "CrowdVoting SHARE_TOKEN"),
    expectedRuntimeCode,
    expectedRuntimeCodeHash: keccakHex(expectedRuntimeCode),
  };
}
