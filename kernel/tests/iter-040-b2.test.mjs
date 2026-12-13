/**
 * 0.40 B2 黑盒：标签分级收敛的第二轮独立视角。
 *
 * 黑盒口径：只经 buildTools 产出的工具接口（engram_record / engram_type / engram_family）
 * 与 HTTP 视图（GET /tag-tree、/tag-registry、/experience，handleRequest + 指向临时库的 live source）
 * 观察行为；不 import family-tools / tag-registry / tools 的内部函数或常量，
 * 也不直接读库文件做断言。唯一的外部读取是打包产物 client.js 与源片 client/55-families.js
 * 的 grep 级一致性检查（计划书 0.40 §5：改源码必须重建产物）。
 *
 * 覆盖：
 *   A. /tag-tree：三面齐全、无 action 面、父级=面名；方向/主题/质量的 count/coverage/core 正确，
 *      覆盖率分母=可见行数（含 0 次使用的 core 词 coverage=0），且同一词不串面。
 *   B. engram_type label 四组：action 新词/已登记词都拒；direction 带 family 正常、缺 family 拒、
 *      族未登记拒；topic / quality 正常；facet 非字符串（数组/数字/对象/布尔）明确拒。
 *   C. 构建产物：client.js 里标签分级页的 facet 列表也只剩 direction/topic/quality，
 *      且与源片 client/55-families.js 的 Tags() 区块一致（不能只改源码没重建）。
 *   D. engram_record：context 带 action 词时落库 context 不含 action 词（经 /experience 视图读回）。
 *   E. engram_family list query：方向标签（含与主题词混合）仍能命中族。
 *
 * 写入链路一律用 mkdtemp 临时库，绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 运行：node kernel/tests/iter-040-b2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { createLiveSource } from '../../ui/live.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'

const RUN = 'node kernel/tests/iter-040-b2.test.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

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
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-040-b2-'))
ensureDefaultTypes(DIR)
// autoBind:false：黑盒不绑真实会话，避免扫描宿主 sessions 目录。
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
const ACTION_WORDS = ['提交', '推送', '校验', '验收', '恢复', '分类', '沉淀', '注册', '技能沉淀', '编写']
const ROW_COUNT = 4
const COVERAGE_ONE = Number((1 / ROW_COUNT).toFixed(4)) // 0.25
const COVERAGE_TWO = Number((2 / ROW_COUNT).toFixed(4)) // 0.5

let FIXTURE = null
function needFixture() {
  assert.ok(FIXTURE !== null, '前置准备失败，后续用例无法进行')
  return FIXTURE
}

// ---------- HTTP 视图（每次用新 live source，避免读到缓存的旧库） ----------
function fakeReq(url, method = 'GET') {
  return { url, method, async *[Symbol.asyncIterator]() {} }
}
function fakeRes() {
  return { statusCode: 0, body: '', setHeader() {}, end(body) { this.body = String(body === undefined ? '' : body) } }
}
async function readView(pathname) {
  const source = createLiveSource({ dataDir: DIR })
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${pathname}`), res, source)
  let data = null
  let parseError = null
  try {
    data = res.body === '' ? null : JSON.parse(res.body)
  } catch (error) {
    parseError = error
  }
  return { status: res.statusCode, body: res.body, data, parseError }
}
async function getExperience(id) {
  const view = await readView(`/experience?id=${encodeURIComponent(id)}`)
  assert.ok(view.data && view.data.ok === true, `GET /experience 失败：status ${view.status} body ${String(view.body).slice(0, 200)}`)
  return view.data.data
}

// ---------- 前置 A：4 条经验（两条同族用于覆盖率非均匀） ----------
check('前置 A：临时库写入 4 条经验（跑测试×2 / 写断言 / 改代码）', () => {
  const specs = [
    ['r1', { intent: '跑测试前先看旧用例里的假绿', action: '跑全量测试并核对结果再补用例', outcome: 'failed', typeName: '开发', family: '跑测试', context: ['假绿'] }],
    ['r2', { intent: '同族第二条经验用来算覆盖率分母', action: '再跑一遍同族测试并核对假绿', outcome: 'failed', typeName: '开发', family: '跑测试', context: ['假绿'] }],
    ['r3', { intent: '写断言前先读宿主契约', action: '读宿主契约后补三条契约断言', outcome: 'failed', typeName: '开发', family: '写断言' }],
    ['r4', { intent: '改代码前先摸清权限边界', action: '梳理权限边界后改调用链', outcome: 'failed', typeName: '开发', family: '改代码', context: ['测试盲区'] }],
  ]
  const rows = {}
  for (const [key, args] of specs) {
    const out = call('engram_record', args)
    assert.equal(out.skipped, undefined, `记录被拒记（${key}）：${JSON.stringify(out)}`)
    assert.equal(typeof out.id, 'string', `记录没拿到 id（${key}）：${JSON.stringify(out)}`)
    rows[key] = out.id
  }
  FIXTURE = { rows, labels: {}, rejects: {}, strip: null }
})

// ---------- 前置 B：登记 + 拒收样本（拒收必须在快照前发生，才能断言未落库） ----------
check('前置 B：engram_type label 登记方向/主题/质量，并采集 action/非字符串拒收样本', () => {
  const f = needFixture()
  const { rows } = f
  const directionCalls = [
    ['回归断言', rows.r1, '跑测试'],
    ['回归断言', rows.r2, '跑测试'],
    ['契约断言', rows.r3, '写断言'],
    ['边界探针', rows.r4, '改代码'],
  ]
  f.labels.direction = []
  for (const [tag, id, family] of directionCalls) {
    const out = call('engram_type', { action: 'label', id, labels: [tag], facet: 'direction', family })
    assert.ok(Array.isArray(out.labels) && out.labels.includes(tag), `方向「${tag}」没挂到经验上：${JSON.stringify(out)}`)
    f.labels.direction.push({ tag, id, family, out })
  }
  const topic = call('engram_type', { action: 'label', id: rows.r4, labels: ['口径同步'], facet: 'topic' })
  assert.ok(Array.isArray(topic.labels) && topic.labels.includes('口径同步'), `主题「口径同步」没挂上：${JSON.stringify(topic)}`)
  f.labels.topic = topic
  const quality = call('engram_type', { action: 'label', id: rows.r2, labels: ['权限边界'], facet: 'quality' })
  assert.ok(Array.isArray(quality.labels) && quality.labels.includes('权限边界'), `质量「权限边界」没挂上：${JSON.stringify(quality)}`)
  f.labels.quality = quality
  // 拒收样本：action 新词 / action 已登记词 / direction 缺 family / direction 族未登记。
  f.rejects.actionNew = tryCall('engram_type', { action: 'label', id: rows.r1, labels: ['搬运'], facet: 'action' })
  f.rejects.actionKnown = tryCall('engram_type', { action: 'label', id: rows.r1, labels: ['验收'], facet: 'action' })
  f.rejects.dirNoFamily = tryCall('engram_type', { action: 'label', id: rows.r1, labels: ['空方向'], facet: 'direction' })
  f.rejects.dirUnknownFamily = tryCall('engram_type', { action: 'label', id: rows.r1, labels: ['幽灵方向'], facet: 'direction', family: '不存在的族' })
  // 非字符串 facet：数组 / 数字 / 对象 / 布尔 各一（标签用单独的拒收词，便于查是否泄露落库）。
  f.rejects.nonString = [['topic'], 3, { facet: 'topic' }, true].map((facet) => ({
    facet,
    result: tryCall('engram_type', { action: 'label', id: rows.r1, labels: ['拒收标签'], facet }),
  }))
  // 拒收之后，同一条经验用合法 facet 登记另一个词仍应成功（拒收不能留半写/脏状态）。
  const legal = call('engram_type', { action: 'label', id: rows.r1, labels: ['数组标签'], facet: 'topic' })
  assert.ok(Array.isArray(legal.labels) && legal.labels.includes('数组标签'), `拒收后合法登记失败：${JSON.stringify(legal)}`)
  f.labels.legal = legal
})

// ---------- 快照：词表视图 + 标签树（此时 visible rows = 4，剥离样本还没写） ----------
let REGISTRY = null
let REGISTRY_ERROR = null
try {
  const view = await readView('/tag-registry')
  if (view.data && view.data.ok === true) REGISTRY = view.data
  else REGISTRY_ERROR = new Error(`GET /tag-registry 非 ok：status ${view.status} body ${String(view.body).slice(0, 200)}`)
} catch (error) {
  REGISTRY_ERROR = error
}
function needRegistry() {
  assert.ok(REGISTRY !== null, `GET /tag-registry 失败：${REGISTRY_ERROR && (REGISTRY_ERROR.stack || REGISTRY_ERROR.message) ? (REGISTRY_ERROR.stack || REGISTRY_ERROR.message) : '没有响应'}`)
  return REGISTRY
}

let TREE = null
let TREE_ERROR = null
try {
  const view = await readView('/tag-tree')
  if (view.data && view.data.ok === true) TREE = view.data
  else TREE_ERROR = new Error(`GET /tag-tree 非 ok：status ${view.status} body ${String(view.body).slice(0, 200)}`)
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

// ---------- 前置 C：剥离样本（放在树快照之后，保证 total=4） ----------
check('前置 C：engram_record 记一条 context 带 action 词的经验（供落库剥离断言）', () => {
  const f = needFixture()
  const out = call('engram_record', {
    intent: '复核落库后标签是否已剥掉动作词',
    action: '写脚本比对落库后的标签清单',
    outcome: 'failed',
    typeName: '开发',
    family: '写脚本',
    context: ['校验', '提交', '验收', '沉淀', '失败重试'],
  })
  assert.equal(out.skipped, undefined, `记录被拒记：${JSON.stringify(out)}`)
  assert.equal(typeof out.id, 'string', `记录没拿到 id：${JSON.stringify(out)}`)
  f.strip = out
})

let DETAIL = { strip: null, r1: null, r2: null }
let DETAIL_ERROR = null
try {
  const f = needFixture()
  DETAIL.strip = await getExperience(f.strip.id)
  DETAIL.r1 = await getExperience(f.rows.r1)
  DETAIL.r2 = await getExperience(f.rows.r2)
} catch (error) {
  DETAIL_ERROR = error
}
function needDetail(key) {
  assert.ok(DETAIL[key] !== null, `GET /experience(${key}) 失败：${DETAIL_ERROR && (DETAIL_ERROR.stack || DETAIL_ERROR.message) ? (DETAIL_ERROR.stack || DETAIL_ERROR.message) : '没有响应'}`)
  return DETAIL[key]
}

// =====================================================================
// 场景 1：/tag-tree 三面 / 无 action / 父级=面名 / 覆盖率对
// =====================================================================
check('T1 GET /tag-tree 返回 200 且 ok:true', () => {
  const payload = needTree()
  assert.equal(payload.ok, true, `回执应 ok:true：${JSON.stringify(payload).slice(0, 300)}`)
  assert.ok(payload.data && typeof payload.data === 'object', '回执应有 data')
})

check('T2 三面齐全（direction/topic/quality），没有 action 面', () => {
  const payload = needTree()
  const keys = Object.keys(payload.data.facets || {})
  assert.deepEqual([...keys].sort(), [...VISIBLE_FACETS].sort(), `面应只剩三面，实际 ${JSON.stringify(keys)}`)
  assert.equal('action' in payload.data.facets, false, `0.40 起 /tag-tree 不应出现 action 面：${JSON.stringify(payload.data.facets.action)}`)
})

check('T3 父级=面名：每个面只有一个父组，parent 等于面名', () => {
  const payload = needTree()
  for (const facet of VISIBLE_FACETS) {
    const groups = facetGroups(payload, facet)
    assert.equal(groups.length, 1, `面「${facet}」只应有「${facet}」一个父组，实际 ${JSON.stringify(groups.map((group) => group.parent))}`)
    assert.equal(groups[0].parent, facet, `面「${facet}」的父级应是面名，实际 ${JSON.stringify(groups[0].parent)}`)
  }
})

check('T4 树里没有任何 action 面词，也没有旧动作父组', () => {
  const payload = needTree()
  const names = VISIBLE_FACETS.flatMap((facet) => childrenOf(payload, facet).map((child) => child.name))
  for (const word of ACTION_WORDS) {
    assert.equal(names.includes(word), false, `action 词「${word}」不应出现在标签树：${JSON.stringify(names.filter((name) => ACTION_WORDS.includes(name)))}`)
  }
  const parents = VISIBLE_FACETS.flatMap((facet) => facetGroups(payload, facet).map((group) => group.parent))
  for (const legacy of ['交付', '沉淀', '校验', '其它动作']) {
    assert.equal(parents.includes(legacy), false, `旧动作父组「${legacy}」不应再出现：${JSON.stringify(parents)}`)
  }
})

check('T5 direction 面：回归断言 2 条/0.5、契约断言与边界探针各 1 条/0.25，均非 core', () => {
  const payload = needTree()
  const expected = [
    ['回归断言', 2, COVERAGE_TWO],
    ['契约断言', 1, COVERAGE_ONE],
    ['边界探针', 1, COVERAGE_ONE],
  ]
  for (const [tag, count, coverage] of expected) {
    const child = childNamed(payload, 'direction', tag)
    assert.ok(child, `direction 面缺方向「${tag}」：${JSON.stringify(childrenOf(payload, 'direction').map((item) => item.name))}`)
    assert.equal(child.count, count, `方向「${tag}」count 应为 ${count}：${JSON.stringify(child)}`)
    assert.equal(child.coverage, coverage, `方向「${tag}」coverage 应为 ${coverage}：${JSON.stringify(child)}`)
    assert.equal(child.core, false, `方向「${tag}」不是内建 core：${JSON.stringify(child)}`)
  }
})

check('T6 topic 面：数组标签/口径同步/测试盲区各 1 条、coverage=0.25', () => {
  const payload = needTree()
  for (const tag of ['数组标签', '口径同步', '测试盲区']) {
    const child = childNamed(payload, 'topic', tag)
    assert.ok(child, `topic 面缺主题「${tag}」：${JSON.stringify(childrenOf(payload, 'topic').map((item) => item.name))}`)
    assert.equal(child.count, 1, `主题「${tag}」count 应为 1：${JSON.stringify(child)}`)
    assert.equal(child.coverage, COVERAGE_ONE, `主题「${tag}」coverage 应为 ${COVERAGE_ONE}：${JSON.stringify(child)}`)
  }
})

check('T7 quality 面：假绿（core）2 条/0.5、权限边界 1 条/0.25 非 core', () => {
  const payload = needTree()
  const fakeGreen = childNamed(payload, 'quality', '假绿')
  assert.ok(fakeGreen, `quality 面缺「假绿」：${JSON.stringify(childrenOf(payload, 'quality').map((item) => item.name))}`)
  assert.equal(fakeGreen.count, 2, `「假绿」count 应为 2：${JSON.stringify(fakeGreen)}`)
  assert.equal(fakeGreen.coverage, COVERAGE_TWO, `「假绿」coverage 应为 ${COVERAGE_TWO}：${JSON.stringify(fakeGreen)}`)
  assert.equal(fakeGreen.core, true, `「假绿」是内建 core：${JSON.stringify(fakeGreen)}`)
  const boundary = childNamed(payload, 'quality', '权限边界')
  assert.ok(boundary, `quality 面缺新登记「权限边界」：${JSON.stringify(childrenOf(payload, 'quality').map((item) => item.name))}`)
  assert.equal(boundary.count, 1, `「权限边界」count 应为 1：${JSON.stringify(boundary)}`)
  assert.equal(boundary.coverage, COVERAGE_ONE, `「权限边界」coverage 应为 ${COVERAGE_ONE}：${JSON.stringify(boundary)}`)
  assert.equal(boundary.core, false, `「权限边界」不是 core：${JSON.stringify(boundary)}`)
})

check('T8 覆盖率分母=可见行数：每个 child 的 coverage=count/4，0 次使用的 core 词 coverage=0', () => {
  const payload = needTree()
  assert.equal(payload.data.total, ROW_COUNT, `total 应为 ${ROW_COUNT}（分母=可见行数），实际 ${payload.data.total}`)
  const total = payload.data.total
  let sawZeroCore = false
  for (const facet of VISIBLE_FACETS) {
    for (const child of childrenOf(payload, facet)) {
      const expected = Math.round((child.count / total) * 1e4) / 1e4
      assert.equal(child.coverage, expected, `${facet}/${child.name} coverage 应为 ${expected}（count=${child.count} total=${total}）：${JSON.stringify(child)}`)
      if (child.count === 0) {
        sawZeroCore = true
        assert.equal(child.coverage, 0, `${facet}/${child.name} 0 次使用 coverage 应为 0：${JSON.stringify(child)}`)
      }
    }
  }
  assert.ok(sawZeroCore, '应存在 0 次使用但仍在树里的 core 词（coverage=0）')
})

check('T9 同一标签不串面：方向只在 direction、主题只在 topic、质量只在 quality', () => {
  const payload = needTree()
  const samples = [
    ['回归断言', 'direction'],
    ['契约断言', 'direction'],
    ['口径同步', 'topic'],
    ['权限边界', 'quality'],
    ['假绿', 'quality'],
  ]
  for (const [tag, facet] of samples) {
    assert.ok(childNamed(payload, facet, tag), `「${tag}」应在 ${facet} 面`)
    for (const other of VISIBLE_FACETS) {
      if (other === facet) continue
      assert.equal(childNamed(payload, other, tag), undefined, `「${tag}」不应出现在 ${other} 面`)
    }
  }
})

// =====================================================================
// 场景 2：engram_type label 四组 + 非字符串 facet
// =====================================================================
function rejectOf(key) {
  const f = needFixture()
  const result = f.rejects[key]
  assert.ok(result, `前置未采集到拒收样本：${key}`)
  return result
}

check('L1 facet:action 登记新词被拒（invalid + 迁移提示），且不得落库', () => {
  const result = rejectOf('actionNew')
  assert.equal(result.ok, false, 'facet:action 登记新词应被拒，实际被接受')
  assert.equal(result.error.code, 'invalid', `拒绝应标 invalid：${JSON.stringify(result.error && result.error.code)}`)
  assert.ok(/(族即动作|面已收敛|不再登记|不再接受)/u.test(String(result.error.message)), `拒绝文案应给迁移提示，实际：${String(result.error.message)}`)
  const names = Object.values(needRegistry().data.groups || {}).flat().map((item) => item.name)
  assert.equal(names.includes('搬运'), false, `被拒词「搬运」不应出现在词表任何面：${JSON.stringify(names.filter((name) => name === '搬运'))}`)
})

check('L2 facet:action 登记已登记词（验收）也被拒，不写回 context', () => {
  const result = rejectOf('actionKnown')
  assert.equal(result.ok, false, `facet:action 即使标签已登记也应被拒，实际被接受：${JSON.stringify(result.out || {})}`)
  assert.equal(result.error.code, 'invalid', `拒绝应标 invalid：${JSON.stringify(result.error && result.error.code)}`)
  assert.ok(String(result.error.message).includes('action 面已收敛'), `拒绝文案应写明 action 面已收敛，实际：${String(result.error.message)}`)
  const ctx = needDetail('r1').row.context
  assert.equal(ctx.includes('验收'), false, `「验收」不应被写回 r1 context：${JSON.stringify(ctx)}`)
})

check('L3 facet:direction 带 family 正常登记（词表 direction 面可见且带归属族）', () => {
  const f = needFixture()
  const receipt = (f.labels.direction || []).find((item) => item.tag === '边界探针')
  assert.ok(receipt, '前置未登记方向「边界探针」')
  assert.ok(receipt.out.labels.includes('边界探针'), `回执应含方向「边界探针」：${JSON.stringify(receipt.out.labels)}`)
  const entry = (needRegistry().data.groups.direction || []).find((item) => item.name === '边界探针')
  assert.ok(entry, `词表 direction 面缺「边界探针」：${JSON.stringify((needRegistry().data.groups.direction || []).map((item) => item.name))}`)
  assert.equal(entry.facet, 'direction', `「边界探针」面应为 direction：${JSON.stringify(entry)}`)
  assert.equal(entry.family, '改代码', `「边界探针」应带归属族 改代码：${JSON.stringify(entry)}`)
})

check('L4 facet:direction 缺 family 被拒，且不落库', () => {
  const result = rejectOf('dirNoFamily')
  assert.equal(result.ok, false, '登记方向标签缺 family 应被拒，实际被接受')
  assert.equal(result.error.code, 'invalid', `拒绝应标 invalid：${JSON.stringify(result.error && result.error.code)}`)
  assert.ok(/必须给 family/u.test(String(result.error.message)), `拒绝文案应提示必须给 family，实际：${String(result.error.message)}`)
  const names = Object.values(needRegistry().data.groups || {}).flat().map((item) => item.name)
  assert.equal(names.includes('空方向'), false, `被拒词「空方向」不应落库：${JSON.stringify(names.filter((name) => name === '空方向'))}`)
})

check('L5 facet:direction 归属族未登记被拒，且不落库', () => {
  const result = rejectOf('dirUnknownFamily')
  assert.equal(result.ok, false, '归属族未登记时登记方向应被拒，实际被接受')
  assert.equal(result.error.code, 'invalid', `拒绝应标 invalid：${JSON.stringify(result.error && result.error.code)}`)
  assert.ok(/未登记/u.test(String(result.error.message)), `拒绝文案应提示族未登记，实际：${String(result.error.message)}`)
  const names = Object.values(needRegistry().data.groups || {}).flat().map((item) => item.name)
  assert.equal(names.includes('幽灵方向'), false, `被拒词「幽灵方向」不应落库：${JSON.stringify(names.filter((name) => name === '幽灵方向'))}`)
})

check('L6 facet:topic 正常登记（词表 topic 面可见）', () => {
  const entry = (needRegistry().data.groups.topic || []).find((item) => item.name === '口径同步')
  assert.ok(entry, `词表 topic 面缺「口径同步」：${JSON.stringify((needRegistry().data.groups.topic || []).map((item) => item.name))}`)
  assert.equal(entry.facet, 'topic', `「口径同步」面应为 topic：${JSON.stringify(entry)}`)
})

check('L7 facet:quality 正常登记（词表 quality 面可见）', () => {
  const entry = (needRegistry().data.groups.quality || []).find((item) => item.name === '权限边界')
  assert.ok(entry, `词表 quality 面缺「权限边界」：${JSON.stringify((needRegistry().data.groups.quality || []).map((item) => item.name))}`)
  assert.equal(entry.facet, 'quality', `「权限边界」面应为 quality：${JSON.stringify(entry)}`)
})

check('L8 facet 非字符串（数组/数字/对象/布尔）四种全被拒，文案指明必须是字符串', () => {
  const f = needFixture()
  assert.equal(f.rejects.nonString.length, 4, '前置应采集 4 种非字符串 facet')
  for (const { facet, result } of f.rejects.nonString) {
    assert.equal(result.ok, false, `facet=${JSON.stringify(facet)} 应被拒，实际被接受`)
    assert.equal(result.error.code, 'invalid', `facet=${JSON.stringify(facet)} 拒绝应标 invalid：${JSON.stringify(result.error && result.error.code)}`)
    assert.ok(String(result.error.message).includes('字符串'), `facet=${JSON.stringify(facet)} 文案应说明必须是字符串，实际：${String(result.error.message)}`)
  }
  const ctx = needDetail('r1').row.context
  assert.equal(ctx.includes('拒收标签'), false, `非字符串拒收词不应被写回 r1 context：${JSON.stringify(ctx)}`)
})

check('L9 拒收不落库且不留脏状态：被拒词不在词表，r1 context 只多合法登记的数组标签', () => {
  const f = needFixture()
  const names = Object.values(needRegistry().data.groups || {}).flat().map((item) => item.name)
  for (const word of ['搬运', '空方向', '幽灵方向', '拒收标签']) {
    assert.equal(names.includes(word), false, `被拒词「${word}」不应出现在词表：${JSON.stringify(names.filter((name) => name === word))}`)
  }
  const ctx = needDetail('r1').row.context
  assert.deepEqual(
    [...ctx].sort(),
    ['假绿', '回归断言', '数组标签'].sort(),
    `r1 context 应只含合法登记的三个标签，实际 ${JSON.stringify(ctx)}`,
  )
})

// =====================================================================
// 场景 3：client.js（打包产物）标签分级页 facet 列表 = 三面
// =====================================================================
function readClientFiles() {
  return {
    bundle: fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8'),
    source: fs.readFileSync(path.join(ROOT, 'client', '55-families.js'), 'utf8'),
  }
}
/** 截出 Tags() 区块：到下一个模块级 `function ` 为止（源片末尾没有下一个函数，则到 EOF）。 */
function tagsBlockOf(text, where) {
  const startMarker = 'function Tags() {'
  const start = text.indexOf(startMarker)
  assert.ok(start >= 0, `${where} 找不到标签分级页组件 Tags()`)
  const next = text.indexOf('\n    function ', start + startMarker.length)
  return next < 0 ? text.slice(start) : text.slice(start, next)
}

check('C1 client.js 标签分级页的 facet 列表是 direction/topic/quality（三面）', () => {
  const { bundle } = readClientFiles()
  const block = tagsBlockOf(bundle, 'client.js')
  assert.ok(block.includes("request('/tag-tree')"), '截到的区块应请求 /tag-tree（标签分级页）')
  assert.ok(
    block.includes("const labels = { direction: '方向', topic: '主题', quality: '质量' }"),
    `标签分级页 title 映射应只剩三面：${block.slice(0, 400)}`,
  )
  const literal = "['direction', 'topic', 'quality']"
  const occurrences = block.split(literal).length - 1
  assert.ok(occurrences >= 2, `标签分级页应有 hasAny + map 两处三面列表，实际 ${occurrences} 处`)
  assert.ok(block.includes(`${literal}.map(facetOf)`), '标签分级页应按三面渲染分组')
})

check('C2 client.js 标签分级页区块不含 action 面字面量', () => {
  const { bundle } = readClientFiles()
  const block = tagsBlockOf(bundle, 'client.js')
  const hits = block.match(/action/gu) || []
  assert.equal(hits.length, 0, `标签分级页不应再出现 action 面：${JSON.stringify(block.match(/.{0,40}action.{0,40}/u))}`)
})

check('C3 产物已重建：client.js 的 Tags() 区块与源片 client/55-families.js 一致', () => {
  const { bundle, source } = readClientFiles()
  const bundleBlock = tagsBlockOf(bundle, 'client.js')
  const sourceBlock = tagsBlockOf(source, 'client/55-families.js')
  assert.ok(sourceBlock.length > 800, `源片 Tags() 区块过短（${sourceBlock.length} 字符），截取可能失败`)
  assert.equal(
    bundleBlock.trimEnd(),
    sourceBlock.trimEnd(),
    'client.js 里的标签分级页区块与源片不一致：改了 client/55-families.js 却没重建产物',
  )
})

check('C4 client.js 全文没有旧的四面标签分级列表残留', () => {
  const { bundle } = readClientFiles()
  for (const legacy of [
    "['action', 'direction', 'topic', 'quality'].map(facetOf)",
    "['action', 'direction', 'topic', 'quality'].some(",
  ]) {
    assert.equal(bundle.includes(legacy), false, `打包产物仍有旧四面列表：${legacy}`)
  }
})

// =====================================================================
// 场景 4：engram_record 落库 context 剥 action 词（经 /experience 视图读回）
// =====================================================================
check('R1 engram_record 回执剥掉 action 词（校验/提交/验收/沉淀），保留主题词 失败重试', () => {
  const f = needFixture()
  const tags = f.strip.tags
  assert.ok(Array.isArray(tags), `回执应有实际落盘标签：${JSON.stringify(f.strip)}`)
  for (const word of ['校验', '提交', '验收', '沉淀']) {
    assert.equal(tags.includes(word), false, `回执不该报落盘 action 词「${word}」：${JSON.stringify(tags)}`)
  }
  assert.ok(tags.includes('失败重试'), `主题标签「失败重试」应保留：${JSON.stringify(tags)}`)
})

check('R2 GET /experience 读回的落库 context 不含 action 词，含失败重试', () => {
  const row = needDetail('strip').row
  const ctx = row.context
  assert.ok(Array.isArray(ctx), `落库 context 应是数组：${JSON.stringify(row)}`)
  for (const word of ['校验', '提交', '验收', '沉淀']) {
    assert.equal(ctx.includes(word), false, `落库 context 不该含 action 词「${word}」：${JSON.stringify(ctx)}`)
  }
  assert.ok(ctx.includes('失败重试'), `落库 context 应保留「失败重试」：${JSON.stringify(ctx)}`)
})

check('R3 回执标签与视图读回的落库 context 一致', () => {
  const f = needFixture()
  const ctx = needDetail('strip').row.context
  assert.deepEqual([...f.strip.tags].sort(), [...ctx].sort(), `回执 ${JSON.stringify(f.strip.tags)} 与落库 ${JSON.stringify(ctx)} 不一致`)
})

// =====================================================================
// 场景 5：engram_family list query 用方向标签仍能命中族
// =====================================================================
check('F1 query 方向标签「回归断言」命中族 跑测试（count=2，score>0）', () => {
  const out = call('engram_family', { action: 'list', query: '回归断言' })
  assert.equal(out.query, '回归断言', '回执应回显 query')
  assert.equal(out.total, 4, `全量族数应为 4（跑测试/写断言/改代码/写脚本），实际 ${out.total}`)
  const hit = (out.families || []).find((item) => item.family === '跑测试')
  assert.ok(hit, `方向标签「回归断言」应搜到族「跑测试」：${JSON.stringify(out.families)}`)
  assert.ok(Number(hit.score) > 0, `命中族 score 应 >0：${JSON.stringify(hit)}`)
  assert.equal(hit.count, 2, `「跑测试」count 应为 2：${JSON.stringify(hit)}`)
})

check('F2 query 方向标签「契约断言」命中族 写断言（count=1）', () => {
  const out = call('engram_family', { action: 'list', query: '契约断言' })
  const hit = (out.families || []).find((item) => item.family === '写断言')
  assert.ok(hit, `方向标签「契约断言」应搜到族「写断言」：${JSON.stringify(out.families)}`)
  assert.ok(Number(hit.score) > 0, `命中族 score 应 >0：${JSON.stringify(hit)}`)
  assert.equal(hit.count, 1, `「写断言」count 应为 1：${JSON.stringify(hit)}`)
})

check('F3 query 方向标签「边界探针」命中族 改代码（count=1）', () => {
  const out = call('engram_family', { action: 'list', query: '边界探针' })
  const hit = (out.families || []).find((item) => item.family === '改代码')
  assert.ok(hit, `方向标签「边界探针」应搜到族「改代码」：${JSON.stringify(out.families)}`)
  assert.ok(Number(hit.score) > 0, `命中族 score 应 >0：${JSON.stringify(hit)}`)
  assert.equal(hit.count, 1, `「改代码」count 应为 1：${JSON.stringify(hit)}`)
})

check('F4 方向标签与主题/质量词混合 query 仍命中族（方向仍参与族匹配）', () => {
  const out = call('engram_family', { action: 'list', query: '回归断言 假绿' })
  assert.equal(out.query, '回归断言 假绿', '回执应回显 query')
  const hit = (out.families || []).find((item) => item.family === '跑测试')
  assert.ok(hit, `混合 query 应仍命中族「跑测试」：${JSON.stringify(out.families)}`)
  assert.ok(Number(hit.score) > 0, `混合 query 命中族 score 应 >0：${JSON.stringify(hit)}`)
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
