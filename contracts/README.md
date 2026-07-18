# HyperEVM adapters

This standalone Foundry package contains CAKE's narrow, mockable boundary around HyperCore.
It is isolated under `contracts/` because the vault and base contract workspace are owned by
blocking issues #2 and #3.

## Integration rules

- Deploy `HyperCoreReadAdapter` once and inject it through `IHyperCoreRead` so vault tests can
  replace the reader.
- Call `CoreWriterAdapter.queueIocOrder` from vault code as an **internal library call**. Do
  not put it behind a separately deployed forwarding contract: CoreWriter attributes the
  action to its immediate caller.
- Record the returned `ReadContext.l1BlockNumber` before queueing. A successful writer call
  and `IocOrderQueued` event prove only that the EVM enqueue succeeded.
- Reconcile a trade only from a balance/position delta returned with
  `minimumL1Block >= queuedAtL1Block + 1`. A zero delta is ambiguous between delay and later
  rejection; a partial delta is not completion.
- The production writer surface intentionally supports only IOC limit-order action ID 1.
  It has no arbitrary raw-action escape hatch, no GTC/ALO orders, and no invented execution
  receipt. Transfers/bridging and any future action IDs require a separately reviewed issue.
- Supported order IDs are deliberately limited to default perps below 10,000 and spot markets
  from 10,000 through 99,999. HIP-3 perps and outcome assets need an explicit extension.
- Derive `sizeDecimals` from a fresh `perpAsset` or base-token `tokenMetadata` read. The vault
  harness rejects a caller hint that does not match metadata. The writer also enforces official
  lot precision, price tick precision, and the five-significant-figure rule.
- The vault must be the only path capable of mutating its HyperCore account and must serialize
  actions globally (or at least per asset). Selected read precompiles expose no authenticated
  fill/cloid receipt, so an unrelated equal-sized delta cannot otherwise be distinguished.
- Partial fills update observed exposure immediately for NAV/risk purposes but do not mark the
  rebalance target complete. Rejection versus continued delay remains indistinguishable onchain.
- Hyperliquid exposes an L1 block-number precompile but no L1 timestamp precompile. The read
  context therefore exposes `block.timestamp` explicitly as HyperEVM time in seconds.

`HyperCoreSimulator.install` is intended once per fresh Foundry test state. It rejects a second
controller when simulator code already occupies the global CoreWriter address, avoiding silent
reuse of storage that `vm.etch` does not clear.

Official-interface provenance and pinned hashes are in
[`vendor/hyperliquid/UPSTREAM.md`](vendor/hyperliquid/UPSTREAM.md).

## Checks

```bash
forge fmt --check
forge build
forge lint
forge test -vv
```
