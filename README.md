# CAKE

> [!CAUTION] **CAKE must receive an independent professional security audit before it accepts
> significant TVL.** Testnet success, source verification, simulations, and internal review are not
> substitutes for an audit, and an audit is not a guarantee of safety.

CAKE is a tokenized “Five Layer Cake” index for Hyperliquid. The intended protocol is an ERC-4626
vault on HyperEVM whose shares (`CAKE`) represent a rules-based portfolio managed on HyperCore.
Shareholders stake and vote on target allocations; a least-privilege keeper moves the portfolio
toward the accepted target through HyperCore’s CoreWriter system contract.

## Repository status

This checkout currently implements the public web surface only: a static Next.js application
deployed to Cloudflare Workers. Solidity contracts, Foundry tests, the keeper, the portfolio
simulator, deployment artifacts, Privy, and onchain integrations are being delivered by separate
issues and are not present in this branch. The detailed guides describe the required operational
model, identify every integration gate, and deliberately avoid claiming that an absent command or
contract already works.

Before any deployment, reconcile these documents against the final ABIs, role tests, fee and voting
tests, deployment output, keeper `--help`, and simulator `--help`. A mismatch is a release blocker.

## Documentation

- [Protocol and accounting](docs/protocol.md): `totalAssets`, share, fee and reward math; voting;
  asynchronous state; complete administration policy.
- [Testnet deployment](docs/deployment/testnet.md): activation, funding, roles, manifests, smoke
  tests, verification, and containment/rollback.
- [Mainnet launch checklist](docs/deployment/mainnet-checklist.md): audit and governance gates,
  caps, verification, keeper redundancy, monitoring, and incidents.
- [Mainnet and testnet products](docs/deployment/product-environments.md): isolated frontend builds,
  Cloudflare workers, wallet networks, runtime secrets, and deployment commands.
- [Keeper operations](docs/operations/keeper.md): eligibility, access changes, dry runs, execution,
  alerts, rotation, and emergency stop.
- [Asset governance](docs/governance/asset-governance.md): market identity, admission, exit-only
  disablement, target changes, and leverage controls.

## Architecture

```mermaid
flowchart LR
    U[User or voter wallet\nPrivy / external EVM wallet] -->|deposit, redeem, stake, vote| V[HyperEVM contracts\nERC-4626 vault and governance]
    U -->|public reads and transaction requests| W[Next.js / OpenNext\nCloudflare Worker]
    W -->|read-only RPC; optional indexed history| V
    G[Multisig + timelock\nstrategic governance] -->|delayed administration| V
    E[Guardian\nemergency containment only] -->|narrow pause / exit-only| V
    K[Redundant keeper signers] -->|approved plan only| V
    V -->|read precompiles| H[HyperCore state\nmarkets, balances, positions]
    V -->|enqueue action| C[CoreWriter\n0x3333...3333]
    C -->|delayed processing| H
    I[Optional indexer / sponsor] -.->|availability only; never accounting authority| W
```

HyperEVM and HyperCore are two execution environments of the same Hyperliquid chain and share
HyperBFT consensus. The boundary still matters operationally: a successful HyperEVM transaction can
enqueue a CoreWriter action before HyperCore accepts it, and an accepted order can remain unfilled
or partially filled. Keepers and user interfaces must reconcile the later HyperCore result rather
than treating an EVM receipt as portfolio convergence.

### Trust boundaries

| Boundary                        | Trusted for                                                                                      | Not trusted for                                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User wallet / Privy             | User authorization and transaction signing                                                       | Correct prices, protocol accounting, or admin actions. Privy App ID and client ID are public identifiers; server secrets never enter browser variables. |
| Cloudflare frontend             | Rendering and transaction construction                                                           | Custody, target selection, or canonical state. A compromised frontend must not bypass onchain checks.                                                   |
| HyperEVM vault and governance   | Share/accounting rules and enforcement of roles, caps, and accepted targets                      | HyperCore action completion until it is observed; offchain promises.                                                                                    |
| HyperCore read precompiles      | Snapshot of Core state used by the EVM block                                                     | Atomic execution quote for a later CoreWriter action. Invalid inputs can fail the call.                                                                 |
| CoreWriter / HyperCore          | Enqueuing and processing supported actions                                                       | Fill price or immediate execution. Availability and required action IDs must be checked on the target network at launch.                                |
| Keeper                          | Liveness and deterministic execution of an already-authorized plan                               | Choosing assets, targets, leverage, recipients, arbitrary calldata, or bypassing risk limits.                                                           |
| Multisig / timelock / guardian  | Only the powers disclosed in the final [admin inventory](docs/protocol.md#administrative-powers) | Protection from compromised signers, malicious proposals, or an unsafe upgrade; delays and independent signers are mandatory.                           |
| RPC, explorer, indexer, sponsor | Transport, historical views, and optional gas/user experience                                    | Canonical accounting. Operators compare independent sources; sponsor credentials stay server-side.                                                      |

The native Hyperliquid bridge and any third-party bridge add separate validator, contract, and
operator assumptions. Core-to-EVM spot transfers are not the Arbitrum bridge, and a linked Core
token must not be assumed fungible with an arbitrary EVM contract without verification.

## Protocol in one page

- The ERC-4626 asset and `totalAssets()` denomination are USDC base units. `CAKE` is the vault
  share, not a claim to a fixed number of each market asset.
- `totalAssets()` must count every value in the enumerated CAKE-backing EVM/Core account set exactly
  once and include realized/unrealized PnL as specified by the contracts. Treasury, fee-recipient,
  admin, and unrelated protocol accounts are excluded. A mere intent, queued order notional, or
  receipt is not another asset; backing value provably debited into an audited in-flight transfer
  remains counted exactly once until its destination ledger includes it. See the conformance
  equation in [protocol.md](docs/protocol.md#totalassets).
- Stake-weighted ballots produce target allocations within an immutable or timelocked risk envelope.
  Targets express desired exposure, not guaranteed execution or redemption value.
- The keeper can advance only a governance-approved target. It simulates each bounded action,
  submits it once, and observes enqueue, HyperCore acceptance/rejection, fills, and resulting
  balances.
- Fees and rewards may only use the bases, rates, rounding, recipients, and caps disclosed in the
  deployed configuration. The documentation branch defines the arithmetic contract but does not
  invent non-existent rates.
- Emergency controls contain new risk; they do not reverse mined transactions or cancel an action
  already queued in HyperCore.

## Directory layout

Present in this branch:

```text
.
├── .env.example                         # environment-variable catalog; no values that are secrets
├── README.md
├── docs/
│   ├── protocol.md
│   ├── deployment/
│   │   ├── testnet.md
│   │   └── mainnet-checklist.md
│   ├── governance/asset-governance.md
│   └── operations/keeper.md
├── package.json                         # Bun workspaces and root Turbo commands
├── turbo.json                           # task graph
└── workers/www-cakeindex/               # Next.js 16 / OpenNext Cloudflare application
    ├── app/                             # App Router UI
    ├── open-next.config.ts
    └── wrangler.jsonc                   # Worker, bindings, observability, cakeindex.com route
```

The integrated repository is expected to add a root Foundry project, deployment artifacts, a keeper
workspace, and a deterministic simulator. Their final paths and executable names are owned by the
blocked implementation issues and must replace any integration-gate wording in these guides.

## Prerequisites

- Node.js 20.9 or newer (the development baseline is Node 24).
- [Bun](https://bun.sh/) 1.3.x; the repository pins `bun@1.3.0` and Turbo `2.10.5`.
- [Foundry](https://book.getfoundry.sh/getting-started/installation) (`forge`, `cast`, and `anvil`)
  for the contract workspace when it lands.
- A wallet on HyperEVM testnet with HYPE for gas and test USDC for end-to-end protocol work.
- A Privy application only when wallet authentication is integrated. Configure allowed origins
  separately for local, preview, testnet, and production clients.
- A Cloudflare account with an active `cakeindex.com` zone only for Worker deployment. Local Next.js
  development does not require Cloudflare credentials.

Never use a plaintext mainnet private key from an environment file. Use a hardware signer, encrypted
keystore/secret manager, or multisig appropriate to the operation.

## Install and configure

From the repository root:

```bash
bun install --frozen-lockfile
awk '/^NEXT_PUBLIC_[A-Z0-9_]*=/' .env.example \
  > workers/www-cakeindex/.env.local
```

The root `.env.example` is a catalog shared by future workspaces. Next.js runs from
`workers/www-cakeindex`, so a root `.env` is **not** loaded automatically. The command above filters
only the documented browser-visible `NEXT_PUBLIC_*` values. Never copy or populate the full catalog,
a server secret, keystore path/password, API key, or webhook in `.env.local` or a frontend build;
provision server/keeper secrets directly through the deployment platform’s secret store.

The landing page currently consumes no application environment variables. Empty required addresses
must cause future integrations to fail closed; the zero address is not a default.

## Local frontend development

```bash
bun run dev
```

Turbo starts the `www-cakeindex` Next.js development server on <http://localhost:15000>. The current
page is static. When wallet support lands, use a testnet-only Privy app client whose allowed origins
include `http://localhost:15000` and verify the wallet reports chain ID `998` before signing.

Before Turbo starts, `bun run dev` runs `bun run dev:stop` to terminate stale listeners on CAKE's
local app and component-preview ports (`15000` and `3100`). Run `bun run dev:stop` directly to clear
them without starting the app, or set a space-separated `CAKE_DEV_PORTS` override when adding a
temporary local service.

Useful repository checks are:

```bash
bun run build
bun run lint
bun run typecheck
bun run cf-typegen
```

`cf-typegen` regenerates `workers/www-cakeindex/cloudflare-env.d.ts` from Wrangler bindings and can
modify that tracked file; run it when bindings change.

## Cloudflare runtime preview

```bash
bun run preview
```

This builds the Next.js application through the OpenNext Cloudflare adapter and starts a local
`workerd` preview. Use it to catch runtime, binding, headers, and compatibility issues that the
Next.js development server does not reproduce. The command is persistent; use the URL printed by
Wrangler. A local preview is not a security or deployment approval.

To deploy the web application after an approved release:

```bash
cd workers/www-cakeindex
bunx wrangler whoami
cd ../..
bun run deploy
```

The Wrangler configuration deploys `www-cakeindex` to the `cakeindex.com` custom domain, disables
`workers.dev`, uploads source maps, and enables observability. The Cloudflare account must own an
active zone with no conflicting CNAME for the hostname.

## Foundry build and tests

No `foundry.toml`, Solidity source, deployment script, or Foundry test exists in this branch. The
contract integration must expose a root Foundry project so the canonical reviewer workflow is:

```bash
forge build
forge test
forge test -vvv
```

Before deployment, also run the implementation’s fuzz, invariant, fork, gas, and role-coverage
suites documented by that workspace. A missing root `foundry.toml`, a skipped invariant, or a test
that depends on live unpinned state is a release blocker—not a reason to treat “no tests found” as
success.

## Simulator use

The simulator is not present in this branch, so there is no executable name to truthfully publish.
Its integration contract is:

1. Pin the chain ID and EVM block; record the L1/Core block number returned by the audited read
   precompile for that EVM snapshot; and pin deployment addresses, asset-manifest hash, accepted
   target version, and all price/slippage/funding/fee assumptions. Preserve an archive/node evidence
   source because the default RPC does not provide arbitrary historical state.
2. Run the integrated simulator in a read-only mode. It must never sign or broadcast and must
   produce the same result for the same versioned inputs.
3. Review the proposed order sequence, rounded sizes/prices, expected residual dust, gross/net
   exposure, margin headroom, caps, worst-case slippage, fees, and every invariant violation.
4. Archive the inputs, tool version/commit, and machine-readable output. The keeper’s dry run must
   reproduce the actionable plan at the pinned state or explain the state drift.
5. Reject the plan if any input is stale, a market identity differs from the manifest, the result
   breaches a cap, or the simulator cannot model a pending action exactly once.

After the simulator issue lands, this section must be updated from its real `--help` output and
exercised in CI. Do not invent a local alias or substitute an unreviewed spreadsheet.

## Network references

- [HyperEVM network parameters](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm):
  testnet `998` / `https://rpc.hyperliquid-testnet.xyz/evm`; mainnet `999` /
  `https://rpc.hyperliquid.xyz/evm`; HYPE is the gas asset.
- [Interacting with HyperCore](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore):
  read precompiles, CoreWriter address/encoding, and delayed actions.
- [Interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings):
  EVM/Core ordering and the requirement that the caller already exist on Core.
- [Core ↔ EVM transfers](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers):
  linked-asset mechanics and caveats.
- [Privy React setup](https://docs.privy.io/basics/react/setup): App ID, optional app client ID, and
  provider configuration.
- [OpenNext Cloudflare](https://opennext.js.org/cloudflare): adapter development, preview, and
  deployment behavior.

Network features and third-party explorers evolve. Deployment runbooks verify chain ID, bytecode,
required CoreWriter actions, explorer availability, and a canary on the target network instead of
relying on this page’s date.
