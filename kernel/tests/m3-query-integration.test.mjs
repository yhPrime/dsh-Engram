/**
 * M3 integration tests: real M2 actor/ledger (isolated os.tmpdir synthetic store)
 * + real assembler hook + M3 association provider. The long-term memory reader is
 * the explicit in-memory adapter with verified synthetic rows; models are off
 * (available:false) so no embedding/rerank model or network is involved.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openM2Runtime } from '../persistence/m2-runtime.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { createContinuityAssembler, getContinuityAssemblyTrace, PROTECTED_RULES_SOURCE_KIND, ASSOCIATION_SOURCE_KIND, CLARIFY_SOURCE_KIND } from '../continuity/assembler.js'
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js'
import { createM3AssociationProvider, deriveLedgerArtifacts } from '../continuity/association-provider.js'
import { createInMemoryMemoryReader, ASSOCIATION_HEADER } from '../continuity/memory-retrieval.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'

const T0 = '2026-12-19T02:00:00.000Z'
const T1 = '2026-12-19T02:01:00.000Z'
const T2 = '2026-12-19T02:02:00.000Z'
const WS = 'C:\\Work\\M3Integration'
const SESSION = 'sess-m3-int'
const THREAD = 'th_m3_int'
const OBSERVED_AT = '2026-12-19T03:00:00.000Z'
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const REPORT_PATH = 'out/迁移锁超时复盘报告.md'
const REPORT_HASH = sha('m3 synthetic report bytes')
const NWS = normalizeWorkspaceKey(WS)
const VIEW = {
  goal: '完成 SQLite 迁移锁超时回滚修复并验证',
  constraints: ['仅本地 SQLite', '迁移必须在事务内'],
  plan: ['复现迁移锁超时', '实现回滚重试并补回归验证'],
  done: [],
  decisions: ['采用事务回滚后重试'],
  deliverables: [],
  blockers: ['尚未完成回归验证'],
  next_steps: ['补充锁超时回归测试'],
}
const HISTORICAL = '以前 SQLite 迁移锁超时回滚的经验是怎么解决的？'
const REPORT_ITEM = {
  id: 'm3-item-report-0001',
  type: 'report',
  itemKind: 'report',
  title: 'SQLite 迁移锁超时回滚复盘报告',
  summary: 'SQLite 迁移锁超时回滚经验：迁移锁超时后回滚并重试，并补充回归验证。',
  scopeKey: NWS,
  verification: 'verified',
  status: 'active',
  contentHash: REPORT_HASH,
  path: REPORT_PATH,
  originThreadId: THREAD,
  originEvidenceId: 'ev_m3_report',
  observedAt: OBSERVED_AT,
}

function makeDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m3-int-'))
  return dir
}
const deferredCleanups = new WeakMap()
function deferredCleanup(t, fn) {
  if (!deferredCleanups.has(t)) deferredCleanups.set(t, [])
  deferredCleanups.get(t).push(fn)
}
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const db = openWriterConnection(primaryDbPath(dir))
  migrateDatabase(db, { appliedBy: 'm3-query-integration-test', now: () => Date.parse(T0) })
  db.close()
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm3-int-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 })
}
async function setup(t) {
  const dir = makeDir(t)
  makeM1Dir(dir)
  const actor = await openM2Runtime({ dataDir: dir, actor: 'm3-query-int-test', actorId: 'm3:int' })
  // Single teardown hook: close later-created handles LIFO, then the actor, and only then remove the directory.
  t.after(async () => {
    const pending = deferredCleanups.get(t) || []
    for (let i = pending.length - 1; i >= 0; i -= 1) { try { await pending[i]() } catch {} }
    try { await actor.close() } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
  })
  await actor.m2.startThread({ threadId: THREAD, workspaceKey: WS, title: 'SQLite 迁移锁超时回滚修复', userText: '继续当前工作', view: structuredClone(VIEW), at: T0 })
  await actor.m2.applyBinding({ sessionId: SESSION, workspaceKey: WS, currentUserFact: { explicitThreadId: THREAD }, at: T1 })
  return { dir, actor }
}
function snapshot(dir, fn) {
  const reader = openM2ReadIndex(dir)
  try { return reader.withSnapshot(fn) } finally { reader.close() }
}
function viewOf(dir) { return snapshot(dir, (snap) => snap.ledger.getWorkView(THREAD)) }
function hostPayload(text) {
  return {
    agent: { id: SESSION, session: { id: SESSION, header: { cwd: WS } } },
    messages: [{ id: 'u-host-1', role: 'user', content: [{ type: 'text', text }] }],
  }
}
function hostDecision(text) {
  return {
    kind: 'accept',
    messages: [{ id: 'real-user', role: 'user', content: [{ type: 'text', text }], source: { kind: 'human-input' } }],
    systemPrompt: '宿主系统提示不改',
    history: [{ role: 'assistant', content: '旧历史不改' }],
    metadata: { host: 'synthetic-m3' },
  }
}
function rulesProvider() {
  return { rules: [{ id: 'rule-local', versionHash: 'v1', text: '受保护规则：始终仅在本机操作，不访问网络。' }] }
}
function providerContext(dir, payload) {
  const view = viewOf(dir)
  return {
    payload, actor: null, sessionId: SESSION, contextEpoch: 0, workspaceKey: WS,
    threadId: THREAD, revisionId: view.revision_id, revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view,
  }
}
async function makeAssembler(t, fx, associationProvider) {
  let idCounter = 0
  const asm = await createContinuityAssembler({
    dataDir: fx.dir, runtime: fx.actor,
    clock: () => OBSERVED_AT,
    ids: () => 'msg-' + (++idCounter),
    rulesProvider,
    associationProvider,
  })
  deferredCleanup(t, async () => { try { await asm.close() } catch {} })
  return asm
}

test('M3-Q-INT-01 real ledger verified report anchors the query bundle; gated association reaches the real assembler after rules and card', async (t) => {
  const fx = await setup(t)
  const writeEv = await fx.actor.m2.appendEvent({ threadId: THREAD, kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: REPORT_PATH, sha256: REPORT_HASH, bytes: 27 }, at: T2 })
  const verifyEv = await fx.actor.m2.appendEvent({ threadId: THREAD, kind: 'artifact_verified', source: 'tool', authority: 'deterministic', payload: { artifact: REPORT_PATH, artifactHash: REPORT_HASH, ok: true }, at: T2 })
  const added = await fx.actor.m2.addEvidence({ evidenceId: 'ev_m3_report', threadId: THREAD, kind: 'artifact', sourceEventId: writeEv.event.eventId, locator: REPORT_PATH, contentHash: REPORT_HASH, verification: 'verified', verifiedByEventId: verifyEv.event.eventId, at: T2 })
  assert.equal(added.evidence.verification, 'verified')
  const draftPath = 'out/迁移草稿.md'
  const draftHash = sha('m3 synthetic draft bytes')
  const claimEv = await fx.actor.m2.appendEvent({ threadId: THREAD, kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: draftPath, sha256: draftHash }, at: T2 })
  const claimed = await fx.actor.m2.addEvidence({ evidenceId: 'ev_m3_claimed', threadId: THREAD, kind: 'artifact', sourceEventId: claimEv.event.eventId, locator: draftPath, contentHash: draftHash, verification: 'claimed', at: T2 })
  assert.equal(claimed.evidence.verification, 'claimed')

  const derived = snapshot(fx.dir, (snap) => deriveLedgerArtifacts({ ledger: snap.ledger, threadId: THREAD, scopeKey: NWS }))
  assert.deepEqual(derived.verified.map((a) => a.id), ['ev_m3_report'])
  assert.deepEqual(derived.claimed.map((a) => a.id), ['ev_m3_claimed'])
  assert.equal(derived.verified[0].id, 'ev_m3_report')
  assert.equal(derived.verified[0].evidenceRefIds[0], 'ev_m3_report')
  assert.equal(derived.verified[0].path, REPORT_PATH)
  assert.equal(derived.verified[0].contentHash, REPORT_HASH)
  assert.equal(derived.verified[0].itemKind, 'report')
  assert.ok(!derived.verified.some((a) => a.id === 'ev_m3_claimed'), 'claimed evidence never becomes a verified anchor')

  const reader = createInMemoryMemoryReader({ items: [REPORT_ITEM] })
  const handle = createM3AssociationProvider({ dataDir: fx.dir, reader, models: { available: false } })
  deferredCleanup(t, () => { try { handle.close() } catch {} })

  const payload = hostPayload(HISTORICAL)
  const direct = await handle.provider(providerContext(fx.dir, payload))
  assert.equal(direct.trace.status, 'selected', JSON.stringify({ status: direct.trace.status, reasons: direct.trace.reasons, gate: direct.trace.gate, reference: direct.trace.reference, plan: direct.trace.plan }))
  assert.equal(direct.association.length, 1)
  const trace0 = direct.trace
  assert.equal(trace0.reference.status, 'none')
  assert.equal(trace0.needRetrieval, true)
  assert.match(trace0.plan.queryId, /^mq_[0-9a-f]{24}$/)
  assert.equal(trace0.channels.dense.status, 'unavailable')
  assert.equal(trace0.channels.dense.reason, 'model-embed-unavailable')
  assert.ok(trace0.gate.some((g) => g.itemId === 'm3-item-report-0001' && g.passed === true))
  assert.equal(trace0.selected[0].itemId, 'm3-item-report-0001')
  const sources = new Map(trace0.sources.map((s) => [s.id, s]))
  assert.equal(sources.get('memory.deliverable').status, 'available')
  assert.equal(sources.get('memory.experience').status, 'unavailable')
  assert.equal(sources.get('memory.experience').reason, 'legacy-reader-not-configured')
  assert.equal(sources.get('model.embed').status, 'unavailable')
  assert.equal(direct.association[0].text.startsWith(ASSOCIATION_HEADER + '\n'), true)
  assert.equal(direct.association[0].text.includes('SQLite 迁移锁超时回滚经验'), true)
  assert.equal(direct.association[0].text.includes('• [交付物｜已核验｜'), true)
  assert.equal(direct.association[0].itemRefs[0].itemId, 'm3-item-report-0001')
  assert.equal(direct.association[0].itemRefs[0].contentHash, REPORT_HASH)
  assert.match(direct.association[0].queryId, /^mq_/)

  const asm = await makeAssembler(t, fx, handle.provider)
  const decision = hostDecision(HISTORICAL)
  const result = await asm.listener(payload, async () => decision)
  assert.equal(result, decision)
  assert.equal(result.messages.length, 4)
  assert.equal(result.messages[0].id, 'real-user')
  const [ruleMsg, cardMsg, assocMsg] = result.messages.slice(1)
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND)
  assert.ok(ruleMsg.content[0].text.includes('受保护规则'))
  assert.equal(cardMsg.source.kind, CONTINUATION_SOURCE_KIND)
  assert.equal(assocMsg.source.kind, ASSOCIATION_SOURCE_KIND)
  assert.equal(assocMsg.source.kind, 'engram-association')
  assert.equal(assocMsg.role, 'user')
  assert.equal(assocMsg.source.form, 'association-memory')
  assert.equal(assocMsg.source.provider, 'm3-hybrid')
  assert.equal(assocMsg.content[0].text, direct.association[0].text)
  assert.equal(assocMsg.source.itemRefs[0].itemId, 'm3-item-report-0001')
  assert.equal(assocMsg.source.scopeKey, NWS)
  assert.match(assocMsg.source.queryId, /^mq_/)
  assert.match(assocMsg.source.bundleHash, /^[0-9a-f]{64}$/)
  assert.equal(typeof assocMsg.source.tokens, 'number')
  assert.ok(assocMsg.source.tokens > 0)

  const trace = getContinuityAssemblyTrace(result)
  assert.ok(trace)
  assert.equal(trace.outcome, 'appended')
  assert.equal(trace.appended, true)
  assert.equal(trace.providers.association.appended, true)
  assert.equal(trace.providers.association.count, 1)
  assert.equal(trace.providers.association.messageId, assocMsg.id)
  assert.equal(trace.providers.association.messageIndex, 3)
  assert.equal(trace.providers.association.messages.length, 1)
  assert.equal(trace.providers.association.messages[0].messageIndex, 3)
  assert.equal(trace.providers.association.providerTrace.status, 'selected')
  assert.ok(trace.budget.bySlot.protected_rules > 0)
  assert.equal(trace.budget.bySlot.continuation_full, trace.card.tokens)
  assert.equal(trace.budget.bySlot.evidence, 0)
  assert.equal(trace.budget.bySlot.association, assocMsg.source.tokens)
  assert.equal(trace.budget.newAddedTokens, trace.card.tokens + trace.budget.bySlot.association)
  assert.ok(trace.budget.newAddedTokens <= 1000)
})

test('M3-Q-INT-02 short generic turn "继续" does not trigger long-term search and injects no association', async (t) => {
  const fx = await setup(t)
  const reader = createInMemoryMemoryReader({ items: [REPORT_ITEM] })
  const handle = createM3AssociationProvider({ dataDir: fx.dir, reader, models: { available: false } })
  deferredCleanup(t, () => { try { handle.close() } catch {} })
  const asm = await makeAssembler(t, fx, handle.provider)
  const decision = hostDecision('继续')
  const result = await asm.listener(hostPayload('继续'), async () => decision)
  assert.equal(result.messages.length, 3)
  assert.deepEqual(result.messages.slice(1).map((m) => m.source.kind), [PROTECTED_RULES_SOURCE_KIND, CONTINUATION_SOURCE_KIND])
  assert.equal(result.messages.some((m) => m.source && m.source.kind === ASSOCIATION_SOURCE_KIND), false)
  const trace = getContinuityAssemblyTrace(result)
  assert.equal(trace.outcome, 'appended')
  assert.equal(trace.providers.association.appended, false)
  assert.equal(trace.providers.association.count, 0)
  assert.equal(trace.providers.association.providerTrace.status, 'not-needed')
  assert.equal(trace.providers.association.providerTrace.needRetrieval, false)
  assert.equal(trace.providers.association.providerTrace.reason, 'current-work-not-search')
  assert.equal(trace.budget.bySlot.association, 0)
  assert.equal(trace.budget.newAddedTokens, trace.card.tokens)
  assert.ok(trace.card.tokens > 0)
})

test('M3-Q-INT-03 without a configured M3 reader the provider reports unavailable and the assembler still appends rules and card', async (t) => {
  const fx = await setup(t)
  const handle = createM3AssociationProvider({ dataDir: fx.dir, models: { available: false } })
  deferredCleanup(t, () => { try { handle.close() } catch {} })
  const payload = hostPayload(HISTORICAL)
  const direct = await handle.provider(providerContext(fx.dir, payload))
  assert.equal(direct.trace.needRetrieval, true)
  assert.deepEqual(direct.association, [])
  assert.equal(direct.trace.status, 'unavailable')
  assert.equal(direct.trace.reason, 'm3-reader-not-configured')
  assert.equal(direct.trace.sources.find((s) => s.id === 'memory.deliverable').status, 'unavailable')
  assert.equal(direct.trace.sources.find((s) => s.id === 'memory.deliverable').reason, 'm3-reader-not-configured')
  const asm = await makeAssembler(t, fx, handle.provider)
  const decision = hostDecision(HISTORICAL)
  const result = await asm.listener(payload, async () => decision)
  assert.equal(result.messages.length, 3)
  assert.deepEqual(result.messages.slice(1).map((m) => m.source.kind), [PROTECTED_RULES_SOURCE_KIND, CONTINUATION_SOURCE_KIND])
  const trace = getContinuityAssemblyTrace(result)
  assert.equal(trace.outcome, 'appended')
  assert.equal(trace.providers.association.appended, false)
  assert.equal(trace.providers.association.count, 0)
  assert.equal(trace.providers.association.providerTrace.status, 'unavailable')
  assert.equal(trace.providers.association.providerTrace.reason, 'm3-reader-not-configured')
  assert.equal(trace.budget.bySlot.association, 0)
  assert.ok(trace.budget.bySlot.continuation_full > 0)
})

test('M3-Q-INT-04 ambiguous "上次那份报告" lists candidates only and injects zero association memory', async (t) => {
  const fx = await setup(t)
  const items = [
    { ...REPORT_ITEM, id: 'report-alpha-0001', title: '数据库迁移锁超时复盘报告', summary: 'SQLite 迁移锁超时后回滚重试的处理经过。', contentHash: sha('alpha report') },
    { ...REPORT_ITEM, id: 'report-beta-0002', title: '缓存一致性排查报告', summary: '缓存失效时的一致性排查记录。', contentHash: sha('beta report') },
  ]
  const reader = createInMemoryMemoryReader({ items })
  const handle = createM3AssociationProvider({ dataDir: fx.dir, reader, models: { available: false } })
  deferredCleanup(t, () => { try { handle.close() } catch {} })
  const utterance = '上次那份报告里锁超时是怎么解决的？'
  const payload = hostPayload(utterance)
  const direct = await handle.provider(providerContext(fx.dir, payload))
  assert.equal(direct.trace.reference.status, 'ambiguous', JSON.stringify(direct.trace.reference))
  assert.deepEqual(direct.association, [])
  assert.equal(direct.trace.status, 'ambiguous')
  assert.equal(direct.trace.needRetrieval, false)
  assert.equal(direct.trace.reason, 'reference-ambiguous')
  assert.equal(Array.isArray(direct.clarification), true)
  assert.equal(direct.clarification.length, 1)
  const clarify = direct.clarification[0]
  assert.equal(clarify.kind, CLARIFY_SOURCE_KIND)
  assert.equal(clarify.text.startsWith('【忆痕·指代待澄清｜非用户新指令】'), true)
  assert.ok(clarify.candidates.length >= 2 && clarify.candidates.length <= 3)
  const candidateKeys = new Set(clarify.candidates.flatMap((c) => Object.keys(c)))
  assert.equal(candidateKeys.has('title'), true)
  assert.equal(candidateKeys.has('why'), true)
  assert.equal(candidateKeys.has('summary'), false)
  assert.equal(direct.trace.clarification.kind, 'candidate-list')

  const asm = await makeAssembler(t, fx, handle.provider)
  const decision = hostDecision(utterance)
  const result = await asm.listener(payload, async () => decision)
  assert.equal(result.messages.length, 4)
  const [ruleMsg, cardMsg, clarifyMsg] = result.messages.slice(1)
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND)
  assert.equal(cardMsg.source.kind, CONTINUATION_SOURCE_KIND)
  assert.equal(clarifyMsg.source.kind, CLARIFY_SOURCE_KIND)
  assert.equal(clarifyMsg.source.kind, 'engram-clarify')
  assert.equal(clarifyMsg.source.form, 'reference-clarification')
  assert.equal(clarifyMsg.role, 'user')
  assert.equal(clarifyMsg.source.candidates.length, clarify.candidates.length)
  assert.equal(clarifyMsg.content[0].text, clarify.text)
  assert.equal(result.messages.some((m) => m.source && m.source.kind === ASSOCIATION_SOURCE_KIND), false)
  const trace = getContinuityAssemblyTrace(result)
  assert.equal(trace.outcome, 'appended')
  assert.equal(trace.providers.association.appended, false)
  assert.equal(trace.providers.association.count, 0)
  assert.equal(trace.providers.association.clarification.appended, true)
  assert.equal(trace.providers.association.clarification.messageId, clarifyMsg.id)
  assert.equal(trace.providers.association.clarification.messageIndex, 3)
  assert.equal(trace.providers.association.providerTrace.status, 'ambiguous')
  assert.equal(trace.budget.bySlot.association, 0)
})

test('M3-Q-INT-05 a failing retrieval reader is isolated: zero association, explicit trace, rules and card remain intact', async (t) => {
  const fx = await setup(t)
  const brokenReader = {
    listItems() { return [REPORT_ITEM] },
    searchLexical() { throw new Error('synthetic offline index') },
  }
  const handle = createM3AssociationProvider({ dataDir: fx.dir, reader: brokenReader, models: { available: false } })
  deferredCleanup(t, () => { try { handle.close() } catch {} })
  const asm = await makeAssembler(t, fx, handle.provider)
  const payload = hostPayload(HISTORICAL)
  const decision = hostDecision(HISTORICAL)
  const result = await asm.listener(payload, async () => decision)
  assert.equal(result.messages.length, 3)
  const [ruleMsg, cardMsg] = result.messages.slice(1)
  assert.equal(ruleMsg.source.kind, PROTECTED_RULES_SOURCE_KIND)
  assert.equal(cardMsg.source.kind, CONTINUATION_SOURCE_KIND)
  assert.ok(ruleMsg.content[0].text.includes('受保护规则'))
  assert.ok(cardMsg.content[0].text.length > 0)
  const trace = getContinuityAssemblyTrace(result)
  assert.equal(trace.outcome, 'appended')
  assert.equal(trace.appended, true)
  assert.equal(trace.providers.association.appended, false)
  assert.equal(trace.providers.association.count, 0)
  assert.equal(trace.providers.association.messageId, null)
  const pt = trace.providers.association.providerTrace
  assert.equal(pt.status, 'zero')
  assert.equal(pt.selected.length, 0)
  assert.ok(pt.reasons.includes('lexical-unavailable'))
  assert.equal(trace.budget.bySlot.association, 0)
  assert.ok(trace.budget.bySlot.continuation_full > 0)
})
