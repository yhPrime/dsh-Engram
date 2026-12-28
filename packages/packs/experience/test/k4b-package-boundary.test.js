// plan: K4b package-boundary checks for packages/packs/experience (engram-experience-pack):
// manifest/LICENSE/README/files allowlist, local-only dependency pins, import boundary, exported
// surface and frozen contract method table (13), real npm pack contents/metadata, an extracted-tarball
// lifecycle smoke over the packed local dependency closure, and root workspace/lockfile/node_modules/
// test-glob wiring. README boundary statements are asserted here (trusted writeGate lower-level API).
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
const ITEM = { dir: 'packages/packs/experience', name: 'engram-experience-pack', version: '0.1.0-k4.0', src: ['experience-distill.js', 'experience-growth.js', 'experience-pack.js', 'experience-stock-cluster.js', 'experience-stock-disposition.js', 'index.js', 'plugin.js'] };
const DEPENDENCIES = {
  'engram-contracts': '0.1.0-k11.0',
  'engram-feature-switch-hub': '0.1.0-k3.0',
  'engram-gam-graph': '0.1.0-k2.0',
  'engram-governance': '0.1.0-k11.0',
  'engram-schema-registry': '0.1.0-k2.0',
  'engram-sqlite-store': '0.1.0-k1.0',
  'engram-write-gate': '0.1.0-k2.0',
};
const PACK_CLOSURE = [
  ITEM,
  { dir: 'packages/contracts', name: 'engram-contracts' },
  { dir: 'packages/system/feature-switch-hub', name: 'engram-feature-switch-hub' },
  { dir: 'packages/system/gam-graph', name: 'engram-gam-graph' },
  { dir: 'packages/system/governance', name: 'engram-governance' },
  { dir: 'packages/system/schema-registry', name: 'engram-schema-registry' },
  { dir: 'packages/system/sqlite-store', name: 'engram-sqlite-store' },
  { dir: 'packages/system/write-gate', name: 'engram-write-gate' },
  { dir: 'packages/engram-kernel', name: 'engram-kernel' },
];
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k4b-pack-'));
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
    assert.equal(result.status, 0, 'npm pack failed for ' + label + ' (status ' + result.status + '):' + String.fromCharCode(10) + result.stderr);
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

// Read top-level import/export-from specifiers from single-line ESM statements after dropping
// line comments; deliberately avoids any regex so the boundary check itself stays easy to audit.
function importSpecifiers(source) {
  const specs = [];
  for (const rawLine of source.split(String.fromCharCode(10))) {
    const line = rawLine.trim();
    if (line.startsWith('//')) continue;
    const isImport = line.startsWith('import ');
    const isReexport = line.startsWith('export ') && line.includes(' from ');
    if (!isImport && !isReexport) continue;
    let tail = null;
    if (isReexport) tail = line.slice(line.indexOf(' from ') + 6).trim();
    else {
      const rest = line.slice(7).trim();
      if (rest.startsWith('\'') || rest.startsWith('"')) tail = rest;
      else if (line.includes(' from ')) tail = line.slice(line.indexOf(' from ') + 6).trim();
    }
    if (tail === null) continue;
    const quote = tail[0];
    assert.ok(quote === '\'' || quote === '"', 'import specifier must be a quoted string: ' + line);
    specs.push(tail.slice(1, tail.indexOf(quote, 1)));
  }
  return specs;
}

test('engram-experience-pack is an MIT workspace package with exact local-only pins, allowlists, own LICENSE and real README', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  assert.equal(pkg.name, ITEM.name);
  assert.equal(pkg.version, ITEM.version);
  assert.equal(pkg.private, true);
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.type, 'module');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined, 'a main field would bypass the exports map');
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.deepEqual(pkg.dependencies, DEPENDENCIES, 'only the seven local workspace dependencies may be declared');
  for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies',
    'bundleDependencies', 'overrides', 'workspaces']) {
    assert.equal(pkg[field], undefined, 'engram-experience-pack must not declare ' + field);
  }
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    assert.ok(version.startsWith('0.1.0-k'), 'dependency range must be an exact local workspace version: ' + dep);
    assert.equal(workspaceVersions.get(dep), version, 'dependency pin must equal the workspace package version: ' + dep);
  }
  assert.ok(Array.isArray(pkg.files), 'files must be an explicit allowlist');
  assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src']);
  for (const entry of pkg.files) {
    assert.ok(!path.isAbsolute(entry) && !entry.includes(String.fromCharCode(92)) && !entry.split('/').includes('..'), entry);
    assert.ok(!entry.includes('*'), 'files must not use globs: ' + entry);
    assert.ok(existsSync(path.join(root, ...entry.split('/'))), 'files entry missing: ' + entry);
  }
  const srcFiles = walk(path.join(root, 'src')).map((file) => toPosix(path.relative(path.join(root, 'src'), file))).sort();
  assert.deepEqual(srcFiles, [...ITEM.src].sort(), 'src snapshot');

  const licensePath = path.join(root, 'LICENSE');
  assert.ok(existsSync(licensePath), 'engram-experience-pack must ship its own LICENSE');
  const license = readFileSync(licensePath, 'utf8');
  assert.ok(license.startsWith('MIT License'), 'LICENSE must be the MIT license');
  assert.ok(license.includes('Copyright (c) 2026 yhPrime'));
  assert.ok(license.includes('Permission is hereby granted, free of charge'));
  assert.ok(license.includes('THE SOFTWARE IS PROVIDED "AS IS"'));
  assert.ok(license.length > 900, 'the full MIT text, not a stub, is expected');
  assert.equal(license, readFileSync(path.join(REPO_ROOT, 'LICENSE'), 'utf8'), 'the package LICENSE must match the root MIT text');

  const readmePath = path.join(root, 'README.md');
  const readme = readFileSync(readmePath, 'utf8');
  assert.ok(readme.length > 500, 'README must be real');
  assert.equal(statSync(readmePath).isFile(), true);
  for (const phrase of [
    'experience.lesson', 'experience.pack', 'expectedRevision', 'independenceKey',
    'superseded-by', 'candidate', 'verified', 'weakened', 'stale', 'superseded', 'retired',
    'EXPERIENCE_FEATURE_DISABLED', 'EXPERIENCE_INVALID', 'EXPERIENCE_NODE_NOT_FOUND', 'EXPERIENCE_WRONG_TYPE',
    'EXPERIENCE_STATE_INVALID', 'EXPERIENCE_EVIDENCE_REQUIRED', 'EXPERIENCE_OUTCOME_REQUIRED', 'EXPERIENCE_SCHEMA_CONFLICT',
    'experiencePack', 'attachEvidence', 'recordOutcome', 'neutral',
  ]) assert.ok(readme.includes(phrase), 'README must document: ' + phrase);
  // README Boundary section: direct writeGate is trusted lower-level; product code must use the pack.
  assert.ok(readme.includes('Direct `writeGate.submit` is the lower-level trusted write API'), 'README names the trusted writeGate boundary');
  assert.ok(readme.includes('does not run Experience Pack'), 'README says writeGate skips the domain gates');
  assert.ok(readme.includes('must call `experiencePack` methods'), 'README requires product code to call experiencePack');
  assert.ok(readme.includes('No automatic extraction'), 'README disclaims automatic extraction/retrieval');
  assert.ok(readme.includes('No UI'), 'README disclaims any UI');
  assert.ok(readme.includes('local workspace packages only'), 'README pins the local-only dependency boundary');
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
});

test('shipped K4b sources stay inside the package with the allowlisted import boundary', () => {
  const expected = {
    'experience-distill.js': { builtins: ['node:crypto'], bare: [], relative: [] },
    'experience-growth.js': { builtins: ['node:crypto'], bare: [], relative: [] },
    'experience-stock-cluster.js': { builtins: ['node:crypto'], bare: [], relative: [] },
    'experience-stock-disposition.js': { builtins: ['node:crypto'], bare: [], relative: ['./experience-stock-cluster.js'] },
    'experience-pack.js': { builtins: [], bare: [], relative: ['./experience-distill.js', './experience-growth.js'] },
    'plugin.js': { builtins: ['node:util'], bare: [], relative: ['./experience-pack.js'] },
    'index.js': { builtins: [], bare: [], relative: ['./experience-distill.js', './experience-growth.js', './experience-pack.js', './experience-stock-cluster.js', './experience-stock-disposition.js', './plugin.js'] },
  };
  const srcRoot = path.join(rootOf(ITEM), 'src');
  for (const rel of ITEM.src) {
    const raw = readFileSync(path.join(srcRoot, ...rel.split('/')), 'utf8');
    const code = raw.split(String.fromCharCode(10)).filter((line) => !line.trim().startsWith('//')).join(String.fromCharCode(10));
    assert.equal(code.includes('require('), false, rel + ' must not use require');
    assert.equal(code.includes('import('), false, rel + ' must not use dynamic import');
    const builtins = new Set(); const bare = new Set(); const relative = new Set();
    const specs = importSpecifiers(code);
    for (const specifier of specs) {
      if (specifier.startsWith('node:')) { builtins.add(specifier); continue; }
      if (specifier.startsWith('./')) { relative.add(specifier); continue; }
      assert.ok(!specifier.startsWith('.') && !specifier.startsWith('/'), rel + ' -> ' + specifier + ' must not escape the package');
      bare.add(specifier);
    }
    assert.deepEqual([...builtins].sort(), expected[rel].builtins, rel + ' builtin import set');
    assert.deepEqual([...bare].sort(), expected[rel].bare, rel + ' bare import set');
    assert.deepEqual([...relative].sort(), expected[rel].relative, rel + ' relative import set');
    for (const specifier of relative) {
      const resolved = path.resolve(srcRoot, specifier);
      const inside = path.relative(srcRoot, resolved);
      assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside), rel + ' -> ' + specifier + ' must stay in src');
      assert.ok(existsSync(resolved), rel + ' -> ' + specifier + ' must exist');
    }
  }
});

test('public K4b export surface resolves by package name, matches by-path imports, blocks deep imports and freezes the 13-method contract table', async () => {
  const mod = await import('engram-experience-pack');
  const expectedKeys = ['EXPERIENCE_PACK_SERVICE', 'EXPERIENCE_SCHEMA_VERSION', 'EXPERIENCE_SWITCHES', 'EXPERIENCE_TYPE_DEFINITION',
    'EXPERIENCE_TYPE_ID', 'ExperiencePack', 'ExperiencePackError', 'experiencePackPlugin', 'registerExperienceDefinition',
    'EXPERIENCE_DISTILL_POLICY_VERSION', 'EXPERIENCE_DISTILL_ROUTES', 'EXPERIENCE_DISTILL_EMBEDDING_GRAY',
    'EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE', 'assessDistillCandidate',
    'EXPERIENCE_GROWTH_POLICY_VERSION', 'EXPERIENCE_GROWTH_ACTOR', 'EXPERIENCE_GROWTH_REQUIRED_SUPPORTS',
    'experienceGrowthDecision', 'experienceGrowthReviewId',
    'EXPERIENCE_DISTILL_SOURCE_ROLES', 'experienceDistillSourceTexts',
    'EXPERIENCE_STOCK_CLUSTER_VERSION', 'EXPERIENCE_STOCK_FAMILIES', 'EXPERIENCE_STOCK_NEAR_THRESHOLD',
    'canonicalStockText', 'stockTitleTokens', 'stockFamilyOf', 'clusterExperienceStock',
    'EXPERIENCE_DISPOSITION_VERSION', 'EXPERIENCE_E7_SIGNOFF_VERSION', 'EXPERIENCE_SNAPSHOT_VERSION',
    'EXPERIENCE_STOCK_DISPOSITIONS', 'EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS', 'canonicalDispositionJson',
    'experienceDataDigest', 'experienceClusterDigest', 'dispositionLedgerDigest', 'applyReceiptDigest',
    'buildStockSnapshot', 'buildDispositionTemplate', 'validateDispositionLedger', 'buildDispositionPlan', 'buildSignoffReport'];
  assert.deepEqual(Object.keys(mod).sort(), [...expectedKeys].sort(), 'engram-experience-pack export surface');
  assert.equal('default' in mod, false, 'engram-experience-pack must not grow a default export');
  const byPath = await import(pathToFileURL(path.join(rootOf(ITEM), 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), Object.keys(byPath).sort());
  for (const key of Object.keys(mod)) assert.equal(mod[key], byPath[key], 'export identity: ' + key);
  for (const deep of ['src/index.js', 'src/experience-pack.js', 'src/plugin.js', 'package.json']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import ' + deep);
  }
  assert.equal(mod.EXPERIENCE_PACK_SERVICE, 'experiencePack');
  assert.equal(mod.EXPERIENCE_TYPE_ID, 'experience.lesson');
  assert.equal(mod.EXPERIENCE_SCHEMA_VERSION, 1);
  assert.equal(mod.EXPERIENCE_SWITCHES.length, 10);
  assert.equal(mod.experiencePackPlugin.name, 'experience-pack');
  assert.deepEqual(mod.experiencePackPlugin.inject, ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore']);
  assert.equal(typeof mod.experiencePackPlugin.apply, 'function');
  assert.equal(typeof mod.registerExperienceDefinition, 'function');
  assert.equal(new mod.ExperiencePackError('EXPERIENCE_INVALID').code, 'EXPERIENCE_INVALID');
  assert.equal(new mod.ExperiencePackError('EXPERIENCE_INVALID').name, 'ExperiencePackError');
  assert.ok(new mod.ExperiencePackError('EXPERIENCE_INVALID') instanceof Error);

  const contracts = await import('engram-contracts');
  assert.deepEqual(contracts.EXPERIENCE_PACK_CONTRACT, { id: 'engram.experience', version: '1.0.0' });
  assert.ok(contracts.K4_CONTRACTS.includes(contracts.EXPERIENCE_PACK_CONTRACT));
  assert.ok(contracts.K4_CONTRACTS.includes(contracts.MEMORY_PACK_CONTRACT));
  assert.deepEqual(contracts.K4_CONTRACTS.slice(0, 2).map((entry) => entry.id), ['engram.memory', 'engram.experience']);
  assert.ok(Object.isFrozen(contracts.EXPERIENCE_PACK_CONTRACT));
  assert.ok(Object.isFrozen(contracts.K4_CONTRACTS));
  assert.ok(Object.isFrozen(contracts.MEMORY_PACK_CONTRACT));
  const expectedMethods = ['capture', 'get', 'list', 'verify', 'activate', 'weaken', 'stale', 'reactivate',
    'supersede', 'retire', 'addSource', 'attachEvidence', 'recordOutcome'];
  assert.equal(contracts.EXPERIENCE_PACK_METHODS.length, 13);
  assert.deepEqual([...contracts.EXPERIENCE_PACK_METHODS], expectedMethods);
  assert.ok(Object.isFrozen(contracts.EXPERIENCE_PACK_METHODS));
  assert.throws(() => { contracts.EXPERIENCE_PACK_METHODS.push('extra'); }, TypeError);
  const prototypeNames = Object.getOwnPropertyNames(mod.ExperiencePack.prototype).sort();
  assert.deepEqual(prototypeNames, ['constructor', ...expectedMethods].sort(), 'ExperiencePack.prototype must be exactly the frozen 13-method contract table plus constructor');
  for (const method of contracts.EXPERIENCE_PACK_METHODS) assert.equal(typeof mod.ExperiencePack.prototype[method], 'function', 'ExperiencePack.prototype.' + method);
  assert.equal(Object.getOwnPropertySymbols(mod.ExperiencePack.prototype).length, 0);
});

test('npm pack engram-experience-pack: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  const { info, tarball, entries } = await getPack(ITEM);
  const expected = ['LICENSE', 'README.md', 'package.json', ...ITEM.src.map((file) => 'src/' + file)].sort();
  const tarPaths = [...entries.keys()].sort();
  assert.deepEqual(tarPaths, expected, 'engram-experience-pack tarball paths');
  assert.deepEqual(info.files.map((file) => file.path).sort(), expected, 'npm pack --json file list');
  for (const pathInPack of tarPaths) {
    assert.ok(!/(^|\/)(?:\.git|\.release|node_modules|_tmp|备份|backups?|test|coverage|dist|\.exp)(\/|$)/i.test(pathInPack), 'pack contains a local artifact: ' + pathInPack);
    assert.ok(!pathInPack.includes(String.fromCharCode(92)) && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack), 'unsafe tar path: ' + pathInPack);
    assert.ok(!pathInPack.endsWith('.tgz') && !pathInPack.endsWith('.log') && !pathInPack.endsWith('.tmp'));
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
  assert.ok(!tarPaths.some((file) => file.startsWith('test/')), 'tests must not be packed');
});

test('extracted K4b tarballs run a full Experience Pack lifecycle using only the packed local dependency closure', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k4b-extract-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'engram-k4b-extract-db-'));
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
  for (const item of PACK_CLOSURE) {
    const { entries } = await getPack(item);
    writeEntries(path.join(extracted, 'node_modules', item.name), entries);
  }
  const nodeModules = path.join(extracted, 'node_modules');
  const mod = (name, ...rest) => import(pathToFileURL(path.join(nodeModules, name, ...rest)).href);
  const sqliteMod = await mod('engram-sqlite-store', 'src', 'index.js');
  const graphMod = await mod('engram-gam-graph', 'src', 'index.js');
  const schemaMod = await mod('engram-schema-registry', 'src', 'index.js');
  const gateMod = await mod('engram-write-gate', 'src', 'index.js');
  const govMod = await mod('engram-governance', 'src', 'index.js');
  const hubMod = await mod('engram-feature-switch-hub', 'src', 'index.js');
  const kernelMod = await mod('engram-kernel', 'src', 'index.js');
  const expMod = await mod('engram-experience-pack', 'src', 'index.js');
  assert.deepEqual(Object.keys(expMod).sort(), ['EXPERIENCE_PACK_SERVICE', 'EXPERIENCE_SCHEMA_VERSION', 'EXPERIENCE_SWITCHES', 'EXPERIENCE_TYPE_DEFINITION',
    'EXPERIENCE_TYPE_ID', 'ExperiencePack', 'ExperiencePackError', 'experiencePackPlugin', 'registerExperienceDefinition',
    'EXPERIENCE_DISTILL_POLICY_VERSION', 'EXPERIENCE_DISTILL_ROUTES', 'EXPERIENCE_DISTILL_EMBEDDING_GRAY',
    'EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE', 'assessDistillCandidate',
    'EXPERIENCE_GROWTH_POLICY_VERSION', 'EXPERIENCE_GROWTH_ACTOR', 'EXPERIENCE_GROWTH_REQUIRED_SUPPORTS',
    'experienceGrowthDecision', 'experienceGrowthReviewId',
    'EXPERIENCE_DISTILL_SOURCE_ROLES', 'experienceDistillSourceTexts',
    'EXPERIENCE_STOCK_CLUSTER_VERSION', 'EXPERIENCE_STOCK_FAMILIES', 'EXPERIENCE_STOCK_NEAR_THRESHOLD',
    'canonicalStockText', 'stockTitleTokens', 'stockFamilyOf', 'clusterExperienceStock',
    'EXPERIENCE_DISPOSITION_VERSION', 'EXPERIENCE_E7_SIGNOFF_VERSION', 'EXPERIENCE_SNAPSHOT_VERSION',
    'EXPERIENCE_STOCK_DISPOSITIONS', 'EXPERIENCE_STOCK_FORBIDDEN_DISPOSITIONS', 'canonicalDispositionJson',
    'experienceDataDigest', 'experienceClusterDigest', 'dispositionLedgerDigest', 'applyReceiptDigest',
    'buildStockSnapshot', 'buildDispositionTemplate', 'validateDispositionLedger', 'buildDispositionPlan', 'buildSignoffReport'].sort());

  store = new sqliteMod.SqliteStore({ dataRoot });
  const graph = new graphMod.GamGraph(store);
  graph.ensureSchema();
  store.migrate([gateMod.WRITE_GATE_MIGRATION, hubMod.FEATURE_SWITCH_MIGRATION, govMod.GOVERNANCE_MIGRATION]);
  const schemas = new schemaMod.SchemaRegistry();
  const manifest = new kernelMod.FeatureSwitchManifest();
  const switches = new hubMod.FeatureSwitchHub({ store, manifest });
  expMod.registerExperienceDefinition(schemas, switches);
  assert.equal(schemas.has('experience.lesson', 1), true);
  assert.equal(switches.isEnabled('experience.pack'), true);
  assert.equal(switches.isEnabled('experience.capture'), true);
  assert.doesNotThrow(() => expMod.registerExperienceDefinition(schemas, switches));
  assert.equal(switches.snapshot().length, 10);
  const gate = new gateMod.WriteGate({ store, schemas, graph });
  const governance = new govMod.GovernanceStore(store);
  const experience = new expMod.ExperiencePack({ gate, schemaRegistry: schemas, graph, governance, switches, store });

  const candidate = experience.capture({ text: 'packed experience', title: 'packed', theme: 'pack' });
  assert.equal(candidate.typeId, 'experience.lesson');
  assert.equal(candidate.schemaVersion, 1);
  assert.equal(candidate.state, 'candidate');
  const sourceA = governance.addSource({ kind: 'manual', uri: 'packed://a' });
  const sourceB = governance.addSource({ kind: 'manual', uri: 'packed://b' });
  assert.equal(experience.attachEvidence({ nodeId: candidate.id, sourceId: sourceA.id }).stance, 'supports');
  assert.equal(experience.attachEvidence({ nodeId: candidate.id, sourceId: sourceB.id }).nodeId, candidate.id);
  assert.equal(experience.recordOutcome({ nodeId: candidate.id, outcome: 'helped' }).feedback.outcome, 'helped');
  let current = experience.verify({ nodeId: candidate.id, expectedRevision: 1 });
  assert.equal(current.state, 'verified');
  current = experience.activate({ nodeId: candidate.id, expectedRevision: current.revision });
  assert.equal(current.state, 'active');
  const hurt = experience.recordOutcome({ nodeId: candidate.id, outcome: 'hurt', note: 'packed hurt' });
  assert.equal(hurt.node.state, 'weakened');
  current = experience.reactivate({ nodeId: candidate.id, expectedRevision: hurt.node.revision });
  assert.equal(current.state, 'active');
  const replacement = experience.capture({ text: 'packed replacement', title: 'packed replacement' });
  const superseded = experience.supersede({ nodeId: candidate.id, expectedRevision: current.revision, byNodeId: replacement.id });
  assert.equal(superseded.state, 'superseded');
  assert.equal(graph.listEdges({ fromId: candidate.id, relation: 'superseded-by', toId: replacement.id }).length, 1);
  assert.equal(experience.list({ state: 'superseded' }).length, 1);
  const retired = experience.retire({ nodeId: candidate.id, expectedRevision: superseded.revision });
  assert.equal(retired.state, 'retired');

  switches.setEnabled('experience.capture', false);
  assert.throws(() => experience.capture({ text: 'blocked' }), (error) => error instanceof expMod.ExperiencePackError && error.code === 'EXPERIENCE_FEATURE_DISABLED');
  switches.setEnabled('experience.capture', true);
  assert.equal(experience.capture({ text: 'after switch restore' }).state, 'candidate');
  assert.equal(store.get('SELECT count(*) AS n FROM gam_nodes WHERE type_id = ?', 'experience.lesson').n, 3);
  assert.equal(store.transaction(() => 1), 1);
});

test('root workspaces, lockfile, node_modules links and the test glob agree for engram-experience-pack', () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts && rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/packs/*'));
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);

  const manifestFiles = [...new Set(['packages/*/package.json', 'packages/system/*/package.json', 'packages/adapters/*/package.json',
    'packages/packs/*/package.json', 'packages/ui/*/package.json'].flatMap((pattern) => globSync(pattern, { cwd: REPO_ROOT }))
    .map((file) => toPosix(file)))].sort();
  const dirs = manifestFiles.map((file) => file.split('/').slice(0, -1).join('/')).sort();
  assert.ok(dirs.includes(ITEM.dir), 'packages/packs/experience must be a workspace member');
  const workspaceNames = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    workspaceNames.set(pkg.name, pkg);
  }
  const expectedKeys = new Set(['', ...dirs, ...dirs.map((dir) => 'node_modules/' + JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8')).name)]);
  assert.deepEqual(Object.keys(lock.packages).filter((key) => !expectedKeys.has(key)), [],
    'package-lock must contain only workspace packages and their local links, no third-party entries');

  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  const locked = lock.packages[ITEM.dir];
  assert.ok(locked, 'package-lock.json is missing ' + ITEM.dir);
  assert.equal(locked.name, pkg.name);
  assert.equal(locked.version, ITEM.version);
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
  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  assert.equal(realpathSync(requireFromRoot.resolve(pkg.name)), realpathSync(path.join(root, 'src', 'index.js')));
  assert.equal(existsSync(path.join(root, 'node_modules')), false, pkg.name + ' must not ship its own node_modules');

  const tests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map((file) => toPosix(file));
  assert.ok(tests.includes('packages/packs/experience/test/experience-pack.test.js'));
  assert.ok(tests.includes('packages/packs/experience/test/experience-pack-adversarial.test.js'), 'root test glob must include the K4b adversarial tests');
  assert.ok(tests.includes('packages/packs/experience/test/k4b-package-boundary.test.js'), 'root test glob must include this boundary file');
});
