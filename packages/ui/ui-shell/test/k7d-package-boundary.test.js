// plan: K7d package-boundary checks for the new HTML panels and local UI document. Read-only.
// Covers: the updated src allowlist (adds errors.js/panels.js/local-app.js), per-file imports with no
// Node builtins/DOM/network/timers, exact named export surfaces + index/package-name identity + blocked
// deep imports, manifest/allowlist/test-script agreement, a real npm pack (10-path allowlist, byte
// identical, sound metadata, no tests), an extracted tarball smoke with only engram-contracts linked,
// README/plan agreement with the K7d implementation, and the package+root test globs/workspace link.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(PKG_ROOT, '..', '..', '..');
const SRC = path.join(PKG_ROOT, 'src');
const README_PATH = path.join(PKG_ROOT, 'README.md');
const PLAN_PATH = path.join(REPO_ROOT, 'docs', 'plans', '2026-12-23-k7d-ui-panels.md');
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const BT = String.fromCharCode(96);
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const readPkg = () => JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const codeOnly = (text) => text.split(LF).filter((line) => !line.trim().startsWith('//')).join(LF);

const EXPECTED_SRC_FILES = ['errors.js', 'index.js', 'local-app.js', 'panels.js', 'plugin.js', 'star-map.js', 'ui-shell.js'];
const EXPECTED_PACK_PATHS = ['LICENSE', 'README.md', 'package.json', 'src/errors.js', 'src/index.js', 'src/local-app.js', 'src/panels.js', 'src/plugin.js', 'src/star-map.js', 'src/ui-shell.js'].sort();
const EXPECTED_IMPORTS = {
  'errors.js': { builtins: [], bare: [], relative: [] },
  'index.js': { builtins: [], bare: [], relative: ['./local-app.js', './panels.js', './plugin.js', './star-map.js', './ui-shell.js'] },
  'local-app.js': { builtins: [], bare: [], relative: ['./errors.js', './panels.js'] },
  'panels.js': { builtins: [], bare: [], relative: ['./errors.js', './star-map.js'] },
  'plugin.js': { builtins: [], bare: [], relative: ['./ui-shell.js'] },
  'star-map.js': { builtins: [], bare: [], relative: [] },
  'ui-shell.js': { builtins: [], bare: ['engram-contracts'], relative: ['./errors.js'] },
};
const PANELS_EXPORTS = ['escapeHtml', 'renderControls', 'renderInbox', 'renderRuleForm', 'renderKnowledgeTree', 'renderRuntimeTrace', 'renderSkillManager', 'renderStarMapPanel', 'renderWorkbench', 'experienceObservationPresentation'].sort();
const LOCAL_EXPORTS = ['normalizeLocalRequest', 'renderLocalPage'].sort();
const K7D_EXPORTS = [...PANELS_EXPORTS, ...LOCAL_EXPORTS].sort();
const ALL_EXPORTS = [
  'STAR_MAP_DEFAULTS', 'STAR_MAP_LAYOUTS', 'StarMapRenderError', 'UI_SHELL_SERVICE', 'UI_SWITCHES', 'UI_WORKBENCHES',
  'UiShell', 'UiShellError', 'buildStarMapScene', 'drawStarMap', 'registerUiDefinition', 'themeColor', 'uiShellPlugin',
  ...K7D_EXPORTS,
].sort();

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

let packCache;
function getPack() {
  if (!packCache) packCache = packDirectory();
  return packCache;
}
function packDirectory() {
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k7d-pack-'));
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
    return { info, tarball, entries };
  } finally {
    rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

test('K7d source allowlist: errors.js/panels.js/local-app.js exist, imports are exactly local-only (no Node/DOM/network/timers), and errors.js is the shared dependency-free UiShellError', async () => {
  const srcFiles = walk(SRC).map((file) => toPosix(path.relative(SRC, file))).sort();
  assert.deepEqual(srcFiles, [...EXPECTED_SRC_FILES].sort(), 'src file allowlist includes the K7d modules and the new errors.js');
  for (const file of ['errors.js', 'panels.js', 'local-app.js']) assert.ok(existsSync(path.join(SRC, file)), file + ' exists');

  for (const [file, expected] of Object.entries(EXPECTED_IMPORTS)) {
    const source = readFileSync(path.join(SRC, file), 'utf8');
    const code = codeOnly(source);
    const builtins = new Set(); const bare = new Set(); const relative = new Set();
    for (const match of code.matchAll(/(?:from|import)\s*['"]([^'"]+)['"]/g)) {
      const specifier = match[1];
      if (specifier.startsWith('node:')) { builtins.add(specifier); continue; }
      if (specifier.startsWith('./')) { relative.add(specifier); continue; }
      assert.ok(!specifier.startsWith('.') && !specifier.startsWith('/'), file + ' -> ' + specifier + ' must not escape the package');
      bare.add(specifier);
    }
    assert.deepEqual([...builtins].sort(), [...expected.builtins].sort(), file + ' builtin imports');
    assert.deepEqual([...bare].sort(), [...expected.bare].sort(), file + ' bare imports');
    assert.deepEqual([...relative].sort(), [...expected.relative].sort(), file + ' relative imports');
    for (const specifier of relative) assert.ok(existsSync(path.resolve(SRC, specifier)), file + ' -> ' + specifier + ' must exist in src');
    assert.equal(/\bimport\s*\(/.test(code), false, file + ' must not use dynamic import');
    assert.equal(code.includes('require('), false, file + ' must not use require');
  }
  // panels/local-app/errors are browser-safe: no DOM, Node builtins, timers, network or randomness
  for (const file of ['errors.js', 'panels.js', 'local-app.js']) {
    const code = codeOnly(readFileSync(path.join(SRC, file), 'utf8'));
    const tokens = new Set(code.split(/[^A-Za-z0-9_$]+/));
    for (const banned of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'localStorage', 'sessionStorage',
      'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame',
      'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon',
      'process', 'Buffer', '__dirname', '__filename', 'require', 'eval', 'Function', 'child_process', 'createServer']) {
      assert.equal(tokens.has(banned), false, file + ' must not reference ' + banned);
    }
    for (const text of ['Math.random', 'Date.now', 'new Date', 'http://', 'https://', '.listen(']) {
      assert.equal(code.includes(text), false, file + ' must not contain ' + text);
    }
    assert.equal(/<script\b/i.test(code), false, file + ' must not emit a script tag');
    assert.equal(/<[a-z][^>]*\son[a-z]+\s*=/i.test(code), false, file + ' must not emit inline event handler attributes');
    assert.equal(code.includes('node:'), false, file + ' must not mention node: builtins');
  }
  const localCode = codeOnly(readFileSync(path.join(SRC, 'local-app.js'), 'utf8'));
  assert.ok(localCode.includes('URLSearchParams'), 'normalizeLocalRequest uses the standard URLSearchParams only');
  assert.equal(localCode.includes('@import'), false);
  assert.equal(localCode.includes('url('), false);

  const errors = await import(pathToFileURL(path.join(SRC, 'errors.js')).href);
  const index = await import(pathToFileURL(path.join(SRC, 'index.js')).href);
  const panels = await import(pathToFileURL(path.join(SRC, 'panels.js')).href);
  const local = await import(pathToFileURL(path.join(SRC, 'local-app.js')).href);
  assert.deepEqual(Object.keys(errors), ['UiShellError'], 'errors.js exports only the error class');
  assert.equal(index.UiShellError, errors.UiShellError, 'index re-exports the same UiShellError');
  for (const call of [() => panels.renderWorkbench('nope', {}), () => local.normalizeLocalRequest(42), () => local.renderLocalPage({})]) {
    assert.throws(call, (error) => error instanceof errors.UiShellError, 'panels/local-app throw the shared UiShellError identity');
  }
});

test('K7d export surface: panels/local-app named exports are exact, index re-exports all 24 names, package-name and by-path identities agree, deep imports stay blocked', async () => {
  const panels = await import(pathToFileURL(path.join(SRC, 'panels.js')).href);
  const local = await import(pathToFileURL(path.join(SRC, 'local-app.js')).href);
  const index = await import(pathToFileURL(path.join(SRC, 'index.js')).href);
  const pkg = await import('engram-ui-shell');
  assert.deepEqual(Object.keys(panels).sort(), PANELS_EXPORTS, 'panels.js exact named exports');
  assert.deepEqual(Object.keys(local).sort(), LOCAL_EXPORTS, 'local-app.js exact named exports');
  assert.equal('default' in panels, false);
  assert.equal('default' in local, false);
  for (const fn of PANELS_EXPORTS) assert.equal(typeof panels[fn], 'function', 'panels export ' + fn);
  for (const fn of LOCAL_EXPORTS) assert.equal(typeof local[fn], 'function', 'local export ' + fn);
  assert.deepEqual(Object.keys(index).sort(), ALL_EXPORTS, 'index.js complete export surface');
  assert.deepEqual(Object.keys(pkg).sort(), ALL_EXPORTS, 'package-name import export surface');
  for (const name of PANELS_EXPORTS) {
    assert.equal(pkg[name], panels[name], 'package root and src/panels.js share ' + name);
    assert.equal(index[name], panels[name], 'index.js and src/panels.js share ' + name);
  }
  for (const name of LOCAL_EXPORTS) {
    assert.equal(pkg[name], local[name], 'package root and src/local-app.js share ' + name);
    assert.equal(index[name], local[name], 'index.js and src/local-app.js share ' + name);
  }
  const indexCode = codeOnly(readFileSync(path.join(SRC, 'index.js'), 'utf8'));
  assert.ok(indexCode.includes("from './panels.js'"), 'index re-exports panels');
  assert.ok(indexCode.includes("from './local-app.js'"), 'index re-exports local-app');
  for (const name of K7D_EXPORTS) assert.ok(indexCode.includes(name), 'index.js names ' + name);
  for (const deep of ['src/panels.js', 'src/local-app.js', 'src/errors.js', 'src/index.js', 'src/plugin.js', 'package.json', 'test/panel-ui-adversarial.test.js', 'test/k7d-package-boundary.test.js']) {
    await assert.rejects(() => import('engram-ui-shell/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import blocked: ' + deep);
  }
});

test('K7d manifest and allowlist agree with the seven-file src set; files/exports/dependencies/test script are unchanged', () => {
  const pkg = readPkg();
  assert.equal(pkg.name, 'engram-ui-shell');
  assert.equal(pkg.version, '0.1.0-k7.0');
  assert.equal(pkg.private, true);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.license, 'MIT');
  assert.equal(pkg.main, undefined);
  assert.deepEqual(pkg.exports, { '.': './src/index.js' }, 'only the root export is exposed');
  assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src']);
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['engram-contracts', 'engram-feature-switch-hub', 'engram-view-api']);
  assert.deepEqual([...EXPECTED_SRC_FILES].sort(), walk(SRC).map((file) => toPosix(path.relative(SRC, file))).sort());
  assert.ok(existsSync(README_PATH));
  assert.ok(existsSync(PLAN_PATH), 'the K7d plan exists');
  for (const file of ['LICENSE', 'README.md']) assert.ok(existsSync(path.join(PKG_ROOT, file)));

  const panels = readFileSync(path.join(SRC, 'panels.js'), 'utf8');
  const local = readFileSync(path.join(SRC, 'local-app.js'), 'utf8');
  const errors = readFileSync(path.join(SRC, 'errors.js'), 'utf8');
  for (const signature of ['export function escapeHtml(', 'export function renderKnowledgeTree(', 'export function renderInbox(', 'export function renderSkillManager(', 'export function renderRuntimeTrace(', 'export function renderControls(', 'export function renderStarMapPanel(', 'export function renderWorkbench(']) {
    assert.ok(panels.includes(signature), 'panels.js defines ' + signature);
  }
  for (const signature of ['export function normalizeLocalRequest(', 'export function renderLocalPage(']) assert.ok(local.includes(signature), 'local-app.js defines ' + signature);
  assert.ok(errors.includes('export class UiShellError extends Error'));
  assert.ok(panels.includes("from './errors.js'") && local.includes("from './errors.js'"), 'both K7d modules import the shared error class from errors.js');
});

test('real npm pack: 10-path allowlist carries errors.js/panels.js/local-app.js byte-identical to the working tree, sound metadata, no tests packed', () => {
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
  for (const pathInPack of tarPaths) {
    const onDisk = readFileSync(path.join(PKG_ROOT, ...pathInPack.split('/')));
    assert.ok(entries.get(pathInPack).equals(onDisk), 'packed bytes differ from the working tree: ' + pathInPack);
    assert.ok(!pathInPack.includes('\\') && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack));
  }
  for (const file of ['src/errors.js', 'src/panels.js', 'src/local-app.js']) assert.ok(entries.has(file), 'packed: ' + file);
  assert.ok(entries.get('src/panels.js').includes('export function renderInbox'));
  assert.ok(entries.get('src/local-app.js').includes('export function renderLocalPage'));
  assert.ok(entries.get('src/errors.js').includes('export class UiShellError'));
  assert.ok(entries.get('src/index.js').includes("from './local-app.js'"));
  const packedPkg = JSON.parse(entries.get('package.json').toString('utf8'));
  assert.deepEqual(packedPkg.exports, { '.': './src/index.js' });
  assert.deepEqual(packedPkg.files, pkg.files);
  assert.deepEqual(packedPkg.dependencies, pkg.dependencies);
  assert.deepEqual(packedPkg.scripts, pkg.scripts, 'packed metadata keeps scripts unchanged');
  assert.equal(packedPkg.version, pkg.version);
});

test('extracted K7d tarball: panels and local page render from packed files with only engram-contracts linked; no other dependency is needed', async (t) => {
  const { entries } = getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k7d-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  const target = path.join(extracted, 'node_modules', 'engram-ui-shell');
  for (const [relative, data] of entries) {
    assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
    const file = path.join(target, ...relative.split('/'));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  assert.equal(existsSync(path.join(target, 'node_modules')), false, 'tarball bundles no node_modules');
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-contracts')), false, 'no dependency installed yet');
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-feature-switch-hub')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-view-api')), false);
  cpSync(path.join(REPO_ROOT, 'packages', 'contracts'), path.join(extracted, 'node_modules', 'engram-contracts'), { recursive: true });
  const mod = await import(pathToFileURL(path.join(target, 'src', 'index.js')).href);
  const packedPanels = await import(pathToFileURL(path.join(target, 'src', 'panels.js')).href);
  const packedLocal = await import(pathToFileURL(path.join(target, 'src', 'local-app.js')).href);
  for (const name of PANELS_EXPORTS) assert.equal(mod[name], packedPanels[name], 'extracted index re-exports ' + name);
  for (const name of LOCAL_EXPORTS) assert.equal(mod[name], packedLocal[name], 'extracted index re-exports ' + name);
  const attack = '\'"' + '><svg onload=alert(1)></svg>';
  const html = mod.renderInbox({ total: 1, items: [{ id: attack, typeId: 'memory.fact', state: 'candidate', revision: 1, title: attack, actions: ['promote', 'explode'] }] });
  assert.ok(html.includes('data-command="memory.promote"'));
  assert.equal(html.includes('memory.explode'), false, 'packed panels keep the action whitelist');
  assert.equal(html.includes('<svg'), false);
  assert.ok(html.includes('&lt;svg'));
  const page = mod.renderLocalPage({
    uiShell: {
      bootstrap: () => ({ enabled: true, version: 1, contributions: [{ id: 'inbox', title: 'Inbox', enabled: true }], switchManifest: [] }),
      getView: () => ({ enabled: true, view: 'inbox', data: { total: 0, items: [] } }),
    },
    active: 'inbox',
  });
  assert.ok(page.startsWith('<!doctype html>'));
  assert.ok(page.includes('data-view-state="enabled"'));
  assert.ok(page.includes('data-workbench="inbox"'));
  assert.equal(page.includes('<script'), false);
  assert.equal(mod.normalizeLocalRequest('?view=inbox#x').view, 'inbox');
  assert.throws(() => mod.renderWorkbench('nope', {}), (error) => error && error.name === 'UiShellError' && error.code === 'UI_UNKNOWN_VIEW');
});

test('README and K7d plan agree with the implementation: panel export line, local page states, escaping/no-script/no-network wording and action whitelist', () => {
  const readme = readFileSync(README_PATH, 'utf8');
  const panelsSource = readFileSync(path.join(SRC, 'panels.js'), 'utf8');
  assert.ok(readme.includes('## Workbench panels and local UI document'), 'README documents the workbench panels section');
  assert.ok(readme.includes('src/panels.js'));
  assert.ok(readme.includes('src/local-app.js'));
  assert.ok(readme.includes('renderLocalPage({uiShell, active=\'star-map\', options={}})'));
  assert.ok(readme.includes("normalizeLocalRequest(url='')"));
  for (const phrase of [
    'no DOM globals or Node imports', 'five metacharacters', 'Unknown/empty actions are omitted with an explanation.',
    'the body is never rendered', 'payloads are not expanded/rendered', 'data-command="controls.setEnabled"',
    'no script', 'no server, no network, no host slot', 'URLSearchParams only', 'do not start a server',
    'UI_UNKNOWN_VIEW', 'enabled panel', 'disabled workbench notice', 'shell-disabled notice', 'unknown-workbench notice',
    'data-needs-form="true"', 'data-reviewer-input', 'data-engram-star-map="true"',
  ]) assert.ok(readme.includes(phrase), 'README K7d wording present: ' + phrase);

  const exportsLine = readme.split(LF).find((line) => line.includes('It exports ' + BT + 'renderKnowledgeTree'));
  assert.ok(exportsLine, 'README has the K7d panels exports line');
  const exportSpan = exportsLine.split(BT).filter((_, index) => index % 2 === 1).find((span) => span.trim().startsWith('renderKnowledgeTree'));
  assert.ok(exportSpan, 'README panel export span found');
  const readmePanelExports = exportSpan.split(',').map((name) => name.trim()).sort();
  assert.deepEqual(readmePanelExports, PANELS_EXPORTS, 'README panel export list equals the real panels.js export surface');

  // the five-metacharacter escape claim is real: one regex class and five named entities in the source
  assert.ok(panelsSource.includes('/[&<>"\']/g'), 'escapeHtml matches exactly the five HTML metacharacters');
  for (const entity of ['&amp;', '&lt;', '&gt;', '&quot;', '&#39;']) assert.ok(panelsSource.includes(entity), 'escapeHtml emits ' + entity);
  // README says unknown/empty inbox actions are omitted with an explanation; that branch exists in the source
  assert.ok(panelsSource.includes('No actions available.'));
  assert.ok(panelsSource.includes('TYPE_ACTIONS'), 'the inbox verb whitelist is present (README unknown-action claim)');

  const plan = readFileSync(PLAN_PATH, 'utf8');
  assert.ok(plan.includes('K7d'));
  assert.ok(plan.includes('src/panels.js') && plan.includes('src/local-app.js'));
  assert.ok(plan.includes('renderLocalPage') && plan.includes('normalizeLocalRequest'));
});

test('package test glob and root test glob pick up both K7d test files; scripts/workspaces unchanged and the workspace link resolves to this package', () => {
  const pkgTests = globSync('test/*.test.js', { cwd: PKG_ROOT }).map(toPosix).sort();
  for (const required of [
    'test/panel-ui.test.js', 'test/panel-ui-adversarial.test.js', 'test/k7d-package-boundary.test.js',
    'test/k7a-package-boundary.test.js', 'test/k7b-package-boundary.test.js', 'test/star-map-adversarial.test.js',
    'test/star-map.test.js', 'test/ui-shell.test.js', 'test/ui-shell-adversarial.test.js',
  ]) assert.ok(pkgTests.includes(required), 'ui-shell test glob includes ' + required);
  const rootTests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map(toPosix);
  for (const required of [
    'packages/ui/ui-shell/test/panel-ui.test.js', 'packages/ui/ui-shell/test/panel-ui-adversarial.test.js',
    'packages/ui/ui-shell/test/k7d-package-boundary.test.js', 'packages/ui/ui-shell/test/k7a-package-boundary.test.js',
    'packages/ui/ui-shell/test/k7b-package-boundary.test.js',
  ]) assert.ok(rootTests.includes(required), 'root test glob includes ' + required);
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/ui/*'));
  const link = path.join(REPO_ROOT, 'node_modules', 'engram-ui-shell');
  assert.ok(existsSync(link), 'node_modules/engram-ui-shell workspace link exists');
  assert.equal(realpathSync(link), realpathSync(PKG_ROOT), 'workspace link resolves to this package');
});