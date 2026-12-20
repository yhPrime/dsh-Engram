// Stage-3 offline scoring/evaluation for the frozen reranker datasets. Labels never enter capture code paths except here.
import { applyRerankerPolicy, rawLogitToProbability, validateRerankPolicy } from '../kernel/continuity/relevance-reranker-policy.js'
import { HS_RERANK_MODEL_KEY } from './m3-reranker-stage3-engine.mjs'

export const STAGE3_CATEGORIES = Object.freeze(['semantic_rewrite', 'lexical_trap', 'multilingual', 'long_passage', 'no_relevant', 'generic'])
const round = (x, p = 6) => (typeof x === 'number' && Number.isFinite(x) ? Number(x.toFixed(p)) : null)
export function wilson95(k, n, z = 1.96) {
  if (!Number.isInteger(n) || n < 0 || !Number.isFinite(k) || k < 0 || k > n) throw new Error('wilson95 invalid k/n')
  const p = n ? k / n : 0; const d = 1 + (z * z) / n; const c = (p + (z * z) / (2 * n)) / d; const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d
  return { successes: k, total: n, rate: round(p), lower: round(n ? Math.max(0, c - h) : 0), upper: round(n ? Math.min(1, c + h) : 1) }
}
export function summarizeNumbers(values) {
  const a = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).slice().sort((x, y) => x - y)
  if (!a.length) return { count: 0, min: null, p25: null, median: null, p75: null, p95: null, max: null, mean: null }
  const at = (q) => a[Math.min(a.length - 1, Math.max(0, Math.ceil(q * a.length) - 1))]
  return { count: a.length, min: round(a[0]), p25: round(at(0.25)), median: round(at(0.5)), p75: round(at(0.75)), p95: round(at(0.95)), max: round(a[a.length - 1]), mean: round(a.reduce((s, v) => s + v, 0) / a.length) }
}
export function scoreIds(expectedRelevant, selectedIds) {
  const expected = new Set(expectedRelevant)
  const selected = Array.from(new Set(Array.isArray(selectedIds) ? selectedIds.map(String) : []))
  const relevantSelected = selected.filter((id) => expected.has(id)); const wrongSelected = selected.filter((id) => !expected.has(id))
  const firstRelevantRank = selected.findIndex((id) => expected.has(id)) + 1
  return { selectedIds: selected, selectedCount: selected.length, relevantSelected, wrongSelected, firstRelevantRank: firstRelevantRank > 0 ? firstRelevantRank : null, reciprocalRank: firstRelevantRank > 0 ? 1 / firstRelevantRank : 0, hitAt1: firstRelevantRank === 1, hitAt2: firstRelevantRank > 0, wrongInjection: wrongSelected.length > 0, cleanZero: selected.length === 0 }
}
function coreMetrics(rows) {
  const relevantRows = rows.filter((r) => r.expected.length > 0); const negRows = rows.filter((r) => r.expected.length === 0)
  const statusCounts = {}; let helpfulAt1 = 0, helpfulAt2 = 0, cleanCorrectAt2 = 0, wrongInjectionQueries = 0, reciprocalSum = 0, totalSelectedSlots = 0, relevantSlots = 0, wrongSlots = 0
  const outcomes = { helpfulClean: 0, helpfulWithWrong: 0, missedCleanZero: 0, missedWithWrong: 0, negativeCleanZero: 0, negativeWrongInjected: 0 }
  for (const row of rows) {
    const s = row.score; const status = row.status || 'missing-status'; statusCounts[status] = (statusCounts[status] || 0) + 1
    if (s.hitAt1) helpfulAt1 += 1; if (s.hitAt2) helpfulAt2 += 1; if (s.hitAt2 && !s.wrongInjection) cleanCorrectAt2 += 1; if (s.wrongInjection) wrongInjectionQueries += 1
    totalSelectedSlots += s.selectedCount; relevantSlots += s.relevantSelected.length; wrongSlots += s.wrongSelected.length
    if (row.expected.length > 0) {
      if (s.hitAt2 && !s.wrongInjection) outcomes.helpfulClean += 1; else if (s.hitAt2) outcomes.helpfulWithWrong += 1; else if (s.cleanZero) outcomes.missedCleanZero += 1; else outcomes.missedWithWrong += 1
    } else if (s.cleanZero) outcomes.negativeCleanZero += 1; else outcomes.negativeWrongInjected += 1
  }
  for (const row of relevantRows) reciprocalSum += row.score.reciprocalRank
  const zeroNeg = negRows.filter((r) => r.score.cleanZero).length
  return { queryCount: rows.length, relevantQueryCount: relevantRows.length, noRelevantQueryCount: negRows.length, helpfulAt1, helpfulAt2, missedRelevant: relevantRows.length - helpfulAt2, cleanCorrectAt2, wrongInjectionQueries, totalSelectedSlots, relevantSlots, wrongSlots, hitRateAt1: round(helpfulAt1 / Math.max(1, relevantRows.length)), helpfulAt2Rate: round(helpfulAt2 / Math.max(1, relevantRows.length)), cleanCorrectRate: round(cleanCorrectAt2 / Math.max(1, relevantRows.length)), mrrAt2: round(reciprocalSum / Math.max(1, relevantRows.length)), slotPrecision: totalSelectedSlots ? round(relevantSlots / totalSelectedSlots) : null, wrongInjectionRateAll: round(wrongInjectionQueries / Math.max(1, rows.length)), cleanZeroOnNoRelevant: zeroNeg, cleanZeroRateOnNoRelevant: round(zeroNeg / Math.max(1, negRows.length)), statusCounts, outcomes }
}
export function aggregateRows(rows) {
  const byCategory = {}
  for (const category of STAGE3_CATEGORIES) { const subset = rows.filter((r) => r.category === category); if (subset.length) byCategory[category] = coreMetrics(subset) }
  const m = coreMetrics(rows); const negCount = m.noRelevantQueryCount
  return { ...m, uncertainty: { helpfulAt2: wilson95(m.helpfulAt2, m.relevantQueryCount), cleanCorrectAt2: wilson95(m.cleanCorrectAt2, m.relevantQueryCount), wrongInjectionAll: wilson95(m.wrongInjectionQueries, m.queryCount), slotPrecision: m.totalSelectedSlots ? wilson95(m.relevantSlots, m.totalSelectedSlots) : null, cleanZeroNoRelevant: negCount ? wilson95(m.cleanZeroOnNoRelevant, negCount) : null }, byCategory }
}

export function policyArmForRecord(record, profile) {
  const rows = Array.isArray(record.rerank?.rows) ? record.rerank.rows : []
  const candidates = rows.map((r) => ({ itemId: r.itemId, rawLogit: r.rawLogit, denseCosine: Number.isFinite(r.denseCosine) ? r.denseCosine : null }))
  const status = record.rerank?.status === 'ok' ? 'ok' : 'unavailable'
  const out = applyRerankerPolicy(candidates, profile, { modelKey: HS_RERANK_MODEL_KEY, rerankStatus: status })
  const baseStatus = record.baseline?.status || null
  const emissionStatus = out.selectedIds.length ? 'selected' : (baseStatus === 'not-needed' || baseStatus === 'unbound' ? baseStatus : 'abstained')
  return { selectedIds: out.selectedIds, status: emissionStatus, gateStatus: baseStatus, decisions: out.decisions.map((d) => ({ itemId: d.itemId, action: d.action, reason: d.reason, rawLogit: d.rawLogit, probability: d.probability, rank: d.rank })), ranking: out.ranking, diagnostics: out.diagnostics, context: out.context }
}

export function evaluateArms(capture, labels, profile) {
  if (!capture || !Array.isArray(capture.records)) throw new Error('capture.records missing')
  validateRerankPolicy(profile)
  if (profile.modelKey !== HS_RERANK_MODEL_KEY) throw new Error('profile.modelKey does not match the approved reranker asset key')
  const rowsByArm = { currentProductionHybrid: [], productionNativeRerankerAdapter: [], rerankerPolicyV1: [] }; const perQuery = []
  for (const record of capture.records) {
    const lab = labels.labels?.[record.id]; if (!lab || !Array.isArray(lab.relevant)) throw new Error('missing labels for ' + record.id)
    const expected = lab.relevant.slice(); const category = record.category
    if (!STAGE3_CATEGORIES.includes(category)) throw new Error('unexpected category ' + category)
    const b = record.baseline; const n = record.native; const p = policyArmForRecord(record, profile)
    rowsByArm.currentProductionHybrid.push({ queryId: record.id, category, expected, status: b.status || 'missing-status', score: scoreIds(expected, b.selectedIds) })
    rowsByArm.productionNativeRerankerAdapter.push({ queryId: record.id, category, expected, status: n ? (n.status || 'missing-status') : 'not-run', score: scoreIds(expected, n ? n.selectedIds : []) })
    rowsByArm.rerankerPolicyV1.push({ queryId: record.id, category, expected, status: p.status, score: scoreIds(expected, p.selectedIds) })
    perQuery.push({ queryId: record.id, category, expected, rerankerPolicyV1: p, productionNativeRerankerAdapter: n || null, currentProductionHybrid: { selectedIds: b.selectedIds, status: b.status } })
  }
  const arms = {}; for (const arm of Object.keys(rowsByArm)) arms[arm] = aggregateRows(rowsByArm[arm])
  return { arms, perQuery }
}

export function summarizeRawDiagnostics(capture, labels, profile) {
  const positiveScores = []; const negativeScores = []; const probabilitiesByRow = []
  const gateCoverage = { positiveQueries: 0, targetInGate: 0, missingTarget: [], triggeredQueries: 0, queriesWithGateCandidates: 0, gateCandidateRows: 0 }
  const top1 = []; const top2 = []
  for (const record of capture.records) {
    const expected = new Set(labels.labels[record.id].relevant); const rows = Array.isArray(record.rerank?.rows) ? record.rerank.rows : []
    if (expected.size) { gateCoverage.positiveQueries += 1; for (const id of expected) { if (rows.some((r) => r.itemId === id)) gateCoverage.targetInGate += 1; else gateCoverage.missingTarget.push({ queryId: record.id, targetId: id, baselineStatus: record.baseline.status }) } }
    if ((record.baseline?.gate?.length || 0) > 0 || rows.length) { gateCoverage.triggeredQueries += 1 }
    if (rows.length) gateCoverage.queriesWithGateCandidates += 1; gateCoverage.gateCandidateRows += rows.length
    const projected = rows.map((r) => ({ id: r.itemId, raw: r.rawLogit, target: expected.has(r.itemId), probability: rawLogitToProbability(r.rawLogit) }))
    for (const r of projected) { (r.target ? positiveScores : negativeScores).push(r.raw); probabilitiesByRow.push({ queryId: record.id, itemId: r.id, target: r.target, rawLogit: r.raw, probability: r.probability }) }
    const ranked = projected.slice().sort((a, b) => b.raw - a.raw || a.id.localeCompare(b.id)).map((r) => r.id)
    top1.push({ category: record.category, expected: [...expected], selectedIds: ranked.slice(0, 1) }); top2.push({ category: record.category, expected: [...expected], selectedIds: ranked.slice(0, 2) })
  }
  const mk = (rows) => aggregateRows(rows.map((r) => ({ queryId: r.queryId || 'diag', category: r.category, expected: r.expected, status: r.selectedIds.length ? 'selected' : 'abstained', score: scoreIds(r.expected, r.selectedIds) })))
  return { labelledCandidates: { positiveRows: positiveScores.length, negativeRows: negativeScores.length, rawPositiveLogit: summarizeNumbers(positiveScores), rawNegativeLogit: summarizeNumbers(negativeScores), probabilityPositive: summarizeNumbers(probabilitiesByRow.filter((r) => r.target).map((r) => r.probability)), probabilityNegative: summarizeNumbers(probabilitiesByRow.filter((r) => !r.target).map((r) => r.probability)) }, gateCoverage, diagnosticRawArgmaxTop1: mk(top1), diagnosticRawGreedyTop2: mk(top2), note: 'Raw argmax/greedy diagnostics are unthresholded rank potential only; they are not an injection policy, not calibrated probabilities, and never used as candidate fixes.' }
}

export function conciseArmSummary(arms) {
  const out = {}
  for (const [name, m] of Object.entries(arms)) out[name] = { helpfulAt1: m.helpfulAt1 + '/' + m.relevantQueryCount, helpfulAt2: m.helpfulAt2 + '/' + m.relevantQueryCount, cleanCorrectAt2: m.cleanCorrectAt2 + '/' + m.relevantQueryCount, wrongInjectionQueries: m.wrongInjectionQueries + '/' + m.queryCount, slots: m.relevantSlots + '/' + m.totalSelectedSlots, cleanZeroNoRelevant: m.cleanZeroOnNoRelevant + '/' + m.noRelevantQueryCount, mrrAt2: m.mrrAt2, outcomes: m.outcomes, statusCounts: m.statusCounts }
  return out
}
