// plan: K4a adversarial tests for the default Memory Pack. The K4a plan
// (docs/plans/2026-12-22-k4a-memory-pack.md) and packages/packs/memory/README.md are the contract.
// Every test drives the pack through its real kernel wiring (sqliteStore, schemaRegistry, gamGraph,
// writeGate, governance, featureSwitches) and asserts both the error code and that nothing was
// written. [REGRESSION] marks the stateful-getter gaps that were confirmed in the K4a red-team pass
// (caller getters were read once for validation and again for the write, so a getter could pass a
// guard and act on another node/value) and are fixed: every write method now snapshots input once at
// entry, list() is scoped to memory.fact@1 and registerMemoryDefinition refuses conflicts. No src is modified by this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { writeGatePlugin } from '../../../system/write-gate/src/index.js';
import { governancePlugin } from '../../../system/governance/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { MEMORY_PACK_METHODS } from 'engram-contracts';
import {
  MemoryPackError, MEMORY_TYPE_DEFINITION, MEMORY_TYPE_ID, MEMORY_SCHEMA_VERSION, MEMORY_SWITCHES,
  MEMORY_PACK_SERVICE, memoryPackPlugin, registerMemoryDefinition,
} from '../src/index.js';

const BASE = { text: 'Use a fresh temp directory for every test.', title: 'Test temp', theme: 'testing', tags: ['node', 'temp'], kind: 'preference', confidence: 0.9 };
const DOMAIN_TABLES = [
  'gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox',
  'governance_sources', 'governance_evidence', 'governance_reviews', 'governance_feedback', 'write_commands',
];
const ALL_SWITCH_IDS = ['memory.pack', 'memory.capture', 'memory.review', 'memory.lifecycle', 'memory.evidence', 'memory.feedback'];
const reviewErr = (code) => (error) => error instanceof MemoryPackError && error.code === code;
const codeIs = (code) => (error) => Boolean(error) && error.code === code;
const snapshot = (store) => Object.fromEntries(DOMAIN_TABLES.map((table) => [table, store.get('SELECT count(*) AS n FROM ' + table).n]));
const stateOf = (memory, id) => ({ state: memory.get(id).state, revision: memory.get(id).revision });
const decisions = (governance, nodeId) => governance.listReviews({ nodeId }).map((review) => review.decision);

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4a-adv-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  const handles = {};
  handles.sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root }); await handles.sqlite.whenReady();
  handles.schemas = kernel.plugin(schemaRegistryPlugin); await handles.schemas.whenReady();
  handles.graph = kernel.plugin(gamGraphPlugin); await handles.graph.whenReady();
  handles.writeGate = kernel.plugin(writeGatePlugin); await handles.writeGate.whenReady();
  handles.governance = kernel.plugin(governancePlugin); await handles.governance.whenReady();
  handles.switches = kernel.plugin(featureSwitchHubPlugin); await handles.switches.whenReady();
  handles.memory = kernel.plugin(memoryPackPlugin); await handles.memory.whenReady();
  return {
    kernel, root, handles,
    memory: kernel.ctx.get(MEMORY_PACK_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    schemas: kernel.ctx.get('schemaRegistry'),
    store: kernel.ctx.get('sqliteStore'),
    writeGate: kernel.ctx.get('writeGate'),
  };
}

// Build a memory.fact node in the requested state; returns the current node (state + revision).
function stateNode(b, state, title) {
  const label = title || ('state ' + state);
  const base = { ...BASE, title: label };
  if (state === 'candidate') return b.memory.capture(base);
  if (state === 'rejected') {
    const n = b.memory.capture(base);
    return b.memory.reject({ nodeId: n.id, expectedRevision: 1, reviewer: 'alice' });
  }
  if (state === 'retired') {
    const n = b.memory.capture(base);
    return b.memory.retire({ nodeId: n.id, expectedRevision: 1 });
  }
  const active = b.memory.promote({ nodeId: b.memory.capture(base).id, expectedRevision: 1, reviewer: 'alice' });
  if (state === 'active') return active;
  if (state === 'contested') return b.memory.contest({ nodeId: active.id, expectedRevision: 2 });
  if (state === 'expired') return b.memory.expire({ nodeId: active.id, expectedRevision: 2 });
  if (state === 'superseded') {
    const replacement = b.memory.capture({ ...BASE, title: label + ' replacement' });
    return b.memory.supersede({ nodeId: active.id, expectedRevision: 2, byNodeId: replacement.id });
  }
  throw new Error('unknown state: ' + state);
}

test('memory.fact@1 definition and all six switches are deeply frozen, canonical and registered verbatim', async (t) => {
  const { memory, schemas, switches, kernel } = await boot(t);
  assert.deepEqual(schemas.require(MEMORY_TYPE_ID, 1), MEMORY_TYPE_DEFINITION);
  assert.equal(MEMORY_TYPE_DEFINITION.typeId, 'memory.fact');
  assert.equal(MEMORY_TYPE_DEFINITION.schemaVersion, 1);
  assert.equal(MEMORY_TYPE_DEFINITION.initialState, 'candidate');
  assert.deepEqual([...MEMORY_TYPE_DEFINITION.states], ['candidate', 'active', 'contested', 'superseded', 'expired', 'retired', 'rejected']);
  assert.deepEqual(MEMORY_TYPE_DEFINITION.transitions, {
    candidate: ['active', 'rejected', 'retired'],
    active: ['contested', 'superseded', 'expired', 'retired'],
    contested: ['active', 'superseded', 'retired'],
    superseded: ['retired'],
    expired: ['retired'],
    rejected: ['retired'],
  });
  assert.deepEqual(MEMORY_TYPE_DEFINITION.schema.required, ['text']);
  assert.equal(MEMORY_TYPE_DEFINITION.schema.additionalProperties, false);
  assert.deepEqual(Object.keys(MEMORY_TYPE_DEFINITION.schema.properties), ['text', 'title', 'theme', 'tags', 'scope', 'kind', 'confidence', 'environment', 'validFrom', 'validUntil']);
  assert.deepEqual(MEMORY_TYPE_DEFINITION.schema.properties.kind, { enum: ['fact', 'preference'] });
  assert.deepEqual(MEMORY_TYPE_DEFINITION.schema.properties.confidence, { type: 'number', minimum: 0, maximum: 1 });
  assert.equal(MEMORY_TYPE_DEFINITION.schema.properties.text.maxLength, 4000);
  assert.equal(MEMORY_TYPE_DEFINITION.schema.properties.tags.maxItems, 16);

  const deepFrozen = (value, seen = new Set()) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    assert.ok(Object.isFrozen(value));
    for (const key of Reflect.ownKeys(value)) deepFrozen(value[key], seen);
  };
  deepFrozen(MEMORY_TYPE_DEFINITION);
  deepFrozen(MEMORY_SWITCHES);
  assert.throws(() => { MEMORY_TYPE_DEFINITION.states.push('x'); }, TypeError);
  assert.throws(() => { MEMORY_TYPE_DEFINITION.transitions.candidate.push('expired'); }, TypeError);
  assert.throws(() => { MEMORY_SWITCHES[0].default = false; }, TypeError);

  assert.equal(MEMORY_SWITCHES.length, 6);
  assert.deepEqual(MEMORY_SWITCHES.map((entry) => entry.id), ALL_SWITCH_IDS);
  for (const entry of MEMORY_SWITCHES) {
    assert.equal(entry.owner, 'memory-pack');
    assert.equal(entry.default, true);
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.effect.frontend.length > 0 && entry.effect.backend.length > 0);
    assert.deepEqual(entry.dependsOn || [], entry.id === 'memory.pack' ? [] : ['memory.pack']);
    const registered = switches.get(entry.id);
    assert.equal(registered.id, entry.id);
    assert.equal(registered.title, entry.title);
    assert.equal(registered.owner, entry.owner);
    assert.equal(registered.default, entry.default);
    assert.deepEqual(registered.effect, entry.effect);
    assert.deepEqual(registered.dependsOn, entry.dependsOn || []);
    assert.equal(switches.isEnabled(entry.id), true);
  }
  assert.equal(kernel.switches.size, 7, 'six memory switches plus the governance auto-activate switch');
  for (const method of MEMORY_PACK_METHODS) assert.equal(typeof memory[method], 'function', 'MemoryPack.' + method);
});

test('the memory.fact@1 schema accepts boundary values and rejects every invalid shape without writing', async (t) => {
  const { memory, graph, store, writeGate } = await boot(t);
  const valid = [
    { text: 'x' },
    { text: 'a'.repeat(4000) },
    { text: 't', title: 'a'.repeat(120), theme: 'b'.repeat(120), tags: new Array(16).fill('c'.repeat(40)), scope: 'd'.repeat(160), kind: 'preference', confidence: 0 },
    { text: 't', kind: 'fact', confidence: 1 },
    { text: 't', kind: 'preference', tags: [] },
  ];
  for (const input of valid) {
    const node = memory.capture(input);
    assert.equal(node.state, 'candidate');
    assert.equal(node.typeId, MEMORY_TYPE_ID);
    assert.equal(node.schemaVersion, MEMORY_SCHEMA_VERSION);
    assert.deepEqual(node.data, input);
  }
  const nullProto = Object.create(null);
  nullProto.text = 'null proto input';
  assert.equal(memory.capture(nullProto).data.text, 'null proto input');

  const invalid = [
    ['missing text', { title: 'no text' }],
    ['empty text', { text: '' }],
    ['text 4001', { text: 'a'.repeat(4001) }],
    ['text number', { text: 42 }],
    ['text null', { text: null }],
    ['title empty', { text: 't', title: '' }],
    ['title 121', { text: 't', title: 'a'.repeat(121) }],
    ['theme empty', { text: 't', theme: '' }],
    ['theme 121', { text: 't', theme: 'a'.repeat(121) }],
    ['tags string', { text: 't', tags: 'tag' }],
    ['tags 17', { text: 't', tags: new Array(17).fill('x') }],
    ['tag empty', { text: 't', tags: [''] }],
    ['tag non-string', { text: 't', tags: [7] }],
    ['tag 41', { text: 't', tags: ['a'.repeat(41)] }],
    ['scope empty', { text: 't', scope: '' }],
    ['scope 161', { text: 't', scope: 'a'.repeat(161) }],
    ['kind unknown', { text: 't', kind: 'opinion' }],
    ['kind prototype name', { text: 't', kind: '__proto__' }],
    // M7 S5: memory stores facts/preferences only; legacy rule/procedure content is refused.
    ['kind rule rejected', { text: '用户明确要求：所有回答先给结论。', kind: 'rule' }],
    ['kind procedure rejected', { text: 't', kind: 'procedure' }],
    ['confidence low', { text: 't', confidence: -0.01 }],
    ['confidence high', { text: 't', confidence: 1.01 }],
    ['confidence string', { text: 't', confidence: '0.5' }],
    ['confidence true', { text: 't', confidence: true }],
  ];
  const before = snapshot(store);
  for (const [label, input] of invalid) {
    assert.throws(() => memory.capture(input), codeIs('WRITE_VALIDATION_FAILED'), 'capture schema: ' + label);
  }
  assert.deepEqual(snapshot(store), before, 'invalid captures must not write any row');
  assert.equal(memory.list().length, valid.length + 1);

  // Unknown capture fields are refused by MemoryPack before the gate; additionalProperties is
  // enforced independently by the schema when writeGate is addressed directly.
  assert.throws(() => memory.capture({ ...BASE, extra: 1 }), reviewErr('MEMORY_INVALID'));
  assert.throws(() => memory.capture({ ...BASE, state: 'active' }), reviewErr('MEMORY_INVALID'));
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: MEMORY_TYPE_ID, schemaVersion: 1, data: { text: 'x', extra: 1 } }), codeIs('WRITE_VALIDATION_FAILED'));
  for (const data of [[], null, 'text', 5]) {
    assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: MEMORY_TYPE_ID, schemaVersion: 1, data }), codeIs('WRITE_VALIDATION_FAILED'), 'non-object data: ' + String(data));
  }
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: MEMORY_TYPE_ID, schemaVersion: 2, data: { text: 'x' } }), codeIs('SCHEMA_NOT_FOUND'));
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: 'memory.other', schemaVersion: 1, data: { text: 'x' } }), codeIs('SCHEMA_NOT_FOUND'));
  assert.throws(() => writeGate.submit({ kind: 'node.create', typeId: MEMORY_TYPE_ID, schemaVersion: 1, data: { text: 'x' }, state: 'active' }), codeIs('WRITE_STATE_INVALID'), 'candidate must be the only initial state');
  assert.deepEqual(snapshot(store), before, 'gate-level refusals must not write any row');
  assert.equal(graph.listNodes({ typeId: MEMORY_TYPE_ID }).length, valid.length + 1);
});

test('capture applies defaults, rejects non-plain and unknown input, and keeps actor/reason out of data', async (t) => {
  const { memory, store } = await boot(t);
  const plain = memory.capture(BASE);
  assert.equal(plain.actor, 'memory-pack');
  assert.equal(plain.reason, null);
  assert.equal(plain.revision, 1);
  assert.deepEqual({ ...plain.data }, BASE);
  const minimal = memory.capture({ text: 'only text' });
  assert.deepEqual(minimal.data, { text: 'only text' });
  assert.equal('kind' in minimal.data, false);
  const attributed = memory.capture({ text: 'attributed', actor: 'alice', reason: 'imported' });
  assert.equal(attributed.actor, 'alice');
  assert.equal(attributed.reason, 'imported');
  assert.deepEqual(attributed.data, { text: 'attributed' });

  const before = snapshot(store);
  const inherited = Object.create({ text: 'inherited' });
  for (const input of [null, undefined, 'text', 5, [], inherited]) {
    assert.throws(() => memory.capture(input), reviewErr('MEMORY_INVALID'), 'non-plain/inherited capture: ' + String(input && Object.keys(input)));
  }
  const hidden = Object.create(Object.prototype, { text: { value: 'hidden', enumerable: false } });
  assert.equal(Object.getPrototypeOf(hidden), Object.prototype, 'a plain object with only a non-enumerable text is still a plain object');
  assert.throws(() => memory.capture(hidden), codeIs('WRITE_VALIDATION_FAILED'), 'non-enumerable fields are not own enumerable data and must fail the required-text schema');
  for (const field of ['extra', 'state', 'reviewer', 'nodeId', '__proto__', 'constructor']) {
    const input = { text: 'x' };
    Object.defineProperty(input, field, { value: 'v', enumerable: true, configurable: true, writable: true });
    assert.throws(() => memory.capture(input), reviewErr('MEMORY_INVALID'), 'unknown capture field ' + field);
  }
  assert.deepEqual(snapshot(store), before);
});

test('candidate->active->contested->active->expired->retired increments revision and records only the required reviews', async (t) => {
  const b = await boot(t);
  const { memory, governance, graph, store } = b;
  const n = memory.capture(BASE);
  const active = memory.promote({ nodeId: n.id, expectedRevision: 1, reviewer: 'alice', note: 'approved' });
  assert.deepEqual(stateOf(memory, n.id), { state: 'active', revision: 2 });
  assert.deepEqual(decisions(governance, n.id), ['approve']);
  assert.equal(governance.listReviews({ nodeId: n.id })[0].reviewer, 'alice');
  const contested = memory.contest({ nodeId: n.id, expectedRevision: 2, actor: 'bob', reason: 'conflict' });
  assert.deepEqual(stateOf(memory, n.id), { state: 'contested', revision: 3 });
  assert.deepEqual(decisions(governance, n.id), ['approve'], 'contest records no review');
  assert.equal(contested.actor, 'bob');
  assert.equal(contested.reason, 'conflict');
  const resolved = memory.resolveContest({ nodeId: n.id, expectedRevision: 3, reviewer: 'carol' });
  assert.equal(resolved.state, 'active');
  assert.deepEqual(decisions(governance, n.id), ['approve', 'approve']);
  assert.equal(governance.listReviews({ nodeId: n.id })[1].reviewer, 'carol');
  const expired = memory.expire({ nodeId: n.id, expectedRevision: 4, reason: 'stale' });
  assert.deepEqual(stateOf(memory, n.id), { state: 'expired', revision: 5 });
  assert.equal(expired.reason, 'stale');
  assert.deepEqual(decisions(governance, n.id), ['approve', 'approve'], 'expire records no review');
  const retired = memory.retire({ nodeId: n.id, expectedRevision: 5, reason: 'done' });
  assert.deepEqual(stateOf(memory, n.id), { state: 'retired', revision: 6 });
  assert.deepEqual(decisions(governance, n.id), ['approve', 'approve'], 'retire records no review');
  assert.deepEqual(memory.get(n.id), retired);
  assert.deepEqual(memory.list({ state: 'retired' }).map((node) => node.id), [n.id]);
  // retired is terminal for every write operation.
  const replacement = memory.capture({ text: 'replacement' });
  const before = snapshot(store);
  for (const [op, input] of [
    ['promote', { nodeId: n.id, expectedRevision: 6, reviewer: 'alice' }],
    ['reject', { nodeId: n.id, expectedRevision: 6, reviewer: 'alice' }],
    ['contest', { nodeId: n.id, expectedRevision: 6 }],
    ['resolveContest', { nodeId: n.id, expectedRevision: 6, reviewer: 'alice' }],
    ['supersede', { nodeId: n.id, expectedRevision: 6, byNodeId: replacement.id }],
    ['expire', { nodeId: n.id, expectedRevision: 6 }],
    ['retire', { nodeId: n.id, expectedRevision: 6 }],
  ]) {
    assert.throws(() => memory[op](input), reviewErr('MEMORY_STATE_INVALID'), 'retired is terminal: ' + op);
  }
  assert.deepEqual(snapshot(store), before);
  assert.deepEqual(graph.listRevisions(n.id).map((rev) => rev.state), ['candidate', 'active', 'contested', 'active', 'expired', 'retired']);
});

test('retire is legal from six source states and illegal only from retired', async (t) => {
  const b = await boot(t);
  const { memory, store } = b;
  for (const source of ['candidate', 'active', 'contested', 'superseded', 'expired', 'rejected']) {
    const node = stateNode(b, source, 'retire from ' + source);
    assert.equal(node.state, source, 'fixture for ' + source);
    const retired = memory.retire({ nodeId: node.id, expectedRevision: node.revision, reason: 'retire ' + source });
    assert.equal(retired.state, 'retired', 'should retire from ' + source);
    assert.equal(retired.revision, node.revision + 1);
    assert.throws(() => memory.retire({ nodeId: node.id, expectedRevision: retired.revision }), reviewErr('MEMORY_STATE_INVALID'));
    assert.equal(memory.get(node.id).state, 'retired');
  }
  assert.ok(store.transaction(() => 7) === 7);
});

test('every illegal source-state/operation pair is refused with MEMORY_STATE_INVALID and leaves state, reviews and edges untouched', async (t) => {
  const b = await boot(t);
  const { memory, governance, graph, store } = b;
  const replacement = memory.capture({ ...BASE, title: 'shared replacement' });
  const ops = {
    promote: (node) => memory.promote({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'alice' }),
    reject: (node) => memory.reject({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'alice' }),
    contest: (node) => memory.contest({ nodeId: node.id, expectedRevision: node.revision }),
    resolveContest: (node) => memory.resolveContest({ nodeId: node.id, expectedRevision: node.revision, reviewer: 'alice' }),
    supersede: (node) => memory.supersede({ nodeId: node.id, expectedRevision: node.revision, byNodeId: replacement.id }),
    expire: (node) => memory.expire({ nodeId: node.id, expectedRevision: node.revision }),
    retire: (node) => memory.retire({ nodeId: node.id, expectedRevision: node.revision }),
  };
  const LEGAL = {
    candidate: ['promote', 'reject', 'retire'],
    active: ['contest', 'supersede', 'expire', 'retire'],
    contested: ['resolveContest', 'supersede', 'retire'],
    superseded: ['retire'],
    expired: ['retire'],
    rejected: ['retire'],
    retired: [],
  };
  for (const state of Object.keys(LEGAL)) {
    for (const op of Object.keys(ops)) {
      if (LEGAL[state].includes(op)) continue;
      const node = stateNode(b, state, 'illegal ' + op + ' from ' + state);
      const before = snapshot(store);
      const beforeReviews = governance.listReviews({ nodeId: node.id }).length;
      const beforeEdges = graph.listEdges({}).length;
      assert.throws(() => ops[op](node), reviewErr('MEMORY_STATE_INVALID'), state + ' -> ' + op);
      assert.deepEqual(stateOf(memory, node.id), { state: node.state, revision: node.revision }, 'state: ' + state + ' -> ' + op);
      assert.equal(governance.listReviews({ nodeId: node.id }).length, beforeReviews, 'reviews: ' + state + ' -> ' + op);
      assert.equal(graph.listEdges({}).length, beforeEdges, 'edges: ' + state + ' -> ' + op);
      assert.deepEqual(snapshot(store), before, 'snapshot: ' + state + ' -> ' + op);
    }
  }
});

test('supersede works from active and contested, keeps old revisions/data and makes superseded-by idempotent', async (t) => {
  const b = await boot(t);
  const { memory, graph, writeGate, store } = b;
  const oldData = { ...BASE, title: 'old fact' };
  const old = memory.promote({ nodeId: memory.capture(oldData).id, expectedRevision: 1, reviewer: 'alice' });
  const replacement = memory.promote({ nodeId: memory.capture({ ...BASE, title: 'new fact' }).id, expectedRevision: 1, reviewer: 'alice' });
  // Pre-create the identical edge through writeGate: the gate must return the existing edge idempotently.
  const pre = writeGate.submit({ kind: 'edge.create', fromId: old.id, relation: 'superseded-by', toId: replacement.id });
  const superseded = memory.supersede({ nodeId: old.id, expectedRevision: 2, byNodeId: replacement.id, actor: 'bob', reason: 'newer wins' });
  assert.deepEqual(stateOf(memory, old.id), { state: 'superseded', revision: 3 });
  assert.equal(superseded.actor, 'bob');
  assert.equal(superseded.reason, 'newer wins');
  assert.deepEqual(superseded.data, oldData, 'old data must not be overwritten');
  const edges = graph.listEdges({ fromId: old.id, relation: 'superseded-by', toId: replacement.id });
  assert.equal(edges.length, 1);
  assert.equal(edges[0].id, pre.id, 'duplicate edge.create returns the existing edge');
  assert.equal(memory.get(replacement.id).state, 'active');
  assert.equal(memory.get(replacement.id).revision, 2);
  assert.equal(graph.listNodes({ state: 'superseded' }).length, 1);
  assert.deepEqual(graph.listRevisions(old.id).map((rev) => rev.state), ['candidate', 'active', 'superseded']);
  assert.deepEqual(graph.listRevisions(old.id)[0].data, oldData);
  assert.equal(memory.get(replacement.id).data.title, 'new fact');

  // contested -> superseded is also legal.
  const contested = stateNode(b, 'contested', 'contested old');
  const other = memory.capture({ ...BASE, title: 'other new' });
  const fromContested = memory.supersede({ nodeId: contested.id, expectedRevision: contested.revision, byNodeId: other.id });
  assert.equal(fromContested.state, 'superseded');
  assert.equal(fromContested.revision, contested.revision + 1);
  assert.equal(graph.listEdges({ fromId: contested.id, relation: 'superseded-by', toId: other.id }).length, 1);
  assert.equal(memory.get(other.id).state, 'candidate', 'supersede must not promote the replacement');
  assert.ok(store.transaction(() => 3) === 3);
});

test('expectedRevision is enforced for every lifecycle write: stale and malformed values conflict without review/edge residue', async (t) => {
  const b = await boot(t);
  const { memory, governance, graph, store } = b;
  const candP = memory.capture({ ...BASE, title: 'stale promote' });
  const candR = memory.capture({ ...BASE, title: 'stale reject' });
  const actC = stateNode(b, 'active', 'stale contest');
  const conR = stateNode(b, 'contested', 'stale resolve');
  const actS = stateNode(b, 'active', 'stale supersede');
  const actE = stateNode(b, 'active', 'stale expire');
  const actT = stateNode(b, 'active', 'stale retire');
  const candInvalid = memory.capture({ ...BASE, title: 'invalid revisions' });
  const actInvalid = stateNode(b, 'active', 'invalid supersede revision');
  const replacement = memory.capture({ ...BASE, title: 'replacement' });
  const before = snapshot(store);
  const conflict = codeIs('WRITE_REVISION_CONFLICT');

  assert.throws(() => memory.promote({ nodeId: candP.id, expectedRevision: 2, reviewer: 'alice' }), conflict);
  assert.deepEqual(stateOf(memory, candP.id), { state: 'candidate', revision: 1 });
  assert.equal(governance.listReviews({ nodeId: candP.id }).length, 0, 'stale promote must roll back its review');

  assert.throws(() => memory.reject({ nodeId: candR.id, expectedRevision: 2, reviewer: 'alice' }), conflict);
  assert.deepEqual(stateOf(memory, candR.id), { state: 'candidate', revision: 1 });
  assert.equal(governance.listReviews({ nodeId: candR.id }).length, 0, 'stale reject must roll back its review');

  assert.throws(() => memory.contest({ nodeId: actC.id, expectedRevision: 1 }), conflict);
  assert.deepEqual(stateOf(memory, actC.id), { state: 'active', revision: 2 });

  const beforeResolveReviews = governance.listReviews({ nodeId: conR.id }).length;
  assert.throws(() => memory.resolveContest({ nodeId: conR.id, expectedRevision: 2, reviewer: 'alice' }), conflict);
  assert.deepEqual(stateOf(memory, conR.id), { state: 'contested', revision: 3 });
  assert.equal(governance.listReviews({ nodeId: conR.id }).length, beforeResolveReviews, 'stale resolveContest must roll back its review');

  assert.throws(() => memory.supersede({ nodeId: actS.id, expectedRevision: 1, byNodeId: replacement.id }), conflict);
  assert.deepEqual(stateOf(memory, actS.id), { state: 'active', revision: 2 });
  assert.equal(graph.listEdges({ fromId: actS.id }).length, 0, 'stale supersede must not create an edge');

  assert.throws(() => memory.expire({ nodeId: actE.id, expectedRevision: 1 }), conflict);
  assert.deepEqual(stateOf(memory, actE.id), { state: 'active', revision: 2 });

  assert.throws(() => memory.retire({ nodeId: actT.id, expectedRevision: 1 }), conflict);
  assert.deepEqual(stateOf(memory, actT.id), { state: 'active', revision: 2 });
  assert.deepEqual(snapshot(store), before, 'no stale attempt may leave rows behind');

  for (const expectedRevision of [undefined, 0, '1', null, 1.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => memory.promote({ nodeId: candInvalid.id, expectedRevision, reviewer: 'alice' }), codeIs('WRITE_COMMAND_INVALID'), 'promote expectedRevision ' + String(expectedRevision));
    assert.throws(() => memory.reject({ nodeId: candInvalid.id, expectedRevision, reviewer: 'alice' }), codeIs('WRITE_COMMAND_INVALID'), 'reject expectedRevision ' + String(expectedRevision));
    assert.throws(() => memory.supersede({ nodeId: actInvalid.id, expectedRevision, byNodeId: replacement.id }), codeIs('WRITE_COMMAND_INVALID'), 'supersede expectedRevision ' + String(expectedRevision));
    assert.deepEqual(stateOf(memory, candInvalid.id), { state: 'candidate', revision: 1 });
    assert.deepEqual(stateOf(memory, actInvalid.id), { state: 'active', revision: 2 });
    assert.equal(governance.listReviews({ nodeId: candInvalid.id }).length, 0);
    assert.equal(graph.listEdges({ fromId: actInvalid.id }).length, 0);
  }
  assert.deepEqual(snapshot(store), before, 'malformed revisions must not leave reviews, edges or outbox rows');
  // A conflict must not poison the revision: a correct retry still succeeds.
  assert.equal(memory.promote({ nodeId: candP.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');
  assert.equal(graph.listEdges({ fromId: actS.id }).length, 0);
  assert.equal(memory.supersede({ nodeId: actS.id, expectedRevision: 2, byNodeId: replacement.id }).state, 'superseded');
  assert.equal(graph.listEdges({ fromId: actS.id }).length, 1);
});

test('reviewer is required for promote/reject/resolveContest: missing, empty, whitespace and non-string values write nothing', async (t) => {
  const b = await boot(t);
  const { memory, governance, store } = b;
  const candidate = memory.capture({ ...BASE, title: 'reviewer promote' });
  const toReject = memory.capture({ ...BASE, title: 'reviewer reject' });
  const contested = stateNode(b, 'contested', 'reviewer resolve');
  const whitespace = String.fromCharCode(9) + ' ' + String.fromCharCode(10);
  const cases = [undefined, '', '   ', whitespace, null, 42, {}, [], true];
  const before = snapshot(store);
  for (const reviewer of cases) {
    assert.throws(() => memory.promote({ nodeId: candidate.id, expectedRevision: 1, reviewer }), reviewErr('MEMORY_REVIEW_REQUIRED'), 'promote reviewer ' + JSON.stringify(reviewer));
    assert.throws(() => memory.reject({ nodeId: toReject.id, expectedRevision: 1, reviewer }), reviewErr('MEMORY_REVIEW_REQUIRED'), 'reject reviewer ' + JSON.stringify(reviewer));
    assert.throws(() => memory.resolveContest({ nodeId: contested.id, expectedRevision: contested.revision, reviewer }), reviewErr('MEMORY_REVIEW_REQUIRED'), 'resolveContest reviewer ' + JSON.stringify(reviewer));
    assert.equal(memory.get(candidate.id).state, 'candidate');
    assert.equal(memory.get(toReject.id).state, 'candidate');
    assert.equal(memory.get(contested.id).state, 'contested');
  }
  assert.equal(governance.listReviews({ nodeId: candidate.id }).length, 0);
  assert.equal(governance.listReviews({ nodeId: toReject.id }).length, 0);
  assert.deepEqual(decisions(governance, contested.id), ['approve'], 'the contested fixture keeps only its promote review; no failed resolveContest review');
  assert.deepEqual(snapshot(store), before);
  // Non-review transitions do not require a reviewer.
  const active = stateNode(b, 'active', 'non-review transitions');
  assert.equal(memory.contest({ nodeId: active.id, expectedRevision: 2 }).state, 'contested');
  const exp = stateNode(b, 'active', 'non-review expire');
  assert.equal(memory.expire({ nodeId: exp.id, expectedRevision: 2 }).state, 'expired');
  assert.equal(memory.retire({ nodeId: exp.id, expectedRevision: 3 }).state, 'retired');
  assert.equal(memory.retire({ nodeId: memory.capture({ text: 'retire without reviewer' }).id, expectedRevision: 1 }).state, 'retired');
});

test('review+transition is atomic: forced review/transition trigger failures and stale reads roll back reviews, outbox and revisions', async (t) => {
  const b = await boot(t);
  const { memory, governance, store } = b;
  const base = snapshot(store);
  const p = memory.capture({ ...BASE, title: 'atomic promote' });
  const r = memory.capture({ ...BASE, title: 'atomic reject' });
  const c = stateNode(b, 'contested', 'atomic resolve');
  const before = snapshot(store);
  const counts = { reviews: governance.listReviews({}).length, revisions: store.get('SELECT count(*) AS n FROM gam_node_revisions').n };

  // (1) review row insert fails before the transition.
  store.exec("CREATE TRIGGER adv_review_fail BEFORE INSERT ON governance_reviews BEGIN SELECT RAISE(ABORT, 'forced review failure'); END");
  assert.throws(() => memory.promote({ nodeId: p.id, expectedRevision: 1, reviewer: 'alice' }), /forced review failure/);
  assert.deepEqual(stateOf(memory, p.id), { state: 'candidate', revision: 1 });
  assert.equal(governance.listReviews({ nodeId: p.id }).length, 0);
  assert.deepEqual(snapshot(store), before, 'failed review insert must roll back completely');
  store.exec('DROP TRIGGER adv_review_fail');

  // (2) the transition fails after the review insert: the review must be rolled back.
  store.exec("CREATE TRIGGER adv_transition_fail BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'active' BEGIN SELECT RAISE(ABORT, 'forced transition failure'); END");
  assert.throws(() => memory.promote({ nodeId: p.id, expectedRevision: 1, reviewer: 'alice' }), /forced transition failure/);
  assert.deepEqual(stateOf(memory, p.id), { state: 'candidate', revision: 1 });
  assert.equal(governance.listReviews({ nodeId: p.id }).length, 0, 'promote review must roll back with its failed transition');
  assert.deepEqual(snapshot(store), before, 'failed promote transition must roll back completely');
  store.exec('DROP TRIGGER adv_transition_fail');

  // (3) reject: review rolled back when its transition fails.
  store.exec("CREATE TRIGGER adv_reject_fail BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'rejected' BEGIN SELECT RAISE(ABORT, 'forced reject transition failure'); END");
  assert.throws(() => memory.reject({ nodeId: r.id, expectedRevision: 1, reviewer: 'alice' }), /forced reject transition failure/);
  assert.deepEqual(stateOf(memory, r.id), { state: 'candidate', revision: 1 });
  assert.equal(governance.listReviews({ nodeId: r.id }).length, 0);
  assert.deepEqual(snapshot(store), before);
  store.exec('DROP TRIGGER adv_reject_fail');

  // (4) resolveContest: its approve review is rolled back when the transition fails.
  store.exec("CREATE TRIGGER adv_resolve_fail BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'active' BEGIN SELECT RAISE(ABORT, 'forced resolve transition failure'); END");
  assert.throws(() => memory.resolveContest({ nodeId: c.id, expectedRevision: c.revision, reviewer: 'alice' }), /forced resolve transition failure/);
  assert.deepEqual(stateOf(memory, c.id), { state: 'contested', revision: c.revision });
  assert.deepEqual(decisions(governance, c.id), ['approve'], 'the contested fixture keeps only its promote review; the failed resolve review is rolled back');
  assert.deepEqual(snapshot(store), before);
  store.exec('DROP TRIGGER adv_resolve_fail');

  // (5) a stale read inside the same transaction also rolls the review back.
  assert.throws(() => memory.promote({ nodeId: p.id, expectedRevision: 2, reviewer: 'alice' }), codeIs('WRITE_REVISION_CONFLICT'));
  assert.equal(governance.listReviews({ nodeId: p.id }).length, 0);
  assert.deepEqual(snapshot(store), before);

  // The store must remain usable and the same writes must succeed once the fault is gone.
  assert.equal(store.transaction(() => 7), 7, 'no transaction depth leaks after rollbacks');
  assert.equal(memory.promote({ nodeId: p.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');
  assert.equal(memory.reject({ nodeId: r.id, expectedRevision: 1, reviewer: 'alice' }).state, 'rejected');
  assert.equal(memory.resolveContest({ nodeId: c.id, expectedRevision: c.revision, reviewer: 'alice' }).state, 'active');
  assert.deepEqual(decisions(governance, p.id), ['approve']);
  assert.deepEqual(decisions(governance, r.id), ['reject']);
  assert.deepEqual(decisions(governance, c.id), ['approve', 'approve']);
  assert.equal(governance.listReviews({}).length, counts.reviews + 3);
  assert.ok(store.get('SELECT count(*) AS n FROM gam_node_revisions').n > counts.revisions);
  assert.ok(base);
});

test('supersede rejects self, missing and wrong-type targets, and leaves the old node, edges and revisions untouched', async (t) => {
  const b = await boot(t);
  const { memory, graph, store } = b;
  const old = stateNode(b, 'active', 'supersede source');
  const other = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: { text: 'x' } });
  const otherMemoryVersion = graph.createNode({ typeId: MEMORY_TYPE_ID, schemaVersion: 2, state: 'candidate', data: { text: 'x' } });
  const before = snapshot(store);
  const err = reviewErr('MEMORY_INVALID');

  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: old.id }), err, 'self supersede');
  for (const byNodeId of [undefined, null, '', '   ', 42, {}]) {
    assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId }), err, 'byNodeId ' + String(byNodeId));
  }
  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: 'missing' }), reviewErr('MEMORY_NODE_NOT_FOUND'));
  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: other.id }), reviewErr('MEMORY_WRONG_TYPE'), 'target must be a memory.fact@1 node');
  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: otherMemoryVersion.id }), reviewErr('MEMORY_WRONG_TYPE'), 'target version must be 1');
  assert.throws(() => memory.supersede({ nodeId: 'missing', expectedRevision: old.revision, byNodeId: other.id }), reviewErr('MEMORY_NODE_NOT_FOUND'));
  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: other.id, extra: 1 }), err, 'unknown field');
  assert.throws(() => memory.contest({ nodeId: old.id, expectedRevision: old.revision, from: 'nowhere' }), err);
  assert.throws(() => memory.expire({ nodeId: old.id, expectedRevision: old.revision, from: 'nowhere' }), err);
  assert.throws(() => memory.retire({ nodeId: old.id, expectedRevision: old.revision, from: 'nowhere' }), err);
  assert.deepEqual(stateOf(memory, old.id), { state: 'active', revision: 2 });
  assert.equal(graph.listEdges({}).length, 0);
  assert.deepEqual(snapshot(store), before);

  // Wrong-type source nodes are refused before any state logic; a wrong-version memory node is not a v1 memory node.
  assert.throws(() => memory.promote({ nodeId: other.id, expectedRevision: 1, reviewer: 'alice' }), reviewErr('MEMORY_WRONG_TYPE'));
  assert.throws(() => memory.get(otherMemoryVersion.id), reviewErr('MEMORY_WRONG_TYPE'));
  assert.throws(() => memory.expire({ nodeId: other.id, expectedRevision: 1 }), reviewErr('MEMORY_WRONG_TYPE'));
  assert.throws(() => memory.retire({ nodeId: otherMemoryVersion.id, expectedRevision: 1 }), reviewErr('MEMORY_WRONG_TYPE'));
  assert.equal(otherMemoryVersion.schemaVersion, 2);
  assert.deepEqual(snapshot(store), before);
});

test('supersede is atomic: a forced edge failure rolls back the transition, revision, outbox and leaves no edge; retry succeeds', async (t) => {
  const b = await boot(t);
  const { memory, graph, governance, store } = b;
  const old = stateNode(b, 'active', 'edge-fail old');
  const replacement = stateNode(b, 'active', 'edge-fail replacement');
  const before = snapshot(store);
  const beforeReviews = governance.listReviews({ nodeId: old.id }).length;
  const oldRevisions = graph.listRevisions(old.id).length;
  const oldOutbox = store.get('SELECT count(*) AS n FROM gam_outbox').n;
  store.exec("CREATE TRIGGER adv_edge_fail BEFORE INSERT ON gam_edges WHEN NEW.relation = 'superseded-by' BEGIN SELECT RAISE(ABORT, 'forced edge failure'); END");
  assert.throws(() => memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: replacement.id, actor: 'alice' }), /forced edge failure/);
  assert.deepEqual(stateOf(memory, old.id), { state: 'active', revision: old.revision }, 'old node stays active at the same revision');
  assert.equal(graph.listRevisions(old.id).length, oldRevisions, 'no revision row may survive the rollback');
  assert.equal(graph.listEdges({}).length, 0, 'no edge may survive the rollback');
  assert.equal(store.get('SELECT count(*) AS n FROM gam_outbox').n, oldOutbox, 'no outbox event may survive the rollback');
  assert.deepEqual(snapshot(store), before);
  assert.equal(governance.listReviews({ nodeId: old.id }).length, beforeReviews, 'supersede records no review');
  assert.equal(store.transaction(() => 7), 7, 'no transaction depth leaks after the rollback');
  store.exec('DROP TRIGGER adv_edge_fail');
  const superseded = memory.supersede({ nodeId: old.id, expectedRevision: old.revision, byNodeId: replacement.id, actor: 'alice' });
  assert.deepEqual(stateOf(memory, old.id), { state: 'superseded', revision: old.revision + 1 });
  assert.equal(superseded.state, 'superseded');
  assert.equal(graph.listEdges({ fromId: old.id, relation: 'superseded-by', toId: replacement.id }).length, 1);
  assert.equal(memory.get(replacement.id).state, 'active');
});

test('each feature switch disables exactly its own write methods, before validation, and leaves every domain table unchanged', async (t) => {
  const b = await boot(t);
  const { memory, governance, store, switches } = b;
  const source = governance.addSource({ kind: 'doc', uri: 'switch://source' });
  const fixtures = {
    candidate: memory.capture({ ...BASE, title: 'gate candidate' }),
    active: stateNode(b, 'active', 'gate active'),
    contested: stateNode(b, 'contested', 'gate contested'),
    replacement: stateNode(b, 'active', 'gate replacement'),
    retireMe: stateNode(b, 'active', 'gate retire'),
  };
  const cases = [
    ['memory.capture', 'capture', () => memory.capture({ ...BASE, title: 'blocked' })],
    ['memory.review', 'promote', () => memory.promote({ nodeId: fixtures.candidate.id, expectedRevision: fixtures.candidate.revision, reviewer: 'alice' })],
    ['memory.review', 'reject', () => memory.reject({ nodeId: fixtures.candidate.id, expectedRevision: fixtures.candidate.revision, reviewer: 'alice' })],
    ['memory.review', 'contest', () => memory.contest({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision })],
    ['memory.review', 'resolveContest', () => memory.resolveContest({ nodeId: fixtures.contested.id, expectedRevision: fixtures.contested.revision, reviewer: 'alice' })],
    ['memory.lifecycle', 'supersede', () => memory.supersede({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision, byNodeId: fixtures.replacement.id })],
    ['memory.lifecycle', 'expire', () => memory.expire({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision })],
    ['memory.lifecycle', 'retire', () => memory.retire({ nodeId: fixtures.retireMe.id, expectedRevision: fixtures.retireMe.revision })],
    ['memory.evidence', 'attachEvidence', () => memory.attachEvidence({ nodeId: fixtures.candidate.id, sourceId: source.id })],
    ['memory.feedback', 'recordFeedback', () => memory.recordFeedback({ nodeId: fixtures.candidate.id, outcome: 'helped' })],
  ];
  for (const [switchId, method, call] of cases) {
    const before = snapshot(store);
    switches.setEnabled(switchId, false);
    assert.equal(switches.isEnabled(switchId), false);
    assert.throws(call, reviewErr('MEMORY_FEATURE_DISABLED'), switchId + ' off must block ' + method);
    assert.deepEqual(snapshot(store), before, switchId + ' off must not write for ' + method);
    // The feature guard runs before argument validation.
    if (method === 'capture') assert.throws(() => memory.capture(null), reviewErr('MEMORY_FEATURE_DISABLED'));
    switches.setEnabled(switchId, true);
  }
  // Switching off evidence/feedback must not block lifecycle writes and vice versa.
  switches.setEnabled('memory.evidence', false);
  assert.equal(memory.capture({ text: 'still works' }).state, 'candidate');
  switches.setEnabled('memory.evidence', true);
  switches.setEnabled('memory.review', false);
  assert.equal(memory.attachEvidence({ nodeId: fixtures.candidate.id, sourceId: source.id }).nodeId, fixtures.candidate.id);
  switches.setEnabled('memory.review', true);
});

test('memory.pack off cascades to all five dependent features, blocks every write, and still allows reads', async (t) => {
  const b = await boot(t);
  const { memory, governance, store, switches } = b;
  const source = governance.addSource({ kind: 'doc', uri: 'cascade://source' });
  const fixtures = {
    candidate: memory.capture({ ...BASE, title: 'cascade candidate' }),
    active: stateNode(b, 'active', 'cascade active'),
    contested: stateNode(b, 'contested', 'cascade contested'),
    replacement: stateNode(b, 'active', 'cascade replacement'),
    retireMe: stateNode(b, 'active', 'cascade retire'),
  };
  const writes = [
    () => memory.capture({ text: 'blocked' }),
    () => memory.promote({ nodeId: fixtures.candidate.id, expectedRevision: fixtures.candidate.revision, reviewer: 'alice' }),
    () => memory.reject({ nodeId: fixtures.candidate.id, expectedRevision: fixtures.candidate.revision, reviewer: 'alice' }),
    () => memory.contest({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision }),
    () => memory.resolveContest({ nodeId: fixtures.contested.id, expectedRevision: fixtures.contested.revision, reviewer: 'alice' }),
    () => memory.supersede({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision, byNodeId: fixtures.replacement.id }),
    () => memory.expire({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision }),
    () => memory.retire({ nodeId: fixtures.retireMe.id, expectedRevision: fixtures.retireMe.revision }),
    () => memory.attachEvidence({ nodeId: fixtures.candidate.id, sourceId: source.id }),
    () => memory.recordFeedback({ nodeId: fixtures.candidate.id, outcome: 'helped' }),
  ];
  const before = snapshot(store);
  const listed = memory.list().map((node) => node.id).sort();
  switches.setEnabled('memory.pack', false);
  for (const id of ALL_SWITCH_IDS.slice(1)) assert.equal(switches.isEnabled(id), false, id + ' must cascade off');
  for (const call of writes) assert.throws(call, reviewErr('MEMORY_FEATURE_DISABLED'));
  assert.deepEqual(snapshot(store), before, 'master off must not write any row');
  // Reads are not gated by write switches.
  assert.deepEqual(memory.list().map((node) => node.id).sort(), listed);
  assert.deepEqual(memory.get(fixtures.active.id), fixtures.active);
  assert.deepEqual(governance.listEvidence({ nodeId: fixtures.candidate.id }), []);
  // Restoring the master switch restores the defaults for the children.
  switches.setEnabled('memory.pack', true);
  for (const id of ALL_SWITCH_IDS) assert.equal(switches.isEnabled(id), true, id + ' back on after master restore');
  assert.equal(memory.capture({ text: 'after restore' }).state, 'candidate');
  // An explicit child override cannot defeat the master dependency.
  switches.setEnabled('memory.pack', false);
  switches.setEnabled('memory.capture', true);
  assert.equal(switches.get('memory.capture').default, true);
  assert.equal(switches.isEnabled('memory.capture'), false, 'dependsOn memory.pack must win over a child override');
  assert.throws(() => memory.capture({ text: 'override blocked' }), reviewErr('MEMORY_FEATURE_DISABLED'));
  switches.setEnabled('memory.pack', true);
  assert.equal(switches.isEnabled('memory.capture'), true, 'the child override takes effect once the master is back');
  switches.clearOverride('memory.capture');
  assert.equal(switches.isEnabled('memory.capture'), true);
});

test('attachEvidence requires a memory.fact@1 node, a known source and a valid stance, writing nothing on any refusal', async (t) => {
  const { memory, governance, graph, store } = await boot(t);
  const mem = memory.capture({ ...BASE, title: 'evidence target' });
  const other = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: {} });
  const wrongVersion = graph.createNode({ typeId: MEMORY_TYPE_ID, schemaVersion: 2, state: 'candidate', data: { text: 'v2' } });
  const source = governance.addSource({ kind: 'doc', uri: 'evidence://source' });
  const before = snapshot(store);

  for (const nodeId of [undefined, null, '', '   ', 42]) {
    assert.throws(() => memory.attachEvidence({ nodeId, sourceId: source.id }), codeIs('MEMORY_INVALID'), 'blank nodeId ' + String(nodeId));
  }
  assert.throws(() => memory.attachEvidence({ nodeId: 'missing', sourceId: source.id }), reviewErr('MEMORY_NODE_NOT_FOUND'));
  assert.throws(() => memory.attachEvidence({ nodeId: other.id, sourceId: source.id }), reviewErr('MEMORY_WRONG_TYPE'));
  assert.throws(() => memory.attachEvidence({ nodeId: wrongVersion.id, sourceId: source.id }), reviewErr('MEMORY_WRONG_TYPE'));
  for (const sourceId of [undefined, null, '', '   ', 42]) {
    assert.throws(() => memory.attachEvidence({ nodeId: mem.id, sourceId }), codeIs('GOVERNANCE_INVALID'), 'blank/invalid sourceId ' + String(sourceId));
  }
  assert.throws(() => memory.attachEvidence({ nodeId: mem.id, sourceId: 'missing-source' }), codeIs('GOVERNANCE_NOT_FOUND'));
  for (const stance of ['maybe', '__proto__', 'toString', 'SUPPORTS', 42, null, {}]) {
    assert.throws(() => memory.attachEvidence({ nodeId: mem.id, sourceId: source.id, stance }), codeIs('GOVERNANCE_INVALID'), 'stance ' + String(stance));
  }
  assert.throws(() => memory.attachEvidence({ nodeId: mem.id, sourceId: source.id, independenceKey: '   ' }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => memory.attachEvidence({ nodeId: mem.id, sourceId: source.id, excerpt: 42 }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => memory.attachEvidence({ nodeId: mem.id, sourceId: source.id, actor: 42 }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => memory.attachEvidence({ nodeId: other.id, sourceId: 'missing-source', stance: 'maybe' }), reviewErr('MEMORY_WRONG_TYPE'), 'type guard runs before governance');
  assert.deepEqual(snapshot(store), before, 'refused evidence calls must not write a row');
  assert.equal(governance.listEvidence({ nodeId: mem.id }).length, 0);
  assert.equal(governance.listEvidence({ nodeId: other.id }).length, 0);
});

test('attachEvidence and recordFeedback delegate valid writes and validate outcomes per governance', async (t) => {
  const { memory, governance, graph, store } = await boot(t);
  const mem = memory.capture({ ...BASE, title: 'delegation target' });
  const other = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: {} });
  const source = governance.addSource({ kind: 'conversation', uri: 'session://m' });

  const defaults = memory.attachEvidence({ nodeId: mem.id, sourceId: source.id });
  assert.equal(defaults.nodeId, mem.id);
  assert.equal(defaults.sourceId, source.id);
  assert.equal(defaults.stance, 'supports');
  assert.equal(defaults.independenceKey, source.id, 'independenceKey defaults to sourceId');
  assert.equal(defaults.excerpt, null);
  for (const [stance, key] of [['contradicts', 'independent-1'], ['context', 'independent-2']]) {
    const ev = memory.attachEvidence({ nodeId: mem.id, sourceId: source.id, stance, independenceKey: key, excerpt: 'quote ' + stance, actor: 'alice', id: 'ev-' + stance });
    assert.equal(ev.stance, stance);
    assert.equal(ev.independenceKey, key);
    assert.equal(ev.excerpt, 'quote ' + stance);
    assert.equal(ev.actor, 'alice');
    assert.equal(ev.id, 'ev-' + stance);
  }
  assert.deepEqual(governance.listEvidence({ nodeId: mem.id }).map((ev) => ev.stance).sort(), ['context', 'contradicts', 'supports']);
  assert.equal(governance.listEvidence({ nodeId: other.id }).length, 0);

  const beforeFeedback = snapshot(store);
  for (const nodeId of ['missing', other.id, undefined, '', '   ']) {
    const expected = nodeId === 'missing' ? 'MEMORY_NODE_NOT_FOUND' : nodeId === other.id ? 'MEMORY_WRONG_TYPE' : 'MEMORY_INVALID';
    assert.throws(() => memory.recordFeedback({ nodeId, outcome: 'helped' }), reviewErr(expected), 'feedback node ' + String(nodeId));
  }
  for (const outcome of [undefined, null, '', 'maybe', '__proto__', 42]) {
    assert.throws(() => memory.recordFeedback({ nodeId: mem.id, outcome }), codeIs('GOVERNANCE_INVALID'), 'outcome ' + String(outcome));
  }
  assert.deepEqual(snapshot(store), beforeFeedback, 'invalid feedback must not write');

  const fb = memory.recordFeedback({ nodeId: mem.id, outcome: 'hurt', actor: 'bob', note: 'did not help', id: 'fb-1' });
  assert.equal(fb.nodeId, mem.id);
  assert.equal(fb.outcome, 'hurt');
  assert.equal(fb.actor, 'bob');
  assert.equal(fb.note, 'did not help');
  assert.equal(fb.id, 'fb-1');
  assert.equal(memory.recordFeedback({ nodeId: mem.id, outcome: 'neutral' }).outcome, 'neutral');
  assert.equal(memory.recordFeedback({ nodeId: mem.id, outcome: 'helped' }).outcome, 'helped');
  assert.deepEqual(governance.listFeedback({ nodeId: mem.id }).map((item) => item.outcome).sort(), ['helped', 'hurt', 'neutral']);
  assert.equal(governance.listFeedback({ nodeId: other.id }).length, 0);
});

test('list returns memory.fact@1 nodes only and applies state, theme, kind and limit as AND filters', async (t) => {
  const { memory, graph } = await boot(t);
  const a = memory.capture({ ...BASE, title: 'a', theme: 'alpha', kind: 'preference' });
  const b = memory.capture({ ...BASE, title: 'b', theme: 'beta', kind: 'fact' });
  const c = memory.promote({ nodeId: memory.capture({ ...BASE, title: 'c', theme: 'alpha', kind: 'fact' }).id, expectedRevision: 1, reviewer: 'alice' });
  const d = memory.capture({ ...BASE, title: 'd', theme: 'alpha', kind: 'preference' });
  const noTheme = memory.capture({ text: 'no theme or kind' });
  const other = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: { theme: 'alpha', kind: 'preference' } });
  const wrongVersion = graph.createNode({ typeId: MEMORY_TYPE_ID, schemaVersion: 2, state: 'candidate', data: { text: 'v2', theme: 'alpha', kind: 'preference' } });
  const ids = (nodes) => nodes.map((node) => node.id).sort();
  const expected = (...nodes) => ids(nodes);

  assert.deepEqual(ids(memory.list()), expected(a, b, c, d, noTheme), 'only memory.fact nodes; other types are excluded');
  assert.deepEqual(ids(memory.list({ state: 'candidate' })), expected(a, b, d, noTheme));
  assert.deepEqual(ids(memory.list({ state: 'active' })), expected(c));
  assert.deepEqual(ids(memory.list({ state: 'retired' })), []);
  assert.deepEqual(ids(memory.list({ theme: 'alpha' })), expected(a, c, d));
  assert.deepEqual(ids(memory.list({ theme: 'beta' })), expected(b));
  assert.deepEqual(ids(memory.list({ kind: 'fact' })), expected(b, c));
  assert.deepEqual(ids(memory.list({ kind: 'preference' })), expected(a, d));
  assert.deepEqual(ids(memory.list({ theme: 'alpha', kind: 'fact' })), expected(c));
  assert.deepEqual(ids(memory.list({ state: 'candidate', theme: 'alpha', kind: 'preference' })), expected(a, d));
  assert.deepEqual(ids(memory.list({ state: 'active', theme: 'alpha', kind: 'preference' })), []);
  assert.equal(memory.list({ theme: 'alpha', limit: 2 }).length, 2);
  assert.equal(memory.list({ limit: 1 }).length, 1);
  assert.equal(memory.list({ limit: 999 }).length, 5);
  for (const node of memory.list()) { assert.equal(node.typeId, MEMORY_TYPE_ID); assert.equal(node.schemaVersion, MEMORY_SCHEMA_VERSION, 'list must only return memory.fact@1'); }
  assert.equal(ids(memory.list()).includes(wrongVersion.id), false, 'a raw memory.fact@2 node is not a listed memory.fact@1 node');
  assert.equal(ids(memory.list({ theme: 'alpha' })).includes(wrongVersion.id), false);
  assert.throws(() => memory.get(wrongVersion.id), reviewErr('MEMORY_WRONG_TYPE'));
  assert.ok(other.id);
  for (const [label, options] of [
    ['null', null], ['array', []], ['string', 'candidate'], ['number', 5],
    ['inherited options', Object.create({ state: 'candidate' })],
  ]) {
    assert.throws(() => memory.list(options), reviewErr('MEMORY_INVALID'), 'list options: ' + label);
  }
  for (const field of ['state', 'theme', 'kind']) {
    for (const value of ['', '   ', 5, null, {}, []]) {
      assert.throws(() => memory.list({ [field]: value }), reviewErr('MEMORY_INVALID'), 'list ' + field + ' ' + JSON.stringify(value));
    }
  }
  for (const value of [0, -1, 1.5, '2', null, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => memory.list({ limit: value }), reviewErr('MEMORY_INVALID'), 'list limit ' + String(value));
  }
});

test('list reads state/theme/kind/limit from options getters exactly once (no validation/filter drift)', async (t) => {
  const { memory } = await boot(t);
  const a = memory.capture({ ...BASE, title: 'alpha pref 1', theme: 'alpha', kind: 'preference' });
  memory.capture({ ...BASE, title: 'beta fact', theme: 'beta', kind: 'fact' });
  memory.capture({ ...BASE, title: 'alpha fact', theme: 'alpha', kind: 'fact' });
  const memoryPromoted = memory.promote({ nodeId: memory.capture({ ...BASE, title: 'alpha pref 2', theme: 'alpha', kind: 'preference' }).id, expectedRevision: 1, reviewer: 'alice' });
  const reads = { state: 0, theme: 0, kind: 0, limit: 0 };
  const options = {
    get state() { reads.state += 1; return reads.state === 1 ? 'candidate' : 'active'; },
    get theme() { reads.theme += 1; return reads.theme === 1 ? 'alpha' : 'beta'; },
    get kind() { reads.kind += 1; return reads.kind === 1 ? 'preference' : 'fact'; },
    get limit() { reads.limit += 1; return reads.limit === 1 ? 5 : 1; },
  };
  const filtered = memory.list(options);
  assert.deepEqual(filtered.map((node) => node.id), [a.id], 'the result must follow the first-read option values');
  assert.ok(!filtered.some((node) => node.id === memoryPromoted.id));
  for (const key of Object.keys(reads)) assert.equal(reads[key], 1, 'list must read each option getter once: ' + key);
});

test('registerMemoryDefinition is idempotent on repeat calls and keeps schema definitions, switch overrides and the service stable', async (t) => {
  const { memory, schemas, switches, kernel } = await boot(t);
  const definition = schemas.require(MEMORY_TYPE_ID, 1);
  switches.setEnabled('memory.capture', false);
  assert.equal(switches.isEnabled('memory.capture'), false);
  for (let i = 0; i < 3; i += 1) assert.doesNotThrow(() => registerMemoryDefinition(schemas, switches));
  assert.equal(kernel.switches.size, 7);
  assert.equal(schemas.list().length, 1);
  assert.equal(schemas.list('memory.fact').length, 1);
  assert.equal(schemas.require(MEMORY_TYPE_ID, 1), definition, 'the registered definition object is reused, not replaced');
  assert.equal(switches.isEnabled('memory.capture'), false, 're-registration must not clear the stored override');
  assert.equal(switches.get('memory.capture').dependsOn[0], 'memory.pack');
  assert.throws(() => memory.capture(BASE), reviewErr('MEMORY_FEATURE_DISABLED'));
  switches.setEnabled('memory.capture', true);
  assert.equal(memory.capture(BASE).state, 'candidate');
});

for (const key of ['writeGate', 'governance', 'featureSwitches', 'schemaRegistry', 'gamGraph', 'sqliteStore']) {
  test('remounting ' + key + ' restarts memory-pack and re-registers schema/switches without duplicates', async (t) => {
    const b = await boot(t);
    const before = b.memory.capture({ ...BASE, title: 'before remount' });
    const definitions = b.schemas.list().length;
    const plugins = {
      writeGate: writeGatePlugin, governance: governancePlugin, featureSwitches: featureSwitchHubPlugin,
      schemaRegistry: schemaRegistryPlugin, gamGraph: gamGraphPlugin, sqliteStore: sqliteStorePlugin,
    };
    const handleKey = { writeGate: 'writeGate', governance: 'governance', featureSwitches: 'switches', schemaRegistry: 'schemas', gamGraph: 'graph', sqliteStore: 'sqlite' }[key];
    await b.handles[handleKey].dispose();
    assert.notEqual(b.handles.memory.state, 'active', 'memory-pack must stop while its dependency is gone');
    const next = key === 'sqliteStore' ? b.kernel.plugin(plugins[key], { dataRoot: b.root }) : b.kernel.plugin(plugins[key]);
    await next.whenReady();
    await b.handles.memory.whenReady();
    assert.equal(b.handles.memory.state, 'active');
    assert.equal(b.kernel.switches.size, 7, 'no duplicate switch entries after remount');
    const fresh = {
      memory: b.kernel.ctx.get(MEMORY_PACK_SERVICE), schemas: b.kernel.ctx.get('schemaRegistry'),
      switches: b.kernel.ctx.get('featureSwitches'), graph: b.kernel.ctx.get('gamGraph'), store: b.kernel.ctx.get('sqliteStore'),
    };
    assert.equal(fresh.schemas.has(MEMORY_TYPE_ID, 1), true);
    assert.equal(fresh.schemas.list('memory.fact').length, 1, 'memory.fact@1 registered exactly once');
    assert.ok(fresh.schemas.list().length >= definitions);
    assert.deepEqual(fresh.memory.get(before.id), before, 'persisted nodes survive the dependency remount');
    for (const id of ALL_SWITCH_IDS) assert.equal(fresh.switches.isEnabled(id), true, id + ' after remount');
    assert.equal(fresh.memory.capture({ ...BASE, title: 'after remount' }).state, 'candidate');
    assert.doesNotThrow(() => registerMemoryDefinition(fresh.schemas, fresh.switches));
    assert.equal(b.kernel.switches.size, 7);
    assert.equal(fresh.schemas.list('memory.fact').length, 1);
    assert.ok(fresh.graph.listNodes({ typeId: MEMORY_TYPE_ID }).length >= 2);
    assert.ok(fresh.store.transaction(() => 1) === 1);
  });
}

test('disposing and re-adding the memory-pack plugin itself reuses the manifest and schema and keeps nodes usable', async (t) => {
  const { kernel, handles, memory, schemas } = await boot(t);
  const before = memory.capture({ ...BASE, title: 'before self remount' });
  const definition = schemas.require(MEMORY_TYPE_ID, 1);
  await handles.memory.dispose();
  assert.equal(handles.memory.state, 'stopped');
  const next = kernel.plugin(memoryPackPlugin);
  await next.whenReady();
  assert.equal(next.state, 'active');
  assert.equal(kernel.switches.size, 7);
  assert.equal(kernel.ctx.get('schemaRegistry').require(MEMORY_TYPE_ID, 1), definition);
  assert.equal(kernel.ctx.get('schemaRegistry').list('memory.fact').length, 1);
  const replayed = kernel.ctx.get(MEMORY_PACK_SERVICE);
  assert.notEqual(replayed, memory);
  assert.deepEqual(replayed.get(before.id), before);
  const created = replayed.capture({ ...BASE, title: 'after self remount' });
  assert.equal(replayed.promote({ nodeId: created.id, expectedRevision: 1, reviewer: 'alice' }).state, 'active');
});

test('feature switch overrides survive a featureSwitchHub remount and still guard writes', async (t) => {
  const { kernel, handles, switches, memory } = await boot(t);
  switches.setEnabled('memory.capture', false);
  const before = memory.capture; // the old service reference must be replaced on remount
  await handles.switches.dispose();
  const next = kernel.plugin(featureSwitchHubPlugin);
  await next.whenReady();
  await handles.memory.whenReady();
  const fresh = { switches: kernel.ctx.get('featureSwitches'), memory: kernel.ctx.get(MEMORY_PACK_SERVICE) };
  assert.notEqual(fresh.switches, switches);
  assert.notEqual(fresh.memory, before);
  assert.equal(fresh.switches.isEnabled('memory.capture'), false, 'the persisted override must be reloaded');
  assert.throws(() => fresh.memory.capture(BASE), reviewErr('MEMORY_FEATURE_DISABLED'));
  assert.equal(fresh.memory.list().length, 0);
  fresh.switches.setEnabled('memory.capture', true);
  assert.equal(fresh.memory.capture(BASE).state, 'candidate');
});

test('capture snapshots a stateful getter once at entry and persists exactly the first-read value', async (t) => {
  const { memory } = await boot(t);
  let reads = 0;
  const stateful = { get text() { reads += 1; return 'first read'; }, title: 'stateful' };
  const node = memory.capture(stateful);
  assert.equal(reads, 1, 'text must be read exactly once at entry');
  assert.equal(node.data.text, 'first read');
  assert.deepEqual(memory.get(node.id).data, { text: 'first read', title: 'stateful' });

  // A getter whose second read would return a non-string never gets a second read.
  let driftingReads = 0;
  const drifting = { get text() { driftingReads += 1; return driftingReads === 1 ? 'valid first' : 42; } };
  const kept = memory.capture(drifting);
  assert.equal(driftingReads, 1);
  assert.equal(kept.data.text, 'valid first');
  assert.equal(memory.list().length, 2);

  // A getter whose first read is invalid is still rejected by the schema, and the second value never leaks in.
  let invalidReads = 0;
  const invalid = { get text() { invalidReads += 1; return invalidReads === 1 ? 42 : 'valid second'; } };
  assert.throws(() => memory.capture(invalid), codeIs('WRITE_VALIDATION_FAILED'));
  assert.equal(invalidReads, 1, 'a rejected capture must not re-read the getter');
  assert.equal(memory.list().length, 2, 'rejected stateful capture must not add a node');
  assert.equal(memory.list().some((item) => item.data.text === 42 || item.data.text === 'valid second'), false);
});

// ---- [REGRESSION] stateful getter re-read (fixed by snapshotting input once at entry). Every
// public write method does input = { ...input } before validation, so the first-read node/reviewer
// is the one validated, reviewed, transitioned and written; list() is scoped to memory.fact@1 and
// registerMemoryDefinition refuses a conflicting existing definition without overwriting it.

test('[REGRESSION] attachEvidence snapshots nodeId once: a stateful getter attaches evidence to the first-read memory node, never to a foreign node', async (t) => {
  const { memory, governance, graph } = await boot(t);
  const mem = memory.capture({ ...BASE, title: 'the validated memory node' });
  const foreign = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: {} });
  const source = governance.addSource({ kind: 'doc', uri: 'getter://foreign' });
  let reads = 0;
  const input = { get nodeId() { reads += 1; return reads === 1 ? mem.id : foreign.id; }, sourceId: source.id };
  const evidence = memory.attachEvidence(input);
  assert.equal(reads, 1, 'nodeId must be snapshotted once at entry');
  assert.equal(evidence.nodeId, mem.id, 'evidence must be attached to the first-read memory node');
  assert.equal(governance.listEvidence({ nodeId: mem.id }).length, 1);
  assert.equal(governance.listEvidence({ nodeId: foreign.id }).length, 0, 'no evidence may reach the non-memory node');
});

test('[REGRESSION] recordFeedback snapshots nodeId once: a stateful getter records feedback on the first-read memory node, never on a foreign node', async (t) => {
  const { memory, governance, graph } = await boot(t);
  const mem = memory.capture({ ...BASE, title: 'the validated memory node' });
  const foreign = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: {} });
  let reads = 0;
  const input = { get nodeId() { reads += 1; return reads === 1 ? mem.id : foreign.id; }, outcome: 'helped', note: 'first-read attribution' };
  const feedback = memory.recordFeedback(input);
  assert.equal(reads, 1, 'nodeId must be snapshotted once at entry');
  assert.equal(feedback.nodeId, mem.id, 'feedback must be recorded on the first-read memory node');
  assert.equal(governance.listFeedback({ nodeId: mem.id }).length, 1);
  assert.equal(governance.listFeedback({ nodeId: foreign.id }).length, 0, 'no feedback may reach the non-memory node');
});

test('[REGRESSION] stateful nodeId getter in promote/reject/resolveContest is snapshotted once: the first node is transitioned and carries the review', async (t) => {
  const { memory, governance } = await boot(t);
  for (const op of ['promote', 'reject', 'resolveContest']) {
    let a;
    let b;
    if (op === 'resolveContest') {
      a = stateNode({ memory }, 'contested', 'review split A ' + op);
      b = stateNode({ memory }, 'contested', 'review split B ' + op);
    } else {
      a = memory.capture({ ...BASE, title: 'review split A ' + op });
      b = memory.capture({ ...BASE, title: 'review split B ' + op });
    }
    const reviewsBeforeA = governance.listReviews({ nodeId: a.id }).length;
    const reviewsBeforeB = governance.listReviews({ nodeId: b.id }).length;
    const stateBeforeB = memory.get(b.id).state;
    let reads = 0;
    const input = { expectedRevision: a.revision, reviewer: 'alice', get nodeId() { reads += 1; return reads === 1 ? a.id : b.id; } };
    const result = memory[op](input);
    assert.equal(reads, 1, op + ': nodeId must be snapshotted once at entry');
    assert.equal(result.id, a.id, op + ': the first-read node must be the transitioned node');
    const targetState = op === 'reject' ? 'rejected' : 'active';
    assert.equal(memory.get(a.id).state, targetState, op + ': the first-read node must be transitioned');
    assert.equal(memory.get(b.id).state, stateBeforeB, op + ': the other node must not be transitioned');
    assert.equal(governance.listReviews({ nodeId: a.id }).length, reviewsBeforeA + 1, op + ': the review must belong to the transitioned node');
    assert.equal(governance.listReviews({ nodeId: b.id }).length, reviewsBeforeB, op + ': the untouched node must not carry the review');
  }
});

test('[REGRESSION] stateful nodeId getter in contest/expire/retire is snapshotted once: the first node is validated and transitioned, the other is untouched', async (t) => {
  const { memory } = await boot(t);
  const cases = [
    ['contest', 'active', 'active', 'contested'],
    ['expire', 'active', 'active', 'expired'],
    ['retire', 'candidate', 'candidate', 'retired'],
  ];
  for (const [op, source, expectedSource, targetState] of cases) {
    const a = stateNode({ memory }, source, 'validate split A ' + op);
    const b = stateNode({ memory }, source, 'validate split B ' + op);
    let reads = 0;
    const input = { get nodeId() { reads += 1; return reads === 1 ? a.id : b.id; }, expectedRevision: a.revision };
    const result = memory[op](input);
    assert.equal(reads, 1, op + ': nodeId must be snapshotted once at entry');
    assert.equal(result.id, a.id, op + ': the first-read node must be the transitioned node');
    assert.equal(memory.get(a.id).state, targetState, op + ': the node whose state was validated must be the one transitioned');
    assert.equal(memory.get(b.id).state, expectedSource, op + ': the other node must not be transitioned');
  }
});

test('[REGRESSION] stateful nodeId getter in supersede is snapshotted once: the first node is transitioned and the edge comes from it', async (t) => {
  const { memory, graph } = await boot(t);
  const a = stateNode({ memory }, 'active', 'supersede split A');
  const b = stateNode({ memory }, 'active', 'supersede split B');
  const replacement = memory.capture({ ...BASE, title: 'supersede split replacement' });
  let reads = 0;
  const input = { get nodeId() { reads += 1; return reads === 1 ? a.id : b.id; }, expectedRevision: 2, byNodeId: replacement.id };
  const result = memory.supersede(input);
  assert.equal(reads, 1, 'nodeId must be snapshotted once at entry');
  assert.equal(result.id, a.id);
  assert.equal(memory.get(a.id).state, 'superseded', 'the first-read node must be the superseded one');
  assert.equal(memory.get(b.id).state, 'active', 'the other node must stay active');
  const edges = graph.listEdges({ toId: replacement.id, relation: 'superseded-by' });
  assert.deepEqual(edges.map((edge) => edge.fromId), [a.id], 'the superseded-by edge must point from the transitioned old node');
});

test('[REGRESSION] a stateful reviewer getter is snapshotted once: the validated first-read reviewer is the one recorded', async (t) => {
  const { memory, governance } = await boot(t);
  const node = memory.capture({ ...BASE, title: 'reviewer drift' });
  let reads = 0;
  const input = { nodeId: node.id, expectedRevision: 1, get reviewer() { reads += 1; return reads === 1 ? 'alice' : 'mallory'; } };
  const promoted = memory.promote(input);
  assert.equal(reads, 1, 'reviewer must be snapshotted once at entry');
  assert.equal(promoted.state, 'active');
  const reviews = governance.listReviews({ nodeId: node.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].reviewer, 'alice', 'the recorded reviewer must be the first-read value the required-reviewer guard validated');
});

test('[REGRESSION] registerMemoryDefinition refuses a conflicting existing memory.fact@1 definition without overwriting it or providing a service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4a-adv-conflict-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  const schemas = kernel.ctx.get('schemaRegistry');
  const switches = kernel.ctx.get('featureSwitches');
  const conflicting = {
    ...MEMORY_TYPE_DEFINITION,
    transitions: { ...MEMORY_TYPE_DEFINITION.transitions, candidate: ['active'] },
  };
  schemas.register(conflicting);
  const before = schemas.require(MEMORY_TYPE_ID, 1);
  assert.throws(() => registerMemoryDefinition(schemas, switches), (error) => error instanceof MemoryPackError && error.code === 'MEMORY_SCHEMA_CONFLICT');
  assert.equal(schemas.require(MEMORY_TYPE_ID, 1), before, 'the existing conflicting definition must not be overwritten');
  assert.equal(schemas.list('memory.fact').length, 1);
  // Applying the plugin over the conflicting registry also rejects, and no memoryPack service is provided.
  await assert.rejects(async () => {
    const handle = kernel.plugin(memoryPackPlugin);
    await handle.whenReady();
  }, (error) => error instanceof MemoryPackError && error.code === 'MEMORY_SCHEMA_CONFLICT');
  assert.equal(kernel.ctx.get(MEMORY_PACK_SERVICE), undefined);
  assert.deepEqual(schemas.require(MEMORY_TYPE_ID, 1).transitions.candidate, ['active'], 'the conflicting definition is left intact for its owner');
});
