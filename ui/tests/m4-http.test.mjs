/**
 * M4 HTTP 薄层测试：全部使用依赖注入的假服务，不读写任何真实规则、记忆库、profile 或模型。
 * Run: node ui/tests/m4-http.test.mjs
 */
import assert from 'node:assert/strict'
import { handleM4 } from '../api-m4.js'
import { API_PREFIX } from '../constants.js'

let passed = 0, failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log('  ok   ' + name) }
  catch (error) { failed += 1; console.log('  FAIL ' + name + '\n       ' + (error && error.stack || error)) }
}
class FakeRes {
  constructor() { this.statusCode = 0; this.headers = {}; this.body = ''; this.writableEnded = false; this.destroyed = false; this.listeners = {} }
  setHeader(k, v) { this.headers[k.toLowerCase()] = v }
  end(body) { this.body += String(body || ''); this.writableEnded = true }
  on(event, fn) { (this.listeners[event] ||= []).push(fn) }
  removeListener(event, fn) { this.listeners[event] = (this.listeners[event] || []).filter((x) => x !== fn) }
  emit(event) { for (const fn of (this.listeners[event] || []).slice()) fn() }
  get json() { return JSON.parse(this.body) }
}
async function call(method, path, body, deps, extra = {}) {
  const res = extra.res || new FakeRes()
  const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = { async *[Symbol.asyncIterator]() { for (const item of payload) yield item } }
  const url = new URL('http://127.0.0.1' + API_PREFIX + '/m4' + path)
  await handleM4({ req, res, url, method, deps })
  return { res, status: res.statusCode, json: res.body ? res.json : null }
}
const M4_PATH = '/m4'
function enabledDeps(extra = {}) {
  const calls = []
  const stagedView = { ruleId: 'r1', versionId: 'v1', activationState: 'passed_staged', text: '原文', textHash: 'hash-1' }
  const service = {
    async createUserRule(args) { calls.push(['createUserRule', args]); return { ruleId: 'r1', versionId: 'v1', activationState: 'pending_review', latestReview: { status: 'pending', ambiguities: [], conflicts: [] } } },
    async getRuleView(args) { calls.push(['getRuleView', args]); return stagedView },
    async retryReview(args) { calls.push(['retryReview', args]); return { ruleId: 'r1', versionId: 'v1', activationState: 'pending_review' } },
    async submitInitial(args) { calls.push(['submitInitial', args]); return { ruleId: 'r1', versionId: 'v1', activationState: 'passed_staged', activated: false } },
    async confirmActivation(args) { calls.push(['confirmActivation', args]); return { ruleId: args.ruleId, versionId: args.versionId, textHash: args.textHash, reviewId: args.reviewId, activationState: 'active', presence: 'always', activated: true, alreadyActive: false, idempotent: false, activationReceipt: { alreadyActive: false, idempotent: false, pinId: 'pin-fake-1', pinSource: 'rule_activation', presence: 'always', activationState: 'active' } } },
    async confirmFinal(args) { calls.push(['confirmFinal', args]); return { ruleId: 'r1', versionId: 'v2', activationState: 'pending_review' } },
    async arbitrate(args) { calls.push(['arbitrate', args]); return { ruleId: 'r1', activationState: 'pending_review' } },
    async withdraw(args) { calls.push(['withdraw', args]); return { ruleId: 'r1', activationState: 'withdrawn' } },
  }
  const polish = { async optimize(input) { calls.push(['optimize', input]); return { ok: true, candidateText: '更清楚的草稿', usage: { inputTokens: 3, outputTokens: 4 }, provider: 'fake-p', model: 'fake-m', system: 'must-not-leak', raw: 'must-not-leak', status: 'ok' } } }
  const deps = { async getM4Dependencies() { return { enabled: true, migrated: true, operatorId: 'trusted-local', ruleService: service, polishService: polish, ...extra } } }
  return { deps, calls, service, polish }
}

await check('未注入、disabled、未迁移时明确拒绝；state 只返回能力不会暴露 polish/rules', async () => {
  for (const [deps, status, code] of [[{}, 503, 'M4_DISABLED'], [{ async getM4Dependencies() { return null } }, 503, 'M4_DISABLED'], [{ async getM4Dependencies() { return { enabled: false, migrated: true } } }, 503, 'M4_DISABLED'], [{ async getM4Dependencies() { return { enabled: true, migrated: false } } }, 409, 'M4_NOT_MIGRATED'], [{ async getM4Dependencies() { throw new Error('secret stack') } }, 503, 'M4_DISABLED']]) {
    const x = await call('GET', '/state', undefined, deps)
    assert.equal(x.status, status); assert.equal(x.json.ok, false); assert.equal(x.json.error.code, code)
    assert.equal(x.res.body.includes('secret stack'), false)
  }
  const denied = await call('GET', '/state', undefined, enabledDeps({ enabled: false }).deps)
  assert.equal(denied.json.error.code, 'M4_DISABLED')
  const state = await call('GET', '/state', undefined, enabledDeps().deps)
  assert.equal(state.status, 200); assert.deepEqual(state.json.data, { enabled: true, migrated: true, capabilities: { polish: true, ruleReview: true } })
  assert.deepEqual(Object.keys(state.json.data.capabilities).sort(), ['polish', 'ruleReview'])
  const wrong = await call('POST', '/state', {}, enabledDeps().deps)
  assert.equal(wrong.status, 405); assert.equal(wrong.json.error.code, 'method-not-allowed')
})

await check('polish：点击请求只接受 draft/sessionId；透传 route 所需 sessionId 与 AbortSignal；返回白名单且不回显草稿/系统提示', async () => {
  const t = enabledDeps()
  const x = await call('POST', '/polish', { draft: '原草稿', sessionId: 's1' }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.ok, true); assert.equal(x.json.data.candidateText, '更清楚的草稿')
  assert.deepEqual(x.json.data.usage, { inputTokens: 3, outputTokens: 4 }); assert.equal(x.json.data.provider, 'fake-p')
  assert.equal('system' in x.json.data, false); assert.equal('raw' in x.json.data, false); assert.equal(x.res.body.includes('原草稿'), false)
  const input = t.calls.find((c) => c[0] === 'optimize')[1]
  assert.equal(input.draft, '原草稿'); assert.equal(input.sessionId, 's1')
  assert.equal(input.signal instanceof AbortSignal, true); assert.deepEqual(Object.keys(input).sort(), ['draft', 'sessionId', 'signal'])
  const noSession = enabledDeps()
  await call('POST', '/polish', { draft: '仅草稿' }, noSession.deps)
  assert.deepEqual(Object.keys(noSession.calls.find((c) => c[0] === 'optimize')[1]).sort(), ['draft', 'signal'])
})

await check('polish：拒绝未知字段/非对象/错误方法；provider 未注入、超时、过长与不可用映射为可读错码', async () => {
  const t = enabledDeps()
  for (const bad of [{ draft: 'x', model: 'evil' }, { draft: 'x', system: 'override' }, { draft: 'x', maxTokens: 9 }]) {
    const x = await call('POST', '/polish', bad, t.deps); assert.equal(x.status, 400); assert.equal(x.json.error.code, 'polish-unavailable')
  }
  assert.equal(t.calls.some((c) => c[0] === 'optimize'), false, '被拒请求不应触达模型服务')
  assert.equal((await call('POST', '/polish', 'not-json', t.deps)).status, 400)
  assert.equal((await call('POST', '/polish', [], t.deps)).status, 400)
  assert.equal((await call('GET', '/polish', undefined, t.deps)).status, 405)
  const none = enabledDeps({ polishService: null })
  const n = await call('POST', '/polish', { draft: 'x' }, none.deps); assert.equal(n.status, 503); assert.equal(n.json.error.code, 'M4_UNAVAILABLE')
  for (const [code, status, expected] of [['polish-too-long', 413, 'polish-too-long'], ['polish-timeout', 504, 'polish-timeout'], ['polish-unavailable', 503, 'polish-unavailable'], ['polish-provider-error', 502, 'polish-unavailable']]) {
    const q = enabledDeps({ polishService: { async optimize() { const e = new Error('internal secret'); e.code = code; throw e } } })
    const y = await call('POST', '/polish', { draft: 'x' }, q.deps); assert.equal(y.status, status); assert.equal(y.json.error.code, expected); assert.equal(y.res.body.includes('internal secret'), false)
  }
  const schema = enabledDeps({ polishService: { async optimize() { return { ok: true, candidateText: 42 } } } })
  const s = await call('POST', '/polish', { draft: 'x' }, schema.deps); assert.equal(s.status, 502); assert.equal(s.json.error.code, 'polish-unavailable')
})

await check('polish：浏览器断开时中止 signal，不继续等待或向已断开的响应写回', async () => {
  let observed = null
  let entered
  const gate = new Promise((resolve) => { entered = resolve })
  const polishService = { optimize(input) { observed = input.signal; entered(); return new Promise((resolve, reject) => { input.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { code: 'polish-cancelled' }))) }) } }
  const res = new FakeRes(); const p = call('POST', '/polish', { draft: 'x' }, enabledDeps({ polishService }).deps, { res })
  await gate; assert.equal(observed.aborted, false); res.destroyed = true; res.emit('close');
  await p; assert.equal(observed.aborted, true); assert.equal(res.body, ''); assert.equal((res.listeners.close || []).length, 0)
})

await check('rules：新建需 submit:true；作用域固定 user；可信 operatorId 由宿主服务端注入而非请求体', async () => {
  const t = enabledDeps()
  for (const missing of [undefined, false, 'true']) {
    const x = await call('POST', '/rules', { text: '规则', submit: missing }, t.deps); assert.equal(x.status, 400); assert.equal(x.json.error.code, 'M4_CONFIRMATION_REQUIRED')
  }
  const badScope = await call('POST', '/rules', { text: '规则', scope: 'workspace', submit: true }, t.deps); assert.equal(badScope.status, 400); assert.equal(badScope.json.error.code, 'M4_RULE_SCOPE_UNSUPPORTED_FOR_RULE')
  assert.equal((await call('POST', '/rules', { text: '规则', submit: true, userId: 'evil' }, t.deps)).status, 400)
  assert.equal(t.calls.length, 0)
  const x = await call('POST', '/rules', { text: '规则正文', scope: { kind: 'user', key: 'user' }, submit: true }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.ruleId, 'r1'); assert.equal(x.json.data.activationState, 'pending_review')
  assert.deepEqual(x.json.data.latestReview, { status: 'pending', ambiguities: [], conflicts: [] })
  assert.deepEqual(t.calls[0], ['createUserRule', { text: '规则正文', scope: { kind: 'user', key: 'user' }, userId: 'trusted-local', origin: 'user_manual', confirm: true }])
  assert.equal((await call('GET', '/rules', undefined, t.deps)).status, 405)
})

await check('rules：view/review 只读当前投影；retry 仅接收 versionId；submit 必须 passed_staged 且哈希/版本一致', async () => {
  const t = enabledDeps()
  assert.equal((await call('GET', '/rules/r1', undefined, t.deps)).status, 200)
  assert.equal((await call('GET', '/rules/r1/review?reviewId=rv1', undefined, t.deps)).status, 200)
  assert.equal((await call('GET', '/rules/r1/review?reviewId=' + 'x'.repeat(201), undefined, t.deps)).status, 400)
  assert.equal((await call('POST', '/rules/r1/review/retry', { versionId: 'v1' }, t.deps)).status, 200)
  assert.deepEqual(t.calls.find((c) => c[0] === 'retryReview')[1], { ruleId: 'r1', versionId: 'v1', userId: 'trusted-local' })
  const retryBad = await call('POST', '/rules/r1/review/retry', { versionId: 'v1', confirm: true }, t.deps); assert.equal(retryBad.status, 400)
  for (const noConfirm of [{ versionId: 'v1', textHash: 'hash-1' }, { versionId: 'v1', textHash: 'hash-1', confirm: false }]) {
    const x = await call('POST', '/rules/r1/submit', noConfirm, t.deps); assert.equal(x.status, 400); assert.equal(x.json.error.code, 'M4_CONFIRMATION_REQUIRED')
  }
  const mismatch = await call('POST', '/rules/r1/submit', { versionId: 'v1', textHash: 'old', confirm: true }, t.deps); assert.equal(mismatch.status, 409); assert.equal(mismatch.json.error.code, 'M4_HASH_MISMATCH')
  const wrongVersion = await call('POST', '/rules/r1/submit', { versionId: 'v0', textHash: 'hash-1', confirm: true }, t.deps); assert.equal(wrongVersion.status, 409); assert.equal(wrongVersion.json.error.code, 'M4_HASH_MISMATCH')
  const staged = await t.service.getRuleView({ ruleId: 'r1' })
  t.service.getRuleView = async () => ({ ...staged, activationState: 'pending_review' })
  const notPassed = await call('POST', '/rules/r1/submit', { versionId: 'v1', textHash: 'hash-1', confirm: true }, t.deps); assert.equal(notPassed.status, 409); assert.equal(notPassed.json.error.code, 'M4_REVIEW_NOT_PASS')
  assert.equal(t.calls.some((c) => c[0] === 'submitInitial'), false)
  t.service.getRuleView = async () => staged
  const ok = await call('POST', '/rules/r1/submit', { versionId: 'v1', textHash: 'hash-1', confirm: true }, t.deps)
  assert.equal(ok.status, 200); assert.equal(ok.json.data.activationState, 'passed_staged'); assert.equal(ok.json.data.activated, false)
  assert.deepEqual(t.calls.find((c) => c[0] === 'submitInitial')[1], { ruleId: 'r1', versionId: 'v1', userId: 'trusted-local', confirm: true })
})

await check('rules：confirm/arbitrate/withdraw 都需要 confirm:true，不透传客户端 userId；v1 不支持例外/缩窄', async () => {
  const t = enabledDeps()
  assert.equal((await call('POST', '/rules/r1/confirm', { baseVersionId: 'v1', confirmedText: '修订后', confirm: true, userId: 'evil' }, t.deps)).status, 400)
  assert.equal((await call('POST', '/rules/r1/confirm', { baseVersionId: 'v1', confirmedText: '修订后', confirm: false }, t.deps)).status, 400)
  assert.equal((await call('POST', '/rules/r1/confirm', { baseVersionId: 'v1', confirmedText: '修订后', confirm: true }, t.deps)).status, 200)
  assert.deepEqual(t.calls.find((c) => c[0] === 'confirmFinal')[1], { ruleId: 'r1', baseVersionId: 'v1', confirmedText: '修订后', userId: 'trusted-local', confirm: true })
  const base = { versionId: 'v2', reviewId: 'rv2', findingId: 'f1', confirm: true }
  assert.equal((await call('POST', '/rules/r1/arbitrate', { ...base, choice: 'unknown' }, t.deps)).status, 400)
  for (const unsupported of ['exception_to_old', 'narrow_new_scope']) {
    const x = await call('POST', '/rules/r1/arbitrate', { ...base, choice: unsupported, targetRuleId: 'r0' }, t.deps); assert.equal(x.status, 400); assert.equal(x.json.error.code, 'M4_INVALID_CHOICE')
  }
  assert.equal(t.calls.some((c) => c[0] === 'arbitrate'), false)
  assert.equal((await call('POST', '/rules/r1/arbitrate', { ...base, choice: 'supersede_old', targetRuleId: 'r0', confirm: false }, t.deps)).status, 400)
  assert.equal((await call('POST', '/rules/r1/arbitrate', { ...base, choice: 'supersede_old', targetRuleId: 'r0', confirm: true }, t.deps)).status, 200)
  assert.deepEqual(t.calls.find((c) => c[0] === 'arbitrate')[1], { ruleId: 'r1', versionId: 'v2', reviewId: 'rv2', findingId: 'f1', choice: 'supersede_old', userId: 'trusted-local', confirm: true, targetRuleId: 'r0' })
  assert.equal((await call('POST', '/rules/r1/withdraw', { confirm: true }, t.deps)).status, 200)
  assert.deepEqual(t.calls.find((c) => c[0] === 'withdraw')[1], { ruleId: 'r1', userId: 'trusted-local', confirm: true, reason: 'user_withdraw' })
  assert.equal((await call('POST', '/rules/r1/withdraw', { confirm: false }, t.deps)).status, 400)
  assert.equal((await call('POST', '/rules/r1/unknown', {}, t.deps)).status, 404)
})

await check('rules：服务内部错误只回固定可读中文，不泄露内部堆栈或底层消息', async () => {
  const t = enabledDeps()
  t.service.getRuleView = async () => { throw new Error('database path C:/secret leaked') }
  const x = await call('GET', '/rules/r1', undefined, t.deps)
  assert.equal(x.status, 500); assert.equal(x.res.body.includes('secret'), false); assert.equal(x.json.error.code, 'M4_STORAGE_ERROR')
  const review = enabledDeps({ ruleService: { ...t.service, async createUserRule() { throw Object.assign(new Error('provider token leaked'), { name: 'RuleServiceError', code: 'M4_REVIEWER_UNAVAILABLE', status: 503 }) } } })
  const y = await call('POST', '/rules', { text: '规则', submit: true }, review.deps)
  assert.equal(y.status, 503); assert.equal(y.json.error.code, 'M4_REVIEWER_UNAVAILABLE'); assert.equal(y.res.body.includes('token'), false)
})

await check('rules: activation/confirm is the separate explicit route; fields and confirm:true are enforced; userId comes only from trusted operator and errors are sanitized', async () => {
  const t = enabledDeps()
  const body = { versionId: 'v1', textHash: 'hash-1', reviewId: 'rv-pass-1', confirm: true, requestId: 'm4-act-1' }
  const ok = await call('POST', '/rules/r1/activation/confirm', body, t.deps)
  assert.equal(ok.status, 200); assert.equal(ok.json.ok, true)
  assert.equal(ok.json.data.activationState, 'active'); assert.equal(ok.json.data.activated, true); assert.equal(ok.json.data.presence, 'always')
  assert.equal(ok.json.data.activationReceipt.pinSource, 'rule_activation')
  assert.deepEqual(t.calls.find((c) => c[0] === 'confirmActivation')[1], { ruleId: 'r1', versionId: 'v1', textHash: 'hash-1', reviewId: 'rv-pass-1', userId: 'trusted-local', confirm: true, requestId: 'm4-act-1' })
  const noRequestId = await call('POST', '/rules/r1/activation/confirm', { versionId: 'v1', textHash: 'hash-1', reviewId: 'rv-pass-1', confirm: true }, t.deps)
  assert.equal(noRequestId.status, 200)
  assert.deepEqual(t.calls.filter((c) => c[0] === 'confirmActivation')[1][1], { ruleId: 'r1', versionId: 'v1', textHash: 'hash-1', reviewId: 'rv-pass-1', userId: 'trusted-local', confirm: true })
  const before = t.calls.length
  const badBodies = [
    { versionId: 'v1', textHash: 'hash-1', reviewId: 'rv-pass-1' },
    { ...body, confirm: 'true' }, { ...body, confirm: false },
    { ...body, versionId: undefined }, { ...body, versionId: '' }, { ...body, versionId: 7 },
    { ...body, textHash: undefined }, { ...body, textHash: '' },
    { ...body, reviewId: undefined }, { ...body, reviewId: '' },
    { ...body, requestId: '' }, { ...body, requestId: 'x'.repeat(201) }, { ...body, requestId: 7 },
    { ...body, userId: 'evil' }, { ...body, owner: 'evil' }, { ...body, actorKind: 'model' }, { ...body, ruleId: 'other' },
  ]
  for (const bad of badBodies) {
    const x = await call('POST', '/rules/r1/activation/confirm', bad, t.deps)
    assert.equal(x.status, 400, JSON.stringify(bad)); assert.equal(x.json.ok, false)
  }
  assert.equal(t.calls.length, before, 'rejected confirmation requests must never reach the rule service')
  assert.equal((await call('GET', '/rules/r1/activation/confirm', undefined, t.deps)).status, 405)
  assert.equal((await call('POST', '/rules/r1/activation/confirm', 'not-json', t.deps)).status, 400)
  assert.equal((await call('POST', '/rules/r1/activation/unknown', body, t.deps)).status, 404)
  const none = enabledDeps({ ruleService: { ...t.service, confirmActivation: undefined } })
  const u = await call('POST', '/rules/r1/activation/confirm', body, none.deps)
  assert.equal(u.status, 503); assert.equal(u.json.error.code, 'M4_UNAVAILABLE'); assert.equal(none.calls.some((c) => c[0] === 'confirmActivation'), false)
  for (const [code, status] of [['M4_REVIEW_STALE', 409], ['M4_ACTIVATION_BLOCKED', 409], ['M4_CONFIRMATION_REQUIRED', 400], ['M4_ACTOR_FORBIDDEN', 403]]) {
    const q = enabledDeps({ ruleService: { ...t.service, async confirmActivation() { throw Object.assign(new Error('internal stack token=secret at C:/private'), { name: 'RuleServiceError', code, status }) } } })
    const y = await call('POST', '/rules/r1/activation/confirm', body, q.deps)
    assert.equal(y.status, status); assert.equal(y.json.ok, false); assert.equal(y.json.error.code, code)
    assert.equal(y.res.body.includes('secret'), false); assert.equal(y.res.body.includes('C:/private'), false)
  }
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
