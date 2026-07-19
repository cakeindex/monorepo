# CAKE launch gate

This directory contains the dependency-free Bun gate for a frozen CAKE release. It
does not claim that CAKE has been professionally audited and it does not manufacture
missing evidence. The gate passes only when a release operator supplies a complete,
hash-sealed evidence bundle for one exact source commit.

The production manifest convention is `audit/gate/release-evidence.json`. That file
is deliberately absent until real release evidence exists. Its structural contract
is [`release-evidence.schema.json`](./release-evidence.schema.json); runtime policy in
[`src/validate.ts`](./src/validate.ts) is authoritative for cross-field and filesystem
checks that JSON Schema cannot express.

## Run the gate

From the audited target checkout, with Bun 1.3 or newer and an evidence bundle copied
into (or mounted beside) that checkout:

```sh
bun audit/gate/src/cli.ts audit/gate/release-evidence.json \
  --expected-commit "$(git rev-parse HEAD)"
```

The expected commit is a trust input. In CI it must be the audited/deployed target
commit **T** from the protected release context, never a value read from the manifest.
An audit package may be assembled and committed later at package commit **P**; in that
two-commit workflow, `git rev-parse HEAD` is correct only while the verifier is checked
out at **T**. If the gate is run from **P**, supply **T** from protected deployment
metadata or validate a separate checkout of **T**. The gate intentionally compares all
scope, audit, retest, and configuration bindings to **T**, not to **P**.
The command prints one JSON result. Exit `0` is a pass, exit `1` is a closed gate, and
exit `2` is invalid usage. A missing manifest, invalid/duplicate JSON key, unknown
field, bad type, stale observation, absent evidence file, symlink, directory escape,
empty evidence file, hash mismatch, or unmet policy all close the gate.
The JSON output binds the release ID, deployment ID, operational epoch, evaluation
time, input-manifest SHA-256, and a fingerprint of canary-relevant controls. Archive
that output in the protected evidence store.

All artifact paths are forward-slash relative paths beneath the manifest directory.
Every artifact is a regular non-symlink file with a lowercase SHA-256 digest. This
makes an audit bundle reproducible when copied away from the repository: copy the
manifest and its evidence files together, then provide the audited checkout commit as
`--expected-commit`.
The validator caps a manifest at 16 MiB and each generic artifact at 256 MiB; the
archived phase-one result is capped at 1 MiB and its raw Ed25519 signature is exactly
64 bytes. Larger raw corpora must be content-addressed into bounded reviewed
artifacts rather than passed directly to this local verifier.

Run the self-tests with:

```sh
bun test audit/gate/tests
```

## Reproducible phase-one attestation

The `significant-tvl` gate authenticates the archived `mainnet-canary` result
with Ed25519. The signing key is a release-control key, not a contract role, and
its private half must never enter the repository or evidence bundle. Pin the
OpenSSL version in the release scope; the following OpenSSL 3 flow shows the
exact file formats used by the verifier:

```sh
TARGET_COMMIT="0123456789abcdef0123456789abcdef01234567"
PHASE1_MANIFEST="release-evidence/mainnet-canary.json"
PHASE1_RESULT="release-evidence/mainnet-canary-result.json"
PHASE1_SIGNATURE="release-evidence/mainnet-canary-result.sig"
PHASE1_PRIVATE_KEY="protected-release-key.pem"
PHASE1_PUBLIC_KEY="trusted-release-key.pem"

bun audit/gate/src/cli.ts "$PHASE1_MANIFEST" \
  --expected-commit "$TARGET_COMMIT" > "$PHASE1_RESULT"
openssl genpkey -algorithm ED25519 -out "$PHASE1_PRIVATE_KEY"
openssl pkey -in "$PHASE1_PRIVATE_KEY" -pubout -out "$PHASE1_PUBLIC_KEY"
openssl pkeyutl -sign -rawin -inkey "$PHASE1_PRIVATE_KEY" \
  -in "$PHASE1_RESULT" -out "$PHASE1_SIGNATURE"
shasum -a 256 "$PHASE1_MANIFEST" "$PHASE1_RESULT" "$PHASE1_SIGNATURE"
openssl pkey -pubin -in "$PHASE1_PUBLIC_KEY" -outform DER \
  | openssl dgst -sha256 -r
test "$(wc -c < "$PHASE1_SIGNATURE" | tr -d ' ')" = "64"
```

Generate or access the production private key through the approved protected
signing system; the local generation line is suitable only when that is the
approved key ceremony (and for fixtures). Sign the exact raw CLI output bytes,
including its final newline, then archive them without reformatting. Record the
three SHA-256 values and the first hexadecimal field printed for the DER SPKI as
`keyId`. The phase-two `mainnetCanaryGate` record references the manifest,
result, signature, and key ID. The separate canary-start decision must bind the
phase-one release ID, all three digests, key ID, and operational fingerprint.

Distribute the SPKI PEM to phase-two verifiers through a protected channel that
is independent of the phase-two manifest. Do not trust a public key merely
because it travels inside the bundle. A key rotation requires documented
authorization, replacement of that external trust input, a newly signed
phase-one result, and a new canary-start decision; an existing decision cannot
be carried across keys. Verify phase two with:

```sh
bun audit/gate/src/cli.ts release-evidence/significant-tvl.json \
  --expected-commit "$TARGET_COMMIT" \
  --phase-one-public-key "$PHASE1_PUBLIC_KEY"
```

## Decisions

`release.requestedGate` selects exactly one transition:

- `mainnet-canary` requires the significant-TVL guard to remain locked. The canary
  must be `not-started`, with no execution timestamp or result; its quantitative
  success, rollback, and withdraw-only criteria must already be explicit. The
  protected workflow runs this gate before the separate canary-start decision. A
  recovery canary additionally requires a separately approved new-epoch recovery
  decision; withdraw-only or active-incident state cannot pass.
- `significant-tvl` requires a passed canary of at least the policy duration while
  the guard is still locked. The gate reruns the hash-pinned phase-one manifest at
  its recorded evaluation time and requires the same deployment, operational epoch,
  and control fingerprint plus the separate start decision. Completed evidence must
  meet the approved minimum activity count and provide full-period, hash-pinned
  numeric results for every success, rollback, and withdraw-only criterion. It binds
  the exact proposed base-unit limit, accounting-asset address/decimals,
  source-verified guard on chain `999`, approved maximum, new epoch, configuration
  artifact, approval authority/time, and separate approval evidence. The configuration is strict JSON
  that must mirror those fields and bind the exact execution-payload digest,
  independent encoding-verification digest, and approval-evidence digest according
  to [`activation-configuration.schema.json`](./activation-configuration.schema.json).
  That exact-limit approval must be later than both professional-audit approval and
  canary completion.

Both transitions require the same frozen commit throughout the scope, professional
audit, resolved-finding retests, source verification, governance, operational
controls, and drills. The gate additionally enforces these policies:

- at least one pinned static-analysis run, manual review, and professional audit;
- source-reported finding IDs exactly match the tracking register;
- no open finding, no accepted critical/high finding, and every resolved finding has
  a passing retest against the final commit;
- accepted medium/lower findings have documented, unexpired risk acceptance;
- active multisig with at least two signatures and three signers, plus a distinct,
  active timelock whose delay meets the documented policy minimum; the
  canonical signer/failure-domain topology digest is phase-bound so a same-count
  signer rotation cannot reuse an old canary;
- every verified deployment on HyperEVM mainnet chain ID `999`, as specified by the
  [official Hyperliquid HyperEVM documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm);
- configured caps do not exceed the risk-approved maxima;
- each cap asset has one tagged identity: an ERC-20 address, native HYPE without
  an invented address, or an explicit HyperCore asset/token index and optional
  linked EVM address;
- the canary limit exactly matches a fresh on-chain cap readback for the same guard,
  accounting asset, decimals, base-unit convention, configuration artifact,
  deployment, and operational epoch;
- at least two enabled, independently operated, uniquely addressed, recently observed
  keepers, each funded above a positive minimum expressed as native HyperEVM HYPE
  (chain `999`, 18 decimals, native base units), without inventing a token address,
  consistent with Hyperliquid's [native HYPE transfer documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/hypercore-less-than-greater-than-hyperevm-transfers);
- live monitoring, enabled alert routes, a fresh passing alert test, an incident
  runbook/on-call/rollback plan, a fresh withdraw-only test, and a fresh withdrawal
  drill;
- a significant-TVL guard bound to the final commit that enforces documented
  professional-audit completion and approval; for the `significant-tvl` transition,
  the proposed limit must be positive, no greater than its approved maximum, and
  target a source-verified deployment while the guard remains locked.

Every mutable operational control names the same deployment and operational epoch.
The fingerprint covers source/deployment identities, governance, asset and cap
configuration, keeper assumptions, monitoring routes, incident/recovery evidence,
and canary policy. A code, role, asset, cap, keeper, monitoring, incident,
withdraw-only, or recovery change rotates the epoch and requires a new phase-one
decision and observation period; an old passed canary cannot be replayed.

Timestamps use canonical UTC whole seconds (`YYYY-MM-DDTHH:mm:ssZ`). Monetary values
and balances use base-unit unsigned decimal strings. Criterion thresholds and
decision values use unsigned decimal strings in the metric unit documented by the
canary plan, so validation never loses precision. Evidence freshness windows and
governance/canary policy minima are explicit in the manifest and must be backed by the referenced policy artifacts; release
approvers remain responsible for judging whether those documented limits are
appropriately conservative.

## Evidence layout and review

The manifest pins compiler version/settings, dependency manifests/lockfiles,
deployments, privileged roles, asset manifest, exclusions, design/security/accounting
documents, state diagrams, test matrix/results, gas and size reports, limitations,
reproducible build instructions, and simulator fixtures. Review sources enumerate the
finding IDs present in their reports; each ID has exactly one structured triage record
with severity, owner, status, tracking evidence, and resolution or acceptance data.

Hash verification detects artifact tampering after the manifest is prepared but
does not authenticate the current manifest or prove that an assertion inside an
artifact is true. The phase-one result has the narrower Ed25519 authentication
described above; it does not replace protection and approval of either release
manifest. The release process must independently verify on-chain observations and
archive the exact passing JSON output with the final commit.

A passing `significant-tvl` result authorizes no value other than the hash-pinned
proposal and does not claim activation occurred. The protected executor must compare
the proposed execution-payload/configuration digest immediately before submitting
it, then record the finalized transaction and independent on-chain readback in a distinct
post-activation reconciliation artifact. A mismatch, failed readback, or activation
without the prior passing gate and authorized decision triggers the documented
rollback/withdraw-only response; post-activation evidence cannot retroactively open
the gate.

The gate verifies the canonical proposal record and payload digest; without the
final contract ABI and audited deployment encoder it cannot independently decode
arbitrary calldata. The frozen release must therefore include the pinned encoder/
decoder, deterministic decode output in `encodingVerification`, and an executor
that refuses any payload digest other than the gated one. Missing or opaque
encoding evidence remains a launch blocker, not an assumption that the bytes are
correct.
