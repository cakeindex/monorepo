# Privy authentication and HyperEVM wallets

## Architecture

The public landing page has no Privy, TanStack Query, or wagmi provider. Wallet
access lives at `/wallet`; that route mounts the client providers only after the
server has produced a valid configuration. The SDK stack is also a client-only
dynamic chunk, keeping it out of the Cloudflare SSR Worker and away from public-page
requests. With every wallet environment variable unset, the public site and
`/wallet` configuration message render without initializing Privy.

When any wallet setting is present, `instrumentation.ts` validates the complete
configuration at server startup. The wallet route validates it again before
serializing the public subset to the client. Validation errors name fields but never
echo their values.

## Environment configuration

All variables used by the browser are deliberately named `NEXT_PUBLIC_*` and must
be treated as public. Never place a Privy App Secret, OAuth client secret, private
key, authorization key, paymaster admin key, or secret-bearing RPC credential in
these variables.

The current implementation reads these values only on the server and passes the
validated public object through the wallet route. Configure them as Cloudflare
Worker runtime variables; they do not need to be duplicated as build variables.
If future client code reads `process.env.NEXT_PUBLIC_*` directly, Next.js will inline
those direct references at build time and that deployment guidance must be revisited.

| Variable | Requirement | Behavior |
| --- | --- | --- |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Required when wallet access is enabled | Public dashboard-issued Privy App ID; exactly 25 characters, matching the installed SDK's initialization check. |
| `NEXT_PUBLIC_PRIVY_CLIENT_ID` | Optional | Public Privy App Client ID used to scope an allowed origin/client. |
| `NEXT_PUBLIC_HYPEREVM_NETWORK` | Required; `mainnet` or `testnet` | Explicit deployment gate. Mainnet is never a default. |
| `NEXT_PUBLIC_HYPEREVM_RPC_URL` | Optional HTTPS URL | Overrides the official RPC for the selected chain. URL credentials and fragments are rejected. Any browser RPC is visible to users. |
| `NEXT_PUBLIC_HYPEREVM_EXPLORER_URL` | Optional HTTPS URL | Overrides the explorer. Mainnet defaults to HyperEVMScan; testnet has no default because Hyperliquid does not publish an official testnet EVM explorer. |
| `NEXT_PUBLIC_CAKE_CONTRACT_ADDRESSES` | Optional comma-separated EVM addresses | Checksummed and deduplicated at startup. An empty list denies every transaction. |
| `NEXT_PUBLIC_GAS_SPONSORSHIP_MODE` | Optional; only `disabled` | Any other value is rejected until HyperEVM support is re-evaluated and implemented. |

Selected chain definitions:

| Environment | Chain ID | Official RPC | Explorer |
| --- | ---: | --- | --- |
| mainnet | 999 (`0x3e7`) | `https://rpc.hyperliquid.xyz/evm` | `https://hyperevmscan.io` |
| testnet | 998 (`0x3e6`) | `https://rpc.hyperliquid-testnet.xyz/evm` | none published by Hyperliquid |

Both use HYPE with 18 decimals. The official public RPCs have rate limits and no
WebSocket support. An override operator can observe reads, addresses, and IPs and
can censor or misreport read results. Because a wallet provider can also route a
signed transaction, a malicious endpoint could spoof the fingerprint read and relay
that write elsewhere on chain 999. The fingerprint prevents accidental honest
chain-ID collisions; it is not remote attestation. Use only an official or explicitly
security-reviewed RPC/provider for writes and treat its honesty as a deployment trust
dependency.

## Privy dashboard setup

Use a separate Privy app for each environment, add the exact deployed origin as an
App Client, and enable all four login methods in the dashboard:

- email;
- Google OAuth;
- Apple OAuth;
- wallet (SIWE).

The provider also supplies exactly those four methods in `loginMethods`. Privy's
modal handles OAuth and wallet login so automatic embedded-wallet creation applies
to users without a wallet. Authenticated users can also create an embedded wallet
manually or connect an external wallet.

For production, configure organization-owned Google and Apple OAuth credentials in
the Privy/provider dashboards. Their client secrets and Apple signing key remain in
those dashboards; they must never enter this repository or a `NEXT_PUBLIC_*`
variable. Configure the Privy OAuth callback documented by Privy and keep allowed
origins exact.

## Chain, account, and destination safety

Privy's `supportedChains` is a wallet prompt guardrail, not an authorization
boundary. The application therefore uses the actual connected `useAccount().chainId`
and checks again through the active wallet provider immediately before a signature
or transaction.

Chain ID 999 is also assigned to Wanchain Testnet in common wallet registries. To
avoid accepting that network as HyperEVM, CAKE reads the documented Hyperliquid
CoreWriter system contract at
`0x3333333333333333333333333333333333333333` from the active wallet provider and
requires the pinned runtime hash
`0xba098fb2aaeb70bd4ec2ee44904a14009e95de0d93010f20026dcc1570e6a291`.
That runtime was checked against both official HyperEVM RPCs on 2026-07-18. A
Hyperliquid upgrade that changes the runtime fails closed until the fingerprint is
reviewed and updated.

The switch flow requests the exact selected chain. Error 4902 triggers
`wallet_addEthereumChain` with the validated name, official/configured HTTPS RPC,
HYPE metadata, and optional explorer; it then switches explicitly because adding a
chain does not activate it. The fresh provider is re-verified afterward. If chain
999 already resolves to another runtime, the UI instructs the user to remove or edit
that wallet network rather than repeatedly trying to overwrite a colliding chain.

Future write features must use `sendGuardedTransaction` from
`lib/web3/wallet-safety.ts`. It fails before `eth_sendTransaction` unless all of the
following still match:

1. the transaction's explicit chain ID equals the configured deployment chain;
2. its `from` address equals the current active provider account;
3. its `to` address is in the startup-validated CAKE allowlist; and
4. the active provider passes the chain ID and CoreWriter fingerprint checks.

Never automatically retry a signature or write after a rejection, account change,
network change, switch, reconnect, or configuration failure. Require the user to
review and submit the action again.

Once `eth_sendTransaction` has been invoked, a timeout, disconnect, or ambiguous
provider error may occur after broadcast. The adapter reports this as
`submission-outcome-unknown` and instructs the user to check the account in an
explorer; clients must not retry it. Only explicit EIP-1193 rejection/authorization/
unsupported-method and JSON-RPC invalid-request errors are treated as definite
pre-submission failures.

## Gas sponsorship evaluation

Gas sponsorship is disabled. As checked on 2026-07-18, Privy's native sponsorship
network list does not include HyperEVM mainnet or testnet, so the frontend never
passes `sponsor: true`. Users pay gas in HYPE.

Privy's HyperEVM recipe describes a separate ERC-4337 smart-account integration with
an external bundler/paymaster. That is not a toggle on the current EOA flow: it can
change the onchain sender from the embedded-wallet signer to a smart-account address
and introduces another availability and censorship dependency. A future design must
isolate that implementation behind the transaction adapter and re-validate exact
chain, sender, target, selector/value limits, policy rate limits, and gas caps.

Trust and failure behavior for any future managed sponsor must be explicit:

- the bundler/paymaster observes user operations and can reject, delay, censor, or
  run out of policy credit;
- the sponsor pays network gas plus provider/Privy fees (provider pricing can
  change), so policies need budgets, monitoring, and a circuit breaker;
- client-visible API keys or policy IDs are public and abuseable, even when scoped;
- an outage or denial must fail clearly; never silently fall back to a different
  sender or a self-paid transaction without new user confirmation.

`NEXT_PUBLIC_GAS_SPONSORSHIP_MODE` currently accepts only `disabled`, making an
accidental unsupported enablement a startup error rather than a runtime surprise.

## Failure and lifecycle UX

- Privy readiness and initialization errors have dedicated states.
- Closing login is non-destructive and retryable.
- External wallet connection and embedded wallet creation report success/failure.
- Account changes invalidate network verification and ask for action review.
- Wrong networks disable signing and expose the guarded switch/add flow.
- Provider absence offers another external provider or embedded wallet instead of
  relying only on `window.ethereum`.
- Programmatic disconnect may be a no-op in extensions such as MetaMask; the UI says
  so and offers wallet-managed disconnect or full Privy logout.
- Reconnect is user-triggered; the Privy wagmi provider owns initial reconciliation.
- EIP-1193 error 4001 is shown as cancellation and nothing is retried or sent.

## Verification

`bun run test` exercises public rendering, config validation, login completion,
external wallet connection, wrong-chain blocking/switching, disconnect/reconnect,
provider unavailability, rejected signatures, chain-ID collision detection, exact
add-network metadata, and fail-closed transaction targets. Google and Apple OAuth
require provider-owned browser authorization; use Privy dashboard test accounts for
live email testing and keep deterministic CI on the mocked app-owned hook boundary.
