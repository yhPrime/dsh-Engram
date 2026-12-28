// M7.2b2 skill.reviewBatch: the 22nd CommandApi action over the pure batch orchestrator.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CommandApi, CommandApiError } from '../src/index.js';
import { normalizeBatchRequest, runSkillReviewBatch, SkillReviewBatchError } from '../src/skill-review-batch.js';
import { COMMAND_API_METHODS, COMMAND_API_CONTRACT } from 'engram-contracts';

const cErr = (code) => (error) => error instanceof CommandApiError && error.code === code;
const noop = () => {};
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);
const HASH_C = 'c'.repeat(64);
const CTX = Object.freeze({ actor: 'ui:skill-manager', reason: 'ui:skill.reviewBatch' });
const OLD_ACTION_NAMES = [
  'memory.promote', 'memory.approve-batch', 'memory.reject', 'memory.retire', 'experience.verify', 'experience.activate', 'experience.retire', 'experience.weaken', 'experience.supersede',
  'experience.addSource', 'experience.attachEvidence', 'experience.recordOutcome', 'skill.draft', 'skill.import',
  'skill.activate', 'skill.deprecate', 'skill.retire', 'skill.restore', 'skill.revise', 'rule.activate', 'rule.retire',
  'rule.capture', 'controls.setEnabled', 'controls.clearOverride',
];
function coded(code, message = code, details) { const error = new Error(message); error.code = code; if (details !== undefined) error.details = details; return error; }
function makeHub(registered = { 'ui.shell': true, 'ui.skill-manager': true, 'ui.inbox': true, 'ui.controls': true }) {
  const state = new Map(Object.entries(registered));
  const unknown = () => { const e = new Error('unknown feature switch'); e.code = 'SWITCH_UNKNOWN'; return e; };
  return {
    state,
    get(id) { if (!state.has(id)) throw unknown(); return { id, title: id }; },
    isEnabled(id) {
      if (!state.has(id)) throw unknown();
      if (id !== 'ui.shell' && state.has('ui.shell') && state.get('ui.shell') === false) return false;
      return state.get(id) === true;
    },
    setEnabled(id, value) { state.set(id, value); return { id, enabled: value }; },
    clearOverride(id) { state.delete(id); return { id, enabled: true, override: null }; },
  };
}
function mkNode(id, { revision = 1, revHash = HASH_A, state = 'draft', typeId = 'skill.entry', schemaVersion = 1 } = {}) {
  return { id, typeId, schemaVersion, state, revision, data: { name: 'name-' + id, description: 'desc', revHash, files: [{ path: 'SKILL.md', sha256: HASH_B, size: 10 }], tags: ['old'] }, updatedAt: '2026-12-20T00:00:00.000Z', actions: [] };
}
function itemOf(node, over = {}) { return { nodeId: node.id, expectedRevision: node.revision, revHash: node.data.revHash, ...over }; }
function makePack({ nodes = [], flags = {}, onActivate = null, onRetire = null, onLabel = null, readOnlyNode = null } = {}) {
  const calls = [];
  const store = new Map(nodes.map((node) => [node.id, JSON.parse(JSON.stringify(node))]));
  const guard = (flag) => { if (flags[flag] === false) throw coded('SKILL_FEATURE_DISABLED', 'feature switch is off: ' + flag, { switchId: flag }); };
  const pack = {
    calls, store,
    draft: noop, importDraft: noop, deprecate: noop, restore: noop, revise: noop,
    get(id) {
      calls.push({ method: 'get', id });
      if (readOnlyNode && id === readOnlyNode) return null;
      const node = store.get(id);
      if (!node) throw coded('SKILL_NODE_NOT_FOUND', 'skill node not found: ' + id, { nodeId: id });
      return JSON.parse(JSON.stringify(node));
    },
    activate(input) {
      calls.push({ method: 'activate', input });
      guard('skill.activate');
      if (onActivate) return onActivate(input);
      const node = store.get(input.nodeId);
      if (!node || node.typeId !== 'skill.entry' || node.schemaVersion !== 1) throw coded('SKILL_WRONG_TYPE');
      if (node.state !== 'draft') throw coded('SKILL_STATE_INVALID', node.state + ' cannot become active', { from: node.state, to: 'active' });
      if (input.reviewer !== 'same-reviewer' && /gate/.test(String(input.reviewer))) throw coded('SKILL_GATE_FAILED', 'skill draft did not pass the static gate', { reasons: ['security.download-execute'], policyVersion: 'skill-gate-v1' });
      if (node.data.gateFail === true) throw coded('SKILL_GATE_FAILED', 'skill draft did not pass the static gate', { reasons: ['security.download-execute'], policyVersion: 'skill-gate-v1' });
      if (input.expectedRevision !== node.revision) throw coded('WRITE_REVISION_CONFLICT', 'revision conflict', { current: node.revision, expected: input.expectedRevision });
      const updated = { ...node, state: 'active', revision: node.revision + 1 };
      store.set(node.id, updated); return JSON.parse(JSON.stringify(updated));
    },
    retire(input) {
      calls.push({ method: 'retire', input });
      guard('skill.lifecycle');
      if (onRetire) return onRetire(input);
      const node = store.get(input.nodeId);
      if (!node) throw coded('SKILL_NODE_NOT_FOUND');
      if (input.expectedRevision !== node.revision) throw coded('WRITE_REVISION_CONFLICT', 'revision conflict', { current: node.revision, expected: input.expectedRevision });
      const updated = { ...node, state: 'retired', revision: node.revision + 1 };
      store.set(node.id, updated); return JSON.parse(JSON.stringify(updated));
    },
    reviseTags(input) {
      calls.push({ method: 'reviseTags', input });
      guard('skill.draft');
      if (onLabel) return onLabel(input);
      const node = store.get(input.nodeId);
      if (!node) throw coded('SKILL_NODE_NOT_FOUND');
      if (node.state !== 'draft') throw coded('SKILL_STATE_INVALID', node.state + ' cannot be edited through reviseTags', { from: node.state });
      if (!Array.isArray(input.tags)) throw coded('SKILL_INVALID', 'tags must be an array');
      if (input.expectedRevision !== node.revision) throw coded('WRITE_REVISION_CONFLICT', 'revision conflict', { current: node.revision, expected: input.expectedRevision });
      const updated = { ...node, revision: node.revision + 1, data: { ...node.data, tags: [...input.tags] } };
      store.set(node.id, updated); return JSON.parse(JSON.stringify(updated));
    },
  };
  return pack;
}
function makeApi({ nodes = [], flags = {}, hub = makeHub(), onActivate = null, onRetire = null, onLabel = null, readOnlyNode = null, skillPack = null } = {}) {
  const calls = [];
  const memoryPack = { promote: noop, approveBatch: noop, reject: noop, retire: noop };
  const experiencePack = { verify: noop, activate: noop, retire: noop, weaken: noop, supersede: noop, addSource: noop, attachEvidence: noop, recordOutcome: noop };
  const rulePack = { capture: noop, activate: noop, retire: noop };
  const pack = skillPack ?? makePack({ nodes, flags, onActivate, onRetire, onLabel, readOnlyNode });
  const wrapped = {
    draft: noop, importDraft: (...args) => { calls.push({ method: 'importDraft', args }); }, deprecate: (...args) => { calls.push({ method: 'deprecate', args }); return { state: 'deprecated' }; }, restore: noop, revise: (...args) => { calls.push({ method: 'revise', args }); return { state: 'draft' }; },
    activate: (...args) => { calls.push({ method: 'activate', args }); return pack.activate(...args); },
    retire: (...args) => { calls.push({ method: 'retire', args }); return pack.retire(...args); },
    get: (...args) => pack.get(...args),
    reviseTags: (...args) => pack.reviseTags(...args),
  };
  const api = new CommandApi({ memoryPack, experiencePack, skillPack: wrapped, rulePack, switches: hub });
  return { api, pack, hub, calls, wrapped };
}

test('b2-cmd-1 listActions is the 25th action descriptor: all 24 old actions stay, skill.reviewBatch is appended in skill-manager/ui.skill-manager with required decision, items, reviewer', () => {
  const actions = makeApi().api.listActions();
  assert.equal(actions.length, 25);
  assert.deepEqual(actions.map((entry) => entry.action), [...OLD_ACTION_NAMES, 'skill.reviewBatch']);
  assert.deepEqual(actions.slice(0, 24).map((entry) => [entry.action, entry.group, entry.uiSwitch]), actions.slice(0, 24).map((entry) => [entry.action, entry.group, entry.uiSwitch]));
  assert.equal(actions.slice(0, 24).every((entry) => entry.action !== 'skill.reviewBatch'), true);
  const review = actions[24];
  assert.deepEqual({ action: review.action, title: review.title, group: review.group, uiSwitch: review.uiSwitch, required: [...review.required] }, { action: 'skill.reviewBatch', title: 'Review skills in batch', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: ['decision', 'items', 'reviewer'] });
  assert.equal(Object.isFrozen(review), true); assert.equal(Object.isFrozen(review.required), true);
  assert.deepEqual([...COMMAND_API_METHODS], ['listActions', 'execute']);
  assert.equal(COMMAND_API_METHODS.length, 2);
  assert.deepEqual(COMMAND_API_CONTRACT, { id: 'engram.command.api', version: '1.0.0' });
  assert.throws(() => { review.required.push('x'); }, TypeError);
  assert.equal(actions.length, 25, 'caller mutation never reaches the internal catalogue');
});

test('b2-cmd-2 missing/invalid trusted context is COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED with zero delegation; browser actor is dropped and context actor/reason reach the domain', () => {
  const node = mkNode('n1');
  const base = { decision: 'activate', reviewer: 'alice', items: [itemOf(node)] };
  const { api, pack, calls } = makeApi({ nodes: [node] });
  for (const context of [undefined, null, [], 'ctx', {}, { actor: '' }, { actor: '   ' }, { actor: 7 }, { actor: 'ok', reason: '' }, { actor: 'ok', reason: 7 }, { actor: 'ok', extra: 1 }]) {
    assert.throws(() => api.execute('skill.reviewBatch', base, context), cErr('COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED'), JSON.stringify(context));
  }
  assert.equal(pack.calls.length, 0); assert.equal(calls.length, 0);
  const result = api.execute('skill.reviewBatch', { ...base, actor: 'browser-evil', reason: 'business note' }, CTX);
  assert.equal(result.ok, true);
  const getCall = pack.calls.find((call) => call.method === 'get');
  const activateCall = pack.calls.find((call) => call.method === 'activate');
  assert.equal(getCall.id, 'n1');
  assert.equal(Object.hasOwn(activateCall.input, 'actor'), true); assert.equal(activateCall.input.actor, 'ui:skill-manager');
  assert.equal(activateCall.input.reason, 'ui:skill.reviewBatch', 'the trusted context reason wins for activate; a browser reason is not channel attribution');
  const { api: api2, pack: pack2 } = makeApi({ nodes: [mkNode('n2')] });
  api2.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'alice', items: [{ nodeId: 'n2', expectedRevision: 1, revHash: HASH_A }] }, { actor: 'trusted:actor', reason: 'trusted:reason' });
  const call2 = pack2.calls.find((entry) => entry.method === 'activate');
  assert.equal(call2.input.actor, 'trusted:actor'); assert.equal(call2.input.reason, 'trusted:reason');
});

test('b2-cmd-3 structural validation at the CommandApi boundary is COMMAND_INVALID with zero delegation: unknown decision, item bounds, item shape, duplicate nodeId, bad revision/hash, unknown top fields, bad reviewer', () => {
  const node = mkNode('n1');
  const base = { decision: 'activate', reviewer: 'alice', items: [itemOf(node)] };
  const { api, pack, calls } = makeApi({ nodes: [node] });
  const cases = [
    [null, 'null'], [[], 'array'], ['x', 'string'],
    [{ ...base, decision: 'delete' }, 'bad decision'], [{ ...base, decision: 7 }, 'non-string decision'], [{ ...base, decision: undefined }, 'missing decision'],
    [{ ...base, reviewer: '' }, 'empty reviewer'], [{ ...base, reviewer: '   ' }, 'blank reviewer'], [{ ...base, reviewer: 7 }, 'non-string reviewer'],
    [{ ...base, items: undefined }, 'missing items'], [{ ...base, items: [] }, 'empty items'], [{ ...base, items: 'x' }, 'non-array items'], [{ ...base, items: {} }, 'object items'],
    [{ ...base, items: Array.from({ length: 100 }, (_, i) => ({ nodeId: 'n-' + i, expectedRevision: 1, revHash: HASH_A })).slice(0, 99).concat([{ nodeId: 'n-99', expectedRevision: 1, revHash: HASH_A }, { nodeId: 'n-100', expectedRevision: 1, revHash: HASH_A }]) }, '101 items'],
    [{ ...base, items: [null] }, 'null item'], [{ ...base, items: [[]] }, 'array item'],
    [{ ...base, items: [{ ...itemOf(node), extra: 1 }] }, 'extra item key'], [{ ...base, items: [{ nodeId: 'n1', expectedRevision: 1 }] }, 'missing item revHash'],
    [{ ...base, items: [{ nodeId: 'n1', expectedRevision: 1, revHash: HASH_A, nodeId2: 'x' }] }, 'extra item key 2'],
    [{ ...base, items: [itemOf(node, { nodeId: '' })] }, 'empty nodeId'], [{ ...base, items: [itemOf(node, { nodeId: '   ' })] }, 'blank nodeId'], [{ ...base, items: [itemOf(node, { nodeId: 7 })] }, 'non-string nodeId'],
    [{ ...base, items: [itemOf(node), itemOf(node)] }, 'duplicate nodeId'],
    [{ ...base, items: [itemOf(node, { expectedRevision: 0 })] }, 'zero revision'], [{ ...base, items: [itemOf(node, { expectedRevision: -1 })] }, 'negative revision'],
    [{ ...base, items: [itemOf(node, { expectedRevision: 1.5 })] }, 'fractional revision'], [{ ...base, items: [itemOf(node, { expectedRevision: '1' })] }, 'string revision'], [{ ...base, items: [itemOf(node, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 })] }, 'unsafe revision'],
    [{ ...base, items: [itemOf(node, { revHash: HASH_A.toUpperCase() })] }, 'upper revHash'], [{ ...base, items: [itemOf(node, { revHash: 'a'.repeat(63) })] }, 'short revHash'], [{ ...base, items: [itemOf(node, { revHash: 'g'.repeat(64) })] }, 'non-hex revHash'], [{ ...base, items: [itemOf(node, { revHash: 7 })] }, 'non-string revHash'],
    [{ ...base, extra: 1 }, 'unknown top field'], [{ ...base, itemsExtra: true }, 'unknown top field 2'], [{ ...base, tags: ['x'] }, 'activate tags'], [{ ...base, decision: 'retire', tags: ['x'], reason: 'r' }, 'retire tags'],
    [{ ...base, decision: 'retire' }, 'retire missing reason'], [{ ...base, decision: 'retire', reason: '' }, 'retire empty reason'], [{ ...base, decision: 'retire', reason: '  ' }, 'retire blank reason'],
    [{ ...base, decision: 'label' }, 'label missing tags'], [{ ...base, decision: 'label', reason: 'r' }, 'label missing tags 2'],
  ];
  for (const [bad, label] of cases) {
    let caught = null;
    try { api.execute('skill.reviewBatch', bad, CTX); } catch (error) { caught = error; }
    assert.ok(caught instanceof CommandApiError, label + ' is CommandApiError');
    assert.equal(caught.code, 'COMMAND_INVALID', label);
  }
  assert.equal(pack.calls.length, 0); assert.equal(calls.length, 0, 'zero domain delegation on structural failures');
  // 100 items are accepted (maximum), and the boundary snapshots the input rather than mutating it.
  const max = { ...base, items: Array.from({ length: 100 }, (_, i) => ({ nodeId: 'x-' + i, expectedRevision: 1, revHash: HASH_A })) };
  const copy = JSON.stringify(max);
  const fake = { ...makePack({ nodes: [] }), get(id) { throw coded('SKILL_NODE_NOT_FOUND', id); } };
  const apiMax = new CommandApi({ memoryPack: { promote: noop, approveBatch: noop, reject: noop, retire: noop }, experiencePack: { verify: noop, activate: noop, retire: noop, weaken: noop, supersede: noop, addSource: noop, attachEvidence: noop, recordOutcome: noop }, skillPack: fake, rulePack: { capture: noop, activate: noop, retire: noop }, switches: makeHub() });
  const res = apiMax.execute('skill.reviewBatch', max, CTX);
  assert.equal(res.summary.requested, 100); assert.equal(res.summary.failed, 100); assert.equal(JSON.stringify(max), copy);
});

test('b2-cmd-4 item-domain failures are isolated with stable batch codes (not found, stale revision, revHash mismatch, wrong state, gate failure) and other items still succeed', () => {
  const ok1 = mkNode('ok1'); const ok2 = mkNode('ok2');
  const stale = mkNode('stale', { revision: 3 }); const staleItem = { nodeId: 'stale', expectedRevision: 2, revHash: HASH_A };
  const wrongHash = mkNode('wrong-hash', { revHash: HASH_A }); const wrongHashItem = { nodeId: 'wrong-hash', expectedRevision: 1, revHash: HASH_C };
  const active = mkNode('already-active', { state: 'active' });
  const gateNode = mkNode('gate-fail'); gateNode.data.gateFail = true;
  const badType = mkNode('bad-type', { typeId: 'memory.fact' });
  const nodes = [ok1, ok2, stale, wrongHash, active, gateNode, badType];
  const items = [itemOf(ok1), itemOf(ok2), staleItem, wrongHashItem, itemOf(active), itemOf(gateNode), itemOf(badType), { nodeId: 'missing', expectedRevision: 1, revHash: HASH_A }];
  const { api, pack } = makeApi({ nodes, readOnlyNode: 'null-node' });
  const input = { decision: 'activate', reviewer: 'same-reviewer', items: [...items, { nodeId: 'null-node', expectedRevision: 1, revHash: HASH_A }] };
  const result = api.execute('skill.reviewBatch', input, CTX);
  assert.equal(result.ok, false); assert.equal(result.partial, true); assert.equal(result.decision, 'activate');
  assert.deepEqual(result.summary, { requested: 9, succeeded: 2, failed: 7 });
  const byId = Object.fromEntries(result.results.map((entry) => [entry.nodeId, entry]));
  assert.equal(byId.ok1.ok, true); assert.equal(byId.ok2.ok, true); assert.equal(byId.ok1.state, 'active'); assert.equal(byId.ok1.revision, 2);
  assert.equal(byId.stale.code, 'SKILL_BATCH_STALE_REVISION'); assert.equal(byId['wrong-hash'].code, 'SKILL_BATCH_REVHASH_MISMATCH');
  assert.equal(byId['already-active'].code, 'SKILL_STATE_INVALID'); assert.equal(byId['gate-fail'].code, 'SKILL_GATE_FAILED');
  assert.equal(byId['bad-type'].code, 'SKILL_BATCH_WRONG_TYPE'); assert.equal(byId.missing.code, 'SKILL_BATCH_NOT_FOUND'); assert.equal(byId['null-node'].code, 'SKILL_BATCH_NOT_FOUND');
  for (const entry of result.results) {
    assert.deepEqual(Object.keys(entry).sort().filter((key) => !['index', 'action', 'code', 'message'].includes(key)).every((key) => ['nodeId', 'ok', 'revision', 'revHash', 'reviewer', 'state'].includes(key)), true);
    if (entry.ok === false) { assert.equal(entry.code, entry.code.toUpperCase()); assert.equal(entry.ok, false); assert.equal(Object.hasOwn(entry, 'details'), false, 'no details dump in result entries'); }
  }
  assert.equal(pack.calls.filter((call) => call.method === 'activate').length, 4, 'state/gate failures still call the public activate which throws; only two become active');
  assert.equal(pack.store.get('stale').state, 'draft'); assert.equal(pack.store.get('wrong-hash').state, 'draft'); assert.equal(pack.store.get('gate-fail').state, 'draft');
  assert.equal(pack.store.get('ok1').state, 'active'); assert.equal(pack.store.get('ok2').state, 'active');
});

test('b2-cmd-5 all-success returns ok true, partial false, exact summary counts, input order preserved and one review-capable activate call per item with one reviewer', () => {
  const nodes = [mkNode('a'), mkNode('b'), mkNode('c')];
  const { api, pack } = makeApi({ nodes });
  const result = api.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'same-reviewer', note: 'batch ok', items: nodes.map((node) => itemOf(node)) }, CTX);
  assert.equal(result.ok, true); assert.equal(result.partial, false); assert.equal(result.decision, 'activate');
  assert.deepEqual(result.summary, { requested: 3, succeeded: 3, failed: 0 });
  assert.deepEqual(result.results.map((entry) => entry.nodeId), ['a', 'b', 'c']);
  assert.deepEqual(result.results.map((entry) => entry.index), [0, 1, 2]);
  for (const entry of result.results) { assert.equal(entry.ok, true); assert.equal(entry.state, 'active'); assert.equal(entry.revision, 2); assert.equal(entry.revHash, HASH_A); assert.equal(entry.reviewer, 'same-reviewer'); assert.equal(entry.code, undefined); assert.equal(entry.action, 'activate'); }
  const activateCalls = pack.calls.filter((call) => call.method === 'activate');
  assert.equal(activateCalls.length, 3, 'each successful item gets exactly one activate call (SkillPack writes exactly one review per call)');
  assert.equal(activateCalls.every((call) => call.input.reviewer === 'same-reviewer'), true, 'one shared reviewer display name for the whole batch');
  assert.equal(activateCalls.every((call) => call.input.actor === 'ui:skill-manager' && call.input.reason === 'ui:skill.reviewBatch' && call.input.note === 'batch ok'), true);
  assert.deepEqual(pack.calls.map((call) => call.method), ['get', 'activate', 'get', 'activate', 'get', 'activate'], 'serial get/action order');
});

test('b2-cmd-6 partial success is honest: ok false, partial true, succeeded/failed counts transparent, successful items active/rev+1 and failed items still draft', () => {
  const good = mkNode('good'); const bad = mkNode('bad', { revision: 4 }); const good2 = mkNode('good2');
  const { api, pack } = makeApi({ nodes: [good, bad, good2] });
  const result = api.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'same-reviewer', items: [itemOf(good), { nodeId: 'bad', expectedRevision: 3, revHash: HASH_A }, itemOf(good2)] }, CTX);
  assert.equal(result.ok, false); assert.equal(result.partial, true);
  assert.deepEqual(result.summary, { requested: 3, succeeded: 2, failed: 1 });
  assert.deepEqual(result.results.map((entry) => [entry.nodeId, entry.ok]), [['good', true], ['bad', false], ['good2', true]]);
  assert.equal(result.results[1].code, 'SKILL_BATCH_STALE_REVISION');
  assert.equal(pack.store.get('good').state, 'active'); assert.equal(pack.store.get('good').revision, 2);
  assert.equal(pack.store.get('good2').state, 'active'); assert.equal(pack.store.get('good2').revision, 2);
  assert.equal(pack.store.get('bad').state, 'draft'); assert.equal(pack.store.get('bad').revision, 4);
});

test('b2-cmd-7 an unexpected thrown value on one item is reported as that item failure and never blocks later items or fakes success', () => {
  const nodes = [mkNode('first'), mkNode('boom'), mkNode('last')];
  const pack = makePack({ nodes });
  const originalActivate = pack.activate.bind(pack);
  let callsSeen = 0;
  pack.activate = (input) => {
    callsSeen += 1;
    if (input.nodeId === 'boom') throw new Error('driver broke while writing ' + 'secret '.repeat(100));
    return originalActivate(input);
  };
  const { api } = makeApi({ skillPack: pack });
  const result = api.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'same-reviewer', items: nodes.map((node) => itemOf(node)) }, CTX);
  assert.equal(result.ok, false); assert.equal(result.partial, true); assert.deepEqual(result.summary, { requested: 3, succeeded: 2, failed: 1 });
  assert.deepEqual(result.results.map((entry) => [entry.nodeId, entry.ok]), [['first', true], ['boom', false], ['last', true]]);
  assert.equal(result.results[1].code, 'SKILL_BATCH_FAILED');
  assert.equal(typeof result.results[1].message, 'string'); assert.equal(result.results[1].message.length <= 240, true, 'the failure message is bounded');
  assert.equal(callsSeen, 3, 'later items run after a failed item');
  assert.equal(JSON.stringify(result).includes('secret '.repeat(50)), false, 'the raw long driver message is not echoed in full');
});

test('b2-cmd-8 decision-specific delegation: activate uses the single reviewer, retire records the required reason, label only calls reviseTags on drafts with the top-level tags', () => {
  const a = mkNode('a'); const b = mkNode('b'); const c = mkNode('c');
  const { api, pack } = makeApi({ nodes: [a, b, c] });
  const retired = api.execute('skill.reviewBatch', { decision: 'retire', reviewer: 'same-reviewer', reason: 'draft cleanup round', items: [itemOf(a), itemOf(b)] }, CTX);
  assert.equal(retired.ok, true); assert.deepEqual(retired.summary, { requested: 2, succeeded: 2, failed: 0 });
  const retireCalls = pack.calls.filter((call) => call.method === 'retire');
  assert.equal(retireCalls.length, 2); assert.equal(retireCalls.every((call) => call.input.reason === 'draft cleanup round' && call.input.actor === 'ui:skill-manager'), true);
  assert.equal(pack.store.get('a').state, 'retired'); assert.equal(pack.store.get('b').state, 'retired');
  assert.equal(pack.calls.some((call) => call.method === 'activate'), false, 'retire never calls activate or records approve');
  const labelled = api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'same-reviewer', tags: ['needs-rewrite', 'triage'], items: [itemOf(c)] }, CTX);
  assert.equal(labelled.ok, true); assert.deepEqual(labelled.summary, { requested: 1, succeeded: 1, failed: 0 });
  const labelCalls = pack.calls.filter((call) => call.method === 'reviseTags');
  assert.equal(labelCalls.length, 1); assert.deepEqual(labelCalls[0].input.tags, ['needs-rewrite', 'triage']); assert.equal(labelCalls[0].input.nodeId, 'c'); assert.equal(labelCalls[0].input.expectedRevision, 1);
  assert.equal(labelCalls[0].input.reason, 'ui:skill.reviewBatch'); assert.equal(labelCalls[0].input.actor, 'ui:skill-manager');
  assert.equal(pack.store.get('c').state, 'draft'); assert.equal(pack.store.get('c').revision, 2); assert.deepEqual(pack.store.get('c').data.tags, ['needs-rewrite', 'triage']); assert.equal(pack.store.get('c').data.revHash, HASH_A);
  assert.equal(pack.calls.some((call) => call.method === 'reviseTags' && call.input.nodeId === 'a'), false);
});

test('b2-cmd-9 switch off: ui.shell or ui.skill-manager off rejects the whole batch with COMMAND_FEATURE_DISABLED and zero delegation; domain switches fail only their own decision items', () => {
  const node = mkNode('n1');
  const input = { decision: 'activate', reviewer: 'same-reviewer', items: [itemOf(node)] };
  for (const off of ['ui.shell', 'ui.skill-manager']) {
    const { api, pack, calls } = makeApi({ nodes: [node], hub: makeHub({ 'ui.shell': true, 'ui.skill-manager': true, [off]: false }) });
    let caught = null; try { api.execute('skill.reviewBatch', input, CTX); } catch (error) { caught = error; }
    assert.ok(caught instanceof CommandApiError); assert.equal(caught.code, 'COMMAND_FEATURE_DISABLED'); assert.equal(caught.details.switchId, off);
    assert.equal(pack.calls.length, 0); assert.equal(calls.length, 0);
  }
  const activateOff = makeApi({ nodes: [mkNode('n1')], flags: { 'skill.activate': false } }).api.execute('skill.reviewBatch', input, CTX);
  assert.equal(activateOff.ok, false); assert.equal(activateOff.partial, false); assert.deepEqual(activateOff.summary, { requested: 1, succeeded: 0, failed: 1 }); assert.equal(activateOff.results[0].code, 'SKILL_FEATURE_DISABLED');
  const retireOffNode = mkNode('n2');
  const retireOff = makeApi({ nodes: [retireOffNode], flags: { 'skill.lifecycle': false } }).api.execute('skill.reviewBatch', { decision: 'retire', reviewer: 'same-reviewer', reason: 'r', items: [itemOf(retireOffNode)] }, CTX);
  assert.equal(retireOff.ok, false); assert.equal(retireOff.results[0].code, 'SKILL_FEATURE_DISABLED');
  const labelOffNode = mkNode('n3');
  const labelOff = makeApi({ nodes: [labelOffNode], flags: { 'skill.draft': false } }).api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'same-reviewer', tags: ['x'], items: [itemOf(labelOffNode)] }, CTX);
  assert.equal(labelOff.ok, false); assert.equal(labelOff.results[0].code, 'SKILL_FEATURE_DISABLED');
  // only the decision's domain switch matters: activate still works while skill.lifecycle and skill.draft are off
  const mixed = makeApi({ nodes: [mkNode('n4')], flags: { 'skill.lifecycle': false, 'skill.draft': false } });
  const ok = mixed.api.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'same-reviewer', items: [{ nodeId: 'n4', expectedRevision: 1, revHash: HASH_A }] }, CTX);
  assert.equal(ok.ok, true);
  // retire/label tags and reason conditions
  for (const bad of [{ decision: 'retire', reviewer: 'r', items: [itemOf(node)] }, { decision: 'retire', reviewer: 'r', reason: ' ', items: [itemOf(node)] }, { decision: 'label', reviewer: 'r', items: [itemOf(node)] }, { decision: 'activate', reviewer: 'r', tags: ['x'], items: [itemOf(node)] }]) {
    assert.throws(() => makeApi({ nodes: [node] }).api.execute('skill.reviewBatch', bad, CTX), cErr('COMMAND_INVALID'));
  }
});

test('b2-cmd-10 replaying already-succeeded items yields per-item SKILL_BATCH_STALE_REVISION and never repeats a review or activation', () => {
  const nodes = [mkNode('r1'), mkNode('r2')];
  const pack = makePack({ nodes });
  const { api } = makeApi({ skillPack: pack });
  const request = { decision: 'activate', reviewer: 'same-reviewer', items: nodes.map((node) => itemOf(node)) };
  const first = api.execute('skill.reviewBatch', request, CTX);
  assert.equal(first.ok, true); assert.equal(first.summary.succeeded, 2);
  const activateCount = pack.calls.filter((call) => call.method === 'activate').length;
  assert.equal(activateCount, 2);
  const replay = api.execute('skill.reviewBatch', request, CTX);
  assert.equal(replay.ok, false); assert.equal(replay.partial, false); assert.deepEqual(replay.summary, { requested: 2, succeeded: 0, failed: 2 });
  assert.deepEqual(replay.results.map((entry) => [entry.nodeId, entry.ok, entry.code]), [['r1', false, 'SKILL_BATCH_STALE_REVISION'], ['r2', false, 'SKILL_BATCH_STALE_REVISION']]);
  assert.equal(pack.calls.filter((call) => call.method === 'activate').length, activateCount, 'no repeated activate/review on replay');
  assert.equal(pack.store.get('r1').revision, 2); assert.equal(pack.store.get('r2').revision, 2);
});

test('b2-cmd-11 cancel/no request means no execution and no writes; listing actions or refusing a malformed request never touches a node, revision or review', () => {
  const pack = makePack({ nodes: [mkNode('calm')] });
  const { api } = makeApi({ skillPack: pack });
  const snapshot = () => JSON.stringify({ store: [...pack.store.entries()], calls: pack.calls });
  const before = snapshot();
  api.listActions();
  assert.equal(snapshot(), before);
  assert.throws(() => api.execute('skill.reviewBatch', { decision: 'activate', reviewer: '', items: [] }, CTX), cErr('COMMAND_INVALID'));
  assert.equal(snapshot(), before, 'rejected structural request writes nothing');
  assert.equal(pack.calls.length, 0);
});

test('b2-cmd-12 tags boundary: legal 16x40 tags and [] pass through intact to reviseTags; 17 entries, 41 chars, blank, non-string or non-array tags are COMMAND_INVALID with zero delegation', () => {
  const node = mkNode('t1');
  const sixteen = Array.from({ length: 16 }, (_, i) => '😀'.repeat(39) + String(i % 10));
  const { api, pack } = makeApi({ nodes: [mkNode('t2'), mkNode('t3')] });
  const result = api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'same-reviewer', tags: sixteen, items: [{ nodeId: 't2', expectedRevision: 1, revHash: HASH_A }] }, CTX);
  assert.equal(result.ok, true);
  const labelCall = pack.calls.find((call) => call.method === 'reviseTags');
  assert.deepEqual(labelCall.input.tags, sixteen);
  const cleared = api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'same-reviewer', tags: [], items: [{ nodeId: 't3', expectedRevision: 1, revHash: HASH_A }] }, CTX);
  assert.equal(cleared.ok, true); assert.deepEqual(pack.store.get('t3').data.tags, []);
  const beforeCalls = pack.calls.length;
  const badTags = [Array.from({ length: 17 }, (_, i) => 't' + i), ['x'.repeat(41)], ['x'.repeat(40) + '😀'], [''], ['   '], [7], [null], ['ok', 7], 'x', 7, {}, null, true];
  for (const tags of badTags) {
    assert.throws(() => api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'r', tags, items: [itemOf(mkNode('t4'))] }, CTX), cErr('COMMAND_INVALID'), JSON.stringify(tags));
  }
  assert.equal(pack.calls.length, beforeCalls, 'invalid tags never delegate');
  // code-point boundary: 40 astral characters are legal, 41 are not
  const forty = '😀'.repeat(40);
  const ok40 = api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'r', tags: [forty], items: [{ nodeId: 't2', expectedRevision: 2, revHash: HASH_A }] }, CTX);
  assert.equal(ok40.ok, true);
  assert.throws(() => api.execute('skill.reviewBatch', { decision: 'label', reviewer: 'r', tags: [forty + '😀'], items: [{ nodeId: 't2', expectedRevision: 3, revHash: HASH_A }] }, CTX), cErr('COMMAND_INVALID'));
});

test('b2-cmd-13 old single skill.* commands keep their existing behaviour: no reviewBatch context requirement, browser actor/reason dropped, legacy input still accepted', () => {
  const node = mkNode('s1');
  const { api, pack, calls } = makeApi({ nodes: [node] });
  const result = api.execute('skill.activate', { nodeId: 's1', expectedRevision: 1, reviewer: 'single', actor: 'browser', reason: 'browser-reason' });
  assert.equal(result.state, 'active');
  const call = calls.find((entry) => entry.method === 'activate');
  assert.equal(call.args[0].actor, undefined, 'without context the legacy routed input has no actor');
  assert.equal(call.args[0].reason, undefined, 'without context browser reason is dropped');
  const { api: api2, calls: calls2 } = makeApi({ nodes: [mkNode('s2')] });
  api2.execute('skill.activate', { nodeId: 's2', expectedRevision: 1, reviewer: 'single', actor: 'browser', reason: 'browser-reason' }, { actor: 'ui:skill-manager' });
  const call2 = calls2.find((entry) => entry.method === 'activate');
  assert.equal(call2.args[0].actor, 'ui:skill-manager'); assert.equal(call2.args[0].reason, 'ui:skill.activate');
  assert.equal(calls2.some((entry) => entry.method === 'retire' || entry.method === 'reviseTags'), false);
  // other skill.* actions work without any reviewBatch context
  const { api: api3 } = makeApi({ nodes: [mkNode('s3')] });
  assert.equal(api3.execute('skill.revise', { nodeId: 's3', expectedRevision: 1, name: 'n', description: 'd', body: 'b' }).state, 'draft');
  assert.equal(api3.execute('skill.deprecate', { nodeId: 's3', expectedRevision: 1 }).state, 'deprecated');
  assert.equal(api3.execute('skill.import', { filename: 'a.md', contentBase64: 'aGVsbG8=' }, { actor: 'ui:skill-manager' }), undefined);
});

test('b2-cmd-14 raw errors keep original domain codes and details are not leaked; results stay a bounded DTO with no skill body/secret even with 100 items', () => {
  const secret = 'SECRET_BODY_MARKER_' + 'z'.repeat(40);
  const nodes = Array.from({ length: 100 }, (_, i) => { const node = mkNode('big-' + i); node.data.name = 'Big ' + i; node.data.secret = secret; return node; });
  nodes[0].data.gateFail = true;
  const pack = makePack({ nodes: [{ ...nodes[0], data: { ...nodes[0].data, gateFail: true } }, ...nodes.slice(1)] });
  const origActivate = pack.activate.bind(pack);
  pack.activate = (input) => {
    if (input.nodeId === 'big-1') throw coded('WRITE_REVISION_CONFLICT', 'revision conflict', { current: 6, expected: 1, raw: secret });
    return origActivate(input);
  };
  const { api } = makeApi({ skillPack: pack });
  const result = api.execute('skill.reviewBatch', { decision: 'activate', reviewer: 'same-reviewer', items: nodes.map((node) => itemOf(node)) }, CTX);
  assert.equal(result.summary.requested, 100); assert.equal(result.summary.succeeded, 98); assert.equal(result.summary.failed, 2);
  const failedGate = result.results[0]; const failedRaw = result.results[1];
  assert.equal(failedGate.code, 'SKILL_GATE_FAILED'); assert.equal(failedRaw.code, 'WRITE_REVISION_CONFLICT'); assert.equal(failedRaw.message, 'revision conflict'); assert.equal(Object.hasOwn(failedRaw, 'details'), false);
  assert.deepEqual(Object.keys(result).sort(), ['decision', 'ok', 'partial', 'results', 'summary']);
  assert.deepEqual(Object.keys(result.summary).sort(), ['failed', 'requested', 'succeeded']);
  for (const entry of result.results) {
    const allowed = entry.ok === true ? ['action', 'index', 'nodeId', 'ok', 'reviewer', 'revHash', 'revision', 'state'] : ['action', 'code', 'index', 'message', 'nodeId', 'ok'];
    assert.deepEqual(Object.keys(entry).sort(), allowed.sort());
  }
  const text = JSON.stringify(result);
  assert.equal(text.includes(secret), false, 'no skill body or error details leak into batch results');
  assert.equal(text.includes('raw:'), false);
  assert.equal(text.length < 60000, true, 'bounded result for 100 items');
});

test('b2-cmd-15 pure orchestrator exports are usable directly: normalizeBatchRequest validates, runSkillReviewBatch isolates items and reports partiality, snapshot/frozen items are enforced', () => {
  assert.throws(() => normalizeBatchRequest(null), (error) => error instanceof SkillReviewBatchError && error.code === 'COMMAND_INVALID');
  const normalized = normalizeBatchRequest({ decision: 'activate', reviewer: 'alice', items: [{ nodeId: 'a', expectedRevision: 2, revHash: HASH_A }] });
  assert.deepEqual(normalized, { decision: 'activate', reviewer: 'alice', items: [{ nodeId: 'a', expectedRevision: 2, revHash: HASH_A }] });
  assert.equal(Object.isFrozen(normalized.items[0]), true);
  const node = mkNode('p1'); node.revision = 2;
  const pack = makePack({ nodes: [node] });
  let caught = null; try { runSkillReviewBatch({ skillPack: pack, decision: 'activate', reviewer: 'alice', items: [{ nodeId: 'p1', expectedRevision: 2, revHash: HASH_A }] }); } catch (error) { caught = error; }
  assert.ok(caught instanceof SkillReviewBatchError); assert.equal(caught.code, 'COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED');
  assert.equal(pack.calls.length, 0, 'missing actor never delegates');
  const direct = runSkillReviewBatch({ skillPack: pack, decision: 'activate', reviewer: 'alice', items: [{ nodeId: 'p1', expectedRevision: 2, revHash: HASH_A }, { nodeId: 'p1', expectedRevision: 99, revHash: HASH_A }].slice(0, 1).concat([{ nodeId: 'absent', expectedRevision: 1, revHash: HASH_A }]), actor: 'trusted', batchReason: 'trusted:batch' });
  assert.equal(direct.ok, false); assert.equal(direct.partial, true); assert.deepEqual(direct.summary, { requested: 2, succeeded: 1, failed: 1 });
  assert.equal(direct.results[0].ok, true); assert.equal(direct.results[1].code, 'SKILL_BATCH_NOT_FOUND');
  const activateCall = pack.calls.find((call) => call.method === 'activate');
  assert.equal(activateCall.input.actor, 'trusted'); assert.equal(activateCall.input.reason, 'trusted:batch');
});
