# CAKE safety controls

`CakeSafetyControls` is inherited by the CAKE vault so the vault remains the immediate caller of Hyperliquid's
CoreWriter system contract. It does not custody assets itself and deliberately contains no token rescue, sweep,
arbitrary call, arbitrary approval, or reward-liability mutation function.

## Responsibilities

| Role | May | May not |
| --- | --- | --- |
| Default admin | Delay-grant and immediately revoke operational roles; execute delayed configuration; schedule recovery; begin admin and fee-recipient transfers | Trade merely because it is admin; pause merely because it is admin; transfer vault backing |
| Manager | Propose delayed risk limits and per-market caps; cancel its own proposal | Execute proposals; trade; pause; grant roles; recover normal mode |
| Keeper | Submit plan-approved typed orders/cancellations; reconcile after trusted finality proof | Send arbitrary CoreWriter bytes; cancel protective orders without plan approval; configure; pause; move assets |
| Pauser | Immediately remove capabilities; cancel orders; submit approved `reduceOnly` emergency closes | Restore capabilities; increase risk; grant roles |
| Fee recipient | Receive only fees already accounted and released by the integrating fee module | Choose an amount/destination; change configuration; touch backing or reward liabilities |

The default admin is a singleton. Its transfer requires a delay and acceptance by the new admin. A delayed transfer to
the zero address followed by `renounceDefaultAdmin` is the only way to remove it. Fee-recipient transfer likewise
requires a delay and acceptance. Both nominations expire after the grace period. Operational role grants are delayed;
revocation and self-renunciation are immediate.

## Mode matrix

User exits and settlement of already-recorded exit/reward liabilities are intentionally available in every mode.
Risk-reducing, `reduceOnly` orders and order cancellation also remain available so an incident cannot trap positions.

| Action | Normal | Deposits paused | Trading paused | Withdraw only |
| --- | :---: | :---: | :---: | :---: |
| Deposit / mint | Yes, healthy and fresh valuation required | No | Yes, healthy and fresh valuation required | No |
| Withdraw / redeem / exit request | Yes | Yes | Yes | Yes |
| Settle an existing exit or reward liability | Yes | Yes | Yes | Yes |
| Risk-increasing limit order | Yes, all risk gates | Yes, all risk gates | No | No |
| `reduceOnly` limit order | Yes | Yes | Yes | Yes |
| Cancel order | Yes | Yes | Yes | Yes |
| Delayed governance operation | Role-dependent | Role-dependent | Role-dependent | Role-dependent |

Enum values are capability-removal bitmasks: `Normal=0`, `DepositsPaused=1`, `TradingPaused=2`, and
`WithdrawOnly=3`. A pauser can only add restriction bits. Removing a bit requires a delayed admin recovery, and
recovery re-checks fresh, healthy risk state. Every emergency escalation increments `modeEpoch` and cancels any old
recovery, preventing a queued unpause from surviving a later incident.

## Risk gates

Every risk increase must pass all of the following using flow-adjusted, authenticated on-chain state:

- maximum drawdown from the flow-adjusted high-water mark;
- maximum loss from the flow-adjusted start-of-day NAV;
- minimum equity-to-margin-requirement ratio;
- maximum gross-exposure-to-equity leverage;
- maximum absolute gross exposure;
- maximum absolute exposure for the affected market; and
- maximum age of the oldest price used by the report, with the newest component timestamp not in the future.

Equality at a configured boundary is allowed. Stale prices or non-positive effective equity fail closed for risk
increases. Existing breaches do not block withdrawals, liability settlement, cancellation, or a provably reducing
order.

For a nonempty vault, zero high-water-mark or start-of-day baselines are invalid rather than silently disabling loss
checks. Maximum ratios round upward to the next basis point; the minimum margin ratio rounds downward.

HyperCore processes CoreWriter actions after the EVM block and can delay orders for several seconds. The module
therefore reserves worst-case gross exposure, market exposure, margin, and loss before emitting an action. All later
checks include those reservations. Anyone may reconcile a reservation, but only after the inherited finality hook
proves that HyperCore executed or rejected it; keepers cannot clear reservations by assertion.

The vault lifecycle must treat `reservedMarginRequirementUsd + reservedLossUsd` as unavailable collateral while an
action is pending, and risk reports must report equity net of all recorded exit, fee, and reward liabilities. A new
exit remains requestable, but its settlement must use unencumbered liquidity or wait for the corresponding unwind/IOC
reconciliation. This sequencing prevents a delayed action checked against equity `E` from executing after settlement
has already removed part of `E`, without giving any role the ability to cancel or seize the user's liability.

## CoreWriter allowlist

There is no public raw-action dispatcher. The only reachable CoreWriter action IDs are hard-coded typed entry points:

- `1`: limit order, with exact field types and `tif`/price/size/client-order-id validation; risk increases are IOC-only;
- `10`: plan-authorized keeper or emergency-pauser cancellation by order ID; and
- `11`: plan-authorized keeper or emergency-pauser cancellation by client order ID.

The encoding is the documented version byte `0x01`, three-byte big-endian action ID, then raw `abi.encode` fields.
Asset transfers, vault transfers, API-wallet authorization, builder-fee approval, staking, token delegation, supply
mutation, and borrow/lend actions are structurally unreachable. In particular, an admin cannot enable an action that
could transfer backing or create an off-EVM authority that bypasses these gates.

The inheritance hooks must bind each limit order to an approved rebalance or emergency plan, enforce oracle-relative
price protection, include resting HyperCore orders in the preview, and return conservative reservation amounts. These
hooks are the integration boundary with the vault, valuation, and trade-execution modules. Every nonzero
`authorizationId` is consumed permanently by its first successful submission, so the hook must issue one unique ID per
approved order slice rather than reusing a plan-level identifier. Client order IDs (`cloid`) are likewise globally
single-use: an adapter cannot confuse a previously terminal order with a newer delayed submission that reused its ID.
