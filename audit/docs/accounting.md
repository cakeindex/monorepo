# Accounting model and equations

## Status and purpose

This is a `PROPOSED` mathematical specification for review. It makes the
rounding and valuation questions concrete without asserting that the absent
protocol implementation follows them. The final freeze must replace each
`UNRESOLVED` convention with the implemented rule and executable tests.

All arithmetic below is integer arithmetic. Symbols represent economic state,
not Solidity variable or function names.

## Symbols and units

| Symbol | Meaning | Freeze requirement |
| --- | --- | --- |
| `U` | Smallest unit of the single ERC-4626 accounting asset | `UNRESOLVED`; identify it and its decimals. |
| `S` | Total CAKE share supply in smallest share units | Map to the implementation and reconcile with token supply. |
| `A` | Managed assets reported by ERC-4626, measured in `U` | `UNRESOLVED`; define every included balance, position, receivable, liability, and fee. |
| `b_i` | Raw balance or position quantity of basket asset `i` | Asset and position coverage must match the pinned manifest. |
| `d_i` | Decimals used to interpret `b_i` | Must come from pinned manifest/code, not an unchecked runtime response. |
| `p_i` | Price of one whole unit of asset `i`, scaled by `Q`, in `U` | Source, scale, validity, and rounding are `UNRESOLVED`. |
| `Q` | Positive integer price scale | Must be pinned and overflow-safe. |
| `v_i` | Accounted value of position `i`, in `U` | Exact conversion and rounding are `UNRESOLVED`. |
| `D` | Positive integer allocation-weight denominator | Must be one canonical constant or derived value. |
| `t_i` | Target weight for asset `i`, in units of `D` | Must be validated on-chain under the approved policy. |

“Assets” in ERC-4626 equations always means units of the ERC-4626 `asset()`.
It must not silently alternate between USD value, basket units, or a UI display
currency.

## Basket valuation

For a simple spot balance, a candidate integer valuation is:

```text
v_i = R_i(b_i * p_i, 10^d_i * Q)
```

where `R_i(numerator, denominator)` is an explicitly selected integer rounding
rule. The implementation must define safe multiplication/division ordering and
must not rely on floating-point arithmetic.

For positions that are not simple spot balances, the final specification must
provide a separate formula with units for principal, accrued yield, unsettled
amounts, debt, and close-out costs. Merely applying the spot formula is not
valid evidence.

A candidate reconciliation identity is:

```text
V_gross = sum(v_i for every included position i) + other_included_value
A       = V_gross - recognized_liabilities
```

Both `other_included_value` and `recognized_liabilities` are `UNRESOLVED` and
must become closed, enumerable sets. The following require explicit treatment:

- idle ERC-4626 accounting assets;
- assets in transit between HyperEVM and HyperCore;
- open orders, unsettled fills, claimable balances, and failed requests;
- positive and negative positions, if supported;
- accrued protocol or performance fees;
- unsupported tokens sent to a contract;
- stale, missing, zero, negative, or otherwise invalid valuation data;
- realized and unrealized gains/losses; and
- precision dust and deterministic residual allocation.

If any required price or position cannot be validated, normal entry, valuation-
dependent state changes, and rebalancing must follow the documented fail-closed
policy. The exact withdrawal behavior in this condition is `UNRESOLVED` and may
not be inferred from “fail closed.”

## Share conversion reference

For `A > 0` and `S > 0`, with no fee, virtual offset, queued settlement, or
other adjustment, the ideal proportional conversions are:

```text
shares_down(a) = floor(a * S / A)
shares_up(a)   = ceil(a * S / A)
assets_down(s) = floor(s * A / S)
assets_up(s)   = ceil(s * A / S)
```

Overflow-safe `mulDiv` behavior and the exact rounding direction at every public
boundary must be identified in the final code mapping. These equations are a
reference case, not permission to omit defenses against donation/inflation or
zero-supply attacks.

The zero-supply case is deliberately not assigned a formula here. The freeze
must specify:

- the initial conversion rate and share decimals;
- any virtual assets/shares or permanently locked liquidity;
- the minimum nonzero deposit/mint/redeem/withdraw amounts;
- whether a direct asset transfer changes conversions; and
- the behavior when `A > 0, S = 0`, `A = 0, S > 0`, or rounding yields zero.

Those states must be either unreachable by invariant or handled explicitly.

## ERC-4626 preview and execution relationships

Subject to the ERC-4626 rules and the implementation's disclosed fees, a call
and its preview evaluated against the same state are expected to satisfy these
directions:

| Operation | Preview must not understate/overstate the same-state execution |
| --- | --- |
| Deposit `a` assets | previewed shares are no greater than shares actually minted. |
| Mint `s` shares | previewed assets are no less than assets actually required. |
| Withdraw `a` assets | previewed shares are no less than shares actually burned. |
| Redeem `s` shares | previewed assets are no greater than assets actually returned. |

The final specification must account for the ERC-4626 distinction between
conversion helpers, previews, maximums, and state-changing methods. It must also
document fees, adverse rounding, slippage, and any same-block state changes.
Preview equality may not be claimed across intervening transactions or changed
valuation inputs.

A generic fee model can be expressed as:

```text
net_entry_value = gross_entry_value - entry_fee
net_exit_value  = gross_exit_value  - exit_fee
```

but the fee basis, recipient, accrual instant, rounding, caps, and whether fees
remain managed assets are all `UNRESOLVED`. The final equations must show the
fee at the boundary where it is actually charged.

## Allocation arithmetic

A valid target allocation over the exact pinned eligible set `I` must satisfy:

```text
D > 0
for every i in I: 0 <= t_i <= D
sum(t_i for i in I) = D
for every j not in I: t_j = 0 or j is rejected
```

Any per-asset, per-layer, concentration, or turnover constraint is additional to
these conservation conditions and must come from the approved risk policy.
This document intentionally selects no numeric constraints.

A reference target value is:

```text
g_i = floor(A * t_i / D)
residual = A - sum(g_i for i in I)
```

Because `residual` can be nonzero, the implementation must define a deterministic
and manipulation-resistant residual policy. Current value deviation is:

```text
delta_i = g_i - v_i
```

`delta_i` is a planning input, not proof that a trade is safe or executable.
Orders must additionally satisfy the approved price, liquidity, slippage,
turnover, position, and exposure constraints.

## Voting arithmetic requirements

If voter `j` has eligible stake weight `w_j` and submits normalized ballot
weights `x_(j,i)`, the arithmetic inputs must at minimum satisfy:

```text
w_j >= 0
for every counted ballot j: sum(x_(j,i) for i in I) = D
```

One possible weighted aggregation is proportional to
`sum(w_j * x_(j,i))`, but the project brief does not establish that algorithm.
Snapshot timing, eligibility, delegation, quorum, normalization, ties, overflow,
rounding, abstentions, and stake reuse are `UNRESOLVED`. The approved voting
specification must provide a complete equation and examples before this section
can become implementation evidence.

## Conservation identities

For two reconciled observations `0` and `1` in a fixed accounting unit:

```text
S_1 - S_0 = shares_minted - shares_burned
A_1 - A_0 = external_value_in - external_value_out
            + valuation_and_trading_change - value_paid_outside_the_vault
```

Every term must be mutually exclusive and derived from an enumerable source.
The second identity is a reconciliation tool, not an assertion that `A` remains
constant during a rebalance: prices, spreads, slippage, fees, funding, yield,
and realized losses can change it.

For a user operation measured at one pre-operation exchange rate, adverse
rounding and disclosed fees must benefit neither an arbitrary caller nor an
unaccounted balance. Aggregate rounding dust must be bounded or assigned by an
explicit policy; “dust” is not an acceptable unexplained reconciliation term.

## Required worked vectors

The final freeze must add exact integer vectors, generated from the pinned
implementation, for:

- zero supply and first entry;
- nonzero proportional deposit, mint, withdraw, and redeem;
- each rounding boundary immediately below, at, and above an integer quotient;
- every fee path;
- direct donation before and after supply exists;
- differing decimals for every supported asset class;
- minimum and maximum supported values and overflow boundaries;
- one stale/invalid valuation input;
- target-weight residual allocation; and
- reconciliation after success, rejection, partial execution, and retry under
  the actual CoreWriter semantics.

Until those vectors are mapped to passing tests at the audit commit, the
accounting model remains `PROPOSED`.

