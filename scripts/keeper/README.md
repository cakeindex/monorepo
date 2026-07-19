# CAKE rebalance keeper

This workspace contains the untrusted automation that advances CAKE's on-chain
rebalance state machine. It discovers the controller's next action, simulates a
bounded call, journals the exact signed transaction before broadcast, waits for
an EVM receipt, and then waits for the controller's HyperCore postcondition.
It never accepts prices, target allocations, order sizes, or residual amounts as
configuration or command-line input.

## Contract boundary

The contract issues that block issue #15 were not present at implementation
time. The narrow integration ABI is isolated in `src/chain/abi.ts` and must be
reconciled with the audited controller artifact before deployment. Version 1
assumes these semantics:

- `keeperStatus()` returns one coherent on-chain snapshot, including the due
  epoch, phase, action, state version/hash, plan validity, safety flags, order
  outcome counts, and the EVM block timestamp used for eligibility.
- `advanceRebalance(expectedStateHash, maxOperations)` derives and validates all
  economic inputs on-chain. The expected state hash makes a duplicate or stale
  call revert, while `maxOperations` bounds work without choosing allocations.
- `verifyCoreState(epoch, stateVersion, stateHash)` reads canonical HyperCore
  state and returns `pending`, `satisfied`, or `rejected`. An EVM receipt never
  authorizes a dependent phase by itself.
- `coreWriterAccount()` identifies the immediate contract that calls the
  canonical CoreWriter. Startup proves that account already exists on
  HyperCore.
- `KEEPER_ROLE()` and `hasRole` expose the least-privilege submitter role.

Version 1 requires direct, immutable controller and vault deployments. Startup
rejects EIP-1967 implementation or beacon slots, pins both runtime hashes on
live mainnet, and binds the observed hashes into the journal identity. Do not
use this adapter with a proxy or metamorphic deployment.

Numeric phase/action names in `src/domain.ts` are an adapter concern, not a
keeper policy. If the audited state machine uses phase-specific calls, update
only the chain adapter while preserving the `ProtocolGateway` safety boundary.

## Run

Install from the repository root:

```bash
bun install
```

Copy `.env.example` into your secret/configuration system, set every deployment
identity, and run one dry-run cycle:

```bash
cd scripts/keeper
bun --env-file=.env run src/main.ts --once
```

Run continuously only after the dry-run and startup checks match an independent
chain read:

```bash
cd scripts/keeper
bun --env-file=.env run start
```

`NETWORK=testnet|mainnet` selects and validates chain ID 998 or 999.
`DRY_RUN=true` structurally disables signing and rejects private-key input.
Live mainnet additionally requires the exact `MAINNET_LIVE_ACK` value shown in
`.env.example`, `EXPECTED_CONTROLLER_CODE_HASH`, `EXPECTED_VAULT_CODE_HASH`, and
an approved `EXPECTED_CHECKPOINT_BLOCK`/`EXPECTED_CHECKPOINT_HASH` pair, plus
`KEEPER_PRIVATE_KEY_FILE` on a process-private, read-only secret mount. Startup
reads that historical block and rejects a mismatched hash before any signing.
The key file must be owned by the process user and mode `0600`. Do not put a key
or secret-bearing endpoint in the `.env` file.

The SQLite journal uses WAL and `synchronous=FULL`, enforces one live process
lease, and keeps the raw signed transaction mode-private. Its parent must be a
real, process-owned `0700` directory; the database and any WAL/SHM files are
forced to `0600`. Startup permanently binds a new journal to the validated
chain, controller runtime hash, vault, CoreWriter identity, interface version,
keeper signer, and validated checkpoint. A mismatched or historical unbound
journal fails closed.
Back up the database and its WAL/SHM files as one SQLite dataset. Never print or
manually rebroadcast the stored raw bytes; restart the keeper to reconcile them.
`HOST_INSTANCE_ID` must be a random host/boot-local identifier stored outside
the journal backup; never reuse or restore it onto another machine, even when a
service hostname is reused. Restoring under a different identity intentionally
leaves the old-host lock fenced. Only after infrastructure has made the old host
unable to access the signer, set
`FENCED_LOCK_TAKEOVER_ACK=I_HAVE_FENCED_THE_PREVIOUS_KEEPER_HOST` and start once
with `--fenced-lock-takeover`; the takeover is logged at error severity.

The signer must be exclusive to one keeper journal. Hyperliquid's default RPC
only guarantees the `latest` transaction count, so an external transaction from
the signer or a lost journal is a stop-and-reconcile incident. Recovery may
resubmit only the identical signed bytes after a fresh state/safety read,
worst-case balance check, simulation, and local chain/signer/call decode. This
release deliberately does not create automatic fee replacements.

Prometheus metrics are served on the configured path (default `/metrics`), with
`/healthz` and `/readyz` alongside it. Alerts always reach structured logs and
can additionally be delivered to an HTTPS webhook. URLs, raw transactions, and
secret-like fields are recursively redacted. Readiness remains false until the
first complete discovery and safety cycle succeeds.

## Verify

```bash
cd scripts/keeper
bun run typecheck
bun test
```

The integration tests inject failures at the three important crash boundaries:
after signed bytes are durable but before broadcast, after an ambiguous
broadcast response, and after an EVM receipt is durable but before HyperCore
verification.

## HyperEVM facts used by the adapter

- HyperEVM mainnet is chain 999 and testnet is chain 998, with HYPE as the
  18-decimal gas token.
- CoreWriter is the system contract at
  `0x3333333333333333333333333333333333333333`. The keeper calls the CAKE
  controller, never CoreWriter directly; otherwise the keeper EOA would become
  the wrong HyperCore identity.
- CoreWriter order actions are delayed by a few seconds. A successful call only
  emits/enqueues an action and does not prove HyperCore acceptance or a fill.
- The Core-user-exists read precompile is `0x...0810`; precompile results match
  HyperCore state at construction of the EVM block.
- The keeper is restricted to HyperEVM fast blocks. All phase caps are at most
  the 2,000,000 fast-block gas limit, startup rejects `eth_usingBigBlocks=true`,
  and signing checks `eth_gasPrice`, the next fast-block base fee, against the
  configured maximum.

The complete production procedure is in
[`docs/keeper-rebalance-runbook.md`](../../docs/keeper-rebalance-runbook.md).

Primary references:

- [HyperEVM networks](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm)
- [CoreWriter and read precompiles](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
- [HyperCore interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings)
- [HyperCore account activation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee)
- [Viem transaction signing](https://viem.sh/docs/actions/wallet/signTransaction)
