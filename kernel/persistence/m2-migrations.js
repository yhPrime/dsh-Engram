/** Explicit, checked M2 migration entry point. */
import { migrateDatabase, assertDatabaseSchema, schemaSummary, KNOWN_MIGRATIONS } from './migrations.js'
import { SCHEMA_V2_SQL, M2_MIGRATION, M2_SCHEMA_VERSION } from './m2-schema.js'
import { ERROR_CODES, persistenceError } from './errors.js'

export { SCHEMA_V2_SQL, M2_MIGRATION, M2_SCHEMA_VERSION }
export const M2_CHECKSUM = M2_MIGRATION.checksum

export function assertM2Schema(db) {
  const result = assertDatabaseSchema(db, { strictKnown: true, requiredVersion: M2_SCHEMA_VERSION })
  const summary = schemaSummary(db)
  const applied = summary.applied.find((row) => row.version === M2_SCHEMA_VERSION)
  if (!applied || applied.name !== M2_MIGRATION.name || applied.checksum !== M2_MIGRATION.checksum) {
    throw persistenceError(ERROR_CODES.SCHEMA_MISMATCH, 'M2 migration metadata is missing or does not match', { details: { expectedChecksum: M2_MIGRATION.checksum, applied: applied || null } })
  }
  return result
}

/**
 * Installs migration version 2 + its audit row in one BEGIN IMMEDIATE transaction.
 * On an empty database, v1 is installed first as its own checked transaction;
 * a v2 failure rolls back every M2 table/index/trigger and its audit row.
 * Repeating on an already-v2 database is a no-op (no second audit).
 */
export function migrateM2Database(db, { appliedBy = 'm2-migration', now, actor = null, actorId = null, actorKind = 'system', requestId = null, reason = 'explicit-m2-migration', txId = null } = {}) {
  const result = migrateDatabase(db, {
    appliedBy, now, targetVersion: M2_SCHEMA_VERSION,
    audit: { version: M2_SCHEMA_VERSION, action: 'm2.migrate', actorKind, actor: actor == null ? appliedBy : actor, actorId: actorId == null ? (actor == null ? appliedBy : actor) : actorId, requestId, reason, txId },
  })
  assertM2Schema(db)
  return { ...result, name: M2_MIGRATION.name, checksum: M2_MIGRATION.checksum, version: M2_SCHEMA_VERSION }
}

export function m2SchemaSummary(db) { return { ...schemaSummary(db), known: KNOWN_MIGRATIONS.map((m) => ({ version: m.version, name: m.name, checksum: m.checksum })) } }
