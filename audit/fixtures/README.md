# Simulator fixtures

`simulator-vectors.json` contains deterministic, integer-only vectors for the
pro-rata share equations, an intermediate fixed-point basket valuation, and the
stake-weighted allocation model. `verify-fixtures.ts` checks the fixture's
internal arithmetic without importing protocol code:

```bash
bun audit/fixtures/verify-fixtures.ts
```

The valuation output remains scaled by `outputScale`: the verifier divides each
balance-price product by the token scale, but does not convert that fixed-point
USD value into the unresolved ERC-4626 accounting asset `U`. It is therefore not
the final `totalAssets` formula from `audit/docs/accounting.md`. The asset labels
are deliberately synthetic and are not a production asset manifest. The vectors
do not define contract function names, CoreWriter action
payloads, oracle selection, fees, initial-share behavior, or governance
rounding. An auditor adapter must run the equivalent cases against the final
implementation and record any intentional differences in the test matrix.

No CoreWriter payload fixture is included before the rebalance action and asset
mapping are committed. Hyperliquid documents the generic system contract and
versioned action envelope, but choosing an action or asset identifier here would
invent an integration that is owned by the protocol implementation issues.
