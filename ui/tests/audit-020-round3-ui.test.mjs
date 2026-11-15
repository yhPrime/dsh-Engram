/**
 * 0.20.0 第三轮独立复验 · UI 复核按钮按生命周期显示
 *
 * 第二轮修复（48b1e81）让经验详情/技能详情的复核按钮按 lifecycle 显示；
 * 用 vm 载入 client.js，真渲染 DetailPane 检查按钮组合。
 * Run: node ui/tests/audit-020-round3-ui.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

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
    return { type, props: props || {}, children }
  },
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect() {},
  useCallback(fn) {
    return fn
  },
  useMemo(fn) {
    return fn()
  },
  useRef(value) {
    return { current: value }
  },
}

function loadClient() {
  const source = fs.readFileSync(path.join(root, '..', 'client.js'), 'utf8')
  let moduleConfig = null
  const sandbox = {
    window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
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
  assert.ok(moduleConfig !== null)
  return moduleConfig.factory((name) => {
    if (name === 'react') return React
    if (name === '@deepseek-ai/dsh-client-ui-primitives') return { IconChecklistOutlineRegular: (props) => ({ type: 'icon', props }) }
    throw new Error(`unexpected require: ${name}`)
  })
}

const module = loadClient()
const pane = module.DetailPane
assert.equal(typeof pane, 'function')

const rowOfState = (state) => ({
  id: 'ex_ui_1',
  intent: '意图',
  action: '做法',
  outcome: 'success',
  G: 0.8,
  typeName: '开发',
  context: ['代码'],
  verdict: 'decided',
  lifecycle: { state, supersededBy: '', retiredAt: '', retiredReason: '', deletedAt: '' },
})

function render(state) {
  const element = pane({
    selected: 'ex_ui_1',
    detail: { data: { row: rowOfState(state), history: [], feedbackLog: [] }, error: '' },
    send: () => {},
    onClose: () => {},
    types: [],
    onAssign: async () => {},
    labelOptions: [],
    onAddLabels: async () => {},
    onAutoAssign: async () => {},
    onReview: () => {},
  })
  return JSON.stringify(element, (key, value) => (typeof value === 'function' ? '[fn]' : value))
}

function buttons(state) {
  const text = render(state)
  return {
    verify: text.includes('确认仍有效'),
    stale: text.includes('标待复核'),
    retire: text.includes('退休'),
    revive: text.includes('恢复'),
  }
}

check('守卫：active 只给 verify/stale/retire，不给 revive', () => {
  assert.deepEqual(buttons('active'), { verify: true, stale: true, retire: true, revive: false })
})

check('守卫：stale（含 reviewAfter 到期）给 verify/retire/revive，不给 stale', () => {
  assert.deepEqual(buttons('stale'), { verify: true, stale: false, retire: true, revive: true })
})

check('守卫：retired 只给 revive（verify/stale/retire 都隐藏）', () => {
  assert.deepEqual(buttons('retired'), { verify: false, stale: false, retire: false, revive: true })
})

check('守卫：superseded / deleted 不给任何复核按钮', () => {
  assert.deepEqual(buttons('superseded'), { verify: false, stale: false, retire: false, revive: false })
  assert.deepEqual(buttons('deleted'), { verify: false, stale: false, retire: false, revive: false })
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
