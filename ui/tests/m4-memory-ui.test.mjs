/**
 * M4 普通/保护记忆输入区 UI 回归：VM 载入真实 client.js，使用自建最小 hooks 渲染器与假 fetch。
 * 不是真实宿主 GUI/E2E；不运行产品代码、不读写真实 .exp、profile 或模型。
 * Run: node ui/tests/m4-memory-ui.test.mjs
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
const source95 = fs.readFileSync(path.join(root, 'client', '95-entry.js'), 'utf8')
const fetches = []
let routes = []
function queueRoute(status, body) { routes.push({ status, body }) }
const React = {
  createElement(type, props, ...children) { return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children }, children } },
  Component: class { constructor(props) { this.props = props; this.state = {} } },
}
// 每个 VM 组件树共用的 hook 调度：state 按调用序号持久化，effect 在渲染后执行，setState 标记 dirty。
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
const primitives = {}
let moduleConfig = null
const sandbox = {
  window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
  document: { baseURI: 'http://127.0.0.1:1/', hidden: false, getElementById() { return null }, createElement() { return {} }, head: { appendChild() {} } },
  fetch: async (url, init) => {
    let parsed = null
    try { parsed = init && typeof init.body === 'string' ? JSON.parse(init.body) : null } catch { parsed = init && init.body }
    fetches.push({ url, method: init && init.method, body: parsed, signal: init && init.signal })
    const route = routes.shift()
    if (!route) throw new Error('unexpected fetch: ' + url)
    return { ok: route.status >= 200 && route.status < 300, status: route.status, json: async () => route.body }
  },
  navigator: {}, URL, URLSearchParams, AbortController, console, setTimeout, clearTimeout,
}
vm.createContext(sandbox)
new vm.Script(fs.readFileSync(path.join(root, 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(sandbox)
const mod = moduleConfig.factory((name) => { if (name === 'react') return hookRuntime.useReact; if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return primitives; throw new Error('unexpected require: ' + name) })
const mh = mod.__m4MemoryTest
assert.ok(mh && mh.MemoryManager, 'MemoryManager should be exported for VM regression')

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
function findButtons(node, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findButtons(child, out); return out }
  if (node.type === 'button') out.push(node)
  if (Array.isArray(node.children)) findButtons(node.children, out)
  return out
}
function findAll(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, out); return out }
  if (predicate(node)) out.push(node)
  if (Array.isArray(node.children)) findAll(node.children, predicate, out)
  return out
}
const textOf = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node && node.children !== undefined ? textOf(node.children) : ''
const serialize = (tree) => JSON.stringify(tree, (key, value) => typeof value === 'function' ? '[fn]' : value)
function button(tree, label) { return findButtons(tree).find((b) => textOf(b).trim() === label) }

function mount(Component) {
  hookRuntime.states = []; hookRuntime.refs = []; hookRuntime.effects = []; hookRuntime.pendingEffects = []; hookRuntime.dirty = false
  let pending
  function render() {
    hookRuntime.si = 0; hookRuntime.ri = 0; hookRuntime.ei = 0; hookRuntime.dirty = false; hookRuntime.pendingEffects = []
    pending = Component({});
    return pending
  }
  function runEffects() {
    const queued = hookRuntime.pendingEffects; hookRuntime.pendingEffects = []
    for (const item of queued) {
      const prev = hookRuntime.effects[item.i]
      if (prev && typeof prev.cleanup === 'function') { try { prev.cleanup() } catch {} }
      const cleanup = item.fn()
      hookRuntime.effects[item.i] = { deps: item.deps, cleanup }
    }
  }
  let snapshot = render(); runEffects()
  async function settle() {
    for (let i = 0; i < 12; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      if (hookRuntime.dirty) { snapshot = render(); runEffects() }
    }
    if (hookRuntime.dirty) { snapshot = render(); runEffects() }
  }
  async function act(fn) { const result = fn(); if (result && typeof result.then === 'function') await result; await settle() }
  return { tree: () => deepRender(snapshot), act, settle, unmount() { for (const e of hookRuntime.effects) { if (e && typeof e.cleanup === 'function') { try { e.cleanup() } catch {} } } } }
}

const listPayload = (items, nextCursor = null) => ({ ok: true, data: { items, nextCursor } })
const memory1 = { id: 'm1', type: 'fact', scope: { kind: 'user', key: 'user' }, text: '用户喜欢黑咖啡。', source: 'user_manual', pinned: true, pinReason: '用户手动保护', version: '3', lifecycle: { state: 'live', visibility: 'visible', temperature: 'warm' } }
const memory2 = { id: 'm2', type: 'preference', scope: { kind: 'project', key: 'proj-a' }, text: '模型自动保护的偏好。', source: 'model_auto', pinned: true, pinClass: 'model_auto', version: '2', lifecycle: { state: 'live', visibility: 'visible' } }
const ruleView = { id: 'rule1', type: 'rule', scope: { kind: 'user', key: 'user' }, text: '已生效规则正文', source: 'user_manual', pinned: false, version: '1', ruleManaged: true, activationState: 'active', ruleActive: true }

await check('纯函数：表单校验与 payload 不含来源/操作者/pin；编辑必须确有修改；错误只出中文映射', () => {
  assert.equal(mh.composerMemoryFormProblem({ type: 'fact', scopeKind: 'user', scopeKey: '', text: '记住这一点' }), '')
  assert.match(mh.composerMemoryFormProblem({ type: 'rule', scopeKind: 'user', text: 'x' }), /规则审查面板|普通记忆类型/)
  assert.match(mh.composerMemoryFormProblem({ type: 'fact', scopeKind: 'thread', scopeKey: 's1', text: 'x' }), /线程/)
  assert.match(mh.composerMemoryFormProblem({ type: 'fact', scopeKind: 'workspace', scopeKey: ' ', text: 'x' }), /工作区/)
  assert.match(mh.composerMemoryFormProblem({ type: 'fact', scopeKind: 'project', scopeKey: '', text: 'x' }), /项目/)
  assert.match(mh.composerMemoryFormProblem({ type: 'fact', scopeKind: 'user', text: '   ' }), /填写/)
  assert.match(mh.composerMemoryFormProblem({ type: 'fact', scopeKind: 'user', text: 'a'.repeat(8001) }), /8000/)
  const payload = mh.composerMemoryFormPayload({ type: 'preference', scopeKind: 'workspace', scopeKey: '  proj-a  ', text: '  新偏好  ' })
  assert.deepEqual({ ...payload, scope: { ...payload.scope } }, { type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '新偏好' })
  assert.deepEqual(Object.keys(payload).sort(), ['scope', 'text', 'type'], '前端不发送 source/userId/pinned，服务端负责注入与授权')
  assert.deepEqual({ ...mh.composerMemoryFormPayload({ type: 'fact', scopeKind: 'user', scopeKey: 'ignored', text: 'x' }).scope }, { kind: 'user', key: 'user' })
  const original = { type: 'fact', scope: { kind: 'user', key: 'user' }, text: '原文', version: '3' }
  const edit = { baseVersion: '3', type: 'fact', scopeKind: 'user', scopeKey: '', text: '原文' }
  assert.match(mh.composerMemoryEditProblem(edit, original), /没有修改/)
  assert.match(mh.composerMemoryEditProblem({ ...edit, text: '新文本' }, { ...original, version: '4' }), /版本已变化/, '版本不一致时不得提交')
  assert.match(mh.composerMemoryEditProblem({ ...edit, baseVersion: '' }, original), /未提供当前版本|版本/)
  assert.equal(mh.composerMemoryEditProblem({ ...edit, text: '新文本' }, original), '')
  const conflict = mh.composerMemoryErrorText({ code: 'M4_VERSION_CONFLICT', message: 'internal sqlite at C:/secret' }, 'fallback')
  assert.match(conflict, /版本已变化/); assert.equal(conflict.includes('secret'), false)
  assert.equal(mh.composerMemoryErrorText({ code: 'UNKNOWN_INTERNAL', message: 'raw stack' }, '固定兜底'), '固定兜底')
  assert.equal(mh.composerIsUnknownOutcome({ code: 'timeout' }), true); assert.equal(mh.composerIsUnknownOutcome({ code: 'network' }), true); assert.equal(mh.composerIsUnknownOutcome({ code: 'M4_STORAGE_ERROR' }), false)
  assert.equal(mh.composerMemoryHidden({ lifecycle: { visibility: 'hidden' } }), true); assert.equal(mh.composerMemoryHidden({ lifecycle: { state: 'withdrawn' } }), true); assert.equal(mh.composerMemoryHidden({ lifecycle: { state: 'live', visibility: 'visible' } }), false)
  assert.match(mh.composerMemorySourceText('user_manual'), /用户手动添加.*user_manual/); assert.match(mh.composerMemorySourceText('model_auto'), /模型自动保护.*model_auto/)
  assert.match(mh.composerMemoryScopeText({ kind: 'project', key: 'p' }), /项目.*p/); assert.match(mh.composerMemoryScopeText({ kind: 'workspace', key: 'w' }), /工作区.*w/)
})

await check('源码红线：仍只在官方 dock 内，无 DOM 注入/模态/localStorage/自动发送；保护记忆入口不触碰宿主草稿', () => {
  for (const forbidden of ['document.querySelector', 'document.createElement', 'innerHTML', 'dangerouslySetInnerHTML', 'window.confirm', 'window.prompt', 'window.alert', 'localStorage', 'sessionStorage', 'dispatchEvent', 'new KeyboardEvent', 'persistDraft', 'actions.submit', '.submit()']) assert.equal(source93.includes(forbidden), false, '不应出现 ' + forbidden)
  assert.equal((source93.match(/\.setDraft\(/g) || []).length, 2, '新增记忆管理不写回宿主草稿：setDraft 仍只在原优化接受/恢复两处')
  assert.equal((source93.match(/fetch\(/g) || []).length, 1, '全部请求走统一 composerRequest -> /exp-ui/api')
  assert.equal(/position\s*:\s*(fixed|absolute|sticky)/i.test(source93), false)
  assert.equal(/role\s*[:=]\s*['"](dialog|alertdialog|menu|tooltip)/i.test(source93), false, '不用 dialog/alertdialog 等模态角色')
  assert.ok(source95.includes("ctx.slots.inject('conversation.composer.dock'") && source95.includes("id: 'engram-composer-assist'") && source95.includes('order: 80'))
  assert.ok(source95.includes('ComposerAssistBoundary') && source95.includes('__m4MemoryTest'))
  const start = source93.indexOf('function MemoryManager()'), end = source93.indexOf('class ComposerAssistBoundary', start)
  const manager = source93.slice(start, end)
  for (const forbidden of ['setDraft(', 'persistDraft', 'actions.submit', 'fetch(', 'localStorage', 'sessionStorage', 'window.confirm', 'document.']) assert.equal(manager.includes(forbidden), false, 'MemoryManager 内不应出现 ' + forbidden)
  assert.ok(source93.includes("id: 'eng-ca-memory-manager'") && source93.includes("aria-label': '普通永久保护记忆管理'"))
  assert.ok(source93.includes('expanded: showMemoryManager'), '入口把展开状态传给统一原生按钮组件')
})

await check('静态渲染：默认栏只出现原生按钮「保护记忆（普通）」，aria-expanded=false；未点击不加载列表、不抢焦点', () => {
  fetches.length = 0
  const tree = deepRender(React.createElement(mod.ComposerAssist, { sessionId: 's1', inputActions: { setDraft() {} }, useInput: () => ({ draft: '一段普通草稿', draftRev: 2, phase: 'plain' }) }))
  const btn = button(tree, '保护记忆（普通）'); assert.ok(btn); assert.equal(btn.props.type, 'button'); assert.equal(btn.props.disabled, false); assert.equal(btn.props['aria-expanded'], false); assert.equal(btn.props['aria-controls'], 'eng-ca-memory-manager'); assert.ok(btn.props.title.includes('规则仍在上方规则审查面板管理'))
  assert.equal(serialize(tree).includes('普通永久保护记忆管理'), false, '未点击时不应把管理面板展开或提前加载')
  assert.equal(fetches.length, 0)
  assert.ok(button(tree, 'AI 优化提示词') && button(tree, '永久记住（规则）'), '原有 polish/rules 入口保留')
})

await check('VM 交互：展开后真实读取列表；普通卡可操作、规则卡只读；解除保护二次确认并如实显示治理隐藏', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, listPayload([memory1, memory2, ruleView], null))
  const h = mount(mh.MemoryManager); await h.settle()
  assert.equal(fetches.length, 1); assert.equal(fetches[0].url, '/exp-ui/api/m4/memories?limit=50'); assert.equal(fetches[0].method, 'GET')
  let tree = h.tree()
  assert.ok(textOf(tree).includes('用户喜欢黑咖啡。')); assert.ok(textOf(tree).includes('模型自动保护的偏好。')); assert.ok(textOf(tree).includes('已生效规则正文'))
  assert.ok(textOf(tree).includes('用户手动添加（user_manual）')); assert.ok(textOf(tree).includes('模型自动保护（model_auto）')); assert.ok(textOf(tree).includes('保护原因：用户手动保护'))
  assert.equal(textOf(tree).includes('治理已隐藏'), false, '可见保护记忆不应显示隐藏')
  const ruleCard = findAll(tree, (n) => n.props && n.props['data-rule-managed'] === 'true').pop(); assert.ok(ruleCard); assert.equal(findButtons(ruleCard).length, 0, '规则型记忆卡只读，不提供 pin/编辑/擦除按钮'); assert.ok(textOf(ruleCard).includes('不在此处直接 pin') || textOf(ruleCard).includes('不在这里直接编辑'))
  const normalCards = findAll(tree, (n) => n.props && n.props.key === 'memory-m1'); assert.equal(normalCards.length, 1); assert.ok(textOf(normalCards[0]).includes('永久保护中（pinned）'))

  const openReleaseBtn = findButtons(normalCards[0]).find((b) => textOf(b) === '解除保护…'); assert.ok(openReleaseBtn); assert.equal(openReleaseBtn.props.disabled, false)
  await h.act(openReleaseBtn.props.onClick)
  tree = h.tree(); assert.equal(fetches.length, 1, '只打开确认面板不应发请求')
  let text = textOf(tree); assert.ok(text.includes('确认解除这条记忆的永久保护？')); assert.ok(text.includes('治理可能') && text.includes('模型自动添加的保护也可在你明确确认后解除'))
  const cancel = button(tree, '取消，保留保护'); assert.ok(cancel)
  const confirm = button(tree, '确认解除保护'); assert.ok(confirm); assert.equal(confirm.props.disabled, false); assert.equal(confirm.props['data-kind'], 'danger')
  await h.act(cancel.props.onClick)
  tree = h.tree(); assert.equal(button(tree, '确认解除保护'), undefined); assert.equal(fetches.length, 1, '取消不应调用服务')
  // 再次打开并对明确确认按钮操作
  await h.act(button(tree, '解除保护…').props.onClick)
  queueRoute(200, { ok: true, data: { ...memory1, pinned: false, version: '4', pinReason: '', lifecycle: { state: 'live', visibility: 'hidden', temperature: 'cold', reason: 'governance_hidden' } } })
  await h.act(button(h.tree(), '确认解除保护').props.onClick)
  assert.equal(fetches.length, 2); assert.equal(fetches[1].url, '/exp-ui/api/m4/memories/m1/release-pin'); assert.equal(fetches[1].method, 'POST'); assert.deepEqual(fetches[1].body, { baseVersion: '3', confirm: true }); assert.equal(fetches[1].signal instanceof AbortSignal, true)
  tree = h.tree(); text = textOf(tree); assert.ok(text.includes('已解除保护。治理状态为已隐藏')); assert.ok(text.includes('并未因此硬擦除')); assert.ok(text.includes('治理已自动隐藏'))
  assert.ok(text.includes('未受保护（pinned=false）')); assert.ok(text.includes('模型自动保护的偏好。'), '另一条模型自动保护的记忆仍在列表中可单独纠正')
  const after = findAll(tree, (n) => n.props && n.props.key === 'memory-m1')[0]; assert.equal(after.props['data-hidden'], 'true')
  assert.equal(findButtons(after).some((b) => textOf(b).startsWith('解除保护')), false, '已释放后不再显示解除入口')
  assert.ok(findButtons(after).some((b) => textOf(b) === '编辑（生成新版本）'))
  h.unmount()
})

await check('VM 交互：添加表单只发 type/scope/text（可信 userId 不来自前端），成功后显示服务端 pinned 回执；编辑生成新版本', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, listPayload([memory1], null))
  queueRoute(200, { ok: true, data: { id: 'm-new', type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '新偏好', source: 'user_manual', pinned: true, pinReason: '用户手动永久保护', version: '1', lifecycle: { state: 'live', visibility: 'visible' } } })
  const h = mount(mh.MemoryManager); await h.settle()
  let tree = h.tree(); await h.act(button(tree, '添加永久保护记忆').props.onClick)
  tree = h.tree(); assert.ok(textOf(tree).includes('来源固定为 user_manual'))
  const selects = findAll(tree, (n) => n.type === 'select'); assert.equal(selects.length, 2); assert.deepEqual(findAll(selects[0], (n) => n.type === 'option').map((o) => o.props.value), ['preference', 'commitment', 'fact', 'event', 'experience']); assert.deepEqual(findAll(selects[1], (n) => n.type === 'option').map((o) => o.props.value), ['user', 'workspace', 'project'])
  await h.act(() => selects[0].props.onChange({ target: { value: 'preference' } }))
  tree = h.tree(); await h.act(() => findAll(tree, (n) => n.type === 'select')[1].props.onChange({ target: { value: 'workspace' } }))
  tree = h.tree(); let keyInput = findAll(tree, (n) => n.type === 'input'); assert.equal(keyInput.length, 1); await h.act(() => keyInput[0].props.onChange({ target: { value: ' proj-a ' } }))
  tree = h.tree(); let ta = findAll(tree, (n) => n.type === 'textarea' && n.props.id === 'eng-ca-memory-new-text')[0]; assert.ok(ta); await h.act(() => ta.props.onChange({ target: { value: '  新偏好  ' } }))
  tree = h.tree(); const submit = button(tree, '添加并永久保护'); assert.ok(submit); assert.equal(submit.props.disabled, false, '有效表单应可提交')
  await h.act(submit.props.onClick)
  assert.equal(fetches.length, 2); assert.equal(fetches[1].url, '/exp-ui/api/m4/memories'); assert.equal(fetches[1].method, 'POST'); assert.deepEqual(fetches[1].body, { type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '新偏好' }); assert.equal('userId' in fetches[1].body, false); assert.equal('source' in fetches[1].body, false); assert.equal('pinned' in fetches[1].body, false)
  tree = h.tree(); assert.ok(textOf(tree).includes('已添加并置于永久保护')); assert.ok(textOf(tree).includes('新偏好')); assert.equal(findAll(tree, (n) => n.props && n.props.id === 'eng-ca-memory-new-text').length, 0, '成功后表单应收起')
  const newCard = findAll(tree, (n) => n.props && n.props.key === 'memory-m-new')[0]; assert.ok(newCard)
  const editBtn = findButtons(newCard).find((b) => textOf(b) === '编辑（生成新版本）'); assert.ok(editBtn); await h.act(editBtn.props.onClick)
  tree = h.tree(); assert.ok(textOf(tree).includes('编辑记忆（保存为新版本）')); assert.ok(textOf(tree).includes('基于版本：1'))
  ta = findAll(tree, (n) => n.type === 'textarea' && n.props.id === 'eng-ca-memory-edit-text')[0]; assert.ok(ta); assert.equal(ta.props.value, '新偏好')
  await h.act(() => ta.props.onChange({ target: { value: '更新后的偏好' } }))
  tree = h.tree(); const save = button(tree, '保存为新版本'); assert.ok(save); assert.equal(save.props.disabled, false)
  queueRoute(200, { ok: true, data: { ...memory1, id: 'm-new', type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '更新后的偏好', source: 'user_manual', pinned: true, pinReason: '用户手动永久保护', version: '2' } })
  await h.act(save.props.onClick)
  assert.equal(fetches.length, 3); assert.equal(fetches[2].url, '/exp-ui/api/m4/memories/m-new'); assert.equal(fetches[2].method, 'PATCH'); assert.deepEqual(fetches[2].body, { baseVersion: '1', text: '更新后的偏好', type: 'preference', scope: { kind: 'workspace', key: 'proj-a' } }); assert.equal('userId' in fetches[2].body, false)
  tree = h.tree(); assert.ok(textOf(tree).includes('已保存为新版本 2（旧版本 1 保留在历史中）')); assert.ok(textOf(tree).includes('仍受保护')); assert.ok(textOf(tree).includes('更新后的偏好'))
  h.unmount()
})

await check('VM 交互：硬擦除先预览、展示不可恢复与影响清单，再次确认才 POST confirm；成功后移除目标以服务端回执为准', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, listPayload([memory1], null))
  const targetText = '用户喜欢黑咖啡。'
  const previewRoute = { ok: true, data: { memoryId: 'm1', eraseToken: 'tok-123', baseVersion: '3', type: 'fact', scope: { kind: 'user', key: 'user' }, text: targetText, pinned: true, irreversible: true, impact: ['历史版本及保护记录将清除（3 个版本）', '数据库记录将被物理擦除，不可恢复'], expiresAt: '2026-12-19T16:00:00.000Z' } }
  queueRoute(200, previewRoute)
  const h = mount(mh.MemoryManager); await h.settle()
  let tree = h.tree(); const eraseBtn = findButtons(tree).find((b) => textOf(b) === '彻底删除…（不可恢复）'); assert.ok(eraseBtn); assert.equal(eraseBtn.props['data-kind'], 'danger')
  await h.act(eraseBtn.props.onClick)
  assert.equal(fetches.length, 2); assert.equal(fetches[1].url, '/exp-ui/api/m4/memories/m1/erase/preview'); assert.equal(fetches[1].method, 'POST'); assert.deepEqual(fetches[1].body, {}); assert.equal(fetches[1].signal instanceof AbortSignal, true)
  tree = h.tree(); let text = textOf(tree); assert.ok(text.includes('彻底删除（硬擦除）确认')); assert.ok(text.includes('不可恢复')); assert.ok(text.includes('目前尚未擦除；下方只是服务端影响预览')); assert.ok(text.includes('历史版本及保护记录将清除（3 个版本）')); assert.ok(text.includes('数据库记录将被物理擦除，不可恢复')); assert.ok(text.includes('预览绑定版本：3')); assert.ok(text.includes('前端不直接删库'))
  const confirm = button(tree, '确认硬擦除（不可恢复）'); assert.ok(confirm); assert.equal(confirm.props.disabled, false); assert.equal(fetches.length, 2, '仅预览绝不能触发 confirm')
  const cancel = button(tree, '取消，尚未擦除'); assert.ok(cancel); await h.act(cancel.props.onClick)
  assert.equal(fetches.length, 2); assert.equal(textOf(h.tree()).includes('彻底删除（硬擦除）确认'), false, '取消预览不发 confirm')
  // 重新预览并第二次明确确认
  queueRoute(200, previewRoute)
  await h.act(findButtons(h.tree()).find((b) => textOf(b) === '彻底删除…（不可恢复）').props.onClick)
  assert.equal(fetches.length, 3)
  queueRoute(200, { ok: true, data: { erased: true, alreadyErased: false, memoryId: 'm1', requestId: 'erase-req-1', completedAt: '2026-12-19T15:20:00.000Z' } })
  await h.act(button(h.tree(), '确认硬擦除（不可恢复）').props.onClick)
  assert.equal(fetches.length, 4); assert.equal(fetches[3].url, '/exp-ui/api/m4/memories/m1/erase/confirm'); assert.equal(fetches[3].method, 'POST'); assert.deepEqual(fetches[3].body, { eraseToken: 'tok-123', confirm: true }); assert.equal('userId' in fetches[3].body, false)
  assert.equal(routes.length, 0, '没有多余请求')
  tree = h.tree(); text = textOf(tree); assert.ok(text.includes('服务已确认完成硬擦除（erased=true）')); assert.ok(text.includes('目标记忆已从当前列表移除')); assert.equal(findAll(tree, (n) => n.props && n.props.key === 'memory-m1').length, 0); assert.equal(text.includes('用户喜欢黑咖啡。'), false)
  h.unmount()
})

await check('VM 错误路径：版本冲突中文可读且不假成功；预览失败显示尚未擦除且确认不可用；失败不自动重试', async () => {
  fetches.length = 0; routes = []
  queueRoute(200, listPayload([memory1], null))
  const h = mount(mh.MemoryManager); await h.settle()
  // 解除保护服务端 409 版本冲突：不得乐观改 UI
  await h.act(button(h.tree(), '解除保护…').props.onClick)
  queueRoute(409, { ok: false, error: { code: 'M4_VERSION_CONFLICT', message: 'internal sqlite at C:/secret/profile' } })
  await h.act(button(h.tree(), '确认解除保护').props.onClick)
  let text = textOf(h.tree()); assert.ok(text.includes('记忆版本已变化')); assert.equal(text.includes('secret'), false); assert.equal(text.includes('sqlite'), false); assert.ok(text.includes('永久保护中（pinned）')); assert.equal(findAll(h.tree(), (n) => n.props && n.props.key === 'memory-m1')[0].props['data-hidden'], undefined)
  assert.equal(fetches.length, 2, '失败后不得自动重试')
  await h.act(button(h.tree(), '取消，保留保护').props.onClick)
  // 硬擦除预览失败（503）：仅提示错误，尚未擦除，不出现可确认结果
  queueRoute(503, { ok: false, error: { code: 'M4_UNAVAILABLE', message: 'internal stack C:/secret' } })
  await h.act(findButtons(h.tree()).find((b) => textOf(b) === '彻底删除…（不可恢复）').props.onClick)
  assert.equal(fetches.length, 3, '预览失败不得自动重试或发 confirm')
  text = textOf(h.tree()); assert.ok(text.includes('保护记忆服务暂不可用')); assert.equal(text.includes('secret'), false); assert.ok(text.includes('未执行擦除') || text.includes('尚未执行擦除')); const unavailableConfirm = button(h.tree(), '确认硬擦除（不可恢复）'); assert.ok(!unavailableConfirm || unavailableConfirm.props.disabled === true, '无有效预览时确认按钮不可用或不存在')
  const close = button(h.tree(), '取消，尚未擦除'); assert.ok(close); await h.act(close.props.onClick)
  h.unmount()
})

console.log('\nm4-memory-ui: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
