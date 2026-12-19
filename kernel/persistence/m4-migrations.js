/** Explicit additive v5 migration for governed memories, rule reviews and pins. */
import crypto from 'node:crypto'
import { sha256Hex } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { migrateDatabase, assertDatabaseSchema, schemaSummary } from './migrations.js'
import { SCHEMA_V5_FULL_SQL, M4_SCHEMA_VERSION, M4_MIGRATION_NAME } from './m4-schema.js'
export { M4_SCHEMA_VERSION, M4_MIGRATION_NAME } from './m4-schema.js'
export const M4_MIGRATION_CHECKSUM = sha256Hex(SCHEMA_V5_FULL_SQL)
export const M4_MIGRATION = Object.freeze({ version: M4_SCHEMA_VERSION, name: M4_MIGRATION_NAME, sql: SCHEMA_V5_FULL_SQL, checksum: M4_MIGRATION_CHECKSUM })
const REQUIRED = Object.freeze(['m4_memories','m4_memory_versions','m4_rules','m4_rule_versions','m4_rule_reviews','m4_rule_findings','m4_rule_confirmations','m4_rule_decisions','m4_pins','m4_candidates','m4_audit_events','m4_usage_events'])
export function m4SchemaSummary(db){const summary=schemaSummary(db);return {...summary,latestVersion:Math.max(M4_SCHEMA_VERSION,summary.schemaVersion),m4Version:summary.applied.find(r=>r.version===M4_SCHEMA_VERSION)?.version??null,m4Name:M4_MIGRATION_NAME,m4Checksum:M4_MIGRATION_CHECKSUM}}
export function assertM4Schema(db){assertDatabaseSchema(db,{strictKnown:true,requiredVersion:M4_SCHEMA_VERSION});const row=db.prepare('SELECT name,checksum FROM schema_migrations WHERE version=?').get(M4_SCHEMA_VERSION);if(!row||row.name!==M4_MIGRATION_NAME||row.checksum!==M4_MIGRATION_CHECKSUM)throw persistenceError(ERROR_CODES.STORE_SCHEMA_CORRUPT,'M4 migration ledger row is missing or does not match this program');for(const name of REQUIRED)if(!db.prepare('SELECT 1 AS present FROM sqlite_master WHERE name=?').get(name))throw persistenceError(ERROR_CODES.STORE_SCHEMA_CORRUPT,'M4 required schema object is missing: '+name);return m4SchemaSummary(db)}
export function migrateM4Database(db,{appliedBy='migration-runner',now,actor='system',actorId=null,reason='m4 runtime open' }={}){if(!db||typeof db.exec!=='function')throw persistenceError(ERROR_CODES.BAD_REQUEST,'database connection required');if(db.isTransaction)throw persistenceError(ERROR_CODES.BAD_REQUEST,'migrateM4Database must not be called inside an open transaction');const result=migrateDatabase(db,{appliedBy,now,targetVersion:M4_SCHEMA_VERSION,audit:{version:M4_SCHEMA_VERSION,actorKind:'migration',actor:String(actor),actorId,action:'m4.migrate',txId:'tx_m4mig_'+crypto.randomUUID(),reason:String(reason),detail:{additive:true,domain:'governed_memory',reason:String(reason)}}});assertM4Schema(db);return {...result,version:M4_SCHEMA_VERSION,name:M4_MIGRATION_NAME,checksum:M4_MIGRATION_CHECKSUM}}
export const ensureM4Schema=migrateM4Database
