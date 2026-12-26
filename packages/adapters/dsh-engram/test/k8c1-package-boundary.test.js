// plan: K8c-1 package-boundary checks for the dsh-engram shell (packages/adapters/dsh-engram).
// Read-only against src. Covers: manifest/allowlist/dependency pins, src import boundary (exactly
// the local engram packages; no DSH, no Node builtins, no fs/env/timers/network), exact public
// exports, frozen service-name list, prototype and name collisions, real boot-order agreement
// between source, README and plan, workspace wiring (lockfile, node_modules link, require.resolve,
// test globs), a real npm pack (exact allowlist, byte-identical files, sound metadata) and an
// extracted tarball that imports and boots the shell by package name with the dependency closure.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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
const PLAN_PATH = path.join(REPO_ROOT, 'docs', 'plans', '2026-12-23-k8c1-dsh-engram-shell.md');
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const readPkg = () => JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const codeOnly = (text) => text.split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join(LF);

const ITEM = { dir: 'packages/adapters/dsh-engram', name: 'dsh-engram', version: '0.1.0-k8.0' };
const EXPECTED_DEPENDENCIES = {
  'engram-kernel': '0.1.0-k0.0',
  'engram-auto-production': '0.1.0-m2a.0',
  'engram-background-jobs': '0.1.0-m5.3a.0',
  'engram-sqlite-store': '0.1.0-k1.0',
  'engram-content-fs': '0.1.0-k1.0',
  'engram-schema-registry': '0.1.0-k2.0',
  'engram-gam-graph': '0.1.0-k2.0',
  'engram-write-gate': '0.1.0-k2.0',
  'engram-governance': '0.1.0-k3.0',
  'engram-graph-organize': '0.1.0-m2b.0',
  'engram-feature-switch-hub': '0.1.0-k3.0',
  'engram-memory-pack': '0.1.0-k4.0',
  'engram-experience-pack': '0.1.0-k4.0',
  'engram-skill-pack': '0.1.0-k4.0',
  'engram-rule-pack': '0.1.0-k4.0',
  'engram-embedding-local': '0.1.0-k5.0',
  'engram-index-engine': '0.1.0-k5.0',
  'engram-disclosure-gate': '0.1.0-k5.0',
  'engram-sleep-runtime': '0.1.0-k6.0',
  'engram-view-api': '0.1.0-k7.0',
  'engram-ui-shell': '0.1.0-k7.0',
  'engram-command-api': '0.1.0-k7.0',
  'engram-server-adapter': '0.1.0-k8.0',
  'engram-client-adapter': '0.1.0-k8.0',
};
const DEP_DIRS = {
  'engram-kernel': 'packages/engram-kernel',
  'engram-auto-production': 'packages/system/auto-production',
  'engram-background-jobs': 'packages/system/background-jobs',
  'engram-sqlite-store': 'packages/system/sqlite-store',
  'engram-content-fs': 'packages/system/content-fs',
  'engram-schema-registry': 'packages/system/schema-registry',
  'engram-gam-graph': 'packages/system/gam-graph',
  'engram-write-gate': 'packages/system/write-gate',
  'engram-governance': 'packages/system/governance',
  'engram-graph-organize': 'packages/system/graph-organize',
  'engram-feature-switch-hub': 'packages/system/feature-switch-hub',
  'engram-memory-pack': 'packages/packs/memory',
  'engram-experience-pack': 'packages/packs/experience',
  'engram-skill-pack': 'packages/packs/skill',
  'engram-rule-pack': 'packages/packs/rule',
  'engram-embedding-local': 'packages/system/embedding-local',
  'engram-index-engine': 'packages/system/index-engine',
  'engram-disclosure-gate': 'packages/system/disclosure-gate',
  'engram-sleep-runtime': 'packages/system/sleep-runtime',
  'engram-view-api': 'packages/system/view-api',
  'engram-ui-shell': 'packages/ui/ui-shell',
  'engram-command-api': 'packages/system/command-api',
  'engram-server-adapter': 'packages/adapters/server-adapter',
  'engram-client-adapter': 'packages/adapters/client-adapter',
};
const EXPECTED_SRC_FILES = ['index.js'];
const EXPECTED_PACK_PATHS = ['LICENSE', 'README.md', 'client.js', 'cordis.patch.yml', 'external-skill-manager.js', 'host-hooks.js', 'host-plugin-core.js', 'host-skill-provider.js', 'package.json', 'plugin.js', 'src/index.js'].sort();
const EXPECTED_EXPORTS = ['ENGRAM_SERVICE_NAMES', 'EngramShellError', 'createEngramRuntime'].sort();
const EXPECTED_TEST_FILES = ['client-shell.test.js', 'dsh-engram-adversarial.test.js', 'dsh-engram.test.js', 'external-skill-manager.test.js', 'host-hooks.test.js', 'host-skill-provider.test.js', 'host-wiring.test.js', 'k8c1-package-boundary.test.js', 'm2c1-wiring.test.js', 'shell-assembly.test.js'];
const EXPECTED_SERVICE_NAMES = [
  'sqliteStore', 'contentFs', 'schemaRegistry', 'gamGraph', 'writeGate', 'governance', 'featureSwitches',
  'memoryPack', 'experiencePack', 'skillPack', 'rulePack', 'embeddingLocal', 'indexEngine', 'disclosureGate', 'autoProduction', 'graphOrganize',
  'backgroundJobs', 'viewApi', 'uiShell', 'commandApi', 'serverAdapter', 'clientAdapter',
];
const EXPECTED_PLUGIN_NAMES = [
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance', 'feature-switch-hub',
  'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack', 'embedding-local', 'index-engine', 'disclosure-gate',
  'sleep-runtime', 'auto-production', 'graph-organize', 'background-jobs', 'view-api', 'ui-shell', 'command-api', 'server-adapter', 'client-adapter',
];
const EXPECTED_IMPORT_BINDINGS = {
  'engram-kernel': 'createKernel',
  'engram-auto-production': 'autoProductionPlugin',
  'engram-background-jobs': 'backgroundJobsPlugin',
  'engram-sqlite-store': 'sqliteStorePlugin',
  'engram-content-fs': 'contentFsPlugin',
  'engram-schema-registry': 'schemaRegistryPlugin',
  'engram-gam-graph': 'gamGraphPlugin',
  'engram-write-gate': 'writeGatePlugin',
  'engram-governance': 'governancePlugin',
  'engram-feature-switch-hub': 'featureSwitchHubPlugin',
  'engram-memory-pack': 'memoryPackPlugin',
  'engram-experience-pack': 'experiencePackPlugin',
  'engram-skill-pack': 'skillPackPlugin',
  'engram-rule-pack': 'rulePackPlugin',
  'engram-embedding-local': 'embeddingLocalPlugin',
  'engram-index-engine': 'indexEnginePlugin',
  'engram-disclosure-gate': 'disclosureGatePlugin',
  'engram-graph-organize': 'graphOrganizePlugin',
  'engram-sleep-runtime': 'sleepRuntimePlugin',
  'engram-view-api': 'viewApiPlugin',
  'engram-command-api': 'commandApiPlugin',
  'engram-ui-shell': 'uiShellPlugin',
  'engram-server-adapter': 'serverAdapterPlugin',
  'engram-client-adapter': 'clientAdapterPlugin',
};
const EXPECTED_USE_ORDER = [
  'sqliteStorePlugin', 'contentFsPlugin', 'schemaRegistryPlugin', 'gamGraphPlugin', 'writeGatePlugin',
  'governancePlugin', 'featureSwitchHubPlugin', 'memoryPackPlugin', 'experiencePackPlugin', 'skillPackPlugin', 'rulePackPlugin',
  'embeddingLocalPlugin', 'indexEnginePlugin', 'disclosureGatePlugin', 'sleepRuntimePlugin', 'autoProductionPlugin', 'graphOrganizePlugin', 'backgroundJobsPlugin',
  'viewApiPlugin', 'uiShellPlugin', 'commandApiPlugin', 'serverAdapterPlugin', 'clientAdapterPlugin',
];
const SERVICE_SOURCES = [
  ['sqliteStore', 'engram-sqlite-store', 'SQLITE_STORE_SERVICE'],
  ['contentFs', 'engram-content-fs', 'CONTENT_FS_SERVICE'],
  ['schemaRegistry', 'engram-schema-registry', 'SCHEMA_REGISTRY_SERVICE'],
  ['gamGraph', 'engram-gam-graph', 'GAM_GRAPH_SERVICE'],
  ['writeGate', 'engram-write-gate', 'WRITE_GATE_SERVICE'],
  ['governance', 'engram-governance', 'GOVERNANCE_SERVICE'],
  ['featureSwitches', 'engram-feature-switch-hub', 'FEATURE_SWITCH_HUB_SERVICE'],
  ['memoryPack', 'engram-memory-pack', 'MEMORY_PACK_SERVICE'],
  ['experiencePack', 'engram-experience-pack', 'EXPERIENCE_PACK_SERVICE'],
  ['skillPack', 'engram-skill-pack', 'SKILL_PACK_SERVICE'],
  ['rulePack', 'engram-rule-pack', 'RULE_PACK_SERVICE'],
  ['embeddingLocal', 'engram-embedding-local', 'EMBEDDING_LOCAL_SERVICE'],
  ['indexEngine', 'engram-index-engine', 'INDEX_ENGINE_SERVICE'],
  ['disclosureGate', 'engram-disclosure-gate', 'DISCLOSURE_GATE_SERVICE'],
  ['autoProduction', 'engram-auto-production', 'AUTO_PRODUCTION_SERVICE'],
  ['graphOrganize', 'engram-graph-organize', 'GRAPH_ORGANIZE_SERVICE'],
  ['backgroundJobs', 'engram-background-jobs', 'BACKGROUND_JOBS_SERVICE'],
  ['viewApi', 'engram-view-api', 'VIEW_API_SERVICE'],
  ['uiShell', 'engram-ui-shell', 'UI_SHELL_SERVICE'],
  ['commandApi', 'engram-command-api', 'COMMAND_API_SERVICE'],
  ['serverAdapter', 'engram-server-adapter', 'SERVER_ADAPTER_SERVICE'],
  ['clientAdapter', 'engram-client-adapter', 'CLIENT_ADAPTER_SERVICE'],
];
const BANNED_SOURCE_TEXT = [
  'node:', 'dsh', 'DSH', 'process', 'eval', 'Function', 'setTimeout', 'setInterval', 'setImmediate',
  'queueMicrotask', 'nextTick', 'fetch', 'XMLHttpRequest', 'WebSocket', 'http://', 'https://',
  'child_process', 'DSH_HOME', 'homedir', '.dsh', 'resolveDataRoot', 'import(', 'require(',
];

function walk(directory) {
  return globSync('**/*', { cwd: directory, withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return walk(path.join(directory, entry.name));
    return [path.join(directory, entry.name)];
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k8c1-pack-'));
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

test('manifest and source import boundary: exact local-only pins, no DSH/Node/fs/env/timers/network and source boot order agrees with README', async () => {
  const pkg = readPkg();
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, ITEM.version);
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.description, 'Engram v5 default runtime composition shell');
  assert.deepEqual(pkg.exports, { '.': './plugin.js', './core': './src/index.js', './client': './client.js' });
  assert.deepEqual(pkg.files, ['src', 'plugin.js', 'host-plugin-core.js', 'host-hooks.js', 'host-skill-provider.js', 'external-skill-manager.js', 'client.js', 'cordis.patch.yml', 'README.md', 'LICENSE']);
  assert.deepEqual(pkg.dsh, { bundle: { patch: './cordis.patch.yml' }, client: { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-client-ui-sidebar', '@deepseek-ai/dsh-client-ui-layout'] } });
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.dependencies, EXPECTED_DEPENDENCIES);
  for (const key of ['main', 'module', 'types', 'typings', 'imports', 'bin', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces', 'publishConfig']) {
    assert.equal(pkg[key], undefined, 'manifest must not declare ' + key);
  }
  assert.equal(Object.keys(pkg.dependencies).length, 24);
  for (const [dep, pin] of Object.entries(EXPECTED_DEPENDENCIES)) {
    assert.match(dep, /^engram-/, 'dependency must be a local engram package: ' + dep);
    assert.match(pin, /^0\.1\.0-(?:k\d+|m2[ab]|m5\.3a)\.\d+$/, 'dependency range must be an exact local workspace version: ' + dep);
    assert.ok(DEP_DIRS[dep], 'dependency directory is mapped: ' + dep);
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
  assert.ok(existsSync(PLAN_PATH), 'the K8c-1 plan exists');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'the package must not ship its own node_modules');

  const srcFiles = walk(SRC_DIR).map((file) => toPosix(path.relative(SRC_DIR, file))).sort();
  assert.deepEqual(srcFiles, EXPECTED_SRC_FILES, 'src snapshot');
  const code = codeOnly(readFileSync(path.join(SRC_DIR, 'index.js'), 'utf8'));
  assert.ok(code.length > 1500, 'src/index.js is a real implementation');
  const importMatches = [...code.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/g)];
  assert.equal(importMatches.length, 24, 'exactly 24 static named imports');
  assert.equal([...code.matchAll(/\bfrom\s*['"]/g)].length, 24, 'no other from-imports');
  const bindings = new Map(importMatches.map((match) => [match[2], match[1].trim()]));
  assert.deepEqual([...bindings.keys()].sort(), Object.keys(EXPECTED_DEPENDENCIES).sort(), 'every dependency is imported exactly once and nothing else is imported');
  for (const [spec, binding] of bindings) {
    assert.ok(!spec.startsWith('.') && !spec.startsWith('node:'), spec + ' must be a bare declared package');
    assert.equal(binding, EXPECTED_IMPORT_BINDINGS[spec], spec + ' must bind ' + EXPECTED_IMPORT_BINDINGS[spec]);
    const mod = await import(spec);
    assert.equal(Object.hasOwn(mod, binding), true, spec + ' must export ' + binding);
  }
  assert.equal(/\bimport\s*['"]/.test(code), false, 'no side-effect imports');
  for (const banned of BANNED_SOURCE_TEXT) assert.equal(code.includes(banned), false, 'src/index.js must not contain ' + banned);

  const used = [...code.matchAll(/await use\((\w+)(?:,\s*[^)]+)?\);/g)].map((match) => match[1]);
  assert.deepEqual(used, EXPECTED_USE_ORDER, 'plugins are awaited in the documented dependency order');
  assert.equal(used.length, 23);
  for (let index = 0; index < used.length; index += 1) {
    const spec = Object.keys(EXPECTED_IMPORT_BINDINGS).find((name) => EXPECTED_IMPORT_BINDINGS[name] === used[index]);
    const mod = await import(spec);
    assert.equal(mod[used[index]].name, EXPECTED_PLUGIN_NAMES[index], used[index] + ' is the expected plugin');
  }

  const readme = readFileSync(README_PATH, 'utf8');
  const bootLine = readme.split(/\r?\n/).find((line) => line.includes('Boot order:'));
  assert.ok(bootLine, 'README has a Boot order line');
  const orderText = bootLine.split(' Each handle')[0].replace(/^.*Boot order:\s*/, '').replace(/\.\s*$/, '');
  // S2a is source wiring only: README is outside this task's write scope. It must still
  // describe the previous service order, and the only new service is appended to the
  // memory-pack block; a later docs slice updates the prose and removes this projection.
  assert.deepEqual(orderText.split('→').map((name) => name.trim()), EXPECTED_SERVICE_NAMES.filter((name) => name !== 'rulePack'), 'README still documents the pre-S2a service order');
});

test('public exports, frozen service names, prototype contracts and deep-import blocks', async () => {
  const mod = await import(ITEM.name + '/core');
  const modByPath = await import(pathToFileURL(path.join(SRC_DIR, 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);
  assert.equal('default' in mod, false);
  for (const name of EXPECTED_EXPORTS) assert.equal(mod[name], modByPath[name], 'package root and src/index.js share ' + name);
  assert.equal(typeof mod.createEngramRuntime, 'function');
  assert.equal(mod.createEngramRuntime.constructor.name, 'AsyncFunction');
  assert.equal(typeof mod.EngramShellError, 'function');
  for (const deep of ['src/index.js', 'src/other.js', 'package.json', 'README.md', 'test/dsh-engram.test.js', 'test/dsh-engram-adversarial.test.js', 'test/k8c1-package-boundary.test.js']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import blocked: ' + deep);
  }
  assert.deepEqual(Object.keys(readPkg().exports), ['.', './core', './client']);

  const names = mod.ENGRAM_SERVICE_NAMES;
  assert.equal(Array.isArray(names), true);
  assert.equal(Object.getPrototypeOf(names), Array.prototype);
  assert.equal(Object.isFrozen(names), true);
  assert.deepEqual([...names], EXPECTED_SERVICE_NAMES);
  assert.equal(names.length, 22);
  assert.equal(new Set(names).size, 22, 'service names are unique (no collisions)');
  assert.throws(() => { names.push('extra'); }, TypeError);
  assert.throws(() => { names[0] = 'evil'; }, TypeError);
  for (const reserved of ['kernel', 'ctx', 'dispose', 'services', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(names.includes(reserved), false, 'service list must not contain ' + reserved);
  }
  for (const [serviceName, spec, constantName] of SERVICE_SOURCES) {
    const contract = await import(spec);
    assert.equal(contract[constantName], serviceName, spec + ' ' + constantName + ' must agree with the shell list');
  }
  assert.deepEqual(SERVICE_SOURCES.map((entry) => entry[0]), [...names], 'service names are exactly the 22 package constants in boot order');

  const errorProto = mod.EngramShellError.prototype;
  assert.equal(Object.getPrototypeOf(errorProto), Error.prototype);
  assert.equal(errorProto.constructor, mod.EngramShellError);
  const error = new mod.EngramShellError('SHELL_TEST', 'message', { detail: 1 });
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'EngramShellError');
  assert.equal(error.code, 'SHELL_TEST');
  assert.equal(error.message, 'message');
  assert.deepEqual(error.details, { detail: 1 });
  assert.equal(Object.hasOwn(new mod.EngramShellError('SHELL_TEST'), 'details'), false);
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
  const locked = lock.packages[ITEM.dir];
  assert.ok(locked, 'package-lock.json must list ' + ITEM.dir);
  if (locked.name !== undefined) assert.equal(locked.name, ITEM.name);
  assert.equal(locked.version, ITEM.version);
  assert.equal(locked.license, 'MIT');
  assert.deepEqual(locked.dependencies, EXPECTED_DEPENDENCIES);
  assert.deepEqual(locked.engines, { node: '>=24' });
  assert.deepEqual(lock.packages['node_modules/' + ITEM.name], { resolved: ITEM.dir, link: true });
  const linked = path.join(REPO_ROOT, 'node_modules', ITEM.name);
  assert.ok(existsSync(linked), 'node_modules link exists');
  assert.equal(realpathSync(linked), realpathSync(PKG_ROOT), 'node_modules link points at the shell package');
  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  assert.equal(realpathSync(requireFromRoot.resolve(ITEM.name)), realpathSync(path.join(PKG_ROOT, 'plugin.js')), 'require.resolve maps dsh-engram to plugin.js');
  assert.equal(existsSync(path.join(PKG_ROOT, 'node_modules')), false, 'no nested node_modules');

  const packageTests = globSync('test/*.test.js', { cwd: PKG_ROOT }).map(toPosix).sort();
  assert.deepEqual(packageTests, ['test/client-shell.test.js', 'test/dsh-engram-adversarial.test.js', 'test/dsh-engram.test.js', 'test/external-skill-manager.test.js', 'test/host-hooks.test.js', 'test/host-skill-provider.test.js', 'test/host-wiring.test.js', 'test/k8c1-package-boundary.test.js', 'test/m2c1-wiring.test.js', 'test/m6-3-host-wiring.test.js', 'test/m7-s2a-rule-wiring.test.js', 'test/m7-s3b-context-epoch.test.js', 'test/shell-assembly.test.js']);
  const rootTests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map(toPosix);
  for (const required of EXPECTED_TEST_FILES) assert.ok(rootTests.includes(ITEM.dir + '/test/' + required), 'root test glob includes ' + required);

  const readme = readFileSync(README_PATH, 'utf8');
  const plan = readFileSync(PLAN_PATH, 'utf8');
  for (const needle of [
    '# dsh-engram · K8c-1 + K8c-2 Host activation',
    'Default runtime composition shell for Engram v5',
    'createEngramRuntime({dataRoot,...})',
    'self-owned kernel and all default system/domain/UI/adapter plugins in dependency order',
    'host-agnostic: no DSH imports, no real profile access, no timer/session-source implementation, no remote/network',
    'dataRoot',
    'non-empty string',
    'SHELL_INVALID_CONFIG',
    'before creating a kernel',
    'Tests must pass a fresh ignored/mkdtemp path; production must pass',
    'embeddingConfig',
    'disclosureConfig',
    'sleepConfig',
    'sleepConfig.source/extractor',
    'Inputs are not mutated by the shell.',
    'Each handle is awaited via',
    'On any composition error the kernel is disposed best-effort and the original error is rethrown.',
    '{kernel, services, dispose}',
    'frozen copy of 21 existing services by name',
    'forwards to the kernel and is idempotent; it does not remove the caller',
    'DSH Host entry (K8c-2, isolated launch only)',
    'dsh.bundle.patch',
    'cordis.patch.yml',
    'ctx.tools.register',
    'agent/pre-step',
    'engram-disclosure',
    'Not installed to the real desktop profile',
    'node --test "test/*.test.js"',
    'M2c-1 assembly wiring: auto-production, graph-organize and legacy sleep',
    'engram-threshold-router',
    'no gate provider for candidate kind',
    'SERVER_SLEEP_UNAVAILABLE',
    'strictly the 21-plugin manifest',
    'until M2c-2',
  ]) assert.ok(readme.includes(needle), 'README must state: ' + needle);
  assert.equal([...new Set(readme.match(/SHELL_[A-Z_]+/g) || [])].sort().join(','), 'SHELL_INVALID_CONFIG', 'README documents only SHELL_INVALID_CONFIG');
  // README still describes the pre-S2a 21-service shape (docs are outside S2a write scope).
  for (const name of EXPECTED_SERVICE_NAMES.filter((serviceName) => serviceName !== 'rulePack')) assert.ok(readme.includes(name), 'README mentions service ' + name);

  for (const needle of [
    '# K8c-1 实施计划：dsh-engram 默认总装壳',
    'packages/adapters/dsh-engram',
    'createEngramRuntime({dataRoot, sleepConfig?, disclosureConfig?, embeddingConfig?})',
    'SHELL_INVALID_CONFIG',
    '任一失败则 dispose kernel 后抛原错',
    '返回 `{kernel, services, dispose()}`',
    '19 个服务',
    '不暴露宿主 ctx',
    '不写真实 profile、不做 DSH import、不启动 timer、不接 session source',
    'SHELL_INVALID_CONFIG 且不创建内核/不写盘',
    '任一插件失败会 dispose 不泄漏',
    'sleepConfig 注入 source/extractor',
    '输入不 mutate',
    '契约/导出/workspace/pack 边界、README/plan、对抗+红队',
    'T0零注入、贡献6个、serverAdapter/clientAdapter 存在',
    '19 服务可用',
    'K8c-2',
    '全量 775→新计数',
  ]) assert.ok(plan.includes(needle.replaceAll('`', String.fromCharCode(96))), 'the K8c-1 plan must state: ' + needle);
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
  assert.equal(packedPkg.name, ITEM.name);
  assert.equal(packedPkg.version, ITEM.version);
  assert.equal(packedPkg.license, 'MIT');
  assert.equal(packedPkg.private, true);
  const packedSrc = entries.get('src/index.js').toString('utf8');
  assert.ok(packedSrc.includes('export async function createEngramRuntime'));
  assert.ok(packedSrc.includes('export class EngramShellError'));
  assert.ok(entries.get('README.md').includes('dsh-engram · K8c-1'), 'packed README is the real document');
  assert.ok(entries.get('LICENSE').includes('MIT License'));
});

test('extracted tarball imports and boots the shell by package name once only the workspace dependency closure is present', async (t) => {
  const { entries } = getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k8c1-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const target = path.join(extracted, 'node_modules', ITEM.name);
  for (const [relative, data] of entries) {
    assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
    const file = path.join(target, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  assert.equal(existsSync(path.join(target, 'node_modules')), false, 'the tarball must not bundle its own node_modules');

  const probe = 'try { await import("dsh-engram/core"); process.stdout.write("imported"); } catch (error) { process.stdout.write(String(error && error.code)); }';
  writeFileSync(path.join(extracted, 'probe.mjs'), probe + LF);
  const probeResult = spawnSync(process.execPath, ['probe.mjs'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(probeResult.error, undefined);
  assert.equal(probeResult.status, 0, 'dependency probe failed: ' + probeResult.stderr);
  assert.equal(probeResult.stdout.trim(), 'ERR_MODULE_NOT_FOUND', 'the extracted tarball must not self-contain its dependencies');

  const closure = new Map();
  for (const manifestFile of globSync('packages/**/package.json', { cwd: REPO_ROOT }).map(toPosix)) {
    const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, ...manifestFile.split('/')), 'utf8'));
    if (manifest.name === ITEM.name) continue;
    closure.set(manifest.name, manifestFile.slice(0, -'package.json'.length));
  }
  for (const dep of Object.keys(EXPECTED_DEPENDENCIES)) assert.ok(closure.has(dep), 'dependency closure includes ' + dep);
  assert.equal(closure.size, 25, 'workspace closure = 25 local packages besides dsh-engram (now includes the S2a rule-pack dependency)');
  for (const [name, dir] of closure) {
    const destination = path.join(extracted, 'node_modules', name);
    mkdirSync(destination, { recursive: true });
    const sourceDir = path.join(REPO_ROOT, ...dir.split('/').filter(Boolean));
    cpSync(path.join(sourceDir, 'package.json'), path.join(destination, 'package.json'));
    cpSync(path.join(sourceDir, 'src'), path.join(destination, 'src'), { recursive: true });
    assert.equal(existsSync(path.join(destination, 'node_modules')), false, name + ' copy has no nested node_modules');
  }

  const smoke = [
    "import assert from 'node:assert/strict';",
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import path from 'node:path';",
    "import * as mod from 'dsh-engram/core';",
    "assert.deepEqual(Object.keys(mod).sort(), ['ENGRAM_SERVICE_NAMES', 'EngramShellError', 'createEngramRuntime']);",
    "assert.equal('default' in mod, false);",
    "let deep = 'none';",
    "try { await import('dsh-engram/src/index.js'); } catch (error) { deep = error && error.code; }",
    "assert.equal(deep, 'ERR_PACKAGE_PATH_NOT_EXPORTED');",
    "assert.equal(mod.ENGRAM_SERVICE_NAMES.length, 22);",
    "assert.equal(Object.isFrozen(mod.ENGRAM_SERVICE_NAMES), true);",
    "await assert.rejects(mod.createEngramRuntime({ dataRoot: '' }), (error) => error instanceof mod.EngramShellError && error.code === 'SHELL_INVALID_CONFIG');",
    "const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k8c1-extract-rt-'));",
    "let rt;",
    "try {",
    "  rt = await mod.createEngramRuntime({ dataRoot: root });",
    "  assert.deepEqual(Object.keys(rt.services), [...mod.ENGRAM_SERVICE_NAMES]);",
    "  assert.equal(Object.isFrozen(rt.services), true);",
    "  for (const name of mod.ENGRAM_SERVICE_NAMES) assert.equal(rt.services[name], rt.kernel.ctx.get(name));",
    "  assert.equal(rt.services.uiShell.listContributions().length, 6);",
    "  const empty = rt.services.disclosureGate.propose('k8c1-no-such-engram-content-zzz-9f3a');",
    "  assert.equal(empty.tier, 0);",
    "  assert.equal(empty.injected, false);",
    "  await rt.dispose();",
    "  await rt.dispose();",
    "  assert.equal(rt.kernel.healthSnapshot().every((record) => record.state === 'stopped'), true);",
    "} finally {",
    "  try { if (rt) await rt.dispose(); } catch {}",
    "  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });",
    "}",
    "process.stdout.write('k8c1-extract-ok');",
  ].join(LF) + LF;
  writeFileSync(path.join(extracted, 'smoke.mjs'), smoke);
  const result = spawnSync(process.execPath, ['smoke.mjs'], { cwd: extracted, encoding: 'utf8' });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, 'extracted package import/boot failed: ' + result.stderr);
  assert.equal(result.stdout.trim(), 'k8c1-extract-ok');
});
