// K12: legacy-adopt importer tests. Exercises the real kernel, real sqlite temp store, real
// feature-switch hub / ViewApi and real organizer ledger; fixtures are seeded only in temp stores.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { autoProductionPlugin } from '../../auto-production/src/index.js';
import { backgroundJobsPlugin } from '../../background-jobs/src/index.js';
import { viewApiPlugin } from '../../view-api/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { rulePackPlugin } from '../../../packs/rule/src/index.js';
import {
  graphOrganizePlugin, GRAPH_ORGANIZE_SERVICE,
  GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID, GRAPH_ORGANIZE_LEGACY_RETIRE_SWITCH_ID, LEGACY_RETIRE_SOURCE_LIMIT,
  legacyCanonicalKey,
} from '../src/index.js';

const ADOPT = GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID;
const RETIRE = GRAPH_ORGANIZE_LEGACY_RETIRE_SWITCH_ID;
const LEGACY_JOB_ID = 'graph-organize.legacy-adopt';
const sleepSchema = 'CREATE TABLE IF NOT EXISTS engram_sleep_items (source_id TEXT NOT NULL, batch_id TEXT NOT NULL, item_index INTEGER NOT NULL, kind TEXT, status TEXT NOT NULL, node_id TEXT, dedupe_key TEXT, error_code TEXT, error_message TEXT, created_at TEXT NOT NULL, PRIMARY KEY (source_id, batch_id, item_index))';
const TRACKED = ['engram_auto_events', 'engram_auto_batches', 'engram_auto_candidates', 'engram_auto_cursors', 'engram_graph_organize_items', 'engram_graph_organize_audit', 'engram_graph_organize_ledger_placeholder', 'write_commands', 'gam_nodes', 'gam_node_revisions', 'governance_reviews'];

function countOf(store, table) {
  const exists = store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table);
  return exists ? store.get(`SELECT COUNT(*) AS n FROM ${table}`).n : 0;
}
function snapshot(store) {
  const out = {};
  for (const table of TRACKED) if (table !== 'engram_graph_organize_ledger_placeholder') out[table] = countOf(store, table);
  return out;
}

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k12-legacy-adopt-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
  });
  const mount = async (plugin, config) => { const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config); await handle.whenReady(); return handle; };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(governancePlugin);
  await mount(featureSwitchHubPlugin);
  await mount(memoryPackPlugin);
  await mount(experiencePackPlugin);
  await mount(rulePackPlugin);
  await mount(autoProductionPlugin);
  await mount(graphOrganizePlugin, {
    policyVersion: 'k12-policy',
    thresholdProvider: () => ({ decision: 'dormant', rules: ['k12-test'], reason: 'forced dormant for legacy adopt tests' }),
  });
  await mount(viewApiPlugin);
  await mount(backgroundJobsPlugin, { autoStart: false });
  return {
    kernel, root,
    store: kernel.ctx.get('sqliteStore'),
    switches: kernel.ctx.get('featureSwitches'),
    scheduler: kernel.ctx.get('backgroundJobs'),
    organizer: kernel.ctx.get(GRAPH_ORGANIZE_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    auto: kernel.ctx.get('autoProduction'),
    viewApi: kernel.ctx.get('viewApi'),
  };
}

let clock = 0;
function seedLegacy(store, { id, typeId = 'memory.fact', state = 'candidate', data, createdAt, actor, reason = null }) {
  clock += 1;
  const created = createdAt ?? new Date(Date.parse('2026-12-23T12:00:00.000Z') + clock * 1000).toISOString();
  const actorName = actor ?? (typeId === 'experience.lesson' ? 'experience-pack' : 'memory-pack');
  store.run('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, typeId, 1, 1, state, created, created);
  store.run('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)', id, 1, typeId, 1, state, JSON.stringify(data), actorName, reason, created);
  return { id, created, actor: actorName };
}
function seedSleep(store, { nodeId, sourceId = 'src-1', batchId = 'batch-1', itemIndex = 0 }) {
  store.exec(sleepSchema);
  store.run('INSERT INTO engram_sleep_items(source_id,batch_id,item_index,kind,status,node_id,dedupe_key,error_code,error_message,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    sourceId, batchId, itemIndex, 'memory', 'done', nodeId, null, null, null, '2026-12-23T12:00:00.000Z');
}
const sha256Hex = async (value) => (await import('node:crypto')).createHash('sha256').update(value, 'utf8').digest('hex');

test('K12-A1 switches default false, are frozen/registered/controlled and legacy-adopt is off with zero store I/O', async (t) => {
  const b = await boot(t);
  const entries = b.switches.snapshot().filter((item) => item.id === ADOPT || item.id === RETIRE);
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.equal(entry.owner, 'graph-organize'); assert.equal(entry.default, false); assert.equal(entry.enabled, false);
    const control = b.viewApi.controls().switches.find((item) => item.id === entry.id);
    assert.ok(control, 'switch is visible through real ViewApi controls: ' + entry.id);
    assert.equal(control.default, false); assert.equal(control.enabled, false); assert.equal(control.owner, 'graph-organize');
  }
  const job = b.scheduler.status().jobs.find((entry) => entry.jobId === LEGACY_JOB_ID);
  assert.ok(job, 'legacy-adopt background job is registered');
  assert.equal(job.intervalMs, 60000); assert.equal(job.maxAttempts, 100); assert.equal(job.leaseMs, 120000); assert.equal(job.enabled, true);
  seedLegacy(b.store, { id: 'legacy-off-1', data: { text: 'Off switch body is long enough', title: 'Off switch' } });
  const before = snapshot(b.store);
  const report = b.organizer.legacyAdopt({ limit: 200 });
  assert.equal(report.status, 'idle'); assert.equal(report.code, 'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED');
  assert.equal(report.switchId, ADOPT); assert.equal(report.imported, 0); assert.equal(report.scanned, 0);
  assert.equal(Object.hasOwn(report, 'retiredSources'), true);
  assert.deepEqual(snapshot(b.store), before);
  // master switch off pauses even when legacy-adopt is enabled
  b.switches.setEnabled(ADOPT, true);
  b.switches.setEnabled('graph.organize', false);
  const paused = b.organizer.legacyAdopt({});
  assert.equal(paused.status, 'paused'); assert.equal(paused.code, 'GRAPH_ORGANIZE_FEATURE_DISABLED');
  assert.deepEqual(snapshot(b.store), before);
  b.switches.setEnabled('graph.organize', true);
  // adopt switch off again after enable -> disabled, still zero writes
  b.switches.setEnabled(ADOPT, false);
  const disabled = b.organizer.legacyAdopt({});
  assert.equal(disabled.code, 'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED');
  assert.deepEqual(snapshot(b.store), before);
});

test('K12-A2 provenance, deterministic mapping and idempotency over real runtime rows', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled(ADOPT, true);
  const nodeA = seedLegacy(b.store, { id: 'legacy-a', data: { text: 'Alpha legacy fact', title: 'Alpha' } });
  const nodeB = seedLegacy(b.store, { id: 'legacy-b', data: { text: 'Beta legacy fact', title: 'Beta' } });
  seedSleep(b.store, { nodeId: 'legacy-a', sourceId: 'dsh-session-1', batchId: 'sleep-batch-1', itemIndex: 3 });
  const first = b.organizer.legacyAdopt({ limit: 200 });
  assert.equal(first.status, 'ok'); assert.equal(first.scanned, 2); assert.equal(first.eligible, 2); assert.equal(first.imported, 2);
  assert.equal(first.provenanceRecovered, 1); assert.equal(first.provenanceFallback, 1); assert.equal(first.errors.length, 0);
  assert.equal(first.remainingLegacy, 0);
  const a = b.store.get('SELECT * FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:legacy-a');
  assert.equal(a.kind, 'memory.fact'); assert.equal(a.operation, 'import-legacy'); assert.equal(a.session_id, 'legacy-import');
  assert.equal(a.batch_id, 'batch:legacy-event:legacy-a'); assert.equal(a.event_id, 'legacy-event:legacy-a');
  assert.equal(a.data_json, '{"text":"Alpha legacy fact","title":"Alpha"}');
  assert.deepEqual(JSON.parse(a.data_json), { text: 'Alpha legacy fact', title: 'Alpha' });
  assert.equal(a.canonical_key, 'legacy:' + await sha256Hex('memory.fact\u0000alpha legacy fact'));
  assert.deepEqual(JSON.parse(a.source_refs_json), ['sleep:dsh-session-1:sleep-batch-1:3']);
  assert.equal(a.independence_key, 'legacy-node:legacy-a'); assert.equal(a.extractor, 'legacy-import');
  assert.equal(a.policy_version, 'legacy-import-v1'); assert.equal(a.observed_outcome, null); assert.equal(a.created_at, nodeA.created);
  const eventA = b.store.get('SELECT * FROM engram_auto_events WHERE event_id = ?', 'legacy-event:legacy-a');
  assert.equal(eventA.payload_ref, 'sleep:dsh-session-1:sleep-batch-1:3'); assert.equal(eventA.kind, 'legacy.candidate.import');
  assert.equal(eventA.actor_role, 'system'); assert.equal(eventA.source_kind, 'legacy-import'); assert.equal(eventA.occurred_at, nodeA.created);
  assert.equal(eventA.event_text, null); assert.equal(eventA.project_id, null); assert.equal(eventA.task_id, null); assert.equal(eventA.turn_id, null);
  assert.equal(eventA.session_id, 'legacy-import'); assert.equal(eventA.seq, 1);
  const batchA = b.store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', 'batch:legacy-event:legacy-a');
  assert.equal(batchA.status, 'done'); assert.equal(batchA.hot, 0); assert.equal(batchA.attempts, 0); assert.equal(batchA.event_id, eventA.event_id);
  const bRow = b.store.get('SELECT * FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:legacy-b');
  assert.deepEqual(JSON.parse(bRow.source_refs_json), ['gam-node:legacy-b']);
  assert.equal(b.store.get('SELECT payload_ref FROM engram_auto_events WHERE event_id = ?', 'legacy-event:legacy-b').payload_ref, 'gam-node:legacy-b');
  assert.equal(bRow.canonical_key, 'legacy:' + await sha256Hex('memory.fact\u0000beta legacy fact'));
  const provA = first.provenance.find((entry) => entry.sourceNodeId === 'legacy-a');
  assert.deepEqual(provA, {
    sourceNodeId: 'legacy-a', provenanceRef: 'sleep:dsh-session-1:sleep-batch-1:3', provenanceRecovered: true,
    originalActor: 'memory-pack', originalReason: null, sourceId: 'dsh-session-1', batchId: 'sleep-batch-1', itemIndex: 3,
  });
  const provB = first.provenance.find((entry) => entry.sourceNodeId === 'legacy-b');
  assert.equal(provB.provenanceRecovered, false); assert.equal(provB.provenanceRef, 'gam-node:legacy-b'); assert.equal(provB.sourceId, null);
  // original revision actor/reason/created_at untouched
  const revA = b.store.get('SELECT actor, reason, created_at FROM gam_node_revisions WHERE node_id = ? AND revision = 1', 'legacy-a');
  assert.deepEqual(revA, { actor: 'memory-pack', reason: null, created_at: nodeA.created });
  // idempotent second run
  const afterFirst = snapshot(b.store);
  const second = b.organizer.legacyAdopt({ limit: 200 });
  assert.equal(second.imported, 0); assert.equal(second.alreadyImported, 2); assert.equal(second.eligible, 0); assert.equal(second.scanned, 0);
  assert.equal(second.status, 'idle');
  assert.deepEqual(snapshot(b.store), afterFirst);
  assert.equal(countOf(b.store, 'engram_auto_candidates'), 2);
  assert.equal(countOf(b.store, 'engram_auto_batches'), 2);
});

test('K12-A3 pre-screen blocks text duplicates of active/retired nodes and flags title overlaps; legacy inner twins both enqueue', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled(ADOPT, true);
  seedLegacy(b.store, { id: 'act-1', state: 'active', data: { text: 'Shared body text', title: 'Active title' } });
  seedLegacy(b.store, { id: 'ret-1', state: 'retired', data: { text: 'Retired unique body', title: 'Shared title' } });
  seedLegacy(b.store, { id: 'cand-dup-active', data: { text: 'Shared body text', title: 'Other title' } });
  seedLegacy(b.store, { id: 'cand-titleoverlap-ret', data: { text: 'Different body text', title: 'Shared title' } });
  seedLegacy(b.store, { id: 'cand-inner-1', data: { text: 'Twin body text', title: 'First twin title' } });
  seedLegacy(b.store, { id: 'cand-inner-2', data: { text: 'Twin body text', title: 'Second twin title' } });
  seedLegacy(b.store, { id: 'lesson-1', typeId: 'experience.lesson', data: { text: 'Shared body text', title: 'Lesson title' } });
  const report = b.organizer.legacyAdopt({ limit: 200 });
  assert.equal(report.status, 'ok'); assert.equal(report.imported, 4); assert.equal(report.duplicatesPreScreen, 1);
  assert.equal(report.blocked, 1); assert.equal(report.titleOverlaps, 1); assert.equal(report.errors.length, 0);
  assert.deepEqual(report.blockedDetails, [{ sourceNodeId: 'cand-dup-active', typeId: 'memory.fact', reason: 'duplicate-of-active', duplicateOf: 'act-1', duplicateOfState: 'active' }]);
  assert.deepEqual(report.titleOverlapDetails, [{ sourceNodeId: 'cand-titleoverlap-ret', typeId: 'memory.fact', titleOverlapWith: ['ret-1'] }]);
  assert.equal(countOf(b.store, 'engram_auto_candidates'), 4);
  assert.equal(b.store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:cand-dup-active'), undefined);
  const twin1 = b.store.get('SELECT canonical_key FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:cand-inner-1');
  const twin2 = b.store.get('SELECT canonical_key FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:cand-inner-2');
  assert.equal(twin1.canonical_key, twin2.canonical_key);
  assert.equal(twin1.canonical_key, legacyCanonicalKey('memory.fact', 'Twin body text'));
  // organizer judgement: the second twin becomes duplicate of the first; the title-overlap candidate is a normal dormant
  const judged = b.organizer.organizeDue();
  assert.equal(judged.processed, 4);
  const m1 = b.store.get('SELECT decision,node_id FROM engram_graph_organize_items WHERE candidate_id = ?', 'legacy:cand-inner-1');
  const m2 = b.store.get('SELECT status,decision,duplicate_of FROM engram_graph_organize_items WHERE candidate_id = ?', 'legacy:cand-inner-2');
  assert.equal(m1.decision, 'dormant'); assert.equal(m2.status, 'duplicate'); assert.equal(m2.duplicate_of, m1.node_id);
});

test('K12-A4 whitelist, auto-prefix exclusion, invalid data and unsafe content are reported with context', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled(ADOPT, true);
  seedLegacy(b.store, { id: 'rule-cand-1', typeId: 'rule.directive', data: { title: 'Rule cand', text: 'Rule candidate text', scope: 'project', environment: 'production' } });
  seedLegacy(b.store, { id: 'skill-cand-1', typeId: 'skill.entry', data: { title: 'Skill cand', text: 'Skill candidate text' } });
  seedLegacy(b.store, { id: 'auto:legacy:org-node', data: { text: 'Organizer node text', title: 'Organizer node' } });
  seedLegacy(b.store, { id: 'bad-no-title', data: { text: 'Missing title text' } });
  seedLegacy(b.store, { id: 'bad-too-long', data: { text: 'x'.repeat(4001), title: 'Too long' } });
  seedLegacy(b.store, { id: 'bad-secret', data: { text: 'password=sk-testsecret0123456789abcdef', title: 'Secret' } });
  seedLegacy(b.store, { id: 'good-1', data: { text: 'Good legacy text', title: 'Good' } });
  const report = b.organizer.legacyAdopt({ limit: 200 });
  assert.equal(report.imported, 1); assert.equal(report.skippedUnsupported, 2); assert.equal(report.skippedAuto, 1);
  assert.equal(report.invalid, 2); assert.equal(report.errors.length, 3);
  assert.equal(report.status, 'degraded');
  const codes = report.errors.map((entry) => entry.code).sort();
  assert.deepEqual(codes, ['AUTO_CANDIDATE_SECRET', 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID']);
  for (const entry of report.errors) {
    assert.equal(typeof entry.sourceNodeId, 'string'); assert.equal(entry.candidateId, 'legacy:' + entry.sourceNodeId);
    assert.equal(typeof entry.message, 'string'); assert.ok(entry.message.length > 0);
  }
  assert.equal(report.errors.find((entry) => entry.sourceNodeId === 'bad-secret').code, 'AUTO_CANDIDATE_SECRET');
  assert.equal(countOf(b.store, 'engram_auto_candidates'), 1);
  assert.equal(b.store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:good-1').candidate_id, 'legacy:good-1');
  // no auto:legacy:* second import loop: simulate an organizer-created candidate node later
  seedLegacy(b.store, { id: 'auto:legacy:good-1', data: { text: 'Good legacy text', title: 'Good' } });
  const again = b.organizer.legacyAdopt({ limit: 200 });
  assert.equal(again.imported, 0); assert.equal(again.skippedAuto, 2); assert.equal(again.skippedUnsupported, 2);
  assert.equal(countOf(b.store, 'engram_auto_candidates'), 1);
});

test('K12-A5 fail-closed switch errors and auto.production off perform zero writes; re-enable resumes', async (t) => {
  const b = await boot(t);
  seedLegacy(b.store, { id: 'legacy-fc-1', data: { text: 'Fail closed body text', title: 'Fail closed' } });
  const before = snapshot(b.store);
  const original = b.switches.isEnabled.bind(b.switches);
  b.switches.isEnabled = (id) => {
    if (id === ADOPT) throw new Error('switch backend exploded');
    return original(id);
  };
  const failed = b.organizer.legacyAdopt({});
  assert.equal(failed.status, 'idle'); assert.equal(failed.code, 'GRAPH_ORGANIZE_LEGACY_ADOPT_DISABLED');
  assert.ok(failed.switchError); assert.equal(failed.switchError.code, 'GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_FAILED');
  assert.equal(failed.switchError.message.includes('exploded'), true);
  assert.deepEqual(snapshot(b.store), before);
  b.switches.isEnabled = original;
  b.switches.setEnabled(ADOPT, true);
  b.switches.setEnabled('auto.production', false);
  const autoOff = b.organizer.legacyAdopt({});
  assert.equal(autoOff.status, 'paused'); assert.equal(autoOff.code, 'AUTO_PRODUCTION_PAUSED'); assert.equal(autoOff.imported, 0);
  assert.equal(autoOff.errors.length, 1); assert.equal(autoOff.errors[0].code, 'AUTO_PRODUCTION_PAUSED');
  assert.equal(autoOff.errors[0].sourceNodeId, 'legacy-fc-1');
  assert.deepEqual(snapshot(b.store), before);
  b.switches.setEnabled('auto.production', true);
  const resumed = b.organizer.legacyAdopt({});
  assert.equal(resumed.status, 'ok'); assert.equal(resumed.imported, 1);
});

test('K12-A6 retire-source retires only candidate sources with dormant/draft/duplicate ledger rows via idempotent writeGate transitions', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled(ADOPT, true);
  seedLegacy(b.store, { id: 'retire-1', data: { text: 'Retire me body text', title: 'Retire me' } });
  seedLegacy(b.store, { id: 'retire-2', state: 'retired', data: { text: 'Already retired text', title: 'Already retired' } });
  const first = b.organizer.legacyAdopt({});
  assert.equal(first.imported, 1); assert.equal(first.retiredSources, 0);
  assert.equal(b.graph.getNode('retire-1').state, 'candidate', 'retire switch is off by default: source stays candidate');
  const judged = b.organizer.organizeDue();
  assert.equal(judged.processed, 1); assert.equal(judged.dormant, 1);
  // a legacy candidate whose ledger is active must not be retired by the retire phase
  seedLegacy(b.store, { id: 'retire-active-ledger', data: { text: 'Active ledger body', title: 'Active ledger' } });
  assert.equal(b.auto.enqueueLegacyCandidate({
    sourceNodeId: 'retire-active-ledger', typeId: 'memory.fact', data: { text: 'Active ledger body', title: 'Active ledger' },
    createdAt: '2026-12-23T12:00:00.000Z', provenanceRef: 'gam-node:retire-active-ledger',
  }).accepted, true);
  b.store.run('INSERT INTO engram_graph_organize_items(candidate_id,status,decision,node_id,type_id,canonical_key,result_json,is_fact,processed_at) VALUES (?,?,?,?,?,?,?,?,?)',
    'legacy:retire-active-ledger', 'active', 'active', 'auto:legacy:retire-active-ledger', 'memory.fact', 'k12-test', '{}', 1, '2026-12-27T10:00:00.000Z');
  b.switches.setEnabled(RETIRE, true);
  const second = b.organizer.legacyAdopt({});
  assert.equal(second.imported, 0); assert.equal(second.retiredSources, 1); assert.equal(second.errors.length, 0);
  assert.equal(second.retireResults.length, 1);
  assert.equal(second.retireResults[0].sourceNodeId, 'retire-1'); assert.equal(second.retireResults[0].status, 'retired');
  assert.equal(second.retireResults[0].commandId, 'graph-organize:legacy-source-retire:retire-1'); assert.equal(second.retireResults[0].revision, 2);
  const retired = b.graph.getNode('retire-1');
  assert.equal(retired.state, 'retired'); assert.equal(retired.revision, 2);
  assert.equal(retired.reason, 'legacy-adopted:legacy:retire-1'); assert.equal(retired.actor, 'graph-organize');
  assert.equal(b.graph.getNode('retire-active-ledger').state, 'candidate', 'active ledger rows are not in the retire status set');
  assert.equal(b.graph.getNode('retire-2').state, 'retired');
  const command = b.store.get('SELECT command_id, kind, actor, reason FROM write_commands WHERE command_id = ?', 'graph-organize:legacy-source-retire:retire-1');
  assert.deepEqual(command, { command_id: 'graph-organize:legacy-source-retire:retire-1', kind: 'node.transition', actor: 'graph-organize', reason: 'legacy-adopted:legacy:retire-1' });
  const before = snapshot(b.store);
  const third = b.organizer.legacyAdopt({});
  assert.equal(third.retiredSources, 0); assert.equal(third.imported, 0); assert.equal(third.errors.length, 0);
  assert.deepEqual(snapshot(b.store), before);
});

test('K12-A7 retire-source phase submits at most LEGACY_RETIRE_SOURCE_LIMIT (500) transitions per call, reports remainder/rounds and finishes on later rounds', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled(ADOPT, true);
  b.switches.setEnabled(RETIRE, true);
  const cap = LEGACY_RETIRE_SOURCE_LIMIT;
  assert.equal(cap, 500);
  b.organizer.organize({ limit: 1 });
  const total = cap + 5;
  for (let i = 0; i < total; i += 1) {
    const id = 'bulk-' + String(i).padStart(4, '0');
    const data = { text: 'Bulk retire body ' + i, title: 'Bulk retire ' + i };
    seedLegacy(b.store, { id, data });
    b.store.run('INSERT INTO engram_auto_candidates(candidate_id,batch_id,event_id,session_id,seq,kind,data_json,operation,canonical_key,source_refs_json,independence_key,observed_outcome,extractor,policy_version,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      'legacy:' + id, 'batch:x', 'event:x', 'legacy-import', i + 1, 'memory.fact', JSON.stringify(data), 'import-legacy', 'legacy:test', '[]', 'legacy-node:' + id, null, 'legacy-import', 'legacy-import-v1', '2026-12-23T12:00:00.000Z');
    b.store.run('INSERT INTO engram_graph_organize_items(candidate_id,status,decision,node_id,type_id,canonical_key,result_json,is_fact,processed_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'legacy:' + id, 'dormant', 'dormant', 'auto:legacy:' + id, 'memory.fact', 'legacy:test', '{}', 1, '2026-12-27T10:00:00.000Z');
  }
  const first = b.organizer.legacyAdopt({});
  assert.equal(first.imported, 0); assert.equal(first.alreadyImported, total); assert.equal(first.errors.length, 0);
  assert.equal(first.retireSourceLimit, cap);
  assert.equal(first.retireEligible, total);
  assert.equal(first.retireAttempted, cap);
  assert.equal(first.retiredSources, cap);
  assert.equal(first.retireResults.length, cap);
  assert.equal(first.retireRemaining, 5);
  assert.equal(first.retireRounds, 1);
  assert.equal(b.store.get("SELECT COUNT(*) AS n FROM gam_nodes WHERE id LIKE 'bulk-%' AND state = 'retired'").n, cap);
  assert.equal(b.graph.getNode('bulk-0500').state, 'candidate');
  const second = b.organizer.legacyAdopt({});
  assert.equal(second.retireSourceLimit, cap);
  assert.equal(second.retireEligible, 5);
  assert.equal(second.retireAttempted, 5);
  assert.equal(second.retiredSources, 5);
  assert.equal(second.retireRemaining, 0);
  assert.equal(second.retireRounds, 0);
  assert.equal(second.errors.length, 0);
  assert.equal(b.store.get("SELECT COUNT(*) AS n FROM gam_nodes WHERE id LIKE 'bulk-%' AND state = 'retired'").n, total);
  const third = b.organizer.legacyAdopt({});
  assert.equal(third.retiredSources, 0); assert.equal(third.retireEligible, 0); assert.equal(third.retireAttempted, 0);
  assert.equal(third.retireRemaining, 0); assert.equal(third.retireRounds, 0);
  assert.equal(b.store.get("SELECT COUNT(*) AS n FROM write_commands WHERE command_id LIKE 'graph-organize:legacy-source-retire:bulk-%'").n, total);
});
