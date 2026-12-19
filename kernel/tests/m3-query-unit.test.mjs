/**
 * M3 query-context unit tests: pure bundle / reference binding / planner.
 * No database, no model, no network; synthetic rows only.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildQueryContextBundle, bundleHashOf, canonicalStringify, QUERY_BUNDLE_SCHEMA_VERSION } from '../continuity/query-bundle.js'
import { resolveReferences } from '../continuity/reference-resolver.js'
import { planMemoryQuery, MEMORY_QUERY_LIMITS, DEFAULT_QUERY_DEADLINE_MS } from '../continuity/query-planner.js'

const WS = 'c:/Work/App'
const THREAD = 'th_current'
const BASE_VIEW = {
  goal: '完成 M3 检索', constraints: ['仅本地 SQLite'], plan: ['接入联想'], done: [],
  decisions: ['联想不挤占规则'], deliverables: [], blockers: ['向量模型未接'], next_steps: ['补测试'],
}
function bundleOf({ text = '', view = BASE_VIEW, verifiedArtifacts = [], claimedArtifacts = [], scopeKey = WS, corrections = [], sources } = {}) {
  const observation = text === '' ? null : { text, turnKey: 'turn-1', sourcePointer: { surface: 'synthetic', turn: 1 }, sessionId: 'sess-1' }
  return buildQueryContextBundle({
    view, revision: { revisionId: 'rev-1', revisionNo: 2, revisionHash: 'h'.repeat(64), asOfSeq: 9 },
    binding: { bindingId: 'bind-1', threadId: THREAD, workspaceKey: scopeKey },
    scopeKey, workspaceKey: scopeKey, sessionId: 'sess-1', contextEpoch: 0, asOfSeq: 9,
    observation, verifiedArtifacts, claimedArtifacts, corrections, ...(sources ? { retrievalSources: sources } : {}),
  })
}
const sha256 = 'a'.repeat(64)
const OTHER = 'c:/Work/Other'
function item(id, extra = {}) {
  return { id, type: 'report', itemKind: 'report', title: '条目' + id, scopeKey: WS, verification: 'verified', status: 'active', contentHash: sha256, ...extra }
}

test('M3-Q-01 query bundle is built from committed work fields, real utterance and explicit source availability', () => {
  const verifiedArtifacts = [{ id: 'doc-1', itemKind: 'report', title: '迁移报告', path: 'docs/迁移报告.md', contentHash: sha256, scopeKey: WS, verification: 'verified' }]
  const view = {
    ...BASE_VIEW,
    done: ['完成骨架', { text: '已完成并核验的卡片', verification: 'verified' }, { text: '未经核验的完成声称', verification: 'claimed' }],
    deliverables: [
      { title: '已验证交付物', path: 'out/a.md', verification: 'verified' },
      { title: '未验证交付物', path: 'out/b.md', verification: 'claimed' },
    ],
  }
  const b = bundleOf({ text: '以前怎么解决 SQLite 锁超时？', view, verifiedArtifacts })
  assert.equal(b.schemaVersion, QUERY_BUNDLE_SCHEMA_VERSION)
  assert.equal(b.scopeKey, WS)
  assert.equal(b.binding.threadId, THREAD)
  assert.equal(b.binding.revisionId, 'rev-1')
  assert.equal(b.binding.revisionNo, 2)
  assert.equal(b.asOfSeq, 9)
  assert.equal(b.work.goal, '完成 M3 检索')
  assert.deepEqual(b.work.constraints.map((x) => x.text), ['仅本地 SQLite'])
  assert.deepEqual(b.work.plan.map((x) => x.text), ['接入联想'])
  assert.deepEqual(b.work.openItems.map((x) => x.text), ['向量模型未接', '补测试'])
  assert.equal(b.work.decisions[0].text, '联想不挤占规则')
  const verifiedIds = b.work.verifiedDeliverables.map((r) => r.id)
  assert.ok(verifiedIds.includes('doc-1'))
  assert.ok(!verifiedIds.includes('deliverable:out/b.md'))
  assert.ok(b.work.claimedDeliverables.some((r) => r.path === 'out/b.md'))
  assert.deepEqual(b.work.doneVerified.map((x) => x.text), ['已完成并核验的卡片'])
  assert.equal(b.utterance.text, '以前怎么解决 SQLite 锁超时？')
  assert.equal(b.utterance.turnKey, 'turn-1')
  assert.equal(b.sources.length, 7)
  for (const s of b.sources) { assert.equal(s.status, 'unavailable'); assert.equal(s.reason, 'not-reported') }
  assert.equal(b.provenance.goal.source, 'work_revision')
  assert.equal(b.provenance.utterance.source, 'observation')
  assert.match(b.bundleHash, /^[0-9a-f]{64}$/)
  assert.equal(b.bundleId, 'qb_' + b.bundleHash.slice(0, 24))
  assert.equal(bundleHashOf(b), b.bundleHash)
  assert.equal(Object.isFrozen(b.work), true)
  const again = bundleOf({ text: '以前怎么解决 SQLite 锁超时？', view, verifiedArtifacts })
  assert.equal(again.bundleId, b.bundleId, 'bundle identity is deterministic')
  const withSources = bundleOf({ text: 'x', sources: [{ id: 'memory.deliverable', domain: 'memory', status: 'available' }, { id: 'model.embed', domain: 'model', available: false, reason: 'model-embed-unavailable' }] })
  assert.equal(withSources.sources.find((s) => s.id === 'memory.deliverable').status, 'available')
  const embed = withSources.sources.find((s) => s.id === 'model.embed')
  assert.equal(embed.status, 'unavailable'); assert.equal(embed.reason, 'model-embed-unavailable')
  assert.equal(withSources.sources.find((s) => s.id === 'memory.gam').reason, 'not-reported')
  assert.equal(typeof canonicalStringify({ b: 1, a: undefined, c: [2] }), 'string')
})

test('M3-Q-02 empty goal is never fabricated from the utterance; corrections are preserved', () => {
  const b = bundleOf({ text: '这个 SQLite 迁移先不动', view: { ...BASE_VIEW, goal: '' }, corrections: [{ term: '写时复制', oldTerm: '悲观锁', correctedAt: '2026-12-19T01:00:00Z' }] })
  assert.equal(b.work.goal, null)
  assert.equal(b.provenance.goal.hash, null)
  assert.equal(b.corrections.length, 1)
  assert.equal(b.corrections[0].term, '写时复制')
  assert.equal(b.corrections[0].oldTerm, '悲观锁')
  assert.equal(b.utterance.text, '这个 SQLite 迁移先不动')
})

test('M3-Q-03 exact path resolves uniquely inside scope; other scopes and duplicate paths never guess', () => {
  const docs = [
    item('doc-1', { title: '迁移报告', path: 'docs/迁移报告.md', originThreadId: 'th_other' }),
    item('doc-other', { title: '迁移报告', path: 'docs/迁移报告.md', scopeKey: OTHER }),
  ]
  const b = bundleOf({ text: '请参考 docs/迁移报告.md 里的锁超时结论' })
  const r = resolveReferences(b, { items: docs })
  assert.equal(r.status, 'bound')
  assert.equal(r.mentions.length, 1)
  assert.equal(r.mentions[0].rule, 'exact_path')
  assert.equal(r.mentions[0].resolved.id, 'doc-1')
  assert.equal(r.mentions[0].resolved.scopeKey, WS)
  assert.equal(r.mentions[0].resolved.path, 'docs/迁移报告.md')
  const onlyOther = resolveReferences(b, { items: [docs[1]] })
  assert.equal(onlyOther.status, 'unbound')
  const duplicate = resolveReferences(b, { items: [...docs, item('doc-2', { title: '另一份', path: 'docs/迁移报告.md' })] })
  assert.equal(duplicate.status, 'ambiguous')
  assert.equal(duplicate.mentions[0].candidates.length, 2)
  assert.equal(planMemoryQuery(b, duplicate).needRetrieval, false)
  assert.equal(planMemoryQuery(b, duplicate).reason, 'reference-ambiguous')
})

test('M3-Q-04 retrospective reference: unique verified antecedent binds, two reports are ambiguous with pointer-only candidates', () => {
  const r1 = item('r-1', { title: '迁移报告', path: 'docs/r1.md', originThreadId: 'th_old_1', observedAt: '2026-12-18T01:00:00Z', summary: '内部总结不应出现在候选列表' })
  const r2 = item('r-2', { title: '回归报告', path: 'docs/r2.md', originThreadId: 'th_old_2', observedAt: '2026-12-17T01:00:00Z' })
  const r3 = item('r-3', { title: '性能报告', path: 'docs/r3.md', originThreadId: 'th_old_3', observedAt: '2026-12-16T01:00:00Z' })
  const ambiguousBundle = bundleOf({ text: '上次那份报告里锁超时是怎么解决的？' })
  const amb = resolveReferences(ambiguousBundle, { items: [r1, r2, r3, r1, r2] })
  assert.equal(amb.mentions.length, 1)
  assert.equal(amb.mentions[0].kindHint, 'report')
  assert.equal(amb.mentions[0].status, 'ambiguous')
  assert.equal(amb.status, 'ambiguous')
  const cands = amb.mentions[0].candidates
  assert.equal(cands.length, 3)
  for (const c of cands) {
    assert.deepEqual(Object.keys(c).sort(), ['id', 'scopeKey', 'title', 'type', 'why'])
    assert.equal('summary' in c, false)
  }
  assert.equal(amb.queryAnchor, undefined)
  const ambPlan = planMemoryQuery(ambiguousBundle, amb)
  assert.equal(ambPlan.needRetrieval, false)
  assert.equal(ambPlan.reason, 'reference-ambiguous')
  assert.ok(ambPlan.references.length >= 1)

  // cross-scope rows never count as antecedents
  const otherScope = item('r-x', { title: '外部报告', scopeKey: OTHER })
  const uniqueBundle = bundleOf({ text: '上次那份报告里锁超时是怎么解决的？' })
  const uniq = resolveReferences(uniqueBundle, { items: [r1, r2, r3, otherScope] })
  assert.equal(uniq.mentions[0].status, 'ambiguous')
  const one = resolveReferences(uniqueBundle, { items: [r2] })
  assert.equal(one.status, 'bound')
  assert.equal(one.mentions[0].resolved.id, 'r-2')
  assert.equal(one.mentions[0].rule, 'unique_antecedent')

  // claimed / unknown antecedents are never bound as facts
  const claimed = { ...r1, id: 'r-claimed', verification: 'claimed' }
  const none = resolveReferences(uniqueBundle, { items: [claimed] })
  assert.equal(none.status, 'unbound')
  const nonePlan = planMemoryQuery(uniqueBundle, none)
  assert.equal(nonePlan.needRetrieval, false)
  assert.equal(nonePlan.reason, 'reference-unbound')
})

test('M3-Q-05 deictic/elliptic reference only binds current-thread verified deliverables or recently named entities', () => {
  const currentDoc = item('d-1', { type: 'document', itemKind: 'document', title: '接口文档', path: 'docs/api.md', originThreadId: THREAD })
  const otherReport = item('r-1', { title: '迁移报告', path: 'docs/r1.md', originThreadId: 'th_other' })
  const b = bundleOf({ text: '把它改完' })
  const bound = resolveReferences(b, { items: [currentDoc, otherReport] })
  assert.equal(bound.status, 'bound')
  assert.equal(bound.mentions.length, 1)
  assert.equal(bound.mentions[0].surface, '它')
  assert.equal(bound.mentions[0].resolved.id, 'd-1')
  assert.equal(bound.mentions[0].rule, 'unique_antecedent')
  const contPlan = planMemoryQuery(b, bound)
  assert.equal(contPlan.needRetrieval, false)
  assert.ok(['bound-artifact-continuation', 'current-work-not-search'].includes(contPlan.reason))
  // A bound continuation that also carries new topic words still stays on current work.
  const contTopic = bundleOf({ text: '把它改完，然后补 SQLite 锁超时回归测试' })
  const contTopicRes = resolveReferences(contTopic, { items: [currentDoc, otherReport] })
  assert.equal(contTopicRes.status, 'bound')
  const contTopicPlan = planMemoryQuery(contTopic, contTopicRes)
  assert.equal(contTopicPlan.needRetrieval, false)
  assert.equal(contTopicPlan.reason, 'bound-artifact-continuation')

  const secondDoc = item('d-2', { type: 'document', itemKind: 'document', title: '发布文档', path: 'docs/release.md', originThreadId: THREAD })
  const ambiguous = resolveReferences(b, { items: [currentDoc, secondDoc, otherReport] })
  assert.equal(ambiguous.status, 'ambiguous')
  assert.equal(ambiguous.mentions[0].candidates.length, 2)
  assert.equal(planMemoryQuery(b, ambiguous).needRetrieval, false)

  const unrelated = resolveReferences(b, { items: [otherReport] })
  assert.equal(unrelated.status, 'unbound')
  assert.equal(planMemoryQuery(b, unrelated).needRetrieval, false)
  // A claimed current deliverable is still not an anchor.
  const claimedCurrent = { ...currentDoc, id: 'd-claimed', verification: 'claimed' }
  assert.equal(resolveReferences(b, { items: [claimedCurrent] }).status, 'unbound')
  // Recently named entity wins over origin-thread fallback when unique.
  const named = resolveReferences(b, { items: [currentDoc, otherReport], recentlyNamed: ['r-1'] })
  assert.equal(named.status, 'bound')
  assert.equal(named.mentions[0].resolved.id, 'r-1')
  // Out-of-scope recently named id never leaks.
  const leak = resolveReferences(b, { items: [currentDoc, item('x', { scopeKey: OTHER, title: '外部' })], recentlyNamed: ['x'] })
  assert.equal(leak.status, 'bound')
  assert.equal(leak.mentions[0].resolved.id, 'd-1')
})

test('M3-Q-06 short/generic/status-only utterances never become long-term queries', () => {
  for (const text of ['继续', '接着写', '继续吧', '做到哪了', '现在呢', '下一步', '好的', '把它做完', '改完它', '上次那份报告接着写', '和上次那个一起写']) {
    const b = bundleOf({ text })
    const res = resolveReferences(b, { items: [] })
    const plan = planMemoryQuery(b, res)
    assert.equal(plan.needRetrieval, false, JSON.stringify(text) + ' must not retrieve; got ' + JSON.stringify(plan.reason))
  }
  const noText = planMemoryQuery(bundleOf({ text: '' }), { status: 'none', mentions: [] })
  assert.equal(noText.needRetrieval, false); assert.equal(noText.reason, 'empty-utterance')
  const plain = bundleOf({ text: '继续' })
  assert.equal(planMemoryQuery(plain, { status: 'none', mentions: [] }).reason, 'current-work-not-search')
})

test('M3-Q-06b compositional status/social glue never hides a real domain topic', () => {
  for (const text of ['帮我看看报告进度', '谢谢，辛苦了', '麻烦你帮我检查一下当前任务进展怎么样了', '谢谢，请继续刚才的工作', '接着写上次那份报告吧', '好的，收到，辛苦了', 'please continue', 'Thanks, okay.']) {
    const plan = planMemoryQuery(bundleOf({ text }), { status: 'none', mentions: [] })
    assert.equal(plan.needRetrieval, false, JSON.stringify(text) + ' must not retrieve; got ' + JSON.stringify(plan.reason))
    assert.equal(plan.reason, 'current-work-not-search', JSON.stringify(text))
  }
  for (const text of ['帮我看看发票报销进度', '谢谢你，上次 SQLite 锁超时怎么解决的？', '请继续修复 SQLite 锁超时问题', '健康检查偶发失败怎么排查？']) {
    const plan = planMemoryQuery(bundleOf({ text }), { status: 'none', mentions: [] })
    assert.equal(plan.needRetrieval, true, JSON.stringify(text) + ' carries a real domain topic and must stay searchable')
  }
})

test('M3-Q-07 explicit history question with an information-bearing topic builds a bounded MemoryQuery', () => {
  const b = bundleOf({
    text: '以前我们怎么解决 SQLite 迁移时锁超时的问题？',
    view: { ...BASE_VIEW, goal: '长目标'.repeat(300), blockers: ['补测试'.repeat(50)] },
  })
  const plan = planMemoryQuery(b, { status: 'none', mentions: [] })
  assert.equal(plan.needRetrieval, true)
  assert.equal(plan.schemaVersion, 1)
  assert.match(plan.queryId, /^mq_[0-9a-f]{24}$/)
  assert.equal(plan.bundleHash, b.bundleHash)
  assert.ok(Array.from(plan.semanticText).length <= 160)
  assert.ok(plan.semanticText.includes('sqlite'), 'semantic text is normalized')
  assert.equal(plan.channels.lexical, true)
  assert.equal(plan.channels.dense, 'auto')
  assert.equal(plan.deadlineMs, DEFAULT_QUERY_DEADLINE_MS)
  assert.deepEqual({ ...plan.limits }, { ...MEMORY_QUERY_LIMITS })
  assert.equal(plan.scope.scopeKey, WS)
  assert.equal(plan.scope.allowCrossScope, false)
  assert.deepEqual(plan.scope.sourceScopes, [])
  const sqlite = plan.lexical.should.find((t) => t.term === 'sqlite')
  assert.ok(sqlite && sqlite.weight === 2, 'utterance term carries weight 2')
  assert.ok(plan.lexical.should.every((t) => t.weight > 0))
  const again = planMemoryQuery(b, { status: 'none', mentions: [] })
  assert.equal(again.queryId, plan.queryId, 'same context -> same query id')
  const changed = bundleOf({ text: '以前我们怎么解决 SQLite 迁移时锁超时的问题？', view: { ...BASE_VIEW, goal: '另一个目标' } })
  assert.notEqual(planMemoryQuery(changed, { status: 'none', mentions: [] }).queryId, plan.queryId)
})

test('M3-Q-08 bound retrospective reference anchors the query; pure continuation stays on current work', () => {
  const r1 = item('r-1', { title: '迁移报告', path: 'docs/r1.md', originThreadId: 'th_old' })
  const history = bundleOf({ text: '之前那份迁移报告里 SQLite 锁超时是怎么解决的？' })
  const res = resolveReferences(history, { items: [r1] })
  assert.equal(res.status, 'bound')
  const plan = planMemoryQuery(history, res)
  assert.equal(plan.needRetrieval, true)
  assert.ok(plan.anchors.some((a) => a.id === 'r-1' && a.type === 'report'))
  assert.ok(plan.semanticText.startsWith('迁移报告'), 'anchor text leads the semantic query')
  const rep = plan.lexical.should.find((t) => t.term === 'r1') || plan.lexical.should.find((t) => t.term === 'sqlite')
  assert.ok(rep, 'anchor path or utterance terms are present')

  const cont = bundleOf({ text: '把之前那份迁移报告里的锁超时部分改完' })
  const cres = resolveReferences(cont, { items: [r1] })
  assert.equal(cres.status, 'bound')
  const cplan = planMemoryQuery(cont, cres)
  assert.equal(cplan.needRetrieval, false)
  assert.equal(cplan.reason, 'bound-artifact-continuation')
})

test('M3-Q-09 corrections weight the new term, exclude the old term, and scope/dense options are explicit', () => {
  const b = bundleOf({
    text: '以前怎么解决 SQLite 锁超时的经验？',
    corrections: [{ term: '写时复制', oldTerm: '悲观锁' }],
  })
  const plan = planMemoryQuery(b, { status: 'none', mentions: [] }, { dense: 'on', allowCrossScope: true, sourceScopes: ['c:/Work/Other', 'c:/Work/Other', '', 3], deadlineMs: 120 })
  assert.equal(plan.channels.dense, 'on')
  assert.equal(plan.scope.allowCrossScope, true)
  assert.deepEqual(plan.scope.sourceScopes, ['c:/Work/Other'])
  assert.equal(plan.deadlineMs, 120)
  assert.ok(plan.lexical.excludeTerms.includes('悲观'), 'old term bigram is excluded')
  assert.equal(plan.lexical.should.some((t) => plan.lexical.excludeTerms.includes(t.term)), false)
  assert.ok(plan.lexical.should.filter((t) => t.weight === 4).length >= 1, 'correction terms carry the highest weight')
  assert.equal(plan.semanticText.includes('悲观锁'), false)
  const off = planMemoryQuery(b, { status: 'none', mentions: [] }, { dense: 'off' })
  assert.equal(off.channels.dense, 'off')
  assert.equal(off.scope.allowCrossScope, false)
  assert.equal(off.deadlineMs, 250)
  const defaults = planMemoryQuery(b, { status: 'none', mentions: [] })
  assert.equal(defaults.channels.dense, 'auto')
})
