/** Trusted M4 lifecycle persistence operations. Never expose to model-facing tools. */
import { m4LifecycleSnapshot, applyM4LifecycleApplyRun, applyM4LifecycleRestore, applyM4LifecycleUserNegate, applyM4LifecycleRollback, applyM4LifecycleRecordFeedback } from './m4-lifecycle-repository.js'
const tx=(run)=>({transaction:'immediate',run})
export const M4_LIFECYCLE_OPS=Object.freeze({
 'm4.lifecycle.snapshot':{transaction:'none',run:(c)=>m4LifecycleSnapshot(c.db)},
 'm4.lifecycle.applyRun':tx((c)=>applyM4LifecycleApplyRun(c.db,c.payload,c)),
 'm4.lifecycle.restore':tx((c)=>applyM4LifecycleRestore(c.db,c.payload,c)),
 'm4.lifecycle.userNegate':tx((c)=>applyM4LifecycleUserNegate(c.db,c.payload,c)),
 'm4.lifecycle.rollback':tx((c)=>applyM4LifecycleRollback(c.db,c.payload,c)),
 'm4.lifecycle.recordFeedback':tx((c)=>applyM4LifecycleRecordFeedback(c.db,c.payload,c)),
 'm4.read.derivedOne':tx((c)=>m4LifecycleRead(c)),
 'm4.read.derived':tx((c)=>reads(c).listDerived(c.payload)),
 'm4.read.feedback':tx((c)=>reads(c).feedbackEvents(c.payload)),
})
import * as repo from './m4-repository.js'
function reads(c){return repo.createM4ReadRepository(c.db,{...c,actorKind:c.actorKind??'service',actorId:c.actorId??c.actor??'service'})}
function m4LifecycleRead(c){return reads(c).getDerived(c.payload.memoryId)}
