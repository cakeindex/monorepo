# Known limitations and unresolved evidence gaps

## Status

This register describes what was not evidenced or not decided when the audit
documentation was authored. It is not a list of accepted risks. Unless an entry
has immutable approval evidence and a compensating control, `UNRESOLVED` means
the dependent audit or launch claim fails closed.

The final freeze must review every row against the exact pinned commit. If new
artifacts close a row, replace the status with a direct artifact reference and
retain the history in version control.

## Classification

| Class | Meaning | Default gate effect |
| --- | --- | --- |
| Evidence gap | The package cannot prove a claim about the implementation or environment. | Blocks the affected audit/launch claim. |
| Design gap | Required behavior or trust assumption has no approved, complete specification. | Blocks implementation freeze and affected audit review. |
| Test gap | A required property has no qualifying result at the exact commit. | Blocks the affected gate. |
| Residual limitation | Behavior is understood and tested but cannot be eliminated; impact and operating bound are approved. | Gate effect determined by severity and approval policy. |
| Exclusion | A component is explicitly outside audit scope, with boundary and impact documented. | No assurance may be implied for the excluded component. |

Calling an item a “known limitation” does not lower its severity.

## Repository evidence gaps at authoring time

| ID | Class | Observation | Status / closure evidence required |
| --- | --- | --- | --- |
| `LIM-E01` | Evidence gap | The observed workspace configuration included only `workers/*`, and the repository file set did not evidence Solidity contracts or a Foundry project. | `UNRESOLVED`; map all protocol source/build roots and pin compiler/settings/dependencies in the audit scope. |
| `LIM-E02` | Evidence gap | No protocol deployment manifest, verified-source record, runtime bytecode reconciliation, or chain configuration was evidenced. | `UNRESOLVED`; immutable deployment and verification artifacts are required. |
| `LIM-E03` | Evidence gap | No privileged-role/capability inventory or multisig/timelock configuration proof was evidenced. | `UNRESOLVED`; enumerate selectors/capabilities and reconcile deployed authorities. |
| `LIM-E04` | Evidence gap | No asset manifest or approved valuation-source manifest was evidenced. | `UNRESOLVED`; pin identifiers, decimals, token behavior, sources, limits, and change control. |
| `LIM-E05` | Test gap | No protocol unit, fuzz, invariant, fork, CoreWriter integration, simulator, gas, size, or coverage result was evidenced. | `NOT RUN`; execute [the test matrix](test-matrix.md) at the final commit. |
| `LIM-E06` | Evidence gap | No protocol static-analysis output, manual-review record, professional-audit report, or complete finding register was evidenced. | `UNRESOLVED`; retain raw output, triage every result, and link every finding/remediation/retest. |
| `LIM-E07` | Evidence gap | No keeper implementation/funding proof, monitoring/alerts, incident runbook, or withdrawal-drill result was evidenced. | `UNRESOLVED`; provide deployed operational evidence and completed drills. |
| `LIM-E08` | Evidence gap | No canary configuration, conservative caps, significant-TVL lock, or immutable professional-audit approval record was evidenced. | `UNRESOLVED`; the launch gate must prove these controls before enabling the relevant capability. |
| `LIM-E09` | Evidence gap | The repository evidenced a web application, but no evidence connected UI-displayed values or controls to protocol-enforced behavior. | `UNRESOLVED`; audit the boundary separately and do not rely on UI validation for protocol safety. |

The concrete authoring-time evidence for `LIM-E01` and the web portion of
`LIM-E09` was the root workspace metadata and the `workers/www-cakeindex`
workspace. Those observations must be re-run, not copied forward, at final
freeze.

## Protocol design gaps

| ID | Class | Unresolved question | Required disposition |
| --- | --- | --- | --- |
| `LIM-D01` | Design gap | What single token and unit define the ERC-4626 `asset()` and `totalAssets()` for a multi-asset index? | Approved accounting specification, code mapping, conformance tests, and worked vectors. |
| `LIM-D02` | Design gap | Which balances/positions, pending states, liabilities, fees, and unsupported transfers enter or leave NAV? | Closed position taxonomy and independent reconciliation. |
| `LIM-D03` | Design gap | Which valuation sources and freshness/confidence/manipulation rules apply, particularly during degraded markets? | Pinned source manifest, fail-closed matrix, economic analysis, and fault tests. |
| `LIM-D04` | Design gap | How are zero supply, first deposit, donations, rounding dust, and pathological `A/S` states handled? | Bootstrap/donation policy and adversarial regression tests. |
| `LIM-D05` | Design gap | What exact stake snapshot, delegation, quorum, aggregation, tie, finality, and replay rules turn ballots into a target? | Complete integer voting specification, state mapping, and differential model. |
| `LIM-D06` | Design gap | What target and layer constraints are enforced, and what deterministic policy allocates integer residuals? | Approved asset/risk manifest and on-chain enforcement evidence. |
| `LIM-D07` | Design gap | Which authoritative HyperCore read-precompile interfaces and CoreWriter write-system-contract revision, network/address/code identity, encoding, authentication, replay, acknowledgement, timing, partial-execution, and finality rules apply? | Immutable external specification, source mapping, official/differential vectors, deployed identity check, and pinned integration results. |
| `LIM-D08` | Design gap | When is a rebalance considered complete and how are ambiguous, failed, partial, duplicate, stale, or reordered effects recovered? | Explicit request/reconcile state machine, conservation ledger, alerts, and failure drills. |
| `LIM-D09` | Design gap | What entry/exit route, settlement model, fees, slippage, and behavior apply while valuation or external execution is impaired? | ERC-4626-compatible flow specification plus mode/action matrix and withdrawal drill. |
| `LIM-D10` | Design gap | What contracts are mutable, which roles may act, and what multisig/timelock/emergency constraints govern them? | Approved topology/role/upgrade records and deployed configuration proof. |
| `LIM-D11` | Design gap | Which assumptions must hold for keeper liveness, and can a holder withdraw without one keeper or one RPC/operator? | Bounded liveness specification, redundant funded deployment proof, and fault drill. |
| `LIM-D12` | Design gap | What exact conditions enter/exit canary, withdraw-only, recovery, normal limited, and significant-TVL capability? | Launch-gate policy with enforceable configuration and approval evidence. |
| `LIM-D13` | Design gap | What audited encoder/decoder maps the canonical significant-TVL proposal to the exact privileged execution payload, and how does the protected executor or on-chain guard reject a different digest? | Pinned ABI and encoder/decoder, deterministic decode evidence, payload digest comparison, authorization-path test, and finalized on-chain readback. |

## Residual-risk categories requiring quantified disclosure

The following categories commonly remain even after correct implementation, but
no category is accepted or assigned a bound here:

- market price movement, spread, slippage, insufficient liquidity, and inability
  to reach a target allocation;
- valuation-source outage, latency, divergence, manipulation, or unsupported
  market conditions;
- HyperEVM, HyperCore, CoreWriter, bridge/cross-system, ordering, congestion, or
  finality failure under the authoritative system semantics;
- eligible-asset token, issuer, custody, protocol, depeg, freeze, upgrade, or
  governance risk;
- concentration and correlated loss induced by valid crowd-selected targets;
- keeper, RPC, monitoring, notification, signer, multisig, timelock, and operator
  availability or compromise;
- adverse but bounded integer rounding, execution cost, and rebalancing tracking
  error; and
- web/UI/indexer unavailability or stale display data, without treating the UI as
  a security boundary.

For each category the final package must identify affected assets/users,
assumptions, measurable bounds where possible, on-chain controls, monitoring,
alert thresholds, operating response, withdrawal impact, owner, and approval.
Unquantified exposure is not “conservative” merely because a low initial cap is
planned.

## Exclusion rules

No component is excluded by this document. The audit-scope manifest must list
each exclusion explicitly and describe:

1. why it is excluded;
2. interfaces and trust/data/value flow crossing into audited code;
3. assumptions audited code makes about it;
4. tests or independent evidence at the boundary;
5. user-visible assurance that must not be claimed; and
6. the owner accepting residual impact.

Dependencies, inherited contracts, generated code, deployment/initialization
logic, precompile adapters, mocks used as security evidence, and operational
configuration are in scope unless the manifest affirmatively says otherwise.

## Closure and approval

An entry closes only when its artifact is tied to the final audit commit (and a
pinned deployment or chain snapshot where applicable), reviewed by the named
owner, and covered by affected regression tests. A textual answer without code,
configuration, or test evidence does not close an implementation gap.

Professional-audit completion must be documented and approved through the
launch-gate mechanism before significant-TVL limits are reachable. Internal
review, static analysis, this package, or the absence of known findings does not
substitute for that completion record.

## CoreWriter terminology and timing limitation

The issue brief calls CoreWriter a precompile, but official Hyperliquid
documentation reviewed on 2026-07-18 calls it a write **system contract** and
reserves “precompile” for HyperCore read interfaces. The same documentation says
CoreWriter actions use a versioned envelope, some action classes are delayed,
and the sender must exist on HyperCore before the EVM block is built; creating
the Core account by transfer in that same block is too late. See
[Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
and [Interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings).

These facts require an activation/preflight check, delayed-observation state,
and rejection/recovery fixtures. They do not select a CAKE action identifier or
prove an implementation. Mutable web documentation must be archived/digested in
the final scope and checked against the target network.
