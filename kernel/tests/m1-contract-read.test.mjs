/**
 * M1 public-contract black-box tests for the read index: read-only boundary,
 * snapshot visibility/watermark consistency, rollback of user callback errors,
 * bounded new query names and SQLite query-plan/index coverage.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { makeTempDataRoot } from './helpers/m1-contract-fixture.mjs'
import { setupSqliteDir, openActor, closeActor, actorPutNode, actorLink, openRead, closeRead, requireExport, loadPersistence } from './helpers/m1-contract-api.mjs'

async function withRead(dataDir, fn) {
  const read = await openRead(dataDir)
  try { return await read.withSnapshot(fn) } finally { await closeRead(read) }
}
async function failureOf(fn) {
  let error = null
  try { await fn() } catch (caught) { error = caught }
  assert.ok(error, 'expected the call to fail')
  return error
}
function rawWriter(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'engram.sqlite3'))
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA foreign_keys = ON')
  return db
}
function feedMax(db) {
  return Number(db.prepare('SELECT COALESCE(MAX(seq), 0) AS m FROM change_feed').get().m)
}
/**
 * Simulate one additional committed/committable projection update on a raw writer.
 * This is used only to create a deterministic uncommitted writer overlap; normal
 * writes are always produced through the public actor.
 */
function stageRawRevision(db, nodeId, statement, ts) {
  const next = feedMax(db) + 1
  db.prepare('UPDATE gam_nodes SET statement=? WHERE node_id=?').run(statement, nodeId)
  db.prepare('INSERT INTO change_feed(seq,tx_id,entity_kind,entity_id,revision,op,actor_kind,actor_id,occurred_at,payload_hash,prev_hash,entry_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(next, 'tx_m1_contract_raw', 'gam_node', nodeId, 99, 'put', 'system', 'm1-contract-raw', ts, 'a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64))
  db.prepare("UPDATE store_clock SET value=?, updated_at=? WHERE name='change_feed_seq'").run(next, ts)
  return next
}

test('M1-C-READ-01 marker gate, status/watermark, only-synchronous snapshot, callback error propagation and read-only enforcement', async (t) => {
  // No marker: read index must refuse instead of auto-creating, migrating or guessing legacy text.
  const legacyDir = makeTempDataRoot(t, 'read-legacy')
  const openReadIndex = await requireExport('read', 'openReadIndex')
  const refused = await failureOf(() => openReadIndex(legacyDir))
  assert.ok(['STORE_NOT_SQLITE', 'STORE_STATE_INVALID'].includes(refused.code), `read index on legacy root must fail typed, got ${refused.code}: ${refused.message}`)
  assert.equal(fs.existsSync(path.join(legacyDir, 'engram.sqlite3')), false, 'opening a legacy root must not create a database')
  assert.equal(fs.existsSync(path.join(legacyDir, 'engram-store.json')), false, 'opening a legacy root must not create a marker')

  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'read-core'), { generation: 'read-gen-01' })
  const actor = await openActor(dataDir)
  let nodeId
  try {
    const r = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '初始已提交', idempotencyKey: 'read-core-node' })
    nodeId = r.nodeId
    await actorLink(actor, { from: nodeId, to: { kind: 'node', id: nodeId }, role: 'mention' })
  } finally { await closeActor(actor) }
  const raw = rawWriter(dataDir)
  try {
    assert.equal(feedMax(raw), 2)
    const read = await openRead(dataDir)
    try {
      const st = read.status()
      assert.equal(st.backend, 'sqlite')
      assert.equal(st.schemaVersion, 1)
      assert.equal(st.generation, 'read-gen-01')
      assert.equal(st.asOfSeq, 2)
      assert.equal(path.basename(st.dbPath), 'engram.sqlite3')

      // Successful sync callback returns its value; async callbacks are outside the contract.
      const value = await read.withSnapshot((snap) => { assert.equal(snap.asOfSeq, 2); assert.equal(snap.gam.getNode(nodeId).statement, '初始已提交'); return 'sync-result' })
      assert.equal(value, 'sync-result')
      const badAsync = await failureOf(() => read.withSnapshot(async () => 'too-late'))
      assert.ok(['STORE_BAD_REQUEST', 'STORE_READ_ONLY'].includes(badAsync.code) || /sync/i.test(String(badAsync.message)), `async snapshot callback must be rejected, got ${badAsync.code}: ${badAsync.message}`)

      // An exception thrown by user code propagates unchanged and rolls back the snapshot.
      const sentinel = new Error('contract callback sentinel')
      let caught = null
      try { await read.withSnapshot(() => { throw sentinel }) } catch (error) { caught = error }
      assert.equal(caught, sentinel, 'callback exception must be rethrown as the same object, not wrapped/replaced')
      await withRead(dataDir, (snap) => { assert.equal(snap.asOfSeq, 2); assert.equal(snap.gam.getNode(nodeId).statement, '初始已提交') }) // reader still usable after error rollback

      // Write in progress (not committed): an independent reader must not see it.
      raw.exec('BEGIN IMMEDIATE')
      let pendingSeq
      try {
        pendingSeq = stageRawRevision(raw, nodeId, '未提交的新文本', '2026-12-18T20:00:00.000Z')
        assert.equal(pendingSeq, 3)
        assert.equal(read.status().asOfSeq, 2, 'uncommitted feed row must not advance visible watermark')
        await withRead(dataDir, (snap) => {
          assert.equal(snap.asOfSeq, 2)
          assert.equal(snap.gam.getNode(nodeId).statement, '初始已提交', 'uncommitted projection update must stay invisible')
        })
        raw.exec('COMMIT')
      } catch (error) { try { raw.exec('ROLLBACK') } catch { /* ignore */ } throw error }
      assert.equal(read.status().asOfSeq, 3, 'new or latest status observes committed watermark')
      await withRead(dataDir, (snap) => {
        assert.equal(snap.asOfSeq, 3)
        assert.equal(snap.gam.getNode(nodeId).statement, '未提交的新文本')
      })

      // A snapshot stays pinned to its start even while a later revision commits concurrently.
      await read.withSnapshot((snap) => {
        assert.equal(snap.asOfSeq, 3)
        assert.equal(snap.gam.getNode(nodeId).statement, '未提交的新文本')
        raw.exec('BEGIN IMMEDIATE')
        try {
          const s = stageRawRevision(raw, nodeId, '快照期间的更新', '2026-12-18T20:01:00.000Z')
          assert.equal(s, 4)
          raw.exec('COMMIT')
        } catch (error) { try { raw.exec('ROLLBACK') } catch { /* ignore */ } throw error }
        // Same snapshot: repeated queries must still see the old version and old asOfSeq.
        assert.equal(snap.asOfSeq, 3)
        assert.equal(snap.gam.getNode(nodeId).statement, '未提交的新文本')
        assert.equal(snap.gam.getNode(nodeId).version, 1)
        assert.equal(snap.gam.getNode(nodeId).statement, '未提交的新文本')
        assert.equal(snap.gam.listNodes({ limit: 10000 }).total, 1)
      })
      await withRead(dataDir, (snap) => {
        assert.equal(snap.asOfSeq, 4)
        assert.equal(snap.gam.getNode(nodeId).statement, '快照期间的更新')
      })
    } finally { await closeRead(read) }

    // The dedicated read connection really is read-only (query_only=ON) and cannot be abused to write.
    const openReadOnly = await requireExport('driver', 'openReadOnly')
    const ro = openReadOnly(path.join(dataDir, 'engram.sqlite3'))
    try {
      assert.equal(Number(ro.prepare('PRAGMA query_only').get().query_only), 1)
      let error = null
      try { ro.prepare('UPDATE gam_nodes SET statement=? WHERE node_id=?').run('hacked', nodeId) } catch (caught) { error = caught }
      assert.ok(error, 'query_only read connection must reject UPDATE')
      assert.match(String(error.message), /readonly|read-only|query_only|attempt to write/i)
      assert.equal(ro.prepare('SELECT statement FROM gam_nodes WHERE node_id=?').get(nodeId).statement, '快照期间的更新')
    } finally { ro.close() }
  } finally { raw.close() }
})

test('M1-C-READ-02 pinned GAM compatibility queries and bounded new queries preserve filter/order/pagination contracts', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'read-queries'))
  const actor = await openActor(dataDir)
  let A, B, C, D, e1, e2, e3, e4, e5, e6
  try {
    A = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '节点 A', idempotencyKey: 'q-A' })
    B = await actorPutNode(actor, { granularity: 'atomic', kind: 'promise', statement: '节点 B 钉住', pinned: true, idempotencyKey: 'q-B' })
    C = await actorPutNode(actor, { granularity: 'theme', kind: 'theme', title: '主题 C', cSum: '汇总 C', idempotencyKey: 'q-C' })
    D = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '节点 D', idempotencyKey: 'q-D' })
    e1 = await actorLink(actor, { from: A.nodeId, to: { kind: 'node', id: B.nodeId }, role: 'theme', confidence: 0.8, evidence: ['a', 'b'] })
    e2 = await actorLink(actor, { from: A.nodeId, to: { kind: 'node', id: 'node_' + '2'.repeat(32) }, role: 'mention', confidence: 0.2 })
    e3 = await actorLink(actor, { from: A.nodeId, to: { kind: 'event', id: 'ev:1' }, role: 'source' })
    e4 = await actorLink(actor, { from: B.nodeId, to: { kind: 'node', id: A.nodeId }, role: 'supports' })
    e5 = await actorLink(actor, { from: A.nodeId, to: { kind: 'event', id: B.nodeId }, role: 'source' })
    e6 = await actorLink(actor, { from: C.nodeId, to: { kind: 'theme', id: C.nodeId }, role: 'theme' })
    assert.equal(e1.resolved, true); assert.equal(e2.resolved, false); assert.equal(e3.resolved, null); assert.equal(e4.resolved, true); assert.equal(e5.resolved, null); assert.equal(e6.resolved, true)
  } finally { await closeActor(actor) }
  const raw = rawWriter(dataDir)
  try {
    // Deterministic timestamps for ordered pagination tests (projection columns only).
    const setTs = raw.prepare('UPDATE gam_nodes SET ts=? WHERE node_id=?')
    setTs.run('2026-12-01T00:00:00.000Z', A.nodeId)
    setTs.run('2026-12-03T00:00:00.000Z', B.nodeId)
    setTs.run('2026-12-03T00:00:00.000Z', C.nodeId)
    setTs.run('2026-12-02T00:00:00.000Z', D.nodeId)
  } finally { raw.close() }
  const tieNode = [B.nodeId, C.nodeId].sort() // listNodesRecent tie-break is ts DESC, node_id ASC
  const recentAll = [...tieNode, D.nodeId, A.nodeId]
  const recentAtomic = [...tieNode.filter((id) => id === B.nodeId), D.nodeId, A.nodeId]
  const edgesAll = [e1.edgeId, e2.edgeId, e3.edgeId, e4.edgeId, e5.edgeId, e6.edgeId]
  await withRead(dataDir, (snap) => {
    const g = snap.gam
    // Legacy listNodes: updatedAt ASC; same-time tie keeps first insertion order (B was inserted before C).
    const oldAll = g.listNodes({ limit: 10000 })
    assert.equal(oldAll.total, 4)
    assert.deepEqual(oldAll.items.map((n) => n.nodeId), [A.nodeId, D.nodeId, B.nodeId, C.nodeId])
    assert.equal(g.listNodes().total, 4, 'default legacy limit 100')
    assert.deepEqual(g.listNodes({ granularity: 'theme' }).items.map((n) => n.nodeId), [C.nodeId])
    assert.deepEqual(g.listNodes({ kind: 'fact' }).items.map((n) => n.nodeId), [A.nodeId, D.nodeId])
    assert.deepEqual(g.listNodes({ granularity: 'atomic', kind: 'promise' }).items.map((n) => n.nodeId), [B.nodeId])
    assert.deepEqual(g.listNodes({ limit: 2, offset: 1, granularity: 'atomic' }).items.map((n) => n.nodeId), [D.nodeId, B.nodeId])
    assert.equal(g.listNodes({ limit: 2, offset: 1, granularity: 'atomic' }).total, 3)

    // New listNodesRecent: ts DESC, node_id ASC tie; bounded page shape {total,items}.
    const rec = g.listNodesRecent({ limit: 100 })
    assert.equal(rec.total, 4)
    assert.deepEqual(rec.items.map((n) => n.nodeId), recentAll)
    const page2 = g.listNodesRecent({ limit: 2, offset: 1 })
    assert.equal(page2.total, 4)
    assert.deepEqual(page2.items.map((n) => n.nodeId), recentAll.slice(1, 3))
    assert.deepEqual(g.listNodesRecent({ granularity: 'atomic', limit: 10 }).items.map((n) => n.nodeId), recentAtomic)
    assert.deepEqual(g.listNodesRecent({ kind: 'fact', limit: 10 }).items.map((n) => n.nodeId), [D.nodeId, A.nodeId])
    assert.deepEqual(g.listNodesRecent({ granularity: 'theme' }).items.map((n) => n.nodeId), [C.nodeId])
    assert.ok(g.listNodesRecent({ limit: 999999 }).items.length <= 1000)
    assert.deepEqual(g.listPinnedRecent({ limit: 10 }).items.map((n) => n.nodeId), [B.nodeId], 'pinned partial index only returns pinned nodes')
    assert.equal(g.listPinnedRecent({ limit: 10 }).total, 1)

    // Legacy listEdges: role-only filter, default limit 10000, first append seq ASC.
    assert.deepEqual(g.listEdges().items.map((e) => e.edgeId), edgesAll)
    assert.equal(g.listEdges().total, 6)
    assert.deepEqual(g.listEdges({ role: 'source' }).items.map((e) => e.edgeId), [e3.edgeId, e5.edgeId])
    assert.deepEqual(g.listEdges({ role: 'theme' }).items.map((e) => e.edgeId), [e1.edgeId, e6.edgeId])
    assert.equal(g.listEdges({ role: 'unknown-role' }).total, 0)
    // Legacy adjacency: only ids, seq ASC; new optional role/kind filters on same names.
    assert.deepEqual(g.outgoing(A.nodeId).map((e) => e.edgeId), [e1.edgeId, e2.edgeId, e3.edgeId, e5.edgeId])
    assert.deepEqual(g.outgoing(A.nodeId, { role: 'source' }).map((e) => e.edgeId), [e3.edgeId, e5.edgeId])
    assert.deepEqual(g.outgoing(B.nodeId).map((e) => e.edgeId), [e4.edgeId])
    assert.deepEqual(g.incoming(B.nodeId).map((e) => e.edgeId), [e1.edgeId, e5.edgeId], 'legacy incoming matches to.id regardless of kind')
    assert.deepEqual(g.incoming(B.nodeId, { kind: 'event' }).map((e) => e.edgeId), [e5.edgeId])
    assert.deepEqual(g.incoming(B.nodeId, { kind: 'node' }).map((e) => e.edgeId), [e1.edgeId])
    assert.deepEqual(g.incoming(B.nodeId, { kind: 'node', role: 'theme' }).map((e) => e.edgeId), [e1.edgeId])
    assert.deepEqual(g.incoming(B.nodeId, { role: 'source' }).map((e) => e.edgeId), [e5.edgeId])
    assert.deepEqual(g.outgoing('node_absent'), [])
    assert.deepEqual(g.incoming('absent_target'), [])
    assert.equal(g.getNode('node_absent'), null)
    assert.equal(g.getEdge('edge_absent'), null)
    assert.deepEqual(g.nodeHistory('node_absent'), [])
    assert.equal(g.hasNode(A.nodeId), true)
    assert.equal(g.hasNode('node_absent'), false)

    // resolved tri-state is never conflated.
    assert.deepEqual(g.unresolved().map((e) => e.edgeId), [e2.edgeId])
    assert.deepEqual(g.unknownResolved().map((e) => e.edgeId), [e3.edgeId, e5.edgeId])
    assert.deepEqual(g.unknownResolved({ limit: 1 }).map((e) => e.edgeId), [e3.edgeId])
    assert.deepEqual(g.unknownResolved({ limit: 1, offset: 1 }).map((e) => e.edgeId), [e5.edgeId])

    // New bounded edge page/query API; both frozen aliases must return the same shape/results.
    assert.equal(typeof g.queryEdgesPage, 'function')
    assert.equal(typeof g.listEdgesPage, 'function')
    const checkPage = (filter, expectedIds, expectedTotal = expectedIds.length) => {
      const q = g.queryEdgesPage(filter)
      assert.deepEqual(q.items.map((e) => e.edgeId), expectedIds, 'queryEdgesPage ' + JSON.stringify(filter))
      assert.equal(q.total, expectedTotal, 'total is all matching rows, not the page length: ' + JSON.stringify(filter))
      const alias = g.listEdgesPage(filter)
      assert.deepEqual(alias, q, 'listEdgesPage is an alias of queryEdgesPage for ' + JSON.stringify(filter))
    }
    checkPage({ limit: 100 }, edgesAll)
    checkPage({ from: A.nodeId, limit: 100 }, [e1.edgeId, e2.edgeId, e3.edgeId, e5.edgeId])
    checkPage({ toId: B.nodeId, limit: 100 }, [e1.edgeId, e5.edgeId])
    checkPage({ toId: B.nodeId, toKind: 'node', limit: 100 }, [e1.edgeId])
    checkPage({ toKind: 'event', limit: 100 }, [e3.edgeId, e5.edgeId])
    checkPage({ role: 'source', limit: 100 }, [e3.edgeId, e5.edgeId])
    checkPage({ from: A.nodeId, role: 'theme', limit: 100 }, [e1.edgeId])
    checkPage({ resolved: true, limit: 100 }, [e1.edgeId, e4.edgeId, e6.edgeId])
    checkPage({ resolved: false, limit: 100 }, [e2.edgeId])
    checkPage({ resolved: null, limit: 100 }, [e3.edgeId, e5.edgeId])
    checkPage({ resolved: false, role: 'theme', limit: 100 }, [])
    checkPage({ from: A.nodeId, resolved: null, limit: 100 }, [e3.edgeId, e5.edgeId])
    checkPage({ limit: 2, offset: 1 }, edgesAll.slice(1, 3), edgesAll.length)
    checkPage({ limit: 2, offset: 4 }, edgesAll.slice(4, 6), edgesAll.length)
    checkPage({ limit: 2, offset: 99 }, [], edgesAll.length)
    const defaultPage = g.queryEdgesPage()
    assert.equal(defaultPage.total, 6)
    assert.ok(defaultPage.items.length <= 1000)
  })
})

test('M1-C-READ-03 EXPLAIN QUERY PLAN: hot lookups use PK/leading indexes and partial indexes, no full table scan', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'read-plans'))
  const dbPath = path.join(dataDir, 'engram.sqlite3')
  const raw = rawWriter(dataDir)
  // Give the planner realistic statistics; the schema is empty but plans must already be index-driven.
  raw.exec('ANALYZE')
  const plans = new Map()
  const explain = (label, sql) => {
    const rows = raw.prepare('EXPLAIN QUERY PLAN ' + sql).all()
    const detail = rows.map((row) => row.detail).join(' | ')
    plans.set(label, detail)
    return detail
  }
  try {
    const getNode = explain('getNode', "SELECT * FROM gam_nodes WHERE node_id = 'node_x'")
    assert.match(getNode, /SEARCH gam_nodes USING (?:COVERING )?INDEX sqlite_autoindex_gam_nodes_1|SEARCH gam_nodes USING INTEGER PRIMARY KEY/i, getNode)
    assert.doesNotMatch(getNode, /SCAN gam_nodes/i)
    const getEdge = explain('getEdge', "SELECT * FROM gam_edges WHERE edge_id = 'edge_x'")
    assert.match(getEdge, /SEARCH gam_edges USING (?:COVERING )?INDEX sqlite_autoindex_gam_edges_1/i, getEdge)
    assert.doesNotMatch(getEdge, /SCAN gam_edges/i)
    const outgoing = explain('outgoing', "SELECT * FROM gam_edges WHERE from_node_id = 'node_x' ORDER BY log_seq ASC")
    assert.match(outgoing, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_from\b/i, outgoing)
    assert.doesNotMatch(outgoing, /SCAN gam_edges/i)
    const outgoingRole = explain('outgoing role', "SELECT * FROM gam_edges WHERE from_node_id = 'node_x' AND role = 'theme' ORDER BY log_seq ASC")
    assert.match(outgoingRole, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_from_role\b/i, outgoingRole)
    assert.doesNotMatch(outgoingRole, /SCAN gam_edges/i)
    const incoming = explain('incoming', "SELECT * FROM gam_edges WHERE to_id = 'target_x' ORDER BY log_seq ASC")
    assert.match(incoming, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_to\b/i, incoming)
    assert.doesNotMatch(incoming, /SCAN gam_edges/i)
    // Ordering indexes added for the M1 hot-path optimization must remove sorts for every edge filter shape.
    const incomingKind = explain('incoming kind', "SELECT * FROM gam_edges WHERE to_id = 'target_x' AND to_kind = 'event' ORDER BY log_seq ASC")
    assert.match(incomingKind, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_to_kind\b/i, incomingKind)
    assert.doesNotMatch(incomingKind, /SCAN gam_edges/i)
    const incomingRole = explain('incoming role', "SELECT * FROM gam_edges WHERE to_id = 'target_x' AND role = 'theme' ORDER BY log_seq ASC")
    assert.match(incomingRole, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_to_role\b/i, incomingRole)
    assert.doesNotMatch(incomingRole, /SCAN gam_edges/i)
    const incomingKindRole = explain('incoming kind+role', "SELECT * FROM gam_edges WHERE to_id = 'target_x' AND to_kind = 'event' AND role = 'source' ORDER BY log_seq ASC")
    assert.match(incomingKindRole, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_to_kind_role\b/i, incomingKindRole)
    assert.doesNotMatch(incomingKindRole, /SCAN gam_edges/i)
    const roleLog = explain('listEdges role', "SELECT * FROM gam_edges WHERE role = 'source' ORDER BY log_seq ASC")
    assert.match(roleLog, /SEARCH gam_edges USING (?:COVERING )?INDEX idx_gam_edges_role_log\b/i, roleLog)
    assert.doesNotMatch(roleLog, /SCAN gam_edges/i)
    const unresolved = explain('unresolved', 'SELECT * FROM gam_edges WHERE resolved = 0 ORDER BY log_seq ASC')
    // SQLite describes a partial-index ordered scan as SCAN ... USING INDEX; it is an index scan, not a table scan.
    assert.match(unresolved, /(?:SEARCH|SCAN) gam_edges USING (?:COVERING )?INDEX idx_gam_edges_unresolved/i, unresolved)
    assert.doesNotMatch(unresolved, /SCAN gam_edges(?! USING)/i)
    const unknown = explain('unknownResolved', 'SELECT * FROM gam_edges WHERE resolved IS NULL ORDER BY log_seq ASC')
    assert.match(unknown, /(?:SEARCH|SCAN) gam_edges USING (?:COVERING )?INDEX idx_gam_edges_unknown_resolved/i, unknown)
    assert.doesNotMatch(unknown, /SCAN gam_edges(?! USING)/i)
    const recentAtomic = explain('listNodesRecent', "SELECT * FROM gam_nodes WHERE granularity = 'atomic' ORDER BY ts DESC, node_id ASC LIMIT 100")
    assert.match(recentAtomic, /SEARCH gam_nodes USING (?:COVERING )?INDEX idx_gam_nodes_granularity_kind_ts/i, recentAtomic)
    assert.doesNotMatch(recentAtomic, /SCAN gam_nodes/i)
    const recentKind = explain('listNodesRecent kind', "SELECT * FROM gam_nodes WHERE kind = 'fact' ORDER BY ts DESC, node_id ASC LIMIT 100")
    assert.match(recentKind, /SEARCH gam_nodes USING (?:COVERING )?INDEX idx_gam_nodes_kind_ts/i, recentKind)
    const recentAll = explain('listNodesRecent all', 'SELECT * FROM gam_nodes ORDER BY ts DESC, node_id ASC LIMIT 100')
    assert.match(recentAll, /SCAN gam_nodes USING (?:COVERING )?INDEX idx_gam_nodes_ts/i, recentAll)
    assert.doesNotMatch(recentAll, /SCAN gam_nodes(?! USING)/i)
    const pinned = explain('listPinnedRecent', 'SELECT * FROM gam_nodes WHERE pinned = 1 ORDER BY ts DESC, node_id ASC LIMIT 100')
    assert.match(pinned, /(?:SEARCH|SCAN) gam_nodes USING (?:COVERING )?INDEX idx_gam_nodes_pinned_ts/i, pinned)
    assert.doesNotMatch(pinned, /SCAN gam_nodes(?! USING)/i)
    const history = explain('nodeHistory', "SELECT * FROM gam_node_versions WHERE node_id = 'node_x' ORDER BY version ASC")
    assert.match(history, /SEARCH gam_node_versions USING (?:COVERING )?INDEX sqlite_autoindex_gam_node_versions_1/i, history)
    const logStream = explain('gam_log stream', 'SELECT * FROM gam_log WHERE stream = ? ORDER BY seq ASC')
    assert.match(logStream, /SEARCH gam_log USING (?:COVERING )?INDEX sqlite_autoindex_gam_log_1/i, logStream)
    const protActive = explain('protections active', "SELECT * FROM protections WHERE target_kind = 'gam_node' AND active = 1")
    assert.match(protActive, /SEARCH protections USING (?:COVERING )?INDEX idx_protections_lookup/i, protActive)
    // Edge lookups/pages promised by the optimized repository are ordered by their indexes, never by a sort.
    const EDGE_ORDERED_PLANS = new Set(['outgoing', 'outgoing role', 'incoming', 'incoming kind', 'incoming role', 'incoming kind+role', 'listEdges role', 'unresolved', 'unknownResolved'])
    // Record plans in assertion data for failure triage without printing huge logs during normal runs.
    for (const [label, detail] of plans) {
      // Every edge hot-path query must consume an already-ordered index: no TEMP B-TREE.
      // (Node recent/pinned plans are deliberately not held to that promise here; see individual plans above.)
      if (EDGE_ORDERED_PLANS.has(label)) assert.doesNotMatch(detail, /USE TEMP B-TREE/i, `${label} unexpectedly requires a TEMP B-TREE: ${detail}`)
      const isFullTableScan = /^SCAN (gam_nodes|gam_edges|gam_node_versions)( |$)/i.test(detail) && !/USING (?:COVERING )?INDEX/i.test(detail)
      assert.ok(!isFullTableScan, `${label} unexpectedly full-scanned: ${detail}`)
    }
  } finally { raw.close() }
})
