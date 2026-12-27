// plan: M2a automatic production Event Journal - durable canonical events, per-event batches,
// leases, exponential retry backoff and per-session cursors. It only owns its SQLite tables and
// never writes GAM or candidate governance state (M2b graph-organize handles that).
import { createHash, randomUUID } from 'node:crypto';

export class AutoProductionError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'AutoProductionError';
    this.code = code;
    if (details !== undefined) this.details = details;
    if (details && details.permanent === true) this.permanent = true;
  }
}

export const AUTO_PRODUCTION_SWITCH_ID = 'auto.production';
export const AUTO_PRODUCTION_SWITCHES = Object.freeze([
  Object.freeze({
    id: AUTO_PRODUCTION_SWITCH_ID,
    title: '自动生产',
    owner: 'auto-production',
    group: '知识处理/自动生产',
    default: true,
    effect: Object.freeze({ frontend: 'controls.auto.production', backend: 'auto-production.enabled' }),
  }),
]);
// K11: L0 capture-scope switches. Each category is independent and registered in the feature
// switch hub so the console lists it. Tool calls, slash commands, tool results and task-state
// events are default-off; visible assistant output (text blocks only, never hidden reasoning)
// is default-on. These flags are a separate registry on purpose: AUTO_PRODUCTION_SWITCHES above
// keeps its historical single-entry shape for existing callers and tests.
export const CAPTURE_SWITCH_IDS = Object.freeze({
  toolCall: 'capture.tool-call',
  command: 'capture.command',
  toolResult: 'capture.tool-result',
  assistant: 'capture.assistant',
  taskState: 'capture.task-state',
});
export const AUTO_PRODUCTION_CAPTURE_SWITCHES = Object.freeze([
  Object.freeze({ id: CAPTURE_SWITCH_IDS.toolCall, title: '采集：工具调用', owner: 'auto-production', group: '采集/工具采集/调用', default: false, effect: Object.freeze({ frontend: 'controls.capture.tool-call', backend: 'l0-capture.tool-call' }) }),
  Object.freeze({ id: CAPTURE_SWITCH_IDS.command, title: '采集：斜杠命令', owner: 'auto-production', group: '采集/斜杠命令', default: false, effect: Object.freeze({ frontend: 'controls.capture.command', backend: 'l0-capture.command' }) }),
  Object.freeze({ id: CAPTURE_SWITCH_IDS.toolResult, title: '采集：工具结果', owner: 'auto-production', group: '采集/工具采集/结果', default: false, effect: Object.freeze({ frontend: 'controls.capture.tool-result', backend: 'l0-capture.tool-result' }) }),
  Object.freeze({ id: CAPTURE_SWITCH_IDS.assistant, title: '采集：助手可见输出', owner: 'auto-production', group: '采集/助手输出', default: true, effect: Object.freeze({ frontend: 'controls.capture.assistant', backend: 'l0-capture.assistant' }) }),
  Object.freeze({ id: CAPTURE_SWITCH_IDS.taskState, title: '采集：任务状态', owner: 'auto-production', group: '采集/任务状态', default: false, effect: Object.freeze({ frontend: 'controls.capture.task-state', backend: 'l0-capture.task-state' }) }),
]);
export const AUTO_PRODUCTION_TRIGGERS = Object.freeze(['manual', 'silence', 'session-end', 'scheduled', 'timer', 'startup']);
export const AUTO_PRODUCTION_DEFAULTS = Object.freeze({
  leaseMs: 30000,
  backoffBaseMs: 500,
  backoffMaxMs: 30000,
  maxAttempts: 3,
  defaultLimit: 20,
  maxLimit: 100,
});
export const EVENT_STATES = Object.freeze(['pending', 'leased', 'done', 'retry_wait', 'dead_letter']);
// The six required canonical fields plus the three optional context fields. `occurredAt` is the
// canonical time field; `time`/`timestamp` are accepted input aliases.
export const CANONICAL_EVENT_REQUIRED_FIELDS = Object.freeze(['eventId', 'occurredAt', 'kind', 'actorRole', 'payloadRef', 'sourceKind']);
export const CANONICAL_EVENT_CONTEXT_FIELDS = Object.freeze(['projectId', 'taskId', 'turnId']);
export const CANONICAL_EVENT_FIELDS = Object.freeze([...CANONICAL_EVENT_REQUIRED_FIELDS, ...CANONICAL_EVENT_CONTEXT_FIELDS]);
// The plan enumerates these candidate fields (the task summary says "nine"; the enumerated list has ten).
export const CANDIDATE_ITEM_FIELDS = Object.freeze([
  'candidateId', 'kind', 'data', 'operation', 'canonicalKey', 'sourceRefs',
  'independenceKey', 'observedOutcome', 'extractor', 'policyVersion',
]);
export const DEFAULT_POLICY_VERSION = 'auto-production-v0';

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
export function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}
export function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
export function canonicalJson(value, seen = new WeakSet()) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite numbers are not canonical JSON');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError('cyclic value is not canonical JSON');
    seen.add(value);
    try { return '[' + value.map((item) => canonicalJson(item, seen)).join(',') + ']'; }
    finally { seen.delete(value); }
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) throw new TypeError('cyclic value is not canonical JSON');
    seen.add(value);
    try {
      return '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonicalJson(value[key], seen)).join(',') + '}';
    } finally { seen.delete(value); }
  }
  throw new TypeError('unsupported JSON value');
}
export function batchIdFor(eventId) {
  return 'batch:' + eventId;
}
function rowToEvent(row) {
  const event = {
    eventId: row.event_id,
    sessionId: row.session_id,
    seq: row.seq,
    occurredAt: row.occurred_at,
    kind: row.kind,
    actorRole: row.actor_role,
    payloadRef: row.payload_ref,
    projectId: row.project_id ?? null,
    taskId: row.task_id ?? null,
    turnId: row.turn_id ?? null,
    sourceKind: row.source_kind,
  };
  // M2c-2a inline text is optional; older rows keep the exact pre-M2c-2a shape and hash.
  if (typeof row.event_text === 'string' && row.event_text.length > 0) event.text = row.event_text;
  return Object.freeze(event);
}
function rowToBatch(row) {
  return Object.freeze({
    batchId: row.batch_id,
    eventId: row.event_id,
    sessionId: row.session_id,
    seq: row.seq,
    status: row.status,
    hot: row.hot === 1,
    attempts: row.attempts,
    availableAt: new Date(row.available_at).toISOString(),
    leaseOwner: row.lease_owner ?? null,
    leaseExpiresAt: row.lease_expires_at === null || row.lease_expires_at === undefined ? null : new Date(row.lease_expires_at).toISOString(),
    errorCode: row.error_code ?? null,
    errorMessage: row.error_message ?? null,
    lastErrorAt: row.last_error_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
  });
}
function nowIso(ms) { return new Date(ms).toISOString(); }

const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS engram_auto_events (
    event_id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    occurred_at TEXT NOT NULL,
    kind TEXT NOT NULL,
    actor_role TEXT NOT NULL,
    payload_ref TEXT NOT NULL,
    event_text TEXT,
    project_id TEXT,
    task_id TEXT,
    turn_id TEXT,
    source_kind TEXT NOT NULL,
    event_hash TEXT NOT NULL,
    ingested_at TEXT NOT NULL,
    UNIQUE (session_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS engram_auto_batches (
    batch_id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL UNIQUE,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL CHECK (seq >= 1),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','leased','done','retry_wait','dead_letter')),
    hot INTEGER NOT NULL DEFAULT 0 CHECK (hot IN (0,1)),
    attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    available_at INTEGER NOT NULL,
    lease_owner TEXT,
    lease_expires_at INTEGER,
    error_code TEXT,
    error_message TEXT,
    last_error_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    completed_at TEXT,
    UNIQUE (session_id, seq)
  )`,
  `CREATE TABLE IF NOT EXISTS engram_auto_hot_marks (
    session_id TEXT PRIMARY KEY,
    through_seq INTEGER NOT NULL CHECK (through_seq >= 1),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS engram_auto_cursors (
    session_id TEXT PRIMARY KEY,
    last_seq INTEGER NOT NULL DEFAULT 0 CHECK (last_seq >= 0),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS engram_auto_candidates (
    candidate_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    event_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    data_json TEXT NOT NULL,
    operation TEXT NOT NULL,
    canonical_key TEXT NOT NULL,
    source_refs_json TEXT NOT NULL,
    independence_key TEXT NOT NULL,
    observed_outcome TEXT,
    extractor TEXT NOT NULL,
    policy_version TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS engram_auto_batches_status_idx ON engram_auto_batches (status, hot, available_at)',
  'CREATE INDEX IF NOT EXISTS engram_auto_candidates_event_idx ON engram_auto_candidates (event_id, seq)',
].join(';\n');

export class EventJournal {
  #store; #ready = false;

  constructor({ store }) {
    if (!store || typeof store.exec !== 'function' || typeof store.run !== 'function' || typeof store.get !== 'function'
      || typeof store.all !== 'function' || typeof store.transaction !== 'function') {
      throw new AutoProductionError('AUTO_INVALID', 'EventJournal needs sqliteStore');
    }
    this.#store = store;
  }

  ensureSchema() {
    if (this.#ready) return;
    this.#store.exec(SCHEMA_SQL);
    // Existing M2a databases predate event_text. Add the nullable column in place; old rows
    // stay without inline text and keep their original event_hash.
    const columns = this.#store.all('PRAGMA table_info(engram_auto_events)');
    if (!columns.some((column) => column.name === 'event_text')) {
      this.#store.exec('ALTER TABLE engram_auto_events ADD COLUMN event_text TEXT');
    }
    this.#ready = true;
  }

  get isReady() { return this.#ready; }

  observeEvent(event, nowMs) {
    const hash = sha256(canonicalJson(event));
    const timestamp = nowIso(nowMs);
    return this.#store.transaction(() => {
      const existing = this.#store.get('SELECT * FROM engram_auto_events WHERE event_id = ?', event.eventId);
      if (existing) {
        if (existing.event_hash !== hash) {
          throw new AutoProductionError('AUTO_EVENT_CONFLICT', 'eventId already exists with different canonical content: ' + event.eventId);
        }
        const batch = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', batchIdFor(event.eventId));
        return { duplicate: true, event: rowToEvent(existing), batch: rowToBatch(batch) };
      }
      const latest = this.#store.get('SELECT MAX(seq) AS max_seq FROM engram_auto_events WHERE session_id = ?', event.sessionId);
      if (latest && latest.max_seq !== null && event.seq <= latest.max_seq) {
        throw new AutoProductionError('AUTO_EVENT_OUT_OF_ORDER', 'event seq must be greater than the highest observed seq for this session');
      }
      this.#store.run(
        'INSERT INTO engram_auto_events(event_id,session_id,seq,occurred_at,kind,actor_role,payload_ref,event_text,project_id,task_id,turn_id,source_kind,event_hash,ingested_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        event.eventId, event.sessionId, event.seq, event.occurredAt, event.kind, event.actorRole, event.payloadRef,
        event.text ?? null, event.projectId, event.taskId, event.turnId, event.sourceKind, hash, timestamp,
      );
      const mark = this.#store.get('SELECT through_seq FROM engram_auto_hot_marks WHERE session_id = ?', event.sessionId);
      const hot = mark !== undefined && event.seq <= mark.through_seq ? 1 : 0;
      const batchId = batchIdFor(event.eventId);
      this.#store.run(
        'INSERT INTO engram_auto_batches(batch_id,event_id,session_id,seq,status,hot,attempts,available_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        batchId, event.eventId, event.sessionId, event.seq, 'pending', hot, 0, nowMs, timestamp, timestamp,
      );
      this.#store.run('INSERT INTO engram_auto_cursors(session_id,last_seq,updated_at) VALUES (?,?,?) ON CONFLICT(session_id) DO NOTHING', event.sessionId, 0, timestamp);
      const batch = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', batchId);
      return { duplicate: false, event, batch: rowToBatch(batch) };
    });
  }

  enqueueHot(sessionId, throughSeq, nowMs) {
    const timestamp = nowIso(nowMs);
    return this.#store.transaction(() => {
      const existing = this.#store.get('SELECT through_seq FROM engram_auto_hot_marks WHERE session_id = ?', sessionId);
      const mark = existing === undefined ? throughSeq : Math.max(existing.through_seq, throughSeq);
      this.#store.run(
        'INSERT INTO engram_auto_hot_marks(session_id,through_seq,updated_at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET through_seq = excluded.through_seq, updated_at = excluded.updated_at',
        sessionId, mark, timestamp,
      );
      const changed = this.#store.run(
        "UPDATE engram_auto_batches SET hot = 1, updated_at = ? WHERE session_id = ? AND seq <= ? AND hot = 0 AND status NOT IN ('done','dead_letter')",
        timestamp, sessionId, throughSeq,
      );
      const hotPending = this.#store.get(
        "SELECT COUNT(*) AS n FROM engram_auto_batches WHERE session_id = ? AND hot = 1 AND status IN ('pending','retry_wait','leased')",
        sessionId,
      ).n;
      return { queued: changed.changes, hotPending, throughSeq: mark };
    });
  }

  #recomputeCursor(sessionId, nowMs) {
    const timestamp = nowIso(nowMs);
    const unsettled = this.#store.get(
      "SELECT MIN(seq) AS min_seq FROM engram_auto_batches WHERE session_id = ? AND status NOT IN ('done','dead_letter')",
      sessionId,
    );
    const terminal = unsettled && unsettled.min_seq !== null
      ? this.#store.get(
        "SELECT MAX(seq) AS max_seq FROM engram_auto_batches WHERE session_id = ? AND status IN ('done','dead_letter') AND seq < ?",
        sessionId, unsettled.min_seq,
      )
      : this.#store.get(
        "SELECT MAX(seq) AS max_seq FROM engram_auto_batches WHERE session_id = ? AND status IN ('done','dead_letter')",
        sessionId,
      );
    const computed = terminal && terminal.max_seq !== null ? terminal.max_seq : 0;
    const previous = this.#store.get('SELECT last_seq FROM engram_auto_cursors WHERE session_id = ?', sessionId);
    const lastSeq = Math.max(previous === undefined ? 0 : previous.last_seq, computed);
    this.#store.run(
      'INSERT INTO engram_auto_cursors(session_id,last_seq,updated_at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET last_seq = excluded.last_seq, updated_at = excluded.updated_at',
      sessionId, lastSeq, timestamp,
    );
    return lastSeq;
  }

  claimNext(mode, { sessionId = null, nowMs, leaseMs }) {
    const timestamp = nowIso(nowMs);
    return this.#store.transaction(() => {
      // Expired leases are reclaimed before every claim; unexpired leases are honored.
      this.#store.run(
        "UPDATE engram_auto_batches SET status = 'pending', lease_owner = NULL, lease_expires_at = NULL, updated_at = ? WHERE status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?",
        timestamp, nowMs,
      );
      const hotClause = mode === 'hot' ? 'hot = 1' : 'hot = 0';
      const sessionClause = sessionId === null ? '' : ' AND session_id = ?';
      const params = [nowMs];
      if (sessionId !== null) params.push(sessionId);
      const candidate = this.#store.get(
        "SELECT * FROM engram_auto_batches WHERE status IN ('pending','retry_wait') AND available_at <= ? AND " + hotClause + sessionClause + ' ORDER BY seq ASC, created_at ASC, batch_id ASC LIMIT 1',
        ...params,
      );
      if (candidate === undefined) return null;
      const owner = 'worker-' + randomUUID();
      const claimed = this.#store.run(
        "UPDATE engram_auto_batches SET status = 'leased', lease_owner = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ? WHERE batch_id = ? AND status IN ('pending','retry_wait') AND available_at <= ?",
        owner, nowMs + leaseMs, timestamp, candidate.batch_id, nowMs,
      );
      if (claimed.changes !== 1) return null;
      const row = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', candidate.batch_id);
      const eventRow = this.#store.get('SELECT * FROM engram_auto_events WHERE event_id = ?', candidate.event_id);
      return { batch: rowToBatch(row), event: rowToEvent(eventRow) };
    });
  }

  completeBatch({ batch, candidates, nowMs }) {
    const timestamp = nowIso(nowMs);
    return this.#store.transaction(() => {
      const row = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', batch.batchId);
      if (!row || row.status !== 'leased' || row.lease_owner !== batch.leaseOwner) {
        throw new AutoProductionError('AUTO_LEASE_LOST', 'batch lease is no longer owned by this worker', { permanent: false, details: { batchId: batch.batchId } });
      }
      const candidateIds = [];
      for (let index = 0; index < candidates.length; index += 1) {
        const item = candidates[index];
        const duplicate = this.#store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', item.candidateId);
        if (duplicate) throw new AutoProductionError('AUTO_CANDIDATE_DUPLICATE', 'candidateId collision at candidate index ' + index, { permanent: true });
        this.#store.run(
          'INSERT INTO engram_auto_candidates(candidate_id,batch_id,event_id,session_id,seq,kind,data_json,operation,canonical_key,source_refs_json,independence_key,observed_outcome,extractor,policy_version,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
          item.candidateId, batch.batchId, batch.eventId, batch.sessionId, batch.seq, item.kind, item.dataJson, item.operation,
          item.canonicalKey, JSON.stringify(item.sourceRefs), item.independenceKey, item.observedOutcome, item.extractor, item.policyVersion, timestamp,
        );
        candidateIds.push(item.candidateId);
      }
      const result = this.#store.run(
        "UPDATE engram_auto_batches SET status = 'done', lease_owner = NULL, lease_expires_at = NULL, error_code = NULL, error_message = NULL, last_error_at = NULL, completed_at = ?, updated_at = ? WHERE batch_id = ? AND status = 'leased' AND lease_owner = ?",
        timestamp, timestamp, batch.batchId, batch.leaseOwner,
      );
      if (result.changes !== 1) throw new AutoProductionError('AUTO_LEASE_LOST', 'batch lease is no longer owned by this worker', { permanent: false });
      const cursor = this.#recomputeCursor(batch.sessionId, nowMs);
      const updated = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', batch.batchId);
      return { batch: rowToBatch(updated), cursor, candidateIds };
    });
  }

  failBatch({ batch, code, message, permanent, nowMs, backoffBaseMs, backoffMaxMs, maxAttempts }) {
    const timestamp = nowIso(nowMs);
    return this.#store.transaction(() => {
      const row = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', batch.batchId);
      if (!row || row.status !== 'leased' || row.lease_owner !== batch.leaseOwner) {
        throw new AutoProductionError('AUTO_LEASE_LOST', 'batch lease is no longer owned by this worker', { permanent: false, details: { batchId: batch.batchId } });
      }
      const attempts = row.attempts;
      const dead = permanent === true || attempts >= maxAttempts;
      let status;
      let availableAt = row.available_at;
      let delay = 0;
      if (dead) {
        status = 'dead_letter';
      } else {
        status = 'retry_wait';
        delay = Math.max(1, Math.min(backoffMaxMs, backoffBaseMs * (2 ** Math.min(attempts - 1, 30))));
        availableAt = nowMs + delay;
      }
      const result = this.#store.run(
        'UPDATE engram_auto_batches SET status = ?, available_at = ?, lease_owner = NULL, lease_expires_at = NULL, error_code = ?, error_message = ?, last_error_at = ?, completed_at = ?, updated_at = ? WHERE batch_id = ? AND status = ? AND lease_owner = ?',
        status, availableAt, code, message, timestamp, dead ? timestamp : null, timestamp, batch.batchId, 'leased', batch.leaseOwner,
      );
      if (result.changes !== 1) throw new AutoProductionError('AUTO_LEASE_LOST', 'batch lease is no longer owned by this worker', { permanent: false });
      const cursor = this.#recomputeCursor(batch.sessionId, nowMs);
      const updated = this.#store.get('SELECT * FROM engram_auto_batches WHERE batch_id = ?', batch.batchId);
      return { batch: rowToBatch(updated), cursor, attempts, delay, dead };
    });
  }

  cursorRow(sessionId) {
    const row = this.#store.get('SELECT session_id, last_seq, updated_at FROM engram_auto_cursors WHERE session_id = ?', sessionId);
    return row === undefined ? null : { sessionId: row.session_id, throughSeq: row.last_seq, updatedAt: row.updated_at };
  }

  statusSnapshot() {
    const counts = { pending: 0, leased: 0, done: 0, retry_wait: 0, dead_letter: 0 };
    const hot = { total: 0, pending: 0, leased: 0, done: 0, retry_wait: 0, dead_letter: 0 };
    const rows = this.#store.all('SELECT status, hot, COUNT(*) AS n FROM engram_auto_batches GROUP BY status, hot');
    for (const row of rows) {
      if (!Object.hasOwn(counts, row.status)) continue;
      counts[row.status] += row.n;
      if (row.hot === 1) { hot.total += row.n; hot[row.status] += row.n; }
    }
    const events = this.#store.get('SELECT COUNT(*) AS n FROM engram_auto_events').n;
    const candidates = this.#store.get('SELECT COUNT(*) AS n FROM engram_auto_candidates').n;
    const cursorRows = this.#store.all('SELECT session_id, last_seq, updated_at FROM engram_auto_cursors ORDER BY session_id');
    const lastErrorRow = this.#store.get(
      "SELECT batch_id, event_id, error_code, error_message, last_error_at, status FROM engram_auto_batches WHERE error_code IS NOT NULL ORDER BY last_error_at DESC, batch_id DESC LIMIT 1",
    );
    const lastError = lastErrorRow === undefined ? null : {
      batchId: lastErrorRow.batch_id, eventId: lastErrorRow.event_id, code: lastErrorRow.error_code,
      message: lastErrorRow.error_message, at: lastErrorRow.last_error_at, status: lastErrorRow.status,
    };
    return {
      events, candidates,
      batches: {
        total: rows.reduce((sum, row) => sum + row.n, 0),
        pending: counts.pending, leased: counts.leased, done: counts.done, retryWait: counts.retry_wait, deadLetter: counts.dead_letter,
      },
      hot,
      cursors: cursorRows.map((row) => ({ sessionId: row.session_id, throughSeq: row.last_seq, updatedAt: row.updated_at })),
      lastError,
    };
  }
}

// Kept for tests/tools that want to inspect the persisted state shape without depending on SQL.
export { rowToEvent as eventFromRow, rowToBatch as batchFromRow };
