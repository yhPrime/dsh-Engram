// plan: SQLite-backed GAM core: typed current nodes, append-only revisions, edges and an outbox.
// Low-level mutation methods are trusted internals; callers use write-gate.
import { randomUUID } from 'node:crypto';

export class GamGraphError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'GamGraphError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const GAM_CORE_MIGRATION = Object.freeze({
  version: 1,
  name: 'gam-core-v0',
  sql: [
    'CREATE TABLE IF NOT EXISTS gam_nodes (',
    '  id TEXT PRIMARY KEY,',
    '  type_id TEXT NOT NULL,',
    '  schema_version INTEGER NOT NULL,',
    '  revision INTEGER NOT NULL CHECK (revision >= 1),',
    '  state TEXT NOT NULL,',
    '  created_at TEXT NOT NULL,',
    '  updated_at TEXT NOT NULL',
    ');',
    'CREATE TABLE IF NOT EXISTS gam_node_revisions (',
    '  node_id TEXT NOT NULL REFERENCES gam_nodes(id),',
    '  revision INTEGER NOT NULL CHECK (revision >= 1),',
    '  type_id TEXT NOT NULL,',
    '  schema_version INTEGER NOT NULL,',
    '  state TEXT NOT NULL,',
    '  data_json TEXT NOT NULL,',
    '  actor TEXT,',
    '  reason TEXT,',
    '  created_at TEXT NOT NULL,',
    '  PRIMARY KEY (node_id, revision)',
    ');',
    'CREATE TABLE IF NOT EXISTS gam_edges (',
    '  id TEXT PRIMARY KEY,',
    '  from_id TEXT NOT NULL REFERENCES gam_nodes(id),',
    '  relation TEXT NOT NULL,',
    '  to_id TEXT NOT NULL REFERENCES gam_nodes(id),',
    '  created_at TEXT NOT NULL,',
    '  actor TEXT,',
    '  UNIQUE (from_id, relation, to_id)',
    ');',
    'CREATE TABLE IF NOT EXISTS gam_outbox (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT,',
    '  event_type TEXT NOT NULL,',
    '  subject_id TEXT NOT NULL,',
    '  revision INTEGER,',
    '  payload_json TEXT NOT NULL,',
    '  created_at TEXT NOT NULL,',
    '  processed_at TEXT',
    ');',
    'CREATE INDEX IF NOT EXISTS gam_nodes_type_state ON gam_nodes(type_id, state);',
    'CREATE INDEX IF NOT EXISTS gam_edges_from ON gam_edges(from_id);',
    'CREATE INDEX IF NOT EXISTS gam_edges_to ON gam_edges(to_id);',
    'CREATE INDEX IF NOT EXISTS gam_outbox_pending ON gam_outbox(processed_at, id);',
  ].join('\n'),
});

const NODE_SELECT = [
  'SELECT n.id, n.type_id, n.schema_version, n.revision, n.state, n.created_at, n.updated_at,',
  '       r.data_json, r.actor, r.reason',
  'FROM gam_nodes n',
  'JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision',
].join(' ');

const EDGE_SELECT = 'SELECT id, from_id, relation, to_id, created_at, actor FROM gam_edges';

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function text(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function optionalText(value, field) {
  if (value !== undefined && value !== null && typeof value !== 'string') {
    throw new GamGraphError('GAM_INVALID_ARGUMENT', `${field} must be a string or null`);
  }
  return value ?? null;
}

function jsonOf(data) {
  let value;
  try { value = JSON.stringify(data); } catch (error) {
    throw new GamGraphError('GAM_DATA_INVALID', `data is not JSON-serializable: ${error.message}`);
  }
  if (typeof value !== 'string') throw new GamGraphError('GAM_DATA_INVALID', 'data must be JSON-serializable');
  return value;
}

function toNode(row) {
  return {
    id: row.id,
    typeId: row.type_id,
    schemaVersion: row.schema_version,
    revision: row.revision,
    state: row.state,
    data: JSON.parse(row.data_json),
    actor: row.actor,
    reason: row.reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toRevision(row) {
  return {
    nodeId: row.node_id,
    revision: row.revision,
    typeId: row.type_id,
    schemaVersion: row.schema_version,
    state: row.state,
    data: JSON.parse(row.data_json),
    actor: row.actor,
    reason: row.reason,
    createdAt: row.created_at,
  };
}

function toEdge(row) {
  return {
    id: row.id,
    fromId: row.from_id,
    relation: row.relation,
    toId: row.to_id,
    actor: row.actor,
    createdAt: row.created_at,
  };
}

function toOutbox(row) {
  return {
    id: row.id,
    eventType: row.event_type,
    subjectId: row.subject_id,
    revision: row.revision,
    payload: JSON.parse(row.payload_json),
    createdAt: row.created_at,
    processedAt: row.processed_at,
  };
}

export class GamGraph {
  #store;

  constructor(store) {
    if (!store || typeof store.transaction !== 'function' || typeof store.all !== 'function') {
      throw new GamGraphError('GAM_INVALID_STORE', 'GamGraph needs a sqliteStore-compatible object');
    }
    this.#store = store;
  }

  ensureSchema() {
    return this.#store.migrate([GAM_CORE_MIGRATION]);
  }

  getNode(id) {
    if (!text(id)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'node id must be a non-empty string');
    const row = this.#store.get(`${NODE_SELECT} WHERE n.id = ?`, id);
    return row === undefined ? undefined : toNode(row);
  }

  listNodes(options = {}) {
    if (!isPlainObject(options)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'listNodes options must be an object');
    const { typeId, state, limit, offset = 0 } = options;
    if (typeId !== undefined && !text(typeId)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'typeId filter must be a non-empty string');
    if (state !== undefined && !text(state)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'state filter must be a non-empty string');
    if (!Number.isSafeInteger(offset) || offset < 0) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'offset must be a non-negative integer');
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'limit must be a positive integer');
    const where = [];
    const params = [];
    if (typeId !== undefined) { where.push('n.type_id = ?'); params.push(typeId); }
    if (state !== undefined) { where.push('n.state = ?'); params.push(state); }
    let rows = this.#store.all(`${NODE_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY n.created_at, n.id`, ...params);
    if (limit !== undefined) rows = rows.slice(offset, offset + limit);
    else if (offset > 0) rows = rows.slice(offset);
    return rows.map(toNode);
  }

  listRevisions(nodeId) {
    if (!text(nodeId)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'node id must be a non-empty string');
    return this.#store.all(
      'SELECT node_id, revision, type_id, schema_version, state, data_json, actor, reason, created_at'
      + ' FROM gam_node_revisions WHERE node_id = ? ORDER BY revision', nodeId,
    ).map(toRevision);
  }

  listEdges(options = {}) {
    if (!isPlainObject(options)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'listEdges options must be an object');
    const { fromId, toId, relation } = options;
    for (const [field, value] of [['fromId', fromId], ['toId', toId], ['relation', relation]]) {
      if (value !== undefined && !text(value)) throw new GamGraphError('GAM_INVALID_ARGUMENT', `${field} filter must be a non-empty string`);
    }
    const where = [];
    const params = [];
    if (fromId !== undefined) { where.push('from_id = ?'); params.push(fromId); }
    if (toId !== undefined) { where.push('to_id = ?'); params.push(toId); }
    if (relation !== undefined) { where.push('relation = ?'); params.push(relation); }
    const rows = this.#store.all(`${EDGE_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, id`, ...params);
    return rows.map(toEdge);
  }

  listOutbox(options = {}) {
    if (!isPlainObject(options)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'listOutbox options must be an object');
    const { pendingOnly = false, afterId = 0, limit } = options;
    if (typeof pendingOnly !== 'boolean') throw new GamGraphError('GAM_INVALID_ARGUMENT', 'pendingOnly must be a boolean');
    if (!Number.isSafeInteger(afterId) || afterId < 0) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'afterId must be a non-negative integer');
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'limit must be a positive integer');
    const where = ['id > ?'];
    const params = [afterId];
    if (pendingOnly) where.push('processed_at IS NULL');
    let rows = this.#store.all(`SELECT id, event_type, subject_id, revision, payload_json, created_at, processed_at FROM gam_outbox WHERE ${where.join(' AND ')} ORDER BY id`, ...params);
    if (limit !== undefined) rows = rows.slice(0, limit);
    return rows.map(toOutbox);
  }

  #appendOutbox(eventType, subjectId, revision, payload, createdAt) {
    this.#store.run(
      'INSERT INTO gam_outbox (event_type, subject_id, revision, payload_json, created_at) VALUES (?, ?, ?, ?, ?)',
      eventType, subjectId, revision, JSON.stringify(payload), createdAt,
    );
  }

  createNode(input) {
    if (!isPlainObject(input)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'createNode input must be an object');
    const { typeId, schemaVersion, state, actor, reason } = input;
    if (!text(typeId)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'typeId must be a non-empty string');
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'schemaVersion must be a positive integer');
    if (!text(state)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'state must be a non-empty string');
    if (!('data' in input)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'data is required');
    if (input.id !== undefined && !text(input.id)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'id must be a non-empty string');
    const id = input.id ?? randomUUID();
    const now = new Date().toISOString();
    const dataJson = jsonOf(input.data);
    const actorValue = optionalText(actor, 'actor');
    const reasonValue = optionalText(reason, 'reason');
    return this.#store.transaction(() => {
      if (this.#store.get('SELECT id FROM gam_nodes WHERE id = ?', id)) {
        throw new GamGraphError('GAM_NODE_EXISTS', `node already exists: ${id}`, { nodeId: id });
      }
      this.#store.run(
        'INSERT INTO gam_nodes (id, type_id, schema_version, revision, state, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)',
        id, typeId, schemaVersion, state, now, now,
      );
      this.#store.run(
        'INSERT INTO gam_node_revisions (node_id, revision, type_id, schema_version, state, data_json, actor, reason, created_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)',
        id, typeId, schemaVersion, state, dataJson, actorValue, reasonValue, now,
      );
      this.#appendOutbox('node.created', id, 1, { typeId, schemaVersion, state }, now);
      return this.getNode(id);
    });
  }

  reviseNode(input) {
    if (!isPlainObject(input)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'reviseNode input must be an object');
    const { nodeId, expectedRevision, actor, reason } = input;
    if (!text(nodeId)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'nodeId must be a non-empty string');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'expectedRevision must be a positive integer');
    if (!('data' in input)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'data is required');
    const dataJson = jsonOf(input.data);
    const actorValue = optionalText(actor, 'actor');
    const reasonValue = optionalText(reason, 'reason');
    return this.#store.transaction(() => {
      const current = this.getNode(nodeId);
      if (!current) throw new GamGraphError('GAM_NODE_NOT_FOUND', `node not found: ${nodeId}`, { nodeId });
      if (current.revision !== expectedRevision) {
        throw new GamGraphError('GAM_REVISION_CONFLICT', `node ${nodeId} is at revision ${current.revision}, not ${expectedRevision}`, { nodeId, current: current.revision, expected: expectedRevision });
      }
      const nextRevision = current.revision + 1;
      const now = new Date().toISOString();
      this.#store.run('UPDATE gam_nodes SET revision = ?, updated_at = ? WHERE id = ? AND revision = ?', nextRevision, now, nodeId, current.revision);
      this.#store.run(
        'INSERT INTO gam_node_revisions (node_id, revision, type_id, schema_version, state, data_json, actor, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        nodeId, nextRevision, current.typeId, current.schemaVersion, current.state, dataJson, actorValue, reasonValue, now,
      );
      this.#appendOutbox('node.revised', nodeId, nextRevision, { typeId: current.typeId, schemaVersion: current.schemaVersion, state: current.state }, now);
      return this.getNode(nodeId);
    });
  }

  transitionNode(input) {
    if (!isPlainObject(input)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'transitionNode input must be an object');
    const { nodeId, expectedRevision, toState, actor, reason } = input;
    if (!text(nodeId)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'nodeId must be a non-empty string');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'expectedRevision must be a positive integer');
    if (!text(toState)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'toState must be a non-empty string');
    const actorValue = optionalText(actor, 'actor');
    const reasonValue = optionalText(reason, 'reason');
    return this.#store.transaction(() => {
      const current = this.getNode(nodeId);
      if (!current) throw new GamGraphError('GAM_NODE_NOT_FOUND', `node not found: ${nodeId}`, { nodeId });
      if (current.revision !== expectedRevision) {
        throw new GamGraphError('GAM_REVISION_CONFLICT', `node ${nodeId} is at revision ${current.revision}, not ${expectedRevision}`, { nodeId, current: current.revision, expected: expectedRevision });
      }
      const dataJson = JSON.stringify(current.data);
      const nextRevision = current.revision + 1;
      const now = new Date().toISOString();
      const fromState = current.state;
      this.#store.run('UPDATE gam_nodes SET state = ?, revision = ?, updated_at = ? WHERE id = ? AND revision = ?', toState, nextRevision, now, nodeId, current.revision);
      this.#store.run(
        'INSERT INTO gam_node_revisions (node_id, revision, type_id, schema_version, state, data_json, actor, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        nodeId, nextRevision, current.typeId, current.schemaVersion, toState, dataJson, actorValue, reasonValue, now,
      );
      this.#appendOutbox('node.transitioned', nodeId, nextRevision, { fromState, toState, typeId: current.typeId, schemaVersion: current.schemaVersion }, now);
      return this.getNode(nodeId);
    });
  }

  addEdge(input) {
    if (!isPlainObject(input)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'addEdge input must be an object');
    const { fromId, relation, toId, actor } = input;
    if (!text(fromId) || !text(relation) || !text(toId)) {
      throw new GamGraphError('GAM_INVALID_ARGUMENT', 'fromId, relation and toId must be non-empty strings');
    }
    if (input.id !== undefined && !text(input.id)) throw new GamGraphError('GAM_INVALID_ARGUMENT', 'id must be a non-empty string');
    const actorValue = optionalText(actor, 'actor');
    return this.#store.transaction(() => {
      if (!this.getNode(fromId)) throw new GamGraphError('GAM_NODE_NOT_FOUND', `node not found: ${fromId}`, { nodeId: fromId });
      if (!this.getNode(toId)) throw new GamGraphError('GAM_NODE_NOT_FOUND', `node not found: ${toId}`, { nodeId: toId });
      const existing = this.#store.get(`${EDGE_SELECT} WHERE from_id = ? AND relation = ? AND to_id = ?`, fromId, relation, toId);
      if (existing) return toEdge(existing);
      const id = input.id ?? randomUUID();
      if (this.#store.get('SELECT id FROM gam_edges WHERE id = ?', id)) {
        throw new GamGraphError('GAM_EDGE_EXISTS', `edge id already exists: ${id}`, { edgeId: id });
      }
      const now = new Date().toISOString();
      this.#store.run('INSERT INTO gam_edges (id, from_id, relation, to_id, created_at, actor) VALUES (?, ?, ?, ?, ?, ?)',
        id, fromId, relation, toId, now, actorValue);
      this.#appendOutbox('edge.created', id, null, { fromId, relation, toId }, now);
      return toEdge({ id, from_id: fromId, relation, to_id: toId, created_at: now, actor: actorValue });
    });
  }
}
