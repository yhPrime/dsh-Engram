/**
 * B-16 数据体积治理：用法日志折叠、隐藏行归档、技能历史版本守恒。
 *
 * 三条边界：
 *  - 只动「本来就不参与召回」的数据（usage 旧行、superseded/retired/deleted 行、技能历史快照），
 *    活跃经验一条都不删；写回前先算 active 条数，前后不等就报错不写。
 *  - 归档是可逆的：archive/<时间戳>.jsonl 原样保存整行，restoreArchive 追加回库再整库重写。
 *  - 整理前先 git commit（有 .git 时），失败就不动手；没有仓库则跳过。
 */
import fs from 'node:fs'
import path from 'node:path'

import { readStore, writeStore, USAGE_FILE_NAME } from './store.js'
import { gitCommit } from './git-sync.js'
import { readGitConfig } from './settings.js'

export const USAGE_SUMMARY_FILE_NAME = 'usage-summary.jsonl'
export const ARCHIVE_DIR_NAME = 'archive'
export const SKILL_HISTORY_DIR_NAME = '.history'
export const RETENTION_DEFAULTS = Object.freeze({ usageDays: 30, archiveDays: 90, skillVersions: 3 })

const DAY_MS = 86400000

function nowMsOf(options) {
  if (options && options.now instanceof Date) return options.now.getTime()
  if (options && Number.isFinite(Number(options.now)) && Number(options.now) > 0) return Number(options.now)
  return Date.now()
}

function daysOf(options, key) {
  const raw = options && options[key]
  const value = Number(raw)
  return Number.isFinite(value) && value >= 0 ? value : RETENTION_DEFAULTS[key]
}

function stampOf(ms) {
  return new Date(ms).toISOString().replace(/[:.]/gu, '-')
}

function safeJsonLine(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

function readLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '')
  } catch {
    return []
  }
}

function rowTimeOf(row) {
  for (const key of ['deleted_at', 'superseded_at', 'retired_at', 'updated_at', 'ts']) {
    const parsed = Date.parse(String((row && row[key]) || ''))
    if (Number.isFinite(parsed)) return parsed
  }
  return NaN
}

export function isHiddenRow(row) {
  return Boolean(row && (row.deleted_at || row.superseded_by || row.retired_at))
}

function activeRowsOf(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => !isHiddenRow(row))
}

/** 目录总体积（不含 .git，避免把版本历史算进「数据占用」）。 */
export function treeUsageOf(dir) {
  let bytes = 0
  let files = 0
  const walk = (current) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        files += 1
        try {
          bytes += fs.statSync(full).size
        } catch {
          // 读不到大小就当 0。
        }
      }
    }
  }
  walk(String(dir || ''))
  return { bytes, files }
}

/** 用法日志：按天+工具折叠 30 天前的旧行。 */
function planUsage(dataDir, nowMs, usageDays) {
  const current = path.join(dataDir, USAGE_FILE_NAME)
  const rotated = current + '.1'
  const cutoff = nowMs - usageDays * DAY_MS
  const summary = new Map()
  let total = 0
  let foldBytes = 0
  let fold = 0
  let keep = 0
  for (const file of [rotated, current]) {
    for (const line of readLines(file)) {
      const row = safeJsonLine(line)
      total += 1
      const at = Date.parse(String((row && row.at) || ''))
      const old = Number.isFinite(at) && at < cutoff
      if (old) {
        fold += 1
        foldBytes += Buffer.byteLength(line, 'utf8') + 1
        const day = String((row && row.at) || '').slice(0, 10)
        const tool = String((row && row.tool) || 'unknown')
        const key = day + '\u0000' + tool
        summary.set(key, (summary.get(key) || 0) + 1)
      } else {
        keep += 1
      }
    }
  }
  return {
    file: current,
    total,
    fold,
    keep,
    bytes: foldBytes,
    rows: [...summary.entries()].map(([key, count]) => {
      const parts = key.split('\u0000')
      return { day: parts[0], tool: parts[1], count }
    }),
  }
}

function planArchive(dataDir, nowMs, archiveDays) {
  const store = readStore(dataDir)
  const rows = Array.isArray(store.experiences) ? store.experiences : []
  const cutoff = nowMs - archiveDays * DAY_MS
  const candidates = []
  let bytes = 0
  for (const row of rows) {
    if (!isHiddenRow(row)) continue
    const stamp = rowTimeOf(row)
    if (!Number.isFinite(stamp) || stamp >= cutoff) continue
    candidates.push(row)
    bytes += Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
  }
  return {
    active: activeRowsOf(rows).length,
    total: rows.length,
    count: candidates.length,
    bytes,
    rows: candidates,
  }
}

function archiveEntriesOf(dataDir) {
  try {
    const index = JSON.parse(fs.readFileSync(path.join(dataDir, ARCHIVE_DIR_NAME, 'index.json'), 'utf8'))
    return (Array.isArray(index.entries) ? index.entries : []).map((entry) => ({
      file: String(entry.file || ''),
      count: Number(entry.count) || 0,
      created: String(entry.created || ''),
      restoredAt: String(entry.restoredAt || ''),
    })).filter((entry) => entry.file !== '')
  } catch {
    return []
  }
}

function findHistoryDirs(root) {
  const out = []
  const walk = (current) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const full = path.join(current, entry.name)
      if (entry.name === SKILL_HISTORY_DIR_NAME) out.push(full)
      else walk(full)
    }
  }
  walk(root)
  return out
}

function historyFilesOf(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.md')).sort().map((name) => path.join(dir, name))
  } catch {
    return []
  }
}

function planSkills(dataDir, keepVersions) {
  const historyFiles = []
  let prunable = 0
  let bytes = 0
  for (const dir of findHistoryDirs(path.join(dataDir, 'skills'))) {
    const files = historyFilesOf(dir)
    historyFiles.push(...files)
    prunable += Math.max(0, files.length - keepVersions)
  }
  for (const file of historyFiles) {
    try {
      bytes += fs.statSync(file).size
    } catch {
      // 忽略。
    }
  }
  return { historyFiles: historyFiles.length, prunable, bytes }
}

/** 只读清单：设置页「立即整理」先看这个，再决定执不执行。 */
export function planRetention(dataDir, options = {}) {
  const dir = String(dataDir || '')
  const nowMs = nowMsOf(options)
  const usageDays = daysOf(options, 'usageDays')
  const archiveDays = daysOf(options, 'archiveDays')
  const skillVersions = daysOf(options, 'skillVersions')
  const usage = planUsage(dir, nowMs, usageDays)
  const archive = planArchive(dir, nowMs, archiveDays)
  const skills = planSkills(dir, skillVersions)
  const total = treeUsageOf(dir)
  return {
    dir,
    now: new Date(nowMs).toISOString(),
    policy: { usageDays, archiveDays, skillVersions },
    usage: { file: USAGE_FILE_NAME, total: usage.total, fold: usage.fold, keep: usage.keep, bytes: usage.bytes, summaryRows: usage.rows.length },
    archive: { count: archive.count, bytes: archive.bytes, active: archive.active, total: archive.total, files: archiveEntriesOf(dir) },
    skills,
    total,
    git: { isRepo: fs.existsSync(path.join(dir, '.git')) },
  }
}

function appendArchive(dataDir, rows, nowMs) {
  const archiveDir = path.join(dataDir, ARCHIVE_DIR_NAME)
  fs.mkdirSync(archiveDir, { recursive: true })
  const stamp = stampOf(nowMs)
  let file = path.join(archiveDir, stamp + '.jsonl')
  if (fs.existsSync(file)) file = path.join(archiveDir, stamp + '-' + process.pid + '.jsonl')
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  const indexFile = path.join(archiveDir, 'index.json')
  let index = { entries: [] }
  try {
    const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    if (parsed && Array.isArray(parsed.entries)) index = parsed
  } catch {
    // 没有/坏了就重建一份。
  }
  index.entries.push({
    file: path.relative(dataDir, file).split(path.sep).join('/'),
    created: new Date(nowMs).toISOString(),
    count: rows.length,
    ids: rows.map((row) => String(row.id || '')).filter((id) => id !== '').slice(0, 200),
  })
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n', 'utf8')
  return { file, count: rows.length }
}

export async function applyRetention(dataDir, options = {}) {
  const dir = String(dataDir || '')
  const nowMs = nowMsOf(options)
  const usageDays = daysOf(options, 'usageDays')
  const archiveDays = daysOf(options, 'archiveDays')
  const skillVersions = daysOf(options, 'skillVersions')
  const usagePlan = planUsage(dir, nowMs, usageDays)
  const archivePlan = planArchive(dir, nowMs, archiveDays)
  const before = treeUsageOf(dir)
  const activeBefore = archivePlan.active

  let git = { skipped: true, committed: false, reason: '没有 git 仓库' }
  if (options.commit !== false && fs.existsSync(path.join(dir, '.git'))) {
    const committed = await gitCommit(dir, readGitConfig(), {
      message: options.message || '整理前备份（B-16 数据体积治理）',
    })
    if (!committed || committed.ok !== true) {
      return { ok: false, reason: '整理前提交失败（未动数据）：' + ((committed && committed.reason) || '未知原因'), git: committed || null }
    }
    git = committed
  }

  // ① 用法日志折叠：先写摘要，再截断原文件。
  let folded = 0
  if (usagePlan.fold > 0) {
    const cutoff = nowMs - usageDays * DAY_MS
    const current = path.join(dir, USAGE_FILE_NAME)
    const rotated = current + '.1'
    const keepLines = []
    for (const file of [rotated, current]) {
      for (const line of readLines(file)) {
        const row = safeJsonLine(line)
        const at = Date.parse(String((row && row.at) || ''))
        if (Number.isFinite(at) && at < cutoff) folded += 1
        else keepLines.push(line)
      }
    }
    if (usagePlan.rows.length > 0) {
      const summaryFile = path.join(dir, USAGE_SUMMARY_FILE_NAME)
      const lines = usagePlan.rows.map((item) => JSON.stringify({ day: item.day, tool: item.tool, count: item.count }))
      fs.appendFileSync(summaryFile, lines.join('\n') + '\n', 'utf8')
    }
    fs.writeFileSync(current, keepLines.length > 0 ? keepLines.join('\n') + '\n' : '', 'utf8')
    try { fs.rmSync(rotated, { force: true }) } catch { /* 已不存在 */ }
  }

  // ② 隐藏行归档：先落归档文件，再整库重写；active 条数必须前后一致。
  let archive = { count: 0, file: '' }
  if (archivePlan.rows.length > 0) {
    archive = appendArchive(dir, archivePlan.rows, nowMs)
    const store = readStore(dir)
    const doomed = new Set(archivePlan.rows.map((row) => String(row.id || '')))
    const kept = (Array.isArray(store.experiences) ? store.experiences : []).filter((row) => !(doomed.has(String(row.id || '')) && isHiddenRow(row)))
    const activeKept = activeRowsOf(kept).length
    if (activeKept !== activeBefore) {
      throw new Error('归档前活跃条数 ' + activeBefore + '，归档后 ' + activeKept + '，拒绝写库')
    }
    writeStore(dir, { ...store, experiences: kept })
  }

  // ③ 技能历史版本：每个 .history 目录只留最近 N 份。
  let pruned = 0
  for (const historyDir of findHistoryDirs(path.join(dir, 'skills'))) {
    const files = historyFilesOf(historyDir)
    const extra = files.slice(0, Math.max(0, files.length - skillVersions))
    for (const file of extra) {
      try { fs.rmSync(file, { force: true }); pruned += 1 } catch { /* 删不掉就下次 */ }
    }
  }

  const after = treeUsageOf(dir)
  const storeAfter = readStore(dir)
  const activeAfter = activeRowsOf(storeAfter.experiences).length
  return {
    ok: true,
    git,
    folded,
    archive: { count: archive.count, file: archive.file === '' ? '' : path.relative(dir, archive.file).split(path.sep).join('/') },
    skills: { pruned },
    activeBefore,
    activeAfter,
    activeUnchanged: activeBefore === activeAfter,
    bytesBefore: before.bytes,
    bytesAfter: after.bytes,
    filesBefore: before.files,
    filesAfter: after.files,
    freedBytes: Math.max(0, before.bytes - after.bytes),
  }
}

/** 还原一个归档文件：把行追加回库并整库重写；同一条只还原一次。 */
export function restoreArchive(dataDir, archiveFile) {
  const dir = String(dataDir || '')
  const archiveDir = path.join(dir, ARCHIVE_DIR_NAME)
  const target = path.resolve(dir, String(archiveFile || ''))
  if (!target.startsWith(path.resolve(archiveDir) + path.sep)) throw new Error('归档路径不在 archive/ 内')
  const rows = readLines(target).map(safeJsonLine).filter((row) => row !== null)
  if (rows.length === 0) return { ok: false, reason: '归档文件为空或不存在', restored: 0 }
  const store = readStore(dir)
  const have = new Set((Array.isArray(store.experiences) ? store.experiences : []).map((row) => String(row.id || '')))
  const missing = rows.filter((row) => !have.has(String(row.id || '')))
  if (missing.length > 0) writeStore(dir, { ...store, experiences: [...store.experiences, ...missing] })
  const indexFile = path.join(archiveDir, 'index.json')
  try {
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
    const rel = path.relative(dir, target).split(path.sep).join('/')
    for (const entry of Array.isArray(index.entries) ? index.entries : []) {
      if (entry.file === rel && !entry.restoredAt) entry.restoredAt = new Date().toISOString()
    }
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 2) + '\n', 'utf8')
  } catch {
    // 索引坏了不影响还原本身。
  }
  return { ok: true, restored: missing.length, skipped: rows.length - missing.length }
}
