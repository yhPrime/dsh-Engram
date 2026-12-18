/**
 * M0 旧链路隔离回放核心：只读调用现行被动召回，不修改任何生产行为。
 * 输入 dataDir 必须是可丢弃副本；本模块不负责同步真实库。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ENGINE_CONFIG_DEFAULTS } from '../../../kernel/settings.js'
import { buildPassiveCandidates, selectPassiveItems } from '../../../kernel/passive-recall.js'
import { selectPassiveMemory } from '../../../kernel/passive-memory.js'

export function createIsolatedCopy(sourceDir) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-replay-'))
  for (const name of ['manifest.json', 'families.json', 'tag-registry.json']) {
    const src = path.join(sourceDir, name)
    if (fs.existsSync(src)) fs.copyFileSync(src, path.join(tmp, name))
  }
  for (const rel of ['library', 'gam/graph', 'gam/pages']) {
    const src = path.join(sourceDir, rel)
    if (fs.existsSync(src)) fs.cpSync(src, path.join(tmp, rel), { recursive: true })
  }
  return tmp
}

/** 回放一条 pre-step：按 hook 的同一顺序调用候选构建与渲染，返回与 usage 可对账的读数。 */
export function replayTurn(dataDir, turn, options = {}) {
  const config = { ...ENGINE_CONFIG_DEFAULTS, ...(options.config || {}) }
  const now = new Date(turn.at)
  if (!Number.isFinite(now.getTime())) throw new Error('turn.at must be a valid timestamp')
  const built = buildPassiveCandidates({
    dataDir,
    intent: turn.intent,
    extraTexts: Array.isArray(turn.extraTexts) ? turn.extraTexts : [],
    config,
    now,
    workspaceKey: options.workspaceKey,
  })
  const memory = built.memory
  const memorySelected = memory && Array.isArray(memory.items) && memory.items.length > 0
    ? selectPassiveMemory(memory, config)
    : { text: '', items: [], rejected: [] }
  const experienceSelected = built.items.length === 0
    ? { text: '', items: [], rejected: [] }
    : selectPassiveItems(built, config)
  const text = [memorySelected.text, experienceSelected.text].filter((part) => part !== '').join('\n\n')
  const expItems = Array.isArray(experienceSelected.items) ? experienceSelected.items : []
  const memItems = Array.isArray(memorySelected.items) ? memorySelected.items : []
  // 与 hook 的 mergeRejected([built.rejected, memorySelected.rejected, experienceSelected.rejected]) 同口径。
  const rejected = mergeRejected([built.rejected, memorySelected.rejected, experienceSelected.rejected])
  const skipped = expItems.length === 0 && memItems.length === 0
    ? (rejected.some((row) => row.reason === 'seen') ? 'repeat'
      : (rejected.some((row) => row.reason === 'over-budget') ? 'over-budget'
        : (built.skipped || (memory && memory.skipped) || 'empty')))
    : null
  return {
    turn: turn.turn,
    at: turn.at,
    intent: turn.intent,
    extraTexts: Array.isArray(turn.extraTexts) ? turn.extraTexts : [],
    variantCount: Number(built.variantCount) || 1,
    topSimilarity: Number(built.topSimilarity) || 0,
    topMemorySimilarity: Number(memory && memory.topSimilarity) || 0,
    skipped,
    memorySkipped: memory ? (memory.skipped ?? null) : null,
    ids: expItems.map((item) => String(item.id)),
    scores: expItems.map((item) => Number(item.score) || 0),
    similarities: expItems.map((item) => Math.round((Number(item.similarity) || 0) * 10000) / 10000),
    memoryIds: memItems.map((item) => String(item.nodeId)),
    memorySimilarities: memItems.map((item) => Math.round((Number(item.score) || 0) * 10000) / 10000),
    chars: Array.from(text).length,
    rejectedTotal: rejected.length,
    rejected,
    memoryRejected: Array.isArray(memorySelected.rejected) ? memorySelected.rejected : [],
    text,
    experienceText: experienceSelected.text || '',
    memoryText: memorySelected.text || '',
  }
}

/** 与 hook 的 mergeRejected 同口径：按 kind/id/reason 去重，保持来源顺序。 */
function mergeRejected(lists) {
  const seen = new Set()
  const out = []
  for (const list of lists) {
    for (const row of Array.isArray(list) ? list : []) {
      if (!row || typeof row !== 'object') continue
      const item = {
        kind: row.kind === 'memory' ? 'memory' : 'experience',
        id: String(row.id === undefined || row.id === null ? '' : row.id),
        reason: String(row.reason || 'invalid'),
      }
      const key = item.kind + '\u0000' + item.id + '\u0000' + item.reason
      if (seen.has(key)) continue
      seen.add(key)
      out.push(item)
    }
  }
  return out
}

export function replayConversation(dataDir, turns, options = {}) {
  return turns.map((turn) => replayTurn(dataDir, turn, options))
}

/** 仅用于取证：返回候选诊断，不参与正式回放读数。 */
export function diagnosticReplay(dataDir, turn, options = {}) {
  const config = { ...ENGINE_CONFIG_DEFAULTS, ...(options.config || {}) }
  const built = buildPassiveCandidates({
    dataDir,
    intent: turn.intent,
    extraTexts: Array.isArray(turn.extraTexts) ? turn.extraTexts : [],
    config,
    now: new Date(turn.at),
  })
  return {
    topSimilarity: built.topSimilarity,
    skipped: built.skipped,
    variantCount: built.variantCount,
    rejected: built.rejected,
    items: built.items,
    memory: built.memory,
  }
}
