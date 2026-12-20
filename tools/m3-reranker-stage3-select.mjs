// Calibration-only selection of ONE reranker policy profile. Never reads sealed labels/capture.
// Fast evaluator is exactly equivalent to relevance-reranker-policy.js for maxSelected=1:
// finite raw logits sort rawLogit desc then itemId asc; accept top only if top>=floor and top-next>=margin.
// Raw logits are never treated as probabilities. No model calls or storage writes happen here.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateRerankPolicy, applyRerankerPolicy, RERANK_POLICY_VERSION } from '../kernel/continuity/relevance-reranker-policy.js'
import { loadFrozenLabels, STAGE3_FREEZE_PATH } from './m3-reranker-stage3-capture.mjs'
import { HS_RERANK_MODEL_KEY } from './m3-reranker-stage3-engine.mjs'
import { scoreIds, aggregateRows } from './m3-reranker-stage3-eval.mjs'
const HERE = path.dirname(fileURLToPath(import.meta.url))
export const STAGE3_SELECTOR_VERSION = 'm3-reranker-stage3-calibration-selector-v1'
export const STAGE3_PROFILE_FILE = path.join(HERE, 'm3-reranker-stage3.profile.json')
export const CALIBRATION_GRID = Object.freeze({ floorMin: -8, floorMax: 2, marginMin: 0, marginMax: 4, step: 0.05 })
const round4 = (x) => Number(x.toFixed(4))
export function prepareCalibration(capture, labels) {
  if (!capture || capture.split !== 'calibration' || !Array.isArray(capture.records)) throw new Error('selector accepts only a completed calibration capture')
  if (!labels || typeof labels.labels !== 'object') throw new Error('calibration labels missing')
  return capture.records.map((r) => {
    const lab = labels.labels[r.id]; if (!lab || !Array.isArray(lab.relevant)) throw new Error('missing calibration labels for ' + r.id)
    const expected = lab.relevant.slice(); const rows = (r.rerank?.status === 'ok' && Array.isArray(r.rerank.rows)) ? r.rerank.rows.filter((x) => typeof x.rawLogit === 'number' && Number.isFinite(x.rawLogit)).slice().sort((a, b) => (b.rawLogit - a.rawLogit) || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0)) : []
    return { id: r.id, category: r.category, expected, rows, top: rows.length ? rows[0].rawLogit : null, topId: rows.length ? rows[0].itemId : null, gap: rows.length > 1 ? rows[0].rawLogit - rows[1].rawLogit : (rows.length === 1 ? Infinity : null) }
  })
}
function selectForRecord(rec, floor, margin) { if (rec.top === null) return []; return rec.top >= floor && rec.gap >= margin ? [rec.topId] : [] }
function measure(prepared, selectedByIndex) {
  let helpful = 0, cleanCorrect = 0, cleanZero = 0, wrong = 0, selectedSlots = 0, relevantSlots = 0
  for (let i = 0; i < prepared.length; i += 1) { const rec = prepared[i]; const selected = selectedByIndex[i]; const exp = new Set(rec.expected); const hit = selected.some((id) => exp.has(id)); const isWrong = selected.some((id) => !exp.has(id)); selectedSlots += selected.length; relevantSlots += selected.filter((id) => exp.has(id)).length
    if (rec.expected.length > 0) { if (hit) helpful += 1; if (hit && !isWrong) cleanCorrect += 1; if (isWrong) wrong += 1 } else if (selected.length === 0) cleanZero += 1; else wrong += 1
  }
  return { queryCount: prepared.length, helpfulAt2: helpful, cleanCorrectAt2: cleanCorrect, cleanZeroOnNoRelevant: cleanZero, wrongInjectionQueries: wrong, safeCorrect: cleanCorrect + cleanZero, totalSelectedSlots: selectedSlots, relevantSlots }
}
export function searchCalibrationProfile(prepared, grid = CALIBRATION_GRID) {
  let best = null; let evaluated = 0; const floors = [], margins = []
  for (let k = 0; ; k += 1) { const f = round4(grid.floorMin + k * grid.step); if (f > grid.floorMax + 1e-9) break; floors.push(f) }
  for (let k = 0; ; k += 1) { const m = round4(grid.marginMin + k * grid.step); if (m > grid.marginMax + 1e-9) break; margins.push(m) }
  const triggered = prepared.filter((r) => r.top !== null)
  for (const floor of floors) {
    const floorDist = Math.min(...triggered.map((r) => Math.abs(floor - r.top))); const eligibleGaps = triggered.filter((r) => r.top >= floor && Number.isFinite(r.gap)).map((r) => r.gap)
    for (const margin of margins) {
      evaluated += 1; const selected = prepared.map((rec) => selectForRecord(rec, floor, margin)); const metrics = measure(prepared, selected)
      const marginDist = eligibleGaps.length ? Math.min(...eligibleGaps.map((g) => Math.abs(margin - g))) : 0; const robustMin = Math.min(floorDist, marginDist); const robustSum = floorDist + marginDist
      const candidate = { floorLogit: floor, minMargin: margin, metrics, robustness: { floorBoundaryDistance: round4(floorDist), marginBoundaryDistance: round4(marginDist), min: round4(robustMin), sum: round4(robustSum) }, _robustMin: robustMin, _robustSum: robustSum }
      if (!best || compareCandidates(candidate, best) > 0) best = candidate
    }
  }
  return { ...best, grid: { ...grid, floorCandidates: floors.length, marginCandidates: margins.length, evaluated } }
}
function compareCandidates(a, b) {
  const A = [a.metrics.safeCorrect, a.metrics.cleanCorrectAt2, -a.metrics.wrongInjectionQueries, -a.metrics.helpfulAt2, a._robustMin, a._robustSum, -a.floorLogit, -a.minMargin]
  const B = [b.metrics.safeCorrect, b.metrics.cleanCorrectAt2, -b.metrics.wrongInjectionQueries, -b.metrics.helpfulAt2, b._robustMin, b._robustSum, -b.floorLogit, -b.minMargin]
  for (let i = 0; i < A.length; i += 1) { if (Math.abs(A[i] - B[i]) > 1e-12) return A[i] > B[i] ? 1 : -1 } return 0
}
export function leaveOneOutCalibration(prepared, grid = CALIBRATION_GRID) {
  const rows = []; let sameAsFinal = 0
  for (let i = 0; i < prepared.length; i += 1) { const train = prepared.filter((_, j) => j !== i); const fold = searchCalibrationProfile(train, grid); const rec = prepared[i]; const selectedIds = selectForRecord(rec, fold.floorLogit, fold.minMargin); rows.push({ queryId: rec.id, category: rec.category, expected: rec.expected, status: selectedIds.length ? 'selected' : 'abstained', score: scoreIds(rec.expected, selectedIds), fold: { floorLogit: fold.floorLogit, minMargin: fold.minMargin } }) }
  const floors = rows.map((r) => r.fold.floorLogit), margins = rows.map((r) => r.fold.minMargin)
  return { folds: rows.length, foldProfileRange: { floorMin: Math.min(...floors), floorMax: Math.max(...floors), marginMin: Math.min(...margins), marginMax: Math.max(...margins) }, distinctProfiles: new Set(rows.map((r) => r.fold.floorLogit + '|' + r.fold.minMargin)).size, metrics: aggregateRows(rows), perQuery: rows }
}
export function selectCalibrationProfile(capture, labels, options = {}) {
  if (capture?.split !== 'calibration' || capture?.status !== 'completed') throw new Error('only a completed calibration capture may select a profile')
  if (capture.dataset?.split && capture.dataset.split !== 'calibration') throw new Error('capture dataset is not calibration')
  const grid = { ...CALIBRATION_GRID, ...(options.grid || {}) }; const prepared = prepareCalibration(capture, labels); const best = searchCalibrationProfile(prepared, grid); const profile = { schemaVersion: 1, policyVersion: RERANK_POLICY_VERSION, profileId: 'm3-reranker-stage3-v1-calibration-selected', modelKey: HS_RERANK_MODEL_KEY, scoreSpace: 'raw-logit', maxSelected: 1, floorLogit: best.floorLogit, minMargin: best.minMargin, description: 'Stage-3 single-slot raw-logit policy selected ONLY from the fresh frozen calibration split. Second slot refused by design: calibration positive queries have one relevant artifact and raw second candidates were non-target/wrong in diagnostics. Not tuned on sealed.' }
  validateRerankPolicy(profile)
  // Independent agreement check against the production-shaped pure policy on all calibration rows.
  for (let i = 0; i < prepared.length; i += 1) { const rec = prepared[i]; const expected = selectForRecord(rec, best.floorLogit, best.minMargin); const rows = rec.rows.map((r) => ({ itemId: r.itemId, rawLogit: r.rawLogit })); const actual = applyRerankerPolicy(rows, { ...profile }, { modelKey: HS_RERANK_MODEL_KEY, rerankStatus: 'ok' }).selectedIds; if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('selector/policy mismatch for ' + rec.id) }
  const loo = options.runLoo === false ? null : leaveOneOutCalibration(prepared, grid)
  profile.fittedFromCalibration = { selectorVersion: STAGE3_SELECTOR_VERSION, calibrationFrozenAt: capture.dataset?.freeze?.frozenAt || null, calibrationCorpusSha256: capture.dataset?.freeze?.corpusSha256 || null, calibrationLabelsSha256: capture.dataset?.freeze?.labelsSha256 || null, usedSealedData: false, selectedMetrics: best.metrics, robustness: best.robustness, grid: best.grid, objectiveOrder: ['maximize safeCorrect=cleanCorrectAt2+cleanZeroOnNoRelevant','maximize cleanCorrectAt2','minimize wrongInjectionQueries','maximize helpfulAt2','maximize min(floorBoundaryDistance, marginBoundaryDistance)','maximize sum boundary distances','deterministic parameters'], leaveOneOut: loo ? { folds: loo.folds, distinctProfiles: loo.distinctProfiles, foldProfileRange: loo.foldProfileRange, metrics: loo.metrics } : null }
  return { profile, metrics: best.metrics, robustness: best.robustness, grid: best.grid, leaveOneOut: loo }
}
export function readSelectorInputs(capturePath) {
  const raw = fs.readFileSync(capturePath); const capture = JSON.parse(raw.toString('utf8')); if (capture.split !== 'calibration' || capture.status !== 'completed') throw new Error('selector input must be completed calibration capture')
  const labels = loadFrozenLabels('calibration'); const expected = JSON.parse(fs.readFileSync(STAGE3_FREEZE_PATH, 'utf8')).sets.calibration
  if (capture.dataset?.freeze?.labelsSha256 !== expected.labelsSha256 || capture.dataset?.freeze?.corpusSha256 !== expected.corpusSha256 || labels.source.sha256 !== expected.labelsSha256) throw new Error('calibration digests do not match frozen manifest')
  return { capture, labels: labels.labels, labelsSource: labels.source }
}
async function main() { const argv = process.argv.slice(2); const args = {}; for (let i = 0; i < argv.length; i += 1) { if (argv[i] === '--capture') args.capture = argv[++i]; else if (argv[i] === '--out') args.out = argv[++i]; else if (argv[i] === '--no-loo') args.noLoo = true; else throw new Error('unknown arg ' + argv[i]) } if (!args.capture) throw new Error('--capture required'); const { capture, labels } = readSelectorInputs(args.capture); const result = selectCalibrationProfile(capture, labels, { runLoo: !args.noLoo }); if (args.out) { const outPath = path.resolve(args.out); if (fs.existsSync(outPath)) throw new Error('refusing to overwrite existing profile: ' + outPath); fs.writeFileSync(outPath, JSON.stringify(result.profile, null, 2) + '\n', { flag: 'wx' }) } console.log(JSON.stringify({ profilePath: args.out || null, profileId: result.profile.profileId, floorLogit: result.profile.floorLogit, minMargin: result.profile.minMargin, maxSelected: result.profile.maxSelected, modelKey: result.profile.modelKey, metrics: result.metrics, robustness: result.robustness, grid: result.grid, loo: result.leaveOneOut ? { folds: result.leaveOneOut.folds, distinctProfiles: result.leaveOneOut.distinctProfiles, foldProfileRange: result.leaveOneOut.foldProfileRange, metrics: result.leaveOneOut.metrics } : null }, null, 1)) }
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main()
