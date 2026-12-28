// m8.1 VC-NAV-1..9: two navigation positions (top bar / left rail), single-row header, star entry and
// layout control follow the menu, retired-right preference fallback, CSS redlines and a11y/copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { UI_SWITCHES } from 'engram-ui-shell';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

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
function text(node) {
  if (node === null || node === undefined || node === false || node === true) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (typeof node === 'object') return text(node.children ?? []);
  return '';
}
function byAttr(tree, attr, value) { return tree.filter((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, attr) && (value === undefined || n.props[attr] === value)); }
function one(tree, attr, value) { return byAttr(tree, attr, value)[0]; }
function plainReact() { return { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(v) { return [v, () => {}]; } }; }

function uiHarness(extra = {}, initialLocale = 'en', seed = {}) {
  const states = []; const setters = []; const refs = []; const pending = []; const cleanups = []; let cursor = 0; let pageHooks = 0;
  for (const key of Object.keys(seed)) states[Number(key)] = seed[key];
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; if (!setters[i]) setters[i] = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }; return [states[i], setters[i]]; },
    useRef(initial) { const i = cursor++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
    useEffect(fn) { pending.push(fn); },
  };
  const { plugin, window: mockWindow, document: mockDocument } = loadModule(react, extra);
  const { ctx, regs, locale, dicts } = fakeCtx(initialLocale); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component;
  return {
    states, setters, refs, pending, react, page, locale, dicts, window: mockWindow, document: mockDocument, plugin,
    renderPage() { pending.length = 0; cursor = 0; const out = page(); pageHooks = cursor; return walk(out); },
    renderChild(element) { pending.length = 0; cursor = pageHooks; return walk(element.type(element.props)); },
    commit() { for (const c of cleanups.splice(0)) c(); for (const fn of pending.splice(0)) { const c = fn(); if (typeof c === 'function') cleanups.push(c); } },
    async settle() { await tick(); await tick(); await tick(); },
  };
}
function label(harness, key, locale = 'en') { const table = harness.dicts.get('engram'); return (table && table[locale] && table[locale][key]) ?? key; }
function ready(active, view, refreshError = null) { return { status: 'ready', view, error: null, tab: active, refreshing: false, refreshError }; }

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial)); const calls = { get: 0, set: 0, writes: [] };
  return { map, calls,
    getItem(key) { calls.get += 1; return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { calls.set += 1; calls.writes.push([key, String(value)]); map.set(key, String(value)); },
    removeItem(key) { map.delete(key); },
  };
}
function navSwitches(enabled) {
  return [{ id: 'ui.shell', enabled: true }, ...(enabled === undefined ? [] : [{ id: 'ui.nav.mode', enabled }]), { id: 'ui.controls', enabled: true }];
}
function homeData() {
  const zero = { total: 0, active: 0, pending: 0, byState: {} };
  return { generatedAt: '2027-01-15T00:00:00.000Z',
    todos: { total: 0, counts: { memory: 0, experience: 0, skill: 0, rule: 0, jobs: 0 }, items: [] },
    domains: { memory: { ...zero }, experience: { ...zero }, skill: { ...zero }, rule: { ...zero } },
    switches: { total: 0, enabled: 0, disabled: 0, overridden: 0, criticalOff: [] },
    anomalies: { total: 0, jobs: { status: 'ready', failed: [] }, items: [] } };
}
const BENCH_IDS = ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls'];
function baseViews(navEnabled = true) {
  const sw = navSwitches(navEnabled); const views = {};
  for (const name of BENCH_IDS) views[name] = name === 'home'
    ? { enabled: true, view: 'home', data: homeData(), uiSwitches: sw }
    : { enabled: false, view: name, data: null, reason: 'disabled by feature switch', uiSwitches: sw };
  return views;
}
function makeFetch(views) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const target = String(url); calls.push({ url: target, method: opts.method || 'GET', body: opts.body });
    if (target === 'engram-api/command') return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    const name = target.includes('name=') ? decodeURIComponent(target.slice(target.indexOf('name=') + 5)) : '';
    const entry = typeof views === 'function' ? views(name) : (views && views[name]);
    if (!entry) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'no view ' + name }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, view: entry }) };
  };
  return { fetch, calls };
}
function startHarness(options = {}) {
  const views = options.views || baseViews(options.navEnabled === undefined ? true : options.navEnabled);
  const router = makeFetch(views);
  const extra = { fetch: router.fetch };
  if (options.storage !== undefined) extra.localStorage = options.storage;
  const active = options.active || 'home';
  const seed = Object.assign({ 0: active, 1: ready(active, views[active]) }, options.seed || {});
  const harness = uiHarness(extra, options.locale || 'en', seed);
  return { harness, router, views };
}
function navRoot(tree) { const root = tree.find((n) => n.props && n.props['data-engram-client'] === 'bound'); assert.ok(root, 'client root'); return root; }
function tablist(tree) { const list = tree.find((n) => n.props && n.props.role === 'tablist' && n.props.className === 'engram-tabs'); assert.ok(list, 'engram tablist'); return list; }
function tabs(tree) { return tree.filter((n) => n.props && n.props.role === 'tab'); }
function iconSignature(tree) { return tabs(tree).map((tab) => walk(tab).filter((n) => n.type === 'svg').map((svg) => svg.children.map((p) => p.props.d).join('|')).join(',')); }
const stripRefs = (node) => JSON.parse(JSON.stringify(node, (key, value) => (key === 'ref' || key === 'key' ? undefined : value)));
const plain = (value) => JSON.parse(JSON.stringify(value));

test('VC-NAV-1 switch gate: missing/off uiSwitches renders the baseline top bar with no navigation storage access', async () => {
  for (const variant of ['no-list', undefined, false]) {
    const storedRaw = JSON.stringify({ v: 1, position: 'left', expanded: true });
    const storage = makeStorage({ 'engram:ui.nav': storedRaw });
    const views = baseViews(true);
    if (variant === 'no-list') for (const view of Object.values(views)) delete view.uiSwitches;
    else for (const view of Object.values(views)) view.uiSwitches = navSwitches(variant);
    const { harness, router } = startHarness({ views, storage });
    let tree = harness.renderPage();
    const root = navRoot(tree);
    assert.equal(root.props['data-engram-nav-mode'], 'off', 'mode off for ' + String(variant));
    assert.equal(root.props['data-engram-nav-position'], 'top');
    assert.equal(root.props['data-engram-nav-expanded'], 'false');
    assert.equal(tablist(tree).props['aria-orientation'], 'horizontal');
    assert.equal(tabs(tree).length, 6);
    assert.deepEqual(tabs(tree).map((t) => text(t)), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
    assert.equal(tree.some((n) => n.props && n.props['data-engram-nav-option'] !== undefined), false, 'no position control while off');
    assert.equal(tree.some((n) => n.props && n.props['data-engram-nav-expand'] !== undefined), false, 'no expand button while off');
    assert.equal(one(tree, 'data-engram-nav-notice'), undefined, 'no navigation notice while off');
    assert.equal(storage.calls.get, 0, 'off never reads the preference');
    harness.commit(); await harness.settle(); tree = harness.renderPage();
    assert.equal(storage.calls.get, 0); assert.equal(storage.calls.set, 0);
    assert.equal(storage.map.get('engram:ui.nav'), storedRaw, 'the stored preference is preserved untouched');
    assert.deepEqual(router.calls.map((call) => call.url), ['engram-api/view?name=home'], 'the first screen still requests only the home view');
  }
});

test('VC-NAV-1 switch on: default top bar, position group appears with Top pressed, and only the home view is requested', async () => {
  const storage = makeStorage();
  const { harness, router } = startHarness({ navEnabled: true, storage });
  let tree = harness.renderPage();
  let root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-mode'], 'on');
  assert.equal(root.props['data-engram-nav-position'], 'top');
  assert.equal(storage.calls.get, 0, 'the preference read waits until the switch is observed on');
  harness.commit(); await harness.settle(); tree = harness.renderPage();
  root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-position'], 'top');
  assert.equal(root.props['data-engram-nav-expanded'], 'false');
  assert.equal(storage.calls.get, 1, 'one preference read after the switch is on');
  assert.equal(storage.calls.set, 0, 'defaults are never written');
  assert.equal(storage.map.has('engram:ui.nav'), false);
  const seg = tree.find((n) => n.props && n.props.role === 'group' && n.props['aria-label'] === label(harness, 'nav.position')); assert.ok(seg, 'position group appears while on');
  const options = byAttr(tree, 'data-engram-nav-option');
  assert.deepEqual(options.map((b) => b.props['data-engram-nav-option']), ['top', 'left']);
  assert.deepEqual(options.map((b) => b.props['aria-pressed']), ['true', 'false']);
  assert.equal(tabs(tree).length, 6);
  const expand = one(tree, 'data-engram-nav-expand'); assert.ok(expand, 'the expand button is rendered for the top bar (hidden by CSS)');
  assert.equal(expand.props['aria-expanded'], 'false');
  assert.deepEqual(router.calls.map((call) => call.url), ['engram-api/view?name=home'], 'no extra request is added for the switch list');
});

test('VC-NAV-1 regression P2-1: a ready view that omits uiSwitches clears the cached list (on -> off/top); a later ready view with uiSwitches restores the mode and the retained position', async () => {
  const storage = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'left', expanded: false }) });
  const views = baseViews(true);
  const { harness, router } = startHarness({ views, storage });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-mode'], 'on');
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  assert.equal(byAttr(tree, 'data-engram-nav-option').length, 2);
  const readsBefore = storage.calls.get;
  // A loading payload (no view) keeps the last observed switch list, so tab switches do not flash the baseline.
  harness.states[1] = { status: 'loading', view: null, error: null, tab: 'home', refreshing: false, refreshError: null };
  tree = harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-mode'], 'on', 'loading without a view keeps the cached switch list');
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  // A ready view without uiSwitches must be treated as off -> baseline top bar, not as the previously seen on list.
  const noSwitches = { enabled: true, view: 'home', data: homeData() };
  assert.equal(Object.prototype.hasOwnProperty.call(noSwitches, 'uiSwitches'), false);
  harness.states[1] = ready('home', noSwitches);
  tree = harness.renderPage();
  let root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-mode'], 'off', 'a ready view without uiSwitches turns the mode off');
  assert.equal(root.props['data-engram-nav-position'], 'top');
  assert.equal(root.props['data-engram-nav-expanded'], 'false');
  assert.equal(tablist(tree).props['aria-orientation'], 'horizontal');
  assert.equal(byAttr(tree, 'data-engram-nav-option').length, 0, 'no position controls while off');
  assert.equal(one(tree, 'data-engram-nav-expand'), undefined, 'no expand button while off');
  assert.equal(one(tree, 'data-engram-nav-notice'), undefined, 'no navigation notice while off');
  assert.equal(tabs(tree).length, 6);
  assert.deepEqual(tabs(tree).map((t) => text(t)), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  // Also an explicit malformed uiSwitches value (not an array) is treated as off.
  harness.states[1] = ready('home', { ...noSwitches, uiSwitches: 'nope' });
  tree = harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-mode'], 'off', 'a non-array uiSwitches value also falls back to off');
  assert.equal(byAttr(tree, 'data-engram-nav-option').length, 0);
  // A later ready view carrying uiSwitches again restores on and the retained stored position without re-reading storage.
  harness.states[1] = ready('home', views.home);
  tree = harness.renderPage();
  root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-mode'], 'on');
  assert.equal(root.props['data-engram-nav-position'], 'left', 'the previously loaded position is restored');
  assert.deepEqual(byAttr(tree, 'data-engram-nav-option').map((b) => b.props['aria-pressed']), ['false', 'true']);
  assert.equal(one(tree, 'data-engram-nav-expand').props['aria-expanded'], 'false');
  assert.equal(storage.calls.get, readsBefore, 'restoring the mode does not re-read the preference');
  assert.equal(storage.calls.set, 0, 'rendering states never writes the preference');
  assert.deepEqual(router.calls.map((call) => call.url), ['engram-api/view?name=home'], 'the regression flow issues no additional view request');
});

test('VC-NAV-2 positions share one nav list: root position and orientation switch, tabs/labels/icons/workbench stay identical, no refetch and no state loss', async () => {
  const storage = makeStorage();
  const views = baseViews(true);
  const { harness, router } = startHarness({ views, storage, seed: { 3: 'alice', 5: 'auto-1', 7: { tab: 'controls', switchId: 'memory.pack' } } });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  const homeView = harness.states[1].view;
  const before = harness.states.slice(0, 13).map((value) => value);
  const beforeCalls = router.calls.length;
  const baseLabels = tabs(tree).map((t) => text(t));
  const baseIcons = iconSignature(tree);
  const panelName = (t) => (t.some((n) => n.type && n.type.name === 'HomePanel') ? 'HomePanel' : 'other');
  const basePanel = panelName(tree);
  for (const position of ['left', 'top']) {
    const option = one(tree, 'data-engram-nav-option', position); assert.ok(option, 'position option ' + position);
    option.props.onClick();
    tree = harness.renderPage();
    const root = navRoot(tree);
    assert.equal(root.props['data-engram-nav-position'], position);
    assert.equal(root.props['data-engram-nav-mode'], 'on');
    assert.equal(tablist(tree).props['aria-orientation'], position === 'top' ? 'horizontal' : 'vertical');
    assert.equal(tablist(tree).props.className, 'engram-tabs');
    assert.equal(tabs(tree).length, 6);
    assert.deepEqual(tabs(tree).map((t) => text(t)), baseLabels, 'label order and text stay identical');
    assert.deepEqual(iconSignature(tree), baseIcons, 'the icon signature stays identical');
    assert.ok(tabs(tree).every((t) => t.props.className === 'engram-tab'));
    const selected = tabs(tree).filter((t) => t.props['aria-selected'] === 'true');
    assert.equal(selected.length, 1); assert.equal(selected[0].props['data-engram-tab'], 'home');
    assert.equal(panelName(tree), basePanel, 'the mounted workbench stays identical');
    assert.equal(router.calls.length, beforeCalls, 'switching position never fetches');
    assert.deepEqual(harness.states.slice(0, 13), before, 'active/payload/command/reviewer/refresh/skillFocus/pendingNav/tabFocus/lastFailure are untouched');
    assert.equal(harness.states[1].view, homeView, 'the loaded payload view object keeps its reference');
  }
  // Only top and left exist. The retired right option never renders and cannot be selected.
  assert.equal(one(tree, 'data-engram-nav-option', 'right'), undefined);
  assert.deepEqual(byAttr(tree, 'data-engram-nav-option').map((b) => b.props['data-engram-nav-option']), ['top', 'left']);
  // Both modes keep the single star entry reachable, but it lives in the navigation tool band, never in the header or tablist.
  for (const position of ['top', 'left']) {
    one(tree, 'data-engram-nav-option', position).props.onClick(); tree = harness.renderPage();
    const nav = tree.find((n) => n.props && n.props.className === 'engram-nav'); assert.ok(nav);
    const slot = one(tree, 'data-engram-star-slot', 'entry'); assert.ok(slot);
    assert.equal(walk(nav).includes(slot), true, position + ': star slot follows the menu');
    assert.equal(walk(one(tree, 'data-engram-star-entry')).some((n) => n.props && n.props['data-engram-nav-option']), false);
    const layout = tree.find((n) => n.props && n.props.role === 'group' && n.props['aria-label'] === label(harness, 'nav.position')); assert.ok(layout);
    assert.equal(walk(nav).includes(layout), true, position + ': layout control follows the menu');
    assert.equal(walk(tablist(tree)).includes(slot), false, position + ': star entry remains outside the tablist');
    assert.equal(one(tree, 'data-engram-refresh').props.className, undefined);
    assert.ok(walk(tree.find((n) => n.props && n.props.className === 'engram-topline')).some((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-refresh')), 'refresh stays in the header');
  }
});

test('VC-NAV-3 keyboard: roving tabindex, orientation arrows with wrap, Home/End, single preventDefault, busy/pendingNav no-ops', async () => {
  const storage = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'left', expanded: false }) });
  const views = baseViews(true);
  const { harness } = startHarness({ views, storage });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  const sync = () => { if (BENCH_IDS.includes(harness.states[0])) harness.states[1] = ready(harness.states[0], views[harness.states[0]]); tree = harness.renderPage(); };
  const key = (k) => { let prevented = 0; tablist(tree).props.onKeyDown({ key: k, preventDefault() { prevented += 1; } }); return prevented; };
  assert.deepEqual(tabs(tree).map((t) => t.props.tabIndex), [0, -1, -1, -1, -1, -1]);
  // vertical rail: ArrowDown/ArrowUp with wrap; Left/Right ignored
  assert.equal(key('ArrowDown'), 1); assert.equal(harness.states[0], 'knowledge-tree'); sync();
  assert.deepEqual(tabs(tree).map((t) => t.props.tabIndex), [-1, 0, -1, -1, -1, -1], 'roving tabindex follows the active tab');
  assert.equal(key('ArrowUp'), 1); assert.equal(harness.states[0], 'home'); sync();
  assert.equal(key('ArrowUp'), 1); assert.equal(harness.states[0], 'controls', 'ArrowUp wraps to the last tab'); sync();
  assert.equal(key('ArrowDown'), 1); assert.equal(harness.states[0], 'home', 'ArrowDown wraps to the first tab'); sync();
  assert.equal(key('ArrowLeft'), 0); assert.equal(harness.states[0], 'home'); assert.equal(key('ArrowRight'), 0);
  assert.equal(key('End'), 1); assert.equal(harness.states[0], 'controls'); sync();
  assert.equal(key('Home'), 1); assert.equal(harness.states[0], 'home'); sync();
  assert.equal(key('a'), 0); assert.equal(harness.states[0], 'home');
  // horizontal top bar: Left/Right with wrap; Up/Down ignored
  one(tree, 'data-engram-nav-option', 'top').props.onClick(); tree = harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top');
  assert.equal(key('ArrowRight'), 1); assert.equal(harness.states[0], 'knowledge-tree'); sync();
  assert.equal(key('ArrowLeft'), 1); assert.equal(harness.states[0], 'home'); sync();
  assert.equal(key('ArrowLeft'), 1); assert.equal(harness.states[0], 'controls', 'ArrowLeft wraps to the last tab'); sync();
  assert.equal(key('ArrowRight'), 1); assert.equal(harness.states[0], 'home', 'ArrowRight wraps to the first tab'); sync();
  assert.equal(key('ArrowUp'), 0); assert.equal(key('ArrowDown'), 0); assert.equal(harness.states[0], 'home');
  // retired right option is absent: mode stays top and arrow handling stays horizontal.
  assert.equal(one(tree, 'data-engram-nav-option', 'right'), undefined);
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top');
  // busy: keys do nothing and never throw; all tabs are disabled
  harness.states[2] = { status: 'running', message: 'working' }; tree = harness.renderPage();
  assert.equal(key('ArrowRight'), 1); assert.equal(harness.states[0], 'home');
  assert.ok(tabs(tree).every((t) => t.props.disabled === true));
  harness.states[2] = { status: 'idle', message: '' };
  // pendingNav: keys do nothing and never throw
  harness.states[6] = { kind: 'tab', id: 'inbox' }; tree = harness.renderPage();
  assert.equal(key('End'), 1); assert.equal(harness.states[0], 'home'); assert.equal(harness.states[6].id, 'inbox');
  harness.states[6] = null; tree = harness.renderPage();
});

function skillView(navEnabled = true) {
  const item = { id: 'auto-1', name: 'Release rehearsal', description: 'Rehearse a release path before shipping', state: 'draft', revision: 2, tags: ['release'], revHash: 'a'.repeat(64), files: [{ path: 'SKILL.md', sha256: 'b'.repeat(64), size: 120 }], updatedAt: '2026-12-24T02:20:00.000Z', actions: ['activate', 'revise', 'retire'], origin: 'sleep' };
  const detail = { ...item, whenToUse: 'Use before every production release.', disableModelInvocation: false, userInvocable: true, body: '## Purpose\nRehearse the release path before shipping.', markdown: '---\nname: Release rehearsal\n---\n\n## Purpose\nRehearse.', history: [], reviews: [], provenance: { origin: 'local' } };
  return { enabled: true, view: 'skill-manager', data: { generatedAt: '2026-12-24T03:00:00.000Z', total: 1, items: [item] }, external: { entries: [], actions: [] }, uiSwitches: navSwitches(navEnabled), _detail: detail };
}
function skillFetch(views) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const target = String(url); calls.push({ url: target, method: opts.method || 'GET', body: opts.body });
    if (target === 'engram-api/command') return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    const u = new URL(target, 'http://local'); const nodeId = u.searchParams.get('nodeId'); const name = u.searchParams.get('name');
    const entry = views[name]; if (!entry) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'no view ' + name }) };
    if (nodeId) return { ok: true, status: 200, json: async () => ({ ok: true, view: { ...entry, data: { ...entry.data, detail: { ...entry._detail, ...entry.data.items.find((it) => it.id === nodeId) } } } }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, view: entry }) };
  };
  return { fetch, calls };
}
test('VC-NAV-3 dirty skill editor: arrow keys and tab clicks still enter the pendingNav guard, cancel keeps state and confirm navigates', async () => {
  const views = baseViews(true); views['skill-manager'] = skillView(true);
  const router = skillFetch(views);
  const storage = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'top', expanded: false }) });
  const harness = uiHarness({ fetch: router.fetch, localStorage: storage }, 'en', { 0: 'skill-manager', 1: ready('skill-manager', views['skill-manager']) });
  let tree = harness.renderPage();
  let host = tree.find((n) => n.type && n.type.name === 'SkillStudioPanel'); assert.ok(host);
  tree = harness.renderChild(host); harness.commit(); await harness.settle(); tree = harness.renderChild(host);
  tree.find((n) => n.props && n.props['data-engram-skill-action'] === 'revise').props.onClick();
  tree = harness.renderChild(host);
  const body = tree.find((n) => n.props && n.props['data-engram-skill-editor-field'] === 'body'); assert.ok(body);
  body.props.onChange({ target: { value: '## Dirty edit' } });
  tree = harness.renderChild(host);
  // ArrowDown on the top bar (only Left/Right are navigation keys) - use ArrowRight: skill-manager -> runtime-trace
  let page = harness.renderPage();
  let prevented = 0;
  tablist(page).props.onKeyDown({ key: 'ArrowRight', preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1);
  assert.equal(harness.states[0], 'skill-manager', 'the dirty editor blocks the keyboard switch');
  assert.equal(harness.states[6].kind, 'tab'); assert.equal(harness.states[6].id, 'runtime-trace');
  page = harness.renderPage();
  assert.ok(page.some((n) => n.props && n.props['data-engram-nav-guard'] === 'tab'), 'the pendingNav dialog is rendered');
  page.find((n) => n.props && n.props['data-engram-nav-discard-no'] !== undefined).props.onClick();
  assert.equal(harness.states[6], null); assert.equal(harness.states[0], 'skill-manager', 'cancel keeps the active tab');
  // tab click goes through the same guard
  page = harness.renderPage();
  const inboxTab = tabs(page).find((t) => t.props['data-engram-tab'] === 'inbox'); assert.ok(inboxTab);
  inboxTab.props.onClick();
  assert.equal(harness.states[0], 'skill-manager'); assert.equal(harness.states[6].kind, 'tab'); assert.equal(harness.states[6].id, 'inbox');
  page = harness.renderPage();
  page.find((n) => n.props && n.props['data-engram-nav-discard-no'] !== undefined).props.onClick();
  assert.equal(harness.states[6], null); assert.equal(harness.states[0], 'skill-manager');
  // confirm discards and switches
  page = harness.renderPage();
  tablist(page).props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(harness.states[6].kind, 'tab'); assert.equal(harness.states[6].id, 'runtime-trace');
  page = harness.renderPage();
  page.find((n) => n.props && n.props['data-engram-nav-discard-yes'] !== undefined).props.onClick();
  assert.equal(harness.states[0], 'runtime-trace'); assert.equal(harness.states[6], null);
});

test('VC-NAV-4 persistence: position/expanded live in engram:ui.nav, restore on a fresh mount, same-value clicks do not rewrite, off never writes', async () => {
  const storage = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'top', expanded: false }) });
  const { harness } = startHarness({ storage });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  one(tree, 'data-engram-nav-option', 'left').props.onClick();
  assert.equal(storage.map.get('engram:ui.nav'), JSON.stringify({ v: 1, position: 'left', expanded: false }));
  assert.equal(storage.calls.set, 1); assert.equal(storage.calls.writes[0][0], 'engram:ui.nav');
  tree = harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  one(tree, 'data-engram-nav-option', 'left').props.onClick();
  assert.equal(storage.calls.set, 1, 'clicking the current position writes nothing');
  const expand = one(tree, 'data-engram-nav-expand'); assert.equal(expand.props['aria-expanded'], 'false'); expand.props.onClick();
  tree = harness.renderPage();
  assert.equal(storage.map.get('engram:ui.nav'), JSON.stringify({ v: 1, position: 'left', expanded: true }));
  assert.equal(storage.calls.set, 2);
  assert.equal(one(tree, 'data-engram-nav-expand').props['aria-expanded'], 'true');
  assert.equal(one(tree, 'data-engram-nav-expand').props['aria-label'], label(harness, 'nav.collapse'));
  assert.equal(navRoot(tree).props['data-engram-nav-expanded'], 'true');
  // a fresh mount restores left + expanded once the switch is observed, without any click
  const second = startHarness({ storage });
  let tree2 = second.harness.renderPage();
  assert.equal(navRoot(tree2).props['data-engram-nav-position'], 'top', 'the baseline top bar is used before the preference is read');
  second.harness.commit(); await second.harness.settle(); tree2 = second.harness.renderPage();
  assert.equal(navRoot(tree2).props['data-engram-nav-position'], 'left');
  assert.equal(navRoot(tree2).props['data-engram-nav-expanded'], 'true');
  assert.equal(one(tree2, 'data-engram-nav-expand').props['aria-expanded'], 'true');
  one(tree2, 'data-engram-nav-option', 'top').props.onClick();
  assert.equal(storage.map.get('engram:ui.nav'), JSON.stringify({ v: 1, position: 'top', expanded: true }), 'changing position keeps the expanded preference');
  // mode off: nothing is read, written or clicked
  const storedRaw = JSON.stringify({ v: 1, position: 'left', expanded: true });
  const offStore = makeStorage({ 'engram:ui.nav': storedRaw });
  const off = startHarness({ storage: offStore, views: baseViews(false) });
  let tree3 = off.harness.renderPage(); off.harness.commit(); await off.harness.settle(); tree3 = off.harness.renderPage();
  assert.equal(navRoot(tree3).props['data-engram-nav-mode'], 'off');
  assert.equal(navRoot(tree3).props['data-engram-nav-position'], 'top');
  assert.equal(tree3.some((n) => n.props && (n.props['data-engram-nav-option'] !== undefined || n.props['data-engram-nav-expand'] !== undefined)), false);
  assert.equal(offStore.calls.get, 0); assert.equal(offStore.calls.set, 0);
  assert.equal(offStore.map.get('engram:ui.nav'), storedRaw);
});

test('VC-NAV-5 preference helpers: corrupt values, version mismatch and failing storage fall back to top/false with the matching notice', () => {
  const { plugin } = loadModule(plainReact());
  const nav = plugin.__nav; assert.ok(nav); assert.equal(Object.prototype.propertyIsEnumerable.call(plugin, '__nav'), false, 'the __nav seam stays non-enumerable');
  assert.deepEqual([...nav.NAV_POSITIONS], ['top', 'left']); assert.equal(nav.NAV_PREF_KEY, 'engram:ui.nav'); assert.deepEqual({ ...nav.NAV_DEFAULT }, { position: 'top', expanded: false });
  const fallback = { position: 'top', expanded: false };
  const badCases = [
    ['{bad json', 'invalid'],
    [JSON.stringify({ v: 1, position: 'bottom', expanded: false }), 'invalid'],
    [JSON.stringify({ v: 2, position: 'left', expanded: true }), 'invalid'],
    [JSON.stringify({ v: 1, position: 'left', expanded: 'yes' }), 'invalid'],
    [JSON.stringify({ v: 1, position: 'left' }), 'invalid'],
    [JSON.stringify(null), 'invalid'], [JSON.stringify([1]), 'invalid'], ['', 'invalid'],
  ];
  for (const [raw, notice] of badCases) {
    const store = makeStorage({ 'engram:ui.nav': raw });
    const read = nav.readNavPrefs(store);
    assert.deepEqual(plain(read.prefs), fallback, 'raw=' + raw); assert.equal(read.notice, notice, 'raw=' + raw); assert.equal(read.raw, raw, 'raw value is reported'); assert.ok(read.stored);
    assert.equal(store.calls.set, 0, 'the bad stored value is never silently overwritten');
  }
  for (const expanded of [true, false]) {
    const raw = JSON.stringify({ v: 1, position: 'right', expanded });
    const legacyStore = makeStorage({ 'engram:ui.nav': raw });
    const legacy = nav.readNavPrefs(legacyStore);
    assert.deepEqual(plain(legacy.prefs), { position: 'top', expanded }, 'retired right falls back to top without dropping expanded');
    assert.equal(legacy.notice, 'rightRemoved'); assert.equal(legacy.raw, raw); assert.equal(legacy.stored, true);
    assert.equal(legacyStore.calls.set, 0, 'legacy right preference is never overwritten on read');
    assert.equal(normalizeNoticeSupported(legacy), true);
  }
  function normalizeNoticeSupported(read) { return read.notice === 'rightRemoved' && read.prefs.position === 'top'; }
  const absent = nav.readNavPrefs(makeStorage());
  assert.deepEqual(plain(absent.prefs), fallback); assert.equal(absent.notice, null); assert.equal(absent.stored, false);
  assert.equal(nav.readNavPrefs({ getItem() { throw new Error('denied'); } }).notice, 'readFailed');
  assert.equal(nav.readNavPrefs(undefined).notice, 'readFailed', 'no storage available');
  const written = nav.writeNavPrefs(makeStorage(), { position: 'left', expanded: true });
  assert.equal(written.ok, true); assert.deepEqual(plain(written.prefs), { v: 1, position: 'left', expanded: true });
  assert.equal(nav.writeNavPrefs({ setItem() { throw new Error('denied'); } }, { position: 'left', expanded: false }).ok, false);
  assert.equal(nav.writeNavPrefs(undefined, { position: 'left', expanded: false }).ok, false);
  const rejectStore = makeStorage();
  assert.equal(nav.writeNavPrefs(rejectStore, { position: 'bottom', expanded: false }).ok, false, 'invalid positions are rejected before writing');
  assert.equal(rejectStore.calls.set, 0);
  assert.equal(nav.writeNavPrefs(rejectStore, { position: 'right', expanded: false }).ok, false, 'retired right is rejected before writing');
  assert.equal(rejectStore.calls.set, 0);
});

test('VC-NAV-5 invalid or failing storage renders the top bar with a polite status notice and recovers after a valid write', async () => {
  const badStore = makeStorage({ 'engram:ui.nav': '{not json' });
  const a = startHarness({ storage: badStore });
  a.harness.renderPage(); a.harness.commit(); await a.harness.settle();
  let tree = a.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top');
  let notice = one(tree, 'data-engram-nav-notice', 'invalid'); assert.ok(notice);
  assert.equal(notice.props.role, 'status'); assert.equal(notice.props['aria-live'], 'polite');
  assert.equal(text(notice), label(a.harness, 'nav.pref.invalid'));
  assert.equal(badStore.map.get('engram:ui.nav'), '{not json', 'the bad raw value stays in place until a valid write');
  assert.equal(badStore.calls.set, 0);
  assert.deepEqual(byAttr(tree, 'data-engram-nav-option').map((b) => b.props['aria-pressed']), ['true', 'false']);
  one(tree, 'data-engram-nav-option', 'left').props.onClick(); tree = a.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  assert.equal(badStore.map.get('engram:ui.nav'), JSON.stringify({ v: 1, position: 'left', expanded: false }));
  assert.equal(one(tree, 'data-engram-nav-notice'), undefined, 'the notice clears after a successful save');
  // illegal position / mismatched version in storage
  for (const raw of [JSON.stringify({ v: 1, position: 'bottom', expanded: false }), JSON.stringify({ v: 2, position: 'left', expanded: true })]) {
    const store = makeStorage({ 'engram:ui.nav': raw });
    const h = startHarness({ storage: store });
    h.harness.renderPage(); h.harness.commit(); await h.harness.settle(); tree = h.harness.renderPage();
    assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top', 'no fake position is shown');
    assert.ok(one(tree, 'data-engram-nav-notice', 'invalid')); assert.equal(store.calls.set, 0);
    assert.equal(store.map.get('engram:ui.nav'), raw);
  }
  // getItem throws -> readFailed notice, default top bar
  const b = startHarness({ storage: { getItem() { throw new Error('denied'); }, setItem() {} } });
  b.harness.renderPage(); b.harness.commit(); await b.harness.settle(); tree = b.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top');
  notice = one(tree, 'data-engram-nav-notice', 'readFailed'); assert.ok(notice); assert.equal(text(notice), label(b.harness, 'nav.pref.readFailed'));
  // no storage at all -> readFailed notice, no crash
  const c = startHarness({});
  c.harness.renderPage(); c.harness.commit(); await c.harness.settle(); tree = c.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-mode'], 'on'); assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top');
  notice = one(tree, 'data-engram-nav-notice', 'readFailed'); assert.ok(notice); assert.equal(text(notice), label(c.harness, 'nav.pref.readFailed'));
  // setItem throws -> the clicked position is rolled back and writeFailed names requested and current
  const raw = JSON.stringify({ v: 1, position: 'top', expanded: false });
  const failStore = { map: new Map([['engram:ui.nav', raw]]), getItem() { return this.map.get('engram:ui.nav') ?? null; }, setItem() { throw new Error('quota'); } };
  const d = startHarness({ storage: failStore });
  d.harness.renderPage(); d.harness.commit(); await d.harness.settle(); tree = d.harness.renderPage();
  one(tree, 'data-engram-nav-option', 'left').props.onClick(); tree = d.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top', 'a failed write keeps the previous position');
  assert.equal(failStore.map.get('engram:ui.nav'), raw);
  notice = one(tree, 'data-engram-nav-notice', 'writeFailed'); assert.ok(notice);
  let noticeText = text(notice);
  assert.ok(noticeText.includes(label(d.harness, 'nav.position.left')) && noticeText.includes(label(d.harness, 'nav.position.top')), 'write-failed copy names requested and current positions: ' + noticeText);
  assert.deepEqual(byAttr(tree, 'data-engram-nav-option').map((b) => b.props['aria-pressed']), ['true', 'false']);
  one(tree, 'data-engram-nav-expand').props.onClick(); tree = d.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-expanded'], 'false', 'a failed expand write keeps the collapsed rail');
  noticeText = text(one(tree, 'data-engram-nav-notice', 'writeFailed'));
  assert.ok(noticeText.includes(label(d.harness, 'nav.expanded')) && noticeText.includes(label(d.harness, 'nav.collapsed')));
  // repair storage: the next valid write succeeds and clears the notice
  failStore.setItem = (key, value) => { failStore.map.set(key, String(value)); };
  one(tree, 'data-engram-nav-option', 'left').props.onClick(); tree = d.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  assert.equal(failStore.map.get('engram:ui.nav'), JSON.stringify({ v: 1, position: 'left', expanded: false }));
  assert.equal(one(tree, 'data-engram-nav-notice'), undefined);
  // mode off hides notices and ignores a stored position; turning it back on restores the retained position without a re-read
  const pref = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'left', expanded: false }) });
  const views = baseViews(true);
  const e = startHarness({ views, storage: pref });
  e.harness.renderPage(); e.harness.commit(); await e.harness.settle(); tree = e.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left');
  const offView = { ...views.home, uiSwitches: navSwitches(false) };
  e.harness.states[1] = { ...e.harness.states[1], view: offView }; tree = e.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-mode'], 'off');
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'top', 'off ignores the stored left position');
  assert.equal(one(tree, 'data-engram-nav-notice'), undefined); assert.equal(one(tree, 'data-engram-nav-option'), undefined); assert.equal(one(tree, 'data-engram-nav-expand'), undefined);
  const readsBefore = pref.calls.get;
  e.harness.states[1] = { ...e.harness.states[1], view: views.home }; tree = e.harness.renderPage();
  assert.equal(navRoot(tree).props['data-engram-nav-mode'], 'on');
  assert.equal(navRoot(tree).props['data-engram-nav-position'], 'left', 'turning the switch back on restores the retained left position');
  assert.equal(pref.calls.get, readsBefore, 'restoring does not re-read storage');
});

test('VC-NAV-6 ui-shell registers ui.nav.mode as the navigation gate (metadata, default, dependency, effect)', () => {
  assert.equal(UI_SWITCHES.length, 17);
  assert.equal(UI_SWITCHES[1].id, 'ui.nav.mode');
  const sw = UI_SWITCHES.find((entry) => entry.id === 'ui.nav.mode'); assert.ok(sw);
  assert.equal(sw.title, '导航形态与位置'); assert.equal(sw.owner, 'ui-shell'); assert.equal(sw.group, '界面与星图/导航'); assert.equal(sw.default, true);
  assert.deepEqual([...sw.dependsOn], ['ui.shell']);
  assert.deepEqual({ ...sw.effect }, { frontend: 'controls.ui.nav.mode', backend: 'ui.nav.mode.enabled' });
  assert.ok(Object.isFrozen(sw) && Object.isFrozen(sw.effect));
});

test('VC-NAV-7/M81 star entry follows the menu in both positions, stays outside the tablist, with a labelled button', async () => {
  const storage = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'top', expanded: false }) });
  const { harness } = startHarness({ storage });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  for (const position of ['top', 'left']) {
    if (position !== 'top') { one(tree, 'data-engram-nav-option', position).props.onClick(); tree = harness.renderPage(); }
    const slots = byAttr(tree, 'data-engram-star-slot'); assert.equal(slots.length, 1);
    const slot = slots[0];
    assert.equal(slot.props['data-engram-star-slot'], 'entry'); assert.equal(slot.type, 'div'); assert.equal(slot.props['aria-hidden'], undefined, 'entry slot is no longer a hidden placeholder');
    const topline = tree.find((n) => n.props && n.props.className === 'engram-topline'); assert.ok(topline);
    assert.equal(walk(topline).includes(slot), false, 'the star entry no longer sits in the fixed header');
    assert.equal(topline.children.some((n) => n && n.props && n.props.className === 'engram-hero'), true, 'the header contains the single-row hero');
    const nav = tree.find((n) => n.props && n.props.className === 'engram-nav'); assert.ok(nav);
    const navKids = nav.children.filter(Boolean);
    assert.equal(navKids[0].props.className, 'engram-nav-star', 'star entry wrapper is the first item of the navigation band');
    assert.equal(walk(navKids[0]).includes(slot), true);
    assert.equal(navKids[navKids.length - 1].props.className, 'engram-segmented engram-nav-layout', 'layout switch is the last item in the navigation band');
    assert.equal(walk(nav).includes(tablist(tree)), true);
    assert.equal(walk(nav).includes(navKids[navKids.length - 1]), true);
    assert.equal(walk(one(tree, 'data-engram-star-entry')).some((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-nav-option')), false);
    const layoutGroup = navKids[navKids.length - 1];
    assert.equal(walk(layoutGroup).filter((n) => n.props && n.props['data-engram-nav-option']).length, 2);
    assert.equal(walk(tablist(tree)).some((n) => n.props && n.props['data-engram-star-slot'] !== undefined), false, 'the slot is outside the tablist');
    assert.equal(tabs(tree).some((tab) => walk(tab).some((n) => n.props && n.props['data-engram-star-slot'] !== undefined)), false);
    assert.equal(tabs(tree).length, 6);
    assert.equal(navRoot(tree).props['data-engram-nav-position'], position);
    assert.deepEqual(tabs(tree).map((tab) => tab.props['data-engram-tab']), ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls'], 'the star-map tab is gone from the tab sequence');
    assert.equal(JSON.stringify(tree).includes('data-engram-star-slot":"reserved"'), false, 'no reserved placeholder remains');
    const entry = one(tree, 'data-engram-star-entry'); assert.ok(entry && entry.type === 'button'); assert.equal(entry.props.role, undefined, 'the entry is a plain button, not a tab');
    assert.equal(entry.props['data-engram-star-entry-state'], 'closed'); assert.equal(entry.props['aria-haspopup'], 'dialog'); assert.equal(entry.props['aria-controls'], 'engram-star-overlay');
    assert.equal(entry.props['aria-expanded'], 'false'); assert.equal(entry.props['aria-pressed'], 'false');
    assert.equal(typeof entry.props['aria-label'], 'string'); assert.equal(entry.props['aria-label'], entry.props.title);
    assert.ok(walk(slot).includes(entry), 'the entry button lives inside the slot');
    assert.ok(walk(entry).some((n) => n.type === 'svg' && n.props['aria-hidden'] === 'true'), 'the entry icon is aria-hidden');
    assert.equal(walk(tablist(tree)).some((n) => n.props && n.props['data-engram-star-entry'] !== undefined), false, 'the entry is not part of the tablist');
    assert.equal(tree.some((n) => n.props && n.props['data-engram-star-overlay'] !== undefined), false, 'the closed overlay adds no DOM to the page');
  }
  const css = tree.find((n) => n.type === 'style').children.join('');
  assert.ok(css.includes('.engram-topline {') && css.includes('.engram-star-slot {'));
  assert.ok(/\.engram-star-slot\s*\{[^}]*width:\s*36px[^}]*height:\s*36px/.test(css), 'the slot reserves a 36x36 box');
  assert.ok(css.includes('.engram-star-entry { display: inline-flex;'), 'the entry button fills the slot');
});

test('VC-NAV-8 navigation CSS keeps the P3 redlines and adds the container-query rail rules', () => {
  const { plugin } = loadModule(plainReact()); const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component; const tree = walk(page());
  const css = tree.find((n) => n.type === 'style').children.join(''); const lines = css.split('\n');
  const rootLine = lines.find((line) => line.includes('--eng-bg: var(--dsw-alias-bg-base)')); assert.ok(rootLine, 'token root line exists');
  // blur: exactly one, horizontal/top only; the rail and the base tabs rule no longer carry it
  assert.equal((css.match(/backdrop-filter/g) || []).length, 1, 'only the top tab bar keeps a blur');
  assert.ok(css.includes('.engram-tabs[aria-orientation="horizontal"] { backdrop-filter: blur(12px); }'));
  const baseTabsLine = lines.find((line) => line.startsWith('.engram-tabs { flex-wrap: nowrap;')); assert.ok(baseTabsLine);
  assert.equal(baseTabsLine.includes('backdrop-filter'), false, 'the rail does not inherit the top-bar blur');
  assert.ok(css.includes('.engram-tabs {'), 'the base tab bar selector string stays');
  // accent <= 10 and every accent line is whitelisted
  const accentLines = lines.filter((line) => line.includes('var(--eng-accent)'));
  assert.ok((css.match(/var\(--eng-accent\)/g) || []).length <= 10, 'accent references are <= 10');
  for (const line of accentLines) assert.ok(line.includes('--eng-accent-soft') || line.includes('.engram-tab[aria-selected') || line.includes('.engram-segmented button[aria-pressed') || line.includes('.ew-btn-primary {') || line.includes(':focus-visible { outline') || line.includes('::before') || line.includes('.wb-home-number {'), 'accent role: ' + line.slice(0, 120));
  // borders, raw px radius/font-size/spacing, forbidden visual shorthands
  const allowedBorder = new Set(['0', '0 !important', '1px solid var(--eng-line)', '2px solid var(--eng-accent)']);
  for (const line of lines) { if (line === rootLine) continue; for (const match of line.matchAll(/(?:^|[;{]\s*)border(?:-(?:top|bottom|left|right))?:\s*([^;}]+)/g)) assert.ok(allowedBorder.has(match[1].trim()), 'unexpected border: ' + match[1] + ' in ' + line.slice(0, 120)); }
  for (const line of lines) {
    if (line === rootLine) continue;
    assert.equal(/border-radius:\s*[1-9]\d*px|border-radius:\s*\d+\.\d+px/.test(line), false, 'no raw px radius: ' + line.slice(0, 120));
    assert.equal(/font-size:\s*[\d.]+px/.test(line), false, 'no raw px font-size: ' + line.slice(0, 120));
    assert.equal(/(?:^|[;{]\s*)(?:padding|margin|gap|row-gap|column-gap|padding-top|padding-right|padding-bottom|padding-left|margin-top|margin-right|margin-bottom|margin-left):[^;}]*\d+(?:\.\d+)?px/.test(line), false, 'no raw px spacing: ' + line.slice(0, 120));
  }
  assert.equal(css.includes('box-shadow'), false, 'no box-shadow');
  assert.equal(css.includes('linear-gradient') || css.includes('radial-gradient'), false, 'no gradients');
  assert.equal(css.includes('saturate(') || css.includes('uppercase'), false, 'no saturated glass or uppercase');
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), false, 'no literal colours');
  // container query + preserved baseline media/layout rules
  assert.ok(css.includes('.engram-shell { container-type: inline-size; container-name: engram; }'));
  const containerLine = lines.find((line) => line.includes('@container engram (max-width: 760px)')); assert.ok(containerLine, 'navigation container query exists');
  assert.ok(containerLine.includes('[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] { width: 48px; }'), 'an expanded rail also narrows to 48px in a narrow container (beats the 184px base rule by specificity)');
  assert.ok(containerLine.includes('.engram-tabs[aria-orientation="vertical"] { width: 48px; }'), 'rail narrows to 48px');
  assert.ok(containerLine.includes('[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }'), 'rail labels collapse visually');
  assert.ok(containerLine.includes('[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }'), 'expanded rail labels also collapse in a narrow container');
  assert.ok(containerLine.includes('[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab { flex: 0 0 auto; min-width: 0; }'), 'rail tabs never take the top-bar minimum width');
  assert.ok(containerLine.includes('[data-engram-client] .engram-tabs[aria-orientation="horizontal"] .engram-tab { flex: 0 0 auto; min-width: 88px; }'), 'top tabs keep the 88px minimum inside a narrow container');
  assert.ok(css.includes('@media (max-width: 760px)') && css.includes('min-width: 88px'), 'the baseline media rule is preserved');
  assert.ok(/\.engram-tabs\s*\{[^}]*overflow-x:\s*auto/.test(css), 'the top tab strip still scrolls horizontally');
  assert.ok(/\.engram-shell\s*\{[^}]*height:\s*100%[^}]*overflow:\s*hidden/.test(css), 'the root still fills the host pane');
  assert.ok(/\.engram-scroll\s*\{[^}]*flex:\s*1 1 auto[^}]*overflow-y:\s*auto/.test(css), 'the workbench keeps its internal scroller');
  assert.ok(css.includes('.engram-scroll { min-width: 0; }'));
  assert.ok(css.includes('transition: none;') && css.includes('prefers-reduced-motion: reduce'), 'reduced motion stays respected');
  assert.ok(css.includes('.engram-tabs[aria-orientation="vertical"] { flex-direction: column;'));
  assert.ok(css.includes('[data-engram-nav-position="left"] .engram-body { flex-direction: row;'));
  assert.equal(css.includes('nav-position="right"'), false, 'retired right-position CSS is removed');
  assert.equal(css.includes('position-right'), false, 'retired right icon is removed');
  assert.ok(css.includes('[data-engram-nav-position="top"] .engram-nav { flex-direction: row;'), 'top tool band lays out star entry, menu and layout control together');
  assert.ok(css.includes('.engram-hero-copy { display: flex; flex-wrap: wrap;'), 'three header fragments share one inline row inside the hero');
  assert.ok(css.includes('.engram-hero { flex-wrap: nowrap;'), 'wide header stays single-line');
  assert.ok(css.includes('@container engram (max-width: 760px) { .engram-shell { padding: var(--eng-s3); } .engram-hero { flex-wrap: wrap;'), 'narrow container allows clean wrapping');
  assert.ok(css.includes('[data-engram-nav-position="top"] .engram-nav-expand { display: none; }'), 'the expand button is hidden in top form');
  assert.ok(css.includes('.engram-tab-label { display: inline-block;'));
  // selected state carries a non-colour signal in both forms
  assert.ok(css.includes('border-bottom: 2px solid var(--eng-accent);'), 'top selection keeps the accent underline');
  const indicatorLine = lines.find((line) => line.includes('::before') && line.includes('width: 3px')); assert.ok(indicatorLine);
  assert.ok(indicatorLine.includes('.engram-tab[aria-selected="true"]::before') && indicatorLine.includes('background: var(--eng-accent);'), 'rail selection has an accent indicator bar');
  assert.ok(css.includes('font-weight: var(--eng-fw-semibold);'), 'selection also changes weight');
  // every svg on the rendered baseline page is aria-hidden
  for (const node of walk(tree).filter((n) => n.type === 'svg')) assert.equal(node.props['aria-hidden'], 'true');
});

test('VC-NAV-9 accessibility and copy: roles, ids, labels, roving tabindex, pressed/expanded/status semantics and paired nav.* messages', async () => {
  const storage = makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'left', expanded: true }) });
  const { harness } = startHarness({ storage });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  const root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-position'], 'left'); assert.equal(root.props['data-engram-nav-expanded'], 'true');
  const list = tablist(tree);
  assert.equal(list.props.role, 'tablist'); assert.equal(list.props.id, 'engram-nav-tablist');
  assert.equal(list.props['aria-label'], label(harness, 'nav.label')); assert.equal(list.props['aria-orientation'], 'vertical');
  const expected = ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls'];
  const tabNodes = tabs(tree);
  assert.deepEqual(tabNodes.map((t) => t.props.id), expected.map((id) => 'engram-tab-' + id));
  assert.deepEqual(tabNodes.map((t) => t.props['data-engram-tab']), expected);
  assert.ok(tabNodes.every((t) => t.props['aria-controls'] === 'engram-tabpanel'));
  assert.deepEqual(tabNodes.map((t) => t.props['aria-selected']), ['true', 'false', 'false', 'false', 'false', 'false']);
  assert.deepEqual(tabNodes.map((t) => t.props.tabIndex), [0, -1, -1, -1, -1, -1]);
  for (const tab of tabNodes) {
    const title = tab.props.title; assert.equal(typeof title, 'string'); assert.ok(title.length > 0);
    assert.equal(text(tab), title, 'the accessible name is the visible label text');
    assert.equal(walk(tab).some((n) => n.type === 'svg' && n.props['aria-hidden'] === 'true'), true, 'each tab carries an aria-hidden icon');
    assert.equal(walk(tab).some((n) => n.props && n.props.className === 'engram-tab-label' && text(n) === title), true, 'each tab carries a label span');
  }
  const panel = tree.find((n) => n.props && n.props.role === 'tabpanel'); assert.ok(panel);
  assert.equal(panel.props.id, 'engram-tabpanel'); assert.equal(panel.props['aria-labelledby'], 'engram-tab-home');
  assert.ok(panel.props['aria-busy'] !== undefined);
  const expand = one(tree, 'data-engram-nav-expand');
  assert.equal(expand.type, 'button'); assert.equal(expand.props['aria-expanded'], 'true'); assert.equal(expand.props['aria-controls'], 'engram-nav-tablist');
  assert.equal(expand.props['aria-label'], label(harness, 'nav.collapse')); assert.equal(expand.props.title, label(harness, 'nav.collapse'));
  assert.equal(walk(list).some((n) => n.props && n.props['data-engram-nav-expand'] !== undefined), false, 'the expand button is not part of the tablist');
  const group = tree.find((n) => n.props && n.props.role === 'group' && n.props['aria-label'] === label(harness, 'nav.position')); assert.ok(group);
  const options = walk(group).filter((n) => n.props && n.props['data-engram-nav-option'] !== undefined); assert.equal(options.length, 2);
  assert.deepEqual(options.map((b) => b.props['data-engram-nav-option']), ['top', 'left']);
  assert.deepEqual(options.map((b) => b.props['aria-pressed']), ['false', 'true']);
  assert.ok(options.every((b) => b.type === 'button' && typeof b.props['aria-label'] === 'string' && b.props['aria-label'] === text(b)));
  // the notice slot renders as a polite status once a notice exists
  harness.states[13] = { ...harness.states[13], notice: { kind: 'writeFailed', params: { requested: label(harness, 'nav.position.left'), current: label(harness, 'nav.position.top') } } };
  tree = harness.renderPage();
  const notice = one(tree, 'data-engram-nav-notice', 'writeFailed'); assert.ok(notice);
  assert.equal(notice.props.role, 'status'); assert.equal(notice.props['aria-live'], 'polite');
  const expectedNotice = label(harness, 'nav.pref.writeFailed').replace('{requested}', label(harness, 'nav.position.left')).replace('{current}', label(harness, 'nav.position.top'));
  assert.equal(text(notice), expectedNotice);
  // every inline icon on the page is aria-hidden and not focusable
  for (const svg of tree.filter((n) => n.type === 'svg')) { assert.equal(svg.props['aria-hidden'], 'true'); if (svg.props.className === 'engram-icon') assert.equal(svg.props.focusable, 'false', 'every uiIcon svg is not focusable'); }
  // paired en/zh nav.* copy, no emoji or exclamation, non-empty
  const table = harness.dicts.get('engram'); assert.ok(table && table.en && table.zh);
  assert.deepEqual(Object.keys(table.zh).sort(), Object.keys(table.en).sort());
  const navKeys = Object.keys(table.en).filter((key) => key.startsWith('nav.')).sort();
  for (const key of ['nav.label', 'nav.position', 'nav.position.top', 'nav.position.left', 'nav.expand', 'nav.collapse', 'nav.pref.readFailed', 'nav.pref.invalid', 'nav.pref.rightRemoved', 'nav.pref.writeFailed']) assert.ok(navKeys.includes(key), 'missing nav key ' + key);
  assert.equal(navKeys.includes('nav.position.right'), false, 'retired right copy is removed');
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  for (const key of navKeys) for (const locale of ['en', 'zh']) {
    const value = table[locale][key]; assert.equal(typeof value, 'string'); assert.ok(value.length > 0);
    assert.equal(emoji.test(value), false, locale + ' nav copy has no emoji: ' + key);
    assert.equal(/[!！]/.test(value), false, locale + ' nav copy has no exclamation: ' + key);
  }
  for (const key of ['nav.position.top', 'nav.position.left', 'nav.expand', 'nav.collapse', 'nav.pref.rightRemoved']) assert.match(table.zh[key], /[\u4e00-\u9fff]/);
});

test('M81-NAV-1 single-row header: badge/title/subtitle share one inline row and refresh stays right-aligned', async () => {
  const { harness } = startHarness({ storage: makeStorage() });
  harness.renderPage(); harness.commit(); await harness.settle();
  const tree = harness.renderPage();
  const topline = tree.find((n) => n.props && n.props.className === 'engram-topline'); assert.ok(topline);
  const hero = tree.find((n) => n.props && n.props.className === 'engram-hero'); assert.ok(hero);
  const copy = tree.find((n) => n.props && n.props.className === 'engram-hero-copy'); assert.ok(copy, 'inner copy wrapper is the flex row from the precheck');
  assert.equal(copy.type, 'div'); assert.equal(copy.children.length, 3);
  assert.equal(copy.children[0].props.className, 'engram-overline');
  assert.equal(copy.children[1].type, 'h1'); assert.equal(text(copy.children[1]), 'Engram');
  assert.equal(copy.children[2].props.className, 'engram-subtitle');
  const actions = tree.find((n) => n.props && n.props.className === 'engram-hero-actions'); assert.ok(actions);
  const refresh = one(walk(actions), 'data-engram-refresh'); assert.ok(refresh, 'refresh stays in the header right-side actions');
  assert.equal(walk(topline).includes(refresh), true);
  assert.equal(walk(tree.find((n) => n.props && n.props.className === 'engram-nav')).includes(refresh), false, 'refresh does not follow the menu');
  assert.equal(walk(topline).includes(one(tree, 'data-engram-star-slot', 'entry')), false);
  const css = tree.find((n) => n.type === 'style').children.join('');
  assert.ok(css.includes('.engram-hero-copy { display: flex; flex-wrap: wrap; align-items: baseline;'));
  assert.ok(css.includes('.engram-hero-copy .engram-overline { margin-bottom: 0; }'));
  assert.ok(css.includes('.engram-hero-copy .engram-subtitle { margin-top: 0; }'));
});

test('M81-NAV-2 legacy right preference: explicit notice, top fallback, expanded kept, raw value preserved until a valid write', async () => {
  const raw = JSON.stringify({ v: 1, position: 'right', expanded: true });
  const storage = makeStorage({ 'engram:ui.nav': raw });
  const { harness, router } = startHarness({ storage });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  let root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-position'], 'top');
  assert.equal(root.props['data-engram-nav-expanded'], 'true', 'expanded preference is preserved with the safe fallback');
  const notice = one(tree, 'data-engram-nav-notice', 'rightRemoved'); assert.ok(notice);
  assert.equal(notice.props.role, 'status'); assert.equal(notice.props['aria-live'], 'polite');
  assert.equal(text(notice), label(harness, 'nav.pref.rightRemoved'));
  assert.equal(storage.map.get('engram:ui.nav'), raw, 'reading never silently rewrites the retired preference');
  assert.equal(storage.calls.set, 0);
  assert.equal(one(tree, 'data-engram-nav-option', 'right'), undefined);
  assert.deepEqual(router.calls.map((call) => call.url), ['engram-api/view?name=home']);
  one(tree, 'data-engram-nav-option', 'left').props.onClick(); tree = harness.renderPage();
  root = navRoot(tree);
  assert.equal(root.props['data-engram-nav-position'], 'left');
  assert.equal(root.props['data-engram-nav-expanded'], 'true');
  assert.equal(storage.map.get('engram:ui.nav'), JSON.stringify({ v: 1, position: 'left', expanded: true }));
  assert.equal(one(tree, 'data-engram-nav-notice'), undefined, 'notice clears after a valid explicit write');
});

test('M81-NAV-3 computed flex regression in headless Edge: top 1000/800/390 stay inside the shell with readable tabs; left collapsed/expanded controls sit at the rail bottom', { skip: ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].some((candidate) => fs.existsSync(candidate)) ? false : 'Microsoft Edge not installed for computed layout check' }, () => {
  const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find((candidate) => fs.existsSync(candidate));
  const { plugin } = loadModule(plainReact()); const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component;
  const css = walk(page()).find((n) => n.type === 'style').children.join('');
  assert.ok(css.length > 50000, 'actual THEME/WORKBENCH/STAR stylesheet is embedded in the probe');
  const tabMarkup = ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls'].map((id) => '<button type="button" role="tab" class="engram-tab" data-engram-tab="' + id + '" aria-selected="' + (id === 'home' ? 'true' : 'false') + '"><span class="engram-tab-label">' + id + '</span></button>').join('');
  const scenario = (tag, position, expanded, width) => '<div class="host" style="width:' + width + 'px;height:700px">' +
    '<section data-engram-client="bound" data-engram-theme="dsh-alias-tokens" data-engram-nav-mode="on" data-engram-nav-position="' + position + '" data-engram-nav-expanded="' + (expanded ? 'true' : 'false') + '" class="engram-shell" data-m81-layout="' + tag + '">' +
    '<div class="engram-topline"><div class="engram-hero"><div class="engram-hero-copy"><div class="engram-overline"><span>E</span><span>badge long</span></div><h1 class="engram-title">Engram</h1><p class="engram-subtitle">Memory, experience, skill and rule workbench subtitle here</p></div><div class="engram-hero-actions"><button type="button" data-engram-refresh="">Refresh</button></div></div></div>' +
    '<div class="engram-body"><div class="engram-nav"><div class="engram-nav-star"><div class="engram-star-slot" data-engram-star-slot="entry"><button type="button" class="engram-star-entry" data-engram-star-entry="" aria-label="Star map">★</button></div></div>' +
    '<div role="tablist" class="engram-tabs" aria-orientation="' + (position === 'top' ? 'horizontal' : 'vertical') + '"><div role="presentation" class="engram-nav-group" data-engram-nav-group="main"><span class="engram-nav-group-label" aria-hidden="true">Main</span>' + tabMarkup + '</div></div>' +
    '<button type="button" class="engram-nav-expand" data-engram-nav-expand="" aria-expanded="' + (expanded ? 'true' : 'false') + '">⇄</button>' +
    '<div class="engram-segmented engram-nav-layout" role="group" aria-label="Navigation position"><button type="button" data-engram-nav-option="top" aria-pressed="' + (position === 'top' ? 'true' : 'false') + '">Top</button><button type="button" data-engram-nav-option="left" aria-pressed="' + (position === 'top' ? 'false' : 'true') + '">Left</button></div></div>' +
    '<div class="engram-scroll" data-engram-scroll=""><div role="tabpanel" class="engram-workbench">Workbench content</div></div></div></section></div>';
  const scenarios = [
    ['top-1000', 'top', false, 1000], ['top-800', 'top', false, 800], ['top-390', 'top', false, 390],
    ['left-collapsed-1000', 'left', false, 1000], ['left-expanded-1000', 'left', true, 1000],
    ['left-collapsed-680', 'left', false, 680], ['left-expanded-390', 'left', true, 390], ['left-collapsed-390', 'left', false, 390],
  ];
  const measure = '<script>(function(){try{const out={};for(const s of document.querySelectorAll("section[data-m81-layout]")){const R=(sel)=>{const e=sel===":scope"?s:s.querySelector(sel);if(!e)return null;const r=e.getBoundingClientRect();return{x:+r.x.toFixed(2),y:+r.y.toFixed(2),w:+r.width.toFixed(2),h:+r.height.toFixed(2),right:+r.right.toFixed(2),bottom:+r.bottom.toFixed(2)};};const cs=(sel,prop)=>{const e=s.querySelector(sel);return e?getComputedStyle(e)[prop]:null;};out[s.dataset.m81Layout]={shell:R(":scope"),nav:R(".engram-nav"),star:R(".engram-nav-star"),tabs:R(".engram-tabs"),layout:R(".engram-nav-layout"),body:R(".engram-body"),starFlex:cs(".engram-nav-star","flex"),tabsFlex:cs(".engram-tabs","flex"),layoutMarginTop:cs(".engram-nav-layout","marginTop"),layoutRight:cs(".engram-nav-layout","right")};}document.getElementById("result").textContent=JSON.stringify(out);}catch(e){document.getElementById("result").textContent="ERR "+(e&&e.stack||e);}})();</script>';
  const html = '<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0}.host{overflow:visible}' + css + '</style></head><body>' + scenarios.map(([tag, position, expanded, width]) => scenario(tag, position, expanded, width)).join('') + '<pre id="result">PENDING</pre>' + measure + '</body></html>';
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m81-layout-'));
  try {
    const htmlPath = path.join(temp, 'probe.html'); fs.writeFileSync(htmlPath, html, 'utf8');
    const run = spawnSync(edge, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--user-data-dir=' + path.join(temp, 'edge-profile'), '--dump-dom', new URL('file:///' + htmlPath.replace(/\\/g, '/')).href], { encoding: 'utf8', timeout: 60000, maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    assert.equal(run.status, 0, 'headless Edge probe must exit 0: ' + String(run.error || run.stderr || '').slice(0, 500));
    const match = /<pre id="result">([\s\S]*?)<\/pre>/.exec(String(run.stdout || ''));
    assert.ok(match, 'headless Edge returned the measurement result');
    const raw = match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'");
    assert.equal(raw.startsWith('ERR '), false, raw.slice(0, 600));
    const metrics = JSON.parse(raw);
    assert.deepEqual(Object.keys(metrics).sort(), scenarios.map(([tag]) => tag).sort());
    for (const width of [1000, 800, 390]) {
      const m = metrics['top-' + width];
      assert.ok(Math.abs(m.shell.w - width) < 0.75, 'top-' + width + ' shell width');
      assert.ok(Math.abs(m.star.w - 36) < 0.75, 'top-' + width + ': star entry keeps its intrinsic 36px slot, got ' + m.star.w);
      assert.ok(m.nav.x >= m.shell.x && m.nav.right <= m.shell.right + 0.75, 'top-' + width + ': nav stays inside the shell');
      assert.ok(m.tabs.x >= m.nav.x - 0.75 && m.tabs.right <= m.layout.x + 0.76, 'top-' + width + ': tabs occupy the flexible middle without overlap');
      assert.ok(m.tabs.w >= 160 && m.tabs.w >= m.nav.w * 0.5, 'top-' + width + ': six tabs keep a readable computed width, got ' + m.tabs.w);
      assert.ok(m.layout.x >= m.star.right && m.layout.right <= m.nav.right + 0.75 && m.layout.right <= m.shell.right + 0.75, 'top-' + width + ': layout switch is trailing and fully inside nav and shell, got right=' + m.layout.right);
      assert.equal(m.tabsFlex, '1 1 auto'); assert.equal(m.starFlex, '0 0 36px');
    }
    for (const tag of ['left-collapsed-1000', 'left-expanded-1000', 'left-collapsed-680', 'left-expanded-390', 'left-collapsed-390']) {
      const m = metrics[tag];
      assert.ok(Math.abs(m.layout.bottom - m.nav.bottom) <= 1, tag + ': layout control bottom aligns with rail bottom, delta=' + (m.nav.bottom - m.layout.bottom));
      assert.ok(Math.abs(m.layout.bottom - m.body.bottom) <= 1, tag + ': layout control is bottom-aligned with the full-height body');
      assert.ok(m.layout.x >= m.nav.x - 0.75 && m.layout.right <= m.nav.right + 0.75, tag + ': layout control stays horizontally inside the rail');
      assert.ok(parseFloat(m.layoutMarginTop) > 0, tag + ': flex column auto margin consumes the free space, got ' + m.layoutMarginTop);
    }
    const collapsed = metrics['left-collapsed-1000']; const expanded = metrics['left-expanded-1000'];
    assert.ok(parseFloat(collapsed.layoutMarginTop) >= 200, 'collapsed rail auto margin should be substantial (old defect was 0px), got ' + collapsed.layoutMarginTop);
    assert.ok(parseFloat(expanded.layoutMarginTop) >= 200, 'expanded rail auto margin remains');
  } finally {
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); } catch { /* best-effort temp cleanup */ }
  }
});
