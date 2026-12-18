/**
 * M1 public-contract black-box tests: write actor serialization, durability,
 * idempotency, failure isolation, backpressure, close and writer ownership.
 * Only the public WriteActor methods and public read API are used.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { makeTempDataRoot } from './helpers/m1-contract-fixture.mjs'
import { setupSqliteDir, openActor, closeActor, actorPutNode, actorLink, openRead, closeRead, openRead as readOpen } from './helpers/m1-contract-api.mjs'

async function failureOf(fn) {
  let error = null
  try { await fn() } catch (caught) { error = caught }
  assert.ok(error, 'expected the call to reject, but it succeeded')
  return error
}
async function expectCode(fn, code) {
  const error = await failureOf(fn)
  assert.equal(error.code, code, `expected error code ${code}, got ${error.code}: ${error.message}`)
  return error
}
async function withRead(dataDir, fn) {
  const read = await openRead(dataDir)
  try { return await read.withSnapshot(fn) } finally { await closeRead(read) }
}
function directCounts(dataDir) {
  const db = new DatabaseSync(path.join(dataDir, 'engram.sqlite3'))
  try {
    const one = (sql, ...args) => db.prepare(sql).get(...args).n
    return {
      nodes: one('SELECT COUNT(*) AS n FROM gam_nodes'),
      versions: one('SELECT COUNT(*) AS n FROM gam_node_versions'),
      nodeLog: one("SELECT COUNT(*) AS n FROM gam_log WHERE stream='nodes'"),
      edgeLog: one("SELECT COUNT(*) AS n FROM gam_log WHERE stream='pointers'"),
      edges: one('SELECT COUNT(*) AS n FROM gam_edges'),
      feed: one('SELECT COUNT(*) AS n FROM change_feed'),
      audit: one('SELECT COUNT(*) AS n FROM audit_log'),
      protections: one('SELECT COUNT(*) AS n FROM protections'),
      activeProtections: one('SELECT COUNT(*) AS n FROM protections WHERE active=1'),
    }
  } finally { db.close() }
}

test('M1-C-ACTOR-01 put/link return shapes, idempotent retries, versions, conflicts and failure isolation', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-core'))
  const actor = await openActor(dataDir)
  let ghostEdgeId
  let e1EdgeId
  try {
    const firstInput = { granularity: 'atomic', kind: 'fact', statement: '  单写事务先追加日志  ', attributes: { b: 2, a: 1 }, sourceEventIds: ['ev:1'], idempotencyKey: 'actor-fact', actor: 'agent:contract' }
    const r1 = await actorPutNode(actor, firstInput)
    assert.equal(r1.version, 1)
    assert.equal(r1.created, true)
    assert.equal(r1.idempotent, false)
    assert.match(r1.nodeId, /^node_[0-9a-f]{32}$/u)
    assert.match(r1.hash, /^[0-9a-f]{64}$/u)
    const nodeId = r1.nodeId

    const r1again = await actorPutNode(actor, firstInput)
    assert.deepEqual(r1again, { nodeId, version: 1, created: false, idempotent: true }, 'same node/key/content must return old idempotent shape and append nothing')

    const conflictError = await expectCode(() => actorPutNode(actor, { ...firstInput, statement: '同键但内容不同' }), 'NODE_IDEMPOTENCY_CONFLICT')
    assert.match(String(conflictError.message), /actor-fact/u)
    // Rejected writes must not poison the queue or leave residue.
    let before = directCounts(dataDir)
    assert.deepEqual({ nodes: before.nodes, versions: before.versions, nodeLog: before.nodeLog, feed: before.feed, audit: before.audit }, { nodes: 1, versions: 1, nodeLog: 1, feed: 1, audit: 1 })

    await expectCode(() => actorPutNode(actor, { granularity: 'theme', kind: 'theme', statement: '缺 title' }), 'NODE_TITLE_REQUIRED')
    await expectCode(() => actorPutNode(actor, { granularity: 'bogus', kind: 'fact', statement: '非法粒度' }), 'NODE_GRANULARITY_INVALID')
    await expectCode(() => actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '   ' }), 'NODE_STATEMENT_REQUIRED')
    await expectCode(() => actorLink(actor, { from: 'node_missing', to: { kind: 'node', id: nodeId }, role: 'theme' }), 'POINTER_FROM_UNKNOWN')
    await expectCode(() => actorLink(actor, { from: nodeId, to: { kind: 'node', id: nodeId }, role: 'bogus' }), 'POINTER_ROLE_INVALID')
    await expectCode(() => actorLink(actor, { from: nodeId, to: { kind: 'bogus', id: nodeId }, role: 'theme' }), 'POINTER_KIND_INVALID')
    await expectCode(() => actorLink(actor, { from: nodeId, to: { kind: 'node', id: '' }, role: 'theme' }), 'POINTER_TO_REQUIRED')
    let after = directCounts(dataDir)
    assert.deepEqual(after, before, 'rejected commands must leave DB counters unchanged')

    // Same nodeId + same content but a different key is a real new version.
    const sameContentNewKey = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'fact', statement: '单写事务先追加日志', attributes: { a: 1, b: 2 }, sourceEventIds: ['ev:1'], idempotencyKey: 'actor-fact-second-key', actor: 'agent:contract' })
    assert.equal(sameContentNewKey.version, 2)
    assert.equal(sameContentNewKey.created, false)
    assert.equal(sameContentNewKey.idempotent, false)
    // Old-oracle semantics (graph-store.js:216-236) compare the incoming request
    // with the CURRENT materialized node. After v2 was written with a different
    // key, replaying the original v1 request is neither same-content+same-key nor
    // same-key+different-content: it is a real new revision (v3), not a conflict.
    const oldKeyReplay = await actorPutNode(actor, firstInput)
    assert.equal(oldKeyReplay.nodeId, nodeId)
    assert.equal(oldKeyReplay.version, 3)
    assert.equal(oldKeyReplay.created, false)
    assert.equal(oldKeyReplay.idempotent, false)
    assert.match(oldKeyReplay.hash, /^[0-9a-f]{64}$/u)
    // v3's current key is 'actor-fact' again; changing its content with that same
    // key must now conflict and leave zero residue.
    const countsBeforeConflict = directCounts(dataDir)
    await expectCode(() => actorPutNode(actor, { ...firstInput, statement: 'v3后同键改内容' }), 'NODE_IDEMPOTENCY_CONFLICT')
    assert.deepEqual(directCounts(dataDir), countsBeforeConflict)

    const b = await actorPutNode(actor, { granularity: 'atomic', kind: 'promise', statement: '目标 B', idempotencyKey: 'actor-b', actor: 'agent:contract' })
    const bId = b.nodeId
    const linkInput = { from: nodeId, to: { kind: 'node', id: bId }, role: 'theme', confidence: 0.75, evidence: ['e1', 'e1', '', 'e2'], actor: 'agent:contract' }
    const e1 = await actorLink(actor, linkInput)
    assert.equal(e1.created, true)
    e1EdgeId = e1.edgeId
    assert.equal(e1.idempotent, false)
    assert.equal(e1.resolved, true)
    assert.match(e1.edgeId, /^edge_[0-9a-f]{32}$/u)
    const countsAfterLink = directCounts(dataDir)
    assert.equal(countsAfterLink.edges, 1)
    assert.equal(countsAfterLink.edgeLog, 1)
    // Duplicate identity with later evidence/confidence/actor changes: no append, first fields stay.
    const e1dup = await actorLink(actor, { from: nodeId, to: { kind: 'node', id: bId }, role: 'theme', confidence: 0.1, evidence: ['later'], actor: 'model:other' })
    assert.deepEqual(e1dup, { edgeId: e1.edgeId, created: false, idempotent: true, resolved: true })
    assert.deepEqual(directCounts(dataDir), countsAfterLink)

    // Missing node target => resolved=false; later creation of the target must not rewrite history.
    const ghostId = 'node_' + '1'.repeat(32)
    const ghostEdge = await actorLink(actor, { from: nodeId, to: { kind: 'node', id: ghostId }, role: 'mention', actor: 'agent:contract' })
    assert.equal(ghostEdge.created, true)
    assert.equal(ghostEdge.resolved, false)
    ghostEdgeId = ghostEdge.edgeId
    await actorPutNode(actor, { nodeId: ghostId, granularity: 'atomic', kind: 'fact', statement: '目标后来出现', idempotencyKey: 'actor-ghost', actor: 'agent:contract' })
    const ghostDup = await actorLink(actor, { from: nodeId, to: { kind: 'node', id: ghostId }, role: 'mention' })
    assert.equal(ghostDup.created, false)
    assert.equal(ghostDup.resolved, false, 'existing edge keeps its original resolved value')
    // Event/page targets are unknown (null) without a resolver.
    const unknownEvt = await actorLink(actor, { from: nodeId, to: { kind: 'event', id: 'ev_unknown' }, role: 'source', actor: 'agent:contract' })
    assert.equal(unknownEvt.resolved, null)
    const unknownPage = await actorLink(actor, { from: nodeId, to: { kind: 'page', id: 'page_unknown' }, role: 'source' })
    assert.equal(unknownPage.resolved, null)
    // Failure after real writes still isolated.
    const countsBeforeBad = directCounts(dataDir)
    await expectCode(() => actorLink(actor, { from: 'node_nope', to: { kind: 'node', id: bId }, role: 'theme' }), 'POINTER_FROM_UNKNOWN')
    assert.deepEqual(directCounts(dataDir), countsBeforeBad)
  } finally { await closeActor(actor) }

  // Every accepted effect survives close and is visible to a fresh read connection.
  await withRead(dataDir, (snap) => {
    assert.equal(snap.gam.listNodes({ limit: 10000 }).total, 3)
    assert.equal(snap.gam.listEdges().total, 4)
    // Only the edge written against a then-missing target stays resolved=false,
    // even though that target node was created later in the same actor session.
    assert.deepEqual(snap.gam.unresolved().map((edge) => edge.edgeId), [ghostEdgeId])
    assert.equal(snap.gam.unresolved()[0].resolved, false)
    assert.equal(snap.gam.unknownResolved().length, 2, 'event/page null targets are unknown, not unresolved')
    assert.equal(snap.gam.verify().ok, true)
    const n = snap.gam.getNode(snap.gam.listNodes({ limit: 10000 }).items.find((item) => item.idempotencyKey === 'actor-fact').nodeId)
    assert.equal(n.version, 3)
    assert.equal(n.statement, '单写事务先追加日志')
    assert.equal(n.historyDepth, 3)
    assert.deepEqual(n.attributes, { a: 1, b: 2 })
    const history = snap.gam.nodeHistory(n.nodeId)
    assert.equal(history.length, 3)
    assert.deepEqual(history.map((h) => h.version), [1, 2, 3])
    assert.deepEqual(history.map((h) => h.seq), [1, 2, 3])
    assert.deepEqual(history.map((h) => h.idempotencyKey), ['actor-fact', 'actor-fact-second-key', 'actor-fact'])
    assert.equal(history[0].node.statement, '单写事务先追加日志')
    assert.deepEqual(history[0].node.attributes, { b: 2, a: 1 })
    const edge = snap.gam.getEdge(e1EdgeId)
    assert.equal(edge.role, 'theme')
    assert.equal(edge.confidence, 0.75)
    assert.deepEqual(edge.evidence, ['e1', 'e2'])
    assert.equal(edge.actor, 'agent:contract')
    assert.equal(edge.resolved, true)
  })
})

test('M1-C-ACTOR-02 concurrent duplicate requests and same-node writes serialize with exactly one side effect per accepted command', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-concurrency'))
  const actor = await openActor(dataDir, { queueLimit: 128 })
  try {
    const input = { granularity: 'atomic', kind: 'fact', statement: '并发幂等只写一次', attributes: { n: 1 }, idempotencyKey: 'same-request' }
    const same = await Promise.all(Array.from({ length: 12 }, () => actorPutNode(actor, input)))
    assert.equal(new Set(same.map((r) => r.nodeId)).size, 1)
    assert.equal(same.filter((r) => r.created === true).length, 1, 'exactly one caller creates')
    assert.equal(same.filter((r) => r.idempotent === true).length, 11, 'the other 11 are idempotent replays')
    assert.ok(same.every((r) => r.version === 1))
    const nid = same[0].nodeId
    assert.equal(directCounts(dataDir).nodeLog, 1)
    assert.equal(directCounts(dataDir).feed, 1)
    assert.equal(directCounts(dataDir).audit, 1)

    // 12 concurrent distinct revisions of the same nodeId must serialize 1..12, no lost updates.
    const versioned = await Promise.all(Array.from({ length: 12 }, (_, i) => actorPutNode(actor, {
      nodeId: nid, granularity: 'atomic', kind: 'fact', statement: '并发更新 #' + i, idempotencyKey: 'version-' + i, actor: 'agent:concurrent-' + i,
    })))
    assert.deepEqual(versioned.map((r) => r.version).sort((a, b) => a - b), Array.from({ length: 12 }, (_, i) => i + 2))
    assert.ok(versioned.every((r) => r.created === false && r.idempotent === false))

    // Concurrent unique nodes each get exactly one row.
    const unique = await Promise.all(Array.from({ length: 24 }, (_, i) => actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '独立节点 ' + i, idempotencyKey: 'unique-' + i })))
    assert.equal(new Set(unique.map((r) => r.nodeId)).size, 24)
    assert.ok(unique.every((r) => r.created === true && r.version === 1))
  } finally { await closeActor(actor) }
  const counts = directCounts(dataDir)
  assert.equal(counts.nodes, 25)
  assert.equal(counts.versions, 13 + 24)
  assert.equal(counts.nodeLog, 13 + 24)
  assert.equal(counts.feed, 13 + 24)
  assert.equal(counts.audit, 13 + 24)
  await withRead(dataDir, (snap) => {
    assert.equal(snap.gam.verify().ok, true)
    const target = snap.gam.listNodes({ kind: 'fact', limit: 10000 }).items.find((n) => n.idempotencyKey === 'version-11')
    assert.equal(target.version, 13, 'version 1 + twelve revisions')
    assert.equal(snap.gam.nodeHistory(target.nodeId).length, 13)
    assert.deepEqual(snap.gam.nodeHistory(target.nodeId).map((r) => r.version), Array.from({ length: 13 }, (_, i) => i + 1))
  })
})

test('M1-C-ACTOR-03 bounded interactive queue rejects with STORE_BUSY_QUEUE_FULL and continues serving', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-queue'))
  const actor = await openActor(dataDir, { queueLimit: 1 })
  try {
    const attempts = Array.from({ length: 20 }, (_, i) => Promise.resolve().then(() => actorPutNode(actor, {
      granularity: 'atomic', kind: 'fact', statement: '排队背压 ' + i, idempotencyKey: 'queue-' + i,
    })).then((value) => ({ ok: true, value }), (error) => ({ ok: false, code: error.code, message: String(error.message) })))
    const settled = await Promise.all(attempts)
    const rejected = settled.filter((r) => !r.ok)
    const accepted = settled.filter((r) => r.ok)
    assert.ok(rejected.length >= 1, 'a queueLimit=1 actor must reject overflow instead of building an unbounded queue')
    assert.ok(accepted.length >= 1, 'some commands must still be accepted')
    for (const r of rejected) assert.equal(r.code, 'STORE_BUSY_QUEUE_FULL', r.message)
    assert.equal(new Set(accepted.map((r) => r.value.nodeId)).size, accepted.length)
    // Rejected callers did not consume queue capacity permanently; actor stays healthy.
    const next = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '背压之后仍可写', idempotencyKey: 'queue-after' })
    assert.equal(next.created, true)
  } finally { await closeActor(actor) }
  const expected = directCounts(dataDir).nodes
  await withRead(dataDir, (snap) => {
    assert.equal(snap.gam.listNodes({ limit: 10000 }).total, expected)
    assert.equal(snap.gam.verify().ok, true)
  })
})

test('M1-C-ACTOR-04 close drains accepted commands, rejects new commands, is idempotent and releases the writer lock', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-close'))
  const actor = await openActor(dataDir, { queueLimit: 32 })
  let second = null
  try {
    // Second actor cannot acquire the writer lock while the first is alive.
    const locked = await failureOf(() => openActor(dataDir, { lockWaitMs: 0 }))
    assert.equal(locked.code, 'STORE_WRITER_LOCKED', locked.message)
    const pending = [actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '关闭前已接收 A', idempotencyKey: 'close-a' }), actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '关闭前已接收 B', idempotencyKey: 'close-b' })]
    const closePromise = actor.close()
    // close must reject newly submitted work, including submissions racing with close.
    const late = await Promise.all([
      failureOf(() => actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '关闭后不应写入', idempotencyKey: 'close-late-1' })),
      failureOf(() => actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '关闭后不应写入 2', idempotencyKey: 'close-late-2' })),
    ])
    assert.ok(late.every((e) => e.code === 'STORE_ACTOR_CLOSED'), late.map((e) => e.code + ':' + e.message).join(' | '))
    const drained = await Promise.all(pending)
    assert.equal(drained.length, 2)
    await closePromise
    await actor.close() // idempotent
    await actor.close()
    // After close the lock is released and a fresh actor can open and write.
    second = await openActor(dataDir, { lockWaitMs: 1000 })
    const after = await actorPutNode(second, { granularity: 'atomic', kind: 'fact', statement: '重开后写入', idempotencyKey: 'after-close' })
    assert.equal(after.created, true)
    await second.close()
    second = null
  } finally { await closeActor(second); await closeActor(actor) }
  await withRead(dataDir, (snap) => {
    assert.equal(snap.gam.listNodes({ limit: 10000 }).total, 3)
    assert.equal(snap.gam.verify().ok, true)
  })
  const direct = directCounts(dataDir)
  assert.equal(direct.feed, 3)
  assert.equal(direct.audit, 3)
  assert.equal(direct.nodes, 3)
  assert.ok(fs.existsSync(path.join(dataDir, 'engram.sqlite3')))
})

test('M1-C-ACTOR-05 putNode pin projection stays in the same transaction (create/keep/release/no-op/idempotent/failure)', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-pin'))
  const actor = await openActor(dataDir)
  const nodeId = 'node_' + 'a'.repeat(32)
  const readState = async () => await withRead(dataDir, (snap) => ({
    active: snap.protections.listActive('gam_node', { targetId: nodeId }),
    node: snap.gam.getNode(nodeId),
    history: snap.gam.nodeHistory(nodeId),
  }))
  try {
    // Failed pinned write before any pin exists must not create a protection.
    await expectCode(() => actorPutNode(actor, { granularity: 'bad', kind: 'fact', statement: '非法', pinned: true, idempotencyKey: 'pin-bad' }), 'NODE_GRANULARITY_INVALID')
    assert.equal(directCounts(dataDir).protections, 0)
    const p1 = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '承诺 v1', pinned: true, idempotencyKey: 'pin-v1', actor: 'user:owner' })
    assert.equal(p1.version, 1)
    let state = await readState()
    let active = state.active
    assert.equal(active.length, 1)
    assert.equal(active[0].target_kind, 'gam_node')
    assert.equal(active[0].target_id, nodeId)
    assert.equal(active[0].revision, 1)
    assert.equal(active[0].active, 1)
    assert.equal(active[0].pinned_by, 'user:owner')
    assert.equal(active[0].pin_reason, 'gam_node.pinned')
    assert.equal(active[0].pin_source, 'gam.putNode')
    assert.equal(active[0].pinned_at, active[0].created_at)
    assert.equal(active[0].pinned_at, state.node.updatedAt)
    assert.equal(state.node.pinned, true)

    // Idempotent replay adds nothing.
    const replay = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '承诺 v1', pinned: true, idempotencyKey: 'pin-v1', actor: 'user:owner' })
    assert.equal(replay.idempotent, true)
    assert.equal(directCounts(dataDir).protections, 1)

    // New real revision while already pinned keeps original pin row untouched.
    const p2 = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '承诺 v2 仍钉住', pinned: true, idempotencyKey: 'pin-v2', actor: 'model:other' })
    assert.equal(p2.version, 2)
    assert.equal(directCounts(dataDir).protections, 1)
    state = await readState()
    active = state.active
    assert.equal(active.length, 1)
    assert.equal(active[0].pinned_by, 'user:owner', 'existing active protection is not rewritten')
    assert.equal(active[0].pinned_at, active[0].created_at)

    // Unpin closes the active revision in place (kept, not deleted) and appends a
    // release snapshot; lead adjudication in M1出门核验记录 governs this projection.
    const p3 = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '承诺 v3 解除', pinned: false, idempotencyKey: 'pin-v3', actor: 'user:owner' })
    assert.equal(p3.version, 3)
    assert.equal(directCounts(dataDir).activeProtections, 0)
    assert.equal(directCounts(dataDir).protections, 2)
    state = await readState()
    assert.deepEqual(state.active, [])
    const db = new DatabaseSync(path.join(dataDir, 'engram.sqlite3'))
    try {
      const rows = db.prepare('SELECT * FROM protections WHERE target_kind=? AND target_id=? ORDER BY revision').all('gam_node', nodeId)
      assert.equal(rows.length, 2)
      // storage m00432 final semantics: the previously active rev1 row stays in
      // history but is deactivated in the same transaction (with release fields);
      // rev2 is the release snapshot. Neither row is deleted and only rev2 active=0.
      assert.equal(rows[0].active, 0)
      assert.equal(rows[0].released_by, 'user:owner')
      assert.equal(rows[0].release_reason, 'gam_node.unpinned')
      assert.equal(rows[0].released_at, rows[1].released_at)
      assert.equal(rows[0].pinned_by, 'user:owner', 'deactivation keeps original pin attribution')
      assert.equal(rows[1].revision, 2)
      assert.equal(rows[1].active, 0)
      assert.equal(rows[1].released_by, 'user:owner')
      assert.equal(rows[1].release_reason, 'gam_node.unpinned')
      assert.equal(rows[1].released_at, rows[1].created_at)
      assert.equal(rows[1].released_at, state.node.updatedAt)
    } finally { db.close() }
    assert.equal(state.node.pinned, false)

    // Another unpinned revision while already unpinned writes no further protection row.
    const p4 = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '承诺 v4 仍未钉', pinned: false, idempotencyKey: 'pin-v4' })
    assert.equal(p4.version, 4)
    assert.equal(directCounts(dataDir).protections, 2)

    // A failed pinned update is net zero; pin again creates revision 3 active.
    await expectCode(() => actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '   ', pinned: true, idempotencyKey: 'pin-bad-2' }), 'NODE_STATEMENT_REQUIRED')
    assert.equal(directCounts(dataDir).protections, 2)
    const p5 = await actorPutNode(actor, { nodeId, granularity: 'atomic', kind: 'promise', statement: '承诺 v5 再次钉住', pinned: true, idempotencyKey: 'pin-v5' })
    assert.equal(p5.version, 5)
    assert.equal(directCounts(dataDir).protections, 3)
    assert.equal(directCounts(dataDir).activeProtections, 1)
    state = await readState()
    active = state.active
    assert.equal(active.length, 1)
    assert.equal(active[0].revision, 3)
    assert.equal(active[0].pinned_by, 'system', 'missing actor defaults to system')
    assert.equal(active[0].pin_reason, 'gam_node.pinned')
    assert.equal(state.node.pinned, true)
    assert.equal(state.history.length, 5)
  } finally { await closeActor(actor) }
})

test('M1-C-ACTOR-06 actor requires sqlite marker, preserves its bytes, rejects missing/legacy markers without creating a db, and worker death rejects pending commands', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-marker'))
  // Lead m00806 / storage m00578: actor requires an already-active sqlite marker
  // (explicit migration/switch owns activation). It must preserve the marker byte-for-byte.
  const marker = path.join(dataDir, 'engram-store.json')
  const dbFile = path.join(dataDir, 'engram.sqlite3')
  const markerBefore = fs.readFileSync(marker)
  const sqliteState = JSON.parse(markerBefore.toString('utf8'))
  assert.equal(sqliteState.backend, 'sqlite')
  let actor = await openActor(dataDir)
  try {
    await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: 'actor 不重写 marker', idempotencyKey: 'marker-a' })
    assert.deepEqual(fs.readFileSync(marker), markerBefore, 'openWriteActor/putNode must not rewrite engram-store.json')
  } finally { await closeActor(actor) }
  // Negative gate: missing marker must reject with the typed backend-not-ready error
  // and must not create either the database or a marker as a side effect.
  const missingDir = await makeTempDataRoot(t, 'actor-missing-marker')
  const missingMarker = path.join(missingDir, 'engram-store.json')
  const missingDb = path.join(missingDir, 'engram.sqlite3')
  await expectCode(() => openActor(missingDir), 'STORE_BACKEND_NOT_READY')
  assert.equal(fs.existsSync(missingMarker), false, 'failed open must not create a marker')
  assert.equal(fs.existsSync(missingDb), false, 'failed open must not create a database')
  // Negative gate: a legacy marker is not silently upgraded in memory or on disk by opening an actor.
  const legacyDir = await makeTempDataRoot(t, 'actor-legacy-marker')
  const legacyMarker = path.join(legacyDir, 'engram-store.json')
  const legacyDb = path.join(legacyDir, 'engram.sqlite3')
  const legacyBytes = Buffer.from(JSON.stringify({ v: 1, backend: 'legacy', db: 'engram.sqlite3' }) + '\n', 'utf8')
  fs.writeFileSync(legacyMarker, legacyBytes)
  await expectCode(() => openActor(legacyDir), 'STORE_BACKEND_NOT_READY')
  assert.deepEqual(fs.readFileSync(legacyMarker), legacyBytes, 'failed open must not rewrite the legacy marker')
  assert.equal(fs.existsSync(legacyDb), false, 'failed open on legacy marker must not create a database')
  // Optional fault hook is only used if the public frozen API exposes allowTestHooks + a documented method.
  // Do not invent a backdoor: if unavailable, explicitly surface the unresolved test dependency.
  const probeActor = await openActor(dataDir, { allowTestHooks: true }).catch(() => null)
  if (!probeActor) { assert.fail('M1-C-ACTOR-06 dependency: openWriteActor rejected allowTestHooks=true; worker-death injection not testable through frozen public surface') }
  try {
    const hookNames = ['crashWorker', '__crashWorker', 'testCrashWorker', 'killWorker', '__testKillWorker']
    const hook = hookNames.find((name) => typeof probeActor[name] === 'function')
    if (!hook) assert.fail('M1-C-ACTOR-06 dependency: no documented public worker-death test hook found on actor; need crashWorker() or an injected worker fault hook to cover STORE_ACTOR_DEAD')
    const pending = probeActor.putNode({ granularity: 'atomic', kind: 'fact', statement: '死亡前任务', idempotencyKey: 'death-before' })
    const dying = Promise.resolve().then(() => probeActor[hook]())
    const [pendingResult] = await Promise.all([pending.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e })), dying.then((v) => ({ ok: true, v }), (e) => ({ ok: false, e }))])
    assert.equal(pendingResult.ok, false, 'a pending command must not be reported as committed when the writer worker dies')
    assert.equal(pendingResult.e.code, 'STORE_ACTOR_DEAD', `pending command must reject STORE_ACTOR_DEAD, got ${pendingResult.e.code}: ${pendingResult.e.message}`)
    const later = await failureOf(() => probeActor.putNode({ granularity: 'atomic', kind: 'fact', statement: '死亡后任务', idempotencyKey: 'death-after' }))
    assert.equal(later.code, 'STORE_ACTOR_DEAD', `post-death command must reject STORE_ACTOR_DEAD, got ${later.code}: ${later.message}`)
    // The dead writer must not have left the uncommitted command silently durable.
    assert.deepEqual(fs.readFileSync(marker), markerBefore, 'worker death must not alter the active sqlite marker')
    const checkDb = new DatabaseSync(dbFile)
    try {
      const rows = checkDb.prepare('SELECT idempotency_key FROM gam_nodes').all()
      assert.deepEqual(rows.map((row) => row.idempotency_key), ['marker-a'], 'the dead pending write must not remain durable')
      assert.equal(Number(checkDb.prepare('SELECT COUNT(*) AS n FROM change_feed').get().n), 1)
    } finally { checkDb.close() }
  } finally { await closeActor(probeActor) }
})
test('M1-C-ACTOR-08 generic request operations preserve command-level idempotency fallback/precedence and reject unsupported commands', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-request'))
  const actor = await openActor(dataDir)
  try {
    const cmdInput = { op: 'gam.putNode', payload: { granularity: 'atomic', kind: 'fact', statement: '命令级幂等键回退' }, idempotencyKey: 'cmd-level-key-1' }
    const first = await actor.request(cmdInput)
    assert.equal(first.created, true)
    assert.equal(first.idempotent, false)
    assert.equal(first.version, 1)
    const again = await actor.request(cmdInput)
    assert.deepEqual(again, { nodeId: first.nodeId, version: 1, created: false, idempotent: true })
    // Explicit payload idempotencyKey wins over the request-level fallback.
    const explicit = await actor.request({ op: 'gam.putNode', idempotencyKey: 'cmd-level-must-lose', payload: { granularity: 'atomic', kind: 'fact', statement: '负载自带键优先', idempotencyKey: 'payload-level-key-1' } })
    assert.equal(explicit.created, true)
    assert.equal(Number((await actor.stats()).schemaVersion), 1)
    for (const bad of [null, {}, { op: 'nope' }, { op: 'gam.deleteNode', payload: {} }]) {
      await assert.rejects(() => actor.request(bad), (error) => error.code === 'STORE_BAD_REQUEST')
    }
    await assert.rejects(() => actor.request({ op: 'gam.putNode', payload: [] }), (error) => error.code === 'STORE_BAD_REQUEST')
    await assert.rejects(() => actor.putNode(null), (error) => error.code === 'STORE_BAD_REQUEST')
    await assert.rejects(() => actor.linkPointer(null), (error) => error.code === 'STORE_BAD_REQUEST')
    const rawStats = await actor.request({ op: 'stats' })
    assert.equal(rawStats.open, true)
    assert.equal(Number(rawStats.schemaVersion), 1)
  } finally { await closeActor(actor) }
  const db = new DatabaseSync(path.join(dataDir, 'engram.sqlite3'))
  try {
    const rows = db.prepare('SELECT idempotency_key FROM gam_nodes ORDER BY idempotency_key').all()
    assert.deepEqual(rows.map((row) => row.idempotency_key), ['cmd-level-key-1', 'payload-level-key-1'])
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM change_feed').get().n), 2)
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n), 2)
  } finally { db.close() }
})
test('M1-C-ACTOR-07 optional resolveRef resolves only event/page on the main thread (sync/async), preserves first edge resolution and rejects resolver errors without residue', async (t) => {
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'actor-resolve'))
  const calls = []
  let flip = true
  const syncErr = new Error('contract resolver sync boom')
  syncErr.code = 'E_CONTRACT_RESOLVE_SYNC'
  const asyncErr = new Error('contract resolver async boom')
  asyncErr.code = 'E_CONTRACT_RESOLVE_ASYNC'
  const resolveRef = (to) => {
    calls.push({ ...to })
    if (to.kind === 'event') {
      if (to.id === 'evt_sync_boom') throw syncErr
      if (to.id === 'evt_async_boom') return Promise.reject(asyncErr)
      if (to.id === 'evt_flip') return flip
      return to.id === 'evt_yes'
    }
    if (to.kind === 'page') {
      // Deliberately asynchronous and delayed: actor must await the boolean.
      return new Promise((resolve) => setTimeout(() => resolve(to.id === 'page_yes'), 15))
    }
    throw new Error('resolveRef must only be consulted for event/page targets, got ' + to.kind)
  }
  const actor = await openActor(dataDir, { resolveRef })
  let sourceId; let targetId; let eTrueId; let duplicateId
  try {
    const source = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: 'resolver source', idempotencyKey: 'resolver-source' })
    sourceId = source.nodeId
    const eTrue = await actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_yes' }, role: 'source' })
    assert.equal(eTrue.created, true)
    assert.equal(eTrue.resolved, true, 'sync resolver true is persisted in edge')
    eTrueId = eTrue.edgeId
    assert.deepEqual(calls, [{ kind: 'event', id: 'evt_yes' }], 'only the public to={kind,id} pair is passed to resolveRef')
    const eFalse = await actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_no' }, role: 'source' })
    assert.equal(eFalse.resolved, false, 'resolver false is a definitive resolved=false, not unresolved')
    const callsBeforeAsync = calls.length
    const pTrue = await actorLink(actor, { from: source.nodeId, to: { kind: 'page', id: 'page_yes' }, role: 'source' })
    assert.equal(pTrue.resolved, true, 'delayed async resolver is awaited before commit')
    assert.equal(calls.length, callsBeforeAsync + 1)
    const pFalse = await actorLink(actor, { from: source.nodeId, to: { kind: 'page', id: 'page_no' }, role: 'source' })
    assert.equal(pFalse.resolved, false)
    const target = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: 'resolver existing node target', idempotencyKey: 'resolver-target' })
    targetId = target.nodeId
    const callsBeforeNode = calls.length
    const nodeLink = await actorLink(actor, { from: source.nodeId, to: { kind: 'node', id: target.nodeId }, role: 'mention' })
    assert.equal(nodeLink.resolved, true)
    assert.equal(calls.length, callsBeforeNode, 'node/theme existence is resolved from the DB, never via external resolveRef')
    // Same edge identity again after resolver truth flips: first resolved value wins and nothing is rewritten.
    const firstFlip = await actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_flip' }, role: 'mention' })
    assert.equal(firstFlip.resolved, true)
    duplicateId = firstFlip.edgeId
    flip = false
    const countsBeforeDup = directCounts(dataDir)
    const secondFlip = await actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_flip' }, role: 'mention' })
    assert.equal(secondFlip.created, false)
    assert.equal(secondFlip.resolved, true, 'duplicate identity keeps the first persisted resolved=true')
    assert.deepEqual(directCounts(dataDir), countsBeforeDup, 'duplicate link performs zero writes')
    // The raw actor.request path must also evaluate resolveRef before enqueuing.
    const viaRequest = await actor.request({ op: 'gam.linkPointer', payload: { from: source.nodeId, to: { kind: 'page', id: 'page_yes' }, role: 'mention' } })
    assert.equal(viaRequest.created, true)
    assert.equal(viaRequest.resolved, true, 'actor.request gam.linkPointer uses resolveRef as well')
    const nodeViaRequest = await actor.request({ op: 'gam.putNode', payload: { granularity: 'atomic', kind: 'fact', statement: 'request put', idempotencyKey: 'resolver-request-put' } })
    assert.equal(nodeViaRequest.created, true)
    // Resolver failures are rejected before commit and leave no row/feed/audit residue.
    const beforeSyncFailure = directCounts(dataDir)
    await assert.rejects(() => actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_sync_boom' }, role: 'source' }), (error) => { assert.equal(error, syncErr, 'synchronous resolver error is propagated unchanged'); return true })
    assert.deepEqual(directCounts(dataDir), beforeSyncFailure, 'sync resolver throw writes nothing')
    await assert.rejects(() => actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_async_boom' }, role: 'source' }), (error) => { assert.equal(error, asyncErr, 'asynchronous resolver rejection is propagated unchanged'); return true })
    assert.deepEqual(directCounts(dataDir), beforeSyncFailure, 'async resolver rejection writes nothing')
    // The actor remains usable after resolver errors.
    const afterErrors = await actorLink(actor, { from: source.nodeId, to: { kind: 'event', id: 'evt_yes' }, role: 'mention' })
    assert.equal(afterErrors.resolved, true)
    const stats = await actor.stats()
    assert.equal(stats.open, true)
    assert.equal(stats.actor, 'm1-contract-test')
    assert.equal(stats.actorId, 'm1-contract-test')
    assert.equal(stats.state, 'ready')
  } finally { await closeActor(actor) }
  await withRead(dataDir, (snap) => {
    assert.equal(snap.gam.getEdge(eTrueId).resolved, true)
    const evtEdges = snap.gam.outgoing(sourceId).filter((edge) => edge.to.kind === 'event')
    const yesEdges = evtEdges.filter((edge) => edge.to.id === 'evt_yes')
    assert.equal(yesEdges.length, 2, 'source evt_yes + mention evt_yes; no failed resolver rows')
    assert.ok(yesEdges.every((edge) => edge.resolved === true))
    const noEdge = evtEdges.find((edge) => edge.to.id === 'evt_no')
    assert.equal(noEdge.resolved, false, 'resolver false is definitively false, not null')
    assert.equal(evtEdges.some((edge) => edge.to.id === 'evt_sync_boom' || edge.to.id === 'evt_async_boom'), false)
    assert.equal(snap.gam.getEdge(duplicateId).resolved, true)
    assert.equal(snap.gam.getNode(targetId).version, 1)
    for (const pageEdge of snap.gam.incoming('page_yes')) assert.equal(pageEdge.resolved, true)
    assert.equal(snap.gam.incoming('page_no').length, 1)
    assert.equal(snap.gam.incoming('page_no')[0].resolved, false)
    assert.deepEqual(snap.gam.unresolved().map((edge) => edge.to.id).sort(), ['evt_no', 'page_no'], 'resolver false is resolved=false so legacy unresolved includes it') 
    assert.deepEqual(snap.gam.unknownResolved(), [], 'no null/unknown resolutions were produced by resolveRef true/false')
  })
})
