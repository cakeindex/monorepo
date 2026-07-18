# Official L1Read attachment capture

- Source page: <https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore>
- Attachment name: `L1Read.sol`
- Captured: 2026-07-18
- SHA-256: `00558fbd1fd4439ebf74c43ba0366e80244970523fe4ec0ff77c3acf7fda64b6`
- Exact bytes: [`upstream/2026-07-18-L1Read.sol`](upstream/2026-07-18-L1Read.sol)

The current attachment defines precompiles `0x0800` through `0x0814`. CAKE uses
the subset listed in ADR-0001. Material comparison against pinned
`hyper-evm-lib` commit `6abf28fca081f56c43b0f94af23699f1b43d2329`:

| Function | Current official attachment | Pinned helper | CAKE ABI |
|---|---|---|---|
| `tokenInfo` at `0x080c` | `tokenInfo(uint32)` | `tokenInfo(uint64)` | `uint32` |
| `bbo` at `0x080e` | `bbo(uint32)` | `bbo(uint64)` | `uint32` |
| `position2` at `0x0813` | `position2(address,uint32)` | `position(address,uint32)` routed to `0x0813` | `(address,uint32)` |

The integer arguments occupy one 32-byte ABI word for the in-range CAKE values,
so the captured call bytes are identical for the `uint32`/`uint64` discrepancy.
The public Solidity interface nevertheless follows the current official
attachment and performs explicit `uint32` bounds checks.
