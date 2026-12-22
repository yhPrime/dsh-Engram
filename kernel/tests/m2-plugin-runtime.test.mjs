import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openEngramRuntime } from '../persistence/engram-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js';
import { getContinuityAssemblyTrace } from '../continuity/assembler.js';
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js';
import { normalizeWorkspaceKey } from '../continuity/bind.js';

const WS = 'C:\\Work\\M2Plugin';
const SESSION = 'sess-m2-plugin';
const T0 = '2026-12-19T02:00:00.000Z';
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-plugin-test', now: () => Date.parse(T0) });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'plugin-test-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-plugin-'));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function targetStub() {
  const handlers = new Map(); const target = { handlers, tools: { register() {} }, on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const at = list.indexOf(fn); if (at >= 0) list.splice(at, 1); }; } };
  return target;
}
function payload(turn, text) { return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } }, messages: [{ role: 'user', content: [{ type: 'text', text }] }], turn }; }
function decisionFor(text) { return { kind: 'accept', messages: [{ id: 'host-user', role: 'user', content: [{ type: 'text', text }], source: { kind: 'human-input' } }], systemPrompt: 'host-system' }; }
async function invokePreStep(target, turn, text) {
  const listeners = target.handlers.get('agent/pre-step') || [];
  let next = async () => decisionFor(text);
  for (const listener of [...listeners].reverse()) { const inner = next; next = () => listener(payload(turn, text), inner); }
  return await next();
}

test('M2-PLUGIN-RUNTIME: single pre-step owner, prepared only, no-op unchanged, compaction epoch replays full, cleanup releases all listeners/lock', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir);
  let epoch = 0;
  const events = () => [{ type: 'user/message', seq: 1, data: { id: 'seed', role: 'user', content: [{ type: 'text', text: 'seed' }], source: { kind: 'human-input' } } }, ...(epoch === 0 ? [] : [{ type: 'user/message', seq: 7, data: { id: 'checkpoint', role: 'user', content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'compact-checkpoint', compactionId: '11111111-2222-4333-8444-555555555555' } } }])];
  const ctx = { sessionQuery: { readSession: async () => ({ events: events() }) }, sessions: { get() { return undefined } } };
  const audits = [];
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'm2-plugin-test', isAgentLoopRequest: () => false, candidateProvider: async () => null, audit: (line) => audits.push(String(line)) });
  t.after(async () => { try { await handle.close(); } catch {} });
  assert.equal(handle.enabled, true); assert.equal(handle.semanticProviderAvailable, true); assert.equal(handle.initError, null);
  const target = targetStub(); const off = handle.register(target);
  const first = await invokePreStep(target, 1, '完成真实插件接线，只写隔离数据');
  assert.equal(first.kind, 'accept'); assert.equal(first.systemPrompt, 'host-system'); assert.equal(first.messages.length, 2);
  const card1 = first.messages[1]; assert.equal(card1.role, 'user'); assert.equal(card1.source.kind, CONTINUATION_SOURCE_KIND); assert.equal(card1.source.cardKind, 'full'); assert.equal(card1.source.contextEpoch, 'ctx-initial'); assert.equal(card1.source.sessionId, SESSION); assert.match(card1.content[0].text, /完成真实插件接线/);
  const trace1 = getContinuityAssemblyTrace(first); assert.equal(trace1.appended, true); assert.equal(trace1.outcome, 'appended'); assert.equal(trace1.delivery.state, 'prepared'); assert.equal(trace1.hostAcknowledged, false);
  assert.equal(first.messages[0].source.kind, 'human-input');
  await handle.whenIdle();
  assert.equal(handle.getJournal().pendingThreadIds().length, 0);

  const second = await invokePreStep(target, 2, '继续');
  assert.equal(second.messages.length, 1); const trace2 = getContinuityAssemblyTrace(second); assert.equal(trace2.appended, false); assert.equal(trace2.outcome, 'duplicate-revision');
  await handle.whenIdle();

  epoch = 1;
  const third = await invokePreStep(target, 3, '把它做完');
  assert.equal(third.messages.length, 2); const card3 = third.messages[1]; assert.equal(card3.source.kind, CONTINUATION_SOURCE_KIND); assert.equal(card3.source.cardKind, 'full'); assert.equal(card3.source.contextEpoch, 'cmp:11111111-2222-4333-8444-555555555555');
  const trace3 = getContinuityAssemblyTrace(third); assert.equal(trace3.appended, true); assert.notEqual(trace3.delivery.deliveryId, trace1.delivery.deliveryId); assert.equal(trace3.hostAcknowledged, false);
  await handle.whenIdle();
  const reader = openM2ReadIndex(dir); const deliveries = reader.withSnapshot((snap) => snap.ledger.listDeliveries({ sessionId: SESSION })); reader.close();
  const items = Array.isArray(deliveries) ? deliveries : deliveries.items; assert.equal(items.length, 2); assert.deepEqual(items.map((d) => d.state), ['prepared', 'prepared']);
  off(); assert.equal((target.handlers.get('agent/pre-step') || []).length, 0); assert.equal((target.handlers.get('llm/stream') || []).length, 0); assert.equal((target.handlers.get('session/event') || []).length, 0);
  await handle.close(); assert.equal(handle.closed, true);
  const reopened = await openEngramRuntime({ dataDir: dir, actor: 'm2-plugin-test', actorId: 'reopen-after-close' }); await reopened.close();
});

test('M2-PLUGIN-RUNTIME: legacy/missing store fails closed without legacy passive fallback', async (t) => {
  const dir = tempDir(t); const target = targetStub(); const audits = [];
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx: {}, candidateProvider: async () => null, audit: (line) => audits.push(String(line)) });
  assert.equal(handle.enabled, false); assert.equal(handle.initError && typeof handle.initError.message, 'string');
  const off = handle.register(target); assert.equal(target.handlers.size, 0); off(); await handle.close();
  assert.ok(audits.some((x) => /init failed closed/.test(x)));
});

test('M2-PLUGIN-TOOLS: official tools/result becomes verified evidence only; cache fallback; replay/negative safe; cleanup removes listener', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir);
  const calls = [];
  const audits = [];
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx: { sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined; } } }, actorId: 'm2-plugin-tools-test', candidateProvider: async (input) => { calls.push({ evidence: input.evidence.map((e) => ({ evidenceId: e.evidenceId, kind: e.kind, verification: e.verification })) }); return null }, audit: (line) => audits.push(String(line)) });
  t.after(async () => { try { await handle.close(); } catch {} });
  const target = targetStub(); const off = handle.register(target);
  const listeners = target.handlers.get('tools/result') || []; assert.equal(listeners.length, 1);
  const first = await invokePreStep(target, 1, '验证真实工具结果自动进入工作账本'); const trace = getContinuityAssemblyTrace(first);
  assert.equal(trace.outcome, 'appended'); const threadId = trace.threadId; assert.equal(typeof threadId, 'string'); await handle.whenIdle();
  const exec = { name: 'pwsh', callId: 'call-lead-1', agent: { id: SESSION, session: { header: { cwd: WS } } } };
  const result = { isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: WS, stdout: 'MODEL_TEXT_MUST_NOT_BE_STORED', content: [{ type: 'text', text: 'MODEL_TEXT_MUST_NOT_BE_STORED' }] } };
  listeners[0](exec, result); await handle.whenIdle();
  assert.ok(calls.length >= 1); assert.ok(calls.at(-1).evidence.some((e) => e.kind === 'command_result' && e.verification === 'verified'));
  let reader = openM2ReadIndex(dir);
  let observed = reader.withSnapshot((s) => ({ events: s.ledger.listEvents(threadId), evidence: s.ledger.listEvidence(threadId), view: s.ledger.getWorkView(threadId) })); reader.close();
  let facts = observed.evidence.filter((e) => e.kind === 'command_result' && e.verification === 'verified'); assert.equal(facts.length, 1);
  const command = observed.events.find((e) => e.eventId === facts[0].sourceEventId); assert.equal(command.kind, 'command_result'); assert.equal(command.source, 'tool-result'); assert.equal(command.authority, 'deterministic');
  assert.deepEqual(command.payload, { kind: 'foreground', tool: 'pwsh', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: WS });
  assert.ok(!JSON.stringify(observed).includes('MODEL_TEXT_MUST_NOT_BE_STORED')); assert.equal(observed.view.done.length, 0, 'a tool fact alone never marks semantic work complete');
  listeners[0](exec, result); await handle.whenIdle();
  listeners[0]({ ...exec, callId: 'call-lead-failed' }, { isError: false, value: { ...result.value, exitCode: 1 } }); await handle.whenIdle();
  assert.equal(calls.at(-1).evidence.filter((e) => e.kind === 'command_result').length, 1, 'replay is idempotent');
  // Official exec may omit session.header.cwd; use only the trusted scope observed from this session pre-step.
  listeners[0]({ name: 'write', callId: 'call-lead-write', agent: { id: SESSION } }, { isError: false, value: { path: 'C:/Work/M2Plugin/created.txt', operation: 'create', before: null, after: 'SECRET_FILE_BODY' } }); await handle.whenIdle();
  reader = openM2ReadIndex(dir); observed = reader.withSnapshot((s) => ({ events: s.ledger.listEvents(threadId), evidence: s.ledger.listEvidence(threadId), view: s.ledger.getWorkView(threadId) })); reader.close();
  facts = observed.evidence.filter((e) => e.kind === 'command_result' && e.verification === 'verified'); assert.equal(facts.length, 1);
  const created = observed.events.find((e) => e.kind === 'file_created'); assert.equal(created.source, 'tool-result'); assert.equal(created.authority, 'deterministic'); assert.deepEqual(created.payload, { tool: 'write', operation: 'create', path: 'C:/Work/M2Plugin/created.txt', contentHash: '62adbcd717c31358f692ce05d867ef9714b52d8bed3307f0135c68b6d57d44b7', hashAlgo: 'sha256', bytes: 16 }); assert.equal(observed.evidence.find((e) => e.sourceEventId === created.eventId).locator, 'C:/Work/M2Plugin/created.txt');
  assert.ok(!JSON.stringify(observed).includes('SECRET_FILE_BODY')); assert.equal(observed.view.done.length, 0);
  const indexed = await handle.getRuntime().m3.items.listByScope({ scopeKey: normalizeWorkspaceKey(WS), limit: 100 });
  assert.equal(indexed.items.length, 1, 'verified write becomes a long-term artifact after the tool fact, without waiting for another turn: ' + audits.filter((line) => /artifact-index/.test(line)).join(' | '));
  assert.equal(indexed.items[0].itemKind, 'document'); assert.match(String(indexed.items[0].locatorPath || indexed.items[0].locator || JSON.stringify(indexed.items[0])), /created\.txt/);
  assert.ok(!JSON.stringify(indexed).includes('SECRET_FILE_BODY'));
  off(); assert.equal((target.handlers.get('tools/result') || []).length, 0); await handle.close();
});
test('M2-PLUGIN-APPLY: continuityAssembly=on owns pre-step even when legacy passiveRecall=on; one card; cleanup releases hooks/lock', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir);
  const home = tempDir(t); const oldHome = process.env.DSH_HOME; process.env.DSH_HOME = home;
  t.after(() => { if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome; });
  const kernelPlugin = await import('../plugin.js');
  const handlers = new Map(); let hostCleanup = null; const registeredTools = [];
  const ctx = {
    handlers,
    tools: { register(tool) { registeredTools.push(tool); } },
    systemPrompt: { section() {} },
    on(name, fn) { const list = handlers.get(name) || []; list.push(fn); handlers.set(name, list); return () => { const at = list.indexOf(fn); if (at >= 0) list.splice(at, 1); }; },
    effect(fn) { hostCleanup = fn(); },
    sessionQuery: { readSession: async () => ({ events: [{ type: 'user/message', seq: 1, data: { id: 'seed', role: 'user', content: [{ type: 'text', text: 'seed' }], source: { kind: 'human-input' } } }] }) },
    sessions: { get() { return undefined; } },
  };
  const kernelHandle = await kernelPlugin.apply(ctx, { dataDir: dir, continuityAssembly: 'on', passiveRecall: 'on', memoryLine: true, autoRecord: false, skillCatalog: false, consolidation: 'off', hint: false });
  try {
    assert.equal(typeof hostCleanup, 'function');
    assert.equal(registeredTools.length, 10, 'governed M4 adds only the opt-in nomination tool to the original nine');
    assert.equal(registeredTools.filter((tool) => tool.name === 'engram_memory_nominate').length, 1);
    const m4Deps = kernelHandle.getM4Dependencies(); assert.equal(m4Deps.enabled, true); assert.equal(m4Deps.migrated, true);
    assert.equal(typeof m4Deps.ruleService.createUserRule, 'function'); assert.equal(typeof m4Deps.polishService.optimize, 'function');
    assert.equal(typeof kernelHandle.getPolisher().optimize, 'function'); assert.equal(typeof kernelHandle.getPolisher().getLastRunMetadata(), 'object');
    assert.equal((handlers.get('agent/pre-step') || []).length, 1, 'only continuity assembler owns pre-step');
    const first = await invokePreStep(ctx, 1, '只通过插件开关验证自动续接，不调用任何记忆工具');
    assert.equal(first.messages.length, 2);
    assert.equal(first.messages[1].source.kind, CONTINUATION_SOURCE_KIND);
    assert.equal(getContinuityAssemblyTrace(first).outcome, 'appended');
    const log = fs.readFileSync(path.join(dir, 'plugin-apply.log'), 'utf8');
    assert.match(log, /continuity assembly enabled \(semantic=(?:on|unavailable)\); legacy passive not registered/);
    await new Promise((resolve) => setTimeout(resolve, 80));
  } finally { if (typeof hostCleanup === 'function') await hostCleanup(); }
  assert.equal((handlers.get('agent/pre-step') || []).length, 0);
  assert.equal((handlers.get('llm/stream') || []).length, 0);
  assert.equal((handlers.get('session/event') || []).length, 0);
  const reopened = await openEngramRuntime({ dataDir: dir, actor: 'm2-plugin-apply-test', actorId: 'after-cleanup' });
  await reopened.close();
});

test('M2-PLUGIN-IDLE-RACE: whenIdle rechecks queued tools/result microtasks and scheduled semantic work before returning', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const calls = [];
  const ctx = { sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined; } } };
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'm2-plugin-idle-test', candidateProvider: async (input) => { calls.push(input); return null }, audit: () => {} });
  t.after(async () => { try { await handle.close(); } catch {} });
  const target = targetStub(); handle.register(target);
  const first = await invokePreStep(target, 1, '验证空闲等待不会越过已经排队的工具事实');
  assert.equal(getContinuityAssemblyTrace(first).outcome, 'appended');
  await handle.whenIdle();
  const before = calls.length;
  const listeners = target.handlers.get('tools/result') || []; assert.equal(listeners.length, 1);
  const exec = { name: 'pwsh', callId: 'call-idle-race', agent: { id: SESSION, session: { header: { cwd: WS } } } };
  const result = { isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: WS } };
  let dispatched = false;
  queueMicrotask(() => { dispatched = true; listeners[0](exec, result); });
  // The queued callback must get a full tool-fact write and semantic flush before idle is reported.
  await handle.whenIdle();
  assert.equal(dispatched, true);
  assert.equal(handle.getJournal().pendingThreadIds().length, 0);
  assert.ok(calls.length > before, 'the tool-triggered semantic candidate call must finish before whenIdle returns');
  assert.ok(calls.at(-1).evidence.some((e) => e.kind === 'command_result' && e.verification === 'verified'));
});

test('M2-PLUGIN-CLOSE-DRAIN: direct close unsubscribes all listeners and drains the tool-triggered semantic queue before journal shutdown', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir); const calls = [];
  const ctx = { sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined; } } };
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'm2-plugin-close-test', candidateProvider: async (input) => { calls.push(input); return null }, audit: () => {} });
  const target = targetStub(); handle.register(target);
  const first = await invokePreStep(target, 1, '卸载前刚落账的工具事实仍需完成语义队列投递'); assert.equal(getContinuityAssemblyTrace(first).outcome, 'appended');
  await handle.whenIdle();
  const before = calls.length;
  const listeners = target.handlers.get('tools/result') || []; assert.equal(listeners.length, 1);
  const exec = { name: 'pwsh', callId: 'call-close-drain', agent: { id: SESSION, session: { header: { cwd: WS } } } };
  const result = { isError: false, value: { kind: 'foreground', exitCode: 0, signal: null, timedOut: false, aborted: false, cwd: WS } };
  listeners[0](exec, result);
  // Deliberately no caller off() and no whenIdle(): close itself owns unsubscribe + drain.
  await handle.close();
  assert.equal(handle.closed, true);
  for (const name of ['agent/pre-step', 'llm/stream', 'session/event', 'tools/result']) assert.equal((target.handlers.get(name) || []).length, 0, name + ' listener remains after close');
  assert.ok(calls.length > before, 'queued semantic work must run during close, not be dropped by journal.close queue.clear()');
  assert.ok(calls.at(-1).evidence.some((e) => e.kind === 'command_result' && e.verification === 'verified'));
  const reader = openM2ReadIndex(dir);
  const evidence = reader.withSnapshot((snap) => snap.ledger.listEvidence(getContinuityAssemblyTrace(first).threadId)); reader.close();
  assert.ok(evidence.some((e) => e.kind === 'command_result' && e.verification === 'verified'));
  const reopened = await openEngramRuntime({ dataDir: dir, actor: 'm2-plugin-close-test', actorId: 'after-direct-close' });
  await reopened.close();
});


test('M2-PLUGIN-METER-E2E: configured runtime issues measured receipts, observes the real stream listener and records durable usage as unbound', async (t) => {
  const dir = tempDir(t); makeM1Dir(dir);
  const ctx = { sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined } } };
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'm2-plugin-meter-test', isAgentLoopRequest: (r) => r && r.measureMe === true, candidateProvider: async () => null, audit: () => {} });
  t.after(async () => { try { await handle.close(); } catch {} });
  assert.equal(handle.enabled, true); const target = targetStub(); handle.register(target);
  const first = await invokePreStep(target, 1, '真实计量只对物理发送的卡计数，不把计划但未发送的材料算进去');
  const card = first.messages[1]; const trace = getContinuityAssemblyTrace(first); assert.equal(trace.appended, true); assert.equal(card.source.tokenizerId, 'deepseek-v4-tokenizer');
  const tokenizer = handle.getRealTokenizer(); assert.equal(card.source.tokens, tokenizer.countTokens(card.content[0].text));
  const runtime = handle.getRuntime(); let receipts = await runtime.meter.listReceipts({ sessionId: SESSION }); assert.equal(receipts.total, 1);
  assert.equal(receipts.items[0].hostMessageId, card.id); assert.equal(receipts.items[0].slot, 'continuation_full'); assert.equal(receipts.items[0].countState, 'measured'); assert.equal(receipts.items[0].tokenCount, card.source.tokens); assert.equal(receipts.items[0].deliveryId, trace.delivery.deliveryId);
  const streamListeners = target.handlers.get('llm/stream') || []; assert.ok(streamListeners.length >= 1);
  const request = { measureMe: true, sessionId: SESSION, messages: [{ role: 'system', content: 'host system' }, card] }; const frozen = JSON.stringify(request.messages);
  const sentinel = { stream: 'returned-synchronously' }; for (const listener of [...streamListeners].reverse()) { let inner = (() => sentinel); const current = inner; inner = (() => listener(request, current)); assert.equal(inner(), sentinel); }
  assert.equal(JSON.stringify(request.messages), frozen, 'observer must not rewrite the host request');
  await handle.whenIdle(); let injected = await runtime.meter.summarizeInjection({ sessionId: SESSION });
  assert.equal(injected.observedDispatchCount, 1); assert.equal(injected.newReceiptCount, 1); assert.equal(injected.newMeasuredTokens, card.source.tokens);
  const second = await invokePreStep(target, 2, '继续'); assert.equal(getContinuityAssemblyTrace(second).outcome, 'duplicate-revision');
  for (const listener of [...streamListeners].reverse()) listener({ measureMe: true, sessionId: SESSION, messages: [{ role: 'system', content: 'host system' }, card] }, () => ({ second: true }));
  await handle.whenIdle(); injected = await runtime.meter.summarizeInjection({ sessionId: SESSION });
  assert.equal(injected.observedDispatchCount, 2); assert.equal(injected.newReceiptCount, 1); assert.equal(injected.newMeasuredTokens, card.source.tokens); assert.equal(injected.newCopyCount, 1); assert.equal(injected.observedMaterialRows, 2);
  // Unmarked host requests are not part of this billing/injection observer at all.
  for (const listener of [...streamListeners].reverse()) listener({ sessionId: SESSION, messages: [card] }, () => ({ unmarked: true })); await handle.whenIdle();
  assert.equal((await runtime.meter.summarizeInjection({ sessionId: SESSION })).observedDispatchCount, 2);
  const usage = { inputTokens: 822, outputTokens: 315, cacheReadTokens: 12032, cacheWriteTokens: 0, totalTokens: 13169 };
  const usageListeners = target.handlers.get('session/event') || []; const event = { type: 'assistant/message', seq: 20, data: { turn: 1, step: 1, usage, stream: [{ type: 'chunk', chunk: { type: 'usage', usage } }] } };
  for (const listener of [...usageListeners]) listener({ id: SESSION }, event);
  for (const listener of [...usageListeners]) listener({ id: SESSION }, { type: 'assistant/attempt', seq: 21, data: { turn: 1, step: 1 } });
  await handle.whenIdle(); const summary = await runtime.meter.summary(); assert.equal(summary.counts.usageFacts, 2); assert.equal(summary.usageBindings.unbound, 2); assert.equal(summary.usageBindings.autoBound, 0);
  await handle.close(); const auditCount = (target.handlers.get('llm/stream') || []).length; assert.equal(auditCount, 0);
});

test('M2-PLUGIN-LLM-PEER: linked DSH profile declares the host LLM peer so isAgentLoopRequest resolves', () => {
  // DSH 0.3.0-rc.4 routeLinked only exposes a host package to linked plugins
  // when its name is declared as a peer. Without this the dynamic import is
  // caught and adopted evidence can never be produced in a real host.
  const pkg = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.ok(Object.prototype.hasOwnProperty.call(pkg.peerDependencies, '@deepseek-ai/dsh-llm'));
  assert.equal(pkg.peerDependenciesMeta['@deepseek-ai/dsh-llm'].optional, true);
});
