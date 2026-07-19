# Canary, recovery, and withdraw-only policy

**Status: configuration template; all release-specific limits and authorities are
unset, so canary entry and cap increases are blocked. This is not approval.**

## Required release parameters

The authorized canary plan must pin each value below to the exact deployment and
evidence digest. Values cannot be supplied verbally or inferred from defaults.

Canary exposure/deposit/mint/allocation caps and units: _unset_
Significant-TVL definition and limit: _unset_
Minimum canary duration: _unset_
Required transaction/activity coverage: _unset_
Maximum acceptable allocation deviation and duration: _unset_
Keeper redundancy minimum and funding runway: _unset_
Monitoring/RPC gap thresholds: _unset_
Withdrawal/rebalance latency and failure thresholds: _unset_
Canary owner, backup, and exit authority: _unset_
Incident and public communication channels: _unset_
Rollbackable artifact versions/digests: _unset_
On-chain withdraw-only capability and calldata map: _unset_

No numeric value is defined by this generic policy. Unset parameters fail closed.
The minimum duration is measured from the later of the finalized canary-start
configuration or restored complete monitoring; incidents, monitoring gaps, code
changes, and configuration changes restart it unless the authorized plan requires
a stricter response.

An operational epoch is the immutable identity for one deployment plus its
code, roles, assets, caps, keeper set/funding policy, monitoring and incident
configuration, withdraw-only evidence, and canary policy. Any change to those
inputs rotates the epoch and requires fresh observations and a new phase-one
gate. Before canary start, archive the raw passing phase-one gate result, sign it
with the independently trusted Ed25519 release-control key, and make the separate
start decision bind the manifest/result/signature digests, key ID, deployment,
epoch, and control fingerprint. The later significant-TVL gate reruns that exact
phase-one bundle both at its recorded evaluation time and at canary start; stale
or changed evidence cannot be inherited.

## State model

```mermaid
stateDiagram-v2
    [*] --> Blocked
    Blocked --> CanaryReady: mainnet canary controls verified\nseparate start authorization
    CanaryReady --> CanaryObserving: conservative caps finalized\nstart time recorded
    CanaryObserving --> ExitReview: duration and activity met\nno blocking trigger
    ExitReview --> CanaryObserving: more evidence required
    ExitReview --> ApprovedLimited: separate exit authorization
    ApprovedLimited --> SignificantTVL: professional audit remains valid\nseparate exact-limit approval
    CanaryReady --> WithdrawOnly: safety trigger
    CanaryObserving --> WithdrawOnly: safety trigger
    ExitReview --> WithdrawOnly: safety trigger
    ApprovedLimited --> WithdrawOnly: safety trigger
    SignificantTVL --> WithdrawOnly: safety trigger
    WithdrawOnly --> RecoveryCanary: root cause resolved\nwithdrawal drill and authorization
    RecoveryCanary --> CanaryObserving: new conservative configuration
```

`ApprovedLimited` authorizes only the recorded limited configuration.
`SignificantTVL` is impossible until independent professional audit completion,
final-commit retests, canary exit, and separate exact-limit approval are all
documented and hash-pinned.

## Canary entry

Entry requires every control required by the `mainnet-canary` launch gate to be
verified, no blocking finding/incident, source and deployment reconciliation,
production multisig and timelock, conservative caps, redundant funded keepers,
live tested alerts, a passing deployment withdrawal drill, assigned incident
response, and a separate start decision. `significant_tvl_approval` is
deliberately not an entry prerequisite because it depends on successful canary
exit; significant-TVL limits must instead remain disabled. Record the finalized
start transaction/block, exact cap values, owners, dashboard snapshot, and start
time.

During canary:

- do not raise caps, enable assets, change roles, upgrade code, or change keeper/
  monitoring assumptions without treating it as a new release and restarting
  the required observation;
- reconcile every privileged and CoreWriter action against an expected action
  ledger, including rejected or ambiguous submissions;
- continuously evaluate accounting, solvency, rounding, allocation, exposure,
  keeper, funding, withdrawal, governance, RPC, and alert-delivery signals;
- log every anomaly, alert, operational intervention, and configuration change;
  “explained” anomalies still need evidence and disposition; and
- keep significant-TVL limits disabled.

## Exit criteria

Canary exit requires all of the following, not a simple elapsed timer:

- the approved minimum duration and required activity/transaction coverage are
  complete with no unaccounted monitoring gap; the record includes the minimum
  and observed activity counts plus a hash-pinned activity ledger;
- every approved success, rollback, and withdraw-only criterion has exactly one
  numeric decision value and evidence artifact covering the full finalized
  canary period; each success comparison is true and no safety comparison is
  triggered;
- every invariant and reconciliation check passed at the approved cadence;
- all withdrawals/redeems and the end-of-period withdrawal probe passed;
- every rebalance/CoreWriter effect reconciled exactly once, allocations stayed
  within approved behavior, and no ambiguous pending action remains;
- keeper redundancy and fee runway stayed above their approved requirements,
  including a passing failover exercise;
- all alert routes and responder acknowledgements met their approved expectations;
- no unresolved anomaly, incident, critical/high/untriaged finding, role drift,
  source mismatch, cap breach, or stale audit/retest evidence exists; and
- an independent review reconciles the complete evidence bundle and the
  authorized body separately approves the next exact configuration.

Failure to meet exit criteria extends canary or moves to withdraw-only; it never
defaults to approval.

## Safety triggers and required posture

Immediately stop cap expansion and evaluate/enter withdraw-only when any trigger
below occurs. If impact or telemetry is uncertain, choose the safer posture until
independent evidence bounds it.

| Trigger | Required immediate posture |
| --- | --- |
| Critical/high or untriaged potentially material finding; active security incident | Stop risk-increasing actions, preserve evidence, invoke incident response |
| Accounting, solvency, supply/asset, rounding, or withdrawal invariant failure | Withdraw-only if mapped behavior is safe; independently reconstruct state before corrective action |
| Source/bytecode, implementation, role, timelock, cap, or asset-manifest mismatch | No new exposure; verify all privileged history and deployment state |
| Compromised/suspected signer, keeper, deployer, RPC, or monitoring credential | Isolate credential, halt affected automation/governance, use approved revocation/failover path |
| Failed, duplicated, stale, or ambiguous CoreWriter/rebalance effect | Stop new submissions; reconcile the complete action/effect ledger before retry |
| Withdrawal drill/probe failure or unexplained user withdrawal failure | Stop new exposure and invoke the withdrawal incident procedure |
| Keeper redundancy/funding, RPC agreement, monitoring coverage, or alert delivery below approved requirement | Stop automation/cap expansion; enter withdraw-only if safe operation cannot be evidenced |
| Asset impairment, abnormal token behavior, cap/exposure breach, or allocation outside approved bounds | Prevent new exposure to the affected risk and reconcile assets/liabilities |
| Audit scope/retest invalidated by code or configuration change | Return to blocked release state until review and gate evidence are regenerated |

## Semantic withdraw-only state

Withdraw-only means, at minimum, that new deposits, mints, allocation risk,
rebalance submissions, asset additions, cap increases, and non-recovery upgrades
are disabled while correctly authorized `withdraw` and `redeem` paths remain
available. The release capability map must identify the actual supported calls,
roles, timelock/emergency path, ordering, expected events, and verification query.

If the contracts cannot establish those semantics, `recovery_and_withdraw_only`
cannot be verified and launch remains blocked. A UI banner, keeper shutdown, or
off-chain flag alone is not withdraw-only.

After entry:

1. Verify the finalized state from independent RPCs and probe both a blocked
   risk-increasing call and an allowed test-owned withdrawal.
2. Monitor liquidity/accounting continuously and communicate factual user
   instructions through the approved channel.
3. Do not process corrective rebalances or cap changes until the incident plan
   explicitly authorizes and simulates them.

## Rollback boundaries and recovery

On-chain history cannot be rolled back. A previous web/keeper/monitoring artifact
may be restored only if its exact digest is pre-approved, compatible with current
on-chain state, free of the incident root cause, and deployed through the normal
authenticated process. Proxy/configuration reversal, if the protocol supports
it, is a new privileged action requiring simulation, multisig/timelock authority,
monitoring, and bytecode/state verification—not an automatic rollback.

Recovery requires root-cause evidence, reconciled accounting and pending effects,
remediated and independently retested findings on the recovery commit, verified
source/configuration/roles, passing alert/keeper/failover and withdrawal drills,
and a separate recovery decision. Resume at a newly approved conservative cap
and repeat canary. Prior caps and significant-TVL approval do not reactivate.
