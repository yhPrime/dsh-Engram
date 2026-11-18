/**
 * 0.25.0 第 3 轮 · 黑盒测试（公开入口回归）
 *
 * 本轮只从公开入口看行为：createTools 暴露的 exp_record / exp_recall 执行函数、
 * store.js 的 readUsage / readStore、tag-rank.js 的 shadowReport。不读内部函数、不看源码分支。
 *
 * 覆盖（对应 R3 分工）：
 *  1) 显式 context=[] 与不传 context 必须不同：前者 merged=0，后者 merged=自动标签数；
 *  2) 显式全非法（null/空白/非字符串）与不传必须不同；且「先滤后切」保住第 9 个合法标签；
 *  3) on 档无上下文语义：context=[] 时没有 contextMatch 字段；不传时有自动标签的 contextMatch；
 *  4) on 档显式合法 context：候选不为 0，同标签行 contextMatch=1、半命中 0.5、未命中 0；
 *  5) 技能命中早退路径的 usage.shadow 结构（tagRankApplied 与 tagShadow 组合）与影子报表计数；
 *  6) 回执 JSON 往返：on / shadow / 技能回执无 NaN/Infinity，业务字段与影子字段语义一致；
 *  7) weak 弱相关清空语义：off/shadow 清空；on 无上下文也清空，on 有自动标签则保留；
 *  8) shadowReport 与 readUsage 独立对账：0–5 闭区间、越界与非数字剔除、中位数/比例/样本/标签计数。
 *
 * 纪律：写入/召回只走工具执行函数；临时目录全部落在 os.tmpdir()，不碰真实经验库 .exp。
 *
 * Run: node --test kernel/tests/iter-0250-r3-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createTools } from '../engine.js'
import { readStore, readUsage, visibleExperiences } from '../store.js'
import { shadowReport } from '../tag-rank.js'

/* ---------------------------------------------------------------- 公共夹具 */

const AGENT = { agent: { id: 'blackbox-0250-r3' } }
const NORMAL_QUERY = 'DSH插件 提交 校验'
/** 普通命中：三条与查询词面相近、一条无关（无关条保证「有候选」不是恒真）。 */
const NORMAL_ROWS = [
  { intent: 'DSH插件提交前跑一遍测试', action: '跑 node --test', context: ['代码', '提交'] },
  { intent: 'DSH插件提交到仓库', action: '推送提交', context: ['提交'] },
  { intent: 'DSH插件提交后校验结果', action: '读日志', context: ['校验'] },
  { intent: '研学课课件插页版式', action: '改版式', context: ['课件', '版式'] },
]

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0250-r3-${label}-`))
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
  const record = toolOf(makeTools(dataDir), 'exp_record')
  return rows.map((row) => record.execute({ ...row, outcome: row.outcome || 'success' }, AGENT))
}

function recallTool(dataDir, tagRank, extra = {}) {
  return toolOf(makeTools(dataDir, tagRank === undefined ? { ...extra } : { tagRank, ...extra }), 'exp_recall')
}

function recallUsage(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && row.tool === 'exp_recall')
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

function medianOf(values) {
  const sorted = values.slice().sort((left, right) => left - right)
  if (sorted.length === 0) return null
  if (sorted.length % 2 === 1) return sorted[(sorted.length - 1) / 2]
  return (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2
}

function jsonRoundTrip(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * 对齐 JSON 往返后的形状：递归去掉 undefined 键，并把 -0 归一成 0
 * （JSON 不保留 undefined，`-0` 序列化成 `0`，两者都不算语义漂移）。
 */
function canonicalJsonValue(value) {
  if (typeof value === 'number') return Object.is(value, -0) ? 0 : value
  if (Array.isArray(value)) return value.map((item) => canonicalJsonValue(item))
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = canonicalJsonValue(item)
    }
    return out
  }
  return value
}

/**
 * JSON 语义断言：往返后的值必须与「去掉 undefined、-0 归一后的原值」完全一致。
 * 这同时能抓出 NaN / Infinity（JSON 会把它们变成 null）和函数等不可 JSON 化的值。
 */
function assertJsonSemantics(value, message) {
  assert.deepEqual(jsonRoundTrip(value), canonicalJsonValue(value), message)
}

function candidateById(output, id) {
  return (output.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === id))
}

function evidenceIds(output) {
  return (output.candidates || []).flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id)).sort()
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

test('1) shadow 入口：不传 context 与 context=[] 必须不同（merged=自动标签数 vs 0），候选不受影响', () => {
  const dataDir = tempDir('empty-shadow')
  try {
    recordAll(dataDir, NORMAL_ROWS)
    const off = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)

    const noContext = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)
    const noContextApplied = appliedOf(lastRecallUsage(dataDir))
    const emptyContext = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: [], limit: 5 }, AGENT)
    const emptyApplied = appliedOf(lastRecallUsage(dataDir))

    // 影子模式本身不改候选（R2 已覆盖，这里作为「差异只发生在标签层」的对照）。
    assert.deepEqual(noContext.candidates, off.candidates, 'shadow 不传 context 时候选应与 off 一致')
    assert.deepEqual(emptyContext.candidates, noContext.candidates, 'context=[] 只应改变标签层，不应改变 shadow 候选')

    assert.equal(noContextApplied.mode, 'shadow')
    assert.ok(Array.isArray(noContextApplied.queryTags) && noContextApplied.queryTags.length > 0, `不传 context 时 queryTags 应来自自动抽词：${JSON.stringify(noContextApplied)}`)
    assert.equal(noContextApplied.explicit, 0)
    assert.equal(noContextApplied.merged, noContextApplied.queryTags.length, `不传 context 时 merged 必须等于自动标签数：${JSON.stringify(noContextApplied)}`)
    assert.ok(noContextApplied.merged > 0)

    assert.equal(emptyApplied.mode, 'shadow')
    assert.equal(emptyApplied.explicit, 0)
    assert.equal(emptyApplied.merged, 0, `显式 context=[] 时 merged 必须为 0，不能回退到自动标签：${JSON.stringify(emptyApplied)}`)
    assert.deepEqual(emptyApplied.queryTags, noContextApplied.queryTags, 'queryTags 记录的是自动抽词，两种调用应一致')
    assert.notEqual(emptyApplied.merged, noContextApplied.merged, 'context=[] 与不传 context 的 merged 必须不同')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('2) on 入口：不传 context 走自动标签（有 contextMatch），context=[] 是无上下文（无 contextMatch）', () => {
  const dataDir = tempDir('empty-on')
  try {
    recordAll(dataDir, NORMAL_ROWS)
    const noContext = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const emptyContext = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: [], limit: 5, detail: true }, AGENT)

    assert.ok(noContext.candidates.length > 0, '普通命中夹具下 on 不传 context 应有候选')
    for (const candidate of noContext.candidates) {
      assert.equal(typeof candidate.contextMatch, 'number', `on 不传 context 应带自动标签算出的 contextMatch：${JSON.stringify(candidate.evidence[0])}`)
      assert.ok(candidate.contextMatch > 0 && candidate.contextMatch <= 1, `contextMatch 应在 (0,1]：${candidate.contextMatch}`)
    }

    assert.equal(emptyContext.candidates.length, noContext.candidates.length, 'context=[] 只应改变上下文语义，不应改变候选数量')
    assert.deepEqual(evidenceIds(emptyContext), evidenceIds(noContext), 'context=[] 与不传 context 的候选集合应一致')
    for (const candidate of emptyContext.candidates) {
      assert.equal('contextMatch' in candidate, false, `on + context=[] 属无上下文，候选不应有 contextMatch：${JSON.stringify(candidate)}`)
      for (const evidence of candidate.evidence) {
        assert.equal('contextMatch' in evidence, false, `on + context=[] 时证据也不应有 contextMatch：${JSON.stringify(evidence)}`)
      }
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('3) 显式全非法 context 与不传不同；先滤后切保住第 9 个合法标签', () => {
  const dataDir = tempDir('invalid-context')
  try {
    recordAll(dataDir, NORMAL_ROWS)
    const omitted = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)
    const omittedApplied = appliedOf(lastRecallUsage(dataDir))

    const invalid = recallTool(dataDir, 'shadow').execute({
      intent: NORMAL_QUERY,
      // 数组里全是空值/非字符串：过滤后一个标签都不剩，但「给过 context」这件事必须被记住。
      context: [null, '', '   ', 42, true, { tag: '代码' }],
      limit: 5,
    }, AGENT)
    const invalidApplied = appliedOf(lastRecallUsage(dataDir))
    // 影子只记录「会加什么标签」，不改召回：同一份 args.context 下 shadow 候选必须与 off 一致。
    const offInvalid = recallTool(dataDir, 'off').execute({
      intent: NORMAL_QUERY,
      context: [null, '', '   ', 42, true, { tag: '代码' }],
      limit: 5,
    }, AGENT)
    assert.deepEqual(invalid.candidates, offInvalid.candidates, '全非法 context 下 shadow 候选必须与 off 一致（影子不改召回）')
    assert.equal(invalidApplied.explicit, 0, `全非法 context 的 explicit 应为 0：${JSON.stringify(invalidApplied)}`)
    assert.equal(invalidApplied.merged, 0, `全非法 context 与空数组同义：merged 必须为 0，不能回退自动标签：${JSON.stringify(invalidApplied)}`)
    assert.deepEqual(invalidApplied.queryTags, omittedApplied.queryTags, 'queryTags 仍只来自自动抽词')
    assert.notEqual(invalidApplied.merged, omittedApplied.merged, '全非法 context 与不传 context 必须不同')

    // 先滤后切：前 8 项全是空值，第 9 项才合法——若先切后滤会把「代码」丢掉。
    const ninth = recallTool(dataDir, 'shadow').execute({
      intent: NORMAL_QUERY,
      context: ['', '', '', '', '', '', '', '', '代码'],
      limit: 5,
    }, AGENT)
    const ninthApplied = appliedOf(lastRecallUsage(dataDir))
    assert.equal(ninthApplied.explicit, 1, `第 9 个合法标签必须保留（先滤后切）：${JSON.stringify(ninthApplied)}`)
    assert.equal(ninthApplied.merged, 1, `第 9 个合法标签应计入 merged：${JSON.stringify(ninthApplied)}`)
    const offNinth = recallTool(dataDir, 'off').execute({
      intent: NORMAL_QUERY,
      context: ['', '', '', '', '', '', '', '', '代码'],
      limit: 5,
    }, AGENT)
    assert.deepEqual(ninth.candidates, offNinth.candidates, '同一份 args.context 下 shadow 候选必须与 off 一致')

    // 非数组但显式给了（字符串）：仍算显式，semantics 与数组一致。
    recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: '代码', limit: 5 }, AGENT)
    const singleApplied = appliedOf(lastRecallUsage(dataDir))
    assert.equal(singleApplied.explicit, 1, `显式字符串 context 应按一个标签计：${JSON.stringify(singleApplied)}`)
    assert.equal(singleApplied.merged, 1)

    // on + 全非法：与 context=[] 同义，没有任何 contextMatch。
    const onInvalid = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: [null, '', ' ', 0], limit: 5, detail: true }, AGENT)
    assert.ok(onInvalid.candidates.length > 0)
    for (const candidate of onInvalid.candidates) {
      assert.equal('contextMatch' in candidate, false, 'on + 全非法 context 不应有 contextMatch')
    }

    // on + 第 9 个合法标签：分母只有 1 个标签，含「代码」的行 contextMatch=1。
    const onNinth = recallTool(dataDir, 'on').execute({
      intent: NORMAL_QUERY,
      context: ['', '', '', '', '', '', '', '', '代码'],
      limit: 5,
      detail: true,
    }, AGENT)
    assert.ok(onNinth.candidates.length > 0)
    assert.ok(onNinth.candidates.every((candidate) => typeof candidate.contextMatch === 'number'), 'on + 第 9 个合法标签应按 1 个标签计算 contextMatch')
    assert.ok(onNinth.candidates.some((candidate) => candidate.contextMatch === 1), '含「代码」的行 contextMatch 应为 1/1=1')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('4) on 档显式合法 context：候选不为 0；同标签行=1、半命中=0.5、未命中=0', () => {
  const dataDir = tempDir('explicit-on')
  try {
    const receipts = recordAll(dataDir, [
      { intent: 'DSH插件提交前跑测试', action: '跑测试', context: ['代码', '提交'] },
      { intent: 'DSH插件提交并校验', action: '一起提交', context: ['代码', '提交', '校验'] },
      { intent: 'DSH插件提交后只改代码', action: '改代码', context: ['代码'] },
      { intent: 'DSH插件提交前校验代码', action: '核对代码', context: ['校验'] },
    ])
    const on = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: ['代码', '提交'], limit: 5, detail: true }, AGENT)

    assert.ok(on.candidates.length > 0, 'on 档显式 context 下候选数不能为 0')
    assert.equal(on.candidates.length, 4, `四条夹具都应进入候选：${JSON.stringify((on.candidates || []).map((c) => c.evidence[0].intent))}`)

    const both = [receipts[0].id, receipts[1].id].map((id) => candidateById(on, id))
    assert.ok(both.every((candidate) => candidate !== undefined), '同标签行应都在 on 候选里')
    assert.deepEqual(both.map((candidate) => candidate.contextMatch), [1, 1], '显式标签全命中的同标签行 contextMatch 应恒为 1')
    assert.equal(candidateById(on, receipts[2].id).contextMatch, 0.5, '只命中一半显式标签应为 1/2=0.5（分母不含自动标签）')
    assert.equal(candidateById(on, receipts[3].id).contextMatch, 0, '未命中显式标签应为 0（自动抽出的「校验」不参与 on 分母）')

    const matches = on.candidates.map((candidate) => candidate.contextMatch)
    assert.deepEqual(matches.slice().sort((left, right) => right - left), matches, `contextMatch 高的候选应排在前：${JSON.stringify(matches)}`)
    assertJsonSemantics(on, 'on 档显式 context 回执 JSON 往返后应语义一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('5) 技能命中早退：usage.shadow 结构齐全（tagRankApplied + overlapAt5/tagTop/typeTop），候选与 off 一致', () => {
  const dataDir = tempDir('skill-shadow')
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
    const explicit = ['课件', '版式']

    const off = recallTool(dataDir, 'off').execute({ intent, context: explicit, limit: 5, detail: true }, AGENT)
    const shadow = recallTool(dataDir, 'shadow', { tagShadow: true }).execute({ intent, context: explicit, limit: 5, detail: true }, AGENT)
    assert.match(String(off.mode), /^skill/, `夹具应命中技能早退分支：${off.mode}`)
    assert.equal(shadow.mode, off.mode, 'shadow 不得改变技能命中模式')
    assert.equal(shadow.skill && shadow.skill.id, 'deck-page-skill')
    assert.deepEqual(shadow.candidates, off.candidates, '技能早退分支的候选必须与 off 完全一致')

    const shadowRow = lastRecallUsage(dataDir)
    assert.equal(shadowRow.mode, off.mode, `技能路径的 usage.mode 应记录技能模式：${shadowRow.mode}`)
    assert.equal(shadowRow.skill, 'deck-page-skill')
    assert.deepEqual(keysOf(shadowRow.shadow), ['overlapAt5', 'tagRankApplied', 'tagTop', 'typeTop'], `技能路径组合影子字段不合约：${JSON.stringify(shadowRow.shadow)}`)

    const applied = appliedOf(shadowRow)
    assert.deepEqual(keysOf(applied), ['explicit', 'merged', 'mode', 'queryTags'], `tagRankApplied 字段不合约：${JSON.stringify(applied)}`)
    assert.equal(applied.mode, 'shadow')
    assert.equal(applied.explicit, 2, `显式 context 应计 2 个标签：${JSON.stringify(applied)}`)
    assert.equal(applied.merged, 2, `显式 context 存在时 merged 必须等于 explicit：${JSON.stringify(applied)}`)
    assert.ok(Array.isArray(applied.queryTags) && applied.queryTags.includes('PPT'), `queryTags 应只来自自动抽词：${JSON.stringify(applied.queryTags)}`)
    assert.equal(JSON.stringify(applied.queryTags).includes('代码'), false, '显式标签不应混进 queryTags')

    const shadowUsage = shadowRow.shadow
    assert.equal(typeof shadowUsage.overlapAt5, 'number', `技能路径 overlapAt5 应为数字：${JSON.stringify(shadowUsage)}`)
    assert.ok(shadowUsage.overlapAt5 >= 0 && shadowUsage.overlapAt5 <= 5)
    assert.ok(Array.isArray(shadowUsage.tagTop) && shadowUsage.tagTop.length <= 5, `tagTop 应为 ≤5 的数组：${JSON.stringify(shadowUsage.tagTop)}`)
    assert.ok(shadowUsage.tagTop.every((id) => typeof id === 'string' && id !== ''), 'tagTop 只应存 id 字符串')
    assert.ok(Array.isArray(shadowUsage.typeTop) && shadowUsage.typeTop.length <= 5, `typeTop 应为 ≤5 的数组：${JSON.stringify(shadowUsage.typeTop)}`)
    assert.ok(shadowUsage.typeTop.every((id) => typeof id === 'string' && id !== ''), 'typeTop 只应存 id 字符串')
    assert.equal(shadowUsage.overlapAt5, shadowUsage.tagTop.filter((id) => shadowUsage.typeTop.includes(id)).length, 'overlapAt5 必须等于 tagTop 与 typeTop 的交集数')
    assert.equal(shadowUsage.overlapAt5, shadow.tagShadow.overlapAt5, 'usage 与回执的 overlapAt5 应一致')

    assert.deepEqual(keysOf(shadow.tagShadow), ['overlapAt5', 'queryTags', 'tagTop', 'typeRoutingTop'], `回执 tagShadow 结构不合约：${JSON.stringify(shadow.tagShadow)}`)
    assert.equal(shadow.tagShadow.tagTop.length <= 5, true)
    assert.equal(shadow.tagShadow.typeRoutingTop.length <= 5, true)

    // 技能路径 + 显式 context=[]：仍要落 tagRankApplied，且按「无上下文」记 merged=0。
    const offEmpty = recallTool(dataDir, 'off').execute({ intent, context: [], limit: 5, detail: true }, AGENT)
    const shadowEmpty = recallTool(dataDir, 'shadow', { tagShadow: true }).execute({ intent, context: [], limit: 5, detail: true }, AGENT)
    assert.deepEqual(shadowEmpty.candidates, offEmpty.candidates, '技能路径 context=[] 下 shadow 候选也不得偏离 off')
    const emptyRow = lastRecallUsage(dataDir)
    assert.deepEqual(keysOf(emptyRow.shadow), ['overlapAt5', 'tagRankApplied', 'tagTop', 'typeTop'])
    const emptyApplied = appliedOf(emptyRow)
    assert.equal(emptyApplied.explicit, 0, `技能路径 context=[] 的 explicit 应为 0：${JSON.stringify(emptyApplied)}`)
    assert.equal(emptyApplied.merged, 0, `技能路径 context=[] 的 merged 必须为 0：${JSON.stringify(emptyApplied)}`)
    assert.ok(emptyApplied.queryTags.length > 0, '技能路径 context=[] 的 queryTags 仍记录自动抽词')

    // 技能路径的 usage.shadow 要能被影子报表独立数到。
    const usage = recallUsage(dataDir)
    // R4 修复后同步（0.25.0）：独立口径只认「非 null 对象」的 tagRankApplied。
    const withApplied = usage.filter((row) => row && row.shadow && typeof row.shadow === 'object'
      && row.shadow.tagRankApplied !== null && typeof row.shadow.tagRankApplied === 'object')
    const report = shadowReport(dataDir)
    assert.equal(report.tagRankSamples, withApplied.length, '技能路径的 tagRankApplied 必须计入 shadowReport.tagRankSamples')
    assert.equal(report.tagRankSamples, 2, `off 行不带 shadow；shadow 与 context=[] 两次技能调用各一条：${report.tagRankSamples}`)
    assert.equal(report.samples, 2, '技能路径的 overlapAt5 必须计入 shadowReport.samples')

    assertJsonSemantics(shadowUsage, '技能路径 usage.shadow JSON 往返后应语义一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('6) 回执 JSON 往返：on/shadow/技能三类无 NaN/Infinity，业务字段与影子字段语义一致', () => {
  const normalDir = tempDir('json-normal')
  const skillDir = tempDir('json-skill')
  try {
    recordAll(normalDir, NORMAL_ROWS)
    const on = recallTool(normalDir, 'on').execute({ intent: NORMAL_QUERY, context: ['代码', '提交'], limit: 5, detail: true }, AGENT)
    const shadow = recallTool(normalDir, 'shadow').execute({ intent: NORMAL_QUERY, context: [], limit: 5, detail: true }, AGENT)
    const applied = appliedOf(lastRecallUsage(normalDir))

    assertJsonSemantics(on, 'on 回执 JSON 往返后应语义一致（不得有 NaN/Infinity/函数）')
    assertJsonSemantics(shadow, 'shadow 回执 JSON 往返后应语义一致')
    assert.deepEqual(jsonRoundTrip(applied), applied, 'tagRankApplied JSON 往返后应完全一致')
    const shadowUsage = lastRecallUsage(normalDir).shadow
    assert.deepEqual(jsonRoundTrip(shadowUsage), shadowUsage, 'usage.shadow JSON 往返后应完全一致')

    // 业务投影必须原样穿过 JSON：模式、候选 id 顺序、contextMatch。
    const onBack = jsonRoundTrip(on)
    assert.equal(onBack.mode, on.mode)
    assert.deepEqual(evidenceIds(onBack), evidenceIds(on), 'on 回执往返后候选 id 顺序应一致')
    assert.deepEqual(onBack.candidates.map((candidate) => candidate.contextMatch), on.candidates.map((candidate) => candidate.contextMatch), 'on 回执往返后 contextMatch 应一致')
    const shadowBack = jsonRoundTrip(shadow)
    assert.deepEqual(shadowBack.candidates, canonicalJsonValue(shadow.candidates), 'shadow 回执往返后候选应一致（-0 归一为 0）')

    // 技能回执：业务字段往返一致；pending/verdicts 当前显式带 undefined（characterization）。
    makeSkill(skillDir, {
      slug: 'deck-page-skill',
      name: '课件插页版式',
      description: '修改 PPTX 课件某一页的版式与插页',
    })
    recordAll(skillDir, [
      { intent: '修改 PPTX 课件某一页的版式与插页', action: '克隆页再改字', context: ['课件', '版式', '插页'] },
    ])
    const skill = recallTool(skillDir, 'shadow', { tagShadow: true }).execute({ intent: '修改 PPTX 课件某一页的版式与插页', context: ['课件', '版式'], limit: 5, detail: true }, AGENT)
    assert.match(String(skill.mode), /^skill/)
    assertJsonSemantics(skill, '技能回执 JSON 往返后应语义一致')
    assert.equal(Object.keys(skill).includes('pending'), true, 'characterization：技能回执显式带 pending 键')
    assert.equal(skill.pending, undefined, 'characterization：技能回执的 pending 为 undefined')
    assert.equal(Object.keys(skill).includes('verdicts'), true, 'characterization：技能回执显式带 verdicts 键')
    assert.equal(skill.verdicts, undefined, 'characterization：技能回执的 verdicts 为 undefined')
    const skillBack = jsonRoundTrip(skill)
    assert.equal('pending' in skillBack, false, 'JSON 往返会丢掉值为 undefined 的键（pending）')
    assert.equal('verdicts' in skillBack, false, 'JSON 往返会丢掉值为 undefined 的键（verdicts）')
    assert.deepEqual(skillBack.candidates, canonicalJsonValue(skill.candidates), '技能回执往返后候选应一致（-0 归一为 0）')
    assert.equal(skillBack.skill.id, skill.skill.id)
    assert.deepEqual(jsonRoundTrip(skill.tagShadow), skill.tagShadow, '技能回执 tagShadow JSON 往返后应完全一致')
  } finally {
    fs.rmSync(normalDir, { recursive: true, force: true })
    fs.rmSync(skillDir, { recursive: true, force: true })
  }
})

test('7) weak 弱相关：off/shadow 清空候选；on 无上下文也清空，on 有自动标签则保留', () => {
  const dataDir = tempDir('weak')
  try {
    // 三条行与查询词面都不相关（最高相似度 <0.2），action 共享「版式」让它们过召回门槛，
    // 这样才能进入「weak 且 topSimilarity<0.2 清空候选」的分支。
    recordAll(dataDir, [
      { intent: '园艺修剪月季枝条', action: '手工调版式', context: ['研学课', '课件', '编写', '插页', '版式'] },
      { intent: '编写之外的工作', action: '手工调版式', context: ['研学课', '课件', '编写', '插页', '版式'] },
      { intent: '手机贴膜', action: '手工调版式', context: ['研学课', '课件', '编写', '插页', '版式'] },
    ])
    const intent = '研学课课件 编写 插页 版式 修改'

    // on + 显式空数组 = 没有上下文（merged=0，标签层没有贡献）：仍应清空弱相关噪声候选。
    const onEmpty = recallTool(dataDir, 'on').execute({ intent, context: [], limit: 5, detail: true }, AGENT)
    assert.equal(onEmpty.weak, true, '夹具应落在 weak 分支')
    assert.equal(onEmpty.candidates.length, 0, 'on + context=[] 属无上下文，仍应清空弱相关噪声候选')

    // on + 不传 context = 自动标签（merged>0，标签层确有贡献）：应跳过清空。
    const onAuto = recallTool(dataDir, 'on').execute({ intent, limit: 5, detail: true }, AGENT)
    assert.equal(onAuto.weak, true, 'on 仍应如实报告 weak')
    assert.ok(onAuto.candidates.length > 0, 'on + 自动标签（merged>0）应跳过清空，候选数不能为 0')
    for (const candidate of onAuto.candidates) {
      assert.equal(typeof candidate.contextMatch, 'number', '自动标签参与时应有 contextMatch')
    }

    // off / shadow 不受标签层影响，仍走原有清空。
    const shadow = recallTool(dataDir, 'shadow').execute({ intent, limit: 5, detail: true }, AGENT)
    assert.equal(shadow.weak, true)
    assert.equal(shadow.candidates.length, 0, 'shadow 不得绕过 weak 清空')
    const off = recallTool(dataDir, 'off').execute({ intent, limit: 5, detail: true }, AGENT)
    assert.equal(off.weak, true)
    assert.equal(off.candidates.length, 0, 'off 档 weak+topSimilarity<0.2 应清空候选')
    assert.ok(Number(off.topSimilarity) < 0.2, `夹具最高相似度应 <0.2：${off.topSimilarity}`)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('8) shadowReport 与 readUsage 独立对账：0–5 闭区间、越界/非数字剔除、中位数/比例/样本逐项复算', () => {
  const dataDir = tempDir('report')
  try {
    // 覆盖率夹具：2 条对象+动作齐全、1 条无标签、1 条只有对象。
    recordAll(dataDir, [
      { intent: '覆盖度夹具甲', action: '甲做法', context: ['代码', '提交'] },
      { intent: '覆盖度夹具乙', action: '乙做法', context: ['课件', '编写'] },
      { intent: '覆盖度夹具丙', action: '丙做法' },
      { intent: '覆盖度夹具丁', action: '丁做法', context: ['代码'] },
    ])
    // 独立对账夹具：合法样本只有 0 和 5（中位数 2.5）；
    // 越界的 6 / 5.0001 / -1 / -0.0001 若被计入，中位数会变成 5 / 5 / 0，能直接暴露边界漏判。
    writeUsageRows(dataDir, [
      { tool: 'exp_recall', shadow: { overlapAt5: 0 } },
      { tool: 'exp_recall', shadow: { overlapAt5: 5 } },
      { tool: 'exp_recall', shadow: { overlapAt5: 6 } },
      { tool: 'exp_recall', shadow: { overlapAt5: 5.0001 } },
      { tool: 'exp_recall', shadow: { overlapAt5: -1 } },
      { tool: 'exp_recall', shadow: { overlapAt5: -0.0001 } },
      { tool: 'exp_recall', shadow: { overlapAt5: null } },
      { tool: 'exp_recall', shadow: { overlapAt5: '4' } },
      { tool: 'exp_recall', shadow: { overlapAt5: false } },
      { tool: 'exp_recall', shadow: { overlapAt5: true } },
      { tool: 'exp_recall', shadow: { overlapAt5: {} } },
      { tool: 'exp_recall', shadow: {} },
      { tool: 'exp_recall', shadow: 'not-an-object' },
      { tool: 'exp_recall', shadow: null },
      { tool: 'exp_recall', shadow: { tagRankApplied: null } },
      { tool: 'exp_recall', shadow: { tagRankApplied: { mode: 'shadow' } } },
      { tool: 'exp_recall' },
    ])

    const usageFile = path.join(dataDir, 'usage.jsonl')
    const before = fs.readFileSync(usageFile, 'utf8')
    const report = shadowReport(dataDir)
    const after = fs.readFileSync(usageFile, 'utf8')
    assert.equal(after, before, 'shadowReport 只读，不应改写 usage.jsonl')

    // 独立复算：严格按计划口径「0–5 的真数字」筛样本。
    const usage = readUsage(dataDir, 5000)
    const validOverlaps = usage
      .filter((row) => row && row.shadow && typeof row.shadow === 'object'
        && typeof row.shadow.overlapAt5 === 'number' && Number.isFinite(row.shadow.overlapAt5)
        && row.shadow.overlapAt5 >= 0 && row.shadow.overlapAt5 <= 5)
      .map((row) => row.shadow.overlapAt5)
    const expectedMedian = medianOf(validOverlaps)
    // R4 修复后同步（0.25.0）：只有「非 null 对象」才进分母；null 行不进 tagRankSamples。
    const expectedTagRankSamples = usage
      .filter((row) => row && row.shadow && typeof row.shadow === 'object'
        && row.shadow.tagRankApplied !== null && typeof row.shadow.tagRankApplied === 'object')
      .length

    assert.deepEqual(validOverlaps, [0, 5], `合法样本应只有 0 和 5：${JSON.stringify(validOverlaps)}`)
    assert.equal(report.samples, 2, `samples 只应数 0–5 的真数字：${JSON.stringify(report)}`)
    assert.equal(report.overlapMedian, 2.5, `0 与 5 的中位数应为 2.5（越界值若漏判会变 5 或 0）：${report.overlapMedian}`)
    assert.equal(report.overlapMedian, expectedMedian, 'overlapMedian 应与 readUsage 独立复算一致')
    assert.equal(report.overlapRatio, round4(2.5 / 5), 'overlapRatio 应为中位数 / 5')
    assert.equal(report.overlapRatio, 0.5)
    assert.equal(report.tagRankSamples, expectedTagRankSamples, 'tagRankSamples 应与 readUsage 独立复算一致')
    assert.equal(report.tagRankSamples, 1, `只有一条对象型 shadow.tagRankApplied（另一条 null 不计）应计数：${report.tagRankSamples}`)
    assert.equal(report.tagReadyRate, 0, `{mode:'shadow'} 没有 queryTags → 可用率 0：${report.tagReadyRate}`)

    // 覆盖率与库逐项对账（夹具已知：2 条对象+动作、1 条无标签、1 条只有对象）。
    const visible = visibleExperiences(readStore(dataDir))
    assert.equal(visible.length, 4, '覆盖率夹具应可见 4 条')
    assert.equal(report.coverage.visible, visible.length)
    assert.deepEqual(report.coverage, { visible: 4, objectAction: 2, noTags: 1, ratio: 0.5 }, '覆盖率应与库逐项对账')
    assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
    assert.deepEqual(jsonRoundTrip(report), report, 'shadowReport 结果 JSON 往返后应完全一致')

    // 合法空目录：不抛错、不写盘，分母为 0 时 ratio=null。
    const emptyDir = tempDir('report-empty')
    try {
      const emptyReport = shadowReport(emptyDir)
      assert.equal(emptyReport.samples, 0)
      assert.equal(emptyReport.overlapMedian, null)
      assert.equal(emptyReport.overlapRatio, null)
      assert.equal(emptyReport.coverage.visible, 0)
      assert.equal(emptyReport.coverage.ratio, null)
      assert.equal(emptyReport.storeError, undefined)
      assert.equal(fs.existsSync(path.join(emptyDir, 'usage.jsonl')), false, '影子报表不应在空目录写 usage')
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true })
    }

    // 空 dataDir：返回 noDataDir，不退回 cwd 或上一次目录。
    const blank = shadowReport('')
    assert.equal(blank.noDataDir, true)
    assert.equal(blank.samples, 0)
    assert.equal(blank.overlapMedian, null)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
