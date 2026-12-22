// plan: K8b package-boundary checks for engram-client-adapter (packages/adapters/client-adapter). Read-only against src.
// Covers: manifest/allowlist/dependency pins, src import boundary (local relative modules + the one declared
// engram-ui-shell runtime import; no DSH/React/browser/DOM, no Node builtins, no timers/network/cache/theme tokens),
// exact public exports, frozen K8 contracts with the client contract as the current second item, prototype,
// plugin/service wiring, workspace/lockfile/node_modules/test globs, README/plan keywords and signatures,
// a real npm pack (exact allowlist, byte-identical files, sound metadata), and an extracted tarball that imports
// and runs the adapter core by package name once only its declared runtime import closure is present.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const PLAN_PATH = path.join(REPO_ROOT, 'docs', 'plans', '2026-12-23-k8b-client-adapter.md');
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const readPkg = () => JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const codeOnly = (text) => text.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join(LF);

const ITEM = { dir: 'packages/adapters/client-adapter', name: 'engram-client-adapter', version: '0.1.0-k8.0' };
const EXPECTED_DEPENDENCIES = {
  'engram-command-api': '0.1.0-k7.0',
  'engram-contracts': '0.1.0-k1.0',
  'engram-ui-shell': '0.1.0-k7.0',
};
const DEP_DIRS = {
  'engram-command-api': 'packages/system/command-api',
  'engram-contracts': 'packages/contracts',
  'engram-ui-shell': 'packages/ui/ui-shell',
};
const EXPECTED_SRC_FILES = ['client-adapter.js', 'index.js', 'plugin.js'].sort();
const EXPECTED_PACK_PATHS = ['LICENSE', 'README.md', 'package.json', 'src/client-adapter.js', 'src/index.js', 'src/plugin.js'].sort();
const EXPECTED_EXPORTS = ['CLIENT_ADAPTER_SERVICE', 'ClientAdapter', 'ClientAdapterError', 'clientAdapterPlugin'].sort();
const EXPECTED_IMPORTS = {
  'client-adapter.js': ['engram-ui-shell'],
  'index.js': ['./client-adapter.js', './plugin.js'],
  'plugin.js': ['./client-adapter.js'],
};
const EXPECTED_METHODS = ['listContributions', 'getView', 'executeCommand', 'renderLocalPage'];
const EXPECTED_SIGNATURES = {
  listContributions: 'listContributions()',
  getView: 'getView(name,options={})',
  executeCommand: 'executeCommand(action,input={})',
  renderLocalPage: 'renderLocalPage({active?,options?})',
};
const EXPECTED_TEST_FILES = ['test/client-adapter-adversarial.test.js', 'test/client-adapter.test.js', 'test/k8b-package-boundary.test.js'];
const FORBIDDEN_DEPENDENCIES = ['engram-server-adapter', 'engram-sqlite-store', 'engram-gam-graph', 'engram-governance', 'engram-write-gate', 'engram-kernel', 'engram-view-api', 'engram-disclosure-gate', 'engram-sleep-runtime', 'engram-memory-pack', 'engram-experience-pack', 'engram-skill-pack', 'engram-index-engine', 'engram-embedding-local', 'engram-content-fs', 'engram-feature-switch-hub', 'engram-schema-registry'];
const BANNED_TOKENS = new Set(['DSH', 'dsh', 'React', 'react', 'window', 'document', 'navigator', 'localStorage', 'sessionStorage', 'XMLHttpRequest', 'fetch', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'nextTick', 'process', 'Buffer', 'require', 'eval', 'Function', 'cache', 'Cache', 'Map', 'WeakMap', 'Set', 'memo', 'i18n', 'locale', 'theme', 'slot', 'slots', 'dataset', 'globalThis', '__dirname', '__filename', 'HTMLElement', 'createElement', 'innerHTML']);
const BANNED_TEXT = ['node:', 'engram-server-adapter', 'engram-kernel', 'engram-sqlite-store', 'engram-gam-graph', 'engram-governance', 'engram-write-gate', 'engram-view-api', 'engram-command-api', 'engram-contracts', 'engram-feature-switch-hub', 'engram-memory-pack', 'engram-experience-pack', 'engram-skill-pack', 'engram-index-engine', 'engram-embedding-local', '@deepseek', 'dsh-engram', 'node:fs', 'http://', 'https://', 'localStorage', 'document.', 'window.'];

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

let packCache = null;
function getPack() {
  if (!packCache) packCache = packDirectory();
  return packCache;
}
function packDirectory() {
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k8b-pack-'));
  try {
    const env = {
      ...process.env,
      npm_config_pack_destination: destination,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    };
    const invocation = npmInvocation(['pack', '--json', '--ignore-scripts']);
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
    return { info, tarball, entries };
  } finally {
    rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

test('manifest and source import boundary: exact local-only pins, allowlist, relative/declared imports, no DSH/React/browser/DOM/timers/cache/theme tokens', async () => {
  const pkg = readPkg();
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, ITEM.version);
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.description, 'Host-facing Client Adapter core for Engram v5 workbenches');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' }, 'only the root export is exposed');
  assert.deepEqual(pkg.files, ['src', 'README.md', 'LICENSE']);
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.dependencies, EXPECTED_DEPENDENCIES);
  for (const key of ['main', 'module', 'types', 'typings', 'imports', 'bin', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces', 'publishConfig']) {
    assert.equal(pkg[key], undefined, 'manifest must not declare ' + key);
  }
  for (const forbidden of FORBIDDEN_DEPENDENCIES) assert.equal(pkg.dependencies[forbidden], undefined, 'client-adapter must not depend on ' + forbidden);
  for (const [dep, pin] of Object.entries(EXPECTED_DEPENDENCIES)) {
    assert.match(dep, /^engram-/, 'dependency must be a local engram package: ' + dep);
    assert.match(pin, /^0\.1\.0-k\d+\.\d+$/, 'dependency range must be an exact local workspace version: ' + dep);
    const depPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...DEP_DIRS[dep].split('/'), 'package.json'), 'utf8'));
    assert.equal(depPkg.name, dep);
    assert.equal(depPkg.version, pin, dep + ' pin must equal the workspace version');
  }
  for (const entry of pkg.files) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'), entry);
    assert.ok(!entry.includes('*'), 'files must not use globs: ' + entry);
    assert.ok(existsSync(path.join(PKG_ROOT, ...entry.split('/'))), 'files entry exists: ' + entry);
  }
  assert.ok(existsSync(path.join(PKG_ROOT, 'LICENSE')), 'LICENSE exists');
  const license = readFileSync(path.join(PKG_ROOT, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License\r?\n/);
  assert.match(license, /Copyright \(c\) 2026 yhPrime/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  assert.match(license, /THE SOFTWARE IS PROVIDED "AS IS"/);
  assert.ok(license.length > 900, 'the full MIT text, not a stub, is expected');
  assert.ok(existsSync(README_PATH), 'README exists');
  assert.ok(existsSync(PLAN_PATH), 'the K8b plan exists');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'the package must not ship its own node_modules');

  const srcFiles = walk(SRC_DIR).map((file) => toPosix(path.relative(SRC_DIR, file))).sort();
  assert.deepEqual(srcFiles, EXPECTED_SRC_FILES, 'src snapshot');
  const tests = globSync('test/*.test.js', { cwd: PKG_ROOT }).map(toPosix).sort();
  for (const required of EXPECTED_TEST_FILES) assert.ok(tests.includes(required), 'package test glob includes ' + required);

  for (const file of srcFiles) {
    const raw = readFileSync(path.join(SRC_DIR, file), 'utf8');
    const code = codeOnly(raw);
    assert.ok(code.length > 0, file + ' has code beyond comments');
    if (file === 'client-adapter.js') assert.ok(code.length > 900, file + ' is a real implementation');
    assert.equal(code.includes('import('), false, file + ' must not use dynamic import');
    assert.equal(code.includes('require('), false, file + ' must not use require');
    const specifiers = [...code.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
    assert.deepEqual(specifiers.slice().sort(), [...EXPECTED_IMPORTS[file]].sort(), file + ' imports exactly the expected modules');
    for (const spec of specifiers) {
      if (spec.startsWith('./')) {
        assert.ok(!spec.includes('\\'), file + ' local import ' + spec + ' must use forward slashes');
        const resolved = path.resolve(SRC_DIR, spec);
        assert.ok(resolved.startsWith(SRC_DIR + path.sep), file + ' import ' + spec + ' must stay inside src');
        assert.ok(existsSync(resolved), file + ' import target exists: ' + spec);
      } else {
        assert.equal(file === 'client-adapter.js' && spec === 'engram-ui-shell', true, file + ' may only bare-import the declared engram-ui-shell renderer, got ' + spec);
        assert.equal(Object.hasOwn(EXPECTED_DEPENDENCIES, spec), true, file + ' bare import must be a declared dependency: ' + spec);
      }
    }
    assert.equal(code.includes('node:'), false, file + ' must not reference node: builtins');
    assert.equal(/\bfrom\s*['"][^.]/.test(code) && file !== 'client-adapter.js', false, file + ' must not use an undeclared bare or builtin from-import');
    assert.equal(/\bimport\s*['"][^.]/.test(code), false, file + ' must not use a bare or builtin side-effect import');
    const tokens = new Set(code.split(/[^A-Za-z0-9_$]+/));
    for (const banned of BANNED_TOKENS) assert.equal(tokens.has(banned), false, file + ' must not reference ' + banned);
    for (const bannedText of BANNED_TEXT) assert.equal(code.includes(bannedText), false, file + ' must not contain ' + bannedText);
  }
  // the only runtime import of the core is the declared ui-shell renderer; commandApi is injected, never imported
  assert.deepEqual(EXPECTED_IMPORTS['client-adapter.js'], ['engram-ui-shell']);
  const uiShell = await import('engram-ui-shell');
  assert.equal(typeof uiShell.renderLocalPage, 'function', 'declared runtime import exposes renderLocalPage');
});

test('public exports, prototype and contracts agree; clientAdapterPlugin is the only plugin surface and wires one service', async () => {
  const mod = await import(ITEM.name);
  const modByPath = await import(pathToFileURL(path.join(SRC_DIR, 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);
  assert.equal('default' in mod, false);
  for (const name of EXPECTED_EXPORTS) assert.equal(mod[name], modByPath[name], 'package root and src/index.js share ' + name);
  for (const deep of ['src/index.js', 'src/client-adapter.js', 'src/plugin.js', 'package.json', 'README.md', 'test/client-adapter-adversarial.test.js', 'test/k8b-package-boundary.test.js']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import blocked: ' + deep);
  }

  const contracts = await import('engram-contracts');
  const contractsByPath = await import(pathToFileURL(path.join(REPO_ROOT, 'packages', 'contracts', 'src', 'index.js')).href);
  assert.equal(Object.hasOwn(contracts, 'CLIENT_ADAPTER_CONTRACT'), true, 'contracts exports CLIENT_ADAPTER_CONTRACT');
  assert.equal(Object.hasOwn(contracts, 'CLIENT_ADAPTER_METHODS'), true, 'contracts exports CLIENT_ADAPTER_METHODS');
  assert.deepEqual(contracts.CLIENT_ADAPTER_CONTRACT, { id: 'engram.client.adapter', version: '1.0.0' });
  assert.equal(Object.isFrozen(contracts.CLIENT_ADAPTER_CONTRACT), true);
  assert.deepEqual([...contracts.CLIENT_ADAPTER_METHODS], EXPECTED_METHODS);
  assert.equal(contracts.CLIENT_ADAPTER_METHODS.length, 4);
  assert.equal(Object.isFrozen(contracts.CLIENT_ADAPTER_METHODS), true);
  assert.throws(() => { contracts.CLIENT_ADAPTER_METHODS.push('extra'); }, TypeError);
  assert.equal(contracts.K8_CONTRACTS.length, 2);
  assert.equal(contracts.K8_CONTRACTS[0], contracts.SERVER_ADAPTER_CONTRACT);
  assert.equal(contracts.K8_CONTRACTS[1], contracts.CLIENT_ADAPTER_CONTRACT, 'the current second K8 contract is the client adapter contract');
  assert.deepEqual(contracts.K8_CONTRACTS, [contracts.SERVER_ADAPTER_CONTRACT, contracts.CLIENT_ADAPTER_CONTRACT]);
  assert.equal(Object.isFrozen(contracts.K8_CONTRACTS), true);
  assert.equal(contractsByPath.K8_CONTRACTS, contracts.K8_CONTRACTS);
  assert.equal(contractsByPath.CLIENT_ADAPTER_CONTRACT, contracts.CLIENT_ADAPTER_CONTRACT);
  assert.equal(contractsByPath.CLIENT_ADAPTER_METHODS, contracts.CLIENT_ADAPTER_METHODS);
  assert.throws(() => { contracts.K8_CONTRACTS.push(contracts.CLIENT_ADAPTER_CONTRACT); }, TypeError);
  for (const group of ['K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS', 'K5_CONTRACTS', 'K6_CONTRACTS', 'K7_CONTRACTS']) {
    assert.equal(contracts[group].includes(contracts.CLIENT_ADAPTER_CONTRACT), false, group + ' must not include the K8 client contract');
  }

  assert.deepEqual(Object.getOwnPropertyNames(mod.ClientAdapter.prototype).sort(), ['constructor', ...EXPECTED_METHODS].sort(), 'ClientAdapter.prototype has exactly the 4 contract methods');
  assert.deepEqual(Object.getOwnPropertySymbols(mod.ClientAdapter.prototype), []);
  for (const method of EXPECTED_METHODS) assert.equal(typeof mod.ClientAdapter.prototype[method], 'function', 'ClientAdapter.' + method);
  assert.equal(typeof mod.ClientAdapter, 'function');
  assert.equal(typeof mod.ClientAdapterError, 'function');
  assert.equal(Object.getPrototypeOf(mod.ClientAdapterError), Error);
  assert.equal(mod.CLIENT_ADAPTER_SERVICE, 'clientAdapter');

  const error = new mod.ClientAdapterError('CLIENT_INVALID', 'bad', { a: 1 });
  assert.ok(error instanceof Error && error instanceof mod.ClientAdapterError);
  assert.equal(error.name, 'ClientAdapterError');
  assert.equal(error.code, 'CLIENT_INVALID');
  assert.equal(error.message, 'bad');
  assert.deepEqual(error.details, { a: 1 });
  assert.equal(new mod.ClientAdapterError('CLIENT_INVALID').message, 'CLIENT_INVALID');
  assert.equal(Object.hasOwn(new mod.ClientAdapterError('CLIENT_INVALID'), 'details'), false);

  const plugin = mod.clientAdapterPlugin;
  assert.equal(plugin.name, 'client-adapter');
  assert.deepEqual([...plugin.inject], ['uiShell', 'commandApi']);
  assert.equal(typeof plugin.apply, 'function');
  assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject', 'name']);

  const observed = { list: 0 };
  const contributions = [{ id: 'star-map', title: 'Star map', view: 'starMap', switchId: 'ui.star-map', enabled: true }];
  const viewCalls = [];
  const uiShell = {
    listContributions() { observed.list += 1; return contributions; },
    getView(name, options) { viewCalls.push([name, options]); return { enabled: true, view: name, data: { name } }; },
    bootstrap() { return { enabled: true, version: 1, contributions, switchManifest: [{ id: 'ui.shell', enabled: true }] }; },
  };
  const commandCalls = [];
  const commandApi = { execute(action, input) { commandCalls.push([action, input]); return { ok: true, action }; } };
  const provided = [];
  plugin.apply({ uiShell, commandApi, provide(name, value) { provided.push([name, value]); } });
  assert.equal(provided.length, 1, 'apply provides exactly one service');
  assert.equal(provided[0][0], 'clientAdapter');
  assert.equal(provided[0][0], mod.CLIENT_ADAPTER_SERVICE);
  assert.ok(provided[0][1] instanceof mod.ClientAdapter);
  const adapter = provided[0][1];
  const copies = adapter.listContributions();
  assert.deepEqual(copies, contributions); assert.notEqual(copies, contributions);
  const options = { limit: 1 }; const view = adapter.getView('inbox', options);
  assert.equal(view.view, 'inbox'); assert.equal(viewCalls.length, 1); assert.equal(viewCalls[0][1], options);
  const input = { id: 'ui.controls' }; assert.equal(adapter.executeCommand('controls.clearOverride', input).ok, true);
  assert.equal(commandCalls.length, 1); assert.equal(commandCalls[0][1], input);
  const page = adapter.renderLocalPage({ uiShell: { bootstrap: () => { throw new Error('evil'); }, getView: () => { throw new Error('evil'); } }, active: 'star-map' });
  assert.ok(page.startsWith('<!doctype html>')); assert.ok(page.includes('data-workbench="star-map"'));
  assert.equal(observed.list, 1);
  const before = provided.length;
  assert.throws(() => plugin.apply({ uiShell, provide(name, value) { provided.push([name, value]); } }), (thrown) => thrown instanceof mod.ClientAdapterError && thrown.code === 'CLIENT_INVALID');
  assert.throws(() => plugin.apply({ commandApi, provide(name, value) { provided.push([name, value]); } }), (thrown) => thrown instanceof mod.ClientAdapterError && thrown.code === 'CLIENT_INVALID');
  assert.throws(() => plugin.apply({ uiShell: { listContributions() { return []; }, getView() {} }, commandApi, provide(name, value) { provided.push([name, value]); } }), (thrown) => thrown instanceof mod.ClientAdapterError && thrown.code === 'CLIENT_INVALID');
  assert.equal(provided.length, before, 'a failed mount must not provide a half-built service');
});

test('workspace wiring (lockfile, node_modules link, require.resolve, test globs) and README/plan agreement on keywords and signatures', async () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/adapters/*'));
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);
  assert.deepEqual(lock.packages[ITEM.dir], { name: ITEM.name, version: ITEM.version, license: 'MIT', dependencies: EXPECTED_DEPENDENCIES, engines: { node: '>=24' } });
  assert.deepEqual(lock.packages['node_modules/' + ITEM.name], { resolved: ITEM.dir, link: true });
  const linked = path.join(REPO_ROOT, 'node_modules', ITEM.name);
  assert.ok(existsSync(linked), 'node_modules link exists');
  assert.equal(realpathSync(linked), realpathSync(PKG_ROOT), 'node_modules link points at the package');
  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  assert.equal(realpathSync(requireFromRoot.resolve(ITEM.name)), realpathSync(path.join(SRC_DIR, 'index.js')), 'require.resolve maps to src/index.js');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'no nested node_modules');
  const rootTests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map(toPosix);
  for (const required of EXPECTED_TEST_FILES) assert.ok(rootTests.includes(ITEM.dir + '/' + required), 'root test glob includes ' + required);
  assert.equal(rootTests.filter((file) => file.startsWith(ITEM.dir + '/test/')).length, 3, 'the client-adapter test directory holds exactly the three test files');

  const readme = readFileSync(README_PATH, 'utf8');
  const plan = readFileSync(PLAN_PATH, 'utf8');
  for (const needle of [
    '# engram-client-adapter · K8b',
    'Host-agnostic Client Adapter core for Engram v5 workbenches',
    "bridges the UI shell's contribution catalogue and View DTOs to an eventual DSH client binding",
    'contains no DSH imports, no browser globals, no React, no slot identifiers and no cache',
    'real DSH slots/locale/theme wiring is K8c',
    'Contract `engram.client.adapter`, 4 methods',
    'plugin `clientAdapterPlugin` → service `clientAdapter`',
    'injects `uiShell, commandApi`',
    '`ClientAdapterError` code `CLIENT_INVALID` only for missing/incorrect constructor collaborators',
    '`listContributions()` → shallow copies of `uiShell.listContributions()`',
    'six workbench descriptors with enabled flags, no new registry',
    '`getView(name,options={})` → delegates `uiShell.getView`',
    'disabled state and `UI_*` errors pass through',
    '`executeCommand(action,input={})` → delegates `commandApi.execute`',
    'UI gate, validation and domain errors are unchanged',
    'It does not expose a bypass',
    '`renderLocalPage({active?,options?})` → delegates the local HTML document renderer in ui-shell',
    "always using this adapter's uiShell (a caller cannot supply another uiShell)",
    'Other arbitrary args are forwarded through the same snapshot semantics; non-object args use the local page default view',
    'No theme tokens, locale catalog, real DSH slot IDs or host registration are invented here',
    'K8c must add the thin DSH slot/theme/locale binding',
    'Tests: `node --test "test/*.test.js"`',
  ]) assert.ok(readme.includes(needle), 'README must state: ' + needle);
  const documentedCodes = [...new Set([...readme.matchAll(/CLIENT_[A-Z_]+/g)].map((match) => match[0]))].sort();
  assert.deepEqual(documentedCodes, ['CLIENT_INVALID'], 'README documents only the CLIENT_INVALID error code');
  for (const method of EXPECTED_METHODS) {
    assert.match(readme, new RegExp('\\b' + method + '\\b'), 'README mentions ' + method);
    assert.ok(readme.includes('`' + EXPECTED_SIGNATURES[method] + '`'), 'README documents the exact signature: ' + EXPECTED_SIGNATURES[method]);
    assert.ok(plan.includes(method), 'the K8b plan mentions ' + method);
  }
  for (const needle of [
    '# K8b 实施计划：Client Adapter 核心（K8 中段）',
    'packages/adapters/client-adapter',
    '不写真实 DSH slot 注册/主题/本地化绑定，留 K8c',
    '服务 `clientAdapter`，契约 `engram.client.adapter`，4 方法 `listContributions, getView, executeCommand, renderLocalPage`',
    '`K8_CONTRACTS` 增补',
    '注入 uiShell, commandApi',
    '直接返回 uiShell.listContributions() 的副本（6 个贡献、enabled 状态），不缓存/不绕过开关',
    'disabled 仍返回禁用结构',
    '无 DSH import、无浏览器全局依赖、无缓存/DOM/定时器',
    '实际 slots/locale/theme 接入留 K8c',
    '委托保真（同引用/同错误）、开关 disabled 透传、未知 view 错误原样、执行命令成功/错误透传；listContributions 副本',
    '构造器/方法缺失和 README/plan/contracts/workspace/pack 边界',
    '独立对抗+红队',
    '全量 755→新计数',
  ]) assert.ok(plan.includes(needle), 'the K8b plan must state: ' + needle);
});

test('real npm pack: exact allowlist tarball with bytes identical to the working tree, sound metadata, tests never packed', () => {
  const pkg = readPkg();
  const { info, tarball, entries } = getPack();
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
  assert.deepEqual(packedPkg.scripts, pkg.scripts);
  assert.deepEqual(packedPkg.engines, pkg.engines);
  assert.equal(packedPkg.name, 'engram-client-adapter');
  assert.equal(packedPkg.version, '0.1.0-k8.0');
  assert.equal(packedPkg.license, 'MIT');
  assert.equal(packedPkg.private, true);
  assert.equal(entries.get('src/client-adapter.js').includes('export class ClientAdapter'), true);
  assert.equal(entries.get('src/index.js').includes('ClientAdapterError'), true);
  assert.equal(entries.get('src/plugin.js').includes('clientAdapterPlugin'), true);
  assert.ok(entries.get('README.md').includes('engram-client-adapter · K8b'), 'packed README is the real document');
  assert.ok(entries.get('README.md').includes('Contract `engram.client.adapter`, 4 methods'));
  assert.ok(entries.get('LICENSE').includes('MIT License'));
});

test('extracted tarball imports and runs the adapter core by package name once only its declared runtime import closure is present', async (t) => {
  const { entries } = getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k8b-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const target = path.join(extracted, 'node_modules', ITEM.name);
  for (const [relative, data] of entries) {
    assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
    const file = path.join(target, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  assert.equal(existsSync(path.join(target, 'node_modules')), false, 'the tarball must not bundle its own node_modules');
  for (const dep of Object.keys(EXPECTED_DEPENDENCIES)) assert.equal(existsSync(path.join(extracted, 'node_modules', dep)), false, 'dependency is not installed in the extracted tree: ' + dep);

  // without any dependency present the package cannot be imported: the ui-shell renderer is a real runtime import, not bundled
  const probe = 'try { await import("engram-client-adapter"); process.stdout.write("imported"); } catch (error) { process.stdout.write(String(error && error.code)); }';
  writeFileSync(path.join(extracted, 'probe.mjs'), probe + LF);
  const probeResult = spawnSync(process.execPath, ['probe.mjs'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(probeResult.error, undefined);
  assert.equal(probeResult.status, 0, 'dependency probe failed: ' + probeResult.stderr);
  assert.equal(probeResult.stdout.trim(), 'ERR_MODULE_NOT_FOUND', 'the extracted tarball must not self-contain engram-ui-shell');

  // copy only the runtime import closure of the packed core: engram-ui-shell's root export and its one bare import engram-contracts
  for (const [dep, dir] of [['engram-ui-shell', 'packages/ui/ui-shell'], ['engram-contracts', 'packages/contracts']]) {
    const sourceDir = path.join(REPO_ROOT, ...dir.split('/'));
    const destinationDir = path.join(extracted, 'node_modules', dep);
    mkdirSync(destinationDir, { recursive: true });
    cpSync(path.join(sourceDir, 'package.json'), path.join(destinationDir, 'package.json'));
    cpSync(path.join(sourceDir, 'src'), path.join(destinationDir, 'src'), { recursive: true });
    assert.equal(existsSync(path.join(destinationDir, 'node_modules')), false);
  }
  for (const dep of ['engram-command-api', 'engram-view-api', 'engram-feature-switch-hub', 'engram-gam-graph', 'engram-governance']) {
    assert.equal(existsSync(path.join(extracted, 'node_modules', dep)), false, 'not required by the runtime import closure: ' + dep);
  }

  const smoke = [
    "import assert from 'node:assert/strict';",
    "import * as mod from 'engram-client-adapter';",
    "assert.deepEqual(Object.keys(mod).sort(), ['CLIENT_ADAPTER_SERVICE', 'ClientAdapter', 'ClientAdapterError', 'clientAdapterPlugin']);",
    "let deep = 'none'; try { await import('engram-client-adapter/src/index.js'); } catch (error) { deep = error && error.code; }",
    "assert.equal(deep, 'ERR_PACKAGE_PATH_NOT_EXPORTED');",
    "assert.equal(mod.CLIENT_ADAPTER_SERVICE, 'clientAdapter');",
    "const contributions = [{ id: 'star-map', title: 'Star map', view: 'starMap', switchId: 'ui.star-map', enabled: true }, { id: 'inbox', title: 'Inbox', view: 'inbox', switchId: 'ui.inbox', enabled: true }];",
    "const calls = [];",
    "const sentinelView = Object.freeze({ enabled: true, view: 'inbox', data: { sentinel: true } });",
    "const uiShell = {",
    "  calls,",
    "  listContributions() { calls.push('list'); return contributions; },",
    "  getView(name, options) { calls.push('get'); if (name === 'boom') throw Object.assign(new Error('view-boom'), { code: 'UI_UNKNOWN_VIEW' }); return name === 'inbox' ? sentinelView : { enabled: true, view: name, data: { name, options } }; },",
    "  bootstrap() { calls.push('boot'); return { enabled: true, version: 1, contributions, switchManifest: [{ id: 'ui.shell', enabled: true }] }; },",
    "};",
    "const sentinelInput = { id: 'ui.controls' };",
    "const commandApi = { execute(action, input) { calls.push('exec:' + action); if (action === 'boom') throw Object.assign(new Error('cmd-boom'), { code: 'COMMAND_INVALID' }); return { action, input }; } };",
    "const adapter = new mod.ClientAdapter({ uiShell, commandApi });",
    "const list = adapter.listContributions(); assert.deepEqual(list, contributions); assert.notEqual(list, contributions); assert.notEqual(list[0], contributions[0]); list[0].enabled = false; assert.equal(contributions[0].enabled, true);",
    "assert.equal(adapter.getView('inbox', sentinelInput), sentinelView);",
    "assert.throws(() => adapter.getView('boom'), (error) => error.code === 'UI_UNKNOWN_VIEW' && error.message === 'view-boom');",
    "assert.deepEqual(adapter.executeCommand('controls.clearOverride', sentinelInput), { action: 'controls.clearOverride', input: sentinelInput });",
    "assert.throws(() => adapter.executeCommand('boom', {}), (error) => error.code === 'COMMAND_INVALID' && error.message === 'cmd-boom');",
    "const evil = { bootstrap() { throw new Error('evil boot'); }, getView() { throw new Error('evil view'); }, listContributions() { return []; } };",
    "const page = adapter.renderLocalPage({ uiShell: evil, active: 'inbox', options: { limit: 1 } });",
    "assert.ok(page.startsWith('<!doctype html>')); assert.ok(page.includes('data-view-state=\"enabled\"')); assert.ok(page.includes('data-workbench=\"inbox\"'));",
    "assert.ok(adapter.renderLocalPage(null).includes('data-workbench=\"star-map\"'));",
    "const provided = []; mod.clientAdapterPlugin.apply({ uiShell, commandApi, provide(name, value) { provided.push([name, value]); } });",
    "assert.equal(provided.length, 1); assert.equal(provided[0][0], 'clientAdapter'); assert.ok(provided[0][1] instanceof mod.ClientAdapter);",
    "assert.equal(adapter.executeCommand('read-only', sentinelInput).action, 'read-only');",
    "assert.equal(calls.filter((entry) => entry === 'list').length, 1);",
    "process.stdout.write('k8b-extract-ok');",
  ].join(LF) + LF;
  writeFileSync(path.join(extracted, 'smoke.mjs'), smoke);
  const result = spawnSync(process.execPath, ['smoke.mjs'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, 'extracted package import failed: ' + result.stderr);
  assert.equal(result.stdout.trim(), 'k8b-extract-ok');
});
