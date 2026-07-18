# CoreWriter rebalancing

`CoreWriterRebalancer` is an abstract coordinator for keeper-driven HyperCore perp rebalances.
CoreWriter records its immediate Solidity caller as the HyperCore user. A vault can inherit the
module and call the canonical writer directly, but the combined runtime must remain under EIP-170's
24,576-byte limit. The intended integration for a larger ERC4626 implementation is a standalone
coordinator whose `ICoreWriter.sendRawAction` target is a tightly restricted vault forwarding
function; the vault then calls the canonical writer, and the coordinator's immutable `CORE_ACCOUNT`
is that vault. Calling the canonical writer directly from a separate coordinator would trade the
coordinator's account.

## Lifecycle

Each attempt receives a unique epoch and an immutable plan hash. The state machine proceeds through
explicit cancellation, close submission/verification, open submission/verification, and final
verification phases. A stale, expired, exhausted, manually cancelled, or anomalous attempt enters a
separate cancellation/verification flow and never advances the completion cooldown.

Keepers call `advanceRebalance(actionBudget)` with a maximum of eight CoreWriter actions per EVM
transaction. Calls made in the wrong block or after a phase already advanced are safe no-ops. Orders
are aggressive-but-bounded IOC limits with deterministic nonzero cloids. Reduce-only orders bring
every exposure to its close target before any non-reduce-only order can increase or flip exposure.

Position and order-size inputs use each perp's native `10^szDecimals` units. CoreWriter order prices
and sizes use E8 units; the module performs the conversion and rounds price bounds to HyperCore's
tick/significant-digit rules.

## HyperCore settlement constraint

The official CoreWriter only enqueues an action. HyperCore executes it later and can reject or
partially fill it without returning an EVM result. The official read precompiles expose positions,
prices, market metadata, and the L1 block number, but do **not** expose open orders, cloid status,
fills, rejects, or pending writer actions.

The module therefore uses only IOC orders, allows one in-flight action per leg, waits a two-times
safety window over the plan's confirmation delay (at least ten L1 blocks), then recomputes the
residual from the authoritative position precompile. Every known cloid cancellation is submitted
twice before that safety window starts. The vault integration must be the only authority capable of
originating orders for its HyperCore account and must configure a confirmation delay whose doubled
window exceeds the network's maximum writer settlement delay. Hyperliquid does not currently
document such a maximum, so this is a deployment assumption rather than a protocol guarantee.
Arbitrary external resting orders cannot be enumerated or proven absent on-chain with HyperCore's
currently documented precompiles.

CoreWriter order actions also contain no expiry field. The plan deadline prevents new submissions
and completion after expiry, but cannot stop an already-enqueued action from executing later. Safe
production operation therefore depends on the same settlement-bound assumption and must stop
starting plans with enough time for the full safety window.

Canonical interfaces and timing are documented by Hyperliquid in
[Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
and
[Interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings).

## Vault integration hooks

An inheriting vault supplies four narrow hooks:

- authorization for starting and manually cancelling an attempt;
- validation of a finalized governance plan's epoch/hash;
- a continuing validity check that aborts superseded plans; and
- fee/reward accounting, invoked once only after a completed epoch is re-read and verified.

The deterministic test simulator models queued execution, cancellation ordering, partial fills,
rejects, dropped/delayed actions, unavailable markets, read failures, and writer failures.
