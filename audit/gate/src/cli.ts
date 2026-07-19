#!/usr/bin/env bun

import { readFile } from "node:fs/promises";

import { validateEvidenceFile } from "./validate";

const USAGE = `Usage:
  bun audit/gate/src/cli.ts <release-evidence.json>
    --expected-commit <40-hex-commit>
    [--phase-one-public-key <trusted-ed25519-public-key.pem>]

The expected commit must come from the trusted release checkout or CI context,
never from the evidence manifest itself. Exit code 0 means pass, 1 means the
launch gate failed, and 2 means the invocation was invalid.`;

interface Arguments {
  manifestPath: string;
  expectedCommit: string;
  phaseOnePublicKeyPath?: string;
}

function parseArguments(values: string[]): Arguments | null {
  if (values.includes("--help") || values.includes("-h")) {
    process.stdout.write(`${USAGE}\n`);
    process.exitCode = 0;
    return null;
  }
  if (
    (values.length !== 3 && values.length !== 5) ||
    values[1] !== "--expected-commit" ||
    (values.length === 5 && values[3] !== "--phase-one-public-key")
  ) {
    process.stderr.write(`${USAGE}\n`);
    process.exitCode = 2;
    return null;
  }
  return {
    manifestPath: values[0],
    expectedCommit: values[2],
    phaseOnePublicKeyPath: values.length === 5 ? values[4] : undefined,
  };
}

const parsed = parseArguments(process.argv.slice(2));
if (parsed !== null) {
  let phaseOnePublicKeyPem: string | undefined;
  if (parsed.phaseOnePublicKeyPath !== undefined) {
    try {
      phaseOnePublicKeyPem = await readFile(parsed.phaseOnePublicKeyPath, "utf8");
    } catch (error) {
      process.stderr.write(
        `Unable to read trusted phase-one public key: ${error instanceof Error ? error.message : "unknown error"}\n`,
      );
      process.exitCode = 2;
    }
  }
  if (process.exitCode === 2) {
    // Invalid trusted-input invocation; do not evaluate the manifest.
  } else {
    const result = await validateEvidenceFile(
      parsed.manifestPath,
      parsed.expectedCommit,
      new Date(),
      phaseOnePublicKeyPem,
    );
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    process.exitCode = result.verdict === "pass" ? 0 : 1;
  }
}
