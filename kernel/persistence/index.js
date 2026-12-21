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

// M3 derived artifacts/vectors (v4) and M4 governed memory (v5) stay explicit opt-in.
export { SCHEMA_V4_SQL, M3_SCHEMA_VERSION, M3_MIGRATION_NAME } from './m3-schema.js'
export { migrateM3Database, ensureM3Schema, assertM3Schema, m3SchemaSummary, M3_MIGRATION, M3_MIGRATION_CHECKSUM } from './m3-migrations.js'
export { M3_PERSISTENCE_OPS } from './m3-ops.js'
export { openM3Runtime } from './m3-runtime.js'
export { openM3Snapshot } from './m3-read-index.js'
export { createM3ArtifactRepository } from './m3-repository.js'
export { createM3VectorRepository } from './m3-vector-repository.js'
export { SCHEMA_V5_SQL, M4_SCHEMA_VERSION, M4_MIGRATION_NAME } from './m4-schema.js'
export { migrateM4Database, ensureM4Schema, assertM4Schema, m4SchemaSummary, M4_MIGRATION, M4_MIGRATION_CHECKSUM } from './m4-migrations.js'
export { M4_PERSISTENCE_OPS } from './m4-ops.js'
export { openM4Runtime } from './m4-runtime.js'
export { openM4ReadIndex } from './m4-read-index.js'
export { createM4ReadRepository } from './m4-repository.js'
export { openEngramRuntime, openGovernedRuntime } from './engram-runtime.js'
