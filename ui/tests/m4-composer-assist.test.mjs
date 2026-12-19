/**
 * M4 输入区助手回归：VM 载入真实 client.js 源片，假 React / 假 fetch；不连接宿主、模型或真实记忆库。
 * Run: node ui/tests/m4-composer-assist.test.mjs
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
const sourceCss = fs.readFileSync(path.join(root, 'client', '10-css.js'), 'utf8')
const fetches = []
let nextResponse = { status: 200, body: { ok: true, data: { candidateText: '这是优化后的候选草稿。', usage: { inputTokens: 5, outputTokens: 6 } } } }
const React = {
  createElement(type, props, ...children) { return { type, props: { ...(props || {}), children: children.length <= 1 ? children[0] : children }, children } },
  useState(initial) { return [typeof initial === 'function' ? initial() : initial, () => {}] },
  useEffect() {}, useCallback(fn) { return fn }, useMemo(fn) { return fn() },
  useRef(value) { return { current: value } },
  Component: class { constructor(props) { this.props = props; this.state = {} } },
}
const primitives = {}
let moduleConfig = null
const sandbox = {
  window: { __ModuleLoader__: { load(config) { moduleConfig = config } }, addEventListener() {}, removeEventListener() {} },
  document: { baseURI: 'http://127.0.0.1:1/', getElementById() { return null }, createElement() { return {} }, head: { appendChild() {} } },
  fetch: async (url, init) => { fetches.push({ url, init }); return { ok: nextResponse.status >= 200 && nextResponse.status < 300, status: nextResponse.status, json: async () => nextResponse.body } },
  navigator: {}, URL, URLSearchParams, AbortController, console, setTimeout, clearTimeout,
}
vm.createContext(sandbox)
new vm.Script(fs.readFileSync(path.join(root, 'client.js'), 'utf8'), { filename: 'client.js' }).runInContext(sandbox)
const mod = moduleConfig.factory((name) => { if (name === 'react') return React; if (name === 'primitive' || name === '@deepseek-ai/dsh-client-ui-primitives') return primitives; throw new Error('unexpected require: ' + name) })
const helpers = mod.__m4ComposerTest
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
const textOf = (node) => typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : node && node.children !== undefined ? textOf(node.children) : ''
const serialize = (tree) => JSON.stringify(tree, (key, value) => typeof value === 'function' ? '[fn]' : value)
function renderAssist(input, actions, sessionId = 'session-1') {
  return deepRender(React.createElement(mod.ComposerAssist, { sessionId, inputActions: actions, useInput: () => input }))
}

await check('纯函数：快照严格比较文字与 draftRev，内联引用/附件需二次确认', () => {
  const snap = helpers.composerInputSnapshot({ draft: '原文', draftRev: 7, phase: 'plain' })
  assert.deepEqual({ ...snap }, { text: '原文', draftRev: 7, phase: 'plain' })
  assert.equal(helpers.composerSnapshotMatches(snap, { draft: '原文', draftRev: 7, phase: 'plain' }), true)
  assert.equal(helpers.composerSnapshotMatches(snap, { draft: '原文', draftRev: 8, phase: 'plain' }), false)
  assert.equal(helpers.composerSnapshotMatches(snap, { draft: '原文添了一个字', draftRev: 7, phase: 'plain' }), false)
  assert.equal(helpers.composerSnapshotMatches(snap, { draft: '原文', draftRev: 7 }), true, '草稿匹配只比文字与 draftRev；phase 必须另检')
  assert.equal(helpers.composerHasInline({ occurrences: [{ start: 0, end: 1 }], attachmentIds: [] }), true)
  assert.equal(helpers.composerHasInline({ occurrences: [], attachmentIds: ['a'] }), true)
  assert.equal(helpers.composerHasInline({ occurrences: [], attachmentIds: [] }), false)
})

await check('纯函数：服务端可重试审查错误仍保留权威待审/已通过未生效状态，不误报失败或已生效', () => {
  const base = { ruleId: 'r1', versionId: 'v1', textHash: 'h1', scope: { kind: 'user' }, latestReview: { reviewId: 'rv1', status: 'error', errorCode: 'M4_REVIEWER_UNAVAILABLE', summary: 'internal', ambiguities: [], conflicts: [] } }
  const pending = helpers.composerRulePatch({ ...base, activationState: 'pending_review' }, {})
  assert.equal(pending.phase, 'pending_review'); assert.equal(pending.latestError, true)
  const staged = helpers.composerRulePatch({ ...base, activationState: 'passed_staged' }, {})
  assert.equal(staged.phase, 'passed_staged'); assert.equal(staged.latestError, true)
  const active = helpers.composerRulePatch({ ...base, activationState: 'active', latestReview: { status: 'pass', ambiguities: [], conflicts: [] } }, {})
  assert.equal(active.phase, 'active'); assert.equal(active.latestError, false)
  const noActivation = helpers.composerRulePatch({ latestReview: { status: 'pass' } }, {})
  assert.equal(noActivation.phase, 'passed_staged', '缺少 activationState 时 pass 只能视作已通过尚未生效')
  assert.equal(helpers.composerRulePatch({ activationState: 'clarify', latestReview: { status: 'pass', ambiguities: [{}] } }, {}).phase, 'clarify')
  assert.equal(helpers.composerRulePatch({ activationState: 'conflict', latestReview: { status: 'pass', conflicts: [{}] } }, {}).phase, 'conflict')
})

await check('纯函数：错误码映射中文，不直接展示内部英文消息或堆栈；冲突提取旧规则标识与短引文', () => {
  const internal = Object.assign(new Error('provider stack at C:/secret'), { code: 'M4_REVIEWER_UNAVAILABLE' })
  const text = helpers.composerErrorText(internal)
  assert.match(text, /[\u4e00-\u9fff]/); assert.equal(text.includes('secret'), false)
  assert.match(helpers.composerErrorText({ code: 'M4_REVIEW_TIMEOUT' }), /[\u4e00-\u9fff]/)
  assert.match(helpers.composerErrorText({ code: 'polish-too-long' }), /过长|精简/)
  const c = helpers.composerConflictAny({ findingId: 'f1', snippet: '新片段', withRuleId: 'r-old', aspect: 'scope', explanation: '冲突说明', targetRule: { id: 'r-old', text: '旧规则全文', versionHash: 'vh', scope: 'project' } })
  assert.equal(c.withRuleId, 'r-old'); assert.equal(c.targetText, '旧规则全文'); assert.equal(c.snippet, '新片段'); assert.ok(c.aspect && c.explanation)
  assert.match(helpers.composerScopeText({ kind: 'user' }), /所有会话与工作区/)
})

await check('源码红线：无 DOM 注入/自建第二输入/伪造键盘/自动发送/持久化草稿；写回只发生在两处宿主 setDraft', () => {
  for (const forbidden of ['document.querySelector', 'document.createElement', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'dangerouslySetInnerHTML', 'window.confirm', 'window.prompt', 'window.alert', 'localStorage', 'sessionStorage', 'dispatchEvent', 'new KeyboardEvent', 'persistDraft', 'actions.submit', '.submit()']) {
    assert.equal(source93.includes(forbidden), false, '不应出现 ' + forbidden)
  }
  assert.equal((source93.match(/\.setDraft\(/g) || []).length, 2, '仅接受候选与恢复原稿两处 setDraft')
  assert.equal((source93.match(/fetch\(/g) || []).length, 1, '仅统一请求函数使用 fetch')
  assert.ok(source93.includes('fetch(`${API}${path}`, init)'), '请求必须走既有 /exp-ui/api 前缀')
  assert.equal(/position\s*:\s*(fixed|absolute|sticky)/i.test(source93), false, '不得脱离文档流/覆盖宿主')
  assert.equal(/role\s*[:=]\s*['"](dialog|alertdialog|menu|tooltip)/i.test(source93), false, '不得建模态')
  assert.ok(source93.includes('flex: 1 1 100%'), '面板应在 dock 同一布局流中换行撑高')
  assert.ok(source93.includes('@media (prefers-reduced-motion: reduce)'), '需减少动效适配')
  assert.ok(source93.includes('--dsw-alias-'), '应优先使用宿主主题令牌')
  assert.ok(source95.includes("ctx.slots.inject('conversation.composer.dock'"), '需注册官方 dock 槽')
  assert.ok(source95.includes("id: 'engram-composer-assist'")); assert.ok(source95.includes('order: 80'), '需使用稳定 id 与 order')
  assert.ok(source95.includes('ComposerAssistBoundary'), '槽内需有错误边界，坏插件不拖垮输入区')
  assert.ok(sourceCss.includes('typeof COMPOSER_CSS') && sourceCss.includes('PANEL_CSS +'), '坞内样式必随原有样式注入')
})

await check('静态渲染：空草稿禁用优化并提示「先写点内容」；非空明文时入口可达，按钮为原生 button', () => {
  const empty = serialize(renderAssist({ draft: '   ', draftRev: 1, phase: 'plain' }, { setDraft() {} }))
  assert.ok(empty.includes('AI 优化提示词')); assert.ok(empty.includes('永久记住（规则）')); assert.ok(empty.includes('先写点内容'))
  assert.ok(empty.includes('\"disabled\":true')); assert.ok(empty.includes('\"type\":\"button\"'))
  const busy = serialize(renderAssist({ draft: '一段草稿', draftRev: 2, phase: 'submitting' }, { setDraft() {} }))
  assert.ok(busy.includes('提交/裁决/发送中')); assert.equal(busy.includes('先写点内容'), false)
  const noActions = serialize(renderAssist({ draft: '一段草稿', draftRev: 2, phase: 'plain' }, {}))
  assert.ok(noActions.includes('AI 优化提示词'), '无 inputActions 时仍应渲染并降级，不应异常')
})

await check('点击才请求：仅 POST /exp-ui/api/m4/polish，body 只有当前草稿与 sessionId；仅带 AbortSignal，不调用 setDraft/submit/persistDraft', async () => {
  fetches.length = 0
  const calls = { setDraft: [], submit: 0, persistDraft: 0 }
  const tree = renderAssist({ draft: '请帮我写得更清楚', draftRev: 9, phase: 'plain' }, { setDraft(v) { calls.setDraft.push(v) }, submit() { calls.submit += 1 }, persistDraft() { calls.persistDraft += 1 } })
  assert.equal(fetches.length, 0, '仅渲染不应自动请求模型')
  const button = findButtons(tree).find((b) => textOf(b) === 'AI 优化提示词'); assert.ok(button, '找不到优化按钮'); assert.equal(button.props.disabled, false)
  await button.props.onClick()
  assert.equal(fetches.length, 1)
  assert.equal(fetches[0].url, '/exp-ui/api/m4/polish'); assert.equal(fetches[0].init.method, 'POST')
  assert.deepEqual(JSON.parse(fetches[0].init.body), { draft: '请帮我写得更清楚', sessionId: 'session-1' })
  assert.equal(fetches[0].init.signal instanceof AbortSignal, true)
  assert.deepEqual(calls, { setDraft: [], submit: 0, persistDraft: 0 }, '收到候选也不得自动写回/发送/持久化')
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
