/** Trusted actor.m4 operations. Never import this module from model-facing tools. */
import * as repo from './m4-repository.js'
import { M4_LIFECYCLE_OPS } from './m4-lifecycle-ops.js'
import { applyM4SoftMemoryRecord } from './m4-soft-memory-repository.js'
import { TASK_CONTINUITY_OPS } from '../v14/task-continuity-store.js'
const tx=(run)=>({transaction:'immediate',run})
function ctxFor(c,p={}){return {...c,actorKind:c.actorKind??'service',actorId:c.actorId??c.actor??'service',requestId:p.requestId??c.requestId??null}}
function reads(c){return repo.createM4ReadRepository(c.db,ctxFor(c))}
export const M4_PERSISTENCE_OPS=Object.freeze({
 ...M4_LIFECYCLE_OPS,
 'm4.rule.createPending':tx((c)=>repo.applyM4CreatePendingRule(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.submitInitial':tx((c)=>repo.applyM4SubmitInitial(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.confirmFinal':tx((c)=>repo.applyM4ConfirmFinal(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.recordReview':tx((c)=>repo.applyM4RecordReview(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.recordReviewFailure':tx((c)=>repo.applyM4RecordReviewFailure(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.recordDecision':tx((c)=>repo.applyM4RecordDecision(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.activate':tx((c)=>repo.applyM4Activate(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.activateBatch':tx((c)=>repo.applyM4ActivateBatch(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.rule.withdraw':tx((c)=>repo.applyM4Withdraw(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.candidates.nominate':tx((c)=>repo.applyM4Nominate(c.db,c.payload,ctxFor(c,c.payload))),
 // Trusted user ordinary-memory primitives (authentication belongs to memory-service; never imported from model tools).
 'm4.memory.createUser':tx((c)=>repo.applyM4UserCreate(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.memory.updateUser':tx((c)=>repo.applyM4UserUpdate(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.memory.releasePin':tx((c)=>repo.applyM4UserReleasePin(c.db,c.payload,ctxFor(c,c.payload))),
  // Additive v1.4 automatic ordinary soft memory (trusted service only; untrusted model output is validated before this call).
  'm4.soft_memory.record':tx((c)=>applyM4SoftMemoryRecord(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.audit.append':tx((c)=>repo.applyM4AuditAppend(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.usage.append':tx((c)=>repo.applyM4UsageAppend(c.db,c.payload,ctxFor(c,c.payload))),
 'm4.read.memory':tx((c)=>reads(c).getMemory(c.payload.memoryId)),
 'm4.read.rule':tx((c)=>reads(c).getRule(c.payload.ruleId)),
 'm4.read.rules':tx((c)=>reads(c).listRules(c.payload)),
 'm4.read.activeRules':tx((c)=>reads(c).listActiveRules(c.payload)),
 'm4.read.ruleVersions':tx((c)=>reads(c).listRuleVersions(c.payload)),
 'm4.read.reviews':tx((c)=>reads(c).listReviews(c.payload)),
 'm4.read.confirmations':tx((c)=>reads(c).listRuleConfirmations(c.payload)),
 'm4.read.decisions':tx((c)=>reads(c).listDecisions(c.payload)),
 'm4.read.pins':tx((c)=>reads(c).listPins(c.payload)),
 'm4.read.memories':tx((c)=>reads(c).listMemories(c.payload)),
 'm4.read.lifecycle':tx((c)=>reads(c).listLifecycle(c.payload)),
 'm4.read.audit':tx((c)=>reads(c).listAudit(c.payload)),
 'm4.read.usage':tx((c)=>reads(c).listUsage(c.payload)),
 'm4.read.candidates':tx((c)=>reads(c).listCandidates(c.payload)),
  // Additive v1.4 durable task-continuity receipts (trusted host services only; existing ops unchanged).
  ...TASK_CONTINUITY_OPS,
});
