import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { contentFsPlugin } from '../../content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../schema-registry/src/index.js';
import { gamGraphPlugin } from '../../gam-graph/src/index.js';
import { writeGatePlugin } from '../../write-gate/src/index.js';
import { governancePlugin } from '../../governance/src/index.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import { memoryPackPlugin } from '../../../packs/memory/src/index.js';
import { experiencePackPlugin } from '../../../packs/experience/src/index.js';
import { skillPackPlugin } from '../../../packs/skill/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { indexEnginePlugin } from '../../index-engine/src/index.js';
import { SleepRuntimeError, SLEEP_RUNTIME_SERVICE, SLEEP_SWITCHES, sleepRuntimePlugin } from '../src/index.js';

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k6-sleep-'));
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch {} fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(writeGatePlugin).whenReady();
  await kernel.plugin(governancePlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(memoryPackPlugin).whenReady();
  await kernel.plugin(experiencePackPlugin).whenReady();
  await kernel.plugin(skillPackPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  await kernel.plugin(sleepRuntimePlugin, config).whenReady();
  return {
    kernel, root, writeGate: kernel.ctx.get('writeGate'), governance: kernel.ctx.get('governance'), switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'),
    memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'), skill: kernel.ctx.get('skillPack'), index: kernel.ctx.get('indexEngine'),
    store: kernel.ctx.get('sqliteStore'), sleep: kernel.ctx.get(SLEEP_RUNTIME_SERVICE),
  };
}
function sErr(code) { return (error) => error instanceof SleepRuntimeError && error.code === code; }

function batch(id, cursor, items = [], completed = true) { return { id, cursor, completed, items, sessionId: 'sess-' + id }; }
function makeSource(batches, options = {}) {
  const state = { batches: batches.map((b) => ({ ...b })), calls: [] };
  state.source = { async listCompleted(request) { state.calls.push({ ...request }); const { after, limit } = request; const rest = options.ignoreAfter ? state.batches : state.batches.filter((b) => after === null || after === undefined || b.cursor > after); return rest.slice(0, limit); } };
  return state;
}
function makeExtractor(handler) { const state = { calls: [], handler }; state.extractor = { async extract(request) { state.calls.push(request); return state.handler(request); } }; return state; }
function result(items, extra = {}) { return { items, model: 'fake-local-model', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cost: 0.01 }, ...extra }; }
const MEM = { kind: 'memory', data: { text: 'sleep memory alpha about handles', title: 'Sleep Memory', theme: 'sleep' } };
const EXP = { kind: 'experience', data: { text: 'sleep experience beta about tests', title: 'Sleep Experience', conditions: ['windows'] } };
const SKILL = { kind: 'skill', data: { name: 'Sleep Skill', description: 'Skill checklist from sleep for reviewing extracted candidates', whenToUse: 'Use when reviewing a sleep-extracted skill candidate before human approval.', body: 'Use when reviewing a sleep-extracted skill candidate before human approval.\n\n1. Read the candidate checklist and confirm every prerequisite is listed.\n2. Run the verification steps and compare actual output with the expected result.\n3. Record the evidence and send the draft to a human reviewer.\n\n## 验证\n检查输出与预期一致并保留核对记录；出现差异时停止发布并通知负责人。', tags: ['sleep'] } };
const SLEEP_EVIDENCE_RECORD = { schema: 'engram.skill-execution-evidence.v1', kind: 'execution', outcome: 'succeeded', recordedBy: 'host-tool-observer', occurredAt: '2026-12-27T01:02:03.000Z', sourceRef: 'tool-call:sleep-fixture-1', independenceKey: 'session-sleep/tool-fixture-1', exitCode: 0, sandboxed: true, excerpt: 'Fixture observed output matched.' };
function addSleepEvidenceSource(b, id) { b.governance.addSource({ id, kind: 'skill.execution', metadata: { ...SLEEP_EVIDENCE_RECORD, independenceKey: 'session-sleep/' + id }, uri: 'tool-call:' + id, occurredAt: SLEEP_EVIDENCE_RECORD.occurredAt }); return id; }

test('only completed batches after the cursor are extracted; candidates/skills stay non-active and audit records model/usage', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true), batch('b2', 'c2', [], false)]);
  const e = makeExtractor(() => result([MEM, EXP, { ...SKILL, evidenceSourceIds: ['sleep-success-source'] }]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  b.switches.setEnabled('skill.admission', true); addSleepEvidenceSource(b, 'sleep-success-source');
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded'); assert.equal(out.cursorBefore, null); assert.equal(out.cursorAfter, 'c1');
  assert.equal(out.batches.length, 1); assert.equal(out.items.created, 3); assert.equal(out.items.failed, 0); assert.equal(out.items.duplicates, 0);
  assert.equal(out.admission.admitted, 1); assert.equal(out.admission.disabled, 0); assert.equal(b.store.get('SELECT decision FROM engram_sleep_admission_reports').decision, 'admitted');
  assert.equal(s.calls.length, 1); assert.equal(s.calls[0].after, null); assert.equal(s.calls[0].limit, 20);
  assert.equal(e.calls.length, 1); assert.equal(e.calls[0].batch.id, 'b1');
  assert.equal((await b.graph.listNodes({ typeId: 'memory.fact' }))[0].state, 'candidate');
  assert.equal((await b.graph.listNodes({ typeId: 'experience.lesson' }))[0].state, 'candidate');
  assert.equal((await b.graph.listNodes({ typeId: 'skill.entry' }))[0].state, 'draft');
  assert.equal(b.sleep.getCursor(), 'c1');
  assert.deepEqual(out.models, ['fake-local-model']);
  assert.equal(out.usage.inputTokens, 10); assert.equal(out.usage.cost, 0.01);
  const runs = b.governance.listRuns({ status: 'succeeded' });
  assert.equal(runs.length, 1); assert.equal(runs[0].kind, 'sleep');
  assert.deepEqual(runs[0].cursorBefore, { sourceId: 'session', cursor: null });
  assert.deepEqual(runs[0].cursorAfter, { sourceId: 'session', cursor: 'c1' });
  assert.equal(runs[0].stats.models[0], 'fake-local-model'); assert.equal(runs[0].stats.batches[0].batchId, 'b1');
  assert.equal(runs[0].stats.trigger, 'manual'); assert.equal(runs[0].stats.sourceId, 'session');
  assert.ok(b.index.stats().total >= 3, 'index rebuilt after writes');
  assert.equal(b.switches.isEnabled('sleep.runtime'), true);
});

test('second run uses the persistent cursor and skips incomplete batches; ledger also blocks a repeated completed batch', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true), batch('b2', 'c2', [], false)]);
  const e = makeExtractor(() => result([MEM]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  await b.sleep.run({ trigger: 'silence' });
  const second = await b.sleep.run({ trigger: 'scheduled' });
  assert.equal(second.batches.length, 0); assert.equal(second.cursorAfter, 'c1'); assert.equal(s.calls[1].after, 'c1');
  assert.equal(e.calls.length, 1); assert.equal((await b.graph.listNodes({ typeId: 'memory.fact' })).length, 1);
  s.batches[1].completed = true; e.handler = () => result([{ kind: 'memory', data: { text: 'new batch memory' } }]);
  const third = await b.sleep.run({ trigger: 'scheduled' });
  assert.equal(third.cursorAfter, 'c2'); assert.equal(third.items.created, 1);
  const ignoring = makeSource([batch('b1', 'c1', [], true)], { ignoreAfter: true });
  const e2 = makeExtractor(() => result([MEM]));
  const b2 = await boot(t, { source: ignoring.source, extractor: e2.extractor });
  await b2.sleep.run({ trigger: 'manual' });
  const again = await b2.sleep.run({ trigger: 'manual' });
  assert.equal(again.batches.length, 0); assert.equal(e2.calls.length, 1);
  assert.equal((await b2.graph.listNodes({ typeId: 'memory.fact' })).length, 1);
});

test('dedupe key skips duplicate candidates across distinct batches', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true), batch('b2', 'c2', [], true)]);
  const e = makeExtractor(() => result([MEM, MEM]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.created, 1); assert.equal(out.items.duplicates, 3);
  assert.equal((await b.graph.listNodes({ typeId: 'memory.fact' })).length, 1);
  const items = b.store.all('SELECT status,node_id FROM engram_sleep_items ORDER BY batch_id,item_index');
  assert.deepEqual(items.map((x) => x.status), ['created', 'duplicate', 'duplicate', 'duplicate']);
});

test('one bad item is isolated with a failed ledger row while siblings and cursor succeed', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true)]);
  const bad = { kind: 'experience', data: {} };
  const e = makeExtractor(() => result([MEM, bad, { ...SKILL, evidenceSourceIds: ['sleep-isolated-source'] }]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  b.switches.setEnabled('skill.admission', true); addSleepEvidenceSource(b, 'sleep-isolated-source');
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded'); assert.equal(out.items.created, 2); assert.equal(out.items.failed, 1);
  assert.equal(out.cursorAfter, 'c1'); assert.equal(b.sleep.getCursor(), 'c1');
  assert.equal((await b.graph.listNodes({ typeId: 'memory.fact' })).length, 1);
  assert.equal((await b.graph.listNodes({ typeId: 'skill.entry' })).length, 1);
  const failed = b.store.get("SELECT status,error_code,error_message FROM engram_sleep_items WHERE item_index = 1");
  assert.equal(failed.status, 'failed'); assert.ok(failed.error_code); assert.ok(failed.error_message);
  const batchRow = b.store.get("SELECT items_failed, items_created FROM engram_sleep_batches WHERE batch_id = 'b1'");
  assert.equal(batchRow.items_failed, 1); assert.equal(batchRow.items_created, 2);
});

test('extractor failure leaves the cursor at the last committed batch and governance records a failed run', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true), batch('b2', 'c2', [], true)]);
  let failOnC2 = true;
  const e = makeExtractor((req) => { if (req.batch.id === 'b2' && failOnC2) throw new Error('model unavailable'); return result([{ kind: 'memory', data: { text: req.batch.id === 'b1' ? 'first batch memory' : 'second batch memory' } }]); });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_FAILED'));
  assert.equal(b.sleep.getCursor(), 'c1');
  assert.equal((await b.graph.listNodes({ typeId: 'memory.fact' })).length, 1);
  const failed = b.governance.listRuns({ status: 'failed' });
  assert.equal(failed.length, 1); assert.deepEqual(failed[0].cursorAfter, { sourceId: 'session', cursor: 'c1' });
  assert.equal(failed[0].stats.batches.length, 1); assert.match(failed[0].error, /model unavailable/);
  assert.equal(failed[0].stats.trigger, 'manual'); assert.equal(failed[0].stats.sourceId, 'session');
  failOnC2 = false;
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.cursorBefore, 'c1'); assert.equal(out.cursorAfter, 'c2'); assert.equal(out.items.created, 1);
  assert.equal((await b.graph.listNodes({ typeId: 'memory.fact' })).length, 2);
});

test('single-flight rejects a concurrent run and always releases the lock', async (t) => {
  let release; const gate = new Promise((resolve) => { release = resolve; });
  const s = makeSource([batch('b1', 'c1', [], true)]);
  const e = makeExtractor(async () => { await gate; return result([MEM]); });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const first = b.sleep.run({ trigger: 'manual' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(b.sleep.status().lock.held, true);
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_BUSY'));
  assert.equal(s.calls.length, 1);
  release();
  const out = await first;
  assert.equal(out.status, 'succeeded');
  assert.equal(b.sleep.status().lock.held, false);
  e.handler = () => result([{ kind: 'memory', data: { text: 'new after lock' } }]);
  const next = await b.sleep.run({ trigger: 'manual' });
  assert.equal(next.status, 'succeeded');
});

test('a stale expired lock can be acquired; missing source/extractor and invalid inputs fail explicitly', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true)]);
  const e = makeExtractor(() => result([MEM]));
  let clock = 1_800_000_000_000;
  const b = await boot(t, { source: s.source, extractor: e.extractor, now: () => clock, leaseMs: 50 });
  b.store.run("INSERT INTO engram_sleep_locks(lock_name,owner,acquired_at,expires_at) VALUES ('sleep','old-owner',?,?)", new Date(clock).toISOString(), new Date(clock - 1).toISOString());
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded');
  await assert.rejects(() => b.sleep.run({ trigger: 'bogus' }), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run({ trigger: 'manual', limit: 0 }), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run({ trigger: 'manual', extra: true }), sErr('SLEEP_INVALID'));
  const noProvider = await boot(t);
  await assert.rejects(() => noProvider.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_UNAVAILABLE'));
  assert.equal(noProvider.sleep.status().sourceConfigured, false);
  b.switches.setEnabled('sleep.runtime', false);
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_FEATURE_DISABLED'));
  assert.equal(b.sleep.status().enabled, false);
});

test('runs are audited with multiple models and usage accumulated; trigger timer alias is accepted', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true), batch('b2', 'c2', [], true)]);
  let n = 0;
  const e = makeExtractor(() => { n += 1; return result([{ kind: 'memory', data: { text: 'audit memory ' + n } }], { model: n === 1 ? 'model-a' : 'model-b', usage: { inputTokens: n * 10, outputTokens: n * 2, totalTokens: n * 12, cost: n / 100 } }); });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'timer', sourceId: 'session', limit: 10 });
  assert.equal(out.cursorAfter, 'c2'); assert.deepEqual(out.models, ['model-a', 'model-b']);
  assert.equal(out.usage.inputTokens, 30); assert.equal(out.usage.outputTokens, 6); assert.equal(out.usage.totalTokens, 36); assert.ok(Math.abs(out.usage.cost - 0.03) < 1e-12);
  const run = b.governance.listRuns({ status: 'succeeded' })[0];
  assert.equal(run.stats.items.total, 2); assert.equal(run.cursorAfter.sourceId, 'session');
});

test('incomplete batches are skipped before id/cursor validation; invalid extractor model is rejected', async (t) => {
  const s = makeSource([{ id: 'incomplete-no-cursor', completed: false }, batch('b1', 'c1', [], true)]);
  const e = makeExtractor(() => result([MEM]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.batches.length, 1); assert.equal(out.cursorAfter, 'c1'); assert.equal(e.calls.length, 1);
  const s2 = makeSource([batch('b1', 'c1', [], true)]);
  const e2 = makeExtractor(() => result([MEM], { model: '   ' }));
  const b2 = await boot(t, { source: s2.source, extractor: e2.extractor });
  await assert.rejects(() => b2.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_INVALID'));
  assert.equal(b2.sleep.getCursor(), null);
  assert.equal((await b2.graph.listNodes({ typeId: 'memory.fact' })).length, 0);
});

test('usage getters are read once per field and trigger/sourceId are in success audit stats', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true)]);
  let reads = 0;
  const usage = {};
  Object.defineProperty(usage, 'inputTokens', { enumerable: true, get() { reads += 1; return reads === 1 ? 10 : 999; } });
  const e = makeExtractor(() => ({ items: [MEM], model: 'getter-model', usage }));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'silence', sourceId: 'sess-9' });
  assert.equal(reads, 1); assert.equal(out.usage.inputTokens, 10);
  const run = b.governance.listRuns({ status: 'succeeded' })[0];
  assert.equal(run.stats.trigger, 'silence'); assert.equal(run.stats.sourceId, 'sess-9'); assert.equal(run.stats.usage.inputTokens, 10);
});

test('cursor-read failure releases the lock; item and source getter failures stay isolated/classified', async (t) => {
  const s = makeSource([batch('b1', 'c1', [], true)]);
  const e = makeExtractor(() => result([MEM]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const originalGet = b.store.get.bind(b.store);
  b.store.get = (sql, ...args) => { if (String(sql).includes('FROM engram_sleep_cursors')) throw new Error('injected cursor read failure'); return originalGet(sql, ...args); };
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_RUN_FAILED'));
  b.store.get = originalGet;
  assert.equal(b.sleep.status().lock.held, false);

  const s2 = makeSource([batch('b1', 'c1', [], true)]);
  const badItem = {};
  Object.defineProperty(badItem, 'kind', { enumerable: true, get() { throw new Error('item getter exploded'); } });
  const e2 = makeExtractor(() => result([MEM, badItem, { ...SKILL, evidenceSourceIds: ['sleep-getter-source'] }]));
  const b2 = await boot(t, { source: s2.source, extractor: e2.extractor });
  b2.switches.setEnabled('skill.admission', true); addSleepEvidenceSource(b2, 'sleep-getter-source');
  const out = await b2.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded'); assert.equal(out.items.created, 2); assert.equal(out.items.failed, 1);
  assert.equal((await b2.graph.listNodes({ typeId: 'memory.fact' })).length, 1);
  assert.equal((await b2.graph.listNodes({ typeId: 'skill.entry' })).length, 1);
  assert.equal(b2.store.get('SELECT items_failed FROM engram_sleep_batches WHERE batch_id = ?', 'b1').items_failed, 1);

  const s3 = makeSource([batch('b1', 'c1', [], true)]);
  const e3 = makeExtractor(() => result([MEM]));
  const b3 = await boot(t, { source: s3.source, extractor: e3.extractor });
  const badBatch = {};
  Object.defineProperty(badBatch, 'id', { enumerable: true, get() { throw new Error('batch getter exploded'); } });
  s3.source.listCompleted = async () => [badBatch];
  await assert.rejects(() => b3.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_FAILED'));
  assert.equal(b3.sleep.status().lock.held, false);
});

test('limit counts eligible batches after skipping incomplete and already-processed entries', async (t) => {
  const s = makeSource([{ id: 'inc', completed: false }, batch('b1', 'c1', [], true), batch('b2', 'c2', [], true)]);
  s.source.listCompleted = async ({ after }) => s.batches.filter((b) => after === null || after === undefined || b.cursor > after);
  const e = makeExtractor((req) => result([{ kind: 'memory', data: { text: 'eligible ' + req.batch.id } }]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const first = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(first.cursorAfter, 'c1'); assert.equal(first.batches.length, 1);
  const second = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(second.cursorAfter, 'c2'); assert.equal(second.batches.length, 1);
  assert.equal(e.calls.length, 2);
});
