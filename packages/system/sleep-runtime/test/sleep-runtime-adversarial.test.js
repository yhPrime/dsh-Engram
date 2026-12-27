// plan: K6 sleep-runtime adversarial tests - cursor/limit/completed filtering, extractor await and
// usage/model validation, persistence across reopen, idempotent batch ledger + dedupe, per-item
// savepoint isolation, single-flight lease/takeover/lock-lost, governance audit, index rebuild/failure.
// Read-only against src. No real timers.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
import {
  SleepRuntime, SleepRuntimeError, SLEEP_TRIGGERS, SLEEP_DEFAULTS, SLEEP_SWITCHES,
  SLEEP_RUNTIME_SERVICE, sleepRuntimePlugin,
} from '../src/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sErr = (code) => (error) => error instanceof SleepRuntimeError && error.code === code;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const iso = (ms) => new Date(ms).toISOString();

async function mount(root, config = {}) {
  const kernel = createKernel();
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
    kernel, root,
    store: kernel.ctx.get('sqliteStore'), governance: kernel.ctx.get('governance'),
    switches: kernel.ctx.get('featureSwitches'), graph: kernel.ctx.get('gamGraph'),
    memory: kernel.ctx.get('memoryPack'), experience: kernel.ctx.get('experiencePack'),
    skill: kernel.ctx.get('skillPack'), index: kernel.ctx.get('indexEngine'),
    sleep: kernel.ctx.get(SLEEP_RUNTIME_SERVICE),
  };
}

async function boot(t, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k6-adv-'));
  const state = { env: null };
  t.after(async () => {
    try { await state.env?.kernel.dispose(); } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  state.env = await mount(root, config);
  return state.env;
}

async function withEnv(config, fn) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k6-adv-'));
  const env = await mount(root, config);
  try {
    return await fn(env);
  } finally {
    try { await env.kernel.dispose(); } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

function batch(id, cursor, completed = true) { return { id, cursor, completed }; }
function mem(text, extra = {}) { return { kind: 'memory', data: { text, title: 'Sleep memory ' + text, ...extra } }; }
function exp(text, extra = {}) {
  return { kind: 'experience', data: { text, title: 'Sleep experience ' + text, conditions: ['windows'], ...extra } };
}
const ADV_SKILL_BODY = ['Use when reviewing a sleep-extracted skill candidate before human approval.', '1. Read the candidate checklist and confirm every prerequisite is listed.', '2. Run the verification steps and compare actual output with the expected result.', '3. Record the evidence and send the draft to a human reviewer.', '## 验证', '检查每一步输出与预期一致并保留核对记录；发现差异时停止发布并通知负责人。'].join('\n');
function skill(name = 'Sleep Skill', evidenceSourceIds = undefined) {
  return { kind: 'skill', data: { name, description: 'Skill checklist from sleep for reviewing extracted candidates', whenToUse: 'Use when reviewing a sleep-extracted skill candidate before human approval.', body: ADV_SKILL_BODY, tags: ['sleep'] }, ...(evidenceSourceIds === undefined ? {} : { evidenceSourceIds }) };
}
const ADV_EVIDENCE = { schema: 'engram.skill-execution-evidence.v1', kind: 'execution', outcome: 'succeeded', recordedBy: 'host-tool-observer', occurredAt: '2026-12-27T01:02:03.000Z', sourceRef: 'tool-call:adv-sleep-1', independenceKey: 'session-adv-sleep/tool-1', exitCode: 0, sandboxed: true, excerpt: 'Observed fixture output matched.' };
function addAdvEvidenceSource(b, id) { b.governance.addSource({ id, kind: 'skill.execution', metadata: { ...ADV_EVIDENCE, independenceKey: 'session-adv-sleep/' + id }, uri: 'tool-call:' + id, occurredAt: ADV_EVIDENCE.occurredAt }); return id; }
function result(items, extra = {}) { return { items, ...extra }; }

function makeSource(list, options = {}) {
  const state = { batches: list, calls: [], ignoreAfter: Boolean(options.ignoreAfter) };
  state.source = {
    async listCompleted(request) {
      state.calls.push({ ...request });
      const rest = state.ignoreAfter ? state.batches : state.batches.filter((b) => request.after === null || request.after === undefined || b.cursor > request.after);
      return rest.slice(0, request.limit);
    },
  };
  return state;
}

function makeExtractor(handler) {
  const state = { calls: [], handler };
  state.extractor = { async extract(request) { state.calls.push(request); return state.handler(request, state.calls.length); } };
  return state;
}

test('source receives after=cursorBefore and limit; incomplete/missing/truthy-non-true batches are skipped before validation; only completed===true is extracted', async (t) => {
  const s = makeSource([
    { id: 'no-completed' },
    {},
    { completed: false },
    { id: 'truthy', cursor: 'ct', completed: 'true' },
    { id: 'one', cursor: 'c1', completed: 1 },
    batch('b1', 'c1'),
    batch('b2', 'c2', false),
    batch('b3', 'c3'),
  ]);
  const e = makeExtractor((req) => result([mem('alpha-' + req.batch.id)]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded');
  assert.equal(out.cursorBefore, null);
  assert.equal(out.cursorAfter, 'c3');
  assert.deepEqual(s.calls, [{ after: null, limit: 20 }]);
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b3']);
  assert.deepEqual(e.calls.map((c) => c.cursor), [null, 'c1']);
  assert.equal(out.batches.length, 2);
  assert.equal(out.items.created, 2);
  assert.equal(out.items.duplicates, 0);
  assert.equal(out.items.failed, 0);
  assert.deepEqual(b.store.all('SELECT DISTINCT batch_id FROM engram_sleep_items ORDER BY batch_id').map((r) => r.batch_id), ['b1', 'b3']);
  assert.deepEqual(b.store.all('SELECT batch_id FROM engram_sleep_batches ORDER BY batch_id').map((r) => r.batch_id), ['b1', 'b3']);
  assert.equal(b.sleep.getCursor(), 'c3');
  const next = await b.sleep.run({ trigger: 'manual' });
  assert.equal(next.cursorBefore, 'c3');
  assert.equal(next.cursorAfter, 'c3');
  assert.equal(e.calls.length, 2);
  assert.deepEqual(s.calls[1], { after: 'c3', limit: 20 });
});

test('limit caps the source window: limit=1 processes one batch per run, defaultLimit is passed as limit, invalid limits fail SLEEP_INVALID before side effects', async (t) => {
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2'), batch('b3', 'c3')]);
  const e = makeExtractor((req) => result([mem('limit-' + req.batch.id)]));
  const b = await boot(t, { source: s.source, extractor: e.extractor, defaultLimit: 1 });
  assert.equal(b.sleep.status().defaultLimit, 1);
  assert.equal(b.sleep.status().leaseMs, SLEEP_DEFAULTS.leaseMs);
  const first = await b.sleep.run({ trigger: 'manual' });
  assert.equal(first.cursorAfter, 'c1');
  assert.equal(first.batches.length, 1);
  assert.equal(s.calls[0].limit, 1);
  const second = await b.sleep.run({ trigger: 'manual' });
  assert.equal(second.cursorAfter, 'c2');
  assert.deepEqual(s.calls[1], { after: 'c1', limit: 1 });
  const before = { runs: b.governance.listRuns({}).length, sourceCalls: s.calls.length, extractorCalls: e.calls.length };
  for (const limit of [0, -1, 1.5, '1', null, NaN, Infinity, true, {}, []]) {
    await assert.rejects(() => b.sleep.run({ trigger: 'manual', limit }), sErr('SLEEP_INVALID'), 'limit ' + String(limit));
  }
  assert.equal(b.governance.listRuns({}).length, before.runs);
  assert.equal(s.calls.length, before.sourceCalls);
  assert.equal(e.calls.length, before.extractorCalls);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  const third = await b.sleep.run({ trigger: 'manual', limit: 5 });
  assert.equal(third.cursorAfter, 'c3');
  assert.deepEqual(s.calls[2], { after: 'c2', limit: 5 });
  const fourth = await b.sleep.run({ trigger: 'manual', limit: undefined });
  assert.equal(fourth.batches.length, 0);
  assert.equal(s.calls[3].limit, 1, 'undefined limit falls back to defaultLimit');
});

test('trigger is validated strictly against the five accepted values before any source/governance/lock side effect', async (t) => {
  const s = makeSource([]);
  const e = makeExtractor(() => result([]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  for (const trigger of SLEEP_TRIGGERS) {
    const out = await b.sleep.run({ trigger });
    assert.equal(out.status, 'succeeded');
    assert.equal(out.trigger, trigger);
    assert.equal(b.governance.getRun(out.runId).stats.trigger, trigger);
  }
  assert.deepEqual([...SLEEP_TRIGGERS], ['manual', 'silence', 'session-end', 'scheduled', 'timer']);
  const before = { runs: b.governance.listRuns({}).length, sourceCalls: s.calls.length, extractorCalls: e.calls.length };
  for (const trigger of [undefined, null, '', 'MANUAL', 'timer ', ' manual', 42, {}, []]) {
    await assert.rejects(() => b.sleep.run({ trigger }), sErr('SLEEP_INVALID'), 'trigger ' + String(trigger));
  }
  await assert.rejects(() => b.sleep.run(), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run(null), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run([]), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run('manual'), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run({ trigger: 'manual', bogus: true }), sErr('SLEEP_INVALID'));
  await assert.rejects(() => b.sleep.run({ trigger: 'manual', after: null }), sErr('SLEEP_INVALID'));
  for (const sourceId of ['', '   ', 5, null, {}]) {
    await assert.rejects(() => b.sleep.run({ trigger: 'manual', sourceId }), sErr('SLEEP_INVALID'), 'sourceId ' + String(sourceId));
  }
  assert.equal(b.governance.listRuns({}).length, before.runs);
  assert.equal(s.calls.length, before.sourceCalls);
  assert.equal(e.calls.length, before.extractorCalls);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
});

test('source errors and malformed completed batches fail SLEEP_SOURCE_FAILED: failed audit run, preserved cursor, released lock and retry continuity', async (t) => {
  await withEnv({ source: { listCompleted: async () => ({ not: 'an array' }) }, extractor: makeExtractor(() => result([])).extractor }, async (b) => {
    await assert.rejects(() => b.sleep.run({ trigger: 'manual', sourceId: 'sess-x' }), sErr('SLEEP_SOURCE_FAILED'));
    assert.equal(b.sleep.getCursor('sess-x'), null);
    const failed = b.governance.listRuns({ status: 'failed' });
    assert.equal(failed.length, 1);
    assert.equal(failed[0].kind, 'sleep');
    assert.deepEqual(failed[0].cursorBefore, { sourceId: 'sess-x', cursor: null });
    assert.deepEqual(failed[0].cursorAfter, { sourceId: 'sess-x', cursor: null });
    assert.equal(failed[0].stats.trigger, 'manual');
    assert.equal(failed[0].stats.sourceId, 'sess-x');
    assert.equal(failed[0].error, 'listCompleted must return an array');
    assert.equal(failed[0].stats.batches.length, 0);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    assert.equal(b.sleep.status().lock.held, false);
  });

  await withEnv({ source: { listCompleted() { throw new Error('sync source down'); } }, extractor: makeExtractor(() => result([])).extractor }, async (b) => {
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_FAILED'));
    assert.equal(b.governance.listRuns({ status: 'failed' }).length, 1);
    assert.match(b.governance.listRuns({ status: 'failed' })[0].error, /sync source down/);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    assert.equal(b.sleep.getCursor(), null);
  });

  await withEnv({ source: { listCompleted: async () => { throw new Error('async source down'); } }, extractor: makeExtractor(() => result([])).extractor }, async (b) => {
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_FAILED'));
    assert.equal(b.governance.listRuns({ status: 'failed' }).length, 1);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  });

  for (const malformed of [null, 'batch', 42, { id: '', cursor: 'x', completed: true }, { id: 'id', cursor: '   ', completed: true }, { id: 5, cursor: 'x', completed: true }, { id: 'id', cursor: 5, completed: true }]) {
    await withEnv({ source: { listCompleted: async () => [malformed] }, extractor: makeExtractor(() => result([mem('never')])).extractor }, async (b) => {
      await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_FAILED'), 'malformed batch ' + JSON.stringify(malformed));
      assert.equal(b.sleep.getCursor(), null);
      assert.equal(b.governance.listRuns({ status: 'failed' }).length, 1);
      assert.equal(b.governance.listRuns({ status: 'failed' })[0].stats.trigger, 'manual');
      assert.equal(b.governance.listRuns({ status: 'failed' })[0].stats.sourceId, 'session');
      assert.equal((await b.graph.listNodes({})).length, 0);
      assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    });
  }

  // A malformed batch after a good one keeps the already committed batch and its cursor, then retry resumes at the next batch.
  const s = makeSource([batch('b1', 'c1'), { id: 'bad', cursor: '   ', completed: true }]);
  const e = makeExtractor((req) => result([mem('src-' + req.batch.id)]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_FAILED'));
  assert.equal(b.sleep.getCursor(), 'c1');
  assert.equal((await b.graph.listNodes({})).length, 1);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  const failed = b.governance.listRuns({ status: 'failed' });
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0].cursorAfter, { sourceId: 'session', cursor: 'c1' });
  assert.equal(failed[0].stats.batches.length, 1);
  assert.deepEqual(failed[0].stats.items, { total: 1, created: 1, duplicates: 0, failed: 0 });
  assert.equal(e.calls.length, 1);
  s.batches = [batch('b2', 'c2')];
  e.handler = () => result([mem('src-b2')]);
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.cursorBefore, 'c1');
  assert.equal(out.cursorAfter, 'c2');
  assert.equal(out.items.created, 1);
  assert.deepEqual(s.calls[1], { after: 'c1', limit: 20 });
  assert.equal((await b.graph.listNodes({})).length, 2);
  assert.equal(b.governance.listRuns({ status: 'failed' }).length, 1);
});

test('extractor is awaited per batch in order and receives {batch, cursor before the batch, sourceId}', async (t) => {
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2')]);
  const observed = [];
  let releaseFirst;
  const gate = new Promise((resolve) => { releaseFirst = resolve; });
  let firstCall = true;
  const extractor = {
    async extract(req) {
      observed.push({ batchId: req.batch.id, batchCursor: req.batch.cursor, cursor: req.cursor, sourceId: req.sourceId });
      if (firstCall) { firstCall = false; await gate; }
      await Promise.resolve();
      return result([mem('async-' + req.batch.id)]);
    },
  };
  const b = await boot(t, { source: s.source, extractor });
  const pending = b.sleep.run({ trigger: 'scheduled', sourceId: 'sess-await' });
  await tick();
  assert.equal(observed.length, 1, 'second extractor call must wait for the first to resolve');
  assert.equal(b.sleep.status().lock.held, true);
  releaseFirst();
  const out = await pending;
  assert.deepEqual(observed, [
    { batchId: 'b1', batchCursor: 'c1', cursor: null, sourceId: 'sess-await' },
    { batchId: 'b2', batchCursor: 'c2', cursor: 'c1', sourceId: 'sess-await' },
  ]);
  assert.equal(out.cursorAfter, 'c2');
  assert.equal(out.items.created, 2);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
});

test('invalid extractor results/model/usage raise SLEEP_EXTRACTOR_INVALID without cursor, node, ledger or lock residue; unknown usage fields are ignored and each usage field is read once', async () => {
  const invalidResults = [
    ['null result', () => null],
    ['array result', () => []],
    ['non-plain result', () => new (class Result { constructor() { this.items = []; } })()],
    ['items null', () => ({ items: null })],
    ['items string', () => ({ items: 'nope' })],
    ['items object', () => ({ items: {} })],
    ['usage array', () => ({ items: [], usage: [] })],
    ['usage null', () => ({ items: [], usage: null })],
    ['usage string', () => ({ items: [], usage: '1' })],
    ['usage negative inputTokens', () => ({ items: [], usage: { inputTokens: -1 } })],
    ['usage NaN cost', () => ({ items: [], usage: { cost: NaN } })],
    ['usage Infinity totalTokens', () => ({ items: [], usage: { totalTokens: Infinity } })],
    ['usage string outputTokens', () => ({ items: [], usage: { outputTokens: '5' } })],
    ['model number', () => ({ items: [], model: 42 })],
    ['model empty', () => ({ items: [], model: '' })],
    ['model whitespace', () => ({ items: [], model: '   ' })],
    ['model null', () => ({ items: [], model: null })],
  ];
  for (const [label, handler] of invalidResults) {
    await withEnv({ source: makeSource([batch('b1', 'c1')]).source, extractor: makeExtractor(handler).extractor }, async (b) => {
      await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_INVALID'), label);
      assert.equal(b.sleep.getCursor(), null, label + ': cursor');
      assert.equal((await b.graph.listNodes({})).length, 0, label + ': node');
      assert.equal(b.store.all('SELECT * FROM engram_sleep_items').length, 0, label + ': items');
      assert.equal(b.store.all('SELECT * FROM engram_sleep_batches').length, 0, label + ': batches');
      assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 0, label + ': dedupe');
      const failed = b.governance.listRuns({ status: 'failed' });
      assert.equal(failed.length, 1, label + ': failed run');
      assert.equal(failed[0].stats.trigger, 'manual', label + ': failed stats trigger');
      assert.equal(failed[0].stats.sourceId, 'session', label + ': failed stats sourceId');
      assert.ok(typeof failed[0].error === 'string' && failed[0].error.length > 0, label + ': failed error');
      assert.equal(failed[0].stats.items.total, 0, label + ': no item counted');
      assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0, label + ': lock released');
    });
  }

  await withEnv({ source: makeSource([batch('b1', 'c1')]).source, extractor: makeExtractor(() => ({ items: [mem('usage-ok')], usage: { inputTokens: 4, bogus: 99 } })).extractor }, async (b) => {
    const out = await b.sleep.run({ trigger: 'manual' });
    assert.deepEqual(out.usage, { inputTokens: 4 });
    assert.deepEqual(b.governance.getRun(out.runId).stats.usage, { inputTokens: 4 });
  });

  let usageReads = 0;
  await withEnv({ source: makeSource([batch('b1', 'c1')]).source, extractor: makeExtractor(() => ({
    items: [mem('usage-getter')],
    usage: { get inputTokens() { usageReads += 1; return usageReads === 1 ? 5 : -1; } },
  })).extractor }, async (b) => {
    const out = await b.sleep.run({ trigger: 'manual' });
    assert.deepEqual(out.usage, { inputTokens: 5 }, 'usage getter is snapshotted on first read');
    assert.equal(usageReads, 1);
  });
});

test('extractor throw/reject stops the run at the last committed batch, audits failed stats, releases the lock and retry resumes at the failed batch', async (t) => {
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2'), batch('b3', 'c3')]);
  let failB2 = true;
  const e = makeExtractor((req) => {
    if (req.batch.id === 'b2' && failB2) throw new Error('model unavailable');
    return result([mem('extract-' + req.batch.id)], { model: 'model-' + req.batch.id, usage: { inputTokens: 2 } });
  });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_FAILED'));
  assert.equal(b.sleep.getCursor(), 'c1');
  assert.equal((await b.graph.listNodes({})).length, 1);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  assert.deepEqual(b.store.all('SELECT batch_id FROM engram_sleep_batches ORDER BY batch_id').map((r) => r.batch_id), ['b1']);
  const failed = b.governance.listRuns({ status: 'failed' });
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0].cursorAfter, { sourceId: 'session', cursor: 'c1' });
  assert.equal(failed[0].stats.trigger, 'manual');
  assert.equal(failed[0].stats.sourceId, 'session');
  assert.equal(failed[0].stats.batches.length, 1);
  assert.deepEqual(failed[0].stats.items, { total: 1, created: 1, duplicates: 0, failed: 0 });
  assert.deepEqual(failed[0].stats.models, ['model-b1']);
  assert.deepEqual(failed[0].stats.usage, { inputTokens: 2 });
  assert.match(failed[0].error, /model unavailable/);
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b2']);
  failB2 = false;
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.cursorBefore, 'c1');
  assert.equal(out.cursorAfter, 'c3');
  assert.equal(out.items.created, 2);
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b2', 'b2', 'b3']);
  assert.equal((await b.graph.listNodes({})).length, 3);
  assert.equal(b.governance.listRuns({ status: 'failed' }).length, 1);
  assert.equal(b.governance.listRuns({ status: 'succeeded' }).length, 1);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);

  await withEnv({ source: makeSource([batch('b1', 'c1')]).source, extractor: { extract() { throw new Error('sync extractor boom'); } } }, async (syncEnv) => {
    await assert.rejects(() => syncEnv.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_FAILED'));
    assert.equal(syncEnv.sleep.getCursor(), null);
    assert.match(syncEnv.governance.listRuns({ status: 'failed' })[0].error, /sync extractor boom/);
    assert.equal(syncEnv.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  });
});

test('cursor, batch ledger and dedupe ledger survive kernel dispose and reopen on the same data root', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-k6-adv-reopen-'));
  const state = { env: null };
  t.after(async () => {
    try { await state.env?.kernel.dispose(); } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  state.env = await mount(root, { source: makeSource([batch('b1', 'c1')]).source, extractor: makeExtractor(() => result([mem('persisted')])).extractor });
  const first = await state.env.sleep.run({ trigger: 'manual' });
  assert.equal(first.cursorAfter, 'c1');
  assert.equal(first.items.created, 1);
  assert.equal(state.env.sleep.getCursor(), 'c1');
  await state.env.kernel.dispose();
  state.env = null;
  const s2 = makeSource([batch('b2', 'c2')]);
  const e2 = makeExtractor(() => result([mem('persisted')]));
  state.env = await mount(root, { source: s2.source, extractor: e2.extractor });
  assert.equal(state.env.sleep.getCursor(), 'c1');
  assert.equal(state.env.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  const second = await state.env.sleep.run({ trigger: 'manual' });
  assert.equal(second.cursorBefore, 'c1');
  assert.equal(second.cursorAfter, 'c2');
  assert.deepEqual(s2.calls[0], { after: 'c1', limit: 20 });
  assert.equal(second.items.created, 0);
  assert.equal(second.items.duplicates, 1, 'dedupe ledger persisted across reopen');
  assert.equal((await state.env.graph.listNodes({})).length, 1);
  assert.equal(state.env.sleep.getCursor(), 'c2');
});

test('cursors and batch ledgers are namespaced per sourceId; getCursor validates and requires the switch; status stays readable when disabled', async (t) => {
  const s = makeSource([batch('b1', 'c1')], { ignoreAfter: true });
  const e = makeExtractor((req) => result([mem('item-' + req.sourceId)]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  assert.equal(b.sleep.getCursor(), null);
  assert.equal(b.sleep.getCursor('session'), null);
  assert.equal(b.sleep.getCursor('alpha'), null);
  for (const sourceId of ['', '   ', 5, null, {}]) assert.throws(() => b.sleep.getCursor(sourceId), sErr('SLEEP_INVALID'));
  const alpha = await b.sleep.run({ trigger: 'manual', sourceId: 'alpha' });
  assert.equal(alpha.sourceId, 'alpha');
  assert.equal(alpha.cursorAfter, 'c1');
  assert.equal(b.sleep.getCursor('alpha'), 'c1');
  assert.equal(b.sleep.getCursor('beta'), null);
  assert.equal(b.sleep.getCursor(), null);
  const beta = await b.sleep.run({ trigger: 'manual', sourceId: 'beta' });
  assert.equal(beta.cursorBefore, null);
  assert.equal(beta.cursorAfter, 'c1');
  assert.deepEqual(e.calls.map((c) => c.sourceId), ['alpha', 'beta']);
  assert.equal(beta.items.created, 1);
  assert.equal((await b.graph.listNodes({})).length, 2);
  const ledgers = b.store.all('SELECT source_id, batch_id FROM engram_sleep_batches ORDER BY source_id, batch_id');
  assert.deepEqual(ledgers.map((r) => r.source_id + ':' + r.batch_id), ['alpha:b1', 'beta:b1']);
  const again = await b.sleep.run({ trigger: 'manual', sourceId: 'alpha' });
  assert.equal(again.batches.length, 0);
  assert.equal(e.calls.length, 2);
  b.switches.setEnabled('sleep.runtime', false);
  assert.equal(b.sleep.status().enabled, false);
  assert.equal(b.sleep.status().sourceConfigured, true);
  assert.equal(b.sleep.status().extractorConfigured, true);
  assert.throws(() => b.sleep.getCursor('alpha'), sErr('SLEEP_FEATURE_DISABLED'));
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_FEATURE_DISABLED'));
  assert.equal(s.calls.length, 3);
  assert.equal(b.governance.listRuns({}).length, 3);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  b.switches.setEnabled('sleep.runtime', true);
  assert.equal(b.sleep.getCursor('alpha'), 'c1');
  const gamma = await b.sleep.run({ trigger: 'timer', sourceId: 'gamma' });
  assert.equal(gamma.cursorAfter, 'c1');
  assert.equal(gamma.items.created, 1);
});

test('missing or malformed source/extractor show in status and fail run explicitly without a governance run or lock; constructor and plugin options are validated', async (t) => {
  const none = await boot(t);
  assert.deepEqual({ ...none.sleep.status() }, {
    enabled: true, sourceConfigured: false, extractorConfigured: false, leaseMs: 1800000, defaultLimit: 20,
    triggers: SLEEP_TRIGGERS, lock: { held: false },
  });
  assert.ok(Object.isFrozen(SLEEP_DEFAULTS));
  assert.deepEqual({ ...SLEEP_DEFAULTS }, { defaultLimit: 20, maxLimit: 100, leaseMs: 1800000, admissionMaxPerRun: 1, admissionMaxPendingDrafts: 20 });
  assert.deepEqual({ ...SLEEP_SWITCHES[0] }, {
    id: 'sleep.runtime', title: '睡眠整理', owner: 'sleep-runtime', group: '知识处理/睡眠整理', default: true,
    effect: { frontend: 'controls.sleep.runtime', backend: 'sleep-runtime.enabled' },
  });
  await assert.rejects(() => none.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_UNAVAILABLE'));
  assert.equal(none.governance.listRuns({}).length, 0);
  assert.equal(none.store.all('SELECT * FROM engram_sleep_locks').length, 0);

  const srcOnly = makeSource([batch('b1', 'c1')]);
  await withEnv({ source: srcOnly.source }, async (b) => {
    assert.equal(b.sleep.status().sourceConfigured, true);
    assert.equal(b.sleep.status().extractorConfigured, false);
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_UNAVAILABLE'));
    assert.equal(b.governance.listRuns({}).length, 0);
    assert.equal(srcOnly.calls.length, 0);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  });

  await withEnv({ extractor: makeExtractor(() => result([])).extractor }, async (b) => {
    assert.equal(b.sleep.status().sourceConfigured, false);
    assert.equal(b.sleep.status().extractorConfigured, true);
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_UNAVAILABLE'));
    assert.equal(b.governance.listRuns({}).length, 0);
  });

  await withEnv({ source: { listCompleted: 42 }, extractor: makeExtractor(() => result([])).extractor }, async (b) => {
    assert.equal(b.sleep.status().sourceConfigured, false);
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_UNAVAILABLE'));
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  });

  await withEnv({ source: makeSource([batch('b1', 'c1')]).source, extractor: { extract: 42 } }, async (b) => {
    assert.equal(b.sleep.status().extractorConfigured, false);
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_UNAVAILABLE'));
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  });

  const baseDeps = {
    store: none.store, governance: none.governance, switches: none.switches,
    memoryPack: none.memory, experiencePack: none.experience, skillPack: none.skill,
  };
  const badOptions = [
    ['store missing', { store: undefined }], ['store plain', { store: {} }],
    ['governance missing', { governance: undefined }], ['switches missing', { switches: undefined }],
    ['memoryPack missing', { memoryPack: undefined }], ['experiencePack missing', { experiencePack: undefined }],
    ['skillPack missing', { skillPack: undefined }], ['indexEngine without rebuild', { indexEngine: {} }],
    ['now not a function', { now: 5 }], ['leaseMs 0', { leaseMs: 0 }], ['leaseMs negative', { leaseMs: -1 }],
    ['leaseMs float', { leaseMs: 1.5 }], ['leaseMs string', { leaseMs: '100' }],
    ['defaultLimit 0', { defaultLimit: 0 }], ['defaultLimit above max', { defaultLimit: 101 }],
    ['defaultLimit float', { defaultLimit: 1.5 }], ['defaultLimit string', { defaultLimit: '20' }],
    ['admissionMaxPerRun 0', { admissionMaxPerRun: 0 }], ['admissionMaxPerRun negative', { admissionMaxPerRun: -1 }],
    ['admissionMaxPerRun float', { admissionMaxPerRun: 1.5 }], ['admissionMaxPerRun string', { admissionMaxPerRun: '1' }],
    ['admissionMaxPendingDrafts 0', { admissionMaxPendingDrafts: 0 }], ['admissionMaxPendingDrafts negative', { admissionMaxPendingDrafts: -1 }],
    ['admissionMaxPendingDrafts float', { admissionMaxPendingDrafts: 2.5 }], ['admissionMaxPendingDrafts string', { admissionMaxPendingDrafts: '20' }],
  ];
  for (const [label, override] of badOptions) {
    assert.throws(() => new SleepRuntime({ ...baseDeps, ...override }), sErr('SLEEP_INVALID'), label);
  }
  const minimal = new SleepRuntime({ ...baseDeps });
  assert.deepEqual({ ...minimal.status() }, {
    enabled: true, sourceConfigured: false, extractorConfigured: false, leaseMs: 1800000, defaultLimit: 20,
    triggers: SLEEP_TRIGGERS, lock: { held: false },
  });
  assert.doesNotThrow(() => new SleepRuntime({ ...baseDeps, admissionMaxPerRun: 3, admissionMaxPendingDrafts: 7 }));
  const configured = new SleepRuntime({ ...baseDeps, indexEngine: null, leaseMs: 500, defaultLimit: 3 });
  assert.equal(configured.status().leaseMs, 500);
  assert.equal(configured.status().defaultLimit, 3);
  await assert.rejects(() => configured.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_UNAVAILABLE'));
  const fakeCtx = { featureSwitches: { register() {} }, provide() {} };
  assert.throws(() => sleepRuntimePlugin.apply(fakeCtx, null), sErr('SLEEP_INVALID'));
  assert.throws(() => sleepRuntimePlugin.apply(fakeCtx, []), sErr('SLEEP_INVALID'));
});

test('default dedupe key is canonical: object key order is ignored, kind and array order distinguish items, and re-extracted data is duplicate across batches', async (t) => {
  const canonical = { text: 'canonical alpha', title: 'Canonical', theme: 'sleep' };
  const reordered = { theme: 'sleep', text: 'canonical alpha', title: 'Canonical' };
  const taggedA = { text: 'tagged', tags: ['one', 'two'] };
  const taggedB = { text: 'tagged', tags: ['two', 'one'] };
  const shared = { text: 'same data two kinds', title: 'Shared' };
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2')]);
  const e = makeExtractor((req) => req.batch.id === 'b1'
    ? result([
      { kind: 'memory', data: canonical }, { kind: 'memory', data: reordered },
      { kind: 'memory', data: taggedA }, { kind: 'memory', data: taggedB },
      { kind: 'memory', data: shared }, { kind: 'experience', data: shared },
    ])
    : result([{ kind: 'memory', data: { ...canonical } }]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.total, 7);
  assert.equal(out.items.created, 5);
  assert.equal(out.items.duplicates, 2);
  assert.equal(out.items.failed, 0);
  const nodes = await b.graph.listNodes({});
  assert.equal(nodes.length, 5);
  assert.equal(nodes.filter((n) => n.typeId === 'memory.fact').length, 4);
  assert.equal(nodes.filter((n) => n.typeId === 'experience.lesson').length, 1);
  const rows = b.store.all('SELECT batch_id, item_index, status, node_id, dedupe_key FROM engram_sleep_items ORDER BY batch_id, item_index');
  assert.deepEqual(rows.map((r) => r.status), ['created', 'duplicate', 'created', 'created', 'created', 'created', 'duplicate']);
  assert.equal(rows[1].node_id, rows[0].node_id, 'reordered keys map to the same node');
  assert.notEqual(rows[3].node_id, rows[2].node_id, 'array order is part of the canonical data');
  assert.notEqual(rows[5].node_id, rows[4].node_id, 'kind is part of the default key');
  assert.equal(rows[6].node_id, rows[0].node_id, 'same data in a later batch is duplicate');
  for (const row of rows) assert.match(row.dedupe_key, /^[0-9a-f]{64}$/);
  assert.equal(new Set(rows.map((r) => r.dedupe_key)).size, 5);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 5);
});

test('explicit dedupeKey wins over data and kind: same key is duplicate pointing at the original node; a failed item does not reserve its key', async (t) => {
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2'), batch('b3', 'c3'), batch('b4', 'c4')]);
  const e = makeExtractor((req) => {
    if (req.batch.id === 'b1') return result([
      { kind: 'memory', data: { text: 'first under K' }, dedupeKey: 'K' },
      { kind: 'memory', data: { text: 'second under K' }, dedupeKey: 'K' },
    ]);
    if (req.batch.id === 'b2') return result([
      { kind: 'experience', data: { text: 'experience with K' }, dedupeKey: 'K' },
      { kind: 'memory', data: { text: 'another memory with K' }, dedupeKey: 'K' },
    ]);
    if (req.batch.id === 'b3') return result([
      { kind: 'bogus', data: {}, dedupeKey: 'KR' },
      { kind: 'memory', data: { text: 'valid after failure under KR' }, dedupeKey: 'KR' },
    ]);
    return result([{ kind: 'memory', data: { text: 'later with KR' }, dedupeKey: 'KR' }]);
  });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.items.total, 7);
  assert.equal(out.items.created, 2);
  assert.equal(out.items.duplicates, 4);
  assert.equal(out.items.failed, 1);
  const nodes = await b.graph.listNodes({});
  assert.equal(nodes.length, 2);
  assert.equal(nodes.filter((n) => n.typeId === 'memory.fact').length, 2);
  assert.equal(nodes.some((n) => n.typeId === 'experience.lesson'), false, 'a duplicate experience with a used key creates no node');
  const rows = b.store.all('SELECT batch_id, item_index, kind, status, node_id, dedupe_key FROM engram_sleep_items ORDER BY batch_id, item_index');
  const firstId = rows[0].node_id;
  assert.deepEqual(rows.map((r) => r.status), ['created', 'duplicate', 'duplicate', 'duplicate', 'failed', 'created', 'duplicate']);
  assert.equal(rows[0].dedupe_key, 'K');
  for (const index of [1, 2, 3]) assert.equal(rows[index].node_id, firstId, 'duplicate node_id points at the original');
  assert.equal(rows[2].kind, 'experience');
  assert.equal(rows[3].kind, 'memory');
  assert.equal(rows[4].dedupe_key, 'KR');
  assert.equal(rows[4].node_id, null);
  const krNode = rows[5].node_id;
  assert.equal(rows[6].node_id, krNode);
  assert.notEqual(krNode, firstId);
  assert.equal(b.store.get('SELECT node_id FROM engram_sleep_dedupe WHERE dedupe_key = ?', 'K').node_id, firstId);
  assert.equal(b.store.get('SELECT node_id FROM engram_sleep_dedupe WHERE dedupe_key = ?', 'KR').node_id, krNode);
  const batchRows = b.store.all('SELECT batch_id, items_total, items_created, items_duplicate, items_failed FROM engram_sleep_batches ORDER BY batch_id');
  assert.deepEqual(batchRows.map((r) => [r.batch_id, r.items_total, r.items_created, r.items_duplicate, r.items_failed]), [
    ['b1', 2, 1, 1, 0], ['b2', 2, 0, 2, 0], ['b3', 2, 1, 0, 1], ['b4', 1, 0, 1, 0],
  ]);
  assert.equal(b.sleep.getCursor(), 'c4');
});

test('per-item failures are isolated with failed ledger rows while siblings, cursor and batch ledger succeed (known design: a failed item still advances the cursor)', async (t) => {
  const circular = { text: 'circular' };
  circular.self = circular;
  const badItems = [
    null, 42, 'not an item', [], {}, { kind: 'bogus', data: {} },
    { kind: 'memory' }, { kind: 'memory', data: 'nope' }, { kind: 'memory', data: {} },
    { kind: 'memory', data: { text: 'key empty' }, dedupeKey: '' },
    { kind: 'memory', data: { text: 'key number' }, dedupeKey: 5 },
    { kind: 'memory', data: { text: 'key null' }, dedupeKey: null },
    { kind: 'memory', data: circular },
    { kind: 'memory', data: { text: 'unknown field', bogus: 1 } },
    { kind: 'experience', data: {} },
    { kind: 'skill', data: {} },
  ];
  const items = [mem('before'), ...badItems, mem('after')];
  const s = makeSource([batch('b1', 'c1')]);
  const e = makeExtractor(() => result(items));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded');
  assert.equal(out.items.total, items.length);
  assert.equal(out.items.created, 2);
  assert.equal(out.items.failed, badItems.length - 1);
  assert.equal(out.items.duplicates, 0);
  assert.equal(out.admission.admitted, 0); assert.equal(out.admission.disabled, 1);
  assert.equal(out.cursorAfter, 'c1');
  assert.equal(b.sleep.getCursor(), 'c1');
  const nodes = await b.graph.listNodes({});
  assert.deepEqual(nodes.map((n) => n.data.text).sort(), ['after', 'before']);
  const rows = b.store.all('SELECT item_index, kind, status, node_id, error_code, error_message FROM engram_sleep_items ORDER BY item_index');
  assert.equal(rows.length, items.length);
  assert.equal(rows[0].status, 'created');
  assert.equal(rows[rows.length - 1].status, 'created');
  for (let i = 1; i < rows.length - 2; i += 1) {
    assert.equal(rows[i].status, 'failed', 'item ' + i);
    assert.equal(rows[i].node_id, null, 'item ' + i);
    assert.ok(typeof rows[i].error_code === 'string' && rows[i].error_code.length > 0, 'item ' + i + ' error_code');
    assert.ok(typeof rows[i].error_message === 'string' && rows[i].error_message.length > 0, 'item ' + i + ' error_message');
  }
  // M7.2b1: the structurally invalid skill item no longer hits draft(); admission is off by default, so it is a disabled report, not a failed item.
  const admissionRow = rows[rows.length - 2];
  assert.equal(admissionRow.kind, 'skill'); assert.equal(admissionRow.status, 'admission:disabled'); assert.equal(admissionRow.node_id, null);
  assert.equal(admissionRow.error_code, 'SKILL_ADMISSION_DISABLED');
  const admissionMessage = JSON.parse(admissionRow.error_message);
  assert.deepEqual(admissionMessage.reasons, ['skill.admission-disabled']); assert.equal(admissionMessage.policyVersion, 'skill-admission-v1'); assert.equal(admissionMessage.policies.evidence, 'skill-execution-evidence-v1');
  const report = b.store.all('SELECT decision, reasons_json, policy_version, policies_json, existing_id FROM engram_sleep_admission_reports');
  assert.equal(report.length, 1); assert.equal(report[0].decision, 'disabled'); assert.deepEqual(JSON.parse(report[0].reasons_json), ['skill.admission-disabled']); assert.equal(report[0].policy_version, 'skill-admission-v1'); assert.equal(report[0].existing_id, null);
  const batchRow = b.store.get('SELECT items_total, items_created, items_duplicate, items_failed FROM engram_sleep_batches WHERE batch_id = ?', 'b1');
  assert.deepEqual({ ...batchRow }, { items_total: items.length, items_created: 2, items_duplicate: 0, items_failed: badItems.length - 1 });
  assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 2);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  const next = await b.sleep.run({ trigger: 'manual' });
  assert.equal(next.cursorBefore, 'c1');
  assert.equal(next.batches.length, 0, 'the failed batch is not retried');
});

test('runtime only calls memoryPack.capture / experiencePack.capture / skillPack.admitCandidate; only an admitted skill becomes a draft and never active', async (t) => {
  const b = await boot(t, { source: makeSource([batch('b1', 'c1')]).source, extractor: makeExtractor(() => result([])).extractor });
  b.switches.setEnabled('skill.admission', true);
  const sourceId = addAdvEvidenceSource(b, 'adv-surface-source');
  const calls = [];
  const wrappedMemory = { capture(data) { calls.push(['memory.capture', data]); return b.memory.capture(data); } };
  const wrappedExperience = { capture(data) { calls.push(['experience.capture', data]); return b.experience.capture(data); } };
  const wrappedSkill = {
    list(options) { calls.push(['skill.list', options]); return b.skill.list(options); },
    admitCandidate(data, context) { calls.push(['skill.admitCandidate', data, context]); return b.skill.admitCandidate(data, context); },
    draft() { calls.push(['skill.draft']); throw new Error('skillPack.draft must not be called by sleep runtime'); },
    activate() { calls.push(['skill.activate']); throw new Error('skillPack.activate must not be called by sleep runtime'); },
  };
  const memoryItem = mem('surface-memory');
  const experienceItem = exp('surface-experience');
  const skillItem = skill('Surface Skill', [sourceId]);
  const source = makeSource([batch('b1', 'c1')]);
  const extractor = makeExtractor(() => result([memoryItem, experienceItem, skillItem]));
  const rt = new SleepRuntime({
    store: b.store, governance: b.governance, switches: b.switches,
    memoryPack: wrappedMemory, experiencePack: wrappedExperience, skillPack: wrappedSkill,
    source: source.source, extractor: extractor.extractor,
  });
  const out = await rt.run({ trigger: 'manual' });
  assert.equal(out.items.created, 3); assert.equal(out.admission.admitted, 1);
  assert.deepEqual(calls.map((c) => c[0]), ['memory.capture', 'experience.capture', 'skill.list', 'skill.admitCandidate']);
  assert.deepEqual(calls[0][1], memoryItem.data);
  assert.deepEqual(calls[1][1], experienceItem.data);
  assert.deepEqual(calls[3][1], { ...skillItem.data, evidenceSourceIds: [sourceId] }, 'only content fields and source ids reach admission');
  assert.equal(calls[3][2].actor, 'sleep-runtime'); assert.equal(calls[3][2].reason, 'sleep:session/b1#2');
  assert.deepEqual(calls[3][2].provenance, { sourceId: 'session', batchId: 'b1', itemIndex: 2 });
  assert.equal(calls.some((c) => c[0] === 'skill.draft' || c[0] === 'skill.activate'), false, 'draft and activate are never called');
  const nodes = await b.graph.listNodes({});
  assert.equal(nodes.length, 3);
  const byType = new Map(nodes.map((n) => [n.typeId, n.state]));
  assert.equal(byType.get('memory.fact'), 'candidate');
  assert.equal(byType.get('experience.lesson'), 'candidate');
  assert.equal(byType.get('skill.entry'), 'draft');
  for (const node of nodes) assert.ok(['candidate', 'draft'].includes(node.state), 'unexpected state ' + node.state);
  assert.equal(b.governance.listEvidence({ nodeId: nodes.find((n) => n.typeId === 'skill.entry').id }).length, 1);
});

test('a per-item failure after partial writes is rolled back alone by its savepoint: no node or dedupe row leaks, siblings and cursor commit', async (t) => {
  const s = makeSource([batch('b1', 'c1')]);
  const e = makeExtractor(() => result([mem('before'), mem('explode'), mem('after')]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  let captureCalls = 0;
  const wrappedMemory = {
    capture(data) {
      captureCalls += 1;
      const node = b.memory.capture(data);
      if (data.text === 'explode') throw new Error('capture exploded after write');
      return node;
    },
  };
  const rt = new SleepRuntime({
    store: b.store, governance: b.governance, switches: b.switches,
    memoryPack: wrappedMemory, experiencePack: b.experience, skillPack: b.skill,
    source: s.source, extractor: e.extractor,
  });
  const out = await rt.run({ trigger: 'manual' });
  assert.deepEqual(out.items, { total: 3, created: 2, duplicates: 0, failed: 1 });
  assert.equal(out.cursorAfter, 'c1');
  const nodes = await b.graph.listNodes({});
  assert.deepEqual(nodes.map((n) => n.data.text).sort(), ['after', 'before']);
  const rows = b.store.all('SELECT item_index, status, error_code, error_message FROM engram_sleep_items ORDER BY item_index');
  assert.deepEqual(rows.map((r) => r.status), ['created', 'failed', 'created']);
  assert.equal(rows[1].error_code, 'SLEEP_ITEM_FAILED');
  assert.match(rows[1].error_message, /capture exploded after write/);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 2);
  assert.equal(b.store.get('SELECT items_failed FROM engram_sleep_batches WHERE batch_id = ?', 'b1').items_failed, 1);
  assert.equal(captureCalls, 3);
  assert.equal(b.sleep.getCursor(), 'c1');
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
});

test('a failure while writing the batch ledger rolls back the whole batch atomically (nodes, dedupe, items, ledger, cursor); the batch is retried from the previous cursor', async (t) => {
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2')]);
  const e = makeExtractor((req) => result([mem('batch-' + req.batch.id)]));
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  b.store.exec("CREATE TRIGGER k6_fail_batch BEFORE INSERT ON engram_sleep_batches WHEN NEW.batch_id = 'b2' BEGIN SELECT RAISE(ABORT, 'injected batch ledger failure'); END");
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_RUN_FAILED' && /injected batch ledger failure/.test(error.message));
  assert.equal(b.sleep.getCursor(), 'c1');
  assert.deepEqual(b.store.all('SELECT batch_id FROM engram_sleep_batches ORDER BY batch_id').map((r) => r.batch_id), ['b1']);
  assert.deepEqual(b.store.all('SELECT batch_id, item_index, status FROM engram_sleep_items ORDER BY batch_id, item_index').map((r) => r.batch_id + ':' + r.item_index + ':' + r.status), ['b1:0:created']);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 1);
  assert.deepEqual((await b.graph.listNodes({})).map((n) => n.data.text), ['batch-b1']);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  const failed = b.governance.listRuns({ status: 'failed' });
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0].cursorAfter, { sourceId: 'session', cursor: 'c1' });
  assert.equal(failed[0].stats.batches.length, 1);
  assert.equal(failed[0].stats.trigger, 'manual');
  assert.equal(failed[0].stats.sourceId, 'session');
  assert.match(failed[0].error, /injected batch ledger failure/);
  b.store.exec('DROP TRIGGER k6_fail_batch');
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.cursorBefore, 'c1');
  assert.equal(out.cursorAfter, 'c2');
  assert.equal(out.items.created, 1);
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b2', 'b2']);
  assert.equal((await b.graph.listNodes({})).length, 2);
  assert.deepEqual(b.store.all('SELECT batch_id FROM engram_sleep_batches ORDER BY batch_id').map((r) => r.batch_id), ['b1', 'b2']);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
});

test('a concurrent run is rejected SLEEP_BUSY before any governance run/source/extractor call, leaves the holder lock untouched, and the runtime works after release', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const s = makeSource([batch('b1', 'c1')]);
  const e = makeExtractor(async () => { await gate; return result([mem('busy-first')]); });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  const firstRun = b.sleep.run({ trigger: 'manual' });
  await tick();
  assert.equal(b.sleep.status().lock.held, true);
  const lockBefore = b.store.get("SELECT owner, acquired_at, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'");
  assert.equal(b.governance.listRuns({}).length, 1);
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_BUSY' && error.details && error.details.expiresAt === lockBefore.expires_at);
  assert.deepEqual(b.store.get("SELECT owner, acquired_at, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'"), lockBefore);
  assert.equal(b.governance.listRuns({}).length, 1);
  assert.equal(s.calls.length, 1);
  assert.equal(e.calls.length, 1);
  release();
  const out = await firstRun;
  assert.equal(out.status, 'succeeded');
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  assert.equal(b.sleep.status().lock.held, false);
  s.batches.push(batch('b2', 'c2'));
  e.handler = () => result([mem('after-release')]);
  const next = await b.sleep.run({ trigger: 'manual' });
  assert.equal(next.status, 'succeeded');
  assert.equal(next.cursorAfter, 'c2');
  assert.equal(next.items.created, 1);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);

  // busy while the first run is still awaiting the source
  let releaseSource;
  const sourceGate = new Promise((resolve) => { releaseSource = resolve; });
  let sourceCalls = 0;
  const slowSource = { async listCompleted() { sourceCalls += 1; await sourceGate; return []; } };
  await withEnv({ source: slowSource, extractor: makeExtractor(() => result([])).extractor }, async (b2) => {
    const pending = b2.sleep.run({ trigger: 'manual' });
    await tick();
    assert.equal(b2.sleep.status().lock.held, true);
    await assert.rejects(() => b2.sleep.run({ trigger: 'manual' }), sErr('SLEEP_BUSY'));
    assert.equal(sourceCalls, 1);
    assert.equal(b2.governance.listRuns({}).length, 1);
    releaseSource();
    const done = await pending;
    assert.equal(done.status, 'succeeded');
    assert.equal(b2.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  });
});

test('lock lease: expires_at = now + leaseMs, a lock at exactly expires_at is takeover-able, 1 ms before it is SLEEP_BUSY, and status reports an expired lock as not held', async (t) => {
  const T = Date.parse('2027-05-01T00:00:00.000Z');
  let clock = T;
  let seen = null;
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2')]);
  let b;
  const e = makeExtractor((req) => {
    seen = b.store.get("SELECT owner, acquired_at, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'");
    return result([mem('lease-' + req.batch.id)]);
  });
  b = await boot(t, { source: s.source, extractor: e.extractor, now: () => clock, leaseMs: 500 });
  assert.equal(b.sleep.status().leaseMs, 500);
  assert.equal(b.sleep.status().defaultLimit, 20);
  assert.deepEqual([...b.sleep.status().triggers], SLEEP_TRIGGERS);
  b.store.run("INSERT INTO engram_sleep_locks(lock_name, owner, acquired_at, expires_at) VALUES ('sleep', 'old-owner', ?, ?)", iso(T - 1000), iso(T));
  assert.deepEqual({ ...b.sleep.status().lock }, { held: false, expiresAt: iso(T) });
  const out = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(out.status, 'succeeded');
  assert.equal(seen.owner, out.runId);
  assert.equal(seen.acquired_at, iso(T));
  assert.equal(seen.expires_at, iso(T + 500));
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  assert.deepEqual({ ...b.sleep.status().lock }, { held: false });

  b.store.run("INSERT INTO engram_sleep_locks(lock_name, owner, acquired_at, expires_at) VALUES ('sleep', 'other-owner', ?, ?)", iso(T), iso(T + 1));
  assert.equal(b.sleep.status().lock.held, true);
  await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_BUSY' && error.details.expiresAt === iso(T + 1));
  assert.deepEqual({ ...b.store.get("SELECT owner, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'") }, { owner: 'other-owner', expires_at: iso(T + 1) });
  assert.equal(b.governance.listRuns({}).length, 1);
  clock = T + 1;
  assert.equal(b.sleep.status().lock.held, false);
  const taken = await b.sleep.run({ trigger: 'manual' });
  assert.equal(taken.cursorBefore, 'c1');
  assert.equal(taken.cursorAfter, 'c2');
  assert.equal(seen.owner, taken.runId);
  assert.equal(seen.expires_at, iso(T + 1 + 500));
  assert.equal(b.governance.listRuns({}).length, 2);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
});

test('SLEEP_LOCK_LOST: a lock taken over while the extractor is awaited blocks every write and the losing run never releases the new owner lock', async (t) => {
  let clock = 1_800_000_000_000;
  const leaseMs = 1000;
  let releaseFirst;
  const gateFirst = new Promise((resolve) => { releaseFirst = resolve; });
  let releaseSecond;
  const gateSecond = new Promise((resolve) => { releaseSecond = resolve; });
  let n = 0;
  const s = makeSource([batch('b1', 'c1')]);
  const extractor = {
    async extract() {
      n += 1;
      if (n === 1) { await gateFirst; return result([mem('first-loser')]); }
      if (n === 2) { await gateSecond; return result([mem('second-winner')]); }
      return result([]);
    },
  };
  const b = await boot(t, { source: s.source, extractor, now: () => clock, leaseMs });
  const first = b.sleep.run({ trigger: 'manual' });
  await tick();
  await tick();
  const lock1 = b.store.get("SELECT owner, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'");
  assert.ok(lock1.owner.startsWith('sleep-'));
  clock += leaseMs;
  const second = b.sleep.run({ trigger: 'manual' });
  await tick();
  await tick();
  const lock2 = b.store.get("SELECT owner, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'");
  assert.notEqual(lock2.owner, lock1.owner);
  releaseFirst();
  await assert.rejects(() => first, (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_LOCK_LOST' && error.details && error.details.owner === lock1.owner);
  assert.equal(b.store.get("SELECT owner FROM engram_sleep_locks WHERE lock_name = 'sleep'").owner, lock2.owner, 'the losing run must not release the new owner lock');
  assert.equal(b.store.all('SELECT * FROM engram_sleep_items').length, 0);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_batches').length, 0);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 0);
  assert.equal(b.sleep.getCursor(), null);
  assert.equal((await b.graph.listNodes({})).length, 0);
  const failed = b.governance.listRuns({ status: 'failed' });
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0].cursorAfter, { sourceId: 'session', cursor: null });
  assert.match(failed[0].error, /lock/);
  assert.equal(failed[0].stats.items.total, 0);
  assert.equal(failed[0].stats.trigger, 'manual');
  releaseSecond();
  const won = await second;
  assert.equal(won.status, 'succeeded');
  assert.equal(won.cursorAfter, 'c1');
  assert.equal(won.runId, lock2.owner);
  assert.equal(won.items.created, 1);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  const nodes = await b.graph.listNodes({});
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].data.text, 'second-winner');
  const all = b.governance.listRuns({});
  assert.equal(all.length, 2);
  assert.deepEqual(all.map((r) => r.status).sort(), ['failed', 'succeeded']);
  assert.deepEqual(all.find((r) => r.status === 'succeeded').cursorAfter, { sourceId: 'session', cursor: 'c1' });
  assert.equal(s.calls.length, 2);
});

test('the lease is renewed after each awaited extraction so a long multi-batch run keeps ownership without a heartbeat', async (t) => {
  const T = Date.parse('2027-06-01T00:00:00.000Z');
  let clock = T;
  const leaseMs = 1000;
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2')]);
  let b;
  const snapshots = [];
  const e = makeExtractor((req) => {
    snapshots.push({
      batchId: req.batch.id, clock,
      lock: b.store.get("SELECT owner, expires_at FROM engram_sleep_locks WHERE lock_name = 'sleep'"),
      held: b.sleep.status().lock.held,
    });
    if (req.batch.id === 'b1') clock = T + 5000;
    return result([mem('renew-' + req.batch.id)]);
  });
  b = await boot(t, { source: s.source, extractor: e.extractor, now: () => clock, leaseMs });
  const out = await b.sleep.run({ trigger: 'manual' });
  assert.equal(out.status, 'succeeded');
  assert.equal(out.cursorAfter, 'c2');
  assert.equal(snapshots.length, 2);
  assert.equal(snapshots[0].lock.expires_at, iso(T + 1000));
  assert.equal(snapshots[1].lock.expires_at, iso(T + 6000), 'after the first extraction the lease was renewed from the current clock');
  assert.equal(snapshots[1].held, true);
  assert.equal(snapshots[1].lock.owner, snapshots[0].lock.owner);
  assert.equal(snapshots[1].lock.owner, out.runId);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
});

test('lock is released via finally when governance startRun or finishRun throws: startRun failure leaves no run, finishRun failure keeps the committed batch', async (t) => {
  {
    const s = makeSource([batch('b1', 'c1')]);
    const e = makeExtractor(() => result([mem('start-fail')]));
    const b = await boot(t, { source: s.source, extractor: e.extractor });
    const original = b.governance.startRun;
    b.governance.startRun = () => { throw new Error('startRun exploded'); };
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_RUN_FAILED' && /startRun exploded/.test(error.message));
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    assert.equal(b.sleep.status().lock.held, false);
    assert.equal(b.governance.listRuns({}).length, 0);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_batches').length, 0);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_items').length, 0);
    assert.equal((await b.graph.listNodes({})).length, 0);
    assert.equal(e.calls.length, 0);
    b.governance.startRun = original;
    const out = await b.sleep.run({ trigger: 'manual' });
    assert.equal(out.status, 'succeeded');
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  }
  {
    const s = makeSource([batch('b1', 'c1')]);
    const e = makeExtractor(() => result([mem('finish-fail')]));
    const b = await boot(t, { source: s.source, extractor: e.extractor });
    b.governance.finishRun = () => { throw new Error('finishRun exploded'); };
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_RUN_FAILED' && /finishRun exploded/.test(error.message));
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    assert.equal(b.sleep.status().lock.held, false);
    assert.equal(b.sleep.getCursor(), 'c1');
    assert.equal((await b.graph.listNodes({})).length, 1);
    assert.equal(b.store.all('SELECT batch_id FROM engram_sleep_batches').length, 1);
    assert.equal(b.governance.listRuns({}).length, 1);
  }
});

test('[REGRESSION] governance audit records trigger/sourceId plus per-batch and total counts, deduped models, summed usage and index result for a succeeded run', async (t) => {
  const s = makeSource([batch('b1', 'c1'), batch('b2', 'c2'), batch('b3', 'c3')]);
  const usageByBatch = {
    b1: { inputTokens: 10, outputTokens: 5, totalTokens: 15, cost: 0.01 },
    b2: { inputTokens: 7, outputTokens: 2, totalTokens: 9, cost: 0.02 },
    b3: { totalTokens: 3 },
  };
  const e = makeExtractor((req) => {
    const id = req.batch.id;
    if (id === 'b1') return { items: [mem('audit-one'), mem('audit-one')], model: 'model-a', usage: usageByBatch.b1 };
    if (id === 'b2') return { items: [exp('audit-two')], model: 'model-b', usage: usageByBatch.b2 };
    return { items: [skill('Audit Skill', ['adv-audit-source'])], model: 'model-a', usage: usageByBatch.b3 };
  });
  const b = await boot(t, { source: s.source, extractor: e.extractor });
  b.switches.setEnabled('skill.admission', true); addAdvEvidenceSource(b, 'adv-audit-source');
  const out = await b.sleep.run({ trigger: 'silence', sourceId: 'sess-audit' });
  assert.equal(out.status, 'succeeded');
  assert.deepEqual(Object.keys(out).sort(), ['batches', 'cursorAfter', 'cursorBefore', 'index', 'items', 'admission', 'models', 'runId', 'sourceId', 'status', 'trigger', 'usage'].sort());
  assert.equal(out.admission.admitted, 1); assert.equal(out.admission.disabled, 0); assert.deepEqual(out.admission, { admitted: 1, rejected: 0, needsEvidence: 0, duplicate: 0, grayBand: 0, semanticUnavailable: 0, disabled: 0, parked: 0 });
  assert.equal(out.trigger, 'silence');
  assert.equal(out.sourceId, 'sess-audit');
  assert.equal(out.cursorBefore, null);
  assert.equal(out.cursorAfter, 'c3');
  const run = b.governance.getRun(out.runId);
  assert.equal(run.id, out.runId);
  assert.equal(run.kind, 'sleep');
  assert.equal(run.status, 'succeeded');
  assert.equal(run.error, null);
  assert.deepEqual(run.cursorBefore, { sourceId: 'sess-audit', cursor: null });
  assert.deepEqual(run.cursorAfter, { sourceId: 'sess-audit', cursor: 'c3' });
  assert.equal(typeof run.startedAt, 'string');
  assert.equal(typeof run.endedAt, 'string');
  const stats = run.stats;
  assert.equal(stats.trigger, 'silence', 'regression: stats.trigger must be audited');
  assert.equal(stats.sourceId, 'sess-audit', 'regression: stats.sourceId must be audited');
  assert.deepEqual(stats.models, ['model-a', 'model-b']);
  assert.deepEqual(stats.batches, out.batches);
  assert.deepEqual(stats.items, { total: 4, created: 3, duplicates: 1, failed: 0 });
  assert.deepEqual(stats.items, out.items);
  assert.deepEqual(stats.admission, out.admission);
  assert.deepEqual(stats.batches.map((x) => ({ batchId: x.batchId, cursor: x.cursor, model: x.model, items: { total: x.items.total, created: x.items.created, duplicates: x.items.duplicates, failed: x.items.failed } })), [
    { batchId: 'b1', cursor: 'c1', model: 'model-a', items: { total: 2, created: 1, duplicates: 1, failed: 0 } },
    { batchId: 'b2', cursor: 'c2', model: 'model-b', items: { total: 1, created: 1, duplicates: 0, failed: 0 } },
    { batchId: 'b3', cursor: 'c3', model: 'model-a', items: { total: 1, created: 1, duplicates: 0, failed: 0 } },
  ]);
  assert.deepEqual(stats.batches.map((x) => x.admission), [
    { admitted: 0, rejected: 0, needsEvidence: 0, duplicate: 0, grayBand: 0, semanticUnavailable: 0, disabled: 0, parked: 0 },
    { admitted: 0, rejected: 0, needsEvidence: 0, duplicate: 0, grayBand: 0, semanticUnavailable: 0, disabled: 0, parked: 0 },
    { admitted: 1, rejected: 0, needsEvidence: 0, duplicate: 0, grayBand: 0, semanticUnavailable: 0, disabled: 0, parked: 0 },
  ]);
  assert.equal(stats.usage.inputTokens, 17);
  assert.equal(stats.usage.outputTokens, 7);
  assert.equal(stats.usage.totalTokens, 27);
  assert.ok(Math.abs(stats.usage.cost - 0.03) < 1e-12);
  assert.deepEqual(stats.usage, out.usage);
  assert.deepEqual(stats.models, out.models);
  assert.equal(stats.index.error, undefined);
  assert.ok(stats.index.indexed >= 3);
  assert.deepEqual(stats.index, out.index);
  assert.ok(b.index.stats().total >= 3);
  assert.equal(stats.batches.length, 3);
});

test('index rebuild runs on every successful run (even with zero new batches); a rebuild failure is recorded in stats.index without rollback; failed runs do not rebuild; absent indexEngine yields index null', async (t) => {
  {
    const s = makeSource([batch('b1', 'c1')]);
    const e = makeExtractor(() => result([mem('index-memory')]));
    const b = await boot(t, { source: s.source, extractor: e.extractor });
    b.switches.setEnabled('retrieval.index', false);
    const out = await b.sleep.run({ trigger: 'manual' });
    assert.equal(out.status, 'succeeded');
    assert.match(out.index.error, /retrieval.index is disabled/);
    assert.deepEqual(b.governance.getRun(out.runId).stats.index, out.index);
    assert.equal(out.cursorAfter, 'c1');
    assert.equal(b.sleep.getCursor(), 'c1');
    const nodes = await b.graph.listNodes({});
    assert.equal(nodes.length, 1);
    assert.equal(nodes[0].state, 'candidate');
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    b.switches.setEnabled('retrieval.index', true);
    const empty = await b.sleep.run({ trigger: 'manual' });
    assert.equal(empty.batches.length, 0);
    assert.equal(empty.cursorAfter, 'c1');
    assert.equal(empty.index.error, undefined);
    assert.ok(empty.index.indexed >= 1);
    assert.deepEqual(b.governance.getRun(empty.runId).stats.index, empty.index);
  }
  {
    const b = await boot(t, { source: makeSource([]).source, extractor: makeExtractor(() => result([])).extractor });
    let rebuilds = 0;
    const spy = { rebuild() { rebuilds += 1; return { indexed: 9, vectors: 1 }; } };
    const common = {
      store: b.store, governance: b.governance, switches: b.switches,
      memoryPack: b.memory, experiencePack: b.experience, skillPack: b.skill, indexEngine: spy,
    };
    const rt = new SleepRuntime({ ...common, source: makeSource([batch('b1', 'c1')]).source, extractor: makeExtractor(() => result([mem('spy-index')])).extractor });
    const out = await rt.run({ trigger: 'manual' });
    assert.deepEqual(out.index, { indexed: 9, vectors: 1 });
    assert.deepEqual(b.governance.getRun(out.runId).stats.index, { indexed: 9, vectors: 1 });
    assert.equal(rebuilds, 1);
    const failing = new SleepRuntime({ ...common, source: makeSource([batch('b2', 'c2')]).source, extractor: makeExtractor(() => { throw new Error('no extract'); }).extractor });
    await assert.rejects(() => failing.run({ trigger: 'manual' }), sErr('SLEEP_EXTRACTOR_FAILED'));
    assert.equal(rebuilds, 1, 'failed runs do not rebuild the index');
    assert.equal(b.sleep.getCursor(), 'c1');
    const rtNoIndex = new SleepRuntime({
      store: b.store, governance: b.governance, switches: b.switches,
      memoryPack: b.memory, experiencePack: b.experience, skillPack: b.skill,
      source: makeSource([batch('b3', 'c3')]).source, extractor: makeExtractor(() => result([mem('no-index')])).extractor,
    });
    const plain = await rtNoIndex.run({ trigger: 'manual' });
    assert.equal(plain.status, 'succeeded');
    assert.equal(plain.index, null);
    assert.equal(b.governance.getRun(plain.runId).stats.index, null);
    assert.equal(plain.cursorAfter, 'c3');
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  }
});

test('cursor, batch id and sourceId are opaque strings: quotes and SQL metacharacters round-trip through storage, source after and audit', async (t) => {
  const weirdCursor = "c'1\"; DROP TABLE engram_sleep_batches; --";
  const weirdBatchId = "b'1') --";
  const weirdSource = "sess' OR '1'='1";
  const calls = [];
  const source = {
    async listCompleted(req) {
      calls.push({ ...req });
      if (req.after === null) return [{ id: weirdBatchId, cursor: weirdCursor, completed: true, note: 'x' }];
      if (req.after === weirdCursor) return [{ id: "b'2", cursor: 'c2', completed: true }];
      return [];
    },
  };
  const e = makeExtractor((req) => result([mem('weird-' + req.batch.id)]));
  const b = await boot(t, { source, extractor: e.extractor });
  const out = await b.sleep.run({ trigger: 'manual', sourceId: weirdSource });
  assert.equal(out.sourceId, weirdSource);
  assert.equal(out.cursorAfter, weirdCursor);
  assert.equal(b.sleep.getCursor(weirdSource), weirdCursor);
  assert.equal(e.calls[0].batch.id, weirdBatchId);
  assert.equal(e.calls[0].batch.cursor, weirdCursor);
  assert.equal(e.calls[0].cursor, null);
  assert.deepEqual(b.governance.getRun(out.runId).cursorAfter, { sourceId: weirdSource, cursor: weirdCursor });
  const second = await b.sleep.run({ trigger: 'manual', sourceId: weirdSource });
  assert.equal(calls[1].after, weirdCursor);
  assert.equal(second.cursorBefore, weirdCursor);
  assert.equal(second.cursorAfter, 'c2');
  assert.equal(second.items.created, 1);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_batches').length, 2);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_items').length, 2);
  assert.equal((await b.graph.listNodes({})).length, 2);
});

test('batch ledger suppresses a replayed completed batch even when the source ignores after; new batches in the same listing still run', async (t) => {
  const list = [batch('b1', 'c1')];
  const source = { async listCompleted() { return list.slice(); } };
  const e = makeExtractor((req) => result([mem('ledger-' + req.batch.id)]));
  const b = await boot(t, { source, extractor: e.extractor });
  const first = await b.sleep.run({ trigger: 'manual' });
  assert.equal(first.cursorAfter, 'c1');
  assert.equal(first.items.created, 1);
  assert.equal(e.calls.length, 1);
  list.push(batch('b2', 'c2'));
  const second = await b.sleep.run({ trigger: 'manual' });
  assert.equal(second.cursorBefore, 'c1');
  assert.equal(second.cursorAfter, 'c2');
  assert.deepEqual(second.batches.map((x) => x.batchId), ['b2']);
  assert.equal(second.items.created, 1);
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b2']);
  assert.equal((await b.graph.listNodes({})).length, 2);
  const third = await b.sleep.run({ trigger: 'manual' });
  assert.equal(third.batches.length, 0);
  assert.equal(third.cursorAfter, 'c2');
  assert.equal(e.calls.length, 2);
  const twice = makeSource([batch('x1', 'c1'), batch('x1', 'c1')]);
  const et = makeExtractor(() => result([mem('twice')]));
  const bt = await boot(t, { source: twice.source, extractor: et.extractor });
  const out = await bt.sleep.run({ trigger: 'manual' });
  assert.equal(out.batches.length, 1);
  assert.equal(et.calls.length, 1);
  assert.equal(bt.store.all('SELECT * FROM engram_sleep_batches').length, 1);
  assert.equal(bt.store.all('SELECT * FROM engram_sleep_items').length, 1);
});

test('limit counts only batches that are actually processed: incomplete and ledger-skipped entries do not consume the window', async (t) => {
  const listed = [batch('b1', 'c1'), { completed: false }, batch('b2', 'c2'), batch('b3', 'c3')];
  const source = { listCompleted: async () => listed };
  const e = makeExtractor((req) => result([mem('count-' + req.batch.id)]));
  const b = await boot(t, { source, extractor: e.extractor });
  const one = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(one.cursorAfter, 'c1');
  assert.equal(one.batches.length, 1);
  const two = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(two.cursorAfter, 'c2');
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b2']);
  const three = await b.sleep.run({ trigger: 'manual', limit: 1 });
  assert.equal(three.cursorAfter, 'c3');
  assert.deepEqual(e.calls.map((c) => c.batch.id), ['b1', 'b2', 'b3']);
  assert.equal(b.store.all('SELECT * FROM engram_sleep_batches').length, 3);
});

test('public entries snapshot their inputs on first read: stateful getters on run input, source batch and extractor result cannot drift validation from use', async (t) => {
  let triggerReads = 0;
  let limitReads = 0;
  const input = {
    get trigger() { triggerReads += 1; return triggerReads === 1 ? 'manual' : 'bogus'; },
    get limit() { limitReads += 1; return limitReads === 1 ? 1 : 999999; },
  };
  let batchReads = 0;
  const rawBatch = {
    id: 'b1', cursor: 'c1',
    get completed() { batchReads += 1; return batchReads === 1 ? true : false; },
  };
  let itemsReads = 0;
  let modelReads = 0;
  const extraction = {
    get items() { itemsReads += 1; if (itemsReads === 1) return [mem('getter-1')]; throw new Error('items read twice'); },
    get model() { modelReads += 1; if (modelReads === 1) return 'getter-model'; throw new Error('model read twice'); },
  };
  const b = await boot(t, { source: { listCompleted: async () => [rawBatch] }, extractor: { extract: async () => extraction } });
  const out = await b.sleep.run(input);
  assert.equal(out.trigger, 'manual');
  assert.equal(out.cursorAfter, 'c1');
  assert.deepEqual(out.models, ['getter-model']);
  assert.equal(triggerReads, 1, 'trigger getter is read once');
  assert.equal(limitReads, 1, 'limit getter is read once');
  assert.equal(batchReads, 1, 'completed getter is read once');
  assert.equal(itemsReads, 1, 'items getter is read once');
  assert.equal(modelReads, 1, 'model getter is read once');
  assert.equal(out.items.created, 1);
});

test('throwing getters are isolated: a throwing item getter becomes one failed item while siblings commit; a throwing source batch getter fails SLEEP_SOURCE_FAILED; a cursor read failure releases the lock', async (t) => {
  {
    const boom = { get kind() { throw new Error('item getter boom'); }, data: { text: 'x' } };
    const s = makeSource([batch('b1', 'c1')]);
    const e = makeExtractor(() => result([mem('getter-before'), boom, mem('getter-after')]));
    const b = await boot(t, { source: s.source, extractor: e.extractor });
    const out = await b.sleep.run({ trigger: 'manual' });
    assert.equal(out.status, 'succeeded');
    assert.deepEqual(out.items, { total: 3, created: 2, duplicates: 0, failed: 1 });
    assert.equal(out.cursorAfter, 'c1');
    assert.deepEqual((await b.graph.listNodes({})).map((n) => n.data.text).sort(), ['getter-after', 'getter-before']);
    const rows = b.store.all('SELECT item_index, kind, status, error_code, error_message FROM engram_sleep_items ORDER BY item_index');
    assert.deepEqual(rows.map((r) => r.status), ['created', 'failed', 'created']);
    assert.equal(rows[1].kind, 'unknown');
    assert.equal(rows[1].error_code, 'SLEEP_ITEM_FAILED');
    assert.match(rows[1].error_message, /item getter boom/);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_dedupe').length, 2);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
  }
  {
    const rawBatch = { get id() { throw new Error('batch getter boom'); }, cursor: 'c1', completed: true };
    const b = await boot(t, { source: { listCompleted: async () => [rawBatch] }, extractor: makeExtractor(() => result([mem('never')])).extractor });
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), sErr('SLEEP_SOURCE_FAILED'));
    assert.equal(b.sleep.getCursor(), null);
    const failed = b.governance.listRuns({ status: 'failed' });
    assert.equal(failed.length, 1);
    assert.match(failed[0].error, /source batch is not readable/);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    assert.equal((await b.graph.listNodes({})).length, 0);
  }
  {
    const s = makeSource([batch('b1', 'c1')]);
    const e = makeExtractor(() => result([mem('cursor-read')]));
    const b = await boot(t, { source: s.source, extractor: e.extractor });
    const originalGet = b.store.get.bind(b.store);
    let sabotaged = false;
    b.store.get = (sql, ...params) => {
      if (!sabotaged && sql.includes('engram_sleep_cursors')) { sabotaged = true; throw new Error('cursor read boom'); }
      return originalGet(sql, ...params);
    };
    await assert.rejects(() => b.sleep.run({ trigger: 'manual' }), (error) => error instanceof SleepRuntimeError && error.code === 'SLEEP_RUN_FAILED' && /cursor read boom/.test(error.message));
    assert.equal(sabotaged, true);
    assert.equal(b.store.all('SELECT * FROM engram_sleep_locks').length, 0);
    assert.equal(b.sleep.status().lock.held, false);
    assert.equal(b.governance.listRuns({}).length, 0);
    assert.equal(s.calls.length, 0);
    const out = await b.sleep.run({ trigger: 'manual' });
    assert.equal(out.status, 'succeeded');
    assert.equal(out.cursorAfter, 'c1');
  }
});

test('no real timers: the shipped sleep-runtime sources never schedule timers or background work', () => {
  const srcDir = path.join(HERE, '..', 'src');
  for (const name of ['sleep-runtime.js', 'plugin.js', 'index.js']) {
    const code = fs.readFileSync(path.join(srcDir, name), 'utf8');
    assert.equal(/setTimeout|setInterval|setImmediate|queueMicrotask|requestAnimationFrame|nextTick/.test(code), false, name + ' must not use timers/background scheduling');
    assert.equal(/\b(?:fetch|XMLHttpRequest|WebSocket|child_process|execFile|spawn)\b/.test(code), false, name + ' must not do network or spawn processes');
  }
});
