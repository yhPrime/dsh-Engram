// M7.1 B: real runtime HTTP view, actual InboxPanel rules mode, confirmation/retirement and host command mapping.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { createEngramRuntime } from '../src/index.js';
import { createViewResource, createCommandHandler, ENGRAM_VIEW_PATH, ENGRAM_COMMAND_PATH } from '../host-plugin-core.js';
import { ruleConfirmationDigest, readRuleActivationConfirmation } from 'engram-contracts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

function createFarm(t) {
  const roots = []; const runtimes = [];
  t.after(async () => {
    for (const runtime of runtimes.reverse()) { try { await runtime.dispose(); } catch { /* best effort */ } }
    for (const root of roots) { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 60 }); } catch { /* best effort */ } }
  });
  return {
    root(prefix = 'engram-m71b-') { const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); roots.push(root); return root; },
    track(runtime) { runtimes.push(runtime); return runtime; },
  };
}
function seedRuleCandidate(store, seq, { candidateId, data, canonicalKey }) {
  const sessionId = 'm71b-rules';
  const eventId = sessionId + ':' + seq;
  const occurredAt = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, occurredAt, 'user.message', 'user', 'raw/events/m71b/' + seq + '.jsonl', null, null, 'turn-' + seq, 'conversation', 'c'.repeat(64), occurredAt,
  );
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, 'rule', JSON.stringify(data), 'remember', canonicalKey,
    JSON.stringify([eventId]), 'user:m71b:' + candidateId, null, 'm71b-fixture', 'm71b-fixture-v1', occurredAt,
  );
}
function requestBody(body) {
  return { method: 'POST', headers: { 'content-type': 'application/json' }, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body)); } };
}
function responseSink() {
  return { statusCode: 0, headers: null, body: '', setHeader() {}, writeHead(status, headers) { this.statusCode = status; this.headers = headers; }, end(text) { this.body = text; } };
}
async function postCommand(handler, body) {
  const res = responseSink(); await handler(requestBody(body), res);
  return { status: res.statusCode, json: JSON.parse(res.body) };
}

function loadModule(react, extra = {}) {
  let definition; const listeners = new Map();
  const window = { __ModuleLoader__: { load(d) { definition = d; } }, devicePixelRatio: 1, __listeners: listeners, addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); }, removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); } };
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
  const locale = { getSnapshot() { return snapshot; }, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    register(ns, table) { if (dicts.has(ns)) throw new Error('duplicate locale namespace ' + ns); dicts.set(ns, table); publish(); let live = true; return () => { if (!live) return; live = false; if (dicts.get(ns) === table) dicts.delete(ns); publish(); }; },
    bind(ns) { if (!bound.has(ns)) bound.set(ns, (key, params) => { const table = dicts.get(ns); const template = (table && table[active] && table[active][key]) ?? (table && table.en && table.en[key]) ?? key; return params ? String(template).replace(/\{(\w+)\}/g, (match, name) => Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match) : String(template); }); return bound.get(ns); },
    setLocale(id) { if (!['en', 'zh', 'ja'].includes(id)) throw new Error('unsupported locale ' + id); active = id; publish(); } };
  const ctx = { slots: { inject(owner, cb) { regs.push({ owner, value: cb() }); }, register(opts, component) { return { opts, component }; } }, locale, effect(fn) { effects.push(fn()); } };
  return { ctx, regs, locale, effects, dicts };
}
function walk(node) { if (Array.isArray(node)) return node.flatMap(walk); if (!node || typeof node !== 'object') return []; return [node, ...walk(node.children ?? [])]; }
function uiHarness(active, view, extra = {}, initialLocale = 'en') {
  const states = [active, { status: 'ready', view, error: null, tab: active, refreshing: false, refreshError: null }]; const setters = []; const refs = []; const pending = []; const cleanups = []; let cursor = 0; let pageHooks = 0;
  const react = {
    createElement(type, props, ...children) { return { type, props: props ?? {}, children }; },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; if (!setters[i]) setters[i] = (v) => { states[i] = typeof v === 'function' ? v(states[i]) : v; }; return [states[i], setters[i]]; },
    useRef(initial) { const i = cursor++; if (!(i in refs)) refs[i] = { current: initial }; return refs[i]; },
    useEffect(fn) { pending.push(fn); },
  };
  const { plugin } = loadModule(react, extra); const { ctx, regs, locale } = fakeCtx(initialLocale); plugin.apply(ctx); const page = regs.find((r) => r.owner === 'main').value.component;
  return { states, setters, refs, pending, react, page, locale,
    renderPage() { cursor = 0; const out = page(); pageHooks = cursor; const tree = walk(out); pending.length = 0; return tree; },
    renderChild(element) { cursor = pageHooks; pending.length = 0; return walk(element.type(element.props)); },
    commit() { for (const c of cleanups.splice(0)) c(); for (const fn of pending.splice(0)) { const c = fn(); if (typeof c === 'function') cleanups.push(c); } } };
}

function makeRule({ id = 'rule-1', state = 'draft', revision, digest = DIGEST_A, title = 'Rule title', text = 'Full rule text for review.', conditional = false, scope = 'project', environment = 'production', confirmation = null, recall = { positions: ['task-before'], text: 'Before answering, recall this rule.' } } = {}) {
  return { id, typeId: 'rule.directive', schemaVersion: 2, state, revision: revision ?? (state === 'draft' ? 1 : 2), title, text, excerpt: text.length > 240 ? text.slice(0, 240) + '…' : text, scope, environment, conditional, validFrom: '2026-12-26T00:00:00Z', validUntil: '2027-12-26T00:00:00Z', updatedAt: '2026-12-27T00:00:00.000Z', actions: state === 'draft' ? ['activate', 'retire'] : state === 'active' ? ['retire'] : [], confirmationDigest: digest, confirmation: state === 'active' ? confirmation : null, recall: state === 'draft' || state === 'active' ? recall : null, recallTier: state === 'draft' || state === 'active' ? 'large' : null, proposedRecall: null, evidence: [], supportCount: 0, conflictsWith: [], duplicateOf: null, origin: 'user-manual', approvalBlockedReasons: [] };
}
function makeView(items, capabilities = { canActivate: true, canRetire: true }) {
  const counts = { draft: 0, active: 0, superseded: 0, retired: 0 }; for (const item of items) counts[item.state] += 1;
  return { enabled: true, view: 'inbox', data: { generatedAt: '2026-12-27T00:00:00.000Z', total: 0, items: [], experience: { total: 0, items: [], sources: [] }, rules: { total: items.length, counts, state: null, items, capabilities } } };
}
function reactInbox(harness) { return () => harness.renderChild(harness.renderPage().find((n) => n.type && n.type.name === 'InboxPanel')); }
function switchToRules(harness) { let rerender = reactInbox(harness); let tree = rerender(); const tab = tree.find((n) => n.props && n.props['data-engram-inbox-tab'] === 'rules'); assert.ok(tab, 'Rules tab exists'); tab.props.onClick(); tree = rerender(); return tree; }
function setReviewerValue(harness, value) { let rerender = reactInbox(harness); let tree = rerender(); const input = tree.find((n) => n.type === 'input' && n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-reviewer')); assert.ok(input, 'rule reviewer input exists'); input.props.onChange({ target: { value } }); return rerender(); }

test('real runtime L1 auto path lands in draft only; HTTP inbox exposes rules directory and host-confirmed activation is the only path to active', async (t) => {
  const farm = createFarm(t); const rt = farm.track(await createEngramRuntime({ dataRoot: farm.root('engram-m71b-real-') }));
  rt.services.autoProduction.status(); const store = rt.services.sqliteStore;
  const token = 'm71brealtoken';
  const data = { title: 'M71 real rule title', text: 'The user requires every final answer to include ' + token + ' with a verification record.', scope: 'project', environment: 'production', recall: { positions: ['task-before'], text: 'Before a final answer, include the required token and verification record.' } };
  seedRuleCandidate(store, 1, { candidateId: 'm71b-real', data, canonicalKey: 'rule:m71b:real' });
  const report = rt.services.graphOrganize.organize({ limit: 10 });
  assert.equal(report.status, 'ok'); assert.equal(report.active, 0); assert.equal(report.draft, 1);
  let node = rt.services.gamGraph.getNode('auto:m71b-real'); assert.ok(node); assert.equal(node.state, 'draft'); assert.equal(node.typeId, 'rule.directive');
  assert.equal(Object.hasOwn(node.data, 'recall'), false, 'auto candidate never persists effective recall');
  assert.deepEqual(node.data.proposedRecall, data.recall);
  assert.equal(rt.services.disclosureGate.find(token).results.length, 0, 'draft must not become recallable before confirmation');
  node = rt.services.rulePack.capture({ ...node.data, nodeId: node.id, expectedRevision: node.revision, recall: data.recall }, { actor: 'ui:inbox', reason: 'ui:rule.capture' });
  assert.equal(node.state, 'draft'); assert.deepEqual(node.data.recall, data.recall);
  const digest = ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
  const viewRoute = createViewResource({ getRuntime: async () => rt });
  const getView = async (name) => { const res = await viewRoute(new Request('http://local' + ENGRAM_VIEW_PATH + '?name=' + name)); assert.equal(res.status, 200); return (await res.json()).view; };
  let view = await getView('inbox');
  assert.equal(view.data.rules.total, 1); assert.deepEqual(view.data.rules.counts, { draft: 1, active: 0, superseded: 0, retired: 0 });
  let item = view.data.rules.items[0]; assert.equal(item.id, node.id); assert.equal(item.state, 'draft'); assert.equal(item.confirmationDigest, digest); assert.equal(item.confirmation, null); assert.equal(item.text, data.text); assert.deepEqual(item.actions, ['activate', 'retire']);
  const again = await getView('inbox'); assert.deepEqual(again.data.rules, view.data.rules, 'refresh returns the same server truth');
  const handler = createCommandHandler({ getRuntime: async () => rt });
  const result = await postCommand(handler, { action: 'rule.activate', input: { nodeId: node.id, expectedRevision: node.revision, reviewer: 'alice', confirmationDigest: digest, actor: 'spoofed', reason: 'spoofed' } });
  assert.equal(result.status, 200); assert.equal(result.json.ok, true);
  const active = rt.services.gamGraph.getNode(node.id); assert.equal(active.state, 'active');
  const reviews = rt.services.governance.listReviews({ nodeId: node.id }).filter((review) => review.decision === 'approve');
  assert.equal(reviews.length, 1); assert.equal(reviews[0].reviewer, 'alice');
  const env = readRuleActivationConfirmation(reviews[0].note); assert.ok(env); assert.equal(env.confirmedVia, 'ui:inbox', 'host context actor wins over spoofed body actor'); assert.equal(env.draftRevision, node.revision);
  view = await getView('inbox'); assert.deepEqual(view.data.rules.counts, { draft: 0, active: 1, superseded: 0, retired: 0 });
  item = view.data.rules.items[0]; assert.equal(item.state, 'active'); assert.deepEqual(item.actions, ['retire']); assert.equal(item.confirmationDigest, digest);
  assert.deepEqual(item.confirmation, { reviewer: 'alice', confirmedAt: reviews[0].createdAt, draftRevision: node.revision });
  const controls = await getView('controls');
  assert.equal(Object.hasOwn(controls.data, 'rules'), false); assert.ok(Array.isArray(controls.data.switches));
});

test('actual InboxPanel rules mode shows four-state rows, full details, counts, reviewer gate and filters', () => {
  const draft = makeRule({ id: 'draft-1', state: 'draft', revision: 4, conditional: true, text: 'Line one full rule.\nLine two complete.' });
  const active = makeRule({ id: 'active-1', state: 'active', revision: 5, title: 'Active rule', text: 'Active full text.', confirmation: { reviewer: 'bob', confirmedAt: '2026-12-27T01:02:03.000Z', draftRevision: 4 } });
  const superseded = makeRule({ id: 'sup-1', state: 'superseded', revision: 2 }); const retired = makeRule({ id: 'ret-1', state: 'retired', revision: 2 });
  const harness = uiHarness('inbox', makeView([draft, active, superseded, retired]));
  const rerender = reactInbox(harness);
  let tree = rerender();
  const tab = tree.find((n) => n.props && n.props['data-engram-inbox-tab'] === 'rules'); assert.ok(tab); assert.ok(tab.children.join(' ').includes('4'));
  tree = switchToRules(harness);
  for (const id of ['draft-1', 'active-1', 'sup-1', 'ret-1']) assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-row'] === id), 'row ' + id);
  const draftChip = tree.find((n) => n.props && n.props['data-engram-rule-filter'] === 'draft'); assert.ok(draftChip.children.join(' ').includes('1'));
  const draftRow = tree.find((n) => n.props && n.props['data-engram-rule-row'] === 'draft-1'); draftRow.props.onClick(); tree = rerender();
  const detail = tree.find((n) => n.props && n.props['data-engram-rule-detail'] === 'draft-1'); assert.ok(detail);
  assert.ok(JSON.stringify(detail).includes('Line one full rule.') && JSON.stringify(detail).includes('Line two complete.'));
  assert.ok(JSON.stringify(detail).includes('Conditional rule')); assert.ok(JSON.stringify(detail).includes('Scope: project')); assert.ok(JSON.stringify(detail).includes('Environment: production'));
  assert.equal(tree.find((n) => n.props && n.props['data-engram-rule-state'] === 'draft' && n.props['data-engram-rule-detail'] === 'draft-1').props['data-engram-rule-detail-digest'], DIGEST_A);
  let open = tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'draft-1'); assert.ok(open); assert.equal(open.props.disabled, true, 'empty reviewer disables confirmation'); assert.ok(JSON.stringify(tree).includes('Enter reviewer first'));
  const input = tree.find((n) => n.type === 'input' && n.props && Object.prototype.hasOwnProperty.call(n.props, 'data-engram-reviewer')); assert.ok(input);
  input.props.onChange({ target: { value: 'alice' } }); tree = rerender();
  open = tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'draft-1'); assert.equal(open.props.disabled, false);
  const activeRow = tree.find((n) => n.props && n.props['data-engram-rule-row'] === 'active-1'); activeRow.props.onClick(); tree = rerender();
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-detail'] === 'active-1'));
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-confirmation'] === 'confirmed'));
  assert.equal(tree.find((n) => n.props && n.props['data-engram-rule-confirmed-at'] === '2026-12-27T01:02:03.000Z').props['data-engram-rule-reviewer'], 'bob');
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-retire'] === 'active-1'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
  const activeChip = tree.find((n) => n.props && n.props['data-engram-rule-filter'] === 'active'); activeChip.props.onClick(); tree = rerender();
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-row'] === 'active-1'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-row'] === 'draft-1'), false, 'active filter hides draft rows');
  const retiredChip = tree.find((n) => n.props && n.props['data-engram-rule-filter'] === 'retired'); retiredChip.props.onClick(); tree = rerender();
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-row'] === 'ret-1'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-retire']), false); assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
});

test('confirm opens an exact inline snapshot, cancel posts nothing, double accept posts once, and only a fresh read shows active', async () => {
  const draft = makeRule({ id: 'rule-1', state: 'draft', revision: 1, digest: DIGEST_A, text: 'Rule that needs confirmation.' });
  const active = makeRule({ id: 'rule-1', state: 'active', revision: 2, digest: DIGEST_A, text: draft.text, confirmation: { reviewer: 'alice', confirmedAt: '2026-12-27T03:00:00.000Z', draftRevision: 1 } });
  let current = makeView([draft]); const calls = [];
  const fetch = async (url, opts = {}) => {
    const target = String(url); calls.push({ url: target, method: opts.method || 'GET', body: opts.body });
    if (opts.method === 'POST') { current = makeView([active]); return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: 'rule-1', state: 'active' } }) }; }
    return { ok: true, status: 200, json: async () => ({ ok: true, view: current }) };
  };
  const harness = uiHarness('inbox', makeView([draft]), { fetch }); const rerender = reactInbox(harness);
  let tree = switchToRules(harness); tree = setReviewerValue(harness, 'alice');
  let open = tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'rule-1'); assert.ok(open); open.props.onClick(); tree = rerender();
  let snap = tree.find((n) => n.props && n.props['data-engram-rule-confirm'] === 'true'); assert.ok(snap);
  assert.equal(snap.props['data-engram-rule-confirm-revision'], '1'); assert.equal(snap.props['data-engram-rule-confirm-digest'], DIGEST_A);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  let cancel = tree.find((n) => n.props && n.props['data-engram-rule-confirm-cancel'] === 'rule-1'); assert.ok(cancel); cancel.props.onClick(); tree = rerender();
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirm'] === 'true'), false); assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  open = tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'rule-1'); open.props.onClick(); tree = rerender();
  const accept = tree.find((n) => n.props && n.props['data-engram-rule-confirm-accept'] === 'rule-1'); assert.ok(accept);
  const first = accept.props.onClick(); const second = accept.props.onClick();
  await Promise.all([first, second]); await new Promise((resolve) => setTimeout(resolve, 0));
  const posts = calls.filter((c) => c.method === 'POST'); assert.equal(posts.length, 1, 'double click posts only once');
  assert.deepEqual(JSON.parse(posts[0].body), { action: 'rule.activate', input: { nodeId: 'rule-1', expectedRevision: 1, confirmationDigest: DIGEST_A, reviewer: 'alice' } });
  assert.equal(Object.hasOwn(JSON.parse(posts[0].body).input, 'actor'), false); assert.equal(Object.hasOwn(JSON.parse(posts[0].body).input, 'reason'), false);
  tree = rerender(); assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirm'] === 'true'), false);
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-detail'] === 'rule-1' && n.props['data-engram-rule-state'] === 'active'));
  assert.equal(tree.find((n) => n.props && n.props['data-engram-rule-confirmation'] === 'confirmed').props['data-engram-rule-reviewer'], 'alice');
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-retire'] === 'rule-1'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
});

test('rule confirmation staleness is blocked locally and a host 409 stays a draft with a readable explanation', async () => {
  const draft = makeRule({ id: 'rule-1', state: 'draft', revision: 1, digest: DIGEST_A });
  const draft2 = makeRule({ id: 'rule-1', state: 'draft', revision: 2, digest: DIGEST_B });
  // Local stale page: current DTO advanced after the snapshot was opened.
  let calls = []; let current = makeView([draft]);
  const fetchGet = async (url, opts = {}) => { calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body }); return { ok: true, status: 200, json: async () => ({ ok: true, view: current }) }; };
  let harness = uiHarness('inbox', makeView([draft]), { fetch: fetchGet }); let rerender = reactInbox(harness);
  let tree = switchToRules(harness); tree = setReviewerValue(harness, 'alice');
  tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'rule-1').props.onClick(); tree = rerender();
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-confirm-accept'] === 'rule-1'));
  harness.states[1].view = makeView([draft2]); tree = rerender();
  tree.find((n) => n.props && n.props['data-engram-rule-confirm-accept'] === 'rule-1').props.onClick();
  await new Promise((resolve) => setTimeout(resolve, 0)); tree = rerender();
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'local revision/digest mismatch must not post');
  assert.ok(JSON.stringify(tree).includes('This rule content or revision has changed'));

  // Server-side conflict: client still displays draft and the host code becomes readable.
  const staleCalls = []; const fetchStale = async (url, opts = {}) => {
    staleCalls.push({ url: String(url), method: opts.method || 'GET', body: opts.body });
    if (opts.method === 'POST') return { ok: false, status: 409, json: async () => ({ ok: false, error: 'RULE_CONFIRMATION_STALE' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, view: makeView([draft]) }) };
  };
  harness = uiHarness('inbox', makeView([draft]), { fetch: fetchStale }); rerender = reactInbox(harness);
  tree = switchToRules(harness); tree = setReviewerValue(harness, 'alice');
  tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'rule-1').props.onClick(); tree = rerender();
  await tree.find((n) => n.props && n.props['data-engram-rule-confirm-accept'] === 'rule-1').props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); tree = rerender();
  assert.equal(staleCalls.filter((c) => c.method === 'POST').length, 1);
  assert.equal(harness.states[2].status, 'error'); assert.ok(harness.states[2].message.includes('This rule content or revision has changed'));
  const notice = tree.find((n) => n.props && n.props['data-engram-rule-error'] !== undefined); assert.ok(notice); assert.ok(JSON.stringify(notice).includes('This rule content or revision has changed'));
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-state'] === 'draft' && n.props['data-engram-rule-detail'] === 'rule-1'));
  assert.equal(harness.states[1].view.data.rules.items[0].state, 'draft'); assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirmation'] === 'confirmed'), false);
});

test('confirmation conflict is readable and an old auto-approved active rule is shown without a verified user confirmation', async () => {
  const draft = makeRule({ id: 'rule-1', state: 'draft', revision: 1, digest: DIGEST_A });
  const fetch = async (url, opts = {}) => {
    if (opts.method === 'POST') return { ok: false, status: 409, json: async () => ({ ok: false, error: 'RULE_CONFIRMATION_CONFLICT' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true, view: makeView([draft]) }) };
  };
  const harness = uiHarness('inbox', makeView([draft]), { fetch }); const rerender = reactInbox(harness);
  let tree = switchToRules(harness); tree = setReviewerValue(harness, 'alice');
  tree.find((n) => n.props && n.props['data-engram-rule-confirm-open'] === 'rule-1').props.onClick(); tree = rerender();
  await tree.find((n) => n.props && n.props['data-engram-rule-confirm-accept'] === 'rule-1').props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0)); tree = rerender();
  assert.ok(harness.states[2].message.includes('already handled by another confirmation'));
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-detail'] === 'rule-1' && n.props['data-engram-rule-state'] === 'draft'));

  const legacy = makeRule({ id: 'old-auto', state: 'active', revision: 2, confirmation: null });
  const legacyHarness = uiHarness('inbox', makeView([legacy])); const legacyRerender = reactInbox(legacyHarness);
  const legacyTree = switchToRules(legacyHarness);
  assert.ok(legacyTree.find((n) => n.props && n.props['data-engram-rule-confirmation'] === 'none'));
  assert.ok(JSON.stringify(legacyTree).includes('No verified user confirmation is recorded for this active rule.'));
  assert.equal(legacyTree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
  assert.ok(legacyTree.find((n) => n.props && n.props['data-engram-rule-retire'] === 'old-auto'));
});

test('active rule retirement asks inline, posts the current revision, and a fresh retired view has no actions', async () => {
  const active = makeRule({ id: 'rule-1', state: 'active', revision: 5, digest: DIGEST_A, confirmation: { reviewer: 'bob', confirmedAt: '2026-12-27T01:00:00.000Z', draftRevision: 4 } });
  const retired = makeRule({ id: 'rule-1', state: 'retired', revision: 6, digest: DIGEST_A, title: active.title, text: active.text });
  let current = makeView([active]); const calls = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url: String(url), method: opts.method || 'GET', body: opts.body });
    if (opts.method === 'POST') { current = makeView([retired]); return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: 'rule-1', state: 'retired' } }) }; }
    return { ok: true, status: 200, json: async () => ({ ok: true, view: current }) };
  };
  const harness = uiHarness('inbox', makeView([active]), { fetch }); const rerender = reactInbox(harness);
  let tree = switchToRules(harness);
  let retire = tree.find((n) => n.props && n.props['data-engram-rule-retire'] === 'rule-1'); assert.ok(retire); retire.props.onClick(); tree = rerender();
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-retire-confirm'] === 'true')); assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  tree.find((n) => n.props && n.props['data-engram-rule-retire-cancel'] === 'rule-1').props.onClick(); tree = rerender();
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-retire-confirm'] === 'true'), false); assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  retire = tree.find((n) => n.props && n.props['data-engram-rule-retire'] === 'rule-1'); retire.props.onClick(); tree = rerender();
  await tree.find((n) => n.props && n.props['data-engram-rule-retire-accept'] === 'rule-1').props.onClick(); await new Promise((resolve) => setTimeout(resolve, 0));
  const posts = calls.filter((c) => c.method === 'POST'); assert.equal(posts.length, 1);
  assert.deepEqual(JSON.parse(posts[0].body), { action: 'rule.retire', input: { nodeId: 'rule-1', expectedRevision: 5 } });
  tree = rerender();
  assert.ok(tree.find((n) => n.props && n.props['data-engram-rule-detail'] === 'rule-1' && n.props['data-engram-rule-state'] === 'retired'));
  assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-retire']), false); assert.equal(tree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
  assert.equal(harness.states[2].status, 'ok');
});

test('host injects ui:inbox only for rule commands and maps rule conflict codes to 400/404/409 without exposing raw errors', async () => {
  const seen = []; let nextError = null;
  const rt = { services: { commandApi: { execute(action, input, context) { if (nextError) throw nextError; seen.push({ action, input, context }); return { ok: true }; } } } };
  const handler = createCommandHandler({ getRuntime: async () => rt });
  const baseInput = { nodeId: 'rule-1', expectedRevision: 1, reviewer: 'alice', confirmationDigest: DIGEST_A };
  let reply = await postCommand(handler, { action: 'rule.activate', input: { ...baseInput, actor: 'spoofed', reason: 'spoofed' } });
  assert.equal(reply.status, 200); assert.deepEqual(seen[0].context, { actor: 'ui:inbox' }); assert.equal(seen[0].input.actor, 'spoofed', 'CommandApi, not the host, strips untrusted body attribution');
  await postCommand(handler, { action: 'rule.retire', input: { nodeId: 'rule-1', expectedRevision: 2 } });
  assert.deepEqual(seen[1].context, { actor: 'ui:inbox' });
  await postCommand(handler, { action: 'skill.activate', input: { nodeId: 's-1', expectedRevision: 1, reviewer: 'alice' } });
  assert.deepEqual(seen[2].context, { actor: 'ui:skill-manager' });
  const expectations = {
    RULE_CONFIRMATION_REQUIRED: [400, true], RULE_CONFIRMATION_INVALID: [400, true], RULE_REVIEW_REQUIRED: [400, true], RULE_INVALID: [400, true],
    RULE_CONFIRMATION_STALE: [409, true], RULE_CONFIRMATION_CONFLICT: [409, true], RULE_STATE_INVALID: [409, true], RULE_FEATURE_DISABLED: [409, true],
    WRITE_REVISION_CONFLICT: [409, true], WRITE_TRANSITION_DENIED: [409, true], RULE_WRONG_TYPE: [409, true], RULE_NODE_NOT_FOUND: [404, true],
  };
  for (const [code, [status]] of Object.entries(expectations)) {
    nextError = new Error('INTERNAL_RAW_DETAIL_' + code); nextError.code = code;
    reply = await postCommand(handler, { action: 'rule.activate', input: baseInput });
    assert.equal(reply.status, status, code + ' status'); assert.equal(reply.json.ok, false); assert.equal(reply.json.error, code); assert.equal(JSON.stringify(reply.json).includes('INTERNAL_RAW_DETAIL'), false);
  }
  nextError = new Error('INTERNAL_RAW_DETAIL_UNKNOWN'); nextError.code = 'SURPRISE_INTERNAL';
  reply = await postCommand(handler, { action: 'rule.activate', input: baseInput });
  assert.equal(reply.status, 500); assert.equal(reply.json.error, 'ENGRAM_COMMAND_FAILED'); assert.equal(JSON.stringify(reply.json).includes('INTERNAL_RAW_DETAIL'), false);
});

test('client fails closed without rules data and shows no usable confirmation or retire control when capabilities are off', () => {
  const oldView = { enabled: true, view: 'inbox', data: { generatedAt: '2026-12-27T00:00:00.000Z', total: 1, items: [{ id: 'old-rule', typeId: 'rule.directive', state: 'draft', revision: 1, title: 'Old rule', excerpt: 'excerpt only', theme: null, updatedAt: '2026-12-27T00:00:00.000Z', actions: ['activate', 'retire'] }], experience: { total: 0, items: [], sources: [] } } };
  const oldHarness = uiHarness('inbox', oldView); const oldTree = reactInbox(oldHarness)();
  assert.equal(oldTree.some((n) => n.props && n.props['data-engram-inbox-tab'] === 'rules'), false);
  assert.ok(oldTree.find((n) => n.props && n.props['data-engram-rule-detail-missing'] === 'old-rule'));
  assert.equal(oldTree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
  assert.equal(oldTree.some((n) => n.props && n.props['data-engram-rule-retire']), false);
  assert.equal(oldTree.some((n) => n.props && n.props['data-engram-command'] === 'rule.activate'), false);
  const offView = makeView([makeRule({ id: 'off-draft', state: 'draft' }), makeRule({ id: 'off-active', state: 'active', confirmation: { reviewer: 'b', confirmedAt: '2026-12-27T00:00:00.000Z', draftRevision: 1 } })], { canActivate: false, canRetire: false });
  const offHarness = uiHarness('inbox', offView); const offTree = switchToRules(offHarness);
  assert.ok(offTree.find((n) => n.props && n.props['data-engram-rule-activation-disabled'] === 'true'));
  assert.ok(offTree.find((n) => n.props && n.props['data-engram-rule-retirement-disabled'] === 'true'));
  assert.equal(offTree.some((n) => n.props && n.props['data-engram-rule-confirm-open']), false);
  assert.equal(offTree.some((n) => n.props && n.props['data-engram-rule-retire']), false);
});
