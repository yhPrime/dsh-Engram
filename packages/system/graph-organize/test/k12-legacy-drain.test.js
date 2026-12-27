// K12: npm-level integration over the real kernel, real domain packs and the real threshold
// router shape: legacy fixtures -> legacy-adopt (scheduler drain) -> organize-due drain -> ledger
// distribution and node states. Uses only temp stores; never the real profile DB.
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
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { rulePackPlugin } from '../../../packs/rule/src/index.js';
import { graphOrganizePlugin, GRAPH_ORGANIZE_SERVICE, GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID } from '../src/index.js';

const ADOPT = GRAPH_ORGANIZE_LEGACY_ADOPT_SWITCH_ID;
const LEDGER = 'engram_graph_organize_items';
const AUDIT = 'engram_graph_organize_audit';
const ADOPT_JOB = 'graph-organize.legacy-adopt';
const DUE_JOB = 'graph-organize.organize-due';
const count = (store, table) => {
  const exists = store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table);
  return exists ? store.get(`SELECT COUNT(*) AS n FROM ${table}`).n : 0;
};
let clock = 0;
function seedNode(store, { id, typeId = 'memory.fact', state = 'candidate', data, actor, createdAt }) {
  clock += 1;
  const created = createdAt ?? new Date(Date.parse('2026-12-23T12:00:00.000Z') + clock * 1000).toISOString();
  store.run('INSERT INTO gam_nodes(id,type_id,schema_version,revision,state,created_at,updated_at) VALUES (?,?,?,?,?,?,?)', id, typeId, 1, 1, state, created, created);
  store.run('INSERT INTO gam_node_revisions(node_id,revision,type_id,schema_version,state,data_json,actor,reason,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    id, 1, typeId, 1, state, JSON.stringify(data), actor ?? (typeId === 'experience.lesson' ? 'experience-pack' : 'memory-pack'), null, created);
}
function seedRuleCandidate(store, data) {
  const timestamp = '2026-12-23T12:30:00.000Z';
  const eventId = 'k12-rule-session:1';
  store.run('INSERT INTO engram_auto_events(event_id,session_id,seq,occurred_at,kind,actor_role,payload_ref,project_id,task_id,turn_id,source_kind,event_hash,ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
    eventId, 'k12-rule-session', 1, timestamp, 'user.message', 'user', 'raw/events/k12/rule/1.jsonl', null, null, null, 'conversation', 'a'.repeat(64), timestamp);
  store.run('INSERT INTO engram_auto_candidates(candidate_id,batch_id,event_id,session_id,seq,kind,data_json,operation,canonical_key,source_refs_json,independence_key,observed_outcome,extractor,policy_version,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    'k12-rule-candidate', 'batch:' + eventId, eventId, 'k12-rule-session', 1, 'rule', JSON.stringify(data), 'remember',
    'k12:rule:forced-active', JSON.stringify([eventId]), 'user:k12:rule', null, 'k12-test-extractor', 'k12-test-policy-v1', timestamp);
}

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k12-legacy-drain-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
  });
  const packs = {};
  const provider = {
    id: 'k12-threshold-router',
    policyVersion: 'k12-router-v1',
    decide: (context) => {
      if (context.kind === 'rule' || context.typeId === 'rule.directive') {
        return { decision: 'active', rules: ['k12-forced-active-rule'], reason: 'forced active provider for rule candidates' };
      }
      if (context.kind === 'experience.lesson' || context.typeId === 'experience.lesson') return packs.experiencePack.assessGate(context);
      if (context.kind === 'memory.fact' || context.kind === 'memory' || context.typeId === 'memory.fact') return packs.memoryPack.assessGate(context);
      return { decision: 'dormant', rules: ['no-threshold-provider'], reason: 'no gate provider for candidate kind' };
    },
  };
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
  await mount(graphOrganizePlugin, { policyVersion: 'k12-drain-policy', thresholdProvider: provider });
  await mount(backgroundJobsPlugin, { autoStart: false });
  Object.assign(packs, {
    memoryPack: kernel.ctx.get('memoryPack'),
    experiencePack: kernel.ctx.get('experiencePack'),
    rulePack: kernel.ctx.get('rulePack'),
  });
  return {
    kernel, root, packs,
    store: kernel.ctx.get('sqliteStore'),
    switches: kernel.ctx.get('featureSwitches'),
    scheduler: kernel.ctx.get('backgroundJobs'),
    organizer: kernel.ctx.get(GRAPH_ORGANIZE_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    auto: kernel.ctx.get('autoProduction'),
  };
}

async function drainUntilSettled(b) {
  const jobs = b.scheduler.status().jobs;
  let now = Math.max(...jobs.map((job) => Date.parse(job.nextRunAt)));
  const adoptReports = [];
  const dueReports = [];
  for (let index = 0; index < 12; index += 1) {
    const out = await b.scheduler.drain({ now });
    assert.equal(out.status, 'ok');
    for (const result of out.results) {
      if (result.jobId === ADOPT_JOB) adoptReports.push(result.stats);
      if (result.jobId === DUE_JOB) dueReports.push(result.stats);
    }
    const pending = b.organizer.status().pending;
    const lastAdopt = adoptReports.length > 0 ? adoptReports[adoptReports.length - 1] : null;
    if (pending === 0 && lastAdopt && lastAdopt.imported === 0 && lastAdopt.remainingLegacy === 0) break;
    now += 60000;
  }
  return { adoptReports, dueReports };
}

test('K12-D1 scheduler drains legacy-adopt into the real organizer: dormant memories/lessons, duplicate twin, active rule 0, no auto-active memory', async (t) => {
  const b = await boot(t);
  b.switches.setEnabled(ADOPT, true);
  seedNode(b.store, { id: 'existing-active', state: 'active', data: { text: 'Existing active body long enough', title: 'Existing active' } });
  seedNode(b.store, { id: 'retired-title', state: 'retired', data: { text: 'Retired conflict body long enough', title: 'Conflict title' } });
  seedNode(b.store, { id: 'legacy-mem-1', data: { text: 'Replay memory alpha long enough body', title: 'Alpha memory' } });
  seedNode(b.store, { id: 'legacy-mem-2', data: { text: 'Replay memory alpha long enough body', title: 'Alpha twin memory' } });
  seedNode(b.store, { id: 'legacy-pref', data: { text: '记住: 用户偏好 active-memory 选项', title: 'Pref memory' } });
  seedNode(b.store, { id: 'legacy-exp-1', typeId: 'experience.lesson', data: { text: 'Replay lesson beta long enough body', title: 'Beta lesson' } });
  seedNode(b.store, { id: 'legacy-blocked', data: { text: 'Existing active body long enough', title: 'Blocked candidate title' } });
  seedNode(b.store, { id: 'legacy-rule-cand', typeId: 'rule.directive', data: { title: 'Legacy rule title', text: 'Legacy rule body text', scope: 'project', environment: 'production' } });
  seedRuleCandidate(b.store, {
    title: 'Conflict title', text: 'Forced active rule body', scope: 'project', environment: 'production',
    recall: { positions: ['task-before'], text: '回答前检查格式规则' },
  });
  const drained = await drainUntilSettled(b);
  assert.ok(drained.adoptReports.length >= 1, 'legacy-adopt job ran');
  assert.ok(drained.dueReports.length >= 1, 'organize-due job ran');
  const imported = drained.adoptReports.reduce((sum, report) => sum + report.imported, 0);
  assert.equal(imported, 4);
  const firstRun = drained.adoptReports.find((report) => report.scanned > 0);
  assert.ok(firstRun, 'the first legacy-adopt round scanned the fixtures');
  assert.equal(firstRun.imported, 4);
  assert.equal(firstRun.duplicatesPreScreen, 1);
  assert.equal(firstRun.skippedUnsupported, 1);
  assert.equal(b.store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:legacy-rule-cand'), undefined, 'rule candidates are never imported by the legacy path');
  assert.equal(b.store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', 'legacy:legacy-blocked'), undefined, 'pre-screen blocked duplicate never enters the queue');
  assert.equal(b.organizer.status().pending, 0);
  const ledgerRows = b.store.all(`SELECT candidate_id, status, decision, node_id, duplicate_of FROM ${LEDGER} ORDER BY candidate_id`);
  assert.equal(ledgerRows.length, 5);
  const byCandidate = Object.fromEntries(ledgerRows.map((row) => [row.candidate_id, row]));
  assert.equal(byCandidate['legacy:legacy-mem-1'].status, 'dormant');
  assert.equal(byCandidate['legacy:legacy-exp-1'].status, 'dormant');
  assert.equal(byCandidate['legacy:legacy-pref'].status, 'dormant', 'import-legacy never auto-activates memory');
  assert.equal(byCandidate['legacy:legacy-mem-2'].status, 'duplicate');
  assert.equal(byCandidate['legacy:legacy-mem-2'].duplicate_of, byCandidate['legacy:legacy-mem-1'].node_id);
  assert.equal(byCandidate['k12-rule-candidate'].status, 'draft');
  assert.equal(byCandidate['k12-rule-candidate'].decision, 'draft');
  const counts = {};
  for (const row of ledgerRows) counts[row.status] = (counts[row.status] ?? 0) + 1;
  assert.deepEqual(counts, { dormant: 3, duplicate: 1, draft: 1 });
  for (const candidateId of ['legacy:legacy-mem-1', 'legacy:legacy-exp-1', 'legacy:legacy-pref']) {
    const node = b.graph.getNode(byCandidate[candidateId].node_id);
    assert.equal(node.state, 'candidate', candidateId + ' stays candidate (dormant decision)');
    assert.equal(node.id, 'auto:' + candidateId);
  }
  const ruleNode = b.graph.getNode(byCandidate['k12-rule-candidate'].node_id);
  assert.equal(ruleNode.typeId, 'rule.directive'); assert.equal(ruleNode.state, 'draft');
  assert.deepEqual(b.packs.rulePack.list({ state: 'active' }), [], 'no active rule node exists');
  const activeMemory = b.graph.listNodes({ typeId: 'memory.fact', state: 'active' });
  assert.deepEqual(activeMemory.map((node) => node.id), ['existing-active'], 'active memory facts are unchanged');
  const statuses = b.store.all('SELECT status, COUNT(*) AS n FROM engram_auto_batches GROUP BY status');
  assert.equal(statuses.some((row) => row.status !== 'done'), false, 'all batches (including synthetic legacy batches) are done');
  const audit = b.store.get(`SELECT decision, detail_json FROM ${AUDIT} WHERE candidate_id = ? AND action = 'threshold'`, 'k12-rule-candidate');
  assert.equal(audit.decision, 'draft');
  const detail = JSON.parse(audit.detail_json);
  assert.equal(detail.requestedDecision, 'active'); assert.equal(detail.effectiveDecision, 'draft');
  const ledgerBefore = count(b.store, LEDGER); const auditBefore = count(b.store, AUDIT);
  const extra = await b.scheduler.drain({ now: Date.now() + 10 * 60000 });
  assert.equal(extra.status, 'ok');
  assert.equal(count(b.store, LEDGER), ledgerBefore); assert.equal(count(b.store, AUDIT), auditBefore);
  assert.equal(b.organizer.status().pending, 0);
});
