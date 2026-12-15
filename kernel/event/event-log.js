/**
 * ETG 事件层（P1，计划书 §3.1 / §5）：append-only、单写者、哈希链，零模型。
 *
 * 约束：
 *  - 只追加：每次 engram_* 调用写一条事件，原文/原参数留在 payload，永不改写；
 *  - 单写者：根目录 writer.lock 目录锁，pid + 心跳判活，崩溃残留可回收；
 *  - 哈希链：每行带 prev/hash；id 由事件正文（不含 prev/hash）确定，重放可验；
 *  - 分段：events/events-000001.jsonl 起，按 segmentBytes 轮转，读端按文件名顺序拼接；
 *  - 尾半帧：写中断可能留下半行；正常打开遇到会报 EVENT_LOG_CORRUPT，
 *    用 repairEventLogTail 只截掉没有换行结尾的尾行（有换行的坏行不动，交人工）。
 *
 * 本模块只做存储；语义（巩固、图、检索）不在这里。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const EVENT_LOG_VERSION = 1
export const GENESIS_HASH = '0'.repeat(64)
export const DEFAULT_SEGMENT_BYTES = 8 * 1024 * 1024
export const DEFAULT_LOCK_WAIT_MS = 10000
export const DEFAULT_LOCK_STALE_MS = 60000

export const EVENT_KINDS = Object.freeze([
  'record', 'feedback', 'consolidate', 'forget', 'node', 'pointer', 'page', 'skill', 'system',
])
export const ACTOR_KINDS = Object.freeze(['user', 'agent', 'tool', 'system'])
export const SOURCE_KINDS = Object.freeze(['tool', 'session', 'backfill', 'manual', 'import', 'system'])

const SEGMENT_RE = /^events-(\d{6,})\.jsonl$/u

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  } catch {
    const until = Date.now() + ms
    while (Date.now() < until) { /* 退化为忙等 */ }
  }
}

function eventError(code, message, extra) {
  const error = new Error(message)
  error.code = code
  if (extra) Object.assign(error, extra)
  return error
}

function canonicalValue(value, seen) {
  if (value === null) return null
  const type = typeof value
  if (type === 'string' || type === 'boolean') return value
  if (type === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('event payload contains a non-finite number')
    return value
  }
  if (type === 'undefined') return undefined
  if (type !== 'object') throw new TypeError('event payload contains a non-JSON value: ' + type)
  if (Array.isArray(value)) return value.map((item) => canonicalValue(item, seen))
  if (typeof value.toJSON === 'function') return canonicalValue(value.toJSON(), seen)
  if (seen.has(value)) throw new TypeError('event payload contains a circular reference')
  seen.add(value)
  const out = {}
  for (const key of Object.keys(value).sort()) {
    const normalized = canonicalValue(value[key], seen)
    if (normalized !== undefined) out[key] = normalized
  }
  seen.delete(value)
  return out
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value, new Set()))
}

export function sha256Hex(value) {
  const input = typeof value === 'string' ? value : canonicalJson(value)
  return crypto.createHash('sha256').update(input, 'utf8').digest('hex')
}

function normalizeActor(actor) {
  if (actor === undefined || actor === null) return { kind: 'system' }
  if (typeof actor === 'string') {
    return { kind: ACTOR_KINDS.includes(actor) ? actor : 'system', id: actor }
  }
  const kind = String((actor && actor.kind) || 'system')
  const out = { kind: ACTOR_KINDS.includes(kind) ? kind : 'system' }
  if (actor.id !== undefined && actor.id !== null && String(actor.id) !== '') out.id = String(actor.id)
  if (actor.name !== undefined && actor.name !== null && String(actor.name) !== '') out.name = String(actor.name)
  return out
}

function normalizeSession(session) {
  if (session === undefined || session === null) return null
  if (typeof session === 'string') return { id: session }
  const out = {}
  for (const key of ['id', 'workspace', 'cwd', 'title']) {
    if (session[key] !== undefined && session[key] !== null && String(session[key]) !== '') out[key] = String(session[key])
  }
  return Object.keys(out).length === 0 ? null : out
}

function normalizeTurn(turn) {
  if (turn === undefined || turn === null || turn === '') return null
  const value = Number(turn)
  return Number.isFinite(value) ? value : null
}

function normalizeSource(source) {
  if (!source) return { kind: 'tool' }
  if (typeof source === 'string') return { kind: SOURCE_KINDS.includes(source) ? source : 'tool' }
  const kind = String(source.kind || 'tool')
  const out = { kind: SOURCE_KINDS.includes(kind) ? kind : 'tool' }
  for (const key of ['ref', 'sessionId', 'messageId', 'pageId']) {
    if (source[key] !== undefined && source[key] !== null && String(source[key]) !== '') out[key] = String(source[key])
  }
  return out
}

function normalizeCausality(causality) {
  if (!causality) return { refs: [] }
  const out = { refs: [] }
  if (causality.parent !== undefined && causality.parent !== null && String(causality.parent) !== '') out.parent = String(causality.parent)
  if (Array.isArray(causality.refs)) {
    out.refs = [...new Set(causality.refs.map((ref) => String(ref)).filter((ref) => ref !== ''))]
  }
  return out
}

function pidIsAlive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return Boolean(error && error.code !== 'ESRCH')
  }
}

function lockIsStale(lockDir, staleMs) {
  // 锁被长期持有是合法的（宿主 getGamStore 会缓存句柄超过 staleMs）。
  // 本机可用 pid 探测时，活 pid 的锁无论目录 mtime 或 writer.json.at 多老都绝不回收；
  // 只有本机 pid 已死才回收。旧实现先看 age/at 再看 pid，会让第二个进程回收活锁，
  // 两个写者同时追加 nodes/pointers 造成 seq 回插/交错断链（diag 2026-12-15 根因）。
  let age = Number.POSITIVE_INFINITY
  try {
    age = Date.now() - fs.statSync(lockDir).mtimeMs
  } catch {
    return true
  }
  let meta = null
  try {
    meta = JSON.parse(fs.readFileSync(path.join(lockDir, 'writer.json'), 'utf8'))
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return age > 2000
  } catch {
    // 锁目录刚 mkdir 但 writer.json 还没写完，或 meta 损坏：按短窗等它落盘。
    return age > 2000
  }
  const hostname = meta.hostname === undefined || meta.hostname === null ? '' : String(meta.hostname)
  const localHost = hostname === '' || hostname === os.hostname()
  const rawPid = meta.pid === undefined || meta.pid === null || meta.pid === '' ? NaN : Number(meta.pid)
  const validPid = Number.isInteger(rawPid) && rawPid > 0
  if (localHost && validPid) {
    // 不探测跨主机 pid（命名空间不同，可能误伤本机无关进程）。
    return !pidIsAlive(rawPid)
  }
  // 跨主机或本机 meta 缺有效 pid：保留原有保守的年龄/时间戳判定。
  if (age > staleMs) return true
  if (Number.isFinite(Number(meta.at)) && Date.now() - Number(meta.at) > 10000) return true
  return false
}

export function acquireDirLock(lockDir, options = {}) {
  const waitMs = Number.isFinite(Number(options.lockWaitMs)) ? Number(options.lockWaitMs) : DEFAULT_LOCK_WAIT_MS
  const staleMs = Number.isFinite(Number(options.lockStaleMs)) ? Number(options.lockStaleMs) : DEFAULT_LOCK_STALE_MS
  fs.mkdirSync(path.dirname(lockDir), { recursive: true })
  const deadline = Date.now() + waitMs
  let acquired = false
  let reclaims = 0
  while (!acquired) {
    try {
      fs.mkdirSync(lockDir)
      acquired = true
      break
    } catch (error) {
      if (!error || (error.code !== 'EEXIST' && error.code !== 'EPERM' && error.code !== 'EACCES')) throw error
    }
    if (reclaims < 3 && lockIsStale(lockDir, staleMs)) {
      reclaims += 1
      try { fs.rmSync(lockDir, { recursive: true, force: true }) } catch { /* 竞争 */ }
      continue
    }
    if (Date.now() >= deadline) {
      throw eventError('EVENT_LOG_LOCKED', 'event log is locked by another writer: ' + lockDir, { lockDir })
    }
    sleepSync(25)
  }
  try {
    fs.writeFileSync(path.join(lockDir, 'writer.json'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), at: Date.now() }), 'utf8')
  } catch {
    // 心跳写不了不影响持锁；兜底靠 mtime
  }
  let released = false
  return function release() {
    if (released) return
    released = true
    try { fs.rmSync(lockDir, { recursive: true, force: true }) } catch { /* 已被回收 */ }
  }
}

function segmentName(index) {
  return 'events-' + String(index).padStart(6, '0') + '.jsonl'
}

function listSegments(dir) {
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  return entries
    .filter((entry) => entry.isFile() && SEGMENT_RE.test(entry.name))
    .map((entry) => ({ name: entry.name, index: Number(SEGMENT_RE.exec(entry.name)[1]) }))
    .sort((left, right) => left.index - right.index)
}

function splitLines(text) {
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function parseLine(text, where) {
  try {
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    return value
  } catch (error) {
    throw eventError('EVENT_LOG_CORRUPT', 'bad event line at ' + where + ': ' + (error && error.message ? error.message : error), { where })
  }
}

function loadTailState(dir, segments) {
  let seq = 0
  let hash = GENESIS_HASH
  let ts = null
  if (segments.length === 0) return { seq, hash, ts }
  const last = segments[segments.length - 1]
  const file = path.join(dir, last.name)
  const text = fs.readFileSync(file, 'utf8')
  if (text !== '' && !text.endsWith('\n')) {
    throw eventError('EVENT_LOG_CORRUPT', 'event log has an incomplete tail line: ' + file, { file })
  }
  const lines = splitLines(text)
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index] === '') continue
    const event = parseLine(lines[index], file + ':' + (index + 1))
    if (Number(event.seq) > seq) {
      seq = Number(event.seq)
      hash = String(event.hash || '')
      ts = event.ts || null
    }
  }
  return { seq, hash: hash || GENESIS_HASH, ts }
}

function validateEventInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('event input must be an object')
  const kind = String(input.kind || '')
  if (kind === '') throw new TypeError('event kind is required')
  return kind
}

/** 打开事件层根目录（root 下建 events/ 与 writer.lock）；调用方负责 close()。 */
export function openEventLog(options = {}) {
  const root = path.resolve(String(options.root || ''))
  if (root === path.resolve('')) throw eventError('EVENT_LOG_NO_ROOT', 'event log root is required')
  const dir = path.join(root, 'events')
  fs.mkdirSync(dir, { recursive: true })
  const releaseLock = options.lock === false ? function releaseNoop() {} : acquireDirLock(path.join(root, 'writer.lock'), options)
  try {
    const segments = listSegments(dir)
    const tail = loadTailState(dir, segments)
    let segmentIndex = segments.length === 0 ? 1 : segments[segments.length - 1].index
    let segmentPath = path.join(dir, segmentName(segmentIndex))
    let segmentSize = 0
    try { segmentSize = fs.statSync(segmentPath).size } catch { /* 新段 */ }
    let fd = fs.openSync(segmentPath, 'a')
    let seq = tail.seq
    let lastHash = tail.hash
    let lastTs = tail.ts
    let count = seq
    const segmentBytes = Number.isFinite(Number(options.segmentBytes)) && Number(options.segmentBytes) > 0
      ? Number(options.segmentBytes)
      : DEFAULT_SEGMENT_BYTES
    const fsyncMode = options.fsync === 'always' ? 'always' : 'never'
    const now = typeof options.now === 'function' ? options.now : () => Date.now()
    let closed = false

    function ensureOpen() {
      if (closed) throw eventError('EVENT_LOG_CLOSED', 'event log is closed')
    }

    function rotateIfNeeded(nextBytes) {
      if (segmentSize === 0 || segmentSize + nextBytes <= segmentBytes) return
      fs.closeSync(fd)
      segmentIndex += 1
      segmentPath = path.join(dir, segmentName(segmentIndex))
      fd = fs.openSync(segmentPath, 'a')
      segmentSize = 0
    }

    function append(input) {
      ensureOpen()
      const kind = validateEventInput(input)
      const ts = input.ts !== undefined && input.ts !== null && String(input.ts) !== ''
        ? String(input.ts)
        : new Date(now()).toISOString()
      const nextSeq = seq + 1
      const body = {
        v: EVENT_LOG_VERSION,
        seq: nextSeq,
        ts,
        kind,
        actor: normalizeActor(input.actor),
        session: normalizeSession(input.session),
        turn: normalizeTurn(input.turn),
        source: normalizeSource(input.source),
        causality: normalizeCausality(input.causality),
        payload: input.payload === undefined ? {} : input.payload,
      }
      const id = sha256Hex(canonicalJson(body))
      const hash = sha256Hex(canonicalJson({ ...body, prev: lastHash }))
      const event = { ...body, id, prev: lastHash, hash }
      const line = JSON.stringify(event) + '\n'
      const bytes = Buffer.byteLength(line, 'utf8')
      rotateIfNeeded(bytes)
      fs.writeSync(fd, line, null, 'utf8')
      if (fsyncMode === 'always') fs.fsyncSync(fd)
      segmentSize += bytes
      seq = nextSeq
      lastHash = hash
      lastTs = ts
      count += 1
      return { seq, id, hash, ts, segment: segmentName(segmentIndex), bytes }
    }

    function* iterate(rawOptions = {}) {
      ensureOpen()
      const from = Number.isFinite(Number(rawOptions.from)) ? Number(rawOptions.from) : 1
      const to = Number.isFinite(Number(rawOptions.to)) ? Number(rawOptions.to) : Number.MAX_SAFE_INTEGER
      const current = listSegments(dir)
      for (const segment of current) {
        const file = path.join(dir, segment.name)
        const lines = splitLines(fs.readFileSync(file, 'utf8'))
        for (let index = 0; index < lines.length; index += 1) {
          if (lines[index] === '') continue
          const event = parseLine(lines[index], file + ':' + (index + 1))
          if (Number(event.seq) < from) continue
          if (Number(event.seq) > to) return
          yield event
        }
      }
    }

    function readAll(rawOptions = {}) {
      return [...iterate(rawOptions)]
    }

    function tailItems(limit) {
      const size = Math.max(1, Math.min(Number(limit) || 10, 10000))
      const ring = []
      for (const event of iterate()) {
        ring.push(event)
        if (ring.length > size) ring.shift()
      }
      return ring
    }

    function get(id) {
      const wanted = String(id || '')
      if (wanted === '') return null
      for (const event of iterate()) {
        if (event.id === wanted) return event
      }
      return null
    }

    function verify(rawOptions = {}) {
      ensureOpen()
      const segmentsNow = listSegments(dir)
      const errors = []
      let expectedSeq = 1
      let expectedPrev = GENESIS_HASH
      let events = 0
      let bytes = 0
      for (const segment of segmentsNow) {
        const file = path.join(dir, segment.name)
        const text = fs.readFileSync(file, 'utf8')
        bytes += Buffer.byteLength(text, 'utf8')
        const lines = splitLines(text)
        for (let index = 0; index < lines.length; index += 1) {
          if (lines[index] === '') continue
          events += 1
          const where = file + ':' + (index + 1)
          let event
          try {
            event = parseLine(lines[index], where)
          } catch (error) {
            errors.push({ where, reason: error.message })
            continue
          }
          if (Number(event.seq) !== expectedSeq) {
            errors.push({ where, reason: 'seq mismatch: expected ' + expectedSeq + ', got ' + event.seq })
          }
          if (event.prev !== expectedPrev) {
            errors.push({ where, reason: 'prev mismatch at seq ' + event.seq })
          }
          const { hash, id, ...rest } = event
          const recomputedHash = sha256Hex(canonicalJson(rest))
          if (recomputedHash !== hash) {
            errors.push({ where, reason: 'hash mismatch at seq ' + event.seq })
          }
          const { prev: _prev, ...idBody } = rest
          const recomputedId = sha256Hex(canonicalJson(idBody))
          if (recomputedId !== event.id) {
            errors.push({ where, reason: 'id mismatch at seq ' + event.seq })
          }
          expectedSeq = Number(event.seq) + 1
          expectedPrev = String(hash || '')
          if (errors.length >= (rawOptions.maxErrors || 20)) break
        }
      }
      return { ok: errors.length === 0, events, bytes, segments: segmentsNow.length, lastSeq: expectedSeq - 1, errors }
    }

    function stats() {
      const segmentsNow = listSegments(dir)
      let bytes = 0
      for (const segment of segmentsNow) {
        try { bytes += fs.statSync(path.join(dir, segment.name)).size } catch { /* ignore */ }
      }
      return { root, dir, count, lastSeq: seq, lastHash, lastTs, segments: segmentsNow.length, bytes, closed }
    }

    function close() {
      if (closed) return
      closed = true
      try {
        if (fsyncMode === 'always') fs.fsyncSync(fd)
      } catch { /* fd 可能已关 */ }
      try { fs.closeSync(fd) } catch { /* 已关 */ }
      releaseLock()
    }

    return { append, readAll, iterate, tail: tailItems, get, verify, stats, close, root, dir }
  } catch (error) {
    releaseLock()
    throw error
  }
}

/** 修尾：只截掉文件末尾没有换行结尾的半行；已有换行的坏行不碰。
 *  返回 { file, removedBytes, keptBytes }；没有半行时 removedBytes=0。 */
export function repairEventLogTail(options = {}) {
  const root = path.resolve(String(options.root || ''))
  const dir = path.join(root, 'events')
  const segments = listSegments(dir)
  if (segments.length === 0) return { file: null, removedBytes: 0, keptBytes: 0 }
  const last = segments[segments.length - 1]
  const file = path.join(dir, last.name)
  const buffer = fs.readFileSync(file)
  if (buffer.length === 0 || buffer[buffer.length - 1] === 0x0a) return { file, removedBytes: 0, keptBytes: buffer.length }
  const newline = buffer.lastIndexOf(0x0a)
  const keep = newline + 1
  fs.truncateSync(file, keep)
  return { file, removedBytes: buffer.length - keep, keptBytes: keep }
}

/** 只读事件（不加锁）：扫描/诊断用；写入路径请用 openEventLog。 */
export function readEvents(options = {}) {
  const root = path.resolve(String(options.root || ''))
  const dir = path.join(root, 'events')
  const events = []
  for (const segment of listSegments(dir)) {
    const file = path.join(dir, segment.name)
    const lines = splitLines(fs.readFileSync(file, 'utf8'))
    for (let index = 0; index < lines.length; index += 1) {
      if (lines[index] === '') continue
      events.push(parseLine(lines[index], file + ':' + (index + 1)))
    }
  }
  return events
}

export default openEventLog