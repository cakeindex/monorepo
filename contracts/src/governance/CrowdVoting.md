# Crowd voting semantics

`CrowdVoting` records signed allocation biases for one immutable rebalance epoch at a time. This document defines the
rules that the vault, epoch coordinator, asset registry, UI, and rebalance planner must share when integrating it.

## Integration boundary

The contract owner is expected to be the canonical epoch coordinator or protocol governance. A call to
`configureEpoch` is the on-chain approval of all of the following values:

- the canonical epoch ID and completed share-ownership checkpoint;
- the voting, planner-ready, and expiry timestamps;
- layer and asset quorum plus the base/crowd blend;
- each asset's canonical registry ID, layer, and voting eligibility for that epoch.

The local interface uses opaque `bytes32` asset IDs and numeric layers `0` through `4`. The asset registry must define a
single canonical encoding for asset IDs and the semantic ordering of the five layer numbers. Aliases for the same
market must not be supplied. Configuration is atomic and immutable; the coordinator should include only the bounded
set of assets eligible for that rebalance.

`ICheckpointedShares.getPastBalance` must return owned shares, not delegated voting units. Its timepoint domain must be
the same one used by the coordinator, and both balances and total supply must remain immutable for every timepoint
less than `clock()`, including across upgrades. Individual voter balances are read lazily during the voting window, so
this immutability is a hard security requirement. Standard `ERC20Votes.getPastVotes` is not a drop-in replacement unless
the vault separately guarantees that its voting units always equal share ownership.

An epoch's `active` asset flag is frozen voting eligibility, not perpetual execution authorization. The rebalance
planner must also require that the canonical registry reports the market active at execution time. This prevents a
market disabled after epoch configuration from being traded.

## Ballots and participation

Layer ballots exist for all five layer IDs. Each configured active asset has an independent optional refinement ballot.
A voter has the checkpointed share balance as power in each independent ballot scope. A post-checkpoint transfer,
mint, or burn cannot alter that power; fixed historical ownership prevents the same shares from being reused by both
sides of a transfer in one scope.

Casting again replaces the prior vote. Replacement subtracts the prior weighted contribution before adding the new
one and does not add participation or voter count twice. Bias `0` is an explicit neutral vote and counts toward quorum.
`abstainLayer` and `abstainAsset` remove the vote and its participation entirely.

For each scope:

```text
weightedBias     = sum(voterPower * signedBiasBps)
participationBps = floor(participatingPower * 10_000 / checkpointTotalSupply)
rawBiasBps       = truncateTowardZero(weightedBias / participatingPower)
quorumMet        = participatingPower > 0
                   AND checkpointTotalSupply > 0
                   AND participatingPower * 10_000 >= checkpointTotalSupply * quorumBps
qualifiedBiasBps = quorumMet ? rawBiasBps : 0
```

Every submitted and computed bias is bounded to `[-10_000, +10_000]`. Quorum `0` still requires at least one voter with
positive power. Zero checkpoint supply can never reach quorum.

## Asset precedence and blend

Asset refinement is additive, not an override:

1. A layer aggregate without layer quorum contributes zero.
2. An asset refinement without asset quorum contributes zero.
3. The two qualified values are added and clamped once to `[-10_000, +10_000]`.
4. The base/crowd blend is applied once after composition.

Thus, an active asset without refinement quorum inherits a qualified layer signal. A qualified refinement may
reinforce, offset, or reverse its layer signal. An inactive or unknown asset never inherits a layer signal and returns
an unusable all-zero planner result.

For a qualified crowd signal:

```text
blendedBiasBps = truncateTowardZero(
    (baseBiasBps * baseWeightBps + crowdBiasBps * crowdWeightBps) / 10_000
)
baseWeightBps + crowdWeightBps = 10_000
```

Without qualified participation, the layer/active-asset planner result leaves the base bias unchanged. A qualified
neutral crowd signal intentionally pulls the result toward neutral according to the crowd weight.

## Epoch lifecycle

Timestamps use half-open intervals:

- `Pending`: before `voteStart`;
- `Voting`: `voteStart <= now < voteEnd`;
- `Ready`: `voteEnd <= now < signalExpiry`;
- `Expired`: `now >= signalExpiry`.

Vote mutation is permitted only during `Voting`. Planner getters expose effective crowd/quorum fields only during
`Ready`; those fields fail closed outside that window, while raw historical aggregates remain readable for UI and
indexing. Every mutation event includes old/new voter state, checkpoint power, and post-update totals, so an indexer can
replay voter and aggregate history without archive-state calls.
