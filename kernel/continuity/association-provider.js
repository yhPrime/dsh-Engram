/**
 * M3 association provider: wires the contextual query pipeline into the M2
 * pre-step assembler's existing optional associationProvider slot.
 *
 * Real inputs only:
 *  - current committed work view/revision from providerContext (assembler snapshot),
 *  - the real user utterance extracted by extractPreStepObservation(payload),
 *  - verified evidence refs from the M2 ledger, re-checked against
 *    deterministicFactProblem (claimed/unknown refs are hints, never anchors),
 *  - long-term memory rows through an injected M3 reader contract
 *    (searchLexical/searchDense/getItems/listItems; storage-owned).
 *  - optionally the conservative, read-only legacy GAM/experience bridge
 *    (legacyReader or legacyMemory {enabled, dataDir?, allowedScopes?, ...}).
 *    Its rows are lexical-only historical associations carrying the explicit
 *    authority 'legacy-gam-governance'; they never become work references or
 *    dense candidates, and are never counted as current deterministic proof.
 *
 * Nothing here fabricates vectors or a corpus. Without an M3 reader the
 * provider reports retrieval as unavailable and returns zero association.
 */
import { openM2ReadIndex } from '../persistence/m2-read-index.js'
import { deterministicFactProblem } from '../persistence/m2-evidence.js'
import { extractPreStepObservation } from './ingest.js'
import { normalizeWorkspaceKey } from './bind.js'
import { buildQueryContextBundle } from './query-bundle.js'
import { resolveReferences } from './reference-resolver.js'
import { planMemoryQuery } from './query-planner.js'
import { retrieveForAssembly } from './memory-retrieval.js'
import { createLegacyMemoryReader } from './legacy-memory-reader.js'
import { createLegacyBridgedRetrievalReader, LEGACY_BRIDGE_AUTHORITY, openLegacyCompatibleGamReadIndex } from './legacy-association-bridge.js'

export const M3_ASSOCIATION_PROVIDER_SCHEMA_VERSION = 1
export const M3_ASSOCIATION_SOURCE_KIND = 'engram-association'
export const M3_CLARIFY_SOURCE_KIND = 'engram-clarify'
export const M3_CLARIFY_CANDIDATES_MAX = 3

const ARTIFACT_EVENT_KINDS = new Set(['file_write', 'file_created', 'file_written', 'artifact_verified', 'file_hash', 'commit', 'verification'])

function isRecord(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
function errWithCode(code, message) { const e = new Error(message); e.name = 'M3AssociationError'; e.code = code; return e }
function shortError(error) {
  const code = error && typeof error.code === 'string' && error.code ? error.code : (error && error.name ? error.name : 'M3_ASSOCIATION_ERROR')
  let message = ''
  try { message = String(error && error.message !== undefined ? error.message : error).slice(0, 300) } catch { message = '' }
  return { code, message }
}
function firstString(obj, keys) {
  if (!isRecord(obj)) return null
  for (const k of keys) if (typeof obj[k] === 'string' && obj[k].trim() !== '') return obj[k].trim()
  for (const nested of ['payload', 'result', 'facts', 'artifact', 'file', 'commit']) {
    if (isRecord(obj[nested])) { const v = firstString(obj[nested], keys); if (v) return v }
  }
  return null
}
function extensionOf(path) { const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(path || '')); return m ? m[1].toLowerCase() : '' }
function kindOfPath(path) {
  const ext = extensionOf(path)
  if (['md', 'markdown', 'txt', 'pdf', 'docx', 'doc', 'rtf'].includes(ext)) return 'report'
  if (['json', 'js', 'mjs', 'cjs', 'ts', 'xlsx', 'xls', 'csv', 'pptx', 'ppt', 'html', 'htm'].includes(ext)) return 'document'
  return 'artifact'
}

/** Derive long-term artifact refs from real M2 evidence rows + their source events. */
export function deriveLedgerArtifacts({ ledger, threadId, scopeKey, listEvidence }) {
  const verified = []
  const claimed = []
  if (!ledger || typeof ledger.getEvent !== 'function') return { verified, claimed, notes: ['ledger-getEvent-unavailable'] }
  let evidenceRows = listEvidence
  if (!Array.isArray(evidenceRows)) {
    evidenceRows = typeof ledger.listEvidence === 'function' ? ledger.listEvidence(threadId) || [] : []
  }
  const notes = []
  const seen = new Set()
  for (const ev of evidenceRows) {
    if (!isRecord(ev) || ev.supersededBy) continue
    let sourceEvent = null
    try { sourceEvent = ev.sourceEventId ? ledger.getEvent(ev.sourceEventId) : null } catch { sourceEvent = null }
    const deterministic = sourceEvent ? deterministicFactProblem(sourceEvent) === null : false
    const rowVerified = ev.verification === 'verified' && deterministic
    if (ev.verification === 'verified' && !deterministic) notes.push('verified-evidence-not-deterministic:' + String(ev.evidenceId))
    const row = {
      id: String(ev.evidenceId),
      scopeKey,
      originThreadId: threadId,
      observedAt: ev.createdAt || (sourceEvent && sourceEvent.recordedAt) || null,
      contentHash: typeof ev.contentHash === 'string' ? ev.contentHash : undefined,
      evidenceRefIds: [String(ev.evidenceId)],
    }
    if (!sourceEvent || !ARTIFACT_EVENT_KINDS.has(sourceEvent.kind)) {
      if (rowVerified) notes.push('evidence-kind-not-artifact:' + String(sourceEvent && sourceEvent.kind))
      continue
    }
    const payload = isRecord(sourceEvent.payload) ? sourceEvent.payload : {}
    const path = firstString(payload, ['path', 'file', 'filePath', 'file_path', 'target', 'artifact', 'locator'])
    const commitSha = firstString(payload, ['commit', 'commitHash', 'commit_hash', 'sha', 'oid', 'hash', 'revision'])
    const declaredHash = firstString(payload, ['sha256', 'contentHash', 'content_hash', 'fileHash', 'file_hash', 'digest', 'objectHash', 'object_hash'])
    const isCommit = sourceEvent.kind === 'commit' || (commitSha !== null && /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(commitSha))
    if (isCommit) {
      if (!commitSha) continue
      row.type = 'commit'; row.itemKind = 'commit'; row.commitSha = commitSha; row.title = '提交 ' + commitSha.slice(0, 12)
      if (path) row.path = path
    } else {
      if (!path && !declaredHash) continue
      const type = kindOfPath(path)
      row.type = type; row.itemKind = type
      row.title = path ? String(path).replace(/\\/g, '/').split('/').pop() : ('证据 ' + String(ev.evidenceId))
      if (path) row.path = path
      if (!row.contentHash && declaredHash) row.contentHash = declaredHash
      if (commitSha) row.commitSha = commitSha
    }
    const key = row.type + ':' + (row.path || row.commitSha || row.id)
    if (seen.has(key)) continue
    seen.add(key)
    if (rowVerified) verified.push(row); else claimed.push({ ...row, verification: 'claimed' })
  }
  return { verified, claimed, notes }
}

/**
 * @param {object} options
 * @param {string} options.dataDir M2 runtime data directory (read-only access)
 * @param {object|Function} [options.reader] M3 retrieval reader, or factory ({scopeKey, threadId, sessionId, contextEpoch}) => reader
 * @param {object} [options.models] {embed?, rerank?, modelId?, modelVersion?, dim?, available?}
 * @param {Function} [options.tokenize] tokenizer (same as assembler when available)
 * @param {string} [options.tokenizerId]
 * @param {Array|Function} [options.corrections] recent user corrections [{term, oldTerm}]
 * @param {object} [options.plan] planner options {allowCrossScope, sourceScopes, dense, deadlineMs, limits}
 * @param {number} [options.deadlineMs]
 * @param {Array} [options.excludeIds] long-term item ids already present in the current card
 * @param {object} [options.gateThresholds]
 * @param {number} [options.snapshotLimit] bounded resolver scan (default 500)
 * @param {object} [options.legacyReader] explicit read-only legacy GAM reader (externally owned)
 * @param {true|object} [options.legacyMemory] explicit opt-in to construct the read-only legacy reader:
 *        true uses opts.dataDir; object {enabled?:true, dataDir?, allowedScopes?, now?, maxLexicalTerms?,
 *        maxListItems?, maxScanNodes?}. Default OFF; nothing is guessed or auto-discovered.
 */
export function createM3AssociationProvider(options = {}) {
  const opts = isRecord(options) ? options : {}
  let readIndex = null
  let closed = false
  let injectedLedger = null
  if (isRecord(opts.ledger)) {
    injectedLedger = { withSnapshot: (fn) => Promise.resolve(fn({ ledger: opts.ledger })), close() {} }
  } else if (typeof opts.dataDir === 'string' && opts.dataDir !== '') {
    readIndex = openM2ReadIndex(opts.dataDir)
  } else if (opts.withSnapshot === undefined) {
    throw errWithCode('M3_PROVIDER_CONFIG', 'createM3AssociationProvider requires dataDir or an injected ledger')
  } else {
    injectedLedger = opts
  }
  const readerHandle = injectedLedger || readIndex
  let legacyReader = null
  let ownedLegacy = false
  if (opts.legacyReader !== undefined && opts.legacyReader !== null) {
    if (!isRecord(opts.legacyReader) || typeof opts.legacyReader.searchLexical !== 'function') {
      throw errWithCode('M3_PROVIDER_CONFIG', 'legacyReader must implement searchLexical')
    }
    legacyReader = opts.legacyReader
  } else {
    const lm = opts.legacyMemory
    const enabled = lm === true || (isRecord(lm) && lm.enabled !== false)
    if (enabled) {
      const cfg = isRecord(lm) ? lm : {}
      const legacyDir = typeof cfg.dataDir === 'string' && cfg.dataDir.trim() !== '' ? cfg.dataDir : (typeof opts.dataDir === 'string' ? opts.dataDir : '')
      if (legacyDir === '') throw errWithCode('M3_PROVIDER_CONFIG', 'legacyMemory requires legacyMemory.dataDir or opts.dataDir')
      // The frozen M1 openReadIndex accepts only v1; owned legacy reads use the compatibility opener validated for v1..v5.
      const readerOptions = { dataDir: legacyDir, openReadIndex: openLegacyCompatibleGamReadIndex }
      for (const key of ['allowedScopes', 'now', 'maxLexicalTerms', 'maxListItems', 'maxScanNodes', 'openReadIndex']) {
        if (cfg[key] !== undefined) readerOptions[key] = cfg[key]
      }
      legacyReader = createLegacyMemoryReader(readerOptions)
      ownedLegacy = true
    }
  }

  async function resolveReader(context) {
    const r = opts.reader
    if (typeof r === 'function') return await r(context)
    return r || null
  }

  async function provider(providerContext = {}) {
    const startedAt = Date.now()
    const ctx = isRecord(providerContext) ? providerContext : {}
    const trace = {
      schemaVersion: M3_ASSOCIATION_PROVIDER_SCHEMA_VERSION,
      component: 'm3-association-provider',
      status: 'zero',
      needRetrieval: null,
      reason: null,
      threadId: ctx.threadId || null,
      revisionId: ctx.revisionId || null,
      sessionId: ctx.sessionId || null,
      contextEpoch: ctx.contextEpoch ?? null,
      scopeKey: null,
      bundleId: null,
      bundleHash: null,
      asOfSeq: null,
      observation: null,
      reference: null,
      plan: null,
      channels: null,
      gate: null,
      selected: [],
      sourceDiagnostics: [],
      sourceCapabilities: null,
      clarification: undefined,
      warnings: [],
      error: null,
      elapsedMs: 0,
    }
    let retrievalReader = null
    const finish = (association, clarification) => {
      if (retrievalReader) {
        try { trace.sourceDiagnostics = retrievalReader.diagnostics(); trace.sourceCapabilities = retrievalReader.describeSources() } catch { /* diagnostics are best effort */ }
      }
      trace.elapsedMs = Math.max(0, Date.now() - startedAt)
      return clarification ? { association, clarification, trace } : { association, trace }
    }
    if (closed) { trace.status = 'unavailable'; trace.reason = 'closed'; return finish([], null) }
    const view = isRecord(ctx.view) ? ctx.view : null
    if (!view) { trace.status = 'unavailable'; trace.reason = 'missing-work-view'; return finish([], null) }
    const workspaceKey = normalizeWorkspaceKey(ctx.workspaceKey || view.workspace_key || '')
    const scopeKey = workspaceKey
    trace.scopeKey = scopeKey
    if (!workspaceKey) { trace.status = 'unavailable'; trace.reason = 'missing-scope'; return finish([], null) }
    if (!readerHandle) { trace.status = 'unavailable'; trace.reason = 'read-index-unavailable'; return finish([], null) }

    let observation = null
    try {
      observation = extractPreStepObservation(ctx.payload || {}, { sessionId: ctx.sessionId, workspaceKey, at: ctx.at })
    } catch (error) {
      trace.status = 'unavailable'; trace.reason = 'observation-unavailable'
      trace.error = shortError(error)
      return finish([], null)
    }
    trace.observation = { turnKey: observation.turnKey ?? null, sourcePointer: observation.sourcePointer ?? null, chars: Array.from(observation.text || '').length }

    // Real ledger evidence -> verified/claimed artifact refs.
    let ledgerData
    try {
      ledgerData = await readerHandle.withSnapshot((snapshot) => {
        const ledger = snapshot && snapshot.ledger ? snapshot.ledger : snapshot
        const listEvidence = ledger && typeof ledger.listEvidence === 'function' ? ledger.listEvidence(ctx.threadId) : []
        const out = deriveLedgerArtifacts({ ledger, threadId: ctx.threadId, scopeKey, listEvidence })
        out.asOfSeq = snapshot && snapshot.asOfSeq !== undefined ? snapshot.asOfSeq : null
        return out
      })
    } catch (error) {
      trace.status = 'unavailable'; trace.reason = 'ledger-read-failed'; trace.error = shortError(error)
      return finish([], null)
    }
    if (Array.isArray(ledgerData.notes) && ledgerData.notes.length > 0) trace.warnings.push(...ledgerData.notes.slice(0, 8))
    const verifiedArtifacts = ledgerData.verified
    const claimedArtifacts = ledgerData.claimed

    // Reader acquisition (M3 storage reader contract).
    let reader = null
    try { reader = await resolveReader({ scopeKey, workspaceKey, threadId: ctx.threadId, revisionId: ctx.revisionId, sessionId: ctx.sessionId, contextEpoch: ctx.contextEpoch, view }) }
    catch (error) { trace.warnings.push('m3-reader-factory-failed'); trace.error = shortError(error) }
    const storageAvailable = !!(reader && typeof reader.searchLexical === 'function')
    const legacyAvailable = !!(legacyReader && typeof legacyReader.searchLexical === 'function')
    if (storageAvailable || legacyAvailable) {
      try {
        retrievalReader = createLegacyBridgedRetrievalReader({
          storageReader: storageAvailable ? reader : null,
          legacyReader: legacyAvailable ? legacyReader : null,
        })
      } catch (error) {
        trace.warnings.push('legacy-bridge-composition-failed'); trace.error = shortError(error); retrievalReader = null
      }
    }
    const readerAvailable = !!retrievalReader
    const models = isRecord(opts.models) ? opts.models : null
    const embedAvailable = !!(models && models.available !== false && typeof models.embed === 'function')
    const rerankAvailable = !!(models && models.available !== false && typeof models.rerank === 'function')
    const sources = [
      legacyAvailable
        ? { id: 'memory.experience', domain: 'memory', status: 'available', authority: LEGACY_BRIDGE_AUTHORITY, modes: ['lexical'], dense: false, verificationBasis: 'legacy-governance-record' }
        : { id: 'memory.experience', domain: 'memory', status: 'unavailable', reason: 'legacy-reader-not-configured' },
      legacyAvailable
        ? { id: 'memory.gam', domain: 'memory', status: 'unavailable', reason: 'covered-by-memory-experience' }
        : { id: 'memory.gam', domain: 'memory', status: 'unavailable', reason: 'm1-gam-source-not-wired' },
      { id: 'memory.deliverable', domain: 'memory', status: storageAvailable ? 'available' : 'unavailable', ...(storageAvailable ? {} : { reason: 'm3-reader-not-configured' }) },
      { id: 'memory.decision', domain: 'memory', status: storageAvailable ? 'available' : 'unavailable', ...(storageAvailable ? {} : { reason: 'm3-reader-not-configured' }) },
      { id: 'memory.alias', domain: 'memory', status: 'unavailable', reason: 'alias-scan-not-reported' },
      { id: 'model.embed', domain: 'model', status: embedAvailable ? 'available' : 'unavailable', ...(embedAvailable ? {} : { reason: 'model-embed-unavailable' }) },
      { id: 'model.rerank', domain: 'model', status: rerankAvailable ? 'available' : 'unavailable', ...(rerankAvailable ? {} : { reason: 'model-rerank-unavailable' }) },
    ]
    trace.sources = sources.map((s) => ({ ...s }))
    let corrections = typeof opts.corrections === 'function' ? opts.corrections({ ...ctx, view, scopeKey }) : opts.corrections
    if (!Array.isArray(corrections)) corrections = []
    const revision = { revisionId: ctx.revisionId || view.revision_id || null, revisionNo: view.revision_no ?? ctx.revisionNo ?? null, revisionHash: view.revision_hash ?? ctx.revisionHash ?? null, threadId: ctx.threadId || view.thread_id || null, asOfSeq: view.as_of_seq ?? null }
    const binding = { threadId: ctx.threadId || view.thread_id, threadRevisionId: revision.revisionId, threadRevisionNo: revision.revisionNo }
    const bundle = buildQueryContextBundle({
      view, revision, binding, scopeKey, workspaceKey, sessionId: ctx.sessionId ?? null, contextEpoch: ctx.contextEpoch ?? 0,
      observation, verifiedArtifacts, claimedArtifacts, retrievalSources: sources, corrections,
      asOfSeq: view.as_of_seq ?? null,
    })
    trace.bundleId = bundle.bundleId; trace.bundleHash = bundle.bundleHash; trace.asOfSeq = view.as_of_seq ?? null

    // Resolver snapshot: bounded M3 rows in scope + real ledger/view verified refs.
    let readerItems = []
    if (readerAvailable && typeof retrievalReader.listReferenceItems === 'function') {
      try { readerItems = retrievalReader.listReferenceItems({ scopeKeys: [scopeKey], limit: Math.max(1, Math.min(opts.snapshotLimit || 500, 2000)) }) || [] } catch (error) { trace.warnings.push('resolver-listItems-failed'); readerItems = [] }
    }
    const viewRefs = bundle.work.verifiedDeliverables.map((r) => ({ ...r, originThreadId: ctx.threadId || view.thread_id }))
    const snapshotItems = [...readerItems, ...verifiedArtifacts, ...viewRefs]
    const resolution = resolveReferences(bundle, { items: snapshotItems, recentlyNamed: Array.isArray(opts.recentlyNamed) ? opts.recentlyNamed : [] })
    trace.reference = {
      status: resolution.status,
      mentions: resolution.mentions.map((m) => ({
        surface: m.surface, kindHint: m.kindHint, status: m.status, rule: m.rule,
        ...(m.resolved ? { resolved: { type: m.resolved.type, id: m.resolved.id, title: m.resolved.title, path: m.resolved.path || null, commitSha: m.resolved.commitSha || null, verification: m.resolved.verification } } : {}),
        ...(m.candidates ? { candidates: m.candidates.map((c) => ({ type: c.type, id: c.id, title: c.title, why: c.why })) } : {}),
      })),
      reasons: resolution.reasons,
    }
    const planOpts = { ...(isRecord(opts.plan) ? opts.plan : {}) }
    if (opts.deadlineMs !== undefined && planOpts.deadlineMs === undefined) planOpts.deadlineMs = opts.deadlineMs
    const query = planMemoryQuery(bundle, resolution, planOpts)
    trace.needRetrieval = query.needRetrieval !== false
    trace.reason = query.reason || null
    trace.plan = query.needRetrieval === false ? null : { queryId: query.queryId, semanticChars: Array.from(query.semanticText).length, anchors: query.anchors, lexicalTerms: query.lexical.should.length, dense: query.channels.dense, deadlineMs: query.deadlineMs }

    if (query.needRetrieval === false) {
      trace.status = resolution.status === 'ambiguous' ? 'ambiguous' : (resolution.status === 'unbound' ? 'unbound' : 'not-needed')
      if (resolution.status === 'ambiguous') {
        const candidates = []
        for (const m of resolution.mentions) for (const c of m.candidates || []) if (!candidates.some((x) => x.id === c.id && x.type === c.type)) candidates.push({ ...c, mentions: [m.surface] })
        const bounded = candidates.slice(0, M3_CLARIFY_CANDIDATES_MAX)
        const lines = bounded.map((c, i) => (i + 1) + ') [' + c.type + '] ' + (c.title || c.id) + (c.why ? '（' + c.why + '）' : ''))
        const text = '【忆痕·指代待澄清｜非用户新指令】\n本轮指代不能唯一确定，未注入任何联想记忆。请先确认你指的是下面哪一个：\n' + lines.join('\n')
        const clarification = [{
          materialId: 'm3-clarify-' + String(bundle.bundleId || '').replace(/^qb_/, ''),
          kind: M3_CLARIFY_SOURCE_KIND,
          text,
          candidates: bounded,
          bundleHash: bundle.bundleHash,
          scopeKey,
          asOfSeq: view.as_of_seq ?? null,
        }]
        trace.clarification = { kind: 'candidate-list', candidates: bounded.map((c) => ({ type: c.type, id: c.id, title: c.title })) }
        return finish([], clarification)
      }
      return finish([], null)
    }

    if (!readerAvailable) {
      trace.status = 'unavailable'; trace.reason = 'm3-reader-not-configured'
      return finish([], null)
    }
    let retrieved
    try {
      const excludeIds = [...new Set([...(Array.isArray(opts.excludeIds) ? opts.excludeIds : []), ...viewRefs.map((r) => r.id)])]
      retrieved = await retrieveForAssembly({
        query, reader: retrievalReader, models: models || { available: false, reason: 'model-embed-unavailable' },
        now: Date.now, excludeIds, gateThresholds: opts.gateThresholds,
        deadlineMs: opts.deadlineMs !== undefined ? opts.deadlineMs : query.deadlineMs,
        ...(typeof opts.tokenize === 'function' ? { tokenize: opts.tokenize, tokenizerId: opts.tokenizerId || 'injected' } : {}),
      })
    } catch (error) {
      trace.status = 'unavailable'; trace.reason = 'retrieval-failed'; trace.error = shortError(error)
      return finish([], null)
    }
    trace.status = retrieved.status
    trace.reasons = retrieved.reasons
    trace.channels = retrieved.channels
    trace.gate = retrieved.gate.map((g) => ({ itemId: g.itemId, passed: g.passed, reason: g.reason, signals: g.signals }))
    trace.selected = retrieved.items.map((it) => ({ itemId: it.itemId, itemKind: it.itemKind, title: it.title, rankReason: it.rankReason, verification: it.verification, scopeKey: it.scopeKey, scores: it.scores, truncated: it.truncated, ...(it.authority ? { authority: it.authority, verificationBasis: it.verificationBasis || null } : {}) }))
    trace.retrievalTokens = retrieved.tokens
    trace.crossScope = retrieved.crossScope
    trace.retrievalElapsedMs = retrieved.elapsedMs
    trace.reasons = retrieved.reasons
    if (retrieved.status !== 'selected' || retrieved.items.length === 0) return finish([], null)
    const itemRefs = retrieved.items.map((it) => ({
      itemId: it.itemId, itemKind: it.itemKind, title: it.title, contentHash: it.contentHash ?? null, scopeKey: it.scopeKey, verification: it.verification, rankReason: it.rankReason,
      ...(it.authority === LEGACY_BRIDGE_AUTHORITY ? { authority: it.authority, verificationBasis: 'legacy-governance-record', source: 'legacy-gam-governance' } : {}),
    }))
    const legacySelected = retrieved.items.filter((it) => it.authority === LEGACY_BRIDGE_AUTHORITY)
    const material = {
      materialId: 'm3-assoc-' + String(query.queryId || '').replace(/^mq_/, ''),
      text: retrieved.injectionText,
      itemRefs,
      queryId: query.queryId,
      bundleHash: bundle.bundleHash,
      scopeKey,
      asOfSeq: view.as_of_seq ?? null,
      provider: 'm3-hybrid',
      ...(legacySelected.length > 0 ? { legacy: { authority: LEGACY_BRIDGE_AUTHORITY, verificationBasis: 'legacy-governance-record', count: legacySelected.length, itemIds: legacySelected.map((it) => it.itemId) } } : {}),
      ...(retrieved.channels.dense && retrieved.channels.dense.modelKey ? { modelKey: retrieved.channels.dense.modelKey } : {}),
      crossScope: retrieved.crossScope === true,
    }
    return finish([material], null)
  }

  return Object.freeze({
    provider,
    close() {
      if (closed) return
      closed = true
      try { if (readerHandle && typeof readerHandle.close === 'function') readerHandle.close() } catch { /* read handle close is best effort */ }
      if (ownedLegacy) { try { if (legacyReader && typeof legacyReader.close === 'function') legacyReader.close() } catch { /* owned legacy reader close is best effort */ } }
    },
    _readIndex: readIndex,
  })
}

export default { createM3AssociationProvider, deriveLedgerArtifacts, M3_ASSOCIATION_SOURCE_KIND, M3_CLARIFY_SOURCE_KIND }
