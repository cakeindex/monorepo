# Control evidence templates

These files enumerate the minimum assertions for launch controls. They are
intentionally `template: true`, `status: draft`, and incomplete. **A template is
never launch evidence.**

For a release, copy each applicable template to an immutable release evidence
bundle, assign a unique `record_id`, set `template` to `false`, populate the exact
subject, and attach content-addressed raw artifacts. A verifier who is independent
of collection reproduces each assertion. Only then may a record become `verified`.

All JSON records conform to `../control-evidence.schema.json`. Schema validity is
necessary but not sufficient: the executable launch gate must also reject stale,
expired, wrong-commit, wrong-chain, wrong-deployment, mutable, unhashed, template,
or unauthorized evidence. Approval assertions point to an external immutable
decision; these files cannot create that authority.

Do not edit a verified record. Mark it stale and create a new record whenever the
commit, deployment, implementation, configuration, roles, assets, caps, keepers,
monitoring, runbook, audit report, or approval changes.

