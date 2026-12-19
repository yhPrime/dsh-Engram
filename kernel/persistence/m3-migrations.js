/** Explicit additive v4 migration for the derived artifact and vector domain. */
import crypto from 'node:crypto'
import { sha256Hex } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { migrateDatabase, assertDatabaseSchema, schemaSummary } from './migrations.js'
import { SCHEMA_V4_FULL_SQL, M3_SCHEMA_VERSION, M3_MIGRATION_NAME } from './m3-schema.js'
export { M3_SCHEMA_VERSION, M3_MIGRATION_NAME } from './m3-schema.js'
export const M3_MIGRATION_CHECKSUM = sha256Hex(SCHEMA_V4_FULL_SQL)
export const M3_MIGRATION = Object.freeze({ version: M3_SCHEMA_VERSION, name: M3_MIGRATION_NAME, sql: SCHEMA_V4_FULL_SQL, checksum: M3_MIGRATION_CHECKSUM })
const REQUIRED = Object.freeze(['m3_ingest_cursor','m3_memory_items','m3_memory_item_versions','m3_memory_links','m3_memory_items_fts','m3_memory_items_fts_ascii','m3_embeddings','m3_index_state'])
export function meterSchemaSummary(db) { return meterSchemaSummaryShim(db) }
function meterSchemaSummaryShim(db) { return { schemaVersion: schemaSummary(db).schemaVersion } }
export function m3SchemaSummary(db) {
  const summary = schemaSummary(db)
  return { ...summary, latestVersion: Math.max(M3_SCHEMA_VERSION, summary.schemaVersion), m3Version: summary.applied.find((r) => r.version === M3_SCHEMA_VERSION)?.version ?? null, m3Name: M3_MIGRATION_NAME, m3Checksum: M3_MIGRATION_CHECKSUM }
}
export function assertM3Schema(db) {
  assertDatabaseSchema(db, { strictKnown: true, requiredVersion: M3_SCHEMA_VERSION })
  const row = db.prepare('SELECT name, checksum FROM schema_migrations WHERE version=?').get(M3_SCHEMA_VERSION)
  if (!row || row.name !== M3_MIGRATION_NAME || row.checksum !== M3_MIGRATION_CHECKSUM) throw persistenceError(ERROR_CODES.STORE_SCHEMA_CORRUPT, 'M3 migration ledger row is missing or does not match this program')
  for (const name of REQUIRED) {
    if (!db.prepare("SELECT 1 AS present FROM sqlite_master WHERE name=?").get(name)) throw persistenceError(ERROR_CODES.STORE_SCHEMA_CORRUPT, 'M3 required schema object is missing: ' + name)
  }
  return m3SchemaSummary(db)
}
export function migrateM3Database(db, { appliedBy = 'migration-runner', now, actor = 'system', actorId = null, reason = 'm3 artifacts runtime open', auditId = null } = {}) {
  if (!db || typeof db.exec !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'database connection required')
  if (db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'migrateM3Database must not be called inside an open transaction')
  const result = migrateDatabase(db, { appliedBy, now, targetVersion: M3_SCHEMA_VERSION, audit: { version: M3_SCHEMA_VERSION, actorKind: 'migration', actor: String(actor), actorId, action: 'm3.migrate', txId: 'tx_m3mig_' + crypto.randomUUID(), auditId, targetKind: 'store', targetId: 'engram', detail: { additive: true, domain: 'artifacts_retrieval', reason: String(reason) } } })
  assertM3Schema(db)
  return { ...result, version: M3_SCHEMA_VERSION, name: M3_MIGRATION_NAME, checksum: M3_MIGRATION_CHECKSUM }
}
export const ensureM3Schema = migrateM3Database
