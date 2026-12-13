/**
 * P5 双跑（计划书 §7）：同一批历史查询分别走 legacy 排序与图检索，比较 top-3 命中与延迟。
 * 只读库、不 mark；用于副本演练，不直接切主。
 */
import { performance } from 'node:perf_hooks'

import { buildTools } from '../tools.js'
import { readStore } from '../store.js'

function toolsFor(config) {
  const built = buildTools((definition) => definition, config)
  return (name) => {
    const tool = built.find((item) => item.name === name)
    if (tool === undefined) throw new Error('missing tool: ' + name)
    return tool
  }
}

function topIds(payload, limit) {
  const candidates = payload && Array.isArray(payload.candidates) ? payload.candidates : []
  const ids = []
  for (const candidate of candidates) {
    const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : []
    const id = evidence.length > 0 && evidence[0] && evidence[0].id ? String(evidence[0].id) : ''
    if (id !== '') ids.push(id)
    if (ids.length >= limit) break
  }
  return ids
}

function p95(values) {
  if (values.length === 0) return null
  const sorted = values.slice().sort((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]
}

function mean(values) {
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

/** 从经验库自动生成历史查询（intent 作为 query，经验 id 作为期望命中）。 */
export function makeQueries(options = {}) {
  const store = options.store || readStore(String(options.dataDir || ''))
  const limit = Math.max(1, Math.min(Number(options.limit) || 100, 1000))
  const seen = new Set()
  const queries = []
  for (const experience of store && Array.isArray(store.experiences) ? store.experiences : []) {
    const id = experience && experience.id ? String(experience.id) : ''
    const query = experience && experience.intent ? String(experience.intent).trim() : ''
    if (id === '' || query === '' || seen.has(query)) continue
    seen.add(query)
    queries.push({ query, expectedId: id })
    if (queries.length >= limit) break
  }
  return queries
}

/**
 * 同一 dataDir 上跑两组：legacyRanking=true 与 graphRetrieval=true。
 * 返回 legacy/graph 的 top-3 命中、P95 与回归清单。
 */
export function runDualRun(options = {}) {
  const dataDir = String(options.dataDir || '')
  const limit = Math.max(1, Math.min(Number(options.limit) || 3, 10))
  const queries = Array.isArray(options.queries) ? options.queries : []
  if (dataDir.trim() === '') {
    const error = new Error('runDualRun needs dataDir')
    error.code = 'DUAL_RUN_NO_DATA_DIR'
    throw error
  }
  if (queries.length === 0) {
    const error = new Error('runDualRun needs queries')
    error.code = 'DUAL_RUN_NO_QUERIES'
    throw error
  }
  const common = { dataDir, slimRecall: false, usageLog: false, autoRecord: false, readOnly: true }
  const legacyTool = toolsFor({ ...common, legacyRanking: true, graphRetrieval: false })('engram_recall')
  const graphTool = toolsFor({ ...common, legacyRanking: false, graphRetrieval: true })('engram_recall')
  const runOne = (tool, item) => {
    const started = performance.now()
    const payload = tool.execute({ intent: item.query, limit, detail: true })
    const elapsed = performance.now() - started
    if (payload && typeof payload.then === 'function') throw new Error('dual-run recall must be synchronous; disable gamRerank')
    const ids = topIds(payload, limit)
    return { ids, hit: ids.includes(String(item.expectedId)), elapsed }
  }
  const legacy = []
  const graph = []
  const regressions = []
  for (const item of queries) {
    const left = runOne(legacyTool, item)
    const right = runOne(graphTool, item)
    legacy.push({ ...left, query: item.query, expectedId: String(item.expectedId) })
    graph.push({ ...right, query: item.query, expectedId: String(item.expectedId), mode: 'graph' })
    if (left.hit && !right.hit) regressions.push({ query: item.query, expectedId: String(item.expectedId), legacy: left.ids, graph: right.ids })
  }
  return {
    ok: regressions.length === 0,
    dataDir,
    queries: queries.length,
    limit,
    legacy: {
      hits: legacy.filter((item) => item.hit).length,
      top3: legacy.filter((item) => item.hit).length / queries.length,
      p95Ms: p95(legacy.map((item) => item.elapsed)),
      meanMs: mean(legacy.map((item) => item.elapsed)),
      misses: legacy.filter((item) => !item.hit).map((item) => ({ query: item.query, expectedId: item.expectedId, ids: item.ids })),
    },
    graph: {
      hits: graph.filter((item) => item.hit).length,
      top3: graph.filter((item) => item.hit).length / queries.length,
      p95Ms: p95(graph.map((item) => item.elapsed)),
      meanMs: mean(graph.map((item) => item.elapsed)),
      misses: graph.filter((item) => !item.hit).map((item) => ({ query: item.query, expectedId: item.expectedId, ids: item.ids })),
    },
    regressions,
  }
}