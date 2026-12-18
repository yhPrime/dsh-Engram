/**
 * Public M1 persistence facade. Domain modules stay independently importable;
 * this barrel only re-exports their supported surface.
 */
export * from './errors.js'
export * from './paths.js'
export * from './driver.js'
export * from './migrations.js'
export * from './gam-repository.js'
export * from './write-actor.js'
export * from './read-index.js'
export * from './l0-store.js'
export * from './backup.js'
export * from './maintenance.js'
// M2 ledger/delivery/binding remains explicit: importing the facade does not install v2.
export { SCHEMA_V2_SQL, M2_MIGRATION, M2_SCHEMA_VERSION } from './m2-schema.js'
export { migrateM2Database, assertM2Schema, m2SchemaSummary, M2_CHECKSUM } from './m2-migrations.js'
export { M2_PERSISTENCE_OPS, M2_OP_NAMES } from './m2-ops.js'
export { openM2ReadIndex } from './m2-read-index.js'
export { createM2Repository, createM2ReadRepository, normalizeContentView } from './m2-repository.js'
export { M2_CODES } from './m2-common.js'
export { openM2Runtime, openRuntime } from './m2-runtime.js'
