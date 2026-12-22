// plan: K3 governance records. Append-only source/evidence/review/feedback plus run lifecycle rows;
// domain packs and sleep-runtime consume these later. No domain thresholds live here.
import { randomUUID } from 'node:crypto';
import { validateBlobRef } from 'engram-contracts';

export class GovernanceError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'GovernanceError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const GOVERNANCE_MIGRATION = Object.freeze({
  version: 4,
  name: 'governance-v0',
  sql: [
    'CREATE TABLE IF NOT EXISTS governance_sources (',
    '  id TEXT PRIMARY KEY,',
    '  kind TEXT NOT NULL,',
    '  uri TEXT,',
    '  title TEXT,',
    '  content_ref_json TEXT,',
    '  occurred_at TEXT,',
    '  created_at TEXT NOT NULL,',
    '  metadata_json TEXT',
    ');',
    'CREATE TABLE IF NOT EXISTS governance_evidence (',
    '  id TEXT PRIMARY KEY,',
    '  node_id TEXT NOT NULL REFERENCES gam_nodes(id),',
    '  source_id TEXT NOT NULL REFERENCES governance_sources(id),',
    '  stance TEXT NOT NULL CHECK (stance IN (\'supports\', \'contradicts\', \'context\')),',
    '  independence_key TEXT NOT NULL,',
    '  excerpt TEXT,',
    '  actor TEXT,',
    '  created_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS governance_evidence_node ON governance_evidence(node_id);',
    'CREATE INDEX IF NOT EXISTS governance_evidence_source ON governance_evidence(source_id);',
    'CREATE TABLE IF NOT EXISTS governance_reviews (',
    '  id TEXT PRIMARY KEY,',
    '  node_id TEXT NOT NULL REFERENCES gam_nodes(id),',
    '  decision TEXT NOT NULL CHECK (decision IN (\'approve\', \'reject\', \'defer\')),',
    '  reviewer TEXT NOT NULL,',
    '  note TEXT,',
    '  created_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS governance_reviews_node ON governance_reviews(node_id);',
    'CREATE TABLE IF NOT EXISTS governance_feedback (',
    '  id TEXT PRIMARY KEY,',
    '  node_id TEXT NOT NULL REFERENCES gam_nodes(id),',
    '  outcome TEXT NOT NULL CHECK (outcome IN (\'helped\', \'hurt\', \'neutral\')),',
    '  actor TEXT,',
    '  note TEXT,',
    '  created_at TEXT NOT NULL',
    ');',
    'CREATE INDEX IF NOT EXISTS governance_feedback_node ON governance_feedback(node_id);',
    'CREATE TABLE IF NOT EXISTS governance_runs (',
    '  id TEXT PRIMARY KEY,',
    '  kind TEXT NOT NULL,',
    '  status TEXT NOT NULL CHECK (status IN (\'running\', \'succeeded\', \'failed\', \'cancelled\')),',
    '  cursor_before TEXT,',
    '  cursor_after TEXT,',
    '  started_at TEXT NOT NULL,',
    '  ended_at TEXT,',
    '  stats_json TEXT,',
    '  error TEXT',
    ');',
    'CREATE INDEX IF NOT EXISTS governance_runs_status ON governance_runs(status, started_at);',
  ].join('\n'),
});

const STANCES = new Set(['supports', 'contradicts', 'context']);
const DECISIONS = new Set(['approve', 'reject', 'defer']);
const OUTCOMES = new Set(['helped', 'hurt', 'neutral']);
const RUN_STATUSES = new Set(['running', 'succeeded', 'failed', 'cancelled']);
const FINAL_RUN_STATUSES = new Set(['succeeded', 'failed', 'cancelled']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function text(value) { return typeof value === 'string' && value.trim().length > 0; }

function optionalString(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new GovernanceError('GOVERNANCE_INVALID', `${field} must be a string or null`);
  return value;
}

function optionalId(value, field = 'id') {
  if (value === undefined) return randomUUID();
  if (!text(value)) throw new GovernanceError('GOVERNANCE_INVALID', `${field} must be a non-empty string`);
  return value;
}

function jsonText(value, field) {
  if (value === undefined) return null;
  let textValue;
  try { textValue = JSON.stringify(value); } catch (error) {
    throw new GovernanceError('GOVERNANCE_INVALID', `${field} must be JSON-serializable: ${error.message}`);
  }
  if (textValue === undefined) throw new GovernanceError('GOVERNANCE_INVALID', `${field} must be JSON-serializable`);
  return textValue;
}

function parseMaybeJson(value) { return value === null || value === undefined ? null : JSON.parse(value); }

function toSource(row) {
  return {
    id: row.id, kind: row.kind, uri: row.uri, title: row.title,
    contentRef: parseMaybeJson(row.content_ref_json), occurredAt: row.occurred_at,
    createdAt: row.created_at, metadata: parseMaybeJson(row.metadata_json),
  };
}
function toEvidence(row) {
  return {
    id: row.id, nodeId: row.node_id, sourceId: row.source_id, stance: row.stance,
    independenceKey: row.independence_key, excerpt: row.excerpt, actor: row.actor, createdAt: row.created_at,
  };
}
function toReview(row) {
  return { id: row.id, nodeId: row.node_id, decision: row.decision, reviewer: row.reviewer, note: row.note, createdAt: row.created_at };
}
function toFeedback(row) {
  return { id: row.id, nodeId: row.node_id, outcome: row.outcome, actor: row.actor, note: row.note, createdAt: row.created_at };
}
function toRun(row) {
  return {
    id: row.id, kind: row.kind, status: row.status,
    cursorBefore: parseMaybeJson(row.cursor_before), cursorAfter: parseMaybeJson(row.cursor_after),
    startedAt: row.started_at, endedAt: row.ended_at, stats: parseMaybeJson(row.stats_json), error: row.error,
  };
}

export class GovernanceStore {
  #store;

  constructor(store) {
    if (!store || typeof store.transaction !== 'function' || typeof store.all !== 'function'
      || typeof store.get !== 'function' || typeof store.run !== 'function') {
      throw new GovernanceError('GOVERNANCE_INVALID', 'GovernanceStore needs a sqliteStore-compatible object');
    }
    this.#store = store;
  }

  #requireNode(nodeId) {
    if (!text(nodeId)) throw new GovernanceError('GOVERNANCE_INVALID', 'nodeId must be a non-empty string');
    if (!this.#store.get('SELECT id FROM gam_nodes WHERE id = ?', nodeId)) {
      throw new GovernanceError('GOVERNANCE_NOT_FOUND', `node not found: ${nodeId}`, { nodeId });
    }
  }

  #requireSource(sourceId) {
    if (!text(sourceId)) throw new GovernanceError('GOVERNANCE_INVALID', 'sourceId must be a non-empty string');
    if (!this.getSource(sourceId)) throw new GovernanceError('GOVERNANCE_NOT_FOUND', `source not found: ${sourceId}`, { sourceId });
  }

  addSource(input) {
    if (!isPlainObject(input)) throw new GovernanceError('GOVERNANCE_INVALID', 'addSource input must be an object');
    const kind = input.kind;
    if (!text(kind)) throw new GovernanceError('GOVERNANCE_INVALID', 'kind must be a non-empty string');
    const id = optionalId(input.id);
    let contentRefJson = null;
    const rawRef = input.contentRef;
    if (rawRef !== undefined && rawRef !== null) {
      if (typeof rawRef !== 'object' || Array.isArray(rawRef)) throw new GovernanceError('GOVERNANCE_INVALID', 'contentRef must be a BlobRef object');
      if (Object.keys(rawRef).some((key) => !['algorithm', 'digest', 'size'].includes(key))) {
        throw new GovernanceError('GOVERNANCE_INVALID', 'contentRef contains unexpected fields');
      }
      // Read each field exactly once before validation and persist that same snapshot:
      // a stateful getter or a toJSON hook must not make validated and stored values diverge.
      const ref = { algorithm: rawRef.algorithm, digest: rawRef.digest, size: rawRef.size };
      const issues = validateBlobRef(ref);
      if (issues.length > 0) throw new GovernanceError('GOVERNANCE_INVALID', 'contentRef is not a valid BlobRef', { issues });
      contentRefJson = JSON.stringify(ref);
    }
    const now = new Date().toISOString();
    const uri = optionalString(input.uri, 'uri');
    const title = optionalString(input.title, 'title');
    const occurredAt = optionalString(input.occurredAt, 'occurredAt');
    const metadataJson = jsonText(input.metadata, 'metadata');
    return this.#store.transaction(() => {
      if (this.getSource(id)) throw new GovernanceError('GOVERNANCE_DUPLICATE', `source already exists: ${id}`, { sourceId: id });
      this.#store.run(
        'INSERT INTO governance_sources (id, kind, uri, title, content_ref_json, occurred_at, created_at, metadata_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, kind, uri, title, contentRefJson, occurredAt, now, metadataJson,
      );
      return this.getSource(id);
    });
  }

  getSource(id) {
    if (!text(id)) throw new GovernanceError('GOVERNANCE_INVALID', 'source id must be a non-empty string');
    const row = this.#store.get('SELECT * FROM governance_sources WHERE id = ?', id);
    return row === undefined ? undefined : toSource(row);
  }

  listSources(options = {}) {
    if (!isPlainObject(options)) throw new GovernanceError('GOVERNANCE_INVALID', 'listSources options must be an object');
    const { kind } = options;
    if (kind !== undefined && !text(kind)) throw new GovernanceError('GOVERNANCE_INVALID', 'kind filter must be a non-empty string');
    const rows = kind === undefined
      ? this.#store.all('SELECT * FROM governance_sources ORDER BY created_at, id')
      : this.#store.all('SELECT * FROM governance_sources WHERE kind = ? ORDER BY created_at, id', kind);
    return rows.map(toSource);
  }

  addEvidence(input) {
    if (!isPlainObject(input)) throw new GovernanceError('GOVERNANCE_INVALID', 'addEvidence input must be an object');
    const nodeId = input.nodeId;
    const sourceId = input.sourceId;
    const rawStance = input.stance;
    const stance = rawStance === undefined ? 'supports' : rawStance;
    if (!STANCES.has(stance)) throw new GovernanceError('GOVERNANCE_INVALID', 'stance must be supports, contradicts or context');
    const rawIndependenceKey = input.independenceKey;
    if (rawIndependenceKey !== undefined && !text(rawIndependenceKey)) throw new GovernanceError('GOVERNANCE_INVALID', 'independenceKey must be a non-empty string');
    const independenceKey = rawIndependenceKey ?? sourceId;
    const id = optionalId(input.id);
    const excerpt = optionalString(input.excerpt, 'excerpt');
    const actor = optionalString(input.actor, 'actor');
    return this.#store.transaction(() => {
      this.#requireNode(nodeId);
      this.#requireSource(sourceId);
      if (this.#store.get('SELECT id FROM governance_evidence WHERE id = ?', id)) {
        throw new GovernanceError('GOVERNANCE_DUPLICATE', `evidence already exists: ${id}`, { evidenceId: id });
      }
      const now = new Date().toISOString();
      this.#store.run(
        'INSERT INTO governance_evidence (id, node_id, source_id, stance, independence_key, excerpt, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        id, nodeId, sourceId, stance, independenceKey, excerpt, actor, now,
      );
      return this.listEvidence({ nodeId }).find((item) => item.id === id);
    });
  }

  listEvidence(options = {}) {
    if (!isPlainObject(options)) throw new GovernanceError('GOVERNANCE_INVALID', 'listEvidence options must be an object');
    const { nodeId, sourceId, stance } = options;
    const where = [];
    const params = [];
    for (const [field, value] of [['node_id', nodeId], ['source_id', sourceId], ['stance', stance]]) {
      if (value === undefined) continue;
      if (!text(value)) throw new GovernanceError('GOVERNANCE_INVALID', 'evidence filters must be non-empty strings');
      if (field === 'stance' && !STANCES.has(value)) throw new GovernanceError('GOVERNANCE_INVALID', 'invalid stance filter');
      where.push(`${field} = ?`); params.push(value);
    }
    const rows = this.#store.all(`SELECT * FROM governance_evidence${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`, ...params);
    return rows.map(toEvidence);
  }

  recordReview(input) {
    if (!isPlainObject(input)) throw new GovernanceError('GOVERNANCE_INVALID', 'recordReview input must be an object');
    const decision = input.decision;
    if (!DECISIONS.has(decision)) throw new GovernanceError('GOVERNANCE_INVALID', 'decision must be approve, reject or defer');
    const reviewer = input.reviewer;
    if (!text(reviewer)) throw new GovernanceError('GOVERNANCE_INVALID', 'reviewer must be a non-empty string');
    const nodeId = input.nodeId;
    const id = optionalId(input.id);
    const note = optionalString(input.note, 'note');
    return this.#store.transaction(() => {
      this.#requireNode(nodeId);
      if (this.#store.get('SELECT id FROM governance_reviews WHERE id = ?', id)) {
        throw new GovernanceError('GOVERNANCE_DUPLICATE', `review already exists: ${id}`, { reviewId: id });
      }
      this.#store.run('INSERT INTO governance_reviews (id, node_id, decision, reviewer, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, nodeId, decision, reviewer, note, new Date().toISOString());
      return this.listReviews({ nodeId }).find((item) => item.id === id);
    });
  }

  listReviews(options = {}) {
    if (!isPlainObject(options)) throw new GovernanceError('GOVERNANCE_INVALID', 'listReviews options must be an object');
    const where = []; const params = [];
    for (const [field, value] of [['node_id', options.nodeId], ['decision', options.decision]]) {
      if (value === undefined) continue;
      if (field === 'decision' ? !DECISIONS.has(value) : !text(value)) throw new GovernanceError('GOVERNANCE_INVALID', `invalid ${field} filter`);
      where.push(`${field} = ?`); params.push(value);
    }
    return this.#store.all(`SELECT * FROM governance_reviews${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`, ...params).map(toReview);
  }

  recordFeedback(input) {
    if (!isPlainObject(input)) throw new GovernanceError('GOVERNANCE_INVALID', 'recordFeedback input must be an object');
    const outcome = input.outcome;
    if (!OUTCOMES.has(outcome)) throw new GovernanceError('GOVERNANCE_INVALID', 'outcome must be helped, hurt or neutral');
    const nodeId = input.nodeId;
    const id = optionalId(input.id);
    const actor = optionalString(input.actor, 'actor');
    const note = optionalString(input.note, 'note');
    return this.#store.transaction(() => {
      this.#requireNode(nodeId);
      if (this.#store.get('SELECT id FROM governance_feedback WHERE id = ?', id)) {
        throw new GovernanceError('GOVERNANCE_DUPLICATE', `feedback already exists: ${id}`, { feedbackId: id });
      }
      this.#store.run('INSERT INTO governance_feedback (id, node_id, outcome, actor, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, nodeId, outcome, actor, note, new Date().toISOString());
      return this.listFeedback({ nodeId }).find((item) => item.id === id);
    });
  }

  listFeedback(options = {}) {
    if (!isPlainObject(options)) throw new GovernanceError('GOVERNANCE_INVALID', 'listFeedback options must be an object');
    const where = []; const params = [];
    for (const [field, value] of [['node_id', options.nodeId], ['outcome', options.outcome]]) {
      if (value === undefined) continue;
      if (field === 'outcome' ? !OUTCOMES.has(value) : !text(value)) throw new GovernanceError('GOVERNANCE_INVALID', `invalid ${field} filter`);
      where.push(`${field} = ?`); params.push(value);
    }
    return this.#store.all(`SELECT * FROM governance_feedback${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`, ...params).map(toFeedback);
  }

  startRun(input) {
    if (!isPlainObject(input)) throw new GovernanceError('GOVERNANCE_INVALID', 'startRun input must be an object');
    const kind = input.kind;
    if (!text(kind)) throw new GovernanceError('GOVERNANCE_INVALID', 'kind must be a non-empty string');
    const id = optionalId(input.id);
    const cursorBeforeJson = jsonText(input.cursorBefore, 'cursorBefore');
    return this.#store.transaction(() => {
      if (this.#store.get('SELECT id FROM governance_runs WHERE id = ?', id)) {
        throw new GovernanceError('GOVERNANCE_DUPLICATE', `run already exists: ${id}`, { runId: id });
      }
      this.#store.run("INSERT INTO governance_runs (id, kind, status, cursor_before, cursor_after, started_at, ended_at, stats_json, error) VALUES (?, ?, 'running', ?, NULL, ?, NULL, NULL, NULL)",
        id, kind, cursorBeforeJson, new Date().toISOString());
      return this.getRun(id);
    });
  }

  finishRun(input) {
    if (!isPlainObject(input)) throw new GovernanceError('GOVERNANCE_INVALID', 'finishRun input must be an object');
    const id = input.id;
    if (!text(id)) throw new GovernanceError('GOVERNANCE_INVALID', 'run id must be a non-empty string');
    const status = input.status;
    if (!FINAL_RUN_STATUSES.has(status)) throw new GovernanceError('GOVERNANCE_INVALID', 'finish status must be succeeded, failed or cancelled');
    const rawError = input.error;
    let error = null;
    if (rawError !== undefined && rawError !== null) {
      if (rawError instanceof Error) error = rawError.message;
      else if (typeof rawError === 'string') error = rawError;
      else throw new GovernanceError('GOVERNANCE_INVALID', 'error must be a string, Error or null');
    }
    const cursorAfterJson = jsonText(input.cursorAfter, 'cursorAfter');
    const statsJson = jsonText(input.stats, 'stats');
    return this.#store.transaction(() => {
      const current = this.getRun(id);
      if (!current) throw new GovernanceError('GOVERNANCE_NOT_FOUND', `run not found: ${id}`, { runId: id });
      if (current.status !== 'running') throw new GovernanceError('GOVERNANCE_CONFLICT', `run is already ${current.status}: ${id}`, { runId: id });
      const result = this.#store.run(
        "UPDATE governance_runs SET status = ?, cursor_after = ?, ended_at = ?, stats_json = ?, error = ? WHERE id = ? AND status = 'running'",
        status, cursorAfterJson, new Date().toISOString(), statsJson, error, id,
      );
      if (result.changes !== 1) throw new GovernanceError('GOVERNANCE_CONFLICT', `run changed concurrently: ${id}`);
      return this.getRun(id);
    });
  }

  getRun(id) {
    if (!text(id)) throw new GovernanceError('GOVERNANCE_INVALID', 'run id must be a non-empty string');
    const row = this.#store.get('SELECT * FROM governance_runs WHERE id = ?', id);
    return row === undefined ? undefined : toRun(row);
  }

  listRuns(options = {}) {
    if (!isPlainObject(options)) throw new GovernanceError('GOVERNANCE_INVALID', 'listRuns options must be an object');
    const { status } = options;
    if (status !== undefined && !RUN_STATUSES.has(status)) throw new GovernanceError('GOVERNANCE_INVALID', 'invalid run status filter');
    const rows = status === undefined
      ? this.#store.all('SELECT * FROM governance_runs ORDER BY started_at, id')
      : this.#store.all('SELECT * FROM governance_runs WHERE status = ? ORDER BY started_at, id', status);
    return rows.map(toRun);
  }
}