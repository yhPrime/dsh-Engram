// m8.1 VC-STAR-1..19: star-map entry follows the menu, overlay lives inside the console shell, opacity/translate
// entry motion, DPR-aware clarity, density-aware LOD, single close control, reasons, skin and CSS redlines.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { UI_SWITCHES, UI_WORKBENCHES } from 'engram-ui-shell';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = fs.readFileSync(path.join(HERE, '..', 'client.js'), 'utf8');
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = async () => { await tick(); await tick(); await tick(); };

function miniReact() {
  const instances = new Map(); let current = null; const pending = [];
  const nextHook = (kind, init) => { const inst = current; if (!inst.hooks[inst.index]) inst.hooks[inst.index] = { kind, value: init() }; const h = inst.hooks[inst.index]; inst.index += 1; return h; };
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const h = nextHook('state', () => typeof initial === 'function' ? initial() : initial); const setter = (v) => { h.value = typeof v === 'function' ? v(h.value) : v; }; return [h.value, setter]; },
    useRef(initial) { return nextHook('ref', () => ({ current: initial })).value; },
    useEffect(fn, deps) { const h = nextHook('effect', () => ({ fn: null, deps: undefined, cleanup: null, queued: false })); const changed = !h.deps || !deps || deps.length !== h.deps.length || deps.some((d, i) => !Object.is(d, h.deps[i])); h.fn = fn; h.deps = deps; if (changed && !h.queued) { h.queued = true; pending.push(h); } },
  };
  const render = (name, Component, props) => { if (!instances.has(name)) instances.set(name, { hooks: [], index: 0 }); current = instances.get(name); current.index = 0; return Component(props); };
  const commit = () => { while (pending.length) { const h = pending.shift(); h.queued = false; if (typeof h.cleanup === 'function') { try { h.cleanup(); } catch (error) { /* cleanup errors are surfaced by the test body */ } } const c = h.fn(); h.cleanup = typeof c === 'function' ? c : null; } };
  const unmount = (name) => { const inst = instances.get(name); if (!inst) return; for (const h of inst.hooks) { if (h && h.kind === 'effect' && typeof h.cleanup === 'function') { try { h.cleanup(); } catch (error) { /* ignore */ } h.cleanup = null; } } instances.delete(name); };
  return { react, render, commit, unmount, instances, pending };
}

function walk(node) { if (Array.isArray(node)) return node.flatMap(walk); if (!node || typeof node !== 'object') return []; return [node, ...walk(node.children ?? [])]; }
function textOf(node) { if (node === null || node === undefined || typeof node === 'boolean') return ''; if (typeof node === 'string' || typeof node === 'number') return String(node); if (Array.isArray(node)) return node.map(textOf).join(''); if (typeof node === 'object') return textOf(node.children ?? []); return ''; }
function attr(tree, key, value) { return tree.filter((n) => n.props && Object.prototype.hasOwnProperty.call(n.props, key) && (value === undefined || n.props[key] === value)); }
function one(tree, key, value) { return attr(tree, key, value)[0]; }
const plain = (value) => JSON.parse(JSON.stringify(value));

function fakeCanvas(options = {}) {
  const rect = { left: 0, top: 0, width: 1280, height: 800, ...(options.rect || {}) };
  const state = { ops: [], arcs: [], texts: [], gradients: [], transforms: [], listeners: {}, listenerOptions: {}, removed: [], opsCount: 0, capture: { set: [], release: [] } };
  const bump = () => { state.opsCount += 1; if (options.onOp) options.onOp(state.opsCount); };
  const makeGradient = (...a) => { const g = { args: a, stops: [], addColorStop(offset, color) { this.stops.push([offset, color]); } }; state.gradients.push(g); return g; };
  const ctx = {
    clearRect(...a) { state.ops.push(['clearRect', ...a]); bump(); }, fillRect(...a) { state.ops.push(['fillRect', ...a]); bump(); },
    save() {}, restore() {}, translate(...a) { state.ops.push(['translate', ...a]); bump(); }, scale(...a) { state.ops.push(['scale', ...a]); }, rotate() {},
    beginPath() {}, closePath() {}, fill() { state.ops.push(['fill']); bump(); }, stroke() { state.ops.push(['stroke']); bump(); },
    createRadialGradient: makeGradient, createLinearGradient: makeGradient,
    moveTo(...a) { state.ops.push(['moveTo', ...a]); bump(); }, lineTo(...a) { state.ops.push(['lineTo', ...a]); bump(); },
    arc(...a) { state.arcs.push(a); state.ops.push(['arc', ...a]); bump(); }, ellipse() { state.ops.push(['ellipse']); },
    fillText(t, x, y) { state.texts.push([t, x, y]); state.ops.push(['text', t]); bump(); },
    setTransform(...a) { state.transforms.push(a); state.ops.push(['setTransform', ...a]); },
    setLineDash() {}, drawImage() {}, rect() {}, roundRect() { state.ops.push(['roundRect']); },
    measureText(t) { return { width: String(t).length * 6.5 }; },
  };
  const canvas = { width: 960, height: 560, style: {}, getContext() { return ctx; }, getBoundingClientRect() { return { ...rect }; }, setPointerCapture(id) { state.capture.set.push(id); }, releasePointerCapture(id) { state.capture.release.push(id); },
    addEventListener(t, f, o) { (state.listeners[t] = state.listeners[t] || []).push(f); state.listenerOptions[t] = o; },
    removeEventListener(t, f) { state.listeners[t] = (state.listeners[t] || []).filter((x) => x !== f); state.removed.push(t); } };
  return { canvas, ctx, state, capture: state.capture, setRect(next) { Object.assign(rect, next); }, dispatch(t, event) { for (const f of [...(state.listeners[t] || [])]) f(event); } };
}

function loadClient(options) {
  const listeners = new Map();
  const window = { __ModuleLoader__: { load(d) { window.definition = d; } }, definition: null, devicePixelRatio: options.dpr ?? 1, innerWidth: 1280, innerHeight: 800,
    addEventListener(t, f) { if (!listeners.has(t)) listeners.set(t, new Set()); listeners.get(t).add(f); },
    removeEventListener(t, f) { if (listeners.has(t)) listeners.get(t).delete(f); },
    fire(t, e) { for (const f of [...(listeners.get(t) || [])]) f(e); }, listenerCount(t) { return (listeners.get(t) || new Set()).size; } };
  if (options.matchMedia) window.matchMedia = options.matchMedia;
  const docListeners = new Map(); let hostTheme = 'dark';
  const document = { hidden: false, activeElement: null,
    documentElement: { getAttribute(name) { return name === 'data-theme' ? hostTheme : null; }, addEventListener() {}, removeEventListener() {} },
    body: { classList: { contains() { return false; } }, addEventListener() {}, removeEventListener() {} },
    addEventListener(t, f) { if (!docListeners.has(t)) docListeners.set(t, new Set()); docListeners.get(t).add(f); },
    removeEventListener(t, f) { if (docListeners.has(t)) docListeners.get(t).delete(f); },
    fire(t, e) { for (const f of [...(docListeners.get(t) || [])]) f(e); }, listenerCount(t) { return (docListeners.get(t) || new Set()).size; } };
  const clock = { now: options.clockStart || 10000 };
  const performance = { now: () => clock.now };
  const frames = new Map(); let nextFrame = 1; const rafStats = { cancelled: 0 };
  const requestAnimationFrame = (fn) => { const id = nextFrame++; frames.set(id, fn); return id; };
  const cancelAnimationFrame = (id) => { if (frames.delete(id)) rafStats.cancelled += 1; };
  const raf = { requestAnimationFrame, cancelAnimationFrame, pump(ms = 16) { clock.now += ms; const cbs = [...frames.entries()]; frames.clear(); for (const [, fn] of cbs) fn(clock.now); }, get size() { return frames.size; }, stats: rafStats };
  const regs = []; const dicts = new Map();
  const locale = { register(ns, table) { dicts.set(ns, table); return () => {}; }, bind(ns) { return (key, params) => { const table = dicts.get(ns); const tpl = (table && table.en && table.en[key]) ?? key; return params ? String(tpl).replace(/\{(\w+)\}/g, (m, n) => Object.prototype.hasOwnProperty.call(params, n) ? String(params[n]) : m) : String(tpl); }; }, getSnapshot() { return { active: 'en', revision: 0 }; }, subscribe() { return () => {}; } };
  const observers = [];
  class MutationObserverStub { constructor(cb) { this.cb = cb; this.observed = []; this.disconnected = false; observers.push(this); } observe(target, opts) { this.observed.push({ target, opts }); } disconnect() { this.disconnected = true; } }
  const ctx = { window, document, performance, fetch: options.fetchImpl, requestAnimationFrame, cancelAnimationFrame, MutationObserver: MutationObserverStub, require: (name) => { if (name === 'react') return options.react; throw new Error('unexpected require ' + name); },
    slots: { inject(owner, cb) { regs.push({ owner, value: cb() }); }, register(opts, component) { return { opts, component }; } }, locale, effect(fn) { fn(); } };
  vm.createContext(ctx);
  new vm.Script(CLIENT, { filename: 'client.js' }).runInContext(ctx);
  const plugin = window.definition.factory(ctx.require); plugin.apply(ctx);
  return { plugin, window, document, ctx, regs, raf, clock, dicts, observers, setHostTheme(v) { hostTheme = v; } };
}

const STAR_UI = (over = {}) => [
  { id: 'ui.shell', enabled: true }, { id: 'ui.nav.mode', enabled: over.nav === true },
  { id: 'ui.star-map', enabled: over.starMap !== false },
  { id: 'ui.star-map.enter-motion', enabled: over.enterMotion !== false },
  { id: 'ui.star-map.lod', enabled: over.lod !== false },
];
function homeView(over = {}) {
  const zero = { total: 0, active: 0, pending: 0, byState: {} };
  return { enabled: true, view: 'home', data: { generatedAt: '2027-01-15T00:00:00.000Z', todos: { total: 0, counts: { memory: 0, experience: 0, skill: 0, rule: 0, jobs: 0 }, items: [] }, domains: { memory: { ...zero }, experience: { ...zero }, skill: { ...zero }, rule: { ...zero } }, switches: { total: 0, enabled: 0, disabled: 0, overridden: 0, criticalOff: [] }, anomalies: { total: 0, jobs: { status: 'ready', failed: [] }, items: [] } }, uiSwitches: STAR_UI(over) };
}
const TYPES = [['memory.fact', 'dodecahedron'], ['experience.lesson', 'octahedron'], ['skill.entry', 'cube'], ['rule.directive', 'tetrahedron']];
function starFixture(over = {}) {
  const themeCount = over.themeCount ?? 2; const nodeCount = over.nodeCount ?? 5;
  const themes = []; for (let t = 0; t < themeCount; t += 1) themes.push({ id: 'theme-' + t, theme: 't' + t, label: (over.themeLabel || 'Theme ') + t, shape: 'sphere', count: 0 });
  const nodes = []; const stateFor = over.stateFor || ((i) => (i % 3 === 0 ? 'draft' : 'active'));
  for (let i = 0; i < nodeCount; i += 1) {
    const [typeId, shape] = over.typeFor ? over.typeFor(i) : TYPES[i % TYPES.length];
    const ti = i % themeCount; const state = typeof stateFor === 'string' ? stateFor : stateFor(i);
    nodes.push({ id: 'n' + i, typeId, schemaVersion: 1, state, revision: 1, title: 'Node ' + i, theme: 't' + ti, themeId: 'theme-' + ti, shape, updatedAt: '2026-12-23T12:00:00.000Z' });
    themes[ti].count += 1;
  }
  const edges = over.edges !== undefined ? over.edges : (nodeCount > 1 ? [{ id: 'e1', fromId: nodes[0].id, toId: nodes[1].id, relation: 'related-to' }] : []);
  const map = over.switches || {};
  const starSwitches = [
    { id: 'ui.star-map.labels', enabled: map.labels === true }, { id: 'ui.star-map.layers', enabled: map.layers !== false }, { id: 'ui.star-map.relations', enabled: map.relations !== false },
    { id: 'ui.star-map.motion', enabled: map.motion === true }, { id: 'ui.star-map.breathing', enabled: map.breathing === true }, { id: 'ui.star-map.stardust', enabled: map.stardust === true },
    { id: 'ui.star-map.enter-motion', enabled: map.enterMotion !== false }, { id: 'ui.star-map.lod', enabled: map.lod !== false },
  ];
  const uiSwitches = STAR_UI({ starMap: over.starMap, enterMotion: over.enterMotion, lod: over.lod });
  if (over.enabled === false) return { enabled: false, view: 'star-map', data: null, reason: over.reason || 'disabled by feature switch', starSwitches, uiSwitches };
  const data = over.data || { root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' }, themes, nodes, edges };
  return { enabled: true, view: 'star-map', data, starSwitches, uiSwitches };
}
function activeStar(over = {}) { return starFixture({ stateFor: 'active', ...over }); }

function createApp(options = {}) {
  const mini = miniReact(); const calls = [];
  let starView = options.starView || starFixture();
  let home = options.homeView || homeView(options.home || {});
  let gate = options.gate || null; let commandImpl = options.commandImpl || null;
  const fetchImpl = async (url, opts = {}) => {
    const target = String(url); calls.push({ url: target, method: opts.method || 'GET', body: opts.body });
    if (target === 'engram-api/command') { if (commandImpl) return commandImpl(calls[calls.length - 1], opts); return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; }
    const m = /[?&]name=([^&]+)/.exec(target); const name = m ? decodeURIComponent(m[1]) : '';
    if (options.viewHook) { const custom = await options.viewHook(name, calls[calls.length - 1]); if (custom) return custom; }
    if (name === 'star-map') {
      if (gate) await gate;
      const current = typeof starView === 'function' ? starView() : starView;
      if (current === 'error') return { ok: false, status: 500, json: async () => ({ ok: false, error: 'star view down' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true, view: current }) };
    }
    if (name === 'home') { const current = typeof home === 'function' ? home() : home; return { ok: true, status: 200, json: async () => ({ ok: true, view: current }) }; }
    return { ok: false, status: 404, json: async () => ({ ok: false, error: 'no view ' + name }) };
  };
  const env = loadClient({ react: mini.react, fetchImpl, ...options });
  const page = env.regs.find((r) => r.owner === 'main').value.component;
  const app = {
    mini, env, calls, plugin: env.plugin, star: env.plugin.__star, page, window: env.window, document: env.document,
    getStarView: () => starView, setStarView: (v) => { starView = v; }, setHome: (v) => { home = v; }, setGate: (p) => { gate = p; }, setCommand: (fn) => { commandImpl = fn; },
    renderPage() { return walk(mini.render('page', page)); },
    renderOverlay() {
      const host = walk(mini.render('page', page)).find((n) => n.type && n.type.name === 'EngramStarOverlay');
      if (!host) return [];
      return walk(mini.render('overlay', host.type, host.props));
    },
    renderStage(overlayTree) { const host = overlayTree.find((n) => n.type && n.type.name === 'StarMapPanel'); return host ? walk(mini.render('stage', host.type, host.props)) : null; },
    commit() { mini.commit(); },
    async settle() { await settle(); },
    pump(frames = 1, ms = 16) { for (let i = 0; i < frames; i += 1) env.raf.pump(ms); },
    pageHook(index) { const inst = mini.instances.get('page'); return inst ? inst.hooks[index] : undefined; },
  };
  return app;
}

function starEntry(tree) { return one(tree, 'data-engram-star-entry'); }
function canvasOf(stageTree) { return stageTree.find((n) => n.type === 'canvas'); }
function makeOverlayElement(rect = {}) {
  const box = { left: 0, top: 0, width: 1280, height: 800, ...rect };
  const el = { focused: 0, focusables: [], focus() { el.focused += 1; }, getBoundingClientRect() { return { ...box }; }, querySelectorAll() { return el.focusables; } };
  return el;
}
async function boot(options = {}) {
  const app = createApp(options);
  let tree = app.renderPage();
  const scrollNode = one(tree, 'data-engram-scroll'); const fakeScroll = { scrollTop: options.scrollTop ?? 140 };
  scrollNode.props.ref.current = fakeScroll;
  const entry = starEntry(tree);
  const fakeEntry = { focused: 0, focus() { fakeEntry.focused += 1; }, getBoundingClientRect() { return { left: 24, top: 18, width: 36, height: 36 }; } };
  entry.props.ref.current = fakeEntry; app.fakeEntry = fakeEntry; app.fakeScroll = fakeScroll;
  app.commit(); await app.settle();
  tree = app.renderPage(); app.tree = tree;
  return app;
}
async function openOverlay(app, options = {}) {
  let tree = app.renderPage();
  starEntry(tree).props.onClick();
  tree = app.renderPage(); app.tree = tree;
  if (options.beforeSettle) await options.beforeSettle(app);
  await app.settle();
  let overlayTree = app.renderOverlay();
  const rootNode = one(overlayTree, 'data-engram-star-overlay');
  if (!rootNode) throw new Error('overlay did not mount');
  const fakeOverlay = makeOverlayElement(options.consoleRect); rootNode.props.ref.current = fakeOverlay; app.fakeOverlay = fakeOverlay;
  const stageNode = overlayTree.find((n) => n.props && n.props.className === 'engram-star-stage'); const fakeStage = { style: {} }; stageNode.props.ref.current = fakeStage; app.fakeStage = fakeStage;
  app.commit();
  overlayTree = app.renderOverlay();
  const stageTree = app.renderStage(overlayTree);
  let surface = null;
  if (stageTree) {
    const canvasNode = canvasOf(stageTree);
    surface = fakeCanvas({ rect: options.canvasRect || { left: 0, top: 0, width: 1280, height: 800 }, onOp: options.onOp });
    canvasNode.props.ref.current = surface.canvas; app.surface = surface; app.canvasNode = canvasNode;
    app.commit(); await app.settle();
  }
  if (options.pump !== false) app.pump(options.frames ?? 36, 16);
  tree = app.renderPage(); overlayTree = app.renderOverlay(); app.commit();
  app.tree = tree; app.overlayTree = overlayTree; app.stageTree = app.renderStage(overlayTree);
  return { tree, overlayTree, stageTree: app.stageTree, surface, rootNode, fakeOverlay, fakeStage };
}
function findNodeSpot(app) {
  const surface = app.surface; const off = surface.state.ops.length; app.pump(1); const spots = frameSpots(surface, off);
  for (const spot of spots) { pointerMove(app, spot.x, spot.y); app.pump(1); const hover = app.star.getStarState().hover; if (hover && hover.id) return { x: spot.x, y: spot.y, id: hover.id }; }
  return null;
}
function frameSpots(surface, offset = 0) {
  return surface.state.ops.slice(offset).filter((o) => o[0] === 'translate' && o[1] > 0 && o[2] > 0 && o[1] < 1270 && o[2] < 790).map((o) => ({ x: o[1], y: o[2] }));
}
function pointerDown(surface, x, y, extra = {}) { surface.dispatch('pointerdown', { button: 0, clientX: x, clientY: y, pointerId: 1, ...extra }); }
function pointerMove(app, x, y, extra = {}) { app.window.fire('pointermove', { clientX: x, clientY: y, pointerId: 1, target: app.surface.canvas, ...extra }); }
function pointerUp(app, x, y, extra = {}) { app.window.fire('pointerup', { clientX: x, clientY: y, pointerId: 1, target: app.surface.canvas, ...extra }); }
function clickAt(app, x, y, extra = {}) { pointerDown(app.surface, x, y, extra); pointerUp(app, x, y, extra); }

test('VC-STAR-1/M81 entry follows the menu in both positions and stays outside the tablist; ui.star-map off keeps it visible but disabled with a reason', async () => {
  const app = await boot({ homeView: homeView({ nav: true, starMap: true }) });
  let tree = app.tree; const dict = app.env.dicts.get('engram');
  assert.equal(Object.keys(dict.en).sort().join('|'), Object.keys(dict.zh).sort().join('|'), 'en/zh key sets stay paired');
  const slots = attr(tree, 'data-engram-star-slot'); assert.equal(slots.length, 1); assert.equal(slots[0].props['data-engram-star-slot'], 'entry');
  const entry = starEntry(tree); assert.ok(entry); assert.equal(entry.type, 'button'); assert.equal(entry.props.role, undefined, 'entry is not a tab');
  assert.equal(entry.props['aria-label'], dict.en['star.entry']); assert.equal(entry.props.title, dict.en['star.entry']); assert.equal(dict.zh['star.entry'], '星图');
  assert.equal(entry.props['aria-haspopup'], 'dialog'); assert.equal(entry.props['aria-controls'], 'engram-star-overlay');
  assert.equal(entry.props['aria-expanded'], 'false'); assert.equal(entry.props['aria-pressed'], 'false'); assert.equal(entry.props['data-engram-star-entry-state'], 'closed');
  assert.equal(walk(entry).some((n) => n.type === 'svg' && n.props['aria-hidden'] === 'true'), true, 'entry icon is aria-hidden');
  const tablist = tree.find((n) => n.props && n.props.role === 'tablist');
  assert.equal(walk(tablist).some((n) => n.props && n.props['data-engram-star-entry'] !== undefined), false, 'entry stays outside the tablist');
  for (const position of ['top', 'left']) {
    app.pageHook(13).value = { loaded: true, position, expanded: false, notice: null };
    tree = app.renderPage();
    const root = one(tree, 'data-engram-client', 'bound'); assert.equal(root.props['data-engram-nav-position'], position);
    const slot = one(tree, 'data-engram-star-slot', 'entry'); assert.ok(slot, position + ' keeps the entry slot');
    const topline = tree.find((n) => n.props && n.props.className === 'engram-topline'); assert.ok(topline);
    assert.equal(walk(topline).includes(slot), false, 'the entry is no longer fixed to the header in ' + position);
    const nav = tree.find((n) => n.props && n.props.className === 'engram-nav'); assert.ok(nav);
    assert.equal(walk(nav).includes(slot), true, 'slot follows the menu in ' + position);
    assert.equal(slot.children[0].props['data-engram-star-entry'] !== undefined, true, 'slot holds the entry button');
    assert.equal(one(tree, 'data-engram-star-slot', 'reserved'), undefined, 'no reserved placeholder remains');
    assert.equal(attr(tree, 'role', 'tab').length, 6, 'entry is not counted as a tab');
  }
  const css = tree.find((n) => n.type === 'style').children.join('');
  assert.ok(css.includes('.engram-star-slot { flex: 0 0 auto; width: 36px; height: 36px; border-radius: var(--eng-r-md); }'), '36x36 slot preserved');
  assert.ok(css.includes('.engram-star-entry { display: inline-flex;') && css.includes('[data-engram-client] :focus-visible { outline: 2px solid var(--eng-accent); outline-offset: 2px; }'), 'entry focus style exists');
  const off = await boot({ homeView: homeView({ starMap: false }) });
  const offTree = off.tree; const offEntry = starEntry(offTree);
  assert.ok(offEntry, 'disabled entry remains visible'); assert.equal(offEntry.props['aria-disabled'], 'true'); assert.equal(offEntry.props['data-engram-star-entry-state'], 'disabled');
  assert.equal(offEntry.props.title, dict.en['star.entry.disabled']); assert.equal(offEntry.props['aria-describedby'], 'engram-star-entry-reason');
  const reason = offTree.find((n) => n.props && n.props.id === 'engram-star-entry-reason'); assert.ok(reason); assert.equal(textOf(reason), dict.en['star.entry.disabled']);
  const beforeCalls = off.calls.length; offEntry.props.onClick();
  assert.equal(off.star.getStarState().open, false, 'disabled entry never opens the overlay');
  assert.equal(off.calls.length, beforeCalls);
  off.commit(); await off.settle(); assert.equal(off.calls.some((c) => c.url.includes('star-map')), false);
});

test('VC-STAR-2 tab strip is 6 tabs in order; no star-map tab; stale active state falls back safely', async () => {
  const app = await boot({}); let tree = app.tree; const dict = app.env.dicts.get('engram');
  const tabs = () => tree.filter((n) => n.props && n.props.role === 'tab');
  assert.equal(tabs().length, 6);
  assert.deepEqual(tabs().map((t) => t.props['data-engram-tab']), ['home', 'knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace', 'controls']);
  assert.deepEqual(tabs().map(textOf), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  for (const key of ['workbench.home', 'workbench.knowledge-tree', 'workbench.inbox', 'workbench.skill-manager', 'workbench.runtime-trace', 'workbench.controls']) assert.ok(dict.zh[key]);
  assert.ok(dict.zh['workbench.star-map'] && dict.en['workbench.star-map'], 'HUD title key stays available');
  assert.equal(tabs().some((t) => t.props.id === 'engram-tab-star-map' || t.props['data-engram-tab'] === 'star-map'), false, 'no star-map tab node');
  assert.equal(app.pageHook(0).value, 'home');
  assert.equal(tabs()[0].props['aria-selected'], 'true');
  tabs().find((t) => t.props['data-engram-tab'] === 'knowledge-tree').props.onClick();
  tree = app.renderPage(); assert.equal(app.pageHook(0).value, 'knowledge-tree');
  app.pageHook(0).value = 'star-map';
  assert.doesNotThrow(() => { tree = app.renderPage(); });
  const unknown = one(tree, 'data-engram-unknown-view', 'star-map'); assert.ok(unknown, 'stale active falls back to a graceful page');
  assert.ok(textOf(unknown).includes(dict.en['workbench.home']), 'stale title uses the home fallback');
  assert.equal(tabs().length, 6); assert.equal(tabs().filter((t) => t.props['aria-selected'] === 'true').length, 0);
  assert.ok(starEntry(tree), 'entry still renders with a stale active tab');
});

test('VC-STAR-3/M81 console-contained overlay: no host overlay slot; open fetches only star-map, preserves page, renders loading/ready/error/disabled/empty', async () => {
  const app = await boot({ starView: activeStar() });
  const homePayloadRef = app.pageHook(1).value;
  assert.equal(app.star.getStarState().open, false);
  assert.equal(walk(app.renderOverlay()).length, 0, 'closed overlay renders no DOM');
  assert.deepEqual(app.calls.map((c) => c.url), ['engram-api/view?name=home']);
  assert.equal(app.env.regs.some((r) => r.owner === 'shell.overlay'), false, 'engram no longer registers a global shell.overlay');
  assert.equal(app.env.regs.length, 2); assert.deepEqual(app.env.regs.map((r) => r.owner).sort(), ['main', 'sidebar.panellist']);
  const pageRoot = one(app.renderPage(), 'data-engram-client', 'bound');
  assert.equal(pageRoot.children.some((n) => n && n.type && n.type.name === 'EngramStarOverlay'), true, 'the overlay component is owned by EngramPage inside .engram-shell');
  let tree = app.renderPage(); starEntry(tree).props.onClick();
  tree = app.renderPage(); assert.equal(starEntry(tree).props['aria-expanded'], 'true'); assert.equal(starEntry(tree).props['data-engram-star-entry-state'], 'open');
  await app.settle(); tree = app.renderPage(); assert.equal(app.pageHook(0).value, 'home', 'active tab is unchanged'); assert.equal(app.pageHook(1).value, homePayloadRef, 'page payload keeps its reference');
  assert.deepEqual(app.calls.map((c) => c.url), ['engram-api/view?name=home', 'engram-api/view?name=star-map'], 'only the star-map view is requested');
  const ovTree = app.renderOverlay(); const root = one(ovTree, 'data-engram-star-overlay'); assert.ok(root);
  assert.equal(ovTree.some((n) => n.props && n.props.className === 'engram-shell'), false, 'the overlay renders as a child, not as a replacement root');
  assert.equal(root.props.role, 'dialog'); assert.equal(root.props['aria-modal'], 'true'); assert.equal(root.props.id, 'engram-star-overlay');
  assert.equal(root.props['aria-label'], app.env.dicts.get('engram').en['star.overlay.label']); assert.equal(root.props['data-engram-star-phase'], 'opening');
  let releaseGate; const gate = new Promise((resolve) => { releaseGate = resolve; }); const slow = await boot({ starView: activeStar(), gate });
  let slowTree = slow.renderPage(); starEntry(slowTree).props.onClick(); await tick(); await tick();
  let slowOverlay = slow.renderOverlay(); assert.ok(one(slowOverlay, 'data-engram-star-loading'), 'loading notice is rendered');
  releaseGate(); slow.setGate(null); await slow.settle(); slowOverlay = slow.renderOverlay(); assert.equal(one(slowOverlay, 'data-engram-star-loading'), undefined);
  const bad = await boot({ starView: 'error' }); await openOverlay(bad);
  let errorTree = bad.overlayTree; const errorBox = one(errorTree, 'data-engram-star-error'); assert.ok(errorBox); assert.equal(errorBox.props.role, 'alert');
  assert.ok(textOf(errorBox).includes('star view down')); const retry = one(errorTree, 'data-engram-star-retry'); assert.ok(retry);
  const beforeRetry = bad.calls.filter((c) => c.url.includes('name=star-map')).length; bad.setStarView(activeStar());
  retry.props.onClick(); await bad.settle(); errorTree = bad.renderOverlay();
  assert.equal(one(errorTree, 'data-engram-star-error'), undefined, 'retry recovers');
  assert.equal(bad.calls.filter((c) => c.url.includes('name=star-map')).length, beforeRetry + 1); assert.equal(bad.star.getStarState().payload.status, 'ready');
  const disabled = await boot({ starView: starFixture({ enabled: false, reason: 'disabled by feature switch' }) }); await openOverlay(disabled);
  const disabledBox = one(disabled.overlayTree, 'data-engram-star-disabled'); assert.ok(disabledBox); assert.ok(textOf(disabledBox).includes('disabled by feature switch'));
  const goto = one(disabled.overlayTree, 'data-engram-star-open-controls'); assert.ok(goto);
  goto.props.onClick(); assert.equal(disabled.star.getStarState().open, false);
  disabled.tree = disabled.renderPage(); assert.equal(disabled.pageHook(0).value, 'controls', 'open-controls switches the underlying page to controls');
  const empty = await boot({ starView: activeStar({ data: { root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' }, themes: [], nodes: [], edges: [] } }) });
  const emptyOpen = await openOverlay(empty);
  assert.ok(emptyOpen.stageTree.some((n) => n.type && n.type.name === 'EmptyState'), 'empty star map shows the deep-space EmptyState');
  assert.ok(JSON.stringify(emptyOpen.stageTree).includes(app.env.dicts.get('engram').en['star.empty']));
});

test('VC-STAR-4 spread animation: pure reducer/matrix, 240ms opening, immediate-open toggle, rAF cancellation and geometry-matched close toggle', async () => {
  const app0 = await boot({}); const star = app0.star;
  assert.equal(star.starPhaseReduce('closed', 'OPEN'), 'opening'); assert.equal(star.starPhaseReduce('opening', 'OPENED'), 'open');
  assert.equal(star.starPhaseReduce('open', 'CLOSE'), 'closing'); assert.equal(star.starPhaseReduce('closing', 'CLOSED'), 'closed');
  assert.equal(star.starPhaseReduce('opening', 'CLOSE'), 'closed', 'closing during opening skips the closing animation');
  assert.equal(star.starPhaseReduce('opening', 'SETTLE'), 'open'); assert.equal(star.starPhaseReduce('closing', 'SETTLE'), 'closed');
  assert.equal(star.starPhaseReduce('closed', 'OPEN_INSTANT'), 'open'); assert.equal(star.STAR_OPEN_MS, 240); assert.equal(star.STAR_CLOSE_MS, 180);
  const start = star.starSpreadStart({ left: 24, top: 18, width: 36, height: 36 }, { left: 0, top: 0, width: 1280, height: 800 });
  assert.deepEqual({ ...start }, { tx: 24, ty: 18, width: 1280, height: 800 });
  assert.deepEqual({ ...star.starSpreadTransform(start, 0) }, { tx: 24, ty: 18, opacity: 0 });
  assert.deepEqual({ ...star.starSpreadTransform(start, 1) }, { tx: 0, ty: 0, opacity: 1 });
  const half = star.starSpreadTransform(start, 0.5); assert.equal(half.tx, 12); assert.equal(half.ty, 9); assert.equal(half.opacity, 0.5);
  assert.equal('sx' in half || 'sy' in half, false, 'the planner never produces bitmap scales');
  const app = await boot({ clockStart: 5000, starView: activeStar() });
  let tree = app.renderPage(); starEntry(tree).props.onClick(); tree = app.renderPage(); await app.settle();
  let ovTree = app.renderOverlay(); let rootNode = one(ovTree, 'data-engram-star-overlay'); assert.equal(rootNode.props['data-engram-star-phase'], 'opening');
  let stageNode = ovTree.find((n) => n.props && n.props.className === 'engram-star-stage');
  assert.equal(stageNode.props.style.transform, 'translate(24px, 18px)', 't=0 starts at a local-console translation from the entry');
  assert.equal(stageNode.props.style.opacity, '0'); assert.equal(stageNode.props.style.transform.includes('scale'), false);
  const fakeOverlay = makeOverlayElement(); rootNode.props.ref.current = fakeOverlay; const fakeStage = { style: {} }; stageNode.props.ref.current = fakeStage; app.commit();
  app.env.raf.pump(120);
  const expectedMid = star.starSpreadTransform(start, 1 - Math.pow(1 - 0.5, 3));
  const expectedMidCss = 'translate(' + expectedMid.tx + 'px, ' + expectedMid.ty + 'px)';
  assert.equal(fakeStage.style.transform, expectedMidCss, 'half time uses ease-out cubic progress for displacement only');
  assert.equal(fakeStage.style.opacity, String(expectedMid.opacity));
  assert.equal(fakeStage.style.transform.includes('scale'), false, 'opening never stretches the canvas bitmap');
  app.pump(1, 130); assert.equal(app.star.getStarState().phase, 'open', '240ms finish opens the phase');
  assert.equal(fakeStage.style.transform, 'translate(0px, 0px)'); assert.equal(fakeStage.style.opacity, '1');
  ovTree = app.renderOverlay(); rootNode = one(ovTree, 'data-engram-star-overlay'); assert.equal(rootNode.props['data-engram-star-phase'], 'open');
  assert.equal(rootNode.props['data-engram-star-motion'], 'animated'); app.commit();
  const app2 = await boot({ clockStart: 6000, starView: activeStar() });
  tree = app2.renderPage(); starEntry(tree).props.onClick(); tree = app2.renderPage(); await app2.settle();
  assert.equal(app2.star.getStarState().phase, 'opening');
  tree = app2.renderPage(); starEntry(tree).props.onClick();
  assert.equal(app2.star.getStarState().phase, 'open', 'entry click during opening completes to open immediately');
  ovTree = app2.renderOverlay(); assert.equal(one(ovTree, 'data-engram-star-overlay').props['data-engram-star-phase'], 'open');
  const app3 = await boot({ clockStart: 7000, starView: activeStar() });
  tree = app3.renderPage(); starEntry(tree).props.onClick(); tree = app3.renderPage(); await app3.settle();
  ovTree = app3.renderOverlay(); rootNode = one(ovTree, 'data-engram-star-overlay'); rootNode.props.ref.current = makeOverlayElement();
  stageNode = ovTree.find((n) => n.props && n.props.className === 'engram-star-stage'); stageNode.props.ref.current = { style: {} }; app3.commit();
  const pendingFrames = app3.env.raf.size; assert.ok(pendingFrames >= 1, 'opening schedules animation frames');
  app3.mini.unmount('overlay');
  assert.equal(app3.env.raf.size, pendingFrames - 1, 'unmount cancels the pending opening frame');
  assert.ok(app3.env.raf.stats.cancelled >= 1, 'cancelAnimationFrame is called during cleanup');
  const appSkip = await boot({ clockStart: 8000, starView: activeStar(), homeView: homeView({ enterMotion: false }) });
  tree = appSkip.renderPage(); starEntry(tree).props.onClick(); tree = appSkip.renderPage();
  assert.equal(appSkip.star.getStarState().phase, 'open'); assert.equal(appSkip.star.getStarState().motion, 'off');
  ovTree = appSkip.renderOverlay(); rootNode = one(ovTree, 'data-engram-star-overlay'); assert.equal(rootNode.props['data-engram-star-motion'], 'off');
  assert.equal(rootNode.props['data-engram-star-reveal'], 'skipped');
  rootNode.props.ref.current = makeOverlayElement(); stageNode = ovTree.find((n) => n.props && n.props.className === 'engram-star-stage'); stageNode.props.ref.current = { style: {} };
  appSkip.commit(); assert.equal(appSkip.env.raf.size, 0, 'no animation frames are scheduled when motion is off');
  const closeApp = await boot({ starView: activeStar() });
  const opened = await openOverlay(closeApp, { frames: 36 });
  assert.equal(attr(opened.overlayTree, 'data-engram-star-close').length, 0, 'the old entry-overlay close button is removed');
  const closeControls = attr(opened.overlayTree, 'data-engram-star-dismiss'); assert.equal(closeControls.length, 1, 'exactly one explicit close control remains in the HUD'); assert.equal(closeControls[0].type, 'button');
  assert.equal(closeControls[0].props['aria-label'], closeApp.env.dicts.get('engram').en['star.close']); assert.ok(textOf(closeControls[0]).includes(closeApp.env.dicts.get('engram').en['star.close']));
  assert.equal(closeControls[0].props.style, undefined, 'close control no longer tracks global entry geometry');
});

test('VC-STAR-5 closing returns to the original page: ESC capture, 180ms unload, state/scroll/focus restore, inert toggle, opening ESC immediate', async () => {
  const app = await boot({ scrollTop: 200, starView: activeStar() });
  const homePayloadRef = app.pageHook(1).value;
  app.pageHook(3).value = 'alice'; app.pageHook(5).value = 'auto-1'; app.pageHook(7).value = { tab: 'controls', switchId: 'memory.pack' }; app.pageHook(6).value = { kind: 'tab', id: 'inbox' };
  let tree = app.renderPage(); assert.equal(app.fakeScroll.scrollTop, 200);
  await openOverlay(app);
  assert.equal(app.fakeScroll.scrollTop, 0, 'entering the overlay pins the underlying scroller to the top');
  assert.equal(app.star.getStarState().scrollTop, 200, 'the original scroll position is saved');
  tree = app.renderPage(); let root = one(tree, 'data-engram-client', 'bound');
  assert.equal(root.props.inert, undefined, 'the shell root is never inert: its overlay child must stay interactive');
  assert.equal(root.props['aria-hidden'], undefined);
  const topInert = tree.find((n) => n.props && n.props.className === 'engram-topline');
  const bodyInert = tree.find((n) => n.props && n.props.className === 'engram-body');
  assert.equal(topInert.props.inert, 'inert'); assert.equal(topInert.props['aria-hidden'], 'true');
  assert.equal(bodyInert.props.inert, 'inert'); assert.equal(bodyInert.props['aria-hidden'], 'true');
  const overlayInPage = tree.find((n) => n.props && n.props['data-engram-star-overlay'] !== undefined);
  assert.equal(overlayInPage, undefined, 'the host is a nested component; only executing it yields the interactive dialog DOM');
  assert.equal(app.pageHook(0).value, 'home'); assert.equal(app.pageHook(1).value, homePayloadRef);
  assert.equal(app.pageHook(3).value, 'alice'); assert.equal(app.pageHook(5).value, 'auto-1'); assert.deepEqual(plain(app.pageHook(7).value), { tab: 'controls', switchId: 'memory.pack' }); assert.deepEqual(plain(app.pageHook(6).value), { kind: 'tab', id: 'inbox' });
  let prevented = 0; let stopped = 0;
  app.document.fire('keydown', { key: 'Escape', preventDefault() { prevented += 1; }, stopPropagation() { stopped += 1; } });
  assert.equal(prevented, 1); assert.equal(stopped, 1); assert.equal(app.star.getStarState().phase, 'closing');
  let ovTree = app.renderOverlay(); assert.equal(one(ovTree, 'data-engram-star-overlay').props['data-engram-star-phase'], 'closing'); app.commit();
  app.pump(6, 16); assert.equal(app.star.getStarState().open, true, 'still closing before 180ms'); assert.equal(app.star.getStarState().phase, 'closing');
  app.pump(8, 16); assert.equal(app.star.getStarState().open, false, 'closing finishes after 180ms'); assert.equal(app.star.getStarState().phase, 'closed');
  assert.equal(app.fakeScroll.scrollTop, 200, 'scroll position restored'); assert.equal(app.fakeEntry.focused, 0, 'focus waits until the background inert is removed');
  assert.equal(walk(app.renderOverlay()).length, 0, 'overlay unmounts after closing');
  tree = app.renderPage(); root = one(tree, 'data-engram-client', 'bound'); assert.equal(root.props.inert, undefined); assert.equal(root.props['aria-hidden'], undefined);
  assert.equal(tree.find((n) => n.props && n.props.className === 'engram-topline').props.inert, undefined);
  assert.equal(tree.find((n) => n.props && n.props.className === 'engram-body').props.inert, undefined);
  app.commit(); assert.equal(app.fakeEntry.focused, 1, 'focus returns to the entry after the background inert is removed');
  assert.equal(app.pageHook(0).value, 'home'); assert.equal(app.pageHook(1).value, homePayloadRef);
  assert.equal(app.fakeScroll.scrollTop, 200);
  const app2 = await boot({ scrollTop: 90, starView: activeStar() }); const opened2 = await openOverlay(app2);
  const closeButton = one(opened2.overlayTree, 'data-engram-star-dismiss'); closeButton.props.onClick();
  assert.equal(app2.star.getStarState().phase, 'closing'); app2.renderOverlay(); app2.commit(); app2.pump(14, 16);
  assert.equal(app2.star.getStarState().open, false); assert.equal(app2.fakeScroll.scrollTop, 90); app2.renderPage(); app2.commit(); assert.equal(app2.fakeEntry.focused, 1);
  const app3 = await boot({ scrollTop: 55, starView: activeStar() });
  tree = app3.renderPage(); starEntry(tree).props.onClick(); tree = app3.renderPage(); app3.commit(); await app3.settle();
  assert.equal(app3.star.getStarState().phase, 'opening'); assert.equal(app3.env.raf.size, 0);
  app3.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(app3.star.getStarState().phase, 'closed'); assert.equal(app3.star.getStarState().open, false);
  assert.equal(app3.fakeScroll.scrollTop, 55); app3.renderPage(); app3.commit(); assert.equal(app3.fakeEntry.focused, 1); assert.equal(app3.env.raf.size, 0, 'no closing animation frames');
});

test('VC-STAR-5/P1-1 inert-aware focus: closing never focuses inside the inert page root; focus lands on the entry exactly once after inert is removed', async () => {
  const makeProbe = (app) => {
    const probe = { inert: false, ignored: 0, effective: 0 };
    app.fakeEntry.focus = () => { if (probe.inert) probe.ignored += 1; else probe.effective += 1; };
    probe.sync = (tree) => {
      const root = one(tree, 'data-engram-client', 'bound');
      assert.equal(root.props.inert, undefined, 'the root itself is never inert');
      const top = tree.find((n) => n.props && n.props.className === 'engram-topline');
      const body = tree.find((n) => n.props && n.props.className === 'engram-body');
      probe.inert = top.props.inert === 'inert' || body.props.inert === 'inert';
      return probe.inert;
    };
    return probe;
  };
  const animated = await boot({ scrollTop: 120, starView: activeStar() }); const p1 = makeProbe(animated);
  let tree = animated.renderPage(); p1.sync(tree);
  await openOverlay(animated, { frames: 36 });
  tree = animated.renderPage(); assert.equal(p1.sync(tree), true, 'background content is inert while open');
  animated.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  animated.renderOverlay(); animated.commit(); animated.pump(14, 16);
  assert.equal(animated.star.getStarState().open, false);
  assert.equal(p1.effective, 0, 'no focus lands before inert is removed'); assert.equal(p1.ignored, 0, 'no focus is even attempted against an inert subtree');
  tree = animated.renderPage(); assert.equal(p1.sync(tree), false, 'inert is removed with the closed re-render');
  animated.commit();
  assert.equal(p1.effective, 1, 'focus lands on the entry after inert removal'); assert.equal(p1.ignored, 0);
  animated.commit(); tree = animated.renderPage(); animated.commit();
  assert.equal(p1.effective, 1, 'focus lands exactly once across later re-renders');
  const viaButton = await boot({ scrollTop: 90, starView: activeStar() }); const p2 = makeProbe(viaButton);
  await openOverlay(viaButton, { frames: 36 });
  let tree2 = viaButton.renderPage(); p2.sync(tree2);
  one(viaButton.renderOverlay(), 'data-engram-star-dismiss').props.onClick();
  viaButton.renderOverlay(); viaButton.commit(); viaButton.pump(14, 16);
  assert.equal(viaButton.star.getStarState().open, false); assert.equal(p2.effective, 0); assert.equal(p2.ignored, 0);
  tree2 = viaButton.renderPage(); assert.equal(p2.sync(tree2), false); viaButton.commit();
  assert.equal(p2.effective, 1); assert.equal(p2.ignored, 0);
  const media = { matches: true, addEventListener() {}, removeEventListener() {} };
  const reduced = await boot({ scrollTop: 30, starView: activeStar(), matchMedia: () => media }); const p3 = makeProbe(reduced);
  await openOverlay(reduced, { frames: 4 });
  let tree3 = reduced.renderPage(); assert.equal(p3.sync(tree3), true);
  reduced.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  reduced.renderOverlay(); reduced.commit();
  assert.equal(reduced.star.getStarState().open, false); assert.equal(p3.effective, 0); assert.equal(p3.ignored, 0);
  tree3 = reduced.renderPage(); assert.equal(p3.sync(tree3), false); reduced.commit();
  assert.equal(p3.effective, 1); assert.equal(p3.ignored, 0);
  const opening = await boot({ scrollTop: 55, starView: activeStar() }); const p4 = makeProbe(opening);
  tree = opening.renderPage(); p4.sync(tree);
  starEntry(tree).props.onClick(); tree = opening.renderPage(); opening.commit(); await opening.settle();
  assert.equal(p4.sync(tree), true);
  opening.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(opening.star.getStarState().open, false); assert.equal(p4.effective, 0); assert.equal(p4.ignored, 0);
  tree = opening.renderPage(); assert.equal(p4.sync(tree), false); opening.commit();
  assert.equal(p4.effective, 1); assert.equal(p4.ignored, 0);
});

test('VC-STAR-6 full-viewport canvas: rect/dpr sizing, resize refit or ratio preserve, no page scroll, passive:false wheel, cleanup', async () => {
  const app = await boot({ starView: activeStar({ nodeCount: 80, themeCount: 10 }), dpr: 3 });
  const opened = await openOverlay(app, { canvasRect: { left: 0, top: 0, width: 1440, height: 900 }, consoleRect: { left: 0, top: 0, width: 1440, height: 900 } });
  const surface = opened.surface; const cam = app.star.getStarCamera();
  assert.equal(surface.canvas.width, 2880, 'canvas backing width follows the viewport at dpr cap 2'); assert.equal(surface.canvas.height, 1800);
  assert.ok(surface.state.transforms.some((t) => t[0] === 2 && t[3] === 2), 'dpr transform applied (capped at 2, not 3)');
  assert.deepEqual(plain(surface.state.listenerOptions.wheel), { passive: false }, 'wheel listener is non-passive');
  assert.equal(surface.state.listenerOptions.touchstart.passive, false);
  const css = app.tree.find((n) => n.type === 'style').children.join('');
  assert.ok(css.includes('.engram-star-overlay { position: absolute; inset: 0; overflow: hidden;'), 'overlay root CSS');
  assert.ok(css.includes('.engram-star-stage { position: absolute; inset: 0; overflow: hidden;'), 'stage CSS');
  assert.ok(css.includes('.engram-star-canvas-wrap { position: absolute; inset: 0; overflow: hidden; }'), 'canvas wrap CSS');
  assert.ok(css.includes('.engram-star-overlay .engram-star-canvas-wrap canvas { display: block; width: 100%; height: 100%; touch-action: none; user-select: none; }'), 'canvas is full-bleed with no touch scrolling');
  assert.ok(app.renderOverlay().some((n) => n.type === 'style' && n.children.join('').includes('.engram-star-overlay {')), 'overlay carries the stylesheet');
  assert.equal(app.tree.some((n) => n.props && n.props['data-engram-star-map'] !== undefined), false, 'canvas is not inside the page tree or its scroller');
  assert.equal(walk(one(app.tree, 'data-engram-scroll')).some((n) => n.props && n.props['data-engram-star-overlay'] !== undefined), false);
  assert.equal(one(opened.overlayTree, 'data-engram-scroll'), undefined, 'overlay has no inner page scroller');
  assert.equal(app.fakeScroll.scrollTop, 0, 'underlying scroller stays at top while open');
  const beforeFit = cam.defaultDist; surface.setRect({ width: 1000, height: 700 });
  app.window.fire('resize', {});
  assert.equal(surface.canvas.width, 2000); assert.equal(surface.canvas.height, 1400);
  assert.notEqual(cam.defaultDist, beforeFit, 'resize recomputes the fit when the user has not zoomed');
  assert.equal(cam.dist, cam.defaultDist); assert.equal(cam.panX, 0);
  app.pump(1); assert.equal(app.fakeScroll.scrollTop, 0);
  surface.dispatch('wheel', { deltaY: 200, clientX: 500, clientY: 350, preventDefault() {} });
  app.pump(30); const zoomed = { dist: cam.dist, target: cam.targetDist, panX: cam.panX, panY: cam.panY };
  assert.ok(zoomed.dist > 520);
  surface.setRect({ width: 1200, height: 840 }); app.window.fire('resize', {});
  assert.ok(Math.abs(cam.dist - Math.max(520, Math.min(3200, zoomed.dist / 1.2))) < 1, 'manual zoom scales with the new viewport');
  const listenerCountBefore = app.window.listenerCount('resize'); assert.ok(listenerCountBefore >= 1);
  app.mini.unmount('stage');
  assert.equal(app.window.listenerCount('resize'), listenerCountBefore - 1, 'renderer removes its resize listener');
  app.mini.unmount('overlay'); assert.equal(app.env.raf.size, 0, 'no animation frames survive unmount');
  assert.ok(app.env.raf.stats.cancelled >= 1);
});

test('VC-STAR-7 wheel zoom: normalized delta, clamped target, pointer anchor held across damped frames, HUD/keyboard zoom and reset', async () => {
  const app0 = await boot({}); const star = app0.star;
  assert.equal(star.normalizeStarWheelDelta({ deltaY: -100 }), -100); assert.equal(star.normalizeStarWheelDelta({ deltaY: -100, deltaMode: 1 }), -480);
  assert.equal(star.normalizeStarWheelDelta({ deltaY: 2, deltaMode: 2 }), 480); assert.ok(star.starWheelFactor(-100) < 1 && star.starWheelFactor(-100) > 0); assert.ok(star.starWheelFactor(100) > 1);
  const inv = star.applyStarZoomAnchor(10, -20, 120, -80, 0.8);
  assert.ok(Math.abs((120 + 10) / 0.8 - inv.panX - 120) < 1e-9, 'anchored point keeps its screen x');
  assert.ok(Math.abs((-80 - 20) / 0.8 - inv.panY - (-80)) < 1e-9, 'anchored point keeps its screen y');
  const app = await boot({ starView: activeStar() }); const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const cam = app.star.getStarCamera();
  const D = cam.defaultDist; const W = 1280; const H = 800;
  let prevented = false; surface.dispatch('wheel', { deltaY: -100, clientX: 900, clientY: 300, deltaMode: 0, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); assert.equal(cam.zoomAnchor.dx, 900 - W / 2); assert.equal(cam.zoomAnchor.dy, 300 - H / 2);
  assert.ok(cam.targetDist < D); assert.ok(cam.targetDist >= star.STAR_ZOOM_MIN); assert.equal(cam.dist, D, 'zoom target is applied through damping, not instantly');
  const dx = 260; const dy = -100; let damped = false;
  for (let i = 0; i < 12; i += 1) {
    const prevDist = cam.dist; const prevPanX = cam.panX; const prevPanY = cam.panY; app.pump(1);
    const ratio = cam.dist / prevDist; if (ratio < 1 - 1e-9) damped = true;
    if (Math.abs(ratio - 1) > 1e-9) {
      assert.ok(Math.abs((dx + prevPanX) / ratio - cam.panX - dx) < 1e-5, 'anchor x invariant under damped zoom frame ' + i);
      assert.ok(Math.abs((dy + prevPanY) / ratio - cam.panY - dy) < 1e-5, 'anchor y invariant under damped zoom frame ' + i);
    }
  }
  assert.ok(damped, 'dist changes progressively across frames');
  app.pump(40); assert.ok(Math.abs(cam.dist - cam.targetDist) <= 0.5 + 1e-9, 'damping converges on the target');
  for (let i = 0; i < 30; i += 1) surface.dispatch('wheel', { deltaY: -480, clientX: 640, clientY: 400, preventDefault() {} });
  assert.equal(cam.targetDist, star.STAR_ZOOM_MIN);
  for (let i = 0; i < 60; i += 1) surface.dispatch('wheel', { deltaY: 480, clientX: 640, clientY: 400, preventDefault() {} });
  assert.equal(cam.targetDist, star.STAR_ZOOM_MAX);
  const beforePinch = cam.targetDist; surface.dispatch('wheel', { deltaY: -40, ctrlKey: true, clientX: 640, clientY: 400, preventDefault() {} });
  assert.ok(cam.targetDist < beforePinch, 'ctrlKey wheel pinch zooms');
  let ovTree = app.renderOverlay(); const resetBtn = () => one(ovTree, 'data-engram-star-zoom', 'reset');
  resetBtn().props.onClick(); assert.equal(cam.dist, cam.defaultDist); assert.equal(cam.panX, 0); assert.equal(cam.panY, 0); assert.equal(app.star.getStarState().zoomPercent, 100);
  one(ovTree, 'data-engram-star-zoom', 'in').props.onClick(); assert.ok(Math.abs(cam.targetDist - Math.max(star.STAR_ZOOM_MIN, cam.defaultDist * 0.92)) < 0.01);
  app.pump(40); ovTree = app.renderOverlay(); assert.ok(parseInt(resetBtn().children.join(''), 10) > 100, 'HUD zoom percent updates after damping');
  one(ovTree, 'data-engram-star-zoom', 'out').props.onClick(); assert.ok(cam.targetDist > 520);
  const canvasNode = app.canvasNode; let kp = 0;
  canvasNode.props.onKeyDown({ key: '+', preventDefault() { kp += 1; } }); assert.equal(kp, 1); assert.ok(cam.targetDist < cam.defaultDist);
  canvasNode.props.onKeyDown({ key: '0', preventDefault() {} }); assert.equal(cam.dist, cam.defaultDist); assert.equal(cam.panX, 0); assert.equal(cam.yaw, -0.42); assert.equal(cam.pitch, 0.26);
});

test('VC-STAR-8 left-drag pans both axes, right-drag rotates (contextmenu blocked, pitch clamped, macOS Control+click equivalent), Shift+drag no longer rotates, layers pan/rotate/pinch work', async () => {
  const app = await boot({ starView: activeStar() }); const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const cam = app.star.getStarCamera(); const star = app.star;
  const dict = app.env.dicts.get('engram');
  // the interaction copy now matches the gestures in both locales, and the HUD renders that copy
  assert.equal(dict.en['star.interactionHint'], 'Left-drag to pan, right-drag to rotate, scroll to zoom, double-click a node to focus, double-click empty space to reset, F focuses the selection and 0 resets the view. Arrow keys step through the visible units.');
  assert.equal(dict.zh['star.interactionHint'], '左键拖动平移，右键拖动旋转，滚轮缩放，双击节点聚焦，双击空白处复位，F 聚焦当前选中，0 重置视角；方向键逐个浏览可见单元。');
  assert.equal(dict.en['star.interactionHint'].includes('Shift'), false, 'no stale Shift+drag hint');
  assert.equal(dict.zh['star.interactionHint'].includes('Shift'), false, 'no stale Shift+drag hint (zh)');
  assert.ok(dict.en['star.description'].includes('Left-drag to pan, right-drag to rotate') && dict.zh['star.description'].includes('左键拖动平移，右键拖动旋转'), 'the overlay description follows the same contract');
  const hintNode = opened.overlayTree.find((n) => n.props && n.props.className === 'engram-star-hint');
  assert.ok(hintNode, 'HUD shows the interaction hint');
  assert.equal(textOf(hintNode), dict.en['star.interactionHint']);
  // pure gesture classifier: right button and macOS Control+click rotate; Shift is not a rotation modifier anymore
  assert.equal(star.isStarRotatePointer({ button: 2 }), true);
  assert.equal(star.isStarRotatePointer({ button: 0, ctrlKey: true }), true, 'macOS Control+click is equivalent to right-click');
  assert.equal(star.isStarRotatePointer({ button: 2, ctrlKey: true }), true);
  assert.equal(star.isStarRotatePointer({ button: 0 }), false);
  assert.equal(star.isStarRotatePointer({ button: 0, shiftKey: true }), false, 'Shift+left is not a rotation gesture');
  assert.equal(star.isStarRotatePointer({ button: 1 }), false);
  assert.equal(star.isStarRotatePointer(null), false);
  // the canvas blocks the browser context menu in the orbit renderer
  assert.equal(typeof surface.state.listeners.contextmenu?.[0], 'function');
  let menuPrevented = 0; surface.dispatch('contextmenu', { preventDefault() { menuPrevented += 1; } });
  assert.equal(menuPrevented, 1, 'orbit canvas intercepts contextmenu');
  assert.equal(surface.canvas.style.cursor, 'grab');
  pointerDown(surface, 600, 400); assert.equal(surface.canvas.style.cursor, 'grabbing');
  pointerMove(app, 640, 420);
  assert.equal(cam.panX, -40); assert.equal(cam.panY, -20); assert.equal(cam.yaw, -0.42); assert.equal(cam.pitch, 0.26, 'plain left drag pans both axes and does not rotate');
  assert.equal(app.star.getStarState().selectedId, null);
  pointerUp(app, 640, 420); assert.equal(app.star.getStarState().selectedId, null, 'drag release does not click-select');
  assert.equal(app.star.getStarState().hover, null); assert.equal(surface.canvas.style.cursor, 'grab');
  const spot = findNodeSpot(app); assert.ok(spot, 'hovering a projected node publishes its id'); assert.equal(surface.canvas.style.cursor, 'pointer');
  pointerDown(surface, spot.x, spot.y); pointerMove(app, spot.x + 2, spot.y + 1); pointerUp(app, spot.x + 2, spot.y + 1);
  assert.equal(app.star.getStarState().selectedId, spot.id, 'sub-threshold movement is still a click');
  clickAt(app, 6, 6); assert.equal(app.star.getStarState().selectedId, null, 'clicking empty space clears the selection');
  // right-drag rotates the star map itself: yaw/pitch with sensitivity 0.006, pan untouched, no click-select on release
  const before = { yaw: cam.yaw, pitch: cam.pitch, panX: cam.panX, panY: cam.panY };
  pointerDown(surface, 300, 300, { button: 2, pointerId: 9 });
  assert.equal(surface.capture.set.includes(9), true, 'right-drag captures the pointer');
  pointerMove(app, 350, 310, { button: 2, pointerId: 9 });
  assert.ok(Math.abs(cam.yaw - (before.yaw + 50 * 0.006)) < 1e-9, 'right-drag yaw uses sensitivity 0.006');
  assert.ok(Math.abs(cam.pitch - (before.pitch + 10 * 0.006)) < 1e-9, 'right-drag pitch uses sensitivity 0.006');
  assert.equal(cam.panX, before.panX); assert.equal(cam.panY, before.panY, 'right-drag never pans');
  pointerUp(app, 2500, 2500, { button: 2, pointerId: 9 });
  assert.equal(surface.capture.release.includes(9), true, 'pointer capture is released even when the pointer ends outside the canvas');
  assert.equal(app.star.getStarState().selectedId, null, 'a right-drag never click-selects');
  // pitch is clamped to [-1.35, 1.35]
  pointerDown(surface, 300, 300, { button: 2 }); pointerMove(app, 300, 1300, { button: 2 }); pointerUp(app, 300, 1300, { button: 2 });
  assert.equal(cam.pitch, 1.35, 'right-drag pitch clamps at +1.35'); assert.equal(cam.yaw, before.yaw + 50 * 0.006, 'vertical right-drag leaves yaw alone');
  pointerDown(surface, 300, 300, { button: 2 }); pointerMove(app, 300, -700, { button: 2 }); pointerUp(app, 300, -700, { button: 2 });
  assert.equal(cam.pitch, -1.35, 'right-drag pitch clamps at -1.35');
  // a plain right-click (no drag) neither selects nor focuses
  pointerDown(surface, 5, 5, { button: 2 }); pointerUp(app, 5, 5, { button: 2 });
  assert.equal(app.star.getStarState().selectedId, null, 'right-click without movement does not select');
  assert.equal(app.star.getStarState().focusSeq, 0, 'right-click without movement does not focus');
  // macOS Control+click drag behaves exactly like right-drag
  const ctrlBefore = { yaw: cam.yaw, pitch: cam.pitch, panX: cam.panX, panY: cam.panY };
  pointerDown(surface, 300, 300, { button: 0, ctrlKey: true }); pointerMove(app, 320, 305, { button: 0, ctrlKey: true }); pointerUp(app, 320, 305, { button: 0, ctrlKey: true });
  assert.ok(Math.abs(cam.yaw - (ctrlBefore.yaw + 20 * 0.006)) < 1e-9, 'Control+click drag rotates yaw');
  assert.ok(Math.abs(cam.pitch - (-1.35 + 5 * 0.006)) < 1e-9, 'Control+click drag rotates pitch');
  assert.equal(cam.panX, ctrlBefore.panX); assert.equal(cam.panY, ctrlBefore.panY, 'Control+click drag never pans');
  // Shift+left-drag rotation is deleted: Shift is just a plain pan modifier now
  const shiftBefore = { yaw: cam.yaw, pitch: cam.pitch, panX: cam.panX, panY: cam.panY };
  pointerDown(surface, 300, 300, { shiftKey: true }); pointerMove(app, 350, 310, { shiftKey: true }); pointerUp(app, 350, 310, { shiftKey: true });
  assert.equal(cam.yaw, shiftBefore.yaw, 'Shift+left-drag no longer rotates yaw');
  assert.equal(cam.pitch, shiftBefore.pitch, 'Shift+left-drag no longer rotates pitch');
  assert.equal(cam.panX, shiftBefore.panX - 50, 'Shift+left-drag pans on x'); assert.equal(cam.panY, shiftBefore.panY - 10, 'Shift+left-drag pans on y');
  app.star.getStarStore().setLayout('layers'); let ovTree = app.renderOverlay(); app.commit();
  let stageTree = app.renderStage(ovTree); const layerCanvas = canvasOf(stageTree); assert.equal(layerCanvas.props['data-engram-star-renderer'], 'star-sea-layers');
  const surface2 = fakeCanvas(); layerCanvas.props.ref.current = surface2.canvas; app.commit(); app.pump(30, 16);
  app.surface = surface2; const panBefore = { panX: cam.panX, panY: cam.panY, yaw: cam.yaw, pitch: cam.pitch };
  pointerDown(surface2, 600, 400); pointerMove(app, 650, 410); pointerUp(app, 650, 410);
  assert.equal(cam.panX, panBefore.panX - 50); assert.equal(cam.panY, panBefore.panY - 10); assert.equal(cam.yaw, panBefore.yaw, 'layers left-drag pans');
  assert.equal(cam.pitch, panBefore.pitch, 'layers left-drag does not rotate');
  // layers: Shift+left-drag is also a plain pan now
  const shiftLayer = { yaw: cam.yaw, pitch: cam.pitch, panX: cam.panX, panY: cam.panY };
  pointerDown(surface2, 300, 300, { shiftKey: true }); pointerMove(app, 310, 305, { shiftKey: true }); pointerUp(app, 310, 305, { shiftKey: true });
  assert.equal(cam.yaw, shiftLayer.yaw); assert.equal(cam.pitch, shiftLayer.pitch, 'layers Shift+left-drag no longer rotates');
  assert.equal(cam.panX, shiftLayer.panX - 10); assert.equal(cam.panY, shiftLayer.panY - 5, 'layers Shift+left-drag pans');
  // layers: right-drag rotates yaw/pitch, keeps pan, blocks the context menu; Control+click is equivalent
  assert.equal(typeof surface2.state.listeners.contextmenu?.[0], 'function');
  let layerMenu = 0; surface2.dispatch('contextmenu', { preventDefault() { layerMenu += 1; } });
  assert.equal(layerMenu, 1, 'layers canvas intercepts contextmenu');
  const rotBefore = { yaw: cam.yaw, pitch: cam.pitch, panX: cam.panX, panY: cam.panY };
  pointerDown(surface2, 300, 300, { button: 2, pointerId: 11 }); pointerMove(app, 320, 305, { button: 2, pointerId: 11 }); pointerUp(app, 320, 305, { button: 2, pointerId: 11 });
  assert.ok(Math.abs(cam.yaw - (rotBefore.yaw + 20 * 0.006)) < 1e-9, 'layers right-drag rotates yaw');
  assert.ok(Math.abs(cam.pitch - (rotBefore.pitch + 5 * 0.006)) < 1e-9, 'layers right-drag rotates pitch');
  assert.equal(cam.panX, rotBefore.panX); assert.equal(cam.panY, rotBefore.panY, 'layers right-drag never pans');
  assert.equal(surface2.capture.set.includes(11), true, 'layers right-drag captures the pointer');
  pointerDown(surface2, 300, 300, { button: 0, ctrlKey: true }); pointerMove(app, 320, 305, { button: 0, ctrlKey: true }); pointerUp(app, 320, 305, { button: 0, ctrlKey: true });
  assert.ok(Math.abs(cam.yaw - (rotBefore.yaw + 40 * 0.006)) < 1e-9, 'layers Control+click drag rotates like right-drag');
  pointerDown(surface2, 300, 300, { button: 0, ctrlKey: true }); pointerMove(app, 300, 900, { button: 0, ctrlKey: true }); pointerUp(app, 300, 900, { button: 0, ctrlKey: true });
  assert.equal(cam.pitch, 1.35, 'layers right-drag pitch clamps at +1.35');
  let pinchPrevented = 0; const touch = (touches) => ({ touches, preventDefault() { pinchPrevented += 1; } });
  surface2.dispatch('touchstart', touch([{ clientX: 100, clientY: 100 }, { clientX: 200, clientY: 100 }]));
  const pinchTargetBefore = cam.targetDist;
  surface2.dispatch('touchmove', touch([{ clientX: 120, clientY: 100 }, { clientX: 180, clientY: 100 }]));
  assert.ok(cam.targetDist > pinchTargetBefore, 'pinch out increases the target distance'); assert.ok(pinchPrevented >= 2);
  surface2.dispatch('touchend', { touches: [] });
});

test('M81-STAR-5 camera auto-refit under spin: angle drift re-fits the camera so no node rotates out of view, rotation ignores ui.star-map.motion off, and a manual zoom keeps its ratio', async () => {
  const W = 1280; const H = 800;
  const view = activeStar({ nodeCount: 30, themeCount: 4, switches: { motion: true } });
  const app = await boot({ starView: view }); await openOverlay(app, { frames: 0, pump: false });
  const cam = app.star.getStarCamera(); const star = app.star; const store = star.getStarStore();
  assert.equal(star.getStarState().flags.motion, true, 'fixture runs the idle auto-spin');
  app.pump(60, 16);
  // every painted entry is the renderer's own projected state; the draw pass culls at canvas bounds + 60px.
  const painted = () => {
    const list = [];
    const entries = store.render && store.render.nodes ? store.render.nodes : new Map();
    for (const entry of entries.values()) {
      const node = entry.node;
      if (node.kind === 'experience' && entry.visible === false) continue;
      if (entry.alpha <= 0.01 || entry.aggregated) continue;
      if (entry.revealAlpha === undefined || entry.revealAlpha <= 0.001) continue;
      list.push(entry);
    }
    return list;
  };
  const culled = () => painted().filter((entry) => entry.screenX < -60 || entry.screenX > W + 60 || entry.screenY < -60 || entry.screenY > H + 60).map((entry) => [entry.node.id || entry.node.kind, Math.round(entry.screenX), Math.round(entry.screenY)]);
  const offCanvas = () => painted().filter((entry) => entry.screenX < 0 || entry.screenX > W || entry.screenY < 0 || entry.screenY > H).map((entry) => [entry.node.id || entry.node.kind, Math.round(entry.screenX), Math.round(entry.screenY)]);
  assert.ok(painted().length > 10, 'entering the star map paints the root, themes and expanded atoms');
  assert.deepEqual(culled(), [], 'the first painted frame keeps every node inside the cull window');
  assert.deepEqual(offCanvas(), [], 'and inside the viewport');
  // Spin the rendered angle through a full turn in 5° steps: each step is exactly the drift the idle auto-rotation produces.
  const initialDefault = cam.defaultDist; let lastDefault = cam.defaultDist; let refits = 0; const worst = { x: 0, y: 0 };
  for (let step = 0; step < 72; step += 1) {
    cam.yaw += Math.PI / 36; app.pump(1, 16);
    assert.deepEqual(culled(), [], 'no node rotates out of view at step ' + step);
    assert.deepEqual(offCanvas(), [], 'no node leaves the viewport at step ' + step);
    for (const entry of painted()) { worst.x = Math.max(worst.x, Math.abs(entry.screenX - W / 2)); worst.y = Math.max(worst.y, Math.abs(entry.screenY - H / 2)); }
    if (cam.defaultDist > lastDefault + 0.5) { refits += 1; lastDefault = cam.defaultDist; }
  }
  assert.ok(refits >= 1, 'out-of-fit angles trigger automatic re-framing (' + refits + ' refits)');
  assert.ok(cam.defaultDist > initialDefault, 'the fit distance grew to cover the widest swept angle (' + initialDefault.toFixed(1) + ' -> ' + cam.defaultDist.toFixed(1) + ')');
  assert.ok(worst.x < W / 2 && worst.y < H / 2, 'even the widest painted offset stays on the canvas: ' + JSON.stringify(worst));
  assert.equal(star.starZoomPercent(cam.defaultDist, cam.dist), 100, 'without manual zoom the HUD stays at the 100% fit');
  assert.ok(Math.abs(cam.dist - cam.defaultDist) < 1e-6, 'without manual zoom the camera distance follows the refit');
  // A refit also happens without any pointer event when the idle spin moves the angle (single large drift step).
  const beforeDrift = cam.defaultDist; cam.yaw += 0.35; app.pump(1, 16);
  assert.ok(cam.defaultDist >= beforeDrift, 'the frame loop re-fits after angle drift on its own');
  assert.deepEqual(culled(), [], 'still nothing is culled after the drift step');
  // ui.star-map.motion off: no auto-spin, but the manual right-drag rotation still works.
  const still = await boot({ starView: activeStar({ nodeCount: 12, themeCount: 3 }) });
  const stillOpen = await openOverlay(still, { frames: 36 });
  const sCam = still.star.getStarCamera();
  assert.equal(still.star.getStarState().flags.motion, false);
  const stillYaw = sCam.yaw; still.pump(30, 16);
  assert.equal(sCam.yaw, stillYaw, 'motion off: the camera does not auto-spin');
  pointerDown(stillOpen.surface, 400, 300, { button: 2 }); pointerMove(still, 440, 320, { button: 2 }); pointerUp(still, 440, 320, { button: 2 });
  assert.ok(Math.abs(sCam.yaw - (stillYaw + 40 * 0.006)) < 1e-9, 'motion off: right-drag rotation is not gated by the motion switch');
  assert.ok(Math.abs(sCam.pitch - (0.26 + 20 * 0.006)) < 1e-9, 'motion off: right-drag pitch is not gated by the motion switch');
  // ui.star-map.motion on: the idle spin advances the angle and right-drag still adds rotation on top of it.
  const moving = await boot({ starView: activeStar({ nodeCount: 12, themeCount: 3, switches: { motion: true } }) });
  const movingOpen = await openOverlay(moving, { frames: 36 });
  const mCam = moving.star.getStarCamera();
  const spinYaw = mCam.yaw; moving.pump(10, 16);
  assert.ok(mCam.yaw > spinYaw, 'motion on: the idle camera auto-orbits');
  const dragYaw = mCam.yaw; const dragPitch = mCam.pitch;
  pointerDown(movingOpen.surface, 400, 300, { button: 2 }); pointerMove(moving, 450, 320, { button: 2 });
  assert.ok(Math.abs(mCam.yaw - (dragYaw + 50 * 0.006)) < 1e-9, 'motion on: right-drag rotation still applies');
  assert.ok(Math.abs(mCam.pitch - (dragPitch + 20 * 0.006)) < 1e-9, 'motion on: right-drag pitch still applies');
  pointerUp(moving, 450, 320, { button: 2 });
  // Manual zoom survives an angle refit: the fit factor scales dist and defaultDist together.
  const zoomed = await boot({ starView: activeStar({ nodeCount: 40, themeCount: 8, switches: { motion: true } }) });
  const zoomedOpen = await openOverlay(zoomed, { frames: 20 });
  const zCam = zoomed.star.getStarCamera();
  zoomedOpen.surface.dispatch('wheel', { deltaY: 120, clientX: W / 2, clientY: H / 2, preventDefault() {} });
  zoomed.pump(40, 16);
  const pctBefore = zoomed.star.getStarState().zoomPercent; const zDistBefore = zCam.dist; const zDefBefore = zCam.defaultDist;
  assert.ok(pctBefore < 100, 'wheel-out zoomed the view relative to the fit: ' + pctBefore);
  let grew = false;
  for (let step = 0; step < 72 && !grew; step += 1) { zCam.yaw += Math.PI / 36; zoomed.pump(1, 16); if (zCam.defaultDist > zDefBefore + 0.5) grew = true; }
  assert.equal(grew, true, 'the sweep forced at least one refit');
  assert.equal(zoomed.star.getStarState().zoomPercent, pctBefore, 'the user zoom ratio survives an angle refit');
  assert.ok(zCam.dist > zDistBefore, 'the camera distance scales with the fit so the framing stays consistent');
});

test('VC-STAR-9 double-click focuses a node, empty double-click resets, drag-then-click does not focus, keyboard F/0, aggregate expand', async () => {
  const app = await boot({ starView: activeStar() }); const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const cam = app.star.getStarCamera();
  let spot = findNodeSpot(app); assert.ok(spot, 'a node spot is available'); const state0 = app.star.getStarState(); const focusSeq0 = state0.focusSeq;
  clickAt(app, spot.x, spot.y); const selected = app.star.getStarState().selectedId; assert.ok(selected);
  assert.equal(app.star.getStarState().focusSeq, focusSeq0, 'single click selects without focusing');
  clickAt(app, spot.x, spot.y);
  const state1 = app.star.getStarState(); assert.equal(state1.focusSeq, focusSeq0 + 1, 'second click within 300ms focuses'); assert.equal(state1.focusId, selected);
  const D = cam.defaultDist; const expectedDist = Math.max(520, Math.min(3200, D * 0.55));
  app.pump(1); assert.ok(Math.abs(cam.targetDist - expectedDist) < 1e-6, 'focus tightens the zoom target');
  app.pump(60); assert.ok(Math.abs(cam.dist - cam.targetDist) < 1);
  const after = surface.state.ops.length; app.pump(1); const afterSpots = frameSpots(surface, after);
  assert.ok(afterSpots.some((s) => Math.hypot(s.x - 640, s.y - 400) < 70), 'the focused node moves toward the canvas centre');
  surface.dispatch('wheel', { deltaY: -160, clientX: 640, clientY: 400, preventDefault() {} }); app.pump(20);
  pointerDown(surface, 600, 400); pointerMove(app, 660, 430); pointerUp(app, 660, 430);
  assert.ok(cam.panX !== 0, 'camera is panned before reset');
  clickAt(app, 5, 5); clickAt(app, 5, 5);
  assert.equal(cam.dist, cam.defaultDist); assert.equal(cam.panX, 0); assert.equal(cam.panY, 0); assert.equal(cam.yaw, -0.42); assert.equal(cam.pitch, 0.26);
  const seqBefore = app.star.getStarState().focusSeq;
  pointerDown(surface, 600, 400); pointerMove(app, 650, 430); pointerUp(app, 650, 430);
  clickAt(app, 5, 5);
  assert.equal(app.star.getStarState().focusSeq, seqBefore, 'a drag resets the click idiom; one click is not a double click');
  const spot2 = findNodeSpot(app); assert.ok(spot2); clickAt(app, spot2.x, spot2.y); const sel = app.star.getStarState().selectedId; assert.ok(sel);
  const seq2 = app.star.getStarState().focusSeq; let prevented = 0;
  app.canvasNode.props.onKeyDown({ key: 'f', preventDefault() { prevented += 1; } });
  assert.equal(prevented, 1); assert.equal(app.star.getStarState().focusSeq, seq2 + 1); assert.equal(app.star.getStarState().focusId, sel);
  app.canvasNode.props.onKeyDown({ key: '0', preventDefault() {} }); assert.equal(cam.dist, cam.defaultDist); assert.equal(cam.panX, 0);
  const dormant = await boot({ starView: starFixture({ stateFor: 'superseded', nodeCount: 6, themeCount: 2 }) });
  const dOpen = await openOverlay(dormant, { frames: 40 }); const dCam = dormant.star.getStarCamera();
  dCam.zoomAnchor = null; dCam.panTargetX = null; dCam.panTargetY = null; dCam.targetDist = Math.min(3200, dCam.defaultDist * 2); dCam.dist = dCam.targetDist;
  dormant.pump(3);
  const hits = dormant.star.getStarStore().render.aggregateHits; assert.ok(hits.length > 0, 'far zoom creates aggregate hits');
  const hit = hits.find((h) => h.unit.count >= 2) || hits[0]; const preTarget = dCam.targetDist;
  clickAt(dormant, hit.x, hit.y); clickAt(dormant, hit.x, hit.y);
  assert.ok(dormant.star.getStarState().expandedAggregates.includes(hit.unit.id), 'double-click expands the aggregate');
  const expectedAggDist = Math.max(520, Math.min(3200, dCam.defaultDist * 0.6));
  assert.ok(preTarget !== expectedAggDist); assert.ok(Math.abs(dCam.targetDist - expectedAggDist) < 1e-6, 'double-click focuses the expanded group');
});

test('VC-STAR-10 hover tooltip and detail panel: fields, aria-hidden, clamping, clearing, keyboard selection, labels off draws no text', async () => {
  const app = await boot({ starView: activeStar({ switches: { labels: false } }) });
  const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const dict = app.env.dicts.get('engram');
  assert.equal(app.star.getStarState().flags.labels, false);
  assert.equal(surface.state.texts.length, 0, 'labels off draws no text at the default mid level for all-active nodes');
  const spot = findNodeSpot(app); assert.ok(spot); const hover = app.star.getStarState().hover; assert.ok(hover && hover.id);
  let ovTree = app.renderOverlay(); const tip = one(ovTree, 'data-engram-star-hover', hover.id); assert.ok(tip);
  assert.equal(tip.props['aria-hidden'], 'true'); assert.equal(tip.props.tabIndex, undefined);
  const tipText = JSON.stringify(tip); const tipNode = activeStar().data.nodes.find((n) => n.id === hover.id); assert.ok(tipNode); assert.ok(tipText.includes(tipNode.title), 'hover shows the node title');
  const tipTypeKey = { 'memory.fact': 'ui.type.memory', 'experience.lesson': 'ui.type.experience', 'skill.entry': 'ui.type.skill', 'rule.directive': 'ui.type.rule' }[tipNode.typeId] || 'ui.type.other';
  assert.ok(tipText.includes(dict.en[tipTypeKey]) && tipText.includes(tipNode.state) && tipText.includes(tipNode.theme), 'hover shows type, state and theme');
  const left = parseInt(tip.props.style.left, 10); const top = parseInt(tip.props.style.top, 10);
  assert.ok(left >= 8 && left <= 1280 - 248, 'tooltip is clamped horizontally'); assert.ok(top >= 8 && top <= 800 - 130, 'tooltip is clamped vertically');
  const css = app.tree.find((n) => n.type === 'style').children.join('');
  assert.ok(/\.engram-star-tooltip\s*\{[^}]*pointer-events:\s*none/.test(css), 'tooltip never captures pointer events');
  pointerMove(app, 5, 5); app.pump(1); assert.equal(app.star.getStarState().hover, null, 'leaving the node clears the hover');
  ovTree = app.renderOverlay(); assert.equal(one(ovTree, 'data-engram-star-hover'), undefined);
  pointerMove(app, spot.x, spot.y); app.pump(1); assert.ok(app.star.getStarState().hover);
  pointerDown(surface, spot.x, spot.y); pointerMove(app, spot.x + 30, spot.y + 10);
  assert.equal(app.star.getStarState().hover, null, 'dragging hides the hover tooltip'); pointerUp(app, spot.x + 30, spot.y + 10);
  app.canvasNode.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  const selected = app.star.getStarState().selectedId; assert.ok(selected);
  ovTree = app.renderOverlay(); const detail = one(ovTree, 'data-engram-star-detail', selected); assert.ok(detail);
  const detailNode = activeStar().data.nodes.find((n) => n.id === selected); assert.ok(detailNode);
  const detailText = JSON.stringify(detail); const detailTypeKey = { 'memory.fact': 'ui.type.memory', 'experience.lesson': 'ui.type.experience', 'skill.entry': 'ui.type.skill', 'rule.directive': 'ui.type.rule' }[detailNode.typeId] || 'ui.type.other';
  assert.ok(detailText.includes(detailNode.title) && detailText.includes(dict.en[detailTypeKey]) && detailText.includes('typeId'));
  assert.ok(detailText.includes('trace.revision') || detailText.includes('Revision'));
  assert.equal(one(opened.stageTree, 'data-engram-star-detail'), undefined, 'detail is a HUD panel outside the canvas');
  const detailSvgs = walk(detail).filter((n) => n.type === 'svg'); assert.ok(detailSvgs.every((n) => n.props['aria-hidden'] === 'true'), 'detail svgs stay aria-hidden');
  assert.ok(walk(detail).some((n) => n.props && n.props.typeId === detailNode.typeId), 'detail renders the level shape glyph');
  one(ovTree, 'data-engram-star-detail-close').props.onClick();
  ovTree = app.renderOverlay(); const emptyDetail = one(ovTree, 'data-engram-star-detail', ''); assert.ok(emptyDetail);
  assert.ok(textOf(emptyDetail).includes(dict.en['star.selectHint']));
});

test('VC-STAR-11 HUD controls and six switches: layout/zoom/flags/legends/counts, POST setEnabled then refetch, busy disable, failure keeps state, layers switch', async () => {
  const switches = { labels: false, relations: true };
  const app = await boot({
    starView: () => activeStar({ switches: { ...switches } }),
    commandImpl: async (call) => { const body = JSON.parse(call.body); if (body && body.input && body.input.id && body.input.id.startsWith('ui.star-map.')) switches[body.input.id.slice('ui.star-map.'.length)] = body.input.enabled === true; return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; },
  });
  const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const dict = app.env.dicts.get('engram'); const overlayTree = opened.overlayTree;
  const layoutButtons = attr(overlayTree, 'data-engram-star-layout'); assert.equal(layoutButtons.length, 2); assert.deepEqual(layoutButtons.map((b) => b.props['data-engram-star-layout']), ['orbit', 'layers']);
  assert.equal(layoutButtons[0].props['aria-pressed'], 'true');
  const zoomButtons = attr(overlayTree, 'data-engram-star-zoom'); assert.deepEqual(zoomButtons.map((b) => b.props['data-engram-star-zoom']), ['out', 'reset', 'in']);
  for (const button of zoomButtons) assert.equal(typeof button.props['aria-label'], 'string');
  assert.equal(zoomButtons[1].children.join(''), '100%');
  const flags = attr(overlayTree, 'data-engram-star-switch'); assert.equal(flags.length, 6);
  const hudGroups = overlayTree.filter((n) => n.props && n.props.role === 'group' && typeof n.props.className === 'string' && n.props.className.includes('engram-star-hud-group'));
  assert.equal(hudGroups.length, 3, 'HUD controls are organised in three groups: layout, zoom, display switches');
  assert.deepEqual(hudGroups.map((g) => g.props['aria-label']), [dict.en['star.layout'], dict.en['star.zoom'], dict.en['star.flags']]);
  assert.equal(walk(hudGroups[0]).filter((n) => n.props && n.props['data-engram-star-layout'] !== undefined).length, 2);
  assert.equal(walk(hudGroups[1]).filter((n) => n.props && n.props['data-engram-star-zoom'] !== undefined).length, 3);
  assert.equal(walk(hudGroups[2]).filter((n) => n.props && n.props['data-engram-star-switch'] !== undefined).length, 6);
  assert.deepEqual(flags.map((b) => b.props['data-engram-star-switch']), ['ui.star-map.labels', 'ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust']);
  assert.deepEqual(flags.map((b) => b.props['aria-pressed']), ['false', 'true', 'true', 'false', 'false', 'false']);
  const countNode = one(overlayTree, 'data-engram-star-counts'); assert.ok(countNode); const countsText = textOf(countNode);
  assert.ok(countsText.includes('5') && countsText.includes('2') && countsText.includes('1'), 'HUD counts nodes/themes/relations: ' + countsText);
  const legend = one(overlayTree, 'data-engram-star-themes'); assert.ok(legend); const legendText = textOf(legend); assert.ok(legendText.includes('Theme 0 · 3') && legendText.includes('Theme 1 · 2'), 'theme legend keeps real counts');
  const types = one(overlayTree, 'data-engram-star-types'); assert.ok(types); const typesText = JSON.stringify(types);
  for (const typeId of ['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive']) assert.ok(typesText.includes('"typeId":"' + typeId + '"'), 'type legend includes ' + typeId);
  for (const glyph of ['◆', '▣', '⬢', '⚖', '✦']) assert.equal(typesText.includes(glyph), false, 'legend uses the shape registry, not unicode glyphs');
  const dismiss = one(overlayTree, 'data-engram-star-dismiss'); assert.ok(dismiss); assert.equal(dismiss.props['aria-label'], dict.en['star.close']);
  // clicking a flag posts setEnabled then refetches only the star-map view
  const beforeCalls = app.calls.length;
  one(overlayTree, 'data-engram-star-switch', 'ui.star-map.labels').props.onClick();
  await app.settle();
  assert.equal(app.calls[beforeCalls].url, 'engram-api/command'); assert.equal(app.calls[beforeCalls].method, 'POST');
  assert.deepEqual(JSON.parse(app.calls[beforeCalls].body), { action: 'controls.setEnabled', input: { id: 'ui.star-map.labels', enabled: true } });
  assert.ok(app.calls.slice(beforeCalls + 1).some((c) => c.url === 'engram-api/view?name=star-map'), 'the star-map view is refetched after the command');
  assert.equal(app.calls.slice(beforeCalls).some((c) => c.url.includes('name=home')), false, 'the underlying page view is not refetched');
  let ov = app.renderOverlay(); assert.equal(one(ov, 'data-engram-star-switch', 'ui.star-map.labels').props['aria-pressed'], 'true'); assert.equal(app.star.getStarState().flags.labels, true);
  // busy: the refresh is gated so the switch buttons stay disabled and ignore clicks
  let releaseGate; const gate = new Promise((resolve) => { releaseGate = resolve; }); app.setGate(gate);
  one(ov, 'data-engram-star-switch', 'ui.star-map.relations').props.onClick();
  ov = app.renderOverlay(); assert.ok(attr(ov, 'data-engram-star-switch').every((b) => b.props.disabled === true), 'busy disables the six switch buttons');
  const busyReason = one(ov, 'data-engram-star-reason', 'busy'); assert.ok(busyReason, 'a disabled switch group exposes a visible reason node');
  assert.equal(busyReason.props.role, 'status'); assert.equal(busyReason.props.id, 'engram-star-switch-reason');
  assert.ok(textOf(busyReason).includes(dict.en['star.flag.relations']), 'busy reason names the requested option being saved');
  assert.ok(attr(ov, 'data-engram-star-switch').every((b) => b.props['aria-describedby'] === 'engram-star-switch-reason'));
  const cmdCount = app.calls.filter((c) => c.url === 'engram-api/command').length;
  one(ov, 'data-engram-star-switch', 'ui.star-map.motion').props.onClick();
  assert.equal(app.calls.filter((c) => c.url === 'engram-api/command').length, cmdCount, 'busy ignores extra switches');
  await app.settle(); ov = app.renderOverlay(); assert.ok(attr(ov, 'data-engram-star-switch').every((b) => b.props.disabled === true), 'still busy while the refresh is pending');
  releaseGate(); app.setGate(null); await app.settle(); await app.settle();
  ov = app.renderOverlay(); assert.ok(attr(ov, 'data-engram-star-switch').every((b) => b.props.disabled === false));
  assert.equal(app.star.getStarState().switchBusy, null); assert.equal(app.star.getStarState().flags.relations, false);
  assert.equal(one(ov, 'data-engram-star-switch', 'ui.star-map.relations').props['aria-pressed'], 'false');
  // layout switch renders the layered renderer without touching page state
  const activeBefore = app.pageHook(0).value; const fetchBefore = app.calls.length;
  ov.find((n) => n.props && n.props['data-engram-star-layout'] === 'layers').props.onClick();
  assert.equal(app.star.getStarState().layout, 'layers'); app.commit(); ov = app.renderOverlay();
  const stageTree = app.renderStage(ov); const layerCanvas = canvasOf(stageTree); assert.equal(layerCanvas.props['data-engram-star-renderer'], 'star-sea-layers');
  assert.equal(app.pageHook(0).value, activeBefore); assert.equal(app.calls.length, fetchBefore, 'layout switch never fetches');
  // failure keeps the old state, reports the error and never optimistically flips
  const failing = await boot({ starView: activeStar(), commandImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: 'denied by host' }) }) });
  const fOpen = await openOverlay(failing, { frames: 36 });
  one(fOpen.overlayTree, 'data-engram-star-switch', 'ui.star-map.relations').props.onClick(); await failing.settle();
  let fOv = failing.renderOverlay(); const errBox = one(fOv, 'data-engram-star-switch-error'); assert.ok(errBox); assert.equal(errBox.props.role, 'alert'); assert.ok(textOf(errBox).includes('denied by host'));
  assert.equal(errBox.props['data-engram-star-reason'], 'commandFailed'); assert.equal(errBox.props.id, 'engram-star-switch-reason');
  assert.ok(attr(fOv, 'data-engram-star-switch').every((b) => b.props['aria-describedby'] === 'engram-star-switch-reason'));
  assert.equal(one(fOv, 'data-engram-star-switch', 'ui.star-map.relations').props['aria-pressed'], 'true', 'failure does not flip the switch');
  assert.equal(failing.star.getStarState().flags.relations, true); assert.equal(failing.star.getStarState().switchBusy, null);
});

test('VC-STAR-12 planStarLod: near/mid/far levels, exact conservation, forced nodes, expanded aggregates, lod=false and 1200 far reduction', () => {
  const app = createApp({}); const star = app.star;
  const view = {
    themes: [{ id: 'a', theme: 'a', label: 'A', count: 4 }, { id: 'b', theme: 'b', label: 'B', count: 6 }],
    nodes: [
      { id: 'm-act', typeId: 'memory.fact', state: 'active', themeId: 'a' },
      { id: 'm-d1', typeId: 'memory.fact', state: 'retired', themeId: 'a' },
      { id: 'm-d2', typeId: 'memory.fact', state: 'superseded', themeId: 'a' },
      { id: 'e-pend', typeId: 'experience.lesson', state: 'verified', themeId: 'a' },
      { id: 's-d1', typeId: 'skill.entry', state: 'retired', themeId: 'b' },
      { id: 'r-pend', typeId: 'rule.directive', state: 'draft', themeId: 'b' },
      { id: 's-d2', typeId: 'skill.entry', state: 'rejected', themeId: 'b' },
      { id: 'e-d', typeId: 'experience.lesson', state: 'stale', themeId: 'b' },
      { id: 'm-d3', typeId: 'memory.fact', state: 'expired', themeId: 'b' },
      { id: 'r-d', typeId: 'rule.directive', state: 'superseded', themeId: 'b' },
    ],
  };
  const before = JSON.stringify(view);
  const allIds = view.nodes.map((n) => n.id).sort();
  const check = (plan) => {
    const seen = []; let total = 0;
    for (const unit of plan.units) {
      assert.ok(unit.kind === 'node' || unit.kind === 'aggregate'); total += unit.count;
      if (unit.kind === 'node') { assert.equal(unit.count, 1); assert.deepEqual(plain(unit.memberIds), [unit.id]); seen.push(unit.id); }
      else { assert.equal(unit.count, unit.memberIds.length, 'aggregate count equals member count'); for (const id of unit.memberIds) seen.push(id); }
    }
    assert.equal(total, view.nodes.length, 'sum of unit counts equals the DTO node count');
    assert.deepEqual(seen.slice().sort(), allIds, 'every node appears exactly once');
    for (const themeUnit of plan.themes) { const source = view.themes.find((t) => t.id === themeUnit.themeId); assert.ok(source); assert.equal(themeUnit.count, source.count, 'theme counts are the real DTO counts'); }
  };
  const near = star.planStarLod(view, null, { ratio: 0.9 }, { width: 1280, height: 800 }, { enabled: true });
  assert.equal(near.lodLevel, 'near'); assert.equal(near.aggregates.length, 0); assert.equal(near.units.every((u) => u.kind === 'node'), true); assert.equal(near.units.length, view.nodes.length); check(near);
  const mid = star.planStarLod(view, null, { ratio: 1.1 }, { width: 1280, height: 800 }, { enabled: true });
  assert.equal(mid.lodLevel, 'mid'); assert.ok(mid.aggregates.length > 0); assert.ok(mid.units.length < view.nodes.length); check(mid);
  for (const unit of mid.aggregates) assert.ok(unit.memberIds.every((id) => ['retired', 'superseded', 'rejected', 'stale', 'expired'].includes(view.nodes.find((n) => n.id === id).state)), 'mid only aggregates dormant nodes');
  const individualIds = mid.units.filter((u) => u.kind === 'node').map((u) => u.id).sort();
  assert.deepEqual(plain(individualIds), ['e-pend', 'm-act', 'r-pend'], 'mid keeps active and pending nodes as individuals');
  // Default fit posture (dist == fitDist, so ratio 1): the mid band, never lifted to far by density.
  const fit = star.planStarLod(view, null, { dist: 900, fitDist: 900 }, { width: 1280, height: 800 }, { enabled: true });
  assert.equal(fit.lodLevel, 'mid'); assert.equal(fit.forcedByDensity, false); assert.equal(fit.ratio, 1); check(fit);
  assert.deepEqual(plain(fit.units.filter((u) => u.kind === 'node').map((u) => u.id).sort()), ['e-pend', 'm-act', 'r-pend'], 'fit posture keeps every active and pending node as an individual');
  for (const unit of fit.aggregates) assert.ok(unit.memberIds.every((id) => ['retired', 'superseded', 'rejected', 'stale', 'expired'].includes(view.nodes.find((n) => n.id === id).state)), 'fit posture aggregates only dormant nodes');
  const forced = star.planStarLod(view, null, { ratio: 1.1 }, { width: 1280, height: 800 }, { enabled: true, forcedIds: ['m-d1'] });
  check(forced); assert.ok(forced.units.some((u) => u.kind === 'node' && u.id === 'm-d1'), 'forced nodes are never swallowed');
  const far = star.planStarLod(view, null, { ratio: 2 }, { width: 1280, height: 800 }, { enabled: true });
  assert.equal(far.lodLevel, 'far'); check(far); assert.ok(far.units.length < mid.units.length, 'far aggregates more than mid');
  const farForced = star.planStarLod(view, null, { ratio: 2 }, { width: 1280, height: 800 }, { enabled: true, forcedIds: ['m-act', 'e-d'] });
  check(farForced); assert.ok(farForced.units.some((u) => u.kind === 'node' && u.id === 'm-act')); assert.ok(farForced.units.some((u) => u.kind === 'node' && u.id === 'e-d'));
  const target = far.aggregates[0]; const expanded = star.planStarLod(view, null, { ratio: 2 }, { width: 1280, height: 800 }, { enabled: true, expandedAggregates: [target.id] });
  check(expanded); assert.equal(expanded.aggregates.some((u) => u.id === target.id), false, 'expanded aggregates scatter into individuals');
  for (const id of target.memberIds) assert.ok(expanded.units.some((u) => u.kind === 'node' && u.id === id));
  const disabled = star.planStarLod(view, null, { ratio: 2 }, { width: 1280, height: 800 }, { enabled: false });
  assert.equal(disabled.lodLevel, 'near'); assert.equal(disabled.aggregates.length, 0); assert.equal(disabled.units.length, view.nodes.length); check(disabled);
  // spatial grid in mid: explicit positions aggregate neighbouring dormant nodes only
  const positioned = view.nodes.map((n) => ({ id: n.id, node: n, x: n.id.startsWith('m-d') ? 10 : 600, y: n.id.startsWith('m-d') ? 10 : 600 }));
  const midGrid = star.planStarLod(view, positioned, { ratio: 1.1 }, { width: 1280, height: 800 }, { enabled: true }); check(midGrid);
  const gridAgg = midGrid.units.find((u) => u.kind === 'aggregate' && u.memberIds.includes('m-d1')); assert.ok(gridAgg); assert.ok(gridAgg.memberIds.includes('m-d2'), 'nearby dormant nodes share a grid aggregate');
  // 1200 nodes far zoom collapses into a much smaller unit set with exact conservation
  const big = activeStar({ nodeCount: 1200, themeCount: 60 }); const bigBefore = JSON.stringify(big.data);
  const bigFar = star.planStarLod(big.data, null, { ratio: 2 }, { width: 1280, height: 800 }, { enabled: true });
  assert.equal(bigFar.lodLevel, 'far'); const units = bigFar.units; const sum = units.reduce((acc, u) => acc + u.count, 0);
  assert.equal(sum, 1200); assert.ok(units.length < 1200 / 2, 'far aggregation sharply reduces the unit count');
  for (const unit of units) if (unit.kind === 'aggregate') assert.equal(unit.count, unit.memberIds.length);
  assert.equal(JSON.stringify(view), before, 'the view object is not mutated'); assert.equal(JSON.stringify(big.data), bigBefore, '1200-node view is not mutated');
});

test('VC-STAR-13 orbit expands one theme at a time (deterministic default, theme click, selection follows theme), layers shows all themes and layout keeps state', async () => {
  const app = await boot({ starView: activeStar() }); const star = app.star; const dict = app.env.dicts.get('engram');
  const fixture = activeStar();
  assert.equal(star.defaultExpandedThemeId(fixture.data), 'theme-0'); assert.equal(star.defaultExpandedThemeId(fixture.data), star.defaultExpandedThemeId(fixture.data), 'default expanded theme is deterministic');
  const skewed = { themes: [{ id: 'a', theme: 'a', label: 'A', count: 3 }, { id: 'b', theme: 'b', label: 'B', count: 1 }], nodes: [{ id: '1', typeId: 'memory.fact', state: 'active', themeId: 'a' }, { id: '2', typeId: 'memory.fact', state: 'candidate', themeId: 'a' }, { id: '3', typeId: 'memory.fact', state: 'retired', themeId: 'a' }, { id: '4', typeId: 'memory.fact', state: 'active', themeId: 'b' }] };
  assert.equal(star.defaultExpandedThemeId(skewed), 'a', 'active+pending counts decide the default theme');
  const tie = { themes: [{ id: 'z', theme: 'z', label: 'Z', count: 1 }, { id: 'a', theme: 'a', label: 'A', count: 1 }], nodes: [{ id: '1', typeId: 'memory.fact', state: 'active', themeId: 'z' }, { id: '2', typeId: 'memory.fact', state: 'active', themeId: 'a' }] };
  assert.equal(star.defaultExpandedThemeId(tie), 'a', 'ties break by label then key');
  const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const store = star.getStarStore();
  assert.equal(star.getStarState().expandedThemeId, 'theme-0');
  const nodeUnits = () => store.keyboardOrder.filter((u) => u.kind === 'node');
  assert.deepEqual(plain(nodeUnits().map((u) => u.id).sort()), ['n0', 'n2', 'n4'], 'orbit only shows atoms of the expanded theme');
  assert.ok(store.keyboardOrder.filter((u) => u.kind === 'theme').map((u) => u.id).sort().join(',') === 'theme:theme-0,theme:theme-1');
  const themeColor = app.env.dicts.get('engram');
  // clicking another theme star expands it and selects the theme
  const off = surface.state.ops.length; app.pump(1); const spots = frameSpots(surface, off); let switched = false;
  for (const spot of spots) {
    clickAt(app, spot.x, spot.y); const state = star.getStarState();
    if (state.selectedThemeId === 'theme-1') { switched = true; break; }
    store.selectStar(null); store.setExpandedTheme('theme-0');
  }
  assert.equal(switched, true, 'clicking a collapsed theme star expands it'); assert.equal(star.getStarState().expandedThemeId, 'theme-1');
  store.selectStar(null); store.setExpandedTheme('theme-0'); app.pump(1);
  assert.deepEqual(plain(nodeUnits().map((u) => u.id).sort()), ['n0', 'n2', 'n4']);
  // selecting a node in another theme automatically switches the expanded theme
  store.selectStar('n1'); assert.equal(star.getStarState().expandedThemeId, 'theme-1'); assert.equal(star.getStarState().selectedId, 'n1');
  app.pump(1); assert.deepEqual(plain(nodeUnits().map((u) => u.id).sort()), ['n1', 'n3'], 'the new theme expands after selecting its node');
  // layers layout shows all themes and layers, preserving selection and expanded theme
  store.selectStar('n2'); assert.equal(star.getStarState().expandedThemeId, 'theme-0');
  store.setLayout('layers'); let ov = app.renderOverlay(); app.commit(); let stageTree = app.renderStage(ov); const layerCanvas = canvasOf(stageTree);
  const surface2 = fakeCanvas(); layerCanvas.props.ref.current = surface2.canvas; app.commit(); app.pump(30, 16);
  assert.equal(layerCanvas.props['data-engram-star-renderer'], 'star-sea-layers');
  assert.deepEqual(plain(nodeUnits().map((u) => u.id).sort()), ['n0', 'n1', 'n2', 'n3', 'n4'], 'layers shows every theme and node');
  assert.ok(store.keyboardOrder.filter((u) => u.kind === 'theme').map((u) => u.id).sort().join(',') === 'theme:theme-0,theme:theme-1');
  assert.equal(star.getStarState().selectedId, 'n2'); assert.equal(star.getStarState().expandedThemeId, 'theme-0');
  // setExpandedTheme does not reset the camera
  const cam = star.getStarCamera(); const snapshot = { dist: cam.dist, panX: cam.panX, panY: cam.panY, yaw: cam.yaw, pitch: cam.pitch, defaultDist: cam.defaultDist };
  store.setExpandedTheme('theme-1'); app.pump(1);
  assert.equal(cam.dist, snapshot.dist); assert.equal(cam.panX, snapshot.panX); assert.equal(cam.panY, snapshot.panY); assert.equal(cam.yaw, snapshot.yaw); assert.equal(cam.pitch, snapshot.pitch); assert.equal(cam.defaultDist, snapshot.defaultDist);
  assert.ok(themeColor.en['star.layered']); void dict;
});

test('VC-STAR-14 default fit covers visible units with padding; reset restores it; resize refits; focus-view planner stays unregistered', async () => {
  const app = await boot({ starView: activeStar({ nodeCount: 80, themeCount: 10 }) }); const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const cam = app.star.getStarCamera(); const star = app.star;
  const off = surface.state.ops.length; app.pump(1); const spots = frameSpots(surface, off);
  assert.ok(spots.length >= 4, 'root, themes and expanded atoms are all drawn');
  for (const spot of spots) assert.ok(spot.x > 90 && spot.x < 1280 - 90 && spot.y > 70 && spot.y < 800 - 70, 'visible units fit inside the padded viewport: ' + JSON.stringify(spot));
  const defaultDist = cam.defaultDist;
  surface.dispatch('wheel', { deltaY: -120, clientX: 700, clientY: 300, preventDefault() {} }); app.pump(20);
  pointerDown(surface, 600, 400); pointerMove(app, 660, 430); pointerUp(app, 660, 430);
  assert.ok(cam.dist !== defaultDist && cam.panX !== 0);
  let ov = app.renderOverlay(); one(ov, 'data-engram-star-zoom', 'reset').props.onClick();
  assert.equal(cam.dist, cam.defaultDist); assert.equal(cam.panX, 0); assert.equal(cam.panY, 0); assert.equal(cam.zoomAnchor, null);
  assert.equal(star.getStarState().zoomPercent, 100);
  // resize without manual zoom refits to the same mechanical rule
  surface.setRect({ width: 1024, height: 640 }); app.window.fire('resize', {});
  assert.equal(cam.dist, cam.defaultDist); assert.notEqual(cam.defaultDist, defaultDist, 'fit distance tracks the viewport');
  // focus viewer is only a planner: no switch and no default filtering
  assert.equal(UI_SWITCHES.some((sw) => /focus/i.test(sw.id)), false, 'focus-view is not registered');
  const fixture = starFixture(); const before = JSON.stringify(fixture.data);
  const plan = star.planStarFocusView(fixture.data);
  assert.equal(plan.registered, false); assert.equal(plan.total, 5); assert.equal(plan.groups.active.length + plan.groups.pending.length + plan.groups.dormant.length, 5);
  assert.deepEqual(plain(plan.groups.active.slice().sort()), ['n1', 'n2', 'n4']); assert.deepEqual(plain(plan.groups.pending), ['n3']); assert.deepEqual(plain(plan.groups.dormant), ['n0']);
  assert.equal(JSON.stringify(fixture.data), before, 'the focus planner never filters or mutates data');
});

test('VC-STAR-15 reveal: root/theme/atom order, adaptive batch budget, 600ms degradation, 1200-node multi-frame reveal with events still live', async () => {
  const probe = createApp({}); const star = probe.star;
  const small = starFixture(); const plan = star.planStarReveal(small.data);
  assert.equal(plan[0].id, 'root'); assert.equal(plan[0].order, 0);
  assert.equal(plan[1].kind, 'theme'); assert.equal(plan[2].kind, 'theme'); assert.equal(plan[3].kind, 'node');
  const atomItems = plan.filter((item) => item.kind === 'node'); assert.equal(atomItems.length, 5);
  for (let i = 1; i < atomItems.length; i += 1) assert.ok(atomItems[i].layer >= atomItems[i - 1].layer, 'atoms reveal layer by layer');
  assert.deepEqual(plain(plan.map((item) => item.order)), plain(plan.map((_, i) => i)));
  assert.deepEqual(plain(atomItems.map((item) => item.id).sort()), ['n0', 'n1', 'n2', 'n3', 'n4']);
  assert.ok(plan.every((item) => item.batchIndex === Math.floor(item.order / star.STAR_REVEAL_INITIAL_BATCH)));
  assert.equal(star.nextRevealBatch(20, 96), 48); assert.equal(star.nextRevealBatch(40, 48), 24); assert.equal(star.nextRevealBatch(17, 200), 100);
  assert.equal(star.nextRevealBatch(4, 160), 240); assert.equal(star.nextRevealBatch(4, 200), 240); assert.equal(star.nextRevealBatch(12, 96), 96); assert.equal(star.nextRevealBatch(undefined, 96), 96);
  assert.equal(star.shouldDegradeStarReveal({ slowFrames: 2, elapsedMs: 10 }), true); assert.equal(star.shouldDegradeStarReveal({ slowFrames: 0, elapsedMs: 601 }), true); assert.equal(star.shouldDegradeStarReveal({ slowFrames: 1, elapsedMs: 100 }), false);
  const big = activeStar({ nodeCount: 1200, themeCount: 60, switches: { stardust: true } });
  const bigPlan = star.planStarReveal(big.data); assert.equal(bigPlan.length, 1 + 60 + 1200);
  assert.equal(bigPlan[0].id, 'root'); assert.equal(bigPlan[1].kind, 'theme'); assert.equal(bigPlan[1].batchIndex, 0); assert.ok(bigPlan[bigPlan.length - 1].batchIndex > 1);
  // 1200 nodes through the overlay: first frame is not fully lit, multi-batch, then fully revealed
  const app = await boot({ starView: big }); await openOverlay(app, { frames: 0, pump: false });
  // openOverlay committed the renderer; the first draw happens on the next frame
  const surface = app.surface; app.pump(1, 16);
  let st = app.star.getStarState(); const stats1 = { ...st.revealStats };
  assert.equal(st.reveal, 'running'); assert.equal(stats1.total, 1261); assert.equal(stats1.revealed, star.STAR_REVEAL_INITIAL_BATCH, 'first frame only lights the initial batch');
  const firstFrameOps = surface.state.arcs.length; assert.ok(firstFrameOps > 0);
  app.pump(1, 16); st = app.star.getStarState(); assert.ok(st.revealStats.revealed > stats1.revealed, 'later frames reveal more batches');
  let guard = 0; while (app.star.getStarState().reveal === 'running' && guard < 60) { app.pump(1, 16); guard += 1; }
  st = app.star.getStarState(); assert.equal(st.reveal, 'done'); assert.equal(st.revealStats.revealed, 1261);
  const doneOps = surface.state.arcs.length; assert.ok(doneOps > firstFrameOps, 'more stars paint after the reveal completes than on the first frame');
  let ov = app.renderOverlay(); assert.equal(one(ov, 'data-engram-star-overlay').props['data-engram-star-reveal'], 'done');
  // interaction during reveal still responds (wheel, drag, ESC)
  const app2 = await boot({ starView: big }); await openOverlay(app2, { frames: 0, pump: false });
  app2.pump(1, 16); assert.equal(app2.star.getStarState().reveal, 'running');
  let prevented = false; app2.surface.dispatch('wheel', { deltaY: -100, clientX: 640, clientY: 400, preventDefault() { prevented = true; } });
  assert.equal(prevented, true, 'wheel still works during reveal'); assert.ok(app2.star.getStarCamera().targetDist < app2.star.getStarCamera().defaultDist);
  const panBefore = app2.star.getStarCamera().panX; pointerDown(app2.surface, 600, 400); pointerMove(app2, 650, 420); pointerUp(app2, 650, 420);
  assert.equal(app2.star.getStarCamera().panX, panBefore - 50, 'drag still pans during reveal');
  app2.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.ok(['closing', 'closed'].includes(app2.star.getStarState().phase), 'ESC responds during reveal');
  app2.renderOverlay(); app2.commit(); app2.pump(14, 16); assert.equal(app2.star.getStarState().open, false);
  // 600ms budget degrades straight to all-lit
  const app3 = await boot({ starView: big }); await openOverlay(app3, { frames: 0, pump: false });
  app3.pump(1, 16); assert.equal(app3.star.getStarState().reveal, 'running');
  app3.pump(1, 700);
  st = app3.star.getStarState(); assert.equal(st.reveal, 'degraded', 'over-600ms reveal degrades to fully lit'); assert.equal(st.revealStats.mode, 'degraded');
});

test('VC-STAR-16 reduced-motion and ui.star-map.enter-motion=false skip spread/reveal/closing; quiet matchMedia changes settle; switches still work', async () => {
  const makeMedia = (initial) => { const state = { matches: initial }; const listeners = new Set(); return { state, query: { get matches() { return state.matches; }, addEventListener(t, fn) { listeners.add(fn); }, removeEventListener(t, fn) { listeners.delete(fn); } }, set(v) { state.matches = v; for (const fn of [...listeners]) fn({ matches: v }); } }; };
  const media = makeMedia(true);
  const app = await boot({ starView: activeStar(), matchMedia: () => media.query });
  let tree = app.renderPage(); starEntry(tree).props.onClick(); tree = app.renderPage();
  assert.equal(app.star.getStarState().phase, 'open', 'reduced motion opens without spread animation'); assert.equal(app.star.getStarState().motion, 'reduced');
  assert.equal(app.star.getStarState().reveal, 'skipped');
  await app.settle();
  let ov = app.renderOverlay(); const rootNode = one(ov, 'data-engram-star-overlay'); assert.equal(rootNode.props['data-engram-star-motion'], 'reduced'); assert.equal(rootNode.props['data-engram-star-reveal'], 'skipped');
  const fakeOverlay = makeOverlayElement(); rootNode.props.ref.current = fakeOverlay; app.fakeOverlay = fakeOverlay;
  const stageEl = ov.find((n) => n.props && n.props.className === 'engram-star-stage'); stageEl.props.ref.current = { style: {} };
  app.commit(); ov = app.renderOverlay(); const stageTree = app.renderStage(ov);
  const surface = fakeCanvas(); const canvasNode = canvasOf(stageTree); canvasNode.props.ref.current = surface.canvas; app.canvasNode = canvasNode; app.surface = surface;
  app.commit(); await app.settle(); app.pump(4, 16);
  assert.equal(app.star.getStarState().revealStats.mode, 'skipped'); assert.equal(app.star.getStarState().revealStats.revealed, app.star.getStarState().revealStats.total, 'reduced motion reveals everything at once');
  app.canvasNode.props.onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.ok(app.star.getStarState().selectedId, 'selection still works with reduced motion');
  app.star.getStarStore().setLayout('layers'); ov = app.renderOverlay(); app.commit(); const layerStage = app.renderStage(ov); const layerCanvas = canvasOf(layerStage);
  const surface2 = fakeCanvas(); layerCanvas.props.ref.current = surface2.canvas; app.commit(); app.pump(2); assert.equal(app.star.getStarState().layout, 'layers');
  assert.equal(layerCanvas.props['data-engram-star-renderer'], 'star-sea-layers', 'layout switch still works with reduced motion');
  app.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} }); assert.equal(app.star.getStarState().phase, 'closing');
  app.renderOverlay(); app.commit(); assert.equal(app.star.getStarState().open, false, 'reduced motion closes immediately');
  // enter-motion=false is distinct from reduced motion (motion=off) and skips the same animations
  const skip = await boot({ starView: activeStar({ enterMotion: false }), homeView: homeView({ enterMotion: false }) });
  tree = skip.renderPage(); starEntry(tree).props.onClick(); tree = skip.renderPage();
  assert.equal(skip.star.getStarState().phase, 'open'); assert.equal(skip.star.getStarState().motion, 'off'); assert.equal(skip.star.getStarState().reveal, 'skipped');
  ov = skip.renderOverlay(); assert.equal(one(ov, 'data-engram-star-overlay').props['data-engram-star-motion'], 'off');
  // a live media change settles an in-flight opening and skips the reveal
  const live = makeMedia(false); const moving = await boot({ starView: activeStar(), matchMedia: () => live.query });
  tree = moving.renderPage(); starEntry(tree).props.onClick(); tree = moving.renderPage(); await moving.settle();
  assert.equal(moving.star.getStarState().phase, 'opening'); assert.equal(moving.star.getStarState().reveal, 'running');
  live.set(true); assert.equal(moving.star.getStarState().motion, 'reduced'); assert.equal(moving.star.getStarState().phase, 'open'); assert.equal(moving.star.getStarState().reveal, 'skipped');
  // the six display switches remain independent of reduced motion
  const switches = { labels: false };
  const swApp = await boot({ starView: () => activeStar({ switches: { ...switches } }), matchMedia: () => makeMedia(true).query, commandImpl: async (call) => { const body = JSON.parse(call.body); switches[body.input.id.slice('ui.star-map.'.length)] = body.input.enabled === true; return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) }; } });
  const swOpen = await openOverlay(swApp, { frames: 4 });
  one(swOpen.overlayTree, 'data-engram-star-switch', 'ui.star-map.labels').props.onClick(); await swApp.settle();
  assert.equal(swApp.star.getStarState().flags.labels, true, 'labels switch still works with reduced motion');
  const css = app.tree.find((n) => n.type === 'style').children.join('');
  assert.ok(css.includes('@media (prefers-reduced-motion: reduce) { .engram-star-overlay *'), 'overlay CSS still disables transitions under reduced motion');
  assert.ok(css.includes('transition: none;') && css.includes('transition: none !important; animation: none !important;'), 'baseline reduced-motion rules stay');
});

test('VC-STAR-17 overlay smoke: 1200-node fit posture shows individuals under labels off and interactions respond; a zoomed-out overlay reaches LOD far and conserves real counts', async () => {
  const big = activeStar({ nodeCount: 1200, themeCount: 60, switches: { motion: true, breathing: true, stardust: true, relations: true, layers: true } });
  const app = await boot({ starView: big }); const opened = await openOverlay(app, { frames: 46 }); const surface = opened.surface;
  assert.equal(app.star.getStarState().reveal, 'done'); assert.equal(app.star.getStarState().flags.labels, false);
  assert.equal(surface.state.texts.length, 0, 'labels off draws no text at fit: every node is an individual and there are no aggregate count badges yet');
  assert.ok(surface.state.arcs.length > 500, 'the star sea paints many halos/stars'); assert.ok(surface.state.ops.length > 1000);
  // Default fit posture (no zoom yet, ratio 1): the first view shows every visible node as an individual, never far aggregates.
  const fitSnap = app.star.getStarStore().lodSnapshot; assert.ok(fitSnap);
  const fitExpandedKey = app.star.getStarState().expandedThemeId; const fitVisibleNodes = big.data.nodes.filter((n) => n.themeId === fitExpandedKey).length;
  assert.equal(fitSnap.lodLevel, 'mid', 'the default fit posture stays in the mid band');
  assert.equal(fitSnap.forcedByDensity, false, 'density does not lift the fit posture to far');
  assert.equal(fitSnap.aggregates.length, 0, 'all-active nodes stay individual at fit');
  assert.equal(fitSnap.units.length, fitVisibleNodes, 'fit posture shows every visible node as an individual');
  assert.ok(fitSnap.units.every((unit) => unit.kind === 'node' && unit.count === 1));
  assert.equal(fitSnap.ratio, 1, 'the snapshot was taken at the fit camera ratio');
  // For 1200 nodes the fit distance is already clamped at STAR_ZOOM_MAX (3200), so zooming out cannot pass the 1.35 far ratio:
  // this default view stays mid and keeps every active node individual. Far folding is exercised on the zoomable overlay below,
  // and dense far conservation at the planner level is covered by VC-STAR-12 and M81-STAR-6.
  // double-click focus and ESC close still respond
  const off = surface.state.ops.length; app.pump(1, 16); const spots = frameSpots(surface, off); assert.ok(spots.length > 0);
  const seq = app.star.getStarState().focusSeq; clickAt(app, spots[0].x, spots[0].y); clickAt(app, spots[0].x, spots[0].y);
  assert.ok(app.star.getStarState().focusSeq >= seq, 'double click handled without throwing');
  clickAt(app, 5, 5); clickAt(app, 5, 5);
  app.document.fire('keydown', { key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(app.star.getStarState().phase, 'closing'); app.renderOverlay(); app.commit(); app.pump(14, 16);
  assert.equal(app.star.getStarState().open, false, 'ESC closes the 1200-node overlay');
  // A smaller overlay whose fit distance is below STAR_ZOOM_MAX can genuinely zoom out past 1.35 into LOD far:
  // real counts stay conserved, aggregates replace the individuals and labels off shows only numeric count badges.
  const small = activeStar({ nodeCount: 60, themeCount: 3, switches: { motion: true, breathing: true, stardust: true, relations: true, layers: true } });
  const farApp = await boot({ starView: small }); const farOpened = await openOverlay(farApp, { frames: 46 }); const farSurface = farOpened.surface;
  assert.equal(farApp.star.getStarState().reveal, 'done'); assert.equal(farApp.star.getStarState().flags.labels, false);
  const farFit = farApp.star.getStarStore().lodSnapshot; assert.ok(farFit);
  assert.equal(farFit.lodLevel, 'mid'); assert.equal(farFit.forcedByDensity, false); assert.equal(farFit.aggregates.length, 0, 'fit posture aggregates nothing while every node is active');
  assert.equal(farSurface.state.texts.length, 0, 'labels off draws no text at fit');
  const farCam = farApp.star.getStarCamera(); assert.ok(farCam.defaultDist < 3200 / 1.35, 'fixture fit distance leaves room to zoom out past 1.35 inside STAR_ZOOM_MAX (defaultDist ' + farCam.defaultDist + ', dist ' + farCam.dist + ', ratio ' + farFit.ratio + ')');
  farCam.zoomAnchor = null; farCam.panTargetX = null; farCam.panTargetY = null; farCam.targetDist = Math.min(3200, farCam.defaultDist * 1.6); farCam.dist = farCam.targetDist;
  farApp.pump(10, 16); const snapshot = farApp.star.getStarStore().lodSnapshot; assert.ok(snapshot);
  assert.ok(snapshot.ratio > 1.35, 'zooming out settles past the 1.35 far ratio (ratio ' + snapshot.ratio + ')'); assert.equal(snapshot.lodLevel, 'far');
  assert.ok(farSurface.state.texts.length > 0 && farSurface.state.texts.every(([value]) => /^\d+$/.test(String(value))), 'labels off draws only aggregate count badges after zooming out, never node titles');
  const expandedKey = farApp.star.getStarState().expandedThemeId; const expandedNodes = small.data.nodes.filter((n) => n.themeId === expandedKey).length;
  const total = snapshot.units.reduce((acc, unit) => acc + unit.count, 0); assert.equal(total, expandedNodes, 'LOD never loses nodes of the expanded theme');
  assert.ok(snapshot.units.length < expandedNodes, 'far zoom uses aggregate units'); assert.ok(snapshot.aggregates.length > 0);
  for (const unit of snapshot.aggregates) assert.equal(unit.count, unit.memberIds.length);
  const second = await boot({ starView: activeStar({ nodeCount: 1200, themeCount: 60 }) }); await openOverlay(second, { frames: 0, pump: false });
  second.pump(1, 16); assert.equal(second.star.getStarState().reveal, 'running');
  let prevented = false; second.surface.dispatch('wheel', { deltaY: -100, clientX: 640, clientY: 400, preventDefault() { prevented = true; } });
  assert.equal(prevented, true); pointerDown(second.surface, 600, 400); pointerMove(second, 650, 420); pointerUp(second, 650, 420);
  assert.equal(second.star.getStarCamera().panX, -50, 'pan responds during the reveal');
});

test('VC-STAR-18 switches and metadata: 17 UI switches with the two new star-map switches, no focus-view, lod=false disables aggregation', async () => {
  assert.equal(UI_SWITCHES.length, 17); assert.equal(UI_WORKBENCHES.length, 7);
  assert.deepEqual(UI_SWITCHES.slice(0, 15).map((sw) => sw.id), ['ui.shell', 'ui.nav.mode', 'ui.home', 'ui.star-map', 'ui.knowledge-tree', 'ui.inbox', 'ui.skill-manager', 'ui.runtime-trace', 'ui.controls', 'ui.star-map.labels', 'ui.star-map.layers', 'ui.star-map.relations', 'ui.star-map.motion', 'ui.star-map.breathing', 'ui.star-map.stardust']);
  const enterMotion = UI_SWITCHES.find((sw) => sw.id === 'ui.star-map.enter-motion'); const lod = UI_SWITCHES.find((sw) => sw.id === 'ui.star-map.lod');
  assert.ok(enterMotion && lod); assert.equal(UI_SWITCHES[15].id, 'ui.star-map.enter-motion'); assert.equal(UI_SWITCHES[16].id, 'ui.star-map.lod');
  for (const [sw, title, group] of [[enterMotion, '星图铺开动效', '界面与星图/星图动效'], [lod, '星图聚合层级', '界面与星图/星图显示']]) {
    assert.equal(sw.title, title); assert.equal(sw.group, group); assert.equal(sw.owner, 'ui-shell'); assert.equal(sw.default, true);
    assert.deepEqual([...sw.dependsOn], ['ui.star-map']);
    assert.deepEqual({ ...sw.effect }, { frontend: 'controls.' + sw.id, backend: sw.id + '.enabled' });
    assert.equal(Object.isFrozen(sw) && Object.isFrozen(sw.effect), true);
  }
  assert.equal(UI_SWITCHES.some((sw) => /focus/i.test(sw.id)), false, 'focus-view switch is not registered');
  assert.ok(UI_WORKBENCHES.some((wb) => wb.id === 'star-map'), 'UI_WORKBENCHES keeps its 7 contributions');
  assert.equal(UI_WORKBENCHES.length, 7); assert.equal(UI_SWITCHES.find((sw) => sw.id === 'ui.star-map.labels').default, false, 'existing labels default stays off');
  const fixture = activeStar(); assert.equal(fixture.starSwitches.length, 8); assert.ok(fixture.starSwitches.some((sw) => sw.id === 'ui.star-map.enter-motion')); assert.ok(fixture.starSwitches.some((sw) => sw.id === 'ui.star-map.lod'));
  // ui.star-map.lod=false disables aggregation even far away
  const noLod = await boot({ starView: activeStar({ switches: { lod: false }, stateFor: 'superseded' }) }); const opened = await openOverlay(noLod, { frames: 36 });
  const cam = noLod.star.getStarCamera(); cam.zoomAnchor = null; cam.panTargetX = null; cam.panTargetY = null; cam.targetDist = Math.min(3200, cam.defaultDist * 2); cam.dist = cam.targetDist;
  noLod.pump(3); const snap = noLod.star.getStarStore().lodSnapshot; assert.ok(snap); assert.equal(noLod.star.getStarState().flags.lod, false);
  assert.equal(snap.lodLevel, 'near'); assert.equal(snap.aggregates.length, 0, 'lod=false never aggregates');
  assert.equal(snap.units.length, 3); assert.equal(snap.units.every((u) => u.kind === 'node'), true);
  void opened;
});

test('VC-STAR-19 skin wiring (sky/sun colors, host polarity observer, deferred light), a11y dialog/focus trap, and CSS redlines', async () => {
  const app = await boot({ starView: activeStar() }); const opened = await openOverlay(app, { frames: 36 }); const surface = opened.surface; const star = app.star;
  const base = app.plugin.__visual.resolveStarSkin();
  assert.equal(base.applied, false); assert.deepEqual(plain(base.sky), { top: '#1a1438', mid: '#0d0b26', bottom: '#050418' });
  const hasSkyGradient = (skin) => surface.state.gradients.some((g) => g.stops.length === 3 && g.stops[0][0] === 0 && g.stops[1][0] === 0.52 && g.stops[2][0] === 1 && g.stops[0][1] === skin.sky.top && g.stops[1][1] === skin.sky.mid && g.stops[2][1] === skin.sky.bottom);
  assert.ok(hasSkyGradient(base), 'canvas sky gradient stops match the resolved star skin');
  const rootNode = one(opened.overlayTree, 'data-engram-star-overlay'); assert.equal(rootNode.props.style.background, base.sky.bottom);
  const stageTree = app.renderStage(opened.overlayTree); assert.equal(canvasOf(stageTree).props.style.background, base.sky.bottom);
  // custom skin colors are consumed live (applied stays false; only colours are consumed)
  const custom = app.plugin.__visual.resolveStarSkin({ overrides: { sun: { hot: '#ffe9a8' }, sky: { top: '#221144', mid: '#110a22', bottom: '#080510' } } });
  assert.equal(custom.applied, false); assert.equal(custom.sun.hot, '#ffe9a8');
  star.getStarStore().setSkin(custom);
  const before = surface.state.gradients.length; app.pump(1, 16); const fresh = surface.state.gradients.slice(before);
  assert.ok(fresh.some((g) => g.stops.length === 3 && g.stops[0][1] === '#221144' && g.stops[1][1] === '#110a22' && g.stops[2][1] === '#080510'), 'sky stops follow the skin');
  assert.ok(fresh.some((g) => g.stops.some(([, color]) => /255[,\s]+233[,\s]+168/.test(String(color)))), 'the root corona consumes the skin sun colours');
  let ov = app.renderOverlay(); assert.equal(one(ov, 'data-engram-star-overlay').props.style.background, '#080510');
  star.getStarStore().setSkin(base);
  // host polarity observer refreshes the skin; light stays deferred with its warning
  const observers = app.env.observers; assert.ok(observers.length >= 1, 'the stage observes host theme changes');
  const observer = observers[observers.length - 1]; assert.ok(observer.observed.some((entry) => entry.target === app.document.documentElement && entry.opts.attributeFilter.includes('data-theme')));
  app.env.setHostTheme('light'); observer.cb();
  let skin = star.getStarState().skin; assert.equal(skin.hostPolarity, 'dark'); assert.equal(skin.applied, false); assert.ok(skin.warnings.some((w) => w.code === 'light-polarity-deferred'));
  assert.deepEqual(plain(skin.sky), plain(base.sky));
  app.env.setHostTheme('dark'); observer.cb(); skin = star.getStarState().skin; assert.equal(skin.warnings.length, 0);
  // invalid overrides fall back with explicit warnings and never flip applied
  const invalid = app.plugin.__visual.resolveStarSkin({ overrides: { sun: { hot: 'red' }, sky: { top: '#12' } } });
  assert.equal(invalid.sun.hot, '#ffffff'); assert.equal(invalid.sky.top, '#1a1438'); assert.equal(invalid.applied, false);
  assert.ok(invalid.warnings.some((w) => w.code === 'invalid-color' && w.key === 'sun.hot')); assert.ok(invalid.warnings.some((w) => w.code === 'invalid-color' && w.key === 'sky.top'));
  // dialog a11y: focus moves into the overlay, Tab wraps inside it, every icon is aria-hidden and every button is named
  assert.equal(opened.fakeOverlay.focused >= 1, true, 'opening focuses the dialog');
  const focusables = [0, 1, 2].map((i) => ({ i, focused: false, getAttribute() { return null; }, focus() { this.focused = true; } }));
  app.fakeOverlay.focusables = focusables; app.document.activeElement = focusables[2];
  const root2 = one(app.renderOverlay(), 'data-engram-star-overlay'); let tabPrevented = 0;
  root2.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() { tabPrevented += 1; } });
  assert.equal(focusables[0].focused, true); assert.equal(tabPrevented, 1, 'Tab from the last focusable wraps to the first');
  app.document.activeElement = focusables[0];
  root2.props.onKeyDown({ key: 'Tab', shiftKey: true, preventDefault() {} }); assert.equal(focusables[2].focused, true, 'Shift+Tab from the first wraps to the last');
  const latestOverlay = app.renderOverlay(); const allSvg = [...latestOverlay.filter((n) => n.type === 'svg'), ...opened.stageTree.filter((n) => n.type === 'svg')];
  assert.ok(allSvg.length > 0); for (const svg of allSvg) assert.equal(svg.props['aria-hidden'], 'true', 'every inline svg is aria-hidden');
  const buttons = latestOverlay.filter((n) => n.type === 'button'); assert.ok(buttons.length > 10);
  for (const button of buttons) { const named = typeof button.props['aria-label'] === 'string' && button.props['aria-label'].length > 0; const visible = textOf(button).trim().length > 0; assert.ok(named || visible, 'every HUD button has an accessible name'); }
  root2.props.onKeyDown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(star.getStarState().phase, 'closing', 'Escape on the dialog closes it');
  // CSS redlines across the page + overlay stylesheet
  const css = app.tree.find((n) => n.type === 'style').children.join(''); const lines = css.split('\n');
  const rootLine = lines.find((line) => line.includes('--eng-bg: var(--dsw-alias-bg-base)')); assert.ok(rootLine);
  assert.equal((css.match(/backdrop-filter/g) || []).length, 1, 'still exactly one neutral blur');
  assert.ok((css.match(/var\(--eng-accent\)/g) || []).length <= 10, 'accent references stay within the P3 budget');
  for (const line of lines.filter((l) => l.includes('var(--eng-accent)'))) assert.ok(line.includes('--eng-accent-soft') || line.includes('.engram-tab[aria-selected') || line.includes('.engram-segmented button[aria-pressed') || line.includes('.ew-btn-primary {') || line.includes(':focus-visible { outline') || line.includes('::before') || line.includes('.wb-home-number {'), 'accent whitelist: ' + line.slice(0, 120));
  const allowedBorder = new Set(['0', '0 !important', '1px solid var(--eng-line)', '2px solid var(--eng-accent)']);
  for (const line of lines) { if (line === rootLine) continue; for (const match of line.matchAll(/(?:^|[;{]\s*)border(?:-(?:top|bottom|left|right))?:\s*([^;}]+)/g)) assert.ok(allowedBorder.has(match[1].trim()), 'unexpected border ' + match[1]); }
  for (const line of lines) { if (line === rootLine) continue;
    assert.equal(/border-radius:\s*[1-9]\d*px|border-radius:\s*\d+\.\d+px/.test(line), false, 'no raw px radius: ' + line.slice(0, 120));
    assert.equal(/font-size:\s*[\d.]+px/.test(line), false, 'no raw px font-size: ' + line.slice(0, 120));
    assert.equal(/(?:^|[;{]\s*)(?:padding|margin|gap|row-gap|column-gap|padding-top|padding-right|padding-bottom|padding-left|margin-top|margin-right|margin-bottom|margin-left):[^;}]*\d+(?:\.\d+)?px/.test(line), false, 'no raw px spacing: ' + line.slice(0, 120)); }
  assert.equal(css.includes('box-shadow'), false); assert.equal(css.includes('linear-gradient') || css.includes('radial-gradient'), false);
  assert.equal(css.includes('uppercase') || css.includes('saturate('), false); assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), false, 'no literal colours in the stylesheet');
  assert.ok(css.includes('.engram-star-hud-row { display: flex; flex-wrap: wrap;'), 'HUD rows wrap');
  assert.ok(css.includes('@media (max-width: 760px) { .engram-star-hud {') && css.includes('.engram-star-hud-panel { max-width: 100%;'), 'narrow viewports let the HUD panels take the full width without overflow');
  assert.ok(css.includes('.engram-star-hud { position: absolute; inset: 0;') && css.includes('min-width: 0;'), 'HUD containers may shrink (no horizontal overflow at 390px)');
  const overlayStyle = app.renderOverlay().find((n) => n.type === 'style'); assert.ok(overlayStyle && overlayStyle.children.join('').includes('.engram-star-hud-row {'));
});

test('M81-STAR-1 console-local coordinates: overlay geometry, translation start, tooltip clamp and pointer hit use the console rect, not the window', async () => {
  const app = await boot({ starView: activeStar({ nodeCount: 8, themeCount: 2 }) });
  app.fakeEntry.getBoundingClientRect = () => ({ left: 144, top: 96, width: 36, height: 36 });
  const consoleRect = { left: 120, top: 80, width: 900, height: 620 };
  const opened = await openOverlay(app, { consoleRect, canvasRect: consoleRect, pump: false });
  assert.equal(app.window.innerWidth, 1280); assert.equal(app.window.innerHeight, 800, 'window viewport deliberately differs from the console to catch coordinate mixing');
  const scope = app.star.starViewportRect(); assert.deepEqual({ left: scope.left, top: scope.top, width: scope.width, height: scope.height }, consoleRect);
  assert.deepEqual(plain(app.star.getStarState().viewport), { width: 900, height: 620 }, 'renderer resize publishes the console scope to HUD state');
  const stageNode = opened.overlayTree.find((n) => n.props && n.props.className === 'engram-star-stage');
  assert.equal(stageNode.props.style.transform, 'translate(24px, 16px)', 'entry (144,96) minus console origin (120,80) gives the local translation');
  assert.equal(stageNode.props.style.opacity, '0'); assert.equal(stageNode.props.style.transform.includes('scale'), false);
  app.fakeStage = stageNode.props.ref.current;
  assert.equal(app.fakeStage.style.transform, 'translate(24px, 16px)', 'opening applies local translation; no bitmap scale');
  assert.equal(app.fakeStage.style.opacity, '0');
  // Tooltip position is clamped to the console dimensions (900×620), never the 1280×800 window.
  const store = app.star.getStarStore();
  store.setHover({ id: 'n0', x: 880, y: 20, r: 10 });
  let tip = one(app.renderOverlay(), 'data-engram-star-hover', 'n0'); assert.ok(tip);
  assert.equal(tip.props.style.left, (900 - 252) + 'px'); assert.equal(tip.props.style.top, '8px');
  store.setHover({ id: 'n0', x: 880, y: 610, r: 10 });
  tip = one(app.renderOverlay(), 'data-engram-star-hover', 'n0'); assert.ok(tip);
  assert.equal(tip.props.style.top, (620 - 132) + 'px', 'bottom clamp uses console height');
  store.setHover(null);
  // A real pointer hit uses canvas-local coordinates after subtracting the console's global origin.
  app.pump(40, 16); const surface = app.surface; const off = surface.state.ops.length; app.pump(1); const spots = frameSpots(surface, off);
  let selected = null;
  for (const spot of spots) {
    pointerMove(app, spot.x + consoleRect.left, spot.y + consoleRect.top); app.pump(1);
    const hover = app.star.getStarState().hover;
    if (hover && hover.id) {
      pointerDown(surface, spot.x + consoleRect.left, spot.y + consoleRect.top); pointerUp(app, spot.x + consoleRect.left, spot.y + consoleRect.top);
      if (app.star.getStarState().selectedId) { selected = app.star.getStarState().selectedId; break; }
    }
  }
  assert.ok(selected, 'a node remains clickable under the console-offset coordinate system');
  assert.ok(one(app.renderOverlay(), 'data-engram-star-detail', selected), 'selection opens details through the local hit path');
  // Console resize updates measured scope, canvas backing resolution and tooltip clamp together.
  const resized = { left: 120, top: 80, width: 700, height: 500 };
  surface.setRect(resized); app.fakeOverlay.getBoundingClientRect = () => ({ ...resized });
  app.window.fire('resize', {});
  assert.deepEqual(plain(app.star.getStarState().viewport), { width: 700, height: 500 });
  assert.equal(surface.canvas.width, 700); assert.equal(surface.canvas.height, 500);
  store.setHover({ id: 'n0', x: 680, y: 100, r: 10 });
  tip = one(app.renderOverlay(), 'data-engram-star-hover', 'n0'); assert.ok(tip);
  assert.equal(tip.props.style.left, (700 - 252) + 'px', 'resized console drives the tooltip clamp');
});

test('M81-STAR-2 DPR clarity: physical canvas pixels follow DPR and sprite/vignette caches are rebuilt when DPR changes', async () => {
  const app = await boot({ starView: activeStar({ nodeCount: 8, themeCount: 2 }), dpr: 1 });
  const offscreen = [];
  const gradient = () => ({ addColorStop() {} });
  app.document.createElement = (tag) => {
    const surface = { tag, width: 0, height: 0, style: {}, getContext() { return { setTransform() {}, createRadialGradient: gradient, createLinearGradient: gradient, beginPath() {}, arc() {}, fill() {}, stroke() {}, fillRect() {}, save() {}, restore() {}, moveTo() {}, lineTo() {}, ellipse() {}, closePath() {} }; } };
    offscreen.push(surface); return surface;
  };
  await openOverlay(app, { frames: 36 });
  const atOne = offscreen.length; assert.ok(atOne > 0, 'DPR=1 renders atom sprites and the vignette into offscreen canvases');
  assert.deepEqual(offscreen.map((s) => [s.width, s.height]).some(([w]) => w > 0), true);
  assert.equal(app.surface.canvas.width, 1280); assert.equal(app.surface.canvas.height, 800);
  app.window.devicePixelRatio = 2;
  app.window.fire('resize', {});
  app.pump(2, 16);
  const fresh = offscreen.slice(atOne);
  assert.ok(fresh.length > 0, 'a DPR change creates fresh offscreen assets instead of reusing low-resolution caches');
  assert.equal(app.surface.canvas.width, 2560); assert.equal(app.surface.canvas.height, 1600, 'main canvas backing store is sized by CSS viewport × DPR');
  assert.ok(app.surface.state.transforms.some((t) => t[0] === 2 && t[3] === 2), 'the new DPR is applied through setTransform');
  const firstSpriteWidth = Math.min(...offscreen.slice(0, atOne).map((s) => s.width).filter((w) => w > 0));
  const nextSpriteWidth = Math.max(...fresh.map((s) => s.width));
  assert.ok(nextSpriteWidth > firstSpriteWidth, 'fresh DPR=2 sprite/vignette surfaces are physically larger');
  const source = CLIENT;
  assert.ok(source.includes('|dpr:${dpr}'), 'atom sprite cache key includes DPR');
  assert.ok(source.includes("'|dpr:' + dpr + '|'"), 'vignette cache key includes DPR');
});

test('M81-STAR-3 density tiers: sparse/normal, dense/200 and very-dense/1200 minimum spacing, theme rings and fit-posture individuals', () => {
  const app = createApp({}); const star = app.star; const visual = app.plugin.__visual;
  const sparse = star.planStarDensity(8, 2, { width: 1280, height: 800 });
  const dense = star.planStarDensity(200, 10, { width: 1280, height: 800 });
  const veryDense = star.planStarDensity(1200, 60, { width: 1280, height: 800 });
  assert.deepEqual([sparse.level, dense.level, veryDense.level], ['sparse', 'dense', 'very-dense']);
  assert.deepEqual([sparse.aggregationAtFit, dense.aggregationAtFit, veryDense.aggregationAtFit], ['near', 'far', 'far']);
  assert.deepEqual([sparse.densityBoost, dense.densityBoost, veryDense.densityBoost], [false, true, true]);
  assert.deepEqual([sparse.minSpacing, dense.minSpacing, veryDense.minSpacing], [44, 52, 60]);
  assert.ok(CLIENT.includes("const fitDensity = planStarDensity(nodes.length, themes.length, { width, height })"), 'camera fit consumes the same density tiers');
  assert.ok(CLIENT.includes("fitDensity.level === 'dense' ? 0.16 : 0.18"), 'dense camera padding expands with density');
  for (const [count, themeCount, density] of [[8, 2, sparse], [200, 10, dense], [1200, 60, veryDense]]) {
    const view = activeStar({ nodeCount: count, themeCount }).data;
    const legacy = visual.engramLegacyStarData(view);
    const positions = star.layoutGraph(legacy);
    const atoms = legacy.nodes.filter((n) => n.kind === 'experience').map((n) => positions.get(n.id)).filter(Boolean);
    const families = legacy.nodes.filter((n) => n.kind === 'family').map((n) => positions.get(n.id)).filter(Boolean);
    assert.equal(atoms.length, count); assert.equal(families.length, themeCount, 'theme clusters are laid out on rings');
    let minimum = Infinity;
    for (let i = 0; i < atoms.length; i += 1) for (let j = i + 1; j < atoms.length; j += 1) {
      const a = atoms[i], b = atoms[j]; const d = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
      if (Number.isFinite(d) && d < minimum) minimum = d;
    }
    if (count > 1) assert.ok(minimum >= density.minSpacing - 1e-6, density.level + ' minimum spacing: ' + minimum + ' >= ' + density.minSpacing);
    // Fit/mid posture: density metadata never lifts the plan to far; the default fit view keeps every individual.
    const enabledPlan = star.planStarLod(view, null, { ratio: 1.0 }, { width: 1280, height: 800 }, { enabled: true });
    const disabledPlan = star.planStarLod(view, null, { ratio: 0.9 }, { width: 1280, height: 800 }, { enabled: false });
    assert.equal(enabledPlan.density.level, density.level);
    assert.equal(enabledPlan.lodLevel, 'mid', density.level + ' fit posture stays in the mid band; density never lifts it to far');
    assert.equal(enabledPlan.forcedByDensity, false, 'density no longer forces the fit posture to far');
    assert.equal(enabledPlan.units.reduce((sum, unit) => sum + unit.count, 0), count, 'aggregation never loses real nodes');
    assert.equal(enabledPlan.aggregates.length, 0, density.level + ' fit posture aggregates nothing when every node is non-dormant');
    assert.equal(enabledPlan.units.length, count, density.level + ' fit posture shows every node as an individual');
    assert.ok(enabledPlan.units.every((unit) => unit.kind === 'node' && unit.count === 1));
    assert.equal(disabledPlan.lodLevel, 'near'); assert.equal(disabledPlan.aggregates.length, 0); assert.equal(disabledPlan.units.length, count, 'ui.star-map.lod=false still disables all density aggregation');
  }
});

test('M81-STAR-4 zooming in releases dense aggregation: ratios 0.94/0.5/0.1 and the fit posture show every individual', () => {
  const app = createApp({}); const star = app.star;
  for (const [count, themeCount] of [[200, 10], [1200, 60]]) {
    const view = activeStar({ nodeCount: count, themeCount }).data;
    for (const ratio of [0.94, 0.5, 0.1]) {
      const plan = star.planStarLod(view, null, { ratio }, { width: 1280, height: 800 }, { enabled: true });
      assert.equal(plan.lodLevel, 'near', count + ' nodes at ratio ' + ratio + ' must leave far/mid aggregation');
      assert.equal(plan.forcedByDensity, false);
      assert.equal(plan.aggregates.length, 0, 'no aggregate may remain once zoomed into the near band');
      assert.equal(plan.units.length, count, 'all real nodes are individual units');
      assert.ok(plan.units.every((unit) => unit.kind === 'node' && unit.count === 1));
      assert.equal(plan.units.reduce((sum, unit) => sum + unit.count, 0), count, 'counts remain conserved after zoom release');
    }
    const fit = star.planStarLod(view, null, { ratio: 1.0 }, { width: 1280, height: 800 }, { enabled: true });
    assert.equal(fit.lodLevel, 'mid', 'fit posture stays in the mid band');
    assert.equal(fit.forcedByDensity, false, 'density never forces the fit posture');
    assert.equal(fit.aggregates.length, 0, 'fit posture shows all-active nodes as individuals');
    assert.equal(fit.units.length, count);
    assert.ok(fit.units.every((unit) => unit.kind === 'node' && unit.count === 1));
    // Threshold is inclusive on the near side: 0.95 is still an individual view.
    const boundary = star.planStarLod(view, null, { ratio: 0.95 }, { width: 1280, height: 800 }, { enabled: true });
    assert.equal(boundary.lodLevel, 'near'); assert.equal(boundary.units.length, count);
  }
  const source = CLIENT;
  assert.ok(source.includes('const level = baseLevel;'), 'density never lifts the default/mid posture to far');
  assert.equal(source.includes("density.densityBoost && baseLevel === 'mid' ? 'far' : baseLevel"), false, 'the fit-posture density boost is gone');
  assert.ok(source.includes('const STAR_LOD_RATIO_FAR = 1.35;'), 'aggregating non-dormant nodes stays gated on zooming out past the far ratio');
  assert.equal(source.includes('lodFloor'), false, 'the misleading hard-floor name is gone from the implementation');
});

test('M81-STAR-6 real-library LOD fit regression (1435 nodes, one uncategorized/null theme, mostly candidate): fit posture shows every non-dormant node as an individual and aggregates only dormant nodes; far folding starts only after zooming past 1.35', () => {
  const app = createApp({}); const star = app.star;
  const count = 1435; const nodes = [];
  for (let i = 0; i < count; i += 1) {
    const dormant = i % 12 === 0; const active = !dormant && i % 5 === 0;
    nodes.push({ id: 'node-' + i, typeId: 'memory.fact', state: dormant ? 'retired' : active ? 'active' : 'candidate', theme: null, themeId: null, title: 'Node ' + i });
  }
  // One uncategorized theme whose name is null, mirroring the real library where every node.theme/themeId is null.
  const themes = [{ id: 'uncategorized', theme: null, label: '', shape: 'sphere', count }];
  const view = { root: { id: 'engram-root', title: 'Engram', shape: 'icosahedron' }, themes, nodes, edges: [] };
  const dormantIds = new Set(nodes.filter((n) => n.state === 'retired').map((n) => n.id));
  const nonDormant = count - dormantIds.size;
  assert.ok(nonDormant > count * 0.9, 'fixture models a real library dominated by non-dormant candidate nodes');
  const before = JSON.stringify(view); const viewport = { width: 1280, height: 800 };
  const idle = star.planStarDensity(count, themes.length, viewport); assert.equal(idle.level, 'very-dense');

  // Default posture: camera at fit distance (dist == fitDist -> ratio 1), LOD enabled, no forced ids.
  const fit = star.planStarLod(view, null, { dist: 1024, fitDist: 1024 }, viewport, { enabled: true });
  assert.equal(fit.lodLevel, 'mid', 'default fit posture is the mid band, never lifted to far by density');
  assert.equal(fit.ratio, 1); assert.equal(fit.enabled, true);
  assert.equal(fit.density.level, 'very-dense');
  assert.equal(fit.density.aggregationAtFit, idle.aggregationAtFit, 'density metadata is preserved for callers that read it');
  assert.equal(fit.density.densityBoost, idle.densityBoost);
  assert.equal(fit.forcedByDensity, false, 'density boost no longer forces far at fit');
  const fitNodes = fit.units.filter((u) => u.kind === 'node');
  assert.equal(fitNodes.length, nonDormant, 'fit shows every non-dormant node as an individual: ' + fitNodes.length + ' of ' + nonDormant);
  assert.ok(fitNodes.every((u) => u.count === 1 && !dormantIds.has(u.id)), 'no dormant node is shown individually at fit');
  const fitIds = new Set(fitNodes.map((u) => u.id));
  for (const node of nodes) assert.equal(fitIds.has(node.id), !dormantIds.has(node.id), 'fit individual membership matches non-dormant status: ' + node.id);
  assert.ok(fit.aggregates.length > 0, 'dormant nodes still aggregate in the mid band at fit');
  assert.equal(fit.aggregates.length, 1, 'single theme + single layer folds the dormant nodes into one mid aggregate');
  for (const unit of fit.aggregates) {
    assert.equal(unit.count, unit.memberIds.length);
    assert.ok(unit.memberIds.every((id) => dormantIds.has(id)), 'fit aggregates contain dormant nodes only');
  }
  assert.equal(fit.aggregates[0].count, dormantIds.size);
  assert.equal(fit.units.reduce((sum, u) => sum + u.count, 0), count, 'fit units conserve all 1435 nodes');

  // Still inside the mid band at the 1.35 boundary (strict >): individuals stay the default star field.
  const boundary = star.planStarLod(view, null, { ratio: 1.35 }, viewport, { enabled: true });
  assert.equal(boundary.lodLevel, 'mid'); assert.equal(boundary.units.filter((u) => u.kind === 'node').length, nonDormant);
  // Folding non-dormant nodes starts only once the user zooms out past STAR_LOD_RATIO_FAR.
  const far = star.planStarLod(view, null, { ratio: 1.36 }, viewport, { enabled: true });
  assert.equal(far.lodLevel, 'far'); assert.equal(far.aggregates.length, 1); assert.equal(far.aggregates[0].count, count);
  assert.equal(far.units.length, 1); assert.ok(far.units.length < fit.units.length, 'zooming out collapses the field into aggregates');
  assert.ok(far.aggregates[0].memberIds.some((id) => !dormantIds.has(id)), 'far folds non-dormant nodes too');
  assert.equal(far.units.reduce((sum, u) => sum + u.count, 0), count, 'far units conserve all 1435 nodes');
  assert.equal(JSON.stringify(view), before, 'the 1435-node view is not mutated');
});
