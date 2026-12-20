/**
 * M4 规则审查失败时的诚实文案回归：Node VM 载入真实 client.js + 最小 hooks 渲染器 + 假 fetch。
 * 不是真实 React/DOM 或桌面 GUI 测试；不连接宿主、模型或真实记忆库。
 * Run: node ui/tests/m4-rule-wording.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('  ok   ' + name) }
  catch (error) { failed += 1; console.log('  FAIL ' + name + '\n       ' + (error && error.stack || error)) }
}
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const source93 = fs.readFileSync(path.join(root, 'client', '93-composer-assist.js'), 'utf8')
const fetches = []
let routes = []
function queueRoute(status, body) { routes.push({ status, body }) }
const React = {
  createElement(type, props, ...children) { return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children }, children } },
  Component: class { constructor(props) { this.props = props; this.state = {} } },
}
const hookRuntime = {
  states: [], refs: [], effects: [], dirty: false, pendingEffects: [], si: 0, ri: 0, ei: 0,
  useReact: {
    createElement: React.createElement,
    useState(initial) {
      const i = hookRuntime.si++
      if (!(i in hookRuntime.states)) hookRuntime.states[i] = typeof initial === 'function' ? initial() : initial
      return [hookRuntime.states[i], (next) => { hookRuntime.states[i] = typeof next === 'function' ? next(hookRuntime.states[i]) : next; hookRuntime.dirty = true }]
    },
    useRef(initial) { const i = hookRuntime.ri++; if (!(i in hookRuntime.refs)) hookRuntime.refs[i] = { current: initial }; return hookRuntime.refs[i] },
    useEffect(fn, deps) {
      const i = hookRuntime.ei++; const prev = hookRuntime.effects[i]
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length || deps.some((d, j) => !Object.is(d, prev.deps[j]))
      if (changed) hookRuntime.pendingEffects.push({ i, fn, deps })
    },
    useCallback(fn) { return fn }, useMemo(fn) { return fn() },
  },
}
let moduleConfig = null
const sandbox = {
  window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
  document: { baseURI: 'http://127.0.0.1:1/', hidden: false, visibilityState: 'visible', getElementById() { return null }, createElement() { return {} }, head: { appendChild() {} } },
  fetch: async (url, init) => {
    const parsed = init && typeof init.body === 'string' ? JSON.parse(init.body) : undefined
    fetches.push({ url, method: init && init.method ? init.method : 'GET', body: parsed, signal: init && init.signal })
    const route = routes.shift()
    if (!route) throw new Error('unexpected fetch: ' + url)
    return { ok: route.status >= 200 && route.status < 300, status: route.status, json: async () => route.body }
  },
  navigator: {}, URL, URLSearchParams, AbortController, console, setTimeout, clearTimeout,
}
vm.createContext(sandbox)
new vm.Script(fs.readFileSync(path.join(root, 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(sandbox)
const mod = moduleConfig.factory((name) => { if (name === 'react') return hookRuntime.useReact; if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return {}; throw new Error('unexpected require: ' + name) })

function deepRender(node, depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object') return node
  if (Array.isArray(node)) return node.map((child) => deepRender(child, depth + 1))
  if (depth > 40) return '[deep]'
  if (typeof node.type === 'function') return deepRender(node.type(node.props || {}), depth + 1)
  const out = { ...node }
  if (Array.isArray(node.children)) out.children = node.children.map((child) => deepRender(child, depth + 1))
  if (node.props && node.props.children !== undefined) out.props = { ...node.props, children: deepRender(node.props.children, depth + 1) }
  return out
}
function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, out); return out }
  if (predicate(node)) out.push(node)
  if (Array.isArray(node.children)) findAll(node.children, predicate, out)
  return out
}
const buttonsOf = (tree) => findAll(tree, (n) => n.type === 'button')
const textOf = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node && node.children !== undefined ? textOf(node.children) : ''
const button = (tree, label) => buttonsOf(tree).find((b) => textOf(b).trim() === label)
const alertsOf = (tree) => findAll(tree, (n) => n.props && n.props.role === 'alert')
function occurrences(haystack, needle) { return haystack.split(needle).length - 1 }

function mountFull(input, actions) {
  hookRuntime.states = []; hookRuntime.refs = []; hookRuntime.effects = []; hookRuntime.pendingEffects = []; hookRuntime.dirty = false
  const props = { sessionId: 'wording-session', inputActions: actions, useInput: () => input }
  let snapshot
  function render() {
    hookRuntime.si = 0; hookRuntime.ri = 0; hookRuntime.ei = 0; hookRuntime.dirty = false; hookRuntime.pendingEffects = []
    snapshot = mod.ComposerAssist(props)
    return snapshot
  }
  function runEffects() {
    const queued = hookRuntime.pendingEffects; hookRuntime.pendingEffects = []
    for (const item of queued) {
      const prev = hookRuntime.effects[item.i]
      if (prev && typeof prev.cleanup === 'function') { try { prev.cleanup() } catch {} }
      hookRuntime.effects[item.i] = { deps: item.deps, cleanup: item.fn() }
    }
  }
  render(); runEffects()
  async function settle() {
    for (let i = 0; i < 16; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      if (hookRuntime.dirty) { render(); runEffects() }
    }
    if (hookRuntime.dirty) { render(); runEffects() }
  }
  async function act(fn) { const result = fn(); if (result && typeof result.then === 'function') await result; await settle() }
  return { tree: () => deepRender(snapshot), act, settle, unmount() { for (const e of hookRuntime.effects) if (e && typeof e.cleanup === 'function') { try { e.cleanup() } catch {} } } }
}

const draft = '【脱敏夹具草稿】请始终用不超过三句话回答，先给结论。'
const makeView = (overrides = {}) => ({
  ruleId: 'r-wording', versionId: 'v-wording', reviewId: 'rv-wording', activationState: 'pending_review', presence: 'retrieve', scope: { kind: 'user', key: 'user' },
  text: draft, confirmedText: draft, textHash: 'hash-wording', latestReview: { reviewId: 'rv-wording', status: 'error', errorCode: 'RULE_REVIEW_PROVIDER_ERROR', summary: '', ambiguities: [], conflicts: [] },
  effectiveReview: null, canRetryReview: true, canSubmitInitial: false, nextAction: 'retry_review',
  ...overrides,
})

await check('真实失败回执：pending_review + latestError 显示“暂未完成”，不冒充进行中，不出现无效停止刷新；重试/刷新/关闭可用', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, { ok: true, data: makeView() })
  const calls = { setDraft: [], submit: 0, persistDraft: 0 }
  const h = mountFull({ draft, draftRev: 4, phase: 'plain', attachmentIds: [], occurrences: [] }, { setDraft(v) { calls.setDraft.push(v) }, submit() { calls.submit += 1 }, persistDraft() { calls.persistDraft += 1 } })
  assert.equal(fetches.length, 0, '仅渲染不请求')
  await h.act(button(h.tree(), '永久记住（规则）').props.onClick)
  const tree = h.tree()
  const text = textOf(tree)
  assert.equal(fetches.length, 1, '失败回执后不应启动或继续轮询')
  assert.equal(fetches[0].url, '/exp-ui/api/m4/rules'); assert.equal(fetches[0].method, 'POST')
  assert.deepEqual(fetches[0].body, { text: draft, scope: { kind: 'user', key: 'user' }, submit: true })
  const title = findAll(tree, (n) => n.props && n.props.className === 'eng-ca-title').find((n) => textOf(n).includes('规则'))
  assert.equal(textOf(title), '规则审查暂未完成，暂未生效')
  assert.equal(text.includes('规则审查进行中'), false); assert.equal(text.includes('正在独立审查'), false); assert.equal(text.includes('进行中'), false)
  assert.equal(button(tree, '停止刷新'), undefined, '没有自动轮询时不得给无效的停止刷新按钮')
  assert.ok(button(tree, '重试审查')); assert.equal(button(tree, '重试审查').props.disabled, false); assert.equal(button(tree, '重试审查').props['data-kind'], 'primary')
  assert.ok(button(tree, '刷新状态')); assert.equal(button(tree, '刷新状态').props.disabled, false)
  assert.ok(button(tree, '关闭提示')); assert.equal(button(tree, '关闭提示').props.disabled, false)
  const alerts = alertsOf(tree)
  assert.equal(alerts.length, 1); assert.equal(textOf(alerts[0]), '独立审查调用没有完成，规则暂未生效；可以重试审查。')
  assert.equal(occurrences(text, '独立审查调用没有完成'), 1, '红字原因只出现一次')
  assert.equal(text.includes('规则仍未生效，可以重试审查'), false, '不应追加旧版重复后缀')
  assert.equal(text.includes('上次独立审查未完成，规则暂未生效。'), true)
  assert.equal(text.includes('尚未生效'), true); assert.equal(text.includes('不会自动重试'), true)
  assert.ok(text.includes(draft), '已提交原文保留可见')
  assert.equal(text.includes('已生效：'), false)
  assert.deepEqual(calls, { setDraft: [], submit: 0, persistDraft: 0 })
  h.unmount()
})

await check('重试只由用户点击：再次 POST /review/retry，没有偷偷重提；新错误按新码显示，关闭只收提示不改草稿', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, { ok: true, data: makeView() })
  queueRoute(200, { ok: true, data: makeView({ latestReview: { reviewId: 'rv-retry-2', status: 'error', errorCode: 'RULE_REVIEW_TIMEOUT', summary: '', ambiguities: [], conflicts: [] } }) })
  const calls = { setDraft: [], submit: 0, persistDraft: 0 }
  const h = mountFull({ draft, draftRev: 4, phase: 'plain', attachmentIds: [], occurrences: [] }, { setDraft(v) { calls.setDraft.push(v) }, submit() { calls.submit += 1 }, persistDraft() { calls.persistDraft += 1 } })
  await h.act(button(h.tree(), '永久记住（规则）').props.onClick)
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(fetches.length, 1, '静候也不得自动重试')
  await h.act(button(h.tree(), '重试审查').props.onClick)
  assert.equal(fetches.length, 2, '只有点击后才发起一次重试')
  assert.equal(fetches[1].url, '/exp-ui/api/m4/rules/r-wording/review/retry'); assert.equal(fetches[1].method, 'POST'); assert.deepEqual(fetches[1].body, { versionId: 'v-wording' })
  assert.equal(routes.length, 0)
  let text = textOf(h.tree())
  assert.equal(text.includes('规则审查暂未完成，暂未生效'), true); assert.equal(text.includes('进行中'), false)
  assert.equal(textOf(alertsOf(h.tree())[0]), '独立审查等待超时，规则暂未生效；可以重试审查。')
  assert.equal(occurrences(text, '独立审查等待超时'), 1)
  assert.equal(text.includes('独立审查调用没有完成'), false, '旧错误不应残留')
  assert.equal(button(h.tree(), '停止刷新'), undefined)
  await h.act(button(h.tree(), '关闭提示').props.onClick)
  assert.equal(button(h.tree(), '重试审查'), undefined); assert.equal(button(h.tree(), '关闭提示'), undefined)
  assert.equal(fetches.length, 2, '关闭不应自动请求')
  assert.equal(button(h.tree(), 'AI 优化提示词') !== undefined, true); assert.equal(calls.setDraft.length, 0); assert.equal(calls.submit, 0); assert.equal(calls.persistDraft, 0)
  h.unmount()
})

await check('正常进行中仍如实显示进行中与停止刷新；用户暂停后不再声称正在本页刷新，也不撤回服务端待审规则', async () => {
  fetches.length = 0; routes = []
  const pendingView = makeView({ latestReview: { reviewId: 'rv-pending', status: 'pending', summary: '', ambiguities: [], conflicts: [] } })
  queueRoute(200, { ok: true, data: pendingView })
  queueRoute(200, { ok: true, data: pendingView })
  const actions = { setDraft() { throw new Error('规则操作不应写回宿主草稿') }, submit() { throw new Error('规则操作不应发送') } }
  const h = mountFull({ draft, draftRev: 4, phase: 'plain', attachmentIds: [], occurrences: [] }, actions)
  await h.act(button(h.tree(), '永久记住（规则）').props.onClick)
  let tree = h.tree(); let text = textOf(tree)
  assert.equal(fetches.length, 2, '待审响应后才由客户端读取状态')
  assert.equal(fetches[0].method, 'POST'); assert.equal(fetches[1].url, '/exp-ui/api/m4/rules/r-wording/review?reviewId=rv-pending'); assert.equal(fetches[1].method, 'GET')
  assert.ok(text.includes('规则审查进行中，暂未生效')); assert.ok(text.includes('正在独立审查这条规则，暂未生效'))
  assert.equal(alertsOf(tree).length, 0)
  const pause = button(tree, '停止刷新'); assert.ok(pause); assert.equal(pause.props.disabled, false); assert.equal(button(tree, '重试审查'), undefined)
  await h.act(pause.props.onClick)
  tree = h.tree(); text = textOf(tree)
  assert.equal(fetches.length, 2, '暂停只停本页计时器，不调用服务端撤回')
  assert.equal(button(tree, '停止刷新'), undefined); assert.ok(button(tree, '刷新状态'))
  assert.ok(text.includes('已停止本地刷新')); assert.ok(text.includes('服务端仍会独立完成审查，待审规则不会因此撤回，暂未生效'))
  assert.equal(text.includes('正在独立审查这条规则'), false, '暂停后不得继续声称本页正在审查')
  h.unmount()
})

await check('服务端回执 active 才显示已生效；没有失败红字/重试按钮，仍为草稿只读', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, { ok: true, data: makeView({ activationState: 'active', nextAction: 'none', latestReview: { reviewId: 'rv-ok', status: 'pass', verdict: 'pass', summary: '合规规则', ambiguities: [], conflicts: [] }, effectiveReview: { reviewId: 'rv-ok', status: 'pass' }, canRetryReview: false }) })
  const calls = { setDraft: 0, submit: 0, persistDraft: 0 }
  const h = mountFull({ draft, draftRev: 4, phase: 'plain', attachmentIds: [], occurrences: [] }, { setDraft() { calls.setDraft += 1 }, submit() { calls.submit += 1 }, persistDraft() { calls.persistDraft += 1 } })
  await h.act(button(h.tree(), '永久记住（规则）').props.onClick)
  const tree = h.tree(); const text = textOf(tree)
  assert.equal(fetches.length, 1); assert.ok(text.includes('已生效：每轮自动出现在受保护规则中'))
  assert.equal(alertsOf(tree).length, 0); assert.equal(button(tree, '重试审查'), undefined); assert.equal(button(tree, '停止刷新'), undefined)
  assert.equal(text.includes('暂未生效'), false); assert.equal(text.includes('没有完成'), false)
  assert.ok(text.includes('AI 优化提示词')); assert.deepEqual(calls, { setDraft: 0, submit: 0, persistDraft: 0 })
  h.unmount()
})

await check('源码回归：失败分支标题/状态不硬写进行中，alert 不再拼接重复后缀；无自动重试计时器', () => {
  assert.ok(source93.includes("titleOf(rulePhase, r.latestError === true)"))
  assert.ok(source93.includes("latestError ? '规则审查暂未完成，暂未生效' : '规则审查进行中，暂未生效'"))
  const start = source93.indexOf('// latestError 表示最近一次独立审查已返回失败回执'); const end = source93.indexOf("} else if (rulePhase === 'failed')", start)
  assert.ok(start > 0 && end > start)
  const pendingBranch = source93.slice(start, end)
  assert.equal(pendingBranch.includes(" + '规则仍未生效，可以重试审查。'"), false)
  assert.ok(pendingBranch.includes('!r.latestError && !r.pollStopped'))
  assert.ok(pendingBranch.includes('r.latestError || r.pollStopped'))
  assert.equal(pendingBranch.includes('setTimeout('), false, '文案/按钮修复不添加自动重试计时器')
})

console.log('\nM4 rule wording regression: ' + passed + ' passed, ' + failed + ' failed')
process.exit(failed ? 1 : 0)
