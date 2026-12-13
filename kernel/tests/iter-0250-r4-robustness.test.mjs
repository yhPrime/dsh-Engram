/**
 * 0.25.0（HEAD cffb6fb）第 4 轮 · 健壮性测试（只测不改 kernel/ui/client 源码）
 *
 * 被测：
 *  - kernel/tag-rank.js：shadowReport(dataDir) 的坏输入边界；
 *  - kernel/tools.js：tagRank=shadow 并发召回后报表指标是否稳定；
 *  - client.js：设置页 ShadowP0Card 在 /shadow-report 返回错误/空对象/畸形数据时的代码路径。
 *
 * 本轮（R4）只打这些边界：
 *  1) usage 里 tagRankApplied.queryTags 为空数组 / null / 非数组（字符串、对象）：计入样本但不计可用，不抛错；
 *  2) 坏行 tagRankApplied=null：应跳过该行，不能让整张报表抛 TypeError（当前失败 → 缺陷 D1）；
 *  3) overlapAt5 全为 0：samples/中位数/比例/命中率都必须是 0，不能退化成 null；
 *  4) usage 只有 .1 轮转文件（没有 usage.jsonl）：仍能统计，且报表不新建 usage.jsonl；
 *  5) 坏 usage 行（非法 JSON / 空白 / JSON 原始值 / shadow 类型错 / overlapAt5 是字符串）：跳过坏行，好行照常统计；
 *  6) 空库：报表全零、coverage.ratio=null、无 storeError，且报表全程只读；
 *  7) 坏库：manifest 坏 / 旧单文件 exp-lib.json 坏 → storeError 明说读不出来，usage 样本不丢、覆盖率不伪造；
 *  8) 空 dataDir（''/空白/null/undefined）：noDataDir 报表；并核对字段口径是否与正常报表一致（当前缺两个键 → 缺陷 D2）；
 *  9) 同一 dataDir 并发 20 次 shadow 召回：overlap 指标不变、tagRankSamples +20、usage 行完整、无锁残留；
 * 10) client.js 的 ShadowP0Card：静态抽取真实函数源码，用假 h/useLoad 跑错误、空对象、畸形数据等代码路径，不崩；
 * 11) 数据纪律：所有临时库都在 os.tmpdir() 下，绝不落在真实经验库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * 所有写入只落在 os.tmpdir()；不碰真实经验库。
 * Run: node --test kernel/tests/iter-0250-r4-robustness.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after } from 'node:test'

import { createTools } from '../engine.js'
import { ensureDefaultTypes, readUsage, USAGE_FILE_NAME } from '../store.js'
import { shadowReport } from '../tag-rank.js'
import { resetTagOverridesForTests } from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与工具 */

const REAL_EXP_DIR = String.raw`C:\Users\yh\WorkDeepSeek\.exp`
const TMP_ROOT = path.resolve(os.tmpdir()).toLowerCase()
const REAL_EXP_ROOT = `${path.resolve(REAL_EXP_DIR).toLowerCase()}${path.sep}`
const EXEC = { agent: { id: 's1' } }
const createdDirs = []
const TAGS_WITH_BOTH_FACETS = ['DSH插件', '提交']
const CLIENT_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'client.js')

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function cleanup() {
  for (const dir of createdDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言。
    }
  }
}

function makeTools(dataDir, extra = {}) {
  return createTools(
    { dataDir, sessionsRoot: path.join(dataDir, 'sessions'), ...extra },
    (definition) => definition,
  )
}

function toolNamed(tools, name) {
  const tool = tools.find((item) => item.name === name)
  assert.ok(tool, `${name} 未注册`)
  return tool
}

/** 初始化一个带默认类型的空库（写入只落在临时目录）。 */
function initLibrary(prefix = 'engram-0250-r4-lib-') {
  const dataDir = tempDir(prefix)
  ensureDefaultTypes(dataDir)
  return dataDir
}

function seedRecord(dataDir, { intent, action, context, typeName = '开发', outcome = 'success' } = {}) {
  const record = toolNamed(makeTools(dataDir), 'engram_record')
  return record.execute({ intent, action, context, typeName, outcome }, EXEC)
}

function usageFile(dataDir) {
  return path.join(dataDir, USAGE_FILE_NAME)
}

/** rows 里的对象序列化成 JSON 行，字符串按原文写（用来造坏行）。 */
function writeUsage(dataDir, rows, file = usageFile(dataDir)) {
  const text = rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n') + '\n'
  fs.writeFileSync(file, text, 'utf8')
}

function lineCount(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
}

function round4(value) {
  return Math.round(Number(value) * 1e4) / 1e4
}

function capture(run) {
  try {
    return { value: run(), error: null }
  } catch (error) {
    return { value: null, error }
  }
}

function describeError(error) {
  if (!error) return ''
  return `${(error.constructor && error.constructor.name) || 'Error'}: ${error.message}`
}

/** 取错误栈里第一个落在 kernel/（且不在 kernel/tests/）的帧，失败日志要能直接定位源码行。 */
function errorFrame(error) {
  const frames = String((error && error.stack) || '').split('\n').filter((line) => line.trim().startsWith('at '))
  return frames.find((line) => line.includes('/kernel/') && !line.includes('/kernel/tests/')) || frames[0] || ''
}

/** 目录快照：相对路径 + 大小 + sha256；用来证明报表全程只读。 */
function snapshotTree(root) {
  const out = []
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name))) {
      const full = path.join(dir, entry.name)
      const relative = `${prefix}${entry.name}`
      if (entry.isDirectory()) {
        out.push(`dir:${relative}`)
        walk(full, `${relative}/`)
      } else if (entry.isFile()) {
        const body = fs.readFileSync(full)
        out.push(`file:${relative}:${body.length}:${createHash('sha256').update(body).digest('hex')}`)
      }
    }
  }
  walk(root, '')
  return out
}

function assertThresholds(report) {
  assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 }, 'thresholds 口径不对')
}

/**
 * shadowReport 结构完整性（空库/坏库/空 dataDir/有数据都适用）。
 * rates=false 供「空 dataDir」使用：当前实现早退分支缺 tagHitRate/tagReadyRate（缺陷 D2，单独用例钉住）。
 */
function assertReportShape(report, { rates = true, noDataDir = false } = {}) {
  assert.ok(report && typeof report === 'object' && !Array.isArray(report), 'shadowReport 没有返回对象')
  assert.ok(Number.isInteger(report.samples) && report.samples >= 0, `samples 不是非负整数：${report.samples}`)
  assert.ok(
    report.overlapMedian === null || (typeof report.overlapMedian === 'number' && report.overlapMedian >= 0 && report.overlapMedian <= 5),
    `overlapMedian 应是 null 或 0–5：${report.overlapMedian}`,
  )
  assert.ok(
    report.overlapRatio === null || (typeof report.overlapRatio === 'number' && report.overlapRatio >= 0 && report.overlapRatio <= 1),
    `overlapRatio 应是 null 或 0–1：${report.overlapRatio}`,
  )
  // overlapRatio 必须严格等于 overlapMedian / 5（中位数是 0–5 的条数，不是比例）。
  const expectedRatio = report.overlapMedian === null ? null : round4(report.overlapMedian / 5)
  assert.equal(report.overlapRatio, expectedRatio, `overlapRatio 不是 overlapMedian/5：${report.overlapRatio} != ${expectedRatio}`)
  assert.ok(Number.isInteger(report.tagRankSamples) && report.tagRankSamples >= 0, `tagRankSamples 不是非负整数：${report.tagRankSamples}`)
  if (rates) {
    assert.ok('tagHitRate' in report, '正常报表缺 tagHitRate')
    assert.ok('tagReadyRate' in report, '正常报表缺 tagReadyRate')
    assert.ok(report.tagHitRate === null || (typeof report.tagHitRate === 'number' && report.tagHitRate >= 0 && report.tagHitRate <= 1), `tagHitRate 越界：${report.tagHitRate}`)
    assert.ok(report.tagReadyRate === null || (typeof report.tagReadyRate === 'number' && report.tagReadyRate >= 0 && report.tagReadyRate <= 1), `tagReadyRate 越界：${report.tagReadyRate}`)
    assert.equal(report.tagHitRate === null, report.samples === 0, `tagHitRate 的空值口径不对（samples=${report.samples}）：${report.tagHitRate}`)
    assert.equal(report.tagReadyRate === null, report.tagRankSamples === 0, `tagReadyRate 的空值口径不对（tagRankSamples=${report.tagRankSamples}）：${report.tagReadyRate}`)
  }
  assert.ok(report.coverage && typeof report.coverage === 'object', 'coverage 缺失')
  assert.ok(Number.isInteger(report.coverage.visible) && report.coverage.visible >= 0, 'coverage.visible 不是非负整数')
  assert.ok(Number.isInteger(report.coverage.objectAction) && report.coverage.objectAction >= 0, 'coverage.objectAction 不是非负整数')
  assert.ok(Number.isInteger(report.coverage.noTags) && report.coverage.noTags >= 0, 'coverage.noTags 不是非负整数')
  assert.ok(report.coverage.noTags <= report.coverage.visible, 'noTags 大于 visible')
  assert.ok(report.coverage.objectAction <= report.coverage.visible, 'objectAction 大于 visible')
  assert.ok(
    report.coverage.ratio === null || (typeof report.coverage.ratio === 'number' && report.coverage.ratio >= 0 && report.coverage.ratio <= 1),
    `coverage.ratio 应是 null 或 0–1：${report.coverage.ratio}`,
  )
  assert.equal(
    report.coverage.ratio === null,
    report.coverage.visible === 0,
    `coverage.ratio 的空值口径不对（visible=${report.coverage.visible}）：${report.coverage.ratio}`,
  )
  assertThresholds(report)
  if (noDataDir) assert.equal(report.noDataDir, true, '空 dataDir 必须带 noDataDir=true')
  else assert.equal(report.noDataDir, undefined, '有 dataDir 时不该带 noDataDir')
  if (report.storeError !== undefined) {
    assert.equal(typeof report.storeError, 'string', 'storeError 不是字符串')
    assert.ok(report.storeError !== '', 'storeError 是空串（应省略或给原因）')
  }
  assert.doesNotThrow(() => JSON.stringify(report), 'shadowReport 返回值不可 JSON 序列化')
}

after(() => {
  resetTagOverridesForTests()
  cleanup()
})

/* ───────────────────── 1) tagRankApplied.queryTags 的空数组/null/非数组 ───────────────────── */

test('1) tagRankApplied.queryTags 为空数组/null/非数组：计入样本但不计可用，报表不抛错', () => {
  const dataDir = tempDir('engram-0250-r4-querytags-')
  writeUsage(dataDir, [
    { tool: 'engram_recall', shadow: { tagRankApplied: { queryTags: [] } } },
    { tool: 'engram_recall', shadow: { tagRankApplied: { queryTags: null } } },
    { tool: 'engram_recall', shadow: { tagRankApplied: { queryTags: '提交' } } },
    { tool: 'engram_recall', shadow: { tagRankApplied: { queryTags: { 0: '提交' } } } },
    { tool: 'engram_recall', shadow: { tagRankApplied: { queryTags: ['提交'] } } },
    { tool: 'engram_recall', shadow: { tagRankApplied: {} } },
    { tool: 'engram_recall', shadow: {} },
  ])
  const outcome = capture(() => shadowReport(dataDir))
  console.log('R4_QUERYTAGS_SHAPES ' + JSON.stringify({ error: describeError(outcome.error), report: outcome.value }))
  assert.equal(outcome.error, null, `坏 queryTags 让 shadowReport 抛错：${describeError(outcome.error)} @ ${errorFrame(outcome.error).trim()}`)

  const report = outcome.value
  assertReportShape(report)
  assert.equal(report.samples, 0, `没有 overlapAt5 时 samples 应为 0：${report.samples}`)
  assert.equal(report.overlapMedian, null)
  assert.equal(report.overlapRatio, null)
  assert.equal(report.tagHitRate, null)
  // 6 条带 tagRankApplied（含 {}）计入分母；只有 1 条 queryTags 是非空数组，算可用。
  assert.equal(report.tagRankSamples, 6, `tagRankSamples 口径不对：${report.tagRankSamples}`)
  assert.equal(report.tagReadyRate, 0.1667, `tagReadyRate 应只认非空数组：${report.tagReadyRate}`)
  assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })

  // 连读两次必须一致（报表无随机/无跨调用状态漂移）。
  assert.deepEqual(shadowReport(dataDir), report, '同一份 usage 连续两次报表不一致')
})

/* ───────────────────── 2) 坏行 tagRankApplied=null（缺陷 D1） ───────────────────── */

test('2) 坏行 tagRankApplied=null：应跳过该行、不让整张报表抛 TypeError', () => {
  const dataDir = tempDir('engram-0250-r4-tagrank-null-')
  writeUsage(dataDir, [
    { tool: 'engram_recall', shadow: { overlapAt5: 2, tagRankApplied: null } },
    { tool: 'engram_recall', shadow: { overlapAt5: 4, tagRankApplied: { queryTags: ['提交'] } } },
    { tool: 'engram_recall', shadow: { tagRankApplied: { queryTags: ['校验'] } } },
  ])
  const outcome = capture(() => shadowReport(dataDir))
  console.log('R4_TAGRANK_NULL ' + JSON.stringify({
    error: describeError(outcome.error),
    frame: errorFrame(outcome.error).trim(),
    report: outcome.value,
  }))
  assert.equal(
    outcome.error,
    null,
    `一条 tagRankApplied=null 的坏 usage 行让整张报表 500（route 会 catch 成 500，卡片静默消失）：${describeError(outcome.error)} @ ${errorFrame(outcome.error).trim()}`,
  )

  // 修好后应满足：null 行整个跳过，合法行照常统计。
  const report = outcome.value
  assertReportShape(report)
  assert.equal(report.samples, 2, `合法 overlap 样本不该被坏行影响：${report.samples}`)
  assert.equal(report.overlapMedian, 3, `中位数不对：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, 0.6)
  assert.equal(report.tagRankSamples, 2, `tagRankApplied=null 不该计入可用率分母：${report.tagRankSamples}`)
  assert.equal(report.tagReadyRate, 1, `两条合法 tagRankApplied 都应算可用：${report.tagReadyRate}`)
})

/* ───────────────────── 3) overlapAt5 全为 0 ───────────────────── */

test('3) overlapAt5 全为 0：样本/中位数/比例/命中率都是 0，不能退化成 null', () => {
  const dataDir = tempDir('engram-0250-r4-overlap-zero-')
  writeUsage(dataDir, [0, 0, 0, 0, 0].map((value) => ({ tool: 'engram_recall', shadow: { overlapAt5: value } })))
  const report = shadowReport(dataDir)
  assertReportShape(report)
  assert.equal(report.samples, 5, `全 0 样本数不对：${report.samples}`)
  assert.equal(report.overlapMedian, 0, `全 0 的中位数应是 0（不是 null）：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, 0, `全 0 的比例应是 0（不是 null）：${report.overlapRatio}`)
  assert.equal(report.tagHitRate, 0, `全 0 的命中率应是 0（不是 null）：${report.tagHitRate}`)
  assert.equal(report.tagRankSamples, 0)
  assert.equal(report.tagReadyRate, null)
  // 0 是合法数字：既不能当假值丢掉，也不能把「不达标」显示成「没数据」。
  assert.equal(report.overlapRatio < report.thresholds.overlap, true, '全 0 应判为未达阈值')
  console.log('R4_OVERLAP_ZERO ' + JSON.stringify({ samples: report.samples, median: report.overlapMedian, ratio: report.overlapRatio, hit: report.tagHitRate }))
})

/* ───────────────────── 4) usage 只有 .1 轮转文件 ───────────────────── */

test('4) usage 只有 .1 轮转文件：仍能统计，且报表不新建 usage.jsonl、不改 .1', () => {
  const dataDir = tempDir('engram-0250-r4-rotation-')
  const rotated = `${usageFile(dataDir)}.1`
  const rows = [
    { tool: 'engram_recall', shadow: { overlapAt5: 0 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 2, tagRankApplied: { queryTags: ['提交'] } } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
    '{"broken":',
  ]
  writeUsage(dataDir, rows, rotated)
  const before = fs.readFileSync(rotated, 'utf8')

  const report = shadowReport(dataDir)
  assertReportShape(report)
  assert.equal(report.samples, 3, `只读 .1 时样本数不对（坏行应跳过）：${report.samples}`)
  assert.equal(report.overlapMedian, 2, `只读 .1 时中位数不对：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, 0.4, `只读 .1 时比例不对：${report.overlapRatio}`)
  assert.equal(report.tagHitRate, round4(2 / 3), `只读 .1 时命中率不对：${report.tagHitRate}`)
  assert.equal(report.tagRankSamples, 1, '只读 .1 时 tagRankSamples 不对')
  assert.equal(report.tagReadyRate, 1, '只读 .1 时 tagReadyRate 不对')
  assert.equal(fs.existsSync(usageFile(dataDir)), false, '报表在主 usage.jsonl 不存在时新建了它（应只读）')
  assert.equal(fs.readFileSync(rotated, 'utf8'), before, '报表改写了 .1 轮转文件')
  assert.deepEqual(fs.readdirSync(dataDir).sort(), [`${USAGE_FILE_NAME}.1`], '报表往目录写了额外文件')
  assert.equal(readUsage(dataDir, 5000).length, 3, 'readUsage 读 .1 的行数不对')
  console.log('R4_ROTATION ' + JSON.stringify({ samples: report.samples, median: report.overlapMedian, ratio: report.overlapRatio, files: fs.readdirSync(dataDir) }))
})

/* ───────────────────── 5) 坏 usage 行 / usage 是目录 ───────────────────── */

test('5) 坏 usage 行：非法 JSON/空白/JSON 原始值/坏 shadow 全跳过，好行照常统计', () => {
  const dataDir = tempDir('engram-0250-r4-badlines-')
  writeUsage(dataDir, [
    '{bad',
    '',
    'null',
    '5',
    '"str"',
    '[]',
    { tool: 'engram_recall', shadow: 'not-object' },
    { tool: 'engram_recall', shadow: null },
    { tool: 'engram_recall', shadow: [1, 2] },
    { tool: 'engram_recall', shadow: { overlapAt5: '3' } },
    { tool: 'engram_recall', shadow: { overlapAt5: 3 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5, tagRankApplied: { queryTags: ['提交', '校验'] } } },
    { tool: 'engram_recall', shadow: { overlapAt5: 4, tagRankApplied: { queryTags: [] } } },
  ])
  const outcome = capture(() => shadowReport(dataDir))
  assert.equal(outcome.error, null, `坏 usage 行让 shadowReport 抛错：${describeError(outcome.error)} @ ${errorFrame(outcome.error).trim()}`)
  const report = outcome.value
  assertReportShape(report)
  assert.equal(report.samples, 3, `坏行影响了合法样本数（应只收 3/5/4）：${report.samples}`)
  assert.equal(report.overlapMedian, 4, `坏行影响了中位数：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, 0.8)
  assert.equal(report.tagHitRate, 1, '三条合法 overlap 都 >0，命中率应为 1')
  assert.equal(report.tagRankSamples, 2, `坏 tagRankApplied 干扰了样本数：${report.tagRankSamples}`)
  assert.equal(report.tagReadyRate, 0.5, `空 queryTags 不该算可用：${report.tagReadyRate}`)

  // usage.jsonl 被误建成目录：readUsage 读失败应被吞掉，报表仍返回结构。
  const dirAsUsage = tempDir('engram-0250-r4-usage-dir-')
  fs.mkdirSync(usageFile(dirAsUsage))
  const dirOutcome = capture(() => shadowReport(dirAsUsage))
  assert.equal(dirOutcome.error, null, `usage.jsonl 是目录时报表抛错：${describeError(dirOutcome.error)}`)
  assertReportShape(dirOutcome.value)
  assert.equal(dirOutcome.value.samples, 0)
  assert.equal(dirOutcome.value.tagRankSamples, 0)
  assert.ok(fs.statSync(usageFile(dirAsUsage)).isDirectory(), '报表把 usage.jsonl 目录删了/改了')
  console.log('R4_BAD_LINES ' + JSON.stringify({
    report: { samples: report.samples, median: report.overlapMedian, ready: report.tagReadyRate },
    usageDir: { samples: dirOutcome.value.samples, isDir: fs.statSync(usageFile(dirAsUsage)).isDirectory() },
  }))
})

/* ───────────────────── 6) 空库 ───────────────────── */

test('6) 空库：报表全零、coverage.ratio=null、无 storeError，且全程只读', () => {
  const dataDir = initLibrary('engram-0250-r4-empty-')
  const before = snapshotTree(dataDir)
  const report = shadowReport(dataDir)
  assertReportShape(report)
  assert.equal(report.samples, 0)
  assert.equal(report.overlapMedian, null)
  assert.equal(report.overlapRatio, null)
  assert.equal(report.tagHitRate, null)
  assert.equal(report.tagRankSamples, 0)
  assert.equal(report.tagReadyRate, null)
  assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
  assert.equal(report.storeError, undefined, '空库不是坏库，不该带 storeError')
  assert.equal(report.noDataDir, undefined)
  assert.deepEqual(snapshotTree(dataDir), before, 'shadowReport 改写了空库（读路径不该写盘）')
  console.log('R4_EMPTY_LIB ' + JSON.stringify({ report, files: before.filter((item) => item.startsWith('file:')).length }))
})

/* ───────────────────── 7) 坏库 ───────────────────── */

test('7) 坏库：manifest 坏 / 旧单文件坏 → storeError 明说读不出来，usage 样本不丢、覆盖率不伪造', () => {
  // 7A manifest 是坏 JSON，且没有分片/旧库可回退：readManifest 直接报不可读。
  const badManifest = tempDir('engram-0250-r4-badmanifest-')
  const manifestFile = path.join(badManifest, 'manifest.json')
  fs.writeFileSync(manifestFile, '{not json', 'utf8')
  writeUsage(badManifest, [4, 5].map((value) => ({ tool: 'engram_recall', shadow: { overlapAt5: value } })))
  const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
  const manifestReport = shadowReport(badManifest)
  assertReportShape(manifestReport)
  assert.equal(manifestReport.samples, 2, `坏库的 usage 样本不该丢：${manifestReport.samples}`)
  assert.equal(manifestReport.overlapMedian, 4.5)
  assert.equal(manifestReport.overlapRatio, 0.9)
  assert.deepEqual(manifestReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null }, '坏库覆盖率应全零，不能伪造')
  assert.equal(typeof manifestReport.storeError, 'string', 'manifest 坏必须带 storeError，不能显示成「没有数据」')
  assert.ok(manifestReport.storeError.includes('manifest'), `storeError 没点名 manifest：${manifestReport.storeError}`)
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, '报表改写了坏的 manifest')
  assert.deepEqual(fs.readdirSync(badManifest).sort(), ['manifest.json', USAGE_FILE_NAME], '报表往坏库写了新文件')

  // 7B 旧单文件 exp-lib.json 是坏 JSON：readJsonFile 重试后抛错，报表用 storeError 兜住。
  const badLegacy = tempDir('engram-0250-r4-badlegacy-')
  const legacyFile = path.join(badLegacy, 'exp-lib.json')
  fs.writeFileSync(legacyFile, '{broken', 'utf8')
  writeUsage(badLegacy, [{ tool: 'engram_recall', shadow: { overlapAt5: 3 } }])
  const legacyBefore = fs.readFileSync(legacyFile, 'utf8')
  const started = Date.now()
  const legacyReport = shadowReport(badLegacy)
  const elapsed = Date.now() - started
  assertReportShape(legacyReport)
  assert.equal(legacyReport.samples, 1, `坏旧库的 usage 样本不该丢：${legacyReport.samples}`)
  assert.equal(legacyReport.overlapMedian, 3)
  assert.equal(legacyReport.overlapRatio, 0.6)
  assert.deepEqual(legacyReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
  assert.equal(typeof legacyReport.storeError, 'string', '旧单文件坏必须带 storeError')
  assert.ok(legacyReport.storeError.includes('经验库'), `storeError 没点名经验库：${legacyReport.storeError}`)
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), legacyBefore, '报表改写了坏的 exp-lib.json')
  assert.deepEqual(fs.readdirSync(badLegacy).sort(), ['exp-lib.json', USAGE_FILE_NAME], '报表往坏旧库写了新文件')
  console.log('R4_BAD_LIB ' + JSON.stringify({
    manifest: { samples: manifestReport.samples, storeError: manifestReport.storeError },
    legacy: { samples: legacyReport.samples, storeError: legacyReport.storeError, elapsedMs: elapsed },
  }))
})

/* ───────────────────── 8) 空 dataDir ───────────────────── */

test('8a) 空 dataDir（空串/空白/null/undefined）：noDataDir 报表，结构完整、不抛错', () => {
  for (const value of ['', '   ', '\t\n', null, undefined]) {
    const outcome = capture(() => shadowReport(value))
    assert.equal(outcome.error, null, `dataDir=${JSON.stringify(value)} 时报表抛错：${describeError(outcome.error)}`)
    const report = outcome.value
    assertReportShape(report, { rates: false, noDataDir: true })
    assert.equal(report.samples, 0)
    assert.equal(report.overlapMedian, null)
    assert.equal(report.overlapRatio, null)
    assert.equal(report.tagRankSamples, 0)
    assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
    assert.equal(report.storeError, undefined)
    assertThresholds(report)
    assert.doesNotThrow(() => JSON.stringify(report))
  }
  console.log('R4_NO_DATADIR_BASIC ' + JSON.stringify(shadowReport('')))
})

test('8b) 空 dataDir 的报表字段口径应与正常报表一致：tagHitRate/tagReadyRate 必须存在且为 null（缺陷 D2）', () => {
  const report = shadowReport('')
  const keys = Object.keys(report)
  const missing = ['tagHitRate', 'tagReadyRate'].filter((key) => !Object.hasOwn(report, key))
  console.log('R4_NO_DATADIR_KEYS ' + JSON.stringify({ keys, missing }))
  assert.deepEqual(
    missing,
    [],
    `空 dataDir 早退分支漏了 0.25.0 新增的两个比率字段（正常报表有、这里没有，调用方按统一形状读会拿到 undefined）：keys=${keys.join(',')}`,
  )
  assert.equal(report.tagHitRate, null, `空 dataDir 的 tagHitRate 应为 null：${report.tagHitRate}`)
  assert.equal(report.tagReadyRate, null, `空 dataDir 的 tagReadyRate 应为 null：${report.tagReadyRate}`)
})

/* ───────────────────── 9) 并发 20 次 shadow 召回 ───────────────────── */

test('9) 同一 dataDir 并发 20 次 shadow 召回：overlap 指标不变、tagRankSamples+20、usage 完整、无锁残留', async () => {
  const dataDir = initLibrary('engram-0250-r4-concurrent-')
  seedRecord(dataDir, {
    intent: '给 DSH 插件补一版标签排序',
    action: '改 kernel/tools.js 提交',
    context: TAGS_WITH_BOTH_FACETS,
  })
  seedRecord(dataDir, {
    intent: '把研学课课件补一页',
    action: '改 a.pptx 编写',
    context: ['课件', '编写'],
    typeName: '办公',
  })
  // 预置 2 条 overlap 样本：并发召回只写 tagRankApplied，不该改动这些指标。
  fs.appendFileSync(usageFile(dataDir), [1, 4].map((value) => JSON.stringify({ tool: 'engram_recall', shadow: { overlapAt5: value } })).join('\n') + '\n', 'utf8')
  const before = shadowReport(dataDir)
  const beforeRows = readUsage(dataDir, 5000)
  const beforeLines = lineCount(usageFile(dataDir))

  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  const started = Date.now()
  const outputs = await Promise.all(Array.from({ length: 20 }, (_, index) => Promise.resolve().then(() =>
    recall.execute({ intent: `并发召回 ${index} 给 DSH 插件 提交 校验`, limit: 3 }, EXEC),
  )))
  const elapsed = Date.now() - started
  assert.equal(outputs.length, 20, '并发召回没有全部返回')
  for (const [index, output] of outputs.entries()) {
    assert.ok(output && Array.isArray(output.candidates), `第 ${index + 1} 次并发召回返回结构损坏`)
  }
  const candidateTotal = outputs.reduce((sum, output) => sum + output.candidates.length, 0)
  assert.ok(candidateTotal > 0, '20 次并发召回一条候选都没有，测试前提不成立')
  assert.ok(elapsed < 5000, `20 次 shadow 召回耗时 ${elapsed}ms，疑似卡死`)

  const after = shadowReport(dataDir)
  const again = shadowReport(dataDir)
  assertReportShape(after)
  assert.deepEqual(again, after, '并发写 usage 后报表不稳定（连续两次不一致）')
  assert.equal(after.samples, before.samples, `shadow 召回不该改变 overlap 样本数：${before.samples} -> ${after.samples}`)
  assert.equal(after.overlapMedian, before.overlapMedian, 'shadow 召回不该改变中位数')
  assert.equal(after.overlapRatio, before.overlapRatio, 'shadow 召回不该改变重合比例')
  assert.equal(after.tagHitRate, before.tagHitRate, 'shadow 召回不该改变标签命中率')
  assert.deepEqual(after.coverage, before.coverage, 'shadow 召回不该改变库覆盖率')
  assert.deepEqual(after.thresholds, before.thresholds)
  assert.equal(after.tagRankSamples, before.tagRankSamples + 20, `tagRankSamples 应 +20：${before.tagRankSamples} -> ${after.tagRankSamples}`)
  assert.equal(after.tagReadyRate, 1, `20 次 shadow 都抽到了标签，可用率应为 1：${after.tagReadyRate}`)

  const rows = readUsage(dataDir, 5000)
  assert.equal(rows.length, beforeRows.length + 20, `usage 行数不自洽：${rows.length} != ${beforeRows.length + 20}`)
  assert.equal(lineCount(usageFile(dataDir)), beforeLines + 20, '物理 usage 行数与读取行数不一致')
  const added = rows.slice(beforeRows.length)
  assert.equal(added.length, 20)
  for (const row of added) {
    assert.equal(row.tool, 'engram_recall', `并发写入了非召回行：${JSON.stringify(row)}`)
    assert.ok(row.shadow && typeof row.shadow === 'object', 'shadow 档没有落 shadow 字段')
    assert.equal(row.shadow.tagRankApplied.mode, 'shadow', `mode 不对：${JSON.stringify(row.shadow)}`)
    assert.ok(Array.isArray(row.shadow.tagRankApplied.queryTags) && row.shadow.tagRankApplied.queryTags.length > 0, `queryTags 为空：${JSON.stringify(row.shadow.tagRankApplied)}`)
    assert.equal(row.shadow.tagRankApplied.explicit, 0, '没给显式 context，explicit 应为 0')
    // 没给显式 context 时 merged = 自动抽出的标签；shadow 档只记录，不改召回。
    assert.equal(row.shadow.tagRankApplied.merged, row.shadow.tagRankApplied.queryTags.length, 'merged 应等于自动 queryTags 数')
    assert.ok(typeof row.at === 'string' && row.at !== '', 'usage 行缺时间戳')
    assert.doesNotThrow(() => JSON.stringify(row), '并发 usage 行不可序列化')
  }
  const leftovers = fs.readdirSync(dataDir).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [], `并发后残留锁/临时文件：${leftovers.join(',')}`)
  console.log('R4_CONCURRENT ' + JSON.stringify({
    elapsedMs: elapsed,
    before: { samples: before.samples, median: before.overlapMedian, tagRankSamples: before.tagRankSamples },
    after: { samples: after.samples, median: after.overlapMedian, tagRankSamples: after.tagRankSamples, tagReadyRate: after.tagReadyRate },
    usageRows: rows.length,
    candidateTotal,
    leftovers,
  }))
})

/* ───────────────────── 10) client.js 的 ShadowP0Card ───────────────────── */

test('10) client.js 的 ShadowP0Card：/shadow-report 返回错误/空对象/畸形数据时不崩（静态抽取真实源码执行）', () => {
  assert.ok(fs.existsSync(CLIENT_FILE), `找不到 client.js：${CLIENT_FILE}`)
  const source = fs.readFileSync(CLIENT_FILE, 'utf8')
  // 先确认整个文件能被 V8 解析（静态语法检查，不执行宿主代码）。
  assert.doesNotThrow(() => new Function(source), 'client.js 无法通过语法解析')

  // 静态检查代码路径上的关键护栏。
  for (const marker of [
    'function ShadowP0Card()',
    "request('/shadow-report')",
    'if (report.error) return null',
    'const d = report.data || {}',
    'const coverage = d.coverage && typeof d.coverage === \'object\' ? d.coverage : {}',
    'h(ShadowP0Card)',
  ]) {
    assert.ok(source.includes(marker), `ShadowP0Card 缺少护栏/注册：${marker}`)
  }
  assert.equal(/h\(ShadowP0Card\(\)\)/.test(source), false, 'ShadowP0Card 被当成函数调用渲染（会丢 hooks / 每次渲染新组件）')

  // 从真实源码里抽出 ShadowP0Card 函数体，用假 h/useLoad 跑它的代码路径。
  const start = source.indexOf('function ShadowP0Card()')
  assert.ok(start > 0, '抽不到 ShadowP0Card 源码')
  const braceStart = source.indexOf('{', start)
  let depth = 0
  let end = -1
  for (let index = braceStart; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1
    else if (source[index] === '}') {
      depth -= 1
      if (depth === 0) {
        end = index + 1
        break
      }
    }
  }
  assert.ok(end > start, 'ShadowP0Card 源码括号不配对，无法静态抽取')
  const componentSource = source.slice(start, end)
  assert.ok(componentSource.includes('标签进查询'), '抽出的源码不是影子判据卡片')

  let report = null
  let requestCalls = 0
  const h = (tag, props, ...children) => ({ tag, props, children: children.flat(Infinity) })
  const useLoad = () => report
  const useCallback = (fn) => fn
  const request = () => {
    requestCalls += 1
    throw new Error('静态测试不应真的发请求')
  }
  const Card = new Function('h', 'useLoad', 'useCallback', 'request', `return (${componentSource})`)(h, useLoad, useCallback, request)
  const textOf = (node) => {
    if (node === null || node === undefined) return ''
    if (typeof node !== 'object') return String(node)
    return (node.children || []).map(textOf).join('|')
  }

  const cases = [
    ['请求失败（HTTP 500）', { error: '请求失败（HTTP 500）' }, null],
    ['成功但 data=null', { data: null }, 'tree'],
    ['空对象', { data: {} }, 'tree'],
    ['coverage=null', { data: { coverage: null } }, 'tree'],
    ['畸形字段', {
      data: {
        samples: null,
        overlapMedian: null,
        overlapRatio: 'x',
        tagHitRate: 'x',
        tagReadyRate: 4,
        coverage: { ratio: 'x', objectAction: 1, visible: 2 },
        storeError: '库读取失败：manifest 坏',
      },
    }, 'tree'],
    ['data 是数组', { data: [] }, 'tree'],
    ['data 是字符串', { data: 'html' }, 'tree'],
    ['data 是 0', { data: 0 }, 'tree'],
  ]
  const results = []
  for (const [label, payload, expected] of cases) {
    report = payload
    const outcome = capture(() => Card())
    results.push({ label, error: describeError(outcome.error) })
    assert.equal(outcome.error, null, `${label}：ShadowP0Card 崩了：${describeError(outcome.error)} @ ${errorFrame(outcome.error).trim()}`)
    if (expected === null) {
      assert.equal(outcome.value, null, `${label}：错误时应返回 null（卡片不显示）`)
    } else {
      assert.ok(outcome.value && typeof outcome.value === 'object', `${label}：应渲染出卡片树`)
      assert.ok(textOf(outcome.value).includes('标签进查询'), `${label}：渲染树里没有卡片标题`)
    }
  }
  // 空对象/空数据只显示占位符，不出现 undefined/NaN 文本。
  report = { data: {} }
  const emptyText = textOf(Card())
  assert.ok(emptyText.includes('样本|0'), `空对象时样本应显示 0：${emptyText}`)
  assert.ok(emptyText.includes('—'), `空对象时缺失指标应显示 —：${emptyText}`)
  assert.equal(/undefined|NaN/.test(emptyText), false, `空对象时渲染出了 undefined/NaN：${emptyText}`)
  // 畸形数据里的 storeError 要可见，且不崩。
  report = cases[4][1]
  const errorText = textOf(Card())
  assert.ok(errorText.includes('库读取失败'), `storeError 没显示：${errorText}`)
  assert.equal(requestCalls, 0, '假 useLoad 下仍调用了 request')
  console.log('R4_CLIENT_CARD ' + JSON.stringify({ cases: results, emptyText: emptyText.slice(0, 120) }))
})

/* ───────────────────── 11) 数据纪律 ───────────────────── */

test('11) 数据纪律：所有临时库都在 os.tmpdir() 下，绝不落在真实经验库', () => {
  assert.ok(createdDirs.length > 0, '没有创建任何临时库，测试前提不成立')
  for (const dir of createdDirs) {
    const resolved = path.resolve(dir)
    const lower = `${resolved.toLowerCase()}${path.sep}`
    assert.ok(lower.startsWith(`${TMP_ROOT}${path.sep}`), `临时库不在 os.tmpdir() 下：${resolved}`)
    assert.equal(lower.startsWith(REAL_EXP_ROOT), false, `临时库落在真实经验库下：${resolved}`)
    assert.notEqual(resolved.toLowerCase(), path.resolve(REAL_EXP_DIR).toLowerCase(), '把真实经验库当成了临时库')
  }
  assert.equal(path.resolve(REAL_EXP_DIR).toLowerCase().startsWith(`${TMP_ROOT}${path.sep}`), false, '真实经验库路径与 os.tmpdir() 重叠，测试前提异常')
  console.log('R4_TEMP_DISCIPLINE ' + JSON.stringify({ tempDirs: createdDirs.length, tmpRoot: os.tmpdir(), realExpDir: REAL_EXP_DIR }))
})
