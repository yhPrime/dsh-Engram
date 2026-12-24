// plan: M2c-2a built-in deterministic hot rules and the optional inline event text bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createKernel } from '../../../engram-kernel/src/index.js';
import { sqliteStorePlugin } from '../../sqlite-store/src/index.js';
import { SqliteStore } from '../../sqlite-store/src/store.js';
import { featureSwitchHubPlugin } from '../../feature-switch-hub/src/index.js';
import {
  AutoProductionRuntime, autoProductionPlugin, AUTO_PRODUCTION_SERVICE, normalizeCanonicalEvent,
  builtinHotRulesExtractor, extractBuiltinHotRules,
  BUILTIN_HOT_RULES_EXTRACTOR_ID, BUILTIN_HOT_RULES_POLICY_VERSION,
} from '../src/index.js';

const BASE_TIME = Date.parse('2026-12-24T12:00:00.000Z');
const switchesFor = (flag) => ({ isEnabled() { return flag.value; } });
const mkRoot = (t, prefix = 'engram-m2c2a-') => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }); } catch { /* best effort */ } });
  return root;
};
const makeEvent = (sessionId, seq, overrides = {}) => ({
  eventId: sessionId + ':' + seq,
  occurredAt: new Date(BASE_TIME + seq * 1000).toISOString(),
  kind: 'user.message', actorRole: 'user', payloadRef: 'pre-step:inline:' + sessionId + ':' + seq,
  projectId: null, taskId: null, turnId: null, sourceKind: 'conversation', ...overrides,
});

test('built-in hot rules parse explicit remember/correct/forget in Chinese and English into memory candidates only', () => {
  assert.equal(BUILTIN_HOT_RULES_EXTRACTOR_ID, 'builtin-hot-rules');
  assert.equal(BUILTIN_HOT_RULES_POLICY_VERSION, 'hot-rules-v0');
  assert.equal(builtinHotRulesExtractor.id, BUILTIN_HOT_RULES_EXTRACTOR_ID);
  assert.equal(builtinHotRulesExtractor.policyVersion, BUILTIN_HOT_RULES_POLICY_VERSION);
  const one = (operation, text, target) => {
    const items = extractBuiltinHotRules({ eventId: 'rules:1', text });
    assert.equal(items.length, 1, text);
    assert.deepEqual(items[0], {
      kind: 'memory', operation, data: { text: target, kind: 'preference' },
      sourceRefs: ['rules:1'], extractor: 'builtin-hot-rules', policyVersion: 'hot-rules-v0',
    }, text);
  };
  one('remember', '记住：用户喝茶 m2c2atearemember', '用户喝茶 m2c2atearemember');
  one('remember', '记住 用户喝绿茶 m2c2agreentea', '用户喝绿茶 m2c2agreentea');
  one('remember', '请记住：用户喝乌龙茶。', '用户喝乌龙茶');
  one('remember', 'Remember: my favorite tea is oolong.', 'my favorite tea is oolong');
  one('remember', 'Please remember that my favorite tea is puerh.', 'my favorite tea is puerh');
  one('remember', 'REMEMBER: uppercase works', 'uppercase works');
  one('correct', '更正为：用户喝咖啡 m2c2acoffeeone', '用户喝咖啡 m2c2acoffeeone');
  one('correct', '更正 用户喝拿铁 m2c2alatte', '用户喝拿铁 m2c2alatte');
  one('correct', '改成 用户喝美式 m2c2aamericano', '用户喝美式 m2c2aamericano');
  one('correct', '改成：用户喝卡布奇诺 m2c2acap', '用户喝卡布奇诺 m2c2acap');
  one('correct', '请改正为用户喝黑咖啡 m2c2ablack', '用户喝黑咖啡 m2c2ablack');
  one('correct', 'Correct: user drinks coffee', 'user drinks coffee');
  one('correct', 'Correct that to user drinks coffee.', 'user drinks coffee');
  // P2-1 literal regression: the "to:" belongs to the command, not to the stored target.
  one('correct', 'Correct that to: user drinks coffee', 'user drinks coffee');
  one('correct', 'Correct this to: user drinks oat milk', 'user drinks oat milk');
  one('correct', 'Correct it to: user drinks tea', 'user drinks tea');
  one('correct', 'please correct this to: user drinks green tea', 'user drinks green tea');
  one('forget', '忘记：用户喝茶 m2c2aforgettea', '用户喝茶 m2c2aforgettea');
  one('forget', '忘记 用户喝牛奶 m2c2amilk', '用户喝牛奶 m2c2amilk');
  one('forget', '忘掉 用户喝咖啡 m2c2aforgetcoffee', '用户喝咖啡 m2c2aforgetcoffee');
  one('forget', '忘掉 用户喝茶 m2c2aforgettea2', '用户喝茶 m2c2aforgettea2');
  one('forget', 'Forget: user drinks tea', 'user drinks tea');
  one('forget', 'Please forget about user drinks coffee.', 'user drinks coffee');

  // P1-1 literal regression: bare Chinese narration with no instruction separator is never a
  // forget command. Space/punctuation-separated explicit forms above stay positive.
  for (const text of [
    '忘记带伞', '忘掉带伞', '忘记买牛奶', '忘掉开会', '忘记带伞了', '忘掉带伞了',
    'Correct to: user drinks coffee', 'Correct to：user drinks coffee',
  ]) assert.deepEqual(extractBuiltinHotRules({ eventId: 'rules:0', text }), [], 'must be zero: ' + text);
  for (const text of [
    '继续', '今天天气怎么样？', 'Do you remember my favorite tea?', 'I forgot my umbrella.',
    '改天见', 'Correct me if I am wrong.', '忘记带伞了', '记住了吗',
    'remember', '记住', '记住：', 'forget it', 'Forget about it.', '记住：<relevant-memories>noise</relevant-memories>',
    '记住：<available_skills>noise</available_skills>', 'forget：那个', '忘记：这个', '忘记：它', '忘掉：这件事',
    '记住：   ', '今天提醒我买茶',
  ]) assert.deepEqual(extractBuiltinHotRules({ eventId: 'rules:2', text }), [], 'must not match: ' + text);
  assert.deepEqual(extractBuiltinHotRules(null), []);
  assert.deepEqual(extractBuiltinHotRules({ text: '记住：无事件 id' }), []);
  assert.deepEqual(builtinHotRulesExtractor.extractHot({ eventId: 'rules:3', text: '记住：用户喝茶' }).length, 1);
  assert.deepEqual(builtinHotRulesExtractor.extract({ mode: 'cold', eventId: 'rules:3', text: '记住：用户喝茶' }), []);
  assert.equal(builtinHotRulesExtractor.extract({ mode: 'hot', eventId: 'rules:3', text: '记住：用户喝茶' }).length, 1);
});

test('P1-1/P2-1 literal regression table: reviewer failing literals and their neighbors are pinned', () => {
  // Reviewer probe-hot-rules HR2/HR9 literal: bare Chinese forget narration must stay zero.
  for (const text of [
    '忘记带伞', '忘掉带伞', '忘记带伞了', '忘掉带伞了', '忘记买牛奶', '忘掉开会',
    '忘记：那个', '忘记：这个', '忘记：它', '忘掉：这件事', 'forget：那个',
  ]) assert.deepEqual(extractBuiltinHotRules({ eventId: 'literal:zero', text }), [], 'zero: ' + text);
  // Explicit separator/whitespace Chinese forget forms remain positive; 忘掉 用户喝茶 is pinned positive by this suite.
  for (const [text, operation, target] of [
    ['忘记：用户喝茶 probe-forget-tea', 'forget', '用户喝茶 probe-forget-tea'],
    ['忘记 用户喝牛奶 probe-forget-milk', 'forget', '用户喝牛奶 probe-forget-milk'],
    ['忘掉 用户喝咖啡 probe-forget-coffee', 'forget', '用户喝咖啡 probe-forget-coffee'],
    ['忘掉 用户喝茶 m2c2aforgettea2', 'forget', '用户喝茶 m2c2aforgettea2'],
    ['Correct that to: user drinks coffee', 'correct', 'user drinks coffee'],
    ['Correct this to: user drinks coffee', 'correct', 'user drinks coffee'],
    ['Correct it to: user drinks coffee', 'correct', 'user drinks coffee'],
    ['please correct this to: user drinks tea', 'correct', 'user drinks tea'],
  ]) {
    const out = extractBuiltinHotRules({ eventId: 'literal:one', text });
    assert.equal(out.length, 1, text);
    assert.equal(out[0].operation, operation, text);
    assert.equal(out[0].data.text, target, text);
  }
  // P2-1: bare "Correct to: X" must stay zero; only the that/this/it forms strip the command "to:".
  for (const text of ['Correct to: user drinks coffee', 'correct to: user drinks coffee', 'Correct to：user drinks coffee']) {
    assert.deepEqual(extractBuiltinHotRules({ eventId: 'literal:zero', text }), [], 'zero: ' + text);
  }
});

test('real kernel with the default built-in extractor persists remember/correct/forget candidates with fixed attribution and ignores unrelated text and cold default', async (t) => {
  const root = mkRoot(t);
  const kernel = createKernel();
  t.after(async () => { try { await kernel.dispose(); } catch { /* disposed */ } });
  for (const [plugin, config] of [[sqliteStorePlugin, { dataRoot: root }], [featureSwitchHubPlugin, undefined], [autoProductionPlugin, undefined]]) {
    const handle = config === undefined ? kernel.plugin(plugin) : kernel.plugin(plugin, config);
    await handle.whenReady();
  }
  const auto = kernel.ctx.get(AUTO_PRODUCTION_SERVICE);
  assert.deepEqual(auto.status().extractor, { id: 'builtin-hot-rules', noop: false, policyVersion: 'hot-rules-v0' });
  const events = [
    makeEvent('m2c2a', 1, { text: '记住：用户喝茶 m2c2ahotruntime' }),
    makeEvent('m2c2a', 2, { text: '更正为：用户喝咖啡 m2c2ahotcoffee' }),
    makeEvent('m2c2a', 3, { text: '忘记：用户喝茶 m2c2ahotforget' }),
    makeEvent('m2c2a', 4, { text: '今天天气真不错 m2c2aunrelated' }),
    makeEvent('m2c2a', 5, { text: '忘记带伞' }),
  ];
  for (const event of events) auto.observe(event);
  auto.enqueueHot({ sessionId: 'm2c2a', throughSeq: 5 });
  const report = await auto.flushHot();
  assert.equal(report.status, 'ok');
  assert.equal(report.processed, 5);
  assert.equal(report.done, 5);
  assert.equal(report.candidates, 3);
  assert.equal(report.errors.length, 0);
  const rows = kernel.ctx.get('sqliteStore').all(
    'SELECT candidate_id, event_id, kind, operation, data_json, canonical_key, source_refs_json, extractor, policy_version FROM engram_auto_candidates ORDER BY seq ASC',
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => [row.event_id, row.kind, row.operation, row.extractor, row.policy_version]), [
    ['m2c2a:1', 'memory', 'remember', 'builtin-hot-rules', 'hot-rules-v0'],
    ['m2c2a:2', 'memory', 'correct', 'builtin-hot-rules', 'hot-rules-v0'],
    ['m2c2a:3', 'memory', 'forget', 'builtin-hot-rules', 'hot-rules-v0'],
  ]);
  assert.deepEqual(JSON.parse(rows[0].data_json), { text: '用户喝茶 m2c2ahotruntime', kind: 'preference' });
  assert.deepEqual(JSON.parse(rows[1].data_json), { text: '用户喝咖啡 m2c2ahotcoffee', kind: 'preference' });
  assert.deepEqual(JSON.parse(rows[2].data_json), { text: '用户喝茶 m2c2ahotforget', kind: 'preference' });
  assert.deepEqual(JSON.parse(rows[0].source_refs_json), ['m2c2a:1']);
  assert.match(rows[0].canonical_key, /^auto:[0-9a-f]{64}$/);
  const storedEvents = kernel.ctx.get('sqliteStore').all('SELECT event_id, event_text FROM engram_auto_events ORDER BY seq ASC');
  assert.deepEqual(storedEvents.map((row) => [row.event_id, row.event_text]), [
    ['m2c2a:1', '记住：用户喝茶 m2c2ahotruntime'],
    ['m2c2a:2', '更正为：用户喝咖啡 m2c2ahotcoffee'],
    ['m2c2a:3', '忘记：用户喝茶 m2c2ahotforget'],
    ['m2c2a:4', '今天天气真不错 m2c2aunrelated'],
    ['m2c2a:5', '忘记带伞'],
  ]);

  auto.observe(makeEvent('m2c2a', 6, { text: '记住：冷事件 m2c2acoldignored' }));
  const cold = await auto.runCold({ trigger: 'manual', limit: 10 });
  assert.equal(cold.status, 'ok');
  assert.equal(cold.processed, 1);
  assert.equal(cold.done, 1);
  assert.equal(cold.candidates, 0, 'the default built-in extractor emits nothing on the cold path');
  assert.equal(kernel.ctx.get('sqliteStore').get('SELECT COUNT(*) AS n FROM engram_auto_candidates').n, 3);
  assert.equal(auto.getCursor('m2c2a'), 6);
});

test('an injected extractor still overrides the built-in default and stamps its own id/policy', async (t) => {
  const root = mkRoot(t);
  const store = new SqliteStore({ dataRoot: root });
  t.after(() => { try { store.close(); } catch { /* closed */ } });
  const flag = { value: true };
  const extractor = { id: 'custom-override', policyVersion: 'custom-policy', extractHot(context) { return [{ kind: 'memory', operation: 'remember', data: { text: 'custom candidate', kind: 'preference' }, sourceRefs: [context.eventId] }]; } };
  const runtime = new AutoProductionRuntime({ store, switches: switchesFor(flag), extractor, now: () => BASE_TIME });
  assert.deepEqual(runtime.status().extractor, { id: 'custom-override', noop: false, policyVersion: 'custom-policy' });
  runtime.observe(makeEvent('override', 1, { text: '记住：用户喝茶 m2c2aoverridden' }));
  runtime.enqueueHot({ sessionId: 'override', throughSeq: 1 });
  const report = await runtime.flushHot();
  assert.equal(report.candidates, 1);
  const row = store.get('SELECT data_json, extractor, policy_version FROM engram_auto_candidates');
  assert.deepEqual(JSON.parse(row.data_json), { text: 'custom candidate', kind: 'preference' });
  assert.equal(row.extractor, 'custom-override');
  assert.equal(row.policy_version, 'custom-policy');
});

test('inline event text is validated, bounded and omitted for metadata-only events; old event tables gain event_text in place', async (t) => {
  const plain = normalizeCanonicalEvent(makeEvent('text', 1, { text: '记住：用户喝茶 m2c2atext' }));
  assert.equal(plain.text, '记住：用户喝茶 m2c2atext');
  const metadataOnly = normalizeCanonicalEvent(makeEvent('text', 1));
  assert.equal(Object.hasOwn(metadataOnly, 'text'), false);
  assert.equal(Object.hasOwn(normalizeCanonicalEvent(makeEvent('text', 1, { text: '   ' })), 'text'), false);
  assert.throws(() => normalizeCanonicalEvent(makeEvent('text', 1, { text: 'x'.repeat(16001) })), (error) => error && error.code === 'AUTO_EVENT_INVALID');
  assert.throws(() => normalizeCanonicalEvent(makeEvent('text', 1, { text: 'bad\u0001text' })), (error) => error && error.code === 'AUTO_EVENT_INVALID');
  assert.throws(() => normalizeCanonicalEvent(makeEvent('text', 1, { text: 42 })), (error) => error && error.code === 'AUTO_EVENT_INVALID');
  assert.equal(normalizeCanonicalEvent(makeEvent('text', 2, { text: 'line1\nline2\tok' })).text, 'line1\nline2\tok');

  const root = mkRoot(t, 'engram-m2c2a-migrate-');
  const store = new SqliteStore({ dataRoot: root });
  t.after(() => { try { store.close(); } catch { /* closed */ } });
  // Simulate an M2a database whose engram_auto_events table predates the inline event_text column.
  store.exec(`CREATE TABLE engram_auto_events (
    event_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, seq INTEGER NOT NULL CHECK (seq >= 1),
    occurred_at TEXT NOT NULL, kind TEXT NOT NULL, actor_role TEXT NOT NULL, payload_ref TEXT NOT NULL,
    project_id TEXT, task_id TEXT, turn_id TEXT, source_kind TEXT NOT NULL, event_hash TEXT NOT NULL,
    ingested_at TEXT NOT NULL, UNIQUE (session_id, seq)
  )`);
  const flag = { value: true };
  const runtime = new AutoProductionRuntime({ store, switches: switchesFor(flag), now: () => BASE_TIME });
  runtime.observe(makeEvent('migrated', 1, { text: '记住：迁移后可抽取 m2c2amigrated' }));
  runtime.enqueueHot({ sessionId: 'migrated', throughSeq: 1 });
  const report = await runtime.flushHot();
  assert.equal(report.candidates, 1);
  const columns = store.all('PRAGMA table_info(engram_auto_events)').map((column) => column.name);
  assert.ok(columns.includes('event_text'));
  assert.equal(store.get('SELECT event_text FROM engram_auto_events WHERE event_id = ?', 'migrated:1').event_text, '记住：迁移后可抽取 m2c2amigrated');
  assert.deepEqual(JSON.parse(store.get('SELECT data_json FROM engram_auto_candidates').data_json), { text: '迁移后可抽取 m2c2amigrated', kind: 'preference' });
});
