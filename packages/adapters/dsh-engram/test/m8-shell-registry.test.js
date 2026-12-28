// m8-P6 VC-SHELL-1..10: contribution registry metadata, host view catalog channel, registry-driven client navigation,
// two-level grouping, generic unrendered-workbench fallback, legacy baseline fallback, switch gating, CSS/a11y/i18n redlines.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { UiShell, UiShellError, UI_SWITCHES, UI_WORKBENCHES } from 'engram-ui-shell';
import { createEngramRuntime } from '../src/index.js';
import { createViewResource, ENGRAM_VIEW_PATH } from '../host-plugin-core.js';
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
const plain = (value) => JSON.parse(JSON.stringify(value));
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
  const map = new Map(Object.entries(initial)); const calls = { get: 0, set: 0 };
  return { map, calls, getItem(key) { calls.get += 1; return map.has(key) ? map.get(key) : null; }, setItem(key, value) { calls.set += 1; map.set(key, String(value)); }, removeItem(key) { map.delete(key); } };
}
function uiSwitchList(overrides = {}) {
  const base = { 'ui.shell': true, 'ui.nav.mode': true, 'ui.home': true, 'ui.star-map': true, 'ui.knowledge-tree': true, 'ui.inbox': true, 'ui.skill-manager': true, 'ui.runtime-trace': true, 'ui.controls': true };
  Object.assign(base, overrides);
  return Object.entries(base).map(([id, enabled]) => ({ id, enabled }));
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
const BENCH_PANELS = { home: 'HomePanel', 'knowledge-tree': 'KnowledgeTreePanel', inbox: 'InboxPanel', 'skill-manager': 'SkillStudioPanel', 'runtime-trace': 'TracePanel', controls: 'ControlsPanel' };
function sevenContributions() {
  return [
    { id: 'home', title: '概览', view: 'home', switchId: 'ui.home', readOnly: true, description: 'Read-only overview of pending work, domains, switches and anomalies.', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'star-map', title: '知识地图 / 星图', view: 'starMap', switchId: 'ui.star-map', readOnly: true, description: 'Read-only theme and relation map.', group: 'main', entryKind: 'standalone-entry', enabled: true },
    { id: 'knowledge-tree', title: '知识树', view: 'knowledgeTree', switchId: 'ui.knowledge-tree', readOnly: true, description: 'Theme/type knowledge tree.', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'inbox', title: '沉淀台', view: 'inbox', switchId: 'ui.inbox', readOnly: true, description: 'Review candidates and pending draft actions.', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'skill-manager', title: '技能管理', view: 'skillManager', switchId: 'ui.skill-manager', readOnly: true, description: 'Self-managed skills and lifecycle actions.', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'runtime-trace', title: '运行轨迹', view: 'runtimeTrace', switchId: 'ui.runtime-trace', readOnly: true, description: 'Governance runs and GAM outbox.', group: 'system', entryKind: 'tab', enabled: true },
    { id: 'controls', title: '控制台', view: 'controls', switchId: 'ui.controls', readOnly: true, description: 'Feature switch manifest and enabled state.', group: 'system', entryKind: 'tab', enabled: true },
  ];
}
function buildViews(contributions, options = {}) {
  const sw = options.uiSwitches || uiSwitchList(options.switchOverrides);
  const views = {};
  for (const name of BENCH_IDS) {
    const extra = contributions === undefined ? {} : { contributions: contributions.map((c) => ({ ...c })) };
    if (name === 'home') views.home = { enabled: true, view: 'home', data: homeData(), uiSwitches: sw, ...extra };
    else views[name] = { enabled: false, view: name, data: null, reason: 'disabled by feature switch', uiSwitches: sw, ...extra };
  }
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
  const views = options.views || buildViews(options.contributions);
  const router = makeFetch(views);
  const extra = { fetch: router.fetch };
  if (options.storage !== undefined) extra.localStorage = options.storage;
  const active = options.active || 'home';
  const seed = Object.assign({ 0: active, 1: ready(active, views[active]) }, options.seed || {});
  const harness = uiHarness(extra, options.locale || 'en', seed);
  return { harness, router, views };
}
const tabs = (tree) => tree.filter((n) => n.props && n.props.role === 'tab');
const tablist = (tree) => { const list = tree.find((n) => n.props && n.props.role === 'tablist' && n.props.className === 'engram-tabs'); assert.ok(list, 'engram tablist'); return list; };
const navRoot = (tree) => { const root = tree.find((n) => n.props && n.props['data-engram-client'] === 'bound'); assert.ok(root, 'client root'); return root; };
const groupWrappers = (tree) => tree.filter((n) => n.props && n.props.className === 'engram-nav-group');
const tabIds = (tree) => tabs(tree).map((tab) => tab.props['data-engram-tab']);
const viewCalls = (calls) => calls.filter((call) => call.url.startsWith('engram-api/view')).map((call) => call.url);
async function bootRuntime(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m8-p6-shell-'));
  const rt = await createEngramRuntime({ dataRoot: root });
  t.after(async () => { try { await rt.dispose(); } catch {} try { fs.rmSync(root, { recursive: true, force: true }); } catch {} });
  return { rt, root };
}
async function getViewJson(resource, name) {
  const response = await resource(new Request('http://local' + ENGRAM_VIEW_PATH + '?name=' + encodeURIComponent(name)));
  return { status: response.status, body: await response.json() };
}
function fakeSwitches() {
  const map = new Map(UI_SWITCHES.map((sw) => [sw.id, { ...sw, enabled: sw.default !== false }]));
  return {
    isEnabled(id) { const entry = map.get(id); if (!entry) { const error = new Error('unknown switch'); error.code = 'SWITCH_UNKNOWN'; throw error; } return entry.enabled; },
    get(id) { return map.get(id); },
    snapshot() { return [...map.values()].map((entry) => ({ ...entry })); },
  };
}
function newShell() { return new UiShell({ viewApi: { getView: () => ({ ok: true }) }, switches: fakeSwitches() }); }
const CONTRIBUTION_KEYS = ['description', 'enabled', 'entryKind', 'group', 'id', 'readOnly', 'switchId', 'title', 'view'];

test('VC-SHELL-1 registry metadata and validation: builtin group/entryKind, defaults, invalid values and keys', () => {
  assert.equal(UI_WORKBENCHES.length, 7);
  assert.ok(Object.isFrozen(UI_WORKBENCHES));
  for (const entry of UI_WORKBENCHES) assert.ok(Object.isFrozen(entry));
  const meta = Object.fromEntries(UI_WORKBENCHES.map((entry) => [entry.id, [entry.group, entry.entryKind]]));
  assert.deepEqual(meta, {
    home: ['main', 'tab'], 'star-map': ['main', 'standalone-entry'], 'knowledge-tree': ['main', 'tab'], inbox: ['main', 'tab'],
    'skill-manager': ['main', 'tab'], 'runtime-trace': ['system', 'tab'], controls: ['system', 'tab'],
  });
  const ui = newShell();
  assert.equal(ui.listContributions().length, 7);
  const defaults = ui.registerContribution({ id: 'custom-default', title: 'Default', view: 'home', switchId: 'ui.home' });
  assert.equal(defaults.group, 'main');
  assert.equal(defaults.entryKind, 'tab');
  assert.deepEqual(Object.keys(defaults).sort(), CONTRIBUTION_KEYS);
  const explicit = ui.registerContribution({ id: 'custom-system', title: 'System', view: 'controls', switchId: 'ui.controls', group: 'system', entryKind: 'standalone-entry' });
  assert.equal(explicit.group, 'system');
  assert.equal(explicit.entryKind, 'standalone-entry');
  assert.equal(Object.isFrozen(explicit), true);
  for (const item of ui.listContributions()) assert.deepEqual(Object.keys(item).sort(), CONTRIBUTION_KEYS);
  for (const item of ui.bootstrap().contributions) assert.deepEqual(Object.keys(item).sort(), CONTRIBUTION_KEYS);
  const before = ui.listContributions().length;
  const invalid = [
    { id: 'bad-a', title: 'Bad', view: 'home', switchId: 'ui.home', group: 'x' },
    { id: 'bad-b', title: 'Bad', view: 'home', switchId: 'ui.home', group: '' },
    { id: 'bad-c', title: 'Bad', view: 'home', switchId: 'ui.home', group: 5 },
    { id: 'bad-d', title: 'Bad', view: 'home', switchId: 'ui.home', group: null },
    { id: 'bad-e', title: 'Bad', view: 'home', switchId: 'ui.home', entryKind: 'x' },
    { id: 'bad-f', title: 'Bad', view: 'home', switchId: 'ui.home', entryKind: '' },
    { id: 'bad-g', title: 'Bad', view: 'home', switchId: 'ui.home', entryKind: 5 },
    { id: 'bad-h', title: 'Bad', view: 'home', switchId: 'ui.home', entryKind: null },
    { id: 'bad-i', title: 'Bad', view: 'home', switchId: 'ui.home', order: 1 },
  ];
  for (const definition of invalid) {
    assert.throws(() => ui.registerContribution(definition), (error) => error instanceof UiShellError && error.code === 'UI_INVALID', JSON.stringify(definition));
    assert.equal(ui.listContributions().length, before, 'failed registration must not change the registry');
  }
  // registration order equals Map order and new entries append after the seven built-ins
  const ids = ui.listContributions().map((entry) => entry.id);
  assert.deepEqual(ids.slice(0, 7), ['home', 'star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
  assert.deepEqual(ids.slice(7), ['custom-default', 'custom-system']);
  assert.deepEqual(ui.bootstrap().contributions.map((entry) => entry.id), ids);
  // definition getters are read exactly once while snapshotting
  let reads = 0;
  const getterDefinition = {
    get id() { reads += 1; return 'getter-view'; },
    get title() { reads += 1; return 'Getter View'; },
    get view() { reads += 1; return 'home'; },
    get switchId() { reads += 1; return 'ui.home'; },
    get group() { reads += 1; return 'system'; },
    get entryKind() { reads += 1; return 'standalone-entry'; },
  };
  const added = ui.registerContribution(getterDefinition);
  assert.equal(reads, 6, 'each definition getter read once');
  assert.equal(added.group, 'system');
  assert.equal(added.entryKind, 'standalone-entry');
});

test('VC-SHELL-2 host view responses carry the whitelisted contribution catalog for enabled and disabled views', async (t) => {
  const { rt } = await bootRuntime(t);
  const resource = createViewResource({ getRuntime: async () => rt });
  let result = await getViewJson(resource, 'home');
  assert.equal(result.status, 200);
  const homeView = result.body.view;
  assert.ok(Array.isArray(homeView.contributions));
  assert.deepEqual(homeView.contributions.map((entry) => entry.id), ['home', 'star-map', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
  for (const entry of homeView.contributions) {
    assert.deepEqual(Object.keys(entry).sort(), CONTRIBUTION_KEYS);
    assert.equal(typeof entry.title, 'string');
    assert.equal(typeof entry.view, 'string');
    assert.equal(typeof entry.switchId, 'string');
    assert.equal(typeof entry.description, 'string');
    assert.equal(typeof entry.readOnly, 'boolean');
    assert.equal(typeof entry.enabled, 'boolean');
  }
  const byId = Object.fromEntries(homeView.contributions.map((entry) => [entry.id, entry]));
  assert.equal(byId['star-map'].entryKind, 'standalone-entry');
  assert.equal(byId['star-map'].group, 'main');
  assert.equal(byId['runtime-trace'].group, 'system');
  assert.equal(byId.controls.group, 'system');
  assert.equal(byId.home.group, 'main');
  assert.ok(homeView.contributions.every((entry) => entry.enabled === true));
  assert.ok(Array.isArray(homeView.uiSwitches));
  // star-map still carries its starSwitches alongside the new catalog
  result = await getViewJson(resource, 'star-map');
  assert.equal(result.status, 200);
  assert.ok(Array.isArray(result.body.view.starSwitches));
  assert.ok(Array.isArray(result.body.view.contributions));
  // disabled view keeps uiSwitches + contributions and marks only the disabled contribution enabled:false
  rt.services.featureSwitches.setEnabled('ui.inbox', false);
  result = await getViewJson(resource, 'inbox');
  assert.equal(result.status, 200);
  assert.equal(result.body.view.enabled, false);
  assert.equal(result.body.view.data, null);
  assert.ok(Array.isArray(result.body.view.uiSwitches));
  assert.ok(Array.isArray(result.body.view.contributions));
  assert.equal(result.body.view.contributions.length, 7);
  const offById = Object.fromEntries(result.body.view.contributions.map((entry) => [entry.id, entry]));
  assert.equal(offById.inbox.enabled, false);
  assert.equal(offById.controls.enabled, true);
  rt.services.featureSwitches.clearOverride('ui.inbox');
  // fake runtime without any contribution lister: field omitted, legacy seven names still served
  const fakeRt = { services: { clientAdapter: { getView: () => ({ enabled: true, view: 'home', data: {} }) } } };
  const legacyResource = createViewResource({ getRuntime: async () => fakeRt });
  result = await getViewJson(legacyResource, 'home');
  assert.equal(result.status, 200);
  assert.equal(Object.hasOwn(result.body.view, 'contributions'), false);
  assert.equal(Object.hasOwn(result.body.view, 'uiSwitches'), false);
  assert.equal((await getViewJson(legacyResource, 'inbox')).status, 200);
  assert.equal((await getViewJson(legacyResource, 'nope')).status, 400);
  // throwing lister: contributions omitted, view still 200 and other optional metadata still appended
  const throwingRt = { services: {
    featureSwitches: { snapshot: () => [{ id: 'ui.shell', enabled: true }] },
    clientAdapter: { getView: () => ({ enabled: true, view: 'home', data: {} }), listContributions() { throw new Error('catalog down'); } },
  } };
  result = await getViewJson(createViewResource({ getRuntime: async () => throwingRt }), 'home');
  assert.equal(result.status, 200);
  assert.equal(Object.hasOwn(result.body.view, 'contributions'), false);
  assert.ok(Array.isArray(result.body.view.uiSwitches));
  assert.equal(result.body.view.uiSwitches.length, 1);
  // clientAdapter without a lister falls back to uiShell.listContributions
  const uiShellRt = { services: {
    clientAdapter: { getView: () => ({ enabled: true, view: 'home', data: {} }) },
    uiShell: { listContributions: () => [{ id: 'home', title: 'H', view: 'home', switchId: 'ui.home', readOnly: true, description: 'd', group: 'main', entryKind: 'tab', enabled: true, secret: 'dropped' }] },
  } };
  result = await getViewJson(createViewResource({ getRuntime: async () => uiShellRt }), 'home');
  assert.equal(result.status, 200);
  assert.equal(result.body.view.contributions.length, 1);
  assert.deepEqual(Object.keys(result.body.view.contributions[0]).sort(), CONTRIBUTION_KEYS);
  assert.equal(Object.hasOwn(result.body.view.contributions[0], 'secret'), false, 'projection drops unknown fields');
});

test('VC-SHELL-3 host route accepts dynamically registered contributions and validates names at runtime', async (t) => {
  const { rt } = await bootRuntime(t);
  const resource = createViewResource({ getRuntime: async () => rt });
  const added = rt.services.uiShell.registerContribution({ id: 'custom-x', title: 'Custom X', view: 'home', switchId: 'ui.controls', group: 'main' });
  assert.equal(added.group, 'main');
  assert.equal(added.entryKind, 'tab');
  let result = await getViewJson(resource, 'custom-x');
  assert.equal(result.status, 200);
  assert.equal(result.body.view.enabled, true);
  assert.equal(result.body.view.view, 'custom-x');
  assert.ok(Array.isArray(result.body.view.data.todos.items), 'data comes from the target home View');
  const custom = result.body.view.contributions.find((entry) => entry.id === 'custom-x');
  assert.ok(custom);
  assert.equal(custom.group, 'main');
  assert.equal(custom.entryKind, 'tab');
  assert.equal(result.body.view.contributions[result.body.view.contributions.length - 1].id, 'custom-x', 'registered after the built-ins');
  rt.services.uiShell.registerContribution({ id: 'custom-default', title: 'Custom Default', view: 'controls', switchId: 'ui.home' });
  result = await getViewJson(resource, 'custom-default');
  assert.equal(result.status, 200);
  const defaulted = result.body.view.contributions.find((entry) => entry.id === 'custom-default');
  assert.equal(defaulted.group, 'main');
  assert.equal(defaulted.entryKind, 'tab');
  assert.throws(() => rt.services.uiShell.registerContribution({ id: 'custom-x', title: 'Duplicate', view: 'home', switchId: 'ui.controls' }), (error) => error && error.code === 'UI_CONTRIBUTION_CONFLICT');
  result = await getViewJson(resource, 'nope');
  assert.equal(result.status, 400);
  assert.equal(result.body.error, 'ENGRAM_VIEW_UNKNOWN');
  // runtime not ready: known names still 503; unknown names now also 503 because validation happens after the runtime check
  const offline = createViewResource({ getRuntime: async () => null });
  result = await getViewJson(offline, 'inbox');
  assert.equal(result.status, 503);
  assert.equal(result.body.error, 'ENGRAM_RUNTIME_NOT_READY');
  result = await getViewJson(offline, 'nope');
  assert.equal(result.status, 503, 'unknown name no longer leaks ahead of runtime readiness');
  // fake runtime without a lister: the original seven names pass, custom names do not
  const fake = createViewResource({ getRuntime: async () => ({ services: { clientAdapter: { getView: () => ({ enabled: true, view: 'home', data: {} }) } } }) });
  assert.equal((await getViewJson(fake, 'inbox')).status, 200);
  assert.equal((await getViewJson(fake, 'custom-x')).status, 400);
});

test('VC-SHELL-4 client tabs come from contributions: six ordered tabs, i18n labels, no star tab, built-in branches intact', async () => {
  const contributions = sevenContributions();
  const views = buildViews(contributions);
  const { harness, router } = startHarness({ views, storage: makeStorage() });
  let tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(tabs(tree).length, 6);
  assert.deepEqual(tabIds(tree), BENCH_IDS);
  assert.deepEqual(tabs(tree).map((tab) => text(tab)), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.equal(tabs(tree).some((tab) => tab.props['data-engram-tab'] === 'star-map'), false);
  assert.ok(one(tree, 'data-engram-star-entry'), 'standalone star entry stays');
  assert.equal(harness.states[0], 'home');
  assert.equal(tabs(tree)[0].props['aria-selected'], 'true');
  assert.equal(tabs(tree).slice(1).every((tab) => tab.props['aria-selected'] === 'false'), true);
  harness.locale.setLocale('zh'); tree = harness.renderPage();
  assert.deepEqual(tabs(tree).map((tab) => text(tab)), ['概览', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  harness.locale.setLocale('en'); tree = harness.renderPage();
  // selecting a built-in tab requests its view; the catalog travels with that response
  tabs(tree).find((tab) => tab.props['data-engram-tab'] === 'knowledge-tree').props.onClick();
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(harness.states[0], 'knowledge-tree');
  assert.deepEqual(router.calls.filter((call) => call.url.startsWith('engram-api/view')).map((call) => call.url), ['engram-api/view?name=home', 'engram-api/view?name=knowledge-tree']);
  assert.equal(tabIds(tree).includes('star-map'), false);
  // all six built-in branches still mount their original panel component
  for (const id of BENCH_IDS) {
    harness.states[0] = id;
    harness.states[1] = ready(id, { enabled: true, view: id, data: {}, uiSwitches: uiSwitchList(), contributions: contributions.map((entry) => ({ ...entry })) });
    tree = harness.renderPage();
    assert.ok(tree.some((node) => node.type && node.type.name === BENCH_PANELS[id]), id + ' mounts ' + BENCH_PANELS[id]);
  }
});

test('VC-SHELL-5 two-level groups: main 4 + system 2, group labels, custom placement, two forms, roving, openHomeTarget and stale active', async () => {
  const contributions = [...sevenContributions(),
    { id: 'custom-main', title: 'Custom Main', view: 'home', switchId: 'ui.controls', readOnly: true, description: 'Main custom', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'custom-system', title: 'Custom System', view: 'home', switchId: 'ui.controls', readOnly: true, description: '', group: 'system', entryKind: 'tab', enabled: true },
    { id: 'custom-weird', title: 'Custom Weird', view: 'home', switchId: 'ui.controls', readOnly: true, description: '', group: 'weird', entryKind: 'tab', enabled: true },
  ];
  const views = buildViews(contributions);
  const { harness } = startHarness({ views, storage: makeStorage() });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  const wrappers = groupWrappers(tree);
  assert.deepEqual(wrappers.map((wrapper) => wrapper.props['data-engram-nav-group']), ['main', 'system', 'other']);
  assert.ok(wrappers.every((wrapper) => wrapper.props.role === 'presentation' && wrapper.type === 'div'));
  const groupIds = Object.fromEntries(wrappers.map((wrapper) => [wrapper.props['data-engram-nav-group'], wrapper.children.filter((child) => child && child.props && child.props.role === 'tab').map((tab) => tab.props['data-engram-tab'])]));
  assert.deepEqual(groupIds.main, ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'custom-main']);
  assert.deepEqual(groupIds.system, ['runtime-trace', 'controls', 'custom-system']);
  assert.deepEqual(groupIds.other, ['custom-weird']);
  assert.deepEqual(tabIds(tree), ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'custom-main', 'runtime-trace', 'controls', 'custom-system', 'custom-weird']);
  for (const tab of tabs(tree)) {
    const group = tab.props['data-engram-nav-group'];
    assert.ok(['main', 'system', 'other'].includes(group));
    assert.equal(tab.props.className, 'engram-tab');
  }
  // group label comes before the tabs inside its wrapper and is not a tab or focusable control
  for (const wrapper of wrappers) {
    const first = wrapper.children[0];
    assert.equal(first.type, 'span');
    assert.equal(first.props.className, 'engram-nav-group-label');
    assert.equal(first.props.role, undefined);
    assert.equal(first.props['aria-hidden'], 'true');
    assert.equal(first.props.tabIndex, undefined);
  }
  const labelsEn = wrappers.map((wrapper) => text(wrapper.children[0]));
  assert.deepEqual(labelsEn, ['Main', 'System', 'Other']);
  harness.locale.setLocale('zh'); tree = harness.renderPage();
  assert.deepEqual(groupWrappers(tree).map((wrapper) => text(wrapper.children[0])), ['主区', '系统', '其他']);
  harness.locale.setLocale('en'); tree = harness.renderPage();
  // seam helpers agree with the rendered DOM
  const shell = harness.plugin.__shell;
  const parsed = shell.parseContributions(contributions);
  assert.equal(parsed.errors.length, 0);
  const resolved = shell.resolveNavTabs(parsed);
  assert.deepEqual(plain(resolved.map((tab) => tab.id)), tabIds(tree));
  const groups = shell.groupNavTabs(resolved);
  assert.deepEqual(plain(groups.map((group) => [group.group, group.labelKey, group.tabs.length])), [['main', 'nav.group.main', 5], ['system', 'nav.group.system', 3], ['other', 'nav.group.other', 1]]);
  // both surviving navigation forms share the same groups/order/labels
  const baseTabs = tabIds(tree); const baseGroups = groupWrappers(tree).map((wrapper) => wrapper.props['data-engram-nav-group']);
  for (const position of ['left', 'top']) {
    const option = one(tree, 'data-engram-nav-option', position); assert.ok(option, 'position option ' + position);
    option.props.onClick(); tree = harness.renderPage();
    assert.equal(navRoot(tree).props['data-engram-nav-position'], position);
    assert.equal(tablist(tree).props['aria-orientation'], position === 'top' ? 'horizontal' : 'vertical');
    assert.deepEqual(tabIds(tree), baseTabs);
    assert.deepEqual(groupWrappers(tree).map((wrapper) => wrapper.props['data-engram-nav-group']), baseGroups);
    assert.deepEqual(groupWrappers(tree).map((wrapper) => text(wrapper.children[0])), ['Main', 'System', 'Other']);
  }
  // roving keyboard navigation walks the flat visible sequence across groups with wrap, Home and End
  const key = (k) => { let prevented = 0; tablist(tree).props.onKeyDown({ key: k, preventDefault() { prevented += 1; } }); return prevented; };
  const setActive = (id) => { harness.states[0] = id; tree = harness.renderPage(); };
  setActive('home');
  assert.equal(key('Home'), 1); assert.equal(harness.states[0], 'home');
  assert.equal(key('End'), 1); assert.equal(harness.states[0], 'custom-weird');
  setActive('home');
  assert.equal(key('ArrowLeft'), 1); assert.equal(harness.states[0], 'custom-weird', 'ArrowLeft wraps to the last visible tab');
  setActive('skill-manager');
  assert.equal(key('ArrowRight'), 1); assert.equal(harness.states[0], 'custom-main');
  tree = harness.renderPage();
  assert.equal(key('ArrowRight'), 1); assert.equal(harness.states[0], 'runtime-trace', 'right arrow crosses from main into system');
  setActive('home');
  // HomePanel jump targets: standalone entries are not tab targets; visible tabs still navigate
  const homeHost = tree.find((node) => node.type && node.type.name === 'HomePanel'); assert.ok(homeHost);
  homeHost.props.onJump({ tab: 'star-map' });
  assert.equal(harness.states[0], 'home', 'star-map is not a tab target');
  homeHost.props.onJump({ tab: 'knowledge-tree' });
  assert.equal(harness.states[0], 'knowledge-tree');
  // stale active star-map falls back to the unknown page with the home title and no selected tab
  harness.states[0] = 'star-map';
  assert.doesNotThrow(() => { tree = harness.renderPage(); });
  const unknown = one(tree, 'data-engram-unknown-view', 'star-map'); assert.ok(unknown);
  assert.ok(text(unknown).includes(label(harness, 'workbench.home')));
  assert.equal(tabs(tree).filter((tab) => tab.props['aria-selected'] === 'true').length, 0);
  assert.ok(one(tree, 'data-engram-star-entry'));
});

test('VC-SHELL-6 new contributions appear automatically with a generic unrendered fallback panel', async () => {
  const contributions = [...sevenContributions(), { id: 'custom-panel', title: '自定义面板', description: 'A contributed panel description.', view: 'home', switchId: 'ui.controls', readOnly: true, group: 'main', entryKind: 'tab', enabled: true }];
  const views = buildViews(contributions);
  views['custom-panel'] = { enabled: true, view: 'custom-panel', data: { secretMarker: 'RAW_PANEL_DATA_SHOULD_NOT_RENDER' }, uiSwitches: uiSwitchList(), contributions: contributions.map((entry) => ({ ...entry })) };
  const { harness, router } = startHarness({ views, storage: makeStorage() });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(tabs(tree).length, 7);
  const customTab = tabs(tree).find((tab) => tab.props['data-engram-tab'] === 'custom-panel'); assert.ok(customTab);
  assert.equal(text(customTab), '自定义面板', 'unknown workbench id falls back to contribution.title');
  assert.equal(customTab.props.title, '自定义面板');
  assert.ok(walk(customTab).some((node) => node.type === 'svg' && node.children.length > 0), 'unknown workbench uses the static workbench icon');
  assert.deepEqual(tabIds(tree), ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'custom-panel', 'runtime-trace', 'controls']);
  customTab.props.onClick();
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(harness.states[0], 'custom-panel');
  assert.ok(router.calls.some((call) => call.url === 'engram-api/view?name=custom-panel'), 'clicking a contributed tab fetches its view');
  assert.equal(router.calls.some((call) => call.url === 'engram-api/command' || call.method === 'POST'), false, 'the fallback never posts commands');
  const panel = one(tree, 'data-engram-unrendered-workbench', 'custom-panel'); assert.ok(panel);
  const pageText = text(panel);
  assert.ok(pageText.includes(label(harness, 'wb.unrendered.title')));
  assert.ok(pageText.includes('custom-panel'));
  assert.ok(pageText.includes('A contributed panel description.'));
  assert.ok(walk(panel).some((node) => node.props && node.props['data-engram-open-controls'] !== undefined), 'controls is a visible tab so it offers the go-to-controls button');
  assert.equal(JSON.stringify(tree).includes('RAW_PANEL_DATA_SHOULD_NOT_RENDER'), false, 'raw View data is never rendered by the fallback');
  // title fallback chain: client i18n -> contribution.title -> id
  const shell = harness.plugin.__shell;
  assert.equal(shell.resolveTitle({ id: 'home', title: '知识树' }), 'Overview', 'client i18n wins over contribution.title');
  assert.equal(shell.resolveTitle({ id: 'custom-panel', title: '自定义面板' }), '自定义面板');
  assert.equal(shell.resolveTitle({ id: 'mystery-panel', title: '' }), 'mystery-panel');
  // go-to-controls navigates to controls
  walk(panel).find((node) => node.props && node.props['data-engram-open-controls'] !== undefined).props.onClick();
  assert.equal(harness.states[0], 'controls');
  tree = harness.renderPage();
  // disabled contributed view uses the existing disabled empty state with reason and go-to-controls
  harness.states[0] = 'custom-panel';
  harness.states[1] = ready('custom-panel', { enabled: false, view: 'custom-panel', data: null, reason: 'disabled by feature switch', uiSwitches: uiSwitchList(), contributions: contributions.map((entry) => ({ ...entry })) });
  tree = harness.renderPage();
  const disabled = one(tree, 'data-engram-view-disabled', 'custom-panel'); assert.ok(disabled);
  assert.ok(text(disabled).includes(label(harness, 'view.disabled')));
  assert.ok(text(disabled).includes('disabled by feature switch'));
  assert.ok(walk(disabled).some((node) => node.props && node.props['data-engram-open-controls'] !== undefined));
  // when controls is not a visible tab the fallback hides the go-to-controls button
  const noControls = contributions.filter((entry) => entry.id !== 'controls');
  harness.states[0] = 'custom-panel';
  harness.states[1] = ready('custom-panel', { enabled: true, view: 'custom-panel', data: {}, uiSwitches: uiSwitchList(), contributions: noControls.map((entry) => ({ ...entry })) });
  tree = harness.renderPage();
  const panelNoControls = one(tree, 'data-engram-unrendered-workbench', 'custom-panel'); assert.ok(panelNoControls);
  assert.equal(walk(panelNoControls).some((node) => node.props && node.props['data-engram-open-controls'] !== undefined), false);
});

test('VC-SHELL-7 legacy baseline fallback, loading retention, reset on missing catalog, malformed entries and explicit empty arrays', async () => {
  // 1) missing contributions -> transitional baseline (6 tabs, order, icons, star entry)
  const sw = uiSwitchList();
  const legacyViews = { home: { enabled: true, view: 'home', data: homeData(), uiSwitches: sw }, inbox: { enabled: false, view: 'inbox', data: null, reason: 'disabled by feature switch', uiSwitches: sw } };
  let router = makeFetch(legacyViews);
  let harness = uiHarness({ fetch: router.fetch }, 'en', { 0: 'home', 1: ready('home', legacyViews.home) });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(tabs(tree).length, 6);
  assert.deepEqual(tabIds(tree), BENCH_IDS);
  assert.deepEqual(tabs(tree).map((tab) => text(tab)), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.ok(tabs(tree).every((tab) => walk(tab).some((node) => node.type === 'svg' && node.props['aria-hidden'] === 'true' && node.children.length > 0)), 'baseline tabs keep their icons');
  assert.equal(tabIds(tree).includes('star-map'), false);
  assert.ok(one(tree, 'data-engram-star-entry'));
  assert.equal(one(tree, 'data-engram-contribution-error'), undefined, 'no diagnostic for a missing catalog');
  harness.locale.setLocale('zh'); tree = harness.renderPage();
  assert.deepEqual(tabs(tree).map((tab) => text(tab)), ['概览', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  harness.locale.setLocale('en');
  // 2) a loading render keeps the last parsed catalog; a ready view without contributions resets to baseline
  const contributions = [...sevenContributions(), { id: 'custom-panel', title: '自定义面板', description: 'd', view: 'home', switchId: 'ui.controls', readOnly: true, group: 'main', entryKind: 'tab', enabled: true }];
  const views = buildViews(contributions);
  router = makeFetch(views);
  harness = uiHarness({ fetch: router.fetch }, 'en', { 0: 'home', 1: ready('home', views.home) });
  harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(tabs(tree).length, 7);
  harness.states[1] = { status: 'loading', view: null, error: null, tab: 'home', refreshing: false, refreshError: null };
  tree = harness.renderPage();
  assert.equal(tabs(tree).length, 7, 'loading without a view keeps the previous catalog');
  const noCatalog = { enabled: true, view: 'home', data: homeData(), uiSwitches: sw };
  harness.states[1] = ready('home', noCatalog);
  tree = harness.renderPage();
  assert.equal(tabs(tree).length, 6, 'a ready view without contributions clears the catalog back to the baseline');
  assert.deepEqual(tabIds(tree), BENCH_IDS);
  // 3) malformed entries are dropped, duplicates keep the first, and a status notice names the count and ids
  const malformed = [null, 5, 'x', { id: 'Bad ID', title: 'Bad', view: 'home', switchId: 'ui.home', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'home', title: 'H', view: 'home', switchId: 'ui.home', group: 'main', entryKind: 'tab', enabled: true },
    { id: 'controls', title: 'C', view: 'controls', switchId: 'ui.controls', group: 'system', entryKind: 'tab', enabled: true },
    { id: 'home', title: 'Duplicate', view: 'home', switchId: 'ui.home', group: 'system', entryKind: 'tab', enabled: true }];
  harness.states[0] = 'home';
  harness.states[1] = ready('home', { enabled: true, view: 'home', data: homeData(), uiSwitches: sw, contributions: malformed });
  tree = harness.renderPage();
  assert.doesNotThrow(() => harness.renderPage());
  assert.deepEqual(tabIds(tree), ['home', 'controls'], 'only valid first occurrences survive');
  assert.equal(text(tabs(tree)[0]), 'Overview', 'valid entry still resolves through client i18n');
  const notice = one(tree, 'data-engram-contribution-error', '5'); assert.ok(notice, 'diagnostic status counts the dropped entries');
  assert.equal(notice.props.role, 'status');
  const noticeText = text(notice);
  assert.ok(noticeText.includes('5'));
  assert.ok(noticeText.includes('home'), 'duplicate id is summarized');
  assert.ok(noticeText.includes('#1'), 'invalid non-object entries are summarized by position');
  // 4) explicit empty array is distinct from missing: no tabs and no baseline fallback
  harness.states[0] = 'home';
  harness.states[1] = ready('home', { enabled: true, view: 'home', data: homeData(), uiSwitches: sw, contributions: [] });
  tree = harness.renderPage();
  assert.equal(tabs(tree).length, 0, 'explicit empty registry renders no tabs');
  assert.ok(tablist(tree));
  assert.equal(one(tree, 'data-engram-contribution-error'), undefined);
  harness.states[0] = 'ghost';
  tree = harness.renderPage();
  assert.ok(one(tree, 'data-engram-unknown-view', 'ghost'));
  assert.equal(tabs(tree).length, 0);
  // 5) seam helpers: missing vs explicit empty, dedupe, unknown group -> other, standalone + star-map skipped
  const shell = harness.plugin.__shell;
  assert.deepEqual(plain(shell.parseContributions(undefined)), { list: null, errors: [] });
  assert.deepEqual(plain(shell.parseContributions('nope')), { list: null, errors: [] });
  assert.deepEqual(plain(shell.parseContributions([])), { list: [], errors: [] });
  assert.deepEqual(plain(shell.resolveNavTabs(shell.parseContributions([]))), []);
  assert.deepEqual(plain(shell.resolveNavTabs(shell.parseContributions(undefined)).map((tab) => tab.id)), BENCH_IDS);
  const parsed = shell.parseContributions([
    { id: 'home', title: 'H', group: 'system', entryKind: 'tab', switchId: 'ui.home' },
    { id: 'home', title: 'Dup', group: 'main', entryKind: 'tab', switchId: 'ui.home' },
    { id: 'star-map', title: 'Star', group: 'main', entryKind: 'tab', switchId: 'ui.star-map' },
    { id: 'custom-standalone', title: 'Standalone', group: 'main', entryKind: 'standalone-entry', switchId: 'ui.home' },
    { id: 'custom-weird', title: 'Weird', group: 'weird', entryKind: 'tab', switchId: 'ui.home' },
    { id: 'custom-huge', title: 'T'.repeat(200), description: 'D'.repeat(500), group: 'main', entryKind: 'tab', switchId: 'ui.home' },
  ]);
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.errors[0].id, 'home');
  assert.equal(parsed.list.find((entry) => entry.id === 'custom-huge').title.length, 120);
  assert.equal(parsed.list.find((entry) => entry.id === 'custom-huge').description.length, 300);
  const resolved = shell.resolveNavTabs(parsed);
  assert.deepEqual(plain(resolved.map((tab) => [tab.id, tab.group])), [['custom-huge', 'main'], ['home', 'system'], ['custom-weird', 'other']]);
  assert.equal(resolved.some((tab) => tab.id === 'star-map' || tab.id === 'custom-standalone'), false);
  assert.equal(resolved.find((tab) => tab.id === 'custom-huge').label, 'T'.repeat(120));
});

test('VC-SHELL-8 switch gating does not regress: tabs stay visible, disabled views keep the empty state, server getView still gates', async (t) => {
  // ui.inbox off: the inbox tab remains visible, clicking it shows the disabled state with reason and go-to-controls
  const contributions = sevenContributions().map((entry) => entry.id === 'inbox' ? { ...entry, enabled: false } : entry);
  const sw = uiSwitchList({ 'ui.inbox': false });
  const views = buildViews(contributions, { uiSwitches: sw });
  const { harness, router } = startHarness({ views, storage: makeStorage() });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(tabs(tree).length, 6, 'disabled contributions stay visible as tabs');
  tabs(tree).find((tab) => tab.props['data-engram-tab'] === 'inbox').props.onClick();
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(harness.states[0], 'inbox');
  const disabled = one(tree, 'data-engram-view-disabled', 'inbox'); assert.ok(disabled);
  assert.ok(text(disabled).includes(label(harness, 'view.disabled')));
  assert.ok(text(disabled).includes('disabled by feature switch'));
  assert.ok(walk(disabled).some((node) => node.props && node.props['data-engram-open-controls'] !== undefined));
  assert.equal(router.calls.some((call) => call.url === 'engram-api/command'), false);
  // ui.shell off: every tab remains, home disabled redirects to controls and manual re-entry redirects again
  const shellOff = sevenContributions().map((entry) => ({ ...entry, enabled: false }));
  const swOff = uiSwitchList({ 'ui.shell': false });
  const disabledHome = { enabled: false, view: 'home', data: null, reason: 'disabled by feature switch', uiSwitches: swOff, contributions: shellOff };
  const disabledControls = { enabled: false, view: 'controls', data: null, reason: 'disabled by feature switch', uiSwitches: swOff, contributions: shellOff };
  const offViews = { home: disabledHome, controls: disabledControls, 'knowledge-tree': { enabled: false, view: 'knowledge-tree', data: null, reason: 'disabled by feature switch', uiSwitches: swOff, contributions: shellOff } };
  const offRouter = makeFetch(offViews);
  const offHarness = uiHarness({ fetch: offRouter.fetch }, 'en', { 0: 'home', 1: ready('home', disabledHome) });
  offHarness.renderPage(); offHarness.commit(); await offHarness.settle();
  assert.equal(offHarness.states[0], 'controls');
  offHarness.renderPage(); offHarness.commit(); await offHarness.settle(); tree = offHarness.renderPage();
  assert.equal(tabs(tree).length, 6, 'tabs remain visible while ui.shell is off');
  assert.deepEqual(viewCalls(offRouter.calls), ['engram-api/view?name=home', 'engram-api/view?name=controls']);
  assert.ok(one(tree, 'data-engram-view-disabled', 'controls'));
  assert.ok(walk(tree).some((node) => node.type === 'p' && text(node).includes(label(offHarness, 'wb.disabled.self'))));
  // manual Overview click from another tab redirects to controls again
  const manual = makeFetch(offViews);
  const manualHarness = uiHarness({ fetch: manual.fetch }, 'en', { 0: 'knowledge-tree', 1: ready('knowledge-tree', offViews['knowledge-tree']) });
  tree = manualHarness.renderPage();
  tabs(tree).find((tab) => text(tab) === 'Overview').props.onClick();
  assert.equal(manualHarness.states[0], 'home');
  tree = manualHarness.renderPage(); manualHarness.commit(); await manualHarness.settle();
  assert.equal(manualHarness.states[0], 'controls');
  // a new contribution whose switch is off still shows its tab; clicking it renders the disabled state
  const gated = [...sevenContributions(), { id: 'custom-gated', title: 'Gated Panel', view: 'home', switchId: 'ui.controls', readOnly: true, description: 'Gated', group: 'system', entryKind: 'tab', enabled: false }];
  const gatedViews = buildViews(gated, { switchOverrides: { 'ui.controls': false } });
  gatedViews['custom-gated'] = { enabled: false, view: 'custom-gated', data: null, reason: 'disabled by feature switch', uiSwitches: uiSwitchList({ 'ui.controls': false }), contributions: gated.map((entry) => ({ ...entry })) };
  const gatedHarness = uiHarness({ fetch: makeFetch(gatedViews).fetch }, 'en', { 0: 'home', 1: ready('home', gatedViews.home) });
  tree = gatedHarness.renderPage();
  assert.equal(tabs(tree).length, 7);
  tabs(tree).find((tab) => tab.props['data-engram-tab'] === 'custom-gated').props.onClick();
  tree = gatedHarness.renderPage(); gatedHarness.commit(); await gatedHarness.settle(); tree = gatedHarness.renderPage();
  assert.equal(gatedHarness.states[0], 'custom-gated');
  assert.ok(one(tree, 'data-engram-view-disabled', 'custom-gated'));
  // star entry disabled state stays driven by uiSwitches as before
  const starOffViews = buildViews(sevenContributions(), { switchOverrides: { 'ui.star-map': false } });
  const starHarness = uiHarness({ fetch: makeFetch(starOffViews).fetch }, 'en', { 0: 'home', 1: ready('home', starOffViews.home) });
  tree = starHarness.renderPage();
  const entry = one(tree, 'data-engram-star-entry'); assert.ok(entry);
  assert.equal(entry.props['aria-disabled'], 'true');
  assert.equal(entry.props['data-engram-star-entry-state'], 'disabled');
  // server-side getView gating still applies to dynamically registered contributions
  const { rt } = await bootRuntime(t);
  const resource = createViewResource({ getRuntime: async () => rt });
  rt.services.uiShell.registerContribution({ id: 'custom-gated', title: 'Gated', view: 'home', switchId: 'ui.controls', group: 'system' });
  let result = await getViewJson(resource, 'custom-gated');
  assert.equal(result.status, 200);
  assert.equal(result.body.view.enabled, true);
  rt.services.featureSwitches.setEnabled('ui.controls', false);
  result = await getViewJson(resource, 'custom-gated');
  assert.equal(result.status, 200);
  assert.equal(result.body.view.enabled, false);
  assert.equal(result.body.view.data, null);
  assert.equal(result.body.view.reason, 'disabled by feature switch');
  const gatedEntry = result.body.view.contributions.find((entry) => entry.id === 'custom-gated');
  assert.ok(gatedEntry && gatedEntry.enabled === false);
  assert.equal(result.body.view.contributions.find((entry) => entry.id === 'controls').enabled, false);
  assert.equal(result.body.view.contributions.find((entry) => entry.id === 'home').enabled, true);
  rt.services.featureSwitches.setEnabled('ui.shell', false);
  result = await getViewJson(resource, 'home');
  assert.equal(result.status, 200);
  assert.equal(result.body.view.enabled, false);
});

test('VC-SHELL-9 CSS/a11y/i18n redlines for the grouped navigation and new copy', async () => {
  const { plugin } = loadModule(plainReact());
  const { ctx, regs } = fakeCtx(); plugin.apply(ctx);
  const page = regs.find((r) => r.owner === 'main').value.component; const tree = walk(page());
  const css = tree.find((n) => n.type === 'style').children.join(''); const lines = css.split('\n');
  const rootLine = lines.find((line) => line.includes('--eng-bg: var(--dsw-alias-bg-base)')); assert.ok(rootLine, 'token root line exists');
  // blur stays exactly once (top bar only)
  assert.equal((css.match(/backdrop-filter/g) || []).length, 1, 'only the top tab bar keeps a blur');
  assert.ok(css.includes('.engram-tabs[aria-orientation="horizontal"] { backdrop-filter: blur(12px); }'));
  // accent <= 10 and every accent line whitelisted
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
  // new group rules are token-only and layout-transparent
  assert.ok(css.includes('.engram-nav-group { display: contents; }'), 'group wrapper is layout-transparent');
  assert.ok(css.includes('.engram-nav-group-label {'), 'group label rule exists');
  // the group-specific @container rule is appended after the original geometry rule; m8.1 adds a separate header rule.
  const containerLines = lines.map((line, index) => ({ line, index })).filter((entry) => entry.line.includes('@container engram (max-width: 760px)'));
  assert.ok(containerLines.length >= 2, 'existing and new container rules both exist');
  const oldContainer = containerLines[0]; const newContainer = containerLines.find((entry) => entry.line.includes('.engram-nav-group-label { position: absolute;'));
  assert.ok(newContainer, 'group label collapse rule exists'); assert.ok(newContainer.index > oldContainer.index, 'group @container line comes after the old geometry line');
  assert.ok(oldContainer.line.includes('[data-engram-client] .engram-tabs[aria-orientation="vertical"] .engram-tab-label { position: absolute;'), 'the old container rule is untouched');
  assert.ok(newContainer.line.includes('[data-engram-nav-expanded="true"] .engram-tabs[aria-orientation="vertical"] .engram-nav-group-label { position: absolute;'), 'new narrow-container rule collapses the expanded rail group label');
  assert.ok(containerLines.some((entry) => entry.line.includes('.engram-hero-copy { flex: 1 1 auto; }')), 'm8.1 narrow header wrap rule exists');
  // existing baseline navigation/layout rules stay
  assert.ok(/.engram-tabs\s*\{[^}]*overflow-x:\s*auto/.test(css), 'horizontal tabs still scroll horizontally');
  assert.ok(css.includes('@media (max-width: 640px)') && css.includes('@media (max-width: 760px)'), 'responsive rules stay');
  assert.ok(css.includes('.engram-shell { container-type: inline-size; container-name: engram; }'));
  assert.ok(css.includes('.engram-tabs[aria-orientation="vertical"] { flex-direction: column;'));
  const indicatorLine = lines.find((line) => line.includes('::before') && line.includes('width: 3px')); assert.ok(indicatorLine);
  // every svg on the rendered baseline page is aria-hidden
  for (const node of walk(tree).filter((n) => n.type === 'svg')) assert.equal(node.props['aria-hidden'], 'true');
  // new en/zh copy is paired, has no emoji/exclamation and zh group labels contain CJK
  // load a real locale factory to inspect messages after apply
  const { plugin: plugin2 } = loadModule(plainReact()); const fc = fakeCtx('zh'); plugin2.apply(fc.ctx); const messages = fc.dicts.get('engram');
  assert.ok(messages && messages.en && messages.zh);
  assert.deepEqual(Object.keys(messages.zh).sort(), Object.keys(messages.en).sort());
  const newKeys = ['nav.group.main', 'nav.group.system', 'nav.group.other', 'nav.contrib.invalid', 'wb.unrendered.title', 'wb.unrendered.body'];
  const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{1F000}-\u{1F2FF}]/u;
  for (const key of newKeys) for (const loc of ['en', 'zh']) {
    const value = messages[loc][key]; assert.equal(typeof value, 'string'); assert.ok(value.length > 0, key + ' missing in ' + loc);
    assert.equal(emoji.test(value), false, 'no emoji in ' + loc + ' ' + key);
    assert.equal(/[!！]/.test(value), false, 'no exclamation in ' + loc + ' ' + key);
  }
  for (const key of ['nav.group.main', 'nav.group.system', 'nav.group.other']) assert.match(messages.zh[key], /[\u4e00-\u9fff]/);
  assert.equal(Object.keys(messages.en).some((key) => key.startsWith('home.') && newKeys.includes(key)), false);
  // grouped DOM a11y: unique tablist, group labels are hidden non-tab spans, no extra role=tab
  const contributions = sevenContributions();
  const views = buildViews(contributions);
  const { harness } = startHarness({ views, storage: makeStorage({ 'engram:ui.nav': JSON.stringify({ v: 1, position: 'left', expanded: false }) }) });
  harness.renderPage(); harness.commit(); await harness.settle();
  const grouped = harness.renderPage();
  const lists = grouped.filter((n) => n.props && n.props.role === 'tablist');
  assert.equal(lists.length, 1, 'exactly one tablist');
  assert.equal(lists[0].props.id, 'engram-nav-tablist');
  assert.equal(lists[0].props.className, 'engram-tabs');
  assert.equal(lists[0].props['aria-label'], label(harness, 'nav.label'));
  assert.equal(lists[0].props['aria-orientation'], 'vertical');
  const labels = grouped.filter((n) => n.props && n.props.className === 'engram-nav-group-label');
  assert.equal(labels.length, 2);
  for (const node of labels) {
    assert.equal(node.type, 'span');
    assert.equal(node.props.role, undefined);
    assert.equal(node.props.tabIndex, undefined);
    assert.equal(node.props['aria-hidden'], 'true');
    assert.equal(node.props.type, undefined);
  }
  assert.equal(grouped.filter((n) => n.type === 'button' && n.props && n.props.className === 'engram-nav-group-label').length, 0);
});

test('M81-SHELL-1 registry-driven adaptation: adding or removing contributed package workbenches adds/removes modules without hardcoded tabs', async () => {
  const base = sevenContributions();
  const extras = ['m81-alpha', 'm81-beta', 'm81-gamma'].map((id) => ({ id, title: 'Package ' + id, view: 'home', switchId: 'ui.controls', readOnly: true, description: 'Contributed workbench from ' + id, group: 'main', entryKind: 'tab', enabled: true }));
  const all = [...base, ...extras];
  const views = buildViews(all);
  for (const extra of extras) views[extra.id] = { enabled: true, view: extra.id, data: {}, uiSwitches: uiSwitchList(), contributions: all.map((entry) => ({ ...entry })) };
  const { harness } = startHarness({ views, storage: makeStorage() });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(tabs(tree).length, 9, 'six built-in modules + three contributed workbench packages');
  assert.deepEqual(tabIds(tree).filter((id) => id.startsWith('m81-')), extras.map((entry) => entry.id));
  assert.equal(one(tree, 'data-engram-star-entry') !== undefined, true, 'the standalone star entry is not counted as a package module');
  for (const extra of extras) {
    tabs(tree).find((tab) => tab.props['data-engram-tab'] === extra.id).props.onClick();
    tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
    assert.equal(harness.states[0], extra.id);
    assert.ok(one(tree, 'data-engram-unrendered-workbench', extra.id), 'added package module is rendered');
    assert.equal(tabIds(tree).length, 9);
  }
  // Remove two contributed packages from the next ready catalog: their modules disappear, the retained one stays.
  const reduced = [...base, extras[0]];
  harness.states[0] = 'home';
  harness.states[1] = ready('home', { enabled: true, view: 'home', data: homeData(), uiSwitches: uiSwitchList(), contributions: reduced.map((entry) => ({ ...entry })) });
  tree = harness.renderPage();
  assert.equal(tabs(tree).length, 7, 'removing two packages removes exactly two workbench modules');
  assert.deepEqual(tabIds(tree).filter((id) => id.startsWith('m81-')), ['m81-alpha']);
  assert.equal(one(tree, 'data-engram-unrendered-workbench', 'm81-beta'), undefined);
  // If the active module is removed by the new catalog, stale active falls back safely instead of rendering a phantom tab.
  harness.states[0] = 'm81-gamma';
  tree = harness.renderPage();
  assert.ok(one(tree, 'data-engram-unknown-view', 'm81-gamma'));
  assert.equal(tabs(tree).some((tab) => tab.props['aria-selected'] === 'true'), false);
  // Restoring the full catalog restores all nine modules; an explicit empty catalog shows zero, never a hardcoded fallback.
  harness.states[0] = 'home';
  harness.states[1] = ready('home', { enabled: true, view: 'home', data: homeData(), uiSwitches: uiSwitchList(), contributions: all.map((entry) => ({ ...entry })) });
  tree = harness.renderPage();
  assert.equal(tabs(tree).length, 9);
  harness.states[1] = ready('home', { enabled: true, view: 'home', data: homeData(), uiSwitches: uiSwitchList(), contributions: [] });
  tree = harness.renderPage();
  assert.equal(tabs(tree).length, 0);
  assert.equal(tabs(tree).length, harness.states[1].view.contributions.length, 'rendered modules equal the returned package catalog cardinality');
});

test('VC-SHELL-10 static source, __shell seam and real host-to-client end-to-end contract', async (t) => {
  const source = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8');
  assert.equal(/const WORKBENCHES\s*=\s*\[/.test(source), false, 'hardcoded tab tuple is gone');
  assert.equal(/\bWORKBENCHES\b/.test(source), false, 'no WORKBENCHES references remain');
  const baselineLines = source.split('\n').filter((line) => line.includes('LEGACY_BASELINE_TABS'));
  assert.equal(baselineLines.length, 3, 'baseline constant is declared, used only in resolveNavTabs and exposed on the seam');
  assert.ok(baselineLines.some((line) => line.includes('const LEGACY_BASELINE_TABS = Object.freeze([')));
  assert.ok(baselineLines.some((line) => line.includes('parseContributions, resolveNavTabs, groupNavTabs, resolveTitle, LEGACY_BASELINE_TABS, NAV_GROUP_ORDER, BUILTIN_RENDERER_IDS')));
  // non-enumerable seam exposes the pure helpers and constants
  const { plugin } = loadModule(plainReact());
  const descriptor = Object.getOwnPropertyDescriptor(plugin, '__shell');
  assert.ok(descriptor, '__shell seam exists');
  assert.equal(descriptor.enumerable, false);
  assert.equal(descriptor.writable, false);
  assert.equal(descriptor.configurable, false);
  const shell = descriptor.value; assert.ok(Object.isFrozen(shell));
  for (const key of ['parseContributions', 'resolveNavTabs', 'groupNavTabs', 'resolveTitle']) assert.equal(typeof shell[key], 'function', key + ' helper');
  assert.deepEqual([...shell.NAV_GROUP_ORDER], ['main', 'system', 'other']);
  assert.deepEqual(plain([...shell.BUILTIN_RENDERER_IDS]), BENCH_IDS);
  assert.deepEqual(plain(shell.LEGACY_BASELINE_TABS.map((entry) => entry.id)), BENCH_IDS, 'baseline ids match the six built-in tabs');
  assert.ok(Object.isFrozen(shell.LEGACY_BASELINE_TABS));
  // normal contributions path does not need the baseline
  const parsed = shell.parseContributions(sevenContributions());
  assert.deepEqual(plain(shell.resolveNavTabs(parsed).map((tab) => tab.id)), BENCH_IDS);
  assert.deepEqual(plain(shell.groupNavTabs(shell.resolveNavTabs(parsed)).map((group) => [group.group, group.tabs.length])), [['main', 4], ['system', 2]]);
  // real host response fed into the client harness: 7 contributions -> 6 grouped tabs with localized titles
  const { rt } = await bootRuntime(t);
  const resource = createViewResource({ getRuntime: async () => rt });
  const result = await getViewJson(resource, 'home');
  assert.equal(result.status, 200);
  const hostView = result.body.view;
  assert.equal(hostView.contributions.length, 7);
  const router = makeFetch({ home: hostView });
  const harness = uiHarness({ fetch: router.fetch, localStorage: makeStorage() }, 'en', { 0: 'home', 1: ready('home', hostView) });
  harness.renderPage(); harness.commit(); await harness.settle();
  let tree = harness.renderPage();
  assert.equal(tabs(tree).length, 6);
  assert.deepEqual(tabIds(tree), BENCH_IDS);
  assert.deepEqual(tabs(tree).map((tab) => text(tab)), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.deepEqual(groupWrappers(tree).map((wrapper) => wrapper.props['data-engram-nav-group']), ['main', 'system']);
  assert.deepEqual(groupWrappers(tree).map((wrapper) => text(wrapper.children[0])), ['Main', 'System']);
  assert.equal(tabIds(tree).includes('star-map'), false);
  harness.locale.setLocale('zh'); tree = harness.renderPage();
  assert.deepEqual(tabs(tree).map((tab) => text(tab)), ['概览', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  assert.deepEqual(groupWrappers(tree).map((wrapper) => text(wrapper.children[0])), ['主区', '系统']);
});
