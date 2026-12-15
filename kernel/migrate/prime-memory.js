/**
 * 元忆（prime-memory）→ GAM 导入：把 <sourceDir>/memories/<type>/*.memory.md 逐条写成
 * 「原文页 + 事件(source=import) + 原子节点 + 按类型主题节点」。
 *
 * 设计约束：
 *  - 不修改源库；只往 <dataDir>/gam 追加；回滚 = 恢复备份或删除 gam 目录。
 *  - 幂等 + 版本化：内容哈希进幂等键（prime-memory:<id>@<hash>）；同内容重跑零增量，
 *    源文件改动后再跑只多一版节点，旧版保留为历史。
 *  - 可验证：verifyPrimeImport 只读核查四件套（事件/页/原子节点/source 指针）覆盖率。
 *  - 默认只导 active（*.memory.md）；*.memory.md.disable 属停用/被取代版本。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { canonicalJson, openEventLog, sha256Hex } from '../event/event-log.js'
import { openPageStore } from '../event/page-store.js'
import { openGraphStore } from '../graph/graph-store.js'
import { buildAtomGovernance, buildThemeGovernance } from '../memory-governance.js'
import { qualityReasonOf } from '../passive-quality.js'

export const PRIME_IMPORT_VERSION = 1
const STATEMENT_LIMIT = 4000
const TITLE_LIMIT = 400
const MEMORY_SUFFIX = '.memory.md'
const DISABLED_SUFFIX = '.disable'

const KIND_BY_TYPE = Object.freeze({
  work_fact: 'fact',
  work_method: 'method',
  work_task: 'task',
  work_artifact: 'artifact',
  tool_experience: 'method',
  common_pitfalls_experience: 'pitfall',
  project_rule: 'rule',
  important_decision_experience: 'decision',
  project_environment_configuration: 'fact',
  project_architecture: 'fact',
  project_build_configuration: 'fact',
  project_dependency_configuration: 'fact',
  project_tech_stack: 'fact',
  project_introduction: 'fact',
  project_scm_configuration: 'fact',
  development_code_specification: 'rule',
  development_test_specification: 'rule',
  development_practice_specification: 'rule',
  development_comment_specification: 'rule',
  user_info: 'persona',
  instruction: 'instruction',
  episodic: 'episode',
  task_experience: 'task',
  task_flow_experience: 'task',
  task_breakdown_experience: 'task',
  task_summary_experience: 'task',
  skill_experience: 'method',
  learned_skill_experience: 'method',
  expert_experience: 'method',
  history_task_reference_files: 'artifact',
})

const TYPE_LABELS = Object.freeze({
  work_fact: '工作事实',
  work_method: '工作方法',
  work_task: '工作任务',
  work_artifact: '工作产物',
  tool_experience: '工具经验',
  common_pitfalls_experience: '常见坑',
  project_rule: '项目规则',
  important_decision_experience: '重要决策',
  project_environment_configuration: '项目环境',
  project_architecture: '项目架构',
  project_build_configuration: '构建配置',
  project_dependency_configuration: '依赖配置',
  project_tech_stack: '技术栈',
  project_introduction: '项目介绍',
  project_scm_configuration: '版本管理',
  development_code_specification: '代码规范',
  development_test_specification: '测试规范',
  development_practice_specification: '实践规范',
  development_comment_specification: '注释规范',
  user_info: '用户信息',
  instruction: '指令',
  episodic: '情景事件',
  task_experience: '任务经验',
  task_flow_experience: '任务流程',
  task_breakdown_experience: '任务拆解',
  task_summary_experience: '任务小结',
  skill_experience: '技能经验',
  learned_skill_experience: '习得技能',
  expert_experience: '专家经验',
  history_task_reference_files: '参考文件',
})

function clip(value, limit) {
  const text = String(value === undefined || value === null ? '' : value).trim()
  return text.length > limit ? text.slice(0, limit) : text
}

function iso(now) {
  return new Date(typeof now === 'function' ? now() : Date.now()).toISOString()
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function stripQuotes(value) {
  const text = String(value === undefined || value === null ? '' : value)
  if (text.length >= 2) {
    const first = text[0]
    const last = text[text.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return text.slice(1, -1)
  }
  return text
}

function parseValue(raw) {
  const value = String(raw === undefined || raw === null ? '' : raw).trim()
  if (value === '') return ''
  if (value.startsWith('[') && value.endsWith(']')) {
    const inner = value.slice(1, -1).trim()
    if (inner === '') return []
    return inner.split(',').map((part) => stripQuotes(part.trim())).filter((part) => part !== '')
  }
  return stripQuotes(value)
}

/** 解析一份 metadata 风格的 .memory.md：返回 frontmatter 字段与正文。 */
export function parseMemory(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw)
  const lines = text.split(/\r?\n/u)
  const fields = {}
  const warnings = []
  let index = 0
  while (index < lines.length && lines[index].trim() === '') index += 1
  if (lines[index] === undefined || lines[index].trim() !== '---') {
    return { fields, body: text.trim(), warnings: ['missing frontmatter'] }
  }
  index += 1
  let closed = false
  for (; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '---') {
      closed = true
      index += 1
      break
    }
    if (line.trim() === '') continue
    const match = /^([A-Za-z0-9_.-]+):\s*(.*)$/u.exec(line)
    if (match === null) {
      warnings.push('unparsed frontmatter line: ' + clip(line, 120))
      continue
    }
    fields[match[1]] = parseValue(match[2])
  }
  if (!closed) warnings.push('frontmatter not closed')
  return { fields, body: lines.slice(index).join('\n').trim(), warnings }
}

function memoryBaseDir(sourceDir) {
  const root = path.resolve(String(sourceDir || ''))
  const nested = path.join(root, 'memories')
  return fs.existsSync(nested) ? nested : root
}

function nameOf(fileName) {
  let name = String(fileName)
  if (name.endsWith(DISABLED_SUFFIX)) name = name.slice(0, -DISABLED_SUFFIX.length)
  if (name.endsWith(MEMORY_SUFFIX)) name = name.slice(0, -MEMORY_SUFFIX.length)
  return name
}

/**
 * 扫描源库，返回待导入条目。只读；不创建任何目录。
 * 每条：{ id, name, type, kind, themeKey, priority, createdAt, updatedAt, usageScenario,
 *        disabled, sourcePath, body, raw, contentHash, warnings }
 */
export function scanPrimeMemories(options = {}) {
  const base = memoryBaseDir(options.sourceDir)
  const includeDisabled = options.includeDisabled === true
  let directories = []
  try {
    directories = fs.readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
      .map((entry) => entry.name)
      .sort()
  } catch (error) {
    const failure = new Error('prime-memory 源目录不可读: ' + base + ' (' + String((error && error.message) || error) + ')')
    failure.code = 'PRIME_SOURCE_UNREADABLE'
    throw failure
  }
  const items = []
  const skipped = []
  const warnings = []
  const byId = new Map()
  for (const type of directories) {
    const dir = path.join(base, type)
    let entries = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .sort()
    } catch (error) {
      warnings.push({ step: 'scan', type, message: String((error && error.message) || error) })
      continue
    }
    for (const fileName of entries) {
      const disabled = fileName.endsWith(DISABLED_SUFFIX)
      if (!fileName.endsWith(MEMORY_SUFFIX) && !disabled) continue
      const sourcePath = type + '/' + fileName
      if (disabled && !includeDisabled) {
        skipped.push({ sourcePath, reason: 'disabled' })
        continue
      }
      let raw = ''
      try {
        raw = fs.readFileSync(path.join(dir, fileName), 'utf8')
      } catch (error) {
        warnings.push({ step: 'read', sourcePath, message: String((error && error.message) || error) })
        continue
      }
      const parsed = parseMemory(raw)
      const fields = parsed.fields
      const name = clip(fields.name || nameOf(fileName), TITLE_LIMIT)
      const idText = clip(fields.id || fields.extKey, 200)
      const id = idText !== '' ? idText : 'file:' + sourcePath
      if (idText === '') warnings.push({ step: 'id', sourcePath, message: 'missing id/extKey, using file path' })
      const body = parsed.body
      if (body === '') warnings.push({ step: 'body', sourcePath, message: 'empty body' })
      const previous = byId.get(id)
      if (previous !== undefined) {
        warnings.push({ step: 'duplicate-id', sourcePath, message: 'id already seen at ' + previous + ', skipped' })
        skipped.push({ sourcePath, reason: 'duplicate-id' })
        continue
      }
      byId.set(id, sourcePath)
      const usageScenario = Array.isArray(fields.usageScenario) ? fields.usageScenario.map((item) => String(item)) : []
      items.push({
        id,
        name,
        type,
        kind: KIND_BY_TYPE[type] || 'fact',
        themeKey: 'prime-type:' + type,
        priority: Number.isFinite(Number(fields.priority)) ? Number(fields.priority) : null,
        createdAt: fields.createdAt ? String(fields.createdAt) : null,
        updatedAt: fields.updatedAt ? String(fields.updatedAt) : null,
        usageScenario,
        disabled,
        sourcePath,
        body,
        raw,
        contentHash: sha256(raw).slice(0, 32),
        warnings: parsed.warnings,
      })
    }
  }
  const types = new Map()
  for (const item of items) types.set(item.type, (types.get(item.type) || 0) + 1)
  return {
    sourceDir: base,
    memories: items,
    skipped,
    warnings,
    counts: {
      total: items.length,
      disabled: items.filter((item) => item.disabled === true).length,
      types: types.size,
      byType: Object.fromEntries([...types.entries()].sort()),
      skipped: skipped.length,
    },
  }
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

function primeEventIndex(events) {
  const index = new Map()
  for (const event of events.readAll()) {
    if (event.kind !== 'record') continue
    const payload = event.payload || {}
    if (payload.primeImport !== true) continue
    const id = payload.primeMemoryId ? String(payload.primeMemoryId) : ''
    const hash = payload.contentHash ? String(payload.contentHash) : ''
    if (id === '' || hash === '') continue
    const key = id + '@' + hash
    if (!index.has(key)) index.set(key, event)
  }
  return index
}

function primeNodeIndex(graph) {
  const index = new Map()
  let offset = 0
  for (let page = 0; page < 200; page += 1) {
    const listed = graph.listNodes({ granularity: 'atomic', limit: 5000, offset })
    const rows = listed.items || []
    for (const node of rows) {
      const attributes = node.attributes || {}
      if (attributes.primeImport !== true) continue
      const id = attributes.primeMemoryId ? String(attributes.primeMemoryId) : ''
      const hash = attributes.contentHash ? String(attributes.contentHash) : ''
      if (id === '' || hash === '') continue
      const key = id + '@' + hash
      if (!index.has(key)) index.set(key, node)
    }
    offset += rows.length
    if (rows.length === 0 || offset >= Number(listed.total || 0)) break
  }
  return index
}

function eventSource(item, pageId) {
  return { kind: 'import', ref: item.id, pageId }
}

// 元忆源类型 → 治理 kind（fact 保持事实，情景保持情景，其余经验/规则/画像都是待复核候选或上下文；导入永不自动 trusted）。
const GOVERNANCE_KIND_BY_KIND = Object.freeze({
  fact: 'fact',
  episode: 'episodic',
  persona: 'preference',
})

function governanceKindOf(item) {
  const kind = String((item && item.kind) || '')
  return GOVERNANCE_KIND_BY_KIND[kind] || (item && item.type === 'episodic' ? 'episodic' : 'experience')
}

function sourceTimeOf(item, fallbackIso) {
  for (const value of [item && item.updatedAt, item && item.createdAt]) {
    if (value === undefined || value === null || String(value).trim() === '') continue
    const parsed = Date.parse(String(value))
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  return fallbackIso
}

/** 元忆导入条目的治理：外部来源只作线索/候选，确定性规则下最高 candidate，绝不因正文像声明就 trusted。 */
function primeAtomGovernance(item, options = {}) {
  const importIso = options.importIso
  const kind = governanceKindOf(item)
  const observedAt = sourceTimeOf(item, importIso)
  const source = {
    kind: 'prime-import',
    pageId: options.pageId,
    recordedAt: observedAt,
  }
  if (options.eventId) source.eventId = String(options.eventId)
  if (Number.isFinite(Number(options.eventSeq))) source.eventSeq = Number(options.eventSeq)
  const governance = buildAtomGovernance({ statement: statementOf(item), kind }, {
    source,
    now: importIso,
    observedAt,
    scope: 'unknown',
  })
  governance.kind = kind
  governance.level = kind === 'episodic' ? 'context' : 'candidate'
  governance.reason = 'prime-import'
  governance.confirmedBy = null
  governance.scope = 'unknown'
  governance.missing = []
  return governance
}

function primeThemeGovernance(importIso) {
  const governance = buildThemeGovernance({}, {
    source: { kind: 'prime-import', recordedAt: importIso },
    now: importIso,
    observedAt: importIso,
  })
  governance.reason = 'prime-import'
  governance.scope = 'unknown'
  return governance
}

function attributesOf(item, pageId, governance) {
  const attributes = {
    primeMemoryId: item.id,
    primeType: item.type,
    primeKind: item.kind,
    name: item.name,
    pageId,
    contentHash: item.contentHash,
    sourcePath: item.sourcePath,
    primeImport: true,
  }
  if (item.priority !== null) attributes.priority = item.priority
  if (item.createdAt !== null) attributes.createdAt = item.createdAt
  if (item.updatedAt !== null) attributes.updatedAt = item.updatedAt
  if (item.usageScenario.length > 0) attributes.usageScenario = item.usageScenario.slice()
  if (item.disabled === true) attributes.disabled = true
  if (governance && typeof governance === 'object') attributes.governance = governance
  return attributes
}

function statementOf(item) {
  const body = clip(item.body, STATEMENT_LIMIT)
  if (body !== '') return body
  return clip(item.name !== '' ? item.name : item.id, STATEMENT_LIMIT)
}

function qualityRejectOf(item) {
  const title = clip(item.name, TITLE_LIMIT)
  return qualityReasonOf(statementOf(item)) || (title === '' ? null : qualityReasonOf(title))
}

function themeLabelOf(themeKey) {
  const type = themeKey.startsWith('prime-type:') ? themeKey.slice('prime-type:'.length) : themeKey
  return TYPE_LABELS[type] || type
}

/**
 * 导入主入口。apply=false 时只扫描并返回计划数，不创建 gam 目录。
 */
export function importPrimeMemories(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''))
  if (dataDir === path.resolve('')) {
    const error = new Error('importPrimeMemories needs dataDir')
    error.code = 'PRIME_NO_DATA_DIR'
    throw error
  }
  const scan = options.scan || scanPrimeMemories(options)
  const items = scan.memories
  const gamRoot = resolveGamRoot(dataDir, options.gamRoot)
  if (options.apply !== true) {
    const rejected = []
    for (const item of items) {
      const reason = qualityRejectOf(item)
      if (reason !== null) rejected.push({ kind: 'prime-memory', id: item.id, reason })
    }
    return {
      applied: false,
      dataDir,
      gamRoot,
      sourceDir: scan.sourceDir,
      memories: items.length,
      counts: scan.counts,
      gamExists: fs.existsSync(gamRoot),
      rejected,
      rejectedCount: rejected.length,
      warnings: scan.warnings,
    }
  }
  const stores = openStores({ dataDir, gamRoot, now: options.now, fsync: options.fsync, lock: options.lock })
  const summary = {
    applied: true,
    dataDir,
    gamRoot,
    sourceDir: scan.sourceDir,
    memories: items.length,
    counts: scan.counts,
    alreadyImported: 0,
    eventsAppended: 0,
    pagesCreated: 0,
    atomicNodesCreated: 0,
    themeNodesCreated: 0,
    edgesCreated: 0,
    rejected: [],
    rejectedCount: 0,
    warnings: scan.warnings.slice(),
  }
  const byTheme = new Map()
  try {
    const existingEvents = primeEventIndex(stores.events)
    const existingNodes = primeNodeIndex(stores.graph)
    for (const item of items) {
      const qualityReason = qualityRejectOf(item)
      if (qualityReason !== null) {
        summary.rejected.push({ kind: 'prime-memory', id: item.id, reason: qualityReason })
        summary.rejectedCount += 1
        continue
      }
      const key = item.id + '@' + item.contentHash
      const text = item.raw
      const page = stores.pages.put({
        text,
        tokenCount: Math.ceil(Buffer.byteLength(text, 'utf8') / 4),
        sessionId: null,
        actor: 'system',
        createdAt: iso(options.now),
      })
      if (page.created === true) summary.pagesCreated += 1
      let event = existingEvents.get(key) || null
      const existingNode = existingNodes.get(key) || null
      if (event !== null && existingNode !== null) {
        summary.alreadyImported += 1
        continue
      }
      if (event === null) {
        try {
          const importIso = iso(options.now)
          const eventGovernance = primeAtomGovernance(item, { pageId: page.pageId, importIso })
          event = stores.events.append({
            ts: importIso,
            kind: 'record',
            actor: { kind: 'system', id: 'prime-import' },
            session: null,
            turn: null,
            source: eventSource(item, page.pageId),
            payload: {
              primeMemoryId: item.id,
              primeType: item.type,
              primeKind: item.kind,
              name: item.name,
              pageId: page.pageId,
              contentHash: item.contentHash,
              sourcePath: item.sourcePath,
              disabled: item.disabled === true,
              primeImport: true,
              governance: eventGovernance,
            },
          })
          summary.eventsAppended += 1
          existingEvents.set(key, event)
        } catch (error) {
          summary.warnings.push({ step: 'event', primeMemoryId: item.id, message: String((error && error.message) || error) })
          continue
        }
      }
      const payload = event.payload || {}
      const pageId = payload.pageId ? String(payload.pageId) : page.pageId
      let node = existingNode
      if (node === null) {
        try {
          const eventTs = event.ts !== undefined && event.ts !== null && Number.isFinite(Date.parse(String(event.ts)))
            ? new Date(Date.parse(String(event.ts))).toISOString()
            : iso(options.now)
          const nodeGovernance = primeAtomGovernance(item, {
            pageId,
            importIso: eventTs,
            eventId: event.id,
            eventSeq: event.seq,
          })
          node = stores.graph.putNode({
            granularity: 'atomic',
            kind: item.kind,
            title: clip(item.name, TITLE_LIMIT),
            statement: statementOf(item),
            attributes: attributesOf(item, pageId, nodeGovernance),
            sourceEventIds: [event.id],
            idempotencyKey: 'prime-memory:' + key,
            actor: 'system',
          })
          if (node.created === true) summary.atomicNodesCreated += 1
          existingNodes.set(key, node)
        } catch (error) {
          summary.warnings.push({ step: 'node', primeMemoryId: item.id, message: String((error && error.message) || error) })
          continue
        }
      }
      for (const target of [
        { kind: 'event', id: event.id },
        { kind: 'page', id: pageId },
      ]) {
        try {
          const edge = stores.graph.linkPointer({ from: node.nodeId, to: target, role: 'source', confidence: 1, actor: 'system' })
          if (edge.created === true) summary.edgesCreated += 1
        } catch (error) {
          summary.warnings.push({ step: 'pointer', primeMemoryId: item.id, message: String((error && error.message) || error) })
        }
      }
      if (!byTheme.has(item.themeKey)) byTheme.set(item.themeKey, [])
      byTheme.get(item.themeKey).push(node.nodeId)
    }
    for (const [themeKey, atomicIds] of byTheme) {
      const label = themeLabelOf(themeKey)
      let theme = null
      try {
        // 主题节点沿用旧幂等键与形状；已存在的（含旧版导入的）节点原样复用，
        // 避免同幂等键下因新增 governance 字段而内容冲突；只有首次建主题才带治理。
        const themeNodeId = 'node_' + sha256Hex(canonicalJson({ granularity: 'theme', kind: 'type', identity: themeKey })).slice(0, 32)
        const existingTheme = typeof stores.graph.getNode === 'function' ? stores.graph.getNode(themeNodeId) : null
        if (existingTheme !== null) {
          theme = existingTheme
        } else {
          theme = stores.graph.putNode({
            granularity: 'theme',
            kind: 'type',
            title: clip(label, TITLE_LIMIT),
            cSum: '元忆类型：' + label,
            attributes: { primeImport: true, themeKey, governance: primeThemeGovernance(iso(options.now)) },
            idempotencyKey: themeKey,
            actor: 'system',
          })
        }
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
export function verifyPrimeImport(options = {}) {
  const dataDir = path.resolve(String(options.dataDir || ''))
  const scan = options.scan || scanPrimeMemories(options)
  const items = scan.memories
  const gamRoot = resolveGamRoot(dataDir, options.gamRoot)
  const missing = { event: [], page: [], node: [], pointer: [] }
  const rejected = []
  const eligible = []
  for (const item of items) {
    const reason = qualityRejectOf(item)
    if (reason !== null) rejected.push({ kind: 'prime-memory', id: item.id, reason })
    else eligible.push(item)
  }
  const qualityFields = { rejected, rejectedCount: rejected.length }
  if (eligible.length === 0) {
    return { ok: true, coverage: 1, memories: 0, events: 0, pages: 0, nodes: 0, missing, ...qualityFields }
  }
  if (!fs.existsSync(gamRoot)) {
    for (const item of eligible) {
      missing.event.push(item.id)
      missing.page.push(item.id)
      missing.node.push(item.id)
      missing.pointer.push(item.id)
    }
    return { ok: false, coverage: 0, memories: eligible.length, events: 0, pages: 0, nodes: 0, missing, ...qualityFields }
  }
  const stores = openStores({ dataDir, gamRoot, now: options.now, lock: false })
  let eventsCount = 0
  let pagesCount = 0
  let nodesCount = 0
  try {
    const events = primeEventIndex(stores.events)
    const nodes = primeNodeIndex(stores.graph)
    for (const item of eligible) {
      const key = item.id + '@' + item.contentHash
      const event = events.get(key) || null
      const node = nodes.get(key) || null
      if (event === null) missing.event.push(item.id)
      const pageId = event && event.payload && event.payload.pageId ? String(event.payload.pageId) : ''
      if (pageId === '' || !stores.pages.has(pageId)) missing.page.push(item.id)
      if (node === null) missing.node.push(item.id)
      if (event !== null && node !== null) {
        const edges = stores.graph.outgoing(node.nodeId)
        const hasEvent = edges.some((edge) => edge.role === 'source' && edge.to && edge.to.kind === 'event' && edge.to.id === event.id)
        const hasPage = pageId !== '' && edges.some((edge) => edge.role === 'source' && edge.to && edge.to.kind === 'page' && edge.to.id === pageId)
        if (!hasEvent || !hasPage) missing.pointer.push(item.id)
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
  const complete = eligible.length - incomplete.size
  return {
    ok: missing.event.length === 0 && missing.page.length === 0 && missing.node.length === 0 && missing.pointer.length === 0,
    coverage: Math.max(0, complete) / eligible.length,
    memories: eligible.length,
    events: eventsCount,
    pages: pagesCount,
    nodes: nodesCount,
    missing,
    ...qualityFields,
  }
}
