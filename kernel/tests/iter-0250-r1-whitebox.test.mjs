/**
 * 0.25.0（commit d83a1cb）第 1 轮 · 白盒测试（只测不改；临时目录全部落在 os.tmpdir()）
 *
 * 被测变更：
 *  - kernel/tools.js：`engram_recall` 前的 tagRank 三档（shadow 默认 / on / off；coldMode 恒 off），
 *    以及 `flattenQueryTags` / `normalizeContext` 合并路径；
 *  - kernel/settings.js：ENGINE_CONFIG_DEFAULTS.tagRank = 'shadow'；
 *  - kernel/tag-rank.js：shadowReport(dataDir) 的样本、中位数、tagRank 计数、覆盖率；
 *  - kernel/tag-registry.js：ensureTagOverrides 的坏文件/缓存/覆盖语义（engram_recall 调用的依赖）。
 *
 * 与已有测试的分工：
 *  - tag-rank-0250.test.mjs 是功能单测（三档不抛错、shadow 有落盘）；
 *  - 本文件按白盒分支/边界走：精确断言 queryTags 的面顺序与上限、显式在前/去重/截断、
 *    on 档 contextMatch 的分母、三档与非法值矩阵、cold 恒 off、intent 空/超长、
 *    ensureTagOverrides 的读坏与覆盖优先级、shadowReport 的奇偶中位数与各覆盖率分支。
 *
 * 缺陷以「锁定当前行为」的 characterization 用例记录（不制造失败），详见交付报告的 defects[]。
 *
 * Run: node --test kernel/tests/iter-0250-r1-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS, readEngineConfig, writeEngineConfig } from '../settings.js'
import { readUsage } from '../store.js'
import { shadowReport } from '../tag-rank.js'
import {
  ensureTagOverrides,
  extractQueryTags,
  facetOf,
  registrySnapshot,
  resetTagOverridesForTests,
} from '../tag-registry.js'

/* ─────────────────────────────── 公共夹具 ─────────────────────────────── */

const AGENT = { agent: { id: 'whitebox-0250' } }
const tempDirs = []

function tempDir(prefix = 'engram-iter0250-wb-') {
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

/** 只看 engram_recall 的 usage 行，避免 engram_record 的行干扰「最后一行」。 */
function recallUsage(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && row.tool === 'engram_recall')
}

function lastRecallUsage(dataDir) {
  return recallUsage(dataDir).pop()
}

function tagRankAppliedOf(row) {
  return row && row.shadow && typeof row.shadow === 'object' ? row.shadow.tagRankApplied : undefined
}

/** 写 usage.jsonl（对象自动 JSON 化，字符串按原始行写入，便于塞坏行）。 */
function writeUsage(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  const text = rows.map((row) => (typeof row === 'string' ? row : JSON.stringify(row))).join('\n')
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), `${text}\n`, 'utf8')
}

/** 写旧单文件库（exp-lib.json），用于精确控制 context / 墓碑字段。 */
function writeLegacyStore(dataDir, rows) {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_dev', name: '开发', description: '' }],
    experiences: rows,
  }), 'utf8')
}

function storeRow(id, action, context, intent = 'DSH插件 提交') {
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

const emptyFacets = { action: [], topic: [], quality: [] }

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

/* ─────────────── 1. shadow：queryTags 的面顺序、explicit/merged 精确 ─────────────── */

test('1) shadow：queryTags 按 动作→主题→质量 摊平，explicit=0 时 merged 等于自动标签数', () => {
  const dataDir = tempDir()
  const out = recallOf(dataDir, { tagRank: 'shadow' }).execute(
    { intent: '修 DSH插件 的 提交 校验，研学课 避免假绿', limit: 2 },
    AGENT,
  )
  assert.ok(Array.isArray(out.candidates))
  assert.equal(out.candidates.length, 0, '空库应返回空候选')

  const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
  assert.ok(applied, `shadow 没落 tagRankApplied：${JSON.stringify(lastRecallUsage(dataDir))}`)
  assert.deepEqual(applied, {
    mode: 'shadow',
    // extractQueryTags 给出 action:[提交,校验]、topic:[研学课]、quality:[假绿]（0.37：object 面已删，
    // 「DSH插件」不再是登记标签），flattenQueryTags 再按排序权重（动作 → 主题 → 质量）摊平。
    // 顺序是白盒契约，不能用 includes 代替。
    queryTags: ['提交', '校验', '研学课', '假绿'],
    action: 2,
    explicit: 0,
    merged: 4,
  })
})

/* ─────────────── 1b. 无标签意图：空 queryTags 的 shadow 结构 ─────────────── */

test('1b) 非空但无标签的意图：shadow 写空 queryTags/explicit=0/merged=0；on 因 merged=0 不产生 contextMatch', () => {
  const dataDir = tempDir()
  writeLegacyStore(dataDir, [storeRow('ex_weather', '看天气', ['PPT'], '随便聊聊天气')])

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: '随便聊聊天气', limit: 3 }, AGENT)
  assert.deepEqual(tagRankAppliedOf(lastRecallUsage(dataDir)), {
    mode: 'shadow',
    queryTags: [],
    action: 0,
    explicit: 0,
    merged: 0,
  })

  // explicit 归一后也是空：on 档 mergedTags.length === 0，应保留 rankContext 原值，不额外制造 contextMatch。
  const on = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: '随便聊聊天气', context: [''], limit: 3 }, AGENT)
  assert.ok(Array.isArray(on.candidates))
  for (const candidate of on.candidates) {
    assert.equal(candidate.contextMatch, undefined, 'merged=0 时不该有 contextMatch')
  }
})

/* ─────────────── 2. shadow：自动标签在动作面优先下截到 8（边界） ─────────────── */

test('2) shadow：自动标签按动作面在前截到 8，动作/主题面先保、质量面在标签丰富意图里被截掉', () => {
  const dataDir = tempDir()
  const intent = [
    'DSH插件', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式', '插页',
    '提交', '推送', '校验', '验收', '恢复', '分类', '沉淀', '注册', '编写',
    '研学课', '思政', '互动推演', '史实核校', '假绿', '负控', '不可判定', '独立性', '指纹', '截断',
  ].join(' ')
  const extracted = extractQueryTags(intent)
  // 0.37：PPT/Word/PPT 等产物词不再登记成标签，只剩动作 9 个、主题 4 个、质量 6 个。
  assert.equal(extracted.action.length, 9, '前提：动作面命中 9 个标签')
  assert.equal(extracted.topic.length, 4, '前提：主题面命中 4 个标签')
  assert.equal('object' in extracted, false, 'object 面已删除')

  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 2 }, AGENT)
  const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
  assert.ok(applied)
  // 修复后：flattenQueryTags 按 动作 → 主题 → 质量 摊平，再在合面之后 slice(0, 8)。
  // 动作面 9 个占满 8 个名额（「编写」是动作面第 9 个），主题/质量面整体被截掉。
  assert.deepEqual(applied.queryTags, ['提交', '推送', '校验', '验收', '恢复', '分类', '沉淀', '注册'])
  assert.equal(applied.action, 9)
  assert.equal(applied.merged, 8)
  for (const tag of applied.queryTags) {
    assert.equal(facetOf(tag), 'action', `截断后应只剩动作面标签，实际 ${tag} 的面是 ${facetOf(tag)}`)
  }
  for (const dropped of ['编写', '研学课', '假绿']) {
    assert.equal(applied.queryTags.includes(dropped), false, `不该出现被截掉的 ${dropped}`)
  }
})

/* ─────────────── 3. shadow：显式 context 的去重与别名归一 ─────────────── */

test('3) shadow：显式 context 先归一（别名/大小写/重复项）；显式存在时 merged=explicit，不再合并自动标签', () => {
  const dataDir = tempDir()
  recallOf(dataDir, { tagRank: 'shadow' }).execute(
    {
      intent: '提交 校验',
      // 期望归一：commit → 提交；研学课程 → 研学课；两个「提交」/「假绿」各合成一个。
      context: ['commit', '提交', '研学课程', '假绿', '假绿'],
      limit: 2,
    },
    AGENT,
  )
  const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
  assert.ok(applied)
  assert.equal(applied.explicit, 3, `显式标签应先归一：${JSON.stringify(applied)}`)
  // 自动标签只用于观测（queryTags 仍是 动作→主题 的摊平顺序）；显式存在时 merged=explicit=3，
  // 不再叠加自动标签（旧行为是合并后去重）。
  assert.deepEqual(applied.queryTags, ['提交', '校验'])
  assert.equal(applied.action, 2)
  assert.equal(applied.merged, applied.explicit, '显式存在时 merged 应等于 explicit，不再与自动标签合并')
})

/* ─────────────── 4. on：显式在前 + 8 个上限（自动标签被挤掉） ─────────────── */

test('4) on：显式 context 填满 8 个时，自动标签被 normalizeContext 截掉（显式在前的可观测证据）', () => {
  const dataDir = tempDir()
  // 0.37：对象面已删除，改用 8 个登记在册的动作/主题标签填满显式名额。
  const explicit = ['推送', '验收', '恢复', '分类', '沉淀', '注册', '编写', '研学课']
  writeLegacyStore(dataDir, [
    storeRow('ex_explicit', '甲做法', explicit, '提交并校验'),
    storeRow('ex_auto', '乙做法', ['提交', '校验'], '提交并校验'),
  ])

  // shadow 先记录计数：explicit=8、auto=2、merged=8（显式已满 8 个，自动标签不参与排序）。
  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: '提交并校验', context: explicit, limit: 5 }, AGENT)
  const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
  assert.ok(applied)
  assert.equal(applied.explicit, 8)
  assert.equal(applied.merged, 8)
  assert.deepEqual(applied.queryTags, ['提交', '校验'])
  assert.equal(applied.action, 2)

  // on 档真正把 merged 交给排序：显式存在时分母就是显式 8 个，显式命中行 contextMatch=1（8/8），
  // 自动标签行=0（0/8）。若自动标签仍被合并进来，分母会膨胀，两条都不会是 1/0。
  const on = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: '提交并校验', context: explicit, limit: 5 }, AGENT)
  const byId = new Map()
  for (const candidate of on.candidates) {
    for (const evidence of candidate.evidence || []) byId.set(evidence.id, candidate)
  }
  assert.ok(byId.has('ex_explicit') && byId.has('ex_auto'), '两条夹具都应进候选')
  assert.equal(byId.get('ex_explicit').contextMatch, 1, '显式 8 个标签全命中 → contextMatch=1')
  assert.equal(byId.get('ex_auto').contextMatch, 0, '自动标签被截掉 → contextMatch=0')
  assert.equal((on.candidates[0].evidence[0] || {}).id, 'ex_explicit', '显式命中行应排首位')
})

/* ─────────────── 5. on：合并后 queryContext 分母（显式 + 自动） ─────────────── */

test('5) on：显式 context 存在时分母=显式标签数（不并入自动标签）；不给显式才用自动标签', () => {
  const dataDir = tempDir()
  // 同样的意图与两条夹具：A 只命中显式标签，B 命中两个自动标签。
  writeLegacyStore(dataDir, [
    storeRow('ex_a', '甲做法', ['校验']),
    storeRow('ex_b', '乙做法', ['研学课', '提交']),
  ])
  const explicit = ['校验']

  // off：不抽自动标签，queryContext 只来自显式 context → A=1、B=0，且没有 shadow 记录。
  const off = recallOf(dataDir, { tagRank: 'off' }).execute({ intent: '提交 校验', context: explicit, limit: 5 }, AGENT)
  assert.equal(off.candidates[0].evidence[0].id, 'ex_a', 'off 档应让显式命中行在前')
  assert.equal(off.candidates[0].contextMatch, 1)
  assert.equal(tagRankAppliedOf(lastRecallUsage(dataDir)), undefined)

  // shadow：候选与 off 完全一致，只多写 tagRankApplied。
  const shadow = recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: '提交 校验', context: explicit, limit: 5 }, AGENT)
  assert.deepEqual(shadow.candidates, off.candidates, 'shadow 不得改变候选')
  const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
  // R1 缺陷修复后同步（0.25.0）：显式存在时 merged=explicit（旧行为是 1 显式 + 2 自动 = 3）。
  assert.deepEqual(applied, {
    mode: 'shadow',
    queryTags: ['提交', '校验'],
    action: 2,
    explicit: 1,
    merged: 1,
  })

  // on：显式存在时 queryContext 只剩 [校验]（长度 1）→ A=1/1、B=0，A 仍在前。
  const on = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: '提交 校验', context: explicit, limit: 5 }, AGENT)
  assert.equal(on.candidates[0].evidence[0].id, 'ex_a', 'on 档显式命中行仍应在首位')
  const byId = new Map()
  for (const candidate of on.candidates) {
    for (const evidence of candidate.evidence || []) byId.set(evidence.id, candidate)
  }
  assert.equal(byId.get('ex_a').contextMatch, 1, '1/1：显式标签全命中')
  assert.equal(byId.get('ex_b').contextMatch, 0, '0/1：自动标签不参与 on 档分母')

  // on 且不给显式 context：queryContext 只有 auto 两个 → B 排首位（自动标签生效）。
  const onAutoOnly = recallOf(dataDir, { tagRank: 'on' }).execute({ intent: '提交 校验', limit: 5 }, AGENT)
  assert.equal(onAutoOnly.candidates[0].evidence[0].id, 'ex_b', '仅自动标签时 B 也应在首位')
  // on 无显式 context 走 tagBonusOnly（只按 tagScore 加分），不写 contextMatch。
  assert.equal(onAutoOnly.candidates[0].contextMatch, undefined, '自动标签走软优先，不占用 contextMatch')
})

/* ─────────────── 6. 三档 + 非法值矩阵 ─────────────── */

test('6) tagRank 档位矩阵：只有小写 on/off 生效，其余（缺省/空串/大写/数字/布尔）一律回落 shadow', () => {
  const cases = [
    { config: {}, expected: 'shadow', label: '缺省(undefined)' },
    { config: { tagRank: undefined }, expected: 'shadow', label: '显式 undefined' },
    { config: { tagRank: '' }, expected: 'shadow', label: '空串' },
    { config: { tagRank: 'ON' }, expected: 'shadow', label: '大写 ON' },
    { config: { tagRank: 'Shadow' }, expected: 'shadow', label: '首字母大写 Shadow' },
    { config: { tagRank: 123 }, expected: 'shadow', label: '数字 123' },
    { config: { tagRank: true }, expected: 'shadow', label: '布尔 true' },
    { config: { tagRank: 'shadow' }, expected: 'shadow', label: '显式 shadow' },
    { config: { tagRank: 'off' }, expected: 'none', label: '显式 off' },
    { config: { tagRank: 'on' }, expected: 'none', label: '显式 on（on 不写影子记录）' },
  ]
  const observed = []
  for (const item of cases) {
    const dataDir = tempDir('engram-iter0250-wb-cfg-')
    recallOf(dataDir, item.config).execute({ intent: 'DSH插件 提交', limit: 2 }, AGENT)
    const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
    const mode = applied === undefined ? 'none' : applied.mode
    assert.equal(mode, item.expected, `${item.label}：期望 ${item.expected}，实际 ${mode}`)
    if (applied !== undefined) {
      // R1 缺陷修复后同步（0.25.0）：摊平顺序为 动作 → 主题 → 质量；0.37 去掉 object 面。
      assert.deepEqual(applied.queryTags, ['提交'], `${item.label}：抽词结果不该变`)
      assert.equal(applied.action, 1)
    }
    observed.push({ label: item.label, mode })
  }
  assert.equal(observed.length, cases.length)
})

/* ─────────────── 7. coldMode 恒 off ─────────────── */

test('7) coldMode 恒 off：tagRank=on/shadow/off/缺省 都不抽自动标签、不写 tagRankApplied', () => {
  const cases = [
    { tagRank: 'on', label: 'on' },
    { tagRank: 'shadow', label: 'shadow' },
    { tagRank: 'off', label: 'off' },
    { label: '缺省' },
  ]
  for (const item of cases) {
    const dataDir = tempDir('engram-iter0250-wb-cold-')
    const out = recallOf(dataDir, item.tagRank === undefined ? {} : { tagRank: item.tagRank }).execute(
      { intent: 'DSH插件 提交', context: ['校验'], cold: true, limit: 3 },
      AGENT,
    )
    assert.equal(out.cold, true, `${item.label}：cold 回执应带 cold=true`)
    assert.match(String(out.note || ''), /冷档查询/u, `${item.label}：cold 说明缺失`)
    const row = lastRecallUsage(dataDir)
    assert.ok(row, `${item.label}：cold 召回没有落 usage`)
    assert.equal(row.cold, true)
    assert.equal(row.shadow === undefined || row.shadow.tagRankApplied === undefined, true,
      `${item.label}：cold 模式不该写 tagRankApplied：${JSON.stringify(row.shadow)}`)
  }
})

/* ─────────────── 8. intent 空/纯空白 ─────────────── */

test('8) intent 为空串/纯空白：engram_recall 明确报错、只落一条 ok:false 的 usage；extractQueryTags 返回三个空面', () => {
  for (const intent of ['', '   ', '\n\t  ', '\u3000']) {
    const dataDir = tempDir('engram-iter0250-wb-blank-')
    assert.throws(
      () => recallOf(dataDir).execute({ intent, limit: 2 }, AGENT),
      /需要 intent/u,
      `intent=${JSON.stringify(intent)} 应给出明确校验错误`,
    )
    // 工具面会把失败调用记一行 ok:false 的 usage（0.25.0 既有行为），但这里不该出现 tagRankApplied。
    const rows = readUsage(dataDir, 10)
    assert.equal(rows.length, 1, `intent=${JSON.stringify(intent)} 应只落一条失败 usage：${JSON.stringify(rows)}`)
    assert.equal(rows[0].ok, false)
    assert.match(String(rows[0].error || ''), /需要 intent/u)
    assert.equal(tagRankAppliedOf(rows[0]), undefined, '空意图不该写 tagRankApplied')
  }
  for (const value of ['', '   ', null, undefined]) {
    assert.deepEqual(extractQueryTags(value), emptyFacets, `extractQueryTags(${JSON.stringify(value)}) 应为空面`)
  }
})

/* ─────────────── 9. 超长 intent：抽词不受影响、usage 按 120 码点截断 ─────────────── */

test('9) 超长 intent（5000+ 字符）：抽词正确，usage.intent 截到 120 码点且 tagRankApplied 完整', () => {
  const dataDir = tempDir()
  const intent = `DSH插件 提交 ${'x'.repeat(5000)}`
  recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent, limit: 2 }, AGENT)
  const row = lastRecallUsage(dataDir)
  assert.ok(row)
  assert.equal(row.intent.length, 120, `usage.intent 应截到 120 码点，实际 ${row.intent.length}`)
  assert.ok(row.intent.startsWith('DSH插件 提交'), `截断后应保留开头：${row.intent.slice(0, 20)}`)
  assert.deepEqual(tagRankAppliedOf(row), {
    mode: 'shadow',
    // R1 缺陷修复后同步（0.25.0）：动作面在前；0.37 起「DSH插件」不再是登记标签。
    queryTags: ['提交'],
    action: 1,
    explicit: 0,
    merged: 1,
  })
})

/* ─────────────── 10. ensureTagOverrides 返回值/缓存契约 ─────────────── */

test('10) ensureTagOverrides：空目录返回 false、首次加载 true、同一目录第二次 false', () => {
  const dataDir = tempDir()
  assert.equal(ensureTagOverrides(''), false, '空串应直接返回 false')
  assert.equal(ensureTagOverrides(null), false, 'null 应直接返回 false')
  assert.equal(ensureTagOverrides(dataDir), true, '新目录首次应返回 true')
  assert.equal(ensureTagOverrides(dataDir), false, '同一目录第二次应返回 false（按目录缓存）')
  assert.equal(registrySnapshot().overrideDir, dataDir)
  assert.equal(facetOf('提交'), 'action', '内建词表仍可用')
})

/* ─────────────── 11. ensureTagOverrides 读坏不崩 ─────────────── */

test('11) ensureTagOverrides 读坏不崩：坏 JSON/空文件/tags 非数组/坏 facet/同名覆盖都被安全忽略', () => {
  const cases = [
    { label: '坏 JSON', raw: '{ this is not json' },
    { label: '空文件', raw: '' },
    { label: 'tags 非数组', raw: JSON.stringify({ version: 1, tags: 'oops' }) },
    { label: '坏 facet', raw: JSON.stringify([{ name: '复盘', facet: 'bogus' }]) },
    // 同名覆盖内建词：提交 被声明成 topic，必须被过滤（内建优先）。
    { label: '同名覆盖', raw: JSON.stringify([{ name: '提交', facet: 'topic' }]) },
  ]
  for (const item of cases) {
    resetTagOverridesForTests()
    const dataDir = tempDir('engram-iter0250-wb-reg-')
    fs.writeFileSync(path.join(dataDir, 'tag-registry.json'), item.raw, 'utf8')
    assert.doesNotThrow(() => ensureTagOverrides(dataDir), `${item.label}：ensureTagOverrides 抛错`)
    assert.equal(facetOf('复盘'), null, `${item.label}：坏条目不该生效`)
    assert.equal(facetOf('提交'), 'action', `${item.label}：内建面不该被用户覆盖`)
    assert.deepEqual(extractQueryTags('复盘 DSH插件 提交').action, ['提交'], `${item.label}：应退回内建词表`)

    // 集成：engram_recall 内部会调 ensureTagOverrides，坏文件不能拖垮 shadow 落盘。
    recallOf(dataDir, { tagRank: 'shadow' }).execute({ intent: 'DSH插件 提交', limit: 2 }, AGENT)
    const applied = tagRankAppliedOf(lastRecallUsage(dataDir))
    assert.ok(applied, `${item.label}：recall 没写 tagRankApplied`)
    // R1 缺陷修复后同步（0.25.0）：摊平顺序为 动作 → 主题 → 质量；0.37 去掉 object 面。
    assert.deepEqual(applied.queryTags, ['提交'], `${item.label}：抽词应退回内建词表`)
  }

  // tag-registry.json 是目录（读文件抛 EISDIR/EPERM）也不能崩。
  resetTagOverridesForTests()
  const dirDataDir = tempDir('engram-iter0250-wb-regdir-')
  fs.mkdirSync(path.join(dirDataDir, 'tag-registry.json'))
  assert.doesNotThrow(() => ensureTagOverrides(dirDataDir), 'tag-registry.json 是目录时抛错')
  assert.equal(facetOf('研学课'), 'topic')
})

/* ─────────────── 12. 用户覆盖的正向语义 ─────────────── */

test('12) ensureTagOverrides 读好：用户标签参与抽词与分面，内建同名仍是内建面', () => {
  const dataDir = tempDir('engram-iter0250-wb-regok-')
  fs.writeFileSync(path.join(dataDir, 'tag-registry.json'), JSON.stringify({
    version: 1,
    tags: [
      { name: '复盘', facet: 'topic', description: '复盘文档。', aliases: ['review'] },
      { name: '复盘归档', facet: 'action', description: '', aliases: [] },
      { name: '提交', facet: 'topic', description: '', aliases: [] },
    ],
  }), 'utf8')
  assert.equal(ensureTagOverrides(dataDir), true)
  assert.equal(facetOf('复盘'), 'topic')
  assert.equal(facetOf('review'), 'topic', '别名应能解析到用户标签')
  assert.equal(facetOf('复盘归档'), 'action')
  assert.equal(facetOf('提交'), 'action', '内建词面优先于用户覆盖')
  const extracted = extractQueryTags('做一次复盘 review，然后复盘归档')
  assert.deepEqual(extracted.topic, ['复盘'])
  assert.deepEqual(extracted.action, ['复盘归档'])
})

/* ─────────────── 13. shadowReport：0 样本 + 覆盖率分母 0 ─────────────── */

test('13) shadowReport：有 tagRankApplied 但没有 overlapAt5 时 samples=0/median=null/ratio=null', () => {
  const dataDir = tempDir('engram-iter0250-wb-report0-')
  writeUsage(dataDir, [{ tool: 'engram_recall', shadow: { tagRankApplied: { mode: 'shadow', queryTags: ['PPT'], explicit: 0, merged: 1 } } }])
  assert.deepEqual(shadowReport(dataDir), {
    samples: 0,
    overlapMedian: null,
    // R1 缺陷修复后同步（0.25.0）：中位数换算成 0–1 比例，阈值 0.6 比的是它。
    overlapRatio: null,
    tagRankSamples: 1,
    // R4 修复后同步（0.25.0）：P0 报表新增两个比率字段。
    tagHitRate: null,
    tagReadyRate: 1,
    coverage: { visible: 0, objectAction: 0, noTags: 0, ratio: null },
    thresholds: { samples: 20, overlap: 0.6, coverage: 0.8 },
  })
})

/* ─────────────── 14. shadowReport：奇偶中位数 ─────────────── */

test('14) shadowReport：中位数的奇数/偶数/单样本分支精确', () => {
  const cases = [
    { overlaps: [1], median: 1, label: '单样本' },
    { overlaps: [1, 3, 5], median: 3, label: '奇数 3 个' },
    { overlaps: [2, 4], median: 3, label: '偶数 2 个' },
    { overlaps: [1, 2, 3, 4], median: 2.5, label: '偶数 4 个' },
    { overlaps: [0, 5], median: 2.5, label: '偶数含 0' },
  ]
  for (const item of cases) {
    const dataDir = tempDir('engram-iter0250-wb-median-')
    writeUsage(dataDir, item.overlaps.map((value) => ({ tool: 'engram_recall', shadow: { overlapAt5: value } })))
    const report = shadowReport(dataDir)
    assert.equal(report.samples, item.overlaps.length, `${item.label}：样本数不对`)
    assert.equal(report.overlapMedian, item.median, `${item.label}：中位数不对`)
    // R1 缺陷修复后同步（0.25.0）：overlapRatio = overlapMedian / 5。
    assert.equal(report.overlapRatio, item.median / 5, `${item.label}：中位数比例不对`)
  }
})

/* ─────────────── 15. shadowReport：坏 usage 行 + shadow 非对象 ─────────────── */

test('15) shadowReport：坏 JSON/空行/顶层标量跳过；shadow 为 null/字符串/数字/布尔跳过；数组按对象但无字段', () => {
  const dataDir = tempDir('engram-iter0250-wb-reportbad-')
  writeUsage(dataDir, [
    '{ this is not json',
    '',
    'null',
    '42',
    '"just a string"',
    { tool: 'x', shadow: null },
    { tool: 'x', shadow: 'oops' },
    { tool: 'x', shadow: 42 },
    { tool: 'x', shadow: false },
    { tool: 'x', shadow: [] },
    { tool: 'x', shadow: [{ overlapAt5: 3 }] },
    { tool: 'x', shadow: { tagRankApplied: null } },
    { tool: 'x', shadow: { overlapAt5: 2 } },
    { tool: 'x', shadow: { overlapAt5: 4 } },
  ])
  const report = shadowReport(dataDir)
  // 合法样本只有 2、4；数组 shadow 没有 overlapAt5 字段，不算样本。
  assert.equal(report.samples, 2, `样本口径不对：${JSON.stringify(report)}`)
  assert.equal(report.overlapMedian, 3)
  // R4 修复后同步（0.25.0）：只有「非 null 对象」才计样本；这一行的 tagRankApplied 是 null，跳过。
  // 于是没有任何 tagRank 样本 → tagRankSamples=0、tagReadyRate=null。
  assert.equal(report.tagRankSamples, 0)
  assert.equal(report.tagReadyRate, null)
})

/* ─────────────── 16. shadowReport：覆盖率各分支 ─────────────── */

test('16) shadowReport 覆盖率：动作面齐全计数（objectAction 字段保留）、无标签、facet=null 标签、墓碑行排除', () => {
  const dataDir = tempDir('engram-iter0250-wb-coverage-')
  const now = new Date().toISOString()
  writeLegacyStore(dataDir, [
    storeRow('r_full', 'a', ['DSH插件', '提交']),
    storeRow('r_empty', 'b', []),
    // 未登记标签：canonicalTag 会保留，但 facetOf=null，既不算动作面也不算 noTags。
    storeRow('r_unknown', 'c', ['未登记词']),
    storeRow('r_object_only', 'd', ['PPT']),
    { ...storeRow('r_deleted', 'e', ['PPT', '提交'], 'x'), deleted_at: now },
    { ...storeRow('r_retired', 'f', ['PPT', '提交'], 'x'), retired_at: now },
    { ...storeRow('r_superseded', 'g', ['PPT', '提交'], 'x'), superseded_by: 'r_full' },
  ])
  const report = shadowReport(dataDir)
  // 可见 4 条；0.37 起 objectAction 改为统计「带动作面标签的经验数」：只有 r_full（提交）算 1 条；
  // 空 context 1 条（r_empty）；比例 1/4。
  assert.deepEqual(report.coverage, { visible: 4, objectAction: 1, noTags: 1, ratio: 0.25 })
})

/* ─────────────── 17. shadowReport：库读坏 ─────────────── */

test('17) shadowReport 库读坏：usage 部分照常算，coverage 归零、storeError 带出原因、不抛错', () => {
  const cases = [
    { label: '坏 JSON', body: '{ not json at all' },
    { label: 'experiences 非数组', body: JSON.stringify({ version: 1, types: [], experiences: 42 }) },
  ]
  for (const item of cases) {
    const dataDir = tempDir('engram-iter0250-wb-corrupt-')
    fs.writeFileSync(path.join(dataDir, 'exp-lib.json'), item.body, 'utf8')
    writeUsage(dataDir, [
      { tool: 'engram_recall', shadow: { overlapAt5: 1 } },
      { tool: 'engram_recall', shadow: { overlapAt5: 3 } },
    ])
    let report
    assert.doesNotThrow(() => {
      report = shadowReport(dataDir)
    }, `${item.label}：库读坏拖垮了 shadowReport`)
    assert.equal(report.samples, 2, `${item.label}：usage 样本应保留`)
    assert.equal(report.overlapMedian, 2, `${item.label}：usage 中位数应保留`)
    assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null }, `${item.label}：coverage 应归零`)
    // R1 缺陷修复后同步（0.25.0）：坏库要能区分「读不出来」和「覆盖率真的是 0」。
    assert.equal(typeof report.storeError, 'string', `${item.label}：storeError 缺失`)
    assert.ok(report.storeError.length > 0, `${item.label}：storeError 为空`)
  }
})

/* ─────────────── 18. shadowReport：usage.jsonl.1 + usage.jsonl ─────────────── */

test('18) shadowReport 同时读轮转文件 usage.jsonl.1 与当前 usage.jsonl', () => {
  const dataDir = tempDir('engram-iter0250-wb-rotated-')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl.1'), `${JSON.stringify({ tool: 'x', shadow: { overlapAt5: 1 } })}\n`, 'utf8')
  fs.writeFileSync(path.join(dataDir, 'usage.jsonl'), `${JSON.stringify({ tool: 'x', shadow: { overlapAt5: 5, tagRankApplied: { mode: 'shadow' } } })}\n`, 'utf8')
  const report = shadowReport(dataDir)
  assert.equal(report.samples, 2)
  assert.equal(report.overlapMedian, 3)
  assert.equal(report.tagRankSamples, 1)
})

/* ─────────────── 18b. tagShadow + tagRank=shadow 同时开启的合并落盘 ─────────────── */

test('18b) tagShadow 与 tagRank 同时开启：usage.shadow 同时带 overlapAt5 与 tagRankApplied', () => {
  const dataDir = tempDir('engram-iter0250-wb-both-')
  writeLegacyStore(dataDir, [storeRow('r_both', 'a', ['DSH插件', '提交'], 'DSH插件 提交')])

  // 两者都开：shadow 对象是两段的合并。
  const both = recallOf(dataDir, { tagRank: 'shadow', tagShadow: true }).execute({ intent: 'DSH插件 提交', limit: 3 }, AGENT)
  assert.ok(both.tagShadow, 'tagShadow=true 时应返回 tagShadow')
  const bothRow = lastRecallUsage(dataDir)
  assert.ok(bothRow.shadow && typeof bothRow.shadow === 'object', 'usage.shadow 缺失')
  assert.equal(typeof bothRow.shadow.overlapAt5, 'number', '合并记录应保留 overlapAt5')
  assert.ok(Array.isArray(bothRow.shadow.tagTop))
  assert.deepEqual(bothRow.shadow.tagRankApplied, {
    mode: 'shadow',
    // R1 缺陷修复后同步（0.25.0）：动作面在前；0.37 起「DSH插件」不再是登记标签。
    queryTags: ['提交'],
    action: 1,
    explicit: 0,
    merged: 1,
  })
  const bothReport = shadowReport(dataDir)
  assert.equal(bothReport.samples, 1, 'overlapAt5 应进样本')
  assert.equal(bothReport.tagRankSamples, 1, 'tagRankApplied 应进样本')

  // 只开 tagShadow（tagRank=off）：同一 usage 结构里只有旧影子字段，没有 tagRankApplied。
  const shadowOnly = recallOf(dataDir, { tagRank: 'off', tagShadow: true }).execute({ intent: 'DSH插件 提交', limit: 3 }, AGENT)
  assert.ok(shadowOnly.tagShadow)
  const shadowOnlyRow = lastRecallUsage(dataDir)
  assert.equal(typeof shadowOnlyRow.shadow.overlapAt5, 'number')
  assert.equal(shadowOnlyRow.shadow.tagRankApplied, undefined, 'off 档不该混进 tagRankApplied')
  const shadowOnlyReport = shadowReport(dataDir)
  assert.equal(shadowOnlyReport.samples, 2, '两次带 tagShadow 的调用都该进样本')
  assert.equal(shadowOnlyReport.tagRankSamples, 1, '只有 shadow 档那次进 tagRank 样本')
})

/* ─────────────── 19. 阈值口径 characterization（报告 defects[0]） ─────────────── */

test('19) 阈值口径对照：overlapMedian 是 0–5 条数，报表另给 overlapRatio（中位数/5）供 0.6 阈值比较', () => {
  const dataDir = tempDir('engram-iter0250-wb-threshold-')
  writeUsage(dataDir, [1, 1, 1].map((value) => ({ tool: 'engram_recall', shadow: { overlapAt5: value } })))
  const report = shadowReport(dataDir)
  assert.equal(report.overlapMedian, 1)
  // R1 缺陷修复后同步（0.25.0）：阈值 0.6 比的是比例，1/5=0.2 不达标；旧实现拿条数直接比会误判达标。
  assert.equal(report.overlapRatio, 0.2)
  assert.ok(report.overlapRatio < report.thresholds.overlap, '1 条重合（0.2）不应达 0.6 阈值')
  // 计划书括号注释「至少 3 条重合」= 3/5 = 0.6，与比例阈值一致。
  assert.equal(report.thresholds.overlap, 3 / 5, '0.6 阈值等价于 3 条重合')
})

/* ─────────────── 20. 空 dataDir 落到 cwd（报告 defects[1]） ─────────────── */

test('20) shadowReport 空/缺省 dataDir：返回 noDataDir 占位且不读当前工作目录', () => {
  const probeDir = tempDir('engram-iter0250-wb-cwd-')
  writeUsage(probeDir, [{ tool: 'engram_recall', shadow: { overlapAt5: 4, tagRankApplied: { mode: 'shadow' } } }])
  writeLegacyStore(probeDir, [storeRow('r_cwd', 'a', ['PPT', '提交'])])
  const previous = process.cwd()
  try {
    process.chdir(probeDir)
    const report = shadowReport('')
    // R1 缺陷修复后同步（0.25.0）：空串直接返回 noDataDir 占位，不再按 cwd 读 usage/库。
    assert.equal(report.noDataDir, true)
    assert.equal(report.samples, 0, '空 dataDir 不应读到当前工作目录的 usage')
    assert.equal(report.overlapMedian, null)
    assert.equal(report.overlapRatio, null)
    assert.equal(report.coverage.visible, 0, '空 dataDir 不应读到当前工作目录的库')
    assert.equal(report.coverage.ratio, null)
    // 缺省/纯空白同样走占位分支，不再抛 TypeError。
    assert.equal(shadowReport(undefined).noDataDir, true)
    assert.equal(shadowReport('   ').noDataDir, true)
    // 反向确认：显式传 probeDir 仍读同一份数据，说明占位分支只针对空 dataDir。
    const explicit = shadowReport(probeDir)
    assert.equal(explicit.samples, 1)
    assert.equal(explicit.overlapMedian, 4)
    assert.equal(explicit.overlapRatio, 0.8)
    assert.equal(explicit.coverage.visible, 1)
    // 0.37 起 objectAction 统计「带动作面标签的经验数」，r_cwd 带「提交」→ 比例 1。
    assert.equal(explicit.coverage.ratio, 1)
  } finally {
    process.chdir(previous)
  }
})

/* ─────────────── 21. settings：tagRank 默认值/持久化 ─────────────── */

test('21) settings：ENGINE_CONFIG_DEFAULTS.tagRank=shadow 且冻结；保存值原样透传，删键回落默认', () => {
  assert.equal(Object.isFrozen(ENGINE_CONFIG_DEFAULTS), true, '默认表应冻结')
  assert.equal(ENGINE_CONFIG_DEFAULTS.tagRank, 'shadow')
  const env = { DSH_HOME: tempDir('engram-iter0250-wb-settings-') }
  assert.equal(readEngineConfig(env).tagRank, 'shadow', '没存过时应读到默认 shadow')
  writeEngineConfig({ tagRank: 'on' }, env)
  assert.equal(readEngineConfig(env).tagRank, 'on', '保存的 on 应能读回')
  // settings 层不做枚举校验（校验在 UI sanitizeSettings / tools 的回落分支）——只锁现状。
  writeEngineConfig({ tagRank: 'ON' }, env)
  assert.equal(readEngineConfig(env).tagRank, 'ON', 'settings 层原样透传非法值')
  writeEngineConfig({ tagRank: undefined }, env)
  assert.equal(readEngineConfig(env).tagRank, 'shadow', '删键后回落默认 shadow')
})
