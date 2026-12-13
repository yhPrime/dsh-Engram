/**
 * P0 UI 更新回归（GAM 口径）：rowOf/listOf 的数据面与 origin 透传。
 *
 * 盯三件事：
 *  1. rowOf / listOf 的来源筛选与字段清洗（T6 的 data-source 侧）；
 *  2. 自动沉淀真的把 origin 透传进 store 之前的参数链（B1 静默失效过）；
 *  3. 人工记录入口已拆除（0.21.1 的记录页与详情面板随 GAM 口径退场）。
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

check('rowOf：自动沉淀记忆的 origin/stepRewards/artifacts 字段齐全', () => {
  const row = rowOf(autoExperience())
  assert.equal(row.origin, 'auto', 'rowOf 丢 origin')
  assert.deepEqual(row.stepRewards, [0.8, 0.5, -0.2], 'rowOf 没带 stepRewards')
  assert.deepEqual(row.artifacts, ['dsh-Engram-dev/client.js'])
})

check('rowOf：手动来源清洗后不渲染空产物/空分步（字段级）', () => {
  const row = rowOf(autoExperience({ id: 'e-manual-1', origin: 'manual', note: '手记', artifacts: [], sessionId: '', turn: undefined, step_rewards: [] }))
  assert.deepEqual(row.artifacts, [], '空产物应清成空数组')
  assert.deepEqual(row.stepRewards, [], '空 stepRewards 应清成空数组')
  assert.equal(row.sessionId, '', '空 sessionId 应清成空串')
  assert.equal(row.turn, null, '缺轮次应归一为 null')
})

check('人工记录入口已拆除：没有 Record 页、没有 /experiences 写请求', () => {
  assert.equal(typeof module.Record, 'undefined', 'Record 组件应已删除')
  assert.equal(clientSource.includes("request('/experiences', { method: 'POST'"), false, 'UI 不该再有 /experiences 写请求')
  assert.ok(clientSource.includes('记忆由会话自动沉淀'), '应保留自动沉淀口径说明')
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

check('listOf：source=auto/manual 筛选生效，total 跟着筛选', () => {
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
  const pending = null


  const combined = listOf(store, params({ source: 'manual' }))
  assert.equal(combined.total, 2)
})

check('B1 透传：tools.js 的 upsertInput 带 origin，auto-record 传 origin=auto', () => {
  const tools = fs.readFileSync(path.join(root, '..', 'kernel', 'tools.js'), 'utf8')
  assert.ok(tools.includes('origin: args.origin'), 'engram_record 没把 origin 透传给 store（B1 会静默失效）')
  const auto = fs.readFileSync(path.join(root, '..', 'kernel', 'auto-record.js'), 'utf8')
  assert.ok(auto.includes("origin: 'auto'"), 'auto-record 没标来源')
})

check('经验页：只读层级预览，不带来源筛选与反馈按钮', () => {
  assert.equal(clientSource.includes('全部来源'), false, '来源筛选应已移除')
  assert.ok(!clientSource.includes("'verdict'"), '判定筛选应已移除')
  assert.ok(clientSource.includes('只读'), '层级预览应标只读')
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exitCode = 1
