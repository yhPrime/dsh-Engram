// m8-P2 VC-HOME-4..9: home overview client panel, navigation, disabled fallback and visual constraints.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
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
    states, setters, refs, pending, react, page, locale, dicts, window: mockWindow, document: mockDocument,
    renderPage() { pending.length = 0; cursor = 0; const out = page(); pageHooks = cursor; return walk(out); },
    renderChild(element) { pending.length = 0; cursor = pageHooks; return walk(element.type(element.props)); },
    commit() { for (const c of cleanups.splice(0)) c(); for (const fn of pending.splice(0)) { const c = fn(); if (typeof c === 'function') cleanups.push(c); } },
    async settle() { await tick(); await tick(); await tick(); },
  };
}
function label(harness, key, locale = 'en') { const table = harness.dicts.get('engram'); return (table && table[locale] && table[locale][key]) ?? key; }
function ready(active, view, refreshError = null) { return { status: 'ready', view, error: null, tab: active, refreshing: false, refreshError }; }

function homeData(overrides = {}) {
  const base = {
    generatedAt: '2027-01-15T00:00:00.000Z',
    todos: { total: 12, counts: { memory: 1, experience: 2, skill: 3, rule: 4, jobs: 2 }, items: [
      { kind: 'rule', typeId: 'rule.directive', id: 'rule-1', title: 'Rule draft one', state: 'draft', reason: 'pending-review', updatedAt: '2027-01-10T00:00:00.000Z' },
      { kind: 'skill', typeId: 'skill.entry', id: 'skill-1', title: 'Skill draft one', state: 'draft', reason: 'stale-draft', updatedAt: '2027-01-09T00:00:00.000Z' },
      { kind: 'memory', typeId: 'memory.fact', id: 'mem-1', title: 'Memory candidate', state: 'candidate', reason: 'pending-review', updatedAt: '2027-01-08T00:00:00.000Z' },
      { kind: 'job', id: 'j1', title: 'j1', state: 'dead_letter', reason: 'dead-letter', updatedAt: '2027-01-07T00:00:00.000Z', message: 'job exploded' },
    ] },
    domains: {
      memory: { total: 5, active: 2, pending: 1, byState: {} },
      experience: { total: 7, active: 3, pending: 2, byState: {} },
      skill: { total: 9, active: 4, pending: 3, byState: {} },
      rule: { total: 11, active: 5, pending: 4, byState: {} },
    },
    switches: { total: 58, enabled: 41, disabled: 17, overridden: 3, criticalOff: [
      { id: 'memory.review', title: '记忆复核', group: '知识处理/记忆', state: 'offManual' },
      { id: 'rule.review', title: '规则复核', group: '知识处理/规则', state: 'blocked' },
    ] },
    anomalies: { total: 2, jobs: { status: 'ready', failed: [
      { id: 'j1', status: 'dead_letter', lastError: 'job exploded', attempts: 3, maxAttempts: 3, nextRunAt: null, lastRunAt: null, updatedAt: '2027-01-07T00:00:00.000Z' },
    ] }, items: [
      { id: 'r1', kind: 'organize', status: 'failed', startedAt: '2027-01-14T00:00:00.000Z', endedAt: '2027-01-14T00:01:00.000Z', error: 'run exploded' },
    ] },
  };
  return { ...base, ...overrides };
}
function homeView(data = homeData()) { return { enabled: true, view: 'home', data, generatedAt: data.generatedAt }; }
function emptyData() {
  const zero = { total: 0, active: 0, pending: 0, byState: {} };
  return homeData({
    todos: { total: 0, counts: { memory: 0, experience: 0, skill: 0, rule: 0, jobs: 0 }, items: [] },
    domains: { memory: { ...zero }, experience: { ...zero }, skill: { ...zero }, rule: { ...zero } },
    anomalies: { total: 0, jobs: { status: 'ready', failed: [] }, items: [] },
  });
}
function controlsView() {
  const switches = [
    { id: 'memory.review', title: '记忆复核', owner: 'memory-pack', group: '知识处理/记忆/复核', default: true, enabled: false, override: null, dependsOn: [], effect: { frontend: 'controls.memory.review', backend: 'memory.review.enabled' } },
    { id: 'memory.pack', title: '记忆打包', owner: 'memory-pack', group: '知识处理/记忆/打包', default: true, enabled: true, override: null, dependsOn: [], effect: { frontend: 'controls.memory.pack', backend: 'memory.pack.enabled' } },
    { id: 'rule.review', title: '规则复核', owner: 'rule-pack', group: '知识处理/规则/复核', default: true, enabled: false, override: false, dependsOn: [], effect: { frontend: 'controls.rule.review', backend: 'rule.review.enabled' } },
    { id: 'sleep.enabled', title: '睡后整理', owner: 'sleep-runtime', group: '运行支撑/沉睡', default: false, enabled: true, override: true, dependsOn: [], effect: null },
  ];
  return { enabled: true, view: 'controls', data: { generatedAt: '2027-01-15T00:00:00.000Z', enabled: 2, disabled: 2, switches } };
}
function viewRouter(views, options = {}) {
  const calls = [];
  const fetch = async (url, opts = {}) => {
    const target = String(url); const method = opts.method || 'GET';
    calls.push({ url: target, method, body: opts.body });
    if (target === 'engram-api/command') {
      if (options.command) return options.command(opts, calls);
      return { ok: true, status: 200, json: async () => ({ ok: true, result: {} }) };
    }
    const name = target.includes('name=') ? decodeURIComponent(target.slice(target.indexOf('name=') + 5)) : '';
    const entry = views[name];
    if (typeof entry === 'function') return entry(calls);
    if (entry instanceof Error) throw entry;
    if (!entry) return { ok: false, status: 404, json: async () => ({ ok: false, error: 'no view ' + name }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, view: entry }) };
  };
  return { fetch, calls };
}
function viewCalls(calls) { return calls.filter((call) => call.url.startsWith('engram-api/view')).map((call) => call.url); }
function homeHost(harness) {
  const page = harness.renderPage();
  const host = page.find((n) => n.type && n.type.name === 'HomePanel');
  assert.ok(host, 'HomePanel is mounted');
  return { page, host, tree: harness.renderChild(host) };
}

test('VC-HOME-1 default landing is the Overview tab and only requests view?name=home', async () => {
  const calls = [];
  const fetch = async (url) => { calls.push(String(url)); return { ok: true, status: 200, json: async () => ({ ok: true, view: homeView() }) }; };
  const harness = uiHarness({ fetch });
  let tree = harness.renderPage();
  assert.equal(harness.states[0], 'home');
  assert.equal(harness.states[1].status, 'loading');
  assert.equal(calls.length, 0, 'no request is issued before the effect runs');
  harness.commit();
  await harness.settle();
  tree = harness.renderPage();
  assert.deepEqual(calls, ['engram-api/view?name=home'], 'the first screen requests only the home view');
  assert.equal(harness.states[1].status, 'ready');
  assert.ok(tree.some((n) => n.type && n.type.name === 'HomePanel'));
  const tabs = () => tree.filter((n) => n.props && n.props.role === 'tab');
  assert.equal(tabs().length, 6);
  assert.deepEqual(tabs().map((tab) => text(tab)), ['Overview', 'Knowledge map', 'Inbox', 'Skills', 'Runtime trace', 'Controls']);
  assert.equal(tabs()[0].props['aria-selected'], 'true');
  assert.ok(tabs().slice(1).every((tab) => tab.props['aria-selected'] === 'false'));
  harness.locale.setLocale('zh'); tree = harness.renderPage();
  assert.deepEqual(tabs().map((tab) => text(tab)), ['概览', '知识地图', '沉淀台', '技能管理', '运行轨迹', '控制台']);
  assert.equal(tabs()[0].props['aria-selected'], 'true');
  harness.locale.setLocale('en'); tree = harness.renderPage();
  const starTab = tabs().find((tab) => text(tab) === 'Star map'); assert.equal(starTab, undefined, 'the star map is no longer a page tab');
  const starEntry = tree.find((n) => n.props && n.props['data-engram-star-entry'] !== undefined); assert.ok(starEntry, 'the standalone star entry is present instead');
  assert.equal(starEntry.props['aria-label'], 'Star map');
  const knowledge = tabs().find((tab) => text(tab) === 'Knowledge map'); assert.ok(knowledge);
  knowledge.props.onClick();
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(harness.states[0], 'knowledge-tree', 'old tabs keep their selection behavior');
  assert.deepEqual(calls, ['engram-api/view?name=home', 'engram-api/view?name=knowledge-tree']);
  assert.equal(calls.some((url) => url.includes('inbox')), false);
});

test('VC-HOME-4 four home blocks, todo counts, domain rows, switch counts and rendered rows match the DTO', () => {
  const data = homeData();
  const harness = uiHarness({}, 'en', { 0: 'home', 1: ready('home', homeView(data)) });
  const { host, tree } = homeHost(harness);
  assert.equal(host.props.data, data);
  const blocks = byAttr(tree, 'data-engram-home-block');
  assert.deepEqual(blocks.map((block) => block.props['data-engram-home-block']), ['todos', 'domains', 'switches', 'anomalies']);
  assert.equal(text(one(tree, 'data-engram-home-todo-total')), String(data.todos.total));
  const todoCounts = byAttr(tree, 'data-engram-home-todo-count');
  assert.deepEqual(todoCounts.map((n) => n.props['data-engram-home-todo-count']), ['memory', 'experience', 'skill', 'rule', 'jobs']);
  assert.deepEqual(todoCounts.map((n) => n.props['data-engram-home-todo-count-value']), ['1', '2', '3', '4', '2']);
  for (const [index, key] of ['memory', 'experience', 'skill', 'rule', 'jobs'].entries()) {
    assert.ok(text(todoCounts[index]).includes(String(data.todos.counts[key])));
  }
  const domainRows = byAttr(tree, 'data-engram-home-domain');
  assert.deepEqual(domainRows.map((n) => n.props['data-engram-home-domain']), ['memory', 'experience', 'skill', 'rule']);
  for (const row of domainRows) {
    const key = row.props['data-engram-home-domain']; const dto = data.domains[key];
    assert.equal(row.props['data-engram-home-domain-total'], String(dto.total));
    assert.equal(row.props['data-engram-home-domain-active'], String(dto.active));
    assert.equal(row.props['data-engram-home-domain-pending'], String(dto.pending));
    assert.ok(text(row).includes(String(dto.total)), key + ' total is shown');
    assert.ok(text(row).includes(String(dto.active)) && text(row).includes(String(dto.pending)), key + ' active/pending shown');
  }
  const switchCounts = byAttr(tree, 'data-engram-home-switch-count');
  assert.deepEqual(switchCounts.map((n) => n.props['data-engram-home-switch-count']), ['total', 'enabled', 'disabled', 'overridden']);
  assert.deepEqual(switchCounts.map((n) => n.props['data-engram-home-switch-count-value']), ['58', '41', '17', '3']);
  assert.deepEqual(byAttr(tree, 'data-engram-home-switch').map((n) => n.props['data-engram-home-switch']), data.switches.criticalOff.map((entry) => entry.id));
  const todoRows = byAttr(tree, 'data-engram-home-todo-row');
  assert.equal(todoRows.length, data.todos.items.length);
  for (const [index, item] of data.todos.items.entries()) {
    const row = todoRows[index];
    assert.equal(row.props['data-engram-home-todo-row'], item.id);
    assert.equal(row.props['data-engram-home-todo-kind'], item.kind);
    assert.equal(row.props['data-engram-home-todo-reason'], item.reason);
    assert.ok(text(row).includes(item.title), 'todo title is rendered');
    assert.ok(text(row).includes(label(harness, 'home.todo.reason.' + item.reason)), 'reason copy is rendered');
  }
});

test('VC-HOME-5 empty home offers two entry buttons, loading hides old numbers, error retries home and refreshError shows stale copy', async () => {
  const emptyHarness = uiHarness({}, 'en', { 0: 'home', 1: ready('home', homeView(emptyData())) });
  let { host, tree } = homeHost(emptyHarness);
  const todoEmpty = one(tree, 'data-engram-home-todo-empty');
  assert.ok(todoEmpty); assert.equal(text(todoEmpty), label(emptyHarness, 'home.todo.empty'));
  const domainsEmpty = one(tree, 'data-engram-home-domains-empty');
  assert.ok(domainsEmpty); assert.equal(text(domainsEmpty), label(emptyHarness, 'home.domains.empty'));
  for (const row of byAttr(tree, 'data-engram-home-domain')) {
    assert.equal(row.props['data-engram-home-domain-total'], '0');
    assert.equal(row.props['data-engram-home-domain-active'], '0');
    assert.equal(row.props['data-engram-home-domain-pending'], '0');
    assert.ok(text(row).includes('0'));
  }
  const openInbox = one(tree, 'data-engram-home-open-inbox'); const openSkills = one(tree, 'data-engram-home-open-skills');
  assert.ok(openInbox); assert.ok(openSkills);
  assert.equal(openInbox.type, 'button'); assert.equal(openSkills.type, 'button');
  openInbox.props.onClick();
  assert.equal(emptyHarness.states[0], 'inbox', 'open inbox jumps to the inbox tab');
  const skillHarness = uiHarness({}, 'en', { 0: 'home', 1: ready('home', homeView(emptyData())) });
  const skillTree = homeHost(skillHarness).tree;
  one(skillTree, 'data-engram-home-open-skills').props.onClick();
  assert.equal(skillHarness.states[0], 'skill-manager');
  // Loading state uses the home skeleton and shows no old numbers.
  const loadingHarness = uiHarness({}, 'en', { 0: 'home', 1: { status: 'loading', view: null, error: null, tab: 'home', refreshing: false, refreshError: null } });
  tree = loadingHarness.renderPage();
  const skeleton = one(tree, 'data-engram-loading', 'home');
  assert.ok(skeleton);
  assert.equal(tree.some((n) => n.props && n.props['data-engram-home-todo-total'] !== undefined), false);
  assert.equal(tree.some((n) => n.type && n.type.name === 'HomePanel'), false);
  // Error then retry requests home again and renders the overview.
  let attempts = 0; const attemptsCalls = [];
  const flaky = async (url) => { attemptsCalls.push(String(url)); attempts += 1; if (attempts === 1) return { ok: false, status: 500, json: async () => ({ ok: false, error: 'first load broke' }) }; return { ok: true, status: 200, json: async () => ({ ok: true, view: homeView() }) }; };
  const errorHarness = uiHarness({ fetch: flaky });
  tree = errorHarness.renderPage(); errorHarness.commit(); await errorHarness.settle(); tree = errorHarness.renderPage();
  const viewError = one(tree, 'data-engram-view-error'); assert.ok(viewError);
  assert.ok(text(viewError).includes('first load broke'));
  assert.equal(tree.some((n) => n.type && n.type.name === 'HomePanel'), false);
  const retry = tree.find((n) => n.type === 'button' && text(n) === 'Try again'); assert.ok(retry, 'error view has a retry button');
  retry.props.onClick();
  tree = errorHarness.renderPage(); errorHarness.commit(); await errorHarness.settle(); tree = errorHarness.renderPage();
  assert.deepEqual(attemptsCalls, ['engram-api/view?name=home', 'engram-api/view?name=home']);
  assert.ok(tree.some((n) => n.type && n.type.name === 'HomePanel'));
  // Ready with refreshError keeps old data and shows both the stale copy and the refresh banner retry.
  let refreshAttempt = 0;
  const refreshCalls = [];
  const refreshFetch = async (url) => { refreshCalls.push(String(url)); refreshAttempt += 1; if (refreshAttempt === 2) throw new Error('refresh network down'); return { ok: true, status: 200, json: async () => ({ ok: true, view: homeView() }) }; };
  const refreshHarness = uiHarness({ fetch: refreshFetch });
  tree = refreshHarness.renderPage(); refreshHarness.commit(); await refreshHarness.settle(); tree = refreshHarness.renderPage();
  // Issue one real refresh now.
  const refreshButton = tree.find((n) => n.type === 'button' && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-refresh'));
  assert.ok(refreshButton);
  refreshButton.props.onClick();
  tree = refreshHarness.renderPage(); refreshHarness.commit(); await refreshHarness.settle(); tree = refreshHarness.renderPage();
  assert.equal(refreshHarness.states[1].status, 'ready');
  assert.equal(refreshHarness.states[1].refreshError, 'refresh network down');
  const banner = one(tree, 'data-engram-refresh-error'); assert.ok(banner);
  const bannerRetry = one(tree, 'data-engram-refresh-retry'); assert.ok(bannerRetry);
  const refreshHost = tree.find((n) => n.type && n.type.name === 'HomePanel'); assert.ok(refreshHost);
  const refreshTree = refreshHarness.renderChild(refreshHost);
  const stale = one(refreshTree, 'data-engram-home-stale', 'true'); assert.ok(stale);
  assert.ok(text(stale).includes('refresh network down'));
  assert.ok(one(refreshTree, 'data-engram-home-todo-total'));
  bannerRetry.props.onClick();
  tree = refreshHarness.renderPage(); refreshHarness.commit(); await refreshHarness.settle(); tree = refreshHarness.renderPage();
  assert.equal(refreshHarness.states[1].refreshError, null);
  assert.equal(one(tree, 'data-engram-refresh-error'), undefined);
});

test('VC-HOME-6 switch summary, buttons-only jumps, busy disabled, critical switch focuses controls and open-all clears focus', async () => {
  const data = homeData();
  const harness = uiHarness({}, 'en', { 0: 'home', 1: ready('home', homeView(data)) });
  const { page, host, tree } = homeHost(harness);
  const rows = byAttr(tree, 'data-engram-home-switch');
  assert.equal(rows.length, data.switches.criticalOff.length);
  for (const [index, entry] of data.switches.criticalOff.entries()) {
    const row = rows[index];
    assert.equal(row.props['data-engram-home-switch'], entry.id);
    assert.equal(row.type, 'button');
    assert.ok(text(row).includes(entry.title));
    assert.ok(text(row).includes(label(harness, 'controls.state.' + entry.state)), 'switch state copy is rendered');
  }
  assert.equal(tree.some((n) => n.props && n.props.role === 'switch'), false, 'overview never renders role=switch');
  assert.equal(tree.some((n) => n.props && String(n.props['data-engram-command'] || '').length > 0), false, 'overview carries no control command attributes');
  for (const attr of ['data-engram-home-todo-row', 'data-engram-home-switch', 'data-engram-home-open-inbox', 'data-engram-home-open-skills', 'data-engram-home-open-controls', 'data-engram-home-open-trace', 'data-engram-home-anomaly-jump']) {
    const nodes = byAttr(tree, attr);
    assert.ok(nodes.length > 0, attr + ' exists');
    assert.ok(nodes.every((n) => n.type === 'button'), attr + ' entries are buttons');
  }
  const busyTree = harness.renderChild({ ...host, props: { ...host.props, busy: true } });
  const busyButtons = busyTree.filter((n) => n.type === 'button');
  assert.ok(busyButtons.length > 0);
  assert.ok(busyButtons.every((n) => n.props.disabled === true), 'every home action is disabled while busy');
  // Clicking a critical switch navigates to controls with focus and fetches the controls view.
  const router = viewRouter({ home: homeView(), controls: controlsView() });
  const flow = uiHarness({ fetch: router.fetch });
  let flowTree = flow.renderPage(); flow.commit(); await flow.settle(); flowTree = flow.renderPage();
  const flowHost = flowTree.find((n) => n.type && n.type.name === 'HomePanel'); assert.ok(flowHost);
  const flowHome = flow.renderChild(flowHost);
  const switchRow = one(flowHome, 'data-engram-home-switch', 'memory.review'); assert.ok(switchRow);
  switchRow.props.onClick();
  assert.equal(flow.states[0], 'controls');
  assert.equal(flow.states[7].tab, 'controls'); assert.equal(flow.states[7].switchId, 'memory.review');
  flowTree = flow.renderPage(); flow.commit(); await flow.settle(); flowTree = flow.renderPage();
  assert.deepEqual(viewCalls(router.calls), ['engram-api/view?name=home', 'engram-api/view?name=controls']);
  assert.equal(flowTree.some((n) => n.type && n.type.name === 'HomePanel'), false);
  const controlsHost = flowTree.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(controlsHost);
  assert.equal(controlsHost.props.focusId, 'memory.review');
  // Open-all controls jumps without focus.
  const allRouter = viewRouter({ home: homeView(), controls: controlsView() });
  const allFlow = uiHarness({ fetch: allRouter.fetch });
  allFlow.renderPage(); allFlow.commit(); await allFlow.settle();
  let allTree = allFlow.renderPage();
  let allHome = allFlow.renderChild(allTree.find((n) => n.type && n.type.name === 'HomePanel'));
  one(allHome, 'data-engram-home-open-controls').props.onClick();
  assert.equal(allFlow.states[0], 'controls');
  assert.equal(allFlow.states[7], null, 'open-all clears any pending tab focus');
  allFlow.renderPage(); allFlow.commit(); await allFlow.settle(); allTree = allFlow.renderPage();
  assert.deepEqual(viewCalls(allRouter.calls), ['engram-api/view?name=home', 'engram-api/view?name=controls']);
  const plainControls = allTree.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(plainControls);
  assert.equal(plainControls.props.focusId, null);
  const plainTree = allFlow.renderChild(plainControls);
  assert.equal(plainTree.some((n) => n.props && n.props['data-engram-switch-focus'] === 'true'), false);
  assert.equal(plainTree.some((n) => walk(n).some((child) => child.props && child.props.autoFocus === true)), false);
});

test('VC-HOME-6 focus forces collapsed target groups open, marks the target row, autofocuses its switch and clears on manual collapse', () => {
  const harness = uiHarness({}, 'en', { 0: 'controls', 1: ready('controls', controlsView()) });
  let page = harness.renderPage();
  let host = page.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  let panel = harness.renderChild(host);
  const groupOf = (tree, groupPath) => tree.find((n) => n.props && n.props['data-engram-switch-group'] === groupPath);
  const targetGroup = groupOf(panel, '知识处理/记忆/复核'); assert.ok(targetGroup);
  targetGroup.props.onToggle({ currentTarget: { open: false }, target: { open: false } });
  panel = harness.renderChild(host);
  assert.equal(groupOf(panel, '知识处理/记忆/复核').props.open, false);
  assert.equal(groupOf(panel, '知识处理/记忆/复核').props['aria-expanded'], 'false');
  assert.equal(panel.some((n) => n.props && n.props['data-engram-switch'] === 'memory.review'), false, 'row is hidden while the group is manually collapsed');
  // A pending tab focus is applied on the next render.
  harness.states[7] = { tab: 'controls', switchId: 'memory.review' };
  page = harness.renderPage();
  host = page.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  assert.equal(host.props.focusId, 'memory.review');
  panel = harness.renderChild(host);
  for (const groupPath of ['知识处理', '知识处理/记忆', '知识处理/记忆/复核']) {
    const group = groupOf(panel, groupPath); assert.ok(group, groupPath + ' group exists');
    assert.equal(group.props.open, true, groupPath + ' is forced open');
    assert.equal(group.props['aria-expanded'], 'true');
  }
  const targetRow = panel.find((n) => n.props && n.props['data-engram-switch'] === 'memory.review'); assert.ok(targetRow);
  assert.equal(targetRow.props['data-engram-switch-focus'], 'true');
  const targetSwitch = walk(targetRow).find((n) => n.props && n.props.role === 'switch'); assert.ok(targetSwitch);
  assert.equal(targetSwitch.props.autoFocus, true);
  const otherRows = panel.filter((n) => n.props && n.props['data-engram-switch'] && n.props['data-engram-switch'] !== 'memory.review');
  assert.ok(otherRows.length > 0);
  for (const row of otherRows) {
    assert.notEqual(row.props['data-engram-switch-focus'], 'true', 'other rows carry no focus marker');
    const sw = walk(row).find((n) => n.props && n.props.role === 'switch');
    assert.notEqual(sw.props.autoFocus, true, 'only the focused row autofocuses');
  }
  // Collapsing a group on the focus path consumes the pending focus.
  groupOf(panel, '知识处理/记忆/复核').props.onToggle({ currentTarget: { open: false }, target: { open: false } });
  assert.equal(harness.states[7], null, 'onFocusConsumed clears tabFocus');
  page = harness.renderPage();
  host = page.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  assert.equal(host.props.focusId, null);
  panel = harness.renderChild(host);
  assert.equal(groupOf(panel, '知识处理/记忆/复核').props.open, false);
  assert.equal(panel.some((n) => n.props && n.props['data-engram-home']), false);
});

test('VC-HOME-7 anomalies empty copy, unavailable jobs, job/run details and runtime-trace jumps', () => {
  const zhHarness = uiHarness({}, 'zh', { 0: 'home', 1: ready('home', homeView(homeData({ anomalies: { total: 0, jobs: { status: 'ready', failed: [] }, items: [] } }))) });
  let { tree } = homeHost(zhHarness);
  assert.equal(zhHarness.dicts.get('engram').zh['home.anomalies.none'], '无异常。');
  const emptyCopy = one(tree, 'data-engram-home-anomaly-empty'); assert.ok(emptyCopy);
  assert.equal(text(emptyCopy), '无异常。');
  assert.equal(one(tree, 'data-engram-home-anomalies').props['data-engram-home-anomalies'], '0');
  const unavailableData = homeData({
    todos: { total: 0, counts: { memory: 0, experience: 0, skill: 0, rule: 0, jobs: null }, items: [] },
    anomalies: { total: 0, jobs: { status: 'unavailable', failed: [] }, items: [] },
  });
  const unavailableHarness = uiHarness({}, 'en', { 0: 'home', 1: ready('home', homeView(unavailableData)) });
  tree = homeHost(unavailableHarness).tree;
  const jobsNode = one(tree, 'data-engram-home-jobs', 'unavailable'); assert.ok(jobsNode);
  assert.ok(text(jobsNode).includes(label(unavailableHarness, 'home.anomalies.jobsUnavailable')));
  assert.equal(one(tree, 'data-engram-home-anomaly-empty'), undefined, 'unavailable jobs never claim there are no anomalies');
  assert.ok(one(tree, 'data-engram-home-jobs-unavailable'), 'todo area notes jobs are unavailable');
  assert.equal(one(tree, 'data-engram-home-todo-count', 'jobs').props['data-engram-home-todo-count-value'], '—');
  // Two anomalies: one job and one failed run, rendered as details with summary and jump.
  const data = homeData();
  const harness = uiHarness({}, 'en', { 0: 'home', 1: ready('home', homeView(data)) });
  ({ tree } = homeHost(harness));
  assert.equal(one(tree, 'data-engram-home-anomalies').props['data-engram-home-anomalies'], '2');
  const details = tree.filter((n) => n.type === 'details' && n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-home-anomaly'));
  assert.deepEqual(details.map((n) => n.props['data-engram-home-anomaly']), ['job:j1', 'run:r1']);
  const jobDetails = details[0]; const jobSummary = walk(jobDetails).find((n) => n.type === 'summary'); assert.ok(jobSummary);
  assert.ok(text(jobSummary).includes('job exploded'), 'job summary carries the last error message');
  assert.ok(text(jobDetails).includes('jobId: j1'));
  assert.ok(text(jobDetails).includes(label(harness, 'home.anomalies.nextStep')));
  const runDetails = details[1]; const runSummary = walk(runDetails).find((n) => n.type === 'summary'); assert.ok(runSummary);
  assert.ok(text(runSummary).includes('run exploded'), 'run summary carries the failure message');
  assert.ok(text(runDetails).includes('runId: r1'));
  assert.ok(text(runDetails).includes(label(harness, 'home.anomalies.nextStep')));
  const jumps = byAttr(tree, 'data-engram-home-anomaly-jump');
  assert.equal(jumps.length, 2);
  assert.ok(jumps.every((n) => n.type === 'button'));
  jumps[0].props.onClick();
  assert.equal(harness.states[0], 'runtime-trace');
  harness.states[0] = 'home';
  jumps[1].props.onClick();
  assert.equal(harness.states[0], 'runtime-trace');
  // Other anomaly rows are details/summary controls, never fake buttons.
  assert.ok(jobDetails.children.some((child) => child && child.type === 'summary'));
});

test('VC-HOME-7 command failure survives switching to home, shows client-error=command, and dismisses', async () => {
  const router = viewRouter({ home: homeView(), controls: controlsView() }, {
    command: () => ({ ok: false, status: 400, json: async () => ({ ok: false, error: 'command denied: fake' }) }),
  });
  const harness = uiHarness({ fetch: router.fetch }, 'en', { 0: 'controls', 1: ready('controls', controlsView()) });
  let tree = harness.renderPage();
  let host = tree.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(host);
  let panel = harness.renderChild(host);
  const row = panel.find((n) => n.props && n.props['data-engram-switch'] === 'memory.review'); assert.ok(row);
  const toggle = walk(row).find((n) => n.props && n.props.role === 'switch'); assert.ok(toggle);
  await toggle.props.onClick();
  await harness.settle();
  assert.equal(harness.states[8].kind, 'command');
  assert.equal(harness.states[8].action, 'controls.setEnabled');
  assert.equal(harness.states[8].tab, 'controls');
  assert.ok(harness.states[8].message.includes('command denied: fake'));
  tree = harness.renderPage();
  const homeTab = tree.find((n) => n.props && n.props.role === 'tab' && text(n) === 'Overview'); assert.ok(homeTab);
  homeTab.props.onClick();
  assert.equal(harness.states[0], 'home');
  assert.ok(harness.states[8], 'selectWorkbench does not discard the last failure');
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  host = tree.find((n) => n.type && n.type.name === 'HomePanel'); assert.ok(host);
  panel = harness.renderChild(host);
  const clientError = one(panel, 'data-engram-home-client-error', 'command'); assert.ok(clientError);
  const failureText = one(panel, 'data-engram-home-failure-text'); assert.ok(failureText);
  assert.ok(text(failureText).includes('controls.setEnabled'));
  assert.ok(text(failureText).includes('command denied: fake'));
  const stale = one(panel, 'data-engram-home-failure-stale', 'controls'); assert.ok(stale);
  assert.ok(text(stale).includes(label(harness, 'workbench.controls')));
  const dismiss = one(panel, 'data-engram-home-dismiss-failure'); assert.ok(dismiss);
  assert.equal(dismiss.type, 'button');
  dismiss.props.onClick();
  tree = harness.renderPage();
  host = tree.find((n) => n.type && n.type.name === 'HomePanel'); assert.ok(host);
  panel = harness.renderChild(host);
  assert.equal(one(panel, 'data-engram-home-client-error', 'command'), undefined);
  assert.equal(one(panel, 'data-engram-home-failure-text'), undefined);
});

test('VC-HOME-7 refresh failure keeps old data, records client-error=refresh and refreshBanner retry recovers', async () => {
  let mode = 'ok'; const calls = [];
  const fetch = async (url) => { calls.push(String(url)); if (mode === 'fail') throw new Error('refresh network down'); return { ok: true, status: 200, json: async () => ({ ok: true, view: homeView() }) }; };
  const harness = uiHarness({ fetch }, 'en');
  let tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.equal(harness.states[1].status, 'ready');
  mode = 'fail';
  const refresh = tree.find((n) => n.type === 'button' && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-refresh')); assert.ok(refresh);
  refresh.props.onClick();
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.deepEqual(calls, ['engram-api/view?name=home', 'engram-api/view?name=home']);
  assert.equal(harness.states[1].status, 'ready', 'old data survives a refresh failure');
  assert.equal(harness.states[1].refreshError, 'refresh network down');
  assert.equal(harness.states[8].kind, 'refresh');
  assert.equal(harness.states[8].tab, 'home');
  assert.ok(harness.states[8].message.includes('refresh network down'));
  const banner = one(tree, 'data-engram-refresh-error'); assert.ok(banner);
  assert.ok(text(banner).includes('refresh network down'));
  let host = tree.find((n) => n.type && n.type.name === 'HomePanel'); assert.ok(host);
  let panel = harness.renderChild(host);
  assert.ok(one(panel, 'data-engram-home-stale', 'true'));
  assert.ok(one(panel, 'data-engram-home-client-error', 'refresh'));
  assert.ok(one(panel, 'data-engram-home-todo-total'));
  assert.equal(one(panel, 'data-engram-home-failure-stale', 'home'), undefined, 'a home refresh failure is not shown as stale from another tab');
  mode = 'ok';
  one(tree, 'data-engram-refresh-retry').props.onClick();
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.deepEqual(calls, ['engram-api/view?name=home', 'engram-api/view?name=home', 'engram-api/view?name=home']);
  assert.equal(harness.states[1].refreshError, null);
  assert.equal(one(tree, 'data-engram-refresh-error'), undefined);
  host = tree.find((n) => n.type && n.type.name === 'HomePanel'); assert.ok(host);
  panel = harness.renderChild(host);
  assert.equal(one(panel, 'data-engram-home-stale', 'true'), undefined);
});

test('VC-HOME-8 disabled home redirects to controls and fetches it, controls-off stays put, manual re-entry redirects again', async () => {
  const disabledHome = { enabled: false, view: 'home', data: null, reason: 'disabled by feature switch' };
  const router = viewRouter({ home: disabledHome, controls: controlsView() });
  const harness = uiHarness({ fetch: router.fetch });
  let tree = harness.renderPage(); harness.commit(); await harness.settle();
  assert.equal(harness.states[0], 'controls', 'disabled home falls back to controls');
  tree = harness.renderPage(); harness.commit(); await harness.settle(); tree = harness.renderPage();
  assert.deepEqual(viewCalls(router.calls), ['engram-api/view?name=home', 'engram-api/view?name=controls']);
  assert.equal(harness.states[0], 'controls');
  assert.equal(tree.some((n) => n.type && n.type.name === 'HomePanel'), false, 'HomePanel is never rendered for a disabled home');
  const controlsHost = tree.find((n) => n.type && n.type.name === 'ControlsPanel'); assert.ok(controlsHost);
  // Both home and controls disabled: stay on controls with the self-disabled copy, no loop.
  const disabledBoth = viewRouter({ home: disabledHome, controls: { enabled: false, view: 'controls', data: null, reason: 'disabled by feature switch' } });
  const both = uiHarness({ fetch: disabledBoth.fetch });
  both.renderPage(); both.commit(); await both.settle();
  assert.equal(both.states[0], 'controls');
  both.renderPage(); both.commit(); await both.settle();
  const bothTree = both.renderPage();
  assert.deepEqual(viewCalls(disabledBoth.calls), ['engram-api/view?name=home', 'engram-api/view?name=controls']);
  assert.equal(both.states[0], 'controls');
  assert.equal(one(bothTree, 'data-engram-view-disabled', 'controls') !== undefined, true);
  assert.ok(walk(bothTree).some((n) => n.type === 'p' && text(n).includes(label(both, 'wb.disabled.self'))), 'controls shows the self-disabled message');
  // Manual click on Overview while home is disabled redirects to controls as well.
  const manual = viewRouter({ home: disabledHome, controls: controlsView() });
  const manualHarness = uiHarness({ fetch: manual.fetch }, 'en', { 0: 'knowledge-tree', 1: ready('knowledge-tree', { enabled: true, view: 'knowledge-tree', data: { generatedAt: 'x', themes: [], edges: [] } }) });
  tree = manualHarness.renderPage();
  const overview = tree.find((n) => n.props && n.props.role === 'tab' && text(n) === 'Overview'); assert.ok(overview);
  overview.props.onClick();
  assert.equal(manualHarness.states[0], 'home');
  tree = manualHarness.renderPage(); manualHarness.commit(); await manualHarness.settle();
  assert.equal(manualHarness.states[0], 'controls');
  tree = manualHarness.renderPage(); manualHarness.commit(); await manualHarness.settle(); tree = manualHarness.renderPage();
  assert.deepEqual(viewCalls(manual.calls), ['engram-api/view?name=home', 'engram-api/view?name=controls']);
  assert.ok(tree.some((n) => n.type && n.type.name === 'ControlsPanel'));
  // Other old tabs keep the original disabled empty state with a go-to-controls button.
  for (const tab of ['knowledge-tree', 'inbox', 'skill-manager', 'runtime-trace']) {
    const old = uiHarness({}, 'en', { 0: tab, 1: ready(tab, { enabled: false, view: tab, data: null, reason: 'disabled by feature switch' }) });
    const oldTree = old.renderPage();
    assert.ok(one(oldTree, 'data-engram-view-disabled', tab), tab + ' disabled view');
    const goto = one(oldTree, 'data-engram-open-controls');
    assert.ok(goto, tab + ' offers go-to-controls');
    assert.ok(text(goto).length > 0);
    assert.equal(oldTree.some((n) => n.type && n.type.name === 'HomePanel'), false);
  }
  const self = uiHarness({}, 'en', { 0: 'controls', 1: ready('controls', { enabled: false, view: 'controls', data: null, reason: 'disabled by feature switch' }) });
  const selfTree = self.renderPage();
  assert.ok(one(selfTree, 'data-engram-view-disabled', 'controls'));
  assert.ok(walk(selfTree).some((n) => n.type === 'p' && text(n).includes(label(self, 'wb.disabled.self'))));
  assert.equal(one(selfTree, 'data-engram-open-controls'), undefined, 'disabled controls does not point back to itself');
});

test('VC-HOME-9 injected CSS and new copy constraints, four equal columns, tabular numerals and no raw colors', () => {
  const react = { createElement(type, props, ...children) { return { type, props: props ?? {}, children }; }, useState(value) { return [value, () => {}]; } };
  const { plugin } = loadModule(react);
  const { ctx, regs, dicts } = fakeCtx();
  plugin.apply(ctx);
  const tree = walk(regs.find((r) => r.owner === 'main').value.component());
  const css = tree.find((n) => n.type === 'style').children.join('');
  assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(css), false, 'no literal hex/rgba colors in the injected stylesheet');
  assert.ok(css.includes('[data-engram-client] .wb-home-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: var(--eng-s3); align-items: start; min-width: 0; }'), 'four equal home columns');
  assert.ok(css.includes('@media (max-width: 980px) { [data-engram-client] .wb-home-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }'), 'two columns at <=980px');
  const ruleBodies = [];
  const rulePattern = /\.wb-home[^{}]*\{([^{}]*)\}/g;
  let match;
  while ((match = rulePattern.exec(css))) {
    const body = match[1];
    ruleBodies.push({ selector: match[0].slice(0, match[0].indexOf('{')), body });
    for (const sizeMatch of body.matchAll(/font-size:\s*([\d.]+)px/g)) assert.ok(Number(sizeMatch[1]) >= 12, 'font-size >= 12px: ' + match[0]);
    for (const sizeMatch of body.matchAll(/font-size:\s*var\(--eng-fs-([a-z-]+)\)/g)) assert.ok(sizeMatch[1] !== 'caption', 'home text stays at least 12px via token: ' + sizeMatch[1]);
    for (const radiusMatch of body.matchAll(/border-radius:\s*([\d.]+)px/g)) assert.ok(Number(radiusMatch[1]) <= 16, 'home radius <= 16px: ' + match[0]);
    for (const radiusMatch of body.matchAll(/border-radius:\s*(?:[^;]*?)var\(--eng-r-([a-z0-9]+)\)/g)) assert.ok(['xs', 'sm', 'md', 'lg', 'xl', '2xl'].includes(radiusMatch[1]), 'home radius stays <= 2xl via token: ' + radiusMatch[1]);
    assert.equal(/#[0-9a-f]{3,8}\b|rgba?\(/i.test(body), false, 'no literal colors in home rule');
  }
  assert.ok(ruleBodies.length >= 15, 'home rules are present');
  const bodyOf = (fragment) => ruleBodies.find((rule) => rule.selector.includes(fragment));
  const grid = bodyOf('.wb-home-grid'); assert.ok(grid);
  assert.match(grid.body, /grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/);
  const row = bodyOf('.wb-home-row'); assert.ok(row);
  assert.match(row.body, /flex-wrap:\s*wrap/); assert.match(row.body, /min-width:\s*0/);
  for (const fragment of ['.wb-home-number', '.wb-home-count', '.wb-home-domain-meta', '.wb-home-row-meta']) {
    const rule = bodyOf(fragment); assert.ok(rule, fragment); assert.match(rule.body, /font-variant-numeric:\s*tabular-nums/, fragment + ' uses tabular numerals');
  }
  const card = bodyOf('.wb-home-card'); assert.ok(card);
  assert.match(card.body, /padding:\s*var\(--eng-s3\)/); assert.match(card.body, /border-radius:\s*var\(--eng-r-xl\)/); assert.match(card.body, /color-mix\(/);
  assert.ok(/\.engram-tabs\s*\{[^}]*overflow-x:\s*auto/.test(css), 'tab strip still scrolls horizontally');
  assert.ok(css.includes('@media (max-width: 760px)') && css.includes('min-width: 88px'), 'narrow tabs keep their minimum width');
  // New copy: paired en/zh keys, no emoji, no exclamation marks.
  const table = dicts.get('engram'); assert.ok(table && table.en && table.zh);
  const expectedKeys = ['workbench.home', 'home.eyebrow', 'home.lead', 'home.todo.title', 'home.todo.empty', 'home.todo.jump', 'home.todo.openInbox', 'home.todo.openSkills', 'home.todo.jobs', 'home.todo.jobsUnavailable',
    'home.todo.reason.pending-review', 'home.todo.reason.draft', 'home.todo.reason.stale-draft', 'home.todo.reason.missing-evidence', 'home.todo.reason.missing-outcome', 'home.todo.reason.dead-letter', 'home.todo.reason.retrying-job',
    'home.domains.title', 'home.domains.active', 'home.domains.pending', 'home.domains.empty',
    'home.switches.title', 'home.switches.total', 'home.switches.criticalOff', 'home.switches.noneOff', 'home.switches.openAll', 'home.switches.empty',
    'home.anomalies.title', 'home.anomalies.none', 'home.anomalies.jobsUnavailable', 'home.anomalies.jobsPaused', 'home.anomalies.job', 'home.anomalies.run', 'home.anomalies.nextStep', 'home.anomalies.openTrace', 'home.anomalies.dismiss', 'home.anomalies.clientRefresh', 'home.anomalies.clientCommand', 'home.anomalies.stale'];
  const homeKeys = Object.keys(table.en).filter((key) => key.startsWith('home.')).sort();
  assert.deepEqual(homeKeys, expectedKeys.filter((key) => key.startsWith('home.')).sort());
  for (const key of expectedKeys) {
    assert.equal(typeof table.en[key], 'string', 'en ' + key); assert.ok(table.en[key].length > 0, 'en ' + key + ' non-empty');
    assert.equal(typeof table.zh[key], 'string', 'zh ' + key); assert.ok(table.zh[key].length > 0, 'zh ' + key + ' non-empty');
    for (const value of [table.en[key], table.zh[key]]) {
      assert.equal(/\p{Extended_Pictographic}/u.test(value), false, 'no emoji in ' + key + ': ' + value);
      assert.equal(/[!！]/.test(value), false, 'no exclamation mark in ' + key + ': ' + value);
    }
  }
  assert.equal(table.zh['home.anomalies.none'], '无异常。');
  assert.equal(table.en['home.anomalies.dismiss'], 'Dismiss');
  assert.equal(table.zh['home.anomalies.dismiss'], '知道了');
});