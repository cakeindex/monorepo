# Monorepo baseline

## Workspaces

The root Bun workspace contains `contracts` and `frontend`. Turborepo dispatches common tasks only
to workspaces that implement them. Cloudflare type generation, preview, and deployment are filtered
to `www-cakeindex`, so adding an unrelated workspace task cannot accidentally deploy it.

The frontend remains an OpenNext Cloudflare Worker. The production invariants are:

- Worker and self-service reference: `www-cakeindex`
- custom domain: `cakeindex.com`
- Workers.dev endpoint: disabled
- entry point: `.open-next/worker.js`
- static assets: `.open-next/assets` through the `ASSETS` binding

Run `bun --cwd frontend test` for the fast configuration regression test. Run the OpenNext build and
Wrangler dry run documented in the root README to validate the complete Worker bundle without
uploading it.

## Foundry dependencies

`contracts/dependencies.lock` records full Git revisions rather than mutable branches or tags. The
installer uses `forge install --no-git`, and `contracts/lib` is ignored. Re-running the installer is
idempotent while the installed lock marker matches; a mismatched vendor tree must be removed
explicitly before changing dependency revisions.

CAKE contracts use OpenZeppelin Contracts v5.6.1. hyper-evm-lib v1.1 is compiled against its own
upstream-pinned OpenZeppelin v5.4.0 revision through a contextual remapping. This prevents an
unreviewed transitive dependency upgrade from changing HyperEVM library behavior.

Foundry is fixed to Solidity 0.8.26 and the Cancun EVM target. HyperEVM implements Cancun without
blob transactions. Optimizer settings and gas-report coverage are committed in
`contracts/foundry.toml`.

## Generated and secret files

The repository ignores dependency trees, Turborepo/Next.js/Foundry caches, OpenNext and Wrangler
artifacts, Foundry deployment broadcasts, coverage, generated TypeScript declarations, local
environment files, private keys, and certificates. `.env.example` is the only environment file
intended for source control.

Cloudflare types are generated on demand with `bun run cf-typegen`; they are not a source of truth.
Next.js similarly regenerates `next-env.d.ts` and route types during builds.

## Continuous integration

`.github/workflows/ci.yml` has independent frontend and contracts jobs. The frontend job installs
the frozen Bun lockfile, then lints, type-checks, tests, builds Next.js, builds the OpenNext Worker,
and performs a Wrangler dry run. The contracts job installs the locked Foundry dependencies, checks
formatting, builds with size reporting, and runs tests with gas reporting.
