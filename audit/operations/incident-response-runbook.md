# Incident response runbook

**Status: unassigned template; not approved and not operational evidence.**

Before launch, replace every unset field, map each action to the release's actual
contract and governance capabilities, exercise the runbook, close exercise gaps,
and hash-pin the approved copy. If an action is not supported by deployed code,
state that explicitly and document the safe alternative; do not invent an
emergency function during an incident.

Incident commander: _unset_
Deputy/on-call backup: _unset_
Security lead: _unset_
Protocol/accounting lead: _unset_
Governance/multisig liaison: _unset_
Keeper/infrastructure lead: _unset_
Communications lead: _unset_
Legal/compliance contact: _unset_
Private coordination channel: _unset_
Public status channel: _unset_
Evidence repository and access policy: _unset_
Emergency role/address/capability mapping: _unset_

## When to declare an incident

Any responder may escalate a suspected incident. The assigned incident commander
declares and classifies it; uncertainty increases urgency rather than delaying
preservation or containment. Declaration triggers include:

- actual or suspected private-key, signer, deployer, timelock, keeper, or RPC
  credential compromise;
- unexpected privileged-role, implementation, allowlist, cap, fee, or governance
  configuration change;
- violation or unexplained divergence of an accounting, solvency, rounding,
  allocation, or reconciliation invariant;
- failed, missing, duplicated, or inconsistent CoreWriter/rebalance effects;
- failed or delayed withdrawal/redeem behavior outside approved expectations;
- keeper redundancy or funding below the approved operating requirement;
- monitoring blindness, alert delivery failure, finality/reorg anomaly, or
  inconsistent RPC views lasting beyond the approved threshold;
- asset impairment, market dependency failure, unexpected token behavior, or
  exposure/cap breach; or
- disclosure of a critical/high vulnerability or a mismatch between verified
  source and deployed bytecode.

Use the findings severity definitions. If impact cannot be bounded, handle it at
the more severe plausible level until evidence supports downgrade. Critical and
high incidents block launch/canary expansion and trigger immediate consideration
of withdraw-only mode.

## Non-negotiable safety constraints

- Use only pre-authorized, documented governance and emergency capabilities.
- Require the configured multisig/timelock path; do not share keys, bypass a
  threshold, improvise a signer, or ask users for seed phrases.
- Prefer stopping risk-increasing actions while preserving `withdraw`/`redeem`.
  Never claim withdraw-only mode until on-chain state and a user-path probe prove
  it. If withdrawals themselves are unsafe, record the exact reason and invoke
  the separately approved authority; this runbook grants none.
- Do not delete logs, rotate away relevant data, redeploy over evidence, or make
  unrecorded configuration changes.
- Treat chain history and immutable contracts as non-rollbackable. “Rollback”
  applies only to explicitly mapped off-chain releases or reversible governance
  configuration.
- Keep observations distinct from hypotheses. Timestamp every decision in UTC
  and record the person/role, evidence, transaction, expected result, observed
  result, and next checkpoint.

## Response sequence

### Declare and establish control

1. Open the incident record and assign commander, scribe, severity, and a stable
   incident identifier.
2. Move coordination to the approved private channel. Verify participant
   identities and start an append-only UTC decision log.
3. Page functional owners and the governance/multisig liaison. Do not wait for
   the full team before preserving evidence or executing already authorized,
   low-risk containment.
4. Record affected deployment addresses, chain, first observed block/time,
   reporter, symptoms, suspected assets/users, and monitoring confidence.
5. Announce the next assessment checkpoint internally. The communications lead
   prepares a factual public holding statement when user action or material risk
   warrants it.

### Preserve and validate evidence

1. Capture independently queried on-chain state at named blocks: bytecode,
   implementations, roles, timelock operations, caps, asset balances, share
   supply, total-assets inputs, pending operations, and recent privileged calls.
2. Export keeper, RPC, deployment, monitoring, alert, and application logs with
   source timestamps and content hashes. Preserve raw data before filtering.
3. Compare multiple independent RPC/indexing paths. Record finality assumptions
   and possible reorg exposure.
4. Reproduce accounting from raw chain state using the frozen simulator. Do not
   use the affected production service as the sole source of truth.
5. Restrict evidence access without preventing authorized responders from
   working; log every export and handoff.

### Contain

Choose only actions supported by the deployment-specific capability map:

1. Stop new deployments, upgrades, cap increases, governance changes, and canary
   expansion unrelated to containment.
2. If risk is increasing, propose the mapped transaction(s) to disable deposits,
   mints, and automated/rebalance actions while preserving withdrawals—the
   semantic withdraw-only state defined in `canary-and-recovery.md`.
3. For compromised credentials, remove/revoke/rotate them through the approved
   path, isolate affected services, and move to independently controlled backups.
   Verify on-chain role removal; key rotation alone is insufficient.
4. For keeper faults, stop the faulty instance, establish a single reconciled
   view of pending/completed actions, then fail over without replaying actions.
5. For asset or accounting faults, prevent new exposure and reconcile assets,
   liabilities, pending CoreWriter effects, and withdrawal liquidity before any
   corrective transaction.
6. Simulate every proposed on-chain response against captured state. Record
   calldata, proposer, approval path, transaction hash, block, and post-state.

### Diagnose and communicate

- Build a block/time-aligned timeline across chain state and all services.
- Quantify affected assets, shares, accounts, transactions, and invariants using
  explicit units/decimals; state uncertainty ranges and assumptions.
- Identify the earliest known bad state and whether the issue is ongoing.
- Reconcile public statements with verified facts. Include user-safe actions and
  avoid promising recovery, timing, or loss figures not supported by evidence.
- Notify auditors and other required external parties through the approved
  contact plan. Record disclosures and embargo constraints.

### Recover

Recovery requires all of the following:

- root cause and affected interval are evidenced, not merely hypothesized;
- every critical/high finding is registered, resolved, and independently
  retested with a passing result on the exact recovery commit; every other code
  fix is also reviewed and retested on that commit;
- deployed source/configuration/roles match the authorized recovery plan;
- accounting and CoreWriter state reconcile independently at a finalized block;
- withdrawal drill and affected alert paths pass;
- keepers are redundant, funded, and reconciled with no ambiguous pending work;
- monitoring has complete coverage and a stable observation window meeting the
  pre-approved recovery requirement; and
- the authorized body records a separate decision for resumption and new canary
  limits.

If any critical/high finding remains unresolved or its recovery-commit retest is
missing or failing, containment/withdraw-only remains in effect. That posture is
incident handling, not recovery eligibility, and no resumption or new-canary
decision may be approved.

Resume in the lowest-risk supported state. A return from withdraw-only goes
through a new canary; it does not resume the prior cap automatically.

### Close and learn

Preserve the final timeline, root cause, impact calculation, decisions,
transactions, communications, evidence hashes, and recovery validation. Open
findings for every technical and process gap. Assign owners and due conditions.
Publish the approved post-incident report and schedule a runbook/alert/tabletop
retest. Closure is not launch approval.

## Scenario-specific first actions

| Scenario | First safe actions | Required reconciliation before recovery |
| --- | --- | --- |
| Privileged-key or signer compromise | Freeze unrelated governance activity, verify roles and queued operations from independent RPCs, invoke the approved revocation/replacement path | All roles, thresholds, timelock operations, signer devices, and transactions during the affected interval |
| Accounting/solvency invariant breach | Stop new exposure and automation using mapped capabilities; snapshot assets, shares, pending effects, and price inputs | Independent asset/liability reconstruction and withdrawal-path proof |
| CoreWriter/rebalance mismatch | Stop new rebalance submissions; identify submitted, accepted, rejected, and finalized effects without replay | One-to-one action/nonce/effect ledger plus post-state allocation and accounting |
| Keeper outage or equivocation | Isolate faulty instance, preserve logs, determine pending work, activate an independent reconciled backup | Heartbeats, balances, nonces/action IDs, transaction outcomes, and failover drill |
| Withdrawal failure | Stop new exposure, reproduce with approved test-owned position, protect evidence, assess breadth | Preview/request/result deltas, liquidity, rounding, revert reason, share/asset totals, and passing drill |
| Monitoring/RPC integrity loss | Treat dashboards as untrusted, compare independent RPCs, start direct on-chain polling, repair paging | Gap-free event/state reconstruction and passing end-to-end alert tests |

## Append-only decision log template

| UTC time | Role | Observation/evidence | Decision/action | Expected result | Observed result | Artifact/tx hash | Next checkpoint |
| --- | --- | --- | --- | --- | --- | --- | --- |
| _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ |
