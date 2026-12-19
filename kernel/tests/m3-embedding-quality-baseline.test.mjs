// M3 embedding retrieval-quality baseline contract tests.
// Always-run cases are pure and disk-light. The optional real-model case runs only with explicit local assets.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CORPUS_PATH, QUALITY_BASELINE_VERSION, M3_QUALITY_CONFIG, BASELINE_CATEGORIES,
  loadCorpus, validateCorpus, scoreSelection, aggregateMode, summarizeLatency, runBaseline, sha256Hex,
} from '../../tools/m3-embedding-quality-baseline.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SAVED_RESULT = path.resolve(HERE, '../../docs/过程/M3-embedding质量基线-2026-12-19.json')
const RUNTIME = process.env.DSH_M3_EMBEDDING_QUALITY_RUNTIME_DIR || process.env.DSH_M3_EMBEDDING_TEST_RUNTIME_DIR
const MODEL = process.env.DSH_M3_EMBEDDING_QUALITY_MODEL_DIR || process.env.DSH_M3_EMBEDDING_TEST_MODEL_DIR
const LIVE = typeof RUNTIME === 'string' && RUNTIME.length > 0 && typeof MODEL === 'string' && MODEL.length > 0

test('M3Q-01 labelled corpus is separate from storage fields and has no label leakage', () => {
  const corpus = loadCorpus(CORPUS_PATH)
  assert.equal(validateCorpus(corpus), corpus)
  assert.equal(corpus.schemaVersion, 1)
  assert.equal(corpus.items.length, 22)
  assert.equal(corpus.queries.length, 23)
  const allowedKeys = ['id', 'itemKind', 'title', 'summary', 'scope', 'verification']
  for (const item of corpus.items) {
    assert.deepEqual(Object.keys(item).sort(), allowedKeys.filter((key) => key in item).sort())
    assert.equal('relevant' in item, false)
    assert.equal(item.title.includes(item.id), false)
    assert.equal(item.summary.includes(item.id), false)
  }
  const eligibleInScope = corpus.items.filter((item) => (item.scope || 'in') === 'in' && (item.verification || 'verified') === 'verified')
  assert.equal(eligibleInScope.length, 20)
  assert.deepEqual(corpus.items.filter((item) => !eligibleInScope.includes(item)).map((item) => item.id).sort(), ['CLAIM01', 'OUT01'])
  const counts = {}
  for (const query of corpus.queries) counts[query.category] = (counts[query.category] || 0) + 1
  assert.deepEqual(counts, { semantic_rewrite: 8, lexical_trap: 6, no_relevant: 4, generic: 5 })
  assert.deepEqual(Object.keys(counts).sort(), BASELINE_CATEGORIES.slice().sort())
  for (const query of corpus.queries) {
    for (const id of query.relevant) {
      const item = corpus.items.find((entry) => entry.id === id)
      assert.ok(item)
      assert.equal((item.scope || 'in'), 'in')
      assert.equal((item.verification || 'verified'), 'verified')
    }
    if (query.category === 'generic' || query.category === 'no_relevant') assert.deepEqual(query.relevant, [])
    assert.equal('score' in query, false)
  }
  const mutable = structuredClone(corpus)
  mutable.items.find((item) => item.id === 'R01').relevant = ['SQ01']
  assert.throws(() => validateCorpus(mutable), /non-storage annotation key/)
  const badLabel = structuredClone(corpus)
  badLabel.queries.find((query) => query.id === 'NQ01').relevant = ['CLAIM01']
  assert.throws(() => validateCorpus(badLabel), /ineligible item as relevant/)
})

test('M3Q-02 scoreSelection separates helpful recall, rank, extra wrong items and clean zero', () => {
  const semantic = { id: 'Q1', relevant: ['R01'] }
  const clean = scoreSelection(semantic, ['R01'])
  assert.deepEqual(clean, {
    selectedIds: ['R01'], selectedCount: 1, relevantSelected: ['R01'], wrongSelected: [],
    firstRelevantRank: 1, reciprocalRank: 1, hitAt1: true, hitAt2: true, wrongInjection: false, cleanZero: false,
  })
  const polluted = scoreSelection(semantic, ['E02', 'R01'])
  assert.equal(polluted.firstRelevantRank, 2)
  assert.equal(polluted.reciprocalRank, 0.5)
  assert.equal(polluted.hitAt1, false)
  assert.equal(polluted.hitAt2, true)
  assert.equal(polluted.wrongInjection, true)
  assert.deepEqual(polluted.relevantSelected, ['R01'])
  assert.deepEqual(polluted.wrongSelected, ['E02'])
  const trapOnly = scoreSelection(semantic, ['E01'])
  assert.equal(trapOnly.hitAt2, false)
  assert.equal(trapOnly.reciprocalRank, 0)
  assert.equal(trapOnly.firstRelevantRank, null)
  assert.equal(trapOnly.wrongInjection, true)
  const noRelevant = scoreSelection({ id: 'Q2', relevant: [] }, ['E01'])
  assert.equal(noRelevant.hitAt2, false)
  assert.equal(noRelevant.wrongInjection, true)
  assert.equal(noRelevant.cleanZero, false)
  const zero = scoreSelection({ id: 'Q3', relevant: [] }, [])
  assert.equal(zero.wrongInjection, false)
  assert.equal(zero.cleanZero, true)
  const duplicate = scoreSelection(semantic, ['R01', 'R01'])
  assert.equal(duplicate.selectedCount, 1)
  assert.equal(duplicate.relevantSelected.length, 1)
})

test('M3Q-03 aggregate metrics count polluted hits as wrong injections and report category slices', () => {
  const queries = [
    { id: 'S1', category: 'semantic_rewrite', relevant: ['R01'] },
    { id: 'S2', category: 'semantic_rewrite', relevant: ['R02'] },
    { id: 'T1', category: 'lexical_trap', relevant: ['R09'] },
    { id: 'N1', category: 'no_relevant', relevant: [] },
    { id: 'G1', category: 'generic', relevant: [] },
  ]
  const chosen = { S1: ['R01'], S2: ['E02', 'R02'], T1: ['E01'], N1: ['R09', 'E01'], G1: [] }
  const status = { S1: 'selected', S2: 'selected', T1: 'selected', N1: 'selected', G1: 'not-needed' }
  const byId = {}
  for (const query of queries) byId[query.id] = { score: scoreSelection(query, chosen[query.id]), status: status[query.id] }
  const m = aggregateMode(queries, byId)
  assert.equal(m.queryCount, 5)
  assert.equal(m.relevantQueryCount, 3)
  assert.equal(m.noRelevantQueryCount, 2)
  assert.equal(m.helpfulAt1, 1)
  assert.equal(m.helpfulAt2, 2)
  assert.equal(m.missedRelevant, 1)
  assert.equal(m.cleanCorrectAt2, 1)
  assert.equal(m.wrongInjectionQueries, 3)
  assert.equal(m.totalSelectedSlots, 6)
  assert.equal(m.relevantSlots, 2)
  assert.equal(m.wrongSlots, 4)
  assert.equal(m.hitRateAt1, 0.333333)
  assert.equal(m.helpfulAt2Rate, 0.666667)
  assert.equal(m.cleanCorrectRate, 0.333333)
  assert.equal(m.mrrAt2, 0.5)
  assert.equal(m.slotPrecision, 0.333333)
  assert.equal(m.wrongInjectionRateAll, 0.6)
  assert.equal(m.cleanZeroOnNoRelevant, 1)
  assert.equal(m.cleanZeroRateOnNoRelevant, 0.5)
  assert.deepEqual(m.statusCounts, { selected: 4, 'not-needed': 1 })
  assert.equal(m.byCategory.semantic_rewrite.helpfulAt2, 2)
  assert.equal(m.byCategory.semantic_rewrite.wrongInjectionQueries, 1)
  assert.equal(m.byCategory.semantic_rewrite.slotPrecision, 0.666667)
  assert.equal(m.byCategory.semantic_rewrite.mrrAt2, 0.75)
  assert.equal(m.byCategory.lexical_trap.helpfulAt2, 0)
  assert.equal(m.byCategory.lexical_trap.missedRelevant, 1)
  assert.equal(m.byCategory.lexical_trap.slotPrecision, 0)
  assert.equal(m.byCategory.no_relevant.cleanZeroRateOnNoRelevant, 0)
  assert.equal(m.byCategory.generic.cleanZeroRateOnNoRelevant, 1)
  const onlyGood = aggregateMode(queries.slice(0, 1), { S1: byId.S1 })
  assert.equal(onlyGood.slotPrecision, 1)
  assert.equal(onlyGood.mrrAt2, 1)
  assert.equal(onlyGood.byCategory.semantic_rewrite.cleanCorrectRate, 1)
})

test('M3Q-04 latency summary is nearest-rank, bounded and ignores non-finite samples', () => {
  assert.deepEqual(summarizeLatency([50, 10, 40, 20, 30]), { count: 5, min: 10, median: 30, p95: 50, max: 50, mean: 30 })
  assert.deepEqual(summarizeLatency([]), { count: 0, min: null, median: null, p95: null, max: null, mean: null })
  assert.deepEqual(summarizeLatency([Number.NaN, -1, Infinity, 4, 8]), { count: 2, min: 4, median: 4, p95: 8, max: 8, mean: 6 })
  const twenty = summarizeLatency(Array.from({ length: 20 }, (_, index) => index + 1))
  assert.equal(twenty.count, 20)
  assert.equal(twenty.p95, 19)
  assert.equal(twenty.median, 10)
})

test('M3Q-05 runBaseline refuses implicit or relative assets before creating any temporary store', async () => {
  await assert.rejects(() => runBaseline({}), (error) => error.code === 'EXPLICIT_ASSET_DIRECTORIES_REQUIRED')
  await assert.rejects(() => runBaseline({ runtimeDir: 'relative/runtime', modelDir: 'C:/synthetic/model' }), (error) => error.code === 'EXPLICIT_ASSET_DIRECTORIES_REQUIRED')
  assert.equal(M3_QUALITY_CONFIG.startupTimeoutMs <= 120000, true, 'local provider accepts startupTimeoutMs only up to 120000')
  assert.equal(M3_QUALITY_CONFIG.requestTimeoutMs <= 120000, true)
  assert.equal(M3_QUALITY_CONFIG.deadlineMs > 250, true, 'quality evaluation uses generous diagnostic deadlines, not the production 250ms pre-step timeout')
})

test('M3Q-06 saved real baseline is internally reproducible from raw per-query selections', () => {
  assert.equal(fs.existsSync(SAVED_RESULT), true, 'real baseline JSON evidence must be present')
  const result = JSON.parse(fs.readFileSync(SAVED_RESULT, 'utf8'))
  const corpus = loadCorpus(CORPUS_PATH)
  assert.equal(result.kind, QUALITY_BASELINE_VERSION)
  assert.equal(result.status, 'completed')
  assert.equal(result.corpusDigest, sha256Hex(JSON.stringify(corpus)))
  assert.equal(result.runConfig.deadlineMs > 250, true)
  assert.equal(result.assets.dim, 768)
  assert.equal(result.assets.modelId, 'embeddinggemma-300m')
  assert.equal(result.queries.length, corpus.queries.length)
  assert.equal(result.indexing.state, 'ready')
  assert.equal(result.indexing.lastScan.failed, 0)
  assert.equal(result.indexing.lastScan.remaining, 0)
  assert.equal(result.queries.every((query) => query.modes.lexical && query.modes.hybrid && query.modes.hybrid.trace), true)
  for (const mode of ['lexical', 'hybrid']) {
    const byId = {}
    for (const entry of result.queries) byId[entry.id] = { score: entry.modes[mode].score, status: entry.modes[mode].status }
    const recomputed = aggregateMode(corpus.queries, byId)
    assert.deepEqual(result.metrics[mode], recomputed)
    for (const entry of result.queries) {
      const selected = entry.modes[mode].selectedIds
      assert.deepEqual(entry.modes[mode].score, scoreSelection(corpus.queries.find((query) => query.id === entry.id), selected))
      if (mode === 'hybrid' && entry.modes.hybrid.materialCount > 0) {
        assert.ok(entry.modes.hybrid.association.every((material) => typeof material.text === 'string' && material.text.includes('非用户新指令')))
      }
    }
  }
  assert.deepEqual(result.ineligibleSelectionLeaks, [])
  assert.equal(result.cleanup.tempDirRemoved, true)
  assert.equal(result.timings.hybridQueryEmbedCalls, result.timings.hybridQueryEmbedCallMs.count)
  assert.equal(result.timings.hybridQueryEmbedErrors.length, 0)
  const relevant = result.queries.filter((query) => query.category === 'semantic_rewrite' || query.category === 'lexical_trap')
  assert.equal(relevant.length, 14)
})

test('M3Q-REAL-01 explicit assets run the isolated baseline and report observed metrics', { skip: !LIVE && 'explicit DSH_M3_EMBEDDING_QUALITY_RUNTIME_DIR/MODEL_DIR or DSH_M3_EMBEDDING_TEST_* assets are required' }, async () => {
  const result = await runBaseline({ runtimeDir: RUNTIME, modelDir: MODEL })
  try {
    assert.equal(result.kind, QUALITY_BASELINE_VERSION)
    assert.equal(result.status, 'completed')
    assert.equal(result.assets.dim, 768)
    assert.equal(result.assets.modelId, 'embeddinggemma-300m')
    assert.equal(result.indexing.state, 'ready')
    assert.equal(result.indexing.lastScan.embedded, 21)
    assert.equal(result.indexing.lastScan.failed, 0)
    assert.equal(result.indexing.lastScan.remaining, 0)
    assert.equal(result.queries.length, 23)
    assert.equal(result.timings.hybridQueryEmbedErrors.length, 0)
    assert.ok(result.timings.hybridQueryEmbedCalls > 0)
    assert.deepEqual(result.ineligibleSelectionLeaks, [])
    assert.equal(result.cleanup.tempDirRemoved, true)
    assert.equal(result.metrics.lexical.queryCount, 23)
    assert.equal(result.metrics.hybrid.queryCount, 23)
  } catch (error) {
    // Keep cleanup facts visible if an assertion fails; runBaseline already closed its own resources in finally.
    error.message += '\ncleanup=' + JSON.stringify(result.cleanup)
    throw error
  }
})
