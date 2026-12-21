/** M3 derived artifact repository. All writes run in the caller's single-writer transaction. */
import crypto from 'node:crypto'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { parseEventPayload, deterministicFactProblem, deterministicEvidenceProblem } from './m2-evidence.js'

const HEX64 = /^[0-9a-f]{64}$/
const KINDS = new Set(['document','report','decision','commit'])
const VERIFY = new Set(['verified','claimed','unknown'])
const STATUSES = new Set(['active','superseded','retracted'])
const PREDICATES = new Set(['produced_by','present_in','verified_by','committed_as','supersedes','decided_in','supported_by','affects','recorded_in','includes'])
const has = (o,k) => Object.prototype.hasOwnProperty.call(o,k)
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const bad = (m, details) => { throw persistenceError(ERROR_CODES.BAD_REQUEST, m, details === undefined ? undefined : { details }) }
const optStr = (v,name) => { if (v === undefined || v === null) return null; if (typeof v !== 'string') bad(name+' must be a string or null'); return v }
const reqStr = (v,name) => { if (typeof v !== 'string' || v.trim()==='') bad(name+' must be a non-empty string'); return v.trim() }
const hashObj = (o) => sha256Hex(canonicalJson(o))
const parseJsonObj = (s) => { try { const v=JSON.parse(s); return plain(v) ? v : {} } catch { return {} } }
const ITEM_FIELDS = ['item_id','item_kind','scope_key','title','locator_path','content_hash','hash_algo','size_bytes','mime','summary','statement','decided_at','authority','commit_sha','repo_locator','subject','origin_thread_id','origin_revision_id','origin_revision_no','origin_evidence_id','origin_source_event_id','origin_source_log_seq','session_id','observed_at','verification','provenance_json','status','supersedes_id','superseded_by','valid_from','valid_to','version_no','revision_hash','created_at','updated_at']
const SNAP_FIELDS = ITEM_FIELDS.filter((x) => !['item_id','created_at','updated_at'].includes(x))
function itemView(row) { if(!row) return null; const o={}; for(const k of ITEM_FIELDS){ if(k==='provenance_json'){o.provenance=parseJsonObj(row[k])} else { const camel=k.replace(/_([a-z])/g,(_,c)=>c.toUpperCase()); o[camel]=row[k] } } return o }

function normalizeItem(input, nowIso) {
  if (!plain(input)) bad('artifact item input must be a plain object')
  const kind = input.itemKind ?? input.kind
  if (!KINDS.has(kind)) bad('itemKind must be document|report|decision|commit')
  const scopeKey = reqStr(input.scopeKey,'scopeKey')
  const title = reqStr(input.title,'title')
  const verification = input.verification ?? 'claimed'
  if (!VERIFY.has(verification)) bad('verification must be verified|claimed|unknown')
  const locatorPath = optStr(input.locatorPath,'locatorPath')
  const contentHash = optStr(input.contentHash,'contentHash')
  if (contentHash !== null && !HEX64.test(contentHash)) bad('contentHash must be lowercase sha256 hex (64)')
  const hashAlgo = input.hashAlgo ?? 'sha256'; if (hashAlgo !== 'sha256') bad('hashAlgo must be sha256')
  const sizeBytes = input.sizeBytes ?? null; if (sizeBytes !== null && (!Number.isInteger(sizeBytes) || sizeBytes < 0)) bad('sizeBytes must be a non-negative integer or null')
  const summary = input.summary ?? ''; if (typeof summary !== 'string' || summary.length > 300) bad('summary must be a string of at most 300 characters')
  const statement = optStr(input.statement,'statement')
  const commitSha = optStr(input.commitSha,'commitSha')
  if (commitSha !== null && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commitSha)) bad('commitSha must be a full lowercase 40/64-hex git sha')
  if (kind === 'commit' && commitSha === null) bad('commit artifacts require commitSha')
  if ((kind === 'document' || kind === 'report') && (locatorPath === null || locatorPath.trim()==='' || contentHash === null)) bad('document/report artifacts require locatorPath and contentHash')
  if (kind === 'decision' && (statement === null || statement.trim()==='')) bad('decision artifacts require statement')
  if (verification === 'verified') {
    if (kind === 'document' || kind === 'report') { if (contentHash === null) bad('verified document/report requires contentHash') }
    if (kind === 'commit' && commitSha === null) bad('verified commit requires commitSha')
  }
  const provenance = input.provenance === undefined ? {} : input.provenance; if (!plain(provenance)) bad('provenance must be a plain object')
  const validFrom = optStr(input.validFrom,'validFrom'), validTo = optStr(input.validTo,'validTo')
  const n = {
    itemKind:kind,scopeKey,title,locatorPath,contentHash,hashAlgo,sizeBytes,
    mime:optStr(input.mime,'mime'),summary,statement,decidedAt:optStr(input.decidedAt,'decidedAt'),authority:optStr(input.authority,'authority'),
    commitSha,repoLocator:optStr(input.repoLocator,'repoLocator'),subject:optStr(input.subject,'subject'),
    originThreadId:optStr(input.originThreadId,'originThreadId'),originRevisionId:optStr(input.originRevisionId,'originRevisionId'),
    originRevisionNo:input.originRevisionNo??null,originEvidenceId:optStr(input.originEvidenceId,'originEvidenceId'),
    originSourceEventId:optStr(input.originSourceEventId,'originSourceEventId'),originSourceLogSeq:input.originSourceLogSeq??null,
    sessionId:optStr(input.sessionId,'sessionId'),observedAt:optStr(input.observedAt,'observedAt'),
    verification,provenance,status:'active',supersedesId:optStr(input.supersedesId,'supersedesId'),supersededBy:null,
    validFrom,validTo,
  }
  if (n.originRevisionNo !== null && (!Number.isInteger(n.originRevisionNo) || n.originRevisionNo < 1)) bad('originRevisionNo must be a positive integer or null')
  if (n.originSourceLogSeq !== null && (!Number.isInteger(n.originSourceLogSeq) || n.originSourceLogSeq < 0)) bad('originSourceLogSeq must be a non-negative integer or null')
  n.revisionHash = hashObj({...n,provenanceText:canonicalJson(n.provenance)})
  return n
}
function itemIdFor(input,n) {
  if (input.itemId !== undefined && input.itemId !== null) return reqStr(input.itemId,'itemId')
  return 'm3i_' + hashObj({kind:n.itemKind,scopeKey:n.scopeKey,locatorPath:n.locatorPath,contentHash:n.contentHash,commitSha:n.commitSha,title:n.title,statement:n.statement,originSourceEventId:n.originSourceEventId}).slice(0,32)
}
function writeFts(db, item) {
  for (const t of ['m3_memory_items_fts','m3_memory_items_fts_ascii']) {
    db.prepare('DELETE FROM '+t+' WHERE item_id=?').run(item.itemId)
    db.prepare('INSERT INTO '+t+'(item_id,title,summary,locator_path,statement) VALUES(?,?,?,?,?)').run(item.itemId,item.title,item.summary,item.locatorPath??'',item.statement??'')
  }
}
function appendVersion(db,item,versionNo,recordedAt){
  db.prepare('INSERT INTO m3_memory_item_versions(item_id,version_no,item_kind,scope_key,title,locator_path,content_hash,hash_algo,size_bytes,mime,summary,statement,decided_at,authority,commit_sha,repo_locator,subject,origin_thread_id,origin_revision_id,origin_revision_no,origin_evidence_id,origin_source_event_id,origin_source_log_seq,session_id,observed_at,verification,provenance_json,status,supersedes_id,superseded_by,valid_from,valid_to,revision_hash,recorded_at) VALUES('+Array(34).fill('?').join(',')+')').run(item.itemId,versionNo,item.itemKind,item.scopeKey,item.title,item.locatorPath,item.contentHash,item.hashAlgo,item.sizeBytes,item.mime,item.summary,item.statement,item.decidedAt,item.authority,item.commitSha,item.repoLocator,item.subject,item.originThreadId,item.originRevisionId,item.originRevisionNo,item.originEvidenceId,item.originSourceEventId,item.originSourceLogSeq,item.sessionId,item.observedAt,item.verification,canonicalJson(item.provenance),item.status,item.supersedesId,item.supersededBy,item.validFrom,item.validTo,item.revisionHash,recordedAt)
}
export function appendM3Audit(db, ctx, action, targetKind, targetId, detail, at) {
  db.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES(?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?)').run('aud_'+crypto.randomUUID(), at, String(ctx.actorKind??'system'), String(ctx.actorId??ctx.actor??'system'), action, targetKind, targetId, null, ctx.requestId??null, ctx.txId??('tx_m3_'+crypto.randomUUID()), canonicalJson(detail??{}))
}
export function applyM3UpsertItem(db,input,ctx={}) {
  const nowIso = ctx.now ? new Date(typeof ctx.now==='function'?ctx.now():ctx.now).toISOString() : new Date().toISOString()
  const n = normalizeItem(input,nowIso)
  let itemId = itemIdFor(input,n)
  if ((input.itemId === undefined || input.itemId === null) && input.originSourceEventId) {
    const src = db.prepare('SELECT item_id FROM m3_memory_items WHERE origin_source_event_id=? AND item_kind=? ORDER BY created_at ASC,item_id ASC LIMIT 1').get(n.originSourceEventId,n.itemKind)
    if (src) { const existing = db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(src.item_id); const view=itemView(existing); const same = view.contentHash===n.contentHash && view.locatorPath===n.locatorPath && view.commitSha===n.commitSha && view.statement===n.statement && view.title===n.title && view.verification===n.verification && view.authority===n.authority && canonicalJson(view.provenance)===canonicalJson(n.provenance) && view.status==='active'; if (same) return { item:view, version:view.versionNo, idempotent:true, created:false }; itemId=src.item_id }
  }
  const existingRow = db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(itemId)
  if (existingRow) {
    const existing=itemView(existingRow)
    const sameContent = existing.revisionHash === n.revisionHash && existing.status==='active' && existing.supersededBy===null
    if (sameContent) return { item:existing, version:existing.versionNo, idempotent:true, created:false }
    // Immutable historical snapshot: append next content revision; never overwrite it.
    const nextNo = existing.versionNo + 1
    const updated = {...n,itemId,versionNo:nextNo,createdAt:existing.createdAt,updatedAt:nowIso}
    db.prepare('UPDATE m3_memory_items SET title=?,locator_path=?,content_hash=?,hash_algo=?,size_bytes=?,mime=?,summary=?,statement=?,decided_at=?,authority=?,commit_sha=?,repo_locator=?,subject=?,origin_thread_id=?,origin_revision_id=?,origin_revision_no=?,origin_evidence_id=?,origin_source_event_id=?,origin_source_log_seq=?,session_id=?,observed_at=?,verification=?,provenance_json=?,status=?,supersedes_id=?,superseded_by=NULL,valid_from=?,valid_to=?,version_no=?,revision_hash=?,updated_at=? WHERE item_id=? AND version_no=?').run(updated.title,updated.locatorPath,updated.contentHash,updated.hashAlgo,updated.sizeBytes,updated.mime,updated.summary,updated.statement,updated.decidedAt,updated.authority,updated.commitSha,updated.repoLocator,updated.subject,updated.originThreadId,updated.originRevisionId,updated.originRevisionNo,updated.originEvidenceId,updated.originSourceEventId,updated.originSourceLogSeq,updated.sessionId,updated.observedAt,updated.verification,canonicalJson(updated.provenance),'active',updated.supersedesId,updated.validFrom,updated.validTo,nextNo,updated.revisionHash,nowIso,itemId,existing.versionNo)
    appendVersion(db,updated,nextNo,nowIso); writeFts(db,updated)
    appendM3Audit(db,ctx,'m3.item.superseded_revision','m3_memory_item',itemId,{versionNo:nextNo,revisionHash:updated.revisionHash},nowIso)
    return {item:updated,version:nextNo,idempotent:false,created:false}
  }
  const inserted={...n,itemId,versionNo:1,createdAt:nowIso,updatedAt:nowIso}
  const vals=ITEM_FIELDS.map((k)=>{ if(k==='provenance_json') return canonicalJson(inserted.provenance); if(k==='updated_at') return nowIso; return inserted[k.replace(/_([a-z])/g,(_,c)=>c.toUpperCase())] ?? null })
  db.prepare('INSERT INTO m3_memory_items('+ITEM_FIELDS.join(',')+') VALUES('+ITEM_FIELDS.map(()=>'?').join(',')+')').run(...vals)
  appendVersion(db,inserted,1,nowIso); writeFts(db,inserted)
  appendM3Audit(db,ctx,'m3.item.upserted','m3_memory_item',itemId,{versionNo:1,revisionHash:inserted.revisionHash,verification:inserted.verification},nowIso)
  return {item:inserted,version:1,idempotent:false,created:true}
}
export function applyM3ChangeStatus(db,input,ctx={}) {
  if(!plain(input)) bad('status input must be plain object')
  const itemId=reqStr(input.itemId,'itemId'); const status=input.status
  if(status!=='retracted' && status!=='superseded') bad('status must be retracted or superseded')
  const nowIso=ctx.now?new Date(typeof ctx.now==='function'?ctx.now():ctx.now).toISOString():new Date().toISOString()
  const existing=itemView(db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(itemId))
  if(!existing) throw persistenceError(ERROR_CODES.BAD_REQUEST,'artifact item not found: '+itemId,{details:{itemId}})
  if(existing.status===status) return {item:existing,idempotent:true}
  if(existing.status!=='active') throw persistenceError(ERROR_CODES.M4_INVALID_TRANSITION,'artifact '+itemId+' is already '+existing.status,{details:{itemId,status:existing.status}})
  const supersededBy=optStr(input.supersededBy,'supersededBy')
  if(status==='superseded' && (supersededBy===null || supersededBy===itemId)) bad('superseding an artifact requires a different supersededBy id')
  if(status==='retracted' && supersededBy!==null) bad('retracted artifacts cannot name supersededBy')
  db.prepare('UPDATE m3_memory_items SET status=?,superseded_by=?,updated_at=? WHERE item_id=? AND version_no=?').run(status,supersededBy,nowIso,itemId,existing.versionNo)
  appendM3Audit(db,ctx,status==='retracted'?'m3.item.retracted':'m3.item.status.superseded','m3_memory_item',itemId,{from:'active',to:status,supersededBy,reason:input.reason??null},nowIso)
  return {item:{...existing,status,supersededBy,updatedAt:nowIso},idempotent:false}
}
export function applyM3SupersedeItem(db,input,ctx={}) {
  if(!plain(input)) bad('supersede input must be plain object')
  const oldId=reqStr(input.itemId,'itemId'); const replacement=input.replacement
  if(!plain(replacement)) bad('supersede requires a replacement item object')
  if(replacement.itemId===oldId) bad('replacement must use a new itemId; the historical item is preserved')
  const nowIso=ctx.now?new Date(typeof ctx.now==='function'?ctx.now():ctx.now).toISOString():new Date().toISOString()
  const old=itemView(db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(oldId)); if(!old) bad('artifact item not found: '+oldId)
  if(old.status==='retracted') throw persistenceError(ERROR_CODES.M4_INVALID_TRANSITION,'cannot supersede a retracted artifact')
  const newId=replacement.itemId??('m3i_'+hashObj({oldId,kind:replacement.itemKind??replacement.kind,title:replacement.title,locatorPath:replacement.locatorPath??null,contentHash:replacement.contentHash??null,commitSha:replacement.commitSha??null,statement:replacement.statement??null}).slice(0,32))
  if(old.status==='superseded' && old.supersededBy===newId) { const existing=itemView(db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(newId)); if(existing&&(existing.verification==='claimed'||existing.verification==='unknown')) return {item:existing,superseded:old,idempotent:true}; }
  const existingNew=db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(newId)
  if(existingNew && existingNew.verification==='verified' && old.status==='superseded' && old.supersededBy===newId) return {item:itemView(existingNew),superseded:old,idempotent:true}
  const norm=normalizeItem(replacement,nowIso)
  if(norm.verification==='verified') { const existingProof=existingNew&&itemView(existingNew).revisionHash===norm.revisionHash; if(!existingProof) bad('a replacement marked verified must be introduced by deterministic evidence extraction; use claimed here and verify via evidence') }
  const result=applyM3UpsertItem(db,{...replacement,itemId:newId,supersedesId:oldId},ctx)
  if(old.status==='active') db.prepare('UPDATE m3_memory_items SET status=?,superseded_by=?,updated_at=? WHERE item_id=? AND version_no=?').run('superseded',newId,nowIso,oldId,old.versionNo)
  if(input.link!==false) applyM3AddLink(db,{linkId:input.linkId,fromKind:'memory_item',fromId:newId,predicate:'supersedes',toKind:'memory_item',toId:oldId,scopeKey:norm.scopeKey,provenance:{reason:input.reason??null,origin:replacement.origin??null}},ctx)
  appendM3Audit(db,ctx,'m3.item.superseded','m3_memory_item',oldId,{supersededBy:newId,title:norm.title,reason:input.reason??null},nowIso)
  const current=itemView(db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(oldId))
  return {item:result.item,superseded:current,idempotent:result.idempotent&&result.created===false}
}
export function applyM3AddLink(db,input,ctx={}) {
  if(!plain(input)) bad('link input must be plain object')
  const nowIso=ctx.now?new Date(typeof ctx.now==='function'?ctx.now():ctx.now).toISOString():new Date().toISOString()
  const fromKind=reqStr(input.fromKind,'fromKind'),fromId=reqStr(input.fromId,'fromId'),predicate=input.predicate,toKind=reqStr(input.toKind,'toKind'),toId=reqStr(input.toId,'toId'),scopeKey=reqStr(input.scopeKey,'scopeKey')
  if(!PREDICATES.has(predicate)) bad('unsupported artifact link predicate')
  const provenance=input.provenance===undefined?{}:input.provenance; if(!plain(provenance)) bad('provenance must be a plain object')
  const existing=db.prepare('SELECT * FROM m3_memory_links WHERE from_kind=? AND from_id=? AND predicate=? AND to_kind=? AND to_id=?').get(fromKind,fromId,predicate,toKind,toId)
  if(existing){ if(existing.scope_key!==scopeKey) throw persistenceError(ERROR_CODES.M4_IDEMPOTENCY_CONFLICT,'link identity exists in a different scope',{details:{linkId:existing.link_id}}); return {link:{...existing,provenance:parseJsonObj(existing.provenance_json)},idempotent:true,created:false} }
  const linkId=input.linkId===undefined||input.linkId===null?('m3l_'+hashObj({fromKind,fromId,predicate,toKind,toId}).slice(0,32)):reqStr(input.linkId,'linkId')
  db.prepare('INSERT INTO m3_memory_links(link_id,from_kind,from_id,predicate,to_kind,to_id,scope_key,provenance_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(linkId,fromKind,fromId,predicate,toKind,toId,scopeKey,canonicalJson(provenance),nowIso)
  return {link:{link_id:linkId,from_kind:fromKind,from_id:fromId,predicate,to_kind:toKind,to_id:toId,scope_key:scopeKey,provenance_json:canonicalJson(provenance),created_at:nowIso,provenance},idempotent:false,created:true}
}
function validatePaging(filter,{max=1000,def=100}={}){
  if(!plain(filter)) bad('query filter must be a plain object')
  const limit=filter.limit??def,offset=filter.offset??0
  if(!Number.isInteger(limit)||limit<1||limit>max) bad('limit must be an integer between 1 and '+max)
  if(!Number.isInteger(offset)||offset<0) bad('offset must be a non-negative integer')
  return {limit,offset}
}
function itemFilter(filter,{requireScope=true}={}){
  if(!plain(filter)) bad('query filter must be a plain object')
  const where=[],params=[]
  if(requireScope){ const s=reqStr(filter.scopeKey,'scopeKey'); where.push('scope_key=?');params.push(s) }
  else if(filter.scopeKey!==undefined&&filter.scopeKey!==null){where.push('scope_key=?');params.push(reqStr(filter.scopeKey,'scopeKey'))}
  if(filter.itemKind!==undefined&&filter.itemKind!==null){if(!KINDS.has(filter.itemKind))bad('invalid itemKind');where.push('item_kind=?');params.push(filter.itemKind)}
  if(filter.status!==undefined&&filter.status!==null){ if(filter.status==='not-retracted'){where.push("status IN ('active','superseded')")} else {if(!STATUSES.has(filter.status))bad('invalid status');where.push('status=?');params.push(filter.status)} } else if(filter.defaultLive!==false){where.push("status='active'")}
  if(filter.verification!==undefined&&filter.verification!==null){if(filter.verification==='verified-only'){where.push("verification='verified'")} else {if(!VERIFY.has(filter.verification))bad('invalid verification');where.push('verification=?');params.push(filter.verification)}} else if(filter.includeClaimed!==true){where.push("verification='verified'")}
  return {where:where.length?' WHERE '+where.join(' AND '):'',params}
}
export function createM3ArtifactRepository(db,ctx={}) {
  if(!db||typeof db.prepare!=='function') bad('SQLite connection required')
  const rd=(filter)=>scanItems(db,filter)
  const repo={
    upsertItem(input){return applyM3UpsertItem(db,input,ctx)},
    addLink(input){return applyM3AddLink(db,input,ctx)},
    supersedeItem(input){return applyM3SupersedeItem(db,input,ctx)},
    retractItem(input){return applyM3ChangeStatus(db,{...plain(input)?input:{},status:'retracted'},ctx)},
    getItem(itemId){reqStr(itemId,'itemId');return itemView(db.prepare('SELECT * FROM m3_memory_items WHERE item_id=?').get(itemId))},
    listByScope(filter){return scanItems(db,filter)},
    listItems(filter){return scanItems(db,filter)},
    listItemVersions(itemId){reqStr(itemId,'itemId');return db.prepare('SELECT * FROM m3_memory_item_versions WHERE item_id=? ORDER BY version_no ASC').all(itemId).map((r)=>({...r,provenance:parseJsonObj(r.provenance_json)}))},
    listLinks(filter={}){return listM3Links(db,filter)},
    searchItems(filter){return searchM3Items(db,filter)},
    consumeEvidenceEvents(options={}){return consumeM3Evidence(db,options,ctx)},
    getCursor(name='main'){const row=db.prepare('SELECT * FROM m3_ingest_cursor WHERE cursor_name=?').get(name);return row?{...row}:{cursor_name:name,last_event_seq:0,updated_at:null}},
    summary(){return summarizeM3(db)},
  }
  return Object.freeze(repo)
}
export function scanItems(db,filter={},opts={}){
  const {limit,offset}=validatePaging(filter,opts)
  const {where,params}=itemFilter(filter,{requireScope:true})
  const total=Number(db.prepare('SELECT COUNT(*) AS n FROM m3_memory_items'+where).get(...params).n)
  const rows=db.prepare('SELECT * FROM m3_memory_items'+where+' ORDER BY updated_at DESC,item_id ASC LIMIT ? OFFSET ?').all(...params,limit,offset)
  return {total,limit,offset,items:rows.map(itemView)}
}
export function listM3Links(db,filter={}){
  const {limit,offset}=validatePaging(filter,{def:1000,max:10000});const where=[],params=[]
  const scopeKey=reqStr(filter.scopeKey,'scopeKey');where.push('scope_key=?');params.push(scopeKey)
  for(const [k,col] of [['fromKind','from_kind'],['fromId','from_id'],['predicate','predicate'],['toKind','to_kind'],['toId','to_id']]){ if(filter[k]!==undefined&&filter[k]!==null){where.push(col+'=?');params.push(reqStr(filter[k],k))} }
  const sql=' WHERE '+where.join(' AND ')
  const total=Number(db.prepare('SELECT COUNT(*) AS n FROM m3_memory_links'+sql).get(...params).n)
  const rows=db.prepare('SELECT link_id,from_kind,from_id,predicate,to_kind,to_id,scope_key,provenance_json,created_at FROM m3_memory_links'+sql+' ORDER BY created_at ASC,link_id ASC LIMIT ? OFFSET ?').all(...params,limit,offset)
  return {total,limit,offset,items:rows.map((r)=>({...r,provenance:parseJsonObj(r.provenance_json)}))}
}
export function searchM3Items(db,filter={}){
  if(!plain(filter)) bad('search filter must be plain object')
  const scopeKey=reqStr(filter.scopeKey,'scopeKey');const q=reqStr(filter.query,'query');const {limit,offset}=validatePaging(filter,{def:20,max:100})
  const itemKind=filter.itemKind??null;if(itemKind!==null&&!KINDS.has(itemKind))bad('invalid itemKind')
  const verification=filter.verification??'verified';if(!VERIFY.has(verification))bad('invalid verification')
  const status=filter.status??'active';if(!STATUSES.has(status))bad('invalid status')
  const base=' FROM m3_memory_items i';const where=['i.scope_key=?','i.verification=?','i.status=?'];const params=[scopeKey,verification,status]
  if(itemKind!==null){where.push('i.item_kind=?');params.push(itemKind)}
  let rows
  const useTrigram=[...q].length>=3
  if(useTrigram){
    const match='"' + q.replace(/"/g,'""') + '"'
    rows=db.prepare('SELECT i.*, bm25(m3_memory_items_fts) AS search_rank FROM m3_memory_items_fts JOIN m3_memory_items i ON i.item_id=m3_memory_items_fts.item_id WHERE m3_memory_items_fts MATCH ? AND '+where.join(' AND ')+' ORDER BY search_rank ASC,i.item_id ASC LIMIT ? OFFSET ?').all(match,...params,limit,offset)
  } else {
    const like='%'+q.replace(/[\\%_]/g,m=>'\\'+m)+'%'
    rows=db.prepare('SELECT i.*, NULL AS search_rank'+base+' WHERE '+where.join(' AND ')+" AND (i.title LIKE ? ESCAPE '\\' OR i.summary LIKE ? ESCAPE '\\' OR COALESCE(i.locator_path,'') LIKE ? ESCAPE '\\' OR COALESCE(i.statement,'') LIKE ? ESCAPE '\\') ORDER BY i.updated_at DESC,i.item_id ASC LIMIT ? OFFSET ?").all(...params,like,like,like,like,limit,offset)
  }
  return {total:null,limit,offset,strategy:useTrigram?'fts5-trigram':'scope-filtered-like',items:rows.map((r)=>{const {search_rank,...rest}=r;return {...itemView(rest),rank:search_rank??null}})}
}
function eventPayload(e){return parseEventPayload({payload_json:e.payload_json})??{}}
function pickHash(...vals){for(const v of vals){if(typeof v==='string'&&/^[0-9a-f]{64}$/.test(v))return v;if(plain(v)){for(const k of ['sha256','contentHash','content_hash','hash','artifactHash','artifact_hash','actual'])if(typeof v[k]==='string'&&/^[0-9a-f]{64}$/.test(v[k]))return v[k]}}return null}
function classifyEvent(e,tick){
  const p=eventPayload(e)
  const loc=String(p.path??p.file??p.filePath??p.file_path??p.locator??p.locatorPath??p.artifact??tick?.locator??'').trim()
  const explicitKind=String(p.artifactKind??p.deliverableKind??p.kind??'').toLowerCase()
  const kindHint=String(e.kind??'').toLowerCase()
  if(kindHint.includes('decision')||['decision_recorded','decision_committed'].includes(kindHint)||String(p.recordType??'').toLowerCase()==='decision') return 'decision'
  if(kindHint==='commit'||kindHint.includes('commit_created')||kindHint.includes('git_commit')||tick?.kind==='commit') return 'commit'
  if(explicitKind==='report'||kindHint.includes('report')||/\.(md|markdown|rst|html?)$/i.test(loc)) return 'report'
  if(['file_write','file_created','file_written','artifact_verified','verification','file_hash','document','artifact','report'].includes(kindHint)||explicitKind==='document'||tick) return 'document'
  return null
}
function makeExtracted(e,kind,tick,verification,nowIso){
  const p=eventPayload(e);const loc=String(p.path??p.file??p.filePath??p.file_path??p.locator??p.locatorPath??p.artifact??tick?.locator??'').trim()||null
  const hash=pickHash(p,tick?.content_hash,tick?.contentHash)
  const commitSha=String(p.commit??p.commitHash??p.commit_hash??p.sha??p.oid??(kind==='commit'?tick?.content_hash??'':'')??'').trim()
  const fullCommit=/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commitSha)?commitSha:null
  if(kind==='document'||kind==='report'){ if(!loc||!hash)return null }
  if(kind==='commit' && !fullCommit)return null
  let title=String(p.title??p.subject??p.summary??'').trim()
  if(!title && kind==='decision') title=String(p.statement??p.decision??'').trim().slice(0,120)
  if(!title && kind==='commit') title=('Commit '+fullCommit.slice(0,12))
  if(!title && loc) title=loc.split(/[\\/]/).pop().slice(0,120)
  if(!title) return null
  const statement=kind==='decision'?String(p.statement??p.decision??p.summary??p.outcome??title):null
  const summary=String(p.summaryNote??'').trim().slice(0,300)
  return {itemKind:kind,scopeKey:String(e.workspace_key??''),title:title.slice(0,400),locatorPath:loc,contentHash:hash,commitSha:fullCommit,statement:statement?.slice(0,8000)??null,summary,decidedAt:p.decidedAt??e.occurred_at??null,authority:String(p.authority??(e.authority==='deterministic'?'deterministic':'model_recorded')),repoLocator:typeof p.repoLocator==='string'?p.repoLocator:null,subject:typeof p.subject==='string'?p.subject:null,sizeBytes:Number.isInteger(p.sizeBytes)&&p.sizeBytes>=0?p.sizeBytes:null,mime:typeof p.mime==='string'?p.mime:null,
    originThreadId:e.thread_id??null,originSourceEventId:e.event_id,originSourceLogSeq:e.log_seq,originEvidenceId:tick?.evidence_id??null,sessionId:typeof p.sessionId==='string'?p.sessionId:null,observedAt:nowIso,verification,provenance:{sourceLogSeq:e.log_seq,sourceKind:e.kind,sourceAuthority:e.authority,evidenceVerification:tick?.verification??null,verifiedByEventId:tick?.verified_by_event_id??null,proof:"M2 deterministic evidence proof or explicit claim"}}
}
export function consumeM3Evidence(db,options={},ctx={}){
  if(!plain(options))bad('consume options must be plain object');const cursorName=reqStr(options.cursorName??'main','cursorName');const batchSize=options.batchSize??500;if(!Number.isInteger(batchSize)||batchSize<1||batchSize>5000)bad('batchSize must be integer 1..5000')
  const hasWork=db.prepare("SELECT 1 AS p FROM sqlite_master WHERE type='table' AND name='work_events'").get();if(!hasWork)throw persistenceError(ERROR_CODES.BAD_REQUEST,'M3 evidence consumption requires an M2 database')
  const nowIso=ctx.now?new Date(typeof ctx.now==='function'?ctx.now():ctx.now).toISOString():new Date().toISOString()
  db.prepare('INSERT OR IGNORE INTO m3_ingest_cursor(cursor_name,last_event_seq,updated_at) VALUES(?,0,?)').run(cursorName,nowIso)
  const cursor=Number(db.prepare('SELECT last_event_seq FROM m3_ingest_cursor WHERE cursor_name=?').get(cursorName).last_event_seq)
  const events=db.prepare('SELECT * FROM work_events WHERE log_seq>? ORDER BY log_seq ASC LIMIT ?').all(cursor,batchSize)
  if(events.length===0)return {cursorName,previousCursor:cursor,nextCursor:cursor,processedEvents:0,upserted:0,verified:0,claimed:0,unknown:0,skipped:0,hasMore:false}
  let high=events[events.length-1].log_seq,upserted=0,verified=0,claimed=0,unknown=0,skipped=0
  const tickFor=(e)=>{
    const refs=db.prepare('SELECT r.* FROM work_evidence_refs r JOIN work_events src ON src.event_id=r.source_event_id LEFT JOIN work_events ver ON ver.event_id=r.verified_by_event_id WHERE r.superseded_by IS NULL AND (src.event_id=? OR r.verified_by_event_id=?)').all(e.event_id,e.event_id)
    const out=[]
    for(const ref of refs){
      let verification='claimed'
      if(ref.verification==='verified'){
        const source=db.prepare('SELECT * FROM work_events WHERE event_id=?').get(ref.source_event_id)
        const verifier=ref.verified_by_event_id?db.prepare('SELECT * FROM work_events WHERE event_id=?').get(ref.verified_by_event_id):null
        const problem=deterministicEvidenceProblem({sourceEvent:source,verifierEvent:verifier,contentHash:ref.content_hash??null})
        if(problem===null)verification='verified'; else if(ref.verification==='verified')verification='claimed'
      } else if(ref.verification==='unknown') verification='unknown'
      else if(ref.verification==='failed') continue
      out.push({...ref,_verification:verification})
    }
    return out
  }
  const doneRefs=new Set()
  for(const e of events){
    const ticks=tickFor(e)
    // Verifier events can reference an evidence row already consumed from its source
    // event. They are proof for that row, never a second claimed deliverable.
    const hadTick=ticks.length>0
    let made=0
    for(const tick of ticks){
      if(doneRefs.has(tick.evidence_id))continue;doneRefs.add(tick.evidence_id)
      const source=tick.source_event_id===e.event_id?e:db.prepare('SELECT * FROM work_events WHERE event_id=?').get(tick.source_event_id)
      if(!source){skipped++;continue}
      const kind=classifyEvent(source,tick);if(!kind){skipped++;continue}
      const input=makeExtracted(source,kind,tick,tick._verification,nowIso);if(!input){skipped++;continue}
      if(tick._verification==='verified'&&deterministicFactProblem(e)&&e.event_id!==source.event_id)continue
      applyM3UpsertItem(db,input,ctx);upserted++;if(tick._verification==='verified')verified++;else if(tick._verification==='unknown')unknown++;else claimed++;made++
    }
    if(!hadTick){
      const kind=classifyEvent(e,null)
      if((kind==='decision'&&String(e.kind).toLowerCase().includes('decision'))||(kind==='commit'&&String(e.kind)==='commit')){ const input=makeExtracted(e,kind,null,'claimed',nowIso); if(input){applyM3UpsertItem(db,input,ctx);upserted++;claimed++} }
      else if(kind==='document'||kind==='report'){
        // A raw model-written file event is a claim only, never verified; require a content hash.
        const input=makeExtracted(e,kind,null,'claimed',nowIso);if(input){applyM3UpsertItem(db,input,ctx);upserted++;claimed++}
      }
    }
  }
  db.prepare('UPDATE m3_ingest_cursor SET last_event_seq=?,updated_at=? WHERE cursor_name=?').run(high,nowIso,cursorName)
  appendM3Audit(db,ctx,'m3.evidence.consumed','m3_cursor',cursorName,{previousCursor:cursor,nextCursor:high,processedEvents:events.length,upserted,verified,claimed,unknown,skipped},nowIso)
  const more=Boolean(db.prepare('SELECT 1 AS p FROM work_events WHERE log_seq>? LIMIT 1').get(high))
  return {cursorName,previousCursor:cursor,nextCursor:high,processedEvents:events.length,upserted,verified,claimed,unknown,skipped,hasMore:more}
}
export function summarizeM3(db){
  const count=(sql,...p)=>Number(db.prepare(sql).get(...p).n)
  const items=count('SELECT COUNT(*) AS n FROM m3_memory_items');const verified=count("SELECT COUNT(*) AS n FROM m3_memory_items WHERE verification='verified' AND status='active'");const claimed=count("SELECT COUNT(*) AS n FROM m3_memory_items WHERE verification='claimed' AND status='active'");const links=count('SELECT COUNT(*) AS n FROM m3_memory_links');const embeddings=count('SELECT COUNT(*) AS n FROM m3_embeddings WHERE status=\'ready\'');const cursor=db.prepare('SELECT MAX(last_event_seq) AS n FROM m3_ingest_cursor').get();
  return {items,verifiedActive:verified,claimedActive:claimed,links,embeddings,cursor:Number(cursor?.n??0)}
}
