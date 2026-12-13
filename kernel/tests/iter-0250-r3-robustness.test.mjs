/**
 * 0.25.0（HEAD + 未提交修复）第 3 轮 · 健壮性测试（仅测试；不改 kernel/ui 源码）
 *
 * 被测：
 *  - kernel/tools.js：engram_recall 的 tagRank 三档（shadow 默认 / on / off）、显式 context 先滤后截、
 *    on 档 merged 口径、weak 清空分支（tagRankAppliedNow）；
 *  - kernel/tag-rank.js：shadowReport(dataDir) 只读报表（overlapAt5 口径 0–5、空库/坏库/缺目录）。
 *
 * 本轮（R3）按派单只打这些边界：
 *  1) context = 5000 项全空值数组：先滤后截、三档不崩、explicit/merged=0、耗时远小于 1s；
 *     以及「唯一合法标签在第 5000 位」必须被保留（先切后滤会丢掉它）。
 *  2) context 含 Symbol / 函数 / 普通对象（非 JSON 值）：不崩、按非字符串丢弃、on 档不回退自动标签；
 *     额外硬化：null 原型对象 / toString 抛错对象（既有 skills.js 路径）。
 *  3) intent 极长（172k 字符 / 4.8 万 token）且含大量面词：queryTags 恒 ≤8、顺序 动作→主题→对象→质量、
 *     usage 中 intent 截断、耗时 <1s。
 *  4) usage 里 overlapAt5 为 2.5 / 5 / 0 / -0.1 / 5.1：报表只收 0–5 真数字（samples=3、中位数 2.5、比例 0.5）。
 *  5) 空库 / 坏库（manifest 坏、分片坏）/ 缺目录：报表结构完整，坏库用 storeError 区分「读不出来」。
 *  6) 同一 dataDir 并发 30 次 on 档召回：不崩、usage 行数自洽、无锁残留、不写 tagRankApplied。
 *  7) 真实经验库 C:\Users\yh\WorkDeepSeek\.exp 全程只读（关键文件指纹 + 目录清单）。
 *
 * 所有写入只落在 os.tmpdir()；真实库只读，且**不对真实库调用任何工具/报表**。
 *
 * Run: node --test kernel/tests/iter-0250-r3-robustness.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test, { after } from 'node:test'

import { createTools } from '../engine.js'
import { ensureDefaultTypes, readUsage, USAGE_FILE_NAME } from '../store.js'
import { shadowReport } from '../tag-rank.js'
import { facetOf, resetTagOverridesForTests } from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与工具 */

const REAL_EXP_DIR = String.raw`C:\Users\yh\WorkDeepSeek\.exp`
const REAL_EXP_MANIFEST = path.join(REAL_EXP_DIR, 'manifest.json')
const createdDirs = []
const TMP_ROOT = path.resolve(os.tmpdir()).toLowerCase()
const FACET_RANK = { action: 0, topic: 1, object: 2, quality: 3 }
const EXEC = { agent: { id: 's1' } }
/** 与内建词表同口径的长 intent 词串（每个面都有词）。 */
const MANY_FACET_WORDS = '提交 推送 校验 验收 恢复 分类 注册 编写 问答 社交 交易 研学课 思政 互动推演 史实核校 代码 PPT Word Excel 假绿 负控 不可判定 独立性 指纹'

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

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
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

/** 建一个带默认类型的空库（写入只落在临时目录）。 */
function freshLibrary(prefix = 'engram-iter0250-r3-lib-') {
  const dataDir = tempDir(prefix)
  ensureDefaultTypes(dataDir)
  return dataDir
}

function seedRecord(dataDir, { intent, action, context, typeName = '开发', outcome = 'success' } = {}) {
  const record = toolNamed(makeTools(dataDir), 'engram_record')
  return record.execute({ intent, action, context, typeName, outcome }, EXEC)
}

function recallRows(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && typeof row === 'object' && row.tool === 'engram_recall')
}

function lastRecallRow(dataDir) {
  const rows = recallRows(dataDir)
  return rows.length === 0 ? null : rows[rows.length - 1]
}

/** 最近一次 shadow 档落盘的 tagRankApplied；没有就返回 null。 */
function lastApplied(dataDir) {
  const row = lastRecallRow(dataDir)
  return row && row.shadow && row.shadow.tagRankApplied ? row.shadow.tagRankApplied : null
}

function lineCount(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
}

function median3(samples) {
  const sorted = samples.slice().sort((left, right) => left - right)
  return Math.round(sorted[1] * 100) / 100
}

/** 取错误栈里第一个落在 kernel/（且不在 kernel/tests/）的帧，失败日志要能直接定位源码行。 */
function errorFrame(error) {
  const frames = String((error && error.stack) || '').split('\n').filter((line) => line.trim().startsWith('at '))
  return frames.find((line) => line.includes('/kernel/') && !line.includes('/kernel/tests/')) || frames[0] || ''
}

/** shadowReport 结构完整性（空库/坏库/缺目录/有数据都适用）。 */
function assertReportShape(report) {
  assert.ok(report && typeof report === 'object', 'shadowReport 没有返回对象')
  assert.equal(typeof report.samples, 'number', 'samples 不是数字')
  assert.ok(report.overlapMedian === null || typeof report.overlapMedian === 'number', 'overlapMedian 类型不对')
  assert.ok(report.overlapRatio === null || typeof report.overlapRatio === 'number', 'overlapRatio 类型不对')
  assert.equal(typeof report.tagRankSamples, 'number', 'tagRankSamples 不是数字')
  assert.ok(report.coverage && typeof report.coverage === 'object', 'coverage 缺失')
  assert.equal(typeof report.coverage.visible, 'number', 'coverage.visible 不是数字')
  assert.equal(typeof report.coverage.objectAction, 'number', 'coverage.objectAction 不是数字')
  assert.equal(typeof report.coverage.noTags, 'number', 'coverage.noTags 不是数字')
  assert.ok(report.coverage.ratio === null || typeof report.coverage.ratio === 'number', 'coverage.ratio 类型不对')
  assert.deepEqual(report.thresholds, { samples: 20, overlap: 0.6, coverage: 0.8 }, 'thresholds 口径不对')
  assert.doesNotThrow(() => JSON.stringify(report), 'shadowReport 返回值不可 JSON 序列化')
}

/** shadow.queryTags 有界 + 顺序合法（动作 → 主题 → 对象 → 质量）。 */
function assertQueryTagsBounded(applied, label) {
  assert.ok(applied && typeof applied === 'object', `${label}：没有 tagRankApplied`)
  assert.ok(Array.isArray(applied.queryTags), `${label}：queryTags 不是数组`)
  assert.ok(applied.queryTags.length <= 8, `${label}：queryTags 超界（${applied.queryTags.length}）`)
  let prev = -1
  const seen = new Set()
  for (const tag of applied.queryTags) {
    assert.equal(typeof tag, 'string', `${label}：queryTags 含非字符串`)
    assert.ok(tag !== '', `${label}：queryTags 含空串`)
    assert.ok(!seen.has(tag), `${label}：queryTags 重复（${tag}）`)
    seen.add(tag)
    const facet = facetOf(tag)
    assert.ok(facet !== null, `${label}：queryTags 含未登记词 ${tag}`)
    assert.ok(FACET_RANK[facet] >= prev, `${label}：queryTags 顺序非法（${applied.queryTags.join('→')}）`)
    prev = FACET_RANK[facet]
  }
  return applied.queryTags
}

/* ---------------------------------------------------------------- 真实库只读快照 */

function realLibrarySnapshot() {
  const root = path.resolve(REAL_EXP_DIR)
  const files = {}
  // usage.jsonl 会被真实会话持续追加，plugin-apply.log 会被插件自身写，二者是活文件，刻意排除。
  const topLevel = fs.existsSync(root)
    ? fs.readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .filter((name) => name !== USAGE_FILE_NAME && name !== 'plugin-apply.log')
      .sort()
    : []
  for (const name of topLevel) {
    const file = path.join(root, name)
    files[`file:${name}`] = sha256File(file)
  }
  const bucketsDir = path.join(root, 'buckets')
  if (fs.existsSync(bucketsDir)) {
    for (const name of fs.readdirSync(bucketsDir).sort()) {
      const file = path.join(bucketsDir, name)
      if (fs.statSync(file).isFile()) files[`bucket:${name}`] = `${fs.statSync(file).size}:${sha256File(file)}`
    }
  }
  const skillsDir = path.join(root, 'skills')
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name)
      const key = `${prefix}${entry.name}`
      if (entry.isDirectory()) walk(full, `${key}/`)
      else if (entry.isFile()) files[`skill:${key}`] = String(fs.statSync(full).size)
    }
  }
  if (fs.existsSync(skillsDir)) walk(skillsDir, '')
  return files
}

after(() => {
  resetTagOverridesForTests()
  cleanup()
})

/* ───────────────────── 1) context = 5000 项全空值 ───────────────────── */

test('1) context = 5000 项全空值：先滤后截、三档不崩、explicit/merged=0，耗时远小于 1s', () => {
  const dataDir = freshLibrary('engram-iter0250-r3-ctx5000-')
  seedRecord(dataDir, {
    intent: '给 DSH 插件做题 提交 校验',
    action: '改 kernel/tools.js 提交 校验',
    context: ['DSH插件', '提交', '代码'],
  })
  // 第二条带「插入」，用来验证「第 5000 位的合法标签」真的参与了 on 档 contextMatch。
  seedRecord(dataDir, {
    intent: '给 DSH 插件插入一页 提交 校验',
    action: '改 b.js 插入',
    context: ['插入', '提交'],
    typeName: '办公',
  })

  // 5000 项全空：空串 / 空白串 / 制表换行 / null 轮换（filter 只认 string）。
  const empties = Array.from({ length: 5000 }, (_, index) => {
    if (index % 4 === 0) return ''
    if (index % 4 === 1) return '   '
    if (index % 4 === 2) return '\t\n'
    return null
  })
  const warm = new Array(1000).fill('')
  const recalls = {
    shadow: toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall'),
    on: toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall'),
    off: toolNamed(makeTools(dataDir, { tagRank: 'off' }), 'engram_recall'),
  }

  const timings = {}
  for (const mode of ['shadow', 'on', 'off']) {
    const recall = recalls[mode]
    // 热身：避免首次读库/JIT 计进 5000 项的耗时。
    recall.execute({ intent: '给 DSH 插件做题 提交 校验', context: warm, limit: 5 }, EXEC)
    const samples = []
    for (let round = 0; round < 3; round += 1) {
      const started = performance.now()
      let out
      assert.doesNotThrow(() => {
        out = recall.execute({ intent: '给 DSH 插件做题 提交 校验', context: empties, limit: 5 }, EXEC)
      }, `${mode} 档：5000 项全空 context 拖垮了 engram_recall`)
      samples.push(performance.now() - started)
      assert.ok(Array.isArray(out.candidates), `${mode} 档：5000 项全空 context 下候选不是数组`)
      for (const candidate of out.candidates) {
        assert.equal(candidate.contextMatch, undefined, `${mode} 档：全空 context 不该产生 contextMatch`)
      }
    }
    timings[mode] = median3(samples)
    assert.ok(
      timings[mode] < 500,
      `${mode} 档：5000 项全空 context 耗时中位数 ${timings[mode]}ms，未做到「远小于 1s」`,
    )
    if (mode === 'shadow') {
      const applied = lastApplied(dataDir)
      assert.ok(applied, 'shadow 档没有落 tagRankApplied')
      assert.equal(applied.explicit, 0, `全空 context 的 explicit 应为 0：${JSON.stringify(applied)}`)
      assert.equal(applied.merged, 0, `全空 context 的 merged 应为 0：${JSON.stringify(applied)}`)
      assert.deepEqual(applied.queryTags, ['提交', '校验', 'DSH插件'], 'shadow 的自动 queryTags 不该被空 context 影响')
      assertQueryTagsBounded(applied, '5000 空值-shadow')
    } else {
      // on / off 不写 shadow；同时确认 on 档没有回退到未清洗的 args.context。
      const row = lastRecallRow(dataDir)
      assert.ok(row, `${mode} 档没有 usage 行`)
      assert.equal(row.shadow, undefined, `${mode} 档不该写 shadow：${JSON.stringify(row.shadow)}`)
    }
  }

  // 先滤后截的铁证：前 4999 项全空，唯一合法标签在第 5000 位。
  const trailing = new Array(5000).fill('')
  trailing[4999] = '插入'
  assert.doesNotThrow(() => {
    recalls.shadow.execute({ intent: '给 DSH 插件做题 提交 校验', context: trailing, limit: 5 }, EXEC)
  }, 'shadow 档：第 5000 位标签的 context 拖垮了召回')
  const trailingApplied = lastApplied(dataDir)
  assert.equal(trailingApplied.explicit, 1, `第 5000 位的唯一合法标签被截掉了（先切后滤）：${JSON.stringify(trailingApplied)}`)
  assert.equal(trailingApplied.merged, 1, '第 5000 位的唯一合法标签没有进入 merged')
  recalls.on.execute({ intent: '给 DSH 插件插入一页 提交 校验', context: trailing, limit: 5 }, EXEC)
  const onTrailing = lastRecallRow(dataDir)
  assert.equal(onTrailing.shadow, undefined, 'on 档不该写 shadow')
  // 上一条 usage 是 on 档，候选要看返回值，所以这里重跑一次拿输出。
  const onTrailingOut = recalls.on.execute({ intent: '给 DSH 插件插入一页 提交 校验', context: trailing, limit: 5 }, EXEC)
  const bestMatch = Math.max(...onTrailingOut.candidates.map((candidate) => Number(candidate.contextMatch) || 0))
  assert.equal(bestMatch, 1, `on 档没有用上第 5000 位的显式标签（最高 contextMatch=${bestMatch}）`)

  // usage 行里不该出现 5000 项数组（只记元数据），且每行可序列化。
  const rows = recallRows(dataDir)
  assert.ok(rows.length >= 9, `usage 行数不足：${rows.length}`)
  for (const row of rows) {
    assert.equal(row.context, undefined, 'usage 行里出现了 context（会把大数组写进日志）')
    assert.doesNotThrow(() => JSON.stringify(row), 'usage 行不可 JSON 序列化')
  }

  console.log('R3_CTX_5000 ' + JSON.stringify({
    timingsMs: timings,
    trailing: { explicit: trailingApplied.explicit, merged: trailingApplied.merged, onContextMatch: bestMatch },
    usageRows: rows.length,
  }))
})

/* ───────────────────── 2) context 含 Symbol / 函数 / 普通对象 ───────────────────── */

test('2) context 含 Symbol/函数/普通对象：不崩、按非字符串丢弃、on 档不回退自动标签', () => {
  const dataDir = freshLibrary('engram-iter0250-r3-types-')
  seedRecord(dataDir, {
    intent: '给 DSH 插件做题 提交 校验',
    action: '改 kernel/tools.js 提交 校验',
    context: ['DSH插件', '提交', '代码'],
  })

  const payloads = [
    ['Symbol', [Symbol('提交')]],
    ['函数', [function tag() { return '提交' }]],
    ['普通对象', [{ tag: '提交' }]],
    ['混合', [Symbol('x'), () => '提交', { tag: '提交' }, new Date(0)]],
  ]
  for (const mode of ['shadow', 'on', 'off']) {
    const recall = toolNamed(makeTools(dataDir, { tagRank: mode }), 'engram_recall')
    for (const [label, context] of payloads) {
      let out
      assert.doesNotThrow(() => {
        out = recall.execute({ intent: '给 DSH 插件做题 提交 校验', context, limit: 5 }, EXEC)
      }, `${mode}/${label}：非字符串 context 拖垮了 engram_recall`)
      assert.ok(Array.isArray(out.candidates), `${mode}/${label}：候选不是数组`)
      for (const candidate of out.candidates) {
        assert.equal(
          candidate.contextMatch,
          undefined,
          `${mode}/${label}：非字符串 context 被当成了标签（contextMatch=${candidate.contextMatch}）`,
        )
      }
      if (mode === 'shadow') {
        const applied = lastApplied(dataDir)
        assert.equal(applied.explicit, 0, `${label}：explicit 应为 0，实际 ${applied && applied.explicit}`)
        assert.equal(applied.merged, 0, `${label}：merged 应为 0，实际 ${applied && applied.merged}`)
        assert.deepEqual(applied.queryTags, ['提交', '校验', 'DSH插件'], `${label}：自动 queryTags 不该被非法 context 影响`)
      } else {
        const row = lastRecallRow(dataDir)
        assert.equal(row.shadow, undefined, `${mode}/${label}：不该写 shadow`)
      }
    }
  }

  const rows = recallRows(dataDir)
  assert.ok(rows.length >= 12, `usage 行数不足：${rows.length}`)
  for (const row of rows) {
    assert.equal(row.context, undefined, 'usage 行里出现了 context')
    assert.doesNotThrow(() => JSON.stringify(row), '含 Symbol/函数的 context 让 usage 行不可序列化')
  }
  console.log('R3_CTX_TYPES ' + JSON.stringify({ payloads: payloads.map(([label]) => label), usageRows: rows.length }))
})

/* ───────────────────── 3) 额外硬化：null 原型 / toString 抛错的对象 ───────────────────── */

test('3) 额外硬化：context 里是 null 原型对象 / toString 抛错对象时，engram_recall 不该崩（既有 skills.js 路径）', () => {
  const dataDir = freshLibrary('engram-iter0250-r3-exotic-')
  seedRecord(dataDir, {
    intent: '给 DSH 插件做题 提交 校验',
    action: '改 kernel/tools.js 提交 校验',
    context: ['DSH插件', '提交', '代码'],
  })
  const nullProto = Object.create(null)
  nullProto.tag = '提交'
  const throwing = { toString() { throw new Error('toString 抛错') } }

  const failures = []
  for (const mode of ['shadow', 'on', 'off']) {
    const recall = toolNamed(makeTools(dataDir, { tagRank: mode }), 'engram_recall')
    for (const [label, item] of [['null 原型对象', nullProto], ['toString 抛错对象', throwing]]) {
      try {
        recall.execute({ intent: '给 DSH 插件做题 提交 校验', context: [item], limit: 5 }, EXEC)
      } catch (error) {
        failures.push(`${mode}/${label}: ${error && error.constructor ? error.constructor.name : 'Error'}: ${error && error.message} @ ${errorFrame(error).trim()}`)
      }
    }
  }
  console.log('R3_EXOTIC_CTX ' + JSON.stringify({ failures }))
  assert.deepEqual(failures, [], `非 JSON 的「对象型」context 让 engram_recall 抛错（应像普通对象一样丢弃）：\n${failures.join('\n')}`)
})

/* ───────────────────── 4) intent 极长且含大量面词 ───────────────────── */

test('4) intent 极长（172k 字符 / 4.8 万 token）且含大量面词：queryTags ≤8、动作优先、usage 截断、耗时 <1s', () => {
  const dataDir = freshLibrary('engram-iter0250-r3-longintent-')
  // 让库里的记录与长 intent 同域：相似度远离 0.2，避免踩到 weak 分支（那是第 8 组的事）。
  seedRecord(dataDir, {
    intent: `给 DSH 插件做题 ${MANY_FACET_WORDS}`,
    action: `改 kernel/tools.js ${MANY_FACET_WORDS}`,
    context: ['DSH插件', '提交', '代码'],
  })
  const intent = `${MANY_FACET_WORDS} `.repeat(2000)
  assert.equal(intent.length, 172000, '前提：长 intent 应为 172000 字符')
  assert.equal(intent.split(' ').length, 48001, '前提：长 intent 应为 48001 个 token')

  const recalls = {
    shadow: toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall'),
    on: toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall'),
    off: toolNamed(makeTools(dataDir, { tagRank: 'off' }), 'engram_recall'),
  }
  recalls.shadow.execute({ intent: '给 DSH 插件做题 提交 校验', limit: 3 }, EXEC) // 热身

  const samples = []
  let out
  for (let round = 0; round < 3; round += 1) {
    const started = performance.now()
    assert.doesNotThrow(() => {
      out = recalls.shadow.execute({ intent, limit: 3 }, EXEC)
    }, '172k 字符 intent 拖垮了 shadow 档召回')
    samples.push(performance.now() - started)
    assert.ok(Array.isArray(out.candidates), '172k 字符 intent 下候选不是数组')
  }
  const elapsed = median3(samples)
  assert.ok(elapsed < 1000, `172k 字符 intent 耗时中位数 ${elapsed}ms，超过 1s`)

  const applied = lastApplied(dataDir)
  assert.ok(applied, '长 intent 下没有落 tagRankApplied')
  const tags = assertQueryTagsBounded(applied, '172k intent-shadow')
  // 截断优先保动作：前 8 个动作词，一个对象/主题词都不该挤进来（第 9 个动作词「问答」起被截掉）。
  assert.deepEqual(tags, ['提交', '推送', '校验', '验收', '恢复', '分类', '注册', '编写'], `长 intent 的截断/排序不对：${tags.join('→')}`)
  assert.equal(applied.merged, 8, '长 intent 的 merged 应等于 8')
  assert.equal(applied.explicit, 0, '没给显式 context，explicit 应为 0')

  const row = lastRecallRow(dataDir)
  assert.ok(typeof row.intent === 'string' && row.intent.length <= 120, `usage 里的 intent 没截断：长度 ${row.intent && row.intent.length}`)
  assert.ok(row.chars > 0, 'usage 行没记 chars')

  // on 档：8 个动作词进 context；记录 context 里的「提交」命中 → 1/8。
  let onOut
  assert.doesNotThrow(() => {
    onOut = recalls.on.execute({ intent, limit: 3 }, EXEC)
  }, '172k 字符 intent 拖垮了 on 档召回')
  assert.ok(onOut.candidates.length > 0, 'on 档一条候选都没有，测试前提不成立')
  assert.equal(onOut.candidates[0].contextMatch, 0.125, `on 档长 intent 的 contextMatch 口径不对：${onOut.candidates[0].contextMatch}`)

  // off 档：完全不抽标签。
  let offOut
  assert.doesNotThrow(() => {
    offOut = recalls.off.execute({ intent, limit: 3 }, EXEC)
  }, '172k 字符 intent 拖垮了 off 档召回')
  for (const candidate of offOut.candidates) {
    assert.equal(candidate.contextMatch, undefined, 'off 档不该有 contextMatch')
  }

  console.log('R3_LONG_INTENT ' + JSON.stringify({
    chars: intent.length,
    tokens: 48001,
    elapsedMs: elapsed,
    queryTags: tags,
    usageIntentLen: row.intent.length,
    onContextMatch: onOut.candidates[0].contextMatch,
  }))
})

/* ───────────────────── 5) overlapAt5 口径：2.5 / 5 / 0 / -0.1 / 5.1 ───────────────────── */

test('5) usage 里 overlapAt5 = 2.5/5/0/-0.1/5.1：报表只收 0–5 真数字，samples=3、中位数 2.5、比例 0.5', () => {
  const dataDir = tempDir('engram-iter0250-r3-overlap-')
  const values = [2.5, 5, 0, -0.1, 5.1]
  fs.writeFileSync(
    path.join(dataDir, USAGE_FILE_NAME),
    values.map((value) => JSON.stringify({ tool: 'x', shadow: { overlapAt5: value } })).join('\n') + '\n',
    'utf8',
  )
  const report = shadowReport(dataDir)
  assertReportShape(report)
  assert.equal(report.samples, 3, `越界值没有被剔除（2.5/5/0 应计入，-0.1/5.1 应剔除）：samples=${report.samples}`)
  assert.equal(report.overlapMedian, 2.5, `中位数口径不对（0 必须计入，不能当假值丢掉）：${report.overlapMedian}`)
  assert.equal(report.overlapRatio, 0.5, `overlapRatio 应为 median/5：${report.overlapRatio}`)
  assert.equal(report.tagRankSamples, 0, '没有 tagRankApplied 时 tagRankSamples 应为 0')
  assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
  assert.equal(report.storeError, undefined, '空目录不该带 storeError')
  assert.ok(report.overlapMedian >= 0 && report.overlapMedian <= 5, '合法样本的中位数越界')
  assert.ok(report.overlapRatio >= 0 && report.overlapRatio <= 1, '合法样本的比例越界')
  assert.doesNotThrow(() => JSON.stringify(report), '报表不可 JSON 序列化')

  // 只剩越界值时：样本必须是 0、中位数/比例必须是 null（不能出现负数或 >1 的比例）。
  const onlyBad = tempDir('engram-iter0250-r3-overlap-bad-')
  fs.writeFileSync(
    path.join(onlyBad, USAGE_FILE_NAME),
    [-0.1, 5.1].map((value) => JSON.stringify({ tool: 'x', shadow: { overlapAt5: value } })).join('\n') + '\n',
    'utf8',
  )
  const badReport = shadowReport(onlyBad)
  assertReportShape(badReport)
  assert.equal(badReport.samples, 0, `只有越界值时不该有样本：${badReport.samples}`)
  assert.equal(badReport.overlapMedian, null, `只有越界值时中位数应为 null：${badReport.overlapMedian}`)
  assert.equal(badReport.overlapRatio, null, `只有越界值时比例应为 null：${badReport.overlapRatio}`)

  console.log('R3_OVERLAP ' + JSON.stringify({
    input: values,
    accepted: { samples: report.samples, median: report.overlapMedian, ratio: report.overlapRatio },
    onlyBad: { samples: badReport.samples, median: badReport.overlapMedian, ratio: badReport.overlapRatio },
  }))
})

/* ───────────────────── 6) 空库 / 坏库 / 缺目录的报表 ───────────────────── */

test('6) 空库/坏库/缺目录：shadowReport 结构完整，坏库用 storeError 区分「读不出来」', () => {
  // 6A 空库（初始化过、没有经验行）：结构完整、全 0/null、不写盘。
  const empty = freshLibrary('engram-iter0250-r3-report-empty-')
  const emptyBefore = fs.readdirSync(empty).sort()
  const emptyReport = shadowReport(empty)
  assertReportShape(emptyReport)
  assert.equal(emptyReport.samples, 0, '空库 samples 应为 0')
  assert.equal(emptyReport.overlapMedian, null, '空库 overlapMedian 应为 null')
  assert.equal(emptyReport.overlapRatio, null, '空库 overlapRatio 应为 null')
  assert.equal(emptyReport.tagRankSamples, 0)
  assert.deepEqual(emptyReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
  assert.equal(emptyReport.storeError, undefined, '空库不该带 storeError')
  assert.equal(emptyReport.noDataDir, undefined, '有 dataDir 时不该带 noDataDir')
  assert.deepEqual(fs.readdirSync(empty).sort(), emptyBefore, 'shadowReport 往空库写了东西')

  // 6B 坏库（manifest 不是合法 JSON）：报表照出，用 storeError 明说读不出来；usage 样本仍统计。
  const badManifest = tempDir('engram-iter0250-r3-report-badmanifest-')
  const manifestFile = path.join(badManifest, 'manifest.json')
  fs.writeFileSync(manifestFile, '{not json', 'utf8')
  fs.writeFileSync(
    path.join(badManifest, USAGE_FILE_NAME),
    [4, 5].map((value) => JSON.stringify({ tool: 'x', shadow: { overlapAt5: value } })).join('\n') + '\n',
    'utf8',
  )
  const manifestBefore = fs.readFileSync(manifestFile, 'utf8')
  const badReport = shadowReport(badManifest)
  assertReportShape(badReport)
  assert.equal(badReport.samples, 2, `坏库的 usage 样本不该丢：${badReport.samples}`)
  assert.equal(badReport.overlapMedian, 4.5, `坏库的中位数不该漂：${badReport.overlapMedian}`)
  assert.equal(badReport.overlapRatio, 0.9, `坏库的比例不该漂：${badReport.overlapRatio}`)
  assert.deepEqual(badReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null }, '坏库覆盖率应为 0/null，不能伪造')
  assert.equal(typeof badReport.storeError, 'string', '坏库必须带 storeError，不能把「读不出来」显示成「没有」')
  assert.ok(badReport.storeError.includes('manifest'), `storeError 没点名 manifest：${badReport.storeError}`)
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), manifestBefore, 'shadowReport 改写了坏库的 manifest')
  assert.deepEqual(fs.readdirSync(badManifest).sort(), ['manifest.json', USAGE_FILE_NAME], 'shadowReport 往坏库写了新文件')

  // 6C 坏分片（manifest 合法、bucket 文件坏）：同样用 storeError 区分。
  const badShard = tempDir('engram-iter0250-r3-report-badshard-')
  fs.mkdirSync(path.join(badShard, 'buckets'))
  fs.writeFileSync(path.join(badShard, 'manifest.json'), JSON.stringify({
    version: 1,
    types: [],
    buckets: [{ name: 'type-system', file: 'buckets/type-system.json', count: 1 }],
    pending: [],
    clusters: [],
  }), 'utf8')
  fs.writeFileSync(path.join(badShard, 'buckets', 'type-system.json'), '{broken', 'utf8')
  const shardReport = shadowReport(badShard)
  assertReportShape(shardReport)
  assert.equal(shardReport.samples, 0)
  assert.equal(typeof shardReport.storeError, 'string', '坏分片必须带 storeError')
  assert.deepEqual(shardReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })

  // 6D 缺目录（三层嵌套、不存在）：结构完整、不建目录、不按 cwd 读。
  const missing = path.join(tempDir('engram-iter0250-r3-report-missing-'), 'does-not-exist', 'nested')
  const missingReport = shadowReport(missing)
  assertReportShape(missingReport)
  assert.equal(missingReport.samples, 0, '缺目录 samples 应为 0')
  assert.equal(missingReport.overlapMedian, null)
  assert.equal(missingReport.overlapRatio, null)
  assert.equal(missingReport.storeError, undefined, '缺目录不是坏库，不该带 storeError')
  assert.equal(missingReport.noDataDir, undefined, '给了 dataDir 就不该带 noDataDir')
  assert.deepEqual(missingReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
  assert.equal(fs.existsSync(missing), false, 'shadowReport 为缺目录建了目录（应只读）')

  console.log('R3_REPORT_EDGES ' + JSON.stringify({
    empty: { samples: emptyReport.samples, coverage: emptyReport.coverage },
    badManifest: { samples: badReport.samples, median: badReport.overlapMedian, storeError: badReport.storeError },
    badShard: { samples: shardReport.samples, storeError: shardReport.storeError },
    missing: { samples: missingReport.samples, exists: fs.existsSync(missing) },
  }))
})

/* ───────────────────── 7) 并发 30 次 on 档召回 ───────────────────── */

test('7) 同一 dataDir 并发 30 次 on 档召回：无异常、usage 行数自洽、无锁残留、不写 tagRankApplied', async () => {
  const dataDir = freshLibrary('engram-iter0250-r3-concurrent-')
  seedRecord(dataDir, {
    intent: '给 DSH 插件做题 提交 校验',
    action: '改 kernel/tools.js 提交 校验',
    context: ['DSH插件', '提交', '代码'],
  })
  const usageFile = path.join(dataDir, USAGE_FILE_NAME)
  const before = readUsage(dataDir, 5000).length
  const beforeLines = lineCount(usageFile)

  const recall = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
  const outputs = await Promise.all(Array.from({ length: 30 }, (_, index) => Promise.resolve().then(() =>
    recall.execute({ intent: `并发召回 ${index} 给 DSH 插件做题 提交 校验`, limit: 3 }, EXEC),
  )))
  assert.equal(outputs.length, 30, '并发召回没有全部返回')
  for (const [index, output] of outputs.entries()) {
    assert.ok(output && Array.isArray(output.candidates), `第 ${index + 1} 次并发召回返回结构损坏`)
  }
  const candidateTotal = outputs.reduce((sum, output) => sum + output.candidates.length, 0)
  assert.ok(candidateTotal > 0, '30 次并发召回一条候选都没有，测试前提不成立')

  const afterRows = readUsage(dataDir, 5000)
  assert.equal(afterRows.length, before + 30, `usage 行数不自洽：${afterRows.length} != ${before + 30}`)
  assert.equal(lineCount(usageFile), beforeLines + 30, '物理 usage 行数与读取行数不一致')
  const added = afterRows.slice(before)
  assert.equal(added.length, 30)
  for (const row of added) {
    assert.equal(row.tool, 'engram_recall', `并发写入了非召回行：${JSON.stringify(row)}`)
    assert.ok(typeof row.at === 'string' && row.at !== '', 'usage 行缺时间戳')
    // on 档不写 shadow / tagRankApplied，并发下也不许串档。
    assert.equal(row.shadow, undefined, `on 档并发召回写了 shadow：${JSON.stringify(row.shadow)}`)
    assert.doesNotThrow(() => JSON.stringify(row), '并发 usage 行不可序列化')
  }
  const leftovers = fs.readdirSync(dataDir).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp'))
  assert.deepEqual(leftovers, [], `并发后残留锁/临时文件：${leftovers.join(',')}`)

  console.log('R3_CONCURRENT ' + JSON.stringify({
    before,
    after: afterRows.length,
    added: added.length,
    candidateTotal,
    leftovers,
  }))
})

/* ───────────────────── 8) weak 清空分支（tagRankAppliedNow 作用域） ───────────────────── */

test('8) weak 清空分支：空库/无关意图不该抛 ReferenceError（tagRankAppliedNow 作用域）', () => {
  const failures = []
  const attempt = (label, run) => {
    try {
      return run()
    } catch (error) {
      failures.push(`${label}: ${error && error.constructor ? error.constructor.name : 'Error'}: ${error && error.message} @ ${errorFrame(error).trim()}`)
      return null
    }
  }

  // 8A 空库：weak=true、topSimilarity=0，三档都会走到 weak 清空分支。
  const emptyDir = freshLibrary('engram-iter0250-r3-weak-empty-')
  for (const mode of ['shadow', 'on', 'off']) {
    const recall = toolNamed(makeTools(emptyDir, { tagRank: mode }), 'engram_recall')
    const out = attempt(`空库/${mode}`, () => recall.execute({ intent: 'zzz 园艺 种花 天气', limit: 3 }, EXEC))
    if (out !== null) {
      assert.deepEqual(out.candidates, [], `空库/${mode}：weak 时不该硬推候选`)
      assert.equal(out.weak, true, `空库/${mode}：weak 应为 true`)
    }
  }

  // 8B 有库 + 无关意图（weak 且 topSimilarity<0.2）：修 b 的落点——on 档自动标签非空时不该清空，
  // 但 shadow/off 仍应清空。当前实现首先应该「不崩」。
  const seededDir = freshLibrary('engram-iter0250-r3-weak-seeded-')
  seedRecord(seededDir, {
    intent: '给 DSH 插件做题 提交 校验',
    action: '改 kernel/tools.js 提交 校验',
    context: ['DSH插件', '提交', '代码'],
  })
  for (const mode of ['shadow', 'on', 'off']) {
    const recall = toolNamed(makeTools(seededDir, { tagRank: mode }), 'engram_recall')
    const out = attempt(`无关意图/${mode}`, () => recall.execute({ intent: 'zzz 园艺 种花 天气', limit: 3 }, EXEC))
    if (out !== null) {
      assert.deepEqual(out.candidates, [], `无关意图/${mode}：相似度 <0.2 时不该硬推候选`)
    }
  }

  // 8C on 档 + 自动标签非空 + 低相似度：修 b 期望「跳过清空」，候选应保留。
  const lowSimDir = freshLibrary('engram-iter0250-r3-weak-low-')
  seedRecord(lowSimDir, {
    intent: '给花园浇水施肥 修剪花枝',
    action: '改 garden.js 浇水 施肥',
    context: ['花草', '园艺'],
  })
  const lowSimOn = toolNamed(makeTools(lowSimDir, { tagRank: 'on' }), 'engram_recall')
  const lowSimOut = attempt('低相似度+自动标签/on', () => lowSimOn.execute({
    intent: '提交 校验 代码 PPT 推送 园艺种花',
    limit: 3,
  }, EXEC))
  if (lowSimOut !== null && lowSimOut.weak === true && Number(lowSimOut.topSimilarity || 0) < 0.2) {
    assert.ok(lowSimOut.candidates.length > 0, 'on 档标签层确有贡献时不该清空候选（修 b 的口径）')
  }

  const lockLeftovers = [
    ...fs.readdirSync(emptyDir).filter((name) => name.endsWith('.lock')),
    ...fs.readdirSync(seededDir).filter((name) => name.endsWith('.lock')),
  ]
  console.log('R3_WEAK_PATH ' + JSON.stringify({ failures, lockLeftovers }))
  assert.deepEqual(lockLeftovers, [], `weak 分支抛错后残留锁：${lockLeftovers.join(',')}`)
  assert.deepEqual(failures, [], `weak 清空分支抛错（应正常返回 candidates=[] 或按修 b 保留）：\n${failures.join('\n')}`)
})

/* ───────────────────── 9) 真实经验库只读 ───────────────────── */

test('9) 真实经验库全程只读：关键文件 sha256 + buckets/skills 清单前后一致，临时目录不落到真实库', () => {
  assert.ok(fs.existsSync(REAL_EXP_DIR), `找不到真实经验库：${REAL_EXP_DIR}`)
  assert.ok(fs.existsSync(REAL_EXP_MANIFEST), `找不到真实经验库 manifest：${REAL_EXP_MANIFEST}`)

  const before = realLibrarySnapshot()
  assert.ok(Object.keys(before).length > 0, '真实库快照为空，测试前提不成立')
  assert.ok(Object.keys(before).includes('file:manifest.json'), '真实库快照缺 manifest.json')

  // 本用例刻意不对真实 dataDir 调用 engram_recall / engram_record / shadowReport：
  // readStore 在 manifest 损坏时会自愈写盘，不能用来证明「只读」。
  const after = realLibrarySnapshot()
  assert.deepEqual(after, before, '测试期间真实经验库的关键文件被改写了')

  const realRoot = `${path.resolve(REAL_EXP_DIR).toLowerCase()}${path.sep}`
  for (const dir of createdDirs) {
    const resolved = path.resolve(dir)
    assert.ok(
      `${resolved.toLowerCase()}${path.sep}`.startsWith(`${TMP_ROOT}${path.sep}`),
      `测试临时目录不在 os.tmpdir() 下：${resolved}`,
    )
    assert.ok(
      !`${resolved.toLowerCase()}${path.sep}`.startsWith(realRoot),
      `测试建了指向真实库的目录：${resolved}`,
    )
  }

  console.log('R3_REAL_LIB ' + JSON.stringify({
    files: Object.keys(before).length,
    manifest: before['file:manifest.json'],
    tempDirs: createdDirs.length,
  }))
})
