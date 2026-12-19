import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM2Runtime } from '../persistence/m2-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { createContinuityAssembler, getContinuityAssemblyTrace, CONTINUITY_TRACE_SYMBOL, PROTECTED_RULES_SOURCE_KIND } from '../continuity/assembler.js';
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js';

const T0 = '2026-12-19T02:00:00.000Z';
const T1 = '2026-12-19T02:01:00.000Z';
const WS = 'C:\\Work\\Assembler';
const SESSION = 'sess-assembler';
const BASE = { goal: '完成 M2 装配器', constraints: ['仅本地 SQLite'], plan: ['验证首次全量卡'], done: [], decisions: ['单一 pre-step owner'], deliverables: [], blockers: [], next_steps: ['提交修订后验证增量'] };

function tempDir(t, prefix = 'dsh-engram-m2-assembly-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });
  return dir;
}
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-assembler-test', now: () => Date.parse(T0) });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'assembler-test-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
async function openActor(t, dir) {
  const actor = await openM2Runtime({ dataDir: dir, actor: 'm2-assembler-test', actorId: 'm2-assembler:test' });
  t.after(async () => { try { await actor.close(); } catch {} });
  return actor;
}
async function seed(t, { view = BASE, workspaceKey = WS, threadId = 'th_assembly', sessionId = SESSION, bind = true } = {}) {
  const dir = tempDir(t);
  makeM1Dir(dir);
  const actor = await openActor(t, dir);
  const started = await actor.m2.startThread({ threadId, workspaceKey, title: '装配器集成验证', userText: '继续当前工作', view, at: T0 });
  if (bind) await actor.m2.applyBinding({ sessionId, workspaceKey, currentUserFact: { explicitThreadId: threadId }, at: T1 });
  return { dir, actor, started, workspaceKey, threadId, sessionId };
}
function hostPayload(extra = {}) {
  return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } }, messages: [], ...extra };
}
function hostDecision(messages = [{ id: 'real-user', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'human-input' } }]) {
  return { kind: 'accept', messages, systemPrompt: '宿主系统提示不改', history: [{ role: 'assistant', content: '旧历史不改' }], metadata: { host: 'synthetic' } };
}
function snapshotDeliveries(dir, filter) {
  const reader = openM2ReadIndex(dir);
  try { return reader.withSnapshot((snap) => snap.ledger.listDeliveries(filter)); } finally { reader.close(); }
}
function snapshotDelivery(dir, id) {
  const reader = openM2ReadIndex(dir);
  try { return reader.withSnapshot((snap) => snap.ledger.getDelivery(id)); } finally { reader.close(); }
}
function fixedClock(iso = '2026-12-19T03:00:00.000Z') { return () => iso; }
function auditLines() { const lines = []; return { lines, audit(line) { lines.push(line); } }; }
function traceOfRules(decision) { const t = getContinuityAssemblyTrace(decision); assert.ok(t && t.protectedRules && t.protectedRules.appended === true); return t.protectedRules; }
async function commitNew(actor, threadId, view, key, at) {
  const proposed = await actor.m2.proposeRevision(threadId, { view, origin: 'agent', authority: 'assistant', idempotencyKey: key, at });
  const committed = await actor.m2.commitRevision(proposed.candidate.candidateId, { at });
  return committed.revision;
}

test('M2-ASM-01 first full once: hook/providers-budget, prepared-only, duplicate pre-step writes nothing', async (t) => {
  const fx = await seed(t);
  const events = [];
  let ruleCalls = 0;
  let evidenceCalls = 0;
  let associationCalls = 0;
  let hookCalls = 0;
  let idCounter = 0;
  const observed = auditLines();
  const asm = await createContinuityAssembler({
    dataDir: fx.dir,
    runtime: fx.actor,
    audit: observed.audit,
    clock: fixedClock('2026-12-19T03:00:00.000Z'),
    ids: () => 'msg-' + (++idCounter),
    beforeAssemble: async (payload, context) => {
      events.push('before:start');
      assert.equal(context.actor, fx.actor);
      assert.equal(context.runtime, fx.actor);
      assert.equal(payload.agent.id, SESSION);
      await new Promise((resolve) => setTimeout(resolve, 10));
      events.push('before:end');
    },
    rulesProvider: async () => {
      events.push('rules'); ruleCalls += 1;
      return { rules: [{ id: 'rule-local', versionHash: 'v1', text: '受保护规则：始终仅在本机操作。' }] };
    },
    evidenceProvider: async () => {
      events.push('evidence'); evidenceCalls += 1;
      return [{ materialId: 'ev-local', text: '证据：本地合成 SQLite 测试。' }];
    },
    associationProvider: async () => {
      events.push('association'); associationCalls += 1;
      return [{ materialId: 'as-local', text: '联想：相关迁移经验（低优先）。' }];
    },
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  assert.equal(asm.enabled, true);
  assert.equal(asm.initError, null);
  assert.equal(asm.runtime, fx.actor);
  assert.equal(asm.ownsRuntime, false);

  const decision = hostDecision();
  const before = structuredClone(decision);
  let nextCalls = 0;
  const result = await asm.listener(hostPayload(), async () => { nextCalls += 1; return decision; });
  assert.equal(result, decision);
  assert.equal(nextCalls, 1);
  assert.deepEqual(events, ['before:start', 'before:end', 'rules', 'evidence', 'association']);
  assert.equal(hookCalls, 0);
  assert.equal(ruleCalls, 1); assert.equal(evidenceCalls, 1); assert.equal(associationCalls, 1);
  assert.equal(decision.messages.length, before.messages.length + 3);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  assert.equal(decision.systemPrompt, before.systemPrompt);
  assert.deepEqual(decision.history, before.history);
  assert.deepEqual(decision.metadata, before.metadata);
  const ruleMessage = decision.messages.at(-3);
  assert.equal(ruleMessage.id, 'msg-1');
  assert.equal(ruleMessage.role, 'user');
  assert.equal(ruleMessage.content.length, 1);
  assert.equal(ruleMessage.content[0].type, 'text');
  assert.ok(ruleMessage.content[0].text.includes('rule-local'));
  assert.ok(ruleMessage.content[0].text.includes('受保护规则：始终仅在本机操作。'));
  assert.equal(ruleMessage.source.kind, PROTECTED_RULES_SOURCE_KIND);
  assert.equal(PROTECTED_RULES_SOURCE_KIND, 'engram-protected-rules');
  assert.equal(ruleMessage.source.form, 'protected-rules');
  assert.equal(ruleMessage.source.slot, 'protected_rules');
  assert.equal(ruleMessage.source.materialId, traceOfRules(decision).materialId);
  assert.equal(ruleMessage.source.textSha256, traceOfRules(decision).textSha256);
  assert.equal(ruleMessage.source.deliveryId, undefined);
  const msg = decision.messages.at(-2);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(getContinuityAssemblyTrace(decision), trace);
  assert.equal(decision[CONTINUITY_TRACE_SYMBOL], trace);
  assert.equal(trace.outcome, 'appended');
  assert.equal(trace.kind, 'full');
  assert.equal(trace.change.kind, 'full');
  assert.equal(trace.reserved, true);
  assert.equal(trace.appended, true);
  assert.equal(trace.hostAcknowledged, false);
  assert.equal(trace.assembledAt, '2026-12-19T03:00:00.000Z');
  assert.equal(trace.error, null);
  assert.equal(trace.sessionId, SESSION);
  assert.equal(trace.workspaceKey, 'c:/Work/Assembler');
  assert.equal(trace.contextEpoch, 0);
  assert.equal(trace.threadId, fx.threadId);
  assert.equal(trace.revisionId, fx.started.revision.revisionId);
  assert.equal(trace.revisionNo, 1);
  assert.equal(trace.delivery.state, 'prepared');
  assert.equal(trace.delivery.created, true);
  assert.equal(trace.delivery.kind, 'full');
  assert.equal(trace.delivery.materialId, trace.card.materialId);
  assert.equal(trace.delivery.textSha256, trace.card.textSha256);
  assert.ok(trace.card.tokens <= 800);
  assert.equal(trace.budget.tokenizerId, 'preflight');
  assert.equal(trace.budget.bySlot.protected_rules, trace.providers.rules.tokens);
  assert.ok(trace.budget.bySlot.continuation_full > 0);
  assert.equal(trace.budget.bySlot.continuation_full, trace.card.tokens);
  assert.ok(trace.budget.bySlot.evidence > 0);
  assert.ok(trace.budget.bySlot.association > 0);
  assert.equal(trace.budget.bySlot.continuation_incremental, 0);
  assert.equal(trace.budget.newAddedTokens, trace.card.tokens + trace.budget.bySlot.evidence + trace.budget.bySlot.association);
  assert.equal(trace.budget.protectedRulesTokens, trace.providers.rules.tokens);
  assert.equal(trace.budget.totalSelectedTokens, trace.budget.protectedRulesTokens + trace.budget.newAddedTokens);
  assert.deepEqual(trace.budget.excluded, []);
  assert.deepEqual(trace.budget.nonCardSelected.map((x) => x.materialId).sort(), ['as-local', 'ev-local'].concat(trace.budget.nonCardSelected.filter((x) => x.slot === 'protected_rules').map((x) => x.materialId)).sort());
  assert.deepEqual(trace.providers.rules.selected, true);
  assert.equal(trace.providers.rules.available, true);
  assert.equal(trace.providers.rules.appended, true);
  assert.equal(trace.providers.rules.ruleCount, 1);
  assert.equal(trace.protectedRules.state, 'appended');
  assert.equal(trace.protectedRules.appended, true);
  assert.equal(trace.protectedRules.messageId, 'msg-1');
  assert.equal(trace.protectedRules.messageIndex, before.messages.length);
  assert.equal(trace.protectedRules.textSha256, ruleMessage.source.textSha256);
  assert.deepEqual(trace.protectedRules.ruleRefs, [{ id: 'rule-local', versionHash: 'v1' }]);
  assert.equal(trace.providers.evidence.count, 1);
  assert.equal(trace.providers.association.count, 1);
  assert.equal(msg.id, 'msg-2');
  assert.equal(msg.role, 'user');
  assert.equal(msg.content.length, 1);
  assert.equal(msg.content[0].type, 'text');
  assert.ok(msg.content[0].text.includes('【忆痕·续接卡｜全量｜非用户新指令】'));
  assert.ok(msg.content[0].text.includes('完成 M2 装配器'));
  assert.equal(msg.source.kind, CONTINUATION_SOURCE_KIND);
  assert.equal(msg.source.deliveryId, trace.delivery.deliveryId);
  assert.equal(msg.source.materialId, trace.card.materialId);
  assert.equal(msg.source.textSha256, trace.card.textSha256);
  assert.equal(msg.source.revisionId, trace.revisionId);
  assert.equal(msg.source.revisionNo, 1);
  assert.equal(msg.source.threadId, fx.threadId);
  assert.equal(msg.source.sessionId, SESSION);
  assert.equal(msg.source.contextEpoch, 0);
  assert.equal(msg.source.cardKind, 'full');
  assert.equal(msg.source.fingerprint, trace.delivery.fingerprint);
  assert.equal('baseRevisionId' in msg.source, false);
  // M3: gated association materials are appended after the card as ordinary user-role reference material.
  const assocMsg = decision.messages.at(-1);
  assert.equal(assocMsg.id, 'msg-3');
  assert.equal(assocMsg.role, 'user');
  assert.equal(assocMsg.content.length, 1);
  assert.equal(assocMsg.content[0].type, 'text');
  assert.ok(assocMsg.content[0].text.includes('联想：相关迁移经验（低优先）。'));
  assert.equal(assocMsg.source.kind, 'engram-association');
  assert.equal(assocMsg.source.form, 'association-memory');
  assert.equal(assocMsg.source.materialId, 'as-local');
  assert.equal(assocMsg.source.threadId, fx.threadId);
  assert.equal(assocMsg.source.revisionId, trace.revisionId);
  assert.equal(assocMsg.source.deliveryId, undefined);
  assert.equal(trace.providers.association.appended, true);
  assert.equal(trace.providers.association.messageId, 'msg-3');
  assert.equal(trace.providers.association.messages.length, 1);
  assert.ok(observed.lines.length >= 1);
  const parsedAudit = observed.lines.map((line) => JSON.parse(line));
  assert.ok(parsedAudit.some((line) => line.component === 'm2-continuity-assembler' && line.event === 'card.reserved-appended' && line.trace.delivery.deliveryId === trace.delivery.deliveryId));
  assert.ok(observed.lines.some((line) => line.includes(trace.delivery.deliveryId)));

  const listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 1);
  const d0 = listed.items[0];
  assert.equal(d0.deliveryId, trace.delivery.deliveryId);
  assert.equal(d0.state, 'prepared');
  assert.equal(d0.deliveredAt, null);
  assert.equal(d0.adoptedAt, null);
  assert.equal(d0.hostMessageId, null);
  assert.equal(d0.attempts.length, 1);
  const stored = snapshotDelivery(fx.dir, d0.deliveryId);
  assert.equal(stored.state, 'prepared');
  assert.equal(stored.attempts.length, 1);

  // A second pre-step at the same K is a pure duplicate: hook runs, providers do not, zero new rows/attempts/messages.
  const repeat = hostDecision([{ id: 'next-turn-user', role: 'user', content: [{ type: 'text', text: '再来一轮' }] }]);
  const repeatBefore = structuredClone(repeat);
  let repeatNext = 0;
  const repeated = await asm.listener(hostPayload(), async () => { repeatNext += 1; return repeat; });
  assert.equal(repeated, repeat);
  assert.equal(repeatNext, 1);
  assert.deepEqual(events, ['before:start', 'before:end', 'rules', 'evidence', 'association', 'before:start', 'before:end', 'rules']);
  assert.equal(ruleCalls, 2); assert.equal(evidenceCalls, 1); assert.equal(associationCalls, 1);
  // Every valid pre-step gets the full stable rules prefix; only the duplicate card is omitted.
  assert.equal(repeat.messages.length, repeatBefore.messages.length + 1);
  assert.deepEqual(repeat.messages.slice(0, repeatBefore.messages.length), repeatBefore.messages);
  assert.equal(repeat.messages.at(-1).content.length, 1);
  assert.equal(repeat.messages.at(-1).content[0].type, 'text');
  assert.equal(repeat.messages.at(-1).content[0].text, ruleMessage.content[0].text);
  assert.equal(repeat.messages.at(-1).source.kind, PROTECTED_RULES_SOURCE_KIND);
  assert.equal(repeat.messages.at(-1).id, 'msg-4');
  const duplicateTrace = getContinuityAssemblyTrace(repeated);
  assert.equal(duplicateTrace.outcome, 'duplicate-revision');
  assert.equal(duplicateTrace.appended, false);
  assert.equal(duplicateTrace.reserved, false);
  assert.equal(duplicateTrace.protectedRules.state, 'appended');
  assert.equal(duplicateTrace.protectedRules.appended, true);
  assert.equal(duplicateTrace.protectedRules.messageId, 'msg-4');
  assert.equal(duplicateTrace.protectedRules.textSha256, trace.protectedRules.textSha256);
  assert.equal(duplicateTrace.protectedRules.contentHash, trace.protectedRules.contentHash);
  assert.equal(duplicateTrace.card, null);
  assert.equal(duplicateTrace.budget, null);
  assert.throws(() => { trace.protectedRules.ruleRefs[0].versionHash = 'mutated' }, TypeError);
  assert.equal(duplicateTrace.hostAcknowledged, false);
  assert.equal(duplicateTrace.delivery.deliveryId, trace.delivery.deliveryId);
  assert.equal(duplicateTrace.delivery.state, 'prepared');
  assert.equal(duplicateTrace.delivery.created, false);
  const afterRepeat = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(afterRepeat.total, 1);
  assert.equal(afterRepeat.items[0].attempts.length, 1);
  assert.equal(snapshotDelivery(fx.dir, d0.deliveryId).state, 'prepared');
});

test('M2-ASM-02 real revision commits: unchanged none, substantive incremental with previous pointer, goal change full', async (t) => {
  const fx = await seed(t);
  const asm = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, clock: fixedClock(), ids: () => 'msg-rev' + Math.random() });
  t.after(async () => { try { await asm.close(); } catch {} });
  async function run(next) { let n = 0; const d = hostDecision(); const r = await asm.listener(hostPayload(), async () => { n += 1; return d; }); assert.equal(n, 1); assert.equal(r, d); return { d, trace: getContinuityAssemblyTrace(r) }; }

  const first = await run();
  assert.equal(first.trace.outcome, 'appended');
  assert.equal(first.trace.kind, 'full');
  const r1 = fx.started.revision;
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 }).total, 1);

  // Same committed revision with no new semantic change never renders or writes again.
  const unchanged = await run();
  assert.equal(unchanged.trace.outcome, 'duplicate-revision');
  assert.equal(unchanged.d.messages.length, 1);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 }).total, 1);

  const changedView = { ...BASE, plan: ['验证首次全量卡', '提交新修订后验证增量'], next_steps: ['检查上一修订指针', '其余字段保持稳定'] };
  const r2 = await commitNew(fx.actor, fx.threadId, changedView, 'asm-rev-2', '2026-12-19T02:02:00.000Z');
  assert.equal(r2.revisionNo, 2);
  const inc = await run();
  assert.equal(inc.trace.outcome, 'appended');
  assert.equal(inc.trace.kind, 'incremental');
  assert.equal(inc.trace.change.kind, 'incremental');
  assert.ok(inc.trace.change.changedFields.includes('plan'));
  assert.ok(inc.trace.change.changedFields.includes('next_steps'));
  assert.equal(inc.trace.change.changedFields.includes('goal'), false);
  assert.equal(inc.trace.previousRevisionId, r1.revisionId);
  assert.equal(inc.trace.revisionId, r2.revisionId);
  assert.equal(inc.trace.revisionNo, 2);
  assert.equal(inc.d.messages.length, 2);
  const incMsg = inc.d.messages.at(-1);
  assert.ok(incMsg.content[0].text.includes('【忆痕·续接卡｜增量｜非用户新指令】'));
  assert.ok(incMsg.content[0].text.includes('上一修订：' + r1.revisionId));
  assert.equal(incMsg.source.cardKind, 'incremental');
  assert.equal(incMsg.source.baseRevisionId, r1.revisionId);
  assert.equal(incMsg.source.revisionId, r2.revisionId);
  assert.equal(incMsg.source.revisionHash, r2.revisionHash);
  assert.equal(inc.trace.delivery.kind, 'incremental');
  assert.equal(inc.trace.delivery.state, 'prepared');
  assert.equal(inc.trace.budget.bySlot.continuation_incremental, inc.trace.card.tokens);
  assert.equal(inc.trace.budget.bySlot.continuation_full, 0);
  assert.equal(inc.trace.card.kind, 'incremental');
  let listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 2);
  assert.deepEqual(listed.items.map((d) => d.revisionId), [r1.revisionId, r2.revisionId]);
  assert.deepEqual(listed.items.map((d) => d.kind), ['full', 'incremental']);
  const prior = listed.items.find((d) => d.revisionId === r1.revisionId);
  const later = listed.items.find((d) => d.revisionId === r2.revisionId);
  assert.equal(later.state, 'prepared');
  assert.equal(later.attempts.length, 1);
  assert.equal(prior.state, 'prepared');
  assert.notEqual(later.deliveryId, prior.deliveryId);
  assert.equal(later.baseRevisionId, undefined);

  // Repeating after the incremental was reserved stays zero-write.
  const dup2 = await run();
  assert.equal(dup2.trace.outcome, 'duplicate-revision');
  assert.equal(dup2.d.messages.length, 1);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 }).total, 2);

  const goalView = { ...changedView, goal: '目标已变：重新全量续接' };
  const r3 = await commitNew(fx.actor, fx.threadId, goalView, 'asm-rev-3', '2026-12-19T02:03:00.000Z');
  assert.equal(r3.revisionNo, 3);
  const goal = await run();
  assert.equal(goal.trace.outcome, 'appended');
  assert.equal(goal.trace.kind, 'full');
  assert.equal(goal.trace.change.kind, 'full');
  assert.ok(goal.trace.change.changedFields.includes('goal'));
  assert.equal(goal.trace.previousRevisionId, r2.revisionId);
  assert.equal(goal.trace.delivery.kind, 'full');
  assert.equal(goal.trace.delivery.state, 'prepared');
  const goalMsg = goal.d.messages.at(-1);
  assert.ok(goalMsg.content[0].text.includes('【忆痕·续接卡｜全量｜非用户新指令】'));
  assert.ok(goalMsg.content[0].text.includes('目标已变：重新全量续接'));
  assert.equal('baseRevisionId' in goalMsg.source, false);
  assert.equal(goalMsg.source.revisionId, r3.revisionId);
  assert.equal(goal.trace.budget.bySlot.continuation_full, goal.trace.card.tokens);
  listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 3);
  assert.deepEqual(listed.items.map((d) => d.kind), ['full', 'incremental', 'full']);
  assert.ok(listed.items.every((d) => d.state === 'prepared' && d.attempts.length === 1));

  // Explicit new epoch at the SAME revision is a fresh K: full material can be reserved again independently.
  let epoch = 0;
  const epochAsm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, clock: fixedClock(),
    ids: () => 'msg-epoch-' + Math.random(), scopeProvider: () => ({ sessionId: SESSION, workspaceKey: WS, contextEpoch: epoch }),
  });
  t.after(async () => { try { await epochAsm.close(); } catch {} });
  epoch = 0;
  let n0 = 0; const d0 = hostDecision(); await epochAsm.listener(hostPayload(), async () => { n0 += 1; return d0; }); assert.equal(n0, 1);
  assert.equal(getContinuityAssemblyTrace(d0).outcome, 'duplicate-revision');
  assert.equal(d0.messages.length, 1);
  epoch = '1';
  const dEpoch = hostDecision();
  const sameScopeNum = await epochAsm.listener(hostPayload(), async () => dEpoch);
  assert.equal(sameScopeNum, dEpoch);
  const epochTrace = getContinuityAssemblyTrace(dEpoch);
  assert.equal(epochTrace.outcome, 'appended');
  assert.equal(epochTrace.kind, 'full');
  assert.equal(epochTrace.contextEpoch, '1');
  assert.equal(epochTrace.delivery.created, true);
  assert.equal(epochTrace.delivery.state, 'prepared');
  assert.equal(epochTrace.revisionId, r3.revisionId);
  assert.equal(epochTrace.card.materialId, goal.trace.card.materialId);
  assert.equal(epochTrace.card.textSha256, goal.trace.card.textSha256);
  assert.notEqual(epochTrace.delivery.deliveryId, goal.trace.delivery.deliveryId);
  assert.equal(epochTrace.delivery.materialId, goal.trace.delivery.materialId);
  assert.equal(epochTrace.delivery.textSha256, goal.trace.delivery.textSha256);
  assert.equal(dEpoch.messages.length, 2);
  const epochDelivery = snapshotDelivery(fx.dir, epochTrace.delivery.deliveryId);
  assert.equal(epochDelivery.contextEpoch, '1');
  assert.equal(epochDelivery.state, 'prepared');
  assert.equal(epochDelivery.attempts.length, 1);
  const numericAll = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(numericAll.total, 3);
  assert.equal(numericAll.items.some((d) => d.deliveryId === epochTrace.delivery.deliveryId), false);
  const oldGoalDelivery = snapshotDelivery(fx.dir, goal.trace.delivery.deliveryId);
  assert.equal(oldGoalDelivery.contextEpoch, 0);
  assert.equal(oldGoalDelivery.state, 'prepared');
  assert.equal(oldGoalDelivery.attempts.length, 1);
});

test('M2-ASM-03 unbound session never guesses/binds/creates; lifecycle is passive', async (t) => {
  const fx = await seed(t, { bind: false });
  const observed = auditLines();
  const asm = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock() });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  let n = 0;
  const result = await asm.listener(hostPayload(), async () => { n += 1; return decision; });
  assert.equal(result, decision); assert.equal(n, 1); assert.deepEqual(decision, before);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'no-binding');
  assert.equal(trace.appended, false); assert.equal(trace.reserved, false); assert.equal(trace.hostAcknowledged, false);
  assert.equal(trace.delivery, null);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
  const reader = openM2ReadIndex(fx.dir);
  try {
    reader.withSnapshot((snap) => {
      assert.equal(snap.ledger.getActiveBinding({ sessionId: SESSION, workspaceKey: WS }), null);
      assert.equal(snap.ledger.listBindings({ sessionId: SESSION }).length, 0);
      assert.equal(snap.ledger.listBindingDecisions({ sessionId: SESSION }).length, 0);
    });
  } finally { reader.close(); }
  assert.equal(typeof asm.lifecycleListener({ type: 'session/event', sessionId: SESSION }), 'undefined');
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
  assert.equal(observed.lines.length, 0);
});

test('M2-ASM-04 oversized full card >800 is excluded whole: no reservation, no append, explicit trace/audit', async (t) => {
  const hugeView = { ...BASE, goal: '超长目标内容'.repeat(250) };
  const fx = await seed(t, { view: hugeView });
  const observed = auditLines();
  const asm = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock() });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  let n = 0;
  const result = await asm.listener(hostPayload(), async () => { n += 1; return decision; });
  assert.equal(result, decision); assert.equal(n, 1); assert.deepEqual(decision, before);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'card-excluded');
  assert.ok(trace.card.tokens > 800, 'preflight card tokens=' + trace.card.tokens);
  assert.equal(trace.card.kind, 'full');
  assert.equal(trace.delivery, null);
  assert.equal(trace.reserved, false); assert.equal(trace.appended, false);
  assert.equal(trace.budget.bySlot.continuation_full, 0);
  assert.equal(trace.budget.newAddedTokens, 0);
  assert.ok(trace.budget.excluded.some((x) => x.slot === 'continuation_full' && x.reason === 'card-over-hard-limit' && x.tokens === trace.card.tokens));
  assert.deepEqual(trace.budget.cardExclusion, { reason: 'card-over-hard-limit', tokens: trace.card.tokens });
  assert.equal(trace.budget.newAddedTokens, 0);
  assert.equal(trace.budget.bySlot.continuation_full, 0);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
  assert.ok(observed.lines.map((line) => JSON.parse(line)).some((line) => line.event === 'card.excluded'));

  // An explicit lower host budget excludes an otherwise renderable card whole as well.
  const small = await seed(t);
  const smallAudit = auditLines();
  const capped = await createContinuityAssembler({ dataDir: small.dir, runtime: small.actor, audit: smallAudit.audit, clock: fixedClock(), budgets: { cardFull: 1 } });
  t.after(async () => { try { await capped.close(); } catch {} });
  const cappedDecision = hostDecision();
  const cappedBefore = structuredClone(cappedDecision);
  const cappedResult = await capped.listener(hostPayload(), async () => cappedDecision);
  assert.equal(cappedResult, cappedDecision);
  assert.deepEqual(cappedDecision, cappedBefore);
  const cappedTrace = getContinuityAssemblyTrace(cappedResult);
  assert.equal(cappedTrace.outcome, 'card-excluded');
  assert.ok(cappedTrace.card.tokens <= 800 && cappedTrace.card.tokens > 1);
  assert.equal(cappedTrace.reserved, false); assert.equal(cappedTrace.appended, false); assert.equal(cappedTrace.delivery, null);
  assert.deepEqual(cappedTrace.budget.cardExclusion, { reason: 'card-over-hard-limit', tokens: cappedTrace.card.tokens });
  assert.equal(cappedTrace.budget.newAddedTokens, 0); assert.equal(cappedTrace.budget.bySlot.continuation_full, 0);
  assert.equal(snapshotDeliveries(small.dir, { sessionId: SESSION }).total, 0);
  assert.ok(smallAudit.lines.map((line) => JSON.parse(line)).some((line) => line.event === 'card.excluded'));
});

test('M2-ASM-05 hook failure, next rejection and malformed/reject decisions: zero reserve/append, explicit audit where own hook fails', async (t) => {
  const fx = await seed(t);
  const observed = auditLines();
  let hookCalls = 0;
  const throwing = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), beforeAssemble: () => { hookCalls += 1; throw new Error('journal boom'); } });
  t.after(async () => { try { await throwing.close(); } catch {} });
  const d1 = hostDecision();
  const b1 = structuredClone(d1);
  let n1 = 0;
  const r1 = await throwing.listener(hostPayload(), async () => { n1 += 1; return d1; });
  assert.equal(r1, d1); assert.equal(n1, 1); assert.equal(hookCalls, 1); assert.deepEqual(d1, b1);
  const tr1 = getContinuityAssemblyTrace(r1);
  assert.equal(tr1.outcome, 'observe-error');
  assert.ok(tr1.error.message.includes('journal boom'));
  assert.equal(tr1.reserved, false); assert.equal(tr1.appended, false); assert.equal(tr1.hostAcknowledged, false);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
  assert.ok(observed.lines.map((line) => JSON.parse(line)).some((line) => line.event === 'assembly.failed' && line.phase === 'observe' && line.error.message.includes('journal boom')));

  let asyncHookCalls = 0;
  const rejecting = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), observe: async () => { asyncHookCalls += 1; throw new Error('async hook failed'); } });
  t.after(async () => { try { await rejecting.close(); } catch {} });
  const d2 = hostDecision(); const b2 = structuredClone(d2);
  let n2 = 0;
  const r2 = await rejecting.listener(hostPayload(), async () => { n2 += 1; return d2; });
  assert.equal(r2, d2); assert.equal(n2, 1); assert.equal(asyncHookCalls, 1); assert.deepEqual(d2, b2);
  const tr2 = getContinuityAssemblyTrace(r2);
  assert.equal(tr2.outcome, 'observe-error');
  assert.ok(tr2.error.message.includes('async hook failed'));
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);

  // next() rejects: the original error propagates unchanged; hook never runs; zero writes.
  const sentinel = new Error('host next rejected');
  let n3 = 0;
  await assert.rejects(throwing.listener(hostPayload(), async () => { n3 += 1; throw sentinel; }), (error) => error === sentinel);
  assert.equal(n3, 1); assert.equal(hookCalls, 1);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);

  // next() returns a host reject decision: unchanged, no hook, no reserve.
  const rejectedDecision = { kind: 'reject', messages: [{ id: 'keep', role: 'user', content: [{ type: 'text', text: '不动' }] }] };
  const rejectedBefore = structuredClone(rejectedDecision);
  let n4 = 0;
  const r4 = await throwing.listener(hostPayload(), async () => { n4 += 1; return rejectedDecision; });
  assert.equal(r4, rejectedDecision); assert.equal(n4, 1); assert.deepEqual(rejectedDecision, rejectedBefore); assert.equal(hookCalls, 1);
  assert.equal(getContinuityAssemblyTrace(r4).outcome, 'invalid-decision');

  // Malformed messages: unchanged, hook not called, no write.
  const malformed = { kind: 'accept', messages: 'not-an-array' };
  let n5 = 0;
  const r5 = await throwing.listener(hostPayload(), async () => { n5 += 1; return malformed; });
  assert.equal(r5, malformed); assert.equal(n5, 1); assert.equal(hookCalls, 1);
  assert.equal(getContinuityAssemblyTrace(r5).outcome, 'invalid-decision');
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
});

test('M2-ASM-06 init failure is fail-soft and audited; listener pass-through only once', async (t) => {
  const dir = tempDir(t);
  fs.mkdirSync(dir, { recursive: true });
  const observed = auditLines();
  const asm = await createContinuityAssembler({ dataDir: dir, audit: observed.audit });
  assert.equal(asm.enabled, false);
  assert.ok(asm.initError && typeof asm.initError.code === 'string' && asm.initError.code.length > 0);
  assert.equal(asm.runtime, null);
  assert.equal(typeof asm.close, 'function');
  const parsed = observed.lines.map((line) => JSON.parse(line));
  assert.ok(parsed.some((line) => line.event === 'init.failed' && line.enabled === false && line.error.code === asm.initError.code));
  let calls = 0;
  const d = hostDecision(); const b = structuredClone(d);
  const result = await asm.listener(hostPayload(), async () => { calls += 1; return d; });
  assert.equal(result, d); assert.equal(calls, 1); assert.deepEqual(d, b);
  assert.equal(getContinuityAssemblyTrace(result), null);
  const events = [];
  const target = { on(name, fn) { events.push(name); return () => {}; } };
  const off = asm.register(target);
  assert.equal(typeof off, 'function');
  assert.deepEqual(events, []);
  await asm.close(); await asm.close();
});

test('M2-ASM-07 register/unregister, close idempotent, owned runtime releases lock, restart same scope never re-delivers', async (t) => {
  const dir = tempDir(t);
  makeM1Dir(dir);
  const seedActor = await openActor(t, dir);
  const started = await seedActor.m2.startThread({ threadId: 'th_restart', workspaceKey: WS, title: '重启同域验证', userText: '开始', view: BASE, at: T0 });
  await seedActor.m2.applyBinding({ sessionId: SESSION, workspaceKey: WS, currentUserFact: { explicitThreadId: 'th_restart' }, at: T1 });
  await seedActor.close();

  const asm = await createContinuityAssembler({ dataDir: dir, clock: fixedClock(), audit: auditLines().audit });
  assert.equal(asm.enabled, true);
  assert.equal(asm.ownsRuntime, true);
  assert.ok(asm.runtime && typeof asm.getRuntime === 'function' && asm.getRuntime() === asm.runtime);
  const handlers = new Map();
  const target = { on(name, fn) { handlers.set(name, fn); return () => { handlers.delete(name); }; } };
  const off = asm.register(target);
  assert.equal(typeof off, 'function');
  assert.deepEqual(Array.from(handlers.keys()).sort(), ['agent/pre-step', 'session/event']);
  const lifecycle = handlers.get('session/event');
  assert.equal(lifecycle({ type: 'session/event', sessionId: SESSION }), undefined);
  assert.equal(snapshotDeliveries(dir, { sessionId: SESSION }).total, 0);
  let calls = 0;
  const d1 = hostDecision();
  const listener = handlers.get('agent/pre-step');
  const r1 = await listener(hostPayload(), async () => { calls += 1; return d1; });
  assert.equal(r1, d1); assert.equal(calls, 1);
  assert.equal(getContinuityAssemblyTrace(r1).outcome, 'appended');
  assert.equal(getContinuityAssemblyTrace(r1).hostAcknowledged, false);
  assert.equal(d1.messages.length, 2);
  let listed = snapshotDeliveries(dir, { sessionId: SESSION });
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].state, 'prepared');
  assert.equal(listed.items[0].attempts.length, 1);
  const firstDeliveryId = listed.items[0].deliveryId;
  assert.equal(listed.items[0].revisionId, started.revision.revisionId);

  off(); off();
  assert.deepEqual(Array.from(handlers.keys()), []);
  // Explicitly register again so close() must also clear an active subscription.
  asm.register(target);
  assert.equal(handlers.size, 2);
  await asm.close();
  await asm.close();
  assert.equal(asm.closed, true);
  assert.equal(handlers.size, 0);
  // After close the listener is pass-through only, even if a stale host reference calls it.
  let postCalls = 0; const after = hostDecision(); const afterBefore = structuredClone(after);
  await listener(hostPayload(), async () => { postCalls += 1; return after; });
  assert.equal(postCalls, 1); assert.deepEqual(after, afterBefore);

  // A brand-new assembler and worker can acquire the released writer lock, but persistent K prevents a second card.
  const reopened = await createContinuityAssembler({ dataDir: dir, clock: fixedClock(), ids: () => 'must-not-append' });
  t.after(async () => { try { await reopened.close(); } catch {} });
  assert.equal(reopened.enabled, true);
  const d2 = hostDecision(); const d2Before = structuredClone(d2);
  let n2 = 0;
  const r2 = await reopened.listener(hostPayload(), async () => { n2 += 1; return d2; });
  assert.equal(r2, d2); assert.equal(n2, 1); assert.deepEqual(d2, d2Before);
  const tr2 = getContinuityAssemblyTrace(r2);
  assert.equal(tr2.outcome, 'duplicate-revision');
  assert.equal(tr2.appended, false); assert.equal(tr2.reserved, false);
  assert.equal(tr2.delivery.deliveryId, firstDeliveryId);
  assert.equal(tr2.delivery.state, 'prepared');
  listed = snapshotDeliveries(dir, { sessionId: SESSION });
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].attempts.length, 1);
  await reopened.close();
});

test('M2-ASM-08 two listeners sharing one actor with same K: exactly one appends; injected runtime survives caller close', async (t) => {
  const fx = await seed(t);
  const auditA = auditLines();
  const auditB = auditLines();
  const a = await createContinuityAssembler({ dataDir: fx.dir, runtime: fx.actor, clock: fixedClock(), audit: auditA.audit });
  const b = await createContinuityAssembler({ dataDir: fx.dir, actor: fx.actor, clock: fixedClock(), audit: auditB.audit });
  t.after(async () => { try { await a.close(); } catch {} try { await b.close(); } catch {} });
  assert.equal(a.ownsRuntime, false); assert.equal(b.ownsRuntime, false);
  assert.equal(a.runtime, fx.actor); assert.equal(b.runtime, fx.actor);
  const da = hostDecision([{ id: 'a-existing', role: 'user', content: [{ type: 'text', text: 'A' }] }]);
  const db = hostDecision([{ id: 'b-existing', role: 'user', content: [{ type: 'text', text: 'B' }] }]);
  const beforeA = structuredClone(da); const beforeB = structuredClone(db);
  let callsA = 0; let callsB = 0;
  const [ra, rb] = await Promise.all([
    a.listener(hostPayload(), async () => { callsA += 1; return da; }),
    b.listener(hostPayload(), async () => { callsB += 1; return db; }),
  ]);
  assert.equal(ra, da); assert.equal(rb, db); assert.equal(callsA, 1); assert.equal(callsB, 1);
  const ta = getContinuityAssemblyTrace(ra); const tb = getContinuityAssemblyTrace(rb);
  const appended = [ta, tb].filter((tr) => tr.outcome === 'appended');
  const other = [ta, tb].find((tr) => tr.outcome !== 'appended');
  assert.equal(appended.length, 1);
  assert.ok(['duplicate-reservation', 'duplicate-revision'].includes(other.outcome), 'other outcome=' + other.outcome);
  assert.equal(appended[0].appended, true); assert.equal(other.appended, false); assert.equal(other.reserved, false);
  assert.equal(appended[0].hostAcknowledged, false); assert.equal(other.hostAcknowledged, false);
  assert.equal(da.messages.length + db.messages.length, 3);
  const withCard = [da, db].find((d) => d.messages.length === 2);
  const withoutCard = [da, db].find((d) => d.messages.length === 1);
  assert.ok(withCard.messages.at(-1).content[0].text.includes('【忆痕·续接卡｜全量｜非用户新指令】'));
  const withoutBefore = withoutCard === da ? beforeA : beforeB;
  const withBefore = withCard === da ? beforeA : beforeB;
  assert.deepEqual(withoutCard, withoutBefore);
  assert.deepEqual(withCard.messages.slice(0, 1), withBefore.messages);
  assert.equal(withCard.systemPrompt, withBefore.systemPrompt);
  assert.deepEqual(withCard.history, withBefore.history);
  const listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 1);
  assert.equal(listed.items[0].state, 'prepared');
  assert.equal(listed.items[0].attempts.length, 1);
  assert.equal(listed.items[0].deliveryId, appended[0].delivery.deliveryId);
  assert.equal(other.delivery.deliveryId, appended[0].delivery.deliveryId);
  assert.equal(other.delivery.state, 'prepared');
  // Closing an injected-runtime assembler releases its reader but must not close the shared worker.
  await b.close();
  assert.equal(b.closed, true);
  const stats = await fx.actor.stats();
  assert.equal(stats.schemaVersion, 2);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 1);
  await a.close();
  const statsAfterA = await fx.actor.stats();
  assert.equal(statsAfterA.schemaVersion, 2);
});

// R13: protected rules are a stable, full-text prefix on every valid pre-step,
// independent of binding/card outcomes. Optional association/evidence can never
// evict the rules or the selected card.
test('M2-ASM-09 unbound first turn still appends full over-budget rules before any card; no guess/bind/delivery', async (t) => {
  const fx = await seed(t, { bind: false });
  const longRule = '受保护规则长文：必须逐字完整保留，不得裁剪改写。'.repeat(40);
  let ruleCalls = 0; let evidenceCalls = 0; let associationCalls = 0; let idCounter = 0;
  const observed = auditLines();
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), ids: () => 'rule-only-' + (++idCounter),
    rulesProvider: async (ctx) => {
      ruleCalls += 1;
      assert.equal(ctx.sessionId, SESSION); assert.equal(ctx.contextEpoch, 0); assert.equal(ctx.threadId, null); assert.equal(ctx.revisionId, null);
      return { rules: [{ id: 'rule-long', versionHash: 'v-long', text: longRule }] };
    },
    evidenceProvider: async () => { evidenceCalls += 1; return [{ text: '不应调用' }]; },
    associationProvider: async () => { associationCalls += 1; return [{ text: '不应调用' }]; },
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  let n = 0;
  const result = await asm.listener(hostPayload(), async () => { n += 1; return decision; });
  assert.equal(result, decision); assert.equal(n, 1);
  assert.equal(ruleCalls, 1); assert.equal(evidenceCalls, 0); assert.equal(associationCalls, 0);
  assert.equal(decision.messages.length, before.messages.length + 1);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  assert.equal(decision.systemPrompt, before.systemPrompt); assert.deepEqual(decision.history, before.history);
  const ruleMsg = decision.messages.at(-1);
  assert.equal(ruleMsg.id, 'rule-only-1'); assert.equal(ruleMsg.role, 'user'); assert.equal(ruleMsg.content.length, 1); assert.equal(ruleMsg.content[0].type, 'text');
  assert.ok(ruleMsg.content[0].text.includes(longRule));
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND);
  assert.deepEqual(ruleMsg.source.ruleRefs, [{ id: 'rule-long', versionHash: 'v-long' }]);
  assert.equal(ruleMsg.source.deliveryId, undefined);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'no-binding');
  assert.equal(trace.card, null); assert.equal(trace.delivery, null); assert.equal(trace.budget, null);
  assert.equal(trace.reserved, false); assert.equal(trace.appended, false);
  assert.equal(trace.providers.rules.available, true); assert.equal(trace.providers.rules.appended, true); assert.equal(trace.providers.rules.ruleCount, 1);
  assert.ok(trace.providers.rules.tokens > 600, 'rule tokens=' + trace.providers.rules.tokens);
  assert.ok(trace.protectedRules.tokens > 600);
  assert.ok(trace.providers.rules.warnings.includes('protected-rules-over-budget'));
  assert.deepEqual(trace.protectedRules.warnings, ['protected-rules-over-budget']);
  assert.ok(trace.warnings.includes('protected-rules-over-budget'));
  assert.equal(trace.protectedRules.state, 'appended'); assert.equal(trace.protectedRules.selected, true); assert.equal(trace.protectedRules.appended, true);
  assert.equal(trace.protectedRules.messageId, 'rule-only-1'); assert.equal(trace.protectedRules.messageIndex, before.messages.length);
  assert.equal(trace.protectedRules.materialId, ruleMsg.source.materialId); assert.equal(trace.protectedRules.contentHash, ruleMsg.source.contentHash); assert.equal(trace.protectedRules.textSha256, ruleMsg.source.textSha256);
  assert.equal(trace.protectedRules.tokens, ruleMsg.source.tokens); assert.equal(trace.protectedRules.tokenizerId, 'preflight');
  assert.equal(ruleMsg.source.textSha256.length, 64);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
  const reader = openM2ReadIndex(fx.dir);
  try {
    reader.withSnapshot((snap) => {
      assert.equal(snap.ledger.getActiveBinding({ sessionId: SESSION, workspaceKey: WS }), null);
      assert.equal(snap.ledger.listBindings({ sessionId: SESSION }).length, 0);
      assert.equal(snap.ledger.listBindingDecisions({ sessionId: SESSION }).length, 0);
    });
  } finally { reader.close(); }
  assert.equal(observed.lines.length, 0);
});

test('M2-ASM-10 association rejection and oversized evidence never displace rules or selected card; budget accounts only card', async (t) => {
  const fx = await seed(t);
  const ruleText = '受保护规则：联动异常不得影响规则与续接卡。';
  const hugeEvidence = '证据超长内容'.repeat(300);
  let ruleCalls = 0; let evidenceCalls = 0; let associationCalls = 0; let idCounter = 0;
  const observed = auditLines();
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), ids: () => 'mixed-' + (++idCounter),
    rulesProvider: async () => { ruleCalls += 1; return { rules: [{ id: 'rule-mixed', versionHash: 'v1', text: ruleText }] }; },
    evidenceProvider: async () => { evidenceCalls += 1; return [{ materialId: 'ev-huge', text: hugeEvidence }]; },
    associationProvider: async () => { associationCalls += 1; throw new Error('E_ASSOC_DISABLED'); },
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  let n = 0;
  const result = await asm.listener(hostPayload(), async () => { n += 1; return decision; });
  assert.equal(result, decision); assert.equal(n, 1);
  assert.equal(ruleCalls, 1); assert.equal(evidenceCalls, 1); assert.equal(associationCalls, 1);
  assert.equal(decision.messages.length, before.messages.length + 2);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  const ruleMsg = decision.messages.at(-2); const cardMsg = decision.messages.at(-1);
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND); assert.ok(ruleMsg.content[0].text.includes(ruleText));
  assert.equal(cardMsg.source.kind, CONTINUATION_SOURCE_KIND);
  assert.equal(cardMsg.role, 'user'); assert.equal(cardMsg.content.length, 1); assert.ok(cardMsg.content[0].text.length > 0);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'appended'); assert.equal(trace.appended, true); assert.equal(trace.reserved, true); assert.equal(trace.delivery.state, 'prepared'); assert.equal(trace.delivery.created, true);
  assert.equal(trace.hostAcknowledged, false);
  assert.equal(trace.protectedRules.state, 'appended'); assert.equal(trace.protectedRules.appended, true); assert.equal(trace.protectedRules.messageId, ruleMsg.id); assert.equal(trace.protectedRules.messageIndex, before.messages.length);
  assert.equal(trace.card.materialId, cardMsg.source.materialId); assert.equal(trace.card.textSha256, cardMsg.source.textSha256); assert.equal(trace.delivery.materialId, trace.card.materialId);
  assert.equal(trace.providers.evidence.available, true); assert.equal(trace.providers.evidence.count, 1);
  assert.equal(trace.providers.association.available, false); assert.ok(trace.providers.association.error.message.includes('E_ASSOC_DISABLED')); assert.equal(trace.providers.association.count, 0);
  assert.equal(trace.budget.bySlot.protected_rules, trace.providers.rules.tokens);
  assert.equal(trace.budget.bySlot.continuation_full, trace.card.tokens);
  assert.equal(trace.budget.bySlot.evidence, 0); assert.equal(trace.budget.bySlot.association, 0);
  assert.equal(trace.budget.newAddedTokens, trace.card.tokens);
  assert.ok(trace.budget.excluded.some((x) => x.slot === 'evidence' && x.materialId === 'ev-huge' && x.reason === 'slot-budget-exceeded'));
  assert.ok(trace.budget.excluded.every((x) => x.slot === 'evidence'));
  assert.ok(trace.warnings.includes('association-unavailable')); assert.ok(trace.warnings.includes('evidence-over-budget'));
  const lines = observed.lines.map((line) => JSON.parse(line));
  assert.ok(lines.some((line) => line.event === 'provider.unavailable' && line.provider === 'association' && line.outcome === 'ignored-optional-materials'));
  assert.ok(lines.some((line) => line.event === 'card.reserved-appended'));
  const listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 1); assert.equal(listed.items[0].state, 'prepared'); assert.equal(listed.items[0].attempts.length, 1);
});

test('M2-ASM-11 oversized card is still excluded whole, but rules are appended and card appended/reserved stay false', async (t) => {
  const hugeView = { ...BASE, goal: '超长目标内容'.repeat(250) };
  const fx = await seed(t, { view: hugeView });
  const ruleText = '受保护规则：即使续接卡超限也必须先全文注入。';
  const observed = auditLines();
  let idCounter = 0;
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), ids: () => 'excluded-' + (++idCounter),
    rulesProvider: async () => ({ rules: [{ id: 'rule-excluded-card', versionHash: 'v1', text: ruleText }] }),
    evidenceProvider: async () => ({ malformed: true }),
    associationProvider: async () => { throw new Error('E_ASSOC_DISABLED_AGAIN') },
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  let n = 0;
  const result = await asm.listener(hostPayload(), async () => { n += 1; return decision; });
  assert.equal(result, decision); assert.equal(n, 1);
  assert.equal(decision.messages.length, before.messages.length + 1);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  const onlyAdded = decision.messages.at(-1);
  assert.equal(onlyAdded.id, 'excluded-1'); assert.equal(onlyAdded.source.kind, PROTECTED_RULES_SOURCE_KIND); assert.ok(onlyAdded.content[0].text.includes(ruleText));
  assert.equal(decision.messages.some((m) => m.source && m.source.kind === CONTINUATION_SOURCE_KIND), false);
  assert.equal(decision.systemPrompt, before.systemPrompt); assert.deepEqual(decision.history, before.history);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'card-excluded'); assert.equal(trace.appended, false); assert.equal(trace.reserved, false); assert.equal(trace.delivery, null);
  assert.ok(trace.card.tokens > 800); assert.equal(trace.card.kind, 'full');
  assert.deepEqual(trace.budget.cardExclusion, { reason: 'card-over-hard-limit', tokens: trace.card.tokens });
  assert.equal(trace.budget.bySlot.continuation_full, 0); assert.equal(trace.budget.newAddedTokens, 0);
  assert.equal(trace.protectedRules.state, 'appended'); assert.equal(trace.protectedRules.appended, true); assert.equal(trace.protectedRules.messageId, 'excluded-1'); assert.equal(trace.protectedRules.messageIndex, before.messages.length);
  assert.equal(trace.providers.rules.appended, true); assert.equal(trace.providers.rules.selected, true);
  assert.equal(trace.providers.evidence.available, false); assert.equal(trace.providers.evidence.error.code, 'M2_ASM_PROVIDER_INVALID');
  assert.equal(trace.providers.association.available, false); assert.ok(trace.providers.association.error.message.includes('E_ASSOC_DISABLED_AGAIN'));
  assert.ok(trace.warnings.includes('evidence-unavailable')); assert.ok(trace.warnings.includes('association-unavailable'));
  assert.equal(trace.hostAcknowledged, false);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 0);
  const lines = observed.lines.map((line) => JSON.parse(line));
  assert.ok(lines.some((line) => line.event === 'card.excluded' && line.trace.protectedRules.appended === true && line.trace.appended === false));
  assert.equal(lines.some((line) => line.event === 'card.reserved-appended'), false);
});

test('M2-ASM-12 required rules failure is explicit (no silent injection) while optional malformed materials still leave the card deliverable', async (t) => {
  const fx = await seed(t);
  const observed = auditLines();
  let idCounter = 0;
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), ids: () => 'r-fail-' + (++idCounter),
    rulesProvider: async () => { throw new Error('E_RULES_UNAVAILABLE') },
    evidenceProvider: async () => [{ materialId: 'ev-ok', text: '有效证据：规则不可用不影响基础续接卡。' }],
    associationProvider: async () => [{ materialId: 'bad-assoc', text: 123 }],
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  const result = await asm.listener(hostPayload(), async () => decision);
  assert.equal(result, decision);
  assert.equal(decision.messages.length, before.messages.length + 1);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  const msg = decision.messages.at(-1);
  assert.equal(msg.source.kind, CONTINUATION_SOURCE_KIND); assert.equal(msg.source.kind === PROTECTED_RULES_SOURCE_KIND, false);
  assert.equal(decision.messages.some((m) => m.source && m.source.kind === PROTECTED_RULES_SOURCE_KIND), false);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'appended'); assert.equal(trace.appended, true); assert.equal(trace.protectedRules.state, 'unavailable'); assert.equal(trace.protectedRules.selected, false); assert.equal(trace.protectedRules.appended, false);
  assert.equal(trace.providers.rules.available, false); assert.ok(trace.providers.rules.error.message.includes('E_RULES_UNAVAILABLE')); assert.equal(trace.providers.rules.appended, undefined);
  assert.ok(trace.warnings.includes('protected-rules-unavailable'));
  assert.equal(trace.providers.evidence.available, true); assert.equal(trace.providers.evidence.count, 1);
  assert.equal(trace.providers.association.available, false); assert.equal(trace.providers.association.error.code, 'M2_ASM_PROVIDER_INVALID');
  assert.ok(trace.warnings.includes('association-unavailable'));
  assert.equal(trace.budget.bySlot.protected_rules, 0); assert.equal(trace.budget.protectedRulesTokens, 0); assert.equal(trace.budget.bySlot.continuation_full, trace.card.tokens);
  assert.equal(trace.delivery.state, 'prepared'); assert.equal(trace.delivery.kind, 'full');
  const listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 1); assert.equal(listed.items[0].attempts.length, 1);
  const lines = observed.lines.map((line) => JSON.parse(line));
  const unavailable = lines.find((line) => line.event === 'rules.unavailable');
  assert.ok(unavailable); assert.equal(unavailable.error.message.includes('E_RULES_UNAVAILABLE'), true);
  assert.ok(lines.some((line) => line.event === 'provider.unavailable' && line.provider === 'association'));
});

test('M2-ASM-13 hung optional association times out and is ignored, while rules and card are still appended', async (t) => {
  const fx = await seed(t);
  const ruleText = '受保护规则：可选联想超时不能阻断规则和续接卡。';
  const observed = auditLines();
  let idCounter = 0;
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, audit: observed.audit, clock: fixedClock(), ids: () => 'timeout-' + (++idCounter), optionalProviderTimeoutMs: 25,
    rulesProvider: async () => [{ id: 'rule-timeout', versionHash: 'v1', text: ruleText }],
    associationProvider: () => new Promise(() => {}),
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const decision = hostDecision();
  const before = structuredClone(decision);
  const startedAt = Date.now();
  const result = await asm.listener(hostPayload(), async () => decision);
  const elapsedMs = Date.now() - startedAt;
  assert.equal(result, decision);
  assert.ok(elapsedMs < 1500, 'elapsedMs=' + elapsedMs);
  assert.equal(decision.messages.length, before.messages.length + 2);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  assert.equal(decision.messages.at(-2).source.kind, PROTECTED_RULES_SOURCE_KIND); assert.ok(decision.messages.at(-2).content[0].text.includes(ruleText));
  assert.equal(decision.messages.at(-1).source.kind, CONTINUATION_SOURCE_KIND);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'appended'); assert.equal(trace.appended, true); assert.equal(trace.reserved, true); assert.equal(trace.delivery.state, 'prepared');
  assert.equal(trace.protectedRules.appended, true);
  assert.equal(trace.providers.association.available, false); assert.equal(trace.providers.association.error.code, 'M2_ASM_PROVIDER_TIMEOUT'); assert.ok(trace.providers.association.error.message.includes('25ms'));
  assert.ok(trace.warnings.includes('association-unavailable')); assert.equal(trace.budget.bySlot.association, 0);
  assert.equal(trace.budget.bySlot.continuation_full, trace.card.tokens);
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 1);
  const lines = observed.lines.map((line) => JSON.parse(line));
  assert.ok(lines.some((line) => line.event === 'provider.unavailable' && line.provider === 'association' && line.error.code === 'M2_ASM_PROVIDER_TIMEOUT'));
});

test('M2-ASM-14 constant injected ids never collide: host, protected rules and card all keep distinct ids', async (t) => {
  const fx = await seed(t);
  const ruleText = '受保护规则：常量 id 生成器也必须保证每条新消息唯一。';
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, clock: fixedClock(), ids: () => 'same-id',
    rulesProvider: async () => [{ id: 'rule-id-edge', versionHash: 'v1', text: ruleText }],
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const original = { id: 'same-id', role: 'user', content: [{ type: 'text', text: '原有宿主消息' }], source: { kind: 'human-input' } };
  const decision = hostDecision([original]);
  const before = structuredClone(decision);
  let n = 0;
  const result = await asm.listener(hostPayload(), async () => { n += 1; return decision; });
  assert.equal(result, decision); assert.equal(n, 1);
  assert.equal(decision.messages.length, before.messages.length + 2);
  assert.deepEqual(decision.messages[0], before.messages[0]);
  const ruleMsg = decision.messages.at(-2); const cardMsg = decision.messages.at(-1);
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND); assert.equal(cardMsg.source.kind, CONTINUATION_SOURCE_KIND);
  assert.equal(ruleMsg.id, 'same-id#2'); assert.equal(cardMsg.id, 'same-id#3');
  assert.equal(new Set(decision.messages.map((m) => m.id)).size, decision.messages.length);
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'appended'); assert.equal(trace.protectedRules.messageId, 'same-id#2'); assert.equal(trace.protectedRules.appended, true);
  assert.equal(trace.delivery.state, 'prepared'); assert.equal(trace.protectedRules.textSha256, ruleMsg.source.textSha256);
  const listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 1); assert.equal(listed.items[0].attempts.length, 1);
});

test('M2-ASM-15 class-instance host payload resolves agent.id and agent.session.header.cwd for binding, rules and card', async (t) => {
  const fx = await seed(t);
  class HostHeader { constructor(cwd) { this.cwd = cwd; } }
  class HostSession {
    constructor(id, header) { this.id = id; this.header = header; this.log = []; }
    appendLog(entry) { this.log.push(entry); }
  }
  class ReactLoopAgent {
    constructor(id, session) { this.loopCtx = {}; this.id = id; this.options = { model: 'host-managed-model', cwd: 'C:\\Wrong\\Options' }; this.session = session; }
    getLabel() { return this.id; }
  }
  class HostPreStepPayload {
    constructor(agent, messages, turn) { this.agent = agent; this.messages = messages; this.turn = turn; }
  }
  const decision = hostDecision();
  const payload = new HostPreStepPayload(new ReactLoopAgent(SESSION, new HostSession(SESSION, new HostHeader(WS))), decision.messages, 7);
  // These are real class instances, not plain records or arrays.
  for (const value of [payload, payload.agent, payload.agent.session, payload.agent.session.header]) {
    assert.equal(value !== null && typeof value === 'object' && !Array.isArray(value), true);
    assert.notEqual(Object.getPrototypeOf(value), Object.prototype);
  }
  assert.equal('cwd' in payload.agent.session, false);
  assert.equal(payload.agent.session.header.cwd, WS);
  assert.equal(payload.messages, decision.messages); assert.equal(payload.turn, 7);
  const hookCalls = [];
  const ruleContexts = [];
  let idCounter = 0;
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor, clock: fixedClock(), ids: () => 'class-msg-' + (++idCounter),
    beforeAssemble: (observedPayload, context) => {
      hookCalls.push({ payload: observedPayload, context });
    },
    rulesProvider: async (context) => {
      ruleContexts.push(context);
      return [{ id: 'rule-class-host', versionHash: 'v1', text: '受保护规则：class 宿主也按原顺序注入。' }];
    },
  });
  t.after(async () => { try { await asm.close(); } catch {} });
  const before = structuredClone(decision);
  let nextCalls = 0;
  const result = await asm.listener(payload, async () => { nextCalls += 1; return decision; });
  assert.equal(result, decision); assert.equal(nextCalls, 1);
  assert.equal(hookCalls.length, 1);
  assert.equal(hookCalls[0].payload, payload);
  assert.equal(hookCalls[0].payload.agent.session.header.cwd, WS);
  assert.equal(hookCalls[0].context.actor, fx.actor);
  assert.equal(ruleContexts.length, 1);
  assert.equal(ruleContexts[0].payload, payload);
  assert.equal(ruleContexts[0].sessionId, SESSION);
  assert.equal(ruleContexts[0].workspaceKey, 'c:/Work/Assembler');
  assert.equal(ruleContexts[0].contextEpoch, 0);
  // Rules run before the read snapshot and are binding-independent.
  assert.equal(ruleContexts[0].threadId, null);
  assert.equal(ruleContexts[0].revisionId, null);
  assert.equal(ruleContexts[0].kind, null);
  assert.equal(decision.messages.length, before.messages.length + 2);
  assert.deepEqual(decision.messages.slice(0, before.messages.length), before.messages);
  assert.equal(decision.systemPrompt, before.systemPrompt); assert.deepEqual(decision.history, before.history); assert.deepEqual(decision.metadata, before.metadata);
  const ruleMessage = decision.messages.at(-2); const cardMessage = decision.messages.at(-1);
  assert.equal(ruleMessage.source.kind, PROTECTED_RULES_SOURCE_KIND);
  assert.equal(cardMessage.source.kind, CONTINUATION_SOURCE_KIND);
  assert.ok(ruleMessage.content[0].text.includes('受保护规则：class 宿主也按原顺序注入。'));
  assert.equal(ruleMessage.id, 'class-msg-1'); assert.equal(cardMessage.id, 'class-msg-2');
  const trace = getContinuityAssemblyTrace(result);
  assert.equal(trace.outcome, 'appended'); assert.equal(trace.appended, true); assert.equal(trace.hostAcknowledged, false);
  assert.equal(trace.error, null);
  assert.equal(trace.sessionId, SESSION); assert.equal(trace.workspaceKey, 'c:/Work/Assembler'); assert.equal(trace.contextEpoch, 0);
  assert.equal(trace.threadId, fx.threadId); assert.equal(trace.revisionId, fx.started.revision.revisionId); assert.equal(trace.revisionNo, 1);
  assert.equal(trace.binding.threadId, fx.threadId); assert.equal(trace.binding.evaluatedAction, 'existing');
  assert.equal(trace.protectedRules.appended, true); assert.equal(trace.protectedRules.messageIndex, before.messages.length);
  assert.equal(trace.protectedRules.textSha256, ruleMessage.source.textSha256);
  assert.equal(trace.delivery.state, 'prepared'); assert.equal(trace.delivery.kind, 'full');
  assert.equal(trace.card.tokenizerId, 'preflight'); assert.equal(trace.card.textSha256, cardMessage.source.textSha256);
  const listed = snapshotDeliveries(fx.dir, { sessionId: SESSION, contextEpoch: 0 });
  assert.equal(listed.total, 1); assert.equal(listed.items[0].state, 'prepared');
  assert.equal(listed.items[0].threadId, fx.threadId); assert.equal(listed.items[0].revisionId, fx.started.revision.revisionId);
  assert.equal(listed.items[0].attempts.length, 1);
  // A class-instance managed decision remains invalid: only trusted host scope inputs are record-like.
  class ManagedDecision { constructor() { this.kind = 'accept'; this.messages = []; } }
  const managed = new ManagedDecision();
  const rejected = await asm.listener(payload, async () => managed);
  assert.equal(rejected, managed); assert.equal(managed.messages.length, 0);
  assert.equal(getContinuityAssemblyTrace(rejected).outcome, 'invalid-decision');
  assert.equal(snapshotDeliveries(fx.dir, { sessionId: SESSION }).total, 1);
});
