/** Explicit opt-in v4 derived artifact/vector runtime over the shared single writer. */
import { openWriteActor } from './write-actor.js'
import { createM2Facade } from './m2-runtime.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { readStoreState, writeStoreStateAtomic } from './paths.js'
import { M3_SCHEMA_VERSION } from './m3-schema.js'
function plain(value,name){if(value===null||typeof value!=='object'||Array.isArray(value))throw persistenceError(ERROR_CODES.BAD_REQUEST,name+' requires a plain object');return value}
/** Attach the trusted artifact/vector facade to an already-open writer actor. */
export function attachM3Facade(actor){
  const send=(op,payload,name)=>actor.request({op,payload:payload===undefined?{}:plain(payload,name)})
  const items={upsert(input){return send('m3.item.upsert',input,'upsertItem input')},supersede(input){return send('m3.item.supersede',input,'supersedeItem input')},retract(input){return send('m3.item.retract',input,'retractItem input')},addLink(input){return send('m3.link.add',input,'addLink input')},get(itemId){return send('m3.item.get',{itemId},'getItem')},listByScope(filter){return send('m3.item.list',filter,'listByScope filter')},listItems(filter){return send('m3.item.list',filter,'listItems filter')},listVersions(itemId){return send('m3.item.versions',{itemId},'listItemVersions')},listLinks(filter){return send('m3.link.list',filter,'listLinks filter')},search(filter){return send('m3.item.search',filter,'searchItems filter')},consumeEvidenceEvents(options={}){return send('m3.evidence.consume',options,'consumeEvidenceEvents options')},getCursor(name='main'){return send('m3.cursor.get',{cursorName:name},'getCursor')}}
  const vectors={put(input){return send('m3.vector.put',input,'putVectors input')},deleteForSubject(input){return send('m3.vector.delete',input,'deleteVectorsForSubject input')},searchExact(input){return send('m3.vector.search',input,'searchExact input')},getState(filter={}){return send('m3.indexState.get',filter,'getEmbeddingState filter')},setState(input){return send('m3.indexState.set',input,'setEmbeddingState input')}}
  return Object.freeze({items:Object.freeze(items),artifacts:Object.freeze(items),vectors:Object.freeze(vectors),summary(){return send('m3.summary',{},'summary')}})
}

export async function openM3Runtime(options={}){
 plain(options,'openM3Runtime options')
 const before=readStoreState(options.dataDir)
 if(before.backend!=='sqlite')throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE,'M3 runtime requires an explicitly activated SQLite store marker')
 if(before.schemaVersion>M3_SCHEMA_VERSION)throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW,'store marker schemaVersion is newer than M3 artifacts v4',{details:{markerSchemaVersion:before.schemaVersion,supportedVersion:M3_SCHEMA_VERSION}})
 const actor=await openWriteActor({...options,m2:true,meter:options.meter===true,m3:true})
 try{const marker=readStoreState(options.dataDir);if(marker.backend!=='sqlite')throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE,'store marker changed while opening M3');if(marker.schemaVersion<M3_SCHEMA_VERSION){const stats=await actor.stats();if(stats.schemaVersion!==M3_SCHEMA_VERSION)throw persistenceError(ERROR_CODES.STORE_SCHEMA_MISMATCH,'M3 runtime opened but database schema is not version 4',{details:{schemaVersion:stats.schemaVersion}});writeStoreStateAtomic(options.dataDir,{...marker,schemaVersion:M3_SCHEMA_VERSION});actor.markerUpgradedTo=M3_SCHEMA_VERSION}
  const send=(op,payload,name)=>actor.request({op,payload:payload===undefined?{}:plain(payload,name)})
  const items={upsert(input){return send('m3.item.upsert',input,'upsertItem input')},supersede(input){return send('m3.item.supersede',input,'supersedeItem input')},retract(input){return send('m3.item.retract',input,'retractItem input')},addLink(input){return send('m3.link.add',input,'addLink input')},get(itemId){return send('m3.item.get',{itemId},'getItem')},listByScope(filter){return send('m3.item.list',filter,'listByScope filter')},listItems(filter){return send('m3.item.list',filter,'listItems filter')},listVersions(itemId){return send('m3.item.versions',{itemId},'listItemVersions')},listLinks(filter){return send('m3.link.list',filter,'listLinks filter')},search(filter){return send('m3.item.search',filter,'searchItems filter')},consumeEvidenceEvents(options={}){return send('m3.evidence.consume',options,'consumeEvidenceEvents options')},getCursor(name='main'){return send('m3.cursor.get',{cursorName:name},'getCursor')}}
  const vectors={put(input){return send('m3.vector.put',input,'putVectors input')},deleteForSubject(input){return send('m3.vector.delete',input,'deleteVectorsForSubject input')},searchExact(input){return send('m3.vector.search',input,'searchExact input')},getState(filter={}){return send('m3.indexState.get',filter,'getEmbeddingState filter')},setState(input){return send('m3.indexState.set',input,'setEmbeddingState input')}}
  actor.m2=createM2Facade(actor);actor.m3=attachM3Facade(actor);return actor
 }catch(error){try{await actor.close()}catch{}throw error}
}
export default openM3Runtime
