// plan M3a: Semantic Field core coverage. observe() is bounded/in-memory, snapshot hashes are
// deterministic and reused, bare continuation keeps focus, empty semantics abstain, self-injected
// sources are excluded, and indexEngine exposes the paused/ready transition through its public
// prototype methods without changing the package exports.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../../system/sqlite-store/src/index.js';
import { contentFsPlugin } from '../../../system/content-fs/src/index.js';
import { schemaRegistryPlugin } from '../../../system/schema-registry/src/index.js';
import { gamGraphPlugin } from '../../../system/gam-graph/src/index.js';
import { featureSwitchHubPlugin } from '../../../system/feature-switch-hub/src/index.js';
import { embeddingLocalPlugin } from '../../embedding-local/src/index.js';
import { INDEX_ENGINE_METHODS } from 'engram-contracts';
import * as publicRoot from '../src/index.js';
import {
  SemanticField, SEMANTIC_CONTINUATION_TRIGGERS, SEMANTIC_FIELD_LIMITS,
  SEMANTIC_FIELD_SOURCE_ALLOWLIST, SEMANTIC_FIELD_VERSION,
} from '../src/semantic-field.js';

const { INDEX_ENGINE_SERVICE, IndexEngine, IndexEngineError, indexEnginePlugin } = publicRoot;

async function boot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m3a-semantic-'));
  const kernel = createKernel();
  t.after(async () => {
    try { await kernel.dispose(); } catch { /* best-effort cleanup */ }
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });
  await kernel.plugin(sqliteStorePlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(contentFsPlugin, { dataRoot: root }).whenReady();
  await kernel.plugin(schemaRegistryPlugin).whenReady();
  await kernel.plugin(gamGraphPlugin).whenReady();
  await kernel.plugin(featureSwitchHubPlugin).whenReady();
  await kernel.plugin(embeddingLocalPlugin).whenReady();
  await kernel.plugin(indexEnginePlugin).whenReady();
  return {
    kernel, store: kernel.ctx.get('sqliteStore'), index: kernel.ctx.get(INDEX_ENGINE_SERVICE),
    switches: kernel.ctx.get('featureSwitches'),
  };
}

function cpLength(value) { return Array.from(value).length; }

function expectedSnapshotHash(snapshot) {
  // The core canonicalizes object keys in sorted order and the test snapshot has already sorted
  // set fields; building the payload in that key order pins the exact SHA-256 input.
  const payload = {
    activeFiles: [...snapshot.activeFiles],
    currentTaskState: snapshot.currentTaskState,
    entities: [...snapshot.entities],
    latestToolFocus: snapshot.latestToolFocus,
    latestUserIntent: snapshot.latestUserIntent,
    project: snapshot.project,
    queryText: snapshot.queryText,
    task: snapshot.task,
    visibleAssistantFocus: snapshot.visibleAssistantFocus,
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

test('semantic field is bounded, stores only requested fields, and hashes deterministically across calls and field order', () => {
  assert.deepEqual({ ...SEMANTIC_FIELD_LIMITS, activeFiles: { ...SEMANTIC_FIELD_LIMITS.activeFiles }, entities: { ...SEMANTIC_FIELD_LIMITS.entities } }, {
    project: 128, task: 200, activeFiles: { count: 16, item: 512 }, entities: { count: 16, item: 128 },
    latestUserIntent: 512, visibleAssistantFocus: 512, latestToolFocus: 512, currentTaskState: 768, queryText: 512,
  });
  assert.equal(SEMANTIC_FIELD_VERSION, 'semantic-field-v1');

  const fieldA = new SemanticField();
  const fieldB = new SemanticField();
  const files = ['src/z.js', 'src/a.js', 'src/m.js', 'src/a.js'];
  const entities = ['检索', '索引', '检索'];
  const eventA = {
    kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', seq: 10,
    project: 'engram', task: 'M3a', activeFiles: files, entities,
    latestUserIntent: '修复索引确定性', visibleAssistantFocus: '正在修复索引',
    latestToolFocus: 'pwsh: node --test', currentTaskState: '实现语义场核心', queryText: '修复索引确定性',
    text: '修复索引确定性',
  };
  // Same semantic content with reversed key insertion order, reversed/duplicate set members and
  // different irrelevant metadata (occurredAt/eventId are not semantic fields).
  const eventB = {
    text: '修复索引确定性', queryText: '修复索引确定性', currentTaskState: '实现语义场核心',
    latestToolFocus: 'pwsh: node --test', visibleAssistantFocus: '正在修复索引', latestUserIntent: '修复索引确定性',
    entities: ['索引', '检索'], activeFiles: ['src/a.js', 'src/m.js', 'src/z.js'],
    task: 'M3a', project: 'engram', seq: 10, sourceKind: 'conversation', actorRole: 'user', kind: 'user.message',
    occurredAt: '2026-12-25T04:00:00.000Z', eventId: 'different-event-id', payloadRef: 'ignored-metadata',
  };
  const receiptA = fieldA.observe(eventA);
  const receiptB = fieldB.observe(eventB);
  assert.equal(receiptA.accepted, true);
  assert.equal(receiptA.changed, true);
  assert.equal(receiptB.changed, true);
  assert.equal(receiptA.snapshotHash, receiptB.snapshotHash);
  assert.match(receiptA.snapshotHash, /^[0-9a-f]{64}$/);

  const stepA1 = fieldA.step();
  const stepA2 = fieldA.step();
  const stepB = fieldB.step();
  assert.equal(stepA1.status, 'ok');
  assert.equal(stepA1.snapshotHash, stepA2.snapshotHash);
  assert.equal(stepA1.snapshotHash, stepB.snapshotHash);
  assert.equal(stepA1.snapshotHash, expectedSnapshotHash(stepA1.snapshot));
  assert.notEqual(stepA1.stepId, stepA2.stepId);
  assert.deepEqual(stepA1.snapshot, stepB.snapshot);
  assert.deepEqual(stepA1.snapshot.activeFiles, ['src/a.js', 'src/m.js', 'src/z.js']);
  assert.deepEqual(stepA1.snapshot.entities, ['检索', '索引']);
  assert.deepEqual(stepA1.snapshot.sourceSeqRange, { from: 10, to: 10 });
  assert.equal(stepA1.snapshot.version, SEMANTIC_FIELD_VERSION);
  assert.equal(Object.isFrozen(stepA1), true);
  assert.equal(Object.isFrozen(stepA1.snapshot), true);
  assert.equal(Object.isFrozen(stepA1.snapshot.activeFiles), true);
  assert.equal(Object.isFrozen(stepA1.snapshot.entities), true);
  assert.equal(Object.isFrozen(stepA1.snapshot.sourceSeqRange), true);
  for (const key of Object.keys(stepA1.snapshot)) {
    assert.equal(['project', 'task', 'activeFiles', 'entities', 'latestUserIntent', 'visibleAssistantFocus', 'latestToolFocus', 'currentTaskState', 'queryText'].includes(key)
      || ['stepId', 'version', 'sourceSeqRange', 'snapshotHash'].includes(key), true, 'unexpected snapshot key: ' + key);
  }

  // Over-limit scalars are truncated by code point; sets are deduped, sorted and top-N bounded.
  const limited = new SemanticField();
  const hugeFiles = Array.from({ length: 40 }, (_, i) => 'file-' + String(i).padStart(2, '0') + '-' + 'x'.repeat(700));
  const hugeEntities = Array.from({ length: 40 }, (_, i) => '实体-' + String(i).padStart(2, '0') + '-' + '实'.repeat(200));
  let thrown = null;
  try {
    limited.observe({
      project: '项'.repeat(300), task: '务'.repeat(500), activeFiles: hugeFiles, entities: hugeEntities,
      latestUserIntent: '意'.repeat(900), visibleAssistantFocus: '看'.repeat(900), latestToolFocus: '工'.repeat(900),
      currentTaskState: '态'.repeat(1200), queryText: '查'.repeat(900), seq: 42,
    });
  } catch (error) { thrown = error; }
  assert.equal(thrown, null, 'over-limit input must truncate, not throw');
  const bounded = limited.step({ stepId: 'bounds' }).snapshot;
  assert.equal(cpLength(bounded.project), 128);
  assert.equal(cpLength(bounded.task), 200);
  assert.equal(cpLength(bounded.latestUserIntent), 512);
  assert.equal(cpLength(bounded.visibleAssistantFocus), 512);
  assert.equal(cpLength(bounded.latestToolFocus), 512);
  assert.equal(cpLength(bounded.currentTaskState), 768);
  assert.equal(cpLength(bounded.queryText), 512);
  assert.equal(bounded.activeFiles.length, 16);
  assert.equal(bounded.entities.length, 16);
  assert.deepEqual([...bounded.activeFiles].sort(), bounded.activeFiles);
  assert.deepEqual([...bounded.entities].sort(), bounded.entities);
  assert.equal(new Set(bounded.activeFiles).size, 16);
  assert.equal(new Set(bounded.entities).size, 16);
  for (const item of bounded.activeFiles) assert.ok(cpLength(item) <= 512);
  for (const item of bounded.entities) assert.ok(cpLength(item) <= 128);
  assert.ok(bounded.activeFiles[0].startsWith('file-00-'));
  assert.ok(bounded.activeFiles[15].startsWith('file-15-'));
  assert.deepEqual(bounded.sourceSeqRange, { from: 42, to: 42 });
  assert.match(bounded.snapshotHash, /^[0-9a-f]{64}$/);

  // An over-cap set is selected from a total sorted order, so reversing array insertion order
  // cannot change the selected set or the hash.
  const orderA = new SemanticField();
  const orderB = new SemanticField();
  orderA.observe({ project: 'order', activeFiles: hugeFiles });
  orderB.observe({ project: 'order', activeFiles: [...hugeFiles].reverse() });
  assert.deepEqual(orderA.step().snapshot.activeFiles, orderB.step().snapshot.activeFiles);
  assert.equal(orderA.step().snapshotHash, orderB.step().snapshotHash);
});

test('same snapshot reuses compute once; changed content invalidates cache; seq-only noise reuses it', () => {
  const field = new SemanticField();
  let calls = 0;
  const compute = (snapshot) => {
    calls += 1;
    return Object.freeze({ answer: snapshot.project + ':' + snapshot.snapshotHash });
  };
  const empty = field.step({ compute });
  assert.equal(empty.status, 'abstain');
  assert.equal(empty.code, 'SEMANTIC_ABSTAIN');
  assert.equal(empty.snapshot, null);
  assert.equal(empty.snapshotHash, null);
  assert.equal(empty.computed, false);
  assert.equal(calls, 0);
  assert.match(empty.stepId, /^semantic-step:\d+$/);

  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', project: 'engram', text: '定位缓存失效点', seq: 1 });
  const first = field.step({ compute });
  assert.equal(first.status, 'ok');
  assert.equal(first.computed, true);
  assert.equal(first.reused, false);
  assert.equal(calls, 1);
  assert.equal(first.result.answer, 'engram:' + first.snapshotHash);
  const second = field.step({ compute });
  assert.equal(second.reused, true);
  assert.equal(second.computed, false);
  assert.equal(calls, 1);
  assert.equal(second.result, first.result);
  assert.equal(second.snapshotHash, first.snapshotHash);
  assert.notEqual(second.stepId, first.stepId);

  field.observe({ kind: 'assistant.message', actorRole: 'assistant', sourceKind: 'assistant.message', text: '已定位缓存层', seq: 2 });
  const changed = field.step({ compute });
  assert.equal(changed.computed, true);
  assert.equal(changed.reused, false);
  assert.equal(calls, 2);
  assert.notEqual(changed.snapshotHash, first.snapshotHash);
  assert.equal(changed.snapshot.visibleAssistantFocus, '已定位缓存层');
  assert.equal(changed.snapshot.latestUserIntent, '定位缓存失效点');

  // Seq advances but no semantic field changes: hash stays identical and the cached result is
  // reused, while sourceSeqRange still reflects the newly covered event.
  const noise = field.observe({ kind: 'environment.changed', actorRole: 'environment', sourceKind: 'environment.changed', seq: 3 });
  assert.equal(noise.accepted, true);
  assert.equal(noise.changed, false);
  assert.equal(noise.snapshotHash, changed.snapshotHash);
  assert.deepEqual(noise.sourceSeqRange, { from: 1, to: 3 });
  const afterNoise = field.step({ compute });
  assert.equal(afterNoise.reused, true);
  assert.equal(afterNoise.computed, false);
  assert.equal(calls, 2);
  assert.equal(afterNoise.snapshotHash, changed.snapshotHash);
  assert.deepEqual(afterNoise.snapshot.sourceSeqRange, { from: 1, to: 3 });

  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '换一个新任务', seq: 4 });
  assert.throws(() => field.step({ compute: () => { throw new Error('planner boom'); } }), /planner boom/);
  const retried = field.step({ compute });
  assert.equal(retried.computed, true);
  assert.equal(retried.reused, false);
  assert.equal(calls, 3);
  assert.equal(field.status().cached, true);
});

test('bare continue/接着做 keeps current project/task/tool focus and reuses hash; long sentences update normally', () => {
  const field = new SemanticField();
  const early = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '继续', seq: 1 });
  assert.equal(early.continuation, true);
  assert.equal(early.fallbackUsed, false);
  assert.equal(early.changed, false);
  assert.equal(field.step({ compute: () => { throw new Error('must not compute'); } }).status, 'abstain');
  assert.ok(SEMANTIC_CONTINUATION_TRIGGERS.length >= 7);
  assert.equal(new Set(SEMANTIC_CONTINUATION_TRIGGERS).size, SEMANTIC_CONTINUATION_TRIGGERS.length);

  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复登录流程', seq: 2 });
  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', projectId: 'engram', taskId: 'M3a', activeFiles: ['login.js'], entities: ['登录'], seq: 3 });
  field.observe({ kind: 'tool.result', actorRole: 'tool', sourceKind: 'tool.result', toolName: 'pwsh', text: 'node --test 通过', seq: 4 });
  let calls = 0;
  const compute = () => { calls += 1; return { plan: 'login' }; };
  const base = field.step({ compute });
  assert.equal(base.status, 'ok');
  assert.equal(calls, 1);
  assert.equal(base.snapshot.project, 'engram');
  assert.equal(base.snapshot.task, 'M3a');
  assert.equal(base.snapshot.latestToolFocus, 'pwsh: node --test 通过');
  assert.equal(base.snapshot.latestUserIntent, '修复登录流程');
  assert.equal(base.snapshot.queryText, '修复登录流程');

  let seq = 5;
  for (const trigger of SEMANTIC_CONTINUATION_TRIGGERS) {
    const text = trigger === 'continue' ? '  CONTINUE!  ' : trigger === 'go on' ? 'Go on.' : trigger + '。';
    const receipt = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text, seq });
    seq += 1;
    assert.equal(receipt.accepted, true, trigger);
    assert.equal(receipt.continuation, true, trigger);
    assert.equal(receipt.fallbackUsed, true, trigger);
    assert.equal(receipt.changed, false, trigger);
    assert.equal(receipt.snapshotHash, base.snapshotHash, trigger);
    const rolled = field.step({ compute });
    assert.equal(rolled.status, 'ok', trigger);
    assert.equal(rolled.reused, true, trigger);
    assert.equal(rolled.computed, false, trigger);
    assert.equal(calls, 1, trigger);
    assert.equal(rolled.result, base.result, trigger);
    assert.equal(rolled.snapshotHash, base.snapshotHash, trigger);
    assert.equal(rolled.snapshot.latestUserIntent, '修复登录流程', trigger);
    assert.equal(rolled.snapshot.queryText, '修复登录流程', trigger);
    assert.equal(rolled.snapshot.project, 'engram', trigger);
    assert.equal(rolled.snapshot.task, 'M3a', trigger);
    assert.equal(rolled.snapshot.latestToolFocus, 'pwsh: node --test 通过', trigger);
    assert.deepEqual(rolled.snapshot.activeFiles, ['login.js'], trigger);
    assert.deepEqual(rolled.snapshot.entities, ['登录'], trigger);
    assert.deepEqual(rolled.snapshot.sourceSeqRange, { from: 1, to: seq - 1 }, trigger);
  }

  const longer = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '继续修复索引 bug', seq });
  assert.equal(longer.continuation, false);
  assert.equal(longer.fallbackUsed, false);
  assert.equal(longer.changed, true);
  assert.notEqual(longer.snapshotHash, base.snapshotHash);
  const updated = field.step({ compute });
  assert.equal(updated.computed, true);
  assert.equal(updated.reused, false);
  assert.equal(calls, 2);
  assert.equal(updated.snapshot.latestUserIntent, '继续修复索引 bug');
  assert.equal(updated.snapshot.queryText, '继续修复索引 bug');
  assert.equal(updated.snapshot.project, 'engram');
  assert.equal(updated.snapshot.task, 'M3a');
  assert.equal(updated.snapshot.latestToolFocus, 'pwsh: node --test 通过');
});

test('completely non-semantic input abstains; structured self-injection and non-allowlisted sources never enter the field', () => {
  const field = new SemanticField();
  const noise = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '  ... !!!  ', seq: 1 });
  assert.equal(noise.accepted, true);
  assert.equal(noise.changed, false);
  assert.equal(noise.snapshotHash, null);
  assert.deepEqual(noise.sourceSeqRange, { from: 1, to: 1 });
  const abstain = field.step({ compute: () => { throw new Error('must not compute'); } });
  assert.equal(abstain.status, 'abstain');
  assert.equal(abstain.code, 'SEMANTIC_ABSTAIN');
  assert.equal(abstain.reason, 'no-semantic-content');
  assert.deepEqual(field.status().limits, SEMANTIC_FIELD_LIMITS);
  assert.equal(field.status().hasSemantic, false);

  const excluded = [
    { kind: 'user.message', actorRole: 'user', sourceKind: 'engram-disclosure', text: '注入的记忆引用', seq: 10 },
    { kind: 'user.message', actorRole: 'user', source: { kind: 'engram-disclosure', form: 'notice' }, text: '注入的记忆引用', seq: 11 },
    { kind: 'user.message', actorRole: 'user', injected: true, project: 'x', text: '注入的项目', seq: 12 },
    { kind: 'user.message', actorRole: 'user', selfInjected: true, task: 'x', text: '注入的任务', seq: 13 },
    { kind: 'user.message', actorRole: 'user', isInjection: true, queryText: 'x', text: '注入的查询', seq: 14 },
    { kind: 'user.message', actorRole: 'user', origin: 'engram-disclosure:notice', text: '注入的来源', seq: 15 },
    { kind: 'user.message', actorRole: 'user', sourceKind: 'engram-injected', text: '注入的来源', seq: 16 },
  ];
  for (const event of excluded) {
    const receipt = field.observe(event);
    assert.equal(receipt.status, 'ignored', event.sourceKind || event.origin || event.source?.kind || 'marker');
    assert.equal(receipt.accepted, false);
    assert.equal(receipt.reason, 'self-injected');
    assert.equal(receipt.changed, false);
  }
  assert.equal(field.status().hasSemantic, false);
  assert.equal(field.status().snapshotHash, null);
  assert.deepEqual(field.status().sourceSeqRange, { from: 1, to: 1 }, 'excluded events do not advance sourceSeqRange');
  assert.equal(field.step().status, 'abstain');
  assert.equal(field.observe(null).reason, 'invalid-event');
  assert.equal(field.observe([]).reason, 'invalid-event');

  for (const event of [
    { kind: 'user.message', actorRole: 'user', sourceKind: 'widget', text: '未知来源', seq: 20 },
    { kind: 'conversation', actorRole: 'system', sourceKind: 'conversation', text: '系统指令', seq: 21 },
    { kind: 'developer.instruction', actorRole: 'user', sourceKind: 'user', text: '开发者指令', seq: 22 },
  ]) {
    const receipt = field.observe(event);
    assert.equal(receipt.status, 'ignored');
    assert.equal(receipt.reason, 'source-not-allowlisted');
    assert.equal(receipt.changed, false);
  }
  assert.equal(field.status().hasSemantic, false);
  assert.deepEqual(field.status().sourceSeqRange, { from: 1, to: 1 });
  assert.equal(SEMANTIC_FIELD_SOURCE_ALLOWLIST.includes('conversation'), true);

  // A literal marker inside trusted prose is ordinary user content; only structured provenance
  // is consulted. Hidden/invisible assistant output also cannot become visibleAssistantFocus.
  const literal = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '请解释 engram-disclosure 标记', seq: 30 });
  assert.equal(literal.accepted, true);
  assert.equal(literal.changed, true);
  assert.match(field.step().snapshot.latestUserIntent, /engram-disclosure/);
  const hidden = field.observe({ kind: 'assistant.reasoning', actorRole: 'assistant', sourceKind: 'assistant.reasoning', text: '内部推理不可见', seq: 31 });
  assert.equal(hidden.accepted, true);
  assert.equal(hidden.changed, false);
  assert.equal(field.step().snapshot.visibleAssistantFocus, '');
  const invisible = field.observe({ kind: 'assistant.message', actorRole: 'assistant', sourceKind: 'assistant.message', visible: false, visibleAssistantFocus: '也不可见', text: '隐藏文本', seq: 32 });
  assert.equal(invisible.changed, false);
  const visible = field.observe({ kind: 'assistant.visible', actorRole: 'assistant', sourceKind: 'assistant.visible', text: '可见进展', seq: 33 });
  assert.equal(visible.changed, true);
  assert.equal(field.step().snapshot.visibleAssistantFocus, '可见进展');
  const file = field.observe({ kind: 'file.changed', actorRole: 'file', sourceKind: 'file.changed', activeFiles: ['src/a.js'], project: 'engram', seq: 34 });
  assert.equal(file.accepted, true);
  assert.equal(file.changed, true);
});

test('stepCount counts every validated step, including explicit stepIds, abstain, reuse and no compute; invalid options do not count', () => {
  const field = new SemanticField();
  assert.equal(field.status().stepCount, 0);
  assert.throws(() => field.step({ stepId: '   ' }), /stepId/);
  assert.throws(() => field.step({ compute: 'not-a-function' }), /compute/);
  assert.throws(() => field.step(42), /plain object/);
  assert.equal(field.status().stepCount, 0, 'validation errors must not count');

  const abstain = field.step({ stepId: 'explicit-abstain' });
  assert.equal(abstain.status, 'abstain');
  assert.equal(field.status().stepCount, 1);

  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '统计全部步', seq: 1 });
  let calls = 0;
  const first = field.step({ stepId: 'explicit-ok', compute: () => { calls += 1; return { ok: true }; } });
  assert.equal(first.status, 'ok');
  assert.equal(first.stepId, 'explicit-ok');
  assert.equal(calls, 1);
  assert.equal(field.status().stepCount, 2, 'caller-supplied stepId counts');

  const reused = field.step({ compute: () => { calls += 1; return { ok: false }; } });
  assert.equal(reused.reused, true);
  assert.equal(reused.computed, false);
  assert.equal(reused.stepId, 'semantic-step:3');
  assert.equal(calls, 1);
  assert.equal(field.status().stepCount, 3, 'cache reuse counts');

  const noCompute = field.step();
  assert.equal(noCompute.stepId, 'semantic-step:4');
  assert.equal(noCompute.status, 'ok');
  assert.equal(field.status().stepCount, 4, 'step without compute counts');
});

test('continuation detection skips and folds long leading whitespace before extracting the bounded trigger; long sentences still update', () => {
  const field = new SemanticField();
  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复登录流程', seq: 1 });
  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', projectId: 'engram', taskId: 'M3', activeFiles: ['login.js'], entities: ['登录'], seq: 2 });
  field.observe({ kind: 'tool.result', actorRole: 'tool', sourceKind: 'tool.result', toolName: 'pwsh', text: 'node --test 通过', seq: 3 });
  const base = field.step({ compute: () => ({ plan: 'keep-focus' }) });
  assert.equal(base.status, 'ok');

  let seq = 4;
  for (const blank of [' '.repeat(600), '\t'.repeat(600), '\u3000'.repeat(600)]) {
    const receipt = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: blank + '继续', seq });
    seq += 1;
    assert.equal(receipt.accepted, true);
    assert.equal(receipt.continuation, true, JSON.stringify(blank.slice(0, 1)) + ' prefix');
    assert.equal(receipt.fallbackUsed, true);
    assert.equal(receipt.changed, false);
    assert.equal(receipt.snapshotHash, base.snapshotHash);
    const rolled = field.step({ compute: () => { throw new Error('must not compute'); } });
    assert.equal(rolled.reused, true);
    assert.equal(rolled.computed, false);
    assert.equal(rolled.result, base.result);
    assert.equal(rolled.snapshot.latestUserIntent, '修复登录流程');
    assert.equal(rolled.snapshot.project, 'engram');
    assert.equal(rolled.snapshot.task, 'M3');
    assert.equal(rolled.snapshot.latestToolFocus, 'pwsh: node --test 通过');
    assert.deepEqual(rolled.snapshot.activeFiles, ['login.js']);
    assert.deepEqual(rolled.snapshot.entities, ['登录']);
  }

  const longer = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: ' '.repeat(600) + '继续修复索引 bug', seq });
  assert.equal(longer.accepted, true);
  assert.equal(longer.continuation, false);
  assert.equal(longer.fallbackUsed, false);
  assert.equal(longer.changed, true);
  const updated = field.step();
  assert.equal(updated.snapshot.latestUserIntent, '继续修复索引 bug');
  assert.equal(updated.snapshot.project, 'engram');
  assert.equal(updated.snapshot.task, 'M3');
});

test('continuation detection bounds raw work to 2112 UTF-16 units before normalize; oversized prefixes do not trigger or clear focus', () => {
  const field = new SemanticField();
  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复登录流程', seq: 1 });
  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', projectId: 'engram', taskId: 'M3', seq: 2 });
  const base = field.step();
  assert.equal(base.status, 'ok');

  // Deterministic work-bound probe: instrument the built-in normalize to record the largest
  // receiver it is called with. The hostile 5M string must be cut to the raw window first.
  const originalNormalize = String.prototype.normalize;
  let maxNormalizeInput = 0;
  let normalizeCalls = 0;
  String.prototype.normalize = function (...args) {
    normalizeCalls += 1;
    if (this.length > maxNormalizeInput) maxNormalizeInput = this.length;
    return originalNormalize.apply(this, args);
  };
  try {
    const huge = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: 'x'.repeat(5_000_000), seq: 3 });
    assert.equal(huge.accepted, true);
    assert.equal(huge.continuation, false, '5M text must not be mistaken for a continuation');
    assert.equal(huge.fallbackUsed, false);
    assert.ok(normalizeCalls >= 1, 'normalization must still run for the bounded candidate and source tokens');
    assert.equal(maxNormalizeInput, 2112, 'NFKC must only ever see the bounded raw window');
  } finally {
    String.prototype.normalize = originalNormalize;
  }

  // A 2000-blank prefix still fits inside the 2112-unit window and is recognized after folding.
  const within = new SemanticField();
  within.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复登录流程', seq: 1 });
  within.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', projectId: 'engram', taskId: 'M3', seq: 2 });
  const baseHash = within.status().snapshotHash;
  const fits = within.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: ' '.repeat(2000) + '接着做', seq: 3 });
  assert.equal(fits.continuation, true);
  assert.equal(fits.fallbackUsed, true);
  assert.equal(fits.changed, false);
  assert.equal(fits.snapshotHash, baseHash);
  const withinFocus = within.step();
  assert.equal(withinFocus.snapshot.project, 'engram');
  assert.equal(withinFocus.snapshot.task, 'M3');

  // Beyond the raw window the trigger is truncated away: no heuristic guess, focus stays intact.
  const outside = new SemanticField();
  outside.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复登录流程', seq: 1 });
  outside.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', projectId: 'engram', taskId: 'M3', seq: 2 });
  const outsideBase = outside.status().snapshotHash;
  const tooFar = outside.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: ' '.repeat(2112) + '接着做', seq: 3 });
  assert.equal(tooFar.accepted, true);
  assert.equal(tooFar.continuation, false);
  assert.equal(tooFar.fallbackUsed, false);
  assert.equal(tooFar.changed, false);
  assert.equal(tooFar.snapshotHash, outsideBase);
  const outsideFocus = outside.step();
  assert.equal(outsideFocus.snapshot.latestUserIntent, '修复登录流程');
  assert.equal(outsideFocus.snapshot.project, 'engram');
  assert.equal(outsideFocus.snapshot.task, 'M3');
});

test('truthy injection flags and explicit empty or non-string actorRole fail closed; omitted actorRole and falsy flags keep their legacy path', () => {
  const field = new SemanticField();
  field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复登录流程', seq: 1 });
  const baseline = field.step();
  const baseHash = baseline.snapshotHash;

  for (const marker of [
    { injected: 1 }, { injected: 'yes' }, { injected: {} }, { injected: 'false' },
    { selfInjected: 1 }, { selfInjected: 'true' }, { isInjection: 1 }, { isInjection: [true] },
  ]) {
    const receipt = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '注入的新内容', seq: 99, ...marker });
    assert.equal(receipt.status, 'ignored', JSON.stringify(marker));
    assert.equal(receipt.accepted, false);
    assert.equal(receipt.reason, 'self-injected');
    assert.equal(receipt.changed, false);
  }

  for (const roleFields of [
    { actorRole: '' }, { actorRole: '   ' }, { role: '' }, { actorRole: 7 }, { actorRole: null },
    { actorRole: {} }, { actorRole: true }, { actorRole: {}, role: 'user' }, { actorRole: '', role: 'user' },
  ]) {
    const receipt = field.observe({ kind: 'user.message', sourceKind: 'conversation', text: '来源不可判定', seq: 98, ...roleFields });
    assert.equal(receipt.status, 'ignored', JSON.stringify(roleFields));
    assert.equal(receipt.accepted, false);
    assert.equal(receipt.reason, 'source-not-allowlisted');
    assert.equal(receipt.changed, false);
  }
  assert.equal(field.step().snapshotHash, baseHash, 'ignored events never change the field');
  assert.deepEqual(field.step().snapshot.sourceSeqRange, { from: 1, to: 1 }, 'ignored events never advance seq');

  // Negative controls: only truthy flags are self-injected; falsy flags do not exclude a valid user
  // event. An omitted actorRole/role remains the documented direct-structured-call path.
  const falsy = field.observe({ kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '合法用户内容', seq: 2, injected: 0, selfInjected: false, isInjection: null });
  assert.equal(falsy.accepted, true);
  assert.equal(falsy.changed, true);
  const omitted = field.observe({ kind: 'user.message', sourceKind: 'conversation', text: '省略角色用户内容', seq: 3 });
  assert.equal(omitted.accepted, true);
  assert.equal(omitted.changed, true);
});

test('indexEngine exposes semantic methods on the prototype, unchanged exports, strict dependencies, and explicit paused state', async (t) => {
  const expectedExports = ['INDEX_ENGINE_SERVICE', 'INDEX_SWITCHES', 'IndexEngine', 'IndexEngineError', 'indexEnginePlugin', 'registerIndexDefinition'].sort();
  assert.deepEqual(Object.keys(publicRoot).sort(), expectedExports);
  assert.equal(Object.hasOwn(publicRoot, 'SemanticField'), false);
  assert.equal(INDEX_ENGINE_METHODS.length, 16);
  assert.deepEqual(Object.getOwnPropertyNames(IndexEngine.prototype).sort(), ['constructor', ...INDEX_ENGINE_METHODS].sort());

  const storeStub = { exec() {}, run() {}, all() {} };
  const graphStub = { listNodes() { return []; }, listEdges() { return []; }, getNode() { return null; } };
  const embeddingStub = { embed() { return { modelId: 'stub', dimension: 1, vector: [1] }; }, status() { return { available: true }; } };
  const switchesStub = { isEnabled() { return true; } };
  const invalidDependency = (error) => error instanceof IndexEngineError && error.code === 'INDEX_INVALID';
  assert.throws(() => new IndexEngine({}), invalidDependency, 'missing store');
  assert.throws(() => new IndexEngine({ store: storeStub }), invalidDependency, 'missing graph');
  assert.throws(() => new IndexEngine({ store: storeStub, graph: graphStub }), invalidDependency, 'missing embedding');
  assert.throws(() => new IndexEngine({ store: storeStub, graph: graphStub, embedding: embeddingStub }), invalidDependency, 'missing switches');
  assert.throws(() => new IndexEngine({ store: storeStub, graph: graphStub, embedding: embeddingStub, switches: switchesStub }), invalidDependency, 'missing contentFs');

  const { index, switches, store } = await boot(t);
  assert.ok(index, 'indexEngine service is provided when mandatory dependencies are available');
  for (const name of ['semanticObserve', 'semanticStep', 'semanticStatus']) {
    assert.equal(Object.hasOwn(index, name), false, name + ' must not be an instance own property');
    const descriptor = Object.getOwnPropertyDescriptor(IndexEngine.prototype, name);
    assert.ok(descriptor, name + ' must be on the prototype');
    assert.equal(typeof descriptor.value, 'function', name);
    assert.equal(descriptor.enumerable, false, name + ' enumerable');
    assert.equal(descriptor.writable, true, name + ' writable');
    assert.equal(descriptor.configurable, true, name + ' configurable');
    assert.equal(index[name], IndexEngine.prototype[name], name + ' resolves to the prototype method');
  }

  const ready = index.semanticStatus();
  assert.equal(ready.status, 'ready');
  assert.equal(ready.state, 'ready');
  assert.equal(ready.enabled, true);
  assert.equal(ready.available, true);
  assert.equal(ready.version, SEMANTIC_FIELD_VERSION);
  assert.equal(ready.hasSemantic, false);
  assert.equal(ready.snapshotHash, null);
  assert.equal(ready.sourceSeqRange, null);
  assert.equal(ready.code, undefined);
  assert.deepEqual(ready.limits, SEMANTIC_FIELD_LIMITS);
  assert.equal(Object.isFrozen(ready), true);
  const indexPathDocsBefore = store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n;

  const observed = index.semanticObserve({
    kind: 'user.message', actorRole: 'user', sourceKind: 'conversation', text: '修复语义场服务面',
    projectId: 'engram', taskId: 'M3a', seq: 11,
  });
  assert.equal(observed.accepted, true);
  assert.equal(observed.changed, true);
  assert.match(observed.snapshotHash, /^[0-9a-f]{64}$/);
  assert.equal(index.semanticStatus().hasSemantic, true);
  assert.equal(index.semanticStatus().snapshotHash, observed.snapshotHash);
  assert.equal(store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n, indexPathDocsBefore,
    'semanticObserve must not search, embed or write the derived index');

  let calls = 0;
  const compute = (snapshot) => { calls += 1; return Object.freeze({ chosenProject: snapshot.project, hash: snapshot.snapshotHash }); };
  const first = index.semanticStep({ compute });
  assert.equal(first.status, 'ok');
  assert.equal(first.computed, true);
  assert.equal(first.reused, false);
  assert.equal(calls, 1);
  assert.equal(first.snapshot.project, 'engram');
  assert.equal(first.snapshot.task, 'M3a');
  assert.equal(first.snapshot.latestUserIntent, '修复语义场服务面');
  assert.equal(first.snapshot.queryText, '修复语义场服务面');
  assert.match(first.stepId, /^semantic-step:\d+$/);
  const second = index.semanticStep({ compute });
  assert.equal(second.reused, true);
  assert.equal(second.computed, false);
  assert.equal(calls, 1);
  assert.equal(second.result, first.result);
  assert.notEqual(second.stepId, first.stepId);
  assert.equal(index.semanticStatus().stepCount, 2);

  switches.setEnabled('retrieval.index', false);
  const pausedStatus = index.semanticStatus();
  assert.equal(pausedStatus.status, 'paused');
  assert.equal(pausedStatus.state, 'paused');
  assert.equal(pausedStatus.enabled, false);
  assert.equal(pausedStatus.available, false);
  assert.equal(pausedStatus.code, 'INDEX_FEATURE_DISABLED');
  assert.equal(pausedStatus.reason, 'retrieval.index is disabled');
  assert.equal(pausedStatus.hasSemantic, true);
  assert.equal(pausedStatus.snapshotHash, observed.snapshotHash);
  const pausedStep = index.semanticStep({ compute });
  assert.equal(pausedStep.status, 'paused');
  assert.equal(pausedStep.state, 'paused');
  assert.equal(pausedStep.enabled, false);
  assert.equal(pausedStep.code, 'INDEX_FEATURE_DISABLED');
  assert.equal(pausedStep.reason, 'retrieval.index is disabled');
  assert.equal(pausedStep.snapshot, null);
  assert.equal(pausedStep.snapshotHash, null);
  assert.equal(pausedStep.reused, false);
  assert.equal(pausedStep.computed, false);
  assert.equal(pausedStep.result, null);
  assert.equal(calls, 1, 'paused semanticStep must not call compute');
  assert.equal(index.semanticStatus().stepCount, 2, 'paused semanticStep never enters SemanticField.step');

  const maintained = index.semanticObserve({
    kind: 'user.message', actorRole: 'user', sourceKind: 'conversation',
    projectId: 'engram', taskId: 'M3a', text: '暂停时仍维护语义场', seq: 12,
  });
  assert.equal(maintained.accepted, true);
  assert.equal(maintained.changed, true);
  assert.notEqual(maintained.snapshotHash, observed.snapshotHash);
  assert.equal(index.semanticStatus().status, 'paused');
  assert.equal(index.semanticStatus().sourceSeqRange.to, 12);

  switches.setEnabled('retrieval.index', true);
  const recovered = index.semanticStep({ compute });
  assert.equal(recovered.status, 'ok');
  assert.equal(recovered.computed, true);
  assert.equal(recovered.reused, false);
  assert.equal(calls, 2);
  assert.equal(recovered.snapshot.latestUserIntent, '暂停时仍维护语义场');
  assert.equal(recovered.snapshot.project, 'engram');
  assert.equal(index.semanticStatus().stepCount, 3);
  assert.equal(index.semanticStatus().status, 'ready');
});
