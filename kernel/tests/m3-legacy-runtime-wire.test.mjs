/** M3 legacy runtime wire tests. Synthetic SQLite only under os.tmpdir(); no real .exp/profile/model/network. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { openWriterConnection, migrateDatabase, primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME, openEngramRuntime, openM2ReadIndex } from '../persistence/index.js'
import { actorPutNode } from './helpers/m1-contract-api.mjs'
import { evaluateExperienceGovernance, workspaceKeyOf } from '../memory-governance.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { createLegacyBridgedRetrievalReader, LEGACY_BRIDGE_AUTHORITY, LEGACY_BRIDGE_CODES } from '../continuity/legacy-association-bridge.js'
import { createStorageRetrievalReader } from '../continuity/storage-retrieval-reader.js'
import { createM3AssociationProvider } from '../continuity/association-provider.js'
import { ASSOCIATION_HEADER } from '../continuity/memory-retrieval.js'
import { createContinuityAssembler, getContinuityAssemblyTrace, ASSOCIATION_SOURCE_KIND } from '../continuity/assembler.js'
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js'

const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const NOW = Date.parse('2026-12-19T12:00:00.000Z')
const ROOT_WS = 'C:/Synthetic/LegacyWire/Alpha'
const ROOT_BETA = 'C:/Synthetic/LegacyWire/Beta'
const WS = normalizeWorkspaceKey(ROOT_WS)
const BETA_WS = normalizeWorkspaceKey(ROOT_BETA)
const LEGACY_ALPHA = workspaceKeyOf(ROOT_WS)
const LEGACY_BETA = workspaceKeyOf(ROOT_BETA)
const T0 = '2026-12-19T04:00:00.000Z'
const THREAD = 'th_m3_legacy_wire'
const SESSION = 'sess-m3-legacy-wire'
const T_ALPHA = 'gam-legacy-wire-alpha'
const T_BETA = 'gam-legacy-wire-beta'
const T_EXCLUDED = 'gam-legacy-wire-claimed'
const DENSE_ID = 'm3i_legacy_wire_dense_report'
const OTHER_REPORT_ID = 'm3i_legacy_wire_cache_report'
const QUERY_HISTORY = '以前 SQLite 迁移校验 PRAGMA integrity_check WAL 恢复经验？'
const BASE_VIEW = {
  goal: '完成 SQLite 迁移校验并补齐备份恢复检查',
  constraints: ['仅本地 SQLite', '校验必须基于真实合成库'],
  plan: ['执行迁移校验', '复核备份恢复检查'],
  done: [], decisions: ['采用 integrity_check 校验数据库'], deliverables: [],
  blockers: ['WAL 恢复尚未验证'], next_steps: ['补充 WAL 恢复回归测试'],
}
let tick = 0
const at = () => new Date(Date.parse(T0) + (++tick) * 1000).toISOString()
function manualGovernance(key = LEGACY_ALPHA, cwd = ROOT_WS, overrides = {}) {
  return { version: 1, kind: 'experience', level: 'trusted', reason: 'manual-reviewed', confirmedBy: 'user', scope: 'workspace', workspaceKey: key, source: { kind: 'explicit-record', cwd }, evidence: { verification: 'manual-review', reviewAfter: 'provided', appliesTo: 'provided', notApplicable: 'not-provided', reviewNote: 'provided', feedback: { helped: 0, hurt: 0, neutral: 0 } }, ...overrides }
}
function hostPayload(text) {
  return { agent: { id: SESSION, session: { id: SESSION, header: { cwd: ROOT_WS } } }, messages: [{ id: 'u-host-1', role: 'user', content: [{ type: 'text', text }] }] }
}
function probeReader(label, { dense = true } = {}) {
  const legacyItem = (id, overrides = {}) => ({ id, kind: 'experience', itemKind: 'experience', type: 'experience', scopeKey: LEGACY_ALPHA, title: '旧治理 SQLite 迁移校验与备份恢复经验', summary: 'PRAGMA integrity_check 校验并检查 WAL 恢复。', statement: 'PRAGMA integrity_check 校验并检查 WAL 恢复。', text: '', verification: 'verified', status: 'active', authority: LEGACY_BRIDGE_AUTHORITY, contentHash: null, provenance: { source: 'm1.gam.materialized' }, ...overrides })
  const storageItem = (id, overrides = {}) => ({ id, itemId: id, kind: 'report', itemKind: 'report', scopeKey: WS, title: '当前 SQLite 迁移校验交付物', summary: '迁移校验与备份恢复记录。', statement: '', text: '', verification: 'verified', status: 'active', contentHash: 'a'.repeat(64), ...overrides })
  return { label, storageItem, legacyItem, calls: { legacyScopes: [], storageScopes: [], legacyDense: 0 }, storageDenseCalls: 0 }
}

test('LEG-01 bridge: explicit legacy scope mapping, provenance, dedupe, dense isolation and failure accounting', () => {
  const legacy = probeReader('legacy')
  const storage = probeReader('storage')
  const legacyItem = legacy.legacyItem
  const legacyRaw = {
    searchLexical({ scopeKeys, limit }) { legacy.calls.legacyScopes.push([...scopeKeys]); return [{ item: legacyItem('legacy-1'), matchedTerms: ['迁移', '恢复'], lexicalScore: 0.6 }, { item: legacyItem('shared-id'), matchedTerms: ['恢复'], lexicalScore: 0.4 }, { item: legacyItem('wrong-scope', { scopeKey: LEGACY_BETA }), matchedTerms: ['迁移'], lexicalScore: 1 }, { item: legacyItem('spoofed-authority', { authority: 'someone-else' }), matchedTerms: ['迁移'], lexicalScore: 1 }].slice(0, limit) },
    searchDense() { legacy.calls.legacyDense += 1; return [{ itemId: 'legacy-1', cosine: 1 }] },
    getItems(ids, { scopeKeys } = {}) { legacy.calls.legacyScopes.push(['get', ...scopeKeys]); return ids.map((id) => legacyItem(id)).filter((i) => scopeKeys.includes(LEGACY_ALPHA)) },
    listItems({ scopeKeys }) { legacy.calls.legacyScopes.push(['list', ...scopeKeys]); return [legacyItem('legacy-1'), legacyItem('shared-id')] },
  }
  const storageRaw = {
    searchLexical({ scopeKeys }) { storage.calls.storageScopes.push([...scopeKeys]); return [{ item: storage.storageItem('shared-id', { title: '当前交付物胜出' }), matchedTerms: ['迁移', '校验'], lexicalScore: 0.8 }, { item: storage.storageItem('storage-1'), matchedTerms: ['迁移'], lexicalScore: 0.5 }] },
    searchDense({ topK }) { storage.storageDenseCalls += 1; return [{ itemId: 'storage-1', cosine: 0.9 }, { itemId: 'legacy-1', item: legacyItem('legacy-1'), cosine: 1 }].slice(0, topK) },
    getItems(ids) { return ids.filter((id) => id !== 'legacy-1').map((id) => storage.storageItem(id)) },
    listItems() { return [storage.storageItem('storage-1'), storage.storageItem('shared-id', { title: 'current shared' })] },
  }
  const reader = createLegacyBridgedRetrievalReader({ storageReader: storageRaw, legacyReader: legacyRaw })
  assert.deepEqual(legacy.calls.legacyScopes, [])
  assert.deepEqual(reader.describeSources().legacy, { configured: true, lexical: true, dense: false, authority: LEGACY_BRIDGE_AUTHORITY, verificationBasis: 'legacy-governance-record', scopeMapping: 'workspaceKeyOf' })
  const hits = reader.searchLexical({ scopeKeys: [WS], terms: ['迁移', '校验', '备份恢复'], limit: 20 })
  assert.deepEqual(legacy.calls.legacyScopes[0], [LEGACY_ALPHA], 'legacy reader receives its governed workspace key, not the storage path')
  assert.deepEqual(storage.calls.storageScopes[0], [WS])
  const byId = new Map(hits.map((h) => [h.item.id, h]))
  assert.deepEqual([...byId.keys()].sort(), ['legacy-1', 'shared-id', 'storage-1'])
  assert.equal(byId.has('wrong-scope'), false); assert.equal(byId.has('spoofed-authority'), false)
  const l = byId.get('legacy-1')
  assert.equal(l.item.scopeKey, WS); assert.equal(l.item.provenance.legacyScopeKey, LEGACY_ALPHA); assert.equal(l.item.provenance.source, 'm1.gam.materialized'); assert.equal(l.item.authority, LEGACY_BRIDGE_AUTHORITY); assert.equal(l.lexicalScore, 0.6); assert.deepEqual(l.sources, ['legacy'])
  const shared = byId.get('shared-id')
  assert.equal(shared.item.title, '当前交付物胜出', 'storage owns identity/body for a duplicate id')
  assert.deepEqual([...shared.matchedTerms].sort(), ['恢复', '校验', '迁移'].sort())
  assert.equal(shared.lexicalScore, 0.8, 'scores do not add across sources')
  assert.deepEqual(shared.sources, ['storage', 'legacy'])
  assert.equal(reader.searchLexical({ scopeKeys: [WS], terms: ['迁移'], limit: 1 }).length, 1)
  assert.equal(reader.searchLexical({ scopeKeys: ['c:/Synthetic/LegacyWire/Gamma'], terms: ['迁移'] }).length, 0)
  // Dense delegates to storage only and drops any legacy identity; legacy dense is never called.
  const dense = reader.searchDense({ scopeKeys: [WS], model: { modelId: 'm', modelVersion: 'v', dim: 2 }, vector: new Float32Array([1, 0]), topK: 20 })
  assert.deepEqual(dense.map((h) => h.itemId), ['storage-1']); assert.equal(storage.storageDenseCalls, 1); assert.equal(legacy.calls.legacyDense, 0)
  assert.deepEqual(reader.getItems(['legacy-1']), [], 'legacy by-id needs an explicit scope')
  assert.deepEqual(reader.getItems(['storage-1', 'legacy-1']).map((i) => i.id), ['storage-1'])
  const scoped = reader.getItems(['storage-1', 'legacy-1'], { scopeKeys: [WS] })
  assert.deepEqual(scoped.map((i) => i.id), ['storage-1', 'legacy-1']); assert.equal(scoped[1].scopeKey, WS)
  assert.deepEqual(reader.listReferenceItems({ scopeKeys: [WS] }).map((i) => i.id), ['storage-1', 'shared-id'], 'resolver reference snapshot is storage-only')
  assert.deepEqual(reader.listItems({ scopeKeys: [WS] }).map((i) => i.id), ['storage-1', 'shared-id', 'legacy-1'])
  const diag = reader.diagnostics()
  assert.ok(diag.some((d) => d.source === 'storage' && d.operation === 'searchLexical' && d.status === 'ok' && d.count === 2))
  assert.ok(diag.some((d) => d.source === 'legacy' && d.operation === 'searchLexical' && d.status === 'ok' && d.count === 2))
  // Legacy-only composite exposes no dense channel at all; explicit map overrides default hashing.
  const legacyOnly = createLegacyBridgedRetrievalReader({ legacyReader: legacyRaw, legacyScopeMap: { 'opaque:domain': LEGACY_ALPHA } })
  assert.equal(typeof legacyOnly.searchDense, 'undefined')
  assert.equal(legacyOnly.searchLexical({ scopeKeys: ['opaque:domain'], terms: ['迁移'] }).length, 2)
  assert.throws(() => createLegacyBridgedRetrievalReader({}), (e) => e.code === LEGACY_BRIDGE_CODES.CONFIG)
})

test('LEG-02 bridge: one source failing is explicit partial isolation; all lexical sources failing is typed unavailable', () => {
  const legacyItem = { id: 'legacy-ok', kind: 'experience', itemKind: 'experience', scopeKey: LEGACY_ALPHA, title: '旧经验恢复检查', summary: '旧治理记录', verification: 'verified', status: 'active', authority: LEGACY_BRIDGE_AUTHORITY, provenance: {} }
  const storageItem = { id: 'storage-ok', kind: 'report', itemKind: 'report', scopeKey: WS, title: '当前恢复检查', summary: '当前交付物', verification: 'verified', status: 'active', contentHash: 'b'.repeat(64) }
  const events = []
  const legacyFail = { searchLexical() { const e = new Error('legacy index offline'); e.code = 'SYNTHETIC_LEGACY_DOWN'; throw e }, getItems() { return [] }, listItems() { return [] } }
  const storageOk = { searchLexical() { return [{ item: storageItem, matchedTerms: ['恢复'], lexicalScore: 0.7 }] }, getItems() { return [storageItem] }, listItems() { return [storageItem] } }
  const mixed = createLegacyBridgedRetrievalReader({ storageReader: storageOk, legacyReader: legacyFail, onDiagnostic: (e) => events.push(e) })
  const hits = mixed.searchLexical({ scopeKeys: [WS], terms: ['恢复'] })
  assert.deepEqual(hits.map((h) => h.item.id), ['storage-ok'])
  const d = mixed.diagnostics().find((e) => e.source === 'legacy' && e.operation === 'searchLexical')
  assert.equal(d.status, 'error'); assert.equal(d.error.code, 'SYNTHETIC_LEGACY_DOWN'); assert.equal(events.length > 0, true)
  const storageFail = { searchLexical() { throw new Error('storage down') } }
  const legacyOk = { searchLexical() { return [{ item: legacyItem, matchedTerms: ['恢复'], lexicalScore: 0.6 }] }, getItems() { return [legacyItem] }, listItems() { return [legacyItem] } }
  const reverse = createLegacyBridgedRetrievalReader({ storageReader: storageFail, legacyReader: legacyOk })
  const legacyHits = reverse.searchLexical({ scopeKeys: [WS], terms: ['恢复'] })
  assert.deepEqual(legacyHits.map((h) => h.item.id), ['legacy-ok']); assert.equal(legacyHits[0].item.scopeKey, WS)
  assert.ok(reverse.diagnostics().some((e) => e.source === 'storage' && e.status === 'error'))
  const bothFail = createLegacyBridgedRetrievalReader({ storageReader: storageFail, legacyReader: legacyFail })
  assert.throws(() => bothFail.searchLexical({ scopeKeys: [WS], terms: ['恢复'] }), (e) => e.code === LEGACY_BRIDGE_CODES.LEXICAL_UNAVAILABLE && Array.isArray(e.diagnostics) && e.diagnostics.some((x) => x.status === 'error'))
})

async function setup(t, { suffix = 'a' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-legacy-wire-'))
  const dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir, { recursive: true })
  let actor = null
  t.after(async () => { try { await actor?.close() } catch {} try { fs.rmSync(root, { recursive: true, force: true }) } catch {} })
  const db = openWriterConnection(primaryDbPath(dataDir))
  try { migrateDatabase(db, { appliedBy: 'm3-legacy-wire-test', targetVersion: 2 }) } finally { db.close() }
  writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm3-legacy-wire-' + suffix, schemaVersion: 2 })
  actor = await openEngramRuntime({ dataDir, actor: 'm3-legacy-wire-test', actorId: 'm3:legacy-wire', processEpoch: 'mep_m3_legacy_wire_' + suffix + '_' + Date.now() })
  await actor.m2.startThread({ threadId: THREAD, workspaceKey: WS, title: 'SQLite 迁移校验与备份恢复', userText: '继续当前工作', view: BASE_VIEW, at: at() })
  await actor.m2.applyBinding({ sessionId: SESSION, workspaceKey: WS, currentUserFact: { explicitThreadId: THREAD }, at: at() })
  // Real M2 deterministic evidence (unrelated to the legacy query, so it never competes for selection).
  const logHash = sha('m3 legacy wire synthetic log')
  const writeResult = await actor.m2.appendEvent({ threadId: THREAD, kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: 'out/排期.txt', sha256: logHash, title: '迭代排期记录', summary: '下周会议安排' }, at: at() })
  const writeEv = writeResult.event ?? writeResult
  const evResult = await actor.m2.addEvidence({ evidenceId: 'ev_legacy_wire_schedule', threadId: THREAD, kind: 'artifact', sourceEventId: writeEv.eventId, verifiedByEventId: writeEv.eventId, locator: 'out/排期.txt', contentHash: logHash, verification: 'verified', at: at() })
  const evidence = evResult.evidence ?? evResult
  assert.equal(evidence.verification, 'verified')
  // Real old governor output for the Alpha manual-reviewed experience.
  const generated = evaluateExperienceGovernance({ origin: 'manual', cwd: ROOT_WS, verifiedBy: 'manual', lastVerifiedAt: '2026-12-18T10:00:00.000Z', reviewAfter: '2030-01-01T00:00:00.000Z', title: 'SQLite 迁移校验经验' }, { now: '2026-12-19T00:00:00.000Z' })
  assert.equal(generated.level, 'trusted'); assert.equal(generated.reason, 'manual-reviewed'); assert.equal(generated.workspaceKey, LEGACY_ALPHA)
  await actorPutNode(actor, { nodeId: T_ALPHA, granularity: 'atomic', kind: 'experience', title: 'SQLite 迁移校验经验', statement: '执行 SQLite 迁移校验与备份恢复：PRAGMA integrity_check 通过后，再检查 WAL 恢复。', attributes: { experienceId: 'exp-legacy-wire-alpha', intent: 'SQLite 迁移校验与备份恢复：PRAGMA integrity_check 通过后检查 WAL 恢复。', governance: generated }, idempotencyKey: 'legacy-wire-fixture-1', sourceEventIds: ['evt-legacy-wire-1'], validFrom: '2026-12-19T00:00:00.000Z', validTo: '2030-01-01T00:00:00.000Z' })
  await actorPutNode(actor, { nodeId: T_BETA, granularity: 'atomic', kind: 'experience', title: 'SQLite 迁移校验与备份恢复检查单', statement: 'SQLite 迁移校验 PRAGMA integrity_check 备份恢复 WAL。BETA_SCOPE_ONLY_SENTINEL', attributes: { experienceId: 'exp-legacy-wire-beta', intent: 'SQLite 迁移校验与备份恢复 BETA_SCOPE_ONLY_SENTINEL', governance: manualGovernance(LEGACY_BETA, ROOT_BETA) }, idempotencyKey: 'legacy-wire-fixture-2', sourceEventIds: ['evt-legacy-wire-2'] })
  await actorPutNode(actor, { nodeId: T_EXCLUDED, granularity: 'atomic', kind: 'experience', title: 'SQLite 迁移校验与备份恢复候选', statement: 'SQLite 迁移校验与备份恢复 CLAIMED_SHOULD_NOT_LEAK', attributes: { experienceId: 'exp-legacy-wire-claimed', intent: 'SQLite 迁移校验与备份恢复 CLAIMED_SHOULD_NOT_LEAK', governance: manualGovernance(LEGACY_ALPHA, ROOT_WS, { level: 'candidate', reason: 'evidence-incomplete' }) }, idempotencyKey: 'legacy-wire-fixture-3', sourceEventIds: ['evt-legacy-wire-3'] })
  // Real M3 storage rows: two reports for reference resolution and one persisted vector for dense-only recall.
  const denseHash = sha('m3 legacy wire dense report')
  const cacheHash = sha('m3 legacy wire cache report')
  await actor.m3.items.upsert({ itemId: DENSE_ID, itemKind: 'report', scopeKey: WS, title: '历史事故复盘', locatorPath: 'out/历史事故复盘.md', contentHash: denseHash, verification: 'verified', authority: 'deterministic', summary: '高并发时写入串行化与重试退避', statement: '历史复盘：高并发时写入串行化与重试退避。', originThreadId: THREAD, observedAt: at() })
  await actor.m3.items.upsert({ itemId: OTHER_REPORT_ID, itemKind: 'report', scopeKey: WS, title: '缓存一致性排查报告', locatorPath: 'out/缓存一致性排查报告.md', contentHash: cacheHash, verification: 'verified', authority: 'deterministic', summary: '缓存键失效与一致性排查记录', statement: '缓存键失效与一致性排查记录。', originThreadId: THREAD, observedAt: at() })
  await actor.m3.vectors.put({ modelId: 'm3-legacy-fake', modelVersion: 'v1', dim: 2, vectors: [{ subjectId: DENSE_ID, scopeKey: WS, contentHash: denseHash, vector: [1, 0] }] })
  await actor.m3.vectors.setState({ modelId: 'm3-legacy-fake', modelVersion: 'v1', dim: 2, status: 'ready' })
  const readHandle = openM2ReadIndex(dataDir)
  let view
  try { view = readHandle.withSnapshot((s) => s.ledger.getWorkView(THREAD)) } finally { readHandle.close() }
  assert.equal(view.thread_id, THREAD); assert.equal(view.goal, BASE_VIEW.goal); assert.equal(view.revision_no >= 1, true)
  return { root, dataDir, actor, view, denseHash, cacheHash }
}
function providerContext(fx, text) {
  return { payload: hostPayload(text), sessionId: SESSION, contextEpoch: 0, workspaceKey: WS, threadId: THREAD, revisionId: fx.view.revision_id, revisionNo: fx.view.revision_no, revisionHash: fx.view.revision_hash, kind: 'full', view: fx.view }
}

test('WIRE-01 real SQLite v5: governed legacy experience reaches the real assembler as historical association only', async (t) => {
  const fx = await setup(t)
  const storage = createStorageRetrievalReader({ dataDir: fx.dataDir })
  const handle = createM3AssociationProvider({ dataDir: fx.dataDir, reader: storage, models: { available: false }, legacyMemory: { enabled: true, dataDir: fx.dataDir, now: NOW } })
  let assembler = null
  try {
    const res = await handle.provider(providerContext(fx, QUERY_HISTORY))
    assert.equal(res.trace.status, 'selected', JSON.stringify(res.trace, null, 2).slice(0, 6000))
    assert.equal(res.trace.needRetrieval, true); assert.equal(res.trace.scopeKey, WS)
    assert.equal(res.trace.reference.status, 'none', 'legacy experiences are never work references/anchors')
    assert.equal(res.association.length, 1)
    const material = res.association[0]
    assert.ok(material.text.startsWith(ASSOCIATION_HEADER + '\n'))
    assert.ok(material.text.includes('• [历史经验·旧治理｜旧治理记录证明·非当前实证｜旧记录:' + T_ALPHA + '] '))
    assert.ok(material.text.includes('PRAGMA integrity_check'))
    assert.equal(material.text.includes('已核验'), false, 'legacy admission is not rendered as current verification')
    assert.equal(material.text.includes('CHECK单'), false)
    assert.equal(material.text.includes('BETA_SCOPE_ONLY_SENTINEL'), false); assert.equal(material.text.includes('CLAIMED_SHOULD_NOT_LEAK'), false)
    assert.deepEqual(res.trace.selected.map((s) => s.itemId), [T_ALPHA])
    const selected = res.trace.selected[0]
    assert.equal(selected.rankReason, 'lexical-strong'); assert.equal(selected.scopeKey, WS); assert.equal(selected.authority, LEGACY_BRIDGE_AUTHORITY); assert.equal(selected.verificationBasis, 'legacy-governance-record'); assert.equal(selected.scores.dense, null)
    assert.deepEqual(res.trace.selected.map((s) => s.itemId).filter((id) => [T_BETA, T_EXCLUDED].includes(id)), [])
    assert.equal(material.itemRefs.length, 1)
    const ref = material.itemRefs[0]
    assert.equal(ref.itemId, T_ALPHA); assert.equal(ref.itemKind, 'experience'); assert.equal(ref.scopeKey, WS); assert.equal(ref.authority, LEGACY_BRIDGE_AUTHORITY); assert.equal(ref.verificationBasis, 'legacy-governance-record'); assert.equal(ref.source, 'legacy-gam-governance'); assert.equal(ref.contentHash, null)
    assert.deepEqual(material.legacy, { authority: LEGACY_BRIDGE_AUTHORITY, verificationBasis: 'legacy-governance-record', count: 1, itemIds: [T_ALPHA] })
    const experienceSource = res.trace.sources.find((s) => s.id === 'memory.experience')
    assert.equal(experienceSource.status, 'available'); assert.equal(experienceSource.authority, LEGACY_BRIDGE_AUTHORITY); assert.deepEqual(experienceSource.modes, ['lexical']); assert.equal(experienceSource.dense, false); assert.equal(experienceSource.verificationBasis, 'legacy-governance-record')
    const gamSource = res.trace.sources.find((s) => s.id === 'memory.gam'); assert.equal(gamSource.status, 'unavailable'); assert.equal(gamSource.reason, 'covered-by-memory-experience')
    assert.equal(res.trace.sources.find((s) => s.id === 'memory.deliverable').status, 'available')
    assert.equal(res.trace.channels.lexical.status, 'ok'); assert.equal(res.trace.channels.dense.status, 'unavailable'); assert.equal(res.trace.channels.dense.candidates, 0); assert.equal(res.trace.channels.dense.reason, 'model-embed-unavailable')
    assert.equal(res.trace.reasons.includes('dense-unavailable'), true)
    assert.equal(res.trace.sourceCapabilities.legacy.dense, false); assert.equal(res.trace.sourceCapabilities.storage.dense, true)
    assert.equal(res.trace.sourceCapabilities.legacy.scopeMapping, 'workspaceKeyOf')
    const legacyDiag = res.trace.sourceDiagnostics.filter((d) => d.source === 'legacy' && d.operation === 'searchLexical' && d.status === 'ok'); assert.equal(legacyDiag.length, 1); assert.equal(legacyDiag[0].count, 1)
    assert.equal(res.trace.sourceDiagnostics.some((d) => d.source === 'legacy' && d.operation === 'searchDense'), false)
    assert.equal(res.trace.gate.some((g) => [T_BETA, T_EXCLUDED].includes(g.itemId)), false)
    // Real assembler: rules -> current card -> association; association never displaces rules/card.
    let msgSeq = 0
    assembler = await createContinuityAssembler({
      dataDir: fx.dataDir, runtime: fx.actor, clock: () => '2026-12-19T12:00:00.000Z', ids: () => 'wire-msg-' + (++msgSeq),
      rulesProvider: () => ({ rules: [{ id: 'rule-wire-local', versionHash: 'v1', text: '受保护规则：仅在本机 SQLite 合成库验证。' }] }),
      associationProvider: handle.provider,
    })
    const decision = { kind: 'accept', messages: [{ id: 'user-orig', role: 'user', content: [{ type: 'text', text: QUERY_HISTORY }] }], systemPrompt: 'S', history: [], metadata: {} }
    const out = await assembler.listener(hostPayload(QUERY_HISTORY), async () => decision)
    const trace = getContinuityAssemblyTrace(out)
    assert.equal(out, decision); assert.equal(trace.outcome, 'appended'); assert.equal(trace.appended, true)
    assert.equal(out.messages.length, 4)
    assert.equal(out.messages[0].source, undefined)
    assert.equal(out.messages[1].source.kind, 'engram-protected-rules'); assert.ok(out.messages[1].content[0].text.includes('受保护规则：仅在本机 SQLite 合成库验证。'))
    assert.equal(out.messages[2].source.kind, 'engram-continuation-card'); assert.ok(out.messages[2].content[0].text.length > 0)
    const assoc = out.messages[3]
    assert.equal(assoc.role, 'user'); assert.equal(assoc.source.kind, ASSOCIATION_SOURCE_KIND); assert.equal(assoc.source.form, 'association-memory'); assert.equal(assoc.content[0].text, material.text)
    assert.equal(assoc.source.itemRefs[0].itemId, T_ALPHA); assert.equal(assoc.source.itemRefs[0].authority, LEGACY_BRIDGE_AUTHORITY); assert.equal(assoc.source.legacy.authority, LEGACY_BRIDGE_AUTHORITY)
    assert.equal(trace.providers.association.appended, true); assert.equal(trace.providers.association.count, 1); assert.equal(trace.providers.association.messageId, assoc.id); assert.equal(trace.providers.association.providerTrace.status, 'selected')
    assert.equal(trace.budget.bySlot.protected_rules > 0, true); assert.equal(trace.budget.bySlot.continuation_full > 0, true); assert.equal(trace.budget.bySlot.association, assoc.source.tokens); assert.equal(trace.budget.newAddedTokens, trace.budget.bySlot.continuation_full + assoc.source.tokens); assert.equal(trace.budget.newAddedTokens <= 1000, true)
  } finally {
    try { if (assembler) await assembler.close() } catch {}
    try { handle.close() } catch {}
    try { storage.close() } catch {}
  }
})

test('WIRE-02 generic continuation: legacy reader is configured but not scanned, and no association is produced', async (t) => {
  const fx = await setup(t)
  const storage = createStorageRetrievalReader({ dataDir: fx.dataDir })
  const handle = createM3AssociationProvider({ dataDir: fx.dataDir, reader: storage, models: { available: false }, legacyMemory: { enabled: true, dataDir: fx.dataDir, now: NOW } })
  try {
    const res = await handle.provider(providerContext(fx, '继续'))
    assert.equal(res.trace.status, 'not-needed'); assert.equal(res.trace.needRetrieval, false); assert.equal(res.trace.reason, 'current-work-not-search')
    assert.equal(res.trace.plan, null); assert.deepEqual(res.association, []); assert.equal(res.clarification, undefined)
    assert.deepEqual(res.trace.sourceDiagnostics, [], 'a generic continuation must not trigger any storage or legacy scan')
    assert.equal(res.trace.channels, null); assert.deepEqual(res.trace.selected, [])
  } finally { try { handle.close() } catch {}; try { storage.close() } catch {} }
})

test('WIRE-03 explicitly required dense with no model is unavailable, never silently falls back to legacy lexical recall', async (t) => {
  const fx = await setup(t)
  const storage = createStorageRetrievalReader({ dataDir: fx.dataDir })
  const handle = createM3AssociationProvider({ dataDir: fx.dataDir, reader: storage, models: { available: false }, plan: { dense: 'on' }, legacyMemory: { enabled: true, dataDir: fx.dataDir, now: NOW } })
  try {
    const res = await handle.provider(providerContext(fx, QUERY_HISTORY))
    assert.equal(res.trace.status, 'unavailable'); assert.deepEqual(res.trace.reasons, ['dense-unavailable', 'dense-required-unavailable'])
    assert.equal(res.trace.channels.dense.status, 'unavailable'); assert.equal(res.trace.channels.dense.reason, 'model-embed-unavailable')
    assert.deepEqual(res.association, []); assert.deepEqual(res.trace.selected, []); assert.equal(res.trace.gate.length, 0)
    assert.equal(res.trace.channels.lexical.status, 'ok'); assert.ok(res.trace.channels.lexical.candidates >= 1, 'legacy lexical candidates existed but were withheld with required dense unavailable')
    assert.equal(res.trace.sourceDiagnostics.some((d) => d.source === 'legacy' && d.operation === 'searchLexical' && d.status === 'ok'), true)
  } finally { try { handle.close() } catch {}; try { storage.close() } catch {} }
})

test('WIRE-04 real persisted storage vector plus injected embed model: dense recall selects only the storage item, never fabricates legacy vectors', async (t) => {
  const fx = await setup(t)
  const storage = createStorageRetrievalReader({ dataDir: fx.dataDir })
  const embedInputs = []
  const models = { modelId: 'm3-legacy-fake', modelVersion: 'v1', dim: 2, available: true, embed: async (text) => { embedInputs.push(text); return [1, 0] } }
  const handle = createM3AssociationProvider({ dataDir: fx.dataDir, reader: storage, models, legacyMemory: { enabled: true, dataDir: fx.dataDir, now: NOW } })
  try {
    const res = await handle.provider(providerContext(fx, '以前高并发写入串行化与重试退避是怎么解决的？'))
    assert.equal(res.trace.status, 'selected', JSON.stringify(res.trace, null, 2).slice(0, 6000))
    assert.equal(embedInputs.length, 1); assert.ok(embedInputs[0].includes('高并发'))
    assert.equal(res.trace.channels.dense.status, 'ok'); assert.equal(res.trace.channels.dense.candidates, 1); assert.equal(res.trace.channels.dense.modelKey, 'm3-legacy-fake|v1|2')
    assert.deepEqual(res.trace.selected.map((s) => s.itemId), [DENSE_ID])
    const selected = res.trace.selected[0]
    assert.equal(selected.scopeKey, WS); assert.equal(selected.authority, 'deterministic'); assert.equal(selected.verificationBasis, null); assert.ok(selected.scores.dense > 0.99)
    assert.equal(['dense-calibrated', 'dense+lexical'].includes(selected.rankReason), true, selected.rankReason)
    assert.equal(res.trace.selected.some((s) => [T_ALPHA, T_BETA, T_EXCLUDED].includes(s.itemId)), false)
    assert.equal(res.trace.gate.some((g) => g.itemId === T_ALPHA && g.passed === true), false)
    assert.equal(res.trace.sourceDiagnostics.some((d) => d.source === 'legacy' && d.operation === 'searchDense'), false, 'only storage owns the dense channel')
    assert.equal(res.association.length, 1); const material = res.association[0]
    assert.equal(material.legacy, undefined); assert.equal(material.crossScope, false); assert.equal(material.itemRefs[0].itemId, DENSE_ID); assert.equal(material.itemRefs[0].authority, undefined)
    assert.equal(material.text.includes('高并发时写入串行化与重试退避'), true); assert.equal(material.text.includes('旧治理记录证明'), false)
  } finally { try { handle.close() } catch {}; try { storage.close() } catch {} }
})

test('WIRE-05 ambiguous report reference lists only current storage reports as candidates and injects no legacy or current memory', async (t) => {
  const fx = await setup(t)
  const storage = createStorageRetrievalReader({ dataDir: fx.dataDir })
  const handle = createM3AssociationProvider({ dataDir: fx.dataDir, reader: storage, models: { available: false }, legacyMemory: { enabled: true, dataDir: fx.dataDir, now: NOW } })
  try {
    const res = await handle.provider(providerContext(fx, '上次那份报告里锁超时是怎么解决的？'))
    assert.equal(res.trace.reference.status, 'ambiguous'); assert.equal(res.trace.status, 'ambiguous'); assert.equal(res.trace.needRetrieval, false); assert.equal(res.trace.reason, 'reference-ambiguous')
    assert.deepEqual(res.association, []); assert.equal(res.clarification.length, 1)
    const clarify = res.clarification[0]; assert.equal(clarify.kind, 'engram-clarify'); assert.ok(clarify.text.startsWith('【忆痕·指代待澄清｜非用户新指令】'))
    assert.deepEqual([...new Set(clarify.candidates.map((c) => c.id))].sort(), [DENSE_ID, OTHER_REPORT_ID].sort())
    assert.ok(clarify.candidates.length <= 3); assert.equal(clarify.candidates.every((c) => c.type === 'report'), true)
    assert.equal(clarify.text.includes(T_ALPHA), false); assert.equal(clarify.text.includes(T_BETA), false); assert.equal(clarify.text.includes(T_EXCLUDED), false)
    assert.equal(clarify.text.includes('PRAGMA integrity_check'), false); assert.equal(clarify.text.includes('高并发时写入串行化'), false, 'clarification lists pointers, never memory content')
    assert.equal(res.trace.channels, null, 'an ambiguous reference performs no memory retrieval at all')
  } finally { try { handle.close() } catch {}; try { storage.close() } catch {} }
})

test('WIRE-06 explicit cross-scope plan: Beta experience is retrieved, mapped back to the requested scope, and only when opted in', async (t) => {
  const fx = await setup(t)
  const storage = createStorageRetrievalReader({ dataDir: fx.dataDir })
  const handle = createM3AssociationProvider({ dataDir: fx.dataDir, reader: storage, models: { available: false }, plan: { allowCrossScope: true, sourceScopes: [BETA_WS] }, legacyMemory: { enabled: true, dataDir: fx.dataDir, now: NOW } })
  try {
    const res = await handle.provider(providerContext(fx, QUERY_HISTORY))
    assert.equal(res.trace.status, 'selected', JSON.stringify(res.trace, null, 2).slice(0, 6000))
    assert.equal(res.trace.crossScope, true); assert.equal(res.association.length, 1); const material = res.association[0]
    assert.equal(material.crossScope, true); assert.ok(material.text.includes('BETA_SCOPE_ONLY_SENTINEL'))
    assert.equal(material.text.includes('CLAIMED_SHOULD_NOT_LEAK'), false)
    const beta = res.trace.selected.find((s) => s.itemId === T_BETA)
    assert.ok(beta, JSON.stringify(res.trace.selected))
    assert.equal(beta.scopeKey, BETA_WS); assert.equal(beta.authority, LEGACY_BRIDGE_AUTHORITY); assert.equal(beta.scores.dense, null)
    const betaRef = material.itemRefs.find((r) => r.itemId === T_BETA); assert.equal(betaRef.scopeKey, BETA_WS); assert.equal(betaRef.authority, LEGACY_BRIDGE_AUTHORITY)
    assert.equal(res.trace.selected.some((s) => s.itemId === T_EXCLUDED), false)
    assert.equal(res.trace.selected.every((s) => [WS, BETA_WS].includes(s.scopeKey)), true)
  } finally { try { handle.close() } catch {}; try { storage.close() } catch {} }
})

test('WIRE-07 production runtime enables the conservative legacy bridge without caller opt-in', async (t) => {
  const fx = await setup(t, { suffix: 'prod' })
  // The fixture seeded through its own writer actor. Release that lock before opening
  // the real plugin runtime, which migrates the same SQLite dataDir to v5.
  await fx.actor.close(); fx.actor = null
  let runtime = null
  try {
    runtime = await createContinuityPluginRuntime({
      dataDir: fx.dataDir, actorId: 'm3-legacy-production-wire', isAgentLoopRequest: () => false,
      ctx: { sessionQuery: { readSession: async () => ({ events: [] }) }, sessions: { get() { return undefined } } },
      candidateProvider: async () => null, audit: () => {},
    })
    assert.equal(runtime.enabled, true, JSON.stringify(runtime.initError))
    assert.equal(runtime.initError, null)
    const provider = runtime.getAssociationProvider()
    assert.equal(typeof provider, 'function')
    const res = await provider(providerContext(fx, QUERY_HISTORY))
    // The production getter returns the visible-memory wrapper. Its base provider trace
    // proves the lexical legacy selection; the material below proves what was actually minted.
    assert.equal(res.trace.component, 'm4-visible-memory-association')
    assert.equal(res.trace.base.traceStatus, 'selected', JSON.stringify(res.trace, null, 2).slice(0, 6000))
    assert.equal(res.trace.base.count, 1)
    assert.equal(res.association.length, 1)
    assert.equal(res.association[0].itemRefs[0].itemId, T_ALPHA)
    assert.equal(res.association[0].itemRefs[0].authority, LEGACY_BRIDGE_AUTHORITY)
    assert.ok(res.association[0].text.includes('旧治理记录证明·非当前实证'))
    assert.equal(res.association[0].text.includes('已核验'), false)
    // A generic continuation still does no storage or legacy scan through prod wiring.
    const generic = await provider(providerContext(fx, '继续'))
    assert.equal(generic.trace.component, 'm4-visible-memory-association')
    assert.equal(generic.trace.base.traceStatus, 'not-needed'); assert.equal(generic.trace.base.count, 0)
    assert.deepEqual(generic.association, [])
  } finally { try { if (runtime) await runtime.close() } catch {} }
})
