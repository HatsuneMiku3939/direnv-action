import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { findPackageJSON } from 'node:module';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const POLICY = Object.freeze({
  ghsaId: 'GHSA-2gwh-2hvc-7qgh',
  advisoryUrl: 'https://github.com/advisories/GHSA-2gwh-2hvc-7qgh',
  advisoryApiUrl: 'https://api.github.com/advisories/GHSA-2gwh-2hvc-7qgh',
  cachePkg: '@actions/cache',
  cacheVersion: '6.3.0',
  globPkg: '@actions/glob',
  globVersion: '0.7.0',
  globRange: '^0.7.0',
  cacheNode: 'node_modules/@actions/cache',
  globNode: 'node_modules/@actions/glob',
  patchedFile: 'lib/internal-pattern.js',
  patchedSha256: '6c26aa6bb22337af707ebf10cf8f2e0181612ab9e0ffd5d868ce7ded034aa37e',
});

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const COUNT_KEYS = ['critical', 'high', 'info', 'low', 'moderate', 'total'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sameList = (a, b) => Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]);

function readJsonObj(filePath, label, reasons) {
  try {
    const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
    if (isObj(parsed)) return parsed;
    reasons.push(`${label}: expected JSON object`);
  } catch (err) {
    reasons.push(`${label}: ${err.message}`);
  }
  return null;
}

export function buildAuditEnv(baseEnv = process.env) {
  // npm 11 propagates npm_config_allow_scripts into `npm run` children, causing EALLOWSCRIPTS.
  return Object.fromEntries(Object.entries(baseEnv).filter(([k]) => k.toLowerCase() !== 'npm_config_allow_scripts'));
}

export function runAudit(scope, rootDir = REPO_ROOT, spawnImpl = spawnSync) {
  const args = scope === 'prod' ? ['audit', '--omit=dev', '--json'] : ['audit', '--include=dev', '--json'];
  const res = spawnImpl(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, {
    cwd: rootDir, env: buildAuditEnv(), encoding: 'utf8', timeout: 30_000, maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    scope, command: `npm ${args.join(' ')}`, status: res.status, signal: res.signal ?? null,
    error: res.error ? res.error.message : null, stdout: res.stdout ?? '', stderr: res.stderr ?? '',
  };
}

export function validateAudit(scope, { stdout, status, signal = null, error = null }) {
  const reject = (...reasons) => ({ scope, status: 'rejected', counts: null, reasons });
  if (error) return reject(`${scope}: spawn error: ${error}`);
  if (signal) return reject(`${scope}: terminated by signal ${signal}`);
  if (!Number.isInteger(status)) return reject(`${scope}: non-integer exit code ${String(status)}`);
  if (typeof stdout !== 'string' || !stdout.trim()) return reject(`${scope}: empty stdout`);

  let report;
  try { report = JSON.parse(stdout); } catch (err) { return reject(`${scope}: invalid JSON: ${err.message}`); }
  if (!isObj(report)) return reject(`${scope}: JSON root must be an object`);
  if (Object.hasOwn(report, 'error')) {
    return reject(`${scope}: npm audit error (${report.error?.code ?? 'unknown'}): ${report.error?.summary ?? String(report.error)}`);
  }
  const counts = report.metadata?.vulnerabilities;
  if (report.auditReportVersion !== 2 || !isObj(report.vulnerabilities) || !isObj(counts)) {
    return reject(`${scope}: invalid npm audit v2 report`);
  }
  if (!sameList(Object.keys(counts).sort(), COUNT_KEYS)
      || COUNT_KEYS.some((k) => !Number.isInteger(counts[k]) || counts[k] < 0)
      || counts.info + counts.low + counts.moderate + counts.high + counts.critical !== counts.total) {
    return { scope, status: 'rejected', counts, reasons: [`${scope}: invalid metadata.vulnerabilities counts`] };
  }

  const pkgs = Object.keys(report.vulnerabilities).sort();
  if (counts.total === 0 && pkgs.length === 0) {
    return status === 0
      ? { scope, status: 'clean', counts, reasons: [] }
      : { scope, status: 'rejected', counts, reasons: [`${scope}: 0 findings with exit code ${status}`] };
  }

  const reasons = [];
  if (status !== 1) reasons.push(`${scope}: expected exit code 1, got ${status}`);
  if (counts.moderate !== 2 || counts.total !== 2) reasons.push(`${scope}: unexpected counts ${JSON.stringify(counts)}`);
  if (!sameList(pkgs, [POLICY.cachePkg, POLICY.globPkg])) {
    return { scope, status: 'rejected', counts, reasons: [...reasons, `${scope}: unexpected packages [${pkgs.join(', ')}]`] };
  }

  const g = report.vulnerabilities[POLICY.globPkg];
  const adv = Array.isArray(g?.via) && g.via.length === 1 && isObj(g.via[0]) ? g.via[0] : null;
  if (!isObj(g) || g.name !== POLICY.globPkg || g.severity !== 'moderate' || g.isDirect !== false
      || !sameList(g.effects, [POLICY.cachePkg]) || !sameList(g.nodes, [POLICY.globNode])
      || !adv || adv.url !== POLICY.advisoryUrl || adv.name !== POLICY.globPkg
      || adv.dependency !== POLICY.globPkg || adv.severity !== 'moderate') {
    reasons.push(`${scope}: ${POLICY.globPkg} entry does not match exact ${POLICY.ghsaId} advisory`);
  }
  const c = report.vulnerabilities[POLICY.cachePkg];
  if (!isObj(c) || c.name !== POLICY.cachePkg || c.severity !== 'moderate' || c.isDirect !== true
      || !sameList(c.via, [POLICY.globPkg]) || !sameList(c.effects, []) || !sameList(c.nodes, [POLICY.cacheNode])) {
    reasons.push(`${scope}: ${POLICY.cachePkg} entry does not match exact transitive edge`);
  }
  return { scope, status: reasons.length ? 'rejected' : 'expected_match', counts, reasons };
}

export function verifyInstall(rootDir = REPO_ROOT) {
  const reasons = [];
  const fail = (msg) => ({ ok: false, sha256: null, reasons: [...reasons, msg] });
  let root;
  try { root = realpathSync(rootDir); } catch (err) { return fail(`invalid rootDir: ${err.message}`); }

  const lock = readJsonObj(join(root, 'package-lock.json'), 'package-lock.json', reasons);
  const pkgs = lock?.packages;
  if (lock && (!isObj(pkgs) || typeof pkgs['']?.dependencies?.[POLICY.cachePkg] !== 'string')) {
    reasons.push('package-lock.json: missing root @actions/cache dependency');
  } else if (lock) {
    const nodes = (n) => Object.keys(pkgs).filter((k) => k === n || k.endsWith(`/${n}`));
    if (!sameList(nodes(POLICY.cacheNode), [POLICY.cacheNode]) || !sameList(nodes(POLICY.globNode), [POLICY.globNode])) {
      reasons.push('lockfile: non-unique @actions/cache or @actions/glob nodes');
    }
    if (pkgs[POLICY.cacheNode]?.version !== POLICY.cacheVersion
        || pkgs[POLICY.cacheNode]?.dependencies?.[POLICY.globPkg] !== POLICY.globRange
        || pkgs[POLICY.globNode]?.version !== POLICY.globVersion) {
      reasons.push('lockfile: @actions/cache -> @actions/glob versions or edge mismatch');
    }
  }

  const expectedCachePkg = join(root, POLICY.cacheNode, 'package.json');
  const expectedGlobPkg = join(root, POLICY.globNode, 'package.json');
  const cachePkgPath = findPackageJSON(POLICY.cachePkg, pathToFileURL(join(root, 'package.json')));
  if (cachePkgPath !== expectedCachePkg || realpathSync(cachePkgPath) !== expectedCachePkg) {
    return fail(`resolved @actions/cache mismatch: ${String(cachePkgPath)}`);
  }
  const cachePkg = readJsonObj(cachePkgPath, 'installed @actions/cache', reasons);
  if (!cachePkg || cachePkg.name !== POLICY.cachePkg || cachePkg.version !== POLICY.cacheVersion
      || cachePkg.dependencies?.[POLICY.globPkg] !== POLICY.globRange || typeof cachePkg.main !== 'string') {
    return fail('installed @actions/cache metadata/edge mismatch');
  }
  const cacheDir = dirname(cachePkgPath);
  const cacheModulePath = resolve(cacheDir, cachePkg.main);
  try {
    if (!cacheModulePath.startsWith(`${cacheDir}${sep}`) || !lstatSync(cacheModulePath).isFile() || realpathSync(cacheModulePath) !== cacheModulePath) {
      return fail(`invalid @actions/cache module consumer: ${cachePkg.main}`);
    }
  } catch (err) {
    return fail(`@actions/cache module consumer unreadable: ${err.message}`);
  }

  const globPkgPath = findPackageJSON(POLICY.globPkg, pathToFileURL(cacheModulePath));
  if (globPkgPath !== expectedGlobPkg || realpathSync(globPkgPath) !== expectedGlobPkg) {
    return fail(`effective @actions/glob from cache mismatch: ${String(globPkgPath)}`);
  }
  const globPkg = readJsonObj(globPkgPath, 'effective @actions/glob', reasons);
  if (!globPkg || globPkg.name !== POLICY.globPkg || globPkg.version !== POLICY.globVersion) {
    reasons.push('effective @actions/glob name/version mismatch');
  }

  let sha256 = null;
  const patchedPath = join(dirname(globPkgPath), POLICY.patchedFile);
  try {
    if (!lstatSync(patchedPath).isFile() || realpathSync(patchedPath) !== patchedPath) {
      reasons.push('patched internal-pattern.js must be an unlinked regular file');
    } else {
      sha256 = createHash('sha256').update(readFileSync(patchedPath)).digest('hex');
      if (sha256 !== POLICY.patchedSha256) reasons.push(`patched file sha256 mismatch: ${sha256}`);
    }
  } catch (err) {
    reasons.push(`patched file unreadable: ${err.message}`);
  }
  return { ok: reasons.length === 0, sha256, reasons };
}

export async function checkAdvisory(fetchImpl = fetch) {
  let res;
  let data;
  try {
    res = await fetchImpl(POLICY.advisoryApiUrl, {
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(10_000),
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'direnv-action-glob-audit-exception-check', 'X-GitHub-Api-Version': '2022-11-28' },
    });
    if (res.redirected || res.status !== 200) {
      return { ok: false, status: res.status ?? null, reasons: [`advisory HTTP ${String(res.status)} (redirected=${Boolean(res.redirected)})`] };
    }
    data = await res.json();
  } catch (err) {
    return { ok: false, status: res?.status ?? null, reasons: [`advisory check failed: ${err.message}`] };
  }

  const reasons = [];
  if (!isObj(data) || data.ghsa_id !== POLICY.ghsaId || data.html_url !== POLICY.advisoryUrl || data.withdrawn_at !== null) {
    reasons.push(`advisory metadata invalid or withdrawn (ghsa=${String(data?.ghsa_id)}, withdrawn_at=${String(data?.withdrawn_at)})`);
  }
  const vulns = data?.vulnerabilities;
  if (!Array.isArray(vulns) || vulns.length === 0 || vulns.some((v) =>
    !isObj(v) || v.package?.ecosystem !== 'npm' || v.package?.name !== POLICY.globPkg
    || !Object.hasOwn(v, 'first_patched_version') || v.first_patched_version !== null)) {
    reasons.push('advisory vulnerabilities changed or first_patched_version is non-null');
  }
  return { ok: reasons.length === 0, status: res.status, reasons };
}

export async function evaluatePolicy({ rootDir = REPO_ROOT, spawnImpl = spawnSync, fetchImpl = fetch } = {}) {
  const audits = [runAudit('full', rootDir, spawnImpl), runAudit('prod', rootDir, spawnImpl)];
  const evals = audits.map((a) => validateAudit(a.scope, a));
  const reasons = evals.flatMap((e) => e.reasons);
  let decision = 'rejected';
  let install = null;
  let advisory = null;

  if (evals.every((e) => e.status === 'clean')) decision = 'clean';
  else if (evals.every((e) => e.status === 'expected_match')) {
    install = verifyInstall(rootDir);
    advisory = await checkAdvisory(fetchImpl);
    reasons.push(...install.reasons, ...advisory.reasons);
    if (install.ok && advisory.ok) decision = 'exception_granted';
  } else if (!reasons.length) {
    reasons.push(`inconsistent audit scopes: full=${evals[0].status}, prod=${evals[1].status}`);
  }
  return { audits, evals, decision, passed: decision !== 'rejected', install, advisory, reasons };
}

export async function main({ rootDir = REPO_ROOT, spawnImpl = spawnSync, fetchImpl = fetch, write = (s) => process.stdout.write(s) } = {}) {
  const result = await evaluatePolicy({ rootDir, spawnImpl, fetchImpl });
  const rawStatus = {};
  for (let i = 0; i < result.audits.length; i += 1) {
    const a = result.audits[i];
    const rawPassed = a.status === 0 && !a.signal && !a.error && result.evals[i].status === 'clean';
    rawStatus[a.scope] = { command: a.command, exitCode: a.status, rawPassed };
    const detail = a.error ? `error=${a.error}` : a.signal ? `signal=${a.signal}` : `exit_code=${String(a.status)}`;
    write(`=== RAW NPM AUDIT: ${a.scope} (${a.command}) ===\nraw_status: ${rawPassed ? 'CLEAN' : 'FAILED'} (${detail})\n`);
    if (a.stderr.trim()) write(`raw_stderr: ${a.stderr.trim()}\n`);
    write(a.stdout.endsWith('\n') ? a.stdout : `${a.stdout}\n`);
  }
  write(`=== POLICY DECISION ===\n${JSON.stringify({
    advisory: POLICY.ghsaId, decision: result.decision, rawStatus,
    installVerified: result.install?.ok ?? null, advisoryUnfixed: result.advisory?.ok ?? null, reasons: result.reasons,
    note: 'Optional human-review tool only; existing zero-raw-findings automation gates remain in force.',
  }, null, 2)}\n`);
  return result.passed ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main();
}
