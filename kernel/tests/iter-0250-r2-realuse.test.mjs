/**
 * 0.25.0 · 第 2 轮 · 模拟真实使用：20 条真实意图的三档只读复跑 + 真实 usage 报表对账
 *
 * 与 R1（iter-0250-r1-realuse.test.mjs）的分工：
 *  - R1 用 10 条「每类型第 1 条」的意图，重点验证 shadow 不改召回、tagRankApplied 形状、
 *    技能命中分支、单条弱相关意图的 on 漂移；
 *  - 本文件换角度：从真实库按 id 均匀抽 20 条互不相同的意图（覆盖 8 个主分类、不按召回结果挑），
 *    三档各跑一遍，检查「shadow/off 候选 id 序列逐条完全一致」「on 档候选数一条都不为 0」；
 *    再从**真实 usage 文件**独立解析 shadowReport 的样本/中位数/比例并逐项对账；
 *    最后统计 on 档把「标签命中行」提升进 top3 的次数（只报数，不做阈值断言）。
 *
 * 本角度刻意不重复 R1 的矩阵：
 *  - 不造 2 条合成经验，也不复用 R1 的 10 条样本；
 *  - 不把 on.count == off.count 当期待（on 档按契约会跳过「weak 且 topSimilarity<0.2 清空」，
 *    真实库里确实有一条 off=0 / on=3 的意图），只要求 on 候选数不为 0；
 *  - 报表部分除了「真实库当前零 shadow 样本」外，还会在真实 usage 基础上批跑 20 条真实意图
 *    产生 20 个真实 overlapAt5 样本，独立算中位数/比例后与 shadowReport 对账（20 是偶数，
 *    同时覆盖偶数中位数的取平均分支）。
 *
 * 纪律：
 *  - 真实库只读：所有召回都在 os.tmpdir() 复本里跑，真实库前后 sha256 必须一致；
 *  - 每次召回用全新复本，避免上一次召回的 usage/pending 写回影响下一次候选池；
 *  - 复本包含 manifest + buckets + tag-registry + usage（含 .1）+ 技能顶层元数据
 *    （SKILL.md / skill.json 等；不复制 ppt-master 的 4 万文件资源目录），保证技能命中路径可走通；
 *  - 不 commit、不改版本号、不 import 被测实现里的私有函数替代真实调用。
 *
 * Run: node --test kernel/tests/iter-0250-r2-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { before, after } from 'node:test'

import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { shadowReport } from '../tag-rank.js'
import { ensureTagOverrides, facetOf } from '../tag-registry.js'
import { readStore, readUsage, visibleExperiences } from '../store.js'

const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const LIMIT = 3
const SESSION_ID = 'sess-0250-r2-realuse'
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

const tmpDirs = new Set()
const report = {
  intents: [],
  runs: { off: [], shadow: [], on: [] },
  defaultRuns: [],
  timing: {},
  realReport: null,
  realStats: null,
  realCoverage: null,
  hashBefore: null,
}

const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse-r2' } } } }

function round4(value) {
  return Math.round(Number(value) * 1e4) / 1e4
}

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

/**
 * 只复制技能目录的顶层文件（SKILL.md / skill.json 等）。
 * 不复制 ppt-master 的 scripts/templates/references（1.3 万文件 / 40MB），
 * 否则 60 次复本会白拷 2GB+；技能匹配只读顶层元数据，不影响 tagRank 判定。
 */
function copySkillMetaFiles(srcRoot, dstRoot) {
  fs.mkdirSync(dstRoot, { recursive: true })
  for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const sourceDir = path.join(srcRoot, entry.name)
    const targetDir = path.join(dstRoot, entry.name)
    fs.mkdirSync(targetDir, { recursive: true })
    for (const file of fs.readdirSync(sourceDir, { withFileTypes: true })) {
      if (!file.isFile()) continue
      fs.copyFileSync(path.join(sourceDir, file.name), path.join(targetDir, file.name))
    }
  }
}

/** 真实库 → os.tmpdir() 复本。真实库一个字节都不写。 */
function copyRealLibrary(tag) {
  const manifest = path.join(REAL_DIR, 'manifest.json')
  assert.ok(fs.existsSync(manifest), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0250-r2-realuse-${tag}-`)
  for (const name of BASE_COPY_FILES) {
    const source = path.join(REAL_DIR, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
  }
  fs.cpSync(path.join(REAL_DIR, 'buckets'), path.join(dir, 'buckets'), { recursive: true })
  const skillSource = path.join(REAL_DIR, 'skills')
  if (fs.existsSync(skillSource)) copySkillMetaFiles(skillSource, path.join(dir, 'skills'))
  assert.ok(
    !path.resolve(dir).startsWith(`${path.resolve(REAL_DIR)}${path.sep}`),
    `复本落在真实库里面了：${dir}`,
  )
  return dir
}

function makeToolsFor(dataDir, tagRank) {
  const config = {
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/realuse-r2',
  }
  // undefined = 不传 tagRank，走 ENGINE_CONFIG_DEFAULTS（默认 shadow）；'off'/'on' 才显式覆盖。
  if (tagRank !== undefined) config.tagRank = tagRank
  return createTools(config, (definition) => definition)
}

function recallOf(tools) {
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, '工具面里没有 engram_recall')
  return recall
}

/** 把回执候选压成可对比的 {id, context}：id 取主证据，context 用于「标签命中行」判定。 */
function candidatesOf(out) {
  const list = Array.isArray(out.candidates) ? out.candidates : []
  return list.map((candidate) => {
    const first = (candidate && Array.isArray(candidate.evidence) && candidate.evidence[0]) || {}
    return {
      id: String(first.id || ''),
      context: Array.isArray(first.context) ? first.context.map((tag) => String(tag)) : [],
    }
  })
}

/** 单次召回：全新复本 + 只测 execute 本身的耗时（复制耗时不计入三档耗时）。 */
function runOne({ mode, intent, omitTagRank = false }) {
  const dir = copyRealLibrary(`run-${mode}`)
  try {
    const baseRows = readUsage(dir, 5000).length
    const recall = recallOf(makeToolsFor(dir, omitTagRank ? undefined : mode))
    const started = performance.now()
    const out = recall.execute({ intent, limit: LIMIT }, EXEC)
    const ms = performance.now() - started
    const appended = readUsage(dir, 5000).slice(baseRows)
    const rows = candidatesOf(out)
    return {
      mode,
      intent,
      ms,
      rows,
      count: rows.length,
      ids: rows.map((row) => row.id),
      skill: out.skill && out.skill.id ? String(out.skill.id) : null,
      weak: out.weak === true,
      topSimilarity: out.topSimilarity,
      appended,
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    tmpDirs.delete(dir)
  }
}

/** 同一复本上连续召回（给 shadowReport 累积真实 usage 样本）。 */
function runBatch(dir, mode, intents, extraArgs = {}) {
  const recall = recallOf(makeToolsFor(dir, mode))
  const baseRows = readUsage(dir, 5000).length
  const runs = []
  for (const item of intents) {
    const out = recall.execute({ intent: item.intent, limit: LIMIT, ...extraArgs }, EXEC)
    runs.push({ intent: item.intent, count: candidatesOf(out).length })
  }
  return { runs, appended: readUsage(dir, 5000).slice(baseRows) }
}

/**
 * 从真实库按 id 排序后「均匀跨取」20 条互不重复的意图。
 * 不按类型轮转（R1 用过），也不按召回结果挑，避免把好召回的意图集中进来。
 */
function pickRealIntents() {
  const rows = visibleExperiences(readStore(REAL_DIR))
  const all = []
  const seen = new Set()
  for (const row of [...rows].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    const intent = String(row.intent || '').trim()
    if (intent.length < 12 || intent.length > 160) continue
    if (seen.has(intent)) continue
    seen.add(intent)
    all.push({ id: String(row.id), intent, typeName: String(row.typeName || '未分类') })
  }
  assert.ok(all.length >= 20, `真实库里凑不出 20 条可用意图（实际 ${all.length}）`)
  const picked = []
  const used = new Set()
  for (let index = 0; index < 20; index += 1) {
    let at = Math.round((index * (all.length - 1)) / 19)
    while (used.has(at)) at = (at + 1) % all.length
    used.add(at)
    picked.push(all[at])
  }
  assert.equal(picked.length, 20)
  assert.equal(new Set(picked.map((item) => item.intent)).size, 20, '抽到了重复意图')
  return picked
}

/** 独立解析 usage.jsonl（+ .1），不经 readUsage / shadowReport，用于对账。 */
function independentUsageStats(dir) {
  const rows = []
  for (const file of [path.join(dir, 'usage.jsonl.1'), path.join(dir, 'usage.jsonl')]) {
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        rows.push(JSON.parse(line))
      } catch {
        // 坏行跳过：与 readUsage 口径一致。
      }
    }
  }
  const overlaps = []
  let shadowRows = 0
  let tagRankCount = 0
  for (const row of rows) {
    const shadow = row && row.shadow
    if (shadow === null || typeof shadow !== 'object') continue
    shadowRows += 1
    // 与 shadowReport 新口径一致：只认真正的 number（R1 缺陷修复后）。
    if (typeof shadow.overlapAt5 === 'number' && Number.isFinite(shadow.overlapAt5)) overlaps.push(shadow.overlapAt5)
    // R4 修复后同步（0.25.0）：只有非 null 对象才计入 tagRankSamples（独立口径与报表保持一致）。
    if (shadow.tagRankApplied !== null && typeof shadow.tagRankApplied === 'object') tagRankCount += 1
  }
  return { rows, overlaps, shadowRows, tagRankCount }
}

function medianOf(values) {
  const list = values.map(Number).filter(Number.isFinite).sort((left, right) => left - right)
  if (list.length === 0) return null
  return list.length % 2 === 1
    ? list[(list.length - 1) / 2]
    : (list[list.length / 2 - 1] + list[list.length / 2]) / 2
}

/** 独立算「对象面 + 动作面齐全」覆盖率（测试侧口径，用于和 shadowReport 对账）。 */
function expectedCoverage(dir) {
  ensureTagOverrides(dir)
  const visible = visibleExperiences(readStore(dir))
  let objectAction = 0
  let noTags = 0
  for (const row of visible) {
    const tags = Array.isArray(row.context) ? row.context : []
    if (tags.length === 0) noTags += 1
    const facets = new Set(tags.map((tag) => facetOf(tag)).filter((facet) => facet !== null))
    if (facets.has('object') && facets.has('action')) objectAction += 1
  }
  return {
    visible: visible.length,
    objectAction,
    noTags,
    ratio: visible.length === 0 ? null : round4(objectAction / visible.length),
  }
}

/** 真实库数据文件 sha256（manifest / buckets / usage / 词表覆盖）。 */
function libraryHash(dir) {
  const files = []
  for (const name of BASE_COPY_FILES) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) files.push(name)
  }
  const bucketDir = path.join(dir, 'buckets')
  if (fs.existsSync(bucketDir)) {
    for (const name of fs.readdirSync(bucketDir).sort()) {
      const file = path.join(bucketDir, name)
      if (fs.statSync(file).isFile()) files.push(path.join('buckets', name))
    }
  }
  const out = {}
  for (const relative of files) {
    out[relative] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, relative))).digest('hex')
  }
  return out
}

before(async () => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  report.hashBefore = libraryHash(REAL_DIR)
  report.intents = pickRealIntents()

  report.realStats = independentUsageStats(REAL_DIR)
  report.realReport = shadowReport(REAL_DIR)
  report.realCoverage = expectedCoverage(REAL_DIR)

  console.log(`[realuse-r2] 真实库：${REAL_DIR}`)
  console.log(`[realuse-r2] 20 条真实意图（按 id 均匀跨取）：${JSON.stringify(report.intents.map((item) => ({ id: item.id, typeName: item.typeName, intent: item.intent.slice(0, 40) })))}`)
  console.log(`[realuse-r2] 真实 usage：行 ${report.realStats.rows.length}，shadow 行 ${report.realStats.shadowRows}，overlap 样本 ${report.realStats.overlaps.length}，tagRankApplied ${report.realStats.tagRankCount}`)
  console.log(`[realuse-r2] 真实报表：${JSON.stringify(report.realReport)}`)

  for (const mode of ['off', 'shadow', 'on']) {
    const started = performance.now()
    for (const item of report.intents) {
      report.runs[mode].push(runOne({ mode, intent: item.intent }))
    }
    const runs = report.runs[mode]
    report.timing[mode] = {
      wallMs: Math.round(performance.now() - started),
      recallMsSum: round4(runs.reduce((sum, run) => sum + run.ms, 0)),
      recallMsMedian: round4(medianOf(runs.map((run) => run.ms)) ?? 0),
      recallMsMax: round4(Math.max(...runs.map((run) => run.ms))),
    }
  }

  // 默认配置（真实宿主不传 tagRank）必须等价显式 shadow。抽 5 条有代表性的真实意图：
  // 弱相关被 off 清空的、技能命中的、标签最丰富的，以及首尾各一条。
  for (const index of [0, 4, 9, 12, 19]) {
    report.defaultRuns.push({ index, run: runOne({ mode: 'default', intent: report.intents[index].intent, omitTagRank: true }) })
  }
})

test('① 20 条真实意图：shadow/off 候选 id 序列逐条完全一致，on 档候选数一条都不为 0', () => {
  assert.equal(report.intents.length, 20)
  assert.equal(report.runs.off.length, 20)
  assert.equal(report.runs.shadow.length, 20)
  assert.equal(report.runs.on.length, 20)

  let offNonEmpty = 0
  let onNonEmpty = 0
  let skillHits = 0
  const onZero = []
  for (let index = 0; index < 20; index += 1) {
    const intent = report.intents[index].intent
    const off = report.runs.off[index]
    const shadow = report.runs.shadow[index]
    const on = report.runs.on[index]

    assert.equal(off.intent, intent)
    assert.equal(shadow.intent, intent)
    assert.equal(on.intent, intent)
    assert.deepEqual(
      shadow.ids,
      off.ids,
      `第 ${index + 1} 条真实意图 shadow/off 候选序列不同：${intent}\nshadow=${JSON.stringify(shadow.ids)}\noff=${JSON.stringify(off.ids)}`,
    )
    assert.equal(shadow.count, off.count, `shadow/off 候选数不同：${intent}`)
    assert.equal(on.count, on.ids.length, `on 候选 id 数与候选数不一致：${intent}`)

    // 一轮召回只追加一行 usage，且三档都确实走的是 engram_recall。
    for (const run of [off, shadow, on]) {
      assert.equal(run.appended.length, 1, `一次召回应只追加 1 行 usage：mode=${run.mode} ${intent}`)
      assert.equal(run.appended[0].tool, 'engram_recall')
    }

    // 档位确实生效：shadow 落 tagRankApplied；off 不抽；on 不写影子标签。
    assert.ok(
      shadow.appended[0].shadow && shadow.appended[0].shadow.tagRankApplied,
      `shadow 没有落 usage.shadow.tagRankApplied：${intent}`,
    )
    assert.equal(off.appended[0].shadow, undefined, `tagRank=off 仍写了 shadow：${intent}`)
    const onShadow = on.appended[0].shadow
    assert.equal(onShadow === undefined ? undefined : onShadow.tagRankApplied, undefined, `tagRank=on 不应写 tagRankApplied：${intent}`)

    if (off.ids.length > 0) offNonEmpty += 1
    if (on.count > 0) onNonEmpty += 1
    else onZero.push({ index: index + 1, intent, weak: on.weak, topSimilarity: on.topSimilarity, skill: on.skill })
    if (on.skill !== null) skillHits += 1
    if (off.count === 0 && on.count > 0) {
      // R1 修复的核心场景：off 被「weak 且 topSimilarity<0.2」清空，on 档必须保住候选。
      console.log(`[realuse-r2] ① 弱相关清空对照：off=0 / on=${on.count}（on.weak=${on.weak}, on.topSimilarity=${on.topSimilarity}）｜${intent}`)
    }

    console.log(`[realuse-r2] ① ${String(index + 1).padStart(2, ' ')}. off/shadow 同序 ${off.ids.length} 条；on ${on.count} 条；skill=${on.skill || '-'} ｜ ${intent.slice(0, 34)}`)
  }

  // 契约硬要求：on 档不允许因标签重排被清空。
  assert.deepEqual(onZero, [], `on 档有意图候选数为 0：${JSON.stringify(onZero)}`)
  assert.equal(onNonEmpty, 20, `on 档候选非空 ${onNonEmpty}/20`)
  assert.ok(offNonEmpty >= 16, `20 条真实意图里只有 ${offNonEmpty} 条 off 有候选，样本太弱`)
  console.log(`[realuse-r2] ① off 非空 ${offNonEmpty}/20，on 非空 ${onNonEmpty}/20，技能命中 ${skillHits}/20（技能回执的候选仍按 slim 口径返回）`)
})

test('② 真实 usage 独立解析 shadowReport：样本/中位数/比例/覆盖率逐项对账（真实库 + 20 条批跑复本）', () => {
  const real = report.realReport
  const stats = report.realStats
  const realMedian = medianOf(stats.overlaps)

  assert.equal(real.samples, stats.overlaps.length, `真实样本数不对：report=${real.samples} 独立=${stats.overlaps.length}`)
  assert.equal(real.overlapMedian, realMedian, `真实中位数不对：report=${real.overlapMedian} 独立=${realMedian}`)
  assert.equal(
    real.overlapRatio,
    realMedian === null ? null : round4(realMedian / 5),
    `真实中位数比例不对：report=${real.overlapRatio} 独立=${realMedian === null ? null : round4(realMedian / 5)}`,
  )
  assert.equal(real.tagRankSamples, stats.tagRankCount, `真实 tagRankSamples 不对：report=${real.tagRankSamples} 独立=${stats.tagRankCount}`)
  assert.deepEqual(real.coverage, report.realCoverage, `真实覆盖率不对：report=${JSON.stringify(real.coverage)} 独立=${JSON.stringify(report.realCoverage)}`)
  assert.deepEqual(real.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
  console.log(`[realuse-r2] ② 真实库报表：samples=${real.samples} median=${real.overlapMedian} ratio=${real.overlapRatio} tagRankSamples=${real.tagRankSamples} coverage=${JSON.stringify(real.coverage)}`)

  // 在真实 usage 基础上批跑 20 条真实意图（shadow + tagShadow=true），产生 20 个真实 overlapAt5。
  const reportDir = copyRealLibrary('report')
  try {
    const baseStats = independentUsageStats(reportDir)
    const baseReport = shadowReport(reportDir)
    assert.equal(baseReport.samples, baseStats.overlaps.length, '复本起始样本数不对')

    const batch = runBatch(reportDir, 'shadow', report.intents, { tagShadow: true })
    assert.equal(batch.appended.length, 20, `20 次召回应追加 20 行 usage，实际 ${batch.appended.length}`)

    const newOverlaps = []
    let newTagRank = 0
    for (const [index, row] of batch.appended.entries()) {
      assert.equal(row.tool, 'engram_recall', `第 ${index + 1} 行不是 engram_recall`)
      const shadow = row.shadow
      assert.ok(shadow && typeof shadow === 'object', `第 ${index + 1} 行没有 shadow：${JSON.stringify(shadow)}`)
      assert.equal(typeof shadow.overlapAt5, 'number', `第 ${index + 1} 行 overlapAt5 不是 number：${JSON.stringify(shadow.overlapAt5)}`)
      assert.ok(Number.isFinite(shadow.overlapAt5), `第 ${index + 1} 行 overlapAt5 不是有限数`)
      assert.ok(shadow.overlapAt5 >= 0 && shadow.overlapAt5 <= 5, `overlapAt5 超出 0–5：${shadow.overlapAt5}`)
      newOverlaps.push(shadow.overlapAt5)
      if (shadow.tagRankApplied !== null && typeof shadow.tagRankApplied === 'object') {
        // R4 修复后同步（0.25.0）：null/非对象行跳过，不再当作 tagRank 样本。
        assert.equal(shadow.tagRankApplied.mode, 'shadow')
        assert.ok(Array.isArray(shadow.tagRankApplied.queryTags))
        newTagRank += 1
      }
    }
    assert.equal(newOverlaps.length, 20, `应产生 20 个真实 overlapAt5，实际 ${newOverlaps.length}`)
    // R1 修复后的契约：技能命中早退也要落 tagRankApplied，所以 20 条都应计入。
    assert.equal(newTagRank, 20, `20 次 shadow 召回只有 ${newTagRank} 行 tagRankApplied`)

    const afterStats = independentUsageStats(reportDir)
    const afterReport = shadowReport(reportDir)
    const expectedSamples = baseStats.overlaps.length + newOverlaps.length
    const expectedMedian = medianOf([...baseStats.overlaps, ...newOverlaps])

    assert.equal(afterReport.samples, expectedSamples, `累计样本数不对：report=${afterReport.samples} 独立=${expectedSamples}`)
    assert.equal(afterReport.samples, afterStats.overlaps.length, `报表与独立解析的样本数不一致：report=${afterReport.samples} 独立=${afterStats.overlaps.length}`)
    assert.equal(afterReport.overlapMedian, expectedMedian, `累计中位数不对：report=${afterReport.overlapMedian} 独立=${expectedMedian}`)
    assert.equal(
      afterReport.overlapRatio,
      expectedMedian === null ? null : round4(expectedMedian / 5),
      `累计中位数比例不对：report=${afterReport.overlapRatio} 独立=${expectedMedian === null ? null : round4(expectedMedian / 5)}`,
    )
    assert.equal(
      afterReport.tagRankSamples,
      baseStats.tagRankCount + newTagRank,
      `累计 tagRankSamples 不对：report=${afterReport.tagRankSamples} 独立=${baseStats.tagRankCount + newTagRank}`,
    )
    assert.deepEqual(afterReport.coverage, expectedCoverage(reportDir), '批跑后覆盖率读崩/读偏')
    assert.deepEqual(afterReport.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })

    console.log(`[realuse-r2] ② 20 条真实意图批跑后：samples=${afterReport.samples} median=${afterReport.overlapMedian} ratio=${afterReport.overlapRatio} tagRankSamples=${afterReport.tagRankSamples}`)
    console.log(`[realuse-r2] ② 新 overlapAt5=${JSON.stringify(newOverlaps)}（中位数独立=${expectedMedian}）`)
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true })
    tmpDirs.delete(reportDir)
  }
})

test('③ on 档把「标签命中行」提升到 top3 的次数（只报数，不做阈值断言）', () => {
  let promotions = 0
  let intentsWithPromotion = 0
  let onHitRows = 0
  let offHitRows = 0
  let taggedIntents = 0
  const details = []

  for (let index = 0; index < 20; index += 1) {
    const intent = report.intents[index].intent
    const applied = report.runs.shadow[index].appended[0].shadow.tagRankApplied
    assert.ok(applied, `shadow 缺 tagRankApplied：${intent}`)
    assert.ok(Array.isArray(applied.queryTags), `queryTags 不是数组：${intent}`)
    assert.ok(applied.queryTags.length <= 8, `queryTags 超上限：${JSON.stringify(applied.queryTags)}`)
    const lowered = applied.queryTags.map((tag) => String(tag).toLowerCase())
    assert.equal(new Set(lowered).size, lowered.length, `queryTags 有重复：${JSON.stringify(applied.queryTags)}`)

    const queryTags = applied.queryTags.map((tag) => String(tag))
    if (queryTags.length > 0) taggedIntents += 1
    const querySet = new Set(queryTags.map((tag) => tag.toLowerCase()))
    const isTagHit = (row) => row.context.some((tag) => querySet.has(String(tag).toLowerCase()))

    const onTop = report.runs.on[index].rows.slice(0, LIMIT)
    const offTop = report.runs.off[index].rows.slice(0, LIMIT)
    const onHits = onTop.filter(isTagHit)
    const offHits = offTop.filter(isTagHit)
    const offTopIds = new Set(offTop.map((row) => row.id))
    const promoted = onHits.filter((row) => !offTopIds.has(row.id))

    onHitRows += onHits.length
    offHitRows += offHits.length
    promotions += promoted.length
    if (promoted.length > 0) {
      intentsWithPromotion += 1
      details.push({
        index: index + 1,
        intent: intent.slice(0, 36),
        queryTags,
        promoted: promoted.map((row) => row.id),
        onTop: onTop.map((row) => row.id),
        offTop: offTop.map((row) => row.id),
      })
    }
  }

  // 结构性检查：数字必须自洽；提升次数是观测值，不设通过阈值（本轮只报数）。
  assert.ok(taggedIntents > 0, '20 条真实意图里一条标签都没抽出来，标签命中行统计没有意义')
  assert.ok(promotions >= 0)
  assert.ok(promotions <= onHitRows, `提升次数 ${promotions} 大于 on top3 标签命中行数 ${onHitRows}`)
  assert.ok(intentsWithPromotion <= taggedIntents)

  console.log(`[realuse-r2] ③ 有标签意图 ${taggedIntents}/20；on top3 标签命中行 ${onHitRows} 行，off top3 ${offHitRows} 行；`)
  console.log(`[realuse-r2] ③ on 把「off top3 之外的标签命中行」提进 top3：${promotions} 行次，涉及 ${intentsWithPromotion} 条意图`)
  console.log(`[realuse-r2] ③ 提升明细：${JSON.stringify(details)}`)
})

test('④ 真实库 sha256 前后一致（全程只读复本）', () => {
  const hashAfter = libraryHash(REAL_DIR)
  assert.deepEqual(hashAfter, report.hashBefore, `真实库被改动了：before=${JSON.stringify(report.hashBefore)}\nafter=${JSON.stringify(hashAfter)}`)
  console.log(`[realuse-r2] ④ 真实库 ${Object.keys(hashAfter).length} 个文件 sha256 前后一致`)
})

test('⑤ 三档耗时只报数（execute 本身，不含复本复制）', () => {
  for (const mode of ['off', 'shadow', 'on']) {
    const timing = report.timing[mode]
    assert.ok(timing, `缺少 ${mode} 的耗时记录`)
    assert.ok(timing.recallMsSum > 0, `${mode} 的 20 次 execute 总耗时异常：${timing.recallMsSum}`)
  }
  console.log(`[realuse-r2] ⑤ 三档耗时（20 次/档）：${JSON.stringify(report.timing)}`)
})

test('⑥ 默认配置（不传 tagRank）在真实意图上等价显式 shadow，默认值确为 shadow', () => {
  assert.equal(ENGINE_CONFIG_DEFAULTS.tagRank, 'shadow', `默认 tagRank 不是 shadow：${ENGINE_CONFIG_DEFAULTS.tagRank}`)
  assert.equal(report.defaultRuns.length, 5)
  for (const { index, run } of report.defaultRuns) {
    const intent = report.intents[index].intent
    const off = report.runs.off[index]
    const shadow = report.runs.shadow[index]
    assert.equal(run.intent, intent)
    assert.deepEqual(
      run.ids,
      off.ids,
      `默认配置候选与 off 不同：${intent}\ndefault=${JSON.stringify(run.ids)}\noff=${JSON.stringify(off.ids)}`,
    )
    assert.deepEqual(
      run.ids,
      shadow.ids,
      `默认配置候选与显式 shadow 不同：${intent}\ndefault=${JSON.stringify(run.ids)}\nshadow=${JSON.stringify(shadow.ids)}`,
    )
    const applied = run.appended[0].shadow && run.appended[0].shadow.tagRankApplied
    assert.ok(applied, `默认配置没有落 tagRankApplied：${intent}`)
    assert.deepEqual(applied, shadow.appended[0].shadow.tagRankApplied, `默认配置与显式 shadow 的 tagRankApplied 不同：${intent}`)
    assert.equal(applied.mode, 'shadow')
    console.log(`[realuse-r2] ⑥ 默认配置 #${index + 1} 候选 ${run.ids.length} 条（off=${off.count}, shadow=${shadow.count}，默认=shadow 与 off 同口径），queryTags=${JSON.stringify(applied.queryTags)} ｜ ${intent.slice(0, 30)}`)
  }
})

after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  tmpDirs.clear()
})
