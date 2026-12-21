/**
 * M4 user-confirmed hard erase: local active-store generation rebuild.
 *
 * Scope: only an explicit, trusted user adapter may request/confirm/release pins/execute.
 * The offline operation replaces engram.sqlite3 with a freshly migrated database that
 * contains only surviving rows, then removes old WAL/SHM sidecars. It does not claim
 * media-level sanitisation, and it does not touch external copies.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { openReadOnly, openWriterConnection, loadNodeSqlite } from '../persistence/driver.js'
import { migrateDatabase, assertDatabaseSchema } from '../persistence/migrations.js'
import { primaryDbPath } from '../persistence/paths.js'
import { persistenceError, ERROR_CODES } from '../persistence/errors.js'
import { acquireWriterLock, releaseLockIfOwned } from '../persistence/actor-worker.js'
import { backupLockPath, detectActiveWriter, verifyBackup } from '../persistence/backup.js'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import { createLegacyM2ErasePlan } from './hard-erase-legacy.js'

export const HARD_ERASE_VERSION = 'm4-hard-erase-v1'
export const HARD_ERASE_CODES = Object.freeze({
  INVALID_INPUT: 'M4_ERASE_INVALID_INPUT',
  UNAUTHORIZED: 'M4_ERASE_UNAUTHORIZED',
  NOT_FOUND: 'M4_ERASE_NOT_FOUND',
  INVALID_STATE: 'M4_ERASE_INVALID_STATE',
  CONFIRMATION_REQUIRED: 'M4_ERASE_CONFIRMATION_REQUIRED',
  PIN_RELEASE_REQUIRED: 'M4_ERASE_PIN_RELEASE_REQUIRED',
  VERSION_CONFLICT: 'M4_ERASE_VERSION_CONFLICT',
  SCOPE_MISMATCH: 'M4_ERASE_SCOPE_MISMATCH',
  TAMPERED: 'M4_ERASE_TAMPERED',
  RESIDUE_DETECTED: 'M4_ERASE_RESIDUE_DETECTED',
  INTEGRITY_FAILED: 'M4_ERASE_INTEGRITY_FAILED',
  RECOVERY_REQUIRED: 'M4_ERASE_RECOVERY_REQUIRED',
  BACKUP_POLICY_INVALID: 'M4_ERASE_BACKUP_POLICY_INVALID',
})
export const HARD_ERASE_BACKUP_POLICIES = Object.freeze(['preserve-and-report', 'erase-verified-local'])
export const HARD_ERASE_LIMITS = Object.freeze({
  scope: 'local-active-store-only',
  mediaSanitisation: false,
  externalCopies: 'not-touched',
  backupDefault: 'preserve-and-report',
  note: 'Atomic generation replacement removes the old active database entry and scrubs old WAL/SHM. Unallocated disk blocks, SSD wear-levelling, filesystem snapshots and copies outside dataDir are not guaranteed erased.',
})
const ID_RE = /^[A-Za-z0-9_.:-]{6,160}$/
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const fail = (code, message, details) => persistenceError(code, message, details === undefined ? undefined : { details })
const invalid = (message, details) => fail(HARD_ERASE_CODES.INVALID_INPUT, message, details)
const nowIso = (now) => new Date(typeof now === 'function' ? now() : now).toISOString()
const clone = (v) => JSON.parse(JSON.stringify(v))
function fsyncDir(dir) { let fd; try { fd = fs.openSync(dir, 'r'); try { fs.fsyncSync(fd) } catch {} } catch {} finally { if (fd !== undefined) try { fs.closeSync(fd) } catch {} } }
export function sha256File(file) { const h = crypto.createHash('sha256'); const fd = fs.openSync(file, 'r'); try { const b = Buffer.allocUnsafe(1024 * 1024); for (;;) { const n = fs.readSync(fd, b, 0, b.length, null); if (!n) break; h.update(b.subarray(0, n)) } } finally { fs.closeSync(fd) } return h.digest('hex') }
function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex')
  const fd = fs.openSync(tmp, 'wx', 0o600)
  try { fs.writeFileSync(fd, JSON.stringify(value, null, 2) + '\n'); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  fs.renameSync(tmp, file); fsyncDir(path.dirname(file))
}
function readJsonIfExists(file, code, label) { if (!fs.existsSync(file)) return null; let v; try { v = JSON.parse(fs.readFileSync(file, 'utf8')) } catch (e) { throw fail(code, 'corrupt ' + label + ' JSON: ' + e.message) } if (!isPlain(v)) throw fail(code, 'invalid ' + label + ' JSON'); return v }
// Windows can briefly deny unlink/rename with EPERM/EBUSY/EACCES while a scanner or another process is closing a handle.
// The installer's journal is already durable before these steps, and every step is idempotent: re-zeroing a sidecar or
// retrying a not-yet-performed rename is safe. Retry only those sharing-violation codes for a bounded interval; all
// other errors (including real permission/ACL failures) still fail immediately and leave the journal for recovery.
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])
const TRANSIENT_FS_RETRY_MS = 3000
function sleepSync(ms) { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch {} }
function withTransientFsRetry(operation, fn) {
  const deadline = Date.now() + TRANSIENT_FS_RETRY_MS; let delay = 20; let attempts = 1
  for (;;) {
    try { const value = fn(); if (attempts > 1) console.error('[hard-erase-service] transient filesystem retry succeeded', JSON.stringify({ operation, attempts })); return value } catch (error) {
      const retryable = error && TRANSIENT_FS_CODES.has(error.code) && Date.now() < deadline
      if (!retryable) { if (attempts > 1 && error && typeof error === 'object') { error.hardEraseFsOperation = operation; error.hardEraseFsAttempts = attempts } throw error }
      const remaining = deadline - Date.now(); if (remaining <= 0) throw error
      sleepSync(Math.min(delay, remaining)); delay = Math.min(delay * 2, 250); attempts += 1
    }
  }
}
function renameReplacing(from, to) { return withTransientFsRetry('rename-installed-database', () => fs.renameSync(from, to)) }
function zeroThenUnlinkOnce(file) {
  if (!fs.existsSync(file)) return { existed: false, bytes: 0 }
  let st; try { st = fs.lstatSync(file) } catch (e) { if (e.code === 'ENOENT') return { existed: false, bytes: 0 }; throw e }
  if (!st.isFile()) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'refusing to scrub non-regular sidecar: ' + file)
  const size = st.size
  if (size > 0) { const fd = fs.openSync(file, 'r+'); try { const zero = Buffer.alloc(1024 * 1024); let left = size; while (left > 0) { const n = Math.min(left, zero.length); fs.writeSync(fd, zero, 0, n, null); left -= n } fs.fsyncSync(fd) } finally { fs.closeSync(fd) } }
  fs.unlinkSync(file); fsyncDir(path.dirname(file)); return { existed: true, bytes: size }
}
function zeroThenUnlink(file) { return withTransientFsRetry('scrub-sidecar:' + path.basename(file), () => zeroThenUnlinkOnce(file)) }
function listFiles(dir) { const out = []; if (!fs.existsSync(dir)) return out; const walk = (d) => { for (const ent of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, ent.name); if (ent.isDirectory()) walk(p); else if (ent.isFile()) out.push(p) } }; walk(dir); return out }
function overwriteDeleteDir(dir) {
  if (!fs.existsSync(dir)) return 0
  let bytes = 0
  for (const file of listFiles(dir)) { bytes += zeroThenUnlink(file).bytes }
  fs.rmSync(dir, { recursive: true, force: true }); fsyncDir(path.dirname(dir)); return bytes
}
const quoteIdent = (name) => '"' + String(name).replace(/"/g, '""') + '"'
function pathsFor(dataDir) {
  const root = path.resolve(dataDir); const er = path.join(root, '.erase')
  return { root, er, journal: path.join(er, 'journal.json'), requests: path.join(er, 'requests'), certs: path.join(er, 'certificates'), work: path.join(er, 'work'), db: primaryDbPath(root) }
}
function assertSafeId(id, label = 'id') { if (typeof id !== 'string' || !ID_RE.test(id)) throw invalid(label + ' is not a safe identifier'); return id }
function requireUser(args, action) {
  if (!isPlain(args)) throw invalid('input must be a plain object')
  if (args.actorKind !== 'user') throw fail(HARD_ERASE_CODES.UNAUTHORIZED, action + ' requires an explicit user actor; models, governors and services are not authorized to erase', { action, actorKind: args.actorKind ?? null })
  if (typeof args.userId !== 'string' || args.userId.trim() === '') throw fail(HARD_ERASE_CODES.UNAUTHORIZED, action + ' requires a verified userId', { action })
  return args.userId
}
function bindingOf(memory, version) {
  return { memoryId: memory.memory_id, versionId: version.version_id, versionNo: version.revision, currentVersionNo: memory.current_version_no, contentHash: version.content_hash, normalizedTextHash: version.normalized_text_hash, scope: { kind: memory.scope_kind, key: memory.scope_key }, state: memory.state, kind: memory.kind }
}
function scopeHashOf(binding) { return sha256Hex(canonicalJson({ v: 1, ...binding })) }
function readTarget(db, memoryId, expected = null) {
  const memory = db.prepare('SELECT * FROM m4_memories WHERE memory_id=?').get(memoryId)
  if (!memory) throw fail(HARD_ERASE_CODES.NOT_FOUND, 'target memory not found', { memoryId })
  const version = db.prepare('SELECT * FROM m4_memory_versions WHERE memory_id=? AND revision=?').get(memoryId, memory.current_version_no)
  if (!version) throw fail(HARD_ERASE_CODES.TAMPERED, 'target current version is missing', { memoryId })
  if (typeof version.text !== 'string' || sha256Hex(version.text) !== version.content_hash) throw fail(HARD_ERASE_CODES.TAMPERED, 'target version content hash does not match current text', { memoryId, versionId: version.version_id })
  const binding = bindingOf(memory, version)
  if (expected) {
    const actualScopeHash = scopeHashOf(binding)
    if (expected.memoryId !== binding.memoryId || expected.versionId !== binding.versionId || expected.versionNo !== binding.versionNo || expected.currentVersionNo !== binding.currentVersionNo || expected.contentHash !== binding.contentHash || expected.normalizedTextHash !== binding.normalizedTextHash || expected.scopeHash !== actualScopeHash) {
      throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'target changed after the erase request was bound', { memoryId })
    }
  }
  const activePins = db.prepare('SELECT pin_id FROM m4_pins WHERE memory_id=? AND active=1').all(memoryId).map((r) => r.pin_id)
  return { memory, version, binding, scopeHash: scopeHashOf(binding), text: version.text, title: memory.title ?? '', summary: memory.summary ?? '', activePins }
}
function requireBinding(req, args) {
  if (args.scopeHash !== undefined && args.scopeHash !== req.scopeHash) throw fail(HARD_ERASE_CODES.SCOPE_MISMATCH, 'scopeHash does not match the bound erase request', { eraseId: req.eraseId })
  if (args.versionId !== undefined && args.versionId !== req.versionId) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'versionId does not match the bound erase request', { eraseId: req.eraseId })
  if (args.versionNo !== undefined && args.versionNo !== req.versionNo) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'versionNo does not match the bound erase request', { eraseId: req.eraseId })
  if (args.contentHash !== undefined && args.contentHash !== req.contentHash) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'contentHash does not match the bound erase request', { eraseId: req.eraseId })
}
async function withOfflineLock(dataDir, fn) {
  const active = detectActiveWriter(dataDir)
  if (active.active) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'hard erase requires the single writer to be closed', { details: { active: true, ownerPid: active.owner?.pid ?? null } })
  const lockPath = backupLockPath(dataDir); fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const token = 'erase_' + crypto.randomUUID(); const owner = { pid: process.pid, threadId: 0, actor: 'hard-erase', actorId: 'hard-erase:offline', token, startedAt: new Date().toISOString() }
  await acquireWriterLock(lockPath, owner, 0)
  try { return await fn() } finally { releaseLockIfOwned(lockPath, token) }
}
function auditRowForErase(req, action, extra = {}) {
  return { auditId: extra.auditId || ('m4a_erase_' + sha256Hex('erase-audit:' + req.eraseId + ':' + action).slice(0, 32)), ts: extra.ts, actorKind: 'user', actorId: req.requestedBy, action, targetKind: 'm4_erase_tombstone', targetId: req.eraseId, versionId: null, requestId: req.eraseId, detail: extra.detail || {} }
}
function auditRowHash(row) { return sha256Hex(canonicalJson({ auditId: row.auditId, ts: row.ts, actorKind: row.actorKind, actorId: row.actorId, action: row.action, targetKind: row.targetKind, targetId: row.targetId ?? null, versionId: row.versionId ?? null, requestId: row.requestId ?? null, detail: row.detail })) }
function insertAuditRow(db, row) {
  const recordHash = auditRowHash(row); const detail = row.detail
  db.prepare('INSERT INTO m4_audit_events(audit_id,ts,actor_kind,actor_id,action,target_kind,target_id,version_id,request_id,detail_json,record_hash) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(row.auditId, row.ts, row.actorKind, row.actorId, row.action, row.targetKind, row.targetId, row.versionId, row.requestId, canonicalJson(detail), recordHash); return recordHash
}
function tableList(db) { return db.prepare('PRAGMA table_list').all() }
function tableColumns(db, name) { return db.prepare('PRAGMA table_xinfo(' + quoteIdent(name) + ')').all().filter((c) => c.hidden === 0).map((c) => c.name) }
function ftsTables(db) { return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'").all().map((r) => r.name).filter((name) => /USING\s+fts/i.test(db.prepare('SELECT sql FROM sqlite_master WHERE name=?').get(name).sql)) }

function erasePlan(sourceDb, memoryId, versionId, rawText) {
  const versionIds = new Set(sourceDb.prepare('SELECT version_id FROM m4_memory_versions WHERE memory_id=?').all(memoryId).map((r) => r.version_id)); versionIds.add(versionId)
  const reviewIds = new Set(sourceDb.prepare('SELECT review_id FROM m4_rule_reviews WHERE rule_id=?').all(memoryId).map((r) => r.review_id))
  const versionIdList = [...versionIds], reviewList = [...reviewIds]
  const containsText = (value) => { if (typeof value === 'string') return value.includes(rawText); if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).includes(Buffer.from(rawText, 'utf8')); return false }
  const rowText = (row) => Object.values(row).some(containsText)
  const anyId = (row) => Object.values(row).some((v) => typeof v === 'string' && (v === memoryId || versionIds.has(v) || reviewIds.has(v)))
  const relations = (table, r) => {
    if (table === 'm4_memories') return r.memory_id === memoryId
    if (table === 'm4_memory_versions' || table === 'm4_pins' || table === 'm4_derived_state' || table === 'm4_erase_requests' || table === 'm4_lifecycle_events') return r.memory_id === memoryId
    if (table === 'm4_rules') return r.rule_id === memoryId
    if (table === 'm4_rule_versions') return r.rule_id === memoryId || versionIds.has(r.version_id)
    if (table === 'm4_rule_reviews') return r.rule_id === memoryId || versionIds.has(r.version_id)
    if (table === 'm4_rule_findings') return reviewIds.has(r.review_id)
    if (table === 'm4_rule_confirmations') return r.rule_id === memoryId || versionIds.has(r.version_id)
    if (table === 'm4_rule_decisions') return r.rule_id === memoryId || versionIds.has(r.version_id) || reviewIds.has(r.review_id) || r.target_rule_id === memoryId
    if (table === 'm4_candidates') return r.memory_id === memoryId || r.rule_id === memoryId || versionIds.has(r.version_id) || r.normalized_text_hash === null && false
    if (table === 'm4_usage_events') return r.memory_id === memoryId || r.rule_id === memoryId || reviewIds.has(r.review_id)
    if (table === 'm4_audit_events') return r.target_id === memoryId || versionIds.has(r.version_id)
    return false
  }
  return { versionIds, reviewIds, versionIdList, reviewList, containsText, exclude(table, row) {
    if (streamTextTables.has(table)) return containsText(row) || anyId(row)
    if (table.startsWith('m4_')) return relations(table, row) || rowText(row) || anyId(row)
    return false
  } }
}
const streamTextTables = new Set(['m4_rule_versions', 'm4_candidates', 'm4_rule_findings', 'm4_rule_reviews'])

function verifyAuditRows(db) {
  const rows = db.prepare('SELECT * FROM m4_audit_events').all()
  for (const row of rows) {
    let detail; try { detail = JSON.parse(row.detail_json) } catch { throw fail(HARD_ERASE_CODES.TAMPERED, 'source M4 audit detail_json is not JSON', { auditId: row.audit_id }) }
    const expected = sha256Hex(canonicalJson({ auditId: row.audit_id, ts: row.ts, actorKind: row.actor_kind, actorId: row.actor_id, action: row.action, targetKind: row.target_kind, targetId: row.target_id ?? null, versionId: row.version_id ?? null, requestId: row.request_id ?? null, detail }))
    if (expected !== row.record_hash) throw fail(HARD_ERASE_CODES.TAMPERED, 'source M4 audit record_hash does not match its row', { auditId: row.audit_id })
  }
  return rows.length
}

function buildStaging({ sourceDb, stagingDir, req, target, now, buildId }) {
  fs.rmSync(stagingDir, { recursive: true, force: true }); fs.mkdirSync(stagingDir, { recursive: true })
  const stagingPath = path.join(stagingDir, 'engram.sqlite3')
  let stage = openWriterConnection(stagingPath)
  try {
    migrateDatabase(stage, { appliedBy: 'm4-hard-erase-rebuild', now: typeof now === 'function' ? now() : now, targetVersion: 5 })
    assertDatabaseSchema(stage, { strictKnown: true, requiredVersion: 5 })
    const plan = erasePlan(sourceDb, req.memoryId, req.versionId, target.text)
    // Legacy M2 revisions can carry copies derived from any historical version of the soft memory,
    // including the original automatic version after the user corrected it. Compute taint on the
    // read-only source before copying, then apply the plan to rows inserted into the fresh staging DB.
    const legacyPlan = createLegacyM2ErasePlan(sourceDb, req.memoryId)
    const historicalTexts = sourceDb.prepare('SELECT text FROM m4_memory_versions WHERE memory_id=?').all(req.memoryId).map((r) => r.text).filter((s) => typeof s === 'string' && s.length > 0)
    const patterns = [...new Set([target.text, ...historicalTexts, ...legacyPlan.patterns(), target.title, target.summary].filter((s) => typeof s === 'string' && s.length > 0))]
    const rowsBefore = sourceDb.prepare('PRAGMA table_list').all().filter((t) => t.type === 'table' && !t.name.startsWith('sqlite_')).map((t) => t.name)
    const targetTables = tableList(stage).filter((t) => t.type === 'table' && !t.name.startsWith('sqlite_')).map((t) => t.name)
    const excluded = {}; const copied = {}; let auditId = null
    stage.exec('PRAGMA foreign_keys = OFF'); stage.exec('BEGIN IMMEDIATE')
    try {
      for (const table of targetTables) {
        if (table === 'schema_migrations') continue
        if (!rowsBefore.includes(table)) continue
        const cols = tableColumns(stage, table); const colSql = cols.map(quoteIdent).join(','); const qSql = cols.map(() => '?').join(',')
        if (Number(stage.prepare('SELECT COUNT(*) AS n FROM ' + quoteIdent(table)).get().n) > 0) stage.exec('DELETE FROM ' + quoteIdent(table))
        const insert = stage.prepare('INSERT INTO ' + quoteIdent(table) + ' (' + colSql + ') VALUES (' + qSql + ')')
        let n = 0, skipped = 0
        for (const row of sourceDb.prepare('SELECT * FROM ' + quoteIdent(table)).iterate()) {
          if (plan.exclude(table, row)) { skipped++; continue }
          if (legacyPlan.exclude(table, row)) { skipped++; continue }
          const out = legacyPlan.transform(table, row)
          insert.run(...cols.map((c) => out[c])); n++
        }
        copied[table] = n; if (skipped) excluded[table] = skipped
      }
      for (const table of ftsTables(stage)) {
        if (!ftsTables(sourceDb).includes(table)) continue
        const cols = tableColumns(stage, table); const colSql = cols.map(quoteIdent).join(','); const qSql = cols.map(() => '?').join(',')
        const insert = stage.prepare('INSERT INTO ' + quoteIdent(table) + ' (' + colSql + ') VALUES (' + qSql + ')')
        let n = 0, skipped = 0
        const idCols = cols.filter((c) => /^(doc_id|item_id|memory_id|id|subject_id)$/.test(c))
        for (const row of sourceDb.prepare('SELECT ' + colSql + ' FROM ' + quoteIdent(table)).iterate()) {
          const related = Object.values(row).some((v) => typeof v === 'string' && (v === req.memoryId || v === req.versionId)) || idCols.some((c) => row[c] === req.memoryId || row[c] === req.versionId) || plan.containsText(row) || Object.values(row).some((v) => typeof v === 'string' && patterns.some((p) => v.includes(p)))
          if (related) { skipped++; continue }
          insert.run(...cols.map((c) => row[c])); n++
        }
        copied[table] = n; if (skipped) excluded[table] = skipped
      }
      // Keep search watermark metadata consistent with the physically rebuilt FTS tables.
      const stateExists = stage.prepare("SELECT 1 AS p FROM sqlite_master WHERE type='table' AND name='search_index_state'").get()
      if (stateExists) {
        for (const [stateName, ftsName] of [['trigram', 'search_fts_trigram'], ['unicode', 'search_fts_unicode']]) {
          if (ftsTables(stage).includes(ftsName)) stage.prepare('UPDATE search_index_state SET doc_count=(SELECT COUNT(*) FROM ' + quoteIdent(ftsName) + ') WHERE name=?').run(stateName)
        }
      }
      const ts = nowIso(now)
      auditId = 'm4a_erase_' + sha256Hex('erase-audit:' + req.eraseId).slice(0, 32)
      const detail = { certificateVersion: 1, eraseId: req.eraseId, scopeHash: req.scopeHash, targetMemoryHash: sha256Hex(req.memoryId), targetVersionHash: sha256Hex(req.versionId), erasedCounts: excluded, policy: HARD_ERASE_VERSION, backupPolicy: req.backupPolicy }
      insertAuditRow(stage, { auditId, ts, actorKind: 'user', actorId: req.requestedBy, action: 'memory.hard_erase', targetKind: 'm4_erase_tombstone', targetId: req.eraseId, versionId: null, requestId: req.eraseId, detail })
      stage.exec('COMMIT')
    } catch (e) { try { stage.exec('ROLLBACK') } catch {} throw e }
    stage.exec('PRAGMA foreign_keys = ON')
    const integrity = stage.prepare('PRAGMA integrity_check').all(); if (!(integrity.length === 1 && Object.values(integrity[0])[0] === 'ok')) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'staged database integrity_check failed', { rows: integrity.slice(0, 3) })
    const fk = stage.prepare('PRAGMA foreign_key_check').all(); if (fk.length) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'staged database has foreign key violations after erase', { violations: fk.slice(0, 10) })
    assertDatabaseSchema(stage, { strictKnown: true, requiredVersion: 5 }); verifyAuditRows(stage)
    const checkpoint = stage.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); if (Number(checkpoint.busy) !== 0) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'staged WAL checkpoint is busy')
    stage.exec('PRAGMA journal_mode = DELETE')
    stage.close(); stage = null
    zeroThenUnlink(stagingPath + '-wal'); zeroThenUnlink(stagingPath + '-shm'); zeroThenUnlink(stagingPath + '-journal')
    const raw = fs.readFileSync(stagingPath)
    for (const pattern of patterns) { if (raw.includes(Buffer.from(pattern, 'utf8'))) throw fail(HARD_ERASE_CODES.RESIDUE_DETECTED, 'staged database still contains target text; refusing to switch', { patternLength: pattern.length }) }
    return { stagingPath, counts: copied, excludedByTable: excluded, survivingRows: copied, auditId, integrity: 'ok', foreignKeys: 'ok', schemaVersion: 5, excludedRowCount: Object.values(excluded).reduce((a, b) => a + b, 0), legacyM2Derived: legacyPlan.summary(), residuePatterns: patterns }
  } finally { if (stage) try { stage.close() } catch {} }
}

function applyBackupPolicy(dataDir, patterns, backupPolicy) {
  const root = path.join(dataDir, 'backups')
  const policy = backupPolicy
  if (!fs.existsSync(root)) return { policy, scannedVerified: 0, matchedBackupIds: [], deletedBackupIds: [], residualBackupCopies: [], unrecognizedMatchingDirectories: [] }
  const buffers = patterns.map((p) => Buffer.from(p, 'utf8')); const result = { policy, scannedVerified: 0, matchedBackupIds: [], deletedBackupIds: [], residualBackupCopies: [], unrecognizedMatchingDirectories: [] }
  for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
    if (!ent.isDirectory() || !ent.name.startsWith('m1-')) continue
    const dir = path.join(root, ent.name)
    let verified = false; try { verifyBackup(dir); verified = true } catch {}
    let contains = false
    for (const file of listFiles(dir)) { const buf = fs.readFileSync(file); if (buffers.some((b) => buf.includes(b))) { contains = true; break } }
    if (!verified) { if (contains) result.unrecognizedMatchingDirectories.push(ent.name); continue }
    result.scannedVerified++
    if (!contains) continue
    result.matchedBackupIds.push(ent.name)
    if (backupPolicy === 'erase-verified-local') { overwriteDeleteDir(dir); result.deletedBackupIds.push(ent.name) } else result.residualBackupCopies.push(ent.name)
  }
  return result
}

function finalizeLocked(dataDir, journal, opts = {}) {
  const p = pathsFor(dataDir)
  if (!journal || journal.v !== 1 || journal.phase !== 'installing' || !isPlain(journal.certificate)) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'invalid erase journal; refusing automatic action')
  const cert = clone(journal.certificate)
  cert.certificateSha256 = sha256Hex(canonicalJson(cert))
  // Certificate is content-addressed by its own members; keep file clean without self-hash in the hash input.
  const cleanCert = clone(journal.certificate)
  const certText = JSON.stringify(cert, null, 2) + '\n'
  writeJsonAtomic(path.join(p.certs, journal.eraseId + '.json'), cert)
  const reqFile = path.join(p.requests, journal.eraseId + '.json'); const existing = readJsonIfExists(reqFile, HARD_ERASE_CODES.INTEGRITY_FAILED, 'erase request')
  if (existing) { existing.status = 'scrubbed'; existing.scrubbedAt = cert.executedAt; existing.certificateSha256 = cert.certificateSha256; existing.updatedAt = cert.executedAt; writeJsonAtomic(reqFile, existing) }
  zeroThenUnlink(p.db + '-wal'); zeroThenUnlink(p.db + '-shm')
  if (typeof journal.stagingAbs === 'string' && journal.stagingAbs.startsWith(path.join(p.work, journal.eraseId) + path.sep)) { fs.rmSync(path.join(p.work, journal.eraseId), { recursive: true, force: true }) }
  fs.rmSync(p.journal, { force: true }); fsyncDir(p.er)
  return { ...cert, ok: true, idempotent: opts.idempotent === true, recovered: opts.recovered === true }
}

export function recoverInterruptedEraseLocked(dataDir, { now } = {}) {
  const p = pathsFor(dataDir)
  if (!fs.existsSync(p.journal)) return null
  const journal = readJsonIfExists(p.journal, HARD_ERASE_CODES.RECOVERY_REQUIRED, 'erase journal')
  if (journal.phase === 'building') { fs.rmSync(p.journal, { force: true }); if (typeof journal.eraseId === 'string' && ID_RE.test(journal.eraseId)) fs.rmSync(path.join(p.work, journal.eraseId), { recursive: true, force: true }); fsyncDir(p.er); return { recovered: true, rolledBack: true, eraseId: journal.eraseId || null } }
  if (journal.phase !== 'installing') throw fail(HARD_ERASE_CODES.RECOVERY_REQUIRED, 'unknown erase journal phase', { phase: journal.phase ?? null })
  const mainHash = fs.existsSync(p.db) ? sha256File(p.db) : null
  if (mainHash === journal.newMainSha) return finalizeLocked(dataDir, journal, { recovered: true, idempotent: true })
  if (mainHash === journal.oldMainSha) {
    const stagingAbs = typeof journal.stagingAbs === 'string' ? journal.stagingAbs : null
    if (!stagingAbs || !stagingAbs.startsWith(path.join(p.work, journal.eraseId) + path.sep) || !fs.existsSync(stagingAbs) || sha256File(stagingAbs) !== journal.newMainSha) {
      // The old generation is still complete and switched off. Drop only our unfinished staging/journal.
      fs.rmSync(p.journal, { force: true }); fs.rmSync(path.join(p.work, journal.eraseId), { recursive: true, force: true }); fsyncDir(p.er)
      return { recovered: true, rolledBack: true, eraseId: journal.eraseId }
    }
    zeroThenUnlink(p.db + '-wal'); zeroThenUnlink(p.db + '-shm')
    renameReplacing(stagingAbs, p.db); fsyncDir(p.root)
  } else throw fail(HARD_ERASE_CODES.RECOVERY_REQUIRED, 'active database matches neither old nor rebuilt generation; operator inspection required', { eraseId: journal.eraseId, active: mainHash, expectedOld: journal.oldMainSha ?? null, expectedNew: journal.newMainSha ?? null })
  return finalizeLocked(dataDir, journal, { recovered: true, idempotent: true })
}

export function createHardEraseService(options = {}) {
  if (!isPlain(options) || typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw invalid('dataDir is required')
  const dataDir = path.resolve(options.dataDir); const p = pathsFor(dataDir)
  if (options.verifyUserConfirmation !== undefined && typeof options.verifyUserConfirmation !== 'function') throw invalid('verifyUserConfirmation must be a trusted function')
  const verify = options.verifyUserConfirmation
  const now = typeof options.now === 'function' ? options.now : Date.now
  const allowTestHooks = options.allowTestHooks === true
  const hook = (stage) => {
    if (typeof options.testHooks === 'function') options.testHooks(stage)
    if (allowTestHooks && process.env.ENGRAM_HARD_ERASE_TEST_HANG === stage) { try { process.stdout.write('ENGRAM_ERASE_HANG ' + stage + '\n') } catch {} Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000) }
  }
  async function authorize(action, args, extra = {}) {
    if (args.actorKind !== 'user') throw fail(HARD_ERASE_CODES.UNAUTHORIZED, action + ' is user-only; models and automation cannot erase', { action })
    if (typeof verify !== 'function') throw fail(HARD_ERASE_CODES.UNAUTHORIZED, action + ' requires a trusted user confirmation verifier', { action })
    const challenge = Object.freeze({ action, actorKind: 'user', userId: args.userId, eraseId: args.eraseId ?? null, ...extra })
    let verdict; try { verdict = await verify(challenge) } catch (e) { throw fail(HARD_ERASE_CODES.UNAUTHORIZED, 'user confirmation verifier failed', { action, cause: e?.message ?? String(e) }) }
    if (!(verdict === true || (isPlain(verdict) && verdict.ok === true))) throw fail(HARD_ERASE_CODES.UNAUTHORIZED, 'user confirmation was not granted', { action })
  }
  function requestPath(eraseId) { assertSafeId(eraseId, 'eraseId'); return path.join(p.requests, eraseId + '.json') }
  function readReq(eraseId) { const req = readJsonIfExists(requestPath(eraseId), HARD_ERASE_CODES.NOT_FOUND, 'erase request'); if (!req) throw fail(HARD_ERASE_CODES.NOT_FOUND, 'erase request not found', { eraseId }); if (req.v !== 1 || req.eraseId !== eraseId || !HARD_ERASE_BACKUP_POLICIES.includes(req.backupPolicy)) throw fail(HARD_ERASE_CODES.TAMPERED, 'erase request is corrupt or unsupported', { eraseId }); return req }
  function readCert(eraseId) { return readJsonIfExists(path.join(p.certs, assertSafeId(eraseId, 'eraseId') + '.json'), HARD_ERASE_CODES.INTEGRITY_FAILED, 'erase certificate') }
  async function request(args = {}) {
    const userId = requireUser(args, 'request'); const allowed = new Set(['actorKind', 'userId', 'memoryId', 'eraseId', 'expectedVersionId', 'expectedVersionNo', 'expectedContentHash', 'scopeHash', 'reason', 'backupPolicy']); for (const k of Object.keys(args)) if (!allowed.has(k)) throw invalid('unknown request field: ' + k)
    if (typeof args.memoryId !== 'string' || !args.memoryId.trim()) throw invalid('memoryId is required'); assertSafeId(args.memoryId, 'memoryId')
    const backupPolicy = args.backupPolicy ?? 'preserve-and-report'; if (!HARD_ERASE_BACKUP_POLICIES.includes(backupPolicy)) throw fail(HARD_ERASE_CODES.BACKUP_POLICY_INVALID, 'unsupported backupPolicy')
    if (args.reason !== undefined && (typeof args.reason !== 'string' || args.reason.length > 2000)) throw invalid('reason must be a short string'); if (args.expectedVersionNo !== undefined && (!Number.isInteger(args.expectedVersionNo) || args.expectedVersionNo < 1)) throw invalid('expectedVersionNo must be a positive integer')
    const eraseId = args.eraseId ?? ('m4er_' + crypto.randomUUID()); assertSafeId(eraseId, 'eraseId')
    await authorize('request', args, { memoryId: args.memoryId, eraseId, backupPolicy }); fs.mkdirSync(p.requests, { recursive: true }); fs.mkdirSync(p.work, { recursive: true }); fs.mkdirSync(p.certs, { recursive: true })
    return withOfflineLock(dataDir, async () => {
      const db = openReadOnly(p.db)
      try {
        assertDatabaseSchema(db, { strictKnown: true, requiredVersion: 5 })
        const target = readTarget(db, args.memoryId)
        if (args.expectedVersionId !== undefined && args.expectedVersionId !== target.binding.versionId) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'expectedVersionId is stale')
        if (args.expectedVersionNo !== undefined && args.expectedVersionNo !== target.binding.versionNo) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'expectedVersionNo is stale')
        if (args.expectedContentHash !== undefined && args.expectedContentHash !== target.binding.contentHash) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'expectedContentHash is stale')
        if (args.scopeHash !== undefined && args.scopeHash !== target.scopeHash) throw fail(HARD_ERASE_CODES.SCOPE_MISMATCH, 'scopeHash does not match the current target binding')
        const at = nowIso(now); const rec = { v: 1, eraseId, status: 'requested', memoryId: target.binding.memoryId, versionId: target.binding.versionId, versionNo: target.binding.versionNo, currentVersionNo: target.binding.currentVersionNo, contentHash: target.binding.contentHash, normalizedTextHash: target.binding.normalizedTextHash, scope: target.binding.scope, kind: target.binding.kind, state: target.binding.state, scopeHash: target.scopeHash, requestedBy: userId, reason: args.reason ?? null, backupPolicy, requestedAt: at, updatedAt: at, pinned: target.activePins.length > 0, pinIds: target.activePins, requiresPinRelease: target.activePins.length > 0, confirmedAt: null, certificateSha256: null }
        if (fs.existsSync(requestPath(eraseId))) { const old = readReq(eraseId); if (old.scopeHash !== rec.scopeHash || old.requestedBy !== userId || old.backupPolicy !== backupPolicy) throw fail(HARD_ERASE_CODES.VERSION_CONFLICT, 'eraseId was already requested with different facts'); return clone(old) }
        writeJsonAtomic(requestPath(eraseId), rec); return clone(rec)
      } finally { db.close() }
    })
  }
  async function preview(args = {}) {
    if (!isPlain(args)) throw invalid('input must be plain object'); const eraseId = assertSafeId(args.eraseId, 'eraseId'); const rec = readReq(eraseId); const cert = readCert(eraseId)
    if (cert) return { ...clone(rec), status: 'scrubbed', certificate: cert, writable: false }
    return withOfflineLock(dataDir, async () => { const db = openReadOnly(p.db); try { const t = readTarget(db, rec.memoryId, rec); const activePins = t.activePins; return { ...clone(rec), requiresPinRelease: activePins.length > 0, activePinIds: activePins, pinned: activePins.length > 0, bindingCurrent: true, scopeHash: t.scopeHash, counts: { m4Memories: 1, note: 'exact affected rows are previewed only as a rebuilt generation; no text is copied into the request journal' } } } finally { db.close() } })
  }
  async function releasePin(args = {}) {
    const userId = requireUser(args, 'release-pin'); const eraseId = assertSafeId(args.eraseId, 'eraseId'); const allowed = new Set(['actorKind', 'userId', 'eraseId', 'scopeHash', 'confirmation']); for (const k of Object.keys(args)) if (!allowed.has(k)) throw invalid('unknown release-pin field: ' + k)
    if (args.confirmation !== true) throw fail(HARD_ERASE_CODES.CONFIRMATION_REQUIRED, 'explicit user confirmation=true is required to release target pins')
    const rec = readReq(eraseId); if (rec.requestedBy !== userId) throw fail(HARD_ERASE_CODES.UNAUTHORIZED, 'only the requesting user may release pins for this erase'); requireBinding(rec, args)
    await authorize('release-pin', args, { memoryId: rec.memoryId, versionId: rec.versionId, scopeHash: rec.scopeHash })
    return withOfflineLock(dataDir, async () => {
      const current = readReq(eraseId); if (current.status === 'scrubbed') throw fail(HARD_ERASE_CODES.INVALID_STATE, 'erase already executed'); if (current.status === 'pin_released') return { ok: true, eraseId, status: 'pin_released', releasedPinIds: [], idempotent: true }
      let db = openReadOnly(p.db); let target
      try { target = readTarget(db, current.memoryId, current) } finally { db.close() }
      if (!target.activePins.length) { current.status = 'pin_released'; current.pinned = false; current.updatedAt = nowIso(now); writeJsonAtomic(requestPath(eraseId), current); return { ok: true, eraseId, status: 'pin_released', releasedPinIds: [], idempotent: true } }
      const at = nowIso(now); const pinIds = target.activePins.slice(); let writer = openWriterConnection(p.db)
      try {
        writer.exec('BEGIN IMMEDIATE'); try {
          for (const pinId of pinIds) writer.prepare('UPDATE m4_pins SET active=0,released_at=?,released_by=?,release_reason=?,release_via=? WHERE memory_id=? AND pin_id=? AND active=1').run(at, userId, 'explicit user-confirmed hard erase ' + eraseId, 'hard-erase', current.memoryId, pinId)
          insertAuditRow(writer, auditRowForErase(current, 'erase.pin_released', { ts: at, detail: { eraseId, pinIds, scopeHash: current.scopeHash } }))
          writer.exec('COMMIT')
        } catch (e) { try { writer.exec('ROLLBACK') } catch {} throw e }
        const integrity = writer.prepare('PRAGMA integrity_check').get(); if (!(integrity && Object.values(integrity)[0] === 'ok')) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'integrity check failed while releasing pin')
      } finally { writer.close() }
      current.status = 'pin_released'; current.pinned = false; current.pinIds = []; current.requiresPinRelease = false; current.pinReleasedAt = at; current.pinReleasedBy = userId; current.releasedPinIds = pinIds; current.updatedAt = at; writeJsonAtomic(requestPath(eraseId), current); return { ok: true, eraseId, status: 'pin_released', releasedPinIds: pinIds, idempotent: false, note: 'Only the explicit user request released these pins; rules were not auto-released.' }
    })
  }
  async function confirm(args = {}) {
    const userId = requireUser(args, 'confirm'); const eraseId = assertSafeId(args.eraseId, 'eraseId'); const allowed = new Set(['actorKind', 'userId', 'eraseId', 'scopeHash', 'versionId', 'versionNo', 'contentHash', 'confirmation']); for (const k of Object.keys(args)) if (!allowed.has(k)) throw invalid('unknown confirm field: ' + k)
    if (args.confirmation !== true) throw fail(HARD_ERASE_CODES.CONFIRMATION_REQUIRED, 'explicit user confirmation=true is required')
    const rec = readReq(eraseId); if (rec.requestedBy !== userId) throw fail(HARD_ERASE_CODES.UNAUTHORIZED, 'only the requesting user may confirm this erase'); if (args.scopeHash !== rec.scopeHash) throw fail(HARD_ERASE_CODES.SCOPE_MISMATCH, 'confirmation scopeHash must equal the bound request preview'); requireBinding(rec, args)
    await authorize('confirm', args, { memoryId: rec.memoryId, versionId: rec.versionId, contentHash: rec.contentHash, scopeHash: rec.scopeHash })
    return withOfflineLock(dataDir, async () => {
      const current = readReq(eraseId); if (readCert(eraseId) || current.status === 'scrubbed') throw fail(HARD_ERASE_CODES.INVALID_STATE, 'erase already executed'); if (current.status === 'confirmed') return { ...clone(current), ok: true, idempotent: true }
      const db = openReadOnly(p.db); let target
      try { target = readTarget(db, current.memoryId, current) } finally { db.close() }
      if (target.activePins.length) throw fail(HARD_ERASE_CODES.PIN_RELEASE_REQUIRED, 'target has active pins; the user must explicitly release them before confirmation', { eraseId, activePinCount: target.activePins.length })
      const at = nowIso(now); current.status = 'confirmed'; current.confirmedAt = at; current.confirmedBy = userId; current.scopeHash = target.scopeHash; current.bindingAtConfirm = target.binding; current.updatedAt = at; writeJsonAtomic(requestPath(eraseId), current); return { ...clone(current), ok: true, idempotent: false }
    })
  }
  async function execute(args = {}) {
    const userId = requireUser(args, 'execute'); const eraseId = assertSafeId(args.eraseId, 'eraseId'); const allowed = new Set(['actorKind', 'userId', 'eraseId', 'scopeHash', 'versionId', 'versionNo', 'contentHash', 'confirmation']); for (const k of Object.keys(args)) if (!allowed.has(k)) throw invalid('unknown execute field: ' + k)
    if (args.confirmation !== true) throw fail(HARD_ERASE_CODES.CONFIRMATION_REQUIRED, 'explicit user confirmation=true is required to execute')
    const initial = readReq(eraseId); if (initial.requestedBy !== userId) throw fail(HARD_ERASE_CODES.UNAUTHORIZED, 'only the requesting user may execute this erase'); if (args.scopeHash !== initial.scopeHash) throw fail(HARD_ERASE_CODES.SCOPE_MISMATCH, 'execute scopeHash must equal the confirmed request scopeHash'); requireBinding(initial, args)
    await authorize('execute', args, { memoryId: initial.memoryId, versionId: initial.versionId, contentHash: initial.contentHash, scopeHash: initial.scopeHash, confirmationAt: initial.confirmedAt })
    return withOfflineLock(dataDir, async () => {
      const recovered = recoverInterruptedEraseLocked(dataDir, { now: nowIso(now) })
      if (recovered && recovered.ok && recovered.eraseId === eraseId) return recovered
      const rec = readReq(eraseId); if (rec.requestedBy !== userId) throw fail(HARD_ERASE_CODES.UNAUTHORIZED, 'request owner changed')
      const previousCert = readCert(eraseId); if (previousCert) { if (rec.status !== 'scrubbed' && (!isPlain(previousCert) || !previousCert.certificateSha256)) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'unexpected certificate'); return { ...previousCert, ok: true, idempotent: true, recovered: false } }
      if (rec.status !== 'confirmed' || !rec.confirmedAt) throw fail(HARD_ERASE_CODES.CONFIRMATION_REQUIRED, 'erase must be confirmed by the user before execute', { status: rec.status })
      rec.backupPolicy = HARD_ERASE_BACKUP_POLICIES.includes(rec.backupPolicy) ? rec.backupPolicy : 'preserve-and-report'
      let src = openReadOnly(p.db); let target; let auditCountBefore
      try { target = readTarget(src, rec.memoryId, rec); if (target.activePins.length) throw fail(HARD_ERASE_CODES.PIN_RELEASE_REQUIRED, 'target still has active pins', { eraseId }); auditCountBefore = verifyAuditRows(src); if (!['live', 'superseded', 'withdrawn'].includes(rec.state)) throw fail(HARD_ERASE_CODES.INVALID_STATE, 'unsupported target memory state') } finally { src.close() }
      const eraseDir = path.join(p.work, eraseId); const stagingDir = path.join(eraseDir, 'staging'); const stagingAbs = path.join(stagingDir, 'engram.sqlite3')
      fs.mkdirSync(eraseDir, { recursive: true }); fs.mkdirSync(p.certs, { recursive: true }); fs.mkdirSync(p.requests, { recursive: true })
      const startedAt = nowIso(now); writeJsonAtomic(p.journal, { v: 1, eraseId, phase: 'building', startedAt })
      let build
      try {
        const source = openReadOnly(p.db)
        try { build = buildStaging({ sourceDb: source, stagingDir, req: rec, target, now, buildId: eraseId }) } finally { source.close() }
        hook('built-before-checkpoint')
        const patterns = build.residuePatterns || [...new Set([target.text, target.title, target.summary].filter((s) => typeof s === 'string' && s.length > 0))]
        const backupReport = applyBackupPolicy(dataDir, patterns, rec.backupPolicy)
        // Checkpoint the old generation completely before removing WAL/SHM. If interrupted before the journal becomes installing, the old DB stays authoritative.
        let old = openWriterConnection(p.db)
        try { const cp = old.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); if (Number(cp.busy) !== 0) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'old database WAL checkpoint is busy; another connection may still be active') } finally { old.close() }
        const oldMainSha = sha256File(p.db); const newMainSha = build.newMainSha || sha256File(stagingAbs); if (newMainSha !== sha256File(stagingAbs)) throw fail(HARD_ERASE_CODES.INTEGRITY_FAILED, 'staged database changed after build')
        const executedAt = nowIso(now); const certificate = { certificateVersion: 1, version: HARD_ERASE_VERSION, eraseId, status: 'scrubbed-active-store', scope: HARD_ERASE_LIMITS.scope, requestedBy: rec.requestedBy, requestedAt: rec.requestedAt, confirmedAt: rec.confirmedAt, confirmedBy: rec.confirmedBy, executedAt, memoryId: rec.memoryId, memoryIdHash: sha256Hex(rec.memoryId), versionId: rec.versionId, versionNo: rec.versionNo, contentHash: rec.contentHash, scopeHash: rec.scopeHash, oldDbSha256: oldMainSha, newDbSha256: newMainSha, rebuildId: eraseId, counts: build.counts, excludedByTable: build.excludedByTable, excludedRowCount: build.excludedRowCount, survivingRows: build.survivingRows, legacyM2Derived: build.legacyM2Derived, integrity: 'ok', foreignKeys: 'ok', schemaVersion: 5, auditId: build.auditId, auditRowsBefore: auditCountBefore, backupPolicy: rec.backupPolicy, backupReport, residualBackupCopies: backupReport.residualBackupCopies.concat(backupReport.unrecognizedMatchingDirectories.map((x) => 'unverified:' + x)), mediaLevelSanitisation: false, externalCopies: 'untouched', limitations: HARD_ERASE_LIMITS }
        const journal = { v: 1, eraseId, phase: 'installing', startedAt, preparedAt: executedAt, oldMainSha, newMainSha, stagingAbs, certificate, backupReport }
        writeJsonAtomic(p.journal, journal)
        hook('before-install')
        let installStage = 'scrub-old-wal'
        try {
          zeroThenUnlink(p.db + '-wal'); installStage = 'scrub-old-shm'
          zeroThenUnlink(p.db + '-shm'); installStage = 'install-staged-database'
          renameReplacing(stagingAbs, p.db); fsyncDir(p.root); installStage = 'after-install-hook'
          hook('after-install'); installStage = 'finalize'
          return finalizeLocked(dataDir, journal, { idempotent: false, recovered: false })
        } catch (installError) {
          // Safe diagnostics only: stage name and OS error code/syscall, never row content.
          if (installError && typeof installError === 'object') { installError.hardEraseStage = installStage; if (installError.code) installError.backendCode = String(installError.code) }
          try { console.error('[hard-erase-service] install failed', JSON.stringify({ stage: installStage, code: installError && installError.code || null, syscall: installError && installError.syscall || null })) } catch {}
          throw installError
        }
      } catch (e) {
        // If the main DB is still the old generation and no installing journal was published, clean only our unfinished work.
        const j = readJsonIfExists(p.journal, HARD_ERASE_CODES.RECOVERY_REQUIRED, 'erase journal')
        if (j && j.phase === 'building' && fs.existsSync(p.db) && sha256File(p.db)) { fs.rmSync(p.journal, { force: true }); fs.rmSync(eraseDir, { recursive: true, force: true }); fsyncDir(p.er) }
        throw e
      }
    })
  }
  async function recover() { return withOfflineLock(dataDir, async () => recoverInterruptedEraseLocked(dataDir, { now: nowIso(now) })) }
  async function status(args = {}) { if (!isPlain(args)) throw invalid('input must be plain object'); const eraseId = args.eraseId === undefined ? null : assertSafeId(args.eraseId, 'eraseId'); if (eraseId) { const rec = readJsonIfExists(requestPath(eraseId), HARD_ERASE_CODES.NOT_FOUND, 'erase request'); if (!rec) throw fail(HARD_ERASE_CODES.NOT_FOUND, 'erase request not found'); return { request: rec, certificate: readCert(eraseId), ok: true } } const list = fs.existsSync(p.requests) ? fs.readdirSync(p.requests).filter((n) => n.endsWith('.json')).map((n) => ({ ...readJsonIfExists(path.join(p.requests, n), HARD_ERASE_CODES.TAMPERED, 'erase request'), certificate: readCert(n.slice(0, -5)) })) : []; return { requests: list, ok: true } }
  return Object.freeze({ request, preview, releasePin, confirm, execute, recover, status, hardEraseCapability: Object.freeze({ supported: true, scope: HARD_ERASE_LIMITS.scope, requiresUser: true, actorKind: 'user', mediaLevelSanitisation: false, backupPolicies: HARD_ERASE_BACKUP_POLICIES }), limits: HARD_ERASE_LIMITS })
}
export default createHardEraseService
