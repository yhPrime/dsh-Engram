import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { openWriterConnection, openReadOnly } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openMeterRuntime } from '../persistence/meter-runtime.js';
import { createRealTokenizer, TOKENIZER_ID } from '../continuity/tokenizer.js';
import { createMeterObserver, normalizeReportedUsage, classifyReportedUsage, classifyDurableAssistantUsage, REAL_TOKENIZER_REGISTRATION } from '../continuity/meter-observer.js';
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js';
import { normalizeUsage } from '../../channel/host.mjs';
const sha = (text) => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');
const SESSION = 'sess-meter-observer';
function makeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-meter-observer-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'meter-observer-test', now: () => Date.parse('2026-12-19T02:00:00.000Z') });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'meter-observer-test', schemaVersion: 1, previousBackend: 'legacy', activatedAt: '2026-12-19T02:00:00.000Z' });
  return dir;
}
test('METER-OBSERVER-01 usage classification is strict; missing is unknown, never zero, and copies are never added twice', () => {
  const full = { inputTokens: 822, outputTokens: 315, cacheReadTokens: 12032, cacheWriteTokens: 0, totalTokens: 13169 };
  assert.deepEqual(normalizeReportedUsage(full), { ok: true, usage: full });
  assert.deepEqual(normalizeReportedUsage({ inputTokens: 0, outputTokens: 0 }), { ok: true, usage: { inputTokens: 0, outputTokens: 0 } });
  for (const raw of [null, [], {}, { inputTokens: 1 }, { inputTokens: 1, outputTokens: 0, cacheReadTokens: '1' }, { inputTokens: 1, outputTokens: 0, cacheWriteTokens: -1 }, { inputTokens: 1.5, outputTokens: 0 }, { inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0, cacheReadTokens: 1 }, { inputTokens: 1, outputTokens: 1, reasoningTokens: 2 }, { inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, totalTokens: 15 }]) {
    assert.equal(normalizeReportedUsage(raw).ok, false, JSON.stringify(raw));
  }
  assert.equal(classifyReportedUsage(undefined).status, 'missing');
  assert.equal(classifyReportedUsage(null).status, 'missing');
  const data = { usage: full, stream: [{ type: 'chunk', time: 't', chunk: { type: 'text', text: 'hi' } }, { type: 'chunk', time: 't', chunk: { type: 'usage', usage: { ...full } } }] };
  const topAndStream = classifyDurableAssistantUsage(data); assert.equal(topAndStream.status, 'reported'); assert.deepEqual(topAndStream.usage, full);
  assert.equal(classifyDurableAssistantUsage({ stream: data.stream }).status, 'reported');
  assert.equal(classifyDurableAssistantUsage({ usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full, outputTokens: 316, totalTokens: 13170 } } }] }).status, 'malformed');
  assert.equal(classifyDurableAssistantUsage({}).status, 'missing');
  assert.equal(classifyDurableAssistantUsage(null).status, 'missing');
  assert.equal(classifyDurableAssistantUsage({ usage: null }).status, 'malformed');
});
test('METER-OBSERVER-01b optional usage buckets: absent, undefined and null mean unreported; present non-null values stay strict', () => {
  // Captured host/semantic-provider shape: normalizeUsage always emits
  // reasoningTokens: null when the provider did not report a reasoning split.
  const hostShape = { inputTokens: 575, outputTokens: 288, reasoningTokens: null, totalTokens: 1119 };
  assert.deepEqual(normalizeUsage({ inputTokens: 575, outputTokens: 288, totalTokens: 1119 }), hostShape);
  assert.deepEqual(normalizeReportedUsage(hostShape), { ok: true, usage: { inputTokens: 575, outputTokens: 288, totalTokens: 1119 } });
  assert.deepEqual(classifyReportedUsage(hostShape), { status: 'reported', usage: { inputTokens: 575, outputTokens: 288, totalTokens: 1119 }, rawUsage: hostShape });
  assert.deepEqual(classifyDurableAssistantUsage({ usage: { ...hostShape }, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: normalizeUsage({ inputTokens: 575, outputTokens: 288, totalTokens: 1119 }) } }] }).status, 'reported');

  const allOptionalNull = { inputTokens: 7, outputTokens: 3, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null, totalTokens: null };
  assert.deepEqual(normalizeReportedUsage(allOptionalNull), { ok: true, usage: { inputTokens: 7, outputTokens: 3 } });
  assert.equal(classifyReportedUsage(allOptionalNull).status, 'reported');
  assert.deepEqual(normalizeReportedUsage({ inputTokens: 7, outputTokens: 3, cacheReadTokens: undefined, cacheWriteTokens: undefined, reasoningTokens: undefined, totalTokens: undefined }), { ok: true, usage: { inputTokens: 7, outputTokens: 3 } });
  assert.deepEqual(normalizeReportedUsage({ inputTokens: 0, outputTokens: 0, reasoningTokens: null, totalTokens: null }), { ok: true, usage: { inputTokens: 0, outputTokens: 0 } });

  // A null bucket is absent; valid sibling buckets, including zero, survive unchanged.
  const mixed = { inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 0, reasoningTokens: null, totalTokens: 160 };
  assert.deepEqual(normalizeReportedUsage(mixed), { ok: true, usage: { inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 160 } });
  const mixedClassified = classifyReportedUsage(mixed);
  assert.equal(mixedClassified.status, 'reported');
  assert.deepEqual(mixedClassified.usage, { inputTokens: 100, outputTokens: 40, cacheReadTokens: 20, cacheWriteTokens: 0, totalTokens: 160 });
  assert.deepEqual(mixedClassified.rawUsage, mixed);

  for (const name of ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens', 'totalTokens']) {
    for (const value of ['12', -1, 1.5, Number.MAX_SAFE_INTEGER + 1, true, {}]) {
      const raw = { inputTokens: 10, outputTokens: 2, [name]: value };
      assert.equal(normalizeReportedUsage(raw).ok, false, name + '=' + String(value));
      assert.equal(classifyReportedUsage(raw).status, 'malformed', name + '=' + String(value));
    }
  }
  for (const name of ['inputTokens', 'outputTokens']) {
    const other = name === 'inputTokens' ? 'outputTokens' : 'inputTokens';
    for (const raw of [{ [other]: 1 }, { [other]: 1, [name]: null }, { [other]: 1, [name]: undefined }]) {
      assert.equal(normalizeReportedUsage(raw).ok, false, JSON.stringify(raw));
      assert.equal(classifyReportedUsage(raw).status, 'malformed', JSON.stringify(raw));
    }
  }

  // Optional nulls do not disable cross-counter contradiction checks.
  assert.equal(normalizeReportedUsage({ inputTokens: 10, outputTokens: 2, reasoningTokens: 3, totalTokens: null }).ok, false);
  assert.equal(normalizeReportedUsage({ inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4, reasoningTokens: null, totalTokens: 13 }).ok, false);
  assert.equal(normalizeReportedUsage({ inputTokens: Number.MAX_SAFE_INTEGER, outputTokens: 0, cacheReadTokens: 1, cacheWriteTokens: null, reasoningTokens: null, totalTokens: null }).ok, false);
});
test('METER-OBSERVER-01c successful semantic invocation with host-normalized null optionals durably records reported usage', async (t) => {
  const dataDir = makeDir(t);
  const actor = await openMeterRuntime({ dataDir, actor: 'meter-observer-usage-shape-test', actorId: 'meter-observer-usage-shape-test' });
  t.after(async () => { try { await actor.close(); } catch {} });
  const audits = [];
  const observer = createMeterObserver({ actor, tokenizer: { tokenizerId: 'meter-observer-shape-fixture', countTokens: () => 1 }, audit: (line) => audits.push(String(line)) });
  const invocationId = 'msi_observer_host_null_optionals_1';
  observer.recordSemanticMetadata({
    invocationId, provider: 'deepseek-official', model: 'deepseek-flash', status: 'ok', latencyMs: 12.5,
    startedAt: '2026-12-19T02:00:00.000Z', finishedAt: '2026-12-19T02:00:00.012Z',
    usage: normalizeUsage({ inputTokens: 575, outputTokens: 288, totalTokens: 1119 }),
  });
  await observer.whenIdle();
  await observer.close();
  const reader = openReadOnly(primaryDbPath(dataDir));
  let row;
  try {
    row = reader.prepare('SELECT status, outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens, total_tokens, raw_usage_hash FROM meter_semantic_invocations WHERE evidence_key=?').get(invocationId);
  } finally { reader.close(); }
  assert.ok(row, 'semantic invocation must be persisted');
  assert.equal(row.status, 'reported');
  assert.equal(row.outcome, 'success');
  assert.equal(row.input_tokens, 575);
  assert.equal(row.output_tokens, 288);
  assert.equal(row.cache_read_tokens, null);
  assert.equal(row.cache_write_tokens, null);
  assert.equal(row.reasoning_tokens, null);
  assert.equal(row.total_tokens, 1119);
  assert.match(row.raw_usage_hash, /^[0-9a-f]{64}$/);
  assert.ok(audits.some((line) => line.includes('usageStatus=reported') && line.includes('outcome=success')), audits.join('\n'));
  assert.equal(audits.some((line) => line.includes('usageStatus=malformed')), false, audits.join('\n'));
});
test('METER-OBSERVER-02 measured receipts and real dispatches count new material once; durable usage stays explicitly unbound; semantic is separate', async (t) => {
  const dataDir = makeDir(t);
  const actor = await openMeterRuntime({ dataDir, actor: 'meter-observer-test', actorId: 'meter-observer-test' });
  t.after(async () => { try { await actor.close(); } catch {} });
  const tokenizer = createRealTokenizer();
  await actor.meter.registerTokenizer(REAL_TOKENIZER_REGISTRATION);
  const audits = [];
  const observer = createMeterObserver({ actor, tokenizer, isAgentLoopRequest: (r) => r && r.measureMark === true, audit: (line) => audits.push(String(line)) });
  const text = '【忆痕·续接卡｜全量｜非用户新指令】目标：真实计量';
  const tokenCount = tokenizer.countTokens(text); assert.ok(tokenCount > 0);
  const receipt = await actor.meter.issueReceipt({ issuerEpoch: actor.meter.processEpoch, sessionId: SESSION, hostMessageId: 'm2-continuation-meter-1', slot: 'continuation_full', materialId: 'mat-meter-1', form: 'continuation-card', schemaVersion: 1, sourceKind: CONTINUATION_SOURCE_KIND, textSha256: sha(text), textBytes: Buffer.byteLength(text, 'utf8'), countState: 'measured', tokenizerId: TOKENIZER_ID, tokenCount });
  const message = { id: 'm2-continuation-meter-1', role: 'user', content: [{ type: 'text', text }], source: { kind: CONTINUATION_SOURCE_KIND } };
  let calls = 0; const marker = { stream: true };
  const returned = observer.onLlmStream({ measureMark: true, sessionId: SESSION, messages: [{ role: 'system', content: 'host' }, message, message] }, () => { calls++; return marker; });
  assert.equal(returned, marker); assert.equal(calls, 1);
  await observer.whenIdle();
  let injected = await actor.meter.summarizeInjection({ sessionId: SESSION });
  assert.equal(injected.observedDispatchCount, 1); assert.equal(injected.newReceiptCount, 1); assert.equal(injected.newCopyCount, 2); assert.equal(injected.newMeasuredPhysicalTokens, tokenCount * 2); assert.equal(injected.newMeasuredTokens, tokenCount); assert.equal(injected.unmeasuredNewReceiptCount, 0);
  const ordinary = {}; assert.equal(observer.onLlmStream({ mark: false, sessionId: SESSION, messages: [message] }, () => ordinary), ordinary); await observer.whenIdle(); assert.equal((await actor.meter.summarizeInjection({ sessionId: SESSION })).observedDispatchCount, 1);
  observer.onLlmStream({ measureMark: true, sessionId: SESSION, messages: [message] }, () => ({ ok: true })); await observer.whenIdle();
  injected = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.equal(injected.observedDispatchCount, 2); assert.equal(injected.newReceiptCount, 1); assert.equal(injected.newMeasuredTokens, tokenCount); assert.equal(injected.observedMaterialRows, 2);
  observer.onLlmStream({ measureMark: true, sessionId: SESSION, messages: [{...message, id: 'missing-receipt'}] }, () => ({ stillReturned: true })); await observer.whenIdle();
  assert.equal((await actor.meter.summarizeInjection({ sessionId: SESSION })).observedDispatchCount, 2); assert.ok(audits.some(x => /RECEIPT_MISSING|receipt/i.test(x) && /failed/i.test(x)));
  const full = { inputTokens: 822, outputTokens: 315, cacheReadTokens: 12032, cacheWriteTokens: 0, totalTokens: 13169 };
  const usageEvent = { type: 'assistant/message', seq: 20, data: { turn: 1, step: 1, usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full } } }] } };
  observer.onSessionEvent({ id: SESSION }, usageEvent); observer.onSessionEvent({ id: SESSION }, usageEvent);
  observer.onSessionEvent({ id: SESSION }, { type: 'assistant/message', seq: 21, data: { turn: 1, step: 2 } });
  observer.onSessionEvent({ id: SESSION }, { type: 'assistant/attempt', seq: 22, data: { usage: full, stream: [{ type: 'chunk', chunk: { type: 'usage', usage: { ...full, outputTokens: 316, totalTokens: 13170 } } }] } });
  observer.onSessionEvent({ id: SESSION }, { type: 'assistant/attempt', seq: 23, data: { usage: null } });
  observer.onSessionEvent({ id: SESSION }, { type: 'assistant/message', seq: 24, data: { stream: [{ type: 'chunk', chunk: { type: 'usage', usage: full } }] } });
  observer.onSessionEvent({ id: SESSION }, { type: 'assistant/message', seq: 25, data: { usage: full } });
  await observer.whenIdle();
  const beforeSemantic = await actor.meter.summarizeInjection({ sessionId: SESSION });
  assert.equal(beforeSemantic.observedDispatchCount, 2);
  let summary = await actor.meter.summary(); assert.equal(summary.counts.usageFacts, 6); assert.equal(summary.counts.semanticInvocations, 0);
  assert.equal(observer.stats.dispatches, 2); assert.equal(observer.stats.receivedUsage, 7); assert.equal(observer.stats.inflight, 0);
  const meta = { invocationId: 'msi_observer_test_1', provider: 'deepseek-official', model: 'deepseek-flash', status: 'ok', latencyMs: 87.5, startedAt: '2026-12-19T02:00:00.000Z', finishedAt: '2026-12-19T02:00:00.087Z', usage: { inputTokens: 561, outputTokens: 348, totalTokens: 909 } };
  observer.recordSemanticMetadata(meta); observer.recordSemanticMetadata({ ...meta, invocationId: '' }); await observer.whenIdle();
  summary = await actor.meter.summary(); assert.equal(summary.counts.semanticInvocations, 1);
  const afterSemantic = await actor.meter.summarizeInjection({ sessionId: SESSION }); assert.deepEqual(afterSemantic, beforeSemantic);
  await observer.close(); assert.equal(observer.closed, true);
});
