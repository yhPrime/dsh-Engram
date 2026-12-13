/**
 * 0.25.0 · 第 4 轮 · 模拟真实使用（R4）：真实库只读复本上的影子报表对账 + 20 条真实意图三档复跑
 *
 * 本文件站在「真实宿主每天怎么用」的角度，只做四件事（外加一条词表隔离回归）：
 *   ① 真实 usage 上跑 shadowReport，把 samples / overlapMedian / overlapRatio / tagRankSamples /
 *      tagHitRate / tagReadyRate 六项指标（以及 coverage）用独立解析逐项对账；
 *      当前真实库的基线应为 samples=0、tagRankSamples=0、coverage.ratio=0.3389。
 *   ② 20 条真实意图 × tagRank 三档各跑一次全新复本：三档都不崩；shadow 与 off 的候选 id 序列逐条一致；
 *      档位落盘形态符合契约（shadow 记 tagRankApplied、off 不抽、on 不写影子）。
 *   ③ 同一个复本上连续跑 20 条真实意图（shadow + tagShadow=true）：批跑后
 *      tagReadyRate 必须等于「tagRankApplied.queryTags 非空」的样本占比，
 *      tagHitRate 必须等于「overlapAt5>0」的样本占比；再用独立解析把六项指标对一遍。
 *   ④ 真实库 sha256 前后一致（全程只读复本，真实库一个字节都不写）。
 *   附：shadowReport 内部 ensureTagOverrides 必须按「本次报表的目录」加载词表，
 *      两个复本交替读取时覆盖率不能串味。
 *
 * 纪律：
 *   - 真实库只读：所有召回都在 os.tmpdir() 复本里跑，真实库前后 sha256 必须一致；
 *   - 每次三档召回用全新复本，避免上一次召回的 usage/pending 写回影响下一次候选池；
 *   - 复本包含 manifest + buckets + tag-registry + usage（含 .1）+ 技能顶层元数据
 *     （SKILL.md / skill.json 等；不复制 ppt-master 的 4 万文件资源目录）；
 *   - 不 commit、不改版本号、不 import 被测实现里的私有函数替代真实调用。
 *
 * Run: node --test kernel/tests/iter-0250-r4-realuse.test.mjs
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
const INTENT_COUNT = 20
const SESSION_ID = 'sess-0250-r4-realuse'
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']
const EXPECTED_BASELINE = { samples: 0, tagRankSamples: 0, coverageRatio: 0.3389 }

const tmpDirs = new Set()
const report = {
  intents: [],
  tiers: { off: [], shadow: [], on: [] },
  timing: {},
  baseline: { report: null, stats: null, coverage: null },
  batch: null,
  hashBefore: null,
}

const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse-r4' } } } }

function round4(value) {
  return Math.round(Number(value) * 1e4) / 1e4
}

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

/** 只复制技能目录的顶层文件（SKILL.md / skill.json 等），跳过 templates/scripts 大目录。 */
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
  const dir = newTempDir(`exp0250-r4-realuse-${tag}-`)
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
    cwd: 'C:/work/realuse-r4',
  }
  if (tagRank !== undefined) config.tagRank = tagRank
  return createTools(config, (definition) => definition)
}

function recallOf(tools) {
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, '工具面里没有 engram_recall')
  return recall
}

/** 把回执候选压成可对比的 {id, context}；id 取主证据。 */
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

/** 单次召回：全新复本 + 只测 execute 本身（复制耗时不计入三档耗时）。 */
function runOne({ mode, intent }) {
  const dir = copyRealLibrary(`tier-${mode}`)
  try {
    // 取全量 usage 行数（不受 readUsage 默认 5000 上限影响），确保只截本次追加的行。
    const baseRows = readUsage(dir, 1e9).length
    const recall = recallOf(makeToolsFor(dir, mode))
    const started = performance.now()
    let out = null
    let error = null
    try {
      out = recall.execute({ intent, limit: LIMIT }, EXEC)
    } catch (err) {
      // 真实召回崩溃不能拖垮整轮：记下来继续跑其余意图，缺陷由 ② 统一断言。
      error = String((err && err.message) || err)
    }
    const ms = performance.now() - started
    const appended = readUsage(dir, 1e9).slice(baseRows)
    const rows = error === null ? candidatesOf(out) : []
    const usageRow = appended.length > 0 ? appended[appended.length - 1] : null
    return {
      mode,
      intent,
      ms,
      error,
      rows,
      ids: rows.map((row) => row.id),
      count: error === null ? rows.length : -1,
      skill: error === null && out.skill && out.skill.id ? String(out.skill.id) : null,
      weak: error === null && out.weak === true,
      topSimilarity: error === null ? out.topSimilarity : undefined,
      appended,
      applied: usageRow && usageRow.shadow && usageRow.shadow.tagRankApplied
        ? usageRow.shadow.tagRankApplied
        : null,
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    tmpDirs.delete(dir)
  }
}

/** 同一复本上连续召回（给 shadowReport 累积真实 usage 样本）。 */
function runBatch(dir, mode, intents, extraArgs = {}) {
  const recall = recallOf(makeToolsFor(dir, mode))
  const baseRows = readUsage(dir, 1e9).length
  const runs = []
  for (const item of intents) {
    try {
      const out = recall.execute({ intent: item.intent, limit: LIMIT, ...extraArgs }, EXEC)
      runs.push({
        intent: item.intent,
        ok: true,
        error: null,
        out,
        count: candidatesOf(out).length,
      })
    } catch (err) {
      runs.push({
        intent: item.intent,
        ok: false,
        error: String((err && err.message) || err),
        out: null,
        count: -1,
      })
    }
  }
  return { runs, appended: readUsage(dir, 1e9).slice(baseRows) }
}

/** 从真实库按 id 排序后「均匀跨取」20 条互不重复的意图（不按召回结果挑）。 */
function pickRealIntents() {
  const rows = visibleExperiences(readStore(REAL_DIR))
  const seen = new Set()
  const all = []
  for (const row of [...rows].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    const intent = String(row.intent || '').trim()
    if (intent.length < 12 || intent.length > 160) continue
    if (seen.has(intent)) continue
    seen.add(intent)
    all.push({ id: String(row.id), intent, typeName: String(row.typeName || '未分类') })
  }
  assert.ok(all.length >= INTENT_COUNT, `真实库里凑不出 ${INTENT_COUNT} 条可用意图（实际 ${all.length}）`)
  const picked = []
  const used = new Set()
  for (let index = 0; index < INTENT_COUNT; index += 1) {
    let at = Math.round((index * (all.length - 1)) / (INTENT_COUNT - 1))
    while (used.has(at)) at = (at + 1) % all.length
    used.add(at)
    picked.push(all[at])
  }
  assert.equal(picked.length, INTENT_COUNT)
  assert.equal(new Set(picked.map((item) => item.intent)).size, INTENT_COUNT, '抽到了重复意图')
  return picked
}

/** 独立解析 usage.jsonl（+ .1），只看最后 5000 行，口径与 shadowReport 对齐。 */
function readUsageRowsIndependent(dir) {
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
  return rows.slice(-5000)
}

/** 独立解析 usage：六项指标全部由测试侧重新算，不经过 readUsage / shadowReport。 */
function independentUsageStats(dir) {
  const rows = readUsageRowsIndependent(dir)
  let shadowRows = 0
  const overlaps = []
  let overlapHits = 0
  let tagRankSamples = 0
  let tagReady = 0
  for (const row of rows) {
    const shadow = row && row.shadow
    if (shadow === null || typeof shadow !== 'object') continue
    shadowRows += 1
    // 只认 0–5 的真数字：null / '' / false / '3' / -1 / 6 都不算样本。
    const overlap = shadow.overlapAt5
    if (typeof overlap === 'number' && Number.isFinite(overlap) && overlap >= 0 && overlap <= 5) {
      overlaps.push(overlap)
      if (overlap > 0) overlapHits += 1
    }
    // R4 修复后同步（0.25.0）：只有非 null 对象才计入 tagRankSamples；queryTags 非空数组才算可用。
    if (shadow.tagRankApplied !== null && typeof shadow.tagRankApplied === 'object') {
      tagRankSamples += 1
      if (Array.isArray(shadow.tagRankApplied.queryTags) && shadow.tagRankApplied.queryTags.length > 0) {
        tagReady += 1
      }
    }
  }
  const median = medianOf(overlaps)
  return {
    rows,
    shadowRows,
    overlaps,
    overlapHits,
    tagRankSamples,
    tagReady,
    median,
    overlapRatio: median === null ? null : round4(median / 5),
    tagHitRate: overlaps.length === 0 ? null : round4(overlapHits / overlaps.length),
    tagReadyRate: tagRankSamples === 0 ? null : round4(tagReady / tagRankSamples),
  }
}

function medianOf(values) {
  const list = values.map(Number).filter(Number.isFinite).sort((left, right) => left - right)
  if (list.length === 0) return null
  return list.length % 2 === 1
    ? list[(list.length - 1) / 2]
    : (list[list.length / 2 - 1] + list[list.length / 2]) / 2
}

/** 独立算覆盖率（测试侧口径）：可见经验里「对象面 + 动作面」齐全的占比。 */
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

  // ① 的基线：真实 usage / 真实库覆盖率，全部只读。
  report.baseline.report = shadowReport(REAL_DIR)
  report.baseline.stats = independentUsageStats(REAL_DIR)
  report.baseline.coverage = expectedCoverage(REAL_DIR)

  console.log(`[realuse-r4] 真实库：${REAL_DIR}`)
  console.log(`[realuse-r4] 20 条真实意图（按 id 均匀跨取）：${JSON.stringify(report.intents.map((item) => ({ id: item.id, typeName: item.typeName, intent: item.intent.slice(0, 40) })))}`)
  console.log(`[realuse-r4] 真实 usage：行 ${report.baseline.stats.rows.length}，shadow 行 ${report.baseline.stats.shadowRows}，overlap 样本 ${report.baseline.stats.overlaps.length}，tagRankApplied ${report.baseline.stats.tagRankSamples}`)
  console.log(`[realuse-r4] 真实报表：${JSON.stringify(report.baseline.report)}`)

  // ② 20 条真实意图 × 三档，每条都从真实库复制一份全新复本。
  for (const mode of ['off', 'shadow', 'on']) {
    const started = performance.now()
    for (const item of report.intents) {
      report.tiers[mode].push(runOne({ mode, intent: item.intent }))
    }
    const runs = report.tiers[mode]
    const ok = runs.filter((run) => run.error === null)
    report.timing[mode] = {
      wallMs: Math.round(performance.now() - started),
      attempts: runs.length,
      successes: ok.length,
      recallMsSum: round4(ok.reduce((sum, run) => sum + run.ms, 0)),
      recallMsMedian: round4(medianOf(ok.map((run) => run.ms)) ?? 0),
      recallMsMax: ok.length === 0 ? null : round4(Math.max(...ok.map((run) => run.ms))),
    }
  }
  console.log(`[realuse-r4] ② 三档 × ${INTENT_COUNT} 条真实意图已完成（成功 ${['off', 'shadow', 'on'].map((mode) => report.timing[mode].successes).join('/')}）`)

  // ③ 同一个复本上连续跑 20 条真实意图，积累真实 shadow 样本供报表对账。
  const batchDir = copyRealLibrary('batch-shadow')
  const baseStats = independentUsageStats(batchDir)
  const baseReport = shadowReport(batchDir)
  const batch = runBatch(batchDir, 'shadow', report.intents, { tagShadow: true })
  report.batch = {
    dir: batchDir,
    baseStats,
    baseReport,
    runs: batch.runs,
    appended: batch.appended,
    afterStats: independentUsageStats(batchDir),
    afterReport: shadowReport(batchDir),
    afterCoverage: expectedCoverage(batchDir),
  }
  console.log(`[realuse-r4] ③ 批跑 20 条 shadow：回执 ${batch.runs.length} 次，落 usage ${batch.appended.length} 行；批跑后报表 ${JSON.stringify(report.batch.afterReport)}`)
})

test('① 真实 usage 上六项指标与独立解析逐项对账，基线 samples=0 / tagRankSamples=0 / coverage.ratio=0.3389', () => {
  const actual = report.baseline.report
  const stats = report.baseline.stats
  assert.ok(actual && stats, '基线报表或独立解析缺失')

  assert.equal(actual.samples, stats.overlaps.length, `samples 与独立解析不一致：report=${actual.samples} 独立=${stats.overlaps.length}`)
  assert.equal(actual.overlapMedian, stats.median, `overlapMedian 不一致：report=${actual.overlapMedian} 独立=${stats.median}`)
  assert.equal(actual.overlapRatio, stats.overlapRatio, `overlapRatio 不一致：report=${actual.overlapRatio} 独立=${stats.overlapRatio}`)
  assert.equal(actual.tagRankSamples, stats.tagRankSamples, `tagRankSamples 不一致：report=${actual.tagRankSamples} 独立=${stats.tagRankSamples}`)
  assert.equal(actual.tagHitRate, stats.tagHitRate, `tagHitRate 不一致：report=${actual.tagHitRate} 独立=${stats.tagHitRate}`)
  assert.equal(actual.tagReadyRate, stats.tagReadyRate, `tagReadyRate 不一致：report=${actual.tagReadyRate} 独立=${stats.tagReadyRate}`)
  assert.deepEqual(actual.coverage, report.baseline.coverage, `coverage 不一致：report=${JSON.stringify(actual.coverage)} 独立=${JSON.stringify(report.baseline.coverage)}`)
  assert.deepEqual(actual.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
  assert.equal(actual.storeError, undefined, `真实库读取失败：${actual.storeError}`)
  assert.equal(actual.noDataDir, undefined, '真实库不应返回 noDataDir')

  // 当前快照的硬基线：0.25.0 尚未在真实库上产生 shadow 样本。
  assert.equal(stats.shadowRows, 0, `真实 usage 里已有 ${stats.shadowRows} 行 shadow，基线快照变了，请先确认是否被真实宿主写过`)
  assert.equal(actual.samples, EXPECTED_BASELINE.samples, `真实样本数应为 ${EXPECTED_BASELINE.samples}，实际 ${actual.samples}`)
  assert.equal(actual.tagRankSamples, EXPECTED_BASELINE.tagRankSamples, `真实 tagRankSamples 应为 ${EXPECTED_BASELINE.tagRankSamples}，实际 ${actual.tagRankSamples}`)
  assert.equal(actual.overlapMedian, null)
  assert.equal(actual.overlapRatio, null)
  assert.equal(actual.tagHitRate, null)
  assert.equal(actual.tagReadyRate, null)
  assert.equal(actual.coverage.ratio, EXPECTED_BASELINE.coverageRatio, `真实覆盖率应为 ${EXPECTED_BASELINE.coverageRatio}，实际 ${actual.coverage.ratio}`)
  assert.ok(actual.coverage.visible > 0, '真实库可见经验为 0，覆盖率没有意义')

  console.log(`[realuse-r4] ① 六项指标（独立解析对账通过）：samples=${actual.samples} overlapMedian=${actual.overlapMedian} overlapRatio=${actual.overlapRatio} tagRankSamples=${actual.tagRankSamples} tagHitRate=${actual.tagHitRate} tagReadyRate=${actual.tagReadyRate}`)
  console.log(`[realuse-r4] ① coverage：visible=${actual.coverage.visible} objectAction=${actual.coverage.objectAction} noTags=${actual.coverage.noTags} ratio=${actual.coverage.ratio}`)
})

test('② 20 条真实意图三档都不崩，shadow/off 候选 id 序列逐条完全一致', () => {
  assert.equal(report.intents.length, INTENT_COUNT)
  for (const mode of ['off', 'shadow', 'on']) {
    assert.equal(report.tiers[mode].length, INTENT_COUNT, `${mode} 档结果数不是 ${INTENT_COUNT}`)
  }

  let pairs = 0
  let offNonEmpty = 0
  let onNonEmpty = 0
  let skillHits = 0
  const crashes = []
  const onZero = []

  for (let index = 0; index < INTENT_COUNT; index += 1) {
    const item = report.intents[index]
    const off = report.tiers.off[index]
    const shadow = report.tiers.shadow[index]
    const on = report.tiers.on[index]
    assert.equal(off.intent, item.intent)
    assert.equal(shadow.intent, item.intent)
    assert.equal(on.intent, item.intent)

    for (const run of [off, shadow, on]) {
      if (run.error !== null) crashes.push({ mode: run.mode, index: index + 1, intent: item.intent, message: run.error })
    }
    if (off.error !== null || shadow.error !== null || on.error !== null) continue

    assert.deepEqual(
      shadow.ids,
      off.ids,
      `第 ${index + 1} 条真实意图 shadow/off 候选序列不同：${item.intent}\nshadow=${JSON.stringify(shadow.ids)}\noff=${JSON.stringify(off.ids)}`,
    )
    assert.equal(shadow.count, off.count)
    assert.equal(on.count, on.ids.length)
    for (const run of [off, shadow, on]) {
      assert.equal(run.appended.length, 1, `一次召回应只追加 1 行 usage：mode=${run.mode} ${item.intent}`)
      assert.equal(run.appended[0].tool, 'engram_recall')
    }

    // 档位落盘形态：shadow 记标签、off 完全不抽、on 不写影子标签。
    assert.ok(shadow.applied, `shadow 没有落 usage.shadow.tagRankApplied：${item.intent}`)
    assert.equal(shadow.applied.mode, 'shadow')
    assert.ok(Array.isArray(shadow.applied.queryTags), `queryTags 不是数组：${item.intent}`)
    assert.ok(shadow.applied.queryTags.length <= 8, `queryTags 超上限：${JSON.stringify(shadow.applied.queryTags)}`)
    assert.equal(off.appended[0].shadow, undefined, `tagRank=off 仍写了 shadow：${item.intent}`)
    const onShadow = on.appended[0].shadow
    assert.equal(onShadow === undefined ? undefined : onShadow.tagRankApplied, undefined, `tagRank=on 不应写 tagRankApplied：${item.intent}`)

    if (off.count > 0) offNonEmpty += 1
    if (on.count > 0) onNonEmpty += 1
    else onZero.push({ index: index + 1, intent: item.intent, applied: shadow.applied, weak: on.weak, topSimilarity: on.topSimilarity })
    if (on.skill !== null) skillHits += 1
    pairs += 1
  }

  assert.deepEqual(crashes, [], `真实召回崩溃：${JSON.stringify(crashes)}`)
  assert.equal(pairs, INTENT_COUNT, `只比对了 ${pairs}/${INTENT_COUNT} 对 shadow/off`)
  assert.deepEqual(onZero, [], `on 档有意图候选数为 0（标签已生效却仍被清空）：${JSON.stringify(onZero)}`)
  assert.ok(offNonEmpty >= 16, `20 条真实意图里只有 ${offNonEmpty} 条 off 有候选，样本太弱`)
  assert.equal(onNonEmpty, INTENT_COUNT, `on 档候选非空 ${onNonEmpty}/${INTENT_COUNT}`)

  console.log(`[realuse-r4] ② ${pairs}/${INTENT_COUNT} 对 shadow/off 候选 id 序列一致；off 非空 ${offNonEmpty}/${INTENT_COUNT}，on 非空 ${onNonEmpty}/${INTENT_COUNT}，技能命中 ${skillHits}/${INTENT_COUNT}`)
})

test('③ 20 条真实意图批跑 shadow：tagReadyRate=queryTags 非空率、tagHitRate=overlapAt5>0 占比，六项指标再对账', () => {
  const batch = report.batch
  assert.ok(batch, '批跑结果缺失')
  assert.equal(batch.runs.length, INTENT_COUNT)
  const failed = batch.runs.filter((run) => run.ok !== true)
  assert.deepEqual(failed, [], `批跑召回崩溃：${JSON.stringify(failed)}`)
  assert.equal(batch.appended.length, INTENT_COUNT, `20 次召回应追加 ${INTENT_COUNT} 行 usage，实际 ${batch.appended.length}`)

  // 基线必须是 0 样本，才能把「批跑后比例」直接读成 20 条新样本的占比。
  assert.equal(batch.baseStats.overlaps.length, 0, `批跑前复本已有 ${batch.baseStats.overlaps.length} 个 overlap 样本`)
  assert.equal(batch.baseStats.tagRankSamples, 0, `批跑前复本已有 ${batch.baseStats.tagRankSamples} 个 tagRank 样本`)

  const fresh = []
  for (let index = 0; index < batch.appended.length; index += 1) {
    const row = batch.appended[index]
    assert.equal(row.tool, 'engram_recall', `第 ${index + 1} 行不是 engram_recall`)
    const shadow = row.shadow
    assert.ok(shadow && typeof shadow === 'object', `第 ${index + 1} 行没有 shadow：${JSON.stringify(shadow)}`)
    assert.equal(typeof shadow.overlapAt5, 'number', `第 ${index + 1} 行 overlapAt5 不是 number：${JSON.stringify(shadow.overlapAt5)}`)
    assert.ok(Number.isFinite(shadow.overlapAt5), `第 ${index + 1} 行 overlapAt5 不是有限数`)
    assert.ok(shadow.overlapAt5 >= 0 && shadow.overlapAt5 <= 5, `第 ${index + 1} 行 overlapAt5 超出 0–5：${shadow.overlapAt5}`)
    assert.ok(shadow.tagRankApplied, `第 ${index + 1} 行 shadow 没带 tagRankApplied`)
    assert.equal(shadow.tagRankApplied.mode, 'shadow')
    assert.ok(Array.isArray(shadow.tagRankApplied.queryTags), `第 ${index + 1} 行 queryTags 不是数组`)
    // 回执里的影子与落盘必须同源：同一行的 overlapAt5 不能两套数。
    const out = batch.runs[index].out
    assert.ok(out && out.tagShadow, `第 ${index + 1} 次召回回执没有 tagShadow`)
    assert.equal(out.tagShadow.overlapAt5, shadow.overlapAt5, `第 ${index + 1} 行回执/落盘 overlapAt5 不一致`)
    fresh.push({
      overlapAt5: shadow.overlapAt5,
      queryTags: shadow.tagRankApplied.queryTags,
    })
  }
  assert.equal(fresh.length, INTENT_COUNT)

  const readyCount = fresh.filter((item) => item.queryTags.length > 0).length
  const hitCount = fresh.filter((item) => item.overlapAt5 > 0).length
  assert.ok(readyCount > 0, '20 条真实意图一条标签都没抽出来，标签可用率没有意义')

  const after = batch.afterReport
  const stats = batch.afterStats
  assert.equal(after.samples, INTENT_COUNT, `批跑后 samples 应为 ${INTENT_COUNT}，实际 ${after.samples}`)
  assert.equal(after.tagRankSamples, INTENT_COUNT, `批跑后 tagRankSamples 应为 ${INTENT_COUNT}，实际 ${after.tagRankSamples}`)

  // 契约核心：两个率必须等于批跑样本里的独立占比。
  assert.equal(
    after.tagReadyRate,
    round4(readyCount / INTENT_COUNT),
    `tagReadyRate 与 queryTags 非空率不一致：report=${after.tagReadyRate} 独立=${round4(readyCount / INTENT_COUNT)}（${readyCount}/${INTENT_COUNT}）`,
  )
  assert.equal(
    after.tagHitRate,
    round4(hitCount / INTENT_COUNT),
    `tagHitRate 与 overlapAt5>0 占比不一致：report=${after.tagHitRate} 独立=${round4(hitCount / INTENT_COUNT)}（${hitCount}/${INTENT_COUNT}）`,
  )

  // 六项指标 + coverage 再与独立解析对账。
  assert.equal(after.samples, stats.overlaps.length)
  assert.equal(after.overlapMedian, stats.median, `overlapMedian 不一致：report=${after.overlapMedian} 独立=${stats.median}`)
  assert.equal(after.overlapRatio, stats.overlapRatio)
  assert.equal(after.tagRankSamples, stats.tagRankSamples)
  assert.equal(after.tagHitRate, stats.tagHitRate)
  assert.equal(after.tagReadyRate, stats.tagReadyRate)
  assert.deepEqual(after.coverage, batch.afterCoverage)
  assert.deepEqual(after.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
  assert.equal(after.storeError, undefined)

  console.log(`[realuse-r4] ③ tagReadyRate=${after.tagReadyRate}（queryTags 非空 ${readyCount}/${INTENT_COUNT}）；tagHitRate=${after.tagHitRate}（overlapAt5>0 ${hitCount}/${INTENT_COUNT}）`)
  console.log(`[realuse-r4] ③ 批跑后六项指标：samples=${after.samples} overlapMedian=${after.overlapMedian} overlapRatio=${after.overlapRatio} tagRankSamples=${after.tagRankSamples} tagHitRate=${after.tagHitRate} tagReadyRate=${after.tagReadyRate} coverage.ratio=${after.coverage.ratio}`)
  console.log(`[realuse-r4] ③ 新 overlapAt5=${JSON.stringify(fresh.map((item) => item.overlapAt5))}`)
  console.log(`[realuse-r4] ③ 新 queryTags=${JSON.stringify(fresh.map((item) => item.queryTags))}`)
})

test('④ shadowReport 只认 0–5 真数字 overlapAt5：越界/字符串/null/布尔被剔除，5 与 0 计入', () => {
  const batch = report.batch
  assert.ok(batch, '批跑结果缺失')
  const dir = batch.dir
  const before = batch.afterReport
  const beforeStats = batch.afterStats
  assert.equal(before.samples, beforeStats.overlaps.length)

  const injected = [
    { name: 'overlap-6', overlapAt5: 6 },
    { name: 'overlap-negative', overlapAt5: -1 },
    { name: 'overlap-string', overlapAt5: '3' },
    { name: 'overlap-null', overlapAt5: null },
    { name: 'overlap-boolean', overlapAt5: true },
    { name: 'overlap-over-boundary', overlapAt5: 5.0001 },
    { name: 'overlap-5', overlapAt5: 5 },
    { name: 'overlap-0', overlapAt5: 0 },
  ]
  fs.appendFileSync(
    path.join(dir, 'usage.jsonl'),
    `${injected.map((item) => JSON.stringify({ at: new Date().toISOString(), tool: 'engram_recall', intent: item.name, shadow: { overlapAt5: item.overlapAt5 } })).join('\n')}\n`,
    'utf8',
  )

  const after = shadowReport(dir)
  const afterStats = independentUsageStats(dir)
  const expectedOverlaps = [...beforeStats.overlaps, 5, 0]
  const expectedMedian = medianOf(expectedOverlaps)
  const expectedHits = beforeStats.overlapHits + 1

  assert.equal(after.samples, expectedOverlaps.length, `注入后样本数不对：report=${after.samples} 期望=${expectedOverlaps.length}`)
  assert.equal(after.samples, afterStats.overlaps.length, '报表与独立解析的样本数不一致')
  assert.equal(after.overlapMedian, expectedMedian, `注入后中位数不对：report=${after.overlapMedian} 期望=${expectedMedian}`)
  assert.equal(after.overlapRatio, round4(expectedMedian / 5), `注入后比例不对：report=${after.overlapRatio}`)
  assert.equal(
    after.tagHitRate,
    round4(expectedHits / expectedOverlaps.length),
    `注入后 tagHitRate 不对：report=${after.tagHitRate} 期望=${round4(expectedHits / expectedOverlaps.length)}`,
  )
  // 边界行没有 tagRankApplied：标签样本与可用率都不能动。
  assert.equal(after.tagRankSamples, before.tagRankSamples, '边界注入行不应增加 tagRankSamples')
  assert.equal(after.tagReadyRate, before.tagReadyRate, '边界注入行不应改变 tagReadyRate')
  assert.deepEqual(after.coverage, before.coverage, '边界注入行不应改变覆盖率')

  console.log(`[realuse-r4] ④ 注入 6/-1/'3'/null/true/5.0001/5/0：samples ${before.samples}→${after.samples}（只计入 5 与 0），median=${after.overlapMedian}，tagHitRate=${after.tagHitRate}，tagRankSamples 保持 ${after.tagRankSamples}`)
})

test('⑤ shadowReport 按自己的目录加载词表（ensureTagOverrides）：两个复本交替读取，覆盖率不串味', () => {
  const baseDir = copyRealLibrary('registry-base')
  const overrideDir = copyRealLibrary('registry-override')
  try {
    // 真实库里「回执」是出现多次的标签但未登记面；只在本复本把它补成 object 面，用来制造覆盖率差异。
    const registryFile = path.join(overrideDir, 'tag-registry.json')
    const registry = JSON.parse(fs.readFileSync(registryFile, 'utf8'))
    const tags = Array.isArray(registry.tags) ? registry.tags : []
    assert.ok(!tags.some((item) => String(item && item.name || '') === '回执'), '真实词表已登记「回执」，本用例需要换一个未登记标签')
    registry.tags = [...tags, { name: '回执', facet: 'object', description: 'R4 临时复本：对象面覆盖', aliases: [] }]
    fs.writeFileSync(registryFile, `${JSON.stringify(registry, null, 2)}\n`, 'utf8')

    const baseFirst = shadowReport(baseDir)
    const overrideReport = shadowReport(overrideDir)
    const baseAgain = shadowReport(baseDir)
    const baseCoverage = expectedCoverage(baseDir)
    const overrideCoverage = expectedCoverage(overrideDir)

    assert.deepEqual(baseFirst.coverage, baseCoverage, `基础复本覆盖率不对：${JSON.stringify(baseFirst.coverage)} vs ${JSON.stringify(baseCoverage)}`)
    assert.deepEqual(overrideReport.coverage, overrideCoverage, `覆盖词表复本的覆盖率不对：${JSON.stringify(overrideReport.coverage)} vs ${JSON.stringify(overrideCoverage)}`)
    assert.deepEqual(baseAgain.coverage, baseCoverage, `读覆盖词表复本后，基础复本覆盖率被污染：${JSON.stringify(baseAgain.coverage)} vs ${JSON.stringify(baseCoverage)}`)
    assert.equal(baseFirst.coverage.ratio, EXPECTED_BASELINE.coverageRatio)
    assert.ok(
      overrideReport.coverage.objectAction > baseCoverage.objectAction,
      `覆盖词表没有提高对象+动作齐全数：base=${baseCoverage.objectAction} override=${overrideReport.coverage.objectAction}`,
    )
    assert.notEqual(overrideReport.coverage.ratio, baseFirst.coverage.ratio, '两个复本覆盖率相同，词表覆盖没有生效')

    console.log(`[realuse-r4] ⑤ 词表隔离：基础 ${baseFirst.coverage.objectAction}/${baseFirst.coverage.visible}=${baseFirst.coverage.ratio}；覆盖词表 ${overrideReport.coverage.objectAction}/${overrideReport.coverage.visible}=${overrideReport.coverage.ratio}；再读基础 ${baseAgain.coverage.ratio}`)
  } finally {
    for (const dir of [baseDir, overrideDir]) {
      fs.rmSync(dir, { recursive: true, force: true })
      tmpDirs.delete(dir)
    }
  }
})

test('⑥ 真实库 sha256 前后一致（全程只读复本）', () => {
  const hashAfter = libraryHash(REAL_DIR)
  assert.deepEqual(hashAfter, report.hashBefore, `真实库被改动了：before=${JSON.stringify(report.hashBefore)}\nafter=${JSON.stringify(hashAfter)}`)
  console.log(`[realuse-r4] ⑥ 真实库 ${Object.keys(hashAfter).length} 个文件 sha256 前后一致`)
})

after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  tmpDirs.clear()
})
