// plan: M2b-1 package-boundary checks for engram-graph-organize (read-only against src).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(TEST_DIR, '..');
const REPO_ROOT = path.resolve(PKG_ROOT, '../../..');
const read = (relative) => fs.readFileSync(path.join(PKG_ROOT, relative), 'utf8');
const walk = (directory) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(directory, entry.name);
  return entry.isDirectory() ? walk(full) : [full];
});
const toPosix = (value) => value.split(path.sep).join('/');

const DEP_DIRS = {
  'engram-feature-switch-hub': 'packages/system/feature-switch-hub',
  'engram-gam-graph': 'packages/system/gam-graph',
  'engram-governance': 'packages/system/governance',
  'engram-schema-registry': 'packages/system/schema-registry',
  'engram-sqlite-store': 'packages/system/sqlite-store',
  'engram-write-gate': 'packages/system/write-gate',
};

test('engram-graph-organize is an MIT new-package workspace member with local-only pins, explicit allowlists, LICENSE, README and package tests', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'engram-graph-organize');
  assert.equal(pkg.version, '0.1.0-m2b.0');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined);
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), Object.keys(DEP_DIRS).sort());
  for (const [dep, dir] of Object.entries(DEP_DIRS)) {
    const version = pkg.dependencies[dep];
    assert.match(version, /^0\.1\.0-k\d+\.0$/, 'dependency must be an exact local workspace version: ' + dep);
    const depPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, dir, 'package.json'), 'utf8'));
    assert.equal(depPkg.name, dep);
    assert.equal(depPkg.version, version, 'pin must equal workspace version: ' + dep);
  }
  for (const field of ['devDependencies', 'peerDependencies', 'optionalDependencies', 'bundledDependencies', 'bundleDependencies', 'overrides', 'workspaces']) {
    assert.equal(pkg[field], undefined, field + ' must stay absent');
  }
  assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src']);
  for (const entry of pkg.files) assert.ok(fs.existsSync(path.join(PKG_ROOT, entry)), 'files entry exists: ' + entry);
  const srcFiles = walk(path.join(PKG_ROOT, 'src')).map((file) => toPosix(path.relative(path.join(PKG_ROOT, 'src'), file))).sort();
  assert.deepEqual(srcFiles, ['errors.js', 'graph-organize.js', 'index.js', 'legacy-adopt.js', 'plugin.js', 'policy.js']);
  const testFiles = walk(path.join(PKG_ROOT, 'test')).map((file) => path.basename(file)).sort();
  for (const required of ['graph-organize.test.js', 'k-m2b1-package-boundary.test.js']) assert.ok(testFiles.includes(required), required + ' exists');
  assert.ok(fs.existsSync(path.join(PKG_ROOT, 'README.md')));
  assert.ok(fs.statSync(path.join(PKG_ROOT, 'README.md')).size > 1000);
  const license = read('LICENSE');
  assert.match(license, /^MIT License/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  const readme = read('README.md');
  for (const phrase of [
    'engram-graph-organize', 'graphOrganizePlugin', 'GRAPH_ORGANIZE_SERVICE', 'graph.organize',
    'organizeCandidate', 'thresholdProvider', 'engram-auto-production', 'autoProduction',
    'auto-governor:<effectivePolicyVersion>', 'auto-governor:', 'no-threshold-provider',
    'engram_auto_candidates', 'engram_auto_events', 'superseded-by', 'no manual index rebuild',
    'GRAPH_ORGANIZE_NO_SOURCE', 'GRAPH_ORGANIZE_FEATURE_DISABLED', 'GRAPH_ORGANIZE_THRESHOLD_FAILED',
    'GRAPH_ORGANIZE_THRESHOLD_INVALID', 'GRAPH_ORGANIZE_TYPE_UNAVAILABLE',
    'engram_graph_organize_items', 'engram_graph_organize_audit',
    '零副作用', 'Workspace linkage, including the root `package-lock.json`', 'graph-organize.organize-due', 'no startup replay',
    'optional background-jobs', 'graph-organize.legacy-adopt', 'graph-organize.legacy-retire-source',
  ]) assert.ok(readme.includes(phrase), 'README must document: ' + phrase);
});

test('src imports only Node built-ins and package-local modules; no kernel, contracts, frozen runtime, domain pack or direct index-engine dependency', async () => {
  const srcFiles = walk(path.join(PKG_ROOT, 'src'));
  const specifiers = [];
  for (const file of srcFiles) {
    const source = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const match of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) specifiers.push({ file: path.basename(file), specifier: match[1] });
    assert.equal(/sleep-runtime|sleepRuntime|engram-contracts|engram-kernel|engram-memory-pack|engram-experience-pack|engram-skill-pack|engram-auto-production|engram-index-engine/.test(source), false, path.basename(file) + ' must not reference frozen/out-of-scope packages');
  }
  assert.deepEqual([...new Set(specifiers.map((item) => item.specifier))].sort(), [
    './errors.js', './graph-organize.js', './legacy-adopt.js', './plugin.js', './policy.js', 'node:crypto',
  ].sort());
  for (const { file, specifier } of specifiers) {
    if (specifier.startsWith('node:')) { assert.equal(specifier, 'node:crypto', file + ' -> ' + specifier); continue; }
    const resolved = path.resolve(PKG_ROOT, 'src', specifier);
    assert.equal(path.dirname(resolved), path.join(PKG_ROOT, 'src'), file + ' -> ' + specifier + ' must stay in src');
    assert.ok(fs.existsSync(resolved), file + ' -> ' + specifier + ' exists');
  }
  const module = await import('../src/index.js');
  assert.equal(typeof module.graphOrganizePlugin.apply, 'function');
  assert.equal(module.graphOrganizePlugin.name, 'graph-organize');
  assert.deepEqual(module.graphOrganizePlugin.inject, ['writeGate', 'gamGraph', 'governance', 'schemaRegistry', 'sqliteStore', 'featureSwitches']);
  assert.deepEqual(module.graphOrganizePlugin.optional, ['autoProduction', 'embeddingLocal', 'backgroundJobs']);
  assert.equal(module.GRAPH_ORGANIZE_SERVICE, 'graphOrganize');
  assert.equal(module.GraphOrganizeRuntime, module.GraphOrganizer);
  assert.equal(typeof module.GraphOrganizeError, 'function');
  assert.equal(module.DEFAULT_POLICY_VERSION, 'graph-organize-v0');
  assert.deepEqual(module.GRAPH_ORGANIZE_DEFAULTS, { defaultLimit: 20, maxLimit: 100, policyVersion: 'graph-organize-v0' });
  assert.deepEqual(module.GRAPH_ORGANIZE_DECISIONS, ['active', 'dormant', 'reject', 'draft']);
  assert.deepEqual(module.GRAPH_ORGANIZE_SWITCHES.map((entry) => entry.id), [
    'graph.organize', 'graph-organize.organize-due', 'graph-organize.legacy-adopt', 'graph-organize.legacy-retire-source',
  ]);
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[0].owner, 'graph-organize');
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[0].default, true);
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[1].owner, 'graph-organize');
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[1].default, true);
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[2].owner, 'graph-organize');
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[2].default, false);
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[3].owner, 'graph-organize');
  assert.equal(module.GRAPH_ORGANIZE_SWITCHES[3].default, false);
  assert.equal(Object.isFrozen(module.GRAPH_ORGANIZE_SWITCHES), true);
  assert.equal(Object.isFrozen(module.GRAPH_ORGANIZE_SWITCHES[0]), true);
  assert.equal(Object.isFrozen(module.GRAPH_ORGANIZE_SWITCHES[1]), true);
  assert.equal(Object.isFrozen(module.GRAPH_ORGANIZE_SWITCHES[2]), true);
  assert.equal(Object.isFrozen(module.GRAPH_ORGANIZE_SWITCHES[3]), true);
  assert.deepEqual(Object.getOwnPropertyNames(module.GraphOrganizer.prototype), ['constructor']);
  assert.equal(typeof module.registerGraphOrganizeDefinition, 'function');
});
