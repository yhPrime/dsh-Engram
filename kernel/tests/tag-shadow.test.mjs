/**
 * 类型路由影子对比（P1 · 只计算、不改默认召回）
 *  - extractQueryTags：规范名/别名命中 intent，按面分组；无命中=三个空面（0.37：object 面已删）；
 *  - rankByTags：动作 0.55 / 主题 0.30 加权覆盖 + G 质量分；类型完全不参与；
 *  - engram_recall：默认不输出 tagShadow；显式 tagShadow / config.tagShadow 才追加元数据，
 *    且 candidates 顺序/数量不变；overlapAt5 是标签 top5 与当前候选 top5 的交集数。
 * Run: node kernel/tests/tag-shadow.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { extractQueryTags } from '../tag-registry.js'
import { rankByTags, TAG_FACET_WEIGHTS } from '../tag-rank.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-tag-shadow-')), '.exp')
const iso = (daysAgo = 0) => new Date(Date.now() - daysAgo * 86400000).toISOString()
let idSeq = 0

function row(overrides = {}) {
  idSeq += 1
  return {
    id: `ex_${idSeq}`,
    intent: '提交 PPT 文件',
    action: `做法${idSeq}`,
    context: [],
    G: 0.8,
    GOutcome: 0.8,
    GSource: 'outcome',
    ts: iso(1),
    lastSeenAt: iso(1),
    verdict: 'decided',
    deleted_at: null,
    superseded_by: null,
    retired_at: null,
    typeId: 'ty_ppt',
    typeName: 'PPT / 课件',
    ...overrides,
  }
}

const storeOf = (experiences) => ({ version: 1, types: [{ id: 'ty_ppt', name: 'PPT / 课件', description: '' }], experiences })

check('extractQueryTags：规范名/别名/intent 词面命中，按面分组（产物词归主题面）', () => {
  const research = extractQueryTags('给研学课 PPT 插一页过渡页')
  // 0.37：object 面物理删除，PPT 这类产物词不再抽成标签；研学课 走主题面。
  assert.deepEqual(research.topic, ['研学课'])
  assert.deepEqual(research.action, [])
  assert.deepEqual(research.quality, [])
  assert.equal('object' in research, false, 'object 面已删除')

  const alias = extractQueryTags('git commit 一下')
  assert.deepEqual(alias.action, ['提交'])

  // 同面重叠词只留更具体的：React 客户端 不该再带出主题 客户端。
  const client = extractQueryTags('改 React 客户端 的 client.js')
  assert.ok(client.topic.includes('React 客户端'))
  assert.equal(client.topic.includes('客户端'), false, '同面重叠时保留更具体的标签')

  const quality = extractQueryTags('避免假绿与负控，检查通过率分母')
  assert.ok(quality.quality.includes('假绿'))
  assert.ok(quality.quality.includes('负控'))
  assert.ok(quality.quality.includes('分母'))
})

check('extractQueryTags：无命中/空意图都返回三个空面，不调模型', () => {
  for (const intent of ['随便聊两句天气', '', null, undefined]) {
    const tags = extractQueryTags(intent)
    assert.deepEqual(Object.keys(tags).sort(), ['action', 'quality', 'topic'])
    assert.equal(tags.action.length + tags.topic.length + tags.quality.length, 0)
  }
})

check('rankByTags：对象面权重已删除，动作 0.55 仍主导主题 0.30', () => {
  const store = storeOf([
    row({ id: 'ex_both', action: '两者都有', context: ['提交', '研学课'], G: 1 }),
    row({ id: 'ex_action', action: '只有动作', context: ['提交'], G: 1 }),
    row({ id: 'ex_topic', action: '只有主题', context: ['研学课'], G: 1 }),
    row({ id: 'ex_other', action: '不相关', context: ['社交'], G: 1 }),
  ])
  const ranked = rankByTags(store, '提交 研学课 文件')
  assert.equal(TAG_FACET_WEIGHTS.object, undefined, '对象面已从权重表删除')
  assert.equal(TAG_FACET_WEIGHTS.topic, 0.30, '主题面权重仍是 0.30')
  assert.ok(TAG_FACET_WEIGHTS.action > TAG_FACET_WEIGHTS.topic, '动作面权重必须高于主题面')
  // 动作+主题双命中覆盖率最高；只命中动作面高于只命中主题面（0.55 > 0.30）。
  assert.deepEqual(ranked.top.map((item) => item.id), ['ex_both', 'ex_action', 'ex_topic'])
  const byId = new Map(ranked.top.map((item) => [item.id, item]))
  assert.equal(byId.get('ex_both').coverage, 1, '动作+主题都命中即满覆盖')
  // 覆盖度在「查询实际带的面」上归一：分母 = 0.55 + 0.30 = 0.85。
  assert.equal(byId.get('ex_action').coverage, 0.6471, '只命中动作面 = 0.55/0.85')
  assert.deepEqual(byId.get('ex_action').matchedTags, ['提交'])
  assert.deepEqual(byId.get('ex_action').missingTags, ['研学课'], '缺主题标签仍要列出来')
  assert.equal(byId.get('ex_topic').coverage, 0.3529, '只命中主题面 = 0.30/0.85')
  assert.equal(ranked.total, 3, '有标签命中的经验仍进 tagTop')
})

check('rankByTags：只命中零权重面（质量）不产出「全 0 分」的假排序', () => {
  const store = storeOf([
    row({ id: 'ex_quality', action: '只有质量标签', context: ['假绿'], G: 1 }),
  ])
  const ranked = rankByTags(store, '避免假绿 假绿 负控')
  assert.deepEqual(ranked.top, [], '没有权重 > 0 的面命中时应返回空视图')
  assert.equal(ranked.total, 0)
  assert.ok(String(ranked.note).includes('质量标签'), '提示应说明只命中了不计权重的质量标签')
})

check('rankByTags：类型完全不参与（换类型不改变 tagTop 顺序）', () => {
  const build = (suffix) => storeOf([
    row({ id: 'ex_a', action: '甲', context: ['提交', '研学课'], typeId: `ty_${suffix}a`, typeName: `类型${suffix}a` }),
    row({ id: 'ex_b', action: '乙', context: ['提交'], typeId: `ty_${suffix}b`, typeName: `类型${suffix}b` }),
  ])
  const first = rankByTags(build('x'), '提交 研学课 文件').top.map((item) => item.id)
  const second = rankByTags(build('y'), '提交 研学课 文件').top.map((item) => item.id)
  assert.deepEqual(first, second)
})

check('rankByTags：stale 仍参与并标注；retired/superseded/deleted 排除', () => {
  const store = storeOf([
    row({ id: 'ex_active', action: '有效', context: ['研学课', '提交'] }),
    row({ id: 'ex_stale', action: '待复核', context: ['研学课', '提交'], stale_at: iso(1), stale_reason: 'review-due' }),
    row({ id: 'ex_retired', action: '退休', context: ['研学课', '提交'], retired_at: iso(1) }),
    row({ id: 'ex_superseded', action: '被取代', context: ['研学课', '提交'], superseded_by: 'ex_active' }),
    row({ id: 'ex_deleted', action: '删除', context: ['研学课', '提交'], deleted_at: iso(1) }),
  ])
  const ranked = rankByTags(store, '提交 研学课 文件')
  const ids = ranked.top.map((item) => item.id)
  assert.deepEqual(ids.sort(), ['ex_active', 'ex_stale'])
  assert.equal(ranked.top.find((item) => item.id === 'ex_stale').stale, true)
  assert.equal(ranked.top.find((item) => item.id === 'ex_stale').lifecycle, 'stale')
  assert.equal(ranked.top.find((item) => item.id === 'ex_active').stale, false)
})

function newAgent(config = {}) {
  const dir = newDir()
  const tools = buildTools((definition) => definition, { dataDir: dir, ...config })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return {
    dir,
    record: (input) => call('engram_record', input),
    recall: (args) => call('engram_recall', { detail: true, limit: 8, ...args }),
  }
}

function seed(agent) {
  // kind=step + 不同 stepIndex：避免同意图不同做法被取代规则合并。
  const base = { intent: '提交并校验 PPT 课件', outcome: 'success', type: 'PPT / 课件', kind: 'step', taskId: 'task-tag-shadow', stepTotal: 3 }
  agent.record({ ...base, stepIndex: 1, action: '甲：先提交再校验', context: ['提交', '研学课'] })
  agent.record({ ...base, stepIndex: 2, action: '乙：只校验', context: ['校验'] })
  agent.record({ ...base, stepIndex: 3, action: '丙：写课件', context: ['编写'] })
}

const candidateIds = (payload) => (payload.candidates || []).map((candidate) => ((candidate.evidence || [])[0] || {}).id)

check('engram_recall：默认关闭，没有 tagShadow 字段', () => {
  const agent = newAgent()
  seed(agent)
  const payload = agent.recall({ intent: '提交并校验 PPT 课件' })
  assert.equal('tagShadow' in payload, false)
})

check('engram_recall：tagShadow=true 才输出；candidates 顺序与数量不变', () => {
  const agent = newAgent()
  seed(agent)
  const before = agent.recall({ intent: '提交并校验 PPT 课件' })
  const after = agent.recall({ intent: '提交并校验 PPT 课件', tagShadow: true })
  assert.deepEqual(candidateIds(after), candidateIds(before), '开启影子后候选顺序/数量必须不变')
  const shadow = after.tagShadow
  assert.ok(shadow !== null && typeof shadow === 'object')
  assert.ok(shadow.queryTags.action.includes('提交'))
  assert.ok(Array.isArray(shadow.queryTags.topic), '主题面仍返回数组')
  assert.equal('object' in shadow.queryTags, false, '影子 queryTags 不再有 object 面')
  assert.ok(Array.isArray(shadow.tagTop) && shadow.tagTop.length <= 5)
  assert.ok(Array.isArray(shadow.typeRoutingTop) && shadow.typeRoutingTop.length <= 5)
  assert.equal(typeof shadow.overlapAt5, 'number')
  const expectedOverlap = shadow.tagTop.map((item) => item.id).filter((id) => shadow.typeRoutingTop.includes(id)).length
  assert.equal(shadow.overlapAt5, expectedOverlap, 'overlapAt5 必须等于两组 top5 的交集数')
  assert.ok(shadow.tagTop.every((item) => typeof item.id === 'string' && Array.isArray(item.matchedTags)))
  assert.equal(shadow.tagTop.every((item) => item.typeId === undefined && item.typeName === undefined), true, 'tagTop 不带类型字段')
})

check('engram_recall：config.tagShadow 也能打开；无标签意图给空影子说明', () => {
  const agent = newAgent({ tagShadow: true })
  seed(agent)
  const payload = agent.recall({ intent: '提交并校验 PPT 课件' })
  assert.ok(payload.tagShadow !== undefined, 'config.tagShadow 应生效')
  const empty = agent.recall({ intent: '随便聊聊天气' })
  assert.ok(empty.tagShadow !== undefined)
  assert.equal(empty.tagShadow.tagTop.length, 0)
  assert.match(empty.tagShadow.note, /没有命中/)
})

check('engram_recall：tagShadow 不影响候选内容（candidate 字段逐个相等）', () => {
  const agent = newAgent()
  seed(agent)
  const before = agent.recall({ intent: '提交并校验 PPT 课件' })
  const after = agent.recall({ intent: '提交并校验 PPT 课件', tagShadow: true })
  // B-03 起 engram_recall 会给命中行累加 retrievals，比对内容前剥掉这两个计数。
  const stripCounters = (list) => JSON.parse(JSON.stringify(list, (key, value) => (key === 'retrievals' || key === 'adoptions' ? undefined : value)))
  assert.deepEqual(stripCounters(after.candidates), stripCounters(before.candidates))
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
