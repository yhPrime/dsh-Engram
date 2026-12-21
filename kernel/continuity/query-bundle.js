/**
 * M3 query context bundle (pure).
 *
 * Builds the contextual query input for retrieval from the committed work view,
 * the current binding, the real user utterance and explicitly supplied source
 * availability. It never reads a database, clock or random source, never
 * writes storage, and never fabricates a goal from the utterance. Only the
 * eight semantic work fields are projected; counters and pointers stay in
 * provenance.
 */
import { createHash } from 'node:crypto'

export const QUERY_BUNDLE_SCHEMA_VERSION = 1

/** Declared retrieval-source domains. A missing report is recorded as unavailable, never assumed. */
export const BUNDLE_SOURCE_DOMAINS = Object.freeze([
  Object.freeze({ id: 'memory.experience', domain: 'memory' }),
  Object.freeze({ id: 'memory.gam', domain: 'memory' }),
  Object.freeze({ id: 'memory.deliverable', domain: 'memory' }),
  Object.freeze({ id: 'memory.decision', domain: 'memory' }),
  Object.freeze({ id: 'memory.alias', domain: 'memory' }),
  Object.freeze({ id: 'model.embed', domain: 'model' }),
  Object.freeze({ id: 'model.rerank', domain: 'model' }),
])

const SOURCE_STATUSES = new Set(['available', 'unavailable', 'degraded'])
const TEXT_KEYS = Object.freeze(['text', 'statement', 'summary', 'description', 'message', 'claim', 'name', 'label', 'content', 'title', 'decision', 'choice', 'next_step', 'action', 'step', 'path'])

function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex')
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function textOf(value) {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (!isRecord(value)) return ''
  for (const key of TEXT_KEYS) {
    if (typeof value[key] === 'string' && value[key].trim() !== '') return value[key].trim()
  }
  return ''
}

function asList(value) {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** Convert view list entries to compact {text, verified?, evidenceRefIds?} items. */
export function bundleItems(value, { onlyVerified = false } = {}) {
  const out = []
  const seen = new Set()
  for (const raw of asList(value)) {
    const text = textOf(raw)
    if (!text) continue
    const object = isRecord(raw)
    const verified = object && (raw.verification === 'verified' || raw.verified === true)
    if (onlyVerified && !verified) continue
    const item = { text }
    if (verified) item.verified = true
    const refs = object ? (raw.evidenceRefIds || raw.evidenceRefs || raw.evidence_refs || raw.evidence_refs_ids || raw.evidence) : null
    if (Array.isArray(refs)) {
      const ids = [...new Set(refs.map((ref) => (typeof ref === 'string' ? ref : (isRecord(ref) ? (ref.evidenceId || ref.id) : null))).filter((id) => typeof id === 'string' && id !== ''))].sort()
      if (ids.length) item.evidenceRefIds = ids
    }
    const key = JSON.stringify(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(Object.freeze(item))
  }
  return Object.freeze(out)
}

function mapKind(kind) {
  switch (kind) {
    case 'document': case 'artifact': case 'file': return 'artifact'
    case 'report': return 'report'
    case 'decision': return 'decision'
    case 'commit': return 'commit'
    case 'thread': return 'thread'
    case 'deliverable': default: return 'deliverable'
  }
}

/** Normalize one long-term memory row/ref into the bundle Ref shape (pointers only, no body). */
export function bundleRef(raw, { scopeKey = null, verification = 'unknown' } = {}) {
  if (typeof raw === 'string') {
    const id = raw
    return Object.freeze({ type: 'deliverable', id, title: '', verification: 'unknown', scopeKey })
  }
  if (!isRecord(raw)) return null
  const type = mapKind(raw.type || raw.item_kind || raw.itemKind || raw.kind || 'deliverable')
  const id = raw.id || raw.itemId || raw.item_id || raw.evidenceId || raw.path || raw.locator_path || raw.locatorPath
  if (typeof id !== 'string' || id === '') return null
  const ref = {
    type,
    id,
    title: typeof raw.title === 'string' ? raw.title : (typeof raw.name === 'string' ? raw.name : ''),
    verification: raw.verification || verification,
    scopeKey: raw.scopeKey || raw.scope_key || scopeKey,
  }
  const p = raw.path || raw.locator_path || raw.locatorPath || raw.locator
  if (typeof p === 'string' && p !== '') ref.path = p
  const commit = raw.commitSha || raw.commit_sha || raw.sha
  if (typeof commit === 'string' && commit !== '') { ref.commitSha = commit; ref.type = 'commit' }
  const hash = raw.contentHash || raw.content_hash || raw.sha256
  if (typeof hash === 'string' && hash !== '') ref.contentHash = hash
  if (typeof raw.itemKind === 'string') ref.itemKind = raw.itemKind
  else if (typeof raw.item_kind === 'string') ref.itemKind = raw.item_kind
  const threadId = raw.originThreadId || raw.origin_thread_id || raw.threadId || raw.thread_id
  if (typeof threadId === 'string' && threadId !== '') ref.originThreadId = threadId
  const revId = raw.originRevisionId || raw.origin_revision_id
  if (typeof revId === 'string' && revId !== '') ref.originRevisionId = revId
  const at = raw.observedAt || raw.observed_at || raw.createdAt || raw.created_at || raw.updatedAt || raw.updated_at
  if (typeof at === 'string' && at !== '') ref.observedAt = at
  return ref
}

function refKey(ref) { return String(ref.type) + ':' + String(ref.id) }

function mergeRefs(primary, secondary) {
  const out = []
  const seen = new Set()
  for (const list of [primary, secondary]) {
    for (const raw of asList(list)) {
      const ref = bundleRef(raw)
      if (!ref) continue
      const key = refKey(ref)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(ref)
    }
  }
  return Object.freeze(out)
}

function deriveDeliverableRef(item, scopeKey, index) {
  if (!isRecord(item)) return null
  const verified = item.verification === 'verified' || item.verified === true
  if (!verified) return null
  if (item.status === 'pending_review' || item.status === 'rejected' || item.invalidReason) return null
  const path = typeof item.path === 'string' && item.path.trim() ? item.path.trim() : null
  const id = item.id || item.deliverableId || item.deliverable_id || (path ? 'deliverable:' + path : null) || 'deliverable:item:' + index
  const ref = {
    type: path && /\.(md|markdown|txt|json|pdf|docx?|xlsx?|csv|pptx?|html?)$/i.test(path) ? 'report' : 'artifact',
    id: String(id),
    title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : (path || String(id)),
    verification: 'verified',
    scopeKey,
  }
  if (path) ref.path = path
  if (typeof item.contentHash === 'string') ref.contentHash = item.contentHash
  else if (typeof item.sha256 === 'string') ref.contentHash = item.sha256
  const refs = item.evidenceRefIds || item.evidenceRefs || item.evidence_refs || item.evidence
  if (Array.isArray(refs)) {
    const ids = refs.map((r) => (typeof r === 'string' ? r : (isRecord(r) ? r.evidenceId || r.id : null))).filter((x) => typeof x === 'string' && x !== '')
    if (ids.length) ref.evidenceRefIds = [...new Set(ids)].sort()
  }
  return ref
}

function normalizeSource(entry) {
  if (!isRecord(entry)) return null
  const id = typeof entry.id === 'string' ? entry.id : null
  if (!id) return null
  const status = SOURCE_STATUSES.has(entry.status)
    ? entry.status
    : (entry.available === true ? 'available' : 'unavailable')
  const out = { id, domain: typeof entry.domain === 'string' ? entry.domain : 'memory', status }
  const reason = entry.reason || entry.error
  if (status !== 'available' && reason !== undefined && reason !== null) out.reason = String(typeof reason === 'string' ? reason : (reason.code || reason.message || 'unavailable')).slice(0, 200)
  return Object.freeze(out)
}

/** Deterministic JSON (sorted keys, undefined omitted) for hashing and query identity. */
export function canonicalStringify(value) {
  if (value === null) return 'null'
  const type = typeof value
  if (type === 'string') return JSON.stringify(value)
  if (type === 'number') return Number.isFinite(value) ? JSON.stringify(Object.is(value, -0) ? 0 : value) : 'null'
  if (type === 'boolean') return value ? 'true' : 'false'
  if (type === 'undefined' || type === 'function' || type === 'symbol') return 'null'
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalStringify(v)).join(',') + ']'
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalStringify(value[k])).join(',') + '}'
}

export function sha256Hex(text) { return sha256Text(text) }

export function bundleHashOf(bundle) {
  if (!isRecord(bundle)) return null
  const copy = { ...bundle }
  delete copy.bundleHash
  delete copy.bundleId
  return sha256Text(canonicalStringify(copy))
}

/**
 * @param {object} input
 * @param {object} input.view committed work view (M2 getWorkView)
 * @param {object} [input.revision] revision pointer {revisionId, revisionNo, revisionHash, asOfSeq}
 * @param {object} [input.binding] active binding {bindingId, threadId, workspaceKey}
 * @param {string} input.scopeKey canonical scope key for the current work domain
 * @param {object|null} [input.observation] extractPreStepObservation result (real user utterance)
 * @param {Array} [input.verifiedArtifacts] verified deliverables/decisions/commits (M3 index rows or M2 deterministic refs)
 * @param {Array} [input.claimedArtifacts] claimed refs (hints only; never fact anchors)
 * @param {Array} [input.retrievalSources] [{id, domain, status, reason?}]
 * @param {Array} [input.corrections] recent user corrections
 */
export function buildQueryContextBundle(input = {}) {
  if (!isRecord(input)) throw new TypeError('buildQueryContextBundle requires an input object')
  const view = isRecord(input.view) ? input.view : {}
  const revision = isRecord(input.revision) ? input.revision : {}
  const bindingIn = isRecord(input.binding) ? input.binding : null
  const observation = isRecord(input.observation) ? input.observation : null
  const scopeKey = typeof input.scopeKey === 'string' && input.scopeKey.trim()
    ? input.scopeKey.trim()
    : (typeof view.workspace_key === 'string' ? view.workspace_key : '')
  const workspaceKey = typeof input.workspaceKey === 'string' && input.workspaceKey.trim()
    ? input.workspaceKey.trim()
    : (bindingIn && typeof bindingIn.workspaceKey === 'string' ? bindingIn.workspaceKey : (typeof view.workspace_key === 'string' ? view.workspace_key : ''))
  const binding = {
    bindingId: (bindingIn && bindingIn.bindingId) || null,
    threadId: (bindingIn && bindingIn.threadId) || view.thread_id || revision.threadId || null,
    revisionId: (bindingIn && bindingIn.threadRevisionId) || view.revision_id || revision.revisionId || null,
    revisionNo: view.revision_no ?? revision.revisionNo ?? (bindingIn && bindingIn.threadRevisionNo) ?? null,
    revisionHash: view.revision_hash || revision.revisionHash || null,
  }
  const goalText = typeof view.goal === 'string' ? view.goal.trim() : ''
  const goal = goalText === '' ? null : goalText
  const verifiedFromView = asList(view.deliverables).map((item, i) => deriveDeliverableRef(item, scopeKey, i)).filter(Boolean)
  const verifiedDeliverables = mergeRefs(input.verifiedArtifacts, verifiedFromView)
  const claimedFromView = asList(view.deliverables).filter((item) => isRecord(item) && !(item.verification === 'verified' || item.verified === true)).map((item, i) => bundleRef(isRecord(item) ? { ...item, type: item.type || 'report' } : item, { scopeKey }))
  const claimedDeliverables = mergeRefs(input.claimedArtifacts, claimedFromView.filter(Boolean))

  const utterance = observation
    ? Object.freeze({
        text: typeof observation.text === 'string' ? observation.text : '',
        turnKey: observation.turnKey ?? null,
        sourcePointer: observation.sourcePointer ?? null,
        logSeq: observation.logSeq ?? observation.sourceLogSeq ?? null,
        at: observation.at ?? null,
      })
    : Object.freeze({ text: '', turnKey: null, sourcePointer: null, logSeq: null, at: null })

  const openItems = bundleItems([...asList(view.blockers), ...asList(view.next_steps)])
  const provenance = {
    goal: { source: 'work_revision', pointer: { threadId: binding.threadId, revisionId: binding.revisionId, field: 'goal' }, hash: goal === null ? null : sha256Text(goal) },
    utterance: { source: observation ? 'observation' : 'absent', pointer: observation ? { turnKey: observation.turnKey ?? null, sourcePointer: observation.sourcePointer ?? null } : null, hash: utterance.text ? sha256Text(utterance.text) : null },
    verifiedDeliverables: { source: 'artifact_index', pointer: { count: verifiedDeliverables.length }, hash: sha256Text(canonicalStringify(verifiedDeliverables)) },
  }
  const sourcesInput = Array.isArray(input.retrievalSources) ? input.retrievalSources : null
  const byId = new Map()
  if (sourcesInput) for (const raw of sourcesInput) { const s = normalizeSource(raw); if (s) byId.set(s.id, s) }
  const sources = BUNDLE_SOURCE_DOMAINS.map((d) => {
    if (byId.has(d.id)) return byId.get(d.id)
    return Object.freeze({ id: d.id, domain: d.domain, status: 'unavailable', reason: 'not-reported' })
  })
  for (const [id, s] of byId) if (!sources.some((x) => x.id === id)) sources.push(s)

  const corrections = Object.freeze(asList(input.corrections).filter(isRecord).map((c) => Object.freeze({
    targetKind: c.targetKind ?? c.target_kind ?? null,
    targetId: c.targetId ?? c.target_id ?? null,
    correctedAt: c.correctedAt ?? c.corrected_at ?? null,
    supersedes: c.supersedes ?? c.supersedesId ?? c.supersedes_id ?? null,
    ...(typeof c.term === 'string' && c.term.trim() ? { term: c.term.trim() } : {}),
    ...(typeof c.oldTerm === 'string' && c.oldTerm.trim() ? { oldTerm: c.oldTerm.trim() } : {}),
  })))

  const body = {
    schemaVersion: QUERY_BUNDLE_SCHEMA_VERSION,
    asOfSeq: input.asOfSeq ?? view.as_of_seq ?? revision.asOfSeq ?? null,
    contextEpoch: input.contextEpoch ?? 0,
    sessionId: input.sessionId ?? (observation && observation.sessionId) ?? null,
    workspaceKey,
    scopeKey,
    binding: Object.freeze(binding),
    work: Object.freeze({
      goal,
      constraints: bundleItems(view.constraints),
      plan: bundleItems(view.plan),
      decisions: bundleItems(view.decisions),
      verifiedDeliverables,
      claimedDeliverables,
      openItems,
      doneVerified: bundleItems(view.done, { onlyVerified: true }),
    }),
    utterance,
    provenance: Object.freeze(provenance),
    corrections,
    sources: Object.freeze(sources),
  }
  const bundleHash = bundleHashOf(body)
  const bundleId = 'qb_' + bundleHash.slice(0, 24)
  return Object.freeze({ ...body, bundleId, bundleHash })
}

export default { buildQueryContextBundle, bundleHashOf, canonicalStringify, sha256Hex, QUERY_BUNDLE_SCHEMA_VERSION }
