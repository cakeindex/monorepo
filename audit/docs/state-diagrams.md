# Conceptual protocol state diagrams

## Status and use

These diagrams are `PROPOSED` review models derived from the project brief and
the safety properties in this package. They are not evidence of Solidity enums,
storage variables, functions, events, contracts, or exact transaction ordering.

At final freeze, each node and edge must map to implemented source, the actor or
role allowed to trigger it, its guard, emitted evidence, failure behavior, and a
test. Unmapped reachable implementation states are audit-scope gaps. Unmapped
diagram states must be removed or explicitly retained as unimplemented design.

## Allocation decision lifecycle

The voting algorithm and exact phases are `UNRESOLVED`; this diagram identifies
the information that must not be conflated.

```mermaid
stateDiagram-v2
    [*] --> Defined: voting instance and eligible set are bound
    Defined --> Open: approved opening condition
    Open --> Open: eligible ballot recorded or replaced per policy
    Open --> Closed: approved close condition
    Closed --> Invalid: quorum or validity rule fails
    Closed --> Aggregated: deterministic aggregation succeeds
    Aggregated --> Invalid: allocation or risk validation fails
    Aggregated --> Final: target revision is committed
    Invalid --> [*]
    Final --> Superseded: a later final revision is approved
    Final --> [*]: revision is fully executed or expires per policy
    Superseded --> [*]
```

Required transition data:

| Transition | Data that must be pinned |
| --- | --- |
| create/define | voting-instance identity, eligible asset set, stake source, snapshot rule, start/close rule, and parameter revision |
| accept ballot | voter identity/delegation semantics, eligible weight, canonical ballot, nonce/replay domain, and replacement rule |
| close | clock/block source, quorum input, and whether late/reordered inputs are possible |
| aggregate | complete integer equation, sorting/canonicalization, abstentions, ties, and residual rounding |
| validate | allocation denominator, asset/risk constraints, price/config revision, and failure reason |
| finalize | immutable target digest/revision, finalizer authority if any, and event/state proof |
| supersede/expire | authority, delay, treatment of pending actions, and which target future actions may reference |

## Rebalance execution and reconciliation

Submission is intentionally separate from completion. The actual HyperCore and
CoreWriter semantics must replace the generic observations below.

```mermaid
stateDiagram-v2
    [*] --> Reconciled: independently observed positions are current
    Reconciled --> Planned: final target plus pre-state produce bounded actions
    Planned --> Rejected: local policy validation fails
    Planned --> Submitted: authorized CoreWriter submission succeeds
    Submitted --> AwaitingObservation: request outcome is not yet reconciled
    Submitted --> Recovery: submission rejects or outcome is ambiguous
    AwaitingObservation --> AwaitingObservation: valid partial observation
    AwaitingObservation --> Reconciled: all effects and costs reconcile
    AwaitingObservation --> Recovery: timeout or discrepancy is detected
    Recovery --> Reconciled: fresh observation resolves every pending effect
    Recovery --> WithdrawOnly: approved safety transition
    Rejected --> Reconciled
    WithdrawOnly --> [*]
```

For every edge, the final specification must define:

- exact triggering observation and its authenticity/finality;
- authorized caller, if a caller is involved;
- target revision and action identity/replay domain;
- state written before and after the external boundary;
- retry, cancellation, duplication, ordering, and partial-execution behavior;
- reconciliation equation and tolerated discrepancy (if any); and
- monitoring event, deadline, and incident response.

No edge may treat transaction success at one boundary as proof of economic
completion at another boundary without evidence from the authoritative external
interface.

## Operating-mode safety model

The repository did not evidence protocol mode names or guards. The labels below
are conceptual capabilities needed for audit and launch review, not a required
enum.

```mermaid
stateDiagram-v2
    [*] --> PrelaunchRestricted
    PrelaunchRestricted --> CanaryRestricted: launch prerequisites pass
    CanaryRestricted --> NormalLimited: canary exit criteria pass
    CanaryRestricted --> WithdrawOnly: canary rollback criterion triggers
    NormalLimited --> WithdrawOnly: safety criterion or incident action
    WithdrawOnly --> RecoveryCanary: recovery gate and applicable delay pass
    RecoveryCanary --> CanaryRestricted: new conservative configuration
    WithdrawOnly --> TerminalExit: approved unwind or decommission
    TerminalExit --> [*]
```

The launch-gate artifact must define the exact caps, approval evidence, canary
duration/exit conditions, and rollback criteria. This diagram deliberately
selects none. In particular, a professional-audit completion record is required
before significant-TVL capability can become reachable; a boolean asserted by a
deployer without immutable approval evidence is insufficient.

The implementation-specific mode/action matrix must enumerate at least:

| Capability | Prelaunch restricted | Canary restricted | Normal limited | Withdraw-only | Terminal exit |
| --- | --- | --- | --- | --- | --- |
| deposit / mint | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | expected disabled; implementation evidence required | expected disabled; implementation evidence required |
| withdraw / redeem | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | required behavior is `UNRESOLVED` pending withdrawal design | `UNRESOLVED` |
| vote / finalize target | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | expected disabled; implementation evidence required |
| submit / retry rebalance | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | recovery-only behavior is `UNRESOLVED` | unwind-only behavior is `UNRESOLVED` |
| change risk parameters | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` |
| upgrade, if applicable | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` | `UNRESOLVED` |

“Expected disabled” is a proposed safety posture, not an implementation claim.

## ERC-4626 user-operation outcome model

This diagram expresses atomic economic outcomes and avoids prescribing internal
checks-effects-interactions ordering. Any nonstandard asynchronous settlement
would require a separate approved specification and compatibility analysis.

```mermaid
stateDiagram-v2
    [*] --> Requested
    Requested --> Rejected: mode, limit, valuation, allowance, balance, or bound fails
    Requested --> Quoted: same-state conversion and fee are valid
    Quoted --> Rejected: user bound or current state no longer permits execution
    Quoted --> Executed: assets and shares settle atomically as specified
    Executed --> Reconciled: balance and supply deltas satisfy invariants
    Reconciled --> [*]
    Rejected --> [*]: no partial protocol accounting effect
```

The final mapping must distinguish deposit, mint, withdraw, and redeem; identify
their receiver/owner/caller authorization semantics; and show how each path
handles invalid valuation, zero supply, direct donation, fees, token callback or
nonstandard behavior, and emergency mode.

## Required state-transition register

Diagrams are not a substitute for an exhaustive transition register. The final
freeze must produce one row per reachable transition with:

```text
state-before | trigger/selector | caller/role | preconditions | external calls
state writes | value movement | event/observation | state-after | failure state
timeout/retry | invariant IDs | test IDs | source reference
```

The register must be generated or manually reconciled against all public and
external entry points at the pinned commit. Any fallback, receive hook,
initializer, upgrade path, callback, and external-response path is included.
