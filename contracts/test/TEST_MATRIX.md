# CAKE Foundry security test matrix

This matrix is the audit-facing index for issue #13. The current branch predates the production
contracts in issues #4 and #6-#12, so proprietary behavior runs against executable specifications.
`ICakeProtocolTestTarget`, `IConversionTestTarget`, and `IAllocationPlannerTestTarget` plus
overridable deployment factories isolate those temporary targets from the tests. The exact
CoreWriter ABI and order wire format match Hyperliquid's published `sendRawAction(bytes)` contract
at `0x3333333333333333333333333333333333333333`; the raw OraclePx adapter likewise uses the
published `0x0807` no-selector ABI. Replace the factories with merged production modules while
preserving these properties and adversarial stimuli.

## Protocol invariants

| ID              | Property / audit concern                                                                                                                                   | Stateful proof                                                                                                                     | Directed and fuzz regressions                                                                                                                                                                                                                                                 | Independent oracle or safe failure                                                                                                                                             |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| INV-SHARE-01    | Share supply equals the sum of all known actor balances.                                                                                                   | `invariant_ShareConservationAndSolvency`                                                                                           | `testFuzz_DepositMintsExactlyPreviewedShares`, `testFuzz_WithdrawBurnsPreviewedSharesAndRedeemReturnsPreview`                                                                                                                                                                 | Handler enumerates a closed actor set; no vault preview is used to compute share supply.                                                                                       |
| INV-SOLVENCY-01 | Aggregate redeemable claims never exceed the reference vault's locally accounted liquid assets, including after donations and insolvency.                  | `invariant_ShareConservationAndSolvency`                                                                                           | `test_InsolvencyCannotWrapOrCreateWithdrawalValue`, `test_InsufficientVaultCollateralEmitsNoWriterAction`, `test_ExecutionRechecksCollateralAfterQueuedAssetsExit`                                                                                                            | Sum of independently queried actor claims is bounded by the underlying token balance. Production HyperCore equity/NAV integration remains a dependency seam documented below.  |
| INV-REWARD-01   | Funded rewards equal claimed rewards plus tokens still held. Total claimable remains backed and each successful claim pays the exact pre-call entitlement. | `invariant_RewardsConservedBackedAndNeverDiluted`                                                                                  | `testFuzz_Rewards_ClaimIsSingleUseAndConserved`, `test_Rewards_ZeroSupplyDefersAndRemainderStaysBacked`                                                                                                                                                                       | ERC-20 balance conservation plus claim return/balance-delta ghosts. `rewardRoundingDust` is only a cumulative indexing-gap diagnostic, never a sweepable conservation bucket.  |
| INV-REWARD-02   | Mint, burn, transfer, and checkpoint churn cannot erase accrued rewards or give later minters historical rewards.                                          | Handler's monotonic per-actor reward floors in `invariant_RewardsConservedBackedAndNeverDiluted`                                   | `test_Rewards_MintAfterAccrualCannotClaimHistoricalRewards`, `test_Rewards_TransferCheckpointsBothAccountsWithoutDilution`, `test_Rewards_UnauthorizedZeroTransferCannotForceFractionalCheckpointLoss`, `test_Rewards_FractionalEntitlementSurvivesLegitimateCheckpointChurn` | Per-user scaled remainders survive checkpoints; a floor is lowered only after an exact claim.                                                                                  |
| INV-AUTH-01     | No attacker can cause a CoreWriter action attributed to the protocol account.                                                                              | `invariant_NoUnauthorizedProtocolAttributedCoreWriterAction` directly probes the protocol execute entrypoint and the public writer | `test_OnlyKeeperCanCauseProtocolAttributedCoreWriterAction`, `test_DirectAttackerCallCannotForgeProtocolAttribution`                                                                                                                                                          | Every protocol-attributed entry must equal one expected unopened plan leg and decode to the approved market, side, price, remaining size, reduce-only flag, TIF, and cloid.    |
| INV-RISK-01     | Per-order, aggregate requested, emitted, filled, and simulated position exposure stay within configured bounds.                                            | `invariant_RiskFillAndPlanNonceRemainBounded` plus emitted-action ghosts                                                           | `test_Controls_DepositCapAndRiskBoundsFailClosed`, `test_Controls_AggregateOrderBoundAppliesAcrossMultipleIndividuallyValidLegs`, planner fuzz tests                                                                                                                          | Direct comparison with current risk limits and the simulator's per-market position limit.                                                                                      |
| INV-FILL-01     | Observed fills never exceed approved size, change sign, or apply twice; attempts and nonces are monotonic.                                                 | `invariant_RiskFillAndPlanNonceRemainBounded`                                                                                      | `testFuzz_PartialFillAndRetrySubmitOnlyRemainingWithoutDoubleCounting`, `testFuzz_RepeatedRejectedRetriesNeverApplyFillOrExceedRetryBound`                                                                                                                                    | Simulator rejects overfill; protocol applies only the monotonic delta from independently read state.                                                                           |
| INV-ROUND-01    | Fixed-state deposit/exit cycles cannot create underlying value through rounding.                                                                           | `invariant_RoundingCannotCreateBaseAssetValue` includes an atomic per-actor before/after ghost                                     | decimal round-trip fuzzing, max-value mulDiv, donation/inflation fuzzing                                                                                                                                                                                                      | Atomic round trips cannot increase an actor balance; system balances and floored claims also remain bounded by fixed ERC-20 supply.                                            |
| INV-REACH-01    | Conservation checks cannot pass vacuously against an implementation that always reverts or panics mid-campaign.                                            | `invariant_ValidStateTransitionsAreReachable`                                                                                      | Deterministic setup seeds deposit, withdrawal, transfer, reward, vote, plan, and round-trip transitions                                                                                                                                                                       | Every subsystem records a valid transition; empty reverts, panics, and unknown custom-error selectors set an invariant violation instead of being silently classified as safe. |
| INV-VOTE-01     | Voting power is counted at most once through recasts, transfers, deposits, exits, and epoch changes.                                                       | `invariant_VotingPowerIsCountedAtMostOnce`                                                                                         | `testFuzz_Voting_TransfersAndVoteChurnCannotDuplicatePower`, `test_Voting_TimestampJumpIsolatesEpochs`                                                                                                                                                                        | Sum of raw weighted allocations must equal voted power times 10,000.                                                                                                           |

## Functional and fuzz coverage

| Area              | Required behavior                                                                                                                                                                                                                                                                                                                                              | Tests                                                                                                                                                                                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registry          | Unique tokens and explicit unique HyperCore market IDs, stable enumeration, metadata bounds, max five assets, owner-only updates, disabled assets allow only reduce-only sell payloads. The canonical registry additionally enforces at most 2 active (nonzero target weight) assets per layer at construction and at the atomic schedule/execute target gate. | `test_Registry_EnumeratesUniqueValidatedAssets`, `test_Registry_RejectsZeroDuplicateUnsupportedDecimalsAndExcessAssets`, `test_Registry_OnlyOwnerCanUpdateConfiguration`, `test_DisabledAssetBlocksBuyButAllowsRiskReducingSell`, all `MaxActivePerLayerTest` tests |
| Conversions       | Decimal normalization for 0-36 decimals, directional rounding, dust, full-precision max values, signed PnL including `int256.min`, insolvency floor, explicit overflow.                                                                                                                                                                                        | All `RegistryConversionTest.test*Conversion*` tests                                                                                                                                                                                                                 |
| Deposits / mint   | Preview equals execution, third-party receiver, zero/free-share rejection, deposit cap, insolvency guard, pause.                                                                                                                                                                                                                                               | `testFuzz_DepositMintsExactlyPreviewedShares`, `testFuzz_MintChargesExactlyPreviewedAssets`, `test_DepositRejectsZeroSharesAndInsolventRecapitalization`, controls tests                                                                                            |
| Withdraw / redeem | Required upward share rounding, downward asset rounding, allowance, third-party receiver, liquidity/transfer failure rollback, safe exit while paused.                                                                                                                                                                                                         | `testFuzz_WithdrawBurnsPreviewedSharesAndRedeemReturnsPreview`, `test_ThirdPartyWithdrawalConsumesAllowance`, `test_FalseReturningAssetTransferRevertsWithoutBurningShares`, `test_PauseBlocksRiskIncreaseButAllowsExit`                                            |
| Rewards           | Funding, zero-supply deferral, fractional remainder carry, exact claim payout, claim single-use, mint/transfer/burn checkpoints, no retroactive dilution.                                                                                                                                                                                                      | All `VaultRewardsVotingTest.test*Rewards*` tests plus reward invariant                                                                                                                                                                                              |
| Voting            | Weight sum validation above and below 10,000, vote/recast/cancel, live-balance transfer synchronization, timestamp jumps, epoch isolation, pause.                                                                                                                                                                                                              | All `VaultRewardsVotingTest.test*Voting*` tests plus voting invariant                                                                                                                                                                                               |
| Planning          | Exact 10,000 sum, signed deltas, per-asset cap, maximum move, deterministic remainder placement, impossible constraints rejected before execution.                                                                                                                                                                                                             | All `PlannerControlsTest.test*Planner*` tests                                                                                                                                                                                                                       |
| Rebalancing       | Keeper gate, plan delay/expiry, explicit market mapping, exact official payload, execution-time price/collateral refresh, asynchronous pending state, multi-leg success, rejection, action-specific partial fills, observed external cancel/retry remainder, retry recovery.                                                                                   | All `RebalancingTest` tests and `HyperEvmSimulatorTest`                                                                                                                                                                                                             |
| Controls          | Owner/keeper/guardian capability matrix, pause/unpause asymmetry, deposit/order/gross/collateral limits, compromised-role containment.                                                                                                                                                                                                                         | All `PlannerControlsTest.test*Controls*` tests and compromised-role adversarial tests                                                                                                                                                                               |

Explicit fuzz dimensions are exercised as follows:

- Decimals: randomized 0-36 plus explicit 0, 18, 36, and unsupported 37.
- Signed PnL: both signs, full loss, over-loss, zero, and `int256.min`.
- Max values: 512-bit `mulDiv(max,max,max)`, safe scaling boundaries, and explicit overflow reverts.
- Dust: one-unit conversion, deposit, reward, order, and rounding-quantum boundaries.
- Timestamp jumps: stateful 0-14 day jumps plus exact epoch, staleness, plan-delay, and plan-expiry
  edges.
- Vote churn and transfers: randomized recast/cancel/transfer sequences over four fixed actors.
- Partial fills: randomized `1..requested-1`, duplicate reads, cancellation, exact remainder retry,
  and explicit overfill.
- Repeated retries: randomized 1-8 consecutive rejections with exact retry-cap enforcement.

## Adversarial and simulator coverage

| Concern                                   | Attack / failure tests                                                                                                                                                                                   | Expected safe result                                                                                                                |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Reentrancy                                | Deposit callback and reward-transfer callback                                                                                                                                                            | Entire outer operation rolls back; shares, rewards, and balances remain retryable.                                                  |
| Donation / inflation                      | Donation after one-unit first deposit followed by victim deposit                                                                                                                                         | Victim always receives nonzero shares; attacker round trip is non-profitable.                                                       |
| Stale / manipulated reads                 | Stale timestamp, future timestamp, anchor deviation, reverting oracle                                                                                                                                    | Planning/execution emits no CoreWriter action.                                                                                      |
| Malformed native/precompile data          | Exact raw OraclePx no-selector call, non-word/canonical range/revert returns; empty, short, oversized pricing-adapter bytes; malformed simulated Core state; malformed outer ABI; malformed inner action | Calls fail closed at the appropriate boundary. A well-formed outer CoreWriter call still emits before asynchronous inner rejection. |
| Insufficient collateral                   | Vault-side reservation check and HyperCore-side simulated rejection                                                                                                                                      | No action emitted at vault precheck, or emitted action later rejects with zero applied fill.                                        |
| Insolvency                                | Burn all backing beneath live shares                                                                                                                                                                     | Values floor at zero without signed/unsigned wrap; recapitalizing deposits are rejected.                                            |
| Compromised roles                         | Keeper, guardian, and arbitrary attacker capability probes                                                                                                                                               | Roles cannot cross their explicit boundaries; guardian can pause but cannot trade or move principal.                                |
| HyperCore activation                      | Activation in submission block vs. activation before next Core block                                                                                                                                     | Same-block submission rejects; next-block-eligible account can execute.                                                             |
| Delay / failure / partial order execution | Configurable Core-block delay, forced reject, collateral reject, partial GTC fill, external cancellation observation, retries                                                                            | Pending is never assumed filled; only observed order fills affect execution accounting.                                             |
| Position bounds / reduce-only             | Position delta and per-market cap on every fill; reduce-only from zero or across zero                                                                                                                    | Invalid reductions and cap breaches reject asynchronously without changing simulated position.                                      |

The simulator intentionally models partial execution only for limit orders (action ID 1). It does
not invent generic partial-fill semantics, synchronous CoreWriter return values, callbacks, or a
production status ABI.

## Integration assumptions and seams

- `ProtocolHarness`, `ConversionHarness`, and `AllocationPlannerHarness` are executable
  specifications, not the absent production contracts. Their minimal test facades and deployment
  factories are the handoff points for issues #4 and #6-#12.
- The reference protocol's `IOracleSimulatorReader.read(uint8)` is a test-only pricing-policy
  adapter that adds timestamp and anchor checks. `HyperCoreOraclePxAdapter` separately verifies the
  real published `0x0807` raw input and `uint64` output boundary; production code must join that
  native read with its chosen staleness/manipulation policy.
- `ICoreStateSimulatorReader.readOrder` is intentionally test-only. Hyperliquid publishes no
  order-status read precompile, so the production rebalancer must replace this seam with its real
  reconciliation source. External cancellations in retry tests are injected into the simulator
  controller and then observed; they are not represented as a synchronous CoreWriter return.
- Simulator positions enforce fill direction, reduce-only behavior, and configured size caps. It
  does not model mark-to-market equity, margin tiers, liquidation, funding, or realized/unrealized
  PnL. `ProtocolHarness.totalAssets()` therefore covers local base-token accounting only;
  signed-PnL/insolvency arithmetic is proved independently by conversion fuzz tests until the
  production NAV module lands.
- Vote accounting, allocation planning, and order execution are tested as separate modules because
  their production composition and governance-to-plan API do not yet exist on this branch. The
  integrator must route voted targets through the production planner and prove its output is the
  sole source accepted by the rebalancer. That composer also owns the top-2-per-layer selection rule
  (rank by quorum-gated `|rawBiasBps|`, ties to the lower asset id, zero participation keeps current
  targets); the registry's `MAX_ACTIVE_PER_LAYER` cap rejects any composed vector that violates it.

## Execution profiles and reproducibility

`foundry.toml` pins Solidity 0.8.28, Cancun EVM, optimizer settings, a deterministic fuzz seed,
1,000 default fuzz runs, and 256 invariant runs x 128 depth with `fail_on_revert = true`. CI raises
this to 2,000 fuzz runs and 512 invariant runs x 256 depth. The nightly profile uses 20,000 fuzz
runs and 2,000 invariant runs x 512 depth.

LCOV excludes test drivers, fixtures, handlers, and the opt-in fork file; until production sources
land it measures the executable specification models and simulators. After integration it must
report the production contracts, with harness coverage kept separate so mock lines cannot inflate
protocol coverage.

Deterministic local/CI suite:

```sh
forge fmt --check
forge build --sizes
forge test --no-match-path 'contracts/test/fork/**'
forge snapshot --check .gas-snapshot --match-contract CakeGasTest
```

The fork smoke is opt-in, read-only with respect to the remote chain, and requires a pinned block:

```sh
RUN_HYPEREVM_FORK=true \
HYPEREVM_RPC_URL=https://rpc.hyperliquid-testnet.xyz/evm \
HYPEREVM_FORK_BLOCK=59210892 \
FOUNDRY_PROFILE=smoke forge test -vv
```

Fork execution proves only that pinned bytecode accepts the published ABI and emits the published
event locally. It cannot prove that the asynchronous HyperCore consumer accepted an action.

Primary interface references:

- [Hyperliquid: interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
- [Hyperliquid: interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings)
- [Hyperliquid: activation gas fee](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee)
