/**
 * v1.4 轻量输入区 UI：VM 载入真实构建产物 client.js，使用自建最小 hooks 渲染器与假 fetch。
 * 覆盖自动软记忆的读取/纠错/两击彻底忘记、任务续接权威投影/显式结构化指令及不确定回执。
 * 不是真实宿主 GUI/E2E；不读写真实 .exp、profile、不调模型。纯合成假回执。
 * Run: node ui/tests/m4-v14-ui.test.mjs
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
function queueFailure(error) { routes.push({ throw: error }) }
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
    if (route.throw) throw route.throw
    return { ok: route.status >= 200 && route.status < 300, status: route.status, json: async () => route.body }
  },
  navigator: {}, URL, URLSearchParams, AbortController, console, setTimeout, clearTimeout,
}
vm.createContext(sandbox)
new vm.Script(fs.readFileSync(path.join(root, 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(sandbox)
const mod = moduleConfig.factory((name) => { if (name === 'react') return hookRuntime.useReact; if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return primitives; throw new Error('unexpected require: ' + name) })
const mh = mod.__m4MemoryTest
assert.ok(mh && mh.MemoryManager && mh.MemoryManager.__v14, 'MemoryManager.__v14 should be exported through unchanged entry')
const m = mh.MemoryManager.__v14
for (const key of ['SoftMemoryManager', 'TaskContinuityManager', 'composerTaskDirectiveFrom', 'composerTaskReceiptFrom', 'composerSoftMemoryEditReceipt', 'composerSoftMemoryPreviewFrom']) assert.equal(typeof m[key], 'function', 'missing __v14 export ' + key)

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
function byId(tree, id) { return findAll(tree, (n) => n.props && n.props.id === id)[0] }
function region(tree, id) { return findAll(tree, (n) => n.props && n.props.id === id)[0] }
function throwsCode(fn, code) { assert.throws(fn, (error) => !!error && error.code === code) }
const plain = (value) => JSON.parse(JSON.stringify(value))

function mount(Component, props = {}) {
  hookRuntime.states = []; hookRuntime.refs = []; hookRuntime.effects = []; hookRuntime.pendingEffects = []; hookRuntime.dirty = false
  let pending
  function render() {
    hookRuntime.si = 0; hookRuntime.ri = 0; hookRuntime.ei = 0; hookRuntime.dirty = false; hookRuntime.pendingEffects = []
    pending = Component(props)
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
    for (let i = 0; i < 40; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      if (hookRuntime.dirty) { snapshot = render(); runEffects() }
    }
    if (hookRuntime.dirty) { snapshot = render(); runEffects() }
  }
  async function act(fn) { const result = fn(); if (result && typeof result.then === 'function') await result; await settle() }
  return { tree: () => deepRender(snapshot), raw: () => snapshot, act, settle, unmount() { for (const e of hookRuntime.effects) { if (e && typeof e.cleanup === 'function') { try { e.cleanup() } catch {} } } } }
}
function resetTransport() { fetches.length = 0; routes = [] }
const ok = (data) => [200, { ok: true, data }]
const apiError = (status, code, message) => [status, { ok: false, error: { code, message } }]
const softBase = () => ({ id: 'soft1', type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, version: '2', text: '用户偏好用简洁表格汇报。', pinned: false, source: 'model_recorded', soft: { automatic: true, soft: true, isRule: false, verified: false, confidence: 0.86, confidenceMeaning: '模型对提取结果的自我评估，不是事实核验', correctedByUser: false, mayBeOutdated: true, canCorrect: true, canForget: true, source: 'model_recorded', why: '用户表达了汇报偏好', guidance: { correct: '可以随时由你改写', forget: '忘记后不再检索，且不可恢复' } } })

await check('源码边界：新面板只在官方 dock 内默认收起，仍无 DOM 注入、模态、宿主草稿写入或额外 fetch', () => {
  for (const forbidden of ['document.querySelector', 'document.createElement', 'innerHTML', 'dangerouslySetInnerHTML', 'window.confirm', 'window.prompt', 'window.alert', 'localStorage', 'sessionStorage', 'dispatchEvent', 'new KeyboardEvent', 'persistDraft', 'actions.submit', '.submit()']) assert.equal(source93.includes(forbidden), false, '不应出现 ' + forbidden)
  assert.equal((source93.match(/\.setDraft\(/g) || []).length, 2, '两个新面板不写回宿主草稿')
  assert.equal((source93.match(/fetch\(/g) || []).length, 1, '请求统一走 composerRequest')
  assert.equal(source93.slice(source93.indexOf('function SoftMemoryManager')).includes('setDraft('), false)
  assert.equal(source93.slice(source93.indexOf('function SoftMemoryManager')).includes('actions.submit'), false)
  assert.ok(source95.includes("ctx.slots.inject('conversation.composer.dock'") && source95.includes("id: 'engram-composer-assist'"))
  assert.equal(source95.includes('SoftMemoryManager'), false, '不改固定入口：新组件通过 MemoryManager.__v14 取自构建产物')
  for (const marker of ['eng-ca-soft-memory-manager', 'eng-ca-task-continuity-manager', '自动软记忆（普通检索）', '任务续接（服务端权威投影）', 'MemoryManager.__v14 = Object.freeze']) assert.ok(source93.includes(marker), 'missing marker ' + marker)
})

await check('默认收起：ComposerAssist 工具栏出现两个新 quiet 按钮，aria-expanded=false，不提前渲染面板、不发请求', () => {
  resetTransport()
  hookRuntime.states = []; hookRuntime.refs = []; hookRuntime.effects = []; hookRuntime.pendingEffects = []; hookRuntime.dirty = false; hookRuntime.si = 0; hookRuntime.ri = 0; hookRuntime.ei = 0
  const tree = deepRender(React.createElement(mod.ComposerAssist, { sessionId: 's1', inputActions: { setDraft() {} }, useInput: () => ({ draft: '普通草稿', draftRev: 2, phase: 'plain' }) }))
  const softBtn = button(tree, '自动软记忆（普通）'); const taskBtn = button(tree, '任务续接')
  assert.ok(softBtn && taskBtn)
  for (const b of [softBtn, taskBtn]) { assert.equal(b.props.type, 'button'); assert.equal(b.props.disabled, false); assert.equal(b.props['aria-expanded'], false) }
  assert.equal(softBtn.props['aria-controls'], 'eng-ca-soft-memory-manager'); assert.equal(taskBtn.props['aria-controls'], 'eng-ca-task-continuity-manager')
  const text = serialize(tree)
  assert.equal(text.includes('eng-ca-soft-memory-manager') && text.includes('自动软记忆（普通检索）管理'), false)
  assert.equal(text.includes('任务续接（结构化权威投影）管理'), false)
  assert.equal(fetches.length, 0, '默认只显示入口，不后台读取或发送')
  assert.ok(button(tree, 'AI 优化提示词') && button(tree, '永久记住（规则）') && button(tree, '保护记忆（普通）'), '旧工具栏仍保留')
})

await check('纯函数：错误脱敏与不确定分类、编辑/回执校验，模型自评置信度不冒充事实核验', () => {
  assert.match(m.composerV14ErrorText({ code: 'M4_SOFT_MEMORY_PROTECTED', message: 'secret sqlite path' }), /保护状态.*不能在这里当作普通软记忆/)
  assert.equal(m.composerV14ErrorText({ code: 'M4_SOFT_MEMORY_PROTECTED', message: 'secret sqlite path' }).includes('secret'), false)
  assert.equal(m.composerV14ErrorText({ code: 'UNEXPECTED_PRIVATE', message: 'secret stack' }, '固定兜底'), '固定兜底')
  for (const code of ['timeout', 'network', 'M4_BAD_RECEIPT', 'M4_VERSION_NOT_ADVANCED', 'M4_ERASE_NOT_CONFIRMED']) assert.equal(m.composerV14Ambiguous({ code }), true, code)
  for (const code of ['M4_VERSION_CONFLICT', 'M4_SOFT_MEMORY_PROTECTED', 'M4_UNAVAILABLE']) assert.equal(m.composerV14Ambiguous({ code }), false, code)
  const item = softBase()
  assert.match(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '2', text: '  用户偏好用简洁表格汇报。 ' }, [item]), /实际改写/)
  assert.match(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '1', text: '新文本' }, [item]), /版本.*不一致/)
  assert.match(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '2', text: '   ' }, [item]), /空文本/)
  assert.match(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '2', text: '字'.repeat(8001) }, [item]), /8000/)
  assert.equal(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '2', text: '  新文本  ' }, [item]), '')
  assert.match(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '2', text: '新文本' }, [{ ...item, pinned: true }]), /不可改写/)
  assert.match(m.composerSoftMemoryEditProblem({ id: 'soft1', baseVersion: '2', text: '新文本' }, [{ ...item, soft: { ...item.soft, canCorrect: false } }]), /不可改写/)
  const editedText = '用表格汇报进展。'
  const goodEdit = { ...item, version: '3', text: editedText, soft: { ...item.soft, correctedByUser: true } }
  assert.equal(m.composerSoftMemoryEditReceipt(goodEdit, 'soft1', '2', editedText), goodEdit)
  throwsCode(() => m.composerSoftMemoryEditReceipt({ ...goodEdit, version: '2' }, 'soft1', '2', editedText), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryEditReceipt({ ...goodEdit, soft: { ...goodEdit.soft, correctedByUser: false } }, 'soft1', '2', editedText), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryEditReceipt({ ...goodEdit, id: 'other' }, 'soft1', '2', editedText), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryEditReceipt({ ...goodEdit, pinned: true }, 'soft1', '2', editedText), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryEditReceipt({ ...goodEdit, text: '不同文本' }, 'soft1', '2', editedText), 'M4_BAD_RECEIPT')
  const preview = { memoryId: 'soft1', eraseToken: 'opaque', irreversible: true, pinned: false, impact: ['永久擦除'] }
  assert.equal(m.composerSoftMemoryPreviewFrom(preview, 'soft1'), preview)
  throwsCode(() => m.composerSoftMemoryPreviewFrom({ ...preview, eraseToken: '' }, 'soft1'), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryPreviewFrom({ ...preview, irreversible: false }, 'soft1'), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryPreviewFrom({ ...preview, pinned: true }, 'soft1'), 'M4_BAD_RECEIPT')
  throwsCode(() => m.composerSoftMemoryPreviewFrom({ ...preview, impact: [42] }, 'soft1'), 'M4_BAD_RECEIPT')
  assert.equal(m.composerSoftMemoryConfidenceText({ confidence: 0.86, confidenceMeaning: '自评' }), '0.86（自评）')
  assert.equal(m.composerSoftMemoryConfidenceText({ confidence: 0.86, confidenceMeaning: '自评', verified: true }).includes('verified'), false)
  assert.equal(m.composerSoftMemoryConfidenceText({ confidence: NaN }), '')
})

await check('纯函数：结构化任务指令只重建白名单字段并严格校验；不解析自然语言，客户端无请求标识伪造', () => {
  const br = String.fromCharCode(10)
  assert.deepEqual(plain(m.composerTaskDirectiveFrom({ type: 'start', goal: ' 交付轻量面板 ', steps: ' 检查一 ' + br + br + ' 检查二 ', blockers: ' 等待评审 ' + br })), { problem: '', directive: { type: 'start', goal: '交付轻量面板', steps: ['检查一', '检查二'], blockers: ['等待评审'] } })
  assert.deepEqual(m.composerTaskDirectiveFrom({ type: 'start', goal: '  ', steps: '', blockers: '' }).directive, null)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: '', steps: '', blockers: '' }).problem, /需要填写明确的目标/)
  assert.deepEqual(plain(m.composerTaskDirectiveFrom({ type: 'correct', goal: '', steps: ' ' + br + '新步骤', blockers: '' }).directive), { type: 'correct', steps: ['新步骤'] })
  assert.match(m.composerTaskDirectiveFrom({ type: 'correct', goal: '', steps: '', blockers: '   ' }).problem, /至少需要填写目标、步骤或阻塞项/)
  assert.match(m.composerTaskDirectiveFrom({ type: 'unknown', goal: 'x' }).problem, /受支持/)
  for (const type of ['continue', 'cancel', 'complete']) assert.deepEqual(plain(m.composerTaskDirectiveFrom({ type, goal: '任意文字', steps: '模型自述完成', blockers: 'x', evidence: [{ fake: true }] }).directive), { type }, type + ' 只提交 type')
  const tooMany = Array.from({ length: 65 }, (_, i) => 'step-' + i).join(br)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: 'x', steps: tooMany }).problem, /64/)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: 'x', steps: tooMany, blockers: tooMany }).problem, /步骤最多 64/)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: 'x', blockers: tooMany }).problem, /阻塞项最多 64/)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: 'x'.repeat(8001) }).problem, /8000/)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: 'x' + String.fromCharCode(0) }).problem, /空字符/)
  assert.match(m.composerTaskDirectiveFrom({ type: 'start', goal: 'x', steps: 's'.repeat(8001) }).problem, /8000/)
  const raw = { status: 'applied', idempotent: false, persisted: true, taskId: 'task-1', logSeq: 7, evidence: [{ fake: true }], actor: 'cannot-trust', requestId: 'client-forged' }
  const receipt = m.composerTaskReceiptFrom(raw)
  assert.deepEqual({ ...receipt }, { status: 'applied', idempotent: false, persisted: true, taskId: 'task-1', logSeq: 7 })
  assert.equal(JSON.stringify(receipt).includes('evidence'), false); assert.equal(JSON.stringify(receipt).includes('requestId'), false)
  assert.match(m.composerTaskReceiptText(receipt), /已应用（applied）.*以重新读取的服务端权威投影为准/)
  const idem = m.composerTaskReceiptFrom({ status: 'idempotent', idempotent: true, persisted: false, reason: 'task-completed', logSeq: 0 })
  assert.match(m.composerTaskReceiptText(idem), /幂等重放.*没有再次修改任务.*任务已完成/)
  const ignored = m.composerTaskReceiptFrom({ status: 'ignored', reason: 'no-active-task' })
  assert.match(m.composerTaskReceiptText(ignored), /未应用（ignored）.*当前没有可继续的活动任务.*不要当作成功/)
  assert.match(m.composerTaskReceiptText({ status: 'mystery' }), /无法识别.*不要假定/)
  for (const bad of [null, [], { status: 'ok' }, { status: 'applied', idempotent: 'yes' }, { status: 'applied', persisted: 1 }, { status: 'ignored', reason: 'Has Space' }, { status: 'applied', taskId: '' }, { status: 'applied', logSeq: -1 }, { status: 'applied', logSeq: 1.5 }]) throwsCode(() => m.composerTaskReceiptFrom(bad), 'M4_BAD_RECEIPT')
})

await check('软记忆列表：真实经会话查询读取，显示普通·非规则·非pin与模型未验证警示；坏条目整批拒绝、不渲染半可信项', async () => {
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const h = mount(m.SoftMemoryManager, { sessionId: 's 1/2' }); await h.settle()
  assert.equal(fetches.length, 1); assert.equal(fetches[0].url, '/exp-ui/api/m4/soft-memories?sessionId=s%201%2F2&limit=50'); assert.equal(fetches[0].method, 'GET')
  let tree = h.tree(); let text = textOf(tree)
  assert.ok(region(tree, 'eng-ca-soft-memory-manager')); assert.ok(text.includes('自动软记忆（普通检索）')); assert.ok(text.includes('不是规则，不是永久保护，也不是 pin'))
  assert.ok(text.includes('普通检索 · 非规则 · 非 pin')); assert.ok(text.includes('模型推断，尚未由你验证')); assert.ok(text.includes('用户偏好用简洁表格汇报。')); assert.ok(text.includes('模型自评置信度（不是事实核验）：0.86'))
  assert.ok(text.includes('模型给出的提取理由（未经验证）')); assert.ok(text.includes('服务端提示：这条自动软记忆可能已过时'))
  const card = findAll(tree, (n) => n.props && n.props.key === 'soft-memory-soft1')[0]; assert.ok(card); assert.equal(card.props['data-automatic'], 'true'); assert.equal(card.props['data-soft-memory'], 'true')
  assert.equal(button(card, '由我改写这条…').props.disabled, false); assert.equal(button(card, '忘记这条…（不可恢复）').props.disabled, false)
  h.unmount()
  resetTransport(); const legacy = { id: 'legacy1', type: 'fact', text: '旧普通记忆不应混入', pinned: true, version: '1', soft: null }
  queueRoute(...ok({ items: [softBase(), legacy], nextCursor: null }))
  const bad = mount(m.SoftMemoryManager, { sessionId: 's1' }); await bad.settle(); tree = bad.tree(); text = textOf(tree)
  assert.ok(text.includes('服务回执不完整或无法核对')); assert.equal(text.includes('用户偏好用简洁表格汇报。'), false, '校验失败时不得部分提交列表'); assert.equal(findAll(tree, (n) => n.props && n.props.key === 'soft-memory-soft1').length, 0)
  assert.equal(fetches.length, 1); bad.unmount()
})

await check('软记忆改写：空改/未改禁发；PATCH 仅带会话、基准版本与文本；成功替换为已由你改写的新版本，仍非规则', async () => {
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const h = mount(m.SoftMemoryManager, { sessionId: 's 1/2' }); await h.settle()
  assert.equal(button(h.tree(), '保存我的改写'), undefined, '编辑框默认不展开')
  await h.act(button(h.tree(), '由我改写这条…').props.onClick)
  let tree = h.tree(); let editor = byId(tree, 'eng-ca-soft-edit-0'); assert.ok(editor); let save = button(tree, '保存我的改写'); assert.ok(save); assert.equal(save.props.disabled, true); assert.ok(textOf(tree).includes('请先实际改写内容再保存'))
  const newText = '用表格汇报进展。'
  await h.act(() => editor.props.onChange({ target: { value: '  ' + newText + '  ' } }))
  tree = h.tree(); editor = byId(tree, 'eng-ca-soft-edit-0'); save = button(tree, '保存我的改写'); assert.equal(editor.props.value, '  ' + newText + '  '); assert.equal(save.props.disabled, false); assert.equal(fetches.length, 1, '编辑本地状态不发请求')
  const updated = { ...softBase(), version: '3', text: newText, soft: { ...softBase().soft, correctedByUser: true } }
  queueRoute(...ok(updated)); await h.act(save.props.onClick)
  assert.equal(fetches.length, 2); assert.equal(fetches[1].url, '/exp-ui/api/m4/soft-memories/soft1'); assert.equal(fetches[1].method, 'PATCH'); assert.deepEqual(fetches[1].body, { sessionId: 's 1/2', baseVersion: '2', text: newText }); assert.equal(fetches[1].signal instanceof AbortSignal, true)
  tree = h.tree(); const text = textOf(tree)
  assert.ok(text.includes('已由你改写（correctedByUser=true）')); assert.ok(text.includes('服务端确认这条自动软记忆已由你改写')); assert.ok(text.includes('它仍是普通检索软记忆，不会变成规则或永久保护'))
  assert.ok(text.includes(newText)); assert.ok(text.includes('当前版本：3')); assert.equal(text.includes('用户偏好用简洁表格汇报。'), false, '同 id 替换为新版本，不保留旧UI行'); assert.equal(byId(tree, 'eng-ca-soft-edit-0'), undefined)
  const card = findAll(tree, (n) => n.props && n.props.key === 'soft-memory-soft1')[0]; assert.equal(findButtons(card).some((b) => textOf(b).includes('永久保护') || textOf(b).includes('pin')), false, '操作后仍没有变成规则或pin的入口')
  h.unmount()
})

await check('软记忆冲突与不确定结果：版本冲突清旧稿不假成功；网络/坏回执保留列表、禁再次写入、仅刷新清未确认提示且不自动重试', async () => {
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const h = mount(m.SoftMemoryManager, { sessionId: 's-conflict' }); await h.settle()
  await h.act(button(h.tree(), '由我改写这条…').props.onClick); await h.act(() => byId(h.tree(), 'eng-ca-soft-edit-0').props.onChange({ target: { value: '新文本' } }))
  queueRoute(...apiError(409, 'M4_VERSION_CONFLICT', 'internal sqlite secret'))
  await h.act(button(h.tree(), '保存我的改写').props.onClick)
  let tree = h.tree(); let text = textOf(tree)
  assert.ok(text.includes('这条记忆的版本已经变化，旧稿未提交')); assert.equal(text.includes('internal sqlite secret'), false); assert.equal(byId(tree, 'eng-ca-soft-edit-0'), undefined); assert.ok(text.includes('用户偏好用简洁表格汇报。')); assert.ok(text.includes('当前版本：2')); assert.equal(fetches.length, 2); h.unmount()
  // 真实 API 在预检后仍可能收到内核 M4_MEMORY_VERSION_CONFLICT（并发写入/直接 facade）。同样必须清旧稿，不能落入泛化错误或误标未知结果。
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const realConflict = mount(m.SoftMemoryManager, { sessionId: 's-real-conflict' }); await realConflict.settle()
  await realConflict.act(button(realConflict.tree(), '由我改写这条…').props.onClick); await realConflict.act(() => byId(realConflict.tree(), 'eng-ca-soft-edit-0').props.onChange({ target: { value: '并发下的新文本' } }))
  queueRoute(...apiError(409, 'M4_MEMORY_VERSION_CONFLICT', 'internal sqlite secret'))
  await realConflict.act(button(realConflict.tree(), '保存我的改写').props.onClick)
  tree = realConflict.tree(); text = textOf(tree)
  assert.ok(text.includes('这条记忆的版本已经变化，旧稿未提交')); assert.equal(text.includes('internal sqlite secret'), false); assert.equal(byId(tree, 'eng-ca-soft-edit-0'), undefined); assert.ok(text.includes('用户偏好用简洁表格汇报。')); assert.ok(text.includes('当前版本：2')); assert.equal(fetches.length, 2); assert.equal(findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert').length, 0, '明确409冲突不是未知结果，不得锁死为未知状态'); realConflict.unmount()
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const u = mount(m.SoftMemoryManager, { sessionId: 's-unknown' }); await u.settle()
  await u.act(button(u.tree(), '由我改写这条…').props.onClick); await u.act(() => byId(u.tree(), 'eng-ca-soft-edit-0').props.onChange({ target: { value: '无法确认的改稿' } }))
  queueFailure(new Error('offline private socket detail')); await u.act(button(u.tree(), '保存我的改写').props.onClick)
  tree = u.tree(); text = textOf(tree)
  const danger = findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert')[0]; assert.ok(danger, '必须显示不确定/未确认告警'); assert.equal(text.includes('offline private socket detail'), false)
  assert.ok(text.includes('用户偏好用简洁表格汇报。'), '结果未知时不能乐观替换或移除'); assert.equal(byId(u.tree(), 'eng-ca-soft-edit-0').props.disabled, true)
  assert.equal(button(tree, '正在改写…').props.disabled, true, '未知结果时原编辑保留：改写入口禁用' ); assert.equal(byId(tree, 'eng-ca-soft-edit-0').props.disabled, true); assert.equal(button(tree, '忘记这条…（不可恢复）').props.disabled, true)
  assert.equal(fetches.length, 2, '未知结果不自动重试写入'); await new Promise((resolve) => setImmediate(resolve)); assert.equal(fetches.length, 2)
  queueRoute(...ok({ items: [softBase()], nextCursor: null })); await u.act(button(tree, '刷新自动软记忆').props.onClick)
  tree = u.tree(); assert.equal(findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert').length, 0); assert.equal(button(tree, '由我改写这条…').props.disabled, false); assert.equal(fetches.length, 3); assert.equal(fetches[2].method, 'GET'); assert.ok(textOf(tree).includes('列表已重新从服务端读取'))
  u.unmount()
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const b = mount(m.SoftMemoryManager, { sessionId: 's-badreceipt' }); await b.settle()
  await b.act(button(b.tree(), '由我改写这条…').props.onClick); await b.act(() => byId(b.tree(), 'eng-ca-soft-edit-0').props.onChange({ target: { value: '改稿' } }))
  queueRoute(...ok({ ...softBase(), version: '3', text: '改稿', soft: { ...softBase().soft, correctedByUser: false } })); await b.act(button(b.tree(), '保存我的改写').props.onClick)
  tree = b.tree(); assert.ok(findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert').length === 1); assert.ok(textOf(tree).includes('用户偏好用简洁表格汇报。')); assert.equal(byId(tree, 'eng-ca-soft-edit-0').props.disabled, true); assert.equal(fetches.length, 2); b.unmount()
})

await check('彻底忘记（真实两击）：预览只读且不泄漏一次性凭据，取消/未确认不发擦除，第二次明确确认成功仅移除同 id', async () => {
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const h = mount(m.SoftMemoryManager, { sessionId: 's-forget' }); await h.settle()
  const preview = { memoryId: 'soft1', eraseToken: 'OPAQUE_ONE_TIME_SECRET', irreversible: true, pinned: false, impact: ['该条自动软记忆将从普通检索中永久擦除。', '旧版本与派生信息不会恢复。'], baseVersion: '2', expiresAt: '2026-12-21T00:00:00.000Z' }
  queueRoute(...ok(preview)); await h.act(button(h.tree(), '忘记这条…（不可恢复）').props.onClick)
  let tree = h.tree(); let text = textOf(tree)
  assert.equal(fetches.length, 2); assert.equal(fetches[1].url, '/exp-ui/api/m4/soft-memories/soft1/forget/preview'); assert.equal(fetches[1].method, 'POST'); assert.deepEqual(fetches[1].body, { sessionId: 's-forget' }); assert.equal(fetches[1].signal instanceof AbortSignal, true)
  assert.ok(text.includes('彻底忘记确认：不可恢复')); assert.ok(text.includes('当前仅显示服务端影响预览，尚未擦除')); assert.ok(text.includes('该条自动软记忆将从普通检索中永久擦除。')); assert.ok(text.includes('预览绑定版本：2'))
  assert.equal(serialize(tree).includes('OPAQUE_ONE_TIME_SECRET'), false, '预览凭据仅保存在组件内部，不渲染为文本/属性'); assert.equal(serialize(h.raw()).includes('OPAQUE_ONE_TIME_SECRET') && text.includes('OPAQUE_ONE_TIME_SECRET'), false)
  let confirmBtn = button(tree, '确认彻底忘记（不可恢复）'); assert.ok(confirmBtn); assert.equal(confirmBtn.props.disabled, false); assert.equal(confirmBtn.props['data-kind'], 'danger')
  await h.act(button(tree, '取消，尚未擦除').props.onClick)
  tree = h.tree(); assert.equal(button(tree, '确认彻底忘记（不可恢复）'), undefined); assert.equal(fetches.length, 2, '取消预览不调用 confirm'); assert.equal(textOf(tree).includes('用户偏好用简洁表格汇报。'), true)
  queueRoute(...ok({ ...preview, eraseToken: 'OPAQUE_SECOND_PREVIEW' })); await h.act(button(tree, '忘记这条…（不可恢复）').props.onClick)
  tree = h.tree(); assert.equal(fetches.length, 3); assert.equal(serialize(tree).includes('OPAQUE_SECOND_PREVIEW'), false)
  queueRoute(...ok({ memoryId: 'soft1', erased: true, alreadyErased: false })); await h.act(button(tree, '确认彻底忘记（不可恢复）').props.onClick)
  assert.equal(fetches.length, 4); assert.equal(fetches[3].url, '/exp-ui/api/m4/memories/soft1/erase/confirm'); assert.equal(fetches[3].method, 'POST'); assert.deepEqual(fetches[3].body, { eraseToken: 'OPAQUE_SECOND_PREVIEW', confirm: true }); assert.equal(fetches[3].signal instanceof AbortSignal, true)
  tree = h.tree(); text = textOf(tree)
  assert.ok(text.includes('服务端回执确认已彻底忘记这条自动软记忆（erased=true）')); assert.ok(text.includes('这是永久擦除，不可恢复')); assert.equal(findAll(tree, (n) => n.props && n.props.key === 'soft-memory-soft1').length, 0); assert.equal(text.includes('用户偏好用简洁表格汇报。'), false); assert.equal(button(tree, '确认彻底忘记（不可恢复）'), undefined)
  h.unmount()
})

await check('彻底忘记失败/未确认：回执未确认擦除时保留原记录并禁止再写，不误报成功；刷新后仍以服务端列表为准', async () => {
  resetTransport(); queueRoute(...ok({ items: [softBase()], nextCursor: null }))
  const h = mount(m.SoftMemoryManager, { sessionId: 's-erase-unknown' }); await h.settle()
  const preview = { memoryId: 'soft1', eraseToken: 'OPAQUE_THIRD', irreversible: true, pinned: false, impact: ['永久擦除'], baseVersion: '2' }
  queueRoute(...ok(preview)); await h.act(button(h.tree(), '忘记这条…（不可恢复）').props.onClick)
  queueRoute(...ok({ memoryId: 'soft1', erased: false })); await h.act(button(h.tree(), '确认彻底忘记（不可恢复）').props.onClick)
  let tree = h.tree(); let text = textOf(tree)
  assert.equal(fetches.length, 3); assert.ok(text.includes('服务未确认已彻底擦除；不要假定记忆已删除，请刷新核对后重试')); assert.equal(text.includes('服务端回执确认已彻底忘记'), false); assert.equal(findAll(tree, (n) => n.props && n.props.key === 'soft-memory-soft1').length, 1); assert.ok(text.includes('用户偏好用简洁表格汇报。'))
  assert.equal(button(tree, '由我改写这条…').props.disabled, true); assert.equal(button(tree, '忘记这条…（不可恢复）').props.disabled, true); assert.equal(fetches.length, 3, '未确认不自动重试')
  queueRoute(...ok({ items: [softBase()], nextCursor: null })); await h.act(button(tree, '刷新自动软记忆').props.onClick)
  tree = h.tree(); assert.ok(textOf(tree).includes('用户偏好用简洁表格汇报。')); assert.equal(findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert').length, 0); assert.equal(button(tree, '由我改写这条…').props.disabled, false); assert.equal(fetches.length, 4); assert.equal(fetches[3].method, 'GET'); h.unmount()
})

const activeProjection = (over = {}) => ({ version: 'task-continuity-view-v1', status: 'active', scope: { kind: 'workspace', key: 's-1' }, ttlMs: 3600000, evaluatedAt: '2026-12-20T23:00:00.000Z', task: { taskId: 'task-1', status: 'active', goal: '实现并验证轻量任务面板', goalVersion: 2, generation: 1, progress: { totalSteps: 2, verifiedStepCount: 1, pendingStepCount: 1, verifiedSteps: [{ id: 'step-1', text: '只显示服务端已验证步骤', verifiedAt: '2026-12-20T22:59:00.000Z', evidenceIds: ['ev-real-1'] }] }, nextSteps: [{ id: 'step-2', text: '仍等待服务端验证', requires: { kind: 'file', path: 'ui/a.js', sha256: 'abc123' } }], blockers: ['等待独立评审'], deliverables: [{ kind: 'file', path: 'ui/a.js', sha256: 'deadbeef' }], verifiedChecks: [{ name: 'UI 回归', passed: true, exitCode: 0, verifiedAt: '2026-12-20T22:58:00.000Z', evidenceIds: ['ev-real-1'] }], lastActivityAt: '2026-12-20T22:59:00.000Z', expiresAt: '2026-12-20T23:30:00.000Z', assistantClaims: [{ text: '模型自称已完成全部任务', status: 'done' }] }, ...over })

await check('任务权威投影：只展示服务端 reducer 的已验证/待验证/阻塞/交付物，不读取模型自述；表单默认收起，先从会话查询', async () => {
  resetTransport(); queueRoute(...ok(activeProjection()))
  const h = mount(m.TaskContinuityManager, { sessionId: 's 1/2' }); await h.settle()
  assert.equal(fetches.length, 1); assert.equal(fetches[0].url, '/exp-ui/api/m4/task-continuity?sessionId=s%201%2F2'); assert.equal(fetches[0].method, 'GET')
  let tree = h.tree(); let text = textOf(tree)
  assert.ok(region(tree, 'eng-ca-task-continuity-manager')); assert.ok(text.includes('任务续接（服务端权威投影）')); assert.ok(text.includes('服务端权威投影：活动任务')); assert.ok(text.includes('实现并验证轻量任务面板'))
  assert.ok(text.includes('已验证 1 / 共 2 条；待验证 1 条')); assert.ok(text.includes('已验证步骤（服务端证据）')); assert.ok(text.includes('只显示服务端已验证步骤 · verifiedAt=2026-12-20T22:59:00.000Z · evidenceIds=ev-real-1'))
  assert.ok(text.includes('下一步（待完成，并非已验证）')); assert.ok(text.includes('仍等待服务端验证 · 服务端验证要求：kind=file；path=ui/a.js；sha256=abc123'))
  assert.ok(text.includes('阻塞项（服务端权威状态）') && text.includes('等待独立评审')); assert.ok(text.includes('已验证交付物（服务端证据）') && text.includes('文件：ui/a.js · sha256=deadbeef')); assert.ok(text.includes('已验证检查（服务端证据）') && text.includes('UI 回归 · passed=true · exitCode=0') && text.includes('evidence=ev-real-1'))
  assert.equal(text.includes('模型自称已完成全部任务'), false, '不能把助手自述当进度'); assert.equal(text.includes('已完成全部任务'), false)
  assert.equal(findAll(tree, (n) => n.type === 'select').length, 0, '默认不展开结构化表单'); assert.equal(findAll(tree, (n) => n.type === 'textarea' || n.type === 'input').length, 0); assert.ok(button(tree, '填写结构化任务指令…')); assert.equal(fetches.length, 1, '只读初始投影，不提交任何指令'); h.unmount()
  resetTransport(); queueRoute(...ok({ version: 'task-continuity-view-v1', status: 'none', task: null, reason: 'no-task', ttlMs: 3600000, evaluatedAt: '2026-12-20T23:00:00.000Z' }))
  const n = mount(m.TaskContinuityManager, { sessionId: 's-none' }); await n.settle(); tree = n.tree(); text = textOf(tree)
  assert.ok(text.includes('服务端权威投影：当前没有活动任务')); assert.ok(text.includes('当前作用域尚未登记活动任务（no-task）')); assert.equal(findAll(tree, (n) => n.props && n.props['data-task-status'] === 'none').length, 1); assert.equal(fetches.length, 1); n.unmount()
})

await check('任务新建：显式填写并点击才提交合法指令；服务端 applied 后自动重读权威投影，不拿表单或模型自述伪造进度', async () => {
  resetTransport(); queueRoute(...ok(activeProjection()))
  const h = mount(m.TaskContinuityManager, { sessionId: 's 1/2' }); await h.settle()
  await h.act(button(h.tree(), '填写结构化任务指令…').props.onClick)
  let tree = h.tree(); let select = findAll(tree, (n) => n.type === 'select')[0]; assert.ok(select); assert.equal(select.props.value, 'start'); assert.equal(typeof select.props.onChange, 'function')
  let submit = button(tree, '提交结构化任务指令'); assert.ok(submit); assert.equal(submit.props.disabled, true, '空目标 start 不提交'); assert.ok(textOf(tree).includes('开始任务需要填写明确的目标')); assert.equal(fetches.length, 1)
  const br = String.fromCharCode(10)
  await h.act(() => byId(h.tree(), 'eng-ca-task-goal').props.onChange({ target: { value: ' 交付轻量面板 ' } }))
  assert.equal(button(h.tree(), '提交结构化任务指令').props.disabled, false, 'start 只需目标即可提交；步骤与阻塞项可选');
  await h.act(() => byId(h.tree(), 'eng-ca-task-steps').props.onChange({ target: { value: ' 检查一 ' + br + br + ' 检查二 ' } }))
  await h.act(() => byId(h.tree(), 'eng-ca-task-blockers').props.onChange({ target: { value: ' 等待审查 ' + br } }))
  tree = h.tree(); submit = button(tree, '提交结构化任务指令'); assert.equal(submit.props.disabled, false); assert.equal(fetches.length, 1, '输入过程不发请求')
  const after = activeProjection({ task: { ...activeProjection().task, taskId: 'task-2', goal: '交付轻量面板', goalVersion: 1, generation: 1, progress: { totalSteps: 2, verifiedStepCount: 0, pendingStepCount: 2, verifiedSteps: [] }, nextSteps: [{ id: 'new-1', text: '检查一', requires: { kind: 'manual' } }, { id: 'new-2', text: '检查二' }], blockers: ['等待审查'], deliverables: [], verifiedChecks: [], lastActivityAt: '2026-12-20T23:05:00.000Z' } })
  queueRoute(...ok({ status: 'applied', idempotent: false, persisted: true, taskId: 'task-2', logSeq: 42 })); queueRoute(...ok(after))
  await h.act(submit.props.onClick)
  assert.equal(fetches.length, 3, 'POST 后必须 GET 重读权威投影')
  assert.equal(fetches[1].url, '/exp-ui/api/m4/task-continuity/directives'); assert.equal(fetches[1].method, 'POST'); assert.deepEqual(Object.keys(fetches[1].body).sort(), ['directive', 'requestId', 'sessionId']); assert.match(fetches[1].body.requestId, /^v14task-[a-z0-9-]+$/); assert.deepEqual({ ...fetches[1].body, requestId: '<host-key>' }, { sessionId: 's 1/2', requestId: '<host-key>', directive: { type: 'start', goal: '交付轻量面板', steps: ['检查一', '检查二'], blockers: ['等待审查'] } }); assert.equal(fetches[1].signal instanceof AbortSignal, true)
  assert.equal(fetches[2].url, '/exp-ui/api/m4/task-continuity?sessionId=s%201%2F2'); assert.equal(fetches[2].method, 'GET')
  tree = h.tree(); const text = textOf(tree); const receipt = findAll(tree, (n) => n.props && n.props['data-receipt-status'] === 'applied')[0]
  assert.ok(receipt); assert.ok(textOf(receipt).includes('服务端回执：已应用（applied）')); assert.ok(textOf(receipt).includes('任务标识：task-2')); assert.ok(textOf(receipt).includes('服务端日志序号：42'))
  assert.ok(text.includes('交付轻量面板')); assert.ok(text.includes('检查一') && text.includes('检查二')); assert.ok(text.includes('已验证 0 / 共 2 条；待验证 2 条')); assert.ok(text.includes('目前没有经服务端 reducer 证据验证通过的步骤。')); assert.ok(text.includes('下一步（待完成，并非已验证）')); assert.equal(text.includes('模型自称已完成全部任务'), false); assert.equal(findAll(tree, (n) => n.type === 'select').length, 0, 'applied 后清空并收起表单'); assert.equal(button(tree, '提交结构化任务指令'), undefined)
  h.unmount()
})

await check('任务 ignored/idempotent：显式继续仅发 type；ignored 展示未应用与原因且不伪装成功；幂等重放不重复修改', async () => {
  resetTransport(); const none = { version: 'task-continuity-view-v1', status: 'none', task: null, reason: 'no-task', ttlMs: 3600000, evaluatedAt: '2026-12-20T23:00:00.000Z' }
  queueRoute(...ok(none)); const h = mount(m.TaskContinuityManager, { sessionId: 'sess-ignore' }); await h.settle()
  await h.act(button(h.tree(), '填写结构化任务指令…').props.onClick)
  await h.act(() => findAll(h.tree(), (n) => n.type === 'select')[0].props.onChange({ target: { value: 'continue' } }))
  let tree = h.tree(); let text = textOf(tree); assert.equal(findAll(tree, (n) => n.type === 'input' || n.type === 'textarea').length, 0, 'continue 不展示目标/步骤/阻塞字段'); assert.ok(text.includes('仅提交 { type: "continue" }') && text.includes('不会携带目标、步骤或伪造进度'))
  assert.equal(button(tree, '提交结构化任务指令').props.disabled, false)
  queueRoute(...ok({ status: 'ignored', reason: 'no-active-task' })); queueRoute(...ok(none)); await h.act(button(tree, '提交结构化任务指令').props.onClick)
  assert.equal(fetches.length, 3); assert.match(fetches[1].body.requestId, /^v14task-[a-z0-9-]+$/); assert.deepEqual({ ...fetches[1].body, requestId: '<host-key>' }, { sessionId: 'sess-ignore', requestId: '<host-key>', directive: { type: 'continue' } }); assert.equal(fetches[2].method, 'GET')
  tree = h.tree(); text = textOf(tree); const ignored = findAll(tree, (n) => n.props && n.props['data-receipt-status'] === 'ignored')[0]; assert.ok(ignored); assert.ok(ignored.props.className.includes('eng-ca-warn')); assert.ok(textOf(ignored).includes('未应用（ignored）') && textOf(ignored).includes('当前没有可继续的活动任务') && textOf(ignored).includes('不要当作成功')); assert.ok(text.includes('服务端权威投影：当前没有活动任务')); assert.ok(findAll(tree, (n) => n.type === 'select').length === 1, 'ignored 不清空表单、不假装提交成功'); assert.equal(button(tree, '提交结构化任务指令').props.disabled, false); h.unmount()
  resetTransport(); queueRoute(...ok(none)); const q = mount(m.TaskContinuityManager, { sessionId: 'sess-idem' }); await q.settle()
  await q.act(button(q.tree(), '填写结构化任务指令…').props.onClick); await q.act(() => findAll(q.tree(), (n) => n.type === 'select')[0].props.onChange({ target: { value: 'complete' } }))
  queueRoute(...ok({ status: 'idempotent', idempotent: true, persisted: false, reason: 'task-completed', logSeq: 0 })); queueRoute(...ok({ ...none, reason: 'task-completed' })); await q.act(button(q.tree(), '提交结构化任务指令').props.onClick)
  assert.equal(fetches.length, 3); assert.match(fetches[1].body.requestId, /^v14task-[a-z0-9-]+$/); assert.deepEqual({ ...fetches[1].body, requestId: '<host-key>' }, { sessionId: 'sess-idem', requestId: '<host-key>', directive: { type: 'complete' } }); assert.equal(fetches[2].method, 'GET'); tree = q.tree(); text = textOf(tree); const idem = findAll(tree, (n) => n.props && n.props['data-receipt-status'] === 'idempotent')[0]; assert.ok(idem); assert.ok(textOf(idem).includes('幂等重放（idempotent=true），没有再次修改任务')); assert.ok(textOf(idem).includes('原处理原因：任务已完成')); assert.ok(text.includes('服务端日志序号：0')); assert.equal(findAll(tree, (n) => n.type === 'select').length, 0, 'idempotent 也不重复提交、收起原表单'); q.unmount()
})

await check('任务不确定结果与服务端错误：网络/坏回执不乐观报成功，未知期间禁提交且不自动重试；刷新恢复，已知错误脱敏', async () => {
  resetTransport(); const none = { version: 'task-continuity-view-v1', status: 'none', task: null, reason: 'no-task', ttlMs: 3600000, evaluatedAt: '2026-12-20T23:00:00.000Z' }
  queueRoute(...ok(none)); const h = mount(m.TaskContinuityManager, { sessionId: 'sess-net' }); await h.settle(); await h.act(button(h.tree(), '填写结构化任务指令…').props.onClick); await h.act(() => findAll(h.tree(), (n) => n.type === 'select')[0].props.onChange({ target: { value: 'cancel' } }))
  queueFailure(new Error('socket-private-detail')); await h.act(button(h.tree(), '提交结构化任务指令').props.onClick)
  let tree = h.tree(); let text = textOf(tree); let danger = findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert')[0]; assert.ok(danger); assert.ok(text.includes('服务端可能已应用，也可能尚未应用')); assert.equal(text.includes('socket-private-detail'), false); assert.equal(findAll(tree, (n) => n.props && n.props['data-receipt-status']).length, 0); assert.equal(button(tree, '提交结构化任务指令').props.disabled, true); assert.equal(fetches.length, 2); await new Promise((resolve) => setImmediate(resolve)); assert.equal(fetches.length, 2, '未知结果不自动重试'); assert.ok(button(tree, '填写结构化任务指令…') === undefined)
  queueRoute(...ok(none)); await h.act(button(tree, '刷新任务状态').props.onClick)
  tree = h.tree(); assert.equal(findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert').length, 0); assert.ok(textOf(tree).includes('已重新读取服务端权威任务状态')); assert.equal(findAll(tree, (n) => n.type === 'select').length, 1, '表单保留但恢复可操作'); assert.equal(button(tree, '提交结构化任务指令').props.disabled, false); assert.equal(fetches.length, 3)
  queueRoute(...apiError(409, 'TASK_CONTINUITY_IDEMPOTENCY_CONFLICT', 'raw sqlite secret-stack')); await h.act(button(tree, '提交结构化任务指令').props.onClick)
  tree = h.tree(); text = textOf(tree); let err = findAll(tree, (n) => n.props && n.props.className === 'eng-ca-error' && n.props.role === 'alert')[0]; assert.ok(err); assert.ok(textOf(err).includes('本次未应用，请刷新状态后核对，不要直接重复提交')); assert.equal(text.includes('secret-stack'), false); assert.equal(text.includes('raw sqlite'), false); assert.equal(findAll(tree, (n) => n.props && n.props['data-receipt-status']).length, 0); assert.equal(fetches.length, 4); h.unmount()
  resetTransport(); queueRoute(...ok(none)); const b = mount(m.TaskContinuityManager, { sessionId: 'sess-bad-task-receipt' }); await b.settle(); await b.act(button(b.tree(), '填写结构化任务指令…').props.onClick); await b.act(() => findAll(b.tree(), (n) => n.type === 'select')[0].props.onChange({ target: { value: 'cancel' } })); queueRoute(...ok({ status: 'queued', pretendSuccess: true })); await b.act(button(b.tree(), '提交结构化任务指令').props.onClick)
  tree = b.tree(); text = textOf(tree); assert.ok(findAll(tree, (n) => n.props && n.props.className === 'eng-ca-danger' && n.props.role === 'alert').length === 1); assert.equal(text.includes('pretendSuccess'), false); assert.equal(findAll(tree, (n) => n.props && n.props['data-receipt-status']).length, 0); assert.equal(button(tree, '提交结构化任务指令').props.disabled, true); assert.equal(fetches.length, 2); b.unmount()
})

console.log('\nM4 v1.4 UI VM tests: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
