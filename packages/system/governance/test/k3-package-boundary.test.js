// plan: package-boundary checks for the two K3 packages: manifests/LICENSE/files allowlists,
// local-only dependency closure, exported surface, import boundary, real npm pack contents and
// metadata, extracted-tarball smoke with the local contracts dependency, root workspace/lockfile
// wiring, migration ledger and root README. The two documentation-gap tests are [REGRESSION]
// checks after the K3 docs were updated (src is not modified by this file).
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
import { SqliteStore } from '../../sqlite-store/src/index.js';
import { GamGraph } from '../../gam-graph/src/index.js';
import { FeatureSwitchManifest } from '../../../engram-kernel/src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const K3 = [
  { dir: 'packages/system/feature-switch-hub', name: 'engram-feature-switch-hub', version: '0.1.0-k3.0', src: ['hub.js', 'index.js', 'plugin.js'] },
  { dir: 'packages/system/governance', name: 'engram-governance', version: '0.1.0-k11.0', src: ['governance.js', 'index.js', 'plugin.js'] },
];
const DEPENDENCIES = { 'engram-contracts': '0.1.0-k11.0', 'engram-sqlite-store': '0.1.0-k1.0' };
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k3-pack-'));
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
const packCache = new Map();
function getPack(item) {
  if (!packCache.has(item.name)) packCache.set(item.name, Promise.resolve().then(() => packDirectory(rootOf(item), item.name)));
  return packCache.get(item.name);
}
const CONTRACTS = { name: 'engram-contracts', dir: 'packages/contracts' };
function getContractsPack() {
  if (!packCache.has(CONTRACTS.name)) packCache.set(CONTRACTS.name, Promise.resolve().then(() => packDirectory(path.join(REPO_ROOT, ...CONTRACTS.dir.split('/')), CONTRACTS.name)));
  return packCache.get(CONTRACTS.name);
}

test('the two K3 packages are MIT workspace members with exact local-only manifests, allowlists and own LICENSE', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  for (const item of K3) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    assert.equal(pkg.name, item.name);
    assert.equal(pkg.version, item.version);
    assert.equal(pkg.private, true);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'module');
    assert.deepEqual(pkg.exports, { '.': './src/index.js' });
    assert.equal(pkg.main, undefined, 'a main field would bypass the exports map');
    assert.deepEqual(pkg.engines, { node: '>=24' });
    assert.deepEqual(pkg.dependencies, DEPENDENCIES, item.name + ' must declare only the two local dependencies');
    for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies',
      'bundleDependencies', 'overrides', 'workspaces']) {
      assert.equal(pkg[field], undefined, item.name + ' must not declare ' + field);
    }
    assert.ok(Array.isArray(pkg.files), item.name + ' files must be an explicit allowlist');
    assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src'], item.name + ' files allowlist');
    for (const entry of pkg.files) {
      assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'), entry);
      assert.ok(!entry.includes('*'), 'files must not use globs: ' + entry);
      assert.ok(existsSync(path.join(root, ...entry.split('/'))), item.name + ' files entry missing: ' + entry);
    }
    for (const [dep, version] of Object.entries(pkg.dependencies)) {
      assert.match(version, /^0\.1\.0-k\d+\.\d+$/, 'dependency range must be an exact local workspace version: ' + dep);
      assert.equal(workspaceVersions.get(dep), version, 'dependency pin must equal the workspace package version: ' + dep);
    }
    const srcFiles = walk(path.join(root, 'src')).map((file) => toPosix(path.relative(path.join(root, 'src'), file))).sort();
    assert.deepEqual(srcFiles, item.src, item.name + ' src snapshot');

    const licensePath = path.join(root, 'LICENSE');
    assert.ok(existsSync(licensePath), item.name + ' must ship its own LICENSE');
    const license = readFileSync(licensePath, 'utf8');
    assert.match(license, /^MIT License\r?\n/);
    assert.match(license, /Copyright \(c\) 2026 yhPrime/);
    assert.match(license, /Permission is hereby granted, free of charge/);
    assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
    assert.ok(license.length > 900, 'the full MIT text, not a stub, is expected');
    const readmePath = path.join(root, 'README.md');
    const readme = readFileSync(readmePath, 'utf8');
    assert.ok(readme.length > 500, item.name + ' README must be real');
    assert.match(readme, /K3/);
    assert.equal(pkg.scripts && pkg.scripts.test, 'node --test "test/*.test.js"');
    assert.ok(statSync(readmePath).isFile());
  }
});

test('shipped K3 sources stay inside the package with an allowlisted import boundary', () => {
  const expected = {
    'engram-feature-switch-hub': { builtins: [], bare: [], relative: ['./hub.js', './plugin.js'] },
    'engram-governance': { builtins: ['node:crypto'], bare: ['engram-contracts'], relative: ['./governance.js', './plugin.js'] },
  };
  for (const item of K3) {
    const srcRoot = path.join(rootOf(item), 'src');
    const builtins = new Set(); const bare = new Set(); const relative = new Set();
    let count = 0;
    for (const rel of item.src) {
      const raw = readFileSync(path.join(srcRoot, ...rel.split('/')), 'utf8');
      const code = raw.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join('\n');
      assert.doesNotMatch(code, /\brequire\s*\(/, rel + ' must not use require');
      assert.doesNotMatch(code, /\bimport\s*\(/, rel + ' must not use dynamic import');
      for (const match of code.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
        count += 1;
        const specifier = match[1];
        if (specifier.startsWith('node:')) { builtins.add(specifier); continue; }
        if (specifier.startsWith('./')) { relative.add(specifier); continue; }
        assert.ok(!specifier.startsWith('.') && !specifier.startsWith('/'), rel + ' -> ' + specifier + ' must not escape the package');
        bare.add(specifier);
      }
    }
    assert.ok(count > 0, item.name + ' must actually import something');
    assert.deepEqual([...builtins].sort(), expected[item.name].builtins, item.name + ' builtin import set');
    assert.deepEqual([...bare].sort(), expected[item.name].bare, item.name + ' bare import set');
    assert.deepEqual([...relative].sort(), expected[item.name].relative, item.name + ' relative import set');
    for (const specifier of relative) {
      const resolved = path.resolve(srcRoot, specifier);
      const inside = path.relative(srcRoot, resolved);
      assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside), item.name + ' -> ' + specifier + ' must stay in src');
      assert.ok(existsSync(resolved), item.name + ' -> ' + specifier + ' must exist');
    }
  }
});

test('public K3 export surfaces resolve by package name, match by-path imports and block deep imports', async () => {
  const expected = {
    'engram-feature-switch-hub': ['FEATURE_SWITCH_HUB_SERVICE', 'FEATURE_SWITCH_MIGRATION', 'FeatureSwitchError', 'FeatureSwitchHub', 'featureSwitchHubPlugin'],
  'engram-governance': ['GOVERNANCE_MIGRATION', 'GOVERNANCE_SERVICE', 'GOVERNANCE_SWITCHES', 'GovernanceError', 'GovernanceStore', 'governancePlugin'],
  };
  const modules = {};
  for (const item of K3) {
    const byName = await import(item.name);
    modules[item.name] = byName;
    assert.deepEqual(Object.keys(byName).sort(), [...expected[item.name]].sort(), item.name + ' export surface');
    assert.equal('default' in byName, false, item.name + ' must not grow a default export');
    const byPath = await import(pathToFileURL(path.join(rootOf(item), 'src', 'index.js')).href);
    assert.deepEqual(Object.keys(byName).sort(), Object.keys(byPath).sort());
    for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], item.name + ' export identity: ' + key);
    for (const deep of ['src/index.js', 'src/' + item.src[0], 'package.json']) {
      await assert.rejects(() => import(item.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', item.name + ' deep import ' + deep);
    }
  }
  const hub = modules['engram-feature-switch-hub'];
  const gov = modules['engram-governance'];
  assert.equal(hub.FEATURE_SWITCH_HUB_SERVICE, 'featureSwitches');
  assert.equal(hub.featureSwitchHubPlugin.name, 'feature-switch-hub');
  assert.deepEqual(hub.featureSwitchHubPlugin.inject, ['kernel', 'sqliteStore']);
  assert.equal(hub.FEATURE_SWITCH_MIGRATION.version, 3);
  assert.equal(hub.FEATURE_SWITCH_MIGRATION.name, 'feature-switch-v0');
  assert.equal(gov.GOVERNANCE_SERVICE, 'governance');
  assert.equal(gov.governancePlugin.name, 'governance');
  assert.deepEqual(gov.governancePlugin.inject, ['sqliteStore', 'gamGraph']);
  assert.equal(gov.GOVERNANCE_MIGRATION.version, 4);
  assert.equal(gov.GOVERNANCE_MIGRATION.name, 'governance-v0');

  const contracts = await import('engram-contracts');
  assert.deepEqual(contracts.FEATURE_SWITCH_HUB_CONTRACT, { id: 'engram.feature-switches', version: '1.0.0' });
  assert.deepEqual(contracts.GOVERNANCE_CONTRACT, { id: 'engram.governance', version: '1.0.0' });
  assert.deepEqual(contracts.K3_CONTRACTS, [contracts.FEATURE_SWITCH_HUB_CONTRACT, contracts.GOVERNANCE_CONTRACT]);
  assert.ok(Object.isFrozen(contracts.K3_CONTRACTS));
  assert.equal(contracts.K3_CONTRACTS.length, 2);
  for (const method of contracts.FEATURE_SWITCH_HUB_METHODS) assert.equal(typeof hub.FeatureSwitchHub.prototype[method], 'function', 'hub.' + method);
  for (const method of contracts.GOVERNANCE_METHODS) assert.equal(typeof gov.GovernanceStore.prototype[method], 'function', 'gov.' + method);
});

test('npm pack each K3 package: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
  for (const item of K3) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    const { info, tarball, entries } = await getPack(item);
    const expected = ['LICENSE', 'README.md', 'package.json', ...item.src.map((file) => 'src/' + file)].sort();
    const tarPaths = [...entries.keys()].sort();
    assert.deepEqual(tarPaths, expected, item.name + ' tarball paths');
    assert.deepEqual(info.files.map((file) => file.path).sort(), expected, item.name + ' --json file list');
    for (const pathInPack of tarPaths) {
      assert.ok(!/(^|\/)(?:\.git|\.release|node_modules|_tmp|备份|backups?|test|coverage|dist|\.exp)(\/|$)/i.test(pathInPack), item.name + ' pack contains a local artifact: ' + pathInPack);
      assert.ok(!/\.(?:tgz|bak|log|orig|tmp)$/i.test(pathInPack), item.name + ' pack contains a transient file: ' + pathInPack);
      assert.ok(!pathInPack.includes('\\') && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack), pathInPack);
      const onDisk = readFileSync(path.join(root, ...pathInPack.split('/')));
      assert.ok(entries.get(pathInPack).equals(onDisk), item.name + ' packed bytes differ from working tree: ' + pathInPack);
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
    assert.ok(!tarPaths.some((file) => file.startsWith('test/')), item.name + ' tests must not be packed');
  }
});

test('extracted K3 tarballs run a real governance and switch cycle with only the local contracts package available', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k3-extract-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'engram-k3-extract-db-'));
  const store = new SqliteStore({ dataRoot });
  t.after(() => {
    try { store.close(); } catch { /* already closed */ }
    rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const writeEntries = (target, entries) => {
    for (const [relative, data] of entries) {
      assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
      const file = path.join(target, ...relative.split('/'));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, data);
    }
  };
  const contractsPack = await getContractsPack();
  writeEntries(path.join(extracted, 'node_modules', 'engram-contracts'), contractsPack.entries);
  for (const item of K3) {
    const { entries } = await getPack(item);
    writeEntries(path.join(extracted, 'node_modules', item.name), entries);
  }
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-sqlite-store')), false, 'the extracted tree must not need sqlite-store at import time');
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-gam-graph')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-kernel')), false);
  const extractedRoot = path.join(extracted, 'node_modules');
  const govMod = await import(pathToFileURL(path.join(extractedRoot, 'engram-governance', 'src', 'index.js')).href);
  const hubMod = await import(pathToFileURL(path.join(extractedRoot, 'engram-feature-switch-hub', 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(govMod).sort(), ['GOVERNANCE_MIGRATION', 'GOVERNANCE_SERVICE', 'GOVERNANCE_SWITCHES', 'GovernanceError', 'GovernanceStore', 'governancePlugin']);
  assert.deepEqual(Object.keys(hubMod).sort(), ['FEATURE_SWITCH_HUB_SERVICE', 'FEATURE_SWITCH_MIGRATION', 'FeatureSwitchError', 'FeatureSwitchHub', 'featureSwitchHubPlugin']);

  const graph = new GamGraph(store);
  graph.ensureSchema();
  store.migrate([hubMod.FEATURE_SWITCH_MIGRATION, govMod.GOVERNANCE_MIGRATION]);
  const node = graph.createNode({ typeId: 'test.item', schemaVersion: 1, state: 'candidate', data: { text: 'packed' } });
  const gov = new govMod.GovernanceStore(store);
  const blob = { algorithm: 'sha256', digest: 'c'.repeat(64), size: 7 };
  const source = gov.addSource({ kind: 'manual', uri: 'packed://source', contentRef: blob, metadata: { from: 'tarball' } });
  assert.deepEqual(source.contentRef, blob);
  const evidence = gov.addEvidence({ nodeId: node.id, sourceId: source.id, excerpt: 'packed quote' });
  assert.equal(evidence.independenceKey, source.id);
  assert.equal(gov.recordReview({ nodeId: node.id, decision: 'approve', reviewer: 'packed' }).decision, 'approve');
  assert.equal(gov.recordFeedback({ nodeId: node.id, outcome: 'helped' }).outcome, 'helped');
  const run = gov.startRun({ kind: 'packed', cursorBefore: { seq: 1 } });
  const finished = gov.finishRun({ id: run.id, status: 'succeeded', cursorAfter: { seq: 2 }, stats: { n: 1 } });
  assert.equal(finished.status, 'succeeded');
  assert.deepEqual(finished.cursorAfter, { seq: 2 });
  assert.deepEqual(gov.listEvidence({ nodeId: node.id }).map((item) => item.id), [evidence.id]);

  const manifest = new FeatureSwitchManifest();
  const hub = new hubMod.FeatureSwitchHub({ store, manifest });
  hub.register({ id: 'base.feature', title: 'Base', owner: 'packed', default: false, effect: { frontend: 'controls.base', backend: 'base.guard' } });
  hub.register({ id: 'child.feature', title: 'Child', owner: 'packed', default: true, dependsOn: ['base.feature'], effect: { frontend: 'controls.child', backend: 'child.guard' } });
  assert.equal(hub.isEnabled('child.feature'), false);
  hub.setEnabled('base.feature', true);
  assert.equal(hub.isEnabled('child.feature'), true);
  assert.deepEqual(hub.snapshot().map((item) => item.id), ['base.feature', 'child.feature']);
  assert.deepEqual(store.all('SELECT version, name FROM schema_migrations ORDER BY version'), [
    { version: 1, name: 'gam-core-v0' }, { version: 3, name: 'feature-switch-v0' }, { version: 4, name: 'governance-v0' },
  ]);
});

test('root workspaces, lockfile, node_modules links and the test glob agree for both K3 packages', () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts && rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);

  const manifestFiles = [...new Set(['packages/*/package.json', 'packages/system/*/package.json', 'packages/adapters/*/package.json',
    'packages/packs/*/package.json', 'packages/ui/*/package.json'].flatMap((pattern) => globSync(pattern, { cwd: REPO_ROOT }))
    .map((file) => toPosix(file)))].sort();
  const dirs = manifestFiles.map((file) => file.split('/').slice(0, -1).join('/')).sort();
  const workspaceNames = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    workspaceNames.set(pkg.name, pkg);
  }
  const expectedKeys = new Set(['', ...dirs, ...dirs.map((dir) => 'node_modules/' + JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8')).name)]);
  assert.deepEqual(Object.keys(lock.packages).filter((key) => !expectedKeys.has(key)), [],
    'package-lock must contain only workspace packages and their local links, no third-party entries');
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    const locked = lock.packages[dir];
    assert.ok(locked, 'package-lock.json is missing ' + dir);
    if (locked.name !== undefined) assert.equal(locked.name, pkg.name);
    assert.equal(locked.version, pkg.version);
    assert.equal(locked.license, pkg.license);
    assert.deepEqual(locked.dependencies ?? {}, pkg.dependencies ?? {}, 'lockfile dependencies drift for ' + dir);
    assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: dir, link: true });
  }

  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  const tests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map((file) => toPosix(file));
  for (const item of K3) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    const locked = lock.packages[item.dir];
    assert.ok(locked, 'package-lock.json is missing ' + item.dir);
    assert.equal(locked.name, pkg.name);
    assert.equal(locked.version, item.version);
    assert.equal(locked.license, 'MIT');
    assert.deepEqual(locked.dependencies, DEPENDENCIES);
    assert.deepEqual(locked.engines, { node: '>=24' });
    assert.equal(locked.resolved, undefined, 'workspace entry must not point at a registry tarball');
    assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: item.dir, link: true });
    assert.equal(realpathSync(requireFromRoot.resolve(pkg.name)), realpathSync(path.join(root, 'src', 'index.js')));
    assert.equal(realpathSync(path.join(REPO_ROOT, 'node_modules', pkg.name)), realpathSync(root));
    for (const [dep, version] of Object.entries(DEPENDENCIES)) {
      const depPkg = workspaceNames.get(dep);
      assert.ok(depPkg, 'dependency must be a workspace package: ' + dep);
      assert.equal(depPkg.version, version, dep + ' must be pinned to the workspace version');
    }
    assert.ok(tests.includes(item.dir + '/test/' + (item.name === 'engram-feature-switch-hub' ? 'feature-switch-hub-adversarial.test.js' : 'governance-adversarial.test.js')),
      'root test glob must include the adversarial tests of ' + item.name);
  }
  assert.ok(tests.includes('packages/system/governance/test/k3-package-boundary.test.js'), 'root test glob must include this boundary file');
  for (const item of K3) {
    assert.equal(existsSync(path.join(rootOf(item), 'node_modules')), false, item.name + ' must not ship its own node_modules');
  }
});

// Regression: K3 migrations v3 (feature-switch-v0, feature-switch-hub) and v4 (governance-v0, governance)
// were absent from the ledger when first reported; the ledger now records both.
test('[REGRESSION] the global migration ledger records v3 feature-switch-v0 and v4 governance-v0', () => {
  const ledger = readFileSync(path.join(REPO_ROOT, 'docs', 'architecture', 'migration-ledger.md'), 'utf8');
  assert.match(ledger, /^\|\s*3\s*\|\s*feature-switch-v0\s*\|\s*feature-switch-hub\s*\|/m, 'v3 must be recorded in the migration ledger');
  assert.match(ledger, /^\|\s*4\s*\|\s*governance-v0\s*\|\s*governance\s*\|/m, 'v4 must be recorded in the migration ledger');
});

// Product-facing root README: document the four knowledge-pack responsibilities, not internal stages.
test('[REGRESSION] the root README names the four knowledge packs and their product roles', () => {
  const readme = readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('规则包'), 'root README must describe the Rule Pack role');
  assert.ok(readme.includes('记忆包'), 'root README must describe the Memory Pack role');
  assert.ok(readme.includes('经验包') && readme.includes('技能包'), 'root README must describe the Experience Pack and Skill Pack roles');
});
