/**
 * 0.41 · B41-2 黑盒（换角度，不复用 B1）：
 *   1) `/objects` 形状 + `engram_object list/show/query` 跨工具/HTTP 的一致性（同一对象两侧都能找到）；
 *   2) 对象页 UI 真渲染：input 受控绑定 query/setQuery、按对象名/分支 hints 过滤、空态写入引导，
 *      构建产物 client.js 与源码同步（函数体逐字一致 + 行为一致）；
 *   3) 写规则：engram_object 描述含「什么时候写 + 粒度三件套」，提示段「写」句含 engram_object；
 *   4) 对象不进 engram_recall：建对象前后同一 intent 的候选集合不变，回执不出现对象名/note/id；
 *   5) `list query` 边界：空串/纯空白=全量，无关词返回空且不抛错、不硬凑（score<=0 不出）。
 *
 * 约束：只读被测代码；只写 kernel/tests/iter-041-b2.test.mjs；夹具全部 mkdtemp，
 * 绝不读写真实库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * 运行：node kernel/tests/iter-041-b2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes, renderHint } from '../core.js'
import { createLiveSource } from '../../ui/live.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'

const RUN = 'node kernel/tests/iter-041-b2.test.mjs'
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

// ---------- 夹具：临时库（唯一写入位置） ----------
const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-041-b2-'))
const DATA_DIR = path.join(BASE, '.exp')
const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
ensureDefaultTypes(DATA_DIR)
// autoBind:false：不绑真实会话，避免扫描宿主 sessions 目录。
const TOOLS = buildTools((definition) => definition, {
  dataDir: DATA_DIR,
  usageLog: false,
  autoBind: false,
  recallLimitDefault: 8,
})

function call(name, args = {}) {
  const tool = TOOLS.find((item) => item.name === name)
  assert.ok(tool, `工具不存在：${name}`)
  return tool.execute(args)
}

const OBJ_MAIN = '绛霄链路巡检'
const OBJ_BRANCH = '玄霜分支巡检'
const OBJ_OTHER = '白露发布核对'
const OBJ_MARK = '青蚨对象不召回'
const MAIN_NOTE = '先跑冒烟再跑全量熔断阈值三次'
const MAIN_DIRECTION = '回归断言'
const BRANCH_WHEN = '霰雪接口超时'
const FAMILY = '跑测试'

let MAIN_ID = ''
let BRANCH_ID = ''
let TOOL_HINT = null

check('S0 夹具隔离：数据目录在系统临时区，不是真实库 .exp', () => {
  assert.ok(fs.existsSync(DATA_DIR), '临时数据目录没创建')
  assert.ok(path.resolve(DATA_DIR).startsWith(path.resolve(os.tmpdir()) + path.sep), `不在临时区：${DATA_DIR}`)
  assert.notEqual(path.resolve(DATA_DIR), path.resolve(REAL_STORE), '数据目录指向了真实库')
})

check('S1 前置：登记方向，建主对象（步里带族/方向/note）', () => {
  const anchor = call('engram_record', {
    intent: '给对象链步骤登记方向',
    action: '先记录方向锚点，再用 engram_type label 登记方向',
    outcome: 'success',
    typeName: '验收',
    family: FAMILY,
    context: ['对象方向'],
  })
  assert.equal(anchor.skipped, undefined, `方向锚点经验被拒记：${JSON.stringify(anchor)}`)
  const labelled = call('engram_type', { action: 'label', id: anchor.id, labels: [MAIN_DIRECTION], facet: 'direction', family: FAMILY })
  assert.ok(Array.isArray(labelled.labels) && labelled.labels.includes(MAIN_DIRECTION), `方向登记失败：${JSON.stringify(labelled)}`)
  const main = call('engram_object', {
    action: 'create',
    object: OBJ_MAIN,
    chain: [{ family: FAMILY, direction: MAIN_DIRECTION, note: MAIN_NOTE }],
  })
  assert.equal(main.object, OBJ_MAIN, `主对象名不符：${JSON.stringify(main)}`)
  assert.equal(main.chains, 1, `主对象应有 1 条链：${JSON.stringify(main)}`)
  assert.equal(main.steps, 1, `主对象首链应有 1 步：${JSON.stringify(main)}`)
  assert.equal(typeof main.id, 'string', `create 应回 id：${JSON.stringify(main)}`)
  MAIN_ID = main.id
})

check('S2 前置：建分支对象，3 条链各挂同一 when 的分支 → 产生常用分支 hints', () => {
  const created = call('engram_object', {
    action: 'create',
    object: OBJ_BRANCH,
    chain: [{ family: FAMILY, outcome: 'failed' }],
  })
  assert.equal(typeof created.id, 'string', `分支对象创建失败：${JSON.stringify(created)}`)
  BRANCH_ID = created.id
  for (let index = 1; index <= 3; index += 1) {
    if (index > 1) {
      const appended = call('engram_object', { action: 'append', object: OBJ_BRANCH, chain: [{ family: FAMILY, outcome: 'failed' }] })
      assert.equal(appended.chains, index, `追加第 ${index} 条链失败：${JSON.stringify(appended)}`)
    }
    const branched = call('engram_object', {
      action: 'branch',
      object: OBJ_BRANCH,
      chainIndex: index,
      stepPath: [1],
      when: BRANCH_WHEN,
      steps: [{ family: '改代码' }],
    })
    assert.equal(branched.branches, 1, `第 ${index} 条链挂分支失败：${JSON.stringify(branched)}`)
  }
  const list = call('engram_object', { action: 'list' })
  const item = list.objects.find((entry) => entry.object === OBJ_BRANCH)
  assert.ok(item, `对象清单里没有「${OBJ_BRANCH}」`)
  assert.ok(Array.isArray(item.hints) && item.hints.length >= 1, `应产生 hints：${JSON.stringify(item)}`)
  TOOL_HINT = item.hints[0]
  assert.equal(TOOL_HINT.when, BRANCH_WHEN, `hints.when 不符：${JSON.stringify(TOOL_HINT)}`)
  assert.equal(TOOL_HINT.count, 3, `hints.count 应为 3：${JSON.stringify(TOOL_HINT)}`)
})

check('S3 前置：建第三个无关对象（用于前端过滤/全量对照）', () => {
  const out = call('engram_object', {
    action: 'create',
    object: OBJ_OTHER,
    chain: [{ family: '改文档', note: '对照对象，仅用于过滤和全量计数' }],
  })
  assert.equal(typeof out.id, 'string', `第三个对象创建失败：${JSON.stringify(out)}`)
})

// ---------- 跨面 HTTP：GET /objects 指向临时库 ----------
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
  const source = createLiveSource({ dataDir: DATA_DIR })
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}/objects`), res, source)
  HTTP = { status: res.statusCode, payload: JSON.parse(res.body), error: null }
} catch (error) {
  HTTP.error = error
}

// ---------- A. /objects 形状 + 工具/HTTP 跨面一致性 ----------
check('A1 GET /objects 200：available/total/objects 且与工具全量清单同一批 id', () => {
  assert.equal(HTTP.error, null, `GET /objects 抛错：${HTTP.error && (HTTP.error.stack || HTTP.error.message)}`)
  assert.equal(HTTP.status, 200, `状态码应为 200，实际 ${HTTP.status}`)
  assert.equal(HTTP.payload.ok, true, `回执应 ok:true：${JSON.stringify(HTTP.payload).slice(0, 160)}`)
  const data = HTTP.payload.data
  assert.equal(data.available, true, `live 临时库 available 应为 true：${JSON.stringify(data.available)}`)
  assert.equal(typeof data.total, 'number', `total 应是数字：${JSON.stringify(data.total)}`)
  assert.ok(Array.isArray(data.objects), `objects 应是数组`)
  const toolList = call('engram_object', { action: 'list' })
  assert.equal(data.total, toolList.count, `HTTP total 应等于工具全量数：${data.total} vs ${toolList.count}`)
  assert.equal(data.objects.length, data.total, `objects 数量应与 total 一致`)
  const httpIds = new Set(data.objects.map((item) => item.id))
  for (const item of toolList.objects) assert.ok(httpIds.has(item.id), `工具清单里的「${item.object}」不在 /objects：${[...httpIds].join(',')}`)
})

check('A2 /objects 每条形状可读：id/object/at/chains，步的族/方向/note 已解析', () => {
  assert.equal(HTTP.error, null, '前置：HTTP 失败')
  for (const item of HTTP.payload.data.objects) {
    assert.equal(typeof item.id, 'string', `缺 id：${JSON.stringify(item)}`)
    assert.equal(typeof item.object, 'string', `缺 object：${JSON.stringify(item)}`)
    assert.equal(typeof item.at, 'string', `缺 at：${JSON.stringify(item)}`)
    assert.ok(Array.isArray(item.chains), `chains 应是数组：${JSON.stringify(item)}`)
    assert.ok(Array.isArray(item.hints), `hints 应是数组：${JSON.stringify(item)}`)
    for (const chain of item.chains) {
      assert.equal(typeof chain.at, 'string', `链缺 at：${JSON.stringify(chain)}`)
      assert.ok(Array.isArray(chain.steps) && chain.steps.length >= 1, `链应有步：${JSON.stringify(chain)}`)
      for (const step of chain.steps) {
        assert.equal(typeof step.family, 'string', `步的 family 应解析成名字：${JSON.stringify(step)}`)
        assert.notEqual(step.family, '', '步的 family 不应为空')
      }
    }
  }
})

check('A3 同一对象两侧一致：show 的链与 /objects 的链逐字相同（含方向/note）', () => {
  assert.equal(HTTP.error, null, '前置：HTTP 失败')
  const shown = call('engram_object', { action: 'show', object: OBJ_MAIN })
  const viaHttp = HTTP.payload.data.objects.find((item) => item.id === MAIN_ID)
  assert.ok(viaHttp, `HTTP 里找不到 id=${MAIN_ID} 的主对象`)
  assert.equal(viaHttp.object, shown.object, `对象名不一致：${viaHttp.object} vs ${shown.object}`)
  assert.deepEqual(viaHttp.chains, shown.chains, `链视图不一致：HTTP=${JSON.stringify(viaHttp.chains)} / show=${JSON.stringify(shown.chains)}`)
  const step = viaHttp.chains[0].steps[0]
  assert.equal(step.family, FAMILY, `族名不一致：${JSON.stringify(step)}`)
  assert.equal(step.direction, MAIN_DIRECTION, `方向不一致：${JSON.stringify(step)}`)
  assert.equal(step.note, MAIN_NOTE, `note 不一致：${JSON.stringify(step)}`)
})

check('A4 同一对象两侧都能“搜到”：工具 list query 命中 id 与 /objects 同一条', () => {
  assert.equal(HTTP.error, null, '前置：HTTP 失败')
  const out = call('engram_object', { action: 'list', query: '绛霄' })
  assert.equal(out.count, 1, `「绛霄」应只命中主对象：${JSON.stringify(out.objects.map((item) => item.object))}`)
  assert.equal(out.objects[0].object, OBJ_MAIN, `命中对象不符：${JSON.stringify(out.objects[0])}`)
  assert.equal(out.objects[0].id, MAIN_ID, `工具侧 id 与创建回执不一致`)
  const viaHttp = HTTP.payload.data.objects.find((item) => item.id === out.objects[0].id)
  assert.ok(viaHttp, `工具搜到的 id 在 /objects 里找不到：${out.objects[0].id}`)
  assert.equal(viaHttp.object, OBJ_MAIN, `/objects 同 id 对象名不符：${viaHttp.object}`)
})

check('A5 工具 list 的 hints.steps 已解析成族名（族 id 不外泄）', () => {
  assert.ok(TOOL_HINT, '前置：没有 hints')
  assert.deepEqual(TOOL_HINT.steps, ['改代码'], `工具侧 hints.steps 应是族名：${JSON.stringify(TOOL_HINT)}`)
})

check('A6 /objects 的 hints.steps 按文档给族 id，与工具面解析出的族名指向同一步', () => {
  assert.equal(HTTP.error, null, '前置：HTTP 失败')
  const viaHttp = HTTP.payload.data.objects.find((item) => item.id === BRANCH_ID)
  assert.ok(viaHttp, `HTTP 里找不到分支对象 id=${BRANCH_ID}`)
  assert.ok(Array.isArray(viaHttp.hints) && viaHttp.hints.length >= 1, `/objects 应带 hints：${JSON.stringify(viaHttp)}`)
  // ui/API.md：hints[].steps 是族 id 列表（供前端按注册表解析）；工具面直接给当前族名。
  assert.ok(viaHttp.hints[0].steps.every((id) => typeof id === 'string' && id !== ''), `hints.steps 应是族 id 字符串：${JSON.stringify(viaHttp.hints[0].steps)}`)
  const shown = call('engram_object', { action: 'show', object: OBJ_BRANCH })
  assert.equal(viaHttp.hints[0].steps.length, shown.hints[0].steps.length, `两侧 hint 步数应一致：${JSON.stringify(viaHttp.hints[0].steps)} vs ${JSON.stringify(shown.hints[0].steps)}`)
  assert.deepEqual(shown.hints[0].steps, ['改代码'], `工具面应把族 id 解析成当前族名：${JSON.stringify(shown.hints[0].steps)}`)
})

check('A7 /objects 与工具 show 的 hints 形状一致（hint 的 reason/count/window 可读）', () => {
  assert.equal(HTTP.error, null, '前置：HTTP 失败')
  const shown = call('engram_object', { action: 'show', object: OBJ_BRANCH })
  const viaHttp = HTTP.payload.data.objects.find((item) => item.id === BRANCH_ID)
  assert.ok(shown.hints.length >= 1, `show 应带 hints：${JSON.stringify(shown.hints)}`)
  assert.equal(viaHttp.hints[0].reason, shown.hints[0].reason, `hints.reason 不一致：${JSON.stringify(viaHttp.hints[0])}`)
  assert.equal(viaHttp.hints[0].count, shown.hints[0].count, `hints.count 不一致：${JSON.stringify(viaHttp.hints[0])}`)
  assert.equal(viaHttp.hints[0].window, shown.hints[0].window, `hints.window 不一致：${JSON.stringify(viaHttp.hints[0])}`)
  assert.equal(viaHttp.hints[0].when, shown.hints[0].when, `hints.when 不一致：${JSON.stringify(viaHttp.hints[0])}`)
})

// ---------- B. 对象页 UI 真渲染（源码 + 构建产物） ----------
const SOURCE_PATH = path.join(ROOT, 'client', '80-objects.js')
const BUILD_PATH = path.join(ROOT, 'client.js')

/** 从源码/产物里按大括号配平切出 `function Objects(props) {…}`。 */
function sliceObjectsFunction(text) {
  const signature = 'function Objects(props) {'
  const start = text.indexOf(signature)
  assert.ok(start >= 0, `找不到 Objects 函数：${signature}`)
  let index = start + signature.length - 1
  let depth = 0
  let quote = null
  let escaped = false
  let lineComment = false
  let blockComment = false
  for (; index < text.length; index += 1) {
    const char = text[index]
    const next = text[index + 1]
    if (lineComment) {
      if (char === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false
        index += 1
      }
      continue
    }
    if (quote !== null) {
      if (escaped) {
        escaped = false
        continue
      }
      if (char === '\\') {
        escaped = true
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '/' && next === '/') {
      lineComment = true
      index += 1
      continue
    }
    if (char === '/' && next === '*') {
      blockComment = true
      index += 1
      continue
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, index + 1)
    }
  }
  throw new Error('Objects 函数大括号不配平')
}

const SOURCE_TEXT = fs.readFileSync(SOURCE_PATH, 'utf8')
const BUILD_TEXT = fs.readFileSync(BUILD_PATH, 'utf8')
const SOURCE_FN = sliceObjectsFunction(SOURCE_TEXT)
const BUILD_FN = sliceObjectsFunction(BUILD_TEXT)

function collectNodes(node, predicate, out = []) {
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectNodes(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  for (const child of node.children || []) collectNodes(child, predicate, out)
  return out
}

function collectText(node, out = []) {
  if (node === null || typeof node !== 'object') {
    if (typeof node === 'string') out.push(node)
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out)
    return out
  }
  for (const child of node.children || []) collectText(child, out)
  return out
}

/**
 * 用最小 React 桩真跑一遍 Objects：useLoad 直接给 data，useState 第二次调用受控为 query。
 * 返回渲染树、input 节点、setQuery 调用记录。
 */
function renderObjects(fnSource, data, query) {
  const setQueryCalls = []
  let stateCall = 0
  const useState = (initial) => {
    stateCall += 1
    if (stateCall === 1) return [null, () => {}]
    return [query, (value) => setQueryCalls.push(value)]
  }
  const useCallback = (fn) => fn
  const useLoad = () => ({ data, error: '', loading: false, reload: () => {} })
  const useRefreshEvent = () => {}
  const h = (type, props, ...children) => ({ type, props: props || {}, children })
  const Skeleton = (props) => ({ type: 'Skeleton', props, children: [] })
  const ErrorState = (props) => ({ type: 'ErrorState', props, children: [] })
  const Empty = (props) => ({ type: 'Empty', props, children: [props.children] })
  const Badge = (props) => ({ type: 'Badge', props, children: [props.children] })
  const fmtTime = (value) => String(value || '')
  const factory = new Function(
    'h', 'useState', 'useCallback', 'useLoad', 'useRefreshEvent', 'Skeleton', 'ErrorState', 'Empty', 'Badge', 'fmtTime',
    `${fnSource}; return Objects`,
  )
  const Objects = factory(h, useState, useCallback, useLoad, useRefreshEvent, Skeleton, ErrorState, Empty, Badge, fmtTime)
  const tree = Objects({})
  return {
    tree,
    text: collectText(tree).join('|'),
    inputs: collectNodes(tree, (node) => node.type === 'input'),
    setQueryCalls,
  }
}

const HTTP_DATA = HTTP.error === null ? HTTP.payload.data : { available: true, total: 0, objects: [] }

check('B0 构建产物同步：client.js 里的 Objects 函数体与 client/80-objects.js 逐字一致且不比源码旧', () => {
  assert.equal(BUILD_FN, SOURCE_FN, 'client.js 的 Objects 函数体与源码不一致（改完源码没重建，或构建被手改）')
  const sourceStat = fs.statSync(SOURCE_PATH)
  const buildStat = fs.statSync(BUILD_PATH)
  assert.ok(buildStat.mtimeMs >= sourceStat.mtimeMs, `client.js 比源码旧（源码 ${sourceStat.mtime.toISOString()} / 产物 ${buildStat.mtime.toISOString()}）`)
})

check('B1 对象页真的渲染搜索框：input 受控 value=query，onChange 调 setQuery', () => {
  const view = renderObjects(SOURCE_FN, HTTP_DATA, '玄霜')
  assert.equal(view.inputs.length, 1, `对象页应有且仅有一个搜索 input，实际 ${view.inputs.length}`)
  const input = view.inputs[0]
  assert.equal(input.props.value, '玄霜', `input 应受控绑定 query：${JSON.stringify(input.props)}`)
  assert.match(String(input.props.placeholder || ''), /搜/u, `input 占位应提示可搜：${JSON.stringify(input.props.placeholder)}`)
  assert.equal(typeof input.props.onChange, 'function', `input 缺 onChange，setQuery 没接上：${JSON.stringify(input.props)}`)
  input.props.onChange({ target: { value: '改' } })
  assert.deepEqual(view.setQueryCalls, ['改'], `onChange 应调 setQuery('改')，实际 ${JSON.stringify(view.setQueryCalls)}`)
})

check('B2 前端按对象名过滤：query=绛霄 只显示主对象，计数变 1 个', () => {
  const view = renderObjects(SOURCE_FN, HTTP_DATA, '绛霄')
  assert.ok(view.text.includes(OBJ_MAIN), `过滤结果应含「${OBJ_MAIN}」：${view.text.slice(0, 400)}`)
  assert.equal(view.text.includes(OBJ_BRANCH), false, `无关对象「${OBJ_BRANCH}」不应出现`)
  assert.equal(view.text.includes(OBJ_OTHER), false, `无关对象「${OBJ_OTHER}」不应出现`)
  assert.ok(view.text.includes('1 个'), `列表计数应显示「1 个」：${view.text.slice(0, 300)}`)
})

check('B3 前端按分支 hints 过滤：query=霰雪 命中 when，而对象名本身不含该词', () => {
  assert.equal(OBJ_BRANCH.includes('霰雪'), false, '前置：分支对象名本身不应含查询词')
  const view = renderObjects(SOURCE_FN, HTTP_DATA, '霰雪')
  assert.ok(view.text.includes(OBJ_BRANCH), `分支 hints.when 应让「${OBJ_BRANCH}」可见：${view.text.slice(0, 500)}`)
  assert.equal(view.text.includes(OBJ_MAIN), false, `主对象不应出现`)
  assert.equal(view.text.includes(OBJ_OTHER), false, `第三个对象不应出现`)
  assert.ok(view.text.includes('1 个'), `列表计数应显示「1 个」`)
})

check('B4 无对象空态：写入引导写清 engram_object 与粒度三句', () => {
  const view = renderObjects(SOURCE_FN, { available: true, total: 0, objects: [] }, '')
  for (const word of ['还没有对象链', 'engram_object', '对象名=任务', '一条链=一次做法', '一步=族+方向']) {
    assert.ok(view.text.includes(word), `空态引导应含「${word}」：${view.text}`)
  }
})

check('B5 过滤无命中：不崩、列表显示 0 个（不把未命中的对象硬塞进列表）', () => {
  const view = renderObjects(SOURCE_FN, HTTP_DATA, '龘靐齉爩')
  assert.ok(view.text.includes('0 个'), `无命中应显示「0 个」：${view.text.slice(0, 300)}`)
  assert.equal(view.inputs.length, 1, '无命中时搜索框仍应在')
})

check('B6 构建产物行为同步：产物里的 Objects 也能渲染输入、按分支过滤并显示空态引导', () => {
  const filtered = renderObjects(BUILD_FN, HTTP_DATA, '霰雪')
  assert.equal(filtered.inputs.length, 1, '构建产物对象页缺搜索 input')
  assert.equal(filtered.inputs[0].props.value, '霰雪', '构建产物 input 未受控绑定 query')
  assert.ok(filtered.text.includes(OBJ_BRANCH), `构建产物分支过滤失效：${filtered.text.slice(0, 400)}`)
  assert.ok(filtered.text.includes('1 个'), '构建产物过滤计数不正确')
  const empty = renderObjects(BUILD_FN, { available: true, total: 0, objects: [] }, '')
  for (const word of ['还没有对象链', 'engram_object', '对象名=任务', '一条链=一次做法', '一步=族+方向']) {
    assert.ok(empty.text.includes(word), `构建产物空态引导缺「${word}」：${empty.text}`)
  }
})

// ---------- C. 写规则：工具描述 + 提示段 ----------
check('C1 engram_object 描述写清「什么时候写」与粒度：对象名=任务/链=一次做法/步=族+方向', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_object')
  assert.ok(tool, '缺 engram_object 工具')
  const description = String(tool.description || '')
  for (const word of ['什么时候写', '对象名=任务', '一条链=一次做法', '一步=族+方向']) {
    assert.ok(description.includes(word), `engram_object 描述缺「${word}」：${description}`)
  }
  assert.match(description, /只记任务流水[^。]*engram_record/u, `描述应说明任务流水与可复用经验的分工：${description}`)
})

check('C2 提示段「写」句含 engram_object，并保留「多步任务」引导', () => {
  const hintDir = path.join(BASE, 'hint')
  const hint = renderHint({ dataDir: hintDir, hintSkills: false, hintMode: 'slim' })
  assert.ok(hint.includes('engram_object'), `提示段应含 engram_object：${JSON.stringify(hint)}`)
  const writeLine = hint.split('\n').find((line) => line.includes('写：'))
  assert.ok(writeLine !== undefined, `提示段应有「写：」句：${JSON.stringify(hint)}`)
  assert.ok(writeLine.includes('engram_object'), `「写」句缺 engram_object：${writeLine}`)
  assert.match(writeLine, /多步任务|任务流水/u, `「写」句没说清什么时候用 engram_object：${writeLine}`)
})

check('C3 提示段瘦身档仍受长度预算约束（≤160 字），不会因 engram_object 超长', () => {
  const hintDir = path.join(BASE, 'hint')
  const hint = renderHint({ dataDir: hintDir, hintSkills: false }, 160)
  assert.ok([...hint].length <= 160, `提示段应 ≤160 字，实际 ${[...hint].length}：${JSON.stringify(hint)}`)
  assert.ok(hint.includes('engram_object'), `提示段缺 engram_object：${JSON.stringify(hint)}`)
})

check('C4 engram_record 描述与 engram_object 分工一致：可复用经验 vs 具体任务流水', () => {
  const tool = TOOLS.find((item) => item.name === 'engram_record')
  assert.ok(tool, '缺 engram_record 工具')
  const description = String(tool.description || '')
  assert.ok(description.includes('可复用的工作经验'), `engram_record 描述应说「可复用的工作经验」：${description}`)
  assert.match(description, /任务流水[^。]*engram_object/u, `engram_record 描述应把任务流水指向 engram_object：${description}`)
})

// ---------- D. 对象不进 engram_recall（差分：建对象前后候选集合不变） ----------
const CONTROL_INTENT = '写断言时先看宿主契约'
const RECALL_QUERY = `${CONTROL_INTENT} ${OBJ_MARK}`
let RECALL_BEFORE = null
let RECALL_MARK_ID = ''

function evidenceIds(payload) {
  const ids = []
  for (const candidate of Array.isArray(payload.candidates) ? payload.candidates : []) {
    if (Array.isArray(candidate.evidence)) for (const item of candidate.evidence) ids.push(String(item.id || ''))
  }
  return ids.sort()
}

check('D1 前置：记对照经验，建对象前先跑一次召回（拿到非空候选基线）', () => {
  const recorded = call('engram_record', {
    intent: CONTROL_INTENT,
    action: '读宿主契约再写断言并跑绿',
    outcome: 'success',
    typeName: '验收',
    family: '写断言',
    note: '先跑探针',
  })
  assert.equal(recorded.skipped, undefined, `对照经验被拒记：${JSON.stringify(recorded)}`)
  const before = call('engram_recall', { intent: RECALL_QUERY, detail: true, all: true, limit: 8 })
  assert.ok(Array.isArray(before.candidates), `candidates 应是数组：${JSON.stringify(before)}`)
  assert.ok(before.candidates.length >= 1, `基线召回不应为空（否则差分无意义）：${JSON.stringify(before.candidates)}`)
  RECALL_BEFORE = before
})

check('D2 建同名对象后再召回：候选集合完全不变，候选里没有对象名/note/id', () => {
  assert.ok(RECALL_BEFORE, '前置：基线召回失败')
  const created = call('engram_object', {
    action: 'create',
    object: OBJ_MARK,
    chain: [{ family: '写断言', note: '青蚨步骤不召回' }],
  })
  assert.equal(typeof created.id, 'string', `标记对象创建失败：${JSON.stringify(created)}`)
  RECALL_MARK_ID = created.id
  const after = call('engram_recall', { intent: RECALL_QUERY, detail: true, all: true, limit: 8 })
  assert.deepEqual(evidenceIds(after), evidenceIds(RECALL_BEFORE), `建对象不应改变召回候选集合：${JSON.stringify(evidenceIds(after))} vs ${JSON.stringify(evidenceIds(RECALL_BEFORE))}`)
  assert.equal('objects' in after, false, `engram_recall 回执不应带 objects：${JSON.stringify(Object.keys(after))}`)
  assert.equal('chains' in after, false, `engram_recall 回执不应带 chains：${JSON.stringify(Object.keys(after))}`)
  const recallText = JSON.stringify({ candidates: after.candidates, routes: after.routes, recent: after.recent, note: after.note, warning: after.warning })
  for (const leaked of [OBJ_MARK, '青蚨步骤不召回', RECALL_MARK_ID]) {
    assert.equal(recallText.includes(leaked), false, `召回结果漏出对象内容「${leaked}」：${recallText}`)
  }
  for (const candidate of after.candidates) {
    assert.equal('object' in candidate, false, `候选不应是对象：${JSON.stringify(candidate)}`)
    assert.equal('chains' in candidate, false, `候选不应带对象链：${JSON.stringify(candidate)}`)
    for (const evidence of candidate.evidence || []) assert.match(String(evidence.id || ''), /^ex_/u, `候选证据应是经验行：${JSON.stringify(evidence)}`)
  }
})

check('D3 用对象 id 当 intent 召回：不抛错、不把对象当经验返回', () => {
  assert.notEqual(RECALL_MARK_ID, '', '前置：标记对象没建')
  const out = call('engram_recall', { intent: RECALL_MARK_ID, detail: true })
  assert.ok(out !== null && typeof out === 'object', `召回应回对象：${JSON.stringify(out)}`)
  assert.equal('objects' in out, false, `回执不应带 objects：${JSON.stringify(Object.keys(out))}`)
  assert.equal(JSON.stringify(out.candidates || []).includes(RECALL_MARK_ID), false, '对象 id 不应出现在候选里')
  for (const candidate of out.candidates || []) assert.equal('object' in candidate, false, `候选不应是对象：${JSON.stringify(candidate)}`)
})

check('D4 按对象步的族名召回：只回经验行，不回同族对象', () => {
  const out = call('engram_recall', { family: '写断言', detail: true, limit: 8 })
  assert.ok(Array.isArray(out.candidates), `candidates 应是数组：${JSON.stringify(out)}`)
  assert.equal(JSON.stringify(out.candidates).includes(OBJ_MARK), false, `按族召回漏出了对象「${OBJ_MARK}」`)
  for (const candidate of out.candidates) {
    assert.equal('chains' in candidate, false, `按族召回不应带对象链：${JSON.stringify(candidate)}`)
    for (const evidence of candidate.evidence || []) assert.match(String(evidence.id || ''), /^ex_/u, `按族召回的证据应是经验：${JSON.stringify(evidence)}`)
  }
})

// ---------- E. list query 边界：空/空白、无关词、超长、trim、score 过滤 ----------
check('E1 query 空串/纯空白（空格/制表/换行/NBSP）= 全量，不抛错', () => {
  const all = call('engram_object', { action: 'list' })
  const expectedIds = new Set(all.objects.map((item) => item.id))
  for (const query of ['', '   ', '\n\t ', ' \u00a0 ']) {
    const out = call('engram_object', { action: 'list', query })
    assert.equal(out.count, all.count, `query=${JSON.stringify(query)} 应全量 ${all.count}，实际 ${out.count}`)
    assert.equal(out.objects.length, all.count, `query=${JSON.stringify(query)} 的 objects 应全量`)
    assert.deepEqual(new Set(out.objects.map((item) => item.id)), expectedIds, `query=${JSON.stringify(query)} 返回的 id 集合应与全量一致`)
  }
})

check('E2 完全无关词：返回空、不抛错、total 仍是全量对象数', () => {
  const all = call('engram_object', { action: 'list' })
  const out = call('engram_object', { action: 'list', query: '龘靐齉爩' })
  assert.equal(out.count, 0, `无关词应 0 命中，实际：${JSON.stringify(out.objects.map((item) => item.object))}`)
  assert.deepEqual(out.objects, [], '无关词不应硬凑结果')
  assert.equal(out.total, all.count, `total 应是全量 ${all.count}，实际 ${out.total}`)
  assert.equal(out.query, '龘靐齉爩', `回执应回显 query`)
})

check('E3 超长无关 query（5000 字）不崩：回执截到 200 码点、0 命中', () => {
  const all = call('engram_object', { action: 'list' })
  const longQuery = '龘'.repeat(5000)
  const out = call('engram_object', { action: 'list', query: longQuery })
  assert.equal(out.count, 0, `超长无关 query 应 0 命中：${JSON.stringify(out.objects.map((item) => item.object))}`)
  assert.equal(out.total, all.count, `total 应是全量 ${all.count}，实际 ${out.total}`)
  assert.ok([...out.query].length <= 200, `回执 query 应截到 200 码点，实际 ${[...out.query].length}`)
  assert.deepEqual(out.objects, [], '超长无关 query 不应硬凑结果')
})

check('E4 query 首尾空白先 trim：回执 query 去空白且主对象排第一', () => {
  const out = call('engram_object', { action: 'list', query: '  绛霄  ' })
  assert.equal(out.query, '绛霄', `回执 query 应去空白：${JSON.stringify(out.query)}`)
  assert.ok(out.objects.length >= 1, `裁剪后仍应命中：${JSON.stringify(out)}`)
  assert.equal(out.objects[0].object, OBJ_MAIN, `主对象应排第一：${JSON.stringify(out.objects.map((item) => item.object))}`)
})

check('E5 只回 score>0 的命中：不硬凑、不重复、按分数降序', () => {
  const out = call('engram_object', { action: 'list', query: '跑测试' })
  assert.ok(out.objects.length >= 1, `「跑测试」应至少命中 1 个：${JSON.stringify(out)}`)
  const ids = new Set()
  for (const item of out.objects) {
    assert.ok(Number(item.score) > 0, `命中项 score 应 >0：${JSON.stringify(item)}`)
    assert.equal(ids.has(item.id), false, `命中项不应重复：${item.id}`)
    ids.add(item.id)
  }
  for (let index = 1; index < out.objects.length; index += 1) {
    assert.ok(Number(out.objects[index - 1].score) >= Number(out.objects[index].score), `应按 score 降序：${JSON.stringify(out.objects.map((item) => item.score))}`)
  }
})

// ---------- 收尾 ----------
try { fs.rmSync(BASE, { recursive: true, force: true }) } catch { /* 清理失败不影响结果 */ }

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)
