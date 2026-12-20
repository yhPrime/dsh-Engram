import test from 'node:test'
import assert from 'node:assert/strict'
import { createSoftMemoryService } from '../m4/soft-memory-service.js'
import { SOFT_MEMORY_SERVICE_CODES } from '../m4/soft-memory-service.js'
import { normalizeWorkspaceKey } from '../continuity/bind.js'

const T = '2026-12-20T13:00:00.000Z'
function fixture() {
  const rows = []; const seenResolvers = []; let extracts = 0
  const m4 = { softMemory: { record: async (payload) => { rows.push(payload); return { outcome: 'recorded', memoryId: 'm4m_test_' + rows.length, versionId: 'm4mv_test_' + rows.length, idempotent: false } } } }
  const scopes = new Map([['sess-a', { workspaceKey: 'D:/Work/Alpha' }], ['sess-b', { workspaceKey: 'E:/Work/Beta' }]])
  const service = createSoftMemoryService({ enabled: true, m4, clock: () => new Date(T), resolveContextFor: (observed) => { seenResolvers.push(observed); return scopes.get(observed.sessionId) || null }, extract: async (snapshot) => { extracts += 1; return { version: 1, items: [{ kind: 'preference', text: '会话作用域偏好 ' + snapshot.turnId, confidence: 0.9 }], provider: 'fake', model: 'fake', finish: 'stop', usage: { totalTokens: 12 } } } })
  return { rows, seenResolvers, service, extracts: () => extracts, scopes }
}
const source = (sessionId, turnId, extra = {}) => ({ sessionId, turnId, messages: [{ messageId: 'mu-' + turnId, role: 'user', text: '这是普通用户对话；scope 只能由可信宿主解析，不能从这段文字或额外字段决定。' }], ...extra })

test('V14-SCOPE-01 each observed session gets its own trusted workspace scope; model/dialogue text never supplies scope', async () => {
  const f = fixture()
  const a = f.service.schedule(source('sess-a', 'turn-a'))
  assert.equal(a.accepted, true); const ra = await a.done
  assert.equal(ra.status, 'completed'); assert.deepEqual(ra.scope, { kind: 'workspace', key: normalizeWorkspaceKey('D:/Work/Alpha') })
  const b = await f.service.extractNow(source('sess-b', 'turn-b'))
  assert.equal(b.status, 'completed'); assert.deepEqual(b.scope, { kind: 'workspace', key: normalizeWorkspaceKey('E:/Work/Beta') })
  assert.equal(f.rows.length, 2); assert.equal(f.rows[0].scope.key, normalizeWorkspaceKey('D:/Work/Alpha')); assert.equal(f.rows[1].scope.key, normalizeWorkspaceKey('E:/Work/Beta')); assert.notEqual(f.rows[0].scope.key, f.rows[1].scope.key)
  assert.equal(f.seenResolvers.length, 2)
  for (const seen of f.seenResolvers) { assert.deepEqual(Object.keys(seen).sort(), ['sessionId', 'turnId']); assert.equal(Object.isFrozen(seen), true) }
  assert.deepEqual(f.rows[0].provenance.sessionId, 'sess-a'); assert.deepEqual(f.rows[1].provenance.sessionId, 'sess-b')
})

test('V14-SCOPE-02 unknown/erroring resolver fails closed before any model extraction, and per-turn fields/authority injections are rejected', async () => {
  const f = fixture(); let resolved = 0
  const original = f.service.schedule
  const unknown = f.service.schedule(source('sess-unknown', 'turn-x')); assert.equal(unknown.accepted, false); assert.equal(unknown.reason, 'scope-unavailable'); assert.equal(unknown.code, SOFT_MEMORY_SERVICE_CODES.SCOPE_UNAVAILABLE); assert.equal(f.extracts(), 0)
  const scoped = f.service.schedule(source('sess-a', 'turn-x', { scope: { kind: 'workspace', key: 'evil' } })); assert.equal(scoped.accepted, false); assert.equal(scoped.reason, 'invalid-input'); assert.equal(f.extracts(), 0); assert.equal(f.rows.length, 0)
  const pinned = f.service.schedule(source('sess-a', 'turn-y', { authority: 'user', pinned: true })); assert.equal(pinned.accepted, false); assert.equal(pinned.code, SOFT_MEMORY_SERVICE_CODES.INVALID_INPUT); assert.equal(f.extracts(), 0)
  await assert.rejects(() => f.service.extractNow(source('sess-unknown', 'turn-z')), (e) => e.code === SOFT_MEMORY_SERVICE_CODES.SCOPE_UNAVAILABLE)
  assert.equal(f.extracts(), 0); assert.equal(f.rows.length, 0)
  assert.throws(() => createSoftMemoryService({ enabled: true, m4: { softMemory: { record: async () => ({ outcome: 'duplicate_noop' }) } }, resolveContextFor: 'not-a-function' }), /resolveContextFor must be a trusted function/)
})

test('V14-SCOPE-03 a throwing trusted resolver fails closed, not a fallback to shared context', async () => {
  let extractCalls = 0
  const svc = createSoftMemoryService({ enabled: true, m4: { softMemory: { record: async () => ({ outcome: 'recorded', memoryId: 'm', versionId: 'v' }) } }, context: { workspaceKey: 'D:/fallback-must-not-be-used' }, resolveContextFor: () => { throw new Error('host mapping unavailable') }, extract: async () => { extractCalls += 1; return { version: 1, items: [] } } })
  const r = svc.schedule(source('sess-a', 'turn-a')); assert.equal(r.accepted, false); assert.equal(r.reason, 'scope-unavailable'); assert.equal(extractCalls, 0)
  await assert.rejects(() => svc.extractNow(source('sess-a', 'turn-b')), (e) => e.code === SOFT_MEMORY_SERVICE_CODES.SCOPE_UNAVAILABLE); assert.equal(extractCalls, 0)
})
