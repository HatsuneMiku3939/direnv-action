import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import {
  POLICY,
  buildAuditEnv,
  checkAdvisory,
  evaluatePolicy,
  main,
  validateAudit,
  verifyInstall,
} from './verify-glob-audit-exception.js';

const tempDirs = [];
afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

const REAL_PATCHED_BYTES = readFileSync(join(process.cwd(), POLICY.globNode, POLICY.patchedFile));

function cleanAudit() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {},
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
  };
}

function expectedAudit() {
  return {
    auditReportVersion: 2,
    vulnerabilities: {
      '@actions/cache': {
        name: '@actions/cache',
        severity: 'moderate',
        isDirect: true,
        via: ['@actions/glob'],
        effects: [],
        nodes: ['node_modules/@actions/cache'],
      },
      '@actions/glob': {
        name: '@actions/glob',
        severity: 'moderate',
        isDirect: false,
        via: [{
          name: '@actions/glob',
          dependency: '@actions/glob',
          url: POLICY.advisoryUrl,
          severity: 'moderate',
        }],
        effects: ['@actions/cache'],
        nodes: ['node_modules/@actions/glob'],
      },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 2, high: 0, critical: 0, total: 2 } },
  };
}

function unfixedAdvisory() {
  return {
    ghsa_id: POLICY.ghsaId,
    html_url: POLICY.advisoryUrl,
    withdrawn_at: null,
    vulnerabilities: [{ package: { ecosystem: 'npm', name: '@actions/glob' }, first_patched_version: null }],
  };
}

function makeWorkspace(overrides = {}) {
  const root = mkdtempSync(join(tmpdir(), 'glob-audit-469-'));
  tempDirs.push(root);
  const {
    lockCacheVersion = '6.3.0',
    lockGlobVersion = '0.7.0',
    lockGlobRange = '^0.7.0',
    extraLock = {},
    installedCacheVersion = '6.3.0',
    installedGlobVersion = '0.7.0',
    installedGlobRange = '^0.7.0',
    nestedGlobUnderCache = false,
    patchedBytes = REAL_PATCHED_BYTES,
    omitPatched = false,
    symlinkPatched = false,
  } = overrides;

  writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'fixture' }));
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { '@actions/cache': '^6.3.0' } },
      'node_modules/@actions/cache': {
        version: lockCacheVersion,
        dependencies: lockGlobRange ? { '@actions/glob': lockGlobRange } : {},
      },
      'node_modules/@actions/glob': { version: lockGlobVersion },
      ...extraLock,
    },
  }));

  const cacheDir = join(root, 'node_modules/@actions/cache');
  const globDir = join(root, 'node_modules/@actions/glob');
  mkdirSync(join(cacheDir, 'lib'), { recursive: true });
  mkdirSync(join(globDir, 'lib'), { recursive: true });
  writeFileSync(join(cacheDir, 'package.json'), JSON.stringify({
    name: '@actions/cache',
    version: installedCacheVersion,
    main: 'lib/cache.js',
    dependencies: installedGlobRange ? { '@actions/glob': installedGlobRange } : {},
  }));
  writeFileSync(join(cacheDir, 'lib/cache.js'), '');
  writeFileSync(join(globDir, 'package.json'), JSON.stringify({
    name: '@actions/glob',
    version: installedGlobVersion,
  }));

  if (nestedGlobUnderCache) {
    const nested = join(cacheDir, 'node_modules/@actions/glob');
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, 'package.json'), JSON.stringify({ name: '@actions/glob', version: '0.7.0' }));
  }

  const patchedPath = join(globDir, POLICY.patchedFile);
  if (symlinkPatched) {
    const target = join(root, 'external.js');
    writeFileSync(target, patchedBytes);
    symlinkSync(target, patchedPath);
  } else if (!omitPatched) {
    writeFileSync(patchedPath, patchedBytes);
  }
  return root;
}

describe('validateAudit', () => {
  test('accepts clean exit 0 and exact GHSA-2gwh-2hvc-7qgh pair on exit 1', () => {
    expect(validateAudit('full', { stdout: JSON.stringify(cleanAudit()), status: 0 }).status).toBe('clean');
    expect(validateAudit('prod', { stdout: JSON.stringify(expectedAudit()), status: 1 }).status).toBe('expected_match');
  });

  test.each([
    ['wrong advisory URL', (r) => { r.vulnerabilities['@actions/glob'].via[0].url = 'https://github.com/advisories/GHSA-xxxx-yyyy-zzzz'; }],
    ['extra advisory in glob via', (r) => { r.vulnerabilities['@actions/glob'].via.push({ name: '@actions/glob', dependency: '@actions/glob', url: POLICY.advisoryUrl, severity: 'moderate' }); }],
    ['wrong advisory dependency', (r) => { r.vulnerabilities['@actions/glob'].via[0].dependency = 'minimatch'; }],
    ['elevated severity', (r) => { r.vulnerabilities['@actions/glob'].severity = 'high'; r.vulnerabilities['@actions/glob'].via[0].severity = 'high'; }],
    ['extra vulnerable package', (r) => { r.vulnerabilities.minimatch = { name: 'minimatch' }; r.metadata.vulnerabilities.high = 1; r.metadata.vulnerabilities.total = 3; }],
    ['extra glob effects', (r) => { r.vulnerabilities['@actions/glob'].effects.push('@actions/other'); }],
    ['changed glob nodes', (r) => { r.vulnerabilities['@actions/glob'].nodes = ['node_modules/x/node_modules/@actions/glob']; }],
    ['flipped glob isDirect', (r) => { r.vulnerabilities['@actions/glob'].isDirect = true; }],
    ['extra cache via', (r) => { r.vulnerabilities['@actions/cache'].via.push('minimatch'); }],
    ['non-empty cache effects', (r) => { r.vulnerabilities['@actions/cache'].effects = ['other']; }],
    ['extra cache nodes', (r) => { r.vulnerabilities['@actions/cache'].nodes.push('node_modules/x'); }],
    ['flipped cache isDirect', (r) => { r.vulnerabilities['@actions/cache'].isDirect = false; }],
    ['count sum mismatch', (r) => { r.metadata.vulnerabilities.total = 3; }],
    ['wrong auditReportVersion', (r) => { r.auditReportVersion = 1; }],
  ])('rejects audit mutation: %s', (_label, mutate) => {
    const report = expectedAudit();
    mutate(report);
    expect(validateAudit('full', { stdout: JSON.stringify(report), status: 1 }).status).toBe('rejected');
  });

  test.each([
    ['clean JSON with exit 1', { stdout: JSON.stringify(cleanAudit()), status: 1 }],
    ['expected pair with exit 0', { stdout: JSON.stringify(expectedAudit()), status: 0 }],
    ['expected pair with exit 2', { stdout: JSON.stringify(expectedAudit()), status: 2 }],
    ['npm audit service error', { stdout: JSON.stringify({ error: { code: 'ENOAUDIT', summary: 'failed' } }), status: 1 }],
    ['empty stdout', { stdout: '', status: 1 }],
    ['invalid JSON', { stdout: '{bad', status: 1 }],
    ['spawn error', { stdout: '', status: null, error: 'ENOENT' }],
    ['signal termination', { stdout: '', status: null, signal: 'SIGTERM' }],
  ])('rejects invalid audit result: %s', (_label, input) => {
    expect(validateAudit('full', input).status).toBe('rejected');
  });
});

describe('verifyInstall', () => {
  test('verifies the live repository workspace', () => {
    const res = verifyInstall(process.cwd());
    expect(res.ok).toBe(true);
    expect(res.sha256).toBe(POLICY.patchedSha256);
  });

  test.each([
    ['lockfile cache version', { lockCacheVersion: '6.3.1' }],
    ['lockfile glob version', { lockGlobVersion: '0.7.1' }],
    ['lockfile missing cache->glob edge', { lockGlobRange: null }],
    ['lockfile nested glob entry', { extraLock: { 'node_modules/a/node_modules/@actions/glob': { version: '0.6.0' } } }],
    ['installed cache version', { installedCacheVersion: '6.2.0' }],
    ['installed glob version', { installedGlobVersion: '0.6.0' }],
    ['installed cache->glob edge', { installedGlobRange: null }],
    ['effective glob shadowed under cache', { nestedGlobUnderCache: true }],
    ['missing patched source', { omitPatched: true }],
    ['altered patched source', { patchedBytes: Buffer.from('tampered') }],
    ['symlinked patched source', { symlinkPatched: true }],
  ])('rejects install mismatch: %s', (_label, overrides) => {
    const res = verifyInstall(makeWorkspace(overrides));
    expect(res.ok).toBe(false);
    expect(res.reasons.length).toBeGreaterThan(0);
  });
});

describe('checkAdvisory', () => {
  test('uses exact URL, rejects redirects, omits credentials, and accepts unfixed payload', async () => {
    const calls = [];
    const res = await checkAdvisory(async (url, opts) => {
      calls.push({ url, opts });
      return { status: 200, redirected: false, json: async () => unfixedAdvisory() };
    });
    expect(res.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(POLICY.advisoryApiUrl);
    expect(calls[0].opts.redirect).toBe('error');
    expect(calls[0].opts.credentials).toBe('omit');
    expect(calls[0].opts.signal).toBeInstanceOf(AbortSignal);
    const headerNames = Object.keys(calls[0].opts.headers).map((k) => k.toLowerCase());
    expect(headerNames).not.toContain('authorization');
    expect(headerNames).not.toContain('cookie');
  });

  test.each([
    ['first_patched_version set', () => ({ status: 200, redirected: false, json: async () => ({ ...unfixedAdvisory(), vulnerabilities: [{ package: { ecosystem: 'npm', name: '@actions/glob' }, first_patched_version: '0.7.1' }] }) })],
    ['withdrawn advisory', () => ({ status: 200, redirected: false, json: async () => ({ ...unfixedAdvisory(), withdrawn_at: '2026-12-26T00:00:00Z' }) })],
    ['wrong ghsa_id', () => ({ status: 200, redirected: false, json: async () => ({ ...unfixedAdvisory(), ghsa_id: 'GHSA-0000-0000-0000' }) })],
    ['wrong html_url', () => ({ status: 200, redirected: false, json: async () => ({ ...unfixedAdvisory(), html_url: 'https://github.com/advisories/GHSA-0000-0000-0000' }) })],
    ['wrong package', () => ({ status: 200, redirected: false, json: async () => ({ ...unfixedAdvisory(), vulnerabilities: [{ package: { ecosystem: 'npm', name: 'minimatch' }, first_patched_version: null }] }) })],
    ['HTTP 403 rate limit', () => ({ status: 403, redirected: false, json: async () => ({ message: 'rate limit' }) })],
    ['HTTP 302 redirect response', () => ({ status: 302, redirected: true, json: async () => unfixedAdvisory() })],
    ['invalid JSON response', () => ({ status: 200, redirected: false, json: async () => { throw new SyntaxError('bad json'); } })],
    ['network/redirect error', async () => { throw new TypeError('redirect error'); }],
  ])('fails closed on advisory error: %s', async (_label, fetchImpl) => {
    expect((await checkAdvisory(fetchImpl)).ok).toBe(false);
  });
});

describe('evaluatePolicy, buildAuditEnv, and main', () => {
  test('strips npm_config_allow_scripts case-insensitively', () => {
    expect(buildAuditEnv({ PATH: '/bin', npm_config_allow_scripts: 'x', NPM_CONFIG_ALLOW_SCRIPTS: 'y', HOME: '/h' }))
      .toEqual({ PATH: '/bin', HOME: '/h' });
  });

  test('runs --include=dev for full and --omit=dev for prod, prints raw JSON + statuses + decision', async () => {
    const calls = [];
    const rawExpected = `${JSON.stringify(expectedAudit(), null, 2)}\n`;
    const spawnImpl = (cmd, args) => {
      calls.push([cmd, args]);
      return { status: 1, stdout: rawExpected, stderr: '', signal: null, error: null };
    };
    let output = '';
    const exitCode = await main({
      rootDir: makeWorkspace(),
      spawnImpl,
      fetchImpl: async () => ({ status: 200, redirected: false, json: async () => unfixedAdvisory() }),
      write: (chunk) => { output += chunk; },
    });

    expect(exitCode).toBe(0);
    expect(calls.map(([, args]) => args)).toEqual([
      ['audit', '--include=dev', '--json'],
      ['audit', '--omit=dev', '--json'],
    ]);
    expect(output).toContain('raw_status: FAILED (exit_code=1)');
    expect(output.split(rawExpected)).toHaveLength(3);
    expect(output).toContain('=== POLICY DECISION ===');
    expect(output).toContain('"decision": "exception_granted"');
  });

  test('returns clean without calling advisory fetch when both scopes are clean', async () => {
    let fetched = false;
    const rawClean = JSON.stringify(cleanAudit());
    const result = await evaluatePolicy({
      rootDir: makeWorkspace({ omitPatched: true }),
      spawnImpl: () => ({ status: 0, stdout: rawClean, stderr: '', signal: null, error: null }),
      fetchImpl: async () => { fetched = true; throw new Error('should not fetch'); },
    });
    expect(fetched).toBe(false);
    expect(result.decision).toBe('clean');
    expect(result.passed).toBe(true);
  });

  test('rejects inconsistent full/prod scopes', async () => {
    let n = 0;
    const result = await evaluatePolicy({
      rootDir: makeWorkspace(),
      spawnImpl: () => (n++ === 0
        ? { status: 1, stdout: JSON.stringify(expectedAudit()), stderr: '', signal: null, error: null }
        : { status: 0, stdout: JSON.stringify(cleanAudit()), stderr: '', signal: null, error: null }),
      fetchImpl: async () => ({ status: 200, redirected: false, json: async () => unfixedAdvisory() }),
    });
    expect(result.decision).toBe('rejected');
    expect(result.passed).toBe(false);
  });
});
