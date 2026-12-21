/**
 * M1 L0 object layer: immutable content-addressed hot objects, verified reads,
 * append-only cold segments, restore and orphan GC.
 *
 * Reads never go through the single writer actor: openL0Store opens its own
 * read-only SQLite connection (WAL snapshot) and verifies stored bytes outside
 * any transaction. Writes are exported as apply functions used by the actor
 * ops registry in ./ops/index.js; callers normally use openL0Store({dataDir,
 * actor}) whose write methods submit to that actor.
 *
 * Error codes (persistenceError): L0_MISSING, L0_HASH_MISMATCH, L0_INVALID,
 * STORE_READ_ONLY, STORE_BAD_REQUEST.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { openReadOnly, withImmediateTransaction, readSchemaVersion } from './driver.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { primaryDbPath } from './paths.js'

export const L0_CODES = Object.freeze({
  MISSING: 'L0_MISSING',
  HASH_MISMATCH: 'L0_HASH_MISMATCH',
  INVALID: 'L0_INVALID',
})

export const L0_KINDS = Object.freeze(['page', 'tool_output', 'attachment', 'export', 'archive', 'other'])
export const L0_ENCODINGS = Object.freeze(['json_text', 'identity', 'gzip', 'zstd', 'br'])
export const L0_STATUSES = Object.freeze(['present', 'missing', 'quarantined', 'evicted'])
export const L0_COLUMNS = 'id, kind, hash_algo, content_hash, storage_tier, rel_path, offset, length, encoding, object_hash, raw_bytes, stored_bytes, mime_type, source_ref_json, status, created_at, verified_at'

// Windows exFAT rejects linkSync for two ordinary files with EISDIR (observed on D:).
// Only treat it as "no hard links" inside a linkSync catch, never around other I/O.
const HARDLINK_UNSUPPORTED_CODES = new Set(['EPERM', 'ENOTSUP', 'EXDEV', 'ENOSYS', 'EISDIR'])

export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex')
}

function l0Error(code, message, details) {
  return persistenceError(code, message, details === undefined ? undefined : { details })
}

function nowIso(now) {
  if (typeof now === 'function') return nowIso(now())
  if (now === undefined || now === null) return new Date().toISOString()
  const d = now instanceof Date ? now : new Date(now)
  if (Number.isNaN(d.getTime())) throw l0Error(ERROR_CODES.BAD_REQUEST, 'invalid timestamp')
  return d.toISOString()
}

/** Validate a data-root-relative POSIX path. Rejects absolute, drive, backslash, dot segments. */
export function normalizeRelPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) throw l0Error(L0_CODES.INVALID, 'L0 rel_path must be a non-empty relative path')
  if (relPath.includes('\0')) throw l0Error(L0_CODES.INVALID, 'L0 rel_path must not contain NUL')
  if (relPath.includes('\\')) throw l0Error(L0_CODES.INVALID, 'L0 rel_path must use forward slashes: ' + relPath)
  if (relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath)) throw l0Error(L0_CODES.INVALID, 'L0 rel_path must be relative: ' + relPath)
  for (const part of relPath.split('/')) {
    if (part === '' || part === '.' || part === '..') throw l0Error(L0_CODES.INVALID, 'L0 rel_path has an invalid segment: ' + relPath)
  }
  return relPath
}

export function resolveDataPath(dataDir, relPath) {
  const root = path.resolve(String(dataDir || ''))
  const rel = normalizeRelPath(relPath)
  const full = path.resolve(root, ...rel.split('/'))
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep
  const fullNorm = process.platform === 'win32' ? full.toLowerCase() : full
  const rootNorm = process.platform === 'win32' ? rootWithSep.toLowerCase() : rootWithSep
  if (!fullNorm.startsWith(rootNorm)) throw l0Error(L0_CODES.INVALID, 'L0 rel_path escapes the data root: ' + relPath)
  return full
}

export function fsyncDirBestEffort(dir) {
  try {
    const fd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  } catch { /* directory fsync is not supported on every platform/filesystem */ }
}

function writeDurableTemp(dir, tmpName, bytes) {
  fs.mkdirSync(dir, { recursive: true })
  const tmp = path.join(dir, tmpName)
  let fd = null
  try {
    fd = fs.openSync(tmp, 'wx', 0o600)
    fs.writeFileSync(fd, bytes)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = null
    return tmp
  } catch (error) {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
}

/**
 * Create an immutable content-addressed object. If target already exists its
 * bytes are verified against the expected hash; identical bytes are reused.
 * A temp file is fsynced then hard-linked into place (never overwrites), and
 * the directory entry is flushed. Filesystems without hard links fall back to
 * a fresh existence/hash check followed by rename of that durable temp.
 * Rename replaces an existing name, so no-clobber across unsupported-filesystem
 * writers relies on the single-writer actor; this is not atomic no-replace.
 * The fallback still rejects divergent existing bytes and never unlinks them.
 * Crashes may leave an unreferenced temp/orphan, never a referenced partial.
 */
export function putImmutableObject(dataDir, relPath, bytes, { expectedHash } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const rel = normalizeRelPath(relPath)
  const full = resolveDataPath(dataDir, rel)
  const expected = expectedHash || sha256Hex(buf)
  const dir = path.dirname(full)
  fs.mkdirSync(dir, { recursive: true })
  if (fs.existsSync(full)) {
    const existing = fs.readFileSync(full)
    const actual = sha256Hex(existing)
    if (actual !== expected) {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 object does not match expected hash: ' + rel, { relPath: rel, expectedHash: expected, actualHash: actual })
    }
    return { relPath: rel, fullPath: full, created: false, bytes: existing.length, sha256: actual }
  }
  const tmp = writeDurableTemp(dir, '.' + path.basename(full) + '.partial-' + process.pid + '-' + crypto.randomBytes(8).toString('hex'), buf)
  try {
    try {
      fs.linkSync(tmp, full)
    } catch (error) {
      if (error && error.code === 'EEXIST') {
        // Race or leftover: verify the winner instead of overwriting it.
        const existing = fs.readFileSync(full)
        const actual = sha256Hex(existing)
        if (actual !== expected) throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 object does not match expected hash: ' + rel, { relPath: rel, expectedHash: expected, actualHash: actual })
        try { fs.unlinkSync(tmp) } catch { /* ignore */ }
        return { relPath: rel, fullPath: full, created: false, bytes: existing.length, sha256: actual }
      }
      if (error && HARDLINK_UNSUPPORTED_CODES.has(error.code)) {
        // Filesystems without hard links: verify any fresh winner, then rename.
        // This fallback is safe for cooperative writes only under single-writer
        // serialization; Node exposes no atomic no-replace rename here.
        if (fs.existsSync(full)) {
          const existing = fs.readFileSync(full)
          const actual = sha256Hex(existing)
          if (actual !== expected) throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 object does not match expected hash: ' + rel, { relPath: rel, expectedHash: expected, actualHash: actual })
          try { fs.unlinkSync(tmp) } catch { /* ignore */ }
          return { relPath: rel, fullPath: full, created: false, bytes: existing.length, sha256: actual }
        }
        fs.renameSync(tmp, full)
        fsyncDirBestEffort(dir)
        return { relPath: rel, fullPath: full, created: true, bytes: buf.length, sha256: expected }
      }
      throw error
    }
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    fsyncDirBestEffort(dir)
    return { relPath: rel, fullPath: full, created: true, bytes: buf.length, sha256: expected }
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
}

/**
 * Write a brand-new append-only cold segment. Never overwrites an existing
 * segment: throws EEXIST/L0_INVALID if the target name already exists.
 */
export function putNewSegment(dataDir, relPath, bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)
  const rel = normalizeRelPath(relPath)
  const full = resolveDataPath(dataDir, rel)
  const dir = path.dirname(full)
  fs.mkdirSync(dir, { recursive: true })
  if (fs.existsSync(full)) throw l0Error(L0_CODES.INVALID, 'cold segment already exists (append-only, no overwrite): ' + rel, { relPath: rel })
  const tmp = writeDurableTemp(dir, '.' + path.basename(full) + '.partial-' + process.pid + '-' + crypto.randomBytes(8).toString('hex'), buf)
  try {
    try {
      fs.linkSync(tmp, full)
    } catch (error) {
      if (error && error.code === 'EEXIST') throw l0Error(L0_CODES.INVALID, 'cold segment already exists (append-only, no overwrite): ' + rel, { relPath: rel })
      if (error && HARDLINK_UNSUPPORTED_CODES.has(error.code)) {
        // Same single-writer rename fallback as putImmutableObject. A fresh
        // existing segment is always rejected, including on Windows exFAT.
        if (fs.existsSync(full)) throw l0Error(L0_CODES.INVALID, 'cold segment already exists (append-only, no overwrite): ' + rel, { relPath: rel })
        fs.renameSync(tmp, full)
        fsyncDirBestEffort(dir)
        return { relPath: rel, fullPath: full, bytes: buf.length, sha256: sha256Hex(buf) }
      }
      throw error
    }
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    fsyncDirBestEffort(dir)
    return { relPath: rel, fullPath: full, bytes: buf.length, sha256: sha256Hex(buf) }
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
}

function inflateStored(pointer, stored) {
  const encoding = pointer.encoding
  if (encoding === 'identity') return stored
  if (encoding === 'gzip') return requireZlib().gunzipSync(stored)
  if (encoding === 'br') return requireZlib().brotliDecompressSync(stored)
  if (encoding === 'zstd') {
    const z = requireZlib()
    if (typeof z.zstdDecompressSync !== 'function') throw l0Error(L0_CODES.INVALID, 'zstd decoding is not supported by this Node runtime')
    return z.zstdDecompressSync(stored)
  }
  throw l0Error(L0_CODES.INVALID, 'unsupported L0 encoding: ' + String(encoding))
}

let zlibModule = null
function requireZlib() {
  if (!zlibModule) throw l0Error(L0_CODES.INVALID, 'compressed L0 encoding is unavailable')
  return zlibModule
}
import zlib from 'node:zlib'
zlibModule = zlib

/**
 * Verify a pointer against the bytes read from its storage slice.
 * Returns {raw, text, storedBytes, contentHash, objectHash}.
 */
export function verifyPointerSlice(pointer, stored, options = {}) {
  if (!pointer || typeof pointer !== 'object') throw l0Error(L0_CODES.INVALID, 'L0 pointer is required')
  const buf = Buffer.isBuffer(stored) ? stored : Buffer.from(stored)
  const metadataOnly = options.metadataOnly === true
  const objectHash = sha256Hex(buf)
  const expectedObject = String(pointer.object_hash || '')
  if (!metadataOnly && objectHash !== expectedObject) {
    throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 stored bytes do not match object_hash for ' + pointer.id, {
      id: pointer.id, kind: 'object_hash', expected: expectedObject, actual: objectHash, relPath: pointer.rel_path,
    })
  }
  const encoding = String(pointer.encoding || '')
  if (pointer.length !== null && pointer.length !== undefined && Number(pointer.stored_bytes) !== buf.length) {
    throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 stored byte count does not match pointer length for ' + pointer.id, {
      id: pointer.id, kind: 'stored_bytes', expected: Number(pointer.stored_bytes), actual: buf.length,
    })
  }
  let raw
  let text
  if (encoding === 'json_text') {
    let parsed
    try { parsed = JSON.parse(buf.toString('utf8')) } catch (error) {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 json_text envelope is not valid JSON for ' + pointer.id, { id: pointer.id, kind: 'json_text', cause: error && error.message })
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.text !== 'string') {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 json_text envelope lacks text for ' + pointer.id, { id: pointer.id, kind: 'json_text' })
    }
    if (parsed.sha256 !== undefined && parsed.sha256 !== String(pointer.content_hash)) {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 json_text envelope sha256 does not match pointer content_hash for ' + pointer.id, { id: pointer.id, kind: 'content_hash', expected: pointer.content_hash, actual: parsed.sha256 })
    }
    if (pointer.kind === 'page' && parsed.pageId !== undefined && parsed.pageId !== 'page_' + String(pointer.content_hash)) {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 json_text envelope pageId does not match pointer content hash for ' + pointer.id, { id: pointer.id, kind: 'page_id', expected: 'page_' + pointer.content_hash, actual: parsed.pageId })
    }
    text = parsed.text
    raw = Buffer.from(text, 'utf8')
  } else {
    raw = inflateStored(pointer, buf)
  }
  if (Number.isFinite(pointer.raw_bytes) && raw.length !== Number(pointer.raw_bytes)) {
    throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 logical content length does not match raw_bytes for ' + pointer.id, { id: pointer.id, kind: 'raw_bytes', expected: Number(pointer.raw_bytes), actual: raw.length })
  }
  const contentHash = sha256Hex(raw)
  if (contentHash !== String(pointer.content_hash || '')) {
    throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 logical content does not match content_hash for ' + pointer.id, { id: pointer.id, kind: 'content_hash', expected: pointer.content_hash, actual: contentHash })
  }
  if (text === undefined && (pointer.kind === 'page' || (pointer.mime_type && String(pointer.mime_type).toLowerCase().startsWith('text/')))) {
    text = raw.toString('utf8')
  }
  return { raw, text, rawBytes: raw.length, storedBytes: buf.length, contentHash, objectHash }
}

/**
 * Read a pointer's storage bytes from disk (honouring offset/length), then
 * verify object_hash, logical length and content_hash. Any mismatch throws
 * L0_HASH_MISMATCH; a missing file throws L0_MISSING. Never returns partial or
 * fabricated content.
 */
export function verifyPointerAt(dataDir, pointer) {
  const rel = normalizeRelPath(pointer.rel_path)
  const full = resolveDataPath(dataDir, rel)
  let whole
  try {
    whole = fs.readFileSync(full)
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) {
      throw l0Error(L0_CODES.MISSING, 'L0 object file is missing: ' + rel + ' (' + pointer.id + ')', { id: pointer.id, relPath: rel, kind: 'file_missing' })
    }
    throw error
  }
  let stored
  if (pointer.offset !== null && pointer.offset !== undefined || pointer.length !== null && pointer.length !== undefined) {
    const offset = pointer.offset === null || pointer.offset === undefined ? 0 : Number(pointer.offset)
    const length = pointer.length === null || pointer.length === undefined ? whole.length - offset : Number(pointer.length)
    if (!Number.isInteger(offset) || !Number.isInteger(length) || offset < 0 || length < 0 || offset + length > whole.length) {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 cold slice is out of range for ' + pointer.id, { id: pointer.id, kind: 'slice_bounds', offset, length, fileBytes: whole.length, relPath: rel })
    }
    stored = whole.subarray(offset, offset + length)
  } else {
    stored = whole
    if (Number.isFinite(pointer.stored_bytes) && Number(pointer.stored_bytes) !== whole.length) {
      throw l0Error(L0_CODES.HASH_MISMATCH, 'L0 stored file size does not match stored_bytes for ' + pointer.id, { id: pointer.id, kind: 'stored_bytes', expected: Number(pointer.stored_bytes), actual: whole.length, relPath: rel })
    }
  }
  const result = verifyPointerSlice(pointer, stored)
  return { ...result, pointer, relPath: rel }
}

function markStatus(db, ctx, id, status, action, details = {}) {
  const ts = nowIso(ctx && ctx.now)
  const current = db.prepare('SELECT status FROM l0_objects WHERE id=?').get(id)
  if (!current) return false
  withImmediateTransaction(db, (tx) => {
    tx.prepare('UPDATE l0_objects SET status=?, verified_at=? WHERE id=?').run(status, ts, id)
    const actorKind = (ctx && ctx.actorKind) || 'actor'
    const actorId = (ctx && (ctx.actorId || ctx.actor)) || null
    tx.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)')
      .run('aud_' + crypto.randomUUID(), ts, actorKind, actorId === null ? null : String(actorId), action, 'l0_object', id, details.reason || null, (ctx && ctx.requestId) || null, (ctx && ctx.txId) || null, JSON.stringify({ ...details, id, code: details.code || null }))
  })
  return true
}

function insertAudit(tx, ctx, action, id, details = {}, beforeHash = null, afterHash = null) {
  const ts = nowIso(ctx && ctx.now)
  const actorKind = (ctx && ctx.actorKind) || 'actor'
  const actorId = (ctx && (ctx.actorId || ctx.actor)) || null
  tx.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('aud_' + crypto.randomUUID(), ts, actorKind, actorId === null ? null : String(actorId), action, 'l0_object', id, details.reason || null, (ctx && ctx.requestId) || null, (ctx && ctx.txId) || null, beforeHash, afterHash, JSON.stringify(details))
}

function normalizeSourceRef(meta) {
  const ref = meta.sourceRef !== undefined ? meta.sourceRef : meta.source_ref
  if (ref === undefined || ref === null) return null
  try { return typeof ref === 'string' ? ref : JSON.stringify(ref) } catch { return null }
}

function nowFromCtx(ctx) { return nowIso(ctx && ctx.now) }

function putPageOpRun(ctx, payload = {}) {
  const text = payload.text
  if (typeof text !== 'string' || text.length === 0) throw l0Error(ERROR_CODES.BAD_REQUEST, 'l0.putPage requires non-empty string text')
  const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {}
  const dataDir = ctx.dataDir
  const raw = Buffer.from(text, 'utf8')
  const hash = sha256Hex(raw)
  const id = 'page_' + hash
  const relPath = 'l0/pages/' + hash.slice(0, 2) + '/' + hash + '.txt'
  // Idempotence BEFORE creating any object: a migrated legacy page may be
  // registered as l0_page_<contentHash> with encoding=json_text, where
  // object_hash=sha256(envelope file) while content_hash=sha256(text). That is
  // a valid representation of the same logical page; verify it as stored and
  // return the existing pointer without writing a duplicate l0/pages object.
  let existing = ctx.db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
  if (!existing) existing = ctx.db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE kind=? AND content_hash=?').get('page', hash)
  if (existing) {
    if (existing.content_hash !== hash) throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 page row does not match content hash: ' + id)
    // Verify the stored bytes/slice (object_hash, envelope or identity decode,
    // logical content_hash and length). Throws L0_MISSING/L0_HASH_MISMATCH; no
    // new object has been written yet, so a failed check leaves no orphan.
    verifyPointerAt(dataDir, existing)
    return { id: existing.id, contentHash: existing.content_hash, pointer: existing, created: false, objectCreated: false, existing: true }
  }
  const written = putImmutableObject(dataDir, relPath, raw, { expectedHash: hash })
  const createdAt = meta.createdAt ? nowIso(meta.createdAt) : nowFromCtx(ctx)
  const ts = nowFromCtx(ctx)
  const result = withImmediateTransaction(ctx.db, (tx) => {
    let row = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
    if (!row) row = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE kind=? AND content_hash=?').get('page', hash)
    if (row) {
      // Single writer makes this a race-only path; logical content hash is the
      // canonical identity across identity/json_text encodings.
      if (row.content_hash !== hash) throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 page row does not match content hash: ' + id)
      verifyPointerAt(dataDir, row)
      return { id: row.id, contentHash: row.content_hash, pointer: row, created: false, objectCreated: written.created }
    }
    tx.prepare('INSERT INTO l0_objects(id, kind, hash_algo, content_hash, storage_tier, rel_path, offset, length, encoding, object_hash, raw_bytes, stored_bytes, mime_type, source_ref_json, status, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, 'page', 'sha256', hash, 'hot', relPath, 'identity', hash, raw.length, raw.length, meta.mimeType || meta.mime_type || 'text/plain; charset=utf-8', normalizeSourceRef(meta), 'present', createdAt, ts)
    insertAudit(tx, ctx, 'l0.put', id, { kind: 'page', contentHash: hash, relPath }, null, hash)
    row = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
    return { id, contentHash: hash, pointer: row, created: true, objectCreated: written.created }
  })
  return result
}

function putBlobOpRun(ctx, payload = {}) {
  const meta = payload.meta && typeof payload.meta === 'object' ? payload.meta : {}
  const kind = payload.kind || meta.kind || 'other'
  if (!L0_KINDS.includes(kind) || kind === 'page') throw l0Error(ERROR_CODES.BAD_REQUEST, 'l0.putBlob kind must be one of tool_output, attachment, export, archive, other')
  let raw
  if (Buffer.isBuffer(payload.bytes)) raw = payload.bytes
  else if (payload.bytes instanceof Uint8Array) raw = Buffer.from(payload.bytes)
  else if (payload.bytes instanceof ArrayBuffer) raw = Buffer.from(payload.bytes)
  else if (typeof payload.bytes === 'string') raw = Buffer.from(payload.bytes, 'utf8')
  else throw l0Error(ERROR_CODES.BAD_REQUEST, 'l0.putBlob requires bytes (Uint8Array/Buffer/ArrayBuffer)')
  const dataDir = ctx.dataDir
  const hash = sha256Hex(raw)
  const id = 'l0_' + kind + '_' + hash
  const relPath = 'l0/blobs/' + hash.slice(0, 2) + '/' + kind + '-' + hash + '.bin'
  // Same pre-write compatibility/dedup as putPage: verify any existing row of
  // this logical content before creating bytes, so dedup never leaves orphans.
  let existing = ctx.db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
  if (!existing) existing = ctx.db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE kind=? AND content_hash=?').get(kind, hash)
  if (existing) {
    if (existing.content_hash !== hash) throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 blob row does not match content hash: ' + id)
    verifyPointerAt(dataDir, existing)
    return { id: existing.id, contentHash: existing.content_hash, pointer: existing, created: false, objectCreated: false, existing: true }
  }
  const written = putImmutableObject(dataDir, relPath, raw, { expectedHash: hash })
  const createdAt = meta.createdAt ? nowIso(meta.createdAt) : nowFromCtx(ctx)
  const ts = nowFromCtx(ctx)
  const mimeType = payload.mimeType || payload.mime_type || meta.mimeType || meta.mime_type || 'application/octet-stream'
  const sourceRef = payload.sourceRef !== undefined ? payload.sourceRef : meta.sourceRef
  const normalizedMeta = sourceRef !== undefined ? { ...meta, sourceRef } : meta
  return withImmediateTransaction(ctx.db, (tx) => {
    let row = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
    if (!row) row = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE kind=? AND content_hash=?').get(kind, hash)
    if (row) {
      if (row.content_hash !== hash) throw l0Error(L0_CODES.HASH_MISMATCH, 'existing L0 blob row does not match content hash: ' + id)
      verifyPointerAt(dataDir, row)
      return { id: row.id, contentHash: row.content_hash, pointer: row, created: false, objectCreated: written.created }
    }
    tx.prepare('INSERT INTO l0_objects(id, kind, hash_algo, content_hash, storage_tier, rel_path, offset, length, encoding, object_hash, raw_bytes, stored_bytes, mime_type, source_ref_json, status, created_at, verified_at) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind, 'sha256', hash, 'hot', relPath, 'identity', hash, raw.length, raw.length, String(mimeType), normalizeSourceRef(normalizedMeta), 'present', createdAt, ts)
    insertAudit(tx, ctx, 'l0.put', id, { kind, contentHash: hash, relPath, mimeType: String(mimeType) }, null, hash)
    row = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
    return { id, contentHash: hash, pointer: row, created: true, objectCreated: written.created }
  })
}

function readRow(db, id) {
  const row = db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(String(id))
  if (!row) throw l0Error(L0_CODES.MISSING, 'L0 object is not registered: ' + String(id), { id: String(id), kind: 'not_registered' })
  return row
}

function verifyOpRun(ctx, payload = {}) {
  const db = ctx.db
  const dataDir = ctx.dataDir
  let rows
  if (payload.id !== undefined && payload.id !== null) rows = [readRow(db, payload.id)]
  else rows = db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects ORDER BY id ASC').all()
  const ts = nowFromCtx(ctx)
  const okRows = []
  const mismatches = []
  const missing = []
  const updates = []
  for (const row of rows) {
    try {
      const verified = verifyPointerAt(dataDir, row)
      okRows.push(row.id)
      updates.push({ id: row.id, status: 'present', ts, contentHash: verified.contentHash })
      if (row.status !== 'present') {
        // status repair is recorded below
      }
    } catch (error) {
      const code = error && error.code ? String(error.code) : 'L0_INVALID'
      if (code === L0_CODES.MISSING) {
        missing.push({ id: row.id, code, message: error.message })
        updates.push({ id: row.id, status: 'missing', ts, error: { code, message: error.message, details: error.details || null } })
      } else {
        mismatches.push({ id: row.id, code, message: error.message, details: error.details || null })
        updates.push({ id: row.id, status: 'quarantined', ts, error: { code, message: error.message, details: error.details || null } })
      }
    }
  }
  const toAudit = []
  withImmediateTransaction(db, (tx) => {
    for (const update of updates) {
      if (update.status === 'present') {
        tx.prepare('UPDATE l0_objects SET status=?, verified_at=? WHERE id=?').run('present', update.ts, update.id)
      } else {
        tx.prepare('UPDATE l0_objects SET status=?, verified_at=? WHERE id=?').run(update.status, update.ts, update.id)
        const row = rows.find((r) => r.id === update.id)
        if (row && row.status !== update.status) toAudit.push({ update, row })
      }
    }
    for (const { update, row } of toAudit) {
      insertAudit(tx, ctx, update.status === 'quarantined' ? 'l0.quarantine' : 'l0.status', update.id, { reason: update.error.code, code: update.error.code, message: update.error.message, previousStatus: row.status, contentHash: row.content_hash }, row.content_hash, row.content_hash)
    }
  })
  return {
    ok: mismatches.length === 0 && missing.length === 0,
    checked: rows.length,
    okCount: okRows.length,
    okIds: okRows,
    mismatches,
    missing,
  }
}

function markQuarantinedOrMissing(ctx, id, error) {
  try {
    const code = error && error.code === L0_CODES.MISSING ? L0_CODES.MISSING : L0_CODES.HASH_MISMATCH
    const status = code === L0_CODES.MISSING ? 'missing' : 'quarantined'
    markStatus(ctx.db, ctx, id, status, status === 'missing' ? 'l0.status' : 'l0.quarantine', { reason: code, code, message: error && error.message ? error.message : String(error), details: error && error.details ? error.details : null })
  } catch { /* status marking must not mask the verification error */ }
}

function archiveToColdOpRun(ctx, payload = {}) {
  const db = ctx.db
  const dataDir = ctx.dataDir
  const id = payload.id === undefined || payload.id === null ? '' : String(payload.id)
  if (!id) throw l0Error(ERROR_CODES.BAD_REQUEST, 'l0.archiveToCold requires id')
  let row = readRow(db, id)
  if (row.storage_tier === 'cold') {
    if (row.status !== 'present') {
      const err = new Error('L0 object ' + id + ' is already cold but status is ' + row.status)
      err.code = row.status === 'missing' ? L0_CODES.MISSING : L0_CODES.HASH_MISMATCH
      throw l0Error(err.code, err.message, { id, status: row.status, alreadyCold: true })
    }
    return { id, contentHash: row.content_hash, archived: false, alreadyCold: true, pointer: row }
  }
  if (row.status !== 'present') {
    throw l0Error(row.status === 'missing' ? L0_CODES.MISSING : L0_CODES.HASH_MISMATCH, 'L0 object ' + id + ' is not eligible for archiving: status=' + row.status, { id, status: row.status })
  }
  let verified
  try {
    verified = verifyPointerAt(dataDir, row)
  } catch (error) {
    if (error && (error.code === L0_CODES.MISSING || error.code === L0_CODES.HASH_MISMATCH)) markQuarantinedOrMissing(ctx, id, error)
    throw error
  }
  const raw = verified.raw
  const objectHash = sha256Hex(raw)
  // New append-only segment: one immutable file per archive operation, never overwrite.
  let name = payload.segmentName === undefined || payload.segmentName === null ? '' : String(payload.segmentName)
  if (name === '') name = 'cold-' + new Date().toISOString().replace(/[-:.]/g, '') + '-' + crypto.randomBytes(8).toString('hex') + '.seg'
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith('.')) throw l0Error(ERROR_CODES.BAD_REQUEST, 'segmentName must be a simple file name')
  const relPath = 'cold/segments/' + name
  putNewSegment(dataDir, relPath, raw)
  const ts = nowFromCtx(ctx)
  const updated = withImmediateTransaction(db, (tx) => {
    const before = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
    if (!before) throw l0Error(L0_CODES.MISSING, 'L0 object disappeared during archive: ' + id)
    if (before.storage_tier === 'cold' && before.status === 'present') return null
    const info = tx.prepare("UPDATE l0_objects SET storage_tier='cold', rel_path=?, offset=0, length=?, encoding='identity', object_hash=?, stored_bytes=?, status='present', verified_at=? WHERE id=? AND content_hash=? AND storage_tier='hot' AND rel_path=? AND object_hash=? AND status='present'")
      .run(relPath, raw.length, objectHash, raw.length, ts, id, row.content_hash, row.rel_path, row.object_hash)
    if (Number(info.changes) !== 1) throw l0Error(L0_CODES.HASH_MISMATCH, 'concurrent pointer change prevented archive of ' + id, { id, changes: Number(info.changes) })
    insertAudit(tx, ctx, 'archive', id, { reason: payload.reason || null, fromTier: 'hot', toTier: 'cold', fromRelPath: row.rel_path, toRelPath: relPath, offset: 0, length: raw.length, contentHash: row.content_hash, objectHash }, row.object_hash, objectHash)
    return tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
  })
  if (updated === null) {
    const current = readRow(db, id)
    return { id, contentHash: current.content_hash, archived: false, alreadyCold: true, pointer: current }
  }
  return { id, contentHash: updated.content_hash, archived: true, alreadyCold: false, pointer: updated }
}

function restoreFromColdOpRun(ctx, payload = {}) {
  const db = ctx.db
  const dataDir = ctx.dataDir
  const id = payload.id === undefined || payload.id === null ? '' : String(payload.id)
  if (!id) throw l0Error(ERROR_CODES.BAD_REQUEST, 'l0.restoreFromCold requires id')
  const row = readRow(db, id)
  if (row.storage_tier === 'hot' && row.status === 'present') {
    // Already hot: still verify so a corrupt hot copy is never blessed.
    try { verifyPointerAt(dataDir, row) } catch (error) {
      if (error && (error.code === L0_CODES.MISSING || error.code === L0_CODES.HASH_MISMATCH)) markQuarantinedOrMissing(ctx, id, error)
      throw error
    }
    return { id, contentHash: row.content_hash, restored: false, alreadyHot: true, pointer: row }
  }
  if (row.status !== 'present') throw l0Error(row.status === 'missing' ? L0_CODES.MISSING : L0_CODES.HASH_MISMATCH, 'L0 object ' + id + ' cannot be restored: status=' + row.status, { id, status: row.status })
  let verified
  try {
    verified = verifyPointerAt(dataDir, row)
  } catch (error) {
    if (error && (error.code === L0_CODES.MISSING || error.code === L0_CODES.HASH_MISMATCH)) markQuarantinedOrMissing(ctx, id, error)
    throw error
  }
  const raw = verified.raw
  const hash = row.content_hash
  const objectHash = sha256Hex(raw)
  const relPath = 'l0/restored/' + row.kind + '/' + hash.slice(0, 2) + '/' + hash + '-' + crypto.randomBytes(6).toString('hex') + '.bin'
  const full = resolveDataPath(dataDir, relPath)
  const dir = path.dirname(full)
  const tmp = writeDurableTemp(dir, '.' + path.basename(full) + '.partial', raw)
  try {
    if (fs.existsSync(full)) throw l0Error(L0_CODES.INVALID, 'restored hot path unexpectedly exists: ' + relPath)
    fs.renameSync(tmp, full)
    fsyncDirBestEffort(dir)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
  const ts = nowFromCtx(ctx)
  const updated = withImmediateTransaction(db, (tx) => {
    const before = tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
    if (!before) throw l0Error(L0_CODES.MISSING, 'L0 object disappeared during restore: ' + id)
    if (before.storage_tier === 'hot' && before.status === 'present') return null
    const info = tx.prepare("UPDATE l0_objects SET storage_tier='hot', rel_path=?, offset=NULL, length=NULL, encoding='identity', object_hash=?, stored_bytes=?, status='present', verified_at=? WHERE id=? AND content_hash=? AND storage_tier='cold' AND rel_path=? AND object_hash=? AND status='present'")
      .run(relPath, objectHash, raw.length, ts, id, row.content_hash, row.rel_path, row.object_hash)
    if (Number(info.changes) !== 1) throw l0Error(L0_CODES.HASH_MISMATCH, 'concurrent pointer change prevented restore of ' + id, { id, changes: Number(info.changes) })
    insertAudit(tx, ctx, 'restore_l0', id, { reason: payload.reason || null, fromTier: 'cold', toTier: 'hot', fromRelPath: row.rel_path, toRelPath: relPath, contentHash: row.content_hash, objectHash }, row.object_hash, objectHash)
    return tx.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id)
  })
  if (updated === null) {
    const current = readRow(db, id)
    return { id, contentHash: current.content_hash, restored: false, alreadyHot: true, pointer: current }
  }
  return { id, contentHash: updated.content_hash, restored: true, alreadyHot: false, pointer: updated }
}

function listFilesRecursive(root) {
  const out = []
  const walk = (dir) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (error) { if (error && error.code === 'ENOENT') return; throw error }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.push(full)
    }
  }
  walk(root)
  return out
}

function gcOrphansOpRun(ctx, payload = {}) {
  const db = ctx.db
  const dataDir = path.resolve(String(ctx.dataDir))
  const dryRun = payload.dryRun !== false
  const graceMs = payload.graceMs === undefined || payload.graceMs === null ? 0 : Math.max(0, Number(payload.graceMs) || 0)
  if (!Number.isFinite(graceMs)) throw l0Error(ERROR_CODES.BAD_REQUEST, 'graceMs must be a finite non-negative number')
  const nowMs = payload.nowMs !== undefined ? Number(payload.nowMs) : Date.now()
  const rows = db.prepare('SELECT id, rel_path FROM l0_objects').all()
  const referenced = new Set()
  for (const row of rows) {
    try { referenced.add(normalizeRelPath(row.rel_path)) } catch { /* malformed pointers are never treated as deletable references */ }
  }
  const roots = ['l0', 'cold']
  const candidates = []
  const skippedRecent = []
  for (const rootRel of roots) {
    const rootFull = path.join(dataDir, rootRel)
    for (const full of listFilesRecursive(rootFull)) {
      const rel = path.relative(dataDir, full).split(path.sep).join('/')
      if (referenced.has(rel)) continue
      let stat
      try { stat = fs.lstatSync(full) } catch { continue }
      if (!stat.isFile()) continue
      const ageMs = nowMs - stat.mtimeMs
      const item = { relPath: rel, bytes: stat.size, ageMs }
      // Grace is opt-in. With its default of zero, a filesystem timestamp
      // slightly ahead of the wall clock (exFAT rounds mtime up) must not hide
      // an orphan; a positive grace still conservatively protects that file.
      if (graceMs > 0 && ageMs + 1 < graceMs) { skippedRecent.push(item); continue }
      candidates.push(item)
    }
  }
  const removed = []
  let freedBytes = 0
  if (!dryRun) {
    for (const item of candidates) {
      const full = resolveDataPath(dataDir, item.relPath)
      try {
        fs.unlinkSync(full)
        removed.push(item.relPath)
        freedBytes += item.bytes
        fsyncDirBestEffort(path.dirname(full))
      } catch (error) {
        if (error && error.code === 'ENOENT') continue
        throw error
      }
    }
    if (removed.length > 0) {
      const ts = nowFromCtx(ctx)
      withImmediateTransaction(db, (tx) => {
        tx.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)')
          .run('aud_' + crypto.randomUUID(), ts, (ctx && ctx.actorKind) || 'actor', String((ctx && (ctx.actorId || ctx.actor)) || 'actor'), 'l0.gc', 'l0_orphan', null, 'gcOrphans', ctx.requestId || null, ctx.txId || null, JSON.stringify({ removed, freedBytes }))
      })
    }
  }
  return {
    dryRun,
    referencedCount: referenced.size,
    candidates: candidates.map((c) => c.relPath),
    candidateDetails: candidates,
    skippedRecent: skippedRecent.map((c) => c.relPath),
    removed,
    freedBytes,
    wouldFreeBytes: candidates.reduce((sum, c) => sum + c.bytes, 0),
  }
}

export const L0_OPS = Object.freeze({
  'l0.putPage': putPageOpRun,
  'l0.putBlob': putBlobOpRun,
  'l0.archiveToCold': archiveToColdOpRun,
  'l0.restoreFromCold': restoreFromColdOpRun,
  'l0.gcOrphans': gcOrphansOpRun,
  'l0.verify': verifyOpRun,
})

function isClosedError() { return l0Error(ERROR_CODES.BAD_REQUEST, 'L0 store is closed') }

/**
 * Open an L0 store view. The read-only connection is local to the caller;
 * write methods require an actor handle and are forwarded as actor ops.
 */
export function openL0Store(options = {}) {
  if (!options || typeof options !== 'object') throw l0Error(ERROR_CODES.BAD_REQUEST, 'openL0Store requires options')
  if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw l0Error(ERROR_CODES.BAD_REQUEST, 'openL0Store requires dataDir')
  const dataDir = path.resolve(options.dataDir)
  const actor = options.actor || null
  const db = openReadOnly(primaryDbPath(dataDir))
  let closed = false
  try {
    if (!readSchemaVersion(db)) throw l0Error(ERROR_CODES.SCHEMA_MISMATCH, 'L0 store requires a migrated database')
  } catch (error) {
    try { db.close() } catch { /* ignore */ }
    throw error
  }
  const ensureOpen = () => { if (closed) throw isClosedError(); if (!actor && options.readOnly === false) { /* writer handle still required */ } }
  const requireActor = (op) => { if (!actor || typeof actor.request !== 'function') throw l0Error(ERROR_CODES.READ_ONLY, 'L0 write operation ' + op + ' requires an actor handle') }

  const store = {
    dataDir,
    open: true,
    getPointer(id) {
      ensureOpen()
      if (typeof id !== 'string' || id === '') return null
      return db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects WHERE id=?').get(id) || null
    },
    listPointers(filter = {}) {
      ensureOpen()
      let sql = 'SELECT ' + L0_COLUMNS + ' FROM l0_objects'
      const where = []
      const params = []
      if (filter.kind) { where.push('kind=?'); params.push(String(filter.kind)) }
      if (filter.tier) { where.push('storage_tier=?'); params.push(String(filter.tier)) }
      if (filter.status) { where.push('status=?'); params.push(String(filter.status)) }
      if (where.length) sql += ' WHERE ' + where.join(' AND ')
      sql += ' ORDER BY created_at ASC, id ASC'
      return db.prepare(sql).all(...params)
    },
    async readVerified(id) {
      ensureOpen()
      const pointer = store.getPointer(id)
      if (!pointer) throw l0Error(L0_CODES.MISSING, 'L0 object is not registered: ' + String(id), { id: String(id), kind: 'not_registered' })
      try {
        const out = verifyPointerAt(dataDir, pointer)
        return { id: pointer.id, pointer, contentHash: out.contentHash, raw: out.raw, bytes: out.raw, text: out.text, rawBytes: out.rawBytes }
      } catch (error) {
        if (actor && typeof actor.request === 'function' && error && (error.code === L0_CODES.MISSING || error.code === L0_CODES.HASH_MISMATCH)) {
          try { await actor.request({ op: 'l0.verify', payload: { id: pointer.id }, priority: 'maintenance' }) } catch { /* original verification error wins */ }
        }
        throw error
      }
    },
    async verifyAll(opts = {}) {
      ensureOpen()
      if (actor && typeof actor.request === 'function') {
        return await actor.request({ op: 'l0.verify', payload: opts && typeof opts === 'object' ? opts : {}, priority: 'maintenance' })
      }
      // Read-only mode: never mutates status, same classification as actor verify.
      const rows = db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects ORDER BY id ASC').all()
      const okIds = []
      const mismatches = []
      const missing = []
      for (const row of rows) {
        try { verifyPointerAt(dataDir, row); okIds.push(row.id) } catch (error) {
          const code = error && error.code ? String(error.code) : 'L0_INVALID'
          if (code === L0_CODES.MISSING) missing.push({ id: row.id, code, message: error.message })
          else mismatches.push({ id: row.id, code, message: error.message, details: error.details || null })
        }
      }
      return { ok: mismatches.length === 0 && missing.length === 0, checked: rows.length, okCount: okIds.length, okIds, mismatches, missing, readOnly: true }
    },
    async putPage(text, meta = {}) {
      ensureOpen(); requireActor('l0.putPage')
      return await actor.request({ op: 'l0.putPage', payload: { text, meta: meta && typeof meta === 'object' ? meta : {} }, priority: 'interactive' })
    },
    async putBlob(bytes, meta = {}) {
      ensureOpen(); requireActor('l0.putBlob')
      const payload = { bytes: bytes instanceof Uint8Array ? bytes : bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : bytes, meta: meta && typeof meta === 'object' ? meta : {} }
      if (meta.kind !== undefined) payload.kind = meta.kind
      if (meta.mimeType !== undefined) payload.mimeType = meta.mimeType
      if (meta.mime_type !== undefined) payload.mime_type = meta.mime_type
      if (meta.sourceRef !== undefined) payload.sourceRef = meta.sourceRef
      return await actor.request({ op: 'l0.putBlob', payload, priority: 'interactive' })
    },
    async archiveToCold(id, opts = {}) {
      ensureOpen(); requireActor('l0.archiveToCold')
      return await actor.request({ op: 'l0.archiveToCold', payload: { id, ...(opts && typeof opts === 'object' ? opts : {}) }, priority: 'maintenance' })
    },
    async restoreFromCold(id, opts = {}) {
      ensureOpen(); requireActor('l0.restoreFromCold')
      return await actor.request({ op: 'l0.restoreFromCold', payload: { id, ...(opts && typeof opts === 'object' ? opts : {}) }, priority: 'maintenance' })
    },
    async gcOrphans(opts = {}) {
      ensureOpen(); requireActor('l0.gcOrphans')
      return await actor.request({ op: 'l0.gcOrphans', payload: { ...(opts && typeof opts === 'object' ? opts : {}) }, priority: 'maintenance' })
    },
    close() {
      if (closed) return
      closed = true
      store.open = false
      try { db.close() } catch { /* ignore */ }
    },
  }
  return store
}

export default { openL0Store, L0_OPS, L0_CODES, sha256Hex, normalizeRelPath, resolveDataPath, verifyPointerAt, verifyPointerSlice, putImmutableObject, putNewSegment }
