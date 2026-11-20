/**
 * 0.20.0 第二轮独立复验 · 修复回归 + 扩展边界
 *
 * 第一轮已修的 7 项由 audit-020-adversarial.test.mjs 守卫；本文件专门盯：
 *  - 修复本身是否留了边（数组修了、字符串没修；stale_at 查了、reviewAfter 到期没查）；
 *  - 修复带来的行为变化（retired 拒绝 verify/stale、revive 前置条件）是否自洽；
 *  - 新扩展场景（时间字符串空白、labels 追加的缺面提示、due 全局预算）。
 *
 * 不加入 npm test；【复现】在修复前是红的。
 * Run: node kernel/tests/audit-020-round2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from '../engine.js'
import { readStore, writeStore } from '../store.js'
import { normalizeIsoDate } from '../retrieval.js'
import { createSkill, readSkillBySlug, updateSkillMeta } from '../skills.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit020r2-')), '.exp')
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString()

/* -------------------------------------------------------------------------- */
/* 【守卫】第一轮修复的验收（防止回退）                                        */
/* -------------------------------------------------------------------------- */

check('守卫：9 标签回执 = 实际落盘 8 个，并点名被截断的标签；8 个不提示', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  // 0.38.1 族即动作：action 面标签（提交/推送/校验…）写入即剥离，压 8 上限改用 主题/质量 标签。
  const nine = ['问答', '社交', '交易', '研学课', '思政', '互动推演', '史实核校', '假绿', '负控']
  const nineOut = engine.record({ intent: '九标签复验', action: '一次写九个', outcome: 'success', typeName: '开发', context: nine })
  const row = readStore(dir).experiences.find((item) => item.id === nineOut.id)
  assert.deepEqual(nineOut.tags, row.context)
  assert.equal(row.context.length, 8)
  assert.match(String(nineOut.tagWarning), /最多保留 8 个/)
  assert.match(String(nineOut.tagWarning), /负控/)

  const eight = nine.slice(0, 8)
  const eightOut = engine.record({ intent: '八标签复验', action: '一次写八个', outcome: 'success', typeName: '开发', context: eight })
  assert.equal(eightOut.tagWarning, undefined, '没有溢出却给了截断提示')
})

check('守卫：重记全非法数组保留旧标签；显式空数组仍然清空', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: '标签保留复验', action: '先写两个', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  engine.record({ intent: '标签保留复验', action: '先写两个', outcome: 'success', typeName: '开发', context: ['engram-ui'] })
  let row = readStore(dir).experiences.find((item) => item.id === first.id)
  // 0.38：代码 不再是对象标签，写入后保留为主题标签；全非法数组仍应保留旧标签。
  // 0.38.1 族即动作：校验 是 action 面标签，落库前剥离，旧标签里只剩 代码。
  assert.deepEqual(row.context, ['代码'], '全非法数组把旧标签清掉了')
  assert.ok(!row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')

  engine.record({ intent: '标签保留复验', action: '先写两个', outcome: 'success', typeName: '开发', context: [] })
  row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, [], '显式空数组应当清空')
})

check('守卫：appliesTo 字符串归一后，mismatch 默认隐藏、includeMismatched 可查', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({ intent: '范围归一复验', action: '模型匹配', outcome: 'success', typeName: '开发', appliesTo: { models: 'deepseek-flash' } })
  const madeRow = readStore(dir).experiences.find((item) => item.id === made.id)
  assert.deepEqual(madeRow.appliesTo.models, ['deepseek-flash'], '字符串 models 没归一')

  // 直接写两条（避免同意图不同作为互相取代），只验证召回门控。
  const dir2 = newDir()
  const baseRow = (id, action, appliesTo) => ({
    id,
    intent: '范围匹配召回复验',
    action,
    outcome: 'success',
    G: 1,
    GOutcome: 1,
    GSource: 'outcome',
    typeId: 'ty_dev',
    typeName: '开发',
    ts: iso(1),
    lastSeenAt: iso(1),
    appliesTo,
  })
  writeStore(dir2, {
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }, { id: 'ty_other', name: '未分类', system: true }],
    experiences: [baseRow('ex_match', '模型匹配', { models: ['deepseek-flash'], tools: [], environment: '' }), baseRow('ex_mismatch', '模型不匹配', { models: ['other-model'], tools: [], environment: '' })],
  })
  const local = createEngine({ dataDir: dir2 })
  const hidden = local.recall({ intent: '范围匹配召回复验', limit: 5, all: true, currentEnv: { models: ['deepseek-flash'] } })
  const hiddenIds = hidden.candidates.flatMap((candidate) => candidate.evidence.map((evidence) => evidence.id))
  assert.ok(hiddenIds.includes('ex_match'), '匹配的没返回')
  assert.equal(hiddenIds.includes('ex_mismatch'), false, 'mismatch 默认没隐藏')
  assert.equal(hidden.applicabilityFiltered, 1)

  const shown = local.recall({ intent: '范围匹配召回复验', limit: 5, all: true, currentEnv: { models: ['deepseek-flash'] }, includeMismatched: true })
  assert.ok(shown.candidates.some((candidate) => candidate.evidence.some((evidence) => evidence.id === 'ex_mismatch')), 'includeMismatched 没带出来')
})

check('守卫：非法 reviewAfter 明确报错，且不产生行 / 不改复核时间', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  // 0.38 记录门槛会拒收裸标识符，这里用可复用动作描述，确保测的是 reviewAfter 校验本身。
  assert.throws(() => engine.record({ intent: '非法时间复验', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', reviewAfter: '不是日期' }), /reviewAfter/)
  assert.equal(readStore(dir).experiences.length, 0, '非法 reviewAfter 仍写了行')

  const made = engine.record({ intent: '合法时间复验', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发' })
  const before = readStore(dir).experiences.find((item) => item.id === made.id).lastVerifiedAt
  assert.throws(() => engine.review({ action: 'verify', id: made.id, reviewAfter: '不是日期' }), /reviewAfter/)
  const after = readStore(dir).experiences.find((item) => item.id === made.id)
  assert.equal(after.lastVerifiedAt, before, '报错后仍改了 lastVerifiedAt')
})

check('守卫：技能 reason 枚举校验（合法保留，非法回退 manual）', () => {
  const dir = newDir()
  createSkill(dir, { slug: 'r2-skill', name: '复验技能', description: 'd', body: '# 何时用\nx', typeName: '开发' })
  const engine = createEngine({ dataDir: dir })
  engine.review({ action: 'stale', id: 'skill:r2-skill', reason: 'review-due' })
  assert.equal(readSkillBySlug(dir, 'r2-skill').meta.stale_reason, 'review-due')
  engine.review({ action: 'revive', id: 'skill:r2-skill', note: '复验' })
  engine.review({ action: 'stale', id: 'skill:r2-skill', reason: '乱写原因' })
  assert.equal(readSkillBySlug(dir, 'r2-skill').meta.stale_reason, 'manual')
})

check('守卫：retired 拒绝 verify/stale；revive 需 note；retire→revive 可恢复', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({ intent: '退休边界复验', action: '先记', outcome: 'success', typeName: '开发' })
  engine.review({ action: 'retire', id: made.id, note: '退休' })
  assert.throws(() => engine.review({ action: 'verify', id: made.id }), /已退休/)
  assert.throws(() => engine.review({ action: 'stale', id: made.id }), /已退休/)
  assert.throws(() => engine.review({ action: 'revive', id: made.id }), /需要 note/)
  const revived = engine.review({ action: 'revive', id: made.id, note: '恢复' })
  assert.equal(revived.lifecycle, 'active')
  assert.throws(() => engine.review({ action: 'revive', id: made.id, note: '再恢复' }), /不需要 revive/)
})

check('守卫：due 的 limit 是全局上限（经验+技能合计）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const oldIso = iso(200)
  for (let i = 0; i < 3; i += 1) {
    const made = engine.record({ intent: `到期复验 ${i}`, action: `旧做法 ${i}`, outcome: 'success', typeName: '开发' })
    const store = readStore(dir)
    store.experiences.find((item) => item.id === made.id).reviewAfter = oldIso
    writeStore(dir, store)
  }
  createSkill(dir, { slug: 'due-r2', name: '到期技能', description: 'd', body: '# 何时用\nx', typeName: '开发' })
  updateSkillMeta(dir, 'due-r2', { reviewAfter: oldIso })

  const one = engine.review({ action: 'due', limit: 1 })
  assert.ok(one.total <= 1, `limit=1 返回 ${one.total}`)
  const two = engine.review({ action: 'due', limit: 2 })
  assert.ok(two.total <= 2, `limit=2 返回 ${two.total}`)
  const four = engine.review({ action: 'due', limit: 4 })
  assert.ok(four.total <= 4 && four.skills.length >= 1, '预算够时技能应出现')
})

/* -------------------------------------------------------------------------- */
/* 【复现】revive 与 lifecycle=stale 不自洽（只有 reviewAfter 到期、无 stale_at） */
/* -------------------------------------------------------------------------- */

check('复现：reviewAfter 已过（lifecycle=stale）时 revive 不应报「不是 stale」', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({ intent: '到期恢复复验', action: '先记一条', outcome: 'success', typeName: '开发', reviewAfter: iso(1) })
  const out = engine.review({ action: 'revive', id: made.id, note: '这条已经到期，恢复使用' })
  assert.equal(out.lifecycle, 'active')
})

/* -------------------------------------------------------------------------- */
/* 【复现】context 传字符串且全非法时，仍会静默清空旧标签（数组已修、字符串没修） */
/* -------------------------------------------------------------------------- */

check('复现：context 传字符串且全非法时也应保留旧标签（与数组路径一致）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: '字符串清空复验', action: '先写两个', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  const second = engine.record({ intent: '字符串清空复验', action: '先写两个', outcome: 'success', typeName: '开发', context: 'engram-ui' })
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.ok(
    row.context.length > 0 || /清空|替换|旧标签/.test(String(second.tagWarning || '')),
    `字符串全非法把旧标签清成 ${JSON.stringify(row.context)}，tagWarning=${JSON.stringify(second.tagWarning)}`,
  )
})

/* -------------------------------------------------------------------------- */
/* 【守卫】reviewAfter 首尾空白不改变时区语义（0.20 已修，改为守卫）             */
/* -------------------------------------------------------------------------- */

check('守卫：reviewAfter 前后空白不应改变时间语义（先 trim 再解析）', () => {
  assert.equal(normalizeIsoDate('2026-11-20 '), normalizeIsoDate('2026-11-20'), '尾部空白把 UTC 午夜解析成本地午夜')
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const plain = engine.record({ intent: '空白时间 A', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', reviewAfter: '2026-11-20' })
  const spaced = engine.record({ intent: '空白时间 B', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', reviewAfter: ' 2026-11-20 ' })
  const a = readStore(dir).experiences.find((item) => item.id === plain.id).reviewAfter
  const b = readStore(dir).experiences.find((item) => item.id === spaced.id).reviewAfter
  assert.equal(b, a, `同一日期因空白落成不同时间：${a} vs ${b}`)
})

/* -------------------------------------------------------------------------- */
/* 【守卫】labels 追加按「旧 + 新」最终落盘标签判断，不误报缺面（0.38：动作面非必填）*/
/* -------------------------------------------------------------------------- */

check('守卫：labels 追加后标签落盘正确、不误报缺面', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: 'labels 提示复验', action: '同做法改页面', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  const out = engine.record({ intent: 'labels 提示复验', action: '同做法改页面', outcome: 'success', typeName: '开发', labels: ['负控'] })
  assert.equal(out.id, first.id)
  // 0.38：object 面退休，代码 作为主题标签保留；labels 走追加语义。
  // 0.38.1 族即动作：校验 属 action 面，落库前剥离，只剩 代码 与追加的 负控。
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  assert.deepEqual(row.context, ['代码', '负控'])
  assert.ok(!row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  // 0.38 动作面不再必填（拍板①），有代码/负控 时不产生任何缺面告警。
  assert.equal(out.tagWarning, undefined, `不应再缺面告警：${out.tagWarning}`)
  assert.doesNotMatch(String(out.tagWarning), /对象标签/)

  // labels 只给 action 面时：剥离后为空，同样不误报缺面。
  const actionOnly = engine.record({ intent: '动作面剥离复验', action: '同做法改页面', outcome: 'success', typeName: '开发', labels: ['推送'] })
  const actionRow = readStore(dir).experiences.find((item) => item.id === actionOnly.id)
  assert.deepEqual(actionRow.context, [], 'action 面标签应在落库前剥离')
  assert.equal(actionOnly.tagWarning, undefined, `action 面剥离不该报缺面：${actionOnly.tagWarning}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是第二轮复验报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
