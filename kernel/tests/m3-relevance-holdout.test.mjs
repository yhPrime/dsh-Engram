import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  HOLDOUT_CORPUS_PATH, HOLDOUT_LABELS_PATH, HOLDOUT_FREEZE_PATH,
  loadFrozenHoldout, loadExperimentalProfile, fitBalancedDenseProfileFromBaseline,
  calibrationInputFromTrace, wilson95, validateHoldoutData, OLD_BASELINE_PATH,
} from '../../tools/m3-relevance-holdout.mjs'
import { scoreSelection, aggregateMode } from '../../tools/m3-embedding-quality-baseline.mjs'
import { resolveRelevancePolicy } from '../../kernel/continuity/relevance-calibration.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const RESULT_PATH = path.resolve(HERE, '../../docs/过程/M3-相关性校准留出-2026-12-19.json')

test('M3HOLD-01 frozen holdout digests, counts and label separation', () => {
  const loaded = loadFrozenHoldout()
  assert.equal(loaded.digests.corpusSha256, 'eeec5ded96959b595ef087abaf9d3408cd62827109dbc544ba413677c7c81572')
  assert.equal(loaded.digests.labelsSha256, 'b4290a8a854f896193c1ae4e652a7b016cd729fe484cc97d20f354e2c0969c47')
  assert.equal(loaded.corpus.items.length, 29)
  assert.equal(loaded.corpus.queries.length, 32)
  assert.equal(loaded.freeze.frozenAt, '2026-12-19T12:03:45.983Z')
  assert.equal(loaded.freeze.relevantPairCount, 23)
  assert.deepEqual(loaded.freeze.labelCounts, { semantic_rewrite: 12, lexical_trap: 11, no_relevant: 4, generic: 5 })
  for (const query of loaded.corpus.queries) {
    assert.deepEqual(Object.keys(query).sort(), ['category', 'id', 'text'])
    assert.equal(Object.hasOwn(query, 'relevant'), false)
  }
  for (const item of loaded.corpus.items) {
    assert.deepEqual(Object.keys(item).sort(), ['id', 'itemKind', 'summary', 'title'])
  }
  assert.equal(Object.keys(loaded.labels.labels).length, 32)
  for (const [id, label] of Object.entries(loaded.labels.labels)) {
    assert.deepEqual(Object.keys(label), ['relevant'])
    assert.ok(Array.isArray(label.relevant))
    if (id.startsWith('P') || id.startsWith('L')) assert.equal(label.relevant.length, 1)
    else assert.equal(label.relevant.length, 0)
  }
  // Validator is pure; a corpus label annotation is rejected even when counts match.
  const leaked = structuredClone(loaded.corpus)
  leaked.queries[0].relevant = ['a01']
  assert.throws(() => validateHoldoutData(leaked, loaded.labels, loaded.freeze), (error) => error.code === 'HOLDOUT_SCHEMA_INVALID')
})

test('M3HOLD-02 tampered corpus or labels bytes are refused before scoring', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m3hold-integrity-'))
  try {
    const tamperedCorpus = path.join(dir, 'corpus.json')
    const tamperedLabels = path.join(dir, 'labels.json')
    const corpusRaw = fs.readFileSync(HOLDOUT_CORPUS_PATH)
    const labelsRaw = fs.readFileSync(HOLDOUT_LABELS_PATH)
    fs.writeFileSync(tamperedCorpus, Buffer.concat([corpusRaw, Buffer.from(' ')]))
    fs.writeFileSync(tamperedLabels, Buffer.concat([labelsRaw, Buffer.from('\n')]))
    assert.throws(() => loadFrozenHoldout({ corpusPath: tamperedCorpus }), (error) => error.code === 'HOLDOUT_DIGEST_MISMATCH' && error.details.file === 'corpus')
    assert.throws(() => loadFrozenHoldout({ labelsPath: tamperedLabels }), (error) => error.code === 'HOLDOUT_DIGEST_MISMATCH' && error.details.file === 'labels')
    assert.equal(fs.readFileSync(HOLDOUT_FREEZE_PATH, 'utf8').includes('SHA-256'), true)
    assert.ok(fs.existsSync(HOLDOUT_LABELS_PATH))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    assert.equal(fs.existsSync(dir), false)
  }
})

test('M3HOLD-03 experimental dense profile is old-baseline-only and refits exactly', () => {
  const checked = loadExperimentalProfile()
  assert.equal(checked.baselineSha256, 'b364af9c9ca0c718a974de92e73aefe248762a844ea4393a2aa4af89db930ab2')
  assert.equal(checked.refitMatches, true)
  assert.equal(checked.profile.training.usesLabels, true)
  assert.equal(checked.profile.training.rowCount, 320)
  assert.equal(checked.profile.training.positiveCount, 14)
  assert.equal(checked.profile.training.negativeCount, 306)
  assert.equal(checked.profile.training.queriesWithGate, 20)
  assert.equal(checked.profile.training.modelKey, 'embeddinggemma-300m|q8-mean-5090578d9565|768')
  assert.match(checked.profile.training.labelsOrigin, /ORIGINAL m3-embedding-quality-corpus/)
  assert.match(checked.profile.training.labelsOrigin, /hold-out labels were NOT used/)
  assert.equal(checked.profile.denseCalibration.modelKey, checked.profile.training.modelKey)
  assert.ok(Number.isFinite(checked.profile.denseCalibration.center))
  assert.ok(Number.isFinite(checked.profile.denseCalibration.scale) && checked.profile.denseCalibration.scale > 0)
  assert.ok(Math.abs(checked.profile.denseCalibration.center - 0.6380780388434378) < 1e-12)
  assert.ok(Math.abs(checked.profile.denseCalibration.scale - 0.01640757286909282) < 1e-12)
  assert.deepEqual(checked.profile.thresholds.rejectProbability, resolveRelevancePolicy().rejectProbability)
  assert.deepEqual(checked.profile.thresholds.acceptProbability, resolveRelevancePolicy().acceptProbability)
  assert.deepEqual(checked.profile.thresholds.strongProbability, resolveRelevancePolicy().strongProbability)
  assert.equal(checked.profile.inSampleOldBaseline.positiveProbability.count, 14)
  assert.equal(checked.profile.inSampleOldBaseline.negativeProbability.count, 306)
  // Pure fit function needs only a baseline object and is deterministic apart from timestamp.
  const baseline = JSON.parse(fs.readFileSync(OLD_BASELINE_PATH, 'utf8'))
  const again = fitBalancedDenseProfileFromBaseline(baseline, { fittedAt: 'deterministic-test' })
  assert.deepEqual(again.denseCalibration, checked.profile.denseCalibration)
  assert.throws(() => fitBalancedDenseProfileFromBaseline({ queries: [] }), (error) => error.code === 'HOLDOUT_PROFILE_FIT_INVALID')
})

test('M3HOLD-04 trace adapter consumes only real gate signals and Wilson interval is explicit', () => {
  const trace = {
    channels: { dense: { status: 'ok', modelKey: 'm|v|3' }, rerank: { status: 'unavailable' } },
    gate: [
      { itemId: 'x1', signals: { denseCosine: 0.7, rerankProb: null, lexicalCoverage: 0.25, lexicalMatchedTerms: ['alpha'], structural: false } },
      { itemId: 'x2', signals: { denseCosine: 0.61, rerankProb: 0.99, lexicalCoverage: 0, lexicalMatchedTerms: [], structural: false } },
    ],
    selected: [{ itemId: 'x1', scores: { fused: 0.03125 } }],
  }
  const adapted = calibrationInputFromTrace(trace)
  assert.equal(adapted.denseModelKey, 'm|v|3')
  assert.equal(adapted.rerankStatus, 'unavailable')
  assert.equal(adapted.candidates.length, 2)
  assert.equal(adapted.candidates[0].signals.fused, 0.03125)
  assert.equal(adapted.candidates[0].signals.rerankProb, null)
  assert.equal(adapted.candidates[1].signals.rerankProb, 0.99)
  assert.equal(adapted.candidates[1].signals.fused, 0)
  assert.deepEqual(calibrationInputFromTrace({ channels: { dense: { status: 'disabled' } } }).candidates, [])
  assert.throws(() => calibrationInputFromTrace({ gate: [{ itemId: 'x', signals: null }] }), (error) => error.code === 'HOLDOUT_TRACE_INVALID')
  const w = wilson95(1, 23)
  assert.deepEqual(w, { successes: 1, total: 23, rate: 0.043478, lower: 0.007716, upper: 0.209916 })
  assert.deepEqual(wilson95(0, 0), { successes: 0, total: 0, rate: null, lower: null, upper: null })
  assert.throws(() => wilson95(2, 1), (error) => error.code === 'HOLDOUT_INVALID_INPUT')
})

test('M3HOLD-05 saved real experiment metrics recompute from raw selected ids and evidence is bounded', () => {
  const result = JSON.parse(fs.readFileSync(RESULT_PATH, 'utf8'))
  const loaded = loadFrozenHoldout()
  assert.equal(result.status, 'completed')
  assert.equal(result.kind, 'm3-relevance-holdout-v1')
  assert.equal(result.holdout.corpusSha256, loaded.digests.corpusSha256)
  assert.equal(result.holdout.labelsSha256, loaded.digests.labelsSha256)
  assert.equal(result.holdout.labelsOnlyUsedForScoring, true)
  assert.equal(result.queries.length, 32)
  assert.equal(result.experimentalProfile.integrity.oldBaselineSha256, 'b364af9c9ca0c718a974de92e73aefe248762a844ea4393a2aa4af89db930ab2')
  assert.equal(result.experimentalProfile.integrity.refitFromEarlierBaselineOnlyMatchesSavedProfile, true)
  assert.deepEqual(result.relevancePolicy, resolveRelevancePolicy())
  assert.deepEqual(result.cleanup.tempDirRemoved, true)
  assert.deepEqual(result.cleanup.withinTempBudget, true)
  assert.equal(result.cleanup.kept, false)
  assert.equal(result.cleanup.redirectedTempEnvRestored, true)
  assert.deepEqual(result.ineligibleSelectionLeaks, [])
  assert.equal(result.assets.modelId, 'embeddinggemma-300m')
  assert.equal(result.assets.modelVersion, 'q8-mean-5090578d9565')
  assert.equal(result.assets.dim, 768)
  assert.equal(result.indexing.state, 'ready')
  assert.equal(result.indexing.lastScan.embedded, 29)
  assert.equal(result.indexing.lastScan.failed, 0)
  assert.equal(result.indexing.lastScan.remaining, 0)
  assert.equal(result.resources.providerCountersBeforeClose.failed, 0)
  assert.equal(result.resources.providerCountersBeforeClose.timeouts, 0)
  assert.equal(result.timings.queryEmbedCalls, 26)
  assert.equal(result.timings.queryEmbedErrors.length, 0)
  const scoringQueries = loaded.corpus.queries.map((query) => ({ ...query, relevant: loaded.labels.labels[query.id].relevant }))
  const picks = {
    oldProduction: (record) => record.retrieval,
    conservativeAbstainDefault: (record) => record.calibration.conservativeAbstainDefault,
    experimentalDenseProfileOnly: (record) => record.calibration.experimentalDenseProfileOnly,
  }
  for (const [mode, pick] of Object.entries(picks)) {
    const byId = {}
    for (const record of result.queries) {
      const entry = pick(record)
      const expectedScore = scoreSelection({ relevant: loaded.labels.labels[record.id].relevant }, entry.selectedIds)
      assert.deepEqual(entry.score, expectedScore, mode + ' score mismatch ' + record.id)
      byId[record.id] = { score: entry.score, status: entry.status }
    }
    assert.deepEqual(result.metrics[mode], aggregateMode(scoringQueries, byId), mode + ' aggregate mismatch')
  }
  // Pinned headline counts for this run; any change to the raw evidence must be deliberate.
  assert.equal(result.metrics.oldProduction.helpfulAt2, 21)
  assert.equal(result.metrics.oldProduction.cleanCorrectAt2, 0)
  assert.equal(result.metrics.oldProduction.wrongInjectionQueries, 26)
  assert.equal(result.metrics.oldProduction.relevantSlots, 21)
  assert.equal(result.metrics.oldProduction.totalSelectedSlots, 52)
  assert.equal(result.metrics.conservativeAbstainDefault.helpfulAt2, 0)
  assert.equal(result.metrics.conservativeAbstainDefault.wrongInjectionQueries, 0)
  assert.equal(result.metrics.experimentalDenseProfileOnly.helpfulAt2, 1)
  assert.equal(result.metrics.experimentalDenseProfileOnly.wrongInjectionQueries, 0)
  assert.equal(result.metrics.experimentalDenseProfileOnly.relevantSlots, 1)
  assert.deepEqual(result.queries.filter((record) => record.calibration.experimentalDenseProfileOnly.selectedIds.length > 0).map((record) => [record.id, ...record.calibration.experimentalDenseProfileOnly.selectedIds]), [['P01', 'a01']])
  assert.equal(result.metrics.oldProduction.byCategory.semantic_rewrite.helpfulAt2, 11)
  assert.equal(result.metrics.oldProduction.byCategory.lexical_trap.helpfulAt2, 10)
  assert.equal(result.metrics.oldProduction.byCategory.no_relevant.wrongInjectionQueries, 4)
  assert.equal(result.metrics.oldProduction.byCategory.generic.cleanZeroOnNoRelevant, 5)
  assert.equal(result.analysis.candidatePool.relevantQueriesWithTargetInGate, 22)
  assert.equal(result.analysis.experimentalProfileProbabilitiesOnHoldout.positive.count, 22)
  assert.equal(result.analysis.experimentalProfileProbabilitiesOnHoldout.negative.count, 393)
  const finalQueries = result.queries.filter((record) => record.calibration.experimentalDenseProfileOnly.decisions.length > 0)
  assert.equal(finalQueries.length, 26)
  const diag = result.diagnostics.unthresholdedDenseGreedyPoolTop2.metrics
  assert.equal(diag.helpfulAt2, 22)
  assert.equal(diag.cleanCorrectAt2, 0)
  assert.equal(diag.wrongInjectionQueries, 26)
  assert.match(result.limitations.join(' '), /No real reranker exists/)
  assert.match(result.diagnostics.unthresholdedDenseGreedyPoolTop2.warning, /DIAGNOSTIC ONLY/)
})
