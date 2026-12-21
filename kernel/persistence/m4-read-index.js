/** Read-only M4 snapshots. Pre-M4 databases yield an explicit empty view; corrupt or unknown claimed layouts throw. */
import { readStoreState, primaryDbPath } from './paths.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { openReadOnly, configureReadConnection } from './driver.js'
import { assertM4Schema, M4_SCHEMA_VERSION } from './m4-migrations.js'
import { recoverInterruptedRestore } from './backup.js'
import { createM4ReadRepository } from './m4-repository.js'
export { M4_SCHEMA_VERSION, M4_MIGRATION_NAME, M4_MIGRATION_CHECKSUM, M4_MIGRATION } from './m4-migrations.js'
const EMPTY=Object.freeze({getMemory:()=>null,getRule:()=>null,listRules:()=>[],listActiveRules:()=>[],listRuleVersions:()=>[],listReviews:()=>[],listRuleConfirmations:()=>[],listRuleDecisions:()=>[],listDecisions:()=>[],listPins:()=>[],listMemories:()=>[],listLifecycle:()=>[],listAudit:()=>[],listUsage:()=>[],listCandidates:()=>[]})
export function openM4ReadIndex(dataDir){
 if(typeof dataDir!=='string'||dataDir.trim()==='')throw persistenceError(ERROR_CODES.BAD_REQUEST,'dataDir is required')
 recoverInterruptedRestore(dataDir)
 const marker=readStoreState(dataDir);if(marker.backend!=='sqlite')throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE,'M4 read index requires the SQLite backend')
 if(marker.schemaVersion<M4_SCHEMA_VERSION){
  const generation=marker.generation;let closed=false;const ensure=()=>{if(closed)throw persistenceError(ERROR_CODES.STORE_READER_BUSY,'M4 read index is closed')}
  return {status(){ensure();return {backend:'sqlite',generation,schemaVersion:M4_SCHEMA_VERSION,m4Migrated:false,migrated:false,asOfSeq:0}},withSnapshot(fn){ensure();if(typeof fn!=='function')throw persistenceError(ERROR_CODES.BAD_REQUEST,'withSnapshot requires a synchronous callback');const value=fn(Object.freeze({backend:'sqlite',generation,schemaVersion:M4_SCHEMA_VERSION,m4Migrated:false,migrated:false,asOfSeq:0,m4:EMPTY}));if(value&&typeof value.then==='function'){try{value.catch(()=>{})}catch{}throw persistenceError(ERROR_CODES.BAD_REQUEST,'withSnapshot callback must be synchronous')}return value},read:EMPTY,close(){closed=true}}
 }
 let db
 try{db=openReadOnly(primaryDbPath(dataDir));configureReadConnection(db);assertM4Schema(db);if(marker.schemaVersion!==M4_SCHEMA_VERSION)throw persistenceError(ERROR_CODES.STORE_SCHEMA_MISMATCH,'marker schemaVersion does not match supported M4 v5 read layout',{details:{markerSchemaVersion:marker.schemaVersion,databaseVersion:M4_SCHEMA_VERSION}})}catch(e){if(db){try{db.close()}catch{}}throw e}
 let closed=false;const ensure=()=>{if(closed)throw persistenceError(ERROR_CODES.STORE_READER_BUSY,'M4 read index is closed')};const read=createM4ReadRepository(db,{})
 function status(){ensure();return {backend:'sqlite',dbPath:primaryDbPath(dataDir),generation:marker.generation,schemaVersion:M4_SCHEMA_VERSION,m4Migrated:true,migrated:true,asOfSeq:Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM change_feed').get().n)}}
 function withSnapshot(fn){ensure();if(typeof fn!=='function')throw persistenceError(ERROR_CODES.BAD_REQUEST,'withSnapshot requires a synchronous callback');db.exec('BEGIN DEFERRED');try{const st=status();const snap=Object.freeze({backend:'sqlite',generation:marker.generation,schemaVersion:M4_SCHEMA_VERSION,m4Migrated:true,migrated:true,asOfSeq:st.asOfSeq,m4:read});const value=fn(snap);if(value&&typeof value.then==='function'){try{value.catch(()=>{})}catch{}throw persistenceError(ERROR_CODES.BAD_REQUEST,'withSnapshot callback must be synchronous')}return value}finally{try{db.exec('ROLLBACK')}catch{}}}
 return {status,withSnapshot,read,close(){if(closed)return;closed=true;try{db.close()}catch{}},_connection:db}
}
