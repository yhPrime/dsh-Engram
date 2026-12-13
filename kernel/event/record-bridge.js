/**
 * 记录桥（P1，计划书 §5）：把一条 engram_record 同步落成「事件 + 原文页 + 原子节点 + 指针」。
 *
 * 设计约束：
 *  - 只 append，不改已有经验库（老数据一条不动，回滚 = 关开关 / 删 <dataDir>/gam）；
 *  - 同步路径只做固定几笔写：页（内容寻址，重复文本零写）+ 事件 + 节点 + 2 条指针；
 *  - 进程内按 dataDir 复用句柄，避免每次写都扫一遍 nodes.jsonl（禁 O(N) 重算）；
 *  - 任何一笔图写入失败都不回滚经验写入，只记 warning——经验库仍是权威。
 */
import path from 'node:path'

import { canonicalJson, openEventLog } from './event-log.js'
import { openPageStore } from './page-store.js'
import { openGraphStore } from '../graph/graph-store.js'

const STATEMENT_LIMIT = 4000

function clip(value, limit) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  return text.length > limit ? text.slice(0, limit) : text
}

function nowIso(now) {
  return new Date(typeof now === 'function' ? now() : Date.now()).toISOString()
}

function summaryStatement(experience) {
  const intent = clip(experience && experience.intent, 1200)
  const action = clip(experience && experience.action, 2000)
  if (intent === '' && action === '') return 'engram_record: ' + clip(experience && experience.id, 120)
  if (intent === '') return action
  if (action === '') return intent
  return clip(intent + ' — ' + action, STATEMENT_LIMIT)
}

function nodeAttributes(experience, pageId) {
  const attributes = {
    experienceId: experience && experience.id ? String(experience.id) : null,
    intent: clip(experience && experience.intent, 1200),
    action: clip(experience && experience.action, 2000),
    outcome: experience && experience.outcome ? String(experience.outcome) : null,
    typeName: experience && experience.typeName ? String(experience.typeName) : null,
    family: experience && experience.family ? String(experience.family) : null,
    pageId,
  }
  if (Number.isFinite(Number(experience && experience.G))) attributes.G = Number(experience.G)
  if (experience && Array.isArray(experience.context) && experience.context.length > 0) {
    attributes.tags = experience.context.map((item) => String(item))
  }
  return attributes
}

/** 打开一个独立的 gam 存储（root 下同时含 events/、pages/、graph/）。 */
export function openGamStore(options = {}) {
  const root = path.resolve(String(options.dataDir || options.root || ''))
  if (root === path.resolve('')) {
    const error = new Error('gam store dataDir is required')
    error.code = 'GAM_NO_DATA_DIR'
    throw error
  }
  const gamRoot = options.root === root && /(?:^|[\\/])gam$/u.test(root) ? root : path.join(root, 'gam')
  let events = null
  let pages = null
  let graph = null
  try {
    pages = openPageStore({ root: gamRoot, now: options.now })
    events = openEventLog({ root: gamRoot, now: options.now, fsync: options.fsync })
    graph = openGraphStore({
      root: gamRoot,
      now: options.now,
      resolveRef: (ref) => {
        if (!ref || typeof ref !== 'object') return null
        if (ref.kind === 'page') return pages.has(ref.id)
        if (ref.kind === 'event') return events.get(ref.id) !== null
        return null
      },
    })
  } catch (error) {
    try { if (graph) graph.close() } catch { /* 已坏 */ }
    try { if (events) events.close() } catch { /* 已坏 */ }
    throw error
  }
  let closed = false

  function ensureOpen() {
    if (closed) {
      const error = new Error('gam store is closed')
      error.code = 'GAM_CLOSED'
      throw error
    }
  }

  /**
   * 追加一条 engram_record：原文页 → 事件 → 原子节点 → source 指针。
   * 返回 {pageId,eventId,eventSeq,nodeId,warnings}；图部分失败只进 warnings。
   */
  function appendRecord(input = {}) {
    ensureOpen()
    const args = input.args && typeof input.args === 'object' ? input.args : {}
    const experience = input.experience && typeof input.experience === 'object' ? input.experience : {}
    const warnings = []
    const text = canonicalJson(args)
    const page = pages.put({
      text,
      tokenCount: Math.ceil(Buffer.byteLength(text, 'utf8') / 4),
      sessionId: input.sessionId || null,
      actor: 'agent',
      createdAt: nowIso(options.now),
    })
    let nodeId = null
    let event = null
    try {
      event = events.append({
        kind: 'record',
        actor: { kind: 'agent', ...(input.sessionId ? { id: String(input.sessionId) } : {}) },
        session: input.sessionId ? { id: String(input.sessionId), ...(input.cwd ? { cwd: String(input.cwd) } : {}) } : null,
        turn: input.turn,
        source: { kind: 'tool', pageId: page.pageId, ...(input.sessionId ? { sessionId: String(input.sessionId) } : {}) },
        payload: {
          experienceId: experience.id ? String(experience.id) : null,
          typeName: experience.typeName ? String(experience.typeName) : null,
          family: experience.family ? String(experience.family) : null,
          outcome: experience.outcome ? String(experience.outcome) : null,
          pageId: page.pageId,
        },
      })
    } catch (error) {
      warnings.push({ step: 'event', message: String((error && error.message) || error) })
    }
    if (event !== null) {
      try {
        const node = graph.putNode({
          granularity: 'atomic',
          kind: 'experience',
          statement: summaryStatement(experience),
          attributes: nodeAttributes(experience, page.pageId),
          sourceEventIds: [event.id],
          idempotencyKey: 'engram_record:' + String(experience.id || event.id),
          actor: 'agent',
        })
        nodeId = node.nodeId
        for (const target of [
          { kind: 'event', id: event.id, label: 'event' },
          { kind: 'page', id: page.pageId, label: 'page' },
        ]) {
          try {
            graph.linkPointer({ from: nodeId, to: { kind: target.kind, id: target.id }, role: 'source', confidence: 1, actor: 'agent' })
          } catch (error) {
            warnings.push({ step: 'pointer:' + target.label, message: String((error && error.message) || error) })
          }
        }
      } catch (error) {
        warnings.push({ step: 'node', message: String((error && error.message) || error) })
      }
    }
    return {
      pageId: page.pageId,
      pageCreated: page.created === true,
      eventId: event === null ? null : event.id,
      eventSeq: event === null ? null : event.seq,
      nodeId,
      warnings,
    }
  }

  function verify() {
    ensureOpen()
    return { events: events.verify(), pages: pages.verify(), graph: graph.verify() }
  }

  function stats() {
    ensureOpen()
    return { root: gamRoot, events: events.stats(), pages: pages.stats(), graph: graph.stats() }
  }

  function readAll() {
    ensureOpen()
    return events.readAll()
  }

  function close() {
    if (closed) return
    closed = true
    for (const handle of [graph, events]) {
      try { if (handle) handle.close() } catch { /* 关闭失败不阻塞退出 */ }
    }
  }

  // P2/P3 运行期流水线复用同一组句柄：图有 writer.lock，另开一个会抢锁。
  return { root: gamRoot, appendRecord, readAll, verify, stats, close, graph, pages, events }
}

const shared = new Map()

/** 进程内复用：同一 dataDir 只开一次，避免每次写都重扫图文件。 */
export function getGamStore(dataDir) {
  const key = path.resolve(String(dataDir || ''))
  if (key === path.resolve('')) {
    const error = new Error('gam store dataDir is required')
    error.code = 'GAM_NO_DATA_DIR'
    throw error
  }
  let store = shared.get(key)
  if (!store) {
    store = openGamStore({ root: key })
    shared.set(key, store)
  }
  return store
}

export function closeGamStore(dataDir) {
  const key = path.resolve(String(dataDir || ''))
  const store = shared.get(key)
  if (!store) return false
  shared.delete(key)
  store.close()
  return true
}

export function closeAllGamStores() {
  for (const [key, store] of shared) {
    try { store.close() } catch { /* 关闭失败不阻塞退出 */ }
    shared.delete(key)
  }
}

export default openGamStore
