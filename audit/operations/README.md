# Launch operations evidence

This directory defines the operational evidence required before a CAKE mainnet
launch can be considered. It starts fail-closed: `launch-readiness.json` records
every required control as `missing` and the launch decision as `blocked`.

Nothing in this directory is a source of launch authority. A populated evidence
record documents an observation; it is not an approval. The executable launch
gate must validate and hash-pin these records in its release manifest, and the
authorized deployment process must separately record its decision.

## Evidence lifecycle

1. Copy the applicable file from `evidence/*.template.json` to an immutable
   release-specific evidence bundle. Never overwrite evidence from an earlier
   release.
2. Replace all nulls and pending assertions with observed values. Identify the
   exact commit, chain, deployment, collector, commands, timestamps, and raw
   artifacts. Do not use a branch name, tag, dashboard screenshot, or mutable URL
   where a commit, transaction hash, block number, content digest, or archived
   output is available.
3. A separate verifier reproduces the observation and sets the evidence status
   to `verified`. The schema requires an owner, verifier, timestamps, evidence,
   and passing assertions for that state.
4. Reference the immutable artifact path and SHA-256 digest from the matching
   control in `launch-readiness.json`.
5. Revalidate evidence after any code, configuration, role, deployment, cap,
   keeper, monitoring, or runbook change. Mark superseded evidence `stale`; never
   silently edit it.

Templates and records with status `draft`, `collected`, `rejected`, or `stale`
are launch-blocking. A `verified` record is also insufficient if it targets a
different commit or deployment, has expired, lacks the required approval record,
or is not hash-pinned by the release manifest.

Canary evidence is intentionally phase-separated. Use
`evidence/canary-entry.template.json` for the pre-start `canary_plan` and
`recovery_and_withdraw_only` controls at `mainnet-canary`. The
`evidence/canary-recovery.template.json` file is post-canary evidence for
`canary_exit` at `significant-tvl`; it requires completed observations and an
exit decision and therefore cannot be used to authorize initial canary entry.
The `significant-tvl` gate and separate decision both occur while the guard is
still locked. Only afterward may the exact hash-pinned proposal execute; record
its finalized transaction and independent readback with
`evidence/significant-tvl-activation.template.json`. Post-action evidence cannot
repair an action that lacked the prior gate and decision.

`launch-readiness.schema.json` validates the checklist shape and phase-specific
presence rules, but standard JSON Schema cannot compare the current and proposed
epoch strings. The executable gate is authoritative for that cross-field rule:
it rejects an unchanged epoch, a proposed value above its approved maximum, or
a canonical configuration that does not bind the exact execution payload,
encoding-verification evidence, and approval evidence.

## Required operational controls

- explorer/source verification and deployed-bytecode reconciliation;
- production governance held by the approved multisig with the approved
  timelock and least-privilege role assignment;
- independently approved conservative asset, deposit, mint, allocation, and
  operational caps;
- redundant keeper instances with distinct failure domains and documented fee
  funding runway;
- live monitoring, paging, escalation, and tested alerts;
- an assigned and exercised incident response runbook;
- a passing withdrawal drill against the release deployment;
- an independent professional audit scoped to the frozen commit, with every
  finding represented in the findings register;
- an approved canary plan and tested recovery/withdraw-only path; and
- a completed, separately reviewed canary exit plus separate documented
  authorization before significant-TVL limits can be enabled.

The project-specific identities, addresses, cap values, timelock delay, keeper
minimum, funding runway, alert thresholds, canary duration, significant-TVL
definition, and approval authorities are intentionally unset. Until they are
defined, justified, and approved outside these templates, the corresponding
control remains missing.

## Operator documents

- `launch-readiness.md`: human checklist and evidence reconciliation.
- `incident-response-runbook.md`: declaration, containment, recovery, and
  evidence-preservation procedure.
- `withdrawal-drill.md`: reproducible pre-launch and post-deploy withdrawal
  exercise.
- `canary-and-recovery.md`: canary states, exit conditions, rollback boundaries,
  and withdraw-only criteria.
- `monitoring-and-alerting.md`: required signals, alert behavior, and alert-test
  evidence.
- `keeper-readiness.md`: redundancy, funding, failover, and reconciliation
  evidence.
