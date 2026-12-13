/**
 * 主分类口径（0.21.3 · 计划书-标签分类与召回治理 v1.2 §0.1 / §14 / §21）
 *
 * 锁死四件事：
 * 1. `typeName` 描述是「先自己判断；实在判断不出来才留空」（D1 定稿措辞）；
 * 2. 手动 engram_record 不给类型 → 落「未分类」+ 回执 typeWarning（不静默、不自动归族）；
 * 3. 自动记录（origin='auto'）才归族，门槛走 `autoRouteMinScore`，且该门槛可配；
 * 4. 影子 top5 落盘进 usage.jsonl 的 `shadow` 字段（§21.1），关掉时不出现。
 *
 * Run: node kernel/tests/classify-0213.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage } from '../store.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { routeCluster } from '../cluster.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-classify-'))
const tools = buildTools(defineTool, { dataDir: dir })
const record = tools.find((tool) => tool.name === 'engram_record')
const recall = tools.find((tool) => tool.name === 'engram_recall')

await check('参数描述：D1 定稿措辞（先自己判断 / 实在判断不出来才留空）', () => {
  const text = String(record.parameters.typeName.description || '')
  assert.ok(text.includes('先自己判断'), `描述缺「先自己判断」：${text}`)
  assert.ok(text.includes('实在判断不出来才留空'), `描述缺「实在判断不出来才留空」：${text}`)
  assert.ok(text.includes('未分类'), '描述要说明留空的后果')
  assert.ok(!text.includes('可选。不填归'), '旧措辞（等于鼓励不填）不能再出现')
})

await check('手动记录不给类型：落未分类 + typeWarning，且不自动归族', () => {
  const out = record.execute({ intent: '整理一下那个表格', action: '按列排序后另存', outcome: 'success' })
  assert.equal(out.typeName, '未分类')
  assert.equal(out.routedCluster, undefined, '手动路径不应再有 routedCluster')
  assert.ok(typeof out.typeWarning === 'string' && out.typeWarning.includes('本条未分类'), `应有未分类提示：${out.typeWarning}`)
  assert.ok(out.typeWarning.includes('typeName'), '提示里要告诉模型补 typeName')
})

await check('手动记录给了类型：正常落类型、无未分类提示', () => {
  const out = record.execute({ intent: '给控制台加一列', action: '改表格列定义', outcome: 'success', typeName: '开发' })
  assert.equal(out.typeName, '开发')
  assert.ok(String(out.typeWarning || '') === '' || String(out.typeWarning).includes('已归「未分类」') === false, `不该提示未分类：${out.typeWarning}`)
})

// 造一个真实簇：3 条同类型经验，签名来自 intent/action。
for (const index of [1, 2, 3]) {
  record.execute({
    intent: `黑盒测试第 ${index} 轮：技能复用回执`,
    action: '只走工具入口调用，断言回执三态与 usage 契约',
    outcome: 'success',
    typeName: '测试迭代',
    context: ['代码', '校验'],
  })
}

const storeNow = readStore(dir)
const probeIntent = '黑盒测试：技能复用回执'
const probe = routeCluster(storeNow, probeIntent)
const score = Number(probe.score || 0)

await check('自动记录按 autoRouteMinScore 归族；同一意图手动记录不归族', () => {
  assert.ok(probe.fallback === true || score > 0, '探针意图应能拿到分数')
  // 门槛压到分数以下：自动路径必须命中。
  const lowDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-classify-auto-'))
  const lowTools = buildTools(defineTool, { dataDir: lowDir, autoRouteMinScore: Math.max(0.0001, score - 0.02) })
  const lowRecord = lowTools.find((tool) => tool.name === 'engram_record')
  for (const index of [1, 2, 3]) {
    lowRecord.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: '只走工具入口调用，断言回执三态与 usage 契约', outcome: 'success', typeName: '测试迭代', context: ['代码', '校验'] })
  }
  const autoOut = lowRecord.execute({
    intent: probeIntent,
    action: '自动记录：回合收尾落一条 pending',
    outcome: 'unknown',
    origin: 'auto',
  })
  assert.notEqual(autoOut.typeName, '未分类', `自动记录应归族（分数 ${score}，门槛 ${Math.max(0.0001, score - 0.02)}）`)
  assert.ok(autoOut.routedCluster !== undefined, '自动记录归族要带 routedCluster')

  // 手动同意图、同一份库：不归族。
  const manualOut = lowRecord.execute({ intent: probeIntent, action: '手动记录：同一意图但不给类型', outcome: 'success' })
  assert.equal(manualOut.typeName, '未分类')
  assert.equal(manualOut.routedCluster, undefined)
})

await check('autoRouteMinScore 调高到分数之上：自动记录也不归族', () => {
  const highDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-classify-high-'))
  const highTools = buildTools(defineTool, { dataDir: highDir, autoRouteMinScore: Math.min(1, score + 0.02) })
  const highRecord = highTools.find((tool) => tool.name === 'engram_record')
  for (const index of [1, 2, 3]) {
    highRecord.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: '只走工具入口调用，断言回执三态与 usage 契约', outcome: 'success', typeName: '测试迭代', context: ['代码', '校验'] })
  }
  const out = highRecord.execute({ intent: probeIntent, action: '自动记录：门槛卡住', outcome: 'unknown', origin: 'auto' })
  assert.equal(out.typeName, '未分类', `门槛高于分数（${score}）时不该归族`)
})

await check('影子 top5 落盘：usage.jsonl 有 shadow{overlapAt5,tagTop,typeTop}', () => {
  recall.execute({ intent: '黑盒测试 技能复用 回执', tagShadow: true })
  const rows = readUsage(dir, 20)
  const last = rows[rows.length - 1]
  assert.equal(last.tool, 'engram_recall')
  assert.ok(last.shadow !== undefined, `usage 行缺 shadow：${JSON.stringify(last).slice(0, 200)}`)
  assert.equal(typeof last.shadow.overlapAt5, 'number')
  assert.ok(Array.isArray(last.shadow.tagTop))
  assert.ok(Array.isArray(last.shadow.typeTop))
  assert.ok(last.shadow.tagTop.length <= 5 && last.shadow.typeTop.length <= 5, '影子只存 top5')
  assert.ok(!('tagShadow' in last), '落盘用 shadow 字段，不叫 tagShadow')
})

await check('影子关着时只写 tagRankApplied，不写 overlapAt5/tagTop/typeTop（0.25.0 契约变更）', () => {
  recall.execute({ intent: '黑盒测试 技能复用 回执' })
  const rows = readUsage(dir, 20)
  const last = rows[rows.length - 1]
  // 0.25.0 P1：tagRank=shadow 默认就要落「会加什么标签」，所以 shadow 对象会出现，但只带 tagRankApplied；
  // tagShadow 关着时不再有 overlapAt5/tagTop/typeTop（这三项仍只由 tagShadow 触发）。
  assert.equal(typeof last.shadow, 'object', 'tagRank=shadow 时应有 shadow 对象')
  assert.equal(last.shadow.overlapAt5, undefined, '未开 tagShadow 时不该有 overlapAt5')
  assert.equal(last.shadow.tagTop, undefined, '未开 tagShadow 时不该有 tagTop')
  assert.equal(last.shadow.tagRankApplied.mode, 'shadow')
  assert.ok(Array.isArray(last.shadow.tagRankApplied.queryTags))
})

await check('内核默认值：routing=off（0.30 A/B）/ autoAssign=true / autoRouteMinScore=0.08', () => {
  // 0.30.0：离线 A/B（tools/eval-policy.mjs，120 条同词金标）routing=off Recall@5 0.75 ≥ on 0.7333，默认切 off。
  assert.equal(ENGINE_CONFIG_DEFAULTS.routing, 'off')
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoAssign, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08)
  for (const key of ['routing', 'autoAssign', 'autoRouteMinScore']) {
    assert.ok(Object.keys(ENGINE_CONFIG_DEFAULTS).includes(key), `默认值键清单缺 ${key}`)
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
