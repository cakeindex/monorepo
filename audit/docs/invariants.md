# Protocol invariant catalog

## Status

This catalog is `PROPOSED`. It defines properties the final design must either
enforce or explicitly reject with rationale. No passing protocol-invariant test
was evidenced when this catalog was authored, so every row has result `NOT RUN`.

Invariant identifiers are stable audit references. Renaming an identifier after
findings or tests reference it requires a recorded migration; deleting a row
does not resolve it.

## Interpretation

- **Safety** means no reachable state violates the property.
- **Transition** means the property relates the pre-state, inputs, external
  observations, and post-state of one operation or operation sequence.
- **Liveness** requires explicit environmental assumptions and a time/step bound.
- **Reconciliation** compares protocol accounting to independently observable
  balances or positions at a pinned state.

Words such as “authorized,” “valid,” “fresh,” “bounded,” and “final” are
parameters that the final specifications must resolve. They are not loopholes
that allow a test to choose a convenient definition.

## Accounting and share invariants

| ID | Kind | Property | Required evidence | Result |
| --- | --- | --- | --- | --- |
| `INV-ACC-001` | Reconciliation | `totalAssets` equals the approved valuation of the complete included position set minus recognized liabilities, with no balance counted twice. | Position enumeration, unit/rounding specification, independent reconciliation tests. | `NOT RUN` |
| `INV-ACC-002` | Safety | Every change in total share supply is attributable to a permitted mint/burn transition; rebalances, votes, reconciliation, and price updates cannot silently change supply. | Supply-delta ghost accounting across all handlers. | `NOT RUN` |
| `INV-ACC-003` | Transition | No successful entry receives nonzero shares for zero accounted value, and no successful exit removes nonzero accounted value without the corresponding shares/authorized fee treatment. | Boundary fuzzing including zero and one-unit values. | `NOT RUN` |
| `INV-ACC-004` | Transition | Deposit/mint/withdraw/redeem rounding and fees are adverse only as disclosed and satisfy the same-state ERC-4626 preview relationships in [accounting.md](accounting.md). | Conformance and differential tests at exact integer boundaries. | `NOT RUN` |
| `INV-ACC-005` | Safety | Conversion results are monotonic in their input for a fixed state and do not overflow, divide by zero, or wrap for the supported domain. | Fuzz/invariant tests over the declared numeric domain. | `NOT RUN` |
| `INV-ACC-006` | Safety | Zero-supply, zero-asset, donation, and rounding-dust states cannot give an untrusted party a disproportionate claim on value. | Inflation/donation attack sequences and bootstrap vectors. | `NOT RUN` |
| `INV-ACC-007` | Reconciliation | Aggregate value changes reconcile to external value in/out, valuation/trading change, and explicitly paid costs; no unexplained residual is silently labeled dust. | Independent ledger/ghost model with bounded rounding policy. | `NOT RUN` |
| `INV-ACC-008` | Safety | A failed or reverted operation leaves neither user value nor share accounting partially updated, except for effects explicitly proven unavoidable at an external boundary. | Revert-atomicity and cross-boundary failure tests. | `NOT RUN` |
| `INV-ACC-009` | Safety | Assets not in the pinned accounting set cannot increase `totalAssets` merely because they were transferred to a protocol address. | Unsupported-token transfer tests and source mapping. | `NOT RUN` |

## Valuation and asset invariants

| ID | Kind | Property | Required evidence | Result |
| --- | --- | --- | --- | --- |
| `INV-VAL-001` | Safety | Every valued asset/position is identified by the pinned manifest and uses its approved decimals, unit conversion, price source, and validity rule. | Manifest-to-code consistency test. | `NOT RUN` |
| `INV-VAL-002` | Safety | Missing, stale, malformed, zero/negative where invalid, low-confidence, or out-of-domain valuation input cannot be consumed by a valuation-dependent state transition. | Fault injection for every invalidity condition. | `NOT RUN` |
| `INV-VAL-003` | Safety | No caller-controlled ordering, duplicate entry, alias, or decimal choice can double-count a position or change its identity. | Permutation, duplicate, and alias tests. | `NOT RUN` |
| `INV-VAL-004` | Reconciliation | HyperEVM balances, HyperCore positions, in-transit amounts, open orders, and unsettled results are classified exactly once under the approved accounting policy. | Pinned integration snapshots and independent reconciliation. | `NOT RUN` |
| `INV-VAL-005` | Safety | Valuation arithmetic has a documented conservative rounding direction and bounded error for every supported asset and position type. | Exact rational differential model and maximum-error proof/test. | `NOT RUN` |

## Allocation and voting invariants

| ID | Kind | Property | Required evidence | Result |
| --- | --- | --- | --- | --- |
| `INV-ALLOC-001` | Safety | Every accepted target uses only eligible manifest entries, each weight is in its approved domain, and weights sum exactly to the canonical denominator. | Fuzz tests for length, duplicates, ordering, domain, and sum. | `NOT RUN` |
| `INV-ALLOC-002` | Safety | Every accepted target satisfies all approved per-asset, per-layer, concentration, exposure, and turnover constraints on-chain. | Boundary tests generated from the risk-policy manifest. | `NOT RUN` |
| `INV-ALLOC-003` | Safety | Integer target-value rounding has one deterministic residual policy; reordering equivalent target inputs cannot redirect residual value unless ordering is itself canonical policy. | Permutation/differential tests. | `NOT RUN` |
| `INV-GOV-001` | Safety | Counted voting weight is derived only from the approved stake source at the approved snapshot; later transfers or repeated presentation cannot multiply it. | Snapshot, transfer, delegation, and replay sequences. | `NOT RUN` |
| `INV-GOV-002` | Safety | A ballot is counted at most as allowed by the approved identity/delegation policy and only for one unambiguous voting instance. | Duplicate, cross-instance, signature/domain, and replay tests as applicable. | `NOT RUN` |
| `INV-GOV-003` | Transition | Finalization is deterministic for an identical ordered input set and applies the approved quorum, normalization, tie, abstention, and rounding rules. | Independent aggregation model plus permutation vectors. | `NOT RUN` |
| `INV-GOV-004` | Safety | Governance cannot finalize a target that fails `INV-ALLOC-001` or `INV-ALLOC-002`, regardless of voting weight. | End-to-end adversarial ballot tests. | `NOT RUN` |
| `INV-GOV-005` | Safety | A final target is bound to an unambiguous revision/epoch and cannot be silently changed while execution for that revision is pending. | State-machine and stale-revision tests. | `NOT RUN` |

The precise voting rules needed to instantiate `INV-GOV-*` are `UNRESOLVED`.
These invariants therefore constrain the future specification; they do not
select a voting algorithm.

## Rebalance and external-execution invariants

| ID | Kind | Property | Required evidence | Result |
| --- | --- | --- | --- | --- |
| `INV-REB-001` | Safety | Every rebalance action is derived from one valid, final target revision and the reconciled pre-state used to plan it. | Target-to-action trace and stale-state tests. | `NOT RUN` |
| `INV-REB-002` | Safety | Every emitted/submitted action is within the approved asset, market, direction, amount, price/slippage, exposure, and turnover policy at submission time. | Policy-boundary fuzzing and action decoding. | `NOT RUN` |
| `INV-REB-003` | Safety | External action encoding is canonical for the pinned CoreWriter interface and cannot be confused across action types, chains, revisions, or protocol instances. | Differential vectors from the authoritative interface and replay/domain tests. | `NOT RUN` |
| `INV-REB-004` | Safety | Submission, acknowledgement, rejection, timeout, retry, and partial execution cannot cause an action to be economically applied twice. | Fault-injected integration sequences under actual external semantics. | `NOT RUN` |
| `INV-REB-005` | Transition | A rebalance is not classified as reconciled/complete until independently observed post-state accounts for every submitted action and discrepancy. | Pinned HyperCore integration fixture and reconciliation assertions. | `NOT RUN` |
| `INV-REB-006` | Transition | Failure or partial execution cannot make the recorded target, current positions, or pending obligations mutually inconsistent; recovery starts from freshly reconciled state. | Failure at every external step plus recovery tests. | `NOT RUN` |
| `INV-REB-007` | Safety | A rebalance cannot mint shares, burn user shares, or transfer value to an arbitrary recipient outside explicit fee/cost policy. | Whole-system balance and supply ghost model. | `NOT RUN` |
| `INV-REB-008` | Liveness | Under documented valid-market, valid-valuation, funded-keeper, and CoreWriter-availability assumptions, a pending rebalance reaches a documented terminal/recovery state within the approved bound. | Bounded liveness simulation and operational alert mapping. | `NOT RUN` |

The actual CoreWriter request/response, replay, ordering, and finality semantics
are `UNRESOLVED`; no mock alone can close `INV-REB-003` through `INV-REB-006`.

## Authorization, emergency, and lifecycle invariants

| ID | Kind | Property | Required evidence | Result |
| --- | --- | --- | --- | --- |
| `INV-AUTH-001` | Safety | Every privileged state change is callable only through the role and delay recorded in the pinned role matrix; no initializer, fallback, indirect call, or stale authority bypass exists. | Selector/capability enumeration and negative authorization tests. | `NOT RUN` |
| `INV-AUTH-002` | Safety | Role transfer, revocation, renunciation, and signer/threshold changes cannot create an undocumented authority or bypass an applicable timelock. | Full role-lifecycle tests and deployment-state inspection. | `NOT RUN` |
| `INV-AUTH-003` | Safety | If upgrades exist, only approved implementations can be installed through the documented delay, initialization is one-time, and storage compatibility is checked. | Upgrade authorization, initializer, and storage-layout tests; otherwise approved `NOT APPLICABLE`. | `NOT RUN` |
| `INV-MODE-001` | Safety | Each operating mode permits exactly its documented set of entry, exit, vote, rebalance, parameter, and privilege transitions. | Mode-by-action authorization matrix. | `NOT RUN` |
| `INV-MODE-002` | Safety | Entering a degraded or withdraw-only mode cannot strand accounting state in a form the documented withdrawal path cannot handle. | Pending-action and invalid-valuation transition drills. | `NOT RUN` |
| `INV-MODE-003` | Liveness | Under the explicitly documented assumptions, a holder can complete the withdrawal mechanism promised for every launch-approved degraded state without depending on a single keeper. | End-to-end withdrawal drill and bounded simulation. | `NOT RUN` |
| `INV-MODE-004` | Safety | Restoring a less restrictive mode requires the approved authority/delay and fresh validation of valuation, reconciliation, configuration, and external-system health. | Recovery-gate negative tests. | `NOT RUN` |
| `INV-MODE-005` | Safety | Significant-TVL capability remains unreachable until the professional-audit completion approval required by the launch gate is present and valid. | Deployment/configuration test against the immutable approval record. | `NOT RUN` |

Exact roles and mode names are intentionally not invented here. The final code
mapping must replace conceptual language with the implementation's complete
state/action matrix.

## Test harness requirements

The invariant harness must:

1. exercise all externally reachable state transitions plus privileged and
   external-response handlers;
2. use independent ghost accounting rather than reproducing production formulas
   line for line;
3. generate operation sequences, not only isolated calls;
4. include adversarial actors, role changes, direct token transfers, invalid
   valuation inputs, and external failures;
5. constrain inputs only by genuine protocol preconditions and report rejected
   cases separately from vacuous passes;
6. run with fixed recorded seeds and additional randomized campaigns;
7. persist minimized counterexamples and convert each resolved finding into a
   regression fixture; and
8. bind results to the exact commit, compiler/settings, dependencies, manifest,
   chain snapshot (when used), test command, and artifact digest.

An invariant may be marked `NOT APPLICABLE` only with an owner, rationale,
reviewer approval, and evidence that the relevant feature is unreachable. A
revert is a valid safety outcome only when the specification requires rejection;
unexpected reverts are test failures, not invariant satisfaction.

