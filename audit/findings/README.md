# Security findings register

`register.json` is the canonical intake and disposition record for automated
analysis, manual review, independent audit, testing, and operational findings.
It is deliberately initialized in a blocked state. An empty `findings` array
means that no findings have been imported; it does **not** mean that the system
has no findings.

This directory is process evidence, not an audit opinion or launch approval.
Only the separately enforced launch gate may determine whether a release is
eligible to proceed.

## Required workflow

1. Create a `review_runs` entry before starting a tool or review. Record the
   exact freeze commit, scope, command or review method, configuration, version,
   operator, timestamps, and immutable output references.
2. Import every observation immediately, including disputed, duplicate,
   informational, and out-of-scope observations. Preserve the source's original
   identifier and wording in `external_references` or immutable evidence.
3. A newly imported observation starts with severity `untriaged`, an unassigned
   owner, and status `triage_pending`. These values are launch-blocking; they
   exist so intake never waits for a triage meeting.
4. Triage assigns a severity, accountable owner, affected components, and a
   disposition. Disagreement is recorded in `notes`; it is not a reason to
   remove or rewrite source evidence.
5. Remediation links the code change and regression tests. Status may advance to
   `ready_for_retest` only after the remediation is present on the candidate
   freeze commit.
6. A person independent of the remediation records the retest command, exact
   commit, outcome, and immutable evidence. `resolved` is valid only after a
   passing retest against the final audit-scope commit.
7. Any change to the final commit after retest invalidates affected retests. The
   reviewer must either demonstrate that the change cannot affect the finding
   or repeat the retest and update its evidence.

Do not reuse finding IDs. When two records describe the same root cause, retain
both and mark the later one `duplicate` with `duplicate_of` set. When a finding
returns, reopen the original record and append new evidence rather than creating
a clean replacement history.

## Severity and launch treatment

| Severity | Meaning | Pre-launch treatment |
| --- | --- | --- |
| `critical` | Credible loss, permanent denial of withdrawal, governance takeover, or systemic insolvency with severe impact | Blocks launch until resolved and retested on the final commit |
| `high` | Material loss, material accounting/governance failure, or practical compromise requiring substantial preconditions | Blocks launch until resolved and retested on the final commit |
| `medium` | Meaningful safety, availability, or correctness weakness with bounded impact or stronger preconditions | Must be resolved or have a documented, authorized risk acceptance |
| `low` | Limited-impact hardening or correctness issue | Must have an owner and documented disposition |
| `informational` | Observation with no demonstrated security impact | Must be acknowledged and tracked |
| `untriaged` | Impact has not been assessed | Blocks launch |

Risk acceptance never changes a finding's severity. Critical and high findings
remain launch-blocking even if their status is `accepted_risk`. A risk acceptance
for any other severity must identify the decision authority, scope, rationale,
expiry/review condition, and immutable approval evidence. The register itself is
not that approval.

## Fail-closed launch queries

The launch gate must block if any of the following is true:

- an expected static-analysis, manual-review, or professional-audit run is not
  `completed`, or its scope commit differs from the frozen commit;
- a finding is absent from the register, untriaged, unowned, or missing source
  evidence;
- a critical or high finding is anything other than `resolved` with a passing
  retest on the frozen commit;
- a resolved finding has no independent retest evidence, has a failed/pending
  retest, or was retested on a different commit;
- a duplicate does not reference a retained canonical finding;
- an accepted risk lacks valid approval evidence or has expired; or
- the register or referenced evidence has changed since the launch-gate
  manifest was approved.

## Automated analysis

Store raw tool output in the immutable audit evidence bundle and reference it
from the run. Record every configured detector, exclusion, compiler setting,
dependency version, and command. A tool crash, parse error, suppressed detector,
or incomplete target set makes the run `failed` or `blocked`, never `completed`.
SARIF filtering may improve presentation, but the unfiltered artifact must be
retained.

## Manual review

The manual-review run records the reviewed paths and commit, review method,
reviewers, and evidence. At minimum, coverage must reconcile privileged paths,
ERC-4626 accounting and rounding, asset/debt reconciliation, CoreWriter effects,
governance transitions, caps, emergency/withdrawal behavior, and deployment
configuration against the final audit scope. Components that do not exist or
are excluded must be stated explicitly in the audit scope rather than silently
omitted.

