// plan: K5b package-boundary checks for engram-disclosure-gate:
// manifest/LICENSE/README/files allowlist, local-only dependency closure, export surface,
// per-file import boundary, frozen K5 contracts (6 methods; K5_CONTRACTS = [embedding, index,
// disclosure]), real npm pack contents/metadata, extracted-tarball standalone smoke, root
// workspace / lockfile / node_modules links and root test glob. No src is modified by this file.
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const ITEM = { dir: 'packages/system/disclosure-gate', name: 'engram-disclosure-gate', src: ['card-renderer.js', 'context-budget.js', 'disclosure-gate.js', 'index.js', 'lesson-usage-ledger.js', 'plugin.js', 'query-planner.js', 'relevance-calibration.js', 'relevance-selection.js', 'rule-injection-ledger.js', 'rule-recall-runtime.js', 'trial-policy.js'] };
const DEPENDENCIES = {
  'engram-content-fs': '0.1.0-k1.0',
  'engram-contracts': '0.1.0-k11.0',
  'engram-feature-switch-hub': '0.1.0-k3.0',
  'engram-gam-graph': '0.1.0-k2.0',
  'engram-governance': '0.1.0-k11.0',
  'engram-index-engine': '0.1.0-k11.0',
};
const EXPECTED_EXPORTS = [
  'DISCLOSURE_DEFAULTS', 'DISCLOSURE_GATE_SERVICE', 'DISCLOSURE_SUPPORTED_TYPES', 'DISCLOSURE_SWITCHES',
  'DisclosureGate', 'DisclosureGateError',
  'RULE_INJECTION_LEDGER_DEFAULTS', 'RULE_RECALL_DEFAULTS', 'RULE_RECALL_POLICY_VERSION', 'RULE_RECALL_REASONS', 'RuleInjectionLedger',
  'disclosureGatePlugin', 'registerDisclosureDefinition', 'ruleRecallEligible', 'scanRuleWitnesses', 'selectReinjections',
  'EXPERIENCE_TRIAL_POLICY_VERSION', 'EXPERIENCE_TRIAL_DEFAULTS', 'EXPERIENCE_TRIAL_CAPS', 'EXPERIENCE_TRIAL_NOTICE', 'normalizeExperienceTrialOptions', 'experienceTrialEligibility',
].sort();
const IMPORTS = {
  'card-renderer.js': { builtins: ['node:crypto'], bare: [], relative: [] },
  'context-budget.js': { builtins: [], bare: [], relative: [] },
  'disclosure-gate.js': { builtins: ['node:crypto', 'node:fs', 'node:path'], bare: ['engram-contracts'], relative: ['./card-renderer.js', './context-budget.js', './query-planner.js', './relevance-calibration.js', './relevance-selection.js','./rule-injection-ledger.js','./rule-recall-runtime.js','./trial-policy.js'] },
  'index.js': { builtins: [], bare: [], relative: ['./disclosure-gate.js', './plugin.js', './rule-injection-ledger.js', './rule-recall-runtime.js', './trial-policy.js'] },
  'lesson-usage-ledger.js': { builtins: ['node:crypto', 'node:fs', 'node:path'], bare: ['engram-contracts'], relative: [] },
  'plugin.js': { builtins: [], bare: [], relative: ['./disclosure-gate.js', './lesson-usage-ledger.js'] },
  'query-planner.js': { builtins: [], bare: [], relative: ['./relevance-selection.js'] },
  'relevance-calibration.js': { builtins: [], bare: [], relative: [] },
  'relevance-selection.js': { builtins: [], bare: [], relative: ['./card-renderer.js'] },
  'rule-injection-ledger.js': { builtins: [], bare: ['engram-contracts'], relative: ['./rule-recall-runtime.js'] },
  'rule-recall-runtime.js': { builtins: [], bare: ['engram-contracts'], relative: [] },
  'trial-policy.js': { builtins: [], bare: [], relative: [] },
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k5b-pack-'));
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

test('the K5b package is an MIT workspace member with exact local-only manifest, allowlist, own LICENSE and a real README', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, '0.1.0-k11.0');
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
    '# engram-disclosure-gate', 'T0', 'T1', 'T2', 'T3', 'disclosureGate', 'retrieval.disclosure',
    'status, propose, open, find, read, feedback',
    'TTL 5 min, T1 max 3 refs, T1 max 600 characters, T3 max 4000 Unicode code points',
    'DISCLOSURE_FEATURE_DISABLED', 'DISCLOSURE_REF_INVALID', 'DISCLOSURE_REF_EXPIRED', 'DISCLOSURE_REF_REVOKED',
    'DISCLOSURE_SECTION_UNKNOWN', 'DISCLOSURE_BUDGET_EXCEEDED', 'DISCLOSURE_CONTENT_CHANGED',
    'DISCLOSURE_INVALID', 't3MaxChars', 't1MaxRefs', 't1MaxChars', 'ttlMs', 'fenced', 'never executed',
    'every T2/T3 access', 'no automatic prompt injection', 'persistent session directory', 'accumulated prompt list',
  ]) {
    assert.ok(readme.includes(needle), 'README must document: ' + needle);
  }
  assert.ok(existsSync(path.join(REPO_ROOT, 'docs', '项目章程.md')), 'the project charter must exist');
  assert.ok(readFileSync(path.join(REPO_ROOT, 'docs', '项目章程.md'), 'utf8').includes('engram-disclosure-gate'), 'the project charter must list engram-disclosure-gate');
});

test('shipped K5b sources stay inside the package with an allowlisted, dependency-declared import boundary and no network calls', () => {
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
  }
  // Every declared dependency is a local workspace package with the pinned version (no third-party closure).
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    assert.match(dep, /^engram-/, 'dependency must be a local engram package: ' + dep);
    const depPkgPath = path.join(REPO_ROOT, 'node_modules', dep, 'package.json');
    assert.ok(existsSync(depPkgPath), 'dependency must be installed through the local workspace link: ' + dep);
    assert.equal(JSON.parse(readFileSync(depPkgPath, 'utf8')).version, version, dep + ' workspace version');
  }
});

test('public K5b export surface resolves by package name, matches by-path imports, blocks deep imports and freezes the six-method contract', async () => {
  const byName = await import(ITEM.name);
  assert.deepEqual(Object.keys(byName).sort(), EXPECTED_EXPORTS, 'export surface');
  assert.equal('default' in byName, false, 'must not grow a default export');
  const byPath = await import(pathToFileURL(path.join(rootOf(ITEM), 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(byName).sort(), Object.keys(byPath).sort());
  for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], 'export identity: ' + key);
  for (const deep of ['src/index.js', 'src/disclosure-gate.js', 'src/plugin.js', 'package.json']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import ' + deep);
  }
  assert.equal(byName.DISCLOSURE_GATE_SERVICE, 'disclosureGate');
  assert.equal(byName.disclosureGatePlugin.name, 'disclosure-gate');
  assert.deepEqual(byName.disclosureGatePlugin.inject, ['featureSwitches', 'gamGraph', 'indexEngine', 'governance', 'contentFs', 'sqliteStore']);
  assert.equal(typeof byName.disclosureGatePlugin.apply, 'function');
  assert.equal(typeof byName.registerDisclosureDefinition, 'function');
  assert.equal(byName.DISCLOSURE_SWITCHES.length, 2);
  assert.equal(byName.DISCLOSURE_SWITCHES[0].id, 'retrieval.disclosure');
  assert.equal(byName.DISCLOSURE_SWITCHES[0].owner, 'disclosure-gate');
  assert.equal(byName.DISCLOSURE_SWITCHES[0].default, true);
  assert.deepEqual({ ...byName.DISCLOSURE_SWITCHES[0].effect }, { frontend: 'controls.retrieval.disclosure', backend: 'disclosure-gate.enabled' });
  assert.equal(byName.DISCLOSURE_SWITCHES[1].id, 'diagnostics.injection');
  assert.equal(byName.DISCLOSURE_SWITCHES[1].title, '注入链路诊断日志');
  assert.equal(byName.DISCLOSURE_SWITCHES[1].default, false);
  assert.deepEqual({ ...byName.DISCLOSURE_DEFAULTS }, { ttlMs: 300000, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });
  assert.deepEqual([...byName.DISCLOSURE_SUPPORTED_TYPES], ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive']);
  assert.ok(Object.isFrozen(byName.DISCLOSURE_DEFAULTS) && Object.isFrozen(byName.DISCLOSURE_SUPPORTED_TYPES));
  assert.ok(Object.isFrozen(byName.DISCLOSURE_SWITCHES) && byName.DISCLOSURE_SWITCHES.every((entry) => Object.isFrozen(entry) && Object.isFrozen(entry.effect)));

  const contracts = await import('engram-contracts');
  assert.deepEqual(contracts.DISCLOSURE_GATE_CONTRACT, { id: 'engram.disclosure', version: '1.0.0' });
  assert.ok(Object.isFrozen(contracts.DISCLOSURE_GATE_CONTRACT));
  assert.deepEqual([...contracts.DISCLOSURE_GATE_METHODS], ['status', 'propose', 'open', 'find', 'read', 'feedback']);
  assert.equal(contracts.DISCLOSURE_GATE_METHODS.length, 6);
  assert.ok(Object.isFrozen(contracts.DISCLOSURE_GATE_METHODS));
  assert.throws(() => { contracts.DISCLOSURE_GATE_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(contracts.K5_CONTRACTS.map((entry) => entry.id), ['engram.embedding.local', 'engram.index', 'engram.disclosure']);
  assert.equal(contracts.K5_CONTRACTS.length, 3);
  assert.equal(contracts.K5_CONTRACTS[0], contracts.EMBEDDING_LOCAL_CONTRACT);
  assert.equal(contracts.K5_CONTRACTS[1], contracts.INDEX_ENGINE_CONTRACT);
  assert.equal(contracts.K5_CONTRACTS[2], contracts.DISCLOSURE_GATE_CONTRACT);
  assert.ok(Object.isFrozen(contracts.K5_CONTRACTS));
  assert.throws(() => { contracts.K5_CONTRACTS.push(contracts.DISCLOSURE_GATE_CONTRACT); }, TypeError);
  for (const group of [contracts.K1_CONTRACTS, contracts.K2_CONTRACTS, contracts.K3_CONTRACTS, contracts.K4_CONTRACTS]) {
    assert.equal(group.includes(contracts.DISCLOSURE_GATE_CONTRACT), false);
    assert.equal(group.includes(contracts.EMBEDDING_LOCAL_CONTRACT), false);
    assert.equal(group.includes(contracts.INDEX_ENGINE_CONTRACT), false);
  }
  assert.deepEqual(Object.getOwnPropertyNames(byName.DisclosureGate.prototype).sort(), ['constructor', ...contracts.DISCLOSURE_GATE_METHODS].sort());
  for (const method of contracts.DISCLOSURE_GATE_METHODS) assert.equal(typeof byName.DisclosureGate.prototype[method], 'function', 'DisclosureGate.' + method);
});

test('npm pack the K5b package: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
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
  assert.equal(packedPkg.version, '0.1.0-k11.0');
  assert.ok(!tarPaths.some((file) => file.startsWith('test/')), 'tests must not be packed');
  assert.ok(tarPaths.every((file) => file === 'LICENSE' || file === 'README.md' || file === 'package.json' || file.startsWith('src/')), 'only allowlisted files may be packed');
});

test('extracted K5b tarball imports and runs a T0-T3 cycle with no other package installed', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k5b-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const pack = await getPack();
  const target = path.join(extracted, 'node_modules', ITEM.name);
  for (const [relative, data] of pack.entries) {
    assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
    const file = path.join(target, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  await import('node:fs').then(({cpSync}) => cpSync(path.join(REPO_ROOT,'packages','contracts'), path.join(extracted,'node_modules','engram-contracts'), {recursive:true}));
  assert.ok(existsSync(path.join(extracted, 'node_modules', 'engram-contracts')));
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-kernel')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-index-engine')), false);
  assert.equal(existsSync(path.join(target, 'node_modules')), false, 'the tarball must not bundle its own node_modules');
  const mod = await import(pathToFileURL(path.join(target, 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);

  let enabled = true;
  let candidates = [];
  const nodes = new Map();
  const feedback = [];
  const switches = { isEnabled: (id) => (id === 'retrieval.disclosure' ? enabled : true) };
  const gate = new mod.DisclosureGate({
    switches,
    graph: { getNode: (id) => nodes.get(id), listNodes: () => [...nodes.values()] },
    index: { search: () => ({ status: 'ok', candidates }) },
    governance: { recordFeedback: (input) => { feedback.push(input); return { ...input }; } },
    contentFs: { dataRoot: extracted }, now: () => 5000, secret: 'pack-smoke', ttlMs: 500,
  });
  assert.deepEqual({ ...gate.status() }, { enabled: true, ttlMs: 500, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });
  const empty = gate.propose('nothing');
  assert.equal(empty.tier, 0); assert.equal(empty.injected, false); assert.equal(empty.status, 'empty');
  assert.deepEqual(empty.messages, []); assert.deepEqual(empty.refs, []);
  enabled = false;
  assert.throws(() => gate.propose('nothing'), (error) => error instanceof mod.DisclosureGateError && error.code === 'DISCLOSURE_FEATURE_DISABLED');
  assert.equal(gate.status().enabled, false);
  enabled = true;

  const node = { id: 'node-1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', revision: 1, data: { text: 'packagememorybody', theme: 'pk' } };
  nodes.set(node.id, node);
  candidates = [{ nodeId: node.id, score: 1, reason: 'fixture' }];
  const t1 = gate.propose('packagememorybody');
  assert.equal(t1.tier, 1); assert.equal(t1.injected, true); assert.equal(t1.refs.length, 1);
  assert.equal(t1.messages.length, 1); assert.equal(t1.messages[0].role, 'user'); assert.equal(t1.messages[0].channel, 'source');
  assert.equal(t1.messages[0].content.includes('packagememorybody'), false);
  const opened = gate.open({ ref: t1.refs[0] });
  assert.equal(opened.tier, 2);
  assert.deepEqual(opened.metadata, { kind: 'memory', theme: 'pk', count: 1, title: 'packagememorybody', summary: 'packagememorybody' });
  const body = gate.read({ ref: t1.refs[0], full: true });
  assert.equal(body.tier, 3); assert.equal(body.content, 'packagememorybody'); assert.deepEqual(body.sections, ['body']);
  const fb = gate.feedback({ ref: t1.refs[0], outcome: 'helped' });
  assert.equal(fb.outcome, 'helped'); assert.equal(fb.nodeId, node.id);
  assert.equal(feedback.length, 1);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);
});

test('root workspaces, lockfile, node_modules links and the test glob agree for the K5b package', () => {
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
  assert.ok(tests.includes('packages/system/disclosure-gate/test/disclosure-gate.test.js'), 'root test glob must include the K5b baseline tests');
  assert.ok(tests.includes('packages/system/disclosure-gate/test/disclosure-gate-adversarial.test.js'), 'root test glob must include the K5b adversarial tests');
  assert.ok(tests.includes('packages/system/disclosure-gate/test/k5b-package-boundary.test.js'), 'root test glob must include this boundary file');
});
