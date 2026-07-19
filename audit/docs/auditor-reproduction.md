# Independent auditor build and test procedure

## Purpose and current boundary

This procedure is designed to fail rather than produce a misleading green build
when the protocol scope is absent. The current repository metadata provides an
exact Bun package-manager version and locked JavaScript dependencies, but it does
not yet provide a protocol contract root, Solidity compiler/settings manifest,
or protocol test commands. Those are required inputs to the final audit freeze.

An auditor must receive all inputs without relying on a mutable branch, “latest”
chain state, globally installed unpinned analyzers, or an operator's existing
build cache.

## Required delivery inputs

Do not begin a qualifying run until the audit coordinator supplies:

- the full immutable audit commit and a clean source checkout;
- the audit-scope manifest and its digest;
- exact operating-system/container image and CPU architecture;
- exact Bun, Node, Foundry, Solidity compiler, analyzer, and auxiliary tool
  versions;
- all compiler profiles/settings, remappings, dependency locks, and source
  exclusions;
- a list of every in-scope build/test root and exact command;
- the asset, role/capability, dependency, deployment, and verified-source
  manifests;
- fixed fuzz/invariant seeds and campaign configuration;
- deterministic simulator fixtures and their digests;
- for every chain-backed test: chain ID, block number, block hash, deployment
  manifest, and immutable RPC capture/cache policy; and
- known-limitations and findings-register digests.

If a field is missing, record `ERROR` against the affected rows in
[test-matrix.md](test-matrix.md). Do not choose a value on the project's behalf.

## 1. Verify the source identity

From the repository root, set `CAKE_AUDIT_COMMIT` to the full hash delivered in
the scope manifest, then run:

```bash
test "$(git rev-parse HEAD)" = "$CAKE_AUDIT_COMMIT"
test -z "$(git status --porcelain=v1 --untracked-files=all)"
git diff --exit-code
git diff --cached --exit-code
git submodule status --recursive
```

The checkout must be detached from mutable branch movement for the qualifying
run. If submodules are used, every line must identify the revision pinned by the
scope; a missing, modified, or unexpected submodule fails verification. Preserve
the command output and hash the scope file and all delivered manifests with the
package's declared digest algorithm.

Never “fix” a mismatch inside the audit checkout. Obtain a corrected package or
record an `ERROR`.

## 2. Verify the toolchain

Capture, at minimum:

```bash
uname -a
node --version
bun --version
forge --version
cast --version
anvil --version
```

Compare complete output to the scope manifest before building. The repository's
root metadata currently declares `bun@1.3.0`, Turbo `2.10.5`, and only a minimum
Node version; a minimum version is not an audit pin. The final scope must select
one exact Node/runtime environment and one exact Foundry build, including its
commit identifier.

The Solidity compiler used by Foundry must be the scope-pinned binary/version,
not whatever is newest or already cached. Preserve the compiler version and
effective configuration emitted by each contract build root.

## 3. Install locked workspace dependencies

Start with no pre-existing workspace dependency directory or package-manager
cache unless the delivered container/cache digest is itself part of scope. Then:

```bash
bun install --frozen-lockfile
./node_modules/.bin/turbo --version
```

Installation must not change `bun.lock` or any tracked file. Preserve install
logs, including lifecycle-script execution. Review every allowed lifecycle
script and native binary source; a frozen lockfile alone does not establish that
downloaded or executed content is trustworthy.

## 4. Reproduce repository checks

The evidenced root workspace defines these checks:

```bash
TURBO_FORCE=true bun run lint
TURBO_FORCE=true bun run typecheck
TURBO_FORCE=true bun run build
```

`TURBO_FORCE=true` prevents local or remote cache replay in the qualifying run.
Record Turbo's expanded package/task set and confirm every required task actually
executed. These commands currently exercise the web workspace, not a protocol
contract suite. They cannot satisfy any protocol test row merely because they
pass.

Any additional root task introduced by the frozen commit must be listed in the
scope and executed as specified. A deploy task is never required merely to prove
a build and must not be run against a live environment during audit
reproduction.

## 5. Discover and verify contract roots

The final scope must enumerate the expected Foundry manifests. Independently
discover them and compare the two sets:

```bash
CAKE_FOUNDRY_MANIFESTS="$(rg --files -g 'foundry.toml' -g '!node_modules')"
test -n "$CAKE_FOUNDRY_MANIFESTS" || {
  echo "ERROR: no Foundry manifest; protocol build not reproduced" >&2
  exit 66
}
printf '%s\n' "$CAKE_FOUNDRY_MANIFESTS"
```

An empty result is a hard failure, even if all workspace checks pass. An
unexpected extra manifest is also a scope discrepancy.

For each scope-listed contract root, run from that root using the exact profile,
seed, and settings supplied by the manifest. The minimum non-fork sequence is:

```bash
forge clean
forge build --force --sizes
forge test --list
forge test -vvv --summary --fuzz-seed "$CAKE_FUZZ_SEED"
forge test --gas-report --fuzz-seed "$CAKE_FUZZ_SEED"
forge snapshot --check --fuzz-seed "$CAKE_FUZZ_SEED"
```

The qualifying package must contain a reviewed gas snapshot for `--check` and
must pin `CAKE_FUZZ_SEED`. It must also define the number of fuzz and invariant
runs/depth/rejections in configuration; the auditor must not rely on Foundry
defaults. Do not pass `--allow-failure`. Preserve the discovered test list so a
zero-test or filtered-test run cannot appear successful.

Run the scope-pinned coverage, formatting, documentation, storage-layout,
upgrade, ABI/selector, bytecode, and formal-analysis commands in addition to the
minimum sequence where applicable. Their exact commands cannot be supplied here
until the contract build system exists; the final freeze must add them to the
machine-readable scope rather than requiring auditor guesswork.

## 6. Reproduce deterministic integration and simulation tests

Never run a qualifying fork test against an unpinned latest block. For each
fixture:

1. verify chain ID, block number, and block hash before executing;
2. verify audited deployment addresses/code hashes against the deployment
   manifest;
3. use the exact CoreWriter write-system-contract revision/identity and separate
   HyperCore read-precompile revisions pinned by scope;
4. make external reads deterministic through an immutable capture/cache or
   prove their block anchoring;
5. record seed, fixture digest, RPC client/tool version, and all requested state;
6. reject a test that silently substitutes a local mock for a required real
   integration; and
7. perform no live mainnet mutation.

The official Hyperliquid documentation currently distinguishes the CoreWriter
write system contract from read precompiles, describes a versioned action
envelope and delayed processing for some action classes, and requires the sender
to exist on HyperCore before the EVM block is built. Integration reproduction
must cover the pre-existing-account and rejection cases and must observe enqueue
and execution separately where the selected action semantics require it. Pin an
archived/digested copy of [the write/read interface documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
and [interaction timing documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings),
not merely the mutable URLs.

Validate and run fixtures according to
[simulator-fixtures.md](simulator-fixtures.md). Synthetic fault fixtures and real
fork evidence serve different purposes and must be labeled separately.

Secrets must never be written to logs or fixtures. Qualifying tests use
impersonated/local deterministic actors or explicitly approved read-only access,
not production signer keys.

## 7. Reproduce analysis and artifact reports

Run every analyzer at the exact pinned version/configuration over the full
in-scope source set. Retain raw output even when a wrapper exits successfully.
Reconcile every tool result—including informational results, duplicates, and
suppressions—to one findings-register entry with severity, owner, status, and
rationale.

At minimum retain, as applicable:

- compiler build-info, standard JSON input/output, ABIs, creation/runtime
  bytecode, metadata, storage layouts, and source maps;
- contract size and gas reports at declared maximum cardinalities;
- full unit/fuzz/invariant/fork/simulator output and test discovery counts;
- coverage data with exclusions and denominator;
- analyzer versions/configuration/raw results;
- deployed bytecode/configuration and verified-source reconciliation; and
- cryptographic digests for every retained artifact.

Do not claim byte-for-byte reproducibility if compiler metadata or paths remain
nondeterministic. Explain and bound each difference, then compare the correct
semantic artifact (for example, stripped runtime only if the scope explicitly
defines and justifies that comparison).

## 8. Record and qualify results

Populate the per-run schema and acceptance rules in
[test-matrix.md](test-matrix.md). The final audit-qualifying run must:

- start from a clean exact checkout and clean relevant build/cache state;
- execute all required rows with no unexplained filtering or skips;
- retain raw output and artifact digests;
- map every failure/error to a finding;
- be rerun after the last source, configuration, dependency, manifest, fixture,
  or remediation change; and
- reconcile to the exact source/deployment commit proposed for launch.

Results from an earlier commit are useful history but cannot close findings or
open the launch gate for the final commit.

## Expected result on the authoring snapshot

The workspace install/lint/typecheck/build commands are expected to be
independently runnable from the checked-in Bun lockfile. The contract discovery
guard is expected to fail because no `foundry.toml` was evidenced at authoring
time. That failure is the correct behavior: it prevents a web-only green build
from being presented as a reproduced protocol audit build.
