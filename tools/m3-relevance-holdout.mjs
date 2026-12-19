// Offline held-out M3 relevance-calibration experiment. Owned by m4-arch.
// Labels live only in tools/m3-relevance-holdout.labels.json and are used for
// scoring after retrieval; they never enter SQLite, embeddings, prompts or context.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { openWriterConnection, migrateDatabase, writeStoreStateAtomic, primaryDbPath, PRIMARY_DB_FILENAME } from '../kernel/persistence/index.js'
import { openEngramRuntime } from '../kernel/persistence/engram-runtime.js'
import { openM2ReadIndex } from '../kernel/persistence/m2-read-index.js'
import { createLocalEmbeddingProvider } from '../kernel/continuity/embedding-local-provider.js'
import { createEmbeddingIndexCoordinator } from '../kernel/continuity/embedding-index-coordinator.js'
import { createStorageRetrievalReader } from '../kernel/continuity/storage-retrieval-reader.js'
import { createM3AssociationProvider } from '../kernel/continuity/association-provider.js'
import { calibrateRelevance, resolveRelevancePolicy, validateDenseCalibration, DEFAULT_RELEVANCE_POLICY } from '../kernel/continuity/relevance-calibration.js'
import { QUALITY_BASELINE_VERSION, M3_QUALITY_CONFIG, NEUTRAL_WORK_VIEW, scoreSelection, aggregateMode, summarizeLatency, sha256Hex } from './m3-embedding-quality-baseline.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
export const HOLDOUT_VERSION = 'm3-relevance-holdout-v1'
export const HOLDOUT_CORPUS_PATH = path.join(HERE, 'm3-relevance-holdout.corpus.json')
export const HOLDOUT_LABELS_PATH = path.join(HERE, 'm3-relevance-holdout.labels.json')
export const HOLDOUT_FREEZE_PATH = path.join(HERE, 'm3-relevance-holdout.freeze.json')
export const EXPERIMENTAL_PROFILE_PATH = path.join(HERE, 'm3-relevance-holdout.experimental-profile.json')
export const OLD_BASELINE_PATH = path.join(ROOT, 'docs', '过程', 'M3-embedding质量基线-2026-12-19.json')
export const OLD_BASELINE_SHA256 = 'b364af9c9ca0c718a974de92e73aefe248762a844ea4393a2aa4af89db930ab2'
export const HOLDOUT_CATEGORIES = Object.freeze(['semantic_rewrite', 'lexical_trap', 'no_relevant', 'generic'])
export const MAX_TEMP_BYTES = 2 * 1024 * 1024 * 1024
const SESSION = 'sess-m3-relevance-holdout'
const THREAD = 'th_m3_relevance_holdout'

export function holdoutError(code, message, details = {}) {
  const error = new Error(message)
  error.name = 'HoldoutExperimentError'
  error.code = code
  error.details = details
  return error
}
function isPlain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
function sha256Bytes(bytes) { return createHash('sha256').update(bytes).digest('hex') }
function round(value, digits = 6) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}
function sortedKeys(value) { return Object.keys(value).sort() }
function assertExactKeys(value, expected, label) {
  if (!isPlain(value)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', label + ' must be an object')
  const actual = sortedKeys(value)
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected.slice().sort()[index])) {
    throw holdoutError('HOLDOUT_SCHEMA_INVALID', label + ' has unexpected/missing keys', { actual, expected: expected.slice().sort() })
  }
}

export function wilson95(successes, total, z = 1.96) {
  if (!Number.isInteger(successes) || !Number.isInteger(total) || total < 0 || successes < 0 || successes > total) {
    throw holdoutError('HOLDOUT_INVALID_INPUT', 'wilson95 needs integer 0 <= successes <= total')
  }
  if (total === 0) return { successes, total, rate: null, lower: null, upper: null }
  const p = successes / total
  const z2 = z * z
  const denominator = 1 + z2 / total
  const center = (p + z2 / (2 * total)) / denominator
  const margin = (z * Math.sqrt((p * (1 - p)) / total + z2 / (4 * total * total))) / denominator
  return { successes, total, rate: round(p), lower: round(Math.max(0, center - margin)), upper: round(Math.min(1, center + margin)) }
}

export function validateHoldoutData(corpus, labels, freeze) {
  if (!isPlain(corpus)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'corpus must be an object')
  for (const key of Object.keys(corpus)) if (!['schemaVersion', 'description', 'workspaceKey', 'items', 'queries'].includes(key)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'corpus has unexpected key ' + key)
  if (corpus.schemaVersion !== 1) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'unsupported corpus schemaVersion')
  if (typeof corpus.workspaceKey !== 'string' || !/^[a-z0-9:_-]+$/.test(corpus.workspaceKey)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'workspaceKey must be a non-empty lower-case synthetic key')
  if (!Array.isArray(corpus.items) || !Array.isArray(corpus.queries)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'items and queries must be arrays')
  const items = new Map()
  for (const item of corpus.items) {
    assertExactKeys(item, ['id', 'itemKind', 'title', 'summary'], 'corpus item')
    if (typeof item.id !== 'string' || !/^[a-z0-9_-]+$/.test(item.id) || items.has(item.id)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'item id missing/duplicate/invalid: ' + String(item.id))
    if (!['report', 'document', 'decision', 'commit'].includes(item.itemKind)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', item.id + ' unsupported itemKind')
    for (const key of ['title', 'summary']) if (typeof item[key] !== 'string' || item[key].trim() === '') throw holdoutError('HOLDOUT_SCHEMA_INVALID', item.id + ' missing ' + key)
    if (item.title.includes(item.id) || item.summary.includes(item.id)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', item.id + ' leaks its id into searchable text')
    items.set(item.id, item)
  }
  const queryIds = new Set()
  for (const query of corpus.queries) {
    assertExactKeys(query, ['id', 'category', 'text'], 'corpus query')
    if (typeof query.id !== 'string' || query.id === '' || queryIds.has(query.id)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'query id missing/duplicate')
    if (!HOLDOUT_CATEGORIES.includes(query.category)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', query.id + ' invalid category')
    if (typeof query.text !== 'string' || query.text.trim() === '') throw holdoutError('HOLDOUT_SCHEMA_INVALID', query.id + ' missing text')
    for (const item of items.values()) if (query.text.includes(item.id)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', query.id + ' includes an item id in user text')
    queryIds.add(query.id)
  }
  if (!isPlain(labels)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'labels must be an object')
  for (const key of Object.keys(labels)) if (!['schemaVersion', 'description', 'labels'].includes(key)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'labels has unexpected key ' + key)
  if (labels.schemaVersion !== 1) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'unsupported labels schemaVersion')
  if (!isPlain(labels.labels)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'labels.labels must be an object')
  const labelIds = Object.keys(labels.labels)
  if (labelIds.length !== queryIds.size || labelIds.some((id) => !queryIds.has(id))) throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'labels must contain exactly the corpus query ids')
  for (const [queryId, label] of Object.entries(labels.labels)) {
    assertExactKeys(label, ['relevant'], 'label ' + queryId)
    if (!Array.isArray(label.relevant) || new Set(label.relevant).size !== label.relevant.length) throw holdoutError('HOLDOUT_SCHEMA_INVALID', queryId + ' relevant must be a unique array')
    for (const id of label.relevant) if (!items.has(id)) throw holdoutError('HOLDOUT_SCHEMA_INVALID', queryId + ' labels unknown item ' + id)
    const query = corpus.queries.find((entry) => entry.id === queryId)
    if (query.category === 'semantic_rewrite' && label.relevant.length === 0) throw holdoutError('HOLDOUT_SCHEMA_INVALID', queryId + ' semantic rewrite has no relevant label')
    if ((query.category === 'lexical_trap' || query.category === 'semantic_rewrite') && label.relevant.length !== 1) throw holdoutError('HOLDOUT_SCHEMA_INVALID', queryId + ' positive query must have one target label in this holdout')
    if ((query.category === 'generic' || query.category === 'no_relevant') && label.relevant.length !== 0) throw holdoutError('HOLDOUT_SCHEMA_INVALID', queryId + ' negative query has a relevant label')
  }
  if (!isPlain(freeze)) throw holdoutError('HOLDOUT_FREEZE_INVALID', 'freeze manifest must be an object')
  if (freeze.schemaVersion !== 1 || typeof freeze.frozenAt !== 'string' || !Number.isFinite(Date.parse(freeze.frozenAt))) throw holdoutError('HOLDOUT_FREEZE_INVALID', 'invalid freeze schemaVersion/frozenAt')
  if (freeze.itemCount !== corpus.items.length || freeze.queryCount !== corpus.queries.length) throw holdoutError('HOLDOUT_FREEZE_INVALID', 'frozen counts differ from corpus')
  const actualCounts = {}
  for (const category of HOLDOUT_CATEGORIES) actualCounts[category] = corpus.queries.filter((query) => query.category === category).length
  const frozenCounts = freeze.labelCounts || {}
  if (HOLDOUT_CATEGORIES.some((category) => actualCounts[category] !== frozenCounts[category])) throw holdoutError('HOLDOUT_FREEZE_INVALID', 'frozen category counts differ from corpus')
  const relevantPairs = Object.values(labels.labels).reduce((sum, label) => sum + label.relevant.length, 0)
  if (freeze.relevantPairCount !== relevantPairs) throw holdoutError('HOLDOUT_FREEZE_INVALID', 'frozen relevant pair count differs from labels')
  return true
}

export function loadFrozenHoldout(options = {}) {
  const corpusPath = options.corpusPath || HOLDOUT_CORPUS_PATH
  const labelsPath = options.labelsPath || HOLDOUT_LABELS_PATH
  const freezePath = options.freezePath || HOLDOUT_FREEZE_PATH
  let freezeBytes, corpusBytes, labelsBytes
  try { freezeBytes = fs.readFileSync(freezePath) } catch (error) { throw holdoutError('HOLDOUT_FREEZE_INVALID', 'cannot read freeze manifest: ' + error.message) }
  let freeze
  try { freeze = JSON.parse(freezeBytes.toString('utf8')) } catch (error) { throw holdoutError('HOLDOUT_FREEZE_INVALID', 'freeze manifest is not JSON: ' + error.message) }
  if (!isPlain(freeze) || !/^[0-9a-f]{64}$/.test(freeze.corpusSha256 || '') || !/^[0-9a-f]{64}$/.test(freeze.labelsSha256 || '')) throw holdoutError('HOLDOUT_FREEZE_INVALID', 'freeze manifest lacks lowercase hex SHA-256 digests')
  try { corpusBytes = fs.readFileSync(corpusPath); labelsBytes = fs.readFileSync(labelsPath) } catch (error) { throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'cannot read frozen corpus/labels: ' + error.message) }
  const corpusDigest = sha256Bytes(corpusBytes)
  const labelsDigest = sha256Bytes(labelsBytes)
  if (corpusDigest !== freeze.corpusSha256) throw holdoutError('HOLDOUT_DIGEST_MISMATCH', 'corpus bytes do not match pre-registered freeze digest; refusing to score', { file: 'corpus', expected: freeze.corpusSha256, actual: corpusDigest })
  if (labelsDigest !== freeze.labelsSha256) throw holdoutError('HOLDOUT_DIGEST_MISMATCH', 'labels bytes do not match pre-registered freeze digest; refusing to score', { file: 'labels', expected: freeze.labelsSha256, actual: labelsDigest })
  let corpus, labels
  try { corpus = JSON.parse(corpusBytes.toString('utf8')) } catch (error) { throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'corpus is not JSON: ' + error.message) }
  try { labels = JSON.parse(labelsBytes.toString('utf8')) } catch (error) { throw holdoutError('HOLDOUT_SCHEMA_INVALID', 'labels is not JSON: ' + error.message) }
  validateHoldoutData(corpus, labels, freeze)
  return { corpus, labels, freeze, digests: { corpusSha256: corpusDigest, labelsSha256: labelsDigest, freezeFileSha256: sha256Bytes(freezeBytes) } }
}

function softplus(z) { return z > 0 ? z + Math.log1p(Math.exp(-z)) : Math.log1p(Math.exp(z)) }
function sigmoid(z) { return z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)) }
function summaryOfNumbers(values) {
  if (values.length === 0) return { count: 0, min: null, median: null, max: null, mean: null }
  const sorted = values.slice().sort((a, b) => a - b)
  return { count: sorted.length, min: round(sorted[0]), median: round(sorted[Math.floor(sorted.length / 2)]), max: round(sorted[sorted.length - 1]), mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length) }
}

// Experimental calibration mapping trained ONLY on the earlier baseline result.
// The earlier result contains authored relevance labels for the ORIGINAL corpus.
// The disjoint hold-out labels file is never read by this function.
export function fitBalancedDenseProfileFromBaseline(baseline, options = {}) {
  if (!isPlain(baseline) || !Array.isArray(baseline.queries)) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'earlier baseline result with queries is required')
  if (baseline.kind !== undefined && baseline.kind !== QUALITY_BASELINE_VERSION) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'unexpected earlier baseline kind')
  const rows = []
  let queriesWithGate = 0
  const modelKeys = new Set()
  for (const query of baseline.queries) {
    if (!isPlain(query) || typeof query.id !== 'string' || !Array.isArray(query.relevant)) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'baseline query must include id/relevant for calibration fitting')
    const trace = query.modes?.hybrid?.trace
    const gate = Array.isArray(trace?.gate) ? trace.gate : []
    if (gate.length === 0) continue
    if (trace.channels?.dense?.status !== 'ok' || typeof trace.channels?.dense?.modelKey !== 'string' || trace.channels.dense.modelKey === '') throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'baseline gated query lacks dense modelKey/status')
    modelKeys.add(trace.channels.dense.modelKey)
    queriesWithGate += 1
    const relevant = new Set(query.relevant.map(String))
    for (const entry of gate) {
      const x = entry?.signals?.denseCosine
      if (!Number.isFinite(x) || x < -1 || x > 1) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'baseline gate lacks valid denseCosine')
      rows.push({ x, y: relevant.has(entry.itemId) ? 1 : 0, queryId: query.id, itemId: entry.itemId })
    }
  }
  if (modelKeys.size !== 1) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'baseline fit requires exactly one dense modelKey', { modelKeys: Array.from(modelKeys) })
  const modelKey = Array.from(modelKeys)[0]
  const N = rows.length
  const positiveCount = rows.reduce((sum, row) => sum + row.y, 0)
  const negativeCount = N - positiveCount
  if (N === 0 || positiveCount === 0 || negativeCount === 0) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'not enough positive/negative rows to fit')
  const weightPositive = N / (2 * positiveCount)
  const weightNegative = N / (2 * negativeCount)
  const weighted = rows.map((row) => ({ ...row, weight: row.y === 1 ? weightPositive : weightNegative }))
  const lossAt = (a, b) => weighted.reduce((sum, row) => sum + row.weight * (softplus(a + b * row.x) - row.y * (a + b * row.x)), 0)
  let a = -6.5
  let b = 10
  let currentLoss = lossAt(a, b)
  let iterations = 0
  let converged = false
  for (let iter = 0; iter < 100; iter += 1) {
    iterations = iter + 1
    let g0 = 0, g1 = 0, h00 = 0, h01 = 0, h11 = 0
    for (const row of weighted) {
      const z = a + b * row.x
      const p = sigmoid(z)
      const v = row.weight * p * (1 - p)
      g0 += row.weight * (p - row.y)
      g1 += row.weight * (p - row.y) * row.x
      h00 += v
      h01 += v * row.x
      h11 += v * row.x * row.x
    }
    const det = h00 * h11 - h01 * h01
    if (!(det > 0)) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'non-positive Hessian while fitting')
    const da = -(h11 * g0 - h01 * g1) / det
    const db = -(-h01 * g0 + h00 * g1) / det
    if (Math.max(Math.abs(g0), Math.abs(g1)) < 1e-10) { converged = true; break }
    let step = 1
    let accepted = false
    while (step >= 2 ** -40) {
      const nextA = a + step * da
      const nextB = b + step * db
      const nextLoss = lossAt(nextA, nextB)
      if (nextB > 0 && Number.isFinite(nextLoss) && nextLoss <= currentLoss + 1e-15) { a = nextA; b = nextB; currentLoss = nextLoss; accepted = true; break }
      step /= 2
    }
    if (!accepted) break
    if (Math.max(Math.abs(step * da), Math.abs(step * db)) < 1e-12) { converged = true; break }
  }
  if (!converged) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'Newton fit did not converge', { a, b, iterations })
  if (!(b > 0) || !Number.isFinite(a) || !Number.isFinite(b)) throw holdoutError('HOLDOUT_PROFILE_FIT_INVALID', 'invalid logistic parameters')
  const center = -a / b
  const scale = 1 / b
  const denseCalibration = validateDenseCalibration({ modelKey, center, scale })
  const probs = weighted.map((row) => sigmoid((row.x - center) / scale))
  const positiveProbs = weighted.filter((row) => row.y === 1).map((row) => sigmoid((row.x - center) / scale))
  const negativeProbs = weighted.filter((row) => row.y === 0).map((row) => sigmoid((row.x - center) / scale))
  const policy = resolveRelevancePolicy()
  const countBands = (probs) => ({
    belowReject: probs.filter((p) => p < policy.rejectProbability).length,
    uncertainBand: probs.filter((p) => p >= policy.rejectProbability && p < policy.acceptProbability).length,
    acceptToStrong: probs.filter((p) => p >= policy.acceptProbability && p < policy.strongProbability).length,
    atOrAboveStrong: probs.filter((p) => p >= policy.strongProbability).length,
  })
  const sourceSha256 = options.sourceSha256 || OLD_BASELINE_SHA256
  return {
    schemaVersion: 1,
    profileVersion: 'm3-holdout-balanced-dense-profile-v1',
    fittedAt: options.fittedAt || new Date().toISOString(),
    status: 'experimental-only-not-wired',
    denseCalibration,
    training: {
      source: options.source || 'docs/过程/M3-embedding质量基线-2026-12-19.json',
      sourceSha256,
      usesLabels: true,
      labelsOrigin: 'Relevance labels embedded in the earlier baseline result for the ORIGINAL m3-embedding-quality-corpus. The disjoint hold-out labels were NOT used to fit this profile.',
      rowSelection: 'every entry in modes.hybrid.trace.gate for earlier-baseline queries with a non-empty gate (top rerank pool only; not all corpus items)',
      method: 'Class-balanced univariate logistic calibration of binary relevance on raw dense cosine only: P = sigmoid((cosine - center) / scale). Equal total weight per class (balanced prior); weighted MLE, Newton with backtracking line search.',
      queriesWithGate,
      rowCount: N,
      positiveCount,
      negativeCount,
      weightPositive: round(weightPositive, 12),
      weightNegative: round(weightNegative, 12),
      iterations,
      converged,
      parameters: { intercept: a, slope: b },
      modelKey,
    },
    inSampleOldBaseline: {
      note: 'In-sample descriptive fit statistics on the SAME earlier baseline rows. Not a held-out estimate.',
      positiveProbability: summaryOfNumbers(positiveProbs),
      negativeProbability: summaryOfNumbers(negativeProbs),
      bandsPositive: countBands(positiveProbs),
      bandsNegative: countBands(negativeProbs),
    },
    thresholds: { ...policy, note: 'Thresholds remain the pre-registered conservative priors in relevance-calibration.js; they were not tuned on either labels for this experiment.' },
    disclaimer: 'Small authored synthetic training set: only ' + positiveCount + ' positive candidate rows among ' + N + ', positives and negatives overlap strongly in cosine, and only top-pool candidates were observed. Expect overfitting/distribution shift. This profile is an experimental fallback without a reranker, not a validated fix.',
  }
}

export function loadExperimentalProfile(options = {}) {
  let baselineBytes
  try { baselineBytes = fs.readFileSync(OLD_BASELINE_PATH) } catch (error) { throw holdoutError('HOLDOUT_PROFILE_INVALID', 'cannot read earlier baseline for profile verification: ' + error.message) }
  const baselineDigest = sha256Bytes(baselineBytes)
  if (baselineDigest !== OLD_BASELINE_SHA256) throw holdoutError('HOLDOUT_PROFILE_INVALID', 'earlier baseline digest differs from the profile training source; refusing to use profile', { expected: OLD_BASELINE_SHA256, actual: baselineDigest })
  let baseline
  try { baseline = JSON.parse(baselineBytes.toString('utf8')) } catch (error) { throw holdoutError('HOLDOUT_PROFILE_INVALID', 'earlier baseline JSON invalid: ' + error.message) }
  const refit = fitBalancedDenseProfileFromBaseline(baseline, { sourceSha256: baselineDigest, fittedAt: 'refit-check' })
  const profilePath = options.profilePath || EXPERIMENTAL_PROFILE_PATH
  let profile
  try { profile = JSON.parse(fs.readFileSync(profilePath, 'utf8')) } catch (error) { throw holdoutError('HOLDOUT_PROFILE_INVALID', 'cannot read experimental profile: ' + error.message) }
  if (!isPlain(profile) || profile.schemaVersion !== 1 || profile.profileVersion !== 'm3-holdout-balanced-dense-profile-v1') throw holdoutError('HOLDOUT_PROFILE_INVALID', 'unexpected experimental profile version')
  if (profile.training?.sourceSha256 !== baselineDigest || profile.training?.rowCount !== refit.training.rowCount || profile.training?.positiveCount !== refit.training.positiveCount || profile.training?.negativeCount !== refit.training.negativeCount) throw holdoutError('HOLDOUT_PROFILE_INVALID', 'profile training metadata differs from earlier-baseline refit')
  const calibration = validateDenseCalibration(profile.denseCalibration)
  if (calibration.modelKey !== refit.denseCalibration.modelKey || Math.abs(calibration.center - refit.denseCalibration.center) > 1e-10 || Math.abs(calibration.scale - refit.denseCalibration.scale) > 1e-10) throw holdoutError('HOLDOUT_PROFILE_INVALID', 'saved profile parameters do not reproduce from earlier baseline only')
  return { profile, baselineSha256: baselineDigest, refitMatches: true, refitSummary: refit.training }
}

// Offline scoring adapter from the production M3 trace. Only the already-retrieved
// rerank pool (trace.gate) is evaluated here; this harness does not invent candidates.
export function calibrationInputFromTrace(trace) {
  if (!isPlain(trace)) throw holdoutError('HOLDOUT_TRACE_INVALID', 'production trace missing')
  const gate = Array.isArray(trace.gate) ? trace.gate : []
  const fusedById = new Map()
  for (const entry of Array.isArray(trace.selected) ? trace.selected : []) {
    if (entry && typeof entry.itemId === 'string' && Number.isFinite(entry.scores?.fused)) fusedById.set(entry.itemId, entry.scores.fused)
  }
  const candidates = gate.map((entry) => {
    if (!isPlain(entry) || typeof entry.itemId !== 'string' || entry.itemId === '' || !isPlain(entry.signals)) throw holdoutError('HOLDOUT_TRACE_INVALID', 'malformed trace.gate candidate')
    const signals = entry.signals
    return {
      id: entry.itemId,
      structural: signals.structural === true,
      correctionVetoed: false,
      signals: {
        denseCosine: signals.denseCosine ?? null,
        rerankProb: signals.rerankProb ?? null,
        lexicalCoverage: signals.lexicalCoverage ?? null,
        lexicalMatchedTerms: Array.isArray(signals.lexicalMatchedTerms) ? signals.lexicalMatchedTerms.slice() : [],
        fused: fusedById.has(entry.itemId) ? fusedById.get(entry.itemId) : 0,
      },
    }
  })
  const ids = candidates.map((candidate) => candidate.id)
  if (new Set(ids).size !== ids.length) throw holdoutError('HOLDOUT_TRACE_INVALID', 'duplicate candidate ids in trace.gate')
  return {
    candidates,
    denseModelKey: typeof trace.channels?.dense?.modelKey === 'string' && trace.channels.dense.modelKey !== '' ? trace.channels.dense.modelKey : null,
    rerankStatus: typeof trace.channels?.rerank?.status === 'string' ? trace.channels.rerank.status : 'unavailable',
    gateIds: ids,
  }
}

function selectedIdsOfResponse(response) {
  const ids = []
  for (const material of Array.isArray(response?.association) ? response.association : []) {
    for (const ref of Array.isArray(material.itemRefs) ? material.itemRefs : []) {
      const id = typeof ref?.itemId === 'string' ? ref.itemId : null
      if (id && !ids.includes(id)) ids.push(id)
    }
  }
  return ids
}
function traceForStorage(trace) {
  if (!trace || typeof trace !== 'object') return null
  return JSON.parse(JSON.stringify(trace, (key, value) => (typeof value === 'bigint' ? String(value) : value)))
}
function calibratedStatus(oldTrace, selectedIds) {
  if (selectedIds.length > 0) return 'selected'
  if (oldTrace?.needRetrieval === true && Array.isArray(oldTrace.gate) && oldTrace.gate.length > 0) return 'abstained'
  return oldTrace?.status || 'no-retrieval'
}
function buildScoredMap(queries, pick) {
  const byId = {}
  for (const query of queries) {
    const entry = pick(query)
    byId[query.id] = { score: entry.score, status: entry.status }
  }
  return byId
}
function uncertaintyFor(metrics) {
  return {
    helpfulAt2: wilson95(metrics.helpfulAt2, metrics.relevantQueryCount),
    wrongInjectionQueries: wilson95(metrics.wrongInjectionQueries, metrics.queryCount),
    cleanZeroOnNoRelevant: wilson95(metrics.cleanZeroOnNoRelevant, metrics.noRelevantQueryCount),
    slotPrecision: wilson95(metrics.relevantSlots, metrics.totalSelectedSlots),
  }
}
function treeBytes(target) {
  let total = 0
  const stat = fs.lstatSync(target)
  if (stat.isDirectory()) {
    for (const name of fs.readdirSync(target)) total += treeBytes(path.join(target, name))
  } else if (stat.isFile()) total += stat.size
  return total
}
function restoreEnv(saved) {
  if (!saved) return
  for (const key of Object.keys(saved)) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
}
function tryProgress(callback, message) { try { if (typeof callback === 'function') callback(message) } catch { /* progress only */ } }
function hostPayload(text, index, workspaceKey) {
  return {
    agent: { id: SESSION, session: { id: SESSION, header: { cwd: workspaceKey } } },
    messages: [{ id: 'u-holdout-' + index, role: 'user', content: [{ type: 'text', text }] }],
  }
}
function contextFor(dataDir, workspaceKey, text, index) {
  const handle = openM2ReadIndex(dataDir)
  try {
    return handle.withSnapshot((snap) => {
      const view = snap.ledger.getWorkView(THREAD)
      return {
        payload: hostPayload(text, index, workspaceKey), sessionId: SESSION, contextEpoch: 0,
        workspaceKey, threadId: THREAD, revisionId: view.revision_id,
        revisionNo: view.revision_no, revisionHash: view.revision_hash, kind: 'full', view,
      }
    })
  } finally { handle.close() }
}
function errorDiagnostic(error) { return { name: error?.name || 'Error', code: error?.code || null, message: String(error?.message || error).slice(0, 300) } }

export async function runHoldout(options = {}) {
  const config = { ...M3_QUALITY_CONFIG, ...options }
  const runtimeDir = config.runtimeDir
  const modelDir = config.modelDir
  const workRoot = config.workRoot
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir) || typeof modelDir !== 'string' || !path.isAbsolute(modelDir) || typeof workRoot !== 'string' || !path.isAbsolute(workRoot)) {
    throw holdoutError('EXPLICIT_DIRECTORIES_REQUIRED', 'Pass explicit absolute runtimeDir, modelDir and workRoot (CLI --runtime-dir/--model-dir/--work-root). No default asset/temp path is used.')
  }
  if (!fs.existsSync(workRoot) || !fs.statSync(workRoot).isDirectory()) throw holdoutError('HOLDOUT_WORK_ROOT_INVALID', 'workRoot must be an existing directory: ' + workRoot)
  const holdout = config.holdout || loadFrozenHoldout()
  const { corpus, labels, freeze, digests } = holdout
  const { profile, baselineSha256, refitMatches, refitSummary } = loadExperimentalProfile()
  const policyResolved = resolveRelevancePolicy()
  const onProgress = (message) => tryProgress(config.onProgress, message)
  const hostStart = { freeMemBytes: os.freemem(), totalMemBytes: os.totalmem(), cpuCount: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model || null }
  const processStart = process.memoryUsage()
  const wallStart = performance.now()
  let root = null, dataDir = null, runtime = null, provider = null, coordinator = null, reader = null, hybridHandle = null
  let savedEnv = null
  let caughtError = null
  const embedSamples = []
  const embedErrors = []
  const result = {
    schemaVersion: 1,
    kind: HOLDOUT_VERSION,
    status: 'running',
    createdAt: new Date().toISOString(),
    holdout: {
      corpusSha256: digests.corpusSha256, labelsSha256: digests.labelsSha256, freezeFileSha256: digests.freezeFileSha256,
      frozenAt: freeze.frozenAt, itemCount: corpus.items.length, queryCount: corpus.queries.length,
      labelCounts: freeze.labelCounts, relevantPairCount: freeze.relevantPairCount,
      labelsOnlyUsedForScoring: true,
      labelSeparation: 'Corpus contains only storage fields and query text. Labels are loaded separately and passed only to scoreSelection after retrieval; they are never written to SQLite, embedded, or included in context/material text.',
    },
    labelUsage: {
      holdoutLabelsUsedBy: 'offline scoring/analysis only (after each response); never by provider or by experimental profile fitting',
      profileTrainingLabels: 'Earlier baseline result labels (ORIGINAL corpus) only; see profile.training and profile.inSampleOldBaseline',
    },
    experimentalProfile: {
      profileVersion: profile.profileVersion, denseCalibration: profile.denseCalibration, training: profile.training,
      inSampleOldBaseline: profile.inSampleOldBaseline, disclaimer: profile.disclaimer,
      integrity: { oldBaselineSha256: baselineSha256, refitFromEarlierBaselineOnlyMatchesSavedProfile: refitMatches, refitRowCount: refitSummary.rowCount, refitPositiveCount: refitSummary.positiveCount },
    },
    relevancePolicy: await Promise.resolve(policyResolved),
    runConfig: {
      deadlineMs: config.deadlineMs, requestTimeoutMs: config.requestTimeoutMs,
      startupTimeoutMs: config.startupTimeoutMs, coordinatorTimeoutMs: config.coordinatorTimeoutMs,
      sharedHostLatencyOnly: true,
      diagnosticNote: 'Generous evaluation settings, NOT production SLO defaults. Production pre-step optional timeout remains 250ms. One ARM/one real capture per query; calibration arms are offline post-processing of that same real trace, not live provider integration.',
      productionArm: 'Current M3 hybrid provider with real local embedding and persisted exact vector scan; includes query-planner status/generic guard in current working tree; no reranker installed.',
      conservativeArm: 'relevance-calibration.calibrateRelevance with default policy and denseCalibration:null (abstain unless trusted reranker/anchor). Expected zero accepted non-anchor candidates; reported as a conservative baseline, NOT claimed as a retrieval fix.',
      experimentalArm: 'relevance-calibration.calibrateRelevance with pre-registered default policy and the saved dense profile fit only on the earlier baseline. Same top-rerank-pool candidates as production trace.gate. No holdout label is used by selection or thresholding.',
      diagnosticsOnly: 'Raw dense-cosine top candidate(s) within trace.gate: ranking-potential diagnostic only, NOT calibrated and NOT an injection policy.',
    },
    environment: {
      node: process.version, platform: os.platform(), arch: os.arch(), cpuCount: hostStart.cpuCount, cpuModel: hostStart.cpuModel,
      totalMemBytes: hostStart.totalMemBytes, hostFreeMemStartBytes: hostStart.freeMemBytes,
      processRssStartBytes: processStart.rss,
      temporaryFilesystemNote: 'Synthetic SQLite and any provider child temp output are confined to the explicit workRoot temp dir; TEMP/TMP/TMPDIR are redirected there for this process and restored in finally.',
      note: 'Shared developer host; other workers may affect latency. One small bounded run, not an SLO certification.',
    },
    assets: null, store: null, indexing: null, items: [], queries: [], metrics: {}, uncertainty: {}, analysis: {},
    diagnostics: {}, ineligibleSelectionLeaks: [], timings: {}, resources: {}, cleanup: null,
    limitations: [
      'Synthetic small hold-out with author-written queries/labels; not natural-traffic gold labels and not statistically powered for small differences.',
      'Conservative default abstain is expected to reduce wrong injection by producing zero output; that is not helpful retrieval and must not be presented as a standalone fix.',
      'Experimental dense profile uses labels from the OLD baseline only, is in-sample there and evaluated once here. Only 320 rows, 14 positives; heavy class imbalance, synthetic author labels, overlap of positive/negative cosine and distribution shift limit generalization. Thresholds are fixed pre-registered priors, not tuned on holdout.',
      'Calibration arms see only production trace.gate top rerank pool; candidates absent from that pool cannot be recovered by abstention/profile. It cannot fix retrieval candidate generation.',
      'No real reranker exists in the installed local models facade; rerankProb is null and rerank status unavailable. No rerank calibration claim is made.',
      'Raw dense greedy diagnostic ignores calibrated probability and uses gate-only top2; it is not an injection recommendation or score threshold.',
      'Latency is single-run shared-host diagnostic only, not formal p95/SLO; generous evaluation timeouts are not production settings.',
      'Calibration module is pure/offline and not wired into M3 production path by this experiment. Existing dense-calibrated regression expectations in the old baseline are preserved separately.',
      'M3 artifact/memory_items lane only; no claim about M1 experience/GAM recall, M4 long-term memory, host tokenizer or compaction.',
    ],
  }
  try {
    root = fs.mkdtempSync(path.join(workRoot, 'dsh-engram-m3-holdout-'))
    savedEnv = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR }
    process.env.TEMP = root
    process.env.TMP = root
    process.env.TMPDIR = root
    dataDir = path.join(root, 'data')
    fs.mkdirSync(dataDir, { recursive: true })
    const setupStart = performance.now()
    const db = openWriterConnection(primaryDbPath(dataDir))
    try { migrateDatabase(db, { appliedBy: 'm3-relevance-holdout', targetVersion: 2 }) } finally { db.close() }
    const runTag = root.replace(/[^A-Za-z0-9]/g, '').slice(-12)
    writeStoreStateAtomic(dataDir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'g-m3-holdout-' + runTag, schemaVersion: 2 })
    runtime = await openEngramRuntime({ dataDir, actor: 'm3-relevance-holdout', actorId: 'm3:relevance-holdout', processEpoch: 'mep_m3holdout_' + runTag })
    const stats = typeof runtime.stats === 'function' ? await runtime.stats() : null
    result.store = { backend: 'sqlite', schemaVersion: stats?.schemaVersion ?? null, isolatedTempDirectory: true, generation: 'g-m3-holdout-' + runTag }

    onProgress('seeding synthetic holdout artifacts into isolated temporary SQLite')
    for (const item of corpus.items) {
      const locatorPath = 'synthetic-holdout/' + item.id + '.md'
      const contentHash = sha256Hex('synthetic-holdout-artifact-bytes:' + item.id)
      const up = await runtime.m3.items.upsert({ itemId: item.id, itemKind: item.itemKind, scopeKey: corpus.workspaceKey, title: item.title, summary: item.summary, locatorPath, contentHash, verification: 'verified' })
      result.items.push({ id: item.id, itemId: up.item.itemId, itemKind: up.item.itemKind, scopeKey: up.item.scopeKey, verification: up.item.verification, locatorPath, contentHash: up.item.contentHash })
    }
    const T0 = new Date(Date.now() - 3600000).toISOString()
    const T1 = new Date(Date.now() - 3500000).toISOString()
    await runtime.m2.startThread({ threadId: THREAD, workspaceKey: corpus.workspaceKey, title: '日常任务协作', userText: '开始处理当前工作', view: structuredClone(NEUTRAL_WORK_VIEW), at: T0 })
    await runtime.m2.applyBinding({ sessionId: SESSION, workspaceKey: corpus.workspaceKey, currentUserFact: { explicitThreadId: THREAD }, at: T1 })
    result.timings.setupMs = round(performance.now() - setupStart)

    onProgress('opening explicit local embedding provider')
    const providerStart = performance.now()
    provider = await createLocalEmbeddingProvider({ runtimeDir, modelDir, nodePath: process.execPath, requestTimeoutMs: config.requestTimeoutMs, startupTimeoutMs: config.startupTimeoutMs })
    result.timings.providerCreateMs = round(performance.now() - providerStart)
    if (!provider.available) {
      const status = provider.status()
      throw holdoutError('EMBEDDING_PROVIDER_UNAVAILABLE', 'real local embedding provider unavailable', { reason: status.reason || provider.reason || null, counters: status.counters || null })
    }
    const providerInitial = provider.status()
    result.assets = { modelId: provider.modelId, modelVersion: provider.modelVersion, dim: provider.dim, providerSchemaVersion: providerInitial.schemaVersion ?? null, integrityVerifiedByProvider: Boolean(providerInitial.integrity) }
    coordinator = createEmbeddingIndexCoordinator({ runtime, dataDir, provider, timeoutMs: config.coordinatorTimeoutMs })
    onProgress('indexing verified holdout artifacts through production coordinator')
    const indexStart = performance.now()
    const indexed = await coordinator.ensureIndexed()
    result.timings.indexMs = round(performance.now() - indexStart)
    result.indexing = { state: indexed.state, available: indexed.available, lastScan: indexed.lastScan, lastError: indexed.lastError ?? null }
    const expectedEmbedded = corpus.items.length
    if (indexed.state !== 'ready' || indexed.available !== true || !indexed.lastScan || indexed.lastScan.failed !== 0 || indexed.lastScan.remaining !== 0 || indexed.lastScan.embedded !== expectedEmbedded) {
      throw holdoutError('INDEX_NOT_READY', 'coordinator did not reach ready state with all holdout items embedded', { expectedEmbedded, state: indexed.state, available: indexed.available, lastScan: indexed.lastScan || null, lastError: indexed.lastError ?? null })
    }
    reader = createStorageRetrievalReader({ dataDir })
    const plan = Object.freeze({ dense: 'auto', deadlineMs: config.deadlineMs })
    const hybridModels = {
      get modelId() { return provider.modelId },
      get modelVersion() { return provider.modelVersion },
      get dim() { return provider.dim },
      get available() { return coordinator.models.available === true && provider.available === true },
      get reason() { return coordinator.models.reason ?? null },
      async embed(text, embedOptions) {
        const started = performance.now()
        try {
          const vector = await coordinator.models.embed(text, embedOptions)
          embedSamples.push({ ms: performance.now() - started, inputChars: Array.from(String(text)).length })
          return vector
        } catch (error) {
          embedErrors.push({ error: errorDiagnostic(error), ms: performance.now() - started })
          throw error
        }
      },
    }
    hybridHandle = createM3AssociationProvider({ dataDir, reader, models: hybridModels, plan, deadlineMs: config.deadlineMs })

    for (let index = 0; index < corpus.queries.length; index += 1) {
      const query = corpus.queries[index]
      const relevant = labels.labels[query.id].relevant.slice()
      const queryForScore = { relevant }
      const ctx = contextFor(dataDir, corpus.workspaceKey, query.text, index)
      onProgress('query ' + (index + 1) + '/' + corpus.queries.length + ' ' + query.id + ' real hybrid')
      const embedStart = embedSamples.length
      const embedErrorStart = embedErrors.length
      const hybridStart = performance.now()
      const hybridResponse = await hybridHandle.provider(ctx)
      const hybridElapsed = performance.now() - hybridStart
      const association = Array.isArray(hybridResponse?.association) ? hybridResponse.association : []
      const oldSelected = selectedIdsOfResponse(hybridResponse)
      const oldTrace = traceForStorage(hybridResponse?.trace)
      const oldStatus = oldTrace?.status || 'missing-trace'
      const input = calibrationInputFromTrace(oldTrace)
      const abstain = calibrateRelevance(input.candidates, { rerankStatus: input.rerankStatus, denseModelKey: input.denseModelKey, denseCalibration: null })
      const experiment = calibrateRelevance(input.candidates, { rerankStatus: input.rerankStatus, denseModelKey: input.denseModelKey, denseCalibration: profile.denseCalibration })
      const denseRanked = input.candidates.slice().sort((left, right) => {
        const diff = (right.signals.denseCosine ?? -2) - (left.signals.denseCosine ?? -2)
        return diff !== 0 ? diff : left.id.localeCompare(right.id)
      })
      const denseGreedySelected = denseRanked.slice(0, 2).map((candidate) => candidate.id)
      const record = {
        id: query.id, category: query.category, text: query.text, relevant,
        retrieval: {
          selectedIds: oldSelected, score: scoreSelection(queryForScore, oldSelected), status: oldStatus,
          needRetrieval: oldTrace?.needRetrieval ?? null, reason: oldTrace?.reason ?? null,
          materialCount: association.length, providerElapsedMs: round(hybridElapsed),
          queryEmbedCalls: embedSamples.length - embedStart,
          queryEmbedMs: embedSamples.slice(embedStart).map((sample) => round(sample.ms)),
          queryEmbedErrors: embedErrors.slice(embedErrorStart),
          association: association.map((material) => ({ materialId: material.materialId, provider: material.provider, itemRefs: material.itemRefs, text: typeof material.text === 'string' ? material.text : null })),
          trace: oldTrace,
        },
        calibration: {
          conservativeAbstainDefault: {
            selectedIds: abstain.selectedIds, score: scoreSelection(queryForScore, abstain.selectedIds), status: calibratedStatus(oldTrace, abstain.selectedIds),
            context: abstain.context, policy: abstain.policy, decisions: abstain.decisions, diagnostics: abstain.diagnostics,
          },
          experimentalDenseProfileOnly: {
            selectedIds: experiment.selectedIds, score: scoreSelection(queryForScore, experiment.selectedIds), status: calibratedStatus(oldTrace, experiment.selectedIds),
            context: experiment.context, policy: experiment.policy, decisions: experiment.decisions, diagnostics: experiment.diagnostics,
          },
        },
        diagnostics: {
          unthresholdedDenseGreedyPoolTop2: {
            diagnosticOnly: true, notAnInjectionPolicy: true,
            note: 'Raw dense cosine descending within trace.gate top rerank pool only; ignores calibrated confidence/thresholds. Ranking-potential diagnostic, never an injection recommendation.',
            selectedIds: denseGreedySelected, score: scoreSelection(queryForScore, denseGreedySelected),
            ranked: denseRanked.map((candidate) => ({ id: candidate.id, denseCosine: round(candidate.signals.denseCosine), relevant: relevant.includes(candidate.id) })),
          },
          candidatePool: {
            gateCount: input.gateIds.length, denseModelKey: input.denseModelKey, rerankStatus: input.rerankStatus,
            relevantInGate: relevant.filter((id) => input.gateIds.includes(id)),
            allRelevantInGate: relevant.every((id) => input.gateIds.includes(id)),
          },
        },
      }
      result.queries.push(record)
      onProgress(query.id + ' old=' + oldStatus + ' [' + oldSelected.join(',') + '] abstain=[' + abstain.selectedIds.join(',') + '] profile=[' + experiment.selectedIds.join(',') + ']')
    }

    // aggregateMode is a label-aware scorer and expects query.relevant. Corpus objects deliberately carry no labels, so attach labels only to this scoring-only view after retrieval.
    const scoringQueries = corpus.queries.map((query) => ({ id: query.id, category: query.category, text: query.text, relevant: labels.labels[query.id].relevant.slice() }))
    const oldMap = buildScoredMap(scoringQueries, (q) => result.queries.find((r) => r.id === q.id).retrieval)
    const abstainMap = buildScoredMap(scoringQueries, (q) => result.queries.find((r) => r.id === q.id).calibration.conservativeAbstainDefault)
    const experimentMap = buildScoredMap(scoringQueries, (q) => result.queries.find((r) => r.id === q.id).calibration.experimentalDenseProfileOnly)
    const diagnosticMap = buildScoredMap(scoringQueries, (q) => result.queries.find((r) => r.id === q.id).diagnostics.unthresholdedDenseGreedyPoolTop2)
    result.metrics.oldProduction = aggregateMode(scoringQueries, oldMap)
    result.metrics.conservativeAbstainDefault = aggregateMode(scoringQueries, abstainMap)
    result.metrics.experimentalDenseProfileOnly = aggregateMode(scoringQueries, experimentMap)
    result.diagnostics.unthresholdedDenseGreedyPoolTop2 = {
      warning: 'DIAGNOSTIC ONLY — raw cosine top2 within trace.gate pool; NOT calibrated, NOT an injection policy, NOT a proposed threshold.',
      metrics: aggregateMode(scoringQueries, diagnosticMap),
    }
    for (const mode of ['oldProduction', 'conservativeAbstainDefault', 'experimentalDenseProfileOnly']) result.uncertainty[mode] = uncertaintyFor(result.metrics[mode])

    const positiveProbabilities = []
    const negativeProbabilities = []
    const bandCounts = { belowReject: 0, uncertainBand: 0, acceptToStrong: 0, atOrAboveStrong: 0 }
    let positiveRowsInGate = 0
    let negativeRowsInGate = 0
    for (const record of result.queries) {
      for (const decision of record.calibration.experimentalDenseProfileOnly.decisions) {
        if (!decision.calibrated || typeof decision.confidence !== 'number') continue
        const isRelevant = record.relevant.includes(decision.id)
        if (isRelevant) { positiveRowsInGate += 1; positiveProbabilities.push(decision.confidence) } else { negativeRowsInGate += 1; negativeProbabilities.push(decision.confidence) }
        if (decision.confidence < policyResolved.rejectProbability) bandCounts.belowReject += 1
        else if (decision.confidence < policyResolved.acceptProbability) bandCounts.uncertainBand += 1
        else if (decision.confidence < policyResolved.strongProbability) bandCounts.acceptToStrong += 1
        else bandCounts.atOrAboveStrong += 1
      }
    }
    const positiveQueries = corpus.queries.filter((query) => labels.labels[query.id].relevant.length > 0)
    const positiveQueriesCovered = positiveQueries.filter((query) => {
      const record = result.queries.find((entry) => entry.id === query.id)
      return record.diagnostics.candidatePool.allRelevantInGate
    }).length
    result.analysis = {
      note: 'All label-dependent statistics are computed only after the single real retrieval capture.',
      candidatePool: { totalItems: corpus.items.length, gatePoolSizePerRetrievedQuery: Array.from(new Set(result.queries.map((record) => record.diagnostics.candidatePool.gateCount))).sort((a, b) => a - b), relevantQueries: positiveQueries.length, relevantQueriesWithTargetInGate: positiveQueriesCovered, positiveRowsInGate, negativeRowsInGate, gateCoverageNote: 'Calibration arms only re-decide production trace.gate; target coverage in this pool bounds their helpful recall.' },
      experimentalProfileProbabilitiesOnHoldout: {
        usage: 'analysis only; model and thresholds were fixed before this run',
        positive: summaryOfNumbers(positiveProbabilities), negative: summaryOfNumbers(negativeProbabilities), bands: bandCounts,
        thresholds: { reject: policyResolved.rejectProbability, accept: policyResolved.acceptProbability, strong: policyResolved.strongProbability },
      },
    }

    const eligibleIds = new Set(corpus.items.map((item) => item.id))
    for (const record of result.queries) {
      const modes = {
        oldProduction: record.retrieval.selectedIds,
        conservativeAbstainDefault: record.calibration.conservativeAbstainDefault.selectedIds,
        experimentalDenseProfileOnly: record.calibration.experimentalDenseProfileOnly.selectedIds,
        diagnosticsUnthresholdedDenseGreedyPoolTop2: record.diagnostics.unthresholdedDenseGreedyPoolTop2.selectedIds,
      }
      for (const [mode, ids] of Object.entries(modes)) for (const id of ids) if (!eligibleIds.has(id)) result.ineligibleSelectionLeaks.push({ queryId: record.id, mode, itemId: id })
    }

    const hybridEntries = result.queries.map((record) => record.retrieval)
    result.timings = {
      ...result.timings,
      totalWallMs: round(performance.now() - wallStart),
      hybridProviderMs: summarizeLatency(hybridEntries.map((entry) => entry.providerElapsedMs)),
      retrievalTraceMs: summarizeLatency(hybridEntries.map((entry) => entry.trace?.elapsedMs)),
      retrievalElapsedMs: summarizeLatency(hybridEntries.map((entry) => entry.trace?.retrievalElapsedMs)),
      queryEmbedCallMs: summarizeLatency(embedSamples.map((sample) => sample.ms)),
      queryEmbedInputChars: summarizeLatency(embedSamples.map((sample) => sample.inputChars)),
      queryEmbedCalls: embedSamples.length,
      queryEmbedErrors: embedErrors.map((entry) => entry.error),
    }
    const providerEnd = provider.status()
    const coordinatorEnd = coordinator.status()
    const rssEnd = process.memoryUsage().rss
    result.resources = {
      processRssStartBytes: processStart.rss, processRssEndBytes: rssEnd, processRssDeltaBytes: rssEnd - processStart.rss,
      hostFreeMemStartBytes: hostStart.freeMemBytes, hostFreeMemEndBytes: os.freemem(), hostTotalMemBytes: hostStart.totalMemBytes,
      providerStateBeforeClose: providerEnd.state, providerCountersBeforeClose: providerEnd.counters || null,
      coordinatorScanCount: coordinatorEnd.scanCount ?? null, coordinatorWrittenCount: coordinatorEnd.writtenCount ?? null,
      note: 'processRss is this Node harness only; embedding child-process RSS was not sampled. Host free memory is shared/noisy.',
    }
    result.status = 'completed'
    onProgress('holdout experiment completed')
    return result
  } catch (error) {
    caughtError = error
    try { result.status = 'failed'; result.error = errorDiagnostic(error) } catch { /* diagnostic only */ }
    throw error
  } finally {
    try { if (hybridHandle && typeof hybridHandle.close === 'function') hybridHandle.close() } catch { /* best effort */ }
    try { if (reader && typeof reader.close === 'function') reader.close() } catch { /* best effort */ }
    try { if (coordinator && typeof coordinator.close === 'function') await coordinator.close() } catch { /* best effort */ }
    try { if (provider && typeof provider.close === 'function') await provider.close() } catch { /* best effort */ }
    try { if (runtime && typeof runtime.close === 'function') await runtime.close() } catch { /* best effort */ }
    const cleanup = { kept: false, tempDirRemoved: false, tempBytesBeforeCleanup: null, withinTempBudget: null, maxTempBytes: MAX_TEMP_BYTES }
    if (root) {
      try { cleanup.tempBytesBeforeCleanup = treeBytes(root) } catch { /* best effort */ }
      if (typeof cleanup.tempBytesBeforeCleanup === 'number') cleanup.withinTempBudget = cleanup.tempBytesBeforeCleanup <= MAX_TEMP_BYTES
      try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) } catch { /* verified below */ }
      cleanup.tempDirRemoved = !fs.existsSync(root)
    }
    restoreEnv(savedEnv)
    cleanup.tempRootWasUnderExplicitWorkRoot = true
    cleanup.redirectedTempEnvRestored = true
    try { result.timings.totalWallMs = result.timings.totalWallMs || round(performance.now() - wallStart) } catch { /* best effort */ }
    result.cleanup = cleanup
    if (caughtError && typeof caughtError === 'object') { try { caughtError.cleanup = cleanup } catch { /* best effort */ } }
  }
}

export function formatSummary(result) {
  const lines = []
  lines.push('M3 relevance calibration hold-out (' + result.status + ') | ' + (result.assets ? result.assets.modelId + '/' + result.assets.modelVersion + ' dim=' + result.assets.dim : 'no assets'))
  lines.push('frozen corpus=' + result.holdout.corpusSha256.slice(0, 12) + ' labels=' + result.holdout.labelsSha256.slice(0, 12) + ' items=' + result.holdout.itemCount + ' queries=' + result.holdout.queryCount)
  lines.push('profile center=' + result.experimentalProfile.denseCalibration.center + ' scale=' + result.experimentalProfile.denseCalibration.scale + ' trainedRows=' + result.experimentalProfile.training.rowCount + ' positives=' + result.experimentalProfile.training.positiveCount + ' refitMatches=' + result.experimentalProfile.integrity.refitFromEarlierBaselineOnlyMatchesSavedProfile)
  const names = { oldProduction: 'a old M3 production', conservativeAbstainDefault: 'b conservative default abstain', experimentalDenseProfileOnly: 'c experimental dense profile only' }
  for (const mode of Object.keys(names)) {
    const m = result.metrics[mode]
    if (!m) continue
    lines.push(names[mode] + ': helpful@2=' + m.helpfulAt2 + '/' + m.relevantQueryCount + ' cleanCorrect@2=' + m.cleanCorrectAt2 + ' hit@1=' + m.helpfulAt1 + ' MRR@2=' + m.mrrAt2 + ' wrongInjectionQueries=' + m.wrongInjectionQueries + '/' + m.queryCount + ' slotPrecision=' + m.slotPrecision + ' relevantSlots=' + m.relevantSlots + '/' + m.totalSelectedSlots + ' cleanZeroNoRelevant=' + m.cleanZeroOnNoRelevant + '/' + m.noRelevantQueryCount + ' statuses=' + JSON.stringify(m.statusCounts))
    for (const [category, c] of Object.entries(m.byCategory)) lines.push('  ' + category + ': helpful@2=' + c.helpfulAt2 + '/' + c.relevantQueryCount + ' wrongInjection=' + c.wrongInjectionQueries + '/' + c.queryCount + ' cleanZero=' + c.cleanZeroOnNoRelevant + '/' + c.noRelevantQueryCount + ' slotPrecision=' + c.slotPrecision + ' slots=' + c.relevantSlots + '/' + c.totalSelectedSlots + ' statuses=' + JSON.stringify(c.statusCounts))
  }
  const d = result.diagnostics.unthresholdedDenseGreedyPoolTop2
  if (d) { const m = d.metrics; lines.push('DIAGNOSTIC only raw dense greedy top2 in gate pool (not a policy): helpful@2=' + m.helpfulAt2 + '/' + m.relevantQueryCount + ' wrongInjection=' + m.wrongInjectionQueries + '/' + m.queryCount + ' cleanZero=' + m.cleanZeroOnNoRelevant + '/' + m.noRelevantQueryCount + ' statuses=' + JSON.stringify(m.statusCounts)) }
  lines.push('profile probability bands (holdout analysis only)=' + JSON.stringify(result.analysis.experimentalProfileProbabilitiesOnHoldout.bands))
  lines.push('gate target coverage=' + JSON.stringify(result.analysis.candidatePool))
  lines.push('timings: create=' + result.timings.providerCreateMs + 'ms index=' + result.timings.indexMs + 'ms wall=' + result.timings.totalWallMs + 'ms provider=' + JSON.stringify(result.timings.hybridProviderMs) + ' embed=' + JSON.stringify(result.timings.queryEmbedCallMs))
  lines.push('cleanup: removed=' + result.cleanup.tempDirRemoved + ' bytesBefore=' + result.cleanup.tempBytesBeforeCleanup + ' within2GB=' + result.cleanup.withinTempBudget)
  return lines.join('\n')
}

function parseArgs(argv) {
  const args = {}
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (token === '--json') { args.json = true; continue }
    if (!token.startsWith('--')) throw new Error('unexpected argument: ' + token)
    const eq = token.indexOf('=')
    const key = eq >= 0 ? token.slice(2, eq) : token.slice(2)
    const value = eq >= 0 ? token.slice(eq + 1) : argv[index + 1]
    if (eq < 0) index += 1
    if (value === undefined) throw new Error('missing value for --' + key)
    args[key] = value
  }
  return args
}
function numericArg(value, fallback, name) {
  if (value === undefined) return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error('--' + name + ' must be a positive number')
  return parsed
}

async function main() {
  let args
  try { args = parseArgs(process.argv.slice(2)) } catch (error) { process.stderr.write(error.message + '\n'); process.exitCode = 2; return }
  const runtimeDir = args['runtime-dir']
  const modelDir = args['model-dir']
  const workRoot = args['work-root']
  if (typeof runtimeDir !== 'string' || typeof modelDir !== 'string' || typeof workRoot !== 'string') {
    process.stderr.write('Explicit arguments required. Usage: node tools/m3-relevance-holdout.mjs --runtime-dir <absolute> --model-dir <absolute> --work-root <absolute-existing-temp-parent> [--out <json-path>] [--deadline-ms N] [--request-timeout-ms N] [--startup-timeout-ms N] [--coordinator-timeout-ms N] [--json]\n')
    process.exitCode = 2
    return
  }
  try {
    const result = await runHoldout({
      runtimeDir, modelDir, workRoot,
      deadlineMs: numericArg(args['deadline-ms'], M3_QUALITY_CONFIG.deadlineMs, 'deadline-ms'),
      requestTimeoutMs: numericArg(args['request-timeout-ms'], M3_QUALITY_CONFIG.requestTimeoutMs, 'request-timeout-ms'),
      startupTimeoutMs: numericArg(args['startup-timeout-ms'], M3_QUALITY_CONFIG.startupTimeoutMs, 'startup-timeout-ms'),
      coordinatorTimeoutMs: numericArg(args['coordinator-timeout-ms'], M3_QUALITY_CONFIG.coordinatorTimeoutMs, 'coordinator-timeout-ms'),
      onProgress: (message) => process.stderr.write('[m3-holdout] ' + message + '\n'),
    })
    if (!result.cleanup.tempDirRemoved) throw holdoutError('HOLDOUT_CLEANUP_FAILED', 'temporary directory was not removed')
    if (args.out) {
      const outPath = path.resolve(args.out)
      fs.mkdirSync(path.dirname(outPath), { recursive: true })
      fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8')
      process.stderr.write('[m3-holdout] wrote ' + outPath + ' (' + fs.statSync(outPath).size + ' bytes)\n')
    }
    process.stdout.write((args.json ? JSON.stringify(result, null, 2) : formatSummary(result)) + '\n')
  } catch (error) {
    process.stderr.write('[m3-holdout] FAILED ' + (error.code || error.name || 'Error') + ': ' + error.message + (error.details ? ' ' + JSON.stringify(error.details) : '') + (error.cleanup ? ' cleanup=' + JSON.stringify(error.cleanup) : '') + '\n')
    process.exitCode = 1
  }
}

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (IS_MAIN) await main()
