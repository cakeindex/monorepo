# Manual security review

Status: **PARTIAL — current repository surfaces only**

## Executive summary

The current production-facing worker is a static Next.js page with no request
handlers, server actions, wallet code, authentication, user input, outbound
requests, or dangerous rendering sinks. No critical or high application-code
vulnerability was found in that limited surface. One medium hardening gap is
open: the repository does not evidence baseline browser security headers for
the public origin. The missing protocol contracts, keeper, governance, deploy
scripts, and final gate evidence were not available and therefore were not
manually reviewed.

Review basis: issue-24 working tree based on
`1d0ccbbbfed69491e7816c5bfedd25550bdf7bee`, reviewed 2026-07-18.

## Critical findings

None in the code available for review. This is not a clean bill of health for
the absent protocol scope.

## High findings

None from manual code inspection. The separate automated dependency scan found
one high advisory, tracked as `DEP-001`.

## Medium findings

### WEB-001 — Baseline browser security headers are not evidenced

- Rule IDs: `NEXT-HEADERS-001`, `NEXT-CSP-001`, `REACT-HEADERS-001`
- Location: `workers/www-cakeindex/public/_headers:1`; public route evidence at
  `workers/www-cakeindex/wrangler.jsonc:20`
- Evidence: `_headers` configures only immutable caching for
  `/_next/static/*`. No repository configuration sets a CSP, clickjacking
  policy, `X-Content-Type-Options`, `Referrer-Policy`, or `Permissions-Policy`
  for `cakeindex.com`.
- Impact: today the page renders only constants, so exploitability is low. Once
  wallet and transaction UI are added, missing browser defenses increase the
  impact of an injection or framing bug and make origin integrity harder to
  monitor.
- Fix: define and test headers for all HTML responses at the Worker or
  Cloudflare edge. Derive a CSP from the final application resource graph;
  avoid broad `unsafe-inline` and `unsafe-eval` exceptions.
- Mitigation: before the app becomes transactional, verify the live response
  headers independently and store the capture in launch evidence.
- False-positive note: headers could be configured in Cloudflare outside this
  repository. Runtime evidence would close the finding without a code change.

Owner: Web application maintainer. Status: open. Severity: medium.

## Positive observations

- `workers/www-cakeindex/app/page.tsx:1` renders compile-time literals through
  normal JSX; the scan found no raw-HTML, dynamic-code, navigation, storage,
  or cross-window messaging sinks in authored application code.
- `workers/www-cakeindex/wrangler.jsonc:20` binds the production custom domain,
  disables `workers.dev` at line 26, and enables observability at lines 27–29.
- `.gitignore:13` excludes OpenNext/Wrangler outputs and local Worker vars;
  lines 17–20 exclude environment files while allowing a non-secret example.
- `workers/www-cakeindex/package.json:8` uses the OpenNext production build and
  deploy path; `next dev` is confined to the development script at line 9.

## Coverage and method

The review enumerated authored Next.js/React entrypoints and searched for raw
HTML insertion, dynamic evaluation, subprocesses, server actions, route
handlers, cookies, headers, storage, cross-window messaging, redirects, CORS,
untrusted URL fetches, secret exposure, and state-changing endpoints. Generated
Cloudflare type declarations and installed dependencies were excluded from
manual source review; dependencies were covered by `bun audit`.

The final manual review must restart from the sealed audit commit and cover all
contracts, tests, deployment code, keeper behavior, governance execution,
monitoring, and launch-gate evidence. A diff-only review is insufficient for a
previously unavailable component.
