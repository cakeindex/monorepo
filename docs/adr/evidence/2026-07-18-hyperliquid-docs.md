# Hyperliquid documentation capture

Captured 2026-07-18 from the official GitBook Markdown endpoints. GitBook
states in each response that appending `.md` yields the Markdown version of the
page. Hashes cover the complete response body exactly as served.

| Page | SHA-256 | Material facts used by ADR-0001 |
|---|---|---|
| [Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore.md) | `8c26e9815ef15a57c1f7f3d044fab193a6e5a9ef54c938ee48170e9800ebbc2f` | [Exact bytes](upstream/2026-07-18-interacting-with-hypercore.md); testnet read guarantee, gas formula, CoreWriter delay/encoding, action ABIs, and action `16` abstraction values |
| [Dual-block architecture](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture.md) | `862da061aeac86c24c4ba24a7e6d626a63388dedba03eab7c78075516067cd5c` | [Exact bytes](upstream/2026-07-18-dual-block-architecture.md); 3,000,000-gas fast blocks and 30,000,000-gas slow blocks |
| [HyperEVM stage](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperevm.md) | `5044ee4e6d91492df35d60c3541e724c186ab12d86618e2828765cfc74d05897` | [Exact bytes](upstream/2026-07-18-hyperevm-stage.md); official statement that write system contracts are not live on mainnet |

The ordinary HTML rendering was observed serving an older action table ending
at action `15` and an older 2,000,000 fast-block limit during the same review.
The `.md` responses above contained action `16` (`Set abstraction`) and a
3,000,000 fast-block limit. This CDN/rendering skew is another reason every
deployment must capture exact response bytes and rerun runtime canaries rather
than relying on an unversioned page title.

The pinned `hyper-evm-lib` revision predates action `16`; it does not encode
that action. Its own [commit patch](upstream/2026-07-18-hyper-evm-lib-6abf28f.patch),
SHA-256
`97cec4a4e9e01b8a25bea183eeaa7fd7e69c133223e8b486f7c33c16a74dd152`,
removes the old requirement to hold HyperCore HYPE when moving non-HYPE assets
Core-to-EVM because CoreWriter gas is already paid on HyperEVM. A stale inline
comment in that revision still says otherwise. The commit patch and resulting
README, rather than the stale comment, govern ADR-0001.

The official attached [`CoreWriter.sol`](upstream/2026-07-18-CoreWriter.sol)
is also preserved byte-for-byte at SHA-256
`3157378a4dd8314f9843e2467bae6af66e8af9a0014ec325ca973be20fbe2013`.
It is the evidence that `RawAction` attributes `msg.sender` as the Core user.
