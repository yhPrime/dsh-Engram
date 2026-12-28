// plan: K7a package-boundary checks for engram-view-api and engram-ui-shell:
// manifest/LICENSE/README/files allowlist, local-only dependency closure, export surface,
// per-file import boundary, frozen K7 contracts, real npm pack contents/metadata, extracted
// tarball smoke, root workspace / lockfile / node_modules links and root test glob.
// Read-only against src.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync,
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
const CHARTER_PATH = path.join(REPO_ROOT, 'docs', '项目章程.md');
const ITEMS = [
  {
    dir: 'packages/system/view-api', name: 'engram-view-api', version: '0.1.0-k7.0',
    src: ['experience-metrics.js', 'index.js', 'plugin.js', 'view-api.js', 'home-view.js'],
    expectedExports: ['VIEW_API_SERVICE', 'ViewApi', 'ViewApiError', 'viewApiPlugin', 'EXPERIENCE_METRICS_VERSION', 'EXPERIENCE_OBSERVATION_VERSION', 'EXPERIENCE_METRICS_MIN_SAMPLES', 'EXPERIENCE_METRICS_POLICIES', 'EXPERIENCE_TRIAL_LABEL', 'EXPERIENCE_TRIAL_NOTICE', 'EXPERIENCE_TRIAL_LIMITS', 'EXPERIENCE_SUPERVISION_EXITS', 'validateExperienceMetricsOptions', 'validateExperienceObservationOptions', 'buildExperienceMetricsView', 'buildExperienceObservationView'].sort(),
    imports: {
      'experience-metrics.js': { builtins: [], bare: [], relative: [] },
      'view-api.js': { builtins: ['node:crypto'], bare: ['engram-contracts'], relative: ['./experience-metrics.js', './home-view.js'] },
      'index.js': { builtins: [], bare: [], relative: ['./experience-metrics.js', './plugin.js', './view-api.js'] },
      'plugin.js': { builtins: [], bare: [], relative: ['./view-api.js'] },
      'home-view.js': { builtins: [], bare: [], relative: [] },
    },
    dependencies: {
      'engram-contracts': '0.1.0-k11.0', 'engram-feature-switch-hub': '0.1.0-k3.0',
      'engram-gam-graph': '0.1.0-k2.0', 'engram-governance': '0.1.0-k11.0',
    },
    readmeNeedles: [
      '# engram-view-api', 'viewApi', 'engram.view.api',
      'overview, starMap, knowledgeTree, inbox, skillManager, runtimeTrace, controls, home, getView',
      'VIEW_INVALID', 'VIEW_UNKNOWN', 'gamGraph, governance, featureSwitches', 'sqliteStore',
      'octahedron', 'cube', 'icosahedron', 'sphere', 'dodecahedron', 'theme-', 'Uncategorized',
      '240', '1..500', '1..200', 'read-only', 'No write, no migration', 'engram-ui-shell', 'engram-client-adapter',
    ],
  },
  {
    dir: 'packages/ui/ui-shell', name: 'engram-ui-shell', version: '0.1.0-k7.0',
    src: ['errors.js', 'index.js', 'local-app.js', 'panels.js', 'plugin.js', 'star-map.js', 'ui-shell.js'],
    expectedExports: ['STAR_MAP_DEFAULTS', 'STAR_MAP_LAYOUTS', 'StarMapRenderError', 'UI_SHELL_SERVICE', 'UI_SWITCHES', 'UI_WORKBENCHES', 'UiShell', 'UiShellError', 'buildStarMapScene', 'drawStarMap', 'escapeHtml', 'normalizeLocalRequest', 'registerUiDefinition', 'renderControls', 'renderInbox', 'renderRuleForm', 'renderKnowledgeTree', 'renderLocalPage', 'renderRuntimeTrace', 'renderSkillManager', 'renderStarMapPanel', 'renderWorkbench', 'themeColor', 'uiShellPlugin', 'experienceObservationPresentation'].sort(),
    imports: {
      'ui-shell.js': { builtins: [], bare: ['engram-contracts'], relative: ['./errors.js'] },
      'star-map.js': { builtins: [], bare: [], relative: [] },
      'errors.js': { builtins: [], bare: [], relative: [] },
      'panels.js': { builtins: [], bare: [], relative: ['./errors.js', './star-map.js'] },
      'local-app.js': { builtins: [], bare: [], relative: ['./errors.js', './panels.js'] },
      'index.js': { builtins: [], bare: [], relative: ['./local-app.js', './panels.js', './plugin.js', './star-map.js', './ui-shell.js'] },
      'plugin.js': { builtins: [], bare: [], relative: ['./ui-shell.js'] },
    },
    dependencies: {
      'engram-contracts': '0.1.0-k11.0', 'engram-feature-switch-hub': '0.1.0-k3.0', 'engram-view-api': '0.1.0-k7.0',
    },
    readmeNeedles: [
      '# engram-ui-shell', 'uiShell', 'engram.ui.shell',
      'bootstrap, getView, listContributions, registerContribution',
      'UI_INVALID', 'UI_UNKNOWN_VIEW', 'UI_CONTRIBUTION_CONFLICT',
      'ui.shell', 'ui.home', 'ui.star-map', 'ui.knowledge-tree', 'ui.inbox', 'ui.skill-manager', 'ui.runtime-trace', 'ui.controls',
      'ui.star-map.labels', 'default **false**', 'dependsOn', 'Client Adapter', 'No DB access here',
      'kebab-case', 'No persistence', 'Switch manifest (15)', 'DOM/canvas',
    ],
  },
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
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k7-pack-'));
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
    assert.ok(info, 'npm pack --json returned no entries for ' + label);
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
const packPromises = new Map();
function getPack(item) {
  if (!packPromises.has(item.name)) packPromises.set(item.name, Promise.resolve().then(() => packDirectory(rootOf(item), item.name)));
  return packPromises.get(item.name);
}

test('both K7a packages are MIT workspace members with exact local-only manifests, allowlists, own LICENSE, src snapshot and real README', () => {
  const workspaceVersions = new Map();
  for (const file of globSync('packages/**/package.json', { cwd: REPO_ROOT })) {
    if (file.includes('node_modules')) continue;
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    workspaceVersions.set(pkg.name, pkg.version);
  }
  const licenses = [];
  for (const item of ITEMS) {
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
    assert.deepEqual(pkg.dependencies, item.dependencies, item.name + ' exact local-only dependencies');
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
      assert.match(version, /^0\.1\.0-k\d+\.\d+$/, item.name + ' dependency range must be an exact local workspace version: ' + dep);
      assert.equal(workspaceVersions.get(dep), version, item.name + ' dependency pin must equal the workspace package version: ' + dep);
      assert.match(dep, /^engram-/, item.name + ' dependency must be a local engram package: ' + dep);
      assert.equal(pkg.dependencies['engram-sqlite-store'], undefined, item.name + ' must not depend on sqlite-store');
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
    assert.ok(license.length > 900, item.name + ' expects the full MIT text, not a stub');
    licenses.push(license);

    const readmePath = path.join(root, 'README.md');
    const readme = readFileSync(readmePath, 'utf8');
    assert.ok(readme.length > 1000, item.name + ' README must be a real contract document');
    assert.equal(statSync(readmePath).isFile(), true);
    for (const needle of item.readmeNeedles) assert.ok(readme.includes(needle), item.name + ' README must document: ' + needle);
  }
  assert.equal(licenses[0], licenses[1], 'both K7a packages carry the same full MIT LICENSE text');
  assert.ok(existsSync(CHARTER_PATH), 'the project charter must exist');
  const charter = readFileSync(CHARTER_PATH, 'utf8');
  assert.ok(charter.includes('engram-view-api'), 'the project charter must list engram-view-api');
  assert.ok(charter.includes('engram-ui-shell'), 'the project charter must list engram-ui-shell');
});

test('both K7a sources stay inside the package with an allowlisted, dependency-declared import boundary; no sqlite, network, timers or dynamic code', () => {
  for (const item of ITEMS) {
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
      const expected = item.imports[rel];
      assert.deepEqual([...builtins].sort(), expected.builtins, item.name + ' ' + rel + ' builtin import set');
      assert.deepEqual([...bare].sort(), expected.bare, item.name + ' ' + rel + ' bare import set');
      assert.deepEqual([...relative].sort(), expected.relative, item.name + ' ' + rel + ' relative import set');
      if (count === 0) assert.deepEqual(expected, { builtins: [], bare: [], relative: [] }, rel + ' imports nothing');
      for (const specifier of bare) assert.ok(Object.hasOwn(pkg.dependencies, specifier), item.name + ' ' + rel + ' imports undeclared dependency ' + specifier);
      for (const specifier of relative) {
        const resolved = path.resolve(srcRoot, specifier);
        const inside = path.relative(srcRoot, resolved);
        assert.ok(inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside), rel + ' -> ' + specifier + ' must stay in src');
        assert.ok(existsSync(resolved), rel + ' -> ' + specifier + ' must exist');
      }
      assert.doesNotMatch(code, /\bsqlite/i, item.name + ' ' + rel + ' must not reach a SQLite store');
      assert.doesNotMatch(code, /\b(?:fetch|https?|XMLHttpRequest|WebSocket|child_process|eval)\b/, item.name + ' ' + rel + ' must not perform network/dynamic code calls');
      assert.doesNotMatch(code, /\b(?:setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame|nextTick)\b/, item.name + ' ' + rel + ' must not schedule timers or background work');
      assert.doesNotMatch(code, /\bexecFile\b|\bspawn\b/, item.name + ' ' + rel + ' must not spawn processes');
    }
    for (const [dep, version] of Object.entries(pkg.dependencies)) {
      const depPkgPath = path.join(REPO_ROOT, 'node_modules', dep, 'package.json');
      assert.ok(existsSync(depPkgPath), item.name + ' dependency must be installed through the local workspace link: ' + dep);
      assert.equal(JSON.parse(readFileSync(depPkgPath, 'utf8')).version, version, item.name + ' ' + dep + ' workspace version');
    }
  }
});

test('public K7a export surfaces resolve by package name, match by-path imports, block deep imports and freeze the nine/four-method contracts', async () => {
  const contracts = await import('engram-contracts');
  const viewApi = await import('engram-view-api');
  const uiShell = await import('engram-ui-shell');
  for (const [item, loaded] of [[ITEMS[0], viewApi], [ITEMS[1], uiShell]]) {
    assert.deepEqual(Object.keys(loaded).sort(), item.expectedExports, item.name + ' export surface');
    assert.equal('default' in loaded, false, item.name + ' must not grow a default export');
    const byPath = await import(pathToFileURL(path.join(rootOf(item), 'src', 'index.js')).href);
    assert.deepEqual(Object.keys(loaded).sort(), Object.keys(byPath).sort(), item.name + ' by-name vs by-path exports');
    for (const key of Object.keys(loaded)) assert.equal(loaded[key], byPath[key], item.name + ' export identity: ' + key);
    for (const deep of ['src/index.js', 'src/' + item.src[2], 'src/plugin.js', 'package.json']) {
      await assert.rejects(() => import(item.name + '/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', item.name + ' deep import ' + deep);
    }
  }

  assert.equal(viewApi.VIEW_API_SERVICE, 'viewApi');
  assert.equal(viewApi.viewApiPlugin.name, 'view-api');
  assert.deepEqual([...viewApi.viewApiPlugin.inject], ['gamGraph', 'governance', 'featureSwitches']);
  assert.equal(viewApi.viewApiPlugin.inject.includes('sqliteStore'), false, 'view-api must not inject sqliteStore');
  assert.equal(typeof viewApi.viewApiPlugin.apply, 'function');
  assert.equal(typeof viewApi.ViewApi, 'function');
  assert.equal(typeof viewApi.ViewApiError, 'function');
  const viewError = new viewApi.ViewApiError('VIEW_INVALID', 'msg', { a: 1 });
  assert.equal(viewError instanceof Error, true);
  assert.equal(viewError.name, 'ViewApiError');
  assert.equal(viewError.code, 'VIEW_INVALID');
  assert.equal(viewError.message, 'msg');
  assert.deepEqual(viewError.details, { a: 1 });
  assert.equal(new viewApi.ViewApiError('VIEW_UNKNOWN').details, undefined);

  assert.equal(uiShell.UI_SHELL_SERVICE, 'uiShell');
  assert.equal(uiShell.uiShellPlugin.name, 'ui-shell');
  assert.deepEqual([...uiShell.uiShellPlugin.inject], ['viewApi', 'featureSwitches']);
  assert.equal(typeof uiShell.uiShellPlugin.apply, 'function');
  assert.equal(typeof uiShell.UiShell, 'function');
  assert.equal(typeof uiShell.UiShellError, 'function');
  assert.equal(typeof uiShell.registerUiDefinition, 'function');
  const uiError = new uiShell.UiShellError('UI_INVALID', 'msg', { a: 1 });
  assert.equal(uiError instanceof Error, true);
  assert.equal(uiError.name, 'UiShellError');
  assert.equal(uiError.code, 'UI_INVALID');
  assert.equal(uiError.message, 'msg');
  assert.deepEqual(uiError.details, { a: 1 });
  assert.equal(new uiShell.UiShellError('UI_UNKNOWN_VIEW').details, undefined);
  assert.equal(uiShell.UI_SWITCHES.length, 17);
  assert.equal(uiShell.UI_WORKBENCHES.length, 7);
  assert.ok(Object.isFrozen(uiShell.UI_SWITCHES) && Object.isFrozen(uiShell.UI_WORKBENCHES));
  for (const entry of [...uiShell.UI_SWITCHES, ...uiShell.UI_WORKBENCHES]) assert.ok(Object.isFrozen(entry));

  assert.deepEqual(contracts.VIEW_API_CONTRACT, { id: 'engram.view.api', version: '1.0.0' });
  assert.deepEqual(contracts.UI_SHELL_CONTRACT, { id: 'engram.ui.shell', version: '1.0.0' });
  assert.ok(Object.isFrozen(contracts.VIEW_API_CONTRACT) && Object.isFrozen(contracts.UI_SHELL_CONTRACT));
  assert.deepEqual([...contracts.VIEW_API_METHODS], ['overview', 'starMap', 'knowledgeTree', 'inbox', 'skillManager', 'runtimeTrace', 'controls', 'home', 'getView']);
  assert.deepEqual([...contracts.UI_SHELL_METHODS], ['bootstrap', 'getView', 'listContributions', 'registerContribution']);
  assert.equal(contracts.VIEW_API_METHODS.length, 9);
  assert.equal(contracts.UI_SHELL_METHODS.length, 4);
  assert.ok(Object.isFrozen(contracts.VIEW_API_METHODS) && Object.isFrozen(contracts.UI_SHELL_METHODS));
  assert.throws(() => { contracts.VIEW_API_METHODS.push('extra'); }, TypeError);
  assert.throws(() => { contracts.UI_SHELL_METHODS.push('extra'); }, TypeError);
  assert.deepEqual(contracts.K7_CONTRACTS, [contracts.VIEW_API_CONTRACT, contracts.UI_SHELL_CONTRACT, contracts.COMMAND_API_CONTRACT]);
  assert.equal(contracts.K7_CONTRACTS.length, 3);
  assert.equal(contracts.K7_CONTRACTS[0], contracts.VIEW_API_CONTRACT);
  assert.equal(contracts.K7_CONTRACTS[1], contracts.UI_SHELL_CONTRACT);
  assert.equal(contracts.K7_CONTRACTS[2], contracts.COMMAND_API_CONTRACT);
  assert.ok(Object.isFrozen(contracts.K7_CONTRACTS));
  assert.throws(() => { contracts.K7_CONTRACTS.push(contracts.VIEW_API_CONTRACT); }, TypeError);
  for (const group of [contracts.K1_CONTRACTS, contracts.K2_CONTRACTS, contracts.K3_CONTRACTS, contracts.K4_CONTRACTS, contracts.K5_CONTRACTS, contracts.K6_CONTRACTS]) {
    assert.equal(group.includes(contracts.VIEW_API_CONTRACT), false);
    assert.equal(group.includes(contracts.UI_SHELL_CONTRACT), false);
  }
  assert.deepEqual(Object.getOwnPropertyNames(viewApi.ViewApi.prototype).sort(), ['constructor', ...contracts.VIEW_API_METHODS].sort());
  for (const method of contracts.VIEW_API_METHODS) assert.equal(typeof viewApi.ViewApi.prototype[method], 'function', 'ViewApi.' + method);
  assert.deepEqual(Object.getOwnPropertyNames(uiShell.UiShell.prototype).sort(), ['constructor', ...contracts.UI_SHELL_METHODS].sort());
  for (const method of contracts.UI_SHELL_METHODS) assert.equal(typeof uiShell.UiShell.prototype[method], 'function', 'UiShell.' + method);
});

test('npm pack both K7a packages: exact allowlisted tarballs, byte-identical files and sound metadata', async () => {
  for (const item of ITEMS) {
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
    assert.ok(tarPaths.includes('LICENSE'), item.name + ' the packed package must carry its own LICENSE');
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
    assert.equal(packedPkg.version, '0.1.0-k7.0');
    assert.ok(!tarPaths.some((file) => file.startsWith('test/')), item.name + ' tests must not be packed');
    assert.ok(tarPaths.every((file) => file === 'LICENSE' || file === 'README.md' || file === 'package.json' || file.startsWith('src/')), item.name + ' only allowlisted files may be packed');
  }
});

test('extracted K7a tarballs import and work: view-api and ui-shell need only engram-contracts linked', async (t) => {
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k7-extract-'));
  t.after(() => rmSync(extracted, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  for (const item of ITEMS) {
    const pack = await getPack(item);
    const target = path.join(extracted, 'node_modules', item.name);
    for (const [relative, data] of pack.entries) {
      assert.ok(!path.isAbsolute(relative) && !relative.split('/').includes('..'), 'unsafe tar path: ' + relative);
      const file = path.join(target, ...relative.split('/'));
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, data);
    }
    assert.equal(existsSync(path.join(target, 'node_modules')), false, item.name + ' tarball must not bundle its own node_modules');
  }
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-gam-graph')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-governance')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-feature-switch-hub')), false);
  assert.equal(existsSync(path.join(extracted, 'node_modules', 'engram-contracts')), false, 'contracts are not installed yet either');
  // view-api now uses the declared engram-contracts helper for confirmation digests; link only that workspace package.
  cpSync(path.join(REPO_ROOT, 'packages', 'contracts'), path.join(extracted, 'node_modules', 'engram-contracts'), { recursive: true });

  const viewApiMod = await import(pathToFileURL(path.join(extracted, 'node_modules', 'engram-view-api', 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(viewApiMod).sort(), ITEMS[0].expectedExports);
  const api = new viewApiMod.ViewApi({
    graph: { listNodes: () => [], listEdges: () => [], listOutbox: () => [] },
    governance: { listRuns: () => [] }, switches: { snapshot: () => [] }, now: () => 0,
  });
  assert.deepEqual(api.overview(), { generatedAt: '1970-01-01T00:00:00.000Z', totalNodes: 0, byType: {}, byState: {}, byTheme: {}, totalEdges: 0, totalOutbox: 0 });
  assert.deepEqual(api.starMap().root, { id: 'engram-root', title: 'Engram', shape: 'icosahedron' });

  // ui-shell's only bare import is the same engram-contracts workspace package linked above.
  const uiShellMod = await import(pathToFileURL(path.join(extracted, 'node_modules', 'engram-ui-shell', 'src', 'index.js')).href);
  assert.deepEqual(Object.keys(uiShellMod).sort(), ITEMS[1].expectedExports);
  const switches = { isEnabled: (id) => id !== 'ui.inbox', snapshot: () => [{ id: 'ui.shell', enabled: false }] };
  const ui = new uiShellMod.UiShell({ viewApi: { getView: (name, options) => ({ name, options }) }, switches });
  assert.equal(ui.bootstrap().enabled, true);
  assert.equal(ui.bootstrap().contributions.length, 7);
  const served = ui.getView('star-map', { limit: 1 });
  assert.deepEqual(served, { enabled: true, view: 'star-map', data: { name: 'starMap', options: { limit: 1 } } });
  assert.equal(ui.getView('inbox').enabled, false);
});

test('root workspaces, lockfile, node_modules links and the test glob agree for both K7a packages', () => {
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.private, true);
  assert.equal(rootPkg.type, 'module');
  assert.deepEqual(rootPkg.workspaces, ['packages/*', 'packages/system/*', 'packages/adapters/*', 'packages/packs/*', 'packages/ui/*']);
  assert.equal(rootPkg.scripts && rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/system/*'));
  assert.ok(rootPkg.workspaces.includes('packages/ui/*'));
  const lock = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(lock.lockfileVersion, 3);
  assert.deepEqual(lock.packages[''].workspaces, rootPkg.workspaces);

  const manifestFiles = [...new Set(['packages/*/package.json', 'packages/system/*/package.json', 'packages/adapters/*/package.json',
    'packages/packs/*/package.json', 'packages/ui/*/package.json'].flatMap((pattern) => globSync(pattern, { cwd: REPO_ROOT }))
    .map((file) => toPosix(file)))].sort();
  const dirs = manifestFiles.map((file) => file.split('/').slice(0, -1).join('/')).sort();
  const workspaceNames = new Map();
  for (const dir of dirs) {
    const pkg = JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8'));
    workspaceNames.set(pkg.name, pkg);
  }
  const expectedKeys = new Set(['', ...dirs, ...dirs.map((dir) => 'node_modules/' + JSON.parse(readFileSync(path.join(REPO_ROOT, ...dir.split('/'), 'package.json'), 'utf8')).name)]);
  assert.deepEqual(Object.keys(lock.packages).filter((key) => !expectedKeys.has(key)), [],
    'package-lock must contain only workspace packages and their local links, no third-party entries');

  const requireFromRoot = createRequire(path.join(REPO_ROOT, 'package.json'));
  for (const item of ITEMS) {
    const root = rootOf(item);
    const pkg = readPkg(root);
    assert.ok(dirs.includes(item.dir), item.name + ' must be a workspace member (' + item.dir + ')');
    const locked = lock.packages[item.dir];
    assert.ok(locked, 'package-lock.json is missing ' + item.dir);
    assert.equal(locked.name, pkg.name);
    assert.equal(locked.version, pkg.version);
    assert.equal(locked.license, 'MIT');
    assert.deepEqual(locked.dependencies, item.dependencies);
    assert.deepEqual(locked.engines, { node: '>=24' });
    assert.equal(locked.resolved, undefined, item.name + ' workspace entry must not point at a registry tarball');
    assert.deepEqual(lock.packages['node_modules/' + pkg.name], { resolved: item.dir, link: true });
    for (const [dep, version] of Object.entries(item.dependencies)) {
      const depPkg = workspaceNames.get(dep);
      assert.ok(depPkg, item.name + ' dependency must be a workspace package: ' + dep);
      assert.equal(depPkg.version, version, item.name + ' ' + dep + ' must be pinned to the workspace version');
    }
    assert.equal(realpathSync(path.join(REPO_ROOT, 'node_modules', pkg.name)), realpathSync(root), item.name + ' node_modules link');
    assert.equal(realpathSync(requireFromRoot.resolve(pkg.name)), realpathSync(path.join(root, 'src', 'index.js')), item.name + ' require.resolve');
    assert.equal(existsSync(path.join(root, 'node_modules')), false, pkg.name + ' must not ship its own node_modules');
  }
  assert.equal(workspaceNames.has('engram-view-api'), true);
  assert.equal(workspaceNames.has('engram-ui-shell'), true);
  assert.equal(workspaceNames.get('engram-view-api').version, '0.1.0-k7.0');
  assert.equal(workspaceNames.get('engram-ui-shell').version, '0.1.0-k7.0');

  const tests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map((file) => toPosix(file));
  for (const required of [
    'packages/system/view-api/test/view-api.test.js',
    'packages/system/view-api/test/view-api-adversarial.test.js',
    'packages/ui/ui-shell/test/ui-shell.test.js',
    'packages/ui/ui-shell/test/ui-shell-adversarial.test.js',
    'packages/ui/ui-shell/test/k7a-package-boundary.test.js',
    'packages/ui/ui-shell/test/star-map.test.js',
    'packages/ui/ui-shell/test/panel-ui.test.js',
  ]) {
    assert.ok(tests.includes(required), 'root test glob must include ' + required);
  }
});
