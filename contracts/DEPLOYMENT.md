# CAKE deterministic deployment runbook

Run every command in this document from `contracts/`. The checked network manifests are the authority for chain IDs, public RPCs, Circle USDC, the deterministic deployment factory, HyperEVM dual-block deployment limits, CoreWriter, HyperCore read precompiles, the reviewed XYZ universe, compiler settings, and launch safety policy.

Never put a private key, mnemonic, keystore password, RPC credential, Privy secret, or seed phrase in an environment variable, command argument, shell script, log, evidence file, or Git-tracked file. The broadcast workflow accepts only a named encrypted Foundry account and prompts for its password without echoing it.

## Required review and local checks

Use the exact compiler settings in `foundry.toml`: Solidity 0.8.26, Cancun, IR pipeline, optimizer enabled with 200 runs, and no bytecode metadata hash. A deployment must start from a clean, reviewed commit; the broadcast-ready preflight and artifact finalization fail when tracked or untracked files are present. Read-only `--check-only` preflights remain usable while reviewing an uncommitted change, but their attestations can never authorize a broadcast.

Verify that the generated Solidity constants still match the checked 68-asset snapshot, then build and run the deployment tests:

```sh
bun run scripts/generate-deployment-assets.ts --check
forge build
forge test --match-contract DeploymentScriptsTest -vvv
forge test --match-contract LocalDeploymentSmokeTest -vvv
```

`LocalDeploymentSmokeTest` is the safe local testnet dry run. It deploys registry/vault integration doubles committed to the checked 68-asset root through the deterministic factory using the exact checked testnet safety profile (`Normal`, a `1,000,000 × 10^18` USD gross-exposure cap, and a `100,000 × 10^18` USD default per-market cap), repeats deployment to prove idempotency, and exercises USDC deposit, accounting reads, a stake-backed layer vote, controlled rebalance phases and cooldown, withdrawal request, cooldown, and claim. `DeploymentScriptsTest` separately checks every generated asset row and target. Neither test claims to be live HyperEVM evidence.

Validate both checked manifests against their JSON Schema when Python `jsonschema` is available:

```sh
python3 - <<'PY'
import json
from pathlib import Path
from jsonschema import Draft202012Validator, FormatChecker

schema = json.loads(Path("deployments/schema/network-manifest.schema.json").read_text())
validator = Draft202012Validator(schema, format_checker=FormatChecker())
for path in (
    Path("config/networks/hyperevm-mainnet.json"),
    Path("config/networks/hyperevm-testnet.json"),
):
    validator.validate(json.loads(path.read_text()))
    print(f"valid: {path}")
PY
```

Perform non-broadcasting live checks. `--check-only` deliberately writes an attestation with `broadcastReady: false`; it cannot authorize a broadcast and does not require recipient addresses or a funded signer.

```sh
mkdir -p deployments/attestations
bun run scripts/preflight.ts \
  --network mainnet \
  --check-only \
  --out deployments/attestations/hyperevm-mainnet-review.json

bun run scripts/preflight.ts \
  --network testnet \
  --check-only \
  --out deployments/attestations/hyperevm-testnet-review.json
```

Preflight fails closed if the RPC reports the wrong chain, the latest block is stale, reviewed response hashes or perp indexes changed, system/token runtime hashes changed, USDC's implementation slot/name/symbol/decimals changed, a required precompile is unavailable, an oracle is unavailable, any canonical market metadata changed, or a recipient violates policy. A changed live value must be independently reviewed and checked into the manifest; do not weaken or bypass the comparison during a deployment.

## Current testnet gate

Live chain-998 deployment and live smoke are intentionally disabled. The reviewed testnet XYZ universe has only 45 of the 68 canonical markets, so `hyperevm-testnet.json` has `dryRunOnly: true` and `canonicalAssetsAvailable: false`; `preflight.ts` and `DeployCake.s.sol` both refuse a broadcast.

The missing markets are `AMAT`, `ARM`, `ASML`, `BB`, `BE`, `BOT`, `CBRS`, `CXMT`, `DELL`, `DRAM`, `EBAY`, `EWT`, `MINIMAX`, `NOK`, `QCOM`, `QNT`, `SHAZ`, `SKHY`, `SMH`, `SPCX`, `WDC`, `ZHIPU`, and `ZM`.

Do not flip either gate by hand. A future testnet broadcast requires a reviewed 68-market testnet mapping, matching read/action IDs and metadata, updated checked hashes and generated configuration, and the full review/check sequence above. Until then, the local dry run is the only supported testnet deployment exercise. The checked testnet safety profile is already deliberately operational for that future smoke: mode `Normal`, a `1,000,000 × 10^18` USD gross-exposure cap, and a `100,000 × 10^18` USD default per-market cap. These are 18-decimal protocol accounting values, not USDC's 6-decimal token units; both JSON values are decimal strings so no JavaScript parser can round them.

If chain 998 is made broadcastable in a future reviewed release, repeat the same deployer Core-user and `evmUserModify` enable/verify/disable procedure against `https://rpc.hyperliquid-testnet.xyz/evm`. The checked testnet manifest uses the same 30,000,000-gas big-block limit, 27,000,000-gas transaction ceiling, 110% estimate multiplier, and 128-block observation window; `deploy.sh testnet` selects those checked testnet endpoints automatically.

## Mainnet preparation and broadcast

Import the one-purpose deployer into Foundry's encrypted keystore using hidden interactive prompts. Do not use `--private-key`, `--mnemonic`, `--unsafe-password`, `--password`, or `--password-file`.

```sh
cast wallet import cake-mainnet-deployer --interactive
cast wallet address --account cake-mainnet-deployer
```

Fund that address with only the native gas budget approved for deployment. The deployer must be distinct from every configured role and receives no role. Review five pairwise-distinct recipients:

- `CAKE_ADMIN`: deployed multisig contract
- `CAKE_MANAGER`: deployed multisig contract
- `CAKE_KEEPER`: reviewed keeper address; it may be an EOA
- `CAKE_PAUSER`: deployed multisig contract
- `CAKE_FEE_RECIPIENT`: deployed recipient contract

Set only public addresses and the keystore name. Confirm `CAKE_DEPLOYER` exactly matches the address returned above.

```sh
export CAKE_DEPLOYER=0x...
export CAKE_ADMIN=0x...
export CAKE_MANAGER=0x...
export CAKE_KEEPER=0x...
export CAKE_PAUSER=0x...
export CAKE_FEE_RECIPIENT=0x...
export FOUNDRY_ACCOUNT=cake-mainnet-deployer
```

### Enable big-block routing for the deployer

The registry creation transaction does not fit HyperEVM's 3,000,000-gas fast blocks. Before the final preflight, the deployer must already be an active HyperCore user and an approved operator must submit Hyperliquid's documented `evmUserModify` action for that exact address:

```json
{
  "type": "evmUserModify",
  "usingBigBlocks": true
}
```

Use the organization's approved Hyperliquid signing workflow and the official [dual-block architecture procedure](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture). The repository deliberately does not collect or automate the HyperCore signer. Record the approval and resulting action in the operator evidence system without copying a key, credential, or signed secret into this repository.

Verify the setting from the checked public RPC before running `deploy.sh`; a `false` result is a hard stop:

```sh
test "$(cast rpc \
  --rpc-url https://rpc.hyperliquid.xyz/evm \
  eth_usingBigBlocks "$CAKE_DEPLOYER")" = true

cast rpc \
  --rpc-url https://rpc.hyperliquid.xyz/evm \
  eth_bigBlockGasPrice
```

The broadcast-ready preflight independently requires the deployer to exist on HyperCore, requires `eth_usingBigBlocks` to return `true`, observes a recent 30,000,000-gas big block, fetches the current big-block gas price, and bounds each exact factory transaction estimate at 27,000,000 gas. Do not proceed merely because the local Forge simulation succeeds.

The default contract artifact names are `src/registry/CakeAssetRegistry.sol:CakeAssetRegistry` and `src/CakeVault.sol:CakeVault`. If integration changed only their paths/names while retaining the reviewed deployment interfaces, set the public `CAKE_ASSET_REGISTRY_ARTIFACT` and `CAKE_VAULT_ARTIFACT` identifiers before the run and record that review. Never point them at an unreviewed build artifact.

Make the repository clean at the exact reviewed commit, rerun the required checks, obtain the final multisig address approvals out of band, and broadcast once:

```sh
scripts/deploy.sh mainnet
```

The wrapper rejects raw-secret environment variables and custom RPC URLs, force-builds the reviewed artifacts through the fresh live preflight, and passes only the checked public RPC alias to Foundry. It fetches `eth_bigBlockGasPrice` from the checked RPC immediately before broadcast and runs Forge with a 30,000,000 block gas limit, a 110% estimate multiplier, that exact gas price, and `--slow`. The multiplier leaves a 300,000-gas margin under the big-block limit for an attested transaction at the 27,000,000-gas maximum. `--slow` serializes and confirms the two transactions; it does not itself select big blocks. The wrapper gives both the preflight attestation and post-verified plan unique timestamp/PID-suffixed paths, refuses to overwrite evidence, prompts for the encrypted account password, and prints the exact plan path. Preserve those exact paths for finalization.

### Restore fast-block routing after the attempt

After all deployment transactions have either confirmed or been abandoned, immediately use the same approved Hyperliquid workflow to submit the inverse action for the deployer—even if deployment failed partway through:

```json
{
  "type": "evmUserModify",
  "usingBigBlocks": false
}
```

Verify the setting was cleared and retain that observation in the operator record:

```sh
test "$(cast rpc \
  --rpc-url https://rpc.hyperliquid.xyz/evm \
  eth_usingBigBlocks "$CAKE_DEPLOYER")" = false
```

Do not leave the one-purpose deployer routed to big blocks. Final artifact review must also confirm that both creation receipts landed in 30,000,000-gas blocks and that the routing setting is now `false`.

Preserve the immutable timestamped Foundry record under `broadcast/DeployCake.s.sol/999/run-<timestamp>.json`. Never use `run-latest.json` as archival evidence.

### Determinism and repeat runs

The registry and vault salts are fixed per chain, and predicted addresses include the complete creation code plus constructor arguments. The live preflight hashes both reviewed build artifacts and records the complete CREATE2 intent; `DeployCake` re-derives and matches that intent before broadcasting, so changing a role, artifact, constructor argument, salt, or bytecode after preflight fails clearly. On a first run, the script deploys missing contracts and verifies every canonical registry row and vault configuration after broadcast. On an exact repeat, it validates existing code and returns the same addresses without another deployment transaction. A deliberately changed deployment requires a newly reviewed preflight and produces different predicted addresses.

Each staging plan is immutable and uniquely named. Final deployment artifacts are also immutable. A repeat run still needs a fresh preflight because an old attestation expires after 64 EVM blocks; retain the original immutable Foundry run so its deployment transactions remain available to the finalizer.

## HyperCore account activation

Deployment creates HyperEVM bytecode but does not activate the vault's same-address HyperCore account. Activation is an explicit operator action and must not be hidden inside the deployment broadcast.

### 1. Inspect and record the pre-activation state

Read the vault address from the exact plan path printed by `deploy.sh` and independently compare it with the preflight prediction and broadcast receipt. Use a named encrypted observer account to deploy the reviewed immutable attestor and commit the inactive precompile result to an ordinary EVM receipt log:

```sh
export CAKE_VAULT=0x...
export CAKE_ACTIVATION_OBSERVER=0x...
export CAKE_ACTIVATION_EXPECT_ACTIVE=0
export FOUNDRY_ACCOUNT=cake-activation-observer
unset CAKE_ACTIVATION_ATTESTOR
forge script script/deploy/ObserveHyperCoreActivation.s.sol:ObserveHyperCoreActivation \
  --rpc-url hyperevm_mainnet \
  --sender "$CAKE_ACTIVATION_OBSERVER" \
  --account "$FOUNDRY_ACCOUNT" \
  --gas-limit 500000 \
  --broadcast --slow --skip-simulation

bun run scripts/verify-hypercore-activation.ts \
  --network mainnet \
  --vault "$CAKE_VAULT" \
  --expect inactive \
  --broadcast broadcast/ObserveHyperCoreActivation.s.sol/999/run-<inactive-timestamp>.json \
  --out "deployments/staging/hyperevm-mainnet-${CAKE_VAULT}-activation-request.json"
```

The observer transaction reverts unless the target has EVM code, reads the raw-ABI `coreUserExists` and L1-block precompiles atomically, and emits the target, observer, active flag, and L1 block. The verifier force-rebuilds the attestor, proves its exact creation/runtime bytecode, and matches the immutable Foundry run against the RPC transaction, receipt, event, transaction index, and canonical block. This avoids unsupported historical precompile `eth_call`. If the account is already active, stop and investigate; a valid deployment artifact requires a receipt-backed inactive observation made after the vault was deployed.

### 2. Authorize one inbound HyperCore transfer

If inactive, an already-active, approved operator sends one reviewed non-zero inbound transfer to the vault's HyperCore address through the official Hyperliquid UI or SDK. The destination is exactly `CAKE_VAULT`.

Hyperliquid charges exactly one quote token (for example, 1 USDC, 1 USDT, or 1 USDH) as a one-time fee on the first transaction whose destination is a new HyperCore account, regardless of which asset is transferred. Before approval, budget that one-quote-token fee separately from the intended non-zero transfer amount and record both in the operator review; insufficient fee balance or an unexpected fee asset is a hard stop. See the official [activation gas fee specification](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee).

This is a HyperCore transfer, not an ERC-20 transfer on HyperEVM, not a call to CoreWriter, and not a transfer to Circle's CoreDepositWallet. The repository intentionally does not automate it or handle an operator key. Apply the organization's amount limit and signer approval policy. The official API does not expose a documented transaction-hash lookup suitable for this script, so any public HyperCore transaction reference belongs in the organization's separately verified operator record; the checked artifact proves the onchain inactive-to-active transition and does not archive an unverifiable arbitrary 32-byte value. Do not submit a second transfer or any CoreWriter action unless the receipt-backed active observation and the verifier's current `userRole` check both succeed; any missing, stale, contradictory, or still-inactive result fails closed.

Wait for a later HyperCore L1 block before verification.

### 3. Verify the post-activation state

```sh
export CAKE_ACTIVATION_ATTESTOR=0x... # exact attestor address from the inactive evidence
export CAKE_ACTIVATION_EXPECT_ACTIVE=1
forge script script/deploy/ObserveHyperCoreActivation.s.sol:ObserveHyperCoreActivation \
  --rpc-url hyperevm_mainnet \
  --sender "$CAKE_ACTIVATION_OBSERVER" \
  --account "$FOUNDRY_ACCOUNT" \
  --gas-limit 500000 \
  --broadcast --slow --skip-simulation

bun run scripts/verify-hypercore-activation.ts \
  --network mainnet \
  --vault "$CAKE_VAULT" \
  --expect active \
  --broadcast broadcast/ObserveHyperCoreActivation.s.sol/999/run-<active-timestamp>.json \
  --before "deployments/staging/hyperevm-mainnet-${CAKE_VAULT}-activation-request.json" \
  --out "deployments/staging/hyperevm-mainnet-${CAKE_VAULT}-active.json"
```

Foundry's local EVM does not implement HyperEVM's read precompiles. The observer script uses simulation-only cheatcode responses solely to extract the real transactions, so both commands must retain `--skip-simulation` and the explicit gas limit. Those mocks are never broadcast and cannot satisfy the verifier: this command strictly validates and hashes the inactive file, replays the attestor deployment and both actual receipt-backed observation transactions, requires strictly later EVM/L1 evidence, and requires the current `userRole` to agree that the vault is active. Keep both immutable evidence files and both immutable Foundry runs.

## Resumable live testnet smoke

This section is dormant while the current testnet gate remains closed. Use it only after a reviewed manifest/configuration update makes chain 998 broadcastable and a testnet vault has passed the same activation procedure.

Use encrypted Foundry accounts whose addresses match the public `CAKE_SMOKE_ACTOR` for each phase. Before the deposit/vote phase, the investor must already hold checkpointed CAKE stake at the configured `CAKE_SMOKE_VOTE_EPOCH`; the smoke deposit is an additional deposit, while the vote must prove non-zero power from that pre-existing epoch checkpoint. Preserve every phase file; rerunning a resumable phase can produce `already-*` evidence, which does not replace the original transaction evidence required by aggregation.

Set common public inputs:

```sh
export CAKE_VAULT=0x...
export CAKE_VOTING=0x...
export CAKE_REBALANCER="$CAKE_VAULT"
export CAKE_ACTIVATION_EVIDENCE="deployments/staging/hyperevm-testnet-${CAKE_VAULT}-active.json"
```

`CAKE_REBALANCER` must exactly equal the deployed vault because the reviewed integration exposes the controlled rebalance interface at that address. `CAKE_VOTING` must be the deployment of the mandatory reviewed artifact `src/governance/CrowdVoting.sol:CrowdVoting`, with its immutable `SHARE_TOKEN()` exactly equal to `CAKE_VAULT`; stop if either binding differs. The evidence finalizer force-builds that source and archives the artifact name, build SHA-256, immutable-patched runtime hash, and share-token binding rather than accepting an artifact override.

Deposit, read ERC4626 accounting, and cast one bounded layer vote as the test investor:

```sh
export CAKE_SMOKE_ACTOR=0x...
export FOUNDRY_ACCOUNT=cake-testnet-investor
export CAKE_SMOKE_PHASE=deposit-vote
export CAKE_SMOKE_DEPOSIT_ASSETS=1000000
export CAKE_SMOKE_VOTE_EPOCH=1
export CAKE_SMOKE_VOTE_LAYER=0
export CAKE_SMOKE_VOTE_BIAS_BPS=100
export CAKE_SMOKE_EVIDENCE=deployments/staging/smoke-01-deposit-vote.json
forge script script/deploy/SmokeCake.s.sol:SmokeCake \
  --rpc-url hyperevm_testnet \
  --sender "$CAKE_SMOKE_ACTOR" \
  --account "$FOUNDRY_ACCOUNT" \
  --broadcast --slow
```

Start a one-leg, tightly bounded rebalance as the manager. `CAKE_SMOKE_REBALANCE_ASSET` is the reviewed CoreWriter action asset ID, and the integer size values use the protocol's native size units.

```sh
export CAKE_SMOKE_ACTOR=0x...
export FOUNDRY_ACCOUNT=cake-testnet-manager
export CAKE_SMOKE_PHASE=rebalance
export CAKE_SMOKE_MAX_ORDER_SZI=1
export CAKE_SMOKE_TOLERANCE_SZI=1
: "${CAKE_SMOKE_REBALANCE_ASSET:?set the reviewed CoreWriter action asset ID}"
: "${CAKE_SMOKE_TARGET_SZI:?set the reviewed target size}"
export CAKE_SMOKE_EVIDENCE=deployments/staging/smoke-02-rebalance-start.json
forge script script/deploy/SmokeCake.s.sol:SmokeCake \
  --rpc-url hyperevm_testnet \
  --sender "$CAKE_SMOKE_ACTOR" \
  --account "$FOUNDRY_ACCOUNT" \
  --broadcast --slow
```

Set `CAKE_SMOKE_REBALANCE_ASSET` and `CAKE_SMOKE_TARGET_SZI` to an explicitly reviewed, low-risk testnet leg before running; the guards above stop if either is absent. The script bounds the deadline, order size, attempts, and slippage but cannot choose a financially safe market action for the operator.

Advance one bounded action at a time as the keeper, using a new evidence filename on every invocation:

```sh
export CAKE_SMOKE_ACTOR=0x...
export FOUNDRY_ACCOUNT=cake-testnet-keeper
export CAKE_SMOKE_PHASE=rebalance
export CAKE_SMOKE_EVIDENCE=deployments/staging/smoke-03-rebalance-advance.json
forge script script/deploy/SmokeCake.s.sol:SmokeCake \
  --rpc-url hyperevm_testnet \
  --sender "$CAKE_SMOKE_ACTOR" \
  --account "$FOUNDRY_ACCOUNT" \
  --broadcast --slow
```

Repeat with `smoke-04-...`, `smoke-05-...`, and so on until the sibling rebalancer reports `Completed` (`resultA` is `11` and `resultB` is a non-zero completed epoch). The script then records `already-complete` without starting another rebalance. Stop and investigate any failed/unexpected phase, retry, order, or position state.

Request a conservative partial withdrawal as the original investor. Read `nextRequestId()` first and set that exact value; retain the request evidence.

```sh
export CAKE_SMOKE_ACTOR=0x...
export FOUNDRY_ACCOUNT=cake-testnet-investor
export CAKE_SMOKE_PHASE=request-withdrawal
export CAKE_SMOKE_WITHDRAWAL_SHARES=100000
export CAKE_SMOKE_MIN_WITHDRAWAL_ASSETS=99000
export CAKE_SMOKE_WITHDRAWAL_DEADLINE_SECONDS=259200
: "${CAKE_SMOKE_REQUEST_ID:?set the exact nextRequestId value}"
export CAKE_SMOKE_EVIDENCE=deployments/staging/smoke-10-withdrawal-request.json
forge script script/deploy/SmokeCake.s.sol:SmokeCake \
  --rpc-url hyperevm_testnet \
  --sender "$CAKE_SMOKE_ACTOR" \
  --account "$FOUNDRY_ACCOUNT" \
  --broadcast --slow
```

The request deadline must be between one and seven days; the explicit three-day value above leaves time after the 24-hour cooldown. Wait through the configured withdrawal cooldown and the protocol's settlement path. Confirm the reviewed request now reports non-zero claimable assets, then claim with the same request ID:

```sh
export CAKE_SMOKE_PHASE=claim
: "${CAKE_SMOKE_CLAIMED_STATUS:?set the reviewed withdrawal claimed enum value}"
export CAKE_SMOKE_EVIDENCE=deployments/staging/smoke-11-withdrawal-claim.json
forge script script/deploy/SmokeCake.s.sol:SmokeCake \
  --rpc-url hyperevm_testnet \
  --sender "$CAKE_SMOKE_ACTOR" \
  --account "$FOUNDRY_ACCOUNT" \
  --broadcast --slow
```

`CAKE_SMOKE_CLAIMED_STATUS` must be the audited deployed vault's exact claimed-status enum value. It is intentionally not hard-coded while the sibling-owned withdrawal contract is being integrated; derive and review it from that release's source and ABI rather than guessing.

Aggregate at least the original deposit/vote, rebalance start, every rebalance advance through `Completed`, request, and claim files:

```sh
bun run scripts/finalize-smoke-evidence.ts \
  --activation-request "deployments/staging/hyperevm-testnet-${CAKE_VAULT}-activation-request.json" \
  --activation "$CAKE_ACTIVATION_EVIDENCE" \
  --phase deployments/staging/smoke-01-deposit-vote.json \
  --phase deployments/staging/smoke-02-rebalance-start.json \
  --phase deployments/staging/smoke-03-rebalance-advance.json \
  --phase deployments/staging/smoke-10-withdrawal-request.json \
  --phase deployments/staging/smoke-11-withdrawal-claim.json \
  --broadcast broadcast/SmokeCake.s.sol/998/run-<timestamp-01>.json \
  --broadcast broadcast/SmokeCake.s.sol/998/run-<timestamp-02>.json \
  --broadcast broadcast/SmokeCake.s.sol/998/run-<timestamp-03>.json \
  --broadcast broadcast/SmokeCake.s.sol/998/run-<timestamp-10>.json \
  --broadcast broadcast/SmokeCake.s.sol/998/run-<timestamp-11>.json \
  --out "deployments/staging/hyperevm-testnet-${CAKE_VAULT}-smoke.json"
```

Supply exactly one immutable `--broadcast` for each `--phase`, in the same lifecycle order, and add every additional advance as a paired phase/run. The finalizer derives calls from RPC calldata rather than Foundry labels, consumes every transaction exactly once, pins the deposit phase's ERC4626 accounting reads, binds the complete rebalance-plan calldata and every bounded advance, and validates protocol events for the deposit, stake-powered vote, planned/completed rebalance, newly created withdrawal request, and matching claim. It also binds every transaction after the exact active evidence, proves the vault/rebalancer and immutable CrowdVoting/share-token relationships, archives reviewed dependency build/runtime hashes, and refuses failed, duplicate, reordered, unrelated, or overwrite attempts.

## Finalize the immutable deployment artifact

Finalization requires and hashes the exact broadcast-ready preflight, inactive and active activation observations and their two immutable observer broadcasts, deployment plan, and every immutable Foundry run that contains an original deployment transaction. It rechecks commit/manifest/snapshot/code hashes/signer/recipients/CREATE2 intent and exact safety defaults, replays the attestor deployment plus both receipt-backed activation observations, verifies both build artifacts' Solc/Cancun/IR/optimizer/no-metadata settings, and fetches each transaction and receipt from RPC to match hash, sender, destination, calldata, nonce, value, block, status, and gas. Deployment, activation, and smoke archival replay is forced through the checked public RPC endpoint; an arbitrary `CAKE_RPC_URL` override is rejected. Exactly one registry and one vault deployment transaction must be supplied, including across interrupted/resumed runs; mutable `run-latest.json` and overwrite attempts are rejected.

For mainnet, omit `--smoke` because `SmokeCake.s.sol` is testnet-only:

```sh
bun run scripts/finalize-deployment-artifact.ts \
  --network mainnet \
  --broadcast broadcast/DeployCake.s.sol/999/run-<timestamp>.json \
  --preflight deployments/attestations/hyperevm-mainnet-preflight-<run-id>.json \
  --plan deployments/staging/hyperevm-mainnet-plan-<run-id>.json \
  --activation-request "deployments/staging/hyperevm-mainnet-${CAKE_VAULT}-activation-request.json" \
  --activation-request-broadcast broadcast/ObserveHyperCoreActivation.s.sol/999/run-<inactive-timestamp>.json \
  --activation "deployments/staging/hyperevm-mainnet-${CAKE_VAULT}-active.json" \
  --activation-broadcast broadcast/ObserveHyperCoreActivation.s.sol/999/run-<active-timestamp>.json \
  --out "deployments/hyperevm-mainnet/${CAKE_VAULT}.json"
```

If deployment resumed after an interruption, add the earlier immutable run as another `--broadcast .../run-<timestamp>.json`; the finalizer combines unique runs and rejects duplicates or unrelated transactions.

For a future enabled testnet deployment, add:

```sh
--smoke "deployments/staging/hyperevm-testnet-${CAKE_VAULT}-smoke.json"
```

Validate finalized evidence against the strict schemas before review. Run this from `contracts/` and replace the two paths with the files being reviewed:

```sh
python3 - <<'PY'
import json
from pathlib import Path
from referencing import Registry, Resource
from jsonschema import Draft202012Validator, FormatChecker

schemas = Path("deployments/schema")
smoke_schema = json.loads((schemas / "smoke-evidence.schema.json").read_text())
artifact_schema = json.loads((schemas / "deployment-artifact.schema.json").read_text())
registry = Registry().with_resource(
    "smoke-evidence.schema.json",
    Resource.from_contents(smoke_schema),
)
validator = Draft202012Validator(
    artifact_schema,
    registry=registry,
    format_checker=FormatChecker(),
)
artifact = Path("deployments/hyperevm-mainnet/0x....json")
validator.validate(json.loads(artifact.read_text()))
print(f"valid: {artifact}")
PY
```

Commit the immutable artifact only after independent review. Attestations and staging evidence are inputs; archive them under the organization's evidence-retention policy. Never edit a finalized artifact in place—investigate and produce a separately reviewed release if any input is wrong.

## Mainnet multisig handoff checklist

The deployment assigns final role recipients in the vault constructor, so handoff is a verification and acceptance ceremony, not an unreviewed role-transfer transaction. The deployer must never receive a role. Mainnet remains restricted in `WithdrawOnly` with zero global gross exposure and zero default market cap; the deployment and handoff include no launch-mode or cap-increase transaction.

Require independent reviewers and multisig signers to complete and retain this checklist:

- [ ] Reproduce the build from `source.commit` with the exact compiler/settings in the artifact and match both build-artifact hashes.
- [ ] Validate the checked mainnet manifest and deployment artifact schemas; match the network-manifest, canonical-snapshot, Foundry-config, and immutable broadcast hashes.
- [ ] Independently recompute both CREATE2 addresses from the recorded factory, salts, init-code hashes, and constructor arguments; match the deployed registry/vault addresses and runtime code hashes.
- [ ] Match every artifact transaction to a successful chain-999 receipt, signer, block, calldata, and value; confirm there are no pending, failed, or unexplained transactions.
- [ ] Match both creation receipts to 30,000,000-gas big blocks, review the attested exact gas estimates and `eth_bigBlockGasPrice`, and independently verify `eth_usingBigBlocks(CAKE_DEPLOYER)` is now `false`.
- [ ] Verify canonical Circle USDC, CoreWriter, factory, and required HyperCore precompile behavior against the checked manifest at handoff time.
- [ ] Read all 68 registry entries on chain; match the asset count, canonical configuration hash, manifest root, metadata source hash, target weights, perp indexes/action IDs, and risk caps.
- [ ] Verify the vault's complete constructor configuration: USDC, registry, five AccessControl role holders, configured fee recipient, 48-hour governance delay, 24-hour rebalance cooldown, 24-hour withdrawal cooldown, configured loss/margin/leverage/price-age limits, `WithdrawOnly`, zero gross-exposure cap, and zero default per-market cap.
- [ ] Verify `DEFAULT_ADMIN_ROLE`, `MANAGER_ROLE`, `KEEPER_ROLE`, `PAUSER_ROLE`, and `FEE_RECIPIENT_ROLE` on the vault against the IDs, contract, and holders recorded in `roles`. Query every role for the deployer and confirm all are false. Separately verify the registry admin and configured fee recipient against the constructor authorities recorded in `authorities`.
- [ ] Verify admin, manager, pauser, and fee-recipient addresses have contract bytecode and are pairwise distinct from each other, the keeper, and deployer.
- [ ] For every multisig, verify chain, address, owners, threshold, nonce, enabled modules, guards, fallback handler, and recovery policy in its native interface. Obtain explicit acceptance from the intended owner set.
- [ ] Verify the keeper's key custody, least-privilege operating policy, monitoring, rate limits, rotation/revocation procedure, and inability to perform admin/manager/pauser actions.
- [ ] Review both activation evidence files, the public activation action reference, the later observed L1 block, and current `coreUserExists`/`userRole` agreement. Confirm no duplicate activation transfer is pending.
- [ ] Confirm no launch-mode change, exposure-cap increase, or market-cap increase is bundled with deployment, activation, or handoff. Confirm `mainnetHandoff.vaultRemainsRestricted` is true and the vault still reads as `WithdrawOnly` with zero caps.
- [ ] Configure monitoring and alerts for role changes, mode changes, cap changes, deposits/withdrawals, votes, CoreWriter actions, rebalance phase failures, stale prices, drawdown/loss limits, and HyperCore account state before enabling new risk.
- [ ] Archive the signed reviewer checklist, immutable artifact, broadcast, receipts, source commit, build outputs, activation evidence, multisig configuration snapshots, and incident contacts.

Any later transition out of `WithdrawOnly` or any non-zero exposure/market cap is a separate governance release. It must use the integrated vault's audited governance entry points, satisfy the 48-hour delay and multisig policy, include independently decoded calldata and new risk analysis, and be executed only after monitoring is live. This runbook intentionally does not invent governance calldata before the dependent governance contracts are integrated.
