// plan: K7b package-boundary checks for the pure star-map Canvas renderer. Read-only against src.
// Covers: zero-import/browser-safe source (no Node builtins, DOM globals, timers, randomness), the exact
// export surface of src/star-map.js and its re-export through engram-ui-shell, a bare vm realm with only
// structuredClone, manifest/allowlist/import boundary, the root+package test globs, a real npm pack
// (exact allowlist, byte-identical files, sound metadata), an extracted tarball that imports/draws with
// zero dependencies (and its index with only engram-contracts linked), and README/implementation agreement
// on exports, defaults, ranges, scene/return fields, canvas primitives and the six ui.star-map.* switches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { createContext, runInContext } from 'node:vm';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(PKG_ROOT, '..', '..', '..');
const STAR_MAP = path.join(PKG_ROOT, 'src', 'star-map.js');
const README_PATH = path.join(PKG_ROOT, 'README.md');
const CHARTER_PATH = path.join(REPO_ROOT, 'docs', '项目章程.md');
const LF = String.fromCharCode(10);
const NUL = String.fromCharCode(0);
const BT = String.fromCharCode(96);
const toPosix = (value) => value.split(path.sep).join('/');
const sha1 = (bytes) => createHash('sha1').update(bytes).digest('hex');
const sha512base64 = (bytes) => createHash('sha512').update(bytes).digest('base64');
const readPkg = () => JSON.parse(readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
const codeOnly = (text) => text.split(LF).filter((line) => !line.trim().startsWith('//')).join(LF);

const EXPECTED_EXPORTS = ['STAR_MAP_DEFAULTS', 'STAR_MAP_LAYOUTS', 'StarMapRenderError', 'buildStarMapScene', 'drawStarMap', 'themeColor'].sort();
const CANVAS_PRIMITIVES = ['beginPath', 'moveTo', 'lineTo', 'closePath', 'stroke', 'fill', 'arc', 'ellipse', 'fillRect', 'clearRect', 'fillText', 'save', 'restore'].sort();
const STYLE_KEYS = ['globalAlpha', 'strokeStyle', 'fillStyle', 'lineWidth', 'font', 'textAlign', 'textBaseline'].sort();
const EXPECTED_SRC_FILES = ['errors.js', 'index.js', 'local-app.js', 'panels.js', 'plugin.js', 'star-map.js', 'ui-shell.js'];
const EXPECTED_PACK_PATHS = ['LICENSE', 'README.md', 'package.json', 'src/errors.js', 'src/index.js', 'src/local-app.js', 'src/panels.js', 'src/plugin.js', 'src/star-map.js', 'src/ui-shell.js'].sort();
const SWITCH_KEYS = ['labels', 'layers', 'relations', 'motion', 'breathing', 'stardust'];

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

let packCache = null;
function getPack() {
  if (!packCache) packCache = packDirectory();
  return packCache;
}
function packDirectory() {
  const destination = mkdtempSync(path.join(tmpdir(), 'engram-k7b-pack-'));
  try {
    const env = {
      ...process.env,
      npm_config_update_notifier: 'false',
      npm_config_fund: 'false',
      npm_config_audit: 'false',
    };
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
    return { info, tarball, entries, destination };
  } finally {
    rmSync(destination, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
function miniCtx() {
  const ctx = { ops: 0, fillTexts: [], fillTextLog: [], path: [], globalAlpha: 1, strokeStyle: '', fillStyle: '', lineWidth: 1 };
  ctx.beginPath = () => { ctx.path = []; ctx.ops += 1; };
  ctx.moveTo = (x, y) => { ctx.path.push([x, y]); ctx.ops += 1; };
  ctx.lineTo = (x, y) => { ctx.path.push([x, y]); ctx.ops += 1; };
  ctx.closePath = () => { ctx.ops += 1; };
  ctx.stroke = () => { ctx.ops += 1; };
  ctx.fill = () => { ctx.ops += 1; };
  ctx.arc = (x, y, r) => { ctx.path.push(['arc', r]); ctx.ops += 1; };
  ctx.ellipse = () => { ctx.ops += 1; };
  ctx.fillRect = () => { ctx.ops += 1; };
  ctx.clearRect = () => { ctx.ops += 1; };
  ctx.fillText = (text, x, y) => { ctx.fillTexts.push(text); ctx.fillTextLog.push([text, x, y]); ctx.ops += 1; };
  ctx.save = () => { ctx.ops += 1; };
  ctx.restore = () => { ctx.ops += 1; };
  return ctx;
}
function demoModel() {
  return {
    root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' },
    themes: [{ id: 'theme-work', theme: 'work', label: 'work', shape: 'sphere', count: 3 }],
    nodes: [
      { id: 'm1', typeId: 'memory.fact', state: 'active', title: 'Memory One', themeId: 'theme-work', shape: 'dodecahedron' },
      { id: 'e1', typeId: 'experience.lesson', state: 'verified', title: 'Experience One', themeId: 'theme-work', shape: 'octahedron' },
      { id: 's1', typeId: 'skill.entry', state: 'draft', title: 'Skill One', themeId: 'theme-work', shape: 'cube' },
    ],
    edges: [{ id: 'edge-1', fromId: 'm1', toId: 'e1', relation: 'supports' }, { id: 'edge-2', fromId: 'e1', toId: 's1', relation: 'derived' }],
  };
}

test('K7b renderer source is pure: zero imports, no Node builtins/DOM/timers/randomness, documented Canvas primitives only, exact six-export surface', async () => {
  const source = readFileSync(STAR_MAP, 'utf8');
  const code = codeOnly(source);
  assert.ok(source.length > 5000, 'star-map.js is a real implementation');
  // zero module imports: nothing from node:, no bare/relative specifier, no dynamic import or require
  assert.equal(code.includes('import'), false, 'star-map.js must not use static/dynamic import');
  assert.equal(code.includes('require('), false, 'star-map.js must not use require');
  assert.equal(code.includes('node:'), false, 'star-map.js must not reference node: builtins');
  const tokens = new Set(code.split(/[^A-Za-z0-9_$]+/));
  for (const banned of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLCanvasElement', 'OffscreenCanvas', 'Image', 'ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'localStorage', 'sessionStorage', 'matchMedia', 'getComputedStyle', 'devicePixelRatio', 'performance',
    'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'requestAnimationFrame', 'cancelAnimationFrame', 'nextTick',
    'process', 'Buffer', 'global', '__dirname', '__filename', 'eval', 'Function', 'WebSocket', 'XMLHttpRequest', 'fetch', 'require']) {
    assert.equal(tokens.has(banned), false, 'star-map.js must not reference ' + banned);
  }
  for (const bannedText of ['Math.random', 'Date.now', 'new Date', 'getRandomValues', 'performance.now', 'child_process', 'sqlite', 'http://', 'https://']) {
    assert.equal(code.includes(bannedText), false, 'star-map.js must not reference ' + bannedText);
  }
  assert.ok(code.includes('structuredClone'), 'the viewModel is snapshotted with the standard structuredClone global');

  // every ctx member touched is one of the 13 documented Canvas primitives; every styled property is a valid 2D style
  const ctxMembers = [...new Set([...code.matchAll(/ctx[.]([A-Za-z_$][A-Za-z0-9_$]*)/g)].map((m) => m[1]))].sort();
  assert.deepEqual(ctxMembers, CANVAS_PRIMITIVES, 'ctx members used are exactly the documented canvas primitives');
  const styleKeys = [...new Set([...code.matchAll(/setStyle[(]ctx, '([A-Za-z]+)'/g)].map((m) => m[1]))].sort();
  assert.deepEqual(styleKeys, STYLE_KEYS, 'ctx properties set are only standard 2D style fields');
  // the option-gated required list adds only documented primitives
  for (const name of ['beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'closePath', 'ellipse']) assert.ok(code.includes("'" + name + "'"), 'required-primitive list mentions ' + name);

  const mod = await import(pathToFileURL(STAR_MAP).href);
  assert.deepEqual(Object.keys(mod).sort(), EXPECTED_EXPORTS);
  assert.equal('default' in mod, false);
  assert.deepEqual([...mod.STAR_MAP_LAYOUTS], ['orbit', 'layers']);
  assert.equal(Object.isFrozen(mod.STAR_MAP_LAYOUTS), true);
  assert.equal(Object.isFrozen(mod.STAR_MAP_DEFAULTS), true);
  assert.equal(mod.STAR_MAP_DEFAULTS.labels, false);
  for (const key of SWITCH_KEYS.slice(1)) assert.equal(mod.STAR_MAP_DEFAULTS[key], true);
  assert.match(mod.themeColor('theme-work'), /^hsl\([0-9]{1,3}, [0-9]{1,2}%, [0-9]{1,2}%\)$/);
});

test('the renderer runs in a bare vm realm that exposes only structuredClone: no DOM, no Node globals, no timers are reachable', async () => {
  const source = readFileSync(STAR_MAP, 'utf8');
  const stripped = source.replace(/^export[ ]+/gm, '');
  assert.equal(stripped.includes('export '), false, 'only top-level export keywords are stripped for the vm probe');
  const sandbox = createContext({ structuredClone });
  const api = runInContext(stripped + LF + ';({ STAR_MAP_LAYOUTS: STAR_MAP_LAYOUTS, STAR_MAP_DEFAULTS: STAR_MAP_DEFAULTS, themeColor: themeColor, buildStarMapScene: buildStarMapScene, drawStarMap: drawStarMap, StarMapRenderError: StarMapRenderError })', sandbox, { filename: 'star-map.vm.js' });
  assert.deepEqual(Object.keys(api).sort(), EXPECTED_EXPORTS);
  assert.equal(runInContext("typeof window === 'undefined' && typeof document === 'undefined' && typeof setTimeout === 'undefined' && typeof setInterval === 'undefined' && typeof requestAnimationFrame === 'undefined' && typeof process === 'undefined' && typeof Buffer === 'undefined' && typeof fetch === 'undefined'", sandbox), true);
  const isRealmReferenceError = (error) => error && error.name === 'ReferenceError';
  assert.throws(() => runInContext('document', sandbox), isRealmReferenceError);
  assert.throws(() => runInContext('setTimeout', sandbox), isRealmReferenceError);
  assert.throws(() => runInContext('process', sandbox), isRealmReferenceError);
  const inRealm = (json) => runInContext('JSON.parse(' + JSON.stringify(JSON.stringify(json)) + ')', sandbox);
  const model = demoModel();
  for (const layout of ['orbit', 'layers']) {
    const scene = api.buildStarMapScene(inRealm(model), inRealm({ layout, width: 800, height: 600, motion: false, breathing: false, labels: true, selectedId: 'm1' }));
    assert.equal(scene.nodes.length, 3); assert.equal(scene.themes.length, 1); assert.equal(scene.edges.length, 2);
    const ctx = miniCtx();
    const result = api.drawStarMap(ctx, inRealm(model), inRealm({ layout, width: 800, height: 600, motion: false, breathing: false, labels: true, selectedId: 'm1' }));
    assert.equal(result.layout, layout); assert.equal(result.nodes, 3); assert.equal(result.edges, 2); assert.equal(result.themes, 1);
    assert.ok(result.textDraws > 0); assert.equal(ctx.fillTexts.length, result.textDraws);
    assert.ok(ctx.fillTexts.includes('Engram')); assert.ok(ctx.fillTexts.includes('Memory One'));
    assert.ok(ctx.ops > 0);
  }
});

test('package manifest, allowlist, import boundary, bare/deep import surface and test globs agree for the K7b renderer', async () => {
  const pkg = readPkg();
  assert.equal(pkg.name, 'engram-ui-shell');
  assert.equal(pkg.private, true); assert.equal(pkg.type, 'module'); assert.equal(pkg.license, 'MIT');
  assert.deepEqual(pkg.exports, { '.': './src/index.js' }, 'only the root export is exposed; star-map.js is not a subpath export');
  assert.equal(pkg.main, undefined);
  assert.deepEqual([...pkg.files].sort(), ['LICENSE', 'README.md', 'src']);
  assert.equal(pkg.scripts.test, 'node --test "test/*.test.js"');
  assert.deepEqual(Object.keys(pkg.dependencies).sort(), ['engram-contracts', 'engram-feature-switch-hub', 'engram-view-api']);
  const srcFiles = walk(path.join(PKG_ROOT, 'src')).map((file) => toPosix(path.relative(path.join(PKG_ROOT, 'src'), file))).sort();
  assert.deepEqual(srcFiles, [...EXPECTED_SRC_FILES].sort());
  assert.ok(existsSync(STAR_MAP));
  assert.ok(existsSync(CHARTER_PATH), 'the project charter exists');
  assert.ok(readFileSync(CHARTER_PATH, 'utf8').includes('engram-ui-shell'), 'the project charter lists engram-ui-shell');

  // star-map.js imports nothing; index.js adds only the relative star-map re-export inside src
  const starCode = codeOnly(readFileSync(STAR_MAP, 'utf8'));
  assert.equal(starCode.includes('import'), false);
  const indexCode = codeOnly(readFileSync(path.join(PKG_ROOT, 'src', 'index.js'), 'utf8'));
  const indexImports = [...indexCode.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  assert.ok(indexImports.includes('./star-map.js'), 'index re-exports the renderer');
  for (const spec of indexImports) assert.ok(spec.startsWith('./') && existsSync(path.join(PKG_ROOT, 'src', spec.slice(2))), 'index import ' + spec + ' stays inside src');
  for (const name of EXPECTED_EXPORTS) assert.ok(indexCode.includes(name), 'index.js re-exports ' + name);

  // package-name import exposes the renderer; identity matches the by-path module; deep imports are blocked
  const pkgMod = await import('engram-ui-shell');
  const byPath = await import(pathToFileURL(STAR_MAP).href);
  const indexMod = await import(pathToFileURL(path.join(PKG_ROOT, 'src', 'index.js')).href);
  for (const name of EXPECTED_EXPORTS) {
    assert.equal(typeof pkgMod[name], typeof byPath[name], 'package root exposes ' + name);
    assert.equal(pkgMod[name], byPath[name], 'package root and src/star-map.js share ' + name);
    assert.equal(indexMod[name], byPath[name], 'index.js and src/star-map.js share ' + name);
  }
  for (const deep of ['src/star-map.js', 'src/index.js', 'src/plugin.js', 'package.json', 'test/star-map-adversarial.test.js']) {
    await assert.rejects(() => import('engram-ui-shell/' + deep), (error) => error && error.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED', 'deep import blocked: ' + deep);
  }

  // package test script glob and root test glob both pick up the new K7b files
  const pkgTests = globSync('test/*.test.js', { cwd: PKG_ROOT }).map(toPosix).sort();
  for (const required of ['test/star-map.test.js', 'test/star-map-adversarial.test.js', 'test/k7b-package-boundary.test.js', 'test/ui-shell.test.js', 'test/ui-shell-adversarial.test.js', 'test/k7a-package-boundary.test.js', 'test/panel-ui.test.js']) {
    assert.ok(pkgTests.includes(required), 'ui-shell test glob includes ' + required);
  }
  const rootTests = globSync('packages/**/*.test.js', { cwd: REPO_ROOT }).map(toPosix);
  for (const required of ['packages/ui/ui-shell/test/star-map-adversarial.test.js', 'packages/ui/ui-shell/test/k7b-package-boundary.test.js']) {
    assert.ok(rootTests.includes(required), 'root test glob includes ' + required);
  }
  const rootPkg = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.scripts.test, 'node --test "packages/**/*.test.js"');
  assert.ok(rootPkg.workspaces.includes('packages/ui/*'));
});

test('real npm pack: exact allowlist tarball with src/star-map.js byte-identical to the working tree, sound metadata, no tests packed', async () => {
  const pkg = readPkg();
  const { info, tarball, entries } = await getPack();
  const tarPaths = [...entries.keys()].sort();
  assert.deepEqual(tarPaths, EXPECTED_PACK_PATHS, 'tarball allowlist');
  assert.deepEqual(info.files.map((file) => file.path).sort(), EXPECTED_PACK_PATHS, 'npm pack --json file list');
  assert.equal(info.name, pkg.name); assert.equal(info.version, pkg.version);
  assert.equal(info.filename, pkg.name + '-' + pkg.version + '.tgz');
  assert.equal(info.size, tarball.length);
  assert.equal(info.shasum, sha1(tarball));
  assert.equal(info.integrity, 'sha512-' + sha512base64(tarball));
  assert.equal(info.unpackedSize, info.files.reduce((sum, file) => sum + file.size, 0));
  assert.equal(info.entryCount, EXPECTED_PACK_PATHS.length);
  assert.deepEqual(info.bundled, []);
  assert.equal(tarPaths.some((p) => p.startsWith('test/')), false, 'tests are never packed');
  assert.equal(tarPaths.some((p) => p.includes('star-map.test') || p.includes('adversarial') || p.includes('boundary')), false);
  for (const pathInPack of tarPaths) {
    const onDisk = readFileSync(path.join(PKG_ROOT, ...pathInPack.split('/')));
    assert.ok(entries.get(pathInPack).equals(onDisk), 'packed bytes differ from the working tree: ' + pathInPack);
    assert.ok(!pathInPack.includes('\\') && !pathInPack.split('/').includes('..') && !path.isAbsolute(pathInPack));
  }
  const packedPkg = JSON.parse(entries.get('package.json').toString('utf8'));
  assert.deepEqual(packedPkg.exports, { '.': './src/index.js' });
  assert.deepEqual(packedPkg.files, pkg.files);
  assert.deepEqual(packedPkg.dependencies, pkg.dependencies);
  assert.deepEqual(packedPkg.scripts, pkg.scripts, 'packed metadata keeps scripts unchanged');
  // star-map.js is packed and its bytes equal the working file (hash anchor in the report, not pinned here)
  assert.ok(entries.get('src/star-map.js').equals(readFileSync(STAR_MAP)));
  assert.equal(entries.get('src/star-map.js').includes('export function drawStarMap'), true);
});

test('extracted K7b tarball: the renderer imports and draws with zero installed dependencies; the package index works with only engram-contracts linked', async (t) => {
  const { entries } = await getPack();
  const extracted = mkdtempSync(path.join(tmpdir(), 'engram-k7b-extract-'));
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
  // the isolated renderer needs no bare import at all: import it straight from the extracted tree and draw
  const iso = await import(pathToFileURL(path.join(target, 'src', 'star-map.js')).href);
  assert.deepEqual(Object.keys(iso).sort(), EXPECTED_EXPORTS);
  const model = demoModel();
  for (const layout of ['orbit', 'layers']) {
    const ctx = miniCtx();
    const result = iso.drawStarMap(ctx, model, { layout, width: 800, height: 600, motion: false, breathing: false, labels: true, selectedId: 'm1' });
    assert.equal(result.nodes, 3); assert.equal(result.edges, 2); assert.equal(result.themes, 1);
    assert.equal(ctx.fillTexts.length, result.textDraws);
    assert.ok(ctx.fillTexts.includes('Engram')); assert.ok(ctx.fillTexts.includes('Engram · ' + layout));
  }
  // link only engram-contracts, then the extracted package index loads and its star-map exports work
  cpSync(path.join(REPO_ROOT, 'packages', 'contracts'), path.join(extracted, 'node_modules', 'engram-contracts'), { recursive: true });
  const pkgMod = await import(pathToFileURL(path.join(target, 'src', 'index.js')).href);
  for (const name of EXPECTED_EXPORTS) assert.equal(pkgMod[name], iso[name], 'extracted index re-exports ' + name);
  const ctx = miniCtx();
  const result = pkgMod.drawStarMap(ctx, model, { layout: 'orbit', width: 960, height: 640, labels: false, motion: false, breathing: false });
  assert.equal(result.textDraws, 0); assert.equal(ctx.fillTexts.length, 0); assert.equal(result.nodes, 3);
});

test('README and implementation agree: exports, defaults, ranges, scene/return fields, canvas primitives, six ui.star-map.* switches and time-freeze wording', async () => {
  const readme = readFileSync(README_PATH, 'utf8');
  const mod = await import(pathToFileURL(STAR_MAP).href);
  const { UI_SWITCHES } = await import('../src/ui-shell.js');
  assert.ok(readme.includes('## Star map renderer'), 'README documents the star map renderer section');
  assert.ok(readme.includes('src/star-map.js'));
  assert.ok(readme.includes('no Node imports, no DOM globals, no timers'));
  assert.ok(readme.includes('does not own a canvas element, resize observer or requestAnimationFrame'));

  // exports line equals the real export surface
  const exportsLine = readme.split(LF).find((line) => line.startsWith('Exports:'));
  assert.ok(exportsLine, 'README has an Exports line');
  const spanned = exportsLine.split(BT).filter((_, i) => i % 2 === 1);
  const readmeExports = spanned.map((code) => code.split('(')[0].trim()).sort();
  assert.deepEqual(readmeExports, Object.keys(mod).sort(), 'README exports match the module export surface');

  // documented defaults equal STAR_MAP_DEFAULTS
  assert.ok(readme.includes('width 960, height 640, time 0, labels **false**'));
  assert.ok(readme.includes('layers/relations/motion/breathing/stardust **true**'));
  assert.ok(readme.includes("STAR_MAP_LAYOUTS = ['orbit','layers']"));
  assert.deepEqual(mod.STAR_MAP_DEFAULTS, { layout: 'orbit', width: 960, height: 640, time: 0, labels: false, layers: true, relations: true, motion: true, breathing: true, stardust: true });
  assert.deepEqual([...mod.STAR_MAP_LAYOUTS], ['orbit', 'layers']);
  const defaultScene = mod.buildStarMapScene(demoModel());
  assert.equal(defaultScene.layout, 'orbit'); assert.equal(defaultScene.width, 960); assert.equal(defaultScene.height, 640); assert.equal(defaultScene.time, 0);

  // documented ranges match the validator boundaries
  assert.ok(readme.includes('Width 320..8192, height 240..8192, time finite ≥0'));
  const m = demoModel();
  for (const ok of [{ width: 320 }, { width: 8192 }, { height: 240 }, { height: 8192 }, { time: 0 }, { time: 1e9 }]) assert.doesNotThrow(() => mod.buildStarMapScene(m, ok));
  for (const bad of [{ width: 319 }, { width: 8193 }, { height: 239 }, { height: 8193 }, { time: -1 }, { time: NaN }, { time: Infinity }]) assert.throws(() => mod.buildStarMapScene(m, bad), (e) => e instanceof mod.StarMapRenderError && e.code === 'STAR_MAP_INVALID');
  assert.ok(readme.includes('unknown option/bad type/layout'));
  assert.ok(readme.includes('STAR_MAP_INVALID'));

  // documented scene field list equals the real keys
  const sceneMarker = 'returns deterministic scene geometry: ';
  const sceneAt = readme.indexOf(sceneMarker);
  assert.ok(sceneAt >= 0);
  const sceneOpen = readme.indexOf('{', sceneAt); const sceneClose = readme.indexOf('}', sceneOpen);
  const readmeSceneFields = readme.slice(sceneOpen + 1, sceneClose).split(',').map((s) => s.trim()).sort();
  assert.deepEqual(readmeSceneFields, Object.keys(mod.buildStarMapScene(m, { layout: 'orbit' })).sort(), 'README scene fields match');

  // documented return field list equals the real keys
  const retAt = readme.indexOf('It returns ', sceneClose);
  assert.ok(retAt >= 0);
  const retOpen = readme.indexOf('{', retAt); const retClose = readme.indexOf('}', retOpen);
  const readmeReturnFields = readme.slice(retOpen + 1, retClose).split(',').map((s) => s.trim()).sort();
  const ctx = miniCtx();
  const result = mod.drawStarMap(ctx, m, { layout: 'layers', width: 800, height: 600, motion: false, breathing: false });
  assert.deepEqual(readmeReturnFields, Object.keys(result).sort(), 'README return fields match');

  // documented canvas primitive list equals the primitives the source actually calls
  const primAt = readme.indexOf('standard canvas primitives: ');
  assert.ok(primAt >= 0);
  const primEnd = readme.indexOf('.', primAt);
  const readmePrims = readme.slice(primAt + 'standard canvas primitives: '.length, primEnd).split('/').map((s) => s.trim()).sort();
  const code = codeOnly(readFileSync(STAR_MAP, 'utf8'));
  const usedPrims = [...new Set([...code.matchAll(/ctx[.]([A-Za-z_$][A-Za-z0-9_$]*)/g)].map((mm) => mm[1]))].sort();
  assert.deepEqual(readmePrims, usedPrims, 'README canvas primitive list equals ctx members used');

  // every option switch maps to an existing ui.star-map.* manifest entry with the same default
  for (const key of SWITCH_KEYS) {
    const id = 'ui.star-map.' + key;
    const entry = UI_SWITCHES.find((sw) => sw.id === id);
    assert.ok(entry, 'manifest entry exists: ' + id);
    assert.equal(entry.owner, 'ui-shell');
    assert.deepEqual([...entry.dependsOn], ['ui.star-map']);
    assert.equal(entry.default, mod.STAR_MAP_DEFAULTS[key], 'manifest default equals STAR_MAP_DEFAULTS.' + key + ' for ' + id);
    assert.ok(readme.includes(BT + id + BT), 'README documents ' + id);
  }
  assert.equal(UI_SWITCHES.find((sw) => sw.id === 'ui.star-map.labels').default, false);
  assert.ok(readme.includes('ui.star-map.labels') && readme.includes('default **false**'));

  // README's time-freeze wording is real: motion:false + breathing:false makes time irrelevant to the whole stream
  for (const layout of ['orbit', 'layers']) {
    const a = miniCtx(); const b = miniCtx();
    mod.drawStarMap(a, m, { layout, width: 800, height: 600, time: 1, motion: false, breathing: false, labels: true });
    mod.drawStarMap(b, m, { layout, width: 800, height: 600, time: 50, motion: false, breathing: false, labels: true });
    assert.deepEqual(a.fillTexts, b.fillTexts);
    assert.equal(a.ops, b.ops, 'documented time-freeze: identical command count across time');
    assert.equal(a.fillTextLog.length, b.fillTextLog.length);
    assert.deepEqual(a.fillTextLog, b.fillTextLog);
  }
  // README's labels-default false / labels-true-adds-all wording is real
  const off = miniCtx(); mod.drawStarMap(off, m, { layout: 'layers', width: 800, height: 600, motion: false, breathing: false });
  assert.equal(off.fillTexts.length, 0);
  const on = miniCtx(); mod.drawStarMap(on, m, { layout: 'layers', width: 800, height: 600, motion: false, breathing: false, labels: true });
  for (const needle of ['work', 'Engram', 'Memory One', 'Experience One', 'Skill One', 'memory', 'experience', 'skill', 'Engram · layers']) assert.ok(on.fillTexts.includes(needle), 'labels:true includes ' + needle);
  assert.ok(on.fillTexts.length > off.fillTexts.length);
});
