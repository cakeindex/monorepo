# Automated analysis results

Status: **BLOCKED — not eligible for professional-audit sign-off**

These results describe the issue-24 working tree based on commit
`1d0ccbbbfed69491e7816c5bfedd25550bdf7bee`. They are release-engineering
evidence, not a substitute for an independent audit and not results for the
missing protocol contracts.

| Surface | Command/tool | Result | Finding linkage |
| --- | --- | --- | --- |
| JavaScript dependency advisories | `bun audit --json` with Bun 1.3.0 | Non-zero exit: one high and one moderate advisory; not a clean scan | `DEP-001`, `DEP-002` in `audit/findings/register.json` |
| Web lint | `bun run lint` | Exit 0 observation (Turbo cache replay, one workspace); not an audit-qualifying clean-cache run | None |
| Web type analysis | `bun run typecheck` | Exit 0 observation (Turbo cache replay, one workspace); not an audit-qualifying clean-cache run | None |
| Web clean-cache checks | `TURBO_FORCE=true bun run lint` and `TURBO_FORCE=true bun run typecheck` | Exit 0 observations; both tasks executed, with non-fatal managed-sandbox IO warnings | None |
| Web production build | `bunx turbo run build --force --env-mode=loose` with Wrangler state redirected to a temporary writable directory | Exit 0 observation; Next.js compiled, typechecked, and generated 3 static pages | None |
| Solidity compilation | `forge build` with Foundry 1.5.1 | Exit 0 with `Nothing to compile`; protocol coverage gap, not a passing protocol build | Coverage gap `GAP-001` |
| Solidity tests | `forge test` with Foundry 1.5.1 | Exit 0 with `Nothing to compile`; zero protocol tests, not a passing protocol suite | Coverage gap `GAP-001` |
| Solidity static analysis | Slither | Unavailable: Slither is not installed and no Solidity source exists | Coverage gap `GAP-001` |
| Launch-gate self-tests | `bun test audit/gate/tests` | Exit 0 observation: 49 tests, 103 assertions | None; package control tests, not protocol tests |
| Reference fixtures | `bun audit/fixtures/verify-fixtures.ts audit/fixtures/simulator-vectors.json` | Exit 0 observation: 4 accounting, 1 valuation, and 1 voting vector | None; implementation-neutral arithmetic only |
| Audit schemas | Draft 2020-12 adversarial validation suite | Exit 0 observation: findings, control, phase-readiness, and activation-config positive/negative cases behaved fail-closed | None; schema validity is not evidence truth |

Dependency paths captured by `bun pm why`:

- `adm-zip@0.5.18` is introduced by `rclone.js@0.6.6`, which is both a direct
  worker dependency and an optional peer of `@opennextjs/cloudflare@1.20.1`.
- `postcss@8.4.31` is pinned by `next@16.2.10`.

The final audit target must run at least compiler warnings-as-reviewed, Slither
with a committed configuration, test/fuzz/invariant suites, dependency audit,
and any auditor-selected complementary analyzers. Raw outputs must be stored as
immutable artifacts, hashed in release evidence, and every result must be
triaged in the findings register. Tool crashes, skipped detectors, and partial
compilation are failures, not clean scans.
