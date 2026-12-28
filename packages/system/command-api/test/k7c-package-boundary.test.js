// plan: K7c package-boundary checks for engram-command-api (packages/system/command-api). Read-only against src.
// Covers: manifest/allowlist/dependency pins, src import boundary (no Node builtins, no bare imports, no
// direct sqlite/GAM/governance access, no timers/network), exact public exports and error/plugin surfaces,
// frozen contracts (COMMAND_API_CONTRACT/METHODS, K7_CONTRACTS third entry), workspace/lockfile/node_modules
// links + root/package test globs, README agreement (actions, required fields, codes, gate wording), a real
// npm pack (exact allowlist, byte-identical files, sound metadata), and an extracted tarball that imports
// with zero dependencies and runs the catalogue/plugin by package name.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, '..');
const SRC_DIR = path.join(PKG_ROOT, 'src');
const REPO_ROOT = path.resolve(PKG_ROOT, '..', '..', '..');
const README_PATH = path.join(PKG_ROOT, 'README.md');
const CHARTER_PATH = path.join(REPO_ROOT, 'docs', '项目章程.md');
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const readPkg = () => JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const codeOnly = (text) => text.split(LF).filter((line) => !line.trim().startsWith('//')).join(LF);

const EXPECTED_DEPENDENCIES = {
  'engram-contracts': '0.1.0-k11.0',
  'engram-feature-switch-hub': '0.1.0-k3.0',
  'engram-memory-pack': '0.1.0-k11.0',
  'engram-experience-pack': '0.1.0-k4.0',
  'engram-skill-pack': '0.1.0-k4.0',
};
const DEP_DIRS = {
  'engram-contracts': 'packages/contracts',
  'engram-feature-switch-hub': 'packages/system/feature-switch-hub',
  'engram-memory-pack': 'packages/packs/memory',
  'engram-experience-pack': 'packages/packs/experience',
  'engram-skill-pack': 'packages/packs/skill',
};
const EXPECTED_SRC_FILES = ['command-api.js', 'index.js', 'plugin.js', 'skill-review-batch.js'].sort();
const EXPECTED_PACK_PATHS = ['LICENSE', 'README.md', 'package.json', 'src/command-api.js', 'src/index.js', 'src/plugin.js', 'src/skill-review-batch.js'].sort();
const EXPECTED_EXPORTS = ['CommandApi', 'CommandApiError', 'COMMAND_API_SERVICE', 'commandApiPlugin'].sort();
const EXPECTED_IMPORTS = {
  'command-api.js': ['./skill-review-batch.js'],
  'index.js': ['./command-api.js', './plugin.js'],
  'plugin.js': ['./command-api.js'],
  'skill-review-batch.js': [],
};
const BANNED_TOKENS = ['window', 'document', 'navigator', 'process', 'Buffer', 'require', 'eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'fetch', 'WebSocket', 'XMLHttpRequest', 'sqlite', 'SQLite', 'gamGraph', 'gam', 'GAM', 'writeGate', 'governance', 'child_process', 'node:sqlite', 'randomUUID'];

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
    const name = header.subarray(0, 100).toString('utf8').split(NUL)[0];
    const prefix = header.subarray(345, 500).toString('utf8').split(NUL)[0];
    const sizeText = header.subarray(124, 136).toString('latin1').split(NUL)[0].trim();
    const size = Number.parseInt(sizeText, 8);
    const type = String.fromCharCode(header[156]);
    const bodyStart = offset + 512;
    entries.push({ name: prefix ? prefix + '/' + name : name, type, size, data: tar.subarray(bodyStart, bodyStart + size) });
    offset = bodyStart + Math.ceil(size / 512) * 512;
  }
  return entries;
}
function npmInvocation(args) {
  const candidates = [];
  if (process.env.npm_execpath && /\.m?js$/i.test(process.env.npm_execpath)) candidates.push(process.env.npm_execpath);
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

let packCache = null;
function getPack() { if (!packCache) packCache = packDirectory(); return packCache; }
function packDirectory() {
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k7c-pack-'));
  try {
    const env = { ...process.env, npm_config_update_notifier: 'false', npm_config_fund: 'false', npm_config_audit: 'false' };
    const invocation = npmInvocation(['pack', '--json', '--ignore-scripts', '--pack-destination', destination]);
    const result = spawnSync(invocation.command, invocation.args, { cwd: PKG_ROOT, env, encoding: 'utf8' });
    assert.equal(result.error, undefined, 'could not start npm pack: ' + (result.error && result.error.message));
    assert.equal(result.status, 0, 'npm pack failed: ' + result.stderr);
    const start = result.stdout.indexOf('[');
    assert.ok(start >= 0, 'npm pack --json produced no JSON: ' + result.stdout.slice(0, 300));
    const [info] = JSON.parse(result.stdout.slice(start));
    assert.ok(info, 'npm pack --json returned no entries');
    const tarball = readFileSync(path.join(destination, info.filename));
    const entries = new Map();
    for (const entry of parseTar(tarball)) {
      if (entry.type !== '0' && entry.type !== NUL) continue;
      assert.ok(entry.name.startsWith('package/'), 'unexpected tar entry prefix: ' + entry.name);
      entries.set(entry.name.slice('package/'.length), entry.data);
    }
    return { info, tarball, entries, destination };
  } finally {
    rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

test('manifest and source import boundary: exact local-only pins/allowlist, no Node builtins, no direct sqlite/GAM/governance, no timers or network in src', () => {
  const pkg = readPkg();
  assert.equal(pkg.name, 'engram-command-api');
  assert.equal(pkg.version, '0.1.0-k11.0');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.description, 'UI write-command API for Engram v5');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' }, 'only the root export is exposed');
  assert.deepEqual(pkg.files, ['src', 'README.md', 'LICENSE']);
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.dependencies, EXPECTED_DEPENDENCIES);
  for (const key of ['main', 'module', 'types', 'typings', 'imports', 'bin', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces', 'publishConfig']) {
    assert.equal(pkg[key], undefined, 'manifest must not declare ' + key);
  }
  for (const [dep, pin] of Object.entries(EXPECTED_DEPENDENCIES)) {
    assert.match(dep, /^engram-/);
    const depPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...DEP_DIRS[dep].split('/'), 'package.json'), 'utf8'));
    assert.equal(depPkg.name, dep);
    assert.equal(depPkg.version, pin, dep + ' pin must equal the workspace version');
  }
  for (const forbidden of ['engram-sqlite-store', 'engram-gam-graph', 'engram-governance', 'engram-write-gate', 'engram-view-api', 'engram-ui-shell', 'engram-kernel']) {
    assert.equal(pkg.dependencies[forbidden], undefined, 'command-api must not depend on ' + forbidden);
  }
  assert.ok(existsSync(README_PATH), 'README exists');
  assert.ok(existsSync(path.join(PKG_ROOT, 'LICENSE')), 'LICENSE exists');
  assert.ok(readFileSync(path.join(PKG_ROOT, 'LICENSE'), 'utf8').includes('MIT License'), 'LICENSE is MIT');
  assert.ok(existsSync(CHARTER_PATH), 'the project charter exists');
  assert.ok(readFileSync(CHARTER_PATH, 'utf8').includes('engram-command-api'), 'the project charter lists engram-command-api');
  assert.ok(readFileSync(README_PATH, 'utf8').startsWith('# engram-command-api'));

  const srcFiles = walk(SRC_DIR).map((file) => toPosix(path.relative(SRC_DIR, file))).sort();
  assert.deepEqual(srcFiles, EXPECTED_SRC_FILES, 'src has only the four source files');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'the package must not ship its own node_modules');
  const tests = globSync('test/*.test.js', { cwd: PKG_ROOT }).map(toPosix).sort();
  for (const required of ['test/command-api.test.js', 'test/command-api-adversarial.test.js', 'test/k7c-package-boundary.test.js']) assert.ok(tests.includes(required), 'package test glob includes ' + required);
  assert.equal(existsSync(path.join(PKG_ROOT, 'test', 'command-api.test.js')), true);

  for (const file of srcFiles) {
    const source = readFileSync(path.join(SRC_DIR, file), 'utf8');
    const code = codeOnly(source);
    if (file === 'command-api.js') assert.ok(code.length > 2000, file + ' is a real implementation');
    else assert.ok(code.length > 0, file + ' has code');
    assert.equal(code.includes(LF), true, file + ' retains code beyond comments');
    const specifiers = [...code.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1]);
    const dynamic = [...code.matchAll(/\bimport\s*\(\s*'([^']+)'/g)].map((m) => m[1]);
    assert.deepEqual(dynamic, [], file + ' uses no dynamic import');
    assert.deepEqual(specifiers.sort(), [...EXPECTED_IMPORTS[file]].sort(), file + ' imports exactly the expected local modules');
    for (const spec of specifiers) {
      assert.ok(spec.startsWith('./'), file + ' import ' + spec + ' must be local');
      assert.ok(existsSync(path.join(SRC_DIR, spec.slice(2))), file + ' import target exists: ' + spec);
      assert.ok(path.resolve(SRC_DIR, spec).startsWith(SRC_DIR + path.sep), file + ' import stays inside src');
    }
    assert.equal(code.includes('node:'), false, file + ' must not reference node: builtins');
    assert.equal(code.includes("require("), false, file + ' must not use require()');
    assert.equal(code.includes('import('), false, file + ' must not use dynamic import()');
    assert.equal(/\bfrom\s+'[^.]/.test(code), false, file + ' must not use a bare or builtin import');
    const tokens = new Set(code.split(/[^A-Za-z0-9_$]+/));
    for (const banned of BANNED_TOKENS) assert.equal(tokens.has(banned), false, file + ' must not reference ' + banned);
    for (const bannedText of ['node:sqlite', 'sqliteStore', 'gamGraph', 'engram-sqlite-store', 'engram-gam-graph', 'node:fs', 'node:crypto', 'http://', 'https://']) {
      assert.equal(code.includes(bannedText), false, file + ' must not reference ' + bannedText);
    }
  }
  assert.equal(EXPECTED_IMPORTS['command-api.js'].length, 1, 'command-api imports only the local batch orchestrator');
  assert.equal(EXPECTED_IMPORTS['skill-review-batch.js'].length, 0, 'the batch orchestrator has no imports at all (no fs/network/node builtins)');
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), Object.keys(EXPECTED_DEPENDENCIES).sort());
});

test('public exports, prototype surface and contracts agree: COMMAND_API_CONTRACT/METHODS exported and frozen, K7_CONTRACTS has the third command contract', async () => {
  const mod = await import('engram-command-api');
  const byPath = await import(pathToFileURL(path.join(SRC_DIR, 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);
  assert.equal('default' in mod, false);
  for (const name of EXPECTED_EXPORTS) assert.equal(mod[name], byPath[name], 'package root and src/index.js share ' + name);
  assert.equal(typeof mod.CommandApi, 'function');
  assert.equal(typeof mod.CommandApiError, 'function');
  assert.equal(typeof mod.commandApiPlugin, 'object');
  assert.equal(mod.COMMAND_API_SERVICE, 'commandApi');

  const contracts = await import('engram-contracts');
  const contractsByPath = await import(pathToFileURL(path.join(REPO_ROOT, 'packages', 'contracts', 'src', 'index.js')).href);
  assert.equal(contracts.COMMAND_API_CONTRACT, contractsByPath.COMMAND_API_CONTRACT);
  assert.equal(Object.hasOwn(contracts, 'COMMAND_API_CONTRACT'), true, 'contracts exports COMMAND_API_CONTRACT');
  assert.equal(Object.hasOwn(contracts, 'COMMAND_API_METHODS'), true, 'contracts exports COMMAND_API_METHODS');
  assert.deepEqual(contracts.COMMAND_API_CONTRACT, { id: 'engram.command.api', version: '1.0.0' });
  assert.equal(Object.isFrozen(contracts.COMMAND_API_CONTRACT), true);
  assert.deepEqual([...contracts.COMMAND_API_METHODS], ['listActions', 'execute']);
  assert.equal(contracts.COMMAND_API_METHODS.length, 2);
  assert.equal(Object.isFrozen(contracts.COMMAND_API_METHODS), true);
  assert.throws(() => { contracts.COMMAND_API_METHODS.push('extra'); }, TypeError);
  assert.equal(contracts.K7_CONTRACTS.length, 3, 'K7_CONTRACTS now has three entries');
  assert.equal(contracts.K7_CONTRACTS[0], contracts.VIEW_API_CONTRACT);
  assert.equal(contracts.K7_CONTRACTS[1], contracts.UI_SHELL_CONTRACT);
  assert.equal(contracts.K7_CONTRACTS[2], contracts.COMMAND_API_CONTRACT);
  assert.equal(contracts.K7_CONTRACTS.includes(contracts.COMMAND_API_CONTRACT), true);
  assert.equal(Object.isFrozen(contracts.K7_CONTRACTS), true);
  assert.throws(() => { contracts.K7_CONTRACTS.push(contracts.VIEW_API_CONTRACT); }, TypeError);
  for (const group of ['K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS', 'K5_CONTRACTS', 'K6_CONTRACTS']) {
    assert.equal(contracts[group].includes(contracts.COMMAND_API_CONTRACT), false, group + ' must not include the K7c contract');
  }
  assert.deepEqual(Object.getOwnPropertyNames(mod.CommandApi.prototype).sort(), ['constructor', ...contracts.COMMAND_API_METHODS].sort(), 'CommandApi.prototype has exactly the two contract methods');
  for (const method of contracts.COMMAND_API_METHODS) assert.equal(typeof mod.CommandApi.prototype[method], 'function', 'CommandApi.' + method);

  // CommandApiError inherits Error and keeps code/name/details
  const error = new mod.CommandApiError('COMMAND_INVALID', 'bad command', { action: 'x' });
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'CommandApiError');
  assert.equal(error.code, 'COMMAND_INVALID');
  assert.equal(error.message, 'bad command');
  assert.deepEqual(error.details, { action: 'x' });
  assert.equal(Object.getPrototypeOf(mod.CommandApiError), Error);

  // plugin declaration matches README/service and is a real callable plugin object
  assert.equal(mod.commandApiPlugin.name, 'command-api');
  assert.deepEqual([...mod.commandApiPlugin.inject], ['memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'featureSwitches']);
  assert.equal(typeof mod.commandApiPlugin.apply, 'function');

  // only the root subpath is exported: deep imports are blocked
  for (const deep of ['src/command-api.js', 'src/index.js', 'src/plugin.js', 'src/skill-review-batch.js', 'package.json', 'test/command-api-adversarial.test.js', 'test/k7c-package-boundary.test.js']) {
    await assert.rejects(() => import('engram-command-api/' + deep), (err) => err && err.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import blocked: ' + deep);
  }
});

test('workspace wiring (lockfile, node_modules link, require.resolve, test globs) and README/implementation agreement', async () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/system/*'));
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);
  assert.deepEqual(lock.packages['packages/system/command-api'], {
    name: 'engram-command-api', version: '0.1.0-k11.0', license: 'MIT',
    dependencies: EXPECTED_DEPENDENCIES, engines: { node: '>=24' },
  });
  assert.deepEqual(lock.packages['node_modules/engram-command-api'], { resolved: 'packages/system/command-api', link: true });
  const linked = path.join(REPO_ROOT, 'node_modules', 'engram-command-api');
  assert.ok(existsSync(linked), 'node_modules link exists');
  assert.equal(realpathSync(linked), realpathSync(PKG_ROOT), 'node_modules link points at the package');
  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  assert.equal(realpathSync(requireFromRoot.resolve('engram-command-api')), realpathSync(path.join(SRC_DIR, 'index.js')), 'require.resolve maps to src/index.js');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'no nested node_modules');
  const rootTests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map(toPosix);
  for (const required of ['packages/system/command-api/test/command-api.test.js', 'packages/system/command-api/test/command-api-adversarial.test.js', 'packages/system/command-api/test/k7c-package-boundary.test.js']) {
    assert.ok(rootTests.includes(required), 'root test glob includes ' + required);
  }

  const readme = readFileSync(README_PATH, 'utf8');
  const mod = await import('engram-command-api');
  const noop = () => {};
  const pack = (...methods) => Object.fromEntries(methods.map((method) => [method, noop]));
  const switches = { setEnabled: noop, clearOverride: noop, get() { const e = new Error('unknown'); e.code = 'SWITCH_UNKNOWN'; throw e; }, isEnabled: () => true };
  const api = new mod.CommandApi({ memoryPack: pack('promote', 'approveBatch', 'reject', 'retire'), experiencePack: pack('verify', 'activate', 'retire', 'weaken', 'supersede', 'addSource', 'attachEvidence', 'recordOutcome'), skillPack: pack('draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise', 'get', 'reviseTags'), rulePack: pack('capture', 'activate', 'retire'), switches });
  const actions = api.listActions();
  assert.equal(actions.length, 25);
  for (const needle of [
    '# engram-command-api', '## Service', '## Actions (25)', '## UI feature gate order', '## Boundaries',
    '`commandApiPlugin` → service `commandApi`', 'injects `memoryPack, experiencePack, skillPack, rulePack, featureSwitches`',
    'Contract `engram.command.api`, 2 methods: `listActions, execute`',
    '`COMMAND_UNKNOWN`, `COMMAND_INVALID`, `COMMAND_FEATURE_DISABLED`',
    'fresh frozen descriptors', 'Map lookup, prototype names rejected; non-string/missing → COMMAND_UNKNOWN',
    'Controls actions are strict', 'type errors and extra fields are COMMAND_INVALID', 'unknown switch ids still surface hub `SWITCH_UNKNOWN`',
    'For the 21 domain actions, other fields are handed to the domain pack validator',
    'Returns the domain pack result unchanged; controls return the refreshed switch descriptor',
    'details include action and switchId', 'no domain call is made',
    'If those UI switches are not registered (pure domain/test usage), the command passes through',
    're-enable through the host/feature hub directly',
    'No command audit row is written beyond the reviews/transitions/feedback already recorded by the domain packs',
    'No SQLite migration. No UI or DSH dependency. No timers/network.',
  ]) assert.ok(readme.includes(needle), 'README must state: ' + needle);
  assert.ok(readme.includes('does not reimplement review, evidence, lifecycle or switch rules'));
  assert.ok(readme.includes('never touches SQLite or GAM directly'));
  assert.ok(readme.includes('skill.reviewBatch'));
  assert.ok(readme.includes('COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED'));
  assert.ok(readme.includes('partial'));
  for (const d of actions) {
    assert.ok(readme.includes(d.action), 'README lists action ' + d.action);
    assert.ok(readme.includes('`' + d.uiSwitch + '`'), 'README documents the uiSwitch ' + d.uiSwitch);
    assert.ok(readme.includes(d.group), 'README mentions the group ' + d.group);
  }
  for (const group of ['inbox', 'skill-manager', 'controls']) assert.ok(readme.includes('`' + 'ui.' + group + '`'), 'README maps ' + group + ' to its ui switch');
  // the parenthesised required-field lists in README agree with the frozen descriptors
  let parsed = 0;
  for (const d of actions) {
    const escaped = d.action.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = readme.match(new RegExp('`' + escaped + '`\\s*\\(([^)]*)\\)'));
    if (!match) continue;
    parsed += 1;
    const tokens = match[1].split(',').map((segment) => segment.trim().split(/\s+/)[0]).filter(Boolean);
    const fields = [];
    for (const token of tokens) { if (token === 'plus') break; fields.push(token); }
    assert.ok(fields.length > 0 && fields.length <= d.required.length, 'README lists fields for ' + d.action);
    assert.deepEqual(fields, d.required.slice(0, fields.length), 'README required fields for ' + d.action + ' agree with listActions()');
  }
  assert.equal(parsed, 20, 'README explicitly documents required fields for twenty actions; the rest inherit the group wording');
  // every action without an explicit README field list still matches a descriptor whose required fields are the group default
  for (const d of actions) {
    if (d.action === 'experience.activate' || d.action === 'experience.retire') assert.deepEqual(d.required, ['nodeId', 'expectedRevision']);
    if (['skill.deprecate', 'skill.retire', 'skill.restore'].includes(d.action)) assert.deepEqual(d.required, ['nodeId', 'expectedRevision']);
  }
});

test('real npm pack: exact allowlist tarball with bytes identical to the working tree, sound metadata, tests never packed', async () => {
  const pkg = readPkg();
  const { info, tarball, entries } = await getPack();
  const tarPaths = [...entries.keys()].sort();
  assert.deepEqual(tarPaths, EXPECTED_PACK_PATHS, 'tarball allowlist');
  assert.deepEqual(info.files.map((file) => file.path).sort(), EXPECTED_PACK_PATHS, 'npm pack --json file list');
  assert.equal(info.name, pkg.name);
  assert.equal(info.version, pkg.version);
  assert.equal(info.filename, pkg.name + '-' + pkg.version + '.tgz');
  assert.equal(info.size, tarball.length);
  assert.equal(info.shasum, sha1(tarball));
  assert.equal(info.integrity, 'sha512-' + sha512base64(tarball));
  assert.equal(info.unpackedSize, info.files.reduce((sum, file) => sum + file.size, 0));
  assert.equal(info.entryCount, EXPECTED_PACK_PATHS.length);
  assert.deepEqual(info.bundled, []);
  assert.equal(tarPaths.some((p) => p.startsWith('test/')), false, 'tests are never packed');
  assert.equal(tarPaths.some((p) => /adversarial|boundary|\.test\./.test(p)), false);
  assert.equal(tarPaths.some((p) => /^(_tmp|\.git|\.release|node_modules|docs|coverage)/.test(p)), false, 'no local artifacts packed');
  for (const pathInPack of tarPaths) {
    assert.ok(!pathInPack.includes('\\') && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack), 'safe tar path ' + pathInPack);
    const onDisk = readFileSync(path.join(PKG_ROOT, ...pathInPack.split('/')));
    assert.ok(entries.get(pathInPack).equals(onDisk), 'packed bytes differ from the working tree: ' + pathInPack);
  }
  const packedPkg = JSON.parse(entries.get('package.json').toString('utf8'));
  assert.deepEqual(packedPkg.exports, pkg.exports);
  assert.deepEqual(packedPkg.files, pkg.files);
  assert.deepEqual(packedPkg.dependencies, pkg.dependencies);
  assert.deepEqual(packedPkg.scripts, pkg.scripts, 'packed metadata keeps scripts unchanged');
  assert.deepEqual(packedPkg.engines, pkg.engines);
  assert.equal(packedPkg.name, 'engram-command-api');
  assert.equal(packedPkg.version, '0.1.0-k11.0');
  assert.equal(packedPkg.license, 'MIT');
  assert.equal(entries.get('src/command-api.js').includes('export class CommandApi'), true);
  assert.equal(entries.get('src/index.js').includes('CommandApiError'), true);
  assert.equal(entries.get('src/plugin.js').includes('commandApiPlugin'), true);
  assert.ok(entries.get('README.md').includes('## Actions (25)'));
  assert.equal(entries.get('src/skill-review-batch.js').includes('export function runSkillReviewBatch'), true);
  assert.ok(entries.get('LICENSE').includes('MIT License'));
});

test('extracted tarball imports by package name with zero installed dependencies and runs the 22-action catalogue, delegation and plugin apply', async (t) => {
  const { entries } = await getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k7c-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const target = path.join(extracted, 'node_modules', 'engram-command-api');
  for (const [relative, data] of entries) {
    assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
    const file = path.join(target, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  assert.equal(existsSync(path.join(target, 'node_modules')), false, 'tarball bundles no node_modules');
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-contracts')), false, 'no dependency installed yet');
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-memory-pack')), false, 'no domain pack installed yet');
  const isolated = await import(pathToFileURL(path.join(target, 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(isolated).sort(), EXPECTED_EXPORTS);
  const calls = [];
  const pack = (prefix, methods) => Object.fromEntries(methods.map((method) => [method, (input) => { calls.push([prefix + '.' + method, input]); return { token: prefix + '.' + method }; }]));
  const hubCalls = [];
  const hub = {
    get() { const e = new Error('unknown'); e.code = 'SWITCH_UNKNOWN'; throw e; },
    isEnabled: () => true,
    setEnabled(id, value) { hubCalls.push(['setEnabled', id, value]); return { id, enabled: value }; },
    clearOverride(id) { hubCalls.push(['clearOverride', id]); return { id, enabled: true, override: null }; },
  };
  const api = new isolated.CommandApi({
    memoryPack: pack('memory', ['promote', 'approveBatch', 'reject', 'retire']),
    experiencePack: pack('experience', ['verify', 'activate', 'retire', 'weaken', 'supersede', 'addSource', 'attachEvidence', 'recordOutcome']),
    skillPack: pack('skill', ['draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise', 'get', 'reviseTags']),
    rulePack: pack('rule', ['capture', 'activate', 'retire']),
    switches: hub,
  });
  assert.equal(api.listActions().length, 25);
  assert.deepEqual(api.execute('memory.retire', { nodeId: 'n-1', expectedRevision: 1 }), { token: 'memory.retire' });
  assert.deepEqual(calls.at(-1), ['memory.retire', { nodeId: 'n-1', expectedRevision: 1 }]);
  assert.deepEqual(api.execute('controls.setEnabled', { id: 'memory.capture', enabled: false }), { id: 'memory.capture', enabled: false });
  assert.deepEqual(hubCalls.at(-1), ['setEnabled', 'memory.capture', false]);
  const provided = [];
  isolated.commandApiPlugin.apply({ memoryPack: pack('memory', ['promote', 'approveBatch', 'reject', 'retire']), experiencePack: pack('experience', ['verify', 'activate', 'retire', 'weaken', 'supersede', 'addSource', 'attachEvidence', 'recordOutcome']), skillPack: pack('skill', ['draft', 'importDraft', 'activate', 'deprecate', 'retire', 'restore', 'revise', 'get', 'reviseTags']), rulePack: pack('rule', ['capture', 'activate', 'retire']), featureSwitches: hub, provide(name, value) { provided.push([name, value]); } });
  assert.equal(provided.length, 1, 'the extracted plugin provides one service');
  assert.equal(provided[0][0], 'commandApi');
  assert.ok(provided[0][1] instanceof isolated.CommandApi);
  assert.equal(provided[0][1].listActions().length, 25);
  // import by package name from the extracted tree in a fresh child process (zero dependencies installed)
  writeFileSync(path.join(extracted, 'smoke.mjs'), [
    "import { CommandApi, CommandApiError, commandApiPlugin, COMMAND_API_SERVICE } from 'engram-command-api';",
    "const api = new CommandApi({ memoryPack: { promote() {}, approveBatch() {}, reject() {}, retire() { return 'retired'; } }, experiencePack: { verify() {}, activate() {}, retire() {}, weaken() {}, supersede() {}, addSource() {}, attachEvidence() {}, recordOutcome() {} }, skillPack: { draft() {}, importDraft() {}, activate() {}, deprecate() {}, retire() {}, restore() {}, revise() {}, get() {}, reviseTags() {} }, rulePack: { capture() { return {}; }, activate() { return 'activated'; }, retire() { return 'retired'; } }, switches: { setEnabled() {}, clearOverride() {}, get() { const e = new Error('unknown'); e.code = 'SWITCH_UNKNOWN'; throw e; }, isEnabled() { return true; } } });",
    "process.stdout.write([api.listActions().length, api.execute('memory.retire', { nodeId: 'n', expectedRevision: 1 }), COMMAND_API_SERVICE, typeof CommandApiError, commandApiPlugin.name].join(' '));",
  ].join(LF));
  const smoke = spawnSync(process.execPath, ['smoke.mjs'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(smoke.error, undefined);
  assert.equal(smoke.status, 0, 'extracted package import failed: ' + smoke.stderr);
  assert.equal(smoke.stdout.trim(), '25 retired commandApi function command-api');
});
