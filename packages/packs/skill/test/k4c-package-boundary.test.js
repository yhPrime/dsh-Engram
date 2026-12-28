// plan: K4c package-boundary checks for packages/packs/skill (engram-skill-pack):
// manifest/LICENSE/README/files allowlist, local-only dependency pins, import boundary, exported
// surface and frozen contract method table (11), real npm pack contents/metadata, an extracted-tarball
// lifecycle smoke over the packed local dependency closure, root workspace/lockfile/node_modules/
// test-glob wiring, writeGate optional node.create id and the README boundary statements.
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
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { SKILL_TYPE_DEFINITION, SKILL_TYPE_ID } from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '../../../..');
const ITEM = { dir: 'packages/packs/skill', name: 'engram-skill-pack', version: '0.1.0-k4.0', src: ['errors.js', 'external-skills.js', 'index.js', 'plugin.js', 'skill-admission.js', 'skill-content.js', 'skill-gate.js', 'skill-markdown.js', 'skill-pack.js'] };
const DEPENDENCIES = {
  'engram-content-fs': '0.1.0-k1.0',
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
  { dir: 'packages/system/content-fs', name: 'engram-content-fs' },
  { dir: 'packages/system/feature-switch-hub', name: 'engram-feature-switch-hub' },
  { dir: 'packages/system/gam-graph', name: 'engram-gam-graph' },
  { dir: 'packages/system/governance', name: 'engram-governance' },
  { dir: 'packages/system/schema-registry', name: 'engram-schema-registry' },
  { dir: 'packages/system/sqlite-store', name: 'engram-sqlite-store' },
  { dir: 'packages/system/write-gate', name: 'engram-write-gate' },
  { dir: 'packages/engram-kernel', name: 'engram-kernel' },
];
const EXPECTED_EXPORTS = [
  'SKILL_PACK_SERVICE', 'SKILL_SCHEMA_VERSION', 'SKILL_SWITCHES', 'SKILL_TYPE_DEFINITION', 'SKILL_TYPE_ID',
  'SkillContentStore', 'SkillPack', 'SkillPackError', 'buildManifest', 'classifyExternalSkills', 'externalSkillAlias', 'parseExternalSkill', 'registerSkillDefinition', 'scanExternalSkills',
  'revHashOf', 'sha256Bytes', 'skillPackPlugin', 'validateSkillFile',
  'SKILL_IMPORT_MAX_BYTES', 'SKILL_TEXT_MAX_BYTES', 'parseSkillMarkdown', 'skillFileRole',
  'SKILL_ADMISSION_POLICY_VERSION', 'SKILL_ADMISSION_DECISIONS', 'QUALITY_POLICY_VERSION', 'SKILL_QUALITY_POLICY_VERSION',
  'SEMANTIC_POLICY_VERSION', 'SKILL_SEMANTIC_POLICY_VERSION', 'EVIDENCE_POLICY_VERSION', 'SKILL_EVIDENCE_POLICY_VERSION',
  'EVIDENCE_SCHEMA', 'SKILL_EXECUTION_EVIDENCE_SCHEMA', 'SKILL_SEMANTIC_DUPLICATE_THRESHOLD', 'SKILL_SEMANTIC_GRAY_LOW', 'SKILL_SEMANTIC_GRAYBAND',
  'assessSkillQuality', 'normalizedSemanticText', 'skillCanonicalText', 'classifySkillSemantic', 'classifySemanticNeighbors',
  'validateExecutionEvidenceRecord', 'independentEvidence', 'independentExecutionEvidence', 'assessSkillEvidence', 'qualityGatePassed', 'admissionVerdict',
].sort();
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k4c-pack-'));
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

// Read top-level import/export-from specifiers from single-line ESM statements after dropping line comments.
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

test('engram-skill-pack is an MIT workspace package with exact local-only pins, allowlists, own LICENSE and real README boundary statements', () => {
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
  assert.deepEqual(pkg.dependencies, DEPENDENCIES, 'only the eight local workspace dependencies may be declared');
  for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies',
    'bundleDependencies', 'overrides', 'workspaces']) {
    assert.equal(pkg[field], undefined, 'engram-skill-pack must not declare ' + field);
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
  assert.ok(existsSync(licensePath), 'engram-skill-pack must ship its own LICENSE');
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
    'engram-skill-pack', 'skill.entry@1', 'skillPack', 'skillPackPlugin', 'content/skills/<skillId>/<revHash>/SKILL.md',
    'skill.pack', 'skill.draft', 'skill.activate', 'skill.lifecycle', 'immutable', 'recycle bin',
    'expectedRevision', 'WRITE_REVISION_CONFLICT', 'governance.recordReview', 'an existing revision dir is reused, never removed',
    'Missing/corrupt content is detected by read and activate', 'The body and scripts never enter GAM node data',
    'additionalProperties false', 'disableModelInvocation', 'userInvocable', 'whenToUse', 'revHash',
    'draft', 'revise', 'activate', 'deprecate', 'retire', 'restore', 'listFiles', 'history',
    'SKILL_FEATURE_DISABLED', 'SKILL_INVALID', 'SKILL_NODE_NOT_FOUND', 'SKILL_WRONG_TYPE', 'SKILL_STATE_INVALID',
    'SKILL_REVIEW_REQUIRED', 'SKILL_CONTENT_CORRUPT', 'SKILL_FILE_NOT_FOUND', 'SKILL_SCHEMA_CONFLICT',
    'optional `id`', 'pre-allocated UUID',
  ]) assert.ok(readme.includes(phrase), 'README must document: ' + phrase);
  // README Boundary section: direct writeGate/governance/fs is trusted lower-level; product code uses the pack.
  assert.ok(readme.includes('Direct `writeGate`, `governance` and filesystem calls are trusted lower-level APIs'), 'README names the trusted lower-level boundary');
  assert.ok(readme.includes('bypass pack switches, review checks and revision bookkeeping'), 'README says lower-level calls bypass pack rules');
  assert.ok(readme.includes('product code must use `skillPack`'), 'README requires product code to call skillPack');
  assert.ok(readme.includes('does not implement persistent external status/overlay'), 'README disclaims external skill status/overlay');
  assert.ok(readme.includes('invocation, retrieval/disclosure, or UI'), 'README disclaims invocation/retrieval/UI');
  assert.ok(readme.includes('Depends on local workspace packages only'), 'README pins the local-only dependency boundary');
  assert.deepEqual(pkg.scripts, { test: 'node --test "test/*.test.js"' });
});

test('shipped K4c sources stay inside the package with the allowlisted import boundary', () => {
  const expected = {
    'errors.js': { builtins: [], bare: [], relative: [] },
    'index.js': { builtins: [], bare: [], relative: ['./external-skills.js', './plugin.js', './skill-admission.js', './skill-content.js', './skill-markdown.js', './skill-pack.js'] },
    'external-skills.js': { builtins: ['node:crypto', 'node:fs', 'node:path'], bare: [], relative: ['./skill-markdown.js'] },
    'plugin.js': { builtins: ['node:util'], bare: [], relative: ['./skill-pack.js'] },
    'skill-admission.js': { builtins: [], bare: [], relative: ['./skill-markdown.js'] },
    'skill-content.js': { builtins: ['node:crypto', 'node:fs', 'node:path'], bare: [], relative: ['./errors.js'] },
    'skill-gate.js': { builtins: [], bare: [], relative: ['./skill-content.js', './skill-markdown.js'] },
    'skill-markdown.js': { builtins: [], bare: [], relative: [] },
    'skill-pack.js': { builtins: ['node:crypto'], bare: [], relative: ['./errors.js', './skill-admission.js', './skill-content.js', './skill-gate.js', './skill-markdown.js'] },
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

test('public K4c export surface resolves by package name, matches by-path imports, blocks deep imports and freezes the 13-method contract table', async () => {
  const mod = await import('engram-skill-pack');
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS, 'engram-skill-pack export surface');
  assert.equal('default' in mod, false, 'engram-skill-pack must not grow a default export');
  const byPath = await import(pathToFileURL(path.join(rootOf(ITEM), 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(mod).sort(), Object.keys(byPath).sort());
  for (const key of Object.keys(mod)) assert.equal(mod[key], byPath[key], 'export identity: ' + key);
  for (const deep of ['src/index.js', 'src/skill-pack.js', 'src/skill-content.js', 'src/skill-gate.js', 'src/plugin.js', 'src/errors.js', 'package.json']) {
    await assert.rejects(() => import(ITEM.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import ' + deep);
  }
  assert.equal(mod.SKILL_PACK_SERVICE, 'skillPack');
  assert.equal(mod.SKILL_TYPE_ID, 'skill.entry');
  assert.equal(mod.SKILL_SCHEMA_VERSION, 1);
  assert.equal(mod.SKILL_SWITCHES.length, 9);
  assert.equal(mod.SKILL_SWITCHES.find((entry) => entry.id === 'skill.admission').default, false);
  assert.equal(mod.skillPackPlugin.name, 'skill-pack');
  assert.deepEqual(mod.skillPackPlugin.inject, ['writeGate', 'schemaRegistry', 'featureSwitches', 'gamGraph', 'governance', 'sqliteStore', 'contentFs']);
  assert.deepEqual(mod.skillPackPlugin.optional, ['embeddingLocal']);
  assert.equal(typeof mod.skillPackPlugin.apply, 'function');
  assert.equal(typeof mod.registerSkillDefinition, 'function');
  assert.equal(new mod.SkillPackError('SKILL_INVALID').code, 'SKILL_INVALID');
  assert.equal(new mod.SkillPackError('SKILL_INVALID').name, 'SkillPackError');
  assert.ok(new mod.SkillPackError('SKILL_INVALID') instanceof Error);
  assert.throws(() => new mod.SkillPack({}), (error) => error instanceof mod.SkillPackError && error.code === 'SKILL_INVALID');
  assert.throws(() => new mod.SkillContentStore({}), (error) => error instanceof mod.SkillPackError && error.code === 'SKILL_INVALID');
  assert.equal(mod.sha256Bytes(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(mod.validateSkillFile('scripts/a/b.js'), 'scripts/a/b.js');
  assert.throws(() => mod.validateSkillFile('../escape'), (error) => error instanceof mod.SkillPackError && error.code === 'SKILL_INVALID');

  const contracts = await import('engram-contracts');
  assert.deepEqual(contracts.SKILL_PACK_CONTRACT, { id: 'engram.skill', version: '1.3.0' });
  assert.ok(contracts.K4_CONTRACTS.includes(contracts.SKILL_PACK_CONTRACT));
  assert.ok(contracts.K4_CONTRACTS.includes(contracts.EXPERIENCE_PACK_CONTRACT));
  assert.ok(contracts.K4_CONTRACTS.includes(contracts.MEMORY_PACK_CONTRACT));
  assert.deepEqual(contracts.K4_CONTRACTS.slice(0, 3).map((entry) => entry.id), ['engram.memory', 'engram.experience', 'engram.skill']);
  assert.ok(Object.isFrozen(contracts.SKILL_PACK_CONTRACT));
  assert.ok(Object.isFrozen(contracts.K4_CONTRACTS));
  assert.ok(Object.isFrozen(contracts.MEMORY_PACK_CONTRACT));
  const expectedMethods = ['draft', 'importDraft', 'revise', 'activate', 'deprecate', 'retire', 'restore', 'get', 'list', 'read', 'readText', 'listFiles', 'history', 'admitCandidate', 'reviseTags'];
  assert.equal(contracts.SKILL_PACK_METHODS.length, 15);
  assert.deepEqual([...contracts.SKILL_PACK_METHODS], expectedMethods);
  assert.ok(Object.isFrozen(contracts.SKILL_PACK_METHODS));
  assert.throws(() => { contracts.SKILL_PACK_METHODS.push('extra'); }, TypeError);
  const prototypeNames = Object.getOwnPropertyNames(mod.SkillPack.prototype).sort();
  assert.deepEqual(prototypeNames, ['constructor', ...expectedMethods].sort(), 'SkillPack.prototype must be exactly the frozen 15-method contract table plus constructor');
  for (const method of contracts.SKILL_PACK_METHODS) assert.equal(typeof mod.SkillPack.prototype[method], 'function', 'SkillPack.prototype.' + method);
  assert.equal(Object.getOwnPropertySymbols(mod.SkillPack.prototype).length, 0);
});

test('npm pack engram-skill-pack: exact allowlisted tarball, byte-identical files and sound metadata', async () => {
  const root = rootOf(ITEM);
  const pkg = readPkg(root);
  const { info, tarball, entries } = await getPack(ITEM);
  const expected = ['LICENSE', 'README.md', 'package.json', ...ITEM.src.map((file) => 'src/' + file)].sort();
  const tarPaths = [...entries.keys()].sort();
  assert.deepEqual(tarPaths, expected, 'engram-skill-pack tarball paths');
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

test('extracted K4c tarballs run a full Skill Pack lifecycle using only the packed local dependency closure', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k4c-extract-'));
  const dataRoot = mkdtempSync(path.join(tmpdir(), 'engram-k4c-extract-db-'));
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
  const contentMod = await mod('engram-content-fs', 'src', 'index.js');
  const skillMod = await mod('engram-skill-pack', 'src', 'index.js');
  assert.deepEqual(Object.keys(skillMod).sort(), EXPECTED_EXPORTS);

  store = new sqliteMod.SqliteStore({ dataRoot });
  const graph = new graphMod.GamGraph(store);
  graph.ensureSchema();
  store.migrate([gateMod.WRITE_GATE_MIGRATION, hubMod.FEATURE_SWITCH_MIGRATION, govMod.GOVERNANCE_MIGRATION]);
  const schemas = new schemaMod.SchemaRegistry();
  const manifest = new kernelMod.FeatureSwitchManifest();
  const switches = new hubMod.FeatureSwitchHub({ store, manifest });
  skillMod.registerSkillDefinition(schemas, switches);
  assert.equal(schemas.has('skill.entry', 1), true);
  assert.equal(schemas.require('skill.entry', 1).initialState, 'draft');
  for (const id of ['skill.pack', 'skill.draft', 'skill.activate', 'skill.lifecycle', 'skill.external', 'skill.external.overlay', 'skill.external.fork', 'skill.import']) assert.equal(switches.isEnabled(id), true, id);
  assert.equal(switches.isEnabled('skill.admission'), false);
  assert.doesNotThrow(() => skillMod.registerSkillDefinition(schemas, switches));
  assert.equal(switches.snapshot().length, 9);
  const gate = new gateMod.WriteGate({ store, schemas, graph });
  const governance = new govMod.GovernanceStore(store);
  const contentFs = new contentMod.ContentFs({ dataRoot });
  const pack = new skillMod.SkillPack({ gate, schemaRegistry: schemas, graph, governance, switches, store, contentFs });

  const base = { name: 'packed skill', description: 'runs from tarballs', tags: ['pack'], body: 'Packed body one.', scripts: [{ path: 'scripts/run.mjs', content: 'export const packed = true;\n' }] };
  let node = pack.draft(base);
  assert.equal(node.state, 'draft');
  assert.equal(node.typeId, 'skill.entry');
  assert.equal(node.schemaVersion, 1);
  assert.equal(pack.read({ nodeId: node.id }).content.includes('Packed body one.'), true);
  assert.equal(pack.read({ nodeId: node.id, path: 'scripts/run.mjs' }).content, base.scripts[0].content);
  const h1 = node.data.revHash;
  node = pack.revise({ nodeId: node.id, expectedRevision: node.revision, ...base, body: 'Packed body two.' });
  assert.equal(node.state, 'draft');
  assert.equal(node.revision, 2);
  assert.notEqual(node.data.revHash, h1);
  assert.ok(existsSync(path.join(dataRoot, 'content', 'skills', node.id, h1, 'SKILL.md')), 'old packed revision stays on disk');
  assert.equal(pack.read({ nodeId: node.id }).content.includes('Packed body two.'), true);
  node = pack.activate({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'packed-reviewer' });
  assert.equal(node.state, 'active');
  assert.equal(governance.listReviews({ nodeId: node.id }).length, 1);
  node = pack.deprecate({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'deprecated');
  node = pack.retire({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'retired');
  node = pack.restore({ nodeId: node.id, expectedRevision: node.revision });
  assert.equal(node.state, 'draft');
  assert.equal(pack.list().length, 1);
  assert.equal(pack.listFiles(node.id).length, 2);
  assert.ok(pack.history(node.id).length >= 6);
  switches.setEnabled('skill.draft', false);
  assert.throws(() => pack.draft({ ...base, name: 'blocked' }), (error) => error instanceof skillMod.SkillPackError && error.code === 'SKILL_FEATURE_DISABLED');
  switches.setEnabled('skill.draft', true);
  assert.equal(pack.draft({ ...base, name: 'after switch restore' }).state, 'draft');
  assert.equal(store.get('SELECT count(*) AS n FROM gam_nodes WHERE type_id = ?', 'skill.entry').n, 2);
  assert.equal(store.transaction(() => 1), 1);
});

test('root workspaces, lockfile, node_modules links and the test glob agree for engram-skill-pack', () => {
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
  assert.ok(dirs.includes(ITEM.dir), 'packages/packs/skill must be a workspace member');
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
  assert.ok(tests.includes('packages/packs/skill/test/skill-pack.test.js'));
  assert.ok(tests.includes('packages/packs/skill/test/skill-pack-adversarial.test.js'), 'root test glob must include the K4c adversarial tests');
  assert.ok(tests.includes('packages/packs/skill/test/k4c-package-boundary.test.js'), 'root test glob must include this boundary file');
});

test('writeGate node.create optional id is additive: deterministic ids, replay, duplicates, invalid ids and the random UUID default', async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'engram-k4c-gateid-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  const schemas = kernel.ctx.get('schemaRegistry');
  const gate = kernel.ctx.get('writeGate');
  const graph = kernel.ctx.get('gamGraph');
  const store = kernel.ctx.get('sqliteStore');
  schemas.register(SKILL_TYPE_DEFINITION);
  const data = (label) => ({ name: label, description: 'node.create id boundary', revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 1 }] });
  const CREATE = { kind: 'node.create', typeId: SKILL_TYPE_ID, schemaVersion: 1, data: data('preallocated') };
  const node = gate.submit({ ...CREATE, id: 'preallocated-skill-id' });
  assert.equal(node.id, 'preallocated-skill-id');
  assert.equal(node.revision, 1);
  assert.equal(node.state, 'draft');
  assert.equal(graph.getNode('preallocated-skill-id').revision, 1);
  const random = gate.submit(CREATE);
  assert.notEqual(random.id, 'preallocated-skill-id');
  assert.match(random.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  const replay = gate.submit({ ...CREATE, commandId: 'k4c-id-replay', id: 'preallocated-skill-id-2' });
  assert.equal(replay.id, 'preallocated-skill-id-2');
  const again = gate.submit({ ...CREATE, commandId: 'k4c-id-replay', id: 'preallocated-skill-id-2' });
  assert.deepEqual(again, replay, 'commandId replay returns the original created node');
  assert.equal(store.get('SELECT count(*) AS n FROM gam_nodes WHERE id = ?', 'preallocated-skill-id-2').n, 1);
  assert.throws(() => gate.submit({ ...CREATE, commandId: 'k4c-id-replay', id: 'another-id' }), (error) => error && error.code === 'WRITE_COMMAND_ID_CONFLICT');
  const nodesBefore = store.get('SELECT count(*) AS n FROM gam_nodes').n;
  const commandsBefore = store.get('SELECT count(*) AS n FROM write_commands').n;
  assert.throws(() => gate.submit({ ...CREATE, id: 'preallocated-skill-id' }), (error) => error && error.code === 'GAM_NODE_EXISTS');
  assert.throws(() => gate.submit({ ...CREATE, commandId: 'k4c-id-dup-command', id: 'preallocated-skill-id' }), (error) => error && error.code === 'GAM_NODE_EXISTS');
  assert.equal(gate.getCommand('k4c-id-dup-command'), undefined, 'a failed node.create with a commandId is not logged');
  assert.equal(store.get('SELECT count(*) AS n FROM gam_nodes').n, nodesBefore);
  assert.equal(store.get('SELECT count(*) AS n FROM write_commands').n, commandsBefore);
  for (const badId of ['', '   ', 42, null, true, {}]) {
    assert.throws(() => gate.submit({ ...CREATE, id: badId }), (error) => error && error.code === 'WRITE_COMMAND_INVALID', 'invalid id ' + JSON.stringify(badId));
  }
  assert.equal(store.get('SELECT count(*) AS n FROM gam_nodes').n, nodesBefore);
  assert.throws(() => gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: 1, data: data('revised'), id: 'not-allowed' }), (error) => error && error.code === 'WRITE_COMMAND_INVALID', 'id is only a node.create field');
  assert.throws(() => gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 1, toState: 'active', id: 'not-allowed' }), (error) => error && error.code === 'WRITE_COMMAND_INVALID', 'id is rejected on node.transition');
  const writeGateReadme = readFileSync(path.join(REPO_ROOT, 'packages', 'system', 'write-gate', 'README.md'), 'utf8');
  for (const phrase of ['optional `id`', 'pre-allocate a deterministic node id', 'Without `id` the graph generates a UUID']) {
    assert.ok(writeGateReadme.includes(phrase), 'write-gate README must document: ' + phrase);
  }
});
