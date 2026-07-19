# Protocol and accounting

> [!CAUTION] A professional audit of the exact deployed commit and configuration is mandatory before
> significant TVL. This document is a review aid, not an audit report or a claim that the current
> repository contains deployed protocol code.

## Status and conformance rule

This documentation branch contains no Solidity ABI, fee configuration, voting implementation, keeper
reward implementation, or lifecycle tests. Consequently:

- “Required” below is the minimum integration contract for the blocked protocol work.
- A concrete rate, delay, role name, function selector, rounding rule, or upgrade power is not
  active merely because it is discussed here.
- The final release must replace each integration gate with evidence from an exact ABI, test,
  deployment record, or onchain read. If implementation and documentation differ, deployment stops
  until one is corrected and reviewed.
- The deployed contracts are the enforcement authority. A frontend, indexer, keeper, or this prose
  cannot create a power or relax a bound.

## Units and terms

| Symbol | Meaning                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `U`    | One base unit of the ERC-4626 asset (USDC; normally 6 decimals, verified from the selected token contract).                     |
| `Q`    | One base unit of `CAKE`, using the share token’s deployed decimals.                                                             |
| `BPS`  | `10_000`. `10_000 bps = 100%`.                                                                                                  |
| `A`    | `totalAssets()` in `U` at the named accounting snapshot, with fee liabilities treated exactly as the deployed policy specifies. |
| `S`    | `totalSupply()` in `Q` at the same state snapshot as `A`.                                                                       |
| `w_v`  | Eligible stake weight of voter `v`, in the staking contract’s base units at the declared snapshot.                              |
| target | Desired portfolio exposure. A target is not a guaranteed fill, executed exposure, redemption price, or leverage outcome.        |
| cap    | A hard onchain upper bound. Governance and a keeper cannot exceed it.                                                           |

All cross-unit multiplication must use full-width arithmetic and an explicit rounding direction.
Never use JavaScript floating point, display strings, or an offchain indexer to decide onchain
accounting.

## `totalAssets()`

### Required equation

At one coherent valuation snapshot, the accounting identity is:

```text
A = floor_U(V_evm + E_core + T_inflight - L)
```

where:

- `V_evm` is the gross USDC-equivalent value of every supported asset in the deployment record’s
  enumerated CAKE-backing account set on HyperEVM, including idle USDC. It excludes user
  balances/allowances, treasury, fee-recipient, admin and unrelated protocol accounts, unsupported
  accidental tokens, and value the vault cannot control for shareholders. If the implementation
  proves it can hold only USDC on EVM, this term reduces to that USDC balance; otherwise each
  supported holding needs a manifest identity and approved valuation.
- `E_core` is the USDC-denominated account equity in the deployment record’s enumerated CAKE-backing
  Core account set, taken before the separate `L` term. It includes applicable quote balance, marked
  spot inventory, collateral, realized/unrealized PnL, funding and borrow/lend effects, and
  already-charged trading fees exactly as the chosen Core accounting source defines them. A
  protocol-owned but non-backing Core account is excluded.
- `T_inflight` is a proven CAKE-backing transfer claim already debited from its source but included
  by neither `V_evm` nor `E_core`. It is zero whenever either authoritative ledger includes the
  value, and it is removed if the backing account set no longer has an enforceable claim. A plan,
  approval, EVM receipt, CoreWriter log, open order, or queued order notional is not independently
  an asset.
- `L` is a shareholder-external obligation measured against those gross components and not already
  reflected in them—for example, a finalized withdrawal claim or accrued fee payable in assets. A
  liability already reflected in Core net equity or already paid must not be subtracted again.
- `floor_U` converts only once, at the end, to the ERC-4626 asset’s base units. Intermediate
  calculations retain sufficient precision.

A permissible expansion is:

```text
E_core = C_core + sum(value_spot_i) + E_perp_and_lending
```

but only when those components are disjoint. `E_perp_and_lending` is **net account equity**, not
perp notional. If a HyperCore read already reports combined account value including quote collateral
or spot value, those balances cannot be added again.

### Snapshot and failure rules

1. Onchain accounting reads the documented HyperCore read precompiles. Optional RPC/indexer data is
   monitoring evidence, not an accounting input.
2. Read-precompile values reflect Core state when the EVM block is constructed. They are a snapshot
   and do not guarantee the price or result of a later write.
3. For reproducible offchain review, record the L1/Core block number returned by the audited
   precompile at the pinned EVM block and preserve archive/node evidence. The default RPC’s
   latest-only state cannot replay an arbitrary old snapshot.
4. Each market identity, token/size decimals, price scale, and accepted price source comes from the
   versioned asset manifest and is checked against the target network.
5. Open orders remain represented by the balances/positions they reserve. Do not add order notional.
   A partial fill changes value only when the authoritative balances/positions reflect it.
6. A proven EVM→Core or Core→EVM transfer moves from source value to `T_inflight` to destination
   value; it must be in exactly one term throughout the audited lifecycle. The implementation tests
   every transition, failure/loss case, and same-block ordering.
7. Invalid market input, failed precompile, stale/invalid price, negative equity, overflow, or
   inconsistent snapshot fails closed according to the audited contract policy. Returning zero or a
   cached offchain number is not an acceptable fallback.
8. `totalAssets()` is a valuation, not a promise that all value is immediately liquid.
   `maxWithdraw`/`maxRedeem` and previews must reflect the implemented liquidity lifecycle.

### Reviewer reconciliation table

Before deployment, the contract owner must publish a table mapping every term above to the exact
function/precompile, return field, scale, freshness rule, revert behavior, and tests. This branch
cannot supply that table because no valuation implementation exists. The table and a
state-transition test proving no double count are launch gates.

## ERC-4626 share math

For `A > 0` and `S > 0`, the no-fee ideal conversions are:

```text
shares(assets) = floor(assets * S / A)
assets(shares) = floor(shares * A / S)
pricePerShare  = A / S
```

`deposit` and `redeem` favor the vault through downward rounding; the exact `previewMint` and
`previewWithdraw` upward-rounding behavior must conform to
[ERC-4626](https://eips.ethereum.org/EIPS/eip-4626). The final implementation must document its
empty-vault initial rate, decimals offset/virtual shares, donation/inflation-attack defense, minimum
deposit, and treatment of accrued fees before conversion. None is guessed here.

Worked no-fee example, expressed in whole-token units for readability: if `A = 1,250,000 USDC` and
`S = 1,000,000 CAKE`, the displayed price per share is `1.25 USDC/CAKE`; a `125 USDC` deposit
ideally receives `100 CAKE` before integer rounding and any disclosed fee.

## Fee and reward math

There is no implemented fee schedule in this branch. No management, performance, deposit,
withdrawal, voting, or keeper reward should be advertised until its rate and mechanism are proven
from the final contracts. The following arithmetic is the required language for reviewing any
mechanism that does land.

### Percentage amount

For a base `x` and rate `r_bps`:

```text
amount = R(x * r_bps / BPS)
```

`R` is the contract’s named rounding direction. A release record must state the base, rate,
recipient, accrual trigger/cadence, cap, rounding direction, who can change it, maximum change,
delay, and emitted event. “Up to N%” without those fields is incomplete.

If a management fee uses simple annual accrual, its candidate asset claim is:

```text
f = R(A_fee_base * annualFeeBps * elapsedSeconds / (BPS * 365 days))
```

The implementation must cap `elapsedSeconds` or define missed-accrual behavior and must state
whether `A_fee_base` is before or after PnL, deposits, withdrawals, and other fees. Compounding or a
different year basis is a different formula and must replace this one. No performance fee exists
unless the implementation also specifies realized/unrealized profit, loss carry-forward, high-water
mark, reset behavior, and rounding.

### Asset claim paid by minting shares

If an already-computed fee or reward claim `f` in asset units is paid by minting shares while assets
remain in the vault, let `A_gross` be gross backing assets before allocating the current claim and
`S_pre` be supply at the same pre-mint snapshot. The current `f` must not already be subtracted in
`L`. The real-number dilution solution and safe integer implementation are:

```text
feeShares = ceil(f * S_pre / (A_gross - f)),
            with S_pre > 0 and 0 <= f < A_gross
```

In real-number arithmetic the unrounded solution satisfies
`feeShares / (S_pre + feeShares) * A_gross = f`; rounding up produces the minimum whole
share-base-unit amount whose post-mint claim is at least `f`. Using `f * S_pre / A_gross`
understates the recipient’s post-mint claim. If `f` was already recognized in `L` or netted from
reported `A`, settlement must atomically clear that liability and reconstruct the same gross basis;
applying the denominator subtraction to the already-net amount would double count the fee. If assets
are transferred out instead, this formula does not apply; the direct transfer reduces backing and
the contract accounts for it once.

Example: with `A_gross = 1,000,000 USDC`, `S_pre = 1,000,000 CAKE`, and `f = 100 USDC`, the
unrounded solution is approximately `100.010001 CAKE`; the implementation mints the next share base
unit so the resulting claim is at least `100 USDC`. The example explains the formula; it does not
set a CAKE fee.

### Keeper reimbursement/reward

If the implementation rewards a successful keeper action, the auditable shape is:

```text
reimbursableCost = min(convertToUSDC(eligibleGas), gasReimbursementCap)
rewardAssets     = min(fixedReward + reimbursableCost, perActionRewardCap)
rewardShares     = ceil(rewardAssets * S_pre / (A_gross - rewardAssets)),
                   with S_pre > 0 and 0 <= rewardAssets < A_gross
```

`A_gross` and `S_pre` are again one pre-reward-mint snapshot, and the current reward claim is not
already in `L`; otherwise settlement must clear/reconstruct the basis as described above. The share
amount rounds up. The final contract must define eligible success state (enqueue, Core acceptance,
fill, or convergence), the HYPE/USDC price source and freshness, which gas is eligible,
failure/duplicate behavior, per-action and epoch caps, and funding source. A keeper must not be able
to create profitable no-op loops. If those controls are absent, set rewards to zero and document
that operators fund gas externally.

### Voting participation reward

If a fixed epoch pool `R_epoch` is distributed pro rata to eligible participation weight:

```text
voterReward_v = floor(R_epoch * w_v / W_reward)
```

`W_reward` is the sum of weights in the contract’s explicitly defined reward-eligible participant
set; it is not automatically total snapshot stake or all ballot weight. Residual dust remains where
the contract specifies; it is never awarded by offchain discretion. Eligibility,
anti-sybil/stake-lock policy, claim deadline, forfeiture, pool source, and cap must be explicit. If
the final contracts have no voting reward, this subsection is non-operative and the UI must show
zero—not an estimate.

## Stake-weighted voting model

The minimum deterministic model assumed by the operations guides is:

1. An epoch identifies a snapshot and a versioned set of vote-eligible active markets.
2. Voter `v` has eligible stake `w_v` at that snapshot. Let `W_eligible` be all eligible snapshot
   stake. The implementation must prevent transferred/borrowed stake from being counted twice and
   define whether stake remains locked through finalization/execution.
3. A valid ballot is a non-negative, long-only vector `b[v,i]` in bps over eligible markets with
   `sum_i b[v,i] = BPS`. Let `P` be the set of valid ballots actually cast and
   `W_cast = sum_(v in P) w_v`. Quorum is evaluated from `W_cast` versus `W_eligible` using the
   contract’s exact threshold and rounding.
4. For `W_cast > 0`, each raw target is:

   ```text
   rawTarget_i = sum_(v in P)(w_v * b[v,i]) / W_cast
   ```

5. Integer rounding uses one published deterministic rule (for example, largest remainder with a
   stable market-ID tie-break) so final targets sum to exactly `BPS`. Frontends reproduce, but do
   not choose, the residual assignment.
6. If quorum is unmet or `W_cast = 0`, the previous accepted target remains active. No keeper or
   admin invents a replacement ballot.
7. A market that becomes exit-only receives no positive new target. Its removed weight is handled by
   the contract’s published deterministic rule; it is not silently reassigned by the keeper.
8. The aggregate must pass per-market min/max target, gross exposure, leverage, concentration,
   liquidity, and other onchain bounds. Each layer holds at most 2 active (nonzero target) assets,
   selected per epoch by crowd conviction ranking with ties broken by the lower asset id; the asset
   registry rejects any vector that exceeds this cap. The contract must specify whether an invalid
   result is rejected or projected by a deterministic algorithm. Silent clipping is forbidden.
9. A finalized target receives a unique version/hash and activation time. Timelock and keeper
   reference that version; execution against a superseded version reverts.

This is an integration assumption, not a claim about an absent voting contract. V1 assumes only
non-negative, long-only allocation ballots; `leverageBps` is separate timelocked risk configuration
and is not voter-aggregated. If a later release makes leverage votable or adds short targets, it
must define a separate weighted denominator, rounding, bounds, quorum/no-vote behavior, accounting,
and audit rather than reuse allocation arithmetic implicitly. The final documentation must replace
this section with the exact snapshot source, quorum, epoch schedule, delegation/lock behavior,
aggregation/rounding, target bounds, tie/no-vote behavior, finalization event, and tests. Stake
weighting reduces neither governance capture risk nor the need for conservative caps.

## Target and leverage model

The required convention is explicit and independent:

```text
targetExposure_i = NAV_assets * targetBps_i / BPS * leverageBps_i / BPS
grossExposureBps = sum_i(targetBps_i * leverageBps_i / BPS)
```

`NAV_assets` is total CAKE backing at the plan snapshot in asset units (normally the same snapshot’s
`A`, or an explicitly scaled higher-precision equivalent), not price per share. For V1,
`targetBps_i` is non-negative and long-only, and `leverageBps_i` is a separate timelocked risk
parameter. `10_000 leverageBps = 1.0x`. A target is the voter-selected intent; a maximum
exposure/leverage cap is a governance risk ceiling. Raising a target within an existing cap and
raising leverage/the cap itself are different proposals and delays. Spot-only markets remain at 1.0x
unless an audited mechanism explicitly supports otherwise. Perp exposure additionally obeys margin,
liquidation-distance, funding, oracle, and reduce-only constraints. Short or hedge targets require
an explicit audited extension.

## Asynchronous flows

### CoreWriter lifecycle

```text
governance target
    -> deterministic keeper plan
    -> HyperEVM transaction mined
    -> CoreWriter event enqueued
    -> HyperCore accepts or rejects action
    -> order opens / fills / partially fills / expires or cancels
    -> balances and positions observed
    -> accounting reconciled
    -> next bounded leg or completed plan
```

An EVM receipt proves only that the EVM call succeeded and the writer event was emitted. It does not
prove Core acceptance or a fill. Retries use a plan ID and deterministic client order ID or
equivalent onchain guard; revoking a keeper does not cancel an action already enqueued. Operators
inspect both the EVM transaction and Core result.

CoreWriter processes an action for its immediate calling contract (`msg.sender`). The final
ABI/deployment must identify that **Core account contract**—the vault itself or an audited
strategy/executor/adapter—and state whether it belongs to the enumerated CAKE-backing account set.
Only its backing equity enters `totalAssets`; treasury/unrelated balances do not. The caller address
must already be an activated HyperCore account. An EVM→Core transfer in the same block is too late
to initialize it for a CoreWriter action; activation and the first action occur in separate,
observed blocks.

### Deposit/mint lifecycle

The minimum expected flow is
`user authorization -> USDC transfer -> fee accrual/conversion snapshot -> share mint -> idle USDC -> later portfolio convergence`.
Investment after mint is asynchronous and must not retroactively change the shares minted. A sponsor
may pay gas but cannot change the receiver, amount, minimum shares, or contract.

**Integration gate:** the absent contracts must state whether `deposit`/`mint` are synchronous
ERC-4626 calls and what happens while valuation is unavailable or a rebalance is pending. No
frontend may display success before the EVM receipt and resulting share balance are confirmed.

### Withdraw/redeem lifecycle

If enough liquid USDC is available, a synchronous implementation may burn shares and transfer assets
atomically. If portfolio unwinding is required, the implementation must choose and test exactly one
public model:

- bound `maxWithdraw`/`maxRedeem` to immediately available liquidity and revert larger synchronous
  calls; or
- expose an explicit request/claim state machine and identify the standard, if any, that it
  implements.

Documentation must name claim ownership/transferability, pricing snapshot, cancellation, expiry,
queue priority, partial fulfillment, reserved liabilities in `totalAssets`, and pause behavior.
Calling a request/claim flow “ERC-4626 synchronous withdrawal” is incorrect.

### Vote-to-execution lifecycle

`stake snapshot -> ballot -> epoch close -> deterministic aggregate -> validation -> target version finalized -> required delay -> keeper simulation -> bounded CoreWriter legs -> reconciliation`.
Emergency exit-only status can reduce risk before a normal epoch completes, but cannot authorize
increased exposure or redirect assets.

## Administrative powers

There are no contracts in this branch, so there are currently zero implemented protocol roles or
admin selectors to inventory. The following table is the **maximum permitted logical administration
surface** for the integrated design. A capability absent from the audited implementation is `N/A`;
any implemented privileged selector not mapped here is a launch blocker.

| Logical capability                                                                                   | Permitted authority                                                                                          | Required control                                                                                      | Forbidden effect                                                                                 |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Grant/revoke strategic roles; transfer role administration                                           | Mainnet multisig through timelock                                                                            | Delayed, evented, two-step acceptance where supported                                                 | EOA sole admin; self-escalation by keeper/guardian                                               |
| Grant/revoke keeper                                                                                  | Routine: timelocked governance; emergency revoke: only a separately audited narrow authority, if implemented | Final release selects one exact path per case; verify address/operator, canary, event and post-check  | Keeper granting itself/another keeper; an unspecified “fast” bypass                              |
| Activate initial deployment                                                                          | Timelocked governance after all checks                                                                       | One-way or tightly constrained; starts with conservative caps                                         | Activating before Core account, roles, manifests, source, and smoke tests are verified           |
| Pause risk-increasing deposits/mints/rebalances                                                      | Guardian and/or timelock                                                                                     | Immediate, evented, exact pause-domain visibility                                                     | Moving funds, changing targets, or treating pause as cancellation of queued Core actions         |
| Pause withdrawals/redemptions                                                                        | Final ABI must select a dedicated guardian or timelock path only if the audited lifecycle requires it        | Incident-only, separately scoped, paged, shortest possible duration                                   | Using a blanket pause to conceal insolvency; confiscating claims                                 |
| Unpause                                                                                              | Timelocked governance                                                                                        | Root cause and reconciliation complete; delayed                                                       | Guardian or keeper unilateral unpause                                                            |
| Admit, activate, planned exit-only, or disable a market                                              | Timelocked governance                                                                                        | Manifest hash, risk review, add-at-zero, exit-only before disable                                     | Ticker-only identity; disabling the ability to reduce an existing position                       |
| Emergency active→exit-only transition                                                                | Narrow guardian only if explicitly implemented/audited; otherwise timelock                                   | One-way risk reduction, event/page, no target redistribution, later governance review                 | Reactivation, increased exposure, arbitrary replacement allocation                               |
| Set target eligibility and finalize voted target                                                     | Voting contract / deterministic finalizer                                                                    | Epoch/version rules and hard caps                                                                     | Admin/keeper substituting an arbitrary portfolio                                                 |
| Change voting quorum, epoch, snapshot/lock, aggregation/rounding, target bounds, or activation delay | Timelocked governance only where parameterized; otherwise immutable                                          | Audited bounds, no retroactive/live-epoch rewrite, simulation and event                               | Reweighting a completed vote; bypassing snapshot or timelock                                     |
| Change deposit/TVL, per-user/per-transaction, withdrawal-liquidity, or flow-rate caps                | Timelocked governance; immediate reductions only through a separately audited risk-reducing path             | Audited maxima, delayed increases, event and frontend/monitor updates                                 | Guardian/keeper increase; exceeding immutable ceiling                                            |
| Change exposure, leverage, slippage, liquidity, cooldown, dust, or valuation bounds                  | Timelocked governance                                                                                        | Per-parameter maxima; simulation; delayed                                                             | Bypassing immutable hard ceilings or applying an unannounced immediate increase                  |
| Change approved valuation source/market mapping or stale/divergence policy                           | Timelocked governance, if mutable; otherwise code upgrade                                                    | Manifest/code binding, audit/review, delayed, state/accounting reconciliation                         | Keeper-selected or silent offchain fallback price                                                |
| Change Core account contract, strategy/executor, or CoreWriter adapter                               | Timelocked governance only if explicitly mutable; otherwise audited upgrade/redeployment                     | Audit exact topology, activate new account, migrate/reconcile every ledger term, retire old authority | Redirecting value, omitting old/new equity, or overlapping double count                          |
| Set fee/reward rate, cap, recipient, or accrual policy                                               | Timelocked governance                                                                                        | Maximum rates, delay, exact math, event; accrue old state first                                       | Retroactive rate change; uncapped mint; keeper-controlled recipient                              |
| Emergency cancel/unwind                                                                              | Guardian only if implemented, otherwise governance                                                           | Reduce-only, enumerated CAKE-backing destination, caps, reconcile each action                         | Increasing exposure; arbitrary CoreWriter payload; arbitrary recipient                           |
| Rescue unsupported tokens accidentally sent to the EVM contract                                      | Timelocked governance                                                                                        | Token allow/deny list and event                                                                       | Rescuing ERC-4626 asset, CAKE backing, registered position assets, or withdrawal reserves        |
| Upgrade implementation                                                                               | Timelock only, **if** proxy-based                                                                            | Audit exact upgrade, storage/layout checks, public notice, rehearsal                                  | Undocumented upgradeability, instant upgrade, storage corruption, changing proxy admin by keeper |
| Change treasury/fee recipient                                                                        | Timelock only                                                                                                | Nonzero/code checks, delayed two-step handoff where possible                                          | Redirecting principal or pending withdrawals                                                     |

The release owner must produce an ABI-derived inventory with, for every privileged function: exact
signature and selector, contract/address/code hash, authorized role, role administrator, current
holders, delay, parameter bounds, event, affected user flow, and recovery path. Access-control and
invariant tests must prove the table complete. Proxy admin, implementation owner, timelock
proposer/executor/canceller, multisig modules/guards, and Privy/sponsor dashboards are included even
when they live outside the vault ABI.

### Intended separation of duties

- **Voters/stakers:** express allocation intent within the eligible set and risk envelope; no
  arbitrary execution.
- **Keeper:** advances a finalized version through bounded calls; no target, cap, recipient, role,
  fee, pause, upgrade, or rescue power.
- **Guardian:** contains immediate risk through the smallest disclosed pause/exit-only surface;
  cannot unpause, upgrade, redirect funds, or increase exposure.
- **Timelock:** enforces review delay for strategic changes and unpause.
- **Multisig signers:** diverse, hardware-backed humans with tested recovery; no single deployer key
  remains privileged.
- **Frontend/Cloudflare/Privy/indexer/sponsor operators:** no onchain administration merely by
  controlling offchain services.

## Core invariants for reviewers

1. `totalAssets()` counts controlled value exactly once across every EVM/Core transition.
2. Share conversions and every fee/reward have explicit units, bases, caps, and rounding.
3. A keeper cannot choose a market, target, leverage, recipient, or arbitrary payload outside an
   accepted plan.
4. Final targets sum deterministically and remain within onchain hard caps.
5. Exit-only always permits risk reduction; disabled assets cannot gain exposure.
6. CoreWriter enqueue, acceptance, fill, and reconciliation are distinct states with idempotent
   recovery.
7. An invalid/stale valuation cannot mint, burn, or quote shares using a silent fallback.
8. No privileged selector, proxy/module, dashboard credential, or emergency path is omitted from the
   release inventory.
9. Mainnet configuration cannot be selected accidentally from testnet defaults; every signer checks
   chain ID and deployment hash.
10. Significant TVL remains prohibited until independent audit findings are resolved against the
    exact release.
