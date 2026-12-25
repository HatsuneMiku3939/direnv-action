# Temporary `npm audit` Policy Exception Proposal for #469 (`GHSA-2gwh-2hvc-7qgh`)

## Governance boundary

This document and `scripts/verify-glob-audit-exception.js`
(`npm run audit:verify-glob-exception`) are a **stacked Draft governance
candidate** for human review on top of Draft PR #470 head
`655a6b1be5f73116a0ba9c17db2e78c6d7cb1320`.

- Does **not** edit `AGENTS.md`, `RELEASE_RUNBOOK.md`,
  `docs/maintenance/dependency-remediation.md`, CI workflows, branch rules, or
  release authority.
- Not Dependabot candidate authority: existing automated gates still require
  **zero raw findings** in both `npm audit` and `npm audit --omit=dev` unless
  separately and explicitly adopted by a human.
- Provides structured review evidence only; never approves, merges, or releases.

## Proposal and why raw `npm audit` still fails

Draft PR #470 mitigates `GHSA-2gwh-2hvc-7qgh` (`CVE-2025-5890`, moderate) by
patching `Pattern.globEscape()` in `node_modules/@actions/glob/lib/internal-pattern.js`
via `patches/@actions+glob+0.7.0.patch` and bundling the fix into `dist/index.js`.
Because `npm audit` inspects only package names and SemVer versions in
`package-lock.json`, both full and production audits continue to exit `1` with
2 moderate findings (`@actions/glob@0.7.0` and `@actions/cache@6.3.0`) until
upstream publishes a fixed `@actions/glob` release.

This narrow exception applies **only** to that single upstream-unfixed advisory
and lasts only **until upstream remediation or withdrawal**.

## Narrow proof (`npm run audit:verify-glob-exception`)

Running the tool performs no filesystem writes (redirect stdout to archive
evidence) and enforces four fail-closed checks:

1. **Unfiltered live audits in both scopes:** Executes
   `npm audit --include=dev --json` (defeating configured dev omission) and
   `npm audit --omit=dev --json`, prints each verbatim JSON stdout and explicit
   raw exit status, then emits a separate policy decision.
2. **Exact audit shape:** Accepts only clean (`exit 0`, 0 findings) or the exact
   `exit 1` pair `@actions/glob` (`isDirect: false`, `moderate`, single `via`
   object for `https://github.com/advisories/GHSA-2gwh-2hvc-7qgh`,
   `effects: ["@actions/cache"]`, `nodes: ["node_modules/@actions/glob"]`) and
   `@actions/cache` (`isDirect: true`, `moderate`, `via: ["@actions/glob"]`,
   `effects: []`, `nodes: ["node_modules/@actions/cache"]`) in both scopes.
   Rejects any extra finding, field/count/exit mismatch, or npm service error.
3. **Lockfile, effective consumer resolution, and patched source pin:** Verifies
   unique `package-lock.json` entries `@actions/cache@6.3.0` (`"@actions/glob": "^0.7.0"`)
   -> `@actions/glob@0.7.0`, resolves the effective `@actions/glob` actually
   loaded by `@actions/cache` via `findPackageJSON`, and verifies regular file
   `lib/internal-pattern.js` matches SHA-256
   `6c26aa6bb22337af707ebf10cf8f2e0181612ab9e0ffd5d868ce7ded034aa37e`.
4. **Live unauthenticated upstream advisory check:** Fetches
   `https://api.github.com/advisories/GHSA-2gwh-2hvc-7qgh` with built-in
   `fetch` (`credentials: 'omit'`, `redirect: 'error'`, `AbortSignal.timeout`)
   and fails closed on any HTTP/network/JSON error, redirect, non-null
   `withdrawn_at`, unexpected package, or non-null `first_patched_version`.

## Human approval gates and removal

A passing `exception_granted` decision is never sufficient alone. Human
reviewers must also verify on the exact candidate head: clean `npm ci` on
`.nvmrc` Node (`v24`), clean `npm run all` and `git diff --check`, passing
standard CI + hosted `.github/workflows/cache-round-trip.yml`, and recorded raw
audit outputs.

Clean audits (`exit 0`, 0 findings) report `clean` and grant no exception. Once
upstream fixes or withdraws `GHSA-2gwh-2hvc-7qgh`, the tool immediately rejects
the exception; upgrade upstream, rebuild `dist/`, confirm zero-finding raw
audits, and remove this doc, verification script/tests, and npm script.
