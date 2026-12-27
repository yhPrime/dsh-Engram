// plan: K4b adversarial tests for engram-experience-pack (packages/packs/experience).
// Contract: docs/plans/2026-12-22-k4b-experience-pack.md + packages/packs/experience/README.md.
// Every test drives the pack through the real kernel wiring (sqliteStore, schemaRegistry, gamGraph,
// writeGate, governance, featureSwitches) and asserts the error code plus that nothing was written.
// No src is modified by this file. Confirmed [DEFECT] tests would be marked; none is currently known.
// Observations that are not contract violations are reported to the lead, not asserted as failures.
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
import { EXPERIENCE_PACK_METHODS } from 'engram-contracts';
import {
  ExperiencePackError, EXPERIENCE_TYPE_DEFINITION, EXPERIENCE_TYPE_ID, EXPERIENCE_SCHEMA_VERSION,
  EXPERIENCE_SWITCHES, EXPERIENCE_PACK_SERVICE, experiencePackPlugin, registerExperienceDefinition,
} from '../src/index.js';

const BASE = {
  text: 'Close SQLite handles before removing a temp directory.',
  title: 'Temp ordering', theme: 'testing', tags: ['node', 'temp'], conditions: ['windows'],
  scope: 'tests', confidence: 0.9,
};
const DOMAIN_TABLES = [
  'gam_nodes', 'gam_node_revisions', 'gam_edges', 'gam_outbox',
  'governance_sources', 'governance_evidence', 'governance_reviews', 'governance_feedback', 'write_commands',
];
const ALL_SWITCH_IDS = ['experience.pack', 'experience.capture', 'experience.evidence', 'experience.verify', 'experience.lifecycle', 'experience.feedback', 'experience.distill', 'experience.telemetry', 'experience.trial', 'experience.growth'];
const STATES = ['candidate', 'verified', 'active', 'weakened', 'stale', 'superseded', 'retired'];
const LIFECYCLE_OPS = ['verify', 'activate', 'weaken', 'stale', 'reactivate', 'supersede', 'retire'];
const LEGAL = {
  candidate: { verify: 'verified', retire: 'retired' },
  verified: { activate: 'active', retire: 'retired' },
  active: { weaken: 'weakened', stale: 'stale', supersede: 'superseded', retire: 'retired' },
  weakened: { stale: 'stale', reactivate: 'active', supersede: 'superseded', retire: 'retired' },
  stale: { reactivate: 'active', retire: 'retired' },
  superseded: { retire: 'retired' },
  retired: {},
};

const expErr = (code) => (error) => error instanceof ExperiencePackError && error.code === code;
const codeIs = (code) => (error) => Boolean(error) && error.code === code;
const snapshot = (store) => Object.fromEntries(DOMAIN_TABLES.map((table) => [table, store.get('SELECT count(*) AS n FROM ' + table).n]));
const stateOf = (pack, id) => ({ state: pack.get(id).state, revision: pack.get(id).revision });

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4b-adv-'));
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
  handles.experience = kernel.plugin(experiencePackPlugin); await handles.experience.whenReady();
  return {
    kernel, root, handles,
    pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'),
    schemas: kernel.ctx.get('schemaRegistry'),
    store: kernel.ctx.get('sqliteStore'),
    writeGate: kernel.ctx.get('writeGate'),
  };
}

// A candidate that already satisfies both verify gates: two distinct default independenceKeys (source ids)
// and one helped outcome. Its revision is still 1 (evidence/feedback do not move a candidate).
function gateReadyCandidate(b, title) {
  const node = b.pack.capture({ ...BASE, title: title || 'gate-ready candidate' });
  const sourceA = b.governance.addSource({ kind: 'conversation', uri: 'gate://' + node.id + '/a' });
  const sourceB = b.governance.addSource({ kind: 'conversation', uri: 'gate://' + node.id + '/b' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceA.id, excerpt: 'first independent' });
  b.pack.attachEvidence({ nodeId: node.id, sourceId: sourceB.id, excerpt: 'second independent' });
  b.pack.recordOutcome({ nodeId: node.id, outcome: 'helped', note: 'worked in use' });
  return b.pack.get(node.id);
}

// Build an experience.lesson@1 node in the requested state using only public pack methods.
function stateNode(b, state, title) {
  const label = title || ('state ' + state);
  const base = { ...BASE, title: label };
  if (state === 'candidate') return b.pack.capture(base);
  const node = gateReadyCandidate(b, label);
  let current = b.pack.verify({ nodeId: node.id, expectedRevision: node.revision });
  if (state === 'verified') return current;
  current = b.pack.activate({ nodeId: current.id, expectedRevision: current.revision });
  if (state === 'active') return current;
  if (state === 'weakened') return b.pack.weaken({ nodeId: current.id, expectedRevision: current.revision });
  if (state === 'stale') return b.pack.stale({ nodeId: current.id, expectedRevision: current.revision });
  if (state === 'superseded') {
    const replacement = b.pack.capture({ ...BASE, title: label + ' replacement' });
    return b.pack.supersede({ nodeId: current.id, expectedRevision: current.revision, byNodeId: replacement.id });
  }
  if (state === 'retired') return b.pack.retire({ nodeId: current.id, expectedRevision: current.revision });
  throw new Error('unknown state: ' + state);
}

test('experience.lesson@1 definition, error type and all ten switches are canonical, deeply frozen and registered verbatim', async (t) => {
  const { pack, schemas, switches, kernel } = await boot(t);
  const def = schemas.require(EXPERIENCE_TYPE_ID, 1);
  assert.deepEqual(def, EXPERIENCE_TYPE_DEFINITION);
  assert.equal(EXPERIENCE_TYPE_ID, 'experience.lesson');
  assert.equal(EXPERIENCE_SCHEMA_VERSION, 1);
  assert.equal(EXPERIENCE_PACK_SERVICE, 'experiencePack');
  assert.equal(def.typeId, 'experience.lesson');
  assert.equal(def.schemaVersion, 1);
  assert.equal(def.owner, 'experience-pack');
  assert.equal(def.initialState, 'candidate');
  assert.deepEqual([...def.states], STATES);
  assert.deepEqual(def.transitions, {
    candidate: ['verified', 'retired'],
    verified: ['active', 'retired'],
    active: ['weakened', 'stale', 'superseded', 'retired'],
    weakened: ['active', 'stale', 'superseded', 'retired'],
    stale: ['active', 'retired'],
    superseded: ['retired'],
  });
  assert.equal(Object.prototype.hasOwnProperty.call(def.transitions, 'retired'), false, 'retired is terminal');
  assert.deepEqual(def.schema.required, ['text']);
  assert.equal(def.schema.additionalProperties, false);
  assert.deepEqual(Object.keys(def.schema.properties), ['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence', 'environment', 'validFrom', 'validUntil']);
  assert.deepEqual(def.schema.properties.text, { type: 'string', minLength: 1, maxLength: 4000 });
  assert.deepEqual(def.schema.properties.title, { type: 'string', minLength: 1, maxLength: 120 });
  assert.deepEqual(def.schema.properties.theme, { type: 'string', minLength: 1, maxLength: 120 });
  assert.deepEqual(def.schema.properties.conditions, { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 16 });
  assert.deepEqual(def.schema.properties.tags, { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 16 });
  assert.deepEqual(def.schema.properties.scope, { type: 'string', minLength: 1, maxLength: 160 });
  assert.deepEqual(def.schema.properties.confidence, { type: 'number', minimum: 0, maximum: 1 });
  assert.deepEqual(def.schema.properties.environment, { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' });
  assert.equal(typeof def.schema.properties.validFrom.pattern, 'string');
  assert.equal(typeof def.schema.properties.validUntil.pattern, 'string');

  const deepFrozen = (value, seen = new Set()) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    assert.ok(Object.isFrozen(value));
    for (const key of Reflect.ownKeys(value)) deepFrozen(value[key], seen);
  };
  deepFrozen(EXPERIENCE_TYPE_DEFINITION);
  deepFrozen(EXPERIENCE_SWITCHES);
  assert.throws(() => { EXPERIENCE_TYPE_DEFINITION.states.push('x'); }, TypeError);
  assert.throws(() => { EXPERIENCE_TYPE_DEFINITION.transitions.candidate.push('active'); }, TypeError);
  assert.throws(() => { EXPERIENCE_SWITCHES[0].default = false; }, TypeError);
  assert.throws(() => { EXPERIENCE_SWITCHES[1].dependsOn.push('x'); }, TypeError);

  assert.equal(EXPERIENCE_SWITCHES.length, 10);
  assert.deepEqual(EXPERIENCE_SWITCHES.map((entry) => entry.id), ALL_SWITCH_IDS);
  for (const entry of EXPERIENCE_SWITCHES) {
    assert.equal(entry.owner, 'experience-pack');
    assert.equal(entry.default, entry.id === 'experience.distill' || entry.id === 'experience.telemetry' || entry.id === 'experience.trial' || entry.id === 'experience.growth' ? false : true);
    assert.equal(typeof entry.title, 'string');
    assert.ok(entry.title.length > 0);
    assert.ok(entry.effect.frontend.length > 0 && entry.effect.backend.length > 0);
    assert.deepEqual(entry.dependsOn || [], entry.id === 'experience.pack' ? [] : ['experience.pack']);
    const registered = switches.get(entry.id);
    assert.equal(registered.id, entry.id);
    assert.equal(registered.title, entry.title);
    assert.equal(registered.owner, entry.owner);
    assert.equal(registered.default, entry.default);
    assert.deepEqual(registered.effect, entry.effect);
    assert.deepEqual(registered.dependsOn || [], entry.dependsOn || []);
    assert.equal(switches.isEnabled(entry.id), entry.default);
  }
  assert.equal(kernel.switches.size, 10);
  assert.equal(EXPERIENCE_PACK_METHODS.length, 13);
  for (const method of EXPERIENCE_PACK_METHODS) assert.equal(typeof pack[method], 'function', 'ExperiencePack.' + method);
  const error = new ExperiencePackError('EXPERIENCE_INVALID', 'bad input', { field: 'text' });
  assert.equal(error.name, 'ExperiencePackError');
  assert.equal(error.code, 'EXPERIENCE_INVALID');
  assert.equal(error.message, 'bad input');
  assert.deepEqual(error.details, { field: 'text' });
  assert.ok(error instanceof Error);
  assert.equal(new ExperiencePackError('EXPERIENCE_INVALID').message, 'EXPERIENCE_INVALID');
});

test('experience.lesson@1 schema accepts the exact boundary values and rejects every out-of-bound shape without writing', async (t) => {
  const { pack, store } = await boot(t);
  const accepted = [
    ['minimal', { text: 'x' }],
    ['text exactly 4000 code points', { text: 'a'.repeat(4000) }],
    ['all maximums', {
      text: 'x', title: 't'.repeat(120), theme: 'e'.repeat(120),
      conditions: Array.from({ length: 16 }, () => 'c'.repeat(40)),
      tags: Array.from({ length: 16 }, () => 'g'.repeat(40)),
      scope: 's'.repeat(160), confidence: 1,
    }],
    ['confidence zero', { text: 'x', confidence: 0 }],
    ['confidence fraction', { text: 'x', confidence: 0.25 }],
    ['empty conditions and tags', { text: 'x', conditions: [], tags: [] }],
  ];
  for (const [label, input] of accepted) {
    const node = pack.capture(input);
    assert.equal(node.typeId, EXPERIENCE_TYPE_ID, label);
    assert.equal(node.state, 'candidate', label);
    assert.deepEqual({ ...node.data }, input, label + ': persisted data must be the accepted input');
  }
  assert.equal(pack.list().length, accepted.length);

  const invalid = [
    ['missing text', {}, 'WRITE_VALIDATION_FAILED'],
    ['undefined text', { text: undefined }, 'WRITE_VALIDATION_FAILED'],
    ['null text', { text: null }, 'WRITE_VALIDATION_FAILED'],
    ['empty text', { text: '' }, 'WRITE_VALIDATION_FAILED'],
    ['text 4001', { text: 'a'.repeat(4001) }, 'WRITE_VALIDATION_FAILED'],
    ['number text', { text: 42 }, 'WRITE_VALIDATION_FAILED'],
    ['array text', { text: ['x'] }, 'WRITE_VALIDATION_FAILED'],
    ['empty title', { text: 'x', title: '' }, 'WRITE_VALIDATION_FAILED'],
    ['title 121', { text: 'x', title: 't'.repeat(121) }, 'WRITE_VALIDATION_FAILED'],
    ['number title', { text: 'x', title: 5 }, 'WRITE_VALIDATION_FAILED'],
    ['null title', { text: 'x', title: null }, 'WRITE_VALIDATION_FAILED'],
    ['empty theme', { text: 'x', theme: '' }, 'WRITE_VALIDATION_FAILED'],
    ['theme 121', { text: 'x', theme: 'e'.repeat(121) }, 'WRITE_VALIDATION_FAILED'],
    ['object theme', { text: 'x', theme: {} }, 'WRITE_VALIDATION_FAILED'],
    ['conditions string', { text: 'x', conditions: 'windows' }, 'WRITE_VALIDATION_FAILED'],
    ['conditions 17', { text: 'x', conditions: Array.from({ length: 17 }, () => 'c') }, 'WRITE_VALIDATION_FAILED'],
    ['condition empty', { text: 'x', conditions: [''] }, 'WRITE_VALIDATION_FAILED'],
    ['condition 41', { text: 'x', conditions: ['c'.repeat(41)] }, 'WRITE_VALIDATION_FAILED'],
    ['condition number', { text: 'x', conditions: [1] }, 'WRITE_VALIDATION_FAILED'],
    ['condition null', { text: 'x', conditions: [null] }, 'WRITE_VALIDATION_FAILED'],
    ['tags object', { text: 'x', tags: { node: true } }, 'WRITE_VALIDATION_FAILED'],
    ['tags 17', { text: 'x', tags: Array.from({ length: 17 }, () => 'g') }, 'WRITE_VALIDATION_FAILED'],
    ['tag empty', { text: 'x', tags: [''] }, 'WRITE_VALIDATION_FAILED'],
    ['tag 41', { text: 'x', tags: ['g'.repeat(41)] }, 'WRITE_VALIDATION_FAILED'],
    ['tag number', { text: 'x', tags: [1] }, 'WRITE_VALIDATION_FAILED'],
    ['empty scope', { text: 'x', scope: '' }, 'WRITE_VALIDATION_FAILED'],
    ['scope 161', { text: 'x', scope: 's'.repeat(161) }, 'WRITE_VALIDATION_FAILED'],
    ['number scope', { text: 'x', scope: 7 }, 'WRITE_VALIDATION_FAILED'],
    ['confidence -0.001', { text: 'x', confidence: -0.001 }, 'WRITE_VALIDATION_FAILED'],
    ['confidence 1.001', { text: 'x', confidence: 1.001 }, 'WRITE_VALIDATION_FAILED'],
    ['confidence string', { text: 'x', confidence: '0.5' }, 'WRITE_VALIDATION_FAILED'],
    ['confidence null', { text: 'x', confidence: null }, 'WRITE_VALIDATION_FAILED'],
    ['confidence boolean', { text: 'x', confidence: true }, 'WRITE_VALIDATION_FAILED'],
    ['confidence NaN', { text: 'x', confidence: NaN }, 'WRITE_VALIDATION_FAILED'],
    ['confidence Infinity', { text: 'x', confidence: Infinity }, 'WRITE_VALIDATION_FAILED'],
    ['unknown capture field', { ...BASE, extra: true }, 'EXPERIENCE_INVALID'],
    ['caller state field', { ...BASE, state: 'active' }, 'EXPERIENCE_INVALID'],
    ['caller typeId field', { ...BASE, typeId: 'other.type' }, 'EXPERIENCE_INVALID'],
    ['caller schemaVersion field', { ...BASE, schemaVersion: 2 }, 'EXPERIENCE_INVALID'],
  ];
  const before = snapshot(store);
  for (const [label, input, code] of invalid) {
    assert.throws(() => pack.capture(input), codeIs(code), label);
    assert.deepEqual(snapshot(store), before, label + ': rejected capture must not write any row');
  }
  assert.equal(pack.list().length, accepted.length, 'only accepted boundary captures exist');
  for (let i = 0; i < 3; i += 1) assert.throws(() => pack.capture({ ...BASE, text: 'a'.repeat(4001) }), codeIs('WRITE_VALIDATION_FAILED'));
  assert.deepEqual(snapshot(store), before, 'repeated rejections stay side-effect free');
});

// ---- 7 states x every lifecycle operation ------------------------------------------------

for (const state of STATES) {
  test('state ' + state + ': every lifecycle operation follows the transition table and refusals leave no residue', async (t) => {
    const b = await boot(t);
    const { pack, store, graph } = b;
    for (const op of LIFECYCLE_OPS) {
      const title = state + '-' + op;
      let fixture;
      if (op === 'verify' && state === 'candidate') fixture = gateReadyCandidate(b, title);
      else fixture = stateNode(b, state, title);
      let replacement;
      if (op === 'supersede') replacement = pack.capture({ ...BASE, title: title + '-replacement' });
      const args = { nodeId: fixture.id, expectedRevision: fixture.revision };
      if (op === 'supersede') args.byNodeId = replacement.id;
      const before = snapshot(store);
      const beforeEdges = graph.listEdges({ fromId: fixture.id }).length;
      const beforeState = pack.get(fixture.id);
      const expected = LEGAL[state][op];
      if (expected !== undefined) {
        const result = pack[op](args);
        assert.equal(result.id, fixture.id, title + ': result id');
        assert.equal(result.state, expected, title + ': expected legal transition');
        assert.equal(result.revision, beforeState.revision + 1, title + ': one revision per transition');
        assert.deepEqual(stateOf(pack, fixture.id), { state: expected, revision: beforeState.revision + 1 }, title + ': persisted state');
        if (op === 'supersede') {
          const edges = graph.listEdges({ fromId: fixture.id, relation: 'superseded-by', toId: replacement.id });
          assert.equal(edges.length, 1, title + ': superseded-by edge');
          assert.equal(edges[0].actor, 'experience-pack');
        }
      } else {
        assert.throws(() => pack[op](args), expErr('EXPERIENCE_STATE_INVALID'), title + ': illegal source state');
        assert.deepEqual(snapshot(store), before, title + ': refused operation must not write or emit an outbox row');
        assert.equal(pack.get(fixture.id).state, beforeState.state, title + ': state unchanged');
        assert.equal(pack.get(fixture.id).revision, beforeState.revision, title + ': revision unchanged');
        assert.equal(graph.listEdges({ fromId: fixture.id }).length, beforeEdges, title + ': no edge created');
      }
    }
  });
}

// ---- 7 states x 3 outcomes for recordOutcome ---------------------------------------------

for (const state of STATES) {
  test('recordOutcome in ' + state + ': feedback is always recorded; only active+hurt weakens in the same transaction', async (t) => {
    const b = await boot(t);
    const { pack, governance, graph, store } = b;
    for (const outcome of ['helped', 'hurt', 'neutral']) {
      const node = stateNode(b, state, state + '-outcome-' + outcome);
      const before = snapshot(store);
      const feedbackBefore = governance.listFeedback({ nodeId: node.id }).length;
      const edgesBefore = graph.listEdges({ fromId: node.id }).length;
      const result = pack.recordOutcome({ nodeId: node.id, outcome, note: 'note-' + outcome, actor: 'tester' });
      const weakens = state === 'active' && outcome === 'hurt';
      assert.equal(result.feedback.nodeId, node.id);
      assert.equal(result.feedback.outcome, outcome);
      assert.equal(result.feedback.note, 'note-' + outcome);
      assert.equal(result.feedback.actor, 'tester');
      assert.equal(result.node.state, weakens ? 'weakened' : state, state + '/' + outcome + ': returned node state');
      assert.equal(result.node.revision, node.revision + (weakens ? 1 : 0), state + '/' + outcome + ': returned node revision');
      const current = pack.get(node.id);
      assert.equal(current.state, weakens ? 'weakened' : state, state + '/' + outcome + ': persisted state');
      assert.equal(current.revision, node.revision + (weakens ? 1 : 0), state + '/' + outcome + ': persisted revision');
      assert.equal(governance.listFeedback({ nodeId: node.id }).length, feedbackBefore + 1, state + '/' + outcome + ': one feedback row');
      const after = snapshot(store);
      assert.equal(after.governance_feedback, before.governance_feedback + 1);
      assert.equal(after.gam_node_revisions, before.gam_node_revisions + (weakens ? 1 : 0), state + '/' + outcome + ': only active+hurt adds a revision');
      assert.equal(after.gam_outbox, before.gam_outbox + (weakens ? 1 : 0), state + '/' + outcome + ': only active+hurt emits an outbox row');
      for (const table of ['gam_nodes', 'gam_edges', 'governance_sources', 'governance_evidence', 'governance_reviews', 'write_commands']) {
        assert.equal(after[table], before[table], state + '/' + outcome + ': unexpected write to ' + table);
      }
      if (weakens) {
        const revisions = graph.listRevisions(node.id);
        assert.equal(revisions.at(-1).state, 'weakened');
        assert.equal(revisions.at(-1).actor, 'tester');
        assert.equal(revisions.at(-1).reason, 'feedback: hurt', 'default weaken reason');
      }
      assert.equal(graph.listEdges({ fromId: node.id }).length, edgesBefore, state + '/' + outcome + ': feedback adds no edge');
    }
  });
}

// ---- verify thresholds -------------------------------------------------------------------

test('verify refuses every insufficient evidence/outcome combination with the exact code and no state or history change', async (t) => {
  const b = await boot(t);
  const { pack, governance, store } = b;
  const fresh = (title) => pack.capture({ ...BASE, title });
  const source = (name) => governance.addSource({ kind: 'conversation', uri: 'verify://' + name });
  const refuse = (node, code, label) => {
    const before = snapshot(store);
    const beforeState = stateOf(pack, node.id);
    assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: beforeState.revision }), expErr(code), label);
    assert.deepEqual(snapshot(store), before, label + ': refused verify must not write any row');
    assert.deepEqual(stateOf(pack, node.id), beforeState, label + ': refused verify leaves state/revision');
  };

  const noEvidence = fresh('verify none');
  refuse(noEvidence, 'EXPERIENCE_EVIDENCE_REQUIRED', 'no evidence');

  const one = fresh('verify one');
  const s0 = source('one-0');
  pack.attachEvidence({ nodeId: one.id, sourceId: s0.id });
  refuse(one, 'EXPERIENCE_EVIDENCE_REQUIRED', 'one support');

  const sameDefault = fresh('verify same default key');
  pack.attachEvidence({ nodeId: sameDefault.id, sourceId: s0.id });
  pack.attachEvidence({ nodeId: sameDefault.id, sourceId: s0.id });
  refuse(sameDefault, 'EXPERIENCE_EVIDENCE_REQUIRED', 'two supports sharing the default independenceKey (source id)');

  const sameExplicit = fresh('verify same explicit key');
  const s1 = source('same-explicit-1');
  const s2 = source('same-explicit-2');
  pack.attachEvidence({ nodeId: sameExplicit.id, sourceId: s1.id, independenceKey: 'shared' });
  pack.attachEvidence({ nodeId: sameExplicit.id, sourceId: s2.id, independenceKey: 'shared' });
  refuse(sameExplicit, 'EXPERIENCE_EVIDENCE_REQUIRED', 'two sources with one repeated independenceKey count once');

  const noOutcome = fresh('verify no outcome');
  const s3 = source('no-outcome-1');
  const s4 = source('no-outcome-2');
  pack.attachEvidence({ nodeId: noOutcome.id, sourceId: s3.id });
  pack.attachEvidence({ nodeId: noOutcome.id, sourceId: s4.id });
  refuse(noOutcome, 'EXPERIENCE_OUTCOME_REQUIRED', 'two independent supports but no feedback');

  pack.recordOutcome({ nodeId: noOutcome.id, outcome: 'neutral' });
  refuse(noOutcome, 'EXPERIENCE_OUTCOME_REQUIRED', 'neutral feedback does not count');
  pack.recordOutcome({ nodeId: noOutcome.id, outcome: 'neutral' });
  refuse(noOutcome, 'EXPERIENCE_OUTCOME_REQUIRED', 'multiple neutral feedback rows still do not count');

  const contradictsOnly = fresh('verify contradicts only');
  const s5 = source('contra-1');
  const s6 = source('contra-2');
  pack.attachEvidence({ nodeId: contradictsOnly.id, sourceId: s5.id, stance: 'contradicts' });
  pack.attachEvidence({ nodeId: contradictsOnly.id, sourceId: s6.id, stance: 'contradicts' });
  pack.recordOutcome({ nodeId: contradictsOnly.id, outcome: 'helped' });
  refuse(contradictsOnly, 'EXPERIENCE_EVIDENCE_REQUIRED', 'contradicts evidence is not a supporting independent key');

  const contextOnly = fresh('verify context only');
  pack.attachEvidence({ nodeId: contextOnly.id, sourceId: s5.id, stance: 'context' });
  pack.attachEvidence({ nodeId: contextOnly.id, sourceId: s6.id, stance: 'context' });
  pack.recordOutcome({ nodeId: contextOnly.id, outcome: 'helped' });
  refuse(contextOnly, 'EXPERIENCE_EVIDENCE_REQUIRED', 'context evidence is not supporting evidence');

  const oneSupportOneContext = fresh('verify supports plus context');
  pack.attachEvidence({ nodeId: oneSupportOneContext.id, sourceId: s5.id, stance: 'supports' });
  pack.attachEvidence({ nodeId: oneSupportOneContext.id, sourceId: s6.id, stance: 'context' });
  pack.recordOutcome({ nodeId: oneSupportOneContext.id, outcome: 'helped' });
  refuse(oneSupportOneContext, 'EXPERIENCE_EVIDENCE_REQUIRED', 'context does not add a second supporting independenceKey');

  const target = fresh('verify cross node target');
  const donor = fresh('verify cross node donor');
  pack.attachEvidence({ nodeId: donor.id, sourceId: s3.id });
  pack.attachEvidence({ nodeId: donor.id, sourceId: s4.id });
  pack.recordOutcome({ nodeId: target.id, outcome: 'helped' });
  refuse(target, 'EXPERIENCE_EVIDENCE_REQUIRED', 'supports attached to another node do not count');
  refuse(donor, 'EXPERIENCE_OUTCOME_REQUIRED', 'feedback recorded on another node does not count');
});

test('verify succeeds with two distinct independenceKeys and at least one helped or hurt outcome; neutral never helps and a passing verify is final', async (t) => {
  const b = await boot(t);
  const { pack, governance, store, graph } = b;

  const helpedNode = gateReadyCandidate(b, 'verify helped');
  const helped = pack.verify({ nodeId: helpedNode.id, expectedRevision: helpedNode.revision, actor: 'reviewer-1', reason: 'two independent sources' });
  assert.equal(helped.state, 'verified');
  assert.equal(helped.revision, helpedNode.revision + 1);
  assert.equal(helped.actor, 'reviewer-1');
  assert.equal(helped.reason, 'two independent sources');
  assert.deepEqual(stateOf(pack, helpedNode.id), { state: 'verified', revision: 2 });
  assert.equal(graph.listRevisions(helpedNode.id).at(-1).state, 'verified');
  const beforeSecondVerify = snapshot(store);
  assert.throws(() => pack.verify({ nodeId: helpedNode.id, expectedRevision: helped.revision }), expErr('EXPERIENCE_STATE_INVALID'));
  assert.deepEqual(snapshot(store), beforeSecondVerify, 'verify on a non-candidate writes nothing');

  const hurt = pack.capture({ ...BASE, title: 'verify hurt' });
  const a = governance.addSource({ kind: 'conversation', uri: 'verify-hurt-a' });
  const c = governance.addSource({ kind: 'conversation', uri: 'verify-hurt-c' });
  pack.attachEvidence({ nodeId: hurt.id, sourceId: a.id });
  pack.attachEvidence({ nodeId: hurt.id, sourceId: c.id });
  const hurtFeedback = pack.recordOutcome({ nodeId: hurt.id, outcome: 'hurt' });
  assert.equal(hurtFeedback.node.state, 'candidate');
  assert.equal(pack.verify({ nodeId: hurt.id, expectedRevision: 1 }).state, 'verified', 'a hurt outcome counts for verification');

  const neutralThenHelped = pack.capture({ ...BASE, title: 'verify neutral then helped' });
  pack.attachEvidence({ nodeId: neutralThenHelped.id, sourceId: a.id, independenceKey: 'k-1' });
  pack.attachEvidence({ nodeId: neutralThenHelped.id, sourceId: c.id, independenceKey: 'k-2' });
  pack.recordOutcome({ nodeId: neutralThenHelped.id, outcome: 'neutral' });
  pack.recordOutcome({ nodeId: neutralThenHelped.id, outcome: 'helped' });
  assert.equal(pack.verify({ nodeId: neutralThenHelped.id, expectedRevision: 1 }).state, 'verified');

  const explicitKeys = pack.capture({ ...BASE, title: 'verify explicit keys same source' });
  pack.attachEvidence({ nodeId: explicitKeys.id, sourceId: a.id, independenceKey: 'ind-1' });
  pack.attachEvidence({ nodeId: explicitKeys.id, sourceId: a.id, independenceKey: 'ind-2' });
  pack.recordOutcome({ nodeId: explicitKeys.id, outcome: 'helped' });
  assert.equal(pack.verify({ nodeId: explicitKeys.id, expectedRevision: 1 }).state, 'verified', 'distinct caller independenceKeys are what the gate counts');

  const three = pack.capture({ ...BASE, title: 'verify three supports two keys' });
  pack.attachEvidence({ nodeId: three.id, sourceId: a.id, independenceKey: 'K1' });
  pack.attachEvidence({ nodeId: three.id, sourceId: c.id, independenceKey: 'K1' });
  pack.attachEvidence({ nodeId: three.id, sourceId: a.id, independenceKey: 'K2' });
  pack.recordOutcome({ nodeId: three.id, outcome: 'helped' });
  assert.equal(pack.verify({ nodeId: three.id, expectedRevision: 1 }).state, 'verified', 'three supports with two distinct keys pass');

  assert.ok(pack.list({ state: 'verified' }).length >= 5);
});

test('expectedRevision, malformed revisions and unknown fields are refused for every write without residue', async (t) => {
  const b = await boot(t);
  const { pack, store, graph } = b;
  const ops = ['verify', 'activate', 'weaken', 'stale', 'reactivate', 'supersede', 'retire'];
  for (const op of ops) {
    let fixture;
    let replacement;
    if (op === 'verify') fixture = gateReadyCandidate(b, 'rev verify');
    else if (op === 'activate') fixture = stateNode(b, 'verified', 'rev activate');
    else if (op === 'weaken') fixture = stateNode(b, 'active', 'rev weaken');
    else if (op === 'stale') fixture = stateNode(b, 'active', 'rev stale');
    else if (op === 'reactivate') fixture = stateNode(b, 'weakened', 'rev reactivate');
    else if (op === 'supersede') { fixture = stateNode(b, 'active', 'rev supersede'); replacement = pack.capture({ ...BASE, title: 'rev supersede replacement' }); }
    else fixture = stateNode(b, 'candidate', 'rev retire');
    const build = (patch) => ({ nodeId: fixture.id, expectedRevision: fixture.revision, ...(op === 'supersede' ? { byNodeId: replacement.id } : {}), ...patch });
    const before = snapshot(store);
    const beforeState = stateOf(pack, fixture.id);
    const beforeEdges = graph.listEdges({ fromId: fixture.id }).length;
    assert.throws(() => pack[op](build({ expectedRevision: fixture.revision + 7 })), codeIs('WRITE_REVISION_CONFLICT'), op + ': stale revision');
    for (const malformed of [0, -1, 1.5, '1', null, undefined]) {
      assert.throws(() => pack[op](build({ expectedRevision: malformed })), codeIs('WRITE_COMMAND_INVALID'), op + ': malformed expectedRevision ' + String(malformed));
    }
    assert.throws(() => pack[op](build({ bogus: true })), expErr('EXPERIENCE_INVALID'), op + ': unknown field');
    assert.deepEqual(snapshot(store), before, op + ': all refused calls leave every domain table unchanged');
    assert.deepEqual(stateOf(pack, fixture.id), beforeState, op + ': state/revision unchanged');
    assert.equal(graph.listEdges({ fromId: fixture.id }).length, beforeEdges, op + ': no edge residue');
  }
});

test('supersede rejects self, missing and wrong-type targets, and rolls back the transition when the edge write fails', async (t) => {
  const b = await boot(t);
  const { pack, store, graph, schemas } = b;
  const activeNode = stateNode(b, 'active', 'supersede target');
  const replacement = pack.capture({ ...BASE, title: 'supersede replacement' });
  const foreign = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: { text: 'foreign' } });
  schemas.register(JSON.parse(JSON.stringify({ ...EXPERIENCE_TYPE_DEFINITION, schemaVersion: 2 })));
  const v2 = b.writeGate.submit({ kind: 'node.create', typeId: EXPERIENCE_TYPE_ID, schemaVersion: 2, data: { text: 'v2 experience' } });

  const baseArgs = { nodeId: activeNode.id, expectedRevision: activeNode.revision };
  const before = snapshot(store);
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: activeNode.id }), expErr('EXPERIENCE_INVALID'), 'self supersede');
  assert.throws(() => pack.supersede({ ...baseArgs }), expErr('EXPERIENCE_INVALID'), 'missing byNodeId');
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: '   ' }), expErr('EXPERIENCE_INVALID'), 'blank byNodeId');
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: 42 }), expErr('EXPERIENCE_INVALID'), 'numeric byNodeId');
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: 'missing-node' }), expErr('EXPERIENCE_NODE_NOT_FOUND'), 'missing target');
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: foreign.id }), expErr('EXPERIENCE_WRONG_TYPE'), 'foreign target type');
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: v2.id }), expErr('EXPERIENCE_WRONG_TYPE'), 'wrong target schemaVersion');
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: replacement.id, extra: 1 }), expErr('EXPERIENCE_INVALID'), 'unknown field');
  assert.deepEqual(snapshot(store), before, 'refused supersede calls leave no rows or edges');
  assert.deepEqual(stateOf(pack, activeNode.id), { state: 'active', revision: activeNode.revision });

  store.exec("CREATE TRIGGER fail_supersede_edge BEFORE INSERT ON gam_edges BEGIN SELECT RAISE(ABORT, 'forced edge failure'); END");
  assert.throws(() => pack.supersede({ ...baseArgs, byNodeId: replacement.id }), /forced edge failure|SQLITE|not authorized/i);
  assert.deepEqual(snapshot(store), before, 'edge failure must roll back the transition, revision, outbox and edge');
  assert.deepEqual(stateOf(pack, activeNode.id), { state: 'active', revision: activeNode.revision });
  assert.equal(graph.listEdges({ fromId: activeNode.id }).length, 0);
  assert.equal(graph.listEdges({ toId: replacement.id }).length, 0);
  store.exec('DROP TRIGGER fail_supersede_edge');

  const superseded = pack.supersede({ nodeId: activeNode.id, expectedRevision: activeNode.revision, byNodeId: replacement.id, actor: 'alice', reason: 'replaced by narrower lesson' });
  assert.equal(superseded.state, 'superseded');
  assert.equal(superseded.actor, 'alice');
  assert.equal(superseded.reason, 'replaced by narrower lesson');
  const edges = graph.listEdges({ fromId: activeNode.id });
  assert.equal(edges.length, 1);
  assert.equal(edges[0].relation, 'superseded-by');
  assert.equal(edges[0].toId, replacement.id);
  assert.equal(edges[0].actor, 'alice');
  assert.equal(stateOf(pack, replacement.id).state, 'candidate', 'the replacement is not transitioned by supersede');
  const revisions = graph.listRevisions(activeNode.id);
  assert.equal(revisions.at(-1).state, 'superseded');
  assert.equal(revisions.at(-1).actor, 'alice');
  // the target may itself be any experience.lesson@1 node (including a fine-grained candidate)
});

test('verify, active+hurt feedback and supersede are each atomic under forced write failures', async (t) => {
  const b = await boot(t);
  const { pack, governance, store, graph } = b;

  // verify: transition failure leaves the candidate untouched.
  const ready = gateReadyCandidate(b, 'atomic verify');
  const beforeVerify = snapshot(store);
  store.exec("CREATE TRIGGER fail_verify BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'verified' BEGIN SELECT RAISE(ABORT, 'forced verify failure'); END");
  assert.throws(() => pack.verify({ nodeId: ready.id, expectedRevision: ready.revision }), /forced verify failure|SQLITE|not authorized/i);
  assert.deepEqual(snapshot(store), beforeVerify, 'failed verify transition must roll back its node/outbox rows');
  assert.deepEqual(stateOf(pack, ready.id), { state: 'candidate', revision: 1 });
  store.exec('DROP TRIGGER fail_verify');
  assert.equal(pack.verify({ nodeId: ready.id, expectedRevision: ready.revision }).state, 'verified');

  // recordOutcome active+hurt: failed weaken transition rolls the feedback row back too.
  const node = stateNode(b, 'active', 'atomic weaken');
  const fbBefore = governance.listFeedback({ nodeId: node.id }).length;
  const beforeWeaken = snapshot(store);
  store.exec("CREATE TRIGGER fail_weaken BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'weakened' BEGIN SELECT RAISE(ABORT, 'forced weaken failure'); END");
  assert.throws(() => pack.recordOutcome({ nodeId: node.id, outcome: 'hurt', note: 'must roll back' }), /forced weaken failure|SQLITE|not authorized/i);
  assert.deepEqual(snapshot(store), beforeWeaken, 'failed weaken must roll back the feedback and outbox rows');
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, fbBefore);
  assert.deepEqual(stateOf(pack, node.id), { state: 'active', revision: node.revision });
  store.exec('DROP TRIGGER fail_weaken');
  const weakened = pack.recordOutcome({ nodeId: node.id, outcome: 'hurt', note: 'after rollback' });
  assert.equal(weakened.node.state, 'weakened');
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, fbBefore + 1);

  // recordOutcome active+hurt: failed feedback insert leaves the node active with no feedback or transition.
  const m = stateNode(b, 'active', 'atomic feedback');
  const fbBeforeM = governance.listFeedback({ nodeId: m.id }).length;
  const beforeFeedback = snapshot(store);
  store.exec("CREATE TRIGGER fail_feedback BEFORE INSERT ON governance_feedback BEGIN SELECT RAISE(ABORT, 'forced feedback failure'); END");
  assert.throws(() => pack.recordOutcome({ nodeId: m.id, outcome: 'hurt', note: 'no feedback row' }), /forced feedback failure|SQLITE|not authorized/i);
  assert.deepEqual(snapshot(store), beforeFeedback, 'failed feedback insert must not leave a revision or outbox row');
  assert.equal(governance.listFeedback({ nodeId: m.id }).length, fbBeforeM);
  assert.deepEqual(stateOf(pack, m.id), { state: 'active', revision: m.revision });
  store.exec('DROP TRIGGER fail_feedback');
  assert.equal(pack.recordOutcome({ nodeId: m.id, outcome: 'hurt' }).node.state, 'weakened');
});

// ---- stateful getter first-read snapshots -------------------------------------------------

test('capture snapshots stateful data getters once at entry and persists exactly the first-read values', async (t) => {
  const { pack } = await boot(t);
  let reads = 0;
  const drifting = { get text() { reads += 1; return reads === 1 ? 'first read' : 42; }, title: 'stateful' };
  const node = pack.capture(drifting);
  assert.equal(reads, 1, 'text must be read exactly once at entry');
  assert.deepEqual({ ...node.data }, { text: 'first read', title: 'stateful' });
  assert.deepEqual(pack.get(node.id).data, { text: 'first read', title: 'stateful' });

  const counters = { title: 0, scope: 0, conditions: 0, confidence: 0 };
  const stateful = {
    text: 'valid snapshot',
    get title() { counters.title += 1; return counters.title === 1 ? 'first title' : 42; },
    get scope() { counters.scope += 1; return counters.scope === 1 ? 'first scope' : 42; },
    get conditions() { counters.conditions += 1; return counters.conditions === 1 ? ['one'] : 42; },
    get confidence() { counters.confidence += 1; return counters.confidence === 1 ? 0.4 : 9; },
  };
  const second = pack.capture(stateful);
  assert.deepEqual(counters, { title: 1, scope: 1, conditions: 1, confidence: 1 });
  assert.deepEqual({ ...second.data }, { text: 'valid snapshot', title: 'first title', scope: 'first scope', conditions: ['one'], confidence: 0.4 });

  const before = pack.list().length;
  let invalidReads = 0;
  const invalid = { get text() { invalidReads += 1; return invalidReads === 1 ? 42 : 'valid second'; } };
  assert.throws(() => pack.capture(invalid), (error) => error && error.code === 'WRITE_VALIDATION_FAILED');
  assert.equal(invalidReads, 1, 'a rejected capture must not re-read the getter');
  assert.equal(pack.list().length, before, 'a rejected stateful capture adds no node');
});

test('every lifecycle method snapshots nodeId and expectedRevision once: only the first-read node is validated and transitioned', async (t) => {
  const b = await boot(t);
  const { pack } = b;
  const cases = [
    ['verify', 'candidate', 'verified'],
    ['activate', 'verified', 'active'],
    ['weaken', 'active', 'weakened'],
    ['stale', 'active', 'stale'],
    ['reactivate', 'weakened', 'active'],
    ['retire', 'candidate', 'retired'],
  ];
  for (const [op, sourceState, target] of cases) {
    const a = op === 'verify' ? gateReadyCandidate(b, 'getter A ' + op) : stateNode(b, sourceState, 'getter A ' + op);
    const other = op === 'verify' ? gateReadyCandidate(b, 'getter B ' + op) : stateNode(b, sourceState, 'getter B ' + op);
    const reads = { nodeId: 0, expectedRevision: 0 };
    const input = {
      get nodeId() { reads.nodeId += 1; return reads.nodeId === 1 ? a.id : other.id; },
      get expectedRevision() { reads.expectedRevision += 1; return reads.expectedRevision === 1 ? a.revision : 999; },
    };
    const result = pack[op](input);
    assert.equal(reads.nodeId, 1, op + ': nodeId must be read once');
    assert.equal(reads.expectedRevision, 1, op + ': expectedRevision must be read once');
    assert.equal(result.id, a.id, op + ': the first-read node is the one acted on');
    assert.equal(result.state, target, op + ': target state');
    assert.equal(pack.get(a.id).state, target, op + ': the validated node transitioned');
    assert.equal(pack.get(other.id).state, sourceState, op + ': the other node was not transitioned');
    assert.equal(pack.get(other.id).revision, other.revision, op + ': the other node revision is untouched');
  }
});

test('supersede snapshots nodeId, byNodeId, expectedRevision and actor once; the edge follows the first-read values', async (t) => {
  const b = await boot(t);
  const { pack, graph } = b;
  const a = stateNode(b, 'active', 'getter sup A');
  const other = stateNode(b, 'active', 'getter sup B');
  const r1 = pack.capture({ ...BASE, title: 'getter replacement 1' });
  const r2 = pack.capture({ ...BASE, title: 'getter replacement 2' });
  const reads = { nodeId: 0, byNodeId: 0, expectedRevision: 0, actor: 0, reason: 0 };
  const input = {
    get nodeId() { reads.nodeId += 1; return reads.nodeId === 1 ? a.id : other.id; },
    get byNodeId() { reads.byNodeId += 1; return reads.byNodeId === 1 ? r1.id : r2.id; },
    get expectedRevision() { reads.expectedRevision += 1; return reads.expectedRevision === 1 ? a.revision : 999; },
    get actor() { reads.actor += 1; return reads.actor === 1 ? 'alice' : 'mallory'; },
    get reason() { reads.reason += 1; return reads.reason === 1 ? 'first reason' : 'second reason'; },
  };
  const result = pack.supersede(input);
  assert.deepEqual(reads, { nodeId: 1, byNodeId: 1, expectedRevision: 1, actor: 1, reason: 1 });
  assert.equal(result.id, a.id);
  assert.equal(result.state, 'superseded');
  assert.equal(result.actor, 'alice');
  assert.equal(result.reason, 'first reason');
  assert.equal(pack.get(other.id).state, 'active', 'the second-read node stays active');
  assert.equal(graph.listEdges({ fromId: a.id, relation: 'superseded-by', toId: r1.id }).length, 1);
  assert.equal(graph.listEdges({ toId: r2.id }).length, 0, 'no edge to the second-read replacement');
  assert.equal(graph.listEdges({ fromId: other.id }).length, 0, 'no edge from the second-read node');
  assert.equal(graph.listEdges({ fromId: a.id })[0].actor, 'alice');

  // A getter whose second read would be a missing node must not be consulted a second time.
  const c = stateNode(b, 'active', 'getter sup C');
  const r3 = pack.capture({ ...BASE, title: 'getter replacement 3' });
  let readsById = 0;
  const second = pack.supersede({ nodeId: c.id, expectedRevision: c.revision, get byNodeId() { readsById += 1; return readsById === 1 ? r3.id : 'missing-node'; } });
  assert.equal(readsById, 1);
  assert.equal(second.id, c.id);
  assert.equal(pack.get(c.id).state, 'superseded');
  assert.equal(graph.listEdges({ fromId: c.id, toId: r3.id }).length, 1);

  // verify snapshots actor/reason once too.
  let ready = gateReadyCandidate(b, 'getter verify actor');
  const actorReads = { actor: 0, reason: 0 };
  const verified = pack.verify({
    nodeId: ready.id, expectedRevision: ready.revision,
    get actor() { actorReads.actor += 1; return actorReads.actor === 1 ? 'alice' : 'mallory'; },
    get reason() { actorReads.reason += 1; return actorReads.reason === 1 ? 'first reason' : 'second reason'; },
  });
  assert.deepEqual(actorReads, { actor: 1, reason: 1 });
  assert.equal(verified.actor, 'alice');
  assert.equal(verified.reason, 'first reason');
  const lastRevision = graph.listRevisions(ready.id).at(-1);
  assert.equal(lastRevision.actor, 'alice');
  assert.equal(lastRevision.reason, 'first reason');
});

test('attachEvidence snapshots nodeId, sourceId, independenceKey, stance and excerpt once', async (t) => {
  const b = await boot(t);
  const { pack, governance } = b;
  const a = pack.capture({ ...BASE, title: 'attach getter A' });
  const other = pack.capture({ ...BASE, title: 'attach getter B' });
  const s1 = governance.addSource({ kind: 'doc', uri: 'snap://source-1' });
  const s2 = governance.addSource({ kind: 'doc', uri: 'snap://source-2' });
  const reads = { nodeId: 0, sourceId: 0, independenceKey: 0, stance: 0, excerpt: 0, actor: 0 };
  const evidence = pack.attachEvidence({
    get nodeId() { reads.nodeId += 1; return reads.nodeId === 1 ? a.id : other.id; },
    get sourceId() { reads.sourceId += 1; return reads.sourceId === 1 ? s1.id : s2.id; },
    get independenceKey() { reads.independenceKey += 1; return reads.independenceKey === 1 ? 'first-key' : 'second-key'; },
    get stance() { reads.stance += 1; return reads.stance === 1 ? 'contradicts' : 'context'; },
    get excerpt() { reads.excerpt += 1; return reads.excerpt === 1 ? 'first excerpt' : 'second excerpt'; },
    get actor() { reads.actor += 1; return reads.actor === 1 ? 'alice' : 'mallory'; },
  });
  assert.deepEqual(reads, { nodeId: 1, sourceId: 1, independenceKey: 1, stance: 1, excerpt: 1, actor: 1 });
  assert.equal(evidence.nodeId, a.id);
  assert.equal(evidence.sourceId, s1.id);
  assert.equal(evidence.independenceKey, 'first-key');
  assert.equal(evidence.stance, 'contradicts');
  assert.equal(evidence.excerpt, 'first excerpt');
  assert.equal(evidence.actor, 'alice');
  assert.equal(governance.listEvidence({ nodeId: a.id }).length, 1);
  assert.equal(governance.listEvidence({ nodeId: other.id }).length, 0, 'no evidence may reach the second-read node');
  assert.equal(governance.listEvidence({ nodeId: a.id, sourceId: s2.id }).length, 0);
});

test('recordOutcome snapshots nodeId, outcome, note, actor and reason once; drift cannot steer attribution or weakening', async (t) => {
  const b = await boot(t);
  const { pack, governance, graph } = b;
  const a = pack.capture({ ...BASE, title: 'outcome getter A' });
  const other = pack.capture({ ...BASE, title: 'outcome getter B' });
  let nodeReads = 0;
  const attributed = pack.recordOutcome({ get nodeId() { nodeReads += 1; return nodeReads === 1 ? a.id : other.id; }, outcome: 'helped' });
  assert.equal(nodeReads, 1);
  assert.equal(attributed.feedback.nodeId, a.id);
  assert.equal(governance.listFeedback({ nodeId: a.id }).length, 1);
  assert.equal(governance.listFeedback({ nodeId: other.id }).length, 0, 'no feedback may reach the second-read node');

  const stay = stateNode(b, 'active', 'outcome getter stays active');
  let outcomeReads = 0;
  const helped = pack.recordOutcome({ nodeId: stay.id, get outcome() { outcomeReads += 1; return outcomeReads === 1 ? 'helped' : 'hurt'; } });
  assert.equal(outcomeReads, 1, 'outcome must be read once');
  assert.equal(helped.feedback.outcome, 'helped');
  assert.equal(helped.node.state, 'active', 'the first-read helped outcome must not weaken');
  assert.deepEqual(stateOf(pack, stay.id), { state: 'active', revision: stay.revision });

  const weakens = stateNode(b, 'active', 'outcome getter weakens');
  const reads = { outcome: 0, note: 0, actor: 0, reason: 0 };
  const hurt = pack.recordOutcome({
    nodeId: weakens.id,
    get outcome() { reads.outcome += 1; return reads.outcome === 1 ? 'hurt' : 'helped'; },
    get note() { reads.note += 1; return reads.note === 1 ? 'first note' : 'second note'; },
    get actor() { reads.actor += 1; return reads.actor === 1 ? 'alice' : 'mallory'; },
    get reason() { reads.reason += 1; return reads.reason === 1 ? 'first reason' : 'second reason'; },
  });
  assert.deepEqual(reads, { outcome: 1, note: 1, actor: 1, reason: 1 });
  assert.equal(hurt.feedback.outcome, 'hurt');
  assert.equal(hurt.feedback.note, 'first note');
  assert.equal(hurt.feedback.actor, 'alice');
  assert.equal(hurt.node.state, 'weakened');
  assert.equal(hurt.node.revision, weakens.revision + 1);
  const lastRevision = graph.listRevisions(weakens.id).at(-1);
  assert.equal(lastRevision.state, 'weakened');
  assert.equal(lastRevision.actor, 'alice');
  assert.equal(lastRevision.reason, 'first reason');
});

// ---- feature switches ----------------------------------------------------------------------

test('each feature switch blocks exactly its own write methods before validation and leaves every domain table unchanged', async (t) => {
  const b = await boot(t);
  const { pack, governance, store, switches } = b;
  const source = governance.addSource({ kind: 'doc', uri: 'switch://source' });
  const fixtures = {
    candidate: pack.capture({ ...BASE, title: 'gate candidate' }),
    verifyReady: gateReadyCandidate(b, 'gate verify'),
    verified: stateNode(b, 'verified', 'gate verified'),
    active: stateNode(b, 'active', 'gate weaken'),
    activeForStale: stateNode(b, 'active', 'gate stale'),
    activeForSupersede: stateNode(b, 'active', 'gate supersede'),
    weakened: stateNode(b, 'weakened', 'gate reactivate'),
    replacement: pack.capture({ ...BASE, title: 'gate replacement' }),
    retireMe: pack.capture({ ...BASE, title: 'gate retire' }),
  };
  const cases = [
    ['experience.capture', 'capture', () => pack.capture({ ...BASE, title: 'blocked' })],
    ['experience.evidence', 'attachEvidence', () => pack.attachEvidence({ nodeId: fixtures.candidate.id, sourceId: source.id })],
    ['experience.verify', 'verify', () => pack.verify({ nodeId: fixtures.verifyReady.id, expectedRevision: fixtures.verifyReady.revision })],
    ['experience.lifecycle', 'activate', () => pack.activate({ nodeId: fixtures.verified.id, expectedRevision: fixtures.verified.revision })],
    ['experience.lifecycle', 'weaken', () => pack.weaken({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision })],
    ['experience.lifecycle', 'stale', () => pack.stale({ nodeId: fixtures.activeForStale.id, expectedRevision: fixtures.activeForStale.revision })],
    ['experience.lifecycle', 'reactivate', () => pack.reactivate({ nodeId: fixtures.weakened.id, expectedRevision: fixtures.weakened.revision })],
    ['experience.lifecycle', 'supersede', () => pack.supersede({ nodeId: fixtures.activeForSupersede.id, expectedRevision: fixtures.activeForSupersede.revision, byNodeId: fixtures.replacement.id })],
    ['experience.lifecycle', 'retire', () => pack.retire({ nodeId: fixtures.retireMe.id, expectedRevision: fixtures.retireMe.revision })],
    ['experience.feedback', 'recordOutcome', () => pack.recordOutcome({ nodeId: fixtures.candidate.id, outcome: 'helped' })],
  ];
  for (const [switchId, method, call] of cases) {
    const before = snapshot(store);
    switches.setEnabled(switchId, false);
    assert.equal(switches.isEnabled(switchId), false, switchId + ' off');
    assert.throws(call, expErr('EXPERIENCE_FEATURE_DISABLED'), switchId + ' off must block ' + method);
    assert.deepEqual(snapshot(store), before, switchId + ' off must not write for ' + method);
    assert.throws(() => pack[method](null), expErr('EXPERIENCE_FEATURE_DISABLED'), switchId + ' guard runs before argument validation for ' + method);
    switches.setEnabled(switchId, true);
    assert.equal(switches.isEnabled(switchId), true, switchId + ' back on');
  }

  // A switch only gates its own writes: the other domains keep working while it is off.
  switches.setEnabled('experience.evidence', false);
  assert.equal(pack.capture({ ...BASE, title: 'evidence off capture still works' }).state, 'candidate');
  switches.setEnabled('experience.evidence', true);

  switches.setEnabled('experience.verify', false);
  assert.equal(pack.attachEvidence({ nodeId: fixtures.candidate.id, sourceId: source.id }).stance, 'supports');
  switches.setEnabled('experience.verify', true);

  switches.setEnabled('experience.feedback', false);
  assert.equal(pack.verify({ nodeId: fixtures.verifyReady.id, expectedRevision: fixtures.verifyReady.revision }).state, 'verified');
  switches.setEnabled('experience.feedback', true);

  switches.setEnabled('experience.capture', false);
  assert.equal(pack.activate({ nodeId: fixtures.verified.id, expectedRevision: fixtures.verified.revision }).state, 'active');
  switches.setEnabled('experience.capture', true);

  switches.setEnabled('experience.lifecycle', false);
  const feedbackOnly = pack.recordOutcome({ nodeId: fixtures.candidate.id, outcome: 'neutral' });
  assert.equal(feedbackOnly.feedback.outcome, 'neutral', 'feedback switch still owns feedback recording');
  switches.setEnabled('experience.lifecycle', true);
});

test('experience.pack off cascades to all five dependent features, blocks every write, and still allows reads', async (t) => {
  const b = await boot(t);
  const { pack, governance, store, switches } = b;
  const source = governance.addSource({ kind: 'doc', uri: 'cascade://source' });
  const fixtures = {
    candidate: pack.capture({ ...BASE, title: 'cascade candidate' }),
    verifyReady: gateReadyCandidate(b, 'cascade verify'),
    verified: stateNode(b, 'verified', 'cascade verified'),
    active: stateNode(b, 'active', 'cascade active'),
    weakened: stateNode(b, 'weakened', 'cascade weakened'),
    replacement: pack.capture({ ...BASE, title: 'cascade replacement' }),
    retireMe: pack.capture({ ...BASE, title: 'cascade retire' }),
  };
  const writes = [
    ['capture', () => pack.capture({ text: 'blocked' })],
    ['verify', () => pack.verify({ nodeId: fixtures.verifyReady.id, expectedRevision: fixtures.verifyReady.revision })],
    ['activate', () => pack.activate({ nodeId: fixtures.verified.id, expectedRevision: fixtures.verified.revision })],
    ['weaken', () => pack.weaken({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision })],
    ['stale', () => pack.stale({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision })],
    ['reactivate', () => pack.reactivate({ nodeId: fixtures.weakened.id, expectedRevision: fixtures.weakened.revision })],
    ['supersede', () => pack.supersede({ nodeId: fixtures.active.id, expectedRevision: fixtures.active.revision, byNodeId: fixtures.replacement.id })],
    ['retire', () => pack.retire({ nodeId: fixtures.retireMe.id, expectedRevision: fixtures.retireMe.revision })],
    ['attachEvidence', () => pack.attachEvidence({ nodeId: fixtures.candidate.id, sourceId: source.id })],
    ['recordOutcome', () => pack.recordOutcome({ nodeId: fixtures.active.id, outcome: 'hurt' })],
  ];
  const before = snapshot(store);
  const listed = pack.list().map((node) => node.id).sort();
  const activeSnapshot = pack.get(fixtures.active.id);
  switches.setEnabled('experience.pack', false);
  for (const id of ALL_SWITCH_IDS.slice(1)) assert.equal(switches.isEnabled(id), false, id + ' must cascade off');
  for (const [method, call] of writes) assert.throws(call, expErr('EXPERIENCE_FEATURE_DISABLED'), 'master off must block ' + method);
  assert.deepEqual(snapshot(store), before, 'master off must not write any row');
  assert.deepEqual(pack.list().map((node) => node.id).sort(), listed, 'reads still work while the master switch is off');
  assert.deepEqual(pack.get(fixtures.active.id), activeSnapshot);
  assert.deepEqual(governance.listFeedback({ nodeId: fixtures.active.id }).map((item) => item.outcome), ['helped']);

  // An explicit child override cannot defeat the master dependency.
  switches.setEnabled('experience.capture', true);
  assert.equal(switches.get('experience.capture').default, true);
  assert.equal(switches.isEnabled('experience.capture'), false, 'dependsOn experience.pack wins over a child override');
  assert.throws(() => pack.capture({ text: 'override blocked' }), expErr('EXPERIENCE_FEATURE_DISABLED'));
  switches.setEnabled('experience.pack', true);
  assert.equal(switches.isEnabled('experience.capture'), true, 'the child override takes effect once the master returns');
  assert.equal(pack.capture({ text: 'after restore' }).state, 'candidate');
  switches.clearOverride('experience.capture');
  for (const id of ALL_SWITCH_IDS) assert.equal(switches.isEnabled(id), id === 'experience.distill' || id === 'experience.telemetry' || id === 'experience.trial' || id === 'experience.growth' ? false : true, id + ' after master restore');
});

// ---- registration, dependency remounts and self remount ----------------------------------

const REMOUNT_PLUGINS = {
  writeGate: writeGatePlugin,
  governance: governancePlugin,
  featureSwitches: featureSwitchHubPlugin,
  schemaRegistry: schemaRegistryPlugin,
  gamGraph: gamGraphPlugin,
  sqliteStore: sqliteStorePlugin,
};
const REMOUNT_HANDLE = {
  writeGate: 'writeGate', governance: 'governance', featureSwitches: 'switches',
  schemaRegistry: 'schemas', gamGraph: 'graph', sqliteStore: 'sqlite',
};

for (const key of Object.keys(REMOUNT_PLUGINS)) {
  test('remounting ' + key + ' restarts experience-pack and re-registers the schema and switches without duplicates', async (t) => {
    const b = await boot(t);
    const before = b.pack.capture({ ...BASE, title: 'before remount' });
    const definitions = b.schemas.list().length;
    const schemaDefinition = b.schemas.require(EXPERIENCE_TYPE_ID, 1);
    await b.handles[REMOUNT_HANDLE[key]].dispose();
    assert.notEqual(b.handles.experience.state, 'active', 'experience-pack must stop while its dependency is gone');
    const next = key === 'sqliteStore' ? b.kernel.plugin(REMOUNT_PLUGINS[key], { dataRoot: b.root }) : b.kernel.plugin(REMOUNT_PLUGINS[key]);
    await next.whenReady();
    await b.handles.experience.whenReady();
    assert.equal(b.handles.experience.state, 'active');
    assert.equal(b.kernel.switches.size, 10, 'no duplicate switch entries after remount');
    const fresh = {
      pack: b.kernel.ctx.get(EXPERIENCE_PACK_SERVICE),
      schemas: b.kernel.ctx.get('schemaRegistry'),
      switches: b.kernel.ctx.get('featureSwitches'),
      graph: b.kernel.ctx.get('gamGraph'),
      store: b.kernel.ctx.get('sqliteStore'),
    };
    assert.equal(fresh.schemas.has(EXPERIENCE_TYPE_ID, 1), true);
    assert.equal(fresh.schemas.list('experience.lesson').length, 1, 'experience.lesson@1 registered exactly once');
    assert.ok(fresh.schemas.list().length >= definitions);
    if (key !== 'schemaRegistry') assert.equal(fresh.schemas.require(EXPERIENCE_TYPE_ID, 1), schemaDefinition, 'the schema object is reused');
    assert.deepEqual(fresh.pack.get(before.id), before, 'persisted nodes survive the dependency remount');
  for (const id of ALL_SWITCH_IDS) assert.equal(fresh.switches.isEnabled(id), id === 'experience.distill' || id === 'experience.telemetry' || id === 'experience.trial' || id === 'experience.growth' ? false : true, id + ' after remount');
    assert.equal(fresh.pack.capture({ ...BASE, title: 'after remount' }).state, 'candidate');
    assert.doesNotThrow(() => registerExperienceDefinition(fresh.schemas, fresh.switches));
    assert.equal(b.kernel.switches.size, 10);
    assert.equal(fresh.schemas.list('experience.lesson').length, 1);
    assert.ok(fresh.graph.listNodes({ typeId: EXPERIENCE_TYPE_ID }).length >= 2);
    assert.equal(fresh.store.transaction(() => 1), 1);
  });
}

test('disposing and re-adding the experience-pack plugin itself reuses the manifest and schema and keeps nodes usable', async (t) => {
  const { kernel, handles, pack, schemas } = await boot(t);
  const before = pack.capture({ ...BASE, title: 'before self remount' });
  const definition = schemas.require(EXPERIENCE_TYPE_ID, 1);
  await handles.experience.dispose();
  assert.equal(handles.experience.state, 'stopped');
  const next = kernel.plugin(experiencePackPlugin);
  await next.whenReady();
  assert.equal(next.state, 'active');
  assert.equal(kernel.switches.size, 10);
  assert.equal(kernel.ctx.get('schemaRegistry').require(EXPERIENCE_TYPE_ID, 1), definition);
  assert.equal(kernel.ctx.get('schemaRegistry').list('experience.lesson').length, 1);
  const replayed = kernel.ctx.get(EXPERIENCE_PACK_SERVICE);
  assert.notEqual(replayed, pack);
  assert.deepEqual(replayed.get(before.id), before);
  const ready = gateReadyCandidate({ pack: replayed, governance: kernel.ctx.get('governance') }, 'after self remount');
  const verified = replayed.verify({ nodeId: ready.id, expectedRevision: ready.revision });
  assert.equal(verified.state, 'verified');
  assert.equal(replayed.activate({ nodeId: verified.id, expectedRevision: verified.revision }).state, 'active');
});

test('feature switch overrides survive a featureSwitchHub remount and still guard writes', async (t) => {
  const { kernel, handles, switches, pack } = await boot(t);
  switches.setEnabled('experience.capture', false);
  await handles.switches.dispose();
  const next = kernel.plugin(featureSwitchHubPlugin);
  await next.whenReady();
  await handles.experience.whenReady();
  const fresh = { switches: kernel.ctx.get('featureSwitches'), pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE) };
  assert.notEqual(fresh.switches, switches);
  assert.notEqual(fresh.pack, pack);
  assert.equal(fresh.switches.isEnabled('experience.capture'), false, 'the persisted override must be reloaded');
  assert.throws(() => fresh.pack.capture(BASE), expErr('EXPERIENCE_FEATURE_DISABLED'));
  assert.equal(fresh.pack.list().length, 0);
  fresh.switches.setEnabled('experience.capture', true);
  assert.equal(fresh.pack.capture(BASE).state, 'candidate');
});

test('registerExperienceDefinition is idempotent on repeat calls and keeps schema definitions, switch overrides and the service stable', async (t) => {
  const { pack, schemas, switches, kernel } = await boot(t);
  const definition = schemas.require(EXPERIENCE_TYPE_ID, 1);
  switches.setEnabled('experience.capture', false);
  assert.equal(switches.isEnabled('experience.capture'), false);
  for (let i = 0; i < 3; i += 1) assert.doesNotThrow(() => registerExperienceDefinition(schemas, switches));
  assert.equal(kernel.switches.size, 10);
  assert.equal(schemas.list().length, 1);
  assert.equal(schemas.list('experience.lesson').length, 1);
  assert.equal(schemas.require(EXPERIENCE_TYPE_ID, 1), definition, 'the registered definition object is reused, not replaced');
  assert.equal(switches.isEnabled('experience.capture'), false, 're-registration must not clear the stored override');
  assert.equal(switches.get('experience.capture').dependsOn[0], 'experience.pack');
  assert.throws(() => pack.capture(BASE), expErr('EXPERIENCE_FEATURE_DISABLED'));
  switches.setEnabled('experience.capture', true);
  assert.equal(pack.capture(BASE).state, 'candidate');
});

test('registerExperienceDefinition refuses a conflicting existing experience.lesson@1 definition; the plugin fails and provides no service', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4b-adv-conflict-'));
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
  const conflicting = { ...EXPERIENCE_TYPE_DEFINITION, transitions: { ...EXPERIENCE_TYPE_DEFINITION.transitions, candidate: ['active'] } };
  schemas.register(conflicting);
  const before = schemas.require(EXPERIENCE_TYPE_ID, 1);
  assert.equal(before.transitions.candidate[0], 'active');
  assert.throws(() => registerExperienceDefinition(schemas, switches), expErr('EXPERIENCE_SCHEMA_CONFLICT'));
  assert.equal(schemas.require(EXPERIENCE_TYPE_ID, 1), before, 'the existing conflicting definition must not be overwritten');
  assert.equal(schemas.list('experience.lesson').length, 1);
  await assert.rejects(async () => {
    const handle = kernel.plugin(experiencePackPlugin);
    await handle.whenReady();
  }, expErr('EXPERIENCE_SCHEMA_CONFLICT'));
  assert.equal(kernel.ctx.get(EXPERIENCE_PACK_SERVICE), undefined, 'no service may be provided over a conflicting schema');
  assert.deepEqual(schemas.require(EXPERIENCE_TYPE_ID, 1).transitions.candidate, ['active'], 'the conflicting definition is left intact for its owner');
  // Observation reported to the lead (deliberately not asserted): the six switches registered before the
  // schema comparison remain in kernel.switches after the failed apply. The plan only requires the plugin
  // to fail and the conflicting schema to be preserved, so this is an expectation gap rather than a defect.
});

// ---- list: experience.lesson@1 only -------------------------------------------------------

test('list returns experience.lesson@1 nodes only, applies state/theme/tag as AND filters and slices limit after filtering', async (t) => {
  const b = await boot(t);
  const { pack, schemas, writeGate, graph, switches } = b;
  const a = pack.capture({ ...BASE, title: 'list alpha x', theme: 'alpha', tags: ['x', 'y'] });
  const b1 = pack.capture({ ...BASE, title: 'list beta x', theme: 'beta', tags: ['x'] });
  const c = pack.capture({ ...BASE, title: 'list alpha z', theme: 'alpha', tags: ['z'] });
  schemas.register(JSON.parse(JSON.stringify({ ...EXPERIENCE_TYPE_DEFINITION, schemaVersion: 2 })));
  const v2 = writeGate.submit({ kind: 'node.create', typeId: EXPERIENCE_TYPE_ID, schemaVersion: 2, data: { ...BASE, title: 'list v2 alpha x', theme: 'alpha', tags: ['x'] } });
  const foreign = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: { ...BASE, title: 'list foreign alpha x', theme: 'alpha', tags: ['x'] } });
  const ids = (nodes) => nodes.map((node) => node.id).sort();
  const v1 = [a.id, b1.id, c.id].sort();
  assert.deepEqual(ids(pack.list()), v1, 'only experience.lesson@1 nodes: no v2 and no foreign type');
  assert.deepEqual(ids(pack.list({ theme: 'alpha' })), [a.id, c.id].sort());
  assert.deepEqual(ids(pack.list({ tag: 'x' })), [a.id, b1.id].sort());
  assert.deepEqual(ids(pack.list({ theme: 'alpha', tag: 'x' })), [a.id], 'theme and tag combine with AND');
  assert.deepEqual(ids(pack.list({ state: 'candidate' })), v1);
  assert.deepEqual(pack.list({ state: 'retired' }), []);
  assert.deepEqual(pack.list({ state: 'bogus' }), [], 'unknown state filter yields an empty list');
  assert.deepEqual(pack.list({ theme: 'missing-theme' }), []);
  assert.deepEqual(pack.list({ tag: 'missing-tag' }), []);
  assert.equal(pack.list({ limit: 2 }).length, 2);
  const limited = pack.list({ theme: 'alpha', limit: 1 });
  assert.equal(limited.length, 1, 'limit applies after filtering');
  assert.ok(limited[0].id === a.id || limited[0].id === c.id, 'limit only returns an alpha v1 node');
  assert.ok(pack.list().every((node) => node.typeId === EXPERIENCE_TYPE_ID && node.schemaVersion === 1));
  assert.equal(pack.list().some((node) => node.id === foreign.id || node.id === v2.id), false);

  for (const [label, wrong] of [['v2', v2], ['foreign', foreign]]) {
    assert.throws(() => pack.get(wrong.id), expErr('EXPERIENCE_WRONG_TYPE'), 'get ' + label);
  }
  // v2 must also be refused by every write path even though it shares the typeId.
  const source = b.governance.addSource({ kind: 'doc', uri: 'list://source' });
  for (const [label, call] of [
    ['verify', () => pack.verify({ nodeId: v2.id, expectedRevision: 1 })],
    ['activate', () => pack.activate({ nodeId: v2.id, expectedRevision: 1 })],
    ['weaken', () => pack.weaken({ nodeId: v2.id, expectedRevision: 1 })],
    ['stale', () => pack.stale({ nodeId: v2.id, expectedRevision: 1 })],
    ['reactivate', () => pack.reactivate({ nodeId: v2.id, expectedRevision: 1 })],
    ['supersede', () => pack.supersede({ nodeId: v2.id, expectedRevision: 1, byNodeId: a.id })],
    ['retire', () => pack.retire({ nodeId: v2.id, expectedRevision: 1 })],
    ['attachEvidence', () => pack.attachEvidence({ nodeId: v2.id, sourceId: source.id })],
    ['recordOutcome', () => pack.recordOutcome({ nodeId: v2.id, outcome: 'helped' })],
  ]) assert.throws(call, expErr('EXPERIENCE_WRONG_TYPE'), 'v2 ' + label);

  // reads stay available while the master switch is off
  switches.setEnabled('experience.pack', false);
  assert.deepEqual(ids(pack.list()), v1);
  assert.deepEqual(ids(pack.list({ theme: 'alpha' })), [a.id, c.id].sort());
  switches.setEnabled('experience.pack', true);
});

test('list validates filters/limit and reads each option getter exactly once', async (t) => {
  const b = await boot(t);
  const { pack } = b;
  pack.capture({ ...BASE, title: 'list opt alpha x y', theme: 'alpha', tags: ['x', 'y'] });
  pack.capture({ ...BASE, title: 'list opt beta x', theme: 'beta', tags: ['x'] });
  pack.capture({ ...BASE, title: 'list opt alpha x', theme: 'alpha', tags: ['x'] });
  pack.capture({ ...BASE, title: 'list opt alpha z', theme: 'alpha', tags: ['z'] });

  for (const [label, options] of [
    ['null', null], ['array', []], ['string', 'state'],
    ['empty state', { state: '' }], ['blank state', { state: '   ' }], ['number state', { state: 42 }], ['null state', { state: null }],
    ['empty theme', { theme: '' }], ['number theme', { theme: 42 }],
    ['empty tag', { tag: '' }], ['number tag', { tag: 42 }],
    ['limit 0', { limit: 0 }], ['limit -1', { limit: -1 }], ['limit fraction', { limit: 1.5 }],
    ['limit NaN', { limit: NaN }], ['limit Infinity', { limit: Infinity }], ['limit string', { limit: '1' }], ['limit null', { limit: null }],
  ]) assert.throws(() => pack.list(options), codeIs('EXPERIENCE_INVALID'), 'list ' + label);

  const expected = pack.list({ state: 'candidate', theme: 'alpha', tag: 'x', limit: 2 }).map((node) => node.id);
  const reads = { state: 0, theme: 0, tag: 0, limit: 0 };
  const actual = pack.list({
    get state() { reads.state += 1; return reads.state === 1 ? 'candidate' : 'retired'; },
    get theme() { reads.theme += 1; return reads.theme === 1 ? 'alpha' : 'beta'; },
    get tag() { reads.tag += 1; return reads.tag === 1 ? 'x' : 'z'; },
    get limit() { reads.limit += 1; return reads.limit === 1 ? 2 : 99; },
  });
  assert.deepEqual(reads, { state: 1, theme: 1, tag: 1, limit: 1 }, 'each list option getter must be read exactly once');
  assert.deepEqual(actual.map((node) => node.id), expected, 'filters and limit must use the first-read option values');
  assert.equal(actual.length, 2);
  assert.ok(actual.every((node) => node.state === 'candidate' && node.data.theme === 'alpha' && node.data.tags.includes('x')));
  assert.deepEqual(actual.map((node) => node.id).sort(), expected.sort());
});

// ---- node lookup / type validation and governance delegation -------------------------------

test('every lifecycle method refuses missing, foreign and wrong-version nodes with the exact code and no writes', async (t) => {
  const b = await boot(t);
  const { pack, governance, graph, store, schemas } = b;
  const node = pack.capture({ ...BASE, title: 'type validation target' });
  const other = graph.createNode({ typeId: 'other.fact', schemaVersion: 1, state: 'candidate', data: { text: 'foreign' } });
  schemas.register(JSON.parse(JSON.stringify({ ...EXPERIENCE_TYPE_DEFINITION, schemaVersion: 2 })));
  const v2 = b.writeGate.submit({ kind: 'node.create', typeId: EXPERIENCE_TYPE_ID, schemaVersion: 2, data: { text: 'v2' } });
  const source = governance.addSource({ kind: 'doc', uri: 'validate://source' });
  const before = snapshot(store);
  for (const [label, nodeId] of [['undefined', undefined], ['null', null], ['empty', ''], ['blank', '   '], ['number', 42]]) {
    assert.throws(() => pack.get(nodeId), expErr('EXPERIENCE_INVALID'), 'get nodeId ' + label);
    for (const op of ['activate', 'weaken', 'stale', 'reactivate', 'retire']) {
      assert.throws(() => pack[op]({ nodeId, expectedRevision: 1 }), expErr('EXPERIENCE_INVALID'), op + ' nodeId ' + label);
    }
    assert.throws(() => pack.verify({ nodeId, expectedRevision: 1 }), expErr('EXPERIENCE_INVALID'), 'verify nodeId ' + label);
    assert.throws(() => pack.supersede({ nodeId, expectedRevision: 1, byNodeId: node.id }), expErr('EXPERIENCE_INVALID'), 'supersede nodeId ' + label);
    assert.throws(() => pack.attachEvidence({ nodeId, sourceId: source.id }), expErr('EXPERIENCE_INVALID'), 'attachEvidence nodeId ' + label);
    assert.throws(() => pack.recordOutcome({ nodeId, outcome: 'helped' }), expErr('EXPERIENCE_INVALID'), 'recordOutcome nodeId ' + label);
  }
  for (const [label, wrong] of [['missing', 'missing-node'], ['foreign', other.id], ['v2', v2.id]]) {
    const code = label === 'missing' ? 'EXPERIENCE_NODE_NOT_FOUND' : 'EXPERIENCE_WRONG_TYPE';
    const calls = [
      ['get', () => pack.get(wrong)],
      ['activate', () => pack.activate({ nodeId: wrong, expectedRevision: 1 })],
      ['weaken', () => pack.weaken({ nodeId: wrong, expectedRevision: 1 })],
      ['stale', () => pack.stale({ nodeId: wrong, expectedRevision: 1 })],
      ['reactivate', () => pack.reactivate({ nodeId: wrong, expectedRevision: 1 })],
      ['supersede', () => pack.supersede({ nodeId: wrong, expectedRevision: 1, byNodeId: node.id })],
      ['retire', () => pack.retire({ nodeId: wrong, expectedRevision: 1 })],
      ['verify', () => pack.verify({ nodeId: wrong, expectedRevision: 1 })],
      ['attachEvidence', () => pack.attachEvidence({ nodeId: wrong, sourceId: source.id })],
      ['recordOutcome', () => pack.recordOutcome({ nodeId: wrong, outcome: 'helped' })],
    ];
    for (const [method, call] of calls) assert.throws(call, expErr(code), method + ' on ' + label);
  }
  assert.deepEqual(snapshot(store), before, 'refused type/lookup paths must not write a row');
});

test('attachEvidence and recordOutcome validate parameters through governance without writing on refusal', async (t) => {
  const b = await boot(t);
  const { pack, governance, store } = b;
  const node = pack.capture({ ...BASE, title: 'delegation target' });
  const source = governance.addSource({ kind: 'doc', uri: 'delegate://source' });
  const before = snapshot(store);
  for (const sourceId of [undefined, null, '', '   ', 42]) {
    assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId }), codeIs('GOVERNANCE_INVALID'), 'sourceId ' + String(sourceId));
  }
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: 'missing-source' }), codeIs('GOVERNANCE_NOT_FOUND'));
  for (const stance of ['maybe', '__proto__', 'toString', 'SUPPORTS', 42, null, {}]) {
    assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: source.id, stance }), codeIs('GOVERNANCE_INVALID'), 'stance ' + String(stance));
  }
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: '   ' }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: source.id, excerpt: 42 }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: source.id, actor: 42 }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: source.id, independenceKey: 42 }), codeIs('GOVERNANCE_INVALID'));

  for (const outcome of [undefined, null, '', 'maybe', '__proto__', 42, 'HELPED']) {
    assert.throws(() => pack.recordOutcome({ nodeId: node.id, outcome }), codeIs('GOVERNANCE_INVALID'), 'outcome ' + String(outcome));
  }
  assert.throws(() => pack.recordOutcome({ nodeId: node.id, outcome: 'helped', note: 42 }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => pack.recordOutcome({ nodeId: node.id, outcome: 'helped', actor: 42 }), codeIs('GOVERNANCE_INVALID'));
  assert.throws(() => pack.attachEvidence(null), expErr('EXPERIENCE_INVALID'));
  assert.throws(() => pack.recordOutcome(null), expErr('EXPERIENCE_INVALID'));
  assert.throws(() => pack.recordOutcome([]), expErr('EXPERIENCE_INVALID'));
  assert.throws(() => pack.attachEvidence([]), expErr('EXPERIENCE_INVALID'));
  assert.deepEqual(snapshot(store), before, 'every refused call writes nothing');

  const defaults = pack.attachEvidence({ nodeId: node.id, sourceId: source.id });
  assert.equal(defaults.nodeId, node.id);
  assert.equal(defaults.sourceId, source.id);
  assert.equal(defaults.stance, 'supports');
  assert.equal(defaults.independenceKey, source.id, 'independenceKey defaults to sourceId');
  assert.equal(defaults.excerpt, null);
  const custom = pack.attachEvidence({ nodeId: node.id, sourceId: source.id, stance: 'context', independenceKey: 'ind-1', excerpt: 'quote', actor: 'alice', id: 'ev-custom' });
  assert.equal(custom.stance, 'context');
  assert.equal(custom.independenceKey, 'ind-1');
  assert.equal(custom.excerpt, 'quote');
  assert.equal(custom.actor, 'alice');
  assert.equal(custom.id, 'ev-custom');
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: source.id, id: 'ev-custom' }), codeIs('GOVERNANCE_DUPLICATE'), 'duplicate evidence id');
  assert.deepEqual(governance.listEvidence({ nodeId: node.id }).map((item) => item.stance).sort(), ['context', 'supports']);

  const neutral = pack.recordOutcome({ nodeId: node.id, outcome: 'neutral', note: 'not enough', actor: 'bob' });
  assert.equal(neutral.feedback.outcome, 'neutral');
  assert.equal(neutral.feedback.note, 'not enough');
  assert.equal(neutral.feedback.actor, 'bob');
  assert.equal(neutral.node.state, 'candidate');
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, 1);
});

test('capture, verify, activate, supersede and hurt feedback record actor/reason on revisions and the supersede edge', async (t) => {
  const b = await boot(t);
  const { pack, graph } = b;
  const captured = pack.capture({ ...BASE, title: 'actor capture', actor: 'alice', reason: 'observed' });
  assert.equal(captured.actor, 'alice');
  assert.equal(captured.reason, 'observed');
  assert.equal(captured.revision, 1);
  const plain = pack.capture({ ...BASE, title: 'actor default' });
  assert.equal(plain.actor, 'experience-pack');
  assert.equal(plain.reason, null);

  const ready = gateReadyCandidate(b, 'actor verify');
  assert.equal(ready.actor, 'experience-pack');
  const verified = pack.verify({ nodeId: ready.id, expectedRevision: ready.revision, actor: 'reviewer-1', reason: 'two sources' });
  assert.equal(verified.actor, 'reviewer-1');
  assert.equal(verified.reason, 'two sources');
  assert.equal(graph.listRevisions(ready.id).at(-1).actor, 'reviewer-1');
  const active = pack.activate({ nodeId: verified.id, expectedRevision: verified.revision });
  assert.equal(active.actor, 'experience-pack');
  assert.equal(active.reason, null);

  const replacement = pack.capture({ ...BASE, title: 'actor replacement' });
  const superseded = pack.supersede({ nodeId: active.id, expectedRevision: active.revision, byNodeId: replacement.id, actor: 'carol', reason: 'replaced' });
  assert.equal(superseded.actor, 'carol');
  assert.equal(superseded.reason, 'replaced');
  const edge = graph.listEdges({ fromId: active.id, relation: 'superseded-by', toId: replacement.id })[0];
  assert.equal(edge.actor, 'carol');

  const another = stateNode(b, 'active', 'actor hurt');
  const helped = pack.recordOutcome({ nodeId: another.id, outcome: 'helped', actor: 'dave' });
  assert.equal(helped.feedback.actor, 'dave');
  assert.equal(helped.node.state, 'active');
  assert.equal(helped.node.revision, another.revision);
  const hurt = pack.recordOutcome({ nodeId: another.id, outcome: 'hurt', actor: 'erin', reason: 'failed in production', note: 'see log' });
  assert.equal(hurt.feedback.actor, 'erin');
  assert.equal(hurt.feedback.note, 'see log');
  assert.equal(hurt.node.state, 'weakened');
  assert.equal(hurt.node.actor, 'erin');
  assert.equal(hurt.node.reason, 'failed in production');
  assert.equal(graph.listRevisions(another.id).at(-1).actor, 'erin');
  assert.equal(graph.listRevisions(another.id).at(-1).reason, 'failed in production');
});

test('documented trusted boundary: direct writeGate transitions bypass the domain gates, while the schema transition table still applies', async (t) => {
  const b = await boot(t);
  const { pack, writeGate } = b;
  const node = pack.capture({ ...BASE, title: 'trusted boundary' });
  assert.throws(() => writeGate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 1, toState: 'active' }), codeIs('WRITE_TRANSITION_DENIED'), 'the schema transition table still applies to writeGate');
  const bypassed = writeGate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: 1, toState: 'verified' });
  assert.equal(bypassed.state, 'verified', 'README Boundary: the lower-level writeGate does not run the verify evidence/outcome gates');
  assert.equal(pack.get(node.id).state, 'verified');
  assert.equal(b.governance.listEvidence({ nodeId: node.id }).length, 0);
  assert.equal(b.governance.listFeedback({ nodeId: node.id }).length, 0);
});
