/**
 * M0 synthetic storage benchmark draft (NOT a production benchmark, NOT migration code).
 *
 * Synthetic draft ladder: 1x = 1,000 nodes + 3,000 edges; 10x = 10,000 + 30,000;
 * 100x = 100,000 nodes + 300,000 edges. This is NOT the real corpus size; the
 * 2026-12-18 read-only snapshot had 3,176 node records / 9,578 pointer records.
 * Corpus text and identifiers are synthetic and deterministic (fixed PRNG seed).
 * Timings are single-process, single-thread synchronous node:sqlite on the OS temp dir.
 */
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const BENCHMARK_CONFIG = Object.freeze({
  synthetic: true,
  baseUnit: { nodes: 1000, edges: 3000, source: 'synthetic benchmark unit only; real 2026-12-18 GAM snapshot is 3,176 node records / 9,578 pointer records' },
  scales: [1, 10, 100],
  queryRounds: 30,
  writeRoundsPerKind: 20,
  seed: 0x9e3779b9,
  batchNodes: 2000,
  tokenizer: 'unicode61 remove_diacritics 2',
  pragmas: { journal_mode: 'WAL', synchronous: 'NORMAL', busy_timeout: 5000, foreign_keys: 'ON', wal_autocheckpoint_during_load: 'default (1000)', wal_autocheckpoint_during_writes: 0 },
})

const VOCAB = [
  'memory', 'workflow', 'retrieval', 'sqlite', 'governance', 'timeline', 'context', 'audit',
  'rollback', 'backup', 'queue', 'session', 'schema', 'index', 'search', 'recall',
  'probe', 'latency', 'commit', 'snapshot', 'user', 'skill', 'episode', 'policy',
]
const SEARCH_TERMS = ['memory AND workflow', 'sqlite AND backup', 'governance AND audit', 'timeline AND context', 'retrieval AND recall']
const ROLE_DIST = [['source', 58], ['theme', 32], ['causal', 6.5], ['supports', 2], ['cross', 0.8], ['mention', 0.4], ['contradicts', 0.3]]
const BASE_EPOCH_MS = 1790000000000

const SCHEMA_SQL = [
  'CREATE TABLE gam_nodes (',
  '  id INTEGER PRIMARY KEY,',
  '  node_id TEXT NOT NULL UNIQUE,',
  '  granularity TEXT NOT NULL CHECK (granularity IN (\'theme\', \'atomic\')),',
  '  kind TEXT NOT NULL,',
  '  title TEXT,',
  '  statement TEXT,',
  '  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),',
  '  version INTEGER NOT NULL DEFAULT 1,',
  '  updated_at INTEGER NOT NULL',
  ');',
  'CREATE TABLE gam_edges (',
  '  id INTEGER PRIMARY KEY,',
  '  edge_id TEXT NOT NULL UNIQUE,',
  '  from_id TEXT NOT NULL,',
  '  to_kind TEXT NOT NULL,',
  '  to_id TEXT NOT NULL,',
  '  role TEXT NOT NULL,',
  '  confidence REAL,',
  '  resolved INTEGER NOT NULL DEFAULT 1',
  ');',
  'CREATE INDEX idx_gam_edges_from_role ON gam_edges(from_id, role);',
  'CREATE INDEX idx_gam_edges_to ON gam_edges(to_kind, to_id);',
  'CREATE INDEX idx_gam_nodes_pinned_updated ON gam_nodes(pinned, updated_at DESC);',
  'CREATE VIRTUAL TABLE gam_nodes_fts USING fts5(node_id UNINDEXED, title, statement, tokenize=\'unicode61 remove_diacritics 2\');',
  'CREATE TRIGGER gam_nodes_ai AFTER INSERT ON gam_nodes BEGIN',
  '  INSERT INTO gam_nodes_fts(rowid, node_id, title, statement) VALUES (new.id, new.node_id, new.title, new.statement);',
  'END;',
  'CREATE TRIGGER gam_nodes_au AFTER UPDATE OF title, statement ON gam_nodes BEGIN',
  '  UPDATE gam_nodes_fts SET title = new.title, statement = new.statement WHERE rowid = new.id;',
  'END;',
  'CREATE TRIGGER gam_nodes_ad AFTER DELETE ON gam_nodes BEGIN',
  '  DELETE FROM gam_nodes_fts WHERE rowid = old.id;',
  'END;',
]

export function nodeId(n) { return 'node_' + n.toString(16).padStart(8, '0') }
function edgeId(n) { return 'edge_' + n.toString(16).padStart(8, '0') }

function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function pick(rng, list) { return list[Math.floor(rng() * list.length)] }
function pickWeighted(rng, table) {
  let r = rng() * 100
  for (const [value, weight] of table) { r -= weight; if (r <= 0) return value }
  return table[table.length - 1][0]
}
function sentence(rng, count) {
  const parts = []
  for (let i = 0; i < count; i++) parts.push(pick(rng, VOCAB))
  return parts.join(' ')
}
function round(value, digits = 4) { const m = 10 ** digits; return Math.round(value * m) / m }
function quantile(sorted, q) {
  if (!sorted.length) return null
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos); const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}
export function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const sum = sorted.reduce((s, v) => s + v, 0)
  return {
    count: sorted.length,
    minMs: round(sorted[0] ?? 0),
    p50Ms: round(quantile(sorted, 0.5) ?? 0),
    p95Ms: round(quantile(sorted, 0.95) ?? 0),
    p99Ms: round(quantile(sorted, 0.99) ?? 0),
    maxMs: round(sorted[sorted.length - 1] ?? 0),
    meanMs: round(sorted.length ? sum / sorted.length : 0),
  }
}
function fileBytes(file) { try { return fs.statSync(file).size } catch { return 0 } }
function pragma(db, name) { return db.prepare('PRAGMA ' + name).get()[name] }
function sqliteFiles(dbPath) {
  return { db: fileBytes(dbPath), wal: fileBytes(dbPath + '-wal'), shm: fileBytes(dbPath + '-shm') }
}
function inImmediate(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try { const result = fn(); db.exec('COMMIT'); return result }
  catch (error) { try { db.exec('ROLLBACK') } catch {} throw error }
}

export function runScale({ workDir, scale, onProgress }) {
  const progress = (stage, ms) => { if (typeof onProgress === 'function') onProgress({ scale, stage, ms: round(ms) }) }
  const runStarted = performance.now(); const stageMs = {}
  const nodes = BENCHMARK_CONFIG.baseUnit.nodes * scale
  const edges = BENCHMARK_CONFIG.baseUnit.edges * scale
  const dbPath = path.join(workDir, 'benchmark-' + scale + 'x.db')
  for (const suffix of ['', '-wal', '-shm']) { try { fs.rmSync(dbPath + suffix, { force: true }) } catch {} }
  const db = new DatabaseSync(dbPath)
  try {
    db.prepare('PRAGMA journal_mode = WAL').get()
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA foreign_keys = ON')
    db.exec(SCHEMA_SQL.join('\n'))
    stageMs.schema = performance.now() - runStarted; progress('schema', stageMs.schema)

    const rng = mulberry32(BENCHMARK_CONFIG.seed ^ Math.imul(scale, 0x45d9f3b))
    const insertNode = db.prepare('INSERT INTO gam_nodes(node_id, granularity, kind, title, statement, pinned, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    const insertEdge = db.prepare('INSERT INTO gam_edges(edge_id, from_id, to_kind, to_id, role, confidence, resolved) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const KINDS = ['fact', 'method', 'task', 'event', 'artifact', 'pitfall', 'theme', 'rule', 'decision', 'type', 'promise', 'correction', 'episode', 'instruction', 'persona', 'experience']

    // ---- Bulk load: nodes + edges + FTS triggers, batched local transactions ----
    const loadStart = performance.now()
    let nodesDone = 0; let edgesDone = 0
    while (nodesDone < nodes) {
      const end = Math.min(nodes, nodesDone + BENCHMARK_CONFIG.batchNodes)
      inImmediate(db, () => {
        for (let n = nodesDone + 1; n <= end; n++) {
          const theme = n % 30 === 0
          insertNode.run(
            nodeId(n), theme ? 'theme' : 'atomic', pick(rng, KINDS),
            sentence(rng, 3) + ' n' + n, sentence(rng, 12), n % 50 === 0 ? 1 : 0, 1, BASE_EPOCH_MS + n * 1000,
          )
        }
        nodesDone = end
        const targetEdges = Math.floor((edges * nodesDone) / nodes)
        while (edgesDone < targetEdges) {
          edgesDone++
          const from = nodeId(1 + Math.floor(rng() * nodes))
          const role = pickWeighted(rng, ROLE_DIST)
          let toKind = 'node'; let toId = nodeId(1 + Math.floor(rng() * nodes))
          if (edgesDone % 5 === 0) { toKind = 'event'; toId = 'event_' + edgesDone }
          else if (edgesDone % 7 === 0) { toKind = 'page'; toId = 'page_' + edgesDone }
          insertEdge.run(edgeId(edgesDone), from, toKind, toId, role, round(rng(), 6), 1)
        }
      })
    }
    const bulkLoadMs = performance.now() - loadStart
    stageMs.bulkLoad = bulkLoadMs; progress('bulkLoad', bulkLoadMs)
    const walBytesBeforeLoadCheckpoint = fileBytes(dbPath + '-wal')
    const checkpointStart = performance.now()
    const checkpointAfterLoad = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    db.exec('ANALYZE')
    db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    stageMs.checkpointAndAnalyze = performance.now() - checkpointStart; progress('checkpointAndAnalyze', stageMs.checkpointAndAnalyze)
    const postLoadFiles = sqliteFiles(dbPath)
    const pageSize = pragma(db, 'page_size')
    const pageCount = pragma(db, 'page_count')
    const freelistCount = pragma(db, 'freelist_count')
    const ftsRows = db.prepare('SELECT count(*) AS c FROM gam_nodes_fts').get().c

    // ---- Prepared read queries: sample params fixed BEFORE timing each call ----
    const stmts = {
      node_point: db.prepare('SELECT node_id, granularity, kind, title, pinned, version, updated_at FROM gam_nodes WHERE node_id = ?'),
      edges_out: db.prepare('SELECT edge_id, to_kind, to_id, role, confidence, resolved FROM gam_edges WHERE from_id = ? AND role = ? LIMIT 25'),
      pinned_recent: db.prepare('SELECT node_id, kind, title, updated_at FROM gam_nodes WHERE pinned = 1 ORDER BY updated_at DESC LIMIT 20'),
      fts_top10: db.prepare('SELECT node_id, title, bm25(gam_nodes_fts) AS rank FROM gam_nodes_fts WHERE gam_nodes_fts MATCH ? ORDER BY rank LIMIT 10'),
    }
    const paramRounds = Array.from({ length: BENCHMARK_CONFIG.queryRounds }, () => ({
      node_point: [nodeId(1 + Math.floor(rng() * nodes))],
      edges_out: [nodeId(1 + Math.floor(rng() * nodes)), pickWeighted(rng, ROLE_DIST)],
      pinned_recent: [],
      fts_top10: [pick(rng, SEARCH_TERMS)],
    }))
    const queries = {
      node_point: (p) => stmts.node_point.get(...p),
      edges_out: (p) => stmts.edges_out.all(...p),
      pinned_recent: () => stmts.pinned_recent.all(),
      fts_top10: (p) => stmts.fts_top10.all(...p),
    }
    const plans = {
      node_point: db.prepare('EXPLAIN QUERY PLAN SELECT node_id, granularity, kind, title, pinned, version, updated_at FROM gam_nodes WHERE node_id = ?').all(nodeId(1)).map((r) => r.detail),
      edges_out: db.prepare('EXPLAIN QUERY PLAN SELECT edge_id, to_kind, to_id, role, confidence, resolved FROM gam_edges WHERE from_id = ? AND role = ? LIMIT 25').all(nodeId(1), 'source').map((r) => r.detail),
      pinned_recent: db.prepare('EXPLAIN QUERY PLAN SELECT node_id, kind, title, updated_at FROM gam_nodes WHERE pinned = 1 ORDER BY updated_at DESC LIMIT 20').all().map((r) => r.detail),
      fts_top10: db.prepare('EXPLAIN QUERY PLAN SELECT node_id, title, bm25(gam_nodes_fts) AS rank FROM gam_nodes_fts WHERE gam_nodes_fts MATCH ? ORDER BY rank LIMIT 10').all('memory').map((r) => r.detail),
    }
    const queryResults = {}
    const queriesStarted = performance.now()
    for (const [name, run] of Object.entries(queries)) {
      for (let w = 0; w < 3; w++) run(paramRounds[w % paramRounds.length][name])
      const samples = []; let nonEmptyResponses = 0; let rowsReturned = 0
      for (const params of paramRounds) {
        const t0 = performance.now()
        const value = run(params[name])
        samples.push(performance.now() - t0)
        const rowCount = Array.isArray(value) ? value.length : (value ? 1 : 0)
        rowsReturned += rowCount
        if (rowCount > 0) nonEmptyResponses++
      }
      queryResults[name] = { ...summarize(samples), nonEmptyResponses, rowsReturned }
    }
    stageMs.queries = performance.now() - queriesStarted; progress('queries', stageMs.queries)

    // ---- Single-row write transactions with WAL autocheckpoint disabled ----
    db.exec('PRAGMA wal_autocheckpoint = 0')
    const walPath = dbPath + '-wal'
    const updateNode = db.prepare('UPDATE gam_nodes SET statement = ?, updated_at = ?, version = version + 1 WHERE id = ?')
    const writeStats = { update_node_with_fts: [], insert_node_with_fts: [], insert_edge: [] }
    const writeWal = { update_node_with_fts: 0, insert_node_with_fts: 0, insert_edge: 0 }
    let writeSeq = 0
    for (let roundIndex = 0; roundIndex < BENCHMARK_CONFIG.writeRoundsPerKind; roundIndex++) {
      const timedWrite = (kind, fn) => {
        const before = fileBytes(walPath)
        const t0 = performance.now()
        inImmediate(db, fn)
        writeStats[kind].push(performance.now() - t0)
        writeWal[kind] += Math.max(0, fileBytes(walPath) - before)
      }
      timedWrite('update_node_with_fts', () => {
        const target = 1 + ((roundIndex * 97) % nodes)
        updateNode.run('updated round ' + roundIndex + ' ' + sentence(rng, 6), BASE_EPOCH_MS + (nodes + roundIndex + 1) * 1000, target)
      })
      timedWrite('insert_node_with_fts', () => {
        writeSeq++
        insertNode.run('node_bench_new_' + writeSeq, 'atomic', 'fact', 'bench new ' + writeSeq + ' ' + sentence(rng, 2), 'insert marker ' + sentence(rng, 8), 0, 1, BASE_EPOCH_MS + (nodes + writeSeq + 1000000))
      })
      timedWrite('insert_edge', () => {
        writeSeq++
        insertEdge.run('edge_bench_new_' + writeSeq, nodeId(1 + Math.floor(rng() * nodes)), 'node', nodeId(1 + Math.floor(rng() * nodes)), pickWeighted(rng, ROLE_DIST), round(rng(), 6), 1)
      })
    }
    stageMs.writes = performance.now() - runStarted - stageMs.schema - stageMs.bulkLoad - stageMs.checkpointAndAnalyze - stageMs.queries; progress('writes', stageMs.writes)
    const walBeforeCheckpoint = fileBytes(walPath)
    const checkpointAfterWrites = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    const finalFiles = sqliteFiles(dbPath)
    const writeResults = {}
    let totalWriteMs = 0; let totalWalBytes = 0; let totalWrites = 0
    for (const kind of Object.keys(writeStats)) {
      const summary = summarize(writeStats[kind])
      const sumMs = writeStats[kind].reduce((s, v) => s + v, 0)
      totalWriteMs += sumMs; totalWalBytes += writeWal[kind]; totalWrites += writeStats[kind].length
      writeResults[kind] = { ...summary, totalMs: round(sumMs), walBytesDeltaSum: writeWal[kind], meanWalBytesPerWrite: round(writeWal[kind] / writeStats[kind].length, 2) }
    }
    const integrity = scale <= 10
      ? db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check)
      : ['skipped at 100x in this draft; integrity is checked at 1x/10x and by the dedicated core/backup/crash probes']
    const updatedMarkers = db.prepare("SELECT count(*) AS c FROM gam_nodes_fts WHERE gam_nodes_fts MATCH 'updated'").get().c
    const finalNodeRows = db.prepare('SELECT count(*) AS c FROM gam_nodes').get().c
    const finalEdgeRows = db.prepare('SELECT count(*) AS c FROM gam_edges').get().c
    stageMs.integrityAndCounts = performance.now() - runStarted - stageMs.schema - stageMs.bulkLoad - stageMs.checkpointAndAnalyze - stageMs.queries - stageMs.writes
    stageMs.total = performance.now() - runStarted; progress('total', stageMs.total)
    return {
      stageMs: Object.fromEntries(Object.entries(stageMs).map(([k, v]) => [k, round(v)])),
      scale,
      input: { nodes, edges, synthetic: true },
      bulkLoad: {
        ms: round(bulkLoadMs),
        nodesPerSec: Math.round(nodes / (bulkLoadMs / 1000)),
        edgesPerSec: Math.round(edges / (bulkLoadMs / 1000)),
        batchesApprox: Math.ceil(nodes / BENCHMARK_CONFIG.batchNodes),
      },
      afterLoad: {
        checkpoint: checkpointAfterLoad,
        walBytesBeforeLoadCheckpoint,
        ftsRows,
        pageSize, pageCount, freelistCount,
        filesBytes: postLoadFiles,
        bytesPerNode: round(postLoadFiles.db / nodes, 2),
        bytesPerEdge: round(postLoadFiles.db / edges, 2),
      },
      queryPlans: plans,
      queries: queryResults,
      singleRowWrites: {
        config: 'WAL + synchronous=NORMAL + wal_autocheckpoint=0; latency includes BEGIN IMMEDIATE + statement/FTS trigger + COMMIT; WAL delta from file size before/after commit',
        roundsPerKind: BENCHMARK_CONFIG.writeRoundsPerKind,
        byKind: writeResults,
        totalWrites,
        totalMs: round(totalWriteMs),
        totalWalBytesDelta: totalWalBytes,
        walBytesBeforeCheckpoint: walBeforeCheckpoint,
        ftsUpdatedMarkersMatched: updatedMarkers,
        checkpointAfterWrites,
      },
      final: {
        integrityCheckSkippedAtHundredX: scale > 10,
        filesBytes: finalFiles,
        nodeRows: finalNodeRows,
        edgeRows: finalEdgeRows,
        integrityCheck: integrity,
        ftsRows: db.prepare('SELECT count(*) AS c FROM gam_nodes_fts').get().c,
      },
    }
  } finally {
    db.close()
  }
}

/** Runs all configured scales in order; caller owns/cleans workDir. */
export function runBenchmark({ workDir, onScale, onProgress }) {
  const results = []
  for (const scale of BENCHMARK_CONFIG.scales) {
    const result = runScale({ workDir, scale, onProgress })
    results.push(result)
    if (typeof onScale === 'function') onScale(result)
  }
  return { config: BENCHMARK_CONFIG, results }
}
