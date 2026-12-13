/**
 * 0.40 B1 黑盒：标签分级收敛——删 action 面（视图/可登记）+ 父组，留 direction/topic/quality 三面。
 *
 * 黑盒口径：只经 buildTools 产出的工具接口（engram_record / engram_type / engram_family / engram_recall）
 * 与 HTTP 视图 GET /tag-tree（handleRequest + 指向临时库的 live source）观察行为；
 * 不 import family-tools / tag-registry / tools 的内部函数或常量，也不直接读库文件做断言。
 *
 * 覆盖（计划书-0.40 §3/§5）：
 *   A. 视图：/tag-tree 只出 direction/topic/quality 三面，无 action 面；父级=面名，
 *      不再有「交付/沉淀/校验/其它动作」父组；方向/主题/质量标签的 count/coverage/core 正确。
 *   B. 可登记面：engram_type label 的 facet 只有三面；facet:'action' 被明确拒并给迁移提示；
 *      direction（族内场景）/ topic / quality 正常登记。
 *   C. 0.38 防线不破：engram_record 仍剥 action 标签，落库 context 不含 action 词。
 *   D. 收敛不动检索：engram_family list query 仍能按方向标签搜到族；engram_recall({family}) 仍带方向标签。
 *
 * 写入链路一律用 mkdtemp 临时库，绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 运行：node kernel/tests/iter-040-b1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { createLiveSource } from '../../ui/live.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'

const RUN = 'node kernel/tests/iter-040-b1.test.mjs'

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`  FAIL ${name}`)
    console.log(`       repro: ${RUN}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

// ---------- 夹具：临时库（唯一写入位置） ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-040-b1-'))
ensureDefaultTypes(DIR)
// autoBind:false：黑盒不绑真实会话，避免扫描宿主 sessions 目录，让测试只依赖临时库。
const TOOLS = buildTools((definition) => definition, {
  dataDir: DIR,
  usageLog: false,
  autoBind: false,
  recallLimitDefault: 8,
})

function call(name, args = {}) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

function tryCall(name, args = {}) {
  try {
    return { ok: true, out: call(name, args) }
  } catch (error) {
    return { ok: false, error }
  }
}

const VISIBLE_FACETS = ['direction', 'topic', 'quality']
const ROW_COUNT = 5
const COVERAGE = Number((1 / ROW_COUNT).toFixed(4)) // 0.2
const ACTION_WORDS = ['提交', '推送', '校验', '验收', '恢复', '分类', '沉淀', '注册', '技能沉淀', '编写']
const LEGACY_PARENTS = ['交付', '沉淀', '校验', '维护', '整理', '产出', '其它动作']

let FIXTURE = null
function needFixture() {
  assert.ok(FIXTURE !== null, '前置准备失败，后续用例无法进行')
  return FIXTURE
}

// ---------- 前置：4 条带面标签的经验 + 1 条带 action 词的经验 ----------
check('前置：engram_record 写入 5 条经验（方向/主题/质量夹具 + action 剥离样本）', () => {
  const row0 = call('engram_record', {
    intent: '跑测试先跑旧用例再核对结果',
    action: '跑全量测试套件并核对结果',
    outcome: 'success',
    typeName: '开发',
    family: '跑测试',
    context: ['回归断言', '校验', '假绿'],
  })
  const row1 = call('engram_record', {
    intent: '补测试前先看现有盲区',
    action: '梳理测试盲区并记下来',
    outcome: 'success',
    typeName: '开发',
    family: '跑测试',
    context: ['测试盲区'],
  })
  const row2 = call('engram_record', {
    intent: '给插件补契约断言时先读宿主契约',
    action: '读宿主契约后补三条断言',
    outcome: 'success',
    typeName: '开发',
    family: '写断言',
    context: ['契约断言'],
  })
  const row3 = call('engram_record', {
    intent: '更新计划书结论并把口径写进正文',
    action: '把计划书结论写进正文并复读',
    outcome: 'success',
    typeName: '开发',
    family: '改文档',
    context: ['口径同步'],
  })
  const strip = call('engram_record', {
    intent: '写脚本核对落库后的标签清单',
    action: '写一段脚本核对落库结果',
    outcome: 'success',
    typeName: '开发',
    family: '写脚本',
    context: ['校验', '提交', '失败重试'],
  })
  for (const [label, out] of [['跑测试', row0], ['测试盲区', row1], ['契约断言', row2], ['口径同步', row3], ['剥离样本', strip]]) {
    assert.equal(out.skipped, undefined, `记录被拒记（${label}）：${JSON.stringify(out)}`)
    assert.equal(typeof out.id, 'string', `记录没拿到 id（${label}）：${JSON.stringify(out)}`)
  }
  FIXTURE = { row0: row0.id, row1: row1.id, row2: row2.id, row3: row3.id, strip: strip.id, stripReceipt: strip }
})

// ---------- A. 可登记面：direction / topic / quality 正常登记 ----------
check('A1 engram_type label facet:direction 正常登记（族内场景，带 family）', () => {
  const { row0, row2 } = needFixture()
  for (const [id, tag, family] of [[row0, '回归断言', '跑测试'], [row2, '契约断言', '写断言']]) {
    const out = call('engram_type', { action: 'label', id, labels: [tag], facet: 'direction', family })
    assert.ok(Array.isArray(out.labels), `方向登记回执应有 labels：${JSON.stringify(out)}`)
    assert.ok(out.labels.includes(tag), `方向「${tag}」没挂到经验上：${JSON.stringify(out.labels)}`)
  }
})

check('A2 engram_type label facet:topic 正常登记新主题标签', () => {
  const { row3 } = needFixture()
  const out = call('engram_type', { action: 'label', id: row3, labels: ['文档口径'], facet: 'topic' })
  assert.ok(Array.isArray(out.labels), `主题登记回执应有 labels：${JSON.stringify(out)}`)
  assert.ok(out.labels.includes('文档口径'), `主题「文档口径」没挂到经验上：${JSON.stringify(out.labels)}`)
})

check('A3 engram_type label facet:quality 正常登记新质量标签', () => {
  const { row0 } = needFixture()
  const out = call('engram_type', { action: 'label', id: row0, labels: ['口径漂移'], facet: 'quality' })
  assert.ok(Array.isArray(out.labels), `质量登记回执应有 labels：${JSON.stringify(out)}`)
  assert.ok(out.labels.includes('口径漂移'), `质量「口径漂移」没挂到经验上：${JSON.stringify(out.labels)}`)
})

// ---------- HTTP 视图：GET /tag-tree（数据源指向临时库） ----------
function fakeReq(url, method = 'GET') {
  return { url, method, async *[Symbol.asyncIterator]() {} }
}
function fakeRes() {
  return { statusCode: 0, body: '', setHeader() {}, end(body) { this.body = String(body === undefined ? '' : body) } }
}

let TREE_STATUS = 0
let TREE = null
let TREE_ERROR = null
try {
  const source = createLiveSource({ dataDir: DIR })
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}/tag-tree`), res, source)
  TREE_STATUS = res.statusCode
  TREE = JSON.parse(res.body)
} catch (error) {
  TREE_ERROR = error
}

function needTree() {
  assert.ok(TREE !== null, `GET /tag-tree 失败：${TREE_ERROR && (TREE_ERROR.stack || TREE_ERROR.message) ? (TREE_ERROR.stack || TREE_ERROR.message) : '没有响应'}`)
  return TREE
}
function facetGroups(payload, facet) {
  const facets = payload.data && payload.data.facets ? payload.data.facets : {}
  return Array.isArray(facets[facet]) ? facets[facet] : []
}
function childrenOf(payload, facet) {
  return facetGroups(payload, facet).flatMap((group) => (Array.isArray(group.children) ? group.children : []))
}
function childNamed(payload, facet, name) {
  return childrenOf(payload, facet).find((child) => child.name === name)
}

// ---------- B. /tag-tree：三面 + 父级=面名 ----------
check('B0 GET /tag-tree 返回 200 且 ok:true', () => {
  const payload = needTree()
  assert.equal(TREE_STATUS, 200, `状态码应为 200，实际 ${TREE_STATUS}`)
  assert.equal(payload.ok, true, `回执应 ok:true：${JSON.stringify(payload).slice(0, 300)}`)
  assert.ok(payload.data && typeof payload.data === 'object', '回执应有 data')
})

check('B1 只返回 direction/topic/quality 三面，没有 action 面', () => {
  const payload = needTree()
  const keys = Object.keys(payload.data.facets || {})
  assert.deepEqual(keys.sort(), [...VISIBLE_FACETS].sort(), `面应只剩三面，实际 ${JSON.stringify(keys)}`)
  assert.equal('action' in payload.data.facets, false, `0.40 起 /tag-tree 不应出现 action 面：${JSON.stringify(payload.data.facets.action)}`)
})

check('B2 父级=面名：每个面只有一个父组，parent 等于面名', () => {
  const payload = needTree()
  for (const facet of VISIBLE_FACETS) {
    const groups = facetGroups(payload, facet)
    assert.ok(groups.length >= 1, `面「${facet}」应有父组，实际空`)
    assert.equal(groups.length, 1, `面「${facet}」只应有「${facet}」一个父组，实际 ${JSON.stringify(groups.map((group) => group.parent))}`)
    assert.equal(groups[0].parent, facet, `面「${facet}」的父级应是面名，实际 ${JSON.stringify(groups[0].parent)}`)
  }
})

check('B3 不再出现 action 标签，也不再出现「交付/沉淀/校验/其它动作」等旧父组', () => {
  const payload = needTree()
  const names = VISIBLE_FACETS.flatMap((facet) => childrenOf(payload, facet).map((child) => child.name))
  for (const word of ACTION_WORDS) {
    assert.equal(names.includes(word), false, `action 面词「${word}」不应出现在标签树：${JSON.stringify(names.filter((name) => ACTION_WORDS.includes(name)))}`)
  }
  for (const facet of VISIBLE_FACETS) {
    for (const group of facetGroups(payload, facet)) {
      assert.equal(LEGACY_PARENTS.includes(group.parent), false, `旧动作父组「${group.parent}」不应再出现（面 ${facet}）`)
    }
  }
})

// ---------- C. /tag-tree：方向/主题/质量内容正确 ----------
check('C1 direction 面：回归断言/契约断言各 1 条、coverage=0.2、非 core', () => {
  const payload = needTree()
  for (const tag of ['回归断言', '契约断言']) {
    const child = childNamed(payload, 'direction', tag)
    assert.ok(child, `direction 面缺方向「${tag}」：${JSON.stringify(childrenOf(payload, 'direction').map((item) => item.name))}`)
    assert.equal(child.count, 1, `方向「${tag}」count 应为 1：${JSON.stringify(child)}`)
    assert.equal(child.coverage, COVERAGE, `方向「${tag}」coverage 应为 ${COVERAGE}：${JSON.stringify(child)}`)
    assert.equal(child.core, false, `方向「${tag}」不是内建 core：${JSON.stringify(child)}`)
  }
})

check('C2 topic 面：文档口径/口径同步/测试盲区各 1 条、coverage=0.2', () => {
  const payload = needTree()
  for (const tag of ['文档口径', '口径同步', '测试盲区']) {
    const child = childNamed(payload, 'topic', tag)
    assert.ok(child, `topic 面缺主题「${tag}」：${JSON.stringify(childrenOf(payload, 'topic').map((item) => item.name))}`)
    assert.equal(child.count, 1, `主题「${tag}」count 应为 1：${JSON.stringify(child)}`)
    assert.equal(child.coverage, COVERAGE, `主题「${tag}」coverage 应为 ${COVERAGE}：${JSON.stringify(child)}`)
  }
})

check('C3 quality 面：假绿（core）/口径漂移各 1 条、coverage=0.2', () => {
  const payload = needTree()
  const fakeGreen = childNamed(payload, 'quality', '假绿')
  assert.ok(fakeGreen, `quality 面缺「假绿」：${JSON.stringify(childrenOf(payload, 'quality').map((item) => item.name))}`)
  assert.equal(fakeGreen.count, 1, `「假绿」count 应为 1：${JSON.stringify(fakeGreen)}`)
  assert.equal(fakeGreen.coverage, COVERAGE, `「假绿」coverage 应为 ${COVERAGE}：${JSON.stringify(fakeGreen)}`)
  assert.equal(fakeGreen.core, true, '「假绿」是内建 core 词：' + JSON.stringify(fakeGreen))
  const drift = childNamed(payload, 'quality', '口径漂移')
  assert.ok(drift, `quality 面缺新登记「口径漂移」：${JSON.stringify(childrenOf(payload, 'quality').map((item) => item.name))}`)
  assert.equal(drift.count, 1, `「口径漂移」count 应为 1：${JSON.stringify(drift)}`)
  assert.equal(drift.core, false, `「口径漂移」不是 core：${JSON.stringify(drift)}`)
})

check('C4 total=5（分母=可见行数），单条标签 coverage 统一 0.2', () => {
  const payload = needTree()
  assert.equal(payload.data.total, ROW_COUNT, `total 应为 ${ROW_COUNT}，实际 ${payload.data.total}`)
  const sampled = [
    ['direction', '回归断言'],
    ['topic', '文档口径'],
    ['quality', '口径漂移'],
  ]
  for (const [facet, tag] of sampled) {
    const child = childNamed(payload, facet, tag)
    assert.ok(child, `缺 ${facet}/${tag}`)
    assert.equal(child.coverage, Number((child.count / ROW_COUNT).toFixed(4)), `coverage 分母应是 total=${ROW_COUNT}：${JSON.stringify(child)}`)
  }
})

check('C5 方向词没有留在 topic 面（engram_type facet:direction 的纠正生效）', () => {
  const payload = needTree()
  for (const tag of ['回归断言', '契约断言']) {
    assert.ok(childNamed(payload, 'direction', tag), `「${tag}」应在 direction 面`)
    assert.equal(childNamed(payload, 'topic', tag), undefined, `「${tag}」不应还留在 topic 面`)
  }
})

// ---------- D. 可登记面：facet 枚举三面 + action 被拒 ----------
check('D1 engram_type 声明的 facet 只有三面（enum 不含 action）', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_type')
  assert.ok(tool && tool.parameters && tool.parameters.facet, 'engram_type 缺 facet 参数声明')
  assert.deepEqual(tool.parameters.facet.enum, ['direction', 'topic', 'quality'], `facet enum 应只有三面，实际 ${JSON.stringify(tool.parameters.facet.enum)}`)
  assert.equal(tool.parameters.facet.description.includes('action 面已收敛'), true, `facet 参数说明应写明 action 面已收敛：${tool.parameters.facet.description}`)
})

check('D2 engram_type label 传 facet:action 登记新词被拒（不落库）', () => {
  const { row0 } = needFixture()
  const result = tryCall('engram_type', { action: 'label', id: row0, labels: ['搬运'], facet: 'action' })
  assert.equal(result.ok, false, 'facet:action 登记新词应被拒，实际被接受')
  assert.ok(result.error && String(result.error.message).trim() !== '', '拒绝应带可读原因')
  assert.equal(result.error.code, 'invalid', `拒绝应标 invalid：${JSON.stringify(result.error && result.error.code)}`)
})

check('D3 facet:action 的拒绝文案应给迁移提示（族即动作 / action 面已收敛 / 不再登记）', () => {
  const { row0 } = needFixture()
  const result = tryCall('engram_type', { action: 'label', id: row0, labels: ['搬运'], facet: 'action' })
  assert.equal(result.ok, false, '前提：facet:action 应被拒')
  const message = String(result.error && result.error.message)
  assert.ok(
    /(族即动作|面已收敛|不再登记|不再接受)/u.test(message),
    `拒绝文案应提示迁移到族/方向，实际：${message}`,
  )
  assert.equal(
    message.includes('action(动作/任务)'),
    false,
    `拒绝文案不应再把 action 列为可选面，实际：${message}`,
  )
})

// ---------- E. 0.38 防线不破：engram_record 仍剥 action 标签 ----------
check('E1 engram_record 回执剥掉 action 词（校验/提交），保留主题标签', () => {
  const { stripReceipt } = needFixture()
  assert.ok(Array.isArray(stripReceipt.tags), `回执应有实际落盘标签：${JSON.stringify(stripReceipt)}`)
  assert.equal(stripReceipt.tags.includes('校验'), false, `回执不该报落盘「校验」：${JSON.stringify(stripReceipt.tags)}`)
  assert.equal(stripReceipt.tags.includes('提交'), false, `回执不该报落盘「提交」：${JSON.stringify(stripReceipt.tags)}`)
  assert.ok(stripReceipt.tags.includes('失败重试'), `主题标签「失败重试」应保留：${JSON.stringify(stripReceipt.tags)}`)
})

check('E2 落库 context 不含 action 词（族召回读到的就是落库值）', () => {
  const { strip } = needFixture()
  assert.equal(typeof strip, 'string', '前置：剥离样本 id')
  const out = call('engram_recall', { family: '写脚本', detail: true })
  assert.equal(out.mode, 'family', `族召回应走 family 模式：${JSON.stringify(out).slice(0, 200)}`)
  assert.ok(Array.isArray(out.candidates) && out.candidates.length > 0, '族「写脚本」应取到候选')
  const hit = out.candidates.find((candidate) => Array.isArray(candidate.context) && candidate.context.includes('失败重试'))
  assert.ok(hit, `应能按主题标签「失败重试」找回该条：${JSON.stringify(out.candidates.map((candidate) => candidate.context))}`)
  for (const word of ['校验', '提交']) {
    assert.equal(hit.context.includes(word), false, `落库 context 不该含 action 词「${word}」：${JSON.stringify(hit.context)}`)
  }
})

// ---------- F. 收敛不动检索：方向标签仍参与族搜索 / 族召回 ----------
check('F1 engram_family list query 用方向标签「回归断言」仍能搜到族 跑测试', () => {
  const out = call('engram_family', { action: 'list', query: '回归断言' })
  assert.equal(out.query, '回归断言', '回执应回显 query')
  assert.equal(out.total, 4, `全量族数应为 4，实际 ${out.total}`)
  const hit = (out.families || []).find((item) => item.family === '跑测试')
  assert.ok(hit, `方向标签「回归断言」应搜到族「跑测试」：${JSON.stringify(out.families)}`)
  assert.ok(Number(hit.score) > 0, `命中族 score 应 >0：${JSON.stringify(hit)}`)
  assert.equal(hit.count, 2, `「跑测试」count 应为 2：${JSON.stringify(hit)}`)
})

check('F2 engram_family list query 用方向标签「契约断言」仍能搜到族 写断言', () => {
  const out = call('engram_family', { action: 'list', query: '契约断言' })
  const hit = (out.families || []).find((item) => item.family === '写断言')
  assert.ok(hit, `方向标签「契约断言」应搜到族「写断言」：${JSON.stringify(out.families)}`)
  assert.ok(Number(hit.score) > 0, `命中族 score 应 >0：${JSON.stringify(hit)}`)
  assert.equal(hit.count, 1, `「写断言」count 应为 1：${JSON.stringify(hit)}`)
})

check('F3 engram_recall({family}) 仍带出方向标签（收敛不动检索）', () => {
  const out = call('engram_recall', { family: '跑测试', detail: true })
  assert.equal(out.mode, 'family', `族召回应走 family 模式：${JSON.stringify(out).slice(0, 200)}`)
  assert.equal(out.family, '跑测试', `回执族名应与请求一致：${JSON.stringify(out.family)}`)
  assert.ok(Number(out.count) >= 2, `族「跑测试」应有 ≥2 条经验，实际 ${out.count}`)
  const hasDirection = out.candidates.some((candidate) => Array.isArray(candidate.context) && candidate.context.includes('回归断言'))
  assert.ok(hasDirection, `族召回候选应仍带方向标签「回归断言」：${JSON.stringify(out.candidates.map((candidate) => candidate.context))}`)
})

// ---------- G. facet:action 对已登记动作标签也必须拒（否则 action 标签会从 label 口回流 context） ----------
check('G1 facet:action 即使标签已登记（提交）也应被拒，不得把 action 标签写回 context', () => {
  const { row0 } = needFixture()
  const result = tryCall('engram_type', { action: 'label', id: row0, labels: ['提交'], facet: 'action' })
  assert.equal(
    result.ok,
    false,
    `facet:action 是 enum 外的值，应一律被拒；实际被接受：${JSON.stringify(result.out || {})}`,
  )
})

// ---------- 收尾 ----------
try { fs.rmSync(DIR, { recursive: true, force: true }) } catch { /* 清理失败不影响结果 */ }

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String(item.error && item.error.message || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
