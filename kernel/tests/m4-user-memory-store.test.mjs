import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, openEngramRuntime, openReadOnly } from '../persistence/index.js'
import { sha256Hex, canonicalJson } from '../event/event-log.js'
import { createMemoryService } from '../m4/memory-service.js'

const roots=[]
process.on('exit',()=>{for(const d of roots){try{fs.rmSync(d,{recursive:true,force:true})}catch{}}})
function base(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'dsh-engram-usermem-'));roots.push(root);const data=path.join(root,'data');fs.mkdirSync(data,{recursive:true});const db=openWriterConnection(path.join(data,'engram.sqlite3'));migrateDatabase(db,{appliedBy:'usermem-test',targetVersion:2});db.close();writeStoreStateAtomic(data,{v:1,backend:'sqlite',db:'engram.sqlite3',generation:'g-usermem',schemaVersion:2});return {root,data,dbPath:path.join(data,'engram.sqlite3')}}
async function open(data,pe='mep_usermem_one'){return openEngramRuntime({dataDir:data,actor:'usermem-test',actorId:'usermem:tester',processEpoch:pe})}
async function cleanup(actor,root){try{if(actor)await actor.close()}catch{}try{fs.rmSync(root,{recursive:true,force:true})}catch{}}
function raw(dbPath,fn){const db=openReadOnly(dbPath);try{return fn(db)}finally{db.close()}}
const T1='2026-12-19T04:00:00.000Z',T2='2026-12-19T04:01:00.000Z',T3='2026-12-19T04:02:00.000Z'
const USER='alice'
function createInput(over={}){return {userId:USER,kind:'preference',scope:{kind:'user',key:'user'},text:'  用户偏好：先列严重级别，再给修复。  ',source:'user_manual',requestId:'req-create-1',at:T1,...over}}
function nomArgs(callId,text,kind='fact',{scopeKind='workspace',scopeKey='workspace:w'}={}){const args={kind,text,reason:'usermem fixture'};return {version:1,sourceToolCallId:callId,rawArgs:args,rawArgsHash:sha256Hex(canonicalJson(args)),sessionId:'sess-usermem',turnId:'turn-usermem',workspaceKey:'workspace:w',mode:'on',actorKind:'model',actorId:'model:'+callId,policy:{version:'usermem-policy-v1',autoPinKinds:['preference'],maxAutoPinsPerSessionHour:20,maxAutoPinsPerTurn:5},validation:{decision:'auto_pin',normalized:{kind,text,reason:args.reason,scope:{kind:scopeKind,key:scopeKey},sourceRefs:['user:1']}}}}
function auditBy(actor,action){return actor.m4.read.listAudit({action})}
function costs(err,code){assert.equal(err?.code,code,err?.stack??String(err));return true}

test('USERMEM-01 createUser pins user memory, preserves raw text, records normalized hash/audit, idempotent request replay and rejects privilege/input violations with zero writes',async()=>{
 const {root,data,dbPath}=base();let actor=null
 try{
  actor=await open(data);assert.equal((await actor.stats()).schemaVersion,5)
  assert.equal(typeof actor.m4.memory.createUser,'function');assert.equal(typeof actor.m4.memory.updateUser,'function');assert.equal(typeof actor.m4.memory.releasePin,'function')
  const input=createInput();const a=await actor.m4.memory.createUser(input)
  assert.equal(a.idempotent,false);assert.equal(a.revision,1);assert.match(a.memoryId,/^m4m_/);assert.match(a.versionId,/^m4mv_/);assert.match(a.pinId,/^m4p_/)
  assert.equal(a.memory.authority,'user');assert.equal(a.memory.origin,'user_manual');assert.equal(a.memory.state,'live');assert.equal(a.memory.presence,'retrieve');assert.equal(a.memory.kind,'preference');assert.deepEqual(a.memory.scope,{kind:'user',key:'user'});assert.equal(a.memory.pinned,true)
  assert.equal(a.version.text,input.text);assert.equal(a.version.authority,'user');assert.equal(a.version.origin,'user_manual');assert.equal(a.version.createdBy,'user:alice');assert.equal(a.version.createdVia,'user_manual');assert.deepEqual(a.version.sourceRefs,['user:manual-add']);assert.equal(a.version.metadata.userId,'user:alice');assert.equal(a.version.contentHash,sha256Hex(input.text));assert.match(a.version.normalizedTextHash,/^[0-9a-f]{64}$/);assert.notEqual(a.version.normalizedTextHash,a.version.contentHash)
  assert.equal(a.pin.active,true);assert.equal(a.pin.pinClass,'user');assert.equal(a.pin.pinnedBy,'user:alice');assert.equal(a.pin.pinSource,'user_manual');assert.equal(a.pin.pinReason,'user_manual_explicit_pin');assert.equal(a.pin.pinnedAt,T1)
  const read=await actor.m4.read.getMemory(a.memoryId);assert.equal(read.createdBy,'user:alice');assert.equal(read.createdVia,'user_manual');assert.equal(read.metadata.userId,'user:alice');assert.equal(read.revision,1);assert.equal(read.currentVersionId,a.versionId);assert.equal(read.normalizedTextHash,a.version.normalizedTextHash);assert.equal(read.pins.length,1);assert.equal(read.pins[0].active,1)
  const audits=await auditBy(actor,'memory.user_create');assert.equal(audits.length,1);assert.equal(audits[0].actor_kind,'user');assert.equal(audits[0].actor_id,'user:alice');assert.equal(audits[0].request_id,'req-create-1');assert.equal(audits[0].target_id,a.memoryId);assert.equal(audits[0].version_id,a.versionId);assert.match(audits[0].detail.requestHash,/^[0-9a-f]{64}$/);assert.ok(!audits[0].detail_json.includes(input.text))
  // Same request replay: identical ids, no new rows.
  const a2=await actor.m4.memory.createUser({...input,at:T2});assert.equal(a2.idempotent,true);assert.equal(a2.memoryId,a.memoryId);assert.equal(a2.versionId,a.versionId);assert.equal(a2.pinId,a.pinId);assert.equal(a2.revision,1);assert.equal(a2.version.createdAt,T1);assert.equal(a2.memory.updatedAt,T1);assert.equal((await auditBy(actor,'memory.user_create')).length,1)
  await assert.rejects(()=>actor.m4.memory.createUser({...input,text:input.text+' changed',requestId:'req-create-1'}),e=>costs(e,'M4_IDEMPOTENCY_CONFLICT'))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:a.memoryId,baseVersion:1,userId:USER,patch:{text:'hijack ledger'},source:'user_manual_edit',requestId:'req-create-1'}),e=>costs(e,'M4_IDEMPOTENCY_CONFLICT'))
  // Trusted principal prefix accepted; workspace key trimmed; separate request.
  const pfx=await actor.m4.memory.createUser(createInput({userId:'user:alice',kind:'fact',scope:{kind:'workspace',key:'  workspace:w  '},text:'工作区事实 Alpha',requestId:'req-create-2'}));assert.equal(pfx.version.createdBy,'user:alice');assert.deepEqual(pfx.memory.scope,{kind:'workspace',key:'workspace:w'});assert.notEqual(pfx.memoryId,a.memoryId)
  // Rejections before any write: forged authority/pin fields, rule kind, bad sources, thread/unknown scope, empty text, missing requestId, confirm not relevant here.
  const bads=[
   [{...input,requestId:'bad-1',authority:'user',pinned:true},'M4_INVALID_INPUT'],
   [{...input,requestId:'bad-2',kind:'rule'},'M4_INVALID_INPUT'],
   [{...input,requestId:'bad-3',source:'model_inferred'},'M4_INVALID_INPUT'],
   [{...input,requestId:'bad-4',scope:{kind:'thread',key:'th-1'}},'M4_SCOPE_UNSUPPORTED'],
   [{...input,requestId:'bad-5',scope:{kind:'global',key:'g'}},'M4_INVALID_INPUT'],
   [{...input,requestId:'bad-6',text:'   '},'M4_INVALID_INPUT'],
   [{...input,requestId:undefined},'M4_INVALID_INPUT'],
   [{...input,requestId:'bad-8',at:'not-a-date'},'M4_INVALID_INPUT'],
  ]
  for(const [bad,code] of bads)await assert.rejects(()=>actor.m4.memory.createUser(bad),e=>costs(e,code))
  const counts=raw(dbPath,db=>({memories:db.prepare('SELECT COUNT(*) c FROM m4_memories').get().c,versions:db.prepare('SELECT COUNT(*) c FROM m4_memory_versions').get().c,pins:db.prepare('SELECT COUNT(*) c FROM m4_pins').get().c,audit:db.prepare("SELECT COUNT(*) c FROM m4_audit_events WHERE action='memory.user_create'").get().c}))
  assert.deepEqual(counts,{memories:2,versions:2,pins:2,audit:2})
 }finally{await cleanup(actor,root)}})

test('USERMEM-02 updateUser corrects user or model_recorded live ordinary memory with CAS, immutable previous version, unchanged pins/derived, audit and replay',async()=>{
 const {root,data,dbPath}=base();let actor=null
 try{
  actor=await open(data)
  const created=await actor.m4.memory.createUser(createInput({text:'Own preference original.',requestId:'req-own'}));const own=created.memoryId
  // Active user pin must leave derived state untouched (none exists for this ordinary memory).
  const derivedBefore=await actor.m4.read.getDerived(own);assert.equal(derivedBefore,null)
  const ownUpd=await actor.m4.memory.updateUser({memoryId:own,baseVersion:1,baseContentHash:created.version.contentHash,userId:'user:alice',patch:{text:'Own preference edited v2.'},source:'user_manual_edit',requestId:'req-own-edit',at:T2})
  assert.equal(ownUpd.idempotent,false);assert.equal(ownUpd.revision,2);assert.notEqual(ownUpd.versionId,created.versionId);assert.equal(ownUpd.version.text,'Own preference edited v2.');assert.equal(ownUpd.version.authority,'user');assert.equal(ownUpd.version.origin,'user_manual');assert.equal(ownUpd.version.createdBy,'user:alice');assert.equal(ownUpd.version.createdVia,'user_manual_edit');assert.equal(ownUpd.version.metadata.editedFromRevision,1);assert.equal(ownUpd.version.metadata.editedFromVersionId,created.versionId);assert.equal(ownUpd.version.metadata.source,'user_manual_edit');assert.deepEqual(ownUpd.version.sourceRefs,['user:manual-add'])
  assert.equal(ownUpd.memory.currentVersionNo,2);assert.equal(ownUpd.memory.currentVersionId,ownUpd.versionId);assert.equal(ownUpd.memory.text,'Own preference edited v2.');assert.equal(ownUpd.memory.title,'Own preference edited v2.');assert.equal(ownUpd.memory.pinned,true);assert.equal(ownUpd.memory.pins.length,1);assert.equal(ownUpd.memory.pins[0].pin_id,created.pinId)
  assert.deepEqual(await actor.m4.read.getDerived(own),derivedBefore)
  const ownRows=raw(dbPath,db=>({versions:db.prepare('SELECT version_id,revision,text,authority,origin,created_by,created_via,content_hash,normalized_text_hash,metadata_json FROM m4_memory_versions WHERE memory_id=? ORDER BY revision').all(own),derived:db.prepare('SELECT temperature,visibility,reason,details_json FROM m4_derived_state WHERE memory_id=?').get(own),pins:db.prepare('SELECT * FROM m4_pins WHERE memory_id=?').all(own)}))
  assert.equal(ownRows.versions.length,2);assert.deepEqual({...ownRows.versions[0]},{version_id:created.versionId,revision:1,text:'Own preference original.',authority:'user',origin:'user_manual',created_by:'user:alice',created_via:'user_manual',content_hash:created.version.contentHash,normalized_text_hash:created.version.normalizedTextHash,metadata_json:JSON.stringify(created.version.metadata)})
  assert.equal(ownRows.versions[1].version_id,ownUpd.versionId);assert.equal(ownRows.versions[1].normalized_text_hash,sha256Hex('own preference edited v2.'))
  assert.equal(ownRows.pins.length,1);assert.equal(ownRows.pins[0].pin_id,created.pinId);assert.equal(ownRows.pins[0].active,1);assert.equal(ownRows.pins[0].pinned_at,created.pin.pinnedAt);assert.equal(ownRows.pins[0].released_at,null)
  // Replay of first update uses original version even though the request is repeated later; no new rows. Different body conflicts.
  const replay=await actor.m4.memory.updateUser({memoryId:own,baseVersion:1,baseContentHash:created.version.contentHash,userId:USER,patch:{text:'Own preference edited v2.'},source:'user_manual_edit',requestId:'req-own-edit',at:T3});assert.equal(replay.idempotent,true);assert.equal(replay.versionId,ownUpd.versionId);assert.equal(replay.revision,2);assert.equal(replay.version.createdAt,T2)
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:own,baseVersion:1,baseContentHash:created.version.contentHash,userId:USER,patch:{text:'different edit'},source:'user_manual_edit',requestId:'req-own-edit'}),e=>costs(e,'M4_IDEMPOTENCY_CONFLICT'))
  // CAS negatives: stale revision, wrong content hash, invalid patch, wrong actor-owned model authority below. Zero side effects.
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:own,baseVersion:1,userId:USER,patch:{text:'stale'},source:'user_manual_edit',requestId:'req-stale'}),e=>costs(e,'M4_VERSION_CONFLICT'))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:own,baseVersion:2,baseContentHash:'0'.repeat(64),userId:USER,patch:{text:'wrong hash'},source:'user_manual_edit',requestId:'req-wronghash'}),e=>costs(e,'M4_VERSION_CONFLICT'))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:own,baseVersion:2,userId:USER,patch:{},source:'user_manual_edit',requestId:'req-emptypatch'}),e=>costs(e,'M4_INVALID_INPUT'))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:own,baseVersion:2,userId:USER,patch:{authority:'user'},source:'user_manual_edit',requestId:'req-badpatch'}),e=>costs(e,'M4_INVALID_INPUT'))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:own,baseVersion:2,userId:USER,patch:{text:'wrong source'},source:'model_inferred',requestId:'req-badsrc'}),e=>costs(e,'M4_INVALID_INPUT'))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:'m4m_missing',baseVersion:1,userId:USER,patch:{text:'x'},source:'user_manual_edit'}),e=>costs(e,'M4_NOT_FOUND'))
  // Model-recorded ordinary memory can be hidden by the user while still live; editing it later must preserve that derived state and attribution.
  const n=await actor.m4.candidates.nominate(nomArgs('call-usermem-fact','模型观察到的事实 alpha。','fact'));assert.ok(n.memoryId,JSON.stringify(n));assert.equal(n.pinned,false);const mid=n.memoryId
  const before=await actor.m4.read.getMemory(mid);assert.equal(before.authority,'model_recorded');assert.equal(before.origin,'model_inferred');assert.equal(before.createdBy,'model:call-usermem-fact');assert.equal(before.pinned,false);assert.equal(before.presence,'retrieve')
  const negMid=await actor.m4.lifecycle.userNegate({memoryId:mid,userId:USER,requestId:'neg-model-1',confirm:true,reason:'temporary user hide',at:T1});assert.equal(negMid.ok,true);const derivedMid=await actor.m4.read.getDerived(mid);assert.equal(derivedMid.visibility,'hidden');assert.equal(derivedMid.details.negatedByUser,true)
  const corrected=await actor.m4.memory.updateUser({memoryId:mid,baseVersion:1,baseContentHash:before.contentHash,userId:USER,patch:{text:'用户纠正：模型记录改成事实 beta。',type:'preference',scope:{kind:'workspace',key:'workspace:other'}},source:'user_manual_edit',requestId:'req-model-fix',at:T2})
  assert.equal(corrected.revision,2);assert.equal(corrected.version.authority,'user');assert.equal(corrected.version.origin,'user_manual');assert.equal(corrected.version.createdBy,'user:alice');assert.equal(corrected.version.createdVia,'user_manual_edit');assert.equal(corrected.version.metadata.editedFromRevision,1);assert.equal(corrected.version.metadata.userId,'user:alice');assert.equal(corrected.version.metadata.editedBy,'user:alice')
  assert.equal(corrected.memory.kind,'preference');assert.deepEqual(corrected.memory.scope,{kind:'workspace',key:'workspace:other'});assert.equal(corrected.memory.authority,'user');assert.equal(corrected.memory.origin,'user_manual');assert.equal(corrected.memory.pinned,false);assert.equal(corrected.memory.presence,'retrieve')
  assert.deepEqual(await actor.m4.read.getDerived(mid),derivedMid)
  const mrows=raw(dbPath,db=>db.prepare('SELECT revision,text,authority,origin,created_by,created_via,metadata_json FROM m4_memory_versions WHERE memory_id=? ORDER BY revision').all(mid))
  assert.equal(mrows.length,2);assert.equal(mrows[0].authority,'model_recorded');assert.equal(mrows[0].origin,'model_inferred');assert.equal(mrows[0].created_by,'model:call-usermem-fact');assert.equal(mrows[0].text,'模型观察到的事实 alpha。');assert.equal(mrows[1].authority,'user');assert.equal(mrows[1].origin,'user_manual');assert.equal(mrows[1].created_by,'user:alice')
  const ua=await auditBy(actor,'memory.user_update');const correction=ua.find(x=>x.request_id==='req-model-fix');assert.equal(correction.actor_kind,'user');assert.equal(correction.actor_id,'user:alice');assert.equal(correction.target_id,mid);assert.equal(correction.version_id,corrected.versionId);assert.equal(correction.detail.previousAuthority,'model_recorded');assert.equal(correction.detail.previousOrigin,'model_inferred');assert.equal(correction.detail.newAuthority,'user');assert.equal(correction.detail.correctedModelRecorded,true);assert.equal(correction.detail.changes.text,true);assert.equal(correction.detail.changes.kind,'preference');assert.deepEqual(correction.detail.changes.scope,{kind:'workspace',key:'workspace:other'})
  // Pending rule memory is never editable/releasable via ordinary user-memory path.
  const rule=await actor.m4.rule.createPending({originalText:'规则U：先结论后证据。',scope:{kind:'workspace',key:'workspace:w'},origin:'user_manual',authority:'user',createdBy:'user:alice'})
  const rv=raw(dbPath,db=>db.prepare('SELECT current_version_no FROM m4_memories WHERE memory_id=?').get(rule.memoryId))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:rule.memoryId,baseVersion:rv.current_version_no,userId:USER,patch:{text:'overwrite rule'},source:'user_manual_edit',requestId:'req-rule-edit'}),e=>costs(e,'M4_INVALID_TRANSITION'))
  await assert.rejects(()=>actor.m4.memory.releasePin({memoryId:rule.memoryId,baseVersion:rv.current_version_no,userId:USER,confirm:true,requestId:'req-rule-release'}),e=>costs(e,'M4_INVALID_TRANSITION'))
  const afterNeg=raw(dbPath,db=>({versions:db.prepare('SELECT COUNT(*) c FROM m4_memory_versions WHERE memory_id=?').get(own).c,audit:db.prepare("SELECT COUNT(*) c FROM m4_audit_events WHERE action='memory.user_update'").get().c,pins:db.prepare('SELECT COUNT(*) c FROM m4_pins WHERE memory_id=? AND active=1').get(own).c,derived:db.prepare('SELECT temperature,visibility,reason,details_json FROM m4_derived_state WHERE memory_id=?').get(own)}))
  assert.equal(afterNeg.versions,2);assert.equal(afterNeg.audit,2);assert.equal(afterNeg.pins,1);assert.deepEqual(afterNeg.derived,ownRows.derived)
 }finally{await cleanup(actor,root)}})

test('USERMEM-03 releasePin user/model_auto only, keeps history/projection, replay/CAS/no-active idempotence, no automatic re-pin and unchanged hidden derived; survives restart',async()=>{
 const {root,data,dbPath}=base();let actor=null
 try{
  actor=await open(data)
  const c=await actor.m4.memory.createUser(createInput({text:'Manual pinned preference.',requestId:'req-rel-create'}));const id=c.memoryId
  assert.equal(await actor.m4.read.getDerived(id),null)
  // CAS and confirmation negatives before release.
  await assert.rejects(()=>actor.m4.memory.releasePin({memoryId:id,baseVersion:2,userId:USER,confirm:true,requestId:'req-cas-bad'}),e=>costs(e,'M4_VERSION_CONFLICT'))
  await assert.rejects(()=>actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:false,requestId:'req-no-confirm'}),e=>costs(e,'M4_INVALID_INPUT'))
  await assert.rejects(()=>actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:true,reason:'x'.repeat(501),requestId:'req-long-reason'}),e=>costs(e,'M4_INVALID_INPUT'))
  await assert.rejects(()=>actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:true,apply:'x',requestId:'req-android'}),e=>costs(e,'M4_INVALID_INPUT'))
  const reason='用户明确取消保护';const r=await actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:true,reason,requestId:'req-release-1',at:T2})
  assert.equal(r.released,true);assert.equal(r.idempotent,false);assert.equal(r.alreadyReleased,false);assert.equal(r.pinId,c.pinId);assert.equal(r.pin.active,false);assert.equal(r.pin.releasedAt,T2);assert.equal(r.pin.releasedBy,'user:alice');assert.equal(r.pin.releaseVia,'user_unpin_confirm');assert.equal(r.pin.releaseReason,reason);assert.equal(r.pin.pinnedAt,T1)
  const mem=await actor.m4.read.getMemory(id);assert.equal(mem.pinned,false);assert.equal(mem.currentVersionNo,1);assert.equal(mem.text,c.version.text);assert.equal(mem.updatedAt,T1);assert.deepEqual(mem.pins,[]);const pinRows=await actor.m4.read.listPins({memoryId:id});assert.equal(pinRows.length,1);assert.equal(pinRows[0].active,false);assert.equal(pinRows[0].releaseVia,'user_unpin_confirm')
  // Only a released ordinary memory can be hidden by the user; then editing keeps that hidden derived state too.
  const neg=await actor.m4.lifecycle.userNegate({memoryId:id,userId:USER,requestId:'req-rel-neg',confirm:true,reason:'keep hidden',at:T2});assert.equal(neg.ok,true);const dv=await actor.m4.read.getDerived(id);assert.equal(dv.visibility,'hidden');assert.equal(dv.details.negatedByUser,true)
  let audit=await auditBy(actor,'memory.user_release_pin');assert.equal(audit.length,1);assert.equal(audit[0].actor_kind,'user');assert.equal(audit[0].actor_id,'user:alice');assert.equal(audit[0].request_id,'req-release-1');assert.equal(audit[0].detail.pinId,c.pinId);assert.equal(audit[0].detail.previousPinClass,'user')
  // Same request retry returns original success; changed body conflicts; no extra writes.
  const replay=await actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:true,reason,requestId:'req-release-1',at:T3});assert.equal(replay.idempotent,true);assert.equal(replay.released,true);assert.equal(replay.pinId,c.pinId);assert.equal(replay.alreadyReleased,false);assert.equal(replay.pin.releasedAt,T2)
  await assert.rejects(()=>actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:true,reason:'other reason',requestId:'req-release-1'}),e=>costs(e,'M4_IDEMPOTENCY_CONFLICT'))
  // New request without active pin reports already released with zero audit; legacy alias create action cross-op also conflicts.
  const again=await actor.m4.memory.releasePin({memoryId:id,baseVersion:1,userId:USER,confirm:true,requestId:'req-release-2'});assert.deepEqual({released:again.released,pinId:again.pinId,idempotent:again.idempotent,alreadyReleased:again.alreadyReleased},{released:false,pinId:null,idempotent:true,alreadyReleased:true});assert.equal((await auditBy(actor,'memory.user_release_pin')).length,1)
  await assert.rejects(()=>actor.m4.memory.createUser(createInput({requestId:'req-release-1'})),e=>costs(e,'M4_IDEMPOTENCY_CONFLICT'))
  // Editing still works after release but does not re-pin; a new release request remains no-op.
  const edited=await actor.m4.memory.updateUser({memoryId:id,baseVersion:1,baseContentHash:c.version.contentHash,userId:USER,patch:{text:'Manual unpinned edited.'},source:'user_manual_edit',requestId:'req-after-release-edit',at:T3});assert.equal(edited.revision,2);assert.equal(edited.memory.pinned,false);assert.equal(edited.memory.pins.length,0)
  assert.deepEqual(await actor.m4.read.getDerived(id),dv)
  const noPin=await actor.m4.memory.releasePin({memoryId:id,baseVersion:2,userId:USER,confirm:true,requestId:'req-release-3'});assert.equal(noPin.alreadyReleased,true);assert.equal(noPin.released,false);assert.equal((await auditBy(actor,'memory.user_release_pin')).length,1)
  // Automatic model pin can be explicitly released by the user, after which a new nomination cannot re-pin it.
  const auto=await actor.m4.candidates.nominate(nomArgs('call-usermem-auto','用户偏好：自动提名可被用户释放。','preference'));assert.equal(auto.outcome,'auto_pinned',JSON.stringify(auto));assert.equal(auto.pinned,true);const autoId=auto.memoryId;const autoMem=await actor.m4.read.getMemory(autoId);assert.equal(autoMem.pins[0].pin_class,'model_auto');assert.equal(autoMem.pinned,true)
  const autoRel=await actor.m4.memory.releasePin({memoryId:autoId,baseVersion:1,userId:USER,confirm:true,reason:'用户拒绝自动置顶',requestId:'req-release-auto',at:T3});assert.equal(autoRel.released,true);assert.equal(autoRel.pin.active,false);assert.equal(autoRel.pin.pinClass,'model_auto');assert.equal(autoRel.pin.releaseVia,'user_unpin_confirm');assert.equal((await actor.m4.read.getMemory(autoId)).pinned,false)
  const blocked=await actor.m4.candidates.nominate(nomArgs('call-usermem-auto-2','用户偏好：自动提名可被用户释放。','preference'));assert.equal(blocked.outcome,'rejected',JSON.stringify(blocked));assert.equal(blocked.pinned,false);assert.equal(blocked.rejectCode,'M4_NOMINATION_RELEASED_BY_USER');assert.equal((await actor.m4.read.getMemory(autoId)).pinned,false)
  // Restart: history, active flags, derived and audits persist; closed old runtime cannot accept writes.
  await actor.close();await assert.rejects(()=>actor.m4.memory.createUser(createInput({requestId:'req-after-close'})),e=>e?.code==='ACTOR_DEAD'||e?.code==='STORE_ACTOR_DEAD'||e?.code==='ACTOR_CLOSED'||e?.code==='STORE_ACTOR_CLOSED')
  actor=await open(data,'mep_usermem_two');assert.equal((await actor.stats()).schemaVersion,5)
  const persisted=await actor.m4.read.getMemory(id);assert.equal(persisted.pinned,false);assert.equal(persisted.text,'Manual unpinned edited.');assert.equal(persisted.currentVersionNo,2);assert.equal(persisted.createdBy,'user:alice');assert.equal(persisted.createdVia,'user_manual_edit');assert.deepEqual(persisted.pins,[]);assert.deepEqual(await actor.m4.read.getDerived(id),dv)
  const pins=await actor.m4.read.listPins({memoryId:id});assert.equal(pins.length,1);assert.equal(pins[0].active,false);assert.equal(pins[0].releaseVia,'user_unpin_confirm');assert.equal(pins[0].releaseReason,reason)
  assert.equal((await auditBy(actor,'memory.user_release_pin')).length,2);assert.equal((await actor.m4.candidates.nominate(nomArgs('call-usermem-auto-3','用户偏好：自动提名可被用户释放。','preference'))).outcome,'rejected')
 }finally{await cleanup(actor,root)}})

test('USERMEM-04 failed user write rolls back memory projection and audit atomically; non-live update refused with zero side effects',async()=>{
 const {root,data,dbPath}=base();let actor=null
 try{
  actor=await open(data);const c=await actor.m4.memory.createUser(createInput({text:'Rollback base.'}));await actor.close();actor=null
  // Test-only fault injection on the isolated database: abort the audit insert after the version insert and projection update would have happened.
  let w=openWriterConnection(dbPath)
  try{w.exec("CREATE TRIGGER test_only_abort_user_update BEFORE INSERT ON m4_audit_events WHEN NEW.action='memory.user_update' BEGIN SELECT RAISE(ABORT,'usermem injected audit fault'); END;");}finally{w.close()}
  actor=await open(data,'mep_usermem_fault')
  const before=raw(dbPath,db=>({memory:db.prepare('SELECT kind,scope_kind,scope_key,authority,origin,title,summary,current_version_no,updated_at FROM m4_memories WHERE memory_id=?').get(c.memoryId),versions:db.prepare('SELECT COUNT(*) c FROM m4_memory_versions WHERE memory_id=?').get(c.memoryId).c,audit:db.prepare("SELECT COUNT(*) c FROM m4_audit_events WHERE action='memory.user_update'").get().c}))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:c.memoryId,baseVersion:1,userId:USER,patch:{text:'Must roll back',type:'fact'},source:'user_manual_edit',requestId:'req-fault-update',at:T2}),e=>/injected audit fault|abort/i.test(String(e?.message??e)))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:c.memoryId,baseVersion:1,userId:USER,patch:{text:'Must roll back',type:'fact'},source:'user_manual_edit',requestId:'req-fault-update-2',at:T2}),e=>/injected audit fault|abort/i.test(String(e?.message??e)))
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:c.memoryId,baseVersion:1,userId:USER,patch:{text:'Still rollback'},source:'user_manual_edit',requestId:'req-fault-update-2'}),e=>/injected audit fault|abort/i.test(String(e?.message??e)))
  const afterFail=raw(dbPath,db=>({memory:db.prepare('SELECT kind,scope_kind,scope_key,authority,origin,title,summary,current_version_no,updated_at FROM m4_memories WHERE memory_id=?').get(c.memoryId),versions:db.prepare('SELECT COUNT(*) c FROM m4_memory_versions WHERE memory_id=?').get(c.memoryId).c,audit:db.prepare("SELECT COUNT(*) c FROM m4_audit_events WHERE action='memory.user_update'").get().c}))
  assert.deepEqual(afterFail,before);assert.deepEqual(afterFail.memory,before.memory);assert.equal(afterFail.versions,1);assert.equal(afterFail.audit,0);assert.equal((await actor.m4.read.getMemory(c.memoryId)).text,'Rollback base.')
  // Actor remains usable after rolled-back operation; drop fault, then make the memory non-live to test transition refusal.
  await actor.close();actor=null;w=openWriterConnection(dbPath);try{w.exec('DROP TRIGGER test_only_abort_user_update');w.prepare("UPDATE m4_memories SET state='withdrawn',updated_at=? WHERE memory_id=?").run(T3,c.memoryId)}finally{w.close()}
  actor=await open(data,'mep_usermem_after_fault')
  await assert.rejects(()=>actor.m4.memory.updateUser({memoryId:c.memoryId,baseVersion:1,userId:USER,patch:{text:'Withdrawn cannot edit'},source:'user_manual_edit',requestId:'req-withdrawn-edit'}),e=>costs(e,'M4_INVALID_TRANSITION'))
  const still=raw(dbPath,db=>({memory:db.prepare('SELECT kind,scope_kind,scope_key,authority,origin,title,summary,state,current_version_no,updated_at FROM m4_memories WHERE memory_id=?').get(c.memoryId),versions:db.prepare('SELECT COUNT(*) c FROM m4_memory_versions WHERE memory_id=?').get(c.memoryId).c,pins:db.prepare('SELECT COUNT(*) c FROM m4_pins WHERE memory_id=? AND active=1').get(c.memoryId).c,updates:db.prepare("SELECT COUNT(*) c FROM m4_audit_events WHERE action='memory.user_update'").get().c}))
  assert.equal(still.memory.state,'withdrawn');assert.equal(still.versions,1);assert.equal(still.pins,1);assert.equal(still.updates,0);assert.equal(still.memory.title,'Rollback base.')
 }finally{await cleanup(actor,root)}})

test('USERMEM-05 trusted memory-service real backend roundtrip: create/list/get, edit, release and privacy for user scope',async()=>{
 const {root,data}=base();let actor=null
 try{
  actor=await open(data)
  const svcFor=(userId)=>createMemoryService({trustedUserAdapter:true,principal:{userId},actor,context:{workspaceKey:'workspace:w',projectKey:'project:p'}})
  const alice=svcFor('alice'),bob=svcFor('bob')
  const made=await alice.create({type:'preference',scope:{kind:'user'},text:'Alice 私有偏好：答案先说结论。',requestId:'svc-create-1'});assert.ok(made?.id||made?.memoryId,JSON.stringify(made));const id=made.id??made.memoryId
  const got=await alice.get({id});assert.equal(got.text,'Alice 私有偏好：答案先说结论。');assert.equal(got.pinned,true);assert.equal(got.createdBy,'user:alice');assert.equal(got.scope.kind,'user')
  assert.equal(await bob.get({id}),null);assert.ok(!(await bob.list()).items.some(x=>x.id===id||x.memoryId===id));assert.ok((await alice.list()).items.some(x=>x.id===id||x.memoryId===id))
  const edited=await alice.update({id,baseVersion:got.currentVersionNo,patch:{text:'Alice 私有偏好：先结论，再证据。'},requestId:'svc-edit-1'});assert.equal(edited.revision,2);assert.equal(edited.pinned,true)
  const got2=await alice.get({id});assert.equal(got2.text,'Alice 私有偏好：先结论，再证据。');assert.equal(got2.revision,2);assert.equal(got2.pinned,true)
  const released=await alice.releasePin({id,baseVersion:got2.currentVersionNo,confirm:true,reason:'service unping',requestId:'svc-unpin-1'});assert.equal(released.pinned,false);const got3=await alice.get({id});assert.equal(got3.pinned,false);assert.equal(got3.text,'Alice 私有偏好：先结论，再证据。')
 }finally{await cleanup(actor,root)}})
