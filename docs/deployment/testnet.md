# HyperEVM testnet deployment

> [!CAUTION]
> This runbook does not authorize mainnet or significant TVL. CAKE requires an independent professional audit of the exact release before significant TVL, even if every testnet step passes.

## Purpose and integration gate

This is the four-eyes runbook for chain ID `998`. The documentation branch has no Foundry deployment script, ABI, role constants, deployment manifest, keeper executable, simulator, or contracts. The release owner must reconcile exact commands and reads from those artifacts before using this guide; an invented selector or an unchecked blank address is a stop condition.

One person operates the signer and a second person independently reads the chain, manifest, hashes, and results. Record UTC timestamps and links/hashes for every step.

## 1. Freeze the release

- Record the git commit, clean-tree status, dependency lock hash, Foundry version, Solidity compiler/optimizer/via-IR/EVM settings, and expected CREATE/CREATE2 addresses.
- Run all build, unit, fuzz, invariant, fork, static-analysis, and integration checks from a fresh checkout. Archive machine-readable results.
- Produce a reproducible build and compare local creation/runtime bytecode with a second machine.
- Pin the versioned asset manifest, deployment configuration, accepted fee/reward configuration, voting parameters, and intended role holders. Record hashes rather than filenames alone.
- Pin the release trust root independently: anchor expected digests onchain or verify signatures with an offline public key distributed separately from mutable artifacts. A digest/signature stored only beside the file it describes is not trusted.
- Set conservative testnet caps. Deploy paused/inactive if the implementation supports staged activation.
- Confirm the deployment record will contain chain ID, commit, compiler profile, deployment block, addresses, transaction hashes, runtime-code hashes, proxy/implementation relationships, role holders, initial parameters, and asset-manifest hash.

## 2. Verify the target network and system features

Use a task-specific shell variable, not a wallet default:

```bash
export CAKE_TESTNET_RPC_URL=https://rpc.hyperliquid-testnet.xyz/evm
cast chain-id --rpc-url "$CAKE_TESTNET_RPC_URL"
cast code 0x3333333333333333333333333333333333333333 \
  --rpc-url "$CAKE_TESTNET_RPC_URL"
```

The chain ID must be exactly `998` and CoreWriter bytecode must be non-empty. Independently query a required read precompile with a known-valid testnet asset and compare the scale with the official metadata. Confirm every CoreWriter action ID the release needs is supported **now**; network features evolve and the existence of code alone is insufficient.

Also verify:

- the operator RPC and an independent fallback agree on chain ID, recent block, deployed bytecode, and test balances;
- the chosen EVM explorer works for chain `998`, and the [testnet Core explorer](https://app.hyperliquid-testnet.xyz/explorer) is available for later action reconciliation;
- the RPC supports the log window/rate needed by monitoring, or a tested indexer/archive source fills the gap;
- current [interaction timing](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings) and [CoreWriter action encoding](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore) match the audited adapter.

### Large-contract deployment

HyperEVM has small and big blocks. If deployment gas exceeds the current small-block limit, follow the official [dual-block procedure](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/dual-block-architecture): first make the deployer an existing Core user, enable `usingBigBlocks` through the authenticated HyperCore action, verify the flag, deploy using the big-block fee path, then disable the flag and verify it is off. Do not leave a signer on the unintended block lane.

## 3. Prepare roles and signers

Create and independently verify distinct identities for:

| Identity | Testnet responsibility | Required property |
| --- | --- | --- |
| Deployer | Deployment only | Hardware/encrypted signer; temporary authority removed after handoff |
| Governance/timelock | Strategic role and parameter changes | Same control flow intended for mainnet; delay may be shorter but nonzero and rehearsed |
| Guardian | Smallest emergency pause/exit-only surface | Cannot unpause, upgrade, redirect assets, or increase exposure |
| Keeper A / Keeper B | Deterministic execution and failover | Separate keys and preferably separate operators/RPCs; only one broadcaster for a plan |
| Fee recipient / treasury | Receives only disclosed fees/rewards | Nonzero, expected code/owners; no implicit admin rights |
| Test user/voter | Deposit, redeem, stake, vote | Not an admin or keeper |

Derive the actual role graph from the final ABI and access-control tests. Record each role identifier, role administrator, current member, grant transaction, delay, and accepted handoff. If the design is ownership-based, document the exact owner and two-step transfer instead of pretending roles exist. No deployer EOA remains proxy admin, implementation owner, timelock admin, or vault admin after handoff.

## 4. Fund HYPE and USDC on the correct ledgers

HYPE is native gas on HyperEVM; it is not an ERC-20. Fund the deployer, governance executor (if it submits EVM transactions), guardian, keepers, and test users with enough **testnet HyperEVM HYPE** for deployment, retries, smoke tests, and emergency operations. Official builder tools list third-party faucets, whose availability is not guaranteed. A Core HYPE balance is not an EVM gas balance until transferred.

For mock USDC:

1. Follow the official [testnet faucet](https://hyperliquid.gitbook.io/hyperliquid-docs/onboarding/testnet-faucet). Eligibility currently requires the same address to have deposited on mainnet. Privy email wallets may differ across environments; do not assume eligibility or ask anyone to expose a recovery phrase.
2. Keep enough mock USDC on HyperCore for account activation and canary trading, and transfer a separately recorded amount to HyperEVM for ERC-4626 deposits.
3. Verify the exact EVM USDC contract. In current HyperCore metadata, the USDC `evmContract.address` can be a gateway/link contract rather than the ERC-20 accepted by the vault. Resolve its current `token()` where that gateway ABI applies, then independently check `code`, `symbol()`, `decimals()`, transfer behavior, and the asset manifest. Never select by ticker alone.
4. Confirm balances on each ledger after transfer. Core→EVM transfers wait for a later EVM block; they are not complete because a UI says “submitted.”

The generic `0x2222222222222222222222222222222222222222` system address is the special HYPE transfer address. **Sending USDC or another token there can lose it.** Only linked assets can move between Core and EVM, and linked-contract bytecode/supply must be verified as described in the official [Core ↔ EVM transfer caveats](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers).

## 5. Validate the asset manifest

The manifest is a versioned, canonical input shared by deployment, contracts, simulator, keeper, and monitoring. Consumers verify its content against the independently pinned release trust root before use. For every quote asset and market, it must record and validate:

- network name, EVM chain ID, schema/version, generation time, source endpoints, and content hash;
- market kind (`spot`, canonical perp, or named builder-deployed perp), exact Core asset ID, Core token index/token ID where applicable, and EVM ERC-20/gateway addresses where applicable;
- canonical Core name plus display symbol; never identity by ticker/display symbol alone;
- EVM token decimals, Core `weiDecimals`, `szDecimals`, price scale/tick/lot rules, and rounding behavior;
- quote/collateral identity and the allowed price/valuation source with freshness and invalid-data behavior;
- lifecycle state (`candidate`, `active`, `exit-only`, `disabled`), target limits, exposure/leverage caps, liquidity/slippage/order-size limits, and any margin/funding constraints;
- evidence of independent metadata/code checks and the reviewer approvals.

HyperCore asset IDs are network-specific. Canonical perps use their index in `meta`; builder-deployed perps use the documented dex/index encoding; spot orders use `10000 + spotMeta.universe[index].index`. A spot asset ID is not a token index or token ID. Check the current official [asset-ID rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids) and [tick/lot rules](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/tick-and-lot-size) against the adapter tests.

Reject a manifest if IDs differ between sources, decimals/scales are untested, a market is halted/illiquid, an oracle can be stale/manipulated, target bps do not follow the final voting rule, a cap exceeds the audited hard maximum, or the hash differs anywhere in the release bundle.

## 6. Deploy inactive

The integrated Foundry workspace must publish its exact script contract, arguments, expected addresses, and hardware/keystore invocation. Its generic shape is:

```bash
forge script <verified-script-path>:<verified-script-contract> \
  --rpc-url "$CAKE_TESTNET_RPC_URL" \
  --broadcast
```

Do not paste a private key into the command or environment. The placeholders above are intentionally not executable in this branch; copying a guessed script name would be less safe than stopping.

After every transaction:

- compare sender, nonce, chain ID, target/created address, value, calldata/constructor arguments, gas lane, and receipt with the signed plan;
- record the deployment transaction/block and runtime-code hash;
- compare runtime code with the reproducible local build, accounting for immutables and metadata;
- if proxy-based, identify and verify proxy, implementation, beacon (if any), and admin; check storage slots and initialization exactly once;
- confirm every address is nonzero, unique where required, and has the expected code before using it in another step.

Keep deposits, mints, and CoreWriter execution inactive while configuring the manifest, bounds, fees/rewards, voting, treasury, pause domains, and roles.

## 7. Activate the protocol’s Core account

CoreWriter acts on behalf of its immediate calling contract (`msg.sender`), not the keeper EOA. Derive that **Core account contract** from the final ABI and deployment trace: it may be the ERC-4626 vault or an audited strategy/executor/adapter. The deployment record must pin the address/code hash and identify exactly which of its balances belong to the enumerated CAKE-backing account set; treasury, fee-recipient, and unrelated protocol value is excluded. A new Core account pays a one-time `1` quote-token fee on its first incoming transaction, and an unactivated account cannot send CoreWriter actions. See the official [activation fee](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/activation-gas-fee).

1. Independently verify the exact Core account contract from code/config, then send a deliberately small, recorded Core quote-asset activation transfer to that address, budgeting the one-time fee plus a nonzero remaining balance.
2. Wait until HyperCore reports that contract as an existing account and verify the received/net amount.
3. Wait for a later block before the first CoreWriter call. An EVM→Core transfer in the same block does not initialize the caller in time.
4. Reconcile that activation funds are included exactly once in the intended `totalAssets`/seed-accounting policy.

Do not send production-like capital or activate unrelated addresses.

## 8. Hand off roles and activate user flows

Execute the deployment’s role handoff in its reviewed order. For each change, verify the event and read the role/owner from both primary and fallback RPCs. Test that unauthorized accounts revert.

Before opening deposits, the independent reviewer must confirm:

- exact chain/address/code/deployment/manifest hashes match the signed record;
- deployer authority is revoked or transferred as designed;
- timelock delay and multisig owner/threshold/module/guard configuration match the record;
- guardian and keeper powers are no broader than [the administration policy](../protocol.md#administrative-powers);
- fees/rewards, targets, leverage, caps, pause domains, and recipients match the reviewed values;
- the declared protocol Core account contract is activated and mapped into accounting; required precompiles/CoreWriter actions still work;
- monitoring, alert routing, fallback RPC, and at least two keeper instances are ready, with one broadcaster;
- source/runtime verification is complete or a documented verifier outage has an approved, time-bounded exception with standard-json evidence already published elsewhere.

Activate the smallest flow first under a low deposit cap. Do not combine deployment, role handoff, unpause, target increase, and a large deposit into one opaque batch.

## 9. Smoke tests

Use minimal testnet amounts and a non-privileged user unless the test explicitly covers a role. Record expected and actual balances/events at every state.

1. **Read-only baseline:** read chain ID, code hashes, roles, pause state, fee/reward parameters, caps, accepted target version, `totalSupply`, `totalAssets`, Core balances/positions/open orders, and keeper HYPE.
2. **ERC-4626 deposit/mint:** compare preview with actual assets/shares using the deployed rounding/fee rules. Confirm assets and shares went only to intended addresses and `totalAssets`/price per share did not jump unexpectedly.
3. **Accounting transition:** transfer/invest a tiny amount and prove `totalAssets` counts it exactly once before, during, and after EVM/Core movement.
4. **Voting:** stake, submit at least two distinguishable ballots, cross the epoch boundary, reproduce weights/rounding/quorum offchain, and verify the finalized target version/hash. Test a no-vote or no-quorum epoch.
5. **Simulator and keeper dry run:** pin the same state and confirm both produce a deterministic bounded plan without signing. Any difference is investigated, not hand-adjusted.
6. **CoreWriter canary:** submit one smallest-valid, safely bounded action. Link plan ID → EVM transaction → writer enqueue → HyperCore acceptance/rejection → order/fill/cancel → resulting balances. A mined EVM receipt alone is not a pass.
7. **Partial/failure path:** exercise a rejected, expired, partial-fill, or canceled plan on testnet; prove retry/idempotency and accounting reconciliation without duplicate exposure.
8. **Withdraw/redeem:** exercise immediate liquidity and, if implemented, the request/claim or insufficient-liquidity path. Compare preview, burned shares, assets, liability state, and pause behavior.
9. **Authorization:** prove keeper cannot choose arbitrary targets/calldata/recipients; guardian cannot unpause/increase risk; user cannot administer; revoked keeper cannot submit a new call.
10. **Pause and recovery:** pause each documented domain, verify exactly which user/keeper calls fail or remain available, reconcile already-enqueued actions, then unpause through the intended timelock path.
11. **Limits:** test deposit/exposure/leverage/slippage/dust/staleness/cooldown/reward caps at `limit - 1`, `limit`, and `limit + 1` base unit where meaningful.
12. **Frontend:** connect a testnet wallet, reject chain `999`, verify displayed addresses/manifest/target/`totalAssets`/price per share from canonical reads, submit a minimal flow, and ensure explorer links use the correct EVM and Core explorers.

Repeat after any code, compiler, constructor, manifest, role, or risk-parameter change.

## 10. Verify source and release evidence

Verify every contract’s source on a chain-998-capable verifier. Explorer support changes; keep `HYPEREVM_EXPLORER_URL` and API URL configurable and do not claim success from a mainnet-only verifier. For proxy designs, verify proxy and implementation separately.

Archive and publish as appropriate:

- standard-json compiler input/output, exact source commit, dependency hashes, compiler/settings, constructor arguments, linked libraries, and CREATE salt;
- deployment transactions, addresses, block numbers, runtime bytecode/code hashes, initialization calls, proxy slots, and verification links/results;
- manifest and configuration hashes, role graph/holders, timelock/multisig settings, and activation transaction;
- smoke-test transaction/Core links, expected/actual results, known deviations, and operator/reviewer sign-off.

Source verification improves transparency; it does not prove that the code is correct, initialized safely, or audited.

## 11. Containment and rollback

Blockchain transactions cannot be rolled back. “Rollback” means containing exposure, preserving user claims, restoring offchain configuration, and retiring/redeploying when necessary.

### Before activation or user funds

- Stop the deployment sequence; do not initialize or grant more authority.
- Mark addresses abandoned in the deployment registry and frontend configuration.
- Revoke temporary roles if safe, preserve all evidence, fix the release, redeploy to new addresses, and repeat the runbook.

### After activation but before material exposure

- Pause new deposits/mints and new rebalance legs through the documented authority.
- Stop keepers, revoke compromised/incorrect keeper roles, and remember that revocation does not cancel already-enqueued actions.
- Enumerate EVM transactions, pending CoreWriter actions, open orders, fills, transfers, balances, positions, claims, and accrued fees from independent sources.
- Cancel known open orders and unwind only through audited, bounded, reduce-only paths. Observe each Core result before the next leg.
- Return value to liquid USDC only through verified routes; keep withdrawals/claims available whenever solvency and the audited lifecycle permit.
- Point the frontend at a read-only incident page or the last known-good deployment only after verifying its chain/address/code hashes. Never silently map a new ABI to an old address.

### After user funds or uncertain accounting

Declare an incident and follow the mainnet-grade contact/escalation process even on testnet. Freeze risk-increasing actions, preserve logs, notify affected testers with transaction evidence, and do not resume until accounting reconciles exactly. If contract correctness is in doubt, retire rather than “testing in production.” An upgrade, if the audited design permits one, follows its timelock, review, storage, simulation, and verification process; emergency pressure does not justify an unreviewed implementation.

## Completion record

Deployment is complete only when every step has an owner, UTC time, evidence link/hash, reviewer, and pass/fail result; all failures have an approved resolution; and the signed deployment record is the single source used by frontend, keeper, simulator, monitoring, and future governance proposals.
