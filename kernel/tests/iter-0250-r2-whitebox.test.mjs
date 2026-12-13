/**
 * 0.25.0（HEAD cdaa460，R1 修复后）第 2 轮 · 白盒测试（只测不改；临时目录全部落在 os.tmpdir()）
 *
 * 本轮角度（与 R1 白盒矩阵不重叠）：
 *  1. explicit context 的三种 merged 计算：有合法显式 / 显式为空（[]、null）/ 显式全是非法标签；
 *     以及「先滤空值再截 8」的边界（前 8 项全非法时第 9 项合法标签保留）。R3 修复后已按最终契约同步。
 *  2. facet 摊平顺序（动作→主题→对象→质量）与 8 上限的组合：每个面单独超限（对象/动作/主题/质量）
 *     与混合超限（质量面吃剩余名额、动作+主题+对象刚好占满 8）。
 *  3. 三档对照：weak 且 topSimilarity<0.2 时 off/shadow 清空候选、on 在 merged 非空时跳过清空；
 *     另外锁定 weak 但 0.2≤sim<0.4（三档都不清空）与 weak=false 两个对照分支。
 *  4. shadowReport 字段组合：有 overlap 无 tagRankApplied / 有 tagRankApplied 无 overlap /
 *     两者都有 / 两者都无；以及中位数为 0 时 overlapRatio 是 0（不是 null）。
 *  5. settings 默认值与 SETTINGS_SPEC 同源一致性：值集合、labels 齐全、默认值落在枚举里、
 *     createConfigView 的「设置页 > 插件行 > 内核缺省」优先级，以及 tools 缺省回落。
 *
 * 缺陷以「锁定当前行为」的 characterization 用例记录（不制造失败），详见交付报告 defects[]。
 *
 * Run: node --test kernel/tests/iter-0250-r2-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

import { createTools } from '../engine.js'
import { rankExperiences, normalizeContext, readStore, readUsage } from '../store.js'
import { ENGINE_CONFIG_DEFAULTS, readEngineConfig, writeEngineConfig } from '../settings.js'
import { createConfigView } from '../plugin.js'
import { shadowReport } from '../tag-rank.js'
import {
  extractQueryTags,
  facetOf,
  resetTagOverridesForTests,
} from '../tag-registry.js'
import { SETTINGS_SPEC } from '../../ui/shell.js'

/* ─────────────────────────────── 公共夹具 ─────────────────────────────── */

const AGENT = { agent: { id: 'whitebox-0250-r2' } }
const tempDirs = []

function tempDir(prefix = 'engram-iter0250-r2-') {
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

/** 当前 usage 行的 tagRankApplied；没有就返回 undefined，便于整对象 deepEqual。 */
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

function storeRow(id, action, context, intent = '随便聊聊天气') {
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

const THRESHOLDS = { samples: 20, overlap: 0.6, coverage: 0.8 }
const ZERO_COVERAGE = { visible: 0, objectAction: 0, noTags: 0, ratio: null }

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

/* ═════════ 1. explicit 三态 merged：有合法 / 为空 / 全非法 / 前 8 全非法 ═════════ */

// R3 修复后同步（0.25.0）：契约改为「显式 context 给了就只用显式（含 []/全非法），没给才用自动标签」，
// 且先滤空值再截 8。以下断言按最终契约重写，测点（三态 + 第 9 项边界）全部保留。
test('1) explicit 三态 merged：合法=explicit 数、[]=已给但空（0）、null/未给=自动数、全非法=0；先滤后截保住第 9 个合法标签', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('ex_seed', '甲做法', ['PPT'])])

  const run = (context) => {
    recallOf(dataDir, { tagRank: 'shadow' }).execute(
      { intent: 'DSH插件 提交 研学课', context, limit: 1 },
      AGENT,
    )
    return lastApplied(dataDir)
  }
  const autoTags = ['提交', '研学课', 'DSH插件']

  // ① 有合法显式：merged=explicit=2，不再叠加自动标签。
  const valid = run(['PPT', '提交'])
  assert.deepEqual(valid, { mode: 'shadow', queryTags: autoTags, explicit: 2, merged: 2 })

  // ② 显式给了空数组：按「已给显式」处理，merged=0，不回落自动标签。
  //    只有 null/未给才算「没给显式」，才用自动标签。
  assert.deepEqual(run([]), { mode: 'shadow', queryTags: autoTags, explicit: 0, merged: 0 },
    '显式=[] 表示调用方明确给了空上下文，不应回落自动标签')
  assert.deepEqual(run(null), { mode: 'shadow', queryTags: autoTags, explicit: 0, merged: 3 },
    '显式=null 视为没给，才回落自动标签')

  // ③ 显式全是非法标签：归一后为空，但仍是「给了显式」→ merged=0，不回落自动标签。
  const allInvalid = ['', '   ', 'x'.repeat(40), null, undefined, '[object Object]']
  assert.deepEqual(normalizeContext(allInvalid), [], '前提：这组显式归一后应为空')
  assert.deepEqual(run(allInvalid), { mode: 'shadow', queryTags: autoTags, explicit: 0, merged: 0 })

  // ④ 先滤空值再截 8：前 8 项全非法时，第 9 项合法标签 PPT 进入 explicit/merged。
  const garbageFront = [null, null, null, null, null, null, null, null, 'PPT']
  assert.deepEqual(normalizeContext(garbageFront), ['PPT'], '前提：全量归一能拿到 PPT')
  assert.deepEqual(run(garbageFront), { mode: 'shadow', queryTags: autoTags, explicit: 1, merged: 1 },
    '先滤后截：非法项被滤掉后 PPT 仍在前 8 个有效项内，不应被切掉')
})

/* ═════════ 2. explicit 三态在 on 档的实际分母（不是只看落盘计数） ═════════ */

// R3 修复后同步（0.25.0）：全非法显式不再回落自动标签；on 档以 merged 为准，merged=0 就是空上下文。
test('2) on 档分母证据：合法显式按显式数算；全非法显式=空上下文（不回落自动标签，候选无 contextMatch）', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [
    storeRow('ex_ppt', '甲做法', ['PPT', '版式'], 'DSH插件 提交 研学课'),
    storeRow('ex_auto', '乙做法', ['提交', '研学课', 'DSH插件'], 'DSH插件 提交 研学课'),
  ])

  // 合法显式 ['版式','Word']：分母 2 → 只命中版式的行 1/2；自动标签行 0/2。
  const valid = recallOf(dataDir, { tagRank: 'on' }).execute(
    { intent: 'DSH插件 提交 研学课', context: ['版式', 'Word'], limit: 5 },
    AGENT,
  )
  assert.equal(lastApplied(dataDir), undefined, 'on 档不写 tagRankApplied')
  const validById = candidatesById(valid)
  assert.equal(validById.get('ex_ppt').contextMatch, 0.5, '显式 2 个命中 1 个 → 1/2')
  assert.equal(validById.get('ex_auto').contextMatch, 0, '自动标签不参与显式分母')

  // 全非法显式：归一后为空，但「给了显式」→ merged=0，on 档实际上下文为空，不回落自动标签。
  // 因此自动标签行不再满命中（3/3），两边都不产生 contextMatch。
  const invalid = recallOf(dataDir, { tagRank: 'on' }).execute(
    { intent: 'DSH插件 提交 研学课', context: ['', '   ', 'x'.repeat(40)], limit: 5 },
    AGENT,
  )
  const invalidById = candidatesById(invalid)
  assert.equal(invalidById.get('ex_auto').contextMatch, undefined, '全非法显式不回落自动标签，不该有 contextMatch')
  assert.equal(invalidById.get('ex_ppt').contextMatch, undefined, '空上下文下显式内容不参与分母')

  // shadow 落盘与 on 的实际口径一致：explicit=0、merged=0（给了显式但清洗后为空）。
  recallOf(dataDir, { tagRank: 'shadow' }).execute(
    { intent: 'DSH插件 提交 研学课', context: ['', '   ', 'x'.repeat(40)], limit: 2 },
    AGENT,
  )
  assert.deepEqual(lastApplied(dataDir), {
    mode: 'shadow',
    queryTags: ['提交', '研学课', 'DSH插件'],
    explicit: 0,
    merged: 0,
  })
})

/* ═════════ 3. 显式 8 上限的两条路径：合法超长被截；前 8 非法时 on 档绕过上限 ═════════ */

// R3 修复后同步（0.25.0）：先滤后截 + on 档一律以 merged 为准，不再从原始 context 捡回被切项。
test('3) 显式 10 个合法标签只取前 8；前 8 全非法时第 9 项 PPT 先滤后截保留，on/shadow 口径一致', () => {
  // ① 10 个合法对象标签 → explicit=8，第 9/10 个不参与 contextMatch。
  const cappedDir = tempDir()
  const tenTags = ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式', '插页', 'DSH插件']
  writeLegacyStore(cappedDir, [
    storeRow('ex_first8', '甲做法', ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式']),
    storeRow('ex_ninth', '乙做法', ['插页']),
    storeRow('ex_tenth', '丙做法', ['DSH插件']),
  ])
  const capped = recallOf(cappedDir, { tagRank: 'on' }).execute(
    { intent: '随便聊聊天气', context: tenTags, limit: 5 },
    AGENT,
  )
  const cappedById = candidatesById(capped)
  assert.equal(cappedById.get('ex_first8').contextMatch, 1, '前 8 个显式全命中 → 8/8')
  assert.equal(cappedById.get('ex_ninth').contextMatch, 0, '第 9 个被切掉 → 0/8')
  assert.equal(cappedById.get('ex_tenth').contextMatch, 0, '第 10 个被切掉 → 0/8')
  recallOf(cappedDir, { tagRank: 'shadow' }).execute(
    { intent: '随便聊聊天气', context: tenTags, limit: 1 },
    AGENT,
  )
  assert.deepEqual(lastApplied(cappedDir), { mode: 'shadow', queryTags: [], explicit: 8, merged: 8 })

  // ② 前 8 项全非法 + 第 9 项 PPT：先滤空值再截 8 → explicit=1/merged=1，
  //    on 档以 merged 为准，PPT 实际生效且与 usage 口径一致。
  const bypassDir = tempDir()
  const garbageFront = [null, null, null, null, null, null, null, null, 'PPT']
  writeLegacyStore(bypassDir, [
    storeRow('ex_ppt', '甲做法', ['PPT']),
    storeRow('ex_word', '乙做法', ['Word']),
  ])
  const bypass = recallOf(bypassDir, { tagRank: 'on' }).execute(
    { intent: '随便聊聊天气', context: garbageFront, limit: 5 },
    AGENT,
  )
  const bypassById = candidatesById(bypass)
  assert.equal(bypassById.get('ex_ppt').contextMatch, 1, '第 9 项 PPT 先滤后截后被保留并生效')
  assert.equal(bypassById.get('ex_word').contextMatch, 0)

  recallOf(bypassDir, { tagRank: 'shadow' }).execute(
    { intent: '随便聊聊天气', context: garbageFront, limit: 2 },
    AGENT,
  )
  assert.deepEqual(lastApplied(bypassDir), {
    mode: 'shadow',
    queryTags: [],
    explicit: 1,
    merged: 1,
  }, 'usage 与 on 档实际上下文一致：都只用了先滤后截保留的 [PPT]')
})

/* ═════════ 4. 对象面单独超限：8 个不截、9 个截掉第 9 个 ═════════ */

test('4) 对象面单独超限：8 个原样保留；9 个按词表顺序取前 8，第 9 个被切', () => {
  const dataDir = tempDir()
  const eight = ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式']
  const nine = [...eight, '插页']
  assert.equal(extractQueryTags(eight.join(' ')).object.length, 8)
  assert.equal(extractQueryTags(nine.join(' ')).object.length, 9)

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: eight.join(' '), limit: 1 }, AGENT)
  assert.deepEqual(lastApplied(dataDir).queryTags, eight, '正好 8 个不该被截')
  assert.equal(lastApplied(dataDir).merged, 8)

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: nine.join(' '), limit: 1 }, AGENT)
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, eight, '第 9 个对象标签插页应被切掉')
  assert.equal(applied.queryTags.includes('插页'), false)
  assert.equal(applied.merged, 8)
  for (const tag of applied.queryTags) assert.equal(facetOf(tag), 'object')
})

/* ═════════ 5. 主题面单独超限 ═════════ */

test('5) 主题面单独超限：词表顺序取前 8（到「技能」），第 9 个「沙箱」被切', () => {
  const dataDir = tempDir()
  const intent = '问答 社交 交易 研学课 思政 互动推演 史实核校 技能 沙箱'
  assert.equal(extractQueryTags(intent).topic.length, 9)
  assert.equal(extractQueryTags(intent).action.length, 0, '前提：意图里没有动作面词')

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 1 }, AGENT)
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, ['问答', '社交', '交易', '研学课', '思政', '互动推演', '史实核校', '技能'])
  assert.equal(applied.queryTags.includes('沙箱'), false)
  assert.equal(applied.merged, 8)
  for (const tag of applied.queryTags) assert.equal(facetOf(tag), 'topic')
})

/* ═════════ 6. 质量面单独超限 ═════════ */

test('6) 质量面单独超限：前 8 个质量标签保留（到「通过率」），第 9 个「第三态」被切', () => {
  const dataDir = tempDir()
  const intent = '假绿 负控 不可判定 独立性 指纹 截断 分母 通过率 第三态'
  assert.equal(extractQueryTags(intent).quality.length, 9)

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 1 }, AGENT)
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, ['假绿', '负控', '不可判定', '独立性', '指纹', '截断', '分母', '通过率'])
  assert.equal(applied.queryTags.includes('第三态'), false)
  assert.equal(applied.merged, 8)
  for (const tag of applied.queryTags) assert.equal(facetOf(tag), 'quality')
})

/* ═════════ 7. 动作面单独超限（附带一个主题标签被整体挤出） ═════════ */

test('7) 动作面 9 个占满 8 个名额：动作第 9 个「编写」与主题面「技能」一起被切，摊平结果全是动作', () => {
  const dataDir = tempDir()
  const intent = '提交 推送 校验 验收 恢复 分类 沉淀 注册 技能沉淀 编写'
  const extracted = extractQueryTags(intent)
  // 「技能沉淀」含「沉淀」，同面重叠词只留更具体的 → 动作剩 9 个；「技能」还带来一个主题标签。
  assert.equal(extracted.action.length, 9)
  assert.deepEqual(extracted.action, ['提交', '推送', '校验', '验收', '恢复', '分类', '注册', '技能沉淀', '编写'])
  assert.deepEqual(extracted.topic, ['技能'])

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 1 }, AGENT)
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, ['提交', '推送', '校验', '验收', '恢复', '分类', '注册', '技能沉淀'])
  assert.equal(applied.queryTags.includes('编写'), false, '动作第 9 个被切')
  assert.equal(applied.queryTags.includes('技能'), false, '主题面在动作面之后，名额已满被整体切掉')
  for (const tag of applied.queryTags) assert.equal(facetOf(tag), 'action')
})

/* ═════════ 8. 混合超限 A：动作 2 + 主题 3 + 对象 3 正好占满 8，质量 2 被整体挤出 ═════════ */

test('8) 混合超限（动作2+主题3+对象3+质量2）：质量面整体被挤出，前 8 严格按面顺序', () => {
  const dataDir = tempDir()
  const intent = '提交 推送 研学课 思政 社交 PPT Word 课件 假绿 负控'
  const extracted = extractQueryTags(intent)
  assert.deepEqual(extracted.action, ['提交', '推送'])
  assert.deepEqual(extracted.topic, ['社交', '研学课', '思政'])
  assert.deepEqual(extracted.object, ['PPT', 'Word', '课件'])
  assert.deepEqual(extracted.quality, ['假绿', '负控'])

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 1 }, AGENT)
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, ['提交', '推送', '社交', '研学课', '思政', 'PPT', 'Word', '课件'])
  assert.equal(applied.queryTags.includes('假绿'), false)
  assert.equal(applied.queryTags.includes('负控'), false)
  assert.equal(new Set(applied.queryTags).size, 8, '摊平结果不应有重复')
  assert.deepEqual(
    applied.queryTags.map((tag) => facetOf(tag)),
    ['action', 'action', 'topic', 'topic', 'topic', 'object', 'object', 'object'],
  )
})

/* ═════════ 9. 混合超限 B：动作/主题/对象各 1 后，质量面吃剩余 5 个名额 ═════════ */

test('9) 混合超限（动作1+主题1+对象1+质量9）：质量面吃满剩余 5 个名额，只保留前 5 个质量标签', () => {
  const dataDir = tempDir()
  const intent = '提交 研学课 PPT 假绿 负控 不可判定 独立性 指纹 截断 分母 通过率 第三态'
  const extracted = extractQueryTags(intent)
  assert.equal(extracted.action.length, 1)
  assert.equal(extracted.topic.length, 1)
  assert.equal(extracted.object.length, 1)
  assert.equal(extracted.quality.length, 9)

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 1 }, AGENT)
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, ['提交', '研学课', 'PPT', '假绿', '负控', '不可判定', '独立性', '指纹'])
  for (const dropped of ['截断', '分母', '通过率', '第三态']) {
    assert.equal(applied.queryTags.includes(dropped), false, `质量面第 6+ 个应被切：${dropped}`)
  }
  assert.equal(applied.merged, 8)
  assert.equal(new Set(applied.queryTags).size, 8)
})

/* ═════════ 10. 三档对照：weak 且 topSimilarity<0.2，off/shadow 清空、on 保留 ═════════ */

test('10) weak 且 topSimilarity<0.2：off/shadow 清空候选，on 跳过清空保留候选；shadow 只多写 tagRankApplied', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])
  const intent = '天气 随便 聊 一下 建议 出行'
  const context = ['PPT']

  // 白盒前提：排序本身确实产出了 1 条 weak 候选（topSimilarity 在 [0.12, 0.2)）。
  const raw = rankExperiences(readStore(dataDir), intent, 3, { routing: 'off', recent: false, context, rankBlend: true })
  assert.equal(raw.candidates.length, 1)
  assert.equal(raw.weak, true)
  assert.equal(raw.candidates[0].evidence[0].id, 'ex_weather')
  assert.ok(raw.topSimilarity > 0.12 && raw.topSimilarity < 0.2, `topSimilarity=${raw.topSimilarity}`)

  const results = {}
  for (const mode of ['off', 'shadow', 'on']) {
    results[mode] = recallOf(dataDir, { tagRank: mode }).execute({ intent, context, limit: 3 }, AGENT)
  }

  assert.equal(results.off.candidates.length, 0, 'off 档 weak<0.2 应清空')
  assert.equal(results.shadow.candidates.length, 0, 'shadow 档 weak<0.2 也应清空')
  assert.equal(results.on.candidates.length, 1, 'on 档跳过清空，保留候选')
  assert.equal(results.on.candidates[0].evidence[0].id, 'ex_weather')
  assert.equal(results.on.candidates[0].contextMatch, 1, 'on 档显式 PPT 仍生效')
  assert.deepEqual(results.shadow.candidates, results.off.candidates, 'shadow 候选必须与 off 完全一致（这里都是 []）')
  for (const mode of ['off', 'shadow', 'on']) {
    assert.equal(results[mode].weak, true, `${mode} 的 weak 标记应保留`)
    assert.equal(results[mode].topSimilarity, raw.topSimilarity, `${mode} 的 topSimilarity 应一致`)
  }

  const rows = recallRows(dataDir)
  const shadowRows = rows.filter((row) => appliedOf(row) !== undefined)
  assert.equal(shadowRows.length, 1, '只有 shadow 档写了 tagRankApplied')
  assert.deepEqual(appliedOf(shadowRows[0]), { mode: 'shadow', queryTags: [], explicit: 1, merged: 1 },
    'shadow 档即使候选被清空也要落 tagRankApplied')
  const offRow = rows.find((row) => row && row.shadow === undefined)
  assert.ok(offRow, 'off/on 行不应有 shadow 字段')
})

/* ═════════ 10b. on 档在「标签层 0 贡献」时仍跳过 weak 清空 ═════════ */

// R3 修复后同步（0.25.0）：只有 on 且 merged 非空才跳过 weak 清空；merged=0 时与 off/shadow 同口径清空。
test('10b) on 档 mergedTags=0（意图无标签、无显式）不跳过 weak 清空：三档都清空，标签层没贡献就不保留噪声', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])
  const intent = '天气 随便 聊 一下 建议 出行'

  const raw = rankExperiences(readStore(dataDir), intent, 3, { routing: 'off', recent: false, rankBlend: true })
  assert.equal(raw.candidates.length, 1, '前提：排序池里有 1 条 weak 候选')
  assert.equal(raw.weak, true)
  assert.ok(raw.topSimilarity < 0.2, `topSimilarity=${raw.topSimilarity}`)

  const off = recallOf(dataDir, { tagRank: 'off' }).execute({ intent, limit: 3 }, AGENT)
  const shadow = recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 3 }, AGENT)
  const on = recallOf(dataDir, { tagRank: 'on' }).execute({ intent, limit: 3 }, AGENT)
  assert.equal(off.candidates.length, 0, 'off 档清空')
  assert.equal(shadow.candidates.length, 0, 'shadow 档清空')
  assert.equal(on.candidates.length, 0, 'on 档 mergedTags=0 时不跳过清空')
  assert.deepEqual(shadow.candidates, off.candidates)

  const shadowRows = recallRows(dataDir).filter((row) => appliedOf(row) !== undefined)
  assert.equal(shadowRows.length, 1)
  assert.deepEqual(appliedOf(shadowRows[0]), { mode: 'shadow', queryTags: [], explicit: 0, merged: 0 },
    '标签层这次没有贡献任何标签（merged=0），三档都按 weak 清空')
})

/* ═════════ 11. 三档对照边界：weak 但 0.2≤sim<0.4，三档都不清空 ═════════ */

test('11) 边界对照：weak=true 但 topSimilarity≥0.2（0.2~0.4）时，三档都不清空候选', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])
  const intent = '随便聊聊天气'
  const context = ['PPT']

  const raw = rankExperiences(readStore(dataDir), intent, 3, { routing: 'off', recent: false, context, rankBlend: true })
  assert.equal(raw.weak, true)
  assert.ok(raw.topSimilarity >= 0.2 && raw.topSimilarity < 0.4, `topSimilarity=${raw.topSimilarity}`)

  for (const mode of ['off', 'shadow', 'on']) {
    const out = recallOf(dataDir, { tagRank: mode }).execute({ intent, context, limit: 3 }, AGENT)
    assert.equal(out.candidates.length, 1, `${mode}：weak 但 sim≥0.2 不该清空`)
    assert.equal(out.candidates[0].evidence[0].id, 'ex_weather')
  }
  const shadowRows = recallRows(dataDir).filter((row) => appliedOf(row) !== undefined)
  assert.equal(shadowRows.length, 1)
  assert.deepEqual(appliedOf(shadowRows[0]), { mode: 'shadow', queryTags: [], explicit: 1, merged: 1 })
})

/* ═════════ 12. 三档对照对照：weak=false 时三档都保留，且不写 topSimilarity ═════════ */

test('12) 对照：weak=false 时三档都保留候选，回执不带 weak/topSimilarity', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('ex_weather', '记一下', ['PPT'], '天气记录')])
  const intent = '天气记录 记一下'
  const context = ['PPT']

  const raw = rankExperiences(readStore(dataDir), intent, 3, { routing: 'off', recent: false, context, rankBlend: true })
  assert.equal(raw.candidates.length, 1)
  assert.notEqual(raw.weak, true)

  for (const mode of ['off', 'shadow', 'on']) {
    const out = recallOf(dataDir, { tagRank: mode }).execute({ intent, context, limit: 3 }, AGENT)
    assert.equal(out.candidates.length, 1, `${mode}：weak=false 不该清空`)
    assert.equal(out.weak, undefined, `${mode}：回执不该带 weak`)
    assert.equal(out.topSimilarity, undefined, `${mode}：回执不该带 topSimilarity`)
  }
})

/* ═════════ 13. shadowReport 四组字段组合 ═════════ */

test('13) shadowReport 字段组合：仅 overlap / 仅 tagRankApplied / 两者都有 / 两者都无；中位数为 0 时 ratio=0', () => {
  const threshold = { ...THRESHOLDS }
  const emptyCoverage = { ...ZERO_COVERAGE }

  // A. 有 overlap，无 tagRankApplied
  const a = tempDir()
  writeUsage(a, [
    { tool: 'engram_recall', shadow: { overlapAt5: 1 } },
    { tool: 'engram_recall', shadow: { overlapAt5: 3 } },
  ])
  assert.deepEqual(shadowReport(a), {
    samples: 2,
    overlapMedian: 2,
    overlapRatio: 0.4,
    tagRankSamples: 0,
    // R4 修复后同步（0.25.0）：1/3 都 >0 → 命中率 1；没有 tagRank 样本 → 可用率 null。
    tagHitRate: 1,
    tagReadyRate: null,
    coverage: { ...emptyCoverage },
    thresholds: { ...threshold },
  })

  // B. 有 tagRankApplied，无 overlap
  const b = tempDir()
  writeUsage(b, [{ tool: 'engram_recall', shadow: { tagRankApplied: { mode: 'shadow', queryTags: ['PPT'], explicit: 0, merged: 1 } } }])
  assert.deepEqual(shadowReport(b), {
    samples: 0,
    overlapMedian: null,
    overlapRatio: null,
    tagRankSamples: 1,
    // R4 修复后同步（0.25.0）：没有 overlap 样本 → 命中率 null；这条 queryTags=['PPT'] 非空 → 可用率 1。
    tagHitRate: null,
    tagReadyRate: 1,
    coverage: { ...emptyCoverage },
    thresholds: { ...threshold },
  })

  // C. 两者都有：各自独立计数，median/ratio 只由 overlapAt5 决定
  const c = tempDir()
  writeUsage(c, [
    { tool: 'engram_recall', shadow: { overlapAt5: 0, tagRankApplied: { mode: 'shadow', queryTags: ['PPT'], explicit: 0, merged: 1 } } },
    { tool: 'engram_recall', shadow: { overlapAt5: 2, tagRankApplied: { mode: 'shadow', queryTags: [], explicit: 1, merged: 1 } } },
  ])
  assert.deepEqual(shadowReport(c), {
    samples: 2,
    overlapMedian: 1,
    overlapRatio: 0.2,
    tagRankSamples: 2,
    // R4 修复后同步（0.25.0）：0 与 2 → 命中率 1/2；两条里只有 queryTags=['PPT'] 那条可用 → 1/2。
    tagHitRate: 0.5,
    tagReadyRate: 0.5,
    coverage: { ...emptyCoverage },
    thresholds: { ...threshold },
  })

  // D. 两者都无：shadow 是对象但没有这两个字段
  const d = tempDir()
  writeUsage(d, [
    { tool: 'engram_recall', shadow: {} },
    { tool: 'engram_recall', shadow: { tagTop: ['ex_a'], typeTop: [] } },
  ])
  assert.deepEqual(shadowReport(d), {
    samples: 0,
    overlapMedian: null,
    overlapRatio: null,
    tagRankSamples: 0,
    // R4 修复后同步（0.25.0）：两个分母都是 0，两个比率都是 null（不是 0）。
    tagHitRate: null,
    tagReadyRate: null,
    coverage: { ...emptyCoverage },
    thresholds: { ...threshold },
  })

  // E. 中位数是 0 时，overlapRatio 必须是 0（不是 null）；0 与「无样本」要能区分。
  const e = tempDir()
  writeUsage(e, [{ tool: 'engram_recall', shadow: { overlapAt5: 0 } }])
  const zero = shadowReport(e)
  assert.equal(zero.samples, 1)
  assert.equal(zero.overlapMedian, 0)
  assert.equal(zero.overlapRatio, 0)
  assert.equal(zero.tagRankSamples, 0)
  // 正常目录不应出现 noDataDir / storeError 占位字段。
  for (const report of [shadowReport(a), shadowReport(b), shadowReport(c), shadowReport(d), zero]) {
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'noDataDir'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(report, 'storeError'), false)
  }
})

/* ═════════ 14. shadowReport 组合与 coverage 正交：usage 组合不影响库覆盖率 ═════════ */

test('14) shadowReport 组合与 coverage 正交：两者都有的 usage + 库覆盖率各自按自己的数据算', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [
    storeRow('r_full', '甲做法', ['PPT', '提交']),
    storeRow('r_empty', '乙做法', []),
  ])
  writeUsage(dataDir, [
    { tool: 'engram_recall', shadow: { overlapAt5: 1, tagRankApplied: { mode: 'shadow', queryTags: ['PPT'], explicit: 0, merged: 1 } } },
    { tool: 'engram_recall', shadow: { overlapAt5: 3, tagRankApplied: { mode: 'shadow', queryTags: [], explicit: 1, merged: 1 } } },
  ])
  assert.deepEqual(shadowReport(dataDir), {
    samples: 2,
    overlapMedian: 2,
    overlapRatio: 0.4,
    tagRankSamples: 2,
    // R4 修复后同步（0.25.0）：1/3 都 >0 → 命中率 1；两条里只有 queryTags=['PPT'] 那条可用 → 可用率 0.5。
    tagHitRate: 1,
    tagReadyRate: 0.5,
    coverage: { visible: 2, objectAction: 1, noTags: 1, ratio: 0.5 },
    thresholds: { ...THRESHOLDS },
  })
})

/* ═════════ 15. settings 与 SETTINGS_SPEC 同源一致性（值集合 / 标签齐全 / 默认值） ═════════ */

test('15) settings 同源：SETTINGS_SPEC.tagRank 的 values 与 ENGINE 默认一致（默认值在枚举里且排第一），labels 覆盖全部值', () => {
  const tagRankFields = SETTINGS_SPEC.config.filter((field) => field.key === 'tagRank')
  assert.equal(tagRankFields.length, 1, 'SETTINGS_SPEC.config 里 tagRank 只能出现一次')
  const field = tagRankFields[0]
  assert.equal(field.type, 'enum')
  assert.deepEqual(field.values, ['shadow', 'on', 'off'])

  // 默认值：内核缺省必须落在枚举值集合里，且是枚举第一项（设置页「默认」项即第一项的约定）。
  assert.equal(Object.isFrozen(ENGINE_CONFIG_DEFAULTS), true, 'ENGINE_CONFIG_DEFAULTS 应冻结')
  assert.equal(ENGINE_CONFIG_DEFAULTS.tagRank, 'shadow')
  assert.ok(field.values.includes(ENGINE_CONFIG_DEFAULTS.tagRank), '内核默认值必须出现在 SETTINGS_SPEC.values 里')
  assert.equal(field.values[0], ENGINE_CONFIG_DEFAULTS.tagRank, '枚举第一项应与内核默认值同源')

  // labels 齐全：每个枚举值都有非空中文标签。
  const labels = field.labels
  assert.ok(labels && typeof labels === 'object', 'tagRank 缺 labels')
  assert.deepEqual(Object.keys(labels).sort(), ['off', 'on', 'shadow'])
  for (const value of field.values) {
    assert.equal(typeof labels[value], 'string', `label 缺失：${value}`)
    assert.ok(labels[value].trim().length > 0, `label 为空：${value}`)
  }
  assert.match(String(field.hint || ''), /默认\s*shadow/u, 'hint 应写明默认 shadow')
  // 若未来补了机器可读 default，必须与内核默认一致；当前允许没有（只靠 hint + values[0]）。
  if (field.default !== undefined) assert.equal(field.default, ENGINE_CONFIG_DEFAULTS.tagRank)

  // 设置项通用不变量：key 不重复；枚举值非空且不重复；有 labels 就必须覆盖全部值（不漏不多）。
  const keys = SETTINGS_SPEC.config.map((item) => item.key)
  assert.equal(new Set(keys).size, keys.length, 'SETTINGS_SPEC.config 存在重复 key')
  for (const item of SETTINGS_SPEC.config.filter((entry) => entry.type === 'enum')) {
    assert.ok(Array.isArray(item.values) && item.values.length > 0, `${item.key} 的枚举值缺失`)
    assert.equal(new Set(item.values).size, item.values.length, `${item.key} 的枚举值有重复`)
    if (item.labels !== undefined) {
      assert.deepEqual(Object.keys(item.labels).sort(), [...item.values].sort(), `${item.key} 的 labels 与 values 不对齐`)
    }
  }
})

/* ═════════ 16. 默认值传播链：设置页 > 插件行 > 内核缺省；tools 缺省回落与内核缺省同值 ═════════ */

test('16) 默认值传播链：createConfigView 设置页 > 插件行 > ENGINE 缺省；tools 不传 tagRank 时回落值与 ENGINE 缺省一致', () => {
  const home = tempDir('engram-iter0250-r2-home-')
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    assert.equal(readEngineConfig().tagRank, ENGINE_CONFIG_DEFAULTS.tagRank, '没存过时应读到 ENGINE 缺省')

    const view = createConfigView({ tagRank: 'on' })
    assert.equal(view.tagRank, 'on', '设置页没存过时，插件行配置生效')

    writeEngineConfig({ tagRank: 'off' })
    assert.equal(view.tagRank, 'off', '设置页保存值优先于插件行')
    assert.equal(readEngineConfig().tagRank, 'off')

    writeEngineConfig({ tagRank: null })
    assert.equal(view.tagRank, 'on', '删掉设置页值后回落到插件行')
    assert.equal(createConfigView({}).tagRank, ENGINE_CONFIG_DEFAULTS.tagRank, '插件行也没写时用 ENGINE 缺省')

    // settings 层不做枚举校验（校验在 UI sanitizeSettings / tools 的回落分支）——锁现状。
    writeEngineConfig({ tagRank: 'ON' })
    assert.equal(readEngineConfig().tagRank, 'ON')
    assert.equal(view.tagRank, 'ON')
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }

  // tools 缺省回落：plugin 配置没写 tagRank 时，行为模式必须等于 ENGINE 缺省所表达的模式。
  const dataDir = tempDir()
  const out = recallOf(dataDir, {}).execute({ intent: 'DSH插件 提交', limit: 1 }, AGENT)
  assert.ok(Array.isArray(out.candidates))
  const applied = lastApplied(dataDir)
  const expectedMode = ENGINE_CONFIG_DEFAULTS.tagRank === 'shadow' ? 'shadow' : 'none'
  const actualMode = applied === undefined ? 'none' : applied.mode
  assert.equal(actualMode, expectedMode,
    `tools 缺省回落=${actualMode}，ENGINE 缺省=${ENGINE_CONFIG_DEFAULTS.tagRank}（同源要求两者表达同一模式）`)
})
