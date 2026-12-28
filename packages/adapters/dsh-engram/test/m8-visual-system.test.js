// plan: m8-P3 VC-VISUAL-3..7 client-side tests: ShapeGlyph truth table, legacy star geometry/budget,
// de-ai-ui CSS redlines, copy/icons accessibility and the reserved StarSkin resolver.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));

function loadModule(react, extra = {}) {
  let definition; const listeners = new Map();
  const window = { __ModuleLoader__: { load(d) { definition = d; } }, devicePixelRatio: 1, __listeners: listeners,
    addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); } };
  const document = { hidden: false, documentElement: { addEventListener() {}, removeEventListener() {} }, body: { addEventListener() {}, removeEventListener() {} }, addEventListener() {}, removeEventListener() {} };
  const performance = { now: () => Date.now() };
  const ctx = vm.createContext({ window, document, performance, require: (name) => { if (name === 'react') return react; throw new Error('unexpected require ' + name); }, ...extra });
  new vm.Script(fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(ctx);
  assert.equal(definition.id, 'dsh-engram'); const plugin = definition.factory(ctx.require); return { definition, plugin, window, document };
}
function fakeCtx(initial = 'en') {
  const regs = []; const effects = []; const dicts = new Map(); const bound = new Map(); const listeners = new Set();
  let active = initial; let snapshot = Object.freeze({ active, locales: [{ id: 'zh' }, { id: 'en' }, { id: 'ja' }], revision: 0 });
  function publish() { snapshot = Object.freeze({ active, locales: snapshot.locales, revision: snapshot.revision + 1 }); for (const fn of [...listeners]) fn(); }
  const locale = {
    getSnapshot() { return snapshot; },
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    register(ns, table) { if (dicts.has(ns)) throw new Error('duplicate locale namespace ' + ns); dicts.set(ns, table); publish(); let live = true; return () => { if (!live) return; live = false; if (dicts.get(ns) === table) dicts.delete(ns); publish(); }; },
    bind(ns) { if (!bound.has(ns)) bound.set(ns, (key, params) => { const table = dicts.get(ns); const template = (table && table[active] && table[active][key]) ?? (table && table.en && table.en[key]) ?? key; return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }); return bound.get(ns); },
    setLocale(id) { if (!['en', 'zh', 'ja'].includes(id)) throw new Error('unsupported locale ' + id); active = id; publish(); },
  };
  const ctx = { slots: { inject(owner, cb) { regs.push({ owner, value: cb() }); }, register(opts, component) { return { opts, component }; } }, locale, effect(fn) { effects.push(fn()); } };
  return { ctx, regs, locale, effects, dicts };
}
function walk(node) { if (Array.isArray(node)) return node.flatMap(walk); if (!node || typeof node !== 'object') return []; return [node, ...walk(node.children ?? [])]; }
function plainReact() { return { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(v) { return [v, () => {}]; } }; }
const plain = (value) => JSON.parse(JSON.stringify(value));

const TYPE_CASES = [
  ['memory.fact', 'dodecahedron', 'fact', 'note', 'geometry'],
  ['experience.lesson', 'octahedron', 'lesson', 'compass', 'geometry'],
  ['skill.entry', 'cube', 'skill', 'wrench', 'geometry'],
  ['rule.directive', 'tetrahedron', 'rule', 'balance-scale', 'geometry'],
  ['root', 'icosahedron', 'root', 'sun', 'geometry'],
  ['theme', 'sphere', 'theme', 'orbit', 'geometry'],
];

test('VC-VISUAL-3 ShapeGlyph renders the four domains, root and theme with geometry/flat modes, icon badge and data attributes', () => {
  const { plugin } = loadModule(plainReact());
  const v = plugin.__visual; assert.ok(v); assert.equal(Object.prototype.propertyIsEnumerable.call(plugin, '__visual'), false, 'test seam stays non-enumerable');
  assert.equal(v.ShapeGlyph({ typeId: 'memory.fact', size: 24 }).type, 'svg');
  for (const [typeId, shape, level, icon] of TYPE_CASES) {
    const big = v.ShapeGlyph({ typeId, size: 24 });
    assert.equal(big.type, 'svg'); assert.equal(big.props.className, 'wb-shape');
    assert.equal(big.props['data-engram-shape'], shape, typeId + ' shape');
    assert.equal(big.props['data-engram-level'], level, typeId + ' level');
    assert.equal(big.props['data-engram-visual-mode'], 'geometry', typeId + ' auto geometry at >=20');
    assert.equal(big.props['aria-hidden'], 'true'); assert.equal(big.props.focusable, 'false');
    const badge = big.children.find((child) => child && child.props && child.props.className === 'wb-shape-badge');
    assert.ok(badge, typeId + ' geometry carries the type icon badge');
    assert.equal(badge.type, 'svg'); assert.equal(badge.props['aria-hidden'], 'true'); assert.ok(badge.children.length > 0);
    const geomCount = big.children.filter((child) => child && child.props && child.props.className !== 'wb-shape-badge').length;
    assert.ok(geomCount >= 1, typeId + ' geometry draws its polyhedron/sphere');
    const small = v.ShapeGlyph({ typeId, size: 14 });
    assert.equal(small.props['data-engram-visual-mode'], 'flat', typeId + ' flat below 20');
    assert.equal(small.props['data-engram-shape'], shape); assert.equal(small.props['data-engram-level'], level);
    assert.ok(small.children.length > 0 && small.children.every((child) => child.type === 'path'), typeId + ' flat draws linear icon paths');
    assert.equal(small.children[0].props.strokeWidth, 1.5);
    assert.equal(v.ShapeGlyph({ typeId, size: 24, compact: true }).props['data-engram-visual-mode'], 'flat', typeId + ' compact forces flat');
    assert.equal(v.ShapeGlyph({ typeId, size: 14, mode: 'geometry' }).props['data-engram-visual-mode'], 'geometry', typeId + ' explicit geometry');
    assert.equal(v.ShapeGlyph({ typeId, size: 24, mode: 'flat' }).props['data-engram-visual-mode'], 'flat', typeId + ' explicit flat');
    const iconPaths = v.TYPE_VISUAL_DATA.icons[icon].paths;
    assert.deepEqual(plain(small.children.map((child) => child.props.d)), plain(iconPaths), typeId + ' flat icon matches the truth table icon ' + icon);
  }
  const unknown = v.ShapeGlyph({ typeId: 'custom.type', size: 24 });
  assert.equal(unknown.props['data-engram-shape'], 'flat'); assert.equal(unknown.props['data-engram-level'], 'flat');
  assert.equal(unknown.props['data-engram-visual-mode'], 'flat');
  assert.deepEqual(plain(unknown.children.map((child) => child.props.d)), plain(v.TYPE_VISUAL_DATA.icons.dot.paths), 'unknown uses the dot fallback icon');
  assert.equal(v.ShapeGlyph({ typeId: 'custom.type', size: 14, mode: 'geometry' }).props['data-engram-visual-mode'], 'flat', 'flat sentinel can never draw geometry');
  const tone = v.ShapeGlyph({ typeId: 'rule.directive', size: 14, tone: 'hsl(30, 60%, 50%)' });
  assert.equal(tone.props.style.color, 'hsl(30, 60%, 50%)');
});

test('VC-VISUAL-4 legacy star data keeps typeId/state and maps shapes/levels through the truth table', () => {
  const { plugin } = loadModule(plainReact());
  const v = plugin.__visual;
  const view = { root: { id: 'engram-root', title: 'Engram' }, themes: [{ id: 'theme-work', theme: 'work', label: 'Work', count: 5 }], nodes: [
    { id: 'm', typeId: 'memory.fact', state: 'active', title: 'M', themeId: 'theme-work' },
    { id: 'e', typeId: 'experience.lesson', state: 'verified', title: 'E', themeId: 'theme-work' },
    { id: 's', typeId: 'skill.entry', state: 'draft', title: 'S', themeId: 'theme-work' },
    { id: 'r', typeId: 'rule.directive', state: 'active', title: 'R', themeId: 'theme-work' },
    { id: 'x', typeId: 'custom.type', state: 'active', title: 'X', themeId: 'theme-work' },
  ], edges: [] };
  const data = v.engramLegacyStarData(view);
  const root = data.nodes.find((node) => node.kind === 'root');
  assert.equal(root.shape, 'icosahedron'); assert.equal(root.levelId, 'root'); assert.equal(root.typeId, 'root');
  const family = data.nodes.find((node) => node.kind === 'family');
  assert.equal(family.shape, 'sphere'); assert.equal(family.levelId, 'theme'); assert.equal(family.typeId, 'theme');
  const atoms = data.nodes.filter((node) => node.kind === 'experience');
  assert.deepEqual(plain(atoms.map((node) => node.typeId)), ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive', 'custom.type']);
  assert.deepEqual(plain(atoms.map((node) => node.state)), ['active', 'verified', 'draft', 'active', 'active']);
  assert.deepEqual(plain(atoms.map((node) => node.shape)), ['dodecahedron', 'octahedron', 'cube', 'tetrahedron', 'flat']);
  assert.deepEqual(plain(atoms.map((node) => node.levelId)), ['fact', 'lesson', 'skill', 'rule', null]);
  assert.ok(atoms.every((node) => node.kind === 'experience'), 'knowledge atoms keep the legacy experience animation kind');
  const solids = {
    root: data.nodes.find((node) => node.kind === 'root'),
    family: data.nodes.find((node) => node.kind === 'family'),
    memory: atoms[0], experience: atoms[1], skill: atoms[2], rule: atoms[3], unknown: atoms[4],
  };
  const counts = (solid) => solid ? [solid.vertices.length, solid.edges.length, solid.faces.length] : null;
  assert.deepEqual(counts(v.graphSolidForNode(solids.root)), [12, 30, 20], 'root icosahedron');
  assert.equal(v.graphSolidForNode(solids.family), undefined, 'theme container has no polyhedron (sphere + halo)');
  assert.deepEqual(counts(v.graphSolidForNode(solids.memory)), [20, 30, 12], 'memory dodecahedron');
  assert.deepEqual(counts(v.graphSolidForNode(solids.experience)), [6, 12, 8], 'experience octahedron');
  assert.deepEqual(counts(v.graphSolidForNode(solids.skill)), [8, 12, 6], 'skill cube');
  assert.deepEqual(counts(v.graphSolidForNode(solids.rule)), [4, 6, 4], 'rule tetrahedron');
  assert.equal(v.graphSolidForNode(solids.unknown), undefined, 'unknown type degrades to flat');
  assert.equal(v.GRAPH_POLY_BUDGET, 80);
  assert.equal(v.legacyPolyThreshold({ kind: 'root' }), 2.2); assert.equal(v.legacyPolyThreshold({ kind: 'experience' }), 2.8);
});

test('VC-VISUAL-4 geometry budget prioritises selected > hovered > root > active/pending > large screen radius and reuses entries', () => {
  const { plugin } = loadModule(plainReact());
  const v = plugin.__visual;
  const mk = (id, priority, radius) => ({ id, polyPriority: priority, polyRadius: radius, framePoly: false });
  const list = [mk('other-big', 1, 9), mk('active-small', 2, 3), mk('other-small', 1, 2), mk('active-big', 2, 8)];
  const sorted = v.allocateLegacyPolyBudget(list, 3);
  assert.equal(sorted, list, 'reuses the caller entry array');
  assert.deepEqual(list.filter((entry) => entry.framePoly).map((entry) => entry.id), ['active-big', 'active-small', 'other-big']);
  const none = [mk('sel', 5, 1), mk('hover', 4, 1), mk('root', 3, 1), mk('other', 1, 20), mk('active', 2, 2)];
  v.allocateLegacyPolyBudget(none, 2);
  assert.deepEqual(none.filter((entry) => entry.framePoly).map((entry) => entry.id).sort(), ['hover', 'root', 'sel'], 'selected/hovered/root always draw geometry even over budget');
  assert.deepEqual(none.filter((entry) => !entry.framePoly).map((entry) => entry.id).sort(), ['active', 'other']);
  const zero = [mk('selected', 5, 0.5), mk('plain', 1, 20)];
  v.allocateLegacyPolyBudget(zero, 0);
  assert.deepEqual(zero.filter((entry) => entry.framePoly).map((entry) => entry.id), ['selected'], 'selection still forces geometry with zero budget');
  const same = [mk('small', 2, 2), mk('large', 2, 12), mk('mid', 2, 6)];
  v.allocateLegacyPolyBudget(same, 2);
  assert.deepEqual(same.filter((entry) => entry.framePoly).map((entry) => entry.id), ['large', 'mid'], 'same priority ranks by screen radius');
});

test('VC-VISUAL-7 StarSkin resolver: base -> legacyGlow -> user sun/sky overrides, validation warnings and frozen defaults', () => {
  const { plugin } = loadModule(plainReact());
  const v = plugin.__visual; const resolve = v.resolveStarSkin;
  assert.deepEqual(plain(v.STAR_SKIN_TRACKS), ['host-theme', 'user-colors', 'legacy-glow']);
  const base = resolve();
  assert.equal(base.hostPolarity, 'dark'); assert.equal(base.glow, 'default'); assert.equal(base.legacyGlow, false); assert.equal(base.applied, false);
  assert.deepEqual(plain(base.warnings), []);
  assert.deepEqual(plain(base.sun), { hot: '#ffffff', glow: '#ffffff', ray: '#ffffff', core: '#ffffff' });
  assert.deepEqual(plain(base.sky), { top: '#1a1438', mid: '#0d0b26', bottom: '#050418' });
  assert.equal(Object.isFrozen(base), true); assert.equal(Object.isFrozen(base.sun), true); assert.equal(Object.isFrozen(base.sky), true); assert.equal(Object.isFrozen(base.warnings), true);
  for (const input of [undefined, null, {}]) { const resolved = resolve(input); assert.equal(resolved.applied, false); assert.deepEqual(plain(resolved.sun), plain(base.sun)); assert.deepEqual(plain(resolved.sky), plain(base.sky)); }
  const legacy = resolve({ legacyGlow: true });
  assert.equal(legacy.glow, 'legacy'); assert.equal(legacy.legacyGlow, true); assert.deepEqual(plain(legacy.sun), plain(base.sun)); assert.deepEqual(plain(legacy.sky), plain(base.sky)); assert.deepEqual(plain(legacy.warnings), []);
  const custom = resolve({ hostPolarity: 'dark', legacyGlow: true, overrides: { sun: { hot: '#ffe9a8', core: '#ffffff', bogus: '#000000' }, sky: { mid: 'rgb(12, 16, 24)' }, other: { x: 1 } } });
  assert.equal(custom.sun.hot, '#ffe9a8'); assert.equal(custom.sky.mid, 'rgb(12, 16, 24)'); assert.equal(custom.glow, 'legacy');
  assert.ok(custom.warnings.some((warning) => warning.code === 'unsupported-override' && warning.key === 'sun.bogus'));
  assert.ok(custom.warnings.some((warning) => warning.code === 'unsupported-override' && warning.key === 'other'));
  const invalid = resolve({ overrides: { sun: { hot: 'red' }, sky: { top: '#12' } } });
  assert.equal(invalid.sun.hot, '#ffffff'); assert.equal(invalid.sky.top, '#1a1438');
  assert.ok(invalid.warnings.some((warning) => warning.code === 'invalid-color' && warning.key === 'sun.hot'));
  assert.ok(invalid.warnings.some((warning) => warning.code === 'invalid-color' && warning.key === 'sky.top'));
  const lowSun = resolve({ overrides: { sun: { hot: '#111111' } } });
  assert.equal(lowSun.sun.hot, '#ffffff'); assert.ok(lowSun.warnings.some((warning) => warning.code === 'low-contrast' && warning.key === 'sun'));
  const lowSky = resolve({ overrides: { sky: { mid: '#fefefe' } } });
  assert.equal(lowSky.sun.hot, '#ffffff'); assert.equal(lowSky.sky.mid, '#0d0b26'); assert.ok(lowSky.warnings.some((warning) => warning.code === 'low-contrast' && warning.key === 'sun+sky'));
  const light = resolve({ hostPolarity: 'light' });
  assert.equal(light.hostPolarity, 'dark'); assert.ok(light.warnings.some((warning) => warning.code === 'light-polarity-deferred'));
  assert.equal(light.applied, false, 'P3 never applies light star-map visuals');
  const badPolarity = resolve({ hostPolarity: 'sepia' }); assert.ok(badPolarity.warnings.some((warning) => warning.code === 'invalid-polarity'));
  const badGlow = resolve({ legacyGlow: 'yes' }); assert.equal(badGlow.legacyGlow, false); assert.ok(badGlow.warnings.some((warning) => warning.code === 'invalid-legacy-glow'));
  const badOverrides = resolve({ overrides: [] }); assert.ok(badOverrides.warnings.some((warning) => warning.code === 'invalid-overrides'));
  const badOptions = resolve(5); assert.ok(badOptions.warnings.some((warning) => warning.code === 'invalid-options'));
  assert.equal(resolve({ legacyGlow: false }).glow, 'default');
});

async function renderShell(extra = {}) {
  const { plugin } = loadModule(plainReact(), extra); const { ctx, regs, dicts } = fakeCtx(); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component;
  const tree = walk(page());
  const css = tree.find((n) => n.type === 'style').children.join('');
  return { tree, css, dicts, plugin };
}

test('VC-VISUAL-5 de-ai-ui CSS redlines: tokens, no glow/gradient/uppercase, neutral blur only, accent <=10 and separator-only borders', async () => {
  const { tree, css, dicts } = await renderShell();
  const lines = css.split('\n');
  const rootLine = lines.find((line) => line.includes('--eng-bg: var(--dsw-alias-bg-base)')); assert.ok(rootLine, 'token root line exists');
  for (const token of ['--eng-bg:', '--eng-surface-1:', '--eng-surface-2:', '--eng-card:', '--eng-hover:', '--eng-ink:', '--eng-ink-2:', '--eng-ink-3:', '--eng-accent:', '--eng-on-accent:', '--eng-line: color-mix(in srgb, var(--eng-ink) 8%, transparent)', '--eng-accent-soft:', '--eng-s1: 4px', '--eng-s2: 8px', '--eng-s3: 16px', '--eng-s4: 20px', '--eng-s5: 24px', '--eng-s6: 32px', '--eng-r-xs: 6px', '--eng-r-sm: 8px', '--eng-r-md: 10px', '--eng-r-lg: 12px', '--eng-r-xl: 14px', '--eng-r-2xl: 16px', '--eng-r-full: 999px', '--eng-fs-caption: 11px', '--eng-fs-meta: 12px', '--eng-fs-body: 13px', '--eng-fs-base: 14px', '--eng-fs-title-sm: 16px', '--eng-fs-title: 18px', '--eng-fs-page: 22px', '--eng-fs-display: 26px', '--eng-fw-regular: 400', '--eng-fw-medium: 500', '--eng-fw-semibold: 600', '--eng-fw-bold: 700', '--eng-dur-fast: 120ms', '--eng-dur-base: 140ms', '--eng-font-sans: Inter, "Segoe UI", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei UI", "Noto Sans SC", sans-serif']) assert.ok(rootLine.includes(token), 'missing token ' + token);
  assert.ok(css.includes('font-family: var(--eng-font-sans)')); assert.ok(css.includes('font-variant-numeric: tabular-nums'));
  assert.equal(/@import|url\(/.test(css), false, 'no remote or embedded fonts');
  assert.equal(css.includes('box-shadow'), false, 'no box-shadow anywhere');
  assert.equal(css.includes('linear-gradient'), false, 'no linear-gradient');
  assert.equal(css.includes('radial-gradient'), false, 'no radial-gradient in page CSS');
  assert.equal(css.includes('saturate('), false, 'no saturated backdrop glass');
  assert.equal(css.includes('uppercase'), false, 'no uppercase transforms');
  assert.equal(css.match(/backdrop-filter/g).length, 1, 'only the top tab bar keeps a blur');
  assert.ok(css.includes('.engram-tabs {') && css.includes('backdrop-filter: blur(12px);'), 'tab bar uses a neutral blur');
  const accentLines = lines.filter((line) => line.includes('var(--eng-accent)'));
  assert.ok((css.match(/var\(--eng-accent\)/g) || []).length <= 10, 'accent references are <= 10');
  for (const line of accentLines) {
    const allowed = line.includes('--eng-accent-soft') || line.includes('.engram-tab[aria-selected') || line.includes('.engram-segmented button[aria-pressed') || line.includes('.ew-btn-primary {') || line.includes(':focus-visible { outline') || line.includes('::before') || line.includes('.wb-home-number {');
    assert.ok(allowed, 'accent is used only for allowed active/primary/focus/indicator/key-data roles: ' + line.slice(0, 160));
  }
  const allowedBorder = new Set(['0', '0 !important', '1px solid var(--eng-line)', '2px solid var(--eng-accent)']);
  for (const line of lines) {
    if (line === rootLine) continue;
    for (const match of line.matchAll(/(?:^|[;{]\s*)border(?:-(?:top|bottom|left|right))?:\s*([^;}]+)/g)) assert.ok(allowedBorder.has(match[1].trim()), 'unexpected border: ' + match[1] + ' in ' + line.slice(0, 140));
  }
  for (const line of lines) {
    if (line === rootLine) continue;
    assert.equal(/border-radius:\s*[1-9]\d*px|border-radius:\s*\d+\.\d+px/.test(line), false, 'no raw px radius: ' + line.slice(0, 140));
    assert.equal(/font-size:\s*[\d.]+px/.test(line), false, 'no raw px font-size: ' + line.slice(0, 140));
    assert.equal(/(?:^|[;{]\s*)(?:padding|margin|gap|row-gap|column-gap|padding-top|padding-right|padding-bottom|padding-left|margin-top|margin-right|margin-bottom|margin-left):[^;}]*\d+(?:\.\d+)?px/.test(line), false, 'no raw px spacing: ' + line.slice(0, 140));
  }
  assert.ok(css.includes('transition: none;') && css.includes('transition: none !important; animation: none !important;'), 'reduced motion disables all motion');
  const cacheLines = lines.filter((line) => line.includes('.engram-canvas-wrap'));
  assert.ok(cacheLines.every((line) => !line.includes('gradient') && !line.includes('box-shadow')));
  const hudLines = lines.filter((line) => line.includes('.engram-detail.engram-detail-overlay')); assert.ok(hudLines.length >= 1);
  const hud = hudLines[hudLines.length - 1]; assert.ok(hud.includes('background: var(--eng-surface-1);')); assert.equal(/backdrop-filter|box-shadow|--eng-accent/.test(hud), false, 'HUD is neutral and opaque');
  const action = lines.filter((line) => line.includes('.ew-actionbar {')).pop(); assert.ok(action.includes('background: var(--eng-surface-1);')); assert.equal(/position:\s*sticky|backdrop-filter/.test(action), false);
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), false, 'no literal colors in the stylesheet');
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(tree.find((n) => n.type === 'style').children.join('')), false);
  const table = dicts.get('engram'); assert.ok(table && table.en && table.zh);
});

test('VC-VISUAL-6 copy has no emoji or exclamation, icons are aria-hidden and text labels stay', async () => {
  const { tree, dicts, plugin } = await renderShell();
  const table = dicts.get('engram'); const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  for (const locale of ['en', 'zh']) {
    assert.ok(table[locale], locale + ' table');
    for (const [key, value] of Object.entries(table[locale])) {
      assert.equal(emoji.test(String(value)), false, locale + ' copy has no emoji: ' + key);
      assert.equal(/[!！]/.test(String(value)), false, locale + ' copy has no exclamation: ' + key);
    }
  }
  for (const key of ['ui.type.root', 'ui.type.theme']) assert.ok(table.en[key] && table.zh[key], 'type label key ' + key);
  assert.equal(table.en['studio.new'].includes('＋'), false); assert.equal(table.zh['studio.new'].includes('＋'), false);
  for (const node of tree.filter((item) => item.type === 'svg')) assert.equal(node.props['aria-hidden'], 'true', 'every inline icon is aria-hidden');
  const refresh = tree.find((node) => node.type === 'button' && node.props && node.props['data-engram-refresh'] !== undefined); assert.ok(refresh);
  assert.ok(walk(refresh).some((node) => node.type === 'svg' && node.props['aria-hidden'] === 'true'));
  assert.ok(walk(refresh).some((node) => node.children.join('').includes(table.en['ui.refresh'])), 'refresh keeps its visible text');
  const brand = tree.find((node) => node.props && node.props.className === 'engram-overline'); assert.ok(brand);
  assert.equal(walk(brand).some((node) => node.type === 'svg' && node.props['aria-hidden'] === 'true'), true, 'brand mark is an inline svg');
  assert.equal(walk(brand).some((node) => node.children.join('') === 'E'), false, 'brand text E is gone');
  assert.ok(JSON.stringify(brand).includes('v5'), 'brand keeps its text badge');
});

function starAllView(nodeCount = 0) {
  const nodes = [
    { id: 'memory-1', typeId: 'memory.fact', schemaVersion: 1, state: 'active', revision: 4, title: 'Release checklist', theme: 'work', themeId: 'theme-work', shape: 'dodecahedron', updatedAt: '2026-12-23T12:00:00.000Z' },
    { id: 'experience-1', typeId: 'experience.lesson', schemaVersion: 1, state: 'verified', revision: 2, title: 'Verify backups', theme: 'work', themeId: 'theme-work', shape: 'octahedron', updatedAt: '2026-12-23T12:01:00.000Z' },
    { id: 'skill-1', typeId: 'skill.entry', schemaVersion: 1, state: 'active', revision: 3, title: 'Release handbook', theme: 'life', themeId: 'theme-life', shape: 'cube', updatedAt: '2026-12-23T12:02:00.000Z' },
    { id: 'rule-1', typeId: 'rule.directive', schemaVersion: 1, state: 'active', revision: 1, title: 'Answer format', theme: 'life', themeId: 'theme-life', shape: 'tetrahedron', updatedAt: '2026-12-23T12:03:00.000Z' },
    { id: 'unknown-1', typeId: 'custom.type', schemaVersion: 1, state: 'active', revision: 1, title: 'Unknown type', theme: 'life', themeId: 'theme-life', shape: 'flat', updatedAt: '2026-12-23T12:04:00.000Z' },
  ];
  const themes = [
    { id: 'theme-work', theme: 'work', label: 'Work', shape: 'sphere', count: 2 },
    { id: 'theme-life', theme: 'life', label: 'Life', shape: 'sphere', count: 3 },
  ];
  if (nodeCount > 0) {
    const themeCount = 60;
    themes.length = 0; nodes.length = 0;
    for (let t = 0; t < themeCount; t += 1) themes.push({ id: 'theme-' + t, theme: 't' + t, label: 'T' + t, shape: 'sphere', count: 20 });
    const types = [['memory.fact', 'dodecahedron'], ['experience.lesson', 'octahedron'], ['skill.entry', 'cube'], ['rule.directive', 'tetrahedron']];
    for (let i = 0; i < nodeCount; i += 1) { const [typeId, shape] = types[i % types.length]; nodes.push({ id: 'n' + i, typeId, schemaVersion: 1, state: 'active', revision: 1, title: 'Node ' + i, theme: 't' + (i % themeCount), themeId: 'theme-' + (i % themeCount), shape, updatedAt: '2026-12-23T12:00:00.000Z' }); }
  }
  return { enabled: true, view: 'star-map', data: { root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' }, themes, nodes: nodes.slice(), edges: nodes.length > 0 && nodeCount === 0 ? [{ id: 'edge-1', fromId: 'memory-1', toId: 'skill-1', relation: 'related-to' }] : [], }, starSwitches: [
    { id: 'ui.star-map.labels', enabled: false }, { id: 'ui.star-map.layers', enabled: true }, { id: 'ui.star-map.relations', enabled: true },
    { id: 'ui.star-map.motion', enabled: false }, { id: 'ui.star-map.breathing', enabled: false }, { id: 'ui.star-map.stardust', enabled: false },
    { id: 'ui.star-map.enter-motion', enabled: true }, { id: 'ui.star-map.lod', enabled: true },
  ], uiSwitches: [{ id: 'ui.star-map', enabled: true }, { id: 'ui.star-map.enter-motion', enabled: true }, { id: 'ui.star-map.lod', enabled: true }] };
}
function fakeCanvas() {
  const ops = []; const arcs = []; const texts = []; const listeners = {};
  const ctx = {
    clearRect(...a) { ops.push(['clearRect', ...a]); }, fillRect(...a) { ops.push(['fillRect', ...a]); }, save() { ops.push(['save']); }, restore() { ops.push(['restore']); }, translate(...a) { ops.push(['translate', ...a]); }, scale(...a) { ops.push(['scale', ...a]); }, beginPath() {}, closePath() {}, fill() { ops.push(['fill']); }, stroke() { ops.push(['stroke']); },
    createRadialGradient(...a) { const g = { args: a, stops: [], addColorStop(offset, color) { this.stops.push([offset, color]); } }; return g; },
    createLinearGradient(...a) { const g = { args: a, stops: [], addColorStop(offset, color) { this.stops.push([offset, color]); } }; return g; },
    moveTo(...a) { ops.push(['moveTo', ...a]); }, lineTo(...a) { ops.push(['lineTo', ...a]); }, arc(...a) { arcs.push(a); ops.push(['arc', ...a]); }, ellipse(...a) { ops.push(['ellipse', ...a]); }, fillText(text, x, y) { texts.push([text, x, y]); ops.push(['text', text]); },
    setTransform(...a) { ops.push(['setTransform', ...a]); }, setLineDash(...a) { ops.push(['setLineDash', ...a]); }, drawImage(...a) { ops.push(['drawImage', ...a]); }, rect(...a) { ops.push(['rect', ...a]); }, roundRect(...a) { ops.push(['roundRect', ...a]); }, measureText(text) { return { width: String(text).length * 6.5 }; },
  };
  const canvas = { width: 960, height: 560, style: {}, getContext(kind) { assert.equal(kind, '2d'); return ctx; }, getBoundingClientRect() { return { left: 0, top: 0, width: 960, height: 560 }; }, addEventListener(type, fn) { listeners[type] = fn; }, removeEventListener(type, fn) { if (listeners[type] === fn) delete listeners[type]; } };
  return { canvas, ctx, ops, arcs, texts, listeners };
}
// m8.1: the star map is a component rendered inside the console .engram-shell; open it through the shared store
// and execute the nested EngramStarOverlay host found in the rendered page tree.
function starVisualHarness(view) {
  let clock = Date.now() + 1000; const frames = new Map(); let nextId = 1;
  const raf = { requestAnimationFrame(fn) { const id = nextId++; frames.set(id, fn); return id; }, cancelAnimationFrame(id) { frames.delete(id); } };
  const fetch = async (url) => { if (String(url).includes('name=star-map')) return { ok: true, status: 200, json: async () => ({ ok: true, view }) }; return { ok: false, status: 404, json: async () => ({ ok: false, error: 'no view' }) }; };
  const instances = new Map(); let current = null; const pending = [];
  const nextHook = (kind, init) => { if (!current.hooks[current.index]) current.hooks[current.index] = { kind, value: init() }; const h = current.hooks[current.index]; current.index += 1; return h; };
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const h = nextHook('state', () => typeof initial === 'function' ? initial() : initial); return [h.value, (v) => { h.value = typeof v === 'function' ? v(h.value) : v; }]; },
    useRef(initial) { return nextHook('ref', () => ({ current: initial })).value; },
    useEffect(fn, deps) { const h = nextHook('effect', () => ({ fn: null, deps: undefined, cleanup: null, queued: false })); const changed = !h.deps || !deps || deps.length !== h.deps.length || deps.some((d, i) => !Object.is(d, h.deps[i])); h.fn = fn; h.deps = deps; if (changed && !h.queued) { h.queued = true; pending.push(h); } },
  };
  const render = (name, Component, props) => { if (!instances.has(name)) instances.set(name, { hooks: [], index: 0 }); current = instances.get(name); current.index = 0; return Component(props); };
  const commit = () => { while (pending.length) { const h = pending.shift(); h.queued = false; if (typeof h.cleanup === 'function') h.cleanup(); const c = h.fn(); h.cleanup = typeof c === 'function' ? c : null; } };
  const { plugin } = loadModule(react, { fetch, requestAnimationFrame: raf.requestAnimationFrame, cancelAnimationFrame: raf.cancelAnimationFrame, performance: { now: () => clock } });
  const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component;
  const store = plugin.__star.getStarStore();
  const pump = (count = 1, ms = 16) => { for (let i = 0; i < count; i += 1) { clock += ms; const cbs = [...frames.values()]; frames.clear(); for (const fn of cbs) fn(clock); } };
  const renderOverlay = () => { const tree = walk(render('page', page)); const host = tree.find((node) => node.type && node.type.name === 'EngramStarOverlay'); return host ? walk(render('overlay', host.type, host.props)) : []; };
  return { plugin, store, page, renderOverlay, render, commit, pump, open(viewArg) { store.openStar({ originTab: 'home', entryRect: { left: 0, top: 0, width: 36, height: 36 }, uiSwitches: (viewArg || view).uiSwitches || [] }); } };
}

test('VC-VISUAL-4/6 star map panel: flat legend icons with labels, aria labels on icon buttons, legacy render of all domains, root and themes', async () => {
  const h = starVisualHarness(starAllView()); h.open(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  let ovTree = h.renderOverlay(); h.commit();
  const host = ovTree.find((node) => node.type && node.type.name === 'StarMapPanel'); assert.ok(host);
  const starTree = walk(h.render('stage', host.type, host.props));
  const canvasNode = starTree.find((node) => node.type === 'canvas'); assert.ok(canvasNode); assert.equal(canvasNode.props['data-engram-star-renderer'], 'legacy-v0.61.1-port');
  const first = fakeCanvas(); canvasNode.props.ref.current = first.canvas; h.commit();
  h.pump(26, 16);
  ovTree = h.renderOverlay();
  const legend = ovTree.find((node) => node.props && node.props['data-engram-star-types'] !== undefined); assert.ok(legend);
  const legendJson = JSON.stringify(legend);
  for (const typeId of ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive']) assert.ok(legendJson.includes('"typeId":"' + typeId + '"'), 'legend includes ' + typeId);
  for (const glyph of ['◆', '▣', '⬢', '⚖', '✦']) assert.equal(legendJson.includes(glyph), false, 'legend has no unicode glyph ' + glyph);
  for (const node of [...ovTree, ...starTree].filter((item) => item.type === 'svg')) assert.equal(node.props['aria-hidden'], 'true', 'star map icons are aria-hidden');
  const zoomOut = ovTree.find((node) => node.props && node.props['data-engram-star-zoom'] === 'out'); const zoomIn = ovTree.find((node) => node.props && node.props['data-engram-star-zoom'] === 'in');
  assert.ok(zoomOut && zoomIn); assert.equal(typeof zoomOut.props['aria-label'], 'string'); assert.equal(typeof zoomIn.props['aria-label'], 'string');
  assert.ok(walk(zoomOut).some((node) => node.type === 'svg' && node.props['aria-hidden'] === 'true')); assert.ok(walk(zoomIn).some((node) => node.type === 'svg' && node.props['aria-hidden'] === 'true'));
  assert.ok(first.arcs.length > 0 && first.ops.some((op) => op[0] === 'lineTo'), 'legacy star sea draws halos and geometry');
  assert.equal(first.texts.length, 0, 'labels stay off by default');
});

test('VC-VISUAL-4 1200-node legacy orbit smoke does not throw and still draws the star sea', async () => {
  const view = starAllView(1200); assert.equal(view.data.nodes.length, 1200); assert.equal(view.data.themes.length, 60);
  const h = starVisualHarness(view); h.open(); await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0));
  const ovTree = h.renderOverlay(); h.commit();
  const host = ovTree.find((node) => node.type && node.type.name === 'StarMapPanel'); assert.ok(host);
  const starTree = walk(h.render('stage', host.type, host.props)); const canvasNode = starTree.find((node) => node.type === 'canvas'); assert.ok(canvasNode);
  const surface = fakeCanvas(); canvasNode.props.ref.current = surface.canvas; h.commit();
  assert.doesNotThrow(() => { h.pump(26, 16); });
  assert.ok(surface.arcs.length > 0, '1200 nodes still paint halos and stars after the reveal');
  assert.ok(surface.ops.length > 100);
});
