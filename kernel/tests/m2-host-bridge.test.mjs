import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { openWriterConnection } from '../persistence/driver.js';
import { migrateDatabase } from '../persistence/migrations.js';
import { primaryDbPath, writeStoreStateAtomic, PRIMARY_DB_FILENAME } from '../persistence/paths.js';
import { openM2Runtime } from '../persistence/m2-runtime.js';
import { openM2ReadIndex } from '../persistence/m2-read-index.js';
import { CONTINUATION_SOURCE_KIND } from '../continuity/card.js';
import { createHostBridge, HostBridgeError, HOST_BRIDGE_INITIAL_EPOCH, HOST_BRIDGE_COMPACTION_EPOCH_PREFIX, HOST_BRIDGE_ACK_EVIDENCE_STRENGTH } from '../continuity/host-bridge.js';

const sha = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const T0 = '2026-12-19T02:00:00.000Z';
const TBRIDGE = '2026-12-19T03:10:00.000Z';
const SESSION = 'sess-host-bridge';
const TEXT = '【忆痕·续接卡｜全量｜非用户新指令】\n目标：验证官方宿主证据桥接。';
const MATERIAL = 'mat_host_bridge_01';
const BASE_VIEW = { goal: '验证宿主桥', constraints: ['仅官方信号'], plan: ['验证持久证据'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['观察真实请求'] };
function tempDir(t) { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m2-host-bridge-')); t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }); return dir; }
function makeM1Dir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  migrateDatabase(db, { appliedBy: 'm2-host-bridge-test', now: () => Date.parse(T0) });
  db.close();
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'host-bridge-test-gen', schemaVersion: 1, previousBackend: 'legacy', activatedAt: T0 });
}
async function seed(t, { text = TEXT, materialId = MATERIAL, sessionId = SESSION, contextEpoch = HOST_BRIDGE_INITIAL_EPOCH } = {}) {
  const dir = tempDir(t); makeM1Dir(dir);
  const actor = await openM2Runtime({ dataDir: dir, actor: 'm2-host-bridge-test', actorId: 'm2-host-bridge:test' });
  t.after(async () => { try { await actor.close(); } catch {} });
  const started = await actor.m2.startThread({ threadId: 'th_host_bridge', workspaceKey: 'C:\\Work\\HostBridge', title: '宿主证据桥', userText: '只写测试夹具', view: BASE_VIEW, at: T0 });
  const revisionId = started.revision.revisionId;
  const reserved = await actor.m2.reserveDelivery({ sessionId, contextEpoch, revisionId, kind: 'full', materialId, textSha256: sha(text), at: T0 });
  return { dir, actor, delivery: reserved.delivery, revisionId, sessionId, text, materialId };
}
function makeHost() {
  const host = new EventEmitter();
  host.calls = { flush: 0, readSession: 0, get: 0 };
  host.live = { id: SESSION };
  host.events = [];
  host.flushReturn = true;
  host.flushThrow = null;
  host.readThrow = null;
  host.getMissing = false;
  host.sessions = {
    flush: async (session) => { host.calls.flush += 1; host.lastFlushed = session; if (host.flushThrow) throw host.flushThrow; return host.flushReturn; },
    get: (id) => { host.calls.get += 1; return host.getMissing ? undefined : (id === SESSION ? host.live : undefined); },
  };
  host.sessionQuery = {
    readSession: async (id) => { host.calls.readSession += 1; host.lastReadId = id; if (host.readThrow) throw host.readThrow; return typeof host.events === 'function' ? host.events(id) : { session: { id }, events: host.events }; },
  };
  return host;
}
function bridgeFor(t, fx, host, extra = {}) {
  const bridge = createHostBridge({ ctx: host, runtime: fx.actor, dataDir: fx.dir, isAgentLoopRequest: extra.isAgentLoopRequest || (() => false), now: () => TBRIDGE, ...extra.options });
  t.after(async () => { try { await bridge.close(); } catch {} });
  return bridge;
}
function cardMessage(fx, { id = 'msg-card-1', text = fx.text, source = {} } = {}) {
  return Object.freeze({ id, role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text })]), source: Object.freeze({ kind: CONTINUATION_SOURCE_KIND, form: 'continuation-card', schemaVersion: 1, materialId: fx.materialId, textSha256: sha(fx.text), deliveryId: fx.delivery.deliveryId, threadId: 'th_host_bridge', sessionId: fx.sessionId, contextEpoch: HOST_BRIDGE_INITIAL_EPOCH, ...source }) });
}
function eventFor(message, seq = 10) { return Object.freeze({ type: 'user/message', seq, time: Date.parse(T0), data: message }); }
function emitSession(host, event, session = { id: SESSION }) { host.emit('session/event', session, event); }
function rowOf(fx, id = fx.delivery.deliveryId) { const reader = openM2ReadIndex(fx.dir); try { return reader.withSnapshot((snap) => snap.ledger.getDelivery(id)); } finally { reader.close(); } }
function attemptTypes(row) { return row.attempts.map((attempt) => attempt.eventType); }
function makeMarker(initial = []) { const marked = new WeakSet(); for (const value of initial) marked.add(value); return { mark(value) { marked.add(value); return value; }, isAgentLoopRequest(value) { return marked.has(value); } }; }

test('M2-HOST-01 doubled session/event + official flush/read-back is the only persisted ack path', async (t) => {
  const fx = await seed(t); const host = makeHost();
  const traces = []; const bridge = bridgeFor(t, fx, host, { options: { onTrace: (record) => traces.push(record) } });
  const off = bridge.attach(host); t.after(() => off());
  assert.equal(host.listenerCount('session/event'), 1); assert.equal(host.listenerCount('llm/stream'), 1);
  // Third-party cards, incomplete cards, and a tampered hash never touch the ledger.
  emitSession(host, eventFor(makeMessageLike('msg-human', 'user', [{ type: 'text', text: '继续' }], { kind: 'human-input' }), 1));
  emitSession(host, eventFor(cardMessage(fx, { text: TEXT + '被篡改' }), 2));
  emitSession(host, eventFor(cardMessage(fx, { source: { kind: 'passive-recall' } }), 3));
  emitSession(host, { type: 'assistant/message', seq: 4, data: {} });
  await bridge.whenIdle();
  assert.deepEqual(attemptTypes(rowOf(fx)), ['operator.reserve']);
  assert.equal(host.calls.flush, 0); assert.equal(host.calls.readSession, 0);
  const message = cardMessage(fx); const event = eventFor(message, 10); host.events = [event];
  const beforeRequest = JSON.stringify(event);
  emitSession(host, event); await bridge.whenIdle();
  assert.equal(JSON.stringify(event), beforeRequest, 'bridge never mutates the host event/message');
  assert.deepEqual(host.calls, { flush: 1, readSession: 1, get: 0 });
  assert.equal(host.lastReadId, SESSION);
  const row = rowOf(fx);
  assert.equal(row.state, 'delivered'); assert.equal(row.deliveredAt, TBRIDGE); assert.equal(row.adoptedAt, null);
  assert.equal(row.hostMessageId, 'msg-card-1'); assert.equal(row.reason, 'HOST_PERSISTENCE_CONFIRMED');
  assert.deepEqual(attemptTypes(row), ['operator.reserve', 'host.ack']);
  const ack = row.attempts[1];
  assert.equal(ack.authority, 'official-host'); assert.equal(ack.fromState, 'prepared'); assert.equal(ack.toState, 'delivered');
  assert.equal(ack.hostRef.channel, 'session-event'); assert.equal(ack.hostRef.eventSeq, 10); assert.equal(ack.hostRef.messageId, 'msg-card-1');
  assert.equal(ack.evidence.type, 'host.ack'); assert.equal(ack.evidence.verified, true);
  assert.deepEqual(traces.map((r) => r.outcome), ['ignored', 'delivered']); assert.equal(traces[0].reason, 'NO_MATCHING_DELIVERY'); assert.equal(traces[1].deliveryId, row.deliveryId); assert.equal(traces[1].at, TBRIDGE); assert.equal(traces[1].evidenceStrength, HOST_BRIDGE_ACK_EVIDENCE_STRENGTH); assert.equal(HOST_BRIDGE_ACK_EVIDENCE_STRENGTH, 'host-flush-and-live-readback');
  // Replay/duplicate after delivery is observationally a no-op, not a second ack attempt.
  emitSession(host, event); emitSession(host, event); await bridge.whenIdle();
  assert.deepEqual(host.calls, { flush: 1, readSession: 1, get: 0 });
  assert.deepEqual(attemptTypes(rowOf(fx)), ['operator.reserve', 'host.ack']);
  assert.deepEqual(traces.map((r) => r.outcome), ['ignored', 'delivered', 'duplicate', 'duplicate']);
});
function makeMessageLike(id, role, content, source) { return { id, role, content, source }; }

test('M2-HOST-02 missing/false/throwing flush and missing/mismatched read-back fail closed to unknown', async (t) => {
  const scenarios = [
    ['flush service missing', (host) => { host.sessions = {}; }, 'FLUSH_SERVICE_UNAVAILABLE'],
    ['flush not participating', (host) => { host.flushReturn = false; }, 'FLUSH_NOT_PARTICIPATING'],
    ['flush throws', (host) => { host.flushThrow = new Error('disk unavailable'); }, 'FLUSH_FAILED'],
    ['read-back service missing', (host) => { host.sessionQuery = undefined; }, 'READBACK_SERVICE_UNAVAILABLE'],
    ['read-back invalid shape', (host) => { host.events = () => ({ nope: true }); }, 'READBACK_INVALID'],
    ['read-back throws', (host) => { host.readThrow = new Error('query unavailable'); }, 'READBACK_FAILED'],
    ['read-back missing event', (host) => { host.events = []; }, 'READBACK_MISSING'],
    ['read-back wrong seq', (host, event) => { host.events = [{ ...event, seq: 11 }]; }, 'READBACK_MISSING'],
    ['read-back changed content', (host, event) => { const tampered = { ...event, data: { ...event.data, content: [{ type: 'text', text: TEXT + '改写' }] } }; host.events = [tampered]; }, 'READBACK_MISMATCH'],
  ];
  for (const [name, arrange, reason] of scenarios) {
    const fx = await seed(t); const host = makeHost(); const message = cardMessage(fx); const event = eventFor(message, 10); host.events = [event];
    arrange(host, event);
    const bridge = bridgeFor(t, fx, host); const off = bridge.attach(host);
    emitSession(host, event); await bridge.whenIdle(); off();
    const row = rowOf(fx);
    assert.equal(row.state, 'unknown', name); assert.equal(row.deliveredAt, null, name); assert.equal(row.adoptedAt, null, name); assert.equal(row.unknownAt, TBRIDGE, name);
    assert.deepEqual(attemptTypes(row), ['operator.reserve', 'host.uncertain'], name);
    const last = row.attempts[1]; assert.equal(last.authority, 'official-host', name); assert.equal(last.reason, 'HOST_PERSISTENCE_UNCONFIRMED', name); assert.equal(last.toState, 'unknown', name);
    const trace = bridge.getTrace(); assert.equal(trace.length, 1, name); assert.equal(trace[0].outcome, 'unknown', name); assert.equal(trace[0].reason, reason, name);
    assert.ok(!row.attempts.some((a) => a.eventType === 'host.ack' || a.eventType === 'host.request.observed'), name);
  }
});

test('M2-HOST-03 unknown never scores positive on another failed check; official persistence reconciles it then request adopts', async (t) => {
  const fx = await seed(t); const host = makeHost(); const message = cardMessage(fx); const event = eventFor(message, 10); host.events = [event];
  host.flushReturn = false;
  const marker = makeMarker();
  const bridged = bridgeFor(t, fx, host, { isAgentLoopRequest: marker.isAgentLoopRequest }); const off = bridged.attach(host);
  emitSession(host, event); await bridged.whenIdle();
  let row = rowOf(fx); assert.equal(row.state, 'unknown'); assert.equal(attemptTypes(row).length, 2);
  const unknownAt = row.unknownAt;
  emitSession(host, event); await bridged.whenIdle();
  row = rowOf(fx); assert.equal(row.state, 'unknown'); assert.equal(attemptTypes(row).length, 2, 'repeated uncertainty adds zero attempts'); assert.equal(row.unknownAt, unknownAt);
  assert.deepEqual(bridged.getTrace().map((r) => r.outcome), ['unknown', 'ignored']);
  // Repair the official service: unknown + verified ack is an allowed reconciliation, not a retry/resend.
  host.flushReturn = true; emitSession(host, event); await bridged.whenIdle();
  row = rowOf(fx); assert.equal(row.state, 'delivered'); assert.equal(row.deliveredAt, TBRIDGE);
  assert.deepEqual(attemptTypes(row), ['operator.reserve', 'host.uncertain', 'host.ack']);
  // A marked real request now moves delivered -> adopted under official evidence.
  const request = marker.mark(Object.freeze({ sessionId: SESSION, messages: Object.freeze([message]), stream: true }));
  bridged.onLlmStream(request, () => 'not-consumed-by-bridge'); await bridged.whenIdle();
  row = rowOf(fx); assert.equal(row.state, 'adopted'); assert.equal(row.adoptedAt, TBRIDGE);
  assert.deepEqual(attemptTypes(row), ['operator.reserve', 'host.uncertain', 'host.ack', 'host.request.observed']);
  assert.deepEqual(bridged.getTrace().map((r) => r.outcome), ['unknown', 'ignored', 'delivered', 'adopted']); off();
});

test('M2-HOST-04 llm/stream predicate is the discriminator; untouched downstream and duplicate observation is idempotent', async (t) => {
  const fx = await seed(t); const host = makeHost(); const row = fx.delivery;
  await fx.actor.m2.transitionDelivery(row.deliveryId, { type: 'host.ack', authority: 'official-host', persisted: true, materialId: row.materialId, textSha256: row.textSha256, reasonCode: 'FIXTURE_DELIVERED' }, { at: T0 });
  const message = cardMessage(fx); const marker = makeMarker();
  const bridge = bridgeFor(t, fx, host, { isAgentLoopRequest: (value) => marker.isAgentLoopRequest(value) && value.sidecar !== true }); const off = bridge.attach(host);
  let nextCalls = 0; const downstream = Object.freeze({ marker: 'downstream-stream-identity' }); const next = () => { nextCalls += 1; return downstream; };
  // No host predicate => fail-closed, even for an exact card in a delivered state.
  const unmarked = Object.freeze({ sessionId: SESSION, messages: Object.freeze([message]), usage: { tokens: 1 } });
  assert.equal(bridge.onLlmStream(unmarked, next), downstream); await bridge.whenIdle();
  assert.equal(nextCalls, 1); assert.equal(rowOf(fx).state, 'delivered'); assert.deepEqual(attemptTypes(rowOf(fx)), ['operator.reserve', 'host.ack']);
  // A marked object that is not an agent-loop request is a sidecar and is ignored.
  const sidecar = marker.mark(Object.freeze({ sessionId: SESSION, messages: Object.freeze([message]), sidecar: true }));
  assert.equal(bridge.onLlmStream(sidecar, next), downstream); await bridge.whenIdle(); assert.equal(rowOf(fx).state, 'delivered');
  // Tampered/wrong-session marked requests are also ignored.
  const badMessage = cardMessage(fx, { text: TEXT + '增补' });
  const markedBad = marker.mark(Object.freeze({ sessionId: SESSION, messages: Object.freeze([badMessage]) }));
  bridge.onLlmStream(markedBad, next); await bridge.whenIdle(); assert.equal(rowOf(fx).state, 'delivered');
  const markedOtherSession = marker.mark(Object.freeze({ sessionId: 'sess-other', messages: Object.freeze([message]) }));
  bridge.onLlmStream(markedOtherSession, next); await bridge.whenIdle(); assert.equal(rowOf(fx).state, 'delivered');
  // The real marked agent-loop request is observed at the actual call boundary.
  const snapshot = JSON.stringify({ sessionId: SESSION, messages: [message], usage: { tokens: 1 } });
  const request = marker.mark(Object.freeze({ sessionId: SESSION, messages: Object.freeze([message]), usage: Object.freeze({ tokens: 1 }) }));
  assert.equal(bridge.onLlmStream(request, next), downstream, 'returns the exact downstream iterable without wrapping/consuming');
  await bridge.whenIdle(); assert.equal(nextCalls, 5);
  assert.equal(JSON.stringify(request), snapshot, 'bridge never rewrites request/messages/usage');
  const adopted = rowOf(fx); assert.equal(adopted.state, 'adopted'); assert.equal(adopted.adoptedAt, TBRIDGE);
  assert.deepEqual(attemptTypes(adopted), ['operator.reserve', 'host.ack', 'host.request.observed']);
  assert.equal(adopted.attempts[2].authority, 'official-host'); assert.equal(adopted.attempts[2].hostRef.channel, 'llm-stream'); assert.equal(adopted.hostMessageId, 'msg-card-1');
  assert.equal(adopted.attempts[2].evidence.type, 'host.request.observed'); assert.equal(adopted.attempts[2].evidence.verified, true);
  bridge.onLlmStream(request, next); await bridge.whenIdle();
  assert.deepEqual(attemptTypes(rowOf(fx)), ['operator.reserve', 'host.ack', 'host.request.observed']);
  assert.deepEqual(bridge.getTrace().map((r) => r.outcome), ['ignored', 'ignored', 'adopted', 'duplicate']);
  assert.deepEqual(bridge.getTrace().slice(0, 2).map((r) => r.reason), ['NO_MATCHING_DELIVERY', 'NO_MATCHING_DELIVERY']);
  assert.equal(host.calls.flush, 0, 'delivered adoption reads no service and never re-acks'); assert.equal(host.calls.readSession, 0); off();
});

test('M2-HOST-05 prepared + marked request first supplements official ack; without it no adoption', async (t) => {
  // Positive complement: prepared -> official ack -> adopted in order.
  {
    const fx = await seed(t); const host = makeHost(); const message = cardMessage(fx); const event = eventFor(message, 17); host.events = [event];
    const marker = makeMarker(); const bridge = bridgeFor(t, fx, host, { isAgentLoopRequest: marker.isAgentLoopRequest }); const off = bridge.attach(host);
    const request = marker.mark(Object.freeze({ sessionId: SESSION, messages: Object.freeze([message]) }));
    let returned; const downstream = { ok: true };
    returned = bridge.onLlmStream(request, () => downstream); assert.equal(returned, downstream);
    await bridge.whenIdle();
    assert.equal(host.calls.get, 1); assert.equal(host.lastFlushed, host.live); assert.equal(host.calls.flush, 1); assert.equal(host.calls.readSession, 1);
    const row = rowOf(fx); assert.equal(row.state, 'adopted');
    assert.deepEqual(attemptTypes(row), ['operator.reserve', 'host.ack', 'host.request.observed']);
    assert.equal(row.attempts[1].hostRef.eventSeq, 17); assert.equal(row.attempts[1].hostRef.channel, 'llm-stream');
    assert.deepEqual(bridge.getTrace().map((r) => r.event), ['host.ack', 'host.request.observed']);
    assert.deepEqual(bridge.getTrace().map((r) => r.outcome), ['delivered', 'adopted']);
    assert.equal(bridge.getTrace()[0].evidenceStrength, HOST_BRIDGE_ACK_EVIDENCE_STRENGTH);
    // No durable/fsync claim is attached to a live-preferred read-back.
    assert.equal(bridge.getTrace()[0].durable, undefined); off();
  }
  // Missing official confirmation: request is visible but persistence is not proven -> only unknown.
  {
    const fx = await seed(t); const host = makeHost(); host.flushReturn = false; const message = cardMessage(fx);
    const marker = makeMarker(); const bridge = bridgeFor(t, fx, host, { isAgentLoopRequest: marker.isAgentLoopRequest }); const off = bridge.attach(host);
    const request = marker.mark(Object.freeze({ sessionId: SESSION, messages: Object.freeze([message]) }));
    bridge.onLlmStream(request, () => 'downstream'); await bridge.whenIdle();
    const row = rowOf(fx); assert.equal(row.state, 'unknown'); assert.equal(row.deliveredAt, null); assert.equal(row.adoptedAt, null);
    assert.deepEqual(attemptTypes(row), ['operator.reserve', 'host.uncertain']);
    assert.equal(row.attempts[1].reason, 'HOST_PERSISTENCE_UNCONFIRMED');
    assert.deepEqual(bridge.getTrace().map((r) => r.outcome), ['unknown']); off();
  }
});

test('M2-HOST-06 epoch comes only from newest compact-checkpoint in durable raw log; restart stable and services fail closed', async (t) => {
  const fx = await seed(t); const host = makeHost();
  const id1 = '11111111-1111-4111-8111-111111111111'; const id2 = '22222222-2222-4222-8222-222222222222';
  host.events = [
    { type: 'turn/start', seq: 1, data: { turn: 1 } },
    { type: 'request/header', seq: 2, data: { reason: 'resume', startsSeries: true } },
    { type: 'session/end-seed', seq: 3, data: {} },
    { type: 'user/message', seq: 4, data: { id: 'real-user', role: 'user', content: [{ type: 'text', text: '继续' }], source: { kind: 'human-input' } } },
    { type: 'compaction/start', seq: 5, data: { compactionId: id1 } },
    { type: 'compaction/summary', seq: 6, data: { compactionId: id1, summary: [] } },
    { type: 'compaction/end', seq: 7, data: { compactionId: id1, error: 'failed summary' } },
    { type: 'user/message', seq: 8, data: { id: 'checkpoint-1', role: 'user', content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'compact-checkpoint', compactionId: id1 } } },
    { type: 'compaction/start', seq: 9, data: { compactionId: id2 } },
    { type: 'user/message', seq: 20, data: { id: 'checkpoint-2', role: 'user', content: [{ type: 'text', text: 'checkpoint' }], source: { kind: 'compact-checkpoint', compactionId: id2 } } },
    { type: 'session/end-seed', seq: 21, data: {} },
    { type: 'request/header', seq: 22, data: { reason: 'resume' } },
    { type: 'turn/start', seq: 23, data: { turn: 9 } },
  ];
  const bridge = bridgeFor(t, fx, host);
  assert.equal(typeof bridge.epochProvider, 'function');
  const first = await bridge.epochProvider({ sessionId: SESSION });
  assert.equal(first.contextEpoch, HOST_BRIDGE_COMPACTION_EPOCH_PREFIX + id2);
  assert.equal(first.epochReason, 'compaction-checkpoint'); assert.deepEqual(first.checkpoint, { type: 'compact-checkpoint', compactionId: id2, eventSeq: 20 });
  await bridge.close();
  // A brand new bridge/process reconstructs the same value from the persistent raw log; no in-memory counter.
  const restarted = bridgeFor(t, fx, host);
  const again = await restarted.epochProvider({ sessionId: SESSION }); assert.deepEqual(again, first);
  assert.equal((await restarted.epochProvider(SESSION)).contextEpoch, first.contextEpoch);
  // No checkpoint (ordinary resume/turn-only log) is the stable initial epoch, not a new arbitrary one.
  host.events = [host.events[0], host.events[1], host.events[2], host.events[3], host.events[10], host.events[11], host.events[12]];
  const initial = await restarted.epochProvider({ sessionId: SESSION });
  assert.equal(initial.contextEpoch, HOST_BRIDGE_INITIAL_EPOCH); assert.equal(initial.epochReason, 'initial-no-checkpoint'); assert.equal(initial.checkpoint, null);
  host.events = []; assert.equal((await restarted.epochProvider({ sessionId: SESSION })).contextEpoch, HOST_BRIDGE_INITIAL_EPOCH);
  // Malformed successful-looking marker is fail-closed, never silently mapped to an old/initial epoch.
  host.events = [{ type: 'user/message', seq: 8, data: { source: { kind: 'compact-checkpoint' } } }];
  await assert.rejects(restarted.epochProvider({ sessionId: SESSION }), (e) => e instanceof HostBridgeError && e.code === 'HOST_BRIDGE_EPOCH_INVALID');
  // Missing read service / throwing read also fail closed.
  const savedQuery = host.sessionQuery; host.sessionQuery = undefined;
  await assert.rejects(restarted.epochProvider({ sessionId: SESSION }), (e) => e instanceof HostBridgeError && e.code === 'HOST_BRIDGE_EPOCH_UNAVAILABLE');
  host.sessionQuery = savedQuery; host.readThrow = new Error('not readable');
  await assert.rejects(restarted.epochProvider({ sessionId: SESSION }), (e) => e instanceof HostBridgeError && e.code === 'HOST_BRIDGE_EPOCH_UNAVAILABLE');
  host.readThrow = null;
  await assert.rejects(restarted.epochProvider({}), (e) => e instanceof HostBridgeError && e.code === 'HOST_BRIDGE_EPOCH_INVALID');
});

test('M2-HOST-07 attach/register disposers and close drain accepted work while owning only its reader and listeners', async (t) => {
  const fx = await seed(t); const host = makeHost();
  const message = cardMessage(fx); const event = eventFor(message, 12); host.events = [event];
  let signalFlush; const flushStarted = new Promise((resolve) => { signalFlush = resolve; }); let releaseFlush; const gate = new Promise((resolve) => { releaseFlush = resolve; });
  const originalFlush = host.sessions.flush;
  host.sessions.flush = async (session) => { signalFlush(); await gate; return originalFlush(session); };
  const bridge = bridgeFor(t, fx, host);
  const off = bridge.register(host); assert.equal(typeof off, 'function'); assert.equal(typeof off.off, 'function'); assert.equal(typeof off.close, 'function');
  assert.equal(host.listenerCount('session/event'), 1); assert.equal(host.listenerCount('llm/stream'), 1);
  off(); assert.equal(host.listenerCount('session/event'), 0); assert.equal(host.listenerCount('llm/stream'), 0); off();
  emitSession(host, event); await Promise.resolve(); assert.equal(host.calls.flush, 0, 'detached listener is gone');
  // Reattach through alias and close while the ack is flushing: close waits for accepted work before returning.
  host.emit('llm/stream', Object.freeze({ sessionId: SESSION, messages: [] }), () => 'downstream');
  assert.equal(host.listenerCount('session/event'), 0);
  const off2 = bridge.attach(host); assert.equal(host.listenerCount('session/event'), 1);
  emitSession(host, event); await flushStarted;
  let closed = false; const closing = bridge.close().then(() => { closed = true; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(closed, false, 'close waits for accepted in-flight tasks');
  assert.equal(host.listenerCount('session/event'), 0); assert.equal(host.listenerCount('llm/stream'), 0);
  releaseFlush(); await closing;
  assert.equal(closed, true); assert.equal(bridge.closed, true); assert.equal(rowOf(fx).state, 'delivered');
  assert.equal(bridge.getTrace().at(-1).outcome, 'delivered');
  await bridge.close(); await bridge.close();
  assert.throws(() => bridge.attach(host), (e) => e instanceof HostBridgeError && e.code === 'HOST_BRIDGE_CLOSED');
  await assert.rejects(bridge.epochProvider({ sessionId: SESSION }), (e) => e instanceof HostBridgeError && e.code === 'HOST_BRIDGE_CLOSED');
  // The actor and caller-owned ctx survive bridge teardown.
  const stats = await fx.actor.stats(); assert.equal(stats.schemaVersion, 2); assert.equal(typeof host.emit, 'function'); assert.doesNotThrow(() => off2());
});

test('M2-HOST-08 real Cordis guards require ctx.get; ack and epoch never touch undeclared service properties', async (t) => {
  const fx = await seed(t); const backing = makeHost();
  const guarded = new EventEmitter(); guarded.calls = backing.calls;
  guarded.get = (name) => name === 'sessionQuery' ? backing.sessionQuery : name === 'sessions' ? backing.sessions : undefined;
  for (const name of ['sessions', 'sessionQuery']) Object.defineProperty(guarded, name, { get() { throw new Error('cannot get property "' + name + '" without inject'); } });
  const message = cardMessage(fx); backing.events = [eventFor(message, 9)];
  const bridge = bridgeFor(t, fx, guarded); const off = bridge.attach(guarded);
  t.after(() => off());
  guarded.emit('session/event', { id: SESSION }, backing.events[0]);
  await bridge.whenIdle();
  assert.equal(backing.calls.flush, 1); assert.equal(backing.calls.readSession, 1);
  assert.equal(rowOf(fx).state, 'delivered');
  assert.equal((await bridge.epochProvider({ sessionId: SESSION })).contextEpoch, HOST_BRIDGE_INITIAL_EPOCH);
});
