# Daily snapshot storage

`DailySnapshotStore` is an optional observation module for the verified
post-rebalance path. It is not an accounting cache. ERC-4626 `totalAssets`,
conversion previews, limits, deposits, and withdrawals must continue to use the
vault's live trusted accounting and must never read the snapshot ring or an
indexer built from its events.

## Integration contract

After a rebalance has been completely verified and its fee/reward accounting has
finished, the vault passes one `SnapshotInput` to
`_afterRebalanceCompleted`. The values have these meanings:

- `rebalanceId`: the integrating state machine's monotonically increasing
  completion identifier.
- `equity`, `grossExposure`, `netExposure`, and `cumulativeFees`: raw units of
  the ERC-4626 asset. Net exposure is signed; gross exposure must be at least
  its absolute magnitude.
- `totalSupply`: 18-decimal CAKE share units after completion accounting.
- `aggregateBiasBps`: the finalized signed aggregate crowd bias, bounded to
  `[-10_000, 10_000]`.

The hook derives its timestamp and UTC day from `block.timestamp`. Index value
is `floor(equity * 1e18 / totalSupply)`, expressed in raw asset units per one
whole CAKE share. A zero supply is recorded explicitly with `zeroSupply = true`
and `indexValue = 0`; it is not presented as a normal priced observation.

Recording is deliberately non-reverting. Timestamp/sequence overflow, a
duplicate or reordered completion ID, a duplicate or reordered UTC day,
inconsistent exposure, out-of-range bias, or a value that cannot fit the stored
`uint128` index field emits `DailySnapshotSkipped` and changes no ordering or
ring state. Consequently analytics failure cannot block trusted rebalance
completion. The first valid accepted completion in each UTC day wins. A delayed
rebalance is assigned to its actual completion day, and missed days remain
absent rather than being backfilled or interpolated.

## Retention and gas tradeoffs

The fixed ring retains 32 accepted observations. Each `DailySnapshot` occupies
exactly four storage slots (128 slots for the full ring), and the ordering
metadata shares one additional slot. Initial population writes four zero-to-
nonzero slots per accepted day; after 32 observations, the same slots are
overwritten. That bounds state growth and makes the steady-state cost
predictable, but overwrites are still meaningfully more expensive than emitting
logs alone. Exact gas varies with which packed fields change and the active EVM
refund schedule, so deployment gas tests should measure the integrated vault.

`DailySnapshotRecorded` contains every accepted field and is the source for
unbounded history. Events are cheaper permanent history but are not readable by
contracts. The on-chain ring exists only for a recent, contract-readable window.
`dailySnapshots` pages that window chronologically using lifetime sequence
numbers; an evicted cursor advances to the oldest retained sequence.

## Indexer and backfill rules

An indexer should scan `DailySnapshotRecorded` from the deployment block, order
by `(blockNumber, transactionIndex, logIndex)`, and require these invariants:

1. the event's sequence increases by exactly one;
2. `rebalanceId`, `utcDay`, and timestamp strictly increase between accepted
   records, with `utcDay == floor(timestamp / 86_400)`;
3. the event fields reproduce the stored index-value and exposure invariants;
4. values and sequence for the newest retained events match
   `snapshotBySequence` on chain.

The integrating vault is responsible for calling `_afterRebalanceCompleted`
only after its rebalance completion has been verified. Its completion event ABI
is owned by the upstream rebalancer and is not invented here. Once that ABI is
available, a deployment indexer may additionally require the snapshot and
completion events to share a successful transaction; this is separate from the
snapshot-event verification described above.

Backfill must preserve gaps. It must not fabricate daily rows, interpolate
prices, replace a zero-supply observation with a price, or infer a snapshot from
live ERC-4626 state. Freshness is the age of the newest verified event and must
be exposed separately from its value. Reorganizations are handled by replaying
from a previously finalized block and rechecking the event identity and retained
on-chain suffix.
