# Mainnet launch readiness checklist

**Template state: BLOCKED. This checklist is not an approval.**

Release identifier: _unset_
Frozen commit: _unset_
Deployment/network: _unset_
Requested gate (`mainnet-canary` or `significant-tvl`): _unset_
Checklist owner: _unset_
Evidence bundle digest: _unset_

An unchecked item, placeholder, stale artifact, hash mismatch, or unverifiable
claim blocks launch. A checked box is meaningful only when its immutable evidence
is recorded in the release-specific copy of this checklist and hash-pinned by the
executable launch gate. Self-attestation by the implementer is insufficient where
independent verification is required.

## Freeze and reproducibility

- [ ] `audit_scope_frozen` — The audit scope pins the exact commit, compiler and
  optimizer settings, dependency lockfiles, deployment manifests, privileged
  roles, asset manifest, and exclusions. The working tree is clean and its commit
  matches every downstream record.
- [ ] `reproducible_build_and_tests` — A clean environment reproduced dependency
  installation, compilation, unit/fuzz/invariant/integration tests, simulator
  fixtures, gas report, and bytecode-size report using the published commands.
- [ ] `findings_reconciled` — Raw automated outputs, manual review notes, and the
  professional audit report reconcile one-to-one with the findings register.
  Every finding has severity, owner, status, and evidence; resolved findings have
  independent passing retests on this frozen commit.
- [ ] No critical, high, untriaged, unowned, or stale-retest finding remains
  launch-eligible under `audit/findings/README.md`.

Evidence paths and SHA-256 digests: _unset_

## Deployment integrity and governance

- [ ] `source_verified` — Every production contract address is recorded. Explorer
  source, compiler input, constructor/initializer values, libraries, metadata,
  runtime bytecode, and any implementation/proxy relationship reproduce the
  frozen build and deployed code.
- [ ] `governance_multisig` — Every production privileged role is held by the
  approved multisig or explicitly justified immutable/system component. Signers,
  threshold, hardware/key policy, recovery policy, and separation of duties have
  independent evidence. No deployer or undocumented EOA retains privilege.
- [ ] `governance_timelock` — The approved timelock delay, proposer, executor,
  canceller, admin, and emergency boundaries match the role manifest and on-chain
  state. Queue/execute/cancel behavior and monitoring were exercised.
- [ ] `conservative_caps` — Asset allowlists, deposit/mint/exposure/allocation and
  operational caps use explicit units, decimals, rationale, downside analysis,
  and independent approval. Initial values match the deployment and cannot be
  raised outside the documented governance path.

Evidence paths, on-chain transactions/blocks, and SHA-256 digests: _unset_

## Operational readiness

- [ ] `keepers_redundant_and_funded` — The approved minimum number of independent
  keepers is live across documented failure domains. Each has least-privilege
  credentials, healthy RPC access, sufficient fee-token runway under the approved
  stress model, balance alerts, failover evidence, and reconciled transaction
  behavior.
- [ ] `monitoring_and_alerts` — Production dashboards and paging cover accounting
  invariants, vault actions, allocations, caps, CoreWriter effects, keeper health
  and funding, governance changes, withdrawal health, and infrastructure. Every
  alert has an owner, backup, approved threshold, runbook link, and recent passing
  end-to-end page test.
- [ ] `incident_response` — Deployment-specific roles, contacts, authorities,
  communication channels, evidence storage, and contract capabilities have been
  filled into the runbook. A tabletop exercise passed and gaps are closed.
- [ ] `withdrawal_drill` — The release deployment passed the documented withdrawal
  scenarios, including degraded operation and withdraw-only mode, with accounting,
  transaction, alert, and asset-delta evidence.
- [ ] `recovery_and_withdraw_only` — Operators demonstrated the exact authorized
  transactions that stop risk-increasing actions while preserving withdrawals.
  Any rollbackable off-chain component has a pinned recovery artifact. No claim
  is made that immutable on-chain history can be rolled back.

Evidence paths and SHA-256 digests: _unset_

## Independent audit and significant TVL

- [ ] `professional_audit` — An independent professional auditor completed review
  of this frozen commit and deployment assumptions. Scope, final report, auditor
  identity, dates, exclusions, and report digest are recorded. Every report item
  exists in the findings register, and resolved findings were retested against
  this commit.
- [ ] Phase-specific Significant-TVL configuration is verified: for a
  `mainnet-canary` decision the guard is locked and no activation proposal is
  approved; for a `significant-tvl` decision the guard is still locked while the
  exact proposed base-unit value, accounting-asset address/decimals, guard,
  deployment, current/new operational epochs, and configuration/calldata digest
  match the separate approval. The canonical configuration must also bind the
  exact execution payload, deterministic encoding-verification evidence, and
  approval-evidence digests.
- [ ] Phase-specific `significant_tvl_approval` evidence is verified. It remains
  intentionally absent for `mainnet-canary`. For `significant-tvl`, the
  definition and limit are explicit, professional audit completion remains
  valid, every critical/high finding remains resolved, `canary_exit` is verified,
  and the authorized body separately approved the exact value and deployment in
  an immutable record.

The second and third items are sequential: `significant_tvl_approval` is not a
prerequisite for the `mainnet-canary` transition because it depends on canary
exit. Canary launch requires the limits to remain disabled. The later
`significant-tvl` transition requires that separate exact-proposal approval while
the guard remains locked; it does not inherit authorization from the canary
decision. Activation occurs only after a passing gate and separate release
decision, never before them.

Evidence paths and SHA-256 digests: _unset_

## Canary authorization

- [ ] `canary_plan` — Canary cap, minimum observation duration, start criteria,
  owners, expected transaction/activity coverage, rollbackable components,
  withdraw-only triggers, communications, and exit authority are explicit and
  approved for this deployment.
- [ ] Phase-specific canary state is verified. `mainnet-canary` requires the
  approved pre-start plan, conservative prepared configuration, and exercised
  recovery/withdraw-only paths; start authorization remains the separate
  decision below. `significant-tvl` additionally requires `canary_exit`: the
  finalized start time and configuration transaction, complete mandatory
  observation/activity windows without an unresolved anomaly or control gap,
  and a separate exit review reconciling every dashboard, alert, incident,
  finding, and configuration change before the exact cap increase.

Evidence paths and SHA-256 digests: _unset_

## Separate decision record

The following fields belong in an authorized, immutable release decision record;
this template cannot supply that authority.

Decision (`blocked` or `approved`): _unset_
Requested gate and exact commit/deployment: _unset_
Current and proposed operational epochs: _unset_
For `significant-tvl`: guard address, accounting asset/decimals, base-unit limit,
approved maximum, canonical configuration, execution-payload digest, and pinned
encoding-verification digest: _unset_
Authorized decision body: _unset_
Decision evidence path and digest: _unset_
Conditions/expiry: _unset_

After an approved action executes, create a separate post-action reconciliation
record. It must bind the prior passing gate output and decision, finalized
transaction/block, exact new epoch/configuration, independent on-chain readback,
monitoring/alert observations, and mismatch response. That record verifies the
result; it cannot retroactively authorize the action.
