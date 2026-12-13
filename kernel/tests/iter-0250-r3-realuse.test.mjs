/**
 * 0.25.0 · 第 3 轮 · 模拟真实使用（R3）：15 条真实意图 × 三种 context 形态 × tagRank 三档
 *
 * 本文件只做一件事：站在「真实宿主会怎么调 engram_recall」的角度，把同一批真实意图分别按
 *   ① 不传 context（自动抽标签）
 *   ② context = []（调用方明确说「没有上下文」）
 *   ③ context = [真实标签]（从该条真实经验自己的 context 里取，最多 3 个）
 * 三种形态各跑一遍 shadow / on（外加同形态的 off 作基线），验证：
 *   - shadow 在任何 context 形态下都不改召回：候选 id 序列与同形态 off 逐条一致；
 *   - 三种形态在标签层的产物（usage.shadow.tagRankApplied 的 explicit / merged / queryTags）按契约互不相同：
 *       · 不传：explicit=0，merged=自动标签数；
 *       · 传 []：explicit=0，merged=0（显式给了空数组就是「没有上下文」，不再回退自动标签——0.25.0 修复 a）；
 *       · 传真实标签：explicit=merged=真实标签数，queryTags 仍是自动抽的（不改写抽词结果）；
 *     没有自动标签的意图，不传与 [] 在契约上本来就等价（都没有上下文），此处显式记录而不硬拗成不同；
 *   - on 档契约：传 [] 时与同形态 off 完全一致（标签层无贡献 → weak 清空照常生效——0.25.0 修复 b）；
 *     传真实标签时候选不清空，且未触发清空时排序与同形态 off 一致（rankContext 都是这些显式标签）；
 *     不传 context 且自动标签非空时，标签确有贡献 → 候选数不为 0；
 *   - 修复 a 的清洗边界：全非法 / 空值混排 / 超 8 个，都要「先滤空值再截 8」，不能把第 9 个合法标签丢掉；
 *   - shadowReport 在真实 usage 复本上只统计 0–5 的真数字（修复 c），并用独立解析对账；
 *   - 真实库只读：全程在 os.tmpdir() 复本里跑，真实库前后 sha256 一致；
 *   - 耗时只报数，不设阈值。
 *
 * 纪律：
 *   - 真实库只读：每次召回用全新复本，避免上一次召回的 usage / pending 写回影响下一次候选池；
 *   - 复本包含 manifest + buckets + tag-registry + usage（含 .1）+ 技能顶层元数据
 *     （SKILL.md / skill.json 等；不复制 ppt-master 的 4 万文件资源目录）；
 *   - 不 commit、不改版本号、不 import 被测实现里的私有函数替代真实调用。
 *
 * Run: node --test kernel/tests/iter-0250-r3-realuse.test.mjs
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
import { readStore, readUsage, visibleExperiences } from '../store.js'

const REAL_DIR = process.env.ENGRAM_REAL_LIB || 'C:/Users/yh/WorkDeepSeek/.exp'
const LIMIT = 3
const INTENT_COUNT = 15
const SESSION_ID = 'sess-0250-r3-realuse'
const BASE_COPY_FILES = ['manifest.json', 'tag-registry.json', 'usage.jsonl', 'usage.jsonl.1']
const VARIANTS = ['none', 'empty', 'tags']
const VARIANT_LABEL = { none: '不传 context', empty: 'context=[]', tags: 'context=[真实标签]' }

const tmpDirs = new Set()
const report = {
  intents: [],
  runs: { off: { none: [], empty: [], tags: [] }, shadow: { none: [], empty: [], tags: [] }, on: { none: [], empty: [], tags: [] } },
  timing: {},
  allContextTags: [],
  hashBefore: null,
  errors: [],
}

const EXEC = { agent: { id: SESSION_ID, session: { header: { cwd: 'C:/work/realuse-r3' } } } }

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
  const dir = newTempDir(`exp0250-r3-realuse-${tag}-`)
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
  return createTools({
    ...ENGINE_CONFIG_DEFAULTS,
    dataDir,
    sessionsRoot: path.join(dataDir, 'sessions'),
    cwd: 'C:/work/realuse-r3',
    tagRank,
  }, (definition) => definition)
}

function recallOf(tools) {
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(recall, '工具面里没有 engram_recall')
  return recall
}

/** 回执候选压成 {id, context}；id 取主证据，context 用于观察情境命中。 */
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

/** 单次召回：全新复本 + 只测 execute 本身的耗时（复制耗时不计入）。 */
function runOne({ mode, intent, variant, realTags = [], tagShadow = false, contextOverride }) {
  const dir = copyRealLibrary(`run-${mode}-${variant}`)
  try {
    const baseRows = readUsage(dir, 5000).length
    const recall = recallOf(makeToolsFor(dir, mode))
    const args = { intent, limit: LIMIT }
    if (contextOverride !== undefined) {
      args.context = contextOverride
    } else if (variant === 'empty') {
      args.context = []
    } else if (variant === 'tags') {
      args.context = realTags.slice()
    }
    if (tagShadow) args.tagShadow = true
    const started = performance.now()
    let out = null
    let error = null
    try {
      out = recall.execute(args, EXEC)
    } catch (err) {
      // 真实召回崩溃不能拖垮整轮：记下来继续跑其余意图，缺陷由 ① 统一断言。
      error = String((err && err.message) || err)
    }
    const ms = performance.now() - started
    const appended = readUsage(dir, 5000).slice(baseRows)
    const rows = error === null ? candidatesOf(out) : []
    const usageRow = appended.length > 0 ? appended[appended.length - 1] : null
    return {
      mode,
      variant,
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
      applied: usageRow && usageRow.shadow && usageRow.shadow.tagRankApplied ? usageRow.shadow.tagRankApplied : null,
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
    try {
      const out = recall.execute({ intent: item.intent, limit: LIMIT, ...extraArgs }, EXEC)
      runs.push({ intent: item.intent, count: candidatesOf(out).length, error: null })
    } catch (err) {
      runs.push({ intent: item.intent, count: -1, error: String((err && err.message) || err) })
    }
  }
  return { runs, appended: readUsage(dir, 5000).slice(baseRows) }
}

/** 从真实库按 id 排序后「均匀跨取」15 条互不重复的意图，并带上各自真实的 context 标签。 */
function pickRealIntents() {
  const rows = visibleExperiences(readStore(REAL_DIR))
  const seen = new Set()
  const all = []
  for (const row of [...rows].sort((left, right) => String(left.id).localeCompare(String(right.id)))) {
    const intent = String(row.intent || '').trim()
    if (intent.length < 12 || intent.length > 160) continue
    if (seen.has(intent)) continue
    seen.add(intent)
    const contextTags = []
    for (const value of Array.isArray(row.context) ? row.context : []) {
      const tag = String(value === undefined || value === null ? '' : value).trim()
      if (tag === '') continue
      if (!contextTags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) contextTags.push(tag)
    }
    all.push({ id: String(row.id), intent, typeName: String(row.typeName || '未分类'), contextTags })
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
  for (const item of picked) {
    assert.ok(item.contextTags.length > 0, `真实意图没有 context 标签，无法跑「context=[真实标签]」：${item.intent}`)
    item.realTags = item.contextTags.slice(0, 3)
  }
  return picked
}

function medianOf(values) {
  const list = values.map(Number).filter(Number.isFinite).sort((left, right) => left - right)
  if (list.length === 0) return null
  return list.length % 2 === 1
    ? list[(list.length - 1) / 2]
    : (list[list.length / 2 - 1] + list[list.length / 2]) / 2
}

/** 独立解析 usage.jsonl（+ .1），口径与 shadowReport 修复后一致：只认 0–5 的真数字。 */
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
  let tagRankCount = 0
  for (const row of rows) {
    const shadow = row && row.shadow
    if (shadow === null || typeof shadow !== 'object') continue
    if (typeof shadow.overlapAt5 === 'number' && Number.isFinite(shadow.overlapAt5)
      && shadow.overlapAt5 >= 0 && shadow.overlapAt5 <= 5) overlaps.push(shadow.overlapAt5)
    // R4 修复后同步（0.25.0）：只有非 null 对象才计入 tagRankSamples（独立口径与报表保持一致）。
    if (shadow.tagRankApplied !== null && typeof shadow.tagRankApplied === 'object') tagRankCount += 1
  }
  return { rows, overlaps, tagRankCount }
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

function signatureOf(applied) {
  return JSON.stringify({
    explicit: applied.explicit,
    merged: applied.merged,
    queryTags: applied.queryTags,
  })
}

before(async () => {
  assert.ok(fs.existsSync(path.join(REAL_DIR, 'manifest.json')), `真实库不存在：${REAL_DIR}`)
  report.hashBefore = libraryHash(REAL_DIR)
  report.intents = pickRealIntents()

  // 供「先滤后截 8」边界用例取 10 个真实标签。
  const tagSet = new Set()
  for (const row of visibleExperiences(readStore(REAL_DIR))) {
    for (const value of Array.isArray(row.context) ? row.context : []) {
      const tag = String(value === undefined || value === null ? '' : value).trim()
      if (tag !== '') tagSet.add(tag)
      if (tagSet.size >= 40) break
    }
    if (tagSet.size >= 40) break
  }
  report.allContextTags = [...tagSet]

  console.log(`[realuse-r3] 真实库：${REAL_DIR}`)
  console.log(`[realuse-r3] ${INTENT_COUNT} 条真实意图（按 id 均匀跨取，各带自己的真实 context 标签）：${JSON.stringify(report.intents.map((item) => ({ id: item.id, typeName: item.typeName, realTags: item.realTags, intent: item.intent.slice(0, 34) })))}`)

  for (const mode of ['off', 'shadow', 'on']) {
    const started = performance.now()
    for (const variant of VARIANTS) {
      for (const item of report.intents) {
        const run = runOne({ mode, intent: item.intent, variant, realTags: item.realTags })
        if (run.error !== null) {
          report.errors.push({ mode, variant, intent: item.intent, id: item.id, message: run.error })
        }
        report.runs[mode][variant].push(run)
      }
    }
    const attempts = VARIANTS.flatMap((variant) => report.runs[mode][variant])
    const runs = attempts.filter((run) => run.error === null)
    const median = medianOf(runs.map((run) => run.ms))
    report.timing[mode] = {
      wallMs: Math.round(performance.now() - started),
      attempts: attempts.length,
      successes: runs.length,
      recallMsSum: round4(runs.reduce((sum, run) => sum + run.ms, 0)),
      recallMsMedian: median === null ? null : round4(median),
      recallMsMax: runs.length === 0 ? null : round4(Math.max(...runs.map((run) => run.ms))),
    }
  }
  console.log(`[realuse-r3] 三档 × 三形态共 ${INTENT_COUNT * VARIANTS.length * 3} 次真实召回已完成（成功 ${INTENT_COUNT * VARIANTS.length * 3 - report.errors.length}，崩溃 ${report.errors.length}）`)
  if (report.errors.length > 0) {
    console.log(`[realuse-r3] 召回崩溃明细：${JSON.stringify(report.errors.map((item) => ({ mode: item.mode, variant: item.variant, id: item.id, message: item.message })))}`)
  }
})

test('① shadow 在任何 context 形态下都不改召回：15 条意图 × 3 形态的 shadow/off 候选 id 序列逐条一致', () => {
  let pairs = 0
  let nonEmpty = 0
  let skillHits = 0
  const emptyPairs = []
  const crashedPairs = []
  for (const item of report.intents) {
    for (const variant of VARIANTS) {
      const off = report.runs.off[variant].find((run) => run.intent === item.intent)
      const shadow = report.runs.shadow[variant].find((run) => run.intent === item.intent)
      assert.ok(off, `缺少 off 结果：${item.intent}`)
      assert.ok(shadow, `缺少 shadow 结果：${item.intent}`)
      if (off.error !== null || shadow.error !== null) {
        crashedPairs.push({ variant, mode: off.error !== null ? 'off' : 'shadow', intent: item.intent, message: off.error || shadow.error })
        continue
      }
      assert.deepEqual(
        shadow.ids,
        off.ids,
        `${VARIANT_LABEL[variant]} 下 shadow/off 候选序列不同：${item.intent}\nshadow=${JSON.stringify(shadow.ids)}\noff=${JSON.stringify(off.ids)}`,
      )
      assert.equal(shadow.count, off.count, `${VARIANT_LABEL[variant]} 下 shadow/off 候选数不同：${item.intent}`)
      for (const run of [off, shadow]) {
        assert.equal(run.appended.length, 1, `一次召回应只追加 1 行 usage：mode=${run.mode} ${VARIANT_LABEL[variant]} ${item.intent}`)
        assert.equal(run.appended[0].tool, 'engram_recall')
        assert.equal(run.ids.length, run.count)
      }
      if (off.count > 0) nonEmpty += 1
      else emptyPairs.push({ variant, intent: item.intent, weak: off.weak, topSimilarity: off.topSimilarity })
      if (shadow.skill !== null) skillHits += 1
      pairs += 1
    }
  }
  const expectedPairs = INTENT_COUNT * VARIANTS.length
  assert.equal(pairs + crashedPairs.length, expectedPairs, `应覆盖 ${expectedPairs} 对，实际成功 ${pairs} + 崩溃 ${crashedPairs.length}`)
  assert.ok(nonEmpty >= 30, `${pairs} 对里只有 ${nonEmpty} 对 off/shadow 有候选，真实样本太弱`)
  console.log(`[realuse-r3] ① 成功比对 ${pairs}/${expectedPairs} 对 shadow/off 候选 id 序列一致；非空 ${nonEmpty}/${pairs}；技能命中 ${skillHits} 次`)
  if (emptyPairs.length > 0) console.log(`[realuse-r3] ① 空候选（按 contract 清空/本就没有）：${JSON.stringify(emptyPairs)}`)
  if (report.errors.length > 0) console.log(`[realuse-r3] ① 召回崩溃 ${report.errors.length} 次，按意图去重 ${new Set(report.errors.map((item) => item.id)).size} 条：${JSON.stringify(report.errors.map((item) => ({ mode: item.mode, variant: item.variant, id: item.id, message: item.message })))}`)
  // 真实使用红线：真实意图的 engram_recall 不允许抛异常（崩溃会直接打断宿主会话）。
  assert.deepEqual(report.errors, [], `真实召回崩溃：${JSON.stringify(report.errors)}`)
  assert.equal(crashedPairs.length, 0, `shadow/off 比对中有召回崩溃：${JSON.stringify(crashedPairs)}`)
})

test('② 三种 context 形态的 shadow 标签元数据互不相同且符合契约（显式优先，空数组不回退自动标签）', () => {
  const tagged = []
  const untagged = []
  const blocked = []
  for (const item of report.intents) {
    const none = report.runs.shadow.none.find((run) => run.intent === item.intent)
    const empty = report.runs.shadow.empty.find((run) => run.intent === item.intent)
    const tags = report.runs.shadow.tags.find((run) => run.intent === item.intent)
    if (none.error !== null || empty.error !== null || tags.error !== null) {
      blocked.push(item.intent)
      continue
    }
    const a = none.applied
    const b = empty.applied
    const c = tags.applied
    assert.ok(a && b && c, `shadow 没有落 usage.shadow.tagRankApplied：${item.intent}`)
    for (const [name, applied] of [['不传', a], ['[]', b], ['真实标签', c]]) {
      assert.equal(applied.mode, 'shadow', `${name} 的 tagRankApplied.mode 不是 shadow：${JSON.stringify(applied)}`)
      assert.ok(Array.isArray(applied.queryTags), `${name} 的 queryTags 不是数组：${JSON.stringify(applied)}`)
      assert.ok(applied.queryTags.length <= 8, `${name} 的 queryTags 超上限：${JSON.stringify(applied.queryTags)}`)
      const lowered = applied.queryTags.map((tag) => String(tag).toLowerCase())
      assert.equal(new Set(lowered).size, lowered.length, `${name} 的 queryTags 有重复：${JSON.stringify(applied.queryTags)}`)
    }
    // 不传：只用自动抽出的标签。
    assert.equal(a.explicit, 0, `不传 context 时 explicit 应为 0：${JSON.stringify(a)}`)
    assert.equal(a.merged, a.queryTags.length, `不传 context 时 merged 应等于自动标签数：${JSON.stringify(a)}`)
    // 传 []：调用方明确给了「没有上下文」，不得回退自动标签（0.25.0 修复 a）。
    assert.equal(b.explicit, 0, `context=[] 时 explicit 应为 0：${JSON.stringify(b)}`)
    assert.equal(b.merged, 0, `context=[] 时 merged 应为 0（不回退自动标签）：${JSON.stringify(b)}｜${item.intent}`)
    assert.deepEqual(b.queryTags, a.queryTags, `context=[] 不应改变自动抽词结果：${JSON.stringify({ none: a.queryTags, empty: b.queryTags })}`)
    // 传真实标签：显式优先，只用显式标签；queryTags 仍记录自动抽词。
    assert.equal(c.explicit, item.realTags.length, `传真实标签时 explicit 应等于标签数：realTags=${JSON.stringify(item.realTags)} applied=${JSON.stringify(c)}`)
    assert.equal(c.merged, item.realTags.length, `传真实标签时 merged 应等于标签数：applied=${JSON.stringify(c)}`)
    assert.deepEqual(c.queryTags, a.queryTags, `传真实标签不应改写自动抽词结果：${JSON.stringify({ none: a.queryTags, tags: c.queryTags })}`)

    // 空 context 与不传 context 在基础召回上是同一件事：shadow 候选 id 必须一致。
    assert.deepEqual(
      report.runs.shadow.empty.find((run) => run.intent === item.intent).ids,
      report.runs.shadow.none.find((run) => run.intent === item.intent).ids,
      `context=[] 与不传 context 的 shadow 候选序列应一致（都等于没有上下文）：${item.intent}`,
    )

    if (a.queryTags.length === 0) {
      untagged.push(item.intent)
      // 契约例外：没有自动标签时，不传与 [] 都是「没有上下文」，三档标签层产物相同。
      assert.equal(signatureOf(a), signatureOf(b), `没有自动标签时，不传与 [] 的标签产物应相同：${JSON.stringify({ none: a, empty: b })}`)
      assert.notEqual(signatureOf(c), signatureOf(a), `传真实标签必须与不传不同：${JSON.stringify({ none: a, tags: c })}`)
    } else {
      tagged.push(item.intent)
      assert.notEqual(signatureOf(a), signatureOf(b), `不传与 [] 的标签产物必须不同（修复 a）：${JSON.stringify({ none: a, empty: b })}`)
      assert.notEqual(signatureOf(a), signatureOf(c), `不传与真实标签的标签产物必须不同：${JSON.stringify({ none: a, tags: c })}`)
      assert.notEqual(signatureOf(b), signatureOf(c), `[] 与真实标签的标签产物必须不同：${JSON.stringify({ empty: b, tags: c })}`)
    }
  }
  assert.equal(tagged.length + untagged.length + blocked.length, INTENT_COUNT)
  assert.ok(tagged.length >= 8, `只有 ${tagged.length}/${INTENT_COUNT - blocked.length} 条可验证的真实意图抽出了自动标签，样本太弱`)
  console.log(`[realuse-r3] ② 三形态标签产物：有自动标签 ${tagged.length}/${INTENT_COUNT - blocked.length} 条三组互不相同；`)
  console.log(`[realuse-r3] ② 无自动标签 ${untagged.length}/${INTENT_COUNT - blocked.length} 条：不传 ≡ []（契约：都没有上下文），但与真实标签不同`)
  if (blocked.length > 0) console.log(`[realuse-r3] ② 被召回崩溃挡住、无法验证标签产物 ${blocked.length} 条（缺陷见 ①）：${JSON.stringify(blocked)}`)
  console.log(`[realuse-r3] ② 抽样：${JSON.stringify(report.intents.slice(0, 4).map((item) => ({
    intent: item.intent.slice(0, 24),
    none: (() => { const x = report.runs.shadow.none.find((r) => r.intent === item.intent).applied; return { explicit: x.explicit, merged: x.merged, queryTags: x.queryTags } })(),
    empty: (() => { const x = report.runs.shadow.empty.find((r) => r.intent === item.intent).applied; return { explicit: x.explicit, merged: x.merged } })(),
    tags: (() => { const x = report.runs.shadow.tags.find((r) => r.intent === item.intent).applied; return { explicit: x.explicit, merged: x.merged } })(),
  })))}`)
})

test('③ on 档按契约跟随 context：[] 等同 off、真实标签不清空、标签有贡献时候选不为 0', () => {
  let contributed = 0
  let unContributed = 0
  let seqDiff12 = 0
  let seqDiff23 = 0
  let allDiff = 0
  let offClearedButOnKept = 0
  let onZeroWithContribution = []
  const blocked = []
  for (const item of report.intents) {
    const offEmpty = report.runs.off.empty.find((run) => run.intent === item.intent)
    const offNone = report.runs.off.none.find((run) => run.intent === item.intent)
    const offTags = report.runs.off.tags.find((run) => run.intent === item.intent)
    const onNone = report.runs.on.none.find((run) => run.intent === item.intent)
    const onEmpty = report.runs.on.empty.find((run) => run.intent === item.intent)
    const onTags = report.runs.on.tags.find((run) => run.intent === item.intent)
    const shadowNone = report.runs.shadow.none.find((run) => run.intent === item.intent)
    if ([offEmpty, offNone, offTags, onNone, onEmpty, onTags, shadowNone].some((run) => run.error !== null)) {
      blocked.push(item.intent)
      continue
    }
    const autoTags = shadowNone.applied.queryTags

    // on 档不写影子标签。
    for (const [name, run] of [['不传', onNone], ['[]', onEmpty], ['真实标签', onTags]]) {
      assert.equal(
        run.appended.length > 0 ? run.appended[0].shadow : undefined,
        undefined,
        `tagRank=on 不应写 usage.shadow（${name}）：${item.intent}`,
      )
    }

    // 传 []：标签层没有贡献 → on 与同形态 off 完全一致（weak 清空照常生效，0.25.0 修复 b）。
    assert.deepEqual(
      onEmpty.ids,
      offEmpty.ids,
      `context=[] 时 on 应与 off 完全一致（空 context 就是没有上下文）：${item.intent}\non=${JSON.stringify(onEmpty.ids)}\noff=${JSON.stringify(offEmpty.ids)}`,
    )
    assert.equal(onEmpty.count, offEmpty.count)

    if (autoTags.length === 0) {
      // 没有自动标签 → on 的 rankContext 为空，和 off 同口径。
      unContributed += 1
      assert.deepEqual(onNone.ids, offNone.ids, `无自动标签时 on 应与 off 一致：${item.intent}`)
    } else {
      contributed += 1
      if (onNone.count === 0) onZeroWithContribution.push({ intent: item.intent, weak: onNone.weak, topSimilarity: onNone.topSimilarity })
      assert.ok(
        onNone.count > 0,
        `标签确有贡献时 on 候选数不应为 0：${item.intent}（weak=${onNone.weak}, topSimilarity=${onNone.topSimilarity}）`,
      )
    }

    // 传真实标签：标签层始终有贡献 → 不清空；未触发清空时，rankContext 与同形态 off 相同，排序也应一致。
    assert.ok(
      onTags.count > 0,
      `传真实标签时 on 候选数不应为 0：${item.intent}（weak=${onTags.weak}, topSimilarity=${onTags.topSimilarity}）`,
    )
    const offTagsCleared = offTags.weak === true && Number(offTags.topSimilarity || 0) < 0.2 && offTags.count === 0
    if (offTagsCleared) {
      offClearedButOnKept += 1
      console.log(`[realuse-r3] ③ 清空对照：传真实标签时 off=0 / on=${onTags.count}（标签确有贡献，跳过 weak 清空）｜${item.intent}`)
    } else {
      assert.deepEqual(
        onTags.ids,
        offTags.ids,
        `未触发 weak 清空时，传真实标签的 on 排序应与同形态 off 一致：${item.intent}\non=${JSON.stringify(onTags.ids)}\noff=${JSON.stringify(offTags.ids)}`,
      )
    }

    const same = (left, right) => JSON.stringify(left) === JSON.stringify(right)
    if (!same(onNone.ids, onEmpty.ids)) seqDiff12 += 1
    if (!same(onEmpty.ids, onTags.ids)) seqDiff23 += 1
    if (!same(onNone.ids, onEmpty.ids) && !same(onEmpty.ids, onTags.ids) && !same(onNone.ids, onTags.ids)) allDiff += 1
  }
  assert.equal(contributed + unContributed + blocked.length, INTENT_COUNT)
  assert.equal(onZeroWithContribution.length, 0, `标签有贡献却有 on 候选数为 0：${JSON.stringify(onZeroWithContribution)}`)
  // 「三组结果互不相同」在 on 档的可观测证据：不传（自动标签）与 []（无上下文）至少有一条排序不同，
  // [] 与真实标签至少有一条排序不同（真实标签参与 contextMatch）。
  assert.ok(seqDiff12 > 0, `不传 context（自动标签）与 context=[] 的 on 排序没有任何一条不同，标签进查询可能没生效`)
  assert.ok(seqDiff23 > 0, `context=[] 与 context=[真实标签] 的 on 排序没有任何一条不同，显式 context 可能没生效`)
  assert.ok(allDiff > 0, `没有一条意图的三种形态 on 排序两两不同`)
  console.log(`[realuse-r3] ③ on 档：标签有贡献 ${contributed}/${INTENT_COUNT - blocked.length}（候选均 > 0），无贡献 ${unContributed}/${INTENT_COUNT - blocked.length}（与 off 同口径）；`)
  console.log(`[realuse-r3] ③ on 排序差异：不传 vs [] ${seqDiff12}/${INTENT_COUNT - blocked.length}，[] vs 真实标签 ${seqDiff23}/${INTENT_COUNT - blocked.length}，三组两两不同 ${allDiff}/${INTENT_COUNT - blocked.length}；off 被清空而 on 保住 ${offClearedButOnKept} 条`)
  if (blocked.length > 0) console.log(`[realuse-r3] ③ 被召回崩溃挡住、无法验证 on 契约 ${blocked.length} 条（缺陷见 ①）：${JSON.stringify(blocked)}`)
})

test('④ context 清洗边界（修复 a）：全非法不回退、空值混排先滤后截 8、10 个合法标签截到 8', () => {
  const item = report.intents[0]
  const intent = item.intent
  const first = item.realTags[0]
  const second = item.realTags[1] || item.realTags[0]
  const tenTags = report.allContextTags.slice(0, 10)
  assert.equal(tenTags.length, 10, `真实库里凑不出 10 个 context 标签（实际 ${tenTags.length}）`)

  const cases = [
    {
      name: '全非法（空串/空白/null/0/false）',
      context: ['', '   ', null, 0, false],
      explicit: 0,
    },
    {
      name: '前 8 项全空 + 第 9 项合法（先滤后截的回归点）',
      context: ['', '', '', '', '', '', '', '', first],
      explicit: 1,
    },
    {
      name: '合法 + 空值混排 + 第 9 项合法',
      context: [first, '', '', '', '', '', '', '', second],
      explicit: 2,
    },
    {
      name: '10 个合法标签（应截到 8）',
      context: tenTags,
      explicit: 8,
    },
  ]

  for (const itemCase of cases) {
    const off = runOne({ mode: 'off', intent, variant: 'edge', contextOverride: itemCase.context })
    const shadow = runOne({ mode: 'shadow', intent, variant: 'edge', contextOverride: itemCase.context })
    const on = runOne({ mode: 'on', intent, variant: 'edge', contextOverride: itemCase.context })
    assert.equal(shadow.appended.length, 1)
    assert.equal(off.error, null, `${itemCase.name} 的 off 召回崩溃：${off.error}`)
    assert.equal(shadow.error, null, `${itemCase.name} 的 shadow 召回崩溃：${shadow.error}`)
    assert.equal(on.error, null, `${itemCase.name} 的 on 召回崩溃：${on.error}`)
    const applied = shadow.applied
    assert.ok(applied, `边界用例 shadow 没落 tagRankApplied：${itemCase.name}`)
    assert.equal(applied.explicit, itemCase.explicit, `${itemCase.name} 的 explicit 不对：${JSON.stringify(applied)}`)
    assert.equal(applied.merged, itemCase.explicit, `${itemCase.name} 的 merged 不对：${JSON.stringify(applied)}`)
    assert.deepEqual(shadow.ids, off.ids, `${itemCase.name} 下 shadow 不应改召回：shadow=${JSON.stringify(shadow.ids)} off=${JSON.stringify(off.ids)}`)

    const offCleared = off.weak === true && Number(off.topSimilarity || 0) < 0.2 && off.count === 0
    if (itemCase.explicit === 0) {
      // 显式给了但全非法 = 没有上下文：on 与 off 同口径。
      assert.deepEqual(on.ids, off.ids, `${itemCase.name} 时 on 应与 off 一致（无可用标签）：on=${JSON.stringify(on.ids)} off=${JSON.stringify(off.ids)}`)
    } else if (offCleared) {
      assert.ok(on.count > 0, `${itemCase.name} 时标签有贡献，on 不应清空`)
    } else {
      assert.deepEqual(on.ids, off.ids, `${itemCase.name} 时 on 排序应与同 context 的 off 一致：on=${JSON.stringify(on.ids)} off=${JSON.stringify(off.ids)}`)
    }
    console.log(`[realuse-r3] ④ ${itemCase.name}：explicit=${applied.explicit} merged=${applied.merged} shadow=off 同序，on 与 off ${offCleared ? '清空差异（on 保住候选）' : '同序'}`)
  }
})

test('⑤ shadowReport 在真实 usage 复本上只统计 0–5 的真数字（修复 c 回归 + 独立对账）', () => {
  const dir = copyRealLibrary('report')
  try {
    const baseStats = independentUsageStats(dir)
    const baseReport = shadowReport(dir)
    assert.equal(baseReport.samples, baseStats.overlaps.length, '复本起始样本数不对')
    console.log(`[realuse-r3] ⑤ 复本起始：samples=${baseReport.samples} tagRankSamples=${baseReport.tagRankSamples}`)

    const batch = runBatch(dir, 'shadow', report.intents, { tagShadow: true })
    const blockedRuns = batch.runs.filter((run) => run.error !== null)
    const success = batch.runs.length - blockedRuns.length
    // 被工具层捕获的崩溃会落一行 ok:false 的失败 usage（没有 shadow），不是影子样本。
    const failureRows = batch.appended.filter((row) => row.ok === false)
    const successRows = batch.appended.filter((row) => row.ok !== false)
    assert.equal(failureRows.length, blockedRuns.length, `失败行数 ${failureRows.length} 与崩溃次数 ${blockedRuns.length} 不一致`)
    assert.equal(successRows.length, success, `成功 ${success} 次召回应追加 ${success} 行正常 usage，实际 ${successRows.length}`)
    assert.ok(success >= INTENT_COUNT - 1, `成功产生真实 shadow 样本只有 ${success}/${INTENT_COUNT}，样本太弱`)
    if (blockedRuns.length > 0) {
      console.log(`[realuse-r3] ⑤ 批跑被召回崩溃挡住 ${blockedRuns.length} 条（缺陷见 ①；工具层各落 1 行 ok:false 失败 usage，不计入影子样本）：${JSON.stringify(blockedRuns.map((run) => run.intent))}`)
    }
    const fresh = []
    for (const [index, row] of successRows.entries()) {
      assert.equal(row.tool, 'engram_recall', `第 ${index + 1} 行不是 engram_recall`)
      assert.ok(row.shadow && typeof row.shadow === 'object', `第 ${index + 1} 行没有 shadow：${JSON.stringify(row.shadow)}`)
      assert.equal(typeof row.shadow.overlapAt5, 'number', `第 ${index + 1} 行 overlapAt5 不是 number：${JSON.stringify(row.shadow.overlapAt5)}`)
      assert.ok(Number.isFinite(row.shadow.overlapAt5), `第 ${index + 1} 行 overlapAt5 不是有限数`)
      assert.ok(row.shadow.overlapAt5 >= 0 && row.shadow.overlapAt5 <= 5, `overlapAt5 超出 0–5：${row.shadow.overlapAt5}`)
      assert.ok(row.shadow.tagRankApplied, `第 ${index + 1} 行 shadow 没带 tagRankApplied`)
      fresh.push(row.shadow.overlapAt5)
    }
    assert.equal(fresh.length, success)

    const beforeInject = shadowReport(dir)
    const expectedSamples = [...baseStats.overlaps, ...fresh]
    assert.equal(beforeInject.samples, expectedSamples.length, `样本数不对：report=${beforeInject.samples} 期望=${expectedSamples.length}`)
    assert.equal(beforeInject.overlapMedian, medianOf(expectedSamples), `中位数不对：report=${beforeInject.overlapMedian} 独立=${medianOf(expectedSamples)}`)
    assert.equal(
      beforeInject.overlapRatio,
      medianOf(expectedSamples) === null ? null : round4(medianOf(expectedSamples) / 5),
      `中位数比例不对：report=${beforeInject.overlapRatio}`,
    )
    assert.equal(beforeInject.tagRankSamples, baseStats.tagRankCount + success, `tagRankSamples 不对：report=${beforeInject.tagRankSamples} 独立=${baseStats.tagRankCount + success}`)
    assert.deepEqual(beforeInject.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 })

    // 边界注入（只在临时复本里）：6 / -1 / '3' / null 必须被剔除；5 与 0 是合法边界，要计入。
    const injected = [
      { tool: 'engram_recall', intent: 'inject-overlap-6', shadow: { overlapAt5: 6 } },
      { tool: 'engram_recall', intent: 'inject-overlap-negative', shadow: { overlapAt5: -1 } },
      { tool: 'engram_recall', intent: 'inject-overlap-string', shadow: { overlapAt5: '3' } },
      { tool: 'engram_recall', intent: 'inject-overlap-null', shadow: { overlapAt5: null } },
      { tool: 'engram_recall', intent: 'inject-overlap-5', shadow: { overlapAt5: 5 } },
      { tool: 'engram_recall', intent: 'inject-overlap-0', shadow: { overlapAt5: 0 } },
    ]
    fs.appendFileSync(
      path.join(dir, 'usage.jsonl'),
      `${injected.map((row) => JSON.stringify({ at: new Date().toISOString(), ...row })).join('\n')}\n`,
      'utf8',
    )
    const after = shadowReport(dir)
    const injectedExpected = [...expectedSamples, 5, 0]
    assert.equal(after.samples, injectedExpected.length, `注入边界后样本数不对：report=${after.samples} 期望=${injectedExpected.length}`)
    assert.equal(after.overlapMedian, medianOf(injectedExpected), `注入边界后中位数不对：report=${after.overlapMedian} 独立=${medianOf(injectedExpected)}`)
    assert.equal(
      after.overlapRatio,
      round4(medianOf(injectedExpected) / 5),
      `注入边界后比例不对：report=${after.overlapRatio}`,
    )
    assert.equal(after.tagRankSamples, beforeInject.tagRankSamples, '边界注入行不应增加 tagRankSamples')
    console.log(`[realuse-r3] ⑤ ${success} 条真实 shadow：samples=${beforeInject.samples} median=${beforeInject.overlapMedian} ratio=${beforeInject.overlapRatio} tagRankSamples=${beforeInject.tagRankSamples}`)
    console.log(`[realuse-r3] ⑤ 边界注入（复本内）：6/-1/'3'/null 被剔除，5/0 计入 → samples=${after.samples} median=${after.overlapMedian}`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    tmpDirs.delete(dir)
  }
})

test('⑥ 真实库 sha256 前后一致（全程只读复本）', () => {
  const hashAfter = libraryHash(REAL_DIR)
  assert.deepEqual(hashAfter, report.hashBefore, `真实库被改动了：before=${JSON.stringify(report.hashBefore)}\nafter=${JSON.stringify(hashAfter)}`)
  console.log(`[realuse-r3] ⑥ 真实库 ${Object.keys(hashAfter).length} 个文件 sha256 前后一致`)
})

test('⑦ 三档耗时只报数（execute 本身，45 次尝试/档，不含复本复制）', () => {
  for (const mode of ['off', 'shadow', 'on']) {
    const timing = report.timing[mode]
    assert.ok(timing, `缺少 ${mode} 的耗时记录`)
    assert.equal(timing.attempts, INTENT_COUNT * VARIANTS.length)
    assert.ok(timing.successes > 0, `${mode} 没有成功的 execute 可计时：${JSON.stringify(timing)}`)
    assert.ok(timing.recallMsSum > 0, `${mode} 的 execute 总耗时异常：${timing.recallMsSum}`)
    assert.ok(timing.recallMsMedian > 0, `${mode} 的耗时中位数异常：${timing.recallMsMedian}`)
    assert.ok(timing.recallMsMax >= timing.recallMsMedian, `${mode} 的 max 小于中位数：${JSON.stringify(timing)}`)
  }
  console.log(`[realuse-r3] ⑦ 三档耗时（45 次尝试/档，成功次数与崩溃见 ①，单位 ms）：${JSON.stringify(report.timing)}`)
})

after(() => {
  for (const dir of tmpDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  tmpDirs.clear()
})
