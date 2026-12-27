// plan: M2a package-boundary checks for engram-auto-production (read-only against src).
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

test('engram-auto-production is an MIT new-package workspace member with local-only pins, explicit allowlists, LICENSE, README and package tests', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, 'engram-auto-production');
  assert.equal(pkg.version, '0.1.0-m2a.0');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' });
  assert.equal(pkg.main, undefined);
  assert.deepEqual(pkg.engines, { node: '>=24' });
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['engram-feature-switch-hub', 'engram-sqlite-store']);
  for (const [dep, version] of Object.entries(pkg.dependencies)) {
    assert.ok(version.startsWith('0.1.0-k'), 'dependency must be an exact local workspace version: ' + dep);
    const dir = dep === 'engram-feature-switch-hub' ? 'packages/system/feature-switch-hub' : 'packages/system/sqlite-store';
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
  assert.deepEqual(srcFiles, ['capture-runtime.js', 'event-journal.js', 'experience-outcome-observer.js', 'hot-rules.js', 'index.js', 'plugin.js']);
  const testFiles = walk(path.join(PKG_ROOT, 'test')).map((file) => path.basename(file)).sort();
  for (const required of ['auto-production.test.js', 'k-m2a-package-boundary.test.js']) assert.ok(testFiles.includes(required), required + ' exists');
  assert.ok(fs.existsSync(path.join(PKG_ROOT, 'README.md')));
  assert.ok(fs.statSync(path.join(PKG_ROOT, 'README.md')).size > 100);
  const license = read('LICENSE');
  assert.match(license, /^MIT License/);
  assert.match(license, /Permission is hereby granted, free of charge/);
  const readme = read('README.md');
  for (const phrase of [
    'engram-auto-production', 'autoProductionPlugin', 'AUTO_PRODUCTION_SERVICE', 'auto.production',
    'Event Journal', 'CandidateItem', 'flushHot', 'runCold', 'getCursor', 'observe', 'enqueueHot',
    'engram-disclosure', '零副作用', 'Wired into the default `dsh-engram` assembly', 'Built-in deterministic hot rules', 'Transition shape',
    'AUTO_PRODUCTION_SERVICE', 'root `package-lock.json`',
  ]) assert.ok(readme.includes(phrase), 'README must document: ' + phrase);
});

test('src imports only Node built-ins and package-local modules; no sleep-runtime, contracts, GAM or domain-pack dependency', async () => {
  const srcFiles = walk(path.join(PKG_ROOT, 'src'));
  const specifiers = [];
  for (const file of srcFiles) {
    const source = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => !line.trim().startsWith('//')).join('\n');
    for (const match of source.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) specifiers.push({ file: path.basename(file), specifier: match[1] });
    assert.equal(/sleep-runtime|sleepRuntime|engram_sleep|contracts|gam-graph|gamGraph|memory-pack|experience-pack|skill-pack/.test(source), false, path.basename(file) + ' must not reference frozen/out-of-scope packages');
  }
  assert.deepEqual([...new Set(specifiers.map((item) => item.specifier))].sort(), ['./capture-runtime.js', './event-journal.js', './experience-outcome-observer.js', './hot-rules.js', './plugin.js', 'node:crypto'].sort());
  for (const { file, specifier } of specifiers) {
    if (specifier.startsWith('node:')) { assert.equal(specifier, 'node:crypto', file + ' -> ' + specifier); continue; }
    const resolved = path.resolve(PKG_ROOT, 'src', specifier);
    assert.equal(path.dirname(resolved), path.join(PKG_ROOT, 'src'), file + ' -> ' + specifier + ' must stay in src');
    assert.ok(fs.existsSync(resolved), file + ' -> ' + specifier + ' exists');
  }
  const module = await import('../src/index.js');
  assert.equal(typeof module.autoProductionPlugin.apply, 'function');
  assert.deepEqual(module.autoProductionPlugin.inject, ['sqliteStore', 'featureSwitches']);
  assert.deepEqual(module.autoProductionPlugin.optional, ['backgroundJobs']);
  assert.equal(module.AUTO_PRODUCTION_SERVICE, 'autoProduction');
  assert.equal(module.AutoProductionRuntime, module.CaptureRuntime);
  assert.equal(module.AUTO_PRODUCTION_SWITCHES[0].id, 'auto.production');
});
