/** Trusted write-actor operations for the M3 derived artifact and exact-vector domains. */
import crypto from 'node:crypto'
import { createM3ArtifactRepository, summarizeM3, scanItems, listM3Links, searchM3Items } from './m3-repository.js'
import { createM3VectorRepository } from './m3-vector-repository.js'
import { persistenceError, ERROR_CODES } from './errors.js'
const plain=(v)=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const tx=(run)=>({transaction:'immediate',run})
const ctx=(c)=>({...c,actorKind:c.actorKind??'service',actorId:c.actorId??c.actor,now:undefined})
function repo(c){return createM3ArtifactRepository(c.db,ctx(c))}
function vectors(c){return createM3VectorRepository(c.db,ctx(c))}
export const M3_PERSISTENCE_OPS=Object.freeze({
 'm3.item.upsert':tx((c)=>repo(c).upsertItem(c.payload)),
 'm3.item.supersede':tx((c)=>repo(c).supersedeItem(c.payload)),
 'm3.item.retract':tx((c)=>repo(c).retractItem(c.payload)),
 'm3.link.add':tx((c)=>repo(c).addLink(c.payload)),
 'm3.evidence.consume':tx((c)=>repo(c).consumeEvidenceEvents(c.payload)),
 'm3.vector.put':tx((c)=>vectors(c).putVectors(c.payload)),
 'm3.vector.delete':tx((c)=>vectors(c).deleteVectorsForSubject(c.payload)),
 'm3.indexState.set':tx((c)=>vectors(c).setEmbeddingState(c.payload)),
 'm3.item.get':tx((c)=>repo(c).getItem(c.payload.itemId)),
 'm3.item.list':tx((c)=>scanItems(c.db,c.payload)),
 'm3.item.versions':tx((c)=>repo(c).listItemVersions(c.payload.itemId)),
 'm3.item.search':tx((c)=>searchM3Items(c.db,c.payload)),
 'm3.link.list':tx((c)=>listM3Links(c.db,c.payload)),
 'm3.vector.search':tx((c)=>vectors(c).searchExact(c.payload)),
 'm3.indexState.get':tx((c)=>vectors(c).getEmbeddingState(c.payload)),
 'm3.cursor.get':tx((c)=>repo(c).getCursor(c.payload.cursorName)),
 'm3.summary':tx((c)=>summarizeM3(c.db)),
});
