# Mainnet and testnet products

CAKE ships one reviewed codebase as two isolated HyperEVM products. They do not share wallet
configuration, contract addresses, Cloudflare workers, routes, rate-limit namespaces, or browser
transaction state.

| Product | HyperEVM chain | RPC                                       | Cloudflare worker       | Intended route          |
| ------- | -------------: | ----------------------------------------- | ----------------------- | ----------------------- |
| Testnet |          `998` | `https://rpc.hyperliquid-testnet.xyz/evm` | `www-cakeindex-testnet` | `testnet.cakeindex.com` |
| Mainnet |          `999` | `https://rpc.hyperliquid.xyz/evm`         | `www-cakeindex`         | `cakeindex.com`         |

The official 0x support table lists HyperEVM mainnet (`999`) but not HyperEVM testnet (`998`). The
testnet product therefore permits direct canonical test-USDC vault deposits while its 0x circuit
breaker remains disabled. Runtime validation rejects an attempt to enable 0x on chain 998. Mainnet
may enable the existing 0x AllowanceHolder flow after its API key, allowlist, canonical USDC, vault,
and Settler registry checks are provisioned.

## Prepare environment files

```bash
cp frontend/.env.testnet.example frontend/.env.testnet
cp frontend/.env.mainnet.example frontend/.env.mainnet
```

Replace every angle-bracket placeholder from a signed deployment record. Use separate Privy
applications and exact allowed origins for the two domains. Neither file may contain a private key.
`ZERO_EX_API_KEY` belongs in the Cloudflare mainnet secret store and is intentionally absent from
the checked-in templates.

The frontend also consumes the checked-in deployment manifests:

- `frontend/contracts/deployments/v1/hyperevm-testnet.json`
- `frontend/contracts/deployments/v1/hyperevm-mainnet.json`

They remain `undeployed` until an independently verified deployment record provides real addresses.
Do not insert placeholder or zero addresses to make the UI appear live.

## Build each product

```bash
bun run build:testnet
bun run build:mainnet
```

Each command loads only its matching environment file before producing the OpenNext worker. The UI
displays its selected network, Privy and wagmi expose only that chain, RPC reads resolve through
that chain's manifest, and pending onboarding state is namespaced by chain ID.

## Provision Cloudflare

Provision environment-scoped runtime configuration before deployment:

```bash
cd frontend
bunx wrangler secret put CAKE_DEPLOYMENT_MANIFEST_JSON --env testnet
bunx wrangler secret put ZERO_EX_ONBOARDING_CONFIG_JSON --env testnet

bunx wrangler secret put ZERO_EX_API_KEY --env mainnet
bunx wrangler secret put CAKE_DEPLOYMENT_MANIFEST_JSON --env mainnet
bunx wrangler secret put ZERO_EX_ONBOARDING_CONFIG_JSON --env mainnet
```

Then deploy the isolated workers:

```bash
bun run deploy:testnet
bun run deploy:mainnet
```

Cloudflare custom domains, DNS ownership, and secrets are external state. The commands must be run
only after the operator confirms the account, environment, deployment digests, routes, and rollback
version.

## Release gates

For testnet, complete the chain-998 deployment runbook, connect a chain-998 wallet, verify the
visible Testnet badge, reject chain 999, make a minimal direct test-USDC deposit, redeem it, and
reconcile HyperCore actions.

For mainnet, the checked-in configuration intentionally starts the protocol withdraw-only with zero
exposure. A professional audit of the exact release is mandatory before significant TVL. Do not
enable deposits, 0x, or CoreWriter trading until the mainnet checklist, runtime support gates,
contract verification, keeper redundancy, monitoring, and incident rehearsal are complete.
