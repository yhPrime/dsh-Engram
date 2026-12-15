/**
 * P2 摄入与状态机（计划书 §5）：2048 计量缓冲、边界触发、原文页、巩固触发队列。
 * 单写者假设：一个 <dataDir>/gam/ingest 目录只允许一个进程打开（锁留给 P3 统一加）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

import { openPageStore } from '../event/page-store.js'
import { DEFAULT_BOUNDARY_THRESHOLD, detectBoundary, heuristicBoundary } from './boundary.js'

export const INGEST_VERSION = 1
export const DEFAULT_MAX_TOKENS = 2048
export const DEFAULT_MAX_ATTEMPTS = 3
export const DEFAULT_RETRY_BACKOFF_MS = Object.freeze([60000, 300000, 1800000])

export function estimateTokens(text) {
  const value = String(text || '')
  if (!value) return 0
  return Math.max(1, Math.ceil(Buffer.byteLength(value, 'utf8') / 4))
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex')
}

// 会话 id 要进文件名：只留安全字符；改写过就拼短哈希，避免两条不同 id 撞到同一个文件名。
function sanitizeSessionKey(sessionId) {
  const raw = String(sessionId === undefined || sessionId === null ? '' : sessionId).trim()
  if (raw === '' || raw === 'default') return 'default'
  const safe = raw.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
  if (safe === raw) return safe
  return safe + '-' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8)
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true })
}

function readJsonl(file, { tolerateTail = false } = {}) {
  if (!fs.existsSync(file)) return []
  const raw = fs.readFileSync(file, 'utf8')
  if (!raw) return []
  const lines = raw.split('\n')
  const records = []
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (!line) continue
    try {
      records.push(JSON.parse(line))
    } catch (error) {
      if (tolerateTail && index === lines.length - 1) break
      throw new Error('ingest jsonl corrupt at ' + file + ':' + (index + 1) + ': ' + error.message)
    }
  }
  return records
}

function appendJsonl(file, record) {
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8')
}

// 崩溃可能只写了半行：能解析则补换行，不能解析则截到上一行，避免坏行夹在新记录中间。
function repairJsonlTail(file) {
  if (!fs.existsSync(file)) return
  const raw = fs.readFileSync(file, 'utf8')
  if (!raw || raw.endsWith('\n')) return
  const cut = raw.lastIndexOf('\n')
  const tail = raw.slice(cut + 1)
  try {
    JSON.parse(tail)
    fs.appendFileSync(file, '\n', 'utf8')
  } catch {
    // 按字符串切，不按 fs.truncate 的字节数切：中文一个字符占多个字节。
    fs.writeFileSync(file, raw.slice(0, cut + 1), 'utf8')
  }
}

function truncate(file) {
  fs.writeFileSync(file, '', 'utf8')
}

function atomicWriteJson(file, value) {
  const temp = file + '.tmp-' + process.pid
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(temp, file)
}

function loadState(file) {
  if (!fs.existsSync(file)) {
    return { v: INGEST_VERSION, phase: 'episodic', lastConsolidatedKey: null, lastSourceSeqBySession: {}, updatedAt: 0 }
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const state = { v: INGEST_VERSION, phase: 'episodic', lastConsolidatedKey: null, lastSourceSeqBySession: {}, updatedAt: 0, ...parsed }
    // 0.58.1 起摄入进度按会话存；旧版只有一个全局 lastSourceSeq（各会话 seq 从 1 重排，全局值会把新会话全判成 replay），不再读它。
    const map = state.lastSourceSeqBySession
    if (map === null || typeof map !== 'object' || Array.isArray(map)) state.lastSourceSeqBySession = {}
    return state
  } catch (error) {
    throw new Error('ingest state corrupt at ' + file + ': ' + error.message)
  }
}

function loadQueue(file) {
  const jobs = new Map()
  for (const record of readJsonl(file, { tolerateTail: true })) {
    if (record.type === 'job' && record.key) {
      // 重复的 job 行（至少一次投递/手工重放）不重置已回放出的状态。
      if (jobs.has(record.key)) continue
      // job 行是创建回执；后续 retry/quarantine/complete 事件只追加，重建时从头回放。
      jobs.set(record.key, {
        ...record,
        // 旧 job 行没有 cwd 字段：保持 null（治理侧派生 workspaceKey=''、scope='unknown'）。
        cwd: typeof record.cwd === 'string' && record.cwd !== '' ? record.cwd : null,
        status: 'pending',
        attempts: 0,
        lastError: null,
        nextRetryAt: null,
        quarantinedAt: null,
        deadLetter: null,
      })
      continue
    }
    if (!record.key || !jobs.has(record.key)) continue
    const job = jobs.get(record.key)
    if (job.status === 'complete' || job.status === 'quarantined') continue
    if (record.type === 'complete') {
      job.status = 'complete'
      job.nextRetryAt = null
    } else if (record.type === 'retry') {
      const attempts = Number.isFinite(Number(record.attempts)) ? Number(record.attempts) : job.attempts + 1
      job.status = 'retry'
      job.attempts = attempts
      job.lastError = { code: errorCodeOf(record), at: record.ts }
      job.nextRetryAt = Number.isFinite(Number(record.nextRetryAt)) ? Number(record.nextRetryAt) : record.ts
      job.quarantinedAt = null
      job.deadLetter = null
    } else if (record.type === 'quarantine') {
      const attempts = Number.isFinite(Number(record.attempts)) ? Number(record.attempts) : job.attempts + 1
      const code = errorCodeOf(record)
      const at = Number.isFinite(Number(record.ts)) ? Number(record.ts) : nowOf(record)
      job.status = 'quarantined'
      job.attempts = attempts
      job.lastError = { code, at }
      job.nextRetryAt = null
      job.quarantinedAt = at
      job.deadLetter = { at, code, attempts }
    }
  }
  return jobs
}

function errorCodeOf(record) {
  return record && record.error && record.error.code ? String(record.error.code) : 'CONSOLIDATION_FAILED'
}

function nowOf(record) {
  const value = Number(record && record.ts)
  return Number.isFinite(value) ? value : 0
}

/**
 * @param {object} options
 * @param {string} options.root <dataDir>/gam
 * @param {string} [options.sessionId]
 * @param {number} [options.maxTokens]
 * @param {number} [options.threshold]
 * @param {() => number} [options.now]
 * @param {number} [options.maxAttempts] 连续可重试失败上限，达到即隔离，默认 3
 * @param {number[]} [options.backoffMs] 退避毫秒表，默认 [60000, 300000, 1800000]
 */
export function openIngest({
  root,
  sessionId = 'default',
  cwd = '',
  maxTokens = DEFAULT_MAX_TOKENS,
  threshold = DEFAULT_BOUNDARY_THRESHOLD,
  now = Date.now,
  maxAttempts = DEFAULT_MAX_ATTEMPTS,
  backoffMs = DEFAULT_RETRY_BACKOFF_MS,
} = {}) {
  if (!root) throw new Error('openIngest requires root')
  const dir = path.join(root, 'ingest')
  ensureDir(dir)
  const stateFile = path.join(dir, 'state.json')
  // 缓冲按会话分文件：多个会话的原话混在一份 buffer 里会封进同一页，页的 sessionId 又只能记一个。
  // default 沿用旧文件名 'buffer.jsonl'，其余会话用 'buffer.<session>.jsonl'。
  const sessionKey = sanitizeSessionKey(sessionId)
  const bufferFile = path.join(dir, sessionKey === 'default' ? 'buffer.jsonl' : 'buffer.' + sessionKey + '.jsonl')
  const queueFile = path.join(dir, 'queue.jsonl')
  const pages = openPageStore({ root })
  repairJsonlTail(bufferFile)
  repairJsonlTail(queueFile)
  const state = loadState(stateFile)
  const jobs = loadQueue(queueFile)
  const entries = readJsonl(bufferFile, { tolerateTail: true }).map((entry) => ({
    ...entry,
    tokens: Number.isFinite(entry.tokens) ? entry.tokens : estimateTokens(entry.text),
  }))
  let totalTokens = entries.reduce((sum, entry) => sum + entry.tokens, 0)
  let nextSeq = entries.length ? entries[entries.length - 1].seq + 1 : 1
  const defaultMaxAttempts = Number.isFinite(Number(maxAttempts)) && Number(maxAttempts) > 0
    ? Math.floor(Number(maxAttempts))
    : DEFAULT_MAX_ATTEMPTS
  const defaultBackoff = Array.isArray(backoffMs) && backoffMs.length ? backoffMs : DEFAULT_RETRY_BACKOFF_MS

  function cloneJob(job) {
    return { ...job, lastError: job.lastError ? { ...job.lastError } : null, deadLetter: job.deadLetter ? { ...job.deadLetter } : null }
  }

  function isTerminal(job) {
    return job.status === 'complete' || job.status === 'quarantined'
  }

  function persistState(patch = {}) {
    Object.assign(state, patch, { updatedAt: now() })
    atomicWriteJson(stateFile, state)
  }

  // 当前会话已消化到的源 seq；没有记录按 0。不能回退成全局值。
  function sessionLastSeq() {
    const value = Number(state.lastSourceSeqBySession && state.lastSourceSeqBySession[sessionId])
    return Number.isFinite(value) && value > 0 ? value : 0
  }

  function enqueue(job) {
    if (jobs.has(job.key)) return { created: false, job: jobs.get(job.key) }
    const record = {
      type: 'job',
      ...job,
      status: 'pending',
      attempts: 0,
      lastError: null,
      nextRetryAt: null,
      quarantinedAt: null,
      deadLetter: null,
    }
    appendJsonl(queueFile, record)
    jobs.set(job.key, record)
    return { created: true, job: record }
  }

  function seal(reason = 'manual') {
    if (!entries.length) return null
    const first = entries[0]
    const last = entries[entries.length - 1]
    const text = entries.map((entry) => entry.text).join('\n')
    const page = pages.put({
      text,
      tokenCount: totalTokens,
      sessionId,
      seqFrom: first.seq,
      seqTo: last.seq,
      actor: 'system',
      createdAt: now(),
    })
    const key = sha256Hex([sessionId, String(first.seq), String(last.seq), page.pageId].join('\u0000'))
    // cwd 只进 job（随后进治理 workspaceKey），不进页文本/内容寻址。优先批次/封口条目的 cwd，其次 openIngest 传入的会话 cwd。
    const batchCwd = entries.map((entry) => entry && typeof entry.cwd === 'string' ? entry.cwd.trim() : '').find((value) => value !== '') || ''
    const sealedCwd = batchCwd || (typeof cwd === 'string' ? cwd.trim() : '')
    const job = {
      key,
      sessionId,
      cwd: sealedCwd !== '' ? sealedCwd : null,
      reason,
      pageId: page.pageId,
      startSeq: first.seq,
      endSeq: last.seq,
      startTurn: first.turn,
      endTurn: last.turn,
      tokens: totalTokens,
      entries: entries.length,
      createdAt: now(),
    }
    const queued = enqueue(job)
    truncate(bufferFile)
    entries.length = 0
    totalTokens = 0
    // 两态：封页后仍属情景态，巩固完成才进入语义态。
    persistState({ phase: 'episodic', lastSealKey: key })
    return { ...queued.job, created: queued.created }
  }

  async function push({ text, role = 'user', turn = 0, ts = now(), sourceSeq, messageId, llmScore, cwd: entryCwd } = {}) {
    const value = String(text || '')
    const itemCwd = typeof entryCwd === 'string' && entryCwd.trim() !== '' ? entryCwd.trim() : ''
    if (!value.trim()) throw new Error('ingest push requires non-empty text')
    const seqValue = Number(sourceSeq)
    if (Number.isFinite(seqValue) && seqValue > 0 && seqValue <= sessionLastSeq()) {
      return { skipped: true, reason: 'replay', sourceSeq: seqValue }
    }
    const previousText = entries.length ? entries[entries.length - 1].text : ''
    const boundary = await detectBoundary({
      previousText,
      currentText: value,
      turnGap: entries.length ? Math.max(1, Number(turn) - Number(entries[entries.length - 1].turn)) : 1,
      threshold,
      llmScore,
    })
    const record = {
      seq: nextSeq,
      ts,
      turn,
      role,
      text: value,
      tokens: estimateTokens(value),
      ...(Number.isFinite(seqValue) && seqValue > 0 ? { sourceSeq: seqValue } : {}),
      ...(messageId ? { messageId: String(messageId) } : {}),
      ...(itemCwd !== '' ? { cwd: itemCwd } : {}),
    }
    nextSeq += 1
    appendJsonl(bufferFile, record)
    entries.push(record)
    totalTokens += record.tokens
    persistState({
      phase: 'episodic',
      ...(Number.isFinite(seqValue) && seqValue > 0 ? {
        lastSourceSeqBySession: { ...state.lastSourceSeqBySession, [sessionId]: Math.max(sessionLastSeq(), seqValue) },
        // 旧全局字段只维护不回读：留着给 0.58.0 及更早版本与审计看，过滤一律用上面的地图。
        lastSourceSeq: Math.max(Number(state.lastSourceSeq || 0), seqValue),
      } : {}),
    })

    let reason = null
    if (totalTokens >= maxTokens) reason = 'capacity'
    else if (entries.length > 1 && boundary.boundary) reason = 'boundary'
    const job = reason ? seal(reason) : null
    return { record, boundary, sealed: Boolean(job), reason, job }
  }

  function flush(reason = 'manual') {
    return seal(reason)
  }

  function complete(key) {
    const job = jobs.get(key)
    if (!job) return false
    if (job.status === 'complete') return true
    if (job.status === 'quarantined') return false
    appendJsonl(queueFile, { type: 'complete', key, ts: now() })
    job.status = 'complete'
    job.nextRetryAt = null
    persistState({ phase: 'semantic', lastConsolidatedKey: key })
    return true
  }

  /** 记一次失败：可重试且未达上限写 retry 事件并进入冷却；永久或达上限写 quarantine 死信回执。 */
  function recordFailure(key, options = {}) {
    const job = jobs.get(key)
    if (!job) return null
    if (isTerminal(job)) return cloneJob(job)
    const code = options.code === undefined || options.code === null || options.code === ''
      ? 'CONSOLIDATION_FAILED'
      : String(options.code)
    const retryable = options.retryable !== false
    const limit = Number.isFinite(Number(options.maxAttempts)) && Number(options.maxAttempts) > 0
      ? Math.floor(Number(options.maxAttempts))
      : defaultMaxAttempts
    const backoff = Array.isArray(options.backoffMs) && options.backoffMs.length ? options.backoffMs : defaultBackoff
    const ts = now()
    const previousAttempts = Number.isFinite(Number(job.attempts)) ? Number(job.attempts) : 0
    const attempts = previousAttempts + 1
    if (!retryable || attempts >= limit) {
      appendJsonl(queueFile, { type: 'quarantine', key: job.key, ts, error: { code }, attempts, retryable })
      job.status = 'quarantined'
      job.attempts = attempts
      job.lastError = { code, at: ts }
      job.nextRetryAt = null
      job.quarantinedAt = ts
      job.deadLetter = { at: ts, code, attempts }
    } else {
      const rawDelay = Number(backoff[Math.min(attempts - 1, backoff.length - 1)])
      const delay = Number.isFinite(rawDelay) && rawDelay >= 0 ? rawDelay : 0
      const nextRetryAt = ts + delay
      appendJsonl(queueFile, { type: 'retry', key: job.key, ts, error: { code }, attempts, nextRetryAt })
      job.status = 'retry'
      job.attempts = attempts
      job.lastError = { code, at: ts }
      job.nextRetryAt = nextRetryAt
      job.quarantinedAt = null
      job.deadLetter = null
    }
    return cloneJob(job)
  }

  /** 到点可处理的作业：status=pending，或 status=retry 且 nextRetryAt<=now()。 */
  function eligible() {
    const at = now()
    return [...jobs.values()]
      .filter((job) => job.status === 'pending' || (job.status === 'retry' && Number.isFinite(Number(job.nextRetryAt)) && Number(job.nextRetryAt) <= at))
      .map(cloneJob)
  }

  function quarantined() {
    return [...jobs.values()].filter((job) => job.status === 'quarantined').map(cloneJob)
  }

  function pending() {
    // 活跃积压 = pending + retry（含冷却中）；quarantined/complete 不算积压。
    return [...jobs.values()].filter((job) => job.status === 'pending' || job.status === 'retry').map(cloneJob)
  }

  function queueCounts() {
    const counts = { complete: 0, pending: 0, retry: 0, quarantined: 0 }
    for (const job of jobs.values()) {
      if (job.status === 'complete') counts.complete += 1
      else if (job.status === 'retry') counts.retry += 1
      else if (job.status === 'quarantined') counts.quarantined += 1
      else counts.pending += 1
    }
    return counts
  }

  function snapshot() {
    return {
      version: INGEST_VERSION,
      sessionId,
      phase: state.phase,
      maxTokens,
      threshold,
      tokens: totalTokens,
      entries: entries.map((entry) => ({ ...entry })),
      jobs: [...jobs.values()].map(cloneJob),
      queueCounts: queueCounts(),
      lastConsolidatedKey: state.lastConsolidatedKey || null,
      lastSourceSeq: sessionLastSeq(),
      lastSourceSeqBySession: { ...state.lastSourceSeqBySession },
    }
  }

  return {
    push,
    flush,
    seal,
    complete,
    recordFailure,
    pending,
    eligible,
    quarantined,
    snapshot,
    jobs: () => [...jobs.values()].map(cloneJob),
    pageStore: pages,
    close: () => {},
  }
}

/** 把 session-source.toUtterances 的输出按源 seq 幂等灌入缓冲。 */
export async function ingestUtterances(ingest, utterances, options = {}) {
  if (!ingest || typeof ingest.push !== 'function') throw new Error('ingestUtterances requires ingest.push')
  const out = []
  for (const utterance of Array.isArray(utterances) ? utterances : []) {
    if (!utterance || typeof utterance.text !== 'string' || utterance.text.trim() === '') continue
    out.push(await ingest.push({
      text: utterance.text,
      role: utterance.role === 'assistant' ? 'assistant' : 'user',
      turn: Number.isFinite(Number(utterance.turn)) ? Number(utterance.turn) : 0,
      ts: Number.isFinite(Number(utterance.time)) ? Number(utterance.time) : undefined,
      sourceSeq: Number.isFinite(Number(utterance.seq)) ? Number(utterance.seq) : undefined,
      messageId: utterance.messageId,
      llmScore: options.llmScore,
      cwd: typeof utterance.cwd === 'string' && utterance.cwd.trim() !== '' ? utterance.cwd.trim() : options.cwd,
    }))
  }
  return out
}

export { heuristicBoundary }
