/**
 * 0.25.0「标签进查询（tagRank 三档）」+ P0 影子报表 · 第 1 轮黑盒测试
 * （独立测试，不改 kernel / ui 源码；不碰真实经验库，全部临时目录在 os.tmpdir()）
 *
 * 纪律：只走公开入口——
 *  - 写入：createTools(config, defineTool) 拿到的 engram_record.execute；
 *  - 召回：同一入口拿到的 engram_recall.execute（返回值即宿主看到的回执）；
 *  - 落盘观察：store.js 的 readUsage；
 *  - 报表：tag-rank.js 的 shadowReport；
 *  - 设置契约：ui/shell.js 的 SETTINGS_SPEC 常量 + settings.js 的 ENGINE_CONFIG_DEFAULTS。
 * 不 import extractQueryTags / flattenQueryTags / contextMatch 等内部实现来「自证」。
 *
 * 与已有 tag-rank-0250.test.mjs（功能单测）不重复：那边验「三档开关不抛错、shadow 有落盘」；
 * 这边验「候选是否真的一致、on 是否真能把同标签行提上来、显式 context 是否仍生效、
 * 回执是否真能 JSON 往返、报表与设置契约是否对得上」。
 *
 * 夹具：一条查询意图「研学课课件 编写 插页 版式 修改」，四条经验——
 *  - A 带标签 代码/提交（与查询自动抽出的标签不同）；
 *  - B 带标签 课件/编写（查询词 == 标签词，本轮的「同标签行」）；
 *  - C/D 不带标签的高相似度近邻。
 * 加 C/D 是为了让 off 模式的「前三」有实际含义（否则只有两条候选，top3 断言恒真）。
 *
 * 已知边角（第 8 组，报告 D1，已按 0.25.0 R1 修复后的新契约同步）：显式 context 存在时只用
 * 显式标签排序，不再与自动标签合并，显式线索不会被「总词数变大」稀释；off/on 下显式命中行
 * 都排首位。本组锁定修复后的契约，防止回退到合并稀释。
 *
 * Run: node --test kernel/tests/iter-0250-r1-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { SETTINGS_SPEC } from '../../ui/shell.js'
import { createTools } from '../engine.js'
import { readUsage } from '../store.js'
import { shadowReport } from '../tag-rank.js'

/* ---------------------------------------------------------------- 夹具 */

const AGENT = { agent: { id: 'blackbox-0250' } }
/** 查询意图：同时含对象面（课件/插页/版式）、动作面（编写）、主题面（研学课）的词。 */
const QUERY = '研学课课件 编写 插页 版式 修改'
/** B 的意图（同标签行）：只含 课件/编写 两个标签词，相似度低于 A，靠 contextMatch 才能上位。 */
const SAME_TAG_INTENT = '编写课件要点'

const SEED_ROWS = [
  { intent: '研学课课件补一页插页，改 PPT 版式', action: '手工调版式', context: ['代码', '提交'], typeName: '开发' },
  { intent: SAME_TAG_INTENT, action: '列要点清单', context: ['课件', '编写'], typeName: '办公' },
  { intent: '研学课课件版式修改记录', action: '整理修改点', typeName: '办公' },
  { intent: '研学课课件插页补页清单', action: '列补页清单', typeName: '办公' },
]

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0250-bb-${label}-`))
}

function makeTools(dataDir, config = {}) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions'), ...config }, (definition) => definition)
}

function recordTool(tools) {
  const record = tools.find((tool) => tool.name === 'engram_record')
  assert.ok(record, 'engram_record 未注册')
  return record
}

function recallTool(tools) {
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, 'engram_recall 未注册')
  return recall
}

/** 只取 engram_recall 的 usage 行，避免 engram_record 的行混进来干扰「最后一行」判断。 */
function recallUsage(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && row.tool === 'engram_recall')
}

/** 写夹具；返回回执数组（顺序与 SEED_ROWS 一致，用来拿 id）。 */
function seed(dataDir) {
  const record = recordTool(makeTools(dataDir))
  return SEED_ROWS.map((row) => record.execute({ ...row, outcome: 'success' }, AGENT))
}

/** 回执里是否有「会加什么标签」的落盘（没有 shadow 或没有 tagRankApplied 都算没有）。 */
function tagRankAppliedOf(row) {
  return row && row.shadow && typeof row.shadow === 'object' ? row.shadow.tagRankApplied : undefined
}

/** 候选里某条经验排第几（0 起）；不在候选里返回 -1。 */
function rankOf(output, id) {
  return output.candidates.findIndex((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === id))
}

/* ---------------------------------------------------------------- 用例 */

test('1) shadow 模式落 tagRankApplied，且候选与 off 模式逐字段一致（缺省配置也走 shadow）', () => {
  const dataDir = tempDir('shadow')
  try {
    seed(dataDir)
    const off = recallTool(makeTools(dataDir, { tagRank: 'off' })).execute({ intent: QUERY, limit: 5 }, AGENT)
    const shadow = recallTool(makeTools(dataDir, { tagRank: 'shadow' })).execute({ intent: QUERY, limit: 5 }, AGENT)
    // 只计算、不改候选：顺序与字段都必须完全一致（比「候选数相同」更严）。
    assert.deepEqual(shadow.candidates, off.candidates, 'shadow 模式不该改变候选（顺序/字段）')

    const rows = recallUsage(dataDir)
    assert.ok(rows.length >= 2, `engram_recall 的 usage 行不足：${rows.length}`)
    const offRow = rows[rows.length - 2]
    const shadowRow = rows[rows.length - 1]
    assert.equal(tagRankAppliedOf(offRow), undefined, `off 模式不应写 tagRankApplied：${JSON.stringify(offRow.shadow)}`)
    const applied = tagRankAppliedOf(shadowRow)
    assert.ok(applied, `shadow 模式没落 tagRankApplied：${JSON.stringify(shadowRow)}`)
    assert.equal(applied.mode, 'shadow')
    assert.equal(applied.explicit, 0, '未传 context 时 explicit 应为 0')
    assert.ok(Array.isArray(applied.queryTags), 'queryTags 应是数组')
    for (const tag of ['课件', '编写', '研学课']) {
      assert.ok(applied.queryTags.includes(tag), `queryTags 缺少「${tag}」：${JSON.stringify(applied.queryTags)}`)
    }
    assert.equal(applied.merged, applied.queryTags.length, '无显式 context 时 merged 应等于自动标签数')

    // 缺省（不传 tagRank）应当就是 shadow，而不是 off。
    const fallback = recallTool(makeTools(dataDir)).execute({ intent: QUERY, limit: 5 }, AGENT)
    assert.deepEqual(fallback.candidates, off.candidates, '缺省配置的候选应与 off 一致（只记录不改排序）')
    const fallbackApplied = tagRankAppliedOf(recallUsage(dataDir).pop())
    assert.ok(fallbackApplied, '缺省配置应走 shadow 并落 tagRankApplied')
    assert.equal(fallbackApplied.mode, 'shadow')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('2) on 模式：查询词 == 标签词时，同标签行从 off 的前三之外提到首位', () => {
  const dataDir = tempDir('lift')
  try {
    const receipts = seed(dataDir)
    const sameTagId = receipts[1].id

    const off = recallTool(makeTools(dataDir, { tagRank: 'off' })).execute({ intent: QUERY, limit: 5 }, AGENT)
    const offRank = rankOf(off, sameTagId)
    assert.ok(offRank >= 3, `off 模式下同标签行应在前三之外，实际第 ${offRank + 1} 位（候选：${off.candidates.map((c) => (c.evidence[0] || {}).intent).join(' / ')}）`)
    assert.equal(off.candidates.every((candidate) => candidate.contextMatch === undefined), true, 'off 模式不该带 contextMatch')

    const on = recallTool(makeTools(dataDir, { tagRank: 'on' })).execute({ intent: QUERY, limit: 3 }, AGENT)
    const onRank = rankOf(on, sameTagId)
    assert.ok(onRank >= 0 && onRank <= 2, `on 模式下同标签行应进前三，实际第 ${onRank + 1} 位`)
    assert.equal(onRank, 0, 'on 模式下同标签行应被提到首位')
    assert.ok(Number(on.candidates[onRank].contextMatch) > 0, 'on 模式应给情境命中打上 contextMatch')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('3) off 与 cold 恒不抽标签；on 也不写 tagRankApplied（只有 shadow 记录）', () => {
  const dataDir = tempDir('off-cold')
  try {
    seed(dataDir)

    recallTool(makeTools(dataDir, { tagRank: 'off' })).execute({ intent: QUERY, limit: 3 }, AGENT)
    const offRow = recallUsage(dataDir).pop()
    assert.equal(tagRankAppliedOf(offRow), undefined, `off 模式不应写 tagRankApplied：${JSON.stringify(offRow.shadow)}`)

    recallTool(makeTools(dataDir, { tagRank: 'shadow' })).execute({ intent: QUERY, cold: true, limit: 3 }, AGENT)
    const coldRow = recallUsage(dataDir).pop()
    assert.equal(coldRow.cold, true, 'cold 调用应标记 cold: true')
    assert.equal(tagRankAppliedOf(coldRow), undefined, `cold 模式恒为 off，不应抽标签：${JSON.stringify(coldRow.shadow)}`)

    recallTool(makeTools(dataDir, { tagRank: 'on' })).execute({ intent: QUERY, limit: 3 }, AGENT)
    const onRow = recallUsage(dataDir).pop()
    assert.equal(tagRankAppliedOf(onRow), undefined, `on 模式不落 shadow 记录：${JSON.stringify(onRow.shadow)}`)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('4) 手动传 context 仍生效：shadow 与 off 同序；显式存在时 merged=explicit，on 分母不被自动标签稀释', () => {
  const dataDir = tempDir('explicit')
  try {
    const receipts = seed(dataDir)
    const explicitTaggedId = receipts[0].id
    const explicit = ['代码', '提交']

    const off = recallTool(makeTools(dataDir, { tagRank: 'off' })).execute({ intent: QUERY, context: explicit, limit: 5 }, AGENT)
    const shadow = recallTool(makeTools(dataDir, { tagRank: 'shadow' })).execute({ intent: QUERY, context: explicit, limit: 5 }, AGENT)
    assert.deepEqual(shadow.candidates, off.candidates, 'shadow 模式带 context 时也不该改变候选')

    let applied = tagRankAppliedOf(recallUsage(dataDir).pop())
    assert.ok(applied, 'shadow 模式带 context 也应落 tagRankApplied')
    assert.equal(applied.explicit, 2)
    // R1 缺陷修复后同步（0.25.0）：显式存在时只用显式标签，merged = explicit（旧行为是 2+自动）。
    assert.equal(applied.merged, applied.explicit, '显式 2 个存在时 merged 应等于 2，不再并入自动标签')

    // 显式 context 与自动标签重合时同样只数显式，不重复计数、也不叠加。
    recallTool(makeTools(dataDir, { tagRank: 'shadow' })).execute({ intent: QUERY, context: ['课件', '编写', '研学课'], limit: 3 }, AGENT)
    applied = tagRankAppliedOf(recallUsage(dataDir).pop())
    assert.equal(applied.explicit, 3)
    assert.equal(applied.merged, applied.explicit, `显式存在时 merged 应等于 explicit：${JSON.stringify(applied)}`)

    // on 模式：显式 context 仍参与情境匹配，分母只有显式 2 个，命中行 2/2=1 并排在首位。
    const on = recallTool(makeTools(dataDir, { tagRank: 'on' })).execute({ intent: QUERY, context: explicit, limit: 5 }, AGENT)
    assert.equal(on.candidates[0].evidence[0].id, explicitTaggedId, 'on 模式下显式 context 命中的行应仍在首位')
    assert.equal(on.candidates[0].contextMatch, 1, 'on 模式下显式 context 应产生 2/2 的 contextMatch')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('5) 回执 JSON 可往返：engram_record / engram_recall 的返回都是可序列化的纯结构', () => {
  const dataDir = tempDir('json')
  try {
    const record = recordTool(makeTools(dataDir))
    const receipt = record.execute(
      { intent: '记一条回执示例', action: '写 JSON', context: ['代码', '提交'], typeName: '开发', outcome: 'success' },
      AGENT,
    )
    const receiptBack = JSON.parse(JSON.stringify(receipt))
    assert.deepEqual(receiptBack, receipt, 'engram_record 回执 JSON 往返后应完全一致')
    assert.equal(typeof receiptBack.id, 'string')
    assert.equal(receiptBack.action, 'added')
    assert.deepEqual(receiptBack.tags, ['代码', '提交'])

    const out = recallTool(makeTools(dataDir, { tagRank: 'shadow' })).execute({ intent: '记一条回执示例', limit: 3 }, AGENT)
    assert.deepEqual(JSON.parse(JSON.stringify(out)), out, 'engram_recall 回执 JSON 往返后应完全一致')
    assert.ok(Array.isArray(out.candidates))

    const applied = tagRankAppliedOf(recallUsage(dataDir).pop())
    assert.deepEqual(JSON.parse(JSON.stringify(applied)), applied, 'usage 里的 tagRankApplied 往返后应完全一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('6) shadowReport 只读：样本数/中位数/覆盖率/阈值可算，调用不写 usage', () => {
  const dataDir = tempDir('report')
  try {
    seed(dataDir)
    recallTool(makeTools(dataDir, { tagRank: 'shadow' })).execute({ intent: QUERY, limit: 3 }, AGENT)

    const before = readUsage(dataDir, 5000).length
    const report = shadowReport(dataDir)
    const after = readUsage(dataDir, 5000).length
    assert.equal(after, before, 'shadowReport 只读，不应写 usage')

    assert.equal(report.samples, 0, '本轮没开 tagShadow，overlapAt5 样本应为 0')
    assert.equal(report.overlapMedian, null, '没有样本时中位数应为 null')
    assert.equal(report.tagRankSamples, 1, '一次 shadow 召回应算 1 条 tagRankApplied 样本')
    assert.deepEqual(report.coverage, { visible: 4, objectAction: 2, noTags: 2, ratio: 0.5 }, '覆盖率口径：4 条可见、2 条无标签、2 条对象+动作齐全')
    assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })

    // off 召回不增加 tagRank 样本。
    recallTool(makeTools(dataDir, { tagRank: 'off' })).execute({ intent: QUERY, limit: 3 }, AGENT)
    assert.equal(shadowReport(dataDir).tagRankSamples, 1, 'off 召回不应计入 tagRank 样本')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('7) 设置契约：SETTINGS_SPEC.tagRank 是 enum（shadow/on/off），内核默认 shadow', () => {
  const specs = Array.isArray(SETTINGS_SPEC.config) ? SETTINGS_SPEC.config : []
  const item = specs.find((spec) => spec.key === 'tagRank')
  assert.ok(item, 'SETTINGS_SPEC.config 里没有 tagRank')
  assert.equal(item.type, 'enum')
  assert.deepEqual(item.values, ['shadow', 'on', 'off'])
  for (const value of ['shadow', 'on', 'off']) {
    assert.equal(typeof (item.labels || {})[value], 'string', `labels 缺少 ${value}`)
    assert.notEqual(item.labels[value], '', `labels.${value} 为空`)
  }
  assert.equal(ENGINE_CONFIG_DEFAULTS.tagRank, 'shadow')
})

test('8) 边角（报告 D1，R1 修复后同步）：on 模式下显式 context 不再被自动标签稀释，显式命中行保持首位', () => {
  const dataDir = tempDir('dilution')
  try {
    const record = recordTool(makeTools(dataDir))
    // B：高相似度、标签与查询词一致；C：低相似度、标签与显式 context 一致。
    const higher = record.execute(
      { intent: '研学课课件补一页插页，改 PPT 版式', action: '手工调版式', context: ['课件', '编写'], typeName: '办公', outcome: 'success' },
      AGENT,
    )
    const explicitRow = record.execute(
      { intent: '研学课课件校对', action: '逐页校对', context: ['代码', '提交'], typeName: '开发', outcome: 'success' },
      AGENT,
    )

    // 对照组：off 模式只看显式 context，命中比例 2/2=1.0，低相似度行照样排首位。
    const off = recallTool(makeTools(dataDir, { tagRank: 'off' })).execute({ intent: QUERY, context: ['代码', '提交'], limit: 5 }, AGENT)
    assert.equal(off.candidates[0].evidence[0].id, explicitRow.id, 'off 模式下显式 context 命中的行应排首位')
    assert.equal(off.candidates[0].contextMatch, 1)

    // R1 缺陷修复后同步（0.25.0）：on 模式分母只有显式 2 个标签，
    // 显式命中行 2/2=1、同标签行 0/2=0，不再出现两边都 2/7 的稀释。
    const on = recallTool(makeTools(dataDir, { tagRank: 'on' })).execute({ intent: QUERY, context: ['代码', '提交'], limit: 5 }, AGENT)
    assert.equal(on.candidates[0].evidence[0].id, explicitRow.id, '显式命中行应保持首位')
    assert.equal(on.candidates[0].contextMatch, 1, '显式 2/2 应为 1，而不是被并成 2/7')
    assert.ok(on.candidates.some((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === higher.id)), '同标签行仍应在候选里')
    const higherRank = rankOf(on, higher.id)
    assert.equal(on.candidates[higherRank].contextMatch, 0, '同标签行未命中显式 context，contextMatch 应为 0')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
