/**
 * 并置在 dsh-engram 客户端里的 @michengai/dsh-skills-manager v1.5.19 UI 适配回归。
 * 用最小 React / slots / locale / fetch 桩真正执行 Engram client.js 的 apply，
 * 验证单一 __ModuleLoader__ 条目下技能管理界面也被挂起并注册到宿主槽位。
 * Run: node ui/tests/skills-manager-ui.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const source = fs.readFileSync(path.join(root, 'client.js'), 'utf8')

const React = {
  createElement(type, props, ...children) { return { type, props: props || {}, children } },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useRef(value) { return { current: value } },
  useSyncExternalStore(_sub, get) { try { return get() } catch { return undefined } },
}
const primitives = new Proxy({}, { get(_t, key) { return function PrimitiveStub() { return { type: 'primitive', props: { key: String(key) } } } } })

let moduleConfig = null
const styleNodes = []
const fetches = []
class FakeMutationObserver { observe() {} disconnect() {} }
const documentStub = {
  baseURI: 'http://127.0.0.1:1/',
  body: {},
  documentElement: {},
  getElementById() { return null },
  createElement() { return {} },
  head: { appendChild(node) { styleNodes.push(node) } },
  querySelectorAll() { return [] },
}
const sandbox = {
  window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
  document: documentStub,
  MutationObserver: FakeMutationObserver,
  queueMicrotask,
  fetch: async (url) => {
    const href = String(url)
    fetches.push(href)
    if (href.includes('/api/michengai/dsh-skills-manager/sidebar-entry')) return { ok: true, status: 200, json: async () => ({ ok: true, data: { ok: true, location: 'both', enabled: true } }) }
    return { ok: true, status: 200, json: async () => ({ ok: true, items: [], skills: [], roots: [], sources: [], repositories: [] }) }
  },
  URL, URLSearchParams, console, setTimeout, clearTimeout, TextEncoder, AbortController,
}
vm.createContext(sandbox)
new vm.Script(source, { filename: 'client.js' }).runInContext(sandbox)
assert.ok(moduleConfig !== null, 'Engram loader 未被调用')
assert.equal(moduleConfig.id, 'dsh-engram', '并置后仍只应有 dsh-engram 一个 loader id')

const module = moduleConfig.factory((name) => {
  if (name === 'react') return React
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return primitives
  throw new Error('unexpected require: ' + name)
})
assert.equal(module.inject.join(','), 'slots,layout,locale')

const registrations = []
const injected = []
const localeRegisters = []
const ctx = {
  slots: {
    inject(name, callback) { injected.push(name); const d = callback(); return typeof d === 'function' ? d : () => {} },
    register(registration, component) { registrations.push({ registration, component }); return () => {} },
  },
  layout: { panelInfo: { getSnapshot() { return { activePanelId: null } } }, selectPanel() {} },
  locale: {
    register(ns, dict) { localeRegisters.push({ ns, keys: Object.keys(dict || {}).length }); return () => {} },
    bind(_ns) { return (key) => String(key) },
  },
  inject() {},
  effect(callback) { const d = callback(); return typeof d === 'function' ? () => {} : () => {} },
}
let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}`); console.log(`       ${error && error.stack ? error.stack : error}`) }
}

const errors = []
const originalError = console.error
console.error = (...args) => { errors.push(args.map(String).join(' ')) }
module.apply(ctx)
await new Promise((resolve) => setTimeout(resolve, 40))
console.error = originalError

await check('Engram 原有 4 个入口保留，技能管理 UI 另行注册自己的设置区与侧栏入口', () => {
  const keys = registrations.map((entry) => `${entry.registration.name}:${entry.registration.id || entry.registration.key || ''}`)
  for (const want of ['sidebar.panellist:exp-ui', 'main:exp-ui', 'plugins.bundle.config:dsh-engram', 'conversation.chat.assistant-actions:save-experience']) assert.ok(keys.includes(want), 'Engram 入口缺失：' + want + '；实际 ' + keys.join(', '))
  for (const want of ['settings.section:skills-manager', 'settings.section.icon:skills-manager', 'sidebar.panellist:skills-manager', 'main:skills-manager', 'plugins.bundle.config:@michengai/dsh-skills-manager']) assert.ok(keys.includes(want), '技能管理入口缺失：' + want + '；实际 ' + keys.join(', '))
  assert.equal(errors.filter((line) => line.includes('skills-manager UI apply failed')).length, 0, '技能管理 UI apply 报错：' + errors.join(' | '))
})

await check('技能管理 locale 命名空间已登记，面板组件可被宿主渲染调用', () => {
  assert.ok(localeRegisters.some((item) => item.ns === 'skills-manager' && item.keys > 0), '未注册 skills-manager locale')
  const main = registrations.find((entry) => entry.registration.name === 'main' && entry.registration.key === 'skills-manager')
  assert.equal(typeof main.component, 'function')
  const tree = main.component({})
  assert.ok(tree && typeof tree === 'object')
})

await check('技能管理 UI 启动时只向自己的 API 前缀取初始状态（/sidebar-entry）', () => {
  assert.ok(fetches.some((url) => url.includes('/api/michengai/dsh-skills-manager/sidebar-entry')), '未请求 sidebar-entry：' + fetches.join(', '))
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
