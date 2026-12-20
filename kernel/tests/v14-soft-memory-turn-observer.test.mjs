import test from 'node:test'
import assert from 'node:assert/strict'
import { createSoftMemoryTurnObserver, extractCompletedTurns, canonicalJson, turnSnapshotDigest, SOFT_MEMORY_TURN_OBSERVER_VERSION, SOFT_MEMORY_TURN_DEFAULTS } from '../continuity/soft-memory-turn-observer.js'

const SID = 'session-synthetic-a'
const time = (seq) => '2026-12-20T12:00:' + String(seq).padStart(2, '0') + '.000Z'
const ev = (type, seq, data) => ({ type, seq, time: time(seq), data })
const start = (turn, seq) => ev('turn/start', seq, { turn })
const user = (id, seq, text, sourceKind = 'user') => ev('user/message', seq, { id, role: 'user', source: { kind: sourceKind, ...(sourceKind === 'user' ? { rpcId: 'rpc-synthetic' } : {}) }, content: [{ type: 'text', text }] })
const assistant = (turn, step, id, seq, content, extra = {}) => ev('assistant/message', seq, { turn, step, message: { id, role: 'assistant', source: { kind: 'model', provider: 'synthetic', model: 'synthetic' }, content }, stream: [], ...extra })
const text = (value) => ({ type: 'text', text: value })
const end = (turn, seq, kind = 'completed') => ev('turn/end', seq, { turn, reason: { kind } })
const completedTurn = (turn, base, prompt='请帮我记录：以后先给结论。', reply='好的，我会先给结论。') => [start(turn, base), user('u-' + turn, base + 1, prompt), assistant(turn, 1, 'a-' + turn, base + 2, [text(reply)]), end(turn, base + 3)]

function makeHost(initial) {
  const logs = new Map()
  for (const [sid, events] of Object.entries(initial || {})) logs.set(sid, events.map((item) => structuredClone(item)))
  const listeners = new Set()
  let unsubscribed = 0
  let listError = null
  const readErrors = new Map()
  const reads = []
  const query = {
    async listSessions() {
      if (listError) throw listError
      return [...logs.keys()].map((id) => ({ header: { id }, live: true, persisted: true }))
    },
    async readSession(id) {
      reads.push(id)
      if (readErrors.has(id)) throw readErrors.get(id)
      if (!logs.has(id)) return null
      return { session: { id }, events: structuredClone(logs.get(id)) }
    },
  }
  const ctx = {
    query,
    get(name) { return name === 'sessionQuery' ? query : undefined },
    on(type, listener) { if (type !== 'session/event') throw new Error('unexpected event type'); listeners.add(listener); return () => { listeners.delete(listener); unsubscribed += 1 } },
  }
  return {
    ctx, logs, query, reads,
    get listeners() { return listeners.size },
    get unsubscribed() { return unsubscribed },
    emit(id, event) { for (const listener of [...listeners]) listener({ id }, event) },
    append(id, ...items) { if (!logs.has(id)) logs.set(id, []); logs.get(id).push(...items.map((item) => structuredClone(item))) },
    failRead(id, error) { readErrors.set(id, error) },
    failList(error) { listError = error },
    clearListError() { listError = null },
  }
}

test('default OFF and invalid options fail closed without throwing or subscribing', async () => {
  for (const [options, reason] of [[undefined, 'disabled'], [{}, 'disabled'], [{ enabled: 'true' }, 'disabled'], [{ enabled: true }, 'invalid-options'], [{ enabled: true, ctx: { on() {} }, onCompletedTurn() {} }, 'invalid-options'], [{ enabled: true, ctx: { on() {} }, query: { readSession() {} }, onCompletedTurn() {} }, 'invalid-options']]) {
    const observer = createSoftMemoryTurnObserver(options)
    assert.equal(observer.enabled, false)
    assert.equal(observer.start(), false)
    assert.equal(observer.stop(), false)
    assert.equal(observer.getLastSnapshot(), null)
    const report = await observer.catchUp()
    assert.equal(report.enabled, false)
    assert.equal(report.reason, reason)
    assert.equal(report.delivered, 0)
    assert.equal((await observer.whenIdle()).running, false)
  }
  const host = makeHost({ [SID]: completedTurn(1, 1) })
  let calls = 0
  for (const extra of [{ limits: { maxMessages: 0 } }, { limits: { maxMessages: 33 } }, { limits: { maxMessageChars: 8001 } }, { limits: { maxInputChars: 511 } }, { limits: { extra: 1 } }, { onError: 'not-a-function' }, { onCompletedTurn: 'bad', onCompleted() {} }, { maxSeen: 63 }, { maxRecent: 0 }]) {
    const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn() { calls += 1 }, ...extra })
    assert.equal(observer.enabled, false)
    assert.equal(observer.start(), false)
    assert.equal((await observer.catchUp()).delivered, 0)
  }
  const throwing = createSoftMemoryTurnObserver(new Proxy({}, { get() { throw new Error('bad options getter') } }))
  assert.equal(throwing.enabled, false)
  assert.equal((await throwing.scan(SID)).reason, 'invalid-options')
  assert.equal(calls, 0)
  assert.equal(host.listeners, 0)
})

test('only final visible assistant text and genuine user messages enter a canonical frozen snapshot', async () => {
  const events = [
    start(1, 1),
    user('u-real', 2, '  请记住：以后回答先给结论。  '),
    user('u-protected', 3, 'PRIVATE PROTECTED RULE TEXT', 'engram-protected-rules'),
    user('u-continuation', 4, 'PRIVATE CONTINUATION CARD', 'engram-continuation-card'),
    assistant(1, 1, 'a-mid', 5, [text('中间步骤可见文字'), { type: 'tool-call', id: 'call-1', name: 'secret_tool', arguments: '{"raw":"TOOL_ARGS_NEVER_IN_SNAPSHOT"}' }, { type: 'reasoning', text: 'HIDDEN_REASONING_MID' }]),
    ev('tool/result', 6, { turn: 1, step: 1, message: { id: 'tr-1', role: 'tool', content: [text('RAW_TOOL_RESULT_NEVER_IN_SNAPSHOT')] } }),
    assistant(1, 2, 'a-final', 7, [{ type: 'reasoning', text: 'HIDDEN_REASONING_FINAL_NEVER_IN_SNAPSHOT' }, text('  最终答复第一段。\n'), text('最终答复第二段。  '), { type: 'image', data: 'ATTACHMENT_REPRESENTATION_NEVER_IN_SNAPSHOT' }]),
    end(1, 8),
  ]
  const host = makeHost({ [SID]: events })
  const delivered = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn(snapshot) { delivered.push(snapshot); return { accepted: true } } })
  assert.equal(observer.start(), true)
  assert.equal(observer.start(), true)
  assert.equal(host.listeners, 1)
  const report = await observer.catchUp()
  assert.equal(report.delivered, 1)
  assert.equal(delivered.length, 1)
  const snapshot = delivered[0]
  assert.deepEqual(snapshot, { sessionId: SID, turnId: 'turn:1', messages: [{ messageId: 'u-real', role: 'user', text: '请记住：以后回答先给结论。' }, { messageId: 'a-final', role: 'assistant', text: '最终答复第一段。\n最终答复第二段。' }] })
  assert.deepEqual(Object.keys(snapshot), ['sessionId', 'turnId', 'messages'])
  assert.deepEqual(Object.keys(snapshot.messages[0]), ['messageId', 'role', 'text'])
  const serialized = JSON.stringify(snapshot)
  for (const forbidden of ['PRIVATE PROTECTED', 'PRIVATE CONTINUATION', '中间步骤', 'HIDDEN_REASONING', 'TOOL_ARGS', 'RAW_TOOL_RESULT', 'ATTACHMENT_REPRESENTATION', 'call-1', 'reasoning']) assert.equal(serialized.includes(forbidden), false, forbidden)
  assert.equal(Object.isFrozen(snapshot), true)
  assert.equal(Object.isFrozen(snapshot.messages), true)
  assert.equal(Object.isFrozen(snapshot.messages[0]), true)
  assert.equal(Object.isFrozen(snapshot.messages[1]), true)
  assert.throws(() => { snapshot.messages[0].text = 'changed' }, TypeError)
  assert.throws(() => { snapshot.messages.push({}) }, TypeError)
  assert.equal(observer.getLastSnapshot(), snapshot)
  const stats = observer.stats()
  assert.equal(stats.lastScan.invalid, 0)
  assert.equal(stats.lastScan.empty, 0)
  assert.equal(stats.lastScan.notCompleted, 0)
  assert.equal(stats.lastScan.delivered, 1)
  assert.equal(stats.recentTurns.length, 1)
  assert.equal(stats.recentTurns[0].digest, turnSnapshotDigest(snapshot))
  assert.equal(stats.recentTurns[0].outcome, 'delivered')
  assert.equal(stats.recentTurns[0].callbackAccepted, true)
  assert.equal(JSON.stringify(stats).includes('请记住'), false)
  assert.equal(JSON.stringify(stats).includes('最终答复'), false)
  assert.equal(Object.isFrozen(stats), true)
  assert.equal(Object.isFrozen(stats.recentTurns), true)
  observer.stop()
})

test('incomplete, cancelled, error, interrupted, max-token and recovered open turns never deliver', async () => {
  const cases = [
    ['open-without-end', [start(1, 1), user('u', 2, '未完成'), assistant(1, 1, 'a', 3, [text('中间回复')])]],
    ['aborted', [start(1, 1), user('u', 2, '取消'), assistant(1, 1, 'a', 3, [text('取消前正文')], { interrupted: true }), end(1, 4, 'aborted')]],
    ['error', [start(1, 1), user('u', 2, '失败'), assistant(1, 1, 'a', 3, [text('已有文本但回合失败')]), end(1, 4, 'error')]],
    ['max-tokens', [start(1, 1), user('u', 2, '截断'), assistant(1, 1, 'a', 3, [text('已有文本但回合截断')]), end(1, 4, 'max-tokens')]],
    ['interrupted-recovery-closer', [start(1, 1), user('u', 2, '崩溃恢复'), assistant(1, 1, 'a', 3, [text('恢复关闭不是完成')]), end(1, 4, 'interrupted')]],
    ['interrupted-reason-with-kind-completed-would-be-rejected-by-flag', [start(1, 1), user('u', 2, '中断的assistant'), assistant(1, 1, 'a', 3, [text('不应交付')], { interrupted: true }), end(1, 4, 'completed')]],
    ['forked-closer', [start(1, 1), user('u', 2, 'fork'), assistant(1, 1, 'a', 3, [text('fork不是真实完成')]), end(1, 4, 'forked')]],
  ]
  for (const [name, events] of cases) {
    const host = makeHost({ [SID]: events })
    let calls = 0
    const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn() { calls += 1 } })
    observer.start()
    const report = await observer.catchUp()
    assert.equal(calls, 0, name)
    assert.equal(report.delivered, 0, name)
    assert.equal(report.running, true, name)
    if (name === 'open-without-end') assert.equal(report.lastScan.notCompleted, 0, name)
    else if (name === 'interrupted-reason-with-kind-completed-would-be-rejected-by-flag') assert.equal(report.lastScan.empty, 1, name)
    else if (name !== 'aborted') assert.equal(report.lastScan.notCompleted, 1, name)
    observer.stop()
  }
})

test('completed turns without usable final assistant or genuine bounded human input are suppressed', async () => {
  const cases = [
    ['missing-assistant', [start(1, 1), user('u', 2, '问'), end(1, 3)], 'empty'],
    ['reasoning-only-final', [start(1, 1), user('u', 2, '问'), assistant(1, 1, 'a', 3, [{ type: 'reasoning', text: '隐藏推理' }]), end(1, 4)], 'empty'],
    ['tool-call-only-final', [start(1, 1), user('u', 2, '问'), assistant(1, 1, 'a', 3, [{ type: 'tool-call', id: 'c', name: 'x', arguments: '{}' }]), end(1, 4)], 'empty'],
    ['whitespace-final-overwrites-earlier-text', [start(1, 1), user('u', 2, '问'), assistant(1, 1, 'a1', 3, [text('中间文字')]), assistant(1, 2, 'a2', 4, [text('   \n ')]), end(1, 5)], 'empty'],
    ['no-real-user', [start(1, 1), user('protect', 2, 'injected only', 'engram-protected-rules'), assistant(1, 1, 'a', 3, [text('答')]), end(1, 4)], 'invalid'],
    ['invalid-user-id', [start(1, 1), user('bad\u0000id', 2, '问'), assistant(1, 1, 'a', 3, [text('答')]), end(1, 4)], 'invalid'],
    ['invalid-assistant-id', [start(1, 1), user('u', 2, '问'), assistant(1, 1, 'x'.repeat(201), 3, [text('答')]), end(1, 4)], 'invalid'],
    ['too-long-assistant-4001', [start(1, 1), user('u', 2, '问'), assistant(1, 1, 'a', 3, [text('答'.repeat(4001))]), end(1, 4)], 'invalid'],
  ]
  for (const [name, events, bucket] of cases) {
    const host = makeHost({ [SID]: events })
    let calls = 0
    const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn() { calls += 1 } })
    observer.start()
    const report = await observer.catchUp()
    assert.equal(calls, 0, name)
    assert.equal(report.delivered, 0, name)
    assert.equal(report.lastScan[bucket], 1, name)
    assert.equal(report.lastScan.eligible, 0, name)
    observer.stop()
  }
})

test('snapshot bounds match default soft service: eight messages, 4000 chars each, wrapped input 24000', async () => {
  const exact = [start(1, 1), user('u', 2, '问'), assistant(1, 1, 'a', 3, [text('答'.repeat(4000))]), end(1, 4)]
  let accepted = 0
  const h1 = makeHost({ [SID]: exact })
  const o1 = createSoftMemoryTurnObserver({ enabled: true, ctx: h1.ctx, onCompletedTurn(snapshot) { accepted += 1; assert.equal(Array.from(snapshot.messages[1].text).length, 4000) } })
  o1.start(); assert.equal((await o1.catchUp()).delivered, 1); assert.equal(accepted, 1); o1.stop()
  const tooMany = [start(1, 1)]
  for (let i = 0; i < 8; i += 1) tooMany.push(user('u' + i, i + 2, '问' + i))
  tooMany.push(assistant(1, 1, 'a', 10, [text('答')]), end(1, 11))
  const h2 = makeHost({ [SID]: tooMany })
  let second = 0
  const o2 = createSoftMemoryTurnObserver({ enabled: true, ctx: h2.ctx, onCompletedTurn() { second += 1 } })
  o2.start(); const r2 = await o2.catchUp(); assert.equal(second, 0); assert.equal(r2.lastScan.invalid, 1); o2.stop()
  const tooLarge = [start(1, 1)]
  for (let i = 0; i < 6; i += 1) tooLarge.push(user('u' + i, i + 2, String(i).repeat(4000)))
  tooLarge.push(assistant(1, 1, 'a', 9, [text('7'.repeat(4000))]), end(1, 10))
  const h3 = makeHost({ [SID]: tooLarge })
  let third = 0
  const o3 = createSoftMemoryTurnObserver({ enabled: true, ctx: h3.ctx, onCompletedTurn() { third += 1 } })
  o3.start(); const r3 = await o3.catchUp(); assert.equal(third, 0); assert.equal(r3.lastScan.invalid, 1); o3.stop()
  assert.equal(SOFT_MEMORY_TURN_DEFAULTS.maxMessages, 8)
  assert.equal(SOFT_MEMORY_TURN_DEFAULTS.maxMessageChars, 4000)
  assert.equal(SOFT_MEMORY_TURN_DEFAULTS.maxInputChars, 24000)
})

test('hot events deliver only newly completing turns and replay/scan/poll/catchUp are idempotent', async () => {
  const history = completedTurn(1, 1, '历史问题', '历史回答')
  const host = makeHost({ [SID]: history })
  const calls = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn(snapshot) { calls.push(snapshot.turnId); return { accepted: true } } })
  assert.equal(observer.start(), true)
  // First observed official event is the new turn's committed end at seq 8. The older completed turn ended at seq 4.
  const second = completedTurn(2, 5, '现在的问题', '现在的回答')
  for (const item of second) host.append(SID, item)
  host.emit(SID, second[3])
  let stats = await observer.whenIdle()
  assert.deepEqual(calls, ['turn:2'])
  assert.equal(stats.delivered, 1)
  assert.equal(stats.duplicate, 0)
  assert.equal(stats.running, true)
  assert.equal(stats.pending, 0)
  assert.equal(stats.queuedHot, 0)
  // Re-emitting the hot close is coalesced with a read and still cannot duplicate the completed turn.
  host.emit(SID, second[3])
  await observer.whenIdle()
  await observer.scan(SID)
  await observer.poll(SID)
  const finalReport = await observer.catchUp()
  assert.deepEqual(calls, ['turn:2', 'turn:1'], 'explicit replay may add not-yet-seen history once only')
  assert.equal(finalReport.delivered, 2)
  assert.equal(finalReport.duplicate > 0, true)
  assert.deepEqual(observer.stats().recentTurns.map((item) => item.turnId), ['turn:1', 'turn:2'])
  const again = await observer.catchUp()
  assert.equal(again.delivered, 2)
  assert.equal(calls.filter((id) => id === 'turn:2').length, 1)
  // A later turn is independent and arrives through the hot path.
  const third = completedTurn(3, 9, '第三个问题', '第三个回答')
  for (const item of third) { host.append(SID, item); host.emit(SID, item) }
  stats = await observer.whenIdle()
  assert.deepEqual(calls, ['turn:2', 'turn:1', 'turn:3'])
  assert.equal(stats.delivered, 3)
  assert.equal(observer.stats().recentTurns[0].turnId, 'turn:3')
  assert.equal(observer.stop(), true)
  assert.equal(observer.stop(), true)
  assert.equal(host.unsubscribed, 1)
  assert.equal(host.listeners, 0)
  host.emit(SID, second[3])
  const stoppedReport = await observer.catchUp()
  assert.equal(stoppedReport.running, false)
  assert.equal(stoppedReport.stopped, true)
  assert.equal(stoppedReport.delivered, 3)
  observer.stop()
})

test('catchUp reconstructs multiple independent turns in order and never duplicates replay', async () => {
  const host = makeHost({ [SID]: [...completedTurn(1, 1), ...completedTurn(2, 5)] })
  const calls = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn(snapshot) { calls.push(snapshot) } })
  observer.start()
  const first = await observer.catchUp()
  assert.deepEqual(calls.map((item) => item.turnId), ['turn:1', 'turn:2'])
  assert.equal(calls[0].messages[0].text, '请帮我记录：以后先给结论。')
  assert.equal(calls[1].messages[0].text, '请帮我记录：以后先给结论。')
  assert.equal(first.delivered, 2)
  const second = await observer.catchUp()
  assert.equal(second.delivered, 2)
  assert.equal(second.duplicate, 2)
  assert.equal(calls.length, 2)
  const more = completedTurn(3, 9)
  for (const item of more) host.append(SID, item)
  const third = await observer.poll()
  assert.equal(third.delivered, 3)
  assert.equal(calls.length, 3)
  assert.equal(calls[2].turnId, 'turn:3')
  assert.equal(observer.stop(), true)
})

test('callback rejection or synchronous throw is contained and later turns continue', async () => {
  const host = makeHost({ [SID]: completedTurn(1, 1) })
  const attempts = []
  const diagnostics = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn(snapshot) { attempts.push(snapshot.turnId); if (snapshot.turnId === 'turn:1') return Promise.reject(new Error('soft store rejected')); if (snapshot.turnId === 'turn:2') throw new Error('synchronous callback failure'); return { accepted: true } }, onError(info) { diagnostics.push(info); throw new Error('diagnostic sink is also broken') } })
  observer.start()
  const first = await observer.catchUp()
  assert.deepEqual(attempts, ['turn:1'])
  assert.equal(first.running, true)
  assert.equal(first.delivered, 0)
  assert.equal(first.callbackErrors, 1)
  assert.equal(first.recentTurns[0].outcome, 'callback-error')
  assert.equal(first.recentTurns[0].callbackAccepted, false)
  assert.equal(diagnostics.at(-1).error.message, 'soft store rejected')
  const second = completedTurn(2, 5)
  for (const item of second) { host.append(SID, item); host.emit(SID, item) }
  let stats = await observer.whenIdle()
  assert.deepEqual(attempts, ['turn:1', 'turn:2'])
  assert.equal(stats.callbackErrors, 2)
  assert.equal(stats.delivered, 0)
  assert.equal(stats.errors, 2)
  assert.equal(stats.lastScan.callbackErrors, 1)
  assert.equal(stats.lastScan.delivered, 0)
  assert.equal(stats.running, true)
  const third = completedTurn(3, 9)
  for (const item of third) { host.append(SID, item); host.emit(SID, item) }
  stats = await observer.whenIdle()
  assert.deepEqual(attempts, ['turn:1', 'turn:2', 'turn:3'])
  assert.equal(stats.callbackErrors, 2)
  assert.equal(stats.delivered, 1)
  assert.equal(stats.errors, 2)
  assert.equal(stats.lastScan.callbackErrors, 0)
  assert.equal(stats.lastScan.delivered, 1)
  assert.equal(observer.stats().recentTurns[0].outcome, 'delivered')
  assert.equal(observer.stats().recentTurns[1].outcome, 'callback-error')
  observer.stop()
})

test('a busy acknowledgement is deferred, never delivered or seen, and a later completed-scan can hand it off again; async onError is contained', async () => {
  const host = makeHost({ [SID]: completedTurn(1, 1) })
  const seen = []
  let diagCount = 0
  let accepting = false
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn(snapshot) { seen.push(snapshot.turnId); return accepting ? { accepted: true } : { accepted: false, reason: 'busy', code: 'BUSY' } }, onError() { diagCount += 1; return Promise.reject(new Error('async diagnostic rejection')) } })
  observer.start()
  await observer.catchUp()
  const first = await observer.whenIdle()
  assert.ok(seen.length >= 1 && seen.every((turnId) => turnId === 'turn:1'))
  assert.equal(first.delivered, 0)
  assert.ok(first.deferred >= 1)
  assert.equal(first.seen, 0)
  assert.equal(first.callbackErrors, 0)
  assert.equal(first.recentTurns[0].outcome, 'deferred')
  assert.equal(first.recentTurns[0].callbackAccepted, false)
  // The observer must not permanently mark a refused handoff as consumed. A later normal scan succeeds.
  accepting = true
  const before = seen.length
  await observer.catchUp()
  const stats = await observer.whenIdle()
  assert.equal(seen.length, before + 1)
  assert.equal(seen[seen.length - 1], 'turn:1')
  assert.equal(stats.delivered, 1)
  assert.equal(stats.deferred, first.deferred)
  assert.equal(stats.seen, 1)
  assert.equal(stats.callbackErrors, 0)
  assert.equal(stats.recentTurns[0].outcome, 'delivered')
  assert.equal(stats.recentTurns[0].callbackAccepted, true)
  assert.equal(stats.recentTurns[1].outcome, 'deferred')
  host.failRead(SID, Object.assign(new Error('disk temporarily unavailable'), { code: 'E_TEMP_READ' }))
  await observer.catchUp()
  assert.equal(diagCount, 1)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(observer.stats().running, true)
  observer.stop()
})

test('official query failures and malformed logs are contained, reported to onError, and do not block healthy sessions', async () => {
  const host = makeHost({ 'session-bad': [], 'session-good': completedTurn(1, 1) })
  host.failRead('session-bad', Object.assign(new Error('corrupt zip member'), { code: 'E_CORRUPT' }))
  const diagnostics = []
  const calls = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, onCompletedTurn(snapshot) { calls.push(snapshot.sessionId) }, onError(info) { diagnostics.push(info) } })
  observer.start()
  let report = await observer.catchUp()
  assert.deepEqual(calls, ['session-good'])
  assert.equal(report.readErrors, 1)
  assert.equal(report.errors, 1)
  assert.equal(report.delivered, 1)
  assert.equal(report.lastError.code, 'E_CORRUPT')
  assert.equal(report.lastError.scope, 'read-session')
  assert.equal(diagnostics.length, 1)
  assert.equal(JSON.stringify(report).includes('corrupt zip member'), true)
  assert.equal(JSON.stringify(calls).includes('请帮我记录'), false)
  host.failList(Object.assign(new Error('listing unavailable'), { code: 'E_LIST' }))
  report = await observer.catchUp()
  assert.equal(report.running, true)
  assert.equal(report.readErrors, 2)
  assert.equal(report.lastError.scope, 'list-sessions')
  assert.equal(diagnostics.at(-1).error.code, 'E_LIST')
  host.clearListError()
  report = await observer.scan('   ')
  assert.equal(report.errors, 3)
  assert.equal(report.lastError.code, 'INVALID_SCAN_TARGET')
  // An enabled observer with an unavailable query at scan time keeps running and reports, rather than throwing.
  const late = { ctx: { on() { return () => {} }, get() { return undefined } }, enabled: true, onCompletedTurn() {} }
  const unattached = createSoftMemoryTurnObserver(late)
  unattached.start()
  report = await unattached.catchUp()
  assert.equal(report.running, true)
  assert.equal(report.readErrors, 1)
  unattached.stop()
  observer.stop()
})

test('canonical JSON sorts keys recursively and digest is stable but content-sensitive', () => {
  assert.equal(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] }), '{"a":[{"c":3,"d":2}],"b":1}')
  const one = { sessionId: SID, turnId: 'turn:1', messages: [{ messageId: 'u', role: 'user', text: '原问题' }, { messageId: 'a', role: 'assistant', text: '回答' }] }
  const two = { messages: [{ text: '原问题', role: 'user', messageId: 'u' }, { text: '回答', role: 'assistant', messageId: 'a' }], turnId: 'turn:1', sessionId: SID }
  assert.equal(turnSnapshotDigest(one), turnSnapshotDigest(two))
  assert.match(turnSnapshotDigest(one), /^[0-9a-f]{64}$/)
  const changed = structuredClone(one); changed.messages[1].text = '另一回答'
  assert.notEqual(turnSnapshotDigest(one), turnSnapshotDigest(changed))
  const extracted = extractCompletedTurns(SID, completedTurn(1, 1))
  assert.equal(extracted.turns.length, 1)
  assert.equal(extracted.turns[0].digest, turnSnapshotDigest(extracted.turns[0].snapshot))
  assert.equal(extracted.turns[0].snapshot.sessionId, SID)
  assert.equal(extractCompletedTurns(SID, null).turns.length, 0)
  assert.equal(extractCompletedTurns('bad\u0000session', completedTurn(1, 1)).turns.length, 0)
})

test('custom trusted limits and bounded recent-turn summaries are honored', async () => {
  const events = [
    start(1, 1), user('u1', 2, '第一问'), user('u2', 3, '第二问'), assistant(1, 1, 'a1', 4, [text('答')]), end(1, 5),
    ...completedTurn(2, 6, '第三问', '第二答'),
  ]
  const host = makeHost({ [SID]: events })
  const calls = []
  const seenAtCallback = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx: host.ctx, limits: { maxMessages: 3, maxMessageChars: 10, maxInputChars: 512 }, maxRecent: 1, onCompletedTurn(snapshot) { calls.push(snapshot); seenAtCallback.push(observer.stats().seen) ; return { accepted: true } } })
  assert.equal(observer.enabled, true)
  observer.start(); const report = await observer.catchUp()
  assert.equal(report.delivered, 2)
  assert.deepEqual(calls[0].messages.map((item) => item.role), ['user', 'user', 'assistant'])
  assert.deepEqual(seenAtCallback, [1, 2])
  const stats = observer.stats()
  assert.equal(stats.recentTurns.length, 1)
  assert.equal(stats.recentTurns[0].turnId, 'turn:2')
  assert.equal(stats.seen, 2)
  observer.stop()
})

test('onCompleted alias and disposable subscription work with explicit query; stop disposes once', async () => {
  const host = makeHost({ [SID]: completedTurn(1, 1) })
  let disposed = 0
  let rawListener = null
  const ctx = { on(type, listener) { assert.equal(type, 'session/event'); rawListener = listener; return { dispose() { disposed += 1; rawListener = null } } } }
  const calls = []
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx, query: host.query, onCompleted(snapshot) { calls.push(snapshot.turnId) } })
  assert.equal(observer.enabled, true)
  assert.equal(observer.start(), true)
  assert.equal(observer.start(), true)
  assert.equal(typeof rawListener, 'function')
  const second = completedTurn(2, 5)
  for (const item of second) host.append(SID, item)
  rawListener({ id: SID }, second[3])
  let stats = await observer.whenIdle()
  assert.deepEqual(calls, ['turn:2'], 'no implicit historical replay; first observed event is new close')
  assert.equal(stats.delivered, 1)
  assert.equal(observer.stop(), true)
  assert.equal(observer.stop(), true)
  assert.equal(disposed, 1)
  assert.equal(rawListener, null)
  assert.equal(host.listeners, 0)
  assert.equal((await observer.whenIdle()).running, false)
})

test('subscription failure is contained and reported while leaving observer safely off', async () => {
  const host = makeHost({ [SID]: completedTurn(1, 1) })
  const diagnostics = []
  let callbacks = 0
  const ctx = { on() { throw Object.assign(new Error('event bus unavailable'), { code: 'E_BUS' }) }, get(name) { assert.equal(name, 'sessionQuery'); return host.query } }
  const observer = createSoftMemoryTurnObserver({ enabled: true, ctx, onCompletedTurn() { callbacks += 1 }, onError(info) { diagnostics.push(info) } })
  assert.equal(observer.enabled, true)
  assert.equal(observer.start(), false)
  const stats = observer.stats()
  assert.equal(stats.running, false)
  assert.equal(stats.errors, 1)
  assert.equal(stats.lastError.scope, 'subscribe')
  assert.equal(stats.lastError.code, 'E_BUS')
  assert.equal(observer.stop(), false)
  await observer.catchUp()
  assert.equal(callbacks, 0)
  assert.equal(diagnostics.length, 1)
  assert.equal(diagnostics[0].scope, 'subscribe')
})
