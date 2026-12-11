/**
 * 图召回适配层（P4，计划书 §5）。
 *
 * 职责：只在 <dataDir>/gam/graph 有数据时用无锁只读句柄跑图检索，
 * 把原子节点映射回 exp_recall 的历史回执形状；图空、坏、无经验节点时返回 null，
 * 由 kernel/tools.js 落回既有排序路径。
 *
 * 读路径不写图、不写经验库；mark 与 usage 由 tools.js 在经验锁内完成。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'

import { openGraphStore } from '../graph/graph-store.js'
import { retrieveGraph, retrieveGraphWithModels } from './retriever.js'

function round4(value) {
  return Math.round(Number(value) * 10000) / 10000
}

export function graphRootOf(dataDir) {
  return path.join(String(dataDir || ''), 'gam')
}

export function hasGraphData(dataDir) {
  try {
    return existsSync(path.join(graphRootOf(dataDir), 'graph', 'nodes.jsonl'))
  } catch {
    return false
  }
}

function openReader(dataDir) {
  if (!hasGraphData(dataDir)) return null
  try {
    return openGraphStore({ root: graphRootOf(dataDir), lock: false })
  } catch {
    return null
  }
}

function experienceOfNode(node) {
  const attributes = node && node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
  const id = attributes.experienceId === undefined || attributes.experienceId === null
    ? ''
    : String(attributes.experienceId)
  if (id === '') return null
  return {
    id,
    intent: typeof attributes.intent === 'string' ? attributes.intent : '',
    action: typeof attributes.action === 'string' ? attributes.action : '',
    outcome: typeof attributes.outcome === 'string' ? attributes.outcome : undefined,
    G: Number.isFinite(Number(attributes.G)) ? Number(attributes.G) : 0,
    typeName: typeof attributes.typeName === 'string' ? attributes.typeName : undefined,
    family: typeof attributes.family === 'string' ? attributes.family : undefined,
    tags: Array.isArray(attributes.tags) ? attributes.tags : undefined,
  }
}

/**
 * 把 retrieveGraph 的节点结果转成 exp_recall 回执。
 * 只保留能映射到经验行的节点；一条都没有时返回 null（交给 legacy）。
 */
export function buildGraphPayload(result, options = {}) {
  const intent = String(options.intent || '')
  const limit = Math.max(1, Math.min(8, Math.trunc(Number(options.limit) || 3)))
  const candidates = []
  const seen = new Set()
  const hits = Array.isArray(result && result.candidates) ? result.candidates : []
  for (const hit of hits) {
    const row = experienceOfNode(hit.node)
    if (row === null || seen.has(row.id)) continue
    seen.add(row.id)
    const statement = typeof hit.node.statement === 'string' ? hit.node.statement : ''
    const action = row.action !== '' ? row.action : (typeof hit.node.title === 'string' ? hit.node.title : statement)
    candidates.push({
      action,
      advantage: row.G,
      support: 1,
      mean_similarity: round4(hit.score),
      ...(row.typeName === undefined ? {} : { typeName: row.typeName }),
      freshness: round4(hit.recency),
      evidence: [{
        ...row,
        similarity: round4(hit.score),
      }],
      graph: {
        nodeId: hit.nodeId,
        granularity: hit.node.granularity,
        score: round4(hit.score),
        depth: hit.depth,
        via: hit.via,
        roleFactor: round4(hit.roleFactor),
        confFactor: round4(hit.confFactor),
      },
    })
    if (candidates.length >= limit) break
  }
  if (candidates.length === 0) return null
  const top = candidates[0]
  return {
    intent,
    mode: 'graph',
    rankMode: 'graph',
    degenerate: false,
    weak: false,
    topSimilarity: top.mean_similarity,
    note: '图检索：主题锚定→一阶扩展→E_cross 下钻→β 时间/角色/置信度；只回原话对应的经验节点。',
    candidates,
    recent: [],
    consolidated: false,
    neighbor_count: hits.length,
    V: seen.size,
    graph: {
      stats: result.stats || null,
      rerank: options.rerank || 'none',
    },
  }
}

function runWithReader(dataDir, callback) {
  const graph = openReader(dataDir)
  if (graph === null) return null
  try {
    return callback(graph)
  } finally {
    try { graph.close() } catch { /* 只读句柄关失败不拖垮召回 */ }
  }
}

export function graphRecallSync(options = {}) {
  const dataDir = options.dataDir
  const intent = String(options.intent || '')
  return runWithReader(dataDir, (graph) => {
    const result = retrieveGraph({ graph, query: intent, now: options.now })
    return buildGraphPayload(result, { intent, limit: options.limit })
  })
}

export async function graphRecallWithModels(options = {}) {
  const dataDir = options.dataDir
  const intent = String(options.intent || '')
  const graph = openReader(dataDir)
  if (graph === null) return null
  try {
    const result = await retrieveGraphWithModels({ graph, query: intent, now: options.now, models: options.models })
    return buildGraphPayload(result, {
      intent,
      limit: options.limit,
      rerank: result.rerank === 'cross-encoder' ? 'cross-encoder' : (result.modelFallback === true ? 'fallback' : 'none'),
    })
  } catch {
    return null
  } finally {
    try { graph.close() } catch { /* 只读句柄关失败不拖垮召回 */ }
  }
}

export default graphRecallSync
