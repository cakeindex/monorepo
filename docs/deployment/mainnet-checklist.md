# Mainnet launch checklist

> [!CAUTION]
> **No significant TVL may enter CAKE before an independent professional audit of the exact deployed code and configuration is complete and its launch-blocking findings are resolved.** An audit reduces risk; it does not guarantee safety. No commercial deadline overrides this gate.

Use this checklist for HyperEVM chain ID `999` only after the full [testnet runbook](testnet.md) has passed and soaked under representative failure conditions. The current documentation branch has no protocol implementation, so every ABI-, command-, and parameter-dependent item is blocked until the final artifacts are reconciled.

Each box requires an owner, UTC completion time, immutable evidence link/hash, independent reviewer, and explicit pass. “N/A” requires a written rationale and security approval.

## Release and audit gate

- [ ] The launch commit is frozen, tagged by the release process, clean, and identical to the commit independently built and audited.
- [ ] A qualified, independent smart-contract auditor reviewed the vault, accounting/precompiles, CoreWriter adapter, governance/voting, roles, fee/reward logic, lifecycle/queues, deployment/initialization, upgrades (if any), and relevant keeper assumptions.
- [ ] Every critical/high finding is resolved and retested by the auditor; accepted lower-severity findings have named owners, rationale, compensating controls, and deadlines.
- [ ] The final audit report identifies the exact commit, compiler/settings, scope exclusions, deployment architecture, and configuration assumptions, and is publicly available before material deposits.
- [ ] Internal review, static analysis, unit/fuzz/invariant/fork tests, gas analysis, differential accounting tests, and end-to-end testnet tests pass from a fresh reproducible build.
- [ ] The accounting tests prove every EVM/Core transfer and CoreWriter transition counts value exactly once; no stale/invalid input silently mints, burns, or quotes shares.
- [ ] The access-control tests prove the published [administrative-power inventory](../protocol.md#administrative-powers) is exhaustive, including proxy/beacon admin, implementation owner, timelock roles, multisig modules/guards, and offchain dashboards.
- [ ] A responsible-disclosure policy, security contact, triage owner, and funded bug-bounty decision are published.
- [ ] User-facing risk disclosures explain smart-contract, governance, market/liquidity, leverage/liquidation, oracle, HyperCore/CoreWriter delay, bridge, stablecoin, keeper/liveness, frontend, and regulatory risks without “safe” or guaranteed-return claims.

## Reproducible deployment bundle

- [ ] Two people reproduce creation/runtime bytecode on independent machines from the lockfile and record Node/Bun/Foundry/Solidity versions and all compiler/linker settings.
- [ ] Standard-json compiler input/output, constructor/initializer arguments, libraries, CREATE salts, expected addresses, code hashes, and deployment transaction plan are archived.
- [ ] The versioned deployment configuration and asset manifest are schema-validated, independently reviewed, and content-addressed; frontend, keeper, simulator, monitoring, and governance use the same hashes.
- [ ] The release trust root is explicit: expected digests are anchored onchain or signatures are verified against an offline public key pinned independently of the mutable files/host. A hash or signature stored only beside the artifact it describes is not trusted.
- [ ] The deployment tool fails closed for wrong chain ID, blank/zero addresses, code-hash mismatch, stale manifest, unexpected signer, or unreviewed parameter.
- [ ] A second operator rehearses the exact hardware/keystore/multisig flow on testnet. No plaintext private key appears in shell history, CI, `.env`, logs, or chat.
- [ ] Every post-deployment read and smoke-test expectation is written before broadcast, including the abort point for each step.

## Network and CoreWriter activation gate

- [ ] Primary and independent fallback RPCs both report chain ID `999`, agree on recent state/code, and meet measured latency/rate requirements.
- [ ] CoreWriter at `0x3333333333333333333333333333333333333333` has the expected target-network bytecode.
- [ ] Every required read precompile and CoreWriter action ID is confirmed against current official documentation, bytecode behavior, and an action-specific mainnet canary with negligible value.
- [ ] The release does not rely on a stale blanket statement about CoreWriter availability. Hyperliquid documentation has evolved; current target-network evidence and the canary are the gate.
- [ ] The exact protocol contract that calls CoreWriter (vault or audited strategy/executor/adapter) is pinned by address/code hash and activated as a HyperCore account in an earlier observed block. Its CAKE-backing balances are enumerated/included in `totalAssets`, treasury/unrelated balances are excluded, intended Core balances are verified, and the one-time activation fee is accounted for.
- [ ] The deployer’s big/small-block setting is correct before each transaction and restored to the intended default afterward.
- [ ] At least two functioning EVM explorers and the official [Core explorer](https://app.hyperliquid.xyz/explorer) are available, or an approved independent evidence path is operational.
- [ ] Monitoring handles official-RPC limitations (including bounded log ranges, rate limits, and no default historical state) without treating an indexer as accounting authority.

## Governance, multisig, and timelock

- [ ] All strategic administration belongs to an audited multisig controlled through a timelock; no deployer or single EOA retains admin, owner, proxy-admin, or implementation-owner power.
- [ ] Signers are organizationally/geographically diverse, hardware-backed, individually verified, and subject to documented replacement and compromise procedures.
- [ ] Multisig owner list, threshold, chain, address, modules, guards, fallback handler, nonce, and transaction service assumptions are independently verified. No unreviewed module can bypass the threshold.
- [ ] Timelock address, minimum delay, proposers, executors, cancellers, open-role semantics, and predecessor/salt use match the audited record.
- [ ] Grant, revoke, parameter change, pause, unpause, cancel, signer rotation, and (if applicable) upgrade paths were rehearsed end-to-end with the intended delays.
- [ ] Guardian authority is narrower than governance: immediate containment only, with no unpause, upgrade, arbitrary call/recipient, target increase, or role-admin power.
- [ ] Keeper authority can advance only a finalized target/version through bounded calls and cannot select arbitrary assets, calldata, leverage, targets, recipients, fees, roles, pauses, rescue, or upgrades.
- [ ] The deployer’s temporary roles are revoked and verified from two RPCs after initialization.
- [ ] Every privileged change emits a monitored event; monitoring also detects direct storage/admin changes possible through proxies or multisig modules.

## Conservative launch configuration

- [ ] The initial aggregate deposit/TVL cap is a small canary fraction of the amount covered by audit/testing and can only rise through a separately reviewed, delayed proposal.
- [ ] Per-user/per-transaction caps, minimums, cooldowns, withdrawal/liquidity reserves, and rate limits prevent one action from consuming the launch envelope.
- [ ] Every new market starts with zero target and zero increase capacity until its canary passes; exit-only always remains available for an existing position.
- [ ] Per-market concentration, order-size, slippage, liquidity, dust, and stale-price caps are materially below audited hard maxima and validated against current order books.
- [ ] Gross/net exposure, leverage, collateral, margin headroom, and liquidation-distance limits are conservative under stress. Launch at unlevered/lowest-risk settings unless the exact leveraged mode is audited and explicitly approved.
- [ ] Fee and reward rates/recipients/caps match the audited math and public disclosure. Unimplemented mechanisms are zero; no temporary uncapped or deployer-set reward remains.
- [ ] Voting quorum, snapshot/lock, epoch, aggregation/rounding, target bounds, no-vote behavior, activation delay, and versioning match tests and public documentation.
- [ ] Sponsor policy, if enabled, restricts chain, contract, selector, receiver/value, rate, user, and daily spend server-side. Start disabled if any control or alert is unproven.
- [ ] The launch cap increase schedule has objective soak criteria: time, deposits/redemptions, vote epochs, completed/rejected/partial plans, accounting drift, incidents, and monitoring coverage—not a calendar date alone.

## Asset and USDC verification

- [ ] The ERC-4626 asset’s EVM address, code/proxy/implementation, issuer, `symbol`, `decimals`, transfer behavior, and Core link/gateway are verified independently.
- [ ] The team has not confused the HyperCore metadata gateway/link address with the ERC-20 accepted by the vault; current gateway `token()` resolution is checked where that ABI applies.
- [ ] Core token indexes/token IDs, spot asset IDs, perp IDs/dex names, EVM addresses, decimals/scales, tick/lot rules, and quote assets are target-network values, not copied from testnet.
- [ ] Each market passes the complete [asset-governance admission process](../governance/asset-governance.md), including identity, oracle, liquidity, margin, halt/delisting, and exit analysis.
- [ ] Manifest source responses and onchain code/metadata evidence are archived with the reviewed hash. A ticker or frontend name is never the identity.
- [ ] Stablecoin depeg, market halt, oracle divergence, illiquidity, and failed Core/EVM-transfer scenarios remain inside the launch caps and have tested exit/containment paths.

## Contract and source verification

- [ ] Every deployed contract has the expected nonzero runtime code hash at the signed address before it receives authority or funds.
- [ ] Proxy, implementation, beacon (if any), admin, initialization state, storage slots, and upgrade authorization are each independently verified.
- [ ] Source for every contract is verified against the standard-json build on a chain-999-capable explorer; constructor arguments, libraries, optimizer/via-IR/EVM settings, and metadata match.
- [ ] The verified source is compared to local runtime bytecode; an explorer “similar match” alone is not accepted.
- [ ] Deployment/initialization/role transactions, addresses, code hashes, manifest/config hashes, and audit report are published in a signed mainnet deployment record.
- [ ] Frontend and public documentation display the same chain, vault/share, governance, USDC, timelock, and explorer addresses. A user can independently verify them.
- [ ] Explorer verification is described as transparency, not an audit or correctness proof.

## Keeper redundancy and operations

- [ ] Keeper A and Keeper B meet the [eligibility criteria](../operations/keeper.md#eligibility), use separate keys/hosts/operators/failure domains, and are funded with conservative HYPE alert buffers.
- [ ] Only one instance can cause an authorized transition for a plan. A concrete audited fence—an onchain leadership epoch/role, or verifiable disable-before-enable policy for a non-exportable signer—is implemented and tested; a process/database lease or exportable keystore policy is not accepted. Onchain fencing only makes stale calls revert, so old-address broadcasts/nonces and denial-of-service gas behavior are monitored. Passive instances compute/compare the same deterministic plan.
- [ ] Both instances pin chain, deployment, code, manifest, target version, and state; simulate every call; enforce onchain bounds; and never mark an EVM receipt as Core completion.
- [ ] Idempotency correlates plan → EVM transaction → CoreWriter enqueue → Core acceptance/rejection → order/fills/cancels → resulting balances. Restart and RPC failover cannot duplicate exposure.
- [ ] Role grant, canary, planned removal, emergency revoke, key rotation, host loss, low-gas, stale-state, partial-fill, rejected-action, and already-enqueued-action procedures were rehearsed.
- [ ] A safe manual execution path exists but cannot bypass the same onchain limits, four-eyes approval, simulation, and reconciliation.
- [ ] No keeper signer is also a multisig/timelock/guardian/deployer signer unless the documented threat model explicitly accepts and mitigates that overlap.

## Monitoring and alerts

- [ ] Independent sources monitor HyperEVM head/RPC disagreement, reorg/error rates, contract code changes, privileged events, timelock proposals, multisig changes, and frontend deployment health.
- [ ] Protocol monitoring covers `totalAssets`, supply/price-per-share changes, share conversion/preview anomalies, EVM/Core balances, transfers, liabilities/claims, accrued fees/rewards, and unexplained accounting drift.
- [ ] Portfolio monitoring covers target version, actual-vs-target drift, gross/net exposure, leverage, margin/liquidation distance, price/oracle freshness/divergence, funding/borrow costs, liquidity/slippage, open orders, partial fills, and cap proximity.
- [ ] Keeper monitoring covers last healthy evaluation/action/convergence, plan mismatch, enqueue-to-Core latency, rejections/reverts, duplicate attempts, signer nonce, RPC lag, HYPE balance, process health, and active/passive disagreement.
- [ ] User-flow monitoring covers deposit/mint/withdraw/redeem/request/claim success and latency, pause domains, cap utilization, Privy/network failures, sponsor spend/denials, and explorer/indexer lag.
- [ ] Alert thresholds derive from audited/configured bounds; warning pages before a hard cap and critical pages before funds are endangered.
- [ ] Every critical alert pages a 24/7 primary and backup through two channels, includes chain/address/plan/transaction evidence and a runbook link, and was tested from production routing.
- [ ] Dashboards cannot hide “no data” as healthy. Alert delivery, clock sync, log retention, metrics retention, backup/restore, and evidence access were tested.

## Incident command and contacts

Do not commit personal emails, phone numbers, secrets, or signing schedules. Maintain a restricted, backed-up incident directory available even if the company identity provider, Cloudflare, or primary chat is unavailable.

- [ ] The private directory has a named primary and backup for incident commander, smart-contract/security lead, multisig coordinator, timelock operator, guardian, keeper A, keeper B, RPC/indexer, frontend/Cloudflare, Privy/sponsor, communications, legal/compliance, and audit liaison.
- [ ] Each entry includes two tested contact channels, timezone/on-call window, authority limits, and escalation timeout; departing personnel are removed promptly.
- [ ] External escalation paths for Hyperliquid, RPC/explorer/indexer, Cloudflare, Privy, stablecoin/bridge counterparties, and the auditor are verified from official sources and protected against impersonation.
- [ ] Severity definitions and decision authority for pause, keeper revoke, cancel/unwind, frontend read-only mode, user notice, law-enforcement/regulatory contact, and resumption are approved.
- [ ] A tabletop exercise covers compromised keeper, compromised admin signer, accounting mismatch, CoreWriter rejection/partial fill, oracle/market failure, stablecoin depeg, RPC split, frontend compromise, and unavailable signer.
- [ ] The incident log template captures UTC chronology, observations vs hypotheses, commands/transactions and approvers, balances/positions/claims, notifications, evidence preservation, and resumption criteria.
- [ ] Public status and security-contact channels are ready; communications never ask users for keys, seed phrases, or unverified transfers.

## Canary launch and go/no-go

- [ ] A formal change freeze covers code, compiler, deployment config, manifests, roles, caps, fee/reward settings, frontend addresses, keeper version, and sponsor policy from final review through canary.
- [ ] Deploy inactive, verify code/source/configuration, activate the declared CoreWriter-calling protocol contract on Core, hand off roles, and remove the deployer before opening the smallest user flow.
- [ ] Use a minimal internal canary deposit and smallest-valid bounded CoreWriter action; observe enqueue, Core acceptance/rejection, fill/cancel, accounting, withdrawal, and all alerts.
- [ ] Run a complete vote-to-target-to-rebalance cycle and an emergency pause/reconciliation rehearsal at canary TVL.
- [ ] Keep caps unchanged for the preapproved soak window. Any unexplained drift, alert failure, role mismatch, verifier mismatch, keeper disagreement, or user-funds incident resets the window.
- [ ] Security, engineering, operations, governance/multisig, product/risk, and independent release reviewer sign the immutable go/no-go record.
- [ ] The final decision is **NO-GO** unless every required item above passes, the audit gate remains satisfied, private incident contacts respond, and no unresolved material risk or stale assumption exists.

## Post-launch

- [ ] Monitor continuously through at least the first complete voting/rebalance/redemption cycles with primary and backup on call.
- [ ] Reconcile onchain assets, Core equity, liabilities, supply, fees/rewards, and target drift on a scheduled basis independent of the keeper.
- [ ] Review privileged proposals, signer/keeper access, RPC/indexer/sponsor vendors, alert tests, contact directory, and backups on a fixed cadence.
- [ ] Raise caps or leverage only through a new simulation, risk review, timelocked proposal, public notice, canary, and soak gate. Never bundle a cap increase with unrelated changes.
- [ ] Any code, accounting, admin-surface, market-adapter, upgrade, or material parameter change receives review/audit proportional to risk and repeats the affected checklist sections.
