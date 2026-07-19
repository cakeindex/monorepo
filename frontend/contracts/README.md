# Contract data inputs

This directory is the single source for frontend contract ABIs and deployment
addresses. ABI sources are versioned under `abis/v1`; chain-specific addresses
and data-source capabilities are versioned under `deployments/v1`.

Run `bun run contracts:generate` after changing an ABI. Wagmi CLI writes the
literal, `as const` ABIs and typed React read hooks to
`lib/contracts/generated.ts`. Application code imports that generated module
and the validated deployment resolver; it must not copy ABI fragments or
deployment addresses into components.

Both manifests are deliberately `undeployed` until the contract issues publish
audited addresses. A zero address is never accepted as a substitute. When a
manifest becomes `deployed`, its vault entry must also record token decimals,
symbols, the HyperCore account, and the perp DEX index used to interpret reads.

## Snapshot policy

The default HyperEVM RPC supports contract state calls only at `latest`. It does
not support historical state, has no WebSocket endpoint, and may accept a
numeric block tag without honoring it. The dashboard therefore sends one
unsplit Multicall3 `aggregate3` call at `latest`. That same call returns its EVM
block number, timestamp, parent block hash, HyperCore L1 block number, native
balance, vault reads, rewards, margin summary, and every configured position.
Partial inner failures are retained as field-level errors; the dashboard never
fills a failed field from a different snapshot.

The HyperCore reads use the selectorless encodings from Hyperliquid's published
`L1Read.sol`. Invalid market IDs can consume all forwarded gas, so only IDs from
the versioned CAKE asset registry may be queried.

Official references:

- [HyperEVM JSON-RPC limitations](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/json-rpc)
- [HyperCore read precompiles](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
- [Hyperliquid API rate limits](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/rate-limits-and-user-limits)
- [Viem Multicall3 behavior](https://viem.sh/docs/contract/multicall)

## Historical metrics

The default RPC must not be used for a 24-hour-old `eth_call`. A deployed
manifest may name a documented indexer or observation provider. Every 24-hour
change and fee APY value carries the provider, source URL, window start, as-of
timestamp, and methodology.

The default fee methodology expected by the UI is a simple, non-compounded
annualization of indexed fees accrued over the provider's stated window divided
by average indexed vault equity. It is labeled **Estimated fee APY**. If a
provider uses another audited method, that exact method must be supplied and is
shown inline; absent observations render as unavailable, never `0%`.

Current governance targets, votes, and rebalance state may be merged from an
indexer only when its declared block equals the atomic current-state block.
Historical performance values remain independently timestamped and are never
presented as part of that block snapshot.
