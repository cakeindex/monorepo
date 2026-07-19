# Asset and market governance

> [!CAUTION] Adding a market or raising target/leverage can create loss greater than a code defect
> through illiquidity, manipulation, funding, or liquidation. Every change remains bounded by
> audited onchain caps, and an independent professional audit is mandatory before significant TVL.

## Status and principles

This documentation branch contains no asset registry, manifest schema, voting ABI, target finalizer,
or market adapter. The workflow below is the minimum governance integration contract. The final
release must replace logical capability names with exact contracts/functions/events and prove them
through tests before a proposal is executable.

The controlling principles are:

1. A market is identified by target network, market kind/dex, exact HyperCore asset ID and related
   token IDs/addresses—not a ticker, logo, or frontend label.
2. Asset admission and voter-selected allocation are separate decisions. A newly admitted market
   starts with zero target and no ability to increase exposure.
3. Target exposure and maximum permitted exposure/leverage are separate. A vote may move the former
   within the latter; only delayed risk governance may change the ceiling.
4. Disablement is staged: prevent increases, cancel/reduce, reconcile, then disable. Existing risk
   must never become impossible to reduce.
5. Keeper and frontend consume the same authenticated manifest/onchain version but are not
   governance authorities. The digest is anchored onchain or its signature is checked against an
   offline public key pinned independently of mutable hosting.

## Lifecycle

```text
candidate -> registered at zero -> canary -> active -> exit-only -> disabled
```

- **Candidate:** offchain review only; cannot be referenced by onchain plans or ballots.
- **Registered at zero:** identity/adapter is onchain but target and increase cap are zero; only
  validation/canary behavior explicitly allowed.
- **Canary:** a smallest-value, tightly bounded test with enhanced monitoring; still not generally
  vote-eligible.
- **Active:** voter-eligible within published target/exposure/leverage caps.
- **Exit-only:** no new/increased exposure or positive future target; reductions/cancels/accounting
  remain enabled.
- **Disabled:** no position, open order, unsettled transfer, claim dependency, or positive target
  remains; new actions are rejected except explicitly audited recovery/read paths.

State transitions are versioned, timelocked except the narrow emergency move to exit-only, evented,
monitored, and reflected atomically or in a fail-closed order across registry, target set, keeper,
simulator, and frontend.

## Canonical manifest record

Every market record must contain at least:

| Category       | Required fields/evidence                                                                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Version        | Schema version, network, EVM chain ID, manifest version/hash, generation time, source endpoints and response hashes                                                            |
| Identity       | Market kind; canonical Core name; dex name/index for builder perps; exact Core action asset ID; spot universe index; Core token indexes/token IDs; quote/collateral IDs        |
| EVM link       | ERC-20 address/code hash/proxy/implementation, gateway/link address and code where applicable, issuer/bridge, `symbol`, EVM decimals; explicit “none” for Core-only markets    |
| Core precision | `weiDecimals`, `szDecimals`, price encoding, tick/lot/min order, rounding direction, tested adapter vectors                                                                    |
| Valuation      | Allowed price/read precompile, scale, freshness/divergence bounds, invalid/stale/halt behavior, whether account equity already includes the component                          |
| Risk           | Lifecycle state, target min/max, exposure cap, leverage cap, order/slippage/liquidity/dust/cooldown limits, margin/funding/borrow constraints, concentration/correlation class |
| Exit           | Reduce-only/cancel support, expected unwind venue, halt/delist/settlement behavior, dust handling, emergency owner and runbook                                                 |
| Review         | Liquidity/oracle/security/legal-risk evidence, simulation/stress results, reviewers, proposal/timelock transactions, canary results                                            |

The onchain configuration and deployment record include the manifest hash. Any consumer seeing a
different hash stops. A hash/signature stored only beside the mutable artifact is self-asserted, not
a trust root; the expected digest or verification key must be pinned independently. Mutable URLs or
token lists are discovery sources, not identity.

## Verify a market

Perform these checks against the exact target network shortly before proposal and again before
execution.

### 1. Resolve identity

- Query official HyperCore `meta` for canonical perps and `spotMeta`/`tokenDetails` for spot; query
  the named dex metadata for builder-deployed perps.
- Record raw responses and independent timestamps/hashes. Compare at least two transport sources
  where possible.
- For canonical perps, verify the action asset is its current index in `meta`.
- For builder-deployed perps, verify the current official encoding
  `100000 + perp_dex_index * 10000 + index_in_meta` and canonical `{dex}:{coin}` name.
- For spot, verify the action asset is `10000 + spotInfo.index`, where `spotInfo` is the exact pair
  in `spotMeta.universe`. Spot asset ID, pair index, base/quote token index, and token ID are
  distinct fields.
- Confirm the quote/collateral token and reject a UI remapping that does not match the L1/Core
  identity. Mainnet and testnet IDs can differ.

Use the current official
[asset-ID documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids)
as the external reference, then pin values in the manifest rather than recomputing from a ticker at
execution time.

### 2. Verify precision and encoding

- Cross-check `szDecimals`, spot `weiDecimals`, EVM decimals, price scale, maximum significant
  figures, tick, lot, minimum notional, and adapter integer bounds.
- Generate boundary vectors for smallest/largest price and size, half-way rounding, zero, dust, and
  overflow; compare simulator, keeper encoding, Solidity decoding, and a testnet Core action.
- Enforce the current
  [tick/lot rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size).
  A rounded-to-zero or over-cap order is rejected, not silently widened.

### 3. Verify the EVM/Core asset link

For an EVM asset:

- read runtime code, proxy/implementation/admin, `symbol`, `decimals`, supply behavior,
  transfer/approval edge cases, issuer, and pause/denylist/upgrade powers;
- identify the actual ERC-20 the vault accepts separately from any Core `evmContract` gateway/link
  address. For current USDC gateways, resolve `token()` only after verifying that exact gateway ABI
  and then verify the returned token independently;
- confirm the Core token and EVM contract are linked, system-address reserves/supply are consistent,
  and small transfers succeed in both required directions;
- assess bridge/finalizer/issuer/upgrader trust and depeg/blacklist risk. Hyperliquid explicitly
  warns that linked contracts can have arbitrary bytecode and fungibility must not be blindly
  assumed.

For a Core-only market, record that no EVM token transfer is expected and ensure no zero/guessed
address enters accounting.

### 4. Verify valuation and market quality

- Identify the exact onchain price/read-precompile input, scaling, update cadence, and behavior for
  invalid asset, no book, stale value, mark/index divergence, or halted market.
- Measure depth and expected slippage at multiple sizes on both sides, spread, volume, open
  interest, concentration, volatility/gaps, and liquidation/funding/borrow conditions over
  representative and stressed periods.
- Verify reduce-only and cancel behavior, IOC/GTC policy, partial fills, minimum order,
  rate/open-order limits, and an exit route under degraded liquidity.
- Model price manipulation cost relative to maximum vault exposure and accounting impact. A
  liquid-looking UI snapshot is not sufficient.
- For perps, stress funding, margin mode, collateral, cross-position correlation, oracle gaps,
  liquidation distance, and venue/dex-specific rules.
- For spot, stress issuer/bridge/transfer restrictions, depeg, frozen contract, one-sided/empty
  book, dust conversion, and inability to transfer between Core/EVM.

Reject admission when identity/precision is ambiguous, valuation can fail open, the exit cannot fit
within caps, operator concentration is unacceptable, or evidence is too short/stale.

## Add a market after v1

V1’s audited market set is the baseline. A new adapter/action kind or a market that exercises
unaudited accounting is a code/audit change, not “just config.”

1. **Proposal packet:** publish the manifest diff/hash, identity evidence, adapter/test coverage,
   valuation/accounting mapping, risk analysis, proposed zero target/caps, exit plan,
   simulation/stress results, monitoring/alerts, and conflicts.
2. **Independent reviews:** protocol engineering validates encoding/accounting; security validates
   privilege/adapter; risk validates liquidity/oracle/margin; operations validates
   keeper/monitoring/exit. Required reviewers sign the exact hash.
3. **Testnet:** register at zero, execute smallest-valid increase/reduce/cancel/partial/rejected
   paths, transfer if applicable, and prove `totalAssets` has no discontinuity or double count.
4. **Governance/timelock:** encode the exact target-network IDs and manifest hash. Decode/simulate
   independently. The transaction may register only at `target=0`, `increase cap=0`, and
   non-vote-eligible state.
5. **Mainnet registration:** execute after delay, verify event/config/manifest from two RPCs, and
   confirm existing targets/accounting are unchanged.
6. **Canary:** through a separate reviewed proposal, allow only the smallest bounded exposure needed
   to test both entry and exit. Reconcile EVM enqueue, Core result/fills, fees, positions, and
   accounting.
7. **Soak:** require the approved time/observations, no unexplained drift/alerts, stable
   identity/price/liquidity, successful cancel/reduce, and keeper/simulator agreement.
8. **Activation:** a later proposal makes it vote-eligible and sets conservative caps. The first
   crowd target becomes active only through the normal epoch/finalization/delay; governance does not
   insert a positive target in the admission call.

Never bundle registration, positive target, leverage/cap increase, fee change, and activation into
one proposal.

## Disable a market safely

### Planned removal

1. Announce the reason, manifest/target impact, timeline, current exposure/orders, exit assumptions,
   and user/accounting effect.
2. Finalize or schedule an **exit-only** state: reject increases and positive future target while
   preserving cancels, reductions, valuation, and claims.
3. Apply the voting model’s published deterministic treatment of removed weight. Do not let the
   keeper or frontend redistribute it ad hoc.
4. Stop new plans using the old target version; reconcile all EVM transactions, queued Core actions,
   open/partial orders, transfers, and liabilities.
5. Simulate the unwind under current/stressed depth. Execute bounded reduce-only/cancel legs,
   observing Core state between legs. Never widen slippage automatically to meet a deadline.
6. Reconcile position and all reserved/available balances to the audited dust threshold. Handle
   non-tradable dust through the documented accounting policy; never write it off silently.
7. Confirm target is zero, exposure/open orders/pending actions are zero or formally quarantined,
   `totalAssets` remains valid, and no withdrawal/claim depends on the adapter.
8. Through timelock, move to disabled and set caps to zero. Verify keeper/simulator/frontend reject
   increases but preserve historical records.
9. Monitor after disablement for late fills/transfers/system actions or metadata changes. Keep the
   exit incident owner until the observation window closes.

### Emergency exit-only

A narrow guardian may move a dangerous market to exit-only and pause new rebalance exposure if the
audited contracts permit. Triggers include invalid/manipulated price, market halt/delisting,
issuer/bridge compromise, extreme depeg, margin/liquidation emergency, wrong manifest identity, or
adapter/accounting defect.

The guardian does not choose a replacement allocation, raise slippage/leverage, send arbitrary
CoreWriter calldata, redirect assets, mark an unknown position as zero, or declare already-enqueued
actions canceled. Page incident command, preserve evidence, reconcile every state, and use only
audited reduce-risk paths. Permanent disablement and any new target follow governance/timelock after
the immediate threat is understood.

If a halt makes unwind impossible, retain and value/quarantine the position under the audited
failure policy, cap new flows, disclose the limitation, and do not disable the reads needed for
accounting.

## Update targets after v1

Target changes normally come from stake-weighted voting, not an admin spreadsheet. Each layer holds
at most 2 active (nonzero target weight) assets at any time; the vote→plan composer selects them per
epoch by ranking the layer's registered candidates by quorum-gated crowd conviction `|rawBiasBps|`
(sign preserved, ties to the lower registry asset id, zero-participation assets rank last), and the
asset registry rejects any proposed vector that activates a third asset in a layer:

1. Freeze the eligible market/version for the epoch and publish the snapshot, quorum, ballot,
   rounding, no-vote, and bound rules from the final contract.
2. Reproduce the deterministic aggregation described by the deployed voting math. Final weights must
   sum exactly to `10_000 bps`; residual rounding follows the onchain tie-break.
3. Validate every target against lifecycle state, min/max target, concentration, gross/net exposure,
   liquidity, and other hard caps. Invalid output follows the contract’s published reject/projection
   behavior—never silent keeper clipping.
4. Finalize a unique target hash/version and activation time. Archive ballots/weights/proof as
   available, result, manifest hash, cap version, and event/transaction.
5. Simulate current-to-target orders, tick/lot rounding, partial/rejected paths,
   slippage/fees/funding, margin, residual dust, and stress scenarios using the exact
   deployment/manifest/target versions.
6. After the required delay, keeper dry run must reproduce the simulator’s actionable plan or stop
   on state drift. Execute bounded legs and reconcile Core after each.
7. Monitor actual-vs-target drift, accounting, exposure/margin, open orders/fills, and caps until
   convergence or an explicit stopped state.

If quorum is unmet or no eligible weight exists, retain the previous accepted target. The same
fallback applies when a layer has no qualifying asset votes: the current 2-active-per-layer vector
stands. Emergency removal can zero/exit-only a dangerous market, but replacement allocation uses the
deterministic contract rule or a later vote.

## Update leverage or hard caps after v1

Allocation, leverage multiplier, and maximum leverage/exposure are distinct:

```text
desiredExposure_i = NAV_assets * targetBps_i / 10_000 * leverageBps_i / 10_000
grossExposureBps  = sum_i(targetBps_i * leverageBps_i / 10_000)
```

`NAV_assets` is total CAKE backing in asset units at the pinned planning snapshot, not per-share
NAV. For V1, `targetBps_i` is a non-negative, long-only crowd allocation and `leverageBps_i` is a
separate timelocked risk parameter, not part of the ballot. `10_000 leverageBps = 1.0x`. Any later
short/hedge target or voter-selected leverage needs explicit aggregation, rounding, quorum/no-vote
behavior, accounting, risk controls, tests, and audit.

Increasing leverage or a hard cap requires a separate, delayed risk proposal with:

- reason and exact old/new values; immutable audited maximum and all dependent caps;
- current and stressed liquidity, volatility/correlation, funding/borrow, collateral/margin,
  liquidation distance, oracle gaps, and stablecoin scenarios;
- simulator output for current target plus adverse partial fills, stale prices, keeper outage, and
  emergency unwind;
- impact on `totalAssets`, fee/reward bases, withdrawal liquidity, user disclosures,
  monitoring/alert thresholds, and keeper HYPE/action capacity;
- independent security/risk/operations approval and testnet rehearsal where the path can be
  represented;
- staged canary value and objective soak/rollback criteria.

Never raise a cap merely because the current target hits it; the cap is the safety boundary. Never
raise leverage and TVL cap simultaneously. A reduction may be expedited only through an audited
risk-reducing path; it must not make an existing position impossible to unwind or immediately force
unsafe liquidation.

## Proposal review checklist

- [ ] Exact chain, contracts/code hashes, manifest before/after hashes, market IDs, and calldata
      decoded independently
- [ ] Lifecycle transition is legal; registration starts at zero; disablement passes through
      exit-only
- [ ] Valuation/accounting term and no-double-count transition identified and tested
- [ ] Precision/tick/lot/order encoding vectors agree across Solidity, simulator, keeper, and
      testnet
- [ ] Oracle, liquidity, slippage, margin/funding, issuer/bridge, halt/delist, and exit risks
      reviewed
- [ ] Target vs cap vs leverage changes separated; invariant and stress simulations pass
- [ ] Timelock/delay, proposer/executor, events, expected readbacks, abort/containment plan, and
      reviewers recorded
- [ ] Keeper, monitoring, alerts, frontend, public disclosures, and incident contacts support the
      change before execution
- [ ] No professional-audit assumption is invalidated; a new adapter/accounting/admin surface
      receives additional audit

## After execution

Compare onchain state and events with the signed proposal from independent RPCs, update the signed
deployment/asset registry, and confirm every consumer observes the same version/hash. Keep enhanced
monitoring through the full canary/soak period. A rollback is a new risk-reducing governance action
or emergency exit-only/unwind; it is not a reversal of the executed transaction.
