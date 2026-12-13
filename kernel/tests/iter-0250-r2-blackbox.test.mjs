/**
 * 0.25.0（HEAD cdaa460）第 2 轮 · 黑盒测试
 *
 * 本轮角度（与 R1 黑盒矩阵不重复）：只看公开入口与回执。
 *  1) shadow 与 off 在「普通命中 / 技能命中早退 / 显式 context / 真冷档」四种情况下候选逐字段一致；
 *  2) on 档同标签行 contextMatch 恒为 1（显式优先）；弱相关边界（weak 且 topSimilarity<0.2）时
 *     on 跳过清空、候选数不为 0；
 *  3) usage.shadow 在技能命中早退分支也存在，且与普通路径同形（恰好 mode/queryTags/explicit/merged）；
 *  4) shadowReport 的 samples/median/ratio/tagRankSamples/coverage 用 readUsage 独立复算对账；
 *  5) 回执与 usage 的 JSON 往返一致（技能回执的残留 undefined 键按 characterization 记录，见交付报告「附带观察」）。
 *
 * 纪律：
 *  - 写入/召回只走 createTools 暴露的 engram_record / engram_recall 执行函数；
 *  - 落盘观察只用 store.js 的 readUsage / readStore / writeStore（造冷档夹具）；
 *  - 报表只用 tag-rank.js 的 shadowReport；
 *  - 临时目录全部落在 os.tmpdir()，不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * Run: node --test kernel/tests/iter-0250-r2-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { beforeEach } from 'node:test'

import { createTools } from '../engine.js'
import { readStore, readUsage, writeStore } from '../store.js'
import { resetTagOverridesForTests } from '../tag-registry.js'
import { shadowReport } from '../tag-rank.js'

/* ---------------------------------------------------------------- 公共夹具 */

const AGENT = { agent: { id: 'blackbox-0250-r2' } }
// 0.37：词表覆盖是进程级索引；每个用例都从内建词表起步，避免上一个用例的自动登记影响抽词。
beforeEach(() => resetTagOverridesForTests())
const NORMAL_QUERY = 'DSH插件 提交 校验'
/** 普通命中：三条与查询词面相近、一条无关（无关条保证「候选数」不是恒真）。 */
const NORMAL_ROWS = [
  { intent: 'DSH插件提交前跑一遍测试', action: '跑 node --test', context: ['代码', '提交'] },
  { intent: 'DSH插件提交到仓库', action: '推送提交', context: ['提交'] },
  { intent: 'DSH插件提交后校验结果', action: '读日志', context: ['校验'] },
  { intent: '研学课课件插页版式', action: '改版式', context: ['课件', '版式'] },
]

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0250-r2-${label}-`))
}

function makeTools(dataDir, config = {}) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions'), autoBind: false, ...config }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `${name} 未注册`)
  return tool
}

function recordAll(dataDir, rows) {
  const record = toolOf(makeTools(dataDir), 'engram_record')
  return rows.map((row) => record.execute({ ...row, outcome: row.outcome || 'success' }, AGENT))
}

function recallTool(dataDir, tagRank) {
  return toolOf(makeTools(dataDir, tagRank === undefined ? {} : { tagRank }), 'engram_recall')
}

function recallUsage(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && row.tool === 'engram_recall')
}

function lastRecallUsage(dataDir) {
  return recallUsage(dataDir).pop()
}

function appliedOf(row) {
  return row && row.shadow && typeof row.shadow === 'object' ? row.shadow.tagRankApplied : undefined
}

function keysOf(value) {
  return Object.keys(value).sort()
}

function round4(value) {
  return Math.round(Number(value) * 1e4) / 1e4
}

function jsonRoundTrip(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * 按 JSON 语义断言往返一致：`JSON.stringify` 不保留 `-0`（-0 与 0 在 JSON 里等价），
 * 用序列化文本比较，避免把「数值符号零」误判成往返不一致。
 */
function assertJsonStable(value, message) {
  assert.equal(JSON.stringify(jsonRoundTrip(value)), JSON.stringify(value), message)
}

function medianOf(values) {
  const sorted = values.slice().sort((left, right) => left - right)
  if (sorted.length === 0) return null
  if (sorted.length % 2 === 1) return sorted[(sorted.length - 1) / 2]
  return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
}

function candidateById(output, id) {
  return output.candidates.find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === id))
}

/** 只写 usage.jsonl（对象自动 JSON 化）；用于独立对账 shadowReport 的样本。 */
function writeUsageRows(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  const text = rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n')
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), `${text}\n`, 'utf8')
}

/** 造一个最小技能目录：技能命中早退分支要求 skills/<slug>/{SKILL.md,skill.json}。 */
function makeSkill(dataDir, options) {
  const dir = path.join(dataDir, 'skills', options.slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${options.name}\ndescription: ${options.description}\n---\n\n# 何时用\n改课件单页版式时。\n`,
    'utf8',
  )
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify({
    id: options.slug,
    typeName: '办公',
    context: [],
    triggers: [],
    confidence: { uses: 0, helped: 0, hurt: 0, lastUsedAt: null },
    revisions: 0,
    obstacles: {},
    resolved: [],
    derivedFrom: [],
    order: 50,
    pendingCommit: false,
  }, null, 2), 'utf8')
}

/* ---------------------------------------------------------------- 用例 */

test('1) 普通命中：shadow 与 off 候选逐字段一致；usage 只多写 mode/queryTags/action/explicit/merged', () => {
  const dataDir = tempDir('normal')
  try {
    recordAll(dataDir, NORMAL_ROWS)
    const off = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)
    const shadow = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)

    assert.equal(off.candidates.length, 3, `普通命中应有三条候选：${JSON.stringify(off.candidates.map((item) => item.evidence[0].intent))}`)
    assert.deepEqual(shadow.candidates, off.candidates, 'shadow 模式的候选（顺序/字段）必须与 off 完全一致')

    const rows = recallUsage(dataDir)
    const offRow = rows[rows.length - 2]
    const shadowRow = rows[rows.length - 1]
    assert.equal(appliedOf(offRow), undefined, `off 模式不应写 tagRankApplied：${JSON.stringify(offRow.shadow)}`)

    const applied = appliedOf(shadowRow)
    assert.ok(applied, `shadow 模式没落 tagRankApplied：${JSON.stringify(shadowRow)}`)
    assert.deepEqual(keysOf(applied), ['action', 'explicit', 'merged', 'mode', 'queryTags'], `tagRankApplied 字段不合约：${JSON.stringify(applied)}`)
    assert.deepEqual(applied, { mode: 'shadow', queryTags: ['提交', '校验'], action: 2, explicit: 0, merged: 2 })
    assert.deepEqual(keysOf(shadowRow.shadow), ['tagRankApplied'], '未开 tagShadow 时 usage.shadow 只应有 tagRankApplied')

    assertJsonStable(shadow, 'engram_recall 回执 JSON 往返后应语义一致')
    assert.deepEqual(jsonRoundTrip(applied), applied, 'tagRankApplied JSON 往返后应完全一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('2) 显式 context：shadow/off 候选一致；queryTags 仍只来自自动抽词，on 下同标签行 contextMatch 恒为 1', () => {
  const dataDir = tempDir('explicit')
  try {
    const receipts = recordAll(dataDir, [
      { intent: 'DSH插件提交前跑测试', action: '跑测试', context: ['代码', '提交'] },
      { intent: 'DSH插件提交并校验', action: '一起提交', context: ['代码', '提交', '校验'] },
      { intent: 'DSH插件提交后只改代码', action: '改代码', context: ['代码'] },
      { intent: 'DSH插件提交前校验代码', action: '核对代码', context: ['校验'] },
    ])
    const explicit = ['代码', '提交']
    const off = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, context: explicit, limit: 5 }, AGENT)
    const shadow = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: explicit, limit: 5 }, AGENT)
    const shadowRow = lastRecallUsage(dataDir)
    const on = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: explicit, limit: 5 }, AGENT)

    assert.deepEqual(shadow.candidates, off.candidates, 'shadow 模式带显式 context 时也不该改变候选')
    const applied = appliedOf(shadowRow)
    assert.deepEqual(applied, {
      mode: 'shadow',
      queryTags: ['提交', '校验'],
      action: 2,
      explicit: 2,
      merged: 2,
    }, `显式 context 存在时 merged 必须等于 explicit，queryTags 只记自动抽词：${JSON.stringify(applied)}`)
    assert.equal(applied.queryTags.includes('代码'), false, '显式标签不应混进 queryTags')

    // on：分母只有显式 2 个。含全部显式标签的行 = 2/2 = 1；只含「代码」的行 1/2 = 0.5；只含「校验」的行 0/2 = 0。
    assert.equal(on.candidates.length, 4, `on 档候选数不应为 0：${on.candidates.length}`)
    const sameTag = [receipts[0].id, receipts[1].id].map((id) => candidateById(on, id))
    assert.ok(sameTag.every((candidate) => candidate !== undefined), '同标签行应都在 on 档候选里')
    assert.deepEqual(sameTag.map((candidate) => candidate.contextMatch), [1, 1], '显式标签全命中的同标签行 contextMatch 应恒为 1')
    assert.equal(candidateById(on, receipts[2].id).contextMatch, 0.5, '只命中一半显式标签应为 1/2=0.5（分母不含自动标签）')
    assert.equal(candidateById(on, receipts[3].id).contextMatch, 0, '未命中显式标签应为 0（自动抽出的「校验」不参与 on 分母）')
    assert.ok(on.candidates[0].contextMatch >= on.candidates[on.candidates.length - 1].contextMatch, 'contextMatch 高的候选应排在前')

    // 显式 context 先截 8：传 10 个只认前 8 个。
    recallTool(dataDir, 'shadow').execute({
      intent: NORMAL_QUERY,
      context: ['代码', '提交', '课件', '编写', '插页', '版式', '研学课', '校验', '仓储', '盘点'],
      limit: 3,
    }, AGENT)
    const truncated = appliedOf(lastRecallUsage(dataDir))
    assert.equal(truncated.explicit, 8, `显式 context 应先截到 8 个：${JSON.stringify(truncated)}`)
    assert.equal(truncated.merged, 8, `显式 8 个时 merged 应为 8：${JSON.stringify(truncated)}`)

    assertJsonStable(on, 'on 档回执 JSON 往返后应语义一致')
    assert.deepEqual(jsonRoundTrip(truncated), truncated, '截断后的 tagRankApplied JSON 往返后应完全一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('3) 弱相关边界：off/shadow 清空候选，on 跳过清空且同标签行 contextMatch=1（候选数不为 0）', () => {
  const dataDir = tempDir('weak')
  try {
    // 三条行都与查询「不相关」（最高相似度 <0.2），但 context 覆盖全部显式标签；
    // action 共享「版式」让相似度过 0.12 召回门槛，才能进入「weak 且 topSimilarity<0.2 清空」分支。
    recordAll(dataDir, [
      { intent: '园艺修剪月季枝条', action: '手工调版式', context: ['研学课', '课件', '编写', '插页', '版式'] },
      { intent: '编写之外的工作', action: '手工调版式', context: ['研学课', '课件', '编写', '插页', '版式'] },
      { intent: '手机贴膜', action: '手工调版式', context: ['研学课', '课件', '编写', '插页', '版式'] },
    ])
    const intent = '研学课课件 编写 插页 版式 修改'
    const context = ['研学课', '课件', '编写', '插页', '版式']
    const off = recallTool(dataDir, 'off').execute({ intent, context, limit: 5 }, AGENT)
    const shadow = recallTool(dataDir, 'shadow').execute({ intent, context, limit: 5 }, AGENT)
    const shadowRow = lastRecallUsage(dataDir)
    const on = recallTool(dataDir, 'on').execute({ intent, context, limit: 5 }, AGENT)

    assert.equal(off.weak, true, `夹具应落在 weak 分支：${JSON.stringify({ weak: off.weak, topSimilarity: off.topSimilarity })}`)
    assert.ok(Number(off.topSimilarity) < 0.2, `夹具最高相似度应 <0.2：${off.topSimilarity}`)
    assert.equal(off.candidates.length, 0, `off 档 weak+topSimilarity<0.2 应清空候选：${JSON.stringify(off.candidates)}`)
    assert.deepEqual(shadow.candidates, off.candidates, 'shadow 不得绕过清空，候选必须与 off 一致')

    const applied = appliedOf(shadowRow)
    // 0.37：课件/插页/版式 由「写入即登记」按 inferTagFacet 归主题面，抽词顺序为 动作 → 主题。
    assert.deepEqual(applied, { mode: 'shadow', queryTags: ['编写', '研学课', '课件', '插页', '版式'], action: 1, explicit: 5, merged: 5 })

    assert.ok(on.candidates.length > 0, 'on 档应跳过「weak 且 topSimilarity<0.2 清空候选」，候选数不能为 0')
    assert.equal(on.weak, true, 'on 档仍应如实报告 weak/topSimilarity')
    for (const candidate of on.candidates) {
      assert.equal(candidate.contextMatch, 1, `同标签行 contextMatch 应恒为 1：${JSON.stringify({ intent: candidate.evidence[0].intent, contextMatch: candidate.contextMatch })}`)
    }
    assertJsonStable(on, 'on 档弱相关回执 JSON 往返后应语义一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('4) 技能不再从 intent 召回早退（0.37 P3）：shadow 与 off 候选一致；usage.shadow 存在且与普通路径同形', () => {
  const dataDir = tempDir('skill')
  try {
    makeSkill(dataDir, {
      slug: 'deck-page-skill',
      name: '课件插页版式',
      description: '修改 PPTX 课件某一页的版式与插页',
    })
    recordAll(dataDir, [
      { intent: '修改 PPTX 课件某一页的版式与插页', action: '克隆页再改字', context: ['课件', '版式', '插页'] },
    ])
    const intent = '修改 PPTX 课件某一页的版式与插页'
    const context = ['课件', '版式']
    const off = recallTool(dataDir, 'off').execute({ intent, context, limit: 5 }, AGENT)
    const shadow = recallTool(dataDir, 'shadow').execute({ intent, context, limit: 5 }, AGENT)

    assert.equal(off.mode, 'evidence', `0.37 P3 后技能不再从 intent 召回早退：${off.mode}`)
    assert.equal(shadow.mode, off.mode, 'shadow 不得改变召回模式')
    assert.equal(shadow.skill, undefined, '技能目录存在也不应随 intent 召回返回正文')
    assert.deepEqual(shadow.candidates, off.candidates, '候选必须与 off 完全一致')
    assert.ok(shadow.candidates.length > 0, '经验候选应正常返回')

    const rows = recallUsage(dataDir)
    const offRow = rows[rows.length - 2]
    const shadowRow = rows[rows.length - 1]
    assert.equal(offRow.mode, 'evidence', `usage.mode 应记录普通召回：${offRow.mode}`)
    assert.equal(offRow.skill, undefined)
    assert.equal(appliedOf(offRow), undefined, `off 路径不应写 tagRankApplied：${JSON.stringify(offRow.shadow)}`)

    const applied = appliedOf(shadowRow)
    assert.ok(applied, `没有写 usage.shadow.tagRankApplied：${JSON.stringify(shadowRow)}`)
    // 0.37：课件/版式/插页 由「写入即登记」归主题面（object 面已删），自动抽词即这三个。
    assert.deepEqual(applied, { mode: 'shadow', queryTags: ['课件', '版式', '插页'], action: 0, explicit: 2, merged: 2 })
    assert.deepEqual(keysOf(applied), ['action', 'explicit', 'merged', 'mode', 'queryTags'], 'tagRankApplied 字段应与普通路径同形')
    assert.deepEqual(keysOf(shadowRow.shadow), ['tagRankApplied'], 'usage.shadow 结构应与普通路径同形')

    // 同目录再走一次普通路径：两条 tagRankApplied 的键集合与字段类型必须同形。
    recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, limit: 3 }, AGENT)
    const normalApplied = appliedOf(lastRecallUsage(dataDir))
    assert.ok(normalApplied, '普通路径应落 tagRankApplied')
    assert.deepEqual(keysOf(normalApplied), keysOf(applied), '技能路径与普通路径的 tagRankApplied 键集合应一致')
    for (const key of keysOf(applied)) {
      assert.equal(typeof normalApplied[key], typeof applied[key], `字段 ${key} 类型不一致`)
    }

    // 技能早退 + tagShadow 同时开启：usage.shadow 要把旧影子字段与 tagRankApplied 合在一起，候选仍不变。
    const both = toolOf(makeTools(dataDir, { tagRank: 'shadow', tagShadow: true }), 'engram_recall')
      .execute({ intent, context, limit: 5 }, AGENT)
    assert.deepEqual(both.candidates, shadow.candidates, '技能路径开 tagShadow 也不该改变候选')
    const bothShadow = lastRecallUsage(dataDir).shadow
    assert.deepEqual(keysOf(bothShadow), ['overlapAt5', 'tagRankApplied', 'tagTop', 'typeTop'], `技能路径组合影子字段不合约：${JSON.stringify(bothShadow)}`)
    assert.deepEqual(bothShadow.tagRankApplied, applied, '组合影子里的 tagRankApplied 应与纯 tagRank shadow 一致')

    // 回执 JSON 往返：业务字段一致（0.37 P3 后普通召回回执不再带 skill 字段）。
    const back = jsonRoundTrip(shadow)
    assert.equal(back.mode, shadow.mode)
    assert.deepEqual(back.candidates, shadow.candidates, '回执 JSON 往返后候选应一致')
    assert.equal(shadow.pending, undefined, 'characterization：回执显式带了 pending: undefined')
    assert.equal(shadow.verdicts, undefined, 'characterization：回执显式带了 verdicts: undefined')
    assert.deepEqual(Object.keys(back), Object.keys(shadow).filter((key) => shadow[key] !== undefined), 'JSON 往返会丢掉值为 undefined 的键')
    assert.deepEqual(jsonRoundTrip(applied), applied, '技能路径 tagRankApplied JSON 往返后应完全一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('5) 真冷档：shadow/off/on cold 候选逐字段一致且不为 0；cold 不写 tagRankApplied', () => {
  const dataDir = tempDir('cold')
  try {
    const record = toolOf(makeTools(dataDir), 'engram_record')
    for (let index = 0; index < 40; index += 1) {
      record.execute({
        intent: `冷链仓储盘点批次 ${index} 核对差异`,
        action: `按批次 ${index} 逐项核对并记录`,
        context: ['仓储', '盘点'],
        outcome: index % 3 === 0 ? 'failed' : 'success',
      }, AGENT)
    }
    // 用缩小的容量闸把大部分行压进冷档（与 shard-compact 用例同一套公开 store 写入参数）。
    writeStore(dataDir, readStore(dataDir), { compact: { maxBucketBytes: 2048, hotMaxBytes: 6144, nMax: 8, maxRounds: 64 } })

    const intent = '冷链仓储盘点批次 核对差异'
    const off = recallTool(dataDir, 'off').execute({ intent, cold: true, limit: 5 }, AGENT)
    const shadow = recallTool(dataDir, 'shadow').execute({ intent, cold: true, limit: 5 }, AGENT)
    const on = recallTool(dataDir, 'on').execute({ intent, cold: true, limit: 5 }, AGENT)

    assert.equal(off.cold, true, 'cold 回执应带 cold: true')
    assert.match(String(off.note || ''), /冷档查询/u)
    assert.ok(off.candidates.length > 0, '夹具没有产生冷档候选（容量闸未生效）：cold 对照无意义')
    assert.deepEqual(shadow.candidates, off.candidates, 'cold 下 shadow 与 off 的候选必须完全一致')
    assert.deepEqual(on.candidates, off.candidates, 'cold 恒为 off，on 档候选也应一致')

    const rows = recallUsage(dataDir)
    for (const row of rows.slice(-3)) {
      assert.equal(row.cold, true, `cold 调用的 usage 应标 cold：${JSON.stringify(row)}`)
      assert.equal(appliedOf(row), undefined, `cold 模式恒为 off，不应写 tagRankApplied：${JSON.stringify(row.shadow)}`)
    }

    assert.deepEqual(jsonRoundTrip(shadow), shadow, 'cold 回执 JSON 往返后应完全一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('6) shadowReport 独立对账：样本/中位数/比例/标签计数/覆盖率都能从 readUsage 复算，且只读、按目录隔离', () => {
  const dataDir = tempDir('report')
  const otherDir = tempDir('report-other')
  try {
    // 覆盖率夹具：2 条带动作面标签、1 条无标签、1 条只有主题面标签（无动作面）。
    recordAll(dataDir, [
      { intent: '覆盖度夹具甲', action: '甲做法', context: ['代码', '提交'] },
      { intent: '覆盖度夹具乙', action: '乙做法', context: ['课件', '编写'] },
      { intent: '覆盖度夹具丙', action: '丙做法' },
      { intent: '覆盖度夹具丁', action: '丁做法', context: ['代码'] },
    ])
    // 独立对账夹具：5 个 number 样本 + 4 个非 number 干扰 + 2 条 tagRankApplied（一条对象、一条 null）。
    writeUsageRows(dataDir, [
      { tool: 'engram_recall', shadow: { overlapAt5: 1 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 4 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 2 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 3 } },
      { tool: 'x', shadow: { overlapAt5: null } },
      { tool: 'x', shadow: { overlapAt5: '4' } },
      { tool: 'x', shadow: { overlapAt5: false } },
      { tool: 'x', shadow: {} },
      { tool: 'x', shadow: 'not-an-object' },
      { tool: 'x', shadow: { tagRankApplied: { mode: 'shadow' } } },
      { tool: 'x', shadow: { tagRankApplied: null } },
    ])
    // 再追加一条真实 shadow 召回行：报表的 tagRankSamples 也要能把它算进去。
    recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, limit: 3 }, AGENT)

    const before = readUsage(dataDir, 5000).length
    const report = shadowReport(dataDir)
    const after = readUsage(dataDir, 5000).length
    assert.equal(after, before, 'shadowReport 只读，不应写 usage')

    const usage = readUsage(dataDir, 5000)
    const numeric = usage
      .filter((row) => row && row.shadow && typeof row.shadow.overlapAt5 === 'number' && Number.isFinite(row.shadow.overlapAt5))
      .map((row) => row.shadow.overlapAt5)
    const expectedMedian = medianOf(numeric)
    // R4 修复后同步（0.25.0）：只有「非 null 对象」才计入 tagRankSamples，null 行不进分母。
    const tagRankRows = usage.filter((row) => row && row.shadow && typeof row.shadow === 'object'
      && row.shadow.tagRankApplied !== null && typeof row.shadow.tagRankApplied === 'object')

    assert.equal(report.samples, numeric.length, `samples 应只数 number 的 overlapAt5：${JSON.stringify(report)}`)
    assert.equal(report.samples, 5, '非 number 的 overlapAt5 不应虚增样本')
    assert.equal(report.overlapMedian, expectedMedian, 'overlapMedian 应与 readUsage 复算结果一致')
    assert.equal(report.overlapMedian, 3, '1/2/3/4/5 的中位数应为 3')
    assert.equal(report.overlapRatio, round4(expectedMedian / 5), 'overlapRatio 应为中位数 / 5')
    assert.equal(report.overlapRatio, 0.6)
    assert.equal(report.tagRankSamples, tagRankRows.length, 'tagRankSamples 应与 readUsage 复算结果一致')
    assert.equal(report.tagRankSamples, 2, '一条捏造对象 + 一条真实 shadow 召回 = 2（null 行不计）')
    // 0.37：objectAction 字段名保留，语义改为「带动作面标签的经验数」：甲(提交)、乙(编写) 各 1 条。
    assert.deepEqual(report.coverage, { visible: 4, objectAction: 2, noTags: 1, ratio: 0.5 }, '覆盖率应与库逐项对账')
    assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
    assert.equal(report.overlapRatio >= report.thresholds.overlap, true, '0.6 恰好触达阈值（比较的是比例不是条数）')
    assert.deepEqual(jsonRoundTrip(report), report, 'shadowReport 结果 JSON 往返后应完全一致')

    // 目录隔离：别的目录的样本不能混进来。
    writeUsageRows(otherDir, [
      { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
    ])
    const other = shadowReport(otherDir)
    assert.equal(other.samples, 3)
    assert.equal(other.overlapMedian, 5)
    assert.equal(other.overlapRatio, 1)
    assert.deepEqual(shadowReport(dataDir), report, '算过别的目录后，本目录报表不应漂移')

    // 空 dataDir / 空白串：返回 noDataDir，不能退回 cwd 或上一次目录。
    for (const empty of ['', '   ', null, undefined]) {
      const blank = shadowReport(empty)
      assert.equal(blank.noDataDir, true, `dataDir=${JSON.stringify(empty)} 应返回 noDataDir`)
      assert.equal(blank.samples, 0)
      assert.equal(blank.overlapMedian, null)
      assert.equal(blank.overlapRatio, null)
      assert.deepEqual(blank.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
    }
    // 合法但空目录：不抛错、不写盘，覆盖率分母为 0 时 ratio 为 null。
    const emptyDir = tempDir('report-empty')
    try {
      const emptyReport = shadowReport(emptyDir)
      assert.equal(emptyReport.samples, 0)
      assert.equal(emptyReport.overlapMedian, null)
      assert.equal(emptyReport.coverage.ratio, null)
      assert.equal(emptyReport.storeError, undefined)
      assert.equal(fs.existsSync(path.join(emptyDir, 'usage.jsonl')), false, '影子报表不应在空目录写 usage')
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true })
    }

    // 空 dataDir 不能退回 cwd：把 cwd 换到有样本的目录，空串仍必须返回 noDataDir 且 samples=0。
    const cwdProbe = tempDir('report-cwd')
    const previousCwd = process.cwd()
    try {
      writeUsageRows(cwdProbe, [{ tool: 'engram_recall', shadow: { overlapAt5: 5 } }])
      process.chdir(cwdProbe)
      const blank = shadowReport('')
      assert.equal(blank.noDataDir, true, '空 dataDir 应返回 noDataDir')
      assert.equal(blank.samples, 0, '空 dataDir 不应读 cwd 里的 usage')
    } finally {
      process.chdir(previousCwd)
      fs.rmSync(cwdProbe, { recursive: true, force: true })
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(otherDir, { recursive: true, force: true })
  }
})
