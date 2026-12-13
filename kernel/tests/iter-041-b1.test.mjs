/**
 * 0.41 B1 黑盒：对象写入规则与搜索。
 *
 * 黑盒口径：只经 buildTools 产出的工具接口（engram_object / engram_recall / engram_record）、
 * HTTP 只读视图 GET /objects（handleRequest + 指向临时库的 live source）、
 * 以及「构建产物 vs 源码」的文本断言观察行为；不 import 内核内部实现函数，
 * 也不直接读写真实库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * 覆盖（计划书-0.41 §2/§4）：
 *   A. engram_object list query：建两个对象后，按任务名 / 步骤（famile/note）能搜到；
 *      结果带 score 且降序；非命中不出；query 回显去空白。
 *   B. top-5：命中超过 5 个时只回 5 个，total 仍是全量对象数；不传 query 仍全量列。
 *   C. 对象不进 engram_recall：即便 intent 逐字抄对象名+步骤，candidates 里也没有对象。
 *   D. GET /objects：available/total/objects 形状 + 链/步字段可读。
 *   E. 工具面写作规则：engram_object 描述写了「什么时候写」与粒度（对象名=任务/链=做法/步=族+方向）。
 *   F. UI 源码 client/80-objects.js：空态写入引导 + 前端过滤逻辑 + 搜索框（绑定 query/setQuery）。
 *   G. 构建产物 client.js：对象页区域包含 0.41 引导与过滤逻辑（证明重建过），且含搜索框。
 *
 * 运行：node kernel/tests/iter-041-b1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { createLiveSource } from '../../ui/live.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'

const RUN = 'node kernel/tests/iter-041-b1.test.mjs'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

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

function countOf(text, needle) {
  return String(text).split(needle).length - 1
}

// ---------- 夹具：临时库（唯一写入位置） ----------
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-041-b1-'))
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

// 两个主对象：任务名、步骤 note、步骤族都可被 query 命中。
const OBJ_A = '修登录重试'
const OBJ_B = '给课件补实验页'
const SHARED = '发布前检查'
let FIXTURE = null

function needFixture() {
  assert.ok(FIXTURE !== null, '前置准备失败，后续用例无法进行')
  return FIXTURE
}

check('前置 create 两个对象：链/步数落库，回执带 id', () => {
  const a = call('engram_object', {
    action: 'create',
    object: OBJ_A,
    note: '登录恢复',
    chain: [
      { family: '改代码', note: `登录失败时重试三次，每秒退避；${SHARED}覆盖` },
      { family: '跑测试', note: '覆盖重试路径' },
    ],
  })
  const b = call('engram_object', {
    action: 'create',
    object: OBJ_B,
    note: '课件补页',
    chain: [
      { family: '改文档', note: `把实验步骤补进课件；${SHARED}通过` },
    ],
  })
  assert.equal(a.object, OBJ_A, `对象 A 名称不符：${JSON.stringify(a)}`)
  assert.equal(a.chains, 1, `对象 A 应有 1 条链：${JSON.stringify(a)}`)
  assert.equal(a.steps, 2, `对象 A 首链应有 2 步：${JSON.stringify(a)}`)
  assert.equal(b.object, OBJ_B, `对象 B 名称不符：${JSON.stringify(b)}`)
  assert.equal(b.steps, 1, `对象 B 首链应有 1 步：${JSON.stringify(b)}`)
  for (const out of [a, b]) assert.equal(typeof out.id, 'string', `create 应回 id：${JSON.stringify(out)}`)
  FIXTURE = { aId: a.id, bId: b.id }
})

// ---------- A. engram_object list query ----------
check('A1 list query 按任务名「登录」命中对象 A，且 score>0', () => {
  const out = call('engram_object', { action: 'list', query: '登录' })
  assert.equal(out.query, '登录', `回执应回显 query：${JSON.stringify(out)}`)
  assert.ok(Array.isArray(out.objects) && out.objects.length >= 1, `应至少命中 1 个：${JSON.stringify(out)}`)
  assert.equal(out.objects[0].object, OBJ_A, `任务名命中应排第一：${JSON.stringify(out.objects.map((item) => item.object))}`)
  assert.ok(Number(out.objects[0].score) > 0, `命中项 score 应 >0：${JSON.stringify(out.objects[0])}`)
})

check('A2 list query 按步骤 note「退避」命中对象 A（模型视角能靠步骤找回任务）', () => {
  const out = call('engram_object', { action: 'list', query: '退避' })
  assert.ok(out.objects.length >= 1, `步骤 note 命中不应为空：${JSON.stringify(out)}`)
  assert.equal(out.objects[0].object, OBJ_A, `「退避」在 A 的步骤 note 里，应排第一：${JSON.stringify(out.objects.map((item) => item.object))}`)
  assert.ok(Number(out.objects[0].score) > 0, `命中项 score 应 >0：${JSON.stringify(out.objects[0])}`)
})

check('A3 list query 按步骤族「改文档」命中对象 B', () => {
  const out = call('engram_object', { action: 'list', query: '改文档' })
  assert.ok(out.objects.length >= 1, `步骤族命中不应为空：${JSON.stringify(out)}`)
  assert.equal(out.objects[0].object, OBJ_B, `「改文档」是 B 的步骤族，应排第一：${JSON.stringify(out.objects.map((item) => item.object))}`)
})

check('A4 query 结果 score 降序、每条都 >0，非命中项不出现', () => {
  const out = call('engram_object', { action: 'list', query: '登录' })
  assert.ok(out.objects.length >= 1, '前置：应至少命中 1 个')
  for (let index = 0; index < out.objects.length; index += 1) {
    assert.ok(Number(out.objects[index].score) > 0, `第 ${index + 1} 条 score 应 >0：${JSON.stringify(out.objects[index])}`)
    if (index > 0) {
      assert.ok(
        Number(out.objects[index - 1].score) >= Number(out.objects[index].score),
        `score 应降序：${JSON.stringify(out.objects.map((item) => [item.object, item.score]))}`,
      )
    }
  }
  const miss = call('engram_object', { action: 'list', query: '麒麟凤' })
  assert.equal(miss.count, 0, `完全不相干的 query 不应命中：${JSON.stringify(miss)}`)
  assert.deepEqual(miss.objects, [], `非命中应回空数组：${JSON.stringify(miss.objects)}`)
})

check('A5 query 前后空白被裁掉，回执 query 是裁剪后的词', () => {
  const out = call('engram_object', { action: 'list', query: '  登录  ' })
  assert.equal(out.query, '登录', `回执 query 应去空白：${JSON.stringify(out.query)}`)
  assert.ok(out.objects.length >= 1, `裁剪后仍应命中：${JSON.stringify(out)}`)
})

// ---------- B. top-5 与无 query 全量列 ----------
check('B1 list query 命中 6 个只回 top-5，total 仍是全量 6', () => {
  for (const suffix of ['甲', '乙', '丙', '丁']) {
    const out = call('engram_object', {
      action: 'create',
      object: `${SHARED}${suffix}`,
      chain: [{ family: '跑测试', note: `发布前跑全量检查${suffix}` }],
    })
    assert.equal(typeof out.id, 'string', `辅助对象创建失败：${JSON.stringify(out)}`)
  }
  const out = call('engram_object', { action: 'list', query: SHARED })
  assert.equal(out.query, SHARED, '回执应回显 query')
  assert.equal(out.total, 6, `total 应是全量对象数 6，实际 ${out.total}`)
  assert.equal(out.count, 5, `命中 6 个应截到 top-5，实际 count=${out.count}：${JSON.stringify(out.objects.map((item) => item.object))}`)
  assert.equal(out.objects.length, 5, `objects 应只有 5 条，实际 ${out.objects.length}`)
  const ids = new Set(out.objects.map((item) => item.id))
  assert.equal(ids.size, 5, `top-5 不应重复：${JSON.stringify([...ids])}`)
  for (let index = 1; index < out.objects.length; index += 1) {
    assert.ok(
      Number(out.objects[index - 1].score) >= Number(out.objects[index].score),
      `top-5 应按 score 降序：${JSON.stringify(out.objects.map((item) => item.score))}`,
    )
  }
})

check('B2 不传 query / 只传空白：仍全量列 6 个（0.35 行为不变）', () => {
  const all = call('engram_object', { action: 'list' })
  assert.equal(all.count, 6, `全量列应有 6 个对象，实际 ${all.count}`)
  assert.equal(all.objects.length, 6, `objects 应有 6 条，实际 ${all.objects.length}`)
  const blank = call('engram_object', { action: 'list', query: '   ' })
  assert.equal(blank.count, 6, `空白 query 应等同全量列，实际 ${blank.count}`)
  const names = all.objects.map((item) => item.object)
  for (const expected of [OBJ_A, OBJ_B]) assert.ok(names.includes(expected), `全量列应含「${expected}」：${JSON.stringify(names)}`)
})

// ---------- C. 对象不进 engram_recall ----------
let RECALL_FIXTURE = null

check('C0 前置：记一条与对象无关的经验，并建一个名字很扎眼的对象', () => {
  const recorded = call('engram_record', {
    intent: '核对对象不进经验召回',
    action: '写一条仅作对照的经验并跑一次召回边界',
    outcome: 'success',
    typeName: '验收',
    family: '写断言',
    context: ['召回边界'],
  })
  assert.equal(recorded.skipped, undefined, `对照经验被拒记：${JSON.stringify(recorded)}`)
  const obj = call('engram_object', {
    action: 'create',
    object: '青蚨对象不应召回',
    chain: [{ family: '跑测试', note: '青蚨步骤也不该召回' }],
  })
  assert.equal(typeof obj.id, 'string', `标记对象创建失败：${JSON.stringify(obj)}`)
  RECALL_FIXTURE = { expId: recorded.id, objId: obj.id }
})

check('C1 engram_recall(intent=对象名+步骤)：回执无 objects，candidates 里没有对象', () => {
  needFixture()
  assert.ok(RECALL_FIXTURE !== null, '前置准备失败')
  const out = call('engram_recall', { intent: '青蚨对象不应召回 青蚨步骤也不该召回', detail: true })
  assert.ok(out !== null && typeof out === 'object', `召回应回对象：${JSON.stringify(out)}`)
  assert.equal('objects' in out, false, `engram_recall 回执不应带 objects 字段：${JSON.stringify(Object.keys(out))}`)
  assert.ok(Array.isArray(out.candidates), `candidates 应是数组：${JSON.stringify(out.candidates)}`)
  const text = JSON.stringify(out.candidates)
  assert.equal(text.includes('青蚨'), false, `candidates 里不应出现对象标记：${text}`)
  for (const candidate of out.candidates) {
    assert.equal('object' in candidate, false, `候选不应是对象（带 object 字段）：${JSON.stringify(candidate)}`)
  }
  assert.equal('object' in out, false, `回执顶层不应回对象名：${JSON.stringify(out)}`)
})

check('C2 engram_recall 读的是经验：对照经验的回执也没有对象字段（对照组）', () => {
  assert.ok(RECALL_FIXTURE !== null, '前置准备失败')
  const out = call('engram_recall', { intent: '核对对象不进经验召回 写一条仅作对照的经验并跑一次召回边界', detail: true })
  assert.equal('objects' in out, false, `engram_recall 回执不应带 objects 字段：${JSON.stringify(Object.keys(out))}`)
  const text = JSON.stringify(out.candidates)
  assert.equal(text.includes('青蚨'), false, `对照组候选也不该混入对象：${text}`)
})

// ---------- D. GET /objects（live 数据源指向临时库） ----------
function fakeReq(url, method = 'GET') {
  return { url, method, async *[Symbol.asyncIterator]() { /* 无 body */ } }
}
function fakeRes() {
  return {
    statusCode: 0,
    body: '',
    setHeader() {},
    end(body) { this.body = String(body === undefined ? '' : body) },
  }
}

let HTTP = { status: 0, payload: null, error: null }
try {
  const source = createLiveSource({ dataDir: DIR })
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}/objects`), res, source)
  HTTP = { status: res.statusCode, payload: JSON.parse(res.body), error: null }
} catch (error) {
  HTTP.error = error
}

check('D1 GET /objects 200 且 data 形状为 available/total/objects（7 个对象）', () => {
  assert.equal(HTTP.error, null, `GET /objects 抛错：${HTTP.error && (HTTP.error.stack || HTTP.error.message)}`)
  assert.equal(HTTP.status, 200, `状态码应为 200，实际 ${HTTP.status}`)
  const payload = HTTP.payload
  assert.equal(payload.ok, true, `回执应 ok:true：${JSON.stringify(payload).slice(0, 200)}`)
  const data = payload.data
  assert.ok(data && typeof data === 'object', '回执应有 data')
  assert.equal(data.available, true, `live 临时库 available 应为 true：${JSON.stringify(data.available)}`)
  assert.equal(typeof data.total, 'number', `total 应是数字：${JSON.stringify(data.total)}`)
  assert.ok(Array.isArray(data.objects), `objects 应是数组：${JSON.stringify(data.objects)}`)
  assert.equal(data.total, 7, `total 应为 7（6 + 青蚨），实际 ${data.total}`)
  assert.equal(data.objects.length, data.total, `objects 数量应与 total 一致：${data.objects.length} vs ${data.total}`)
})

check('D2 GET /objects：每条有 id/object/chains，链与步字段可读（族名已解析）', () => {
  assert.equal(HTTP.error, null, '前置：HTTP 失败')
  const objects = HTTP.payload.data.objects
  assert.ok(objects.length > 0, '前置：应有对象')
  for (const item of objects) {
    assert.equal(typeof item.id, 'string', `对象缺 id：${JSON.stringify(item)}`)
    assert.equal(typeof item.object, 'string', `对象缺 object：${JSON.stringify(item)}`)
    assert.ok(Array.isArray(item.chains), `对象 chains 应是数组：${JSON.stringify(item)}`)
    for (const chain of item.chains) {
      assert.equal(typeof chain.at, 'string', `链缺 at：${JSON.stringify(chain)}`)
      assert.ok(Array.isArray(chain.steps) && chain.steps.length >= 1, `链应有步：${JSON.stringify(chain)}`)
      for (const step of chain.steps) {
        assert.equal(typeof step.family, 'string', `步的 family 应解析成名字：${JSON.stringify(step)}`)
        assert.notEqual(step.family, '', '步的 family 不应为空')
      }
    }
  }
  const a = objects.find((item) => item.object === OBJ_A)
  assert.ok(a, `GET /objects 应含「${OBJ_A}」：${JSON.stringify(objects.map((item) => item.object))}`)
  assert.deepEqual(a.chains[0].steps.map((step) => step.family), ['改代码', '跑测试'], `A 的步骤族应解析成名字：${JSON.stringify(a.chains[0].steps)}`)
  const b = objects.find((item) => item.object === OBJ_B)
  assert.ok(b, `GET /objects 应含「${OBJ_B}」`)
  assert.deepEqual(b.chains[0].steps.map((step) => step.family), ['改文档'], `B 的步骤族应解析成名字：${JSON.stringify(b.chains[0].steps)}`)
})

// ---------- D'. 步骤方向也能被 query 命中（0.41：对象名 + 步的族/方向/note） ----------
let DIRECTION_OBJECT = ''
check('D3 前置：给族登记方向，建一个步骤带 direction 的对象', () => {
  const recorded = call('engram_record', {
    intent: '给对象步骤登记方向标签',
    action: '用 engram_type 给族登记方向，再按方向搜对象',
    outcome: 'success',
    typeName: '验收',
    family: '跑测试',
    context: ['方向登记'],
  })
  assert.equal(recorded.skipped, undefined, `方向夹具经验被拒记：${JSON.stringify(recorded)}`)
  const label = call('engram_type', { action: 'label', id: recorded.id, labels: ['对象方向搜索'], facet: 'direction', family: '跑测试' })
  assert.ok(Array.isArray(label.labels) && label.labels.includes('对象方向搜索'), `方向登记失败：${JSON.stringify(label)}`)
  const created = call('engram_object', {
    action: 'create',
    object: '方向搜索专用对象',
    chain: [{ family: '跑测试', direction: '对象方向搜索', note: '用方向找回任务' }],
  })
  assert.equal(typeof created.id, 'string', `带方向对象创建失败：${JSON.stringify(created)}`)
  DIRECTION_OBJECT = created.object
})

check('D4 list query 按步骤方向「对象方向搜索」命中对象', () => {
  assert.notEqual(DIRECTION_OBJECT, '', '前置准备失败')
  const out = call('engram_object', { action: 'list', query: '对象方向搜索' })
  assert.ok(out.objects.length >= 1, `方向命中不应为空：${JSON.stringify(out)}`)
  assert.equal(out.objects[0].object, DIRECTION_OBJECT, `方向命中应排第一：${JSON.stringify(out.objects.map((item) => [item.object, item.score]))}`)
  assert.ok(Number(out.objects[0].score) > 0, `方向命中项 score 应 >0：${JSON.stringify(out.objects[0])}`)
})

// ---------- E. 工具面：写作规则进描述 ----------
check('E1 engram_object 参数声明含 query（仅 list 用，说明模糊搜 top-5）', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_object')
  assert.ok(tool, '缺 engram_object 工具')
  assert.ok(tool.parameters && tool.parameters.query, 'engram_object 参数声明缺 query')
  const description = String(tool.parameters.query.description || '')
  assert.ok(description.includes('list'), `query 说明应限定 list：${description}`)
  assert.ok(/top\s*5|top-5/u.test(description), `query 说明应写 top-5：${description}`)
})

check('E2 engram_object 工具描述写了「什么时候写」与粒度（对象名=任务/链=一次做法/步=族+方向）', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_object')
  assert.ok(tool, '缺 engram_object 工具')
  const description = String(tool.description || '')
  assert.ok(description.includes('什么时候写'), `描述应写什么时候写：${description}`)
  assert.ok(description.includes('对象名=任务'), `描述应写对象名=任务：${description}`)
  assert.ok(description.includes('一条链=一次做法'), `描述应写一条链=一次做法：${description}`)
  assert.ok(description.includes('一步=族+方向'), `描述应写一步=族+方向：${description}`)
})

// ---------- F. UI 源码：搜索框 + 引导 ----------
const SOURCE_PATH = path.join(ROOT, 'client', '80-objects.js')
const BUILD_PATH = path.join(ROOT, 'client.js')

check('F1 client/80-objects.js 空态写入引导：讲 engram_object 怎么用（粒度三句）', () => {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8')
  assert.ok(source.includes('还没有对象链'), '空态文案缺失')
  assert.ok(source.includes('多步任务用 engram_object 记分步链'), `空态应引导 engram_object：${source.slice(0, 1200)}`)
  assert.ok(source.includes('对象名=任务'), '空态引导缺「对象名=任务」')
  assert.ok(source.includes('一条链=一次做法'), '空态引导缺「一条链=一次做法」')
  assert.ok(source.includes('一步=族+方向'), '空态引导缺「一步=族+方向」')
})

check('F2 client/80-objects.js 有前端过滤逻辑：按对象名 + 分支 hints 过滤', () => {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8')
  assert.ok(source.includes('query.trim()'), '缺 query.trim() 前端过滤入口')
  assert.ok(source.includes('item.object'), '过滤应匹配对象名 item.object')
  assert.ok(/hints[^\n]*when|hint\.when/u.test(source), '过滤应匹配分支 hints.when')
  assert.ok(source.includes('visible.map'), '列表应渲染过滤后的 visible')
})

check('F3 [预期失败] client/80-objects.js 有搜索框：input 绑定 query/setQuery（可按对象名/分支搜）', () => {
  const source = fs.readFileSync(SOURCE_PATH, 'utf8')
  // 搜索框必须真的渲染出来：input + 受控 value=query + onChange 调 setQuery。
  assert.ok(/h\(\s*(['"])input\1/u.test(source), 'client/80-objects.js:57 对象列表头没有 h(\'input\') 搜索框：query 状态无任何输入入口')
  assert.ok(countOf(source, 'setQuery(') >= 1, `client/80-objects.js:7 setQuery 只有声明、没有调用（出现 ${countOf(source, 'setQuery(')} 次）：搜索框没渲染，前端过滤永远拿不到输入`)
  assert.ok(/value:\s*query/u.test(source), '搜索框应受控绑定 value: query')
  assert.ok(/placeholder:[^,}]*搜/u.test(source), '搜索框应有「搜…」占位提示')
})

// ---------- G. 构建产物：重建过 + 对象页含搜索框 ----------
function buildObjectsRegion() {
  const build = fs.readFileSync(BUILD_PATH, 'utf8')
  const start = build.indexOf('function Objects(props)')
  assert.ok(start >= 0, 'client.js 里找不到对象页函数 Objects')
  const end = build.indexOf('const NAV = [', start)
  assert.ok(end > start, 'client.js 里找不到对象页区域终点（const NAV）')
  return build.slice(start, end)
}

check('G1 client.js 是 0.41 重建产物：对象页区域含新引导与前端过滤逻辑', () => {
  const region = buildObjectsRegion()
  assert.ok(region.includes('多步任务用 engram_object 记分步链'), 'client.js 对象页缺 0.41 空态引导（像是没重建）')
  assert.ok(region.includes('const [query, setQuery]'), 'client.js 对象页缺 0.41 query 状态（像是没重建）')
  assert.ok(region.includes('query.trim()'), 'client.js 对象页缺 0.41 前端过滤（像是没重建）')
  assert.ok(region.includes('visible.map'), 'client.js 对象页列表未改用过滤结果 visible')
  const sourceStat = fs.statSync(SOURCE_PATH)
  const buildStat = fs.statSync(BUILD_PATH)
  assert.ok(buildStat.mtimeMs >= sourceStat.mtimeMs, `client.js 比源码旧（源码 ${sourceStat.mtime.toISOString()} / 产物 ${buildStat.mtime.toISOString()}）：改完没重建`)
})

check('G2 [预期失败] client.js 对象页区域含搜索框（input 绑定 query/setQuery）', () => {
  const region = buildObjectsRegion()
  assert.ok(/h\(\s*(['"])input\1/u.test(region), 'client.js:6186 对象页没有 h(\'input\') 搜索框：构建产物里搜索框缺失')
  assert.ok(countOf(region, 'setQuery(') >= 1, `client.js:6136 setQuery 只有声明、没有调用（出现 ${countOf(region, 'setQuery(')} 次）：对象页搜索框没渲染`)
  assert.ok(/value:\s*query/u.test(region), 'client.js 搜索框应受控绑定 value: query')
})

// ---------- 收尾 ----------
try { fs.rmSync(DIR, { recursive: true, force: true }) } catch { /* 清理失败不影响结果 */ }

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
