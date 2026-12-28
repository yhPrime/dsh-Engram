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
import { ExperiencePackError, EXPERIENCE_PACK_SERVICE, EXPERIENCE_TYPE_ID, EXPERIENCE_SWITCHES, experiencePackPlugin, registerExperienceDefinition } from '../src/index.js';
import { EXPERIENCE_PACK_METHODS } from 'engram-contracts';

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k4-experience-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  const sqlite = kernel.plugin(sqliteStorePlugin, { dataRoot: root }); await sqlite.whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  const writeGate = kernel.plugin(writeGatePlugin); await writeGate.whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  const experienceHandle = kernel.plugin(experiencePackPlugin); await experienceHandle.whenReady();
  return { kernel, root, sqlite, writeGate, experienceHandle, pack: kernel.ctx.get(EXPERIENCE_PACK_SERVICE), graph: kernel.ctx.get('gamGraph'), governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'), schemas: kernel.ctx.get('schemaRegistry'), store: kernel.ctx.get('sqliteStore') };
}
function expErr(code) { return (error) => error instanceof ExperiencePackError && error.code === code; }
const BASE = { text: 'When a test writes a temp directory, close handles before removing it.', title: 'Temp ordering', theme: 'testing', tags: ['node'], conditions: ['windows'], scope: 'tests', confidence: 0.8 };

function addOutcome(t, pack, governance, node, outcome = 'helped') {
  return pack.recordOutcome({ nodeId: node.id, outcome, note: 'observed in use' }).feedback;
}
function addTwoEvidence(t, pack, governance, node) {
  const sourceA = governance.addSource({ kind: 'conversation', uri: 'session://a' });
  const sourceB = governance.addSource({ kind: 'conversation', uri: 'session://b' });
  pack.attachEvidence({ nodeId: node.id, sourceId: sourceA.id, excerpt: 'first independent' });
  pack.attachEvidence({ nodeId: node.id, sourceId: sourceB.id, excerpt: 'second independent' });
}

test('experience pack registers its type, switches and all frozen methods idempotently', async (t) => {
  const { pack, schemas, switches } = await boot(t);
  for (const method of EXPERIENCE_PACK_METHODS) assert.equal(typeof pack[method], 'function', 'ExperiencePack.' + method);
  assert.ok(schemas.has(EXPERIENCE_TYPE_ID, 1));
  assert.equal(schemas.require(EXPERIENCE_TYPE_ID, 1).initialState, 'candidate');
  for (const entry of EXPERIENCE_SWITCHES) assert.ok(switches.get(entry.id));
  assert.equal(switches.isEnabled('experience.pack'), true);
  assert.doesNotThrow(() => registerExperienceDefinition(schemas, switches));
});

test('capture validates the schema, creates candidate and list filters state/theme/tag/limit', async (t) => {
  const { pack, graph } = await boot(t);
  const node = pack.capture(BASE);
  assert.equal(node.typeId, EXPERIENCE_TYPE_ID);
  assert.equal(node.state, 'candidate');
  assert.deepEqual({ ...node.data }, BASE);
  assert.equal(pack.get(node.id).id, node.id);
  assert.deepEqual(pack.list({ state: 'candidate' }).map((n) => n.id), [node.id]);
  assert.deepEqual(pack.list({ theme: 'testing' }).map((n) => n.id), [node.id]);
  assert.deepEqual(pack.list({ tag: 'node' }).map((n) => n.id), [node.id]);
  assert.deepEqual(pack.list({ tag: 'other' }), []);
  assert.equal(pack.list({ limit: 1 }).length, 1);
  assert.throws(() => pack.capture({ ...BASE, extra: true }), expErr('EXPERIENCE_INVALID'));
  assert.throws(() => pack.capture({ ...BASE, text: '' }), (e) => e.code === 'WRITE_VALIDATION_FAILED');
  assert.throws(() => pack.get('missing'), expErr('EXPERIENCE_NODE_NOT_FOUND'));
  assert.equal(graph.listNodes({ typeId: EXPERIENCE_TYPE_ID }).length, 1);
});

test('verify needs two independent supports and a helped/hurt outcome; neutral does not count', async (t) => {
  const { pack, governance } = await boot(t);
  const node = pack.capture(BASE);
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_EVIDENCE_REQUIRED'));
  const s1 = governance.addSource({ kind: 'conversation' });
  pack.attachEvidence({ nodeId: node.id, sourceId: s1.id });
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_EVIDENCE_REQUIRED'));
  pack.attachEvidence({ nodeId: node.id, sourceId: s1.id, independenceKey: s1.id });
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_EVIDENCE_REQUIRED'));
  const s2 = governance.addSource({ kind: 'conversation' });
  pack.attachEvidence({ nodeId: node.id, sourceId: s2.id });
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_OUTCOME_REQUIRED'));
  pack.recordOutcome({ nodeId: node.id, outcome: 'neutral' });
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_OUTCOME_REQUIRED'));
  pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  const verified = pack.verify({ nodeId: node.id, expectedRevision: 1 });
  assert.equal(verified.state, 'verified');
  assert.equal(verified.revision, 2);
  assert.equal(governance.listEvidence({ nodeId: node.id }).length, 3);
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 2 }), expErr('EXPERIENCE_STATE_INVALID'));
  const active = pack.activate({ nodeId: node.id, expectedRevision: 2 });
  assert.equal(active.state, 'active');
  assert.ok(pack && typeof pack.recordOutcome === 'function');
  void addOutcome; void addTwoEvidence;
});

test('active hurt feedback weakens in the same transaction, helped feedback stays active; weakened/stale can reactivate and supersede adds an edge', async (t) => {
  const { pack, governance, graph } = await boot(t);
  const node = pack.capture(BASE);
  addTwoEvidence(t, pack, governance, node);
  pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  let current = pack.verify({ nodeId: node.id, expectedRevision: 1 });
  current = pack.activate({ nodeId: node.id, expectedRevision: current.revision });
  const hurt = pack.recordOutcome({ nodeId: node.id, outcome: 'hurt', note: 'did not generalise' });
  assert.equal(hurt.node.state, 'weakened');
  assert.equal(hurt.node.revision, current.revision + 1);
  assert.equal(hurt.feedback.outcome, 'hurt');
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, 2);
  current = pack.reactivate({ nodeId: node.id, expectedRevision: hurt.node.revision });
  assert.equal(current.state, 'active');
  const helped = pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  assert.equal(helped.node.state, 'active');
  current = pack.stale({ nodeId: node.id, expectedRevision: helped.node.revision });
  assert.equal(current.state, 'stale');
  current = pack.reactivate({ nodeId: node.id, expectedRevision: current.revision });
  assert.equal(current.state, 'active');
  current = pack.weaken({ nodeId: node.id, expectedRevision: current.revision });
  assert.equal(current.state, 'weakened');
  const replacement = pack.capture({ ...BASE, title: 'Replacement' });
  const superseded = pack.supersede({ nodeId: node.id, expectedRevision: current.revision, byNodeId: replacement.id });
  assert.equal(superseded.state, 'superseded');
  assert.equal(graph.listEdges({ fromId: node.id, relation: 'superseded-by', toId: replacement.id }).length, 1);
  assert.throws(() => pack.supersede({ nodeId: node.id, expectedRevision: superseded.revision, byNodeId: replacement.id }), expErr('EXPERIENCE_STATE_INVALID'));
  const retired = pack.retire({ nodeId: node.id, expectedRevision: superseded.revision });
  assert.equal(retired.state, 'retired');
});

test('lifecycle operations reject wrong source states and unknown fields without changing state', async (t) => {
  const { pack } = await boot(t);
  const node = pack.capture(BASE);
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_STATE_INVALID'));
  assert.throws(() => pack.weaken({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_STATE_INVALID'));
  assert.throws(() => pack.stale({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_STATE_INVALID'));
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1, bogus: 1 }), expErr('EXPERIENCE_INVALID'));
  assert.equal(pack.get(node.id).state, 'candidate');
});

test('feature switches refuse writes before any mutation and pack switch cascades', async (t) => {
  const { pack, switches, governance, graph } = await boot(t);
  switches.setEnabled('experience.capture', false);
  assert.throws(() => pack.capture(BASE), expErr('EXPERIENCE_FEATURE_DISABLED'));
  assert.equal(graph.listNodes({ typeId: EXPERIENCE_TYPE_ID }).length, 0);
  switches.setEnabled('experience.capture', true);
  const node = pack.capture(BASE);
  switches.setEnabled('experience.evidence', false);
  assert.throws(() => pack.addSource({ kind: 'conversation', uri: 'session://blocked' }), expErr('EXPERIENCE_FEATURE_DISABLED'));
  assert.throws(() => pack.attachEvidence({ nodeId: node.id, sourceId: 'x' }), expErr('EXPERIENCE_FEATURE_DISABLED'));
  switches.setEnabled('experience.evidence', true);
  assert.throws(() => pack.addSource(null), expErr('EXPERIENCE_INVALID'));
  const added = pack.addSource({ kind: 'conversation', uri: 'session://ui-evidence', title: 'UI evidence' });
  assert.equal(governance.getSource(added.id).title, 'UI evidence');
  assert.equal(pack.attachEvidence({ nodeId: node.id, sourceId: added.id }).sourceId, added.id);
  switches.setEnabled('experience.verify', false);
  assert.throws(() => pack.verify({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_FEATURE_DISABLED'));
  switches.setEnabled('experience.verify', true);
  switches.setEnabled('experience.feedback', false);
  assert.throws(() => pack.recordOutcome({ nodeId: node.id, outcome: 'helped' }), expErr('EXPERIENCE_FEATURE_DISABLED'));
  switches.setEnabled('experience.feedback', true);
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, 0);
  switches.setEnabled('experience.pack', false);
  assert.throws(() => pack.capture(BASE), expErr('EXPERIENCE_FEATURE_DISABLED'));
  assert.throws(() => pack.activate({ nodeId: node.id, expectedRevision: 1 }), expErr('EXPERIENCE_FEATURE_DISABLED'));
});

test('recordOutcome hurt rolls back feedback when the weakening transition fails, and dependency remount stays active', async (t) => {
  const { pack, governance, store, kernel, writeGate, experienceHandle } = await boot(t);
  const node = pack.capture(BASE);
  addTwoEvidence(t, pack, governance, node);
  pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  let current = pack.verify({ nodeId: node.id, expectedRevision: 1 });
  current = pack.activate({ nodeId: node.id, expectedRevision: current.revision });
  store.exec("CREATE TRIGGER fail_weaken BEFORE UPDATE OF state ON gam_nodes WHEN NEW.state = 'weakened' BEGIN SELECT RAISE(ABORT, 'forced weaken failure'); END");
  assert.throws(() => pack.recordOutcome({ nodeId: node.id, outcome: 'hurt' }), /forced weaken failure|SQLITE|not authorized/i);
  assert.equal(pack.get(node.id).state, 'active');
  assert.equal(governance.listFeedback({ nodeId: node.id }).length, 1);
  store.exec('DROP TRIGGER fail_weaken');
  const weakened = pack.recordOutcome({ nodeId: node.id, outcome: 'hurt' });
  assert.equal(weakened.node.state, 'weakened');
  await writeGate.dispose();
  const next = kernel.plugin(writeGatePlugin); await next.whenReady();
  await experienceHandle.whenReady();
  assert.equal(experienceHandle.state, 'active');
  assert.equal(kernel.switches.size, EXPERIENCE_SWITCHES.length + 1, 'experience switches plus governance.auto-activate-explicit');
  assert.ok(kernel.ctx.get(EXPERIENCE_PACK_SERVICE));
});

test('remaining lifecycle helpers accept only valid verified/active/weakened/stale sources', async (t) => {
  const { pack, governance } = await boot(t);
  const node = pack.capture(BASE);
  addTwoEvidence(t, pack, governance, node);
  pack.recordOutcome({ nodeId: node.id, outcome: 'helped' });
  let current = pack.verify({ nodeId: node.id, expectedRevision: 1 });
  assert.equal(current.state, 'verified');
  assert.throws(() => pack.reactivate({ nodeId: node.id, expectedRevision: current.revision }), expErr('EXPERIENCE_STATE_INVALID'));
  current = pack.activate({ nodeId: node.id, expectedRevision: current.revision });
  current = pack.weaken({ nodeId: node.id, expectedRevision: current.revision });
  assert.equal(current.state, 'weakened');
  current = pack.stale({ nodeId: node.id, expectedRevision: current.revision });
  assert.equal(current.state, 'stale');
  assert.throws(() => pack.supersede({ nodeId: node.id, expectedRevision: current.revision, byNodeId: node.id }), expErr('EXPERIENCE_STATE_INVALID'));
  current = pack.retire({ nodeId: node.id, expectedRevision: current.revision });
  assert.equal(current.state, 'retired');
  assert.throws(() => pack.retire({ nodeId: node.id, expectedRevision: current.revision }), expErr('EXPERIENCE_STATE_INVALID'));
});
