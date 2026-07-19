# Audit scope and freeze procedure

Status: **BLOCKED**

`audit-scope.json` is the authoritative current-state scope record. It pins the
only committed snapshot available when this package was prepared, commit
`1d0ccbbbfed69491e7816c5bfedd25550bdf7bee`, and deliberately leaves the audit
target unset because that snapshot has no protocol contracts. The other JSON
files record the exact dependency lock, absence of deployments, absence of role
assignments, and absence of the production asset manifest. These are factual
records, not fill-in values or approvals.

## Two-commit freeze

A Git commit cannot contain its own hash. Use a two-commit freeze so the audit
target remains immutable and the package can name it unambiguously:

1. Merge all in-scope protocol code, tests, compiler configuration, deploy
   tooling, keeper simulator, and documentation. Require a clean tree and call
   that commit **T**.
2. Run all analyzers and tests from a clean checkout of **T**. Preserve raw
   outputs, compiler standard JSON input/output, bytecode, ABIs, gas snapshots,
   dependency locks, and simulator results.
3. In a documentation-only package commit **P**, set `auditTargetCommit` to
   **T**, enumerate exact included paths and exclusions, replace every blocked
   manifest with evidence captured from **T**, and hash every external report.
4. Give auditors **T** plus **P**. Changes to any in-scope path create a new
   target **T2** and invalidate prior final-commit test/audit evidence.
5. After remediation, set `finalRetestCommit` to the final target, retest every
   resolved finding against that exact commit, and build deployment bytecode
   only from that checkout.

The package commit may change explanatory material only. Any package change
that changes equations, invariants, threat assumptions, test expectations, or
gate policy requires auditor review even if runtime code is unchanged.

## Final scope requirements

Before auditor handoff, the scope must contain:

- exact target commit and clean-tree proof;
- included/excluded paths and component owners;
- Foundry and Solidity versions plus optimizer, runs, EVM version, metadata,
  `via_ir`, remappings, library links, and filesystem permissions;
- hashes for every source dependency, lockfile, compiler input/output, ABI, and
  bytecode artifact;
- every deployment, proxy/implementation link, role holder, multisig threshold,
  timelock delay, emergency authority, asset, oracle, cap, and fee;
- platform assumptions rechecked against the current official Hyperliquid
  documentation, including CoreWriter availability, versioned action encoding,
  action delay, account initialization, and selected asset identifiers.

## External specifications

- [ERC-4626](https://eips.ethereum.org/EIPS/eip-4626) defines a vault over one
  ERC-20 accounting asset and normative preview/conversion rounding. The CAKE
  basket strategy must document how multi-asset value is expressed through that
  single accounting asset; ERC-4626 does not define basket valuation.
- [Hyperliquid CoreWriter documentation](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interacting-with-hypercore)
  documents the system contract, versioned action envelope, action-specific raw
  ABI encoding, post-EVM-block processing order, and action-dependent delays.
- [HyperEVM interaction timings](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/hyperevm/interaction-timings)
  documents EVM/Core ordering and the requirement that a CoreWriter account
  already exist on HyperCore before the EVM block is built.

These links are context, not dependency pins. The final package must archive or
hash the exact external specifications used by the implementation and record
the access date because system-contract behavior and availability can change.
