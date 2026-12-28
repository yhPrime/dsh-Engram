// plan: K5a package-boundary checks for engram-embedding-local and engram-index-engine:
// manifests/LICENSE/README/files allowlists, local-only dependency closure, export surface,
// per-file import boundary, frozen contracts (4 + 16 methods, K5_CONTRACTS), real npm pack
// contents/metadata, extracted-tarball smoke with only the two K5a tarballs, root workspace /
// lockfile / node_modules links and root test glob. No src is modified by this file.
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const PACKAGES = [
  { dir: 'packages/system/embedding-local', name: 'engram-embedding-local', version: '0.1.0-k5.0', src: ['embedding-local.js', 'index.js', 'plugin.js'] },
  { dir: 'packages/system/index-engine', name: 'engram-index-engine', version: '0.1.0-k11.0', src: ['index-engine.js', 'index-projector.js', 'index-schema.js', 'index.js', 'plugin.js', 'semantic-field.js'] },
];
const DEPENDENCIES = {
  'engram-embedding-local': { 'engram-contracts': '0.1.0-k11.0', 'engram-feature-switch-hub': '0.1.0-k3.0' },
  'engram-index-engine': {
    'engram-content-fs': '0.1.0-k1.0', 'engram-contracts': '0.1.0-k11.0', 'engram-embedding-local': '0.1.0-k5.0',
    'engram-feature-switch-hub': '0.1.0-k3.0', 'engram-gam-graph': '0.1.0-k2.0', 'engram-sqlite-store': '0.1.0-k1.0',
  },
};
const EXPECTED_EXPORTS = {
  'engram-embedding-local': [
    'EMBEDDING_LOCAL_SERVICE', 'EMBEDDING_SWITCHES', 'EmbeddingLocal', 'EmbeddingLocalError',
    'HASH_EMBEDDING_DIMENSION', 'HASH_EMBEDDING_MODEL_ID', 'HASH_EMBEDDING_PROVIDER',
    'cosineSimilarity', 'createHashEmbeddingProvider', 'embeddingLocalPlugin', 'featureWeights',
    'hashEmbedding', 'lexicalTerms', 'registerEmbeddingDefinition',
  ].sort(),
  'engram-index-engine': [
    'INDEX_ENGINE_SERVICE', 'INDEX_SWITCHES', 'IndexEngine', 'IndexEngineError',
    'indexEnginePlugin', 'registerIndexDefinition',
  ].sort(),
};
const IMPORTS = {
  'engram-embedding-local': {
    'embedding-local.js': { builtins: [], bare: [], relative: [] },
    'index.js': { builtins: [], bare: [], relative: ['./embedding-local.js', './plugin.js'] },
    'plugin.js': { builtins: [], bare: [], relative: ['./embedding-local.js'] },
  },
  'engram-index-engine': {
    'index-engine.js': { builtins: ['node:fs', 'node:path'], bare: ['engram-embedding-local'], relative: ['./index-projector.js', './index-schema.js', './semantic-field.js'] },
    'index-projector.js': { builtins: [], bare: [], relative: ['./index-schema.js'] },
    'index-schema.js': { builtins: [], bare: [], relative: [] },
    'index.js': { builtins: [], bare: [], relative: ['./index-engine.js', './plugin.js'] },
    'plugin.js': { builtins: [], bare: [], relative: ['./index-engine.js'] },
    'semantic-field.js': { builtins: ['node:crypto'], bare: [], relative: [] },
  },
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k5a-pack-'));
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

test('the two K5a packages are MIT workspace members with exact local-only manifests, allowlists and own LICENSE', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  for (const item of PACKAGES) {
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
    assert.deepEqual(pkg.dependencies, DEPENDENCIES[item.name], item.name + ' must declare only its exact local dependencies');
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
    assert.deepEqual(srcFiles, [...item.src].sort(), item.name + ' src snapshot');
    assert.equal(pkg.scripts && pkg.scripts.test, 'node --test "test/*.test.js"');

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
    assert.ok(statSync(readmePath).isFile());
  }
  const embeddingReadme = readFileSync(path.join(rootOf(PACKAGES[0]), 'README.md'), 'utf8');
  assert.match(embeddingReadme, /engram-hash-ngram-v1/);
  assert.match(embeddingReadme, /not a neural semantic model/);
  const indexReadme = readFileSync(path.join(rootOf(PACKAGES[1]), 'README.md'), 'utf8');
  assert.match(indexReadme, /CandidateRef/);
  assert.match(indexReadme, /syncPending\(options\?\)/);
});

test('shipped K5a sources stay inside the package with an allowlisted, dependency-declared import boundary', () => {
  for (const item of PACKAGES) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    const srcRoot = path.join(root, 'src');
    for (const rel of item.src) {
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
      const expected = IMPORTS[item.name][rel];
      assert.deepEqual([...builtins].sort(), expected.builtins, item.name + '/' + rel + ' builtin import set');
      assert.deepEqual([...bare].sort(), expected.bare, item.name + '/' + rel + ' bare import set');
      assert.deepEqual([...relative].sort(), expected.relative, item.name + '/' + rel + ' relative import set');
      if (count === 0) assert.deepEqual(expected, { builtins: [], bare: [], relative: [] }, rel + ' imports nothing');
      for (const specifier of bare) assert.ok(Object.hasOwn(pkg.dependencies, specifier), item.name + ' imports undeclared dependency ' + specifier);
      for (const specifier of relative) {
        const resolved = path.resolve(srcRoot, specifier);
        const inside = path.relative(srcRoot, resolved);
        assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside), item.name + ' -> ' + specifier + ' must stay in src');
        assert.ok(existsSync(resolved), item.name + ' -> ' + specifier + ' must exist');
      }
    }
    // No remote/network/model-download or disclosure code is present in these slices.
    for (const rel of item.src) {
      const code = readFileSync(path.join(srcRoot, ...rel.split('/')), 'utf8');
      assert.doesNotMatch(code, /\b(?:fetch|https?|XMLHttpRequest|WebSocket)\b/, item.name + '/' + rel + ' must not perform network calls');
    }
  }
});

test('public K5a export surfaces resolve by package name, match by-path imports and block deep imports', async () => {
  const modules = {};
  for (const item of PACKAGES) {
    const byName = await import(item.name);
    modules[item.name] = byName;
    assert.deepEqual(Object.keys(byName).sort(), EXPECTED_EXPORTS[item.name], item.name + ' export surface');
    assert.equal('default' in byName, false, item.name + ' must not grow a default export');
    const byPath = await import(pathToFileURL(path.join(rootOf(item), 'src', 'index.js')).href);
    assert.deepEqual(Object.keys(byName).sort(), Object.keys(byPath).sort());
    for (const key of Object.keys(byName)) assert.equal(byName[key], byPath[key], item.name + ' export identity: ' + key);
    for (const deep of ['src/index.js', 'src/' + item.src[0], 'package.json']) {
      await assert.rejects(() => import(item.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', item.name + ' deep import ' + deep);
    }
  }
  const embedding = modules['engram-embedding-local'];
  const index = modules['engram-index-engine'];
  assert.equal(embedding.EMBEDDING_LOCAL_SERVICE, 'embeddingLocal');
  assert.equal(embedding.embeddingLocalPlugin.name, 'embedding-local');
  assert.deepEqual(embedding.embeddingLocalPlugin.inject, ['featureSwitches']);
  assert.equal(embedding.HASH_EMBEDDING_MODEL_ID, 'engram-hash-ngram-v1');
  assert.equal(embedding.HASH_EMBEDDING_DIMENSION, 256);
  assert.equal(embedding.EMBEDDING_SWITCHES.length, 1);
  assert.equal(embedding.EMBEDDING_SWITCHES[0].id, 'retrieval.embedding');
  assert.equal(embedding.EMBEDDING_SWITCHES[0].owner, 'embedding-local');
  assert.equal(embedding.EMBEDDING_SWITCHES[0].default, true);
  assert.equal(index.INDEX_ENGINE_SERVICE, 'indexEngine');
  assert.equal(index.indexEnginePlugin.name, 'index-engine');
  assert.deepEqual(index.indexEnginePlugin.inject, ['sqliteStore', 'gamGraph', 'embeddingLocal', 'featureSwitches', 'contentFs']);
  assert.equal(index.INDEX_SWITCHES.length, 1);
  assert.equal(index.INDEX_SWITCHES[0].id, 'retrieval.index');
  assert.equal(index.INDEX_SWITCHES[0].owner, 'index-engine');
  assert.equal(index.INDEX_SWITCHES[0].default, true);

  const contracts = await import('engram-contracts');
  assert.deepEqual(contracts.EMBEDDING_LOCAL_CONTRACT, { id: 'engram.embedding.local', version: '1.0.0' });
  assert.deepEqual(contracts.INDEX_ENGINE_CONTRACT, { id: 'engram.index', version: '1.1.0' });
  assert.ok(Object.isFrozen(contracts.EMBEDDING_LOCAL_CONTRACT));
  assert.ok(Object.isFrozen(contracts.INDEX_ENGINE_CONTRACT));
  assert.deepEqual([...contracts.EMBEDDING_LOCAL_METHODS], ['embed', 'embedMany', 'similarity', 'status']);
  assert.deepEqual([...contracts.INDEX_ENGINE_METHODS], [
    'upsert', 'remove', 'clear', 'rebuild', 'search', 'searchLexical', 'searchSemantic', 'expandNeighbors', 'stats',
    'syncPending', 'syncNode', 'status', 'rebuildAndVerify', 'semanticObserve', 'semanticStep', 'semanticStatus',
  ]);
  assert.equal(contracts.EMBEDDING_LOCAL_METHODS.length, 4);
  assert.equal(contracts.INDEX_ENGINE_METHODS.length, 16);
  assert.ok(Object.isFrozen(contracts.EMBEDDING_LOCAL_METHODS));
  assert.ok(Object.isFrozen(contracts.INDEX_ENGINE_METHODS));
  assert.throws(() => { contracts.EMBEDDING_LOCAL_METHODS.push('extra'); }, TypeError);
  assert.throws(() => { contracts.INDEX_ENGINE_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(contracts.K5_CONTRACTS.map((entry) => entry.id), ['engram.embedding.local', 'engram.index', 'engram.disclosure']);
  assert.ok(Object.isFrozen(contracts.K5_CONTRACTS));
  for (const group of [contracts.K1_CONTRACTS, contracts.K2_CONTRACTS, contracts.K3_CONTRACTS, contracts.K4_CONTRACTS]) {
    assert.equal(group.includes(contracts.EMBEDDING_LOCAL_CONTRACT), false);
    assert.equal(group.includes(contracts.INDEX_ENGINE_CONTRACT), false);
  }
  assert.deepEqual(Object.getOwnPropertyNames(embedding.EmbeddingLocal.prototype).sort(), ['constructor', ...contracts.EMBEDDING_LOCAL_METHODS].sort());
  assert.deepEqual(Object.getOwnPropertyNames(index.IndexEngine.prototype).sort(), ['constructor', ...contracts.INDEX_ENGINE_METHODS].sort());
  for (const method of contracts.EMBEDDING_LOCAL_METHODS) assert.equal(typeof embedding.EmbeddingLocal.prototype[method], 'function', 'embedding.' + method);
  for (const method of contracts.INDEX_ENGINE_METHODS) assert.equal(typeof index.IndexEngine.prototype[method], 'function', 'index.' + method);
});

test('npm pack each K5a package: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
  for (const item of PACKAGES) {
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

test('extracted K5a tarballs import and run a retrieval cycle without any non-K5a package available', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k5a-extract-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'engram-k5a-extract-db-'));
  let store;
  t.after(() => {
    try { store?.close(); } catch { /* already closed */ }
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
  for (const item of PACKAGES) {
    const { entries } = await getPack(item);
    writeEntries(path.join(extracted, 'node_modules', item.name), entries);
  }
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-contracts')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-kernel')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-sqlite-store')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-embedding-local', 'node_modules')), false);
  const nodeModules = path.join(extracted, 'node_modules');
  const embMod = await import(pathToFileURL(path.join(nodeModules, 'engram-embedding-local', 'src', 'index.js')).href);
  const idxMod = await import(pathToFileURL(path.join(nodeModules, 'engram-index-engine', 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(embMod).sort(), EXPECTED_EXPORTS['engram-embedding-local']);
  assert.deepEqual(Object.keys(idxMod).sort(), EXPECTED_EXPORTS['engram-index-engine']);

  store = new SqliteStore({ dataRoot });
  const graph = new GamGraph(store);
  graph.ensureSchema();
  const switches = { isEnabled: (id) => id === 'retrieval.index' || id === 'retrieval.embedding' };
  const embedding = new embMod.EmbeddingLocal({ switches });
  assert.equal(embedding.status().available, true);
  assert.equal(embedding.status().modelId, 'engram-hash-ngram-v1');
  const engine = new idxMod.IndexEngine({ store, graph, embedding, switches, contentFs: { dataRoot } });
  graph.createNode({ id: 'pack-mem', typeId: 'memory.fact', schemaVersion: 1, state: 'active', data: { text: 'packed tarball smoke 关闭句柄', tags: ['pack'] } });
  const revHash = 'd'.repeat(64);
  graph.createNode({ id: 'pack-skill', typeId: 'skill.entry', schemaVersion: 1, state: 'active', data: { name: 'Packed skill', description: 'smoke', revHash, tags: ['pack'] } });
  const dir = path.join(dataRoot, 'content', 'skills', 'pack-skill', revHash);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'SKILL.md'), 'Packed skill body mentions okapi.');
  assert.deepEqual(engine.rebuild(), { indexed: 2, vectors: 2 });
  const lex = engine.searchLexical('关闭句柄');
  assert.equal(lex[0].nodeId, 'pack-mem');
  assert.equal(lex.every((item) => Object.keys(item).sort().join() === 'nodeId,reason,score' && Object.isFrozen(item)), true);
  const sem = engine.searchSemantic('关闭句柄');
  assert.equal(sem.status, 'ok');
  assert.equal(sem.modelId, 'engram-hash-ngram-v1');
  assert.equal(sem.candidates[0].nodeId, 'pack-mem');
  const fused = engine.search('关闭句柄');
  assert.equal(fused.status, 'ok');
  assert.ok(fused.candidates.some((item) => item.nodeId === 'pack-mem'));
  assert.ok(engine.searchLexical('okapi').some((item) => item.nodeId === 'pack-skill'));
  assert.equal(engine.upsert({ nodeId: 'pack-extra', typeId: 'memory.fact', schemaVersion: 1, state: 'active', text: 'packed extra doc' }).vector, true);
  assert.equal(engine.stats().total, 3);
  assert.equal(engine.stats().vectorsReady, 3);
  assert.equal(engine.remove('pack-extra'), true);
  assert.equal(engine.clear(), 2);
  assert.equal(engine.stats().total, 0);
});

test('root workspaces, lockfile, node_modules links and the test glob agree for both K5a packages', () => {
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
  for (const item of PACKAGES) assert.ok(dirs.includes(item.dir), item.dir + ' must be a workspace member');
  const workspaceNames = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    workspaceNames.set(pkg.name, pkg);
  }
  const expectedKeys = new Set(['', ...dirs, ...dirs.map((dir) => 'node_modules/' + JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8')).name)]);
  assert.deepEqual(Object.keys(lock.packages).filter((key) => !expectedKeys.has(key)), [],
    'package-lock must contain only workspace packages and their local links, no third-party entries');

  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  for (const item of PACKAGES) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    const locked = lock.packages[item.dir];
    assert.ok(locked, 'package-lock.json is missing ' + item.dir);
    assert.equal(locked.name, pkg.name);
    assert.equal(locked.version, pkg.version);
    assert.equal(locked.license, 'MIT');
    assert.deepEqual(locked.dependencies, DEPENDENCIES[item.name]);
    assert.deepEqual(locked.engines, { node: '>=24' });
    assert.equal(locked.resolved, undefined, 'workspace entry must not point at a registry tarball');
    assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: item.dir, link: true });
    for (const [dep, version] of Object.entries(DEPENDENCIES[item.name])) {
      const depPkg = workspaceNames.get(dep);
      assert.ok(depPkg, 'dependency must be a workspace package: ' + dep);
      assert.equal(depPkg.version, version, dep + ' must be pinned to the workspace version');
    }
    assert.equal(realpathSync(path.join(REPO_ROOT, 'node_modules', pkg.name)), realpathSync(root));
    assert.equal(realpathSync(requireFromRoot.resolve(pkg.name)), realpathSync(path.join(root, 'src', 'index.js')));
    assert.equal(existsSync(path.join(root, 'node_modules')), false, pkg.name + ' must not ship its own node_modules');
  }
  const tests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map((file) => toPosix(file));
  assert.ok(tests.includes('packages/system/embedding-local/test/embedding-local-adversarial.test.js'), 'root test glob must include the K5a embedding adversarial tests');
  assert.ok(tests.includes('packages/system/index-engine/test/index-engine-adversarial.test.js'), 'root test glob must include the K5a index adversarial tests');
  assert.ok(tests.includes('packages/system/index-engine/test/k5a-package-boundary.test.js'), 'root test glob must include this boundary file');
});
