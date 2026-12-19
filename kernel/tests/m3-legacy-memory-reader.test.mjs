/**
 * M3 legacy-memory strict bridge tests. ONLY synthetic SQLite fixtures in
 * os.tmpdir(); no real .exp/profile, network, model, or legacy files are read.
 * Reader surface is exercised directly and through the real M3 lexical gate.
 */
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setupSqliteDir, openActor, actorPutNode, closeActor } from './helpers/m1-contract-api.mjs'
import { evaluateExperienceGovernance, workspaceKeyOf } from '../memory-governance.js'
import { createLegacyMemoryReader, LEGACY_MEMORY_AUTHORITY } from '../continuity/legacy-memory-reader.js'
import { retrieveForAssembly, ASSOCIATION_HEADER } from '../continuity/memory-retrieval.js'

const NOW = Date.parse('2026-12-19T12:00:00.000Z')
const ROOT_ALPHA = 'C:/Synthetic/LegacyBridge/Alpha'
const ROOT_BETA = 'C:/Synthetic/LegacyBridge/Beta'
const ALPHA = workspaceKeyOf(ROOT_ALPHA)
const BETA = workspaceKeyOf(ROOT_BETA)
const GAMMA = workspaceKeyOf('C:/Synthetic/LegacyBridge/Gamma')
let root, dataDir, dbPath, dbBefore

function manualGovernance(key = ALPHA, cwd = ROOT_ALPHA, overrides = {}) {
  return { version: 1, kind: 'experience', level: 'trusted', reason: 'manual-reviewed', confirmedBy: 'user', scope: 'workspace', workspaceKey: key, source: { kind: 'explicit-record', cwd }, evidence: { verification: 'manual-review', reviewAfter: 'provided', appliesTo: 'provided', notApplicable: 'not-provided', reviewNote: 'provided', feedback: { helped: 0, hurt: 0, neutral: 0 } }, ...overrides }
}
function feedbackGovernance(key = ALPHA, cwd = ROOT_ALPHA, overrides = {}) {
  return { version: 1, kind: 'experience', level: 'trusted', reason: 'feedback-qualified', confirmedBy: null, scope: 'workspace', workspaceKey: key, source: { kind: 'auto-record', cwd }, evidence: { verification: 'feedback', reviewAfter: 'missing', appliesTo: 'missing', notApplicable: 'not-provided', reviewNote: 'missing', feedback: { helped: 4, hurt: 1, neutral: 2 } }, ...overrides }
}
const T1 = 'gam-exp-alpha-manual'
const T2 = 'gam-exp-alpha-feedback'
const T3 = 'gam-exp-beta-manual'

before(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-legacy-bridge-'))
  dataDir = path.join(root, 'data')
  fs.mkdirSync(dataDir)
  await setupSqliteDir(dataDir)
  dbPath = path.join(dataDir, 'engram.sqlite3')
  const actor = await openActor(dataDir)
  let n = 0
  const add = async (nodeId, granularity, kind, title, statement, attributes, extra = {}) => {
    n += 1
    return await actorPutNode(actor, { nodeId, granularity, kind, title, statement, attributes, idempotencyKey: 'legacy-bridge-fixture-' + n, sourceEventIds: ['evt-legacy-bridge-' + n], ...extra })
  }
  // Use the real old governor for the manual-review fixture, not a mock of our own shape.
  const generatedManual = evaluateExperienceGovernance({ origin: 'manual', cwd: ROOT_ALPHA, verifiedBy: 'manual', lastVerifiedAt: '2026-12-18T10:00:00.000Z', reviewAfter: '2030-01-01T00:00:00.000Z', title: 'SQLite 迁移校验经验' }, { now: '2026-12-19T00:00:00.000Z' })
  assert.equal(generatedManual.level, 'trusted')
  assert.equal(generatedManual.reason, 'manual-reviewed')
  assert.equal(generatedManual.workspaceKey, ALPHA)
  await add(T1, 'atomic', 'experience', 'SQLite 迁移校验经验', '使用 PRAGMA integrity_check 校验合成夹具数据库完整性与迁移版本', { experienceId: 'exp-alpha-manual', intent: '校验数据库完整性', governance: generatedManual })
  await add(T2, 'atomic', 'experience', 'WAL 备份恢复检查单', '备份恢复前记录 WAL 检查点哈希并比对恢复副本', { experienceId: 'exp-alpha-feedback', intent: '备份恢复 WAL 校验', governance: feedbackGovernance() }, { validFrom: '2026-12-19T00:00:00.000Z', validTo: '2030-01-01T00:00:00.000Z' })
  await add(T3, 'atomic', 'experience', 'SQLite 迁移校验与备份恢复', 'SQLite 迁移校验 PRAGMA integrity_check 备份恢复 完整性', { experienceId: 'exp-beta', intent: 'SQLite 迁移校验 备份恢复 完整性', governance: manualGovernance(BETA, ROOT_BETA) })

  // Ordinary GAM entries not in the atomic/experience candidate kind.
  await add('ordinary-fact-with-trusted-attrs', 'atomic', 'fact', 'SQLite 迁移校验与完整性 备份恢复', 'same relevant words but ordinary fact', { governance: manualGovernance() })
  await add('ordinary-theme-with-trusted-attrs', 'theme', 'experience', 'SQLite 迁移校验与完整性 备份恢复', 'theme-shaped governance carrier is not an atomic experience', { governance: manualGovernance() })

  // Atomic experiences in ALPHA, each missing a mandatory proof/scope element.
  const relevant = 'SQLite 迁移校验与完整性 备份恢复'
  await add('exclude-missing-governance', 'atomic', 'experience', relevant, 'same relevant words but no governance', { experienceId: 'unverified-1' })
  await add('exclude-candidate', 'atomic', 'experience', relevant, 'claimed candidate is not verified', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { level: 'candidate', reason: 'evidence-incomplete' }) })
  await add('exclude-level-only', 'atomic', 'experience', relevant, 'bare trusted level without evidence', { governance: { version: 1, kind: 'experience', level: 'trusted', scope: 'workspace', workspaceKey: ALPHA } })
  await add('exclude-scope-unknown', 'atomic', 'experience', relevant, 'unknown scope', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { scope: 'unknown' }) })
  await add('exclude-scope-global', 'atomic', 'experience', relevant, 'global scope is not mapped by this workspace bridge', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { scope: 'global' }) })
  await add('exclude-key-missing', 'atomic', 'experience', relevant, 'no workspace key or source cwd', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { workspaceKey: undefined, source: { kind: 'explicit-record' } }) })
  await add('exclude-key-mismatch', 'atomic', 'experience', relevant, 'key conflicts with explicit source cwd', { governance: manualGovernance(BETA, ROOT_ALPHA) })
  await add('exclude-key-empty', 'atomic', 'experience', relevant, 'empty explicit key does not fall back to cwd', { governance: manualGovernance('', ROOT_ALPHA) })
  await add('exclude-review-expired-flag', 'atomic', 'experience', relevant, 'stored reviewAfter status is expired', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { evidence: { ...manualGovernance().evidence, reviewAfter: 'expired' } }) })
  await add('exclude-review-unconfirmed', 'atomic', 'experience', relevant, 'manual proof lacks user confirmation', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { confirmedBy: null }) })
  await add('exclude-feedback-insufficient', 'atomic', 'experience', relevant, 'insufficient feedback counts', { governance: feedbackGovernance(ALPHA, ROOT_ALPHA, { evidence: { ...feedbackGovernance().evidence, feedback: { helped: 2, hurt: 0, neutral: 1 } } }) })
  await add('exclude-unsupported-proof', 'atomic', 'experience', relevant, 'explicit-evidence-complete is deliberately not accepted by this slice', { governance: manualGovernance(ALPHA, ROOT_ALPHA, { reason: 'explicit-evidence-complete', evidence: { ...manualGovernance().evidence, verification: 'none' } }) })
  await add('exclude-node-expired', 'atomic', 'experience', relevant, 'trusted governance but validity window ended', { governance: manualGovernance() }, { validTo: '2026-12-18T00:00:00.000Z' })
  await add('exclude-node-not-yet-valid', 'atomic', 'experience', relevant, 'trusted governance but validity window starts later', { governance: manualGovernance() }, { validFrom: '2026-12-20T00:00:00.000Z' })
  await closeActor(actor)
  dbBefore = fs.readFileSync(dbPath)
})
after(() => { if (root) fs.rmSync(root, { recursive: true, force: true }) })

const QUERY3 = ['迁移校验', '完整性', '备份恢复']

test('M3-LM-01 real M1 projection: only explicit trusted workspace governance is visible, ordinary/claimed/unknown never leak', () => {
  const reader = createLegacyMemoryReader({ dataDir, now: NOW })
  try {
    const hits = reader.searchLexical({ scopeKeys: [ALPHA], terms: QUERY3 })
    assert.deepEqual(hits.map((h) => h.item.id), [T1, T2])
    assert.equal(hits[0].lexicalScore > hits[1].lexicalScore, true)
    assert.deepEqual(hits[0].matchedTerms, ['迁移校验', '完整性'])
    const t1 = hits[0].item
    assert.equal(t1.kind, 'experience')
    assert.equal(t1.itemKind, 'experience')
    assert.equal(t1.verification, 'verified')
    assert.equal(t1.status, 'active')
    assert.equal(t1.scopeKey, ALPHA)
    assert.equal(t1.authority, LEGACY_MEMORY_AUTHORITY)
    assert.equal(t1.title, 'SQLite 迁移校验经验')
    assert.equal(t1.statement, '使用 PRAGMA integrity_check 校验合成夹具数据库完整性与迁移版本')
    assert.equal(t1.summary, '校验数据库完整性')
    assert.equal(t1.provenance.source, 'm1.gam.materialized')
    assert.equal(t1.provenance.nodeId, T1)
    assert.equal(t1.provenance.verificationProof, 'manual-review')
    assert.equal(t1.provenance.originalExperienceId, 'exp-alpha-manual')
    assert.equal(t1.originSourceEventId, 'evt-legacy-bridge-1')
    assert.equal(Object.isFrozen(t1), true)
    assert.equal(Object.isFrozen(t1.provenance), true)
    assert.equal(hits[1].item.provenance.verificationProof, 'feedback')
    assert.equal(hits[1].item.validFrom, '2026-12-19T00:00:00.000Z')
    assert.equal(hits[1].item.validTo, '2030-01-01T00:00:00.000Z')
    // Strongest lexical node lives in BETA; wrong-scope queries never see it.
    assert.deepEqual(reader.searchLexical({ scopeKeys: [BETA], terms: QUERY3 }).map((h) => h.item.id), [T3])
    assert.deepEqual(reader.searchLexical({ scopeKeys: [GAMMA], terms: QUERY3 }), [])
    assert.deepEqual(reader.searchLexical({ scopeKeys: [''], terms: ['迁移校验'] }), [])
    assert.deepEqual(reader.searchLexical({ scopeKeys: [ALPHA], terms: ['继续', '报告', '这个'] }), [])
    assert.deepEqual(reader.searchLexical({ scopeKeys: [ALPHA], terms: ['迁移校验', '备份恢复'], excludeTerms: ['PRAGMA'] }).map((h) => h.item.id), [T2])
  } finally { reader.close() }
})

test('M3-LM-02 explicit allowedScopes, by-id retrieval and listing never cross scope or expose excluded nodes', () => {
  const all = createLegacyMemoryReader({ dataDir, now: NOW })
  const alphaOnly = createLegacyMemoryReader({ dataDir, now: NOW, allowedScopes: [ALPHA] })
  const denied = createLegacyMemoryReader({ dataDir, now: NOW, allowedScopes: [] })
  try {
    assert.deepEqual(all.searchLexical({ scopeKeys: [ALPHA, BETA], terms: QUERY3 }).map((h) => h.item.id).sort(), [T1, T2, T3].sort())
    assert.deepEqual(alphaOnly.searchLexical({ scopeKeys: [ALPHA, BETA], terms: QUERY3 }).map((h) => h.item.id), [T1, T2])
    assert.deepEqual(alphaOnly.searchLexical({ scopeKeys: [BETA], terms: QUERY3 }), [])
    assert.deepEqual(denied.searchLexical({ scopeKeys: [ALPHA], terms: ['迁移校验'] }), [])
    const ids = [T1, T2, T3, 'exclude-candidate', 'exclude-level-only', 'ordinary-fact-with-trusted-attrs', 'missing-id']
    // By-id calls require a scope or configured allowlist, unlike unscoped storage getItems.
    assert.deepEqual(all.getItems(ids), [])
    assert.deepEqual(all.getItems(ids, { scopeKeys: [ALPHA] }).map((i) => i.id), [T1, T2])
    assert.deepEqual(all.getItems(ids, { scopeKeys: [BETA] }).map((i) => i.id), [T3])
    assert.deepEqual(alphaOnly.getItems(ids).map((i) => i.id), [T1, T2])
    assert.deepEqual(denied.getItems(ids, { scopeKeys: [ALPHA] }), [])
    assert.deepEqual(all.listItems({ scopeKeys: [ALPHA] }).map((i) => i.id).sort(), [T1, T2].sort())
    assert.equal(all.listItems({ scopeKeys: [ALPHA], limit: 1 }).length, 1)
    assert.equal(all.listItems({ scopeKeys: [ALPHA, BETA], limit: 2 }).length, 2)
    assert.deepEqual(all.listItems({ scopeKeys: [ALPHA, BETA], limit: 100 }).map((i) => i.id).sort(), [T1, T2, T3].sort())
    assert.deepEqual(all.listItems({ scopeKeys: [BETA] }).map((i) => i.id), [T3])
    assert.deepEqual(all.listItems({ scopeKeys: [GAMMA] }), [])
    assert.deepEqual(alphaOnly.listItems({ scopeKeys: [ALPHA, BETA] }).map((i) => i.id).sort(), [T1, T2].sort())
    for (const item of all.listItems({ scopeKeys: [ALPHA, BETA] })) {
      assert.equal(item.verification, 'verified')
      assert.equal(item.status, 'active')
      assert.equal(item.id.startsWith('exclude-') || item.id.startsWith('ordinary-'), false)
    }
  } finally { all.close(); alphaOnly.close(); denied.close() }
})

test('M3-LM-03 diagnostics account for every candidate by reason and never echo excluded content', () => {
  const reader = createLegacyMemoryReader({ dataDir, now: NOW })
  try {
    const d = reader.diagnostics()
    // Only atomic+experience rows enter the candidate scan; ordinary fact/theme rows are outside it.
    assert.equal(d.candidateKind, 'atomic/experience')
    assert.equal(d.totalCandidates, 17)
    assert.equal(d.scannedNodes, 17)
    assert.equal(d.truncated, false)
    assert.equal(d.eligible, 3)
    assert.deepEqual({ ...d.excluded }, {
      'missing-governance': 1, 'governance-not-trusted': 1, 'missing-verification-evidence': 1,
      'scope-missing-or-unknown': 1, 'scope-not-supported-by-legacy-bridge': 1, 'workspace-key-missing': 2,
      'workspace-key-mismatch': 1, 'review-after-not-provided': 1, 'review-not-confirmed': 1,
      'feedback-evidence-insufficient': 1, 'unsupported-verification-proof': 1, 'node-validity-expired': 1, 'node-not-yet-valid': 1,
    })
    assert.equal(Object.values(d.excluded).reduce((a, b) => a + b, 0) + d.eligible, d.scannedNodes)
    assert.equal(Number.isInteger(d.asOfSeq) && d.asOfSeq >= 0, true)
    assert.equal(d.dense.status, 'unavailable')
    assert.equal(JSON.stringify(d).includes('SQLite 迁移校验'), false)
    assert.equal(JSON.stringify(d).includes('exclude-'), false)
  } finally { reader.close() }
})

test('M3-LM-04 dense is truthfully unavailable; no legacy vector is fabricated; invalid input is validated', () => {
  const reader = createLegacyMemoryReader({ dataDir, now: NOW })
  const model = { modelId: 'synthetic-embed', modelVersion: 'v1', dim: 3 }
  const throws = (fn, code) => assert.throws(fn, (error) => error?.code === code)
  try {
    assert.deepEqual(reader.searchDense({ scopeKeys: [], model: null, vector: null }), [])
    for (const [scopeKeys, m, vector] of [
      [[ALPHA], null, [1, 0, 0]],
      [[ALPHA], { modelId: '', modelVersion: 'v1', dim: 3 }, [1, 0, 0]],
      [[ALPHA], { modelId: 'synthetic-embed', modelVersion: '', dim: 3 }, [1, 0, 0]],
      [[ALPHA], { ...model, dim: 0 }, []],
      [[ALPHA], { ...model, dim: 65537 }, [1, 0, 0]],
      [[ALPHA], { ...model, dim: 2.5 }, [1, 0, 0]],
      [[ALPHA], model, [1, 0]],
      [[ALPHA], model, [1, NaN, 0]],
      [[ALPHA], model, [1, Infinity, 0]],
      [[ALPHA], model, [0, 0, 0]],
    ]) throws(() => reader.searchDense({ scopeKeys, model: m, vector, topK: 5 }), 'M3_DENSE_INVALID_INPUT')
    for (const scopeKeys of [[GAMMA], [ALPHA], [ALPHA, BETA], [BETA]])
      throws(() => reader.searchDense({ scopeKeys, model, vector: [1, 0, 0], topK: 5 }), 'M3_DENSE_UNAVAILABLE')
    const expected = { status: 'unavailable', available: false, count: 0, reason: 'no-persisted-legacy-vectors' }
    for (const state of [reader.getEmbeddingState(), reader.embeddingState()]) {
      assert.equal(state.status, expected.status)
      assert.equal(state.available, expected.available)
      assert.equal(state.count, expected.count)
      assert.equal(state.reason, expected.reason)
      assert.equal(Object.isFrozen(state), true)
    }
  } finally { reader.close() }
})

test('M3-LM-05 the real M3 retrieveForAssembly gate accepts explicit verified legacy lexical evidence and reports dense unavailable', async () => {
  const reader = createLegacyMemoryReader({ dataDir, now: NOW })
  try {
    let embeddedInput = null
    const models = { available: true, denseAvailable: true, modelId: 'synthetic-embed', modelVersion: 'v1', dim: 3, embed: async (text) => { embeddedInput = text; return [1, 0, 0] } }
    const query = { queryId: 'legacy-bridge-q', needRetrieval: true, scope: { scopeKey: ALPHA, workspaceKey: ALPHA }, lexical: { should: ['迁移校验', '完整性'], excludeTerms: [] }, semanticText: '迁移校验 完整性', channels: { dense: 'auto' } }
    const result = await retrieveForAssembly({ query, reader, models, now: () => NOW, gateThresholds: { denseMinCosine: 0.45, rerankMinProb: 0.35, lexicalMinCoverage: 0.25, lexicalStandaloneCoverage: 0.5, lexicalStandaloneMatchedTerms: 2 } })
    assert.equal(result.status, 'selected')
    assert.equal(result.channels.lexical.status, 'ok')
    assert.equal(result.channels.lexical.candidates, 1)
    assert.equal(result.channels.dense.status, 'unavailable')
    assert.equal(result.channels.dense.reason, 'M3_DENSE_UNAVAILABLE')
    assert.equal(result.items.length, 1)
    const selected = result.items[0]
    assert.equal(selected.itemId, T1)
    assert.equal(selected.scopeKey, ALPHA)
    assert.equal(selected.verification, 'verified')
    assert.equal(selected.rankReason, 'lexical-strong')
    assert.equal(result.injectionText.startsWith(ASSOCIATION_HEADER), true)
    assert.equal(result.injectionText.includes('校验数据库完整性'), true)
    assert.equal(result.injectionText.includes('WAL 备份恢复检查单'), false)
    assert.equal(result.injectionText.includes('SQLite 迁移校验与备份恢复'), false)
    assert.equal(typeof embeddedInput, 'string')
  } finally { reader.close() }
})

test('M3-LM-06 closed/configuration/corrupt-store boundaries throw typed errors; reads leave synthetic DB bytes unchanged', () => {
  assert.throws(() => createLegacyMemoryReader({}), (e) => e?.code === 'M3_LEGACY_READER_CONFIG')
  assert.throws(() => createLegacyMemoryReader({ dataDir, allowedScopes: [1] }), (e) => e?.code === 'M3_LEGACY_READER_CONFIG')
  assert.throws(() => createLegacyMemoryReader({ dataDir, now: 'not-a-clock' }), (e) => e?.code === 'M3_LEGACY_READER_CONFIG')
  const reader = createLegacyMemoryReader({ dataDir, now: NOW })
  reader.searchLexical({ scopeKeys: [ALPHA], terms: ['迁移校验'] })
  reader.getItems([T1], { scopeKeys: [ALPHA] })
  reader.listItems({ scopeKeys: [ALPHA] })
  reader.diagnostics()
  reader.getEmbeddingState()
  reader.close()
  reader.close()
  const calls = [
    () => reader.searchLexical({ scopeKeys: [], terms: [] }),
    () => reader.searchDense({ scopeKeys: [], model: null, vector: null }),
    () => reader.getItems([T1]),
    () => reader.listItems({ scopeKeys: [ALPHA] }),
    () => reader.diagnostics(),
    () => reader.getEmbeddingState(),
    () => reader.embeddingState(),
  ]
  for (const call of calls) assert.throws(call, (e) => e?.code === 'M3_READER_CLOSED')
  assert.equal(fs.readFileSync(dbPath).equals(dbBefore), true)
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'm3-legacy-empty-'))
  try {
    // No marker/SQLite database: must throw from the real persistence boundary, never fall back to loose legacy JSON.
    const unavailable = createLegacyMemoryReader({ dataDir: empty, now: NOW })
    try {
      assert.throws(() => unavailable.searchLexical({ scopeKeys: [ALPHA], terms: ['迁移校验'] }), (e) => ['STORE_NOT_SQLITE', 'STORE_STATE_INVALID', 'STORE_BACKEND_NOT_READY'].includes(e?.code))
      assert.deepEqual(fs.readdirSync(empty), [])
    } finally { unavailable.close() }
  } finally { fs.rmSync(empty, { recursive: true, force: true }) }
})
