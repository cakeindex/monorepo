# Monitoring and alerting specification

**Status: deployment mapping, thresholds, responders, and alert tests are unset.
This template is not evidence that monitoring exists.**

Monitoring is independently derived from finalized chain state wherever possible.
Application, keeper, indexer, or RPC self-reported health cannot be the sole source
for a safety assertion. Every dashboard and page must identify the chain,
deployment, contract/asset, block/time, units, finality status, and data source.

## Required control fields

For every signal below, the release evidence must record:

- exact contract event/function/state selector or service metric and its units;
- primary and independent data sources, sampling/evaluation cadence, finality and
  reorg behavior, approved warning/critical thresholds, and missing-data rule;
- dashboard and immutable query/configuration version;
- alert owner, on-call backup, paging route, escalation rule, runbook section,
  acknowledgement expectation, and suppression/maintenance policy; and
- end-to-end test input, UTC time, observed alert/page, responder acknowledgement,
  recovery notification, and artifact digest.

Unset thresholds fail closed. Missing data must alert rather than evaluate as
healthy. Every numeric comparison uses raw integer values plus explicit decimals
and denomination; floating-point dashboard transforms are presentation only.

## Signal catalog

| Area | Required signals and reconciliation | Required response linkage |
| --- | --- | --- |
| Deployment integrity | Runtime bytecode/implementation and proxy slots if applicable, chain/deployment ID, source verification state, configuration/asset-manifest digest | Source or implementation mismatch invokes incident response and blocks new exposure |
| Privileged governance | Role grants/revokes, signer/threshold changes, timelock queue/execute/cancel, upgrades, initialization, pause/mode, caps, fees, assets, allowlists | Any unexpected action pages governance and security; compare calldata with authorized proposal |
| ERC-4626 actions | Deposit, mint, withdraw, redeem attempts/success/failure; requested, previewed, and realized amounts; share/asset deltas and rounding | Unexpected failure/delta invokes withdrawal/accounting playbook |
| Accounting/solvency | Total supply, total-assets inputs, directly held assets, external/pending effects, assets-per-share, fees/reserves, independently recomputed invariant residuals | Any unexplained invariant residual pages immediately and stops cap expansion |
| Assets/exposure | Balance and exposure by manifest asset, decimals, approved cap utilization, concentration, allocation target/current/deviation, unrecognized tokens | Cap breach, unknown asset, impairment, or excessive deviation invokes exposure containment |
| CoreWriter/rebalance | Intended action ID/nonce, signer, submission, acceptance/rejection, final effect, latency, duplicates, unresolved/ambiguous actions, pre/post allocation | Missing/duplicate/ambiguous effect stops new submissions until action ledger reconciles |
| Keeper liveness | Per-instance signed heartbeat/work result, last successful action, queue age, error class, version/config digest, RPC agreement, clock and chain head | Loss of approved redundancy or divergent work invokes keeper failover procedure |
| Keeper funding | Fee-token balance, reserved/in-flight cost, conservative per-action cost, projected runway, top-up result | Runway below approved warning/critical value pages; no silent auto-top-up assumptions |
| Withdrawals/liquidity | Preview/request/result, revert class, latency, available liquidity under defined model, periodic approved test-owned probe | Failed probe or unexplained user failure invokes withdrawal incident procedure |
| Chain/RPC | Head/finalized height and age, reorg depth, RPC disagreement/error/latency/rate limit, log/indexing gaps | Switch to approved independent sources; treat inconsistent or missing state as unknown, not healthy |
| Monitoring pipeline | Scrape/query success, rule evaluation, notification delivery, dashboard freshness, clock drift, storage retention, synthetic page | Pipeline blindness pages through an independent dead-man route |
| Public application | Origin availability, TLS/certificate, expected security headers/CSP, release/version digest, transaction-simulation/submit dependency health | Integrity/header drift or unsafe transaction path routes to web/security owner |

The final event/state mapping must be generated from the frozen ABI and protocol
specification. Generic names in this table are requirements, not invented ABI.

## Alert behavior

- Safety alerts are actionable and state the observed/expected values, units,
  deployment, finalized block/time, source confidence, and direct runbook link.
- Critical/high conditions use the approved continuously staffed page route and
  backup. Lower-severity tickets cannot replace a critical page.
- Alerts remain active while a condition persists and emit a recovery only after
  the approved healthy window. Acknowledgement does not resolve the condition.
- Suppressions require an owner, reason, exact signal/deployment, start/end, and
  approval evidence. Expired suppression restores alerting automatically. Never
  suppress the independent dead-man or withdrawal/accounting safety coverage.
- Reorg handling must retract/re-evaluate provisional observations without losing
  the original evidence. Privileged/security alerts should retain provisional
  notification history.
- Cardinality, log volume, or provider outage must degrade safely; sampling cannot
  omit privileged actions, failures, invariant breaches, or withdrawal probes.

## End-to-end validation

Before canary, inject or simulate each warning, critical, missing-data, and recovery
condition through the production rule and delivery path without altering user
state. Confirm the primary fails over to the backup, the page identifies the
right deployment/runbook, acknowledgement is recorded, and the dashboard matches
independent chain evidence. Exercise provider/RPC loss and a stale dashboard, not
only synthetic metric values.

Repeat affected tests after any ABI, deployment, rule, threshold, provider,
on-call route, runbook, or infrastructure change and at the approved recurring
cadence. A screenshot alone is insufficient: retain configuration/query digests,
raw test input, delivery records, and timestamps.

## Release evidence table

| Signal/control | Config/query digest | Threshold approval | Primary/backup owner | Last end-to-end test | Evidence digest | Status |
| --- | --- | --- | --- | --- | --- | --- |
| _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | _unset_ | `missing` |

