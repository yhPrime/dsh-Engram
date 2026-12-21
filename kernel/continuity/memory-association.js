/**
 * M4 visible long-term memory association provider (assembler.associationProvider).
 *
 * Read-only, deterministic, no model/network/write. It composes an optional M3
 * association provider with ordinary M4 long-term memories and keeps the
 * assembler contract: async (ctx) => { association: Material[], clarification?, trace }.
 *
 * Safety gates, in this order and over ALL live rows before any budget cut:
 *   1. ordinary memory only (kind !== 'rule'; active rules belong to rulesProvider)
 *   2. current scope: user applies everywhere; workspace/project must equal the
 *      normalized ctx workspace key; unknown/thread scopes fail closed
 *   3. visibility: the persisted m4_derived_state is authoritative. No row means
 *      cold+visible (the lifecycle default). visibility=hidden is excluded even
 *      when memory.pinned is true -- a pin never bypasses an explicit user
 *      negation. Temperature (hot/warm/cold) is informational and never a gate.
 *   4. relevance: only informative (non-generic) query terms count; a calibrated
 *      lexical coverage gate must pass. Pinned/always-looking memories are never
 *      dumped into context just because they are protected.
 *
 * Protection/temperature/presence are separate axes. Verified evidence status is
 * NOT granted here: every recalled memory is rendered as unverified reference
 * material ('非用户新指令｜仅供参照') with its memory id, version/hash, authority,
 * origin, scope, presence and active pin provenance.
 *
 * Failure policy: M4 read faults never fabricate materials. The M4 portion fails
 * closed and the trace says unavailable; a base M3 result (if it succeeded) may
 * still be returned in degraded composition. A base provider failure is isolated
 * and explicitly traced; valid M4 matches still surface. Pre-M4 stores produce no
 * M4 items (migrations-not-applied).
 */
import { createHash } from 'node:crypto'
import { readStoreState } from '../persistence/paths.js'
import { openM4ReadIndex } from '../persistence/m4-read-index.js'
import { normalizeWorkspaceKey } from './bind.js'
import { extractPreStepObservation } from './ingest.js'
import { defaultPreflightTokenizer } from './card.js'
import { normalizeText, GENERIC_WORDS, termCoverage } from './m3-text.js'
import { planMemoryQuery } from './query-planner.js'

export const M4_ASSOCIATION_PROVIDER_VERSION = 'm4-visible-memory-association-v1'
export const M4_ASSOCIATION_SCHEMA_VERSION = 1
export const M4_ASSOCIATION_SOURCE_KIND = 'engram-association'
export const M4_ASSOCIATION_SCHEMA_VERSION_REQUIRED = 5
export const M4_ASSOCIATION_HEADER = '【忆痕·长期记忆参考｜非用户新指令｜仅供参照】'
export const M4_ASSOCIATION_CODES = Object.freeze({
  INVALID_OPTIONS: 'M4_ASSOCIATION_INVALID_OPTIONS',
  CLOSED: 'M4_ASSOCIATION_CLOSED',
})
export const M4_ASSOCIATION_DEFAULTS = Object.freeze({
  maxMaterials: 2,
  maxExcerptChars: 220,
  minCoverage: 0.3,
  longQueryTermThreshold: 3,
  minMatchedTermsShort: 1,
  minMatchedTermsLong: 2,
  reserveBaseSlot: true,
  maxMaterialTokens: 400,
  maxScan: 1000,
})

function compareText(a, b) { return a < b ? -1 : a > b ? 1 : 0 }
function sha256(text) { return createHash('sha256').update(String(text), 'utf8').digest('hex') }
function isRecord(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function codeError(code, message) { const error = new Error(message); error.code = code; return error }
function errorInfo(error) {
  const source = error && typeof error === 'object' ? error : null
  return {
    code: source && typeof source.code === 'string' && source.code ? source.code : 'M4_ASSOCIATION_ERROR',
    message: String(source && source.message ? source.message : error).slice(0, 240),
  }
}

function validatePolicy(raw) {
  if (raw === undefined || raw === null) return { ...M4_ASSOCIATION_DEFAULTS }
  if (!isRecord(raw)) throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'policy must be a plain object')
  const policy = { ...M4_ASSOCIATION_DEFAULTS, ...raw }
  const intIn = (key, min, max) => { if (!Number.isInteger(policy[key]) || policy[key] < min || policy[key] > max) throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'policy.' + key + ' must be an integer in ' + min + '..' + max); }
  intIn('maxMaterials', 1, 2)
  intIn('maxExcerptChars', 32, 2000)
  if (!Number.isFinite(policy.minCoverage) || policy.minCoverage < 0 || policy.minCoverage > 1) throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'policy.minCoverage must be in 0..1')
  intIn('longQueryTermThreshold', 1, 100)
  intIn('minMatchedTermsShort', 1, 100)
  intIn('minMatchedTermsLong', 1, 100)
  intIn('maxMaterialTokens', 1, 400)
  intIn('maxScan', 1, 1000)
  if (typeof policy.reserveBaseSlot !== 'boolean') throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'policy.reserveBaseSlot must be boolean')
  return policy
}

function contextWorkspaceKey(ctx) {
  if (!ctx || typeof ctx.workspaceKey !== 'string' || ctx.workspaceKey.trim() === '') return null
  try { return normalizeWorkspaceKey(ctx.workspaceKey) } catch { return null }
}

function memoryScopeOf(memory) {
  if (memory && isRecord(memory.scope)) return { kind: memory.scope.kind, key: memory.scope.key }
  return { kind: memory && memory.scopeKind, key: memory && memory.scopeKey }
}

function pinClassOf(pin) { return pin.pinClass || pin.pin_class || 'unknown' }
function pinSourceOf(pin) { return pin.pinSource || pin.pin_source || null }
function pinReasonOf(pin) { return pin.pinReason || pin.pin_reason || null }
function pinIdOf(pin) { return pin.pinId || pin.pin_id || null }
function pinPinnedBy(pin) { return pin.pinnedBy || pin.pinned_by || null }
function pinPinnedAt(pin) { return pin.pinnedAt || pin.pinned_at || null }
function pinActive(pin) { return pin && (pin.active === undefined || pin.active === true || pin.active === 1) }

/** Remove generic/status words before term extraction so conversational glue
 *  ('继续处理这个任务', '好的，下一步', '帮我看看报告进度') cannot synthesize
 *  cross-word CJK bigrams such as 续处 and trigger a long-term lookup. */
function residualAfterGenericWords(text) {
  let out = normalizeText(text)
  const words = [...new Set(GENERIC_WORDS)].filter((w) => typeof w === 'string' && w.length > 0).sort((a, b) => b.length - a.length || compareText(a, b))
  for (const word of words) {
    if (/^[a-z0-9_.+-]+$/.test(word)) {
      const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      out = out.replace(new RegExp('(?<![a-z0-9_])' + escaped + '(?![a-z0-9_])', 'g'), ' ')
    } else {
      out = out.split(word).join(' ')
    }
  }
  return out
}

/** Pure query gate. Returns the informative planner terms or a skip reason. */
function queryGate(text) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: false, reason: 'missing-user-text', terms: [] }
  const residual = residualAfterGenericWords(text)
  if (residual.trim() === '') return { ok: false, reason: 'generic-or-empty-query', terms: [] }
  const plan = planMemoryQuery({ utterance: { text: residual }, work: null }, { status: 'none', mentions: [] })
  if (!plan.needRetrieval) return { ok: false, reason: plan.reason || 'generic-or-empty-query', terms: [] }
  const terms = plan.lexical.should.map((entry) => entry.term).filter((term) => typeof term === 'string' && term.length > 0)
  if (terms.length === 0) return { ok: false, reason: 'no-informative-query-terms', terms: [] }
  return { ok: true, reason: 'informative-query', terms }
}

function excerptOf(text, maxChars) {
  const flat = String(text).replace(/\s+/gu, ' ').trim()
  const chars = Array.from(flat)
  if (chars.length <= maxChars) return { text: flat, truncated: false }
  return { text: chars.slice(0, maxChars).join(''), truncated: true }
}

function activePinsOf(memory) {
  const raw = Array.isArray(memory && memory.pins) ? memory.pins : []
  return raw.filter(pinActive).map((pin) => ({
    pinId: pinIdOf(pin), pinClass: pinClassOf(pin), pinnedBy: pinPinnedBy(pin), pinSource: pinSourceOf(pin),
    pinReason: pinReasonOf(pin), pinnedAt: pinPinnedAt(pin),
  }))
}

function renderMemoryMaterial(memory, ref, policy) {
  const excerpt = excerptOf(ref.memoryText !== undefined ? ref.memoryText : memory.text, policy.maxExcerptChars)
  const pinLabel = ref.activePins.length > 0
    ? ref.activePins.map((p) => [p.pinClass, p.pinSource].filter(Boolean).join(':')).join('+')
    : 'none'
  const scopeLabel = ref.scope.kind + (ref.scope.kind === 'user' ? '' : ':' + String(ref.scope.key))
  const lines = [
    M4_ASSOCIATION_HEADER,
    '• [长期记忆参考｜kind=' + ref.kind + '｜authority=' + ref.authority + '（未核验）｜来源=' + ref.origin + '｜scope=' + scopeLabel + '｜presence=' + ref.presence + '｜pin=' + pinLabel + '｜温度=' + ref.temperature + '｜id=' + ref.memoryId + '｜version=' + ref.versionHash + '｜sha256=' + ref.contentHash.slice(0, 16) + '…] ' + excerpt.text + (excerpt.truncated ? ' …[reference excerpt truncated; full immutable version remains in storage]' : ''),
  ]
  const text = lines.join('\n')
  const materialId = ref.materialId
  const material = {
    materialId,
    text,
    provider: 'm4-visible-memory',
    itemRefs: [ref],
    scopeKey: ref.contextWorkspaceKey || (ref.scope.kind === 'user' ? 'user' : String(ref.scope.key)),
    asOfSeq: ref.asOfSeq,
    queryId: ref.queryId,
  }
  return material
}

/** Factory. Provide dataDir (normal production) or an injected read-only
 *  `reader` with the openM4ReadIndex contract (tests/diagnostics). baseProvider
 *  is an optional assembly-compatible provider (e.g. createM3AssociationProvider).
 *  The composite owns and closes both its reader and baseProvider.close(). */
export function createVisibleMemoryAssociationProvider(options = {}) {
  if (!isRecord(options)) throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'createVisibleMemoryAssociationProvider requires options')
  const { dataDir, reader: injectedReader, baseProvider, clock, onError } = options
  if (baseProvider !== undefined && baseProvider !== null && typeof baseProvider !== 'function') throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'baseProvider must be a function when provided')
  if (clock !== undefined && typeof clock !== 'function') throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'clock must be a function when provided')
  if (onError !== undefined && typeof onError !== 'function') throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'onError must be a function when provided')
  if (injectedReader !== undefined && injectedReader !== null) {
    if (typeof injectedReader.withSnapshot !== 'function') throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'reader must expose withSnapshot(fn)')
  } else if (typeof dataDir !== 'string' || dataDir.trim() === '') {
    throw codeError(M4_ASSOCIATION_CODES.INVALID_OPTIONS, 'dataDir is required unless a reader is injected')
  }
  const policy = validatePolicy(options.policy)
  let reader = injectedReader || null
  const ownsReader = !injectedReader
  // Injected readers are still opened/closed through the same field so close() is coherent;
  // an injected test reader is treated as owned by this provider instance.
  let closed = false
  let lastTrace = null
  let baseProviderRef = baseProvider || null

  function noteError(error, info) {
    if (typeof onError === 'function') { try { onError(error, info) } catch { /* diagnostics only */ } }
  }

  function closeReader() { try { if (reader && typeof reader.close === 'function') reader.close() } catch { /* ignore */ } reader = null }
  function close() {
    if (closed) return
    closed = true
    closeReader()
    try { if (baseProviderRef && typeof baseProviderRef.close === 'function') baseProviderRef.close() } catch { /* ignore */ }
  }

  function nowMs() { try { const value = typeof clock === 'function' ? clock() : Date.now(); return typeof value === 'number' && Number.isFinite(value) ? value : Date.now() } catch { return Date.now() } }

  async function callBase(ctx) {
    const info = { provided: Boolean(baseProviderRef), status: 'not-provided', count: 0, materials: [], clarification: [] }
    if (!baseProviderRef) return info
    try {
      const result = await baseProviderRef(ctx)
      let raw = null
      if (Array.isArray(result)) raw = result
      else if (isRecord(result)) {
        if (Array.isArray(result.association)) raw = result.association
        else if (Array.isArray(result.materials)) raw = result.materials
        else if (Array.isArray(result.items)) raw = result.items
      }
      if (!Array.isArray(raw)) { info.status = 'invalid'; info.error = { code: 'M4_ASSOCIATION_BASE_INVALID', message: 'baseProvider returned no material array' }; return info }
      const valid = []
      let invalid = 0
      for (const material of raw) {
        if (!isRecord(material) || typeof material.text !== 'string' || material.text.length === 0) { invalid += 1; continue }
        valid.push(material)
      }
      info.materials = valid
      info.count = valid.length
      if (invalid > 0) info.invalidCount = invalid
      if (isRecord(result) && Array.isArray(result.clarification)) info.clarification = result.clarification
      info.status = invalid > 0 && valid.length === 0 ? 'invalid' : 'ok'
      if (isRecord(result) && isRecord(result.trace)) info.traceStatus = typeof result.trace.status === 'string' ? result.trace.status : null
      return info
    } catch (error) {
      info.status = 'unavailable'
      info.error = errorInfo(error)
      info.materials = []
      info.count = 0
      noteError(error, { stage: 'baseProvider', version: M4_ASSOCIATION_PROVIDER_VERSION })
      return info
    }
  }

  function extractQuery(ctx) {
    const payload = isRecord(ctx && ctx.payload) ? ctx.payload : {}
    let observation = null
    try {
      observation = extractPreStepObservation(payload, {
        sessionId: typeof ctx.sessionId === 'string' && ctx.sessionId ? ctx.sessionId : 'm4-visible-association-session',
        workspaceKey: typeof ctx.workspaceKey === 'string' && ctx.workspaceKey ? ctx.workspaceKey : 'm4-visible-association-workspace',
      })
    } catch { observation = null }
    const text = observation && typeof observation.text === 'string' ? observation.text : (typeof payload.text === 'string' ? payload.text : '')
    let ws = contextWorkspaceKey(ctx)
    if (!ws && observation && typeof observation.workspaceKey === 'string' && observation.workspaceKey) { try { ws = normalizeWorkspaceKey(observation.workspaceKey) } catch { ws = null } }
    return { text, workspaceKey: ws }
  }

  async function readM4(ctx, workspaceKey, query, trace) {
    const m4 = { status: 'unavailable', reason: null, counts: { liveScanned: 0, ordinaryLive: 0, scopeMatched: 0, visibleEligible: 0, matched: 0, belowThreshold: 0, hiddenExcluded: 0, pinnedHiddenExcluded: 0, pinnedVisible: 0, coldVisible: 0, belowPreflightBudget: 0, duplicateBase: 0, excluded: {} }, candidates: [], matched: [], asOfSeq: null, generation: null, schemaVersion: null }
    trace.m4 = { status: m4.status, reason: null }
    if (!query.ok) { m4.status = 'skipped'; m4.reason = query.reason; return m4 }
    let marker = null
    if (!injectedReader) {
      try { marker = readStoreState(dataDir) } catch (error) {
        m4.status = 'unavailable'; m4.reason = 'store-state-invalid'; m4.error = errorInfo(error); trace.warnings.push('m4-association-unavailable'); noteError(error, { stage: 'store-state', version: M4_ASSOCIATION_PROVIDER_VERSION }); return m4
      }
      if (!marker || marker.backend !== 'sqlite' || Number(marker.schemaVersion || 0) < M4_ASSOCIATION_SCHEMA_VERSION_REQUIRED) {
        m4.status = 'migrations-not-applied'; m4.reason = 'schema-below-m4'; m4.schemaVersion = marker && marker.schemaVersion !== undefined ? marker.schemaVersion : null
        return m4
      }
    }
    try {
      if (!reader) reader = openM4ReadIndex(dataDir)
      const status = typeof reader.status === 'function' ? reader.status() : null
      if (status && status.migrated === false) { m4.status = 'migrations-not-applied'; m4.reason = 'schema-below-m4'; m4.schemaVersion = status.schemaVersion ?? null; return m4 }
      let snapshotError = null
      reader.withSnapshot((snapshot) => {
        try {
          const read = snapshot && snapshot.m4
          if (!read || typeof read.listMemories !== 'function') throw new TypeError('M4 read snapshot does not expose listMemories()')
          m4.asOfSeq = snapshot.asOfSeq ?? null
          m4.generation = snapshot.generation ?? null
          m4.schemaVersion = snapshot.schemaVersion ?? null
          const live = read.listMemories({ state: 'live', limit: policy.maxScan })
          if (!Array.isArray(live)) throw new TypeError('M4 listMemories() did not return an array')
          if (live.length >= policy.maxScan) trace.warnings.push('m4-association-scan-cap-reached')
          const derivedMap = new Map()
          if (typeof read.listDerived === 'function') {
            const rows = read.listDerived()
            if (!Array.isArray(rows)) throw new TypeError('M4 listDerived() did not return an array')
            for (const row of rows) if (row && typeof row.memoryId === 'string') derivedMap.set(row.memoryId, row)
          } else if (typeof read.getDerived === 'function') {
            for (const memory of live) if (memory && typeof memory.memoryId === 'string') derivedMap.set(memory.memoryId, read.getDerived(memory.memoryId))
          } else throw new TypeError('M4 read snapshot does not expose derived state')
          const exclude = (reason) => { m4.counts.excluded[reason] = (m4.counts.excluded[reason] || 0) + 1 }
          const seenIds = new Set()
          for (const memory of live) {
            m4.counts.liveScanned += 1
            if (!memory || typeof memory.memoryId !== 'string' || !memory.memoryId || seenIds.has(memory.memoryId)) continue
            seenIds.add(memory.memoryId)
            if (memory.kind === 'rule') { exclude('rule-kind-owned-by-rules-provider'); continue }
            if (memory.state !== 'live') { exclude('not-live'); continue }
            m4.counts.ordinaryLive += 1
            const scope = memoryScopeOf(memory)
            if (scope.kind !== 'user' && scope.kind !== 'workspace' && scope.kind !== 'project') { exclude('scope-unsupported'); continue }
            if (scope.kind !== 'user') {
              if (!workspaceKey || typeof scope.key !== 'string' || !scope.key.trim()) { exclude('scope-mismatch'); continue }
              let memoryWorkspace = null
              try { memoryWorkspace = normalizeWorkspaceKey(scope.key) } catch { memoryWorkspace = null }
              if (!memoryWorkspace || memoryWorkspace !== workspaceKey) { exclude('scope-mismatch'); continue }
            }
            m4.counts.scopeMatched += 1
            const derived = derivedMap.get(memory.memoryId) || null
            let temperature = 'cold'
            let visibility = 'visible'
            let derivedReason = null
            if (derived) {
              visibility = derived.visibility
              temperature = typeof derived.temperature === 'string' ? derived.temperature : 'unknown'
              derivedReason = derived.reason ?? null
              if (visibility !== 'hidden' && visibility !== 'visible') { exclude('visibility-invalid'); continue }
              if (visibility === 'hidden') {
                m4.counts.hiddenExcluded += 1
                if (memory.pinned === true) m4.counts.pinnedHiddenExcluded += 1
                exclude('hidden'); continue
              }
            }
            if (typeof memory.text !== 'string' || memory.text.trim() === '') { exclude('empty-text'); continue }
            m4.counts.visibleEligible += 1
            if (memory.pinned === true) m4.counts.pinnedVisible += 1
            if (temperature === 'cold') m4.counts.coldVisible += 1
            const match = matchMemory(memory, query.terms, policy)
            if (!match.passed) { m4.counts.belowThreshold += 1; exclude('below-lexical-threshold'); continue }
            const contentHash = typeof memory.contentHash === 'string' && memory.contentHash ? memory.contentHash : sha256(memory.text)
            const revision = Number.isInteger(memory.currentVersionNo) ? memory.currentVersionNo : Number(memory.currentVersionNo)
            const versionHash = 'v' + revision + '-' + contentHash
            const activePins = activePinsOf(memory)
            const candidate = { memory, contentHash, revision, versionHash, activePins, scope, temperature, derivedReason, visibility: 'visible', match }
            m4.candidates.push(candidate)
          }
          m4.candidates.sort((a, b) => (b.match.coverage - a.match.coverage) || (b.match.matchedCount - a.match.matchedCount) || compareText(a.memory.memoryId, b.memory.memoryId))
          m4.counts.matched = m4.candidates.length
        } catch (error) { snapshotError = error }
      })
      if (snapshotError) throw snapshotError
      m4.status = 'ok'
      m4.reason = m4.candidates.length > 0 ? 'matched' : 'no-match'
      return m4
    } catch (error) {
      m4.status = 'unavailable'; m4.reason = 'm4-read-failed'; m4.error = errorInfo(error); m4.candidates = []
      trace.warnings.push('m4-association-unavailable')
      closeReader()
      noteError(error, { stage: 'read-snapshot', version: M4_ASSOCIATION_PROVIDER_VERSION })
      return m4
    }
  }

  async function provider(ctx = {}) {
    const startedMs = nowMs()
    if (closed) throw codeError(M4_ASSOCIATION_CODES.CLOSED, 'visible memory association provider is closed')
    const trace = {
      schemaVersion: M4_ASSOCIATION_SCHEMA_VERSION,
      component: 'm4-visible-memory-association',
      providerVersion: M4_ASSOCIATION_PROVIDER_VERSION,
      status: 'no-match', reason: null,
      sessionId: typeof ctx.sessionId === 'string' ? ctx.sessionId : null,
      contextEpoch: ctx.contextEpoch ?? null,
      workspaceKey: null,
      policy: { ...policy },
      query: { informative: false, termCount: 0, terms: [], gate: null },
      counts: { baseReturned: 0, m4Returned: 0, returned: 0, baseSuppressed: 0, duplicateBase: 0 },
      matched: [], selected: [], warnings: [], elapsedMs: 0,
    }
    try {
      const base = await callBase(ctx)
      trace.base = { provided: base.provided, status: base.status, count: base.count, invalidCount: base.invalidCount || 0, traceStatus: base.traceStatus || null, ...(base.error ? { error: base.error } : {}) }
      if (base.status === 'unavailable' || base.status === 'invalid') trace.warnings.push('base-association-unavailable')
      trace.counts.baseReturned = base.count
      const extracted = extractQuery(ctx)
      trace.workspaceKey = extracted.workspaceKey
      const query = queryGate(extracted.text)
      trace.query = { informative: query.ok, termCount: query.terms.length, terms: query.terms, gate: { minCoverage: policy.minCoverage, longQueryTermThreshold: policy.longQueryTermThreshold, minMatchedTermsShort: policy.minMatchedTermsShort, minMatchedTermsLong: policy.minMatchedTermsLong }, skipReason: query.ok ? null : query.reason }
      const m4 = await readM4(ctx, extracted.workspaceKey, query, trace)
      const m4Out = { status: m4.status, reason: m4.reason, ...(m4.error ? { error: m4.error } : {}), counts: m4.counts, asOfSeq: m4.asOfSeq, generation: m4.generation, schemaVersion: m4.schemaVersion, matched: m4.candidates.map((c) => ({ memoryId: c.memory.memoryId, versionId: c.memory.currentVersionId ?? null, revision: c.revision, versionHash: c.versionHash, contentHash: c.contentHash, score: c.match.coverage, coverage: c.match.coverage, matchedTerms: c.match.matchedTerms, pinned: c.memory.pinned === true, temperature: c.temperature, authority: c.memory.authority, presence: c.memory.presence })) }
      trace.m4 = m4Out
      trace.matched = m4Out.matched
      // Compose without exceeding the two-material association slot. With a usable base result,
      // reserve one slot for M3 (reserveBaseSlot=true) so M4 can add at most one item;
      // M4 matched items are emitted first so a relevant protected/ordinary memory is not starved.
      const validBase = base.status === 'ok' ? base.materials.slice() : []
      const m4CapWhenBase = policy.reserveBaseSlot ? Math.max(0, policy.maxMaterials - 1) : policy.maxMaterials
      const m4Cap = validBase.length > 0 ? m4CapWhenBase : policy.maxMaterials
      const baseRefKeys = new Set()
      for (const material of validBase) {
        if (Array.isArray(material.itemRefs)) for (const ref of material.itemRefs) {
          if (!isRecord(ref)) continue
          const id = ref.itemId ?? ref.id ?? ref.memoryId
          if (typeof id === 'string' && id) baseRefKeys.add('id:' + id)
          const h = ref.contentHash ?? ref.hash
          if (typeof h === 'string' && h) baseRefKeys.add('hash:' + h)
        }
      }
      const m4Materials = []
      let m4SuppressedByCap = 0
      for (const candidate of m4.candidates) {
        if (m4Materials.length >= m4Cap) { m4SuppressedByCap += 1; continue }
        if (baseRefKeys.has('id:' + candidate.memory.memoryId) || baseRefKeys.has('hash:' + candidate.contentHash)) { trace.counts.duplicateBase += 1; m4.counts.duplicateBase += 1; continue }
        const materialId = 'm4-assoc-' + candidate.memory.memoryId + '-' + candidate.versionHash.slice(-12)
        const ref = {
          materialId, itemId: candidate.memory.memoryId, itemKind: 'm4-long-term-memory', memoryId: candidate.memory.memoryId, kind: candidate.memory.kind,
          versionId: candidate.memory.currentVersionId ?? null, revision: candidate.revision, versionHash: candidate.versionHash, contentHash: candidate.contentHash,
          authority: candidate.memory.authority ?? null, origin: candidate.memory.origin ?? null, presence: candidate.memory.presence ?? null,
          scope: candidate.scope, pinned: candidate.activePins.length > 0, activePins: candidate.activePins,
          temperature: candidate.temperature, visibility: candidate.visibility, derivedReason: candidate.derivedReason,
          verification: 'unverified_reference', verified: false,
          userInstruction: false, instructionStatus: 'reference-not-user-instruction',
          matchedTerms: candidate.match.matchedTerms, coverage: candidate.match.coverage,
          contextWorkspaceKey: extracted.workspaceKey, asOfSeq: m4.asOfSeq, queryId: truncateQueryId(query.terms, extracted.workspaceKey, m4.asOfSeq),
          memoryText: candidate.memory.text,
        }
        const material = renderMemoryMaterial(candidate.memory, ref, policy)
        const estimatedTokens = defaultPreflightTokenizer(material.text)
        if (estimatedTokens > policy.maxMaterialTokens) { m4.counts.belowPreflightBudget += 1; m4SuppressedByCap += 1; continue }
        // Strip the internal rendering excerpt from structured refs; the full text is never duplicated in source metadata.
        delete ref.memoryText
        ref.estimatedTokens = estimatedTokens
        m4Materials.push(material)
        trace.selected.push({ materialId, source: 'm4', memoryId: candidate.memory.memoryId, versionId: candidate.memory.currentVersionId ?? null, versionHash: candidate.versionHash, contentHash: candidate.contentHash, estimatedTokens, pinned: candidate.activePins.length > 0, temperature: candidate.temperature })
      }
      let baseKept = validBase.slice(0, Math.max(0, policy.maxMaterials - m4Materials.length))
      // If M4 produced nothing (no matches/gates), base can use the full remaining slots.
      if (m4Materials.length === 0) baseKept = validBase.slice(0, policy.maxMaterials)
      trace.counts.m4Returned = m4Materials.length
      trace.counts.baseKept = baseKept.length
      trace.counts.baseSuppressed = Math.max(0, validBase.length - baseKept.length)
      if (m4SuppressedByCap > 0) trace.counts.m4SuppressedBySlot = m4SuppressedByCap
      if (trace.counts.baseSuppressed > 0) trace.warnings.push('base-association-suppressed-for-slot')
      const association = [...m4Materials, ...baseKept]
      if (association.length > policy.maxMaterials) throw new Error('internal composition exceeded material slot')
      const clarification = base.clarification.length > 0 ? base.clarification : undefined
      trace.counts.returned = association.length
      if (association.length > 0) { trace.status = 'retrieved'; trace.reason = m4Materials.length > 0 ? 'm4-and-or-base-retrieved' : 'base-retrieved' }
      else if (m4.status === 'unavailable') { trace.status = 'unavailable'; trace.reason = m4.reason || 'm4-unavailable' }
      else if (m4.status === 'migrations-not-applied') { trace.status = 'migrations-not-applied'; trace.reason = m4.reason || 'schema-below-m4' }
      else if (m4.status === 'skipped') { trace.status = 'skipped'; trace.reason = m4.reason || 'query-skipped' }
      else if (m4.status === 'ok') { trace.status = 'no-match'; trace.reason = m4.reason || 'no-match' }
      else { trace.status = 'no-match'; trace.reason = m4.reason || 'no-match' }
      if (m4.status === 'unavailable' && association.length > 0) trace.warnings.push('m4-association-degraded-base-returned')
      trace.elapsedMs = Math.max(0, nowMs() - startedMs)
      lastTrace = trace
      const out = { association, trace }
      if (clarification) out.clarification = clarification
      return out
    } catch (error) {
      // Defensive only: no internal error may turn into fabricated association material.
      trace.status = 'unavailable'; trace.reason = 'association-provider-internal-error'; trace.error = errorInfo(error); trace.warnings.push('m4-association-unavailable'); trace.elapsedMs = Math.max(0, nowMs() - startedMs)
      lastTrace = trace; noteError(error, { stage: 'provider', version: M4_ASSOCIATION_PROVIDER_VERSION })
      return { association: [], trace }
    }
  }

  provider.getLastTrace = () => lastTrace
  provider.close = close
  provider.version = M4_ASSOCIATION_PROVIDER_VERSION
  provider.policy = Object.freeze({ ...policy })
  provider.inspect = () => ({ dataDir: dataDir || null, ownsReader, baseAttached: Boolean(baseProviderRef), closed, policy: { ...policy } })
  return provider
}

function truncateQueryId(terms, workspaceKey, asOfSeq) {
  return 'm4mq_' + sha256(JSON.stringify({ terms, workspaceKey: workspaceKey || null, asOfSeq: asOfSeq ?? null })).slice(0, 24)
}

function matchMemory(memory, terms, policy) {
  const coverage = termCoverage(terms, memory.text)
  const matchedCount = coverage.matchedTerms.length
  const shortQuery = coverage.total < policy.longQueryTermThreshold
  const requiredCount = shortQuery ? policy.minMatchedTermsShort : policy.minMatchedTermsLong
  const passed = coverage.total > 0 && coverage.coverage >= policy.minCoverage && matchedCount >= requiredCount
  return { passed, coverage: coverage.coverage, matchedTerms: coverage.matchedTerms, matchedCount, totalTerms: coverage.total }
}

export { queryGate, residualAfterGenericWords }
export default createVisibleMemoryAssociationProvider
