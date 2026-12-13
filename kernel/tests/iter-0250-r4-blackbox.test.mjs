/**
 * 0.25.0 第 4 轮 · 黑盒测试（只走公开入口）
 *
 * 本轮只看四件对外可观察的事，不读内部实现、不复制 R1–R3 的断言：
 *  1) shadowReport 对手工构造的 usage 给出精确且自洽的 samples/overlapMedian/overlapRatio/
 *     tagHitRate/tagReadyRate/coverage：先用手算期望钉口径，再用原始 usage 行独立复算一遍；
 *     同时锁住「0 样本 → null」与「有样本但全 0 → 0」不能混；
 *  2) tagRank=shadow（默认）/ on / off 三档的回执与 usage 结构：shadow 落 tagRankApplied 且不改候选，
 *     on 走 contextMatch 但不再落 tagRankApplied，off 不抽标签；tagShadow=true 时三档的 shadow 键形状；
 *  3) 显式 context 的三种语义（不传 / [] / 全非法）在 shadow、on、off 三档下的可观察差异，
 *     以及「先滤后截 8」「显式优先于自动标签」两条口径；
 *  4) GET /exp-ui/api/shadow-report 路由契约：live 200 + 字段齐全且与 shadowReport 逐字一致、只读；
 *     空库 200 全 null；POST 405；mock 400 unsupported。
 *
 * 纪律：写入/召回只走 createTools 暴露的 engram_record / engram_recall；路由只经 shell.js 的 handleRequest；
 * 所有数据目录都在 os.tmpdir() 下，不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * Run: node --test kernel/tests/iter-0250-r4-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { createTools } from '../engine.js'
import { readUsage } from '../store.js'
import { shadowReport } from '../tag-rank.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'
import { createLiveSource } from '../../ui/live.js'
import { createMockSource } from '../../ui/mock.js'

/* ---------------------------------------------------------------- 隔离与夹具 */

// 路由/设置读的是 process.env.DSH_HOME；隔离到临时目录，避免读到本机真实设置。
const ORIGINAL_DSH_HOME = process.env.DSH_HOME
const TEST_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-0250-r4-home-'))
process.env.DSH_HOME = TEST_HOME

after(() => {
  if (ORIGINAL_DSH_HOME === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = ORIGINAL_DSH_HOME
  fs.rmSync(TEST_HOME, { recursive: true, force: true })
})

const AGENT = { agent: { id: 'blackbox-0250-r4' } }
const NORMAL_QUERY = 'DSH插件 提交 校验'
/** 四条词面都沾查询、context 面各不相同的经验（保证 on 档候选不为 0）。 */
const NORMAL_ROWS = [
  { intent: 'DSH插件提交前跑测试', action: '跑测试', context: ['代码', '提交'] },
  { intent: 'DSH插件提交并校验', action: '一起提交', context: ['代码', '提交', '校验'] },
  { intent: 'DSH插件提交后只改代码', action: '改代码', context: ['代码'] },
  { intent: 'DSH插件提交前校验代码', action: '核对代码', context: ['校验'] },
]

function tempDir(label) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `engram-0250-r4-${label}-`))
}

function makeTools(dataDir, config = {}) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions'), autoBind: false, ...config }, (definition) => definition)
}

function toolOf(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `${name} 未注册`)
  return tool
}

function recordRows(dataDir, rows) {
  const record = toolOf(makeTools(dataDir), 'engram_record')
  return rows.map((row) => record.execute({ ...row, outcome: row.outcome || 'success' }, AGENT))
}

/** tagRank 传 undefined = 不配置，走内核默认档。 */
function recallTool(dataDir, tagRank, extra = {}) {
  const config = tagRank === undefined ? { ...extra } : { tagRank, ...extra }
  return toolOf(makeTools(dataDir, config), 'engram_recall')
}

function recallUsageRows(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && row.tool === 'engram_recall')
}

function lastRecallUsage(dataDir) {
  return recallUsageRows(dataDir).pop()
}

function appliedOf(row) {
  return row && row.shadow && typeof row.shadow === 'object' ? row.shadow.tagRankApplied : undefined
}

function sortKeys(value) {
  return Object.keys(value || {}).sort()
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

function candidateById(output, id) {
  return (output.candidates || []).find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === id))
}

/** 只写 usage.jsonl（对象自动 JSON 化；字符串原样落，用于造坏行）。 */
function writeUsageRows(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  const text = rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n')
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), `${text}\n`, 'utf8')
}

/** 独立解析 usage.jsonl（+ 轮转 .1），不经 readUsage / shadowReport，用于对账。 */
function parseRawUsage(dataDir) {
  const rows = []
  for (const name of ['usage.jsonl.1', 'usage.jsonl']) {
    let text = ''
    try {
      text = fs.readFileSync(path.join(dataDir, name), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === '') continue
      try {
        rows.push(JSON.parse(line))
      } catch {
        // 坏行跳过：与 readUsage 的容错口径一致。
      }
    }
  }
  return rows
}

/** 测试侧独立口径：只认 0–5 真数字；tagRankApplied 只看是否给了数组形式的 queryTags。 */
function independentReport(rows) {
  const overlaps = []
  let overlapping = 0
  let tagRankSamples = 0
  let tagReady = 0
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue
    const shadow = row.shadow
    if (shadow === null || typeof shadow !== 'object') continue
    const overlap = shadow.overlapAt5
    if (typeof overlap === 'number' && Number.isFinite(overlap) && overlap >= 0 && overlap <= 5) {
      overlaps.push(overlap)
      if (overlap > 0) overlapping += 1
    }
    if (shadow.tagRankApplied !== null && typeof shadow.tagRankApplied === 'object') {
      // R4 修复后同步（0.25.0）：null/非对象不进 tagRankSamples，只有对象才读 queryTags。
      tagRankSamples += 1
      const queryTags = shadow.tagRankApplied.queryTags
      if (Array.isArray(queryTags) && queryTags.length > 0) tagReady += 1
    }
  }
  const median = medianOf(overlaps)
  return {
    samples: overlaps.length,
    overlapMedian: median,
    overlapRatio: median === null ? null : round4(median / 5),
    tagRankSamples,
    tagHitRate: overlaps.length === 0 ? null : round4(overlapping / overlaps.length),
    tagReadyRate: tagRankSamples === 0 ? null : round4(tagReady / tagRankSamples),
  }
}

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value
    },
    end(body) {
      this.body = String(body === undefined ? '' : body)
    },
  }
}

function fakeReq(url, method = 'GET') {
  return {
    url,
    method,
    async *[Symbol.asyncIterator]() {
      // 本轮路由只用 GET，没有请求体。
    },
  }
}

async function callRoute(source, route, method = 'GET') {
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${route}`, method), res, source)
  let payload = null
  try {
    payload = JSON.parse(res.body)
  } catch {
    payload = null
  }
  return { status: res.statusCode, headers: res.headers, payload }
}

/* ═════════════════════════════ 1. 手算期望 ═════════════════════════════ */

test('1) shadowReport 对手工 usage 精确给出 samples/median/ratio/hitRate/readyRate 与覆盖率', () => {
  const dataDir = tempDir('report-exact')
  try {
    recordRows(dataDir, [
      { intent: '整理 DSH 插件提交记录', action: '改提交说明', context: ['DSH插件', '提交'] },
      { intent: '做研学课课件版式改稿', action: '改版式内容', context: ['课件', '编写'] },
      { intent: '修复登录失败错误', action: '看日志', context: ['提交'] },
      { intent: '写周报总结', action: '列要点', context: [] },
    ])
    // 覆盖掉 engram_record 自己的 usage 行，只留下 9 行人工构造的召回样本。
    writeUsageRows(dataDir, [
      { tool: 'engram_recall', shadow: { overlapAt5: 5, tagRankApplied: { mode: 'shadow', queryTags: ['DSH插件', '提交'], explicit: 0, merged: 2 } } },
      { tool: 'engram_recall', shadow: { overlapAt5: 3, tagRankApplied: { mode: 'shadow', queryTags: [], explicit: 0, merged: 0 } } },
      { tool: 'engram_recall', shadow: { overlapAt5: 0, tagRankApplied: { mode: 'shadow', queryTags: ['课件'], explicit: 1, merged: 1 } } },
      { tool: 'engram_recall', shadow: { overlapAt5: 2.5 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 5.1, tagRankApplied: { mode: 'shadow', queryTags: ['版式'] } } },
      { tool: 'engram_recall', shadow: { overlapAt5: -0.1 } },
      { tool: 'engram_recall', shadow: { overlapAt5: null } },
      { tool: 'engram_recall', shadow: null },
      { tool: 'engram_recall' },
    ])
    const usageFile = path.join(dataDir, 'usage.jsonl')
    const before = fs.readFileSync(usageFile, 'utf8')
    const filesBefore = fs.readdirSync(dataDir).sort()

    const report = shadowReport(dataDir)

    // 有效 overlap：[5, 3, 0, 2.5] → 中位数 (2.5+3)/2=2.75，比例 2.75/5=0.55；
    // 命中率 3/4=0.75；tagRank 样本 4 条，其中 queryTags 非空 3 条 → 0.75。
    // 覆盖率：4 条可见，对象+动作齐全 2 条，无标签 1 条 → 2/4=0.5。
    assert.deepEqual(report, {
      samples: 4,
      overlapMedian: 2.75,
      overlapRatio: 0.55,
      tagRankSamples: 4,
      tagHitRate: 0.75,
      tagReadyRate: 0.75,
      coverage: { visible: 4, objectAction: 2, noTags: 1, ratio: 0.5 },
      thresholds: { samples: 20, overlap: 0.6, coverage: 0.8 },
    }, `报表口径与手算不一致：${JSON.stringify(report)}`)

    assert.deepEqual(sortKeys(report), ['coverage', 'overlapMedian', 'overlapRatio', 'samples', 'tagHitRate', 'tagRankSamples', 'tagReadyRate', 'thresholds'])
    assert.deepEqual(sortKeys(report.coverage), ['noTags', 'objectAction', 'ratio', 'visible'])
    assert.deepEqual(sortKeys(report.thresholds), ['coverage', 'overlap', 'samples'])

    // 只读：报表不得改写 usage，也不得往库目录写新文件。
    assert.equal(fs.readFileSync(usageFile, 'utf8'), before, 'shadowReport 不应改写 usage.jsonl')
    assert.deepEqual(fs.readdirSync(dataDir).sort(), filesBefore, `shadowReport 不应往库目录写文件：${fs.readdirSync(dataDir).join(',')}`)
    // 路由直接回给前端：必须 JSON 往返语义不变。
    assert.deepEqual(JSON.parse(JSON.stringify(report)), report, 'shadowReport 返回值 JSON 往返后应完全一致')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

/* ═════════════════════════════ 2. 独立复算 ═════════════════════════════ */

test('2) shadowReport 与原始 usage 独立复算一致：越界/非数字剔除，null 与 0 不混', () => {
  const dataDir = tempDir('report-independent')
  const zeroDir = tempDir('report-zero')
  const notReadyDir = tempDir('report-not-ready')
  try {
    const rows = []
    ;[5, 0, 1, 2.5, 3, 4, 0, 5].forEach((overlap, index) => {
      const ready = index % 3 !== 0
      rows.push({
        tool: 'engram_recall',
        shadow: { overlapAt5: overlap, tagRankApplied: { mode: 'shadow', queryTags: ready ? [`标签${index}`] : [], explicit: 0, merged: ready ? 1 : 0 } },
      })
    })
    // 只有 tagRankApplied、没有 overlap 的行：计入 tagRankSamples，不计入 samples。
    rows.push({ tool: 'engram_recall', shadow: { tagRankApplied: { mode: 'shadow', queryTags: ['甲'] } } })
    rows.push({ tool: 'engram_recall', shadow: { tagRankApplied: { mode: 'shadow', queryTags: [] } } })
    rows.push({ tool: 'engram_recall', shadow: { tagRankApplied: { mode: 'shadow', queryTags: '不是数组' } } })
    // 越界/非数字 overlap：一律不进 samples；但同一行有 tagRankApplied 时仍算 tagRank 样本。
    rows.push({ tool: 'engram_recall', shadow: { overlapAt5: '3' } })
    rows.push({ tool: 'engram_recall', shadow: { overlapAt5: true } })
    rows.push({ tool: 'engram_recall', shadow: { overlapAt5: null } })
    rows.push({ tool: 'engram_recall', shadow: { overlapAt5: -1 } })
    rows.push({ tool: 'engram_recall', shadow: { overlapAt5: 6 } })
    rows.push({ tool: 'engram_recall', shadow: null })
    rows.push({ tool: 'engram_recall' })
    // 合法 overlap + 非空 queryTags：两边都要计入。
    rows.push({ tool: 'engram_recall', shadow: { overlapAt5: 2, tagRankApplied: { mode: 'shadow', queryTags: ['乙', '丙'] } } })
    // 坏 JSON 行：readUsage 与独立解析都应跳过。
    rows.push('{ 这不是合法 JSON')

    writeUsageRows(dataDir, rows)
    const expected = independentReport(parseRawUsage(dataDir))
    const report = shadowReport(dataDir)

    // 独立复算结果本身先钉住（防止测试侧与实现一起漂）：9 条合法 overlap，中位数 2.5。
    assert.equal(expected.samples, 9, `独立复算样本数不对：${JSON.stringify(expected)}`)
    assert.equal(expected.overlapMedian, 2.5)
    assert.equal(expected.overlapRatio, 0.5)
    assert.equal(expected.tagRankSamples, 12, `独立复算 tagRank 样本数不对：${JSON.stringify(expected)}`)
    assert.equal(expected.tagHitRate, 0.7778)
    assert.equal(expected.tagReadyRate, 0.5833)

    assert.equal(report.samples, expected.samples)
    assert.equal(report.overlapMedian, expected.overlapMedian)
    assert.equal(report.overlapRatio, expected.overlapRatio)
    assert.equal(report.tagRankSamples, expected.tagRankSamples)
    assert.equal(report.tagHitRate, expected.tagHitRate)
    assert.equal(report.tagReadyRate, expected.tagReadyRate)
    // 本目录没有库文件：覆盖率分母为 0，ratio 必须是 null 而不是 0。
    assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })

    // 0 样本 → hitRate/median/ratio 全 null；有样本且全 0 → 必须是 0，不能变成 null。
    writeUsageRows(zeroDir, [
      { tool: 'engram_recall', shadow: { overlapAt5: 0 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 0 } },
    ])
    const zero = shadowReport(zeroDir)
    assert.equal(zero.samples, 2)
    assert.equal(zero.overlapMedian, 0)
    assert.equal(zero.overlapRatio, 0, '中位数为 0 时比例应为 0')
    assert.equal(zero.tagHitRate, 0, '有样本但零重合时命中率应为 0')
    assert.equal(zero.tagRankSamples, 0)
    assert.equal(zero.tagReadyRate, null, '没有 tagRank 样本时可用率应为 null')

    // 有 tagRankApplied 但 queryTags 为空：可用率是 0（不是 null）。
    writeUsageRows(notReadyDir, [{ tool: 'engram_recall', shadow: { overlapAt5: null, tagRankApplied: { mode: 'shadow', queryTags: [] } } }])
    const notReady = shadowReport(notReadyDir)
    assert.equal(notReady.samples, 0)
    assert.equal(notReady.overlapMedian, null)
    assert.equal(notReady.overlapRatio, null)
    assert.equal(notReady.tagHitRate, null)
    assert.equal(notReady.tagRankSamples, 1)
    assert.equal(notReady.tagReadyRate, 0, '抽不出标签的 shadow 样本应把可用率拉到 0，而不是 null')

    // 空 dataDir：走 noDataDir 占位，不读当前工作目录；核心统计必须是 0/null，覆盖率分母为 0。
    const blank = shadowReport('')
    assert.equal(blank.noDataDir, true)
    assert.equal(blank.samples, 0)
    assert.equal(blank.overlapMedian, null)
    assert.equal(blank.overlapRatio, null)
    assert.equal(blank.tagRankSamples, 0)
    assert.deepEqual(blank.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
    assert.deepEqual(blank.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(zeroDir, { recursive: true, force: true })
    fs.rmSync(notReadyDir, { recursive: true, force: true })
  }
})

/* ═════════════════════════════ 3. 三档结构 ═════════════════════════════ */

test('3) tagRank=shadow（默认）/on/off 三档：回执与 usage 结构按档位区分，shadow 不改候选', () => {
  const dataDir = tempDir('three-modes')
  try {
    recordRows(dataDir, NORMAL_ROWS)

    // off：完全不抽，usage 里没有 shadow 键，回执里没有 tagShadow。
    const off = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const offUsage = lastRecallUsage(dataDir)
    assert.equal(offUsage.shadow, undefined, `off 档不应写 usage.shadow：${JSON.stringify(offUsage)}`)
    assert.equal('tagShadow' in off, false, 'off 档默认不应回 tagShadow')
    assert.ok(Array.isArray(off.candidates) && off.candidates.length > 0)

    // 默认档（不配置 tagRank）= shadow：只记录「会加什么标签」，候选必须与 off 完全一致。
    const byDefault = recallTool(dataDir, undefined).execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const defaultUsage = lastRecallUsage(dataDir)
    assert.deepEqual(byDefault.candidates, off.candidates, '默认 shadow 档不得改变候选')
    assert.deepEqual(sortKeys(defaultUsage.shadow), ['tagRankApplied'], `默认档 usage.shadow 只应有 tagRankApplied：${JSON.stringify(defaultUsage.shadow)}`)
    const applied = appliedOf(defaultUsage)
    assert.deepEqual(sortKeys(applied), ['explicit', 'merged', 'mode', 'queryTags'], `tagRankApplied 字段不合约：${JSON.stringify(applied)}`)
    assert.equal(applied.mode, 'shadow')
    assert.equal(applied.explicit, 0)
    assert.ok(Array.isArray(applied.queryTags) && applied.queryTags.length > 0, `默认档应自动抽到标签：${JSON.stringify(applied)}`)
    assert.equal(applied.merged, applied.queryTags.length, '不传 context 时 merged 必须等于自动标签数')
    assert.equal('tagShadow' in byDefault, false, 'tagShadow 默认关时回执不应带影子字段')

    // shadow + 显式 context：explicit/merged 都记显式数；queryTags 仍只来自自动抽词。
    const shadowExplicit = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: ['代码'], limit: 5, detail: true }, AGENT)
    const explicitUsage = lastRecallUsage(dataDir)
    const explicitApplied = appliedOf(explicitUsage)
    assert.equal(explicitApplied.explicit, 1, `显式 context 应计 1 个标签：${JSON.stringify(explicitApplied)}`)
    assert.equal(explicitApplied.merged, 1, `显式 context 存在时 merged 必须等于 explicit：${JSON.stringify(explicitApplied)}`)
    assert.equal(explicitApplied.queryTags.includes('代码'), false, '显式标签不应混进 queryTags（queryTags 只记自动抽词）')
    const offSameContext = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, context: ['代码'], limit: 5, detail: true }, AGENT)
    assert.deepEqual(shadowExplicit.candidates, offSameContext.candidates, '同一 context 下 shadow 候选必须与 off 完全一致')

    // shadow + tagShadow=true：usage 同时有 overlap/tagTop/typeTop 与 tagRankApplied；回执有 tagShadow。
    const shadowDetail = recallTool(dataDir, 'shadow', { tagShadow: true }).execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const detailUsage = lastRecallUsage(dataDir)
    assert.deepEqual(sortKeys(detailUsage.shadow), ['overlapAt5', 'tagRankApplied', 'tagTop', 'typeTop'], `shadow+tagShadow 的 usage 形状不合约：${JSON.stringify(detailUsage.shadow)}`)
    assert.deepEqual(sortKeys(shadowDetail.tagShadow), ['overlapAt5', 'queryTags', 'tagTop', 'typeRoutingTop'], `回执 tagShadow 形状不合约：${JSON.stringify(shadowDetail.tagShadow)}`)
    const overlap = detailUsage.shadow.overlapAt5
    assert.ok(Number.isInteger(overlap) && overlap >= 0 && overlap <= 5, `overlapAt5 应是 0–5 整数：${overlap}`)
    assert.equal(overlap, detailUsage.shadow.tagTop.filter((id) => detailUsage.shadow.typeTop.includes(id)).length, 'overlapAt5 必须等于 tagTop 与 typeTop 的交集数')
    assert.equal(overlap, shadowDetail.tagShadow.overlapAt5, 'usage 与回执的 overlapAt5 必须一致')

    // on：把标签交给既有 contextMatch；usage 里不再落 tagRankApplied。
    const on = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const onUsage = lastRecallUsage(dataDir)
    assert.equal(onUsage.shadow, undefined, `on 档不应再写 usage.shadow：${JSON.stringify(onUsage.shadow)}`)
    assert.equal('tagShadow' in on, false)
    assert.ok(on.candidates.length > 0)
    for (const candidate of on.candidates) {
      assert.equal(typeof candidate.contextMatch, 'number', `on 档候选应带 contextMatch：${JSON.stringify(candidate.evidence[0])}`)
      assert.ok(candidate.contextMatch >= 0 && candidate.contextMatch <= 1, `contextMatch 应在 0–1：${candidate.contextMatch}`)
    }

    // on + 显式 context：仍走 contextMatch，但同样不写 tagRankApplied。
    recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: ['代码'], limit: 5, detail: true }, AGENT)
    assert.equal(lastRecallUsage(dataDir).shadow, undefined, 'on + 显式 context 也不应写 usage.shadow')

    // off + tagShadow=true：影子对照照算，但 tagRank=off 不抽标签，所以没有 tagRankApplied。
    const offShadow = recallTool(dataDir, 'off', { tagShadow: true }).execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const offShadowUsage = lastRecallUsage(dataDir)
    assert.deepEqual(sortKeys(offShadowUsage.shadow), ['overlapAt5', 'tagTop', 'typeTop'], `off+tagShadow 不应出现 tagRankApplied：${JSON.stringify(offShadowUsage.shadow)}`)
    assert.equal(offShadowUsage.shadow.tagRankApplied, undefined)
    assert.equal('tagShadow' in offShadow, true)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

/* ═════════════════════════════ 4. on 档显式语义 ═════════════════════════════ */

test('4) on 档显式 context：contextMatch 分母只含显式标签（不稀释），先滤后截 8', () => {
  const dataDir = tempDir('on-explicit')
  try {
    const receipts = recordRows(dataDir, NORMAL_ROWS)

    const on = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: ['代码', '提交'], limit: 5, detail: true }, AGENT)
    assert.equal(on.candidates.length, 4, `四条夹具都应进入候选：${JSON.stringify((on.candidates || []).map((candidate) => candidate.intent))}`)

    const both = [receipts[0].id, receipts[1].id].map((id) => candidateById(on, id))
    assert.ok(both.every((candidate) => candidate !== undefined), '同标签行应都在候选里')
    assert.deepEqual(both.map((candidate) => candidate.contextMatch), [1, 1], '显式标签全命中应是 1/1')
    assert.equal(candidateById(on, receipts[2].id).contextMatch, 0.5, '只命中一半显式标签应是 1/2（自动标签不进分母）')
    assert.equal(candidateById(on, receipts[3].id).contextMatch, 0, '未命中显式标签应是 0（自动抽出的「校验」不得参与）')

    for (const candidate of on.candidates) {
      const best = (candidate.evidence || []).reduce((max, evidence) => Math.max(max, Number(evidence.contextMatch) || 0), 0)
      assert.equal(candidate.contextMatch, round4(best), '候选 contextMatch 必须等于证据里的最高命中比例')
    }
    const matches = on.candidates.map((candidate) => candidate.contextMatch)
    assert.deepEqual(matches.slice().sort((left, right) => right - left), matches, `contextMatch 高的候选应排在前：${JSON.stringify(matches)}`)

    // 显式优先：只给 ['代码'] 时，只带「校验」的行必须是 0——若自动标签被合并进来，这里会非 0。
    const codeOnly = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: ['代码'], limit: 5, detail: true }, AGENT)
    assert.equal(candidateById(codeOnly, receipts[3].id).contextMatch, 0, '显式 context 存在时自动标签不得稀释/补足分母')
    assert.deepEqual([receipts[0].id, receipts[1].id, receipts[2].id].map((id) => candidateById(codeOnly, id).contextMatch), [1, 1, 1], '含「代码」的行应都是 1/1')

    // 先滤后截 8：10 个合法标签只取前 8 个，且 shadow 的 explicit/merged 如实记录 8。
    const tenTags = ['代码', '标签甲', '标签乙', '标签丙', '标签丁', '标签戊', '标签己', '标签庚', '标签辛', '标签壬']
    recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: tenTags, limit: 5 }, AGENT)
    const tenApplied = appliedOf(lastRecallUsage(dataDir))
    assert.equal(tenApplied.explicit, 8, `显式 context 上限应为 8：${JSON.stringify(tenApplied)}`)
    assert.equal(tenApplied.merged, 8)
    assert.equal(tenApplied.queryTags.includes('代码'), false, '超限被截掉的显式标签也不应混进 queryTags')

    const tenOn = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: tenTags, limit: 5, detail: true }, AGENT)
    assert.equal(candidateById(tenOn, receipts[0].id).contextMatch, 0.125, '8 个显式标签时只命中 1 个应是 1/8=0.125')
    assert.equal(candidateById(tenOn, receipts[2].id).contextMatch, 0.125)
    assert.equal(candidateById(tenOn, receipts[3].id).contextMatch, 0, '第 9/10 个标签被截掉后不应再参与命中')

    // 先滤后截：前 8 项全是空值、第 9 项才合法——先切后滤会把「代码」丢掉。
    const ninthTags = ['', '', '', '', '', '', '', '', '代码']
    recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: ninthTags, limit: 5 }, AGENT)
    const ninthApplied = appliedOf(lastRecallUsage(dataDir))
    assert.equal(ninthApplied.explicit, 1, `第 9 个合法标签必须保留（先滤后截）：${JSON.stringify(ninthApplied)}`)
    assert.equal(ninthApplied.merged, 1)
    const ninthOn = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: ninthTags, limit: 5, detail: true }, AGENT)
    assert.deepEqual([receipts[0].id, receipts[1].id, receipts[2].id].map((id) => candidateById(ninthOn, id).contextMatch), [1, 1, 1], '只剩 1 个显式标签时，含「代码」的行应是 1/1')
    assert.equal(candidateById(ninthOn, receipts[3].id).contextMatch, 0)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

/* ═════════════════════════════ 5. 三语义 ═════════════════════════════ */

test('5) 显式 context 三语义（不传 / [] / 全非法）在 shadow、on、off 三档下可区分', () => {
  const dataDir = tempDir('context-semantics')
  try {
    recordRows(dataDir, NORMAL_ROWS)
    const INVALID_CONTEXT = [null, '', '   ', 42, true, { tag: '代码' }, [], () => '代码']

    /* ---- shadow：[] 与全非法都是「给了 context 但一个标签都没有」，merged=0；不传才用自动标签。 ---- */
    const shadowOmitted = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)
    const omittedApplied = appliedOf(lastRecallUsage(dataDir))
    const shadowEmpty = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: [], limit: 5 }, AGENT)
    const emptyApplied = appliedOf(lastRecallUsage(dataDir))
    const shadowInvalid = recallTool(dataDir, 'shadow').execute({ intent: NORMAL_QUERY, context: INVALID_CONTEXT, limit: 5 }, AGENT)
    const invalidApplied = appliedOf(lastRecallUsage(dataDir))

    assert.equal(omittedApplied.explicit, 0)
    assert.ok(omittedApplied.queryTags.length > 0, '不传 context 时应自动抽到标签')
    assert.equal(omittedApplied.merged, omittedApplied.queryTags.length)
    assert.equal(emptyApplied.explicit, 0)
    assert.equal(emptyApplied.merged, 0, 'context=[] 时 merged 必须为 0，不得回退到自动标签')
    assert.equal(invalidApplied.explicit, 0)
    assert.equal(invalidApplied.merged, 0, '全非法 context 与 [] 同义，merged 必须为 0')
    assert.deepEqual(emptyApplied.queryTags, omittedApplied.queryTags, 'queryTags 只来自自动抽词，三种调用应一致')
    assert.deepEqual(invalidApplied.queryTags, omittedApplied.queryTags)
    assert.notEqual(emptyApplied.merged, omittedApplied.merged, 'context=[] 与不传 context 必须可区分')

    // shadow 不改候选：三种 context 各自与同 context 的 off 一致。
    const offOmitted = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, limit: 5 }, AGENT)
    const offOmittedUsage = lastRecallUsage(dataDir)
    const offEmpty = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, context: [], limit: 5 }, AGENT)
    const offEmptyUsage = lastRecallUsage(dataDir)
    const offInvalid = recallTool(dataDir, 'off').execute({ intent: NORMAL_QUERY, context: INVALID_CONTEXT, limit: 5 }, AGENT)
    const offInvalidUsage = lastRecallUsage(dataDir)
    assert.deepEqual(shadowOmitted.candidates, offOmitted.candidates, 'shadow 不传 context 时不得改变候选')
    assert.deepEqual(shadowEmpty.candidates, offEmpty.candidates, 'shadow + [] 时不得改变候选')
    assert.deepEqual(shadowInvalid.candidates, offInvalid.candidates, 'shadow + 全非法时不得改变候选')

    /* ---- on：不传 → 自动标签有 contextMatch；[]/全非法 → 无 contextMatch，两者候选一致。 ---- */
    const onOmitted = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, limit: 5, detail: true }, AGENT)
    const onEmpty = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: [], limit: 5, detail: true }, AGENT)
    const onInvalid = recallTool(dataDir, 'on').execute({ intent: NORMAL_QUERY, context: INVALID_CONTEXT, limit: 5, detail: true }, AGENT)

    assert.ok(onOmitted.candidates.length > 0)
    assert.ok(onOmitted.candidates.every((candidate) => typeof candidate.contextMatch === 'number'), 'on 不传 context 应走自动标签算 contextMatch')
    for (const [label, output] of [['[]', onEmpty], ['全非法', onInvalid]]) {
      for (const candidate of output.candidates) {
        assert.equal('contextMatch' in candidate, false, `on + ${label} 属无上下文，候选不应有 contextMatch：${JSON.stringify(candidate)}`)
        for (const evidence of candidate.evidence) {
          assert.equal('contextMatch' in evidence, false, `on + ${label} 时证据也不应有 contextMatch：${JSON.stringify(evidence)}`)
        }
      }
    }
    assert.deepEqual(onEmpty.candidates, onInvalid.candidates, 'on + [] 与 on + 全非法应是同一语义')

    /* ---- off：三种调用都不写 shadow；[]/全非法与不传候选一致（off 只保留显式 context 的既有行为）。 ---- */
    assert.ok(Array.isArray(offOmitted.candidates) && offOmitted.candidates.length > 0)
    assert.deepEqual(offEmpty.candidates, offOmitted.candidates, 'off 下 [] 与不传应一致')
    assert.deepEqual(offInvalid.candidates, offOmitted.candidates, 'off 下全非法与不传应一致')
    for (const [label, usage] of [['不传', offOmittedUsage], ['[]', offEmptyUsage], ['全非法', offInvalidUsage]]) {
      assert.ok(usage, `off + ${label} 没有落 usage`)
      assert.equal(usage.shadow, undefined, `off + ${label} 不应写 usage.shadow：${JSON.stringify(usage.shadow)}`)
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

/* ═════════════════════════════ 6. 路由契约 ═════════════════════════════ */

test('6) GET /shadow-report：live 200 字段齐全且与 shadowReport 一致、只读；空库 200；POST 405；mock 400', async () => {
  const dataDir = tempDir('route-live')
  const emptyDir = tempDir('route-empty')
  try {
    recordRows(dataDir, [
      { intent: '整理 DSH 插件提交记录', action: '改提交说明', context: ['DSH插件', '提交'] },
      { intent: '做研学课课件版式改稿', action: '改版式内容', context: ['课件', '编写'] },
      { intent: '修复登录失败错误', action: '看日志', context: ['提交'] },
      { intent: '写周报总结', action: '列要点', context: [] },
    ])
    writeUsageRows(dataDir, [
      { tool: 'engram_recall', shadow: { overlapAt5: 4, tagRankApplied: { mode: 'shadow', queryTags: ['DSH插件'], explicit: 0, merged: 1 } } },
      { tool: 'engram_recall', shadow: { overlapAt5: 0, tagRankApplied: { mode: 'shadow', queryTags: [], explicit: 0, merged: 0 } } },
    ])
    const usageFile = path.join(dataDir, 'usage.jsonl')
    const usageBefore = fs.readFileSync(usageFile, 'utf8')
    const source = createLiveSource({ dataDir })

    const live = await callRoute(source, '/shadow-report')
    assert.equal(live.status, 200, `live /shadow-report 应 200：${JSON.stringify(live.payload)}`)
    assert.equal(live.payload.ok, true)
    assert.match(String(live.headers['content-type'] || ''), /application\/json/i, '路由应回 JSON')
    const data = live.payload.data
    assert.deepEqual(sortKeys(data), ['coverage', 'overlapMedian', 'overlapRatio', 'samples', 'tagHitRate', 'tagRankSamples', 'tagReadyRate', 'thresholds'], `路由字段不合约：${JSON.stringify(data)}`)
    assert.deepEqual(data, shadowReport(dataDir), '路由返回必须与 shadowReport 逐字一致')
    assert.equal(data.samples, 2)
    assert.equal(data.overlapMedian, 2)
    assert.equal(data.overlapRatio, 0.4)
    assert.equal(data.tagRankSamples, 2)
    assert.equal(data.tagHitRate, 0.5)
    assert.equal(data.tagReadyRate, 0.5)
    assert.deepEqual(data.coverage, { visible: 4, objectAction: 2, noTags: 1, ratio: 0.5 })
    assert.deepEqual(data.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
    assert.equal(fs.readFileSync(usageFile, 'utf8'), usageBefore, '路由只读，不应改写 usage.jsonl')

    // 空库：字段仍完整，统计为 null / 0，不出现 noDataDir 占位。
    const empty = await callRoute(createLiveSource({ dataDir: emptyDir }), '/shadow-report')
    assert.equal(empty.status, 200, `空库 /shadow-report 应 200：${JSON.stringify(empty.payload)}`)
    const emptyData = empty.payload.data
    assert.equal(emptyData.samples, 0)
    assert.equal(emptyData.overlapMedian, null)
    assert.equal(emptyData.overlapRatio, null)
    assert.equal(emptyData.tagRankSamples, 0)
    assert.equal(emptyData.tagHitRate, null)
    assert.equal(emptyData.tagReadyRate, null)
    assert.deepEqual(emptyData.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
    assert.deepEqual(emptyData.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
    assert.equal(Object.prototype.hasOwnProperty.call(emptyData, 'noDataDir'), false, '显式给了 dataDir 时不应出现 noDataDir')
    assert.equal(fs.existsSync(path.join(emptyDir, 'usage.jsonl')), false, '路由不应为只读报表写 usage')

    // 方法不对：405。
    const wrongMethod = await callRoute(source, '/shadow-report', 'POST')
    assert.equal(wrongMethod.status, 405, `POST /shadow-report 应 405：${JSON.stringify(wrongMethod.payload)}`)
    assert.equal(wrongMethod.payload.ok, false)
    assert.equal(wrongMethod.payload.error.code, 'method-not-allowed')

    // 示例数据没有 usage：400 unsupported。
    const mock = await callRoute(createMockSource(), '/shadow-report')
    assert.equal(mock.status, 400, `mock /shadow-report 应 400：${JSON.stringify(mock.payload)}`)
    assert.equal(mock.payload.ok, false)
    assert.equal(mock.payload.error.code, 'unsupported')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(emptyDir, { recursive: true, force: true })
  }
})
