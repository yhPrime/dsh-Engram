/**
 * 原文页存储（P1，计划书 §3.4 / §5）：内容寻址、不可变、零模型。
 *
 * 页 = 一段用户/助手原话（按 2048 token 切，切法在摄入层，P2）。本模块只负责：
 *  - put：同文本只落一份，pageId = page_<sha256(text)>；
 *  - get：按 pageId 取回全文，读时重算 sha256，防手改；
 *  - verify/list/stats：只读审计。
 *
 * 布局：pages/<sha 前两位>/<sha>.json；写临时文件再 rename，避免半页。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const PAGE_STORE_VERSION = 1
const PAGE_RE = /^page_[a-f0-9]{64}$/u

function pageError(code, message, extra) {
  const error = new Error(message)
  error.code = code
  if (extra) Object.assign(error, extra)
  return error
}

export function sha256Of(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')
}

export function pageIdOf(text) {
  return 'page_' + sha256Of(text)
}

function normalizePageId(value) {
  const raw = String(value || '')
  if (raw === '') throw pageError('PAGE_ID_REQUIRED', 'page id is required')
  const sha = raw.startsWith('page_') ? raw.slice(5) : raw
  if (!/^[a-f0-9]{64}$/u.test(sha)) throw pageError('PAGE_ID_INVALID', 'invalid page id: ' + raw)
  return { pageId: 'page_' + sha, sha }
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(16).slice(2)
  fs.writeFileSync(tmp, JSON.stringify(value), 'utf8')
  try {
    fs.renameSync(tmp, file)
    return true
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }) } catch { /* ignore */ }
    if (fs.existsSync(file)) return false
    throw error
  }
}

export function openPageStore(options = {}) {
  const root = path.resolve(String(options.root || ''))
  if (root === path.resolve('')) throw pageError('PAGE_STORE_NO_ROOT', 'page store root is required')
  const dir = path.join(root, 'pages')
  fs.mkdirSync(dir, { recursive: true })
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  function fileOf(sha) {
    return path.join(dir, sha.slice(0, 2), sha + '.json')
  }

  function readMeta(sha) {
    const file = fileOf(sha)
    let raw
    try {
      raw = fs.readFileSync(file, 'utf8')
    } catch (error) {
      if (error && error.code === 'ENOENT') return null
      throw error
    }
    let meta
    try {
      meta = JSON.parse(raw)
    } catch (error) {
      throw pageError('PAGE_CORRUPT', 'page json is corrupt: ' + file, { file })
    }
    if (sha256Of(meta.text) !== sha) {
      throw pageError('PAGE_CORRUPT', 'page content does not match its id: ' + file, { file })
    }
    return meta
  }

  function put(input = {}) {
    const text = typeof input.text === 'string' ? input.text : ''
    if (text === '') throw pageError('PAGE_EMPTY', 'page text is required')
    const sha = sha256Of(text)
    const pageId = 'page_' + sha
    const existing = readMeta(sha)
    if (existing) return { pageId, sha256: sha, created: false, bytes: existing.bytes, tokenCount: existing.tokenCount ?? null }
    const meta = {
      v: PAGE_STORE_VERSION,
      pageId,
      sha256: sha,
      bytes: Buffer.byteLength(text, 'utf8'),
      tokenCount: Number.isFinite(Number(input.tokenCount)) ? Number(input.tokenCount) : null,
      sessionId: input.sessionId === undefined || input.sessionId === null ? null : String(input.sessionId),
      seqFrom: Number.isFinite(Number(input.seqFrom)) ? Number(input.seqFrom) : null,
      seqTo: Number.isFinite(Number(input.seqTo)) ? Number(input.seqTo) : null,
      sourceVersion: Number.isFinite(Number(input.sourceVersion)) ? Number(input.sourceVersion) : null,
      actor: input.actor === undefined || input.actor === null ? null : String(input.actor),
      createdAt: input.createdAt ? String(input.createdAt) : new Date(now()).toISOString(),
      text,
    }
    const created = atomicWriteJson(fileOf(sha), meta)
    return { pageId, sha256: sha, created, bytes: meta.bytes, tokenCount: meta.tokenCount }
  }

  function get(pageId) {
    const normalized = normalizePageId(pageId)
    const meta = readMeta(normalized.sha)
    return meta === null ? null : meta
  }

  function has(pageId) {
    try {
      return readMeta(normalizePageId(pageId).sha) !== null
    } catch {
      return false
    }
  }

  function list(rawOptions = {}) {
    const limit = Math.max(1, Math.min(Number(rawOptions.limit) || 100, 10000))
    const offset = Math.max(0, Number(rawOptions.offset) || 0)
    const sessionId = rawOptions.sessionId === undefined ? null : String(rawOptions.sessionId)
    const found = []
    let shards = []
    try {
      shards = fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    } catch {
      shards = []
    }
    for (const shard of shards) {
      let files = []
      try {
        files = fs.readdirSync(path.join(dir, shard.name), { withFileTypes: true })
      } catch { continue }
      for (const file of files) {
        if (!file.isFile() || !file.name.endsWith('.json')) continue
        const sha = file.name.slice(0, -5)
        if (!/^[a-f0-9]{64}$/u.test(sha)) continue
        let meta
        try { meta = readMeta(sha) } catch { continue }
        if (!meta) continue
        if (sessionId !== null && meta.sessionId !== sessionId) continue
        found.push({
          pageId: meta.pageId,
          sha256: meta.sha256,
          bytes: meta.bytes,
          tokenCount: meta.tokenCount,
          sessionId: meta.sessionId,
          seqFrom: meta.seqFrom,
          seqTo: meta.seqTo,
          createdAt: meta.createdAt,
        })
      }
    }
    found.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)))
    return { total: found.length, items: found.slice(offset, offset + limit) }
  }

  function verify(rawOptions = {}) {
    const maxErrors = Math.max(1, Number(rawOptions.maxErrors) || 20)
    const errors = []
    let pages = 0
    let bytes = 0
    for (const entry of list({ limit: 10000, offset: 0 }).items) {
      pages += 1
      bytes += entry.bytes
      try {
        const meta = readMeta(entry.sha256)
        if (!meta) errors.push({ pageId: entry.pageId, reason: 'missing' })
      } catch (error) {
        errors.push({ pageId: entry.pageId, reason: error.message })
      }
      if (errors.length >= maxErrors) break
    }
    return { ok: errors.length === 0, pages, bytes, errors }
  }

  function stats() {
    const all = list({ limit: 10000, offset: 0 })
    let bytes = 0
    for (const item of all.items) bytes += item.bytes
    return { root, dir, pages: all.total, bytes }
  }

  return { put, get, has, list, verify, stats, pageIdOf, sha256Of, root, dir }
}

export default openPageStore