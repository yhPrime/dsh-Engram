/**
 * Bounded legacy M2 cleanup plan used only while rebuilding an M4 hard-erase staging DB.
 * Rows are never mutated in place: taint is computed from the read-only source DB and the
 * staging copy skips tainted rows / rewrites derived pointers before insertion.
 * No raw target text is returned in the audit summary.
 */
export const LEGACY_M2_ERASE_VERSION = 'm4-hard-erase-legacy-m2-v1'
const TABLES = ['work_threads','work_events','work_evidence_refs','work_revision_candidates','work_revisions','work_deliveries','work_delivery_attempts','work_bindings','work_binding_decisions']
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const arr = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : [] } catch { return [] } }
const obj = (s) => { try { const v = JSON.parse(s); return isObj(v) ? v : {} } catch { return {} } }
export function normalizeLegacyText(value) { return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim() }
function tokensOf(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return []
  let s = String(value).trim().toLowerCase(); if (!s) return []
  const out = new Set([s]); let changed = true
  while (changed) { changed = false; for (const p of ['turn:', 'pre-step:']) if (s.startsWith(p) && s.length > p.length) { s = s.slice(p.length).trim(); if (!out.has(s)) out.add(s); changed = true } }
  for (const x of [...out]) { if (/^\d+$/.test(x)) { const n = String(Number(x)); out.add(n) } }
  return [...out]
}
function provenanceOf(versions) {
  const map = new Map()
  for (const v of versions) {
    const meta = obj(v.metadata_json); const soft = isObj(meta.softMemory) ? meta.softMemory : null
    if (!soft || soft.automatic !== true) continue
    const refs = arr(v.source_refs_json)
    for (const ref of refs) {
      if (typeof ref !== 'string') continue
      const m = /^conversation:session=([^#]+)#turn=(.+)$/.exec(ref); if (!m) continue
      const sid = m[1], ts = tokensOf(m[2]); if (!sid || !ts.length) continue
      if (!map.has(sid)) map.set(sid, new Set()); for (const t of ts) map.get(sid).add(t)
    }
  }
  return map
}
function stringsIn(value, out) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const x of value) stringsIn(x, out)
  else if (isObj(value)) for (const x of Object.values(value)) stringsIn(x, out)
  return out
}
export function createLegacyM2ErasePlan(sourceDb, memoryId) {
  const tables = new Set(sourceDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name))
  if (!TABLES.every((t) => tables.has(t))) return { active: false, reason: 'legacy-tables-absent', exclude: () => false, transform: (_t, r) => r, summary: () => ({ active: false, version: LEGACY_M2_ERASE_VERSION }), patterns: () => [] }
  const versions = sourceDb.prepare('SELECT * FROM m4_memory_versions WHERE memory_id=? ORDER BY revision ASC').all(memoryId)
  const targets = [...new Set(versions.map((v) => v.text).filter((s) => typeof s === 'string' && s.length > 0))]
  const normalizedTargets = [...new Set(targets.map(normalizeLegacyText).filter(Boolean))]
  const provenance = provenanceOf(versions)
  if (!provenance.size) return { active: false, reason: 'no-trusted-automatic-provenance', exclude: () => false, transform: (_t, r) => r, summary: () => ({ active: false, version: LEGACY_M2_ERASE_VERSION, reason: 'no-trusted-automatic-provenance' }), patterns: () => targets }
  const data = { threads: sourceDb.prepare('SELECT * FROM work_threads').all(), events: sourceDb.prepare('SELECT * FROM work_events').all(), evidence: sourceDb.prepare('SELECT * FROM work_evidence_refs').all(), candidates: sourceDb.prepare('SELECT * FROM work_revision_candidates').all(), revisions: sourceDb.prepare('SELECT * FROM work_revisions').all(), deliveries: sourceDb.prepare('SELECT * FROM work_deliveries').all(), attempts: sourceDb.prepare('SELECT * FROM work_delivery_attempts').all(), bindings: sourceDb.prepare('SELECT * FROM work_bindings').all(), decisions: sourceDb.prepare('SELECT * FROM work_binding_decisions').all() }
  const containsTarget = (text) => { if (typeof text !== 'string' || !text) return false; if (targets.some((t) => text.includes(t))) return true; const n = normalizeLegacyText(text); return normalizedTargets.some((t) => n.includes(t)) }
  const jsonLeaks = (raw) => stringsIn(obj(raw), []).some(containsTarget)
  // Semantic strings introduced by tainted candidates/revisions but absent from all safe
  // rows are treated as derived legacy content too (e.g. an old preference copied into a
  // later event payload or the accumulated thread continuity). Matching is normalized and
  // bounded to whole stored strings of at least four characters; it is not a semantic model.
  let derivedNormTerms = []
  const deriveNormTerms = () => {
    const safe = new Set(), tainted = new Set()
    const collect = (raw, isTainted) => { for (const s of stringsIn(obj(raw), [])) { const n = normalizeLegacyText(s); if (n) (isTainted ? tainted : safe).add(n) } }
    for (const c of data.candidates) collect(c.content_json, tCandidates.has(c.candidate_id))
    for (const r of data.revisions) collect(r.content_json, tRevisions.has(r.revision_id))
    return [...tainted].filter((n) => n.length >= 4 && !safe.has(n))
  }
  const semanticLeak = (value) => {
    if (typeof value === 'string') return containsTarget(value) || (normalizeLegacyText(value) && derivedNormTerms.some((t) => normalizeLegacyText(value).includes(t)))
    for (const s of stringsIn(value, [])) if (semanticLeak(s)) return true
    return false
  }
  const tEvents = new Set(), tEvidence = new Set(), tCandidates = new Set(), tRevisions = new Set(), tThreads = new Set()
  for (const e of data.events) {
    const p = obj(e.payload_json); const sid = typeof p.sessionId === 'string' ? p.sessionId : null; if (!sid || !provenance.has(sid)) continue
    const ts = provenance.get(sid); const ptr = isObj(p.sourcePointer) ? p.sourcePointer : {}
    const vals = [ptr.turn, ptr.turnKey, ptr.turnId, p.turn, p.turnKey, p.turnId, p.turnNo]
    if (vals.some((v) => tokensOf(v).some((t) => ts.has(t)))) tEvents.add(e.log_seq)
  }
  const eventIdBySeq = new Map(data.events.map((e) => [e.log_seq, e.event_id]))
  const seqByEventId = new Map(data.events.map((e) => [e.event_id, e.log_seq]))
  const addEventIds = (ids) => { for (const id of ids) if (seqByEventId.has(id)) tEvents.add(seqByEventId.get(id)) }
  for (let iter = 0; iter < 10000; iter++) {
    let changed = false; const add = (s, v) => { if (!s.has(v)) { s.add(v); changed = true } }
    derivedNormTerms = deriveNormTerms()
    // Dropped threads contaminate every child row; this is only reached when no safe revision remains.
    for (const r of data.events) if ((r.thread_id && tThreads.has(r.thread_id)) || semanticLeak(obj(r.payload_json))) add(tEvents, r.log_seq)
    for (const r of data.evidence) if (tThreads.has(r.thread_id)) add(tEvidence, r.evidence_id)
    for (const r of data.candidates) if (tThreads.has(r.thread_id)) add(tCandidates, r.candidate_id)
    for (const r of data.revisions) if (tThreads.has(r.thread_id)) add(tRevisions, r.revision_id)
    for (const c of data.candidates) {
      const refs = arr(c.evidence_refs_json), src = arr(c.source_event_ids_json)
      if (src.some((id) => seqByEventId.has(id) && tEvents.has(seqByEventId.get(id))) || refs.some((id) => tEvidence.has(id)) || (c.base_revision_id && tRevisions.has(c.base_revision_id)) || (c.committed_revision_id && tRevisions.has(c.committed_revision_id)) || semanticLeak(obj(c.content_json))) add(tCandidates, c.candidate_id)
    }
    for (const r of data.revisions) {
      const refs = arr(r.evidence_refs_json), src = arr(r.source_event_ids_json)
      if (src.some((id) => seqByEventId.has(id) && tEvents.has(seqByEventId.get(id))) || refs.some((id) => tEvidence.has(id)) || (r.candidate_id && tCandidates.has(r.candidate_id)) || (r.parent_revision_id && tRevisions.has(r.parent_revision_id)) || (r.supersedes_revision_id && tRevisions.has(r.supersedes_revision_id)) || (r.superseded_by_revision_id && tRevisions.has(r.superseded_by_revision_id)) || semanticLeak(obj(r.content_json))) add(tRevisions, r.revision_id)
    }
    // Candidate and committed revision form one two-way provenance pair.
    for (const c of data.candidates) if (tCandidates.has(c.candidate_id) && c.committed_revision_id) add(tRevisions, c.committed_revision_id)
    for (const r of data.revisions) if (tRevisions.has(r.revision_id) && r.candidate_id) add(tCandidates, r.candidate_id)
    for (const c of data.candidates) if (tCandidates.has(c.candidate_id) && c.committed_revision_id) add(tRevisions, c.committed_revision_id)
    const referencedEvidence = new Set()
    for (const c of data.candidates) if (tCandidates.has(c.candidate_id)) for (const id of arr(c.evidence_refs_json)) referencedEvidence.add(id)
    for (const r of data.revisions) if (tRevisions.has(r.revision_id)) for (const id of arr(r.evidence_refs_json)) referencedEvidence.add(id)
    for (const e of data.evidence) {
      if (tThreads.has(e.thread_id) || tEvents.has(seqByEventId.get(e.source_event_id)) || (e.verified_by_event_id && tEvents.has(seqByEventId.get(e.verified_by_event_id))) || referencedEvidence.has(e.evidence_id) || (e.superseded_by && tEvidence.has(e.superseded_by)) || semanticLeak(e.locator)) add(tEvidence, e.evidence_id)
      if (tEvidence.has(e.evidence_id) && e.evidence_id) referencedEvidence.add(e.evidence_id)
    }
    // Evidence supersession links both directions; an older surviving row must not point at removed evidence.
    for (const e of data.evidence) if (e.superseded_by && tEvidence.has(e.superseded_by)) add(tEvidence, e.evidence_id)
    for (const th of data.threads) {
      const revs = data.revisions.filter((r) => r.thread_id === th.thread_id)
      const safe = revs.some((r) => !tRevisions.has(r.revision_id))
      const touched = arr(th.source_event_ids_json).some((id) => seqByEventId.has(id) && tEvents.has(seqByEventId.get(id))) || semanticLeak(th.title)
      const orphaned = !safe && (revs.length > 0 || data.events.some((e) => e.thread_id === th.thread_id && tEvents.has(e.log_seq)) || data.candidates.some((c) => c.thread_id === th.thread_id && tCandidates.has(c.candidate_id)) || data.evidence.some((e) => e.thread_id === th.thread_id && tEvidence.has(e.evidence_id)))
      // A thread with a safe revision can be repaired from that revision (including its
      // continuity below). Without one, any accumulated-continuity leak drops the thread.
      if (touched || orphaned || (!safe && semanticLeak(obj(th.continuity_json)))) add(tThreads, th.thread_id)
    }
    if (!changed) break
  }
  const safeRevisionFor = (threadId) => data.revisions.filter((r) => r.thread_id === threadId && !tRevisions.has(r.revision_id)).sort((a, b) => b.revision_no - a.revision_no)[0] || null
  const droppedDeliveries = new Set(data.deliveries.filter((d) => tRevisions.has(d.revision_id) || tThreads.has(d.thread_id)).map((d) => d.delivery_id))
  const taintedCandidateIds = tCandidates, taintedRevisionIds = tRevisions
  const decisionLeaks = (d) => semanticLeak(obj(d.basis_json)) || semanticLeak(obj(d.candidates_json)) || semanticLeak(obj(d.exclusions_json)) || semanticLeak(d.reason || '')
  const safeContinuityOf = (threadId) => { const safe = safeRevisionFor(threadId); if (!safe) return null; const c = obj(safe.content_json).continuity; return isObj(c) ? c : {} }
  const summary = { active: true, version: LEGACY_M2_ERASE_VERSION, taintedEvents: tEvents.size, taintedEvidence: tEvidence.size, taintedCandidates: tCandidates.size, taintedRevisions: tRevisions.size, droppedThreads: tThreads.size, droppedDeliveries: droppedDeliveries.size, droppedAttempts: data.attempts.filter((a) => droppedDeliveries.has(a.delivery_id)).length, droppedBindings: data.bindings.filter((b) => tThreads.has(b.thread_id)).length, droppedDecisions: data.decisions.filter((d) => tThreads.has(d.thread_id) || (d.thread_revision_id && tRevisions.has(d.thread_revision_id)) || arr(d.evidence_event_seqs_json).some((s) => tEvents.has(s)) || decisionLeaks(d)).length, rolledBackThreads: data.threads.filter((th) => !tThreads.has(th.thread_id) && tRevisions.has(th.current_revision_id)).length, restoredBindings: data.bindings.filter((b) => !tThreads.has(b.thread_id) && b.thread_revision_id && tRevisions.has(b.thread_revision_id)).length, resetContinuities: data.threads.filter((th) => !tThreads.has(th.thread_id) && safeRevisionFor(th.thread_id) && th.continuity_json !== JSON.stringify(safeContinuityOf(th.thread_id))).length }
  const excluded = (table, r) => {
    switch (table) {
      case 'work_threads': return tThreads.has(r.thread_id)
      case 'work_events': return tEvents.has(r.log_seq)
      case 'work_evidence_refs': return tEvidence.has(r.evidence_id)
      case 'work_revision_candidates': return tCandidates.has(r.candidate_id)
      case 'work_revisions': return tRevisions.has(r.revision_id)
      case 'work_deliveries': return droppedDeliveries.has(r.delivery_id)
      case 'work_delivery_attempts': return droppedDeliveries.has(r.delivery_id)
      case 'work_bindings': return tThreads.has(r.thread_id)
      case 'work_binding_decisions': return tThreads.has(r.thread_id) || (r.thread_revision_id && tRevisions.has(r.thread_revision_id)) || arr(r.evidence_event_seqs_json).some((s) => tEvents.has(s)) || arr(r.candidates_json).some((c) => isObj(c) && tThreads.has(c.threadId ?? c.thread_id)) || decisionLeaks(r)
      default: return false
    }
  }
  const transform = (table, r) => {
    if (table === 'work_threads') {
      const safe = safeRevisionFor(r.thread_id); if (!safe) return r
      const seqs = data.events.filter((e) => e.thread_id === r.thread_id && !tEvents.has(e.log_seq)).map((e) => e.log_seq)
      const next = { ...r, current_revision_id: safe.revision_id, revision_no: safe.revision_no, last_event_seq: seqs.length ? Math.max(...seqs) : 0 }
      next.source_event_ids_json = JSON.stringify(arr(r.source_event_ids_json).filter((id) => !(seqByEventId.has(id) && tEvents.has(seqByEventId.get(id)))))
      // Never carry forward continuity accumulated by a superseded/tainted revision. The
      // only surviving continuity is the validated safe revision's own object (or {}).
      next.continuity_json = JSON.stringify(safeContinuityOf(r.thread_id))
      return next
    }
    if (table === 'work_revisions') { const next = { ...r }; if (next.superseded_by_revision_id && tRevisions.has(next.superseded_by_revision_id)) next.superseded_by_revision_id = null; return next }
    if (table === 'work_bindings') {
      const safe = safeRevisionFor(r.thread_id); const next = { ...r }
      if (safe && (r.thread_revision_id === null || r.thread_revision_id === undefined || tRevisions.has(r.thread_revision_id) || !data.revisions.some((x) => x.revision_id === r.thread_revision_id))) { next.thread_revision_id = safe.revision_id; next.thread_revision_no = safe.revision_no; if ('thread_as_of_seq' in r) next.thread_as_of_seq = safe.as_of_seq }
      next.evidence_event_seqs_json = JSON.stringify(arr(r.evidence_event_seqs_json).filter((s) => !tEvents.has(s)))
      return next
    }
    return r
  }
  Object.defineProperty(summary, 'taintedRevisions', { value: tRevisions.size })
  return { active: true, exclude: excluded, transform, summary: () => summary, patterns: () => targets, debugSets: { tEvents, tEvidence, tCandidates, tRevisions, tThreads } }
}
export default createLegacyM2ErasePlan
