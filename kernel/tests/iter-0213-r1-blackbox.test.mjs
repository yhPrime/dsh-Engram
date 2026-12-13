/**
 * 迭代 0.21.3 · 第 1 轮 · 黑盒（只走工具入口）
 *
 * 验的是 0.21.3「主分类口径」：计划书-标签分类与召回治理 v1.2 §0.1 D1~D4、
 * §14 九项、§18.3、§21.1、§22 实施记录。
 *
 * 纪律：全部行为只经 engram_record / engram_recall 的 execute() 观察；除核对外落盘的
 * store（类型表 / 经验行）与 usage.jsonl 外，不 import 任何内核内部函数。
 * 文案判据直接取自计划书正文（§0.1 D1 定稿），不在这里复制粘贴一份「我以为的」。
 *
 * Run: node kernel/tests/iter-0213-r1-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools } from '../tools.js'
import { USAGE_FILE_NAME, readStore, readUsage, visibleExperiences } from '../store.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const newDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-0213-r1-${tag}-`))
const toolsIn = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, ...config })
const recordIn = (tools) => tools.find((tool) => tool.name === 'engram_record')
const recallIn = (tools) => tools.find((tool) => tool.name === 'engram_recall')
const rowsOf = (dir) => visibleExperiences(readStore(dir))

// §0.1 D1 定稿的「缺省回执」原文从计划书取；`typeName` 的反引号是 Markdown 装饰，去掉再比。
const PLAN_PATH = fileURLToPath(new URL('../../归档/计划书-2026-12-11/计划书/计划书-标签分类与召回治理-2026-11-14.md', import.meta.url))
const planText = fs.readFileSync(PLAN_PATH, 'utf8')
const hintLine = planText.split(/\r?\n/).find((line) => line.includes('缺省回执（未命中类型时）'))
const hintMatch = /「([^」]+)」/.exec(hintLine || '')
const D1_WARNING = (hintMatch === null ? '' : hintMatch[1]).replace(/`/g, '').trim()

console.log('计划书 §0.1 定稿缺省回执：')
console.log(`  「${D1_WARNING}」`)
console.log('')

// ① 连续 3 条不给 typeName：全落未分类、每条都带同一条 §0.1 D1 定稿文案、手动路径不归族。
await check('① 连续 3 条不给 typeName：全落未分类 + 每条回执文案 = §0.1 D1 定稿 + 无 routedCluster', () => {
  assert.ok(D1_WARNING.includes('本条未分类') && D1_WARNING.includes('typeName'), `计划书文案提取失败：${D1_WARNING}`)
  const dir = newDir('no-type-3')
  const record = recordIn(toolsIn(dir))
  const inputs = [
    { intent: '把季度表格按列排序后另存', action: '先备份再按列排序' },
    { intent: '给控制台表格加一列状态', action: '改列定义并重跑页面' },
    { intent: '导出 PDF 时中文字体丢失', action: '用内置字体嵌入后重导' },
  ]
  const receipts = inputs.map((input, index) => record.execute({ ...input, outcome: 'success', note: `第 ${index + 1} 条` }))
  for (const [index, receipt] of receipts.entries()) {
    assert.equal(receipt.typeName, '未分类', `第 ${index + 1} 条应落未分类，实际 ${receipt.typeName}`)
    assert.equal(receipt.typeWarning, D1_WARNING, `第 ${index + 1} 条回执文案与 §0.1 D1 定稿不一致：${JSON.stringify(receipt.typeWarning)}`)
    assert.equal(receipt.routedCluster, undefined, `第 ${index + 1} 条是手动记录，不该带 routedCluster：${JSON.stringify(receipt.routedCluster)}`)
  }
  const rows = rowsOf(dir)
  assert.equal(rows.length, 3, `应落 3 条可见经验，实际 ${rows.length}`)
  assert.ok(rows.every((row) => row.typeName === '未分类' && row.typeId === 'ty_other'), `三条都应是未分类/ty_other：${rows.map((row) => `${row.typeName}/${row.typeId}`).join('、')}`)
})

// ② 闭环：先不给类型 → 再按提示补 typeName（同 intent+action）→ 应就地 updated 且落到新类型。
await check('② 闭环：未分类提示 → 补 typeName 重记同 intent+action → 应 updated 且类型落到新类型', () => {
  const dir = newDir('close-loop')
  const record = recordIn(toolsIn(dir))
  const intent = '闭环验证：把一条未分类经验补上主分类'
  const action = '先不给类型记录，再补 typeName 重记'
  const first = record.execute({ intent, action, outcome: 'success' })
  assert.equal(first.typeName, '未分类', `首条应未分类，实际 ${first.typeName}`)
  assert.equal(first.typeWarning, D1_WARNING, '首条应给出 §0.1 D1 定稿提示')
  assert.equal(first.action, 'added')

  const second = record.execute({ intent, action, outcome: 'success', typeName: '闭环验证类型' })
  assert.equal(second.typeName, '闭环验证类型', `补 typeName 后类型应落新类型，实际 ${second.typeName}`)
  const afterSecond = rowsOf(dir).map((row) => `${row.id}:${row.typeName}:hits=${row.hits}`).join(' | ')
  assert.equal(second.action, 'updated', `补 typeName 应就地更新首条（${first.id}），实际 action=${second.action}、返回 id=${second.id}；库内可见行=[${afterSecond}]`)
  assert.equal(second.id, first.id, `应更新同一条：首条 ${first.id}，本次 ${second.id}；库内可见行=[${afterSecond}]`)
  const rows = rowsOf(dir)
  assert.equal(rows.length, 1, `闭环后应仍是一条经验，实际 ${rows.length} 条：${afterSecond}`)
  assert.equal(rows[0].typeName, '闭环验证类型', `唯一那条应挂到新类型，实际 ${rows[0].typeName}`)
})

// ③ 自动记录（origin='auto'）且显式给 typeName：尊重模型给的类型，不被低门槛路由覆盖。
await check('③ origin=auto 且显式给 typeName：尊重给定类型（路由命中也不覆盖）+ 无未分类提示', () => {
  const dir = newDir('auto-explicit')
  const tools = toolsIn(dir, { autoRouteMinScore: 0.0001 })
  const record = recordIn(tools)
  for (const index of [1, 2, 3]) {
    record.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: '只走工具入口验证自动记录归族', outcome: 'success', typeName: '测试迭代' })
  }
  // 对照：同一意图不给类型时，自动记录确实会命中路由（证明门槛/簇都活着，显式类型这一条才是有效对照）。
  const routed = record.execute({ intent: '黑盒测试：技能复用回执', action: '自动记录：不给类型', outcome: 'unknown', origin: 'auto' })
  assert.notEqual(routed.typeName, '未分类', `对照条应被自动路由归族，实际 ${routed.typeName}`)
  assert.ok(routed.routedCluster !== undefined, '对照条应带 routedCluster')

  const explicit = record.execute({ intent: '黑盒测试：技能复用回执', action: '自动记录：显式给类型', outcome: 'unknown', origin: 'auto', typeName: '开发' })
  assert.equal(explicit.typeName, '开发', `显式 typeName 被覆盖了：实际 ${explicit.typeName}（路由 ${JSON.stringify(explicit.routedCluster)}）`)
  assert.equal(explicit.routedCluster, undefined, `显式给类型时不该再跑路由：${JSON.stringify(explicit.routedCluster)}`)
  assert.equal(explicit.typeWarning, undefined, `显式给类型不该有未分类提示：${explicit.typeWarning}`)
  const saved = rowsOf(dir).find((row) => row.id === explicit.id)
  assert.ok(saved !== undefined && saved.typeName === '开发', `落盘类型应为 开发，实际 ${saved && saved.typeName}`)
})

// ④ typeName 空串 / 纯空格 / null：等同未给，且不新建空名类型。
await check('④ typeName="" / "   " / null：等同未给（未分类 + 定稿提示），不新建空名类型', () => {
  const dir = newDir('empty-name')
  const record = recordIn(toolsIn(dir))
  const cases = [
    { intent: '空串类型：整理会议纪要', action: '先把纪要按主题分组', typeName: '' },
    { intent: '纯空格类型：整理会议纪要附件', action: '先把附件按日期重命名', typeName: '   ' },
    { intent: 'null 类型：整理会议纪要归档', action: '先把归档目录建好', typeName: null },
  ]
  for (const [index, input] of cases.entries()) {
    const receipt = record.execute({ intent: input.intent, action: input.action, outcome: 'success', typeName: input.typeName })
    assert.equal(receipt.typeName, '未分类', `第 ${index + 1} 种空值应落未分类，实际 ${receipt.typeName}`)
    assert.equal(receipt.typeWarning, D1_WARNING, `第 ${index + 1} 种空值应给 §0.1 D1 定稿提示：${JSON.stringify(receipt.typeWarning)}`)
    assert.equal(receipt.typeCreated, undefined, `第 ${index + 1} 种空值不该建类型`)
  }
  const store = readStore(dir)
  assert.equal(store.types.length, 1, `空值不该新建类型，实际类型表：${store.types.map((type) => `${type.id}:${type.name}`).join(' | ')}`)
  assert.ok(store.types.every((type) => String(type.name).trim() !== ''), `类型表里出现空名类型：${JSON.stringify(store.types)}`)
  assert.ok(rowsOf(dir).every((row) => row.typeName === '未分类'), '三条空值记录都应落未分类')
})

// ⑤ 通用词：其他 / 通用 → generic-name → 未分类 + 提示，不新建同名类型。
await check('⑤ 通用词（其他 / 通用）→ 未分类 + 定稿提示，不新建同名类型', () => {
  const dir = newDir('generic-name')
  const record = recordIn(toolsIn(dir))
  const other = record.execute({ intent: '通用词探针：其他', action: '给类型名「其他」', outcome: 'success', typeName: '其他' })
  assert.equal(other.typeName, '未分类', `「其他」应归未分类，实际 ${other.typeName}`)
  assert.equal(other.typeWarning, D1_WARNING, `「其他」应给 §0.1 D1 定稿提示：${JSON.stringify(other.typeWarning)}`)

  const generic = record.execute({ intent: '通用词探针：通用', action: '给类型名「通用」', outcome: 'success', typeName: '通用' })
  const store = readStore(dir)
  const typeList = store.types.map((type) => `${type.id}:${type.name}`).join(' | ')
  assert.equal(generic.typeName, '未分类', `「通用」应视为通用词归未分类，实际 ${generic.typeName}、typeCreated=${generic.typeCreated}；类型表=[${typeList}]`)
  assert.equal(generic.typeWarning, D1_WARNING, `「通用」应给 §0.1 D1 定稿提示：${JSON.stringify(generic.typeWarning)}`)
  assert.ok(!store.types.some((type) => type.name === '其他' || type.name === '通用'), `通用词不该被建成类型：类型表=[${typeList}]`)
})

// ⑥ 类型数达上限（maxTypes 配小）：rejected 提示仍是「已归「未分类」」，不与 D1 的「补一次」新文案打架。
await check('⑥ maxTypes 达上限：rejected 提示含「已归「未分类」」，不出现「能分就再补一次」新文案', () => {
  const dir = newDir('max-types')
  const record = recordIn(toolsIn(dir, { maxTypes: 1 }))
  const first = record.execute({ intent: '类型上限探针：先建一个合法类型', action: '建第一个类型', outcome: 'success', typeName: '上限验证' })
  assert.equal(first.typeCreated, true, `第一个类型应能建出来，实际 typeName=${first.typeName} created=${first.typeCreated} warning=${first.typeWarning}`)
  const second = record.execute({ intent: '类型上限探针：再建第二个类型', action: '建第二个类型', outcome: 'success', typeName: '超限类型' })
  const warning = String(second.typeWarning || '')
  assert.equal(second.typeName, '未分类', `超限类型应落未分类，实际 ${second.typeName}`)
  assert.equal(second.typeCreated, undefined, '超限时不该建类型')
  assert.ok(warning.includes('已归「未分类」'), `超限提示应说明已归未分类，实际：${JSON.stringify(second.typeWarning)}`)
  assert.ok(warning.includes('类型上限'), `超限提示应说明原因（类型上限），实际：${JSON.stringify(second.typeWarning)}`)
  assert.ok(!warning.includes('本条未分类'), `超限提示不该混入 D1 的「本条未分类」文案：${JSON.stringify(second.typeWarning)}`)
  assert.ok(!warning.includes('能分就再补一次'), `超限提示不该混入「能分就再补一次」新文案：${JSON.stringify(second.typeWarning)}`)
  assert.ok(!readStore(dir).types.some((type) => type.name === '超限类型'), '超限类型不该落进类型表')
})

// ⑦-a usage.jsonl 每行可 JSON.parse，且记录形态稳定。
await check('⑦-a usage.jsonl 每行 JSON.parse 通过；每行有 tool/at，且 record 与 recall 行都在', () => {
  const dir = newDir('usage-parse')
  const tools = toolsIn(dir)
  const record = recordIn(tools)
  const recall = recallIn(tools)
  record.execute({ intent: '日志解析探针：记录一条', action: '写一条经验', outcome: 'success', typeName: '测试迭代' })
  recall.execute({ intent: '日志解析探针：记录一条' })
  const file = path.join(dir, USAGE_FILE_NAME)
  const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '')
  assert.ok(raw.length >= 2, `usage.jsonl 行数应 ≥2，实际 ${raw.length}`)
  const parsed = raw.map((line, index) => {
    try {
      return JSON.parse(line)
    } catch (error) {
      throw new Error(`第 ${index + 1} 行 JSON.parse 失败：${String(error && error.message)}｜${line.slice(0, 160)}`)
    }
  })
  assert.ok(parsed.every((row) => typeof row.tool === 'string' && row.tool !== ''), '每行都应有 tool')
  assert.ok(parsed.every((row) => typeof row.at === 'string' && new Date(row.at).toISOString() === row.at), '每行 at 都应是合法 ISO')
  assert.ok(parsed.some((row) => row.tool === 'engram_record'), '应至少有一条 engram_record 行')
  assert.ok(parsed.some((row) => row.tool === 'engram_recall'), '应至少有一条 engram_recall 行')
  assert.equal(readUsage(dir, 1000).length, parsed.length, 'readUsage 读回的行数应与原始行数一致（无损坏行）')
})

// ⑦-b shadow 只在 tagShadow 开时出现；字段类型正确；只落 top5 id，不写正文。
await check('⑦-b usage.shadow 仅 tagShadow 开时出现：overlapAt5 数字、tagTop/typeTop 为 ≤5 个 id 字符串', () => {
  const dir = newDir('shadow')
  const tools = toolsIn(dir)
  const record = recordIn(tools)
  const recall = recallIn(tools)
  for (const index of [0, 1, 2, 3]) {
    record.execute({ intent: `代码校验：给插件加召回字段第 ${index} 条`, action: '改 tools.js 并跑校验', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  }
  const onIntent = '代码校验：给插件加召回字段（开影子）'
  const offIntent = '代码校验：给插件加召回字段（关影子）'
  const onPayload = recall.execute({ intent: onIntent, tagShadow: true, detail: true })
  const offPayload = recall.execute({ intent: offIntent, detail: true })
  assert.ok(onPayload.tagShadow !== undefined, 'tagShadow=true 时返回体应有 tagShadow')
  assert.equal(offPayload.tagShadow, undefined, '未开 tagShadow 时返回体不该有 tagShadow')

  const usageRows = readUsage(dir, 1000)
  const onRow = usageRows.find((row) => row.tool === 'engram_recall' && row.intent === onIntent)
  const offRow = usageRows.find((row) => row.tool === 'engram_recall' && row.intent === offIntent)
  assert.ok(onRow !== undefined && offRow !== undefined, '两条 recall 的 usage 行都应存在')
  assert.equal(offRow.shadow, undefined, `未开影子时 usage 行不该有 shadow：${JSON.stringify(offRow)}`)
  assert.ok(usageRows.filter((row) => row.tool === 'engram_record').every((row) => row.shadow === undefined), 'engram_record 行不该有 shadow')
  assert.ok(onRow.shadow !== undefined, `开影子时 usage 行缺 shadow：${JSON.stringify(onRow)}`)
  assert.ok(!('tagShadow' in onRow), 'usage 落盘字段叫 shadow，不该叫 tagShadow')

  const shadow = onRow.shadow
  assert.equal(typeof shadow.overlapAt5, 'number', `overlapAt5 应为数字：${typeof shadow.overlapAt5}`)
  assert.ok(Number.isInteger(shadow.overlapAt5) && shadow.overlapAt5 >= 0 && shadow.overlapAt5 <= 5, `overlapAt5 应为 0..5 整数：${shadow.overlapAt5}`)
  for (const field of ['tagTop', 'typeTop']) {
    assert.ok(Array.isArray(shadow[field]), `${field} 应为数组：${JSON.stringify(shadow[field])}`)
    assert.ok(shadow[field].length <= 5, `${field} 只应落 top5，实际 ${shadow[field].length}`)
  }
  const allIds = [...shadow.tagTop, ...shadow.typeTop]
  assert.ok(allIds.length > 0, '影子应记到 id（本例库里有匹配记录）')
  assert.ok(allIds.every((id) => typeof id === 'string' && /^ex_[0-9a-z]+$/i.test(id)), `影子只该落经验 id 字符串，实际：${JSON.stringify(allIds)}`)
  assert.ok(!JSON.stringify(shadow).includes('"intent"'), 'usage.shadow 不该写候选正文/意图')

  // 与当次返回体逐项对齐：usage 里是 top5 id，返回体里是候选对象。
  assert.deepEqual(shadow.tagTop, (onPayload.tagShadow.tagTop || []).map((item) => item.id).slice(0, 5))
  assert.deepEqual(shadow.typeTop, (onPayload.tagShadow.typeRoutingTop || []).slice(0, 5))
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
