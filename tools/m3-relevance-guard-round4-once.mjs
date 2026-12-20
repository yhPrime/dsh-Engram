// One-shot locked round4 real evaluation for the default-off M3 dense-support guard.
// Research harness only. It does not modify guard/policy/profile/prompts or call any model API.
// capture: reads frozen corpus + freeze metadata ONLY, never labels, and refuses an existing output.
// score: run only after predictions.json exists; reads labels at that point.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, primaryDbPath, PRIMARY_DB_FILENAME } from '../kernel/persistence/index.js'
import { openEngramRuntime } from '../kernel/persistence/engram-runtime.js'
import { openM2ReadIndex } from '../kernel/persistence/m2-read-index.js'
import { createLocalEmbeddingProvider } from '../kernel/continuity/embedding-local-provider.js'
import { createEmbeddingIndexCoordinator } from '../kernel/continuity/embedding-index-coordinator.js'
import { createStorageRetrievalReader } from '../kernel/continuity/storage-retrieval-reader.js'
import { createM3AssociationProvider } from '../kernel/continuity/association-provider.js'
import { applyRerankerPolicy, validateRerankPolicy } from '../kernel/continuity/relevance-reranker-policy.js'
import { createM3RelevanceGuard, M3_RELEVANCE_GUARD_VERSION } from '../kernel/continuity/m3-relevance-guard.js'
import { M3_QUALITY_CONFIG, NEUTRAL_WORK_VIEW, sha256Hex, summarizeLatency } from './m3-embedding-quality-baseline.mjs'
import { scoreIds, aggregateRows } from './m3-reranker-stage3-eval.mjs'
import { createLocalReranker, HS_RERANK_MODEL_KEY, passageTextFromItem, semanticTextForQuery, HS_RERANK_REVISION } from './m3-reranker-stage3-engine.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.dirname(HERE)
const ONCE_VERSION = 'm3-relevance-guard-round4-once-v1'
const FREEZE_SHA = '839ab626219dd800894b656caaa879f4549ffde1e4c0faa5cd8be634bf9947cd'
const CORPUS_SHA = 'a7bf7abc008b50df74ba9f7509493b6624449c09839930d2f74b7068cf785deb'
const LABELS_SHA = '6787e03db5ba2399181af083a3a0803ddfb4ebe6c67d470add0b2f1bd20312b6'
const GUARD_SHA = 'e6a0077afaa1336aec180a3de34f39232afb910e289af63e55f02a15ac31e65d'
const FROZEN_THRESHOLD = 0.70
const CATEGORIES = ['semantic_rewrite', 'lexical_trap', 'multilingual', 'long_passage', 'no_relevant', 'generic']
const round = (x, p = 3) => (typeof x === 'number' && Number.isFinite(x) ? Number(x.toFixed(p)) : null)
const sha256Bytes = (b) => createHash('sha256').update(b).digest('hex')
const digestFile = (p) => sha256Bytes(fs.readFileSync(p))
const plain = (v) => v == null ? null : JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : x)))

function underDTmp(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p)) return false
  const norm = path.resolve(p).toLowerCase()
  return norm.startsWith(path.resolve('D:/DSH-data/tmp').toLowerCase() + path.sep)
}
function loadCorpusNoLabels() {
  const freezePath = path.join(HERE, 'm3-retrieval-safety-round4.freeze.json')
  const fb = fs.readFileSync(freezePath)
  if (sha256Bytes(fb) !== FREEZE_SHA) throw new Error('ROUND4_FREEZE_DIGEST_MISMATCH')
  const freeze = JSON.parse(fb.toString('utf8'))
  if (freeze.schemaVersion !== 1 || freeze.itemCount !== 50 || freeze.queryCount !== 46 || freeze.corpusSha256 !== CORPUS_SHA || freeze.labelsSha256 !== LABELS_SHA) throw new Error('ROUND4_FREEZE_SCHEMA_MISMATCH')
  const corpusPath = path.join(HERE, 'm3-retrieval-safety-round4.corpus.json')
  const cb = fs.readFileSync(corpusPath)
  const csha = sha256Bytes(cb)
  if (csha !== CORPUS_SHA || csha !== freeze.corpusSha256) throw new Error('ROUND4_CORPUS_DIGEST_MISMATCH')
  const corpus = JSON.parse(cb.toString('utf8'))
  if (corpus.schemaVersion !== 1 || !Array.isArray(corpus.items) || !Array.isArray(corpus.queries) || typeof corpus.workspaceKey !== 'string') throw new Error('ROUND4_CORPUS_SCHEMA_MISMATCH')
  const itemIds = new Set(); const kindCounts = {}
  for (const item of corpus.items) {
    if (!item || typeof item.id !== 'string' || itemIds.has(item.id) || typeof item.itemKind !== 'string' || typeof item.title !== 'string' || typeof item.summary !== 'string') throw new Error('ROUND4_ITEM_SCHEMA_MISMATCH')
    for (const k of ['relevant', 'label', 'labels', 'answer', 'expected']) if (k in item) throw new Error('ROUND4_LABEL_LEAK_IN_CORPUS_ITEM')
    itemIds.add(item.id); kindCounts[item.itemKind] = (kindCounts[item.itemKind] || 0) + 1
  }
  const qids = new Set(); const categoryCounts = {}
  for (const q of corpus.queries) {
    if (!q || typeof q.id !== 'string' || qids.has(q.id) || typeof q.text !== 'string' || !CATEGORIES.includes(q.category)) throw new Error('ROUND4_QUERY_SCHEMA_MISMATCH')
    for (const k of ['relevant', 'label', 'labels', 'answer', 'expected']) if (k in q) throw new Error('ROUND4_LABEL_LEAK_IN_CORPUS_QUERY')
    qids.add(q.id); categoryCounts[q.category] = (categoryCounts[q.category] || 0) + 1
  }
  if (corpus.items.length !== 50 || corpus.queries.length !== 46) throw new Error('ROUND4_COUNTS_MISMATCH')
  for (const k of CATEGORIES) if (categoryCounts[k] !== freeze.labelCounts[k]) throw new Error('ROUND4_CATEGORY_COUNTS_MISMATCH ' + k)
  for (const k of Object.keys(freeze.itemKindCounts)) if (kindCounts[k] !== freeze.itemKindCounts[k]) throw new Error('ROUND4_KIND_COUNTS_MISMATCH ' + k)
  return { corpus, freezePath, freezeSha256: sha256Bytes(fb), freezeBytes: fb.length, freeze, corpusPath, corpusSha256: csha, corpusBytes: cb.length }
}

function selectedIdsOf(response) {
  const ids = []
  for (const m of Array.isArray(response?.association) ? response.association : []) for (const ref of Array.isArray(m.itemRefs) ? m.itemRefs : []) { const id = typeof ref?.itemId === 'string' ? ref.itemId : null; if (id && !ids.includes(id)) ids.push(id) }
  return ids
}
function responseRecord(response, elapsedMs) {
  const selectedIds = selectedIdsOf(response); const trace = plain(response?.trace || null)
  return { status: trace?.status || 'missing-trace', needRetrieval: trace?.needRetrieval ?? null, reason: trace?.reason ?? null, selectedIds, materialCount: Array.isArray(response?.association) ? response.association.length : 0, providerElapsedMs: round(elapsedMs), association: (Array.isArray(response?.association) ? response.association : []).map((m) => ({ materialId: m.materialId, provider: m.provider, itemRefs: m.itemRefs, text: typeof m.text === 'string' ? m.text : null })), trace }
}
function contextFor(dataDir, corpus, sessionId, threadId, text, index) {
  const handle = openM2ReadIndex(dataDir)
  try { return handle.withSnapshot((snap) => { const view = snap.ledger.getWorkView(threadId); return { payload: { agent: { id: sessionId, session: { id: sessionId, header: { cwd: corpus.workspaceKey } } }, messages: [{ id: 'u-guard-r4-' + index, role: 'user', content: [{ type: 'text', text }] }] }, sessionId, contextEpoch: 0, workspaceKey: corpus.workspaceKey, threadId, revisionId: view.revision_id, revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view } }) } finally { handle.close() }
}

export async function captureRound4Once(options = {}) {
  const runtimeDir = options.runtimeDir; const embeddingModelDir = options.embeddingModelDir; const rerankerModelDir = options.modelDir; const workRoot = options.workRoot; const outPath = options.out
  for (const [name, p] of Object.entries({ runtimeDir, embeddingModelDir, modelDir: rerankerModelDir, workRoot, out: outPath })) if (typeof p !== 'string' || !path.isAbsolute(p)) throw new Error('explicit absolute ' + name + ' required')
  if (path.resolve(workRoot).slice(0, 2).toLowerCase() !== 'd:' || !fs.existsSync(workRoot) || !fs.statSync(workRoot).isDirectory()) throw new Error('workRoot must be existing D drive dir')
  if (!underDTmp(outPath)) throw new Error('OUTPUT_MUST_BE_UNDER_D_TMP')
  if (fs.existsSync(outPath)) throw new Error('ONCE_OUTPUT_EXISTS_NO_RERUN: ' + outPath)
  const config = { ...M3_QUALITY_CONFIG, ...options }
  const dataset = loadCorpusNoLabels(); const corpus = dataset.corpus
  const guardPath = path.join(ROOT, 'kernel/continuity/m3-relevance-guard.js'); const guardSha = digestFile(guardPath)
  if (guardSha !== GUARD_SHA) throw new Error('LOCKED_GUARD_MODULE_DIGEST_MISMATCH ' + guardSha)
  const defaultOffGuard = createM3RelevanceGuard(); const enabledGuard = createM3RelevanceGuard({ enabled: true })
  if (defaultOffGuard.enabled !== false || enabledGuard.enabled !== true || enabledGuard.policy.minDenseCosine !== FROZEN_THRESHOLD || defaultOffGuard.policy.minDenseCosine !== FROZEN_THRESHOLD || enabledGuard.version !== M3_RELEVANCE_GUARD_VERSION) throw new Error('LOCKED_GUARD_CONFIGURATION_MISMATCH')
  const profilePath = path.join(HERE, 'm3-reranker-stage3.profile.json'); const profileBytes = fs.readFileSync(profilePath); const profileSha = sha256Bytes(profileBytes); const profile = JSON.parse(profileBytes.toString('utf8')); validateRerankPolicy(profile)
  if (profile.profileId !== 'm3-reranker-stage3-v1-calibration-selected' || profile.policyVersion !== 'm3-reranker-policy-v1' || profile.modelKey !== HS_RERANK_MODEL_KEY || profile.maxSelected !== 1 || profile.floorLogit !== -4.85 || profile.minMargin !== 0.85 || profile.scoreSpace !== 'raw-logit') throw new Error('LOCKED_POLICY_PROFILE_MISMATCH')
  const sessionId = 'sess-m3-guard-r4'; const threadId = 'th_m3_guard_r4'
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {}
  const wallStart = performance.now(); const createdAt = new Date().toISOString(); const hostStart = { freeMemBytes: os.freemem(), totalMemBytes: os.totalmem() }; const savedTemp = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
  let root = null; let runtime = null; let provider = null; let coordinator = null; let reader = null; let lexicalHandle = null; let hybridHandle = null; let reranker = null; let result
  try {
    root = fs.mkdtempSync(path.join(workRoot, 'dsh-m3-guard-r4-'))
    const tmpDir = path.join(root, 'tmp'); const dataDir = path.join(root, 'data'); const cacheDir = path.join(root, 'cache'); for (const d of [tmpDir, dataDir, cacheDir]) fs.mkdirSync(d, { recursive: true })
    process.env.TEMP = tmpDir; process.env.TMP = tmpDir; process.env.TMPDIR = tmpDir
    result = { schemaVersion: 1, kind: 'm3-relevance-guard-round4-once-predictions', version: ONCE_VERSION, status: 'running', createdAt, node: process.version, platform: process.platform, arch: process.arch, labelsReadByCapture: false, locked: { guardModuleSha256: guardSha, guardModuleBytes: fs.statSync(guardPath).size, guardVersion: enabledGuard.version, guardEnabled: enabledGuard.enabled, guardPolicy: plain(enabledGuard.policy), defaultOffGuardEnabled: defaultOffGuard.enabled, profilePath: 'tools/m3-reranker-stage3.profile.json', profileSha256: profileSha, profileId: profile.profileId, floorLogit: profile.floorLogit, minMargin: profile.minMargin, maxSelected: profile.maxSelected, rerankModelKey: HS_RERANK_MODEL_KEY, rerankRevision: HS_RERANK_REVISION, thresholdTunedOnRound4: false }, dataset: { freezePath: 'tools/m3-retrieval-safety-round4.freeze.json', freezeSha256: dataset.freezeSha256, corpusPath: 'tools/m3-retrieval-safety-round4.corpus.json', corpusSha256: dataset.corpusSha256, corpusBytes: dataset.corpusBytes, frozenAt: dataset.freeze.frozenAt, itemCount: corpus.items.length, queryCount: corpus.queries.length, categoryCounts: Object.fromEntries(CATEGORIES.map((k) => [k, corpus.queries.filter((q) => q.category === k).length])), labelsFileReadDuringCapture: false }, environment: { workRoot, runtimeDir, embeddingModelDir, rerankerModelDir, isolatedRoot: root, tmpDir, dataDir, cacheDir, localOnly: true, modelDownloadNote: 'EmbeddingGemma from existing local C runtime/models; hs-rerank-1 ONNX/tokenizer fetched at pinned approved revision into D shadow dir and byte+SHA verified before load' }, runConfig: { deadlineMs: config.deadlineMs, requestTimeoutMs: config.requestTimeoutMs, startupTimeoutMs: config.startupTimeoutMs, coordinatorTimeoutMs: config.coordinatorTimeoutMs }, records: [] }
    onProgress('setup isolated M3 store')
    const db = openWriterConnection(primaryDbPath(dataDir)); try { migrateDatabase(db, { appliedBy: 'm3-guard-round4-once', targetVersion: 2 }) } finally { db.close() }
    const runTag = root.replace(/[^A-Za-z0-9]/g, '').slice(-12); const generation = 'g-m3-guard-r4-' + runTag
    writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation, schemaVersion: 2 })
    runtime = await openEngramRuntime({ dataDir, actor: 'm3-guard-round4-once', actorId: 'm3:guard-round4-once', processEpoch: 'mep_m3gr4_' + runTag })
    const fixtureAdaptations = []; const storedById = new Map()
    for (const item of corpus.items) {
      let summary = item.summary ?? ''; let statement = typeof item.statement === 'string' && item.statement.trim() ? item.statement : null; const originalSummaryChars = summary.length
      if (item.itemKind === 'decision' && (statement === null || statement.trim() === '')) { statement = summary; fixtureAdaptations.push({ itemId: item.id, reason: 'decision-requires-statement', originalSummaryChars, storedSummaryChars: summary.length, statementChars: statement.length }) }
      if (summary.length > 300) { const tail = summary.slice(300); summary = summary.slice(0, 300); if (tail.trim()) statement = tail + (statement ? '\n' + statement : ''); fixtureAdaptations.push({ itemId: item.id, reason: 'summary-max-300-tail-preserved-in-statement', originalSummaryChars, storedSummaryChars: summary.length, statementChars: statement ? statement.length : 0 }) }
      const input = { itemId: item.id, itemKind: item.itemKind, scopeKey: corpus.workspaceKey, title: item.title, summary, locatorPath: 'synthetic-guard-round4/' + item.id + '.md', contentHash: sha256Hex('synthetic-guard-round4-artifact-bytes:' + item.id), verification: 'verified' }; if (statement !== null) input.statement = statement
      const up = await runtime.m3.items.upsert(input)
      storedById.set(item.id, { id: item.id, itemKind: up.item.itemKind, title: up.item.title, summary: up.item.summary ?? '', statement: up.item.statement ?? null, text: up.item.text ?? null })
    }
    result.artifactFixtureAdaptations = { note: 'Research fixture seeded through real M3 store; frozen corpus/labels untouched. Listed transformations only.', items: fixtureAdaptations }
    const T0 = new Date(Date.now() - 3600000).toISOString(); const T1 = new Date(Date.now() - 3500000).toISOString()
    await runtime.m2.startThread({ threadId, workspaceKey: corpus.workspaceKey, title: '日常任务协作', userText: '开始处理当前工作', view: structuredClone(NEUTRAL_WORK_VIEW), at: T0 })
    await runtime.m2.applyBinding({ sessionId, workspaceKey: corpus.workspaceKey, currentUserFact: { explicitThreadId: threadId }, at: T1 })
    provider = await createLocalEmbeddingProvider({ runtimeDir, modelDir: embeddingModelDir, nodePath: process.execPath, requestTimeoutMs: config.requestTimeoutMs, startupTimeoutMs: config.startupTimeoutMs })
    if (!provider.available) throw new Error('EMBEDDING_PROVIDER_UNAVAILABLE ' + JSON.stringify(provider.status()))
    const ps = provider.status(); result.embeddingAssets = { modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim, integrityVerifiedByProvider: Boolean(ps.integrity), providerSchemaVersion: ps.schemaVersion ?? null }
    coordinator = createEmbeddingIndexCoordinator({ runtime, dataDir, provider, timeoutMs: config.coordinatorTimeoutMs })
    onProgress('indexing 50 artifacts with real EmbeddingGemma'); const idxStart = performance.now(); const indexed = await coordinator.ensureIndexed(); result.timings = { indexMs: round(performance.now() - idxStart) }
    result.indexing = { state: indexed.state, available: indexed.available, lastScan: indexed.lastScan, lastError: indexed.lastError ?? null }
    if (indexed.state !== 'ready' || indexed.available !== true || !indexed.lastScan || indexed.lastScan.failed !== 0 || indexed.lastScan.remaining !== 0 || indexed.lastScan.embedded !== corpus.items.length) throw new Error('INDEX_NOT_READY ' + JSON.stringify(result.indexing))
    reader = createStorageRetrievalReader({ dataDir }); const embedSamples = []
    const embeddingModels = { get modelId() { return provider.modelId }, get modelVersion() { return provider.modelVersion }, get dim() { return provider.dim }, get available() { return coordinator.models.available === true && provider.available === true }, get reason() { return coordinator.models.reason ?? null }, async embed(text, embedOptions) { const started = performance.now(); try { const vector = await coordinator.models.embed(text, embedOptions); embedSamples.push({ ms: performance.now() - started, inputChars: Array.from(String(text)).length }); return vector } catch (error) { throw error } } }
    const plan = Object.freeze({ dense: 'auto', deadlineMs: config.deadlineMs })
    lexicalHandle = createM3AssociationProvider({ dataDir, reader, models: { available: false, reason: 'evaluation-lexical-only' }, plan, deadlineMs: config.deadlineMs })
    hybridHandle = createM3AssociationProvider({ dataDir, reader, models: embeddingModels, plan, deadlineMs: config.deadlineMs })
    onProgress('loading pinned local reranker from verified D shadow assets')
    const rrStart = performance.now(); reranker = await createLocalReranker({ runtimeDir, modelDir: rerankerModelDir, cacheDir }); result.rerankerLoad = reranker.load; result.timings.rerankerLoadMs = round(performance.now() - rrStart)
    if (reranker.modelKey !== HS_RERANK_MODEL_KEY) throw new Error('RERANKER_MODEL_KEY_MISMATCH ' + reranker.modelKey)
    const warm = await reranker.warmup(); result.rerankerWarmup = { ...warm, rawLogits: warm.rawLogits }; result.timings.rerankerWarmupMs = warm.totalMs; result.rssAfterRerankerLoadBytes = process.memoryUsage().rss
    const semanticMismatches = []
    for (let index = 0; index < corpus.queries.length; index += 1) {
      const q = corpus.queries[index]; const ctx = contextFor(dataDir, corpus, sessionId, threadId, q.text, index)
      onProgress('query ' + q.id + ' (' + (index + 1) + '/46) lexical + production hybrid')
      let t = performance.now(); const lexicalResp = await lexicalHandle.provider(ctx); const lexical = responseRecord(lexicalResp, performance.now() - t)
      t = performance.now(); const hybridResp = await hybridHandle.provider(ctx); const hybrid = responseRecord(hybridResp, performance.now() - t)
      const gate = Array.isArray(hybrid.trace?.gate) ? hybrid.trace.gate : []; const semanticText = semanticTextForQuery(q.text); const planMeta = hybrid.trace?.plan || {}
      if (Number.isFinite(planMeta.semanticChars) && planMeta.semanticChars !== Array.from(semanticText).length) semanticMismatches.push({ queryId: q.id, expectedChars: Array.from(semanticText).length, traceSemanticChars: planMeta.semanticChars })
      const rows = []; let rawScoreMs = 0
      if (gate.length) {
        const passages = gate.map((g) => { const it = storedById.get(g.itemId); if (!it) throw new Error('gate item not found: ' + g.itemId); return passageTextFromItem(it) })
        const scoreStart = performance.now(); const rawLogits = await reranker.scorePairs(semanticText, passages); rawScoreMs = performance.now() - scoreStart
        for (let i = 0; i < gate.length; i += 1) { const g = gate[i]; rows.push({ itemId: g.itemId, rawLogit: rawLogits[i], rawProbabilityDiagnostic: 1 / (1 + Math.exp(-rawLogits[i])), denseCosine: g.signals?.denseCosine ?? null, lexicalCoverage: g.signals?.lexicalCoverage ?? null, lexicalMatchedTerms: g.signals?.lexicalMatchedTerms ?? null, gatePassed: g.passed, gateReason: g.reason, passageChars: Array.from(passages[i]).length }) }
      }
      const rerank = { status: 'ok', modelKey: reranker.modelKey, queryText: semanticText, semanticChars: Array.from(semanticText).length, rows }
      const policyCandidates = rows.map((r) => ({ itemId: r.itemId, rawLogit: r.rawLogit, denseCosine: Number.isFinite(r.denseCosine) && r.denseCosine >= -1 && r.denseCosine <= 1 ? r.denseCosine : null }))
      const policyResult = applyRerankerPolicy(policyCandidates, profile, { rerankStatus: rerank.status, modelKey: reranker.modelKey })
      const guardInput = { policyResult: plain(policyResult), candidates: rows.map((r) => ({ itemId: r.itemId, rawLogit: r.rawLogit, denseCosine: r.denseCosine })) }
      const guardOff = defaultOffGuard.evaluate(guardInput); const guardOn = enabledGuard.evaluate(guardInput)
      if (guardOff.action !== 'bypass' || guardOff.reason !== 'guard-disabled' || JSON.stringify(guardOff.selectedIds) !== JSON.stringify(policyResult.selectedIds) || JSON.stringify(guardOff.policySelectedIds) !== JSON.stringify(policyResult.selectedIds)) throw new Error('DEFAULT_OFF_GUARD_NOT_BYPASS_EQUAL_POLICY ' + q.id)
      if (guardOn.policySelectedIds.length !== policyResult.selectedIds.length || guardOn.policySelectedIds.some((id, i) => id !== policyResult.selectedIds[i]) || guardOn.selectedIds.some((id) => !policyResult.selectedIds.includes(id))) throw new Error('ENABLED_GUARD_CONTRACT_MISMATCH ' + q.id)
      result.records.push({ id: q.id, category: q.category, text: q.text, lexical, hybrid, rerank, policy: plain(policyResult), guardOffBypass: plain(guardOff), guardEnabled: plain(guardOn), rawScoreMs: round(rawScoreMs) })
      onProgress(q.id + ' lexical=[' + lexical.selectedIds.join(',') + '] hybrid=[' + hybrid.selectedIds.join(',') + '] policy=[' + policyResult.selectedIds.join(',') + '] guard=' + guardOn.action + '[' + guardOn.selectedIds.join(',') + '] rawPairs=' + rows.length)
    }
    if (semanticMismatches.length) throw new Error('SEMANTIC_TEXT_MISMATCH ' + JSON.stringify(semanticMismatches))
    if (result.records.length !== 46) throw new Error('QUERY_COUNT_MISMATCH')
    result.timings.totalWallMs = round(performance.now() - wallStart); result.timings.queryPhaseMs = round(result.timings.totalWallMs - result.timings.indexMs - result.timings.rerankerLoadMs - result.timings.rerankerWarmupMs)
    result.latency = { lexicalProviderMs: summarizeLatency(result.records.map((r) => r.lexical.providerElapsedMs)), hybridProviderMs: summarizeLatency(result.records.map((r) => r.hybrid.providerElapsedMs)), rawBatchScoreMs: summarizeLatency(result.records.map((r) => r.rawScoreMs)), queryEmbedMs: summarizeLatency(embedSamples.map((x) => x.ms)), queryEmbedCalls: embedSamples.length, note: 'Descriptive only on shared host; not an SLO.' }
    result.rerankerStats = { calls: reranker.stats.calls, pairs: reranker.stats.pairs, cacheMisses: reranker.stats.cacheMisses, cacheHits: reranker.stats.cacheHits, totalMs: round(reranker.stats.totalMs), tokenizeMs: round(reranker.stats.tokenizeMs), inferMs: round(reranker.stats.inferMs) }
    result.resources = { processRssStartBytes: hostStart.freeMemBytes, processRssEndBytes: process.memoryUsage().rss, peakRssKb: process.resourceUsage().maxRSS, hostFreeMemEndBytes: os.freemem(), hostTotalMemBytes: hostStart.totalMemBytes }
    result.status = 'completed'; result.completedAt = new Date().toISOString(); result.timings.totalWallMs = round(performance.now() - wallStart)
    onProgress('writing locked predictions (labels still never read)')
    const tmpOut = outPath + '.writing-' + process.pid; fs.writeFileSync(tmpOut, JSON.stringify(result, null, 2)); if (fs.existsSync(outPath)) throw new Error('ONCE_OUTPUT_EXISTS_NO_RERUN'); fs.renameSync(tmpOut, outPath)
    const outBytes = fs.statSync(outPath).size; const outSha = digestFile(outPath)
    return { outPath, bytes: outBytes, sha256: outSha, timings: result.timings, embeddingAssets: result.embeddingAssets, rerankerLoad: result.rerankerLoad, rerankerWarmup: result.rerankerWarmup, latency: result.latency, rerankerStats: result.rerankerStats, locked: result.locked, dataset: result.dataset, labelsReadByCapture: false }
  } finally {
    try { if (lexicalHandle && typeof lexicalHandle.close === 'function') lexicalHandle.close() } catch { /* best effort */ }
    try { if (hybridHandle && typeof hybridHandle.close === 'function') hybridHandle.close() } catch { /* best effort */ }
    try { if (reader && typeof reader.close === 'function') reader.close() } catch { /* best effort */ }
    try { if (coordinator && typeof coordinator.close === 'function') await coordinator.close() } catch { /* best effort */ }
    try { if (provider && typeof provider.close === 'function') await provider.close() } catch { /* best effort */ }
    try { if (reranker && typeof reranker.dispose === 'function') await reranker.dispose() } catch { /* best effort */ }
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch { /* best effort */ }
    let removed = false; if (root) { try { fs.rmSync(root, { recursive: true, force: true }); removed = !fs.existsSync(root) } catch { removed = false } }
    for (const k of ['TEMP', 'TMP', 'TMPDIR']) { if (savedTemp[k] === undefined) delete process.env[k]; else process.env[k] = savedTemp[k] }
    if (result) result.cleanup = { isolatedRootRemoved: removed, tempEnvRestored: process.env.TEMP === savedTemp.TEMP && process.env.TMP === savedTemp.TMP && (process.env.TMPDIR ?? undefined) === savedTemp.TMPDIR }
  }
}

export function scoreRound4Once({ predictionsPath, out: outPath }) {
  if (!underDTmp(predictionsPath) && !predictionsPath.startsWith(path.join(ROOT, 'docs', '过程', 'evidence') + path.sep)) throw new Error('PREDICTIONS_MUST_BE_D_TMP_OR_OWN_EVIDENCE_DIR')
  const pb = fs.readFileSync(predictionsPath); const psha = sha256Bytes(pb); const pred = JSON.parse(pb.toString('utf8'))
  if (pred.kind !== 'm3-relevance-guard-round4-once-predictions' || pred.status !== 'completed' || pred.version !== ONCE_VERSION) throw new Error('PREDICTIONS_SCHEMA_MISMATCH')
  if (pred.labelsReadByCapture !== false || pred.dataset?.labelsFileReadDuringCapture !== false) throw new Error('PREDICTIONS_CAPTURE_LABEL_FLAG_MISMATCH')
  if (pred.dataset?.corpusSha256 !== CORPUS_SHA || pred.dataset?.freezeSha256 !== FREEZE_SHA || pred.dataset?.queryCount !== 46 || pred.dataset?.itemCount !== 50) throw new Error('PREDICTIONS_DATASET_MISMATCH')
  if (pred.locked?.guardModuleSha256 !== GUARD_SHA || pred.locked?.guardVersion !== M3_RELEVANCE_GUARD_VERSION || pred.locked?.guardEnabled !== true || pred.locked?.defaultOffGuardEnabled !== false || pred.locked?.guardPolicy?.minDenseCosine !== FROZEN_THRESHOLD || pred.locked?.thresholdTunedOnRound4 !== false) throw new Error('PREDICTIONS_LOCKED_GUARD_MISMATCH')
  const profileSha = digestFile(path.join(HERE, 'm3-reranker-stage3.profile.json')); if (pred.locked.profileSha256 !== profileSha) throw new Error('PREDICTIONS_LOCKED_PROFILE_MISMATCH')
  if (!Array.isArray(pred.records) || pred.records.length !== 46) throw new Error('PREDICTIONS_RECORD_COUNT_MISMATCH')
  const freeze = JSON.parse(fs.readFileSync(path.join(HERE, 'm3-retrieval-safety-round4.freeze.json'), 'utf8'))
  const corpus = JSON.parse(fs.readFileSync(path.join(HERE, 'm3-retrieval-safety-round4.corpus.json'), 'utf8'))
  const byQ = new Map(corpus.queries.map((q) => [q.id, q])); const ids = new Set()
  for (const r of pred.records) {
    if (!byQ.has(r.id) || ids.has(r.id) || r.category !== byQ.get(r.id).category || r.text !== byQ.get(r.id).text) throw new Error('PREDICTIONS_QUERY_IDENTITY_MISMATCH ' + r.id)
    ids.add(r.id)
    for (const arm of ['lexical', 'hybrid']) if (!r[arm] || !Array.isArray(r[arm].selectedIds)) throw new Error('PREDICTIONS_ARM_MISSING ' + arm + ' ' + r.id)
    if (!r.rerank || r.rerank.status !== 'ok' || r.rerank.modelKey !== HS_RERANK_MODEL_KEY || !Array.isArray(r.rerank.rows) || !r.policy || !Array.isArray(r.policy.selectedIds) || r.guardOffBypass?.action !== 'bypass' || !r.guardEnabled || !Array.isArray(r.guardEnabled.selectedIds)) throw new Error('PREDICTIONS_ARM_SHAPE_MISMATCH ' + r.id)
    if (r.guardEnabled.policySelectedIds?.length !== r.policy.selectedIds.length || r.guardEnabled.policySelectedIds.some((id, i) => id !== r.policy.selectedIds[i]) || r.guardEnabled.selectedIds.some((id) => !r.policy.selectedIds.includes(id))) throw new Error('PREDICTIONS_GUARD_POLICY_RELATION_MISMATCH ' + r.id)
    if (JSON.stringify(r.guardOffBypass.selectedIds) !== JSON.stringify(r.policy.selectedIds)) throw new Error('PREDICTIONS_OFF_BYPASS_MISMATCH ' + r.id)
  }
  if (ids.size !== 46) throw new Error('PREDICTIONS_QUERY_SET_MISMATCH')
  const predictionsFixedAt = fs.statSync(predictionsPath).mtime.toISOString(); const labelsReadAt = new Date().toISOString()
  const labelsPath = path.join(HERE, 'm3-retrieval-safety-round4.labels.json'); const lb = fs.readFileSync(labelsPath); const lsha = sha256Bytes(lb)
  if (lsha !== LABELS_SHA || lsha !== freeze.labelsSha256) throw new Error('ROUND4_LABELS_DIGEST_MISMATCH')
  const lp = JSON.parse(lb.toString('utf8')); if (lp.schemaVersion !== 1 || !lp.labels || typeof lp.labels !== 'object' || Array.isArray(lp.labels)) throw new Error('ROUND4_LABELS_SCHEMA_MISMATCH')
  const labelIds = Object.keys(lp.labels); if (labelIds.length !== 46 || labelIds.some((id) => !byQ.has(id))) throw new Error('ROUND4_LABEL_KEYS_MISMATCH')
  const itemIds = new Set(corpus.items.map((it) => it.id)); const expectedById = new Map()
  for (const id of labelIds) { const rel = lp.labels[id]?.relevant; if (!Array.isArray(rel) || rel.some((x) => typeof x !== 'string' || !itemIds.has(x)) || new Set(rel).size !== rel.length) throw new Error('ROUND4_LABEL_VALUE_SCHEMA_MISMATCH ' + id); expectedById.set(id, rel) }
  const arms = {
    lexical: (r) => ({ selectedIds: r.lexical.selectedIds, status: r.lexical.status }),
    production_hybrid: (r) => ({ selectedIds: r.hybrid.selectedIds, status: r.hybrid.status }),
    reranker_policy_unguarded: (r) => ({ selectedIds: r.policy.selectedIds, status: r.policy.selectedIds.length ? 'selected' : 'abstained' }),
    reranker_guard_enabled_0_70: (r) => ({ selectedIds: r.guardEnabled.selectedIds, status: r.guardEnabled.action === 'pass' ? 'selected' : r.guardEnabled.action })
  }
  const armResults = {}
  for (const [armName, pick] of Object.entries(arms)) {
    const rows = []; const errors = []; let genericSelectedAny = []
    for (const rec of pred.records) {
      const a = pick(rec); const expected = expectedById.get(rec.id); const score = scoreIds(expected, a.selectedIds)
      if (score.wrongInjection && rec.category === 'generic') { /* retained in errors */ }
      if (rec.category === 'generic' && a.selectedIds.length > 0) genericSelectedAny.push({ queryId: rec.id, selectedIds: a.selectedIds })
      rows.push({ queryId: rec.id, category: rec.category, expected, status: a.status, score })
      if (score.wrongInjection || (expected.length > 0 && score.relevantSelected.length === 0)) errors.push({ queryId: rec.id, category: rec.category, expected, selectedIds: a.selectedIds, relevantSelected: score.relevantSelected, wrongSelected: score.wrongSelected, type: score.wrongInjection ? (expected.length === 0 ? 'wrong-injection-on-negative' : (score.relevantSelected.length ? 'helpful-with-wrong' : 'wrong-injection-instead-of-relevant')) : 'missed-relevant' })
    }
    const agg = aggregateRows(rows)
    armResults[armName] = { ...agg, residualErrors: errors, genericTriggered: { description: 'generic-category queries where this arm emitted at least one selected item (descriptive; correctness still in byCategory.generic)', count: genericSelectedAny.length, queries: genericSelectedAny } }
  }
  const allIdsByArm = { lexical: pred.records.map((r) => [r.id, r.lexical.selectedIds]), policy: pred.records.map((r) => [r.id, r.policy.selectedIds]), guard: pred.records.map((r) => [r.id, r.guardEnabled.selectedIds]) }
  const withheld = []; const added = []; const changed = []
  for (let i = 0; i < pred.records.length; i += 1) { const id = pred.records[i].id; const p = allIdsByArm.policy[i][1]; const g = allIdsByArm.guard[i][1]; for (const x of p) if (!g.includes(x)) withheld.push({ queryId: id, itemId: x }); for (const x of g) if (!p.includes(x)) added.push({ queryId: id, itemId: x }); if (JSON.stringify(p) !== JSON.stringify(g)) changed.push({ queryId: id, policy: p, guard: g, guardReason: pred.records[i].guardEnabled.reason }) }
  const guardReasonCounts = {}; const guardActionCounts = {}; for (const r of pred.records) { guardActionCounts[r.guardEnabled.action] = (guardActionCounts[r.guardEnabled.action] || 0) + 1; guardReasonCounts[r.guardEnabled.reason] = (guardReasonCounts[r.guardEnabled.reason] || 0) + 1 }
  const result = { schemaVersion: 1, kind: 'm3-relevance-guard-round4-once-score', version: ONCE_VERSION, scoredAt: new Date().toISOString(), labelsReadByCapture: false, predictionsReadBeforeLabels: true, predictions: { path: predictionsPath, sha256: psha, bytes: pb.length, completedAt: pred.completedAt || null, fileMtimeAtScore: predictionsFixedAt, locked: pred.locked, dataset: pred.dataset }, labels: { path: 'tools/m3-retrieval-safety-round4.labels.json', sha256: lsha, bytes: lb.length, readAt: labelsReadAt, readAfterPredictionsWritten: true }, guard: { version: M3_RELEVANCE_GUARD_VERSION, moduleSha256: GUARD_SHA, enabledForThisEvaluation: true, frozenThreshold: FROZEN_THRESHOLD, defaultInProductionRemainsOff: true, untouchedSinceDelivered: true, thresholdSelectedOrChangedOnRound4: false }, arms: armResults, comparisons: { policyVsGuard: { withheld, added, changed }, defaultOffGuardBypassEquivalentToPolicyOnAll46: pred.records.every((r) => r.guardOffBypass.action === 'bypass' && JSON.stringify(r.guardOffBypass.selectedIds) === JSON.stringify(r.policy.selectedIds)), guardActionCounts, guardReasonCounts }, timings: pred.timings || null, environment: pred.environment || null }
  if (result.comparisons.policyVsGuard.added.length !== 0) throw new Error('GUARD_ADDED_UNEXPECTED')
  let outInfo = null
  if (outPath) { if (!underDTmp(outPath) && !outPath.startsWith(path.join(ROOT, 'docs', '过程', 'evidence') + path.sep)) throw new Error('SCORE_OUTPUT_MUST_BE_D_TMP_OR_OWN_EVIDENCE_DIR'); if (fs.existsSync(outPath)) throw new Error('SCORE_OUTPUT_EXISTS_NO_OVERWRITE ' + outPath); fs.writeFileSync(outPath, JSON.stringify(result, null, 2)); outInfo = { outPath, bytes: fs.statSync(outPath).size, sha256: digestFile(outPath) } }
  return { result, outInfo }
}

function parseArgs(argv) { const out = {}; for (let i = 0; i < argv.length; i += 1) { const a = argv[i]; if (a === '--runtime-dir') out.runtimeDir = argv[++i]; else if (a === '--model-dir') out.modelDir = argv[++i]; else if (a === '--embedding-model-dir') out.embeddingModelDir = argv[++i]; else if (a === '--work-root') out.workRoot = argv[++i]; else if (a === '--predictions') out.predictionsPath = argv[++i]; else if (a === '--out') out.out = argv[++i]; else throw new Error('unknown argument: ' + a) } return out }
async function main() {
  const [command, ...rest] = process.argv.slice(2); const args = parseArgs(rest)
  if (command === 'capture') {
    for (const k of ['runtimeDir', 'embeddingModelDir', 'modelDir', 'workRoot', 'out']) if (typeof args[k] !== 'string') throw new Error('missing --' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()))
    const done = await captureRound4Once({ ...args, onProgress: (m) => process.stderr.write('[round4-once] ' + m + '\n') })
    process.stdout.write(JSON.stringify({ status: 'capture_completed_predictions_fixed', ...done }, null, 2) + '\n')
  } else if (command === 'score') {
    if (typeof args.predictionsPath !== 'string') throw new Error('--predictions required')
    const scored = scoreRound4Once({ predictionsPath: args.predictionsPath, out: args.out }); process.stdout.write(JSON.stringify({ status: 'score_completed', ...(scored.outInfo || {}), summary: { arms: Object.fromEntries(Object.entries(scored.result.arms).map(([k, v]) => [k, { helpfulAt1: v.helpfulAt1, helpfulAt2: v.helpfulAt2, missedRelevant: v.missedRelevant, cleanCorrectAt2: v.cleanCorrectAt2, wrongInjectionQueries: v.wrongInjectionQueries, totalSelectedSlots: v.totalSelectedSlots, relevantSlots: v.relevantSlots, wrongSlots: v.wrongSlots, slotPrecision: v.slotPrecision, cleanZeroOnNoRelevant: v.cleanZeroOnNoRelevant, cleanZeroRateOnNoRelevant: v.cleanZeroRateOnNoRelevant, statusCounts: v.statusCounts, outcomes: v.outcomes, residualErrorIds: v.residualErrors.map((e) => ({ queryId: e.queryId, type: e.type })), genericTriggerCount: v.genericTriggered.count }])), comparisons: scored.result.comparisons.policyVsGuard } }, null, 2) + '\n')
  } else throw new Error('command required: capture (one shot) or score (after predictions are fixed)')
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((e) => { process.stderr.write('ROUND4_ONCE_ERROR: ' + (e && e.stack || String(e)) + '\n'); process.exitCode = 1 })
