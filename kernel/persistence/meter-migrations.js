/** Explicit checked M3 migration and validation for the meter ledger. */
import crypto from 'node:crypto'
import { migrateDatabase, assertDatabaseSchema, schemaSummary } from './migrations.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { METER_MIGRATION, METER_SCHEMA_VERSION, METER_MIGRATION_NAME } from './meter-schema.js'

export const METER_CHECKSUM = METER_MIGRATION.checksum

export function assertMeterSchema(db) {
  assertDatabaseSchema(db, { strictKnown: true, requiredVersion: METER_SCHEMA_VERSION })
  const row = db.prepare('SELECT name, checksum FROM schema_migrations WHERE version=?').get(METER_SCHEMA_VERSION)
  if (!row || row.name !== METER_MIGRATION_NAME || row.checksum !== METER_MIGRATION.checksum) {
    throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'meter schema migration row does not match this program', { details: { version: METER_SCHEMA_VERSION } })
  }
  const missing = []
  for (const table of ['meter_tokenizers', 'meter_epochs', 'meter_injection_receipts', 'meter_dispatches', 'meter_dispatch_materials', 'meter_usage_facts', 'meter_usage_reconciliations', 'meter_semantic_invocations']) {
    if (!db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name=?").get(table)) missing.push(table)
  }
  if (missing.length) throw persistenceError(ERROR_CODES.SCHEMA_CORRUPT, 'meter schema is missing required tables: ' + missing.join(', '), { details: { missing } })
  return meterSchemaSummary(db)
}

export function meterSchemaSummary(db) {
  const summary = schemaSummary(db)
  return { ...summary, latestVersion: Math.max(summary.latestVersion, KNOWN_METER_LATEST), meterVersion: METER_SCHEMA_VERSION, meterName: METER_MIGRATION_NAME, meterChecksum: METER_MIGRATION.checksum }
}
const KNOWN_METER_LATEST = METER_SCHEMA_VERSION

/**
 * Apply/validate v1..v3 atomically per migration. Default audit action is m3.migrate.
 * Calling this on an already-v3 database is a validated no-op (no duplicate audit).
 */
export function migrateMeterDatabase(db, { appliedBy = 'migration-runner', now, actor = 'system', actorId = null, reason = 'meter ledger migration', auditId = null } = {}) {
  if (!db || typeof db.exec !== 'function') throw persistenceError(ERROR_CODES.BAD_REQUEST, 'database connection required')
  if (db.isTransaction) throw persistenceError(ERROR_CODES.BAD_REQUEST, 'migrateMeterDatabase must not be called inside an open transaction')
  const result = migrateDatabase(db, {
    appliedBy, now, targetVersion: METER_SCHEMA_VERSION,
    audit: { version: METER_SCHEMA_VERSION, actorKind: 'migration', actor: actor == null ? 'system' : String(actor), actorId: actorId == null ? null : String(actorId), action: 'm3.migrate', reason: String(reason || 'meter ledger migration'), id: auditId || undefined, txId: 'tx_m3mig_' + crypto.randomUUID(), detail: { additive: true, domain: 'meter' } },
  })
  assertMeterSchema(db)
  return { ...result, version: METER_SCHEMA_VERSION, name: METER_MIGRATION_NAME, checksum: METER_MIGRATION.checksum }
}

export const ensureMeterSchema = migrateMeterDatabase
