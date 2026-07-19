# CAKE repository threat model

## Executive summary

CAKE's intended design joins value-sensitive ERC-4626 accounting, multi-asset
valuation, stake-weighted allocation decisions, privileged control, off-chain
keepers, and asynchronous HyperEVM-to-HyperCore execution. The highest-risk
themes are incorrect or manipulable share valuation, cross-system execution
that is applied twice or reconciled incorrectly, governance/administrator
capture, and a release process that enables material TVL before code and
operations are independently audited. None of the protocol implementation is
present in the reviewed snapshot, so the rankings below are conditional design
risks and review priorities—not claims that a particular absent contract is
vulnerable. The only evidenced runtime is a static public Next.js worker.

## Scope and assumptions

In scope are all files in this repository snapshot, with detailed review focus
on the intended protocol boundaries recorded in `audit/docs/protocol-adr.md`,
the accounting and invariant specifications, release-gate code, evidence
schemas, findings process, and current public worker. The scope manifest at
`audit/scope/audit-scope.json` pins baseline commit
`1d0ccbbbfed69491e7816c5bfedd25550bdf7bee` and truthfully records that the
protocol audit target, compiler settings, deployments, role holders, and asset
manifest are unavailable.

Out of smart-contract source scope are the present static marketing worker,
audit tooling as protocol runtime, third-party wallets/RPCs/explorers, and the
implementation of HyperEVM, HyperCore, and its system contracts. Their
integration assumptions and operational effects remain in threat scope. Exact
exclusions and rationale are in `audit/scope/audit-scope.json`.

Material assumptions affecting risk ranking:

- The intended production network is HyperEVM mainnet and both the web origin
  and protocol entrypoints will be publicly reachable. Only the web origin is
  currently evidenced (`workers/www-cakeindex/wrangler.jsonc`, keys `routes`
  and `workers_dev`).
- ERC-4626 has one accounting asset; the way CAKE converts a multi-asset basket
  into that unit is unresolved (`audit/docs/accounting.md`, “Symbols and
  units”).
- CoreWriter is treated according to the current official description as a
  versioned write system contract whose actions are processed after the EVM
  block and whose extra delay is action-dependent, not as a synchronous oracle
  or proof of execution. The selected action and asset mappings are unknown. See the
  [CoreWriter specification](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
  and [interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings).
- Multisig, timelock, conservative caps, redundant independently operated keepers,
  monitoring, and withdraw-only recovery are required launch controls, not
  controls shown to exist (`audit/scope/privileged-roles.json` and
  `audit/operations/launch-readiness.json`).
- Until governance supplies an exact definition, any capacity above the
  approved canary cap is “significant TVL” and requires documented professional
  audit completion and approval.
- No release-specific deployment/security questionnaire is present in the
  baseline. The model therefore uses the fail-closed assumptions above rather
  than downgrading missing controls.

Open questions that can materially change priority are: What token and exact
position set define `totalAssets`, and which price-validity/bootstrap/fee rules
apply? Which voting, role, upgrade, delay, and emergency mechanisms are actually
implemented? Which CoreWriter actions and reconciliation proofs are used, and
can users exit without a keeper or valid live market?

## System model

### Primary components

- **Current web worker:** Next.js 16 through OpenNext on Cloudflare, currently
  rendering only static literals (`workers/www-cakeindex/app/page.tsx` and
  `workers/www-cakeindex/open-next.config.ts`).
- **Intended vault/share accounting:** an ERC-4626-compatible boundary for CAKE
  shares and one accounting asset; implementation absent
  (`audit/docs/protocol-adr.md`, “Decision”).
- **Intended valuation and allocation policy:** asset manifest, oracle validity,
  basket value, target constraints, and rounding; implementation and manifest
  absent (`audit/scope/assets.json`).
- **Intended governance:** stake snapshots, ballots, aggregation, finalization,
  and target revisions; exact algorithm and contracts absent
  (`audit/docs/accounting.md`, “Voting arithmetic requirements”).
- **Intended execution/reconciliation path:** authorized keeper/protocol calls
  into CoreWriter followed by independent HyperCore state reconciliation;
  implementation absent (`audit/docs/invariants.md`, `INV-REB-*`).
- **Privileged and operational control plane:** multisig/timelock, keepers,
  monitors, incident response, audit evidence, and launch gate; policies and
  schemas are present, production identities/evidence are not
  (`audit/scope/privileged-roles.json`, `audit/operations/README.md`).
- **Build/release chain:** Bun lockfile and web toolchain are pinned for the
  baseline, while the Solidity build is absent
  (`audit/scope/dependencies.json`).

### Data flows and trust boundaries

- **Internet → web worker:** HTTP requests and static HTML/assets cross the
  Cloudflare edge to the OpenNext worker. The custom domain and disabled
  `workers.dev` route are configured, but repository-visible security headers
  cover only static cache control; there is no auth, user input, wallet, or API
  route in the current authored app (`workers/www-cakeindex/wrangler.jsonc`,
  `workers/www-cakeindex/public/_headers`).
- **User wallet → intended vault/governance:** signed EVM transactions would
  carry deposits, exits, votes, and approvals over a wallet-selected HyperEVM
  RPC. EVM signatures provide caller attribution, not economic input validity;
  runtime parameter bounds, replay domains, slippage, and authorization are
  unavailable and must be enforced by contracts (`audit/docs/invariants.md`).
- **Vault → tokens/valuation sources:** token balances, position data, decimals,
  and prices would cross on-chain contract/system boundaries. The final asset
  manifest must pin identity and validation; no source, freshness, confidence,
  normalization, or fallback control exists in this snapshot
  (`audit/scope/assets.json`).
- **Voters/stake source → governance → target policy:** stake snapshots and
  ballots would become a finalized allocation. Signature/transaction validity
  does not prevent stake reuse, capture, invalid weights, or ineligible assets;
  all voting semantics are unresolved (`audit/docs/accounting.md`).
- **Keeper → protocol → CoreWriter → HyperCore:** a funded keeper would submit a
  signed EVM transaction; protocol code would encode a versioned action; the
  system contract would trigger post-EVM-block HyperCore processing, with extra
  delay for applicable actions; monitors would later read independent state.
  Authentication, action selection, retry,
  idempotency, timeout, and reconciliation code are absent
  (`audit/docs/invariants.md`, `INV-REB-001` through `INV-REB-008`).
- **Multisig/timelock → privileged functions:** configuration, roles, emergency
  modes, upgrades, and limits would cross an administrative boundary. Required
  capabilities are enumerated, but addresses, thresholds, delays, and bypasses
  are absent (`audit/scope/privileged-roles.json`).
- **Repository/build operator → deployment/explorer:** source, compiler input,
  dependencies, bytecode, constructor parameters, transactions, and source
  verification cross the developer-to-mainnet boundary. Only the web lock is
  currently pinned; no contract artifact/deployment exists
  (`audit/scope/dependencies.json`, `audit/scope/deployments.json`).
- **Chain/RPC/keeper telemetry → monitoring/responders:** positions, accounting,
  roles, keeper health, alerts, and incident actions would cross external RPC
  and human response boundaries. Required evidence is specified, but production
  monitors, destinations, drills, and observations are absent
  (`audit/operations/README.md`).

#### Diagram

```mermaid
flowchart LR
  User["Users and voters"] --> Web["Public web worker"]
  User --> Wallet["Wallet and RPC"]
  Wallet --> Vault["CAKE vault and governance"]
  Oracle["Assets and valuation"] --> Vault
  Admin["Multisig and timelock"] --> Vault
  Keeper["Independent keepers"] --> Vault
  Vault --> Writer["CoreWriter system contract"]
  Writer --> Core["HyperCore state"]
  Core --> Monitor["Monitoring and reconciliation"]
  Monitor --> Responders["Incident responders"]
  Build["Build and audit evidence"] --> Deploy["Deployment and verification"]
  Deploy --> Vault
```

## Assets and security objectives

| Asset | Why it matters | Security objective (C/I/A) |
| --- | --- | --- |
| User accounting assets and basket positions | Direct economic backing for CAKE; loss or lock harms holders | I, A |
| CAKE share supply, ownership, and exchange rate | Determines each holder's claim and entry/exit fairness | I, A |
| Valuation inputs and reconciled position state | Drives `totalAssets`, allocations, caps, and incident detection | I, A |
| Voting stake, ballots, and finalized target revisions | Selects economic exposure and must resist replay/capture | I, A |
| Privileged authorities and emergency paths | Can alter code, policy, limits, roles, or operating mode | C, I, A |
| Keeper credentials, balances, and diversity | Authorize/liveness-fund rebalances; correlated failure defeats redundancy | C, I, A |
| Compiler input, dependencies, artifacts, and deployment mapping | Proves reviewed source equals deployed bytecode | I, A |
| Audit reports, findings, retests, approvals, and gate evidence | Prevents launch on stale, incomplete, or fabricated review state | I, A |
| Monitoring history and alert delivery | Enables detection, canary decisions, and incident response | I, A |
| Web-origin transaction intent | A future transactional UI could cause users to sign attacker-chosen calls | I, A |

## Attacker model

### Capabilities

- Submit arbitrary public EVM calls and token transfers, reorder their own
  actions, exploit market volatility/liquidity, and compose with flash liquidity
  when the final protocol permits it.
- Acquire or borrow stake under the final governance rules, coordinate voters,
  submit boundary-value ballots, and observe pending transactions/actions.
- Operate or compromise a keeper, RPC, web dependency, deployment workstation,
  signer, or monitoring channel; cause outages and serve stale/inconsistent RPC
  responses without breaking consensus.
- Manipulate thin markets and any price source whose cost is economically
  feasible; trigger partial fills, delays, rejected actions, and adverse
  ordering across the HyperEVM/HyperCore boundary.
- Supply malformed evidence files to the release gate or pressure operators to
  bypass a failed gate.

### Non-capabilities

- The attacker is not assumed to forge valid signatures of uncompromised users,
  multisig signers, or keepers; compromise and collusion are modeled separately.
- The attacker is not assumed to break HyperBFT/EVM consensus, SHA-256, or a
  correctly implemented timelock/multisig threshold.
- The attacker cannot directly edit a protected release repository or evidence
  store without a developer/operator compromise.
- The model does not assume control over every independent price source,
  keeper, monitor, and signer simultaneously unless the final topology makes
  those supposedly independent controls correlated.

## Entry points and attack surfaces

| Surface | How reached | Trust boundary | Notes | Evidence (repo path / symbol) |
| --- | --- | --- | --- | --- |
| Public web origin | Requests to `cakeindex.com` | Internet → Cloudflare Worker | Static today; transaction/auth surfaces absent | `workers/www-cakeindex/wrangler.jsonc` / `routes`; `app/page.tsx` |
| Vault entry/exit | Signed EVM calls | Wallet/RPC → vault | Intended deposit/mint/withdraw/redeem semantics unresolved | `audit/docs/accounting.md` / “ERC-4626 preview” |
| Direct token transfers/callbacks | ERC-20 calls or nonstandard token behavior | External asset → protocol | Unsupported/donation/rebasing behavior must be modeled | `audit/docs/invariants.md` / `INV-ACC-006`, `INV-ACC-009` |
| Price and position reads | On-chain/external state reads | Asset/market state → valuation | Identity, decimals, staleness, and confidence unavailable | `audit/scope/assets.json` |
| Voting/finalization | Public or delegated governance calls | Voter/stake source → target | Snapshot, quorum, replay, aggregation unresolved | `audit/docs/invariants.md` / `INV-GOV-*` |
| Rebalance submission | Authorized EVM call | Keeper → protocol | Keeper role and bounds unavailable | `audit/docs/invariants.md` / `INV-REB-001`, `INV-REB-002` |
| CoreWriter action | System-contract call and post-EVM processing | HyperEVM → HyperCore | Version/action/asset mapping, action-dependent delay, and reconciliation unavailable | `audit/docs/invariants.md` / `INV-REB-003`–`006` |
| Privileged configuration | Admin/governance transaction | Multisig/timelock → protocol | Actual holders, threshold, delay, bypasses unavailable | `audit/scope/privileged-roles.json` |
| Deployment/upgrade | Build and privileged transaction | Developer/release → chain | No contract artifacts or deployments exist | `audit/scope/deployments.json` |
| Release evidence | Local gate CLI over JSON and artifacts | Operator-controlled files → launch decision | Must reject malformed, stale, unhashed, or path-escaping evidence | `audit/gate/release-evidence.schema.json`; `audit/gate/src` |
| Monitoring and incident action | RPC reads, alerts, responder transactions | External telemetry/humans → safety mode | Production controls and drills unavailable | `audit/operations/README.md` |

## Top abuse paths

1. **Dilute depositors:** manipulate a zero/low-supply exchange rate or donate
   value → victim receives rounded-down shares at a distorted rate → attacker
   redeems a disproportionate claim → user assets are transferred to attacker.
2. **Exploit stale valuation:** move a thin market or wait for a stale/partial
   position read → enter or exit against incorrect `totalAssets` → normalize the
   price/state → remaining holders absorb the deficit.
3. **Capture allocation:** acquire/reuse enough counted stake → finalize an
   ineligible or highly manipulable target because policy bounds are off-chain
   or incomplete → induce protocol trades into attacker-provided liquidity →
   extract slippage and leave concentrated exposure.
4. **Double-apply an external action:** cause a CoreWriter action to be delayed,
   rejected, or only partly observed → keeper retries without an idempotent
   revision/action model → both actions later execute → positions exceed bounds
   and accounting/reconciliation diverges.
5. **Take privileged control:** compromise a signer or exploit an initializer,
   upgrade, role, or timelock bypass → replace code/change assets or limits/exit
   emergency mode → drain or permanently impair withdrawals.
6. **Break withdrawal liveness:** exhaust/censor the only keeper or make required
   valuation/market state unavailable → protocol cannot reconcile or unwind →
   emergency mode also depends on the failed component → holders cannot exit.
7. **Deploy unaudited bytecode:** alter compiler settings, dependency, linked
   library, constructor argument, proxy implementation, or deployment commit →
   verify a different source bundle or present stale audit evidence → users fund
   code the auditor did not assess.
8. **Bypass the launch gate:** mark audit/monitoring/drill evidence complete
   without hash/commit binding or suppress a critical/high finding → enable caps
   above canary levels → latent defects are exposed to significant TVL.
9. **Substitute transaction intent:** compromise the future web supply chain or
   frame/inject into a weakly protected origin → show benign allocation/amount
   while requesting a different wallet transaction → user signs an unintended
   approval or call.

## Threat model table

| Threat ID | Threat source | Prerequisites | Threat action | Impact | Impacted assets | Existing controls (evidence) | Gaps | Recommended mitigations | Detection ideas | Likelihood | Impact severity | Priority |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TM-001 | Depositor, donor, market/oracle manipulator | Entry/exit uses incorrect, manipulable, or ambiguously rounded basket value | Distort exchange rate, bootstrap, decimals, price, liabilities, or rounding and trade against the vault | Insolvency or value transfer among users/attacker | User assets, shares, valuation | Integer reference vectors exist only as implementation-neutral checks (`audit/fixtures/simulator-vectors.json`) | No accounting asset, oracle policy, bootstrap, fee, code, or invariant results | Resolve equations; use conservative validated valuation; virtual-offset/donation defenses as designed; independent ghost accounting; fuzz/invariant/differential tests | Share-price jumps, reconciliation residual, zero-share deposits, abnormal donation/entry sequences | High — complex public economic inputs and no implementation controls | High — can directly drain backing | critical |
| TM-002 | Keeper, searcher, external failure | Cross-system action is asynchronous, ambiguous, retried, or partially executed | Replay, duplicate, reorder, or mis-reconcile CoreWriter actions | Excess positions, loss, stale accounting, stranded funds | Positions, valuation, availability | Proposed stable invariants `INV-REB-003`–`006`; no runtime control | Exact action, idempotency, acknowledgment, retry, and finality logic absent | Canonical version/action encoding; revision and action IDs; reconcile independent state before retry/completion; bounded recovery state machine; fault-injected integration tests | Pending-age, duplicate revision/action, planned-versus-observed delta, repeated retry alerts | Medium — requires timing/failure path but these are expected operational events | High — cross-system misexecution can lose funds | high |
| TM-003 | Voter, borrower, delegate, market manipulator | Voting weight or policy bounds permit capture/replay/invalid targets | Concentrate or reuse stake, manipulate aggregation, or select attacker-favorable assets | Toxic allocation and attacker-favorable execution | Voting state, positions, user assets | Proposed allocation/voting invariants only (`audit/docs/invariants.md`, `INV-ALLOC-*`, `INV-GOV-*`) | Stake source, snapshot, quorum, delegation, aggregation, on-chain constraints absent | Snapshot and domain separation; replay-safe ballots; deterministic aggregation; enforce manifest/concentration/turnover constraints after vote; delay and exit window | Stake-concentration, delegation churn, target delta, quorum-edge, illiquidity alerts | Medium — economic cost depends on unresolved rules | High — can redirect whole-basket exposure | high |
| TM-004 | Compromised/colluding privileged actor | Roles, initialization, upgrade, or emergency path has excessive or immediate authority | Upgrade, change assets/oracles/caps/fees/keepers, or disable exits | Direct drain, permanent lock, governance bypass | All economic and control assets | Required capabilities are enumerated (`audit/scope/privileged-roles.json`) | No contracts, holders, threshold, delay, selector map, or on-chain readback | Least-privilege capability map; independent multisig; nonzero timelock; bounded emergency powers; immutable/verified implementation where possible; role lifecycle tests | Role/implementation/delay/cap change events; signer/threshold drift; unexpected selector calls | Medium — compromise/collusion is plausible over protocol lifetime | High — broad authority can defeat all controls | critical |
| TM-005 | Keeper failure, market outage, malicious asset/platform | Exit requires live valuation, trading, or a single operator | Keep dependency unavailable or protocol in unreconciled state | Withdrawals delayed or impossible; run dynamics | User assets, availability | Runbook/drill requirements and `INV-MODE-003` are documented | Actual exit mode and dependency assumptions absent; no drill | Design a bounded withdraw-only path; avoid single keeper; predefine in-kind/unwind policy; fund redundant operators; execute production-fork withdrawal drills | Withdrawal success/latency, queue age, liquid reserve, keeper heartbeat/funding | Medium — outages and market dislocation are expected eventually | High — users can be trapped during crisis | high |
| TM-006 | Malicious/nonstandard asset or manifest operator | Asset admission lacks behavioral checks or address/index pinning | Exploit decimals, callbacks, fees, rebasing, pause/blacklist, upgrade, or Core/EVM alias mismatch | Misvaluation, reentrancy, frozen or lost funds | Asset backing, valuation, availability | Final manifest fields are required (`audit/scope/assets.json`) | Manifest empty; token behaviors and admission controls absent | Strict admission review and immutable identity mapping; safe transfer/reentrancy controls; decimal/on-chain readback; concentration and per-asset caps; removal drills | Balance deltas versus transfer amounts, token implementation/admin changes, pause/blacklist events | Medium — depends on selected assets | High — one admitted asset can contaminate accounting/exit | high |
| TM-007 | Supply-chain attacker or release operator | Reviewed source is not cryptographically bound to deployed artifact/settings | Change source dependency/compiler/link/constructor/proxy or verification bundle | Audited assurances do not apply to production bytecode | Build artifacts, roles, user assets | Bun lock and baseline hashes pinned; final gate requires artifact hashes (`audit/scope/dependencies.json`, `audit/gate`) | Solidity config/artifacts/deployment absent; web dependency audit has open high | Reproducible clean build; standard JSON compiler capture; bytecode diff; deterministic deploy; explorer verification; independent post-deploy readback; final-commit retest | CI reproducibility mismatch, bytecode/hash/proxy drift, explorer verification failure | Medium — release chains are common attack targets | High — can substitute arbitrary protocol logic | high |
| TM-008 | Web/supply-chain attacker | Future UI becomes transactional without strict origin/resource controls | Inject or replace transaction parameters, approvals, RPC, or displayed state | Users sign unintended approvals/calls; phishing | User intent, approvals, reputation | Current page is static JSX and `workers.dev` is disabled (`app/page.tsx`, `wrangler.jsonc`) | No wallet UI yet; baseline security headers not evidenced (`WEB-001`) | Treat display as untrusted convenience; wallet simulation and human-readable checks; pinned chain/contracts; strict CSP/headers; minimize third parties; independent contract verification UI | CSP reports, bundle/source hash, transaction simulation mismatch, wrong-chain/address telemetry | Low today, medium once wallet flows exist | High for affected signer; protocol-wide only if admin uses UI | high |
| TM-009 | RPC/provider/monitor attacker or correlated outage | Keepers/monitors share infrastructure or accept one observation as truth | Serve stale/inconsistent chain state, hide action failure, or suppress alerts | Unsafe retry, delayed response, false canary health | Positions, monitoring, availability | Redundancy/evidence requirements documented (`audit/operations/README.md`) | Operators, endpoints, independence, alert destinations, SLOs absent | Independent RPC/region/operator paths; block-hash/finality checks; on-chain reconciliation; alert test and dead-man switch; funded runway | Cross-provider divergence, stale block age, missed heartbeat, alert delivery test | Medium — provider outages are routine; malicious corruption harder | Medium to high depending on decision automated from data | high |
| TM-010 | Operator/process bypass or forged evidence | Gate trusts status claims, stale commits, mutable artifacts, or informal approval | Conceal high findings/audit incompletion or enable caps above canary | Significant TVL exposed before professional audit/control readiness | Audit evidence, all production assets | Fail-closed evidence schema/validator and findings policy are present (`audit/gate`, `audit/findings/README.md`) | Production evidence and CI/deploy invocation absent; local operator can choose not to run gate | Make gate mandatory in protected deploy/limit workflows; hash/confine artifacts; exact commit equality; distinct approvals; no high/critical open; on-chain cap guard independent of CI | Gate audit logs, cap-change monitoring, evidence hash/commit mismatch, protected-environment bypass attempts | Medium — process pressure and manual bypass are realistic | High — deliberately removes the final control before material exposure | critical |

Risk is dominated by unresolved implementation choices. TM-001 falls if a
simple, independently tested accounting/valuation model and robust bootstrap are
selected; TM-003 depends heavily on stake source and governance delay; TM-004
depends on actual authority and upgradeability; TM-005 depends on whether exit
can operate without markets/keepers; TM-002 depends on the selected CoreWriter
action and proven reconciliation model.

## Criticality calibration

- **Critical:** credible path to unbounded protocol backing loss, irreversible
  protocol-wide lock, arbitrary privileged control, or bypass of the
  professional-audit/significant-TVL barrier. Examples: share-price
  manipulation that drains backing; upgrade/timelock bypass; forged gate state
  enabling material caps with unresolved high findings.
- **High:** substantial but bounded loss, toxic whole-basket allocation,
  sustained inability to withdraw, or deployment of code not covered by the
  final audit. Examples: duplicate CoreWriter execution; malicious admitted
  asset; multi-keeper correlated outage during unwind.
- **Medium:** limited/correctable accounting discrepancy, targeted denial of
  service, or loss of monitoring/defense-in-depth without a demonstrated fund
  loss path. Examples: one stale RPC rejected by independent quorum; delayed
  noncritical alert; missing browser header on the current static page.
- **Low:** low-impact information exposure or noisy/recoverable operational
  issue requiring unlikely preconditions. Examples: public discovery of
  already-public contract metadata; brief canary telemetry delay with deposits
  still capped; harmless malformed evidence rejected by the gate.

## Focus paths for security review

| Path | Why it matters | Related Threat IDs |
| --- | --- | --- |
| `audit/docs/accounting.md` | Defines units, valuation, conversions, rounding, and unresolved economic semantics | TM-001, TM-005, TM-006 |
| `audit/docs/invariants.md` | Stable safety/liveness properties must map to non-vacuous implementation tests | TM-001–TM-006 |
| `audit/docs/protocol-adr.md` | Maps intended responsibilities and unresolved trust decisions | TM-001–TM-006 |
| `audit/docs/state-diagrams.md` | External execution and emergency transitions are failure-prone | TM-002, TM-005 |
| `audit/docs/test-matrix.md` | Establishes required adversarial, invariant, fork, and operational coverage | TM-001–TM-010 |
| `audit/fixtures` | Independent arithmetic vectors must not silently become an invented ABI/spec | TM-001, TM-003 |
| `audit/gate/src` | Parser, path/hash, commit, severity, approval, cap, and control validation protect launch | TM-007, TM-010 |
| `audit/gate/release-evidence.schema.json` | Defines what production evidence can satisfy the gate | TM-004, TM-005, TM-007, TM-009, TM-010 |
| `audit/findings/register.json` | Every review result and final-commit retest must remain traceable | TM-007, TM-010 |
| `audit/operations` | Canary, monitoring, keeper, incident, withdrawal, and rollback requirements live here | TM-005, TM-009, TM-010 |
| `audit/scope/assets.json` | Missing identity/behavior/value policy currently blocks asset safety analysis | TM-001, TM-006 |
| `audit/scope/privileged-roles.json` | Missing authority topology currently blocks privilege analysis | TM-004 |
| `audit/scope/deployments.json` | Source-to-bytecode/proxy/constructor evidence must be exact | TM-007 |
| `workers/www-cakeindex/app` | Future wallet/data code will create a user-intent boundary | TM-008 |
| `workers/www-cakeindex/wrangler.jsonc` | Production routing, runtime flags, observability, and source-map handling | TM-008, TM-009 |
| `workers/www-cakeindex/public/_headers` | Current browser defenses are incomplete or externally configured | TM-008 |

Coverage check: every discovered current and intended entrypoint appears in the
entrypoint table; every diagram boundary is represented by at least one threat;
runtime, external protocol, operations, and build/release surfaces are separated;
the unavailable clarification response and all material assumptions are explicit.
