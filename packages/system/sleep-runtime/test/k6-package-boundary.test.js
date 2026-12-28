// plan: K6 package-boundary checks for engram-sleep-runtime:
// manifest/LICENSE/README/files allowlist, local-only dependency closure, export surface,
// per-file import boundary, frozen K6 contract (3 methods; K6_CONTRACTS = [SLEEP_RUNTIME_CONTRACT]),
// real npm pack contents/metadata, extracted-tarball standalone smoke, root workspace / lockfile /
// node_modules links and root test glob. Read-only against src.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const ITEM = { dir: 'packages/system/sleep-runtime', name: 'engram-sleep-runtime', src: ['index.js', 'plugin.js', 'sleep-runtime.js'] };
const DEPENDENCIES = {
  'engram-contracts': '0.1.0-k11.0',
  'engram-experience-pack': '0.1.0-k4.0',
  'engram-feature-switch-hub': '0.1.0-k3.0',
  'engram-governance': '0.1.0-k11.0',
  'engram-index-engine': '0.1.0-k11.0',
  'engram-memory-pack': '0.1.0-k11.0',
  'engram-skill-pack': '0.1.0-k4.0',
  'engram-sqlite-store': '0.1.0-k1.0',
};
const EXPECTED_EXPORTS = [
  'SLEEP_DEFAULTS', 'SLEEP_RUNTIME_SERVICE', 'SLEEP_SWITCHES', 'SLEEP_TRIGGERS',
  'SleepRuntime', 'SleepRuntimeError', 'registerSleepDefinition', 'sleepRuntimePlugin',
].sort();
const EXPECTED_INJECT = ['sqliteStore', 'governance', 'featureSwitches', 'memoryPack', 'experiencePack', 'skillPack', 'indexEngine'];
const IMPORTS = {
  'sleep-runtime.js': { builtins: ['node:crypto'], bare: [], relative: [] },
  'index.js': { builtins: [], bare: [], relative: ['./plugin.js', './sleep-runtime.js'] },
  'plugin.js': { builtins: [], bare: [], relative: ['./sleep-runtime.js'] },
};
const rootOf = (item) => path.join(REPO_ROOT, ...item.dir.split('/'));
const readPkg = (root) => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');

function walk(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}
function parseTar(gzipBytes) {
  const tar = gunzipSync(gzipBytes);
  const entries = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const name = header.subarray(0, 100).toString('utf8').replace(/\0.*$/s, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/s, '');
    const size = Number.parseInt(header.subarray(124, 136).toString('latin1').replace(/\0.*$/s, '').trim(), 8);
    const type = String.fromCharCode(header[156]);
    const bodyStart = offset + 512;
    entries.push({ name: prefix ? prefix + '/' + name : name, type, size, data: tar.subarray(bodyStart, bodyStart + size) });
    offset = bodyStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}
function npmInvocation(args) {
  const candidates = [];
  if (process.env.npm_execpath && /\.[cm]?js$/i.test(process.env.npm_execpath)) candidates.push(process.env.npm_execpath);
  const nodeDirs = [path.dirname(process.execPath)];
  try { nodeDirs.push(path.dirname(realpathSync(process.execPath))); } catch { /* best effort */ }
  for (const dir of nodeDirs) {
    candidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    candidates.push(path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  const npmCli = candidates.find((candidate) => existsSync(candidate));
  assert.ok(npmCli, 'npm-cli.js must be discoverable next to the running node');
  return { command: process.execPath, args: [npmCli, ...args] };
}
function packDirectory(packageRoot, label) {
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k6-pack-'));
  try {
    const env = {
      ...process.env,
      npm_config_pack_destination: destination,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    };
    const invocation = npmInvocation(['pack', '--json', '--ignore-scripts']);
    const result = spawnSync(invocation.command, invocation.args, { cwd: packageRoot, env, encoding: 'utf8' });
    assert.equal(result.error, undefined, 'could not start npm pack: ' + (result.error && result.error.message));
    assert.equal(result.status, 0, 'npm pack failed for ' + label + ' (status ' + result.status + '):\n' + result.stderr);
    const start = result.stdout.indexOf('[');
    assert.ok(start >= 0, 'npm pack --json produced no JSON: ' + result.stdout.slice(0, 300));
    const [info] = JSON.parse(result.stdout.slice(start));
    const tarball = readFileSync(path.join(destination, info.filename));
    const entries = new Map();
    for (const entry of parseTar(tarball)) {
      if (entry.type !== '0' && entry.type !== '\0') continue;
      assert.ok(entry.name.startsWith('package/'), 'unexpected tar entry prefix: ' + entry.name);
      entries.set(entry.name.slice('package/'.length), entry.data);
    }
    return { info, tarball, entries };
  } finally {
    rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
let packPromise;
function getPack() {
  if (!packPromise) packPromise = Promise.resolve().then(() => packDirectory(rootOf(ITEM), ITEM.name));
  return packPromise;
}

function createBareStore(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  let depth = 0;
  let savepointId = 0;
  return {
    exec(sql) { return db.exec(sql); },
    run(sql, ...params) { return { ...db.prepare(sql).run(...params) }; },
    get(sql, ...params) { const row = db.prepare(sql).get(...params); return row === undefined ? undefined : { ...row }; },
    all(sql, ...params) { return db.prepare(sql).all(...params).map((row) => ({ ...row })); },
    transaction(fn) {
      const outer = depth === 0;
      const name = 'k6_sp_' + (++savepointId);
      db.exec(outer ? 'BEGIN IMMEDIATE' : 'SAVEPOINT ' + name);
      depth += 1;
      try {
        const result = fn(this);
        db.exec(outer ? 'COMMIT' : 'RELEASE SAVEPOINT ' + name);
        return result;
      } catch (error) {
        try {
          if (outer) db.exec('ROLLBACK');
          else { db.exec('ROLLBACK TO SAVEPOINT ' + name); db.exec('RELEASE SAVEPOINT ' + name); }
        } catch { /* keep the original error */ }
        throw error;
      } finally {
        depth -= 1;
      }
    },
    close() { db.close(); },
  };
}

test('the K6 package is an MIT workspace member with exact local-only manifest, allowlist, own LICENSE and a real README', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, '0.1.0-k6.0');
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined, 'a main field would bypass the exports map');
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.dependencies, DEPENDENCIES, 'exact local-only dependencies');
  for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies',
    'bundleDependencies', 'overrides', 'workspaces']) {
    assert.equal(pkg[field], undefined, 'must not declare ' + field);
  }
  assert.ok(Array.isArray(pkg.files), 'files must be an explicit allowlist');
  assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src'], 'files allowlist');
  for (const entry of pkg.files) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'), entry);
    assert.ok(!entry.includes('*'), 'files must not use globs: ' + entry);
    assert.ok(existsSync(path.join(root, ...entry.split('/'))), 'files entry missing: ' + entry);
  }
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    assert.match(version, /^0\.1\.0-k\d+\.\d+$/, 'dependency range must be an exact local workspace version: ' + dep);
    assert.equal(workspaceVersions.get(dep), version, 'dependency pin must equal the workspace package version: ' + dep);
  }
  const srcFiles = walk(path.join(root, 'src')).map((file) => toPosix(path.relative(path.join(root, 'src'), file))).sort();
  assert.deepEqual(srcFiles, [...ITEM.src].sort(), 'src snapshot');
  assert.equal(pkg.scripts && pkg.scripts.test, 'node --test "test/*.test.js"');

  const licensePath = path.join(root, 'LICENSE');
  assert.ok(existsSync(licensePath), 'must ship its own LICENSE');
  const license = readFileSync(licensePath, 'utf8');
  assert.match(license, /^MIT License\r?\n/);
  assert.match(license, /Copyright \(c\) 2026 yhPrime/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.ok(license.length > 900, 'the full MIT text, not a stub, is expected');

  const readmePath = path.join(root, 'README.md');
  const readme = readFileSync(readmePath, 'utf8');
  assert.ok(readme.length > 1000, 'README must be a real contract document');
  assert.equal(statSync(readmePath).isFile(), true);
  for (const needle of [
    '# engram-sleep-runtime', 'K6', 'sleepRuntime', 'engram.sleep.runtime', 'status, getCursor, run',
    'sleep.runtime', 'manual, silence, session-end, scheduled, timer', 'defaultLimit', 'leaseMs', '30 min',
    'SLEEP_FEATURE_DISABLED', 'SLEEP_INVALID', 'SLEEP_BUSY', 'SLEEP_SOURCE_UNAVAILABLE', 'SLEEP_EXTRACTOR_UNAVAILABLE',
    'SLEEP_SOURCE_FAILED', 'SLEEP_EXTRACTOR_FAILED', 'SLEEP_EXTRACTOR_INVALID', 'SLEEP_LOCK_LOST', 'SLEEP_RUN_FAILED',
    'engram_sleep_cursors', 'engram_sleep_batches', 'engram_sleep_items', 'engram_sleep_dedupe', 'engram_sleep_locks',
    'indexEngine.rebuild', 'stats.index', 'trigger/sourceId', 'summed usage tokens/cost',
    'never promotes', 'candidate', 'draft', 'savepoint', 'dedupe', 'No background heartbeat',
    'trusted injected provider', 'There is no real timer', 'unknown usage fields are ignored',
    'must be a non-empty string', 'skipped before id/cursor validation', 'idempotence',
    'skill.admission', 'admitCandidate', 'engram_sleep_admission_reports', 'admissionMaxPerRun', 'admissionMaxPendingDrafts', 'per-run-cap', 'backpressure', 'admission:<decision>',
  ]) {
    assert.ok(readme.includes(needle), 'README must document: ' + needle);
  }
  assert.ok(existsSync(path.join(REPO_ROOT, 'docs', '项目章程.md')), 'the project charter must exist');
  assert.ok(readFileSync(path.join(REPO_ROOT, 'docs', '项目章程.md'), 'utf8').includes('engram-sleep-runtime'), 'the project charter must list engram-sleep-runtime');
});

test('shipped K6 sources stay inside the package with an allowlisted, dependency-declared import boundary, no network calls and no timers', () => {
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  const srcRoot = path.join(root, 'src');
  for (const rel of ITEM.src) {
    const raw = readFileSync(path.join(srcRoot, ...rel.split('/')), 'utf8');
    const code = raw.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join('\n');
    assert.doesNotMatch(code, /\brequire\s*\(/, rel + ' must not use require');
    assert.doesNotMatch(code, /\bimport\s*\(/, rel + ' must not use dynamic import');
    const builtins = new Set(); const bare = new Set(); const relative = new Set();
    let count = 0;
    for (const match of code.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      count += 1;
      const specifier = match[1];
      if (specifier.startsWith('node:')) { builtins.add(specifier); continue; }
      if (specifier.startsWith('./')) { relative.add(specifier); continue; }
      assert.ok(!specifier.startsWith('.') && !specifier.startsWith('/'), rel + ' -> ' + specifier + ' must not escape the package');
      bare.add(specifier);
    }
    const expected = IMPORTS[rel];
    assert.deepEqual([...builtins].sort(), expected.builtins, rel + ' builtin import set');
    assert.deepEqual([...bare].sort(), expected.bare, rel + ' bare import set');
    assert.deepEqual([...relative].sort(), expected.relative, rel + ' relative import set');
    if (count === 0) assert.deepEqual(expected, { builtins: [], bare: [], relative: [] }, rel + ' imports nothing');
    for (const specifier of bare) assert.ok(Object.hasOwn(pkg.dependencies, specifier), 'imports undeclared dependency ' + specifier);
    for (const specifier of relative) {
      const resolved = path.resolve(srcRoot, specifier);
      const inside = path.relative(srcRoot, resolved);
      assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside), '-> ' + specifier + ' must stay in src');
      assert.ok(existsSync(resolved), '-> ' + specifier + ' must exist');
    }
    assert.doesNotMatch(code, /\b(?:fetch|https?|XMLHttpRequest|WebSocket|child_process|eval)\b/, rel + ' must not perform network/dynamic code calls');
    assert.doesNotMatch(code, /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame|nextTick)\b/, rel + ' must not schedule timers or background work');
    assert.doesNotMatch(code, /\bexecFile\b|\bspawn\b/, rel + ' must not spawn processes');
  }
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    assert.match(dep, /^engram-/, 'dependency must be a local engram package: ' + dep);
    const depPkgPath = path.join(REPO_ROOT, 'node_modules', dep, 'package.json');
    assert.ok(existsSync(depPkgPath), 'dependency must be installed through the local workspace link: ' + dep);
    assert.equal(JSON.parse(readFileSync(depPkgPath, 'utf8')).version, version, dep + ' workspace version');
  }
});

test('public K6 export surface resolves by package name, matches by-path imports, blocks deep imports and freezes the three-method contract', async () => {
  const byName = await import(ITEM.name);
  assert.deepEqual(Object.keys(byName).sort(), EXPECTED_EXPORTS, 'export surface');
  assert.equal('default' in byName, false, 'must not grow a default export');
  const byPath = await import(pathToFileURL(path.join(rootOf(ITEM), 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(byName).sort(), Object.keys(byPath).sort());
  for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], 'export identity: ' + key);
  for (const deep of ['src/index.js', 'src/sleep-runtime.js', 'src/plugin.js', 'package.json']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import ' + deep);
  }
  assert.equal(byName.SLEEP_RUNTIME_SERVICE, 'sleepRuntime');
  assert.equal(byName.sleepRuntimePlugin.name, 'sleep-runtime');
  assert.deepEqual(byName.sleepRuntimePlugin.inject, EXPECTED_INJECT);
  assert.equal(typeof byName.sleepRuntimePlugin.apply, 'function');
  assert.equal(typeof byName.registerSleepDefinition, 'function');
  assert.equal(byName.SLEEP_SWITCHES.length, 1);
  assert.equal(byName.SLEEP_SWITCHES[0].id, 'sleep.runtime');
  assert.equal(byName.SLEEP_SWITCHES[0].owner, 'sleep-runtime');
  assert.equal(byName.SLEEP_SWITCHES[0].default, true);
  assert.deepEqual({ ...byName.SLEEP_SWITCHES[0].effect }, { frontend: 'controls.sleep.runtime', backend: 'sleep-runtime.enabled' });
  assert.ok(Object.isFrozen(byName.SLEEP_SWITCHES) && Object.isFrozen(byName.SLEEP_SWITCHES[0]) && Object.isFrozen(byName.SLEEP_SWITCHES[0].effect));
  assert.deepEqual({ ...byName.SLEEP_DEFAULTS }, { defaultLimit: 20, maxLimit: 100, leaseMs: 1800000, admissionMaxPerRun: 1, admissionMaxPendingDrafts: 20 });
  assert.deepEqual([...byName.SLEEP_TRIGGERS], ['manual', 'silence', 'session-end', 'scheduled', 'timer']);
  assert.ok(Object.isFrozen(byName.SLEEP_DEFAULTS) && Object.isFrozen(byName.SLEEP_TRIGGERS));
  assert.throws(() => { byName.SLEEP_TRIGGERS.push('extra'); }, TypeError);
  assert.equal(typeof byName.SleepRuntime, 'function');
  assert.equal(typeof byName.SleepRuntimeError, 'function');
  const sampleError = new byName.SleepRuntimeError('SLEEP_INVALID', 'msg', { a: 1 });
  assert.equal(sampleError.name, 'SleepRuntimeError');
  assert.equal(sampleError.code, 'SLEEP_INVALID');
  assert.equal(sampleError.message, 'msg');
  assert.deepEqual(sampleError.details, { a: 1 });
  assert.equal(sampleError instanceof Error, true);
  assert.equal(new byName.SleepRuntimeError('SLEEP_INVALID').details, undefined);

  const contracts = await import('engram-contracts');
  assert.deepEqual(contracts.SLEEP_RUNTIME_CONTRACT, { id: 'engram.sleep.runtime', version: '1.0.0' });
  assert.ok(Object.isFrozen(contracts.SLEEP_RUNTIME_CONTRACT));
  assert.deepEqual([...contracts.SLEEP_RUNTIME_METHODS], ['status', 'getCursor', 'run', 'skillProvenance']);
  assert.equal(contracts.SLEEP_RUNTIME_METHODS.length, 4);
  assert.ok(Object.isFrozen(contracts.SLEEP_RUNTIME_METHODS));
  assert.throws(() => { contracts.SLEEP_RUNTIME_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(contracts.K6_CONTRACTS, [contracts.SLEEP_RUNTIME_CONTRACT]);
  assert.equal(contracts.K6_CONTRACTS.length, 1);
  assert.equal(contracts.K6_CONTRACTS[0], contracts.SLEEP_RUNTIME_CONTRACT);
  assert.ok(Object.isFrozen(contracts.K6_CONTRACTS));
  assert.throws(() => { contracts.K6_CONTRACTS.push(contracts.SLEEP_RUNTIME_CONTRACT); }, TypeError);
  for (const group of [contracts.K1_CONTRACTS, contracts.K2_CONTRACTS, contracts.K3_CONTRACTS, contracts.K4_CONTRACTS, contracts.K5_CONTRACTS]) {
    assert.equal(group.includes(contracts.SLEEP_RUNTIME_CONTRACT), false);
  }
  assert.deepEqual(Object.getOwnPropertyNames(byName.SleepRuntime.prototype).sort(), ['constructor', ...contracts.SLEEP_RUNTIME_METHODS].sort());
  for (const method of contracts.SLEEP_RUNTIME_METHODS) assert.equal(typeof byName.SleepRuntime.prototype[method], 'function', 'SleepRuntime.' + method);
});

test('npm pack the K6 package: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  const { info, tarball, entries } = await getPack();
  const expected = ['LICENSE', 'README.md', 'package.json', ...ITEM.src.map((file) => 'src/' + file)].sort();
  const tarPaths = [...entries.keys()].sort();
  assert.deepEqual(tarPaths, expected, 'tarball paths');
  assert.deepEqual(info.files.map((file) => file.path).sort(), expected, '--json file list');
  for (const pathInPack of tarPaths) {
    assert.ok(!/(^|\/)(?:\.git|\.release|node_modules|_tmp|备份|backups?|test|coverage|dist|\.exp)(\/|$)/i.test(pathInPack), 'pack contains a local artifact: ' + pathInPack);
    assert.ok(!/\.(?:tgz|bak|log|orig|tmp)$/i.test(pathInPack), 'pack contains a transient file: ' + pathInPack);
    assert.ok(!pathInPack.includes('\\') && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack), pathInPack);
    const onDisk = readFileSync(path.join(root, ...pathInPack.split('/')));
    assert.ok(entries.get(pathInPack).equals(onDisk), 'packed bytes differ from working tree: ' + pathInPack);
  }
  assert.ok(tarPaths.includes('LICENSE'), 'the packed package must carry its own LICENSE');
  assert.equal(info.name, pkg.name);
  assert.equal(info.version, pkg.version);
  assert.equal(info.filename, pkg.name + '-' + pkg.version + '.tgz');
  assert.equal(info.size, tarball.length);
  assert.equal(info.shasum, sha1(tarball));
  assert.equal(info.integrity, 'sha512-' + sha512base64(tarball));
  assert.equal(info.unpackedSize, info.files.reduce((sum, file) => sum + file.size, 0));
  assert.equal(info.entryCount, expected.length);
  assert.deepEqual(info.bundled, []);
  const packedPkg = JSON.parse(entries.get('package.json').toString('utf8'));
  assert.deepEqual(packedPkg.dependencies, pkg.dependencies);
  assert.deepEqual(packedPkg.files, pkg.files);
  assert.deepEqual(packedPkg.exports, { '.': './src/index.js' });
  assert.equal(packedPkg.license, 'MIT');
  assert.equal(packedPkg.private, true);
  assert.equal(packedPkg.version, '0.1.0-k6.0');
  assert.ok(!tarPaths.some((file) => file.startsWith('test/')), 'tests must not be packed');
  assert.ok(tarPaths.every((file) => file === 'LICENSE' || file === 'README.md' || file === 'package.json' || file.startsWith('src/')), 'only allowlisted files may be packed');
});

test('extracted K6 tarball imports and completes a sleep run with only node built-ins (no dependency package installed)', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k6-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const pack = await getPack();
  const target = path.join(extracted, 'node_modules', ITEM.name);
  for (const [relative, data] of pack.entries) {
    assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
    const file = path.join(target, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-contracts')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-kernel')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-sqlite-store')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-memory-pack')), false);
  assert.equal(existsSync(path.join(target, 'node_modules')), false, 'the tarball must not bundle its own node_modules');
  const mod = await import(pathToFileURL(path.join(target, 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);

  const store = createBareStore(path.join(extracted, 'standalone.db'));
  try {
    const calls = { memory: [], experience: [], skill: [], starts: [], finishes: [] };
    let nextId = 0;
    const memoryPack = { capture(data) { calls.memory.push(data); return { id: 'mem-' + (++nextId) }; } };
    const experiencePack = { capture(data) { calls.experience.push(data); return { id: 'exp-' + (++nextId) }; } };
    const skillPack = { list() { return []; }, admitCandidate(data, context) { calls.skill.push(data); calls.skillContext = context; return { decision: 'admitted', nodeId: 'skl-' + (++nextId), policyVersion: 'skill-admission-v1', policies: { quality: 'skill-quality-v1', gate: 'skill-gate-v1', semantic: 'skill-semantic-v1', evidence: 'skill-execution-evidence-v1' } }; } };
    let enabled = true;
    const switches = { isEnabled: (id) => (id === 'sleep.runtime' ? enabled : true) };
    const governance = {
      startRun(input) { calls.starts.push(input); },
      finishRun(input) { calls.finishes.push(input); },
    };
    const source = { async listCompleted({ after }) { return after === null ? [{ id: 'b1', cursor: 'c1', completed: true }] : []; } };
    const extractor = {
      async extract(req) {
        return {
          items: [
            { kind: 'memory', data: { text: 'standalone memory ' + req.batch.id } },
            { kind: 'skill', data: { name: 'Standalone Skill', description: 'd', body: 'b' } },
          ],
          model: 'local-model', usage: { inputTokens: 3, cost: 0.5 },
        };
      },
    };
    const rt = new mod.SleepRuntime({ store, governance, switches, memoryPack, experiencePack, skillPack, source, extractor });
    assert.deepEqual(Object.keys(rt.status()).sort(), ['defaultLimit', 'enabled', 'extractorConfigured', 'leaseMs', 'lock', 'sourceConfigured', 'triggers'].sort());
    assert.equal(rt.status().sourceConfigured, true);
    assert.equal(rt.status().extractorConfigured, true);
    assert.equal(rt.status().lock.held, false);
    const out = await rt.run({ trigger: 'manual' });
    assert.equal(out.status, 'succeeded');
    assert.equal(out.cursorBefore, null);
    assert.equal(out.cursorAfter, 'c1');
    assert.deepEqual(out.items, { total: 2, created: 2, duplicates: 0, failed: 0 });
    assert.deepEqual(out.models, ['local-model']);
    assert.deepEqual(out.usage, { inputTokens: 3, cost: 0.5 });
    assert.equal(out.index, null);
    assert.equal(calls.memory.length, 1);
    assert.equal(calls.skill.length, 1);
    assert.equal(calls.experience.length, 0);
    assert.equal(rt.getCursor(), 'c1');
    assert.equal(calls.starts.length, 1);
    assert.equal(calls.starts[0].kind, 'sleep');
    assert.equal(calls.starts[0].id, out.runId);
    assert.deepEqual(calls.starts[0].cursorBefore, { sourceId: 'session', cursor: null });
    assert.equal(calls.finishes.length, 1);
    assert.equal(calls.finishes[0].status, 'succeeded');
    assert.deepEqual(calls.finishes[0].cursorAfter, { sourceId: 'session', cursor: 'c1' });
    assert.equal(calls.finishes[0].stats.trigger, 'manual');
    assert.equal(calls.finishes[0].stats.sourceId, 'session');
    assert.deepEqual(calls.finishes[0].stats.models, ['local-model']);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_sleep_batches').n, 1);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_sleep_items').n, 2);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_sleep_dedupe').n, 2);
    assert.equal(store.get('SELECT cursor FROM engram_sleep_cursors WHERE source_id = ?', 'session').cursor, 'c1');
    assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_sleep_locks').n, 0);
    const second = await rt.run({ trigger: 'manual' });
    assert.equal(second.status, 'succeeded');
    assert.equal(second.batches.length, 0);
    assert.equal(second.cursorAfter, 'c1');
    assert.equal(calls.memory.length, 1);
    enabled = false;
    await assert.rejects(() => rt.run({ trigger: 'manual' }), (error) => error.code === 'SLEEP_FEATURE_DISABLED');
    assert.equal(rt.status().enabled, false);
    assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_sleep_dedupe').n, 2);
  } finally {
    store.close();
  }
});

test('root workspaces, lockfile, node_modules links and the test glob agree for the K6 package', () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts && rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/system/*'));
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);

  const manifestFiles = [...new Set(['packages/*/package.json', 'packages/system/*/package.json', 'packages/adapters/*/package.json',
    'packages/packs/*/package.json', 'packages/ui/*/package.json'].flatMap((pattern) => globSync(pattern, { cwd: REPO_ROOT }))
    .map((file) => toPosix(file)))].sort();
  const dirs = manifestFiles.map((file) => file.split('/').slice(0, -1).join('/')).sort();
  assert.ok(dirs.includes(ITEM.dir), ITEM.dir + ' must be a workspace member');
  const workspaceNames = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    workspaceNames.set(pkg.name, pkg);
  }
  const expectedKeys = new Set(['', ...dirs, ...dirs.map((dir) => 'node_modules/' + JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8')).name)]);
  assert.deepEqual(Object.keys(lock.packages).filter((key) => !expectedKeys.has(key)), [],
    'package-lock must contain only workspace packages and their local links, no third-party entries');

  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  const locked = lock.packages[ITEM.dir];
  assert.ok(locked, 'package-lock.json is missing ' + ITEM.dir);
  assert.equal(locked.name, pkg.name);
  assert.equal(locked.version, pkg.version);
  assert.equal(locked.license, 'MIT');
  assert.deepEqual(locked.dependencies, DEPENDENCIES);
  assert.deepEqual(locked.engines, { node: '>=24' });
  assert.equal(locked.resolved, undefined, 'workspace entry must not point at a registry tarball');
  assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: ITEM.dir, link: true });
  for (const [dep, version] of Object.entries(DEPENDENCIES)) {
    const depPkg = workspaceNames.get(dep);
    assert.ok(depPkg, 'dependency must be a workspace package: ' + dep);
    assert.equal(depPkg.version, version, dep + ' must be pinned to the workspace version');
  }
  assert.equal(realpathSync(path.join(REPO_ROOT, 'node_modules', pkg.name)), realpathSync(root));
  assert.equal(realpathSync(requireFromRoot.resolve(pkg.name)), realpathSync(path.join(root, 'src', 'index.js')));
  assert.equal(existsSync(path.join(root, 'node_modules')), false, pkg.name + ' must not ship its own node_modules');

  const tests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map((file) => toPosix(file));
  assert.ok(tests.includes('packages/system/sleep-runtime/test/sleep-runtime.test.js'), 'root test glob must include the K6 baseline tests');
  assert.ok(tests.includes('packages/system/sleep-runtime/test/sleep-runtime-adversarial.test.js'), 'root test glob must include the K6 adversarial tests');
  assert.ok(tests.includes('packages/system/sleep-runtime/test/k6-package-boundary.test.js'), 'root test glob must include this boundary file');
});
