/**
 * M1 offline rollback export and installation (SQLite -> legacy text).
 *
 * exportM1Rollback is a strict read-only export: it requires the backend marker
 * to be sqlite and no writer lock, verifies the whole GAM chain, refuses any
 * change to non-GAM business/index rows compared with the migration baseline
 * recorded in the import audit row, and writes a new self-contained rollback
 * bundle (manifest + gam/graph/{nodes,pointers}.jsonl). The raw gam_log record
 * JSON (seq/prev/hash and every field) is emitted verbatim in seq order.
 *
 * applyM1Rollback is offline: it verifies the bundle with the pure legacy
 * adapter, proves the SQLite state still equals the exported snapshot (so no
 * write after export can be lost), snapshots the old tree with the shared
 * backup module, atomically installs the exported logs, writes the legacy
 * marker, and quarantines the SQLite file under forensics/.
 *
 * The two legacy log files cannot be renamed as one filesystem operation.
 * Therefore apply is a small write-ahead transaction under forensics/:
 * journal.json + immutable old/new snapshot bytes are fsynced before the
 * first target rename. The marker switch is the commit point. recoverM1Rollback
 * (also run automatically by apply/export) restores the byte-exact old logs
 * when the marker is still sqlite, or completes the new tree, quarantine and
 * record when the marker is legacy. Every step is idempotent and survives a
 * crash during recovery itself; the journal is retired only by an atomic
 * directory rename after the final state has been verified.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { canonicalJson } from '../event/event-log.js'
import { openReadOnly } from './driver.js'
import { assertDatabaseSchema } from './migrations.js'
import { createGamReadRepository } from './gam-repository.js'
import { primaryDbPath, readStoreState, writeStoreStateAtomic } from './paths.js'
import { createLegacyBackup, verifyBackup, detectActiveWriter, backupLockPath } from './backup.js'
import { acquireWriterLock, releaseLockIfOwned } from './actor-worker.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { migrationError, sha256Bytes, readLegacyGraph, readLegacyTextLog, M1_CORRUPT_PAGE_POLICIES, M1_QUARANTINED_PAGE_STATUS } from './legacy-text-adapter.js'
import { immutableTableDigests, isRollbackMutableTable } from './migrate-m1.js'

export const M1_ROLLBACK_EXPORT_VERSION = 1
export const M1_ROLLBACK_KIND = 'm1-rollback-export'
export const M1_ROLLBACK_MANIFEST = 'rollback-manifest.json'
const EMPTY_SHA256 = sha256Bytes(Buffer.alloc(0))
const STREAMS = Object.freeze([['nodes', 'gam/graph/nodes.jsonl'], ['pointers', 'gam/graph/pointers.jsonl']])
const STREAM_NAMES = Object.freeze(['nodes', 'pointers'])
const TX_DIR_PREFIX = '.m1-rollback-txn-'
const DONE_DIR_PREFIX = '.m1-rollback-done-'
const TX_KIND = 'm1-rollback-transaction'

function fail(code, message, details) { throw migrationError(code, message, details) }
function iso(value) { const d = value === undefined || value === null ? new Date() : value instanceof Date ? value : new Date(value); if (Number.isNaN(d.getTime())) fail('M1_ROLLBACK_INVALID_REQUEST', 'invalid timestamp'); return d.toISOString() }
function compact(isoText) { return isoText.replace(/[-:.]/g, '') }
function cleanRunId(value) { return value === undefined || value === null || value === '' ? crypto.randomBytes(4).toString('hex') : String(value).replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || crypto.randomBytes(4).toString('hex') }
function assertOutside(dataDir, outDir) {
  const rel = path.relative(dataDir, outDir)
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) fail('M1_ROLLBACK_INVALID_REQUEST', 'rollback bundle must be written outside the data directory', { dataDir, outDir })
}
function fsyncDirBestEffort(dir) { try { const fd = fs.openSync(dir, 'r'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* optional */ } }
/** Explicit test-only hard pause for real process-kill recovery tests. */
function rollbackCrashPoint(point, extra) {
  const wanted = process.env && process.env.ENGRAM_TEST_ROLLBACK_CRASH_AT
  if (!wanted) return
  const points = String(wanted).split(',').map((item) => item.trim()).filter(Boolean)
  if (!points.includes(point)) return
  try { fs.writeSync(1, 'ENGRAM_ROLLBACK_CRASH_READY ' + JSON.stringify({ point, pid: process.pid, ...(extra || {}) }) + '\n') } catch { /* ignore */ }
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
}
function writeDurable(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const fd = fs.openSync(file, 'wx', 0o600)
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
function readJsonFile(file) {
  let bytes
  try { bytes = fs.readFileSync(file) } catch (error) { fail('M1_ROLLBACK_EXPORT_INVALID', 'cannot read rollback manifest: ' + file, { cause: String(error && error.message || error) }) }
  try { const value = JSON.parse(bytes.toString('utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object'); return { value, bytes } } catch (error) { fail('M1_ROLLBACK_EXPORT_INVALID', 'rollback manifest is not a JSON object: ' + file, { cause: String(error && error.message || error) }) }
}
function assertNoWriterLock(dataDir) {
  const lockPath = backupLockPath(dataDir)
  if (fs.existsSync(lockPath)) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'offline rollback requires a quiesced store: writer lock exists', { details: { lockPath } })
}

/**
 * Inspect SQLite without any write. Returns the raw export streams plus a
 * semantic snapshot used to prove that an export is still current at install.
 */
function inspectSqliteSource(dataDir) {
  const marker = readStoreState(dataDir)
  if (marker.backend !== 'sqlite') fail('M1_ROLLBACK_NOT_SQLITE', 'rollback export requires the sqlite backend marker', { backend: marker.backend })
  const dbPath = primaryDbPath(dataDir)
  let db = null
  try { db = openReadOnly(dbPath) } catch (error) { fail('M1_ROLLBACK_SOURCE_INVALID', 'cannot open SQLite read-only: ' + String(error && error.message || error)) }
  try {
    assertDatabaseSchema(db)
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => String(row.integrity_check ?? Object.values(row)[0]))
    if (integrity.length !== 1 || integrity[0] !== 'ok') fail('M1_ROLLBACK_SOURCE_INVALID', 'SQLite integrity_check failed', { integrity })
    const fk = db.prepare('PRAGMA foreign_key_check').all()
    if (fk.length !== 0) fail('M1_ROLLBACK_SOURCE_INVALID', 'SQLite foreign_key_check failed', { violations: fk.slice(0, 8) })
    const repo = createGamReadRepository(db)
    const verified = repo.verify()
    if (!verified.ok) fail('M1_ROLLBACK_SOURCE_INVALID', 'GAM verification failed; refusing to export', { errors: verified.errors })
    const audits = db.prepare('SELECT id, action, target_kind, actor_kind, actor_id, detail_json FROM audit_log ORDER BY ts, id').all()
    const migrations = audits.filter((row) => row.action === 'migrate.import')
    if (audits.length === 0 || migrations.length !== 1) fail('M1_ROLLBACK_BASELINE_MISSING', 'expected exactly one migrate.import audit row')
    let detail
    try { detail = JSON.parse(migrations[0].detail_json) } catch { fail('M1_ROLLBACK_BASELINE_MISSING', 'migration audit detail is not valid JSON') }
    const baseline = detail && detail.baselineDigests
    if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline) || Object.keys(baseline).length === 0) fail('M1_ROLLBACK_BASELINE_MISSING', 'migration audit row has no immutable baseline digests (created by an older importer?)')
    const current = immutableTableDigests(db)
    const changed = []
    for (const name of new Set([...Object.keys(baseline), ...Object.keys(current)])) { if (baseline[name] !== current[name]) changed.push(name) }
    if (changed.length) fail('M1_ROLLBACK_NON_GAM_CHANGES', 'non-GAM tables differ from the verified migration baseline; refusing an export that would lose them', { tables: changed.sort() })
    const jobKinds = db.prepare('SELECT DISTINCT kind FROM jobs ORDER BY kind').all().map((row) => String(row.kind))
    if (jobKinds.some((kind) => kind !== 'search.index')) fail('M1_ROLLBACK_NON_GAM_CHANGES', 'non-search jobs exist; legacy rollback cannot preserve them', { jobKinds })
    const foreignPins = db.prepare("SELECT DISTINCT target_kind FROM protections WHERE target_kind <> 'gam_node' ORDER BY target_kind").all()
    if (foreignPins.length) fail('M1_ROLLBACK_NON_GAM_CHANGES', 'protections for non-GAM targets exist; legacy rollback cannot preserve them', { targetKinds: foreignPins.map((row) => row.target_kind) })
    // Text-free historical evidence written by the new importer. Older imports
    // have no quarantine inventory and retain their original strict behavior.
    const legacyQuarantine = normalizeLegacyQuarantine(detail.corruptPages, 'M1_ROLLBACK_BASELINE_MISSING')
    const feed = db.prepare('SELECT seq, entity_kind, op FROM change_feed ORDER BY seq ASC').all()
    for (let i = 0; i < feed.length; i++) {
      if (Number(feed[i].seq) !== i + 1) fail('M1_ROLLBACK_SOURCE_INVALID', 'change_feed sequence is not contiguous')
      if (!['gam_node', 'gam_edge'].includes(feed[i].entity_kind)) fail('M1_ROLLBACK_NON_GAM_CHANGES', 'change_feed contains a non-GAM entity; legacy rollback cannot preserve it', { seq: feed[i].seq, entityKind: feed[i].entity_kind })
    }
    const clock = db.prepare('SELECT name, value, updated_at FROM store_clock ORDER BY name').all()
    if (feed.length === 0) { if (clock.length !== 0) fail('M1_ROLLBACK_SOURCE_INVALID', 'store_clock is non-empty without change_feed rows') }
    else if (clock.length !== 1 || clock[0].name !== 'change_feed_seq' || Number(clock[0].value) !== feed.length) fail('M1_ROLLBACK_SOURCE_INVALID', 'change_feed_seq clock disagrees with change_feed', { clock, feedCount: feed.length })
    const newAudits = audits.filter((row) => row.action !== 'migrate.import')
    for (const row of newAudits) if (!['gam.putNode', 'gam.linkPointer'].includes(row.action) || !['gam_node', 'gam_edge'].includes(row.target_kind)) fail('M1_ROLLBACK_NON_GAM_CHANGES', 'audit_log contains a write outside GAM; legacy rollback cannot preserve it', { id: row.id, action: row.action, targetKind: row.target_kind })
    const rawRows = db.prepare('SELECT stream, seq, ts, op, entity_id, entity_version, record_json, prev_hash, record_hash, imported_from FROM gam_log ORDER BY stream ASC, seq ASC').all()
    const streams = {}
    const raw = { nodes: [], pointers: [] }
    for (const [name, rel] of STREAMS) {
      const rows = rawRows.filter((row) => row.stream === name)
      const chunks = []
      let exported = 0
      for (const row of rows) {
        if (typeof row.record_json !== 'string' || /[\r\n]/.test(row.record_json)) fail('M1_ROLLBACK_SOURCE_INVALID', 'gam_log record_json is not a single JSON line: ' + name + '#' + row.seq)
        let record
        try { record = JSON.parse(row.record_json) } catch { fail('M1_ROLLBACK_SOURCE_INVALID', 'gam_log record_json is invalid JSON: ' + name + '#' + row.seq) }
        if (row.imported_from === null) exported++
        raw[name].push(record)
        chunks.push(row.record_json, '\n')
      }
      const bytes = Buffer.from(chunks.join(''), 'utf8')
      const last = rows[rows.length - 1] || null
      streams[name] = { path: rel, count: rows.length, exportedNew: exported, bytes: bytes.length, sha256: sha256Bytes(bytes), tail: { seq: last ? Number(last.seq) : 0, hash: last ? String(last.record_hash) : '0'.repeat(64) } }
      streams[name].bytesBuffer = bytes
    }
    const snapshot = {
      baselineDigests: baseline,
      streams: Object.fromEntries(STREAMS.map(([name]) => [name, { count: streams[name].count, bytes: streams[name].bytes, sha256: streams[name].sha256, tail: streams[name].tail }])),
      changeFeed: { count: feed.length, maxSeq: feed.length ? Number(feed[feed.length - 1].seq) : 0 },
      audit: { count: audits.length, gam: newAudits.length },
      storeClock: canonicalJson(clock),
    }
    const newRaw = streams.nodes.exportedNew + streams.pointers.exportedNew
    if (newAudits.length !== newRaw || feed.length !== newRaw) fail('M1_ROLLBACK_SOURCE_INVALID', 'GAM raw new-record count disagrees with audit/change-feed counts', { newRaw, newAudits: newAudits.length, feed: feed.length })
    return { marker, streams, raw, snapshot, verified, newRaw, legacyQuarantine }
  } catch (error) {
    if (error && /^M1_ROLLBACK_/.test(String(error.code || ''))) throw error
    fail('M1_ROLLBACK_SOURCE_INVALID', 'cannot inspect SQLite source: ' + String(error && error.message || error), { cause: error && error.code ? error.code : null })
  } finally { if (db) { try { db.close() } catch { /* ignore */ } } }
}

function legacyBaseOf(dataDir) {
  const graph = readLegacyGraph(dataDir)
  const out = {}
  for (const [name, log] of [['nodes', graph.nodesLog], ['pointers', graph.pointersLog]]) out[name] = { exists: log.exists, count: log.recordCount, bytes: log.bytes.length, sha256: log.sha256, tail: log.tail }
  return { base: out, nodesLog: graph.nodesLog, pointersLog: graph.pointersLog }
}

/** Validate and normalize the audit/export inventory of corrupt legacy pages. */
function normalizeLegacyQuarantine(value, code) {
  if (value === undefined || value === null) return null
  const invalid = (why) => fail(code, 'legacy quarantine inventory is invalid: ' + why)
  if (typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.items)) invalid('shape')
  if (!M1_CORRUPT_PAGE_POLICIES.includes(value.policy)) invalid('policy')
  if (!Number.isInteger(value.scannedFiles) || value.scannedFiles < value.items.length || !Number.isInteger(value.validPages) || value.validPages < 0) invalid('file counts')
  if (value.quarantined !== value.items.length || value.importedAsValid !== 0 || value.repaired !== false || value.sourceModified !== false) invalid('disposition counts')
  if (value.quarantined > 0 && value.status !== M1_QUARANTINED_PAGE_STATUS) invalid('status')
  if (value.quarantined === 0 && value.status !== 'none') invalid('status')
  const seenPaths = new Set(), seenHashes = new Set(), seenFiles = new Set(), items = []
  const HEX = /^[0-9a-f]{64}$/
  for (const item of value.items) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) invalid('item')
    if (typeof item.relPath !== 'string' || !/^gam\/pages\/[0-9a-f]{2}\/[0-9a-f]{64}\.json$/.test(item.relPath)) invalid('relPath')
    if (typeof item.expectedHash !== 'string' || !HEX.test(item.expectedHash) || typeof item.actualHash !== 'string' || !HEX.test(item.actualHash)) invalid('content hashes')
    if (item.relPath.split('/').pop() !== item.expectedHash + '.json') invalid('path/hash identity')
    if (item.expectedHash === item.actualHash || item.reason !== 'content-hash-mismatch') invalid('reason')
    if (typeof item.fileSha256 !== 'string' || !HEX.test(item.fileSha256) || !Number.isInteger(item.fileBytes) || item.fileBytes < 1) invalid('file size/hash')
    if (!(item.envelopeBytes === null || (Number.isInteger(item.envelopeBytes) && item.envelopeBytes >= 0))) invalid('envelope bytes')
    if (!Number.isInteger(item.rawTextBytes) || item.rawTextBytes < 0) invalid('raw text bytes')
    if (item.status !== M1_QUARANTINED_PAGE_STATUS || item.importedAsValid !== false) invalid('item disposition')
    if (seenPaths.has(item.relPath) || seenHashes.has(item.expectedHash) || seenFiles.has(item.fileSha256)) invalid('duplicate item')
    seenPaths.add(item.relPath); seenHashes.add(item.expectedHash); seenFiles.add(item.fileSha256)
    items.push({ ...item })
  }
  if (value.scannedFiles !== value.validPages + value.quarantined) invalid('scanned/valid/quarantined arithmetic')
  return { ...value, items }
}

/** Prove recorded unreadable originals still have their original bytes/hash. Never writes or repairs them. */
function assertQuarantinedPagesPreserved(dataDir, quarantine, code = 'M1_ROLLBACK_LEGACY_DIVERGED') {
  if (!quarantine) return { count: 0, status: 'none', recovered: true }
  for (const item of quarantine.items) {
    let bytes
    try { bytes = fs.readFileSync(path.join(dataDir, ...item.relPath.split('/'))) }
    catch { fail(code, 'quarantined legacy page is missing; refusing to continue without its original bytes: ' + item.relPath) }
    if (bytes.length !== item.fileBytes || sha256Bytes(bytes) !== item.fileSha256) fail(code, 'quarantined legacy page bytes changed; refusing to overwrite or claim preservation: ' + item.relPath)
  }
  return { count: quarantine.items.length, status: quarantine.items.length ? M1_QUARANTINED_PAGE_STATUS : 'none', bytesIntact: true }
}
function assertLegacyPrefix(dataDir, source) {
  const legacy = legacyBaseOf(dataDir)
  for (const [name, log] of [['nodes', legacy.nodesLog], ['pointers', legacy.pointersLog]]) {
    const exported = source.raw[name]
    if (log.recordCount > exported.length) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy ' + name + ' log has more records than the migrated SQLite source')
    for (let i = 0; i < log.recordCount; i++) if (canonicalJson(log.records[i]) !== canonicalJson(exported[i])) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy ' + name + ' log differs from the SQLite prefix at seq ' + (i + 1))
  }
  return legacy.base
}

function verifyBundle(exportDir) {
  const root = path.resolve(exportDir)
  const manifestPath = path.join(root, M1_ROLLBACK_MANIFEST)
  const { value: manifest } = readJsonFile(manifestPath)
  if (manifest.v !== M1_ROLLBACK_EXPORT_VERSION || manifest.kind !== M1_ROLLBACK_KIND) fail('M1_ROLLBACK_EXPORT_INVALID', 'unsupported rollback export manifest version/kind')
  if (!manifest.streams || !manifest.sourceSnapshot || !manifest.legacyBase) fail('M1_ROLLBACK_EXPORT_INVALID', 'rollback manifest lacks streams/sourceSnapshot/legacyBase')
  const graph = readLegacyGraph(root)
  const logs = { nodes: graph.nodesLog, pointers: graph.pointersLog }
  for (const [name, rel] of STREAMS) {
    const spec = manifest.streams[name], log = logs[name]
    if (!spec || spec.path !== rel || !Number.isInteger(spec.count)) fail('M1_ROLLBACK_EXPORT_INVALID', 'rollback manifest stream entry is invalid: ' + name)
    const bytes = fs.readFileSync(path.join(root, ...rel.split('/')))
    if (bytes.length !== spec.bytes || sha256Bytes(bytes) !== spec.sha256) fail('M1_ROLLBACK_EXPORT_INVALID', 'rollback stream bytes/hash differ from manifest: ' + name)
    if (log.recordCount !== spec.count || canonicalJson(log.tail) !== canonicalJson(spec.tail)) fail('M1_ROLLBACK_EXPORT_INVALID', 'rollback stream count/tail differs from manifest: ' + name)
  }
  const quarantine = manifest.migration && manifest.migration.legacyQuarantine !== undefined
    ? normalizeLegacyQuarantine(manifest.migration.legacyQuarantine, 'M1_ROLLBACK_EXPORT_INVALID') : null
  return { root, manifest, manifestPath, graph, logs, quarantine }
}

/**
 * Export a verified, self-contained rollback bundle without modifying the data
 * directory or the SQLite file. outDir must not exist and must lie outside it.
 */
export async function exportM1Rollback(options = {}) {
  if (!options || typeof options !== 'object' || typeof options.dataDir !== 'string' || !options.dataDir.trim() || typeof options.outDir !== 'string' || !options.outDir.trim()) fail('M1_ROLLBACK_INVALID_REQUEST', 'exportM1Rollback requires dataDir and outDir')
  const dataDir = path.resolve(options.dataDir), outDir = path.resolve(options.outDir)
  assertOutside(dataDir, outDir)
  // A previous apply may have been killed between the two legacy-log renames.
  // Finish that transaction (offline, idempotent) before reading SQLite.
  if (hasPendingRollbackTransactions(dataDir)) await recoverM1Rollback({ dataDir, now: options.now })
  assertNoWriterLock(dataDir)
  const createdAt = iso(options.now)
  const runId = cleanRunId(options.runId)
  const exportId = 'm1-rollback-' + compact(createdAt) + '-' + runId
  if (fs.existsSync(outDir)) fail('M1_ROLLBACK_EXPORT_EXISTS', 'refusing to overwrite an existing rollback export directory: ' + outDir)
  const source = inspectSqliteSource(dataDir)
  const legacyBase = assertLegacyPrefix(dataDir, source)
  const quarantinePreserved = assertQuarantinedPagesPreserved(dataDir, source.legacyQuarantine)
  // Another writer may have started during the read; final promotion rechecks.
  assertNoWriterLock(dataDir)
  fs.mkdirSync(path.dirname(outDir), { recursive: true })
  const tmp = outDir + '.building-' + crypto.randomBytes(4).toString('hex')
  fs.mkdirSync(tmp, { recursive: false })
  let promoted = false
  try {
    const manifestStreams = {}
    for (const [name, rel] of STREAMS) {
      const spec = source.streams[name]
      const target = path.join(tmp, ...rel.split('/'))
      writeDurable(target, spec.bytesBuffer)
      manifestStreams[name] = { path: rel, count: spec.count, exportedNew: spec.exportedNew, bytes: spec.bytes, sha256: spec.sha256, tail: spec.tail }
    }
    const manifest = {
      v: M1_ROLLBACK_EXPORT_VERSION, kind: M1_ROLLBACK_KIND, exportId, createdAt, source: { dataDir, generation: source.marker.generation || null, schemaVersion: source.marker.schemaVersion },
    }
    // Migration identity is read from the verified audit detail, not inferred.
    const auditDb = openReadOnly(primaryDbPath(dataDir))
    let auditDetail
    try { const row = auditDb.prepare("SELECT detail_json FROM audit_log WHERE action='migrate.import'").get(); auditDetail = JSON.parse(row.detail_json) } finally { auditDb.close() }
    manifest.migration = { runId: auditDetail.runId || null, generation: auditDetail.generation || null, backupId: auditDetail.backupId || null, actor: 'migration:m1-import', legacyQuarantine: source.legacyQuarantine }
    manifest.streams = manifestStreams
    manifest.sourceSnapshot = source.snapshot
    manifest.legacyBase = legacyBase
    manifest.droppedOnRollback = { changeFeedRows: source.snapshot.changeFeed.count, gamAuditRows: source.snapshot.audit.gam, note: 'Legacy text has no change feed/audit log. Those operational rows remain preserved in the quarantined SQLite database.' }
    writeDurable(path.join(tmp, M1_ROLLBACK_MANIFEST), Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8'))
    fsyncDirBestEffort(path.dirname(path.join(tmp, ...STREAMS[0][1].split('/')))); fsyncDirBestEffort(path.join(tmp, 'gam', 'graph')); fsyncDirBestEffort(path.join(tmp, 'gam')); fsyncDirBestEffort(tmp)
    const checked = verifyBundle(tmp)
    if (canonicalJson(checked.manifest.sourceSnapshot) !== canonicalJson(source.snapshot)) fail('M1_ROLLBACK_EXPORT_INVALID', 'exported rollback bundle failed its own snapshot verification')
    if (fs.existsSync(outDir)) fail('M1_ROLLBACK_EXPORT_EXISTS', 'rollback export directory appeared during export: ' + outDir)
    fs.renameSync(tmp, outDir); promoted = true; fsyncDirBestEffort(path.dirname(outDir))
    return { ok: true, status: 'exported', exportId, outDir, manifestPath: path.join(outDir, M1_ROLLBACK_MANIFEST), manifest, counts: { nodes: manifestStreams.nodes.count, pointers: manifestStreams.pointers.count, exportedNewNodes: manifestStreams.nodes.exportedNew, exportedNewPointers: manifestStreams.pointers.exportedNew }, droppedOnRollback: manifest.droppedOnRollback, legacyQuarantine: source.legacyQuarantine, quarantinedOriginalsPreserved: quarantinePreserved }
  } finally { if (!promoted) { try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* ignore */ } } }
}

async function withOfflineLock(dataDir, fn) {
  const lockPath = backupLockPath(dataDir)
  const before = detectActiveWriter(dataDir)
  if (before.active) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'offline rollback refused: active writer holds ' + lockPath, { details: { owner: before.owner } })
  const token = crypto.randomUUID(), owner = { pid: process.pid, threadId: 0, actor: 'm1-rollback', token, startedAt: new Date().toISOString() }
  await acquireWriterLock(lockPath, owner, 0)
  try { return await fn() } finally { releaseLockIfOwned(lockPath, token) }
}

function hasPendingRollbackTransactions(dataDir) {
  try { return fs.readdirSync(path.join(dataDir, 'forensics'), { withFileTypes: true }).some((entry) => entry.isDirectory() && entry.name.startsWith(TX_DIR_PREFIX)) }
  catch (error) { if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return false; throw error }
}

function targetRel(name) { return STREAMS.find(([stream]) => stream === name)[1] }
function targetPath(dataDir, name) { return path.join(dataDir, ...targetRel(name).split('/')) }

function legacySpecs(base) {
  const out = {}
  for (const name of STREAM_NAMES) {
    const spec = base && base[name]
    if (!spec || typeof spec.exists !== 'boolean' || !Number.isInteger(spec.bytes) || spec.bytes < 0 || typeof spec.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(spec.sha256)) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy base metadata is invalid for ' + name)
    out[name] = { exists: spec.exists, bytes: spec.bytes, sha256: spec.sha256 }
  }
  return out
}

function logsMatch(dataDir, specs) {
  for (const name of STREAM_NAMES) {
    const spec = specs[name], file = targetPath(dataDir, name)
    let exists = true, bytes
    try { bytes = fs.readFileSync(file) } catch (error) { if (error && error.code === 'ENOENT') exists = false; else return false }
    if (exists !== spec.exists) return false
    if (exists && (bytes.length !== spec.bytes || sha256Bytes(bytes) !== spec.sha256)) return false
  }
  return true
}

function atomicInstallBytes(dataDir, rollbackId, name, bytes, expected) {
  if (!expected || expected.exists !== true) throw new Error('rollback target spec requires an existing file: ' + name)
  const target = targetPath(dataDir, name)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const work = path.join(path.dirname(target), '.tmp-m1-rollback-' + rollbackId + '-' + name + '-' + crypto.randomBytes(4).toString('hex'))
  try {
    writeDurable(work, bytes)
    const written = fs.readFileSync(work)
    if (written.length !== expected.bytes || sha256Bytes(written) !== expected.sha256) throw new Error('staged rollback bytes failed verification: ' + name)
    fs.renameSync(work, target)
    fsyncDirBestEffort(path.dirname(target))
  } finally { try { if (fs.existsSync(work)) fs.unlinkSync(work) } catch { /* ignore */ } }
}

function removeLegacyTarget(dataDir, name) {
  const target = targetPath(dataDir, name)
  try { fs.unlinkSync(target) } catch (error) { if (!error || error.code !== 'ENOENT') throw error }
  fsyncDirBestEffort(path.dirname(target))
}

function applySnapshotSetLocked(dataDir, txDir, journal, group, snapshots, firstPoint, lastPoint) {
  const specs = group === 'old' ? journal.old : journal.target
  for (let i = 0; i < STREAM_NAMES.length; i++) {
    const name = STREAM_NAMES[i], spec = specs[name]
    if (spec.exists) {
      if (!snapshots[name]) throw new Error('missing verified rollback snapshot for ' + group + '/' + name)
      atomicInstallBytes(dataDir, journal.rollbackId, name, snapshots[name], spec)
    } else removeLegacyTarget(dataDir, name)
    if (i === 0 && firstPoint) rollbackCrashPoint(firstPoint, { rollbackId: journal.rollbackId, stream: name })
  }
  if (lastPoint) rollbackCrashPoint(lastPoint, { rollbackId: journal.rollbackId })
}

function cleanupRollbackTemps(dataDir, rollbackId) {
  const dir = path.dirname(targetPath(dataDir, 'nodes'))
  let entries = []
  try { entries = fs.readdirSync(dir) } catch (error) { if (error && error.code === 'ENOENT') return; throw error }
  const prefix = '.tmp-m1-rollback-' + rollbackId + '-'
  for (const name of entries) if (name.startsWith(prefix)) { try { fs.unlinkSync(path.join(dir, name)) } catch { /* best effort; excluded from backups */ } }
}

function prepareRollbackTransaction({ dataDir, bundle, backup, rollbackId, now }) {
  const oldBase = bundle.manifest.legacyBase || {}
  const forensicRoot = path.join(dataDir, 'forensics')
  const txDir = path.join(forensicRoot, TX_DIR_PREFIX + rollbackId)
  fs.mkdirSync(forensicRoot, { recursive: true })
  fs.mkdirSync(txDir, { recursive: false })
  const oldSpecs = {}, targetSpecs = {}, oldSnapshots = {}, newSnapshots = {}
  for (const name of STREAM_NAMES) {
    const expectedOld = oldBase[name]
    if (!expectedOld || typeof expectedOld.exists !== 'boolean' || typeof expectedOld.sha256 !== 'string') fail('M1_ROLLBACK_LEGACY_DIVERGED', 'bundle lacks legacy base for ' + name)
    const current = targetPath(dataDir, name)
    let exists = true, oldBytes = null
    try { oldBytes = fs.readFileSync(current) } catch (error) { if (error && error.code === 'ENOENT') exists = false; else throw error }
    if (exists !== expectedOld.exists) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy graph presence differs from the exported base: ' + name)
    if (exists) {
      if (oldBytes.length !== expectedOld.bytes || sha256Bytes(oldBytes) !== expectedOld.sha256) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy graph bytes differ from the exported base: ' + name, { stream: name, got: { bytes: oldBytes.length, sha256: sha256Bytes(oldBytes) }, expected: { bytes: expectedOld.bytes, sha256: expectedOld.sha256 } })
      writeDurable(path.join(txDir, 'old', name + '.jsonl'), oldBytes)
      oldSnapshots[name] = oldBytes
    }
    oldSpecs[name] = exists ? { exists: true, bytes: oldBytes.length, sha256: sha256Bytes(oldBytes) } : { exists: false, bytes: 0, sha256: EMPTY_SHA256 }
    const spec = bundle.manifest.streams[name]
    const newBytes = fs.readFileSync(path.join(bundle.root, ...targetRel(name).split('/')))
    if (newBytes.length !== spec.bytes || sha256Bytes(newBytes) !== spec.sha256) fail('M1_ROLLBACK_EXPORT_INVALID', 'verified rollback stream bytes changed while preparing transaction: ' + name)
    writeDurable(path.join(txDir, 'new', name + '.jsonl'), newBytes)
    newSnapshots[name] = newBytes
    targetSpecs[name] = { exists: true, bytes: newBytes.length, sha256: sha256Bytes(newBytes), tail: spec.tail || null }
  }
  const journal = {
    v: 1, kind: TX_KIND, rollbackId, createdAt: now, exportId: bundle.manifest.exportId, bundleRoot: bundle.root,
    backup: { backupDir: backup.backupDir, manifestPath: backup.manifestPath },
    counts: { nodes: bundle.logs.nodes.recordCount, pointers: bundle.logs.pointers.recordCount },
    droppedOnRollback: bundle.manifest.droppedOnRollback || {}, legacyQuarantine: bundle.quarantine || null, old: oldSpecs, target: targetSpecs,
  }
  const temp = path.join(txDir, 'journal.tmp-' + crypto.randomBytes(4).toString('hex'))
  try {
    writeDurable(temp, Buffer.from(JSON.stringify(journal, null, 2) + '\n', 'utf8'))
    fs.renameSync(temp, path.join(txDir, 'journal.json'))
  } finally { try { if (fs.existsSync(temp)) fs.unlinkSync(temp) } catch { /* ignore */ } }
  // Persist the old/new directory entries themselves, not only their files.
  try { fsyncDirBestEffort(path.join(txDir, 'old')) } catch { /* absent when both legacy logs were absent */ }
  try { fsyncDirBestEffort(path.join(txDir, 'new')) } catch { /* ignore: optional durability hint */ }
  fsyncDirBestEffort(txDir); fsyncDirBestEffort(forensicRoot)
  rollbackCrashPoint('rollback.after-journal', { rollbackId, txDir })
  return { txDir, journal, oldSnapshots, newSnapshots }
}

function validJournalSpec(spec, allowAbsent) {
  return !!spec && typeof spec === 'object' && !Array.isArray(spec) && typeof spec.exists === 'boolean' && (allowAbsent || spec.exists === true) && Number.isInteger(spec.bytes) && spec.bytes >= 0 && typeof spec.sha256 === 'string' && /^[0-9a-f]{64}$/.test(spec.sha256)
}

function readRollbackJournal(txDir) {
  let journal
  try { journal = JSON.parse(fs.readFileSync(path.join(txDir, 'journal.json'), 'utf8')) }
  catch (error) { fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal is unreadable or corrupt', { transactionDir: txDir, cause: String(error && error.message || error) }) }
  if (!journal || typeof journal !== 'object' || Array.isArray(journal) || journal.v !== 1 || journal.kind !== TX_KIND) fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal has an unsupported version/kind', { transactionDir: txDir })
  if (typeof journal.rollbackId !== 'string' || !/^rollback-[A-Za-z0-9-]+$/.test(journal.rollbackId) || path.basename(txDir) !== TX_DIR_PREFIX + journal.rollbackId) fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal has an invalid transaction identity', { transactionDir: txDir })
  if (typeof journal.createdAt !== 'string' || typeof journal.exportId !== 'string' || typeof journal.bundleRoot !== 'string' || !journal.backup || typeof journal.backup.backupDir !== 'string' || typeof journal.backup.manifestPath !== 'string' || !journal.counts || !Number.isInteger(journal.counts.nodes) || !Number.isInteger(journal.counts.pointers)) fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal lacks required report/backup metadata', { transactionDir: txDir })
  if (!journal.old || !journal.target || !journal.droppedOnRollback || typeof journal.droppedOnRollback !== 'object') fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal lacks snapshot descriptors', { transactionDir: txDir })
  for (const name of STREAM_NAMES) {
    if (!validJournalSpec(journal.old[name], true)) fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal has an invalid old snapshot descriptor: ' + name, { transactionDir: txDir })
    if (!validJournalSpec(journal.target[name], false)) fail('M1_ROLLBACK_RECOVERY_FAILED', 'pending rollback journal has an invalid target snapshot descriptor: ' + name, { transactionDir: txDir })
  }
  return journal
}

function verifySnapshot(txDir, journal, group, name) {
  const spec = group === 'old' ? journal.old[name] : journal.target[name]
  if (!spec.exists) return null
  const file = path.join(txDir, group, name + '.jsonl')
  let bytes
  try { bytes = fs.readFileSync(file) } catch (error) { fail('M1_ROLLBACK_RECOVERY_FAILED', 'rollback transaction snapshot is missing: ' + group + '/' + name, { transactionDir: txDir, rollbackId: journal.rollbackId, cause: String(error && error.message || error) }) }
  if (bytes.length !== spec.bytes || sha256Bytes(bytes) !== spec.sha256) fail('M1_ROLLBACK_RECOVERY_FAILED', 'rollback transaction snapshot is corrupt: ' + group + '/' + name, { transactionDir: txDir, rollbackId: journal.rollbackId })
  return bytes
}

function rollbackReportFor(dataDir, journal, quarantine) {
  const installedStreams = {}
  for (const name of STREAM_NAMES) installedStreams[name] = { bytes: journal.target[name].bytes, sha256: journal.target[name].sha256, tail: journal.target[name].tail ?? null }
  return {
    ok: true, status: 'rolled-back', rollbackId: journal.rollbackId, dataDir, appliedAt: journal.createdAt, exportId: journal.exportId, exportDir: journal.bundleRoot,
    backup: { backupDir: journal.backup.backupDir, manifestPath: journal.backup.manifestPath }, marker: { v: 1, backend: 'legacy', db: 'engram.sqlite3' },
    counts: { nodes: journal.counts.nodes, pointers: journal.counts.pointers }, countDetail: { nodes: journal.counts.nodes, pointers: journal.counts.pointers }, installedStreams,
    forensicDir: quarantine.forensicDir, quarantined: quarantine.quarantined, droppedOnRollback: journal.droppedOnRollback,
    legacyQuarantine: journal.legacyQuarantine || null, quarantinedOriginalsPreserved: { count: journal.legacyQuarantine ? journal.legacyQuarantine.items.length : 0, status: journal.legacyQuarantine && journal.legacyQuarantine.items.length ? M1_QUARANTINED_PAGE_STATUS : 'none', bytesIntact: true },
  }
}

function quarantineSqliteLocked(dataDir, journal) {
  const forensicDir = path.join(dataDir, 'forensics', journal.rollbackId)
  fs.mkdirSync(forensicDir, { recursive: true })
  const quarantined = []
  for (const name of ['engram.sqlite3', 'engram.sqlite3-wal', 'engram.sqlite3-shm']) {
    const from = path.join(dataDir, name), to = path.join(forensicDir, name)
    if (fs.existsSync(from)) {
      if (fs.existsSync(to)) {
        const sourceBytes = fs.readFileSync(from), evidenceBytes = fs.readFileSync(to)
        if (sha256Bytes(sourceBytes) !== sha256Bytes(evidenceBytes)) throw new Error('rollback quarantine found both a live and a different quarantined copy of ' + name + '; refusing to overwrite evidence')
        fs.unlinkSync(from)
      } else fs.renameSync(from, to)
    }
    if (fs.existsSync(to)) {
      let bytes = null, sha256 = null
      if (name === 'engram.sqlite3') { const b = fs.readFileSync(to); bytes = b.length; sha256 = sha256Bytes(b) }
      quarantined.push({ name, quarantinedAs: path.join('forensics', journal.rollbackId, name), bytes, sha256 })
    }
    if (name === 'engram.sqlite3') rollbackCrashPoint('rollback.after-quarantine-main', { rollbackId: journal.rollbackId })
  }
  fsyncDirBestEffort(forensicDir); fsyncDirBestEffort(dataDir)
  return { forensicDir, quarantined }
}

function writeRollbackRecord(dataDir, journal, report) {
  const dir = path.join(dataDir, 'forensics', journal.rollbackId)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'rollback-record.json')
  const temp = file + '.tmp-' + crypto.randomBytes(4).toString('hex')
  try {
    writeDurable(temp, Buffer.from(JSON.stringify({ v: 1, rollbackId: journal.rollbackId, appliedAt: journal.createdAt, report }, null, 2) + '\n', 'utf8'))
    fs.renameSync(temp, file); fsyncDirBestEffort(dir)
  } finally { try { if (fs.existsSync(temp)) fs.unlinkSync(temp) } catch { /* ignore */ } }
  return file
}

/** Atomic retire: a journal is either fully present or already outside the pending namespace. */
function retireTransactionDirLocked(txDir) {
  const parent = path.dirname(txDir)
  const doneDir = path.join(parent, DONE_DIR_PREFIX + path.basename(txDir).slice(TX_DIR_PREFIX.length) + '-' + crypto.randomBytes(3).toString('hex'))
  try { fs.renameSync(txDir, doneDir); fsyncDirBestEffort(parent) }
  catch (error) { fail('M1_ROLLBACK_RECOVERY_FAILED', 'cannot retire completed rollback transaction directory', { transactionDir: txDir, cause: String(error && error.message || error) }) }
  try { fs.rmSync(doneDir, { recursive: true, force: true }) } catch { /* clean next time */ }
}

/** Idempotent journal recovery; caller already owns the offline writer lock. */
function recoverPendingRollbackLocked(dataDir, { now } = {}) {
  const forensicRoot = path.join(dataDir, 'forensics')
  let entries = []
  try { entries = fs.readdirSync(forensicRoot, { withFileTypes: true }) } catch (error) { if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return { ok: true, dataDir, recovered: [], orphansRemoved: 0, pending: false }; throw error }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  let orphansRemoved = 0; const txs = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const dir = path.join(forensicRoot, entry.name)
    if (entry.name.startsWith(DONE_DIR_PREFIX)) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* best effort */ } continue }
    if (!entry.name.startsWith(TX_DIR_PREFIX)) continue
    // An atomically published journal is the activation record. A directory
    // without one was killed during preparation, before any target rename.
    if (!fs.existsSync(path.join(dir, 'journal.json'))) { retireTransactionDirLocked(dir); orphansRemoved++; continue }
    txs.push({ txDir: dir })
  }
  if (txs.length > 1) fail('M1_ROLLBACK_RECOVERY_FAILED', 'multiple pending rollback transactions exist; refusing to guess', { transactionDirs: txs.map((tx) => tx.txDir) })
  const recovered = []
  for (const tx of txs) {
    const journal = readRollbackJournal(tx.txDir)
    // Check every snapshot before changing even one target byte.
    const oldSnapshots = {}, newSnapshots = {}
    for (const name of STREAM_NAMES) { oldSnapshots[name] = verifySnapshot(tx.txDir, journal, 'old', name); newSnapshots[name] = verifySnapshot(tx.txDir, journal, 'new', name) }
    try {
      const marker = readStoreState(dataDir)
      if (marker.backend === 'legacy') {
        // Committed: marker write happened after both logs were installed.
        // Re-install idempotently (covers a kill during any rename), then finish cleanup.
        applySnapshotSetLocked(dataDir, tx.txDir, journal, 'target', newSnapshots, null, 'rollback.recovery.after-reinstall')
        if (!logsMatch(dataDir, journal.target)) fail('M1_ROLLBACK_RECOVERY_FAILED', 'committed rollback tree does not match journal targets after reinstall', { rollbackId: journal.rollbackId })
        assertQuarantinedPagesPreserved(dataDir, journal.legacyQuarantine || null, 'M1_ROLLBACK_RECOVERY_FAILED')
        cleanupRollbackTemps(dataDir, journal.rollbackId)
        const quarantine = quarantineSqliteLocked(dataDir, journal)
        const report = { ...rollbackReportFor(dataDir, journal, quarantine), recoveredAt: now || new Date().toISOString(), recoveredFromJournal: true }
        const recordPath = writeRollbackRecord(dataDir, journal, report)
        rollbackCrashPoint('rollback.recovery.after-record', { rollbackId: journal.rollbackId })
        retireTransactionDirLocked(tx.txDir)
        recovered.push({ rollbackId: journal.rollbackId, outcome: 'completed', backend: 'legacy', recoveredFromJournal: true, recordPath, report, transactionDir: tx.txDir })
      } else if (marker.backend === 'sqlite') {
        // Uncommitted: the marker is still the old authority. Restore byte-exact old logs.
        applySnapshotSetLocked(dataDir, tx.txDir, journal, 'old', oldSnapshots, 'rollback.recovery.after-first-restore', 'rollback.recovery.after-restore')
        if (!logsMatch(dataDir, journal.old)) fail('M1_ROLLBACK_RECOVERY_FAILED', 'old legacy tree does not match journal old snapshots after restore', { rollbackId: journal.rollbackId })
        cleanupRollbackTemps(dataDir, journal.rollbackId)
        retireTransactionDirLocked(tx.txDir)
        recovered.push({ rollbackId: journal.rollbackId, outcome: 'restored-old', backend: 'sqlite', recoveredFromJournal: true, marker: { v: 1, backend: 'sqlite', db: 'engram.sqlite3' }, transactionDir: tx.txDir })
      } else fail('M1_ROLLBACK_RECOVERY_FAILED', 'unsupported backend marker during rollback recovery', { backend: marker.backend })
    } catch (error) {
      if (error && /^M1_ROLLBACK_/.test(String(error.code || ''))) throw error
      fail('M1_ROLLBACK_RECOVERY_FAILED', 'rollback recovery failed; the durable journal is retained for an idempotent retry: ' + String(error && error.message || error), { rollbackId: journal.rollbackId, transactionDir: tx.txDir, cause: error && error.code ? error.code : null })
    }
  }
  return { ok: true, dataDir, recovered, orphansRemoved, pending: false }
}

/**
 * Startup/manual recovery entry point. Safe to call repeatedly, with or
 * without a pending journal. It never overwrites an active writer's lock but
 * can reclaim the stale lock left behind by a force-killed rollback process.
 */
export async function recoverM1Rollback(options = {}) {
  if (!options || typeof options !== 'object' || typeof options.dataDir !== 'string' || !options.dataDir.trim()) fail('M1_ROLLBACK_INVALID_REQUEST', 'recoverM1Rollback requires dataDir')
  const dataDir = path.resolve(options.dataDir), now = iso(options.now)
  return await withOfflineLock(dataDir, async () => recoverPendingRollbackLocked(dataDir, { now }))
}

/**
 * Install an exported rollback bundle after a fresh offline snapshot. Refuses
 * if SQLite changed since the export, if any non-GAM data changed, or if the
 * original legacy logs changed. The SQLite database (including everything
 * written after migration) is moved, not deleted, under forensics/.
 */
export async function applyM1Rollback(options = {}) {
  if (!options || typeof options !== 'object' || typeof options.dataDir !== 'string' || !options.dataDir.trim() || typeof options.exportDir !== 'string' || !options.exportDir.trim()) fail('M1_ROLLBACK_INVALID_REQUEST', 'applyM1Rollback requires dataDir and exportDir')
  const dataDir = path.resolve(options.dataDir)
  // Finish an interrupted apply first. This is idempotent and also reclaims the
  // stale writer lock left by a force-killed rollback process.
  if (hasPendingRollbackTransactions(dataDir)) await recoverM1Rollback({ dataDir, now: options.now })
  const bundle = verifyBundle(options.exportDir)
  const tenant = readStoreState(dataDir)
  if (tenant.backend !== 'sqlite') fail('M1_ROLLBACK_NOT_SQLITE', 'rollback install requires the sqlite backend marker', { backend: tenant.backend })
  assertNoWriterLock(dataDir)
  const now = iso(options.now), runId = cleanRunId(options.runId), rollbackId = 'rollback-' + compact(now) + '-' + runId
  const currentBefore = inspectSqliteSource(dataDir)
  if (canonicalJson(currentBefore.snapshot) !== canonicalJson(bundle.manifest.sourceSnapshot)) fail('M1_ROLLBACK_STALE_EXPORT', 'SQLite changed since this rollback bundle was exported; export again (or non-GAM changes exist)')
  const legacyCurrent = legacyBaseOf(dataDir).base
  if (canonicalJson(legacyCurrent) !== canonicalJson(bundle.manifest.legacyBase)) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy graph files differ from the base captured at export; refusing to overwrite them')
  assertQuarantinedPagesPreserved(dataDir, bundle.quarantine)
  // Shared backup module: self-contained old-tree snapshot with sha256 manifest.
  const backup = await createLegacyBackup({ dataDir, reason: 'rollback', now })
  verifyBackup(backup.backupDir)
  return await withOfflineLock(dataDir, async () => {
    let transactionPossible = false
    try {
      const afterLock = inspectSqliteSource(dataDir)
      if (canonicalJson(afterLock.snapshot) !== canonicalJson(bundle.manifest.sourceSnapshot)) fail('M1_ROLLBACK_STALE_EXPORT', 'SQLite changed while acquiring the offline rollback lock')
      if (readStoreState(dataDir).backend !== 'sqlite') fail('M1_ROLLBACK_NOT_SQLITE', 'backend marker changed while acquiring rollback lock')
      if (canonicalJson(legacyBaseOf(dataDir).base) !== canonicalJson(bundle.manifest.legacyBase)) fail('M1_ROLLBACK_LEGACY_DIVERGED', 'legacy graph files changed during rollback preparation')
      assertQuarantinedPagesPreserved(dataDir, bundle.quarantine)
      // This backup protects the CURRENT legacy text bytes (which can be non-canonical JSON), not the canonical exported bundle.
      for (const name of STREAM_NAMES) {
        const expected = bundle.manifest.legacyBase[name]
        const backupLog = fs.existsSync(path.join(backup.backupDir, 'gam', 'graph', name + '.jsonl'))
        if (backupLog !== expected.exists) fail('M1_ROLLBACK_BACKUP_MISMATCH', 'pre-rollback backup presence differs for legacy ' + name)
        if (backupLog && sha256Bytes(fs.readFileSync(path.join(backup.backupDir, 'gam', 'graph', name + '.jsonl'))) !== expected.sha256) fail('M1_ROLLBACK_BACKUP_MISMATCH', 'pre-rollback backup differs for legacy ' + name)
      }
      assertQuarantinedPagesPreserved(backup.backupDir, bundle.quarantine, 'M1_ROLLBACK_BACKUP_MISMATCH')
      // 1) Durably publish the write-ahead journal and private copies of both
      // old trees and both targets BEFORE touching gam/graph. A kill from here
      // on is recoverable: marker sqlite => restore old bytes; marker legacy =>
      // finish installing the verified new bytes and cleanup.
      transactionPossible = true
      const prepared = prepareRollbackTransaction({ dataDir, bundle, backup, rollbackId, now })
      // 2) Each log is installed by fsync(temp in same dir) + atomic rename.
      // The pair is not atomic; the journal covers the window between renaming.
      applySnapshotSetLocked(dataDir, prepared.txDir, prepared.journal, 'target', prepared.newSnapshots, 'rollback.after-first-install', 'rollback.after-install')
      if (!logsMatch(dataDir, prepared.journal.target)) fail('M1_ROLLBACK_INSTALL_FAILED', 'installed legacy byte hashes differ from journal targets')
      // 3) Read the installed old-format graph through the pure adapter again.
      const installed = readLegacyGraph(dataDir)
      for (const [name, log] of [['nodes', bundle.logs.nodes], ['pointers', bundle.logs.pointers]]) { const got = name === 'nodes' ? installed.nodesLog : installed.pointersLog; if (got.sha256 !== log.sha256 || got.recordCount !== log.recordCount) fail('M1_ROLLBACK_INSTALL_FAILED', 'installed legacy log verification failed: ' + name) }
      // Corrupt originals are never replaced or repaired by rollback.
      assertQuarantinedPagesPreserved(dataDir, bundle.quarantine)
      // 4) COMMIT POINT: publish legacy authority. Only after both logs are
      // complete and verified does the backend marker stop naming sqlite.
      writeStoreStateAtomic(dataDir, { v: 1, backend: 'legacy', db: 'engram.sqlite3' })
      rollbackCrashPoint('rollback.after-marker', { rollbackId })
      // 5) Post-commit cleanup is idempotent: quarantine SQLite (+ sidecars)
      // for forensics/new-write retention, then write the external record.
      const quarantine = quarantineSqliteLocked(dataDir, prepared.journal)
      const report = rollbackReportFor(dataDir, prepared.journal, quarantine)
      const fd = writeRollbackRecord(dataDir, prepared.journal, report)
      rollbackCrashPoint('rollback.after-record', { rollbackId })
      retireTransactionDirLocked(prepared.txDir)
      return { ...report, recordPath: fd }
    } catch (error) {
      // Converge immediately when the filesystem permits it. Recovery reads
      // the marker to choose undo (sqlite) or redo (legacy), and is itself
      // crash-idempotent. If it cannot finish, the durable journal stays put.
      let recovery = null, recoveryError = null, markerAfter = null, pending = false
      try { recovery = recoverPendingRollbackLocked(dataDir, { now }) } catch (caught) { recoveryError = caught }
      try { markerAfter = readStoreState(dataDir).backend } catch { /* reported as unknown/null */ }
      try { pending = hasPendingRollbackTransactions(dataDir) } catch { pending = true }
      let exactOld = false
      try { exactOld = logsMatch(dataDir, legacySpecs(bundle.manifest.legacyBase)) } catch { exactOld = false }
      if (error && typeof error === 'object' && transactionPossible) {
        error.rollback = {
          rollbackId, backupDir: backup.backupDir, markerWritten: markerAfter === 'legacy', oldTreeRestored: markerAfter === 'sqlite' && exactOld && !pending,
          recoveryCompleted: !recoveryError && !pending, committed: markerAfter === 'legacy', pendingRecovery: pending,
          ...(recovery && recovery.recovered && recovery.recovered.length ? { recovery: recovery.recovered.map((item) => ({ rollbackId: item.rollbackId, outcome: item.outcome, backend: item.backend })) } : {}),
          ...(recoveryError ? { recoveryError: String(recoveryError && recoveryError.message || recoveryError), recoveryErrorCode: recoveryError && recoveryError.code || null } : {}),
        }
      }
      throw error
    }
  })
}

export default { exportM1Rollback, applyM1Rollback, recoverM1Rollback }
