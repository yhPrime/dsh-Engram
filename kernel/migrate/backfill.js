/**
 * P5 回填（计划书 §5/§7）：把经验库里的老条目逐条写成「原文页 + 事件(source=backfill) + 原子节点 + 主题节点」。
 *
 * 设计约束：
 *  - 不修改经验库；只往 <dataDir>/gam 追加；回滚 = 恢复备份或删除 gam 目录。
 *  - 幂等：事件按 payload.experienceId 去重；页内容寻址；节点/指针用确定性 idempotencyKey。
 *  - 可验证：verifyBackfill 返回覆盖率与缺失清单；覆盖率以「事件+页+原子节点+source 指针」四件套齐全为准。
 */
import fs from 'node:fs'
import path from 'node:path'

import { canonicalJson, openEventLog } from '../event/event-log.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'
import { readStore } from '../store.js'

export const BACKFILL_VERSION = 1
const STATEMENT_LIMIT = 4000

function clip(value, limit) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  return text.length > limit ? text.slice(0, limit) : text
}

function iso(now) {
  return new Date(typeof now === 'function' ? now() : Date.now()).toISOString()
}

function statementsOf(experience) {
  const intent = clip(experience && experience.intent, 1200)
  const action = clip(experience && experience.action, 2000)
  if (intent === '' && action === '') return 'engram_record: ' + clip(experience && experience.id, 120)
  if (intent === '') return action
  if (action === '') return intent
  return clip(intent + ' — ' + action, STATEMENT_LIMIT)
}

function attributesOf(experience, pageId) {
  const attributes = {
    experienceId: experience && experience.id ? String(experience.id) : null,
    intent: clip(experience && experience.intent, 1200),
    action: clip(experience && experience.action, 2000),
    outcome: experience && experience.outcome ? String(experience.outcome) : null,
    typeName: experience && experience.typeName ? String(experience.typeName) : null,
    family: experience && experience.family ? String(experience.family) : null,
    pageId,
    backfill: true,
  }
  if (Number.isFinite(Number(experience && experience.G))) attributes.G = Number(experience.G)
  if (experience && Array.isArray(experience.context) && experience.context.length > 0) {
    attributes.tags = experience.context.map((item) => String(item))
  }
  return attributes
}

function themeKeyOf(experience) {
  const typeName = clip(experience && experience.typeName, 200)
  if (typeName !== '') return 'type:' + typeName
  const family = clip(experience && experience.family, 200)
  if (family !== '') return 'family:' + family
  return 'type:未分类'
}

function themeLabelOf(key) {
  return key.startsWith('type:') || key.startsWith('family:') ? key.slice(key.indexOf(':') + 1) : key
}

function resolveGamRoot(dataDir, gamRoot) {
  if (gamRoot !== undefined && gamRoot !== null && String(gamRoot).trim() !== '') return path.resolve(String(gamRoot))
  return path.join(path.resolve(String(dataDir)), 'gam')
}

function openStores(options) {
  const gamRoot = resolveGamRoot(options.dataDir, options.gamRoot)
  let events = null
  let pages = null
  let graph = null
  try {
    pages = openPageStore({ root: gamRoot, now: options.now })
    events = openEventLog({ root: gamRoot, now: options.now, fsync: options.fsync, lock: options.lock })
    graph = openGraphStore({
      root: gamRoot,
      now: options.now,
      lock: options.lock,
      resolveRef: (ref) => {
        if (!ref || typeof ref !== 'object') return null
        if (ref.kind === 'page') return pages.has(ref.id)
        if (ref.kind === 'event') return events.get(ref.id) !== null
        return null
      },
    })
  } catch (error) {
    try { if (graph !== null) graph.close() } catch { /* 已坏 */ }
    try { if (events !== null) events.close() } catch { /* 已坏 */ }
    throw error
  }
  return { gamRoot, events, pages, graph }
}

function closeStores(stores) {
  try { stores.graph.close() } catch { /* 已坏 */ }
  try { stores.events.close() } catch { /* 已坏 */ }
}

function experienceList(store) {
  return store && Array.isArray(store.experiences) ? store.experiences : []
}

function eventIndex(events) {
  const byExperience = new Map()
  for (const event of events.readAll()) {
    if (event.kind !== 'record') continue
    const id = event.payload && event.payload.experienceId ? String(event.payload.experienceId) : ''
    if (id !== '' && !byExperience.has(id)) byExperience.set(id, event)
  }
  return byExperience
}

function atomicNodeIndex(graph) {
  const byExperience = new Map()
  for (const node of graph.listNodes({ granularity: 'atomic', limit: 10000 }).items) {
    const id = node.attributes && node.attributes.experienceId ? String(node.attributes.experienceId) : ''
    if (id !== '' && !byExperience.has(id)) byExperience.set(id, node)
  }
  return byExperience
}

/**
 * 回填主入口。apply=false 时只读经验库并返回计划数，不创建 gam 目录。
 */
export function backfillStore(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''))
  if (dataDir === path.resolve('')) {
    const error = new Error('backfillStore needs dataDir')
    error.code = 'BACKFILL_NO_DATA_DIR'
    throw error
  }
  const store = options.store || readStore(dataDir)
  const experiences = experienceList(store)
  const gamRoot = resolveGamRoot(dataDir, options.gamRoot)
  if (options.apply !== true) {
    return {
      applied: false,
      dataDir,
      gamRoot,
      experiences: experiences.length,
      gamExists: fs.existsSync(gamRoot),
    }
  }
  const stores = openStores({ dataDir, gamRoot, now: options.now, fsync: options.fsync })
  const summary = {
    applied: true,
    dataDir,
    gamRoot,
    experiences: experiences.length,
    alreadyBackfilled: 0,
    eventsAppended: 0,
    pagesCreated: 0,
    atomicNodesCreated: 0,
    themeNodesCreated: 0,
    edgesCreated: 0,
    warnings: [],
  }
  const byTheme = new Map()
  try {
    const existingEvents = eventIndex(stores.events)
    for (const experience of experiences) {
      const experienceId = experience && experience.id ? String(experience.id) : ''
      if (experienceId === '') {
        summary.warnings.push({ step: 'experience', message: 'skip row without id' })
        continue
      }
      const text = canonicalJson(experience)
      const page = stores.pages.put({
        text,
        tokenCount: Math.ceil(Buffer.byteLength(text, 'utf8') / 4),
        sessionId: null,
        actor: 'system',
        createdAt: iso(options.now),
      })
      if (page.created === true) summary.pagesCreated += 1
      let event = existingEvents.get(experienceId) || null
      if (event === null) {
        try {
          event = stores.events.append({
            kind: 'record',
            actor: { kind: 'system', id: 'backfill' },
            session: null,
            turn: null,
            source: { kind: 'backfill', experienceId, pageId: page.pageId },
            payload: {
              experienceId,
              pageId: page.pageId,
              typeName: experience && experience.typeName ? String(experience.typeName) : null,
              family: experience && experience.family ? String(experience.family) : null,
              outcome: experience && experience.outcome ? String(experience.outcome) : null,
              backfill: true,
            },
          })
          summary.eventsAppended += 1
          existingEvents.set(experienceId, event)
        } catch (error) {
          summary.warnings.push({ step: 'event', experienceId, message: String((error && error.message) || error) })
          continue
        }
      } else {
        summary.alreadyBackfilled += 1
      }
      const pageId = event.payload && event.payload.pageId ? String(event.payload.pageId) : page.pageId
      let node = null
      try {
        node = stores.graph.putNode({
          granularity: 'atomic',
          kind: 'experience',
          statement: statementsOf(experience),
          attributes: attributesOf(experience, pageId),
          sourceEventIds: [event.id],
          idempotencyKey: 'backfill:' + experienceId,
          actor: 'system',
        })
        if (node.created === true) summary.atomicNodesCreated += 1
      } catch (error) {
        summary.warnings.push({ step: 'node', experienceId, message: String((error && error.message) || error) })
        continue
      }
      for (const target of [
        { kind: 'event', id: event.id },
        { kind: 'page', id: pageId },
      ]) {
        try {
          const edge = stores.graph.linkPointer({ from: node.nodeId, to: target, role: 'source', confidence: 1, actor: 'system' })
          if (edge.created === true) summary.edgesCreated += 1
        } catch (error) {
          summary.warnings.push({ step: 'pointer', experienceId, message: String((error && error.message) || error) })
        }
      }
      const themeKey = themeKeyOf(experience)
      if (!byTheme.has(themeKey)) byTheme.set(themeKey, [])
      byTheme.get(themeKey).push(node.nodeId)
    }
    for (const [themeKey, atomicIds] of byTheme) {
      const label = themeLabelOf(themeKey)
      let theme = null
      try {
        theme = stores.graph.putNode({
          granularity: 'theme',
          kind: 'type',
          title: label,
          cSum: '回填主题：' + label,
          attributes: { backfill: true, themeKey },
          idempotencyKey: 'backfill-theme:' + themeKey,
          actor: 'system',
        })
        if (theme.created === true) summary.themeNodesCreated += 1
      } catch (error) {
        summary.warnings.push({ step: 'theme', themeKey, message: String((error && error.message) || error) })
        continue
      }
      for (const atomicId of atomicIds) {
        try {
          const edge = stores.graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atomicId }, role: 'theme', confidence: 1, actor: 'system' })
          if (edge.created === true) summary.edgesCreated += 1
        } catch (error) {
          summary.warnings.push({ step: 'theme-pointer', themeKey, message: String((error && error.message) || error) })
        }
      }
    }
    summary.graph = stores.graph.stats()
    summary.ok = summary.warnings.length === 0
  } finally {
    closeStores(stores)
  }
  return summary
}

/** 只读覆盖率核查；不获取写锁，不创建缺失目录。 */
export function verifyBackfill(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''))
  const store = options.store || readStore(dataDir)
  const experiences = experienceList(store)
  const gamRoot = resolveGamRoot(dataDir, options.gamRoot)
  const missing = { event: [], page: [], node: [], pointer: [] }
  if (experiences.length === 0) {
    return { ok: true, coverage: 1, experiences: 0, events: 0, pages: 0, nodes: 0, missing }
  }
  if (!fs.existsSync(gamRoot)) {
    for (const experience of experiences) {
      const id = experience && experience.id ? String(experience.id) : ''
      missing.event.push(id)
      missing.page.push(id)
      missing.node.push(id)
      missing.pointer.push(id)
    }
    return { ok: false, coverage: 0, experiences: experiences.length, events: 0, pages: 0, nodes: 0, missing }
  }
  const stores = openStores({ dataDir, gamRoot, now: options.now, lock: false })
  let eventsCount = 0
  let pagesCount = 0
  let nodesCount = 0
  try {
    const events = eventIndex(stores.events)
    const nodes = atomicNodeIndex(stores.graph)
    for (const experience of experiences) {
      const id = experience && experience.id ? String(experience.id) : ''
      const event = events.get(id) || null
      const node = nodes.get(id) || null
      if (event === null) missing.event.push(id)
      const pageId = event && event.payload && event.payload.pageId ? String(event.payload.pageId) : ''
      if (pageId === '' || !stores.pages.has(pageId)) missing.page.push(id)
      if (node === null) missing.node.push(id)
      if (event !== null && node !== null) {
        const edges = stores.graph.outgoing(node.nodeId)
        const hasEvent = edges.some((edge) => edge.role === 'source' && edge.to && edge.to.kind === 'event' && edge.to.id === event.id)
        const hasPage = pageId !== '' && edges.some((edge) => edge.role === 'source' && edge.to && edge.to.kind === 'page' && edge.to.id === pageId)
        if (!hasEvent || !hasPage) missing.pointer.push(id)
      }
    }
    eventsCount = events.size
    pagesCount = stores.pages.stats().pages
    nodesCount = nodes.size
  } finally {
    closeStores(stores)
  }
  const incomplete = new Set()
  for (const ids of Object.values(missing)) {
    for (const id of ids) incomplete.add(id)
  }
  const complete = experiences.length - incomplete.size
  return {
    ok: missing.event.length === 0 && missing.page.length === 0 && missing.node.length === 0 && missing.pointer.length === 0,
    coverage: Math.max(0, complete) / experiences.length,
    experiences: experiences.length,
    events: eventsCount,
    pages: pagesCount,
    nodes: nodesCount,
    missing,
  }
}