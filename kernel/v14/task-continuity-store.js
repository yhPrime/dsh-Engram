// v1.4 durable task continuity receipts over the existing single-writer work_events table.
// Trusted host services only. This module never accepts actor/authority/evidence claims from model text.
import { normalizeWorkspaceKey } from '../continuity/bind.js';
import { canonicalJson, sha256Hex } from '../event/event-log.js';
import {
  createTaskContinuityState,
  ingestVerifiedTurn as reduceContinuityTurn,
  parseTaskContinuityState,
  projectContinuation,
  serializeTaskContinuityState,
  TaskContinuityError,
  TASK_CONTINUITY_CODES,
  TASK_CONTINUITY_VERSION
} from './task-continuity.js';

export const TASK_CONTINUITY_STORE_VERSION = 'v14-task-continuity-store-v1';
export const TASK_CONTINUITY_EVENT_KIND = 'v14.task_continuity.turn.v1';
export const TASK_CONTINUITY_RECEIPT_VERSION = 'v14-task-continuity-receipt-v1';
export const TASK_CONTINUITY_OP_NAMES = Object.freeze(['v14.task_continuity.read', 'v14.task_continuity.commit']);
export const TASK_CONTINUITY_STORE_CODES = Object.freeze({
  BAD_REQUEST: 'TASK_CONTINUITY_STORE_BAD_REQUEST',
  NOT_READY: 'TASK_CONTINUITY_STORE_NOT_READY',
  CLOSED: 'TASK_CONTINUITY_STORE_CLOSED',
  CORRUPT: 'TASK_CONTINUITY_STORE_CORRUPT',
  OPERATION_FAILED: 'TASK_CONTINUITY_STORE_OPERATION_FAILED',
  RETRY_EXHAUSTED: 'TASK_CONTINUITY_STORE_RETRY_EXHAUSTED',
  CLOSE_FAILED: 'TASK_CONTINUITY_STORE_CLOSE_FAILED'
});
export class TaskContinuityStoreError extends Error {
  constructor(code, message) { super(message); this.name = 'TaskContinuityStoreError'; this.code = code; }
}
const SHA_RE = /^[0-9a-f]{64}$/;
const MAX_ID = 512;
const MAX_PATH = 4096;
const MAX_CAS_ATTEMPTS = 16;
const EVENT_SOURCE = 'trusted-host';
const EVENT_AUTHORITY = 'trusted-host';
const EVENT_ACTOR = 'v14-task-continuity';
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const bad = (message) => new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.BAD_REQUEST, message);
const corrupt = (message = 'stored task continuity receipt/state is corrupt') => new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.CORRUPT, message);
function failInput(message) { throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, message); }
function idOk(value, name, max = MAX_ID) {
  if (typeof value !== 'string' || value.trim() === '' || value.trim().length > max || value.includes('\u0000') || /[\u0000-\u001f\u007f]/.test(value)) failInput(name + ' must be a bounded non-empty string');
  return value.trim();
}
function normalizeScope(input) {
  if (!plain(input)) failInput('scope must be an explicit structured object');
  const sessionId = idOk(input.sessionId, 'sessionId');
  const rawWorkspace = input.workspaceKey;
  if (typeof rawWorkspace !== 'string' || rawWorkspace.trim() === '' || rawWorkspace.trim().length > MAX_PATH) failInput('workspaceKey must be an explicit non-empty path/key');
  const workspaceKey = normalizeWorkspaceKey(rawWorkspace);
  if (!workspaceKey) failInput('workspaceKey is empty after normalization');
  const threadId = idOk(input.threadId, 'threadId');
  return { sessionId, workspaceKey, threadId };
}
function keysOnly(o, allowed, where) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw bad(where + ' has an unsupported field');
}
function sameScope(a, b) { return a.sessionId === b.sessionId && a.workspaceKey === b.workspaceKey && a.threadId === b.threadId; }
function identityHash(scope, turnId) { return sha256Hex(canonicalJson([TASK_CONTINUITY_RECEIPT_VERSION, scope.sessionId, scope.workspaceKey, scope.threadId, turnId])); }
function eventIdFor(scope, turnId) { return 'evt_tc_' + identityHash(scope, turnId); }
function idempotencyKeyFor(scope, turnId) { return 'v14.tc:' + identityHash(scope, turnId); }
function turnAtIso(value) {
  const ms = value instanceof Date ? value.getTime() : typeof value === 'number' ? value : new Date(value).getTime();
  if (!Number.isFinite(ms)) failInput('turn.at must be an explicit valid timestamp');
  return new Date(ms).toISOString();
}
// Fingerprint for a no-op receipt (the reducer intentionally does not persist a normalized no-op record).
// Only semantic inputs are included; assistant fields are never included. Same-turn replays must match it.
function ignoredTurnFingerprint(turn, scope, turnId) {
  const user = plain(turn.user) ? { ...(own(turn.user, 'text') ? { text: turn.user.text } : {}), ...(own(turn.user, 'directive') && turn.user.directive !== undefined ? { directive: turn.user.directive } : {}) } : null;
  const evidence = Array.isArray(turn.evidence) ? turn.evidence.map((e) => ({ ...e })) : [];
  return sha256Hex(canonicalJson({ turnId, ...scope, at: turnAtIso(turn.at), user, evidence }));
}
function parseReceiptJson(text) {
  let receipt;
  try { receipt = JSON.parse(text); } catch { throw corrupt(); }
  if (!plain(receipt) || receipt.receiptVersion !== TASK_CONTINUITY_RECEIPT_VERSION || receipt.reducerVersion !== TASK_CONTINUITY_VERSION) throw corrupt();
  let scope; try { scope = normalizeScope(receipt.scope); } catch { throw corrupt(); }
  if (!sameScope(scope, receipt.scope)) throw corrupt();
  if (typeof receipt.turnId !== 'string' || receipt.turnId.trim() !== receipt.turnId || receipt.turnId === '' || receipt.turnId.length > MAX_ID) throw corrupt();
  if (typeof receipt.turnFingerprint !== 'string' || !SHA_RE.test(receipt.turnFingerprint)) throw corrupt();
  if (receipt.status !== 'applied' && receipt.status !== 'ignored') throw corrupt();
  if (receipt.status === 'applied') {
    if (typeof receipt.stateJson !== 'string' || receipt.stateJson === '' || !own(receipt, 'taskId') || (receipt.taskId !== null && typeof receipt.taskId !== 'string')) throw corrupt();
  } else if (typeof receipt.reason !== 'string' || receipt.reason === '' || own(receipt, 'stateJson')) throw corrupt();
  return receipt;
}
function readScopeRows(db, scope) {
  const rows = db.prepare('SELECT log_seq, event_id, payload_json FROM work_events WHERE kind=? AND thread_id IS NULL AND workspace_key=? ORDER BY log_seq DESC').all(TASK_CONTINUITY_EVENT_KIND, scope.workspaceKey);
  const out = [];
  for (const row of rows) { const receipt = parseReceiptJson(row.payload_json); if (sameScope(receipt.scope, scope)) out.push({ row, receipt }); }
  return out;
}
export function applyTaskContinuityRead(db, payload) {
  if (!plain(payload)) throw bad('read payload must be an object');
  keysOnly(payload, ['scope', 'turnId'], 'read payload');
  const scope = normalizeScope(payload.scope);
  let turnId = null;
  if (payload.turnId !== undefined && payload.turnId !== null) turnId = idOk(payload.turnId, 'turnId');
  const rows = readScopeRows(db, scope);
  const latest = rows.length ? rows[0] : null;
  let stateJson = null;
  for (const item of rows) { if (item.receipt.status === 'applied') { stateJson = item.receipt.stateJson; break; } }
  let receipt = null;
  if (turnId !== null) {
    const row = db.prepare('SELECT log_seq, event_id, payload_json, occurred_at FROM work_events WHERE kind=? AND idempotency_key=?').get(TASK_CONTINUITY_EVENT_KIND, idempotencyKeyFor(scope, turnId));
    if (row) {
      const stored = parseReceiptJson(row.payload_json);
      if (!sameScope(stored.scope, scope) || stored.turnId !== turnId) throw corrupt();
      receipt = { turnId: stored.turnId, turnFingerprint: stored.turnFingerprint, status: stored.status, reason: stored.status === 'ignored' ? stored.reason : null, taskId: stored.status === 'applied' ? stored.taskId : null, logSeq: row.log_seq, eventId: row.event_id, occurredAt: row.occurred_at };
    }
  }
  return { scope, latestLogSeq: latest ? latest.row.log_seq : 0, latestEventId: latest ? latest.row.event_id : null, stateJson, receipt };
}
export function applyTaskContinuityCommit(db, payload, ctx = {}) {
  if (!plain(payload)) throw bad('commit payload must be an object');
  keysOnly(payload, ['scope', 'expectedLogSeq', 'expectedEventId', 'turnId', 'turnFingerprint', 'status', 'reason', 'taskId', 'stateJson', 'at'], 'commit payload');
  const scope = normalizeScope(payload.scope);
  if (!sameScope(scope, payload.scope)) throw bad('commit scope must already be normalized');
  if (!Number.isSafeInteger(payload.expectedLogSeq) || payload.expectedLogSeq < 0) throw bad('expectedLogSeq must be a non-negative integer');
  if (payload.expectedEventId !== null && typeof payload.expectedEventId !== 'string') throw bad('expectedEventId must be null or a string');
  const turnId = idOk(payload.turnId, 'turnId');
  if (typeof payload.turnFingerprint !== 'string' || !SHA_RE.test(payload.turnFingerprint)) throw bad('turnFingerprint must be lowercase sha256');
  const at = turnAtIso(payload.at);
  const rows = readScopeRows(db, scope);
  const latest = rows.length ? rows[0] : null;
  const latestLogSeq = latest ? latest.row.log_seq : 0;
  const latestEventId = latest ? latest.row.event_id : null;
  if (latestLogSeq !== payload.expectedLogSeq || latestEventId !== payload.expectedEventId) return { committed: false, conflict: true };
  const eventId = eventIdFor(scope, turnId);
  const idem = idempotencyKeyFor(scope, turnId);
  const duplicate = db.prepare('SELECT log_seq, event_id FROM work_events WHERE event_id=? OR idempotency_key=?').get(eventId, idem);
  if (duplicate) return { committed: false, duplicate: true, logSeq: duplicate.log_seq, eventId: duplicate.event_id };
  let receipt;
  if (payload.status === 'applied') {
    if (typeof payload.stateJson !== 'string' || payload.stateJson === '' || !own(payload, 'taskId') || (payload.taskId !== null && typeof payload.taskId !== 'string')) throw bad('applied receipt requires stateJson and taskId');
    if (own(payload, 'reason')) throw bad('applied receipt must not carry an ignored reason');
    let state;
    try { state = parseTaskContinuityState(payload.stateJson); } catch (e) { if (e instanceof TaskContinuityError) throw corrupt('task continuity state failed validation before commit'); throw corrupt(); }
    if (state.turns.length === 0) throw corrupt('applied state has no accepted turns');
    for (const rec of state.turns) if (!sameScope(normalizeScope(rec), scope)) throw bad('stateJson contains another scope');
    const last = state.turns[state.turns.length - 1];
    if (last.turnId !== turnId) throw corrupt('applied state does not end in this turn');
    if (sha256Hex(canonicalJson(last)) !== payload.turnFingerprint) throw corrupt('turn fingerprint does not match normalized record');
    receipt = { receiptVersion: TASK_CONTINUITY_RECEIPT_VERSION, reducerVersion: TASK_CONTINUITY_VERSION, scope, turnId, turnFingerprint: payload.turnFingerprint, status: 'applied', taskId: payload.taskId, stateJson: payload.stateJson };
  } else if (payload.status === 'ignored') {
    if (typeof payload.reason !== 'string' || payload.reason === '' || payload.reason.length > 256 || own(payload, 'stateJson')) throw bad('ignored receipt requires a bounded reason and no state mutation');
    if (own(payload, 'taskId') && payload.taskId !== null) throw bad('ignored receipt cannot carry a taskId');
    receipt = { receiptVersion: TASK_CONTINUITY_RECEIPT_VERSION, reducerVersion: TASK_CONTINUITY_VERSION, scope, turnId, turnFingerprint: payload.turnFingerprint, status: 'ignored', reason: payload.reason };
  } else throw bad('receipt status must be applied or ignored');
  const payloadJson = canonicalJson(receipt);
  const payloadHash = sha256Hex(payloadJson);
  const requestHash = sha256Hex(canonicalJson({ domain: 'engram.v14.task-continuity.append', kind: TASK_CONTINUITY_EVENT_KIND, threadId: null, workspaceKey: scope.workspaceKey, payload: receipt }));
  const now = ctx.now instanceof Date ? ctx.now.toISOString() : new Date().toISOString();
  db.prepare('INSERT INTO work_events(event_id, thread_id, workspace_key, kind, source, authority, actor, source_log_seq, idempotency_key, request_hash, payload_json, payload_hash, occurred_at, recorded_at, tx_id, request_id) VALUES (?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, NULL, ?)').run(eventId, scope.workspaceKey, TASK_CONTINUITY_EVENT_KIND, EVENT_SOURCE, EVENT_AUTHORITY, EVENT_ACTOR, idem, requestHash, payloadJson, payloadHash, at, now, ctx.requestId ?? null);
  const inserted = db.prepare('SELECT log_seq FROM work_events WHERE event_id=?').get(eventId);
  if (!inserted || !Number.isSafeInteger(inserted.log_seq)) throw new Error('insert receipt was not observed');
  return { committed: true, conflict: false, duplicate: false, logSeq: inserted.log_seq, eventId };
}
const tx = (run) => ({ transaction: 'immediate', run });
// Exactly two additive operations are spread into M4_PERSISTENCE_OPS by m4-ops.js.
export const TASK_CONTINUITY_OPS = Object.freeze({
  'v14.task_continuity.read': tx((ctx) => applyTaskContinuityRead(ctx.db, ctx.payload)),
  'v14.task_continuity.commit': tx((ctx) => applyTaskContinuityCommit(ctx.db, ctx.payload, ctx))
});

function safeRemoteError(error) {
  if (error instanceof TaskContinuityStoreError) return error;
  if (error instanceof TaskContinuityError) return error;
  if (error && typeof error.code === 'string') {
    if (error.code === TASK_CONTINUITY_STORE_CODES.CORRUPT) return corrupt();
    if (error.code === TASK_CONTINUITY_CODES.CORRUPT_STATE) return new TaskContinuityError(TASK_CONTINUITY_CODES.CORRUPT_STATE, 'stored task continuity state is corrupt or cannot be replayed');
    if (error.code === TASK_CONTINUITY_STORE_CODES.BAD_REQUEST) return bad('task continuity storage rejected an invalid request');
  }
  return new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.OPERATION_FAILED, 'task continuity store operation failed; details are withheld');
}
function freezeSnapshot(scope, raw) {
  const state = raw.stateJson === null ? createTaskContinuityState() : parseTaskContinuityState(raw.stateJson);
  return Object.freeze({ scope: Object.freeze({ ...scope }), found: raw.latestLogSeq > 0, hasState: raw.stateJson !== null, logSeq: raw.latestLogSeq, eventId: raw.latestEventId, state });
}

/** Host-only handle. actor/runtime is a live capability from the trusted M4 runtime, never deserialized input. */
export function createTaskContinuityStore(options = {}) {
  if (!plain(options)) throw bad('store options must be a plain object');
  keysOnly(options, ['actor', 'runtime', 'dataDir', 'ownsActor'], 'store options');
  const actor = options.actor ?? options.runtime;
  if (!actor || typeof actor !== 'object' || typeof actor.request !== 'function' || typeof actor.close !== 'function' || !actor.m4 || !actor.m2) {
    throw new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.NOT_READY, 'a live trusted M4 runtime actor is required; serialized input or another runtime kind is not accepted');
  }
  if (options.ownsActor !== undefined && typeof options.ownsActor !== 'boolean') throw bad('ownsActor must be boolean');
  const ownsActor = options.ownsActor === true;
  let closed = false;
  let closePromise = null;
  function assertOpen() { if (closed) throw new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.CLOSED, 'task continuity store is closed'); }
  async function call(op, payload) {
    assertOpen();
    try { return await actor.request({ op, payload }); } catch (e) { throw safeRemoteError(e); }
  }
  async function ingestVerifiedTurn(turn, ingestOptions) {
    assertOpen();
    // First validate with the pure reducer on an empty state; discard that result, then read authoritative scope state.
    reduceContinuityTurn(null, turn, ingestOptions);
    const ttlOptions = { ttlMs: ingestOptions.ttlMs };
    const scope = { sessionId: idOk(turn.sessionId, 'sessionId'), workspaceKey: normalizeWorkspaceKey(turn.workspaceKey), threadId: idOk(turn.threadId, 'threadId') };
    const turnId = idOk(turn.turnId, 'turnId');
    const ignoredFp = ignoredTurnFingerprint(turn, scope, turnId);
    for (let attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt += 1) {
      assertOpen();
      const snap = await call('v14.task_continuity.read', { scope, turnId });
      if (!snap || typeof snap !== 'object' || snap.latestLogSeq === undefined) throw corrupt();
      if (snap.receipt) {
        const r = snap.receipt;
        if (r.status === 'ignored') {
          if (r.turnFingerprint !== ignoredFp) throw new TaskContinuityError(TASK_CONTINUITY_CODES.IDEMPOTENCY_CONFLICT, 'turnId was already recorded as an ignored turn in this scope with different content');
          return Object.freeze({ status: 'idempotent', idempotent: true, persisted: false, originalStatus: 'ignored', turnId, taskId: null, reason: r.reason, logSeq: r.logSeq, eventId: r.eventId });
        }
        if (r.status !== 'applied' || typeof snap.stateJson !== 'string') throw corrupt();
        const state = parseTaskContinuityState(snap.stateJson);
        const reduced = reduceContinuityTurn(state, turn, ttlOptions);
        if (reduced.status !== 'idempotent') throw corrupt();
        return Object.freeze({ status: 'idempotent', idempotent: true, persisted: false, originalStatus: 'applied', turnId: reduced.turnId, taskId: reduced.taskId ?? null, logSeq: r.logSeq, eventId: r.eventId });
      }
      const state = snap.stateJson === null ? createTaskContinuityState() : parseTaskContinuityState(snap.stateJson);
      const reduced = reduceContinuityTurn(state, turn, ttlOptions);
      if (reduced.status === 'idempotent') throw corrupt('state contains a turn without its durable receipt');
      let record;
      if (reduced.status === 'applied') {
        const next = reduced.state; const rec = next.turns[next.turns.length - 1];
        record = { scope, expectedLogSeq: snap.latestLogSeq, expectedEventId: snap.latestEventId, turnId, turnFingerprint: sha256Hex(canonicalJson(rec)), status: 'applied', taskId: reduced.taskId ?? null, stateJson: serializeTaskContinuityState(next), at: rec.at };
      } else if (reduced.status === 'ignored') {
        record = { scope, expectedLogSeq: snap.latestLogSeq, expectedEventId: snap.latestEventId, turnId, turnFingerprint: ignoredFp, status: 'ignored', reason: reduced.reason, at: turnAtIso(turn.at) };
      } else throw corrupt('unexpected reducer outcome');
      let outcome;
      try { outcome = await call('v14.task_continuity.commit', record); } catch (e) {
        // A late CAS/worker rejection is a real failure; never report it as a successful receipt.
        throw e;
      }
      if (!outcome || typeof outcome !== 'object') throw corrupt();
      if (outcome.committed === true) {
        return Object.freeze({ status: reduced.status, idempotent: false, persisted: true, turnId, taskId: reduced.taskId ?? null, ...(reduced.status === 'ignored' ? { reason: reduced.reason } : {}), logSeq: outcome.logSeq, eventId: outcome.eventId });
      }
      if (outcome.conflict !== true && outcome.duplicate !== true) throw corrupt();
      // Another writer committed/changed this scope or the same turn; reread and resolve/recompute.
    }
    throw new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.RETRY_EXHAUSTED, 'concurrent task continuity updates prevented commit; caller may retry explicitly');
  }
  async function recordDirective(input, options) {
    assertOpen();
    if (!plain(input)) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'recordDirective input must be an explicit structured object');
    for (const k of Object.keys(input)) if (!['sessionId', 'workspaceKey', 'threadId', 'turnId', 'at', 'directive'].includes(k)) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'recordDirective does not accept ' + k + '; only explicit structured directives from the trusted host');
    if (!own(input, 'directive') || input.directive === undefined || input.directive === null) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'recordDirective requires an explicit structured directive');
    const turn = { turnId: input.turnId, sessionId: input.sessionId, workspaceKey: input.workspaceKey, threadId: input.threadId, at: input.at, user: { directive: input.directive } };
    return ingestVerifiedTurn(turn, options);
  }
  async function getSnapshot(scopeInput) {
    assertOpen();
    if (!plain(scopeInput)) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'scope must be an explicit structured object');
    const scope = normalizeScope(scopeInput);
    let raw; try { raw = await call('v14.task_continuity.read', { scope }); } catch (e) { throw safeRemoteError(e); }
    return freezeSnapshot(scope, raw);
  }
  /** Read only the durable receipt identity/time for one scope and turn. This does not reinterpret or replay the turn. */
  async function getReceipt(scopeInput, turnIdInput) {
    assertOpen();
    if (!plain(scopeInput)) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'scope must be an explicit structured object');
    const scope = normalizeScope(scopeInput);
    const turnId = idOk(turnIdInput, 'turnId');
    let raw; try { raw = await call('v14.task_continuity.read', { scope, turnId }); } catch (e) { throw safeRemoteError(e); }
    if (!plain(raw)) throw corrupt();
    if (raw.receipt === null || raw.receipt === undefined) return Object.freeze({ found: false, scope: Object.freeze({ ...scope }), turnId, receipt: null });
    const r = raw.receipt;
    if ((r.status !== 'applied' && r.status !== 'ignored') || typeof r.turnId !== 'string' || r.turnId !== turnId || typeof r.occurredAt !== 'string' || !Number.isSafeInteger(r.logSeq) || typeof r.eventId !== 'string') throw corrupt('stored task continuity receipt is missing its durable identity or timestamp');
    let canonicalAt; try { canonicalAt = turnAtIso(r.occurredAt); } catch { throw corrupt('stored task continuity receipt has an invalid timestamp'); }
    if (canonicalAt !== r.occurredAt) throw corrupt('stored task continuity receipt timestamp is not canonical');
    const receipt = Object.freeze({ status: r.status, originalStatus: r.status, reason: r.status === 'ignored' ? r.reason : null, taskId: r.status === 'applied' ? r.taskId : null, occurredAt: r.occurredAt, logSeq: r.logSeq, eventId: r.eventId });
    return Object.freeze({ found: true, scope: Object.freeze({ ...scope }), turnId, receipt });
  }
  async function project(query) {
    assertOpen();
    if (!plain(query)) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'projection query must be explicit');
    for (const k of Object.keys(query)) if (!['sessionId', 'workspaceKey', 'threadId', 'now', 'ttlMs'].includes(k)) throw new TaskContinuityError(TASK_CONTINUITY_CODES.BAD_REQUEST, 'projection query has an unsupported field');
    const scope = normalizeScope(query);
    const snap = await getSnapshot(scope);
    // projectContinuation validates explicit now/ttlMs and returns a deep-frozen pure projection.
    return projectContinuation(snap.state, { ...scope, now: query.now, ttlMs: query.ttlMs });
  }
  function close() {
    if (closePromise) return closePromise;
    closed = true;
    closePromise = (async () => {
      if (!ownsActor) return;
      try { await actor.close(); } catch { throw new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.CLOSE_FAILED, 'task continuity store could not close its owned runtime'); }
    })();
    return closePromise;
  }
  return Object.freeze({ version: TASK_CONTINUITY_STORE_VERSION, ingestVerifiedTurn, recordDirective, getSnapshot, getReceipt, project, close });
}

/** Own a dedicated M4 runtime over an already explicitly-activated SQLite store. Never accepts legacy or untrusted actor data. */
export async function openTaskContinuityStore(options = {}) {
  if (!plain(options)) throw bad('store options must be a plain object');
  const { dataDir, actor = 'v14-task-continuity', actorId, ...runtimeOptions } = options;
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw bad('dataDir must be a non-empty path');
  let openM4Runtime;
  try { ({ openM4Runtime } = await import('../persistence/m4-runtime.js')); } catch { throw new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.NOT_READY, 'M4 runtime is unavailable'); }
  let runtime;
  try { runtime = await openM4Runtime({ ...runtimeOptions, dataDir, actor, actorId: actorId ?? ('v14-task-continuity:' + process.pid) }); }
  catch { throw new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.NOT_READY, 'task continuity runtime could not be opened; an explicitly activated SQLite store is required'); }
  try { return createTaskContinuityStore({ actor: runtime, ownsActor: true }); }
  catch (e) { try { await runtime.close(); } catch {} throw e instanceof TaskContinuityStoreError || e instanceof TaskContinuityError ? e : new TaskContinuityStoreError(TASK_CONTINUITY_STORE_CODES.NOT_READY, 'task continuity runtime could not be attached'); }
}

export default Object.freeze({ version: TASK_CONTINUITY_STORE_VERSION, createTaskContinuityStore, openTaskContinuityStore });
