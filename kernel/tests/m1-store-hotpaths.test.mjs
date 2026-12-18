/**
 * Storage-owned hot-path and WAL self-tests for the M1 persistence core.
 * They only use synthetic fixtures under os.tmpdir(). No production data,
 * profile, installed plugin or real .exp directory is ever opened.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { openWriterConnection, openReadOnly, withImmediateTransaction } from '../persistence/driver.js'
import { migrateDatabase } from '../persistence/migrations.js'
import { openWriteActor } from '../persistence/write-actor.js'
import { primaryDbPath, writeStoreStateAtomic } from '../persistence/paths.js'
import { openReadIndex } from '../persistence/read-index.js'
import { createGamReadRepository, applyGamPutNode, applyGamLinkPointer } from '../persistence/gam-repository.js'
import { createWalObserver } from '../persistence/wal-observer.js'

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m1-store-'))
  t.after(() => { for (let i = 0; i < 5; i++) { try { fs.rmSync(dir, { recursive: true, force: true }); break } catch (error) { if (i === 4) throw error; spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},100)']) } } })
  return dir
}

function activeDir(t) {
  const dir = tempDir(t)
  const db = openWriterConnection(primaryDbPath(dir))
  try { migrateDatabase(db, { appliedBy: 'm1-store-hotpath-setup' }) } finally { db.close() }
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'store-hotpath-gen', schemaVersion: 1 })
  return dir
}

function tracingDb(db) {
  const calls = []
  const wrap = (sql, stmt) => ({
    all(...params) { calls.push({ sql, params }); return stmt.all(...params) },
    get(...params) { calls.push({ sql, params }); return stmt.get(...params) },
    run(...params) { calls.push({ sql, params }); return stmt.run(...params) },
  })
  return { calls, db: { prepare(sql) { return wrap(sql, db.prepare(sql)) } } }
}

function explainPlan(db, sql, params = []) {
  return db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params).map((row) => row.detail).join(' | ')
}

test('HOTPATH-01 ordered GAM reads use their log_seq indexes without temporary sorts', (t) => {
  const dir = activeDir(t)
  const writer = openWriterConnection(primaryDbPath(dir))
  let trace; let nodes; let edges; let db
  try {
    nodes = []
    withImmediateTransaction(writer, () => {
      for (let i = 0; i < 8; i++) nodes.push(applyGamPutNode(writer, { granularity: 'atomic', statement: 'hotpath node ' + i }, { actor: 'hotpath-seed', now: 1766000000000 + i * 1000 }))
      for (let i = 0; i < 2; i++) nodes.push(applyGamPutNode(writer, { granularity: 'theme', title: 'hotpath theme ' + i }, { actor: 'hotpath-seed', now: 1766000010000 + i * 1000 }))
      edges = []
      const link = (from, to, role) => edges.push(applyGamLinkPointer(writer, { from, to, role }, { actor: 'hotpath-seed', now: 1766000020000 + edges.length * 1000 }))
      const [a, b, c, d, e, f] = nodes.map((n) => n.nodeId)
      link(a, { kind: 'node', id: b }, 'theme')
      link(a, { kind: 'node', id: c }, 'theme')
      link(a, { kind: 'event', id: 'evt_1' }, 'source')
      link(a, { kind: 'page', id: 'page_1' }, 'source')
      link(a, { kind: 'node', id: 'missing_node' }, 'mention')
      link(b, { kind: 'node', id: a }, 'supports')
      link(b, { kind: 'theme', id: 'missing_theme' }, 'theme')
      link(c, { kind: 'node', id: a }, 'contradicts')
      link(c, { kind: 'page', id: 'page_2' }, 'causal')
      link(d, { kind: 'event', id: 'evt_2' }, 'cross')
      link(e, { kind: 'node', id: b }, 'mention')
      link(f, { kind: 'node', id: c }, 'cross')
      for (let i = 0; i < 240; i++) {
        const type = 'type_' + String(i % 4)
        const family = 'family_' + String(i % 3)
        const stamp = 1766000000000 + ((i * 37) % 53) * 1000
        writer.prepare('INSERT INTO experience_index(id, type_id, family, last_seen_at, source_file, source_line, source_row_hash, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run('exp_' + String(i).padStart(4, '0'), type, family, new Date(stamp).toISOString(), 'synthetic.jsonl', i + 1, 'hash_' + i, new Date(stamp).toISOString())
      }
    })
    writer.exec('ANALYZE')
    db = openReadOnly(primaryDbPath(dir))
    trace = tracingDb(db)
    const repo = createGamReadRepository(trace.db)
    assert.ok(repo.getNode(nodes[0].nodeId))
    assert.ok(repo.getEdge(edges[0].edgeId))
    assert.ok(Array.isArray(repo.outgoing(nodes[0].nodeId)))
    assert.ok(Array.isArray(repo.outgoing(nodes[0].nodeId, { role: 'source' })))
    assert.ok(Array.isArray(repo.incoming(nodes[1].nodeId)))
    assert.ok(Array.isArray(repo.incoming(nodes[1].nodeId, { kind: 'node' })))
    assert.ok(Array.isArray(repo.incoming(nodes[1].nodeId, { role: 'mention' })))
    assert.ok(Array.isArray(repo.incoming(nodes[1].nodeId, { kind: 'node', role: 'mention' })))
    assert.ok(Array.isArray(repo.unresolved({ limit: 100, offset: 0 })))
    assert.ok(Array.isArray(repo.unknownResolved({ limit: 100, offset: 0 })))
    assert.equal(typeof repo.listUnresolvedPage({ limit: 100, offset: 0 }).total, 'number')
    const checks = []
    const check = (label, indexName) => {
      const call = [...trace.calls].reverse().find((c) => c.sql.includes('CROSS JOIN gam_log l'))
      assert.ok(call, label + ' must use the ordered edge join')
      const plan = explainPlan(db, call.sql, call.params)
      if (indexName === 'idx_gam_edges_unresolved' || indexName === 'idx_gam_edges_unknown_resolved') {
        // SQLite reports SCAN for a partial index deliberately read in key order.
        // The scan is confined to the partial index's resolved subset, never the whole edge table.
        assert.match(plan, new RegExp('SCAN (?:e|gam_edges) USING (?:COVERING )?INDEX ' + indexName), label + ': ' + plan)
      } else {
        assert.match(plan, new RegExp('SEARCH (?:e|gam_edges) USING (?:COVERING )?INDEX ' + indexName), label + ': ' + plan)
      }
      assert.doesNotMatch(plan, /TEMP B-TREE|SCAN (?:l|gam_log|gam_edges)(?: |$)/, label + ': ' + plan)
      checks.push({ label, index: indexName, plan })
    }
    assert.equal(repo.getNode(nodes[0].nodeId).nodeId, nodes[0].nodeId, 'point node read still works')
    assert.equal(repo.getEdge(edges[0].edgeId).edgeId, edges[0].edgeId, 'point edge read still works')
    assert.equal(repo.outgoing(nodes[0].nodeId).length, 5)
    check('outgoing', 'idx_gam_edges_from')
    assert.equal(repo.outgoing(nodes[0].nodeId, { role: 'source' }).length, 2)
    check('outgoing role', 'idx_gam_edges_from_role')
    assert.equal(repo.incoming(nodes[1].nodeId).length, 2)
    check('incoming', 'idx_gam_edges_to')
    assert.equal(repo.incoming(nodes[1].nodeId, { kind: 'node' }).length, 2)
    check('incoming kind', 'idx_gam_edges_to_kind')
    assert.equal(repo.incoming(nodes[1].nodeId, { role: 'mention' }).length, 1)
    check('incoming role', 'idx_gam_edges_to_role')
    assert.equal(repo.incoming(nodes[1].nodeId, { kind: 'node', role: 'mention' }).length, 1)
    check('incoming kind and role', 'idx_gam_edges_to_kind_role')
    assert.equal(repo.unresolved({ limit: 100 }).length, 2)
    check('unresolved', 'idx_gam_edges_unresolved')
    assert.equal(repo.unknownResolved({ limit: 100 }).length, 4)
    check('unknownResolved', 'idx_gam_edges_unknown_resolved')
    assert.equal(repo.listUnresolvedPage({ limit: 100 }).total, 2)
    check('unresolved page', 'idx_gam_edges_unresolved')
    assert.equal(repo.queryEdgesPage({ from: nodes[0].nodeId, role: 'theme' }).total, 2)
    check('filtered page from+role', 'idx_gam_edges_from_role')
    assert.equal(repo.queryEdgesPage({ toId: nodes[0].nodeId, toKind: 'node' }).total, 2)
    check('filtered page to+kind', 'idx_gam_edges_to_kind')
    assert.equal(repo.queryEdgesPage({ role: 'cross' }).total, 2)
    check('filtered page role', 'idx_gam_edges_role_log')
    assert.equal(repo.queryEdgesPage({ resolved: false }).total, 2)
    check('filtered page unresolved', 'idx_gam_edges_unresolved')
    const typeSql = "SELECT * FROM experience_index WHERE type_id = ? AND deleted_at IS NULL ORDER BY last_seen_at DESC, id ASC LIMIT ? OFFSET ?"
    const typePlan = explainPlan(db, typeSql, ['type_0', 100, 0])
    assert.match(typePlan, /SEARCH experience_index USING (?:COVERING )?INDEX idx_experience_type/)
    assert.doesNotMatch(typePlan, /TEMP B-TREE|SCAN experience_index/)
    const familySql = "SELECT * FROM experience_index WHERE family = ? AND deleted_at IS NULL ORDER BY last_seen_at DESC, id ASC LIMIT ? OFFSET ?"
    const familyPlan = explainPlan(db, familySql, ['family_0', 100, 0])
    assert.match(familyPlan, /SEARCH experience_index USING (?:COVERING )?INDEX idx_experience_family/)
    assert.doesNotMatch(familyPlan, /TEMP B-TREE|SCAN experience_index/)
    t.diagnostic('EXPLAIN plans: ' + JSON.stringify(checks))
  } finally { if (db) db.close(); writer.close() }
})

test('HOTPATH-02 experience metadata pages keep the legacy stable order and exact totals', (t) => {
  const dir = activeDir(t)
  const writer = openWriterConnection(primaryDbPath(dir))
  const rows = []
  try {
    withImmediateTransaction(writer, () => {
      for (let i = 0; i < 132; i++) {
        const type = 'type_' + String(i % 4)
        const family = 'family_' + String(i % 3)
        const stamp = 1766000000000 + ((i * 37) % 29) * 1000
        const deleted = i % 11 === 0 ? new Date(stamp + 1000).toISOString() : null
        const row = { id: 'exp_' + String(i).padStart(4, '0'), type_id: type, family, deleted_at: deleted, last_seen_at: new Date(stamp).toISOString() }
        rows.push(row)
        writer.prepare('INSERT INTO experience_index(id, type_id, family, deleted_at, last_seen_at, source_file, source_line, source_row_hash, indexed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(row.id, row.type_id, row.family, row.deleted_at, row.last_seen_at, 'synthetic.jsonl', i + 1, 'hash_' + i, row.last_seen_at)
      }
    })
  } finally { writer.close() }
  const idx = openReadIndex(dir)
  try {
    const read = idx.withSnapshot((view) => {
      const out = {}
      for (const [key, options] of Object.entries({ type0: { typeId: 'type_0', limit: 17, offset: 3 }, family1: { family: 'family_1', limit: 23, offset: 2 }, both: { typeId: 'type_2', family: 'family_2', limit: 100, offset: 0 }, live: { limit: 100, offset: 4 }, all: { includeDeleted: true, limit: 100, offset: 0 } })) out[key] = view.experiences.listMeta(options)
      return out
    })
    const oracle = (options) => {
      const filtered = rows.filter((row) => (options.typeId === undefined || row.type_id === options.typeId) && (options.family === undefined || row.family === options.family) && (options.includeDeleted === true || row.deleted_at === null))
      filtered.sort((a, b) => a.last_seen_at < b.last_seen_at ? 1 : a.last_seen_at > b.last_seen_at ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      return { total: filtered.length, ids: filtered.slice(options.offset || 0, (options.offset || 0) + (options.limit || 100)).map((row) => row.id) }
    }
    for (const [key, options] of Object.entries({ type0: { typeId: 'type_0', limit: 17, offset: 3 }, family1: { family: 'family_1', limit: 23, offset: 2 }, both: { typeId: 'type_2', family: 'family_2', limit: 100, offset: 0 }, live: { limit: 100, offset: 4 }, all: { includeDeleted: true, limit: 100, offset: 0 } })) {
      const expected = oracle(options)
      assert.equal(read[key].total, expected.total, key + ' total')
      assert.deepEqual(read[key].items.map((row) => row.id), expected.ids, key + ' ids')
    }
  } finally { idx.close() }
})

test('AUTO-WAL-01 soft threshold triggers PASSIVE only after actual writes; data survives reopen', async (t) => {
  const dir = activeDir(t)
  const markerBefore = fs.readFileSync(path.join(dir, 'engram-store.json'), 'utf8')
  let actor = await openWriteActor({ dataDir: dir, actor: 'auto-wal', autoCheckpointBytes: 1_000_000, autoCheckpointFrames: 1_000_000 })
  try {
    let st = await actor.stats()
    assert.equal(st.autoCheckpoint.enabled, true)
    assert.equal(st.autoCheckpoint.thresholdBytes, 1_000_000)
    assert.equal(st.autoCheckpoint.thresholdFrames, 1_000_000)
    assert.equal(st.autoCheckpoint.lastAuto, null)
    const first = await actor.putNode({ granularity: 'atomic', statement: 'below threshold node' })
    st = await actor.stats()
    assert.equal(st.autoCheckpoint.lastAuto, null, 'a below-threshold write must not checkpoint')
    await actor.putNode({ granularity: 'atomic', statement: 'idle background maintenance' })
    const ro = await actor.request({ op: 'maintenance.checkpoint', payload: { mode: 'PASSIVE' }, priority: 'maintenance' })
    assert.ok(ro && typeof ro === 'object')
    st = await actor.stats()
    assert.equal(st.autoCheckpoint.lastAuto, null, 'manual checkpoint is not counted as automatic')
    const missing = await actor.linkPointer({ from: 'no_such_source', to: { kind: 'node', id: 'no_such_node' }, role: 'mention' }).catch((error) => error)
    assert.equal(missing && missing.code, 'POINTER_FROM_UNKNOWN', 'sanity: a failed write below threshold does not arm auto checkpoint')
    st = await actor.stats()
    assert.equal(st.autoCheckpoint.lastAuto, null, 'failed write below threshold must leave lastAuto empty')
    assert.equal(typeof st.autoCheckpointPending, 'boolean')
    assert.ok(first.nodeId)
  } finally { await actor.close() }
  const dir2 = activeDir(t)
  const marker2Before = fs.readFileSync(path.join(dir2, 'engram-store.json'), 'utf8')
  actor = await openWriteActor({ dataDir: dir2, actor: 'auto-wal', autoCheckpointBytes: 1, autoCheckpointFrames: 1_000_000 })
  try {
    let st = await actor.stats()
    assert.equal(st.autoCheckpoint.lastAuto, null)
    const bad = await actor.linkPointer({ from: 'no_such_source', to: { kind: 'node', id: 'x' }, role: 'mention' }).catch((error) => error)
    assert.equal(bad && bad.code, 'POINTER_FROM_UNKNOWN')
    st = await actor.stats()
    assert.equal(st.autoCheckpoint.lastAuto, null, 'failed write must not arm auto checkpoint')
    const ids = []
    for (let i = 0; i < 3; i++) ids.push((await actor.putNode({ granularity: 'atomic', statement: 'auto checkpoint node ' + i })).nodeId)
    st = await actor.stats()
    const auto = st.autoCheckpoint.lastAuto
    assert.ok(auto, 'a successful write above the soft threshold must trigger auto PASSIVE before stats returns')
    assert.equal(auto.mode, 'PASSIVE')
    assert.equal(auto.ok, true)
    assert.equal(auto.complete, true)
    assert.equal(auto.busy, 0)
    assert.ok(auto.log > 0 && auto.checkpointed >= auto.log)
    assert.ok(auto.walFramesBefore >= 1 && auto.walBytesBefore >= 1)
    assert.equal(typeof auto.durationMs, 'number')
    t.diagnostic('auto threshold lastAuto: ' + JSON.stringify(auto))
    actor.ids = ids
  } finally { await actor.close() }
  const idx = openReadIndex(dir2)
  try {
    const count = idx.withSnapshot((view) => view.gam.listNodes({ limit: 100 }).total)
    assert.equal(count, 3)
  } finally { idx.close() }
  assert.equal(fs.readFileSync(path.join(dir2, 'engram-store.json'), 'utf8'), marker2Before, 'automatic checkpoints and actor writes must not rewrite the backend marker')
})

test('AUTO-WAL-02 held reader makes auto PASSIVE partial without failing writes; next write completes it', async (t) => {
  const dir = activeDir(t)
  const reader = openReadOnly(primaryDbPath(dir))
  reader.exec('BEGIN DEFERRED')
  const before = Number(reader.prepare('SELECT COUNT(*) AS n FROM gam_nodes').get().n)
  assert.equal(before, 0)
  const actor = await openWriteActor({ dataDir: dir, actor: 'auto-wal-reader', autoCheckpointBytes: 1, autoCheckpointFrames: 1_000_000 })
  try {
    const a = await actor.putNode({ granularity: 'atomic', statement: 'written while snapshot is held' })
    let st = await actor.stats()
    const first = st.autoCheckpoint.lastAuto
    assert.ok(first, 'auto checkpoint attempted after the write')
    assert.equal(first.mode, 'PASSIVE')
    assert.equal(first.ok, true)
    assert.equal(first.complete, false, 'a reader holding the old snapshot prevents a complete passive checkpoint')
    assert.ok(first.log > 0)
    assert.ok(first.checkpointed < first.log, JSON.stringify(first))
    assert.equal(Number(reader.prepare('SELECT COUNT(*) AS n FROM gam_nodes').get().n), 0, 'reader keeps its original snapshot')
    const readerFrames = createWalObserver(primaryDbPath(dir) + '-wal').observe()
    assert.ok(readerFrames.frames > 0, 'WAL remains present and is not truncated')
    reader.exec('COMMIT'); reader.close()
    const b = await actor.putNode({ granularity: 'atomic', statement: 'written after reader released' })
    st = await actor.stats()
    const second = st.autoCheckpoint.lastAuto
    assert.ok(second && second.at !== first.at)
    assert.equal(second.ok, true)
    assert.equal(second.complete, true, JSON.stringify(second))
    assert.equal(second.busy, 0)
    assert.ok(second.checkpointed >= second.log && second.log > 0)
    t.diagnostic('auto partial/full: ' + JSON.stringify([first, second]))
    const after = openReadOnly(primaryDbPath(dir))
    try { assert.equal(Number(after.prepare('SELECT COUNT(*) AS n FROM gam_nodes').get().n), 2) } finally { after.close() }
    assert.ok(a && b)
  } finally { await actor.close(); try { reader.close() } catch { /* already closed */ } }
})

test('AUTO-WAL-03 autoCheckpoint:false never checkpoints automatically; explicit thresholds still reported', async (t) => {
  const dir = activeDir(t)
  const actor = await openWriteActor({ dataDir: dir, actor: 'auto-wal-off', autoCheckpoint: false, autoCheckpointBytes: 1, autoCheckpointFrames: 1 })
  try {
    for (let i = 0; i < 3; i++) await actor.putNode({ granularity: 'atomic', statement: 'disabled auto node ' + i })
    const st = await actor.stats()
    assert.equal(st.autoCheckpoint.enabled, false)
    assert.equal(st.autoCheckpoint.lastAuto, null)
    assert.ok(st.autoCheckpoint.lastObservationError === null)
  } finally { await actor.close() }
})
