# Owner-Authorized `npm audit` Policy Exception for #469 (`GHSA-2gwh-2hvc-7qgh`)

## Governance scope and authorization

This exception is adopted under explicit manual owner authorization; it is
**not** a Dependabot candidate changing automation authority.

- **Approved scope:** Limited strictly to merging the integrated defensive
  patch and policy (PR #470, built on `655a6b1be5f73116a0ba9c17db2e78c6d7cb1320`
  and policy tip `1ccb45300d61646b0c94288f50384babe8cb3896`) and the
  unchanged-scope `globals` Dependabot PR #468 after rebasing/refreshing with
  the verified `master` and revalidating.
- **Unchanged governance files:** Does **not** edit `AGENTS.md`,
  `RELEASE_RUNBOOK.md`, `docs/maintenance/dependency-remediation.md`, CI
  workflows, branch rules, safety checks, or runtime source.
- **No broader ongoing override:** Unattended Dependabot remediation retains the
  zero-raw-findings requirement, and normal release gates still require zero
  raw findings (publishing is permitted only if normal release gates pass). Even
  if built into `master`, this exemption may be used **only** for the specific
  approved changes above, never for arbitrary future merges.

## Technical basis

PR #470 mitigates `GHSA-2gwh-2hvc-7qgh` (`CVE-2025-5890`, moderate) by patching
`Pattern.globEscape()` in `node_modules/@actions/glob/lib/internal-pattern.js`
via `patches/@actions+glob+0.7.0.patch` and bundling the fix into `dist/index.js`.
Because `npm audit` inspects only package names and SemVer versions in
`package-lock.json`, both full and production audits continue to exit `1` with
2 moderate findings (`@actions/glob@0.7.0` and `@actions/cache@6.3.0`) until
upstream publishes a fixed `@actions/glob` release.

## Verification policy (`npm run audit:verify-glob-exception`)

Running the checker performs no filesystem writes (redirect stdout to archive
evidence) and enforces four fail-closed checks:

1. **Retain both unfiltered audits:** Executes `npm audit --include=dev --json`
   (defeating configured dev omission) and `npm audit --omit=dev --json`,
   prints each verbatim JSON stdout and explicit raw exit status, then emits a
   separate policy decision.
2. **Exact audit shape:** Permits only clean (`exit 0`, 0 findings) or the
   precise expected `exit 1` pair `@actions/glob` (`isDirect: false`,
   `moderate`, single `via` object for
   `https://github.com/advisories/GHSA-2gwh-2hvc-7qgh`,
   `effects: ["@actions/cache"]`, `nodes: ["node_modules/@actions/glob"]`) and
   `@actions/cache` (`isDirect: true`, `moderate`, `via: ["@actions/glob"]`,
   `effects: []`, `nodes: ["node_modules/@actions/cache"]`) in both scopes.
   Rejects everything else, including any extra finding, field/count/exit
   mismatch, or npm service error.
3. **Lockfile, effective consumer resolution, and patched source pin:** Verifies
   unique `package-lock.json` entries `@actions/cache@6.3.0`
   (`"@actions/glob": "^0.7.0"`) -> `@actions/glob@0.7.0`, resolves the
   effective `@actions/glob` actually loaded by `@actions/cache` via
   `findPackageJSON`, and verifies regular file `lib/internal-pattern.js`
   matches SHA-256
   `6c26aa6bb22337af707ebf10cf8f2e0181612ab9e0ffd5d868ce7ded034aa37e`.
4. **Live unauthenticated upstream advisory check:** Fetches
   `https://api.github.com/advisories/GHSA-2gwh-2hvc-7qgh` with built-in
   `fetch` (`credentials: 'omit'`, `redirect: 'error'`, `AbortSignal.timeout`)
   and fails closed on any HTTP/network/JSON error, redirect, non-null
   `withdrawn_at`, unexpected package, or non-null `first_patched_version`.

## Required merge gates

A passing `exception_granted` decision is never sufficient alone. Each approved
candidate head (PR #470 and rebased/refreshed PR #468) must also pass:

- Reproducible clean build (`npm ci` on `.nvmrc` Node `v24`, `npm run all`, and
  `git diff --check`)
- Exact-head CI
- Reviewed runtime diff
- Actual hosted remote cache round trip (`.github/workflows/cache-round-trip.yml`)
  for the defensive patch
- Recorded raw audit outputs from `npm run audit:verify-glob-exception`

## Verification status

- **Verified in this workspace:** The defensive patch, bundled `dist/index.js`,
  and policy checker (`scripts/verify-glob-audit-exception.js` and
  `scripts/verify-glob-audit-exception.test.js`) are implemented, unit-tested,
  and independently reviewed against base policy tip
  `1ccb45300d61646b0c94288f50384babe8cb3896`, with local Node `v24`
  `npm run all`, `npm run audit:verify-glob-exception`, and `git diff --check`
  confirming the workspace state.
- **Not pre-claimed:** Exact-head CI, hosted remote cache round trip, and
  revalidation of PR #468 after rebasing/refreshing onto verified `master`
  must be observed on the respective candidate heads.

## Automatic termination and removal

The exception stops immediately (checker fails closed) when:

- an official fixed version appears (`first_patched_version` becomes non-null),
- the advisory is withdrawn (`withdrawn_at` becomes non-null),
- an advisory or audit lookup fails (HTTP, network, redirect, JSON, or npm
  service error), or
- patched evidence, lockfile/consumer resolution, or audit results change.

Clean audits (`exit 0`, 0 findings) report `clean` and grant no exception. Once
upstream fixes or withdraws `GHSA-2gwh-2hvc-7qgh`, upgrade upstream, rebuild
`dist/`, confirm zero-finding raw audits, and remove this document, the
verification script/tests, and the npm script.
