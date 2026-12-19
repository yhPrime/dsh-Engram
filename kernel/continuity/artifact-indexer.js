/**
 * M3 deliverable long-term indexer (producer side).
 *
 * Reads committed M2 ledger facts through openM2ReadIndex(); writes ONLY through the
 * public actor.m3.items.upsert / actor.m3.items.addLink API. It never edits M2
 * revisions/evidence and never marks an item verified without an affirmative
 * deterministic tool fact and a real checked SHA-256 (or a full commit SHA).
 *
 * Scope: a workspace_key is used as the scope_key when it is a filesystem path.
 * Opaque workspace keys need an explicit trusted scopeRoots[scopeKey] mapping to a
 * host directory; without it file facts are reported as scope-not-filesystem.
 * Locator paths are resolved lexically and must stay strictly inside that scope root.
 * No file is opened: titles come from the basename or deterministic payload.title;
 * summaries only from payload.summary (never from a model or file body).
 *
 * Evidence policy:
 *  - only non-superseded verification=verified evidence referencing deterministic
 *    facts that re-pass deterministicEvidenceProblem();
 *  - document/report sources: file_write/file_created/file_written and affirmative
 *    artifact_verified/verification/file_hash facts carrying a real file identity;
 *  - command_result/test_result/execution_result/lifecycle are never file hashes;
 *  - content hash: evidence.contentHash when present, otherwise one unambiguous
 *    64-hex content hash declared by the source/verifier event; no hash -> skipped;
 *  - commit: the commit event must carry one full 40- or 64-hex SHA. Short SHAs
 *    are reported as commit-sha-not-full, never expanded or guessed;
 *  - decisions from view.decisions and unverified deliverable claims are skipped
 *    and listed in `unsupported`; this version has no deterministic decision-
 *    verification fact contract, so it never creates verified decision items.
 *
 * Links (all same scope): document/report -> produced_by work_thread,
 * present_in work_revision (only when the committed revision cites the evidence),
 * verified_by work_evidence_ref; commit -> recorded_in work_thread, present_in,
 * verified_by. Optional commit payload.files entries matching an indexed verified
 * artifact (path + hash when supplied) add commit includes document and
 * document committed_as commit. No other committed_as relation is inferred.
 *
 * Item identity: itemKind + scope + thread + file path (docs/reports) or full
 * commitSha (commits). Re-indexing the same facts is idempotent. A later verified
 * write to the same path in the same thread becomes a new M3 item version through
 * actor.m3.items.upsert (immutable versions live in m3_memory_item_versions).
 * An older-hash evidence row does not overwrite a newer fact; only evidence
 * matching the selected current hash is linked verified_by to the active item.
 */
import { createHash } from 'node:crypto'
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { deterministicEvidenceProblem, deterministicFactProblem, parseEventPayload } from '../persistence/m2-evidence.js'
import { normalizeWorkspaceKey } from './bind.js'
import { canonicalStringify } from './query-bundle.js'

export const ARTIFACT_INDEXER_SCHEMA_VERSION = 1
export const ARTIFACT_INDEXER_NAME = 'm3-artifact-indexer'
export const ARTIFACT_INDEXER_CODES = Object.freeze({ CONFIG: 'M3_INDEXER_CONFIG', THREAD_NOT_FOUND: 'M3_INDEXER_THREAD_NOT_FOUND', INVALID_CURSOR: 'M3_INDEXER_INVALID_CURSOR' })
const SHA256_RE = /^[0-9a-f]{64}$/
const COMMIT_RE = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/
const FILE_SOURCE_KINDS = new Set(['file_write', 'file_created', 'file_written', 'artifact_verified', 'verification', 'file_hash'])
const WRITE_SOURCE_KINDS = new Set(['file_write', 'file_created', 'file_written'])
const REPORT_EXTENSIONS = new Set(['.md', '.markdown', '.rst', '.adoc'])
const DOC_HASH_KEYS = ['sha256', 'contentHash', 'content_hash', 'hash', 'artifactHash', 'artifact_hash']
const FILE_PATH_KEYS = ['path', 'file', 'filePath', 'file_path', 'target', 'artifact']
const COMMIT_KEYS = ['commit', 'commitHash', 'commit_hash', 'sha', 'oid', 'hash', 'revision']

function indexerError(code, message, details = {}) {
  const error = new Error(message)
  error.name = 'ArtifactIndexerError'
  error.code = code
  error.details = details
  return error
}
function sha256Hex(value) { return createHash('sha256').update(String(value), 'utf8').digest('hex') }
function own(object, key) { return Object.prototype.hasOwnProperty.call(object, key) }
function nonEmptyString(value) { return typeof value === 'string' && value.trim() !== '' }
function isoNow(clock) {
  let value
  try { value = typeof clock === 'function' ? clock() : new Date() } catch { value = new Date() }
  const date = value instanceof Date ? value : new Date(value)
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString()
}

/** Pure lexical path resolution inside a scope root. Exported for tests/audit. */
export function resolveScopedArtifactPath(rootInput, locatorInput) {
  if (typeof locatorInput !== 'string' || locatorInput.trim() === '' || locatorInput.includes('\0')) return { ok: false, reason: 'locator-not-file-path' }
  if (typeof rootInput !== 'string' || rootInput.trim() === '') return { ok: false, reason: 'scope-not-filesystem' }
  const rootRaw = normalizeWorkspaceKey(rootInput)
  const posixRoot = /^\/(?!\/)/u.test(rootRaw)
  const winRoot = /^[a-z]:\//u.test(rootRaw)
  if (!posixRoot && !winRoot) return { ok: false, reason: 'scope-not-filesystem' }
  if (winRoot && rootRaw.startsWith('//')) return { ok: false, reason: 'scope-not-filesystem' }
  const windows = winRoot
  const fold = (s) => windows ? s.toLowerCase() : s
  function canonicalAbsolute(raw) {
    let s = raw.trim().replace(/\\/gu, '/')
    if (s.includes('\0')) return null
    if (s.startsWith('//')) return null
    let drive = ''
    if (/^[a-zA-Z]:\//u.test(s)) { drive = s.slice(0, 2).toLowerCase(); s = s.slice(2) } else if (s.startsWith('/')) { s = s.slice(1) } else return null
    const parts = []
    for (const part of s.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') { if (parts.length === 0) return null; parts.pop(); continue }
      parts.push(part)
    }
    if (windows) return drive + '/' + parts.join('/')
    return '/' + parts.join('/')
  }
  const rootCanon = canonicalAbsolute(rootRaw)
  if (rootCanon === null) return { ok: false, reason: 'scope-not-filesystem' }
  const locator = locatorInput.trim().replace(/\\/gu, '/')
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//u.test(locator) || /^file:/iu.test(locator)) return { ok: false, reason: 'locator-not-file-path' }
  if (locator.startsWith('~')) return { ok: false, reason: 'locator-not-file-path' }
  const absoluteLocator = /^\/(?!\/)/u.test(locator) || /^[a-zA-Z]:\//u.test(locator)
  if (locator.startsWith('//')) return { ok: false, reason: 'path-escapes-scope' }
  if (/^[a-zA-Z]:/u.test(locator) && !/^[a-zA-Z]:\//u.test(locator)) return { ok: false, reason: 'locator-not-file-path' }
  let absolute
  if (absoluteLocator) absolute = canonicalAbsolute(locator)
  else absolute = canonicalAbsolute((windows ? rootCanon + '/' : rootCanon + '/') + locator)
  if (absolute === null) return { ok: false, reason: 'path-escapes-scope' }
  const rootPrefix = rootCanon.endsWith('/') ? rootCanon : rootCanon + '/'
  if (!fold(absolute).startsWith(fold(rootPrefix))) return { ok: false, reason: 'path-escapes-scope' }
  const relative = absolute.slice(rootPrefix.length)
  if (relative === '' || relative === '.' ) return { ok: false, reason: 'locator-is-scope-root' }
  return { ok: true, relativePath: relative, absolutePath: absolute, windows }
}

/** Deterministic title/report classification; no content is read. */
export function classifyIndexedArtifact(locatorPath, payload = {}) {
  const base = String(locatorPath).split('/').pop() || String(locatorPath)
  const dot = base.lastIndexOf('.')
  const ext = dot > 0 ? base.slice(dot).toLowerCase() : ''
  const hint = typeof payload.artifactKind === 'string' ? payload.artifactKind.trim().toLowerCase() : ''
  const itemKind = hint === 'document' || hint === 'report' ? hint : (REPORT_EXTENSIONS.has(ext) ? 'report' : 'document')
  const stem = dot > 0 ? base.slice(0, dot) : base
  const fallback = stem.trim() || base.trim() || String(locatorPath)
  const hinted = nonEmptyString(payload.title) ? payload.title.trim() : ''
  const title = (hinted || fallback).slice(0, 200)
  return { itemKind, title, ext }
}

export function artifactItemId({ itemKind, scopeKey, threadId, locatorPath = null, commitSha = null }) {
  const identity = commitSha ? { v: 1, itemKind, scopeKey, threadId, commitSha } : { v: 1, itemKind, scopeKey, threadId, locatorPath }
  return 'm3i_' + sha256Hex(canonicalStringify(identity)).slice(0, 32)
}

function declaredHashes(payload) {
  const out = []
  for (const key of DOC_HASH_KEYS) if (typeof payload?.[key] === 'string' && SHA256_RE.test(payload[key])) out.push(payload[key])
  if (typeof payload?.actual === 'string' && SHA256_RE.test(payload.actual)) out.push(payload.actual)
  return Array.from(new Set(out))
}
function firstString(payload, keys) { for (const key of keys) if (typeof payload?.[key] === 'string' && payload[key].trim() !== '') return payload[key].trim(); return null }
function sizeOf(payload) {
  for (const key of ['bytes', 'sizeBytes', 'size']) { const value = payload?.[key]; if (Number.isInteger(value) && value >= 0 && Number.isSafeInteger(value)) return value }
  return null
}
function addUnsupported(list, entry) { list.push(entry) }

function buildFacts({ ledger, thread, threadId, scopeKey, view, revisions, evidenceRows, bindings, unsupported, counts, scopeRoots }) {
  const events = new Map()
  const getEvent = (id) => { if (!id) return null; if (!events.has(id)) { try { events.set(id, ledger.getEvent(id)) } catch { events.set(id, null) } } return events.get(id) }
  const sessionIds = Array.from(new Set(bindings.map((b) => b?.sessionId).filter(nonEmptyString)))
  const latestSession = bindings.length > 0 ? [...bindings].reverse().map((b) => b?.sessionId).find(nonEmptyString) || null : null
  const revisionList = [...revisions].sort((a, b) => a.revisionNo - b.revisionNo || String(a.revisionId).localeCompare(String(b.revisionId)))
  function citationsFor(evidenceId) { return revisionList.filter((r) => Array.isArray(r.evidenceRefs) && r.evidenceRefs.includes(evidenceId)) }
  const root = nonEmptyString(scopeRoots?.[scopeKey]) ? scopeRoots[scopeKey] : scopeKey
  const docsByKey = new Map()
  const commitsByKey = new Map()

  for (const ev of evidenceRows) {
    if (ev.supersededBy) { counts.evidenceSuperseded++; continue }
    if (ev.verification !== 'verified') {
      counts.evidenceNotVerified++
      addUnsupported(unsupported, { code: 'evidence-not-verified', evidenceId: ev.evidenceId, verification: ev.verification, locator: ev.locator })
      continue
    }
    counts.evidenceVerified++
    const sourceEvent = getEvent(ev.sourceEventId)
    const verifierEvent = getEvent(ev.verifiedByEventId)
    if (!sourceEvent) { addUnsupported(unsupported, { code: 'missing-source-event', evidenceId: ev.evidenceId }); continue }
    if (!verifierEvent) { addUnsupported(unsupported, { code: 'missing-verifier-event', evidenceId: ev.evidenceId }); continue }
    const proof = deterministicEvidenceProblem({ sourceEvent, verifierEvent, contentHash: ev.contentHash ?? null })
    if (proof) { addUnsupported(unsupported, { code: 'evidence-proof-failed', problem: proof, evidenceId: ev.evidenceId }); continue }
    const commitEvent = sourceEvent.kind === 'commit' ? sourceEvent : (verifierEvent.kind === 'commit' ? verifierEvent : null)
    if (commitEvent) {
      const payload = parseEventPayload(commitEvent) || {}
      const ids = Array.from(new Set(COMMIT_KEYS.map((k) => payload[k]).filter(nonEmptyString).map((s) => s.trim().toLowerCase())))
      if (ids.length === 0) { addUnsupported(unsupported, { code: 'commit-sha-missing', evidenceId: ev.evidenceId }); continue }
      if (ids.length > 1) { addUnsupported(unsupported, { code: 'commit-sha-conflict', evidenceId: ev.evidenceId }); continue }
      const commitSha = ids[0]
      if (!COMMIT_RE.test(commitSha)) { addUnsupported(unsupported, { code: 'commit-sha-not-full', evidenceId: ev.evidenceId, candidateLength: commitSha.length }); continue }
      const subjectRaw = firstString(payload, ['subject', 'message', 'title'])
      const subject = subjectRaw ? subjectRaw.replace(/\s+/gu, ' ').trim().slice(0, 200) : ''
      const title = ('提交 ' + commitSha.slice(0, 12) + (subject ? '：' + subject : '')).slice(0, 200)
      const itemId = artifactItemId({ itemKind: 'commit', scopeKey, threadId, commitSha })
      const repoLocator = firstString(payload, ['repoLocator', 'repo_locator', 'repo', 'repository']) || scopeKey
      const input = { itemId, itemKind: 'commit', scopeKey, title, commitSha, repoLocator, verification: 'verified', authority: 'deterministic', summary: subject.slice(0, 300), subject: subject.slice(0, 200), observedAt: sourceEvent.occurredAt || ev.createdAt, originThreadId: threadId, originEvidenceId: ev.evidenceId, originSourceEventId: ev.sourceEventId, originSourceLogSeq: sourceEvent.logSeq, provenance: { indexer: ARTIFACT_INDEXER_NAME, schemaVersion: ARTIFACT_INDEXER_SCHEMA_VERSION, itemKind: 'commit', evidenceId: ev.evidenceId, sourceEventId: ev.sourceEventId, sourceEventKind: commitEvent.kind, sourceLogSeq: sourceEvent.logSeq, verifierEventId: ev.verifiedByEventId, verifierEventKind: verifierEvent.kind, proof: 'deterministicEvidenceProblem', fullSha: true, sessionIdSource: latestSession ? 'latest-thread-binding' : 'none', sessionIds, ...(latestSession ? { sessionId: latestSession } : {}) } }
      if (latestSession) input.sessionId = latestSession
      const candidate = { kind: 'commit', itemId, itemKind: 'commit', evidence: ev, sourceEvent, verifierEvent, input, payload, commitSha, citations: citationsFor(ev.evidenceId), locatorPath: null }
      if (!commitsByKey.has(itemId)) commitsByKey.set(itemId, [])
      commitsByKey.get(itemId).push(candidate)
      continue
    }
    if (!FILE_SOURCE_KINDS.has(sourceEvent.kind)) { addUnsupported(unsupported, { code: 'evidence-kind-not-file-artifact', evidenceId: ev.evidenceId, sourceEventKind: sourceEvent.kind }); continue }
    const sourcePayload = parseEventPayload(sourceEvent) || {}
    const verifierPayload = parseEventPayload(verifierEvent) || {}
    if (!nonEmptyString(ev.locator)) { addUnsupported(unsupported, { code: 'locator-missing', evidenceId: ev.evidenceId }); continue }
    const resolved = resolveScopedArtifactPath(root, ev.locator)
    if (!resolved.ok) { addUnsupported(unsupported, { code: resolved.reason, evidenceId: ev.evidenceId, locator: ev.locator }); continue }
    const sourcePaths = FILE_PATH_KEYS.map((k) => sourcePayload[k]).filter(nonEmptyString)
    if (sourcePaths.length === 0) { addUnsupported(unsupported, { code: 'source-file-identity-missing', evidenceId: ev.evidenceId }); continue }
    const matchingSourcePath = sourcePaths.map((p) => resolveScopedArtifactPath(root, p)).find((r) => r.ok && r.relativePath.toLowerCase() === resolved.relativePath.toLowerCase() && r.windows === resolved.windows)
    if (!matchingSourcePath) { addUnsupported(unsupported, { code: 'locator-source-path-mismatch', evidenceId: ev.evidenceId, locator: ev.locator }); continue }
    let contentHash = null
    let hashSource = null
    if (ev.contentHash) { contentHash = ev.contentHash; hashSource = 'evidence.contentHash' } else {
      const declared = Array.from(new Set([...declaredHashes(sourcePayload), ...declaredHashes(verifierPayload)]))
      if (declared.length === 0) { addUnsupported(unsupported, { code: 'file-content-hash-unavailable', evidenceId: ev.evidenceId, locator: ev.locator }); continue }
      if (declared.length > 1) { addUnsupported(unsupported, { code: 'file-content-hash-ambiguous', evidenceId: ev.evidenceId, locator: ev.locator }); continue }
      contentHash = declared[0]; hashSource = 'event.declaredHash'
    }
    if (!SHA256_RE.test(contentHash)) { addUnsupported(unsupported, { code: 'file-content-hash-malformed', evidenceId: ev.evidenceId }); continue }
    const { itemKind, title } = classifyIndexedArtifact(resolved.relativePath, sourcePayload)
    const summaryRaw = nonEmptyString(sourcePayload.summary) ? sourcePayload.summary.trim() : ''
    const summary = summaryRaw.slice(0, 300)
    const sizeBytes = sizeOf(sourcePayload) ?? sizeOf(verifierPayload)
    const itemId = artifactItemId({ itemKind, scopeKey, threadId, locatorPath: resolved.relativePath })
    const provenance = { indexer: ARTIFACT_INDEXER_NAME, schemaVersion: ARTIFACT_INDEXER_SCHEMA_VERSION, itemKind, evidenceId: ev.evidenceId, sourceEventId: ev.sourceEventId, sourceEventKind: sourceEvent.kind, sourceLogSeq: sourceEvent.logSeq, verifierEventId: ev.verifiedByEventId, verifierEventKind: verifierEvent.kind, proof: 'deterministicEvidenceProblem', locator: resolved.relativePath, contentHash, hashSource, sessionIdSource: latestSession ? 'latest-thread-binding' : 'none', sessionIds }
    const input = { itemId, itemKind, scopeKey, title, locatorPath: resolved.relativePath, contentHash, hashAlgo: 'sha256', verification: 'verified', authority: 'deterministic', summary, observedAt: sourceEvent.occurredAt || ev.createdAt, originThreadId: threadId, originEvidenceId: ev.evidenceId, originSourceEventId: ev.sourceEventId, originSourceLogSeq: sourceEvent.logSeq, provenance: { ...provenance, ...(latestSession ? { sessionId: latestSession } : {}) } }
    if (sizeBytes !== null) input.sizeBytes = sizeBytes
    if (latestSession) input.sessionId = latestSession
    const candidate = { kind: 'doc', itemId, itemKind, evidence: ev, sourceEvent, verifierEvent, input, payload: sourcePayload, verifierPayload, contentHash, locatorPath: resolved.relativePath, citations: citationsFor(ev.evidenceId) }
    if (!docsByKey.has(itemId)) docsByKey.set(itemId, [])
    docsByKey.get(itemId).push(candidate)
  }

  // For each path/thread identity choose the latest verified content hash deterministically.
  const docGroups = []
  for (const [itemId, candidates] of docsByKey.entries()) {
    const order = (c) => [Number(c.sourceEvent.logSeq) || 0, String(c.evidence.evidenceId)]
    const cmp = (a, b) => { const x = order(a), y = order(b); return x[0] - y[0] || x[1].localeCompare(y[1]) }
    const sorted = [...candidates].sort(cmp)
    const latest = sorted[sorted.length - 1]
    const sameHash = sorted.filter((c) => c.contentHash === latest.contentHash)
    const cited = sameHash.filter((c) => c.citations.length > 0)
    const winner = cited.length > 0 ? cited[0] : sameHash[0]
    counts.staleVerifiedEvidence += candidates.length - sameHash.length
    const originRevision = winner.citations.length > 0 ? winner.citations[winner.citations.length - 1] : null
    if (originRevision) {
      winner.input.originRevisionId = originRevision.revisionId
      winner.input.originRevisionNo = originRevision.revisionNo
      if (Number.isInteger(originRevision.revisionNo) && originRevision.revisionNo > 0) { /* set above */ } else delete winner.input.originRevisionNo
    }
    docGroups.push({ itemId, kind: 'doc', itemKind: winner.itemKind, winner, input: winner.input, sameHash, originRevision, locatorPath: winner.locatorPath, contentHash: winner.contentHash })
  }
  const commitGroups = []
  for (const [itemId, candidates] of commitsByKey.entries()) {
    const sorted = [...candidates].sort((a, b) => (Number(a.sourceEvent.logSeq) || 0) - (Number(b.sourceEvent.logSeq) || 0) || a.evidence.evidenceId.localeCompare(b.evidence.evidenceId))
    const winner = sorted[0]
    const originRevision = sorted.flatMap((c) => c.citations).sort((a, b) => a.revisionNo - b.revisionNo)[0] || null
    // A commit generally appears in evidence before the revision that records it; cite the latest revision citing it.
    const latestOriginRevision = sorted.flatMap((c) => c.citations).sort((a, b) => a.revisionNo - b.revisionNo).slice(-1)[0] || null
    if (latestOriginRevision) { winner.input.originRevisionId = latestOriginRevision.revisionId; winner.input.originRevisionNo = latestOriginRevision.revisionNo }
    commitGroups.push({ itemId, kind: 'commit', itemKind: 'commit', winner, input: winner.input, sameHash: sorted, originRevision: latestOriginRevision, commitSha: winner.commitSha, locatorPath: null })
  }
  return { docGroups, commitGroups, sessionIds, latestSession }
}

function unsupportedDecisionReports(view, threadId, unsupported, counts) {
  if (!view) return
  const decisions = Array.isArray(view.decisions) ? view.decisions : []
  for (const decision of decisions) {
    const text = typeof decision === 'string' ? decision : (decision && typeof decision === 'object' ? (decision.statement || decision.text || decision.title || canonicalStringify(decision)) : String(decision ?? ''))
    if (!text || !String(text).trim()) continue
    counts.decisionsSkipped++
    addUnsupported(unsupported, { code: 'decision-requires-deterministic-verification', threadId, detail: String(text).replace(/\s+/gu, ' ').trim().slice(0, 120) })
  }
  for (const field of ['deliverables', 'done']) {
    const entries = Array.isArray(view[field]) ? view[field] : []
    for (const entry of entries) {
      if (entry && typeof entry === 'object' && entry.verification === 'verified') continue
      const text = typeof entry === 'string' ? entry : (entry && typeof entry === 'object' ? (entry.title || entry.summary || entry.text || entry.path || entry.locatorPath || canonicalStringify(entry)) : String(entry ?? ''))
      if (!text || !String(text).trim()) continue
      addUnsupported(unsupported, { code: 'unverified-deliverable-claim-skipped', threadId, field, verification: entry && typeof entry === 'object' ? (entry.verification ?? 'unknown') : 'unknown', detail: String(text).replace(/\s+/gu, ' ').trim().slice(0, 120) })
    }
  }
}

export function createArtifactIndexer(options = {}) {
  const runtime = options.runtime ?? options.actor ?? null
  const items = runtime?.m3?.items
  if (!runtime || !items || typeof items.upsert !== 'function' || typeof items.addLink !== 'function') throw indexerError(ARTIFACT_INDEXER_CODES.CONFIG, 'createArtifactIndexer requires runtime/actor with m3.items.upsert and m3.items.addLink')
  if (!nonEmptyString(options.dataDir)) throw indexerError(ARTIFACT_INDEXER_CODES.CONFIG, 'createArtifactIndexer requires dataDir')
  const dataDir = options.dataDir
  const openReadIndex = typeof options.openReadIndex === 'function' ? options.openReadIndex : openM2ReadIndex
  const scopeRoots = options.scopeRoots && typeof options.scopeRoots === 'object' ? options.scopeRoots : {}
  const clock = options.clock

  function readThread(threadId) {
    const index = openReadIndex(dataDir)
    try {
      return index.withSnapshot((snapshot) => {
        const ledger = snapshot.ledger
        const thread = ledger.getThread(threadId)
        if (!thread) return null
        const view = typeof ledger.getWorkView === 'function' ? ledger.getWorkView(threadId) : null
        const revisions = typeof ledger.listRevisions === 'function' ? ledger.listRevisions(threadId) : []
        const evidence = typeof ledger.listEvidence === 'function' ? ledger.listEvidence(threadId) : []
        const bindings = typeof ledger.listBindings === 'function' ? ledger.listBindings({ threadId }) : []
        return { thread: { ...thread }, view: view ? { ...view } : null, revisions: revisions.map((r) => ({ ...r, evidenceRefs: [...(r.evidenceRefs || [])] })), evidence: evidence.map((e) => ({ ...e })), bindings: bindings.map((b) => ({ ...b })) }
      })
    } finally { try { index.close() } catch { /* ignore close failure */ } }
  }

  async function indexThread(threadIdInput, indexOptions = {}) {
    if (!nonEmptyString(threadIdInput)) throw indexerError(ARTIFACT_INDEXER_CODES.CONFIG, 'indexThread requires a threadId')
    const threadId = String(threadIdInput)
    const state = readThread(threadId)
    if (!state) throw indexerError(ARTIFACT_INDEXER_CODES.THREAD_NOT_FOUND, 'thread not found: ' + threadId, { threadId })
    const thread = state.thread
    const scopeKey = normalizeWorkspaceKey(thread.workspaceKey ?? state.view?.workspace_key ?? '')
    if (!scopeKey) throw indexerError(ARTIFACT_INDEXER_CODES.CONFIG, 'thread has no usable workspace_key', { threadId })
    const counts = { evidenceTotal: state.evidence.length, evidenceVerified: 0, evidenceNotVerified: 0, evidenceSuperseded: 0, staleVerifiedEvidence: 0, decisionsSkipped: 0, itemsCreated: 0, itemsUpdated: 0, itemsUnchanged: 0, linksCreated: 0, linksUnchanged: 0, failures: 0 }
    const unsupported = []
    const failures = []
    const itemsReport = []
    const linksReport = []
    const revisionList = [...state.revisions].sort((a, b) => a.revisionNo - b.revisionNo)
    const currentRevision = state.view?.revision_id ? revisionList.find((r) => r.revisionId === state.view.revision_id) || null : (thread.currentRevisionId ? revisionList.find((r) => r.revisionId === thread.currentRevisionId) || null : null)
    const ledgerForEvents = { getEvent: null }
    // Open one short read snapshot to cache event lookups used by extraction.
    const readIndex = openReadIndex(dataDir)
    let facts
    try {
      facts = readIndex.withSnapshot((snapshot) => {
        const ledger = snapshot.ledger
        return buildFacts({ ledger, thread, threadId, scopeKey, view: state.view, revisions: state.revisions, evidenceRows: state.evidence, bindings: state.bindings, unsupported, counts, scopeRoots })
      })
    } finally { try { readIndex.close() } catch { /* ignore */ } }
    unsupportedDecisionReports(state.view, threadId, unsupported, counts)
    counts.evidenceUnsupported = state.evidence.filter((e) => !e.supersededBy && e.verification === 'verified').length - (counts.staleVerifiedEvidence + facts.docGroups.reduce((n, g) => n + g.sameHash.length, 0) + facts.commitGroups.reduce((n, g) => n + g.sameHash.length, 0))
    if (counts.evidenceUnsupported < 0 || !Number.isFinite(counts.evidenceUnsupported)) counts.evidenceUnsupported = 0
    const indexedAt = isoNow(clock)
    const report = { schemaVersion: ARTIFACT_INDEXER_SCHEMA_VERSION, component: ARTIFACT_INDEXER_NAME, ok: true, status: 'ok', threadId, scopeKey, revisionId: state.view?.revision_id ?? currentRevision?.revisionId ?? null, revisionNo: state.view?.revision_no ?? currentRevision?.revisionNo ?? thread.revisionNo ?? null, asOfSeq: state.view?.as_of_seq ?? null, counts, items: itemsReport, links: linksReport, unsupported, failures, indexedAt }

    async function addLink(group, predicate, toKind, toId, provenance) {
      try {
        const result = await items.addLink({ fromKind: group.itemKind, fromId: group.itemId, predicate, toKind, toId, scopeKey, provenance: { indexer: ARTIFACT_INDEXER_NAME, schemaVersion: ARTIFACT_INDEXER_SCHEMA_VERSION, ...provenance } })
        if (result && result.created === true) counts.linksCreated++
        else counts.linksUnchanged++
        linksReport.push({ predicate, fromId: group.itemId, fromKind: group.itemKind, toKind, toId, action: result && result.created === true ? 'created' : 'unchanged' })
      } catch (error) {
        counts.failures++
        failures.push({ stage: 'link', predicate, itemId: group.itemId, code: error?.code ?? error?.name ?? 'LINK_FAILED', message: String(error?.message ?? error).slice(0, 300) })
      }
    }

    async function writeGroup(group) {
      let result
      try { result = await items.upsert(group.input) } catch (error) {
        counts.failures++
        failures.push({ stage: 'upsert', itemId: group.itemId, itemKind: group.itemKind, code: error?.code ?? error?.name ?? 'UPSERT_FAILED', message: String(error?.message ?? error).slice(0, 300) })
        return
      }
      if (!result || !result.item) { counts.failures++; failures.push({ stage: 'upsert', itemId: group.itemId, code: 'UPSERT_EMPTY_RESULT', message: 'm3 items.upsert returned no item' }); return }
      const action = result.created === true ? 'created' : (result.idempotent === true ? 'unchanged' : 'updated')
      if (action === 'created') counts.itemsCreated++
      else if (action === 'updated') counts.itemsUpdated++
      else counts.itemsUnchanged++
      itemsReport.push({ itemId: group.itemId, itemKind: group.itemKind, action, version: result.version ?? null, contentHash: group.contentHash ?? null, commitSha: group.commitSha ?? null, locatorPath: group.locatorPath ?? null })
      if (group.kind === 'commit') {
        await addLink(group, 'recorded_in', 'work_thread', threadId, { sourceEventId: group.winner.evidence.sourceEventId })
      } else {
        await addLink(group, 'produced_by', 'work_thread', threadId, { evidenceId: group.winner.evidence.evidenceId })
      }
      const citedEvidence = new Set()
      for (const candidate of group.sameHash) {
        await addLink(group, 'verified_by', 'work_evidence_ref', candidate.evidence.evidenceId, { evidenceId: candidate.evidence.evidenceId, verifiedByEventId: candidate.evidence.verifiedByEventId, contentHash: candidate.contentHash ?? null, proof: 'deterministicEvidenceProblem' })
        for (const revision of candidate.citations) citedEvidence.add(revision.revisionId + '\u0000' + JSON.stringify({ revisionId: revision.revisionId, revisionNo: revision.revisionNo, revisionHash: revision.revisionHash }))
      }
      for (const packed of citedEvidence) {
        const info = JSON.parse(packed.slice(packed.indexOf('\u0000') + 1))
        await addLink(group, 'present_in', 'work_revision', info.revisionId, { revisionId: info.revisionId, revisionNo: info.revisionNo, revisionHash: info.revisionHash, evidenceId: group.winner.evidence.evidenceId })
      }
    }

    const docGroups = facts.docGroups
    const commitGroups = facts.commitGroups
    for (const group of [...docGroups, ...commitGroups].sort((a, b) => a.itemId.localeCompare(b.itemId))) await writeGroup(group)

    // Optional provable commit<->artifact relations from structured commit payload.files entries.
    if (commitGroups.length > 0) {
      const docByPath = new Map(docGroups.map((g) => [g.locatorPath.toLowerCase(), g]))
      for (const commitGroup of commitGroups) {
        const payload = commitGroup.winner.payload || {}
        const files = Array.isArray(payload.files) ? payload.files : []
        for (const entry of files) {
          let path = null; let hash = null
          if (typeof entry === 'string') path = entry; else if (entry && typeof entry === 'object') { path = firstString(entry, ['path', 'locatorPath', 'locator_path', 'file']); hash = firstString(entry, ['sha256', 'contentHash', 'content_hash']) }
          if (!path) continue
          const resolved = resolveScopedArtifactPath(scopeRoots[scopeKey] || scopeKey, path)
          if (!resolved.ok) continue
          const doc = docByPath.get(resolved.relativePath.toLowerCase())
          if (!doc) continue
          if (hash && hash.toLowerCase() !== doc.contentHash) continue
          await addLink(commitGroup, 'includes', doc.itemKind, doc.itemId, { commitSha: commitGroup.commitSha, artifactHash: doc.contentHash, evidenceId: commitGroup.winner.evidence.evidenceId })
          await addLink(doc, 'committed_as', 'commit', commitGroup.itemId, { commitSha: commitGroup.commitSha, artifactHash: doc.contentHash, evidenceId: commitGroup.winner.evidence.evidenceId })
        }
      }
    }
    report.ok = failures.length === 0
    report.status = report.ok ? 'ok' : 'partial'
    return Object.freeze(report)
  }

  async function backfill(backfillOptions = {}) {
    const limitRaw = backfillOptions.limit ?? 50
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 1000) throw indexerError(ARTIFACT_INDEXER_CODES.CONFIG, 'backfill limit must be an integer between 1 and 1000')
    const limit = limitRaw
    let offset = 0
    const cursor = backfillOptions.cursor
    if (cursor !== undefined && cursor !== null) {
      if (Number.isInteger(cursor) && cursor >= 0) offset = cursor
      else if (cursor && typeof cursor === 'object' && Number.isInteger(cursor.offset) && cursor.offset >= 0) offset = cursor.offset
      else throw indexerError(ARTIFACT_INDEXER_CODES.INVALID_CURSOR, 'cursor must be a non-negative integer or {offset}')
    }
    const index = openReadIndex(dataDir)
    let threads
    try {
      threads = index.withSnapshot((snapshot) => snapshot.ledger.listThreads({}).map((t) => ({ threadId: t.threadId, workspaceKey: t.workspaceKey, status: t.status })))
    } finally { try { index.close() } catch { /* ignore */ } }
    if (backfillOptions.workspaceKey !== undefined) { const only = normalizeWorkspaceKey(backfillOptions.workspaceKey); threads = threads.filter((t) => t.workspaceKey === only) }
    const total = threads.length
    const startOffset = Math.min(offset, total)
    const counts = { threadsScanned: 0, threadsSucceeded: 0, threadsFailed: 0, evidenceTotal: 0, evidenceVerified: 0, evidenceNotVerified: 0, evidenceSuperseded: 0, staleVerifiedEvidence: 0, decisionsSkipped: 0, itemsCreated: 0, itemsUpdated: 0, itemsUnchanged: 0, linksCreated: 0, linksUnchanged: 0, failures: 0 }
    const results = []
    const failures = []
    const unsupported = []
    let position = startOffset
    const continueOnError = backfillOptions.continueOnError === true
    while (position < total && results.length < limit) {
      const item = threads[position]
      counts.threadsScanned++
      let result = null
      try { result = await indexThread(item.threadId) } catch (error) {
        const info = { stage: 'thread', threadId: item.threadId, code: error?.code ?? error?.name ?? 'THREAD_INDEX_FAILED', message: String(error?.message ?? error).slice(0, 400) }
        failures.push(info); counts.failures++; counts.threadsFailed++; results.push({ threadId: item.threadId, ok: false, status: 'failed', failures: [info], counts: null });
        if (!continueOnError) break
        position++; continue
      }
      results.push({ threadId: item.threadId, ok: result.ok, status: result.status, counts: result.counts, items: result.items, unsupported: result.unsupported, failures: result.failures })
      for (const key of Object.keys(counts)) if (key !== 'threadsScanned' && key !== 'threadsSucceeded' && key !== 'threadsFailed' && Number.isFinite(result.counts[key])) counts[key] += result.counts[key]
      for (const entry of result.unsupported) unsupported.push({ ...entry, threadId: entry.threadId ?? item.threadId })
      if (result.ok) counts.threadsSucceeded++
      else { counts.threadsFailed++; for (const failure of result.failures) failures.push({ ...failure, threadId: item.threadId }); if (!continueOnError) break }
      position++
    }
    // On failure the cursor points at the failed thread for a safe retry; idempotent upserts/link adds make replay harmless.
    const nextOffset = position
    const done = nextOffset >= total
    const ok = failures.length === 0
    const nextCursor = Object.freeze({ offset: nextOffset })
    return Object.freeze({ schemaVersion: ARTIFACT_INDEXER_SCHEMA_VERSION, component: ARTIFACT_INDEXER_NAME, ok, status: ok ? 'ok' : 'partial', done, startOffset, nextOffset, nextCursor, totalThreads: total, counts, results, unsupported, failures, indexedAt: isoNow(clock) })
  }

  return Object.freeze({ schemaVersion: ARTIFACT_INDEXER_SCHEMA_VERSION, component: ARTIFACT_INDEXER_NAME, indexThread, backfill })
}

export default createArtifactIndexer
