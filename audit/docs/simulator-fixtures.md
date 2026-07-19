# Deterministic simulator fixture specification

## Status

This is a `PROPOSED` fixture contract between the future simulator, protocol
tests, and audit evidence. No simulator or executable fixture was evidenced when
this document was authored. Therefore this specification cannot itself satisfy
an integration, economic, or launch-gate test.

The final simulator may choose JSON, TOML, or another deterministic
serialization, but it must implement every semantic field and validation rule
below. The serialization schema, version, canonicalization, and digest algorithm
must then be pinned in the audit scope.

## Fixture principles

1. **Exact identity.** A fixture is valid for one audit commit, scope digest,
   simulator build/configuration, asset manifest, and external-interface
   revision.
2. **Integer values.** Token amounts, prices, weights, timestamps, block numbers,
   nonces, and bounds use exact integers with explicit units/scales. Binary
   floating point is forbidden for protocol or expected-value arithmetic.
3. **Determinism.** No “latest” block, wall-clock time, ambient randomness,
   mutable HTTP response, implicit account, or unrecorded RPC read may affect a
   qualifying result.
4. **Independent oracle.** Expected accounting, voting, and reconciliation
   results are produced by a reviewed model independent of the production code.
   Copying a production function into the fixture generator is not differential
   evidence.
5. **Real-versus-synthetic distinction.** A pinned real/fork observation proves
   external compatibility. A synthetic fixture explores failures. Neither may
   be mislabeled as the other.
6. **Fail closed.** Missing, unknown, duplicate, inconsistent, noncanonical, or
   out-of-scope data rejects the fixture before executing it.
7. **No secrets or live mutation.** Fixtures contain no production keys or
   bearer credentials and never authorize a mainnet write.

## Required fixture envelope

Each fixture must contain the following sections. Field names in the final
serialization may differ only if the schema documents an unambiguous mapping.

### Identity

| Semantic field | Requirement |
| --- | --- |
| schema identity/version | Exact supported schema revision; unknown revisions reject. |
| fixture identity/revision | Stable unique ID and monotonically distinguishable content revision. |
| description/objective | Human-readable claim, linked test-matrix and invariant IDs. |
| evidence class | `synthetic`, `captured`, or `fork`; mixed provenance must be split or enumerated per datum. |
| audit commit | Full source commit; must equal the tested checkout. |
| scope/manifest digests | Audit scope, assets, roles, deployments, findings, and risk configuration used. |
| simulator identity | Source commit/artifact digest and complete configuration. |
| seed | Explicit deterministic seed, including derived sub-seed rule. |
| provenance | Generator/capture command, reviewer, UTC creation time, and source artifact digests. |

### Chain and external-system context

| Semantic field | Requirement |
| --- | --- |
| chain identity | Chain ID plus network/genesis identity; a display name alone is insufficient. |
| EVM anchor | Block number, block hash, timestamp, and state root or immutable state-capture digest. |
| HyperCore anchor | Authoritative corresponding state/block identity and capture method required by the pinned interface. |
| deployments | Address and runtime-code digest for every called protocol/dependency/system contract. |
| interface revisions | Archived/digested source for each HyperCore read precompile and the CoreWriter write system contract. |
| CoreWriter lifecycle | System-contract identity, versioned action envelope, sender's pre-block HyperCore activation/existence, enqueue observation, execution observation, and applicable delay/order data. |
| external reads | Complete request/response/error/gas observations in deterministic order, with provenance. |
| block evolution | Explicit block/time/state steps; no simulator-default mining behavior. |

Official Hyperliquid documentation reviewed on 2026-07-18 distinguishes
CoreWriter as a write **system contract** from read precompiles. It documents a
versioned action envelope, delayed processing for order actions and vault
transfers, and a requirement that the sending account exist on HyperCore before
the EVM block is built. A same-block EVM-to-Core transfer is too late for that
CoreWriter action. Read-precompile values reflect HyperCore state when the EVM
block is constructed, before that block's EVM-to-Core transfers and CoreWriter
actions are processed. Qualifying fixtures must model these facts for the
selected action without hardcoding an unapproved action identifier. Pin archived versions
of [Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
and [Interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings)
or a scope-approved successor specification.

### Actors and authority

Each actor record must include a stable logical ID, deterministic address, native
and token balances, allowances/approvals, nonces, applicable protocol roles, and
HyperCore account activation/existence before the anchored EVM block. Private
keys, if required for a local signature test, must be well-known synthetic test
keys confined to the isolated harness and explicitly marked nonproduction.

The fixture's role assignments must exactly match the pinned role manifest for a
deployment fixture. Synthetic authority mutations must be labeled as test
inputs, not deployment observations.

### Assets, prices, and positions

For every referenced asset or position, record:

- canonical manifest identity and network identifier;
- raw amount, decimals, accounting unit, and every scale factor;
- token behavior flags that the approved manifest permits;
- price value, scale, source, source timestamp/state, validity/confidence data,
  and expected validity decision;
- location/classification (for example EVM balance, HyperCore position,
  in-transit, pending, open/unsettled, liability, or unsupported transfer) using
  only classes defined by the final accounting specification; and
- independent expected accounted value and rounding residual.

Fixture validation must reject an asset absent from the pinned manifest unless
the scenario explicitly tests unsupported input and expects rejection/exclusion.

### Protocol state

Record the complete storage/state needed to reproduce the scenario, including:

- total share supply, accounted assets, user shares, and position ledger;
- fee/dust/liability state under the approved accounting model;
- operational capability/mode and all risk/cap parameter revisions;
- voting-instance identity, stake snapshot, ballots/delegation state, and target
  revision where relevant;
- planned/submitted/pending/executed/reconciled action identities and exact raw
  action bytes where relevant; and
- privilege, delay, initialization, and upgrade state where applicable.

The implementation mapping determines actual storage and ABI fields. This list
does not invent contract storage or an API.

### Ordered operations

Each step must bind:

- a logical operation intent to an exact target, caller, value, and calldata from
  the audited ABI;
- preconditions and any expected local rejection;
- user-provided safety bounds;
- explicit block/time advance and transaction ordering;
- the scheduled external read/write observation or injected fault;
- exact expected return/revert category and decoded reason when stable; and
- state/invariant checkpoints before and after the step.

Unknown selectors, extra trailing operations, nondeterministic caller selection,
or an external response not declared by the fixture are validation errors.

### Expected outcome

A qualifying fixture must include, not leave blank:

- transaction success/rejection and external enqueue/execution outcome per step;
- exact final share supply, managed assets, balances, positions, liabilities,
  pending actions, target revision, and operating mode;
- exact value/supply/action reconciliation ledgers and bounded rounding residual;
- every expected event/log or independently observable state transition used as
  evidence;
- pass/fail expectation for each linked invariant and test-matrix row;
- any expected alert/incident/mode trigger; and
- digest of the canonical final-state representation.

If behavior is still `UNRESOLVED`, the fixture cannot be approved as qualifying
evidence. It may remain a proposed scenario until the specification selects an
expected result.

## Minimum fixture catalog

The final package must include these executable scenarios. More than one fixture
may be needed for each row.

| Fixture family | Minimum scenarios | Primary mappings |
| --- | --- | --- |
| Bootstrap | zero supply/zero assets; donation before first entry; assets without supply; supply without accounted assets; first and final holder transitions | `INV-ACC-003`–`007`, `TM-4626-003`–`005` |
| ERC-4626 flow | deposit, mint, withdraw, redeem at exact/inexact quotients; one-unit boundaries; fee paths; user bounds; changed-state preview | `INV-ACC-002`–`005`, `TM-4626-001`–`003` |
| Asset behavior | every supported decimal/behavior class plus unsupported transfer, failed transfer, callback/reentrancy attempt where applicable | `INV-ACC-008`–`009`, `INV-VAL-001`, `TM-4626-006`–`007` |
| Valuation faults | fresh valid, boundary-freshness, stale, missing, malformed, invalid sign/domain/confidence, extreme scale, duplicate/alias, pending position | `INV-VAL-*`, `TM-VAL-*` |
| Voting | minimum/maximum stake, transfer around snapshot, delegation/replacement, duplicate/replay, quorum boundary, abstention/tie, permutations, invalid/risk-breaching unanimous target | `INV-ALLOC-*`, `INV-GOV-*`, `TM-GOV-*` |
| CoreWriter identity/encoding | correct and wrong network/system-contract identity, supported and unsupported envelope revision, malformed length/tag, independently decoded production output | `INV-REB-002`–`003`, `TM-REB-001`–`002` |
| Core activation/timing | sender pre-exists on HyperCore; sender absent; attempted activation by EVM-to-Core transfer in the same block; delayed enqueue versus execution observation | `INV-REB-004`–`006`, `TM-REB-002A`–`003` |
| Rebalance recovery | success, rejection, ambiguous observation, timeout, stale plan/target, duplicate/retry, and partial/reordered effects only where the pinned external semantics permit them | `INV-REB-*`, `TM-REB-003`–`008` |
| Authorization | every privileged action from authorized and unauthorized actors; role rotation/revocation/delay; initializer/upgrade cases if applicable | `INV-AUTH-*`, `TM-AUTH-*` |
| Mode and withdrawal | every action in every implemented mode; withdraw-only activation while idle/pending/failed; invalid valuation; keeper/RPC failure; recovery gate | `INV-MODE-*`, `TM-MODE-*` |
| Finding regression | minimized reproduction and fixed expectation for every resolved finding, including analyzer/manual findings where executable | `TM-REG-001`–`002` |

No scenario may claim a system behavior the authoritative interface does not
support. For example, a synthetic “partial execution” is useful only as a fault
model until the selected action's real atomicity and observation semantics are
pinned; it is not external-interface evidence.

## Validation rules

The fixture validator must reject before state execution when any of these holds:

- schema/version is unknown, required field is absent, or unknown fields are not
  explicitly forbidden/handled by the selected schema;
- fixture, manifest, simulator, deployment, interface, or audit-commit digest
  mismatches;
- fork anchor cannot be reproduced by exact chain/block hash;
- deployment/system-contract code identity differs from the pinned manifest;
- actor, asset, target, action, vote, or manifest keys are duplicated,
  noncanonical, aliased, or unresolved;
- integer value lacks unit/scale, is encoded imprecisely, or exceeds the approved
  domain;
- allocation weights fail normalization or policy;
- required external input/observation is missing or an undeclared one is used;
- a write-system-contract action lacks the pinned envelope revision, sender
  pre-block activation/existence state, or lifecycle expectation;
- expected outcome, invariant mapping, or independent reconciliation is absent;
  or
- a secret, live signer, mutable URL response, or unpinned latest state is
  required.

Validation success proves only that the fixture is well formed.

## Qualifying execution procedure

For each fixture:

1. validate canonical form and all referenced digests;
2. start from a fresh isolated simulator/fork with no ambient cache state;
3. execute with the fixed seed and record every operation/external observation;
4. evaluate the independent oracle and every linked invariant;
5. compare exact final canonical-state and artifact digests;
6. repeat from a fresh state and require identical results;
7. where applicable, mutate one critical expected value/control and prove the
   harness detects the mismatch; and
8. emit the per-run result record from [test-matrix.md](test-matrix.md).

Retain the canonical fixture, validation output, full trace, minimized failure,
final state, and digests. Any simulator, model, schema, fixture, interface,
manifest, or protocol change invalidates affected results and requires rerun at
the final commit.
