// plan: package-boundary checks for the three K2 packages: manifests, LICENSE/files allowlists,
// dependency closure, export surface, real npm pack contents and the root lockfile.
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');

const K2 = [
  {
    dir: 'packages/system/schema-registry', name: 'engram-schema-registry',
    dependencies: { 'engram-contracts': '0.1.0-k11.0' },
    src: ['errors.js', 'index.js', 'plugin.js', 'registry.js', 'validate.js'],
    builtins: ['node:util'],
  },
  {
    dir: 'packages/system/gam-graph', name: 'engram-gam-graph',
    dependencies: { 'engram-contracts': '0.1.0-k11.0', 'engram-sqlite-store': '0.1.0-k1.0' },
    src: ['graph.js', 'index.js', 'plugin.js'],
    builtins: ['node:crypto'],
  },
  {
    dir: 'packages/system/write-gate', name: 'engram-write-gate',
    dependencies: {
      'engram-contracts': '0.1.0-k11.0', 'engram-gam-graph': '0.1.0-k2.0', 'engram-schema-registry': '0.1.0-k2.0',
    },
    src: ['gate.js', 'index.js', 'plugin.js'],
    builtins: ['node:crypto'],
  },
];

const rootOf = (item) => path.join(REPO_ROOT, ...item.dir.split('/'));
const readPkg = (root) => JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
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
  const cliCandidates = [];
  if (process.env.npm_execpath && /\.[cm]?js$/i.test(process.env.npm_execpath)) cliCandidates.push(process.env.npm_execpath);
  const nodeDirs = [path.dirname(process.execPath)];
  try { nodeDirs.push(path.dirname(realpathSync(process.execPath))); } catch { /* best effort */ }
  for (const dir of nodeDirs) {
    cliCandidates.push(path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
    cliCandidates.push(path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  }
  const npmCli = cliCandidates.find((candidate) => existsSync(candidate));
  assert.ok(npmCli, 'npm-cli.js must be discoverable next to the running node');
  return { command: process.execPath, args: [npmCli, ...args] };
}

function packPackage(item) {
  const root = rootOf(item);
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k2-pack-'));
  try {
    const env = {
      ...process.env,
      npm_config_pack_destination: destination,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    };
    const invocation = npmInvocation(['pack', '--json', '--ignore-scripts']);
    const result = spawnSync(invocation.command, invocation.args, { cwd: root, env, encoding: 'utf8' });
    assert.equal(result.error, undefined, 'could not start npm pack: ' + (result.error && result.error.message));
    assert.equal(result.status, 0, 'npm pack failed for ' + item.name + ' (status ' + result.status + '):\n' + result.stderr);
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
  if (!packCache.has(item.name)) packCache.set(item.name, Promise.resolve().then(() => packPackage(item)));
  return packCache.get(item.name);
}
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');

test('the three K2 packages are MIT workspace members with exact local-only manifests and allowlists', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  for (const item of K2) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    assert.equal(pkg.name, item.name);
    assert.equal(pkg.version, '0.1.0-k2.0');
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'module');
    assert.deepEqual(pkg.exports, { '.': './src/index.js' });
    assert.equal(pkg.main, undefined, 'a main field would bypass the exports map');
    assert.deepEqual(pkg.engines, { node: '>=24' });
    assert.deepEqual(pkg.dependencies, item.dependencies);
    for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies',
      'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces']) {
      assert.equal(pkg[field], undefined, item.name + ' must not declare ' + field);
    }
    assert.ok(Array.isArray(pkg.files), item.name + ' files must be an explicit allowlist');
    assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src'], item.name + ' files allowlist');
    for (const entry of pkg.files) {
      assert.ok(!path.isAbsolute(entry) && !entry.includes('\\') && !entry.split('/').includes('..'), entry);
      assert.ok(!entry.includes('*'), 'files must not use globs: ' + entry);
      assert.ok(existsSync(path.join(root, ...entry.split('/'))), item.name + ' files entry missing: ' + entry);
    }
    assert.ok(existsSync(path.join(root, 'LICENSE')), item.name + ' must ship its own LICENSE');
    const license = readFileSync(path.join(root, 'LICENSE'), 'utf8');
    assert.match(license, /^MIT License/);
    assert.match(license, /Permission is hereby granted, free of charge/);
    assert.ok(statSync(path.join(root, 'README.md')).size > 100, item.name + ' README must be real');
    assert.equal(pkg.scripts && pkg.scripts.test, 'node --test "test/*.test.js"');

    const srcFiles = walk(path.join(root, 'src'))
      .map((file) => path.relative(path.join(root, 'src'), file).split(path.sep).join('/')).sort();
    assert.deepEqual(srcFiles, item.src, item.name + ' src snapshot');

    for (const [dep, version] of Object.entries(pkg.dependencies)) {
      assert.match(version, /^0\.1\.0-k\d+\.\d+$/, 'dependency range must be an exact local workspace version: ' + dep);
      assert.equal(workspaceVersions.get(dep), version, 'dependency pin must equal the workspace package version: ' + dep);
    }
  }
});

test('shipped K2 sources import only node builtins and package-local relative modules', () => {
  for (const item of K2) {
    const srcRoot = path.join(rootOf(item), 'src');
    const specifiers = [];
    for (const rel of item.src) {
      const source = readFileSync(path.join(srcRoot, ...rel.split('/')), 'utf8').split(/\r?\n/)
        .filter((line) => !line.trim().startsWith('//')).join('\n');
      for (const match of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) specifiers.push({ file: rel, specifier: match[1] });
      for (const match of source.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) specifiers.push({ file: rel, specifier: match[1] });
    }
    assert.ok(specifiers.length > 0, item.name + ' must actually import something');
    const builtins = new Set();
    for (const { file, specifier } of specifiers) {
      if (specifier.startsWith('node:')) {
        builtins.add(specifier);
        continue;
      }
      assert.ok(specifier.startsWith('./'), file + ' -> ' + specifier + ' must be package-local (no bare or cross-package imports)');
      const resolved = path.resolve(srcRoot, specifier);
      assert.equal(path.dirname(resolved), srcRoot, file + ' -> ' + specifier + ' must stay in src');
      assert.ok(existsSync(resolved), file + ' -> ' + specifier + ' must exist');
    }
    assert.deepEqual([...builtins].sort(), item.builtins, item.name + ' builtin import set');
  }
});

test('public export surfaces match the K2 boundary; workspace self-reference resolves and deep imports are blocked', async () => {
  const expected = {
    'engram-schema-registry': ['SCHEMA_REGISTRY_SERVICE', 'SchemaRegistry', 'SchemaRegistryError', 'schemaRegistryPlugin', 'validateJsonSchema'],
    'engram-gam-graph': ['GAM_CORE_MIGRATION', 'GAM_GRAPH_SERVICE', 'GamGraph', 'GamGraphError', 'gamGraphPlugin'],
    'engram-write-gate': ['WRITE_GATE_MIGRATION', 'WRITE_GATE_SERVICE', 'WriteGate', 'WriteGateError', 'writeGatePlugin'],
  };
  const modules = {};
  for (const [name, names] of Object.entries(expected)) {
    const mod = await import(name);
    modules[name] = mod;
    assert.deepEqual(Object.keys(mod).sort(), [...names].sort(), name);
    assert.equal('default' in mod, false, name + ' must not grow a default export');
    await assert.rejects(() => import(name + '/src/index.js'), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', name + ' deep src import');
    await assert.rejects(() => import(name + '/package.json'), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', name + ' package.json import');
  }
  for (const item of K2) {
    const byPath = await import(pathToFileURL(path.join(rootOf(item), 'src', 'index.js')).href);
    const byName = modules[item.name];
    assert.deepEqual(Object.keys(byName).sort(), Object.keys(byPath).sort(), item.name + ' self-reference surface');
    for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], item.name + ' self-reference export identity: ' + key);
  }
  assert.equal(modules['engram-schema-registry'].SCHEMA_REGISTRY_SERVICE, 'schemaRegistry');
  assert.equal(modules['engram-gam-graph'].GAM_GRAPH_SERVICE, 'gamGraph');
  assert.equal(modules['engram-write-gate'].WRITE_GATE_SERVICE, 'writeGate');
  assert.equal(typeof modules['engram-schema-registry'].schemaRegistryPlugin.apply, 'function');
  assert.equal(typeof modules['engram-gam-graph'].gamGraphPlugin.apply, 'function');
  assert.equal(typeof modules['engram-write-gate'].writeGatePlugin.apply, 'function');
  assert.equal(modules['engram-gam-graph'].GAM_CORE_MIGRATION.version, 1);
  assert.equal(modules['engram-write-gate'].WRITE_GATE_MIGRATION.version, 2);
});

test('npm pack each K2 package: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
  for (const item of K2) {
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
  }
});

test('packed K2 tarballs are self-contained: extracted sources import with no node_modules and run a write cycle', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k2-extract-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'engram-k2-extract-db-'));
  t.after(() => {
    rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    rmSync(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const modulePaths = {};
  for (const item of K2) {
    const { entries } = await getPack(item);
    const destination = path.join(extracted, item.name);
    for (const [relative, data] of entries) {
      assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
      const target = path.join(destination, ...relative.split('/'));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
    assert.equal(existsSync(path.join(destination, 'node_modules')), false);
    modulePaths[item.name] = pathToFileURL(path.join(destination, 'src', 'index.js')).href;
  }
  const registryMod = await import(modulePaths['engram-schema-registry']);
  const graphMod = await import(modulePaths['engram-gam-graph']);
  const gateMod = await import(modulePaths['engram-write-gate']);
  const store = new SqliteStore({ dataRoot });
  try {
    const graph = new graphMod.GamGraph(store);
    graph.ensureSchema();
    store.migrate([gateMod.WRITE_GATE_MIGRATION]);
    const schemas = new registryMod.SchemaRegistry();
    schemas.register({
      typeId: 'pack.note', schemaVersion: 1, owner: 'tests',
      schema: { type: 'object', required: ['title'], additionalProperties: false, properties: { title: { type: 'string', minLength: 1 } } },
      states: ['draft', 'active'], initialState: 'draft', transitions: { draft: ['active'] },
    });
    const gate = new gateMod.WriteGate({ store, schemas, graph });
    const created = gate.submit({ kind: 'node.create', typeId: 'pack.note', schemaVersion: 1, data: { title: 'packed' }, commandId: 'p1' });
    const moved = gate.submit({ kind: 'node.transition', nodeId: created.id, expectedRevision: 1, toState: 'active' });
    assert.equal(moved.state, 'active');
    assert.equal(moved.revision, 2);
    assert.equal(graph.listOutbox().length, 2);
    assert.deepEqual(gate.submit({ kind: 'node.create', typeId: 'pack.note', schemaVersion: 1, data: { title: 'packed' }, commandId: 'p1' }), created);
  } finally {
    store.close();
  }
});

test('root lockfile and workspace wiring agree for the K2 packages and contain no third-party packages', () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts && rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);

  const manifestFiles = [...new Set([
    ...globSync('packages/*/package.json', { cwd: REPO_ROOT }),
    ...globSync('packages/system/*/package.json', { cwd: REPO_ROOT }),
    ...globSync('packages/adapters/*/package.json', { cwd: REPO_ROOT }),
    ...globSync('packages/packs/*/package.json', { cwd: REPO_ROOT }),
    ...globSync('packages/ui/*/package.json', { cwd: REPO_ROOT }),
  ].map((file) => file.split(path.sep).join('/')))];
  const dirs = manifestFiles.map((file) => file.split('/').slice(0, -1).join('/')).sort();
  const workspaceNames = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    workspaceNames.set(pkg.name, pkg);
  }
  const expectedKeys = new Set(['', ...dirs, ...dirs.map((dir) => 'node_modules/' + JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8')).name)]);
  assert.deepEqual(Object.keys(lock.packages).filter((key) => !expectedKeys.has(key)), [],
    'package-lock must contain only workspace packages and their links, no third-party entries');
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
  for (const item of K2) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    const locked = lock.packages[item.dir];
    assert.ok(locked, 'package-lock.json is missing ' + item.dir);
    assert.equal(locked.name, pkg.name);
    assert.equal(locked.version, '0.1.0-k2.0');
    assert.equal(locked.license, 'MIT');
    assert.deepEqual(locked.dependencies, item.dependencies);
    assert.deepEqual(locked.engines, { node: '>=24' });
    assert.equal(locked.resolved, undefined, 'workspace entry must not point at a registry tarball');
    assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: item.dir, link: true });
    assert.equal(realpathSync(requireFromRoot.resolve(pkg.name)), realpathSync(path.join(root, 'src', 'index.js')));
    for (const [dep, version] of Object.entries(item.dependencies)) {
      const depPkg = workspaceNames.get(dep);
      assert.ok(depPkg, 'dependency must be a workspace package: ' + dep);
      assert.equal(depPkg.version, version, dep + ' must be pinned to the workspace version');
    }
  }
  for (const item of K2) {
    assert.ok(globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map((file) => file.split(path.sep).join('/'))
      .includes(item.dir + '/test/' + (item.name === 'engram-schema-registry' ? 'schema-registry-adversarial.test.js'
        : item.name === 'engram-gam-graph' ? 'gam-graph-adversarial.test.js' : 'write-gate-adversarial.test.js')), 'root test glob must include the adversarial tests of ' + item.name);
  }
});
