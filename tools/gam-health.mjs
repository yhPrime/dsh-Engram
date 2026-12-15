#!/usr/bin/env node
/**
 * GAM 记录链路只读健康报告（P0-A5）。
 *
 * 纯只读：只用 fs 读与 stat，绝不 import/调用 openIngest/openGamStore/openGraphStore 等
 * 会 mkdir / repair / 加锁的写入口。支持 --data-dir <path>、--json、--no-sessions、--now <ms>。
 *
 * 也导出 hashTree / foldQueue / buildHealthReport / resolveDataDir 供 gam-replay.mjs 与测试复用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { canonicalJson, sha256Hex } from '../kernel/event/event-log.js'

export const HEALTH_TOOL_VERSION = 2
const GENESIS_HASH = '0'.repeat(64)
const MAX_CHAIN_ERROR_SAMPLES = 5

function expandHome(value, home = os.homedir()) {
  const raw = String(value || '').trim()
  if (raw === '') return ''
  return path.resolve(raw.replace(/^~(?=$|[\\/])/u, home))
}

function envHome(env = process.env, home = os.homedir()) {
  const raw = String((env && env.DSH_HOME) || '').trim()
  return raw === '' ? path.join(home, '.dsh') : path.resolve(raw.replace(/^~(?=$|[\\/])/u, home))
}

/** 与 kernel/settings.js resolveEngramDataDir 同口径（此处独立实现，避免 import 任何写入口）。 */
export function resolveDataDir(options = {}) {
  const env = options.env || process.env
  const home = options.home || os.homedir()
  const explicit = String(options.dataDir || '').trim()
  if (explicit !== '') return { dataDir: expandHome(explicit, home), source: '--data-dir' }
  const fromEnv = String((env && env.ENGRAM_DATA_DIR) || '').trim()
  if (fromEnv !== '') return { dataDir: expandHome(fromEnv, home), source: 'ENGRAM_DATA_DIR' }
  try {
    const settingsFile = path.join(envHome(env, home), 'engram', 'settings.json')
    const parsed = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    const currentRoot = String((parsed && parsed.currentRoot) || '').trim()
    if (currentRoot !== '') return { dataDir: expandHome(currentRoot, home), source: 'settings.currentRoot' }
  } catch {
    // 设置缺失/损坏：落默认。
  }
  return { dataDir: path.join(envHome(env, home), '.exp'), source: 'default' }
}

/** 真实数据根候选（重放守卫用）：配置根、ENGRAM_DATA_DIR、~/.dsh/.exp、~/WorkDeepSeek/.exp。 */
export function detectRealRoots(options = {}) {
  const env = options.env || process.env
  const home = options.home || os.homedir()
  const roots = new Set()
  const add = (value) => {
    const expanded = expandHome(value, home)
    if (expanded !== '') roots.add(expanded)
  }
  const resolved = resolveDataDir({ env, home })
  add(resolved.dataDir)
  add(env && env.ENGRAM_DATA_DIR)
  add(path.join(home, 'WorkDeepSeek', '.exp'))
  add(path.join(home, '.dsh', '.exp'))
  add(path.join(envHome(env, home), '.exp'))
  return [...roots]
}

function canonicalPath(value) {
  const resolved = path.resolve(String(value || ''))
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

function pathKey(value) {
  const canonical = canonicalPath(value)
  return process.platform === 'win32' ? canonical.toLowerCase() : canonical
}

export function samePath(left, right) {
  return pathKey(left) === pathKey(right)
}

/* ------------------------------------------------------------------ */
/* 时间与 JSONL 容错读取                                               */
/* ------------------------------------------------------------------ */

/** 时间归一：支持 epoch 毫秒（数字/数字串）、ISO 字符串、Date 对象；无效返回 null。 */
export function normalizeTime(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    const ms = value.getTime()
    return Number.isFinite(ms) ? { ms, iso: new Date(ms).toISOString() } : null
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null
    const ms = value < 1e11 ? value * 1000 : value
    return { ms, iso: new Date(ms).toISOString() }
  }
  const raw = String(value).trim()
  if (raw === '') return null
  if (/^\d+(\.\d+)?$/u.test(raw)) {
    const num = Number(raw)
    if (!Number.isFinite(num) || num <= 0) return null
    const ms = num < 1e11 ? num * 1000 : num
    return { ms, iso: new Date(ms).toISOString() }
  }
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? { ms: parsed, iso: new Date(parsed).toISOString() } : null
}

function safeReadText(file) {
  try {
    return { exists: true, text: fs.readFileSync(file, 'utf8'), bytes: fs.statSync(file).size, mtimeMs: fs.statSync(file).mtimeMs, error: null }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { exists: false, text: '', bytes: 0, mtimeMs: null, error: null }
    return { exists: fs.existsSync(file), text: '', bytes: 0, mtimeMs: null, error: error && error.message ? error.message : String(error) }
  }
}

/**
 * 容错读 JSONL：坏行不抛错，记录行号；tailCorrupt 表示最后一个非空物理行是坏行。
 * 只读。
 */
export function readJsonlTolerant(file) {
  const read = safeReadText(file)
  const out = { exists: read.exists, bytes: read.bytes, mtimeMs: read.mtimeMs, error: read.error, records: [], values: [], badLines: [], nonEmptyLines: 0, tailCorrupt: false }
  if (!read.exists || read.text === '') return out
  const lines = read.text.split('\n')
  let lastNonEmptyIndex = -1
  for (let index = 0; index < lines.length; index += 1) if (lines[index].trim() !== '') lastNonEmptyIndex = index
  out.nonEmptyLines = lastNonEmptyIndex + 1
  // 实际非空行数
  let count = 0
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line.trim() === '') continue
    count += 1
    try {
      const value = JSON.parse(line)
      out.records.push({ line: index + 1, value })
      out.values.push(value)
    } catch (error) {
      out.badLines.push({ line: index + 1, error: error && error.message ? error.message.slice(0, 120) : 'parse error' })
      if (index === lastNonEmptyIndex) out.tailCorrupt = true
    }
  }
  out.nonEmptyLines = count
  return out
}

/* ------------------------------------------------------------------ */
/* 目录 hash（全量留痕、备份校验）                                     */
/* ------------------------------------------------------------------ */

/** 递归列目录项（相对路径、排序），目录项本身也记入以覆盖空目录。只读。 */
export function listTree(root) {
  const base = path.resolve(String(root || ''))
  const entries = []
  function walk(dir, rel) {
    let items
    try {
      items = fs.readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      if (error && error.code === 'ENOENT' && rel === '') return
      throw error
    }
    items.sort((a, b) => a.name.localeCompare(b.name))
    for (const item of items) {
      const abs = path.join(dir, item.name)
      const childRel = rel === '' ? item.name : rel + '/' + item.name
      let stat
      try {
        stat = fs.lstatSync(abs)
      } catch {
        continue
      }
      if (item.isDirectory()) {
        entries.push({ rel: childRel, type: 'dir', bytes: 0, sha256: null })
        walk(abs, childRel)
      } else if (item.isFile()) {
        const hash = crypto.createHash('sha256')
        let bytes = 0
        let fd = null
        try {
          fd = fs.openSync(abs, 'r')
          const buf = Buffer.allocUnsafe(1 << 16)
          for (;;) {
            const n = fs.readSync(fd, buf, 0, buf.length, null)
            if (n <= 0) break
            hash.update(buf.subarray(0, n))
            bytes += n
          }
        } finally {
          if (fd !== null) try { fs.closeSync(fd) } catch { /* ignore */ }
        }
        entries.push({ rel: childRel, type: 'file', bytes, sha256: hash.digest('hex') })
      } else if (item.isSymbolicLink()) {
        let target = ''
        try { target = fs.readlinkSync(abs) } catch { target = '' }
        entries.push({ rel: childRel, type: 'link', bytes: Buffer.byteLength(target), sha256: crypto.createHash('sha256').update(target).digest('hex') })
      } else {
        entries.push({ rel: childRel, type: 'other', bytes: stat && stat.size ? stat.size : 0, sha256: null })
      }
    }
  }
  const exists = fs.existsSync(base)
  if (exists) walk(base, '')
  const digest = crypto.createHash('sha256')
  let files = 0
  let dirs = 0
  let bytes = 0
  for (const entry of entries) {
    if (entry.type === 'file') { files += 1; bytes += entry.bytes }
    if (entry.type === 'dir') dirs += 1
    digest.update(entry.type + '\u0000' + entry.rel + '\u0000' + (entry.sha256 || '') + '\n')
  }
  return {
    algorithm: 'sha256-tree-v1',
    root: base,
    exists,
    files,
    dirs,
    bytes,
    entries: entries.length,
    hash: digest.digest('hex'),
    items: entries,
  }
}

export function hashTree(root, options = {}) {
  const result = listTree(root)
  if (options.withItems === true) return result
  const { items, ...summary } = result
  return summary
}

/* ------------------------------------------------------------------ */
/* 队列折叠（旧 job/complete + 新 retry/quarantine）                   */
/* ------------------------------------------------------------------ */

function errorCodeOf(record) {
  return record && record.error && record.error.code ? String(record.error.code) : 'CONSOLIDATION_FAILED'
}

/**
 * 与 kernel/consolidate/ingest.js loadQueue 同口径折叠：
 *  - {type:"job"} 建项，status=pending，attempts=0；
 *  - {type:"complete"} → complete（清 nextRetryAt）；
 *  - {type:"retry",key,ts,error:{code},attempts,nextRetryAt} → retry；
 *  - {type:"quarantine",key,ts,error:{code},attempts,retryable} → quarantined + deadLetter 回执；
 *  - 终态（complete/quarantined）后的事件忽略；孤儿事件/未知类型/坏记录只计数。
 * 额外派生 completedAt 供报告展示（引擎不存该字段）。
 */
export function foldQueue(records) {
  const jobs = new Map()
  const summary = { jobRecords: 0, completeRecords: 0, retryRecords: 0, quarantineRecords: 0, orphanEvents: 0, ignoredAfterTerminal: 0, duplicateJobRecords: 0, unknownRecords: 0, invalidRecords: 0 }
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) { summary.invalidRecords += 1; continue }
    const type = String(record.type || '')
    if (type === 'job') {
      if (!record.key) { summary.invalidRecords += 1; continue }
      summary.jobRecords += 1
      // 与 kernel/consolidate/ingest.js loadQueue 同口径：重复 job 行不重置已回放出的状态（至少一次投递/手工重放不倒退进度）。
      if (jobs.has(record.key)) { summary.duplicateJobRecords += 1; continue }
      jobs.set(record.key, {
        ...record,
        status: 'pending',
        attempts: 0,
        lastError: null,
        nextRetryAt: null,
        quarantinedAt: null,
        deadLetter: null,
        completedAt: null,
      })
      continue
    }
    if (type !== 'complete' && type !== 'retry' && type !== 'quarantine') { summary.unknownRecords += 1; continue }
    if (type === 'complete') summary.completeRecords += 1
    if (type === 'retry') summary.retryRecords += 1
    if (type === 'quarantine') summary.quarantineRecords += 1
    if (!record.key || !jobs.has(record.key)) { summary.orphanEvents += 1; continue }
    const job = jobs.get(record.key)
    if (job.status === 'complete' || job.status === 'quarantined') { summary.ignoredAfterTerminal += 1; continue }
    if (type === 'complete') {
      job.status = 'complete'
      job.nextRetryAt = null
      const at = Number(record.ts ?? record.at)
      job.completedAt = Number.isFinite(at) ? at : (normalizeTime(record.ts) ? normalizeTime(record.ts).ms : null)
    } else if (type === 'retry') {
      const attempts = Number.isFinite(Number(record.attempts)) && Number(record.attempts) > 0 ? Number(record.attempts) : job.attempts + 1
      const ts = normalizeTime(record.ts ?? record.at)
      const next = Number(record.nextRetryAt)
      job.status = 'retry'
      job.attempts = attempts
      job.lastError = { code: errorCodeOf(record), at: ts ? ts.ms : null }
      job.nextRetryAt = Number.isFinite(next) ? next : (ts ? ts.ms : null)
      job.quarantinedAt = null
      job.deadLetter = null
    } else {
      const attempts = Number.isFinite(Number(record.attempts)) && Number(record.attempts) > 0 ? Number(record.attempts) : job.attempts + 1
      const ts = normalizeTime(record.ts ?? record.at)
      const at = ts ? ts.ms : 0
      const code = errorCodeOf(record)
      job.status = 'quarantined'
      job.attempts = attempts
      job.lastError = { code, at: ts ? ts.ms : null }
      job.nextRetryAt = null
      job.quarantinedAt = at
      job.deadLetter = { at, code, attempts }
    }
  }
  const counts = { complete: 0, pending: 0, retry: 0, quarantine: 0 }
  for (const job of jobs.values()) {
    if (job.status === 'complete') counts.complete += 1
    else if (job.status === 'retry') counts.retry += 1
    else if (job.status === 'quarantined') counts.quarantine += 1
    else counts.pending += 1
  }
  return { jobs, counts, summary, totalJobs: jobs.size, backlog: counts.pending + counts.retry }
}

function jobReport(job, nowMs) {
  const created = normalizeTime(job.createdAt) || normalizeTime(job.ts)
  const next = normalizeTime(job.nextRetryAt)
  const quarantined = normalizeTime(job.quarantinedAt)
  const lastErrorAt = normalizeTime(job.lastError && job.lastError.at)
  const ageMs = created ? Math.max(0, nowMs - created.ms) : null
  const finishedAt = normalizeTime(job.completedAt)
  return {
    key: job.key,
    keyShort: String(job.key || '').slice(0, 12),
    sessionId: job.sessionId === undefined || job.sessionId === null ? null : String(job.sessionId),
    reason: job.reason === undefined ? null : job.reason,
    status: job.status,
    createdAt: created ? created.ms : null,
    createdAtIso: created ? created.iso : null,
    ageMs,
    ageHours: ageMs === null ? null : Number((ageMs / 3600000).toFixed(2)),
    attempts: Number.isFinite(Number(job.attempts)) ? Number(job.attempts) : 0,
    lastErrorCode: job.lastError && job.lastError.code ? String(job.lastError.code) : null,
    lastErrorAt,
    nextRetryAt: job.status === 'retry' && next ? next.ms : null,
    nextRetryAtIso: job.status === 'retry' && next ? next.iso : null,
    retryDue: job.status === 'retry' && next ? next.ms <= nowMs : null,
    retryInMs: job.status === 'retry' && next ? Math.max(0, next.ms - nowMs) : null,
    quarantinedAt: quarantined ? quarantined.ms : null,
    quarantinedAtIso: quarantined ? quarantined.iso : null,
    deadLetter: Boolean(job.deadLetter),
    deadLetterCode: job.deadLetter && job.deadLetter.code ? String(job.deadLetter.code) : null,
    completedAt: finishedAt ? finishedAt.ms : null,
    tokens: Number.isFinite(Number(job.tokens)) ? Number(job.tokens) : null,
    entries: Number.isFinite(Number(job.entries)) ? Number(job.entries) : null,
    startSeq: Number.isFinite(Number(job.startSeq)) ? Number(job.startSeq) : null,
    endSeq: Number.isFinite(Number(job.endSeq)) ? Number(job.endSeq) : null,
    pageId: job.pageId ? String(job.pageId) : null,
  }
}

function emptyQueueReport(nowMs) {
  return {
    queueFile: { exists: false, bytes: 0, mtimeMs: null, records: 0, badLines: [], tailCorrupt: false, nonEmptyLines: 0 },
    counts: { complete: 0, pending: 0, retry: 0, quarantine: 0 },
    totalJobs: 0,
    activeBacklog: 0,
    deadLetterCount: 0,
    oldestActiveJob: null,
    activeJobs: [],
    quarantinedJobs: [],
    fold: { jobRecords: 0, completeRecords: 0, retryRecords: 0, quarantineRecords: 0, orphanEvents: 0, ignoredAfterTerminal: 0, duplicateJobRecords: 0, unknownRecords: 0, invalidRecords: 0 },
  }
}

/* ------------------------------------------------------------------ */
/* 各部分统计                                                          */
/* ------------------------------------------------------------------ */

function inspectPages(gamRoot) {
  const dir = path.join(gamRoot, 'pages')
  const out = { dir, exists: fs.existsSync(dir), totalPages: 0, corruptPages: 0, utterancePages: 0, importedPages: 0, latestCreatedAt: null, latestCreatedAtIso: null, latestPage: null, latestMtime: null, latestMtimeIso: null, latestMtimePage: null, invalidTimes: 0 }
  let latestMs = -Infinity
  let latestMtime = -Infinity
  function walk(current) {
    let items
    try { items = fs.readdirSync(current, { withFileTypes: true }) } catch { return }
    for (const item of items) {
      const abs = path.join(current, item.name)
      if (item.isDirectory()) { walk(abs); continue }
      if (!item.isFile() || !item.name.endsWith('.json')) continue
      out.totalPages += 1
      let meta = null
      try { meta = JSON.parse(fs.readFileSync(abs, 'utf8')) } catch { out.corruptPages += 1; continue }
      if (meta && meta.sessionId !== null && meta.sessionId !== undefined && String(meta.sessionId) !== '') out.utterancePages += 1
      else out.importedPages += 1
      const created = normalizeTime(meta && (meta.createdAt !== undefined ? meta.createdAt : meta.updatedAt))
      if (created) {
        if (created.ms > latestMs) {
          latestMs = created.ms
          out.latestCreatedAt = created.ms
          out.latestCreatedAtIso = created.iso
          out.latestPage = { pageId: meta.pageId || null, sessionId: meta.sessionId === undefined ? null : meta.sessionId, createdAt: created.ms, createdAtIso: created.iso, file: path.relative(gamRoot, abs).split(path.sep).join('/') }
        }
      } else if (meta) out.invalidTimes += 1
      let stat = null
      try { stat = fs.statSync(abs) } catch { stat = null }
      if (stat && stat.mtimeMs > latestMtime) {
        latestMtime = stat.mtimeMs
        out.latestMtime = stat.mtimeMs
        out.latestMtimeIso = new Date(stat.mtimeMs).toISOString()
        out.latestMtimePage = { pageId: meta && meta.pageId ? meta.pageId : null, sessionId: meta && meta.sessionId !== undefined ? meta.sessionId : null, file: path.relative(gamRoot, abs).split(path.sep).join('/') }
      }
    }
  }
  if (out.exists) walk(dir)
  return out
}

function estimateTokens(text) {
  const value = String(text || '')
  if (!value) return 0
  return Math.max(1, Math.ceil(Buffer.byteLength(value, 'utf8') / 4))
}

function inspectBuffers(gamRoot, nowMs) {
  const dir = path.join(gamRoot, 'ingest')
  const out = { dir, exists: fs.existsSync(dir), totalEntries: 0, totalBytes: 0, totalTokens: 0, corruptFiles: 0, buffers: [] }
  if (!out.exists) return out
  let names = []
  try { names = fs.readdirSync(dir).filter((name) => /^buffer(?:\..+)?\.jsonl$/u.test(name)) } catch { names = [] }
  for (const name of names.sort()) {
    const match = /^buffer(?:\.(.+))?\.jsonl$/u.exec(name)
    const sessionKey = match && match[1] ? match[1] : 'default'
    const parsed = readJsonlTolerant(path.join(dir, name))
    let tokens = 0
    let entries = 0
    let latestTs = null
    let latestSeq = null
    let latestSourceSeq = null
    let latestRole = null
    let latestTurn = null
    let invalidEntries = 0
    for (const record of parsed.values) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) { invalidEntries += 1; continue }
      if (typeof record.text !== 'string') { invalidEntries += 1; continue }
      entries += 1
      tokens += Number.isFinite(Number(record.tokens)) ? Number(record.tokens) : estimateTokens(record.text)
      const ts = normalizeTime(record.ts)
      if (ts && (latestTs === null || ts.ms > latestTs)) latestTs = ts.ms
      if (Number.isFinite(Number(record.seq))) latestSeq = Math.max(latestSeq === null ? -Infinity : latestSeq, Number(record.seq))
      if (Number.isFinite(Number(record.sourceSeq))) latestSourceSeq = Math.max(latestSourceSeq === null ? -Infinity : latestSourceSeq, Number(record.sourceSeq))
      latestRole = record.role === undefined ? latestRole : String(record.role)
      latestTurn = Number.isFinite(Number(record.turn)) ? Number(record.turn) : latestTurn
    }
    if (parsed.badLines.length > 0) out.corruptFiles += 1
    out.totalEntries += entries
    out.totalBytes += parsed.bytes
    out.totalTokens += tokens
    out.buffers.push({
      file: name,
      sessionKey,
      legacyDefault: name === 'buffer.jsonl',
      exists: parsed.exists,
      bytes: parsed.bytes,
      entries,
      tokens,
      invalidEntries,
      latestTs,
      latestTsIso: latestTs === null ? null : new Date(latestTs).toISOString(),
      latestAgeMs: latestTs === null ? null : Math.max(0, nowMs - latestTs),
      latestSeq,
      latestSourceSeq,
      latestRole,
      latestTurn,
      badLines: parsed.badLines,
      tailCorrupt: parsed.tailCorrupt,
      mtimeMs: parsed.mtimeMs,
      error: parsed.error,
    })
  }
  out.buffers.sort((a, b) => (b.latestTs || 0) - (a.latestTs || 0) || a.file.localeCompare(b.file))
  return out
}

function inspectState(gamRoot) {
  const file = path.join(gamRoot, 'ingest', 'state.json')
  const out = { file, exists: false, corrupt: false, error: null, phase: null, lastConsolidatedKey: null, updatedAt: null, updatedAtIso: null, lastSourceSeqBySession: {}, lastSealKey: null, lastSourceSeq: null }
  const read = safeReadText(file)
  if (!read.exists) return out
  out.exists = true
  if (read.error) { out.corrupt = true; out.error = read.error; return out }
  let parsed = null
  try { parsed = JSON.parse(read.text) } catch (error) { out.corrupt = true; out.error = error && error.message ? error.message : String(error); return out }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { out.corrupt = true; out.error = 'state.json is not an object'; return out }
  out.phase = parsed.phase === undefined ? null : parsed.phase
  out.lastConsolidatedKey = parsed.lastConsolidatedKey === undefined ? null : parsed.lastConsolidatedKey
  out.lastSealKey = parsed.lastSealKey === undefined ? null : parsed.lastSealKey
  out.lastSourceSeq = Number.isFinite(Number(parsed.lastSourceSeq)) ? Number(parsed.lastSourceSeq) : null
  const updated = normalizeTime(parsed.updatedAt)
  out.updatedAt = updated ? updated.ms : null
  out.updatedAtIso = updated ? updated.iso : null
  const map = parsed.lastSourceSeqBySession
  if (map && typeof map === 'object' && !Array.isArray(map)) {
    for (const [key, value] of Object.entries(map)) {
      const num = Number(value)
      if (Number.isFinite(num) && num >= 0) out.lastSourceSeqBySession[key] = num
    }
  }
  return out
}

function recordTime(record) {
  if (!record || typeof record !== 'object') return null
  const candidates = [record.ts, record.updatedAt, record.createdAt, record.at, record.node && record.node.updatedAt, record.node && record.node.createdAt]
  for (const candidate of candidates) {
    const time = normalizeTime(candidate)
    if (time) return time
  }
  return null
}

function inspectGraphLog(gamRoot, name, idField) {
  const file = path.join(gamRoot, 'graph', name)
  const parsed = readJsonlTolerant(file)
  const ids = new Set()
  let latestMs = -Infinity
  let lastMs = null
  let lastSeq = null
  let maxSeq = null
  let invalidRecords = 0
  let lastRecordAt = null
  for (const record of parsed.values) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) { invalidRecords += 1; continue }
    const time = recordTime(record)
    if (time) {
      lastMs = time.ms
      lastRecordAt = time.iso
      if (time.ms > latestMs) latestMs = time.ms
    }
    const seq = Number(record.seq)
    if (Number.isFinite(seq)) { maxSeq = maxSeq === null ? seq : Math.max(maxSeq, seq); lastSeq = seq }
    const id = record[idField]
    if (id) ids.add(String(id))
  }
  return {
    file,
    exists: parsed.exists,
    bytes: parsed.bytes,
    mtimeMs: parsed.mtimeMs,
    mtimeIso: parsed.mtimeMs === null ? null : new Date(parsed.mtimeMs).toISOString(),
    records: parsed.values.length - invalidRecords,
    unique: ids.size,
    latestTs: latestMs === -Infinity ? null : latestMs,
    latestTsIso: latestMs === -Infinity ? null : new Date(latestMs).toISOString(),
    lastTs: lastMs,
    lastTsIso: lastRecordAt,
    lastSeq,
    maxSeq,
    badLines: parsed.badLines,
    tailCorrupt: parsed.tailCorrupt,
    invalidRecords,
  }
}

/**
 * 纯函数：逐条按 kernel/graph/graph-store.js verify() 同口径校验图链。
 * 规则：seq 从 1 递增（每条之后 expected=本条 seq+1）；首条 prev=64 个 0；
 * 之后 prev 应为上一条存储的 hash；hash 应为记录去掉 hash 后的 canonical JSON 的 sha256。
 * 只读已解析的 readJsonlTolerant 结果；坏行/非法记录/读错误计入 errors，不抛出。
 */
export function verifyGraphChain(parsed) {
  const input = parsed && typeof parsed === 'object' ? parsed : {}
  const exists = input.exists !== false
  const byReason = { seqMismatch: 0, prevMismatch: 0, hashMismatch: 0, invalidRecord: 0, readError: 0 }
  const firstErrors = []
  const firstErrorSeqs = []
  let errors = 0
  let expectedSeq = 1
  let expectedPrev = GENESIS_HASH
  let lastSeq = null
  const recordError = (reason, detail) => {
    byReason[reason] += 1
    errors += 1
    if (firstErrors.length < MAX_CHAIN_ERROR_SAMPLES) firstErrors.push({ reason, ...detail })
  }
  if (!exists) {
    return { exists: false, ok: true, records: 0, errors: 0, byReason, firstErrorSeqs, firstErrors, lastSeq: null, expectedNextSeq: expectedSeq }
  }
  if (input.error) recordError('readError', { line: null, seq: null, error: String(input.error) })
  const badLines = Array.isArray(input.badLines) ? input.badLines : []
  for (const bad of badLines) recordError('invalidRecord', { line: bad && bad.line !== undefined ? bad.line : null, seq: null })
  const entries = Array.isArray(input.records)
    ? input.records.map((entry) => ({ line: entry && entry.line !== undefined ? entry.line : null, value: entry ? entry.value : undefined }))
    : (Array.isArray(input.values) ? input.values : []).map((value) => ({ line: null, value }))
  let records = 0
  for (const { line, value: record } of entries) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      recordError('invalidRecord', { line, seq: null })
      continue
    }
    records += 1
    const seqValue = Number(record.seq)
    const seqLabel = Number.isFinite(seqValue) ? seqValue : null
    let recordBad = false
    if (seqValue !== expectedSeq) {
      recordBad = true
      recordError('seqMismatch', { line, seq: seqLabel, expected: expectedSeq, actual: record.seq === undefined ? null : record.seq })
    }
    if (record.prev !== expectedPrev) {
      recordBad = true
      recordError('prevMismatch', { line, seq: seqLabel, expected: expectedPrev, actual: record.prev === undefined ? null : record.prev })
    }
    let recomputed = null
    try {
      const { hash: _storedHash, ...rest } = record
      recomputed = sha256Hex(canonicalJson(rest))
      if (recomputed !== record.hash) {
        recordBad = true
        recordError('hashMismatch', { line, seq: seqLabel, expected: recomputed, actual: record.hash === undefined ? null : record.hash })
      }
    } catch (error) {
      recordBad = true
      recordError('hashMismatch', { line, seq: seqLabel, expected: null, actual: record.hash === undefined ? null : record.hash, error: error && error.message ? error.message : String(error) })
    }
    if (recordBad && firstErrorSeqs.length < MAX_CHAIN_ERROR_SAMPLES) firstErrorSeqs.push(seqLabel)
    if (Number.isFinite(seqValue)) { lastSeq = seqValue; expectedSeq = seqValue + 1 }
    expectedPrev = String(record.hash || '')
  }
  return { exists: true, ok: errors === 0, records, errors, byReason, firstErrorSeqs, firstErrors, lastSeq, expectedNextSeq: expectedSeq }
}

function inspectGraph(gamRoot) {
  const nodes = inspectGraphLog(gamRoot, 'nodes.jsonl', 'nodeId')
  const nodesParsed = readJsonlTolerant(path.join(gamRoot, 'graph', 'nodes.jsonl'))
  const nodeIds = new Set()
  for (const record of nodesParsed.values) {
    if (record && record.nodeId && (record.op === undefined || record.op === 'put')) nodeIds.add(String(record.nodeId))
  }
  nodes.unique = nodeIds.size
  const pointers = inspectGraphLog(gamRoot, 'pointers.jsonl', 'edgeId')
  const pointersParsed = readJsonlTolerant(path.join(gamRoot, 'graph', 'pointers.jsonl'))
  const edgeIds = new Set()
  for (const record of pointersParsed.values) {
    if (record && record.edgeId && (record.op === undefined || record.op === 'link')) edgeIds.add(String(record.edgeId))
  }
  pointers.unique = edgeIds.size
  const nodesChain = verifyGraphChain(nodesParsed)
  const pointersChain = verifyGraphChain(pointersParsed)
  const chainVerify = {
    ok: nodesChain.ok && pointersChain.ok,
    errors: nodesChain.errors + pointersChain.errors,
    nodes: nodesChain,
    pointers: pointersChain,
  }
  const quarantineDir = path.join(gamRoot, 'graph', 'quarantine')
  let graphQuarantineFiles = 0
  try { graphQuarantineFiles = fs.readdirSync(quarantineDir).filter((name) => name.endsWith('.json')).length } catch { graphQuarantineFiles = 0 }
  return { nodes, pointers, graphQuarantineFiles, chainVerify }
}

/* ------------------------------------------------------------------ */
/* 会话源只读探针（可选，--no-sessions 关闭）                          */
/* ------------------------------------------------------------------ */

function findSessionFileReadOnly(sessionId, sessionsRoot) {
  const raw = String(sessionId || '').trim()
  if (raw === '') return ''
  const bare = raw.startsWith('session-') ? raw.slice('session-'.length) : raw
  const names = [...new Set([raw, bare, 'session-' + bare].filter((name) => name !== ''))]
  const root = path.resolve(sessionsRoot)
  const candidates = []
  for (const name of names) candidates.push(path.join(root, name))
  let workspaces = []
  try { workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()) } catch { workspaces = [] }
  for (const workspace of workspaces) for (const name of names) candidates.push(path.join(root, workspace.name, name))
  for (const dir of candidates) {
    for (const name of ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.jsonl.zstd', 'session.jsonl']) {
      const file = path.join(dir, name)
      try { if (fs.statSync(file).isFile()) return file } catch { /* next */ }
    }
  }
  return ''
}

function hintOf(lastRole, lagCount, bufferRole) {
  if (lagCount > 0 && lastRole === 'user') return '最新用户话尚未进缓冲，且源最后一条是 user：最后答复可能未采'
  if (lagCount > 0) return '会话源有 ' + lagCount + ' 条原话尚未进缓冲（含最新 ' + (lastRole || '未知') + '）'
  if (lastRole === 'user' || (lastRole === '' && bufferRole === 'user')) return '最新已采原话最后一条是 user（无更新 assistant）：最后答复可能未采'
  if (lastRole === 'assistant') return '源最新一条 assistant 已采到游标'
  return '无可判定线索'
}

async function probeSessions({ state, buffers, gamRoot, env, home, nowMs, sessionsRoot }) {
  const root = sessionsRoot || path.join(envHome(env, home), 'sessions')
  const ids = new Set(Object.keys(state.lastSourceSeqBySession || {}))
  for (const buffer of buffers.buffers) if (buffer.sessionKey && buffer.sessionKey !== 'default') ids.add(buffer.sessionKey)
  const report = { enabled: true, sessionsRoot: root, available: false, sourceModule: null, sessions: [], hints: [] }
  let source = null
  try {
    source = await import('../kernel/source/session-source.js')
    report.sourceModule = 'kernel/source/session-source.js'
  } catch (error) {
    report.error = 'cannot load session-source: ' + (error && error.message ? error.message : String(error))
    return report
  }
  for (const sessionId of [...ids].sort()) {
    const cursor = Number.isFinite(Number(state.lastSourceSeqBySession[sessionId])) ? Number(state.lastSourceSeqBySession[sessionId]) : 0
    const buffer = buffers.buffers.find((item) => item.sessionKey === sessionId) || null
    const item = { sessionId, sessionIdShort: String(sessionId).slice(0, 20), cursor, bufferEntries: buffer ? buffer.entries : 0, bufferLastRole: buffer ? buffer.latestRole : null, bufferLatestSourceSeq: buffer ? buffer.latestSourceSeq : null, fileFound: false, file: null, status: null, utterances: null, lastSourceSeq: null, lastSourceRole: null, lastSourceTime: null, lastSourceTimeIso: null, unseenUtterances: null, unseenRoles: null, lagSeq: null, hint: '未找到会话源文件，无法比较源 seq 与游标' }
    const file = findSessionFileReadOnly(sessionId, root)
    if (file !== '') {
      item.fileFound = true
      item.file = file
      try {
        const read = source.readSession(file)
        item.status = read && read.status ? read.status : 'unknown'
        const utterances = source.toUtterances(read && Array.isArray(read.events) ? read.events : [])
        item.utterances = utterances.length
        let lastSeq = null
        let lastRole = null
        let lastTime = null
        let unseen = 0
        const unseenRoles = {}
        for (const utterance of utterances) {
          const seq = Number(utterance.seq)
          if (Number.isFinite(seq) && seq > 0) {
            if (lastSeq === null || seq >= lastSeq) { lastSeq = seq; lastRole = utterance.role; lastTime = utterance.time }
            if (seq > cursor) { unseen += 1; unseenRoles[utterance.role] = (unseenRoles[utterance.role] || 0) + 1 }
          }
        }
        item.lastSourceSeq = lastSeq
        item.lastSourceRole = lastRole
        item.lastSourceTime = lastTime
        item.lastSourceTimeIso = lastTime ? new Date(lastTime).toISOString() : null
        item.unseenUtterances = unseen
        item.unseenRoles = unseenRoles
        item.lagSeq = lastSeq !== null && lastSeq > cursor ? lastSeq - cursor : 0
        item.hint = hintOf(lastRole, unseen, item.bufferLastRole)
        report.available = true
      } catch (error) {
        item.hint = '会话源读取失败（只读探针已跳过）: ' + (error && error.message ? error.message : String(error))
      }
    } else if (state.lastSourceSeqBySession && state.lastSourceSeqBySession[sessionId] !== undefined || buffer) {
      item.hint = '未找到会话源文件；缓冲最后角色=' + (item.bufferLastRole || '无') + (item.bufferLastRole === 'user' ? '（最后答复可能未采）' : '')
    }
    report.sessions.push(item)
    if (item.hint && /未采|尚未进缓冲/.test(item.hint)) report.hints.push({ sessionId: item.sessionId, sessionIdShort: item.sessionIdShort, hint: item.hint })
  }
  return report
}

/* ------------------------------------------------------------------ */
/* 报告入口                                                            */
/* ------------------------------------------------------------------ */

export async function buildHealthReport(options = {}) {
  const nowFn = typeof options.now === 'function' ? options.now : () => (Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now())
  const nowMs = Number(nowFn())
  const env = options.env || process.env
  const home = options.home || os.homedir()
  const resolved = options.dataDir ? { dataDir: path.resolve(expandHome(options.dataDir, home)), source: 'explicit' } : resolveDataDir({ env, home })
  const dataDir = resolved.dataDir
  const gamRoot = /(?:^|[\\/])gam$/u.test(dataDir) ? dataDir : path.join(dataDir, 'gam')
  const report = {
    tool: 'gam-health',
    version: HEALTH_TOOL_VERSION,
    readOnly: true,
    generatedAt: nowMs,
    generatedAtIso: new Date(nowMs).toISOString(),
    dataDir,
    dataDirSource: resolved.source,
    gamRoot,
    exists: fs.existsSync(gamRoot),
  }
  const pages = inspectPages(gamRoot)
  const buffers = inspectBuffers(gamRoot, nowMs)
  const state = inspectState(gamRoot)
  const parsedQueue = readJsonlTolerant(path.join(gamRoot, 'ingest', 'queue.jsonl'))
  const folded = foldQueue(parsedQueue.values)
  const queue = emptyQueueReport(nowMs)
  queue.queueFile = { exists: parsedQueue.exists, bytes: parsedQueue.bytes, mtimeMs: parsedQueue.mtimeMs, records: parsedQueue.values.length, badLines: parsedQueue.badLines, tailCorrupt: parsedQueue.tailCorrupt, nonEmptyLines: parsedQueue.nonEmptyLines }
  queue.counts = folded.counts
  queue.totalJobs = folded.totalJobs
  queue.activeBacklog = folded.backlog
  queue.deadLetterCount = folded.counts.quarantine
  queue.fold = folded.summary
  const allJobs = [...folded.jobs.values()].map((job) => jobReport(job, nowMs))
  queue.activeJobs = allJobs.filter((job) => job.status === 'pending' || job.status === 'retry').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
  queue.quarantinedJobs = allJobs.filter((job) => job.status === 'quarantined').sort((a, b) => (a.quarantinedAt || 0) - (b.quarantinedAt || 0))
  queue.oldestActiveJob = queue.activeJobs.length ? { ...queue.activeJobs[0] } : null
  const graph = inspectGraph(gamRoot)
  const alerts = []
  if (!report.exists) alerts.push('gam 目录不存在：' + gamRoot)
  if (queue.activeBacklog > 0) alerts.push('记录链路积压 ' + queue.activeBacklog + ' 个活跃 job（pending=' + queue.counts.pending + ', retry=' + queue.counts.retry + '），最老年龄 ' + (queue.oldestActiveJob ? queue.oldestActiveJob.ageHours + ' 小时' : '未知'))
  if (queue.counts.quarantine > 0) alerts.push('队列隔离（dead-letter）' + queue.counts.quarantine + ' 个')
  if (queue.queueFile.tailCorrupt) alerts.push('queue.jsonl 尾部有坏行（引擎打开时会截尾修复；报告按有效行统计）')
  if (buffers.corruptFiles > 0) alerts.push(buffers.corruptFiles + ' 个缓冲文件含坏行')
  if (pages.latestCreatedAt && graph.nodes.latestTs && graph.nodes.latestTs < pages.latestCreatedAt) {
    alerts.push('图节点最新写入落后最新原文页 ' + Number(((pages.latestCreatedAt - graph.nodes.latestTs) / 3600000).toFixed(2)) + ' 小时（最新页 ' + pages.latestCreatedAtIso + ' / 最新图 ' + graph.nodes.latestTsIso + '）')
  }
  if (graph.chainVerify && !graph.chainVerify.ok) {
    const chainSummary = (label, log) => label + ' ' + log.errors + '（seqMismatch=' + log.byReason.seqMismatch + ', prevMismatch=' + log.byReason.prevMismatch + ', hashMismatch=' + log.byReason.hashMismatch + ', invalidRecord=' + log.byReason.invalidRecord + ', readError=' + log.byReason.readError + '）'
    alerts.push('图链完整性校验失败：共 ' + graph.chainVerify.errors + ' errors（' + chainSummary('nodes', graph.chainVerify.nodes) + '；' + chainSummary('pointers', graph.chainVerify.pointers) + '）；首错 seq nodes=' + (graph.chainVerify.nodes.firstErrorSeqs.join(',') || '—') + ' pointers=' + (graph.chainVerify.pointers.firstErrorSeqs.join(',') || '—') + '。图链损坏时不允许 replay：先备份并经授权修复。')
  }
  report.pages = pages
  report.buffers = buffers
  report.state = state
  report.queue = queue
  report.graph = graph
  if (options.probeSessions !== false) {
    report.sessions = await probeSessions({ state, buffers, gamRoot, env, home, nowMs, sessionsRoot: options.sessionsRoot })
    for (const hint of report.sessions.hints || []) alerts.push('会话 ' + hint.sessionIdShort + '：' + hint.hint)
  } else {
    report.sessions = { enabled: false, sessions: [], hints: [] }
  }
  report.alerts = alerts
  return report
}

/* ------------------------------------------------------------------ */
/* 人类可读格式                                                        */
/* ------------------------------------------------------------------ */

function fmt(ms) {
  if (ms === null || ms === undefined) return '—'
  const time = normalizeTime(ms)
  return time ? time.iso : '—'
}

function shortKey(key) {
  return String(key || '').slice(0, 12)
}

export function formatHealthReport(report) {
  const lines = []
  lines.push('GAM 记录链路健康报告（只读）')
  lines.push('生成时间: ' + report.generatedAtIso + '  (' + new Date(report.generatedAt).toISOString() + ')')
  lines.push('数据根: ' + report.dataDir + '  [' + report.dataDirSource + ']')
  lines.push('GAM: ' + report.gamRoot + (report.exists ? '' : '  (不存在)'))
  if (report.alerts.length) {
    lines.push('')
    lines.push('告警/线索:')
    for (const alert of report.alerts) lines.push('  - ' + alert)
  }
  const p = report.pages
  lines.push('')
  lines.push('原文页 (gam/pages):')
  lines.push('  总数=' + p.totalPages + ' (会话原话页=' + p.utterancePages + ', 导入/其他=' + p.importedPages + ', 损坏=' + p.corruptPages + ')')
  lines.push('  最新 createdAt=' + (p.latestCreatedAtIso || '—') + '  页=' + (p.latestPage ? shortKey(p.latestPage.pageId) + '… session=' + (p.latestPage.sessionId || '—') : '—'))
  lines.push('  最新文件 mtime=' + (p.latestMtimeIso || '—'))
  lines.push('')
  lines.push('会话缓冲未刷 (gam/ingest/buffer*.jsonl): ' + report.buffers.buffers.length + ' 个文件，合计 ' + report.buffers.totalEntries + ' 条 / ' + report.buffers.totalBytes + ' 字节 / ' + report.buffers.totalTokens + ' tokens')
  for (const b of report.buffers.buffers) {
    lines.push('  ' + (b.legacyDefault ? '[legacy default] ' : '') + b.sessionKey + ': ' + b.entries + ' 条 / ' + b.bytes + ' 字节 / ' + b.tokens + ' tokens; 最新 ' + (b.latestTsIso || '—') + '; 角色=' + (b.latestRole || '—') + '; 坏行=' + b.badLines.length + (b.tailCorrupt ? ' (尾坏行)' : '') + (b.invalidEntries ? '; 无效条目=' + b.invalidEntries : ''))
  }
  const s = report.state
  lines.push('')
  lines.push('state 游标 (gam/ingest/state.json): ' + (s.exists ? (s.corrupt ? '损坏: ' + s.error : 'phase=' + s.phase + ', lastConsolidatedKey=' + (s.lastConsolidatedKey ? shortKey(s.lastConsolidatedKey) + '…' : 'null') + ', updatedAt=' + (s.updatedAtIso || '—')) : '缺失（按默认空状态）'))
  if (s.exists && !s.corrupt) {
    const entries = Object.entries(s.lastSourceSeqBySession)
    lines.push('  lastSourceSeqBySession (' + entries.length + '):')
    for (const [session, seq] of entries) lines.push('    ' + session + ' = ' + seq)
    if (s.lastSealKey) lines.push('  lastSealKey=' + shortKey(s.lastSealKey) + '…')
  }
  const q = report.queue
  lines.push('')
  lines.push('巩固队列 (gam/ingest/queue.jsonl): ' + (q.queueFile.exists ? q.queueFile.bytes + ' 字节, ' + q.queueFile.records + ' 条有效记录' + (q.queueFile.tailCorrupt ? ', 尾部坏行' : '') : '缺失'))
  lines.push('  计数: complete=' + q.counts.complete + '  pending=' + q.counts.pending + '  retry=' + q.counts.retry + '  quarantine/dead-letter=' + q.counts.quarantine + '  (总 job=' + q.totalJobs + ', 活跃积压=' + q.activeBacklog + ')')
  if (q.oldestActiveJob) lines.push('  最老活跃 job: ' + q.oldestActiveJob.keyShort + '… session=' + (q.oldestActiveJob.sessionId || '—') + ' 创建=' + q.oldestActiveJob.createdAtIso + ' 年龄=' + q.oldestActiveJob.ageHours + 'h (' + Math.round(q.oldestActiveJob.ageMs / 60000) + ' 分钟)')
  lines.push('  活跃 job (' + q.activeJobs.length + ', 最老在前):')
  for (const job of q.activeJobs) {
    lines.push('    - ' + job.keyShort + '… session=' + (job.sessionId || '—') + ' status=' + job.status + ' created=' + job.createdAtIso + ' age=' + job.ageHours + 'h attempts=' + job.attempts + ' lastError=' + (job.lastErrorCode || '—') + ' nextRetryAt=' + (job.nextRetryAtIso || '—') + ' deadLetter=' + job.deadLetter)
  }
  lines.push('  隔离 job (' + q.quarantinedJobs.length + '):')
  for (const job of q.quarantinedJobs) {
    lines.push('    - ' + job.keyShort + '… session=' + (job.sessionId || '—') + ' quarantinedAt=' + (job.quarantinedAtIso || '—') + ' attempts=' + job.attempts + ' lastError=' + (job.lastErrorCode || '—') + ' deadLetter=' + job.deadLetter + (job.deadLetterCode ? ' code=' + job.deadLetterCode : ''))
  }
  if (q.fold.orphanEvents || q.fold.unknownRecords || q.fold.ignoredAfterTerminal || q.fold.duplicateJobRecords || q.fold.invalidRecords) {
    lines.push('  折叠备注: orphanEvents=' + q.fold.orphanEvents + ' ignoredAfterTerminal=' + q.fold.ignoredAfterTerminal + ' duplicateJobRecords=' + q.fold.duplicateJobRecords + ' unknownRecords=' + q.fold.unknownRecords + ' invalidRecords=' + q.fold.invalidRecords)
  }
  const g = report.graph
  lines.push('')
  lines.push('图日志 (gam/graph):')
  lines.push('  节点 nodes.jsonl: 记录=' + g.nodes.records + ', 去重 nodeId=' + g.nodes.unique + ', 最新 ts=' + (g.nodes.latestTsIso || '—') + ', 最后 seq=' + (g.nodes.lastSeq ?? '—') + ', ' + (g.nodes.bytes || 0) + ' 字节, 坏行=' + g.nodes.badLines.length + (g.nodes.tailCorrupt ? ' (尾坏行)' : ''))
  lines.push('  指针 pointers.jsonl: 记录=' + g.pointers.records + ', 去重 edgeId=' + g.pointers.unique + ', 最新 ts=' + (g.pointers.latestTsIso || '—') + ', 最后 seq=' + (g.pointers.lastSeq ?? '—') + ', ' + (g.pointers.bytes || 0) + ' 字节, 坏行=' + g.pointers.badLines.length + (g.pointers.tailCorrupt ? ' (尾坏行)' : ''))
  lines.push('  graph/quarantine 坏输出文件数=' + g.graphQuarantineFiles + '（LLM 坏 JSON 留存，不是队列隔离）')
  if (g.chainVerify) {
    const cv = g.chainVerify
    lines.push('  图链完整性校验 (seq 连续 / prev 指向上条 hash / hash=去掉 hash 后 canonical JSON 的 sha256): ' + (cv.ok ? 'PASS' : 'FAIL') + '（共 ' + cv.errors + ' errors）')
    for (const [label, log] of [['nodes', cv.nodes], ['pointers', cv.pointers]]) {
      if (!log.exists) { lines.push('    ' + label + ': 文件缺失（按空链跳过）'); continue }
      lines.push('    ' + label + ': ' + (log.ok ? 'PASS' : 'FAIL') + ' errors=' + log.errors + ' (seqMismatch=' + log.byReason.seqMismatch + ', prevMismatch=' + log.byReason.prevMismatch + ', hashMismatch=' + log.byReason.hashMismatch + ', invalidRecord=' + log.byReason.invalidRecord + ', readError=' + log.byReason.readError + ') records=' + log.records + ' lastSeq=' + (log.lastSeq ?? '—') + ' expectedNextSeq=' + log.expectedNextSeq + ' firstErrorSeqs=[' + log.firstErrorSeqs.join(',') + ']')
      if (!log.ok && log.firstErrors.length) lines.push('      首错样例: ' + log.firstErrors.map((e) => e.reason + (e.seq !== null && e.seq !== undefined ? '@seq=' + e.seq : '') + (e.line !== null && e.line !== undefined ? '@line=' + e.line : '')).join('; '))
    }
    if (!cv.ok) lines.push('    处置提醒: 图链损坏时不允许 replay；先完整备份，再经单独授权修复/重建图链，复验 PASS 后再考虑副本演练。')
  }
  if (report.sessions && report.sessions.enabled) {
    lines.push('')
    lines.push('会话源 vs 游标（只读探针）:')
    if (!report.sessions.sessions.length) lines.push('  无会话可探。')
    for (const item of report.sessions.sessions) {
      lines.push('  ' + item.sessionId + ': cursor=' + item.cursor + ' 源最新seq=' + (item.lastSourceSeq ?? '—') + ' 源最后角色=' + (item.lastSourceRole || '—') + ' 未入缓冲=' + (item.unseenUtterances ?? '—') + ' 缓冲条数=' + item.bufferEntries + ' → ' + item.hint)
    }
  }
  return lines.join('\n') + '\n'
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

export function parseCliArgs(argv) {
  const out = { dataDir: null, json: false, noSessions: false, now: null, sessionsRoot: null, help: false }
  const args = Array.isArray(argv) ? argv.slice() : []
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--json') out.json = true
    else if (arg === '--no-sessions') out.noSessions = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else if (arg === '--data-dir') { out.dataDir = args[++i]; if (out.dataDir === undefined) throw new Error('--data-dir requires a path') }
    else if (arg.startsWith('--data-dir=')) out.dataDir = arg.slice('--data-dir='.length)
    else if (arg === '--now') { out.now = Number(args[++i]); if (!Number.isFinite(out.now)) throw new Error('--now requires epoch ms') }
    else if (arg.startsWith('--now=')) { out.now = Number(arg.slice('--now='.length)); if (!Number.isFinite(out.now)) throw new Error('--now requires epoch ms') }
    else if (arg === '--sessions-root') { out.sessionsRoot = args[++i]; if (out.sessionsRoot === undefined) throw new Error('--sessions-root requires a path') }
    else if (arg.startsWith('--sessions-root=')) out.sessionsRoot = arg.slice('--sessions-root='.length)
    else throw new Error('unknown argument: ' + arg)
  }
  return out
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  let cli
  try { cli = parseCliArgs(argv) } catch (error) { io.stderr.write(String(error.message || error) + '\n'); return 2 }
  if (cli.help) {
    io.stdout.write('用法: node tools/gam-health.mjs [--data-dir <path>] [--json] [--no-sessions] [--now <epochMs>] [--sessions-root <path>]\n默认纯只读；默认数据根取 ENGRAM_DATA_DIR / ~/.dsh/engram/settings.json currentRoot / ~/.dsh/.exp。\n')
    return 0
  }
  const report = await buildHealthReport({ dataDir: cli.dataDir || undefined, now: cli.now === null ? undefined : cli.now, probeSessions: !cli.noSessions, sessionsRoot: cli.sessionsRoot || undefined })
  io.stdout.write(cli.json ? JSON.stringify(report, null, 2) + '\n' : formatHealthReport(report))
  return 0
}

const isMain = (() => {
  try {
    return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (isMain) {
  main().then((code) => { if (code) process.exitCode = code }).catch((error) => { process.stderr.write((error && error.stack ? error.stack : String(error)) + '\n'); process.exitCode = 1 })
}
