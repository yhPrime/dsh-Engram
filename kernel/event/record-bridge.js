/**
 * 记录桥（P1，计划书 §5）：把一条 engram_record 同步落成「事件 + 原文页 + 原子节点 + 指针」。
 *
 * 设计约束：
 *  - 只 append，不改已有经验库（老数据一条不动，回滚 = 关开关 / 删 <dataDir>/gam）；
 *  - 同步路径只做固定几笔写：页（内容寻址，重复文本零写）+ 事件 + 节点 + 2 条指针；
 *  - 进程内按 dataDir 复用句柄，避免每次写都扫一遍 nodes.jsonl（禁 O(N) 重算）；
 *  - 任何一笔图写入失败都不回滚经验写入，只记 warning——经验库仍是权威。
 */
import fs from 'node:fs'
import path from 'node:path'

import { canonicalJson, openEventLog, sha256Hex } from './event-log.js'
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
  // 经验库是治理权威：图节点只是治理视图的投影；未带治理时保持旧形状。
  if (experience && experience.governance && typeof experience.governance === 'object' && !Array.isArray(experience.governance)) {
    attributes.governance = experience.governance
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
          ...(experience.governance && typeof experience.governance === 'object' && !Array.isArray(experience.governance)
            ? { governance: experience.governance }
            : {}),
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

/**
 * P1：经验库反馈/复核后，把新的 governance 投影同步到已有的图经验节点。
 *  - 无节点/无图时不写任何字节（不创建孤儿节点或空库）；
 *  - governance 未变化时不追加事件或节点版本（天然幂等）；
 *  - 变化时追加一条 record 事件（payload.governanceSync=true）并以 event.id 派生新幂等键写新版本，
 *    只动 attributes.governance 与 sourceEventIds，其余节点内容原样保留。
 */
export function syncExperienceGovernance(dataDir, input = {}) {
  const key = path.resolve(String(dataDir || ''))
  if (key === path.resolve('')) {
    const error = new Error('gam store dataDir is required')
    error.code = 'GAM_NO_DATA_DIR'
    throw error
  }
  const options = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const experience = options.experience
  if (!experience || typeof experience !== 'object' || Array.isArray(experience)) {
    const error = new Error('syncExperienceGovernance requires experience object')
    error.code = 'GAM_SYNC_INPUT_INVALID'
    throw error
  }
  const experienceId = experience.id === undefined || experience.id === null ? '' : String(experience.id)
  if (experienceId === '') {
    const error = new Error('syncExperienceGovernance requires experience.id')
    error.code = 'GAM_SYNC_INPUT_INVALID'
    throw error
  }
  const governance = options.governance !== undefined ? options.governance : experience.governance
  if (!governance || typeof governance !== 'object' || Array.isArray(governance)) {
    const error = new Error('syncExperienceGovernance requires governance object')
    error.code = 'GAM_SYNC_INPUT_INVALID'
    throw error
  }
  const cause = options.cause === 'feedback' ? 'feedback' : 'review'
  const nodeId = 'node_' + sha256Hex(canonicalJson({
    granularity: 'atomic',
    kind: 'experience',
    identity: 'engram_record:' + experienceId,
  })).slice(0, 32)
  const gamRoot = /(?:^|[\\/])gam$/u.test(key) ? key : path.join(key, 'gam')
  const nodesFile = path.join(gamRoot, 'graph', 'nodes.jsonl')
  if (!fs.existsSync(nodesFile)) {
    return { ok: true, skipped: true, reason: 'no-node', eventId: null, nodeId, version: null }
  }
  const store = getGamStore(key)
  const existing = store.graph.getNode(nodeId)
  if (!existing) {
    return { ok: true, skipped: true, reason: 'no-node', eventId: null, nodeId, version: null }
  }
  const previousAttributes = existing.attributes && typeof existing.attributes === 'object' && !Array.isArray(existing.attributes)
    ? existing.attributes
    : {}
  if (canonicalJson(previousAttributes.governance) === canonicalJson(governance)) {
    return { ok: true, skipped: true, reason: 'unchanged', eventId: null, nodeId, version: existing.version }
  }
  const actor = options.actor !== undefined && options.actor !== null ? options.actor : { kind: 'system' }
  const pageId = previousAttributes.pageId === undefined || previousAttributes.pageId === null ? '' : String(previousAttributes.pageId)
  const event = store.events.append({
    kind: 'record',
    actor,
    session: options.session === undefined ? null : options.session,
    turn: options.turn === undefined ? null : options.turn,
    source: { kind: 'tool', ...(pageId === '' ? {} : { pageId }) },
    payload: {
      governanceSync: true,
      cause,
      experienceId,
      nodeId,
      governance,
    },
  })
  const put = store.graph.putNode({
    nodeId,
    idempotencyKey: 'engram_governance:' + String(event.id),
    granularity: existing.granularity,
    kind: existing.kind,
    title: existing.title,
    statement: existing.statement,
    cSum: existing.cSum,
    attributes: { ...previousAttributes, governance },
    pinned: existing.pinned === true,
    validFrom: existing.validFrom,
    validTo: existing.validTo,
    sourceEventIds: [...(Array.isArray(existing.sourceEventIds) ? existing.sourceEventIds : []), event.id],
    actor: typeof actor === 'string' ? actor : (actor && actor.id ? String(actor.id) : 'system'),
  })
  return {
    ok: true,
    skipped: false,
    reason: null,
    eventId: event.id,
    eventSeq: event.seq,
    nodeId: put.nodeId,
    version: put.version,
  }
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
