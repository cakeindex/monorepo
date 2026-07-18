# Fee and reward accounting

`FeeAndRewardAccounting` is an abstract accounting extension for the CAKE ERC4626
vault. It intentionally contains no portfolio valuation, ERC20 share implementation,
rebalance authorization, or governance role implementation. Those integration points
belong to issues #2, #6, and #7 and are listed below.

## Management fee: AUM-equivalent share dilution

The management rate starts at, and can never exceed, 3 basis points per 365-day year.
No portfolio asset is sold or transferred to pay it. The recipient receives newly
minted CAKE shares.

For one accounting interval:

- `S` is total CAKE supply immediately before accrual.
- `A` is share-backing AUM immediately before accrual. It excludes every reserved
  reward token.
- `t` is seconds since `lastManagementFeeTimestamp`.
- `r` is the active management rate in basis points.
- `D = 10_000 * 365 days` and `x = r * t`.

The module mints:

```text
M = floor(S * x / (D - x))
```

Ignoring sub-share rounding, the post-mint value of those shares is:

```text
M * A / (S + M) = A * x / D
```

The result is therefore the requested elapsed-time fee on AUM, represented through
dilution. `A` remains invested. A 1e36 fractional-share carry prevents systematic
loss from small intervals; the carry is recipient-specific and supply-epoch-specific.
Rounding favors holders. `x` must remain below `D` (more than 3,333 years at the cap
would be required to violate this condition).

This is a piecewise-linear accounting model. The vault must call
`_accrueManagementFee()` before every deposit, mint, withdrawal, redemption,
rebalance, donation recognition, strategy gain/loss recognition, or other change to
backing AUM or share supply. It must either reflect the pending dilution in ERC4626
preview methods or crystallize it before conversion math. Empty or zero-AUM periods
still advance the timestamp, so a later cohort cannot be charged for them.

## Rebalance/performance fee

The rate starts at, and can never exceed, 10 basis points. The accounting module does
not define the approved fee base. The trusted rebalance finalization path calls:

```solidity
_chargeRebalanceFee(canonicalIntervalId, approvedFeeBaseAssets)
```

The nominal fee is `approvedFeeBaseAssets * rate / 10_000`, with a
recipient-specific numerator remainder. It is converted into dilution shares using
the same backing AUM:

```text
M = floor(S * feeAssets / (A - feeAssets))
```

The canonical interval ID is marked before any mint and cannot be used twice. Zero
bases, zero rates, and sub-token dust still consume the interval. A revert rolls back
the marker atomically. Only the rebalance implementation should expose a path to this
internal function; accepting arbitrary IDs or bases from public callers is unsafe.

## Non-dilutive holder rewards

Rewards must be newly funded units of one immutable, standard, non-rebasing ERC20.
Fee-on-transfer funding is rejected by measuring the exact balance increase. Funding
when CAKE supply is zero reverts. Reward funding is also bounded to a maximum supply
of 1e36 share-wei (the index precision), far above a feasible 18-decimal CAKE supply;
this guarantees that one global remainder is less than one smallest reward-token
unit. The share hook rejects callback-driven share mutations during reward-token
interactions, so the supply used as the distribution denominator cannot become stale.

The cumulative index uses `P = 1e36`:

```text
numerator      = fundedAmount * P + activeGlobalRemainder
indexIncrease  = floor(numerator / totalSupply)
globalRemainder = numerator % totalSupply
rewardPerShare += indexIncrease
```

Every nonzero mint, burn, and ownership-changing transfer must call
`_beforeShareTransfer(from, to, amount)` before balances change. For each affected
account:

```text
numerator = preMutationBalance
          * (rewardPerShare - accountCheckpoint)
          + accountScaledRemainder

wholeAccrued           += floor(numerator / P)
accountScaledRemainder  = numerator % P
accountCheckpoint       = rewardPerShare
```

An account's fractional remainder survives transfers, a complete burn, and claims.
If one account owns all shares, the global remainder belongs unambiguously to it and
is combined into its checkpoint. With multiple owners, an ownership change retires
the active global remainder: whole units become `roundingDustReserve`, and the
sub-token part remains `orphanedRewardRemainder`. This prevents a late owner from
receiving any part of an earlier distribution. Rounding dust is never swept by this
module.

`claim()` checkpoints the caller, clears its whole accrued amount, reduces the
claimant liability, and only then transfers tokens. Reentrancy is blocked. A zero or
fraction-only claim emits `RewardClaimed(account, 0)` and performs no token call.

The exact whole-token conservation invariant is:

```text
totalRewardsReceived
  = totalRewardsClaimed
  + claimantRewardLiability
  + roundingDustReserve
```

The raw reward-token balance must always be at least:

```text
reservedRewardAssets = claimantRewardLiability + roundingDustReserve
```

When the reward token is also the ERC4626 asset, the integrating vault must use:

```text
shareBackingAssets = grossManagedAssets - reservedRewardAssets
```

Funding and claiming then change gross assets and reserves by equal amounts, leaving
share price and redemption backing unchanged. Redemptions and rebalances must also
enforce the reserve floor before transferring that token.

## Delayed configuration

Both recipients and both rates change as one configuration. Governance schedules a
nonzero-recipient, capped configuration, and anyone may activate it after the
immutable delay (which cannot be less than two days). Only one proposal may be
pending. Activation first accrues management fees through the activation timestamp
under the old rate and recipient, then installs the new values. Scheduling,
cancellation, activation, management accrual, rebalance charging, reward accrual,
account accrual, remainder retirement, and claims all emit events.

## Required vault integration

The final CAKE vault must provide the following abstract functions and call sites:

- `_feeTotalSupply()` and `_feeShareBalance(account)` return pre-mutation share state.
- `_feeBackingAssets()` returns valued backing AUM after subtracting reward reserves.
- `_mintFeeShares(recipient, amount)` mints without an external interaction; the
  module has already checkpointed the recipient.
- `_checkFeeGovernance(caller)` enforces issue #7 governance authorization.
- Every share mutation invokes `_beforeShareTransfer` before updating balances.
- Every backing/supply accounting mutation invokes `_accrueManagementFee` first.
- The trusted issue #6 finalizer supplies issue #2's canonical fee base and interval
  ID to `_chargeRebalanceFee`.
- That finalizer derives IDs internally, binds the approved base and active fee-config
  version to the finalized interval, and does not accept caller-selected IDs/bases.
- Protocol-funded rewards are recorded atomically with their revenue/rebalance
  snapshot (or while deposits are paused) so a just-in-time depositor cannot sandwich
  a predictable distribution; holding-period policy belongs to the vault lifecycle.
- ERC4626 backing outflows cannot invade `reservedRewardAssets()`.
