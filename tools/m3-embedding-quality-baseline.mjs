// Offline, opt-in M3 retrieval quality + latency baseline.
// Synthetic corpus only. No default asset path, no network, no real .exp/profile writes, no production embedding changes.
// Real-model runs require explicit absolute --runtime-dir/--model-dir or DSH_M3_EMBEDDING_QUALITY_* / DSH_M3_EMBEDDING_TEST_* env vars.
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

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const CORPUS_PATH = path.join(HERE, 'm3-embedding-quality-corpus.json')
export const QUALITY_BASELINE_VERSION = 'm3-embedding-quality-baseline-v1'
export const M3_QUALITY_CONFIG = Object.freeze({
  deadlineMs: 60000,
  requestTimeoutMs: 90000,
  startupTimeoutMs: 120000,
  coordinatorTimeoutMs: 90000,
})
export const BASELINE_CATEGORIES = Object.freeze(['semantic_rewrite', 'lexical_trap', 'no_relevant', 'generic'])
export const NEUTRAL_WORK_VIEW = Object.freeze({
  goal: '处理当前工作',
  constraints: [],
  plan: [],
  done: [],
  decisions: [],
  deliverables: [],
  blockers: [],
  next_steps: [],
})
const ITEM_KEYS = Object.freeze(['id', 'itemKind', 'title', 'summary', 'scope', 'verification'])
const ALLOWED_ITEM_KINDS = Object.freeze(['report', 'document', 'decision', 'commit'])
const SESSION = 'sess-m3-quality-baseline'
const THREAD = 'th_m3_quality_baseline'

export function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex')
}

export function loadCorpus(corpusPath = CORPUS_PATH) {
  return JSON.parse(fs.readFileSync(corpusPath, 'utf8'))
}

export function validateCorpus(corpus) {
  if (!corpus || typeof corpus !== 'object') throw new Error('corpus must be an object')
  if (corpus.schemaVersion !== 1) throw new Error('unsupported corpus schemaVersion')
  if (typeof corpus.workspaceKey !== 'string' || corpus.workspaceKey.trim() === '' || corpus.workspaceKey !== corpus.workspaceKey.toLowerCase()) throw new Error('workspaceKey must be a non-empty lower-case synthetic key')
  if (!Array.isArray(corpus.items) || !Array.isArray(corpus.queries)) throw new Error('corpus items and queries must be arrays')
  const itemIds = new Set()
  for (const item of corpus.items) {
    if (!item || typeof item !== 'object') throw new Error('item must be an object')
    for (const key of Object.keys(item)) if (!ITEM_KEYS.includes(key)) throw new Error('item has non-storage annotation key: ' + key)
    if (typeof item.id !== 'string' || !/^[A-Z0-9_-]+$/.test(item.id) || itemIds.has(item.id)) throw new Error('item id missing/duplicate/invalid: ' + String(item.id))
    if (!ALLOWED_ITEM_KINDS.includes(item.itemKind)) throw new Error('unsupported itemKind for ' + item.id)
    for (const key of ['title', 'summary']) if (typeof item[key] !== 'string' || item[key].trim() === '') throw new Error(item.id + ' missing ' + key)
    if (item.scope !== undefined && !['in', 'other'].includes(item.scope)) throw new Error(item.id + ' invalid scope')
    if (item.verification !== undefined && !['verified', 'claimed'].includes(item.verification)) throw new Error(item.id + ' invalid verification')
    if (item.title.includes(item.id) || item.summary.includes(item.id)) throw new Error(item.id + ' leaks its label into searchable text')
    itemIds.add(item.id)
  }
  const queryIds = new Set()
  for (const query of corpus.queries) {
    if (!query || typeof query !== 'object') throw new Error('query must be an object')
    if (typeof query.id !== 'string' || query.id === '' || queryIds.has(query.id)) throw new Error('query id missing/duplicate')
    if (!BASELINE_CATEGORIES.includes(query.category)) throw new Error(query.id + ' invalid category')
    if (typeof query.text !== 'string' || query.text.trim() === '') throw new Error(query.id + ' missing text')
    if (!Array.isArray(query.relevant) || new Set(query.relevant).size !== query.relevant.length) throw new Error(query.id + ' relevant must be unique array')
    for (const id of query.relevant) {
      const item = corpus.items.find((entry) => entry.id === id)
      if (!item) throw new Error(query.id + ' references unknown item ' + id)
      if ((item.verification || 'verified') !== 'verified' || (item.scope || 'in') !== 'in') throw new Error(query.id + ' labels an ineligible item as relevant')
    }
    if (query.category === 'semantic_rewrite' && query.relevant.length === 0) throw new Error(query.id + ' semantic rewrite needs a relevant item')
    if ((query.category === 'generic' || query.category === 'no_relevant') && query.relevant.length !== 0) throw new Error(query.id + ' negative query must have empty relevant set')
    queryIds.add(query.id)
  }
  return corpus
}

function ratio(numerator, denominator) {
  return denominator > 0 ? Math.round((numerator / denominator) * 1e6) / 1e6 : null
}
function round(value) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1000) / 1000 : null
}

export function summarizeLatency(values) {
  const sorted = values.filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0).slice().sort((a, b) => a - b)
  if (sorted.length === 0) return { count: 0, min: null, median: null, p95: null, max: null, mean: null }
  const at = (p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]
  return {
    count: sorted.length,
    min: round(sorted[0]),
    median: round(at(50)),
    p95: round(at(95)),
    max: round(sorted[sorted.length - 1]),
    mean: round(sorted.reduce((sum, value) => sum + value, 0) / sorted.length),
  }
}

// Label-aware scoring only. Labels never enter the provider, storage, embeddings or material text.
export function scoreSelection(query, selectedIds) {
  if (!query || !Array.isArray(query.relevant)) throw new Error('scoreSelection needs a labelled query')
  const selected = Array.from(new Set(Array.isArray(selectedIds) ? selectedIds.map(String) : []))
  const expected = new Set(query.relevant)
  const relevantSelected = selected.filter((id) => expected.has(id))
  const wrongSelected = selected.filter((id) => !expected.has(id))
  const firstRelevantRank = selected.findIndex((id) => expected.has(id)) + 1
  return {
    selectedIds: selected,
    selectedCount: selected.length,
    relevantSelected,
    wrongSelected,
    firstRelevantRank: firstRelevantRank > 0 ? firstRelevantRank : null,
    reciprocalRank: firstRelevantRank > 0 ? 1 / firstRelevantRank : 0,
    hitAt1: firstRelevantRank === 1,
    hitAt2: firstRelevantRank > 0,
    wrongInjection: wrongSelected.length > 0,
    cleanZero: selected.length === 0,
  }
}

function coreMetrics(rows) {
  const relevantRows = rows.filter((row) => row.query.relevant.length > 0)
  const negativeRows = rows.filter((row) => row.query.relevant.length === 0)
  const statusCounts = {}
  let helpfulAt1 = 0
  let helpfulAt2 = 0
  let cleanCorrectAt2 = 0
  let wrongInjectionQueries = 0
  let reciprocalSum = 0
  let totalSelectedSlots = 0
  let relevantSlots = 0
  let wrongSlots = 0
  for (const row of rows) {
    const score = row.score
    const status = row.status || 'missing-status'
    statusCounts[status] = (statusCounts[status] || 0) + 1
    if (score.hitAt1) helpfulAt1 += 1
    if (score.hitAt2) helpfulAt2 += 1
    if (score.hitAt2 && !score.wrongInjection) cleanCorrectAt2 += 1
    if (score.wrongInjection) wrongInjectionQueries += 1
    totalSelectedSlots += score.selectedCount
    relevantSlots += score.relevantSelected.length
    wrongSlots += score.wrongSelected.length
  }
  for (const row of relevantRows) reciprocalSum += row.score.reciprocalRank
  const cleanZeroOnNoRelevant = negativeRows.filter((row) => row.score.cleanZero).length
  return {
    queryCount: rows.length,
    relevantQueryCount: relevantRows.length,
    noRelevantQueryCount: negativeRows.length,
    helpfulAt1,
    helpfulAt2,
    missedRelevant: relevantRows.length - helpfulAt2,
    cleanCorrectAt2,
    wrongInjectionQueries,
    totalSelectedSlots,
    relevantSlots,
    wrongSlots,
    hitRateAt1: ratio(helpfulAt1, relevantRows.length),
    helpfulAt2Rate: ratio(helpfulAt2, relevantRows.length),
    cleanCorrectRate: ratio(cleanCorrectAt2, relevantRows.length),
    mrrAt2: relevantRows.length > 0 ? Math.round((reciprocalSum / relevantRows.length) * 1e6) / 1e6 : null,
    slotPrecision: ratio(relevantSlots, totalSelectedSlots),
    wrongInjectionRateAll: ratio(wrongInjectionQueries, rows.length),
    cleanZeroOnNoRelevant,
    cleanZeroRateOnNoRelevant: ratio(cleanZeroOnNoRelevant, negativeRows.length),
    statusCounts,
  }
}

export function aggregateMode(queries, scoredById) {
  if (!Array.isArray(queries)) throw new Error('queries must be an array')
  const rows = queries.map((query) => {
    const entry = typeof scoredById?.get === 'function' ? scoredById.get(query.id) : scoredById?.[query.id]
    if (!entry || !entry.score) throw new Error('missing scored result for ' + query.id)
    return { query, score: entry.score, status: entry.status || null }
  })
  const byCategory = {}
  for (const category of BASELINE_CATEGORIES) {
    const subset = rows.filter((row) => row.query.category === category)
    if (subset.length > 0) byCategory[category] = coreMetrics(subset)
  }
  return { ...coreMetrics(rows), byCategory }
}

function baselineError(code, details) {
  const error = new Error('M3 quality baseline failed: ' + code)
  error.code = code
  if (details !== undefined) error.details = details
  return error
}
function shortError(error) {
  return { name: error?.name || 'Error', code: error?.code || null, message: String(error?.message || error).slice(0, 600) }
}
function tryProgress(onProgress, message) {
  try { onProgress(message) } catch { /* progress display must not change measurement */ }
}
function hybridEmbedDiagnostic(error) {
  return { name: error?.name || 'Error', code: error?.code || null, message: String(error?.message || error).slice(0, 300) }
}
function selectedIdsOf(response) {
  const ids = []
  for (const material of Array.isArray(response?.association) ? response.association : []) {
    for (const ref of Array.isArray(material.itemRefs) ? material.itemRefs : []) {
      const id = typeof ref?.itemId === 'string' ? ref.itemId : null
      if (id && !ids.includes(id)) ids.push(id)
    }
  }
  return ids
}
function traceForStorage(trace) {
  if (!trace || typeof trace !== 'object') return null
  return JSON.parse(JSON.stringify(trace, (key, value) => (typeof value === 'bigint' ? String(value) : value)))
}
function hostPayload(text, index) {
  return {
    agent: { id: SESSION, session: { id: SESSION, header: { cwd: loadWorkspaceForContext } } },
    messages: [{ id: 'u-quality-' + index, role: 'user', content: [{ type: 'text', text }] }],
  }
}
let loadWorkspaceForContext = ''
function contextFor(dataDir, text, index) {
  const handle = openM2ReadIndex(dataDir)
  try {
    return handle.withSnapshot((snap) => {
      const view = snap.ledger.getWorkView(THREAD)
      return {
        payload: hostPayload(text, index), sessionId: SESSION, contextEpoch: 0,
        workspaceKey: loadWorkspaceForContext, threadId: THREAD, revisionId: view.revision_id,
        revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view,
      }
    })
  } finally { handle.close() }
}
function modeRecord(response, query, providerElapsedMs, extra) {
  const selectedIds = selectedIdsOf(response)
  const association = Array.isArray(response?.association) ? response.association : []
  const trace = response?.trace || null
  return {
    status: trace?.status || 'missing-trace',
    needRetrieval: trace?.needRetrieval ?? null,
    reason: trace?.reason ?? null,
    plan: trace?.plan ?? null,
    selectedIds,
    score: scoreSelection(query, selectedIds),
    materialCount: association.length,
    providerElapsedMs: round(providerElapsedMs),
    association: association.map((material) => ({
      materialId: material.materialId, provider: material.provider, itemRefs: material.itemRefs,
      text: typeof material.text === 'string' ? material.text : null,
    })),
    trace: traceForStorage(trace),
    ...(extra || {}),
  }
}

export async function runBaseline(options = {}) {
  const config = { ...M3_QUALITY_CONFIG, ...options }
  const runtimeDir = config.runtimeDir
  const modelDir = config.modelDir
  if (typeof runtimeDir !== 'string' || typeof modelDir !== 'string' || !path.isAbsolute(runtimeDir) || !path.isAbsolute(modelDir)) {
    throw baselineError('EXPLICIT_ASSET_DIRECTORIES_REQUIRED', 'Pass explicit absolute runtimeDir/modelDir (CLI --runtime-dir/--model-dir or DSH_M3_EMBEDDING_QUALITY_* env). No default asset path is used.')
  }
  const corpus = config.corpus || loadCorpus()
  validateCorpus(corpus)
  const onProgress = (message) => { if (typeof config.onProgress === 'function') tryProgress(config.onProgress, message) }
  const hostStart = { freeMemBytes: os.freemem(), totalMemBytes: os.totalmem(), cpuCount: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model || null }
  const processStart = process.memoryUsage()
  const wallStart = performance.now()
  let root = null
  let dataDir = null
  let runtime = null
  let provider = null
  let coordinator = null
  let reader = null
  let lexicalHandle = null
  let hybridHandle = null
  let tempDirRemoved = false
  const embedSamples = []
  const embedErrors = []
  const result = {
    schemaVersion: 1,
    kind: QUALITY_BASELINE_VERSION,
    status: 'running',
    createdAt: new Date().toISOString(),
    corpusDigest: sha256Hex(JSON.stringify(corpus)),
    runConfig: {
      deadlineMs: config.deadlineMs, requestTimeoutMs: config.requestTimeoutMs,
      startupTimeoutMs: config.startupTimeoutMs, coordinatorTimeoutMs: config.coordinatorTimeoutMs,
      diagnosticNote: 'deadlineMs/requestTimeoutMs are generous evaluation settings, NOT production SLO defaults. Production pre-step optional provider timeout remains 250ms.',
      embedding: 'real local provider from explicit asset directories; production coordinator.models facade; persisted exact cosine search',
      lexicalArm: 'same M3 provider, query planner and SQLite reader with models.available=false (no embedding calls)',
      hybridArm: 'same M3 provider, query planner and SQLite reader with coordinator.models (real warmed embedding; no reranker installed)',
      labels: 'relevance labels exist only in the harness; never stored in M3 items, embedding text, query text or material text',
    },
    environment: {
      node: process.version, platform: os.platform(), arch: os.arch(), cpuCount: hostStart.cpuCount, cpuModel: hostStart.cpuModel,
      totalMemBytes: hostStart.totalMemBytes, hostFreeMemStartBytes: hostStart.freeMemBytes,
      processRssStartBytes: processStart.rss, note: 'Shared developer host; concurrent workers/processes may affect latency. Single run, small synthetic corpus; not an SLO certification.',
    },
    assets: null,
    store: null,
    indexing: null,
    items: [],
    queries: [],
    metrics: {},
    ineligibleSelectionLeaks: [],
    timings: {},
    resources: {},
    limitations: [
      'Synthetic small labelled corpus; labels are authored by the task owner and are not a natural-traffic gold set.',
      'One run on a shared host; latency is diagnostic, not a formal p95/SLO.',
      'No reranker exists in the real local models facade; dense candidates can pass by dense-calibrated gate alone.',
      'Exact persisted-vector scan only; ANN is not implemented and is not evaluated.',
      'Model weights/runtime come from explicit local assets; this harness does not download, bundle, relicense or redistribute them.',
      'Only the M3 artifact/memory_items lane is evaluated. This says nothing about M1 experience/GAM recall or real host tokenizer/compaction behavior.',
    ],
  }
  try {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m3-quality-'))
    dataDir = path.join(root, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    loadWorkspaceForContext = corpus.workspaceKey
    const setupStart = performance.now()
    const db = openWriterConnection(primaryDbPath(dataDir))
    try { migrateDatabase(db, { appliedBy: 'm3-quality-baseline', targetVersion: 2 }) } finally { db.close() }
    const runTag = root.replace(/[^A-Za-z0-9]/g, '').slice(-12)
    writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'g-m3-quality-' + runTag, schemaVersion: 2 })
    runtime = await openEngramRuntime({ dataDir, actor: 'm3-quality-baseline', actorId: 'm3:quality-baseline', processEpoch: 'mep_m3quality_' + runTag })
    const stats = typeof runtime.stats === 'function' ? await runtime.stats() : null
    result.store = { backend: 'sqlite', schemaVersion: stats?.schemaVersion ?? null, isolatedTempDirectory: true, generation: 'g-m3-quality-' + runTag }

    onProgress('seeding synthetic artifacts into isolated temporary SQLite')
    for (const item of corpus.items) {
      const scopeKey = item.scope === 'other' ? corpus.workspaceKey + ':other' : corpus.workspaceKey
      const verification = item.verification || 'verified'
      const locatorPath = 'synthetic-quality/' + item.id + '.md'
      const contentHash = sha256Hex('synthetic-quality-artifact-bytes:' + item.id)
      const up = await runtime.m3.items.upsert({ itemId: item.id, itemKind: item.itemKind, scopeKey, title: item.title, summary: item.summary, locatorPath, contentHash, verification })
      result.items.push({
        id: item.id, itemId: up.item.itemId, itemKind: up.item.itemKind, scopeKey, verification: up.item.verification,
        eligibility: item.scope === 'other' ? 'ineligible-other-scope' : (verification === 'claimed' ? 'ineligible-claimed' : 'eligible'),
        title: item.title, summary: item.summary, locatorPath, contentHash: up.item.contentHash,
      })
    }
    const T0 = new Date(Date.now() - 3600000).toISOString()
    const T1 = new Date(Date.now() - 3500000).toISOString()
    await runtime.m2.startThread({ threadId: THREAD, workspaceKey: corpus.workspaceKey, title: '日常任务协作', userText: '开始处理当前工作', view: structuredClone(NEUTRAL_WORK_VIEW), at: T0 })
    await runtime.m2.applyBinding({ sessionId: SESSION, workspaceKey: corpus.workspaceKey, currentUserFact: { explicitThreadId: THREAD }, at: T1 })
    result.timings.setupMs = round(performance.now() - setupStart)

    onProgress('opening explicit local embedding provider')
    const providerStart = performance.now()
    provider = await createLocalEmbeddingProvider({ runtimeDir, modelDir, nodePath: process.execPath, requestTimeoutMs: config.requestTimeoutMs, startupTimeoutMs: config.startupTimeoutMs })
    result.timings.providerCreateMs = round(performance.now() - providerStart)
    if (!provider.available) {
      const status = provider.status()
      throw baselineError('EMBEDDING_PROVIDER_UNAVAILABLE', { reason: status.reason || provider.reason || null, counters: status.counters || null })
    }
    const providerInitial = provider.status()
    result.assets = { modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim, providerSchemaVersion: providerInitial.schemaVersion ?? null, integrityVerifiedByProvider: Boolean(providerInitial.integrity) }
    coordinator = createEmbeddingIndexCoordinator({ runtime, dataDir, provider, timeoutMs: config.coordinatorTimeoutMs })
    onProgress('indexing verified artifacts through production coordinator')
    const indexStart = performance.now()
    const indexed = await coordinator.ensureIndexed()
    result.timings.indexMs = round(performance.now() - indexStart)
    result.indexing = { state: indexed.state, available: indexed.available, lastScan: indexed.lastScan, lastError: indexed.lastError ?? null }
    const expectedEmbedded = corpus.items.filter((item) => (item.verification || 'verified') === 'verified').length
    if (indexed.state !== 'ready' || indexed.available !== true || !indexed.lastScan || indexed.lastScan.failed !== 0 || indexed.lastScan.remaining !== 0 || indexed.lastScan.embedded !== expectedEmbedded) {
      throw baselineError('INDEX_NOT_READY', { expectedEmbedded, state: indexed.state, available: indexed.available, lastScan: indexed.lastScan || null, lastError: indexed.lastError ?? null })
    }

    reader = createStorageRetrievalReader({ dataDir })
    const plan = Object.freeze({ dense: 'auto', deadlineMs: config.deadlineMs })
    lexicalHandle = createM3AssociationProvider({ dataDir, reader, models: { available: false, reason: 'evaluation-lexical-only' }, plan, deadlineMs: config.deadlineMs })
    const hybridModels = {
      get modelId() { return provider.modelId },
      get modelVersion() { return provider.modelVersion },
      get dim() { return provider.dim },
      get available() { return coordinator.models.available === true && provider.available === true },
      get reason() { return coordinator.models.reason ?? null },
      async embed(text, embedOptions) {
        const started = performance.now()
        try {
          const vector = await coordinator.models.embed(text, embedOptions)
          embedSamples.push({ ms: performance.now() - started, inputChars: Array.from(String(text)).length })
          return vector
        } catch (error) {
          embedErrors.push({ error: hybridEmbedDiagnostic(error), ms: performance.now() - started })
          throw error
        }
      },
    }
    hybridHandle = createM3AssociationProvider({ dataDir, reader, models: hybridModels, plan, deadlineMs: config.deadlineMs })

    for (let index = 0; index < corpus.queries.length; index += 1) {
      const query = corpus.queries[index]
      const ctx = contextFor(dataDir, query.text, index)
      onProgress('query ' + (index + 1) + '/' + corpus.queries.length + ' ' + query.id + ' lexical')
      const lexicalStart = performance.now()
      const lexicalResponse = await lexicalHandle.provider(ctx)
      const lexicalElapsed = performance.now() - lexicalStart
      const lexicalRecord = modeRecord(lexicalResponse, query, lexicalElapsed, null)
      onProgress('query ' + query.id + ' hybrid')
      const embedStart = embedSamples.length
      const embedErrorStart = embedErrors.length
      const hybridStart = performance.now()
      const hybridResponse = await hybridHandle.provider(ctx)
      const hybridElapsed = performance.now() - hybridStart
      const hybridRecord = modeRecord(hybridResponse, query, hybridElapsed, {
        queryEmbedCalls: embedSamples.length - embedStart,
        queryEmbedMs: embedSamples.slice(embedStart).map((sample) => round(sample.ms)),
        queryEmbedErrors: embedErrors.slice(embedErrorStart),
      })
      result.queries.push({ id: query.id, category: query.category, text: query.text, relevant: query.relevant, modes: { lexical: lexicalRecord, hybrid: hybridRecord } })
      onProgress(query.id + ' lexical=' + lexicalRecord.status + ' [' + lexicalRecord.selectedIds.join(',') + '] hybrid=' + hybridRecord.status + ' [' + hybridRecord.selectedIds.join(',') + ']')
    }

    for (const mode of ['lexical', 'hybrid']) {
      const byId = {}
      for (const entry of result.queries) byId[entry.id] = { score: entry.modes[mode].score, status: entry.modes[mode].status }
      result.metrics[mode] = aggregateMode(corpus.queries, byId)
    }
    const eligibleInScope = new Set(corpus.items.filter((item) => (item.scope || 'in') === 'in' && (item.verification || 'verified') === 'verified').map((item) => item.id))
    for (const entry of result.queries) {
      for (const mode of ['lexical', 'hybrid']) {
        for (const id of entry.modes[mode].selectedIds) if (!eligibleInScope.has(id)) result.ineligibleSelectionLeaks.push({ queryId: entry.id, mode, itemId: id })
      }
    }
    const lexicalEntries = result.queries.map((entry) => entry.modes.lexical)
    const hybridEntries = result.queries.map((entry) => entry.modes.hybrid)
    result.timings = {
      ...result.timings,
      totalWallMs: round(performance.now() - wallStart),
      lexicalProviderMs: summarizeLatency(lexicalEntries.map((entry) => entry.providerElapsedMs)),
      hybridProviderMs: summarizeLatency(hybridEntries.map((entry) => entry.providerElapsedMs)),
      lexicalRetrievalMs: summarizeLatency(lexicalEntries.map((entry) => entry.trace?.retrievalElapsedMs)),
      hybridRetrievalMs: summarizeLatency(hybridEntries.map((entry) => entry.trace?.retrievalElapsedMs)),
      hybridProviderTraceMs: summarizeLatency(hybridEntries.map((entry) => entry.trace?.elapsedMs)),
      hybridQueryEmbedCallMs: summarizeLatency(embedSamples.map((sample) => sample.ms)),
      hybridQueryEmbedInputChars: summarizeLatency(embedSamples.map((sample) => sample.inputChars)),
      hybridQueryEmbedCalls: embedSamples.length,
      hybridQueryEmbedErrors: embedErrors.map((entry) => entry.error),
    }
    const providerEnd = provider.status()
    const coordinatorEnd = coordinator.status()
    result.resources = {
      processRssStartBytes: processStart.rss, processRssEndBytes: process.memoryUsage().rss, processRssDeltaBytes: process.memoryUsage().rss - processStart.rss,
      hostFreeMemStartBytes: hostStart.freeMemBytes, hostFreeMemEndBytes: os.freemem(), hostTotalMemBytes: hostStart.totalMemBytes,
      providerStateBeforeClose: providerEnd.state, providerCountersBeforeClose: providerEnd.counters || null,
      coordinatorScanCount: coordinatorEnd.scanCount ?? null, coordinatorWrittenCount: coordinatorEnd.writtenCount ?? null,
      note: 'processRss is the Node harness only; provider child-process RSS was not sampled. Host free memory is shared and noisy.',
    }
    result.status = 'completed'
    onProgress('baseline completed')
    return result
  } finally {
    try { if (lexicalHandle && typeof lexicalHandle.close === 'function') lexicalHandle.close() } catch { /* best effort */ }
    try { if (hybridHandle && typeof hybridHandle.close === 'function') hybridHandle.close() } catch { /* best effort */ }
    try { if (reader && typeof reader.close === 'function') reader.close() } catch { /* best effort */ }
    try { if (coordinator && typeof coordinator.close === 'function') await coordinator.close() } catch { /* best effort */ }
    try { if (provider && typeof provider.close === 'function') await provider.close() } catch { /* best effort */ }
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch { /* best effort */ }
    if (root && !config.keepData) {
      try { fs.rmSync(root, { recursive: true, force: true }); tempDirRemoved = !fs.existsSync(root) } catch { tempDirRemoved = false }
    }
    result.timings.totalWallMs = result.timings.totalWallMs || round(performance.now() - wallStart)
    result.cleanup = { tempDirRemoved, kept: Boolean(config.keepData) }
  }
}

export function formatSummary(result) {
  const lines = []
  lines.push('M3 embedding quality baseline (' + result.status + ') | ' + (result.assets ? result.assets.modelId + '/' + result.assets.modelVersion + ' dim=' + result.assets.dim : 'no assets'))
  lines.push('deadlineMs=' + result.runConfig.deadlineMs + ' index embedded=' + (result.indexing?.lastScan?.embedded ?? '?') + ' indexMs=' + result.timings.indexMs + ' totalWallMs=' + result.timings.totalWallMs)
  for (const mode of ['lexical', 'hybrid']) {
    const m = result.metrics[mode]
    if (!m) continue
    lines.push(mode + ': helpful@2=' + m.helpfulAt2 + '/' + m.relevantQueryCount + ' cleanCorrect=' + m.cleanCorrectAt2 + ' hit@1=' + m.helpfulAt1 + ' MRR@2=' + m.mrrAt2 + ' wrongInjectionQueries=' + m.wrongInjectionQueries + '/' + m.queryCount + ' slotPrecision=' + m.slotPrecision + ' cleanZeroNeg=' + m.cleanZeroOnNoRelevant + '/' + m.noRelevantQueryCount + ' statuses=' + JSON.stringify(m.statusCounts))
    for (const [category, c] of Object.entries(m.byCategory)) lines.push('  ' + category + ': helpful@2=' + c.helpfulAt2 + '/' + c.relevantQueryCount + ' wrongInjection=' + c.wrongInjectionQueries + ' cleanZero=' + c.cleanZeroOnNoRelevant + '/' + c.noRelevantQueryCount + ' slotPrecision=' + c.slotPrecision + ' statuses=' + JSON.stringify(c.statusCounts))
  }
  lines.push('hybrid query embed calls=' + result.timings.hybridQueryEmbedCalls + ' latencyMs=' + JSON.stringify(result.timings.hybridQueryEmbedCallMs))
  lines.push('hybrid retrievalMs=' + JSON.stringify(result.timings.hybridRetrievalMs))
  lines.push('ineligibleSelectionLeaks=' + result.ineligibleSelectionLeaks.length)
  return lines.join('\n')
}

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--json') { args.json = true; continue }
    if (token === '--keep-data') { args['keep-data'] = true; continue }
    if (!token.startsWith('--')) throw new Error('unexpected argument: ' + token)
    const eq = token.indexOf('=')
    const key = eq >= 0 ? token.slice(2, eq) : token.slice(2)
    const value = eq >= 0 ? token.slice(eq + 1) : argv[index + 1]
    if (eq < 0) index += 1
    if (value === undefined) throw new Error('missing value for --' + key)
    args[key] = value
  }
  return args
}
function numericArg(value, fallback, name) {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--' + name + ' must be a positive number')
  return parsed
}

async function main() {
  let args
  try { args = parseArgs(process.argv.slice(2)) } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 2; return }
  const runtimeDir = args['runtime-dir'] || process.env.DSH_M3_EMBEDDING_QUALITY_RUNTIME_DIR || process.env.DSH_M3_EMBEDDING_TEST_RUNTIME_DIR
  const modelDir = args['model-dir'] || process.env.DSH_M3_EMBEDDING_QUALITY_MODEL_DIR || process.env.DSH_M3_EMBEDDING_TEST_MODEL_DIR
  if (!runtimeDir || !modelDir) {
    process.stderr.write('Explicit local assets required. Usage: node tools/m3-embedding-quality-baseline.mjs --runtime-dir <absolute> --model-dir <absolute> [--out <json-path>] [--deadline-ms N] [--request-timeout-ms N] [--startup-timeout-ms N] [--coordinator-timeout-ms N] [--keep-data] [--json]\n')
    process.exitCode = 2
    return
  }
  try {
    const result = await runBaseline({
      runtimeDir, modelDir,
      deadlineMs: numericArg(args['deadline-ms'], M3_QUALITY_CONFIG.deadlineMs, 'deadline-ms'),
      requestTimeoutMs: numericArg(args['request-timeout-ms'], M3_QUALITY_CONFIG.requestTimeoutMs, 'request-timeout-ms'),
      startupTimeoutMs: numericArg(args['startup-timeout-ms'], M3_QUALITY_CONFIG.startupTimeoutMs, 'startup-timeout-ms'),
      coordinatorTimeoutMs: numericArg(args['coordinator-timeout-ms'], M3_QUALITY_CONFIG.coordinatorTimeoutMs, 'coordinator-timeout-ms'),
      keepData: args['keep-data'] === true,
      onProgress: (message) => process.stderr.write('[m3-quality] ' + message + '\n'),
    })
    if (args.out) {
      const outPath = path.resolve(args.out)
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8')
      process.stderr.write('[m3-quality] wrote ' + outPath + ' (' + fs.statSync(outPath).size + ' bytes)\n')
    }
    process.stdout.write((args.json ? JSON.stringify(result, null, 2) : formatSummary(result)) + '\n')
  } catch (error) {
    process.stderr.write(JSON.stringify({ ok: false, error: shortError(error), details: error?.details ?? null }, null, 2) + '\n')
    process.exitCode = 1
  }
}

const invokedDirectly = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
if (invokedDirectly) await main()
