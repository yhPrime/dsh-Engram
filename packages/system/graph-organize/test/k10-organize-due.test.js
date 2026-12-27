// K10: automatic organize-due scheduler. Exercises the real kernel, real sqlite temp store,
// real auto-production candidates and real ledger/ViewApi/rule-pack outputs; never the real profile DB.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRuleActivationConfirmation } from 'engram-contracts';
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
import { rulePackPlugin } from '../../../packs/rule/src/index.js';
import {
  graphOrganizePlugin, GRAPH_ORGANIZE_SERVICE, GRAPH_ORGANIZE_DUE_SWITCH_ID,
} from '../src/index.js';

const DUE_JOB_ID = 'graph-organize.organize-due';
const LEDGER = 'engram_graph_organize_items';
const AUDIT = 'engram_graph_organize_audit';
const BASE_TIME = Date.parse('2026-12-27T10:00:00.000Z');
const STRONG_RULE = {
  title: '回答格式', text: '用户明确要求：所有回答先给结论。', scope: 'project', environment: 'production',
  recall: { positions: ['task-before'], text: '回答前检查格式规则' },
};
const nodeIdOf = (candidateId) => 'auto:' + candidateId;

function tables(store) {
  return store.all("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((row) => row.name);
}
function count(store, table) {
  return store.get(`SELECT COUNT(*) AS n FROM ${table}`).n;
}
function makeEvent(sessionId, seq, overrides = {}) {
  return {
    eventId: sessionId + ':' + seq,
    occurredAt: new Date(BASE_TIME + seq * 1000).toISOString(),
    kind: 'user.message', actorRole: 'user',
    payloadRef: 'raw/events/k10/' + sessionId + '/' + seq + '.jsonl',
    projectId: null, taskId: null, turnId: 'turn-' + seq, sourceKind: 'conversation',
    ...overrides,
  };
}

async function boot(t, provider) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k10-organize-due-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* already disposed */ }
    try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ }
  });
  const mount = async (plugin, config) => {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
    return handle;
  };
  await mount(sqliteStorePlugin, { dataRoot: root });
  await mount(schemaRegistryPlugin);
  await mount(gamGraphPlugin);
  await mount(writeGatePlugin);
  await mount(governancePlugin);
  await mount(featureSwitchHubPlugin);
  await mount(memoryPackPlugin);
  await mount(rulePackPlugin);
  await mount(autoProductionPlugin);
  await mount(graphOrganizePlugin, { policyVersion: 'k10-policy', thresholdProvider: provider });
  await mount(viewApiPlugin);
  await mount(backgroundJobsPlugin, { autoStart: false });
  const b = {
    kernel, root,
    store: kernel.ctx.get('sqliteStore'),
    switches: kernel.ctx.get('featureSwitches'),
    scheduler: kernel.ctx.get('backgroundJobs'),
    auto: kernel.ctx.get('autoProduction'),
    organizer: kernel.ctx.get(GRAPH_ORGANIZE_SERVICE),
    graph: kernel.ctx.get('gamGraph'),
    governance: kernel.ctx.get('governance'),
    pack: kernel.ctx.get('rulePack'),
    viewApi: kernel.ctx.get('viewApi'),
  };
  b.dueJob = () => b.scheduler.status().jobs.find((job) => job.jobId === DUE_JOB_ID);
  const job = b.dueJob();
  assert.ok(job, 'organize-due job is registered once backgroundJobs is mounted');
  b.due = Date.parse(job.nextRunAt);
  b.seq = { value: 0 };
  return b;
}

function seedCandidate(store, seqState, overrides = {}) {
  const seq = overrides.seq ?? (seqState.value += 1);
  const sessionId = 'k10-session';
  const eventId = sessionId + ':' + seq;
  const timestamp = new Date(BASE_TIME + seq * 1000).toISOString();
  store.run(
    'INSERT INTO engram_auto_events(event_id, session_id, seq, occurred_at, kind, actor_role, payload_ref, project_id, task_id, turn_id, source_kind, event_hash, ingested_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    eventId, sessionId, seq, timestamp, 'user.message', 'user', 'raw/events/k10/' + seq + '.jsonl',
    null, null, 'turn-' + seq, 'conversation', 'b'.repeat(64), timestamp,
  );
  const candidateId = overrides.candidateId ?? ('k10-candidate-' + seq);
  const data = overrides.data ?? { text: 'k10 memory fact ' + seq, kind: 'fact', scope: 'repo', environment: 'ci' };
  store.run(
    'INSERT INTO engram_auto_candidates(candidate_id, batch_id, event_id, session_id, seq, kind, data_json, operation, canonical_key, source_refs_json, independence_key, observed_outcome, extractor, policy_version, created_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    candidateId, 'batch:' + eventId, eventId, sessionId, seq, overrides.kind ?? 'memory', JSON.stringify(data),
    overrides.operation ?? 'remember', overrides.canonicalKey ?? ('k10:memory:' + seq),
    JSON.stringify([eventId]), overrides.independenceKey ?? ('user:k10:' + seq), null,
    'k10-test-extractor', 'k10-test-policy-v1', timestamp,
  );
  return candidateId;
}

async function drainAt(b, now) {
  const out = await b.scheduler.drain({ now });
  const result = out.results.find((entry) => entry.jobId === DUE_JOB_ID);
  return { out, result, stats: result && result.stats };
}

test('K10-T1 switch is registered (default true) and visible through real ViewApi; organize-due schedules every 15s with maxAttempts 100', async (t) => {
  const b = await boot(t, () => 'dormant');
  const entry = b.switches.snapshot().find((item) => item.id === GRAPH_ORGANIZE_DUE_SWITCH_ID);
  assert.ok(entry, 'graph-organize.organize-due is registered in the real feature-switch hub');
  assert.equal(entry.owner, 'graph-organize');
  assert.equal(entry.default, true);
  assert.equal(entry.enabled, true);
  const control = b.viewApi.controls().switches.find((item) => item.id === GRAPH_ORGANIZE_DUE_SWITCH_ID);
  assert.ok(control, 'the switch is visible in real ViewApi controls output');
  assert.equal(control.default, true);
  assert.equal(control.enabled, true);
  assert.equal(control.owner, 'graph-organize');
  const job = b.dueJob();
  assert.equal(job.enabled, true);
  assert.equal(job.status, 'pending');
  assert.equal(job.intervalMs, 15000);
  assert.equal(job.maxAttempts, 100);
  assert.equal(job.leaseMs, 120000, 'an async 20-candidate round must not outlive its default lease');
  assert.equal(job.lastStats, null);
  assert.equal(job.cursor, null);
  const deferralMs = Date.parse(job.nextRunAt) - Date.parse(job.createdAt);
  assert.ok(deferralMs >= 14999 && deferralMs <= 15001, 'first organize round is deferred by one 15s cadence: ' + deferralMs);
  const early = await b.scheduler.drain({ now: b.due - 1 });
  assert.equal(early.selected, 0, 'the due job never runs before its 15s due time');
});

test('K10-T2 real hot-rule candidates enter the auto table and are auto-judged active/dormant at the due drain', async (t) => {
  const b = await boot(t, async (ctx) => {
    if (ctx.kind === 'rule') return { decision: 'active', rules: ['k10-rules-force'], reason: 'k10 test forced active for rules' };
    if (ctx.normalizedText.includes('active-memory')) return { decision: 'active', rules: ['k10-strong'], reason: 'forced active memory' };
    return { decision: 'dormant', rules: ['k10-weak'], reason: 'forced dormant memory' };
  });
  b.auto.observe(makeEvent('k10-hot', 1, { text: '记住：active-memory alpha 偏好' }));
  b.auto.observe(makeEvent('k10-hot', 2, { text: '记住：dormant-memory beta 偏好' }));
  b.auto.enqueueHot({ sessionId: 'k10-hot', throughSeq: 2 });
  const hot = await b.auto.flushHot();
  assert.equal(hot.status, 'ok');
  assert.equal(hot.candidates, 2);
  const rows = b.store.all('SELECT candidate_id, data_json FROM engram_auto_candidates ORDER BY seq ASC');
  assert.equal(rows.length, 2, 'two candidates were persisted into the real auto table');
  assert.equal(b.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", LEDGER), undefined, 'no organizer ledger exists before the first due round');
  const { out, result, stats } = await drainAt(b, b.due);
  assert.equal(out.status, 'ok');
  assert.equal(result.outcome, 'ok');
  assert.equal(stats.mode, 'organize-due');
  assert.equal(stats.status, 'ok');
  assert.equal(stats.processed, 2);
  assert.equal(stats.active, 1);
  assert.equal(stats.dormant, 1);
  assert.equal(stats.failed, 0);
  assert.equal(stats.pendingBefore, 2);
  assert.equal(stats.limit, 20);
  for (const row of rows) {
    const expected = JSON.parse(row.data_json).text.includes('active-memory') ? 'active' : 'dormant';
    const ledger = b.store.get(`SELECT status, node_id, is_fact FROM ${LEDGER} WHERE candidate_id = ?`, row.candidate_id);
    assert.ok(ledger, 'ledger row exists for automatically judged candidate ' + row.candidate_id);
    assert.equal(ledger.status, expected);
    const node = b.graph.getNode(ledger.node_id ?? nodeIdOf(row.candidate_id));
    assert.ok(node, 'judged candidate has a real GAM node');
    // memory.fact has no dormant state, so a dormant verdict keeps the auto-created candidate-state node.
    assert.equal(node.state, expected === 'active' ? 'active' : 'candidate');
  }
  assert.equal(b.dueJob().status, 'pending');
  assert.equal(b.dueJob().attempts, 0);
});

test('K10-T3 switch off idles without judging or writing, then re-enable judges the retained pending candidate', async (t) => {
  const b = await boot(t, () => 'dormant');
  const candidateId = seedCandidate(b.store, b.seq, { candidateId: 'k10-switch-off' });
  b.switches.setEnabled(GRAPH_ORGANIZE_DUE_SWITCH_ID, false);
  const before = tables(b.store);
  const { out, result, stats } = await drainAt(b, b.due);
  assert.equal(out.status, 'ok');
  assert.equal(result.outcome, 'ok');
  assert.equal(stats.status, 'idle');
  assert.equal(stats.dueEnabled, false);
  assert.equal(stats.code, 'GRAPH_ORGANIZE_DUE_DISABLED');
  assert.equal(stats.processed, 0);
  assert.deepEqual(stats.results, []);
  assert.deepEqual(stats.errors, []);
  assert.deepEqual(tables(b.store), before, 'switched-off idle round performs zero store writes');
  assert.equal(b.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", LEDGER), undefined, 'switched off never creates the organizer ledger');
  assert.equal(b.store.get(`SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?`, candidateId).candidate_id, candidateId);
  assert.equal(b.dueJob().status, 'pending');
  assert.equal(b.dueJob().lastError, null);
  b.switches.setEnabled(GRAPH_ORGANIZE_DUE_SWITCH_ID, true);
  const next = await drainAt(b, b.due + 15000);
  assert.equal(next.result.outcome, 'ok');
  assert.equal(next.stats.status, 'ok');
  assert.equal(next.stats.processed, 1);
  const ledger = b.store.get(`SELECT status FROM ${LEDGER} WHERE candidate_id = ?`, candidateId);
  assert.ok(ledger, 're-enabled round judges the retained candidate');
  assert.equal(ledger.status, 'dormant');
});

test('K10-T4 idle round with zero pending candidates stays lightweight and performs no organizer writes', async (t) => {
  const b = await boot(t, () => 'dormant');
  const before = tables(b.store);
  const nodesBefore = count(b.store, 'gam_nodes');
  const candidatesBefore = count(b.store, 'engram_auto_candidates');
  const { out, result, stats } = await drainAt(b, b.due);
  assert.equal(out.status, 'ok');
  assert.equal(result.outcome, 'ok');
  assert.equal(stats.status, 'idle');
  assert.equal(stats.dueEnabled, true);
  assert.equal(stats.pending, 0);
  assert.equal(stats.processed, 0);
  assert.deepEqual(stats.results, []);
  assert.deepEqual(stats.errors, []);
  assert.deepEqual(tables(b.store), before, 'idle empty round creates no tables');
  assert.equal(b.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", LEDGER), undefined, 'no organizer ledger is created while idle');
  assert.equal(b.store.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", AUDIT), undefined, 'no organizer audit table is created while idle');
  assert.equal(count(b.store, 'gam_nodes'), nodesBefore);
  assert.equal(count(b.store, 'engram_auto_candidates'), candidatesBefore);
});

test('K10-T5 one due round judges at most 20 pending candidates and the next round drains the remainder', async (t) => {
  const b = await boot(t, () => 'dormant');
  for (let i = 0; i < 21; i += 1) seedCandidate(b.store, b.seq, { candidateId: 'k10-cap-' + i });
  const first = await drainAt(b, b.due);
  assert.equal(first.result.outcome, 'ok');
  assert.equal(first.stats.status, 'ok');
  assert.equal(first.stats.limit, 20);
  assert.equal(first.stats.pendingBefore, 21);
  assert.equal(first.stats.processed, 20);
  assert.equal(first.stats.results.length, 20);
  assert.equal(first.stats.failed, 0);
  assert.equal(count(b.store, LEDGER), 20);
  const second = await drainAt(b, b.due + 15000);
  assert.equal(second.result.outcome, 'ok');
  assert.equal(second.stats.pendingBefore, 1);
  assert.equal(second.stats.processed, 1);
  assert.equal(count(b.store, LEDGER), 21);
  assert.equal(b.dueJob().nextRunAt, new Date(b.due + 30000).toISOString());
});

test('K10-T6 a rule.directive candidate judged by organize-due stays a draft and never becomes an active rule', async (t) => {
  const b = await boot(t, (ctx) => ctx.kind === 'rule'
    ? { decision: 'active', rules: ['k10-forced-active'], reason: 'forced active provider for rule' }
    : { decision: 'dormant', rules: ['k10-weak'], reason: 'dormant memory' });
  const candidateId = seedCandidate(b.store, b.seq, {
    candidateId: 'k10-rule-draft', kind: 'rule', canonicalKey: 'k10:rule:draft', data: STRONG_RULE,
  });
  const { result, stats } = await drainAt(b, b.due);
  assert.equal(result.outcome, 'ok');
  assert.equal(stats.status, 'ok');
  assert.equal(stats.processed, 1);
  assert.equal(stats.active, 0);
  assert.equal(stats.draft, 1);
  assert.equal(stats.failed, 0);
  assert.equal(stats.results[0].status, 'draft');
  assert.equal(stats.results[0].decision, 'draft');
  const ledger = b.store.get(`SELECT status, node_id, is_fact FROM ${LEDGER} WHERE candidate_id = ?`, candidateId);
  assert.equal(ledger.status, 'draft');
  const node = b.graph.getNode(nodeIdOf(candidateId));
  assert.equal(ledger.node_id, node.id);
  assert.equal(node.typeId, 'rule.directive');
  assert.equal(node.state, 'draft');
  assert.deepEqual(b.graph.listRevisions(node.id).map((entry) => entry.state), ['draft'], 'no automatic transition occurred');
  assert.deepEqual(b.pack.list({ state: 'active' }), [], 'no active rule node exists');
  const reviews = b.governance.listReviews({ nodeId: node.id });
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].decision, 'defer');
  assert.match(reviews[0].reviewer, /^auto-governor:/u);
  assert.equal(readRuleActivationConfirmation(reviews[0].note), null);
  const audit = b.store.get(`SELECT decision, detail_json FROM ${AUDIT} WHERE candidate_id = ? AND action = ?`, candidateId, 'threshold');
  const detail = JSON.parse(audit.detail_json);
  assert.equal(audit.decision, 'draft');
  assert.equal(detail.requestedDecision, 'active');
  assert.equal(detail.effectiveDecision, 'draft');
});

test('K10-T7 an existing ledger row is skipped (idempotent) and a later idle round changes nothing', async (t) => {
  const b = await boot(t, () => 'dormant');
  const a = seedCandidate(b.store, b.seq, { candidateId: 'k10-idem-a' });
  const first = await drainAt(b, b.due);
  assert.equal(first.stats.processed, 1);
  const rowBefore = b.store.get(`SELECT * FROM ${LEDGER} WHERE candidate_id = ?`, a);
  const auditBefore = b.store.get(`SELECT COUNT(*) AS n FROM ${AUDIT} WHERE candidate_id = ?`, a).n;
  const nodeBefore = b.graph.getNode(nodeIdOf(a));
  const bId = seedCandidate(b.store, b.seq, { candidateId: 'k10-idem-b' });
  const second = await drainAt(b, b.due + 15000);
  assert.equal(second.stats.processed, 1, 'already-ledgered candidate A is not judged again');
  assert.deepEqual(second.stats.results.map((entry) => entry.candidateId), [bId]);
  assert.deepEqual(b.store.get(`SELECT * FROM ${LEDGER} WHERE candidate_id = ?`, a), rowBefore, 'candidate A ledger row is unchanged');
  assert.equal(b.store.get(`SELECT COUNT(*) AS n FROM ${AUDIT} WHERE candidate_id = ?`, a).n, auditBefore, 'candidate A gets no new audit rows');
  const nodeAfter = b.graph.getNode(nodeIdOf(a));
  assert.equal(nodeAfter.revision, nodeBefore.revision);
  assert.equal(nodeAfter.state, nodeBefore.state);
  const third = await drainAt(b, b.due + 30000);
  assert.equal(third.stats.status, 'idle');
  assert.equal(third.stats.processed, 0);
  assert.equal(count(b.store, LEDGER), 2);
  const direct = b.organizer.organize({ limit: 20 });
  assert.equal(direct.processed, 0);
  assert.equal(direct.status, 'ok');
});

test('K10-T8 a single candidate failure writes no ledger and does not block the next 15s round retry, with candidate context in errors', async (t) => {
  let failX = true;
  const b = await boot(t, (ctx) => {
    if (ctx.canonicalKey === 'k10:fail-x' && failX) {
      failX = false;
      throw new Error('forced k10 provider failure');
    }
    return { decision: 'dormant', rules: ['k10-weak'], reason: 'dormant after retry' };
  });
  const x = seedCandidate(b.store, b.seq, { candidateId: 'k10-fail-x', canonicalKey: 'k10:fail-x' });
  const y = seedCandidate(b.store, b.seq, { candidateId: 'k10-fail-y', canonicalKey: 'k10:fail-y' });
  const first = await drainAt(b, b.due);
  assert.equal(first.out.status, 'ok');
  assert.equal(first.result.outcome, 'ok');
  assert.equal(first.stats.status, 'degraded');
  assert.equal(first.stats.processed, 1, 'only the sibling candidate yields a result; the failed candidate is counted in failed');
  assert.equal(first.stats.failed, 1);
  assert.equal(first.stats.errors.length, 1);
  const error = first.stats.errors[0];
  assert.equal(error.candidateId, x);
  assert.equal(error.code, 'GRAPH_ORGANIZE_THRESHOLD_FAILED');
  assert.match(error.message, /k10-fail-x/);
  assert.match(error.message, /forced k10 provider failure/);
  assert.equal(b.store.get(`SELECT candidate_id FROM ${LEDGER} WHERE candidate_id = ?`, x), undefined, 'failed candidate writes no ledger row');
  assert.ok(b.store.get(`SELECT candidate_id FROM ${LEDGER} WHERE candidate_id = ?`, y), 'sibling candidate still gets judged');
  assert.equal(b.graph.getNode(nodeIdOf(x)), undefined, 'failed candidate creates no GAM node');
  const jobAfter = b.dueJob();
  assert.equal(jobAfter.status, 'pending', 'single-candidate failure does not move the job into backoff or dead_letter');
  assert.equal(jobAfter.attempts, 0);
  assert.equal(jobAfter.lastError, null);
  assert.equal(jobAfter.nextRunAt, new Date(b.due + 15000).toISOString());
  const second = await drainAt(b, b.due + 15000);
  assert.equal(second.result.outcome, 'ok');
  assert.equal(second.stats.status, 'ok');
  assert.equal(second.stats.processed, 1);
  assert.equal(second.stats.failed, 0);
  assert.deepEqual(second.stats.errors, []);
  const retried = b.store.get(`SELECT status FROM ${LEDGER} WHERE candidate_id = ?`, x);
  assert.ok(retried, 'the next round automatically retries and judges the failed candidate');
  assert.equal(retried.status, 'dormant');
  assert.equal(count(b.store, LEDGER), 2);
});
