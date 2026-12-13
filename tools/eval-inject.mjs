/**
 * 0.49.0 T1.6：被动召回精度评测器。
 *
 * 在临时库副本上播种 fixture（40 正 + 12 干扰 + 6 作废），逐条跑
 * buildPassiveCandidates，输出 §7.1 预登记指标；对真实 .exp 硬拒绝。
 *
 * 用法：
 *   node tools/eval-inject.mjs
 *   node tools/eval-inject.mjs --report docs/过程/eval-inject-2026-12-03.md
 *   node tools/eval-inject.mjs --keep
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

import { createPassiveRecallHook, buildPassiveCandidates, renderPassiveMessage } from '../kernel/passive-recall.js'
import { defaultDataDir, resolveEngramDataDir } from '../kernel/settings.js'
import { logUsage, readStore, upsertExperience, writeStore } from '../kernel/store.js'

const CWD = process.cwd()
const FIXTURE = path.join(CWD, 'tools', 'fixtures', 'inject-cases.json')
const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const valueOf = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && typeof args[index + 1] === 'string' ? args[index + 1] : fallback
}

function refuseRealDataDir(dir) {
  const targets = [resolveEngramDataDir(), defaultDataDir()].map((item) => path.resolve(String(item || '')))
  if (targets.includes(path.resolve(dir))) {
    console.error('拒绝在真实经验库上运行：' + dir)
    console.error('eval-inject 只允许写临时副本；真实 .exp 上的指标请走 shadow 账本。')
    process.exit(2)
  }
}

function percentile(values, ratio) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * ratio) - 1))
  return sorted[index]
}

function makeSession(id, text) {
  const events = [
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } },
  ]
  return {
    id,
    surface: { nodes: [1, 2] },
    eventAt: (seq) => events.find((event) => event.seq === seq) || null,
  }
}

const fixture = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'))
const cases = Array.isArray(fixture.cases) ? fixture.cases : []
const positives = cases.filter((item) => item.kind === 'positive')
const negatives = cases.filter((item) => item.kind === 'negative')
if (positives.length !== 40 || negatives.length !== 10) {
  console.error('fixture 数量不对：正例 ' + positives.length + ' / 反例 ' + negatives.length + '，期望 40 / 10')
  process.exit(2)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-eval-inject-'))
refuseRealDataDir(dir)

const store = readStore(dir)
const setupWarnings = []
const supersededSetup = []
for (const memory of [...(fixture.distractors || []), ...positives.map((item) => item.memory)]) {
  const result = upsertExperience(store, memory)
  if (result && result.supersededId) supersededSetup.push(memory.action + ' <- ' + result.supersededId)
}
for (const item of fixture.dead || []) {
  const result = upsertExperience(store, { intent: item.intent, action: item.action, outcome: item.outcome, type: item.type })
  if (result && result.supersededId) supersededSetup.push(item.action + ' <- ' + result.supersededId)
}
for (const item of fixture.dead || []) {
  const row = store.experiences.find((entry) => entry.action === item.action)
  if (!row) {
    setupWarnings.push('作废样本未落库：' + item.action)
    continue
  }
  if (item.kind === 'superseded') row.superseded_by = 'dead-fixture'
  else if (item.kind === 'retired') row.retired_at = new Date().toISOString()
  else if (item.kind === 'expired') row.valid_to = '2000-01-01T00:00:00.000Z'
}
writeStore(dir, store)
const finalStore = readStore(dir)
const visibleByAction = new Map(finalStore.experiences
  .filter((row) => !row.superseded_by && !row.retired_at && !row.deleted_at)
  .map((row) => [row.action, row.id]))
const deadIds = new Set(finalStore.experiences
  .filter((row) => row.superseded_by || row.retired_at || row.valid_to)
  .map((row) => row.id))

const config = {
  passiveRecall: 'on',
  passiveRecallMaxItems: 2,
  passiveRecallMaxChars: 600,
  passiveRecallMinScore: 0.2,
  passiveRecallCooldownTurns: 1,
}

const latencies = []
const sizes = []
const caseRows = []
let p1 = 0
let p2 = 0
let wrongTop1 = 0
let negativeInjected = 0
let deadLeak = 0

for (const item of positives) {
  const targetId = visibleByAction.get(item.memory.action)
  if (!targetId) {
    setupWarnings.push('正例目标不可见（可能被取代）：' + item.memory.action)
  }
  const started = Date.now()
  const built = buildPassiveCandidates({ dataDir: dir, intent: item.query, config })
  const latency = Date.now() - started
  latencies.push(latency)
  const ids = built.items.map((entry) => entry.id)
  if (built.items.length > 0) sizes.push(Array.from(renderPassiveMessage(built, config)).length)
  const isP1 = targetId !== undefined && ids[0] === targetId
  const isP2 = targetId !== undefined && ids.slice(0, 2).includes(targetId)
  if (isP1) p1 += 1
  if (isP2) p2 += 1
  if (ids.length > 0 && !isP1) wrongTop1 += 1
  for (const id of ids) if (deadIds.has(id)) deadLeak += 1
  caseRows.push({ id: item.id, query: item.query, targetId: targetId || null, topIds: ids, p1: isP1, p2: isP2, skipped: built.skipped, latency })
}

for (const item of negatives) {
  const started = Date.now()
  const built = buildPassiveCandidates({ dataDir: dir, intent: item.query, config })
  latencies.push(Date.now() - started)
  if (built.items.length > 0) negativeInjected += 1
  caseRows.push({ id: item.id, query: item.query, topIds: built.items.map((entry) => entry.id), p1: false, p2: false, skipped: built.skipped })
}

let duplicateInjections = 0
const hook = createPassiveRecallHook({
  config: { ...config, passiveRecallCooldownTurns: 0, usageLog: false },
  dataDirOf: () => dir,
})
for (const item of positives.slice(0, 10)) {
  const decision = { messages: [] }
  const agent = { id: 'dup-' + item.id, session: makeSession('dup-' + item.id, item.query) }
  await hook.listener({ agent }, async () => decision)
  const afterFirst = decision.messages.length
  await hook.listener({ agent }, async () => decision)
  if (decision.messages.length > afterFirst) duplicateInjections += 1
}

const metrics = {
  precisionAt1: positives.length > 0 ? p1 / positives.length : 0,
  precisionAt2: positives.length > 0 ? p2 / positives.length : 0,
  irrelevantTop1: wrongTop1,
  negativeInjected,
  negativeInjectionRate: negatives.length > 0 ? negativeInjected / negatives.length : 0,
  deadLeak,
  charsP50: percentile(sizes, 0.5),
  charsP95: percentile(sizes, 0.95),
  latencyP50: percentile(latencies, 0.5),
  latencyP95: percentile(latencies, 0.95),
  duplicateInjections,
  estimatedTokenIncrease: sizes.length > 0 ? Math.round((sizes.reduce((sum, value) => sum + value, 0) / sizes.length) / 4) : 0,
  estimatedTokenIncreaseRatio: sizes.length > 0 ? ((sizes.reduce((sum, value) => sum + value, 0) / sizes.length) / 4) / 8000 : 0,
}

const checks = [
  ['Precision@1', metrics.precisionAt1, '>= 0.70', () => metrics.precisionAt1 >= 0.7],
  ['Precision@2', metrics.precisionAt2, '>= 0.85', () => metrics.precisionAt2 >= 0.85],
  ['反例注入', metrics.negativeInjected, '<= 1 条', () => metrics.negativeInjected <= 1],
  ['作废泄漏', metrics.deadLeak, '= 0', () => metrics.deadLeak === 0],
  ['注入体积 P50', metrics.charsP50, '<= 500', () => metrics.charsP50 <= 500],
  ['注入体积 P95', metrics.charsP95, '<= 800', () => metrics.charsP95 <= 800],
  ['重复注入', metrics.duplicateInjections, '= 0', () => metrics.duplicateInjections === 0],
  ['pre-step P95', metrics.latencyP95, '<= 80ms', () => metrics.latencyP95 <= 80],
  ['token 增幅', Number(metrics.estimatedTokenIncreaseRatio.toFixed(4)), '<= 0.08', () => metrics.estimatedTokenIncreaseRatio <= 0.08],
]
const failedChecks = checks.filter((entry) => !entry[3]())

const report = {
  at: new Date().toISOString(),
  fixture: path.relative(CWD, FIXTURE).split(path.sep).join('/'),
  sandboxDir: dir,
  setupWarnings,
  supersededSetup,
  metrics,
  thresholds: checks.map(([name, value, threshold, fn]) => ({ name, value, threshold, pass: fn() })),
  cases: caseRows,
  limits: '种子经验为合成等价样本；query 按真实 engram_recall intent 口径编写并与经验共享领域词，结果不外推到口语化改写。',
}

console.log('')
console.log('一痕被动召回精度评测（0.49.0 T1.6）')
console.log('fixture: ' + positives.length + ' 正 + ' + negatives.length + ' 反；临时库：' + dir)
for (const warning of setupWarnings) console.log('  ! ' + warning)
console.log('')
for (const [name, value, threshold, fn] of checks) {
  console.log('  ' + (fn() ? 'ok  ' : 'FAIL') + ' ' + name + ' = ' + value + '（门槛 ' + threshold + '）')
}
console.log('')
console.log('结果：' + (failedChecks.length === 0 ? '全部门槛通过' : failedChecks.length + ' 项未达标'))

const reportPath = valueOf('--report', '')
if (reportPath !== '') {
  const md = [
    '# 被动召回精度评测（0.49.0 T1.6）',
    '',
    '- 时间：' + report.at,
    '- fixture：' + report.fixture + '（' + positives.length + ' 正 + ' + negatives.length + ' 反）',
    '- 临时库：' + dir,
    '- 口径限制：合成等价种子；query 取 intent 口径、与经验共享领域词，不外推到口语化改写；语义增强在 0.50。',
    '',
    '| 指标 | 实测 | 门槛 | 结论 |',
    '|---|---:|---:|---|',
    ...checks.map(([name, value, threshold, fn]) => '| ' + name + ' | ' + value + ' | ' + threshold + ' | ' + (fn() ? '通过' : '未过') + ' |'),
    '',
    '## 未命中的正例',
    '',
    ...caseRows.filter((row) => row.id.startsWith('p') && !row.p1).map((row) => '- ' + row.id + '：' + row.query + ' → top=' + (row.topIds[0] || '(空)')),
    '',
    '## 设置告警',
    '',
    ...(setupWarnings.length === 0 ? ['- 无'] : setupWarnings.map((item) => '- ' + item)),
    '',
  ].join('\n')
  fs.mkdirSync(path.dirname(reportPath), { recursive: true })
  fs.writeFileSync(reportPath, md, 'utf8')
  fs.writeFileSync(reportPath.replace(/\.md$/, '.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
  console.log('报告：' + reportPath + ' / ' + reportPath.replace(/\.md$/, '.json'))
}

// B-02 离线回放（合成口径）：把正例 query 包进 ~120 字真实语气长消息，模拟「整条用户消息当查询」。
// 历史 27 条 shadow 判定没存 query 文本，无法真正回放那 27 条；这里是等价复现，报告里须写明口径。
if (flag('--long')) {
  const longQueryOf = (query) => '我先说下背景：这两天一直在处理一个卡住的问题，前面试过几种办法都不太顺，现在有点着急。具体来说，' + query + '。我希望能直接给结论和下一步怎么做，不用再问一遍细节，时间比较紧，麻烦你了。'
  const runLong = (queryExpand) => {
    let injected = 0
    let hit = 0
    const sims = []
    for (const item of positives) {
      const built = buildPassiveCandidates({ dataDir: dir, intent: longQueryOf(item.query), config: { ...config, passiveRecallQueryExpand: queryExpand } })
      if (built.items.length > 0) injected += 1
      const targetId = visibleByAction.get(item.memory.action)
      if (targetId !== undefined && built.items.slice(0, 2).some((entry) => entry.id === targetId)) hit += 1
      if (built.topSimilarity > 0) sims.push(built.topSimilarity)
    }
    return { injected, hit, simP50: percentile(sims, 0.5) }
  }
  const single = runLong(false)
  const multi = runLong(true)
  console.log('')
  console.log('长消息回放（40 正例合成包裹，口径：等价复现，不是历史 27 条）')
  console.log('  单查询  ：可注入 ' + single.injected + '/40，Top2 命中 ' + single.hit + '/40，top1 相似度 P50 = ' + single.simP50)
  console.log('  多变体  ：可注入 ' + multi.injected + '/40，Top2 命中 ' + multi.hit + '/40，top1 相似度 P50 = ' + multi.simP50)
}

if (!flag('--keep')) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {}
}

process.exit(failedChecks.length === 0 ? 0 : 1)
