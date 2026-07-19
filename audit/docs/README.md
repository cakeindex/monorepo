# CAKE protocol audit documentation

This directory records the protocol design and the evidence an auditor should be
able to reproduce. It is documentation, not an audit opinion. A statement here
does not establish that a contract implements it.

At the time this documentation set was authored, the repository evidenced a Bun
monorepo and a Next.js/Cloudflare web application. It did not evidence Solidity
contracts, protocol deployments, protocol tests, a simulator, or completed
professional-audit results. The final audit freeze must update that observation
from the pinned commit and must not retain it merely by convention.

## Status vocabulary

Every normative statement in this directory uses one of these statuses:

| Status | Meaning |
| --- | --- |
| `EVIDENCED` | Directly supported by a path, immutable artifact, or reproducible command in the pinned audit commit. |
| `REQUIREMENT` | Required by the issue/project brief, but not thereby shown to be implemented. |
| `PROPOSED` | A design or review requirement that still needs owner approval and implementation evidence. |
| `UNRESOLVED` | Information is absent or ambiguous; any dependent audit or launch claim fails closed. |
| `NOT RUN` | A check has no result tied to the pinned audit commit. It must never be interpreted as passing. |
| `NOT APPLICABLE` | Applicability was explicitly decided, with a recorded rationale and approver. Silence is not this status. |

The audit-scope manifest is responsible for naming the immutable audit commit and
pinning compiler settings, dependencies, deployment records, privileged roles,
the asset manifest, and exclusions. Relative references in these documents are
only navigation aids; the scope manifest and artifact digests are the evidence.

## Documents

- [Protocol architecture decision record](protocol-adr.md)
- [Accounting model and equations](accounting.md)
- [Protocol invariants](invariants.md)
- [Conceptual state diagrams](state-diagrams.md)
- [Test matrix and result-recording format](test-matrix.md)
- [Known limitations and unresolved evidence gaps](known-limitations.md)
- [Reproducible auditor build and test procedure](auditor-reproduction.md)
- [Deterministic simulator fixture specification](simulator-fixtures.md)

The threat model, finding register, launch-gate evidence, gas/size artifacts, and
deployment manifests are separate package artifacts. They must agree with these
documents at the final freeze. A broken link, inconsistent identifier, missing
artifact, dirty worktree, or commit mismatch is a package failure rather than a
documentation exception.

## Final-freeze review

Before this directory is delivered to an auditor, the protocol owner and audit
coordinator must:

1. Replace every implementation-relevant `UNRESOLVED` entry with evidence or an
   explicitly approved limitation.
2. Map each invariant and test-matrix row to executable evidence at the exact
   audit commit.
3. Reconcile terminology with the asset manifest, role matrix, deployment
   manifest, threat model, findings register, and incident runbook.
4. Confirm that no diagram label is being cited as a Solidity state, function,
   event, or authorization rule unless the pinned implementation proves it.
5. Record all results after checking out the final clean commit; results from an
   earlier commit are historical only.

