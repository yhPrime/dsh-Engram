/**
 * Real-storage tests for kernel/continuity/storage-retrieval-reader.js.
 *
 * Every fixture is a synthetic temporary SQLite store under os.tmpdir (v4, then
 * upgraded to v5 through the checked M4 runtime). No production .exp/profile
 * directory, network, embedding model or reranker is touched: dense tests use
 * persisted tiny vectors and a fake in-process embed function returning [1,0].
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, readStoreState, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openM3Runtime } from '../persistence/m3-runtime.js'
import { openM3Snapshot } from '../persistence/m3-read-index.js'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { openM4Runtime } from '../persistence/m4-runtime.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'
import { createStorageRetrievalReader, mapStorageItem, STORAGE_RETRIEVAL_READER_CODES } from '../continuity/storage-retrieval-reader.js'
import { createM3AssociationProvider } from '../continuity/association-provider.js'
import { ASSOCIATION_HEADER } from '../continuity/memory-retrieval.js'

const T0 = '2026-12-19T02:00:00.000Z'
const T1 = '2026-12-19T02:01:00.000Z'
const T2 = '2026-12-19T02:02:00.000Z'
const WS = 'workspace:m3-reader'
const OTHER = 'workspace:other'
const M = Object.freeze({ modelId: 'm34-mini', modelVersion: 'v1', dim: 2 })
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const deferredCleanups = new WeakMap()
function deferredCleanup(t, fn) {
  if (!deferredCleanups.has(t)) deferredCleanups.set(t, [])
  deferredCleanups.get(t).push(fn)
}

async function makeV4(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m3reader-'))
  const data = path.join(root, 'data')
  fs.mkdirSync(data, { recursive: true })
  const db = openWriterConnection(primaryDbPath(data))
  try { migrateDatabase(db, { appliedBy: 'm3-storage-reader-test', targetVersion: 2 }) } finally { db.close() }
  writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'g-m3-reader', schemaVersion: 2 })
  const actor = await openM3Runtime({ dataDir: data, actor: 'm3-storage-reader-test', actorId: 'm3:reader:test' })
  // Single teardown hook: close later-created handles LIFO, then the actor, and only then remove the directory.
  t.after(async () => {
    const pending = deferredCleanups.get(t) || []
    for (let i = pending.length - 1; i >= 0; i -= 1) { try { await pending[i]() } catch {} }
    try { await actor.close() } catch {}
    try { fs.rmSync(root, { recursive: true, force: true }) } catch {}
  })
  return { root, data, actor }
}
function readerOf(t, data) {
  const reader = createStorageRetrievalReader({ dataDir: data })
  deferredCleanup(t, () => { try { reader.close() } catch {} })
  return reader
}
async function report(actor, input) {
  const res = await actor.m3.items.upsert({
    itemKind: 'report',
    scopeKey: WS,
    verification: 'verified',
    locatorPath: 'docs/' + input.itemId + '.md',
    contentHash: sha('content:' + input.itemId),
    ...input,
  })
  return res.item
}

test('STOR-01 lexical reader uses real scope-filtered storage FTS/LIKE and drops invalid rows', async (t) => {
  const { data, actor } = await makeV4(t)
  const itemA = await report(actor, { itemId: 'item-sqlite-a', title: 'SQLite 迁移锁超时回滚复盘报告', summary: 'SQLite 迁移锁超时经验：锁超时后回滚重试。' })
  const itemB = await report(actor, { itemId: 'item-sqlite-b', itemKind: 'document', title: 'SQLite migration alpha notes', summary: 'Alpha migration budget planning' })
  await report(actor, { itemId: 'item-claimed', title: 'SQLite 迁移锁超时草稿', summary: 'SQLite 迁移锁超时草稿内容', verification: 'claimed' })
  await report(actor, { itemId: 'item-unknown', title: 'SQLite 迁移锁超时未知项', summary: 'SQLite 迁移锁超时未知内容', verification: 'unknown' })
  await report(actor, { itemId: 'item-other', scopeKey: OTHER, title: 'SQLite 迁移锁超时报告（其他域）', summary: 'SQLite 迁移锁超时其他域内容' })
  await report(actor, { itemId: 'item-retired', title: 'SQLite 迁移锁超时历史报告', summary: 'SQLite 迁移锁超时已撤回' })
  await actor.m3.items.retract({ itemId: 'item-retired', reason: 'synthetic retract' })
  await report(actor, { itemId: 'item-superseded-old', title: 'SQLite 迁移锁超时旧报告', summary: 'SQLite 迁移锁超时旧内容' })
  await actor.m3.items.supersede({
    itemId: 'item-superseded-old',
    reason: 'synthetic supersede',
    replacement: { itemId: 'item-superseded-new', itemKind: 'report', scopeKey: WS, title: 'SQLite 迁移锁超时新报告', locatorPath: 'docs/new.md', contentHash: sha('new'), summary: 'SQLite 迁移锁超时新内容', verification: 'claimed' },
  })
  assert.equal(itemA.verification, 'verified')
  assert.equal(itemB.status, 'active')

  const raw = openM3Snapshot(data)
  try {
    const fts = raw.withSnapshot((snap) => snap.retrieval.searchItems({ scopeKey: WS, query: 'migration' }))
    assert.equal(fts.strategy, 'fts5-trigram', 'real storage FTS5 trigram path is exercised')
    assert.ok(fts.items.some((row) => row.itemId === 'item-sqlite-b'))
    const like = raw.withSnapshot((snap) => snap.retrieval.searchItems({ scopeKey: WS, query: '迁移' }))
    assert.equal(like.strategy, 'scope-filtered-like', 'real storage short-query LIKE path is exercised')
    assert.ok(like.items.some((row) => row.itemId === 'item-sqlite-a'))
  } finally { raw.close() }

  const reader = readerOf(t, data)
  const lexical = reader.searchLexical({ scopeKeys: [WS], terms: ['SQLite', '迁移', '锁超时'], limit: 20 })
  assert.deepEqual(lexical.map((x) => x.item.id), ['item-sqlite-a', 'item-sqlite-b'])
  assert.ok(Math.abs(lexical[0].lexicalScore - 1) < 1e-9)
  assert.ok(Math.abs(lexical[1].lexicalScore - 1 / 3) < 1e-9)
  assert.deepEqual([...lexical[0].matchedTerms].sort(), ['sqlite', '迁移', '锁超时'].sort())
  for (const entry of lexical) {
    assert.equal(entry.item.status, 'active')
    assert.equal(entry.item.verification, 'verified')
    assert.equal(entry.item.scopeKey, WS)
  }
  const banned = new Set(['item-claimed', 'item-unknown', 'item-other', 'item-retired', 'item-superseded-old', 'item-superseded-new'])
  assert.ok(lexical.every((x) => !banned.has(x.item.id)))

  const english = reader.searchLexical({ scopeKeys: [WS], terms: [{ term: 'migration', weight: 3 }, { term: 'budget', weight: 1 }] })
  assert.deepEqual(english.map((x) => x.item.id), ['item-sqlite-b'])
  assert.ok(Math.abs(english[0].lexicalScore - 1) < 1e-9)
  assert.deepEqual([...english[0].matchedTerms].sort(), ['budget', 'migration'])
  const excluded = reader.searchLexical({ scopeKeys: [WS], terms: ['sqlite', '迁移'], excludeTerms: ['锁超时'] })
  assert.deepEqual(excluded.map((x) => x.item.id), ['item-sqlite-b'])
  const both = reader.searchLexical({ scopeKeys: [WS, OTHER], terms: ['sqlite', '锁超时'] })
  assert.ok(both.some((x) => x.item.id === 'item-other' && x.item.scopeKey === OTHER))
  assert.ok(both.every((x) => x.item.scopeKey === WS || x.item.scopeKey === OTHER))
  assert.ok(both.every((x) => x.item.id !== 'item-claimed' && x.item.id !== 'item-unknown'))
  const limited = reader.searchLexical({ scopeKeys: [WS], terms: ['sqlite', '迁移', '锁超时'], limit: 1 })
  assert.deepEqual(limited.map((x) => x.item.id), ['item-sqlite-a'])
  assert.deepEqual(reader.searchLexical({ scopeKeys: [WS], terms: ['x'] }), [])
  assert.deepEqual(reader.searchLexical({ scopeKeys: [WS], terms: ['的'] }), [])
  assert.deepEqual(reader.searchLexical({ scopeKeys: [], terms: ['sqlite'] }), [])
  assert.deepEqual(reader.searchLexical({ scopeKeys: [WS], terms: [] }), [])
})

test('STOR-02 getItems/listItems keep active+verified only and preserve bounded ordering', async (t) => {
  const { data, actor } = await makeV4(t)
  const activeA = await report(actor, { itemId: 'item-active-a', title: 'Active alpha report', summary: 'alpha' })
  const activeB = await report(actor, { itemId: 'item-active-b', title: 'Active beta report', summary: 'beta' })
  await report(actor, { itemId: 'item-claimed', title: 'Claimed gamma report', verification: 'claimed' })
  await report(actor, { itemId: 'item-unknown', title: 'Unknown delta report', verification: 'unknown' })
  await report(actor, { itemId: 'item-retired', title: 'Retired epsilon report' })
  await actor.m3.items.retract({ itemId: 'item-retired', reason: 'synthetic retract' })
  await report(actor, { itemId: 'item-old', title: 'Old zeta report' })
  await actor.m3.items.supersede({ itemId: 'item-old', reason: 'synthetic supersede', replacement: { itemId: 'item-new', itemKind: 'report', scopeKey: WS, title: 'New zeta report', locatorPath: 'docs/new-zeta.md', contentHash: sha('zeta-new'), verification: 'claimed' } })
  const other = await report(actor, { itemId: 'item-other', scopeKey: OTHER, title: 'Other eta report' })
  assert.ok(activeA && activeB && other)

  const reader = readerOf(t, data)
  const byIds = reader.getItems(['item-claimed', 'item-active-b', 'missing-id', 'item-active-a', 'item-active-b', 'item-unknown', 'item-retired', 'item-old', 'item-other'])
  assert.deepEqual(byIds.map((x) => x.id), ['item-active-b', 'item-active-a', 'item-other'])
  assert.ok(byIds.every((x) => x.status === 'active' && x.verification === 'verified'))
  assert.deepEqual(reader.getItems([]), [])
  assert.deepEqual(reader.getItems(null), [])

  const listed = reader.listItems({ scopeKeys: [WS], limit: 100 })
  assert.deepEqual(listed.map((x) => x.id).sort(), ['item-active-a', 'item-active-b'])
  const expected = [activeA, activeB].sort((x, y) => String(y.updatedAt).localeCompare(String(x.updatedAt)) || x.itemId.localeCompare(y.itemId)).map((x) => x.itemId)
  assert.deepEqual(listed.map((x) => x.id), expected)
  assert.ok(listed.every((x) => x.scopeKey === WS && x.status === 'active' && x.verification === 'verified'))
  assert.deepEqual(reader.listItems({ scopeKeys: [WS], limit: 1 }).map((x) => x.id), [expected[0]])
  assert.deepEqual(reader.listItems({ scopeKeys: [OTHER] }).map((x) => x.id), ['item-other'])
  assert.deepEqual(reader.listItems({ scopeKeys: [] }), [])
})

test('STOR-03 dense reader uses persisted exact vectors only for the matching model/scope/verified rows', async (t) => {
  const { data, actor } = await makeV4(t)
  await report(actor, { itemId: 'item-dense-a', title: 'High concurrency write serialization review', summary: 'Single channel execution with delayed retry' })
  await report(actor, { itemId: 'item-dense-b', title: 'Orthogonal checkpoint note', summary: 'No alignment with first axis' })
  await report(actor, { itemId: 'item-claimed-vec', title: 'Claimed vector draft', verification: 'claimed' })
  await report(actor, { itemId: 'item-other-vec', scopeKey: OTHER, title: 'Other scope vector' })
  await report(actor, { itemId: 'item-unavailable-vec', title: 'Unavailable vector embedding' })
  await report(actor, { itemId: 'item-stale-hash', title: 'Stale hash embedding', summary: 'old content' })
  await report(actor, { itemId: 'item-wrong-model', title: 'Other model version vector' })
  await report(actor, { itemId: 'item-wrong-dim', title: 'Other vector dimension' })
  const hash = (id) => sha('content:' + id)
  await actor.m3.vectors.put({
    ...M,
    vectors: [
      { subjectId: 'item-dense-a', scopeKey: WS, contentHash: hash('item-dense-a'), vector: [1, 0] },
      { subjectId: 'item-dense-b', scopeKey: WS, contentHash: hash('item-dense-b'), vector: [0, 1] },
      { subjectId: 'item-claimed-vec', scopeKey: WS, contentHash: hash('item-claimed-vec'), vector: [1, 0] },
      { subjectId: 'item-other-vec', scopeKey: OTHER, contentHash: hash('item-other-vec'), vector: [1, 0] },
      { subjectId: 'item-stale-hash', scopeKey: WS, contentHash: hash('item-stale-hash'), vector: [1, 0] },
      { subjectId: 'item-unavailable-vec', scopeKey: WS, contentHash: hash('item-unavailable-vec'), status: 'unavailable' },
    ],
  })
  await actor.m3.vectors.put({ modelId: 'm34-mini', modelVersion: 'v2', dim: 2, vectors: [{ subjectId: 'item-wrong-model', scopeKey: WS, contentHash: hash('item-wrong-model'), vector: [1, 0] }] })
  await actor.m3.vectors.put({ modelId: 'm34-mini', modelVersion: 'v1', dim: 3, vectors: [{ subjectId: 'item-wrong-dim', scopeKey: WS, contentHash: hash('item-wrong-dim'), vector: [1, 0, 0] }] })
  // Change the item hash after indexing: its old vector is now stale and must be excluded by storage JOIN.
  await actor.m3.items.upsert({ itemId: 'item-stale-hash', itemKind: 'report', scopeKey: WS, title: 'Stale hash embedding', summary: 'new content', locatorPath: 'docs/item-stale-hash.md', contentHash: sha('new-stale'), verification: 'verified' })
  await actor.m3.vectors.setState({ ...M, status: 'ready' })
  await actor.m3.vectors.setState({ modelId: 'm34-mini', modelVersion: 'v-unavail', dim: 2, status: 'unavailable', pendingCount: 1, lastError: 'synthetic outage' })
  const reader = readerOf(t, data)

  const hits = reader.searchDense({ scopeKeys: [WS], model: M, vector: [1, 0], topK: 10 })
  assert.deepEqual(hits.map((h) => h.itemId), ['item-dense-a', 'item-dense-b'])
  assert.ok(hits[0].cosine > 0.9999)
  assert.ok(Math.abs(hits[1].cosine) < 1e-6)
  assert.ok(hits.every((h) => h.item.verification === 'verified' && h.item.status === 'active' && h.item.scopeKey === WS))
  assert.deepEqual(reader.searchDense({ scopeKeys: [OTHER], model: M, vector: [1, 0], topK: 10 }).map((h) => h.itemId), ['item-other-vec'])
  const both = reader.searchDense({ scopeKeys: [WS, OTHER], model: M, vector: [1, 0], topK: 10 }).map((h) => h.itemId)
  assert.ok(both.includes('item-dense-a') && both.includes('item-other-vec'))
  assert.deepEqual(reader.searchDense({ scopeKeys: [WS], model: { ...M, modelVersion: 'v2' }, vector: [1, 0], topK: 10 }).map((h) => h.itemId), ['item-wrong-model'])
  assert.deepEqual(reader.searchDense({ scopeKeys: [WS], model: { ...M, dim: 3 }, vector: [1, 0, 0], topK: 10 }).map((h) => h.itemId), ['item-wrong-dim'])
  assert.deepEqual(reader.searchDense({ scopeKeys: [WS], model: { modelId: 'no-such', modelVersion: 'v1', dim: 2 }, vector: [1, 0], topK: 10 }), [])
  assert.equal(reader.embeddingState(M).status, 'ready')
  assert.equal(reader.embeddingState({ modelId: 'no-such', modelVersion: 'v1', dim: 2 }).status, 'stale')

  assert.throws(() => reader.searchDense({ scopeKeys: [WS], model: { modelId: 'm34-mini', modelVersion: 'v-unavail', dim: 2 }, vector: [1, 0] }), (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.DENSE_UNAVAILABLE)
  const invalid = [
    { model: M, vector: [1] },
    { model: M, vector: [0, 0] },
    { model: M, vector: [Number.NaN, 0] },
    { model: { ...M, modelVersion: '' }, vector: [1, 0] },
    { model: { ...M, dim: 0 }, vector: [] },
  ]
  for (const args of invalid) assert.throws(() => reader.searchDense({ scopeKeys: [WS], topK: 10, ...args }), (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.DENSE_INVALID)

  await actor.m3.vectors.deleteForSubject({ subjectId: 'item-dense-a', modelId: M.modelId, modelVersion: M.modelVersion })
  assert.deepEqual(reader.searchDense({ scopeKeys: [WS], model: M, vector: [1, 0], topK: 10 }).map((h) => h.itemId), ['item-dense-b'])
})

test('STOR-04 every reader call opens and closes its own snapshot; closed reader rejects all methods', async (t) => {
  const { data, actor } = await makeV4(t)
  await report(actor, { itemId: 'item-lifecycle', title: 'Snapshot lifecycle SQLite report', summary: 'SQLite snapshot lifecycle' })
  await actor.m3.vectors.put({ ...M, vectors: [{ subjectId: 'item-lifecycle', scopeKey: WS, contentHash: sha('content:item-lifecycle'), vector: [1, 0] }] })
  await actor.m3.vectors.setState({ ...M, status: 'ready' })
  const stats = { opened: 0, closed: 0, snapshots: 0, entered: 0 }
  const openSnapshot = (dir) => {
    stats.opened += 1
    const handle = openM3Snapshot(dir)
    return {
      status: () => handle.status(),
      withSnapshot: (fn) => { stats.snapshots += 1; return handle.withSnapshot((snap) => { stats.entered += 1; return fn(snap) }) },
      close: () => { stats.closed += 1; handle.close() },
      _connection: handle._connection,
    }
  }
  const reader = createStorageRetrievalReader({ dataDir: data, openSnapshot })
  deferredCleanup(t, () => reader.close())
  const calls = [
    () => reader.searchLexical({ scopeKeys: [WS], terms: ['sqlite'] }),
    () => reader.listItems({ scopeKeys: [WS] }),
    () => reader.getItems(['item-lifecycle']),
    () => reader.searchDense({ scopeKeys: [WS], model: M, vector: [1, 0] }),
    () => reader.embeddingState(M),
  ]
  let expected = 0
  for (const call of calls) {
    const result = call()
    expected += 1
    assert.ok(result !== undefined && result !== null, 'each method resolves a value through a fresh snapshot')
    assert.equal(stats.opened, expected)
    assert.equal(stats.closed, expected)
    assert.equal(stats.snapshots, expected)
    assert.equal(stats.entered, expected)
  }
  // A storage-level rejection inside the callback still closes the handle in finally.
  await actor.m3.vectors.setState({ ...M, status: 'unavailable' })
  assert.throws(() => reader.searchDense({ scopeKeys: [WS], model: M, vector: [1, 0] }), (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.DENSE_UNAVAILABLE)
  assert.equal(stats.opened, expected + 1)
  assert.equal(stats.closed, expected + 1)
  reader.close()
  reader.close()
  const closedCalls = [
    () => reader.searchLexical({ scopeKeys: [WS], terms: ['sqlite'] }),
    () => reader.searchDense({ scopeKeys: [WS], model: M, vector: [1, 0] }),
    () => reader.getItems(['item-lifecycle']),
    () => reader.listItems({ scopeKeys: [WS] }),
    () => reader.embeddingState(M),
  ]
  for (const call of closedCalls) assert.throws(call, (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.CLOSED)
  assert.throws(() => createStorageRetrievalReader({}), (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.CONFIG)
  assert.throws(() => createStorageRetrievalReader({ dataDir: '   ' }), (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.CONFIG)
  assert.throws(() => createStorageRetrievalReader({ dataDir: data, openSnapshot: 'not-a-function' }), (e) => e.code === STORAGE_RETRIEVAL_READER_CODES.CONFIG)
})

test('STOR-05 adapter also reads a checked v5 store after M4 migration', async (t) => {
  const { data, actor } = await makeV4(t)
  const item = await report(actor, { itemId: 'item-v5-report', title: 'SQLite 迁移锁超时回滚复盘报告', summary: 'SQLite 迁移锁超时后回滚并重试。' })
  await actor.m3.vectors.put({ ...M, vectors: [{ subjectId: item.itemId, scopeKey: WS, contentHash: item.contentHash, vector: [1, 0] }] })
  await actor.m3.vectors.setState({ ...M, status: 'ready' })
  await actor.close()
  const m4 = await openM4Runtime({ dataDir: data, actor: 'm3-storage-reader-v5-test', actorId: 'm3:reader:v5' })
  try { await m4.close() } catch {}
  assert.equal(readStoreState(data).schemaVersion, 5)
  const raw = openM3Snapshot(data)
  try { assert.equal(raw.status().schemaVersion, 5) } finally { raw.close() }
  const reader = readerOf(t, data)
  const lexical = reader.searchLexical({ scopeKeys: [WS], terms: ['sqlite', '迁移'] })
  assert.deepEqual(lexical.map((x) => x.item.id), ['item-v5-report'])
  const dense = reader.searchDense({ scopeKeys: [WS], model: M, vector: [1, 0] })
  assert.deepEqual(dense.map((h) => h.itemId), ['item-v5-report'])
  assert.ok(dense[0].cosine > 0.9999)
  assert.deepEqual(reader.getItems(['item-v5-report']).map((x) => x.id), ['item-v5-report'])
  assert.deepEqual(reader.listItems({ scopeKeys: [WS] }).map((x) => x.id), ['item-v5-report'])
  assert.equal(reader.embeddingState(M).status, 'ready')
})

test('STOR-06 item mapping preserves deliverable/decision/commit provenance fields', async (t) => {
  const { data, actor } = await makeV4(t)
  const reportInput = {
    itemId: 'item-map-report', itemKind: 'report', scopeKey: WS, title: '迁移锁超时复盘报告', summary: '复盘摘要', statement: '锁超时后回滚并重试',
    locatorPath: 'docs/report.md', contentHash: sha('map-report'), sizeBytes: 321, mime: 'text/markdown', decidedAt: T1,
    authority: 'user', repoLocator: 'repo:main', subject: 'sqlite-migration', originThreadId: 'th_origin', originRevisionId: 'rev_origin_2',
    originRevisionNo: 2, originEvidenceId: 'ev_origin', originSourceEventId: 'evt_origin', originSourceLogSeq: 7, sessionId: 'sess-origin',
    observedAt: T0, verification: 'verified', provenance: { source: 'unit-test', nested: { kept: true } }, validFrom: T0, validTo: T2,
  }
  const reportItem = await report(actor, reportInput)
  const commitSha = 'a'.repeat(40)
  const commitItem = await actor.m3.items.upsert({ itemId: 'item-map-commit', itemKind: 'commit', scopeKey: WS, title: 'Commit abc', summary: 'commit summary', commitSha, repoLocator: 'repo:main', verification: 'verified', provenance: { source: 'git' } })
  const decisionItem = await actor.m3.items.upsert({ itemId: 'item-map-decision', itemKind: 'decision', scopeKey: WS, title: '采用回滚重试', statement: '迁移锁超时时回滚事务并重试', verification: 'verified', decidedAt: T1 })
  const documentItem = await actor.m3.items.upsert({ itemId: 'item-map-document', itemKind: 'document', scopeKey: WS, title: '迁移操作手册', locatorPath: 'docs/guide.md', contentHash: sha('map-doc'), verification: 'verified' })
  assert.ok(reportItem && commitItem && decisionItem && documentItem)
  const reader = readerOf(t, data)
  const [mappedReport, mappedCommit, mappedDecision, mappedDocument] = reader.getItems(['item-map-report', 'item-map-commit', 'item-map-decision', 'item-map-document'])
  assert.equal(mappedReport.id, 'item-map-report')
  assert.equal(mappedReport.itemId, 'item-map-report')
  assert.equal(mappedReport.kind, 'report')
  assert.equal(mappedReport.itemKind, 'report')
  assert.equal(mappedReport.type, 'report')
  assert.equal(mappedReport.scopeKey, WS)
  assert.equal(mappedReport.title, '迁移锁超时复盘报告')
  assert.equal(mappedReport.summary, '复盘摘要')
  assert.equal(mappedReport.statement, '锁超时后回滚并重试')
  assert.equal(mappedReport.text, '')
  assert.equal(mappedReport.locatorPath, 'docs/report.md')
  assert.equal(mappedReport.path, 'docs/report.md')
  assert.equal(mappedReport.contentHash, sha('map-report'))
  assert.equal(mappedReport.hashAlgo, 'sha256')
  assert.equal(mappedReport.sizeBytes, 321)
  assert.equal(mappedReport.mime, 'text/markdown')
  assert.equal(mappedReport.decidedAt, T1)
  assert.equal(mappedReport.authority, 'user')
  assert.equal(mappedReport.repoLocator, 'repo:main')
  assert.equal(mappedReport.subject, 'sqlite-migration')
  assert.equal(mappedReport.originThreadId, 'th_origin')
  assert.equal(mappedReport.originRevisionId, 'rev_origin_2')
  assert.equal(mappedReport.originRevisionNo, 2)
  assert.equal(mappedReport.originEvidenceId, 'ev_origin')
  assert.equal(mappedReport.originSourceEventId, 'evt_origin')
  assert.equal(mappedReport.originSourceLogSeq, 7)
  assert.equal(mappedReport.sessionId, 'sess-origin')
  assert.equal(mappedReport.observedAt, T0)
  assert.equal(mappedReport.verification, 'verified')
  assert.equal(mappedReport.status, 'active')
  assert.deepEqual(mappedReport.provenance, { source: 'unit-test', nested: { kept: true } })
  assert.equal(mappedReport.validFrom, T0)
  assert.equal(mappedReport.validTo, T2)
  assert.equal(mappedReport.versionNo, 1)
  assert.match(mappedReport.revisionHash, /^[0-9a-f]{64}$/)
  assert.equal(typeof mappedReport.createdAt, 'string')
  assert.equal(typeof mappedReport.updatedAt, 'string')
  assert.equal(mappedCommit.kind, 'commit')
  assert.equal(mappedCommit.commitSha, commitSha)
  assert.deepEqual(mappedCommit.provenance, { source: 'git' })
  assert.equal(mappedDecision.kind, 'decision')
  assert.equal(mappedDecision.statement, '迁移锁超时时回滚事务并重试')
  assert.equal(mappedDecision.path, null)
  assert.equal(mappedDecision.commitSha, null)
  assert.equal(mappedDocument.kind, 'document')
  assert.equal(mappedDocument.path, 'docs/guide.md')
  assert.equal(mapStorageItem(null), null)
  assert.equal(mapStorageItem({ itemId: '' }), null)
})

// ---- Association provider end-to-end over real M2 ledger + real v4 M3 storage ----
const RAW_WS = 'C:\\Work\\M3ReaderE2E'
const NWS = normalizeWorkspaceKey(RAW_WS)
const SESSION = 'sess-m3-reader-e2e'
const THREAD = 'th_m3_reader_e2e'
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
function hostPayload(text) {
  return {
    agent: { id: SESSION, session: { id: SESSION, header: { cwd: RAW_WS } } },
    messages: [{ id: 'u-e2e-1', role: 'user', content: [{ type: 'text', text }] }],
  }
}
function readView(data, threadId = THREAD) {
  const handle = openM2ReadIndex(data)
  try { return handle.withSnapshot((snap) => snap.ledger.getWorkView(threadId)) } finally { handle.close() }
}
function providerContext(data, text) {
  const view = readView(data)
  return {
    payload: hostPayload(text), actor: null, sessionId: SESSION, contextEpoch: 0, workspaceKey: RAW_WS,
    threadId: THREAD, revisionId: view.revision_id, revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view,
  }
}
async function setupLedger(t, options = {}) {
  const fx = await makeV4(t)
  await fx.actor.m2.startThread({ threadId: THREAD, workspaceKey: RAW_WS, title: 'SQLite 迁移锁超时回滚修复', userText: '继续当前工作', view: structuredClone(options.view || VIEW), at: T0 })
  await fx.actor.m2.applyBinding({ sessionId: SESSION, workspaceKey: RAW_WS, currentUserFact: { explicitThreadId: THREAD }, at: T1 })
  return fx
}

test('STOR-07 association provider reads real M2 verified evidence and real v4 storage lexically', async (t) => {
  const { data, actor } = await setupLedger(t)
  const reportPath = 'out/迁移锁超时复盘报告.md'
  const reportHash = sha('m3 storage reader e2e report bytes')
  const writeEv = await actor.m2.appendEvent({ threadId: THREAD, kind: 'file_write', source: 'tool', authority: 'deterministic', payload: { path: reportPath, sha256: reportHash, bytes: 36 }, at: T2 })
  const verifyEv = await actor.m2.appendEvent({ threadId: THREAD, kind: 'artifact_verified', source: 'tool', authority: 'deterministic', payload: { artifact: reportPath, artifactHash: reportHash, ok: true }, at: T2 })
  const evidence = await actor.m2.addEvidence({ evidenceId: 'ev_m3r_report', threadId: THREAD, kind: 'artifact', sourceEventId: writeEv.event.eventId, locator: reportPath, contentHash: reportHash, verification: 'verified', verifiedByEventId: verifyEv.event.eventId, at: T2 })
  assert.equal(evidence.evidence.verification, 'verified')
  const ITEM_ID = 'item-storage-report-0001'
  const item = await report(actor, {
    itemId: ITEM_ID, scopeKey: NWS, title: 'SQLite 迁移锁超时回滚复盘报告',
    summary: 'SQLite 迁移锁超时回滚经验：锁超时后回滚并重试，并补充回归验证。',
    locatorPath: reportPath, contentHash: reportHash, originThreadId: THREAD, originRevisionId: readView(data).revision_id,
    originEvidenceId: 'ev_m3r_report', originSourceEventId: writeEv.event.eventId, originSourceLogSeq: writeEv.event.logSeq, sessionId: SESSION, observedAt: T2,
  })
  await report(actor, { itemId: 'item-claimed-e2e', scopeKey: NWS, title: 'SQLite 迁移锁超时回滚草稿', summary: 'SQLite 迁移锁超时回滚草稿', verification: 'claimed' })
  await report(actor, { itemId: 'item-other-e2e', scopeKey: OTHER, title: 'SQLite 迁移锁超时回滚其他域报告', summary: 'SQLite 迁移锁超时回滚其他域' })
  const reader = readerOf(t, data)
  const handle = createM3AssociationProvider({ dataDir: data, reader, models: { available: false } })
  deferredCleanup(t, () => { try { handle.close() } catch {} })
  const historical = '以前 SQLite 迁移锁超时回滚的经验是怎么解决的？'
  const res = await handle.provider(providerContext(data, historical))
  assert.equal(res.trace.status, 'selected', JSON.stringify({ status: res.trace.status, reasons: res.trace.reasons, gate: res.trace.gate, reference: res.trace.reference }).slice(0, 1200))
  assert.equal(res.association.length, 1)
  assert.equal(res.association[0].provider, 'm3-hybrid')
  assert.equal(res.association[0].itemRefs.length, 1)
  assert.equal(res.association[0].itemRefs[0].itemId, ITEM_ID)
  assert.equal(res.association[0].itemRefs[0].contentHash, item.contentHash)
  assert.equal(res.association[0].scopeKey, NWS)
  assert.ok(res.association[0].text.startsWith(ASSOCIATION_HEADER + '\n'))
  assert.ok(res.association[0].text.includes('• [交付物｜已核验｜'))
  assert.ok(res.association[0].text.includes('SQLite 迁移锁超时回滚经验'))
  assert.match(res.association[0].queryId, /^mq_[0-9a-f]{24}$/)
  assert.match(res.association[0].bundleHash, /^[0-9a-f]{64}$/)
  assert.equal(res.trace.channels.lexical.status, 'ok')
  assert.ok(res.trace.channels.lexical.candidates >= 1)
  assert.equal(res.trace.channels.dense.status, 'unavailable')
  assert.equal(res.trace.channels.dense.reason, 'model-embed-unavailable')
  assert.equal(res.trace.selected.length, 1)
  assert.equal(res.trace.selected[0].itemId, ITEM_ID)
  assert.equal(res.trace.selected[0].rankReason, 'lexical-strong')
  assert.ok(res.trace.sources.some((s) => s.id === 'memory.deliverable' && s.status === 'available'))
  assert.ok(res.trace.sources.some((s) => s.id === 'memory.experience' && s.status === 'unavailable' && s.reason === 'legacy-reader-not-configured'))
  assert.ok(res.trace.sources.some((s) => s.id === 'model.embed' && s.status === 'unavailable'))
  assert.equal(res.trace.reference.status, 'none')
  assert.equal(res.trace.crossScope, false)

  // The exact same question in the other scope does not leak the workspace item.
  const otherHandle = createM3AssociationProvider({ dataDir: data, reader, models: { available: false }, plan: { allowCrossScope: true, sourceScopes: [OTHER] } })
  try {
    const otherView = readView(data)
    const ctx = { ...providerContext(data, historical), workspaceKey: 'C:\\Work\\Other', view: { ...otherView, workspace_key: OTHER } }
    // Scope pre-filter is driven by workspaceKey; OTHER-scope row has no SQLite report, so nothing is injected.
    const otherRes = await otherHandle.provider(ctx)
    assert.equal(otherRes.association.length, 0)
  } finally { otherHandle.close() }

  const short = await handle.provider(providerContext(data, '继续'))
  assert.deepEqual(short.association, [])
  assert.equal(short.trace.status, 'not-needed')
  assert.equal(short.trace.needRetrieval, false)
  assert.equal(short.trace.reason, 'current-work-not-search')
})

test('STOR-08 dense channel reaches selected through storage vectors only with an injected model; absent model stays explicit', async (t) => {
  const { data, actor } = await setupLedger(t)
  const ITEM_ID = 'item-dense-e2e-0001'
  const item = await report(actor, {
    itemId: ITEM_ID, scopeKey: NWS, title: '高并发写入串行化复盘', summary: '并发冲突时单通道串行执行并延迟重试。',
    locatorPath: 'docs/dense-serialization.md', contentHash: sha('dense e2e item'), originThreadId: THREAD, observedAt: T2,
  })
  await actor.m3.vectors.put({ ...M, vectors: [{ subjectId: ITEM_ID, scopeKey: NWS, contentHash: item.contentHash, vector: [1, 0] }] })
  await actor.m3.vectors.setState({ ...M, status: 'ready' })
  const reader = readerOf(t, data)
  const question = '以前遇到数据库拥堵该怎么处理？'

  const offHandle = createM3AssociationProvider({ dataDir: data, reader, models: { available: false } })
  try {
    const off = await offHandle.provider(providerContext(data, question))
    assert.equal(off.trace.needRetrieval, true)
    assert.equal(off.trace.channels.dense.status, 'unavailable')
    assert.equal(off.trace.channels.dense.reason, 'model-embed-unavailable')
    assert.equal(off.trace.channels.lexical.candidates, 0)
    assert.equal(off.trace.status, 'zero')
    assert.deepEqual(off.association, [])
  } finally { offHandle.close() }

  const seen = []
  const models = { available: true, ...M, embed: async (text) => { seen.push(text); return [1, 0] } }
  const denseHandle = createM3AssociationProvider({ dataDir: data, reader, models })
  deferredCleanup(t, () => { try { denseHandle.close() } catch {} })
  const res = await denseHandle.provider(providerContext(data, question))
  assert.equal(res.trace.status, 'selected', JSON.stringify({ status: res.trace.status, reasons: res.trace.reasons, gate: res.trace.gate }).slice(0, 1200))
  assert.equal(seen.length, 1)
  assert.ok(typeof seen[0] === 'string' && seen[0].includes('数据库拥堵'))
  assert.equal(res.association.length, 1)
  assert.equal(res.association[0].itemRefs[0].itemId, ITEM_ID)
  assert.equal(res.trace.channels.lexical.candidates, 0, 'dense path is exercised without lexical overlap')
  assert.equal(res.trace.channels.dense.status, 'ok')
  assert.ok(res.trace.channels.dense.candidates >= 1)
  assert.equal(res.trace.channels.dense.modelKey, M.modelId + '|' + M.modelVersion + '|2')
  assert.equal(res.trace.channels.rerank.status, 'unavailable')
  assert.equal(res.trace.selected.length, 1)
  assert.equal(res.trace.selected[0].itemId, ITEM_ID)
  assert.equal(res.trace.selected[0].rankReason, 'dense-calibrated')
  const gate = res.trace.gate.find((g) => g.itemId === ITEM_ID)
  assert.ok(gate && gate.passed === true)
  assert.equal(gate.reason, 'dense-calibrated')
  assert.ok(gate.signals.denseCosine > 0.9999)
  assert.ok(gate.signals.lexicalMatchedTerms.length === 0)
  assert.ok(res.association[0].text.startsWith(ASSOCIATION_HEADER + '\n'))
  // The rendered line uses the pointer plus the summary excerpt (title stays in itemRefs/trace).
  assert.ok(res.association[0].text.includes('并发冲突时单通道串行执行并延迟重试'))
  assert.equal(res.association[0].modelKey, M.modelId + '|' + M.modelVersion + '|2')
})
