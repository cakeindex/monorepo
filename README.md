# $CAKE

CAKE is a tokenized Five Layer Cake index on HyperEVM. The repository combines the ERC-4626
protocol, its Next.js application, operational tooling, and project documentation.

## Repository layout

- `contracts/` — Foundry workspace for Solidity contracts, tests, and deployment scripts.
- `frontend/` — Next.js 15 App Router application packaged for Cloudflare Workers with OpenNext.
- `scripts/` — repository-level development and dependency-management scripts.
- `docs/` — architecture and operations documentation.

The frontend was intentionally migrated from the original Next.js 16 scaffold to the supported
Next.js 15.5 maintenance line. The OpenNext configuration, Worker name, bindings, caching headers,
and production route were preserved.

## Requirements

- Bun 1.3.0
- Node.js 22 or newer (Node.js 24 is used in CI)
- Foundry with Solidity 0.8.26 support
- A Cloudflare account with an active `cakeindex.com` zone for previewing remote resources or
  deploying

## Setup

```bash
cp .env.example .env
bun install
bun run contracts:install
```

Foundry dependencies are installed from the immutable revisions in `contracts/dependencies.lock`.
The generated `contracts/lib` tree is intentionally not committed.

## Commands

| Command                | Purpose                                                      |
| ---------------------- | ------------------------------------------------------------ |
| `bun run dev`          | Run workspace development servers.                           |
| `bun run lint`         | Check Solidity and frontend lint/format rules.               |
| `bun run typecheck`    | Run TypeScript checks.                                       |
| `bun run build`        | Build the Foundry and Next.js workspaces.                    |
| `bun run test`         | Run Foundry tests and frontend configuration tests.          |
| `bun run format`       | Format supported repository files and Solidity sources.      |
| `bun run format:check` | Check repository formatting without writing files.           |
| `bun run preview`      | Build and preview the frontend in the local Workers runtime. |
| `bun run deploy`       | Build and deploy the `www-cakeindex` Cloudflare Worker.      |
| `bun run cf-typegen`   | Regenerate ignored Cloudflare binding types.                 |

## Cloudflare production route

`frontend/wrangler.jsonc` keeps the `www-cakeindex` Worker on the `cakeindex.com` custom domain and
keeps Workers.dev disabled. The route and required OpenNext bindings are covered by
`frontend/tests/cloudflare-config.test.ts` and run through `bun run test`.

Before a production deployment, verify Wrangler authentication and then deploy from the root:

```bash
cd frontend
bun --env-file=../.env x wrangler whoami
cd ..
bun run deploy
```

For a non-deploying Worker bundle/configuration check:

```bash
cd frontend
bun run build:worker
bunx wrangler deploy --dry-run
```

See `docs/monorepo.md` for dependency pins, generated outputs, and CI details.
