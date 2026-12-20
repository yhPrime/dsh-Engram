// Pure/offline self-tests for the reranker stage-3 frozen dataset integrity and scoring helpers.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import { RERANK_POLICY_VERSION, applyRerankerPolicy, validateRerankPolicy } from '../continuity/relevance-reranker-policy.js'
import { HS_RERANK_MODEL_KEY, HS_RERANK_REVISION, passageTextFromItem, semanticTextForQuery, sigmoid } from '../../tools/m3-reranker-stage3-engine.mjs'
import { loadFrozenCorpus, loadFrozenLabels, STAGE3_FREEZE_PATH } from '../../tools/m3-reranker-stage3-capture.mjs'
import { wilson95, scoreIds, evaluateArms, summarizeRawDiagnostics, aggregateRows, summarizeNumbers, STAGE3_CATEGORIES } from '../../tools/m3-reranker-stage3-eval.mjs'
const HERE = path.dirname(fileURLToPath(import.meta.url))
const EXPECTED = { calibration: { corpus: 'ea4d6673a4d4cc9c6b0792c17fa3ec23ab2c198ae588aef2fc858e98eeb8f263', labels: '1139731d6afab1c3b268c2f611ce40f8eef82b1f2cd58ad2e4703a70a815d21f' }, sealed: { corpus: '720da3b9db3ca8c77ad6d1093f576d8b48d1c8dc95c09c45433a51b895faa38a', labels: 'ba2e30b191b61287158ff2824f160e7611d7af04ef9eb70170d6c1dbc753b7b0' } }
test('RR3-01 frozen calibration and sealed sets match preregistered digests and are label-free', () => {
  for (const split of ['calibration', 'sealed']) {
    const d = loadFrozenCorpus(split)
    assert.equal(d.corpus.items.length, 40); assert.equal(d.corpus.queries.length, 36); assert.equal(d.freeze.corpusSha256, EXPECTED[split].corpus); assert.equal(d.freeze.labelsSha256, EXPECTED[split].labels)
    assert.equal(d.freeze.frozenAt, '2026-12-20T01:52:32.128Z'); assert.equal(d.freeze.positiveQueryCount, 26); assert.equal(d.freeze.relevantPairCount, 26)
    for (const q of d.corpus.queries) { assert.ok(STAGE3_CATEGORIES.includes(q.category)); for (const forbidden of ['relevant','label','labels','answer','expected']) assert.equal(forbidden in q, false) }
    const counts = {}; for (const q of d.corpus.queries) counts[q.category] = (counts[q.category] || 0) + 1; assert.deepEqual(counts, d.freeze.categoryCounts)
    const l = loadFrozenLabels(split); assert.equal(l.source.sha256, EXPECTED[split].labels); for (const q of d.corpus.queries) assert.ok(Array.isArray(l.labels.labels[q.id].relevant))
    let positives = 0; for (const q of d.corpus.queries) { const r = l.labels.labels[q.id].relevant; if (r.length) { positives += 1; assert.equal(r.length, 1); assert.ok(d.corpus.items.some((it) => it.id === r[0])) } } assert.equal(positives, 26)
  }
})
test('RR3-02 frozen byte digest checks reject tampered corpus or labels', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-rr3-freeze-test-'))
  try {
    fs.mkdirSync(path.join(tmp, 'tools')); const base = path.resolve(HERE, '../../tools'); const freeze = JSON.parse(fs.readFileSync(STAGE3_FREEZE_PATH, 'utf8')); const m = freeze.sets.calibration
    for (const key of ['corpusPath', 'labelsPath']) fs.copyFileSync(path.resolve(base, path.basename(m[key])), path.join(tmp, 'tools', path.basename(m[key])))
    const fp = path.join(tmp, 'tools', 'freeze.json'); fs.writeFileSync(fp, JSON.stringify(freeze))
    assert.equal(loadFrozenCorpus('calibration', { freezePath: fp, rootDir: tmp }).freeze.corpusSha256, EXPECTED.calibration.corpus)
    fs.appendFileSync(path.join(tmp, 'tools', path.basename(m.labelsPath)), ' ')
    assert.throws(() => loadFrozenLabels('calibration', { freezePath: fp, rootDir: tmp }), /FROZEN_LABELS_DIGEST_MISMATCH/)
    fs.appendFileSync(path.join(tmp, 'tools', path.basename(m.corpusPath)), ' ')
    assert.throws(() => loadFrozenCorpus('calibration', { freezePath: fp, rootDir: tmp }), /FROZEN_CORPUS_DIGEST_MISMATCH/)
    assert.throws(() => loadFrozenCorpus('nope'), /unknown split/)
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})
test('RR3-03 approved model key is revision-pinned and passage/query adapters mirror production', () => {
  assert.equal(HS_RERANK_REVISION, '6bc7caf42bfcd5873ed76309cd0785cb1f550f51'); assert.equal(HS_RERANK_MODEL_KEY, 'hindsight-ai/hs-rerank-1|6bc7caf42bfcd5873ed76309cd0785cb1f550f51|onnx-raw-logit')
  assert.equal(passageTextFromItem({ title: 'T', summary: 'S', statement: 'D', text: 'X' }), 'T\nS\nD\nX'); assert.equal(passageTextFromItem({ title: 'T', summary: ' ', text: null }), 'T'); assert.equal(Array.from(passageTextFromItem({ title: '标', summary: '答'.repeat(700) })).length, 500)
  assert.equal(semanticTextForQuery('  拍照 报名  怎么办？ '), '拍照 报名 怎么办? 处理当前工作'); const longSemantic = semanticTextForQuery('长'.repeat(500)); assert.equal(Array.from(longSemantic).length, 87); assert.ok(longSemantic.endsWith(' 处理当前工作'))
  assert.equal(sigmoid(0), 0.5); assert.ok(sigmoid(6) > .99 && sigmoid(-10) < 1e-4)
})
test('RR3-04 Wilson intervals, numeric summary and scoreIds are deterministic', () => {
  const w = wilson95(21, 23); assert.equal(w.lower, .732036); assert.equal(w.upper, .975821); assert.equal(wilson95(0, 0).rate, 0); assert.equal(wilson95(0, 10).lower, 0); assert.ok(wilson95(0, 10).upper > .25 && wilson95(0, 10).upper < .35); assert.throws(() => wilson95(11, 10))
  assert.deepEqual(summarizeNumbers([3, 1, 2, 4]), { count: 4, min: 1, p25: 1, median: 2, p75: 3, p95: 4, max: 4, mean: 2.5 }); assert.equal(summarizeNumbers([]).count, 0)
  assert.deepEqual(scoreIds(['a'], ['a', 'b']), { selectedIds: ['a','b'], selectedCount: 2, relevantSelected: ['a'], wrongSelected: ['b'], firstRelevantRank: 1, reciprocalRank: 1, hitAt1: true, hitAt2: true, wrongInjection: true, cleanZero: false })
  const second = scoreIds(['a'], ['b', 'a']); assert.equal(second.hitAt1, false); assert.equal(second.hitAt2, true); assert.equal(second.reciprocalRank, 0.5); assert.equal(scoreIds([], []).cleanZero, true)
})
const LABELS = { labels: { q1: { relevant: ['a'] }, q2: { relevant: ['a'] }, q3: { relevant: [] }, q4: { relevant: [] } } }
const PROFILE = Object.freeze({ schemaVersion: 1, policyVersion: RERANK_POLICY_VERSION, profileId: 'rr3-fixture-not-real', modelKey: HS_RERANK_MODEL_KEY, scoreSpace: 'raw-logit', maxSelected: 1, floorLogit: 1, minMargin: 0.5 })
function mockCapture() {
  return { records: [
    { id: 'q1', category: 'semantic_rewrite', baseline: { status: 'selected', selectedIds: ['trap'] }, native: { status: 'selected', selectedIds: ['a'] }, rerank: { status: 'ok', rows: [{ itemId: 'a', rawLogit: 5, denseCosine: .8 }, { itemId: 'trap', rawLogit: -2, denseCosine: .7 }] } },
    { id: 'q2', category: 'lexical_trap', baseline: { status: 'selected', selectedIds: ['a', 'trap'] }, native: { status: 'selected', selectedIds: ['a'] }, rerank: { status: 'ok', rows: [{ itemId: 'a', rawLogit: 2, denseCosine: .6 }, { itemId: 'trap', rawLogit: 1.8, denseCosine: .8 }] } },
    { id: 'q3', category: 'no_relevant', baseline: { status: 'selected', selectedIds: ['a'] }, native: { status: 'selected', selectedIds: [] }, rerank: { status: 'ok', rows: [{ itemId: 'a', rawLogit: 0, denseCosine: .7 }, { itemId: 'n', rawLogit: -3, denseCosine: .5 }] } },
    { id: 'q4', category: 'generic', baseline: { status: 'selected', selectedIds: ['n'] }, native: { status: 'selected', selectedIds: [] }, rerank: { status: 'degraded', rows: [] } }
  ] }
}
test('RR3-05 evaluateArms scores old/new policy arms separately and records wrong injections honestly', () => {
  const result = evaluateArms(mockCapture(), LABELS, PROFILE); assert.equal(result.perQuery.length, 4)
  const old = result.arms.currentProductionHybrid; assert.equal(old.helpfulAt2, 1); assert.equal(old.cleanCorrectAt2, 0); assert.equal(old.wrongInjectionQueries, 4); assert.equal(old.totalSelectedSlots, 5); assert.equal(old.relevantSlots, 1); assert.equal(Object.keys(old.outcomes).length, 6); assert.deepEqual(old.outcomes, { helpfulClean: 0, helpfulWithWrong: 1, missedCleanZero: 0, missedWithWrong: 1, negativeCleanZero: 0, negativeWrongInjected: 2 })
  const native = result.arms.productionNativeRerankerAdapter; assert.equal(native.helpfulAt2, 2); assert.equal(native.cleanCorrectAt2, 2); assert.equal(native.wrongInjectionQueries, 0); assert.equal(native.cleanZeroOnNoRelevant, 2); assert.equal(native.mrrAt2, 1)
  const policy = result.arms.rerankerPolicyV1; assert.equal(policy.queryCount, 4); assert.equal(policy.helpfulAt2, 1); assert.equal(policy.cleanCorrectAt2, 1); assert.equal(policy.wrongInjectionQueries, 0); assert.equal(policy.cleanZeroOnNoRelevant, 2); assert.equal(policy.mrrAt2, .5); assert.equal(policy.totalSelectedSlots, 1); assert.deepEqual(policy.statusCounts, { selected: 1, abstained: 3 })
  assert.equal(result.perQuery[1].rerankerPolicyV1.decisions.find((d) => d.itemId === 'a').reason, 'ambiguous-margin'); assert.equal(result.perQuery[1].rerankerPolicyV1.decisions.find((d) => d.itemId === 'trap').reason, 'top-not-accepted'); assert.equal(result.perQuery[2].rerankerPolicyV1.decisions.find((d) => d.itemId === 'a').reason, 'below-floor-logit'); assert.equal(result.perQuery[3].rerankerPolicyV1.context.reason, 'reranker-not-ok')
  assert.throws(() => evaluateArms(mockCapture(), LABELS, { ...PROFILE, modelKey: 'other-model|rev|onnx-raw-logit' }), /modelKey/)
  assert.throws(() => evaluateArms(mockCapture(), { labels: {} }, PROFILE), /missing labels/)
  const by = policy.byCategory; assert.equal(by.semantic_rewrite.helpfulAt2, 1); assert.equal(by.lexical_trap.helpfulAt2, 0); assert.equal(by.no_relevant.cleanZeroOnNoRelevant, 1); assert.equal(by.generic.cleanZeroOnNoRelevant, 1)
})
test('RR3-06 raw diagnostics are descriptive only and reject nothing as a policy', () => {
  const d = summarizeRawDiagnostics(mockCapture(), LABELS, PROFILE)
  assert.equal(d.labelledCandidates.positiveRows, 2); assert.equal(d.labelledCandidates.negativeRows, 4); assert.equal(d.labelledCandidates.rawPositiveLogit.min, 2); assert.equal(d.labelledCandidates.rawPositiveLogit.max, 5)
  assert.equal(d.gateCoverage.positiveQueries, 2); assert.equal(d.gateCoverage.targetInGate, 2); assert.equal(d.gateCoverage.gateCandidateRows, 6); assert.equal(d.gateCoverage.queriesWithGateCandidates, 3)
  assert.equal(d.diagnosticRawArgmaxTop1.helpfulAt2, 2); assert.equal(d.diagnosticRawArgmaxTop1.wrongInjectionQueries, 1); assert.equal(d.diagnosticRawArgmaxTop1.slotPrecision, 0.666667); assert.equal(d.diagnosticRawArgmaxTop1.totalSelectedSlots, 3); assert.equal(d.diagnosticRawGreedyTop2.totalSelectedSlots, 6); assert.match(d.note, /never used as candidate fixes/i)
  assert.equal(aggregateRows([]).queryCount, 0)
})
test('RR3-07 real captured files (when present) are read-only evidence with expected shape', (t) => {
  const root = 'D:/DSH-data/tmp/dsh-m3-rerank-stage3-20261220-0940/logs'; const file = path.join(root, 'calibration-capture.json')
  if (!fs.existsSync(file)) { t.skip('real calibration capture not yet available'); return }
  const c = JSON.parse(fs.readFileSync(file, 'utf8')); assert.equal(c.split, 'calibration'); assert.equal(c.status, 'completed'); assert.equal(c.records.length, 36); assert.equal(c.cleanup.isolatedRootRemoved, true); assert.equal(c.cleanup.tempEnvRestored, true)
  assert.equal(c.labelUsage.includes('labels are not read here'), true); for (const q of c.records) { assert.equal(Array.isArray(q.rerank.rows), true); for (const r of q.rerank.rows) assert.equal(typeof r.rawLogit, 'number'); assert.ok(q.native.trace); assert.ok(q.baseline.trace) }
})
const fileSha256 = (p) => createHash('sha256').update(fs.readFileSync(p)).digest('hex')
test('RR3-08 original policy-freeze manifest is preserved; audited erratum/correction bind profile, selector and captures', (t) => {
  const tools = path.resolve(HERE, '../../tools')
  const origPath = path.join(tools, 'm3-reranker-stage3.policy-freeze.json')
  const errPath = path.join(tools, 'm3-reranker-stage3.policy-freeze.erratum.json')
  const correctedPath = path.join(tools, 'm3-reranker-stage3.policy-freeze.corrected.json')
  const profilePath = path.join(tools, 'm3-reranker-stage3.profile.json')
  const selectorPath = path.join(tools, 'm3-reranker-stage3-select.mjs')
  const origBytes = fs.readFileSync(origPath)
  const orig = JSON.parse(origBytes.toString('utf8'))
  const err = JSON.parse(fs.readFileSync(errPath, 'utf8'))
  const corrected = JSON.parse(fs.readFileSync(correctedPath, 'utf8'))
  assert.equal(fileSha256(origPath), 'f44403080c9b8b47f3dfc86c1df985450353093b397180341370edb5c26506f0')
  assert.equal(origBytes.length, 1651)
  assert.equal(orig.calibrationCapture.sha256.length, 65)
  assert.equal(orig.calibrationCapture.sha256, err.originalManifest.calibrationCaptureSha256AsRecorded)
  assert.equal(err.sha256, err.originalManifest.sha256)
  assert.equal(origBytes.length, err.bytes)
  assert.equal(fileSha256(errPath), '2ca51c4fce0231acfb1d7df3741c70cd5d4f6d897da19e0435f25d117e040a6f')
  assert.equal(fileSha256(correctedPath), err.correction.manifestSha256)
  assert.equal(corrected.calibrationCapture.sha256, err.correction.correctedValue)
  assert.equal(corrected.calibrationCapture.sha256.length, 64)
  assert.match(corrected.calibrationCapture.sha256, /^[0-9a-f]{64}$/)
  const { erratum, ...withoutErratum } = corrected
  assert.equal(erratum.erratumPath, 'tools/m3-reranker-stage3.policy-freeze.erratum.json')
  assert.equal(erratum.originalManifestSha256, err.sha256)
  const expected = structuredClone(orig); expected.calibrationCapture.sha256 = err.correction.correctedValue
  assert.deepStrictEqual(withoutErratum, expected)
  assert.equal(fileSha256(profilePath), err.originalManifest.profileSha256)
  assert.equal(fileSha256(selectorPath), err.originalManifest.selectorSha256)
  assert.equal(err.evidence.profileOrCaptureModified, false)
  assert.equal(err.evidence.originalFreezeMtimePrecedesSealedCapture, true)
  const root = 'D:/DSH-data/tmp/dsh-m3-rerank-stage3-20261220-0940/logs'
  const calibrationFile = path.join(root, 'calibration-capture.json'); const sealedFile = path.join(root, 'sealed-capture.json')
  if (!fs.existsSync(calibrationFile) || !fs.existsSync(sealedFile)) { t.skip('raw scratch captures were cleaned after evidence was embedded in final JSON'); return }
  assert.equal(fileSha256(calibrationFile), corrected.calibrationCapture.sha256)
  assert.equal(fileSha256(sealedFile), err.evidence.sealedCapture.sha256)
  const calibration = JSON.parse(fs.readFileSync(calibrationFile, 'utf8')); const sealed = JSON.parse(fs.readFileSync(sealedFile, 'utf8'))
  assert.ok(Date.parse(calibration.createdAt) < Date.parse(sealed.createdAt))
  assert.ok(Date.parse(err.recordedAt) > Date.parse(sealed.createdAt))
})
test('RR3-09 final real report is bound to the frozen policy and reproduces policy selections without refitting', () => {
  const finalPath = path.resolve(HERE, '../../docs/过程/M3-reranker-stage3-真实结果-2026-12-20.json')
  const report = JSON.parse(fs.readFileSync(finalPath, 'utf8'))
  assert.equal(report.schemaVersion, 1); assert.equal(report.kind, 'm3-reranker-stage3-real-result'); assert.equal(report.noSealedRefit, true)
  const tools = path.resolve(HERE, '../../tools')
  assert.equal(report.policyFreeze.path, 'tools/m3-reranker-stage3.policy-freeze.corrected.json')
  assert.equal(report.policyFreeze.sha256, fileSha256(path.join(tools, 'm3-reranker-stage3.policy-freeze.corrected.json')))
  assert.equal(report.policyFreeze.originalManifest.sha256, fileSha256(path.join(tools, 'm3-reranker-stage3.policy-freeze.json')))
  assert.equal(report.policyFreeze.originalManifest.defect.includes('65-character'), true)
  assert.equal(report.policyFreeze.erratum.sha256, fileSha256(path.join(tools, 'm3-reranker-stage3.policy-freeze.erratum.json')))
  assert.equal(report.policyFreeze.profileSha256, fileSha256(path.join(tools, 'm3-reranker-stage3.profile.json')))
  assert.equal(report.policyFreeze.selectorSha256, fileSha256(path.join(tools, 'm3-reranker-stage3-select.mjs')))
  assert.equal(report.policyFreeze.profileSha256, 'a1b69b844466cb222e3b1598331dfa01adbaf0de90adeabc2127dbd25e5441af')
  const profile = validateRerankPolicy(report.profile)
  assert.equal(profile.profileId, 'm3-reranker-stage3-v1-calibration-selected'); assert.equal(profile.maxSelected, 1); assert.equal(profile.floorLogit, -4.85); assert.equal(profile.minMargin, 0.85); assert.equal(profile.scoreSpace, 'raw-logit'); assert.equal(profile.modelKey, HS_RERANK_MODEL_KEY)
  assert.ok(Date.parse(report.evaluatedOnceAt) >= Date.parse(report.frozenPolicyAt))
  const expectedDigests = { calibration: 'a28f6a8589a2000a4549413cb7bb47a3c59b18077b94225d26f25b18c1a8b91e', sealed: 'c3aeb8c766ea01c3927e1ba9e15f144cefa6c355abd3ae7f3b8982634e818739' }
  for (const split of ['calibration', 'sealed']) {
    assert.equal(report.artifacts[split].captureSha256, expectedDigests[split])
    assert.equal(report.artifacts[split].cleanup.isolatedRootRemoved, true); assert.equal(report.artifacts[split].cleanup.tempEnvRestored, true)
    const capture = report.rawCaptures[split]; assert.equal(capture.records.length, 36); assert.equal(capture.status, 'completed'); assert.equal(capture.split, split)
    for (const row of report.sealed.evaluation.perQuery.filter((q) => split === 'sealed')) {
      const rec = capture.records.find((x) => x.id === row.queryId); const replay = applyRerankerPolicy(rec.rerank.rows, profile, { modelKey: HS_RERANK_MODEL_KEY, rerankStatus: rec.rerank.status })
      assert.deepStrictEqual(row.rerankerPolicyV1.selectedIds, replay.selectedIds); assert.equal(row.queryId, rec.id)
    }
  }
  const cal = report.calibration.evaluation.arms; const sealed = report.sealed.evaluation.arms
  const expect = { currentProductionHybrid: [19, 23, 0, 31, 62, 23, 39], productionNativeRerankerAdapter: [19, 20, 12, 8, 28, 20, 8], rerankerPolicyV1: [23, 23, 23, 0, 23, 23, 0] }
  for (const [name, [h1, h2, clean, wrong, slots, rel, wrongSlots]] of Object.entries(expect)) { const a = cal[name]; assert.equal(a.helpfulAt1, h1, 'cal ' + name + ' helpfulAt1'); assert.equal(a.helpfulAt2, h2); assert.equal(a.cleanCorrectAt2, clean); assert.equal(a.wrongInjectionQueries, wrong); assert.equal(a.totalSelectedSlots, slots); assert.equal(a.relevantSlots, rel); assert.equal(a.wrongSlots, wrongSlots) }
  const old = sealed.currentProductionHybrid; assert.equal(old.helpfulAt1, 18); assert.equal(old.helpfulAt2, 26); assert.equal(old.cleanCorrectAt2, 0); assert.equal(old.wrongInjectionQueries, 33); assert.equal(old.totalSelectedSlots, 66); assert.equal(old.relevantSlots, 26); assert.equal(old.wrongSlots, 40); assert.equal(old.slotPrecision, 0.393939); assert.equal(old.cleanZeroOnNoRelevant, 3); assert.equal(old.mrrAt2, 0.846154)
  const native = sealed.productionNativeRerankerAdapter; assert.equal(native.helpfulAt1, 18); assert.equal(native.helpfulAt2, 22); assert.equal(native.cleanCorrectAt2, 14); assert.equal(native.wrongInjectionQueries, 8); assert.equal(native.totalSelectedSlots, 30); assert.equal(native.relevantSlots, 22); assert.equal(native.wrongSlots, 8); assert.equal(native.slotPrecision, 0.733333); assert.equal(native.cleanZeroOnNoRelevant, 10); assert.equal(native.byCategory.multilingual.helpfulAt2, 0); assert.equal(native.byCategory.lexical_trap.wrongInjectionQueries, 8)
  const policy = sealed.rerankerPolicyV1; assert.equal(policy.helpfulAt1, 23); assert.equal(policy.helpfulAt2, 23); assert.equal(policy.cleanCorrectAt2, 23); assert.equal(policy.wrongInjectionQueries, 2); assert.equal(policy.totalSelectedSlots, 25); assert.equal(policy.relevantSlots, 23); assert.equal(policy.wrongSlots, 2); assert.equal(policy.slotPrecision, 0.92); assert.equal(policy.cleanZeroOnNoRelevant, 9); assert.equal(policy.mrrAt2, 0.884615)
  assert.deepEqual(policy.outcomes, { helpfulClean: 23, helpfulWithWrong: 0, missedCleanZero: 2, missedWithWrong: 1, negativeCleanZero: 9, negativeWrongInjected: 1 })
  assert.equal(policy.byCategory.lexical_trap.helpfulAt2, 6); assert.equal(policy.byCategory.lexical_trap.wrongInjectionQueries, 1); assert.equal(policy.byCategory.no_relevant.cleanZeroOnNoRelevant, 4); assert.equal(policy.byCategory.multilingual.helpfulAt2, 3)
  for (const id of ['HL01', 'HL05', 'HM02', 'HN05']) { const q = report.sealed.evaluation.perQuery.find((x) => x.queryId === id); assert.ok(q) }
  assert.deepStrictEqual(report.sealed.evaluation.perQuery.find((x) => x.queryId === 'HL01').rerankerPolicyV1.selectedIds, [])
  assert.deepStrictEqual(report.sealed.evaluation.perQuery.find((x) => x.queryId === 'HL05').rerankerPolicyV1.selectedIds, ['ht05'])
  assert.deepStrictEqual(report.sealed.evaluation.perQuery.find((x) => x.queryId === 'HM02').rerankerPolicyV1.selectedIds, [])
  assert.deepStrictEqual(report.sealed.evaluation.perQuery.find((x) => x.queryId === 'HN05').rerankerPolicyV1.selectedIds, ['h20'])
})
