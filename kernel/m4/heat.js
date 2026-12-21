/** Pure, versioned heat scoring for ordinary governed memories.
 * Signals are explicit inputs only. This module never invents retrieval/adoption events.
 * Default constants are uncalibrated policy parameters, not product facts.
 */
import { createHash } from 'node:crypto'

export const HEAT_POLICY_VERSION = 'm4-heat-v1-uncalibrated'
export const HEAT_CODES = Object.freeze({
  INVALID_INPUT: 'HEAT_INVALID_INPUT',
  INVALID_SIGNAL: 'HEAT_INVALID_SIGNAL',
  INVALID_POLICY: 'HEAT_INVALID_POLICY',
})
export class HeatError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'HeatError'
    this.code = code
    this.details = Object.freeze({ ...details })
  }
}
export const SIGNAL_KINDS = Object.freeze(['use', 'adoption', 'helpful', 'unhelpful', 'incorrect', 'correction', 'disputed'])
const POSITIVE_KINDS = new Set(['use', 'adoption', 'helpful'])
const NEGATIVE_KINDS = new Set(['unhelpful', 'incorrect', 'correction', 'disputed'])
const USAGE_KINDS = new Set(['use', 'adoption'])
const SIGNAL_KEYS = new Set(['signalId', 'kind', 'at', 'weight', 'actorKind', 'actorId', 'sourceRef'])
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
function bad(code, message, details) { throw new HeatError(code, message, details) }
function deepFreeze(v) { if (v && typeof v === 'object' && !Object.isFrozen(v)) { for (const k of Object.keys(v)) deepFreeze(v[k]); Object.freeze(v) } return v }
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map((x) => canonicalJson(x)).join(',') + ']'
  return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}'
}
export const DEFAULT_HEAT_POLICY = deepFreeze({
  version: HEAT_POLICY_VERSION,
  calibrated: false,
  halfLifeMs: 14 * 24 * 60 * 60 * 1000,
  saturation: 2.5,
  thresholds: { hotMin: 0.6, warmMin: 0.25 },
  weights: { use: 1, adoption: 2, helpful: 1.5, unhelpful: 1, incorrect: 1.5, correction: 2, disputed: 1 },
  modelWeightFactor: 0.25,
  maxWeight: 5,
  maxSignals: 5000,
})

export function normalizeHeatPolicy(overrides = {}) {
  if (!isPlain(overrides)) bad(HEAT_CODES.INVALID_POLICY, 'heat policy must be a plain object')
  const base = DEFAULT_HEAT_POLICY
  const allowedTop = new Set(['version', 'calibrated', 'halfLifeMs', 'saturation', 'thresholds', 'weights', 'modelWeightFactor', 'maxWeight', 'maxSignals'])
  for (const k of Object.keys(overrides)) {
    if (!allowedTop.has(k)) bad(HEAT_CODES.INVALID_POLICY, 'unknown heat policy field: ' + k)
  }
  const pick = (k) => has(overrides, k) ? overrides[k] : base[k]
  const version = pick('version')
  if (typeof version !== 'string' || version.trim() === '' || version.length > 160) bad(HEAT_CODES.INVALID_POLICY, 'heat policy version must be a non-empty string')
  const calibrated = pick('calibrated')
  if (typeof calibrated !== 'boolean') bad(HEAT_CODES.INVALID_POLICY, 'calibrated must be boolean')
  const halfLifeMs = pick('halfLifeMs')
  if (typeof halfLifeMs !== 'number' || !Number.isFinite(halfLifeMs) || halfLifeMs <= 0) bad(HEAT_CODES.INVALID_POLICY, 'halfLifeMs must be a positive finite number')
  const saturation = pick('saturation')
  if (typeof saturation !== 'number' || !Number.isFinite(saturation) || saturation <= 0) bad(HEAT_CODES.INVALID_POLICY, 'saturation must be positive')
  const thresholdsRaw = pick('thresholds')
  if (!isPlain(thresholdsRaw)) bad(HEAT_CODES.INVALID_POLICY, 'thresholds must be a plain object')
  for (const k of Object.keys(thresholdsRaw)) if (k !== 'hotMin' && k !== 'warmMin') bad(HEAT_CODES.INVALID_POLICY, 'unknown heat threshold: ' + k)
  const hotMin = has(thresholdsRaw, 'hotMin') ? thresholdsRaw.hotMin : base.thresholds.hotMin
  const warmMin = has(thresholdsRaw, 'warmMin') ? thresholdsRaw.warmMin : base.thresholds.warmMin
  for (const [name, val] of [['hotMin', hotMin], ['warmMin', warmMin]]) if (typeof val !== 'number' || !Number.isFinite(val) || val < 0 || val > 1) bad(HEAT_CODES.INVALID_POLICY, name + ' must be within 0..1')
  if (!(warmMin < hotMin)) bad(HEAT_CODES.INVALID_POLICY, 'warmMin must be strictly below hotMin')
  const weightsRaw = pick('weights')
  if (!isPlain(weightsRaw)) bad(HEAT_CODES.INVALID_POLICY, 'weights must be a plain object')
  const weights = {}
  for (const k of Object.keys(weightsRaw)) if (!SIGNAL_KINDS.includes(k)) bad(HEAT_CODES.INVALID_POLICY, 'unknown weight kind: ' + k)
  for (const kind of SIGNAL_KINDS) {
    const w = has(weightsRaw, kind) ? weightsRaw[kind] : base.weights[kind]
    if (typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 100) bad(HEAT_CODES.INVALID_POLICY, 'weight for ' + kind + ' must be finite 0..100')
    weights[kind] = w
  }
  const modelWeightFactor = pick('modelWeightFactor')
  if (typeof modelWeightFactor !== 'number' || !Number.isFinite(modelWeightFactor) || modelWeightFactor < 0 || modelWeightFactor > 1) bad(HEAT_CODES.INVALID_POLICY, 'modelWeightFactor must be within 0..1')
  const maxWeight = pick('maxWeight')
  if (typeof maxWeight !== 'number' || !Number.isFinite(maxWeight) || maxWeight <= 0) bad(HEAT_CODES.INVALID_POLICY, 'maxWeight must be positive')
  const maxSignals = pick('maxSignals')
  if (!Number.isInteger(maxSignals) || maxSignals < 1 || maxSignals > 100000) bad(HEAT_CODES.INVALID_POLICY, 'maxSignals must be an integer within 1..100000')
  return deepFreeze({ version, calibrated, halfLifeMs, saturation, thresholds: { hotMin, warmMin }, weights, modelWeightFactor, maxWeight, maxSignals })
}
function hashPolicy(policy) { return createHash('sha256').update(canonicalJson(policy), 'utf8').digest('hex') }
export function heatPolicyHash(policy = DEFAULT_HEAT_POLICY) { return hashPolicy(normalizeHeatPolicy(policy)) }
function parseMs(at, code, what) {
  let ms
  if (typeof at === 'number' && Number.isFinite(at)) ms = at
  else if (at instanceof Date && Number.isFinite(at.getTime())) ms = at.getTime()
  else if (typeof at === 'string' && at.trim() !== '') ms = Date.parse(at)
  else ms = NaN
  if (!Number.isFinite(ms)) bad(code, what + ' must be a valid timestamp (Date, epoch ms, or ISO string)')
  return ms
}
function cleanString(value, name, max = 256) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') bad(HEAT_CODES.INVALID_SIGNAL, name + ' must be a string')
  const s = value.trim()
  if (s === '' || s.length > max) bad(HEAT_CODES.INVALID_SIGNAL, name + ' must be non-empty and at most ' + max + ' characters')
  return s
}
export function normalizeSignal(signal, policy = DEFAULT_HEAT_POLICY) {
  const pol = normalizeHeatPolicy(policy)
  if (!isPlain(signal)) bad(HEAT_CODES.INVALID_SIGNAL, 'each heat signal must be a plain object')
  for (const k of Object.keys(signal)) {
    if (FORBIDDEN_KEYS.has(k) || !SIGNAL_KEYS.has(k)) bad(HEAT_CODES.INVALID_SIGNAL, 'unknown heat signal field: ' + k)
  }
  const signalId = cleanString(signal.signalId, 'signalId', 200)
  if (!signalId) bad(HEAT_CODES.INVALID_SIGNAL, 'signalId is required')
  if (typeof signal.kind !== 'string' || !SIGNAL_KINDS.includes(signal.kind)) bad(HEAT_CODES.INVALID_SIGNAL, 'unsupported signal kind: ' + String(signal.kind))
  const atMs = parseMs(signal.at, HEAT_CODES.INVALID_SIGNAL, 'signal.at')
  let weight = null
  if (signal.weight !== undefined && signal.weight !== null) {
    if (typeof signal.weight !== 'number' || !Number.isFinite(signal.weight) || signal.weight < 0 || signal.weight > pol.maxWeight) bad(HEAT_CODES.INVALID_SIGNAL, 'signal.weight must be within 0..' + pol.maxWeight)
    weight = signal.weight
  }
  const actorKind = signal.actorKind === undefined || signal.actorKind === null ? 'system' : cleanString(signal.actorKind, 'actorKind', 64)
  const actorId = cleanString(signal.actorId, 'actorId', 256)
  const sourceRef = cleanString(signal.sourceRef, 'sourceRef', 512)
  return Object.freeze({ signalId, kind: signal.kind, at: new Date(atMs).toISOString(), atMs, weight, actorKind, actorId, sourceRef })
}
export function normalizeSignals(signals, policy = DEFAULT_HEAT_POLICY) {
  const pol = normalizeHeatPolicy(policy)
  if (!Array.isArray(signals)) bad(HEAT_CODES.INVALID_SIGNAL, 'heat signals must be an array')
  if (signals.length > pol.maxSignals) bad(HEAT_CODES.INVALID_SIGNAL, 'too many heat signals: ' + signals.length + ' > ' + pol.maxSignals)
  const byId = new Map()
  for (const raw of signals) {
    const s = normalizeSignal(raw, pol)
    const prior = byId.get(s.signalId)
    if (prior) {
      const same = prior.kind === s.kind && prior.atMs === s.atMs && prior.weight === s.weight && prior.actorKind === s.actorKind && prior.actorId === s.actorId && prior.sourceRef === s.sourceRef
      if (!same) bad(HEAT_CODES.INVALID_SIGNAL, 'conflicting duplicate signalId: ' + s.signalId)
      continue
    }
    byId.set(s.signalId, s)
  }
  return Object.freeze(Array.from(byId.values()).sort((a, b) => a.atMs - b.atMs || (a.signalId < b.signalId ? -1 : a.signalId > b.signalId ? 1 : 0)))
}
const round9 = (x) => Math.round(x * 1e9) / 1e9
/** Compute heat from explicit signals. Missing usage events are NOT inferred here. */
export function computeHeat(signals, options = {}) {
  if (!isPlain(options)) bad(HEAT_CODES.INVALID_INPUT, 'computeHeat options must be a plain object')
  for (const k of Object.keys(options)) if (k !== 'policy' && k !== 'now') bad(HEAT_CODES.INVALID_INPUT, 'unknown computeHeat option: ' + k)
  const policy = normalizeHeatPolicy(options.policy === undefined ? DEFAULT_HEAT_POLICY : options.policy)
  const nowMs = parseMs(options.now === undefined ? Date.now() : options.now, HEAT_CODES.INVALID_INPUT, 'now')
  const list = normalizeSignals(signals === undefined ? [] : signals, policy)
  let positive = 0, negative = 0, useCount = 0, lastUsedAt = null, lastUsedMs = -Infinity
  for (const s of list) {
    const age = Math.max(0, nowMs - s.atMs)
    const decay = Math.pow(0.5, age / policy.halfLifeMs)
    const base = s.weight === null ? policy.weights[s.kind] : s.weight
    const factor = s.actorKind === 'model' ? policy.modelWeightFactor : 1
    const effective = base * factor * decay
    if (POSITIVE_KINDS.has(s.kind)) positive += effective
    else if (NEGATIVE_KINDS.has(s.kind)) negative += effective
    if (USAGE_KINDS.has(s.kind)) {
      useCount += 1
      if (s.atMs >= lastUsedMs) { lastUsedMs = s.atMs; lastUsedAt = s.at }
    }
  }
  const net = Math.max(0, positive - negative)
  const rawScore = net <= 0 ? 0 : net / (net + policy.saturation)
  const heatScore = Math.min(1, Math.max(0, round9(rawScore)))
  const thermalBand = heatScore >= policy.thresholds.hotMin ? 'hot' : heatScore >= policy.thresholds.warmMin ? 'warm' : 'cold'
  const total = positive + negative
  const usefulness = total > 0 ? round9(Math.max(-1, Math.min(1, (positive - negative) / total))) : 0
  return deepFreeze({
    policyVersion: policy.version,
    policyHash: hashPolicy(policy),
    calibrated: policy.calibrated,
    computedAt: new Date(nowMs).toISOString(),
    heatScore,
    thermalBand,
    usefulness,
    useCount,
    lastUsedAt,
    signalCount: list.length,
    positiveWeight: round9(positive),
    negativeWeight: round9(negative),
  })
}
/** Convert immutable feedback audit rows into explicit heat/negation signals. Malformed rows are skipped, not guessed. */
export function extractFeedbackSignals(auditRows) {
  if (!Array.isArray(auditRows)) return []
  const out = []
  for (const row of auditRows) {
    if (!isPlain(row) || row.action !== 'memory.feedback.recorded' || row.targetKind !== 'm4_memory') continue
    const detail = isPlain(row.detail) ? row.detail : null
    if (!detail || typeof row.targetId !== 'string' || row.targetId === '') continue
    const kind = detail.kind
    if (!SIGNAL_KINDS.includes(kind)) continue
    const signal = { signalId: String(detail.signalId || row.auditId || ''), kind, at: detail.at || row.ts, actorKind: row.actorKind || 'system' }
    if (row.actorId) signal.actorId = row.actorId
    if (typeof detail.sourceRef === 'string' && detail.sourceRef !== '') signal.sourceRef = detail.sourceRef
    if (typeof detail.weight === 'number') signal.weight = detail.weight
    try { normalizeSignal(signal) } catch { continue }
    out.push(Object.freeze({ ...signal, memoryId: row.targetId }))
  }
  return out
}
export function groupFeedbackSignals(auditRows) {
  const byMemory = {}
  for (const s of extractFeedbackSignals(auditRows)) {
    const memoryId = s.memoryId
    const signal = { signalId: s.signalId, kind: s.kind, at: s.at, actorKind: s.actorKind }
    if (s.actorId) signal.actorId = s.actorId
    if (s.sourceRef) signal.sourceRef = s.sourceRef
    if (typeof s.weight === 'number') signal.weight = s.weight
    if (!has(byMemory, memoryId)) byMemory[memoryId] = []
    byMemory[memoryId].push(signal)
  }
  return byMemory
}
export default { HEAT_POLICY_VERSION, HEAT_CODES, HeatError, SIGNAL_KINDS, DEFAULT_HEAT_POLICY, normalizeHeatPolicy, normalizeSignal, normalizeSignals, computeHeat, heatPolicyHash, extractFeedbackSignals, groupFeedbackSignals }
