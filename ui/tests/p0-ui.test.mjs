/**
 * P0（0.21.1）UI 更新回归：自动记录可读 + stepRewards + 来源/判定筛选。
 *
 * 盯四件事：
 *  1. 详情面板能看到来源、产物、会话、分步回报、G 来源（T4）；
 *  2. 记录页有分步回报输入（R4）；
 *  3. rowOf / listOf 的来源与判定筛选（T6 的 data-source 侧）；
 *  4. 自动记录真的把 origin 透传进 store 之前的参数链（B1 静默失效过）。
 *
 * Run: node ui/tests/p0-ui.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { listOf, rowOf } from '../data-source.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')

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

const React = {
  createElement(type, props, ...children) {
    // 与真实 React 一致：children 也挂在 props.children 上，组件里读 props.children 才拿得到。
    return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children }, children }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(value) { return { current: value } },
}
const primitives = { IconChecklistOutlineRegular: (props) => ({ type: 'primitives-icon', props }) }

/** 递归把函数组件展开成静态树，才能按文本断言（序列化不会自己调用组件）。 */
function deepRender(node, depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => deepRender(child, depth + 1))
  if (depth > 30) return '[deep]'
  if (typeof node.type === 'function') return deepRender(node.type(node.props || {}), depth + 1)
  return { ...node, children: Array.isArray(node.children) ? node.children.map((child) => deepRender(child, depth + 1)) : node.children }
}

/** 载入 client.js，拿到暴露给测试的页面/组件。 */
function loadClient() {
  const source = fs.readFileSync(path.join(root, '..', 'client.js'), 'utf8')
  let moduleConfig = null
  const sandbox = {
    window: {
      __ModuleLoader__: { load(config) { moduleConfig = config } },
      addEventListener() {},
      removeEventListener() {},
    },
    document: { baseURI: 'http://127.0.0.1:1/' },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data: {} }) }),
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
  }
  vm.createContext(sandbox)
  new vm.Script(source, { filename: 'client.js' }).runInContext(sandbox)
  assert.ok(moduleConfig !== null, 'loader 未被调用')
  const module = moduleConfig.factory((name) => {
    if (name === 'react') return React
    if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
    throw new Error(`unexpected require: ${name}`)
  })
  return { module, source }
}

const { module, source: clientSource } = loadClient()
const serialize = (tree) => JSON.stringify(tree, (key, value) => (typeof value === 'function' ? '[fn]' : value))

/** 一条自动记录的经验（origin=auto + 过程字段齐全）。 */
function autoExperience(overrides = {}) {
  return {
    id: 'e-auto-1',
    intent: '给忆痕加 UI 更新',
    action: '改 client.js',
    outcome: 'success',
    G: 0.5,
    GOutcome: 0.5,
    GSource: 'outcome',
    origin: 'auto',
    verdict: 'pending',
    note: '[auto] 3 次交付动作；过程：改 client.js → 跑测试；产物：dsh-Engram-dev/client.js',
    kind: 'task',
    step_rewards: [0.8, 0.5, -0.2],
    artifacts: ['dsh-Engram-dev/client.js'],
    sessionId: 'abcdef123456',
    turn: 7,
    cwd: 'C:/work',
    // 0.38：动作由族承担；详情顶部摘要用「族 + 标签」，不再有分类面。
    family: '跑校验',
    context: ['DSH插件', 'UI更新'],
    ts: '2026-11-17T01:00:00.000Z',
    lastSeenAt: '2026-11-17T01:00:00.000Z',
    ...overrides,
  }
}

check('详情面板：来源=自动、产物路径、会话/轮次、分步回报（最弱步）、G 来源', () => {
  const row = rowOf(autoExperience())
  assert.equal(row.origin, 'auto', 'rowOf 丢 origin')
  assert.deepEqual(row.stepRewards, [0.8, 0.5, -0.2], 'rowOf 没带 stepRewards')
  assert.deepEqual(row.artifacts, ['dsh-Engram-dev/client.js'])
  const tree = module.DetailPane({
    selected: row.id,
    detail: { data: { row, history: [], feedbackLog: [] } },
    send() {},
    onClose() {},
    busy: false,
    types: [],
    labelOptions: [],
  })
  const text = serialize(deepRender(tree))
  assert.ok(text.includes('自动'), '详情没显示「自动」来源徽标')
  assert.ok(text.includes('产物'), '详情没有「产物」行')
  assert.ok(text.includes('dsh-Engram-dev/client.js'), '详情没有产物路径')
  assert.ok(text.includes('复制会话'), '详情没有复制会话入口')
  assert.ok(text.includes('第 7 轮'), '详情没显示回链轮次')
  assert.ok(text.includes('分步回报'), '详情没有分步回报行')
  assert.ok(text.includes('eng-step-weak'), '最弱一步没被标出来')
  assert.ok(text.includes('由结果判定'), '详情没有 G 来源')
  // 2026-11-17 反馈：详情里翻不到当前经验的标签和分类；顶部摘要必须紧跟标题。
  const titleAt = text.indexOf('eng-detail-title')
  // 0.38：分类面已退休，改由「族 + 标签」表达；用 children 精确匹配，避免命中 typeName 里的「未分类」子串。
  const familyAt = text.indexOf('"children":"族"')
  const tagAt = text.indexOf('"children":"标签"')
  assert.ok(titleAt >= 0, '详情标题没渲染')
  assert.ok(familyAt > titleAt && familyAt - titleAt < 900, '族没放在详情标题下方')
  assert.ok(text.includes('跑校验'), '族值没显示')
  assert.ok(tagAt > titleAt && tagAt - titleAt < 1200, '标签没放在详情标题下方')
  assert.ok(text.includes('DSH插件'), '标签值没显示')
  assert.ok(text.includes('UI更新'), '标签值没显示')
})

check('详情面板：手动记录不挂「自动」，也不显示空产物行', () => {
  const row = rowOf(autoExperience({ id: 'e-manual-1', origin: 'manual', note: '手记', artifacts: [], sessionId: '', turn: undefined, step_rewards: [] }))
  const tree = module.DetailPane({ selected: row.id, detail: { data: { row, history: [], feedbackLog: [] } }, send() {}, onClose() {}, busy: false, types: [], labelOptions: [] })
  const text = serialize(deepRender(tree))
  assert.ok(text.includes('手动'), '手动记录没显示「手动」')
  assert.equal(text.includes('自动'), false, '手动记录被误标为自动')
  assert.equal(text.includes('"产物"'), false, '空产物还渲染了「产物」行')
  assert.equal(text.includes('分步回报'), false, '空 stepRewards 还渲染了分步回报')
})

check('记录页有分步回报输入（字段名与内核参数一致：stepRewards）', () => {
  const text = serialize(module.Record({}))
  assert.ok(text.includes('分步回报（逗号分隔）'), '记录页没有分步回报输入')
  assert.ok(text.includes('stepRewards'), '字段没绑定到 stepRewards')
  assert.ok(text.includes('最弱一步'), '缺少「整条 G 取最弱一步」的说明')
})

check('rowOf：stepRewards 清洗、artifacts 截 5、turn 归一', () => {
  const row = rowOf(autoExperience({
    step_rewards: [0.5, 'x', NaN, 2],
    artifacts: ['a', 'b', 'c', 'd', 'e', 'f'],
    turn: '9',
  }))
  assert.deepEqual(row.stepRewards, [0.5, 2])
  assert.deepEqual(row.artifacts, ['a', 'b', 'c', 'd', 'e'])
  assert.equal(row.turn, 9)
  const missing = rowOf({ id: 'x', intent: '', action: '', outcome: 'unknown' })
  assert.deepEqual(missing.stepRewards, [])
  assert.deepEqual(missing.artifacts, [])
  assert.equal(missing.sessionId, '')
  assert.equal(missing.turn, null)
  assert.equal(missing.cwd, '')
})

check('listOf：source=auto/manual 与 verdict=pending 筛选生效，total 跟着筛选', () => {
  const store = {
    experiences: [
      autoExperience(),
      autoExperience({ id: 'e-manual-1', origin: 'manual', note: '手记', verdict: 'decided', outcome: 'success' }),
      autoExperience({ id: 'e-external-1', origin: 'external', note: '', verdict: 'decided' }),
    ],
  }
  const params = (obj) => new URLSearchParams(obj)
  const all = listOf(store, params({}))
  assert.equal(all.total, 3)
  const auto = listOf(store, params({ source: 'auto' }))
  assert.equal(auto.total, 1)
  assert.equal(auto.rows[0].id, 'e-auto-1')
  const manual = listOf(store, params({ source: 'manual' }))
  assert.equal(manual.total, 2, 'manual 应包含 external（非 auto）')
  const pending = listOf(store, params({ verdict: 'pending' }))
  assert.equal(pending.total, 1)
  assert.equal(pending.rows[0].id, 'e-auto-1')
  const combined = listOf(store, params({ source: 'manual', verdict: 'decided' }))
  assert.equal(combined.total, 2)
})

check('B1 透传：tools.js 的 upsertInput 带 origin，auto-record 传 origin=auto', () => {
  const tools = fs.readFileSync(path.join(root, '..', 'kernel', 'tools.js'), 'utf8')
  assert.ok(tools.includes('origin: args.origin'), 'exp_record 没把 origin 透传给 store（B1 会静默失效）')
  const auto = fs.readFileSync(path.join(root, '..', 'kernel', 'auto-record.js'), 'utf8')
  assert.ok(auto.includes("origin: 'auto'"), 'auto-record 没标来源')
})

check('经验页：工具栏有「全部来源 / 全部判定」筛选（源码级，页面依赖请求）', () => {
  for (const label of ['全部来源', '自动记录', '全部判定', '待判定']) {
    assert.ok(clientSource.includes(label), `经验页缺少筛选项：${label}`)
  }
  assert.ok(clientSource.includes("params.set('source', source)"), '来源筛选没进请求参数')
  assert.ok(clientSource.includes("params.set('verdict', verdict)"), '判定筛选没进请求参数')
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exitCode = 1
