// plan: K8a package-boundary checks for engram-server-adapter (packages/adapters/server-adapter). Read-only against src.
// Covers: manifest/allowlist/dependency pins, src import boundary (relative-only local modules; no DSH,
// no sqlite/GAM, no Node builtins, no timers/network), exact public exports, frozen K8 contract plus
// prototype, plugin/service wiring, workspace/lockfile/node_modules/test globs, README/plan agreement,
// a real npm pack (exact allowlist, byte-identical files, sound metadata), and an extracted tarball that
// imports and runs the operation core by package name with zero dependency packages installed.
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
const PLAN_PATH = path.join(REPO_ROOT, 'docs', 'plans', '2026-12-23-k8a-server-adapter.md');
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const readPkg = () => JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const codeOnly = (text) => text.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join(LF);

const ITEM = { dir: 'packages/adapters/server-adapter', name: 'engram-server-adapter', version: '0.1.0-k8.0' };
const EXPECTED_DEPENDENCIES = {
  'engram-contracts': '0.1.0-k1.0',
  'engram-disclosure-gate': '0.1.0-k5.0',
  'engram-sleep-runtime': '0.1.0-k6.0',
};
const DEP_DIRS = {
  'engram-contracts': 'packages/contracts',
  'engram-disclosure-gate': 'packages/system/disclosure-gate',
  'engram-sleep-runtime': 'packages/system/sleep-runtime',
};
const EXPECTED_SRC_FILES = ['index.js', 'plugin.js', 'server-adapter.js'].sort();
const EXPECTED_PACK_PATHS = ['LICENSE', 'README.md', 'package.json', 'src/index.js', 'src/plugin.js', 'src/server-adapter.js'].sort();
const EXPECTED_EXPORTS = ['SERVER_ADAPTER_SERVICE', 'SERVER_TOOL_NAMES', 'ServerAdapter', 'ServerAdapterError', 'serverAdapterPlugin'].sort();
const EXPECTED_IMPORTS = {
  'index.js': ['./server-adapter.js', './plugin.js'],
  'plugin.js': ['./server-adapter.js'],
  'server-adapter.js': [],
};
const EXPECTED_METHODS = ['status', 'propose', 'open', 'find', 'read', 'feedback', 'runSleep', 'sessionEnded', 'listTools', 'buildToolDefinitions', 'callTool'];
const EXPECTED_TOOL_NAMES = ['engram_find', 'engram_open', 'engram_read', 'engram_feedback', 'engram_sleep', 'engram_remember', 'engram_correct', 'engram_forget'];
const LEGACY_TOOL_NAMES = EXPECTED_TOOL_NAMES.slice(0, 5);
const ORGANIZE_PAUSED = { status: 'paused', enabled: false, available: false, code: 'SERVER_ORGANIZE_UNAVAILABLE', reason: 'autoProduction, graphOrganize and memoryPack are required' };
const FORBIDDEN_DEPENDENCIES = ['engram-sqlite-store', 'engram-gam-graph', 'engram-governance', 'engram-write-gate', 'engram-kernel', 'engram-ui-shell', 'engram-view-api', 'engram-command-api', 'engram-memory-pack', 'engram-experience-pack', 'engram-skill-pack', 'engram-index-engine', 'engram-embedding-local', 'engram-content-fs', 'engram-feature-switch-hub', 'engram-schema-registry'];
const BANNED_TOKENS = new Set(['sqlite', 'SQLite', 'DatabaseSync', 'sqliteStore', 'gamGraph', 'gam', 'GAM', 'writeGate', 'governance', 'fetch', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'nextTick', 'child_process', 'spawn', 'execFile', 'process', 'Buffer', 'require', 'eval', 'Function', 'window', 'document', 'navigator', 'dsh', 'DSH']);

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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k8a-pack-'));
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

test('manifest and source import boundary: exact local-only pins/allowlist, relative-only imports, no DSH/sqlite/GAM/timers/network', () => {
  const pkg = readPkg();
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, ITEM.version);
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.description, 'Host-facing Server Adapter operations for Engram v5');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' }, 'only the root export is exposed');
  assert.deepEqual(pkg.files, ['src', 'README.md', 'LICENSE']);
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.dependencies, EXPECTED_DEPENDENCIES);
  for (const key of ['main', 'module', 'types', 'typings', 'imports', 'bin', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces', 'publishConfig']) {
    assert.equal(pkg[key], undefined, 'manifest must not declare ' + key);
  }
  for (const forbidden of FORBIDDEN_DEPENDENCIES) assert.equal(pkg.dependencies[forbidden], undefined, 'server-adapter must not depend on ' + forbidden);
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
  assert.ok(existsSync(PLAN_PATH), 'the K8a plan exists');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'the package must not ship its own node_modules');

  const srcFiles = walk(SRC_DIR).map((file) => toPosix(path.relative(SRC_DIR, file))).sort();
  assert.deepEqual(srcFiles, EXPECTED_SRC_FILES, 'src snapshot');
  const tests = globSync('test/*.test.js', { cwd: PKG_ROOT }).map(toPosix).sort();
  for (const required of ['test/k8a-package-boundary.test.js', 'test/server-adapter-adversarial.test.js', 'test/server-adapter.test.js']) {
    assert.ok(tests.includes(required), 'package test glob includes ' + required);
  }

  for (const file of srcFiles) {
    const raw = readFileSync(path.join(SRC_DIR, file), 'utf8');
    const code = codeOnly(raw);
    assert.ok(code.length > 0, file + ' has code beyond comments');
    if (file === 'server-adapter.js') assert.ok(code.length > 2000, file + ' is a real implementation');
    assert.equal(code.includes('import('), false, file + ' must not use dynamic import');
    assert.equal(code.includes('require('), false, file + ' must not use require');
    const specifiers = [...code.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)].map((match) => match[1]);
    assert.deepEqual(specifiers.slice().sort(), [...EXPECTED_IMPORTS[file]].sort(), file + ' imports exactly the expected local modules');
    for (const spec of specifiers) {
      assert.ok(spec.startsWith('./'), file + ' import ' + spec + ' must be relative');
      assert.ok(!spec.includes('\\'), file + ' import ' + spec + ' must use forward slashes');
      const resolved = path.resolve(SRC_DIR, spec);
      assert.ok(resolved.startsWith(SRC_DIR + path.sep), file + ' import ' + spec + ' must stay inside src');
      assert.ok(existsSync(resolved), file + ' import target exists: ' + spec);
    }
    assert.equal(code.includes('node:'), false, file + ' must not reference node: builtins');
    assert.equal(/\bfrom\s*['"][^.]/.test(code), false, file + ' must not use a bare or builtin from-import');
    assert.equal(/\bimport\s*['"][^.]/.test(code), false, file + ' must not use a bare or builtin import');
    const tokens = new Set(code.split(/[^A-Za-z0-9_$]+/));
    for (const banned of BANNED_TOKENS) assert.equal(tokens.has(banned), false, file + ' must not reference ' + banned);
    for (const bannedText of ['node:sqlite', 'engram-sqlite-store', 'engram-gam-graph', 'engram-governance', 'engram-write-gate', 'node:fs', 'node:crypto', 'http://', 'https://', '@deepseek', 'dsh-engram', 'sqliteStore', 'gamGraph']) {
      assert.equal(code.includes(bannedText), false, file + ' must not contain ' + bannedText);
    }
  }
  assert.deepEqual(EXPECTED_IMPORTS['server-adapter.js'], [], 'the implementation module has no imports at all');
});

test('public exports, prototype and contracts agree; serverAdapterPlugin is the only plugin surface and wires one service', async () => {
  const mod = await import(ITEM.name);
  const modByPath = await import(pathToFileURL(path.join(SRC_DIR, 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);
  assert.equal('default' in mod, false);
  for (const name of EXPECTED_EXPORTS) assert.equal(mod[name], modByPath[name], 'package root and src/index.js share ' + name);
  for (const deep of ['src/index.js', 'src/server-adapter.js', 'src/plugin.js', 'package.json', 'test/server-adapter-adversarial.test.js', 'test/k8a-package-boundary.test.js']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import blocked: ' + deep);
  }

  const contracts = await import('engram-contracts');
  const contractsByPath = await import(pathToFileURL(path.join(REPO_ROOT, 'packages', 'contracts', 'src', 'index.js')).href);
  assert.equal(contracts.SERVER_ADAPTER_CONTRACT, contractsByPath.SERVER_ADAPTER_CONTRACT);
  assert.equal(contracts.SERVER_ADAPTER_METHODS, contractsByPath.SERVER_ADAPTER_METHODS);
  assert.equal(Object.hasOwn(contracts, 'SERVER_ADAPTER_CONTRACT'), true, 'contracts exports SERVER_ADAPTER_CONTRACT');
  assert.equal(Object.hasOwn(contracts, 'SERVER_ADAPTER_METHODS'), true, 'contracts exports SERVER_ADAPTER_METHODS');
  assert.deepEqual(contracts.SERVER_ADAPTER_CONTRACT, { id: 'engram.server.adapter', version: '1.0.0' });
  assert.equal(Object.isFrozen(contracts.SERVER_ADAPTER_CONTRACT), true);
  assert.deepEqual([...contracts.SERVER_ADAPTER_METHODS], EXPECTED_METHODS);
  assert.equal(contracts.SERVER_ADAPTER_METHODS.length, 11);
  assert.equal(Object.isFrozen(contracts.SERVER_ADAPTER_METHODS), true);
  assert.throws(() => { contracts.SERVER_ADAPTER_METHODS.push('extra'); }, TypeError);
  assert.equal(contracts.K8_CONTRACTS.length, 2);
  assert.equal(contracts.K8_CONTRACTS[0], contracts.SERVER_ADAPTER_CONTRACT);
  assert.equal(contracts.K8_CONTRACTS[1], contracts.CLIENT_ADAPTER_CONTRACT);
  assert.equal(Object.isFrozen(contracts.K8_CONTRACTS), true);
  assert.equal(contractsByPath.K8_CONTRACTS, contracts.K8_CONTRACTS);
  assert.throws(() => { contracts.K8_CONTRACTS.push(contracts.SERVER_ADAPTER_CONTRACT); }, TypeError);
  for (const group of ['K1_CONTRACTS', 'K2_CONTRACTS', 'K3_CONTRACTS', 'K4_CONTRACTS', 'K5_CONTRACTS', 'K6_CONTRACTS', 'K7_CONTRACTS']) {
    assert.equal(contracts[group].includes(contracts.SERVER_ADAPTER_CONTRACT), false, group + ' must not include the K8 contract');
  }

  assert.deepEqual(Object.getOwnPropertyNames(mod.ServerAdapter.prototype).sort(), ['constructor', ...EXPECTED_METHODS].sort(), 'ServerAdapter.prototype has exactly the 11 contract methods');
  for (const method of EXPECTED_METHODS) assert.equal(typeof mod.ServerAdapter.prototype[method], 'function', 'ServerAdapter.' + method);
  assert.equal(typeof mod.ServerAdapter, 'function');
  assert.equal(typeof mod.ServerAdapterError, 'function');
  assert.equal(Object.getPrototypeOf(mod.ServerAdapterError), Error);
  assert.equal(Object.isFrozen(mod.SERVER_TOOL_NAMES), true);
  assert.deepEqual([...mod.SERVER_TOOL_NAMES], EXPECTED_TOOL_NAMES);
  assert.equal(mod.SERVER_ADAPTER_SERVICE, 'serverAdapter');

  const error = new mod.ServerAdapterError('SERVER_INVALID', 'bad', { a: 1 });
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'ServerAdapterError');
  assert.equal(error.code, 'SERVER_INVALID');
  assert.equal(error.message, 'bad');
  assert.deepEqual(error.details, { a: 1 });
  assert.equal(new mod.ServerAdapterError('SERVER_TOOL_UNKNOWN').message, 'SERVER_TOOL_UNKNOWN');
  assert.equal(Object.hasOwn(new mod.ServerAdapterError('SERVER_TOOL_UNKNOWN'), 'details'), false);

  const plugin = mod.serverAdapterPlugin;
  assert.equal(plugin.name, 'server-adapter');
  assert.deepEqual([...plugin.inject], ['disclosureGate']);
  assert.deepEqual([...plugin.optional], ['sleepRuntime', 'autoProduction', 'graphOrganize', 'memoryPack']);
  assert.equal(typeof plugin.apply, 'function');
  assert.deepEqual(Object.keys(plugin).sort(), ['apply', 'inject', 'name', 'optional']);

  const gateCalls = [];
  const gate = {
    status: () => ({ tier: 0 }),
    propose: (input) => { gateCalls.push(['propose', input]); return { method: 'propose', input }; },
    open: (input) => { gateCalls.push(['open', input]); return { method: 'open', input }; },
    find: (input) => { gateCalls.push(['find', input]); return { method: 'find', input }; },
    read: (input) => { gateCalls.push(['read', input]); return { method: 'read', input }; },
    feedback: (input) => { gateCalls.push(['feedback', input]); return { method: 'feedback', input }; },
  };
  const sleepCalls = [];
  const sleep = { status: () => ({ enabled: true }), run: (input) => { sleepCalls.push(input); return { method: 'run', input }; } };
  const provided = [];
  plugin.apply({ disclosureGate: gate, sleepRuntime: sleep, provide(name, value) { provided.push([name, value]); } });
  assert.equal(provided.length, 1, 'apply provides exactly one service');
  assert.equal(provided[0][0], 'serverAdapter');
  assert.ok(provided[0][1] instanceof mod.ServerAdapter);
  const adapter = provided[0][1];
  assert.deepEqual(adapter.status(), { disclosure: { tier: 0 }, sleep: { enabled: true }, organize: ORGANIZE_PAUSED });
  assert.deepEqual(adapter.callTool('engram_find', { intent: 'x' }), { method: 'find', input: { intent: 'x' } });
  assert.deepEqual(adapter.callTool('engram_open', { ref: 'r' }), { method: 'open', input: { ref: 'r' } });
  assert.deepEqual(adapter.callTool('engram_read', { ref: 'r', full: true }), { method: 'read', input: { ref: 'r', full: true } });
  assert.deepEqual(adapter.callTool('engram_feedback', { ref: 'r', outcome: 'helped' }), { method: 'feedback', input: { ref: 'r', outcome: 'helped' } });
  assert.equal(gateCalls.length, 4);
  assert.equal(adapter.listTools().length, 5);
  assert.deepEqual(adapter.runSleep({ sourceId: 's' }), { method: 'run', input: { sourceId: 's', trigger: 'manual' } });
  assert.deepEqual(adapter.sessionEnded({ sourceId: 's', trigger: 'manual', limit: 2 }), { method: 'run', input: { sourceId: 's', trigger: 'session-end', limit: 2 } });
  assert.deepEqual(sleepCalls, [{ sourceId: 's', trigger: 'manual' }, { sourceId: 's', trigger: 'session-end', limit: 2 }]);
  assert.throws(() => adapter.callTool('constructor', {}), (thrown) => thrown instanceof mod.ServerAdapterError && thrown.code === 'SERVER_TOOL_UNKNOWN');
});

test('workspace wiring (lockfile, node_modules link, require.resolve, test globs) and README/plan agreement', async () => {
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
  for (const required of ['packages/adapters/server-adapter/test/server-adapter.test.js', 'packages/adapters/server-adapter/test/server-adapter-adversarial.test.js', 'packages/adapters/server-adapter/test/k8a-package-boundary.test.js']) {
    assert.ok(rootTests.includes(required), 'root test glob includes ' + required);
  }
  assert.equal(globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).some((file) => toPosix(file).includes('packages/adapters/server-adapter/test/')), true);

  const readme = readFileSync(README_PATH, 'utf8');
  const plan = readFileSync(PLAN_PATH, 'utf8');
  for (const needle of [
    'engram-server-adapter · K8a', 'Host-facing Server Adapter', 'K8b', 'serverAdapterPlugin', 'serverAdapter',
    'injects `disclosureGate` and declares optional `sleepRuntime`, `autoProduction`, `graphOrganize`, `memoryPack`', 'engram.server.adapter',
    'status, propose, open, find, read, feedback, runSleep, sessionEnded, listTools, buildToolDefinitions, callTool',
    'SERVER_INVALID', 'SERVER_TOOL_UNKNOWN', 'SERVER_SLEEP_UNAVAILABLE', 'SERVER_ORGANIZE_UNAVAILABLE', 'status()', 'always calls disclosureGate.status() once and returns', 'When sleepRuntime is available it calls sleepRuntime.status() once and returns that snapshot', 'disclosure, sleep', '(read only)',
    'no DSH imports, hooks, routes or slot code', 'writes no prompt or transcript',
    "runSleep({trigger?='manual',...})", 'sessionEnded(input)', 'mirrors the same input but forces trigger', 'session-end',
    'copies of frozen model-tool descriptors', 'A concrete adapter always exposes four descriptors', 'without sleepRuntime `engram_sleep` is not registered', 'engram_sleep({trigger?})', 'engram_remember({text,canonicalKey?})', 'engram_correct({text,canonicalKey?})', 'engram_forget({text,canonicalKey?})', 'calls the supplied DSH', 'helper once per available descriptor',
    "{schema:{type:'object',additionalProperties:true},render:(_args,v)=>[{type:'text',text:JSON.stringify(v)}]}",
    'A missing/non-function defineTool', 'Map whitelist only', 'Unknown/prototype names',
    'no direct SQLite/GAM access, no timers/network', 'No official skill consumer is replaced here',
    'K8b must cover host hook timing, T0 zero-injection proof and the official skill consumer P0 precondition before activation',
    'node --test "test/*.test.js"', '## Service', '## Boundaries', 'with trigger session-end goes through sessionEnded',
    'Find candidate memory', 'tiers-2 metadata only', 'signed reference body', 'Record usage feedback', 'only candidates and drafts are produced',
  ]) assert.ok(readme.includes(needle), 'README must state: ' + needle);
  for (const method of EXPECTED_METHODS) assert.match(readme, new RegExp('\\b' + method + '\\b'), 'README mentions ' + method);
  for (const toolName of EXPECTED_TOOL_NAMES) assert.ok(readme.includes(toolName), 'README mentions tool ' + toolName);
  for (const method of EXPECTED_METHODS) assert.ok(plan.includes(method), 'the K8a plan mentions ' + method);
  for (const needle of [
    '# K8a', 'packages/adapters/server-adapter', 'engram.server.adapter', 'disclosureGate,sleepRuntime',
    'status,propose,find,open,read,feedback,runSleep,sessionEnded,listTools,buildToolDefinitions,callTool',
    'SERVER_TOOL_UNKNOWN', 'SERVER_INVALID', 'defineTool', 'session-end', 'K8b', '不直接 import DSH', 'npm pack', '全量 732→新计数',
  ]) assert.ok(plan.includes(needle), 'the K8a plan must state: ' + needle);

  const mod = await import(ITEM.name);
  const noop = () => ({});
  const pack = (...methods) => Object.fromEntries(methods.map((method) => [method, noop]));
  const adapter = new mod.ServerAdapter({
    disclosureGate: { status: noop, propose: noop, open: noop, find: noop, read: noop, feedback: noop },
    sleepRuntime: { status: noop, run: noop },
  });
  const tools = adapter.listTools();
  assert.deepEqual(tools.map((tool) => tool.name), LEGACY_TOOL_NAMES);
  for (const tool of tools) {
    const signature = tool.name + '({' + Object.entries(tool.parameters).map(([key, schema]) => key + (schema.required === true ? '' : '?')).join(',') + '})';
    assert.ok(readme.includes(signature), 'README must document the exact signature derived from listTools(): ' + signature);
  }
  for (const expectedSignature of ['engram_find({intent})', 'engram_open({ref})', 'engram_read({ref,full?,sections?,file?})', 'engram_feedback({ref,outcome,note?,actor?})', 'engram_sleep({trigger?})', 'engram_remember({text,canonicalKey?})', 'engram_correct({text,canonicalKey?})', 'engram_forget({text,canonicalKey?})']) {
    assert.ok(readme.includes(expectedSignature), 'README signature: ' + expectedSignature);
  }
  assert.ok(readme.includes('Tool descriptions:'), 'README lists the five tool descriptions');
  for (const tool of tools) {
    assert.ok(readme.includes(tool.name + ': ' + tool.description), 'README tool description must match listTools(): ' + tool.name);
  }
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
  assert.equal(packedPkg.name, 'engram-server-adapter');
  assert.equal(packedPkg.version, '0.1.0-k8.0');
  assert.equal(packedPkg.license, 'MIT');
  assert.equal(packedPkg.private, true);
  assert.equal(entries.get('src/server-adapter.js').includes('export class ServerAdapter'), true);
  assert.equal(entries.get('src/index.js').includes('ServerAdapterError'), true);
  assert.equal(entries.get('src/plugin.js').includes('serverAdapterPlugin'), true);
  assert.ok(entries.get('README.md').includes('## Service'));
  assert.ok(entries.get('LICENSE').includes('MIT License'));
});

test('extracted tarball imports and runs the operation core by package name with zero dependency packages installed', async (t) => {
  const { entries } = getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k8a-extract-'));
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

  const isolated = await import(pathToFileURL(path.join(target, 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(isolated).sort(), EXPECTED_EXPORTS);
  const calls = [];
  const gate = {
    status() { return { tier: 0 }; },
    propose(i) { calls.push(['propose', i]); return { method: 'propose' }; },
    open(i) { calls.push(['open', i]); return { method: 'open' }; },
    find(i) { calls.push(['find', i]); return { method: 'find' }; },
    read(i) { calls.push(['read', i]); return { method: 'read' }; },
    feedback(i) { calls.push(['feedback', i]); return { method: 'feedback' }; },
  };
  const sleep = { status() { return { enabled: true }; }, run(i) { calls.push(['run', i]); return { method: 'run', i }; } };
  const adapter = new isolated.ServerAdapter({ disclosureGate: gate, sleepRuntime: sleep });
  assert.deepEqual(adapter.status(), { disclosure: { tier: 0 }, sleep: { enabled: true }, organize: ORGANIZE_PAUSED });
  assert.equal(adapter.listTools().length, 5);
  assert.deepEqual(adapter.callTool('engram_find', { intent: 'x' }), { method: 'find' });
  assert.deepEqual(adapter.callTool('engram_sleep', { sourceId: 's' }), { method: 'run', i: { sourceId: 's', trigger: 'manual' } });
  assert.deepEqual(adapter.sessionEnded({ sourceId: 's', trigger: 'manual', limit: 2 }), { method: 'run', i: { sourceId: 's', trigger: 'session-end', limit: 2 } });
  const defined = [];
  const defs = adapter.buildToolDefinitions((spec) => { defined.push(spec); return spec; });
  assert.equal(defined.length, 5);
  assert.equal(defs.length, 5);
  assert.throws(() => adapter.callTool('constructor', {}), (error) => error instanceof isolated.ServerAdapterError && error.code === 'SERVER_TOOL_UNKNOWN');
  const provided = [];
  isolated.serverAdapterPlugin.apply({ disclosureGate: gate, sleepRuntime: sleep, provide(name, value) { provided.push([name, value]); } });
  assert.equal(provided.length, 1);
  assert.equal(provided[0][0], 'serverAdapter');
  assert.ok(provided[0][1] instanceof isolated.ServerAdapter);

  const smoke = [
    "import { ServerAdapter, ServerAdapterError, SERVER_TOOL_NAMES, serverAdapterPlugin, SERVER_ADAPTER_SERVICE } from 'engram-server-adapter';",
    "const gate = { status: () => ({ tier: 0 }), propose: (i) => i, open: (i) => i, find: (i) => ({ method: 'find', i }), read: (i) => i, feedback: (i) => i };",
    "const sleep = { status: () => ({ enabled: true }), run: (i) => ({ method: 'run', i }) };",
    "const adapter = new ServerAdapter({ disclosureGate: gate, sleepRuntime: sleep });",
    "let unknown = 'none'; try { adapter.callTool('constructor', {}); } catch (error) { unknown = error instanceof ServerAdapterError ? error.code : 'wrong'; }",
    "const defs = adapter.buildToolDefinitions((spec) => spec);",
    "process.stdout.write([SERVER_TOOL_NAMES.length, adapter.listTools().length, defs.length, adapter.callTool('engram_find', { intent: 'x' }).method, adapter.callTool('engram_sleep', { sourceId: 's' }).i.trigger, unknown, typeof serverAdapterPlugin.apply, SERVER_ADAPTER_SERVICE].join(' '));",
  ].join(LF);
  writeFileSync(path.join(extracted, 'smoke.mjs'), smoke);
  const result = spawnSync(process.execPath, ['smoke.mjs'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, 'extracted package import failed: ' + result.stderr);
  assert.equal(result.stdout.trim(), '8 5 5 find manual SERVER_TOOL_UNKNOWN function serverAdapter');
});
