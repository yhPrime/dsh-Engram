/**
 * 0.25.0（HEAD cdaa460）第 2 轮 · 健壮性测试（仅测试；不改 kernel/ui 源码）
 *
 * 被测：
 *  - kernel/tools.js：engram_recall 的 tagRank 三档（shadow 默认 / on / off）与 queryTags 摊平；
 *  - kernel/tag-rank.js：shadowReport(dataDir) 只读报表（overlapMedian / overlapRatio / coverage）；
 *  - kernel/tag-registry.js：用户词表覆盖（新对象词）与 extractQueryTags；
 *  - kernel/store.js：normalizeContext 边界、usage.jsonl 轮转（.1）与 readUsage。
 *
 * 本轮（R2）新角度，刻意避开 R1 已覆盖的矩阵（坏 intent/坏 context 类型/坏 JSON/2MB/6000 行等）：
 *  1) 词表登记新对象词后 flatten / shadow / on 的行为（含与内建词互为子串）；
 *  2) context 稀疏数组、8 项边界、9 项与「稀疏第 9 项」——显式先滤空值再截 8（R3 修复后同步）；
 *  3) intent 命中大量面时 shadow.queryTags 恒 ≤8 且顺序 动作→主题→对象→质量；
 *  4) usage.jsonl 轮转（.1）与报表两种口径（条数中位数 / 比例）跨轮转文件统计；
 *  5) 报表口径边界：overlapAt5 只收 0–5 的真数字（R3 修复后同步），越界值不得污染中位数/比例；
 *  6) 空库三元组（samples / ratio / coverage）结构完整，空 dataDir 不读 cwd；
 *  7) 同一 dataDir 并发 20 次 on 档召回：usage 行数自洽、无异常、无锁残留；
 *  8) 真实经验库 C:\Users\yh\WorkDeepSeek\.exp 全程只读（关键文件指纹 + 目录清单）。
 *
 * 所有写入只落在 os.tmpdir()；真实库只读，且**不对真实库调用任何工具/报表**
 * （readStore 在 manifest 损坏时会自愈写盘，避免误伤）。
 *
 * Run: node --test kernel/tests/iter-0250-r2-robustness.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { createTools } from '../engine.js'
import { ensureDefaultTypes, readUsage, USAGE_FILE_NAME } from '../store.js'
import { shadowReport } from '../tag-rank.js'
import {
  ensureTagOverrides,
  extractQueryTags,
  facetOf,
  registrySnapshot,
  resetTagOverridesForTests,
  saveTagOverride,
} from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与工具 */

const REAL_EXP_DIR = String.raw`C:\Users\yh\WorkDeepSeek\.exp`
const REAL_EXP_MANIFEST = path.join(REAL_EXP_DIR, 'manifest.json')
const createdDirs = []
const TMP_ROOT = path.resolve(os.tmpdir()).toLowerCase()
const FACET_RANK = { action: 0, topic: 1, object: 2, quality: 3 }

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
      // 清理失败不影响断言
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
function freshLibrary(prefix = 'engram-iter0250-r2-lib-') {
  const dataDir = tempDir(prefix)
  ensureDefaultTypes(dataDir)
  return dataDir
}

function recallRows(dataDir) {
  return readUsage(dataDir, 5000).filter((row) => row && typeof row === 'object' && row.tool === 'engram_recall')
}

/** 最近一次 engram_recall 落盘的 tagRankApplied；没有就返回 null。 */
function lastApplied(dataDir) {
  const rows = recallRows(dataDir)
  const last = rows[rows.length - 1]
  return last && last.shadow && last.shadow.tagRankApplied ? last.shadow.tagRankApplied : null
}

function lineCount(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '').length
}

function round4(value) {
  return Math.round(Number(value) * 1e4) / 1e4
}

/** shadowReport 结构完整性（空库/空目录/有数据都适用）。 */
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

/** shadow 里的 queryTags 有界 + 顺序合法（动作 → 主题 → 对象 → 质量）。 */
function assertQueryTagsBounded(applied, label) {
  assert.ok(applied && typeof applied === 'object', `${label}：没有 tagRankApplied`)
  assert.equal(applied.mode, 'shadow', `${label}：mode 不是 shadow`)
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
    const rank = FACET_RANK[facet]
    assert.ok(rank >= prev, `${label}：queryTags 顺序非法（${applied.queryTags.join('→')}）`)
    prev = rank
  }
  assert.equal(applied.merged, applied.queryTags.length, `${label}：shadow（无显式 context）的 merged 应等于 queryTags 长度`)
  return applied.queryTags
}

/* ---------------------------------------------------------------- 真实库只读快照 */

function realLibrarySnapshot() {
  const root = path.resolve(REAL_EXP_DIR)
  const files = {}
  // 只快照「不该由测试改动」的文件：usage.jsonl 会被真实会话追加，是活文件，刻意排除，
  // 否则会与用户正在运行的插件互相误伤；plugin-apply.log 同理。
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
      if (fs.statSync(file).isFile()) {
        files[`bucket:${name}`] = `${fs.statSync(file).size}:${sha256File(file)}`
      }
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

/* ───────────────────── 1) 新对象词：flatten / shadow / on ───────────────────── */

test('1) 词表登记新对象词后：flatten 抽词、shadow 记录、on 档 contextMatch 生效，且 shadow 与 off 候选完全一致', () => {
  const dataDir = freshLibrary('engram-iter0250-r2-regword-')
  // 走手动登记的正常路径（UI 的「登记标签」也是这一条）。
  saveTagOverride(dataDir, { name: '泳道图', facet: 'object', description: '泳道图文档。' })
  ensureTagOverrides(dataDir)

  const snapshot = registrySnapshot()
  assert.ok(
    snapshot.groups.object.some((item) => item.name === '泳道图' && item.source === 'user'),
    '登记后 registrySnapshot 里找不到用户对象词「泳道图」',
  )

  // 抽词：新对象词必须被 flatten 收进 object 面；动作词仍按动作面返回。
  const extracted = extractQueryTags('画泳道图并提交校验')
  assert.deepEqual(extracted, { object: ['泳道图'], action: ['提交', '校验'], topic: [], quality: [] })

  const record = toolNamed(makeTools(dataDir), 'engram_record')
  record.execute(
    { intent: '给流程图画泳道图并提交校验', action: '改 draw.js', context: ['泳道图', '提交'], typeName: '开发', outcome: 'success' },
    { agent: { id: 's1' } },
  )
  record.execute(
    { intent: '给流程图画泳道图', action: '改 flow.js', context: ['泳道图'], typeName: '办公', outcome: 'success' },
    { agent: { id: 's1' } },
  )

  // shadow：记录「会加什么标签」，不改候选。
  const intent = '画泳道图并提交校验'
  const shadowOut = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
    .execute({ intent, limit: 10 }, { agent: { id: 's1' } })
  assert.ok(Array.isArray(shadowOut.candidates), 'shadow 候选不是数组')
  const applied = lastApplied(dataDir)
  assert.ok(applied, 'shadow 档没有落 tagRankApplied')
  assert.deepEqual(applied.queryTags, ['提交', '校验', '泳道图'], '新对象词没有按 动作→对象 顺序进入 queryTags')
  assert.equal(applied.explicit, 0, '没给显式 context，explicit 应为 0')
  assert.equal(applied.merged, 3, 'merged 应等于自动标签数')
  assertQueryTagsBounded(applied, '新对象词-shadow')

  // on：自动标签并进 context，新对象词必须真的产生 contextMatch。
  const onOut = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
    .execute({ intent, limit: 10 }, { agent: { id: 's1' } })
  const onByAction = new Map(onOut.candidates.map((candidate) => [candidate.action, candidate]))
  const draw = onByAction.get('改 draw.js')
  const flow = onByAction.get('改 flow.js')
  assert.ok(draw && flow, `on 档候选缺项：${JSON.stringify(onOut.candidates.map((c) => c.action))}`)
  // 查询标签 = 提交 / 校验 / 泳道图：draw 命中 2/3，flow 命中 1/3。
  assert.equal(draw.contextMatch, 0.6667, `on 档「泳道图+提交」未按 queryTags 生效：${draw.contextMatch}`)
  assert.equal(flow.contextMatch, 0.3333, `on 档「泳道图」未按 queryTags 生效：${flow.contextMatch}`)
  assert.ok(
    onOut.candidates.findIndex((c) => c.action === '改 draw.js') < onOut.candidates.findIndex((c) => c.action === '改 flow.js'),
    'on 档 contextMatch 高的候选没有排在前面',
  )

  // 契约：shadow 的候选与 off 完全一致（含顺序），off 不产生 contextMatch。
  const offOut = toolNamed(makeTools(dataDir, { tagRank: 'off' }), 'engram_recall')
    .execute({ intent, limit: 10 }, { agent: { id: 's1' } })
  assert.deepEqual(shadowOut.candidates, offOut.candidates, 'shadow 档候选与 off 档不一致')
  for (const candidate of offOut.candidates) {
    assert.equal(candidate.contextMatch, undefined, `off 档不该有 contextMatch：${JSON.stringify(candidate)}`)
  }

  // 报表要认得出用户登记的对象词：E1 对象+动作齐全，E2 只有对象面。
  const report = shadowReport(dataDir)
  assertReportShape(report)
  assert.equal(report.coverage.visible, 2)
  assert.equal(report.coverage.objectAction, 1, `报表没有用用户对象词算覆盖率：${JSON.stringify(report.coverage)}`)
  assert.equal(report.coverage.ratio, 0.5)
  console.log('R2_NEW_WORD ' + JSON.stringify({ queryTags: applied.queryTags, draw: draw.contextMatch, flow: flow.contextMatch, coverage: report.coverage }))
})

/* ───────────────────── 2) 新对象词与内建词互为子串 ───────────────────── */

test('2) 新登记对象词是内建词的子串（「插件」⊂「DSH插件」）：被更具体词吸收，不重复抽词，on 档不被稀释', () => {
  const dataDir = freshLibrary('engram-iter0250-r2-substr-')
  saveTagOverride(dataDir, { name: '插件', facet: 'object' })
  saveTagOverride(dataDir, { name: '泳道图', facet: 'object' })
  ensureTagOverrides(dataDir)

  // 同面重叠词只留更具体的：DSH插件 吸收 插件。
  const extracted = extractQueryTags('DSH插件 提交 泳道图 校验')
  assert.deepEqual(extracted.object, ['DSH插件', '泳道图'], `子串对象词没有被吸收：${JSON.stringify(extracted)}`)
  assert.ok(!extracted.object.includes('插件'), '子串词「插件」不应单独进入 queryTags')

  const record = toolNamed(makeTools(dataDir), 'engram_record')
  record.execute(
    { intent: 'DSH插件 提交 泳道图 校验', action: '改 x.js', context: ['DSH插件', '提交'], typeName: '开发', outcome: 'success' },
    { agent: { id: 's1' } },
  )

  const intent = 'DSH插件 提交 泳道图 校验'
  const shadowOut = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
    .execute({ intent, limit: 5 }, { agent: { id: 's1' } })
  const applied = lastApplied(dataDir)
  assert.deepEqual(applied.queryTags, ['提交', '校验', 'DSH插件', '泳道图'])
  assert.ok(!applied.queryTags.includes('插件'), '子串词混进了 queryTags')
  assertQueryTagsBounded(applied, '子串词-shadow')

  // on：merged=4；经验命中 DSH插件 + 提交 = 2/4。若「插件」被重复抽进来，会被稀释成 2/5。
  const onOut = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
    .execute({ intent, limit: 5 }, { agent: { id: 's1' } })
  assert.equal(onOut.candidates.length, 1, 'on 档候选数不对')
  assert.equal(onOut.candidates[0].contextMatch, 0.5, `on 档被重复词稀释：${onOut.candidates[0].contextMatch}`)
  console.log('R2_SUBSTRING ' + JSON.stringify({ object: extracted.object, queryTags: applied.queryTags, contextMatch: onOut.candidates[0].contextMatch }))
})

/* ───────────────────── 3) context 稀疏 / 8 / 9 边界 ───────────────────── */

// R3 修复后同步（0.25.0）：显式 context 先滤空值再截 8，稀疏洞不是字符串会被滤掉，
// 因此稀疏数组「第 9 槽」的合法标签在滤后落到前 8 个有效项内，应保留；只有 9 个都合法时才截第 9 个。
test('3) context 稀疏数组、8 项、9 项：显式先滤空值再截 8，稀疏第 9 槽的合法标签保留', () => {
  const dataDir = freshLibrary('engram-iter0250-r2-ctx-')
  const record = toolNamed(makeTools(dataDir), 'engram_record')
  record.execute(
    { intent: '季度复盘补页 链路甲', action: '改 a.js 链路甲', context: ['代码'], typeName: '开发', outcome: 'success' },
    { agent: { id: 's1' } },
  )
  record.execute(
    { intent: '季度复盘补页 样式乙', action: '改 b.css 样式乙', context: ['插页'], typeName: '办公', outcome: 'success' },
    { agent: { id: 's1' } },
  )

  const eight = ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式']
  // 稀疏第 9 项：前 8 个槽位只有一个真值，第 9 个槽位是真值「插页」。
  const sparseIndex8 = []
  sparseIndex8[0] = '代码'
  sparseIndex8[8] = '插页'
  sparseIndex8.length = 9
  // 稀疏混合：前 8 槽里有 4 个真值，第 9 槽是真值。
  const sparseMixed = []
  sparseMixed[0] = '代码'
  sparseMixed[3] = '提交'
  sparseMixed[4] = 'PPT'
  sparseMixed[6] = 'Word'
  sparseMixed[8] = '插页'
  sparseMixed.length = 9

  const query = '季度复盘补页 链路甲 样式乙' // 不含词表词：shadow.queryTags 应为空
  const shadowRecall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  const cases = [
    { label: '全稀疏 9 槽', context: new Array(9), explicit: 0, merged: 0 },
    { label: '8 项有效', context: eight, explicit: 8, merged: 8 },
    { label: '9 项有效（第 9 项 插页）', context: [...eight, '插页'], explicit: 8, merged: 8 },
    { label: '稀疏第 9 槽（代码 + 插页都保留）', context: sparseIndex8, explicit: 2, merged: 2 },
    { label: '稀疏混合（5 个真值都保留）', context: sparseMixed, explicit: 5, merged: 5 },
  ]
  for (const item of cases) {
    assert.doesNotThrow(() => {
      shadowRecall.execute({ intent: query, limit: 10, context: item.context }, { agent: { id: 's1' } })
    }, `${item.label}：召回崩了`)
    const applied = lastApplied(dataDir)
    assert.ok(applied, `${item.label}：没有落 tagRankApplied`)
    assert.deepEqual(applied.queryTags, [], `${item.label}：查询不含词表词，queryTags 应为空`)
    assert.equal(applied.explicit, item.explicit, `${item.label}：explicit 口径不对（先滤空值再截 8）`)
    assert.equal(applied.merged, item.merged, `${item.label}：merged 口径不对`)
  }

  // 9 个都合法时必须截掉第 9 个：8 项与 9 项的 on 档结果逐项一致；第 9 项标签不产生 contextMatch。
  const onRecall = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
  const onEight = onRecall.execute({ intent: query, limit: 10, context: eight, detail: true }, { agent: { id: 's1' } })
  const onNine = onRecall.execute({ intent: query, limit: 10, context: [...eight, '插页'], detail: true }, { agent: { id: 's1' } })
  const shape = (out) => out.candidates.map((candidate) => [candidate.action, candidate.contextMatch])
  assert.deepEqual(shape(onNine), shape(onEight), '第 9 项 context 影响了 on 档候选（应被截掉）')
  assert.equal(onEight.candidates.length, 2, `on 档候选数不对：${JSON.stringify(shape(onEight))}`)
  const byAction = new Map(onEight.candidates.map((candidate) => [candidate.action, candidate]))
  assert.equal(byAction.get('改 a.js 链路甲').contextMatch, 0.125, '8 项查询下「代码」命中不是 1/8')
  assert.equal(byAction.get('改 b.css 样式乙').contextMatch, 0, '第 9 项「插页」不该给候选加分')
  console.log('R2_CTX_BOUNDARY ' + JSON.stringify({ cases: cases.map((item) => ({ label: item.label, explicit: item.explicit })), onEight: shape(onEight) }))
})

/* ───────────────────── 4) intent 大量面：≤8 + 顺序 ───────────────────── */

test('4) intent 命中大量面：shadow.queryTags 恒 ≤8，顺序 动作→主题→对象→质量，截断优先保动作', () => {
  const dataDir = freshLibrary('engram-iter0250-r2-manyfacets-')
  const recall = toolNamed(makeTools(dataDir, { tagRank: 'shadow' }), 'engram_recall')
  const cases = [
    {
      label: '四面混命中（8 动作 + 7 主题 + 3 对象 + 3 质量）',
      intent: '提交 推送 校验 验收 恢复 分类 注册 编写 问答 社交 交易 研学课 思政 互动推演 史实核校 代码 PPT Word 假绿 负控 不可判定',
      expected: ['提交', '推送', '校验', '验收', '恢复', '分类', '注册', '编写'],
    },
    {
      label: '恰好 8 个（动作/主题/对象/质量各占）',
      intent: '提交 问答 代码 假绿 负控 不可判定 独立性 指纹',
      expected: ['提交', '问答', '代码', '假绿', '负控', '不可判定', '独立性', '指纹'],
    },
    {
      label: '质量面 9 个（第 9 个被截掉）',
      intent: '假绿 负控 不可判定 独立性 指纹 截断 分母 通过率 第三态',
      expected: ['假绿', '负控', '不可判定', '独立性', '指纹', '截断', '分母', '通过率'],
    },
    {
      label: '1 动作 + 12 对象（动作不被对象饿死）',
      intent: '提交 代码 PPT Word Excel WPS 课件 任务卡 版式 插页 网页应用 智能体平台 脚本',
      expected: ['提交', '代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡'],
    },
  ]
  const observed = []
  for (const item of cases) {
    recall.execute({ intent: item.intent, limit: 3 }, { agent: { id: 's1' } })
    const applied = lastApplied(dataDir)
    const tags = assertQueryTagsBounded(applied, item.label)
    assert.deepEqual(tags, item.expected, `${item.label}：queryTags 截断/排序不符合契约`)
    assert.equal(tags.length, 8, `${item.label}：命中超过 8 个时必须截到 8`)
    observed.push({ label: item.label, queryTags: tags, merged: applied.merged })
  }
  console.log('R2_MANY_FACETS ' + JSON.stringify(observed))
})

/* ───────────────────── 5) usage 轮转 + 报表两种口径 ───────────────────── */

test('5) usage.jsonl 轮转（.1）：真实轮转、readUsage 合并两文件、报表按条数中位数与比例跨轮转统计', () => {
  // 5A：手工摆出 .1（旧）+ 当前（新），验证报表同时读两个文件。
  const manual = freshLibrary('engram-iter0250-r2-rot-manual-')
  const older = [0, 1, 2].map((value) => ({
    tool: 'older',
    shadow: { overlapAt5: value, tagRankApplied: { mode: 'shadow', queryTags: [], explicit: 0, merged: 0 } },
  }))
  const newer = [4, 4, 4].map((value) => ({ tool: 'newer', shadow: { overlapAt5: value } }))
  fs.writeFileSync(path.join(manual, `${USAGE_FILE_NAME}.1`), older.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')
  fs.writeFileSync(path.join(manual, USAGE_FILE_NAME), newer.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')

  const manualReport = shadowReport(manual)
  assertReportShape(manualReport)
  assert.equal(manualReport.samples, 6, `轮转文件未被合并统计：${JSON.stringify(manualReport)}`)
  assert.equal(manualReport.overlapMedian, 3, `跨 .1/当前的中位数口径不对：${manualReport.overlapMedian}`)
  assert.equal(manualReport.overlapRatio, 0.6, `overlapRatio 应为 median/5：${manualReport.overlapRatio}`)
  assert.equal(manualReport.tagRankSamples, 3, `tagRankSamples 没有数 .1 里的 tagRankApplied：${manualReport.tagRankSamples}`)
  assert.equal(manualReport.overlapRatio, round4(manualReport.overlapMedian / 5))

  const merged = readUsage(manual, 50)
  assert.equal(merged.length, 6, 'readUsage 没有把 .1 与当前文件合起来')
  assert.deepEqual(merged.slice(0, 3).map((row) => row.tool), ['older', 'older', 'older'], '.1 的旧行应在前')
  assert.deepEqual(merged.slice(3).map((row) => row.tool), ['newer', 'newer', 'newer'], '当前文件的新行应在后')

  // 5B：真实轮转——文件超过 usageLogMaxBytes 后，engram_recall 的 usage 行触发 rename 到 .1。
  const rotated = freshLibrary('engram-iter0250-r2-rot-real-')
  const record = toolNamed(makeTools(rotated), 'engram_record')
  record.execute(
    { intent: '给 DSH 插件提交校验', action: '改 kernel/tools.js', context: ['DSH插件', '提交'], typeName: '开发', outcome: 'success' },
    { agent: { id: 's1' } },
  )
  const prefill = []
  for (let i = 0; i < 8; i += 1) {
    prefill.push(JSON.stringify({
      tool: 'prefill',
      intent: 'x'.repeat(120),
      shadow: { overlapAt5: i, ...(i % 2 === 0 ? { tagRankApplied: { mode: 'shadow' } } : {}) },
    }))
  }
  fs.writeFileSync(path.join(rotated, USAGE_FILE_NAME), prefill.join('\n') + '\n', 'utf8')
  const beforeSize = fs.statSync(path.join(rotated, USAGE_FILE_NAME)).size
  assert.ok(beforeSize >= 1024, `前提：预填文件应大于轮转阈值，实际 ${beforeSize}`)

  const recall = toolNamed(makeTools(rotated, { tagRank: 'on', usageLogMaxBytes: 1024 }), 'engram_recall')
  assert.doesNotThrow(() => {
    recall.execute({ intent: 'DSH插件 提交 校验', limit: 3 }, { agent: { id: 's1' } })
  }, '触发轮转的召回崩了')

  const rotatedFile = path.join(rotated, `${USAGE_FILE_NAME}.1`)
  assert.ok(fs.existsSync(rotatedFile), '超过阈值后没有生成 usage.jsonl.1')
  assert.equal(lineCount(rotatedFile), 8, `.1 应保留轮转前的 8 行，实际 ${lineCount(rotatedFile)}`)
  assert.equal(lineCount(path.join(rotated, USAGE_FILE_NAME)), 1, `轮转后当前文件应只有 1 行新记录，实际 ${lineCount(path.join(rotated, USAGE_FILE_NAME))}`)

  const rotatedRows = readUsage(rotated, 5000)
  assert.equal(rotatedRows.length, 9, `轮转后两文件合计应为 9 行，实际 ${rotatedRows.length}`)
  assert.equal(rotatedRows[rotatedRows.length - 1].tool, 'engram_recall', '新召回没有写进轮转后的当前文件')

  // R3 修复后同步（0.25.0）：报表只收 0–5 的真数字，预填里 overlapAt5=6/7 的 2 行会被剔除，
  // 故 samples=6、中位数 2.5、比例 0.5；轮转本身仍保留 8 行历史（下面 lineCount 断言照旧）。
  const rotatedReport = shadowReport(rotated)
  assertReportShape(rotatedReport)
  assert.equal(rotatedReport.samples, 6, `轮转后的样本口径不对（0–5 之外应剔除）：${JSON.stringify(rotatedReport)}`)
  assert.equal(rotatedReport.overlapMedian, 2.5, `轮转后中位数口径不对：${rotatedReport.overlapMedian}`)
  assert.equal(rotatedReport.overlapRatio, 0.5, `轮转后比例口径不对：${rotatedReport.overlapRatio}`)
  assert.equal(rotatedReport.tagRankSamples, 4, `轮转后 tagRankApplied 计数不对：${rotatedReport.tagRankSamples}`)
  assert.ok(rotatedReport.overlapMedian >= 0 && rotatedReport.overlapMedian <= 5, '合法样本的中位数越界')
  assert.ok(rotatedReport.overlapRatio >= 0 && rotatedReport.overlapRatio <= 1, '合法样本的比例越界')
  assert.equal(rotatedReport.overlapRatio, round4(rotatedReport.overlapMedian / 5))

  // 5C：只有 .1、没有当前文件时也要能读（进程刚轮转后、当前文件为空/缺失的窗口）。
  const onlyRotated = freshLibrary('engram-iter0250-r2-rot-only-')
  fs.writeFileSync(
    path.join(onlyRotated, `${USAGE_FILE_NAME}.1`),
    [JSON.stringify({ tool: 'x', shadow: { overlapAt5: 5 } }), JSON.stringify({ tool: 'x', shadow: { overlapAt5: 5 } })].join('\n') + '\n',
    'utf8',
  )
  const onlyReport = shadowReport(onlyRotated)
  assertReportShape(onlyReport)
  assert.equal(onlyReport.samples, 2, `只有 .1 时读不到样本：${JSON.stringify(onlyReport)}`)
  assert.equal(onlyReport.overlapMedian, 5)
  assert.equal(onlyReport.overlapRatio, 1)

  console.log('R2_ROTATION ' + JSON.stringify({
    manual: { samples: manualReport.samples, median: manualReport.overlapMedian, ratio: manualReport.overlapRatio },
    rotated: { samples: rotatedReport.samples, median: rotatedReport.overlapMedian, ratio: rotatedReport.overlapRatio },
    onlyRotated: { samples: onlyReport.samples, median: onlyReport.overlapMedian },
  }))
})

/* ───────────────────── 6) 报表口径边界：越界数值 ───────────────────── */

// R3 修复后同步（0.25.0）：报表只收 0–5 的真数字；-3 / 99 / 1e9 被剔除，2.5 仍是合法样本。
test('6) 报表口径边界（R3 修复后）：overlapAt5 只收 0–5 真数字，越界值被剔除、中位数与比例留在契约范围', () => {
  const dataDir = freshLibrary('engram-iter0250-r2-bad-numeric-')
  // 都是合法 JSON、overlapAt5 也都是 number（R1 已修：字符串/null/false 不再被 Number() 当 0）。
  // 但值域不是 0–5 条：坏行/旧版本残留会静默污染 P0 判据。
  const rows = [
    { tool: 'x', shadow: { overlapAt5: -3 } },
    { tool: 'x', shadow: { overlapAt5: 99 } },
    { tool: 'x', shadow: { overlapAt5: 2.5 } },
    { tool: 'x', shadow: { overlapAt5: 1e9 } },
  ]
  fs.writeFileSync(path.join(dataDir, USAGE_FILE_NAME), rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8')

  const report = shadowReport(dataDir)
  assertReportShape(report)
  assert.equal(report.samples, 1, '只有 0–5 内的 2.5 是合法样本，-3/99/1e9 应被剔除')
  assert.equal(report.overlapMedian, 2.5, '合法样本只有 2.5，中位数应为 2.5')
  assert.equal(report.overlapRatio, 0.5, 'overlapRatio 应为 2.5 / 5 = 0.5')
  console.log('R2_BAD_NUMERIC ' + JSON.stringify({
    samples: report.samples,
    overlapMedian: report.overlapMedian,
    overlapRatio: report.overlapRatio,
    thresholds: report.thresholds,
  }))
  // 契约：overlapAt5 是 0–5 的「条数」，overlapRatio 是「中位数 / 5」，必须落在 0–1。
  // 实现已按 R3 最终契约剔除越界值，坏行不能再把中位数/比例推出契约范围。
  assert.ok(
    report.overlapMedian >= 0 && report.overlapMedian <= 5
      && report.overlapRatio >= 0 && report.overlapRatio <= 1,
    `overlapAt5 越界值未被挡掉：median=${report.overlapMedian}（应在 0–5）、ratio=${report.overlapRatio}（应在 0–1）`,
  )
})

/* ───────────────────── 7) 空库三元组 / noDataDir / 覆盖率分母 ───────────────────── */

test('7) 空库三元组结构完整；空 dataDir 返回 noDataDir 且不读 cwd；可见行无标签时 ratio=0', () => {
  // 7A：初始化过、但没有经验行的库。
  const empty = freshLibrary('engram-iter0250-r2-empty-init-')
  const emptyReport = shadowReport(empty)
  assertReportShape(emptyReport)
  assert.equal(emptyReport.samples, 0, '空库 samples 应为 0')
  assert.equal(emptyReport.overlapMedian, null, '空库 overlapMedian 应为 null（不是 0）')
  assert.equal(emptyReport.overlapRatio, null, '空库 overlapRatio 应为 null（不是 0）')
  assert.equal(emptyReport.tagRankSamples, 0)
  assert.deepEqual(emptyReport.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null }, '空库 coverage 结构不完整')
  assert.equal(emptyReport.noDataDir, undefined, '有 dataDir 时不该带 noDataDir')

  // 7B：空 dataDir：返回 noDataDir，且绝不按 cwd 去读（cwd 里放一份高重合 usage 做诱饵）。
  const cwd = tempDir('engram-iter0250-r2-cwd-')
  fs.writeFileSync(path.join(cwd, USAGE_FILE_NAME), JSON.stringify({ tool: 'cwd-bait', shadow: { overlapAt5: 5 } }) + '\n', 'utf8')
  const beforeCwd = process.cwd()
  try {
    process.chdir(cwd)
    for (const value of ['', '   ', undefined, null]) {
      const report = shadowReport(value)
      assertReportShape(report)
      assert.equal(report.noDataDir, true, `空 dataDir=${String(value)} 应返回 noDataDir`)
      assert.equal(report.samples, 0, `空 dataDir=${String(value)} 读了 cwd 的 usage：samples=${report.samples}`)
      assert.deepEqual(report.coverage, { visible: 0, objectAction: 0, noTags: 0, ratio: null })
    }
  } finally {
    process.chdir(beforeCwd)
  }
  // 诱饵仍在原处（没有被删/改），证明不是「读到了又清掉」。
  assert.equal(lineCount(path.join(cwd, USAGE_FILE_NAME)), 1)

  // 7C：有可见行但没有标签时，ratio 的分母有意义 → 0（不是 null）。
  const covered = freshLibrary('engram-iter0250-r2-coverage-')
  const record = toolNamed(makeTools(covered), 'engram_record')
  record.execute({ intent: '没有标签的甲', action: '甲操作', typeName: '开发', outcome: 'success' }, { agent: { id: 's1' } })
  record.execute({ intent: '没有标签的乙', action: '乙操作', typeName: '开发', outcome: 'success' }, { agent: { id: 's1' } })
  record.execute({ intent: '有对象面没有动作面', action: '丙操作', context: ['代码'], typeName: '办公', outcome: 'success' }, { agent: { id: 's1' } })
  const coverageReport = shadowReport(covered)
  assertReportShape(coverageReport)
  assert.equal(coverageReport.coverage.visible, 3, `可见行数不对：${coverageReport.coverage.visible}`)
  assert.equal(coverageReport.coverage.noTags, 2, `无标签行数不对：${coverageReport.coverage.noTags}`)
  assert.equal(coverageReport.coverage.objectAction, 0, `对象+动作齐全行数不对：${coverageReport.coverage.objectAction}`)
  assert.equal(coverageReport.coverage.ratio, 0, `可见行 >0 时 ratio 应为 0 而不是 null：${coverageReport.coverage.ratio}`)

  console.log('R2_EMPTY_TRIPLE ' + JSON.stringify({
    empty: { samples: emptyReport.samples, ratio: emptyReport.overlapRatio, coverage: emptyReport.coverage },
    coverage: coverageReport.coverage,
  }))
})

/* ───────────────────── 8) 同 dataDir 并发 20 次 on 档召回 ───────────────────── */

test('8) 同一 dataDir 并发 20 次 on 档召回：无异常、usage 行数自洽、无锁残留、不误写 tagRankApplied', async () => {
  const dataDir = freshLibrary('engram-iter0250-r2-concurrent-')
  const record = toolNamed(makeTools(dataDir), 'engram_record')
  record.execute(
    { intent: '给 DSH 插件做并发召回校验提交', action: '改 kernel/x.js', context: ['DSH插件', '提交', '校验'], typeName: '开发', outcome: 'success' },
    { agent: { id: 's1' } },
  )
  const usageFile = path.join(dataDir, USAGE_FILE_NAME)
  const before = readUsage(dataDir, 5000).length
  const beforeLines = lineCount(usageFile)

  const recall = toolNamed(makeTools(dataDir, { tagRank: 'on' }), 'engram_recall')
  const outputs = await Promise.all(Array.from({ length: 20 }, (_, index) => Promise.resolve().then(() =>
    recall.execute({ intent: `并发召回 ${index} DSH 插件 提交 校验`, limit: 3 }, { agent: { id: 's1' } }),
  )))
  assert.equal(outputs.length, 20, '并发召回没有全部返回')
  for (const [index, output] of outputs.entries()) {
    assert.ok(output && Array.isArray(output.candidates), `第 ${index} 次并发召回返回结构损坏`)
  }
  assert.ok(outputs.some((output) => output.candidates.length > 0), '20 次并发召回一条候选都没有，测试前提不成立')

  const afterRows = readUsage(dataDir, 5000)
  assert.equal(afterRows.length, before + 20, `usage 行数不自洽：${afterRows.length} != ${before + 20}`)
  assert.equal(lineCount(usageFile), beforeLines + 20, '物理 usage 行数与读取行数不一致')
  const added = afterRows.slice(before)
  assert.equal(added.length, 20)
  for (const row of added) {
    assert.equal(row.tool, 'engram_recall', `并发写入了非召回行：${JSON.stringify(row)}`)
    assert.ok(typeof row.at === 'string' && row.at !== '', 'usage 行缺时间戳')
    // on 档不写 tagRankApplied（只有 shadow 写），并发下也不许串档。
    assert.equal(row.shadow === undefined || row.shadow.tagRankApplied === undefined, true,
      `on 档并发召回写了 tagRankApplied：${JSON.stringify(row.shadow)}`)
  }
  const lockLeftovers = fs.readdirSync(dataDir).filter((name) => name.endsWith('.lock'))
  assert.deepEqual(lockLeftovers, [], `并发后残留锁目录：${lockLeftovers.join(',')}`)

  console.log('R2_CONCURRENT ' + JSON.stringify({
    before,
    after: afterRows.length,
    added: added.length,
    candidates: outputs.reduce((sum, output) => sum + output.candidates.length, 0),
    locks: lockLeftovers,
  }))
})

/* ───────────────────── 9) 真实经验库只读 ───────────────────── */

test('9) 真实经验库全程只读：关键文件 sha256 + buckets/skills 清单前后一致，临时目录不落到真实库', () => {
  assert.ok(fs.existsSync(REAL_EXP_DIR), `找不到真实经验库：${REAL_EXP_DIR}`)
  assert.ok(fs.existsSync(REAL_EXP_MANIFEST), `找不到真实经验库 manifest：${REAL_EXP_MANIFEST}`)

  const before = realLibrarySnapshot()
  assert.ok(Object.keys(before).length > 0, '真实库快照为空，测试前提不成立')
  assert.ok(Object.keys(before).includes('file:manifest.json'), '真实库快照缺 manifest.json')

  // 本用例刻意不对真实 dataDir 调用 engram_recall / engram_record / shadowReport：
  // 读路径虽然设计为只读，但 readStore 在 manifest 损坏时会自愈写盘，不能用来证明「只读」。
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

  console.log('R2_REAL_LIB ' + JSON.stringify({
    files: Object.keys(before).length,
    manifest: before['file:manifest.json'],
    tempDirs: createdDirs.length,
  }))
})
