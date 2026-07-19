# Keeper operations

> [!CAUTION]
> A keeper is a liveness actor with a hot or warm signing path. It must never be able to choose arbitrary assets, targets, leverage, recipients, or CoreWriter calldata. Professional audit of the contracts and keeper assumptions is mandatory before significant TVL.

## Status and authority model

No keeper workspace, executable, ABI, role constant, or deployment exists in this branch. `KEEPER_*` names in `.env.example` define configuration categories to reconcile with the implementation; they do not make a command executable.

The required authority model is:

- Governance finalizes a target/version within hard onchain caps.
- The keeper deterministically computes and advances only the next bounded step for that version.
- The audited protocol entry contract validates caller, target version, market, side, amount, price/slippage, cooldown, exposure/leverage, and recipient before any CoreWriter call.
- CoreWriter acts on HyperCore for its immediate calling contract (`msg.sender`). The final deployment must identify that Core account contract (vault or strategy/executor/adapter), include only its enumerated CAKE-backing equity in accounting, exclude treasury/unrelated balances, and never treat the keeper EOA as the portfolio account.
- Stake, reputation, or running a process does not grant execution rights. Only the exact onchain role/allowlist in the audited ABI does.
- Multiple operators provide redundancy, but operations designate one broadcaster and the protocol accepts a plan step only from the currently authorized/fenced leader.

## Eligibility

A keeper candidate is eligible only after all of the following are evidenced and independently reviewed:

| Area | Requirement |
| --- | --- |
| Identity | Checksummed signer address generated in the intended hardware/encrypted-keystore/managed signer; proof of control on the correct chain; no overlap with admin/guardian unless explicitly risk-approved |
| Least privilege | Candidate can invoke only bounded keeper entry points; cannot administer roles, parameters, assets, targets, fees, recipients, pause/unpause, rescue, or upgrades |
| Operator | Named primary/backup, 24/7 escalation, tested incident response, documented maintenance and departure process |
| Host | Hardened dedicated runtime, patched dependencies, least-privilege service account, encrypted disk, restricted ingress/egress, clock sync, restart policy, backup configuration |
| Keys | No raw key in repo, command line, logs, or general `.env`; signer access restricted to the service and protected by rotation/recovery policy |
| Network | Independent primary/fallback HyperEVM RPC and Core data paths; chain ID/code/manifest pinning; measured rate/latency; no historical assumption on the default RPC |
| Safety | Deterministic planning, pinned-state dry run, `eth_call`/implementation simulation, hard local limits no looser than onchain limits, idempotent plan/action correlation |
| Liveness | Sufficient HyperEVM HYPE with warning/critical buffers, health/heartbeat, tested degraded mode, and implemented fenced failover—or an explicit observer-only/manual-failover limitation |
| Observability | Metrics/logs/traces for evaluation through Core reconciliation; secret redaction; immutable incident evidence; two-channel paging |
| Qualification | Reproduces simulator plans, passes rejected/partial/timeout/restart/RPC-split tests, completes a minimal testnet canary and planned rotation |

Eligibility is continuously monitored. Loss of a required property moves the operator to standby or removal; it is not grandfathered.

## Runtime topology

Use at least two independent instances in production:

- **Active:** is the only instance able to cause an authorized protocol transition under the selected onchain or signer-policy fencing mechanism.
- **Passive:** independently reads state, computes the expected plan, compares plan hashes, and alerts on disagreement. Its onchain authority is absent or its non-exportable signing path remains verifiably policy-disabled until fenced failover is authorized.
- **Observer:** optional non-signing process using another provider to reconcile EVM transactions, Core actions, fills, balances, and invariants.

**Launch blocker:** this branch does not define a fencing primitive. The integrated design must select, threat-model, implement, and test an onchain leadership epoch/role enforced by the protocol, or a signer policy using a non-exportable key with independently verifiable disable-before-enable. The required invariant is that the old active cannot cause another authorized protocol transition. An onchain fence does **not** prove the old key cannot sign or broadcast rejected transactions; monitor its nonces/attempts and keep rejection gas/denial-of-service behavior inside the threat model. A process flag, database lock, DNS change, exportable keystore policy, or operator promise is not enough. Until fencing exists, passive instances are observers and failover is a manual pause/revoke/reconcile procedure—not automatic redundancy. Do not run active/active broadcasters unless the audited protocol provides a provably idempotent onchain primitive and the threat model explicitly accepts it.

## Configuration

At startup, the keeper must fail closed unless it can pin and verify:

- environment/network name and exact EVM chain ID;
- vault/governance address and runtime code hash, plus proxy/implementation/admin where applicable;
- CoreWriter address/code and each required action version/ID;
- deployment-record and asset-manifest hashes verified from an explicit trust root: an onchain-pinned digest or signature checked with an offline public key pinned independently of the mutable artifact/host;
- finalized target version/hash and activation time;
- keeper signer address and current onchain authorization;
- local safety limits that are equal to or stricter than onchain caps;
- primary/fallback RPC/Core endpoints and maximum accepted lag/divergence;
- HYPE warning/critical thresholds, evaluation cadence, timeouts, and alert routing;
- dry-run/broadcast mode and the implemented fencing mechanism, leadership identity/epoch, and signer-policy readback.

A digest or signature stored only in the same replaceable environment/file as the manifest is self-asserted, not trusted. `*_SHA256` environment values are useful expected inputs only when injected from the independently authenticated release channel and checked against the onchain/signed release root.

Unknown variables, blank required values, zero addresses, chain mismatch, unexpected code, stale manifest/target, RPC disagreement, invalid price, insufficient gas, or another active leader all prevent broadcast. Configuration reloads are versioned and audited; do not silently change risk settings in a running process.

## Granting keeper authority

The exact role identifier and grant selector must come from the audited ABI and access-control inventory. Do not guess `KEEPER_ROLE` or paste a generic `grantRole` transaction.

1. Candidate completes eligibility evidence, testnet canary, dry-run comparison, and incident/rotation rehearsal.
2. Two reviewers verify the signer address through an out-of-band proof, expected code/EOA type, operator identity, and non-overlap with forbidden roles.
3. Governance prepares the exact grant transaction through the deployed multisig/timelock, including chain, contract, role, address, delay, and expected event/readback.
4. Reviewers decode calldata on an independent tool and simulate the full proposal. Confirm it grants only the keeper capability.
5. After the delay, execute, verify the event and role membership from two RPCs, and test that a non-keeper still reverts.
6. Keep the new operator in dry-run/passive mode until its plan hash matches the active and its smallest testnet/mainnet-canary action is approved.
7. Update the signed access registry, monitoring allowlist, on-call directory, and rotation date. A grant is incomplete until all four reflect it.

## Dry run

Dry run is a hard safety boundary, not “log instead of send.” It must:

- disable signer initialization or enforce a transport that cannot broadcast;
- pin the EVM block, record the L1/Core block number returned by the audited read precompile for that EVM snapshot, and preserve archive/node evidence capable of replaying it; the default RPC’s latest-only state is insufficient for reproducibility;
- read chain/code/roles/config/manifest/target and reject stale or inconsistent input;
- enumerate pending EVM/Core transfers, queued actions, open orders, partial fills, and incomplete plan steps;
- compute the deterministic next plan with exact integer scaling, tick/lot rounding, client/plan IDs, time-in-force, reduce-only flags, and expected residual dust;
- evaluate `totalAssets`, target drift, gross/net exposure, leverage, margin/liquidation headroom, liquidity/slippage, price freshness/divergence, cooldowns, and every cap before and after each simulated leg;
- simulate the exact EVM calldata from the intended sender with realistic value/gas and report revert data;
- produce a content-addressed report and nonzero exit status on any failure;
- sign and broadcast **nothing**, including approvals, nonce-cancel transactions, Core API actions, or alert-test webhooks.

The report must include tool commit/version, chain/block/Core snapshot, deployment/manifest/target hashes, current portfolio/accounting, proposed calls/actions in decoded and raw form, pre/post invariants, gas estimate, warnings/errors, and a deterministic plan hash. Secrets are redacted.

The catalog defaults `KEEPER_ENABLED=false` and `KEEPER_DRY_RUN=true`. After the implementation lands, this guide must name the actual one-shot command from its real `--help` output. Until then, operators cannot claim a dry run passed merely by setting an unused environment variable.

## Execution lifecycle

Run one bounded state transition at a time:

1. **Fence:** use the deployed, audited fencing mechanism and readback to prove the prior active can no longer cause an authorized protocol transition before enabling the new one. If no such mechanism exists, execution remains with the old active or stops for manual pause/revoke/reconciliation. Treat later signatures/broadcasts from the old address as a security alert. Record plan/version and next-step ID.
2. **Preflight:** recheck chain, time, RPC agreement, code, roles, pause state, manifest, finalized target, caps, gas, and alert health immediately before signing.
3. **Reconcile first:** discover any prior transaction by signer nonce, plan/action ID, Core system nonce, client order ID, and state effect. Unknown outcome blocks retry.
4. **Plan:** recompute at a pinned fresh state. Passive operator must agree on the plan hash or explicitly stand down with an alert.
5. **Simulate:** simulate exact sender/value/calldata. Re-run local and onchain invariant checks after rounding. Reject a plan whose state changed beyond published tolerance.
6. **Authorize:** satisfy the deployment’s automatic/four-eyes policy. Manual approval may restrict further but cannot broaden the plan.
7. **Broadcast once:** send through the intended RPC, persist signed transaction hash/nonce before waiting, and never log signing material.
8. **EVM result:** verify receipt status, block, target, decoded event, plan/action ID, and code/config still match. A successful receipt is “enqueued,” not “complete.”
9. **Core result:** observe HyperCore acceptance or rejection and correlate it to the EVM transaction/system nonce. For orders, track open, partial fill, fill, cancel, expiry, and fees.
10. **Reconcile:** read resulting balances, positions, open orders, transfers, liabilities, `totalAssets`, exposure, margin, and target drift. Prove the accounting transition counted value once.
11. **Advance or stop:** only the newly observed state may authorize the next bounded leg. Mark convergence when the contract’s exact tolerance/invariants pass, not when a timer expires.

CoreWriter order actions and vault transfers are delayed. The caller must already exist on HyperCore before the EVM block; trying to initialize it through EVM→Core in that same block can lead to rejection. See the official [interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings) and [CoreWriter guide](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore).

### Retry rules

- Never retry solely because the HTTP/RPC request timed out. Search by transaction hash, sender/nonce, plan ID, Core system nonce, client order ID, and resulting state.
- Never reuse an intent ID for different calldata or state.
- Never assume a reverted EVM transaction emitted a Core action, or that a successful EVM transaction was accepted/finalized on Core.
- A partially filled order is existing exposure, not a failed no-op. Replan from the observed fill and remaining open amount.
- Replacing an EVM transaction must follow the signer’s nonce policy and preserve the exact authorized intent; persist both hashes.
- Exceeding a timeout pages an operator and stops the next leg. It does not auto-expand slippage, gas, size, leverage, or retry count.

## Alerts and response

Thresholds come from the audited deployment configuration and risk policy. Use warning and critical levels with runbook links.

| Alert | Minimum response |
| --- | --- |
| Chain/RPC mismatch, lag, or disagreement | Disable broadcast; compare independent sources; never fail over blindly to an unpinned chain |
| Unexpected code, role, manifest, target, cap, or pause change | Critical page; stop; verify privileged event/proposal and incident status |
| Active/passive plan hash disagreement | Stop both broadcasters; archive inputs; reconcile snapshot, rounding, binary/config versions |
| EVM revert or unknown transaction outcome | Stop next leg; decode/reconcile transaction and nonce before any retry |
| Enqueue-to-Core timeout or Core rejection | Page; identify exact action/system nonce and reason; do not mark completed or widen bounds |
| Open/partial order older than policy | Reconcile fills and cancel through audited path if authorized; replan from observed position |
| Target drift or cap proximity/breach | Stop risk-increasing legs; page risk/guardian; consider bounded exit-only containment |
| Invalid/stale/divergent price or valuation | Stop deposits/execution as contract policy requires; never substitute indexer/cache silently |
| Margin/liquidation distance deterioration | Critical page; freeze increases; execute only preauthorized reduce-risk plan |
| `totalAssets`/price-per-share/supply/liability discontinuity | Critical accounting incident; pause affected flows; reconcile EVM/Core value exactly |
| Keeper HYPE warning/critical | Refill from approved gas wallet at warning; stop before signer cannot perform containment |
| Missed evaluation/convergence heartbeat | Fail over only after fencing; page both operators if outcome is ambiguous |
| Duplicate plan/action or signer nonce anomaly | Critical compromise/idempotency incident; stop signer and inspect all pending actions |
| Alert/metrics/log pipeline failure | Treat observability loss as degraded/critical according to TVL; broadcast stops at the configured boundary |

Critical alerts route to a 24/7 primary and backup through two tested channels. “No data” is not healthy. Logs use UTC and include chain/address/plan/transaction identifiers while redacting credentials and user personal data.

## Planned rotation

Rotate on a fixed cadence and whenever a person, host, provider, or security boundary changes:

1. Onboard the new key/instance through full eligibility while the old active remains stable.
2. Run new as non-signing passive; require plan-hash agreement through representative plans and failure cases.
3. Submit the timelocked grant for the new signer; verify role/readback and monitoring.
4. Through the selected onchain fence or non-exportable signer policy, disable the old active’s ability to cause an authorized transition, wait for all its EVM/Core actions and orders to reach known states, and reconcile balances/positions.
5. Enable the new active only after independent readback proves that invariant; record the new leadership identity/epoch if the implementation uses one, then run a smallest-valid canary. Continue monitoring rejected signatures/broadcasts from the old address.
6. Revoke the old onchain role through the reviewed governance path and verify from two RPCs.
7. Destroy/archive old key material according to policy, remove host/RPC/secrets/alerts/access, and update signed registries and contacts.

There must be no interval with two unfenced active broadcasters. There must also be no interval without an authorized emergency executor unless governance explicitly accepts a maintenance window and pauses execution.

## Removing a keeper

### Routine removal

- Stop and fence the instance; establish the state of every signed transaction, queued Core action, open order, and partial fill.
- Submit the exact revoke through multisig/timelock, verify event and membership, then prove a new call from the old signer reverts.
- Remove runtime secrets, host access, RPC credentials, monitoring allowlist, incident contacts, and documentation after onchain verification.
- Preserve signed audit logs and the final reconciliation; do not delete evidence as “cleanup.”

### Suspected compromise

- Page incident command and immediately stop all keeper schedulers/broadcasters that could share the boundary. Suspected key export/exfiltration always requires onchain pause/revoke; disabling a KMS policy alone is insufficient.
- Use the documented guardian/governance pause for new risk-increasing execution if safe; invoke the release inventory’s exact emergency-revoker authority. If no emergency revoke exists, use the routine timelock path and keep the affected domain paused.
- Revocation prevents new authorized protocol entry calls but **does not cancel an already-mined/enqueued CoreWriter action or an open HyperCore order**. Enumerate and reconcile them separately.
- Inspect signer nonce/pending pool, EVM transactions, Core actions, orders/fills/transfers, configuration changes, and credential access from independent evidence.
- Cancel/unwind only through audited, bounded, reduce-only paths. Never send an arbitrary Core/API action from the compromised key.
- Rotate every credential sharing the failure domain and meet formal resumption criteria before unpause.

## Emergency stop

“Stop” has multiple layers; execute and verify each relevant one:

1. Disable scheduler and signer access on all keeper instances; preserve state and logs.
2. Use the implemented onchain fence/revoke to ensure a partitioned old active cannot cause an authorized transition; a non-exportable signer policy may supplement this when independently verified. If that cannot be proved, keep the protocol’s risk-increasing domain paused and monitor old-address broadcasts.
3. Invoke the smallest onchain pause/exit-only control that prevents new exposure while preserving withdrawals/claims where safe.
4. Revoke compromised keeper authority when applicable.
5. Inventory mined, pending, replaced, and unknown EVM transactions plus enqueued/accepted/rejected Core actions and open/partial orders.
6. Cancel open orders and unwind only as the audited emergency authority permits; observe each Core state before the next action.
7. Reconcile `totalAssets`, EVM/Core balances, positions, transfers, fees, liabilities/claims, supply, and user flows exactly. Optional indexer output is cross-check evidence, not truth.
8. Keep alerts and public status active. Record every command/transaction and approver in UTC.

Resumption requires identified root cause, known transaction/action state, restored key/RPC/monitoring boundaries, corrected and reviewed release/configuration, dry-run/passive agreement, governance-authorized unpause, smallest canary, and written incident-commander/security approval. A guardian or keeper never unpauses unilaterally.

## Operator handoff record

Every shift handoff records current leader/fence epoch, binary/config/deployment/manifest/target hashes, signer/HYPE, last evaluation/action/Core convergence, pending transactions/actions/orders, portfolio drift/margin/caps, active alerts/incidents/proposals, maintenance, and primary/backup acknowledgement. If any outcome is “unknown,” the incoming operator starts in non-broadcasting mode.
