# 0x onboarding production runbook

This document covers the same-chain HyperEVM path that swaps an allowlisted token to the CAKE deployment's canonical USDC and then performs a separate ERC4626 deposit. It is both a deployment checklist and an incident-recovery guide.

The security boundary is deliberate: the CAKE vault accepts canonical USDC only. It never receives or executes 0x calldata, and no quoted amount is used for vault accounting or share pricing. A confirmed swap leaves USDC in the user's wallet; the application re-reads that balance, calls `previewDeposit`, and submits the vault deposit as a new transaction.

> **Do not copy the illustrative addresses below into production.** Addresses made from repeated `1`, `2`, or `3` digits and the `.invalid` RPC host are intentionally non-production values. Obtain the canonical USDC and vault addresses from the audited deployment output, verify them on HyperEVM, and then create the production secret.

## Production configuration

The Worker requires three secret bindings:

| Binding | Contents | Exposure rule |
| --- | --- | --- |
| `ZERO_EX_API_KEY` | A live 0x API credential | Server only. Never prefix it with `NEXT_PUBLIC_`, return it from an endpoint, place it in analytics, or log request headers. |
| `CAKE_DEPLOYMENT_MANIFEST_JSON` | Chain, RPC, canonical USDC, and CAKE vault configuration | Loaded and validated on the server. A safe subset is rendered to the page. |
| `ZERO_EX_ONBOARDING_CONFIG_JSON` | Feature switch, limits, slippage policy, gas reserve, and sell-token allowlist | Loaded and validated on the server. Treat changes as production releases. |

All three names are declared in `wrangler.jsonc` under `secrets.required`; Wrangler therefore validates their presence during development and deployment. Production code also fails closed with `503 CONFIGURATION_ERROR` if configuration cannot be loaded.

### Deployment manifest schema

`CAKE_DEPLOYMENT_MANIFEST_JSON` has a strict top-level object: unknown top-level fields are rejected, and only the nested fields listed below are consumed. Do not rely on unrecognized nested metadata surviving validation.

| Field | Required constraint |
| --- | --- |
| `chainId` | Integer literal `999`. |
| `rpcUrl` | Valid `https://` URL for a production HyperEVM JSON-RPC provider. |
| `canonicalUsdc.symbol` | Literal `USDC`. |
| `canonicalUsdc.address` | Valid, nonzero EVM address for the vault asset on chain 999. |
| `canonicalUsdc.decimals` | Integer from 0 through 36; verify on-chain rather than assuming 6. |
| `cakeVault.symbol` | Literal `CAKE`. |
| `cakeVault.address` | Valid, nonzero EVM address for the audited ERC4626 vault on chain 999. |
| `cakeVault.decimals` | Integer from 0 through 36; verify on-chain. |

Illustrative, deliberately unusable example:

```json
{
  "chainId": 999,
  "rpcUrl": "https://rpc.example.invalid/hyperevm",
  "canonicalUsdc": {
    "symbol": "USDC",
    "decimals": 6,
    "address": "0x1111111111111111111111111111111111111111"
  },
  "cakeVault": {
    "symbol": "CAKE",
    "decimals": 18,
    "address": "0x2222222222222222222222222222222222222222"
  }
}
```

Before rollout, verify at one block height that:

1. the RPC returns chain ID `999`;
2. both addresses have bytecode;
3. `cakeVault.asset()` equals `canonicalUsdc.address` when checked against the deployed vault interface;
4. token symbols and decimals match the manifest; and
5. the addresses match the signed deployment record used by the contract-release process.

Do not use a bridged or similarly named USDC address. Changing canonical USDC is a deployment-level event, not an onboarding configuration tweak.

### Onboarding policy schema

`ZERO_EX_ONBOARDING_CONFIG_JSON` is also strict. Unknown fields are rejected.

| Field | Required constraint |
| --- | --- |
| `enabled` | Boolean. Set `false` for the operational circuit breaker. The rest of the object must remain valid even when disabled. |
| `quoteTtlSeconds` | Integer from 10 through 30, inclusive. See [Local quote lifetime](#local-quote-lifetime). |
| `nativeGasReserveWei` | Positive base-10 integer string, at most `uint256`. This is protected in addition to the submitted maximum swap fee. |
| `slippageBps.min` | Integer from 1 through 500. |
| `slippageBps.default` | Integer from 1 through 500. |
| `slippageBps.max` | Integer from 1 through 500. |
| `slippageBps` ordering | `min <= default <= max`. One basis point is 0.01%. |
| `sellTokens` | 1–32 entries with unique addresses; canonical USDC is forbidden. |

Every amount is a base-unit integer string with no sign, decimal point, exponent, or leading zero. `minSellAmount` and `maxSellAmount` must be positive and no greater than `uint256`; the minimum cannot exceed the maximum.

An ERC20 entry has this shape:

| Field | Required constraint |
| --- | --- |
| `kind` | Literal `erc20`. |
| `name` | Trimmed string, 1–40 characters. |
| `symbol` | 1–12 ASCII letters, digits, `.`, `_`, or `-`. |
| `decimals` | Integer from 0 through 36. |
| `address` | Valid, nonzero EVM address. |
| `minSellAmount`, `maxSellAmount` | Positive base-unit integer strings. |

The native entry has fixed identity fields: `kind: "native"`, `symbol: "HYPE"`, `decimals: 18`, and the 0x native-token sentinel `0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee`. The sentinel is not a token contract address.

Illustrative configuration:

```json
{
  "enabled": true,
  "quoteTtlSeconds": 20,
  "nativeGasReserveWei": "10000000000000000",
  "slippageBps": {
    "min": 10,
    "default": 50,
    "max": 100
  },
  "sellTokens": [
    {
      "kind": "erc20",
      "name": "Illustrative Token",
      "symbol": "FAKE",
      "decimals": 18,
      "address": "0x3333333333333333333333333333333333333333",
      "minSellAmount": "1000000000000000",
      "maxSellAmount": "1000000000000000000000"
    },
    {
      "kind": "native",
      "symbol": "HYPE",
      "decimals": 18,
      "address": "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
      "minSellAmount": "1000000000000000",
      "maxSellAmount": "100000000000000000000"
    }
  ]
}
```

An allowlist entry is a security and support decision, not a claim that 0x can always route the token. Before adding an ERC20:

- verify address, proxy implementation, decimals, and symbol on chain 999;
- reject fee-on-transfer, rebasing, reflection, blacklist-sensitive, or otherwise nonstandard transfer behavior unless separately audited and implemented;
- choose minimum and maximum amounts from liquidity and loss-budget analysis, not UI convenience;
- obtain successful indicative and firm quotes at boundary amounts;
- require a positive zero-tax determination for the canonical-USDC buy leg and ERC20 sell leg; treat `null` as undetermined, and separately verify transfer behavior because 0x may not report transfer-tax metadata; and
- define an owner and removal procedure for proxy upgrades, tax changes, liquidity loss, or repeated simulation failures.

The quote policy rejects any nonzero tax metadata. It also rejects `null` or omitted tax status for the economically relevant canonical-USDC buy leg and ERC20 sell leg.

### Same-origin request schema

The browser may only `POST /api/zero-ex/quote` with `Content-Type: application/json`. The body is limited to 4 KiB and must contain exactly:

```json
{
  "kind": "quote",
  "taker": "0x4444444444444444444444444444444444444444",
  "sellToken": "0x3333333333333333333333333333333333333333",
  "sellAmount": "1000000000000000000",
  "slippageBps": 50
}
```

`kind` is `price` or `quote`; `taker` and `sellToken` are valid addresses; `sellAmount` is a positive base-unit integer string; and `slippageBps` is an integer from 1 through 500 before the narrower deployment policy is applied. The request cannot choose `chainId`, `recipient`, `buyToken`, API endpoint, approval target, transaction target, or calldata. The handler requires an exact same-origin `Origin` and rejects conflicting Fetch Metadata before consuming rate-limit quota.

## Cloudflare provisioning

### Secrets

Create secrets interactively from `workers/www-cakeindex` so values do not appear in shell history:

```sh
bunx wrangler secret put ZERO_EX_API_KEY
bunx wrangler secret put CAKE_DEPLOYMENT_MANIFEST_JSON
bunx wrangler secret put ZERO_EX_ONBOARDING_CONFIG_JSON
```

`wrangler secret put` creates and deploys a Worker version immediately. For a gradual-version release, use `wrangler versions secret put <NAME>` and then deploy the resulting version through the normal controlled rollout. Always target the intended Cloudflare account and environment explicitly when the project gains named Wrangler environments.

For local development only, place the same names in an uncommitted `.dev.vars` file beside `wrangler.jsonc`. Never commit `.dev.vars`, paste the live 0x key into an issue, or use Wrangler plaintext `vars` for the credential. Use a separate, restricted 0x key for local development.

After secret creation, run a configuration-only smoke check before funding a wallet. A rendered onboarding page proves that the schemas loaded; it does not prove that the addresses are correct, so complete the on-chain checks above as a separate release gate.

### Rate-limit bindings

The Worker expects two independent Cloudflare Rate Limiting bindings:

| Binding | Key | Repository limit | Purpose |
| --- | --- | --- | --- |
| `ZERO_EX_IP_RATE_LIMITER` | `CF-Connecting-IP` | 60 calls per 60 seconds | Coarse connection-level protection before body parsing. |
| `ZERO_EX_TAKER_RATE_LIMITER` | Normalized wallet address | 12 calls per 60 seconds | Stable per-wallet protection for price and firm-quote traffic. |

The `namespace_id` values in `wrangler.jsonc` must be positive integer strings unique within the Cloudflare account unless counter sharing is intentional. Confirm that `25001` and `25002` do not collide with another Worker before the first production deployment. Reusing a namespace shares counters for equal keys across Workers.

Production fails closed when either expected binding is absent. Local OpenNext/Wrangler development may use emulated bindings; that behavior must not be treated as evidence that production bindings exist.

Cloudflare documents these counters as local to a Cloudflare location, permissive, and eventually consistent. They are abuse friction, not accurate billing or sponsorship accounting. The IP limiter is intentionally secondary because NATs and privacy proxies can place many users behind one address. Monitor returned `429` responses through Workers observability, and add account-wide upstream quotas, alerts, WAF/Bot controls, and a global circuit breaker where the risk model requires them.

## 0x v2 and chain-999 invariants

The server, not the browser, sends:

```text
GET https://api.0x.org/swap/allowance-holder/{price|quote}
0x-version: v2
0x-api-key: <server secret>
```

The server constructs the query with these immutable relationships:

- `chainId=999`;
- `taker` equals the connected wallet supplied in the validated same-origin request;
- `recipient` equals that same `taker`;
- `sellToken` and `sellAmount` equal the allowlisted, bounded request;
- `buyToken` comes only from `deployment.canonicalUsdc.address`; and
- `slippageBps` falls within the configured deployment range.

The response envelope records chain ID 999. Immediately before approval and swap submission, the client re-checks that the wallet is still on chain 999, the account still equals both `taker` and `recipient`, and token/amount/canonical-USDC fields still match. An account, network, token, amount, or slippage change invalidates the quote.

Every upstream body is size-limited and schema-validated. A usable exact-input response must have liquidity, `mode: "exact-in"`, matching buy token, sell token, and sell amount, `minBuyAmount <= buyAmount`, canonical USDC in route metadata, tax-free metadata, fee/route/issues data, and bounded gas values. Executable gas is capped at HyperEVM's 2,000,000-gas small-block limit; big-block routing is not enabled. Firm quotes additionally fail closed on a balance issue, incomplete simulation, invalid source report, missing transaction fields, counterfeit target, malformed calldata, or registry RPC failure. Indicative prices are display-only and can never be submitted.

0x Swap API v2 does not supply this integration with a price-impact estimate, so the UI states that it is unavailable rather than inventing one. Route, minimum output, fees, and gas remain quote UX. None is a source of `totalAssets()`, share price, deposit assets, or rewards.

HyperEVM is currently listed by 0x as Swap and Gasless API chain `999`. Availability in that table is a prerequisite, not a sufficient production-security review. This integration uses same-chain Swap API AllowanceHolder endpoints only.

## AllowanceHolder and Settler validation

Two official 0x contracts are pinned in code rather than accepted from runtime JSON:

| Contract | Verified address | Use |
| --- | --- | --- |
| Cancun AllowanceHolder | `0x0000000000001fF3684f28c67538d4D072C22734` | ERC20 allowance and ERC20 swap entry point on HyperEVM. |
| Settler deployer/registry | `0x00000000000004533Fe15556B1E086BB1A72cEae` | Discovers genuine rotating Settlers. |

These values come from the official 0x Settler repository linked below. Revalidate them before launch and whenever HyperEVM changes its supported EVM hardfork or 0x changes deployment guidance. A future contract change requires reviewed code and tests; it cannot be enabled by substituting an address in a secret.

### ERC20 input

The integration applies a stricter approval policy than examples that use unlimited allowance:

1. `allowanceTarget` must equal the pinned AllowanceHolder.
2. If present, `issues.allowance.spender` must equal both `allowanceTarget` and the pinned AllowanceHolder.
3. The current allowance is read on-chain. If it is nonzero but below the required amount, a zero-reset transaction is confirmed first for tokens that require reset semantics.
4. The app approves exactly the firm quote's `sellAmount`; it never emits `maxUint256`.
5. The approval receipt is confirmed and allowance is re-read. A fresh firm quote is then required.
6. Immediately before swapping, allowance is re-read again and must cover the exact sell amount.

Never approve a Settler. 0x explicitly warns that a Settler does not need token allowance and that approving it can expose tokens to misuse.

For an ERC20 firm quote, `transaction.to` must be the pinned AllowanceHolder and `transaction.value` must be zero. The app decodes `AllowanceHolder.exec` and requires its token and amount to equal the requested sell token and exact sell amount. Decoded `operator` and `target` must be the same registry-verified taker Settler. It then decodes the forwarded Settler `execute` call and binds its final recipient to the taker, its buy token to canonical USDC, and its `minAmountOut` to the response's `minBuyAmount`. The action array remains opaque routing detail; the Settler's top-level `AllowedSlippage` tuple is the authoritative final-output check. Undecodable or unexpected calldata fails closed.

### Native HYPE input

Native HYPE needs no ERC20 approval. An allowance issue is rejected, and an allowance target may only be null or the known AllowanceHolder value. The actual native swap must target a registry-verified Settler, never AllowanceHolder, and `transaction.value` must equal the exact requested sell amount. Its direct Settler `execute` calldata is decoded with the same taker-recipient, canonical-USDC, and minimum-output checks as ERC20 input.

The wallet must hold at least:

```text
transaction.value + (transaction.gas * submitted maxFeePerGas) + nativeGasReserveWei
```

Immediately before submission, the wallet adapter obtains bounded EIP-1559 `maxFeePerGas` and `maxPriorityFeePerGas` values and submits those exact fee caps. It does not combine 0x's legacy-style `gasPrice` estimate with type-2 fields. The UI intentionally offers no native “max.” If the balance cannot preserve the submitted maximum swap fee and the configured reserve for later activity, submission is blocked. Review the configured reserve when network fee conditions change; do not silently lower it to make a quote executable.

### Rotating Settler registry

For taker-submitted swaps, feature ID `2` is read from the official registry with `ownerOf(2)`. If a decoded quote candidate is not current, and only then, the validator reads `prev(2)` to support 0x's deployment dwell window. `next(2)` is never accepted. The server validates firm quotes after receiving them, and the browser repeats candidate-aware registry validation before wallet submission.

Any RPC error, contract revert, malformed return, zero address, or target outside the current/previous set blocks the swap. In particular, an `ownerOf` revert indicates a paused Settler feature under 0x's published guidance; operators must not bypass that failure by hardcoding a Settler address.

## Local quote lifetime

`quoteTtlSeconds` is a local staleness window, not an expiry assertion supplied by 0x and not a guarantee that an order will still execute. The server records `issuedAt` when the successful upstream response is received—before the registry RPC completes—and sets:

```text
expiresAt = issuedAt + quoteTtlSeconds
expiryBasis = "local-staleness-window"
```

The accepted configured lifetime is 10–30 seconds. The client rejects malformed lifetimes, issuance too far in the future, and a quote at the exact `now >= expiresAt` boundary. It checks freshness before every approval or swap action and again around state-changing steps. An approval always leads to a new firm quote because time passed and allowance-dependent simulation state changed.

TTL does not replace slippage protection, transaction simulation, or receipt checking. Liquidity can move and a transaction can revert before local expiry. If a quote is stale, discard it and request another; never extend `expiresAt` in the browser.

## Disabled capabilities

The public capability object is fixed to:

```json
{
  "crossChain": false,
  "gasless": false
}
```

The configuration schema has no switch capable of changing those values. The UI also states that cross-chain, HyperCore, and gasless routes are disabled. Enabling either capability requires a separate implementation, threat model, audit review, tests, operational budget, and explicit default-off code gate. It must not be accomplished by forwarding a new endpoint's arbitrary calldata through the existing handler.

### Gasless enablement gate

0x listing Gasless API support for HyperEVM does not by itself satisfy this gate. Before enabling gasless, document and test all of the following:

- exact API version, endpoint, signing domain/types, chain binding, taker binding, nonce, expiry, and replay protection;
- every contract that may receive an allowance, signature, or sponsored transaction, verified from official deployment sources at execution time;
- relayer and sponsor trust assumptions, including availability, censorship, transaction replacement, simulation differences, and what constitutes final confirmation;
- sponsorship limits per wallet, connection, token, amount, time window, and global budget;
- abuse controls such as authenticated-session policy, the existing IP/taker limits, WAF/Bot controls, anomaly alerts, a spend ceiling, and a kill switch;
- a strict call allowlist so sponsorship cannot be converted into arbitrary calls or vault interaction;
- actual canonical-USDC balance re-read after a confirmed transaction; and
- a user-visible fallback to the current wallet-submitted AllowanceHolder flow when sponsorship is denied, exhausted, delayed, or unavailable. The fallback may require the user to acquire enough HYPE for gas and must never assume the gasless attempt failed until its status is resolved.

Publish the sponsorship policy and limits before rollout. A sponsor's accounting cannot rely only on Cloudflare's permissive, per-location rate-limit counters.

### Cross-chain and HyperCore enablement gate

Even where 0x documents a chain/provider combination, production enablement requires route-specific validation:

- supported origin and destination identities, assets, canonical-USDC address, and provider contract allowlists;
- source-chain and destination-chain transaction semantics, custody, fees, finality thresholds, reorg handling, and recipient guarantees;
- partial completion, timeout, refund, manual recovery, and support ownership for every provider;
- idempotent status tracking so an uncertain or delayed route is never submitted twice;
- a tested way to distinguish “source transaction confirmed” from “canonical USDC spendable on HyperEVM”;
- limits and abuse controls separate from same-chain quotes; and
- an end-to-end invariant that canonical USDC arrives in the user's HyperEVM wallet and is re-read before a completely separate vault deposit.

HyperCore-to-HyperEVM routing remains disabled until its production route semantics, finality, and failure recovery are independently validated. A bridge or cross-chain quote must never atomically call the CAKE vault or make quoted output authoritative for deposit accounting.

## Recovery runbook

The first rule is to identify the last confirmed on-chain stage. Do not infer success from a 0x response, wallet popup, timeout, or UI state. Inspect the connected account, chain 999, transaction receipt, current allowance, sell-token balance, and canonical-USDC balance before retrying a state-changing action.

| Condition | Safe state and recovery |
| --- | --- |
| Wrong network, account changed, or inputs changed | The quote is invalid. Switch to HyperEVM/reconnect, re-read balances, and request a new price and firm quote. Do not reuse old calldata. |
| Local quote expired | If no transaction was submitted, discard it and refresh. If an approval confirmed, re-read allowance and request a new firm quote; do not reapprove blindly. |
| App or upstream `429` | Honor `Retry-After`, wait, and retry only the quote stage. Repeated upstream throttling should trigger quota and credential investigation, not client-side API-key exposure. |
| Unsupported/taxed token, insufficient liquidity, or incomplete simulation | No swap should be sent. Lower the amount or select another allowlisted token. Remove a token from the allowlist if tax, proxy, or liquidity behavior changed. |
| Allowance race or failed approval | Check the approval receipt and current allowance. If the token requires zero-reset, confirm zero before the exact approval. Then obtain a fresh firm quote. Never compensate with unlimited allowance. |
| Native gas reserve failure | Reduce the HYPE sell amount or fund gas. Preserve the configured reserve plus the submitted EIP-1559 maximum swap fee; do not offer or emulate max. |
| Wallet cancellation | No new transaction was authorized. Re-read state and retry that stage when the user chooses. |
| Repriced transaction | Follow the confirmed replacement receipt/hash and continue from its actual status. Do not treat repricing as a second swap. |
| Transaction replaced with different instructions | The original pending lock is cleared only after the replacement receipt is observed. Re-read sell-token and canonical-USDC balances before any retry; the replacement may have performed a different action. |
| Receipt/RPC timeout or unknown status | Treat the transaction as pending/unknown. The submitted hash and amounts are schema-validated in tab-scoped session storage so reload does not unlock duplicate submission. Check wallet history and an independent chain-999 RPC; do not resubmit until one canonical outcome is known. |
| Swap reverted, including slippage failure | Verify the failed receipt and balances; normally the sell token remains except for gas. Request a new firm quote. Never use the failed quote's output for deposit. |
| Swap confirmed but USDC output is not yet observed | Keep the confirmed-swap state and retry only the canonical-USDC balance check. RPC lag is not permission to swap again. |
| Observed USDC increase is below the protected minimum | Stop and preserve the USDC. Review the receipt, balance history, and token identities before offering a deposit. Escalate as a routing/security incident. |
| Swap confirmed; deposit approval or deposit failed | The user retains canonical USDC. Re-read USDC balance and vault allowance, refresh `previewDeposit`, and retry the normal USDC deposit without repeating the swap. |
| Configuration or registry error | Swaps fail closed. Verify secrets, chain ID, RPC health, rate-limit bindings, pinned contracts, and registry calls. Do not bypass validation. |

### Incident circuit breaker

For a suspected bad token, manifest error, 0x contract mismatch, API compromise, or unexplained output:

1. Set `enabled` to `false` in a still-schema-valid `ZERO_EX_ONBOARDING_CONFIG_JSON` and deploy that secret version through the incident release path. This disables new onboarding quotes; it does not affect users' USDC or the standalone vault deposit path.
2. If the 0x key may be exposed, revoke/rotate it in the 0x dashboard and update the Worker secret. Search logs and build artifacts without copying the credential into tickets.
3. Remove a suspect sell token from the allowlist before re-enabling. Revalidate its current implementation, taxes, transfer behavior, and liquidity.
4. Verify the manifest against signed deployment records and on-chain vault/token state.
5. Verify the official AllowanceHolder deployment and live `ownerOf(2)` result; query `prev(2)` only when validating a non-current candidate. A paused or reverting required registry lookup remains a hard stop.
6. Reproduce with a controlled low-value wallet, confirm actual USDC output, then separately confirm the vault preview/deposit flow.
7. Re-enable through a reviewed configuration version and monitor stage-specific failures and `429` rates.

The browser analytics event contains only stage (`quote`, `approval`, `swap`, or `vault-deposit`), outcome, chain ID, token kind, and optional stable error code. Do not add account, amount, balances, quote ID, route calldata, transaction hash, API credential, or raw upstream error bodies to general analytics. Incident evidence that genuinely requires wallet or transaction identifiers belongs in access-controlled case handling with an explicit retention policy.

## Production release checklist

- [ ] Canonical USDC and CAKE vault are taken from the audited deployment record and independently checked on chain 999.
- [ ] `cakeVault.asset()` is canonical USDC; vault code has no generic external-call route for 0x.
- [ ] Every sell token passed the allowlist review, and min/max values reflect current liquidity and risk limits.
- [ ] Native reserve and slippage bounds were reviewed under current HyperEVM fee/liquidity conditions.
- [ ] The live 0x key exists only as a Cloudflare secret and has monitoring/rotation ownership.
- [ ] Both Cloudflare rate-limit bindings exist, use intentional unique namespaces, and return `429` under a controlled test.
- [ ] The Worker fails closed when a required secret, rate-limit binding, RPC response, or Settler registry result is unavailable.
- [ ] Official AllowanceHolder and registry addresses were reverified; `ownerOf(2)` was read and candidate-aware `prev(2)` fallback was exercised through chain-999 RPC.
- [ ] ERC20 approval prompts show the exact amount and known AllowanceHolder, never Settler or unlimited allowance.
- [ ] Native HYPE cannot strand the wallet below the submitted EIP-1559 maximum fee plus configured reserve.
- [ ] Swap confirmation is followed by an actual canonical-USDC balance re-read and a fresh vault share preview.
- [ ] Swap-only completion and deposit retry were exercised; retry does not repeat the swap.
- [ ] Public capabilities still report cross-chain and gasless as false.
- [ ] Analytics and logs were checked for API keys, wallet addresses, amounts, balances, hashes, quote IDs, and calldata.

## Official sources

- [0x supported chains and providers](https://docs.0x.org/docs/introduction/supported-chains) — lists HyperEVM as chain ID 999 and distinguishes Swap/Gasless from cross-chain provider availability.
- [0x Swap API AllowanceHolder guide](https://docs.0x.org/docs/0x-swap-api/guides/swap-tokens-with-0x-swap-api) — v2 headers, indicative price, firm quote, and submission sequence.
- [0x token allowance guidance](https://docs.0x.org/docs/0x-swap-api/additional-topics/how-to-set-your-token-allowances) — response spender fields and the warning never to approve Settler.
- [0x Swap API v2 migration guide](https://docs.0x.org/docs/upgrading/upgrading-to-swap-v2) — v2 endpoint and AllowanceHolder/Permit2 behavior.
- [Official 0x Settler repository: AllowanceHolder addresses](https://github.com/0xProject/0x-settler#allowanceholder-addresses) — Cancun-chain deployment including HyperEVM.
- [Official 0x Settler repository: current deployment and dwell time](https://github.com/0xProject/0x-settler#how-do-i-find-the-most-recent-deployment) — registry address, feature IDs, pause behavior, and `ownerOf`/`prev` validation.
- [Cloudflare Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/) — encrypted secret provisioning and deployment behavior.
- [Cloudflare Workers rate-limit bindings](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) — binding configuration, namespace behavior, locality, accuracy, and monitoring.
