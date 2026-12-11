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
import { openPageStore } from '../event/page-store.js'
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

function openPages(dataDir) {
  const root = graphRootOf(dataDir)
  if (!existsSync(path.join(root, 'pages'))) return null
  try {
    return openPageStore({ root })
  } catch {
    return null
  }
}

function pageExcerpt(text, query, maxChars = 600) {
  const value = String(text || '').replace(/\s+/gu, ' ').trim()
  if (value === '') return ''
  const needle = String(query || '').trim().toLowerCase()
  let index = needle === '' ? -1 : value.toLowerCase().indexOf(needle)
  if (index < 0 && needle.length > 2) index = value.toLowerCase().indexOf(needle.slice(0, 2))
  const start = index > 120 ? index - 120 : 0
  const out = value.slice(start, start + maxChars)
  return (start > 0 ? '…' : '') + out + (start + maxChars < value.length ? '…' : '')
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
 * 经验节点 → candidates（保持原契约）；会话节点（无 experienceId）→ memories，
 * 只带摘要与原文摘录，不参与 mark/feedback。两类都为空时返回 null（交给 legacy）。
 */
export function buildGraphPayload(result, options = {}) {
  const intent = String(options.intent || '')
  const limit = Math.max(1, Math.min(8, Math.trunc(Number(options.limit) || 3)))
  const memoryLimit = Math.max(1, Math.min(5, Math.trunc(Number(options.memoryLimit) || 3)))
  const query = String(options.query || intent)
  const pages = options.pages || null
  const candidates = []
  const memories = []
  const seen = new Set()
  const seenMemories = new Set()
  const hits = Array.isArray(result && result.candidates) ? result.candidates : []
  for (const hit of hits) {
    const node = hit.node || {}
    const row = experienceOfNode(node)
    if (row !== null) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      if (candidates.length >= limit) continue
      const statement = typeof node.statement === 'string' ? node.statement : ''
      const action = row.action !== '' ? row.action : (typeof node.title === 'string' ? node.title : statement)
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
          granularity: node.granularity,
          score: round4(hit.score),
          depth: hit.depth,
          via: hit.via,
          roleFactor: round4(hit.roleFactor),
          confFactor: round4(hit.confFactor),
        },
      })
      continue
    }
    if (memories.length >= memoryLimit) continue
    const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
    const sessionId = attributes.sessionId === undefined || attributes.sessionId === null ? '' : String(attributes.sessionId)
    const pageId = attributes.pageId === undefined || attributes.pageId === null ? '' : String(attributes.pageId)
    if (sessionId === '' && pageId === '') continue
    if (seenMemories.has(hit.nodeId)) continue
    seenMemories.add(hit.nodeId)
    let page = null
    if (pageId !== '' && pages !== null && typeof pages.get === 'function') {
      try { page = pages.get(pageId) } catch { page = null }
    }
    const pageSession = page && page.sessionId !== undefined && page.sessionId !== null ? String(page.sessionId) : ''
    const finalSession = sessionId !== '' ? sessionId : pageSession
    const pageSeqFrom = page && Number.isFinite(Number(page.seqFrom)) ? Number(page.seqFrom) : null
    const pageSeqTo = page && Number.isFinite(Number(page.seqTo)) ? Number(page.seqTo) : null
    const attrSeqFrom = Number.isFinite(Number(attributes.startSeq)) ? Number(attributes.startSeq) : null
    const attrSeqTo = Number.isFinite(Number(attributes.endSeq)) ? Number(attributes.endSeq) : null
    const seqFrom = pageSeqFrom === null ? attrSeqFrom : pageSeqFrom
    const seqTo = pageSeqTo === null ? attrSeqTo : pageSeqTo
    const summary = String(node.statement || node.cSum || node.title || '').trim()
    const excerptNeedle = String(node.statement || node.cSum || node.title || query)
    const excerpt = page && typeof page.text === 'string' ? pageExcerpt(page.text, excerptNeedle) : ''
    memories.push({
      nodeId: hit.nodeId,
      granularity: node.granularity,
      kind: node.kind,
      summary: summary.slice(0, 500),
      score: round4(hit.score),
      ...(finalSession === '' ? {} : { sessionId: finalSession }),
      ...(pageId === '' ? {} : { pageId }),
      ...(page ? {
        excerpt,
        pageChars: page.text.length,
        ...(seqFrom === null ? {} : { seqFrom }),
        ...(seqTo === null ? {} : { seqTo }),
        ...(page.createdAt ? { createdAt: String(page.createdAt) } : {}),
      } : (pageId === '' ? {} : { raw_unavailable: true })),
    })
  }
  if (candidates.length === 0 && memories.length === 0) return null
  const topSimilarity = candidates.length > 0 ? candidates[0].mean_similarity : memories[0].score
  const hasMemories = memories.length > 0
  return {
    intent,
    mode: candidates.length === 0 ? 'graph-memory' : 'graph',
    rankMode: 'graph',
    degenerate: false,
    weak: false,
    topSimilarity,
    note: candidates.length > 0 && hasMemories
      ? '图检索：经验节点回 candidates；会话节点回 memories（主题/原子摘要+原文摘录），memories 不可 mark/feedback。'
      : hasMemories
        ? '图检索：只命中会话原文记忆（主题/原子），memories 给出摘要与原文摘录；本轮没有经验节点。'
        : '图检索：主题锚定→一阶扩展→E_cross 下钻→β 时间/角色/置信度；只回原话对应的经验节点。',
    candidates,
    ...(hasMemories ? { memories } : {}),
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
  let pages = null
  try { pages = openPages(dataDir) } catch { pages = null }
  try {
    return callback(graph, pages)
  } finally {
    try { graph.close() } catch { /* 只读句柄关失败不拖垮召回 */ }
  }
}

export function graphRecallSync(options = {}) {
  const dataDir = options.dataDir
  const intent = String(options.intent || '')
  return runWithReader(dataDir, (graph, pages) => {
    const result = retrieveGraph({ graph, query: intent, now: options.now })
    return buildGraphPayload(result, {
      intent,
      query: intent,
      limit: options.limit,
      memoryLimit: options.memoryLimit,
      pages,
    })
  })
}

export async function graphRecallWithModels(options = {}) {
  const dataDir = options.dataDir
  const intent = String(options.intent || '')
  const graph = openReader(dataDir)
  if (graph === null) return null
  let pages = null
  try { pages = openPages(dataDir) } catch { pages = null }
  try {
    const result = await retrieveGraphWithModels({ graph, query: intent, now: options.now, models: options.models })
    return buildGraphPayload(result, {
      intent,
      query: intent,
      limit: options.limit,
      memoryLimit: options.memoryLimit,
      pages,
      rerank: result.rerank === 'cross-encoder' ? 'cross-encoder' : (result.modelFallback === true ? 'fallback' : 'none'),
    })
  } catch {
    return null
  } finally {
    try { graph.close() } catch { /* 只读句柄关失败不拖垮召回 */ }
  }
}

export default graphRecallSync
