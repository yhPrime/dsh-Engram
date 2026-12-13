/**
 * 0.25.0（HEAD 未提交修复，R2 之后）第 3 轮 · 白盒测试（只测不改；临时目录全部落在 os.tmpdir()）
 *
 * 本轮角度（R1/R2 白盒之外的增量面）：
 *  1. 显式 context 的四种 merged 口径：空数组 / 全非法 / 前 8 项全空第 9 项合法 / 9 条合法；
 *     并逐项核对 on 档「实际参与 contextMatch 的上下文」是否与 merged 完全一致（空数组=无上下文）。
 *  2. on 档 weak 清空收紧后的两个分支：merged 非空（标签层确有贡献）应跳过清空；
 *     merged 为空（explicit [] / 全非法 / 未给 context 且意图无标签）应照常清空。
 *  3. shadowReport 的 overlapAt5 数字口径：0–5 的真数字（含 2.5 / 5 / 0）计入，
 *     -0.1 / 5.1 越界剔除；非数字（null/false/''/'3'/true/[]/{}）一律不计。
 *  4. SETTINGS_SPEC 与 ENGINE_CONFIG_DEFAULTS 同源：枚举、labels、默认值、readEngineConfig 回落。
 *
 * 说明：第 5/6/7 条是「期望行为」用例。当前 HEAD 在 kernel/tools.js:1011 引用了一个只在
 * `if (tagRankMode !== 'off')` 块内声明（tools.js:977）的 `tagRankAppliedNow`，导致
 * weak=true 且 topSimilarity<0.2 的召回在三档下都抛 ReferenceError；这三条会失败，
 * 作为缺陷证据，不在测试里改源码或写死错误行为。
 *
 * Run: node --test kernel/tests/iter-0250-r3-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

import { createTools } from '../engine.js'
import { normalizeContext, rankExperiences, readStore, readUsage } from '../store.js'
import { ENGINE_CONFIG_DEFAULTS, readEngineConfig } from '../settings.js'
import { shadowReport } from '../tag-rank.js'
import { extractQueryTags, resetTagOverridesForTests } from '../tag-registry.js'
import { SETTINGS_SPEC } from '../../ui/shell.js'

/* ─────────────────────────────── 公共夹具 ─────────────────────────────── */

const AGENT = { agent: { id: 'whitebox-0250-r3' } }
const tempDirs = []

const THRESHOLDS = { samples: 20, overlap: 0.6, coverage: 0.8 }
const ZERO_COVERAGE = { visible: 0, objectAction: 0, noTags: 0, ratio: null }

function tempDir(prefix = 'engram-iter0250-r3-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function toolsOf(dataDir, extra = {}) {
  return createTools({ dataDir, sessionsRoot: path.join(dataDir, 'sessions'), ...extra }, (definition) => definition)
}

function recallOf(dataDir, extra = {}) {
  const tool = toolsOf(dataDir, extra).find((item) => item.name === 'engram_recall')
  assert.ok(tool, 'engram_recall 未注册')
  return tool
}

function recallRows(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && row.tool === 'engram_recall')
}

function lastRecallRow(dataDir) {
  return recallRows(dataDir).pop()
}

function appliedOf(row) {
  return row && row.shadow && typeof row.shadow === 'object' ? row.shadow.tagRankApplied : undefined
}

/** 最后一条 engram_recall 的 tagRankApplied；on/off 不写，返回 undefined。 */
function lastApplied(dataDir) {
  return appliedOf(lastRecallRow(dataDir))
}

function writeUsage(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  const text = rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n')
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), `${text}\n`, 'utf8')
}

function writeLegacyStore(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_dev', name: '开发', description: '' }],
    experiences: rows,
  }), 'utf8')
}

function storeRow(id, action, context, intent = 'DSH插件 提交 排序') {
  const now = new Date().toISOString()
  return {
    id,
    intent,
    action,
    context,
    G: 0.5,
    GOutcome: 0.5,
    ts: now,
    lastSeenAt: now,
    verdict: 'decided',
    typeId: 'ty_dev',
    typeName: '开发',
  }
}

function candidatesById(out) {
  const map = new Map()
  for (const candidate of out.candidates || []) {
    for (const evidence of candidate.evidence || []) map.set(evidence.id, candidate)
  }
  return map
}

/** 测试侧独立复算 flattenQueryTags（动作→主题→对象→质量，去重、截 8），不引用 tools 私有函数。 */
function flattenTags(intent) {
  const tags = extractQueryTags(intent)
  const out = []
  for (const facet of ['action', 'topic', 'object', 'quality']) {
    for (const name of Array.isArray(tags[facet]) ? tags[facet] : []) {
      if (typeof name === 'string' && name !== '' && !out.includes(name)) out.push(name)
    }
  }
  return out.slice(0, 8)
}

const INTENT = 'DSH插件 提交 排序'
const TAGS9 = ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式', '插页']

/**
 * 六行同意图、不同 context 的库：用来把「merged 的标签数」翻译成「候选实际拿到的 contextMatch」。
 *  r_auto  / ['DSH插件','提交']  ：自动抽词命中的行（若错误回退自动标签，它会拿到 contextMatch）
 *  r_ppt   / ['PPT']             ：第 9 项合法标签（前 8 全空用例）
 *  r_word  / ['Word']            ：9 条合法标签中的第 3 条
 *  r_ninth / ['插页']            ：9 条合法标签中的第 9 条（应被截掉）
 *  r_all8  / TAGS9[0..7]         ：前 8 条合法标签全命中
 *  r_mixed / ['插页','PPT']      ：第 9 条 + 第 2 条，验证分母是 8 而不是 9
 */
function writeTagStore(dataDir) {
  writeLegacyStore(dataDir, [
    storeRow('r_auto', '甲做法', ['DSH插件', '提交']),
    storeRow('r_ppt', '乙做法', ['PPT']),
    storeRow('r_word', '丙做法', ['Word']),
    storeRow('r_ninth', '丁做法', ['插页']),
    storeRow('r_all8', '戊做法', TAGS9.slice(0, 8)),
    storeRow('r_mixed', '己做法', ['插页', 'PPT']),
  ])
}

beforeEach(() => resetTagOverridesForTests())

after(() => {
  resetTagOverridesForTests()
  for (const dir of tempDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言
    }
  }
})

/* ═════════ 1. explicit=[]：merged=0，on 档实际上下文为空 ═════════ */

test('1) explicit=[]：shadow 的 explicit/merged 都是 0（不回落自动标签）；on 档候选没有任何 contextMatch', () => {
  const dataDir = tempDir()
  writeTagStore(dataDir)
  const autoTags = flattenTags(INTENT)
  assert.deepEqual(autoTags, ['提交', 'DSH插件'], '前提：意图能自动抽出 2 个标签，才能区分「显式空」与「没给」')

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: INTENT, context: [], limit: 10 }, AGENT)
  assert.deepEqual(lastApplied(dataDir), {
    mode: 'shadow',
    queryTags: autoTags,
    explicit: 0,
    merged: 0,
  }, '显式空数组必须只算显式（0），不能回落自动标签（2）')

  const out = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: INTENT, context: [], limit: 10 }, AGENT)
  const byId = candidatesById(out)
  assert.equal(byId.size, 6, '前提：6 行都应作为候选返回')
  for (const [id, candidate] of byId) {
    assert.equal(candidate.contextMatch, undefined, `on 档实际上下文应为空，${id} 不该拿到 contextMatch`)
  }
  assert.equal(byId.get('r_auto').contextMatch, undefined, '自动标签（DSH插件/提交）不能因为显式空数组而偷偷生效')
})

/* ═════════ 2. explicit 全非法：merged=0，on 档同样无上下文 ═════════ */

test('2) explicit 全非法：shadow 的 explicit/merged 都是 0；on 档实际上下文为空，不静默回退自动标签', () => {
  const dataDir = tempDir()
  writeTagStore(dataDir)
  const allInvalid = ['', '   ', null, 42, {}, 'x'.repeat(40)]
  assert.deepEqual(normalizeContext(['', '   ', 'x'.repeat(40)]), [], '前提：这组纯字符串显式归一后为空')

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: INTENT, context: allInvalid, limit: 10 }, AGENT)
  assert.deepEqual(lastApplied(dataDir), {
    mode: 'shadow',
    queryTags: ['提交', 'DSH插件'],
    explicit: 0,
    merged: 0,
  }, '调用方给了 context（哪怕全非法）就只用显式；归一为空即 merged=0')

  const out = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: INTENT, context: allInvalid, limit: 10 }, AGENT)
  const byId = candidatesById(out)
  assert.equal(byId.size, 6)
  for (const [id, candidate] of byId) {
    assert.equal(candidate.contextMatch, undefined, `全非法显式在 on 档应等于没有上下文，${id} 不该拿到 contextMatch`)
  }
})

/* ═════════ 3. 前 8 项全空、第 9 项合法：先滤后截，PPT 保留 ═════════ */

test('3) 前 8 项全空 + 第 9 项 PPT：先滤空值再截 8 → explicit/merged=1；on 档实际只用 PPT', () => {
  const dataDir = tempDir()
  writeTagStore(dataDir)
  const garbageFront = [null, null, '', '   ', undefined, null, '', null, 'PPT']

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: INTENT, context: garbageFront, limit: 10 }, AGENT)
  assert.deepEqual(lastApplied(dataDir), {
    mode: 'shadow',
    queryTags: ['提交', 'DSH插件'],
    explicit: 1,
    merged: 1,
  }, '第 9 项 PPT 必须活下来（先滤后切），且只算显式 1 个')

  const out = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: INTENT, context: garbageFront, limit: 10 }, AGENT)
  const byId = candidatesById(out)
  assert.equal(byId.get('r_ppt').contextMatch, 1, 'PPT 行命中唯一显式标签 → 1/1')
  assert.equal(byId.get('r_mixed').contextMatch, 1, '含 PPT 的行同样 1/1')
  assert.equal(byId.get('r_all8').contextMatch, 1, '含 PPT 的行同样 1/1')
  assert.equal(byId.get('r_auto').contextMatch, 0, '自动标签不参与显式分母 → 0/1')
  assert.equal(byId.get('r_word').contextMatch, 0)
  assert.equal(byId.get('r_ninth').contextMatch, 0)
})

/* ═════════ 4. 9 条合法：先滤后截 8，第 9 条不参与 ═════════ */

test('4) explicit 9 条合法：只保留前 8（explicit/merged=8）；on 档分母是 8，第 9 条插页不参与', () => {
  const dataDir = tempDir()
  writeTagStore(dataDir)

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: INTENT, context: TAGS9, limit: 10 }, AGENT)
  assert.deepEqual(lastApplied(dataDir), {
    mode: 'shadow',
    queryTags: ['提交', 'DSH插件'],
    explicit: 8,
    merged: 8,
  }, '9 条合法标签先滤后切，只保留前 8 条')

  const out = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: INTENT, context: TAGS9, limit: 10 }, AGENT)
  const byId = candidatesById(out)
  assert.equal(byId.get('r_all8').contextMatch, 1, '前 8 条全命中 → 8/8')
  assert.equal(byId.get('r_ppt').contextMatch, 0.125, '命中 1 条、分母 8 → 1/8')
  assert.equal(byId.get('r_word').contextMatch, 0.125, '命中 1 条、分母 8 → 1/8')
  assert.equal(byId.get('r_mixed').contextMatch, 0.125, '命中 PPT 1 条、分母 8 → 1/8（不是 1/9）')
  assert.equal(byId.get('r_ninth').contextMatch, 0, '第 9 条插页被截掉 → 0/8')
  assert.equal(byId.get('r_auto').contextMatch, 0, '自动标签未混入 → 0/8')
})

/* ═════════ 5. on 档 merged 非空：weak<0.2 应跳过清空 ═════════ */

test('5) on 档 merged 非空（显式 PPT）：weak 且 topSimilarity<0.2 时跳过清空，候选保留', () => {
  const dataDir = tempDir()
  const weakIntent = '天气 随便 聊 一下 建议 出行'
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])

  // 白盒前提：排序本身确实产出 1 条 weak 候选，且最高相似度在 (0, 0.2)。
  const raw = rankExperiences(readStore(dataDir), weakIntent, 3, {
    routing: 'off',
    recent: false,
    context: ['PPT'],
    rankBlend: true,
  })
  assert.equal(raw.candidates.length, 1, '前提：排序池里有 1 条候选')
  assert.equal(raw.weak, true, '前提：weak=true')
  assert.ok(raw.topSimilarity > 0 && raw.topSimilarity < 0.2, `前提：topSimilarity=${raw.topSimilarity} 应 <0.2`)

  // on + 显式 ['PPT'] → merged 非空 → tagRankAppliedNow=true → 不应执行清空分支。
  const out = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: weakIntent, context: ['PPT'], limit: 3 }, AGENT)
  assert.equal(out.candidates.length, 1, 'merged 非空时 on 档应跳过 weak 清空')
  assert.equal(out.candidates[0].evidence[0].id, 'ex_weather')
  assert.equal(out.candidates[0].contextMatch, 1, '显式 PPT 确实进入实际上下文')
  assert.equal(out.weak, true, 'weak 标记本身应保留')
  assert.ok(out.topSimilarity < 0.2, 'topSimilarity 应保留原值，供模型判断')
})

/* ═════════ 6. on 档 merged 为空：应照常清空 ═════════ */

test('6) on 档 merged 为空（explicit [] / 全非法 / 未给 context）：weak<0.2 时三个入口都应清空候选', () => {
  const dataDir = tempDir()
  const weakIntent = '天气 随便 聊 一下 建议 出行'
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])

  const raw = rankExperiences(readStore(dataDir), weakIntent, 3, { routing: 'off', recent: false, rankBlend: true })
  assert.equal(raw.candidates.length, 1, '前提：不给 context 时排序也有 1 条 weak 候选')
  assert.equal(raw.weak, true)
  assert.ok(raw.topSimilarity < 0.2, `前提：topSimilarity=${raw.topSimilarity} 应 <0.2`)
  assert.deepEqual(flattenTags(weakIntent), [], '前提：意图本身抽不出任何标签')

  const contexts = [
    ['explicit []', []],
    ['explicit 全非法', ['', '   ', null]],
    ['不给 context', undefined],
  ]
  const attempts = contexts.map(([label, context]) => {
    try {
      const out = recallOf(dataDir, { tagRank: 'on' }).execute(
        { intent: weakIntent, ...(context === undefined ? {} : { context }), limit: 3 },
        AGENT,
      )
      return { label, candidates: out.candidates.length }
    } catch (error) {
      return { label, error: String((error && error.message) || error) }
    }
  })
  assert.deepEqual(attempts, [
    { label: 'explicit []', candidates: 0 },
    { label: 'explicit 全非法', candidates: 0 },
    { label: '不给 context', candidates: 0 },
  ], 'merged 为空（标签层没有贡献）时 on 档不能跳过 weak 清空')
})

/* ═════════ 7. 三档对照：shadow/off 在 weak<0.2 时也走清空分支 ═════════ */

test('7) 三档对照：shadow / off 在 weak<0.2 时都应清空候选（回归自「on 收紧」改动）', () => {
  const dataDir = tempDir()
  const weakIntent = '天气 随便 聊 一下 建议 出行'
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])

  const attempts = ['shadow', 'off'].map((mode) => {
    try {
      const out = recallOf(dataDir, { tagRank: mode }).execute({ intent: weakIntent, context: ['PPT'], limit: 3 }, AGENT)
      return { mode, candidates: out.candidates.length }
    } catch (error) {
      return { mode, error: String((error && error.message) || error) }
    }
  })
  assert.deepEqual(attempts, [
    { mode: 'shadow', candidates: 0 },
    { mode: 'off', candidates: 0 },
  ], 'shadow/off 的 tagRankAppliedNow 恒为 false，weak<0.2 时必须清空而不是抛错')
})

/* ═════════ 8. shadowReport：0–5 的小数与边界值计入 ═════════ */

test('8) shadowReport：2.5 / 5 / 0 都是合法 overlapAt5，样本 3、中位数 2.5、比例 0.5', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    { tool: 'engram_recall', shadow: { overlapAt5: 2.5 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 0 } },
  ])
  assert.deepEqual(shadowReport(dataDir), {
    samples: 3,
    overlapMedian: 2.5,
    overlapRatio: 0.5,
    tagRankSamples: 0,
    // R4 修复后同步（0.25.0）：2.5/5/0 里两条 >0 → 命中率 2/3；没有 tagRank 样本 → 可用率 null。
    tagHitRate: 0.6667,
    tagReadyRate: null,
    coverage: { ...ZERO_COVERAGE },
    thresholds: { ...THRESHOLDS },
  })
})

/* ═════════ 9. shadowReport：越界值剔除，混入合法值时只按合法值算 ═════════ */

test('9) shadowReport：-0.1 / 5.1 越界剔除；混入合法值时 samples 只数合法值', () => {
  const outOfRange = tempDir()
  writeUsage(outOfRange, [
    { tool: 'engram_recall', shadow: { overlapAt5: -0.1 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5.1 } },
  ])
  assert.deepEqual(shadowReport(outOfRange), {
    samples: 0,
    overlapMedian: null,
    overlapRatio: null,
    tagRankSamples: 0,
    // R4 修复后同步（0.25.0）：没有有效样本 → 两个分母都空 → 两个比率都是 null。
    tagHitRate: null,
    tagReadyRate: null,
    coverage: { ...ZERO_COVERAGE },
    thresholds: { ...THRESHOLDS },
  }, '越界值不能把比例推出 0–1，也不能虚增样本')

  const mixed = tempDir()
  writeUsage(mixed, [
    { tool: 'engram_recall', shadow: { overlapAt5: -0.1 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 2.5 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5.1 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 0 } },
  ])
  assert.deepEqual(shadowReport(mixed), {
    samples: 3,
    overlapMedian: 2.5,
    overlapRatio: 0.5,
    tagRankSamples: 0,
    // R4 修复后同步（0.25.0）：合法值 2.5/5/0 里两条 >0 → 命中率 2/3；越界行不进分母。
    tagHitRate: 0.6667,
    tagReadyRate: null,
    coverage: { ...ZERO_COVERAGE },
    thresholds: { ...THRESHOLDS },
  })
})

/* ═════════ 10. shadowReport：非数字一律剔除；偶数个小数中位数 ═════════ */

test('10) shadowReport：null/false/空串/字符串真值/true/数组/对象都不算数字；[2.5,5] 中位数 3.75、比例 0.75', () => {
  const nonNumbers = tempDir()
  writeUsage(nonNumbers, [
    { tool: 'engram_recall', shadow: { overlapAt5: null } },
    { tool: 'engram_recall', shadow: { overlapAt5: false } },
    { tool: 'engram_recall', shadow: { overlapAt5: '' } },
    { tool: 'engram_recall', shadow: { overlapAt5: '3' } },
    { tool: 'engram_recall', shadow: { overlapAt5: true } },
    { tool: 'engram_recall', shadow: { overlapAt5: [] } },
    { tool: 'engram_recall', shadow: { overlapAt5: {} } },
  ])
  assert.equal(shadowReport(nonNumbers).samples, 0, '以前 Number() 会把 null/空串/false 当 0，现在必须剔除')
  assert.equal(shadowReport(nonNumbers).overlapMedian, null)
  assert.equal(shadowReport(nonNumbers).overlapRatio, null)

  const even = tempDir()
  writeUsage(even, [
    { tool: 'engram_recall', shadow: { overlapAt5: 2.5 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 5 } },
  ])
  assert.deepEqual(shadowReport(even), {
    samples: 2,
    overlapMedian: 3.75,
    overlapRatio: 0.75,
    tagRankSamples: 0,
    // R4 修复后同步（0.25.0）：2.5/5 都 >0 → 命中率 1；没有 tagRank 样本 → 可用率 null。
    tagHitRate: 1,
    tagReadyRate: null,
    coverage: { ...ZERO_COVERAGE },
    thresholds: { ...THRESHOLDS },
  })
})

/* ═════════ 11. shadowReport：samples 与 tagRankSamples 独立 ═════════ */

test('11) shadowReport：越界 overlap 不计入 samples，但同一行的 tagRankApplied 仍计入 tagRankSamples', () => {
  const dataDir = tempDir()
  writeUsage(dataDir, [
    { tool: 'engram_recall', shadow: { overlapAt5: 5.1, tagRankApplied: { mode: 'shadow', queryTags: [], explicit: 0, merged: 0 } } },
    { tool: 'engram_recall', shadow: { overlapAt5: 2.5, tagRankApplied: { mode: 'shadow', queryTags: ['PPT'], explicit: 0, merged: 1 } } },
    { tool: 'engram_recall', shadow: { overlapAt5: 2.5 } },
  ])
  assert.deepEqual(shadowReport(dataDir), {
    samples: 2,
    overlapMedian: 2.5,
    overlapRatio: 0.5,
    tagRankSamples: 2,
    // R4 修复后同步（0.25.0）：两条合法 overlap 都 >0 → 命中率 1；两条里只有 queryTags=['PPT'] 可用 → 0.5。
    tagHitRate: 1,
    tagReadyRate: 0.5,
    coverage: { ...ZERO_COVERAGE },
    thresholds: { ...THRESHOLDS },
  })
})

/* ═════════ 12. SETTINGS_SPEC 与内核缺省同源（tagRank） ═════════ */

test('12) SETTINGS_SPEC 与 ENGINE_CONFIG_DEFAULTS 同源：tagRank 唯一、enum 首项=默认 shadow、labels 全覆盖、hint 写默认', () => {
  const fields = SETTINGS_SPEC.config.filter((field) => field.key === 'tagRank')
  assert.equal(fields.length, 1, 'SETTINGS_SPEC.config 里 tagRank 只能出现一次')
  const field = fields[0]
  assert.equal(field.type, 'enum')
  assert.deepEqual(field.values, ['shadow', 'on', 'off'])

  assert.equal(Object.isFrozen(ENGINE_CONFIG_DEFAULTS), true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.tagRank, 'shadow')
  assert.equal(field.values[0], ENGINE_CONFIG_DEFAULTS.tagRank, '枚举第一项应与内核缺省同源（设置页默认项约定）')
  assert.ok(field.values.includes(ENGINE_CONFIG_DEFAULTS.tagRank))

  assert.deepEqual(Object.keys(field.labels).sort(), [...field.values].sort(), 'labels 必须与 values 一一对应')
  for (const value of field.values) {
    assert.equal(typeof field.labels[value], 'string', `label 缺失：${value}`)
    assert.ok(field.labels[value].trim().length > 0, `label 为空：${value}`)
  }
  assert.match(String(field.hint || ''), /默认\s*shadow/u, 'hint 应写明默认 shadow')
  if (field.default !== undefined) {
    assert.equal(field.default, ENGINE_CONFIG_DEFAULTS.tagRank, '若提供机器可读 default，必须与内核缺省一致')
  }
})

/* ═════════ 13. SETTINGS_SPEC 里所有显式 default 与 ENGINE 同键同值 ═════════ */

test('13) 同源核对：SETTINGS_SPEC 里带 default 且 ENGINE 也有的键，值必须完全一致；空 DSH_HOME 回落 shadow', () => {
  let checked = 0
  for (const field of SETTINGS_SPEC.config) {
    if (field.default === undefined) continue
    if (!Object.prototype.hasOwnProperty.call(ENGINE_CONFIG_DEFAULTS, field.key)) continue
    checked += 1
    assert.equal(field.default, ENGINE_CONFIG_DEFAULTS[field.key],
      `${field.key} 设置页默认值 ${String(field.default)} 与内核缺省 ${String(ENGINE_CONFIG_DEFAULTS[field.key])} 不一致`)
  }
  assert.ok(checked >= 3, `至少应核对 3 个同键默认值，实际 ${checked} 个`)

  const home = tempDir('engram-iter0250-r3-home-')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    assert.equal(readEngineConfig().tagRank, ENGINE_CONFIG_DEFAULTS.tagRank, '空 DSH_HOME 应回落到内核缺省 shadow')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
})

/* ═════════ 14. 默认档位传播：不传 tagRank 时 tools 实际走 shadow ═════════ */

test('14) 默认档位传播：不传 tagRank 时 engram_recall 实际按 shadow 落 tagRankApplied', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('r_default', '甲做法', ['PPT'], '默认档位观测')])
  const out = recallOf(dataDir, {}).execute({ intent: '默认档位观测', limit: 1 }, AGENT)
  assert.ok(Array.isArray(out.candidates))
  assert.equal(out.candidates.length, 1, '前提：同意图行相似度足够，不触发 weak')
  const applied = lastApplied(dataDir)
  assert.ok(applied, '默认档位应写 shadow.tagRankApplied')
  assert.equal(applied.mode, 'shadow', '不传 tagRank 时必须与 ENGINE_CONFIG_DEFAULTS.tagRank=shadow 同源')
})
