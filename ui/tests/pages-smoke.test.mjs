/**
 * 八个页面冒烟：用桩递归执行每个页面组件（含空数据），任何渲染异常都算失败。
 * 这次崩溃的回归点：经验页 list.data 为 null 时 rows.length 抛错。
 * Run: node tests/pages-smoke.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

import { createMockSource } from '../mock.js'
import { buildState } from '../shell.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const source = fs.readFileSync(path.join(root, '..', 'client.js'), 'utf8')
const TABS = ['overview', 'graph', 'experiences', 'families', 'tags', 'recall', 'record', 'skills', 'objects', 'cold', 'usage', 'settings']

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

function buildTree(tab) {
  let config = null
  let firstRender = true
  let firstCalls = 0
  const React = {
    createElement(type, props, ...children) { const merged = props || {}; if (children.length === 1) merged.children = children[0]; else if (children.length > 1) merged.children = children; return { type, props: merged, children } },
    useState(initial) {
      if (firstRender && firstCalls < 3) {
        const preset = firstCalls === 0 ? tab : firstCalls === 1 ? null : ''
        firstCalls += 1
        return [preset, () => {}]
      }
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useEffect() {},
    useCallback(fn) { return fn },
    useMemo(fn) { return fn() },
    useRef(value) { return { current: value } },
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { config = value } } },
    require(name) {
      if (name === 'react') return React
      if (name === '@deepseek-ai/dsh-client-ui-primitives') return { IconChecklistOutlineRegular: () => ({}) }
      throw new Error(`unexpected require ${name}`)
    },
    console,
    fetch: async () => ({ status: 500, json: async () => ({ ok: false, error: { message: 'offline' } }) }),
  }
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  const registrations = []
  config.factory(sandbox.require).apply({
    slots: { inject(name, fn) { fn(); return () => {} }, register(registration, component) { registrations.push({ registration, component }) } },
    layout: { selectPanel() {} },
    effect() {},
  })
  const Console = registrations.find((entry) => entry.registration.name === 'main').component
  firstRender = true
  const tree = Console()
  firstRender = false
  return tree
}

function walk(node, visit) {
  if (node === null || typeof node !== 'object') return
  if (Array.isArray(node)) { node.forEach((child) => walk(child, visit)); return }
  if (typeof node.type === 'function') {
    if (node.type.name === 'Console') return
    visit(node)
    const output = node.type(node.props)
    if (output !== undefined && output !== null) walk(output, visit)
    return
  }
  for (const child of node.children || []) walk(child, visit)
}

check('八个页面（空数据）渲染不抛错', () => {
  for (const tab of TABS) {
    const tree = buildTree(tab)
    walk(tree, () => {})
  }
})

check('记忆图谱页：只渲染一个 GAM 关系图，不再有旧图层入口', () => {
  const tree = buildTree('graph')
  let graphCount = 0
  let graphProps = null
  let sawMemory = false
  walk(tree, (element) => {
    if (element.type.name === 'Graph') { graphCount += 1; graphProps = element.props || {} }
    if (element.type.name === 'MemoryGraph') sawMemory = true
  })
  assert.ok(graphProps !== null, '没有渲染关系图')
  assert.equal(graphCount, 1, '记忆图谱页应只有一个关系图')
  assert.equal(sawMemory, false, '默认应渲染关系图，不应进清单视图')
  assert.equal(graphProps.layer, undefined, '关系图不应再接收图层参数')
  assert.equal(graphProps.onLayer, undefined, '关系图不应再接收图层切换回调')
})

check('经验页：list.data=null 不再读 rows.length', () => {
  const tree = buildTree('experiences')
  let rendered = false
  walk(tree, (element) => {
    if (element.type.name === 'Experiences') rendered = true
  })
  assert.ok(rendered, '应渲染到 Experiences 页面')
})

/** 找到概览页组件函数（walk 会在调用前 visit，拿到的就是它）。 */
function overviewOf(tab) {
  const tree = buildTree(tab)
  let component = null
  walk(tree, (element) => {
    if (element.type.name === 'Overview') component = element.type
  })
  return component
}

check('概览页：三块工作台（待我处理 / 库况 / 快捷动作），不再摆内核细节', () => {
  const Overview = overviewOf('overview')
  assert.equal(typeof Overview, 'function', '应能定位到 Overview 组件')
  const state = buildState(createMockSource())
  assert.ok(state.storage !== null && typeof state.storage === 'object', 'mock 应带 storage')
  assert.equal(state.cold.total, 2, 'mock 应造 2 条冷档')
  const text = JSON.stringify(Overview({ state, onGo: () => {}, onOpen: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  for (const label of ['待我处理', '库况', '快捷动作', '可见经验', '固化技能', '记录经验', '检索召回']) {
    assert.ok(text.includes(label), `缺少「${label}」`)
  }
})

check('概览页首屏不出现存储结构的内核词（0.44 验收）', () => {
  // 0.44 D6：存储结构整卡搬到 设置 → 维护。首页出现 manifest / family-flat / schema
  // 就说明这次搬迁被回退了。
  const Overview = overviewOf('overview')
  const state = buildState(createMockSource())
  const text = JSON.stringify(Overview({ state, onGo: () => {}, onOpen: () => {} }), (key, value) => (typeof value === 'function' ? '[fn]' : value))
  for (const banned of ['存储结构', 'manifest', 'family-flat', 'schema 2', 'eng-storage-grid']) {
    assert.equal(text.includes(banned), false, `概览不该再出现「${banned}」`)
  }
  // 冷档折叠块也去掉了：冷档本身是经验页的一个视图，不该在首页再讲一遍。
  assert.equal(text.includes('安全阀未触发'), false, '概览不该再有冷档折叠块')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
