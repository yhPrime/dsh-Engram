// M4 ordinary-memory lifecycle governor.
// Temperature and pin protection are independent axes. This module never edits
// canonical memory rows, pins, rules, L0 objects or source files. Automatic
// criteria only produce append-only decisions and derived visibility/temperature.
import { createHash, randomUUID } from 'node:crypto'
import {
  computeHeat, normalizeHeatPolicy, normalizeSignals, heatPolicyHash,
  groupFeedbackSignals, extractFeedbackSignals,
  SIGNAL_KINDS, DEFAULT_HEAT_POLICY, HeatError
} from './heat.js'

export const LIFECYCLE_POLICY_SCHEMA_VERSION = 1
export const LIFECYCLE_POLICY_VERSION = 'm4-lifecycle-v1-uncalibrated'
export const LIFECYCLE_MODES = Object.freeze(['off', 'shadow', 'gray', 'on'])
export const LIFECYCLE_CRITERIA = Object.freeze(['negation', 'expiry', 'duplicate', 'low_heat'])
export const LIFECYCLE_CODES = Object.freeze({
  INVALID_INPUT: 'LIFECYCLE_INVALID_INPUT',
  INVALID_POLICY: 'LIFECYCLE_POLICY_INVALID',
  INVALID_STORE: 'LIFECYCLE_STORE_INVALID',
  CONFIRM_REQUIRED: 'LIFECYCLE_CONFIRM_REQUIRED',
  ABORTED: 'LIFECYCLE_ABORTED',
  UNAVAILABLE: 'LIFECYCLE_PERSISTENCE_UNAVAILABLE',
  HARD_ERASE_UNSUPPORTED: 'LIFECYCLE_HARD_ERASE_UNSUPPORTED'
})
export class LifecycleError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'LifecycleError'
    this.code = code
    this.details = deepFreeze(isPlain(details) ? cloneJson(details) : { reason: String(details) })
  }
}
function lifecycleError(code, message, details) { return new LifecycleError(code, message, details) }
function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k) }
function isPlain(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const p = Object.getPrototypeOf(v)
  return p === Object.prototype || p === null
}
function cloneJson(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)) }
function deepFreeze(v) {
  if (v && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v)
    for (const k of Object.keys(v)) deepFreeze(v[k])
  }
  return v
}
function assertKeys(v, allowed, name, code = LIFECYCLE_CODES.INVALID_INPUT) {
  if (!isPlain(v)) throw lifecycleError(code, name + ' must be a plain object')
  for (const k of Object.keys(v)) if (!allowed.includes(k)) throw lifecycleError(code, name + ' has unknown field: ' + k)
}
function assertString(v, name, { min = 1, max = 1024, optional = false, code = LIFECYCLE_CODES.INVALID_INPUT } = {}) {
  if (optional && (v === undefined || v === null)) return undefined
  if (typeof v !== 'string' || v.length < min || v.length > max) {
    throw lifecycleError(code, name + ' must be a string of length ' + min + '..' + max)
  }
  return v
}
function stableStringify(v) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v)
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']'
  return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + stableStringify(v[k])).join(',') + '}'
}
export function sha256Text(text) { return createHash('sha256').update(String(text), 'utf8').digest('hex') }
export function normalizeMemoryText(text) {
  return String(text).normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
}
function parseTimeMs(value, name, { allowString = true } = {}) {
  let ms
  if (value instanceof Date) ms = value.getTime()
  else if (typeof value === 'number') ms = value
  else if (allowString && typeof value === 'string' && value.trim() !== '') ms = Date.parse(value)
  else throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, name + ' must be a Date, finite epoch ms, or ISO date string')
  if (!Number.isFinite(ms)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, name + ' is not a valid date')
  return ms
}
function nowMsFrom(clock) {
  const v = clock()
  return v instanceof Date ? v.getTime() : v
}
function iso(ms) { return new Date(ms).toISOString() }

export const DEFAULT_LIFECYCLE_POLICY = deepFreeze({
  schemaVersion: LIFECYCLE_POLICY_SCHEMA_VERSION,
  version: LIFECYCLE_POLICY_VERSION,
  calibrated: false,
  criteria: { negation: true, lowHeat: true, duplicate: true, expiry: true },
  lowHeat: {
    archiveBand: 'cold',
    requireCompleteSignalCoverage: true,
    autoRestoreOnReengagement: false
  },
  duplicate: { sameKind: true, normalization: 'nfkc_ws_casefold_v1' },
  expiry: { metadataKeys: ['valid_to'] },
  heat: DEFAULT_HEAT_POLICY
})

// Normalize policy overrides. Any parameter change must carry a new top-level
// version so that persisted runs can be replayed and distinguished.
export function normalizeLifecyclePolicy(overrides = {}) {
  assertKeys(overrides, ['schemaVersion', 'version', 'calibrated', 'criteria', 'lowHeat', 'duplicate', 'expiry', 'heat'], 'lifecycle policy', LIFECYCLE_CODES.INVALID_POLICY)
  const schemaVersion = overrides.schemaVersion === undefined ? 1 : overrides.schemaVersion
  if (schemaVersion !== 1) throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'unsupported lifecycle policy schemaVersion')
  const version = overrides.version === undefined ? LIFECYCLE_POLICY_VERSION : assertString(overrides.version, 'policy.version', { max: 160, code: LIFECYCLE_CODES.INVALID_POLICY })
  if (typeof version !== 'string' || version.trim() === '') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.version must be non-empty')
  const calibrated = overrides.calibrated === undefined ? false : overrides.calibrated
  if (typeof calibrated !== 'boolean') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.calibrated must be boolean')
  const criteriaIn = overrides.criteria === undefined ? {} : overrides.criteria
  assertKeys(criteriaIn, ['negation', 'lowHeat', 'duplicate', 'expiry'], 'policy.criteria', LIFECYCLE_CODES.INVALID_POLICY)
  const criteria = {}
  for (const k of ['negation', 'lowHeat', 'duplicate', 'expiry']) {
    const v = has(criteriaIn, k) ? criteriaIn[k] : true
    if (typeof v !== 'boolean') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.criteria.' + k + ' must be boolean')
    criteria[k] = v
  }
  const lowIn = overrides.lowHeat === undefined ? {} : overrides.lowHeat
  assertKeys(lowIn, ['archiveBand', 'requireCompleteSignalCoverage', 'autoRestoreOnReengagement'], 'policy.lowHeat', LIFECYCLE_CODES.INVALID_POLICY)
  const archiveBand = has(lowIn, 'archiveBand') ? lowIn.archiveBand : 'cold'
  if (archiveBand !== 'cold' && archiveBand !== 'warm') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.lowHeat.archiveBand must be cold or warm')
  const lowHeat = {
    archiveBand,
    requireCompleteSignalCoverage: has(lowIn, 'requireCompleteSignalCoverage') ? lowIn.requireCompleteSignalCoverage : true,
    autoRestoreOnReengagement: has(lowIn, 'autoRestoreOnReengagement') ? lowIn.autoRestoreOnReengagement : false
  }
  for (const k of ['requireCompleteSignalCoverage', 'autoRestoreOnReengagement']) if (typeof lowHeat[k] !== 'boolean') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.lowHeat.' + k + ' must be boolean')
  const dupIn = overrides.duplicate === undefined ? {} : overrides.duplicate
  assertKeys(dupIn, ['sameKind', 'normalization'], 'policy.duplicate', LIFECYCLE_CODES.INVALID_POLICY)
  const sameKind = has(dupIn, 'sameKind') ? dupIn.sameKind : true
  if (typeof sameKind !== 'boolean') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.duplicate.sameKind must be boolean')
  if (has(dupIn, 'normalization') && dupIn.normalization !== 'nfkc_ws_casefold_v1') throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'unsupported duplicate normalization')
  const duplicate = { sameKind, normalization: 'nfkc_ws_casefold_v1' }
  const expIn = overrides.expiry === undefined ? {} : overrides.expiry
  assertKeys(expIn, ['metadataKeys'], 'policy.expiry', LIFECYCLE_CODES.INVALID_POLICY)
  let metadataKeys = ['valid_to']
  if (has(expIn, 'metadataKeys')) {
    if (!Array.isArray(expIn.metadataKeys) || expIn.metadataKeys.length < 1 || expIn.metadataKeys.length > 16) throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy.expiry.metadataKeys must be a non-empty array')
    metadataKeys = expIn.metadataKeys.map(k => {
      if (typeof k !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/.test(k)) throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'invalid expiry metadata key')
      return k
    })
    if (new Set(metadataKeys).size !== metadataKeys.length) throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'duplicate expiry metadata key')
  }
  let heat
  try { heat = normalizeHeatPolicy(overrides.heat === undefined ? {} : overrides.heat) }
  catch (error) { throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'invalid heat policy: ' + error.message, { cause: error.code }) }
  const normalized = deepFreeze({ schemaVersion, version, calibrated, criteria, lowHeat, duplicate, expiry: { metadataKeys }, heat })
  const parameters = cloneJson(normalized)
  delete parameters.version
  const defaultParameters = cloneJson(DEFAULT_LIFECYCLE_POLICY)
  delete defaultParameters.version
  if (normalized.version === LIFECYCLE_POLICY_VERSION && stableStringify(parameters) !== stableStringify(defaultParameters)) {
    throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'policy parameter changes require a new policy.version; the default version name is reserved for unmodified parameters')
  }
  return normalized
}
export function lifecyclePolicyHash(policy) {
  const normalized = normalizeLifecyclePolicy(policy)
  return createHash('sha256').update(stableStringify(normalized), 'utf8').digest('hex')
}
function publicPolicy(policy) {
  return {
    version: policy.version, calibrated: policy.calibrated, criteria: cloneJson(policy.criteria),
    lowHeat: cloneJson(policy.lowHeat), duplicate: cloneJson(policy.duplicate), expiry: cloneJson(policy.expiry),
    heat: { ...policy.heat }, heatPolicyHash: heatPolicyHash(policy.heat)
  }
}

// ---- snapshot normalization ----
function recordId(raw, ...names) {
  for (const n of names) if (has(raw, n) && raw[n] !== undefined && raw[n] !== null) return raw[n]
  return undefined
}
function parseObjectField(raw, objectName, jsonName) {
  if (has(raw, objectName) && raw[objectName] !== undefined && raw[objectName] !== null) {
    if (!isPlain(raw[objectName])) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'store returned non-object ' + objectName)
    return cloneJson(raw[objectName])
  }
  if (has(raw, jsonName) && typeof raw[jsonName] === 'string') {
    try {
      const v = JSON.parse(raw[jsonName])
      if (isPlain(v)) return v
    } catch { /* handled below */ }
    throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'store returned malformed ' + jsonName)
  }
  return {}
}
function normalizeDerivedRow(raw) {
  if (!isPlain(raw)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'derived row must be object')
  const memoryId = recordId(raw, 'memoryId', 'memory_id')
  if (typeof memoryId !== 'string' || !memoryId) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'derived row lacks memory_id')
  const temperature = raw.temperature === undefined ? 'cold' : raw.temperature
  const visibility = raw.visibility === undefined ? 'visible' : raw.visibility
  if (!['hot', 'warm', 'cold'].includes(temperature) || !['visible', 'hidden'].includes(visibility)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'derived row has invalid axes')
  const computedAt = recordId(raw, 'computedAt', 'computed_at') ?? null
  const reason = recordId(raw, 'reason') ?? null
  if (computedAt !== null && typeof computedAt !== 'string') throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'derived computedAt must be ISO string')
  if (reason !== null && typeof reason !== 'string') throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'derived reason must be string')
  return { memoryId, temperature, visibility, computedAt, reason, details: parseObjectField(raw, 'details', 'details_json') }
}
function normalizeMemoryRow(raw) {
  if (!isPlain(raw)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'memory row must be object')
  const memoryId = recordId(raw, 'memoryId', 'memory_id')
  if (typeof memoryId !== 'string' || !memoryId) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'memory row lacks memory_id')
  const kind = raw.kind
  if (typeof kind !== 'string' || !kind) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'memory ' + memoryId + ' lacks kind')
  const scopeKind = recordId(raw, 'scopeKind', 'scope_kind')
  const scopeKey = recordId(raw, 'scopeKey', 'scope_key')
  if (typeof scopeKind !== 'string' || typeof scopeKey !== 'string') throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'memory ' + memoryId + ' lacks scope')
  const state = raw.state === undefined ? 'live' : raw.state
  if (typeof state !== 'string') throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'memory ' + memoryId + ' has invalid state')
  let currentText = recordId(raw, 'currentText', 'current_text')
  if (currentText === undefined) currentText = recordId(raw, 'text')
  if (currentText !== null && currentText !== undefined && typeof currentText !== 'string') throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'memory ' + memoryId + ' currentText must be string')
  let normalizedTextHash = recordId(raw, 'normalizedTextHash', 'normalized_text_hash') ?? null
  if (normalizedTextHash !== null && (typeof normalizedTextHash !== 'string' || !/^[0-9a-f]{64}$/i.test(normalizedTextHash))) normalizedTextHash = null
  if (!normalizedTextHash && typeof currentText === 'string' && currentText.trim() !== '') normalizedTextHash = sha256Text(normalizeMemoryText(currentText))
  if (normalizedTextHash) normalizedTextHash = normalizedTextHash.toLowerCase()
  const currentVersionNo = recordId(raw, 'currentVersionNo', 'current_version_no') ?? null
  const createdAt = recordId(raw, 'createdAt', 'created_at') ?? null
  const updatedAt = recordId(raw, 'updatedAt', 'updated_at') ?? null
  return {
    memoryId, kind, scopeKind, scopeKey, state, currentText: currentText ?? null,
    normalizedTextHash, currentVersionNo, createdAt, updatedAt,
    authority: raw.authority ?? null, origin: raw.origin ?? null,
    pinned: raw.pinned === true, presence: raw.presence ?? null,
    metadata: parseObjectField(raw, 'metadata', 'metadata_json')
  }
}
export function normalizeLifecycleSnapshot(raw) {
  if (!isPlain(raw)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'store snapshot must be object')
  if (!Array.isArray(raw.memories)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'store snapshot must include memories array')
  const memories = new Map()
  for (const r of raw.memories) {
    const m = normalizeMemoryRow(r)
    if (memories.has(m.memoryId)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'duplicate memory in snapshot: ' + m.memoryId)
    memories.set(m.memoryId, m)
  }
  const activePins = new Set()
  const pinRows = raw.activePins !== undefined ? raw.activePins : (raw.pins !== undefined ? raw.pins : [])
  if (!Array.isArray(pinRows)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'activePins must be array')
  for (const p of pinRows) {
    if (typeof p === 'string') { activePins.add(p); continue }
    if (!isPlain(p)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'pin row must be object')
    if (p.active === false || p.active === 0) continue
    const id = recordId(p, 'memoryId', 'memory_id')
    if (typeof id !== 'string' || !id) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'pin row lacks memory_id')
    activePins.add(id)
  }
  const derived = new Map()
  const dRows = raw.derived !== undefined ? raw.derived : []
  if (!Array.isArray(dRows)) throw lifecycleError(LIFECYCLE_CODES.INVALID_STORE, 'derived must be array')
  for (const r of dRows) {
    const d = normalizeDerivedRow(r)
    derived.set(d.memoryId, d)
  }
  return { memories, activePins, derived, rawAudit: Array.isArray(raw.feedbackEvents) ? raw.feedbackEvents : null }
}

// ---- pure evaluation ----
function hiddenReasonOf(existing) {
  if (existing.visibility !== 'hidden') return null
  const d = existing.details || {}
  if (typeof d.hiddenReason === 'string' && d.hiddenReason) return d.hiddenReason
  if (typeof d.hidden_reason === 'string' && d.hidden_reason) return d.hidden_reason
  if (typeof existing.reason === 'string' && existing.reason) return existing.reason
  return 'unknown'
}
function validToFromMetadata(metadata, keys) {
  for (const key of keys) {
    if (!has(metadata, key) || metadata[key] === undefined || metadata[key] === null) continue
    const value = metadata[key]
    let ms = NaN
    if (typeof value === 'number' && Number.isFinite(value)) ms = value
    else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value)
    else return { present: true, key, value, valid: false, ms: null }
    if (!Number.isFinite(ms)) return { present: true, key, value, valid: false, ms: null }
    return { present: true, key, value, valid: true, ms }
  }
  return { present: false, key: null, value: null, valid: false, ms: null }
}
function bandQualifies(band, archiveBand) {
  if (archiveBand === 'warm') return band === 'warm' || band === 'cold'
  return band === 'cold'
}
function stateLabel(before, tempMaybe) {
  const temperature = tempMaybe !== undefined ? tempMaybe : before.temperature
  const visibility = before.visibility
  const hiddenReason = before.hiddenReason ?? null
  return visibility + ':' + (hiddenReason || 'visible') + ':' + temperature
}
function makeDerived(temperature, visibility, reason, details, computedAt) {
  return { temperature, visibility, computedAt, reason, details: cloneJson(details) }
}
function retainedDisposition(details) {
  const keep = {}
  for (const k of ['lastRestoredAt', 'lastRestoredBy', 'lastRestoreReason']) if (has(details, k)) keep[k] = details[k]
  if (details.negatedByUser === true) {
    for (const k of ['negatedByUser', 'negatedAt', 'negatedBySignalId']) if (has(details, k)) keep[k] = details[k]
  }
  return keep
}
function buildDetails(policy, heat, coverage, existingDetails, extra) {
  const generated = { ...retainedDisposition(existingDetails || {}), policyVersion: policy.version, heatPolicyVersion: policy.heat.version, heatCoverage: coverage }
  if (heat) {
    generated.heatScore = heat.heatScore
    generated.thermalBand = heat.thermalBand
    generated.usefulness = heat.usefulness
    generated.useCount = heat.useCount
    generated.lastUsedAt = heat.lastUsedAt
    generated.signalCount = heat.signalCount
  }
  return { ...generated, ...extra }
}
function rankCanonical(a, b) {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
  const ar = a.authority === 'user' ? 0 : 1
  const br = b.authority === 'user' ? 0 : 1
  if (ar !== br) return ar - br
  const ac = a.createdAtMs
  const bc = b.createdAtMs
  if (ac !== bc) return ac < bc ? -1 : 1
  return a.mem.memoryId < b.mem.memoryId ? -1 : (a.mem.memoryId > b.mem.memoryId ? 1 : 0)
}
function decisionSkipReasonFor(modeEligible, effectiveMode, scopeEligible) {
  if (modeEligible) return null
  if (effectiveMode === 'shadow') return 'shadow_mode'
  if (effectiveMode === 'gray' && !scopeEligible) return 'gray_scope_not_whitelisted'
  return 'not_eligible'
}

// Evaluate a normalized snapshot. This is pure: no I/O, no clock reads, no mutation.
export function evaluateLifecycleSnapshot(snapshot, options = {}) {
  const policy = options.policy && options.policy.version && options.policy.criteria ? options.policy : normalizeLifecyclePolicy(options.policy || {})
  const nowMs = options.nowMs
  if (!Number.isFinite(nowMs)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'nowMs must be finite')
  const effectiveMode = options.effectiveMode
  if (!['shadow', 'gray', 'on'].includes(effectiveMode)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'effectiveMode must be shadow, gray or on')
  const scopes = Array.isArray(options.scopes) ? options.scopes : []
  const rawByMemory = options.byMemory && typeof options.byMemory === 'object' ? options.byMemory : {}
  const coverage = options.coverage || 'none'
  const nowIso = iso(nowMs)
  const warnings = []
  const heatEvidenceUsable = coverage === 'complete' || (coverage === 'partial' && policy.lowHeat.requireCompleteSignalCoverage === false)
  if (policy.criteria.lowHeat && !heatEvidenceUsable) {
    warnings.push('low_heat evidence is not complete; temperature is not advanced and no low-heat hiding is proposed. Trusted retrieval/adoption instrumentation is absent; only explicit feedback records are available.')
  } else if (policy.criteria.lowHeat && coverage !== 'complete') {
    // An explicit policy opt-in makes partial evidence usable, but never makes it complete.
    warnings.push('low_heat evidence is partial and is consumed only because the policy explicitly permits incomplete coverage. Trusted retrieval/adoption instrumentation is absent; only explicit feedback records are available.')
  }
  const infos = new Map()
  for (const mem of snapshot.memories.values()) {
    if (mem.kind === 'rule' || mem.state !== 'live') continue
    const pinned = snapshot.activePins.has(mem.memoryId)
    const existing = snapshot.derived.get(mem.memoryId) || { memoryId: mem.memoryId, temperature: 'cold', visibility: 'visible', computedAt: null, reason: null, details: {} }
    const before = { temperature: existing.temperature, visibility: existing.visibility, hiddenReason: hiddenReasonOf(existing), autoHidden: existing.details.autoHidden === true, duplicateOf: existing.details.duplicateOf ?? null }
    let rawSignals = rawByMemory[mem.memoryId] === undefined ? [] : rawByMemory[mem.memoryId]
    if (!Array.isArray(rawSignals)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'signals for memory ' + mem.memoryId + ' must be an array')
    let normalizedSignals
    try { normalizedSignals = normalizeSignals(rawSignals, policy.heat) }
    catch (error) { if (error instanceof HeatError && error.code === 'HEAT_INVALID_SIGNAL') throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'invalid feedback signal for ' + mem.memoryId + ': ' + error.message, { memoryId: mem.memoryId }); throw error }
    let heat = null
    try { heat = computeHeat(rawSignals, { policy: policy.heat, now: nowMs }) } catch (error) { throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'cannot compute heat for ' + mem.memoryId + ': ' + error.message) }
    const lastRestoredMs = typeof existing.details.lastRestoredAt === 'string' ? Date.parse(existing.details.lastRestoredAt) : NaN
    const restoredAtMs = Number.isFinite(lastRestoredMs) ? lastRestoredMs : null
    const isAfterRestore = s => restoredAtMs === null || s.atMs > restoredAtMs
    const negativeKinds = ['correction', 'disputed', 'incorrect']
    const explicitNegative = normalizedSignals.filter(s => s.actorKind === 'user' && negativeKinds.includes(s.kind) && isAfterRestore(s))
    const latestExplicitNegative = explicitNegative.length ? explicitNegative[explicitNegative.length - 1] : null
    const modelNegative = normalizedSignals.filter(s => s.actorKind === 'model' && negativeKinds.includes(s.kind) && isAfterRestore(s))
    const latestModelNegative = modelNegative.length ? modelNegative[modelNegative.length - 1] : null
    const validTo = validToFromMetadata(mem.metadata || {}, policy.expiry.metadataKeys)
    const expiryHit = policy.criteria.expiry && validTo.present && validTo.valid && nowMs >= validTo.ms
    const invalidValidTo = policy.criteria.expiry && validTo.present && !validTo.valid
    const eligibleDuplicate = existing.visibility === 'visible' && !latestExplicitNegative
    infos.set(mem.memoryId, { mem, pinned, existing, before, normalizedSignals, heat, latestExplicitNegative, latestModelNegative, validTo, expiryHit, invalidValidTo, eligibleDuplicate, createdAtMs: mem.createdAt ? Date.parse(mem.createdAt) : NaN, scopeEligible: mem.scopeKind === 'workspace' && scopes.includes(mem.scopeKey) })
  }
  // Group normalized-equivalent visible memories. Expired/negative candidates do
  // not become canonical; pinned memories are always first and never hidden by
  // duplicate. Rules/superseded rows are not candidates.
  const groups = new Map()
  for (const info of infos.values()) {
    if (!policy.criteria.duplicate || !info.eligibleDuplicate) continue
    if (info.expiryHit && !info.pinned) continue
    if (!info.mem.normalizedTextHash) continue
    const groupKey = info.mem.scopeKind + '\u0000' + info.mem.scopeKey + '\u0000' + (policy.duplicate.sameKind ? info.mem.kind : '*') + '\u0000' + info.mem.normalizedTextHash
    if (!groups.has(groupKey)) groups.set(groupKey, [])
    groups.get(groupKey).push({ mem: info.mem, pinned: info.pinned, authority: info.mem.authority, createdAtMs: Number.isFinite(info.createdAtMs) ? info.createdAtMs : Number.POSITIVE_INFINITY })
  }
  const duplicateCanonical = new Map()
  const duplicatePinnedSkips = new Map()
  const protectedCanonical = new Set()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    const sorted = group.slice().sort(rankCanonical)
    const canonical = sorted[0]
    protectedCanonical.add(canonical.mem.memoryId)
    for (const member of sorted.slice(1)) {
      if (member.pinned) duplicatePinnedSkips.set(member.mem.memoryId, canonical.mem.memoryId)
      else duplicateCanonical.set(member.mem.memoryId, canonical.mem.memoryId)
    }
  }
  const counts = { scanned: snapshot.memories.size, ordinaryLive: infos.size, proposals: 0, applied: 0, hidden: 0, restored: 0, temperatureChanged: 0, shadowSuppressed: 0, grayScopeSkipped: 0, pinnedSkipped: 0, suspectedNegationSkipped: 0, duplicateCanonicalProtected: 0 }
  const pinnedSkippedIds = new Set()
  const decisions = []
  const addDecision = d => { decisions.push(d); return d }
  const pinSkip = (info, criterion, action, details, reason) => {
    const skip = { memoryId: info.mem.memoryId, criterion, action: action === 'skip' ? 'skip' : action, applied: false, skipReason: 'pin_immune_skip', reason: reason || 'active pin is immune to automatic lifecycle changes', before: info.before, proposed: details || null }
    if (criterion) skip.criterion = criterion
    addDecision(skip)
    pinnedSkippedIds.add(info.mem.memoryId)
    return skip
  }
  for (const info of infos.values()) {
    const mem = info.mem
    const id = mem.memoryId
    const existing = info.existing
    const before = info.before
    const scopeEligible = info.scopeEligible
    const modeEligible = effectiveMode === 'on' || (effectiveMode === 'gray' && scopeEligible)
    const base = { policyVersion: policy.version, heatPolicyVersion: policy.heat.version, signalCoverage: coverage, computedAt: nowIso }
    if (info.pinned) {
      if (info.latestExplicitNegative) addDecision({ memoryId: id, criterion: 'negation', action: 'skip', applied: false, skipReason: 'pin_immune_skip', reason: 'explicit user negative feedback on pinned memory requires explicit user correction flow; automatic negation is skipped', before, evidenceSignalId: info.latestExplicitNegative.signalId })
      if (info.latestModelNegative) addDecision({ memoryId: id, criterion: 'negation', action: 'skip', applied: false, skipReason: 'suspected_negation_requires_user_confirmation', reason: 'model feedback is only a nomination; suspected negation is not applied automatically', before, evidenceSignalId: info.latestModelNegative.signalId })
      if (info.expiryHit) pinSkip(info, 'expiry', 'hide', { visibility: 'hidden', hiddenReason: 'expired', validTo: info.validTo.value })
      if (duplicatePinnedSkips.has(id)) pinSkip(info, 'duplicate', 'hide', { duplicateOf: duplicatePinnedSkips.get(id) }, 'pinned duplicate candidates are never merged or hidden automatically')
      if (policy.criteria.lowHeat && heatEvidenceUsable && bandQualifies(info.heat.thermalBand, policy.lowHeat.archiveBand)) pinSkip(info, 'low_heat', 'hide', { thermalBand: info.heat.thermalBand }, 'pinned memory is never archived or cooled by automatic low-heat evaluation')
      continue
    }
    const hideHits = []
    if (policy.criteria.negation && info.latestExplicitNegative && !(existing.visibility === 'hidden' && before.hiddenReason === 'negated')) {
      hideHits.push({ criterion: 'negation', hiddenReason: 'negated', autoHidden: false, reason: 'explicit user negative/correction feedback after the last restore', extra: { negatedByUser: true, negatedAt: info.latestExplicitNegative.at, negatedBySignalId: info.latestExplicitNegative.signalId } })
    }
    if (info.expiryHit && existing.visibility === 'visible') {
      hideHits.push({ criterion: 'expiry', hiddenReason: 'expired', autoHidden: true, reason: 'explicit validity deadline elapsed under policy ' + policy.version, extra: { validToKey: info.validTo.key, validTo: info.validTo.value } })
    }
    if (policy.criteria.duplicate && existing.visibility === 'visible' && duplicateCanonical.has(id)) {
      hideHits.push({ criterion: 'duplicate', hiddenReason: 'duplicate', autoHidden: true, reason: 'normalized-equivalent duplicate; canonical record remains visible', extra: { duplicateOf: duplicateCanonical.get(id) } })
    }
    const lowHeatBandHit = policy.criteria.lowHeat && heatEvidenceUsable && bandQualifies(info.heat.thermalBand, policy.lowHeat.archiveBand)
    let canonicalProtection = false
    if (lowHeatBandHit && existing.visibility === 'visible') {
      if (protectedCanonical.has(id)) { canonicalProtection = true; counts.duplicateCanonicalProtected++ }
      else hideHits.push({ criterion: 'low_heat', hiddenReason: 'low_heat_archived', autoHidden: true, reason: 'thermal band below archive threshold under policy ' + policy.version, extra: { thermalBand: info.heat.thermalBand } })
    }
    const tempBand = heatEvidenceUsable ? info.heat.thermalBand : existing.temperature
    if (hideHits.length) {
      const order = { negation: 0, expiry: 1, duplicate: 2, low_heat: 3 }
      hideHits.sort((a, b) => order[a.criterion] - order[b.criterion])
      const primary = hideHits[0]
      const skipReason = decisionSkipReasonFor(modeEligible, effectiveMode, scopeEligible)
      const applied = skipReason === null
      const extra = { hiddenReason: primary.hiddenReason, duplicateOf: primary.extra.duplicateOf ?? null, autoHidden: primary.autoHidden, ...primary.extra }
      if (primary.criterion !== 'negation') { delete extra.negatedByUser; delete extra.negatedAt; delete extra.negatedBySignalId }
      const derived = makeDerived(tempBand, 'hidden', primary.hiddenReason, buildDetails(policy, heatEvidenceUsable ? info.heat : null, coverage, existing.details, extra), nowIso)
      addDecision({ memoryId: id, criterion: primary.criterion, action: 'hide', applied, skipReason, reason: primary.reason, before, derived, evidenceSignalId: primary.criterion === 'negation' ? info.latestExplicitNegative.signalId : (primary.criterion === 'duplicate' ? duplicateCanonical.get(id) : null) })
      for (const other of hideHits.slice(1)) addDecision({ memoryId: id, criterion: other.criterion, action: 'skip', applied: false, skipReason: 'superseded_by_priority:' + primary.criterion, reason: 'another automatic criterion has higher priority for this memory', before })
      if (info.latestModelNegative) addDecision({ memoryId: id, criterion: 'negation', action: 'skip', applied: false, skipReason: 'suspected_negation_requires_user_confirmation', reason: 'model feedback is only a nomination; suspected negation is not applied automatically', before, evidenceSignalId: info.latestModelNegative.signalId })
      if (info.invalidValidTo) addDecision({ memoryId: id, criterion: 'expiry', action: 'skip', applied: false, skipReason: 'invalid_valid_to', reason: 'validity metadata is present but not a parseable date/number; expiry was not guessed', before })
    } else {
      let did = false
      if (policy.criteria.lowHeat && policy.lowHeat.autoRestoreOnReengagement && existing.visibility === 'hidden' && before.autoHidden === true && before.hiddenReason === 'low_heat_archived' && heatEvidenceUsable && !lowHeatBandHit) {
        const skipReason = decisionSkipReasonFor(modeEligible, effectiveMode, scopeEligible)
        const applied = skipReason === null
        const derived = makeDerived(tempBand, 'visible', 'policy_reengagement', buildDetails(policy, info.heat, coverage, existing.details, { hiddenReason: null, duplicateOf: null, autoHidden: false, restoredByPolicy: policy.version, restoredAt: nowIso }), nowIso)
        addDecision({ memoryId: id, criterion: 'low_heat', action: 'restore', applied, skipReason, reason: 're-engagement under explicit policy opt-in restored auto-archived memory', before, derived })
        did = true
      } else if (policy.criteria.lowHeat && heatEvidenceUsable && tempBand !== existing.temperature) {
        const skipReason = decisionSkipReasonFor(modeEligible, effectiveMode, scopeEligible)
        const applied = skipReason === null
        const extra = { hiddenReason: existing.visibility === 'hidden' ? before.hiddenReason : null, duplicateOf: existing.visibility === 'hidden' ? before.duplicateOf : null, autoHidden: existing.visibility === 'hidden' ? before.autoHidden : false }
        const derived = makeDerived(tempBand, existing.visibility, existing.visibility === 'hidden' ? (existing.reason || 'retained_hidden') : 'heat_policy', buildDetails(policy, info.heat, coverage, existing.details, extra), nowIso)
        addDecision({ memoryId: id, criterion: 'low_heat', action: 'temperature', applied, skipReason, reason: 'thermal band changed under policy ' + policy.version, before, derived })
        did = true
      }
      if (canonicalProtection) addDecision({ memoryId: id, criterion: 'low_heat', action: 'skip', applied: false, skipReason: 'duplicate_canonical_protected', reason: 'canonical member of a duplicate group is not archived by low-heat cleanup', before })
      if (info.latestModelNegative) addDecision({ memoryId: id, criterion: 'negation', action: 'skip', applied: false, skipReason: 'suspected_negation_requires_user_confirmation', reason: 'model feedback is only a nomination; suspected negation is not applied automatically', before, evidenceSignalId: info.latestModelNegative.signalId })
      if (info.invalidValidTo) addDecision({ memoryId: id, criterion: 'expiry', action: 'skip', applied: false, skipReason: 'invalid_valid_to', reason: 'validity metadata is present but not a parseable date/number; expiry was not guessed', before })
      void did
    }
  }
  for (const d of decisions) {
    if (d.skipReason === 'suspected_negation_requires_user_confirmation') { counts.suspectedNegationSkipped++; continue }
    // A pinned memory's would-be hide is an immunity probe, not a lifecycle proposal.
    if (d.skipReason === 'pin_immune_skip') continue
    if (d.action === 'skip') continue
    counts.proposals++
    if (d.applied) {
      counts.applied++
      if (d.action === 'hide') counts.hidden++
      else if (d.action === 'restore') counts.restored++
      else if (d.action === 'temperature') counts.temperatureChanged++
    } else if (d.skipReason === 'shadow_mode') counts.shadowSuppressed++
    else if (d.skipReason === 'gray_scope_not_whitelisted') counts.grayScopeSkipped++
  }
  counts.pinnedSkipped = pinnedSkippedIds.size
  counts.pinnedSkipHits = decisions.filter(d => d.skipReason === 'pin_immune_skip').length
  return { effectiveMode, warnings, decisions, counts, coverage, heatEvidenceUsable, policyVersion: policy.version, policyHash: lifecyclePolicyHash(policy), policy }
}

// ---- persistence adapter contract ----
// Injected store contract (all methods async unless noted):
//   snapshot() -> {memories, activePins, derived, feedbackEvents?}
//   feedbackEvents?() -> audit rows with action 'memory.feedback.recorded'
//   applyRun(payload) -> {ok, runId, idempotent?, previous?:{report}, appliedCount?}
//   restore({memoryId,userId,requestId,confirm,reason,at}) -> persistence result
//   userNegate({memoryId,userId,requestId,confirm,reason,expectedVersionNo?,at}) -> persistence result
//   rollback({runId,policyVersion,toMode,actorKind,actorId,userId?,reason,asOf}) -> persistence result
//   recordFeedback(input) -> {ok,auditId?,signal?}
const STORE_METHODS = ['snapshot', 'applyRun', 'restore', 'userNegate', 'rollback', 'recordFeedback']
function validateStore(store) {
  if (!store || typeof store !== 'object') return null
  for (const k of ['snapshot', 'applyRun']) if (typeof store[k] !== 'function') return null
  return store
}
function storeMethod(store, name) {
  if (!store || typeof store[name] !== 'function') throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence method is not available: ' + name + ' (requires storage lifecycle adapter)')
  return store[name].bind(store)
}
function adapterFromRuntime(runtime) {
  if (!runtime || typeof runtime !== 'object') return null
  const direct = runtime.actor && runtime.actor.m4 && runtime.actor.m4.lifecycle
  const alt = runtime.m4 && runtime.m4.lifecycle
  const candidate = direct || alt || runtime.lifecycle || (typeof runtime.snapshot === 'function' && typeof runtime.applyRun === 'function' ? runtime : null)
  return validateStore(candidate)
}
function normalizeMode(value, name = 'mode') {
  if (typeof value !== 'string' || !LIFECYCLE_MODES.includes(value)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, name + ' must be one of off, shadow, gray, on')
  return value
}
function normalizeScopes(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'gray scopes must be an array')
  const out = []
  for (const s of raw) {
    if (typeof s !== 'string' || s.trim() === '' || s.length > 512) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'gray scope must be a non-empty workspace/project key')
    if (!out.includes(s.trim())) out.push(s.trim())
  }
  return out
}
function normalizeRuntimeConfig(raw) {
  if (raw === undefined || raw === null) return {}
  if (!isPlain(raw)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'lifecycle config must be an object')
  // Deliberately never reads the dead legacy key 'forgetting'.
  const mode = raw.m4ForgettingMode !== undefined ? raw.m4ForgettingMode : raw.mode
  if (mode !== undefined && mode !== null) normalizeMode(mode)
  const scopes = raw.m4ForgettingGrayScopes !== undefined ? raw.m4ForgettingGrayScopes : (raw.grayScopes !== undefined ? raw.grayScopes : raw.scopes)
  if (scopes !== undefined && scopes !== null) normalizeScopes(scopes)
  return raw
}
async function resolveSignalInput(store, inputSignals, snapshot) {
  if (inputSignals !== undefined) {
    assertKeys(inputSignals, ['coverage', 'byMemory', 'source'], 'signals')
    const coverage = inputSignals.coverage
    if (!['complete', 'partial', 'none'].includes(coverage)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'signals.coverage must be complete, partial or none')
    let rawMap = inputSignals.byMemory === undefined ? {} : inputSignals.byMemory
    if (rawMap instanceof Map) rawMap = Object.fromEntries(rawMap)
    if (!isPlain(rawMap)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'signals.byMemory must be an object or Map')
    const byMemory = {}
    for (const k of Object.keys(rawMap)) {
      if (!Array.isArray(rawMap[k])) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'signals for ' + k + ' must be an array')
      byMemory[k] = cloneJson(rawMap[k])
    }
    return { coverage, byMemory, source: typeof inputSignals.source === 'string' ? inputSignals.source : 'injected' }
  }
  let rows = snapshot.rawAudit
  let source = 'store-snapshot-feedback-events'
  if (!rows && store && typeof store.feedbackEvents === 'function') { rows = await store.feedbackEvents(); source = 'feedback-audit-append-log' }
  if (Array.isArray(rows)) {
    // Feedback audit rows are an unbounded, incomplete source: only explicit
    // user/model feedback is present. Never treat them as complete usage data.
    const byMemory = groupFeedbackSignals(rows)
    return { coverage: 'partial', byMemory: cloneJson(byMemory), source }
  }
  return { coverage: 'none', byMemory: {}, source: 'unavailable' }
}
function buildEventsAndAudits(evaluation, meta, decisions) {
  const { policy, policyHash, effectiveMode, runId, nowIso, actorKind, actorId, coverage } = meta
  const events = []
  const audits = []
  const eventMap = { hide: 'memory.hidden', restore: 'memory.restored', temperature: 'memory.temperature_changed' }
  for (const d of decisions) {
    const fromState = stateLabel(d.before)
    if (d.applied && d.derived) {
      const toState = stateLabel(d.before, d.derived.temperature).replace(':' + (d.before.hiddenReason || 'visible') + ':', ':' + (d.derived.details.hiddenReason || 'visible') + ':')
      const eventType = eventMap[d.action]
      const hiddenReason = d.derived.details.hiddenReason || null
      const duplicateOf = d.derived.details.duplicateOf || null
      // Flatten the disposition summary for audit readers; keep the full derived row nested.
      const details = { runId, criterion: d.criterion, action: d.action, policyVersion: policy.version, policyHash, skipReason: null, temperature: d.derived.temperature, visibility: d.derived.visibility, hiddenReason, duplicateOf, autoHidden: d.derived.details.autoHidden === true, derived: { temperature: d.derived.temperature, visibility: d.derived.visibility, hiddenReason, duplicateOf } }
      events.push({ memoryId: d.memoryId, eventType, fromState, toState, actorKind, actorId, reason: d.reason, requestId: runId, details, createdAt: nowIso })
      const auditAction = { hide: 'memory.archive', restore: 'memory.restore', temperature: 'memory.temperature' }[d.action]
      audits.push({ actorKind, actorId, action: auditAction, targetKind: 'm4_memory', targetId: d.memoryId, requestId: runId, at: nowIso, detail: { ...details, before: d.before } })
    } else if (d.skipReason === 'pin_immune_skip') {
      const eventType = 'pin.skip_immune'
      const details = { runId, criterion: d.criterion || 'unspecified', action: d.action || 'skip', policyVersion: policy.version, policyHash, skipReason: d.skipReason, pinned: true }
      events.push({ memoryId: d.memoryId, eventType, fromState, toState: fromState, actorKind, actorId, reason: d.reason, requestId: runId, details, createdAt: nowIso })
      audits.push({ actorKind, actorId, action: 'memory.pin.skip_immune', targetKind: 'm4_memory', targetId: d.memoryId, requestId: runId, at: nowIso, detail: { ...details } })
    }
  }
  audits.unshift({
    actorKind, actorId, action: 'memory.lifecycle.run', targetKind: 'm4_policy_run', targetId: runId, requestId: runId, at: nowIso,
    detail: { runId, requestedMode: meta.requestedMode, effectiveMode, policyVersion: policy.version, policyHash, calibrated: policy.calibrated, coverage: { mode: coverage.mode, source: coverage.source, heatEvidenceUsable: coverage.heatEvidenceUsable }, counts: evaluation.counts, warnings: evaluation.warnings }
  })
  return { events, audits }
}

export const HARD_ERASE_CAPABILITY = deepFreeze({
  supported: false,
  code: LIFECYCLE_CODES.HARD_ERASE_UNSUPPORTED,
  required: ['two-step user-confirmed erase request service (m4_erase_requests has no service)', 'active pin release confirmation', 'physical erasure primitive for immutable content-addressed L0 objects, append-only cold segments and retained backups'],
  message: 'Hard erase is not implemented: no M4 erase service and no L0 physical-erasure primitive exist in this build. Automatic lifecycle governance cannot erase immutable source, rule, pin or backup data.'
})
export function hardErase() {
  throw lifecycleError(LIFECYCLE_CODES.HARD_ERASE_UNSUPPORTED, HARD_ERASE_CAPABILITY.message, { required: HARD_ERASE_CAPABILITY.required })
}

export function createLifecycleGovernor(options = {}) {
  if (!isPlain(options)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'createLifecycleGovernor options must be a plain object')
  let policy
  try { policy = normalizeLifecyclePolicy(options.policy === undefined ? {} : options.policy) }
  catch (error) { if (error instanceof LifecycleError) throw error; throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, error.message) }
  const policyHash = lifecyclePolicyHash(policy)
  const clock = typeof options.clock === 'function' ? options.clock : () => Date.now()
  const store = validateStore(options.store) || adapterFromRuntime(options.runtime)
  const actorId = typeof options.actorId === 'string' && options.actorId.trim() ? options.actorId.trim() : 'governor:m4-lifecycle'
  const getConfig = typeof options.getConfig === 'function' ? options.getConfig : null
  const runIdGenerator = typeof options.runIdGenerator === 'function' ? options.runIdGenerator : () => 'm4run_' + randomUUID()

  async function effectiveConfig(input = {}) {
    let runtimeConfig = {}
    if (getConfig) runtimeConfig = normalizeRuntimeConfig(await getConfig())
    else runtimeConfig = normalizeRuntimeConfig(options.config || { m4ForgettingMode: options.mode, m4ForgettingGrayScopes: options.grayScopes !== undefined ? options.grayScopes : options.scopes })
    let mode
    if (input.mode !== undefined) mode = normalizeMode(input.mode, 'runOnce.mode')
    else if (runtimeConfig.m4ForgettingMode !== undefined) mode = normalizeMode(runtimeConfig.m4ForgettingMode, 'm4ForgettingMode')
    else if (runtimeConfig.mode !== undefined) mode = normalizeMode(runtimeConfig.mode, 'mode')
    else mode = 'off'
    let scopesRaw
    if (input.scopes !== undefined || input.grayScopes !== undefined) scopesRaw = input.grayScopes !== undefined ? input.grayScopes : input.scopes
    else if (runtimeConfig.m4ForgettingGrayScopes !== undefined) scopesRaw = runtimeConfig.m4ForgettingGrayScopes
    else if (runtimeConfig.grayScopes !== undefined) scopesRaw = runtimeConfig.grayScopes
    else if (runtimeConfig.scopes !== undefined) scopesRaw = runtimeConfig.scopes
    else scopesRaw = []
    const scopes = normalizeScopes(scopesRaw)
    let effectiveMode = mode
    let grayNote = null
    if (mode === 'gray' && scopes.length === 0) { effectiveMode = 'shadow'; grayNote = 'gray_scope_empty_effective_shadow' }
    return { requestedMode: mode, effectiveMode, scopes, grayNote }
  }

  async function runOnce(input = {}) {
    assertKeys(input, ['mode', 'scopes', 'grayScopes', 'asOf', 'runId', 'signals', 'signal'], 'runOnce')
    const signal = input.signal
    const aborted = () => { if (signal && signal.aborted) throw lifecycleError(LIFECYCLE_CODES.ABORTED, 'lifecycle run aborted before persistence') }
    aborted()
    const config = await effectiveConfig(input)
    aborted()
    if (config.effectiveMode === 'off') {
      return deepFreeze({ ok: true, skipped: true, reason: 'mode_off', runId: null, mode: 'off', effectiveMode: 'off', policyVersion: policy.version, decisions: [], events: [], counts: { scanned: 0, ordinaryLive: 0, proposals: 0, applied: 0 }, warnings: [] })
    }
    if (!store) throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence is unavailable: storage must inject the lifecycle store adapter (snapshot/applyRun/...)')
    let nowMs
    if (input.asOf !== undefined) nowMs = parseTimeMs(input.asOf, 'runOnce.asOf')
    else { nowMs = nowMsFrom(clock); if (!Number.isFinite(nowMs)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'clock returned an invalid time') }
    const nowIso = iso(nowMs)
    let runId
    if (input.runId !== undefined) runId = assertString(input.runId, 'runOnce.runId', { max: 128 })
    else { runId = runIdGenerator(); assertString(runId, 'runId', { max: 128 }) }
    const snapshot = normalizeLifecycleSnapshot(await storeMethod(store, 'snapshot')({ asOf: nowIso }))
    aborted()
    const resolvedSignals = await resolveSignalInput(store, input.signals, snapshot)
    aborted()
    const evaluation = evaluateLifecycleSnapshot(snapshot, { policy, nowMs, effectiveMode: config.effectiveMode, scopes: config.scopes, byMemory: resolvedSignals.byMemory, coverage: resolvedSignals.coverage })
    const decisionList = evaluation.decisions
    const coverage = { mode: resolvedSignals.coverage, source: resolvedSignals.source, heatEvidenceUsable: evaluation.heatEvidenceUsable }
    const meta = { policy, policyHash, requestedMode: config.requestedMode, effectiveMode: config.effectiveMode, runId, nowIso, actorKind: 'governor', actorId, coverage }
    const built = buildEventsAndAudits(evaluation, meta, decisionList)
    const warnings = evaluation.warnings.slice()
    if (config.grayNote) warnings.push(config.grayNote)
    const draft = {
      ok: true, runId, policyVersion: policy.version, policyHash, mode: config.requestedMode, effectiveMode: config.effectiveMode,
      asOf: nowIso, shadow: config.effectiveMode === 'shadow', calibrated: policy.calibrated, coverage: { mode: resolvedSignals.coverage, source: resolvedSignals.source, heatEvidenceUsable: evaluation.heatEvidenceUsable },
      scopes: config.effectiveMode === 'gray' ? config.scopes : [], counts: evaluation.counts, warnings,
      decisions: decisionList, events: built.events, audits: built.audits, idempotent: false
    }
    const payload = {
      runId, policyVersion: policy.version, policyHash, mode: config.effectiveMode, requestedMode: config.requestedMode,
      asOf: nowIso, scopes: config.effectiveMode === 'gray' ? config.scopes : [], policy: publicPolicy(policy),
      actorKind: 'governor', actorId, coverage: draft.coverage, counts: evaluation.counts, warnings,
      decisions: decisionList, events: built.events, audits: built.audits, report: draft
    }
    let result
    try { result = await storeMethod(store, 'applyRun')(payload) }
    catch (error) { if (error instanceof LifecycleError) throw error; throw error }
    if (result && result.ok === false) throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence rejected the run')
    if (result && result.idempotent === true) {
      const previous = result.previous && result.previous.report
      const base = previous && isPlain(previous) ? cloneJson(previous) : cloneJson(draft)
      return deepFreeze({ ...base, idempotent: true, replayed: true })
    }
    return deepFreeze({ ...cloneJson(draft), idempotent: false, persisted: true, appliedCount: result && typeof result.appliedCount === 'number' ? result.appliedCount : evaluation.counts.applied })
  }

  async function restore(input = {}) {
    assertKeys(input, ['memoryId', 'userId', 'requestId', 'reason'], 'restore')
    if (!store) throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence is unavailable')
    const memoryId = assertString(input.memoryId, 'restore.memoryId', { max: 256 })
    const userId = assertString(input.userId, 'restore.userId', { max: 256 })
    const requestId = input.requestId === undefined ? 'm4lr_' + randomUUID() : assertString(input.requestId, 'restore.requestId', { max: 256 })
    const reason = input.reason === undefined ? 'explicit user restore' : assertString(input.reason, 'restore.reason', { max: 500, min: 0 })
    const at = iso(nowMsFrom(clock))
    return storeMethod(store, 'restore')({ memoryId, userId, requestId, confirm: true, reason, at })
  }
  async function negateByUser(input = {}) {
    assertKeys(input, ['memoryId', 'userId', 'requestId', 'confirm', 'reason', 'expectedVersionNo'], 'negateByUser')
    if (!store) throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence is unavailable')
    const memoryId = assertString(input.memoryId, 'negateByUser.memoryId', { max: 256 })
    const userId = assertString(input.userId, 'negateByUser.userId', { max: 256 })
    const requestId = input.requestId === undefined ? 'm4ln_' + randomUUID() : assertString(input.requestId, 'negateByUser.requestId', { max: 256 })
    const reason = input.reason === undefined ? 'explicit user negation' : assertString(input.reason, 'negateByUser.reason', { max: 500, min: 0 })
    let expectedVersionNo
    if (input.expectedVersionNo !== undefined && input.expectedVersionNo !== null) {
      if (!Number.isInteger(input.expectedVersionNo) || input.expectedVersionNo < 1) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'negateByUser.expectedVersionNo must be a positive integer')
      expectedVersionNo = input.expectedVersionNo
    }
    const at = iso(nowMsFrom(clock))
    const call = { memoryId, userId, requestId, confirm: true, reason, at }
    if (expectedVersionNo !== undefined) call.expectedVersionNo = expectedVersionNo
    return storeMethod(store, 'userNegate')(call)
  }
  async function rollback(input = {}) {
    assertKeys(input, ['toMode', 'policyVersion', 'userId', 'requestId', 'reason', 'runId'], 'rollback')
    if (!store) throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence is unavailable')
    if (input.toMode !== 'shadow' && input.toMode !== 'off') throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'rollback.toMode must be shadow or off')
    if (input.policyVersion !== undefined && input.policyVersion !== policy.version) throw lifecycleError(LIFECYCLE_CODES.INVALID_POLICY, 'rollback.policyVersion must match the governor policy version')
    const userId = input.userId === undefined ? null : assertString(input.userId, 'rollback.userId', { max: 256 })
    const requestId = input.requestId === undefined ? 'm4lrb_' + randomUUID() : assertString(input.requestId, 'rollback.requestId', { max: 256 })
    const reason = input.reason === undefined ? 'forgetting mode rollback to ' + input.toMode : assertString(input.reason, 'rollback.reason', { max: 500, min: 0 })
    const runId = input.runId === undefined ? 'm4rb_' + randomUUID() : assertString(input.runId, 'rollback.runId', { max: 128 })
    const asOf = iso(nowMsFrom(clock))
    const actorKind = userId ? 'user' : 'governor'
    return storeMethod(store, 'rollback')({ runId, policyVersion: policy.version, toMode: input.toMode, actorKind, actorId: userId ? 'user:' + userId : actorId, userId, requestId, reason, asOf })
  }
  async function recordFeedbackInternal(input, actorKind, actorIdValue) {
    const at = iso(nowMsFrom(clock))
    const signal = { signalId: 'm4sig_' + randomUUID(), kind: input.kind, at, actorKind, actorId: actorIdValue }
    if (input.sourceRef !== undefined) signal.sourceRef = input.sourceRef
    const requestId = input.requestId === undefined ? 'm4lf_' + randomUUID() : input.requestId
    const payload = { memoryId: input.memoryId, signal, actorKind, actorId: actorIdValue, requestId, action: 'memory.feedback.recorded', targetKind: 'm4_memory', targetId: input.memoryId, detail: { signalId: signal.signalId, kind: signal.kind, at, sourceRef: signal.sourceRef || null } }
    const result = await storeMethod(store, 'recordFeedback')(payload)
    if (result && result.ok === false) throw lifecycleError(LIFECYCLE_CODES.UNAVAILABLE, 'lifecycle persistence rejected feedback')
    return { ok: true, signal: cloneJson(signal), auditId: result && result.auditId || null, actorKind, note: actorKind === 'model' ? 'model feedback is recorded only; it cannot change pins, derived visibility, or policy' : 'feedback recorded only; visibility/pin changes require the explicit lifecycle operations' }
  }
  async function recordModelFeedback(input = {}) {
    assertKeys(input, ['memoryId', 'kind', 'sourceRef', 'requestId'], 'recordModelFeedback')
    const memoryId = assertString(input.memoryId, 'recordModelFeedback.memoryId', { max: 256 })
    const allowed = ['helpful', 'unhelpful', 'incorrect', 'disputed']
    if (!allowed.includes(input.kind)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'model feedback kind must be one of ' + allowed.join(', ') + '; model cannot issue user correction or trusted usage signals')
    const sourceRef = input.sourceRef === undefined ? undefined : assertString(input.sourceRef, 'recordModelFeedback.sourceRef', { max: 512 })
    const requestId = input.requestId === undefined ? undefined : assertString(input.requestId, 'recordModelFeedback.requestId', { max: 256 })
    return recordFeedbackInternal({ memoryId, kind: input.kind, sourceRef, requestId }, 'model', options.modelActorId || 'model:engram_feedback')
  }
  async function recordUserFeedback(input = {}) {
    assertKeys(input, ['memoryId', 'userId', 'kind', 'sourceRef', 'requestId'], 'recordUserFeedback')
    const memoryId = assertString(input.memoryId, 'recordUserFeedback.memoryId', { max: 256 })
    const userId = assertString(input.userId, 'recordUserFeedback.userId', { max: 256 })
    if (!SIGNAL_KINDS.includes(input.kind)) throw lifecycleError(LIFECYCLE_CODES.INVALID_INPUT, 'user feedback kind must be one of ' + SIGNAL_KINDS.join(', '))
    const sourceRef = input.sourceRef === undefined ? undefined : assertString(input.sourceRef, 'recordUserFeedback.sourceRef', { max: 512 })
    const requestId = input.requestId === undefined ? undefined : assertString(input.requestId, 'recordUserFeedback.requestId', { max: 256 })
    return recordFeedbackInternal({ memoryId, kind: input.kind, sourceRef, requestId }, 'user', 'user:' + userId)
  }
  return Object.freeze({
    policy, policyHash, runOnce, restore, negateByUser, rollback,
    recordModelFeedback, recordUserFeedback, hardEraseCapability: HARD_ERASE_CAPABILITY
  })
}

export const createLifecycleGovernorDefault = createLifecycleGovernor
export default createLifecycleGovernor
