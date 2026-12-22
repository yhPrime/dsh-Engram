// plan: rebuildable derived index - SQLite FTS5 for lexical candidates and model-namespaced
// vectors in SQLite; never writes GAM. CandidateRef is only {nodeId, score, reason}.
import fs from 'node:fs';
import path from 'node:path';
import { cosineSimilarity, lexicalTerms } from 'engram-embedding-local';

export class IndexEngineError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'IndexEngineError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const INDEX_SWITCHES = Object.freeze([
  Object.freeze({ id: 'retrieval.index', title: 'Derived retrieval index', owner: 'index-engine', default: true, effect: Object.freeze({ frontend: 'controls.retrieval.index', backend: 'index-engine.enabled' }) }),
]);

const DOC_FIELDS = new Set(['nodeId', 'typeId', 'schemaVersion', 'state', 'text', 'title', 'theme', 'tags', 'scope', 'environment', 'validFrom', 'validUntil', 'updatedAt']);
const FILTER_KEYS = ['typeIds', 'states', 'scope', 'environment', 'tags', 'updatedAfter', 'asOf'];
const INDEXABLE = new Set(['memory.fact', 'experience.lesson', 'skill.entry']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function isoText(value, label) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new IndexEngineError('INDEX_INVALID', label + ' must be an ISO date string');
  return new Date(value).toISOString();
}
function validateTextArray(value, label, allowEmpty = false) {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim().length === 0)) throw new IndexEngineError('INDEX_INVALID', label + ' must be an array of non-empty strings');
  if (!allowEmpty && value.length === 0) throw new IndexEngineError('INDEX_INVALID', label + ' must not be empty');
  return value;
}
function vectorToBlob(vector) {
  const f32 = Float32Array.from(vector);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
}
function blobToVector(blob) {
  const copy = Buffer.from(blob);
  const arrayBuffer = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
  return new Float32Array(arrayBuffer);
}
function candidate(nodeId, score, reason) { return Object.freeze({ nodeId, score, reason }); }
function candidateJson(candidates) { return candidates.map((item) => ({ nodeId: item.nodeId, score: item.score, reason: item.reason })); }

export class IndexEngine {
  #store; #graph; #embedding; #switches; #dataRoot;

  constructor({ store, graph, embedding, switches, contentFs }) {
    if (!store || typeof store.exec !== 'function' || typeof store.run !== 'function' || typeof store.all !== 'function') throw new IndexEngineError('INDEX_INVALID', 'IndexEngine needs sqliteStore');
    if (!graph || typeof graph.listNodes !== 'function' || typeof graph.listEdges !== 'function' || typeof graph.getNode !== 'function') throw new IndexEngineError('INDEX_INVALID', 'IndexEngine needs gamGraph');
    if (!embedding || typeof embedding.embed !== 'function' || typeof embedding.status !== 'function') throw new IndexEngineError('INDEX_INVALID', 'IndexEngine needs embeddingLocal');
    if (!switches || typeof switches.isEnabled !== 'function') throw new IndexEngineError('INDEX_INVALID', 'IndexEngine needs featureSwitches');
    if (!contentFs || typeof contentFs.dataRoot !== 'string') throw new IndexEngineError('INDEX_INVALID', 'IndexEngine needs contentFs.dataRoot');
    this.#store = store; this.#graph = graph; this.#embedding = embedding; this.#switches = switches; this.#dataRoot = contentFs.dataRoot;
    this.#ensureTables();
  }

  #ensureTables() {
    this.#store.exec('CREATE TABLE IF NOT EXISTS engram_index_docs (node_id TEXT PRIMARY KEY, type_id TEXT NOT NULL, schema_version INTEGER NOT NULL, state TEXT NOT NULL, title TEXT NOT NULL DEFAULT \'\', text TEXT NOT NULL, theme TEXT, tags_json TEXT NOT NULL DEFAULT \'[]\', scope TEXT, environment TEXT, valid_from TEXT, valid_until TEXT, updated_at TEXT, model_id TEXT, dimension INTEGER, vector BLOB, indexed_at TEXT NOT NULL)');
    this.#store.exec('CREATE VIRTUAL TABLE IF NOT EXISTS engram_index_fts USING fts5(node_id UNINDEXED, tokens)');
  }

  #requireEnabled() {
    if (!this.#switches.isEnabled('retrieval.index')) throw new IndexEngineError('INDEX_FEATURE_DISABLED', 'retrieval.index is disabled');
  }

  #filterSql(options) {
    const where = []; const params = [];
    if (options.typeIds !== undefined) { validateTextArray(options.typeIds, 'typeIds', true); if (options.typeIds.length === 0) where.push('0'); else { where.push('d.type_id IN (' + options.typeIds.map(() => '?').join(',') + ')'); params.push(...options.typeIds); } }
    if (options.states !== undefined) { validateTextArray(options.states, 'states', true); if (options.states.length === 0) where.push('0'); else { where.push('d.state IN (' + options.states.map(() => '?').join(',') + ')'); params.push(...options.states); } }
    if (options.scope !== undefined) { if (!text(options.scope)) throw new IndexEngineError('INDEX_INVALID', 'scope must be a non-empty string'); where.push('d.scope = ?'); params.push(options.scope); }
    if (options.environment !== undefined) { if (!text(options.environment)) throw new IndexEngineError('INDEX_INVALID', 'environment must be a non-empty string'); where.push('d.environment = ?'); params.push(options.environment); }
    if (options.tags !== undefined) { validateTextArray(options.tags, 'tags', true); for (const tag of options.tags) { where.push('EXISTS (SELECT 1 FROM json_each(d.tags_json) WHERE json_each.value = ?)'); params.push(tag); } }
    if (options.updatedAfter !== undefined) { where.push('d.updated_at >= ?'); params.push(isoText(options.updatedAfter, 'updatedAfter')); }
    if (options.asOf !== undefined) { const asOf = isoText(options.asOf, 'asOf'); where.push('(d.valid_from IS NULL OR d.valid_from <= ?) AND (d.valid_until IS NULL OR d.valid_until > ?)'); params.push(asOf, asOf); }
    return { sql: where.length ? ' AND ' + where.join(' AND ') : '', params };
  }

  #validateFilters(options) {
    if (!isPlainObject(options)) throw new IndexEngineError('INDEX_INVALID', 'options must be an object');
    for (const key of Object.keys(options)) if (!FILTER_KEYS.includes(key)) throw new IndexEngineError('INDEX_INVALID', 'unknown option: ' + key);
    this.#filterSql(options);
    return options;
  }

  #limitOf(options, fallback = 10) { return options.limit === undefined ? fallback : options.limit; }
  #checkLimit(limit) { if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new IndexEngineError('INDEX_INVALID', 'limit must be an integer 1..100'); return limit; }

  #embeddingVector(textValue, title = '', tags = []) {
    const status = this.#embedding.status();
    if (!status.available) return null;
    try { return this.#embedding.embed([title, textValue, tags.join(' ')].filter(Boolean).join('\n')); } catch { return null; }
  }

  #docFromInput(input) {
    if (!isPlainObject(input)) throw new IndexEngineError('INDEX_INVALID', 'document must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!DOC_FIELDS.has(key)) throw new IndexEngineError('INDEX_INVALID', 'unknown document field: ' + key);
    if (!text(c.nodeId)) throw new IndexEngineError('INDEX_INVALID', 'nodeId must be a non-empty string');
    if (!text(c.typeId)) throw new IndexEngineError('INDEX_INVALID', 'typeId must be a non-empty string');
    if (!Number.isSafeInteger(c.schemaVersion) || c.schemaVersion < 1) throw new IndexEngineError('INDEX_INVALID', 'schemaVersion must be a positive integer');
    if (!text(c.state)) throw new IndexEngineError('INDEX_INVALID', 'state must be a non-empty string');
    if (typeof c.text !== 'string' || c.text.trim().length === 0) throw new IndexEngineError('INDEX_INVALID', 'text must be a non-empty string');
    for (const field of ['title', 'theme', 'scope', 'environment']) if (c[field] !== undefined && c[field] !== null && typeof c[field] !== 'string') throw new IndexEngineError('INDEX_INVALID', field + ' must be a string or null');
    let tags = [];
    if (c.tags !== undefined) { if (!Array.isArray(c.tags) || c.tags.some((tag) => typeof tag !== 'string' || tag.trim().length === 0)) throw new IndexEngineError('INDEX_INVALID', 'tags must be an array of non-empty strings'); tags = Array.from(new Set(c.tags)); }
    const doc = {
      nodeId: c.nodeId, typeId: c.typeId, schemaVersion: c.schemaVersion, state: c.state, text: c.text,
      title: c.title ?? '', theme: c.theme ?? null, tags, scope: c.scope ?? null, environment: c.environment ?? null,
      validFrom: c.validFrom === undefined ? null : isoText(c.validFrom, 'validFrom'),
      validUntil: c.validUntil === undefined ? null : isoText(c.validUntil, 'validUntil'),
      updatedAt: c.updatedAt === undefined ? new Date().toISOString() : isoText(c.updatedAt, 'updatedAt'),
    };
    return doc;
  }

  #writeDoc(doc) {
    const tokens = lexicalTerms(doc.title + ' ' + doc.text + ' ' + doc.tags.join(' ')).join(' ');
    const embedded = this.#embeddingVector(doc.text, doc.title, doc.tags);
    const modelId = embedded ? embedded.modelId : null; const dimension = embedded ? embedded.dimension : null;
    const vector = embedded ? vectorToBlob(embedded.vector) : null;
    const now = new Date().toISOString();
    this.#store.run('DELETE FROM engram_index_fts WHERE node_id = ?', doc.nodeId);
    if (tokens.length > 0) this.#store.run('INSERT INTO engram_index_fts(node_id, tokens) VALUES (?, ?)', doc.nodeId, tokens);
    this.#store.run('DELETE FROM engram_index_docs WHERE node_id = ?', doc.nodeId);
    this.#store.run(
      'INSERT INTO engram_index_docs(node_id,type_id,schema_version,state,title,text,theme,tags_json,scope,environment,valid_from,valid_until,updated_at,model_id,dimension,vector,indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      doc.nodeId, doc.typeId, doc.schemaVersion, doc.state, doc.title, doc.text, doc.theme, JSON.stringify(doc.tags), doc.scope, doc.environment, doc.validFrom, doc.validUntil, doc.updatedAt, modelId, dimension, vector, now,
    );
    return { nodeId: doc.nodeId, terms: tokens.length === 0 ? 0 : lexicalTerms(doc.title + ' ' + doc.text + ' ' + doc.tags.join(' ')).length, vector: vector !== null, modelId, dimension };
  }

  upsert(input) {
    this.#requireEnabled();
    const doc = this.#docFromInput(input);
    return this.#store.transaction(() => this.#writeDoc(doc));
  }

  remove(nodeId) {
    this.#requireEnabled();
    if (!text(nodeId)) throw new IndexEngineError('INDEX_INVALID', 'nodeId must be a non-empty string');
    return this.#store.transaction(() => {
      const present = this.#store.get('SELECT node_id FROM engram_index_docs WHERE node_id = ?', nodeId) !== undefined;
      this.#store.run('DELETE FROM engram_index_fts WHERE node_id = ?', nodeId);
      this.#store.run('DELETE FROM engram_index_docs WHERE node_id = ?', nodeId);
      return present;
    });
  }

  clear() {
    this.#requireEnabled();
    return this.#store.transaction(() => {
      const count = this.#store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n;
      this.#store.run('DELETE FROM engram_index_fts');
      this.#store.run('DELETE FROM engram_index_docs');
      return count;
    });
  }

  #skillDocument(node) {
    const data = node.data || {};
    let content = '';
    try {
      if (typeof data.revHash === 'string') content = fs.readFileSync(path.join(this.#dataRoot, 'content', 'skills', node.id, data.revHash, 'SKILL.md'), 'utf8');
    } catch {}
    const textValue = [data.name, data.description, data.whenToUse, content].filter((part) => typeof part === 'string' && part.length > 0).join('\n');
    return { nodeId: node.id, typeId: node.typeId, schemaVersion: node.schemaVersion, state: node.state, text: textValue, title: data.name ?? '', theme: null, tags: data.tags ?? [], scope: null, environment: null, updatedAt: node.updatedAt ?? node.createdAt };
  }

  #nodeDocument(node) {
    if (node.typeId === 'skill.entry') return this.#skillDocument(node);
    const d = node.data || {};
    const bits = [d.title, d.text, d.theme, Array.isArray(d.tags) ? d.tags.join(' ') : '', d.scope, Array.isArray(d.conditions) ? d.conditions.join(' ') : '', d.kind].filter((part) => typeof part === 'string' && part.length > 0);
    return { nodeId: node.id, typeId: node.typeId, schemaVersion: node.schemaVersion, state: node.state, text: bits.join('\n'), title: d.title ?? '', theme: d.theme ?? null, tags: Array.isArray(d.tags) ? d.tags : [], scope: d.scope ?? null, environment: typeof d.environment === 'string' ? d.environment : null, updatedAt: node.updatedAt ?? node.createdAt };
  }

  rebuild() {
    this.#requireEnabled();
    const nodes = this.#graph.listNodes({});
    const docs = [];
    for (const node of nodes) {
      if (!INDEXABLE.has(node.typeId) || node.schemaVersion !== 1) continue;
      const doc = this.#nodeDocument(node);
      if (typeof doc.text !== 'string' || doc.text.trim().length === 0) continue;
      docs.push(doc);
    }
    return this.#store.transaction(() => {
      this.#store.run('DELETE FROM engram_index_fts');
      this.#store.run('DELETE FROM engram_index_docs');
      let vectors = 0;
      for (const doc of docs) { const written = this.#writeDoc(this.#docFromInput(doc)); if (written.vector) vectors += 1; }
      return { indexed: docs.length, vectors };
    });
  }

  searchLexical(query, options = {}) {
    this.#requireEnabled();
    if (!isPlainObject(options)) throw new IndexEngineError('INDEX_INVALID', 'options must be an object');
    options = { ...options };
    for (const key of Object.keys(options)) if (!FILTER_KEYS.includes(key) && key !== 'limit') throw new IndexEngineError('INDEX_INVALID', 'unknown option: ' + key);
    if (typeof query !== 'string' || query.trim().length === 0) throw new IndexEngineError('INDEX_INVALID', 'query must be a non-empty string');
    const limit = this.#checkLimit(this.#limitOf(options, 10));
    this.#filterSql(options);
    const terms = lexicalTerms(query);
    if (terms.length === 0) return [];
    const match = terms.map((term) => '"' + term.replaceAll('"', '""') + '"').join(' OR ');
    const filter = this.#filterSql(options);
    const sql = 'SELECT d.node_id AS nodeId, bm25(engram_index_fts) AS rank FROM engram_index_fts JOIN engram_index_docs d ON d.node_id = engram_index_fts.node_id WHERE engram_index_fts MATCH ?' + filter.sql + ' ORDER BY rank LIMIT ?';
    const rows = this.#store.all(sql, match, ...filter.params, limit);
    return rows.map((row) => {
      const score = row.rank < 0 ? (-row.rank) / (1 - row.rank) : 1 / (1 + row.rank);
      return candidate(row.nodeId, Math.max(0, Math.min(1, score)), 'lexical');
    });
  }

  searchSemantic(query, options = {}) {
    this.#requireEnabled();
    if (!isPlainObject(options)) throw new IndexEngineError('INDEX_INVALID', 'options must be an object');
    options = { ...options };
    for (const key of Object.keys(options)) if (!FILTER_KEYS.includes(key) && key !== 'limit' && key !== 'minScore') throw new IndexEngineError('INDEX_INVALID', 'unknown option: ' + key);
    if (typeof query !== 'string' || query.trim().length === 0) throw new IndexEngineError('INDEX_INVALID', 'query must be a non-empty string');
    const limit = this.#checkLimit(this.#limitOf(options, 10));
    const minScore = options.minScore === undefined ? 0.12 : options.minScore;
    if (typeof minScore !== 'number' || !Number.isFinite(minScore) || minScore < 0 || minScore > 1) throw new IndexEngineError('INDEX_INVALID', 'minScore must be a number 0..1');
    this.#filterSql(options);
    const embeddingStatus = this.#embedding.status();
    if (!embeddingStatus.available) return { status: 'paused', code: embeddingStatus.code ?? 'EMBEDDING_UNAVAILABLE', reason: embeddingStatus.reason, candidates: [] };
    let queryEmbedding;
    try { queryEmbedding = this.#embedding.embed(query); } catch (error) { return { status: 'paused', code: 'EMBEDDING_UNAVAILABLE', reason: error.message, candidates: [] }; }
    const filter = this.#filterSql(options);
    const rows = this.#store.all('SELECT d.node_id AS nodeId, d.vector AS vector FROM engram_index_docs d WHERE d.model_id = ? AND d.dimension = ? AND d.vector IS NOT NULL' + filter.sql, queryEmbedding.modelId, queryEmbedding.dimension, ...filter.params);
    const scored = [];
    for (const row of rows) {
      let vector;
      try { vector = blobToVector(row.vector); } catch { continue; }
      const score = cosineSimilarity(queryEmbedding.vector, vector);
      if (score >= minScore) scored.push(candidate(row.nodeId, Math.max(0, score), 'semantic'));
    }
    scored.sort((a, b) => b.score - a.score || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0));
    return { status: 'ok', candidates: scored.slice(0, limit), modelId: queryEmbedding.modelId, dimension: queryEmbedding.dimension };
  }

  expandNeighbors(candidates, options = {}) {
    this.#requireEnabled();
    if (!Array.isArray(candidates)) throw new IndexEngineError('INDEX_INVALID', 'candidates must be an array');
    if (!isPlainObject(options)) throw new IndexEngineError('INDEX_INVALID', 'options must be an object');
    const opts = { ...options };
    for (const key of Object.keys(opts)) if (!FILTER_KEYS.includes(key) && key !== 'limit') throw new IndexEngineError('INDEX_INVALID', 'unknown option: ' + key);
    this.#filterSql(opts);
    if (opts.limit !== undefined) this.#checkLimit(opts.limit);
    const filter = this.#filterSql(opts);
    const eligible = new Set(this.#store.all('SELECT d.node_id AS nodeId FROM engram_index_docs d WHERE 1 = 1' + filter.sql, ...filter.params).map((row) => row.nodeId));
    const out = new Map();
    const seedIds = new Set();
    for (const item of candidates) {
      if (!isPlainObject(item) || !text(item.nodeId)) throw new IndexEngineError('INDEX_INVALID', 'each candidate needs a nodeId');
      seedIds.add(item.nodeId);
      if (!out.has(item.nodeId)) out.set(item.nodeId, candidate(item.nodeId, typeof item.score === 'number' ? item.score : 0, typeof item.reason === 'string' ? item.reason : 'candidate'));
    }
    for (const item of candidates) {
      const edges = [...this.#graph.listEdges({ fromId: item.nodeId }), ...this.#graph.listEdges({ toId: item.nodeId })];
      for (const edge of edges) {
        const neighbor = edge.fromId === item.nodeId ? edge.toId : edge.fromId;
        if (seedIds.has(neighbor) || !eligible.has(neighbor)) continue;
        const score = Math.max(0, typeof item.score === 'number' ? item.score : 0) * 0.5;
        const existing = out.get(neighbor);
        if (!existing || score > existing.score) out.set(neighbor, candidate(neighbor, score, 'graph:' + edge.relation));
      }
    }
    const result = [...out.values()].sort((a, b) => b.score - a.score || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0));
    return opts.limit === undefined ? result : result.slice(0, opts.limit);
  }

  search(query, options = {}) {
    this.#requireEnabled();
    if (!isPlainObject(options)) throw new IndexEngineError('INDEX_INVALID', 'options must be an object');
    options = { ...options };
    for (const key of Object.keys(options)) if (!FILTER_KEYS.includes(key) && key !== 'limit' && key !== 'minScore' && key !== 'expand') throw new IndexEngineError('INDEX_INVALID', 'unknown option: ' + key);
    if (typeof options.expand !== 'undefined' && typeof options.expand !== 'boolean') throw new IndexEngineError('INDEX_INVALID', 'expand must be boolean');
    const limit = this.#checkLimit(this.#limitOf(options, 10));
    const filters = {};
    for (const key of FILTER_KEYS) if (options[key] !== undefined) filters[key] = options[key];
    if (filters.states === undefined) filters.states = ['active'];
    const semantic = this.searchSemantic(query, { ...filters, limit, ...(options.minScore === undefined ? {} : { minScore: options.minScore }) });
    if (semantic.status !== 'ok') return semantic;
    const lexical = this.searchLexical(query, { ...filters, limit: Math.min(100, limit * 2) });
    const fused = new Map();
    const add = (list, tag) => { list.forEach((item, index) => { const prev = fused.get(item.nodeId); const weight = 1 / (61 + index); if (prev) { prev.score += weight; if (prev.tag !== tag) prev.tag = 'hybrid'; } else fused.set(item.nodeId, { nodeId: item.nodeId, score: weight, tag: tag === 'semantic' ? 'semantic' : 'lexical' }); }); };
    add(semantic.candidates, 'semantic');
    add(lexical, 'lexical');
    let candidates = [...fused.values()].sort((a, b) => b.score - a.score || (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0)).slice(0, limit).map((item) => candidate(item.nodeId, item.score, item.tag));
    if (options.expand === true) {
      const opts = { ...filters }; if (options.limit !== undefined) opts.limit = limit;
      candidates = this.expandNeighbors(candidates, opts).slice(0, limit);
    }
    return { status: 'ok', candidates, modelId: semantic.modelId, dimension: semantic.dimension };
  }

  stats() {
    this.#requireEnabled();
    const total = this.#store.get('SELECT COUNT(*) AS n FROM engram_index_docs').n;
    const byType = {}; for (const row of this.#store.all('SELECT type_id AS k, COUNT(*) AS n FROM engram_index_docs GROUP BY type_id ORDER BY type_id')) Object.defineProperty(byType, row.k, { value: row.n, enumerable: true, writable: true, configurable: true });
    const byState = {}; for (const row of this.#store.all('SELECT state AS k, COUNT(*) AS n FROM engram_index_docs GROUP BY state ORDER BY state')) Object.defineProperty(byState, row.k, { value: row.n, enumerable: true, writable: true, configurable: true });
    const embedding = this.#embedding.status();
    let vectorsReady = 0;
    if (embedding.available) vectorsReady = this.#store.get('SELECT COUNT(*) AS n FROM engram_index_docs WHERE model_id = ? AND dimension = ? AND vector IS NOT NULL', embedding.modelId, embedding.dimension).n;
    return { total, byType, byState, vectorsReady, embedding };
  }
}
