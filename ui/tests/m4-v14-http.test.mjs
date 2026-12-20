/**
 * v1.4 自动软记忆 / 任务续接 HTTP 合同测试。全部为注入的假 deps/v14；不落库、不访问 profile、不调模型。
 * Run: node ui/tests/m4-v14-http.test.mjs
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
async function call(method, path, body, deps) {
  const res = new FakeRes()
  const payload = body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]
  const req = { async *[Symbol.asyncIterator]() { for (const item of payload) yield item } }
  const url = new URL('http://127.0.0.1' + API_PREFIX + '/m4' + path)
  await handleM4({ req, res, url, method, deps })
  return { res, status: res.statusCode, json: res.body ? res.json : null }
}
const SESSION = 'session-trusted-1'
function descriptor(overrides = {}) {
  return {
    automatic: true, soft: true, isRule: false, verified: false, authority: 'model_inferred', origin: 'model_inferred', correctedByUser: false,
    source: 'automatic', why: '模型推断的临时偏好', when: { observedAt: '2026-12-20T12:00:00Z', recordedAt: '2026-12-20T12:00:01Z', updatedAt: '2026-12-20T12:00:01Z' },
    confidence: 0.72, confidenceMeaning: 'model-reported score, not verification', extractorVersion: 'extract-v1', policyVersion: 'policy-v1', mayBeOutdated: true,
    isInstruction: false, fromUntrustedModelOutput: true, canCorrect: true, canForget: true, guidance: { correct: '可改写', forget: '可忘记', revocation: '' }, pinned: false, ...overrides,
  }
}
function memoryView(overrides = {}, softOverrides = {}) {
  return { id: 'soft-a', type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '回答先给出结论。', source: 'model_auto', pinned: false, version: '2', lifecycle: { state: 'live', visibility: 'visible', temperature: 'warm', restorable: true }, soft: descriptor({ pinned: overrides.pinned === true, ...softOverrides }), ...overrides }
}
function fixture(options = {}) {
  const calls = []
  const state = { current: memoryView(), updated: memoryView({ version: '3', text: '用户改写：回答先给结论。', origin: 'user_dialogue', authority: 'user' }, { correctedByUser: true }), task: { version: 2, scope: null, ttlMs: 3600000, evaluatedAt: '2026-12-20T12:00:00Z', status: 'active', reason: null, task: { taskId: 'task-1', revision: 1, goal: '完成报告', steps: [{ id: 's1', text: '写测试' }], blockers: [] } }, receipt: { status: 'applied', idempotent: false, persisted: true, taskId: 'task-1', logSeq: 7, eventId: 'internal-event', actor: { id: 'should-not-leak' } } }
  const hot = { previewCalls: 0, confirmCalls: 0 }
  const hardEraseService = options.noHard ? undefined : {
    async preview(args) { calls.push(['hard.preview', args]); return { memoryId: args.id, baseVersion: '2', eraseToken: 'one-time-token', type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '回答先给出结论。', pinned: false, ruleActive: false, impact: { versions: 2, pins: 0, wal: true }, expiresAt: '2026-12-20T13:00:00Z' } },
    async confirm(args) { calls.push(['hard.confirm', args]); return { erased: options.eraseResult !== undefined ? options.eraseResult : true, memoryId: args.id } },
  }
  const soft = {
    async listForSession(args) { calls.push(['soft.list', args]); return { items: options.listItems || [memoryView(), memoryView({ id: 'soft-pinned', pinned: true }), memoryView({ id: 'old-ordinary', soft: undefined }), { id: 'rule', type: 'rule', scope: 'user', text: '规则', pinned: false, version: '1', ruleManaged: true, activationState: 'active' }, memoryView({ id: 'bad-descriptor' }, { automatic: false }), memoryView({ id: 'other-session', scope: { kind: 'workspace', key: 'should-come-only-if-facade-allowed' } })], nextCursor: 'next-cursor' } },
    async getForSession(args) { calls.push(['soft.get', args]); return state.current },
    async updateTextForSession(args) { calls.push(['soft.update', args]); return state.updated },
  }
  const tasks = {
    async projectForSession(args) { calls.push(['tasks.project', args]); return state.task },
    async recordDirectiveForSession(args) { calls.push(['tasks.record', args]); return state.receipt },
  }
  const m4 = { enabled: true, migrated: true, operatorId: 'trusted-local', hardEraseService, hotEraseController: hot, memoryService: {}, polishService: { optimize: async () => ({}) }, ruleService: { createUserRule: async () => ({}) } }
  if (!options.noV14) m4.v14 = { flags: { softMemories: options.softOff !== true, taskContinuity: options.taskOff !== true }, soft: options.noSoft ? undefined : soft, tasks: options.noTasks ? undefined : tasks }
  const deps = { async getM4Dependencies() { return m4 } }
  return { calls, deps, m4, soft, tasks, state, hot }
}

await check('能力：无 v14 保持旧精确形状；注入后只附加布尔能力，缺失服务如实为 false', async () => {
  const old = fixture({ noV14: true }); const a = await call('GET', '/state', undefined, old.deps)
  assert.equal(a.status, 200); assert.deepEqual(a.json.data.capabilities, { polish: true, ruleReview: true })
  const on = fixture(); const b = await call('GET', '/state', undefined, on.deps)
  assert.deepEqual(b.json.data.capabilities, { polish: true, ruleReview: true, softMemories: true, taskContinuity: true })
  const off = fixture({ softOff: true, taskOff: true, noSoft: true, noTasks: true }); const c = await call('GET', '/state', undefined, off.deps)
  assert.equal(c.json.data.capabilities.softMemories, false); assert.equal(c.json.data.capabilities.taskContinuity, false)
  const partial = fixture({ noTasks: true }); const d = await call('GET', '/state', undefined, partial.deps); assert.equal(d.json.data.capabilities.softMemories, true); assert.equal(d.json.data.capabilities.taskContinuity, false)
})

await check('软记忆列表：只列当前可信会话经 facade 投影的自动软项，过滤旧扁平/规则/假描述/已 pin，不信任客户端 scope', async () => {
  const t = fixture(); const x = await call('GET', '/soft-memories?sessionId=' + SESSION + '&limit=20&cursor=c1', undefined, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.ok, true)
  assert.deepEqual(t.calls, [['soft.list', { sessionId: SESSION, userId: 'trusted-local', limit: 20, cursor: 'c1' }]])
  assert.deepEqual(x.json.data.items.map((v) => v.id), ['soft-a', 'other-session']) // fake facade 的已批准返回值原样呈现；API 不凭客户端自报 workspace 再猜范围。
  const a = x.json.data.items[0]; assert.equal(a.soft.automatic, true); assert.equal(a.soft.soft, true); assert.equal(a.soft.isRule, false); assert.equal(a.soft.isInstruction, false); assert.equal(a.pinned, false)
  assert.equal(x.json.data.nextCursor, 'next-cursor'); assert.equal(x.res.body.includes('model-reported score'), true)
  const t2 = fixture(); const d = await call('GET', '/soft-memories?sessionId=' + SESSION, undefined, t2.deps); assert.deepEqual(t2.calls[0], ['soft.list', { sessionId: SESSION, userId: 'trusted-local', limit: 50 }])
})

await check('软记忆列表：未知会话/跨 scope 由 facade 拒绝，API 不透传 body workspace/userId/scope 且错误脱敏', async () => {
  for (const [code, status] of [['M4_NOT_FOUND', 404], ['M4_INVALID_INPUT', 400], [null, 503]]) {
    const t = fixture(); t.soft.listForSession = async (args) => { t.calls.push(['soft.list', args]); const e = new Error('raw sqlite path C:/secret'); if (code) e.code = code; throw e }
    const x = await call('GET', '/soft-memories?sessionId=unknown-session', undefined, t.deps); assert.equal(x.status, status, String(code)); assert.equal(x.res.body.includes('secret'), false); assert.equal(x.res.body.includes('raw sqlite'), false); assert.deepEqual(t.calls[0][1], { sessionId: 'unknown-session', userId: 'trusted-local', limit: 50 })
  }
  const t = fixture(); t.soft.listForSession = async () => { throw Object.assign(new Error('直接抛给客户端的原始内部信息'), { code: 'M4_INVALID_INPUT', exposeMemoryError: true }) }
  const y = await call('GET', '/soft-memories?sessionId=' + SESSION, undefined, t.deps); assert.equal(y.status, 400); assert.equal(y.res.body.includes('原始内部信息'), false)
  for (const q of ['', '?sessionId=', '?sessionId=%20s', '?sessionId=' + SESSION + '&workspace=other', '?sessionId=' + SESSION + '&userId=attacker', '?sessionId=' + SESSION + '&scope=user', '?sessionId=' + SESSION + '&sessionId=' + SESSION, '?sessionId=' + SESSION + '&limit=0', '?sessionId=' + SESSION + '&limit=101', '?sessionId=' + SESSION + '&limit=1.5', '?sessionId=' + encodeURIComponent('a'.repeat(513))]) {
    const b = fixture(); const z = await call('GET', '/soft-memories' + q, undefined, b.deps); assert.equal(z.status, 400, q); assert.equal(z.json.error.code, 'M4_INVALID_INPUT', q); assert.equal(b.calls.length, 0, q)
  }
  const post = fixture(); const p = await call('POST', '/soft-memories', { sessionId: SESSION }, post.deps); assert.equal(p.status, 405); assert.equal(post.calls.length, 0)
  assert.equal((await call('GET', '/soft-memories', undefined, post.deps)).status, 400)
})

await check('缺 deps.v14/服务方法时 soft/tasks fail closed 503 M4_UNAVAILABLE，不报假空列表/空任务', async () => {
  for (const opts of [{ noV14: true }, { noSoft: true }, { softOff: true }]) {
    const t = fixture(opts); const x = await call('GET', '/soft-memories?sessionId=' + SESSION, undefined, t.deps); assert.equal(x.status, 503); assert.equal(x.json.error.code, 'M4_UNAVAILABLE')
    const u = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '新' }, t.deps); assert.equal(u.status, 503); assert.equal(u.json.error.code, 'M4_UNAVAILABLE')
    const f = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, t.deps); assert.equal(f.status, 503); assert.equal(f.json.error.code, 'M4_UNAVAILABLE'); assert.equal(t.calls.some((c) => c[0] === 'hard.preview'), false)
  }
  for (const opts of [{ noV14: true }, { noTasks: true }, { taskOff: true }]) {
    const t = fixture(opts); const g = await call('GET', '/task-continuity?sessionId=' + SESSION, undefined, t.deps); assert.equal(g.status, 503); assert.equal(g.json.error.code, 'M4_UNAVAILABLE')
    const p = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' } }, t.deps); assert.equal(p.status, 503); assert.equal(p.json.error.code, 'M4_UNAVAILABLE'); assert.equal(t.calls.length, 0)
  }
})

await check('软记忆 GET 单项：只接受可信 sessionId，已 pin 项可读但 canCorrect/canForget 为 false，非软项 404', async () => {
  const t = fixture(); const x = await call('GET', '/soft-memories/soft-a?sessionId=' + SESSION, undefined, t.deps); assert.equal(x.status, 200); assert.equal(x.json.data.id, 'soft-a'); assert.deepEqual(t.calls[0], ['soft.get', { sessionId: SESSION, id: 'soft-a', userId: 'trusted-local' }])
  const pin = fixture(); pin.state.current = memoryView({ pinned: true }); const p = await call('GET', '/soft-memories/soft-a?sessionId=' + SESSION, undefined, pin.deps); assert.equal(p.status, 200); assert.equal(p.json.data.pinned, true); assert.equal(p.json.data.soft.canCorrect, false); assert.equal(p.json.data.soft.canForget, false)
  const ordinary = fixture(); ordinary.state.current = { id: 'soft-a', type: 'fact', scope: 'user', text: '旧普通记忆', source: 'user_manual', pinned: false, version: '1' }; const n = await call('GET', '/soft-memories/soft-a?sessionId=' + SESSION, undefined, ordinary.deps); assert.equal(n.status, 404); assert.equal(n.json.error.code, 'M4_NOT_FOUND')
  for (const q of ['', '?sessionId=unknown-secret', '?sessionId=' + SESSION + '&userId=attacker']) { const a = fixture(); a.soft.getForSession = async (args) => { a.calls.push(['soft.get', args]); if (q === '?sessionId=' + SESSION + '&userId=attacker') return a.state.current; throw Object.assign(new Error('aggregate'), { code: 'M4_NOT_FOUND' }) }; const z = await call('GET', '/soft-memories/soft-a' + q, undefined, a.deps); if (q === '' || q.endsWith('attacker')) assert.equal(z.status, 400); else assert.equal(z.status, 404); assert.equal(a.calls.length, q === '?sessionId=unknown-secret' ? 1 : 0) }
})

await check('软记忆 PATCH：可信身份改写、乐观版本、服务端 correctedByUser 回执，成功前后路径隔离', async () => {
  const t = fixture(); const x = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '  用户改写：回答先给结论。  ' }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.id, 'soft-a'); assert.equal(x.json.data.version, '3'); assert.equal(x.json.data.text, '用户改写：回答先给结论。'); assert.equal(x.json.data.soft.correctedByUser, true)
  assert.deepEqual(t.calls.map((c) => c[0]), ['soft.get', 'soft.update'])
  assert.deepEqual(t.calls[0][1], { sessionId: SESSION, id: 'soft-a', userId: 'trusted-local' })
  const a = t.calls[1][1]; assert.equal(a.sessionId, SESSION); assert.equal(a.id, 'soft-a'); assert.equal(a.baseVersion, '2'); assert.equal(a.text, '用户改写：回答先给结论。'); assert.equal(a.userId, 'trusted-local'); assert.match(a.requestId, /^m4soft-/); assert.deepEqual(Object.keys(a).sort(), ['baseVersion', 'id', 'requestId', 'sessionId', 'text', 'userId'])
  const conflict = fixture(); conflict.state.current = memoryView({ version: '5' }); const c = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '新文本' }, conflict.deps); assert.equal(c.status, 409); assert.equal(c.json.error.code, 'M4_VERSION_CONFLICT'); assert.deepEqual(conflict.calls.map((x) => x[0]), ['soft.get'])
  for (const bad of [{ sessionId: SESSION, baseVersion: '2', text: '新文本', userId: 'attacker' }, { sessionId: SESSION, baseVersion: '2', text: '新文本', workspace: 'proj-b' }, { sessionId: SESSION, baseVersion: '2', text: '新文本', scope: 'user' }, { sessionId: SESSION, baseVersion: '2', text: '新文本', operatorId: 'attacker' }, { sessionId: SESSION, text: '新文本' }, { sessionId: SESSION, baseVersion: '2', text: '   ' }]) { const b = fixture(); const z = await call('PATCH', '/soft-memories/soft-a', bad, b.deps); assert.equal(z.status, 400, JSON.stringify(bad)); assert.equal(b.calls.length, 0) }
  assert.equal((await call('PUT', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '新' }, t.deps)).status, 405)
})

await check('软记忆 PATCH：已 pin / 不可改写被服务端拒绝且不更新，外部冲突与未知错误脱敏', async () => {
  for (const pinned of [true]) { const t = fixture(); t.state.current = memoryView({ pinned }); const x = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, t.deps); assert.equal(x.status, 409); assert.equal(x.json.error.code, 'M4_SOFT_MEMORY_PROTECTED'); assert.deepEqual(t.calls.map((c) => c[0]), ['soft.get']) }
  const notEditable = fixture(); notEditable.state.current.soft.canCorrect = false; const n = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, notEditable.deps); assert.equal(n.status, 409); assert.equal(n.json.error.code, 'M4_SOFT_MEMORY_NOT_EDITABLE'); assert.equal(notEditable.calls.length, 1)
  const ext = fixture(); ext.soft.updateTextForSession = async (args) => { ext.calls.push(['soft.update', args]); throw Object.assign(new Error('SQLITE_BUSY at C:/secret'), { code: 'M4_VERSION_CONFLICT' }) }; const e = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, ext.deps); assert.equal(e.status, 409); assert.equal(e.json.error.code, 'M4_VERSION_CONFLICT'); assert.equal(e.res.body.includes('secret'), false); assert.equal(e.res.body.includes('SQLITE'), false)
  const boom = fixture(); boom.soft.updateTextForSession = async (args) => { boom.calls.push(['soft.update', args]); throw new Error('model runner at /private/path failed') }; const b = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, boom.deps); assert.equal(b.status, 503); assert.equal(b.json.error.code, 'M4_UNAVAILABLE'); assert.equal(b.res.body.includes('private/path'), false); assert.equal(b.res.body.includes('model runner'), false)
  const wrong = fixture(); wrong.state.updated = memoryView({ id: 'soft-b', version: '3' }); const w = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, wrong.deps); assert.equal(w.status, 502); assert.equal(w.json.error.code, 'M4_BAD_RECEIPT')
})

await check('软记忆 PATCH：回执必须证明新版本、原文改写和用户来源，不接受空回执或未变版本', async () => {
  const cases = [
    [null, 'M4_BAD_RECEIPT'], [memoryView({ id: 'soft-b', version: '3' }), 'M4_BAD_RECEIPT'],
    [memoryView({ version: '3', text: '被服务端偷偷换掉' }, { correctedByUser: true }), 'M4_BAD_RECEIPT'],
    [memoryView({ version: '3', text: '改', correctedByUser: true }), 'M4_BAD_RECEIPT'],
    [memoryView({ version: '3', text: '改' }, { correctedByUser: false }), 'M4_BAD_RECEIPT'],
    [memoryView({ version: '2', text: '改' }, { correctedByUser: true }), 'M4_VERSION_NOT_ADVANCED'],
    [memoryView({ version: '', text: '改' }, { correctedByUser: true }), 'M4_VERSION_NOT_ADVANCED'],
  ]
  for (const [updated, code] of cases) { const t = fixture(); t.state.updated = updated; const x = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, t.deps); assert.equal(x.status, 502, code); assert.equal(x.json.error.code, code) }
  const t = fixture(); t.state.current = { id: 'soft-a', type: 'preference', scope: 'user', text: '旧普通记忆', pinned: false, version: '2' }; const n = await call('PATCH', '/soft-memories/soft-a', { sessionId: SESSION, baseVersion: '2', text: '改' }, t.deps); assert.equal(n.status, 404); assert.equal(n.json.error.code, 'M4_NOT_FOUND'); assert.equal(t.calls.length, 1)
})

await check('软记忆忘记预览：仅可信会话、软 live 可忘且未 pin 才调用现有 hardErase.preview，只返回预览不确认', async () => {
  const t = fixture(); const x = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.eraseToken, 'one-time-token'); assert.equal(x.json.data.memoryId, 'soft-a'); assert.equal(x.json.data.irreversible, true); assert.equal(x.json.data.pinned, false)
  assert.deepEqual(t.calls.map((c) => c[0]), ['soft.get', 'hard.preview']); assert.deepEqual(t.calls[0][1], { sessionId: SESSION, id: 'soft-a', userId: 'trusted-local' }); assert.deepEqual(t.calls[1][1], { id: 'soft-a', userId: 'trusted-local' })
  assert.equal(t.hot.previewCalls, 0); assert.equal(t.hot.confirmCalls, 0); assert.equal(t.calls.some((c) => c[0] === 'hard.confirm'), false)
})

await check('软记忆忘记预览授权闸门：pin、非 soft、不可忘、已非 live、未知会话全部在硬擦除预览之前拒绝', async () => {
  for (const [mutate, status, code] of [
    [(t) => { t.state.current = memoryView({ pinned: true }) }, 409, 'M4_SOFT_MEMORY_PROTECTED'],
    [(t) => { t.state.current = memoryView({ pinned: false }, { pinned: true, canForget: false }) }, 409, 'M4_SOFT_MEMORY_PROTECTED'],
    [(t) => { t.state.current = { id: 'soft-a', type: 'fact', scope: 'user', text: '旧普通永久记忆', source: 'user_manual', pinned: true, version: '1' } }, 404, 'M4_NOT_FOUND'],
    [(t) => { t.state.current = memoryView({ soft: undefined }) }, 404, 'M4_NOT_FOUND'],
    [(t) => { t.state.current = memoryView({}, { canForget: false }) }, 409, 'M4_SOFT_MEMORY_NOT_FORGETTABLE'],
    [(t) => { t.state.current = memoryView({ lifecycle: { state: 'erased', visibility: 'hidden' } }, { canForget: true }) }, 409, 'M4_SOFT_MEMORY_NOT_FORGETTABLE'],
  ]) { const t = fixture(); mutate(t); const x = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, t.deps); assert.equal(x.status, status, code); assert.equal(x.json.error.code, code); assert.deepEqual(t.calls.map((c) => c[0]), ['soft.get']); assert.equal(x.res.body.includes('one-time-token'), false) }
  const unknown = fixture(); unknown.soft.getForSession = async (args) => { unknown.calls.push(['soft.get', args]); throw Object.assign(new Error('session not found secret'), { code: 'M4_NOT_FOUND' }) }; const u = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: 'unknown-session' }, unknown.deps); assert.equal(u.status, 404); assert.equal(u.res.body.includes('secret'), false); assert.equal(unknown.calls.length, 1)
})

await check('软记忆忘记预览：不信任 body 自报 scope/actor，令牌异常/已 pin 预览不回令牌，缺硬擦除服务不成功', async () => {
  for (const bad of [{}, { sessionId: '' }, { sessionId: SESSION, userId: 'attacker' }, { sessionId: SESSION, scope: 'user' }, { sessionId: SESSION, workspace: 'x' }, { sessionId: SESSION, confirm: true }]) { const t = fixture(); const x = await call('POST', '/soft-memories/soft-a/forget/preview', bad, t.deps); assert.equal(x.status, 400, JSON.stringify(bad)); assert.equal(t.calls.length, 0) }
  const pinnedPreview = fixture(); pinnedPreview.calls.length = 0; const base = pinnedPreview.m4.hardEraseService.preview; pinnedPreview.m4.hardEraseService.preview = async (args) => ({ ...await base(args), pinned: true }); const p = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, pinnedPreview.deps); assert.equal(p.status, 409); assert.equal(p.json.error.code, 'M4_SOFT_MEMORY_PROTECTED'); assert.equal(p.res.body.includes('one-time-token'), false)
  const missingTok = fixture(); missingTok.m4.hardEraseService.preview = async () => ({ memoryId: 'soft-a', pinned: false }); const m = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, missingTok.deps); assert.equal(m.status, 502); assert.equal(m.json.error.code, 'M4_BAD_RECEIPT')
  const other = fixture(); other.calls.length = 0; other.m4.hardEraseService.preview = async (args) => ({ ...(await fixture().m4.hardEraseService.preview(args)), memoryId: 'wrong-id' }); const w = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, other.deps); assert.equal(w.status, 502); assert.equal(w.json.error.code, 'M4_BAD_RECEIPT')
  const noHard = fixture({ noHard: true }); const n = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, noHard.deps); assert.equal(n.status, 503); assert.equal(n.json.error.code, 'M4_UNAVAILABLE'); assert.equal(noHard.calls.length, 0)
  const boom = fixture(); boom.m4.hardEraseService.preview = async () => { throw new Error('disk raw at D:/secret') }; const b = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, boom.deps); assert.equal(b.status, 503); assert.equal(b.res.body.includes('secret'), false)
  for (const method of ['GET', 'PUT', 'DELETE']) { const t = fixture(); const z = await call(method, '/soft-memories/soft-a/forget/preview', undefined, t.deps); assert.equal(z.status, 405); assert.equal(t.calls.length, 0) }
  assert.equal((await call('POST', '/soft-memories/soft-a/forget/confirm', { sessionId: SESSION }, fixture().deps)).status, 404)
})

await check('软记忆忘记预览之后：仍复用旧 erase/confirm 两击，仅 erased===true 才成功', async () => {
  const t = fixture(); const p = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, t.deps); assert.equal(p.status, 200); const token = p.json.data.eraseToken
  const c = await call('POST', '/memories/soft-a/erase/confirm', { eraseToken: token, confirm: true }, t.deps); assert.equal(c.status, 200); assert.equal(c.json.data.erased, true); assert.equal(c.json.data.memoryId, 'soft-a'); assert.deepEqual(t.calls.at(-1), ['hard.confirm', { id: 'soft-a', eraseToken: token, userId: 'trusted-local', confirm: true }])
  const no = fixture({ eraseResult: false }); const cP = await call('POST', '/soft-memories/soft-a/forget/preview', { sessionId: SESSION }, no.deps); assert.equal(cP.status, 200); const x = await call('POST', '/memories/soft-a/erase/confirm', { eraseToken: 'one-time-token', confirm: true }, no.deps); assert.equal(x.status, 502); assert.equal(x.json.error.code, 'M4_ERASE_NOT_CONFIRMED'); assert.equal(x.json.ok, false); assert.equal(x.json.data, undefined)
})

await check('任务投影：只透传官方 sessionId 与服务端规范化投影；未知会话/坏回执/未知状态不编造成功', async () => {
  const t = fixture(); const x = await call('GET', '/task-continuity?sessionId=' + SESSION, undefined, t.deps); assert.equal(x.status, 200); assert.equal(x.json.data.status, 'active'); assert.equal(x.json.data.task.goal, '完成报告'); assert.deepEqual(t.calls[0], ['tasks.project', { sessionId: SESSION }])
  t.state.task = { version: 0, scope: null, ttlMs: 3600000, evaluatedAt: '2026-12-20T12:00:00Z', status: 'none', reason: 'no-task', task: null }; const n = await call('GET', '/task-continuity?sessionId=' + SESSION, undefined, t.deps); assert.equal(n.status, 200); assert.equal(n.json.data.status, 'none'); assert.equal(n.json.data.task, null)
  for (const q of ['', '?sessionId=', '?sessionId=' + SESSION + '&userId=attacker', '?sessionId=' + SESSION + '&sessionId=' + SESSION, '?sessionId=' + SESSION + '&workspace=x', '?sessionId=%20x']) { const b = fixture(); const z = await call('GET', '/task-continuity' + q, undefined, b.deps); assert.equal(z.status, 400, q); assert.equal(b.calls.length, 0) }
  for (const bad of [null, {}, { status: 'done' }, { status: 'active' }, []]) { const b = fixture(); b.state.task = bad; const z = await call('GET', '/task-continuity?sessionId=' + SESSION, undefined, b.deps); assert.equal(z.status, 502); assert.equal(z.json.error.code, 'M4_BAD_RECEIPT') }
  const unk = fixture(); unk.tasks.projectForSession = async () => { throw Object.assign(new Error('sqlite detail C:/secret'), { code: 'TASK_CONTINUITY_CORRUPT_STATE' }) }; const u = await call('GET', '/task-continuity?sessionId=' + SESSION, undefined, unk.deps); assert.equal(u.status, 503); assert.equal(u.json.error.code, 'TASK_CONTINUITY_CORRUPT_STATE'); assert.equal(u.res.body.includes('secret'), false)
  const generic = fixture(); generic.tasks.projectForSession = async () => { throw new Error('unknown storage raw') }; const g = await call('GET', '/task-continuity?sessionId=' + SESSION, undefined, generic.deps); assert.equal(g.status, 503); assert.equal(g.json.error.code, 'M4_UNAVAILABLE'); assert.equal(g.res.body.includes('unknown storage raw'), false)
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await call(method, '/task-continuity?sessionId=' + SESSION, {}, t.deps)).status, 405)
})

await check('任务指令：显式结构化白名单重建 start/correct，绝不由自然语言猜状态或接收自报 evidence/actor', async () => {
  const t = fixture(); const directive = { type: 'start', goal: '  产出验证报告  ', steps: ['收集读数', { id: 's2', text: '写报告', requires: { kind: 'file', path: 'out/report.md', sha256: 'abc' } }], blockers: ['等待确认'] }
  const x = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive }, t.deps); assert.equal(x.status, 200); assert.equal(x.json.data.status, 'applied'); assert.equal(x.json.data.taskId, 'task-1'); assert.deepEqual(Object.keys(x.json.data).sort(), ['idempotent', 'logSeq', 'persisted', 'status', 'taskId']); assert.equal(x.res.body.includes('internal-event'), false); assert.equal(x.res.body.includes('should-not-leak'), false)
  assert.equal(t.calls[0][0], 'tasks.record'); assert.match(t.calls[0][1].requestId, /^v14task-[0-9a-f-]{36}$/); assert.deepEqual({ ...t.calls[0][1], requestId: '<host-key>' }, { sessionId: SESSION, requestId: '<host-key>', directive: { type: 'start', goal: '  产出验证报告  ', steps: ['收集读数', { id: 's2', text: '写报告', requires: { kind: 'file', path: 'out/report.md', sha256: 'abc' } }], blockers: ['等待确认'] } }); assert.equal('userId' in t.calls[0][1], false)
  const correct = fixture(); const y = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'correct', blockers: ['新阻碍'] } }, correct.deps); assert.equal(y.status, 200); assert.match(correct.calls[0][1].requestId, /^v14task-/); assert.deepEqual({ ...correct.calls[0][1], requestId: '<host-key>' }, { sessionId: SESSION, requestId: '<host-key>', directive: { type: 'correct', blockers: ['新阻碍'] } })
  for (const type of ['continue', 'cancel', 'complete']) { const q = fixture(); const z = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type } }, q.deps); assert.equal(z.status, 200); assert.match(q.calls[0][1].requestId, /^v14task-/); assert.deepEqual({ ...q.calls[0][1], requestId: '<host-key>' }, { sessionId: SESSION, requestId: '<host-key>', directive: { type } }) }
  for (const directiveBad of [null, [], {}, { type: 'guess' }, { type: 'start' }, { type: 'start', goal: '   ' }, { type: 'correct' }, { type: 'continue', goal: 'x' }, { type: 'complete', evidence: [] }, { type: 'start', goal: 'x', evidence: ['verified'] }, { type: 'start', goal: 'x', actor: 'user' }, { type: 'start', goal: 'x', steps: '一行步' }, { type: 'start', goal: 'x', steps: [] .concat(Array(66).fill('a')) }, { type: 'start', goal: 'x', steps: [{ text: 'ok', evidence: 'x' }] }, { type: 'start', goal: 'x', steps: [{ text: 'ok', requires: { kind: 'file', path: 7 } }] }, { type: 'start', goal: 'x', blockers: [1] }, { type: 'cancel', goal: 'x' }]) { const b = fixture(); const z = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: directiveBad }, b.deps); assert.equal(z.status, 400, JSON.stringify(directiveBad)); assert.equal(b.calls.length, 0) }
  for (const badBody of [{ sessionId: SESSION, directive: { type: 'complete' }, actor: 'user' }, { sessionId: SESSION, directive: { type: 'complete' }, evidence: [] }, { directive: { type: 'complete' } }]) { const b = fixture(); const z = await call('POST', '/task-continuity/directives', badBody, b.deps); assert.equal(z.status, 400, JSON.stringify(badBody)); assert.equal(b.calls.length, 0) }; const unknownSession = fixture(); unknownSession.tasks.recordDirectiveForSession = async (args) => { unknownSession.calls.push(['tasks.record', args]); throw Object.assign(new Error('secret private sqlite message'), { code: 'TASK_CONTINUITY_BAD_REQUEST' }) }; const unknownResult = await call('POST', '/task-continuity/directives', { sessionId: 'unknown-session', directive: { type: 'complete' } }, unknownSession.deps); assert.equal(unknownResult.status, 400); assert.equal(unknownResult.json.error.code, 'TASK_CONTINUITY_BAD_REQUEST'); assert.equal(unknownResult.res.body.includes('secret private sqlite'), false); assert.equal(unknownSession.calls.length, 1)
})

await check('任务指令幂等键：宿主生成的键如实透传；调用者提供的键严格校验并仅转发，不能夹带scope/证据', async () => {
  const explicit = fixture(); const z = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' }, requestId: 'host-op-123' }, explicit.deps)
  assert.equal(z.status, 200); assert.deepEqual(explicit.calls[0], ['tasks.record', { sessionId: SESSION, directive: { type: 'complete' }, requestId: 'host-op-123' }])
  const retry = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' }, requestId: 'host-op-123' }, explicit.deps)
  assert.equal(retry.status, 200); assert.deepEqual(explicit.calls[1], ['tasks.record', { sessionId: SESSION, directive: { type: 'complete' }, requestId: 'host-op-123' }], '同一宿主键原样重放，由runtime的持久回执判幂等')
  for (const requestId of ['', ' leading', 'trailing ', 'a'.repeat(481), 'bad\nkey', 'bad\u0000key', 7, null, [], {}]) { const b = fixture(); const x = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' }, requestId }, b.deps); assert.equal(x.status, 400, JSON.stringify(requestId)); assert.equal(x.json.error.code, 'TASK_CONTINUITY_BAD_REQUEST'); assert.equal(b.calls.length, 0) }
})

await check('任务回执：ignored 不伪装成功，idempotent 如实回传，缺失/畸形回执拒绝，已知错误固定脱敏', async () => {
  const ignored = fixture(); ignored.state.receipt = { status: 'ignored', reason: 'no-active-task', idempotent: false, persisted: false, internalToken: 'secret' }; const x = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'continue' } }, ignored.deps); assert.equal(x.status, 200); assert.deepEqual(x.json.data, { status: 'ignored', reason: 'no-active-task', idempotent: false, persisted: false }); assert.equal(x.res.body.includes('secret'), false)
  const idem = fixture(); idem.state.receipt = { status: 'idempotent', idempotent: true, taskId: 'task-1', eventId: 'private', evidence: ['claimed'] }; const y = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' } }, idem.deps); assert.deepEqual(y.json.data, { status: 'idempotent', idempotent: true, taskId: 'task-1' })
  for (const bad of [null, {}, { status: 'ok' }, { status: 'applied', reason: 'Bad Reason With Spaces' }, { status: 'applied', taskId: 'x'.repeat(257) }, { status: 'applied', logSeq: -1 }]) { const t = fixture(); t.state.receipt = bad; const z = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' } }, t.deps); assert.equal(z.status, 502); assert.equal(z.json.error.code, 'M4_BAD_RECEIPT') }
  for (const [code, status] of [['TASK_CONTINUITY_STALE_TURN', 409], ['TASK_CONTINUITY_IDEMPOTENCY_CONFLICT', 409], ['TASK_CONTINUITY_UNTRUSTED_EVIDENCE', 403], ['TASK_CONTINUITY_INVALID_TTL', 400]]) { const t = fixture(); t.tasks.recordDirectiveForSession = async () => { throw Object.assign(new Error('raw internal detail at C:/secret'), { code }) }; const z = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' } }, t.deps); assert.equal(z.status, status); assert.equal(z.json.error.code, code); assert.equal(z.res.body.includes('secret'), false); assert.equal(z.res.body.includes('raw internal'), false) }
  const boom = fixture(); boom.tasks.recordDirectiveForSession = async () => { throw new Error('database locked secret') }; const b = await call('POST', '/task-continuity/directives', { sessionId: SESSION, directive: { type: 'complete' } }, boom.deps); assert.equal(b.status, 503); assert.equal(b.json.error.code, 'M4_UNAVAILABLE'); assert.equal(b.res.body.includes('secret'), false)
  for (const method of ['GET', 'PUT', 'DELETE']) assert.equal((await call(method, '/task-continuity/directives', undefined, fixture().deps)).status, 405)
  assert.equal((await call('GET', '/task-continuity/other?sessionId=' + SESSION, undefined, fixture().deps)).status, 404)
})

console.log('m4-v14-http: ' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
