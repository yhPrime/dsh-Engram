/**
 * M3 retrieval pipeline tests with an in-memory reader and fake model stubs.
 * No real model, no database, no network: model functions are deterministic test doubles.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { buildQueryContextBundle } from '../continuity/query-bundle.js'
import { resolveReferences } from '../continuity/reference-resolver.js'
import { planMemoryQuery } from '../continuity/query-planner.js'
import { createInMemoryMemoryReader, retrieveForAssembly, ASSOCIATION_HEADER, DEFAULT_GATE_THRESHOLDS, GATE_THRESHOLD_REF } from '../continuity/memory-retrieval.js'

const WS = 'c:/Work/App'
const OTHER = 'c:/Work/Other'
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
const EMPTY_VIEW = { goal: '', constraints: [], plan: [], done: [], decisions: [], deliverables: [], blockers: [], next_steps: [] }
const LEX_TEXT = 'SQLite 迁移锁超时回滚经验：迁移锁超时后回滚并重试。'
function queryOf(text, options = {}, view = EMPTY_VIEW) {
  const bundle = buildQueryContextBundle({
    view, scopeKey: options.scopeKey || WS, workspaceKey: options.scopeKey || WS, sessionId: 'sess-r', contextEpoch: 0, asOfSeq: 3,
    observation: { text, turnKey: 't-r', sourcePointer: { surface: 'synthetic' }, sessionId: 'sess-r' },
    corrections: options.corrections || [],
  })
  const resolution = resolveReferences(bundle, { items: [] })
  return planMemoryQuery(bundle, resolution, options.plan || {})
}
function lexItem(id, extra = {}) {
  return { id, type: 'report', itemKind: 'report', title: 'SQLite 迁移锁超时回滚经验复盘-' + id, summary: LEX_TEXT, scopeKey: WS, verification: 'verified', status: 'active', contentHash: sha(id + LEX_TEXT), ...extra }
}
const LEX_QUERY = '以前遇到 SQLite 迁移锁超时回滚经验？'

test('M3-R-01 lexical-strong hits pass the gate: at most 2 whole items, ≤400 tokens, explicit truncation and traces', async () => {
  const longSummary = LEX_TEXT.replaceAll('。', '').repeat(6)
  const items = [lexItem('a', { summary: longSummary }), lexItem('b'), lexItem('c')]
  const reader = createInMemoryMemoryReader({ items })
  const query = queryOf(LEX_QUERY)
  assert.equal(query.needRetrieval, true)
  const result = await retrieveForAssembly({ query, reader, models: { available: false } })
  assert.equal(result.status, 'selected')
  assert.equal(result.items.length, 2)
  assert.equal(result.queryId, query.queryId)
  assert.equal(result.injectionText.startsWith(ASSOCIATION_HEADER + '\n'), true)
  assert.equal(Array.from(result.injectionText).length, result.tokens.selected)
  assert.equal(result.tokens.tokenizerId, 'codepoint-proxy')
  assert.ok(result.tokens.selected <= 400 && result.tokens.selected > 0)
  for (const it of result.items) {
    assert.equal(it.rankReason, 'lexical-strong')
    assert.equal(it.verification, 'verified')
    assert.equal(it.scopeKey, WS)
    assert.ok(Array.from(it.excerpt).length <= 120)
    assert.ok(result.injectionText.includes('• [交付物｜已核验｜'))
    assert.ok(result.injectionText.includes(it.excerpt))
    assert.match(it.contentHash, /^[0-9a-f]{64}$/)
  }
  const aItem = result.items.find((it) => it.itemId === 'a')
  assert.ok(aItem, 'long item a is among the selected')
  assert.equal(aItem.truncated, true)
  assert.equal(aItem.excerpt.endsWith('…'), true)
  assert.equal(result.items.find((it) => it.itemId === 'b').truncated, false)
  assert.equal(result.channels.lexical.status, 'ok')
  assert.equal(result.channels.lexical.candidates, 3)
  assert.equal(result.channels.dense.status, 'unavailable')
  assert.equal(result.channels.dense.reason, 'model-embed-unavailable')
  assert.equal(result.channels.rerank.status, 'unavailable')
  assert.equal(result.channels.rerank.reason, 'model-rerank-unavailable')
  assert.equal(result.gate.length, 3)
  assert.ok(result.gate.every((g) => g.thresholdRef === GATE_THRESHOLD_REF && g.passed === true))
  assert.ok(result.reasons.includes('max-selected-reached'))
  assert.ok(result.reasons.includes('dense-unavailable'))
  assert.equal(result.crossScope, false)
})

test('M3-R-02 relevance gate defaults to deny: weak lexical coverage yields zero, never a padded association', async () => {
  const weak = lexItem('weak', { title: 'SQLite 周报', summary: '本周文档整理和会议安排' })
  const irrelevant = lexItem('irrelevant', { title: '周报模板', summary: '本周完成了文档整理和会议安排' })
  const reader = createInMemoryMemoryReader({ items: [weak, irrelevant] })
  const query = queryOf('以前 SQLite 锁超时经验怎么解决')
  assert.deepEqual(query.lexical.should.map((t) => t.term).sort(), ['sqlite', '时经', '锁超', '超时'].sort())
  const result = await retrieveForAssembly({ query, reader, models: { available: false } })
  assert.equal(result.status, 'zero')
  assert.deepEqual(result.items, [])
  assert.equal(result.injectionText, '')
  assert.deepEqual(result.tokens, { selected: 0, tokenizerId: 'codepoint-proxy' })
  assert.ok(result.reasons.includes('below-threshold'))
  assert.equal(result.gate.length, 1)
  const g = result.gate[0]
  assert.equal(g.itemId, 'weak'); assert.equal(g.passed, false); assert.equal(g.reason, 'below-threshold')
  assert.equal(g.signals.lexicalCoverage, 0.25)
  assert.deepEqual(g.signals.lexicalMatchedTerms, ['sqlite'])
  assert.equal(g.thresholdRef, GATE_THRESHOLD_REF)
  assert.equal(DEFAULT_GATE_THRESHOLDS.lexicalStandaloneCoverage, 0.5)
  const emptyReader = createInMemoryMemoryReader({ items: [] })
  const none = await retrieveForAssembly({ query, reader: emptyReader, models: { available: false } })
  assert.equal(none.status, 'zero'); assert.ok(none.reasons.includes('no-candidates'))
})

test('M3-R-03 scope is filtered before ranking: claimed/unknown/superseded/cross-scope rows and current-card ids never leak', async () => {
  const items = [
    lexItem('ok'),
    lexItem('claimed', { verification: 'claimed' }),
    lexItem('unknown', { verification: 'unknown' }),
    lexItem('gone', { status: 'superseded' }),
    lexItem('other', { scopeKey: OTHER }),
  ]
  const reader = createInMemoryMemoryReader({ items })
  const query = queryOf(LEX_QUERY)
  const only = await retrieveForAssembly({ query, reader, models: { available: false } })
  assert.equal(only.status, 'selected')
  assert.deepEqual(only.items.map((i) => i.itemId), ['ok'])
  assert.ok(only.gate.every((g) => g.itemId === 'ok'))
  assert.equal(only.crossScope, false)
  const excluded = await retrieveForAssembly({ query, reader, models: { available: false }, excludeIds: ['ok'] })
  assert.equal(excluded.status, 'zero'); assert.deepEqual(excluded.items, [])
  const denied = queryOf(LEX_QUERY, { plan: { allowCrossScope: false, sourceScopes: [OTHER] } })
  assert.deepEqual((await retrieveForAssembly({ query: denied, reader, models: { available: false } })).items.map((i) => i.itemId), ['ok'])
  const crossQuery = queryOf(LEX_QUERY, { plan: { allowCrossScope: true, sourceScopes: [OTHER] } })
  const crossed = await retrieveForAssembly({ query: crossQuery, reader, models: { available: false } })
  assert.equal(crossed.crossScope, true)
  assert.deepEqual(crossed.items.map((i) => i.itemId).sort(), ['ok', 'other'])
  assert.equal(crossed.items.find((i) => i.itemId === 'other').scopeKey, OTHER)
  const leaky = { searchLexical: () => [{ item: lexItem('leak', { scopeKey: OTHER }), matchedTerms: ['sqlite'], lexicalScore: 1 }, { item: lexItem('ok2'), matchedTerms: ['sqlite'], lexicalScore: 1 }] }
  const guarded = await retrieveForAssembly({ query, reader: leaky, models: { available: false } })
  assert.deepEqual(guarded.items.map((i) => i.itemId), ['ok2'])
  assert.ok(guarded.reasons.includes('scope-violation-dropped:1'))
})

test('M3-R-04 dense-only semantic hit (no lexical overlap) is selected from an injected model; missing/mismatched models are explicit', async () => {
  const DENSE_QUERY = '以前我们怎么解决数据库写事务排队的问题？'
  const item = lexItem('dense-1', { title: '历史事故复盘', summary: '高并发时写入串行化与重试退避', vector: new Float32Array([1, 0]) })
  const model = { modelId: 'fake-embed', modelVersion: 'v1', dim: 2 }
  const reader = createInMemoryMemoryReader({ items: [item], model })
  const query = queryOf(DENSE_QUERY)
  const calls = []
  const models = { ...model, embed: async (text) => { calls.push(text); return [1, 0] } }
  const hit = await retrieveForAssembly({ query, reader, models })
  assert.equal(hit.status, 'selected')
  assert.equal(calls.length, 1); assert.equal(calls[0], query.semanticText)
  assert.deepEqual(hit.items.map((i) => i.itemId), ['dense-1'])
  assert.equal(hit.channels.lexical.candidates, 0)
  assert.equal(hit.channels.dense.status, 'ok')
  assert.equal(hit.channels.dense.candidates, 1)
  assert.equal(hit.channels.dense.modelKey, 'fake-embed|v1|2')
  assert.equal(hit.items[0].rankReason, 'dense-calibrated')
  assert.ok(hit.items[0].scores.dense > 0.99)
  assert.equal(hit.items[0].scores.rerank, null)
  assert.equal(hit.channels.rerank.status, 'unavailable')
  const noModel = await retrieveForAssembly({ query, reader })
  assert.equal(noModel.status, 'zero'); assert.deepEqual(noModel.items, [])
  assert.equal(noModel.channels.dense.status, 'unavailable'); assert.equal(noModel.channels.dense.reason, 'model-embed-unavailable')
  assert.ok(noModel.reasons.includes('dense-unavailable'))
  const undefinedModel = await retrieveForAssembly({ query, reader, models: undefined })
  assert.equal(undefinedModel.status, 'zero')
  const wrongDim = await retrieveForAssembly({ query, reader, models: { ...model, embed: async () => [1, 0, 0] } })
  assert.equal(wrongDim.status, 'zero')
  assert.equal(wrongDim.channels.dense.status, 'unavailable'); assert.equal(wrongDim.channels.dense.reason, 'M3_EMBED_INVALID')
  const otherVersion = await retrieveForAssembly({ query, reader, models: { modelId: 'fake-embed', modelVersion: 'v2', dim: 2, embed: async () => [1, 0] } })
  assert.equal(otherVersion.status, 'zero'); assert.equal(otherVersion.channels.dense.status, 'ok'); assert.equal(otherVersion.channels.dense.candidates, 0)
  const zeroVec = await retrieveForAssembly({ query, reader, models: { ...model, embed: async () => [0, 0] } })
  assert.equal(zeroVec.status, 'zero'); assert.equal(zeroVec.channels.dense.reason, 'M3_EMBED_INVALID')
  let offCalls = 0
  const off = await retrieveForAssembly({ query: queryOf(DENSE_QUERY, { plan: { dense: 'off' } }), reader, models: { ...model, embed: async () => { offCalls += 1; return [1, 0] } } })
  assert.equal(off.status, 'zero'); assert.equal(off.channels.dense.status, 'off'); assert.equal(off.channels.dense.reason, 'channel-disabled'); assert.equal(offCalls, 0)
  const on = await retrieveForAssembly({ query: queryOf(DENSE_QUERY, { plan: { dense: 'on' } }), reader, models: { available: false, reason: 'model-embed-unavailable' } })
  assert.equal(on.status, 'unavailable'); assert.deepEqual(on.items, []); assert.ok(on.reasons.includes('dense-required-unavailable')); assert.equal(on.injectionText, '')
  const mixed = createInMemoryMemoryReader({ items: [item, lexItem('lex')], model })
  const onMixed = await retrieveForAssembly({ query: queryOf(LEX_QUERY, { plan: { dense: 'on' } }), reader: mixed, models: { ...model, embed: async () => { throw new Error('down') } } })
  assert.equal(onMixed.status, 'unavailable'); assert.deepEqual(onMixed.items, []); assert.equal(onMixed.channels.dense.status, 'unavailable'); assert.equal(onMixed.channels.dense.reason, 'dense-failed')
})

test('M3-R-05 reranker: negative probability vetoes strong lexical hits; positive rerank reorders; failures degrade explicitly', async () => {
  const q = '以前 SQLite 锁超时经验怎么解决'
  const a = lexItem('high', { title: 'SQLite 锁超时经验：高置信方案', summary: 'SQLite 锁超时经验：高置信处理步骤。' })
  const b = lexItem('low', { title: 'SQLite 锁超时经验：低置信方案', summary: 'SQLite 锁超时经验：低置信处理步骤。' })
  const reader = createInMemoryMemoryReader({ items: [a, b] })
  const query = queryOf(q)
  const seen = []
  const positive = await retrieveForAssembly({ query, reader, models: { available: true, rerank: async (text, passage) => { seen.push([text, passage]); return passage.includes('高置信') ? 3 : -3 } } })
  assert.equal(seen.length, 2)
  assert.equal(seen[0][0], query.semanticText)
  assert.deepEqual(positive.items.map((i) => i.itemId), ['high'])
  assert.equal(positive.items[0].rankReason, 'rerank+lexical')
  assert.ok(positive.items[0].scores.rerank > 0.9)
  const lowGate = positive.gate.find((g) => g.itemId === 'low')
  assert.equal(lowGate.passed, false); assert.equal(lowGate.reason, 'rerank-negative'); assert.ok(lowGate.signals.rerankProb < DEFAULT_GATE_THRESHOLDS.rerankMinProb)
  assert.equal(positive.channels.rerank.status, 'ok')
  const allNegative = await retrieveForAssembly({ query, reader, models: { rerank: async () => -4 } })
  assert.equal(allNegative.status, 'zero'); assert.deepEqual(allNegative.items, [])
  assert.ok(allNegative.gate.every((g) => g.reason === 'rerank-negative'))
  assert.ok(allNegative.reasons.includes('below-threshold'))
  const degraded = await retrieveForAssembly({ query, reader, models: { rerank: async () => { throw new Error('rerank broken') } } })
  assert.equal(degraded.channels.rerank.status, 'degraded')
  assert.equal(degraded.channels.rerank.reason, 'rerank-partial-or-failed')
  assert.ok(degraded.reasons.includes('rerank-failed'))
  assert.ok(degraded.reasons.includes('rerank-signal-incomplete'))
  assert.equal(degraded.status, 'selected')
  assert.ok(degraded.items.every((i) => i.scores.rerank === null && i.rankReason === 'lexical-strong'))
  const nan = await retrieveForAssembly({ query, reader, models: { rerank: async () => Number.NaN } })
  assert.equal(nan.channels.rerank.status, 'degraded'); assert.ok(nan.reasons.includes('rerank-failed'))
})

test('M3-R-06 candidate bound: only the top 16 of ≤20-per-channel fused candidates reach rerank; selection stops at 2', async () => {
  const items = Array.from({ length: 25 }, (_, i) => lexItem('it-' + String(i).padStart(2, '0')))
  const reader = createInMemoryMemoryReader({ items })
  let calls = 0
  const result = await retrieveForAssembly({ query: queryOf(LEX_QUERY), reader, models: { rerank: async () => { calls += 1; return 2 } } })
  assert.equal(calls, 16)
  assert.equal(result.channels.lexical.candidates, 20)
  assert.equal(result.channels.rerank.candidates, 16)
  assert.equal(result.gate.length, 16)
  assert.equal(result.items.length, 2)
  assert.ok(result.reasons.includes('max-selected-reached'))
  assert.equal(result.channels.dense.status, 'unavailable')
})

test('M3-R-07 token budget admits whole lines only: tight maxTokens yields zero with explicit reason; limits are honored', async () => {
  const reader = createInMemoryMemoryReader({ items: [lexItem('a'), lexItem('b'), lexItem('c')] })
  const tight = queryOf(LEX_QUERY, { plan: { limits: { maxTokens: 40 } } })
  const result = await retrieveForAssembly({ query: tight, reader, models: { available: false } })
  assert.equal(result.status, 'zero'); assert.deepEqual(result.items, []); assert.equal(result.injectionText, '')
  assert.ok(result.reasons.includes('association-token-budget'))
  assert.ok(result.gate.some((g) => g.passed === true), 'candidates passed relevance but no whole line fit the budget')
  const one = await retrieveForAssembly({ query: queryOf(LEX_QUERY, { plan: { limits: { maxSelected: 1 } } }), reader, models: { available: false } })
  assert.equal(one.items.length, 1)
  assert.ok(one.reasons.includes('max-selected-reached'))
  const counted = await retrieveForAssembly({ query: queryOf(LEX_QUERY), reader, models: { available: false }, tokenize: (s) => Array.from(s).length * 2, tokenizerId: 'double-codepoint' })
  assert.equal(counted.tokens.tokenizerId, 'double-codepoint')
  assert.ok(counted.status === 'selected' || counted.status === 'zero')
  assert.equal(counted.tokens.selected, counted.items.length === 0 ? 0 : Array.from(counted.injectionText).length * 2)
})

test('M3-R-08 deadlines are explicit and zero-injection: hung embedding or reranker never blocks the assembly', async () => {
  const DENSE_QUERY = '以前我们怎么解决数据库写事务排队的问题？'
  const denseItem = lexItem('dense-1', { title: '历史事故复盘', summary: '高并发时写入串行化与重试退避', vector: new Float32Array([1, 0]) })
  const model = { modelId: 'fake-embed', modelVersion: 'v1', dim: 2 }
  const denseReader = createInMemoryMemoryReader({ items: [denseItem], model })
  const t0 = Date.now()
  const hungEmbed = await retrieveForAssembly({ query: queryOf(DENSE_QUERY), reader: denseReader, models: { ...model, embed: () => new Promise(() => {}) }, deadlineMs: 30 })
  assert.equal(hungEmbed.status, 'deadline-exceeded')
  assert.equal(hungEmbed.channels.dense.status, 'deadline-exceeded')
  assert.ok(hungEmbed.reasons.includes('deadline-exceeded'))
  assert.deepEqual(hungEmbed.items, [])
  assert.ok(Date.now() - t0 < 2000)
  const lexReader = createInMemoryMemoryReader({ items: [lexItem('a')] })
  const hungRerank = await retrieveForAssembly({ query: queryOf(LEX_QUERY), reader: lexReader, models: { rerank: () => new Promise(() => {}) }, deadlineMs: 30 })
  assert.equal(hungRerank.channels.rerank.status, 'degraded')
  assert.ok(hungRerank.reasons.includes('rerank-deadline'))
  assert.equal(hungRerank.items.every((i) => i.scores.rerank === null), true)
  assert.ok(['deadline-exceeded', 'zero', 'selected'].includes(hungRerank.status))
  if (hungRerank.status !== 'selected') assert.deepEqual(hungRerank.items, [])
})

test('M3-R-09 not-needed queries skip retrieval; lexical channel failure is traced and isolated', async () => {
  const b = buildQueryContextBundle({ view: EMPTY_VIEW, scopeKey: WS, workspaceKey: WS, observation: { text: '继续', turnKey: 't', sourcePointer: null, sessionId: 's' } })
  const skippedPlan = planMemoryQuery(b, { status: 'none', mentions: [] })
  assert.equal(skippedPlan.needRetrieval, false)
  const neverCalled = { searchLexical: () => { throw new Error('must not be called') } }
  const skipped = await retrieveForAssembly({ query: skippedPlan, reader: neverCalled })
  assert.equal(skipped.status, 'skipped'); assert.ok(skipped.reasons.includes('current-work-not-search')); assert.deepEqual(skipped.items, [])
  const broken = { searchLexical: () => { throw new Error('index offline') } }
  const failed = await retrieveForAssembly({ query: queryOf(LEX_QUERY), reader: broken, models: { available: false } })
  assert.equal(failed.channels.lexical.status, 'unavailable'); assert.equal(failed.channels.lexical.reason, 'lexical-failed')
  assert.ok(failed.reasons.includes('lexical-unavailable'))
  assert.equal(failed.status, 'zero'); assert.deepEqual(failed.items, [])
  const noReader = await retrieveForAssembly({ query: queryOf(LEX_QUERY), reader: null })
  assert.equal(noReader.status, 'unavailable'); assert.ok(noReader.reasons.includes('reader-unavailable'))
  const noScope = await retrieveForAssembly({ query: { ...queryOf(LEX_QUERY), scope: { scopeKey: '' } }, reader: createInMemoryMemoryReader({ items: [] }) })
  assert.equal(noScope.status, 'unavailable'); assert.ok(noScope.reasons.includes('missing-scope'))
})
