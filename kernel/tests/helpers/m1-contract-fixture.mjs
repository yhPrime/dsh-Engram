/**
 * m1-contract tests only: build a synthetic legacy data root using the REAL
 * old graph-store/page-store. No production persistence code is imported here.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openGraphStore } from '../../graph/graph-store.js'
import { openPageStore } from '../../event/page-store.js'
import { canonicalJson } from '../../event/event-log.js'

export function makeTempDataRoot(t, label = 'contract') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `engram-m1-${label}-`))
  if (t && typeof t.after === 'function') t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}

export function cleanupTempRoot(root) {
  if (!root || !path.resolve(root).startsWith(path.resolve(os.tmpdir()))) throw new Error('refusing to remove non-temp path')
  fs.rmSync(root, { recursive: true, force: true })
}

export function readJsonLines(file) {
  const text = fs.readFileSync(file, 'utf8')
  if (text === '') return []
  return text.replace(/\n$/u, '').split('\n').map((line) => JSON.parse(line))
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value)
}

/**
 * Builds a rich old-format fixture under <dataRoot>/gam: real two hash chains,
 * all roles / to.kinds, resolved true|false|null, pinned, multiple versions,
 * idempotent repeats and rejected conflict calls (rejections must not append).
 */
export function buildLegacyGraphFixture(dataRoot) {
  const gamRoot = path.join(dataRoot, 'gam')
  fs.mkdirSync(gamRoot, { recursive: true })
  let tick = 0
  const now = () => Date.UTC(2026, 11, 18, 12, 0, 0) + (tick++) * 1000
  const pages = openPageStore({ root: gamRoot, now })
  const pageA = pages.put({ text: '验收原文 A：中文、引号"x"与换行\n第二行', sessionId: 'fixture-session', seqFrom: 1, seqTo: 2, actor: 'user:fixture' })
  const pageB = pages.put({ text: '验收原文 B：另一页', sessionId: 'fixture-session', seqFrom: 3, seqTo: 4, actor: 'agent:fixture' })
  const knownEvents = new Set(['ev_ok_1', 'ev_ok_2'])
  const resolveRef = (ref) => (ref.kind === 'event' ? knownEvents.has(ref.id) : ref.kind === 'page' ? pages.has(ref.id) : false)
  let graph = openGraphStore({ root: gamRoot, now, resolveRef })
  const nodeIds = {}
  const edgeIds = {}
  const rawOk = {}
  const rejected = []
  function attempt(label, fn) {
    try { return fn() } catch (error) { rejected.push({ label, code: error.code || null, message: String(error.message || error) }); return null }
  }
  try {
    Object.assign(nodeIds, {
      theme: graph.putNode({ granularity: 'theme', kind: 'theme', title: '持久层验收主题', cSum: '主题摘要：单写、可验证、可回退', attributes: { themeKey: 'topic_persist' }, idempotencyKey: 'fixture-theme', actor: 'agent:fixture' }).nodeId,
    })
    Object.assign(nodeIds, { typeTheme: graph.putNode({ granularity: 'theme', kind: 'type', title: '类型主题（theme 粒度但 kind=type）', cSum: '类型摘要', attributes: { themeKey: 'topic_type' }, idempotencyKey: 'fixture-type-theme', actor: 'agent:fixture' }).nodeId })
    Object.assign(nodeIds, { fact: graph.putNode({ granularity: 'atomic', kind: 'fact', statement: '事实：先追加日志，再在同一事务更新读投影', sourceEventIds: ['ev_ok_1'], attributes: { confidence: 0.8, tags: ['m1', '持久层'], nested: { b: 2, a: 1 } }, validFrom: '2026-12-01T00:00:00.000Z', validTo: '2027-01-01T00:00:00.000Z', idempotencyKey: 'fixture-fact', actor: 'agent:fixture' }).nodeId })
    Object.assign(nodeIds, { pinned: graph.putNode({ granularity: 'atomic', kind: 'promise', statement: '承诺：只写单一主库，旧文本只读留证', pinned: true, attributes: { governance: { version: 1, level: 'stable' } }, idempotencyKey: 'fixture-pinned', actor: 'user:fixture' }).nodeId })
    const created = graph.putNode({ granularity: 'atomic', kind: 'decision', statement: '旧版结论', attributes: { revisionNote: 1 }, idempotencyKey: 'fixture-update-v1', actor: 'agent:fixture' })
    Object.assign(nodeIds, { updated: created.nodeId })
    rawOk.update = graph.putNode({ nodeId: created.nodeId, granularity: 'atomic', kind: 'decision', statement: '新版结论（v2）   ', attributes: { revisionNote: 2 }, idempotencyKey: 'fixture-update-v2', actor: 'agent:fixture' })
    rawOk.updateIdempotent = graph.putNode({ nodeId: created.nodeId, granularity: 'atomic', kind: 'decision', statement: '新版结论（v2）', attributes: { revisionNote: 2 }, idempotencyKey: 'fixture-update-v2', actor: 'agent:fixture' })
    Object.assign(nodeIds, { long: graph.putNode({ granularity: 'atomic', kind: 'fact', statement: '长'.repeat(4030), attributes: {}, idempotencyKey: 'fixture-long', actor: 'agent:fixture' }).nodeId })
    rawOk.factIdempotent = graph.putNode({ granularity: 'atomic', kind: 'fact', statement: '事实：先追加日志，再在同一事务更新读投影', sourceEventIds: ['ev_ok_1'], attributes: { confidence: 0.8, tags: ['m1', '持久层'], nested: { b: 2, a: 1 } }, validFrom: '2026-12-01T00:00:00.000Z', validTo: '2027-01-01T00:00:00.000Z', idempotencyKey: 'fixture-fact', actor: 'agent:fixture' })
    const beforeRejects = fs.statSync(path.join(gamRoot, 'graph', 'nodes.jsonl')).size
    attempt('conflict', () => graph.putNode({ granularity: 'atomic', kind: 'fact', statement: '同键不同内容', idempotencyKey: 'fixture-fact', actor: 'agent:fixture' }))
    attempt('missing-theme-title', () => graph.putNode({ granularity: 'theme', statement: '没有 title' }))
    attempt('missing-atomic-statement', () => graph.putNode({ granularity: 'atomic', title: '没有 statement' }))
    rejected[rejected.length - 1].sizeUnchanged = fs.statSync(path.join(gamRoot, 'graph', 'nodes.jsonl')).size === beforeRejects
    function link(key, input) {
      const out = graph.linkPointer(input)
      edgeIds[key] = out.edgeId
      return out
    }
    rawOk.themeToFact = link('themeToFact', { from: nodeIds.theme, to: { kind: 'node', id: nodeIds.fact }, role: 'theme', actor: 'agent:fixture' })
    rawOk.themeToTypeTheme = link('themeToTypeTheme', { from: nodeIds.theme, to: { kind: 'theme', id: nodeIds.typeTheme }, role: 'theme' })
    rawOk.themeToUpdated = link('themeToUpdated', { from: nodeIds.theme, to: { kind: 'node', id: nodeIds.updated }, role: 'cross' })
    rawOk.themeToPage = link('themeToPage', { from: nodeIds.theme, to: { kind: 'page', id: pageA.pageId }, role: 'source', confidence: 0.9, evidence: ['p1'], actor: 'agent:fixture' })
    rawOk.themeToEvent = link('themeToEvent', { from: nodeIds.theme, to: { kind: 'event', id: 'ev_ok_1' }, role: 'source', evidence: ['e1'] })
    rawOk.factToTheme = link('factToTheme', { from: nodeIds.fact, to: { kind: 'node', id: nodeIds.theme }, role: 'mention' })
    rawOk.factToMissingEvent = link('factToMissingEvent', { from: nodeIds.fact, to: { kind: 'event', id: 'ev_missing' }, role: 'mention' })
    rawOk.factToMissingPage = link('factToMissingPage', { from: nodeIds.fact, to: { kind: 'page', id: 'page_missing' }, role: 'source' })
    rawOk.factToPinned = link('factToPinned', { from: nodeIds.fact, to: { kind: 'node', id: nodeIds.pinned }, role: 'supports', confidence: 0.7, evidence: ['ev_ok_1'] })
    rawOk.factToUpdated = link('factToUpdated', { from: nodeIds.fact, to: { kind: 'node', id: nodeIds.updated }, role: 'contradicts', confidence: 0.4 })
    rawOk.pinnedToTheme = link('pinnedToTheme', { from: nodeIds.pinned, to: { kind: 'theme', id: nodeIds.theme }, role: 'causal' })
    rawOk.pinnedToPageB = link('pinnedToPageB', { from: nodeIds.pinned, to: { kind: 'page', id: pageB.pageId }, role: 'cross', confidence: 0, evidence: ['p2'] })
    rawOk.pinnedToEvent2 = link('pinnedToEvent2', { from: nodeIds.pinned, to: { kind: 'event', id: 'ev_ok_2' }, role: 'supports' })
    rawOk.pinnedToMissingNode = link('pinnedToMissingNode', { from: nodeIds.pinned, to: { kind: 'node', id: 'node_ffffffffffffffffffffffffffffffff' }, role: 'theme' })
    rawOk.updatedToPinned = link('updatedToPinned', { from: nodeIds.updated, to: { kind: 'node', id: nodeIds.pinned }, role: 'mention' })
    rawOk.updatedToTypeTheme = link('updatedToTypeTheme', { from: nodeIds.updated, to: { kind: 'theme', id: nodeIds.typeTheme }, role: 'causal', evidence: ['e1', 'e1', '', 'e2'] })
    rawOk.updatedToMissingEvent = link('updatedToMissingEvent', { from: nodeIds.updated, to: { kind: 'event', id: 'ev_missing' }, role: 'contradicts' })
    rawOk.duplicateEdge = graph.linkPointer({ from: nodeIds.theme, to: { kind: 'node', id: nodeIds.fact }, role: 'theme', actor: 'agent:fixture' })
    const beforePointerReject = fs.statSync(path.join(gamRoot, 'graph', 'pointers.jsonl')).size
    attempt('edge-from-missing', () => graph.linkPointer({ from: 'node_missing', to: { kind: 'node', id: nodeIds.fact }, role: 'theme' }))
    attempt('edge-bad-role', () => graph.linkPointer({ from: nodeIds.theme, to: { kind: 'event', id: 'ev_ok_1' }, role: 'bogus' }))
    attempt('edge-missing-to', () => graph.linkPointer({ from: nodeIds.theme, to: { kind: 'node', id: '' }, role: 'theme' }))
    rejected[rejected.length - 1].sizeUnchanged = fs.statSync(path.join(gamRoot, 'graph', 'pointers.jsonl')).size === beforePointerReject
  } finally {
    graph.close()
  }
  // Phase 2: reopen WITHOUT resolveRef. Event/page targets then record resolved=null,
  // while node/theme targets are still deterministically resolved by existence.
  graph = openGraphStore({ root: gamRoot, now })
  try {
    const nullable = graph.putNode({ granularity: 'atomic', kind: 'fact', statement: '没有 resolver 时，事件/页目标 resolved 应为 null', attributes: {}, idempotencyKey: 'fixture-null-resolver' })
    nodeIds.nullable = nullable.nodeId
    rawOk.nullEvent = graph.linkPointer({ from: nullable.nodeId, to: { kind: 'event', id: 'ev_unknown_null' }, role: 'source' })
    edgeIds.nullEvent = rawOk.nullEvent.edgeId
    rawOk.nullPage = graph.linkPointer({ from: nullable.nodeId, to: { kind: 'page', id: 'page_' + 'f'.repeat(64) }, role: 'mention' })
    edgeIds.nullPage = rawOk.nullPage.edgeId
    rawOk.nullToNode = graph.linkPointer({ from: nullable.nodeId, to: { kind: 'node', id: nodeIds.fact }, role: 'mention' })
    edgeIds.nullToNode = rawOk.nullToNode.edgeId
    rawOk.nullToMissingNode = graph.linkPointer({ from: nullable.nodeId, to: { kind: 'node', id: 'node_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' }, role: 'theme' })
    edgeIds.nullToMissingNode = rawOk.nullToMissingNode.edgeId
    for (const [id, node] of Object.entries(nodeIds)) rawOk[id] = graph.getNode(id)
    const rawNodes = readJsonLines(path.join(gamRoot, 'graph', 'nodes.jsonl'))
    const rawPointers = readJsonLines(path.join(gamRoot, 'graph', 'pointers.jsonl'))
    const currentNodes = Object.values(nodeIds).map((id) => clone(graph.getNode(id)))
    const histories = {}
    for (const id of Object.values(nodeIds)) histories[id] = clone(graph.nodeHistory(id))
    const outgoing = {}; const incoming = {}
    for (const id of Object.values(nodeIds)) outgoing[id] = clone(graph.outgoing(id))
    for (const id of [...Object.values(nodeIds), ...Object.values(edgeIds).map((edgeId) => graph.getEdge(edgeId)?.to?.id).filter(Boolean), pageA.pageId, pageB.pageId, 'ev_ok_1', 'ev_ok_2']) incoming[id] = clone(graph.incoming(id))
    const snapshot = {
      nodes: currentNodes,
      histories,
      allEdges: clone(graph.listEdges()),
      outgoing,
      incoming,
      unresolved: clone(graph.unresolved()),
      stats: clone(graph.stats()),
      verify: clone(graph.verify()),
      listNodes: clone(graph.listNodes({ limit: 10000 })),
      listNodesTheme: clone(graph.listNodes({ granularity: 'theme', limit: 10000 })),
      listNodesKindFact: clone(graph.listNodes({ kind: 'fact', limit: 10000 })),
    }
    const resolvedCounts = { true: 0, false: 0, null: 0 }
    for (const edge of rawPointers) resolvedCounts[edge.resolved === null ? 'null' : String(Boolean(edge.resolved))]++
    const roleCounts = {}; const toKindCounts = {}
    for (const edge of rawPointers) { roleCounts[edge.role] = (roleCounts[edge.role] || 0) + 1; toKindCounts[edge.to.kind] = (toKindCounts[edge.to.kind] || 0) + 1 }
    const pinnedCurrent = currentNodes.filter((node) => node.pinned === true).map((node) => node.nodeId)
    const themeCurrent = currentNodes.filter((node) => node.granularity === 'theme').map((node) => node.nodeId)
    return {
      dataRoot, gamRoot, pages: [pageA.pageId, pageB.pageId], eventIds: [...knownEvents],
      nodeIds, edgeIds, rawOk, rejected, rawNodes, rawPointers, snapshot,
      counts: {
        nodeRecords: rawNodes.length, currentNodes: currentNodes.length, pointerRecords: rawPointers.length,
        roles: roleCounts, toKinds: toKindCounts, resolved: resolvedCounts, pinnedCurrent, themeCurrent,
        listEdgesTotal: rawPointers.length, legacyUnresolved: snapshot.unresolved.length,
      },
      files: {
        nodes: path.join(gamRoot, 'graph', 'nodes.jsonl'),
        pointers: path.join(gamRoot, 'graph', 'pointers.jsonl'),
      },
    }
  } finally { graph.close() }
}

export function sha256File(file) {
  // Deferred import keeps this helper usable even if crypto is imported lazily.
  return import('node:crypto').then(({ default: crypto }) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'))
}

export function canonicalEqual(actual, expected) {
  return canonicalJson(actual) === canonicalJson(expected)
}
/**
 * Real old graph-store tie-order fixture: every write has the same timestamp.
 * Old listNodes keeps Map first-insertion order; updating an existing node must
 * NOT move it to the end. Used for M1 oracle parity of stable tie-break.
 */
export function buildTieOrderGraphFixture(dataRoot) {
  const gamRoot = path.join(dataRoot, 'gam')
  const graph = openGraphStore({ root: gamRoot, now: () => Date.UTC(2026, 11, 18, 13, 0, 0) })
  try {
    const a = graph.putNode({ granularity: 'atomic', kind: 'fact', statement: 'A：最早插入，之后被更新', idempotencyKey: 'tie-a-v1' })
    const b = graph.putNode({ granularity: 'atomic', kind: 'fact', statement: 'B：第二个插入', idempotencyKey: 'tie-b' })
    const c = graph.putNode({ granularity: 'theme', kind: 'theme', title: 'C：第三个插入（theme）', cSum: 'C', idempotencyKey: 'tie-c' })
    const d = graph.putNode({ granularity: 'atomic', kind: 'promise', statement: 'D：第四个插入', idempotencyKey: 'tie-d' })
    const a2 = graph.putNode({ nodeId: a.nodeId, granularity: 'atomic', kind: 'fact', statement: 'A：同一秒更新后的版本', idempotencyKey: 'tie-a-v2' })
    const snapshot = {
      ids: { a: a.nodeId, b: b.nodeId, c: c.nodeId, d: d.nodeId },
      versions: { a: a2.version, b: b.version, c: c.version, d: d.version },
      nodes: Object.values({ a: a.nodeId, b: b.nodeId, c: c.nodeId, d: d.nodeId }).map((id) => clone(graph.getNode(id))),
      listNodes: clone(graph.listNodes({ limit: 10000 })),
      listNodesAtomic: clone(graph.listNodes({ granularity: 'atomic', limit: 10000 })),
      listNodesTheme: clone(graph.listNodes({ granularity: 'theme', limit: 10000 })),
      listNodesKindFact: clone(graph.listNodes({ kind: 'fact', limit: 10000 })),
      listNodesPaged: [clone(graph.listNodes({ limit: 2, offset: 0 })), clone(graph.listNodes({ limit: 2, offset: 2 }))],
      historyA: clone(graph.nodeHistory(a.nodeId)),
    }
    return { dataRoot, gamRoot, snapshot, ids: snapshot.ids }
  } finally { graph.close() }
}
