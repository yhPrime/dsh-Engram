// Independent M3 acceptance (replay): real temp SQLite M2 ledger+M3 storage+assembler; no models/network/.exp writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM3Runtime } from '../persistence/m3-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { createStorageRetrievalReader } from '../continuity/storage-retrieval-reader.js';
import { createM3AssociationProvider } from '../continuity/association-provider.js';
import { createContinuityAssembler, getContinuityAssemblyTrace, PROTECTED_RULES_SOURCE_KIND } from '../continuity/assembler.js';
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js';
import { normalizeWorkspaceKey } from '../continuity/bind.js';
const roots = [];
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }); } catch {} } });
const T0 = '2026-12-19T05:00:00.000Z'; const T1 = '2026-12-19T05:01:00.000Z'; const T2 = '2026-12-19T05:02:00.000Z'; const AT = '2026-12-19T06:00:00.000Z';
const WS = 'C:\\Work\\M3Accept'; const NWS = normalizeWorkspaceKey(WS); const SESSION = 'sess-m3-accept'; const THREAD = 'th_m3_accept';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const VIEW = { goal: '完成 SQLite 迁移锁超时回滚修复并验证', constraints: ['仅本地 SQLite'], plan: ['复现迁移锁超时', '实现回滚重试并补回归验证'], done: [], decisions: ['采用事务回滚后重试'], deliverables: [], blockers: [], next_steps: ['补充锁超时回归测试'] };
async function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m3-accept-')); roots.push(root); const data = path.join(root, 'data'); fs.mkdirSync(data, { recursive: true });
  const db = openWriterConnection(primaryDbPath(data)); try { migrateDatabase(db, { appliedBy: 'm3-accept', targetVersion: 2 }); } finally { db.close(); }
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'g-m3-accept', schemaVersion: 2 });
  const actor = await openM3Runtime({ dataDir: data, actor: 'm3-accept', actorId: 'replay-accept', meter: false });
  await actor.m2.startThread({ threadId: THREAD, workspaceKey: WS, title: '迁移锁超时回滚复盘与实施', userText: '请处理 SQLite 迁移锁超时回滚修复', view: structuredClone(VIEW), at: T0 });
  await actor.m2.applyBinding({ sessionId: SESSION, workspaceKey: WS, currentUserFact: { explicitThreadId: THREAD }, at: T1 });
  return { data, actor, async close() { try { await actor.close(); } catch {} try { fs.rmSync(root, { recursive: true, force: true }); } catch {} } };
}
async function report(actor, input) { return (await actor.m3.items.upsert({ itemKind: 'report', scopeKey: NWS, verification: 'verified', locatorPath: 'out/' + input.itemId + '.md', contentHash: sha('content:' + input.itemId), originThreadId: THREAD, observedAt: T2, ...input })).item; }
function providerCtx(data, text) {
  const rd = openM2ReadIndex(data);
  try { return rd.withSnapshot((snap) => { const view = snap.ledger.getWorkView(THREAD); return { payload: hostPayload(text), sessionId: SESSION, contextEpoch: 0, workspaceKey: WS, threadId: THREAD, revisionId: view.revision_id, revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view }; }); } finally { rd.close(); }
}
function makeProvider(t, f, options = {}) {
  const reader = createStorageRetrievalReader({ dataDir: f.data });
  const handle = createM3AssociationProvider({ dataDir: f.data, reader, models: { available: false }, ...options });
  t.after(() => { try { handle.close(); } catch {} try { reader.close(); } catch {} }); return handle;
}
function hostPayload(text) { return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } }, messages: [{ id: 'u-accept', role: 'user', content: [{ type: 'text', text }] }] }; }
function decisionFor(text) { return { kind: 'accept', messages: [{ id: 'real-user', role: 'user', content: [{ type: 'text', text }], source: { kind: 'human-input' } }], systemPrompt: 'host prompt unchanged', history: [{ role: 'assistant', content: 'old history unchanged' }], metadata: { host: 'synthetic-accept' } }; }
async function makeAssembler(t, f, provider, rulesProvider) {
  let n = 0; const asm = await createContinuityAssembler({ dataDir: f.data, runtime: f.actor, clock: () => AT, ids: () => 'm3acc-' + (++n), rulesProvider, associationProvider: provider });
  t.after(async () => { try { await asm.close(); } catch {} }); return asm;
}

test('M3-ACC-01 one verified report: retrospective reference binds to real storage item; query uses real ledger goal/terms, gated memory appended after rules+card without changing host slots', async (t) => {
  const f = await fixture(); t.after(async () => f.close());
  const item = await report(f.actor, { itemId: 'acc-report-unique', title: '问题处理复盘报告', summary: '那次故障采取事务回滚后重试，并补充回归验证。' });
  assert.equal(item.verification, 'verified'); assert.equal(item.status, 'active');
  const handle = makeProvider(t, f);
  const utterance = '上次那份报告里，那个问题最后是怎么处理的？';
  const payload = hostPayload(utterance); const decision = decisionFor(utterance);
  const asm = await makeAssembler(t, f, handle.provider, () => ({ rules: [{ id: 'acc-rule-prefix', versionHash: 'v1', text: '受保护规则：仅本地验证，不访问网络。' }] }));
  const result = await asm.listener(payload, async () => decision); const trace = getContinuityAssemblyTrace(result);
  const kinds = result.messages.slice(1).map((m) => m.source.kind);
  assert.deepEqual(kinds.slice(0, 2), [PROTECTED_RULES_SOURCE_KIND, CONTINUATION_SOURCE_KIND], JSON.stringify({ kinds, at: trace.providers && trace.providers.association && trace.providers.association.providerTrace }));
  const at = trace.providers.association; const pt = at.providerTrace;
  assert.equal(pt.reference.status, 'bound', JSON.stringify(pt.reference));
  assert.equal(pt.reference.mentions[0].resolved.id, item.itemId);
  assert.equal(pt.reference.mentions[0].rule, 'unique_antecedent');
  assert.equal(pt.needRetrieval, true); assert.equal(pt.status, 'selected', JSON.stringify({ status: pt.status, reasons: pt.reasons, gate: pt.gate, channels: pt.channels }));
  assert.equal(at.count, 1); assert.equal(at.appended, true); assert.equal(at.messages.length, 1);
  assert.equal(kinds[2], 'engram-association');
  const am = result.messages[at.messages[0].messageIndex]; assert.equal(am.source.kind, 'engram-association'); assert.equal(am.source.form, 'association-memory'); assert.equal(am.source.provider, 'm3-hybrid');
  assert.ok(am.content[0].text.startsWith('【忆痕·联想记忆｜非用户新指令｜仅供参照】\n'));
  assert.ok(am.content[0].text.includes('事务回滚后重试')); assert.equal(am.source.itemRefs[0].contentHash, item.contentHash); assert.equal(am.source.itemRefs[0].itemId, item.itemId);
  assert.equal(am.source.queryId, pt.plan.queryId); assert.equal(am.source.bundleHash, pt.bundleHash); assert.equal(am.source.scopeKey, NWS);
  assert.equal(trace.budget.bySlot.association, at.messages[0].tokens); assert.ok(at.messages[0].tokens > 0);
  assert.equal(result.systemPrompt, 'host prompt unchanged'); assert.deepEqual(result.history, decision.history); assert.equal(result.messages[0].source.kind, 'human-input');
  // The user text is not the only query source: actual ledger goal contributes SQLite/回滚 terms absent from a vague utterance.
  assert.equal(/SQLite|迁移|回滚|锁超时/.test(utterance), false, 'user wording carries none of the topic terms');
  assert.ok(pt.plan.semanticChars > Array.from(utterance).length + Array.from(item.title).length, 'semantic query includes ledger goal/open-item hints beyond utterance and anchor title');
});

test('M3-ACC-02 two verified reports -> ambiguous, zero association candidates guessed; clarify is a separate material after card only', async (t) => {
  const f = await fixture(); t.after(async () => f.close());
  const a = await report(f.actor, { itemId: 'acc-report-alpha', title: 'SQLite 迁移锁超时回滚复盘报告', summary: 'SQLite 迁移锁超时回滚经验：锁超时后回滚事务并重试。' });
  const b = await report(f.actor, { itemId: 'acc-report-beta', title: 'SQLite 迁移锁超时回滚备份恢复报告', summary: 'SQLite 迁移锁超时回滚经验：从备份恢复并重试迁移。' });
  const handle = makeProvider(t, f);
  const asm = await makeAssembler(t, f, handle.provider);
  const result = await asm.listener(hostPayload('上次那份报告里，SQLite 迁移锁超时回滚是怎么解决的？'), async () => decisionFor('上次那份报告里，SQLite 迁移锁超时回滚是怎么解决的？'));
  const tr = getContinuityAssemblyTrace(result); const pt = tr.providers.association.providerTrace;
  assert.equal(pt.reference.status, 'ambiguous', JSON.stringify(pt.reference)); assert.ok(pt.reference.mentions[0].candidates.length >= 2);
  assert.deepEqual(pt.selected, [], 'ambiguity must never select or inject memory'); assert.equal(pt.needRetrieval, false); assert.equal(pt.reason, 'reference-ambiguous'); assert.equal(pt.status, 'ambiguous');
  assert.equal(tr.providers.association.appended, false); assert.equal(tr.providers.association.count, 0); assert.equal(tr.budget.bySlot.association, 0);
  assert.equal(result.messages.some((m) => m.source.kind === 'engram-association'), false);
  const clar = result.messages.find((m) => m.source.kind === 'engram-clarify'); assert.ok(clar);
  assert.ok(result.messages.indexOf(clar) > result.messages.findIndex((m) => m.source.kind === CONTINUATION_SOURCE_KIND));
  assert.ok(clar.content[0].text.includes(a.title) && clar.content[0].text.includes(b.title), JSON.stringify(clar.content));
});

test('M3-ACC-03 claimed/unverified rows never recalled; generic 继续 performs no long-term lookup; broken provider isolated while rules/card remain', async (t) => {
  const f = await fixture(); t.after(async () => f.close());
  const good = await report(f.actor, { itemId: 'acc-only-verified', title: '并发写入串行化复盘报告', summary: '并发写入冲突时采用单通道串行执行并延迟重试，已回归验证。' });
  await report(f.actor, { itemId: 'acc-claimed-draft', title: '并发写入串行化未确认草稿', summary: '并发写入冲突时单通道串行执行，高可信臆测加载更快。', verification: 'claimed' });
  await report(f.actor, { itemId: 'acc-unknown-row', title: '并发写入串行化未知记录', summary: '并发写入冲突时单通道串行执行，未知来源声称已验证。', verification: 'unknown' });
  const handle = makeProvider(t, f); const q = '以前并发写入冲突单通道串行执行的经验是怎么解决的？';
  const hit = await handle.provider(providerCtx(f.data, q));
  assert.equal(hit.trace.status, 'selected', JSON.stringify({ status: hit.trace.status, reasons: hit.trace.reasons, gate: hit.trace.gate, selected: hit.trace.selected }));
  assert.deepEqual(hit.trace.selected.map((s) => s.itemId), [good.itemId]); assert.equal(hit.association.length, 1);
  assert.equal(JSON.stringify(hit.association).includes('高可信臆测'), false); assert.equal(JSON.stringify(hit.association).includes('未知来源声称'), false);
  for (const skip of ['继续', '接着']) { const n = await handle.provider(providerCtx(f.data, skip)); assert.deepEqual(n.association, []); assert.equal(n.trace.needRetrieval, false); assert.equal(n.trace.reason, 'current-work-not-search'); assert.equal(n.trace.channels, null); }
  // An injected provider fault must not suppress protected rules/cards or mutate host decision slots.
  let called = 0; const asm = await makeAssembler(t, f, async () => { called++; throw new Error('synthetic association fault'); }, () => ({ rules: [{ id: 'acc-isolation-rule', versionHash: 'v1', text: '隔离探针：规则和续接卡仍必须交付。' }] }));
  const faultResult = await asm.listener(hostPayload('请继续当前工作。'), async () => decisionFor('请继续当前工作。')); const ft = getContinuityAssemblyTrace(faultResult);
  assert.equal(called, 1); assert.equal(ft.outcome, 'appended'); assert.deepEqual(faultResult.messages.slice(1).map((m) => m.source.kind), [PROTECTED_RULES_SOURCE_KIND, CONTINUATION_SOURCE_KIND]);
  assert.equal(faultResult.messages.some((m) => m.source.kind === 'engram-association'), false); assert.deepEqual(ft.warnings.some((w) => JSON.stringify(w).includes('association')), true, JSON.stringify(ft.warnings));
});

test('M3-ACC-04 same verified report registered both as M3 storage item and M2 ledger evidence is one antecedent, not ambiguous duplicate', async (t) => {
  const f = await fixture(); t.after(async () => f.close());
  const reportPath = 'out/migration-lock-retrospective.md'; const reportHash = sha('same physical report bytes');
  const writeEv = await f.actor.m2.appendEvent({ threadId: THREAD, kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: reportPath, sha256: reportHash, bytes: 28 }, at: T2 });
  const verifyEv = await f.actor.m2.appendEvent({ threadId: THREAD, kind: 'artifact_verified', source: 'tool', authority: 'deterministic', payload: { artifact: reportPath, artifactHash: reportHash, ok: true }, at: T2 });
  const ev = await f.actor.m2.addEvidence({ evidenceId: 'ev-acc-same-report', threadId: THREAD, kind: 'artifact', sourceEventId: writeEv.event.eventId, locator: reportPath, contentHash: reportHash, verification: 'verified', verifiedByEventId: verifyEv.event.eventId, at: T2 });
  assert.equal(ev.evidence.verification, 'verified');
  const item = await report(f.actor, { itemId: 'acc-report-ledger-linked', title: '迁移锁超时回滚复盘报告', summary: '那次故障采取事务回滚后重试，并补充回归验证。', locatorPath: reportPath, contentHash: reportHash, originEvidenceId: 'ev-acc-same-report' });
  assert.equal(item.contentHash, reportHash);
  const handle = makeProvider(t, f); const direct = await handle.provider(providerCtx(f.data, '上次那份报告里，那个问题最后是怎么处理的？'));
  assert.equal(direct.trace.reference.status, 'bound', JSON.stringify({ reference: direct.trace.reference, selected: direct.trace.selected, gate: direct.trace.gate, warnings: direct.trace.warnings }));
  assert.ok(direct.trace.reference.mentions[0].resolved.id === item.itemId || direct.trace.reference.mentions[0].resolved.id === 'ev-acc-same-report');
  assert.equal(direct.association.length, 1); assert.equal(direct.association[0].itemRefs.length, 1, 'same report must not be materialized twice'); assert.equal(direct.association[0].itemRefs[0].contentHash, reportHash);
});
