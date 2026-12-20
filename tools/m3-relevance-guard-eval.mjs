#!/usr/bin/env node
/**
 * Read-only development-set evaluator for kernel/continuity/m3-relevance-guard.js.
 *
 * Inputs are the archived M3 stage-3 real-result JSON (hash pinned below) and
 * the default-off guard. This tool never calls a model/network, never reads a
 * key, never opens a database/profile and never changes a policy. It recomputes
 * the archived raw-logit policy from captured raw rows, checks that selection
 * replay matches the recorded report 72/72, then compares:
 *   baseline  = archived policy selectedIds
 *   guarded   = default-off guard explicitly enabled for this evaluation only
 * Both calibration and sealed are development data here: the archived sealed
 * split was already analyzed and this new floor is chosen after seeing both.
 * Results are post-hoc development diagnostics, NOT a held-out/generalization
 * claim and NOT calibrated probabilities.
 *
 * Usage:
 *   node tools/m3-relevance-guard-eval.mjs [--json] [--min-dense 0.7]
 *        [--report <path>] [--out <json-path>]
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  applyRerankerPolicy,
  RERANK_POLICY_VERSION,
} from '../kernel/continuity/relevance-reranker-policy.js'
import {
  M3_RELEVANCE_GUARD_VERSION,
  M3_RELEVANCE_GUARD_SCHEMA_VERSION,
  M3_RELEVANCE_GUARD_DEFAULT_POLICY,
  createM3RelevanceGuard,
} from '../kernel/continuity/m3-relevance-guard.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DEFAULT_REPORT = path.join(ROOT, 'docs', '过程', 'M3-reranker-stage3-真实结果-2026-12-20.json')
const EXPECTED_REPORT_SHA256 = 'b65dd078c40397792035efdd13cad0c0fc076816f4c928a357a8ad24eb131c4c'
const EVALUATOR_VERSION = 'm3-relevance-guard-dev-eval-v0.1'
const SPLITS = ['calibration', 'sealed']
const OUTCOMES = ['helpfulClean', 'helpfulWithWrong', 'missedCleanZero', 'missedWithWrong', 'negativeCleanZero', 'negativeWrongInjected']

function sha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function parseArgs(argv) {
  const options = { json: false, out: null, report: DEFAULT_REPORT, minDenseCosine: M3_RELEVANCE_GUARD_DEFAULT_POLICY.minDenseCosine }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--out') { options.out = argv[i + 1]; i += 1; if (!options.out) throw new Error('--out requires a path') }
    else if (arg === '--report') { options.report = path.resolve(process.cwd(), argv[i + 1] || ''); i += 1; if (!argv[i]) throw new Error('--report requires a path') }
    else if (arg === '--min-dense') {
      options.minDenseCosine = Number(argv[i + 1]); i += 1
      if (!Number.isFinite(options.minDenseCosine) || options.minDenseCosine < -1 || options.minDenseCosine > 1) throw new Error('--min-dense must be a finite number in [-1, 1]')
    } else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error('unknown argument: ' + arg)
  }
  return options
}

function outcomeOf(selectedIds, expected) {
  const relevant = (id) => expected.includes(id)
  if (expected.length === 0) return selectedIds.length === 0 ? 'negativeCleanZero' : 'negativeWrongInjected'
  const hits = selectedIds.filter(relevant).length
  const wrong = selectedIds.length - hits
  if (hits === 0) return wrong === 0 ? 'missedCleanZero' : 'missedWithWrong'
  if (wrong > 0) return 'helpfulWithWrong'
  return 'helpfulClean'
}

function metricsFor(cases, selectedField) {
  const outcomes = Object.fromEntries(OUTCOMES.map((key) => [key, 0]))
  let slots = 0
  let relevantSlots = 0
  let wrongSlots = 0
  let helpfulQueries = 0
  let wrongInjectionQueries = 0
  let relevantQueryCount = 0
  let noRelevantQueryCount = 0
  for (const row of cases) {
    const selected = row[selectedField]
    const expected = row.expected
    if (expected.length > 0) relevantQueryCount += 1
    else noRelevantQueryCount += 1
    outcomes[outcomeOf(selected, expected)] += 1
    if (selected.some((id) => expected.includes(id))) helpfulQueries += 1
    if (selected.some((id) => !expected.includes(id))) wrongInjectionQueries += 1
    for (const id of selected) {
      slots += 1
      if (expected.includes(id)) relevantSlots += 1
      else wrongSlots += 1
    }
  }
  return {
    queryCount: cases.length,
    relevantQueryCount,
    noRelevantQueryCount,
    helpfulQueries,
    helpfulCleanQueries: outcomes.helpfulClean,
    missedRelevantQueries: relevantQueryCount - helpfulQueries,
    cleanCorrectQueries: outcomes.helpfulClean,
    wrongInjectionQueries,
    totalSelectedSlots: slots,
    relevantSlots,
    wrongSlots,
    slotPrecision: slots === 0 ? null : relevantSlots / slots,
    helpfulRate: relevantQueryCount === 0 ? null : helpfulQueries / relevantQueryCount,
    cleanCorrectRate: relevantQueryCount === 0 ? null : outcomes.helpfulClean / relevantQueryCount,
    wrongInjectionRateAll: cases.length === 0 ? null : wrongInjectionQueries / cases.length,
    cleanZeroOnNoRelevant: outcomes.negativeCleanZero,
    cleanZeroRateOnNoRelevant: noRelevantQueryCount === 0 ? null : outcomes.negativeCleanZero / noRelevantQueryCount,
    outcomes,
  }
}

function round(value, digits = 6) {
  if (value === null || !Number.isFinite(value)) return value
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

function buildCases(report) {
  if (!report || typeof report !== 'object' || !report.rawCaptures || !report.profile) throw new Error('unexpected report shape')
  if (report.profile.policyVersion !== RERANK_POLICY_VERSION) throw new Error('archived policy version mismatch')
  const cases = []
  let replayChecks = 0
  for (const split of SPLITS) {
    const records = report.rawCaptures[split]?.records
    const perQuery = report[split]?.evaluation?.perQuery
    if (!Array.isArray(records) || !Array.isArray(perQuery)) throw new Error('missing split data: ' + split)
    if (records.length !== 36 || perQuery.length !== 36) throw new Error('expected 36 queries in ' + split)
    for (const record of records) {
      const recorded = perQuery.find((entry) => entry.queryId === record.id)
      if (!recorded || !Array.isArray(recorded.expected) || !recorded.rerankerPolicyV1) throw new Error('missing recorded query ' + split + '/' + record.id)
      const rows = record.rerank.rows
      const policyResult = applyRerankerPolicy(rows, report.profile, { modelKey: record.rerank.modelKey, rerankStatus: record.rerank.status })
      const recordedSelected = recorded.rerankerPolicyV1.selectedIds
      if (JSON.stringify(policyResult.selectedIds) !== JSON.stringify(recordedSelected)) {
        throw new Error('archived policy replay mismatch at ' + split + '/' + record.id + ': ' + JSON.stringify(policyResult.selectedIds) + ' vs ' + JSON.stringify(recordedSelected))
      }
      replayChecks += 1
      const bypassResult = createM3RelevanceGuard().evaluate({ policyResult, candidates: rows })
      if (JSON.stringify(bypassResult.selectedIds) !== JSON.stringify(recordedSelected)) throw new Error('default bypass changed selection at ' + split + '/' + record.id)
      const selectedId = recordedSelected[0] ?? null
      const selectedRow = selectedId === null ? null : rows.find((row) => row.itemId === selectedId)
      const decision = selectedId === null ? null : policyResult.decisions.find((d) => d.itemId === selectedId)
      const denseRank = selectedRow ? [...rows].filter((row) => typeof row.denseCosine === 'number' && Number.isFinite(row.denseCosine)).sort((a, b) => b.denseCosine - a.denseCosine).findIndex((row) => row.itemId === selectedId) + 1 : null
      const lexicalRank = selectedRow ? [...rows].filter((row) => typeof row.lexicalCoverage === 'number' && Number.isFinite(row.lexicalCoverage)).sort((a, b) => b.lexicalCoverage - a.lexicalCoverage).findIndex((row) => row.itemId === selectedId) + 1 : null
      cases.push({
        split,
        queryId: record.id,
        category: recorded.category,
        expected: [...recorded.expected],
        policySelectedIds: [...recordedSelected],
        bypassSelectedIds: [...bypassResult.selectedIds],
        guardedSelectedIds: null,
        policyOutcome: outcomeOf(recordedSelected, recorded.expected),
        guardedOutcome: null,
        guardAction: null,
        guardReason: null,
        selectedEvidence: selectedRow ? {
          itemId: selectedId,
          rawLogit: selectedRow.rawLogit,
          marginToNext: decision?.marginToNext ?? null,
          rawFloorClearance: selectedRow.rawLogit - policyResult.policy.floorLogit,
          denseCosine: selectedRow.denseCosine,
          lexicalCoverage: selectedRow.lexicalCoverage,
          denseRank,
          lexicalRank,
          denseTopGap: null,
        } : null,
      })
    }
  }
  // Recompute dense top-gap only for cases where the selected top is also dense rank 1.
  const bySplit = new Map(SPLITS.map((split) => [split, report.rawCaptures[split].records]))
  for (const row of cases) {
    if (!row.selectedEvidence || row.selectedEvidence.denseTopGap !== null && row.selectedEvidence.denseTopGap !== undefined) continue
    const record = bySplit.get(row.split).find((r) => r.id === row.queryId)
    const dense = record.rerank.rows.filter((r) => typeof r.denseCosine === 'number' && Number.isFinite(r.denseCosine)).sort((a, b) => b.denseCosine - a.denseCosine)
    row.selectedEvidence.denseTopGap = dense.length > 1 && dense[0].itemId === row.selectedEvidence.itemId ? dense[0].denseCosine - dense[1].denseCosine : null
  }
  const evidence = { reportSha256: EXPECTED_REPORT_SHA256, policyVersion: RERANK_POLICY_VERSION, replayChecks, replayMismatches: 0, bypassMismatches: 0 }
  // Validate replay against headline numbers stated in the archived report before trusting metrics.
  const check = (label, actual, expected) => { if (actual !== expected) throw new Error('archived baseline metric mismatch ' + label + ': ' + actual + ' != ' + expected) }
  for (const split of SPLITS) {
    const rows = cases.filter((row) => row.split === split)
    const baseline = metricsFor(rows, 'policySelectedIds')
    const recorded = report[split].evaluation.arms.rerankerPolicyV1
    check(split + '.helpfulClean', baseline.helpfulCleanQueries, recorded.outcomes.helpfulClean)
    check(split + '.wrongInjectionQueries', baseline.wrongInjectionQueries, recorded.wrongInjectionQueries)
    check(split + '.cleanZeroOnNoRelevant', baseline.cleanZeroOnNoRelevant, recorded.cleanZeroOnNoRelevant)
    check(split + '.totalSelectedSlots', baseline.totalSelectedSlots, recorded.totalSelectedSlots)
    check(split + '.relevantSlots', baseline.relevantSlots, recorded.relevantSlots)
    check(split + '.wrongSlots', baseline.wrongSlots, recorded.wrongSlots)
    check(split + '.missedRelevant', baseline.missedRelevantQueries, recorded.missedRelevant)
  }
  return { cases, evidence }
}

function evaluateCases(report, options) {
  const { cases, evidence } = buildCases(report)
  const guard = createM3RelevanceGuard({ enabled: true, minDenseCosine: options.minDenseCosine })
  for (const split of SPLITS) {
    const records = report.rawCaptures[split].records
    for (const record of records) {
      const row = cases.find((entry) => entry.split === split && entry.queryId === record.id)
      const policyResult = applyRerankerPolicy(record.rerank.rows, report.profile, { modelKey: record.rerank.modelKey, rerankStatus: record.rerank.status })
      const result = guard.evaluate({ policyResult, candidates: record.rerank.rows })
      row.guardedSelectedIds = [...result.selectedIds]
      row.guardedOutcome = outcomeOf(result.selectedIds, row.expected)
      row.guardAction = result.action
      row.guardReason = result.reason
      row.guardDecision = result.decisions[0] ? {
        itemId: result.decisions[0].itemId,
        action: result.decisions[0].action,
        reason: result.decisions[0].reason,
        evidence: result.decisions[0].evidence,
      } : null
    }
  }
  const baseline = {}
  const guarded = {}
  for (const split of SPLITS) {
    baseline[split] = metricsFor(cases.filter((row) => row.split === split), 'policySelectedIds')
    guarded[split] = metricsFor(cases.filter((row) => row.split === split), 'guardedSelectedIds')
  }
  baseline.combined = metricsFor(cases, 'policySelectedIds')
  guarded.combined = metricsFor(cases, 'guardedSelectedIds')
  const withheld = cases.filter((row) => row.policySelectedIds.length > 0 && row.guardedSelectedIds.length === 0)
  const wrongBefore = cases.filter((row) => row.policyOutcome === 'negativeWrongInjected' || row.policyOutcome === 'missedWithWrong' || row.policyOutcome === 'helpfulWithWrong')
  const wrongAfter = cases.filter((row) => row.guardedOutcome === 'negativeWrongInjected' || row.guardedOutcome === 'missedWithWrong' || row.guardedOutcome === 'helpfulWithWrong')
  const actions = { pass: 0, abstainBelowDenseFloor: 0, abstainPolicyAbstained: 0, bypassDefaultOff: 0 }
  for (let i = 0; i < cases.length; i += 1) actions.bypassDefaultOff += 1
  for (const split of SPLITS) {
    for (const record of report.rawCaptures[split].records) {
      const row = cases.find((entry) => entry.split === split && entry.queryId === record.id)
      if (row.guardAction === 'pass') actions.pass += 1
      else if (row.guardAction === 'abstain' && row.guardReason === 'below-dense-support-floor') actions.abstainBelowDenseFloor += 1
      else if (row.guardAction === 'abstain' && row.guardReason === 'policy-abstained') actions.abstainPolicyAbstained += 1
      else throw new Error('unexpected guard action at ' + split + '/' + record.id + ': ' + row.guardAction + '/' + row.guardReason)
    }
  }
  const accepted = cases.filter((row) => row.policySelectedIds.length > 0 && row.selectedEvidence)
  const correctAccepted = accepted.filter((row) => row.policyOutcome === 'helpfulClean')
  const wrongAccepted = accepted.filter((row) => row.policyOutcome !== 'helpfulClean')
  const minBy = (rows, getter) => rows.reduce((best, row) => best === null || getter(row) < best.value ? { queryId: row.split + '/' + row.queryId, value: round(getter(row), 6) } : best, null)
  const thresholdContext = {
    value: options.minDenseCosine,
    provenance: 'post-hoc development-set prototype threshold; not calibrated, not frozen before seeing sealed and not held-out validated',
    nearestCorrectAcceptedDense: minBy(correctAccepted, (row) => row.selectedEvidence.denseCosine),
    highestWrongAcceptedDense: wrongAccepted.length ? wrongAccepted.map((row) => ({ queryId: row.split + '/' + row.queryId, denseCosine: round(row.selectedEvidence.denseCosine, 6) })) : [],
  }
  const sensitivity = buildSensitivity(report, cases, options.minDenseCosine)
  const tradeoffs = buildTradeoffSweeps(cases, options.minDenseCosine)
  return {
    evaluatorVersion: EVALUATOR_VERSION,
    guardVersion: M3_RELEVANCE_GUARD_VERSION,
    guardSchemaVersion: M3_RELEVANCE_GUARD_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    reportPath: path.relative(ROOT, options.report).split(path.sep).join('/'),
    reportSha256: EXPECTED_REPORT_SHA256,
    evidence,
    developmentDataWarning: 'Both calibration and sealed are development data here. The sealed split was already analyzed previously and the new guard threshold was selected after seeing both splits. All guarded numbers are post-hoc development diagnostics, not an unbiased estimate, calibrated probability or generalization claim.',
    evaluationMode: { guardDefaultOff: true, evaluationEnabledExplicitly: true, writesProduction: false, productionWiring: false, realModelCalled: false, networkUsed: false },
    guardPolicy: { enabledForEvaluation: true, minDenseCosine: options.minDenseCosine },
    baseline,
    guarded,
    deltasCombined: {
      helpfulCleanQueries: guarded.combined.helpfulCleanQueries - baseline.combined.helpfulCleanQueries,
      wrongInjectionQueries: guarded.combined.wrongInjectionQueries - baseline.combined.wrongInjectionQueries,
      relevantSlots: guarded.combined.relevantSlots - baseline.combined.relevantSlots,
      wrongSlots: guarded.combined.wrongSlots - baseline.combined.wrongSlots,
      totalSelectedSlots: guarded.combined.totalSelectedSlots - baseline.combined.totalSelectedSlots,
      negativeCleanZero: guarded.combined.outcomes.negativeCleanZero - baseline.combined.outcomes.negativeCleanZero,
      missedRelevantQueries: guarded.combined.missedRelevantQueries - baseline.combined.missedRelevantQueries,
    },
    changedCases: withheld.map((row) => ({
      split: row.split, queryId: row.queryId, category: row.category, expected: row.expected,
      policySelectedIds: row.policySelectedIds, guardedSelectedIds: row.guardedSelectedIds,
      policyOutcome: row.policyOutcome, guardedOutcome: row.guardedOutcome,
      guardAction: row.guardAction, guardReason: row.guardReason, evidence: row.guardDecision?.evidence ?? null,
    })),
    remainingWrongCases: wrongAfter.map((row) => ({
      split: row.split, queryId: row.queryId, category: row.category, expected: row.expected,
      policySelectedIds: row.policySelectedIds, guardedSelectedIds: row.guardedSelectedIds,
      policyOutcome: row.policyOutcome, guardedOutcome: row.guardedOutcome,
      selectedEvidence: row.selectedEvidence,
    })),
    baselineWrongCases: wrongBefore.map((row) => ({ split: row.split, queryId: row.queryId, policySelectedIds: row.policySelectedIds, policyOutcome: row.policyOutcome })),
    actions,
    thresholdContext,
    denseFloorSensitivity: sensitivity,
    rejectedFeatureTradeoffs: tradeoffs,
    cases,
  }
}

function buildSensitivity(report, cases, defaultThreshold) {
  const thresholds = [0.64, 0.645, 0.65, 0.66, 0.67, 0.675, 0.68, 0.69, 0.70, 0.705, 0.7065, 0.707, 0.71, 0.72, 0.74, 0.7554, 0.76, 0.78, 0.80]
  const all = new Set(thresholds).add(defaultThreshold)
  const sorted = [...all].sort((a, b) => a - b)
  return sorted.map((threshold) => {
    const guard = createM3RelevanceGuard({ enabled: true, minDenseCosine: threshold })
    let selectedCorrect = 0
    let selectedWrong = 0
    const withheldCorrectIds = []
    const caughtWrongIds = []
    for (const split of SPLITS) {
      for (const record of report.rawCaptures[split].records) {
        const row = cases.find((entry) => entry.split === split && entry.queryId === record.id)
        if (row.policySelectedIds.length === 0) continue
        const policyResult = applyRerankerPolicy(record.rerank.rows, report.profile, { modelKey: record.rerank.modelKey, rerankStatus: record.rerank.status })
        const result = guard.evaluate({ policyResult, candidates: record.rerank.rows })
        const selected = result.selectedIds
        const correct = selected.length > 0 && selected.every((id) => row.expected.includes(id))
        if (correct) selectedCorrect += 1
        else if (selected.length > 0) selectedWrong += 1
        if (row.policyOutcome === 'helpfulClean' && selected.length === 0) withheldCorrectIds.push(split + '/' + record.id)
        if (row.policyOutcome !== 'helpfulClean' && selected.length === 0) caughtWrongIds.push(split + '/' + record.id)
      }
    }
    return { minDenseCosine: threshold, isDefault: threshold === defaultThreshold, policySelectedSlots: 48, selectedCorrect, selectedWrong, withheldCorrectCount: withheldCorrectIds.length, caughtWrongCount: caughtWrongIds.length, withheldCorrectIds, caughtWrongIds }
  })
}

function sweep(cases, name, rejectPredicate, values) {
  return {
    name,
    implementedInGuard: false,
    note: 'Exploratory single-feature sweep on already-accepted development selections; not wired and not a recommendation.',
    points: values.map((value) => {
      const selected = cases.filter((row) => row.policySelectedIds.length > 0)
      const rejected = selected.filter((row) => rejectPredicate(row, value))
      return {
        threshold: value,
        rejectedSelectedSlots: rejected.length,
        correctSelectionsLost: rejected.filter((row) => row.policyOutcome === 'helpfulClean').length,
        wrongSelectionsCaught: rejected.filter((row) => row.policyOutcome !== 'helpfulClean').length,
        rejectedIds: rejected.map((row) => row.split + '/' + row.queryId),
      }
    }),
  }
}

function buildTradeoffSweeps(cases, defaultDenseFloor) {
  const accepted = cases.filter((row) => row.policySelectedIds.length > 0 && row.selectedEvidence)
  const out = {}
  out.note = 'These raw-floor/margin/lexical/rank alternatives are NOT implemented. They quantify why HL05 is not cheaply separable; the only implemented guard check is the extra dense floor at the default value.'
  out.defaultDenseFloor = defaultDenseFloor
  out.denseFloor = sweep(cases, 'reject selected top if denseCosine < threshold', (row, v) => row.selectedEvidence.denseCosine < v, [0.65, 0.675, 0.68, 0.69, 0.70, 0.71, 0.72, 0.7554, 0.76, 0.78])
  out.rawFloorClearance = sweep(cases, 'reject selected top if (rawLogit - policy.floorLogit) < threshold', (row, v) => row.selectedEvidence.rawFloorClearance < v, [0.05, 0.10, 0.20, 0.2383, 0.24, 0.30, 0.40, 0.50, 1.0, 2.0])
  out.rawMargin = sweep(cases, 'reject selected top if marginToNext < threshold', (row, v) => row.selectedEvidence.marginToNext !== null && row.selectedEvidence.marginToNext < v, [0.9, 1.0, 1.1, 1.3, 1.5, 1.686, 1.7, 2.0, 2.5, 3.0])
  out.rawLogitUpperBound = sweep(cases, 'reject selected top if rawLogit <= threshold', (row, v) => row.selectedEvidence.rawLogit <= v, [-3, -2, 0, 3.8, 5.4568, 5.5, 6.0, 7.0])
  out.highLexicalOnly = sweep(cases, 'reject selected top if lexicalCoverage >= threshold', (row, v) => row.selectedEvidence.lexicalCoverage >= v, [0.75, 0.78, 0.80, 0.84, 0.8571428571428571, 0.87, 0.94, 0.95])
  out.denseRankDisagreement = sweep(cases, 'reject selected top if raw top is not dense rank 1', (row) => row.selectedEvidence.denseRank !== 1, [true])
  out.postHocLexicalConjunctionNotImplemented = {
    implementedInGuard: false,
    note: 'A conjunction fitted to the one observed HL05 lexical-trap error. It is reported only to show post-hoc separability; it is NOT validation, NOT principled, NOT in the guard module.',
    candidateRule: 'reject selected top if lexicalCoverage >= 0.80 && rawLogit < 6.0',
    rejectedIds: accepted.filter((row) => row.selectedEvidence.lexicalCoverage >= 0.80 && row.selectedEvidence.rawLogit < 6.0).map((row) => row.split + '/' + row.queryId),
    correctSelectionsLost: accepted.filter((row) => row.policyOutcome === 'helpfulClean' && row.selectedEvidence.lexicalCoverage >= 0.80 && row.selectedEvidence.rawLogit < 6.0).length,
    wrongSelectionsCaught: accepted.filter((row) => row.policyOutcome !== 'helpfulClean' && row.selectedEvidence.lexicalCoverage >= 0.80 && row.selectedEvidence.rawLogit < 6.0).length,
    nearbyCorrectBoundaryCases: accepted.filter((row) => row.policyOutcome === 'helpfulClean' && ['sealed/H09', 'sealed/HL03', 'sealed/HL08', 'calibration/L03', 'calibration/L08'].includes(row.split + '/' + row.queryId)).map((row) => ({
      id: row.split + '/' + row.queryId, rawLogit: round(row.selectedEvidence.rawLogit, 4), lexicalCoverage: round(row.selectedEvidence.lexicalCoverage, 4), denseCosine: round(row.selectedEvidence.denseCosine, 4),
    })),
  }
  out.hl05Proximity = {
    note: 'Single-feature rejection that would catch HL05 costs many correct selected slots. Values are counts among the 46 accepted correct selections.',
    rawLogitAtHL05: 5.456816,
    correctAtOrBelowHL05RawLogit: accepted.filter((row) => row.policyOutcome === 'helpfulClean' && row.selectedEvidence.rawLogit <= accepted.find((r) => r.queryId === 'HL05')?.selectedEvidence.rawLogit).length,
    marginAtHL05: 1.685887,
    correctAtOrBelowHL05Margin: accepted.filter((row) => row.policyOutcome === 'helpfulClean' && row.selectedEvidence.marginToNext !== null && row.selectedEvidence.marginToNext <= accepted.find((r) => r.queryId === 'HL05')?.selectedEvidence.marginToNext).length,
    denseAtHL05: 0.755433,
    correctWithinOneHundredthDenseBelowHL05: accepted.filter((row) => row.policyOutcome === 'helpfulClean' && row.selectedEvidence.denseCosine <= accepted.find((r) => r.queryId === 'HL05')?.selectedEvidence.denseCosine).length,
    lexicalAtHL05: 0.857143,
    correctAtOrAboveHL05Lexical: accepted.filter((row) => row.policyOutcome === 'helpfulClean' && row.selectedEvidence.lexicalCoverage >= accepted.find((r) => r.queryId === 'HL05')?.selectedEvidence.lexicalCoverage).length,
  }
  return out
}

function pct(value) {
  return value === null ? 'n/a' : (value * 100).toFixed(2) + '%'
}

function row(label, m) {
  return [
    label.padEnd(17), String(m.helpfulCleanQueries).padStart(3), String(m.missedRelevantQueries).padStart(3), String(m.wrongInjectionQueries).padStart(3),
    String(m.totalSelectedSlots).padStart(3), String(m.relevantSlots).padStart(3), String(m.wrongSlots).padStart(3), pct(m.slotPrecision).padStart(8), pct(m.cleanZeroRateOnNoRelevant).padStart(8),
  ].join(' ')
}

function formatHuman(r) {
  const lines = []
  lines.push('M3 residual-error guard development evaluation (post-hoc; NOT held-out)')
  lines.push('evaluator=' + r.evaluatorVersion + ' guard=' + r.guardVersion + ' policy=' + r.evidence.policyVersion)
  lines.push('report=' + r.reportPath + ' sha256=' + r.reportSha256)
  lines.push('archived policy replay: ' + r.evidence.replayChecks + '/72 match; default-off bypass mismatches=' + r.evidence.bypassMismatches)
  lines.push('guard for this evaluation: enabled=true minDenseCosine=' + r.guardPolicy.minDenseCosine + ' (module default is OFF)')
  lines.push('')
  lines.push('Both splits are development data; sealed was previously analyzed and this threshold is post-hoc. No unbiased/generalization claim.')
  lines.push('')
  lines.push('label             helpful missed wrong selected rel wrong  precision cleanZeroNeg')
  lines.push(row('baseline calib', r.baseline.calibration))
  lines.push(row('guarded  calib', r.guarded.calibration))
  lines.push(row('baseline sealed', r.baseline.sealed))
  lines.push(row('guarded  sealed', r.guarded.sealed))
  lines.push(row('baseline both', r.baseline.combined))
  lines.push(row('guarded  both', r.guarded.combined))
  lines.push('')
  lines.push('outcomes baseline -> guarded (combined): ' + JSON.stringify(r.baseline.combined.outcomes) + ' -> ' + JSON.stringify(r.guarded.combined.outcomes))
  lines.push('delta combined: ' + JSON.stringify(r.deltasCombined))
  lines.push('withheld by guard: ' + r.changedCases.map((c) => c.split + '/' + c.queryId + ' selected=' + c.policySelectedIds.join(',') + ' outcome=' + c.policyOutcome + '->' + c.guardedOutcome + ' reason=' + c.guardReason).join('; '))
  lines.push('remaining wrong: ' + r.remainingWrongCases.map((c) => c.split + '/' + c.queryId + ' selected=' + c.policySelectedIds.join(',') + ' outcome=' + c.guardedOutcome).join('; '))
  lines.push('actions: ' + JSON.stringify(r.actions))
  lines.push('threshold context: min accepted-correct dense=' + JSON.stringify(r.thresholdContext.nearestCorrectAcceptedDense) + '; wrong-accepted dense=' + JSON.stringify(r.thresholdContext.highestWrongAcceptedDense))
  lines.push('')
  lines.push('Dense-floor sensitivity (reject selected if denseCosine < threshold):')
  for (const p of r.denseFloorSensitivity) lines.push('  v=' + String(p.minDenseCosine).padEnd(7) + ' selectedCorrect=' + String(p.selectedCorrect).padStart(2) + ' selectedWrong=' + p.selectedWrong + ' correctLost=' + p.withheldCorrectCount + ' wrongCaught=' + p.caughtWrongCount + ' caught=' + p.caughtWrongIds.join(',') + (p.withheldCorrectIds.length ? ' lost=' + p.withheldCorrectIds.join(',') : ''))
  lines.push('')
  lines.push('Rejected non-dense heuristics (exploratory; NOT implemented):')
  for (const key of ['rawFloorClearance', 'rawMargin', 'rawLogitUpperBound', 'highLexicalOnly']) {
    lines.push('  ' + r.rejectedFeatureTradeoffs[key].name)
    for (const p of r.rejectedFeatureTradeoffs[key].points) lines.push('    t=' + String(p.threshold).padEnd(7) + ' lostCorrect=' + p.correctSelectionsLost + ' caughtWrong=' + p.wrongSelectionsCaught + ' rejected=' + p.rejectedSelectedSlots)
  }
  lines.push('  ' + r.rejectedFeatureTradeoffs.denseRankDisagreement.name + ': ' + r.rejectedFeatureTradeoffs.denseRankDisagreement.points.map((p) => 'lostCorrect=' + p.correctSelectionsLost + ' caughtWrong=' + p.wrongSelectionsCaught + ' rejected=' + p.rejectedIds.join(',')).join(''))
  lines.push('  Post-hoc conjunction NOT implemented: ' + JSON.stringify(r.rejectedFeatureTradeoffs.postHocLexicalConjunctionNotImplemented))
  lines.push('  HL05 proximity: ' + JSON.stringify(r.rejectedFeatureTradeoffs.hl05Proximity))
  lines.push('')
  lines.push('Conclusion: the enabled prototype withholds only ' + r.changedCases.map((c) => c.queryId).join(',') + '; ' + r.remainingWrongCases.map((c) => c.queryId).join(',') + ' remains wrong and is NOT fixed. Default OFF; no production wiring.')
  return lines.join('\n') + '\n'
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write('Usage: node tools/m3-relevance-guard-eval.mjs [--json] [--min-dense 0.7] [--report <path>] [--out <json-path>]\n')
    return
  }
  const buffer = fs.readFileSync(options.report)
  const actualSha = sha256(buffer)
  if (actualSha !== EXPECTED_REPORT_SHA256) throw new Error('archived result report SHA-256 mismatch: ' + actualSha + '; refusing to evaluate an unexpected input')
  const report = JSON.parse(buffer.toString('utf8'))
  const result = evaluateCases(report, options)
  if (options.out) {
    const outPath = path.resolve(process.cwd(), options.out)
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, JSON.stringify(result, null, 2) + '\n', 'utf8')
  }
  process.stdout.write(options.json ? JSON.stringify(result, null, 2) + '\n' : formatHuman(result))
}

try {
  main()
} catch (error) {
  process.stderr.write('M3 guard eval failed: ' + (error && error.message ? error.message : String(error)) + '\n')
  process.exitCode = 1
}
