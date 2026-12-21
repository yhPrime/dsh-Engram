/**
 * M1 offline legacy -> SQLite baseline migration.
 *
 * Approved operator sequence (the caller must first stop legacy and SQLite
 * writers; this module never steals a live writer lock):
 *   verified legacy-tree backup -> verified scratch normalization -> SQLite
 *   staging -> schema v1 -> projection + raw gam_log import -> parity checks
 *   -> durable standalone DB -> atomic rename -> atomic backend marker.
 *
 * Failure before promotion leaves the marker on legacy and the legacy files
 * untouched. The staging file is intentionally retained for inspection and
 * is never overwritten by a later run. The old text logs are never used for
 * new writes after promotion; the marker is the single switch.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Buffer } from 'node:buffer'
import { canonicalJson, sha256Hex } from '../event/event-log.js'
import { readStore } from '../store.js'
import { listSkills } from '../skill-registry.js'
import { createLegacyBackup, verifyBackup } from './backup.js'
import { openWriterConnection, withImmediateTransaction } from './driver.js'
import { migrateDatabase, assertDatabaseSchema, schemaSummary } from './migrations.js'
import { primaryDbPath, storeStatePath, readStoreState, writeStoreStateAtomic, validateStoreState } from './paths.js'
import { createGamReadRepository, nodeContentOf } from './gam-repository.js'
import { enqueueSearchIndex } from './maintenance.js'
import { openReadIndex, normalizeAlias } from './read-index.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import {
  ZERO_HASH, migrationError, sha256Bytes, readLegacyGraph, readLegacyPageInventory, M1_CORRUPT_PAGE_POLICIES, M1_QUARANTINED_PAGE_STATUS,
  readLegacyJson, legacyGraphRecordCounts
} from './legacy-text-adapter.js'

export const M1_MIGRATION_SCHEMA_VERSION = 1
export const M1_MIGRATION_ACTOR = 'migration:m1-import'
export const M1_STAGING_SUFFIX = '.building'
const EMPTY_SHA256 = sha256Bytes(Buffer.alloc(0))

function fail(code, message, details) { throw migrationError(code, message, details) }
function own(object, key) { return Object.prototype.hasOwnProperty.call(object, key) }
function finiteNumberOrNull(value) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}
function positiveIntOrNull(value) {
  const n = finiteNumberOrNull(value)
  return n !== null && Number.isInteger(n) && n > 0 ? n : null
}
function integerOrNull(value) {
  const n = finiteNumberOrNull(value)
  return n !== null && Number.isInteger(n) ? n : null
}
function sha256FileIfExists(file) {
  try { return sha256Bytes(fs.readFileSync(file)) } catch (error) { if (error && error.code === 'ENOENT') return null; throw error }
}
function fsyncFile(file) {
  const fd = fs.openSync(file, 'r+')
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}
function fsyncDirBestEffort(dir) {
  try { const fd = fs.openSync(dir, 'r'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } } catch { /* not supported on every platform */ }
}
function sha256Json(value) { return sha256Hex(canonicalJson(value)) }

// Tables a single-writer M1 GAM write may legitimately change. Everything else
// is part of the immutable imported baseline and is fingerprinted in the
// migration audit row so an offline rollback export can refuse data loss.
export const M1_ROLLBACK_MUTABLE_TABLES = Object.freeze([
  'store_clock', 'change_feed', 'audit_log', 'gam_log', 'gam_nodes',
  'gam_node_versions', 'gam_edges', 'topics', 'protections',
  // Derived search projections and their durable outbox are rebuilt from the
  // immutable experience/skill rows plus the GAM feed; never business truth.
  'jobs', 'search_index_state',
])
export function isRollbackMutableTable(table) {
  return M1_ROLLBACK_MUTABLE_TABLES.includes(table) || String(table).startsWith('search_fts_')
}
export function immutableTableDigests(db) {
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => String(row.name))
  const digests = {}
  for (const table of tables) {
    if (isRollbackMutableTable(table)) continue
    const escaped = table.replace(/"/g, '""')
    const rows = db.prepare('SELECT * FROM "' + escaped + '"').all().map((row) => canonicalJson(row)).sort()
    digests[table] = sha256Json(rows)
  }
  return digests
}

/** Pure, non-repairing source fingerprint. Used before backup and again before switch. */
function sourceFingerprint(dataDir) {
  const nodes = path.join(dataDir, 'gam', 'graph', 'nodes.jsonl')
  const pointers = path.join(dataDir, 'gam', 'graph', 'pointers.jsonl')
  return { nodes: sha256FileIfExists(nodes), pointers: sha256FileIfExists(pointers) }
}
function sameFingerprint(left, right) {
  return left.nodes === right.nodes && left.pointers === right.pointers
}

function copyScratchSource(backupDir, scratch, ownManifestRel) {
  for (const name of ['manifest.json', 'exp-lib.json', 'library', 'buckets', 'cold']) {
    // The backup's own metadata file is not part of the legacy payload. It must never be mistaken for the experience library's manifest.json (which may itself be a real legacy file).
    if (ownManifestRel !== null && ownManifestRel === name) continue
    const from = path.join(backupDir, name)
    if (!fs.existsSync(from)) continue
    fs.cpSync(from, path.join(scratch, name), { recursive: true, errorOnExist: true, force: false })
  }
}

/** readStore can self-heal manifest.json; only ever call it on a disposable copy. */
function normalizedStore(backupDir, ownManifestRel) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-m1-normalized-'))
  try {
    copyScratchSource(backupDir, scratch, ownManifestRel)
    const store = readStore(scratch)
    return { version: store.version, types: store.types || [], experiences: store.experiences || [] }
  } finally { fs.rmSync(scratch, { recursive: true, force: true }) }
}

function walkJsonl(dir, relPrefix, out) {
  let entries
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch (error) { if (error && error.code === 'ENOENT') return; throw error }
  entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name
    if (entry.isDirectory()) { walkJsonl(full, rel, out); continue }
    if (entry.isFile() && entry.name.endsWith('.jsonl')) out.push({ full, rel })
    else if (entry.isSymbolicLink()) fail('LEGACY_EXPERIENCE_UNSUPPORTED', 'legacy experience source contains a symbolic link: ' + rel)
  }
}

/** Raw physical rows, with byte-level provenance for every normalized record. */
function rawExperienceSources(backupDir, ownManifestRel) {
  const manifestPath = path.join(backupDir, 'manifest.json')
  let manifestExists = false
  let manifest = null
  if (ownManifestRel !== 'manifest.json' && fs.existsSync(manifestPath)) {
    manifestExists = true
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) } catch { manifest = null }
  }
  const candidates = []
  const rawFiles = []
  if (manifestExists && manifest && Array.isArray(manifest.buckets)) {
    const bucketType = new Map()
    for (const bucket of manifest.buckets) { if (bucket && typeof bucket.file === 'string') bucketType.set(bucket.file, String(bucket.typeId || '')) }
    const files = []
    for (const dir of ['library', 'buckets']) walkJsonl(path.join(backupDir, dir), dir, files)
    for (const item of files) {
      const kept = [];
      let any = false
      for (const rawLine of fs.readFileSync(item.full).toString('utf8').split('\n')) {
        const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
        if (line === '') continue
        any = true
        const bytes = Buffer.from(line, 'utf8')
        kept.push({ line: rawLine, rowHash: sha256Bytes(bytes) })
      }
      if (any) rawFiles.push({ file: item.rel, bucketTypeId: bucketType.get(item.rel) ?? null, lines: kept })
    }
    for (const file of rawFiles) {
      for (let i = 0; i < file.lines.length; i++) {
        candidatesPlace(file.lines[i], file.file, file.bucketTypeId, i + 1)
      }
    }
  } else if (manifestExists) {
    // A damaged/unsupported manifest is handled by readStore; raw rows cannot be attributed reliably.
  } else {
    const lib = path.join(backupDir, 'exp-lib.json')
    if (fs.existsSync(lib)) {
      let parsed
      try { parsed = JSON.parse(fs.readFileSync(lib, 'utf8')) } catch { fail('LEGACY_EXPERIENCE_INVALID', 'exp-lib.json is not valid JSON') }
      const rows = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.experiences) ? parsed.experiences : null)
      if (!rows) fail('LEGACY_EXPERIENCE_UNSUPPORTED', 'exp-lib.json has no experience array')
      for (let i = 0; i < rows.length; i++) {
        const line = JSON.stringify(rows[i])
        candidatesPlace({ line, rowHash: sha256Bytes(Buffer.from(line, 'utf8')) }, 'exp-lib.json', null, i + 1)
      }
    }
  }
  return { layout: manifestExists ? 'shards' : 'single-file', candidates }

  function candidatesPlace(lineEntry, file, bucketTypeId, lineNo) {
    let raw
    try { raw = JSON.parse(lineEntry.line) } catch { fail('LEGACY_EXPERIENCE_INVALID', file + ' line ' + lineNo + ' is not valid JSON') }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('LEGACY_EXPERIENCE_INVALID', file + ' line ' + lineNo + ' is not an experience object')
    if (typeof raw.id !== 'string' || raw.id === '') fail('LEGACY_EXPERIENCE_INVALID', file + ' line ' + lineNo + ' has no id')
    candidates.push({ raw, file, line: lineNo, rowHash: lineEntry.rowHash, bucketTypeId })
  }
}

function isTerminal(row) { return Boolean(row.deleted_at || row.superseded_by || row.retired_at) }
function betterRawCopy(candidate, current) {
  if (!current) return true
  const a = candidate.raw, b = current.raw
  const at = isTerminal(a) ? 1 : 0, bt = isTerminal(b) ? 1 : 0
  if (at !== bt) return at > bt
  const ao = candidate.bucketTypeId !== null && String(a.typeId || 'ty_other') === candidate.bucketTypeId ? 1 : 0
  const bo = current.bucketTypeId !== null && String(b.typeId || 'ty_other') === current.bucketTypeId ? 1 : 0
  if (ao !== bo) return ao > bo
  const ah = Number(a.hits) || 0, bh = Number(b.hits) || 0
  if (ah !== bh) return ah > bh
  return String(a.lastSeenAt || a.ts || '') > String(b.lastSeenAt || b.ts || '')
}

function projectExperiences(normalized, raw, indexedAt) {
  const best = new Map()
  for (const candidate of raw.candidates) {
    const prior = best.get(candidate.raw.id)
    if (betterRawCopy(candidate, prior)) best.set(candidate.raw.id, candidate)
  }
  const typesById = new Map((normalized.types || []).map((type) => [type.id, type]))
  const rows = []
  const sources = []
  let duplicatesCollapsed = raw.candidates.length - (normalized.experiences || []).length
  for (const row of normalized.experiences || []) {
    const id = String(row.id)
    const source = best.get(row.id)
    if (!source) fail('LEGACY_EXPERIENCE_SOURCE_MISSING', 'normalized experience has no lossless raw source row: ' + id, { id, layout: raw.layout })
    const typeId = row.typeId !== null && row.typeId !== undefined ? String(row.typeId) : null
    const typeName = row.typeName !== undefined && row.typeName !== null ? String(row.typeName) : (typesById.get(typeId) ? String(typesById.get(typeId).name) : null)
    const kind = row.kind === 'step' ? 'step' : 'task'
    const lastSeen = row.lastSeenAt || row.ts || row.registeredAt || ''
    if (lastSeen === '') fail('LEGACY_EXPERIENCE_INVALID', 'experience has no lastSeenAt/ts/registeredAt timestamp for indexing: ' + id, { id })
    const jsonOrNull = (value) => value === undefined || value === null ? null : canonicalJson(value)
    const projected = {
      id, type_id: typeId, type_name: typeName,
      family: row.family === undefined || row.family === null ? null : String(row.family),
      kind, task_id: row.taskId ? String(row.taskId) : (kind === 'task' ? id : null),
      step_index: positiveIntOrNull(row.stepIndex), step_total: positiveIntOrNull(row.stepTotal), failed_step: positiveIntOrNull(row.failedStep),
      intent: String(row.intent ?? ''), action: String(row.action ?? ''),
      outcome: row.outcome === undefined || row.outcome === null ? null : String(row.outcome),
      quality_g: finiteNumberOrNull(row.G), expected_g: finiteNumberOrNull(row.expectedG), prediction_error: finiteNumberOrNull(row.predictionError),
      hits: integerOrNull(row.hits), retrievals: integerOrNull(row.retrievals),
      state_json: jsonOrNull(row.state), labels_json: jsonOrNull(row.labels), context_json: jsonOrNull(row.context), artifacts_json: jsonOrNull(row.artifacts),
      deleted_at: row.deleted_at === undefined || row.deleted_at === null ? null : String(row.deleted_at),
      superseded_by: row.superseded_by === undefined || row.superseded_by === null ? null : String(row.superseded_by),
      volatility: row.volatility === undefined || row.volatility === null ? null : String(row.volatility),
      last_seen_at: String(lastSeen), indexed_at: indexedAt,
      source_file: String(source.file), source_line: source.line, source_row_hash: source.rowHash,
    }
    rows.push(projected)
    sources.push({ id, file: source.file, line: source.line, rowHash: source.rowHash, rawHits: source.raw.hits, terminal: isTerminal(source.raw), bucketTypeId: source.bucketTypeId })
  }
  const unknownRaw = raw.candidates.filter((candidate) => !(normalized.experiences || []).some((row) => String(row.id) === candidate.raw.id))
  if (unknownRaw.length) fail('LEGACY_EXPERIENCE_UNREPRESENTED', 'raw experience rows were not represented by normalized readStore output', { ids: [...new Set(unknownRaw.map((c) => c.raw.id))].slice(0, 20) })
  if (duplicatesCollapsed < 0) fail('LEGACY_EXPERIENCE_PARITY', 'normalized store has more rows than the raw source')
  return { rows, sources, rawRows: raw.candidates.length, normalizedRows: rows.length, duplicatesCollapsed }
}

function projectSkills(backupDir, now) {
  const skills = listSkills(backupDir)
  const rows = []
  const virtualManifests = []
  const corruptManifests = []
  for (const skill of skills) {
    const id = String(skill.id || '').split(path.sep).join('/')
    if (!id) fail('LEGACY_SKILL_INVALID', 'legacy skill has no relative directory id')
    const dir = path.join(backupDir, 'skills', ...id.split('/'))
    const mdFile = path.join(dir, 'SKILL.md')
    const manifestFile = path.join(dir, 'skill.json')
    let mdBytes, manifestBytes = null
    try { mdBytes = fs.readFileSync(mdFile) } catch { fail('LEGACY_SKILL_INVALID', 'legacy skill is unreadable: ' + id) }
    if (fs.existsSync(manifestFile)) {
      const st = fs.lstatSync(manifestFile)
      if (!st.isFile()) fail('LEGACY_SKILL_INVALID', 'legacy skill manifest is not a regular file: ' + id)
      manifestBytes = fs.readFileSync(manifestFile)
    }
    const meta = skill.meta && typeof skill.meta === 'object' ? skill.meta : {}
    const effectiveMeta = { ...meta }
    delete effectiveMeta.corrupt
    delete effectiveMeta.metaError
    const physical = manifestBytes !== null
    if (!physical) virtualManifests.push(id)
    if (meta.corrupt) corruptManifests.push(id)
    const manifestHash = physical ? sha256Bytes(manifestBytes) : sha256Json({ manifest: 'absent', meta })
    const { confidence, ...graphMeta } = meta
    rows.push({
      skill_dir: id, skill_id: id,
      name: skill.name === undefined || skill.name === null ? null : String(skill.name),
      type_name: meta.typeName === undefined || meta.typeName === null || meta.typeName === '' ? null : String(meta.typeName),
      description: skill.description === undefined || skill.description === null ? null : String(skill.description),
      manifest_path: 'skills/' + id + '/skill.json', manifest_hash: manifestHash,
      skill_md_path: 'skills/' + id + '/SKILL.md', skill_md_hash: sha256Bytes(mdBytes),
      confidence_json: canonicalJson(confidence === undefined ? null : confidence),
      graph_json: canonicalJson(graphMeta),
      pending_commit: meta.pendingCommit === true ? 1 : 0,
      source_dir: 'skills/' + id, indexed_at: now,
    })
  }
  rows.sort((a, b) => a.skill_dir < b.skill_dir ? -1 : a.skill_dir > b.skill_dir ? 1 : 0)
  return { rows, virtualManifests, corruptManifests }
}

function aliasRegistry(backupDir, now) {
  const rows = []
  const skipped = []
  const active = new Map()
  const add = (namespace, rawAlias, canonicalId, source, sourceHash, targetKind) => {
    const original = typeof rawAlias === 'string' ? rawAlias : null
    const norm = normalizeAlias(original)
    if (norm === null || typeof canonicalId !== 'string' || canonicalId === '') { skipped.push({ namespace, alias: original, canonicalId, reason: 'empty-or-invalid-target' }); return }
    const slot = namespace + '\u0000' + norm
    const prior = active.get(slot)
    if (prior) {
      if (prior.canonical_id !== canonicalId) fail('LEGACY_ALIAS_CONFLICT', 'one legacy alias resolves to two different canonical ids: ' + namespace + '/' + original, { namespace, alias: original, normalized: norm, left: prior.canonical_id, right: canonicalId })
      if (original === original.trim() && prior.display_alias !== original) prior.display_alias = original
      return
    }
    const row = {
      namespace, normalized_alias: norm, canonical_id: canonicalId, display_alias: original,
      target_kind: targetKind, authority: 'legacy_cache', status: 'active',
      source, source_hash: sourceHash, created_at: now, updated_at: now,
    }
    active.set(slot, row); rows.push(row)
  }
  const families = readLegacyJson(backupDir, 'families.json')
  if (families.exists) {
    const value = families.value
    const list = value && Array.isArray(value.families) ? value.families : (Array.isArray(value) ? value : null)
    if (!list) fail('LEGACY_ALIAS_REGISTRY_INVALID', 'families.json must contain a families array')
    for (const family of list) {
      if (!family || typeof family !== 'object' || typeof family.id !== 'string' || family.id === '') { skipped.push({ namespace: 'family', reason: 'invalid-family' }); continue }
      add('family', family.id, family.id, 'legacy:families.json', families.sha256, 'family')
      if (typeof family.name === 'string' && family.name !== '') add('family', family.name, family.id, 'legacy:families.json', families.sha256, 'family')
      for (const alias of Array.isArray(family.aliases) ? family.aliases : []) {
        if (typeof alias !== 'string' || !alias.startsWith('fm_') || alias === family.id) { skipped.push({ namespace: 'family', alias, canonicalId: family.id, reason: 'non-id-alias' }); continue }
        add('family', alias, family.id, 'legacy:families.json', families.sha256, 'family')
      }
      for (const oldName of Array.isArray(family.retired) ? family.retired : []) {
        if (typeof oldName !== 'string' || oldName === '' || oldName === family.name) { skipped.push({ namespace: 'family', alias: oldName, canonicalId: family.id, reason: 'invalid-retired-alias' }); continue }
        add('family', oldName, family.id, 'legacy:families.json', families.sha256, 'family')
      }
    }
  }
  const tags = readLegacyJson(backupDir, 'tag-registry.json')
  if (tags.exists) {
    const value = tags.value
    const list = Array.isArray(value) ? value : (value && Array.isArray(value.tags) ? value.tags : null)
    if (!list) fail('LEGACY_ALIAS_REGISTRY_INVALID', 'tag-registry.json must contain a registry array')
    for (const tag of list) {
      if (!tag || typeof tag !== 'object' || typeof tag.name !== 'string' || tag.name === '') { skipped.push({ namespace: 'tag', reason: 'invalid-tag' }); continue }
      add('tag', tag.name, tag.name, 'legacy:tag-registry.json', tags.sha256, 'tag')
      for (const alias of Array.isArray(tag.aliases) ? tag.aliases : []) add('tag', alias, tag.name, 'legacy:tag-registry.json', tags.sha256, 'tag')
    }
  }
  return { rows, skipped, files: [{ relPath: 'families.json', exists: families.exists, sha256: families.sha256 }, { relPath: 'tag-registry.json', exists: tags.exists, sha256: tags.sha256 }] }
}

export async function runM1Migration(options = {}) {
  if (!options || typeof options !== 'object' || typeof options.dataDir !== 'string' || options.dataDir.trim() === '') {
    throw persistenceError(ERROR_CODES.BAD_REQUEST, 'runM1Migration requires { dataDir }')
  }
  const dataDir = path.resolve(options.dataDir)
  const startedMs = Date.now()
  const startedAt = new Date(startedMs).toISOString()
  const nowMs = options.now === undefined || options.now === null ? startedMs : (options.now instanceof Date ? options.now.getTime() : new Date(options.now).getTime())
  if (!Number.isFinite(nowMs)) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'runM1Migration now must be a valid timestamp')
  const now = new Date(nowMs).toISOString()
  const runId = (options.runId ? String(options.runId).replace(/[^A-Za-z0-9]/g, '') : crypto.randomBytes(4).toString('hex')) || crypto.randomBytes(4).toString('hex')
  const generation = 'm1-' + runId
  // Strict is the only default. Quarantine is an explicit operator decision
  // for pre-existing corrupt originals, never an automatic repair path.
  const corruptPagePolicy = options.corruptPagePolicy === undefined ? 'strict' : options.corruptPagePolicy
  if (!M1_CORRUPT_PAGE_POLICIES.includes(corruptPagePolicy)) {
    throw persistenceError(ERROR_CODES.BAD_REQUEST, 'runM1Migration corruptPagePolicy must be "strict" (default) or "quarantine"')
  }
  let rootStat
  try { rootStat = fs.statSync(dataDir) } catch { fail('M1_SOURCE_MISSING', 'legacy data directory does not exist: ' + dataDir) }
  if (!rootStat.isDirectory()) fail('M1_SOURCE_MISSING', 'legacy data path is not a directory: ' + dataDir)
  const lockPath = path.join(dataDir, '.locks', 'engram.sqlite3.writer.lock')
  if (fs.existsSync(lockPath)) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'migration refused: writer lock exists at ' + lockPath, { details: { lockPath } })
  const state = readStoreState(dataDir)
  if (state.backend !== 'legacy') fail('M1_ALREADY_SQLITE', 'store marker already selects sqlite; refusing a second baseline import', { state })
  if (fs.existsSync(storeStatePath(dataDir))) {
    // Only an explicit legacy marker (or absent default) may be switched.
    if (state.backend !== 'legacy') fail('M1_ALREADY_SQLITE', 'store marker is not legacy')
  }
  const primary = primaryDbPath(dataDir)
  const staging = primary + M1_STAGING_SUFFIX
  if (fs.existsSync(primary)) fail('M1_TARGET_EXISTS', 'sqlite target already exists while backend is legacy; refusing to overwrite or guess ownership: ' + primary, { primary })
  if (fs.existsSync(staging)) fail('M1_STAGING_EXISTS', 'sqlite staging already exists; inspect or archive it before retrying: ' + staging, { staging })
  const sourceBefore = sourceFingerprint(dataDir)
  const backup = await createLegacyBackup({ dataDir, reason: 'migration', now, runId: runId.slice(0, 8) })
  const backupDir = path.resolve(backup.backupDir)
  const backupOwnManifestRel = path.relative(backupDir, path.resolve(backup.manifestPath)).replace(/\\/g, '/')
  const verified = verifyBackup(backupDir)
  const manifestSha256 = sha256Bytes(fs.readFileSync(backup.manifestPath))
  const backupInfo = { backupId: backup.backupId, backupDir, manifestPath: backup.manifestPath, manifestSha256, kind: verified.kind, fileCount: verified.fileCount, totalBytes: verified.totalBytes }
  if (!sameFingerprint(sourceBefore, sourceFingerprint(dataDir))) fail('M1_SOURCE_CHANGED', 'legacy graph changed while the pre-migration backup was being taken', { backup: backupInfo, before: sourceBefore })

  // Everything below reads only the verified backup; the original tree is never repaired.
  const graph = readLegacyGraph(backupDir)
  const pageInventory = readLegacyPageInventory(backupDir, { corruptPagePolicy })
  const pages = pageInventory.pages
  const quarantinedPages = pageInventory.quarantined
  // JSON-serializable, text-free evidence. Historical corrupt pages stay at
  // their original paths; none becomes a l0_objects row or a valid page.
  const corruptPages = {
    policy: corruptPagePolicy, status: quarantinedPages.length ? M1_QUARANTINED_PAGE_STATUS : 'none',
    scannedFiles: pageInventory.scannedFiles, validPages: pages.length, quarantined: quarantinedPages.length,
    importedAsValid: 0, repaired: false, sourceModified: false, items: quarantinedPages,
  }
  const normalized = normalizedStore(backupDir, backupOwnManifestRel)
  const rawExperience = rawExperienceSources(backupDir, backupOwnManifestRel)
  const experiences = projectExperiences(normalized, rawExperience, now)
  const skills = projectSkills(backupDir, now)
  const aliasData = aliasRegistry(backupDir, now)

  // ---- lossless projection model ----
  const nodeRows = [], versionRows = [], nodeRawRows = []
  const latestNodeRecord = new Map()
  for (const rec of graph.nodesLog.records) {
    if (!rec.nodeId) continue
    const latest = latestNodeRecord.get(rec.nodeId)
    if (!latest || rec.version > latest.version) latestNodeRecord.set(rec.nodeId, rec)
    const node = rec.node
    const materialized = {
      ...node, nodeId: rec.nodeId, version: rec.version,
      idempotencyKey: rec.idempotencyKey || null,
      sourceEventIds: Array.isArray(rec.sourceEventIds) ? rec.sourceEventIds : [],
      updatedAt: rec.ts, historyDepth: latest ? latest.version + 1 : 1,
    }
    const content = nodeContentOf(materialized)
    const nodeHash = sha256Json(content)
    const nodeJson = canonicalJson(content)
    const sourceIdsJson = canonicalJson(Array.isArray(rec.sourceEventIds) ? rec.sourceEventIds : [])
    const actor = rec.actor === undefined ? null : rec.actor
    const idem = rec.idempotencyKey || null
    const attributesJson = canonicalJson(content.attributes)
    const cSumJson = content.cSum === null ? null : canonicalJson(content.cSum)
    const recordJson = canonicalJson(rec)
    nodeRawRows.push({ stream: 'nodes', seq: rec.seq, ts: rec.ts, op: rec.op, entity_id: rec.nodeId, entity_version: rec.version, record_json: recordJson, prev_hash: rec.prev, record_hash: rec.hash, imported_from: 'legacy:gam/graph/nodes.jsonl' })
    versionRows.push({
      node_id: rec.nodeId, version: rec.version, log_seq: rec.seq, ts: rec.ts, op: rec.op, idempotency_key: idem, actor,
      source_event_ids_json: sourceIdsJson, granularity: content.granularity, kind: content.kind, title: content.title, statement: content.statement,
      c_sum_json: cSumJson, attributes_json: attributesJson, pinned: content.pinned ? 1 : 0,
      valid_from: content.validFrom, valid_to: content.validTo, node_json: nodeJson, node_hash: nodeHash, record_hash: rec.hash,
    })
  }
  for (const [nodeId, rec] of latestNodeRecord) {
    const node = rec.node
    const materialized = {
      ...node, nodeId: rec.nodeId, version: rec.version,
      idempotencyKey: rec.idempotencyKey || null,
      sourceEventIds: Array.isArray(rec.sourceEventIds) ? rec.sourceEventIds : [],
      updatedAt: rec.ts, historyDepth: rec.version,
    }
    const content = nodeContentOf(materialized)
    const nodeHash = sha256Json(content)
    const sourceIdsJson = canonicalJson(Array.isArray(rec.sourceEventIds) ? rec.sourceEventIds : [])
    const actor = rec.actor === undefined ? null : rec.actor
    const idem = rec.idempotencyKey || null
    let themeKey = null
    if (content.granularity === 'theme') {
      const candidate = own(content.attributes, 'themeKey') ? content.attributes.themeKey : null
      themeKey = candidate !== null && candidate !== undefined ? String(candidate) : (idem !== null ? idem : nodeId)
    }
    nodeRows.push({
      node_id: nodeId, version: rec.version, granularity: content.granularity, kind: content.kind, title: content.title, statement: content.statement,
      c_sum_json: content.cSum === null ? null : canonicalJson(content.cSum), attributes_json: canonicalJson(content.attributes),
      pinned: content.pinned ? 1 : 0, theme_key: themeKey, valid_from: content.validFrom, valid_to: content.validTo,
      actor, idempotency_key: idem, source_event_ids_json: sourceIdsJson, ts: rec.ts, node_hash: nodeHash, record_hash: rec.hash,
    })
    if (!versionRows.some((row) => row.node_id === nodeId && row.version === rec.version)) fail('M1_INTERNAL_NODE_INDEX', 'latest record was not collected as a version: ' + nodeId)
  }
  versionRows.sort((a, b) => a.log_seq - b.log_seq)

  const topicRows = []
  for (const row of nodeRows) {
    if (row.granularity !== 'theme') continue
    const summary = row.c_sum_json !== null ? JSON.parse(row.c_sum_json) : (row.statement !== null ? row.statement : null)
    topicRows.push({
      topic_key: row.theme_key, node_id: row.node_id, title: row.title, node_kind: row.kind,
      summary, status: 'active', updated_at: row.ts,
      source_hash: sha256Json({ title: row.title, nodeKind: row.kind, summary }),
    })
  }

  const protectionRows = []
  for (const node of graph.nodes.values()) {
    if (node.pinned !== true) continue
    const rec = latestNodeRecord.get(node.nodeId)
    const actor = rec && rec.actor !== null && rec.actor !== undefined ? rec.actor : 'system'
    protectionRows.push({
      target_kind: 'gam_node', target_id: node.nodeId, revision: 1, active: 1,
      pinned_by: actor, pin_reason: 'legacy_node.pinned', pin_source: 'migration', pinned_at: node.updatedAt,
      released_at: null, released_by: null, release_reason: null, request_id: null, created_at: node.updatedAt,
    })
  }

  const edgeRows = [], pointerRawRows = [], expectedEdges = new Map()
  for (const rec of graph.pointersLog.records) {
    expectedEdges.set(rec.edgeId, rec)
    pointerRawRows.push({ stream: 'pointers', seq: rec.seq, ts: rec.ts, op: rec.op, entity_id: rec.edgeId, entity_version: null, record_json: canonicalJson(rec), prev_hash: rec.prev, record_hash: rec.hash, imported_from: 'legacy:gam/graph/pointers.jsonl' })
    edgeRows.push({
      edge_id: rec.edgeId, from_node_id: rec.from, to_kind: rec.to.kind, to_id: rec.to.id, role: rec.role,
      confidence: rec.confidence === undefined ? null : rec.confidence,
      evidence_json: canonicalJson(Array.isArray(rec.evidence) ? rec.evidence : []),
      resolved: rec.resolved === null || rec.resolved === undefined ? null : (rec.resolved ? 1 : 0),
      actor: rec.actor === undefined ? null : rec.actor, ts: rec.ts, log_seq: rec.seq, record_hash: rec.hash,
    })
  }

  const l0Rows = []
  for (const page of pages) {
    const meta = page.meta
    const sourceRef = { pageId: meta.pageId, sessionId: meta.sessionId ?? null, seqFrom: meta.seqFrom ?? null, seqTo: meta.seqTo ?? null, createdAt: meta.createdAt ?? null }
    l0Rows.push({
      id: 'l0_page_' + page.contentHash, kind: 'page', hash_algo: 'sha256', content_hash: page.contentHash,
      storage_tier: 'hot', rel_path: page.relPath, offset: null, length: null, encoding: 'json_text',
      object_hash: page.fileSha256, raw_bytes: page.rawBytes, stored_bytes: page.fileBytes, mime_type: 'application/json',
      source_ref_json: canonicalJson(sourceRef), status: 'present',
      created_at: typeof meta.createdAt === 'string' && meta.createdAt !== '' ? meta.createdAt : now, verified_at: now,
    })
  }

  const counts = {
    nodes: nodeRows.length, nodeVersions: versionRows.length, edges: edgeRows.length, topics: topicRows.length,
    protections: protectionRows.length, experiences: experiences.rows.length, skills: skills.rows.length,
    aliases: aliasData.rows.length, pages: l0Rows.length,
  }
  const backupCounts = { nodesRaw: graph.nodesLog.records.length, pointersRaw: graph.pointersLog.records.length, ...counts }

  // Keep an aborted staging for forensics. Never overwrite an existing one.
  if (fs.existsSync(staging)) fail('M1_STAGING_EXISTS', 'sqlite staging appeared before creation: ' + staging)
  let db = null
  let stagingCreated = false
  let closed = false
  let promoted = false
  let marker = null
  let report = null
  let importedAuditDetail = null
  try {
    if (!sameFingerprint(sourceBefore, sourceFingerprint(dataDir))) fail('M1_SOURCE_CHANGED', 'legacy graph changed during import preparation', { backup: backupInfo, before: sourceBefore })
    db = openWriterConnection(staging)
    stagingCreated = true
    migrateDatabase(db, { appliedBy: 'm1-migrate', now })
    const importResult = withImmediateTransaction(db, () => {
      const statements = new Map()
      const insert = (table, row) => {
        if (!/^[a-z0-9_]+$/.test(table)) throw new Error('unsafe migration table ' + table)
        let stmt = statements.get(table)
        const columns = Object.keys(row)
        if (!stmt) { stmt = db.prepare('INSERT INTO ' + table + ' (' + columns.join(', ') + ') VALUES (' + columns.map(() => '?').join(', ') + ')'); statements.set(table, stmt) }
        stmt.run(...columns.map((column) => row[column] === undefined ? null : row[column]))
      }
      for (const row of nodeRawRows) insert('gam_log', row)
      for (const row of pointerRawRows) insert('gam_log', row)
      for (const row of nodeRows) insert('gam_nodes', row)
      for (const row of versionRows) insert('gam_node_versions', row)
      for (const row of edgeRows) insert('gam_edges', row)
      for (const row of topicRows) insert('topics', row)
      for (const row of protectionRows) insert('protections', row)
      for (const row of aliasData.rows) insert('aliases', row)
      for (const row of experiences.rows) insert('experience_index', row)
      for (const row of skills.rows) insert('skill_index', row)
      for (const row of l0Rows) insert('l0_objects', row)
      // Durable dirty-doc outbox in the same transaction as each indexed row.
      // Rebuild/refresh is deliberately left to the caller after activation.
      const searchJobs = []
      for (const row of experiences.rows) searchJobs.push(enqueueSearchIndex(db, 'experience', row.id, { now }))
      for (const row of skills.rows) searchJobs.push(enqueueSearchIndex(db, 'skill', row.skill_dir, { now }))
      const auditDetail = {
        runId, generation, source: 'legacy-text', backupId: backupInfo.backupId,
        backupManifestSha256: manifestSha256, legacyNodesSha256: graph.nodesLog.sha256, legacyPointersSha256: graph.pointersLog.sha256,
        counts: backupCounts, rawExperienceRows: experiences.rawRows, duplicatesCollapsed: experiences.duplicatesCollapsed,
        corruptPages,
        baselineDigests: immutableTableDigests(db),
        searchOutbox: { queued: searchJobs.filter((job) => job.enqueued).length, experience: experiences.rows.length, skills: skills.rows.length },
      }
      insert('audit_log', {
        id: 'aud_' + crypto.randomUUID(), ts: now, change_seq: null, actor_kind: 'migration', actor_id: M1_MIGRATION_ACTOR,
        action: 'migrate.import', target_kind: 'store', target_id: 'engram', reason: 'legacy-to-sqlite',
        request_id: null, tx_id: null, before_hash: null, after_hash: null, detail_json: canonicalJson(auditDetail),
      })
      importedAuditDetail = auditDetail
      return true
    })
    if (importResult !== true) throw new Error('migration import transaction did not commit')
    const reconciliation = reconcile(db)
    // Raw and normalized reads are intentionally compared before the durable switch.
    if (!sameFingerprint(sourceBefore, sourceFingerprint(dataDir))) fail('M1_SOURCE_CHANGED', 'legacy graph changed while staging was populated', { backup: backupInfo, before: sourceBefore, after: sourceFingerprint(dataDir) })
    if (sha256Bytes(fs.readFileSync(backup.manifestPath)) !== manifestSha256) fail('M1_BACKUP_MUTATED', 'verified backup manifest changed during migration')
    verifyBackup(backupDir)

    // Make the staging database self-contained before closing the only connection.
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    const busy = Number(checkpoint && checkpoint.busy !== undefined ? checkpoint.busy : checkpoint['busy'])
    const logFrames = Number(checkpoint && checkpoint.log !== undefined ? checkpoint.log : checkpoint['log'])
    if (busy !== 0 || logFrames !== 0) fail('M1_CHECKPOINT_FAILED', 'staging WAL checkpoint did not truncate cleanly', { checkpoint })
    const journal = db.prepare('PRAGMA journal_mode=DELETE').get()
    const journalMode = String(journal && (journal.journal_mode ?? journal['journal_mode']) || '').toLowerCase()
    if (journalMode !== 'delete') fail('M1_JOURNAL_SWITCH_FAILED', 'staging database could not leave WAL mode', { journal })
    db.close(); closed = true
    for (const sidecar of [staging + '-wal', staging + '-shm', staging + '-journal']) {
      if (fs.existsSync(sidecar)) fail('M1_SIDECAR_REMAINS', 'SQLite sidecar remains after staging close: ' + path.basename(sidecar))
    }
    fsyncFile(staging); fsyncDirBestEffort(dataDir)

    // Last-moment refusal: do not overwrite any database or marker that appeared meanwhile.
    if (fs.existsSync(primary)) fail('M1_TARGET_EXISTS', 'refusing to overwrite a database that appeared during migration: ' + primary)
    if (fs.existsSync(lockPath)) throw persistenceError(ERROR_CODES.WRITER_LOCKED, 'migration refused at switch: writer lock exists', { details: { lockPath } })
    const stateBeforeSwitch = readStoreState(dataDir)
    if (stateBeforeSwitch.backend !== 'legacy') fail('M1_ACTIVATION_CONFLICT', 'backend marker changed during migration; refusing to switch', { state: stateBeforeSwitch })
    if (!sameFingerprint(sourceBefore, sourceFingerprint(dataDir))) fail('M1_SOURCE_CHANGED', 'legacy graph changed before atomic switch', { before: sourceBefore })

    // Promotion: first the database name, then the marker. On marker failure put the new DB back under staging.
    fs.renameSync(staging, primary)
    promoted = true
    marker = {
      v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation, schemaVersion: M1_MIGRATION_SCHEMA_VERSION,
      previousBackend: 'legacy', activatedAt: now, legacy: { readOnly: true, manifestSha256 },
    }
    try { writeStoreStateAtomic(dataDir, marker) } catch (error) {
      let restored = false
      try { if (!fs.existsSync(staging)) { fs.renameSync(primary, staging); restored = true } } catch { /* reported below */ }
      if (restored) promoted = false
      error.rollbackRestored = restored
      throw error
    }

    // Enabling verification through the public read path, still without any write actor.
    const reader = openReadIndex(dataDir)
    let enabled
    try {
      enabled = reader.withSnapshot((snap) => {
        if (snap.asOfSeq !== 0) fail('M1_RECONCILIATION_FAILED', 'baseline migration must not create incremental feed rows')
        const verified = snap.gam.verify()
        if (!verified.ok) fail('M1_RECONCILIATION_FAILED', 'GAM verification failed after activation', { errors: verified.errors })
        return { status: reader.status(), gam: { nodes: verified.nodes, edges: verified.edges }, asOfSeq: snap.asOfSeq }
      })
    } finally { reader.close() }
    const finalFingerprint = sourceFingerprint(dataDir)
    if (!sameFingerprint(sourceBefore, finalFingerprint)) fail('M1_POST_IMPORT_SOURCE_CHANGED', 'legacy graph changed after switch; investigate before accepting migration', { before: sourceBefore, after: finalFingerprint })
    report = {
      ok: true, status: 'migrated', runId, generation, schemaVersion: M1_MIGRATION_SCHEMA_VERSION,
      dataDir, dbPath: primary, stagingPath: staging, marker, backup: backupInfo,
      sourceBefore, sourceAfter: finalFingerprint, legacyGraph: { nodesSha256: graph.nodesLog.sha256, pointersSha256: graph.pointersLog.sha256, nodesBytes: graph.nodesLog.bytes, pointersBytes: graph.pointersLog.bytes, nodesTail: graph.nodesLog.tail, pointersTail: graph.pointersLog.tail, absentStreams: [['nodes', graph.nodesLog], ['pointers', graph.pointersLog]].filter((entry) => !entry[1].exists).map((entry) => entry[0]) },
      graph: { raw: legacyGraphRecordCounts(graph), projected: { nodes: nodeRows.length, versions: versionRows.length, edges: edgeRows.length, topics: topicRows.length, pins: protectionRows.length } },
      experiences: { layout: rawExperience.layout, normalizedStoreVersion: normalized.version, types: normalized.types.length, rawRows: experiences.rawRows, normalizedRows: experiences.normalizedRows, duplicatesCollapsed: experiences.duplicatesCollapsed, sourceSummary: experiences.sources },
      skills: { indexed: skills.rows.length, virtualManifests: skills.virtualManifests, corruptManifests: skills.corruptManifests },
      aliases: { rows: aliasData.rows.length, skipped: aliasData.skipped, registries: aliasData.files },
      l0: { pages: l0Rows.length, ids: l0Rows.map((row) => row.id), scannedFiles: pageInventory.scannedFiles, quarantined: quarantinedPages.length },
      corruptPages,
      reconciliation, backupCounts, enabled,
      startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedMs,
    }
    return report
  } catch (error) {
    if (db && !closed) { try { db.close() } catch { /* ignore */ } }
    if (error && typeof error === 'object') {
      try {
        error.migration = {
          runId, generation, backup: backupInfo, stagingPath: staging, stagingCreated, promoted, markerWritten: fs.existsSync(storeStatePath(dataDir)) && readStoreState(dataDir).backend === 'sqlite',
          legacyMarkerPreserved: promoted ? null : readStoreState(dataDir).backend,
        }
      } catch { /* best-effort diagnostic only */ }
    }
    throw error
  }

  function reconcile(stagingDb) {
    assertDatabaseSchema(stagingDb)
    const repo = createGamReadRepository(stagingDb)
    const verify = repo.verify()
    if (!verify.ok) fail('M1_RECONCILIATION_FAILED', 'GAM staging verification failed', { errors: verify.errors })
    // Raw stream equality: same count, seq, exact canonical record bytes and stored chain columns.
    for (const [stream, expected] of [['nodes', nodeRawRows], ['pointers', pointerRawRows]]) {
      const actual = stagingDb.prepare('SELECT seq, ts, op, entity_id, entity_version, record_json, prev_hash, record_hash, imported_from FROM gam_log WHERE stream=? ORDER BY seq ASC').all(stream)
      if (actual.length !== expected.length) fail('M1_RECONCILIATION_FAILED', 'raw gam_log count differs for ' + stream, { expected: expected.length, actual: actual.length })
      for (let i = 0; i < expected.length; i++) {
        const a = actual[i], e = expected[i]
        for (const key of ['seq', 'ts', 'op', 'entity_id', 'entity_version', 'record_json', 'prev_hash', 'record_hash', 'imported_from']) {
          if (a[key] !== e[key]) fail('M1_RECONCILIATION_FAILED', 'raw gam_log differs at ' + stream + ' seq ' + e.seq + ' column ' + key)
        }
      }
    }
    // Full materialized graph readback through public repository API.
    if (repo.stats().nodes !== graph.nodes.size || repo.stats().edges !== graph.edges.size) fail('M1_RECONCILIATION_FAILED', 'projected node/edge counts differ from legacy view')
    if (repo.stats().nodeSeq !== graph.nodesLog.tail.seq || repo.stats().pointerSeq !== graph.pointersLog.tail.seq) fail('M1_RECONCILIATION_FAILED', 'projected stream heads differ from legacy tails')
    for (const [id, expected] of graph.nodes) {
      const actual = repo.getNode(id)
      if (canonicalJson(actual) !== canonicalJson(expected)) fail('M1_RECONCILIATION_FAILED', 'materialized node differs from legacy oracle: ' + id)
      const expectedHistory = graph.nodesLog.records.filter((record) => record.nodeId === id)
      if (canonicalJson(repo.nodeHistory(id)) !== canonicalJson(expectedHistory)) fail('M1_RECONCILIATION_FAILED', 'raw node history differs from legacy oracle: ' + id)
    }
    for (const [id, expected] of expectedEdges) {
      if (canonicalJson(repo.getEdge(id)) !== canonicalJson(expected)) fail('M1_RECONCILIATION_FAILED', 'raw edge differs from legacy oracle: ' + id)
    }
    const expectedUnresolved = [...expectedEdges.values()].filter((edge) => edge.resolved === false).map((edge) => edge.edgeId)
    if (canonicalJson(repo.unresolved().map((edge) => edge.edgeId)) !== canonicalJson(expectedUnresolved)) fail('M1_RECONCILIATION_FAILED', 'unresolved edge set changed')
    for (const [id] of graph.nodes) {
      const outExpected = [...expectedEdges.values()].filter((edge) => edge.from === id)
      if (canonicalJson(repo.outgoing(id)) !== canonicalJson(outExpected)) fail('M1_RECONCILIATION_FAILED', 'outgoing edges differ for ' + id)
    }
    for (const target of new Set([...expectedEdges.values()].map((edge) => edge.to.id))) {
      const inExpected = [...expectedEdges.values()].filter((edge) => edge.to.id === target)
      if (canonicalJson(repo.incoming(target)) !== canonicalJson(inExpected)) fail('M1_RECONCILIATION_FAILED', 'incoming edges differ for ' + target)
    }
    // Topics and active pins.
    const topicRowsDb = stagingDb.prepare('SELECT topic_key,node_id,title,node_kind,summary,status,updated_at,source_hash FROM topics ORDER BY topic_key').all()
    const expectedTopics = [...topicRows].sort((a, b) => a.topic_key < b.topic_key ? -1 : a.topic_key > b.topic_key ? 1 : 0)
    if (canonicalJson(topicRowsDb) !== canonicalJson(expectedTopics)) fail('M1_RECONCILIATION_FAILED', 'topic projection differs from theme nodes')
    const pinsDb = stagingDb.prepare("SELECT * FROM protections WHERE target_kind='gam_node' AND active=1 ORDER BY target_id").all()
    if (canonicalJson(pinsDb) !== canonicalJson(protectionRows)) fail('M1_RECONCILIATION_FAILED', 'active pin projection differs from legacy pinned nodes')
    // Read-only metadata domains.
    const expDb = stagingDb.prepare('SELECT * FROM experience_index ORDER BY id').all()
    const expExpected = [...experiences.rows].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    if (expDb.length !== expExpected.length) fail('M1_RECONCILIATION_FAILED', 'experience index count differs')
    for (const row of expDb) {
      const expected = expExpected.find((item) => item.id === row.id)
      if (!expected) fail('M1_RECONCILIATION_FAILED', 'unexpected experience index row: ' + row.id)
      for (const [key, value] of Object.entries(expected)) { if (key !== 'indexed_at' && row[key] !== value) fail('M1_RECONCILIATION_FAILED', 'experience index differs for ' + row.id + ' column ' + key) }
    }
    const skillDb = stagingDb.prepare('SELECT * FROM skill_index ORDER BY skill_dir').all()
    if (canonicalJson(skillDb) !== canonicalJson(skills.rows)) fail('M1_RECONCILIATION_FAILED', 'skill index differs from legacy skill metadata')
    const aliasDb = stagingDb.prepare('SELECT * FROM aliases ORDER BY namespace, normalized_alias, canonical_id').all()
    // SQLite ORDER BY on text is BINARY (code point) order, not locale order.
    const aliasKey = (row) => [row.namespace, row.normalized_alias, row.canonical_id]
    const aliasExpected = [...aliasData.rows].sort((a, b) => { const ka = aliasKey(a), kb = aliasKey(b); for (let i = 0; i < ka.length; i++) { if (ka[i] < kb[i]) return -1; if (ka[i] > kb[i]) return 1 } return 0 })
    if (canonicalJson(aliasDb) !== canonicalJson(aliasExpected)) fail('M1_RECONCILIATION_FAILED', 'alias cache differs from projected registry')
    const lookups = [
      ['experiences', Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM experience_index').get().n), experiences.rows.length],
      ['skills', Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM skill_index').get().n), skills.rows.length],
      ['l0_objects', Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM l0_objects').get().n), l0Rows.length],
      ['topics', Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM topics').get().n), topicRows.length],
      ['protections', Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM protections').get().n), protectionRows.length],
      ['change_feed', Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM change_feed').get().n), 0],
    ]
    for (const [table, actual, expected] of lookups) if (actual !== expected) fail('M1_RECONCILIATION_FAILED', 'staging table count differs for ' + table, { actual, expected })
    const audit = stagingDb.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action='migrate.import'").get()
    if (Number(audit.n) !== 1) fail('M1_RECONCILIATION_FAILED', 'migration audit record missing or duplicated')
    // Persistent audit must carry the exact sanitized quarantine inventory.
    const auditRow = stagingDb.prepare("SELECT detail_json FROM audit_log WHERE action='migrate.import'").get()
    let auditPersisted
    try { auditPersisted = JSON.parse(auditRow.detail_json) } catch { fail('M1_RECONCILIATION_FAILED', 'migration audit detail is not valid JSON') }
    if (canonicalJson(auditPersisted) !== canonicalJson(importedAuditDetail)) fail('M1_RECONCILIATION_FAILED', 'persistent migration audit differs from the committed import projection')
    if (canonicalJson(auditPersisted.corruptPages) !== canonicalJson(corruptPages)) fail('M1_RECONCILIATION_FAILED', 'persistent migration quarantine inventory differs from scanned pages')
    if (Number(auditPersisted.counts && auditPersisted.counts.pages) !== l0Rows.length || Number(auditPersisted.corruptPages.importedAsValid) !== 0) fail('M1_RECONCILIATION_FAILED', 'migration audit valid/quarantined page counts disagree')
    const quarantinedPaths = new Set(quarantinedPages.map((item) => item.relPath))
    const quarantinedHashes = new Set(quarantinedPages.map((item) => item.expectedHash))
    for (const row of stagingDb.prepare('SELECT id, kind, content_hash, rel_path, status FROM l0_objects').all()) {
      if (row.kind !== 'page' || row.status !== 'present' || quarantinedPaths.has(row.rel_path) || quarantinedHashes.has(row.content_hash)) fail('M1_RECONCILIATION_FAILED', 'an unreadable legacy page leaked into valid l0_objects')
    }
    const outboxExpected = experiences.rows.length + skills.rows.length
    const jobCount = Number(stagingDb.prepare('SELECT COUNT(*) AS n FROM jobs').get().n)
    if (jobCount !== outboxExpected) fail('M1_RECONCILIATION_FAILED', 'search outbox count differs from imported experience/skill rows', { actual: jobCount, expected: outboxExpected })
    for (const row of experiences.rows) if (!stagingDb.prepare('SELECT 1 AS present FROM jobs WHERE idempotency_key=?').get('search.index:experience:' + row.id)) fail('M1_RECONCILIATION_FAILED', 'search outbox missing experience ' + row.id)
    for (const row of skills.rows) if (!stagingDb.prepare('SELECT 1 AS present FROM jobs WHERE idempotency_key=?').get('search.index:skill:' + row.skill_dir)) fail('M1_RECONCILIATION_FAILED', 'search outbox missing skill ' + row.skill_dir)
    const integrity = stagingDb.prepare('PRAGMA integrity_check').all().map((row) => String(row.integrity_check ?? Object.values(row)[0]))
    if (integrity.length !== 1 || integrity[0] !== 'ok') fail('M1_RECONCILIATION_FAILED', 'SQLite integrity_check failed on staging', { integrity })
    const fkViolations = stagingDb.prepare('PRAGMA foreign_key_check').all()
    if (fkViolations.length !== 0) fail('M1_RECONCILIATION_FAILED', 'SQLite foreign_key_check failed on staging', { violations: fkViolations.slice(0, 8) })
    return { ok: true, integrity: 'ok', foreignKeys: 'ok', gam: { ok: verify.ok, nodes: verify.nodes, edges: verify.edges }, rawLog: { nodes: nodeRawRows.length, pointers: pointerRawRows.length }, nodes: nodeRows.length, versions: versionRows.length, topics: topicRows.length, pins: protectionRows.length, experiences: expDb.length, skills: skillDb.length, aliases: aliasDb.length, l0: l0Rows.length, quarantinedPages: quarantinedPages.length, searchOutbox: jobCount, changeFeed: 0 }
  }
}

export default { runM1Migration }
