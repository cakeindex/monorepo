# Snapshot history API

`GET /api/snapshots` rebuilds the chart data from finalized
`DailySnapshotRecorded` logs. It is a read-only analytics path: neither the
route nor any chart module is imported by the ERC-4626 accounting contracts.

The route scans from `CAKE_SNAPSHOT_DEPLOYMENT_BLOCK` through the latest block
allowed by `CAKE_SNAPSHOT_CONFIRMATIONS`. Log queries use configurable chunks
and split a failed provider range recursively down to a single block. Because
the current application has no persistent index database, this backfill is
stateless and rechecks canonical history on every cache refresh. A positive
`CAKE_SNAPSHOT_MAX_BACKFILL_BLOCKS` bounds RPC work; when it truncates history,
the response sets `backfill.complete` to `false` and reports the actual first
scanned block.

## Verification

Before an event becomes a chart point, the backfill checks:

- its block hash and timestamp against the canonical block;
- UTC day, sequence, and rebalance-ID ordering;
- zero-supply and index-value arithmetic;
- gross/net exposure and aggregate-bias bounds; and
- every still-retained ring record against its corresponding event field by
  field.

Only points that pass these checks carry `provenance.verified = true`. A
conflict fails the response instead of silently publishing questionable data.
All EVM integers are serialized as base-10 strings so JSON and browser number
limits cannot change them.

`provenance.verified` means that the `DailySnapshotRecorded` event is canonical,
internally consistent, and (while retained) identical to contract storage. It
does not claim correlation with an upstream rebalance-completion event whose ABI
is outside this issue. The integrating vault must invoke the snapshot hook only
after verified completion; a deployment can add same-transaction correlation
once that upstream ABI is available.

## Freshness

The response keeps two clocks separate:

- `freshness.sync` reports the indexed block, chain head, and finality lag. A
  block-capped response is marked stale and exposes the incomplete backfill.
- `freshness.observation` reports the age of the last completed-rebalance
  observation relative to the response's wall-clock `checkedAt` time. A fully
  synchronized index can therefore truthfully show an old snapshot rather than
  pretending the indexer itself is behind.

The chart filters the verified observations but never invents missing days,
turns zero supply into a price, or asks the live vault for historical values.
