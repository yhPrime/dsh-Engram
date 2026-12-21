/** Read-only M3 snapshot: WAL-consistent artifacts/vectors, marked by the same feed waterline as M1/M2. */
import { readStoreState, primaryDbPath } from './paths.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { openReadOnly, configureReadConnection, readSchemaVersion } from './driver.js'
import { assertM3Schema, M3_SCHEMA_VERSION } from './m3-migrations.js'
import { recoverInterruptedRestore } from './backup.js'
import { createM3ArtifactRepository } from './m3-repository.js'
import { createM3VectorRepository } from './m3-vector-repository.js'
function shape(artifacts,vectors){
  return Object.freeze({getItem:(id)=>artifacts.getItem(id),listByScope:(f)=>artifacts.listByScope(f),listItems:(f)=>artifacts.listItems(f),listItemVersions:(id)=>artifacts.listItemVersions(id),listLinks:(f)=>artifacts.listLinks(f),searchItems:(f)=>artifacts.searchItems(f),summary:()=>artifacts.summary(),getEmbeddingState:(f)=>vectors.getEmbeddingState(f),searchExact:(f)=>vectors.searchExact(f)})
}
export function openM3Snapshot(dataDir){
  if(typeof dataDir!=='string'||dataDir.trim()==='')throw persistenceError(ERROR_CODES.BAD_REQUEST,'dataDir is required')
  recoverInterruptedRestore(dataDir)
  const marker=readStoreState(dataDir)
  if(marker.backend!=='sqlite')throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE,'M3 snapshot requires the SQLite backend')
  const dbPath=primaryDbPath(dataDir);let db;let schemaVersion
  try{db=openReadOnly(dbPath);configureReadConnection(db);assertM3Schema(db);schemaVersion=readSchemaVersion(db);if(![M3_SCHEMA_VERSION,5].includes(schemaVersion)||marker.schemaVersion!==schemaVersion)throw persistenceError(ERROR_CODES.STORE_SCHEMA_MISMATCH,'M3 snapshot requires matching marker and migrated database schema v4 (or reviewed v5)',{details:{markerSchemaVersion:marker.schemaVersion,databaseVersion:schemaVersion}})}catch(e){if(db){try{db.close()}catch{}}throw e}
  let closed=false;const requireOpen=()=>{if(closed)throw persistenceError(ERROR_CODES.STORE_READER_BUSY,'M3 snapshot is closed')}
  const capabilities=Object.freeze({artifacts:true,vectors:true,governedMemory:schemaVersion>=5})
  function status(){requireOpen();const seq=Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM change_feed').get().n);return {backend:'sqlite',generation:marker.generation,schemaVersion,capabilities,asOfSeq:seq,dbPath}}
  function withSnapshot(fn){requireOpen();if(typeof fn!=='function')throw persistenceError(ERROR_CODES.BAD_REQUEST,'withSnapshot requires a synchronous callback');db.exec('BEGIN DEFERRED');try{const st=status();const artifact=createM3ArtifactRepository(db,{now:undefined});const vector=createM3VectorRepository(db,{});const snapshot=Object.freeze({backend:'sqlite',generation:marker.generation,schemaVersion:st.schemaVersion,asOfSeq:st.asOfSeq,retrieval:shape(artifact,vector)});const result=fn(snapshot);if(result&&typeof result.then==='function'){try{result.catch(()=>{})}catch{}throw persistenceError(ERROR_CODES.BAD_REQUEST,'withSnapshot callback must be synchronous')}return result}finally{try{db.exec('ROLLBACK')}catch{}}}
  return {status,withSnapshot,close(){if(closed)return;closed=true;try{db.close()}catch{}},_connection:db}
}
