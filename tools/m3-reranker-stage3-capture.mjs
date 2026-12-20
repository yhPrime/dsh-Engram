// Stage-3 real capture: current production M3 hybrid + approved local reranker raw logits + native production path with sigmoid adapter.
// Research harness only. Writes only an explicit output file and an isolated mkdtemp under workRoot; requires D-drive temp root.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, primaryDbPath, PRIMARY_DB_FILENAME } from '../kernel/persistence/index.js'
import { openEngramRuntime } from '../kernel/persistence/engram-runtime.js'
import { openM2ReadIndex } from '../kernel/persistence/m2-read-index.js'
import { createLocalEmbeddingProvider } from '../kernel/continuity/embedding-local-provider.js'
import { createEmbeddingIndexCoordinator } from '../kernel/continuity/embedding-index-coordinator.js'
import { createStorageRetrievalReader } from '../kernel/continuity/storage-retrieval-reader.js'
import { createM3AssociationProvider } from '../kernel/continuity/association-provider.js'
import { M3_QUALITY_CONFIG, NEUTRAL_WORK_VIEW, sha256Hex, summarizeLatency } from './m3-embedding-quality-baseline.mjs'
import { createLocalReranker, HS_RERANK_MODEL_KEY, passageTextFromItem, semanticTextForQuery, HS_RERANK_REVISION } from './m3-reranker-stage3-engine.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const STAGE3_VERSION = 'm3-reranker-stage3-v1'
export const STAGE3_FREEZE_PATH = path.join(HERE, 'm3-reranker-stage3.freeze.json')
export const STAGE3_PROFILE_PATH = path.join(HERE, 'm3-reranker-stage3.profile.json')
const SPLITS = ['calibration', 'sealed']
const round = (x, p = 3) => (typeof x === 'number' && Number.isFinite(x) ? Number(x.toFixed(p)) : null)
const sha256Bytes = (b) => createHash('sha256').update(b).digest('hex')

export function loadFrozenCorpus(split, { freezePath = STAGE3_FREEZE_PATH, rootDir = path.dirname(HERE) } = {}) {
  if (!SPLITS.includes(split)) throw new Error('unknown split: ' + split)
  const freeze = JSON.parse(fs.readFileSync(freezePath, 'utf8')); const meta = freeze.sets?.[split]
  if (!meta || typeof meta.corpusPath !== 'string' || typeof meta.labelsPath !== 'string') throw new Error('freeze manifest missing split ' + split)
  const corpusFile = path.resolve(rootDir, meta.corpusPath); const corpusBytes = fs.readFileSync(corpusFile); const sha = sha256Bytes(corpusBytes)
  if (corpusBytes.length !== meta.corpusBytes || sha !== meta.corpusSha256) throw new Error('FROZEN_CORPUS_DIGEST_MISMATCH: ' + split)
  const corpus = JSON.parse(corpusBytes.toString('utf8'))
  if (!corpus || !Array.isArray(corpus.items) || !Array.isArray(corpus.queries) || typeof corpus.workspaceKey !== 'string') throw new Error('invalid frozen corpus shape')
  const ids = new Set(); for (const item of corpus.items) { if (typeof item.id !== 'string' || ids.has(item.id)) throw new Error('duplicate/invalid item id'); ids.add(item.id); for (const k of ['relevant', 'label', 'labels', 'answer', 'expected']) if (k in item) throw new Error('label leaked into corpus item') }
  for (const q of corpus.queries) { if (typeof q.id !== 'string' || typeof q.text !== 'string' || typeof q.category !== 'string') throw new Error('invalid query'); for (const k of ['relevant', 'label', 'labels', 'answer', 'expected']) if (k in q) throw new Error('label leaked into corpus query') }
  if (corpus.items.length !== meta.itemCount || corpus.queries.length !== meta.queryCount) throw new Error('frozen corpus counts mismatch')
  return { corpus, split, freeze: { path: freezePath, frozenAt: freeze.frozenAt, purpose: freeze.purpose, labelPolicy: freeze.labelPolicy, corpusSha256: sha, corpusBytes: corpusBytes.length, labelsSha256: meta.labelsSha256, labelsPath: meta.labelsPath, categoryCounts: meta.categoryCounts, positiveQueryCount: meta.positiveQueryCount, relevantPairCount: meta.relevantPairCount } }
}

export function loadFrozenLabels(split, { freezePath = STAGE3_FREEZE_PATH, rootDir = path.dirname(HERE) } = {}) {
  if (!SPLITS.includes(split)) throw new Error('unknown split: ' + split)
  const freeze = JSON.parse(fs.readFileSync(freezePath, 'utf8')); const meta = freeze.sets?.[split]
  if (!meta || typeof meta.labelsPath !== 'string') throw new Error('freeze manifest missing labels ' + split)
  const bytes = fs.readFileSync(path.resolve(rootDir, meta.labelsPath)); const sha = sha256Bytes(bytes)
  if (bytes.length !== meta.labelsBytes || sha !== meta.labelsSha256) throw new Error('FROZEN_LABELS_DIGEST_MISMATCH: ' + split)
  const parsed = JSON.parse(bytes.toString('utf8')); if (!parsed || parsed.schemaVersion !== 1 || !parsed.labels || typeof parsed.labels !== 'object' || Array.isArray(parsed.labels)) throw new Error('invalid frozen labels shape')
  return { split, labels: parsed, source: { path: meta.labelsPath, sha256: sha, bytes: bytes.length } }
}

function selectedIdsOf(response) {
  const ids = []
  for (const m of Array.isArray(response?.association) ? response.association : []) for (const ref of Array.isArray(m.itemRefs) ? m.itemRefs : []) { const id = typeof ref?.itemId === 'string' ? ref.itemId : null; if (id && !ids.includes(id)) ids.push(id) }
  return ids
}
function plain(value) { return value == null ? null : JSON.parse(JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? String(v) : v))) }
function responseRecord(response, elapsedMs, embedSamples, embedErrors, embedSamplesBefore, embedErrorsBefore) {
  const selectedIds = selectedIdsOf(response); const trace = plain(response?.trace || null)
  return { status: trace?.status || 'missing-trace', needRetrieval: trace?.needRetrieval ?? null, reason: trace?.reason ?? null, selectedIds, materialCount: Array.isArray(response?.association) ? response.association.length : 0, providerElapsedMs: round(elapsedMs), embedCalls: embedSamples.length - embedSamplesBefore, embedMs: embedSamples.slice(embedSamplesBefore).map((x) => round(x.ms)), embedErrors: embedErrors.slice(embedErrorsBefore), association: (Array.isArray(response?.association) ? response.association : []).map((m) => ({ materialId: m.materialId, provider: m.provider, itemRefs: m.itemRefs, text: typeof m.text === 'string' ? m.text : null })), trace }
}
function contextFor(dataDir, corpus, sessionId, threadId, text, index) {
  const handle = openM2ReadIndex(dataDir)
  try { return handle.withSnapshot((snap) => { const view = snap.ledger.getWorkView(threadId); return { payload: { agent: { id: sessionId, session: { id: sessionId, header: { cwd: corpus.workspaceKey } } }, messages: [{ id: 'u-rr3-' + index, role: 'user', content: [{ type: 'text', text }] }] }, sessionId, contextEpoch: 0, workspaceKey: corpus.workspaceKey, threadId, revisionId: view.revision_id, revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view } }) } finally { handle.close() }
}
function embedErrorDiagnostic(error) { return { name: error?.name || 'Error', code: error?.code || null, message: String(error?.message || error).slice(0, 300) } }

export async function captureDataset(options = {}) {
  const split = options.split || 'calibration'; const config = { ...M3_QUALITY_CONFIG, ...options }
  const runtimeDir = options.runtimeDir; const embeddingModelDir = options.embeddingModelDir; const rerankerModelDir = options.modelDir; const workRoot = options.workRoot; const outPath = options.out
  for (const [name, p] of Object.entries({ runtimeDir, embeddingModelDir, modelDir: rerankerModelDir, workRoot, out: outPath })) { if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('explicit absolute ' + name + ' required') }
  if (path.resolve(workRoot).slice(0, 2).toLowerCase() !== 'd:') throw new Error('workRoot must be on D drive for stage3 real capture')
  if (!fs.existsSync(workRoot) || !fs.statSync(workRoot).isDirectory()) throw new Error('workRoot must be an existing directory')
  if (options.profile) throw new Error('capture never reads a profile or labels; run scoring separately')
  const dataset = loadFrozenCorpus(split, options.rootDir ? { rootDir: options.rootDir } : undefined); const corpus = dataset.corpus
  const sessionId = 'sess-m3-reranker-' + split; const threadId = 'th_m3_reranker_' + split
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {}
  const wallStart = performance.now(); const createdAt = new Date().toISOString(); const procStart = process.memoryUsage(); const hostStart = { freeMemBytes: os.freemem(), totalMemBytes: os.totalmem() }
  const savedTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  let root = null; let runtime = null; let provider = null; let coordinator = null; let reader = null; let baselineHandle = null; let nativeHandle = null; let reranker = null; let result
  try {
    root = fs.mkdtempSync(path.join(workRoot, 'dsh-rr3-' + split + '-'))
    const tmpDir = path.join(root, 'tmp'); const dataDir = path.join(root, 'data'); const cacheDir = path.join(root, 'cache'); for (const d of [tmpDir, dataDir, cacheDir]) fs.mkdirSync(d, { recursive: true })
    process.env.TEMP = tmpDir; process.env.TMP = tmpDir; process.env.TMPDIR = tmpDir
    result = { schemaVersion: 1, kind: 'm3-reranker-stage3-capture', version: STAGE3_VERSION, split, status: 'running', createdAt, node: process.version, platform: process.platform, arch: process.arch, cpuModel: os.cpus()[0]?.model || null, logicalCpus: os.cpus().length, hostTotalMemBytes: hostStart.totalMemBytes, environment: { tempRedirectedToIsolatedDDrive: path.resolve(tmpDir).toLowerCase().startsWith('d:'), cacheDir, root, workRoot, runtimeDir, embeddingModelDir, rerankerModelDir, localOnly: true, note: 'all scratch data under an isolated mkdtemp below workRoot; removed in finally' }, dataset, approvedModel: { modelKey: HS_RERANK_MODEL_KEY, modelId: 'hindsight-ai/hs-rerank-1', revision: HS_RERANK_REVISION, purpose: 'research only; not bundled or wired into production' }, runConfig: { deadlineMs: config.deadlineMs, requestTimeoutMs: config.requestTimeoutMs, startupTimeoutMs: config.startupTimeoutMs, coordinatorTimeoutMs: config.coordinatorTimeoutMs }, timings: {}, records: [], labelUsage: 'capture reads only corpus + freeze manifest; labels are not read here' }
    onProgress('setup isolated SQLite + seed verified synthetic items'); const setupStart = performance.now()
    const db = openWriterConnection(primaryDbPath(dataDir)); try { migrateDatabase(db, { appliedBy: 'm3-reranker-stage3-capture', targetVersion: 2 }) } finally { db.close() }
    const runTag = root.replace(/[^A-Za-z0-9]/g, '').slice(-12); const generation = 'g-m3-rr3-' + runTag
    writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation, schemaVersion: 2 })
    runtime = await openEngramRuntime({ dataDir, actor: 'm3-reranker-stage3-capture', actorId: 'm3:reranker-stage3', processEpoch: 'mep_m3rr3_' + runTag })
    const stats = typeof runtime.stats === 'function' ? await runtime.stats() : null; result.store = { backend: 'sqlite', schemaVersion: stats?.schemaVersion ?? null, isolatedTempDirectory: true, generation }
    const fixtureAdaptations = []; const storedById = new Map()
    for (const item of corpus.items) {
      // Fixture-only M3 schema adapter: artifacts allow summary <= 300 UTF-16 units; decisions require statement.
      // Frozen corpus files are not modified. Raw reranker passages use the actually stored fields read back from upsert.
      let summary = item.summary ?? ''; let statement = typeof item.statement === 'string' && item.statement.trim() ? item.statement : null; const originalSummaryChars = summary.length
      if (item.itemKind === 'decision' && (statement === null || statement.trim() === '')) { statement = summary; fixtureAdaptations.push({ itemId: item.id, reason: 'decision-requires-statement', originalSummaryChars, storedSummaryChars: summary.length, statementChars: statement.length }) }
      if (summary.length > 300) { const tail = summary.slice(300); summary = summary.slice(0, 300); if (tail.trim()) statement = tail + (statement ? '\n' + statement : ''); fixtureAdaptations.push({ itemId: item.id, reason: 'summary-max-300-schema-limit-tail-preserved-in-statement', originalSummaryChars, storedSummaryChars: summary.length, statementChars: statement ? statement.length : 0 }) }
      const input = { itemId: item.id, itemKind: item.itemKind, scopeKey: corpus.workspaceKey, title: item.title, summary, locatorPath: 'synthetic-stage3/' + item.id + '.md', contentHash: sha256Hex('synthetic-stage3-artifact-bytes:' + item.id), verification: 'verified' }; if (statement !== null) input.statement = statement
      const up = await runtime.m3.items.upsert(input)
      storedById.set(item.id, { id: item.id, itemKind: up.item.itemKind, title: up.item.title, summary: up.item.summary ?? '', statement: up.item.statement ?? null, text: up.item.text ?? null })
    }
    result.artifactFixtureAdaptations = { note: 'Synthetic fixture seeded through real M3 schema; frozen corpus/labels bytes unchanged. Size/statement adaptations listed here; raw passage is built from stored artifact fields.', items: fixtureAdaptations }
    const T0 = new Date(Date.now() - 3600000).toISOString(); const T1 = new Date(Date.now() - 3500000).toISOString()
    await runtime.m2.startThread({ threadId, workspaceKey: corpus.workspaceKey, title: '日常任务协作', userText: '开始处理当前工作', view: structuredClone(NEUTRAL_WORK_VIEW), at: T0 })
    await runtime.m2.applyBinding({ sessionId, workspaceKey: corpus.workspaceKey, currentUserFact: { explicitThreadId: threadId }, at: T1 })
    result.timings.setupMs = round(performance.now() - setupStart)
    onProgress('opening explicit EmbeddingGemma provider'); const providerStart = performance.now()
    provider = await createLocalEmbeddingProvider({ runtimeDir, modelDir: embeddingModelDir, nodePath: process.execPath, requestTimeoutMs: config.requestTimeoutMs, startupTimeoutMs: config.startupTimeoutMs })
    result.timings.embeddingProviderCreateMs = round(performance.now() - providerStart)
    if (!provider.available) throw new Error('EMBEDDING_PROVIDER_UNAVAILABLE ' + JSON.stringify(provider.status()))
    const ps = provider.status(); result.embeddingAssets = { modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim, integrityVerifiedByProvider: Boolean(ps.integrity), providerSchemaVersion: ps.schemaVersion ?? null }
    coordinator = createEmbeddingIndexCoordinator({ runtime, dataDir, provider, timeoutMs: config.coordinatorTimeoutMs })
    onProgress('indexing verified artifacts'); const idxStart = performance.now(); const indexed = await coordinator.ensureIndexed(); result.timings.indexMs = round(performance.now() - idxStart)
    result.indexing = { state: indexed.state, available: indexed.available, lastScan: indexed.lastScan, lastError: indexed.lastError ?? null }
    if (indexed.state !== 'ready' || indexed.available !== true || !indexed.lastScan || indexed.lastScan.failed !== 0 || indexed.lastScan.remaining !== 0 || indexed.lastScan.embedded !== corpus.items.length) throw new Error('INDEX_NOT_READY ' + JSON.stringify(result.indexing))
    reader = createStorageRetrievalReader({ dataDir }); const embedSamples = []; const embedErrors = []
    const embeddingModels = { get modelId() { return provider.modelId }, get modelVersion() { return provider.modelVersion }, get dim() { return provider.dim }, get available() { return coordinator.models.available === true && provider.available === true }, get reason() { return coordinator.models.reason ?? null }, async embed(text, embedOptions) { const started = performance.now(); try { const vector = await coordinator.models.embed(text, embedOptions); embedSamples.push({ ms: performance.now() - started, inputChars: Array.from(String(text)).length }); return vector } catch (error) { embedErrors.push({ error: embedErrorDiagnostic(error), ms: performance.now() - started }); throw error } } }
    const plan = Object.freeze({ dense: 'auto', deadlineMs: config.deadlineMs }); baselineHandle = createM3AssociationProvider({ dataDir, reader, models: embeddingModels, plan, deadlineMs: config.deadlineMs })
    onProgress('loading approved local reranker (offline, cache inside D temp root)'); const rrStart = performance.now()
    reranker = await createLocalReranker({ runtimeDir, modelDir: rerankerModelDir, cacheDir }); result.rerankerLoad = reranker.load; result.timings.rerankerLoadMs = round(performance.now() - rrStart)
    const warm = await reranker.warmup(); result.rerankerWarmup = { ...warm, rawLogits: warm.rawLogits }; result.timings.rerankerWarmupMs = warm.totalMs; result.rssAfterRerankerLoadBytes = process.memoryUsage().rss
    const nativeModels = { get modelId() { return embeddingModels.modelId }, get modelVersion() { return embeddingModels.modelVersion }, get dim() { return embeddingModels.dim }, get available() { return embeddingModels.available }, get reason() { return embeddingModels.reason }, embed: embeddingModels.embed, rerank: reranker.rerank }
    nativeHandle = createM3AssociationProvider({ dataDir, reader, models: nativeModels, plan, deadlineMs: config.deadlineMs })
    const itemById = storedById; const semanticMismatches = []; const rawCacheAudit = []
    for (let index = 0; index < corpus.queries.length; index += 1) {
      const q = corpus.queries[index]; const ctx = contextFor(dataDir, corpus, sessionId, threadId, q.text, index)
      const e0 = embedSamples.length; const err0 = embedErrors.length; const bStart = performance.now(); onProgress('query ' + q.id + ' (' + (index + 1) + '/' + corpus.queries.length + ') baseline hybrid')
      const bResp = await baselineHandle.provider(ctx); const bRecord = responseRecord(bResp, performance.now() - bStart, embedSamples, embedErrors, e0, err0)
      const gate = Array.isArray(bRecord.trace?.gate) ? bRecord.trace.gate : []; const semanticText = semanticTextForQuery(q.text); const planMeta = bRecord.trace?.plan || {}
      if (Number.isFinite(planMeta.semanticChars) && planMeta.semanticChars !== Array.from(semanticText).length) semanticMismatches.push({ queryId: q.id, expectedChars: Array.from(semanticText).length, traceSemanticChars: planMeta.semanticChars })
      const rows = []
      if (gate.length) {
        const passages = gate.map((g) => { const it = itemById.get(g.itemId); if (!it) throw new Error('gate item not found: ' + g.itemId); return passageTextFromItem(it) })
        const scoreStart = performance.now(); const rawLogits = await reranker.scorePairs(semanticText, passages); const scoreMs = performance.now() - scoreStart
        for (let i = 0; i < gate.length; i += 1) { const g = gate[i]; rows.push({ itemId: g.itemId, rawLogit: rawLogits[i], rawProbabilityDiagnostic: 1 / (1 + Math.exp(-rawLogits[i])), denseCosine: g.signals?.denseCosine ?? null, lexicalCoverage: g.signals?.lexicalCoverage ?? null, lexicalMatchedTerms: g.signals?.lexicalMatchedTerms ?? null, gatePassed: g.passed, gateReason: g.reason, passageChars: Array.from(passages[i]).length }) }
        rawCacheAudit.push({ queryId: q.id, scoreMs: round(scoreMs), pairs: gate.length })
      }
      const rerankRecord = { status: 'ok', modelKey: reranker.modelKey, queryText: semanticText, semanticChars: Array.from(semanticText).length, rows }
      const nE = embedSamples.length; const nErr = embedErrors.length; const cacheHitsBefore = reranker.stats.cacheHits; const cacheMissesBefore = reranker.stats.cacheMisses; const nStart = performance.now(); onProgress('query ' + q.id + ' native M3 path with sigmoid(raw logit) adapter')
      const nResp = await nativeHandle.provider(ctx); const nativeRecord = responseRecord(nResp, performance.now() - nStart, embedSamples, embedErrors, nE, nErr); nativeRecord.rerankCacheHits = reranker.stats.cacheHits - cacheHitsBefore; nativeRecord.rerankCacheMisses = reranker.stats.cacheMisses - cacheMissesBefore
      result.records.push({ id: q.id, category: q.category, text: q.text, baseline: bRecord, rerank: rerankRecord, native: nativeRecord })
      onProgress(q.id + ' baseline=[' + bRecord.selectedIds.join(',') + '] native=[' + nativeRecord.selectedIds.join(',') + '] rawPairs=' + rows.length + ' nativeCacheMisses=' + nativeRecord.rerankCacheMisses)
    }
    if (semanticMismatches.length) throw new Error('SEMANTIC_TEXT_MISMATCH ' + JSON.stringify(semanticMismatches))
    const baseMs = result.records.map((r) => r.baseline.providerElapsedMs); const nativeMs = result.records.map((r) => r.native.providerElapsedMs); const rawMs = rawCacheAudit.map((x) => x.scoreMs); const rawPairs = rawCacheAudit.reduce((s, x) => s + x.pairs, 0)
    result.timings.totalWallMs = round(performance.now() - wallStart); result.latency = { baselineProviderMs: summarizeLatency(baseMs), nativeProviderMs: summarizeLatency(nativeMs), rerankRawBatchScoreMs: summarizeLatency(rawMs), rawBatchNotes: rawCacheAudit, baselineQueryEmbedMs: summarizeLatency(embedSamples.map((x) => x.ms)), baselineQueryEmbedCalls: embedSamples.length, rerankPairsUpperBoundScored: rawPairs, rerankerStats: { ...reranker.stats, batches: reranker.stats.batches.slice() }, note: 'Descriptive only on a shared host. native arm uses cached raw logits->sigmoid adapter; raw batch score is separately measured. Not an SLO.' }
    const psEnd = provider.status(); const csEnd = coordinator.status(); const memEnd = process.memoryUsage()
    result.resources = { processRssStartBytes: procStart.rss, processRssEndBytes: memEnd.rss, processRssDeltaBytes: memEnd.rss - procStart.rss, hostFreeMemStartBytes: hostStart.freeMemBytes, hostFreeMemEndBytes: os.freemem(), hostTotalMemBytes: hostStart.totalMemBytes, peakRssKb: process.resourceUsage().maxRSS, embeddingProviderStateBeforeClose: psEnd.state, embeddingProviderCounters: psEnd.counters || null, coordinatorScanCount: csEnd.scanCount ?? null, coordinatorWrittenCount: csEnd.writtenCount ?? null, rerankerCounters: { calls: reranker.stats.calls, pairs: reranker.stats.pairs, cacheMisses: reranker.stats.cacheMisses, cacheHits: reranker.stats.cacheHits, totalMs: reranker.stats.totalMs, tokenizeMs: reranker.stats.tokenizeMs, inferMs: reranker.stats.inferMs }, note: 'RSS is the Node harness including in-process reranker; EmbeddingGemma child RSS is not included.' }
    result.status = 'completed'; onProgress('capture completed'); return result
  } finally {
    try { if (baselineHandle && typeof baselineHandle.close === 'function') baselineHandle.close() } catch { /* best effort */ }
    try { if (nativeHandle && typeof nativeHandle.close === 'function') nativeHandle.close() } catch { /* best effort */ }
    try { if (reader && typeof reader.close === 'function') reader.close() } catch { /* best effort */ }
    try { if (coordinator && typeof coordinator.close === 'function') await coordinator.close() } catch { /* best effort */ }
    try { if (provider && typeof provider.close === 'function') await provider.close() } catch { /* best effort */ }
    try { if (reranker && typeof reranker.dispose === 'function') await reranker.dispose() } catch { /* best effort */ }
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch { /* best effort */ }
    const rssAfterClose = process.memoryUsage().rss; let removed = false
    if (root) { try { fs.rmSync(root, { recursive: true, force: true }); removed = !fs.existsSync(root) } catch { removed = false } }
    for (const k of ['TEMP', 'TMP', 'TMPDIR']) { if (savedTemp[k] === undefined) delete process.env[k]; else process.env[k] = savedTemp[k] }
    if (result) { result.cleanup = { isolatedRootRemoved: removed, root, tempEnvRestored: process.env.TEMP === savedTemp.TEMP && process.env.TMP === savedTemp.TMP && (process.env.TMPDIR ?? undefined) === savedTemp.TMPDIR, rssAfterCloseBytes: rssAfterClose } }
  }
}

export async function writeCapture(options = {}) {
  const result = await captureDataset(options); if (!result || result.status !== 'completed') throw new Error('capture did not complete')
  const out = options.out; fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(result, null, 2)); return { out, bytes: fs.statSync(out).size, sha256: sha256Bytes(fs.readFileSync(out)), result }
}

function parseArgs(argv) { const out = {}; for (let i = 0; i < argv.length; i += 1) { const a = argv[i]; if (a === '--split') out.split = argv[++i]; else if (a === '--runtime-dir') out.runtimeDir = argv[++i]; else if (a === '--model-dir') out.modelDir = argv[++i]; else if (a === '--embedding-model-dir') out.embeddingModelDir = argv[++i]; else if (a === '--work-root') out.workRoot = argv[++i]; else if (a === '--out') out.out = argv[++i]; else throw new Error('unknown argument: ' + a) } return out }
async function main() {
  const args = parseArgs(process.argv.slice(2)); if (!SPLITS.includes(args.split)) throw new Error('--split calibration|sealed required'); for (const k of ['runtimeDir', 'embeddingModelDir', 'modelDir', 'workRoot', 'out']) if (typeof args[k] !== 'string') throw new Error('missing --' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()))
  const done = await writeCapture({ ...args, onProgress: (m) => process.stderr.write('[rr3] ' + m + '\n') })
  process.stdout.write(JSON.stringify({ status: 'completed', split: args.split, out: done.out, bytes: done.bytes, sha256: done.sha256, timings: done.result.timings, embeddingAssets: done.result.embeddingAssets, rerankerLoadMs: done.result.timings.rerankerLoadMs, latency: { ...done.result.latency, rerankerStats: undefined, rawBatchNotes: undefined, nativeProviderMs: summarizeLatency(done.result.records.map((r) => r.native.providerElapsedMs)) }, cleanup: done.result.cleanup }, null, 2) + '\n')
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { process.stderr.write('RR3_CAPTURE_ERROR: ' + (e && e.stack || String(e)) + '\n'); process.exitCode = 1 })
