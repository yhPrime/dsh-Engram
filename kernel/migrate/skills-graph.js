/**
 * 技能 → GAM 主题图迁移（计划书 §6，M4）。
 *
 * 目标：让每个技能都被至少一个主题节点锚定（I6 orphan=0），办法按优先级三条：
 *   ① typeName 精确命中 themeKey=`type:<typeName>` 的主题，不存在就建（kind 'type'）；
 *   ② 用技能 name+description+context+triggers+typeName 对全部主题做词法打分，取 score≥theta 的 top-2；
 *   ③ 仍无锚点 → 建组主题 themeKey=`group:<skills/ 顶层目录名>`（根技能归「未分组」）。
 *
 * 写侧只做两件事：主题节点 attributes.procedural 合并（按 slug+envHash 去重）与
 * skill.json 的 graph 字段写回。putNode 全字段重放，内容不变即幂等（不产生新版本、不改 updatedAt）。
 *
 * 本文件不 import skills.js / store.js / tools.js / consolidate/*，只读复用现有模块。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

import { canonicalJson } from '../event/event-log.js'
import { openGraphStore } from '../graph/graph-store.js'
import { normalizeAppliesTo } from '../retrieval.js'
import { lexicalScore, tokenizeGraphText } from '../retrieval-graph/retriever.js'
import { listSkills } from '../skill-registry.js'
import { META_FILENAME } from '../skill-paths.js'
import { writeFileAtomic } from '../skill-files.js'

/** 词法命中阈值（计划书 §10 已定，推断初值，M5 校准）。 */
export const DEFAULT_THETA = 0.35
/** 多主题命中且最高分与次高分差小于此值时记 ambiguous。 */
const AMBIGUOUS_GAP = 0.05
/** 回执里逐技能最多列几个词法候选分数，避免回执过长。 */
const MAX_SCORE_ROWS = 5

function sha256Hex(value) {
  return createHash('sha256').update(String(value), 'utf8').digest('hex')
}

/** 单行化 + 截断；与 backfill.js 的 clip 同口径（空白折叠、首尾去空）。 */
function clip(value, limit) {
  const text = String(value === undefined || value === null ? '' : value).replace(/\s+/gu, ' ').trim()
  return text.length > limit ? text.slice(0, limit) : text
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

/** description 首句：到第一个中英文句末标点为止（不含标点）。 */
function firstSentence(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim()
  if (raw === '') return ''
  const match = /^[^。！？!?]*[。！？!?]?/u.exec(raw)
  const sentence = (match === null ? raw : match[0]).replace(/[。！？!?]\s*$/u, '').trim()
  return sentence === '' ? raw : sentence
}

/** appliesTo 归一；全空/缺省 → {}（= 不限环境）。 */
function normalizeEnv(appliesTo) {
  try {
    const normalized = normalizeAppliesTo(appliesTo)
    return normalized !== null && typeof normalized === 'object' && !Array.isArray(normalized) ? normalized : {}
  } catch {
    return {}
  }
}

function envHashOf(env) {
  return sha256Hex(canonicalJson(env !== null && typeof env === 'object' && !Array.isArray(env) ? env : {})).slice(0, 16)
}

/** 一个技能的 procedural 元素（计划书 §3）。 */
function buildElement(skill, updatedAt) {
  const meta = skill && skill.meta && typeof skill.meta === 'object' ? skill.meta : {}
  const confidence = meta.confidence && typeof meta.confidence === 'object' ? meta.confidence : {}
  const helped = Number(confidence.helped) || 0
  const hurt = Number(confidence.hurt) || 0
  const samples = helped + hurt
  const derivedFrom = Array.isArray(meta.derivedFrom)
    ? meta.derivedFrom.map((item) => String(item)).filter((item) => item !== '')
    : []
  return {
    slug: String(skill.slug || skill.id || ''),
    oneLiner: clip(firstSentence(skill.description), 80),
    trigger: clip(
      (Array.isArray(meta.triggers) ? meta.triggers : [])
        .slice(0, 3)
        .map((item) => String(item).trim())
        .filter((item) => item !== '')
        .join(' / '),
      60,
    ),
    env: normalizeEnv(meta.appliesTo),
    conf: samples > 0 ? round4(helped / samples) : 0.5,
    variantOf: null,
    evidence: { experienceIds: derivedFrom, eventIds: [] },
    updatedAt,
  }
}

function elementKey(element) {
  const value = element && typeof element === 'object' ? element : {}
  return String(value.slug === undefined || value.slug === null ? '' : value.slug) + '\u0000' + envHashOf(value.env)
}

/** 忽略 updatedAt 的内容指纹：内容没变时保留旧 updatedAt，putNode 才不会新起版本。 */
function elementBody(element) {
  const copy = { ...(element && typeof element === 'object' ? element : {}) }
  delete copy.updatedAt
  return canonicalJson(copy)
}

/** 与 graph-store.putNode 的 nodeId 推导保持一致，dry-run 才能给出「将要写入」的 id。 */
function expectedNodeId({ granularity, kind, idempotencyKey, title, statement }) {
  const identity = idempotencyKey || title || statement
  return 'node_' + sha256Hex(canonicalJson({ granularity, kind, identity })).slice(0, 32)
}

function makeTheme({ themeKey, kind, title, cSum }) {
  const idempotencyKey = themeKey
  const statement = ''
  return {
    themeKey,
    nodeId: expectedNodeId({ granularity: 'theme', kind, idempotencyKey, title, statement }),
    kind,
    title,
    statement,
    cSum,
    attributes: { themeKey },
    pinned: false,
    validFrom: null,
    validTo: null,
    idempotencyKey,
    existed: false,
  }
}

/** 主题节点上的 themeKey：优先 attributes.themeKey，回退到 backfill/迁移写下的 idempotencyKey。 */
function themeKeyOfNode(node) {
  const attributes = node && node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
  if (typeof attributes.themeKey === 'string' && attributes.themeKey.trim() !== '') return attributes.themeKey.trim()
  const idempotencyKey = node && node.idempotencyKey ? String(node.idempotencyKey) : ''
  if (idempotencyKey.startsWith('backfill-theme:')) return idempotencyKey.slice('backfill-theme:'.length)
  if (/^(?:type|family|group):/u.test(idempotencyKey)) return idempotencyKey
  return ''
}

function indexThemes(nodes) {
  const byKey = new Map()
  for (const node of nodes) {
    if (!node || node.granularity !== 'theme') continue
    const themeKey = themeKeyOfNode(node)
    if (themeKey === '') continue
    // listNodes 按 updatedAt 升序；后出现的（更新的）覆盖先出现的。
    byKey.set(themeKey, { ...node, themeKey, existed: true })
  }
  return byKey
}

function resolveTheme(byKey, spec) {
  const found = byKey.get(spec.themeKey)
  if (found) return { theme: found, created: false }
  const theme = makeTheme(spec)
  byKey.set(spec.themeKey, theme)
  return { theme, created: true }
}

function queryTextOf(skill) {
  const meta = skill && skill.meta && typeof skill.meta === 'object' ? skill.meta : {}
  return [
    skill ? skill.name : '',
    skill ? skill.description : '',
    ...(Array.isArray(meta.context) ? meta.context : []),
    ...(Array.isArray(meta.triggers) ? meta.triggers : []),
    meta.typeName,
  ]
    .map((item) => String(item === undefined || item === null ? '' : item).trim())
    .filter((item) => item !== '')
    .join(' ')
}

/** 合并 procedural：同 slug+envHash 内容不变则原样保留（保住 updatedAt），变了才替换。 */
function mergeProcedural(existing, elements) {
  const merged = Array.isArray(existing) ? existing.slice() : []
  for (const element of elements) {
    const key = elementKey(element)
    let index = -1
    for (let cursor = 0; cursor < merged.length; cursor += 1) {
      if (elementKey(merged[cursor]) === key) {
        index = cursor
        break
      }
    }
    if (index >= 0) {
      if (elementBody(merged[index]) === elementBody(element)) continue
      merged[index] = element
      continue
    }
    merged.push(element)
  }
  return merged
}

function readMetaRaw(metaPath) {
  if (!fs.existsSync(metaPath)) return {}
  let text = ''
  try {
    text = fs.readFileSync(metaPath, 'utf8')
  } catch (error) {
    throw new Error('技能账本读不出：' + metaPath + '（' + String((error && error.message) || error) + '）')
  }
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new Error('技能账本不是合法 JSON，拒绝覆盖：' + metaPath + '（' + String((error && error.message) || error) + '）')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('技能账本不是对象，拒绝覆盖：' + metaPath)
  }
  return parsed
}

/**
 * 把全部技能迁移到 GAM 主题图。
 *
 * @param {object} options
 * @param {string} options.dataDir 经验库根（图在 <dataDir>/gam/graph）。
 * @param {string} [options.skillsDir] 技能根，默认 <dataDir>/skills。
 * @param {boolean} [options.dryRun=true] true 只算不写（不建主题、不改 skill.json）。
 * @param {number} [options.theta=0.35] 词法命中阈值。
 * @param {string} [options.actor='migrate'] 写入图时的 actor。
 * @returns {{dryRun:boolean,migrated:number,ambiguous:number,orphan:number,themesCreated:number,items:Array}}
 */
export function migrateSkillsToGraph(options = {}) {
  const dataDir = path.resolve(String(options.dataDir === undefined || options.dataDir === null ? '' : options.dataDir))
  if (String(options.dataDir === undefined || options.dataDir === null ? '' : options.dataDir).trim() === '') {
    throw new Error('migrateSkillsToGraph: dataDir is required')
  }
  const dryRun = options.dryRun !== false
  const theta = Number.isFinite(Number(options.theta)) ? Number(options.theta) : DEFAULT_THETA
  const actor = options.actor === undefined || options.actor === null ? 'migrate' : String(options.actor)

  // listSkills 只接受 dataDir 并按 <dataDir>/skills 定位；skillsDir 指向别处时用它的父目录。
  const skillsRoot = path.resolve(String(options.skillsDir || path.join(dataDir, 'skills')))
  const listBase = path.basename(skillsRoot) === 'skills' ? path.dirname(skillsRoot) : dataDir
  const skills = listSkills(listBase)

  const gamRoot = path.join(dataDir, 'gam')
  const nodesFile = path.join(gamRoot, 'graph', 'nodes.jsonl')
  // dry-run 不写：已有图就只读打开；没有图就不打开，免得留下空文件。
  const graph = !dryRun || fs.existsSync(nodesFile)
    ? openGraphStore({ root: gamRoot, lock: dryRun ? false : undefined })
    : null

  try {
    const themesByKey = indexThemes(graph === null ? [] : graph.listNodes({ granularity: 'theme', limit: 10000 }).items)
    const nowIso = new Date().toISOString()
    const items = []
    const mutations = new Map()
    let migrated = 0
    let ambiguous = 0
    let orphan = 0
    let themesCreated = 0

    for (const skill of skills) {
      const meta = skill && skill.meta && typeof skill.meta === 'object' ? skill.meta : {}
      const topicIds = []
      const scores = []
      const anchors = []

      // ① typeName 精确命中；不存在则计划创建（dry-run 只计数不落盘）。
      const typeName = clip(meta.typeName, 200)
      if (typeName !== '') {
        const resolved = resolveTheme(themesByKey, {
          themeKey: 'type:' + typeName,
          kind: 'type',
          title: typeName,
          cSum: '技能主题：' + typeName,
        })
        if (resolved.created) themesCreated += 1
        anchors.push(resolved.theme)
      }

      // ② 词法 top-2（排除①已选主题）。
      const taken = new Set(anchors.map((theme) => theme.nodeId))
      const queryTokens = tokenizeGraphText(queryTextOf(skill))
      const hits = []
      if (queryTokens.size > 0) {
        for (const theme of themesByKey.values()) {
          if (taken.has(theme.nodeId)) continue
          const score = Number(lexicalScore(queryTokens, theme))
          if (Number.isFinite(score) && score >= theta) hits.push({ theme, score })
        }
      }
      hits.sort((left, right) => right.score - left.score || String(left.theme.themeKey).localeCompare(String(right.theme.themeKey)))
      if (hits.length >= 2 && hits[0].score - hits[1].score < AMBIGUOUS_GAP) ambiguous += 1
      for (const hit of hits.slice(0, 2)) {
        if (taken.has(hit.theme.nodeId)) continue
        taken.add(hit.theme.nodeId)
        anchors.push(hit.theme)
      }
      for (const hit of hits.slice(0, MAX_SCORE_ROWS)) {
        scores.push({ themeKey: hit.theme.themeKey, score: round4(hit.score) })
      }

      // ③ 兜底：组主题，保证 orphan=0。
      if (anchors.length === 0) {
        const parts = String(skill.path || skill.id || '').split('/').filter((part) => part !== '')
        const dir = parts.length > 1 ? parts[0] : '未分组'
        const resolved = resolveTheme(themesByKey, {
          themeKey: 'group:' + dir,
          kind: 'group',
          title: '技能组/' + dir,
          cSum: '技能组主题：' + dir,
        })
        if (resolved.created) themesCreated += 1
        anchors.push(resolved.theme)
      }
      if (anchors.length === 0) orphan += 1

      const element = buildElement(skill, nowIso)
      for (const theme of anchors) {
        if (topicIds.includes(theme.nodeId)) continue
        topicIds.push(theme.nodeId)
        if (!mutations.has(theme.nodeId)) mutations.set(theme.nodeId, { theme, elements: [] })
        mutations.get(theme.nodeId).elements.push(element)
      }
      items.push({
        slug: String(skill.slug || skill.id || ''),
        topicIds,
        scores,
      })

      // skill.json 写回：只有 graph 变了的技能才写（dry-run 一律不写）。
      const desiredGraph = {
        topicIds,
        variantOf: null,
        evidence: element.evidence,
      }
      const metaPath = path.join(skill.dir, META_FILENAME)
      const raw = readMetaRaw(metaPath)
      const changed = canonicalJson(raw.graph) !== canonicalJson(desiredGraph)
      if (changed) migrated += 1
      if (changed && !dryRun) {
        if (raw.id === undefined) raw.id = skill.id
        raw.graph = desiredGraph
        writeFileAtomic(metaPath, JSON.stringify(raw, null, 2) + '\n')
      }
    }

    if (!dryRun && graph !== null) {
      for (const { theme, elements } of mutations.values()) {
        const attributes = theme.attributes && typeof theme.attributes === 'object' ? { ...theme.attributes } : {}
        attributes.procedural = mergeProcedural(attributes.procedural, elements)
        attributes.themeKey = theme.themeKey
        // 全字段重放：内容不变时 putNode 返回 idempotent，不产生新版本、不改 updatedAt。
        // 本次总是改写 attributes.procedural，内容必变；沿用旧 idempotencyKey 会触发
        // NODE_IDEMPOTENCY_CONFLICT（同 key 不同内容），故变更重放只按显式 nodeId 定位。
        graph.putNode({
          nodeId: theme.nodeId,
          granularity: 'theme',
          kind: theme.kind,
          title: theme.title,
          statement: theme.statement,
          cSum: theme.cSum,
          attributes,
          pinned: theme.pinned === true,
          validFrom: theme.validFrom || null,
          validTo: theme.validTo || null,
          idempotencyKey: null,
          actor,
        })
      }
    }

    return { dryRun, migrated, ambiguous, orphan, themesCreated, items }
  } finally {
    if (graph !== null) {
      try {
        graph.close()
      } catch {
        // 关闭失败不掩盖迁移结果。
      }
    }
  }
}
