import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openM3Runtime, openM4Runtime, openM3Snapshot, openM4ReadIndex, openM2ReadIndex, readSchemaVersion, openEngramRuntime, openGovernedRuntime } from '../persistence/index.js'
import { computeBaseRulesHash } from '../rules/rule-review-schemas.js'
import { createLifecycleGovernor } from '../m4/lifecycle-governor.js'

const roots=[]
process.on('exit',()=>{for(const d of roots){try{fs.rmSync(d,{recursive:true,force:true})}catch{}}})
function baseDir(){const base=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-engram-m34-'));roots.push(base);const data=path.join(base,'data');fs.mkdirSync(data,{recursive:true});const db=openWriterConnection(path.join(data,'engram.sqlite3'));migrateDatabase(db,{appliedBy:'m34-test',targetVersion:2});db.close();writeStoreStateAtomic(data,{v:1,backend:'sqlite',db:'engram.sqlite3',generation:'g-m34',schemaVersion:2});return {base,data}}
async function cleanup(actor,base){try{await actor.close()}catch{}try{fs.rmSync(base,{recursive:true,force:true})}catch{}}
const hx=(c)=>c.repeat(64)
async function m3base(){const {base,data}=baseDir();const actor=await openM3Runtime({dataDir:data,actor:'m34-test',actorId:'tester'});return {base,data,actor}}

test('M3-01 additive v4 migration, item versions, verified/claimed boundary, scope and FTS/LIKE',async()=>{
 const {base,data,actor}=await m3base();try{
  assert.equal((await actor.stats()).schemaVersion,4)
  const input={itemKind:'report',scopeKey:'workspace:w',title:'Alpha budget 预算',summary:'phase one',locatorPath:'docs/alpha.md',contentHash:hx('a'),verification:'verified'}
  const first=await actor.m3.items.upsert(input);assert.equal(first.created,true);assert.equal(first.version,1);const id=first.item.itemId
  assert.equal((await actor.m3.items.upsert(input)).idempotent,true)
  const changed=await actor.m3.items.upsert({...input,itemId:id,title:'Alpha final migration report',summary:'中文预算 final',contentHash:hx('b')});assert.equal(changed.item.itemId,id);assert.equal(changed.version,2);assert.equal(changed.created,false)
  const versions=await actor.m3.items.listVersions(id);assert.equal(versions.length,2);assert.equal(versions[0].content_hash,hx('a'));assert.equal(versions[1].content_hash,hx('b'))
  const claimed=await actor.m3.items.upsert({itemKind:'report',scopeKey:'workspace:w',title:'Claimed alpha draft',locatorPath:'docs/draft.md',contentHash:hx('c'),verification:'claimed'});assert.equal(claimed.item.verification,'claimed')
  const other=await actor.m3.items.upsert({...input,scopeKey:'workspace:other',locatorPath:'docs/other.md',contentHash:hx('d')})
  const def=await actor.m3.items.listByScope({scopeKey:'workspace:w'});assert.deepEqual(def.items.map(i=>i.itemId),[id]);
  const all=await actor.m3.items.listByScope({scopeKey:'workspace:w',includeClaimed:true});assert.equal(all.total,2)
  assert.equal((await actor.m3.items.search({scopeKey:'workspace:w',query:'Alpha'})).items[0].itemId,id)
  const short=await actor.m3.items.search({scopeKey:'workspace:w',query:'预算'});assert.equal(short.strategy,'scope-filtered-like');assert.equal(short.items[0].itemId,id)
  const linkIn={fromKind:'report',fromId:id,predicate:'present_in',toKind:'path',toId:'docs/alpha.md',scopeKey:'workspace:w',provenance:{by:'m34-test'}}
  const l1=await actor.m3.items.addLink(linkIn);assert.equal(l1.created,true);assert.equal((await actor.m3.items.addLink(linkIn)).idempotent,true)
  await assert.rejects(()=>actor.m3.items.addLink({...linkIn,scopeKey:'workspace:other'}),e=>e.code==='M4_IDEMPOTENCY_CONFLICT')
  assert.equal((await actor.m3.items.listLinks({scopeKey:'workspace:w'})).total,1)
  await assert.rejects(()=>actor.m3.items.addLink({...linkIn,toId:'x',predicate:'evolves_from'}),e=>e.code==='STORE_BAD_REQUEST')
  await assert.rejects(()=>actor.m3.items.upsert({itemKind:'report',scopeKey:'workspace:w',title:'bad hash',locatorPath:'x.md',contentHash:'abc'}),e=>e.code==='STORE_BAD_REQUEST')
  await assert.rejects(()=>actor.m3.items.upsert({itemKind:'decision',scopeKey:'workspace:w',title:'empty decision'}),e=>e.code==='STORE_BAD_REQUEST')
  await actor.close();const ro=openM3Snapshot(data);assert.equal(ro.status().schemaVersion,4);ro.close();const m2r=openM2ReadIndex(data);assert.equal(m2r.status().schemaVersion,4);m2r.close()
 }finally{await cleanup(actor,base)}})
test('M3-EVID-01 explicit consumer materializes real M2 deterministic verified evidence only once, default hides claimed',async()=>{
 const {base,data}=baseDir();let actor
 try{
  actor=await openEngramRuntime({dataDir:data,actor:'m3-evidence-test',actorId:'evid:tester',processEpoch:'mep_m3_evid_one'})
  const WS='C:\\Work\\M3Evidence'
  const view={goal:'完成证据消费验证',constraints:['隔离 SQLite'],plan:['写入报告并核验'],done:[],decisions:[],deliverables:[],blockers:[],next_steps:['消费事件']}
  const started=await actor.m2.startThread({threadId:'th_m3_evid',workspaceKey:WS,title:'真实证据消费',userText:'继续',view,at:'2026-12-19T02:00:00.000Z'})
  const scopeKey=started.thread.workspaceKey
  const REPORT='out/real-ledger-report.md',H=sha256Hex('m3 real evidence bytes')
  const writeEv=await actor.m2.appendEvent({threadId:'th_m3_evid',kind:'file_write',source:'tool',authority:'deterministic',payload:{path:REPORT,sha256:H,title:'真实账本迁移报告',summaryNote:'M2 verified report'},at:'2026-12-19T02:01:00.000Z'})
  const verifyEv=await actor.m2.appendEvent({threadId:'th_m3_evid',kind:'artifact_verified',source:'tool',authority:'deterministic',payload:{artifact:REPORT,artifactHash:H,ok:true},at:'2026-12-19T02:01:00.000Z'})
  const added=await actor.m2.addEvidence({evidenceId:'ev_real_report',threadId:'th_m3_evid',kind:'artifact',sourceEventId:writeEv.event.eventId,locator:REPORT,contentHash:H,verification:'verified',verifiedByEventId:verifyEv.event.eventId,at:'2026-12-19T02:01:00.000Z'})
  assert.equal(added.evidence.verification,'verified')
  const first=await actor.m3.items.consumeEvidenceEvents({cursorName:'real-m2',batchSize:100})
  assert.equal(first.upserted,1,JSON.stringify(first));assert.equal(first.verified,1);assert.equal(first.claimed,0);assert.equal(first.processedEvents,3);assert.equal(first.hasMore,false)
  const live=await actor.m3.items.listByScope({scopeKey});assert.equal(live.total,1);const report=live.items[0];assert.equal(report.itemKind,'report');assert.equal(report.verification,'verified');assert.equal(report.contentHash,H);assert.equal(report.locatorPath,REPORT);assert.equal(report.title,'真实账本迁移报告');assert.equal(report.originSourceEventId,writeEv.event.eventId);assert.equal(report.originEvidenceId,'ev_real_report');assert.equal(report.provenance.evidenceVerification,'verified')
  const cursor1=await actor.m3.items.getCursor('real-m2');assert.equal(cursor1.last_event_seq,first.nextCursor)
  const replay=await actor.m3.items.consumeEvidenceEvents({cursorName:'real-m2',batchSize:100});assert.equal(replay.processedEvents,0);assert.equal(replay.upserted,0);assert.equal(replay.nextCursor,first.nextCursor)
  const draft='out/real-ledger-draft.md',D=sha256Hex('m3 real claimed draft')
  const claimEv=await actor.m2.appendEvent({threadId:'th_m3_evid',kind:'file_write',source:'tool',authority:'deterministic',payload:{path:draft,sha256:D,title:'真实账本草稿'},at:'2026-12-19T02:02:00.000Z'})
  const claim=await actor.m2.addEvidence({evidenceId:'ev_real_draft',threadId:'th_m3_evid',kind:'artifact',sourceEventId:claimEv.event.eventId,locator:draft,contentHash:D,verification:'claimed',at:'2026-12-19T02:02:00.000Z'})
  assert.equal(claim.evidence.verification,'claimed')
  const second=await actor.m3.items.consumeEvidenceEvents({cursorName:'real-m2',batchSize:100});assert.equal(second.upserted,1,JSON.stringify(second));assert.equal(second.claimed,1);assert.equal(second.verified,0)
  assert.equal((await actor.m3.items.listByScope({scopeKey})).total,1)
  const incl=await actor.m3.items.listByScope({scopeKey,includeClaimed:true});assert.equal(incl.total,2);assert.deepEqual(incl.items.map(x=>x.verification).sort(),['claimed','verified'])
  assert.equal((await actor.m3.items.getCursor('real-m2')).last_event_seq,second.nextCursor)
  await actor.close();actor=null
  const ro=openM3Snapshot(data);try{const got=ro.withSnapshot(s=>s.retrieval.searchItems({scopeKey,query:'真实账本迁移报告'}));assert.equal(got.items.length,1);assert.equal(got.items[0].itemId,report.itemId)}finally{ro.close()}
  actor=await openEngramRuntime({dataDir:data,actor:'m3-evidence-reopen',actorId:'evid:tester',processEpoch:'mep_m3_evid_two'})
  assert.equal((await actor.m3.items.listByScope({scopeKey})).total,1);assert.equal((await actor.m3.items.getCursor('real-m2')).last_event_seq,second.nextCursor)
  assert.equal((await actor.m3.items.consumeEvidenceEvents({cursorName:'real-m2',batchSize:100})).processedEvents,0)
 }finally{await cleanup(actor,base)}
})




test('UNIFIED-01 one writer upgrades to v5, exposes m2/meter/m3/m4, and all readers report actual v5 capabilities',async()=>{
 const {base,data}=baseDir();let actor
 try{
  actor=await openEngramRuntime({dataDir:data,actor:'unified-test',actorId:'unified:tester',processEpoch:'mep_unified_one',processContext:{host:'test'}})
  assert.equal(openGovernedRuntime,openEngramRuntime)
  assert.equal((await actor.stats()).schemaVersion,5)
  assert.equal(readStoreStateForTest(data).schemaVersion,5)
  for(const name of ['appendEvent','createThread','startThread','reserveDelivery','applyBinding'])assert.equal(typeof actor.m2[name],'function')
  assert.equal(actor.meter.ready,true);assert.equal(actor.meter.processEpoch,'mep_unified_one');assert.equal(typeof actor.meter.summary,'function');assert.equal(typeof actor.meter.getReceipt,'function')
  assert.equal(typeof actor.m3.items.upsert,'function');assert.equal(typeof actor.m3.vectors.searchExact,'function');assert.equal(typeof actor.m4.rule.createPending,'function');assert.equal(typeof actor.m4.read.listActiveRules,'function');assert.equal(typeof actor.m4.candidates.nominate,'function')
  // Every facade uses the same already-open single writer; no second open.
  const item=await actor.m3.items.upsert({itemKind:'report',scopeKey:'workspace:w',title:'Unified runtime alpha report',summary:'single writer',locatorPath:'docs/unified.md',contentHash:hx('e'),verification:'verified'});assert.equal(item.created,true)
  const pending=await actor.m4.rule.createPending({originalText:'规则U：回答先给出结论。',scope:{kind:'workspace',key:'workspace:w'},origin:'user_manual',authority:'user',createdBy:'user:u1',sourceRefs:['unified:1']});assert.equal(pending.activationState,'pending_review')
  const ms=await actor.meter.summary();assert.equal(typeof ms,'object')
  await actor.close();actor=null
  const ro2=openM2ReadIndex(data);try{assert.equal(ro2.status().schemaVersion,5);const old=ro2.withSnapshot((snap)=>({version:snap.schemaVersion,hasLedger:typeof snap.ledger.listThreads==='function',hasM2Alias:snap.m2===snap.ledger}));assert.deepEqual(old,{version:5,hasLedger:true,hasM2Alias:true})}finally{ro2.close()}
  const ro3=openM3Snapshot(data);try{assert.equal(ro3.status().schemaVersion,5);assert.deepEqual(ro3.status().capabilities,{artifacts:true,vectors:true,governedMemory:true});const found=ro3.withSnapshot((snap)=>({version:snap.schemaVersion,items:snap.retrieval.searchItems({scopeKey:'workspace:w',query:'alpha'}).items.map(i=>i.itemId),exact:typeof snap.retrieval.searchExact,embeddingState:typeof snap.retrieval.getEmbeddingState}));assert.equal(found.version,5);assert.deepEqual(found.items,[item.item.itemId]);assert.equal(found.exact,'function');assert.equal(found.embeddingState,'function')}finally{ro3.close()}
  const ro4=openM4ReadIndex(data);try{assert.equal(ro4.status().schemaVersion,5);assert.equal(ro4.status().m4Migrated,true);const rules=ro4.withSnapshot((snap)=>snap.m4.listRules({}));assert.ok(rules.length>=1||rules.items?.length>=1,JSON.stringify(rules).slice(0,200))}finally{ro4.close()}
  // A second process epoch reopens the same migrated store without downgrade or data loss.
  actor=await openEngramRuntime({dataDir:data,actor:'unified-test',actorId:'unified:tester',processEpoch:'mep_unified_two'})
  assert.equal((await actor.stats()).schemaVersion,5);assert.equal(readStoreStateForTest(data).schemaVersion,5);assert.equal((await actor.m3.items.listByScope({scopeKey:'workspace:w'})).total,1);assert.equal((await actor.m4.read.getRule(pending.ruleId)).ruleId,pending.ruleId)
  const receipt=await actor.meter.getReceipt('mtr_missing_unified');assert.equal(receipt,null)
 }finally{await cleanup(actor,base)}
})
function readStoreStateForTest(data){return JSON.parse(fs.readFileSync(path.join(data,'engram-store.json'),'utf8'))}

// ---- M4 nomination normalized-key regressions (real temporary SQLite) ----
import { DatabaseSync } from 'node:sqlite'
import { canonicalJson, sha256Hex } from '../event/event-log.js'

const FIXED_POLICY={version:'norm-test-policy',autoPinKinds:['preference'],maxAutoPinsPerSessionHour:20,maxAutoPinsPerTurn:5}
function nominateArgs(callId,text,turnId='turn-norm'){
 const args={kind:'preference',text,reason:'stable preference for normalized-key regression'}
 return {version:1,sourceToolCallId:callId,rawArgs:args,rawArgsHash:sha256Hex(canonicalJson(args)),sessionId:'sess-norm',turnId,workspaceKey:'workspace:w',mode:'on',actorKind:'model',actorId:'model:'+callId,policy:FIXED_POLICY,validation:{decision:'auto_pin',normalized:{kind:'preference',text,reason:args.reason,scope:{kind:'workspace',key:'workspace:w'},sourceRefs:['user:1']}}}
}

test('M4-NOM-NORM persisted NFKC/whitespace/case key: repeated nomination from distinct calls is duplicate_noop and never re-pins',async()=>{
 const {base,data}=baseDir();const actor=await openM4Runtime({dataDir:data,actor:'m34-test',actorId:'tester'});try{
  const a='用户偏好：所有代码审阅意见都先按严重级别排序。'
  const first=await actor.m4.candidates.nominate(nominateArgs('call-norm-1',a));assert.equal(first.outcome,'auto_pinned');assert.equal(first.pinned,true);assert.match(first.memoryId,/^m4m_/)
  const replay=await actor.m4.candidates.nominate(nominateArgs('call-norm-1',a));assert.equal(replay.idempotent,true);assert.equal(replay.memoryId,first.memoryId)
  for(const [i,variant] of ['  '+a+'  ','\t'+a+'\n'].entries()){
   const dup=await actor.m4.candidates.nominate(nominateArgs('call-norm-dup-'+(i+1),variant));assert.equal(dup.outcome,'duplicate_noop',JSON.stringify(dup));assert.equal(dup.pinned,false);assert.equal(dup.memoryId,first.memoryId);assert.equal(dup.duplicateOf,first.memoryId)
  }
  // NFKC fullwidth/ideographic space + lowercase normalization, no Chinese punctuation-only special case.
  const b='用户偏好：Review  CODE　按严重级别。'
  const firstB=await actor.m4.candidates.nominate(nominateArgs('call-norm-b1',b));assert.equal(firstB.outcome,'auto_pinned')
  const dupB=await actor.m4.candidates.nominate(nominateArgs('call-norm-b2',' 用户偏好:review code 按严重级别。 '));assert.equal(dupB.outcome,'duplicate_noop',JSON.stringify(dupB));assert.equal(dupB.memoryId,firstB.memoryId);assert.notEqual(firstB.memoryId,first.memoryId)
  const mem=await actor.m4.read.listMemories({kind:'preference'});assert.equal(mem.length,2);const pins=(await actor.m4.read.listPins({})).filter(p=>p.active);assert.equal(pins.length,2);assert.deepEqual(pins.map(p=>p.memoryId).sort(),[first.memoryId,firstB.memoryId].sort())
  const cs=await actor.m4.read.listCandidates({sessionId:'sess-norm'});assert.equal(cs.filter(c=>c.outcome==='auto_pinned').length,2);assert.equal(cs.filter(c=>c.outcome==='duplicate_noop').length,3)
  // New persisted hash is the canonical key (not the raw trimmed hash that caused the bug).
  const raw=new DatabaseSync(path.join(data,'engram.sqlite3'));try{const rows=raw.prepare('SELECT text,normalized_text_hash FROM m4_memory_versions WHERE memory_id=?').all(first.memoryId);assert.equal(rows.length,1);assert.match(rows[0].normalized_text_hash,/^[0-9a-f]{64}$/);assert.notEqual(rows[0].normalized_text_hash,sha256Hex(rows[0].text))}finally{raw.close()}
 }finally{await cleanup(actor,base)}})

test('M4-NOM-RELEASED normalized-key lookup blocks re-pin after release across versions and legacy NULL rows',async()=>{
 const {base,data}=baseDir();const actor=await openM4Runtime({dataDir:data,actor:'m34-test',actorId:'tester'});try{
  const original='用户偏好：所有代码审阅意见都先按严重级别排序。'
  const first=await actor.m4.candidates.nominate(nominateArgs('call-rel-1',original));assert.equal(first.outcome,'auto_pinned');assert.equal(first.pinned,true)
  const dbPath=path.join(data,'engram.sqlite3');const raw=new DatabaseSync(dbPath);try{
   raw.exec('PRAGMA busy_timeout=5000')
   // Trusted user-release fixture: append-only versions stay untouched; only the pin projection records release.
   const pin=raw.prepare('UPDATE m4_pins SET active=0,released_at=?,released_by=?,release_reason=?,release_via=? WHERE memory_id=?').run('2026-12-19T05:00:00.000Z','user:u1','user unpin','user_unpin_confirm',first.memoryId);assert.equal(Number(pin.changes),1)
  }finally{raw.close()}
  // Released takes precedence over duplicate_noop even while the original memory remains live.
  const blocked=await actor.m4.candidates.nominate(nominateArgs('call-rel-2','  用户偏好:所有代码审阅意见都先按严重级别排序。 '));assert.equal(blocked.outcome,'rejected',JSON.stringify(blocked));assert.equal(blocked.pinned,false);assert.equal(blocked.rejectCode,'M4_NOMINATION_RELEASED_BY_USER');assert.equal(blocked.memoryId,null);assert.equal(blocked.duplicateOf,first.memoryId)
  // Later immutable revision carrying legacy NULL key (different text from v1): read-only NFKC fallback must still see the released memory across versions.
  const raw2=new DatabaseSync(dbPath);try{
   raw2.exec('PRAGMA busy_timeout=5000')
   const later='用户偏好：Review  CODE　按严重级别。';const rev2='m4mv_legacy_'+crypto.randomUUID();raw2.prepare('INSERT INTO m4_memory_versions(version_id,memory_id,revision,text,content_hash,normalized_text_hash,authority,origin,created_by,created_via,source_refs_json,metadata_json,created_at) VALUES(?,?,?,?,?,NULL,?,?,?,?,?,?,?)').run(rev2,first.memoryId,2,later,sha256Hex(later),'user','user_manual','user:u1','user_edit','[]','{}','2026-12-19T05:00:01.000Z')
   raw2.prepare('UPDATE m4_memories SET current_version_no=2,updated_at=? WHERE memory_id=?').run('2026-12-19T05:00:01.000Z',first.memoryId)
  }finally{raw2.close()}
  const blockedLegacy=await actor.m4.candidates.nominate(nominateArgs('call-rel-3',' 用户偏好:review code 按严重级别。 ', 'turn-rel-2'));assert.equal(blockedLegacy.outcome,'rejected',JSON.stringify(blockedLegacy));assert.equal(blockedLegacy.pinned,false);assert.equal(blockedLegacy.rejectCode,'M4_NOMINATION_RELEASED_BY_USER');assert.equal(blockedLegacy.memoryId,null);assert.equal(blockedLegacy.duplicateOf,first.memoryId)
  const mem=await actor.m4.read.listMemories({});assert.equal(mem.length,1);assert.equal(mem[0].currentVersionNo,2);const pins=await actor.m4.read.listPins({});assert.equal(pins.length,1);assert.equal(pins[0].active,false);assert.equal(pins[0].releaseVia,'user_unpin_confirm');assert.equal((await actor.m4.read.listCandidates({sessionId:'sess-norm'})).filter(c=>c.outcome==='auto_pinned').length,1)
 }finally{await cleanup(actor,base)}})

test('M3-02 exact vector baseline, stale content hash exclusion, model/dim isolation and read snapshot',async()=>{
 const {base,data,actor}=await m3base();try{
  const mk=(loc,hash,scope='workspace:w')=>({itemKind:'report',scopeKey:scope,title:'Vector fixture '+loc,locatorPath:loc,contentHash:hash,verification:'verified'})
  const a=(await actor.m3.items.upsert(mk('docs/a.md',hx('a')))).item,a2=(await actor.m3.items.upsert(mk('docs/a2.md',hx('b')))).item,other=(await actor.m3.items.upsert(mk('docs/o.md',hx('c'),'workspace:other'))).item
  const model={modelId:'m34-mini',modelVersion:'v1',dim:2}
  const put=await actor.m3.vectors.put({...model,vectors:[{subjectId:a.itemId,scopeKey:a.scopeKey,contentHash:a.contentHash,vector:[1,0]},{subjectId:a2.itemId,scopeKey:a2.scopeKey,contentHash:a2.contentHash,vector:[0,1]},{subjectId:other.itemId,scopeKey:other.scopeKey,contentHash:other.contentHash,vector:[1,0]}]});assert.equal(put.written,3)
  let found=await actor.m3.vectors.searchExact({...model,scopeKey:'workspace:w',queryVector:[1,0],topK:10});assert.equal(found.strategy,'exact-vector');assert.equal(found.items[0].subjectId,a.itemId);assert.ok(found.items[0].score>0.999);assert.equal('statement' in found.items[0],false)
  assert.equal((await actor.m3.vectors.searchExact({...model,scopeKey:'workspace:w',queryVector:[0,1],topK:10})).items[0].subjectId,a2.itemId)
  const newer=await actor.m3.items.upsert({...mk('docs/a.md',hx('d')),itemId:a.itemId});assert.equal(newer.item.itemId,a.itemId);assert.equal(newer.version,2)
  found=await actor.m3.vectors.searchExact({...model,scopeKey:'workspace:w',queryVector:[1,0],topK:10});assert.ok(found.items.every(i=>i.subjectId!==a.itemId&&i.contentHash!==hx('a')))
  assert.equal((await actor.m3.vectors.searchExact({...model,modelVersion:'v2',scopeKey:'workspace:w',queryVector:[1,0],topK:10})).total,0)
  assert.equal((await actor.m3.vectors.searchExact({...model,dim:3,scopeKey:'workspace:w',queryVector:[1,0,0],topK:10})).total,0)
  await assert.rejects(()=>actor.m3.vectors.searchExact({...model,dim:3,scopeKey:'workspace:w',queryVector:[1,0],topK:10}))
  await actor.m3.vectors.put({...model,vectors:[{subjectId:a.itemId,scopeKey:a.scopeKey,contentHash:hx('d'),vector:[1,0]}]})
  await actor.m3.vectors.setState({...model,status:'ready'});const state=await actor.m3.vectors.getState(model);assert.equal(state.status,'ready')
  found=await actor.m3.vectors.searchExact({...model,scopeKey:'workspace:w',queryVector:[1,0],topK:10});assert.equal(found.items[0].subjectId,a.itemId);assert.ok(found.items[0].score>0.999);assert.equal(found.state,'ready')
  const snap=openM3Snapshot(data);try{assert.equal(snap.status().schemaVersion,4);const s=await snap.withSnapshot((r)=>r.retrieval);assert.ok(s)}finally{await snap.close()}
  const del=await actor.m3.vectors.deleteForSubject({subjectId:a.itemId,...{modelId:'m34-mini',modelVersion:'v1'}});assert.equal(del.deleted,1)
  assert.ok((await actor.m3.vectors.searchExact({...model,scopeKey:'workspace:w',queryVector:[1,0],topK:10})).items.every(i=>i.subjectId!==a.itemId))
 }finally{await cleanup(actor,base)}})

function lifeNomArgs(callId,text,kind='fact',{scopeKind='workspace',scopeKey='workspace:w',autoPinKinds=['preference']}={}){
 const args={kind,text,reason:'lifecycle integration fixture'}
 return {version:1,sourceToolCallId:callId,rawArgs:args,rawArgsHash:sha256Hex(canonicalJson(args)),sessionId:'sess-life',turnId:'turn-life',workspaceKey:'workspace:w',mode:'on',actorKind:'model',actorId:'model:'+callId,policy:{version:'life-fixture-v1',autoPinKinds,maxAutoPinsPerSessionHour:20,maxAutoPinsPerTurn:5},validation:{decision:'auto_pin',normalized:{kind,text,reason:args.reason,scope:{kind:scopeKind,key:scopeKey},sourceRefs:['user:1']}}}
}
function directRun(runId,mode,asOf,extra={}){return {runId,policyVersion:extra.policyVersion??'life-direct-v1',policyHash:extra.policyHash??hx('a'),mode,requestedMode:mode,asOf,scopes:extra.scopes??[],policy:{version:extra.policyVersion??'life-direct-v1',criteria:{}},actorKind:'governor',actorId:'governor:direct',coverage:{mode:'complete',source:'test',heatEvidenceUsable:true},counts:{proposals:1,applied:0},warnings:[],decisions:extra.decisions??[],events:[],audits:[],report:{ok:true,runId}}}
const lifeHiddenDecision=(memoryId,asOf)=>({memoryId,action:'hide',applied:true,criterion:'low_heat',reason:'low heat',before:{temperature:'cold',visibility:'visible',hiddenReason:null,autoHidden:false,duplicateOf:null},derived:{temperature:'cold',visibility:'hidden',reason:'low_heat_archived',computedAt:asOf,details:{hiddenReason:'low_heat_archived',autoHidden:true,duplicateOf:null,heatScore:0}}})

test('M4-LIFE-01 lifecycle governor over real SQLite: shadow/gray/on, pin/rule protection, restore/negate/rollback, feedback and restart',async()=>{
 const {base,data}=baseDir();let actor=null
 try{
  actor=await openEngramRuntime({dataDir:data,actor:'life-test',actorId:'life:tester',processEpoch:'mep_life_one'})
  for(const name of ['snapshot','applyRun','restore','userNegate','rollback','recordFeedback'])assert.equal(typeof actor.m4.lifecycle[name],'function')
  const a=(await actor.m4.candidates.nominate(lifeNomArgs('life-call-a','lifecycle ordinary alpha text'))).memoryId
  const b=(await actor.m4.candidates.nominate(lifeNomArgs('life-call-b','lifecycle ordinary beta text','fact',{scopeKey:'workspace:other'}))).memoryId
  const u=(await actor.m4.candidates.nominate(lifeNomArgs('life-call-u','lifecycle ordinary user-scope text','fact',{scopeKind:'user',scopeKey:'user'}))).memoryId
  const pinnedRes=await actor.m4.candidates.nominate(lifeNomArgs('life-call-p','lifecycle pinned preference text','preference'))
  assert.equal(pinnedRes.pinned,true);const p=pinnedRes.memoryId
  const pending=await actor.m4.rule.createPending({originalText:'规则：生命周期治理不得修改有效规则。',scope:{kind:'workspace',key:'workspace:w'},origin:'user_manual',authority:'user',createdBy:'user:life'});const rid=pending.ruleId
  assert.ok(a&&b&&u&&p&&rid)
  const NOW=Date.now()+60000;const asOf=new Date(NOW).toISOString();const gov=createLifecycleGovernor({store:actor.m4.lifecycle,clock:()=>NOW,actorId:'test-governor'})
  // shadow persists proposals/report only.
  const shadow=await gov.runOnce({mode:'shadow',runId:'life-shadow-1',asOf,signals:{coverage:'complete',byMemory:{}}})
  assert.equal(shadow.idempotent,false);assert.equal(shadow.persisted,true);assert.equal(shadow.shadow,true);assert.ok(shadow.counts.proposals>=3);assert.equal(shadow.counts.applied,0)
  assert.ok(shadow.decisions.some(d=>d.memoryId===p&&d.skipReason==='pin_immune_skip'))
  assert.equal(shadow.decisions.some(d=>d.memoryId===rid),false)
  let snap=await actor.m4.lifecycle.snapshot();assert.equal(snap.derived.length,0);assert.equal(snap.activePins.length,1)
  const replayShadow=await gov.runOnce({mode:'shadow',runId:'life-shadow-1',asOf,signals:{coverage:'complete',byMemory:{}}});assert.equal(replayShadow.idempotent,true);assert.equal(replayShadow.replayed,true);assert.equal(replayShadow.runId,'life-shadow-1')
  await assert.rejects(()=>gov.runOnce({mode:'on',runId:'life-shadow-1',asOf,signals:{coverage:'complete',byMemory:{}}}),e=>e.code==='M4_IDEMPOTENCY_CONFLICT')
  // gray only applies workspace:other; workspace:w and user scope stay untouched.
  const gray=await gov.runOnce({mode:'gray',scopes:['workspace:other'],runId:'life-gray-1',asOf,signals:{coverage:'complete',byMemory:{}}});assert.equal(gray.idempotent,false);assert.ok(gray.counts.applied>=1)
  snap=await actor.m4.lifecycle.snapshot();let dr=Object.fromEntries(snap.derived.map(d=>[d.memoryId,d]));assert.equal(dr[a],undefined);assert.equal(dr[u],undefined);assert.equal(dr[p],undefined);assert.equal(dr[rid],undefined);assert.equal(dr[b].visibility,'hidden');assert.equal(dr[b].details.autoHidden,true);assert.equal((await actor.m4.read.getDerived(b)).visibility,'hidden')
  // on hides all ordinary unpinned eligible scopes (a,b,u); pinned and rule stay protected.
  const on=await gov.runOnce({mode:'on',runId:'life-on-1',asOf,signals:{coverage:'complete',byMemory:{}}});assert.equal(on.idempotent,false);assert.equal(on.counts.applied>=2,true)
  snap=await actor.m4.lifecycle.snapshot();dr=Object.fromEntries(snap.derived.map(d=>[d.memoryId,d]));assert.equal(dr[a].visibility,'hidden');assert.equal(dr[b].visibility,'hidden');assert.equal(dr[u].visibility,'hidden');assert.equal(dr[p],undefined);assert.equal(dr[rid],undefined)
  let mems=await actor.m4.read.listMemories({});let ml=Array.isArray(mems)?mems:mems.items;assert.equal(ml.find(m=>m.memoryId===a).state,'live');assert.equal(ml.find(m=>m.memoryId===rid).kind,'rule')
  // rollback restores only autoHidden rows, never rule/pin/explicitly negated ones.
  const ne=await gov.negateByUser({memoryId:u,userId:'u1',requestId:'life-neg-1',expectedVersionNo:1,reason:'explicit user negation'});assert.equal(ne.negated,true)
  const rb=await gov.rollback({toMode:'shadow',runId:'life-rollback-1',requestId:'life-rb-req-1',userId:'u1'});assert.equal(rb.ok,true);assert.equal(rb.restoredCount,2);assert.deepEqual(rb.restoredIds.slice().sort(),[a,b].sort())
  snap=await actor.m4.lifecycle.snapshot();dr=Object.fromEntries(snap.derived.map(d=>[d.memoryId,d]));assert.equal(dr[a].visibility,'visible');assert.equal(dr[a].temperature,'warm');assert.equal(dr[b].visibility,'visible');assert.equal(dr[u].visibility,'hidden');assert.equal(dr[u].details.negatedByUser,true);assert.equal(snap.activePins.length,1);assert.equal(snap.activePins[0].memoryId,p)
  // explicit user restore on the negated memory is warm/visible and idempotent per request.
  const re=await gov.restore({memoryId:u,userId:'u1',requestId:'life-restore-1',reason:'user decided to restore'});assert.equal(re.restored,true);assert.equal(re.idempotent,false);assert.equal((await actor.m4.read.getDerived(u)).visibility,'visible')
  const re2=await actor.m4.lifecycle.restore({memoryId:u,userId:'u1',requestId:'life-restore-1',confirm:true,reason:'user decided to restore',at:asOf});assert.equal(re2.idempotent,true)
  // Feedback has independent audit ledger and never changes visibility/pins.
  const beforeSnap=await actor.m4.lifecycle.snapshot();const fb1=await gov.recordUserFeedback({memoryId:a,userId:'u1',kind:'use',sourceRef:'turn:life'});assert.equal(fb1.ok,true);assert.match(fb1.signal.signalId,/^m4sig_/)
  const fb2=await gov.recordModelFeedback({memoryId:b,kind:'incorrect',sourceRef:'model:note'});assert.equal(fb2.signal.actorKind,'model')
  const afterSnap=await actor.m4.lifecycle.snapshot();assert.equal(afterSnap.derived.length,beforeSnap.derived.length);assert.equal(afterSnap.feedbackEvents.length,2);assert.deepEqual(afterSnap.activePins,beforeSnap.activePins)
  const fbs=await actor.m4.read.feedbackEvents({memoryId:a});assert.equal(fbs.length,1);assert.equal(fbs[0].targetKind,'m4_memory');assert.equal(fbs[0].detail.signalId,fb1.signal.signalId);assert.equal(fbs[0].detail.kind,'use')
  // restart: unified runtime can reopen the same DB with fresh epoch; derived and feedback remain.
  await actor.close();actor=null
  actor=await openEngramRuntime({dataDir:data,actor:'life-test',actorId:'life:tester',processEpoch:'mep_life_two'})
  snap=await actor.m4.lifecycle.snapshot();dr=Object.fromEntries(snap.derived.map(d=>[d.memoryId,d]));assert.equal(dr[a].visibility,'visible');assert.equal(dr[b].visibility,'visible');assert.equal(dr[u].visibility,'visible');assert.equal(snap.feedbackEvents.length,2);assert.equal((await actor.m4.read.listDerived({})).length,3)
 }finally{if(actor)await cleanup(actor,base);else fs.rmSync(base,{recursive:true,force:true})}
})


test('M4-LIFE-02 lifecycle persistence negative controls, atomic rollback, idempotency, feedback conflict and immutable audit',async()=>{
 const {base,data}=baseDir();let actor=null
 try{
  actor=await openEngramRuntime({dataDir:data,actor:'life-neg-test',actorId:'life:neg',processEpoch:'mep_life_neg'})
  const a=(await actor.m4.candidates.nominate(lifeNomArgs('neg-call-a','negative-control ordinary alpha'))).memoryId
  const c=(await actor.m4.candidates.nominate(lifeNomArgs('neg-call-c','negative-control ordinary gamma'))).memoryId
  const u=(await actor.m4.candidates.nominate(lifeNomArgs('neg-call-u','negative-control user scope','fact',{scopeKind:'user',scopeKey:'user'}))).memoryId
  const p=(await actor.m4.candidates.nominate(lifeNomArgs('neg-call-p','negative-control pinned preference','preference'))).memoryId
  const r=(await actor.m4.rule.createPending({originalText:'规则：负控不得修改规则。',scope:{kind:'workspace',key:'workspace:w'},origin:'user_manual',authority:'user',createdBy:'user:neg'})).ruleId
  const snap=await actor.m4.lifecycle.snapshot();const uRow=snap.memories.find(m=>m.memoryId===u);assert.equal(uRow.scopeKind,'user');assert.equal(snap.activePins.length,1)
  const asOf=new Date().toISOString()
  const code=(x)=>e=>{assert.equal(e.code,x);return true}
  // shadow never applies even if a buggy caller submits applied=true.
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-shadow','shadow',asOf,{decisions:[lifeHiddenDecision(a,asOf)]})),code('M4_POLICY_REJECTED'))
  // target protections: active pin, rule, and gray user scope.
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-pin','on',asOf,{decisions:[lifeHiddenDecision(p,asOf)]})),code('M4_POLICY_REJECTED'))
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-rule','on',asOf,{decisions:[lifeHiddenDecision(r,asOf)]})),code('M4_POLICY_REJECTED'))
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-gray-user','gray',asOf,{scopes:['user'],decisions:[lifeHiddenDecision(u,asOf)]})),code('M4_POLICY_REJECTED'))
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-missing','on',asOf,{decisions:[lifeHiddenDecision('m4m_missing',asOf)]})),code('M4_POLICY_REJECTED'))
  const badDerived=lifeHiddenDecision(c,asOf);badDerived.derived.temperature='boiling'
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-derived','on',asOf,{decisions:[badDerived]})),code('M4_POLICY_REJECTED'))
  // A mixed valid+forbidden batch is all-or-nothing: c must not be hidden when pinned p rejects the batch.
  await assert.rejects(()=>actor.m4.lifecycle.applyRun(directRun('neg-atomic','on',asOf,{decisions:[lifeHiddenDecision(c,asOf),lifeHiddenDecision(p,asOf)]})),code('M4_POLICY_REJECTED'))
  assert.equal((await actor.m4.lifecycle.snapshot()).derived.length,0)
  // Storage-level explicit user operations also refuse pinned/rule targets.
  await assert.rejects(()=>actor.m4.lifecycle.restore({memoryId:p,userId:'u1',requestId:'neg-restore-pin',confirm:true,reason:'test',at:asOf}),code('M4_POLICY_REJECTED'))
  await assert.rejects(()=>actor.m4.lifecycle.restore({memoryId:r,userId:'u1',requestId:'neg-restore-rule',confirm:true,reason:'test',at:asOf}),code('M4_POLICY_REJECTED'))
  await assert.rejects(()=>actor.m4.lifecycle.userNegate({memoryId:p,userId:'u1',requestId:'neg-negate-pin',confirm:true,reason:'test',at:asOf}),code('M4_POLICY_REJECTED'))
  await assert.rejects(()=>actor.m4.lifecycle.userNegate({memoryId:a,userId:'u1',requestId:'neg-negate-version',confirm:true,reason:'test',at:asOf,expectedVersionNo:2}),code('M4_VERSION_CONFLICT'))
  await assert.rejects(()=>actor.m4.lifecycle.restore({memoryId:'m4m_missing',userId:'u1',requestId:'neg-restore-missing',confirm:true,reason:'test',at:asOf}),code('M4_NOT_FOUND'))
  // Direct valid run with its own event/audit; replay and conflicts do not double-write.
  const payload=directRun('direct-on-1','on',asOf,{decisions:[lifeHiddenDecision(a,asOf)]})
  payload.events=[{memoryId:a,eventType:'memory.hidden',fromState:'cold:visible:visible',toState:'cold:hidden:low_heat',actorKind:'governor',actorId:'governor:direct',requestId:'direct-on-1',reason:'low heat',details:{criterion:'low_heat'},createdAt:asOf}]
  payload.audits=[{action:'memory.archive',targetKind:'m4_memory',targetId:a,actorKind:'governor',actorId:'governor:direct',requestId:'direct-on-1',at:asOf,detail:{criterion:'low_heat'}}]
  const wrote=await actor.m4.lifecycle.applyRun(payload);assert.equal(wrote.ok,true);assert.equal(wrote.idempotent,false);assert.equal(wrote.appliedCount,1)
  const again=await actor.m4.lifecycle.applyRun(payload);assert.equal(again.ok,true);assert.equal(again.idempotent,true);assert.deepEqual(again.previous.report,payload.report)
  await assert.rejects(()=>actor.m4.lifecycle.applyRun({...payload,mode:'shadow'}),code('M4_IDEMPOTENCY_CONFLICT'))
  await assert.rejects(()=>actor.m4.lifecycle.applyRun({...payload,policyVersion:'other-policy'}),code('M4_IDEMPOTENCY_CONFLICT'))
  await assert.rejects(()=>actor.m4.lifecycle.applyRun({...payload,runId:'neg-atomic-2',decisions:[lifeHiddenDecision(c,asOf),lifeHiddenDecision(p,asOf)]}),code('M4_POLICY_REJECTED'))
  let nowSnap=await actor.m4.lifecycle.snapshot();assert.equal(nowSnap.derived.length,1);assert.equal(nowSnap.derived.find(d=>d.memoryId===a).visibility,'hidden')
  // Feedback: dedupe by signalId/requestId, conflict on changed content, unknown target refused.
  const fb={memoryId:a,actorKind:'user',actorId:'user:u1',requestId:'fb-req-1',signal:{signalId:'m4sig_fixed_1',kind:'use',at:asOf,sourceRef:'turn:1'}}
  const f1=await actor.m4.lifecycle.recordFeedback(fb);assert.equal(f1.ok,true);assert.equal(f1.idempotent,false);assert.match(f1.auditId,/^m4a_/)
  const f2=await actor.m4.lifecycle.recordFeedback(fb);assert.equal(f2.idempotent,true);assert.equal(f2.auditId,f1.auditId)
  await assert.rejects(()=>actor.m4.lifecycle.recordFeedback({...fb,signal:{...fb.signal,kind:'correction'}}),code('M4_IDEMPOTENCY_CONFLICT'))
  await assert.rejects(()=>actor.m4.lifecycle.recordFeedback({...fb,requestId:'fb-req-unknown',signal:{...fb.signal,signalId:'m4sig_unknown'},memoryId:'m4m_missing'}),code('M4_NOT_FOUND'))
  await assert.rejects(()=>actor.m4.lifecycle.recordFeedback({...fb,requestId:'fb-req-invalid',signal:{...fb.signal,signalId:'m4sig_bad',kind:'bogus'}}),e=>['M4_INVALID_INPUT','M4_POLICY_REJECTED'].includes(e.code))
  assert.equal((await actor.m4.read.feedbackEvents({memoryId:a})).length,1)
  await actor.close();actor=null
  // Raw inspection after close: failed runs wrote nothing; append-only legal ledgers reject UPDATE/DELETE.
  const raw=new DatabaseSync(path.join(data,'engram.sqlite3'))
  try{
   assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_policy_runs').get().n),1)
   assert.equal(Number(raw.prepare('SELECT COUNT(*) AS n FROM m4_derived_state').get().n),1)
   assert.equal(Number(raw.prepare("SELECT COUNT(*) AS n FROM m4_lifecycle_events WHERE event_type='memory.hidden'").get().n),1)
   const audits=raw.prepare("SELECT COUNT(*) AS n FROM m4_audit_events WHERE action IN ('memory.archive','memory.feedback.recorded')").get();assert.equal(Number(audits.n),2)
   assert.throws(()=>raw.prepare("UPDATE m4_audit_events SET action='tampered' WHERE action='memory.archive'").run(),/append-only/)
   assert.throws(()=>raw.prepare("DELETE FROM m4_audit_events WHERE action='memory.feedback.recorded'").run(),/append-only/)
   assert.throws(()=>raw.prepare("UPDATE m4_lifecycle_events SET reason='tampered'").run(),/append-only/)
   assert.throws(()=>raw.prepare("DELETE FROM m4_lifecycle_events").run(),/append-only/)
   const pins=raw.prepare('SELECT memory_id,active FROM m4_pins').all();assert.deepEqual(pins.map(r=>({id:r.memory_id,active:Number(r.active)})),[{id:p,active:1}])
  }finally{raw.close()}
  actor=await openEngramRuntime({dataDir:data,actor:'life-neg-test',actorId:'life:neg',processEpoch:'mep_life_neg_reopen'})
  nowSnap=await actor.m4.lifecycle.snapshot();assert.equal(nowSnap.derived.length,1);assert.equal(nowSnap.feedbackEvents.length,1)
 }finally{if(actor)await cleanup(actor,base);else fs.rmSync(base,{recursive:true,force:true})}
})
