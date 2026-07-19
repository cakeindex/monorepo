# CAKE Rebalance Keeper Runbook

## Purpose and safety boundary

This runbook covers operation of the CAKE rebalance keeper in dry-run, testnet,
and mainnet environments. The keeper is untrusted automation: it discovers work
from canonical chain state and advances only transitions already authorized by
the deployed rebalance contracts. It must never originate a price, target
allocation, rebalance plan, order quantity, or risk decision.

An EVM transaction receipt proves only that an EVM call executed. It does not by
itself prove that an asynchronous CoreWriter action was accepted or applied by
HyperCore. The keeper must verify the resulting HyperCore state and the
contract's accounting state before it advances to a dependent phase.

The exact contract names, selectors, events, role identifiers, phase names, and
HyperCore read interface are supplied by the audited contract artifacts and the
signed deployment manifest. This document uses the following semantic terms so
it does not guess those interfaces:

- **controller**: the deployed contract or contracts that expose the rebalance
  state machine and authorize keeper transitions;
- **epoch**: the on-chain rebalance interval and its on-chain identifier;
- **plan**: the on-chain, governance-authorized instructions for an epoch;
- **phase**: one idempotent state-machine transition permitted by current chain
  state;
- **CoreWriter action**: an EVM-side request whose result is applied
  asynchronously by HyperCore;
- **verification predicate**: the audited, phase-specific condition over
  HyperCore and controller state that proves the prior action completed;
- **journal**: durable keeper records for transaction intent, nonce, hash,
  receipt, verification result, and retry state.

The issue #15 implementation isolates its temporary version-1 contract boundary
in `scripts/keeper/src/chain/abi.ts`. Before any deployment, reconcile that file
with the audited artifact from the blocking contract work. In particular,
`keeperStatus`, `advanceRebalance`, `verifyCoreState`, `coreWriterAccount`, the
phase/action numbers, and interface version 1 are integration assumptions, not
already-deployed facts.

The chain adapter relies on these verified HyperEVM facts:

- mainnet/testnet chain IDs are 999/998 and HYPE is the 18-decimal gas token;
- CoreWriter is `0x3333333333333333333333333333333333333333`;
- a successful CoreWriter EVM call only enqueues an action; order actions are
  delayed for a few seconds and may later be rejected by HyperCore;
- the contract that immediately calls CoreWriter is the HyperCore identity and
  must already be activated there; the keeper EOA must not call CoreWriter;
- read-precompile values match HyperCore state when the EVM block is built.
- fast blocks have a 2,000,000 gas limit; this release rejects keepers routed to
  big blocks and uses `eth_gasPrice` as the next fast-block base-fee check.

Primary references are the official Hyperliquid documentation for
[HyperEVM networks](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm),
[CoreWriter and read precompiles](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore),
[interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings),
and [account activation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee).

If the audited artifacts do not define a phase's authorization condition,
expiry behavior, gas ceiling, and post-action verification predicate, that
phase is not ready for production automation. Do not fill the gap with an
operator interpretation.

## Responsibilities and access

Use separate identities and access paths for these duties:

| Duty | Responsibility | Must not do |
| --- | --- | --- |
| Keeper process | Read state, simulate, submit an authorized phase, reconcile receipts and HyperCore state | Set prices or allocations; hold governance authority |
| Operator | Deploy and monitor the process, triage alerts, execute an approved manual transaction | Change a plan or bypass a contract guard |
| Key custodian | Provision, rotate, disable, and audit the keeper signing key | Operate governance with the keeper key |
| Governance / security council | Grant or revoke roles and use protocol pause or recovery powers defined by the contracts | Share its signer with the keeper host |
| Incident commander | Coordinate evidence, decisions, communications, and recovery | Improvise an unreviewed state transition |

Production changes and manual transactions require two people: one prepares
and reads back the exact chain, destination, selector, decoded arguments,
nonce, value, gas limit, and expected postcondition; the other independently
verifies and approves them.

## Key custody and rotation

### Custody standard

1. Use a dedicated keeper signer. It must not be a deployer, treasury,
   governance, or user-facing key.
2. Keep signing material in an HSM, MPC service, or KMS-backed signer that
   supports the required HyperEVM transaction format. Do not put a mnemonic or
   raw private key in a repository, image, shell history, `.env` file, process
   argument, CI output, or observability system.
   The included minimal signer adapter uses either `KEEPER_PRIVATE_KEY_FILE` or
   `KEEPER_PRIVATE_KEY`; for production, use the file option on a process-owned,
   mode-`0600`, read-only secret mount on a dedicated hardened host. Environment
   key input is for isolated testnet operation. A remote signer integration must
   still return signed raw bytes so the journal can durably record them before
   broadcast; do not replace that crash-safety boundary with `sendTransaction`.
3. Restrict the signer policy to the approved chain ID, deployment-manifest
   destinations, permitted function selectors, transaction value policy, and
   per-phase gas ceilings. If the custody system cannot enforce all of these,
   enforce them in an independently reviewed transaction policy layer and
   monitor violations.
4. Grant only the contract role required to advance the state machine. The key
   needs no authority to create plans, change allocations, set prices, upgrade
   contracts, withdraw assets, or pause/unpause the protocol.
5. Hold only the approved HYPE operating balance on the signer. The low-balance
   alert threshold must leave enough time for a controlled top-up, and the
   critical threshold must include the worst-case gas for all transactions
   needed to reach the next safe stopping point plus a reorg/replacement
   reserve.
6. Restrict signer and journal administration with separate credentials,
   short-lived access, MFA, least privilege, and audit logs. Synchronize host
   time from authenticated sources.
7. Never log signer responses, authorization headers, raw signed transactions,
   seed material, secret-bearing RPC URLs, or unredacted provider errors.

### Planned rotation

1. Announce a maintenance window and stop admission of new keeper work. Let an
   already-broadcast transaction settle and complete its HyperCore verification,
   and do not continue a planned rotation while the old journal has an active
   record.
2. Provision a new signer under the custody standard. Record its public address
   and custody policy in the change request; do not copy old key material.
3. Have the authorized governance process grant the minimum keeper role to the
   new address. The exact role-change call comes from the audited governance
   interface, not from this runbook.
4. Fund the new signer with the approved HYPE operating balance.
5. Archive the reconciled old journal as read-only evidence. Configure a new,
   empty, private journal path for the new signer; journal identity binding
   intentionally forbids reusing the old signer's database.
6. Against the intended environment, validate chain identity, controller
   addresses/code hashes, signer address, role, pause state, gas balance, and
   journal access. Run dry-run discovery and simulation without signing.
7. Start one keeper instance with transaction submission disabled and confirm
   that its discovered epoch and phase match an independent chain read. Then
   enable submission under the normal change approval.
8. After at least one authorized phase is submitted and independently verified,
   revoke the old address's keeper role. Confirm revocation on chain.
9. Disable and destroy the old custody key according to the custody provider's
   procedure, revoke its service credentials, and retain only public audit
   evidence. Update the deployment manifest/configuration approval and alert
   routing.

Do not revoke the old role while its transaction is pending unless incident
response requires immediate containment. First determine how the contract
handles a transaction that was signed before revocation but mined afterward.

### Suspected compromise

Stop the keeper and page the incident commander and key custodian immediately.
From an uncompromised governance path, revoke the keeper role and invoke only
the pause or containment mechanism explicitly defined by the audited contracts.
Do not use the suspect host to perform containment. Preserve journal, signer,
host, RPC, and transaction logs; rotate service credentials; identify all
nonces and transactions attributable to the signer; and reconcile each against
chain and HyperCore state before recovery. Follow the disaster recovery and
rotation procedures below with a new signer.

## Deployment and configuration validation

### Approved inputs

Every environment needs a reviewed, versioned deployment manifest containing:

- mode (`dry-run`, `testnet`, or `mainnet`) and expected chain identity;
- at least one trusted RPC endpoint and a separately administered fallback;
- a recent, approved checkpoint block hash for detecting a wrong network;
- every contract and canonical precompile address the keeper may read or call;
- expected runtime code hashes and confirmation that the version-1 controller
  and vault are direct, immutable, non-proxy deployments;
- the keeper public address and expected on-chain role;
- the allowed phase calls, transaction value policy, and gas ceiling per phase;
- the phase-specific receipt finality and HyperCore verification predicates;
- epoch windows, stale-plan rules, risk-stop behavior, and alert thresholds;
- retry limits/backoff bounds, pending-transaction timeouts, and replacement
  policy;
- minimum and critical HYPE balances;
- durable journal identity and observability destinations;
- a random host/boot-local `HOST_INSTANCE_ID`, stored outside journal backups
  and never reused on a replacement host even if its hostname is reused.

Store secrets separately. Pin the keeper release by source revision, dependency
lockfile, build artifact digest, and configuration-manifest digest. A config
change is a production change even when code is unchanged.

### Startup checks (fail closed)

Before discovery, and again before enabling submission, the process must prove:

1. The configured mode was selected explicitly. Mainnet must not be inferred
   merely because an RPC reports a mainnet chain ID.
2. RPC chain ID and the configured checkpoint block hash match the manifest.
   The latest block is recent enough for the environment's freshness bound.
3. Every configured address is well formed and matches the manifest. Deployed
   controller and vault contracts have the expected runtime identity. Live
   mainnet configuration pins both runtime code hashes. Canonical precompiles are
   validated by the chain-specific rule in the manifest; absence of ordinary
   EVM bytecode is not sufficient evidence that a precompile is missing.
4. The version-1 adapter observes zero EIP-1967 implementation and beacon slots
   for both controller and vault. It does not support proxies or metamorphic
   deployments. Any proxy, runtime code-hash change, or contract replacement is
   a stop condition requiring a separately reviewed adapter/deployment.
5. The custody service reports the expected public address and will sign only
   for the expected chain and call policy. No signing challenge is performed in
   dry-run mode.
6. The signer currently holds the required keeper role. Read this from the
   canonical contract, not from a deployment log.
7. Controller pause/risk state, current epoch, plan status, phase, and deadlines
   can be read consistently. Mainnet should compare critical reads through two
   independently administered RPC paths before its first submission.
8. The signer HYPE balance is above the configured minimum and there is no
   unexplained nonce gap or unknown pending transaction.
9. The journal is writable in a process-owned `0700` directory and contains no
   unresolved intent that conflicts with current chain state. Its durable
   binding exactly matches chain ID, controller and runtime hash, vault,
   CoreWriter and CoreWriter account, interface version, and signer. Never
   reuse it across a deployment or key rotation. Its process lock belongs to
   the configured host/boot identity; hostname equality never authorizes
   takeover.
10. Metrics, structured logs, and paging delivery pass a synthetic health check.

Any mismatch disables submission and raises a configuration/integrity alert.
Changing the RPC endpoint must rerun chain, checkpoint, address, code, head,
role, nonce, and state checks.

### Mode behavior

| Mode | Signing and broadcast | Required use |
| --- | --- | --- |
| Dry-run | Prohibited by construction; read and simulate only | Every release/config change and incident diagnosis |
| Testnet | Permitted only on the manifest's testnet chain and addresses | Exercise complete epochs, retries, restarts, delayed verification, and signer rotation |
| Mainnet | Permitted only after explicit mainnet enablement and all startup checks | Single active submitter; reviewed release and manifest |

### Commands in this release

Install and verify from the repository root:

```bash
bun install
cd scripts/keeper
bun run typecheck
bun test
```

Run one non-signing cycle after populating `.env` from `.env.example`:

```bash
cd scripts/keeper
bun --env-file=.env run src/main.ts --once
```

Run continuously with `bun --env-file=.env run start`. `NETWORK` selects
`testnet` or `mainnet`; `DRY_RUN=true` disables signing by construction and
rejects key input. Live mainnet requires the exact `MAINNET_LIVE_ACK` value in
`.env.example`, pinned controller/vault runtime hashes, an approved
`EXPECTED_CHECKPOINT_BLOCK`/`EXPECTED_CHECKPOINT_HASH` pair, and a protected key
file. The SQLite journal path is `JOURNAL_PATH`; its private parent directory and
process lease prevent other local users or two processes sharing that journal
from reading signed bytes or allocating the signer nonce. The
signer itself is exclusive to this journal: the default Hyperliquid RPC
guarantees only the latest account nonce, so external signer use or journal loss
requires manual nonce reconciliation before submission.
Metrics default to `/metrics`, with `/healthz` and `/readyz` on the configured
host and port. Do not expose these listeners publicly without authenticated
network controls. Readiness stays false until a full discovery and safety cycle
has completed; deployment-code validation alone is not readiness.

Dry-run output must identify the state block, epoch, phase, intended destination,
decoded call, value, estimated gas, configured cap, and expected postcondition.
It must not output signing material or a secret-bearing endpoint.

## Normal operation

### Invariants

- Chain state, not wall-clock schedule or journal state, determines whether an
  epoch is due and which phase is legal.
- The journal helps prevent duplicate submission but is never authoritative for
  protocol state.
- Only one instance may allocate nonces and submit transactions for a signer at
  a time. Standby instances may read and alert.
- A successful simulation is required immediately before submission, but is not
  a guarantee of execution. A successful receipt is required, but is not proof
  of a completed CoreWriter action.
- Never advance while the controller is paused, a risk/drawdown stop is active,
  the plan is stale or expired, the signer lacks its role, critical accounting
  reads fail, or the prior verification predicate is unsatisfied.
- A gas limit is bounded by the approved per-phase ceiling. If estimate plus the
  configured safety margin exceeds that ceiling, stop and alert; do not raise
  the cap ad hoc.

### Per-epoch loop

1. Acquire the submitter lease and reconcile journaled intents, signer nonce,
   receipts, current controller state, and HyperCore state. If an RPC failure
   made a prior broadcast ambiguous, resolve that ambiguity before creating a
   new intent.
2. Read a coherent state snapshot at an identified block. Discover due epochs
   solely from the controller's on-chain state and timing rules.
3. For each due epoch, validate its plan identifier, authorization, validity
   window, current phase, pause/risk state, and prior-phase postcondition. If
   more than one epoch is due, follow the ordering enforced by the controller;
   do not assume they may run concurrently.
4. Derive the exact next permitted call from the audited adapter. Create a
   duplicate-protection key from chain, deployment, epoch, on-chain state
   version/plan identity, and phase. Do not allocate a nonce or sign yet.
5. Simulate the exact sender, destination, calldata, value, and relevant block
   context. Classify a deterministic revert as a state/configuration failure,
   not a transient RPC failure. Confirm the gas estimate plus configured margin
   is no greater than the phase ceiling and the HYPE reserve remains sufficient.
6. Re-read the phase and safety guards if the head changed materially during
   preparation. Sign locally, then atomically persist the exact raw bytes,
   assigned nonce, deterministic hash, and transaction bounds before any
   broadcast. Broadcast those bytes and process no other intent until this one
   is reconciled.
7. Wait for the configured receipt confirmation/finality rule. Record receipt
   status, latency, and gas used. On revert, reconcile current state and alert;
   never assume that blindly increasing gas fixes a revert.
8. For a synchronous phase, evaluate the contract postcondition. For a
   CoreWriter phase, poll the canonical HyperCore read path and controller state
   until the phase's verification predicate is true or its deadline is reached.
   Log native order/action outcomes without inventing success from balance
   movements alone.
9. Reconcile partial fills and other nonterminal outcomes as described below.
   Submit a follow-up only when current on-chain state explicitly permits that
   exact transition.
10. After the terminal phase, verify final accounting and epoch completion from
    the controller. Mark the journal entry complete and release the epoch.

### Retry, replacement, and crash recovery

Use exponential backoff with bounded random jitter for transient read,
simulation transport, broadcast transport, and verification-read failures.
Reset a retry sequence only after a successful operation or a material state
change. Alert at the configured repeated-failure threshold and stop at the
retry/deadline bound.

Do not retry deterministic reverts, invalid plans, permission loss, pause/risk
trips, code/config mismatches, or failed accounting invariants. These require
reconciliation or operator action.

If broadcast returns an error after the signed transaction may have reached an
RPC, treat the result as ambiguous. Query the account nonce, known transaction
hash, receipts, controller state, and provider transaction lookup before any
resubmission. The included keeper may resubmit only the exact journaled raw
bytes, after it revalidates current state, safety guards, worst-case HYPE
reserve, exact simulation, chain ID, signer, destination, value, calldata, gas,
and fee cap. It does not automatically create a fee replacement. An underpriced
or pruned transaction that cannot be reconciled is a manual incident; never use
a new nonce merely because a provider stopped reporting the old hash.

After a restart, the keeper must first replay unresolved journal records and
compare them with chain and HyperCore state. It must handle all of these cases:

- receipt and verification complete: record completion without resubmitting;
- receipt successful but HyperCore action pending: resume verification only;
- transaction pending: continue receipt monitoring; any approved same-nonce fee
  replacement is a manual, two-person incident procedure outside this keeper;
- transaction absent but signer nonce consumed: locate and classify the nonce
  before proceeding;
- transaction dropped and nonce still unused: re-simulate against current state
  before an approved same-intent resubmission;
- chain state already advanced by another actor: verify the resulting state and
  mark the local intent superseded, without submitting;
- receipt removed by a reorg: return the intent to reconciliation and do not
  advance until the canonical receipt and postcondition are restored.

## Observability and alerting

### Structured logs

Emit one JSON object per event. Use stable event and failure-reason codes. Include
when applicable:

- timestamp, release/config digest, environment, chain ID, deployment identity,
  RPC provider identifier, and observed block number/hash;
- epoch, plan identity, phase, state version, attempt, duplicate-protection key,
  and event name;
- signer public address, nonce, transaction hash, receipt status, confirmations,
  gas estimate/limit/used, and fee paid;
- CoreWriter action/order identity as exposed by the canonical interface, native
  outcome, filled/remaining quantities if exposed, and verification status;
- simulation, receipt, CoreWriter, and end-to-end latencies;
- pause/risk state, plan validity, role status, HYPE balance band, and accounting
  read status;
- sanitized failure code, retry classification, and next action.

Epoch and transaction hashes belong in logs/traces, not high-cardinality metric
labels. Redact raw calldata when its operational value does not justify exposure,
and always redact keys, signatures, raw signed transactions, cookies, bearer
tokens, secret-bearing URLs, custody responses, and provider error fields that
may echo credentials.

### Metrics

Dashboards must show, per environment and deployment:

- last successful chain read and last completed epoch;
- current epoch/phase and time remaining in its valid window;
- phase attempts, successes, deterministic failures, transient failures, and
  retry delay;
- simulations, pending transaction age, receipt latency, verification latency,
  and end-to-end epoch latency;
- gas estimated, capped, and used, plus signer HYPE balance;
- CoreWriter actions by native outcome and partial-fill count;
- accounting-read failures/staleness, pause/risk state, and role health;
- journal backlog, unresolved ambiguous broadcasts, and submitter lease health.

### Required alerts

Threshold values are deployment policy and must be present in the approved
manifest. Mainnet submission must not start with a required threshold unset.

| Alert | Condition | First response |
| --- | --- | --- |
| Missed rebalance window | Due epoch has not completed by its early-warning threshold, or crosses its on-chain deadline | Page operator; stop new dependent phases; follow missed-window playbook |
| Repeated failures | Same epoch/phase exceeds its retry or failure threshold | Page operator; classify transient versus deterministic; preserve last simulation |
| Drawdown/risk trip | Canonical risk state enters a stop/tripped mode | Immediate page; disable submissions; do not override or unpause |
| Low gas | Signer balance crosses warning threshold | Arrange approved top-up and validate source/destination |
| Critical gas | Balance cannot fund the next safe sequence plus reserve | Disable submissions; page operator and custodian |
| Accounting read failure | Consecutive failures or stale/inconsistent accounting state exceed threshold | Disable advancement; compare independent RPCs; page operator |
| Delayed CoreWriter action | Receipt succeeded but verification predicate remains false past warning bound | Continue reads only; inspect native outcome; do not duplicate request |
| Role loss | Canonical role check fails | Disable signing; determine intended rotation/revocation versus incident |
| Unexpected pause | Pause mode differs from approved operational state | Disable signing; page governance contact; do not unpause |
| Stale/expired plan | Due plan is no longer valid before terminal completion | Stop the epoch; follow contract-defined expiry/recovery path only |
| Unknown nonce/transaction | Signer nonce cannot be reconciled to the journal and approved transactions | Freeze signer submissions and investigate possible competing process or compromise |
| Code/config drift | Chain, checkpoint, address, implementation, code hash, or manifest digest mismatch | Fail closed and page release/security owner |

Alert messages contain environment, deployment, epoch, phase, observed block,
transaction hash if any, sanitized reason, deadline, and a link to this runbook.
They never contain secrets.

## Incident and manual-intervention playbooks

For every intervention: assign an incident identifier and commander, stop new
submissions, retain the journal and logs, record the last known-good block, read
state through independent RPC paths, enumerate signer nonces and pending hashes,
and write down the expected safe postcondition before acting.

### Paused mode or risk/drawdown trip

1. Determine the exact canonical pause/risk state and the block at which it
   changed. Treat an accounting read failure as unsafe, not as "unpaused."
2. Disable all keeper submission while continuing read-only monitoring.
3. Reconcile transactions already broadcast. A pending transaction may still
   mine; evaluate its effect under the contract's pause semantics.
4. Notify the authorized governance/security contact. The keeper operator must
   not unpause or bypass a risk guard.
5. Resume only after the authorized process restores operation, the reason is
   documented, all startup checks pass, and a dry-run shows the expected next
   phase.

### Role loss

1. Disable signing and determine whether revocation was an approved rotation,
   an operator error, a contract change, or a security event.
2. Reconcile pending transactions and verify the role directly on chain.
3. If unexpected, treat it as an access-control incident. Do not repeatedly
   submit transactions that will revert.
4. Restore access only through the authorized governance process. Rerun startup
   checks and dry-run before resuming.

### Low or insufficient HYPE gas

1. Stop before the configured critical reserve is consumed. Account for pending
   transaction and replacement costs.
2. Independently verify chain, signer address, current balance, and approved
   top-up amount. Transfer from the designated operating-gas source under its
   treasury policy; never expose the keeper key to a faucet or browser wallet.
3. Wait for the funding receipt/finality rule and re-read the native balance.
4. Investigate unexpectedly rapid depletion using transaction hashes, gas used,
   fee data, and unknown nonces before resuming.

### Stale or expired plan / missed window

1. Stop submitting phases for the affected epoch. Do not locally extend a
   deadline, rebuild a plan, substitute a price, or carry quantities into a new
   epoch.
2. Determine current plan identity, expiry state, phase, partial outcomes,
   pending transactions, HyperCore orders/actions, and accounting state.
3. Follow only the audited contract's explicit expiry, cancellation, or recovery
   transition if current state permits it. If that transition requires a
   different role, escalate to its owner.
4. Governance decides whether and how a later plan is created. The keeper
   resumes discovery from new on-chain state; it does not synthesize the plan.

### RPC failure or inconsistent reads

1. Stop submission when freshness or consistency bounds are exceeded. A cached
   state is not sufficient to sign.
2. Compare chain ID, approved checkpoint, latest finalized block, controller
   state, signer nonce, and known transaction receipts on the fallback RPC.
3. Before using a new endpoint, add it through the configuration-change process
   and rerun all startup checks. Do not paste secret-bearing URLs into logs or
   tickets.
4. If providers disagree, remain read-only until the canonical chain is clear.
   Reconcile reorged receipts before advancing.

### Delayed CoreWriter action

1. Acknowledge the EVM receipt but leave the phase pending. Continue canonical
   HyperCore and controller reads with backoff.
2. Record the native action/order identity and outcome exactly as exposed. Check
   whether it is pending, partially effective, terminally rejected/expired, or
   simply not yet visible; do not collapse these into a generic failure.
3. Do not repeat the CoreWriter request merely because its latency exceeded the
   usual value. A duplicate is allowed only if on-chain state and the audited
   adapter explicitly make the transition reissuable and duplicate-safe.
4. At the warning bound, alert. At the on-chain deadline, stop and follow the
   stale/expired plan procedure.

### Partial fills

1. Record each native order outcome and the filled and remaining amounts
   reported by the canonical interface. Preserve native units and rounding.
2. Confirm that controller accounting recognizes the same outcome. Do not infer
   a fill from an RPC quote, a local price, or one balance delta.
3. If an order remains live, continue verification until the plan's explicit
   deadline or contract-defined next condition. Do not submit another order for
   the apparent remainder.
4. If the order is terminal but incomplete, use only the next transition exposed
   by current controller state (for example, a contract-defined settle,
   cancellation, or expiry path). The runbook does not assume which transition
   exists.
5. Before epoch completion, require the terminal accounting predicate. Alert and
   stop if HyperCore and controller accounting disagree.

### Revert or repeated deterministic failure

Capture the simulation block, decoded call, sanitized revert data, current
phase, plan validity, role, pause/risk state, gas estimate/cap, and relevant code
identities. Re-simulate only after a material state or configuration change.
Never change allocations, deadlines, value, arguments, or gas policy to "see if
it works." Escalate an unexplained invariant or accounting failure to contract
engineering and security.

### Pending, dropped, replaced, or reorged transaction

Freeze new nonces for the signer. Reconcile the intent, raw transaction identity
without logging the signed payload, nonce, provider observations, receipt, and
current state across independent RPCs. The automated keeper only rebroadcasts
identical bytes. Use any approved same-nonce fee replacement only through the
manual, two-person procedure and only for the identical semantic call. After a
reorg, require a canonical receipt and re-evaluate all state and HyperCore
postconditions; a formerly
observed completion is not sufficient.

### Manual transaction

Manual submission is a last-resort way to send a transition already permitted
by the contracts; it is not permission to invent a recovery API.

1. Stop the automated submitter and complete the incident snapshot.
2. Build the transaction from the pinned ABI, manifest, and a fresh canonical
   state snapshot. Record the intended verification predicate.
3. Simulate the exact sender, chain, destination, calldata, value, nonce, and gas
   limit. Enforce the same call allowlist and gas ceiling as the keeper.
4. Have a second operator independently decode and compare every field, confirm
   signer role/balance, and approve the action through the change system.
5. Submit once using the custody service. Record the public transaction hash in
   the incident record, not the keeper SQLite journal (this release has no safe
   manual-import command). Wait for receipt finality and then the HyperCore and
   accounting verification predicates.
6. Keep the automated keeper stopped while an asynchronous manual action is not
   yet reflected in canonical controller state. Once state has advanced or the
   contract exposes the next safe recovery action, restart in dry-run mode and
   independently confirm its discovery. Enable submission only after complete
   reconciliation.

## Disaster recovery

### Recoverable records

Continuously back up, with access controls and integrity protection:

- approved release and configuration/deployment manifest digests;
- public contract artifacts, ABI versions, code hashes, and checkpoint history;
- journal entries, including intents, nonces, transaction hashes, receipts,
  verification results, and retry history;
- structured logs, alert history, access audits, and incident records;
- signer public identity and custody policy metadata, never private key material.

Document site-specific recovery-time and recovery-point objectives and test them
on testnet. Recovery must not depend on mutable files from the failed host.

### Host or journal loss

1. Fence the old host and revoke its service credentials. Ensure it cannot
   resume as a second submitter.
2. Provision a pinned release on a hardened replacement host and restore the
   approved manifest and journal backup. Generate a new host-local
   `HOST_INSTANCE_ID`; do not restore the failed host's identity value. Keep
   signing disabled.
   Make the failed host unable to reach both the signer and restored journal.
   After two people verify that fencing, set
   `FENCED_LOCK_TAKEOVER_ACK=I_HAVE_FENCED_THE_PREVIOUS_KEEPER_HOST` and use
   `--fenced-lock-takeover` for the first recovery start. Never use this option
   merely because a remote host is slow or unreachable.
3. Treat chain and HyperCore state as authoritative. Enumerate the signer nonce,
   known and unknown pending transactions, recent receipts, current epoch/phase,
   pause/risk state, plan validity, and accounting state.
4. Reconstruct missing journal entries from public transaction evidence. Do not
   blindly replay backed-up intents.
5. Run startup checks and dry-run. Confirm the proposed next action with an
   independent read, then enable exactly one submitter.

### Signer compromise or loss

For compromise, follow immediate containment under **Suspected compromise**.
For an unavailable but not suspected signer, stop submission and reconcile its
pending nonces before deciding to rotate. Provision a new key rather than
restoring raw key material to a general-purpose host. Grant the new role and
revoke the old role through governance, then use the planned rotation validation
and dry-run sequence.

### Extended RPC, HyperCore, or chain incident

Remain read-only while canonical state or finality is uncertain. Preserve
pending intent and transaction evidence. Do not switch networks, substitute an
off-chain market data source, assume a CoreWriter action failed, or advance from
an old snapshot. Once service returns, reconcile from a mutually agreed
canonical block through every receipt, native action outcome, and accounting
transition before enabling submission.

### Contract upgrade or deployment replacement

An upgrade/code-hash or address change is a new deployment identity. Stop the
old keeper, reconcile its pending transactions, obtain audited artifacts and a
new approved manifest, confirm the replacement remains a direct immutable
deployment supported by the adapter, and use a new journal without deleting
historical records. Exercise the release on testnet and complete dry-run plus
startup checks. Never let an old process continue merely because a selector
still decodes.

### Recovery exercise

At a scheduled cadence, test on testnet: abrupt process termination after
broadcast, journal restoration, ambiguous RPC broadcast, same-nonce
reconciliation, EVM receipt followed by delayed CoreWriter action, partial fill,
role revocation, pause/risk trip, low gas, stale plan, reorged receipt, and signer
rotation. Record actual recovery time and remediate deviations from policy.

## Safe shutdown and restart

### Planned shutdown

1. Disable admission of new epochs/phases while leaving receipt and HyperCore
   reconciliation running.
2. If a transaction is in preparation but not signed, cancel its intent and
   confirm the nonce was not allocated. If signed or broadcast may have
   occurred, treat it as pending/ambiguous and preserve the journal entry.
3. Wait, when the maintenance window permits, for broadcast transactions to
   reach receipt finality and for CoreWriter verification to reach a terminal or
   explicitly pending state. Do not submit a dependent phase.
4. Flush and integrity-check the journal and logs. Record chain head, controller
   state, epoch/phase, plan deadline, signer nonce/balance, pending hashes, native
   action identities/outcomes, and accounting status.
5. Release the submitter lease, stop the process, and verify that supervisors
   cannot automatically restart it. Keep alerts active for pending actions and
   missed windows.
6. For decommissioning, revoke host/service credentials and, if the signer is no
   longer used, rotate/revoke its on-chain role and custody key through the
   approved procedures.

Stopping the keeper does not pause the protocol and may cause a missed window.
If a protocol pause is required, it must be an explicit, separately authorized
governance/security action.

### Emergency stop

Fence all submitter instances and disable custody authorization immediately.
Preserve disks/journals and keep a clean read-only observer if safe. Assume the
last broadcast result is ambiguous until nonce, transaction, receipt, controller,
and HyperCore state prove otherwise. Then enter the applicable incident
playbook.

### Restart authorization

Before restarting submission, require an incident/change record, a single
designated submitter, all startup checks, full pending-intent reconciliation,
fresh dry-run simulation, successful observability tests, and operator approval.
For a security incident, risk trip, unexpected pause, code drift, accounting
mismatch, or signer compromise, also require the designated security/governance
owner's clearance.

## Production readiness and shift checklist

Before the first mainnet run:

- audited contract artifacts and phase verification predicates are pinned;
- release, manifest, signer policy, gas ceilings, and alert thresholds are
  approved;
- dry-run and testnet full-epoch evidence is attached to the change;
- retry and crash-recovery tests have passed for the release;
- key rotation, host recovery, delayed CoreWriter action, partial fill, pause,
  stale plan, role loss, low gas, and accounting-failure exercises succeeded;
- dashboards, paging, fallback RPC, journal backup, and on-call contacts are
  tested;
- exactly one submitter is enabled and its signer nonce is reconciled.

At shift handoff, record the current epoch/phase, deadline, pending transactions
and CoreWriter actions, signer balance/nonce, active alerts, recent failures,
approved changes, and the named incident commander for any open incident.
