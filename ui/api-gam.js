/**
 * exp-ui — 记忆图谱（GAM）只读路由。
 *
 * /gam 只服务控制台展示：读 <dataDir>/gam/graph 下的 nodes/pointers，
 * 返回主题、原子、关系边与计数。不写库、不改内核、不做巩固。
 *
 * 图未建立（没有 nodes.jsonl）时返回 status="missing"；文件损坏时返回
 * status="corrupt" + message，让界面分开显示「未建图 / 空图 / 图损坏」。
 */

import { openGraphStore } from '../kernel/graph/graph-store.js'
import { graphRootOf, hasGraphData } from '../kernel/retrieval-graph/graph-recall.js'
import { resolveEngramDataDir, readEngineConfig } from '../kernel/settings.js'
import { json } from './api-core.js'

const NODE_LIMIT = 500
const EDGE_LIMIT = 2000
const CLIP = 600

const textOf = (value) => (value === null || value === undefined ? '' : String(value))
const clip = (value) => {
  const text = textOf(value)
  return text.length > CLIP ? text.slice(0, CLIP) + '…' : text
}
const timeOf = (node) => Date.parse(String(node.updatedAt || node.validFrom || '')) || 0

function shapeNode(node) {
  const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
  return {
    nodeId: node.nodeId,
    granularity: node.granularity,
    kind: textOf(node.kind),
    title: clip(node.title),
    statement: clip(node.statement),
    pinned: node.pinned === true,
    validFrom: node.validFrom || null,
    validTo: node.validTo || null,
    updatedAt: node.updatedAt || null,
    attributes: {
      experienceId: attributes.experienceId || null,
      pageId: attributes.pageId || null,
      sessionId: attributes.sessionId || null,
      intent: attributes.intent ? clip(attributes.intent) : null,
      action: attributes.action ? clip(attributes.action) : null,
      outcome: attributes.outcome || null,
      typeName: attributes.typeName || null,
      family: attributes.family || null,
      G: typeof attributes.G === 'number' ? attributes.G : null,
      tags: Array.isArray(attributes.tags) ? attributes.tags.slice(0, 8).map(textOf) : [],
    },
  }
}

function shapeEdge(edge) {
  const to = edge.to && typeof edge.to === 'object' ? edge.to : {}
  return {
    edgeId: edge.edgeId,
    from: textOf(edge.from),
    to: { kind: textOf(to.kind), id: textOf(to.id) },
    role: textOf(edge.role),
    confidence: typeof edge.confidence === 'number' ? edge.confidence : null,
    resolved: edge.resolved !== false,
    evidence: Array.isArray(edge.evidence) ? edge.evidence.length : 0,
    ts: edge.ts || null,
  }
}

function emptyCounts() {
  return { nodes: 0, themes: 0, atomics: 0, edges: 0, pointers: 0, unresolved: 0, pages: 0, events: 0 }
}

function configOf() {
  let saved = {}
  try { saved = readEngineConfig() || {} } catch { saved = {} }
  return {
    gamStore: saved.gamStore === true,
    consolidation: saved.consolidation === undefined ? null : saved.consolidation,
    autoRecord: saved.autoRecord === true,
  }
}

/** GET /gam：返回记忆图谱快照；永远 200，状态放在 status 字段。 */
export async function handleGam(ctx) {
  const { res, active } = ctx
  const dataDir = String((active.read && active.read().dataDir) || '').trim() || resolveEngramDataDir()
  const root = graphRootOf(dataDir)
  const generatedAt = new Date().toISOString()
  const config = configOf()
  const base = { dataDir, root, config, generatedAt }
  const reply = (payload) => json(res, 200, { ok: true, data: payload })

  if (!hasGraphData(dataDir)) {
    return reply({ ...base, status: 'missing', counts: emptyCounts(), themes: [], atomics: [], edges: [], roleCounts: {}, targetKindCounts: {} })
  }

  let store = null
  try {
    store = openGraphStore({ root, lock: false })
    const stats = store.stats()
    const themePage = store.listNodes({ granularity: 'theme', limit: NODE_LIMIT })
    const atomicPage = store.listNodes({ granularity: 'atomic', limit: NODE_LIMIT })
    const edgePage = store.listEdges({ limit: EDGE_LIMIT })
    const themes = (themePage.items || []).map(shapeNode).sort((left, right) => timeOf(right) - timeOf(left))
    const atomics = (atomicPage.items || []).map(shapeNode).sort((left, right) => timeOf(right) - timeOf(left))
    const edges = (edgePage.items || []).map(shapeEdge).sort((left, right) => (Date.parse(String(right.ts || '')) || 0) - (Date.parse(String(left.ts || '')) || 0))

    const roleCounts = {}
    const targetKindCounts = {}
    const pageIds = new Set()
    const eventIds = new Set()
    for (const edge of edges) {
      roleCounts[edge.role || 'other'] = (roleCounts[edge.role || 'other'] || 0) + 1
      targetKindCounts[edge.to.kind || 'other'] = (targetKindCounts[edge.to.kind || 'other'] || 0) + 1
      if (edge.to.kind === 'page') pageIds.add(edge.to.id)
      if (edge.to.kind === 'event') eventIds.add(edge.to.id)
    }

    const counts = {
      nodes: Number(stats.nodes) || 0,
      themes: Number(stats.themes) || 0,
      atomics: Number(stats.atomics) || 0,
      edges: Number(stats.edges) || 0,
      pointers: Number(stats.edges) || 0,
      unresolved: Number(stats.unresolved) || 0,
      pages: pageIds.size,
      events: eventIds.size,
    }
    return reply({
      ...base,
      status: counts.nodes > 0 ? 'ok' : 'empty',
      counts,
      themes,
      atomics,
      edges,
      roleCounts,
      targetKindCounts,
    })
  } catch (error) {
    return reply({
      ...base,
      status: 'corrupt',
      message: textOf(error && error.message ? error.message : error).slice(0, 500),
      counts: emptyCounts(),
      themes: [],
      atomics: [],
      edges: [],
      roleCounts: {},
      targetKindCounts: {},
    })
  } finally {
    if (store) {
      try { store.close() } catch { /* 关闭失败不影响只读结果 */ }
    }
  }
}
