/** Trusted lifecycle persistence primitives for M4 governance. All calls run inside the single-writer transaction; no model-facing surface. */
import crypto from 'node:crypto'
import { ERROR_CODES, persistenceError } from './errors.js'
import { auditEvent, lifecycle, getM4Derived, listM4Derived, listM4FeedbackEvents } from './m4-repository.js'
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k)
const plain=(v)=>v!==null&&typeof v==='object'&&!Array.isArray(v)
const bad=(m,details)=>{throw persistenceError(ERROR_CODES.M4_INVALID_INPUT,m,details===undefined?undefined:{details})}
const conflict=(m,details)=>{throw persistenceError(ERROR_CODES.M4_IDEMPOTENCY_CONFLICT,m,details===undefined?undefined:{details})}
const policyReject=(m,details)=>{throw persistenceError(ERROR_CODES.M4_POLICY_REJECTED,m,details===undefined?undefined:{details})}
const req=(v,n)=>{if(typeof v!=='string'||v.trim()==='')bad(n+' must be a non-empty string');return v}
const opt=(v,n)=>{if(v===undefined||v===null)return null;if(typeof v!=='string')bad(n+' must be a string or null');return v}
const parseJson=(s,d)=>{try{const v=JSON.parse(s);return v??d}catch{return d}}
function isoText(v,n){if(v===undefined||v===null)return null;if(typeof v!=='string'||Number.isNaN(Date.parse(v)))bad(n+' must be an ISO timestamp');return v}
function nowStamp(ctx,preferred){if(preferred!==undefined&&preferred!==null){if(typeof preferred!=='string'||Number.isNaN(Date.parse(preferred)))bad('timestamp must be an ISO string');return preferred}if(ctx&&ctx.now!==undefined){return new Date(typeof ctx.now==='function'?ctx.now():ctx.now).toISOString()}return new Date().toISOString()}
const TEMPERATURES=new Set(['hot','warm','cold']); const VISIBILITIES=new Set(['visible','hidden'])
const ACTIONS=new Set(['hide','restore','temperature','skip'])
const RUN_EVENTS=new Set(['memory.hidden','memory.restored','memory.temperature_changed','pin.skip_immune'])
const SIGNAL_KINDS=new Set(['use','adoption','helpful','unhelpful','incorrect','correction','disputed'])
const M4A='m4_audit_events'
function memoryState(db,memoryId){return db.prepare('SELECT memory_id,kind,scope_kind,scope_key,state,presence,activation_state,current_version_no FROM m4_memories WHERE memory_id=?').get(memoryId)}
function activePinCount(db,memoryId){return db.prepare('SELECT COUNT(*) AS n FROM m4_pins WHERE memory_id=? AND active=1').get(memoryId).n}
function pinRows(db,memoryId){return db.prepare('SELECT * FROM m4_pins WHERE memory_id=? AND active=1 ORDER BY pinned_at ASC,pin_id ASC').all(memoryId).map(pinView)}
function pinView(r){return {pinId:r.pin_id,memoryId:r.memory_id,active:r.active===1,pinClass:r.pin_class,pinnedBy:r.pinned_by,pinSource:r.pin_source,pinReason:r.pin_reason,pinnedAt:r.pinned_at,releasedAt:r.released_at,releasedBy:r.released_by,releaseReason:r.release_reason,releaseVia:r.release_via,createdAt:r.created_at}}
function parsePlainJson(s,n){const v=parseJson(s,{});if(!plain(v))bad(n+' stored JSON is not an object');return v}

/** Deterministic read snapshot consumed by kernel/m4/lifecycle-governor.js. No original text is copied outside m4_memory_versions. */
export function m4LifecycleSnapshot(db){
 if(!db||typeof db.prepare!=='function')bad('SQLite connection required')
 const rows=db.prepare(`SELECT m.memory_id,m.kind,m.scope_kind,m.scope_key,m.state,m.presence,m.activation_state,m.authority,m.origin,m.title,m.summary,m.current_version_no,m.created_at,m.updated_at,v.version_id AS current_version_id,v.text AS current_text,v.content_hash,v.normalized_text_hash,v.metadata_json FROM m4_memories m LEFT JOIN m4_memory_versions v ON v.memory_id=m.memory_id AND v.revision=m.current_version_no ORDER BY m.memory_id ASC`).all()
 const pins=db.prepare('SELECT * FROM m4_pins WHERE active=1 ORDER BY pinned_at ASC,pin_id ASC').all().map(pinView)
 const pinned=new Set(pins.map(p=>p.memoryId))
 const memories=rows.map(r=>({memoryId:r.memory_id,kind:r.kind,scopeKind:r.scope_kind,scopeKey:r.scope_key,state:r.state,presence:r.presence,activationState:r.activation_state,authority:r.authority,origin:r.origin,title:r.title,summary:r.summary,currentVersionNo:r.current_version_no,currentVersionId:r.current_version_id,currentText:r.current_text,contentHash:r.content_hash,normalizedTextHash:r.normalized_text_hash,metadata:r.metadata_json===null?{}:parsePlainJson(r.metadata_json,'metadata_json'),createdAt:r.created_at,updatedAt:r.updated_at,pinned:pinned.has(r.memory_id)}))
 const derived=listM4Derived(db,{}).map(d=>({memoryId:d.memoryId,temperature:d.temperature,visibility:d.visibility,computedAt:d.computedAt,reason:d.reason,details:d.details}))
 const feedbackEvents=listM4FeedbackEvents(db,{})
 return {memories,activePins:pins,derived,feedbackEvents}
}

function validateRunDecision(db,payload,raw,scopes){
 if(!plain(raw))bad('decision must be a plain object')
 const memoryId=req(raw.memoryId??raw.memory_id,'decision.memoryId'); const action=req(raw.action,'decision.action'); if(!ACTIONS.has(action))bad('invalid decision action: '+action)
 if(raw.applied!==undefined&&raw.applied!==null&&typeof raw.applied!=='boolean')bad('decision.applied must be boolean')
 const applied=raw.applied===true
 if(!applied||action==='skip')return null
 if(payload.mode==='shadow')policyReject('shadow lifecycle run cannot apply decisions',{memoryId,action})
 const m=memoryState(db,memoryId)
 if(!m)policyReject('lifecycle decision targets a missing memory',{memoryId})
 if(m.kind==='rule'||m.state!=='live')policyReject('lifecycle policy cannot modify a rule or non-live memory',{memoryId,kind:m.kind,state:m.state})
 if(activePinCount(db,memoryId)>0)policyReject('lifecycle policy cannot modify an actively pinned memory',{memoryId})
 if(payload.mode==='gray'){if(!['workspace','project'].includes(m.scope_kind)||!scopes.includes(m.scope_key))policyReject('gray lifecycle run target is outside whitelisted workspace/project scopes',{memoryId,scopeKind:m.scope_kind})}
 const d=raw.derived; if(!plain(d)||!TEMPERATURES.has(d.temperature)||!VISIBILITIES.has(d.visibility))policyReject('lifecycle applied decision has invalid derived state',{memoryId})
 const details=d.details===undefined?{}:d.details; if(!plain(details))policyReject('lifecycle derived details must be an object',{memoryId})
 const computedAt=d.computedAt===undefined||d.computedAt===null?payload.asOf:d.computedAt; if(typeof computedAt!=='string'||Number.isNaN(Date.parse(computedAt)))policyReject('lifecycle derived computedAt is invalid',{memoryId})
 const reason=opt(d.reason??raw.reason,'derived.reason')
 return {memoryId,action,derived:{temperature:d.temperature,visibility:d.visibility,computedAt,reason,details}}
}

/** Persist one already-evaluated governor run: report, decisions, derived-state changes, lifecycle events and audits atomically. */
export function applyM4LifecycleApplyRun(db,input,ctx={}){
 if(!plain(input))bad('applyRun payload must be a plain object')
 const runId=req(input.runId,'runId'); const policyVersion=req(input.policyVersion,'policyVersion'); const mode=req(input.mode,'mode'); if(!['shadow','gray','on'].includes(mode))bad('mode must be shadow, gray or on')
 const policyHash=opt(input.policyHash,'policyHash'); const requestedMode=opt(input.requestedMode,'requestedMode'); const asOf=isoText(input.asOf,'asOf')??nowStamp(ctx);
 if(!Array.isArray(input.decisions)||!Array.isArray(input.events)||!Array.isArray(input.audits))bad('applyRun requires decisions, events and audits arrays'); if(!plain(input.report))bad('applyRun requires report object')
 const scopes=input.scopes===undefined||input.scopes===null?[]:input.scopes; if(!Array.isArray(scopes)||scopes.some(s=>typeof s!=='string'))bad('applyRun scopes must be an array of strings')
 if(input.policy!==undefined&&input.policy!==null&&!plain(input.policy))bad('applyRun policy must be an object')
 const previous=db.prepare('SELECT * FROM m4_policy_runs WHERE run_id=?').get(runId)
 if(previous){const stored=parsePlainJson(previous.details_json,'policy run details');const meta=stored.meta||{};if(previous.policy_version!==policyVersion||(meta.mode??previous.decision)!==mode||(meta.policyHash??null)!==policyHash)conflict('runId already recorded with a different policyVersion, policyHash or mode',{runId});const report=stored.report??(meta.report)??null;return {ok:true,runId,idempotent:true,previous:{report},appliedCount:meta.appliedCount??0}}
 const actorKind=opt(input.actorKind,'actorKind')??'governor'; const actorId=opt(input.actorId,'actorId')??String(ctx.actorId??ctx.actor??'governor');
 const plan=[]
 for(const raw of input.decisions){const item=validateRunDecision(db,input,raw,scopes);if(item)plan.push(item)}
 for(const it of plan){const d=it.derived;db.prepare('INSERT INTO m4_derived_state(memory_id,temperature,visibility,computed_at,reason,details_json) VALUES(?,?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET temperature=excluded.temperature,visibility=excluded.visibility,computed_at=excluded.computed_at,reason=excluded.reason,details_json=excluded.details_json').run(it.memoryId,d.temperature,d.visibility,d.computedAt,d.reason,JSON.stringify(d.details))}
 for(let i=0;i<input.events.length;i++){const e=input.events[i];if(!plain(e))bad('event '+i+' must be an object');const memoryId=req(e.memoryId??e.memory_id,'event.memoryId');if(!memoryState(db,memoryId))bad('event references an unknown memory',{memoryId});const eventType=req(e.eventType??e.event_type,'event.eventType');if(!RUN_EVENTS.has(eventType))bad('unsupported lifecycle run eventType: '+eventType);const details=e.details===undefined?{}:e.details;if(!plain(details))bad('event details must be an object');const createdAt=isoText(e.createdAt??e.created_at,'event.createdAt')??asOf;const ak=opt(e.actorKind??e.actor_kind,'event.actorKind')??actorKind;const ai=opt(e.actorId??e.actor_id,'event.actorId')??actorId;const rid=opt(e.requestId??e.request_id,'event.requestId')??runId;lifecycle(db,{actorKind:ak,actorId:ai,requestId:rid,now:()=>new Date(createdAt)},memoryId,eventType,e.fromState==null?null:String(e.fromState),e.toState==null?null:String(e.toState),opt(e.reason,'event.reason'),details)}
 for(let i=0;i<input.audits.length;i++){const a=input.audits[i];if(!plain(a))bad('audit '+i+' must be an object');const action=req(a.action,'audit.action');const targetKind=req(a.targetKind??a.target_kind,'audit.targetKind');const targetId=a.targetId===undefined?a.target_id: a.targetId;const at=isoText(a.at??a.ts,'audit.at')??asOf;const ak=opt(a.actorKind??a.actor_kind,'audit.actorKind')??actorKind;const ai=opt(a.actorId??a.actor_id,'audit.actorId')??actorId;const rid=opt(a.requestId,'audit.requestId')??runId;const detail=a.detail===undefined?{}:a.detail;if(!plain(detail))bad('audit detail must be an object');auditEvent(db,{actorKind:ak,actorId:ai,requestId:rid,now:()=>new Date(at)},action,targetKind,targetId==null?null:String(targetId),detail,null)}
 for(const raw of input.decisions){db.prepare('INSERT INTO m4_policy_decisions(decision_id,run_id,subject_kind,subject_id,decision,reason,rule_id,created_at,details_json) VALUES(?,?,?,?,?,?,?,?,?)').run('m4pd_'+crypto.randomUUID(),runId,'m4_memory',String(raw.memoryId??raw.memory_id),String(raw.action),opt(raw.reason,'decision.reason'),opt(raw.ruleId,'decision.ruleId'),asOf,JSON.stringify(raw))}
 const details={report:input.report,meta:{policyVersion,policyHash,mode,requestedMode,asOf,scopes:scopes.slice(),policy:input.policy??null,coverage:input.coverage??null,counts:input.counts??null,warnings:input.warnings??null,appliedCount:plan.length,actorKind,actorId}}
 db.prepare('INSERT INTO m4_policy_runs(run_id,policy_version,actor_kind,actor_id,subject_kind,subject_id,decision,reason,created_at,details_json) VALUES(?,?,?,?,?,?,?,?,?,?)').run(runId,policyVersion,actorKind,actorId,'lifecycle_run',runId,mode,requestedMode??mode,asOf,JSON.stringify(details))
 return {ok:true,runId,idempotent:false,appliedCount:plan.length}
}

function ensureOrdinaryLive(db,memoryId){const m=memoryState(db,memoryId);if(!m)throw persistenceError(ERROR_CODES.M4_NOT_FOUND,'memory not found',{details:{memoryId}});if(m.kind==='rule'||m.state!=='live')policyReject('lifecycle operation requires an ordinary live memory',{memoryId,kind:m.kind,state:m.state});if(activePinCount(db,memoryId)>0)policyReject('lifecycle operation cannot modify an actively pinned memory',{memoryId});return m}
function prevDerived(db,memoryId){return getM4Derived(db,memoryId)||{memoryId,temperature:'cold',visibility:'visible',reason:null,details:{}}}
function writeDerived(db,memoryId,d){db.prepare('INSERT INTO m4_derived_state(memory_id,temperature,visibility,computed_at,reason,details_json) VALUES(?,?,?,?,?,?) ON CONFLICT(memory_id) DO UPDATE SET temperature=excluded.temperature,visibility=excluded.visibility,computed_at=excluded.computed_at,reason=excluded.reason,details_json=excluded.details_json').run(memoryId,d.temperature,d.visibility,d.computedAt,d.reason,JSON.stringify(d.details))}
function priorRequest(db,requestId,eventType,targetId,memoryId){const prior=db.prepare('SELECT * FROM m4_lifecycle_events WHERE request_id=? AND event_type=? ORDER BY created_at ASC,event_id ASC LIMIT 1').get(requestId,eventType);if(!prior)return null;if(prior.memory_id!==memoryId)conflict('requestId already used for another lifecycle target',{requestId});return prior}
function auditIdFor(db,requestId,targetId,memoryId,action){const a=db.prepare('SELECT audit_id FROM m4_audit_events WHERE request_id=? AND action=? AND target_id=? ORDER BY ts ASC,audit_id ASC LIMIT 1').get(requestId,action,memoryId);return a?a.audit_id:null}

export function applyM4LifecycleRestore(db,input,ctx={}){
 if(!plain(input))bad('restore input must be a plain object');const memoryId=req(input.memoryId,'memoryId');const userId=req(input.userId,'userId');const requestId=req(input.requestId,'requestId');if(input.confirm!==true)bad('restore requires confirm:true');const reason=opt(input.reason,'reason')??'explicit user restore';const at=nowStamp(ctx,input.at)
 const prior=priorRequest(db,requestId,'memory.restore',memoryId,memoryId);if(prior){const det=parseJson(prior.details_json,{});if(det&&det.policy==='user_explicit')return {ok:true,memoryId,restored:true,auditId:auditIdFor(db,requestId,memoryId,memoryId,'memory.restore'),idempotent:true}}
 ensureOrdinaryLive(db,memoryId);const prev=prevDerived(db,memoryId);const details={...prev.details,hiddenReason:null,duplicateOf:null,autoHidden:false,lastRestoredAt:at,lastRestoredBy:'user:'+userId,lastRestoreReason:reason};delete details.negatedByUser;delete details.negatedAt;delete details.negatedBySignalId
 writeDerived(db,memoryId,{temperature:'warm',visibility:'visible',reason:'user_restore',computedAt:at,details})
 lifecycle(db,{actorKind:'user',actorId:'user:'+userId,requestId,now:()=>new Date(at)},memoryId,'memory.restore',prev.visibility+':'+prev.temperature,'visible:warm',reason,{policy:'user_explicit'})
 const audit=auditEvent(db,{actorKind:'user',actorId:'user:'+userId,requestId,now:()=>new Date(at)},'memory.restore','m4_memory',memoryId,{policy:'user_explicit'})
 return {ok:true,memoryId,restored:true,auditId:audit.auditId,idempotent:false}
}

export function applyM4LifecycleUserNegate(db,input,ctx={}){
 if(!plain(input))bad('userNegate input must be a plain object');const memoryId=req(input.memoryId,'memoryId');const userId=req(input.userId,'userId');const requestId=req(input.requestId,'requestId');if(input.confirm!==true)bad('userNegate requires confirm:true');const reason=opt(input.reason,'reason')??'explicit user negation';const at=nowStamp(ctx,input.at);if(input.expectedVersionNo!==undefined&&input.expectedVersionNo!==null&&(!Number.isInteger(input.expectedVersionNo)||input.expectedVersionNo<1))bad('expectedVersionNo must be a positive integer')
 const prior=priorRequest(db,requestId,'memory.negated',memoryId,memoryId);if(prior)return {ok:true,memoryId,negated:true,auditId:auditIdFor(db,requestId,memoryId,memoryId,'memory.negate'),idempotent:true}
 const m=ensureOrdinaryLive(db,memoryId);if(input.expectedVersionNo!==undefined&&input.expectedVersionNo!==null&&m.current_version_no!==input.expectedVersionNo)throw persistenceError(ERROR_CODES.M4_VERSION_CONFLICT,'userNegate expectedVersionNo is not the current version',{details:{memoryId,currentVersionNo:m.current_version_no,expectedVersionNo:input.expectedVersionNo}})
 const prev=prevDerived(db,memoryId);const details={...prev.details,hiddenReason:'negated',duplicateOf:null,autoHidden:false,negatedByUser:true,negatedAt:at}
 writeDerived(db,memoryId,{temperature:prev.temperature,visibility:'hidden',reason:'negated',computedAt:at,details})
 lifecycle(db,{actorKind:'user',actorId:'user:'+userId,requestId,now:()=>new Date(at)},memoryId,'memory.negated',prev.visibility+':'+prev.temperature,'hidden:'+prev.temperature,reason,{autoHidden:false})
 const audit=auditEvent(db,{actorKind:'user',actorId:'user:'+userId,requestId,now:()=>new Date(at)},'memory.negate','m4_memory',memoryId,{autoHidden:false})
 return {ok:true,memoryId,negated:true,auditId:audit.auditId,idempotent:false}
}

export function applyM4LifecycleRollback(db,input,ctx={}){
 if(!plain(input))bad('rollback input must be a plain object');const runId=req(input.runId,'runId');const policyVersion=req(input.policyVersion,'policyVersion');if(!['shadow','off'].includes(input.toMode))bad('rollback toMode must be shadow or off');const toMode=input.toMode;const actorKind=req(input.actorKind,'actorKind');const actorId=req(input.actorId,'actorId');const requestId=req(input.requestId,'requestId');const reason=opt(input.reason,'reason')??('forgetting mode rollback to '+toMode);const userId=opt(input.userId,'userId');const asOf=nowStamp(ctx,input.asOf)
 const rows=listM4Derived(db,{});const restoredIds=[]
 for(const d of rows){const m=memoryState(db,d.memoryId);if(!m||m.kind==='rule'||m.state!=='live'||activePinCount(db,d.memoryId)>0)continue;if(d.visibility!=='hidden'||d.details.autoHidden!==true)continue;const details={...d.details,hiddenReason:null,duplicateOf:null,autoHidden:false,lastRestoredAt:asOf,lastRestoredBy:'rollback:'+actorId,policyVersion};writeDerived(db,d.memoryId,{temperature:'warm',visibility:'visible',reason:'rollback_'+toMode,computedAt:asOf,details});lifecycle(db,{actorKind,actorId,requestId,now:()=>new Date(asOf)},d.memoryId,'memory.restore',d.visibility+':'+d.temperature,'visible:warm',reason,{policy:'rollback:'+toMode,policyVersion});auditEvent(db,{actorKind,actorId,requestId,now:()=>new Date(asOf)},'memory.restore','m4_memory',d.memoryId,{policy:'rollback:'+toMode,policyVersion},null);const raw={runId,memoryId:d.memoryId,criterion:'rollback',action:'restore',applied:true,skipReason:null,reason,policyVersion};db.prepare('INSERT INTO m4_policy_decisions(decision_id,run_id,subject_kind,subject_id,decision,reason,rule_id,created_at,details_json) VALUES(?,?,?,?,?,?,?,?,?)').run('m4pd_'+crypto.randomUUID(),runId,'m4_memory',d.memoryId,'restore',reason,null,asOf,JSON.stringify(raw));restoredIds.push(d.memoryId)}
 db.prepare('INSERT OR IGNORE INTO m4_policy_runs(run_id,policy_version,actor_kind,actor_id,subject_kind,subject_id,decision,reason,created_at,details_json) VALUES(?,?,?,?,?,?,?,?,?,?)').run(runId,policyVersion,actorKind,actorId,'rollback',runId,toMode,reason,asOf,JSON.stringify({rollback:true,payload:{runId,policyVersion,toMode,actorKind,actorId,userId,requestId,reason,asOf},restoredIds}))
 return {ok:true,runId,toMode,restoredCount:restoredIds.length,restoredIds,idempotent:false}
}

export function applyM4LifecycleRecordFeedback(db,input,ctx={}){
 if(!plain(input))bad('recordFeedback input must be a plain object');const memoryId=req(input.memoryId??input.targetId,'memoryId');if(input.targetId!==undefined&&input.targetId!==memoryId)bad('feedback targetId must equal memoryId');if(input.action!==undefined&&input.action!=='memory.feedback.recorded')bad('recordFeedback only records memory.feedback.recorded');if(input.targetKind!==undefined&&input.targetKind!=='m4_memory')bad('feedback targetKind must be m4_memory');if(!memoryState(db,memoryId))throw persistenceError(ERROR_CODES.M4_NOT_FOUND,'memory not found',{details:{memoryId}})
 const sig=input.signal??{};if(!plain(sig))bad('feedback signal must be an object');const actorKind=req(input.actorKind??sig.actorKind,'actorKind');if(actorKind!=='user'&&actorKind!=='model')bad('feedback actorKind must be user or model');const actorId=req(input.actorId??sig.actorId,'actorId');const requestId=opt(input.requestId,'requestId');const detailIn=plain(input.detail)?input.detail:{};const kind=input.kind??sig.kind??detailIn.kind;if(!SIGNAL_KINDS.has(kind))bad('invalid feedback signal kind');const signalId=req(sig.signalId??input.signalId??detailIn.signalId??('m4sig_'+crypto.randomUUID()),'signal.signalId');const at=nowStamp(ctx,sig.at??input.at??detailIn.at);const rawSource=sig.sourceRef??input.sourceRef??detailIn.sourceRef;const sourceRef=typeof rawSource==='string'&&rawSource!==''?rawSource:null;const rawWeight=sig.weight??detailIn.weight;if(rawWeight!==undefined&&rawWeight!==null&&(typeof rawWeight!=='number'||!Number.isFinite(rawWeight)))bad('feedback weight must be finite');const weight=rawWeight===undefined?null:rawWeight
 const rows=listM4FeedbackEvents(db,{memoryId});const existing=rows.find(r=>r.detail&&r.detail.signalId===signalId)??(requestId?rows.find(r=>r.requestId===requestId):null);if(existing){const d=existing.detail||{};const sameSignal=(d.signalId===signalId||(requestId&&existing.requestId===requestId))&&d.kind===kind&&existing.actorKind===actorKind&&existing.actorId===actorId&&(weight===null?d.weight===undefined:d.weight===weight);if(!sameSignal)conflict('feedback signalId/requestId already recorded with different facts',{signalId,requestId});const outSignal={signalId:d.signalId,kind:d.kind,at:d.at,actorKind:existing.actorKind,actorId:existing.actorId};if(typeof d.sourceRef==='string'&&d.sourceRef!=='')outSignal.sourceRef=d.sourceRef;if(typeof d.weight==='number')outSignal.weight=d.weight;return {ok:true,auditId:existing.auditId,signal:outSignal,idempotent:true}}
 const detail={signalId,kind,at,sourceRef};if(weight!==null)detail.weight=weight;const audit=auditEvent(db,{actorKind,actorId,requestId,now:()=>new Date(at)},'memory.feedback.recorded','m4_memory',memoryId,detail);const signal={signalId,kind,at,actorKind,actorId};if(sourceRef)signal.sourceRef=sourceRef;if(weight!==null)signal.weight=weight;return {ok:true,auditId:audit.auditId,signal,idempotent:false}
}
