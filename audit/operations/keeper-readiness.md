# Keeper redundancy and funding evidence

**Status: no production keeper identity, minimum redundancy, funding target, or
failover evidence is recorded. This template is not approval.**

Keeper automation is safe only when every intended action can be distinguished
from submitted, finalized, rejected, replaced, and ambiguous work. Redundancy
must not create duplicate or conflicting CoreWriter/rebalance effects.

## Approved requirements (release-specific)

Minimum simultaneously healthy independent keepers: _unset_
Required independent operators/failure domains: _unset_
Heartbeat and work-staleness limits: _unset_
Minimum fee-token runway and stress assumptions: _unset_
Maximum operation cadence/cost assumptions: _unset_
RPC/provider independence requirement: _unset_
Failover authority and coordination rule: _unset_
Funding/top-up authority and cap: _unset_
Key custody/rotation policy: _unset_
Deployment/configuration artifact digest: _unset_

Unset requirements block launch. “Multiple processes” is not redundancy when
they share an operator, signing credential, host, region, RPC/provider, funding
account, deployment pipeline, or monitoring/paging failure domain without an
explicitly accepted dependency.

## Per-keeper inventory

Record identifiers without publishing secrets. Addresses must reconcile with
the on-chain role manifest; functional owners must reconcile with the private
contact/escalation record.

| Keeper ID | Functional owner | Signer address/role | Key custody boundary | Host/region/provider | RPC primary/backup | Funding account | Version/config digest | Alert route | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | `missing` |

Evidence must demonstrate independence, not merely assert it: deployment account
ownership, provider/region mapping, distinct RPC paths, separate paging routes,
and a failover result are part of the release bundle.

## Funding model

For each signer/funding account, record raw fee-token balance at a finalized
block, reserved/in-flight cost, conservative per-operation cost under the approved
stress model, maximum planned operation rate, observation interval, and reserve.
Use explicit base units and decimals.

The review computes, without floating-point truncation:

```text
spendable balance = finalized balance - reserved/in-flight cost - required reserve
stress interval cost = conservative cost per operation * maximum operations in interval
funded intervals = spendable balance / stress interval cost
```

If costs vary by action, compute the approved worst-case mix rather than an
average. Include replacement transactions, adverse base/priority fees, RPC
failure retries that are safe to submit, and governance/funding latency. A
nominal token balance without this model is not evidence of runway.

Any automatic funding mechanism needs its own least-privilege key, per-transfer
and aggregate cap, destination allowlist, balance/failed-transfer alerts, and
reconciliation. Do not grant a keeper unrestricted treasury access. Manual
funding must show that the response time is shorter than the approved warning
runway under realistic signer availability.

## Action safety and reconciliation

Each keeper records an append-only action ledger containing the deterministic
action ID or equivalent protocol key, input state/block, target allocation,
calldata/request digest, signer, submission attempts, transaction/request ID,
accepted/rejected/finalized result, external effect, and post-state reconciliation.
The final implementation's actual CoreWriter interface defines these fields;
this document does not invent one.

Before submission, the keeper must:

- verify chain/deployment/configuration/source identity and finalized input state;
- confirm the action is authorized, within caps, and not already pending/finalized;
- simulate/validate expected accounting and allocation effects;
- use a concurrency/leader mechanism whose failure behavior has been reviewed;
  and
- fail closed on RPC disagreement, stale inputs, missing monitoring, ambiguous
  prior work, insufficient funds, or invariant failure.

After submission, reconcile the final effect exactly once. A timeout or RPC error
is unknown, not failure; query independent sources before retry. Never infer that
an external effect did not occur solely from a local exception.

## Mandatory exercises

Run against the release configuration and retain raw logs, chain evidence, alert
deliveries, and artifact hashes:

1. Stop the active instance and show an independent instance assumes work within
   the approved limit without duplicate action.
2. Partition one RPC/provider and show disagreement fails closed while healthy
   independent paths retain correct state.
3. Make a submission response ambiguous and prove reconciliation occurs before
   any retry.
4. Exhaust or isolate one funding account in a controlled environment and prove
   warning/critical pages, no unsafe action, and authorized recovery.
5. Introduce stale input/configuration and prove work is rejected and paged.
6. Exercise signer/key rotation or revocation through the approved multisig/
   timelock path; verify the old identity cannot act.
7. Restart/redeploy an instance from the pinned artifact and prove no pending
   action is lost, duplicated, or replayed.

Every exercise must leave the system in a reconciled, independently verified
state. A failed exercise opens a finding and blocks launch until remediation and
final-commit retest.

## Release evidence

| Control | Expected requirement | Observed value | Evidence digest | Independent verifier | Result |
| --- | --- | --- | --- | --- | --- |
| Keeper count and failure-domain independence | _unset_ | _unset_ | _unset_ | _unset_ | `missing` |
| Per-keeper funding runway | _unset_ | _unset_ | _unset_ | _unset_ | `missing` |
| Action-ledger reconciliation | Exact once per intended effect | _unset_ | _unset_ | _unset_ | `missing` |
| Failover and ambiguity exercises | All mandatory exercises pass | _unset_ | _unset_ | _unset_ | `missing` |
| Paging and escalation | Approved routes pass end-to-end | _unset_ | _unset_ | _unset_ | `missing` |

