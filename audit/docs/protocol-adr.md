# ADR-001: CAKE protocol architecture

- **ADR status:** Proposed; requirement-derived, not implementation-evidenced
- **Decision owners:** `UNRESOLVED`
- **Approval record:** `UNRESOLVED`
- **Implementation commit:** supplied by the audit-scope manifest; currently
  `UNRESOLVED` in this document
- **Supersedes:** none recorded

## Context

The project brief supplies the following `REQUIREMENT` statements:

- CAKE is a tokenized “Five Layer Cake” index on HyperEVM.
- A CAKE share is intended to represent a rules-based basket.
- The vault is intended to expose ERC-4626 behavior.
- The issue brief describes basket rebalancing as interacting with HyperCore
  through a “CoreWriter precompile.” The current official Hyperliquid
  documentation instead distinguishes **read precompiles** from the
  **CoreWriter write system contract**. This package uses the official
  distinction and treats the issue wording as imprecise, not as an interface
  specification.
- Stake-weighted crowd voting is intended to select target allocations.

The repository snapshot available when this ADR was written does not evidence
the protocol contracts or their external interfaces. Consequently, this ADR
records the intended architectural boundary and the decisions that must be
resolved; it does not assert a deployed or audited topology.

## Decision

The protocol is to be reviewed as four logically distinct responsibilities even
if the final implementation combines some of them into fewer contracts:

1. **Share accounting.** An ERC-4626-compatible boundary accounts for entry,
   exit, total assets, and CAKE share supply.
2. **Basket valuation and policy.** A manifest defines eligible assets and the
   data required to value them in one accounting unit. A rules engine validates
   target allocations and risk constraints.
3. **Allocation governance.** Stake-weighted inputs produce a target allocation
   under a precisely specified snapshot, eligibility, aggregation, quorum, tie,
   and finalization policy.
4. **Execution and reconciliation.** An authorized path translates an approved
   target into HyperCore actions via the actual pinned CoreWriter write-system-
   contract interface, then reconciles observable post-execution positions
   before accounting treats the rebalance as complete. Read precompiles may
   provide HyperCore observations, but they are a separate interface family.

This separation is a `PROPOSED` review model, not evidence of contract names or
call boundaries. The final freeze must map each responsibility to exact source
paths, deployed bytecode, callable interfaces, roles, and tests.

## Safety decisions required before audit freeze

The following are `UNRESOLVED`. Each must be answered in a versioned decision
record and traced to code and tests; an auditor must not infer an answer from this
ADR.

| Topic | Decision required |
| --- | --- |
| ERC-4626 asset | Identify the single token returned by `asset()` and explain how a multi-asset basket is represented through ERC-4626 accounting. |
| Accounting unit | Define `totalAssets()`, decimal normalization, included/excluded balances, pending positions, liabilities, and fee treatment. |
| Valuation | Pin price sources, freshness/confidence rules, fallback behavior, manipulation assumptions, and fail-closed conditions. |
| Bootstrap | Define the zero-supply exchange rate, first-depositor protection, minimum liquidity or virtual offsets, and donation handling. |
| Entry and exit | Define supported deposit/redemption assets, conversion route, slippage bounds, fees, settlement timing, and behavior during degraded execution. |
| Asset eligibility | Pin the asset manifest, token-behavior requirements, concentration rules, and the process for additions/removals. |
| Voting | Define stake source, snapshot instant, delegation, quorum, aggregation, ties, replay protection, and finality. |
| HyperCore interface | Pin the authoritative read-precompile and CoreWriter write-system-contract sources, network/address/code identity, and action encoding revision. Define authentication, timing/delay, acknowledgement, rejection, replay, partial execution, and reconciliation. |
| Rebalance policy | Define cadence/trigger, target tolerances, trade sequencing, price/slippage protection, liveness behavior, and who may execute. |
| Privilege | Define every role, capability, multisig/timelock path, rotation procedure, and emergency power. |
| Mutability | State whether any component is upgradeable; if so, pin proxy pattern, initialization, storage-layout checks, upgrade delay, and rollback constraints. |
| Emergency behavior | Define deposits, voting, rebalances, and withdrawals for each degraded or emergency mode. |
| Economic bounds | Define conservative caps and all other parameter domains in the launch-gate evidence; no numeric value is selected here. |

## Required trust boundaries

The final implementation mapping must make these boundaries explicit:

- user assets and CAKE share accounting;
- on-chain protocol code and privileged controllers;
- valuation inputs and their publishers;
- HyperEVM-to-HyperCore messaging and state reconciliation;
- voter stake/snapshot data and target-allocation finalization;
- off-chain keepers, monitoring, and transaction submission;
- web application convenience surfaces versus protocol-enforced checks.

This list identifies review boundaries only. It does not assign trust, ownership,
or security properties to a component whose implementation is absent.

## Consequences

- ERC-4626 composability is only meaningful if all mandatory semantics, rounding,
  preview behavior, and the definition of the underlying asset are unambiguous.
- Multi-asset valuation makes oracle validity and decimal normalization part of
  share solvency, not merely user-interface concerns.
- Cross-system rebalance execution introduces asynchronous/failure states; a
  transaction submission alone cannot prove that target positions were reached.
- Crowd-selected targets remain subject to protocol-enforced eligibility and risk
  constraints. Off-chain filtering or UI validation is not sufficient evidence.
- Keeper liveness must not be required for a user to exercise the documented
  emergency withdrawal path, unless that dependency is explicitly accepted and
  disclosed as a launch-blocking risk.
- Every privileged transition and external assumption must appear in the threat
  model, role matrix, invariants, test matrix, monitoring plan, and incident
  runbook under consistent names.

## Alternatives requiring an explicit disposition

No rejected-alternative record was present at authoring time. Before approval,
owners must record the rationale for the selected design against at least:

- direct multi-asset shares without ERC-4626 versus a single ERC-4626 accounting
  asset;
- synchronous execution assumptions versus an explicit request/reconcile model;
- immutable deployment versus upgradeable components;
- purely on-chain allocation aggregation versus signed or off-chain aggregation;
- in-kind exits versus conversion into one redemption asset.

Listing an alternative does not endorse or reject it.

## Verified external-interface facts

The following facts were checked against official Hyperliquid documentation on
2026-07-18. They describe the external platform at that time, not CAKE's absent
implementation:

- HyperCore reads are exposed through read precompiles, while writes from
  HyperEVM use the CoreWriter **system contract**. The documentation currently
  identifies that write system contract as
  `0x3333333333333333333333333333333333333333` on the documented networks.
- Read-precompile values are documented as matching the latest HyperCore state
  when the EVM block is constructed. That observation point precedes processing
  the same block's EVM-to-Core transfers and CoreWriter actions.
- The CoreWriter action envelope contains an encoding-version byte and a
  distinct action-identifier field, allowing versioned encoding. This ADR does
  not select or hardcode an action identifier for CAKE.
- The documentation states that order actions and vault transfers sent through
  CoreWriter are delayed on-chain for a few seconds and appear as enqueue and
  later execution observations. Submission therefore is not completion.
- CoreWriter actions are processed after the EVM block is built. The sending
  account must already exist on HyperCore before that EVM block; an EVM-to-Core
  transfer in the same block does not satisfy the prerequisite and the action is
  rejected.

Primary references: [Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
and [Interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings).
Because these web pages are mutable, the final audit scope must archive and
digest the exact interface sources/revision it relies on and verify the
network-specific system-contract identity. A current documentation statement is
not a deployed-code proof.

## Evidence required to mark this ADR accepted

- exact source and interface mapping for each responsibility;
- immutable references for ERC-4626, HyperCore read precompiles, the CoreWriter
  write system contract, and the exact action-encoding revision;
- approved accounting, voting, rebalance, privilege, upgrade, and emergency
  specifications;
- asset, role, dependency, compiler, and deployment manifests tied to one commit;
- passing tests mapped to [the invariant catalog](invariants.md) and
  [test matrix](test-matrix.md);
- reconciled threat-model and manual-review references;
- approval identities and dates captured by the audit package.
