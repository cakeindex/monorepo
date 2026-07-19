# ADR-0001: CAKE protocol specification and HyperCore feasibility

- **Status:** Proposed — launch blocked; independent security approval required
- **Decision date:** 2026-07-18
- **Applies to:** CAKE ERC-4626 vault, HyperCore adapter, keeper, governance, and asset registry
- **Supersedes:** Nothing
- **Related issues:** #1, #2, #5, #6, #7, #8, #9, #10, #11

## Decision

CAKE will be a contract-custodied, USDC-denominated ERC-4626 vault. The vault's own address must own
every HyperCore balance and position. Standard ERC-4626 entry and exit calls will never depend on a
CoreWriter action completing in the same transaction. HyperCore movement and trading instead run as
a frozen, multi-phase state machine whose results are accepted only after later L1Read state
reconciles.

The initial HyperCore
[account abstraction mode](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)
is **Standard**, all positions are cross-margin, the only collateral is canonical USDC, and the only
perp DEX intended for the product universe is the `xyz` HIP-3 DEX. Unified and Portfolio Margin,
isolated positions, strict- isolated assets, subaccounts, HyperCore vaults, borrow/lend, staking,
non-USDC collateral, and an offchain API wallet are out of scope. Adding any of them requires a new
accounting proof and ADR.

The product is **not feasible for mainnet launch today**. Hyperliquid's current overview says write
system contracts are not live on mainnet, while current mainnet bytecode shows a deployed
CoreWriter. The read documentation describes its guarantees only for testnet even though the same
reads answer on mainnet. Runtime presence is not a production-support commitment. CAKE must not
bridge or trade user funds on mainnet until Hyperliquid provides written support semantics and CAKE
completes the canaries in [Launch gates](#launch-gates).

If those gates are not met, the only honest fallback is a clearly labelled testnet deployment. A
mainnet contract, if deployed for integration work, must start paused with public deposit/mint
disabled, keep any test USDC idle on HyperEVM, disable bridging/trading, and must not advertise
index exposure. An EOA, API wallet, market maker, or keeper-held account is not an acceptable
custody fallback.

The words **MUST**, **MUST NOT**, **SHOULD**, and **MAY** are normative.

## Evidence policy and pinned dependencies

Official GitBook and API pages are mutable. They were read on 2026-07-18, so every deployment must
repeat the probes below. Code references are pinned:

| Source                                                                                                                            | Pinned revision or capture                                                                                         | Used for                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [`hyperliquid-dev/hyper-evm-lib`](https://github.com/hyperliquid-dev/hyper-evm-lib/tree/6abf28fca081f56c43b0f94af23699f1b43d2329) | `6abf28fca081f56c43b0f94af23699f1b43d2329` (2026-04-24)                                                            | [addresses/action IDs](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/src/common/HLConstants.sol), [read ABIs](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/src/PrecompileLib.sol), [write encodings](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/src/CoreWriterLib.sol), and [decimal conversion](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/src/common/HLConversions.sol) |
| [`hyperliquid-dex/node`](https://github.com/hyperliquid-dex/node/tree/91f3ca8745d07a72b0c40c62a9d17d1a9771bdf5)                   | `91f3ca8745d07a72b0c40c62a9d17d1a9771bdf5`                                                                         | CoreWriter response, order-status, and system-transfer indexing options                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| [OpenZeppelin Contracts](https://github.com/OpenZeppelin/openzeppelin-contracts/commit/5fd1781b1454fd1ef8e722282f86f9293cacf256)  | v5.6.1, `5fd1781b1454fd1ef8e722282f86f9293cacf256`                                                                 | ERC-4626 base behavior and rounding                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Official attached [`L1Read.sol`](evidence/2026-07-18-l1read-attachment.md)                                                        | GitBook attachment captured 2026-07-18, SHA-256 `00558fbd1fd4439ebf74c43ba0366e80244970523fe4ec0ff77c3acf7fda64b6` | Current authoritative read ABI; compared with the pinned helper                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Official GitBook Markdown pages                                                                                                   | [Exact-response captures](evidence/2026-07-18-hyperliquid-docs.md), 2026-07-18                                     | Current CoreWriter actions and block gas limits, including documented HTML/Markdown version skew                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Hyperliquid `meta` and `perpDexs` Info responses                                                                                  | 2026-07-18T19:21:27Z; hashes in the asset section                                                                  | Network-specific HIP-3 indexes and availability                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

The helper library is maintained in Hyperliquid's organization but is not a substitute for a
protocol support guarantee. Official protocol documentation takes precedence; any disagreement is a
launch blocker, not an invitation to guess.

## HyperEVM and HyperCore availability

### Networks, collateral, and system addresses

The official
[HyperEVM network documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm)
defines both networks. Circle's official
[USDC address list](https://developers.circle.com/stablecoins/usdc-contract-addresses) and
[HyperCore contract list](https://developers.circle.com/cctp/references/hypercore-contract-addresses)
agree with the pinned HyperEVM library.

| Property                 | Mainnet                                      | Testnet                                      | Unit/source                                                                                                                                                                     |
| ------------------------ | -------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| EVM chain ID             | `999`                                        | `998`                                        | Official HyperEVM network docs; [captured `eth_chainId` results](evidence/2026-07-18-runtime-probes.md)                                                                         |
| EVM RPC                  | `https://rpc.hyperliquid.xyz/evm`            | `https://rpc.hyperliquid-testnet.xyz/evm`    | Official HyperEVM network docs                                                                                                                                                  |
| Native USDC              | `0xb88339CB7199b77E23DB6E890353E22632Ba630f` | `0x2B3370eE501B4a559b57D449569354196457D8Ab` | Circle address list; pinned `HLConstants.sol`                                                                                                                                   |
| USDC EVM decimals        | `6`                                          | `6`                                          | Circle USDC interface; [captured `decimals()` calls](evidence/2026-07-18-runtime-probes.md)                                                                                     |
| CoreDepositWallet        | `0x6B9E773128f453f5c2C60935Ee2DE2CBc5390A24` | `0x0B80659a4076E9E93C7DbE0f10675A16a3e5C206` | Circle contract list; pinned `HLConstants.sol`                                                                                                                                  |
| CoreWriter               | `0x3333333333333333333333333333333333333333` | same                                         | Official [CoreWriter documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore); pinned `CoreWriterLib.sol`             |
| HyperCore USDC token     | index `0`                                    | index `0`                                    | Pinned `HLConstants.sol`; captured `spotMeta`/`tokenInfo` evidence                                                                                                              |
| HyperCore USDC precision | 8 Core wei decimals                          | 8 Core wei decimals                          | Captured official Info API metadata and read output; pinned conversion/read structs                                                                                             |
| USDC Core system address | `0x2000000000000000000000000000000000000000` | same                                         | Official [system-address formula](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers); token index `0` |
| Spot DEX sentinel        | `type(uint32).max`                           | same                                         | Official CoreWriter and Circle deposit interfaces; pinned `HLConstants.SPOT_DEX`                                                                                                |

For USDC, one EVM base unit is one micro-USDC. One EVM USDC unit converts to `100` Core spot wei
because the official
[Info metadata](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/spot)
reports `weiDecimals = 8` and `evmExtraWeiDecimals = -2`. Conversion from EVM to Core therefore
multiplies by `100`; conversion from Core spot to the six-decimal accounting domain divides by `100`
and rounds down. Perp account summary values are already six-decimal USD values, as shown by the
committed [nonzero L1Read/Info differential](evidence/2026-07-18-runtime-probes.md). Implementations
MUST re-read and assert these properties during deployment; they are not inferred from the token
name.

### Required L1Read precompiles

The official interaction page says that **testnet** provides the reads and that their values match
HyperCore state when the EVM block is constructed. It also warns that invalid input consumes all gas
forwarded to the call frame; the documented cost is `2000 + 65 * (input_len + output_len)`. Every
read MUST use a gas-capped `staticcall` and checked decoding. Fixed returns require exact length.
Dynamic ABI returns require bounded canonical offsets/lengths, bounded total returndata,
non-overlapping tails, and complete consumption. Addresses and ABIs below are in the current
official attachment and pinned helper.

| Read                                 | Address and input                                | Output/accounting unit                                                                  | Testnet                                | Mainnet                                         |
| ------------------------------------ | ------------------------------------------------ | --------------------------------------------------------------------------------------- | -------------------------------------- | ----------------------------------------------- |
| USDC spot balance                    | `0x0801`, `(address user, uint64 token=0)`       | use `total`/`hold` at 8 Core decimals; `entryNtl` is excluded                           | Documented class; captured call passed | Captured call passed; official guarantee absent |
| Default-perp withdrawable diagnostic | `0x0803`, `(address user)`                       | `uint64`; 6 decimals                                                                    | Documented class; captured call passed | Captured call passed; official guarantee absent |
| Mark price                           | `0x0806`, `(uint32 readPerpIndex)`               | `uint64 / 10^(6-szDecimals)`                                                            | Documented; captured call passed       | Captured call passed; official guarantee absent |
| Oracle price                         | `0x0807`, `(uint32 readPerpIndex)`               | `uint64 / 10^(6-szDecimals)`                                                            | Documented; captured call passed       | Captured call passed; official guarantee absent |
| HyperCore L1 block                   | `0x0809`, no input                               | `uint64` block number                                                                   | Documented; captured call passed       | Captured call passed; official guarantee absent |
| Perp identity                        | `0x080a`, `(uint32 readPerpIndex)`               | coin, margin table, `szDecimals`, max leverage, isolation flag                          | Documented ABI; captured call passed   | Captured call passed; official guarantee absent |
| USDC token identity                  | `0x080c`, `(uint32 token=0)`                     | name, linked EVM contract, `szDecimals`, `weiDecimals`, extra decimals                  | Documented ABI; captured call passed   | Captured call passed; official guarantee absent |
| Best bid/offer                       | `0x080e`, `(uint32 coreAssetId)`                 | `(bid, ask) / 10^(6-szDecimals)` for perps                                              | Documented ABI; captured call passed   | Captured call passed; official guarantee absent |
| Per-DEX equity                       | `0x080f`, `(uint32 perpDexIndex, address user)`  | signed `accountValue`, `rawUsd`; unsigned margin/notional; 6 decimals                   | Documented ABI; captured call passed   | Captured call passed; official guarantee absent |
| Account activation                   | `0x0810`, `(address user)`                       | boolean                                                                                 | Documented ABI; captured call passed   | Captured call passed; official guarantee absent |
| HIP-3 position                       | `0x0813`, `(address user, uint32 readPerpIndex)` | signed size `/ 10^szDecimals`; entry notional/isolated USD at 6 decimals; leverage/mode | Documented ABI; captured call passed   | Captured call passed; official guarantee absent |

Legacy position precompile `0x0800` is forbidden: its historical narrow asset argument cannot safely
identify the required HIP-3 markets. CAKE MUST use `position2` at `0x0813` with a `uint32` read
index.

The pinned helper declares `tokenInfo` and `bbo` inputs as `uint64`, while the current official
attachment declares `uint32`. ABI encoding occupies one 32-byte word either way for CAKE's in-range
values, but the adapter MUST expose the current official `uint32` types and retain this discrepancy
as upgrade evidence rather than treating helper HEAD as protocol authority.

An independent [read-only probe capture](evidence/2026-07-18-runtime-probes.md) called every row on
both official RPCs. The CoreWriter had identical runtime on both networks, with keccak256
`0xba098fb2aaeb70bd4ec2ee44904a14009e95de0d93010f20026dcc1570e6a291`. Those observations establish
present bytecode/callability only. They do not override the official
[alpha-stage statement](https://hyperliquid.gitbook.io/hyperliquid-docs/hyperevm.md) that write
system contracts are not live on mainnet or extend a testnet read guarantee to mainnet.

### Required CoreWriter actions

CoreWriter input is version byte `1`, a big-endian `uint24` action ID, then raw ABI encoding. These
definitions come from the official
[action table](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore.md)
and pinned `CoreWriterLib.sol`.

|   ID | CAKE use                                                     | Exact fields                                                                                                       | Testnet                                                     | Mainnet                                                             |
| ---: | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------- |
|  `1` | Price-bounded IOC order                                      | `(uint32 coreAssetId, bool isBuy, uint64 limitPx, uint64 sz, bool reduceOnly, uint8 tif=3, uint128 cloid)`         | Documented; CAKE canary pending                             | **Launch blocked:** runtime exists but docs say writes are not live |
| `10` | Cancel known order by exchange ID                            | `(uint32 coreAssetId, uint64 oid)`                                                                                 | Documented                                                  | **Launch blocked**                                                  |
| `11` | Cancel known order by client ID                              | `(uint32 coreAssetId, uint128 cloid)`                                                                              | Documented                                                  | **Launch blocked**                                                  |
| `13` | Move USDC among spot, HIP-3 DEX, and the EVM system address  | `(address destination, address subAccount=0, uint32 sourceDex, uint32 destinationDex, uint64 token=0, uint64 wei)` | Documented; CAKE canary pending                             | **Launch blocked**                                                  |
| `16` | Explicitly disable general account abstraction for the vault | `(address user=vault, uint8 abstraction=1)`                                                                        | Documented in current GitBook Markdown; CAKE canary pending | **Launch blocked**                                                  |

Action `7`, `(uint64 ntl, bool toPerp)`, is allowed only for an explicitly configured default-perp
recovery path. It cannot route collateral to `xyz`, so the initial product uses action `13`. Current
action `16` sets the general abstraction mode; value `1` means `disabled`, which is required for
Standard. The pinned helper predates action `16` and MUST NOT be used to infer that it is
unsupported. Action `16` does not expose legacy HIP-3 DEX-abstraction state, leverage, or
isolated-margin configuration. CAKE will not add action `9` and delegate broad signing power to an
offchain API wallet. Before launch, Hyperliquid must document how a contract account is placed and
remains in Standard mode with DEX abstraction disabled and leverage configuration safe for
at-most-1x exposure, or expose the missing contract-native actions/reads.

For action `1`, both `limitPx` and `sz` equal `floor(human value * 1e8)` **after** the human order
has been rounded to valid tick and lot sizes. The official
[tick/lot rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size)
and `perpAssetInfo.szDecimals` are mandatory. An end-to-end canary must verify one minimum-size and
one representative-size order per distinct `szDecimals` before enabling an asset.

Action `13` USDC `wei` is eight-decimal Core token wei; action `7` `ntl` is six-decimal USD
notional. These units come from the official action ABI plus the captured token metadata and pinned
conversion library.

## Contract account activation and caller identity

HyperCore charges an
[activation gas fee](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee)
of one quote token on the first incoming transaction to a new Core account. An unactivated contract
cannot use CoreWriter. The official
[interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings)
is L1 block, EVM block, EVM-to-Core transfers, then CoreWriter actions; an account initialized by a
transfer in that same block is still rejected.

The deployment runbook is therefore:

1. Deploy the final immutable vault address.
2. From external deployment funds, send a nonzero non-USDC HyperCore HYPE transfer to that exact
   address in a prior block. No minimum transfer amount is assumed; archive the exact amount and
   successful activation response. The activation fee and HYPE come exclusively from the deployment
   sponsor, never vault USDC. Using HYPE avoids creating orphan USDC or a balance in an unvalued
   default-perp domain before the first CAKE share exists.
3. Wait for a later EVM block and require `coreUserExists(vault) == true`.
4. Submit action `16` from the vault with `user=vault` and `abstraction=disabled`; require its
   terminal consumption under the same rule as every other CoreWriter action. If setup is ambiguous,
   abandon this empty deployment rather than accept user funds.
5. Archive both official
   [Info API](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)
   responses: `userAbstraction(vault) == "disabled"` and `userDexAbstraction(vault) != true`
   (`false` or `null`). The first field alone does not distinguish legacy DEX abstraction. There is
   no onchain read of either mode, so this step cannot satisfy the launch gate without an official
   immutable or contract-native setup/verification procedure.
6. Archive every registry identity/decimal, run zero-risk/read canaries, then minimum-notional
   round-trip canaries.

The pinned helper revision explicitly removed the historical requirement to hold HYPE on HyperCore
for a non-HYPE Core-to-EVM transfer: CoreWriter gas is already paid on HyperEVM. Its stale inline
comment is not authoritative. No ongoing Core HYPE float is therefore required. The externally
donated activation HYPE, and any accidental HYPE, remain outside collateral and are valued at zero
in `totalAssets()`.

HyperCore attributes a CoreWriter action to the immediate EVM caller. Thus the vault itself MUST
call CoreWriter. A separately deployed adapter making a normal call would own the Core balances and
positions, breaking the custody and NAV model. Shared adapter code MAY be an internal library or
carefully audited delegatecall target, but the `RawAction` user must be the vault address.

## Write delay, order lifecycle, and confirmation

A successful EVM call only means CoreWriter burned gas and emitted `RawAction(user, data)`. It does
not mean the action was valid, executed, filled, canceled, or transferred. Official docs say **order
actions and vault transfers** are delayed “a few seconds” and appear first as enqueue and later as
execution; they do not explicitly extend that latency statement to action `13` or publish a maximum
delay/callback. The separate interaction-timing page places all CoreWriter processing after the EVM
block, and Core-to-EVM transfers are queued until the next EVM block. HyperCore execution has
one-block finality once committed, but every pre-commit interval remains unbounded by the published
contract interface.

CAKE uses this lifecycle:

| State                      | Evidence                                                                                                                                      | Permitted transition                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `NotSubmitted`             | No EVM transaction                                                                                                                            | Submit exactly once and persist its action hash/cloid          |
| `Enqueued`                 | Successful EVM receipt and matching `RawAction`                                                                                               | Stay pending; never account it as executed                     |
| `CorePending`              | Later L1 exists but expected state delta is absent; API may report unknown                                                                    | Wait or enter watchdog pause; do not infer rejection or retry  |
| `StateDeltaObserved`       | A later position or two-sided transfer delta is consistent with execution                                                                     | Remain pending until terminal-consumption semantics are proven |
| `TerminalReportedOffchain` | Node/API reports filled, canceled, or rejected                                                                                                | Operational alert only; the contract remains frozen            |
| `Confirmed`                | A strictly later snapshot proves state bounds **and** a production-supported contract-verifiable receipt proves the queued action is consumed | Advance one phase and checkpoint                               |
| `Ambiguous`                | Receipt is absent, or reads/API/node disagree or become unavailable                                                                           | Freeze indefinitely; explicit governance recovery only         |

The official
[`orderStatus` endpoint](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint)
reports open, filled, canceled, rejected, and detailed terminal causes by oid or cloid. It is
operational evidence, not onchain accounting authority. In particular, `unknownOid` while a delayed
action is pending is not rejection. Production operators SHOULD run the pinned node with
CoreWriter/system action, order-status, miscellaneous-event, and action-response indexing enabled.
There is no L1Read open-order set or cancel receipt. Normal CAKE operation never submits GTC/ALO;
actions `10`/`11` are recovery tools for a reported anomaly, not a way for the contract to prove
that no resting order exists.

Every order uses IOC, a nonzero deterministic cloid derived from chain ID, vault, rebalance ID,
phase, asset, and submission sequence, and a risk-bounded limit price. IOC prevents a _processed_
remainder from resting; it does not prove that a delayed action was processed. At most one
exposure-increasing CoreWriter action may be in flight across the entire vault, and no later
increase may be submitted until it is `Confirmed`. Transfers likewise have one unconfirmed action
and are never blindly retried. A watchdog may pause and alert, but MUST NOT convert elapsed time
into failure.

The published interface has no contract-readable order/action receipt, so the required `Confirmed`
transition for an increase or cancel is currently unimplementable. A no-fill/rejection can freeze
forever; offchain node/API evidence cannot authorize a permissionless keeper to resubmit. This is an
explicit production launch blocker. Reduce-only recovery MAY be resubmitted after a later position
read because HyperCore's reduce-only rule prevents both the old and new actions from crossing zero
or increasing exposure. That safety exception does not establish that either action is terminal.

## Canonical USDC and collateral flow

Circle's
[CoreDepositWallet interface](https://developers.circle.com/cctp/references/coredepositwallet-contract-interface)
requires calling `deposit`, `depositFor`, or `depositWithAuth`; a direct token transfer to the
wallet permanently strands funds. It accepts only destination `0` (default perps) or
`type(uint32).max` (spot); unsupported destinations are credited to spot. CAKE always enters through
spot, then uses action `13` for the selected HIP-3 DEX.

EVM to `xyz`:

1. Deposit/mint leaves native USDC idle in the vault.
2. A later keeper call freezes ERC-4626 mutations and records one coherent pre-action checkpoint.
3. The vault approves the exact amount, calls `CoreDepositWallet.deposit(amount, type(uint32).max)`,
   and clears the allowance. Its EVM balance is debited synchronously.
4. After a strictly later `l1BlockNumber`, `spotBalance(vault, 0)` must prove the corresponding Core
   spot credit. Until then, the amount is EVM-to-Core transit, never both EVM idle and Core spot.
5. The vault sends action `13` to itself with spot source, `xyz` destination, token `0`, and
   `amount * 100` Core wei.
6. A later spot `total` debit and six-decimal `rawUsd` credit must reconcile after eight-to-six
   conversion **and** the contract-verifiable terminal consumption rule must pass before any order
   is sent. State deltas alone do not waive that rule. Any concurrent funding/fee ledger delta
   requires a separately proven action response; if it cannot be decomposed, the transfer remains
   ambiguous. `accountValue` is an additional NAV sanity check, not transfer evidence, because PnL,
   funding, and fees can change it concurrently.

`xyz` to EVM:

1. Cancel known orders, send reduce-only IOC orders, and reconcile positions to the requested bound.
2. Use action `13` to move six-decimal perp collateral converted to eight-decimal Core wei from
   `xyz` to spot; verify the `rawUsd` debit and spot `total` credit in a later snapshot, plus
   contract-verifiable terminal consumption and a response for any concurrent ledger delta. Positive
   conversion dust stays on Core and is never rounded into an asset increase.
3. Use action `13` from spot to spot, destination `0x2000000000000000000000000000000000000000`,
   token `0`. The official
   [Core/EVM transfer rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers)
   credit only the action sender at the same EVM address.
4. Wait for the next EVM system transaction and prove the vault's native USDC balance increase
   **and** terminal consumption of the spot-to-EVM action. Operators correlate it with the official
   JSON-RPC `eth_getSystemTxsByBlockHash/Number` methods; the balance proof remains the accounting
   input. Until both proofs pass, the debited Core amount is Core-to-EVM transit and the operation
   remains frozen.

No phase may assume atomicity across these steps.

## Equity and ERC-4626 accounting

### Canonical equity

All internal equity terms are signed `int256` micro-USDC. `D_trade = {xyz}` is the only intended
trading domain, but it is **not** the NAV domain set. Let `D_NAV` be the complete set of every
default-perp or HIP-3 account domain that can hold vault-owned USDC collateral. Official
[Standard-mode semantics](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/account-abstraction-modes)
keep separate balances per DEX, so canonical equity is:

```text
Q = I_EVM
  + S_Core
  + sum(A_d for d in D_NAV)
  + R_pending
  + T_E2C + T_C2E
  - L_external

A_d = rawUsd_d + U_d
U_d = accountValue_d - rawUsd_d

therefore, operationally:

Q = I_EVM + S_Core + sum(accountValue_d for d in D_NAV) + R_pending
  + T_E2C + T_C2E - L_external
```

`D_NAV` cannot safely be replaced by `{xyz}`. Official
[action `13`](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore.md)
has an arbitrary destination and destination DEX, and Circle
[`depositFor`](https://developers.circle.com/cctp/references/coredepositwallet-contract-interface)
has an arbitrary recipient. The pinned helper's explicit
[cross-user test](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/test/unit-tests/HIP3Testing.t.sol#L158-L176)
and
[execution model](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/test/simulation/hyper-core/CoreExecution.sol#L433-L486)
corroborate that one user can credit another user's chosen perp domain. The published schemas expose
no receiver-side hook or opt-in. A third party can therefore donate USDC to the vault's default or
any registered USDC-collateral DEX. Such value is vault custody even though CAKE never requested it;
ignoring it would make `Q` non-canonical and could hide orphan equity or offsetting exposure.

The published L1Read interface exposes only per-DEX summaries and no complete DEX enumeration or
inbound allowlist. Since DEX creation is mutable, the contract cannot currently prove that `D_NAV`
is complete. This is an independent production launch blocker. Hyperliquid must provide a
contract-readable aggregate/all-domain USDC equity plus domain identities, a receiver-enforced
inbound-domain restriction, or another security-approved complete mechanism. An offchain monitor MAY
freeze after discovering an unexpected domain and the vault MAY terminally sweep it to an approved
domain, but monitoring cannot prove absence and is not permissionless NAV authority.

Hyperliquid's
[margining documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/margining) says
account value includes unrealized PnL. The pinned read ABI exposes signed `accountValue` and
`rawUsd`. The implementation MUST consume `accountValue` once; it MUST NOT add independently
reconstructed unrealized PnL to it.

| Term             | Exact definition and exclusions                                                                                                                                                                    |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `I_EVM`          | Full native canonical USDC `balanceOf(vault)`, six decimals. Reserves constrain liquidity or appear in `L_external`; they are not silently subtracted here                                         |
| `S_Core`         | `floor(spotBalance(vault,0).total / 100)`; `hold` is a subset/encumbrance and is neither added nor subtracted                                                                                      |
| `A_d`            | Signed six-decimal `accountMarginSummary(d,vault).accountValue`, including settled collateral and unrealized PnL                                                                                   |
| `R_pending`      | Only vested, non-forfeitable, protocol-owned USDC rewards proven by an official onchain read and absent from every other term. No such required read exists, so this is exactly zero until claimed |
| `T_E2C`, `T_C2E` | A transfer amount only after its source is demonstrably debited and before its destination is credited. Enqueue alone creates no transit asset                                                     |
| `L_external`     | Fixed obligations not already netted into account value, such as burned-share claims or cash-denominated accrued fees                                                                              |

Funding, realized trading fees, and rewards already posted into `accountValue`, Core spot, or EVM
USDC are not pending rewards. `marginUsed`, position notional, spot `hold`, and open orders are
encumbrances, not additional liabilities. Externally donated activation or accidental HYPE is not
required for ongoing CoreWriter gas, is deliberately valued at zero, and is excluded from every
term. Fee shares dilute holders and create no cash liability. If any future mechanism burns shares
before funding a withdrawal, that fixed USDC claim must be added to `L_external`; the selected queue
avoids that design.

### Coherent checkpoints and failure states

The vault stores the last complete valuation, observed L1 block, EVM block, registry hash,
custody-domain commitment, and status. A valid NAV-critical live read set is `l1BlockNumber`, USDC
`spotBalance`, and either one authenticated aggregate summary or an `accountMarginSummary` for
**every member of a provably complete `D_NAV`**. Together with the local EVM balance, transit
ledger, and liabilities, these are sufficient for `Q`; per-asset mark, oracle, BBO, identity, and
position reads are risk/phase checks and are not redundantly added to NAV. A live valuation is
complete only when every NAV-critical read succeeds with valid returndata in the same EVM
transaction, the domain set is proven complete, and no Core phase is pending. There is no safe
partially observed NAV batch. With the current interface that completeness proof is unavailable, so
a known-domain scan is diagnostic only and public ERC-4626 mutations remain disabled.

The L1Read ABI exposes no oracle update timestamp, so the contract cannot prove wall-clock price
freshness. A zero/failed price, identity mismatch, delisted or halted market reported by the
approved registry process, or an expired external freshness policy places the vault in `StalePrice`.
Mainnet launch is blocked until security review accepts a concrete freshness source and maximum age;
the fallback is the last coherent checkpoint, not a guessed price.

HyperEVM's official
[dual-block architecture](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture.md)
currently gives fast blocks a 3,000,000 gas limit and slow blocks a 30,000,000 limit; the exact
Markdown response is pinned in the evidence bundle because the HTML renderer served an older
2,000,000 value during review. A 68-asset scan of mark, oracle, position, and identity reads exceeds
the current fast-block limit using the documented precompile formula even before vault overhead.
Consequently:

- user ERC-4626 calls MUST use an authenticated aggregate or a complete bounded `D_NAV` scan and fit
  a measured fast-block budget with at least 30% gas headroom; the current interface does not meet
  this condition;
- a Core phase reads only the affected asset(s), never all 68;
- registry/risk verification is explicitly batched and cannot be represented as one atomic market
  snapshot; and
- any design that requires an atomic full-universe scan must first obtain a contract-native
  big-block configuration procedure and measure worst-case gas.

Big-block selection is itself a HyperCore user setting with no listed CoreWriter action, so it is
not assumed by this ADR.

ERC-4626 requires [`totalAssets()` not to revert](https://eips.ethereum.org/EIPS/eip-4626). It
attempts a gas-capped complete live valuation and otherwise returns the last checkpoint.
`Fresh empty` is not inferred from net `Q == 0`: deployment first builds an `EmptyCertified` record
under the frozen registry by proving zero EVM USDC, zero Core USDC total/hold, zero `rawUsd` and
`accountValue` in every member of a provably complete `D_NAV`, zero
transit/rewards/liabilities/reserves, no pending action, and a zero `position2` result for every
registry asset in a batched bootstrap scan. The certificate is invalidated by any registry change or
Core action. The final complete NAV-critical checkpoint must still show every aggregate component
zero before the first deposit. Excluded activation HYPE may remain because it cannot offset a USDC
term and is valued at zero.

| State                                                                 | `totalAssets()`                                             | `max*` behavior                                                   | Mutating ERC-4626 calls                                                    |
| --------------------------------------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Fresh, active, `Q > 0`, `S > 0`                                       | `uint256(Q)`, rounded down                                  | Exact policy/liquidity limits                                     | Allowed using that same snapshot                                           |
| Fresh empty (`Active`), `S == 0` and valid `EmptyCertified`           | `0`                                                         | Deposit/mint use the cap equations below; withdraw/redeem are `0` | Deposit and mint only, using normal virtual conversions                    |
| Orphaned equity, `Q > 0`, `S == 0`                                    | `uint256(Q)`                                                | `0`                                                               | Revert `OrphanedEquity` until explicit recovery allocates it               |
| Zero-supply encumbered, `Q == 0`, `S == 0`, no valid `EmptyCertified` | `0`                                                         | `0`                                                               | Standard flows revert `ZeroSupplyEncumbered`; claims/recovery may continue |
| Core action pending                                                   | Last finalized coherent value                               | `0`                                                               | Revert `CoreOperationPending`                                              |
| Stale checkpoint or price                                             | Last complete checkpoint                                    | `0`                                                               | Revert `ValuationStale`                                                    |
| Required precompile unavailable/malformed                             | Last complete checkpoint; never zero out known Core custody | `0`                                                               | Revert `ValuationUnavailable`                                              |
| Underwater, `Q < 0`, or `Q == 0` with `S > 0`                         | `0`                                                         | `0`                                                               | Revert `VaultInsolvent`                                                    |
| Before bootstrap checkpoint                                           | `0`                                                         | `0`                                                               | Revert `VaultNotBootstrapped`                                              |

The live attempt uses non-reverting checked helpers for every decode, decimal conversion, signed
addition/subtraction, and cast. Each term is bounded before accumulation. Malformed data, narrowing
failure, or arithmetic overflow marks that attempt Unavailable and returns the checkpoint; a bare
Solidity checked expression must not escape and violate the no-revert requirement.

When `Q < 0`, or `Q == 0` with nonzero supply, conversions to assets return zero; conversions from
assets also return zero and deposits stay disabled. The fresh empty `Q == S == 0` state is the
intentional exception that permits the first deposit after a coherent bootstrap checkpoint and
`EmptyCertified` proof. Offsetting assets, liabilities, or positions never qualify merely because
their net is zero. A separate governance recapitalization/liquidation procedure is required so new
depositors cannot accidentally recapitalize legacy shares.

Rounding always favors the existing vault:

- positive assets, positive PnL, and final positive equity round toward zero;
- negative PnL and liabilities round away from zero;
- Core spot eight-to-six decimal conversion rounds down;
- `convertToShares`, `convertToAssets`, `previewDeposit`, and `previewRedeem` round down;
- `previewMint` and `previewWithdraw` round up;
- overflow-safe 512-bit `mulDiv` is required; narrowing signed/unsigned casts occur only after
  bounds checks.

CAKE fixes asset decimals at 6, share decimals at 18, and OpenZeppelin `_decimalsOffset()` at `12`.
Let `V = 10^12`, `A = totalAssets()`, and `S` be actual supply. Except for the underwater rule
above, the pinned OpenZeppelin virtual-asset/share conversion is normative:

```text
convertToShares(assets) = floor(assets * (S + V) / (A + 1))
convertToAssets(shares) = floor(shares * (A + 1) / (S + V))
```

`convertTo*` is the ERC-4626 average-rate view and does not simulate an uncrystallized performance
fee. A separate `pendingFeeShares()` exposes that dilution. In Fresh active or Fresh empty state,
every `preview*` and `max*` first simulates the pre-flow fee and substitutes `S_f = S + feeShares`;
deposit/redeem then use floor and mint/withdraw use ceil. In paused states, conversions and previews
remain non-reverting estimates against the exposed checkpoint, without crystallizing a forbidden
stale/pending fee. They do not return zero merely because mutations are disabled; limits are
expressed by the four `max*` methods.

### Synchronous ERC-4626 over asynchronous custody

Standard methods never enqueue a transfer or trade required for their own completion:

- `deposit`/`mint` require Fresh active or Fresh empty plus a complete valuation, accept USDC, and
  mint synchronously. New USDC remains idle until a separate keeper phase.
- `withdraw`/`redeem` require Active and enough unreserved EVM USDC. They burn and transfer the full
  amount in one transaction or revert.
- During any bridge, order, cancel, partial fill, or rebalance phase, all four `max*` values are
  zero and all standard mutations revert.
- A nonstandard `requestRedeem` locks shares without burning them. The holder retains NAV exposure
  until Core liquidity returns. While the vault is still frozen, `settleQueueBatch` processes strict
  FIFO: crystallize the fee, value the head request at then-current NAV, burn its escrowed shares,
  and convert it into an equal fixed USDC claim. It increments both `reservedFixedUSDC` and
  `L_external` and applies the same post-flow HWM update. It stops rather than skip an unfundable
  head. `claim` later transfers that ring-fenced amount and decrements both terms. Thus ordinary
  redeemers cannot front-run returned queue liquidity.

`reservedFixedUSDC` is exactly the EVM-funded sum of settled, unclaimed fixed claims and is zero for
merely escrowed share requests. Define `freeIdle = max(I_EVM - reservedFixedUSDC, 0)`. In Fresh
active or Fresh empty state, after simulating fee shares, let `C` be the immutable protocol-wide
deposit cap in micro-USDC. Deployment MUST choose `0 < C <= type(int256).max` and prove that the
tighter accounting-term bounds cannot reach signed overflow. There is no uncapped sentinel. Also let
`locked(owner)` be requested shares still attributed to the owner by the chosen escrow
representation; it is zero when escrow transfers those shares out of the owner's ERC-20 balance. If
`S > type(uint256).max - V` or simulated `feeShares > (type(uint256).max - V) - S`, all maxima are
zero and mutations revert `ShareSupplyExhausted`; `totalAssets()` remains available. The tighter
`type(uint256).max - V` supply limit ensures the OpenZeppelin virtual-share denominator itself
cannot overflow. Otherwise:

```text
n = A + 1
d = S_f + V
unlockedBeforeFee(owner) = balanceOf(owner) - locked(owner)
unlocked(owner) = unlockedBeforeFee(owner)
                + (owner == feeRecipient ? feeShares : 0)
capHeadroom = C > A ? C - A : 0
shareRoom = (type(uint256).max - V) - S_f

liquidityShareLimit = ceilDiv((freeIdle + 1) * d, n) - 1
depositShareLimit = shareRoom == 0
                  ? 0
                  : ceilDiv((shareRoom + 1) * n, d) - 1
maxRedeem(owner) = min(unlocked(owner), liquidityShareLimit)
maxWithdraw(owner) = min(freeIdle, floor(unlocked(owner) * n / d))
maxDeposit(receiver) = receiver == address(0)
                     ? 0
                     : min(capHeadroom, depositShareLimit)
maxMint(receiver) = receiver == address(0)
                  ? 0
                  : min(shareRoom, floor(capHeadroom * d / n))
```

These are the exact inverses of `previewRedeem(x) = floor(x * n / d)` and
`previewWithdraw(a) = ceil(a * d / n)`, and of `previewDeposit(a) = floor(a * d / n)` under
remaining share capacity and `previewMint(x) = ceil(x * n / d)` under the asset cap. Including
simulated fee shares in the fee recipient's unlocked balance makes its maximum match the same
transaction's pre-flow crystallization. The conceptual `shareRoom + 1` is evaluated in 512-bit
space, so the full-`uint256` case neither wraps nor reverts. All additions/products use bounded
512-bit arithmetic. There is no unstated per-receiver policy. All four maxima are zero outside Fresh
active or Fresh empty state, and the empty state's withdrawal/redeem maxima are zero.

## Performance fee decision

The ambiguous “10 bps performance/rebalance fee” is defined as a performance fee, not a turnover
fee:

> CAKE charges 10 basis points (0.10%) of incremental per-share equity above the prior post-fee
> high-water mark. Rebalance completion is a crystallization event, not the fee base.

It is never charged on AUM, deposits/withdrawals, gross traded notional, turnover, each profitable
leg, recovery below the prior high-water mark, or an incomplete/failed/pending rebalance.

Let `E` be fresh pre-fee equity in micro-USDC, `S` actual pre-fee share supply, `H` the prior
post-fee micro-USDC-per-share-base-unit high-water mark scaled by `RAY = 1e27`, and
`b = 10 / 10_000`. `H` is an unsigned 512-bit integer stored canonically as two `uint256` limbs, not
a narrowing `uint256`:

Fee accounting deliberately uses actual equity and actual supply; the ERC-4626 virtual asset/share
terms do not earn or pay a fee.

```text
currentMark = ceil(E * RAY / S)

if H >= currentMark:
    hurdleAssets = E
    gainAssets = 0
else:
    hurdleAssets = ceil(H * S / RAY)
    gainAssets = E - hurdleAssets

feeAssets    = floor(gainAssets * 10 / 10_000)

feeShares = floor(feeAssets * S / (E - feeAssets))

mint feeShares to feeRecipient

H_new = max(H, ceil(E * RAY / (S + feeShares)))
```

The share equation ensures the post-mint value of fee shares does not exceed `feeAssets`; flooring
prevents overcharging. Ceiling `H_new` prevents a repeated dust charge at unchanged NAV. Since
`E <= type(int256).max`, every `E * RAY` fits 512 bits. The compare-first branch is normative: only
when `H < ceil(E * RAY / S)` may the implementation multiply `H * S`; that branch proves
`H * S < E * RAY`, so the product also fits 512 bits and the hurdle fits `uint256`. No 512-bit value
is silently saturated or narrowed. Crystallization occurs (1) after a multi-phase rebalance is fully
confirmed, as part of its atomic final checkpoint, and (2) immediately before every deposit, mint,
withdraw, or redeem, preventing flow-based fee evasion. Previews simulate the same crystallization.

Immediately after each user flow, actual post-flow equity and supply raise the mark without a second
fee:

```text
H_afterFlow = max(H_new, ceil(E_afterFlow * RAY / S_afterFlow))
              when S_afterFlow > 0
```

The post-flow candidate uses the same 512-bit numerator and canonical two-limb comparison/storage.
This prevents ERC-4626 mint/burn rounding from being misclassified as later performance. At genesis
(`S == 0`) the fee is zero and the first post-deposit NAV/share initializes `H`. If supply returns
to zero, all transit and liabilities must first resolve; the vault resets `H` only when equity is
also zero, and new deposits still wait for a rebuilt `EmptyCertified` proof. Positive orphaned
equity disables deposits until an explicit recovery allocates it. The nonzero fee recipient is
immutable, cannot be the vault, and is fixed at deployment. Losses never lower `H`. No fee can
crystallize while pending, stale, unavailable, or underwater. The event records `E`, `S`, old/new
`H` high/low limbs, gain, fee assets, fee shares, and observed L1 block.

## Voting epochs and target construction

The following is the canonical governance rule, subject to the independent signoff at the end of
this ADR.

### Epochs, eligibility, and reuse prevention

- Epochs are non-overlapping 24-hour voting windows with exclusive end:
  `start <= block.timestamp < start + 86_400`.
- A new epoch opens only after the prior epoch's rebalance is confirmed and the vault is Active.
- At open, freeze `snapshotBlock = block.number - 1`,
  `snapshotTotalSupply = getPastTotalSupply(snapshotBlock)`, the asset registry, one-and-only-one
  layer membership per asset, base targets, epoch-eligibility flags, per-asset caps, and
  configuration hash.
- Vote power has a one-epoch warm-up:
  `power(v) = min(getPastVotes(v, eligibilityBlock), getPastVotes(v, snapshotBlock))`, where
  `eligibilityBlock` is the prior epoch's snapshot. Genesis records an eligibility checkpoint and
  waits at least 24 hours before opening epoch 1. This prevents the same transferred/delegated
  shares from voting at two addresses and raises the cost of snapshot flash borrowing.
- Each voter has one replaceable full-vector ballot. Replacement atomically subtracts its prior
  numerators before adding the new values. Revocation before close removes both its numerator and
  participating power.
- Unique participating power is counted once. An explicit all-zero abstention counts toward quorum
  but contributes zero numerators.
- Quorum is exactly 10%, evaluated without an overflowing cross-product:

```text
participationPower >= ceilDiv(snapshotTotalSupply, 10)
```

Zero supply, zero participation, or failed quorum produces the masked frozen base targets.
Historical `ERC20Votes` checkpoints are mandatory; current balances must never determine an open
epoch.

### Layer and asset precedence

Each ballot has five signed layer signals in `[-10_000, 10_000]` bps and sparse asset overrides with
an explicit `hasOverride` bit. For voter `v`, asset `a`:

```text
x[v,a] = override[v,a]                  if hasOverride[v,a]
         layerSignal[v, layer(a)]       otherwise

S[a] = truncTowardZero(sum(power[v] * x[v,a]) / participationPower)
```

An asset override **replaces** its layer value; it is not additive. Explicit zero neutralizes the
layer signal for that asset. “Apply to layer” clears all asset overrides in that layer. The
gas-efficient equivalent is:

```text
layerNumerator[L] = sum(power[v] * layerSignal[v,L])
overrideDelta[a]  = sum_override(power[v] *
                     (override[v,a] - layerSignal[v,layer(a)]))
assetNumerator[a] = layerNumerator[layer(a)] + overrideDelta[a]
```

At epoch open, require `snapshotTotalSupply <= floor(type(int256).max / 30_000)`. Power is counted
once and cannot exceed snapshot supply. All layer, override-delta, asset, and participation
accumulators use checked signed `int256`; every multiply and add is bounds-checked before storage. A
zero denominator takes the no-quorum path. This bound covers the optimized intermediate delta range
of plus/minus 20,000 per unit of power as well as its checked combination with a layer numerator.

### Quorum result and 70/30 blend

CAKE is long-only. Let `base[a]` be the frozen target in bps of equity, with
`0 <= base[a] <= 10_000` and `sum(base) <= 10_000`. A zero-base asset cannot be introduced by a
vote. Positive signals increase a long target and negative signals reduce it:

```text
crowdProposal[a] = base[a]
                 + trunc0(base[a] * S[a] / 10_000)

preRiskTarget[a] = trunc0(
    (7_000 * base[a] + 3_000 * crowdProposal[a]) / 10_000
)

effectiveAvailable[a] = epochEligible[a] && liveAvailable[a]
capped[a] = effectiveAvailable[a]
          ? min(preRiskTarget[a], perAssetCap[a])
          : 0

G = sum(capped)
finalTarget[a] = G > 10_000 ? floor(capped[a] * 10_000 / G) : capped[a]
idleUsdcTarget = 10_000 - sum(finalTarget)
```

Crowd influence is bounded to 70%–130% of base. Neutral or no quorum starts from base. Checked
arithmetic or 512-bit `mulDiv` is used for every target product; all intermediate targets must
remain in `[0, 20_000]`. A live safety mask may change only `true -> false` during an epoch, so a
market can be disabled immediately but never enabled until the next snapshot. An unavailable asset
is zero and its weight is not scaled into the survivors; only an aggregate target above the 100%
gross cap is scaled downward. Per-asset and 100% gross caps therefore apply after blending, all
division floors, and every residual basis point remains explicitly idle USDC.

### Active-set selection and the two-asset layer cap

A layer holds **at most 2 assets with nonzero `targetWeightBps`** at any time
(`MAX_ACTIVE_PER_LAYER = 2`). All 68 registered assets remain voter-eligible candidates; the assets
outside the active set simply carry zero weight.

At each epoch the vote→plan composer selects each layer's active set by ranking the layer's
candidates by crowd conviction `|rawBiasBps|` (from `CrowdVoting.getAssetAggregate`, quorum-gated
`qualifiedBiasBps`), sign preserved so a long conviction and a short conviction compete on
magnitude. Ties break to the lower registry asset id. Assets with zero participation rank below any
voted asset. The top 2 per layer receive the layer's weight budget; every other candidate is set to
zero. When a layer has no qualifying asset votes, the registry's current target vector stands
(initially the 2 defaults per layer committed in the canonical manifest).

The asset registry enforces the cap atomically for every weight source — constructor initialization
and the delayed `scheduleTargetWeights`/`executeTargetWeights` path alike revert with
`TooManyActiveAssetsInLayer` when a vector activates a third asset in any layer. The ranking and
composition pipeline itself is the unbuilt vote→plan composer seam tracked in `TEST_MATRIX.md`; this
rule is part of its contract, and the registry cap is the on-chain backstop that makes the rule hold
no matter which composer or admin flow proposes the vector.

## Asset universe, availability, and canonical indexes

Issue #5 specifies only layer counts — ENERGY 6, CHIPS 21, INFRASTRUCTURE 18, MODELS 9, APPLICATIONS
14 — totaling 68. All 68 are **registered candidates**; at most 2 per layer are **active** (nonzero
`targetWeightBps`) at any time under the `MAX_ACTIVE_PER_LAYER` cap, chosen per epoch by the
crowd-signal selection rule in "Active-set selection and the two-asset layer cap" above. The
remaining candidates stay registered and voter-eligible at zero weight. The baseline repository and
issue bodies contain no product-approved names or layer mapping. The current testnet `xyz` universe
also happens to contain 68 names, but treating coincidence as the requested catalog would be an
unauditable product decision. The snapshot below is feasibility evidence, **not the adopted CAKE
universe**.

Hyperliquid's official
[asset-ID rule](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids) and
pinned
[HIP-3 test](https://github.com/hyperliquid-dev/hyper-evm-lib/blob/6abf28fca081f56c43b0f94af23699f1b43d2329/test/unit-tests/HIP3Testing.t.sol)
require two different `uint32` identifiers:

```text
readPerpIndex = perpDexIndex * 10_000 + indexInDexMeta
coreAssetId   = 100_000 + readPerpIndex
```

`markPx`, `oraclePx`, `perpAssetInfo`, and `position2` take `readPerpIndex`. CoreWriter
orders/cancels, the Info API order asset, and BBO take `coreAssetId`. Mainnet `xyz` was DEX index
`1`; testnet `xyz` was DEX index `65`. These are network-specific mutable metadata, not global
constants. A single `uint16 perpIndex` is invalid: testnet read IDs and all action IDs exceed
`uint16`.

The committed official Info API [mainnet metadata](evidence/2026-07-18-mainnet-xyz-meta.json),
[testnet metadata](evidence/2026-07-18-testnet-xyz-meta.json), and
[DEX-index projection](evidence/2026-07-18-xyz-dex-indexes.json), with the
[complete ordered DEX-name proof](evidence/2026-07-18-perp-dex-order.json), were captured at
2026-07-18T19:21:27Z. Full responses were canonicalized with `jq -cS .` plus a trailing LF:

- mainnet `{"type":"meta","dex":"xyz"}` SHA-256
  `9e7c0c1ca19ddf2f6c0bd45a5968fbb3d093755b2147b34968619de96684de29`;
- testnet equivalent SHA-256 `d16f460e77193351c017a94b6ecbd2d95f1a8cc4de8d827352a7e034b50196c8`.

The complete mainnet/testnet `perpDexs` response hashes were respectively
`5e7f7cdefc84de177b83eb3415fc6747d5519c4b7fc4319741c0cf7d2bd16dda` and
`5139d3034a3c78a19a998a9b2a72d4aea4be6d74df5c5d8d66988c1a1c4c6791`; the committed projection
preserves the selected entries and request.

At that snapshot, 61/68 names were active on mainnet and 37/68 on testnet. “Active” is metadata
availability, not sufficient liquidity or oracle safety. `szD` is `szDecimals`; mark/oracle divisors
are `10^(6-szD)`. The read/action columns are canonical only for this captured metadata:

For CAKE's Standard/cross-only design, define snapshot structural availability as
`isDelisted != true && onlyIsolated != true`. Only 16/68 selected names on mainnet and 10/68 on
testnet passed even that preliminary filter:

- Mainnet: `XYZ100` (`10000/110000`), `TSLA` (`10001/110001`), `NVDA` (`10002/110002`), `GOLD`
  (`10003/110003`), `META` (`10008/110008`), `AAPL` (`10009/110009`), `MSFT` (`10010/110010`),
  `GOOGL` (`10012/110012`), `AMZN` (`10013/110013`), `MU` (`10015/110015`), `SNDK` (`10016/110016`),
  `SKHX` (`10022/110022`), `SILVER` (`10026/110026`), `CL` (`10029/110029`), `BRENTOIL`
  (`10049/110049`), and `SP500` (`10052/110052`).
- Testnet: `XYZ100` (`650000/750000`), `TSLA` (`650001/750001`), `NVDA` (`650002/750002`), `GOLD`
  (`650003/750003`), `PLTR` (`650006/750006`), `META` (`650008/750008`), `AAPL` (`650009/750009`),
  `MSFT` (`650010/750010`), `GOOGL` (`650012/750012`), and `AMZN` (`650013/750013`).

Every other row below was structurally unavailable: a row marked `delisted` failed `isDelisted`,
while a row marked `active` but absent from the lists above reported `onlyIsolated=true`. Passing
this filter still does not establish liquidity, oracle quality, product approval, or live
availability, so none of these markets is enabled merely by appearing in a list.

|   # | Coin            | szD |    Test read/action | Test     |   Main read/action | Main     |
| --: | --------------- | --: | ------------------: | -------- | -----------------: | -------- |
|   1 | `xyz:XYZ100`    |   4 | `650000` / `750000` | active   | `10000` / `110000` | active   |
|   2 | `xyz:TSLA`      |   3 | `650001` / `750001` | active   | `10001` / `110001` | active   |
|   3 | `xyz:NVDA`      |   3 | `650002` / `750002` | active   | `10002` / `110002` | active   |
|   4 | `xyz:GOLD`      |   4 | `650003` / `750003` | active   | `10003` / `110003` | active   |
|   5 | `xyz:HOOD`      |   3 | `650004` / `750004` | active   | `10004` / `110004` | active   |
|   6 | `xyz:INTC`      |   2 | `650005` / `750005` | active   | `10005` / `110005` | active   |
|   7 | `xyz:PLTR`      |   3 | `650006` / `750006` | active   | `10006` / `110006` | active   |
|   8 | `xyz:COIN`      |   3 | `650007` / `750007` | active   | `10007` / `110007` | active   |
|   9 | `xyz:META`      |   3 | `650008` / `750008` | active   | `10008` / `110008` | active   |
|  10 | `xyz:AAPL`      |   3 | `650009` / `750009` | active   | `10009` / `110009` | active   |
|  11 | `xyz:MSFT`      |   3 | `650010` / `750010` | active   | `10010` / `110010` | active   |
|  12 | `xyz:ORCL`      |   3 | `650011` / `750011` | active   | `10011` / `110011` | active   |
|  13 | `xyz:GOOGL`     |   3 | `650012` / `750012` | active   | `10012` / `110012` | active   |
|  14 | `xyz:AMZN`      |   3 | `650013` / `750013` | active   | `10013` / `110013` | active   |
|  15 | `xyz:AMD`       |   3 | `650014` / `750014` | active   | `10014` / `110014` | active   |
|  16 | `xyz:MU`        |   3 | `650015` / `750015` | active   | `10015` / `110015` | active   |
|  17 | `xyz:SNDK`      |   3 | `650016` / `750016` | active   | `10016` / `110016` | active   |
|  18 | `xyz:MSTR`      |   3 | `650017` / `750017` | active   | `10017` / `110017` | active   |
|  19 | `xyz:CRCL`      |   3 | `650018` / `750018` | active   | `10018` / `110018` | active   |
|  20 | `xyz:NFLX`      |   3 | `650019` / `750019` | active   | `10019` / `110019` | active   |
|  21 | `xyz:COST`      |   4 | `650020` / `750020` | active   | `10020` / `110020` | active   |
|  22 | `xyz:LLY`       |   4 | `650021` / `750021` | active   | `10021` / `110021` | active   |
|  23 | `xyz:SKHX`      |   3 | `650022` / `750022` | active   | `10022` / `110022` | active   |
|  24 | `xyz:TSM`       |   3 | `650023` / `750023` | active   | `10023` / `110023` | active   |
|  25 | `xyz:JPY`       |   2 | `650024` / `750024` | active   | `10024` / `110024` | active   |
|  26 | `xyz:EUR`       |   1 | `650025` / `750025` | active   | `10025` / `110025` | active   |
|  27 | `xyz:SILVER`    |   2 | `650026` / `750026` | active   | `10026` / `110026` | active   |
|  28 | `xyz:RIVN`      |   2 | `650027` / `750027` | active   | `10027` / `110027` | active   |
|  29 | `xyz:BABA`      |   3 | `650028` / `750028` | active   | `10028` / `110028` | active   |
|  30 | `xyz:CL`        |   3 | `650029` / `750029` | active   | `10029` / `110029` | active   |
|  31 | `xyz:COPPER`    |   2 | `650030` / `750030` | active   | `10030` / `110030` | active   |
|  32 | `xyz:NATGAS`    |   1 | `650031` / `750031` | active   | `10031` / `110031` | active   |
|  33 | `xyz:URANIUM`   |   3 | `650032` / `750032` | delisted | `10032` / `110032` | delisted |
|  34 | `xyz:ALUMINIUM` |   4 | `650033` / `750033` | delisted | `10033` / `110033` | delisted |
|  35 | `xyz:SMSN`      |   3 | `650034` / `750034` | active   | `10034` / `110034` | active   |
|  36 | `xyz:PLATINUM`  |   4 | `650035` / `750035` | active   | `10035` / `110035` | active   |
|  37 | `xyz:USAR`      |   2 | `650036` / `750036` | active   | `10036` / `110036` | active   |
|  38 | `xyz:CRWV`      |   2 | `650037` / `750037` | active   | `10037` / `110037` | active   |
|  39 | `xyz:URNM`      |   2 | `650038` / `750038` | delisted | `10038` / `110038` | active   |
|  40 | `xyz:PALLADIUM` |   4 | `650039` / `750039` | delisted | `10039` / `110039` | active   |
|  41 | `xyz:DXY`       |   2 | `650040` / `750040` | delisted | `10040` / `110040` | delisted |
|  42 | `xyz:GME`       |   2 | `650041` / `750041` | delisted | `10041` / `110041` | active   |
|  43 | `xyz:KR200`     |   4 | `650042` / `750042` | delisted | `10042` / `110042` | active   |
|  44 | `xyz:SOFTBANK`  |   3 | `650043` / `750043` | delisted | `10043` / `110043` | active   |
|  45 | `xyz:JP225`     |   5 | `650044` / `750044` | delisted | `10044` / `110044` | active   |
|  46 | `xyz:HYUNDAI`   |   3 | `650045` / `750045` | delisted | `10045` / `110045` | active   |
|  47 | `xyz:KIOXIA`    |   3 | `650046` / `750046` | delisted | `10046` / `110046` | active   |
|  48 | `xyz:EWY`       |   3 | `650047` / `750047` | delisted | `10047` / `110047` | active   |
|  49 | `xyz:EWJ`       |   3 | `650048` / `750048` | delisted | `10048` / `110048` | active   |
|  50 | `xyz:BRENTOIL`  |   2 | `650049` / `750049` | delisted | `10049` / `110049` | active   |
|  51 | `xyz:VIX`       |   2 | `650050` / `750050` | active   | `10050` / `110050` | delisted |
|  52 | `xyz:HIMS`      |   2 | `650051` / `750051` | delisted | `10051` / `110051` | active   |
|  53 | `xyz:SP500`     |   3 | `650052` / `750052` | delisted | `10052` / `110052` | active   |
|  54 | `xyz:DKNG`      |   2 | `650053` / `750053` | delisted | `10053` / `110053` | active   |
|  55 | `xyz:LITE`      |   3 | `650054` / `750054` | delisted | `10054` / `110054` | active   |
|  56 | `xyz:CORN`      |   0 | `650055` / `750055` | delisted | `10055` / `110055` | delisted |
|  57 | `xyz:XLE`       |   2 | `650056` / `750056` | delisted | `10056` / `110056` | active   |
|  58 | `xyz:WHEAT`     |   0 | `650057` / `750057` | delisted | `10057` / `110057` | delisted |
|  59 | `xyz:TTF`       |   1 | `650058` / `750058` | delisted | `10058` / `110058` | delisted |
|  60 | `xyz:BX`        |   2 | `650059` / `750059` | delisted | `10059` / `110059` | active   |
|  61 | `xyz:PURRDAT`   |   0 | `650060` / `750060` | delisted | `10060` / `110060` | active   |
|  62 | `xyz:MRVL`      |   2 | `650061` / `750061` | delisted | `10061` / `110061` | active   |
|  63 | `xyz:RKLB`      |   2 | `650062` / `750062` | delisted | `10062` / `110062` | active   |
|  64 | `xyz:BIRD`      |   1 | `650063` / `750063` | delisted | `10063` / `110063` | active   |
|  65 | `xyz:IBM`       |   2 | `650064` / `750064` | delisted | `10083` / `110083` | active   |
|  66 | `xyz:AVGO`      |   2 | `650065` / `750065` | delisted | `10084` / `110084` | active   |
|  67 | `xyz:NOW`       |   2 | `650066` / `750066` | delisted | `10085` / `110085` | active   |
|  68 | `xyz:NBIS`      |   2 | `650067` / `750067` | delisted | `10086` / `110086` | active   |

The production registry MUST store, per chain and stable CAKE asset ID: DEX name, coin, DEX index,
index within metadata, `readPerpIndex`, `coreAssetId`, `szDecimals`, margin mode, max leverage,
delisted flag, collateral token, layer, and snapshot hash. At deployment and every registry change
it MUST assert `perpAssetInfo(readPerpIndex).coin`, decimals, DEX collateral token `0`, and all
derived IDs. A missing, delisted, halted, identity-mismatched, non-USDC, or insufficient-liquidity
market has desired target zero. A market reporting `onlyIsolated` or a held position reporting
`isIsolated` is likewise unavailable and makes valuation stale until safely closed. If no position
exists, its allocation remains USDC. If exposure already exists and cannot be closed, the actual
position remains in `accountValue`, the vault becomes stale/frozen, and it MUST NOT relabel that
exposure as USDC. Never substitute another ticker, redistribute its target, or report nonexistent
exposure.

Because the approved 68-name catalog and layer map are absent, completing the canonical CAKE
manifest is an explicit product launch blocker.

## Required sequences

### Deposit and later collateral deployment

```mermaid
sequenceDiagram
    actor User
    participant Vault as CAKE vault
    participant USDC
    actor Keeper
    participant CDW as CoreDepositWallet
    participant Core as HyperCore

    User->>Vault: deposit(assets, receiver)
    Vault->>Core: gas-capped complete L1Read valuation
    Core-->>Vault: coherent snapshot or revert mutation
    Vault->>Vault: crystallize earned performance fee
    Vault->>USDC: transferFrom(user, vault, assets)
    Vault->>Vault: mint shares synchronously
    Vault-->>User: shares; USDC remains idle

    Keeper->>Vault: beginCollateralSync(amount)
    Vault->>Vault: freeze max* and mutations; checkpoint
    Vault->>USDC: approve(CDW, exact amount)
    Vault->>CDW: deposit(amount, SPOT_DEX)
    CDW-->>Core: credit queued after EVM block
    Keeper->>Vault: reconcile after later L1 block
    Vault->>Core: spotBalance proves credit
    Vault->>Core: action 13 spot -> xyz
    Keeper->>Vault: reconcile after later L1 block
    Vault->>Core: terminal receipt + spot debit + xyz rawUsd credit
    alt action consumed and exact delta agrees
        Vault->>Vault: finalize checkpoint; return Active
    else receipt absent or any ambiguity
        Vault->>Vault: remain frozen; never infer completion from delta alone
    end
```

### Withdrawal and queued liquidity

```mermaid
sequenceDiagram
    actor User
    participant Vault as CAKE vault
    actor Keeper
    participant Core as HyperCore
    participant USDC

    User->>Vault: withdraw or redeem
    alt Active, fresh, and enough free idle USDC
        Vault->>Vault: crystallize fee; burn shares
        Vault->>USDC: transfer full assets to receiver
        Vault-->>User: synchronous success
    else insufficient idle USDC
        Vault-->>User: standard call reverts; max* reflects limit
        User->>Vault: requestRedeem(shares)
        Vault->>Vault: escrow shares, do not burn
        Keeper->>Vault: beginLiquiditySync()
        Vault->>Core: cancel; reduce-only IOC
        Keeper->>Vault: prove terminal receipts + position bounds
        Vault->>Core: action 13 xyz -> spot
        Keeper->>Vault: prove terminal receipt + two-sided delta
        Vault->>Core: action 13 spot -> USDC system address
        Core-->>USDC: next-EVM-block system transfer to vault
        Keeper->>Vault: prove terminal receipt + exact USDC credit
        alt every action consumed and all bounds agree
            Vault->>Vault: settle strict-FIFO queue batch
            Vault->>Vault: fee, burn escrowed shares, reserve fixed claims
            Keeper->>Vault: finalize Active checkpoint
            User->>Vault: claim(requestId)
            Vault->>USDC: transfer ring-fenced fixed claim to receiver
            Vault->>Vault: decrement reserve and external liability
        else any receipt or delta is ambiguous
            Vault->>Vault: remain frozen; do not settle claims
        end
    end
```

### Vote

```mermaid
sequenceDiagram
    actor Voter
    participant Gov as CAKE governance
    participant Votes as ERC20Votes checkpoints
    participant Planner
    participant Vault

    Gov->>Votes: freeze eligibility and snapshot blocks
    Gov->>Gov: freeze registry, layers, base, epoch eligibility
    Voter->>Gov: submit full-vector ballot
    Gov->>Votes: min(pastVotes at both checkpoints)
    Gov->>Gov: add unique power and weighted signals
    opt replacement before exclusive close
        Voter->>Gov: replace ballot
        Gov->>Gov: subtract old, then add replacement
    end
    Gov->>Gov: finalize at start + 86,400 seconds
    Gov->>Gov: test 10% quorum; aggregate override precedence
    Gov->>Planner: 70/30 targets + monotonic live safety mask
    Planner->>Vault: bounded plan or base/no-op
    Vault-->>Gov: next epoch waits for confirmed rebalance
```

### Multi-phase rebalance

```mermaid
sequenceDiagram
    actor Keeper
    participant Vault as CAKE vault
    participant CW as CoreWriter
    participant Core as HyperCore/L1Read

    Keeper->>Vault: beginRebalance(plan, frozen config hash)
    Vault->>Core: complete fresh valuation + identities
    Vault->>Vault: freeze ERC-4626; persist pre-state

    opt a supported receipt identifies a known open order
        Vault->>CW: action 10/11 cancel known cloid/oid
        CW-->>Vault: RawAction enqueue only
        Keeper->>Vault: wait for contract-verifiable terminal receipt
    end

    Vault->>CW: action 1 reduce-only price-bounded IOC orders
    Keeper->>Vault: reconcile receipt + position after later L1
    Vault->>Vault: recompute from actual partial fills

    opt collateral must move between spot and xyz
        Vault->>CW: action 13 transfer
        Keeper->>Vault: reconcile terminal receipt + both sides after later L1
    end

    Vault->>CW: action 1 exposure-increasing bounded IOC orders
    Keeper->>Vault: reconcile receipt + position/equity after later L1
    alt action consumed and all bounds agree
        Vault->>Vault: crystallize fee; checkpoint; Active
    else receipt absent, delayed, rejected, stale, or ambiguous
        Vault->>Vault: remain frozen; alert; never blind-retry
    end
```

## Launch gates

All gates are mandatory:

1. Hyperliquid confirms in writing that the listed reads and CoreWriter actions `1`, `10`, `11`,
   `13`, and `16` are production-supported on chain `999`, resolving the official documentation
   contradiction.
2. Hyperliquid exposes a contract-verifiable terminal action receipt, or documents binding
   consumption semantics that make a later state proof sufficient. It must distinguish delayed,
   rejected, canceled, partial, and fully executed actions without trusting a keeper.
3. Mainnet canaries cover success, rejection, partial IOC fill, cancel, EVM-to-spot-to-`xyz`, and
   `xyz`-to-spot-to-EVM round trips from the actual contract account, plus action `16` disabling
   abstraction. Later state, both abstraction Info responses, node responses, and system
   transactions must reconcile.
4. Hyperliquid documents a contract-native Standard-mode/cross-margin/leverage setup and
   verification path; it must cover general abstraction disabled, legacy DEX abstraction not
   enabled, and activation in an earlier block. No API-wallet fallback.
5. Hyperliquid provides a contract-readable aggregate plus authenticated domain identities, a
   receiver-enforced inbound-domain restriction, or another security-approved way to prove complete
   `D_NAV`, including default, newly registered, and unsolicited USDC-collateral domains.
6. Product approves an exact 68-name/layer manifest. Every market is active, USDC-collateralized,
   economically/oracle-reviewed, liquid enough for its cap, and represented by checked `uint32`
   read/action IDs.
7. A security-approved price-freshness mechanism and maximum checkpoint age are specified because
   L1Read supplies no oracle update timestamp.
8. Differential testnet tests establish all decimals, signed account-value behavior, funding/fee
   posting, transit transitions, failure modes, and every rounding boundary against official
   API/node evidence.
9. Worst-case gas tests prove all user calls fit the fast-block budget with 30% headroom and that
   every keeper phase fits its configured block class; no atomic 68-asset scan is assumed.
10. An independent security reviewer signs this ADR and the implementing code.

Until every gate passes, unsupported desired targets are zero and reduce-only recovery is allowed
only from confirmed state. Collateral in approved idle domains is reported as idle EVM/Core USDC; a
discovered unexpected domain is reported as frozen unexpected custody, never omitted or silently
relabeled. An existing halted or uncloseable position is reported as stale exposure until
`position2` proves zero. No UI or accounting surface may claim exposure that the vault does not
hold.

## Consequences and implementation contracts

Downstream issues must implement these interfaces/semantics, even if their concrete types differ:

- an asset registry with distinct `uint32 readPerpIndex` and `uint32 coreAssetId`, immutable
  snapshot evidence, and runtime identity checks;
- a custody-domain mechanism, distinct from the product registry, that proves complete coverage of
  every USDC account domain or enforces inbound domains;
- a gas-capped L1Read adapter returning a complete valuation/status rather than partially decoded
  values, with an authenticated complete custody-domain proof or aggregate, plus explicit user-call
  gas budgets;
- a frozen Core operation state machine with persisted expected deltas, deterministic cloids,
  transit records, one in-flight increase, and the terminal-receipt gate above;
- ERC-4626 with 6-decimal assets, 18-decimal shares, offset `12`, exact virtual conversion/max
  equations, and a strict-FIFO share queue that creates ring-fenced fixed claims only at settlement;
- checkpointed ERC20Votes with the two-snapshot minimum, replaceable ballots, overflow bound, 10%
  quorum, override precedence, live disable-only mask, long-only 70/30 formula, and 100% gross cap;
- two-limb high-water-mark fee share minting with the exact compare-first rounding above.

These requirements intentionally reduce nominal availability in exchange for not overstating
custody, liquidity, NAV, or execution certainty.

## Security approval

This ADR is not Accepted until the following row is completed by a reviewer who did not author the
implementation. Dependent implementation issues MUST NOT be merged before approval.

| Review                                                                      | Reviewer  | Date      | Commit reviewed | Signature/link | Result      |
| --------------------------------------------------------------------------- | --------- | --------- | --------------- | -------------- | ----------- |
| Protocol accounting, CoreWriter state machine, governance, and launch gates | _pending_ | _pending_ | _pending_       | _pending_      | **Pending** |
