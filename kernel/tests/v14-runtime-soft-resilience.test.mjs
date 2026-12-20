import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWriterConnection } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js'
import { openEngramRuntime } from '../persistence/engram-runtime.js'
import { openReadOnly } from '../persistence/index.js'
import { createContinuityPluginRuntime } from '../continuity/plugin-runtime.js'

const WS = 'C:\\Work\\V14RuntimeResilience', SID = 'sess-v14-runtime-resilience'
function makeDir() { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-v14-resilience-')); fs.mkdirSync(dir, { recursive: true }); const db = openWriterConnection(primaryDbPath(dir)); migrateDatabase(db, { appliedBy: 'v14-resilience-test', targetVersion: 1 }); db.close(); writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'v14-resilience', schemaVersion: 1 }); return dir }
const ev = (type, seq, data) => ({ type, seq, time: '2026-12-20T14:00:' + String(seq).padStart(2, '0') + '.000Z', data })
const text = (value) => ({ type: 'text', text: value })
function completed(turn, base, prompt, reply) { return [ev('turn/start', base, { turn }), ev('user/message', base + 1, { id: 'u-' + turn, role: 'user', source: { kind: 'user', rpcId: 'rpc-synthetic' }, content: [text(prompt)] }), ev('assistant/message', base + 2, { turn, step: 1, message: { id: 'a-' + turn, role: 'assistant', source: { kind: 'model', provider: 'synthetic', model: 'synthetic' }, content: [text(reply)] }, stream: [] }), ev('turn/end', base + 3, { turn, reason: { kind: 'completed' } })] }
function makeHost(logs = new Map()) {
  const listeners = new Map()
  const ctx = {
    on(type, listener) { const a = listeners.get(type) || []; a.push(listener); listeners.set(type, a); return () => { const i = a.indexOf(listener); if (i >= 0) a.splice(i, 1) } },
    get(name) {
      if (name === 'sessionQuery') return { listSessions: async () => [...logs.keys()].map(id => ({ header: { id }, live: true, persisted: true })), readSession: async id => ({ session: { id }, events: structuredClone(logs.get(id) || []) }) }
      if (name === 'sessions') return { get(id) { return id === SID ? { id: SID, header: { cwd: WS } } : undefined } }
      if (name === 'agents') return { get() { return undefined } }
      return undefined
    },
    handlers: listeners,
    emit(type, ...args) { for (const fn of [...(listeners.get(type) || [])]) fn(...args) },
  }
  return ctx
}
function memoryRows(dir) { const db = openReadOnly(primaryDbPath(dir)); try { return db.prepare('SELECT m.state,m.authority,m.origin,m.presence,v.text FROM m4_memories m JOIN m4_memory_versions v ON v.memory_id=m.memory_id AND v.revision=m.current_version_no ORDER BY v.created_at,v.memory_id').all() } finally { db.close() } }
function sideTables(dir) { const db = openReadOnly(primaryDbPath(dir)); try { return Object.fromEntries(['m4_pins', 'm4_rules', 'm4_rule_versions', 'm4_rule_reviews', 'm4_rule_confirmations'].map(k => [k, db.prepare('SELECT COUNT(*) AS c FROM ' + k).get().c])) } finally { db.close() } }
function proposal(textValue, kind = 'preference') { return { version: 1, items: [{ kind, text: textValue, confidence: 0.95 }], provider: 'synthetic-fake', model: 'fake-resilience', finish: 'stop', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } } }
function eventual(predicate, label) { return new Promise((resolve, reject) => { const deadline = Date.now() + 4000; const tick = () => { if (predicate()) return resolve(); if (Date.now() > deadline) return reject(new Error('timed out waiting for ' + label)); setTimeout(tick, 5) }; tick() }) }

test('V14-RUNTIME-SOFT-QUEUE-01 a second completed turn arriving while extraction is busy is acknowledged into the bounded queue and later extracted, not lost', async (t) => {
  const dir = makeDir(); const logs = new Map(); const ctx = makeHost(logs); const audits = []; const calls = []
  let firstStarted; const started = new Promise(resolve => { firstStarted = resolve }); let releaseFirst
  const extractor = async (snapshot) => {
    calls.push(snapshot.turnId)
    if (snapshot.turnId === 'turn:1') { firstStarted(); await new Promise(resolve => { releaseFirst = resolve }) }
    return snapshot.turnId === 'turn:1' ? proposal('用户偏好先给结论，再给必要依据。') : proposal('用户试过在评审前先列风险清单，认为更高效。', 'experience')
  }
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'v14-soft-queue', candidateProvider: async () => null, audit: line => audits.push(String(line)), v14Options: { autoSoftMemory: true, extractor } })
  t.after(async () => { try { await handle.close() } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} } })
  assert.equal(typeof handle.register(ctx), 'function')
  const firstEvents = completed(1, 1, '我以后希望你先给结论，再给必要依据。', '好的，我会这样回答。')
  logs.set(SID, firstEvents); ctx.emit('session/event', { id: SID }, firstEvents[3]); await started
  assert.deepEqual(calls, ['turn:1']); assert.equal(handle.getSoftMemoryService().getStats().running, true)
  const secondEvents = completed(2, 5, '我试过在评审前先列风险清单。', '这个办法不错。')
  logs.set(SID, [...firstEvents, ...secondEvents]); ctx.emit('session/event', { id: SID }, secondEvents[3])
  await eventual(() => handle.getSoftTurnObserver().stats().delivered === 2, 'both completed turns acknowledged')
  const whileBusy = handle.getSoftTurnObserver().stats()
  assert.equal(whileBusy.deferred, 0, JSON.stringify({ whileBusy, audits }))
  assert.equal(handle.getSoftMemoryService().getStats().running, true)
  assert.deepEqual(calls, ['turn:1'], 'the second turn must wait for single-flight extraction rather than invoke a concurrent model call')
  releaseFirst(); await handle.whenIdle()
  assert.deepEqual(calls, ['turn:1', 'turn:2']); assert.equal(handle.getSoftMemoryService().getLastReport().status, 'completed')
  const rows = memoryRows(dir); assert.equal(rows.length, 2, JSON.stringify({ rows, audits: audits.filter(l => l.includes('v14 soft')) }))
  assert.deepEqual(rows.map(r => r.text), ['用户偏好先给结论，再给必要依据。', '用户试过在评审前先列风险清单，认为更高效。'])
  for (const row of rows) { assert.equal(row.state, 'live'); assert.equal(row.authority, 'model_recorded'); assert.equal(row.origin, 'model_inferred'); assert.equal(row.presence, 'retrieve') }
  assert.deepEqual(sideTables(dir), { m4_pins: 0, m4_rules: 0, m4_rule_versions: 0, m4_rule_reviews: 0, m4_rule_confirmations: 0 })
  assert.ok(audits.some(line => line.includes('v14 soft memory status=completed')), JSON.stringify(audits.filter(l => l.includes('v14 soft'))))
})

test('V14-RUNTIME-SOFT-QUIESCE-02 quiesce cancels an in-flight extraction and discards queued turns; even a late proposal from an extractor that ignores abort is not recorded', async (t) => {
  const dir = makeDir(); const logs = new Map(); const ctx = makeHost(logs); const audits = []; const calls = []
  let firstStarted; const started = new Promise(resolve => { firstStarted = resolve }); let releaseLate
  // Deliberately ignores the AbortSignal until the test releases it. The service itself must re-check abort before persisting anything.
  const extractor = async (snapshot) => { calls.push(snapshot.turnId); firstStarted(); await new Promise(resolve => { releaseLate = resolve }); return proposal('用户偏好先给结论，再给必要依据。') }
  const handle = await createContinuityPluginRuntime({ dataDir: dir, ctx, actorId: 'v14-soft-quiesce', candidateProvider: async () => null, audit: line => audits.push(String(line)), v14Options: { autoSoftMemory: true, extractor } })
  const svc = handle.getSoftMemoryService(); assert.equal(svc.enabled, true)
  let closedByTest = false
  t.after(async () => { try { if (!closedByTest) { try { if (releaseLate) releaseLate() } catch {} await handle.close() } } finally { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} } })
  handle.register(ctx)
  const firstEvents = completed(1, 1, '我以后希望你先给结论，再给必要依据。', '好的，我会这样回答。')
  logs.set(SID, firstEvents); ctx.emit('session/event', { id: SID }, firstEvents[3]); await started; await eventual(() => releaseLate !== undefined, 'extractor pending')
  const secondEvents = completed(2, 5, '我试过在评审前先列风险清单。', '这个办法不错。')
  logs.set(SID, [...firstEvents, ...secondEvents]); ctx.emit('session/event', { id: SID }, secondEvents[3])
  await eventual(() => handle.getSoftTurnObserver().stats().delivered === 2, 'second turn handed to runtime queue')
  assert.deepEqual(calls, ['turn:1'])
  let quiesced = false; const pending = handle.quiesce().then(() => { quiesced = true })
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(quiesced, false, 'quiesce must wait for the in-flight extraction to settle')
  assert.equal(svc.getStats().running, true)
  releaseLate(); await pending; assert.equal(quiesced, true)
  assert.equal(svc.getStats().running, false)
  assert.equal(svc.getStats().recorded, 0)
  const report = svc.getLastReport(); assert.equal(report.status, 'cancelled', JSON.stringify(report)); assert.equal(report.error?.code, 'SOFT_MEMORY_ABORTED')
  assert.deepEqual(calls, ['turn:1'], 'queued second turn must be discarded at quiesce and never started')
  assert.equal(memoryRows(dir).length, 0, 'a late proposal after abort must never be recorded')
  assert.deepEqual(sideTables(dir), { m4_pins: 0, m4_rules: 0, m4_rule_versions: 0, m4_rule_reviews: 0, m4_rule_confirmations: 0 })
  assert.ok(audits.some(line => line.includes('pending turns dropped=1 reason=quiesce')), JSON.stringify(audits.filter(l => l.includes('v14 soft'))))
  await handle.close(); closedByTest = true
})
