# Checked deployment records

This tree holds immutable CAKE deployment records and their schemas.

- `schema/network-manifest.schema.json` validates reviewed fail-closed network inputs under `../config/networks/`.
- `schema/smoke-evidence.schema.json` validates aggregated chain-998 live-smoke evidence.
- `schema/deployment-artifact.schema.json` validates final provenance, constructor, address, transaction, AccessControl role, constructor authority, activation, configuration, smoke, verification, and handoff records.
- `attestations/` and `staging/` are generated working evidence. They are not substitutes for a finalized artifact.
- `hyperevm-mainnet/<vault>.json` and, after its current gate is resolved, `hyperevm-testnet/<vault>.json` are the checked immutable outputs.

Final artifacts are produced only by `scripts/finalize-deployment-artifact.ts`. It requires a clean source tree, the exact broadcast-ready preflight, an immutable timestamped Foundry broadcast (never `run-latest.json`), a verified deployment plan, and active HyperCore evidence; it refuses to overwrite an existing artifact. Follow the complete safe workflow and multisig checklist in [`../DEPLOYMENT.md`](../DEPLOYMENT.md).

Do not commit private keys, mnemonics, passwords, RPC credentials, Privy secrets, signed raw transactions, or secret-bearing operator references anywhere in this tree.
