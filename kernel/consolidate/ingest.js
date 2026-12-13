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
      jobs.set(record.key, { ...record, status: 'pending' })
    } else if (record.type === 'complete' && record.key && jobs.has(record.key)) {
      jobs.get(record.key).status = 'complete'
    }
  }
  return jobs
}

/**
 * @param {object} options
 * @param {string} options.root <dataDir>/gam
 * @param {string} [options.sessionId]
 * @param {number} [options.maxTokens]
 * @param {number} [options.threshold]
 * @param {() => number} [options.now]
 */
export function openIngest({
  root,
  sessionId = 'default',
  maxTokens = DEFAULT_MAX_TOKENS,
  threshold = DEFAULT_BOUNDARY_THRESHOLD,
  now = Date.now,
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
    const record = { type: 'job', ...job, status: 'pending' }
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
    const job = {
      key,
      sessionId,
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

  async function push({ text, role = 'user', turn = 0, ts = now(), sourceSeq, messageId, llmScore } = {}) {
    const value = String(text || '')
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
    appendJsonl(queueFile, { type: 'complete', key, ts: now() })
    job.status = 'complete'
    persistState({ phase: 'semantic', lastConsolidatedKey: key })
    return true
  }

  function pending() {
    return [...jobs.values()].filter((job) => job.status !== 'complete')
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
      jobs: [...jobs.values()].map((job) => ({ ...job })),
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
    pending,
    snapshot,
    jobs: () => [...jobs.values()].map((job) => ({ ...job })),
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
    }))
  }
  return out
}

export { heuristicBoundary }
