# CAKE professional-audit package and launch gate

> **Current verdict: BLOCKED.** This package does not claim that CAKE has been
> professionally audited, deployed, or approved for launch. The protocol code,
> compiler configuration, deployments, role assignments, asset manifest,
> keepers, and production evidence are absent from the pinned baseline. The
> production `audit/gate/release-evidence.json` is intentionally absent, so no
> launch command can accidentally consume example approval data.

This directory provides the review contract for an independent professional
audit and a dependency-free, fail-closed release gate. It makes missing evidence
visible instead of representing templates, empty scans, or zero-contract
Foundry runs as passing results.

## Package map

| Path | Purpose | Current status |
| --- | --- | --- |
| [`scope/`](scope/) | Commit, compiler/settings, dependencies, deployments, roles, assets, and exclusions | Baseline pinned; protocol target inputs blocked |
| [`docs/`](docs/) | ADR, equations, invariants, state diagrams, test matrix, limitations, auditor reproduction, and simulator specification | Proposed/requirement-derived; implementation results not run |
| [`cakeindex-threat-model.md`](cakeindex-threat-model.md) | Repo-grounded assets, boundaries, attacker model, abuse paths, risks, and focus paths | Conditional where protocol code is absent |
| [`fixtures/`](fixtures/) | Executable implementation-neutral accounting, valuation, and voting vectors | Internal arithmetic passes; not a contract/CoreWriter fixture |
| [`findings/`](findings/) | Findings schema/register and remediation/final-commit retest policy | Current web/dependency findings tracked; protocol reviews not run |
| [`reports/`](reports/) | Current observations, analyzer/manual-review evidence, and gas/size coverage status | Observations are non-qualifying; dependency audit fails; contract scope absent |
| [`operations/`](operations/) | Launch readiness, canary/recovery, monitoring/keeper evidence, incident response, and withdrawal drill | Release-specific owners/values/execution evidence absent |
| [`gate/`](gate/) | Strict JSON parser, release evidence schema, validator, CLI, and adversarial tests | Executable; production evidence deliberately absent |

## Verify this working package

From the repository root:

```bash
bun install --frozen-lockfile
bun run lint
bun run typecheck
bun run build
bun audit/fixtures/verify-fixtures.ts
bun test audit/gate/tests
```

`forge build` and `forge test` currently report `Nothing to compile`; that is a
coverage gap, not a protocol pass. `bun audit --json` currently exits 1 for the
open advisories captured in `reports/bun-audit.json`; `DEP-001` is high severity
and therefore launch-blocking.

Validate a real release bundle only after evidence exists:

```bash
bun audit/gate/src/cli.ts audit/gate/release-evidence.json \
  --expected-commit "$(git rev-parse HEAD)"
```

That command substitution is valid only when `HEAD` is the audited target **T**.
If the gate code/evidence are read from the later package commit **P**, the
protected deployment workflow must supply **T** independently (or run against a
separate clean checkout of **T**); package `HEAD` is not the trust input.

Exit 0 is the only pass. Missing/malformed evidence, duplicate keys, unknown
fields, stale timestamps, wrong commits, missing/symlinked/path-escaping files,
hash mismatches, incomplete audit, findings without final-commit retests, unsafe
governance/caps, keeper or monitoring gaps, missing drills, and invalid canary or
significant-TVL state all exit nonzero.

## Freeze and auditor handoff

1. Complete and merge every in-scope runtime/test/deployment dependency. Create
   a clean immutable target commit **T**; never try to embed a commit's own hash
   inside itself.
2. Create a documentation/evidence commit **P** that names **T**, completes the
   scope/deployment/role/asset manifests, and hashes outputs produced from a
   clean checkout of **T**. Follow `scope/README.md` and
   `docs/auditor-reproduction.md`.
3. Give independent auditors **T**, **P**, the raw analyzer/test/build outputs,
   simulator/fork inputs, compiler standard JSON, and the findings register.
4. Track every auditor/manual/automated finding. Critical/high findings cannot
   be accepted for launch. Resolve and independently retest every resolved item
   on the final audit commit; any in-scope change invalidates stale evidence.
5. Deploy only artifacts reproduced from that commit, verify source/bytecode,
   transfer every privilege to the approved multisig/timelock, apply approved
   conservative caps, and collect independent on-chain readback evidence.
6. Fund and test independent keepers, monitors/alerts, incident response,
   withdraw-only behavior, and the withdrawal drill. Populate the release
   evidence bundle and run the gate in the protected deployment workflow with
   **T** supplied by protected deployment metadata.
7. Run the post-deploy canary for its approved duration and activity coverage.
   A separate `significant-tvl` gate decision is required after canary exit;
   professional audit evidence alone does not authorize a cap increase.

The gate is a verification mechanism, not an authority. Generic manifest
assertions are not authenticated; only the phase-one gate result has the narrow
Ed25519 attestation described in `gate/README.md`. The protected
release/deployment workflow must make a passing result mandatory, and
the deployed protocol must make significant-TVL configuration unreachable
without the audited approval control. Until those integration points exist,
they remain explicit launch blockers rather than assumed safeguards.
