import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openEngramRuntime, openWriterConnection, migrateDatabase, writeStoreStateAtomic, primaryDbPath, detectActiveWriter } from '../persistence/index.js'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { createHardEraseUiAdapter } from '../m4/hard-erase-ui-adapter.js'
import {
  createHardEraseLifecycleController, HardEraseLifecycleError, HARD_ERASE_LIFECYCLE_CODES,
  HARD_ERASE_LIFECYCLE_VERSION, HARD_ERASE_LIFECYCLE_DEFAULT_TIMEOUTS,
} from '../m4/hard-erase-lifecycle.js'

const roots = []
process.on('exit', () => { for (const d of roots) { try { fs.rmSync(d, { recursive: true, force: true }) } catch {} } })
const FIXED_POLICY = { version: 'm4-hard-erase-lifecycle-fixture-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 20, maxAutoPinsPerTurn: 5 }
const TARGET = 'LIFECYCLE-TARGET-SECRET-7f32 这条普通事实必须被真实擦除。'
const OTHER = 'LIFECYCLE-OTHER-KEEP-94a1 这条普通事实必须幸存。'
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
function deferred() { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej }); return { promise, resolve, reject } }
function newDataDir() { const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m4erase-lifecycle-')); roots.push(base); const data = path.join(base, 'data'); fs.mkdirSync(data, { recursive: true }); return { base, data } }
function seedData(data) { const db = openWriterConnection(primaryDbPath(data)); migrateDatabase(db, { appliedBy: 'm4-hard-erase-lifecycle-test', targetVersion: 5 }); db.close(); writeStoreStateAtomic(data, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'g-m4-hard-erase-lifecycle', schemaVersion: 5 }) }
function nominateArgs(callId, text) { const args = { kind: 'fact', text, reason: 'm4 lifecycle fixture' }; return { version: 1, sourceToolCallId: callId, rawArgs: args, rawArgsHash: sha256Hex(canonicalJson(args)), sessionId: 'sess-m4lifecycle', turnId: 'turn-m4lifecycle', workspaceKey: 'workspace:w', mode: 'on', actorKind: 'model', actorId: 'model:' + callId, policy: FIXED_POLICY, validation: { decision: 'auto_pin', normalized: { kind: 'fact', text, reason: args.reason, scope: { kind: 'workspace', key: 'workspace:w' }, sourceRefs: ['user:sql'] } } } }
function listFilesRecursive(dir) { const out = []; if (!fs.existsSync(dir)) return out; for (const entry of fs.readdirSync(dir, { withFileTypes: true })) { const full = path.join(dir, entry.name); if (entry.isDirectory()) out.push(...listFilesRecursive(full)); else if (entry.isFile()) out.push(full) } return out }
function anyFileContains(dir, needle) { const bytes = Buffer.from(needle, 'utf8'); return listFilesRecursive(dir).some((file) => fs.readFileSync(file).includes(bytes)) }
function rawDbContains(data, needle) { return fs.readFileSync(primaryDbPath(data)).includes(Buffer.from(needle, 'utf8')) }
async function buildHarness(data, hooks = {}) {
  seedData(data)
  const events = []
  const calls = { quiesce: 0, close: 0, reopen: 0, verifyOpen: 0 }
  const live = new Set()
  const inflight = new Set()
  const deps = { current: null }
  let current = null
  let accepting = false
  let opened = 0
  let seq = 0
  async function openSession(tag) {
    seq += 1
    const actor = await openEngramRuntime({ dataDir: data, actor: 'm4-lifecycle-test', actorId: 'lifecycle:' + tag + ':' + seq, processEpoch: 'mep_lifecycle_' + seq })
    let closed = false
    const session = {
      token: 'session-' + tag + '-' + seq,
      get closed() { return closed },
      get actor() { return actor },
      getM4Dependencies() { return closed ? null : { enabled: true, migrated: true, m4: actor.m4, readService: actor.m4.read, flags: { continuityAssembly: true }, sessionTag: tag } },
      async close() { if (closed) return; closed = true; await actor.close() },
    }
    return session
  }
  const first = await openSession('initial')
  current = first; accepting = true; live.add(first); opened = 1; deps.current = first.getM4Dependencies()
  async function openInitial() { return first }
  function track(taskFactory) { if (!accepting) throw new Error('test admission gate closed'); const p = Promise.resolve().then(taskFactory); inflight.add(p); p.then(() => inflight.delete(p), () => inflight.delete(p)); return p }
  const supervisor = {
    async quiesce(session, ctx) {
      calls.quiesce += 1
      events.push('quiesce:begin')
      if (hooks.quiesce) await hooks.quiesce(session, ctx, calls.quiesce)
      if (session !== current || !accepting) throw new Error('SESSION_NOT_ADMITTING')
      accepting = false
      if (hooks.quiesceGate) await hooks.quiesceGate
      if (hooks.quiesceReturnFalse) return { ok: false }
      await Promise.allSettled([...inflight])
      events.push('quiesce:drained')
      return { ok: true, drained: true, epoch: opened }
    },
    async close(session, ctx) {
      calls.close += 1
      events.push('close:begin')
      if (hooks.close) await hooks.close(session, ctx, calls.close)
      if (hooks.skipClose) return { ok: true }
      if (session !== current) throw new Error('CLOSING_NOT_CURRENT')
      await session.close()
      live.delete(session)
      current = null
      events.push('close:done')
      return { ok: true }
    },
    async reopen(ctx) {
      calls.reopen += 1
      events.push('reopen:begin')
      if (hooks.reopen) await hooks.reopen(ctx, calls.reopen)
      if (hooks.failReopenCount && calls.reopen <= hooks.failReopenCount) throw new Error('SECRET_RAW_REOPEN_DIAGNOSTIC')
      const next = await openSession('reopened-' + calls.reopen)
      live.add(next); opened += 1; current = next; accepting = true
      deps.current = next.getM4Dependencies()
      events.push('reopen:opened')
      return next
    },
  }
  async function verifyOpen(session) { calls.verifyOpen += 1; events.push('verify:open'); assert.equal(session.getM4Dependencies() !== null, true); assert.equal(deps.current !== null, true); return true }
  async function shutdown() { accepting = false; for (const session of [...live]) { try { await session.close() } catch {} live.delete(session) } current = null }
  return { first, supervisor, verifyOpen, events, calls, deps, track, shutdown, get current() { return current }, live, inflight, setAccepting(v) { accepting = v === true }, hooks }
}
async function putFact(actor, callId, text) { const r = await actor.m4.candidates.nominate(nominateArgs(callId, text)); assert.equal(typeof r.memoryId, 'string', JSON.stringify(r)); return r.memoryId }
async function expectLifecycleError(action, code) { let error = null; try { await (typeof action === 'function' ? action() : action) } catch (e) { error = e } assert.ok(error, 'expected ' + code); assert.ok(error instanceof HardEraseLifecycleError, 'must be HardEraseLifecycleError: ' + (error && error.name)); assert.equal(error.code, code); assert.equal(typeof error.message, 'string'); assert.ok(error.message.length > 0 && error.message.length <= 500); return error }

test('M4-ERASE-LIFECYCLE-01 factory validation, frozen policy and typed inputs', async () => {
  const { base, data } = newDataDir()
  const adapter = { preview: async () => ({}), confirm: async () => ({ erased: true }) }
  const session = { getM4Dependencies() { return { ready: true } } }
  const supervisor = { quiesce: async () => ({ ok: true }), close: async () => ({ ok: true }), reopen: async () => ({ getM4Dependencies() { return { ready: true } } }) }
  for (const bad of [null, [], { dataDir: data }, { dataDir: data, adapter, supervisor }, { dataDir: '', adapter, supervisor, session }, { dataDir: data, adapter: {}, supervisor, session }, { dataDir: data, adapter, supervisor: {}, session }, { dataDir: data, adapter, supervisor, session: null }, { dataDir: data, adapter, supervisor, session, unknown: true }, { dataDir: data, adapter, supervisor, session, verifyOpen: true }, { dataDir: data, adapter, supervisor, session, now: 12 }, { dataDir: data, adapter, supervisor, session, timeouts: null }, { dataDir: data, adapter, supervisor, session, timeouts: { quiesceMs: 0 } }, { dataDir: data, adapter, supervisor, session, timeouts: { closeMs: 3600001 } }, { dataDir: data, adapter, supervisor, session, timeouts: { eraseMs: 1.5 } }, { dataDir: data, adapter, supervisor, session, timeouts: { reopenMs: 10, extra: 1 } }]) {
    await expectLifecycleError(() => createHardEraseLifecycleController(bad), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  }
  let now = 1766000000000
  const controller = createHardEraseLifecycleController({ dataDir: data, adapter, supervisor, session, now: () => now })
  assert.equal(controller.version, HARD_ERASE_LIFECYCLE_VERSION)
  assert.equal(Object.isFrozen(controller), true)
  assert.equal(Object.isFrozen(controller.policy), true)
  assert.equal(controller.policy.mediaLevelSanitisation, false)
  assert.equal(controller.policy.externalCopies, 'untouched')
  assert.deepEqual(controller.policy.timeouts, HARD_ERASE_LIFECYCLE_DEFAULT_TIMEOUTS)
  assert.equal(Object.keys(controller).sort().join(','), 'confirm,policy,preview,retryReopen,status,version')
  const s = controller.status()
  assert.equal(Object.isFrozen(s), true)
  assert.deepEqual({ state: s.state, phase: s.phase, busy: s.busy, sessionEpoch: s.sessionEpoch, totalErases: s.totalErases, reopenAllowed: s.reopenAllowed, lastError: s.lastError, lastReceipt: s.lastReceipt }, { state: 'ready', phase: 'ready', busy: false, sessionEpoch: 0, totalErases: 0, reopenAllowed: false, lastError: null, lastReceipt: null })
  await expectLifecycleError(() => controller.confirm(null), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.confirm({ id: 'm4m_abcdef', eraseToken: 'm4et_value', confirm: false }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.confirm({ id: 'm4m_abcdef', eraseToken: 'm4et_value', confirm: true, extra: 1 }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.confirm({ id: 'bad id', eraseToken: 'm4et_value', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.confirm({ id: 'm4m_abcdef', eraseToken: 'bad\u0000token', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.confirm({ id: 'm4m_abcdef', eraseToken: 'm4et_value', userId: 7, confirm: true }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.retryReopen(), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
  await expectLifecycleError(() => controller.retryReopen({ confirm: false }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
  assert.equal(controller.status().state, 'ready')
  assert.equal(controller.status().lastStartedAt, null)
  now += 1000; const pv = await controller.preview({ id: 'fake' }); assert.deepEqual(pv, {})
})

test('M4-ERASE-LIFECYCLE-02 real SQLite online erase: gate, drain admitted work, close, lock check, erase, reopen, rebind; reusable twice', async () => {
  const { data } = newDataDir()
  const gate = deferred()
  const h = await buildHarness(data, { quiesceGate: gate.promise })
  try {
    const targetId = await putFact(h.first.actor, 'life-target-1', TARGET)
    const otherId = await putFact(h.first.actor, 'life-other-1', OTHER)
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    const controller = createHardEraseLifecycleController({ dataDir: data, adapter, supervisor: h.supervisor, session: h.first, verifyOpen: h.verifyOpen })
    const pv = await controller.preview({ id: targetId })
    assert.equal(pv.memoryId, targetId); assert.equal(pv.text, TARGET); assert.equal(pv.pinned, false)
    assert.equal(anyFileContains(data, pv.eraseToken), false, 'raw one-time token must never be persisted by the host/controller')
    assert.equal(detectActiveWriter(data).active, true)
    let inflightDone = false
    const admitted = h.track(async () => {
      await delay(35)
      await h.first.actor.m4.audit.append({ actorKind: 'user', actorId: 'user:alice', action: 'lifecycle.inflight.fixture', targetKind: 'fixture', targetId: 'neutral-admitted-work', detail: { marker: 'admitted-work-must-drain' }, requestId: 'lifecycle-inflight-1' })
      inflightDone = true; h.events.push('inflight:done')
    })
    const originalClose = h.supervisor.close
    h.supervisor.close = async (session, ctx) => { assert.equal(inflightDone, true, 'close must not begin before admitted in-flight work settled'); return originalClose(session, ctx) }
    const pending = controller.confirm({ id: targetId, eraseToken: pv.eraseToken, userId: 'user:alice', confirm: true })
    while (h.calls.quiesce < 1) await delay(1)
    assert.equal(controller.status().state, 'busy'); assert.equal(controller.status().phase, 'quiescing')
    await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: pv.eraseToken, userId: 'user:alice', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.BUSY)
    await expectLifecycleError(() => controller.preview({ id: targetId }), HARD_ERASE_LIFECYCLE_CODES.BUSY)
    assert.equal(h.calls.close, 0, 'must not close while quiesce/drain is still pending')
    assert.equal(h.calls.reopen, 0)
    gate.resolve()
    await admitted
    const receipt = await pending
    assert.equal(receipt.erased, true); assert.equal(receipt.alreadyErased, false); assert.equal(receipt.memoryId, targetId); assert.equal(receipt.alreadyErased, false)
    assert.equal(receipt.textHash, crypto.createHash('sha256').update(TARGET, 'utf8').digest('hex'))
    assert.match(receipt.requestId, /^m4er_/); assert.equal(receipt.backupPolicy, 'preserve-and-report'); assert.equal(receipt.mediaLevelSanitisation, false); assert.equal(receipt.externalCopies, 'untouched')
    assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 1); assert.equal(h.calls.verifyOpen, 1)
    const order = h.events.filter((e) => ['quiesce:begin', 'quiesce:drained', 'inflight:done', 'close:begin', 'close:done', 'reopen:begin', 'reopen:opened', 'verify:open'].includes(e))
    assert.equal(order.indexOf('inflight:done') < order.indexOf('close:begin'), true, JSON.stringify(order))
    assert.equal(order.indexOf('close:done') < order.indexOf('reopen:begin'), true, JSON.stringify(order))
    assert.equal(order.indexOf('reopen:opened') < order.indexOf('verify:open'), true, JSON.stringify(order))
    assert.equal(h.first.closed, true, 'old runtime must be genuinely closed')
    assert.notEqual(h.current, h.first); assert.equal(h.current.closed, false)
    assert.equal(h.deps.current.sessionTag.startsWith('reopened-'), true, 'host dependencies must be rebound to fresh runtime')
    const st = controller.status()
    assert.equal(st.state, 'ready'); assert.equal(st.phase, 'done'); assert.equal(st.busy, false); assert.equal(st.sessionEpoch, 1); assert.equal(st.totalErases, 1); assert.equal(st.reopenAllowed, false); assert.equal(st.lastError, null); assert.deepEqual(st.lastReceipt, receipt)
    assert.equal(rawDbContains(data, TARGET), false, 'active database must not contain target bytes')
    assert.equal(anyFileContains(data, TARGET), false, 'no dataDir file (including WAL/cert/audit) may still contain target bytes')
    assert.equal(anyFileContains(data, pv.eraseToken), false, 'raw token not persisted after successful cycle')
    assert.equal(anyFileContains(data, OTHER), true); assert.equal(detectActiveWriter(data).active, true, 'fresh actor owns a new writer lock')
    assert.equal(await h.current.actor.m4.read.getMemory(targetId), null)
    assert.equal((await h.current.actor.m4.read.getMemory(otherId)).text, OTHER)
    const audits = await h.current.actor.m4.audit.list({ action: 'memory.hard_erase' })
    assert.equal(audits.length, 1); assert.equal(audits[0].target_id, receipt.requestId); assert.equal(audits[0].action, 'memory.hard_erase'); assert.equal(JSON.stringify(audits[0]).includes(TARGET), false)
    const inflightAudits = await h.current.actor.m4.audit.list({ action: 'lifecycle.inflight.fixture' })
    assert.equal(inflightAudits.length, 1, 'admitted in-flight work committed before close and survived rebuild')
    assert.equal(detectActiveWriter(data).active, true)
    // A second erase uses the fresh session and a NEW token/principal binding.
    const pv2 = await controller.preview({ id: otherId })
    assert.equal(pv2.memoryId, otherId); assert.equal(pv2.text, OTHER); assert.notEqual(pv2.eraseToken, pv.eraseToken)
    const secondOld = h.current
    const receipt2 = await controller.confirm({ id: otherId, eraseToken: pv2.eraseToken, userId: 'user:alice', confirm: true })
    assert.equal(receipt2.erased, true); assert.equal(receipt2.memoryId, otherId); assert.notEqual(receipt2.requestId, receipt.requestId)
    assert.equal(secondOld.closed, true); assert.notEqual(h.current, secondOld); assert.equal(h.current.closed, false)
    assert.equal(h.calls.quiesce, 2); assert.equal(h.calls.close, 2); assert.equal(h.calls.reopen, 2); assert.equal(h.calls.verifyOpen, 2)
    const st2 = controller.status()
    assert.equal(st2.state, 'ready'); assert.equal(st2.sessionEpoch, 2); assert.equal(st2.totalErases, 2); assert.deepEqual(st2.lastReceipt, receipt2)
    assert.equal(await h.current.actor.m4.read.getMemory(otherId), null)
    assert.equal(anyFileContains(data, OTHER), false)
    assert.equal(anyFileContains(data, TARGET), false)
    assert.equal((await h.current.actor.m4.audit.list({ action: 'memory.hard_erase' })).length, 2)
    assert.equal((await h.current.actor.m4.audit.list({ action: 'lifecycle.inflight.fixture' })).length, 1)
    const reread = await h.current.actor.m4.read.getMemory(otherId)
    assert.equal(reread, null)
  } finally { await h.shutdown() }
})

test('M4-ERASE-LIFECYCLE-08 revoked reopen attempt: timeout ignores late fresh; retry is single-flight and only the current uncancelled attempt verifies and commits', async () => {
  function fakeSetup() {
    const { data } = newDataDir()
    const old = { tag: 'old', getM4Dependencies() { return { ready: true } } }
    const pending = []
    const verified = []
    let eraseCalls = 0
    const supervisor = {
      async quiesce() { return { ok: true, drained: true } },
      async close() { return { ok: true } },
      async reopen(ctx) {
        // Deliberately ignores ctx.signal: proves the controller itself refuses
        // late verification/commit even with a non-cancellable bottom factory.
        const gate = deferred()
        const fresh = { tag: 'fresh-' + ctx.reopenAttempt, getM4Dependencies() { return { ready: true } } }
        pending.push({ ctx, gate, fresh })
        await gate.promise
        return fresh
      },
    }
    const adapter = {
      preview: async () => ({}),
      confirm: async () => { eraseCalls += 1; return { erased: true, memoryId: 'm4m_fixture_target', requestId: 'req-fixture-1' } },
    }
    const controller = createHardEraseLifecycleController({
      dataDir: data, adapter, supervisor, session: old, timeouts: { reopenMs: 25 },
      verifyOpen: async (fresh) => { verified.push(fresh.tag); return true },
    })
    return { data, old, pending, verified, controller, get eraseCalls() { return eraseCalls } }
  }
  // (a) timeout then immediate retry; old attempt resolves while retry is still in flight.
  {
    const f = fakeSetup()
    const error = await expectLifecycleError(() => f.controller.confirm({ id: 'm4m_fixture_target', eraseToken: 'm4et_fixture', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.REOPEN_TIMEOUT)
    assert.equal(error.erasedReceipt.erased, true); assert.equal(error.erasedReceipt.requestId, 'req-fixture-1')
    assert.equal(f.pending.length, 1); const first = f.pending[0]
    assert.equal(first.ctx.reopenAttempt, 1); assert.equal(typeof first.ctx.reopenAttemptId, 'string'); assert.equal(first.ctx.signal.aborted, true, 'timeout revokes the factory signal before rejecting')
    assert.deepEqual({ state: f.controller.status().state, phase: f.controller.status().phase, epoch: f.controller.status().sessionEpoch, reopenAllowed: f.controller.status().reopenAllowed, totalErases: f.controller.status().totalErases }, { state: 'recovery-required', phase: 'reopen-failed', epoch: 0, reopenAllowed: true, totalErases: 1 })
    assert.deepEqual(f.verified, [])
    const retry = f.controller.retryReopen({ confirm: true, reason: 'explicit retry after timeout' })
    await expectLifecycleError(() => f.controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.BUSY)
    assert.equal(f.pending.length, 2); const second = f.pending[1]
    assert.equal(second.ctx.reopenAttempt, 2); assert.notEqual(second.ctx.reopenAttemptId, first.ctx.reopenAttemptId); assert.equal(second.ctx.signal.aborted, false)
    first.gate.resolve(); await delay(5)
    assert.deepEqual(f.verified, [], 'late first fresh must not even be verified after its authority was revoked')
    assert.equal(f.controller.status().state, 'busy'); assert.equal(f.controller.status().sessionEpoch, 0)
    second.gate.resolve(); const receipt = await retry
    assert.deepEqual(receipt, error.erasedReceipt); assert.deepEqual(f.verified, ['fresh-2'], 'only the current attempt is verified')
    const st = f.controller.status(); assert.equal(st.state, 'ready'); assert.equal(st.sessionEpoch, 1); assert.equal(st.totalErases, 1); assert.equal(st.reopenAllowed, false); assert.equal(f.eraseCalls, 1)
    await expectLifecycleError(() => f.controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
  }
  // (b) old attempt resolves after retry already published: it cannot overwrite state/epoch.
  {
    const f = fakeSetup()
    await expectLifecycleError(() => f.controller.confirm({ id: 'm4m_fixture_target', eraseToken: 'm4et_fixture', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.REOPEN_TIMEOUT)
    const retry = f.controller.retryReopen({ confirm: true }); while (f.pending.length < 2) await delay(1); const second = f.pending[1]
    second.gate.resolve(); await retry
    assert.deepEqual(f.verified, ['fresh-2']); assert.equal(f.controller.status().sessionEpoch, 1); assert.equal(f.controller.status().state, 'ready')
    f.pending[0].gate.resolve(); await delay(5)
    assert.deepEqual(f.verified, ['fresh-2'], 'stale late fresh never verified after a newer published attempt')
    assert.equal(f.controller.status().state, 'ready'); assert.equal(f.controller.status().sessionEpoch, 1); assert.equal(f.controller.status().totalErases, 1); assert.equal(f.controller.status().reopenAllowed, false)
  }
  // (c) retry (fresh-2) rejects; old late fresh-1 must not silently take over.
  {
    const f = fakeSetup()
    await expectLifecycleError(() => f.controller.confirm({ id: 'm4m_fixture_target', eraseToken: 'm4et_fixture', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.REOPEN_TIMEOUT)
    const retry = f.controller.retryReopen({ confirm: true }); const retryError = expectLifecycleError(() => retry, HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED); while (f.pending.length < 2) await delay(1)
    f.pending[1].gate.reject(new Error('SECRET_SECOND_FACTORY_FAILURE'))
    const err = await retryError
    assert.equal(String(err.message).includes('SECRET'), false); assert.equal(err.recoveryRequired, true); assert.equal(err.reopenAllowed, undefined)
    assert.equal(f.controller.status().state, 'recovery-required'); assert.equal(f.controller.status().reopenAllowed, true); assert.equal(f.controller.status().sessionEpoch, 0)
    f.pending[0].gate.resolve(); await delay(5)
    assert.deepEqual(f.verified, [], 'fresh-1 from the revoked attempt cannot be verified or take over when fresh-2 fails')
    const st = f.controller.status(); assert.equal(st.state, 'recovery-required'); assert.equal(st.sessionEpoch, 0); assert.equal(st.totalErases, 1); assert.equal(st.reopenAllowed, true); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED); assert.equal(f.eraseCalls, 1)
  }
})


test('M4-ERASE-LIFECYCLE-03 known pre-execution rejection auto-reopens fresh runtime, surfaces typed ERASE_REJECTED and preserves data', async () => {
  const { data } = newDataDir()
  const h = await buildHarness(data)
  try {
    const targetId = await putFact(h.first.actor, 'life-reject-target', TARGET)
    const otherId = await putFact(h.first.actor, 'life-reject-other', OTHER)
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    const controller = createHardEraseLifecycleController({ dataDir: data, adapter, supervisor: h.supervisor, session: h.first, verifyOpen: h.verifyOpen })
    const pv = await controller.preview({ id: targetId })
    const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_wrong-invalid-token', userId: 'user:alice', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.ERASE_REJECTED)
    assert.equal(error.stage, 'erase'); assert.equal(error.backendCode, 'M4_CONFIRMATION_REQUIRED'); assert.equal(error.recoveryRequired, false); assert.equal(error.reopened, true); assert.equal(error.retryable, false)
    for (const secret of [TARGET, OTHER, pv.eraseToken, 'm4et_wrong-invalid-token']) { assert.equal(error.message.includes(secret), false); assert.equal(String(error.stack).includes(secret), false) }
    assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 1); assert.equal(h.calls.verifyOpen, 1)
    assert.equal(h.first.closed, true); assert.equal(h.current.closed, false)
    const st = controller.status()
    assert.equal(st.state, 'ready'); assert.equal(st.phase, 'ready'); assert.equal(st.sessionEpoch, 1); assert.equal(st.totalErases, 0); assert.equal(st.lastReceipt, null); assert.equal(st.reopenAllowed, false); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.ERASE_REJECTED); assert.equal(st.lastError.backendCode, 'M4_CONFIRMATION_REQUIRED'); assert.equal(st.lastError.reopened, true); assert.equal(st.lastError.recoveryRequired, false)
    assert.equal((await h.current.actor.m4.read.getMemory(targetId)).text, TARGET)
    assert.equal((await h.current.actor.m4.read.getMemory(otherId)).text, OTHER)
    assert.equal(rawDbContains(data, TARGET), true)
    assert.equal(detectActiveWriter(data).active, true)
    assert.equal(fs.existsSync(path.join(data, '.erase')), false, 'rejected confirmation must not start a low-level erase request')
    // Caller-binding mismatch is another known pre-execution rejection and also restores service.
    const pv2 = await controller.preview({ id: targetId })
    const denied = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: pv2.eraseToken, userId: 'user:bob', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.ERASE_REJECTED)
    assert.equal(denied.backendCode, 'M4_ACTOR_FORBIDDEN'); assert.equal(denied.reopened, true)
    assert.equal(h.calls.quiesce, 2); assert.equal(h.calls.reopen, 2); assert.equal(controller.status().state, 'ready'); assert.equal(controller.status().totalErases, 0); assert.equal(h.current.closed, false)
    assert.equal((await h.current.actor.m4.read.getMemory(targetId)).text, TARGET)
    assert.equal((await h.current.actor.m4.read.getMemory(otherId)).text, OTHER)
  } finally { await h.shutdown() }
})

test('M4-ERASE-LIFECYCLE-04 ambiguous erase failure or timeout fails closed, never reopens, hides raw diagnostics', async () => {
  const { data } = newDataDir()
  const h = await buildHarness(data)
  try {
    const targetId = await putFact(h.first.actor, 'life-amb-target', TARGET)
    await putFact(h.first.actor, 'life-amb-other', OTHER)
    let confirmCalls = 0
    const fakeAdapter = { preview: async () => ({}), confirm: async () => { confirmCalls += 1; throw new Error('SECRET_RAW_ERASE_DIAGNOSTIC ' + TARGET) } }
    const controller = createHardEraseLifecycleController({ dataDir: data, adapter: fakeAdapter, supervisor: h.supervisor, session: h.first, verifyOpen: h.verifyOpen })
    const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_syntactically-valid', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.ERASE_INDETERMINATE)
    assert.equal(confirmCalls, 1); assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 0); assert.equal(error.stage, 'erase'); assert.equal(error.recoveryRequired, true); assert.equal(error.reopened, false); assert.equal(error.retryable, false); assert.equal(error.backendCode, null)
    for (const secret of ['SECRET_RAW_ERASE_DIAGNOSTIC', TARGET, OTHER]) { assert.equal(error.message.includes(secret), false); assert.equal(String(error.stack).includes(secret), false); assert.equal(JSON.stringify(controller.status()).includes(secret), false) }
    assert.equal(h.first.closed, true); assert.equal(h.calls.reopen, 0, 'ambiguous failure must not reopen or retry erase')
    const st = controller.status()
    assert.equal(st.state, 'recovery-required'); assert.equal(st.phase, 'erase-indeterminate'); assert.equal(st.reopenAllowed, false); assert.equal(st.sessionEpoch, 0); assert.equal(st.totalErases, 0); assert.equal(st.lastReceipt, null); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.ERASE_INDETERMINATE); assert.equal(st.lastError.recoveryRequired, true)
    await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_syntactically-valid', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    await expectLifecycleError(() => controller.preview({ id: targetId }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    assert.equal(h.calls.reopen, 0); assert.equal(confirmCalls, 1); assert.equal(rawDbContains(data, TARGET), true, 'old data remains on disk in fail-closed state'); assert.equal(rawDbContains(data, OTHER), true)
    assert.equal(detectActiveWriter(data).active, false)
  } finally { await h.shutdown() }

  const { data: data2 } = newDataDir()
  const h2 = await buildHarness(data2)
  try {
    const targetId = await putFact(h2.first.actor, 'life-timeout-target', TARGET)
    let confirmCalls = 0
    const hangingAdapter = { preview: async () => ({}), confirm: () => { confirmCalls += 1; return new Promise(() => {}) } }
    const controller = createHardEraseLifecycleController({ dataDir: data2, adapter: hangingAdapter, supervisor: h2.supervisor, session: h2.first, timeouts: { eraseMs: 35 } })
    const started = Date.now()
    const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_pending-timeout', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.ERASE_INDETERMINATE)
    assert.equal(Date.now() - started >= 25, true)
    assert.equal(error.recoveryRequired, true); assert.equal(error.reopened, false); assert.equal(error.stage, 'erase')
    assert.equal(confirmCalls, 1); assert.equal(h2.calls.reopen, 0); assert.equal(h2.calls.close, 1); assert.equal(h2.first.closed, true)
    const st = controller.status()
    assert.equal(st.state, 'recovery-required'); assert.equal(st.phase, 'erase-indeterminate'); assert.equal(st.reopenAllowed, false); assert.equal(st.totalErases, 0); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.ERASE_INDETERMINATE)
    await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    assert.equal(h2.calls.reopen, 0); assert.equal(confirmCalls, 1)
  } finally { await h2.shutdown() }
})

test('M4-ERASE-LIFECYCLE-05 quiesce / close / lock failures stop before erase and never steal a writer or reopen', async () => {
  // (a) quiesce rejects
  {
    const { data } = newDataDir()
    const h = await buildHarness(data, { quiesce: async () => { throw new Error('SECRET_QUIESCE_DIAGNOSTIC') } })
    try {
      const targetId = await putFact(h.first.actor, 'life-q-target', TARGET)
      let adapterCalls = 0
      const controller = createHardEraseLifecycleController({ dataDir: data, adapter: { preview: async () => ({}), confirm: async () => { adapterCalls += 1; return { erased: true, memoryId: targetId, requestId: 'never' } } }, supervisor: h.supervisor, session: h.first })
      const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_q', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.QUIESCE_FAILED)
      assert.equal(error.stage, 'quiesce'); assert.equal(error.recoveryRequired, true); assert.equal(error.reopened, false); assert.equal(error.message.includes('SECRET'), false); assert.equal(String(error.stack).includes('SECRET'), false)
      assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 0); assert.equal(h.calls.reopen, 0); assert.equal(adapterCalls, 0); assert.equal(h.first.closed, false); assert.equal(detectActiveWriter(data).active, true)
      const st = controller.status(); assert.equal(st.state, 'recovery-required'); assert.equal(st.phase, 'quiesce-failed'); assert.equal(st.reopenAllowed, false); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.QUIESCE_FAILED)
      await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY); await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_q', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
      assert.equal(adapterCalls, 0); assert.equal(h.first.closed, false, 'controller never closes behind an unconfirmed quiesce barrier')
    } finally { await h.shutdown() }
  }
  // (b) close rejects after quiesce
  {
    const { data } = newDataDir()
    const h = await buildHarness(data, { close: async () => { throw new Error('SECRET_CLOSE_DIAGNOSTIC') } })
    try {
      const targetId = await putFact(h.first.actor, 'life-c-target', TARGET)
      let adapterCalls = 0
      const controller = createHardEraseLifecycleController({ dataDir: data, adapter: { preview: async () => ({}), confirm: async () => { adapterCalls += 1; return { erased: true, memoryId: targetId, requestId: 'never' } } }, supervisor: h.supervisor, session: h.first })
      const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_c', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.CLOSE_FAILED)
      assert.equal(error.stage, 'close'); assert.equal(error.recoveryRequired, true); assert.equal(error.message.includes('SECRET'), false); assert.equal(String(error.stack).includes('SECRET'), false)
      assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 0); assert.equal(adapterCalls, 0); assert.equal(h.first.closed, false); assert.equal(detectActiveWriter(data).active, true)
      assert.equal(controller.status().phase, 'close-failed'); assert.equal(controller.status().reopenAllowed, false); assert.equal(controller.status().totalErases, 0)
      await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    } finally { await h.shutdown() }
  }
  // (c) supervisor claims close but writer lock is still live: never proceed or kill
  {
    const { data } = newDataDir()
    const h = await buildHarness(data, { skipClose: true })
    try {
      const targetId = await putFact(h.first.actor, 'life-lock-target', TARGET)
      let adapterCalls = 0
      const controller = createHardEraseLifecycleController({ dataDir: data, adapter: { preview: async () => ({}), confirm: async () => { adapterCalls += 1; return { erased: true, memoryId: targetId, requestId: 'never' } } }, supervisor: h.supervisor, session: h.first })
      const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_lock', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.WRITER_STILL_ACTIVE)
      assert.equal(error.stage, 'verify-writer'); assert.equal(error.recoveryRequired, true); assert.equal(error.reopened, false)
      assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 0); assert.equal(adapterCalls, 0)
      assert.equal(h.first.closed, false, 'live writer was not killed'); assert.equal(detectActiveWriter(data).active, true)
      const st = controller.status(); assert.equal(st.state, 'recovery-required'); assert.equal(st.phase, 'writer-lock-still-active'); assert.equal(st.reopenAllowed, false); assert.equal(st.totalErases, 0); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.WRITER_STILL_ACTIVE)
      await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY); assert.equal(adapterCalls, 0); assert.equal(h.calls.reopen, 0)
    } finally { await h.shutdown() }
  }
  // (d) quiesce never resolves beyond configured bound: timeout, no close/erase/reopen
  {
    const { data } = newDataDir()
    const h = await buildHarness(data, { quiesce: () => new Promise(() => {}) })
    try {
      const targetId = await putFact(h.first.actor, 'life-qt-target', TARGET)
      let adapterCalls = 0
      const controller = createHardEraseLifecycleController({ dataDir: data, adapter: { preview: async () => ({}), confirm: async () => { adapterCalls += 1; return { erased: true, memoryId: targetId, requestId: 'never' } } }, supervisor: h.supervisor, session: h.first, timeouts: { quiesceMs: 35 } })
      const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_qt', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.QUIESCE_TIMEOUT)
      assert.equal(error.stage, 'quiesce'); assert.equal(error.recoveryRequired, true); assert.equal(error.reopened, false)
      assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 0); assert.equal(h.calls.reopen, 0); assert.equal(adapterCalls, 0); assert.equal(h.first.closed, false)
      assert.equal(controller.status().state, 'recovery-required'); assert.equal(controller.status().phase, 'quiesce-failed'); assert.equal(controller.status().reopenAllowed, false); assert.equal(controller.status().lastError.code, HARD_ERASE_LIFECYCLE_CODES.QUIESCE_TIMEOUT)
      await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_qt', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    } finally { await h.shutdown() }
  }
})

test('M4-ERASE-LIFECYCLE-06 erase succeeds but reopen fails: recovery-required receipt survives; retryReopen only reopens once without repeating erase or needing token', async () => {
  const { data } = newDataDir()
  const h = await buildHarness(data, { failReopenCount: 1 })
  try {
    const targetId = await putFact(h.first.actor, 'life-reopen-target', TARGET)
    const otherId = await putFact(h.first.actor, 'life-reopen-other', OTHER)
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    let adapterConfirmCalls = 0
    const countedAdapter = { preview: (input) => adapter.preview(input), confirm: (input) => { adapterConfirmCalls += 1; return adapter.confirm(input) } }
    const controller = createHardEraseLifecycleController({ dataDir: data, adapter: countedAdapter, supervisor: h.supervisor, session: h.first, verifyOpen: h.verifyOpen })
    const pv = await controller.preview({ id: targetId })
    const error = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: pv.eraseToken, userId: 'user:alice', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED)
    assert.equal(error.stage, 'reopen'); assert.equal(error.recoveryRequired, true); assert.equal(error.retryable, true); assert.equal(error.reopened, false)
    assert.equal(error.erasedReceipt.memoryId, targetId); assert.equal(error.erasedReceipt.erased, true); assert.equal(error.erasedReceipt.requestId.length > 4, true)
    for (const secret of ['SECRET_RAW_REOPEN_DIAGNOSTIC', TARGET, OTHER, pv.eraseToken]) { assert.equal(error.message.includes(secret), false); assert.equal(String(error.stack).includes(secret), false); assert.equal(JSON.stringify(controller.status()).includes(secret), false) }
    assert.equal(adapterConfirmCalls, 1); assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 1); assert.equal(h.calls.verifyOpen, 0)
    const st = controller.status()
    assert.equal(st.state, 'recovery-required'); assert.equal(st.phase, 'reopen-failed'); assert.equal(st.reopenAllowed, true); assert.equal(st.sessionEpoch, 0); assert.equal(st.totalErases, 1); assert.equal(st.lastReceipt, null); assert.equal(st.lastError.code, HARD_ERASE_LIFECYCLE_CODES.REOPEN_FAILED); assert.equal(st.lastError.recoveryRequired, true); assert.equal(st.lastError.retryable, true)
    assert.equal(h.first.closed, true); assert.equal(h.current, null); assert.equal(detectActiveWriter(data).active, false)
    assert.equal(rawDbContains(data, TARGET), false); assert.equal(rawDbContains(data, OTHER), true, 'other data survived real erase')
    assert.equal(fs.existsSync(path.join(data, '.erase', 'certificates')), true)
    await expectLifecycleError(() => controller.retryReopen({ confirm: false }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
    await expectLifecycleError(() => controller.retryReopen(null), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
    await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: pv.eraseToken, userId: 'user:alice', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    assert.equal(adapterConfirmCalls, 1); assert.equal(h.calls.reopen, 1, 'rejected retry must not start any reopening')
    const receipt = await controller.retryReopen({ confirm: true, reason: 'host reconnect after transient open failure' })
    assert.deepEqual(receipt, error.erasedReceipt); assert.equal(adapterConfirmCalls, 1, 'retryReopen MUST NOT repeat farbling/destructive erase'); assert.equal(h.calls.quiesce, 1); assert.equal(h.calls.close, 1); assert.equal(h.calls.reopen, 2); assert.equal(h.calls.verifyOpen, 1)
    assert.equal(h.first.closed, true); assert.equal(h.current.closed, false); assert.equal(h.deps.current.sessionTag.startsWith('reopened-'), true)
    const st2 = controller.status()
    assert.equal(st2.state, 'ready'); assert.equal(st2.phase, 'done'); assert.equal(st2.reopenAllowed, false); assert.equal(st2.sessionEpoch, 1); assert.equal(st2.totalErases, 1); assert.equal(st2.lastError, null); assert.deepEqual(st2.lastReceipt, receipt)
    assert.equal(await h.current.actor.m4.read.getMemory(targetId), null); assert.equal((await h.current.actor.m4.read.getMemory(otherId)).text, OTHER)
    assert.equal((await h.current.actor.m4.audit.list({ action: 'memory.hard_erase' })).length, 1)
    await expectLifecycleError(() => controller.retryReopen({ confirm: true }), HARD_ERASE_LIFECYCLE_CODES.NOT_READY)
    assert.equal(h.calls.reopen, 2); assert.equal(adapterConfirmCalls, 1); assert.equal(detectActiveWriter(data).active, true)
  } finally { await h.shutdown() }
})

test('M4-ERASE-LIFECYCLE-07 ready-state preview passthrough, strict busy single-flight and no runtime action on invalid confirmation', async () => {
  const { data } = newDataDir()
  const gate = deferred()
  const h = await buildHarness(data, { quiesceGate: gate.promise })
  try {
    const targetId = await putFact(h.first.actor, 'life-busy-target', TARGET)
    const adapter = createHardEraseUiAdapter({ dataDir: data, principal: { userId: 'alice' } })
    let adapterConfirmCalls = 0
    const countedAdapter = { preview: (input) => adapter.preview(input), confirm: (input) => { adapterConfirmCalls += 1; return adapter.confirm(input) } }
    const controller = createHardEraseLifecycleController({ dataDir: data, adapter: countedAdapter, supervisor: h.supervisor, session: h.first, verifyOpen: h.verifyOpen })
    let previewError = null
    try { await controller.preview({ id: 'm4m_does_not_exist_lifecycle' }) } catch (error) { previewError = error }
    assert.ok(previewError, 'missing memory preview must reject'); assert.equal(previewError.name, 'HardEraseUiError'); assert.equal(previewError.code, 'M4_NOT_FOUND'); assert.equal(previewError.exposeMemoryError, true); assert.equal(previewError.message.includes('m4m_does_not_exist_lifecycle'), false)
    assert.equal(controller.status().state, 'ready'); assert.equal(controller.status().lastError, null, 'adapter preview errors are passed through without corrupting controller state')
    assert.equal(h.calls.quiesce, 0)
    await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_valid', confirm: false }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
    await expectLifecycleError(() => controller.confirm({ id: 'm4m_does_not_exist_lifecycle', eraseToken: 'm4et_valid', confirm: true, extra: 1 }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
    await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: 'm4et_valid', confirm: true, unknown: true }), HARD_ERASE_LIFECYCLE_CODES.INVALID_INPUT)
    assert.equal(h.calls.quiesce, 0); assert.equal(h.calls.close, 0); assert.equal(h.calls.reopen, 0); assert.equal(adapterConfirmCalls, 0)
    const pv = await controller.preview({ id: targetId })
    const pending = controller.confirm({ id: targetId, eraseToken: pv.eraseToken, userId: 'user:alice', confirm: true })
    while (h.calls.quiesce < 1) await delay(1)
    assert.equal(controller.status().state, 'busy'); assert.equal(controller.status().phase, 'quiescing'); assert.equal(controller.status().busy, true)
    const busy1 = await expectLifecycleError(() => controller.confirm({ id: targetId, eraseToken: pv.eraseToken, userId: 'user:alice', confirm: true }), HARD_ERASE_LIFECYCLE_CODES.BUSY)
    assert.equal(busy1.retryable, true); assert.equal(busy1.stage, 'confirm')
    const busy2 = await expectLifecycleError(() => controller.preview({ id: targetId }), HARD_ERASE_LIFECYCLE_CODES.BUSY)
    assert.equal(busy2.retryable, true); assert.equal(busy2.stage, 'preview')
    assert.equal(adapterConfirmCalls, 0, 'adapter confirm must not be invoked until quiesce+close+lock verification complete')
    assert.equal(h.calls.close, 0); assert.equal(h.calls.reopen, 0); assert.equal(h.first.closed, false)
    gate.resolve()
    const receipt = await pending
    assert.equal(receipt.erased, true); assert.equal(receipt.memoryId, targetId); assert.equal(adapterConfirmCalls, 1); assert.equal(h.calls.reopen, 1)
    const final = controller.status(); assert.equal(final.state, 'ready'); assert.equal(final.totalErases, 1); assert.equal(final.sessionEpoch, 1); assert.equal(final.reopenAllowed, false)
    assert.equal(await h.current.actor.m4.read.getMemory(targetId), null); assert.equal(detectActiveWriter(data).active, true)
  } finally { await h.shutdown() }
})
