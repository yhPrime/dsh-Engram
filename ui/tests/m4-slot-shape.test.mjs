/**
 * M4 官方 composer.dock 真实槽形状回归（Node VM + 忠实最小 hooks 渲染器，不是桌面/浏览器 E2E）。
 * 背景：官方 renderer 直接把 slot props 交给注册组件（不提供 children），且 useInput 是
 * SnapshotSelectorHook<InputState>（官方 InputBar 以 useInput(s => s) 使用）。本测试从真实
 * 构建产物 client.js 载入导出，经 ComposerAssistBoundary 实际入口渲染，严格 hook 会在
 * selector 不是函数时抛 TypeError；不存在 children 包装可掩盖空渲染。
 * 本机没有 React/react-dom 依赖，故不声称是真实 React 渲染或真实 GUI。
 * Run: node ui/tests/m4-slot-shape.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('  ok   ' + name) }
  catch (error) { failed += 1; console.log('  FAIL ' + name + '\n       ' + (error && error.stack || error)) }
}
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const source93 = fs.readFileSync(path.join(root, 'client', '93-composer-assist.js'), 'utf8')
const source95 = fs.readFileSync(path.join(root, 'client', '95-entry.js'), 'utf8')
const built = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

// 最小 hooks 调度：同一挂载实例按 hook 调用顺序持久化 state/ref/effect。
const hooks = { states: [], refs: [], effects: [], pending: [], si: 0, ri: 0, ei: 0 }
function resetHooks() { hooks.states = []; hooks.refs = []; hooks.effects = []; hooks.pending = []; hooks.si = 0; hooks.ri = 0; hooks.ei = 0 }
const React = {
  createElement(type, props, ...children) {
    return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children }, children }
  },
  Component: class {
    constructor(props) { this.props = props; this.state = {} }
    setState(next) { this.state = Object.assign({}, this.state, typeof next === 'function' ? next(this.state, this.props) : next) }
  },
  useState(initial) {
    const i = hooks.si++
    if (!(i in hooks.states)) hooks.states[i] = typeof initial === 'function' ? initial() : initial
    return [hooks.states[i], (next) => { hooks.states[i] = typeof next === 'function' ? next(hooks.states[i]) : next }]
  },
  useRef(initial) {
    const i = hooks.ri++
    if (!(i in hooks.refs)) hooks.refs[i] = { current: initial }
    return hooks.refs[i]
  },
  useEffect(fn, deps) {
    const i = hooks.ei++; const prev = hooks.effects[i]
    const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]))
    if (changed) hooks.pending.push({ i, fn, deps })
  },
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
}
const networkCalls = []
let moduleConfig = null
const sandbox = {
  window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
  document: { baseURI: 'http://127.0.0.1:1/', hidden: false, getElementById() { return null }, createElement() { return {} }, head: { appendChild() {} } },
  fetch: async (...args) => { networkCalls.push(args); throw new Error('本回归不应有网络请求') },
  navigator: {}, URL, URLSearchParams, AbortController, console, setTimeout, clearTimeout,
}
vm.createContext(sandbox)
new vm.Script(built, { filename: 'client.js' }).runInContext(sandbox)
const mod = moduleConfig.factory((name) => { if (name === 'react') return React; if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return {}; throw new Error('unexpected require: ' + name) })
const Boundary = mod.ComposerAssistBoundary
assert.equal(typeof Boundary, 'function')
assert.equal(typeof Boundary.prototype.render, 'function')
assert.equal(Boundary.prototype instanceof React.Component, true, '真实类组件形状')

function materialize(node, depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => materialize(child, depth + 1))
  if (depth > 40) return '[deep]'
  if (typeof node.type === 'function') return materialize(node.type(node.props || {}), depth + 1)
  const out = { ...node }
  if (Array.isArray(node.children)) out.children = node.children.map((child) => materialize(child, depth + 1))
  if (node.props && node.props.children !== undefined) out.props = { ...node.props, children: materialize(node.props.children, depth + 1) }
  return out
}
function findButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findButtons(child, out); return out }
  if (node.type === 'button') out.push(node)
  if (Array.isArray(node.children)) findButtons(node.children, out)
  return out
}
const textOf = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node && node.children !== undefined ? textOf(node.children) : ''
const serialize = (tree) => JSON.stringify(tree, (key, value) => typeof value === 'function' ? '[fn]' : value)
function button(tree, label) { return findButtons(tree).find((b) => textOf(b).trim() === label) }

// 官方槽形状：注册组件直接收到 props，没有 children；useInput 是 SnapshotSelectorHook。
// 此严格替身忠实复现 useSelector：selector 必须为函数并应以完整 store state 调用。
function mountSlot(initialProps, initialStore) {
  resetHooks()
  let store = initialStore
  const selectors = []
  const selected = []
  function strictUseInput(selector) {
    if (typeof selector !== 'function') throw new TypeError('selector is not a function')
    selectors.push(selector)
    const value = selector(store)
    selected.push(value)
    return value
  }
  // 注意：故意不把任何 children 放进 props；旧实现 return this.props.children 在此得到 undefined。
  const props = { ...initialProps, useInput: strictUseInput }
  assert.equal(Object.prototype.hasOwnProperty.call(props, 'children'), false)
  const instance = new Boundary(props)
  instance.props = props // 模拟 React 创建类实例
  let tree
  function render() {
    hooks.si = 0; hooks.ri = 0; hooks.ei = 0; hooks.pending = []
    const child = instance.render()
    if (child === undefined || child === null) { tree = child; return tree }
    tree = materialize(child)
    // 提交阶段执行本轮 useEffect；后续 deps 不变不会重新执行。
    for (const item of hooks.pending) {
      const prev = hooks.effects[item.i]
      if (prev && typeof prev.cleanup === 'function') prev.cleanup()
      hooks.effects[item.i] = { deps: item.deps, cleanup: item.fn() }
    }
    return tree
  }
  return {
    render, tree: () => tree, selectors, selected, strictUseInput,
    setStore(next) { store = next },
    unmount() { for (const effect of hooks.effects) if (effect && typeof effect.cleanup === 'function') effect.cleanup() },
  }
}
const draftStore = { draft: '请检查这条草稿：先给结论。', draftRev: 7, phase: 'plain', attachmentIds: [], occurrences: [] }
// 纯验证严格替身会拒绝真实缺陷，防止回归测试自身退化为无参 mock。
assert.throws(() => { const slot = mountSlot({ sessionId: 'shape-selftest' }, draftStore); slot.strictUseInput() }, /selector is not a function/)

await check('真实注册源：dock 使用 ComposerAssistBoundary（非直接 ComposerAssist），并具名 engram-composer-assist/order 80', () => {
  const match = source95.match(/ctx\.slots\.register\(\{\s*name: 'conversation\.composer\.dock',\s*id: 'engram-composer-assist',\s*order: 80,\s*\},\s*(\w+)\)/)
  assert.ok(match, '应找到官方 dock 的 register 调用')
  assert.equal(match[1], 'ComposerAssistBoundary')
  assert.ok(source95.includes("ctx.slots.inject('conversation.composer.dock'"), '经官方 inject 时机注册')
})

await check('无 children 的槽首帧：Boundary.render→ComposerAssist，传模块级稳定 selector，渲染三入口而非 fallback/undefined', () => {
  networkCalls.length = 0
  const inputActions = { setDraft() { throw new Error('仅渲染不应写回草稿') } }
  const slot = mountSlot({ sessionId: 'shape-session-1', inputActions }, draftStore)
  const tree = slot.render()
  assert.ok(tree !== undefined && tree !== null, '注册组件无 children 时必须自行渲染 ComposerAssist')
  const rendered = serialize(tree)
  assert.ok(textOf(tree).includes('AI 优化提示词'), '应有 AI 优化提示词入口')
  assert.ok(rendered.includes('永久记住（规则）'), '应有规则审查入口')
  assert.ok(rendered.includes('保护记忆（普通）'), '应有普通/保护记忆入口')
  assert.equal(rendered.includes('忆痕记忆助手暂时不可用'), false, '正常槽形状不得落入错误边界 fallback')
  assert.equal(slot.selectors.length, 1, 'useInput 必须以一个 selector 被调用')
  assert.equal(typeof slot.selectors[0], 'function')
  assert.equal(slot.selected[0], draftStore, '身份 selector 返回当前 InputState 快照，不重包装')
  const ruleBtn = button(tree, '永久记住（规则）')
  assert.ok(ruleBtn); assert.equal(ruleBtn.props.disabled, false, '非空 plain 草稿的规则入口应可用')
  assert.equal(slot.tree().props.className.includes('eng-composer-assist'), true)
  assert.equal(networkCalls.length, 0, '首帧仅渲染，不自动请求/写回/发送')
  slot.unmount()
})

await check('外部 store 更新后重渲染：selector 引用保持稳定，读取新草稿后才改变可用状态', () => {
  const slot = mountSlot({ sessionId: 'shape-session-2', inputActions: { setDraft() {} } }, draftStore)
  let tree = slot.render()
  assert.equal(button(tree, '永久记住（规则）').props.disabled, false)
  assert.equal(button(tree, 'AI 优化提示词').props.disabled, false)
  const secondStore = { draft: '   ', draftRev: 8, phase: 'plain', attachmentIds: [], occurrences: [] }
  slot.setStore(secondStore)
  tree = slot.render()
  assert.equal(slot.selectors.length, 2, '第二次渲染应再次通过 useInput(selector) 订阅')
  assert.equal(Object.is(slot.selectors[0], slot.selectors[1]), true, '每次渲染必须传同一个稳定 selector（hooks 规则）')
  assert.equal(slot.selected[1], secondStore, '重新渲染使用最新 store 快照')
  assert.equal(button(tree, '永久记住（规则）').props.disabled, true, '最新 store 为空草稿，规则入口应禁用')
  assert.equal(button(tree, 'AI 优化提示词').props.disabled, true)
  assert.equal(networkCalls.length, 0)
  slot.unmount()
})

await check('缺 useInput 的兼容回退：Boundary 无 children、旧宿主/测试未给 hook 时仍渲染空态，不抛错', () => {
  resetHooks()
  const instance = new Boundary({ sessionId: 'shape-fallback' })
  instance.props = { sessionId: 'shape-fallback' }
  assert.equal(Object.prototype.hasOwnProperty.call(instance.props, 'children'), false)
  const child = instance.render()
  assert.ok(child, '兼容回退仍须产生 ComposerAssist')
  hooks.si = 0; hooks.ri = 0; hooks.ei = 0; hooks.pending = []
  const tree = materialize(child)
  assert.ok(button(tree, 'AI 优化提示词').props.disabled, '空回退态优化按钮禁用')
  assert.equal(button(tree, 'AI 优化提示词').props.title, '先写点内容', '禁用原因应可读')
  for (const item of hooks.pending) { hooks.effects[item.i] = { deps: item.deps, cleanup: item.fn() } }
  for (const effect of hooks.effects) if (effect && typeof effect.cleanup === 'function') effect.cleanup()
})

await check('错误边界隔离：failed 状态只见固定降级文案；componentDidCatch 不打印/不上报草稿、堆栈或错误', async () => {
  const slot = mountSlot({ sessionId: 'shape-error', draft: '绝不应泄漏的草稿-SHAPE-SECRET' }, draftStore)
  const instance = new Boundary(slot.tree() ? { sessionId: 'shape-error' } : {})
  instance.state = { failed: true }
  const fallbackTree = materialize(instance.render())
  const text = textOf(fallbackTree)
  assert.ok(text.includes('忆痕记忆助手暂时不可用'))
  assert.equal(text.includes('SHAPE-SECRET'), false)
  const originalError = console.error; const originalLog = console.log; const originalWarn = console.warn
  const logged = []
  try {
    console.error = (...args) => logged.push(args); console.log = (...args) => logged.push(args); console.warn = (...args) => logged.push(args)
    networkCalls.length = 0
    const calls = instance.componentDidCatch(new Error('SENSITIVE-STACK-SHAPE-SECRET'), { componentStack: 'SENSITIVE-COMPONENT-STACK' })
    assert.equal(calls, undefined)
    assert.deepEqual(logged, [], 'componentDidCatch 不得 console.* 记录')
    assert.deepEqual(networkCalls, [], 'componentDidCatch 不得向 /health 或任何 endpoint 上报诊断')
  } finally { console.error = originalError; console.log = originalLog; console.warn = originalWarn }
  const boundarySource = source93.slice(source93.indexOf('class ComposerAssistBoundary'))
  assert.equal(boundarySource.includes('reportProbe'), false, '生产边界不得保留诊断探针')
  assert.equal(boundarySource.includes('composer-error'), false)
  assert.equal(boundarySource.includes('console.'), false)
})

console.log('\nM4 slot shape regression: ' + passed + ' passed, ' + failed + ' failed')
process.exit(failed ? 1 : 0)
