/**
 * M4 普通/保护记忆 HTTP 测试。全部用注入的假服务；不接触真实 .exp、profile、模型或磁盘。
 * Run: node ui/tests/m4-memory-http.test.mjs
 */
import assert from 'node:assert/strict'
import { handleM4, M4_MEMORY_TYPES, M4_MEMORY_SCOPES } from '../api-m4.js'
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
function fixture() {
  const calls = []
  const memory = { id: 'm1', type: 'fact', scope: { kind: 'user', key: 'user' }, text: '用户喜欢黑咖啡。', source: 'user_manual', pinned: true, pinReason: '用户手动永久保护', version: '3', lifecycle: { state: 'live', visibility: 'visible' } }
  const memoryService = {
    async list(args) { calls.push(['list', args]); return { items: [{ memory_id: 'm1', kind: 'fact', scope_kind: 'user', scope_key: 'user', origin: 'user_manual', title: '用户喜欢黑咖啡。', current_version_no: 3, currentVersionId: 'v3', state: 'live', pins: [{ active: 1, pin_source: 'user_manual', pin_reason: '用户手动保护' }] }, { id: 'rule1', type: 'rule', scope: { kind: 'user', key: 'user' }, text: '规则正文', source: 'user_manual', pinned: false, version: '1', ruleManaged: true, activationState: 'active', ruleActive: true }], next_cursor: 'cursor-2' } },
    async create(args) { calls.push(['create', args]); return { memory: { ...memory, id: 'm-new', type: args.type, scope: args.scope, text: args.text, version: '1', source: 'user_manual', pinned: true } } },
    async update(args) { calls.push(['update', args]); const patch = args.patch; return { id: args.id, type: patch.type || 'fact', scope: patch.scope || memory.scope, text: patch.text || memory.text, source: 'user_manual', pinned: true, version: '4', pinReason: '用户手动永久保护' } },
    async releasePin(args) { calls.push(['releasePin', args]); return { id: args.id, type: 'fact', scope: memory.scope, text: memory.text, source: 'model_auto', pinned: false, version: '5', lifecycle: { state: 'live', visibility: 'hidden', temperature: 'cold', reason: 'governance' } } },
  }
  const hardEraseService = {
    async preview(args) { calls.push(['preview', args]); return { memoryId: args.id, baseVersion: '3', eraseToken: 'one-time-token', type: 'fact', scope: 'user', text: memory.text, pinned: true, impact: { versions: 3, pins: 1, wal: true, l0: false, audit: 'kept' }, expiresAt: '2026-12-19T16:00:00.000Z' } },
    async confirm(args) { calls.push(['confirmErase', args]); return { erased: true, alreadyErased: args.eraseToken === 'already', memoryId: args.id } },
  }
  const deps = { async getM4Dependencies() { return { enabled: true, migrated: true, operatorId: 'trusted-local', memoryService, hardEraseService } } }
  return { calls, deps, memory, memoryService, hardEraseService }
}

await check('缺注入/未迁移/服务缺失均明确拒绝，不伪造列表或成功', async () => {
  const cases = [[{}, 503, 'M4_DISABLED'], [{ async getM4Dependencies() { return null } }, 503, 'M4_DISABLED'], [{ async getM4Dependencies() { return { enabled: false, migrated: true } } }, 503, 'M4_DISABLED'], [{ async getM4Dependencies() { return { enabled: true, migrated: false } } }, 409, 'M4_NOT_MIGRATED'], [{ async getM4Dependencies() { throw new Error('secret') } }, 503, 'M4_DISABLED']]
  for (const [deps, status, code] of cases) { const x = await call('GET', '/memories', undefined, deps); assert.equal(x.status, status); assert.equal(x.json.ok, false); assert.equal(x.json.error.code, code); assert.equal(x.res.body.includes('secret'), false) }
  const x = await call('GET', '/memories', undefined, { getM4Dependencies: async () => ({ enabled: true, migrated: true }) })
  assert.equal(x.status, 503); assert.equal(x.json.error.code, 'M4_UNAVAILABLE')
  const createOnly = await call('POST', '/memories', { type: 'fact', scope: 'user', text: 'x' }, { getM4Dependencies: async () => ({ enabled: true, migrated: true, memoryService: { list: async () => ({ items: [] }) } }) })
  assert.equal(createOnly.status, 503); assert.equal(createOnly.json.error.code, 'M4_UNAVAILABLE')
})

await check('GET /m4/memories：规范化 raw 行，规则仅识别不混入普通项，分页与查询校验', async () => {
  const t = fixture(); const x = await call('GET', '/memories?limit=2&cursor=abc', undefined, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.ok, true); assert.equal(x.json.data.nextCursor, 'cursor-2'); assert.equal(x.json.data.items.length, 2)
  const a = x.json.data.items[0]; assert.equal(a.id, 'm1'); assert.equal(a.type, 'fact'); assert.equal(a.source, 'user_manual'); assert.equal(a.text, '用户喜欢黑咖啡。'); assert.equal(a.pinned, true); assert.equal(a.version, '3'); assert.equal(a.ruleManaged, false); assert.deepEqual(a.scope, { kind: 'user', key: 'user' })
  const r = x.json.data.items[1]; assert.equal(r.ruleManaged, true); assert.equal(r.ruleActive, true)
  assert.deepEqual(t.calls[0], ['list', { limit: 2, cursor: 'abc', userId: 'trusted-local' }]); assert.equal(x.res.body.includes('activation_state'), false)
  for (const q of ['?limit=0', '?limit=101', '?limit=x', '?cursor=' + 'a'.repeat(600)]) { const y = await call('GET', '/memories' + q, undefined, t.deps); assert.equal(y.status, 400, q); assert.equal(y.json.error.code, 'M4_INVALID_INPUT') }
  const noopts = fixture(); await call('GET', '/memories', undefined, noopts.deps); assert.deepEqual(noopts.calls[0], ['list', { limit: 50, userId: 'trusted-local' }])
})

await check('POST /m4/memories：只接受 type/scope/text，来源与操作者由服务端注入，不信任客户端', async () => {
  const t = fixture(); const x = await call('POST', '/memories', { type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '  喜欢先写测试。  ' }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.id, 'm-new'); assert.equal(x.json.data.pinned, true); assert.equal(x.json.data.source, 'user_manual')
  assert.deepEqual(t.calls[0], ['create', { type: 'preference', scope: { kind: 'workspace', key: 'proj-a' }, text: '喜欢先写测试。', userId: 'trusted-local' }])
  const user = fixture(); await call('POST', '/memories', { type: 'fact', scope: 'user', text: '简短事实' }, user.deps); assert.deepEqual(user.calls[0][1].scope, { kind: 'user', key: 'user' })
  for (const bad of [{ type: 'fact', scope: 'thread', text: 'x' }, { type: 'fact', scope: { kind: 'thread', key: 's1' }, text: 'x' }, { type: 'rule', scope: 'user', text: 'x' }, { type: 'fact', scope: 'user', text: '   ' }, { type: 'fact', scope: 'project', text: 'x' }, { type: 'fact', scope: 'user', text: 'x', userId: 'attacker' }, { type: 'fact', scope: 'user', text: 'x', source: 'model_auto' }, { type: 'fact', scope: 'user', text: 'x', pinned: false }, { type: 'fact', scope: 'user', text: 'a'.repeat(8001) }]) {
    const b = fixture(); const y = await call('POST', '/memories', bad, b.deps); assert.equal(y.status, 400, JSON.stringify(bad)); assert.equal(y.json.error.code, 'M4_INVALID_INPUT'); assert.equal(b.calls.length, 0)
  }
  assert.equal((await call('POST', '/memories', [], t.deps)).status, 400)
  assert.equal((await call('POST', '/memories', 'not-json', t.deps)).status, 400)
  assert.deepEqual(M4_MEMORY_TYPES.includes('rule'), false); assert.deepEqual(M4_MEMORY_SCOPES, ['user', 'workspace', 'project'])
})

await check('PATCH /m4/memories/:id：必须带 baseVersion 并产生新版本，不静默改原文', async () => {
  const t = fixture(); const x = await call('PATCH', '/memories/m1', { baseVersion: '3', text: '更新后的事实。', type: 'preference' }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.version, '4'); assert.equal(x.json.data.text, '更新后的事实。'); assert.equal(x.json.data.pinned, true)
  assert.deepEqual(t.calls[0], ['update', { id: 'm1', baseVersion: '3', patch: { text: '更新后的事实。', type: 'preference' }, userId: 'trusted-local' }])
  for (const bad of [{ text: 'x' }, { baseVersion: '3' }, { baseVersion: '3', text: 'x', pinned: false }, { baseVersion: '3', text: 'x', source: 'user_manual' }, { baseVersion: '3', type: 'rule' }, { baseVersion: '', text: 'x' }]) { const b = fixture(); const y = await call('PATCH', '/memories/m1', bad, b.deps); assert.equal(y.status, 400); assert.equal(b.calls.length, 0) }
  const same = fixture(); same.memoryService.update = async (args) => ({ id: args.id, type: 'fact', scope: 'user', text: '未变', pinned: true, version: '3', source: 'user_manual' });
  const s = await call('PATCH', '/memories/m1', { baseVersion: '3', text: '未变' }, same.deps); assert.equal(s.status, 502); assert.equal(s.json.error.code, 'M4_VERSION_NOT_ADVANCED')
})

await check('POST /:id/release-pin：二次确认、版本校验，如实回传释放后的隐藏状态', async () => {
  const t = fixture()
  for (const bad of [{ baseVersion: '3' }, { baseVersion: '3', confirm: false }, { confirm: true }, {}]) { const b = fixture(); const y = await call('POST', '/memories/m1/release-pin', bad, b.deps); assert.equal(y.status, 400, JSON.stringify(bad)); assert.equal(b.calls.length, 0) }
  const ok = await call('POST', '/memories/m1/release-pin', { baseVersion: '3', confirm: true }, t.deps)
  assert.equal(ok.status, 200); assert.equal(ok.json.data.pinned, false); assert.equal(ok.json.data.lifecycle.visibility, 'hidden'); assert.equal(ok.json.data.lifecycle.state, 'live'); assert.deepEqual(t.calls[0], ['releasePin', { id: 'm1', baseVersion: '3', userId: 'trusted-local', confirm: true }])
  const still = fixture(); still.memoryService.releasePin = async () => ({ id: 'm1', type: 'fact', scope: 'user', text: 'x', source: 'model_auto', pinned: true, version: '4' })
  const y = await call('POST', '/memories/m1/release-pin', { baseVersion: '3', confirm: true }, still.deps); assert.equal(y.status, 409); assert.equal(y.json.error.code, 'M4_RELEASE_NOT_EFFECTIVE')
  const conflict = fixture(); conflict.memoryService.releasePin = async () => { const e = new Error('sqlite locked at C:/secret/path'); e.code = 'M4_VERSION_CONFLICT'; throw e }
  const z = await call('POST', '/memories/m1/release-pin', { baseVersion: '2', confirm: true }, conflict.deps); assert.equal(z.status, 409); assert.equal(z.json.error.code, 'M4_VERSION_CONFLICT'); assert.equal(z.res.body.includes('sqlite'), false); assert.equal(z.res.body.includes('secret/path'), false)
})

await check('硬擦除 preview：只读服务端影响预览和一次性令牌，不执行擦除；缺服务明确不可用', async () => {
  const no = fixture(); delete no.deps.getM4Dependencies; no.deps.getM4Dependencies = async () => ({ enabled: true, migrated: true, operatorId: 'trusted-local', memoryService: no.memoryService })
  const n = await call('POST', '/memories/m1/erase/preview', {}, no.deps); assert.equal(n.status, 503); assert.equal(n.json.error.code, 'M4_UNAVAILABLE')
  const t = fixture(); const x = await call('POST', '/memories/m1/erase/preview', {}, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.memoryId, 'm1'); assert.equal(x.json.data.eraseToken, 'one-time-token'); assert.equal(x.json.data.baseVersion, '3'); assert.equal(x.json.data.irreversible, true); assert.equal(x.json.data.impact.length, 5); assert.equal(x.json.data.impact.some((line) => line.includes('3')), true)
  assert.deepEqual(t.calls[0], ['preview', { id: 'm1', userId: 'trusted-local' }]); assert.equal(t.calls.some((c) => c[0] === 'confirmErase'), false)
  const b = fixture(); assert.equal((await call('POST', '/memories/m1/erase/preview', { force: true }, b.deps)).status, 400); assert.equal(b.calls.length, 0)
  const bad = fixture(); bad.hardEraseService.preview = async () => ({ memoryId: 'other', eraseToken: 't' }); const q = await call('POST', '/memories/m1/erase/preview', {}, bad.deps); assert.equal(q.status, 502)
  const missing = fixture(); missing.hardEraseService.preview = async () => ({ memoryId: 'm1' }); const w = await call('POST', '/memories/m1/erase/preview', {}, missing.deps); assert.equal(w.status, 502)
})

await check('硬擦除 confirm：再次确认令牌和操作者，幂等回执如实显示，内部错误脱敏', async () => {
  const t = fixture()
  for (const bad of [{ eraseToken: 'one-time-token' }, { eraseToken: 'one-time-token', confirm: false }, { confirm: true }, { eraseToken: '', confirm: true }, { eraseToken: 'tok', confirm: true, id: 'other' }]) { const b = fixture(); const y = await call('POST', '/memories/m1/erase/confirm', bad, b.deps); assert.equal(y.status, 400, JSON.stringify(bad)); assert.equal(b.calls.length, 0) }
  const x = await call('POST', '/memories/m1/erase/confirm', { eraseToken: 'one-time-token', confirm: true }, t.deps)
  assert.equal(x.status, 200); assert.equal(x.json.data.erased, true); assert.equal(x.json.data.alreadyErased, false); assert.equal(x.json.data.memoryId, 'm1'); assert.deepEqual(t.calls[0], ['confirmErase', { id: 'm1', eraseToken: 'one-time-token', userId: 'trusted-local', confirm: true }])
  const again = await call('POST', '/memories/m1/erase/confirm', { eraseToken: 'already', confirm: true }, t.deps); assert.equal(again.status, 200); assert.equal(again.json.data.alreadyErased, true)
  const lied = fixture(); lied.hardEraseService.confirm = async () => ({ erased: false, memoryId: 'm1' }); const l = await call('POST', '/memories/m1/erase/confirm', { eraseToken: 't', confirm: true }, lied.deps); assert.equal(l.status, 502); assert.equal(l.json.error.code, 'M4_ERASE_NOT_CONFIRMED')
  const boom = fixture(); boom.hardEraseService.confirm = async () => { const e = new Error('physical delete failed at C:/secret/.exp'); e.code = 'M4_STORAGE_ERROR'; throw e }; const z = await call('POST', '/memories/m1/erase/confirm', { eraseToken: 't', confirm: true }, boom.deps); assert.equal(z.status, 500); assert.equal(z.res.body.includes('secret'), false); assert.equal(z.res.body.includes('physical delete'), false); assert.equal(z.json.error.code, 'M4_STORAGE_ERROR')
})

await check('兼容内核 MemoryService 的直接输出：derived 可见性与 M4_MEMORY_* 错误脱敏', async () => {
  const t = fixture()
  t.memoryService.list = async () => ({ items: [{ id: 'm9', memoryId: 'm9', kind: 'preference', type: 'preference', text: '模型自动保护的偏好。', scope: { kind: 'project', key: 'proj-a' }, revision: 4, version: 4, source: 'model_auto', origin: 'model_inferred', pinned: true, pins: [{ active: true, pinClass: 'model_auto', pinReason: '模型推断为长期偏好' }], state: 'live', activationState: null, derived: { visibility: 'hidden', temperature: 'cold', hidden: true, reason: 'governance' } }], nextCursor: null })
  const x = await call('GET', '/memories', undefined, t.deps); assert.equal(x.status, 200); const m = x.json.data.items[0]
  assert.equal(m.type, 'preference'); assert.equal(m.version, '4'); assert.equal(m.source, 'model_auto'); assert.equal(m.pinned, true); assert.equal(m.pinReason, '模型推断为长期偏好'); assert.equal(m.ruleManaged, false); assert.equal(m.lifecycle.state, 'live'); assert.equal(m.lifecycle.visibility, 'hidden'); assert.equal(m.lifecycle.temperature, 'cold'); assert.equal(x.json.data.nextCursor, null)
  const err = fixture(); err.memoryService.update = async () => { const e = new Error('internal sqlite detail at C:/secret'); e.code = 'M4_MEMORY_NOT_EDITABLE'; throw e }
  const y = await call('PATCH', '/memories/m1', { baseVersion: '3', text: '改' }, err.deps); assert.equal(y.status, 409); assert.equal(y.json.error.code, 'M4_MEMORY_NOT_EDITABLE'); assert.match(y.json.error.message, /不可在此修改/); assert.equal(y.res.body.includes('sqlite'), false); assert.equal(y.res.body.includes('secret'), false)
  const notFound = fixture(); notFound.memoryService.update = async () => { const e = new Error('not found'); e.code = 'M4_MEMORY_NOT_FOUND'; throw e }
  const z = await call('PATCH', '/memories/m1', { baseVersion: '3', text: '改' }, notFound.deps); assert.equal(z.status, 404); assert.equal(z.json.error.code, 'M4_MEMORY_NOT_FOUND'); assert.equal(z.json.error.message.includes('not found'), false)
})

await check('未知记忆子路径/错误方法与 body 过大/非 JSON 均结构化错误', async () => {
  const t = fixture()
  const a = await call('GET', '/memories/m1/erase', undefined, t.deps); assert.equal(a.status, 404); assert.equal(a.json.error.code, 'M4_NOT_FOUND')
  assert.equal((await call('DELETE', '/memories/m1', undefined, t.deps)).status, 405)
  assert.equal((await call('PUT', '/memories', {}, t.deps)).status, 405)
  assert.equal((await call('DELETE', '/memories', undefined, t.deps)).status, 405)
  const big = await call('POST', '/memories', JSON.stringify({ type: 'fact', scope: 'user', text: 'x'.repeat(1100000) }), t.deps); assert.equal(big.status, 413); assert.equal(big.json.ok, false)
})

console.log(`m4-memory-http: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
