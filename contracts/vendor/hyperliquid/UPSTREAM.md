# Hyperliquid interface provenance

CAKE intentionally does not depend on a floating `hyper-evm-lib` checkout. No public audit
report was found for that library, so this package takes the acceptance criterion's
"document equivalent copied interfaces" path instead.

The narrow system ABI, precompile addresses, field order, and integer widths in
`src/hyperevm/vendor/HyperliquidSystem.sol` and `src/hyperevm/HyperCoreReadAdapter.sol`
were copied from the two Solidity attachments on Hyperliquid's official
[Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
documentation.

Pinned retrieval record (2026-07-18):

| Official attachment | SHA-256 |
| --- | --- |
| `L1Read.sol` | `bbf2f94da4dfd2fcf0e0ad50ff7b837c867ac82dc42a9da23e9f765a739e8500` |
| `CoreWriter.sol` | `3157378a4dd8314f9843e2467bae6af66e8af9a0014ec325ca973be20fbe2013` |

The attachments are MIT-licensed. Their permissive SPDX identifier is retained in the
equivalent Solidity sources. CAKE adds stricter decoding, bounded gas/return data, unit
labels, freshness checks, and a deliberately smaller write surface; it does not claim those
changes are upstream or audited.

Important copied semantics:

- Read precompiles receive raw `abi.encode(...)` arguments without a function selector.
- Invalid precompile inputs revert and consume all gas forwarded into that call frame.
- Read values represent HyperCore state when the EVM block was constructed.
- `0x0813` is the uint32-indexed `position2` precompile; legacy `0x0800` is not used.
- There is an L1 block-number precompile but no official L1 timestamp precompile. CAKE labels
  `block.timestamp` as EVM time.
- CoreWriter is `0x3333333333333333333333333333333333333333`; action payloads start with
  version byte `1`, a three-byte big-endian action ID, then raw ABI fields.
- A successful `sendRawAction` only queues work. CoreWriter actions execute after EVM block
  construction and may be delayed, rejected, or only partially filled.

Decimals and asset-ID rules are additionally checked against Hyperliquid's official
[tick and lot size](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size),
[asset IDs](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids), and
[interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings)
documentation.

When upstream changes, integrators must re-download both attachments, verify and update the
hashes above, review every changed address/type/unit, and rerun the adversarial adapter suite.
