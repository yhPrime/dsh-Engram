/** M2 write operations registered into the single-writer actor only when opened with { m2: true }. All run in one BEGIN IMMEDIATE transaction. */
import { createM2Repository } from './m2-repository.js'
import { plainObject, bad } from './m2-common.js'

function payloadOf(ctx) { if (!plainObject(ctx.payload)) throw bad('payload must be a plain object'); return ctx.payload }
function inputOf(ctx) { const p = payloadOf(ctx); return plainObject(p.input) ? { ...p, ...p.input } : p }
const repoOps = {
  'm2.event.append': (repo, ctx) => repo.appendEvent(payloadOf(ctx)),
  'm2.thread.create': (repo, ctx) => repo.createThread(payloadOf(ctx)),
  'm2.thread.start': (repo, ctx) => repo.startThread(payloadOf(ctx)),
  'm2.thread.archive': (repo, ctx) => { const p = payloadOf(ctx); return repo.archiveThread(p.threadId ?? p.thread_id, p.options ?? p) },
  'm2.evidence.add': (repo, ctx) => repo.addEvidence(payloadOf(ctx)),
  'm2.evidence.supersede': (repo, ctx) => { const p = payloadOf(ctx); return repo.supersedeEvidence(p.evidenceId ?? p.oldId, p.supersededBy ?? p.newId, { at: p.at }) },
  'm2.evidence.recheck': (repo, ctx) => { const p = payloadOf(ctx); return repo.recheckEvidence(p.evidenceId, { actualHash: p.actualHash, locator: p.locator, verifyEventId: p.verifyEventId, at: p.at }) },
  'm2.revision.propose': (repo, ctx) => { const p = payloadOf(ctx); return repo.proposeRevision(p.threadId ?? p.thread_id, p.input ?? p) },
  'm2.revision.commit': (repo, ctx) => { const p = payloadOf(ctx); return repo.commitRevision(p.candidateId ?? p.candidate_id, p.options ?? { at: p.at, revisionId: p.revisionId, supersedesRevisionId: p.supersedesRevisionId }) },
  'm2.revision.reject': (repo, ctx) => { const p = payloadOf(ctx); return repo.rejectCandidate(p.candidateId, { reason: p.reason, at: p.at }) },
  'm2.delivery.reserve': (repo, ctx) => repo.reserveDelivery(payloadOf(ctx)),
  'm2.delivery.transition': (repo, ctx) => { const p = payloadOf(ctx); return repo.applyDeliveryEvent(p.deliveryId, p.event, p.options ?? {}) },
  'm2.delivery.reconcile': (repo, ctx) => { const p = payloadOf(ctx); return repo.reconcileDelivery(p.deliveryId, p.event, p.options ?? {}) },
  'm2.delivery.retry': (repo, ctx) => { const p = payloadOf(ctx); return repo.retryDelivery(p.deliveryId, { at: p.at, reasonCode: p.reasonCode }) },
  'm2.binding.apply': (repo, ctx) => repo.applyBindingDecision(payloadOf(ctx)),
  'm2.binding.select': (repo, ctx) => repo.selectBinding(payloadOf(ctx)),
  'm2.binding.release': (repo, ctx) => { const p = payloadOf(ctx); return repo.releaseBinding(p.bindingId, { reason: p.reason, at: p.at }) },
}
export const M2_PERSISTENCE_OPS = Object.freeze(Object.fromEntries(Object.entries(repoOps).map(([name, fn]) => [name, Object.freeze({ transaction: 'immediate', run(ctx) { if (!ctx || !ctx.db) throw bad('worker database context required'); return fn(createM2Repository(ctx.db, ctx), ctx) } })])))
export const M2_OP_NAMES = Object.freeze(Object.keys(M2_PERSISTENCE_OPS))
