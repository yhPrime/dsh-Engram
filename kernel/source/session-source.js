/**
 * L0 会话源适配器（P0，计划书 §3.4 / §6）。
 *
 * 只读宿主 DSH v4 会话文件（session.v4.jsonl.zstd），把「原话」回读给上层：
 *   - listSessions(options)       列出会话文件（可按工作区 / cwd 过滤），mtime 倒序
 *   - readSession(file, options)  读一个会话：版本探测 + 多帧 zstd + 坏行容错，返回带元信息的结果
 *   - readSessionEvents(file)     同上，只返回事件数组（永不抛错，fail-open）
 *   - toUtterances(events)        抽 user / assistant 原话（seq/time/role/messageId/sha256）
 *
 * 契约（计划书 §3.4）：
 *   - 只读；不写、不删、不改会话文件。
 *   - 多帧 zstd：宿主边写边追加小帧，整段解压常只出第一帧，故按魔数逐帧解压，取更长的结果。
 *   - 尾部半帧：读失败只丢尾段，标记 truncatedTail，不判数据损坏。
 *   - 坏行：跳过并计数（badLines），不影响其它行。
 *   - 版本：首事件 type:"session" 的 version 必须等于 SOURCE_VERSION(4)；未知版本 fail-open，
 *     仍返回解析出的事件与 reason，调用方据此降级（不猜字段）。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

export const SOURCE_VERSION = 4
export const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
export const SESSION_FILE_NAMES = ['session.v4.jsonl.zstd', 'session.v4.jsonl', 'session.jsonl.zstd', 'session.jsonl']

const HEAD_BYTES = 256 * 1024
const MAX_BAD_SAMPLES = 5

/** DSH 数据目录：优先 DSH_HOME，否则 ~/.dsh（与宿主一致）。 */
export function dshHome() {
  const raw = String(process.env.DSH_HOME || '').trim()
  return raw === '' ? path.join(os.homedir(), '.dsh') : path.resolve(raw.replace(/^~(?=$|[\\/])/u, os.homedir()))
}

export function zstdAvailable() {
  return typeof zlib.zstdDecompressSync === 'function'
}

export function sha256OfText(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

function normalizeCwd(value) {
  const raw = String(value || '').trim()
  if (raw === '') return ''
  let out = raw.replace(/\\/gu, '/').replace(/\/+$/u, '')
  if (process.platform === 'win32') out = out.toLowerCase()
  return out
}

/**
 * 解压多帧 zstd 载荷。
 * @returns {{mode:string,text:string,frameStarts:number,frames:number,completeFrames:number,truncatedTail:boolean,error:string,decodedBy:string}}
 */
export function decodeZstdPayload(buffer) {
  const empty = {
    mode: 'empty', text: '', frameStarts: 0, frames: 0, completeFrames: 0,
    truncatedTail: false, error: '', decodedBy: '',
  }
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return empty
  if (!zstdAvailable()) return { ...empty, mode: 'unsupported', error: 'zstd-unsupported' }
  let whole = null
  try {
    whole = zlib.zstdDecompressSync(buffer)
  } catch {
    whole = null
  }
  const starts = []
  let cursor = buffer.indexOf(ZSTD_MAGIC, 0)
  while (cursor !== -1) {
    starts.push(cursor)
    cursor = buffer.indexOf(ZSTD_MAGIC, cursor + 4)
  }
  if (starts.length === 0) {
    if (whole !== null) {
      return { mode: 'plain', text: whole.toString('utf8'), frameStarts: 0, frames: 0, completeFrames: 0, truncatedTail: false, error: '', decodedBy: 'whole' }
    }
    return { ...empty, mode: 'no-frame', error: 'no-zstd-frame' }
  }
  const parts = []
  let completeFrames = 0
  let truncatedTail = false
  let error = ''
  for (let index = 0; index < starts.length; index += 1) {
    const start = starts[index]
    const end = index + 1 < starts.length ? starts[index + 1] : buffer.length
    try {
      parts.push(zlib.zstdDecompressSync(buffer.subarray(start, end)))
      completeFrames += 1
    } catch (failure) {
      error = String(failure && failure.message ? failure.message : failure)
      // 最后一帧解不出：多半是宿主正在追加（尾部半帧），前面完整的帧照常保留。
      if (index === starts.length - 1) truncatedTail = true
      break
    }
  }
  const framedText = Buffer.concat(parts).toString('utf8')
  const wholeText = whole === null ? '' : whole.toString('utf8')
  const useWhole = wholeText.length > framedText.length
  return {
    mode: 'zstd',
    text: useWhole ? wholeText : framedText,
    frameStarts: starts.length,
    frames: starts.length,
    completeFrames: useWhole ? starts.length : completeFrames,
    truncatedTail: useWhole ? false : truncatedTail,
    error: useWhole ? '' : error,
    decodedBy: useWhole ? 'whole' : 'frames',
  }
}

/** 逐行解析 JSONL；坏行跳过并计数（最多留 5 条样本）。 */
export function parseEventText(text) {
  const events = []
  const badLineSamples = []
  let badLines = 0
  const lines = String(text || '').split(/\r?\n/u)
  for (const line of lines) {
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line)
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        events.push(parsed)
      } else {
        badLines += 1
        if (badLineSamples.length < MAX_BAD_SAMPLES) badLineSamples.push(line.slice(0, 120))
      }
    } catch {
      badLines += 1
      if (badLineSamples.length < MAX_BAD_SAMPLES) badLineSamples.push(line.slice(0, 120))
    }
  }
  return { events, badLines, badLineSamples }
}

/** 从首事件探测会话源版本；未知版本返回 known:false 与原因，绝不抛错。 */
export function detectSourceVersion(events) {
  const list = Array.isArray(events) ? events : []
  const first = list.find((event) => event !== null && typeof event === 'object')
  if (first === undefined) return { version: null, known: false, reason: 'empty-session' }
  const rawVersion = first.version !== undefined
    ? first.version
    : (first.data && first.data.version !== undefined ? first.data.version : null)
  const version = Number(rawVersion)
  if (!Number.isFinite(version) || version <= 0) return { version: null, known: false, reason: 'source-version-missing' }
  if (version !== SOURCE_VERSION) {
    return { version, known: false, reason: 'unsupported-source-version: ' + version + ' (expected ' + SOURCE_VERSION + ')' }
  }
  return { version, known: true, reason: '' }
}

/** 会话所属 cwd：首事件 type:"session" 的 cwd（顶层优先，兼容 data.cwd）。 */
export function sessionCwd(events) {
  for (const event of Array.isArray(events) ? events : []) {
    if (event === null || typeof event !== 'object') continue
    if (event.type !== 'session') break
    if (typeof event.cwd === 'string' && event.cwd !== '') return event.cwd
    if (event.data && typeof event.data.cwd === 'string' && event.data.cwd !== '') return event.data.cwd
    return ''
  }
  return ''
}

function readHeadEvent(file) {
  try {
    const stat = fs.statSync(file)
    const take = Math.min(stat.size, HEAD_BYTES)
    if (take <= 0) return null
    const buffer = Buffer.alloc(take)
    const fd = fs.openSync(file, 'r')
    let read = 0
    try {
      read = fs.readSync(fd, buffer, 0, take, 0)
    } finally {
      fs.closeSync(fd)
    }
    const slice = buffer.subarray(0, read)
    if (!/\.zstd$/iu.test(file) || !zstdAvailable()) {
      const text = slice.toString('utf8')
      const lastBreak = text.lastIndexOf('\n')
      return parseEventText(lastBreak < 0 ? text : text.slice(0, lastBreak + 1)).events[0] || null
    }
    const first = slice.indexOf(ZSTD_MAGIC, 0)
    if (first < 0) return null
    const next = slice.indexOf(ZSTD_MAGIC, first + 4)
    try {
      const frame = zlib.zstdDecompressSync(next < 0 ? slice.subarray(first) : slice.subarray(first, next))
      return parseEventText(frame.toString('utf8')).events[0] || null
    } catch {
      // 首帧被截断 / 一整段读不全：退回整文件解析。
      return readSessionEvents(file)[0] || null
    }
  } catch {
    return null
  }
}

/**
 * 列出会话文件（mtime 倒序）。
 * @param {{sessionsRoot?:string, workspace?:string, cwd?:string, limit?:number}} options
 *   workspace 精确匹配工作区目录名；cwd 给出时按首事件 cwd 过滤（需多读一次文件头）。
 * @returns {{sessionId:string,workspace:string,dir:string,file:string,bytes:number,mtime:number,cwd?:string}[]}
 */
export function listSessions(options = {}) {
  const root = path.resolve(options.sessionsRoot || path.join(dshHome(), 'sessions'))
  const out = []
  let workspaces = []
  try {
    workspaces = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory())
  } catch {
    return out
  }
  const workspaceFilter = String(options.workspace || '')
  for (const workspace of workspaces) {
    if (workspaceFilter !== '' && workspace.name !== workspaceFilter) continue
    const base = path.join(root, workspace.name)
    let sessions = []
    try {
      sessions = fs.readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    } catch {
      continue
    }
    for (const session of sessions) {
      const dir = path.join(base, session.name)
      let file = ''
      let stat = null
      for (const name of SESSION_FILE_NAMES) {
        const candidate = path.join(dir, name)
        try {
          const candidateStat = fs.statSync(candidate)
          if (candidateStat.isFile()) {
            file = candidate
            stat = candidateStat
            break
          }
        } catch {
          // 换个文件名继续找
        }
      }
      if (file === '') continue
      out.push({
        sessionId: session.name,
        workspace: workspace.name,
        dir,
        file,
        bytes: stat === null ? 0 : stat.size,
        mtime: stat === null ? 0 : stat.mtimeMs,
      })
    }
  }
  out.sort((left, right) => right.mtime - left.mtime)
  const wantedCwd = normalizeCwd(options.cwd)
  let items = out
  if (wantedCwd !== '') {
    const matched = []
    for (const item of out) {
      item.cwd = sessionCwd([readHeadEvent(item.file)].filter((event) => event !== null)) || ''
      if (normalizeCwd(item.cwd) === wantedCwd) matched.push(item)
    }
    items = matched
  }
  const limit = Number(options.limit)
  return Number.isFinite(limit) && limit > 0 ? items.slice(0, limit) : items
}

/**
 * 读一个会话文件（只读）。永不抛错：读失败 / 未知版本都以 status+reason 返回。
 * @returns {{ok:boolean,status:string,reason:string,sourceVersion:number|null,versionKnown:boolean,
 *   file:string,compressedBytes:number,decodedBytes:number,frames:number,completeFrames:number,
 *   truncatedTail:boolean,badLines:number,badLineSamples:string[],eventCount:number,
 *   typeCounts:Record<string,number>,events:object[]}}
 */
export function readSession(fileOrSession, options = {}) {
  const file = typeof fileOrSession === 'string'
    ? fileOrSession
    : String((fileOrSession && typeof fileOrSession === 'object' && fileOrSession.file) || '')
  const base = {
    ok: false, status: 'unreadable', reason: '', sourceVersion: null, versionKnown: false,
    file, compressedBytes: 0, decodedBytes: 0, frames: 0, completeFrames: 0,
    truncatedTail: false, badLines: 0, badLineSamples: [], eventCount: 0, typeCounts: {}, events: [],
  }
  if (file === '') return { ...base, reason: 'missing-file' }
  let buffer
  try {
    buffer = fs.readFileSync(file)
  } catch (failure) {
    const code = failure && failure.code ? String(failure.code) : String(failure)
    return { ...base, reason: 'read-failed: ' + code }
  }
  base.compressedBytes = buffer.length
  let payload
  if (/\.zstd$/iu.test(file)) {
    if (!zstdAvailable()) return { ...base, reason: 'zstd-unsupported' }
    payload = decodeZstdPayload(buffer)
  } else {
    payload = { mode: 'plain', text: buffer.toString('utf8'), frames: 0, completeFrames: 0, truncatedTail: false, error: '', frameStarts: 0, decodedBy: 'plain' }
  }
  const parsed = parseEventText(payload.text)
  const version = detectSourceVersion(parsed.events)
  let status = 'ok'
  if (parsed.events.length === 0) status = payload.text.trim() === '' ? 'empty' : 'no-parseable-events'
  else if (!version.known) status = version.version === null ? 'version-missing' : 'unknown-version'
  let reason = version.reason
  if (reason === '' && parsed.events.length === 0) reason = payload.error || 'no-events'
  if (reason === '' && payload.truncatedTail) reason = 'truncated-tail'
  if (reason === '' && parsed.badLines > 0) reason = 'bad-lines-skipped'
  const typeCounts = {}
  for (const event of parsed.events) {
    const type = event && typeof event.type === 'string' && event.type !== '' ? event.type : 'unknown'
    typeCounts[type] = (typeCounts[type] || 0) + 1
  }
  return {
    ...base,
    ok: status === 'ok',
    status,
    reason,
    sourceVersion: version.version,
    versionKnown: version.known,
    compressedBytes: buffer.length,
    decodedBytes: Buffer.byteLength(payload.text, 'utf8'),
    frames: payload.frames,
    completeFrames: payload.completeFrames,
    truncatedTail: payload.truncatedTail,
    badLines: parsed.badLines,
    badLineSamples: parsed.badLineSamples,
    eventCount: parsed.events.length,
    typeCounts,
    events: parsed.events,
  }
}

/** 只要事件数组的便捷入口：读失败返回 []，未知版本照常返回事件（fail-open）。 */
export function readSessionEvents(fileOrSession, options = {}) {
  return readSession(fileOrSession, options).events
}

function textOf(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/**
 * 抽原话：默认只取 user/message 与 assistant/message（includeSpliced 才带 agent/inbox/spliced）。
 * 每条带 seq/time/role/messageId/text/textBytes/sha256；sha256 用于 L0 页 id 与去重核对。
 */
export function toUtterances(events, options = {}) {
  const includeSpliced = options.includeSpliced === true
  const includeInjected = options.includeInjected === true
  const out = []
  for (const event of Array.isArray(events) ? events : []) {
    if (event === null || typeof event !== 'object') continue
    const type = String(event.type || '')
    const data = event.data && typeof event.data === 'object' ? event.data : {}
    let role = ''
    let kind = type
    let messageId = ''
    let text = ''
    let sourceKind = ''
    if (type === 'user/message') {
      role = 'user'
      const content = Array.isArray(data.content) ? data.content : (data.message && data.message.content)
      text = textOf(content)
      messageId = String(data.id || (data.message && data.message.id) || '')
      sourceKind = String((data.source && data.source.kind) || '')
    } else if (type === 'assistant/message') {
      role = 'assistant'
      const content = data.message && data.message.content !== undefined ? data.message.content : data.content
      text = textOf(content)
      messageId = String((data.message && data.message.id) || data.id || '')
      sourceKind = String((data.source && data.source.kind) || '')
    } else if (type === 'agent/inbox/spliced' && includeSpliced) {
      role = 'user'
      kind = 'agent/inbox/spliced'
      const inserted = Array.isArray(data.inserted) ? data.inserted : []
      text = inserted.map((item) => textOf(item && item.content)).filter((value) => value !== '').join('\n')
      sourceKind = 'agent-inbox'
    } else {
      continue
    }
    if (text === '') continue
    // 默认只收真人 user 原话；run_code 提示、system-reminder、memory/skill 注入等
    // 也以 user/message 形式出现，source.kind 不是 user，混进来会污染边界与巩固。
    if (!includeInjected && kind === 'user/message' && role === 'user' && sourceKind !== '' && sourceKind !== 'user') continue
    out.push({
      seq: Number(event.seq) || null,
      time: Number(event.time) || null,
      turn: Number(data.turn) || null,
      role,
      kind,
      messageId,
      sourceKind,
      text,
      textBytes: Buffer.byteLength(text, 'utf8'),
      sha256: sha256OfText(text),
    })
  }
  return out
}
