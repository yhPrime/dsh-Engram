// M3 optional local real-embedding producer tests. No network, no default asset paths, no real user store.
// Real-model cases run only when the caller explicitly supplies:
//   DSH_M3_EMBEDDING_TEST_RUNTIME_DIR and DSH_M3_EMBEDDING_TEST_MODEL_DIR
import test, { describe, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  createLocalEmbeddingProvider, verifyLocalEmbeddingAssets,
  LOCAL_EMBEDDING_MODEL, EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION, EMBEDDING_LOCAL_COMPONENT, EMBEDDING_LOCAL_PROVIDER_CODES,
} from '../continuity/embedding-local-provider.js'

const CODE = EMBEDDING_LOCAL_PROVIDER_CODES
const RUNTIME = process.env.DSH_M3_EMBEDDING_TEST_RUNTIME_DIR
const MODEL = process.env.DSH_M3_EMBEDDING_TEST_MODEL_DIR
const LIVE = typeof RUNTIME === 'string' && RUNTIME.length > 0 && typeof MODEL === 'string' && MODEL.length > 0
const SKIP_REASON = 'explicit DSH_M3_EMBEDDING_TEST_RUNTIME_DIR and DSH_M3_EMBEDDING_TEST_MODEL_DIR are required for real-model tests'
const QUERY = '以前 SQLite 迁移锁超时回滚的经验是怎么解决的？'
const GOOD = '事务锁超时后回滚并重试，补充回归验证'
const WEATHER = '今天天气晴朗，适合去公园散步'
const sq = (v) => { let s = 0; for (let i = 0; i < v.length; i += 1) s += v[i] * v[i]; return s }
const norm = (v) => Math.sqrt(sq(v))
const cosine = (a, b) => { let d = 0; for (let i = 0; i < a.length; i += 1) d += a[i] * b[i]; return d / (norm(a) * norm(b)) }
const maxAbsDiff = (a, b) => { let m = 0; for (let i = 0; i < a.length; i += 1) m = Math.max(m, Math.abs(a[i] - b[i])); return m }
const wellFormed = (v) => { assert.ok(v instanceof Float32Array); assert.equal(v.length, LOCAL_EMBEDDING_MODEL.dim); for (const x of v) assert.ok(Number.isFinite(x)); assert.ok(Math.abs(norm(v) - 1) < 1e-5, 'unit norm required, got ' + norm(v)) }
const isCode = (expected) => (e) => { assert.equal(e.name, 'EmbeddingLocalProviderError'); assert.equal(e.code, expected); return true }
const sha256 = (s) => createHash('sha256').update(s).digest('hex')
const makeTemp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix))

test('EMB-01 missing or invalid explicit config yields typed unavailable providers with zero vectors', async () => {
  assert.equal(typeof createLocalEmbeddingProvider, 'function')
  assert.equal(EMBEDDING_LOCAL_PROVIDER_SCHEMA_VERSION, 1)
  assert.equal(EMBEDDING_LOCAL_COMPONENT, 'm3-embedding-local-provider')
  assert.equal(Object.hasOwn(LOCAL_EMBEDDING_MODEL, 'defaultRuntimeDir'), false)
  assert.deepEqual(Object.keys(CODE).filter((k) => k.includes('CONFIG')), ['CONFIG_MISSING', 'CONFIG_INVALID'])
  const audits = []
  const missing = await createLocalEmbeddingProvider({ onAudit: (e) => audits.push(e) })
  assert.equal(missing.available, false)
  assert.equal(missing.reason, CODE.CONFIG_MISSING)
  let st = missing.status()
  assert.equal(st.schemaVersion, 1)
  assert.equal(st.state, 'unavailable')
  assert.equal(st.available, false)
  assert.equal(st.reason, CODE.CONFIG_MISSING)
  assert.deepEqual(st.counters, { requested: 0, completed: 0, failed: 0, timeouts: 0, cancelled: 0, rejected: 0, lateReplies: 0 })
  assert.equal(audits.length, 1)
  assert.equal(audits[0].type, 'unavailable')
  assert.equal(audits[0].code, CODE.CONFIG_MISSING)
  await assert.rejects(() => missing.embed('synthetic text'), isCode(CODE.CONFIG_MISSING))
  await assert.rejects(() => missing.embedDetailed('synthetic text'), isCode(CODE.CONFIG_MISSING))
  await assert.rejects(() => missing.warmup(), isCode(CODE.CONFIG_MISSING))
  st = missing.status()
  assert.equal(st.counters.requested, 0)
  assert.equal(st.lastRequest, null)
  assert.equal(st.integrity, null)
  await missing.close()
  assert.equal(missing.reason, CODE.CLOSED)
  await assert.rejects(() => missing.embed('synthetic text'), isCode(CODE.CLOSED))
  const relative = await createLocalEmbeddingProvider({ runtimeDir: 'relative/runtime', modelDir: 'relative/model' })
  assert.equal(relative.available, false)
  assert.equal(relative.reason, CODE.CONFIG_INVALID)
  await relative.close()
  const badNode = await createLocalEmbeddingProvider({ runtimeDir: 'C:/synthetic/runtime', modelDir: 'C:/synthetic/model', nodePath: 'node.exe' })
  assert.equal(badNode.available, false)
  assert.equal(badNode.reason, CODE.CONFIG_INVALID)
  await assert.rejects(() => badNode.embed('x'), isCode(CODE.CONFIG_INVALID))
  await badNode.close()
  const badBound = await createLocalEmbeddingProvider({ runtimeDir: 'C:/synthetic/runtime', modelDir: 'C:/synthetic/model', maxPending: 0 })
  assert.equal(badBound.available, false)
  assert.equal(badBound.reason, CODE.CONFIG_INVALID)
  await badBound.close()
})

test('EMB-02 tampered runtime directory fails RUNTIME_INTEGRITY before spawn and never produces vectors', async () => {
  const root = makeTemp('dsh-m3-embed-tamper-runtime-')
  try {
    const runtimeDir = path.join(root, 'runtime'), modelDir = path.join(root, 'model')
    fs.mkdirSync(runtimeDir, { recursive: true }); fs.mkdirSync(modelDir, { recursive: true })
    fs.writeFileSync(path.join(runtimeDir, 'package.json'), '{"name":"not-the-pinned-runtime"}')
    const v = await verifyLocalEmbeddingAssets({ runtimeDir, modelDir })
    assert.equal(v.ok, false)
    assert.equal(v.code, CODE.RUNTIME_INTEGRITY)
    assert.equal(v.details.asset, 'runtime')
    assert.ok(v.details.mismatches.some((m) => m.path === 'package.json'))
    const provider = await createLocalEmbeddingProvider({ runtimeDir, modelDir, nodePath: process.execPath })
    assert.equal(provider.available, false)
    assert.equal(provider.reason, CODE.RUNTIME_INTEGRITY)
    const st = provider.status()
    assert.equal(st.state, 'unavailable')
    assert.equal(st.childPid, undefined)
    assert.equal(st.counters.requested, 0)
    assert.equal(st.integrity.runtime.ok, false)
    assert.equal(st.integrity.model, undefined)
    await assert.rejects(() => provider.embed(GOOD), isCode(CODE.RUNTIME_INTEGRITY))
    await assert.rejects(() => provider.warmup(), isCode(CODE.RUNTIME_INTEGRITY))
    await provider.close()
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

if (!LIVE) {
  test('EMB-REAL real-model suite skipped without explicit asset configuration', { skip: SKIP_REASON }, () => {})
} else {
  const audits = []
  let provider
  before(async () => {
    provider = await createLocalEmbeddingProvider({ runtimeDir: RUNTIME, modelDir: MODEL, nodePath: process.execPath, requestTimeoutMs: 30000, startupTimeoutMs: 120000, onAudit: (e) => audits.push(e) })
    if (!provider.available) { const s = provider.status(); throw new Error('local embedding provider unavailable: ' + s.reason + ' ' + JSON.stringify(s.lastError) + ' stderr=' + s.stderrTail) }
  })
  after(async () => { if (provider) await provider.close() })

  test('EMB-REAL-TAMPER a fake model directory beside the pinned runtime is rejected as MODEL_INTEGRITY', async () => {
    const fakeModel = makeTemp('dsh-m3-embed-tamper-model-')
    try {
      const v = await verifyLocalEmbeddingAssets({ runtimeDir: RUNTIME, modelDir: fakeModel })
      assert.equal(v.ok, false)
      assert.equal(v.code, CODE.MODEL_INTEGRITY)
      assert.equal(v.details.asset, 'model')
      assert.ok(v.details.mismatches.length > 0)
      const bad = await createLocalEmbeddingProvider({ runtimeDir: RUNTIME, modelDir: fakeModel, nodePath: process.execPath })
      assert.equal(bad.available, false)
      assert.equal(bad.reason, CODE.MODEL_INTEGRITY)
      assert.equal(bad.status().counters.requested, 0)
      await assert.rejects(() => bad.embed(GOOD), isCode(CODE.MODEL_INTEGRITY))
      await bad.close()
    } finally { fs.rmSync(fakeModel, { recursive: true, force: true }) }
  })

  test('EMB-REAL-01 real weights: verified identity, 768 finite normalized deterministic vectors with semantic ordering', async () => {
    const s = provider.status()
    assert.equal(s.state, 'ready')
    assert.equal(s.available, true)
    assert.equal(s.modelVerified, true)
    assert.equal(s.integrity.runtime.ok, true)
    assert.equal(s.integrity.model.ok, true)
    assert.equal(s.integrity.model.repo, 'onnx-community/embeddinggemma-300m-ONNX')
    assert.equal(s.integrity.model.revision, '5090578d9565bb06545b4552f76e6bc2c93e4a66')
    assert.equal(s.integrity.model.files.length, 8)
    assert.ok(s.integrity.runtime.filesVerified >= 5)
    assert.ok(s.loadMs >= 0)
    assert.equal(provider.modelId, LOCAL_EMBEDDING_MODEL.modelId)
    assert.equal(provider.modelVersion, LOCAL_EMBEDDING_MODEL.modelVersion)
    const first = await provider.embedDetailed(QUERY)
    assert.equal(first.dim, 768)
    wellFormed(first.vector)
    assert.ok(Number.isInteger(first.tokens) && first.tokens > 0)
    assert.equal(first.inputChars, Array.from(QUERY).length)
    assert.ok(first.durationMs >= 0)
    assert.equal(audits.filter((e) => e.type === 'ready').length, 1)
    const second = await provider.embed(QUERY)
    wellFormed(second)
    assert.ok(maxAbsDiff(first.vector, second) <= 1e-6, 'deterministic repeat maxAbsDiff=' + maxAbsDiff(first.vector, second))
    assert.ok(cosine(first.vector, second) >= 0.999999)
    const good = await provider.embedDetailed(GOOD)
    const weather = await provider.embedDetailed(WEATHER)
    wellFormed(good.vector); wellFormed(weather.vector)
    const cg = cosine(first.vector, good.vector), cw = cosine(first.vector, weather.vector)
    assert.ok(cg > 0.6, 'semantically related synthetic text should be close, cosine=' + cg)
    assert.ok(cg > cw + 0.1, 'related cosine ' + cg + ' should exceed unrelated weather cosine ' + cw)
    const embedAudits = audits.filter((e) => e.type === 'embed.completed')
    assert.ok(embedAudits.length >= 4)
    for (const e of embedAudits) {
      assert.equal(Object.hasOwn(e, 'text'), false)
      assert.equal(Object.hasOwn(e, 'vector'), false)
      assert.equal(e.dim, 768)
    }
    assert.equal(JSON.stringify(audits).includes('SQLite'), false)
    assert.equal(JSON.stringify(audits).includes('公园'), false)
  })

  test('EMB-REAL-02 concurrent requests, invalid input isolation, timeout/cancel recovery and close boundary', async () => {
    const before = provider.status().counters
    await assert.rejects(() => provider.embed('   '), isCode(CODE.INVALID_INPUT))
    assert.equal(provider.available, true)
    const batch = ['并发验证一：事务回滚后重试。', '并发验证二：缓存一致性排查。', '并发验证三：迁移锁超时回归验证。']
    const vectors = await Promise.all(batch.map((text) => provider.embed(text, { timeoutMs: 30000 })))
    assert.equal(vectors.length, 3)
    for (const v of vectors) wellFormed(v)
    let c = provider.status().counters
    assert.ok(c.completed >= before.completed + 3)
    assert.equal(c.rejected >= before.rejected + 1, true)
    assert.equal(provider.status().pending, 0)
    const longText = Array.from({ length: 12 }).fill('数据库迁移锁超时后应在事务内回滚并重试，然后补充回归验证。').join(' ')
    const timeoutsBefore = provider.status().counters.timeouts
    await assert.rejects(() => provider.embedDetailed(longText, { timeoutMs: 20 }), isCode(CODE.TIMEOUT))
    assert.equal(provider.available, true, 'a timed-out request must not poison the ready provider')
    assert.equal(provider.status().state, 'ready')
    const recovered = await provider.embedDetailed(QUERY, { timeoutMs: 30000 })
    wellFormed(recovered.vector)
    c = provider.status().counters
    assert.ok(c.timeouts >= timeoutsBefore + 1)
    assert.equal(provider.status().pending, 0)
    const controller = new AbortController()
    const abortTimer = setTimeout(() => controller.abort(), 20)
    try {
      await assert.rejects(() => provider.embedDetailed(longText, { signal: controller.signal, timeoutMs: 30000 }), isCode(CODE.CANCELLED))
    } finally { clearTimeout(abortTimer) }
    assert.equal(provider.available, true)
    const pre = new AbortController(); pre.abort()
    await assert.rejects(() => provider.embed(QUERY, { signal: pre.signal }), isCode(CODE.CANCELLED))
    const recoveredAgain = await provider.embedDetailed(GOOD, { timeoutMs: 30000 })
    wellFormed(recoveredAgain.vector)
    c = provider.status().counters
    assert.ok(c.cancelled >= 2)
    assert.ok(c.requested > c.completed)
    assert.equal(provider.status().pending, 0)
  })

  test('EMB-REAL-03 real embedding round-trips through real v4 SQLite vectors and the storage retrieval reader', async () => {
    const { openWriterConnection, migrateDatabase, writeStoreStateAtomic, primaryDbPath, PRIMARY_DB_FILENAME } = await import('../persistence/index.js')
    const { openM3Runtime } = await import('../persistence/m3-runtime.js')
    const { createStorageRetrievalReader } = await import('../continuity/storage-retrieval-reader.js')
    const root = makeTemp('dsh-engram-m3-embed-storage-')
    let actor
    try {
      const dataDir = path.join(root, 'data'); fs.mkdirSync(dataDir, { recursive: true })
      const db = openWriterConnection(primaryDbPath(dataDir))
      migrateDatabase(db, { appliedBy: 'm3-embedding-local-provider-test', targetVersion: 2 }); db.close()
      writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'g-m3-embedding-test', schemaVersion: 2 })
      actor = await openM3Runtime({ dataDir, actor: 'm3-embedding-local-provider-test', actorId: 'm3:embedding-test' })
      assert.equal((await actor.stats()).schemaVersion, 4)
      const scopeKey = 'workspace:m3-embedding-synthetic'
      const summary = 'SQLite 迁移锁超时后回滚并重试，并补充回归验证。'
      const input = { itemKind: 'report', scopeKey, title: 'SQLite 迁移锁超时回滚复盘', summary, locatorPath: 'docs/sqlite-retry.md', contentHash: sha256('synthetic m3 embedding report bytes'), verification: 'verified' }
      const up = await actor.m3.items.upsert(input)
      assert.equal(up.created, true)
      const item = up.item
      const summaryVec = await provider.embed(summary, { timeoutMs: 30000 })
      const queryVec = await provider.embed(QUERY, { timeoutMs: 30000 })
      wellFormed(summaryVec); wellFormed(queryVec)
      const put = await actor.m3.vectors.put({
        modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim,
        vectors: [{ subjectId: item.itemId, scopeKey, contentHash: item.contentHash, vector: Array.from(summaryVec) }],
      })
      assert.equal(put.written, 1)
      const state = await actor.m3.vectors.setState({ modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim, status: 'ready', details: { producer: 'm3-embedding-local-provider-test' } })
      assert.equal(state.status, 'ready')
      assert.equal(state.stateKey, 'embeddings:' + provider.modelId + ':' + provider.modelVersion + ':' + provider.dim)
      const found = await actor.m3.vectors.searchExact({ modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim, scopeKey, queryVector: Array.from(queryVec), topK: 5 })
      assert.equal(found.strategy, 'exact-vector')
      assert.equal(found.state, 'ready')
      assert.equal(found.total, 1)
      assert.equal(found.items[0].subjectId, item.itemId)
      assert.equal(found.items[0].contentHash, item.contentHash)
      assert.ok(found.items[0].score > 0.6, 'stored cosine=' + found.items[0].score)
      assert.ok(found.items[0].score <= 1.000001)
      const reader = createStorageRetrievalReader({ dataDir })
      try {
        const hits = reader.searchDense({ scopeKeys: [scopeKey], model: { modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim }, vector: Array.from(queryVec), topK: 5 })
        assert.equal(hits.length, 1)
        assert.equal(hits[0].item.id, item.itemId)
        assert.ok(hits[0].cosine > 0.6)
        assert.ok(Math.abs(hits[0].cosine - found.items[0].score) < 1e-6)
      } finally { reader.close() }
    } finally { if (actor) await actor.close(); fs.rmSync(root, { recursive: true, force: true }) }
  })

  test('EMB-REAL-04 close is idempotent, releases the child and rejects later embeds with CLOSED', async () => {
    // Reuse the one warmed provider for the final ordered test; spawning a second 300M model process
    // under load is heavy and unnecessary. after() calls close() again to assert idempotence too.
    const local = provider
    assert.equal(local.available, true)
    assert.equal(local.status().state, 'ready')
    wellFormed(await local.embed(GOOD))
    await Promise.all([local.close(), local.close()])
    assert.equal(local.available, false)
    assert.equal(local.reason, CODE.CLOSED)
    const st = local.status()
    assert.equal(st.state, 'closed')
    assert.equal(st.available, false)
    assert.equal(st.reason, CODE.CLOSED)
    for (let i = 0; i < 40 && local.status().childPid !== null; i += 1) await new Promise((r) => setTimeout(r, 25))
    assert.equal(local.status().childPid, null, 'after close resolves (or a bounded OS exit grace) the child must be released')
    await assert.rejects(() => local.embed(GOOD), isCode(CODE.CLOSED))
    await assert.rejects(() => local.warmup(), isCode(CODE.CLOSED))
    await local.close()
  })
}
