/**
 * 0.25.0 · 第 1 轮 · 模拟真实使用：真实经验库只读复本上的 tagRank 三档与影子报表
 *
 * 与 tag-rank-0250.test.mjs（功能单测，合成 2 条经验）互补：这里不造经验，全部用
 * C:/Users/yh/WorkDeepSeek/.exp 的真实库（manifest + buckets + tag-registry + usage）与
 * 真实经验 intent，按真实宿主会话调用 engram_recall。
 *
 * 覆盖本角度要看的四件事：
 *   ① 10 条真实意图：tagRank=shadow 与 off 的候选 id 序列逐条完全一致（shadow 不改召回）；
 *      显式 context 场景再补一对，防止「有 context 时才漂移」；
 *   ② shadow 落盘 usage.shadow.tagRankApplied：queryTags 能回到真实意图/词表找到依据，explicit/merged 自洽；
 *   ③ shadowReport 直接读真实 usage（当前无 shadow 样本 → samples=0/中位数 null 不抛错），
 *      并在 10 条真实意图产生影子上报后，用独立解析的样本/中位数/覆盖率对账；
 *   ④ tagRank=on 不崩、10 条真实意图候选数量与 off 一致，耗时只报数。
 *
 * 纪律：
 *   - 真实库只读：每个用例从真实库复制到 os.tmpdir() 再跑，真实库前后 sha256 必须一致；
 *   - 复本包含 manifest + buckets + tag-registry + usage；技能只复制「SKILL.md/skill.json 等顶层文件」，
 *     跳过 templates/scripts 等大目录，保证技能命中路径可走通且迭代够快（不改变技能匹配逻辑）；
 *   - 每次召回用全新复本，避免上一次召回的 pending 写回影响下一次的候选池；
 *   - 不 commit、不改版本号、不 import 被测实现里的私有函数来替代真实调用。
 *
 * Run: node --test kernel/tests/iter-0250-r1-realuse.test.mjs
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
import { ensureTagOverrides, facetOf, registrySnapshot } from '../tag-registry.js'
import { readStore, readUsage, visibleExperiences } from '../store.js'

const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const LIMIT = 3
const SESSION_ID = 'sess-0250-realuse'
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']

const tmpDirs = new Set()
const results = {
  intents: [],
  off: [],
  shadow: [],
  on: [],
  explicitOff: null,
  explicitShadow: null,
  timing: {},
  realStats: null,
  realReport: null,
  realCoverage: null,
}
let hashBefore = null

const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse' } } } }

function round4(value) {
  return Math.round(Number(value) * 1e4) / 1e4
}

function newTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tmpDirs.add(dir)
  return dir
}

/** 只复制技能目录的顶层与第二层文件（SKILL.md / skill.json 等），跳过 templates/scripts 大目录。 */
function copySkillTopFiles(srcRoot, dstRoot) {
  fs.mkdirSync(dstRoot, { recursive: true })
  for (const rootEntry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
    const rootSource = path.join(srcRoot, rootEntry.name)
    const rootDest = path.join(dstRoot, rootEntry.name)
    if (rootEntry.isFile()) {
      fs.copyFileSync(rootSource, rootDest)
      continue
    }
    if (!rootEntry.isDirectory()) continue
    fs.mkdirSync(rootDest, { recursive: true })
    for (const entry of fs.readdirSync(rootSource, { withFileTypes: true })) {
      const source = path.join(rootSource, entry.name)
      const dest = path.join(rootDest, entry.name)
      if (entry.isFile()) {
        fs.copyFileSync(source, dest)
      } else if (entry.isDirectory()) {
        fs.mkdirSync(dest, { recursive: true })
        for (const leaf of fs.readdirSync(source, { withFileTypes: true })) {
          if (leaf.isFile()) fs.copyFileSync(path.join(source, leaf.name), path.join(dest, leaf.name))
        }
      }
    }
  }
}

/** 真实库 → os.tmpdir() 复本。真实库一个字节都不写。 */
function copyRealLibrary(tag, { skills = true } = {}) {
  const manifest = path.join(REAL_DIR, 'manifest.json')
  assert.ok(fs.existsSync(manifest), `真实库不存在或缺 manifest.json：${REAL_DIR}`)
  const dir = newTempDir(`exp0250-realuse-${tag}-`)
  for (const name of BASE_COPY_FILES) {
    const source = path.join(REAL_DIR, name)
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(dir, name))
  }
  fs.cpSync(path.join(REAL_DIR, 'buckets'), path.join(dir, 'buckets'), { recursive: true })
  const skillSource = path.join(REAL_DIR, 'skills')
  if (skills && fs.existsSync(skillSource)) copySkillTopFiles(skillSource, path.join(dir, 'skills'))
  assert.ok(
    !path.resolve(dir).startsWith(`${path.resolve(REAL_DIR)}${path.sep}`),
    `复本落在真实库里面了：${dir}`,
  )
  return dir
}

function makeToolsFor(dataDir, tagRank) {
  return createTools({
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/realuse',
    tagRank,
  }, (definition) => definition)
}

function recallOf(tools) {
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, '工具面里没有 engram_recall')
  return recall
}

/** 单次召回：全新复本 + 只测 execute 本身的耗时。 */
function runOne({ mode, intent, context, tagShadow = false, skills = true }) {
  const dir = copyRealLibrary(`run-${mode}`, { skills })
  try {
    const baseRows = readUsage(dir, 5000).length
    const recall = recallOf(makeToolsFor(dir, mode))
    const args = { intent, limit: LIMIT }
    if (Array.isArray(context) && context.length > 0) args.context = context
    if (tagShadow) args.tagShadow = true
    const started = performance.now()
    const out = recall.execute(args, EXEC)
    const ms = performance.now() - started
    const appended = readUsage(dir, 5000).slice(baseRows)
    return {
      mode,
      intent,
      context: Array.isArray(context) ? context.slice() : null,
      ms,
      count: Array.isArray(out.candidates) ? out.candidates.length : -1,
      ids: (Array.isArray(out.candidates) ? out.candidates : []).map((candidate) => String((candidate.evidence && candidate.evidence[0] && candidate.evidence[0].id) || '')),
      skill: out.skill && out.skill.id ? String(out.skill.id) : null,
      weak: out.weak === true,
      topSimilarity: out.topSimilarity,
      row: appended.length > 0 ? appended[appended.length - 1] : null,
      appended,
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    tmpDirs.delete(dir)
  }
}

/** 同一复本上连续召回（用于影子报表累积 usage）。 */
function runBatch(dir, mode, intents, extraArgs = {}) {
  const recall = recallOf(makeToolsFor(dir, mode))
  const baseRows = readUsage(dir, 5000).length
  const runs = []
  for (const item of intents) {
    const out = recall.execute({ intent: item.intent, limit: LIMIT, ...extraArgs }, EXEC)
    runs.push({
      intent: item.intent,
      count: Array.isArray(out.candidates) ? out.candidates.length : -1,
      skill: out.skill && out.skill.id ? String(out.skill.id) : null,
    })
  }
  return { runs, appended: readUsage(dir, 5000).slice(baseRows) }
}

/** 按类型轮转取 10 条真实、互不重复、长度适中的 intent（确定性，不按召回结果挑）。 */
function pickRealIntents() {
  const rows = visibleExperiences(readStore(REAL_DIR))
  const seen = new Set()
  const groups = new Map()
  for (const row of [...rows].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    const intent = String(row.intent || '').trim()
    if (intent.length < 12 || intent.length > 160 || seen.has(intent)) continue
    seen.add(intent)
    const key = String(row.typeName || '未分类')
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ id: String(row.id), intent, typeName: key })
  }
  const keys = [...groups.keys()].sort()
  const picked = []
  for (let index = 0; picked.length < 10; index += 1) {
    let progressed = false
    for (const key of keys) {
      const list = groups.get(key)
      if (index >= list.length) continue
      picked.push(list[index])
      progressed = true
      if (picked.length >= 10) break
    }
    if (!progressed) break
  }
  assert.equal(picked.length, 10, `真实库里凑不出 10 条可用意图（实际 ${picked.length}）`)
  return picked
}

/** 独立解析 usage.jsonl（不经 shadowReport），用于对账样本/中位数/计数。 */
function usageShadowStats(dir) {
  const rows = []
  for (const file of [path.join(dir, 'usage.jsonl.1'), path.join(dir, 'usage.jsonl')]) {
    if (!fs.existsSync(file)) continue
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (line.trim() === '') continue
      try {
        rows.push(JSON.parse(line))
      } catch {
        // 坏行跳过，与 readUsage 口径一致。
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
    // 与 shadowReport 新口径一致：只认真正的 number（R1 缺陷修复后同步（0.25.0））。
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

/** 词表（含真实库 tag-registry.json 的用户覆盖），用于验证 queryTags 有词面依据。 */
function buildVocabulary() {
  ensureTagOverrides(REAL_DIR)
  const snapshot = registrySnapshot()
  const groups = snapshot && typeof snapshot.groups === 'object' ? snapshot.groups : snapshot
  const map = new Map()
  for (const facet of ['object', 'action', 'topic', 'quality']) {
    for (const item of Array.isArray(groups[facet]) ? groups[facet] : []) {
      map.set(String(item.name).toLowerCase(), item)
    }
  }
  return map
}

function assertQueryTagsSane(run, intent, vocabulary, { explicit = 0 } = {}) {
  const applied = run.row && run.row.shadow && run.row.shadow.tagRankApplied
  assert.ok(applied, `shadow 没有落 usage.shadow.tagRankApplied：${JSON.stringify(run.row && run.row.shadow)} / ${intent}`)
  assert.equal(applied.mode, 'shadow')
  assert.ok(Array.isArray(applied.queryTags), `queryTags 不是数组：${JSON.stringify(applied)}`)
  assert.ok(applied.queryTags.length <= 8, `queryTags 超上限：${JSON.stringify(applied.queryTags)}`)
  const lowered = applied.queryTags.map((tag) => String(tag).toLowerCase())
  assert.equal(new Set(lowered).size, lowered.length, `queryTags 有重复：${JSON.stringify(applied.queryTags)}`)
  const loweredIntent = String(intent).toLowerCase()
  for (const tag of applied.queryTags) {
    const entry = vocabulary.get(String(tag).toLowerCase())
    assert.ok(entry, `queryTag 不在真实词表里：${tag}（意图：${intent}）`)
    const terms = [entry.name, ...(Array.isArray(entry.aliases) ? entry.aliases : [])]
      .map((term) => String(term || '').toLowerCase())
      .filter((term) => term !== '')
    assert.ok(
      terms.some((term) => loweredIntent.includes(term)),
      `queryTag 与真实意图没有词面依据：${tag}（${terms.join('/')}）意图：${intent}`,
    )
  }
  assert.equal(applied.explicit, explicit, `explicit 计数不对：${JSON.stringify(applied)}`)
  if (explicit === 0) {
    assert.equal(applied.merged, applied.queryTags.length, `explicit=0 时 merged 应等于 queryTags 数：${JSON.stringify(applied)}`)
  } else {
    // R1 缺陷修复后同步（0.25.0）：显式存在时 merged = explicit，不再并入自动标签。
    assert.equal(applied.merged, explicit, `显式存在时 merged 应等于 explicit：${JSON.stringify(applied)}`)
  }
}

function libraryHash(dir) {
  const files = []
  for (const name of BASE_COPY_FILES) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) files.push(name)
  }
  const bucketDir = path.join(dir, 'buckets')
  if (fs.existsSync(bucketDir)) {
    for (const name of fs.readdirSync(bucketDir).sort()) files.push(path.join('buckets', name))
  }
  const out = {}
  for (const relative of files) {
    out[relative] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, relative))).digest('hex')
  }
  return out
}

before(async () => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  hashBefore = libraryHash(REAL_DIR)
  results.intents = pickRealIntents()
  console.log(`[realuse] 真实库：${REAL_DIR}`)
  console.log(`[realuse] 10 条真实意图：${JSON.stringify(results.intents.map((item) => ({ id: item.id, typeName: item.typeName, intent: item.intent.slice(0, 36) })))}`)

  results.realStats = usageShadowStats(REAL_DIR)
  results.realCoverage = expectedCoverage(REAL_DIR)
  results.realReport = shadowReport(REAL_DIR)
  console.log(`[realuse] 真实 usage：行 ${results.realStats.rows.length}，shadow 行 ${results.realStats.shadowRows}，overlap 样本 ${results.realStats.overlaps.length}，tagRankApplied ${results.realStats.tagRankCount}`)
  console.log(`[realuse] 真实报表：${JSON.stringify(results.realReport)}`)

  for (const mode of ['off', 'shadow', 'on']) {
    const started = performance.now()
    for (const item of results.intents) {
      results[mode].push(runOne({ mode, intent: item.intent }))
    }
    results.timing[mode] = {
      wallMs: Math.round(performance.now() - started),
      recallMs: Math.round(results[mode].reduce((sum, run) => sum + run.ms, 0)),
    }
  }

  const explicitIntent = results.intents[3].intent
  const explicitContext = ['校验', '代码']
  results.explicitOff = runOne({ mode: 'off', intent: explicitIntent, context: explicitContext })
  results.explicitShadow = runOne({ mode: 'shadow', intent: explicitIntent, context: explicitContext })
})

test('① 10 条真实意图：shadow 与 off 的候选 id 序列逐条完全一致（含显式 context 场景）', () => {
  assert.equal(results.shadow.length, 10)
  assert.equal(results.off.length, 10)
  let nonEmpty = 0
  for (let index = 0; index < 10; index += 1) {
    const shadow = results.shadow[index]
    const off = results.off[index]
    const intent = results.intents[index].intent
    assert.equal(shadow.intent, off.intent)
    assert.deepEqual(
      shadow.ids,
      off.ids,
      `第 ${index + 1} 条真实意图 shadow/off 候选序列不同：${intent}\nshadow=${JSON.stringify(shadow.ids)}\noff=${JSON.stringify(off.ids)}`,
    )
    assert.equal(shadow.count, off.count, `候选数不同：${intent}`)
    if (off.ids.length > 0) nonEmpty += 1
    console.log(`[realuse] ① ${index + 1}. off/shadow 同序 ${off.ids.length} 条：${off.ids.join(',')} ｜ ${intent.slice(0, 32)}`)
  }
  assert.ok(nonEmpty >= 6, `10 条真实意图里只有 ${nonEmpty} 条有候选，样本太弱`)

  // 真实场景：模型/宿主显式给了 context，shadow 也不能改召回。
  assert.ok(results.explicitShadow && results.explicitOff)
  assert.deepEqual(
    results.explicitShadow.ids,
    results.explicitOff.ids,
    `显式 context 下 shadow/off 候选序列不同：\nshadow=${JSON.stringify(results.explicitShadow.ids)}\noff=${JSON.stringify(results.explicitOff.ids)}`,
  )
  console.log(`[realuse] ① 显式 context ['校验','代码'] off/shadow 同序：${results.explicitOff.ids.join(',')}`)
})

test('② shadow 落盘 tagRankApplied：10 条真实意图的 queryTags 有词面依据、explicit/merged 自洽', () => {
  const vocabulary = buildVocabulary()
  let checked = 0
  let nonEmpty = 0
  const samples = []
  for (const run of results.shadow) {
    assert.equal(run.appended.length, 1, `一次召回应只追加 1 行 usage：${run.intent}`)
    assert.equal(run.appended[0].tool, 'engram_recall')
    if (run.skill !== null) {
      // 技能命中早退分支在 ⑥ 单独校验（R1 修复后也应落 tagRankApplied）；这里只统计非技能路径。
      console.log(`[realuse] ② 跳过技能命中路径：skill=${run.skill} ｜ ${run.intent.slice(0, 30)}`)
      continue
    }
    assertQueryTagsSane(run, run.intent, vocabulary, { explicit: 0 })
    const tags = run.row.shadow.tagRankApplied.queryTags
    if (tags.length > 0) nonEmpty += 1
    checked += 1
    samples.push(tags)
  }
  assert.equal(checked + results.shadow.filter((run) => run.skill !== null).length, 10)
  assert.ok(nonEmpty >= 6, `10 条真实意图里只有 ${nonEmpty} 条抽出标签，抽样太弱`)
  console.log(`[realuse] ② 非技能路径 ${checked}/10，非空 queryTags ${nonEmpty}/10；抽样：${JSON.stringify(samples)}`)

  assertQueryTagsSane(results.explicitShadow, results.explicitShadow.intent, vocabulary, { explicit: 2 })

  // off 完全不抽：新追加的 usage 行不能带 shadow.tagRankApplied。
  for (const run of results.off) {
    assert.equal(run.appended.length, 1)
    assert.equal(run.appended[0].tool, 'engram_recall')
    assert.equal(run.appended[0].shadow, undefined, `tagRank=off 仍写了 shadow：${JSON.stringify(run.appended[0].shadow)}`)
  }
})

test('③ shadowReport：真实 usage 不抛错，样本/中位数/覆盖率与独立解析对账', () => {
  const real = results.realReport
  const stats = results.realStats
  assert.equal(real.samples, stats.overlaps.length, `真实样本数不对：report=${real.samples} 独立=${stats.overlaps.length}`)
  assert.equal(real.overlapMedian, medianOf(stats.overlaps), `真实中位数不对：report=${real.overlapMedian} 独立=${medianOf(stats.overlaps)}`)
  // R1 缺陷修复后同步（0.25.0）：overlapRatio = overlapMedian / 5，阈值 0.6 比的是比例。
  const expectedRealRatio = real.overlapMedian === null ? null : round4(real.overlapMedian / 5)
  assert.equal(real.overlapRatio, expectedRealRatio, `真实中位数比例不对：report=${real.overlapRatio} 独立=${expectedRealRatio}`)
  assert.equal(real.tagRankSamples, stats.tagRankCount, `tagRankSamples 不对：report=${real.tagRankSamples} 独立=${stats.tagRankCount}`)
  assert.deepEqual(real.coverage, results.realCoverage, `真实覆盖率不对：report=${JSON.stringify(real.coverage)} 独立=${JSON.stringify(results.realCoverage)}`)
  assert.deepEqual(real.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
  console.log(`[realuse] ③ 真实库报表无 shadow 样本时可读：samples=${real.samples} median=${real.overlapMedian} tagRankSamples=${real.tagRankSamples} coverage=${JSON.stringify(real.coverage)}`)

  // 单开复本：10 条真实意图走 shadow 并带 tagShadow=true（只追加元数据，用来生成 overlapAt5）。
  const reportDir = copyRealLibrary('report')
  try {
    const baseStats = usageShadowStats(reportDir)
    const baseReport = shadowReport(reportDir)
    assert.deepEqual(baseReport.coverage, expectedCoverage(reportDir), '复本起始覆盖率不对')

    const batch = runBatch(reportDir, 'shadow', results.intents, { tagShadow: true })
    assert.equal(batch.appended.length, 10, `10 次召回应追加 10 行 usage，实际 ${batch.appended.length}`)
    const newOverlaps = []
    let newTagRank = 0
    for (const row of batch.appended) {
      assert.equal(row.tool, 'engram_recall')
      const shadow = row.shadow
      if (shadow && typeof shadow === 'object') {
        // R1 缺陷修复后同步（0.25.0）：只认真正的 number。
        if (typeof shadow.overlapAt5 === 'number' && Number.isFinite(shadow.overlapAt5)) newOverlaps.push(shadow.overlapAt5)
        // R4 修复后同步（0.25.0）：null/非对象不计样本，与 shadowReport 口径一致。
        if (shadow.tagRankApplied !== null && typeof shadow.tagRankApplied === 'object') newTagRank += 1
      }
    }
    assert.ok(newTagRank >= 1, '10 次 shadow 召回一行 tagRankApplied 都没落')
    const report = shadowReport(reportDir)
    const expectedSamples = baseStats.overlaps.length + newOverlaps.length
    const expectedMedian = medianOf([...baseStats.overlaps, ...newOverlaps])
    assert.equal(report.samples, expectedSamples, `累计样本数不对：report=${report.samples} 独立=${expectedSamples}`)
    assert.equal(report.overlapMedian, expectedMedian, `累计中位数不对：report=${report.overlapMedian} 独立=${expectedMedian}`)
    const expectedRatio = expectedMedian === null ? null : round4(expectedMedian / 5)
    assert.equal(report.overlapRatio, expectedRatio, `累计中位数比例不对：report=${report.overlapRatio} 独立=${expectedRatio}`)
    assert.equal(report.tagRankSamples, baseStats.tagRankCount + newTagRank, `累计 tagRankSamples 不对：report=${report.tagRankSamples} 独立=${baseStats.tagRankCount + newTagRank}`)
    assert.deepEqual(report.coverage, expectedCoverage(reportDir), '召回后覆盖率读崩/读偏')
    assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })
    console.log(`[realuse] ③ 10 条真实意图影子上报后：samples=${report.samples} median=${report.overlapMedian} tagRankSamples=${report.tagRankSamples} 新 overlap=${JSON.stringify(newOverlaps)} 新 tagRank=${newTagRank}`)
  } finally {
    fs.rmSync(reportDir, { recursive: true, force: true })
    tmpDirs.delete(reportDir)
  }
})

test('④ tagRank=on：10 条真实意图不崩、候选数量与 off 一致，耗时只报数', () => {
  assert.equal(results.on.length, 10)
  for (let index = 0; index < 10; index += 1) {
    const on = results.on[index]
    const off = results.off[index]
    assert.equal(
      on.count,
      off.count,
      `第 ${index + 1} 条真实意图 on 候选数漂移：off=${off.count} on=${on.count}（weak=${on.weak}, topSimilarity=${on.topSimilarity}）｜${on.intent}`,
    )
    assert.ok(Array.isArray(on.ids))
    assert.equal(on.appended.length, 1)
    if (on.appended[0].shadow !== undefined) {
      assert.equal(on.appended[0].shadow.tagRankApplied, undefined, `tagRank=on 不应写 tagRankApplied：${JSON.stringify(on.appended[0].shadow)}`)
    }
  }
  const changed = results.on.filter((run, index) => JSON.stringify(run.ids) !== JSON.stringify(results.off[index].ids)).length
  console.log(`[realuse] ④ 10 条真实意图 on 排序变化 ${changed}/10（只报数，不断言）；耗时：${JSON.stringify(results.timing)}`)
  assert.equal(results.timing.on !== undefined, true)
  assert.ok(results.timing.on.recallMs > 0)
})

test('⑤ 真实库 sha256 前后一致（全程只读复本）', () => {
  const hashAfter = libraryHash(REAL_DIR)
  assert.deepEqual(hashAfter, hashBefore, `真实库被改动了：before=${JSON.stringify(hashBefore)}\nafter=${JSON.stringify(hashAfter)}`)
  console.log(`[realuse] ⑤ 真实库 ${Object.keys(hashAfter).length} 个文件 sha256 前后一致`)
})

test('⑥ 回归（R1 修复后）：技能命中路径的 engram_recall 也落 shadow.tagRankApplied', () => {
  const skillIntent = '用 ppt-master 技能快速生成 PPT（Quick Generate 路由）'
  const exists = visibleExperiences(readStore(REAL_DIR)).some((row) => String(row.intent || '').trim() === skillIntent)
  if (!exists) {
    console.log(`[realuse] ⑥ 真实库里已没有这条技能命中意图，跳过：${skillIntent}`)
    return
  }
  const run = runOne({ mode: 'shadow', intent: skillIntent, skills: true })
  assert.equal(run.skill, 'ppt-master', `应该命中 ppt-master 技能，实际 skill=${run.skill}`)
  assert.equal(run.appended.length, 1)
  const row = run.appended[0]
  assert.equal(row.tool, 'engram_recall')
  assert.ok(
    row.shadow && row.shadow.tagRankApplied,
    `技能命中路径没有写 usage.shadow.tagRankApplied：intent=${skillIntent} skill=${run.skill} row.shadow=${JSON.stringify(row.shadow)}（kernel/tools.js 技能早退分支的 logUsage 应与普通路径同形带上 tagRankShadow）`,
  )
})

test('⑦ 回归（R1 修复后）：tagRank=on 时真实意图候选数不因弱相关清空而漂移', () => {
  const driftIntent = '多 Agent 之间怎么证明「上游真的把东西交下来了」'
  const exists = visibleExperiences(readStore(REAL_DIR)).some((row) => String(row.intent || '').trim() === driftIntent)
  if (!exists) {
    console.log(`[realuse] ⑦ 真实库里已没有这条漂移意图，跳过：${driftIntent}`)
    return
  }
  const off = runOne({ mode: 'off', intent: driftIntent })
  const on = runOne({ mode: 'on', intent: driftIntent })
  console.log(`[realuse] ⑦ off=${off.count} on=${on.count} on.weak=${on.weak} on.topSimilarity=${on.topSimilarity}`)
  assert.equal(
    on.count,
    off.count,
    `on 模式候选数量漂移：off=${off.count} on=${on.count}（on.weak=${on.weak}, topSimilarity=${on.topSimilarity}）｜${driftIntent}`,
  )
})

after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
