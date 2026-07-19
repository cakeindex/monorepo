# Withdrawal drill

**Status: unexecuted template; not a passing result or approval.**

The drill proves that an owner can turn shares into the expected assets through
the release deployment under normal and degraded conditions, and that accounting
and alerts agree with chain state. It does not prove future liquidity or remove
the need for continuous monitoring.

Run this procedure in the reproducible simulator/fork before deployment and on
the deployed canary using only explicitly approved, test-owned assets and shares.
Never place depositor funds at risk for a drill. A simulator-only result cannot
satisfy the post-deploy launch control.

## Release record

Frozen commit: _unset_
Chain/network and finalized reference block: _unset_
Deployment addresses and runtime-code hashes: _unset_
Deployment/configuration transaction(s): _unset_
Drill owner and independent observer: _unset_
Test account custody/authorization: _unset_
Test asset identities, decimals, and provenance: _unset_
Approved maximum test exposure: _unset_
Expected-result fixture and digest: _unset_
Start/end timestamps: _unset_
Overall result (`pass` or `fail`): _unset_

Any unset field makes the drill incomplete.

## Prerequisites

- The source/bytecode, proxy/implementation (if applicable), constructor or
  initializer, asset manifest, role map, multisig/timelock, and caps have been
  independently reconciled to the frozen commit.
- The simulator fixture uses the same asset order, decimals, rounding direction,
  price/state inputs, pending CoreWriter effects, fees, and configured caps as the
  deployed subject.
- Monitoring is live for vault actions, accounting deltas, failed transactions,
  keeper/CoreWriter effects, and withdrawal health; test pages are distinguishable
  from production incidents but traverse the same delivery path.
- The exact calls that establish and exit the semantic withdraw-only state have
  been simulated and approved. The capability map states any limitation.
- No unresolved critical/high finding, source mismatch, accounting discrepancy,
  or active incident exists.
- Test-owned positions and fee balances are sufficient for every scenario without
  borrowing from or impersonating users.

## Evidence captured for every transaction

Record raw values and units, not formatted UI values:

- finalized pre/post block, timestamp, transaction hash, sender, owner, receiver,
  calldata/function, gas, success/revert data, and emitted logs;
- requested shares/assets; previewed shares/assets; actual owner, receiver, vault,
  and underlying balance deltas; total supply and total-assets input deltas;
- every fee, rounding residual, allocation/liquidity change, pending effect, and
  allowance/authorization change;
- simulator inputs/output and the difference from observed output;
- relevant dashboard sample, alert/page identifier, delivery timestamp, and
  responder acknowledgement; and
- independent RPC query output plus content hashes for all artifacts.

Use the accounting equations and rounding bounds pinned by the audit package.
An unexplained difference of any size fails the scenario; an expected rounding
difference passes only when its direction and bound are specified in advance.

## Required scenarios

| ID | Scenario | Required observation |
| --- | --- | --- |
| WD-01 | Baseline `redeem` by share amount | Preview and realized assets, share burn, asset transfer, supply/assets changes, and event/log state match the pinned fixture |
| WD-02 | Baseline `withdraw` by asset amount | Preview and realized shares, maximum-share bound, share burn, asset transfer, and rounding direction match the pinned fixture |
| WD-03 | Authorized owner/receiver separation | Approved allowance/authorization is consumed exactly as specified; an unauthorized caller fails without state change |
| WD-04 | Boundary values | Protocol-defined minimum, configured maximum, full test-owned position, and adjacent rounding boundaries produce the precomputed result or documented revert |
| WD-05 | Consecutive and partial withdrawals | No stale accounting or cumulative rounding anomaly appears across the precomputed sequence |
| WD-06 | Keeper unavailable | Withdrawal behavior remains exactly as designed while keeper actions are stopped; any documented dependency is exercised and bounded |
| WD-07 | CoreWriter/rebalance pending or failed | Pending/failed external effects are represented once, cannot be replayed, and withdrawal accounting matches the defined reconciliation model |
| WD-08 | Semantic withdraw-only state | Deposit, mint, rebalance, and other mapped risk-increasing actions are rejected/disabled while withdraw and redeem continue according to design |
| WD-09 | Cap or allocation boundary | Withdrawal remains available at configured exposure/cap boundaries and does not increase forbidden exposure |
| WD-10 | Negative paths | Insufficient shares/assets, expired/absent authorization, invalid receiver, and any documented unsupported asset behavior revert without unexplained state change |
| WD-11 | Alert path | The approved success and failure signals reach the dashboard/page route and link to the correct deployment and runbook |

If a scenario is structurally inapplicable, the frozen protocol specification
must say why and the authorized review must accept the exclusion. Writing “N/A”
in the drill without that evidence is a failure.

## Execution procedure

1. Verify the clean commit and artifact digests. Query deployed bytecode, roles,
   caps, mode, balances, supply, accounting inputs, keeper state, and pending
   governance/CoreWriter work from independent RPCs. Stop on any mismatch.
2. Load the pinned fixture from captured chain state. Compute each scenario's
   expected calls, results, rounding bounds, and post-state before submitting a
   transaction. Have the independent observer sign the precomputed digest.
3. Submit one scenario at a time through the same supported user path and signer
   policy as production. Wait for the release's approved finality condition.
4. Capture and hash raw receipts/logs/state. Reconcile actual versus expected
   balances, shares, total-assets inputs, supply, pending effects, and alerts.
5. On any mismatch, stop. Preserve state, open a finding/incident, and do not
   “correct” the fixture after observing the result.
6. For WD-08, enter withdraw-only via the exact authorized governance/emergency
   path, independently verify the mode, execute both blocked and allowed probes,
   and leave the deployment in the separately approved post-drill state.
7. Reconcile all drill transactions as a sequence, including gas/fee funding and
   test asset recovery. Confirm no test authority, approval, or temporary role
   remains.
8. The owner and independent observer record pass/fail per scenario and hash the
   evidence bundle. A separate launch-control verifier reproduces the review.

## Pass criteria

The drill passes only if every required scenario passes on the release deployment,
all expected/observed values reconcile within predeclared rounding rules, all
negative cases leave the expected state unchanged, withdraw-only semantics are
proven, alerts traverse production routes, and no unexplained finding remains.

Timeouts, unavailable RPC evidence, non-final transactions, manual balance
adjustments, simulator drift, skipped scenarios, or an inability to restore the
approved post-drill state are failures. Record failures in the findings register
and repeat the entire affected sequence on the final commit after remediation.

## Scenario result table

| ID | Expected fixture digest | Transaction(s) | Evidence digest | Result | Finding(s) | Observer |
| --- | --- | --- | --- | --- | --- | --- |
| WD-01..WD-11 | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ |

