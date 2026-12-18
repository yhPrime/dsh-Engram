/**
 * M1 public-contract GAM parity tests.
 * - PARITY-01 dual-runs the SAME old graph-store inputs against the new actor using
 *   the real legacy module as oracle (no resolver: node/theme deterministic, event/page null).
 * - PARITY-02 checks stable insertion tie-order against a real old tie fixture.
 * - PARITY-03 is the offline legacy-import oracle check; it fails loudly with a typed
 *   dependency if the documented migrate-m1.js public migration entry is not implemented yet.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { openGraphStore } from '../graph/graph-store.js'
import { makeTempDataRoot, buildLegacyGraphFixture, buildTieOrderGraphFixture, sha256File } from './helpers/m1-contract-fixture.mjs'
import { setupSqliteDir, openActor, closeActor, actorPutNode, actorLink, openRead, closeRead, requireExport, dependencyError } from './helpers/m1-contract-api.mjs'

function errorOfSync(fn) { try { fn(); return null } catch (error) { return error } }
async function errorOfAsync(fn) { try { await fn(); return null } catch (error) { return error } }
function stripRecord(record) { const { ts, prev, hash, ...rest } = record; return rest }
function stripHistory(history) { return history.map(stripRecord) }
function stripEdges(edges) { return edges.map(stripRecord) }
function stripEdgePage(page) { return { total: page.total, items: stripEdges(page.items) } }
function sortedKeys(value) { return Object.keys(value).sort() }
function assertPutReturn(oldResult, newResult, label) {
  assert.deepEqual(sortedKeys(newResult), sortedKeys(oldResult), label + ': return keys must match old graph-store')
  assert.equal(newResult.nodeId, oldResult.nodeId, label + ': deterministic nodeId parity')
  assert.equal(newResult.version, oldResult.version, label + ': version parity')
  assert.equal(newResult.created, oldResult.created, label + ': created parity')
  assert.equal(newResult.idempotent, oldResult.idempotent, label + ': idempotent parity')
  if (oldResult.hash === undefined) assert.equal(newResult.hash, undefined, label + ': idempotent retry must not add hash')
  else { assert.match(oldResult.hash, /^[0-9a-f]{64}$/u); assert.match(newResult.hash, /^[0-9a-f]{64}$/u) }
}
async function bothPut(oldGraph, actor, input, label) {
  const oldResult = oldGraph.putNode(input)
  const newResult = await actorPutNode(actor, input)
  assertPutReturn(oldResult, newResult, label)
  return { oldResult, newResult }
}
async function bothPutReject(oldGraph, actor, input, expectedCode, label) {
  const oldError = errorOfSync(() => oldGraph.putNode(input))
  assert.ok(oldError, label + ': oracle must reject')
  assert.equal(oldError.code, expectedCode, label + ': oracle error code sanity')
  const newError = await errorOfAsync(() => actorPutNode(actor, input))
  assert.ok(newError, label + ': new actor must reject')
  assert.equal(newError.code, oldError.code, label + ': same old error code')
}
async function bothLink(oldGraph, actor, input, label) {
  const oldResult = oldGraph.linkPointer(input)
  const newResult = await actorLink(actor, input)
  assert.deepEqual(newResult, oldResult, label + ': link return shape and values')
  return { oldResult, newResult }
}
async function bothLinkReject(oldGraph, actor, input, expectedCode, label) {
  const oldError = errorOfSync(() => oldGraph.linkPointer(input))
  assert.ok(oldError, label + ': oracle must reject')
  assert.equal(oldError.code, expectedCode, label + ': oracle error code sanity')
  const newError = await errorOfAsync(() => actorLink(actor, input))
  assert.ok(newError, label + ': new actor must reject')
  assert.equal(newError.code, oldError.code, label + ': same old error code')
}

test('M1-C-PARITY-01 real old graph-store dual-run: put/link/idempotency/update/tri-state/list/query shapes match', async (t) => {
  // 1) The rich two-phase real legacy fixture is the frozen acceptance oracle for migration.
  const oracle = buildLegacyGraphFixture(makeTempDataRoot(t, 'legacy-oracle'))
  assert.deepEqual({ nodes: oracle.counts.nodeRecords, current: oracle.counts.currentNodes, edges: oracle.counts.pointerRecords }, { nodes: 8, current: 7, edges: 21 })
  assert.deepEqual(oracle.counts.resolved, { true: 14, false: 5, null: 2 }, 'oracle has all three resolved states')
  assert.deepEqual(oracle.counts.roles, { theme: 4, cross: 2, source: 4, mention: 5, supports: 2, contradicts: 2, causal: 2 })
  assert.deepEqual(oracle.counts.toKinds, { node: 9, theme: 3, page: 4, event: 5 })
  assert.equal(oracle.counts.pinnedCurrent.length, 1)
  assert.equal(oracle.counts.themeCurrent.length, 2, 'theme granularity includes kind=theme and kind=type')
  assert.equal(oracle.counts.legacyUnresolved, 5, 'legacy unresolved only means resolved===false, never null')
  assert.equal(oracle.rawNodes.length, 8)
  assert.equal(oracle.rawPointers.length, 21)
  assert.equal(oracle.snapshot.verify.ok, true)
  assert.equal(oracle.snapshot.stats.nodes, 7)
  assert.equal(oracle.snapshot.stats.edges, 21)
  assert.equal(oracle.snapshot.stats.unresolved, 5)
  assert.equal(oracle.snapshot.stats.nodeSeq, 8)
  assert.equal(oracle.snapshot.stats.pointerSeq, 21)
  assert.equal(oracle.snapshot.nodes.find((node) => node.nodeId === oracle.nodeIds.updated).version, 2)
  assert.equal(oracle.snapshot.nodes.find((node) => node.nodeId === oracle.nodeIds.updated).statement, '新版结论（v2）', 'trim happens before truncation/storage')
  assert.equal(oracle.snapshot.nodes.find((node) => node.nodeId === oracle.nodeIds.long).statement.length, 4000)
  assert.deepEqual(oracle.rawOk.factIdempotent, { nodeId: oracle.nodeIds.fact, version: 1, created: false, idempotent: true })
  assert.equal(oracle.rawOk.updateIdempotent.idempotent, true)
  assert.equal(oracle.rawOk.duplicateEdge.idempotent, true)
  assert.equal(oracle.snapshot.allEdges.total, 21)

  // 2) Dual-run the same inputs against the real old module and the new actor.
  const oldRoot = makeTempDataRoot(t, 'parity-old')
  const gamRoot = path.join(oldRoot, 'gam')
  fs.mkdirSync(gamRoot, { recursive: true })
  const base = Date.UTC(2026, 11, 18, 12, 0, 0)
  let tick = 0
  const oldGraph = openGraphStore({ root: gamRoot, now: () => base + (tick++) * 1000 })
  const newDir = await setupSqliteDir(makeTempDataRoot(t, 'parity-new'))
  const actor = await openActor(newDir)
  try {
    const themeInput = { granularity: 'theme', kind: 'theme', title: '  持久层对等主题  ', cSum: '主题摘要', attributes: { themeKey: 'parity_topic', nested: { b: 2, a: 1 } }, idempotencyKey: 'parity-theme', actor: 'agent:parity' }
    const theme = await bothPut(oldGraph, actor, themeInput, 'theme')
    const themeId = theme.oldResult.nodeId
    const factInput = { granularity: 'atomic', kind: 'fact', statement: '事实：同一输入新旧一致', sourceEventIds: ['ev:1'], attributes: { confidence: 0.8, tags: ['m1', 'parity'], nested: { b: 2, a: 1 } }, validFrom: '2026-12-01T00:00:00.000Z', validTo: '2027-01-01T00:00:00.000Z', idempotencyKey: 'parity-fact', actor: 'user:parity' }
    const fact = await bothPut(oldGraph, actor, factInput, 'fact')
    const factId = fact.oldResult.nodeId
    const pinned = await bothPut(oldGraph, actor, { granularity: 'atomic', kind: 'promise', statement: '承诺：钉住', pinned: true, attributes: { governance: { version: 1, level: 'stable' } }, idempotencyKey: 'parity-pin', actor: 'agent:parity' }, 'pinned')
    const pinnedId = pinned.oldResult.nodeId
    const created = await bothPut(oldGraph, actor, { granularity: 'atomic', kind: 'decision', statement: '旧版结论', attributes: { revisionNote: 1 }, idempotencyKey: 'parity-upd-v1', actor: 'agent:parity' }, 'update-v1')
    const updatedId = created.oldResult.nodeId
    await bothPut(oldGraph, actor, { nodeId: updatedId, granularity: 'atomic', kind: 'decision', statement: '新版结论（v2）   ', attributes: { revisionNote: 2 }, idempotencyKey: 'parity-upd-v2', actor: 'agent:parity' }, 'update-v2')
    const repeatUpdate = await bothPut(oldGraph, actor, { nodeId: updatedId, granularity: 'atomic', kind: 'decision', statement: '新版结论（v2）', attributes: { revisionNote: 2 }, idempotencyKey: 'parity-upd-v2', actor: 'agent:parity' }, 'update-v2-idempotent')
    assert.deepEqual(repeatUpdate.newResult, repeatUpdate.oldResult)
    assert.deepEqual(repeatUpdate.newResult, { nodeId: updatedId, version: 2, created: false, idempotent: true })
    const long = await bothPut(oldGraph, actor, { granularity: 'atomic', kind: 'fact', statement: '长'.repeat(4030), attributes: {}, idempotencyKey: 'parity-long', actor: 'agent:parity' }, 'long')
    assert.equal((await actorPutNode(actor, { idempotencyKey: 'parity-long', granularity: 'atomic', kind: 'fact', statement: '长'.repeat(4030), attributes: {} })).idempotent, true)
    await bothPut(oldGraph, actor, { granularity: 'theme', kind: 'type', title: '类型主题', cSum: '类型摘要', attributes: { themeKey: 'parity_type' }, idempotencyKey: 'parity-type', actor: 'agent:parity' }, 'type-theme')
    const typeThemeId = (await actorPutNode(actor, { granularity: 'theme', kind: 'type', title: '类型主题', cSum: '类型摘要', attributes: { themeKey: 'parity_type' }, idempotencyKey: 'parity-type', actor: 'agent:parity' })).nodeId
    // Idempotent retry must return the exact old shape without hash and append nothing.
    const factRetry = await bothPut(oldGraph, actor, factInput, 'fact-idempotent')
    assert.deepEqual(factRetry.newResult, { nodeId: factId, version: 1, created: false, idempotent: true })
    await bothPutReject(oldGraph, actor, { granularity: 'atomic', kind: 'fact', statement: '同键不同内容', idempotencyKey: 'parity-fact', actor: 'agent:parity' }, 'NODE_IDEMPOTENCY_CONFLICT', 'conflict')
    await bothPutReject(oldGraph, actor, { granularity: 'theme', kind: 'theme', statement: '缺 title' }, 'NODE_TITLE_REQUIRED', 'missing-title')
    await bothPutReject(oldGraph, actor, { granularity: 'atomic', kind: 'fact', title: '缺 statement' }, 'NODE_STATEMENT_REQUIRED', 'missing-statement')

    // Links: all roles/kinds except event/page resolution controlled by old resolver (absent => null).
    const eThemeFact = await bothLink(oldGraph, actor, { from: themeId, to: { kind: 'node', id: factId }, role: 'theme', actor: 'agent:parity' }, 'theme->fact')
    const eThemeType = await bothLink(oldGraph, actor, { from: themeId, to: { kind: 'theme', id: typeThemeId }, role: 'theme' }, 'theme->type-theme')
    const eFactTheme = await bothLink(oldGraph, actor, { from: factId, to: { kind: 'node', id: themeId }, role: 'mention' }, 'fact->theme')
    const eFactPinned = await bothLink(oldGraph, actor, { from: factId, to: { kind: 'node', id: pinnedId }, role: 'supports', confidence: 0.7, evidence: ['ev_ok_1', 'ev_ok_1', '', 'ev_ok_2'], actor: 'agent:parity' }, 'fact->pinned supports')
    const eThemeUpdated = await bothLink(oldGraph, actor, { from: themeId, to: { kind: 'node', id: updatedId }, role: 'cross' }, 'theme->updated')
    const eFactUpdated = await bothLink(oldGraph, actor, { from: factId, to: { kind: 'node', id: updatedId }, role: 'contradicts', confidence: 0.4 }, 'fact->updated')
    const ePinnedTheme = await bothLink(oldGraph, actor, { from: pinnedId, to: { kind: 'theme', id: themeId }, role: 'causal', evidence: ['e1', 'e1', '', 'e2'] }, 'pinned->theme')
    const ghostId = 'node_ffffffffffffffffffffffffffffffff'
    const ghostEdge = await bothLink(oldGraph, actor, { from: themeId, to: { kind: 'node', id: ghostId }, role: 'theme' }, 'ghost edge')
    assert.equal(ghostEdge.oldResult.resolved, false)
    assert.equal(ghostEdge.newResult.resolved, false)
    const eEvent = await bothLink(oldGraph, actor, { from: factId, to: { kind: 'event', id: 'ev_missing' }, role: 'source' }, 'event without resolver')
    assert.equal(eEvent.oldResult.resolved, null)
    assert.equal(eEvent.newResult.resolved, null)
    const ePage = await bothLink(oldGraph, actor, { from: pinnedId, to: { kind: 'page', id: 'page_' + 'f'.repeat(64) }, role: 'cross' }, 'page without resolver')
    assert.equal(ePage.oldResult.resolved, null)
    assert.equal(ePage.newResult.resolved, null)
    // Duplicate identity: keep first evidence/confidence/actor; return idempotent shape; no append.
    const dup = await bothLink(oldGraph, actor, { from: themeId, to: { kind: 'node', id: factId }, role: 'theme', actor: 'someone:else', confidence: 1, evidence: ['late'] }, 'duplicate edge')
    assert.deepEqual(dup.newResult, { edgeId: eThemeFact.oldResult.edgeId, created: false, idempotent: true, resolved: true })
    assert.deepEqual(dup.newResult, dup.oldResult)
    await bothLinkReject(oldGraph, actor, { from: 'node_missing', to: { kind: 'node', id: factId }, role: 'theme' }, 'POINTER_FROM_UNKNOWN', 'from missing')
    await bothLinkReject(oldGraph, actor, { from: themeId, to: { kind: 'event', id: 'ev_ok_1' }, role: 'bogus' }, 'POINTER_ROLE_INVALID', 'bad role')
    await bothLinkReject(oldGraph, actor, { from: themeId, to: { kind: 'node', id: '' }, role: 'theme' }, 'POINTER_TO_REQUIRED', 'missing target')
    // Target appearing later must not mutate the stored old resolved=false; a new identical link stays idempotent.
    const ghostCreated = await bothPut(oldGraph, actor, { nodeId: ghostId, granularity: 'atomic', kind: 'fact', statement: '后来出现的节点', idempotencyKey: 'parity-ghost-created', actor: 'agent:parity' }, 'create ghost later')
    assert.equal((await bothLink(oldGraph, actor, { from: themeId, to: { kind: 'node', id: ghostId }, role: 'theme' }, 'ghost edge after target appears')).newResult.resolved, false)
    const newGhostEdge = await bothLink(oldGraph, actor, { from: factId, to: { kind: 'node', id: ghostId }, role: 'supports' }, 'new edge to now-existing ghost')
    assert.equal(newGhostEdge.newResult.resolved, true)
    assert.equal(newGhostEdge.oldResult.resolved, true)
    const allIds = [themeId, factId, pinnedId, updatedId, long.oldResult.nodeId, typeThemeId, ghostId]
    assert.deepEqual(Object.keys(ghostCreated), ['oldResult', 'newResult'])
  } finally { oldGraph.close() }
  let oldNodes; let oldStats; let oldVerify; let oldAllEdges; let oldUnresolved; let oldUnknown; let oldHistories = {}; let oldOutgoing = {}; let oldIncoming = {}; let oldGetEdge = {}
  // Reopen the old store read-only-ish (normal open with no further writes) after actor closes.
  const reader = openGraphStore({ root: gamRoot, now: () => base })
  let newDirHasActorClosed = false
  try {
    const liveNodes = reader.listNodes({ limit: 10000 }).items
    oldNodes = new Map(liveNodes.map((node) => [node.nodeId, node]))
    oldStats = reader.stats()
    oldVerify = reader.verify()
    oldAllEdges = reader.listEdges()
    oldUnresolved = reader.unresolved()
    oldUnknown = oldAllEdges.items.filter((edge) => edge.resolved === null)
    for (const node of liveNodes) {
      oldHistories[node.nodeId] = reader.nodeHistory(node.nodeId)
      oldOutgoing[node.nodeId] = reader.outgoing(node.nodeId)
      oldIncoming[node.nodeId] = reader.incoming(node.nodeId)
    }
    for (const edge of oldAllEdges.items) { oldGetEdge[edge.edgeId] = reader.getEdge(edge.edgeId); oldIncoming[edge.to.id] = reader.incoming(edge.to.id) }
  } finally { reader.close() }
  await closeActor(actor)
  newDirHasActorClosed = true
  assert.equal(newDirHasActorClosed, true)

  // Align only the actor-written projection timestamp so materialized objects can be deep-equal to old oracle.
  const raw = new DatabaseSync(path.join(newDir, 'engram.sqlite3'))
  try {
    raw.exec('PRAGMA busy_timeout = 5000')
    raw.exec('BEGIN IMMEDIATE')
    const upd = raw.prepare('UPDATE gam_nodes SET ts=? WHERE node_id=?')
    for (const [id, node] of oldNodes) { assert.equal(upd.run(node.updatedAt, id).changes, 1, 'new actor must have node ' + id) }
    raw.exec('COMMIT')
  } finally { raw.close() }
  const read = await openRead(newDir)
  try {
    await read.withSnapshot((snap) => {
      const g = snap.gam
      for (const [id, oldNode] of oldNodes) {
        assert.deepEqual(g.getNode(id), oldNode, 'materialized node parity: ' + id)
        assert.equal(g.hasNode(id), true)
        assert.deepEqual(stripHistory(g.nodeHistory(id)), stripHistory(oldHistories[id]), 'raw put history semantics match: ' + id)
        assert.deepEqual(stripEdges(g.outgoing(id)), stripEdges(oldOutgoing[id]), 'outgoing parity: ' + id)
        if (!(id in oldIncoming)) oldIncoming[id] = []
        assert.deepEqual(stripEdges(g.incoming(id)), stripEdges(oldIncoming[id]), 'incoming parity: ' + id)
      }
      assert.deepEqual(g.nodeHistory('node_absent'), [])
      assert.deepEqual(g.outgoing('node_absent'), [])
      assert.deepEqual(g.incoming('absent_target'), [])
      assert.equal(g.getNode('node_absent'), null)
      assert.equal(g.getEdge('edge_absent'), null)
      // Legacy listNodes paging/order parity after aligning ts.
      for (const options of [{ limit: 10000 }, { granularity: 'atomic', limit: 10000 }, { granularity: 'theme', limit: 10000 }, { kind: 'fact', limit: 10000 }, { limit: 2, offset: 1 }, { limit: 3, offset: 3, granularity: 'atomic' }]) {
        assert.deepEqual(g.listNodes(options), readerListNodesOld(oldRoot, options), 'listNodes parity ' + JSON.stringify(options))
      }
      // Edge reads return raw old-shaped records; volatile ts/prev/hash differ only because actor clock differs.
      assert.equal(g.listEdges().total, oldAllEdges.total)
      assert.deepEqual(stripEdgePage(g.listEdges()), stripEdgePage(oldAllEdges), 'all edges raw record shape parity')
      for (const edge of oldAllEdges.items) {
        const got = g.getEdge(edge.edgeId)
        assert.notEqual(got, null)
        assert.deepEqual(stripRecord(got), stripRecord(oldGetEdge[edge.edgeId]), 'getEdge parity: ' + edge.edgeId)
        assert.match(got.hash, /^[0-9a-f]{64}$/u)
      }
      for (const [targetId, oldIncomingRows] of Object.entries(oldIncoming)) {
        assert.deepEqual(stripEdges(g.incoming(targetId)), stripEdges(oldIncomingRows), 'incoming target parity: ' + targetId)
      }
      assert.deepEqual(stripEdges(g.unresolved()), stripEdges(oldUnresolved), 'unresolved only resolved=false')
      assert.deepEqual(stripEdges(g.unknownResolved()), stripEdges(oldUnknown), 'unknownResolved only resolved IS NULL')
      assert.equal(g.getEdge('edge_absent'), null)
      const ns = g.stats()
      const { root: _or, dir: _od, ...oldStatRest } = oldStats
      const { root: nr, dir: nd, ...newStatRest } = ns
      assert.ok(nr === null || typeof nr === 'string')
      assert.ok(nd === null || typeof nd === 'string')
      assert.deepEqual(newStatRest, oldStatRest, 'stats numeric/seq fields parity')
      assert.deepEqual(Object.keys(ns).sort(), Object.keys(oldStats).sort(), 'stats field names parity')
      assert.deepEqual(g.verify(), oldVerify, 'verify result shape and counts parity')
      assert.equal(g.verify().ok, true)
      assert.equal(g.listEdges({ role: 'source' }).total, oldAllEdges.items.filter((edge) => edge.role === 'source').length)
      assert.equal(g.listEdges({ role: 'source' }).items.length, g.listEdges({ role: 'source' }).total)
    })
  } finally { await closeRead(read) }
})

/** Fresh old-store helper used only to call old listNodes oracle after writes have stopped. */
function readerListNodesOld(oldRoot, options) {
  const reader = openGraphStore({ root: path.join(oldRoot, 'gam'), now: () => Date.UTC(2026, 11, 18, 12, 0, 0) })
  try { return reader.listNodes(options) } finally { reader.close() }
}

test('M1-C-PARITY-02 same-second stable tie order matches real old tie fixture (first insertion, update does not move)', async (t) => {
  const fixture = buildTieOrderGraphFixture(makeTempDataRoot(t, 'parity-tie-oracle'))
  assert.equal(fixture.snapshot.versions.a, 2)
  assert.deepEqual(fixture.snapshot.listNodes.items.map((n) => n.nodeId), [fixture.ids.a, fixture.ids.b, fixture.ids.c, fixture.ids.d])
  const dataDir = await setupSqliteDir(makeTempDataRoot(t, 'parity-tie-new'))
  const actor = await openActor(dataDir)
  try {
    const a = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: 'A：最早插入，之后被更新', idempotencyKey: 'tie-a-v1' })
    assert.equal(a.nodeId, fixture.ids.a)
    const b = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: 'B：第二个插入', idempotencyKey: 'tie-b' })
    const c = await actorPutNode(actor, { granularity: 'theme', kind: 'theme', title: 'C：第三个插入（theme）', cSum: 'C', idempotencyKey: 'tie-c' })
    const d = await actorPutNode(actor, { granularity: 'atomic', kind: 'promise', statement: 'D：第四个插入', idempotencyKey: 'tie-d' })
    assert.deepEqual([a.nodeId, b.nodeId, c.nodeId, d.nodeId], [fixture.ids.a, fixture.ids.b, fixture.ids.c, fixture.ids.d])
    const a2 = await actorPutNode(actor, { nodeId: a.nodeId, granularity: 'atomic', kind: 'fact', statement: 'A：同一秒更新后的版本', idempotencyKey: 'tie-a-v2' })
    assert.equal(a2.version, 2)
  } finally { await closeActor(actor) }
  const raw = new DatabaseSync(path.join(dataDir, 'engram.sqlite3'))
  try { raw.exec("UPDATE gam_nodes SET ts='2026-12-18T13:00:00.000Z'"); raw.exec("UPDATE gam_node_versions SET ts='2026-12-18T13:00:00.000Z'") } finally { raw.close() }
  const read = await openRead(dataDir)
  try {
    await read.withSnapshot((snap) => {
      const g = snap.gam
      assert.deepEqual(g.listNodes({ limit: 10000 }), fixture.snapshot.listNodes)
      assert.deepEqual(g.listNodes({ granularity: 'atomic', limit: 10000 }), fixture.snapshot.listNodesAtomic)
      assert.deepEqual(g.listNodes({ granularity: 'theme', limit: 10000 }), fixture.snapshot.listNodesTheme)
      assert.deepEqual(g.listNodes({ kind: 'fact', limit: 10000 }), fixture.snapshot.listNodesKindFact)
      assert.deepEqual(g.listNodes({ limit: 2, offset: 0 }), fixture.snapshot.listNodesPaged[0])
      assert.deepEqual(g.listNodes({ limit: 2, offset: 2 }), fixture.snapshot.listNodesPaged[1])
      assert.deepEqual([g.getNode(fixture.ids.a).version, g.getNode(fixture.ids.b).version, g.getNode(fixture.ids.c).version, g.getNode(fixture.ids.d).version], [2, 1, 1, 1])
      for (const expected of fixture.snapshot.nodes) assert.deepEqual(g.getNode(expected.nodeId), expected, 'tied node object parity ' + expected.nodeId)
      assert.deepEqual(stripHistory(g.nodeHistory(fixture.ids.a)), stripHistory(fixture.snapshot.historyA), 'two history versions preserved; first insertion tie unaffected')
      // New named recent query is intentionally DESC ts, node_id ASC (not part of old listNodes parity).
      assert.deepEqual(g.listNodesRecent({ limit: 10 }).items.map((n) => n.nodeId), [...fixture.snapshot.nodes.map((n) => n.nodeId)].sort())
    })
  } finally { await closeRead(read) }
})

test('M1-C-PARITY-03 offline legacy import oracle: migrate-m1 public entry preserves raw chains/counts/resolved tri-state/pin/audit', async (t) => {
  let migrateMod = null
  try { migrateMod = await import('../persistence/migrate-m1.js') } catch (error) {
    if (error && error.code === 'ERR_MODULE_NOT_FOUND') throw dependencyError('M1 contract dependency missing: kernel/persistence/migrate-m1.js (legacy offline import) is not implemented yet')
    throw error
  }
  if (typeof migrateMod.runM1Migration !== 'function') throw dependencyError('M1 contract dependency: kernel/persistence/migrate-m1.js does not export runM1Migration')
  const fixture = buildLegacyGraphFixture(makeTempDataRoot(t, 'parity-import'))
  const beforeNodesHash = await sha256File(fixture.files.nodes)
  const beforePointersHash = await sha256File(fixture.files.pointers)
  const result = await migrateMod.runM1Migration({ dataDir: fixture.dataRoot })
  assert.ok(result !== undefined && result !== null, 'migration should return a report/result')
  const markers = await import('../persistence/paths.js')
  const marker = markers.readStoreState(fixture.dataRoot)
  assert.equal(marker.backend, 'sqlite', 'marker must switch only after successful migration')
  assert.equal(marker.db, 'engram.sqlite3')
  assert.equal(marker.schemaVersion, 1)
  assert.ok(typeof marker.generation === 'string' && marker.generation.length > 0)
  assert.equal(await sha256File(fixture.files.nodes), beforeNodesHash, 'old nodes.jsonl must stay byte-identical')
  assert.equal(await sha256File(fixture.files.pointers), beforePointersHash, 'old pointers.jsonl must stay byte-identical')
  const openReadIndex = await requireExport('read', 'openReadIndex')
  const read = await openReadIndex(fixture.dataRoot)
  try {
    await read.withSnapshot((snap) => {
      const g = snap.gam
      assert.equal(snap.asOfSeq, 0, 'baseline import is not change_feed writes; watermark starts at 0')
      for (const expected of fixture.snapshot.nodes) assert.deepEqual(g.getNode(expected.nodeId), expected, 'imported materialized node ' + expected.nodeId)
      for (const [id, history] of Object.entries(fixture.snapshot.histories)) assert.deepEqual(g.nodeHistory(id), history, 'imported raw node history exact: ' + id)
      assert.deepEqual(g.listNodes({ limit: 10000 }), fixture.snapshot.listNodes)
      assert.deepEqual(g.listNodes({ granularity: 'theme', limit: 10000 }), fixture.snapshot.listNodesTheme)
      assert.deepEqual(g.listNodes({ kind: 'fact', limit: 10000 }), fixture.snapshot.listNodesKindFact)
      assert.deepEqual(g.listEdges(), fixture.snapshot.allEdges, 'imported raw edge records exact, same chains/ts/prev/hash')
      for (const rawEdge of fixture.rawPointers) {
        assert.equal(g.getEdge(rawEdge.edgeId).resolved === null ? 'null' : String(g.getEdge(rawEdge.edgeId).resolved), rawEdge.resolved === null ? 'null' : String(rawEdge.resolved), 'resolved tri-state preserved for ' + rawEdge.edgeId)
        assert.deepEqual(g.getEdge(rawEdge.edgeId), rawEdge)
      }
      for (const [id, rows] of Object.entries(fixture.snapshot.outgoing)) assert.deepEqual(g.outgoing(id), rows, 'imported outgoing exact ' + id)
      for (const [id, rows] of Object.entries(fixture.snapshot.incoming)) assert.deepEqual(g.incoming(id), rows, 'imported incoming exact ' + id)
      assert.deepEqual(g.unresolved(), fixture.snapshot.unresolved, 'legacy unresolved only false (5), null edges excluded')
      assert.deepEqual(g.unknownResolved(), fixture.rawPointers.filter((edge) => edge.resolved === null), 'unknown resolved is null (2)')
      assert.equal(g.unresolved().length, 5)
      assert.equal(g.unknownResolved().length, 2)
      const ns = g.stats(); const { root: _or, dir: _od, ...oldStats } = fixture.snapshot.stats; const { root: _nr, dir: _nd, ...newStats } = ns
      assert.deepEqual(newStats, oldStats, 'imported stats counts/seq equal oracle')
      assert.deepEqual(g.verify(), fixture.snapshot.verify, 'two legacy hash chains verify after import')
      assert.equal(g.verify().ok, true)
      // Pin projection from legacy_node.pinned (all current pinned nodes; oracle has one).
      const active = snap.protections.listActive('gam_node')
      assert.equal(active.length, 1)
      assert.equal(active[0].target_id, fixture.nodeIds.pinned)
      assert.equal(active[0].pin_reason, 'legacy_node.pinned')
      assert.equal(active[0].pin_source, 'migration')
      assert.equal(active[0].pinned_at, fixture.snapshot.nodes.find((node) => node.nodeId === fixture.nodeIds.pinned).updatedAt)
      assert.equal(active[0].pinned_by, 'user:fixture')
      assert.equal(active[0].active, 1)
    })
  } finally { await read.close() }
  const raw = new DatabaseSync(path.join(fixture.dataRoot, 'engram.sqlite3'))
  try {
    const count = (sql) => Number(raw.prepare(sql).get().n)
    assert.equal(count("SELECT COUNT(*) AS n FROM gam_log WHERE stream='nodes'"), 8)
    assert.equal(count("SELECT COUNT(*) AS n FROM gam_log WHERE stream='pointers'"), 21)
    assert.equal(count('SELECT COUNT(*) AS n FROM change_feed'), 0, 'baseline import must not fabricate incremental feed rows')
    assert.ok(count('SELECT COUNT(*) AS n FROM audit_log') >= 1, 'migration writes an audit record')
    assert.equal(count("SELECT COUNT(*) AS n FROM protections WHERE target_kind='gam_node' AND active=1"), 1)
  } finally { raw.close() }
  // First new write after switch appends new log revisions without touching old tree; feed starts from 1.
  const actor = await openActor(fixture.dataRoot)
  try {
    const written = await actorPutNode(actor, { granularity: 'atomic', kind: 'fact', statement: '迁移后的新事实', idempotencyKey: 'post-import-new-fact', actor: 'agent:postimport' })
    assert.equal(written.version, 1)
    assert.equal(written.idempotent, false)
    const linked = await actorLink(actor, { from: written.nodeId, to: { kind: 'node', id: fixture.nodeIds.fact }, role: 'supports', actor: 'agent:postimport' })
    assert.equal(linked.created, true)
    assert.equal(linked.resolved, true)
  } finally { await closeActor(actor) }
  assert.equal(await sha256File(fixture.files.nodes), beforeNodesHash, 'post-import writes must not grow old nodes.jsonl')
  assert.equal(await sha256File(fixture.files.pointers), beforePointersHash, 'post-import writes must not grow old pointers.jsonl')
  const read2 = await openReadIndex(fixture.dataRoot)
  try {
    await read2.withSnapshot((snap) => {
      assert.equal(snap.asOfSeq, 2, 'one new node + one new edge are two incremental feed entries')
      assert.equal(snap.gam.stats().nodes, 8)
      assert.equal(snap.gam.stats().edges, 22)
      assert.equal(snap.gam.stats().nodeSeq, 9, 'new write continues old nodes stream seq')
      assert.equal(snap.gam.stats().pointerSeq, 22, 'new write continues old pointers stream seq')
      assert.deepEqual(snap.gam.unresolved(), fixture.snapshot.unresolved, 'old resolved=false edges are not recomputed by later writes or import')
      assert.equal(snap.gam.verify().ok, true)
    })
  } finally { await read2.close() }
})
