# HyperCore mainnet asset registry manifest

`asset-registry.manifest.json` is the deployment input for the canonical registry. It is
generated from the product catalog in `../../config/assets.spec.json` and checked responses from
Hyperliquid's official `https://api.hyperliquid.xyz/info` endpoint. The raw responses are retained
under `raw/`; their canonical JSON SHA-256 hashes are recorded in the manifest.

The three HyperCore identifiers are deliberately separate:

- `perpIndex` is the `uint16` position in the selected perp DEX's `meta.universe` array.
- `readPerpIndex` is the `uint32` L1Read index: `perpDexIndex * 10_000 + perpIndex`.
- `actionAssetId` is the `uint32` CoreWriter/API ID: `100_000 + readPerpIndex`.

The manifest also retains the DEX collateral token, official margin table/mode, isolation flag,
venue maximum leverage, and delisting state. Solidity normalizes the official null/`noCross`/
`strictIsolated` margin values to the `CROSS`/`NO_CROSS`/`STRICT_ISOLATED` enum. The checked
snapshot hash and DEX-wide collateral token remain deployment-level registry fields. Target gross
exposure and configurable leverage are both hard-capped at 1x.

From `contracts/`, reproduce the checked outputs offline with:

```sh
bun run script/generate-asset-manifest.ts --check
```

Immediately before deployment, compare every selected market's symbol, index, decimal precision,
maximum leverage, and delisting status against the live official endpoint:

```sh
bun run script/generate-asset-manifest.ts --check --live
```

Do not deploy if the live check fails. Refreshing metadata is an explicit review step because it
changes checked source hashes and can change the on-chain manifest root.

The issue specification supplied layer counts but did not include the referenced authoritative
68-name catalog. A product owner must confirm `assets.spec.json` against that source before a
production deployment.
