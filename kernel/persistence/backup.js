/**
 * M1 backups: self-contained SQLite snapshot + referenced immutable L0/cold
 * files + manifest, verification, listing and offline restore.
 *
 * - Runtime snapshots go through the single writer actor op backup.create
 *   (VACUUM INTO on the actor's connection; no other writer can interleave).
 * - createLegacyBackup is the pre-migration read-only snapshot of the legacy
 *   data tree using the same manifest envelope (kind:'legacy-tree').
 * - restoreBackup is offline only: refuses a live writer lock, validates the
 *   whole backup before touching the data root, quarantines the current DB +
 *   its -wal/-shm under forensics/, installs the snapshot atomically and writes
 *   an external restore record. Snapshot-restore only: no PITR, changes after
 *   the backup point are accepted as lost.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { openReadOnly, openWriterConnection } from './driver.js'
import { assertDatabaseSchema, schemaSummary } from './migrations.js'
import { readStoreState, writeStoreStateAtomic, primaryDbPath, backupRoot } from './paths.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { readLockOwner, isProcessAlive, acquireWriterLock, releaseLockIfOwned } from './actor-worker.js'
import { normalizeRelPath, resolveDataPath, verifyPointerSlice, sha256Hex, fsyncDirBestEffort, L0_COLUMNS } from './l0-store.js'

export const BACKUP_CODES = Object.freeze({ INVALID: 'BACKUP_INVALID', RECOVERY_REQUIRED: 'RESTORE_RECOVERY_REQUIRED' })
export const RESTORE_JOURNAL_VERSION = 1
export const RESTORE_JOURNAL_FILENAME = 'restore-journal.json'
export const BACKUP_MANIFEST_VERSION = 1
export const BACKUP_MANIFEST_FILENAME = 'backup-manifest.json'
export const BACKUP_KIND_SQLITE = 'sqlite'
export const BACKUP_KIND_LEGACY = 'legacy-tree'
export const BACKUP_KEY_TABLES = Object.freeze(['schema_migrations', 'l0_objects', 'gam_nodes', 'gam_edges', 'gam_log', 'gam_node_versions', 'topics', 'aliases', 'experience_index', 'skill_index', 'audit_log', 'change_feed'])

function backupError(message, details, cause) {
  return persistenceError(BACKUP_CODES.INVALID, message, cause ? { cause, details } : { details })
}

function utcCompact(ms) {
  return new Date(ms).toISOString().replace(/[-:.]/g, '')
}

function isoOf(value) {
  if (typeof value === 'function') return isoOf(value())
  if (value === undefined || value === null) return new Date().toISOString()
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'invalid timestamp')
  return d.toISOString()
}

function fsyncFile(file) {
  const fd = fs.openSync(file, 'r+')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

function sha256File(file) {
  return sha256Hex(fs.readFileSync(file))
}

function writeJsonDurable(file, value) {
  // Atomic replace: a crash leaves either the previous complete JSON or the new
  // complete JSON, never a torn document. Used for manifests, journal and record.
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex')
  const data = Buffer.from(JSON.stringify(value, null, 2) + '\n', 'utf8')
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600)
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fs.renameSync(tmp, file)
  } catch (error) {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
    throw error
  }
  fsyncDirBestEffort(path.dirname(file))
}

/**
 * Test-only hard-crash point. When ENGRAM_TEST_CRASH_AT contains point, announce
 * readiness on stdout and block the process until an external force-kill.
 * Never triggers unless the environment variable is explicitly set by a test.
 */
function crashPoint(point, extra) {
  const wanted = process.env && process.env.ENGRAM_TEST_CRASH_AT
  if (!wanted) return
  const points = String(wanted).split(',').map((s) => s.trim()).filter(Boolean)
  if (!points.includes(point)) return
  const line = 'ENGRAM_TEST_CRASH_READY ' + JSON.stringify({ point, pid: process.pid, ...(extra || {}) }) + '\n'
  try { fs.writeSync(1, line) } catch { /* ignore */ }
  // Indefinite synchronous block; only an external SIGKILL/taskkill ends this process.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}

function copyFileDurable(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.copyFileSync(src, dest)
  fsyncFile(dest)
}

function safeRealDir(dir) {
  return path.resolve(String(dir || ''))
}

export function backupLockPath(dataDir) {
  return path.join(path.resolve(dataDir), '.locks', 'engram.sqlite3.writer.lock')
}

/** Live writer detection: live pid => held; malformed/unreadable => treated as held. */
export function detectActiveWriter(dataDir) {
  const lockPath = backupLockPath(dataDir)
  const current = readLockOwner(lockPath)
  if (!current) return { active: false, lockPath, stale: false, owner: null }
  const owner = current.owner
  if (!owner || typeof owner !== 'object' || !Number.isInteger(owner.pid) || owner.pid <= 0) return { active: true, unknown: true, lockPath, owner }
  if (isProcessAlive(owner.pid)) return { active: true, unknown: false, lockPath, owner }
  return { active: false, stale: true, lockPath, owner }
}

async function withOfflineLock(dataDir, fn) {
  const active = detectActiveWriter(dataDir)
  if (active.active) {
    throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'offline operation refused: an active writer holds ' + active.lockPath, { details: { lockPath: active.lockPath, owner: active.owner } })
  }
  const lockPath = backupLockPath(dataDir)
  const token = crypto.randomUUID()
  await acquireWriterLock(lockPath, { pid: process.pid, threadId: 0, actor: 'offline-maintenance', token, startedAt: new Date().toISOString() }, 0)
  try {
    return await fn()
  } finally {
    releaseLockIfOwned(lockPath, token)
  }
}

function tableCounts(db) {
  const counts = {}
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?")
  for (const name of BACKUP_KEY_TABLES) {
    if (!exists.get(name)) { counts[name] = null; continue }
    const row = db.prepare('SELECT COUNT(*) AS n FROM "' + name + '"').get()
    counts[name] = Number(row && row.n !== undefined ? row.n : row['COUNT(*)'])
  }
  return counts
}

function integrityRows(db) {
  const rows = db.prepare('PRAGMA integrity_check').all()
  return rows.map((r) => String(r.integrity_check !== undefined ? r.integrity_check : Object.values(r)[0]))
}

function foreignKeyRows(db) {
  return db.prepare('PRAGMA foreign_key_check').all()
}

function checkSqliteSanity(db) {
  const integrity = integrityRows(db)
  if (integrity.length !== 1 || integrity[0] !== 'ok') throw backupError('SQLite integrity_check failed: ' + integrity.slice(0, 8).join('; '), { integrity })
  const fk = foreignKeyRows(db)
  if (fk.length !== 0) throw backupError('SQLite foreign_key_check reported ' + fk.length + ' violation(s)', { violations: fk.slice(0, 8) })
  assertDatabaseSchema(db, { strictKnown: true })
  return schemaSummary(db)
}

/**
 * Core snapshot routine used by the actor op and by the offline fallback.
 * Builds under backups/.building-*, verifies, fsyncs, then atomically renames
 * the directory to its final m1-* name. Failures never leave a promoted backup.
 */
export async function createBackupSnapshot({ dataDir, db, reason = 'manual', now, runId, actorInfo = null, sourceMarker } = {}) {
  const resolvedDir = safeRealDir(dataDir)
  const reasonText = reason === undefined || reason === null ? 'manual' : String(reason)
  const nowMs = Date.now()
  const iso = isoOf(now === undefined ? nowMs : now)
  const run = runId ? String(runId).replace(/[^A-Za-z0-9]/g, '').slice(0, 8) : crypto.randomBytes(4).toString('hex')
  const compact = utcCompact(now === undefined ? nowMs : new Date(iso).getTime())
  const backupId = 'm1-' + compact + '-' + run
  const backupsDir = backupRoot(resolvedDir)
  fs.mkdirSync(backupsDir, { recursive: true })
  fsyncDirBestEffort(backupsDir)
  const finalDir = path.join(backupsDir, backupId)
  if (fs.existsSync(finalDir)) throw backupError('backup directory already exists: ' + finalDir)
  const tmpDir = path.join(backupsDir, '.building-' + backupId + '-' + crypto.randomBytes(4).toString('hex'))
  if (!db || typeof db.prepare !== 'function') throw backupError('createBackupSnapshot requires a writer database connection')
  if (db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'backup snapshot cannot start inside an open transaction')
  fs.mkdirSync(tmpDir, { recursive: true })
  let promoted = false
  try {
    const snapshotPath = path.join(tmpDir, 'engram.sqlite3')
    if (fs.existsSync(snapshotPath)) throw backupError('snapshot target unexpectedly exists: ' + snapshotPath)
    try {
      db.prepare('VACUUM INTO ?').run(snapshotPath)
    } catch (error) {
      if (error && /parameter|bind/i.test(String(error.message || ''))) db.exec("VACUUM INTO '" + snapshotPath.replace(/'/g, "''") + "'")
      else throw error
    }
    fsyncFile(snapshotPath)
    fsyncDirBestEffort(tmpDir)
    // Crash while the backup is still an unpromoted .building-* directory.
    crashPoint('backup.after-snapshot', { tmpDir, backupId })
    const snapDb = openReadOnly(snapshotPath)
    let summary
    let counts
    let rows
    try {
      summary = checkSqliteSanity(snapDb)
      counts = tableCounts(snapDb)
      rows = snapDb.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects ORDER BY id ASC').all()
    } catch (error) {
      if (error && error.code === BACKUP_CODES.INVALID) throw error
      throw backupError('fresh backup snapshot failed verification: ' + (error && error.message ? error.message : String(error)), { causeCode: error && error.code ? error.code : null }, error)
    } finally {
      try { snapDb.close() } catch { /* ignore */ }
    }
    // Self-contained L0/cold payloads: copy every referenced immutable file once.
    const files = []
    const fileHashes = new Map()
    const dbHash = sha256File(snapshotPath)
    const dbSize = fs.statSync(snapshotPath).size
    files.push({ relPath: 'engram.sqlite3', sha256: dbHash, size: dbSize })
    const copied = new Map()
    const l0 = []
    for (const row of rows) {
      let rel
      try { rel = normalizeRelPath(row.rel_path) } catch (error) {
        throw backupError('backup cannot include invalid L0 pointer path for ' + row.id + ': ' + row.rel_path, { id: row.id })
      }
      if (!copied.has(rel)) {
        const src = resolveDataPath(resolvedDir, rel)
        let whole
        try { whole = fs.readFileSync(src) } catch (error) {
          if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) throw backupError('backup cannot be self-contained: referenced L0 file is missing: ' + rel + ' (' + row.id + ')', { relPath: rel, id: row.id }, error)
          throw error
        }
        const wholeHash = sha256Hex(whole)
        // Verify the exact slice used by the first pointer before copying.
        const offset = row.offset === null || row.offset === undefined ? 0 : Number(row.offset)
        const length = row.length === null || row.length === undefined ? whole.length - offset : Number(row.length)
        const slice = row.offset === null && row.length === null ? whole : whole.subarray(offset, offset + length)
        try { verifyPointerSlice(row, slice) } catch (error) {
          throw backupError('backup cannot bless corrupt L0 object ' + row.id + ': ' + error.message, { id: row.id, relPath: rel, causeCode: error.code || null, causeDetails: error.details || null }, error)
        }
        const dest = resolveDataPath(tmpDir, rel)
        copyFileDurable(src, dest)
        const destHash = sha256File(dest)
        if (destHash !== wholeHash) throw backupError('copied L0 file hash mismatch for ' + rel, { relPath: rel })
        copied.set(rel, { relPath: rel, sha256: wholeHash, size: whole.length })
        files.push({ relPath: rel, sha256: wholeHash, size: whole.length })
      }
      l0.push({
        id: row.id, kind: row.kind, relPath: rel, sha256: row.object_hash, contentHash: row.content_hash,
        offset: row.offset === undefined ? null : row.offset, length: row.length === undefined ? null : row.length,
        encoding: row.encoding, rawBytes: Number(row.raw_bytes), storedBytes: Number(row.stored_bytes), storageTier: row.storage_tier, status: row.status,
      })
    }
    let marker = null
    if (sourceMarker && typeof sourceMarker === 'object') marker = sourceMarker
    else {
      try {
        const state = readStoreState(resolvedDir)
        marker = { backend: state.backend, generation: state.backend === 'sqlite' ? state.generation : null, schemaVersion: state.backend === 'sqlite' ? state.schemaVersion : null }
      } catch (error) { marker = { backend: 'unknown', generation: null, schemaVersion: null, error: String(error && error.message ? error.message : error) } }
    }
    const manifest = {
      v: BACKUP_MANIFEST_VERSION,
      kind: BACKUP_KIND_SQLITE,
      backupId,
      backup_at: iso,
      reason: reasonText,
      source: { db: 'engram.sqlite3', marker: 'engram-store.json', generation: marker.generation === undefined ? null : marker.generation, schemaVersion: summary.latestVersion, markerBackend: marker.backend === undefined ? null : marker.backend },
      generation: marker.generation === undefined ? null : marker.generation,
      schemaVersion: summary.latestVersion,
      db: { file: 'engram.sqlite3', sha256: dbHash, bytes: dbSize, journalMode: 'delete-independent-snapshot' },
      counts,
      l0,
      files,
      createdBy: actorInfo ? { actor: actorInfo.actor === undefined ? null : actorInfo.actor, actorId: actorInfo.actorId === undefined ? null : actorInfo.actorId, pid: actorInfo.pid === undefined ? null : actorInfo.pid } : { actor: 'offline-snapshot' },
    }
    writeJsonDurable(path.join(tmpDir, BACKUP_MANIFEST_FILENAME), manifest)
    fsyncDirBestEffort(tmpDir)
    // Promote only after the complete manifest is durable.
    if (fs.existsSync(finalDir)) throw backupError('backup directory already exists: ' + finalDir)
    fs.renameSync(tmpDir, finalDir)
    promoted = true
    fsyncDirBestEffort(backupsDir)
    return { ok: true, backupId, backupDir: finalDir, manifestPath: path.join(finalDir, BACKUP_MANIFEST_FILENAME), snapshotPath: path.join(finalDir, 'engram.sqlite3'), manifest }
  } catch (error) {
    if (!promoted) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ }
    }
    throw error
  }
}

/** Actor op body for backup.create (transaction:'none', still serialized by actor). */
export async function createBackupInWorker(ctx, payload = {}) {
  return await createBackupSnapshot({ dataDir: ctx.dataDir, db: ctx.db, reason: payload.reason === undefined ? 'manual' : payload.reason, now: payload.now, runId: payload.runId, actorInfo: { actor: ctx.actor, actorId: ctx.actorId, pid: ctx.pid } })
}

/**
 * Public backup creation. With an actor handle, snapshot runs in the worker;
 * without one it takes the writer lock itself, snapshots offline and releases.
 */
export async function createBackup(options = {}) {
  if (!options || typeof options !== 'object') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'createBackup requires options')
  if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'createBackup requires dataDir')
  const dataDir = path.resolve(options.dataDir)
  const reason = options.reason === undefined || options.reason === null ? 'manual' : String(options.reason)
  if (options.actor && typeof options.actor.request === 'function') {
    return await options.actor.request({ op: 'backup.create', payload: { reason, ...(options.now !== undefined ? { now: options.now instanceof Date ? options.now.toISOString() : options.now } : {}), ...(options.runId ? { runId: String(options.runId) } : {}) }, priority: 'maintenance' })
  }
  if (options.mode === 'legacy') return await createLegacyBackup({ ...options, reason })
  const dbPath = primaryDbPath(dataDir)
  if (!fs.existsSync(dbPath)) throw backupError('cannot create sqlite backup: database file does not exist: ' + dbPath, { dbPath })
  return await withOfflineLock(dataDir, async () => {
    const db = openWriterConnection(dbPath)
    try {
      assertDatabaseSchema(db, { strictKnown: true })
      return await createBackupSnapshot({ dataDir, db, reason, now: options.now, runId: options.runId })
    } finally {
      try { db.close() } catch { /* ignore */ }
    }
  })
}

function pathExcluded(relPath, excludeSet) {
  if (!relPath) return false
  const parts = relPath.split('/')
  const top = parts[0]
  if (top === 'backups' || top === '.locks' || top === 'forensics' || top === 'restore-log' || top === BACKUP_MANIFEST_FILENAME) return true
  if (parts.length === 1 && top.startsWith('engram.sqlite3')) return true
  for (const part of parts) {
    if (part.startsWith('.tmp-') || part.startsWith('.building-') || part.includes('.partial-') || part.includes('.restoring-') || part.startsWith('.engram.restore-')) return true
  }
  for (const ex of excludeSet) {
    if (relPath === ex || relPath.startsWith(ex.endsWith('/') ? ex : ex + '/')) return true
  }
  return false
}

function walkLegacyFiles(root, excludeSet) {
  const files = []
  const walk = (dir, relPrefix) => {
    let entries
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (error) {
      if (error && error.code === 'ENOENT') return
      throw error
    }
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    for (const entry of entries) {
      const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name
      if (pathExcluded(rel, excludeSet)) continue
      const full = path.join(dir, entry.name)
      if (entry.isSymbolicLink()) throw backupError('legacy backup refuses symbolic links: ' + rel, { relPath: rel })
      if (entry.isDirectory()) { walk(full, rel); continue }
      if (!entry.isFile()) continue
      files.push({ rel, full })
    }
  }
  walk(root, '')
  return files
}

/**
 * Pre-migration snapshot of a legacy data tree: read-only copy of every
 * regular file (excluding runtime backups/locks/sqlite artifacts/temp files),
 * verified sha256+size manifest, atomic promotion with the same naming.
 */
export async function createLegacyBackup(options = {}) {
  if (!options || typeof options !== 'object') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'createLegacyBackup requires options')
  if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'createLegacyBackup requires dataDir')
  const dataDir = path.resolve(options.dataDir)
  let stat
  try { stat = fs.statSync(dataDir) } catch (error) { throw backupError('legacy data root does not exist: ' + dataDir, { dataDir }, error) }
  if (!stat.isDirectory()) throw backupError('legacy data root is not a directory: ' + dataDir)
  const active = detectActiveWriter(dataDir)
  if (active.active) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'legacy backup refused: an active writer holds ' + active.lockPath, { details: { lockPath: active.lockPath, owner: active.owner } })
  const reason = options.reason === undefined || options.reason === null ? 'migration' : String(options.reason)
  const nowMs = Date.now()
  const iso = isoOf(options.now === undefined ? nowMs : options.now)
  const run = options.runId ? String(options.runId).replace(/[^A-Za-z0-9]/g, '').slice(0, 8) : crypto.randomBytes(4).toString('hex')
  const compact = utcCompact(options.now === undefined ? nowMs : new Date(iso).getTime())
  const backupId = 'm1-' + compact + '-' + run
  const backupsDir = backupRoot(dataDir)
  fs.mkdirSync(backupsDir, { recursive: true })
  fsyncDirBestEffort(backupsDir)
  const finalDir = path.join(backupsDir, backupId)
  if (fs.existsSync(finalDir)) throw backupError('backup directory already exists: ' + finalDir)
  const tmpDir = path.join(backupsDir, '.building-legacy-' + backupId + '-' + crypto.randomBytes(4).toString('hex'))
  fs.mkdirSync(tmpDir, { recursive: true })
  let promoted = false
  try {
    const excludeSet = Array.isArray(options.exclude) ? options.exclude.map(String) : []
    const sourceFiles = walkLegacyFiles(dataDir, excludeSet)
    const files = []
    let totalBytes = 0
    for (const item of sourceFiles) {
      const bytes = fs.readFileSync(item.full)
      const hash = sha256Hex(bytes)
      const dest = resolveDataPath(tmpDir, item.rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      const fd = fs.openSync(dest, 'wx', 0o600)
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      files.push({ relPath: item.rel, sha256: hash, size: bytes.length })
      totalBytes += bytes.length
    }
    const manifest = {
      v: BACKUP_MANIFEST_VERSION,
      kind: BACKUP_KIND_LEGACY,
      backupId,
      backup_at: iso,
      reason,
      source: { kind: 'legacy-tree', root: '.' },
      counts: { files: files.length, totalBytes },
      files,
    }
    // Our metadata uses a reserved filename; the legacy payload may itself contain
    // a shard-store manifest.json which must remain byte-identical in the backup.
    writeJsonDurable(path.join(tmpDir, BACKUP_MANIFEST_FILENAME), manifest)
    fsyncDirBestEffort(tmpDir)
    if (fs.existsSync(finalDir)) throw backupError('backup directory already exists: ' + finalDir)
    fs.renameSync(tmpDir, finalDir)
    promoted = true
    fsyncDirBestEffort(backupsDir)
    return { ok: true, backupId, backupDir: finalDir, manifestPath: path.join(finalDir, BACKUP_MANIFEST_FILENAME), manifest }
  } catch (error) {
    if (!promoted) { try { fs.rmSync(tmpDir, { recursive: true, force: true }) } catch { /* ignore */ } }
    throw error
  }
}

function parseManifest(backupDir) {
  const manifestPath = path.join(backupDir, BACKUP_MANIFEST_FILENAME)
  let raw
  try { raw = fs.readFileSync(manifestPath, 'utf8') } catch (error) { throw backupError('backup manifest is missing or unreadable: ' + manifestPath, { backupDir }, error) }
  let manifest
  try { manifest = JSON.parse(raw) } catch (error) { throw backupError('backup manifest is not valid JSON: ' + manifestPath, { backupDir }, error) }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw backupError('backup manifest must be an object', { backupDir })
  if (manifest.v !== BACKUP_MANIFEST_VERSION) throw backupError('unsupported backup manifest version: ' + String(manifest.v), { backupDir, version: manifest.v })
  if (manifest.kind !== BACKUP_KIND_SQLITE && manifest.kind !== BACKUP_KIND_LEGACY) throw backupError('unknown backup kind: ' + String(manifest.kind), { backupDir })
  if (typeof manifest.backupId !== 'string' || manifest.backupId === '') throw backupError('backup manifest lacks backupId', { backupDir })
  if (!Array.isArray(manifest.files)) throw backupError('backup manifest lacks files list', { backupDir })
  return { manifest, manifestPath }
}

function verifyListedFiles(backupDir, files) {
  const seen = new Set()
  let totalBytes = 0
  for (const entry of files) {
    if (!entry || typeof entry !== 'object') throw backupError('backup manifest has invalid file entry', { backupDir })
    let rel
    try { rel = normalizeRelPath(String(entry.relPath)) } catch (error) { throw backupError('backup manifest has unsafe file path: ' + String(entry.relPath), { backupDir }, error) }
    if (seen.has(rel)) throw backupError('backup manifest lists duplicate file: ' + rel, { backupDir, relPath: rel })
    seen.add(rel)
    const full = resolveDataPath(backupDir, rel)
    let stat
    try { stat = fs.lstatSync(full) } catch (error) { throw backupError('backup file is missing: ' + rel, { backupDir, relPath: rel }, error) }
    if (!stat.isFile()) throw backupError('backup entry is not a regular file: ' + rel, { backupDir, relPath: rel })
    if (Number(entry.size) !== stat.size) throw backupError('backup file size mismatch for ' + rel, { backupDir, relPath: rel, expected: Number(entry.size), actual: stat.size })
    const actual = sha256File(full)
    if (actual !== entry.sha256) throw backupError('backup file hash mismatch for ' + rel, { backupDir, relPath: rel, expected: entry.sha256, actual })
    totalBytes += stat.size
  }
  return { files: seen.size, totalBytes }
}

function normalizeStored(value) { return value === undefined ? null : value }

/**
 * Verify a backup directory completely: manifest shape, every listed file's
 * size/hash, SQLite integrity_check + foreign_key_check + schema version +
 * recorded counts, every l0_objects row present with matching metadata and
 * slice/content hashes, and no -wal/-shm dependency. Throws BACKUP_INVALID.
 */
export function verifyBackup(backupDir) {
  const dir = safeRealDir(backupDir)
  let stat
  try { stat = fs.statSync(dir) } catch (error) { throw backupError('backup directory does not exist: ' + dir, { backupDir: dir }, error) }
  if (!stat.isDirectory()) throw backupError('backup path is not a directory: ' + dir)
  const { manifest, manifestPath } = parseManifest(dir)
  if (manifest.kind === BACKUP_KIND_LEGACY) {
    const info = verifyListedFiles(dir, manifest.files)
    return { ok: true, kind: BACKUP_KIND_LEGACY, backupDir: dir, manifestPath, manifest, fileCount: info.files, totalBytes: info.totalBytes }
  }
  // sqlite backup
  const dbEntry = manifest.db
  if (!dbEntry || dbEntry.file !== 'engram.sqlite3' || typeof dbEntry.sha256 !== 'string') throw backupError('sqlite backup manifest lacks db metadata', { backupDir: dir })
  if (!manifest.files.some((f) => f && f.relPath === 'engram.sqlite3')) throw backupError('sqlite backup manifest files list lacks engram.sqlite3', { backupDir: dir })
  if (!Array.isArray(manifest.l0)) throw backupError('sqlite backup manifest lacks l0 list', { backupDir: dir })
  for (const side of ['engram.sqlite3-wal', 'engram.sqlite3-shm']) {
    const sidePath = path.join(dir, side)
    if (fs.existsSync(sidePath)) throw backupError('sqlite backup is not standalone: unexpected ' + side + ' present', { backupDir: dir, side })
  }
  const listed = verifyListedFiles(dir, manifest.files)
  const snapshot = path.join(dir, 'engram.sqlite3')
  const actualDbHash = sha256File(snapshot)
  if (actualDbHash !== dbEntry.sha256) throw backupError('backup database hash does not match manifest.db.sha256', { backupDir: dir, expected: dbEntry.sha256, actual: actualDbHash })
  if (Number.isFinite(dbEntry.bytes) && fs.statSync(snapshot).size !== Number(dbEntry.bytes)) throw backupError('backup database size does not match manifest.db.bytes', { backupDir: dir })
  let db = null
  try {
    db = openReadOnly(snapshot)
    const summary = checkSqliteSanity(db)
    if (Number(summary.latestVersion) !== Number(manifest.schemaVersion)) throw backupError('backup schema version mismatch: manifest=' + manifest.schemaVersion + ' database=' + summary.latestVersion, { backupDir: dir, manifestSchemaVersion: manifest.schemaVersion, databaseSchemaVersion: summary.latestVersion })
    const counts = tableCounts(db)
    if (manifest.counts && typeof manifest.counts === 'object') {
      for (const key of Object.keys(manifest.counts)) {
        if (manifest.counts[key] !== counts[key]) throw backupError('backup table count mismatch for ' + key + ': manifest=' + manifest.counts[key] + ' database=' + counts[key], { backupDir: dir, table: key, expected: manifest.counts[key], actual: counts[key] })
      }
    }
    const rows = db.prepare('SELECT ' + L0_COLUMNS + ' FROM l0_objects ORDER BY id ASC').all()
    const byId = new Map()
    for (const entry of manifest.l0) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string') throw backupError('backup manifest has invalid l0 entry', { backupDir: dir })
      if (byId.has(entry.id)) throw backupError('backup manifest lists duplicate l0 id: ' + entry.id, { backupDir: dir })
      byId.set(entry.id, entry)
    }
    if (byId.size !== rows.length) throw backupError('backup L0 manifest count does not match snapshot rows: manifest=' + byId.size + ' database=' + rows.length, { backupDir: dir })
    const fileData = new Map()
    for (const row of rows) {
      const entry = byId.get(row.id)
      if (!entry) throw backupError('snapshot L0 row missing from backup manifest: ' + row.id, { backupDir: dir, id: row.id })
      let rel
      try { rel = normalizeRelPath(String(entry.relPath)) } catch (error) { throw backupError('backup L0 entry has unsafe path for ' + row.id, { backupDir: dir, id: row.id }, error) }
      if (rel !== row.rel_path) throw backupError('backup L0 relPath mismatch for ' + row.id, { backupDir: dir, id: row.id })
      if (entry.sha256 !== row.object_hash || entry.contentHash !== row.content_hash) throw backupError('backup L0 hash metadata mismatch for ' + row.id, { backupDir: dir, id: row.id })
      if (normalizeStored(entry.offset) !== normalizeStored(row.offset) || normalizeStored(entry.length) !== normalizeStored(row.length) || entry.encoding !== row.encoding) throw backupError('backup L0 slice metadata mismatch for ' + row.id, { backupDir: dir, id: row.id })
      if (!manifest.files.some((f) => f && f.relPath === rel)) throw backupError('backup manifest files list lacks L0 payload ' + rel + ' for ' + row.id, { backupDir: dir, id: row.id, relPath: rel })
      let whole = fileData.get(rel)
      if (!whole) { whole = fs.readFileSync(resolveDataPath(dir, rel)); fileData.set(rel, whole) }
      const offset = row.offset === null || row.offset === undefined ? 0 : Number(row.offset)
      const length = row.length === null || row.length === undefined ? whole.length - offset : Number(row.length)
      if (offset < 0 || length < 0 || offset + length > whole.length) throw backupError('backup L0 slice out of range for ' + row.id, { backupDir: dir, id: row.id })
      const slice = row.offset === null && row.length === null ? whole : whole.subarray(offset, offset + length)
      try { verifyPointerSlice(row, slice) } catch (error) {
        throw backupError('backup L0 payload failed verification for ' + row.id + ': ' + error.message, { backupDir: dir, id: row.id, causeCode: error.code || null, causeDetails: error.details || null }, error)
      }
    }
    return { ok: true, kind: BACKUP_KIND_SQLITE, backupDir: dir, manifestPath, manifest, integrity: 'ok', foreignKeys: 'ok', schemaVersion: summary.latestVersion, counts, l0Verified: rows.length, fileCount: listed.files, totalBytes: listed.totalBytes, dbSha256: actualDbHash }
  } catch (error) {
    if (error && error.code === BACKUP_CODES.INVALID) throw error
    throw backupError('backup verification failed: ' + (error && error.message ? error.message : String(error)), { backupDir: dir, causeCode: error && error.code ? error.code : null }, error)
  } finally {
    if (db) { try { db.close() } catch { /* ignore */ } }
  }
}

/** List promoted backup directories (ignores .building-* temp dirs), newest first. */
export function listBackups(dataDir) {
  const root = backupRoot(path.resolve(String(dataDir || '')))
  let entries
  try { entries = fs.readdirSync(root, { withFileTypes: true }) } catch (error) {
    if (error && error.code === 'ENOENT') return []
    throw error
  }
  const out = []
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^m1-/.test(entry.name)) continue
    const dir = path.join(root, entry.name)
    try {
      const { manifestPath, manifest } = parseManifest(dir)
      out.push({ backupId: manifest.backupId || entry.name, kind: manifest.kind, backupDir: dir, manifestPath, backupAt: manifest.backup_at || null, reason: manifest.reason || null, schemaVersion: manifest.schemaVersion === undefined ? null : manifest.schemaVersion, counts: manifest.counts || null })
    } catch (error) {
      out.push({ backupId: entry.name, backupDir: dir, error: String(error && error.message ? error.message : error), code: error && error.code ? error.code : BACKUP_CODES.INVALID })
    }
  }
  out.sort((a, b) => String(b.backupAt || b.backupId).localeCompare(String(a.backupAt || a.backupId)) || String(b.backupId).localeCompare(String(a.backupId)))
  return out
}

function copyDurableChecked(src, dest) {
  copyFileDurable(src, dest)
  const srcStat = fs.statSync(src)
  const destStat = fs.statSync(dest)
  if (srcStat.size !== destStat.size) throw backupError('quarantine copy size mismatch for ' + src, { src, dest })
  const a = sha256Hex(fs.readFileSync(src))
  const b = sha256Hex(fs.readFileSync(dest))
  if (a !== b) throw backupError('quarantine copy hash mismatch for ' + src, { src, dest })
  return { bytes: destStat.size, sha256: a }
}

/**
 * Synchronous offline lock used only by interrupted-restore recovery.
 * Mirrors actor-worker.acquireWriterLock semantics: a live/unknown owner is
 * never stolen; a dead-pid lock is atomically moved and verified before removal.
 */
function acquireOfflineLockSync(dataDir, role) {
  const lockPath = backupLockPath(dataDir)
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })
  const token = crypto.randomUUID()
  const owner = { pid: process.pid, threadId: 0, actor: role, actorId: role, token, startedAt: new Date().toISOString() }
  for (let attempt = 0; attempt < 20; attempt++) {
    let fd = null
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600)
      fs.writeSync(fd, JSON.stringify(owner))
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      fd = null
      fsyncDirBestEffort(path.dirname(lockPath))
      return { lockPath, token, owner }
    } catch (error) {
      if (fd !== null) { try { fs.closeSync(fd) } catch { /* ignore */ } }
      if (!error || error.code !== 'EEXIST') throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'cannot create writer lock for offline recovery: ' + (error && error.message ? error.message : String(error)), { cause: error, details: { lockPath } })
    }
    const current = readLockOwner(lockPath)
    if (!current) continue
    const parsed = current.owner
    let stale = false
    if (parsed && typeof parsed === 'object' && Number.isInteger(parsed.pid) && parsed.pid > 0) stale = !isProcessAlive(parsed.pid)
    if (stale) {
      const tomb = lockPath + '.reclaim-' + token + '-' + crypto.randomBytes(4).toString('hex')
      try {
        fs.renameSync(lockPath, tomb)
        let movedRaw = null
        try { movedRaw = fs.readFileSync(tomb, 'utf8') } catch { movedRaw = null }
        if (movedRaw === current.raw) { try { fs.unlinkSync(tomb) } catch { /* ignore */ }; continue }
        try { fs.renameSync(tomb, lockPath) } catch { /* ignore */ }
        continue
      } catch (error) { if (error && error.code === 'ENOENT') continue }
    }
    throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'offline recovery refused: writer lock is held by another live or unreadable owner: ' + lockPath, { details: { lockPath, owner: parsed || null } })
  }
  throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'could not acquire offline recovery lock: ' + lockPath, { details: { lockPath } })
}

function withOfflineLockSync(dataDir, fn, role) {
  const lock = acquireOfflineLockSync(dataDir, role)
  try { return fn(lock) } finally { try { releaseLockIfOwned(lock.lockPath, lock.token) } catch { /* ignore */ } }
}

export function restoreJournalPath(dataDir) {
  return path.join(path.resolve(String(dataDir || '')), 'forensics', RESTORE_JOURNAL_FILENAME)
}

function recoveryRequired(message, details, cause) {
  return persistenceError(BACKUP_CODES.RECOVERY_REQUIRED, message, cause ? { cause, details } : { details })
}

function recoveryCommand(dataDir) {
  try {
    const moduleUrl = new URL('./backup.js', import.meta.url).href
    const data = JSON.stringify(dataDir)
    return 'node --input-type=module -e "import { recoverInterruptedRestore } from ' + JSON.stringify(moduleUrl) + '; const r = recoverInterruptedRestore(' + JSON.stringify(data) + '); console.log(JSON.stringify(r.result || r));"'
  } catch { return 'recoverInterruptedRestore(' + JSON.stringify(dataDir) + ')' }
}

function recoveryDiagnostics(dataDir, journal, extra) {
  const details = {
    dataDir, journalPath: restoreJournalPath(dataDir), restoreId: journal && journal.restoreId || null,
    phase: journal && journal.phase || null, backupId: journal && journal.backupId || null,
    backupDir: journal && journal.backupDir || null, backupDbSha256: journal && journal.backupDbSha256 || null,
    forensicsDir: journal ? path.join(dataDir, 'forensics', journal.forensicsName || journal.restoreId) : null,
    recordPath: journal ? path.join(dataDir, 'forensics', journal.forensicsName || journal.restoreId, 'restore-record.json') : null,
    recoveryApi: 'recoverInterruptedRestore(dataDir)', recoveryCommand: recoveryCommand(dataDir),
  }
  return { ...details, ...(extra || {}) }
}

function readRestoreJournal(dataDir) {
  const journalPath = restoreJournalPath(dataDir)
  let raw
  try { raw = fs.readFileSync(journalPath, 'utf8') } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw recoveryRequired('restore journal is unreadable: ' + journalPath, recoveryDiagnostics(dataDir, null, { reason: 'journal-unreadable' }), error)
  }
  let journal
  try { journal = JSON.parse(raw) } catch (error) {
    throw recoveryRequired('restore journal is not valid JSON (atomic replace should prevent torn journals; manual inspection required): ' + journalPath, recoveryDiagnostics(dataDir, null, { reason: 'journal-invalid-json' }), error)
  }
  const fail = (why) => recoveryRequired('restore journal is invalid: ' + why, recoveryDiagnostics(dataDir, journal && typeof journal === 'object' ? journal : null, { reason: 'journal-invalid' }))
  if (!journal || typeof journal !== 'object' || Array.isArray(journal)) throw fail('not an object')
  if (journal.v !== RESTORE_JOURNAL_VERSION || journal.kind !== 'engram-restore-journal') throw fail('unsupported version or kind')
  for (const key of ['restoreId', 'backupId', 'backupDir', 'newGeneration']) if (typeof journal[key] !== 'string' || journal[key] === '') throw fail('missing ' + key)
  if (!/^restore-[A-Za-z0-9-]+$/.test(journal.restoreId)) throw fail('bad restoreId')
  if (!/^[0-9a-f]{64}$/.test(String(journal.backupDbSha256 || ''))) throw fail('bad backupDbSha256')
  if (journal.stagingName !== '.engram.restore-' + journal.restoreId + '.tmp') throw fail('bad stagingName')
  if (journal.forensicsName !== journal.restoreId) throw fail('bad forensicsName')
  if (journal.dataDir && path.resolve(String(journal.dataDir)) !== path.resolve(dataDir)) throw fail('journal belongs to another dataDir')
  if (journal.quarantinedFiles !== undefined && !Array.isArray(journal.quarantinedFiles)) throw fail('bad quarantinedFiles')
  if (!['prepared', 'checkpointed', 'installed'].includes(journal.phase)) throw fail('unknown phase')
  if (!journal.quarantinedFiles) journal.quarantinedFiles = []
  return journal
}

function saveJournal(dataDir, journal) {
  writeJsonDurable(restoreJournalPath(dataDir), journal)
}

function cleanupJournalTemps(dataDir) {
  const dir = path.join(dataDir, 'forensics')
  let entries = []
  try { entries = fs.readdirSync(dir) } catch { return }
  for (const name of entries) {
    if (name.startsWith(RESTORE_JOURNAL_FILENAME + '.tmp-') || name.startsWith(RESTORE_JOURNAL_FILENAME + '.tmp')) {
      try { fs.unlinkSync(path.join(dir, name)) } catch { /* ignore */ }
    }
  }
}

/**
 * Copy (or confirm) the current raw root db/-wal/-shm in forensics/<restoreId>/.
 * Entries already recorded in the journal are never overwritten: they are the
 * pre-restore evidence (raw db+WAL). Only not-yet-recorded files are copied.
 */
function recordQuarantine(dataDir, journal) {
  const forensicsDir = path.join(dataDir, 'forensics', journal.forensicsName)
  fs.mkdirSync(forensicsDir, { recursive: true })
  const entries = new Map()
  for (const entry of journal.quarantinedFiles || []) {
    if (!entry || typeof entry.name !== 'string' || !/^engram\.sqlite3(?:-(?:wal|shm))?$/.test(entry.name)) throw recoveryRequired('restore journal contains an unsafe quarantine entry', recoveryDiagnostics(dataDir, journal, { reason: 'quarantine-entry-invalid' }))
    entries.set(entry.name, entry)
  }
  for (const name of ['engram.sqlite3', 'engram.sqlite3-wal', 'engram.sqlite3-shm']) {
    const known = entries.get(name)
    const dest = path.join(forensicsDir, name)
    if (known) {
      let st = null; let hash = null
      try { st = fs.statSync(dest); hash = sha256File(dest) } catch { /* missing evidence */ }
      if (!st || st.size !== Number(known.bytes) || hash !== known.sha256) throw recoveryRequired('recorded forensic evidence is missing or changed: ' + dest, recoveryDiagnostics(dataDir, journal, { reason: 'forensic-evidence-changed', evidenceName: name }))
      continue
    }
    const src = path.join(dataDir, name)
    if (!fs.existsSync(src)) continue
    const info = copyDurableChecked(src, dest)
    entries.set(name, { name, bytes: info.bytes, sha256: info.sha256 })
  }
  // Stable order: db, wal, shm.
  journal.quarantinedFiles = ['engram.sqlite3', 'engram.sqlite3-wal', 'engram.sqlite3-shm'].map((n) => entries.get(n)).filter(Boolean)
  fsyncDirBestEffort(forensicsDir)
  return { forensicsDir, quarantined: journal.quarantinedFiles }
}

function checkpointCurrentRoot(dataDir) {
  const root = primaryDbPath(dataDir)
  if (!fs.existsSync(root)) return { ok: false, skipped: 'no-root', error: 'current database file does not exist' }
  let db = null
  try {
    // Same pragmas as the actor connection; no actor is running (offline lock).
    db = openWriterConnection(root)
    const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    const busy = Number(row && row.busy !== undefined ? row.busy : -1)
    const log = Number(row && (row.log !== undefined ? row.log : (row.log_frames !== undefined ? row.log_frames : 0)))
    const checkpointed = Number(row && row.checkpointed !== undefined ? row.checkpointed : 0)
    if (busy !== 0) return { ok: false, busy, log, checkpointed, error: 'wal_checkpoint(TRUNCATE) busy=' + busy }
    return { ok: true, busy, log, checkpointed }
  } catch (error) {
    return { ok: false, error: error && error.message ? String(error.message) : String(error) }
  } finally {
    if (db) { try { db.close() } catch { /* ignore */ } }
  }
}

function restoreResult(journal, smokeCounts, actualDbHash, recovered) {
  const forensicsDir = path.join(journal.dataDir || '', 'forensics', journal.forensicsName)
  const result = {
    ok: true, dryRun: false, restoreId: journal.restoreId, backupId: journal.backupId, backupDir: journal.backupDir,
    backupAt: journal.backupAt, restoredAt: journal.restoredAt, generation: journal.newGeneration, previousGeneration: journal.previousGeneration === undefined ? null : journal.previousGeneration,
    schemaVersion: journal.schemaVersion, dbSha256: actualDbHash, counts: smokeCounts, quarantineDir: forensicsDir,
    quarantinedFiles: journal.quarantinedFiles || [], recordPath: path.join(forensicsDir, 'restore-record.json'),
    acceptedLoss: journal.acceptedLoss, backupStillIndependent: true,
  }
  if (recovered) result.recoveredFromJournal = true
  return result
}

/**
 * Roll-forward finalize for an already installed backup snapshot: smoke-check
 * the root db, (re)write the marker generation, write the external restore
 * record, then remove the journal. Every step is idempotent and safe to rerun
 * after a kill between any two writes. Caller holds the offline/writer lock.
 */

/**
 * Materialize the backup point's referenced L0/cold payload closure into
 * dataDir. Called BEFORE installing the snapshot db and again (idempotently)
 * during finalize/recovery, so an installed restored db can never reference
 * payload files that were not restored. Objects are immutable: an existing
 * destination with the expected sha is reused untouched; a divergent/partial
 * destination is preserved under forensics/<restoreId>/l0-conflicts/ before
 * a verified temp copy is atomically renamed into place. Extra files created
 * beyond the backup point are harmless orphans (GC-able), never missing refs.
 */
function materializeBackupL0PayloadsLocked(dataDir, journal, manifest) {
  journal.dataDir = dataDir
  const diag = (extra) => recoveryDiagnostics(dataDir, journal, extra || {})
  const files = Array.isArray(manifest.files) ? manifest.files : []
  const payload = files.filter((entry) => entry && entry.relPath !== 'engram.sqlite3')
  const allowed = payload.every((entry) => {
    try { const rel = normalizeRelPath(entry.relPath); return rel.startsWith('l0/') || rel.startsWith('cold/') || rel.startsWith('gam/') } catch { return false }
  })
  if (!allowed) throw recoveryRequired('backup manifest lists a payload path outside l0/, cold/ or gam/', diag({ reason: 'payload-path-unsafe' }))
  // Verify the backup-side slices too: identity mismatch between manifest.l0
  // rows and files would otherwise allow restoring unreferenced bytes.
  for (const row of manifest.l0 || []) {
    const listed = payload.find((f) => f.relPath === row.relPath)
    if (!listed) throw recoveryRequired('backup manifest L0 row has no payload file entry: ' + row.relPath, diag({ reason: 'payload-missing-from-manifest', l0Id: row.id }))
  }
  let copied = 0; let reused = 0; let conflicts = []
  for (const entry of payload) {
    const rel = normalizeRelPath(entry.relPath)
    const src = resolveDataPath(journal.backupDir, rel)
    const dest = resolveDataPath(dataDir, rel)
    const expected = String(entry.sha256 || '')
    if (!/^[0-9a-f]{64}$/.test(expected) || !Number.isInteger(entry.size) || entry.size < 0) throw recoveryRequired('backup manifest payload entry is invalid: ' + rel, diag({ reason: 'payload-entry-invalid' }))
    let existing = null
    try { existing = fs.lstatSync(dest) } catch (error) { if (!error || error.code !== 'ENOENT') throw error }
    if (existing && existing.isFile() && !existing.isSymbolicLink() && existing.size === entry.size && sha256File(dest) === expected) { reused++; continue }
    if (existing) {
      if (!existing.isFile() || existing.isSymbolicLink()) throw recoveryRequired('existing L0 payload destination is not a regular file, refusing to replace: ' + rel, diag({ reason: 'payload-destination-not-file', relPath: rel }))
      // Preserve divergent current bytes before repairing from the backup.
      const conflict = path.join(dataDir, 'forensics', journal.forensicsName, 'l0-conflicts', ...rel.split('/'))
      copyDurableChecked(dest, conflict)
      conflicts.push(rel)
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    const tmp = dest + '.restore-' + journal.restoreId + '-' + crypto.randomBytes(4).toString('hex') + '.tmp'
    try {
      copyFileDurable(src, tmp)
      const tmpStat = fs.statSync(tmp)
      const tmpHash = sha256File(tmp)
      if (tmpStat.size !== entry.size || tmpHash !== expected) throw recoveryRequired('backup payload copy does not match its manifest hash: ' + rel, diag({ reason: 'payload-copy-mismatch', relPath: rel, expected, actual: tmpHash }))
      fs.renameSync(tmp, dest)
      fsyncDirBestEffort(path.dirname(dest))
    } catch (error) {
      try { fs.unlinkSync(tmp) } catch { /* ignore */ }
      if (error && error.code === BACKUP_CODES.RECOVERY_REQUIRED) throw error
      throw recoveryRequired('failed to materialize backup L0 payload ' + rel + ': ' + (error && error.message ? error.message : String(error)), diag({ reason: 'payload-copy-failed', relPath: rel }), error)
    }
    const installed = sha256File(dest)
    if (installed !== expected) throw recoveryRequired('materialized L0 payload hash mismatch: ' + rel, diag({ reason: 'payload-installed-mismatch', relPath: rel, expected, actual: installed }))
    copied++
  }
  fsyncDirBestEffort(path.join(dataDir, 'forensics'))
  return { payloadFiles: payload.length, copied, reused, conflicts }
}

function finalizeInstalledRestoreLocked(dataDir, journal, { recovered = false, manifest = null } = {}) {
  journal.dataDir = dataDir
  const root = primaryDbPath(dataDir)
  if (!manifest) {
    // Re-entered from the journal without an in-memory manifest: re-verify the
    // backup identity before trusting its payload file list.
    let verified
    try { verified = verifyBackup(journal.backupDir) } catch (error) {
      if (error && error.code === BACKUP_CODES.RECOVERY_REQUIRED) throw error
      throw recoveryRequired('restore recovery requires the backup, but backup verification failed: ' + (error && error.message ? error.message : String(error)), recoveryDiagnostics(dataDir, journal, { reason: 'recovery-backup-invalid', recoveryBlocked: 'backup-invalid' }), error)
    }
    if (verified.kind !== BACKUP_KIND_SQLITE || verified.dbSha256 !== journal.backupDbSha256 || (verified.manifest && verified.manifest.backupId && verified.manifest.backupId !== journal.backupId)) throw recoveryRequired('restore recovery requires the backup, but its identity no longer matches the journal', recoveryDiagnostics(dataDir, journal, { reason: 'recovery-backup-identity-mismatch', recoveryBlocked: 'backup-identity-mismatch' }))
    manifest = verified.manifest
  }
  // Payload closure is durable before the db is published; idempotent here so
  // recovery after a kill can also ensure every referenced L0 object exists.
  materializeBackupL0PayloadsLocked(dataDir, journal, manifest)
  const forensicsDir = path.join(dataDir, 'forensics', journal.forensicsName)
  const recordPath = path.join(forensicsDir, 'restore-record.json')
  if (!fs.existsSync(root)) throw recoveryRequired('interrupted restore cannot finalize: root database is missing', recoveryDiagnostics(dataDir, journal, { reason: 'root-missing-during-finalize' }))
  const actualDbHash = sha256File(root)
  if (actualDbHash !== journal.backupDbSha256) throw recoveryRequired('interrupted restore cannot finalize: root database does not match the verified backup snapshot', recoveryDiagnostics(dataDir, journal, { reason: 'root-hash-mismatch-during-finalize', expected: journal.backupDbSha256, actual: actualDbHash }))
  let smokeCounts
  const smokeDb = openReadOnly(root)
  try {
    let summary
    try { summary = checkSqliteSanity(smokeDb) } catch (error) { throw recoveryRequired('restored database failed integrity/schema smoke check: ' + (error && error.message ? error.message : String(error)), recoveryDiagnostics(dataDir, journal, { reason: 'smoke-failed' }), error) }
    if (Number(summary.latestVersion) !== Number(journal.schemaVersion)) throw recoveryRequired('restored schema version mismatch: expected ' + journal.schemaVersion + ' got ' + summary.latestVersion, recoveryDiagnostics(dataDir, journal, { reason: 'schema-version-mismatch' }))
    smokeCounts = tableCounts(smokeDb)
    if (journal.counts && typeof journal.counts === 'object') {
      for (const key of Object.keys(journal.counts)) if (journal.counts[key] !== smokeCounts[key]) throw recoveryRequired('restored table count mismatch for ' + key + ': expected ' + journal.counts[key] + ' got ' + smokeCounts[key], recoveryDiagnostics(dataDir, journal, { reason: 'table-count-mismatch', table: key }))
    }
  } finally { try { smokeDb.close() } catch { /* ignore */ } }
  // Idempotent marker publication. The root is already the verified snapshot.
  writeStoreStateAtomic(dataDir, {
    v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: journal.newGeneration, schemaVersion: journal.schemaVersion,
    previousBackend: 'sqlite', activatedAt: journal.restoredAt,
    restoredFrom: { backupId: journal.backupId, backupAt: journal.backupAt, generation: journal.backupGeneration === undefined ? null : journal.backupGeneration, restoreId: journal.restoreId },
  })
  crashPoint('restore.after-marker', { restoreId: journal.restoreId })
  const record = {
    v: 1, action: 'restore', restoreId: journal.restoreId, ts: journal.restoredAt, kind: 'sqlite', backupId: journal.backupId, backupDir: journal.backupDir,
    backupAt: journal.backupAt, backupDbSha256: journal.backupDbSha256, restoredDbSha256: actualDbHash, schemaVersion: journal.schemaVersion,
    generation: journal.newGeneration, previousGeneration: journal.previousGeneration === undefined ? null : journal.previousGeneration, previousMarker: journal.previousMarker === undefined ? null : journal.previousMarker,
    quarantinedFiles: journal.quarantinedFiles || [], acceptedLoss: journal.acceptedLoss,
    note: 'External offline restore record (no audit_log row required).',
  }
  if (recovered) record.recoveredFromJournal = true
  writeJsonDurable(recordPath, record)
  fsyncDirBestEffort(forensicsDir)
  crashPoint('restore.after-record', { restoreId: journal.restoreId })
  // Everything is durable and verified: retire the intent journal last.
  const staging = path.join(dataDir, journal.stagingName)
  try { fs.unlinkSync(staging) } catch { /* absent after rename */ }
  cleanupJournalTemps(dataDir)
  try { fs.unlinkSync(restoreJournalPath(dataDir)) } catch (error) { if (!(error && error.code === 'ENOENT')) throw error }
  fsyncDirBestEffort(path.join(dataDir, 'forensics'))
  return restoreResult(journal, smokeCounts, actualDbHash, recovered)
}

/**
 * Roll-forward by reinstalling the verified backup snapshot when the root is
 * missing/unusable or the old database could not be checkpointed. The backup
 * is re-verified first; current root evidence not yet recorded is preserved.
 */
function rollForwardInstallFromBackupLocked(dataDir, journal, reason) {
  journal.dataDir = dataDir
  const diag = (extra) => recoveryDiagnostics(dataDir, journal, extra)
  let verified
  try { verified = verifyBackup(journal.backupDir) } catch (error) {
    throw recoveryRequired('interrupted restore requires recovery, but the source backup cannot be verified: ' + (error && error.message ? error.message : String(error)), diag({ reason, recoveryBlocked: 'backup-invalid', causeCode: error && error.code ? error.code : null }), error)
  }
  if (verified.kind !== BACKUP_KIND_SQLITE) throw recoveryRequired('interrupted restore requires recovery, but journal backupDir is not a sqlite backup', diag({ reason, recoveryBlocked: 'backup-kind' }))
  if (verified.dbSha256 !== journal.backupDbSha256 || (verified.manifest && verified.manifest.backupId && verified.manifest.backupId !== journal.backupId)) throw recoveryRequired('interrupted restore requires recovery, but backup identity no longer matches the journal', diag({ reason, recoveryBlocked: 'backup-identity-mismatch', verifiedDbSha256: verified.dbSha256 }))
  if (Number(verified.schemaVersion) !== Number(journal.schemaVersion)) throw recoveryRequired('interrupted restore requires recovery, but backup schema differs from the journal', diag({ reason, recoveryBlocked: 'backup-schema-mismatch' }))
  const root = primaryDbPath(dataDir)
  if (fs.existsSync(root)) {
    // Preserve raw current root (if not already captured) before replacing it.
    try { recordQuarantine(dataDir, journal); saveJournal(dataDir, journal) } catch (error) {
      if (error && error.code === BACKUP_CODES.RECOVERY_REQUIRED) throw error
      throw recoveryRequired('interrupted restore could not preserve current root evidence before roll-forward: ' + (error && error.message ? error.message : String(error)), diag({ reason, recoveryBlocked: 'quarantine-failed' }), error)
    }
  }
  const staging = path.join(dataDir, journal.stagingName)
  try { fs.unlinkSync(staging) } catch (error) { if (!(error && error.code === 'ENOENT')) throw error }
  copyFileDurable(path.join(journal.backupDir, 'engram.sqlite3'), staging)
  const stagedHash = sha256File(staging)
  if (stagedHash !== journal.backupDbSha256) { try { fs.unlinkSync(staging) } catch { /* ignore */ } throw recoveryRequired('roll-forward staged copy hash mismatch', diag({ reason, recoveryBlocked: 'staged-hash-mismatch', stagedHash })) }
  fsyncDirBestEffort(dataDir)
  for (const side of ['engram.sqlite3-wal', 'engram.sqlite3-shm']) { try { fs.unlinkSync(path.join(dataDir, side)) } catch (error) { if (!(error && error.code === 'ENOENT')) throw error } }
  fsyncDirBestEffort(dataDir)
  fs.renameSync(staging, root)
  fsyncDirBestEffort(dataDir)
  journal.phase = 'installed'
  journal.installedAt = new Date().toISOString()
  journal.recoveredRollForward = reason
  saveJournal(dataDir, journal)
  return finalizeInstalledRestoreLocked(dataDir, journal, { recovered: true, manifest: verified.manifest })
}

function cleanupInterruptedRestoreScratch(dataDir, journal) {
  const staging = path.join(dataDir, journal.stagingName)
  try { fs.unlinkSync(staging) } catch { /* absent */ }
  cleanupJournalTemps(dataDir)
}

function rollbackPreparedRestoreLocked(dataDir, journal, reason) {
  cleanupInterruptedRestoreScratch(dataDir, journal)
  try { fs.unlinkSync(restoreJournalPath(dataDir)) } catch (error) { if (!(error && error.code === 'ENOENT')) throw error }
  fsyncDirBestEffort(path.join(dataDir, 'forensics'))
  return { recovered: true, action: 'rolled-back-old', reason, restoreId: journal.restoreId, backupId: journal.backupId, backupDir: journal.backupDir, generation: journal.previousGeneration === undefined ? null : journal.previousGeneration, previousGeneration: journal.previousGeneration === undefined ? null : journal.previousGeneration, journalRemoved: true }
}

/**
 * Inspect the journal and converge without relying on the phase alone:
 * - root hash == backup snapshot hash => backup was installed; roll forward
 *   (smoke, marker, record, remove journal).
 * - root missing (or marker already publishes new generation unexpectedly) =>
 *   reinstall from a re-verified backup (or throw typed diagnosable error).
 * - phase prepared => root was not replaced; old db is still the live db
 *   (SQLite WAL recovery applies); rollback by cleaning journal/staging.
 * - phase checkpointed with successful old checkpoint and root hash matching
 *   old main before/after checkpoint => validate old integrity; rollback.
 * - old root corrupt/uncheckpointable => roll forward from verified backup.
 * - ambiguous hash/marker mismatch, or backup also invalid => throw
 *   RESTORE_RECOVERY_REQUIRED with journal/forensics/backup locations and
 *   an exact programmatic + CLI recovery command; journal is kept intact.
 */
function recoverWithJournalLocked(dataDir) {
  const journal = readRestoreJournal(dataDir)
  if (!journal) return { recovered: false, action: 'none' }
  journal.dataDir = dataDir
  const root = primaryDbPath(dataDir)
  const hasRoot = fs.existsSync(root)
  const rootHash = hasRoot ? sha256File(root) : null
  const backupSha = journal.backupDbSha256
  if (hasRoot && rootHash === backupSha) {
    const result = finalizeInstalledRestoreLocked(dataDir, journal, { recovered: true })
    return { recovered: true, action: 'rolled-forward', reason: 'backup-snapshot-installed', restoreId: journal.restoreId, backupId: journal.backupId, backupDir: journal.backupDir, result }
  }
  let marker = null
  try { marker = readStoreState(dataDir) } catch { marker = null }
  const markerIsNew = !!(marker && marker.generation === journal.newGeneration)
  if (!hasRoot) {
    const result = rollForwardInstallFromBackupLocked(dataDir, journal, 'root-missing')
    return { recovered: true, action: 'rolled-forward', reason: 'root-missing-reinstalled-from-backup', restoreId: journal.restoreId, backupId: journal.backupId, backupDir: journal.backupDir, result }
  }
  if (markerIsNew) {
    throw recoveryRequired('interrupted restore is inconsistent: marker publishes the restored generation but root database is not the verified backup snapshot', recoveryDiagnostics(dataDir, journal, { reason: 'marker-new-root-unexpected', rootSha256: rootHash }))
  }
  const checkpointOk = !!(journal.oldCheckpoint && journal.oldCheckpoint.ok === true)
  const oldMatches = journal.phase === 'prepared' || (journal.phase === 'checkpointed' && checkpointOk && (rootHash === journal.oldMainSha256AfterCheckpoint || rootHash === journal.oldMainSha256Before))
  if (!oldMatches) {
    // Old root was not safely checkpointable or is ambiguous. Prefer converging
    // to the complete backup point from the verified backup (never half old).
    const result = rollForwardInstallFromBackupLocked(dataDir, journal, 'old-root-not-roll-back-safe')
    return { recovered: true, action: 'rolled-forward', reason: 'old-root-not-roll-back-safe', restoreId: journal.restoreId, backupId: journal.backupId, backupDir: journal.backupDir, result }
  }
  let oldUsable = false
  let oldError = null
  try {
    const db = openReadOnly(root)
    try { checkSqliteSanity(db); oldUsable = true } finally { try { db.close() } catch { /* ignore */ } }
  } catch (error) { oldError = error && error.message ? String(error.message) : String(error) }
  if (!oldUsable) {
    const result = rollForwardInstallFromBackupLocked(dataDir, journal, 'old-root-integrity-failed')
    return { recovered: true, action: 'rolled-forward', reason: 'old-root-integrity-failed', oldError, restoreId: journal.restoreId, backupId: journal.backupId, backupDir: journal.backupDir, result }
  }
  return rollbackPreparedRestoreLocked(dataDir, journal, journal.phase === 'prepared' ? 'prepared-before-install' : 'checkpointed-before-install')
}

/**
 * Automatic convergence for an interrupted offline restore. SYNCHRONOUS.
 * Fast path: when no forensics/restore-journal.json exists this performs one
 * fs.existsSync and returns {recovered:false, action:'none'} with no lock,
 * no file creation and no SQLite connection.
 *
 * - lockAlreadyHeld:true is for actor-worker, which already owns the writer
 *   lock via acquireWriterLock and calls this after locking but BEFORE opening
 *   engram.sqlite3. Recovery will not take/release a second lock.
 * - default (false) takes the same on-disk writer lock synchronously (reusing
 *   the exact lock path and JSON owner format), refusing live/unreadable
 *   owners with STORE_WRITER_LOCKED. Used by openReadIndex / direct callers.
 * The returned object either has action 'rolled-back-old' (complete old db) or
 * 'rolled-forward' with `result` (same shape as restoreBackup success), or
 * throws typed RESTORE_RECOVERY_REQUIRED with exact locations/command while
 * keeping journal + forensic evidence intact.
 */
export function recoverInterruptedRestore(dataDir, options = {}) {
  if (typeof dataDir !== 'string' || dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'recoverInterruptedRestore requires dataDir')
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'recoverInterruptedRestore options must be an object')
  const resolved = path.resolve(dataDir)
  // Hot-path contract: no journal => no side effects whatsoever.
  if (!fs.existsSync(restoreJournalPath(resolved))) return { recovered: false, action: 'none' }
  if (options.lockAlreadyHeld === true) return recoverWithJournalLocked(resolved)
  return withOfflineLockSync(resolved, () => recoverWithJournalLocked(resolved), 'offline-recovery')
}

/**
 * Offline restore from a sqlite backup with a persistent restore intent journal.
 * Dry-run verifies and reports without touching disk. Real restore refuses live
 * writers, re-verifies everything, and writes a journal before any destructive
 * step. The old db+WAL+SHM are copied raw to forensics/, then the old root is
 * checkpointed (TRUNCATE) so removing its WAL can never lose committed frames.
 * The verified snapshot is renamed over the root, then marker + external record
 * are published idempotently and the journal is retired last. A hard kill at
 * any point leaves a complete old or new root and a journal that
 * recoverInterruptedRestore (or a retry of this function) converges.
 * Snapshot-restore only: no PITR; changes after the backup point are lost.
 */
export async function restoreBackup(options = {}) {
  if (!options || typeof options !== 'object') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'restoreBackup requires options')
  if (typeof options.backupDir !== 'string' || options.backupDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'restoreBackup requires backupDir')
  if (typeof options.dataDir !== 'string' || options.dataDir.trim() === '') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'restoreBackup requires dataDir')
  const backupDirAbs = path.resolve(options.backupDir)
  const dataDir = path.resolve(options.dataDir)
  if (backupDirAbs === dataDir) throw backupError('backupDir and dataDir must differ')
  const dryRun = options.dryRun === true
  const verified = verifyBackup(backupDirAbs)
  if (verified.kind !== BACKUP_KIND_SQLITE) throw backupError('only sqlite backups can be restored; legacy-tree backups are pre-migration snapshots', { backupDir: backupDirAbs, kind: verified.kind })
  const manifest = verified.manifest
  const nowMs = Date.now()
  const nowIsoValue = isoOf(options.now === undefined ? nowMs : options.now)
  const run = options.runId ? String(options.runId).replace(/[^A-Za-z0-9]/g, '').slice(0, 8) : crypto.randomBytes(4).toString('hex')
  const restoreId = 'restore-' + utcCompact(nowMs) + '-' + run
  const dbNames = ['engram.sqlite3', 'engram.sqlite3-wal', 'engram.sqlite3-shm']
  let previousGeneration = null
  let previousMarker = null
  try { previousMarker = readStoreState(dataDir); previousGeneration = previousMarker && previousMarker.generation ? previousMarker.generation : null } catch { previousMarker = null; previousGeneration = null }
  const newGeneration = 'restored-' + manifest.backupId + '-' + run
  const plan = {
    backupId: manifest.backupId,
    backupDir: backupDirAbs,
    backupAt: manifest.backup_at,
    dataDir,
    restoreId,
    newGeneration,
    previousGeneration,
    existingDataFiles: dbNames.filter((name) => fs.existsSync(path.join(dataDir, name))),
    wouldQuarantineTo: path.join(dataDir, 'forensics', restoreId),
    wouldRestoreDbSha256: manifest.db.sha256,
    schemaVersion: manifest.schemaVersion,
    counts: manifest.counts,
    acceptedLoss: 'Snapshot restore only (M1, no PITR): changes committed after ' + manifest.backup_at + ' are not recovered.',
  }
  if (dryRun) {
    const active = detectActiveWriter(dataDir)
    if (active.active) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'offline restore refused: an active writer holds ' + active.lockPath, { details: { lockPath: active.lockPath, owner: active.owner } })
    return { ok: true, dryRun: true, ...plan, wouldRefuseActiveWriter: true, verified: { integrity: verified.integrity, foreignKeys: verified.foreignKeys, l0Verified: verified.l0Verified, dbSha256: verified.dbSha256 } }
  }
  // Idempotent retry: finish any journaled restore before starting a new one.
  const pre = recoverInterruptedRestore(dataDir)
  if (pre && pre.recovered && pre.action === 'rolled-forward' && pre.result && path.resolve(pre.result.backupDir || '') === backupDirAbs) return pre.result
  return await withOfflineLock(dataDir, async () => {
    // Re-check under our lock in case a journal appeared between precheck and lock.
    const leftover = recoverInterruptedRestore(dataDir, { lockAlreadyHeld: true })
    if (leftover && leftover.recovered && leftover.action === 'rolled-forward' && leftover.result && path.resolve(leftover.result.backupDir || '') === backupDirAbs) return leftover.result
    // Re-verify inside the lock so the snapshot cannot change between check and use.
    const again = verifyBackup(backupDirAbs)
    if (again.kind !== BACKUP_KIND_SQLITE || again.dbSha256 !== manifest.db.sha256) throw backupError('backup changed during restore', { backupDir: backupDirAbs })
    fs.mkdirSync(dataDir, { recursive: true })
    const staging = path.join(dataDir, '.engram.restore-' + restoreId + '.tmp')
    const forensicsDir = path.join(dataDir, 'forensics', restoreId)
    const root = primaryDbPath(dataDir)
    const oldMainSha256Before = fs.existsSync(root) ? sha256File(root) : null
    const journal = {
      v: RESTORE_JOURNAL_VERSION, kind: 'engram-restore-journal', restoreId, phase: 'prepared', dataDir,
      backupId: manifest.backupId, backupDir: backupDirAbs, backupAt: manifest.backup_at, backupDbSha256: manifest.db.sha256,
      backupGeneration: manifest.generation === undefined ? null : manifest.generation, schemaVersion: manifest.schemaVersion, counts: manifest.counts || {},
      newGeneration, previousGeneration, previousMarker, restoredAt: nowIsoValue, acceptedLoss: plan.acceptedLoss,
      stagingName: path.basename(staging), forensicsName: restoreId, quarantinedFiles: [], oldMainSha256Before,
    }
    // Durable intent first: no destructive step happens before this is on disk.
    saveJournal(dataDir, journal)
    crashPoint('restore.after-journal', { restoreId })
    try {
      // 1) Stage a durable verified copy next to the target. Root untouched.
      copyFileDurable(path.join(backupDirAbs, 'engram.sqlite3'), staging)
      fsyncDirBestEffort(dataDir)
      const stagedHash = sha256File(staging)
      if (stagedHash !== manifest.db.sha256) throw backupError('staged restore copy hash mismatch', { expected: manifest.db.sha256, actual: stagedHash })
      crashPoint('restore.after-staging', { restoreId })
      // 2) Read-only raw quarantine of current db + raw WAL + SHM before any
      //    change to the root. Copying first preserves uncheckpointed frames.
      fs.mkdirSync(forensicsDir, { recursive: true })
      fsyncDirBestEffort(path.dirname(forensicsDir))
      recordQuarantine(dataDir, journal)
      saveJournal(dataDir, journal)
      crashPoint('restore.after-quarantine', { restoreId })
      // 2b) Materialize the backup point's L0/cold payload closure BEFORE the
      //     db is installed. Old db is still the live one; new immutable bytes
      //     are harmless additions if we die here and roll back.
      materializeBackupL0PayloadsLocked(dataDir, journal, again.manifest)
      crashPoint('restore.after-payload', { restoreId })
      // 3) Offline checkpoint of the OLD root (TRUNCATE): after this the old
      //    main db alone is complete, so deleting old WAL below cannot lose
      //    committed frames if we die before the atomic install.
      const cp = checkpointCurrentRoot(dataDir)
      journal.oldCheckpoint = cp
      journal.oldMainSha256AfterCheckpoint = fs.existsSync(root) ? sha256File(root) : null
      journal.phase = 'checkpointed'
      saveJournal(dataDir, journal)
      crashPoint('restore.after-checkpoint', { restoreId })
      // 4) Old -wal/-shm must never sit beside the restored db file.
      for (const side of ['engram.sqlite3-wal', 'engram.sqlite3-shm']) {
        const p = path.join(dataDir, side)
        try { fs.unlinkSync(p) } catch (error) { if (!(error && error.code === 'ENOENT')) throw error }
      }
      fsyncDirBestEffort(dataDir)
      crashPoint('restore.before-install', { restoreId })
      // 5) Atomic install of the verified snapshot over the old db path.
      fs.renameSync(staging, root)
      fsyncDirBestEffort(dataDir)
      crashPoint('restore.after-install', { restoreId })
      journal.phase = 'installed'
      journal.installedAt = new Date().toISOString()
      saveJournal(dataDir, journal)
      // 6) Idempotent publication: smoke + marker + record, journal removed last.
      return finalizeInstalledRestoreLocked(dataDir, journal, { recovered: false, manifest: again.manifest })
    } catch (error) {
      // Non-kill failure: converge automatically if possible, then surface the
      // original error; if convergence itself is blocked, surface that typed error.
      let outcome = null
      let convergeError = null
      try {
        if (fs.existsSync(restoreJournalPath(dataDir))) outcome = recoverWithJournalLocked(dataDir)
      } catch (e) { convergeError = e }
      if (outcome && outcome.recovered && outcome.action === 'rolled-forward' && outcome.result) return outcome.result
      if (convergeError) throw recoveryRequired('restore failed and automatic convergence also failed: ' + (convergeError.message || String(convergeError)), recoveryDiagnostics(dataDir, Object.assign({}, journal), { reason: 'restore-failed-and-recovery-blocked', originalError: error && error.message ? String(error.message) : String(error) }), convergeError)
      throw error
    }
  })
}

export default { createBackup, createLegacyBackup, verifyBackup, restoreBackup, listBackups, createBackupInWorker, recoverInterruptedRestore }
