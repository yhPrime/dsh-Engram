#!/usr/bin/env node
/**
 * P3 评测工具测试：全部用合成夹具与系统临时目录；不读取真实 .exp、不调用模型/网络。
 * 运行：node kernel/tests/p3-governance-eval.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  classifyUsageRow, buildItemIndex, evaluateInjectionOperational, evaluateInjectionQuality,
  evaluateSupply, summarizeUsageCosts, summarizeLlmLedger, evaluateSwitchGate, evaluateGovernance,
  readUsageRows, readLlmLedgerRows, renderMarkdown, parseCliArgs, main,
} from '../../tools/governance-eval.mjs'
import { buildExperienceGovernance, buildAtomGovernance } from '../../kernel/memory-governance.js'
import {
  buildGovernanceBenchmarkFixture, runGovernanceBenchmark, BENCHMARK_NOW_MS, BENCHMARK_NOW_ISO, WS_ALPHA, WS_BETA,
} from '../../eval/p3/governance-benchmark.mjs'

const NOW_ISO = '2026-12-15T06:00:00.000Z'
const NOW_MS = Date.parse(NOW_ISO)
const TMP_DIRS = []
function tmpDir(prefix = 'p3-governance-eval-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  TMP_DIRS.push(dir)
  return dir
}
function near(actual, expected, eps = 1e-3) {
  assert.equal(typeof actual, 'number', 'expected numeric, got ' + actual)
  assert.ok(Math.abs(actual - expected) <= eps, 'expected ' + expected + ' ± ' + eps + ', got ' + actual)
}
function hashTree(dir) {
  const out = {}
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const full = path.join(d, name)
      const st = fs.statSync(full)
      if (st.isDirectory()) { out[path.relative(dir, full) + '/'] = 'dir'; walk(full) }
      else {
        const data = fs.readFileSync(full)
        out[path.relative(dir, full)] = crypto.createHash('sha256').update(data).digest('hex') + ':' + data.length + ':' + st.mtimeMs
      }
    }
  }
  walk(dir)
  return out
}
function capsys() {
  const stdout = []; const stderr = []
  return { stdout, stderr, io: { stdout: { write: (s) => stdout.push(String(s)) }, stderr: { write: (s) => stderr.push(String(s)) } } }
}

const tests = []
function test(name, fn) { tests.push({ name, fn }) }

/* ------------------------------------------------------------------ */
/* 1) B 纯函数：precision@k / 误注入 / 重复 / 作废泄漏 / 空注入           */
/* ------------------------------------------------------------------ */
test('纯函数：precision@k、误注入率、重复注入、作废泄漏、空注入、shadow 仅警示', () => {
  const experiences = [
    { id: 'a' }, { id: 'b' }, { id: 'x' },
    { id: 'old', superseded_by: 'b' }, { id: 'gone', deleted_at: '2026-12-10T00:00:00.000Z' },
  ]
  const items = buildItemIndex(experiences, [], NOW_MS)
  const rows = [
    { at: '2026-12-14T01:00:00.000Z', tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's1', turn: 1, ids: ['a', 'b', 'x'], memoryIds: [], skipped: null, chars: 30 },
    { at: '2026-12-14T01:01:00.000Z', tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's1', turn: 2, ids: ['a', 'old', 'gone'], memoryIds: [], skipped: null, chars: 30 },
    { at: '2026-12-14T01:02:00.000Z', tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's2', turn: 1, ids: [], memoryIds: [], skipped: null, chars: 0 },
    { at: '2026-12-14T01:03:00.000Z', tool: 'passive-recall', event: 'shadow', mode: 'shadow', sessionId: 's3', turn: 1, ids: ['old', 'a'], memoryIds: [], skipped: null, chars: 20 },
    { at: '2026-12-14T01:04:00.000Z', tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's4', turn: 1, ids: ['old'], memoryIds: [], skipped: 'low-score', chars: 10 },
  ]
  assert.equal(classifyUsageRow(rows[0]), 'inject')
  assert.equal(classifyUsageRow(rows[3]), 'shadow')
  assert.equal(classifyUsageRow(rows[4]), 'inject-skipped')
  const labels = {
    version: 1, k: 2,
    labels: [
      { id: 'L1', sessionId: 's1', at: rows[0].at, turn: 1, relevantIds: ['a', 'b'] },
      { id: 'L2', sessionId: 's1', at: rows[1].at, turn: 2, relevantIds: ['a'] },
    ],
  }
  const q = evaluateInjectionQuality(rows, labels, { items, k: 2, nowMs: NOW_MS })
  assert.equal(q.status, 'ok')
  assert.equal(q.metrics.matchedLabels, 2)
  assert.equal(q.metrics.labeledInjections, 2)
  assert.equal(q.metrics.unlabeledInjections, 1)
  assert.equal(q.metrics.labeledItems, 6)
  // 真值相关性：r1 a/b 相关 x 无关；r2 a 相关 old/gone 作废强制无关 → 3/6 = 0.5
  near(q.metrics.precision, 0.5)
  near(q.metrics.misInjectionRate, 0.5)
  // precision@2：r1 [a,b] 2/2；r2 [a,old] 1/2 → micro 3/4=0.75；macro (1 + .5)/2=.75
  near(q.metrics.precisionAtK, 0.75)
  near(q.metrics.precisionAtKMacro, 0.75)
  assert.equal(q.metrics.labeledTopKItems, 4)
  assert.equal(q.metrics.relevantTopK, 3)
  // 作废泄漏只计作废项 old(superseded)+gone(deleted)=2；shadow/skipped 的 old 不计入实注泄漏
  assert.equal(q.metrics.obsoleteLeakCount, 2)
  near(q.metrics.obsoleteLeakRate, 2 / 6)
  const op = q.operational
  assert.equal(op.effectiveInjections, 3)
  assert.equal(op.injectedItems, 6)
  assert.equal(op.emptyInjections, 1)
  near(op.emptyRate, 1 / 3)
  // 同 session s1 的 a 第二次出现 = 1 次重复；r2 old/gone 不算重复
  assert.equal(op.duplicateOccurrences, 1)
  near(op.duplicateRate, 1 / 6)
  assert.equal(op.obsoleteLeakCount, 2)
  assert.equal(op.shadow.obsoleteLeakCount, 1)
  assert.equal(op.counts.shadow, 1)
  assert.equal(op.counts.injectSkipped, 1)
  assert.ok(op.shadow.warnings.length > 0)
  // 不传 items 时仍能按标签计算，但无法识别条目生命周期
  const noItems = evaluateInjectionOperational(rows, { items: new Map(), labels: null, nowMs: NOW_MS })
  assert.equal(noItems.obsoleteLeakCount, 0)
  assert.equal(noItems.effectiveInjections, 3)
})

/* ------------------------------------------------------------------ */
/* 2) B 无标签：n/a no-labels，不能用自评或运营统计冒充相关性              */
/* ------------------------------------------------------------------ */
test('无标签/无命中标签：相关性返回 n/a 与明确 reason，不伪造 precision', () => {
  const rows = [
    { at: NOW_ISO, tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's', turn: 1, ids: ['a'], scores: [0.99], similarities: [0.99], memoryIds: [], skipped: null, chars: 10 },
  ]
  const items = buildItemIndex([{ id: 'a' }], [], NOW_MS)
  const q = evaluateInjectionQuality(rows, null, { items, nowMs: NOW_MS })
  assert.equal(q.status, 'n/a')
  assert.equal(q.reason, 'no-labels')
  assert.equal(q.metrics, null)
  assert.equal(q.labelsProvided, false)
  assert.equal(q.operational.effectiveInjections, 1)
  const qNoMatch = evaluateInjectionQuality(rows, { labels: [{ id: 'x', sessionId: 'other', relevantIds: ['a'] }] }, { items, nowMs: NOW_MS })
  assert.equal(qNoMatch.status, 'n/a')
  assert.equal(qNoMatch.reason, 'no-labeled-injections')
  assert.equal(qNoMatch.metrics, null)
  assert.equal(qNoMatch.unmatchedLabels, 1)
})

/* ------------------------------------------------------------------ */
/* 3) C 可信供给：legacy 计数、候选原因与潜在可提升（纯规则）              */
/* ------------------------------------------------------------------ */
test('可信供给：无 governance 计入 legacy，经验投影不重复计入，候选可提升规则', () => {
  const auto = { id: 'exp-auto', origin: 'auto', cwd: WS_ALPHA }
  auto.governance = buildExperienceGovernance(auto, { now: NOW_ISO })
  const trust = { id: 'exp-trust', origin: 'auto', cwd: WS_ALPHA, feedback: { helped: 5, hurt: 0, neutral: 0 } }
  trust.governance = buildExperienceGovernance(trust, { now: NOW_ISO })
  const manual = { id: 'exp-manual', origin: 'manual', cwd: WS_BETA }
  manual.governance = buildExperienceGovernance(manual, { now: NOW_ISO })
  assert.equal(auto.governance.level, 'candidate')
  assert.equal(trust.governance.level, 'trusted')
  assert.equal(manual.governance.reason, 'evidence-incomplete')
  const experiences = [auto, trust, manual, { id: 'exp-legacy-1' }, { id: 'exp-legacy-2' }]
  const memGov = buildAtomGovernance({ kind: 'preference', statement: '我更喜欢所有仓库使用 pnpm' }, {
    now: NOW_ISO, scope: 'global', source: { kind: 'explicit-record', recordedAt: NOW_ISO }, declarationText: '我更喜欢所有仓库使用 pnpm',
  })
  assert.equal(memGov.level, 'trusted')
  const graphNodes = [
    { nodeId: 'node-mem-1', granularity: 'atomic', kind: 'preference', statement: '我更喜欢所有仓库使用 pnpm', attributes: { memoryId: 'mem-1', governance: memGov } },
    { nodeId: 'node-proj-auto', granularity: 'atomic', kind: 'experience', statement: 'projection', attributes: { experienceId: 'exp-auto', governance: auto.governance } },
  ]
  const supply = evaluateSupply({ experiences, graphNodes }, { nowMs: NOW_MS })
  assert.equal(supply.experiences.total, 5)
  assert.equal(supply.experiences.levels.trusted, 1)
  assert.equal(supply.experiences.levels.candidate, 2)
  assert.equal(supply.experiences.levels.legacy, 2)
  assert.equal(supply.experiences.missingGovernance, 2)
  assert.equal(supply.experiences.byReason['legacy-unverified'], 2)
  near(supply.experiences.candidateShare, 2 / 5)
  assert.equal(supply.experiences.candidate.promotable.evidenceIncomplete, 1)
  assert.equal(supply.experiences.candidate.promotable.total, 1)
  assert.equal(supply.memoryNodes.total, 1)
  assert.equal(supply.memoryNodes.levels.trusted, 1)
  assert.equal(supply.experienceNodeProjections.total, 1)
  // overall 只算经验行 + 非经验图节点 = 5 + 1 = 6，不重复计经验投影
  assert.equal(supply.overall.total, 6)
  assert.equal(supply.overall.levels.trusted, 2)
  assert.equal(supply.overall.levels.candidate, 2)
  assert.equal(supply.overall.levels.legacy, 2)
  // 真实提升率无法从单次快照得知：必须 n/a；potential 只是纯规则估计
  assert.equal(supply.promotion.observedPromotionRate, null)
  assert.equal(supply.promotion.observedPromotionReason, 'no-history-in-snapshot')
  assert.equal(supply.promotion.potentialCandidates, 1)
})

/* ------------------------------------------------------------------ */
/* 4) D 成本：分账、chars 与 estimatedTokens 分开、缺费率行               */
/* ------------------------------------------------------------------ */
test('成本汇总：chars/estimatedTokens/costEstimate 分账，缺字段与缺费率不伪造 0', () => {
  const rows = [
    { at: NOW_ISO, tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's', turn: 1, ids: ['a'], memoryIds: [], skipped: null, chars: 100, estimatedTokens: 40, tokenEstimateMethod: 'text-heuristic', costEstimate: { currency: 'USD', totalUSD: 0.002, estimated: true } },
    { at: NOW_ISO, tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's', turn: 2, ids: ['b'], memoryIds: [], skipped: null, chars: 50, costEstimate: null },
    { at: NOW_ISO, tool: 'passive-recall', event: 'shadow', mode: 'shadow', sessionId: 's', turn: 3, ids: ['a'], memoryIds: [], skipped: null, chars: 200, estimatedTokens: 80, tokenEstimateMethod: 'text-heuristic', costEstimate: { currency: 'USD', totalUSD: 0.004, estimated: true } },
    { at: NOW_ISO, tool: 'passive-recall', event: 'inject', mode: 'on', sessionId: 's', turn: 4, ids: [], memoryIds: [], skipped: 'low-score', chars: 10, estimatedTokens: 5, costEstimate: { currency: 'USD', totalUSD: 0.0005, estimated: true } },
    { at: NOW_ISO, tool: 'engram_record', sessionId: 's', turn: 5, chars: 20 },
  ]
  const D = summarizeUsageCosts(rows, { llmRows: null, llmExists: false })
  assert.equal(D.usage.totalRows, 5)
  const inj = D.usage.inject
  assert.equal(inj.rows, 2)
  assert.equal(inj.charsRows, 2)
  assert.equal(inj.charsTotal, 150)
  assert.equal(inj.charsAvg, 75)
  assert.equal(inj.estimatedTokensTotal, 40)
  assert.equal(inj.estimatedTokensAvg, 40)
  assert.equal(inj.estimatedTokensRows, 1)
  assert.equal(inj.missingEstimatedTokensRows, 1)
  assert.equal(inj.estimatedTokensStatus, 'ok')
  assert.equal(inj.missingEstimatedTokensRows, 1) // 缺字段通过 missing 行数体现，不把 chars 换算成 token
  near(inj.costEstimateTotalUSD, 0.002, 1e-9)
  assert.equal(inj.costEstimateRows, 1)
  assert.equal(inj.missingRateRows, 1)
  const shadow = D.usage.shadow
  assert.equal(shadow.rows, 1)
  assert.equal(shadow.charsTotal, 200)
  near(shadow.costEstimateTotalUSD, 0.004, 1e-9)
  assert.equal(D.usage.all.rows, 5)
  assert.equal(D.usage.all.charsTotal, 380)
  // 无 estimatedTokens / 无费率的旧行：合计 n/a 而非 0
  const oldOnly = summarizeUsageCosts([rows[1], rows[4]], { llmRows: null, llmExists: false })
  assert.equal(oldOnly.usage.inject.estimatedTokensTotal, null)
  assert.equal(oldOnly.usage.inject.estimatedTokensStatus, 'n/a')
  assert.equal(oldOnly.usage.inject.costEstimateTotalUSD, null)
  assert.equal(oldOnly.usage.inject.missingRateRows, 1)
})

/* ------------------------------------------------------------------ */
/* 5) D 无 LLM 账本：n/a 不伪造 0 调用                                    */
/* ------------------------------------------------------------------ */
test('无 LLM 账本：llm 汇总 n/a/no-llm-ledger；读目录缺文件安全；有账本时统计降级/预算', () => {
  const dir = tmpDir()
  const read = readLlmLedgerRows(dir)
  assert.equal(read.exists, false)
  assert.equal(read.rows.length, 0)
  assert.equal(read.badLines, 0)
  const D = summarizeUsageCosts([], { llmRows: null, llmExists: false })
  assert.equal(D.llm.status, 'n/a')
  assert.equal(D.llm.reason, 'no-llm-ledger')
  assert.equal(D.llm.calls, null)
  const direct = summarizeLlmLedger(null, { exists: false })
  assert.equal(direct.status, 'n/a')
  assert.equal(direct.calls, null)
  const withRows = summarizeLlmLedger([
    { usage: 'consolidate', provider: 'p', model: 'm', inputTokens: 100, outputTokens: 20, totalTokens: 120, durationMs: 100, degraded: true, budgetHit: false },
    { usage: 'classify', provider: 'p', model: 'm', inputTokens: null, outputTokens: null, totalTokens: null, durationMs: null, degraded: false, budgetHit: true },
  ], { exists: true })
  assert.equal(withRows.status, 'ok')
  assert.equal(withRows.calls, 2)
  assert.equal(withRows.unknownTokenCalls, 1)
  assert.equal(withRows.totalTokens, 120)
  assert.equal(withRows.durationMsTotal, 100)
  assert.equal(withRows.durationMsAvg, 100)
  assert.equal(withRows.degradedCalls, 1)
  assert.equal(withRows.budgetHitCalls, 1)
  near(withRows.degradedRate, 0.5)
  near(withRows.budgetHitRate, 0.5)
  assert.equal(withRows.byUsage.consolidate.calls, 1)
  assert.equal(withRows.byProvider.p.calls, 2)
  assert.equal(withRows.byModel.m.calls, 2)
  assert.equal(withRows.byProviderModel['p/m'].totalTokens, 120)
})

/* ------------------------------------------------------------------ */
/* Gate 测试用最小健康报告                                              */
/* ------------------------------------------------------------------ */
function healthyReport() {
  return {
    A: { status: 'ok', integrity: 'ok', failReasons: [], warnReasons: [] },
    B: {
      status: 'ok', reason: null, labelsProvided: true, labelCount: 10,
      metrics: { precisionAtK: 0.9, precision: 0.9, misInjectionRate: 0.1, labeledItems: 40, labeledInjections: 10, crossScopeLeakCount: 0, labeledWorkspaces: 2 },
      operational: {
        effectiveInjections: 10, injectedItems: 40, duplicateRate: 0.02, obsoleteLeakCount: 0, emptyRate: 0.05,
        counts: { inject: 10, injectSkipped: 1, shadow: 3, shadowSkipped: 0, other: 0 },
        shadow: { rows: 3, obsoleteLeakCount: 0, warnings: [] },
        governance: { wouldFilterEstimated: 4, rowsWithGovernance: 10, rowsWithoutGovernance: 0, experience: { shares: { candidate: 0.4, trusted: 0.5, legacy: 0.1 } } },
      },
    },
    C: { overall: { total: 10, levels: { trusted: 5, candidate: 4, context: 0, legacy: 1 } }, experiences: { byScope: { workspace: 6 } } },
  }
}
function bothNotOn(gate, label) {
  for (const flag of ['trustGovernance', 'scopeIsolation']) {
    assert.notEqual(gate.flags[flag].suggested, 'on', label + '：' + flag + ' 不得建议 on（blockers=' + JSON.stringify(gate.flags[flag].blockers) + '）')
    assert.equal(gate.flags[flag].advisoryOnly, true)
  }
  assert.equal(gate.advisoryOnly, true)
  assert.equal(gate.mutatesConfig, false)
  assert.equal(gate.autoSwitch, false)
}

/* ------------------------------------------------------------------ */
/* 6) Gate：无数据 / 无标签                                              */
/* ------------------------------------------------------------------ */
test('switchGate 无数据/空报告：不 on，keep + insufficient，只建议', () => {
  const gate = evaluateSwitchGate({})
  bothNotOn(gate, '空报告')
  assert.equal(gate.evidenceLevel, 'insufficient')
  assert.equal(gate.flags.trustGovernance.suggested, 'keep')
  assert.equal(gate.flags.scopeIsolation.suggested, 'keep')
  assert.ok(gate.flags.trustGovernance.blockers.some((b) => b.startsWith('record-integrity-unavailable')))
  assert.ok(gate.flags.trustGovernance.blockers.includes('no-effective-injections'))
  assert.equal(gate.flags.trustGovernance.evidence.integrity, 'unavailable')
  assert.equal(evaluateSwitchGate(null).flags.trustGovernance.suggested, 'keep')
  // 健康 + 有实注但无标签：最多 shadow 继续采样，不得 on
  const r = healthyReport()
  r.B.status = 'n/a'; r.B.reason = 'no-labels'; r.B.metrics = null
  const g2 = evaluateSwitchGate(r)
  bothNotOn(g2, '无标签')
  assert.equal(g2.evidenceLevel, 'insufficient')
  assert.equal(g2.flags.trustGovernance.suggested, 'shadow')
  assert.ok(g2.flags.trustGovernance.blockers.includes('no-labels'))
})

/* ------------------------------------------------------------------ */
/* 7) Gate：样本不足（<30 默认，可配置）                                  */
/* ------------------------------------------------------------------ */
test('switchGate 标注样本不足：不 on（shadow），阈值可配置且证据等级 insufficient', () => {
  const r = healthyReport()
  r.B.metrics.labeledItems = 29
  const gate = evaluateSwitchGate(r)
  bothNotOn(gate, '29<30')
  assert.equal(gate.evidenceLevel, 'insufficient')
  assert.equal(gate.flags.trustGovernance.suggested, 'shadow')
  assert.equal(gate.flags.scopeIsolation.suggested, 'shadow')
  assert.ok(gate.flags.trustGovernance.blockers.some((b) => b.startsWith('insufficient-labeled-items:29<')))
  assert.equal(gate.rules.minLabeledItems, 30)
  // 可配置阈值：降至 20 且样本 25，其余干净 → 可给 on 建议（仍只建议）
  r.B.metrics.labeledItems = 25
  const onGate = evaluateSwitchGate(r, { minLabeledItems: 20 })
  assert.equal(onGate.evidenceLevel, 'sufficient')
  assert.equal(onGate.flags.trustGovernance.suggested, 'on')
  assert.equal(onGate.advisoryOnly, true); assert.equal(onGate.mutatesConfig, false); assert.equal(onGate.autoSwitch, false)
  // 默认阈值下 25 仍不足
  assert.notEqual(evaluateSwitchGate(r).flags.trustGovernance.suggested, 'on')
})

/* ------------------------------------------------------------------ */
/* 8) Gate：作废泄漏 / 重复率 / 完整性 fail / 跨区泄漏 / shadow 仅警示     */
/* ------------------------------------------------------------------ */
test('switchGate 硬门：实注泄漏>0、重复率>阈值、完整性非 ok、跨区泄漏均不 on；shadow 泄漏仅警示', () => {
  // 健康充分基线（合成最小报告）：给 on 只是建议
  const base = evaluateSwitchGate(healthyReport())
  assert.equal(base.evidenceLevel, 'sufficient')
  assert.equal(base.flags.trustGovernance.suggested, 'on')
  assert.equal(base.flags.scopeIsolation.suggested, 'on')
  assert.equal(base.advisoryOnly, true); assert.equal(base.mutatesConfig, false); assert.equal(base.autoSwitch, false)

  // 实注作废泄漏 1 > 0：keep
  const leak = healthyReport(); leak.B.operational.obsoleteLeakCount = 1
  const gLeak = evaluateSwitchGate(leak)
  bothNotOn(gLeak, '实注泄漏')
  assert.equal(gLeak.evidenceLevel, 'pilot')
  assert.equal(gLeak.flags.trustGovernance.suggested, 'keep')
  assert.ok(gLeak.flags.scopeIsolation.blockers.some((b) => b.startsWith('obsolete-leak:1>')))

  // 重复率超阈值：keep；阈值可配置放宽后不再阻断重复
  const dup = healthyReport(); dup.B.operational.duplicateRate = 0.25
  const gDup = evaluateSwitchGate(dup)
  bothNotOn(gDup, '重复率')
  assert.equal(gDup.evidenceLevel, 'pilot')
  assert.ok(gDup.flags.trustGovernance.blockers.some((b) => b.startsWith('duplicate-rate:0.25>')))
  const gDupRelaxed = evaluateSwitchGate(dup, { maxDuplicateRate: 0.3 })
  assert.equal(gDupRelaxed.flags.trustGovernance.suggested, 'on')

  // 完整性 fail / warn：不得 on
  const fail = healthyReport(); fail.A.integrity = 'fail'; fail.A.failReasons = ['queue-corrupt']
  const gFail = evaluateSwitchGate(fail)
  bothNotOn(gFail, '完整性 fail')
  assert.equal(gFail.flags.trustGovernance.suggested, 'keep')
  assert.ok(gFail.flags.trustGovernance.blockers.some((b) => b.startsWith('record-integrity-fail')))
  const warn = healthyReport(); warn.A.integrity = 'warn'; warn.A.warnReasons = ['active-backlog:2']
  bothNotOn(evaluateSwitchGate(warn), '完整性 warn')

  // 跨区泄漏：scopeIsolation 必须 keep；trustGovernance 也不得 on
  const cross = healthyReport(); cross.B.metrics.crossScopeLeakCount = 1
  const gCross = evaluateSwitchGate(cross)
  bothNotOn(gCross, '跨区泄漏')
  assert.equal(gCross.flags.scopeIsolation.suggested, 'keep')
  assert.ok(gCross.flags.scopeIsolation.blockers.some((b) => b.startsWith('cross-scope-leak:1>')))
  assert.equal(gCross.evidenceLevel, 'pilot')

  // shadow 泄漏>0 只进 warnings，不作为实注硬门
  const shadow = healthyReport(); shadow.B.operational.shadow.obsoleteLeakCount = 2; shadow.B.operational.obsoleteLeakCount = 0
  const gShadow = evaluateSwitchGate(shadow)
  assert.equal(gShadow.evidenceLevel, 'sufficient')
  assert.equal(gShadow.flags.trustGovernance.suggested, 'on')
  assert.ok(gShadow.warnings.some((w) => w.startsWith('shadow-obsolete-leak:2')))
  assert.equal(gShadow.flags.scopeIsolation.evidence.shadowObsoleteLeakCount, 2)
})

/* ------------------------------------------------------------------ */
/* 9) 完整健康合成夹具：端到端 API、只建议、不改磁盘                      */
/* ------------------------------------------------------------------ */
test('端到端合成夹具：健康记录+足够 gold 仅给 on 建议；evaluateGovernance 前后目录逐文件哈希不变', async () => {
  const dir = tmpDir()
  const fixture = buildGovernanceBenchmarkFixture(dir)
  const before = hashTree(dir)
  const report = await evaluateGovernance({ dataDir: dir, feedbackLabels: fixture.labelsFile, now: BENCHMARK_NOW_MS, k: 3 })
  const after = hashTree(dir)
  assert.deepEqual(after, before, 'evaluateGovernance 必须纯只读，临时数据目录任何文件不得变化')
  assert.equal(report.readOnly, true)
  assert.equal(report.generatedAt, BENCHMARK_NOW_ISO)
  assert.equal(report.evidenceLevel, 'sufficient')
  assert.equal(report.gate.advisoryOnly, true)
  assert.equal(report.gate.mutatesConfig, false)
  assert.equal(report.gate.autoSwitch, false)
  assert.equal(report.gate.flags.trustGovernance.suggested, 'on')
  assert.equal(report.gate.flags.scopeIsolation.suggested, 'on')
  assert.ok(report.gate.warnings.some((w) => w.startsWith('shadow-obsolete-leak:3')))
  // A：GAM 健康，离线不探测会话源
  assert.equal(report.A.status, 'ok')
  assert.equal(report.A.integrity, 'ok')
  assert.equal(report.A.pages.totalPages, 11)
  assert.equal(report.A.graph.chainOk, true)
  assert.equal(report.A.graph.nodes, 14)
  assert.equal(report.A.graph.lagHoursBehindLatestPage, 0)
  assert.equal(report.A.captureCompleteness.status, 'n/a')
  // B：gold 33/36 相关；唯一重复；实注无泄漏；shadow 警示 3
  assert.equal(report.B.status, 'ok')
  const m = report.B.metrics
  assert.equal(m.labeledItems, 36)
  assert.equal(m.labeledInjections, 12)
  assert.equal(m.relevantItems, 33)
  near(m.precision, 33 / 36)
  near(m.precisionAtK, 33 / 36)
  near(m.misInjectionRate, 3 / 36)
  assert.equal(m.duplicateOccurrences, 1)
  assert.equal(m.obsoleteLeakCount, 0)
  assert.equal(m.crossScopeLeakCount, 0)
  const op = report.B.operational
  assert.equal(op.effectiveInjections, 13)
  assert.equal(op.emptyInjections, 1)
  assert.equal(op.obsoleteLeakCount, 0)
  assert.equal(op.shadow.obsoleteLeakCount, 3)
  assert.deepEqual(op.obsoleteLeakIds, [])
  assert.equal(op.counts.injectSkipped, 1)
  assert.equal(op.counts.shadow, 4)
  // C：经验行 11 + 3 个原子记忆 = overall 14；legacy 经验 1；真实提升率 n/a
  assert.equal(report.C.experiences.total, 11)
  assert.equal(report.C.experiences.levels.trusted, 2)
  assert.equal(report.C.experiences.levels.candidate, 8)
  assert.equal(report.C.experiences.levels.legacy, 1)
  assert.equal(report.C.memoryNodes.total, 3)
  assert.equal(report.C.memoryNodes.levels.trusted, 1)
  assert.equal(report.C.memoryNodes.levels.candidate, 1)
  assert.equal(report.C.memoryNodes.levels.context, 1)
  assert.equal(report.C.overall.total, 14)
  assert.equal(report.C.overall.levels.trusted, 3)
  assert.equal(report.C.overall.levels.candidate, 9)
  assert.equal(report.C.promotion.observedPromotionRate, null)
  assert.equal(report.C.promotion.potentialCandidates, 1)
  // D：实注带费率 11 行有 costEstimate，1 行缺费率；旧式空行缺 token/成本
  assert.equal(report.D.usage.inject.rows, 13)
  assert.equal(report.D.usage.inject.costEstimateRows, 11)
  assert.equal(report.D.usage.inject.missingRateRows, 2)
  assert.equal(report.D.usage.inject.missingEstimatedTokensRows, 1)
  assert.equal(report.D.llm.status, 'ok')
  assert.equal(report.D.llm.calls, 5)
  assert.equal(report.D.llm.totalTokens, 4662)
  assert.equal(report.D.llm.degradedCalls, 1)
  assert.equal(report.D.llm.budgetHitCalls, 1)
  assert.equal(report.D.llm.byUsage.consolidate.calls, 2)
  // Markdown 可渲染且不泄漏 undefined
  const md = renderMarkdown(report)
  assert.ok(md.includes('## E 默认切换准入门'))
  assert.ok(!md.includes('undefined'))
  // benchmark 运行器默认清理临时目录
  const run = await runGovernanceBenchmark({ writeFiles: false })
  assert.equal(run.tmpDir, null)
  assert.equal(run.cleanedUp, true)
  assert.equal(fs.existsSync(run.dataDir), false, '合成基准临时目录应在运行后清理')
  assert.equal(run.report.B.metrics.relevantItems, 33)
})

/* ------------------------------------------------------------------ */
/* 10) API 容错：坏尾行、旧式 usage 行、旧经验库、无 GAM/LLM             */
/* ------------------------------------------------------------------ */
test('API 容错：usage 坏尾行/旧式行、旧 exp-lib.json、缺 GAM 与 LLM 账本均显式标注', async () => {
  const dir = tmpDir()
  const goodOld = { at: '2026-12-14T00:00:00.000Z', tool: 'passive-recall', sessionId: 'old-sess', turn: 1, ids: ['legacy-1'], memoryIds: [], chars: 30, skipped: null, scores: [0.9] }
  const shadowNew = { at: '2026-12-14T01:00:00.000Z', tool: 'passive-recall', event: 'shadow', mode: 'shadow', sessionId: 's2', turn: 1, ids: ['legacy-1'], memoryIds: [], chars: 30, skipped: null }
  const usageText = JSON.stringify(goodOld) + '\n' + JSON.stringify(shadowNew) + '\n' + '{"at":"2026-12-14T02:00:00.000Z","tool":"passive-recall","ids":["broken' // 坏尾行，无换行
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), usageText, 'utf8')
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({ experiences: [{ id: 'legacy-1', intent: '旧经验', action: '旧做法' }] }), 'utf8')
  const before = hashTree(dir)
  assert.equal(fs.existsSync(path.join(dir, 'gam')), false)
  assert.equal(fs.existsSync(path.join(dir, 'llm-usage.jsonl')), false)
  const read = readUsageRows(dir)
  assert.equal(read.exists, true)
  assert.equal(read.rows.length, 2)
  assert.equal(read.badLines, 1)
  const report = await evaluateGovernance({ dataDir: dir, now: NOW_MS })
  assert.deepEqual(hashTree(dir), before, '只读评测不得修复/改写坏尾行')
  assert.equal(report.inputs.usageRows, 2)
  assert.equal(report.inputs.usageBadLines, 1)
  assert.equal(report.A.status, 'unavailable')
  assert.equal(report.A.integrity, 'unavailable')
  assert.equal(report.A.reason, 'no-gam-directory')
  assert.equal(report.A.queue, undefined, '无 GAM 时不得伪造 queue=0')
  assert.equal(report.A.pages, undefined, '无 GAM 时不得伪造 pages=0')
  assert.equal(report.B.status, 'n/a')
  assert.equal(report.B.reason, 'no-labels')
  assert.equal(report.B.operational.effectiveInjections, 1)
  assert.equal(report.B.operational.counts.shadow, 1)
  assert.equal(report.C.experiences.total, 1)
  assert.equal(report.C.experiences.levels.legacy, 1)
  assert.equal(report.C.experiences.missingGovernance, 1)
  assert.equal(report.D.usage.inject.rows, 1)
  assert.equal(report.D.usage.inject.estimatedTokensTotal, null)
  assert.equal(report.D.usage.inject.costEstimateTotalUSD, null)
  assert.equal(report.D.llm.status, 'n/a')
  assert.equal(report.D.llm.reason, 'no-llm-ledger')
  assert.equal(report.gate.evidenceLevel, 'insufficient')
  assert.equal(report.gate.flags.trustGovernance.suggested, 'keep')
  assert.ok(report.gate.flags.trustGovernance.blockers.some((b) => b.startsWith('record-integrity-unavailable')))
})

/* ------------------------------------------------------------------ */
/* 11) CLI：--data-dir/--feedback-labels/--out json|md/--json           */
/* ------------------------------------------------------------------ */
test('CLI 参数与 main：--data-dir、--feedback-labels、--out .json/.md、--json 可用；缺参数返回 2', async () => {
  const dir = tmpDir()
  const at = '2026-12-14T00:00:00.000Z'
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), JSON.stringify({ at, tool: 'passive-recall', sessionId: 'cli-s', turn: 1, ids: ['item-a'], scores: [0.9], chars: 12, skipped: null }) + '\n', 'utf8')
  const labelsFile = path.join(dir, 'labels.json')
  fs.writeFileSync(labelsFile, JSON.stringify({ version: 1, labels: [{ id: 'L1', sessionId: 'cli-s', at, turn: 1, relevantIds: ['item-a'] }] }), 'utf8')
  const parsed = parseCliArgs(['--data-dir', dir, '--out', 'r.json', '--json', '--feedback-labels', labelsFile, '--k', '2'])
  assert.equal(parsed.dataDir, dir)
  assert.equal(parsed.out, 'r.json')
  assert.equal(parsed.json, true)
  assert.equal(parsed.feedbackLabels, labelsFile)
  assert.equal(parsed.k, '2')
  assert.throws(() => parseCliArgs(['--bogus']))
  const outJson = path.join(dir, 'outputs', 'report.json')
  const cap = capsys()
  const code = await main(['--data-dir', dir, '--feedback-labels', labelsFile, '--out', outJson, '--json', '--k', '2'], cap.io)
  assert.equal(code, 0, cap.stderr.join(''))
  const fileReport = JSON.parse(fs.readFileSync(outJson, 'utf8'))
  assert.equal(fileReport.tool, 'governance-eval')
  assert.equal(fileReport.readOnly, true)
  assert.equal(fileReport.B.status, 'ok')
  near(fileReport.B.metrics.precisionAtK, 1)
  assert.equal(fileReport.B.k, 2)
  assert.equal(fileReport.A.status, 'unavailable')
  const stdoutReport = JSON.parse(cap.stdout.join(''))
  assert.equal(stdoutReport.tool, 'governance-eval')
  // .md 输出
  const outMd = path.join(dir, 'outputs', 'report.md')
  const capMd = capsys()
  assert.equal(await main(['--data-dir', dir, '--feedback-labels', labelsFile, '--out', outMd, '--k', '2'], capMd.io), 0)
  const md = fs.readFileSync(outMd, 'utf8')
  assert.ok(md.includes('# 可信治理评测报告'))
  assert.ok(md.includes('precision@2'))
  assert.ok(!md.includes('undefined'))
  // 缺 --data-dir 返回 2 并写 usage
  const capBad = capsys()
  assert.equal(await main([], capBad.io), 2)
  assert.ok(capBad.stderr.join('').includes('缺少 --data-dir'))
})

let passed = 0
const failures = []
for (const t of tests) {
  try {
    await t.fn()
    passed += 1
    console.log('ok - ' + t.name)
  } catch (error) {
    failures.push({ name: t.name, error })
    console.log('not ok - ' + t.name)
    console.log((error && error.stack) || String(error))
  }
}
for (const dir of TMP_DIRS) { try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不掩盖结果 */ } }
console.log('\nP3 governance eval tests: ' + passed + '/' + tests.length + ' passed')
if (failures.length > 0) process.exitCode = 1
