/** Explicit opt-in v5 governed-memory runtime over the single writer. Trusted services only. */
import { openWriteActor } from './write-actor.js'
import { createM2Facade } from './m2-runtime.js'
import { persistenceError, ERROR_CODES } from './errors.js'
import { readStoreState, writeStoreStateAtomic } from './paths.js'
import { M4_SCHEMA_VERSION } from './m4-schema.js'
function plain(value,name){if(value===null||typeof value!=='object'||Array.isArray(value))throw persistenceError(ERROR_CODES.BAD_REQUEST,name+' requires a plain object');return value}
/** Attach the trusted governed-memory facade to an already-open single-writer actor. No database connection is opened here. */
export function attachM4Facade(actor){
  const send=(op,payload,name)=>actor.request({op,payload:payload===undefined?{}:plain(payload,name)})
  const rule={
   createPending(input){return send('m4.rule.createPending',input,'createPending input')},
   submitInitial(input){return send('m4.rule.submitInitial',input,'submitInitial input')},
   confirmFinal(input){return send('m4.rule.confirmFinal',input,'confirmFinal input')},
   recordReview(input){return send('m4.rule.recordReview',input,'recordReview input')},
   recordReviewFailure(input){return send('m4.rule.recordReviewFailure',input,'recordReviewFailure input')},
   recordDecision(input){return send('m4.rule.recordDecision',input,'recordDecision input')},
   activate(input){return send('m4.rule.activate',input,'activate input')},
   activateBatch(input){return send('m4.rule.activateBatch',input,'activateBatch input')},
   withdraw(input){return send('m4.rule.withdraw',input,'withdraw input')},
   supersede(input){return send('m4.rule.withdraw',{...input,userGesture:input.userGesture??'rules_withdraw_api'},'supersede input')},
  }
  const read={
   getMemory(memoryId){return send('m4.read.memory',{memoryId},'getMemory')},
   getRule(ruleId){return send('m4.read.rule',{ruleId},'getRule')},
   listRules(filter={}){return send('m4.read.rules',filter,'listRules filter')},
   listActiveRules(filter={}){return send('m4.read.activeRules',filter,'listActiveRules filter')},
   listRuleVersions(filter){return send('m4.read.ruleVersions',filter,'listRuleVersions filter')},
   listReviews(filter={}){return send('m4.read.reviews',filter,'listReviews filter')},
   listRuleConfirmations(filter={}){return send('m4.read.confirmations',filter,'listRuleConfirmations filter')},
   listRuleDecisions(filter={}){return send('m4.read.decisions',filter,'listDecisions filter')},
   listDecisions(filter={}){return send('m4.read.decisions',filter,'listDecisions filter')},
   listPins(filter={}){return send('m4.read.pins',filter,'listPins filter')},
   listMemories(filter={}){return send('m4.read.memories',filter,'listMemories filter')},
   listLifecycle(filter={}){return send('m4.read.lifecycle',filter,'listLifecycle filter')},
   listAudit(filter={}){return send('m4.read.audit',filter,'listAudit filter')},
   listUsage(filter={}){return send('m4.read.usage',filter,'listUsage filter')},
   listCandidates(filter={}){return send('m4.read.candidates',filter,'listCandidates filter')},
   getDerived(memoryId){return send('m4.read.derivedOne',{memoryId},'getDerived')},
   listDerived(filter={}){return send('m4.read.derived',filter,'listDerived filter')},
   feedbackEvents(filter={}){return send('m4.read.feedback',filter,'feedbackEvents filter')},
  }
  const memory=Object.freeze({createUser(input){return send('m4.memory.createUser',input,'createUser input')},updateUser(input){return send('m4.memory.updateUser',input,'updateUser input')},releasePin(input){return send('m4.memory.releasePin',input,'releasePin input')}})
  const softMemory=Object.freeze({record(input){return send('m4.soft_memory.record',input,'softMemory.record input')}})
  const m4=Object.freeze({rule:Object.freeze(rule),rules:Object.freeze(rule),read:Object.freeze(read),candidates:Object.freeze({nominate(input){return send('m4.candidates.nominate',input,'candidates.nominate input')}}),audit:Object.freeze({append(input){return send('m4.audit.append',input,'audit.append input')},list(filter={}){return send('m4.read.audit',filter,'audit.list filter')}}),usage:Object.freeze({append(input){return send('m4.usage.append',input,'usage.append input')},list(filter={}){return send('m4.read.usage',filter,'usage.list filter')}}),lifecycle:Object.freeze({snapshot(){return send('m4.lifecycle.snapshot',{})},applyRun(input){return send('m4.lifecycle.applyRun',input,'applyRun payload')},restore(input){return send('m4.lifecycle.restore',input,'restore input')},userNegate(input){return send('m4.lifecycle.userNegate',input,'userNegate input')},rollback(input){return send('m4.lifecycle.rollback',input,'rollback input')},recordFeedback(input){return send('m4.lifecycle.recordFeedback',input,'recordFeedback input')}}),memory:Object.freeze(memory),softMemory})
 return m4
}

export async function openM4Runtime(options={}){
 plain(options,'openM4Runtime options')
 const before=readStoreState(options.dataDir)
 if(before.backend!=='sqlite')throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE,'M4 runtime requires an explicitly activated SQLite store marker')
 if(before.schemaVersion>M4_SCHEMA_VERSION)throw persistenceError(ERROR_CODES.SCHEMA_TOO_NEW,'store marker schemaVersion is newer than governed-memory v5',{details:{markerSchemaVersion:before.schemaVersion,supportedVersion:M4_SCHEMA_VERSION}})
 const actor=await openWriteActor({...options,m2:true,m3:true,m4:true,meter:options.meter===true})
 try{
  const marker=readStoreState(options.dataDir)
  if(marker.backend!=='sqlite')throw persistenceError(ERROR_CODES.STORE_NOT_SQLITE,'store marker changed while opening M4')
  if(marker.schemaVersion<M4_SCHEMA_VERSION){const stats=await actor.stats();if(stats.schemaVersion!==M4_SCHEMA_VERSION)throw persistenceError(ERROR_CODES.STORE_SCHEMA_MISMATCH,'M4 runtime opened but database schema is not version 5',{details:{schemaVersion:stats.schemaVersion}});writeStoreStateAtomic(options.dataDir,{...marker,schemaVersion:M4_SCHEMA_VERSION});actor.markerUpgradedTo=M4_SCHEMA_VERSION}
  actor.m2=createM2Facade(actor);actor.m4=attachM4Facade(actor);return actor
 }catch(error){try{await actor.close()}catch{}throw error}
}
export default openM4Runtime
