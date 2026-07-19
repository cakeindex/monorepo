# Audit test matrix and results

## Current result status

The protocol-specific rows below are `NOT RUN`: the repository snapshot observed
when this matrix was authored did not contain protocol contracts or a protocol
test/simulation harness. This is an explicit evidence gap, not a passing result.
The final package must populate results from the exact frozen commit and retain
raw, digest-addressed output.

## Allowed result states

| State | Meaning |
| --- | --- |
| `PASS` | The recorded command completed successfully, all required assertions ran, and raw evidence is bound to the exact audit commit and environment. |
| `FAIL` | At least one required assertion failed or the observed result violated the specification. A finding ID is required. |
| `ERROR` | The check could not produce a trustworthy result, including setup, compilation, RPC, timeout, or parser failure. This blocks the relevant claim. |
| `NOT RUN` | No result exists for the exact audit commit. |
| `NOT APPLICABLE` | An identified owner and reviewer approved a rationale proving the feature unreachable/out of scope. |

“Flaky,” “skipped,” “expected failure,” and “passed on another commit” are not
terminal result states. They must resolve to one of the states above. A test that
passes without reaching its intended assertion is an `ERROR` or `FAIL`, not a
`PASS`.

## Matrix

Each row is mandatory unless the final scope records `NOT APPLICABLE` with a
rationale. “Oracle” means an independently derived expected result, not the same
production code called a second time.

### Freeze, build, and deployment equivalence

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-BLD-001` | Reproducibility | Clean, detached checkout installs only locked dependencies and completes all in-scope builds/tests. | Scope manifest, lock digests, full command log. | `NOT RUN` |
| `TM-BLD-002` | Reproducibility | Compiler version/settings, EVM target, optimizer/via-IR/metadata choices, remappings, and dependency revisions exactly match scope. | Machine-readable build metadata and compiler output. | `NOT RUN` |
| `TM-BLD-003` | Reproducibility | Two clean builds in the documented environment produce the declared reproducible artifact set or every expected nondeterministic field is explained. | Artifact digest comparison. | `NOT RUN` |
| `TM-BLD-004` | Deployment | Runtime and creation bytecode/configuration at each audited deployment reconcile to the frozen source and constructor/initializer inputs. | Chain RPC proof, verified-source metadata, build artifacts, deployment manifest. | `NOT RUN` |
| `TM-BLD-005` | Deployment | Every proxy/implementation/admin slot and initialization state is resolved, if applicable. | Direct storage reads plus source mapping; otherwise approved `NOT APPLICABLE`. | `NOT RUN` |

### ERC-4626 and accounting

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-4626-001` | Unit/conformance | ERC-4626 metadata, accounting asset, conversions, maximums, previews, and state-changing methods meet the pinned standard semantics. | Independent conformance suite plus standard reference. | `NOT RUN` |
| `TM-4626-002` | Fuzz | Deposit/mint/withdraw/redeem same-state preview inequalities and rounding at quotient boundaries, including fees. | Exact rational model independent of production math. | `NOT RUN` |
| `TM-4626-003` | Stateful invariant | Arbitrary entry/exit sequences reconcile user balances, total supply, and managed assets. | Ghost ledger mapped to `INV-ACC-*`. | `NOT RUN` |
| `TM-4626-004` | Adversarial sequence | Zero supply, first entry, direct donation, frontrun/backrun ordering, near-zero exchange rate, and complete redemption cannot create disproportionate claims. | Bootstrap policy and independent attacker-profit accounting. | `NOT RUN` |
| `TM-4626-005` | Boundary | Zero, one-unit, configured minima/maxima, maximum supported integer, and values immediately around rounding transitions. | Exact integer vectors. | `NOT RUN` |
| `TM-4626-006` | Token integration | Every manifest token behavior is exercised: decimals, return behavior, transfer deltas, callbacks/hooks, fee/rebase behavior only where explicitly supported. | Pinned asset manifest and real or bytecode-faithful fixtures. | `NOT RUN` |
| `TM-4626-007` | Fault injection | Failed transfer, allowance/balance change, invalid valuation, and downstream revert leave accounting atomic. | Pre/post balance and storage diff. | `NOT RUN` |
| `TM-4626-008` | Differential | `totalAssets` and share price reconcile against independently valued positions through deposit, yield/loss, rebalance, fee, and withdrawal sequences. | Independent ledger/valuation implementation. | `NOT RUN` |

### Valuation and asset policy

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-VAL-001` | Unit/fuzz | Decimal and price-scale normalization for every supported position type, including floor/ceiling boundaries and overflow domain. | Exact rational arithmetic model. | `NOT RUN` |
| `TM-VAL-002` | Fault injection | Missing, stale, future-dated, malformed, invalid-sign, low-confidence, extreme, and inconsistent valuation inputs fail according to policy. | Approved validity matrix. | `NOT RUN` |
| `TM-VAL-003` | Adversarial | Duplicate/aliased/reordered assets and unsupported token transfers cannot alter accounted membership or double-count value. | Pinned manifest and canonical-set model. | `NOT RUN` |
| `TM-VAL-004` | Integration | HyperEVM balances, HyperCore positions, pending actions, open/unsettled states, liabilities, and fees reconcile exactly once. | Pinned state snapshot plus independent reconciler. | `NOT RUN` |
| `TM-VAL-005` | Economic/adversarial | Atomic and short-window manipulation of every consumed price/liquidity input cannot extract value beyond the approved bound. | Fork/simulator attack sequences and documented market assumptions. | `NOT RUN` |

### Allocation governance

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-GOV-001` | Unit/fuzz | Targets reject bad length, duplicates, noncanonical ordering, ineligible assets, out-of-domain weights, wrong sums, and violated risk constraints. | Independent policy validator. | `NOT RUN` |
| `TM-GOV-002` | Unit/fuzz | Stake snapshot, eligibility, delegation, replacement, quorum, abstention, tie, normalization, and rounding follow the approved equation. | Independent aggregation implementation and exact vectors. | `NOT RUN` |
| `TM-GOV-003` | Adversarial sequence | Stake transfer/reuse, duplicate identity, replay across vote/chain/protocol, reordering, and late inputs cannot multiply or redirect counted weight. | Snapshot ledger and domain/replay model. | `NOT RUN` |
| `TM-GOV-004` | Determinism | Equivalent canonical vote sets always finalize the same target and residual allocation. | Permutation/metamorphic tests. | `NOT RUN` |
| `TM-GOV-005` | State machine | Open/close/finalize/expire/supersede transitions reject early, late, repeated, stale, and unauthorized actions. | Approved transition register. | `NOT RUN` |
| `TM-GOV-006` | End to end | Even unanimous or maximum-weight input cannot bypass asset/risk policy. | Final target checked against independent validator. | `NOT RUN` |

### CoreWriter and rebalance execution

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-REB-001` | Encoding differential | Every supported action encodes/decodes exactly per the authoritative pinned, versioned CoreWriter write-system-contract interface, including all boundary values and invalid versions/tags/lengths. | Official-interface vectors or independently implemented decoder. | `NOT RUN` |
| `TM-REB-002` | Fork/integration | Calls reach the intended CoreWriter system contract on the intended chain and produce the documented enqueue/execution observations; separately pinned read precompiles observe HyperCore at the documented EVM-block construction point rather than an impossible same-block post-action state. | Pinned block/hash, chain identity, system-contract code/identity, real interfaces, before/after proof. | `NOT RUN` |
| `TM-REB-002A` | Fork/integration | A sender that already exists on HyperCore can submit under the pinned rules, while an unactivated sender and same-block attempted activation follow documented rejection behavior. | Pinned interaction-timing specification and before/after state proof. | `NOT RUN` |
| `TM-REB-003` | Fault injection | Rejection, revert, timeout, ambiguous outcome, reordered observation, partial execution, and duplicate/retry follow the approved recovery model. | Deterministic external-response fixtures grounded in real semantics. | `NOT RUN` |
| `TM-REB-004` | Stateful invariant | Generated target/rebalance/reconcile sequences preserve `INV-REB-*`, `INV-ACC-*`, and target revision binding. | Ghost action ledger and independent position snapshot. | `NOT RUN` |
| `TM-REB-005` | Policy boundary | Every submitted amount, direction, price/slippage, asset, market, exposure, turnover, and recipient stays within approved policy. | Decoded actions evaluated by independent policy model. | `NOT RUN` |
| `TM-REB-006` | Adversarial | Stale plan, stale target, price movement, frontrun/backrun, caller-controlled order, and repeated execution cannot bypass a bound or extract value beyond policy. | Fork/simulator adversarial traces. | `NOT RUN` |
| `TM-REB-007` | Reconciliation | Success is not recorded until all effects, costs, pending amounts, and discrepancies reconcile; unexpected residuals fail. | Before/after state proof and conservation ledger. | `NOT RUN` |
| `TM-REB-008` | Liveness | Under each documented environment assumption, pending work reaches a terminal/recovery state within the approved bound; broken assumptions trigger alerts/mode criteria. | Bounded simulator run plus alert evidence. | `NOT RUN` |

### Privilege, lifecycle, and operational safety

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-AUTH-001` | Enumeration | Every public/external selector, fallback, receive hook, initializer, callback, and upgrade path is mapped to intended callers and tested negatively. | Generated ABI/selector inventory versus role matrix. | `NOT RUN` |
| `TM-AUTH-002` | State machine | Grant/revoke/rotate/renounce and multisig/timelock scheduling/execution/cancellation preserve the approved authority graph. | Role lifecycle model and on-chain configuration proof. | `NOT RUN` |
| `TM-AUTH-003` | Upgrade | Unauthorized, incompatible, uninitialized/reinitialized, and delay-bypassing upgrades fail; rollback behavior matches policy. | Storage-layout and upgrade harness; otherwise approved `NOT APPLICABLE`. | `NOT RUN` |
| `TM-MODE-001` | Matrix | Every action in every operational mode is accepted or rejected exactly per the approved mode/action matrix. | Exhaustive transition register. | `NOT RUN` |
| `TM-MODE-002` | Drill | Withdraw-only activation during idle, pending, failed, partial, and invalid-valuation states permits exactly the documented recovery/withdrawal path. | End-to-end withdrawal drill with reconciled balances. | `NOT RUN` |
| `TM-MODE-003` | Gate | Significant-TVL configuration cannot be enabled without a valid professional-audit completion approval; stale/wrong-scope approvals fail. | Launch-gate policy and immutable approval fixture. | `NOT RUN` |
| `TM-MODE-004` | Deployment drill | Conservative caps and mode defaults are active before value can enter; no transaction-ordering window exposes broader capability. | Deployment trace and configuration assertions. | `NOT RUN` |

### Analysis, resource bounds, and regression

| Test ID | Level | Objective and minimum cases | Oracle / required artifact | Result |
| --- | --- | --- | --- | --- |
| `TM-ANA-001` | Static analysis | All in-scope Solidity is analyzed with pinned tools/configuration; each result maps to the findings register, including suppressed results. | Raw analyzer output and triage mapping. | `NOT RUN` |
| `TM-ANA-002` | Manual review | Complete source/assembly/dependency/interface/privilege review has recorded reviewer, scope, commit, findings, and disposition. | Signed/approved review record and finding IDs. | `NOT RUN` |
| `TM-ANA-003` | Coverage | Unit, branch, fuzz, invariant-handler, and integration coverage meet the approved coverage policy; exclusions are reviewed. | Raw coverage plus denominator/exclusion list. | `NOT RUN` |
| `TM-GAS-001` | Resource | Worst-case user, governance, rebalance, recovery, and withdrawal paths fit approved gas/loop bounds at maximum supported cardinalities. | Gas report and boundary test vectors. | `NOT RUN` |
| `TM-SIZE-001` | Resource | Creation/runtime sizes for every deployment unit fit chain limits with documented margin and metadata/settings. | Compiler size report tied to artifacts. | `NOT RUN` |
| `TM-REG-001` | Regression | Every resolved audit/manual/static finding has a reproducing test that fails before the fix (where reproducible) and passes on the final commit. | Finding-to-test mapping and before/after evidence. | `NOT RUN` |
| `TM-REG-002` | Final rerun | Full required matrix is rerun after the last code/config/dependency change; no critical/high finding is open. | Final run record and findings-register digest. | `NOT RUN` |

## Per-run result record

Every invocation must produce a machine-readable record containing these fields.
The serialization format may be selected by the audit tooling, but omission is
not permitted.

| Field | Required content |
| --- | --- |
| `run_id` | Globally unique immutable identifier. |
| `test_ids` | Exact matrix rows covered; wildcards must be expanded in the record. |
| `audit_commit` | Full source commit hash. |
| `worktree_state` | Clean/dirty result and submodule state; a final qualifying run must be clean. |
| `scope_digest` | Digest of the scope manifest used. |
| `toolchain` | Exact OS/container image, architecture, Bun/Node/Foundry/compiler/analyzer versions and config digests as applicable. |
| `command` | Exact command and working directory, without secrets. |
| `environment` | Security-relevant environment names and nonsecret values; secret presence may be attested without disclosure. |
| `chain_snapshot` | Chain ID, block number, block hash, RPC data/cache digest, and deployment-manifest digest for integration runs. |
| `seed` | Fixed fuzz/simulation seed or explicit `NOT APPLICABLE`. |
| `started_at` / `ended_at` | UTC timestamps. |
| `counts` | Discovered, executed, passed, failed, errored, filtered, and skipped counts. |
| `result` | One allowed result state, derived from counts and policy. |
| `raw_artifacts` | Relative artifact identifiers plus cryptographic digests. |
| `finding_ids` | Required for every `FAIL`, relevant `ERROR`, suppression, or accepted limitation. |
| `reviewer` | Identity and approval evidence for final qualifying runs. |

## Result acceptance rules

1. The summary must be derived from raw output; a hand-edited table is not the
   source of truth.
2. A nonzero skip/filter count is an `ERROR` unless the scope manifest explicitly
   allows and explains every omitted test.
3. Fork/integration results are invalid without chain ID, block number, block
   hash, deployment mapping, and deterministic external-data capture.
4. Cached success is acceptable only if the cache key includes every source,
   dependency, tool/configuration, fixture, and environment input and the raw
   evidence is retained. Final qualifying runs should execute from a clean cache.
5. Any source, dependency, compiler setting, deployment configuration, asset
   manifest, role matrix, or fixture change invalidates affected results.
6. A remediated finding is not resolved until its regression test and all
   affected rows pass on the final commit.
7. Critical or high findings, any `FAIL`, and any launch-relevant `ERROR` or
   `NOT RUN` block launch; the findings and launch-gate artifacts may impose
   stricter rules.
