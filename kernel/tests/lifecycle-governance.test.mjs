/**
 * 经验与技能时效治理（P0）测试
 *  - 旧库兼容：缺新字段的旧记录读得出来、读路径不改写文件；
 *  - 字段归一化：volatility 默认 semi、reviewAfter 推算、appliesTo 归一；
 *  - 召回门控：deleted/superseded/retired 默认排除；stale 降权且排 active 之后；
 *  - engram_review：due / verify / stale / retire / revive 状态转换（经验 + 技能）；
 *  - 排序不看类型：同样的时效数据，换类型不改变 active/stale 顺序。
 * Run: node kernel/tests/lifecycle-governance.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from '../engine.js'
import { rankExperiences, readStore, writeStore } from '../store.js'
import { lifecycleMetaOf, freshnessOf, applicabilityOf, HALF_LIFE_DAYS } from '../retrieval.js'
import { createSkill, readSkillBySlug } from '../skills.js'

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
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-life-')), '.exp')
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString()
let idSeq = 0

function seedRow(overrides = {}) {
  idSeq += 1
  return {
    id: `ex_seed_${idSeq}`,
    ts: iso(1),
    lastSeenAt: iso(1),
    intent: '给研学课 PPT 插一页过渡页',
    action: `做法${idSeq}`,
    outcome: 'success',
    G: 0.8,
    GOutcome: 0.8,
    GSource: 'outcome',
    typeId: 'ty_ppt',
    typeName: 'PPT / 课件',
    deleted_at: null,
    superseded_by: null,
    ...overrides,
  }
}

function writeStoreFile(dir, rows, types) {
  fs.mkdirSync(dir, { recursive: true })
  const payload = {
    version: 1,
    types: types || [
      { id: 'ty_ppt', name: 'PPT / 课件', description: '' },
      { id: 'ty_doc', name: '文档 / 教案', description: '' },
      { id: 'ty_other', name: '未分类', description: '', system: true },
    ],
    experiences: rows,
  }
  const file = path.join(dir, 'exp-lib.json')
  fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  return file
}

check('旧库兼容：缺新字段照常读，读路径不改写文件、不批量补字段', () => {
  const dir = newDir()
  const file = writeStoreFile(dir, [seedRow({ id: 'ex_old' })])
  const before = fs.readFileSync(file, 'utf8')
  const store = readStore(dir)
  assert.equal(store.experiences.length, 1)
  const row = store.experiences[0]
  assert.equal('volatility' in row, false, '读路径不能批量补字段')
  assert.equal('reviewAfter' in row, false)
  assert.equal(fs.readFileSync(file, 'utf8'), before, '纯读不能改写旧库文件')
  const meta = lifecycleMetaOf(row)
  assert.equal(meta.volatility, 'semi', '旧经验默认 semi')
  assert.equal(meta.lifecycle, 'active')
  assert.equal(meta.lastVerifiedAt, null, '不把 ts 当成已验证时间')
  assert.ok(Number.isFinite(Date.parse(meta.reviewAfter)), '没有 reviewAfter 时按锚点 + 半衰期推算')
  assert.equal(meta.reviewDue, false)
})

check('字段归一化：volatility / reviewAfter / appliesTo 边界值', () => {
  assert.equal(lifecycleMetaOf({ volatility: 'PERISHABLE' }).volatility, 'perishable')
  assert.equal(lifecycleMetaOf({ volatility: '乱写' }).volatility, 'semi')
  assert.equal(lifecycleMetaOf({ lastVerifiedAt: '不是时间' }).lastVerifiedAt, null)
  assert.equal(lifecycleMetaOf({ reviewAfter: '2026-01-01T00:00:00.000Z' }).reviewAfter, '2026-01-01T00:00:00.000Z')
  assert.equal(lifecycleMetaOf({ appliesTo: {} }).appliesTo, null)
  assert.deepEqual(
    lifecycleMetaOf({ appliesTo: { models: [' m1 '], tools: ['t'], environment: 'Windows' } }).appliesTo,
    { models: ['m1'], tools: ['t'], environment: 'Windows' },
  )
})

check('freshness：半衰期指数衰减，stable > semi > perishable（同年龄）', () => {
  const age = HALF_LIFE_DAYS.semi
  const semi = freshnessOf({ volatility: 'semi', lastVerifiedAt: iso(age) })
  const stable = freshnessOf({ volatility: 'stable', lastVerifiedAt: iso(age) })
  const perishable = freshnessOf({ volatility: 'perishable', lastVerifiedAt: iso(age) })
  assert.ok(Math.abs(semi - 0.5) < 0.01, `semi 半衰期应≈0.5，实际 ${semi}`)
  assert.ok(stable > semi && semi > perishable, `${stable} > ${semi} > ${perishable}`)
  assert.equal(freshnessOf({}), 1, '没有时间锚点时不假装过期')
})

check('applicability：unscoped / match / partial / mismatch', () => {
  assert.equal(applicabilityOf({}), 'unscoped')
  assert.equal(applicabilityOf({ appliesTo: { tools: ['dsh-engram@0.19.46'] } }), 'unscoped', '当前环境未知时不硬拦')
  assert.equal(applicabilityOf({ appliesTo: { tools: ['dsh-engram@0.19.46'] } }, { tools: ['dsh-engram@0.19.46'] }), 'match')
  assert.equal(applicabilityOf({ appliesTo: { tools: ['dsh-engram@0.19.46'] } }, { tools: ['dsh-engram@0.20.0'] }), 'mismatch')
  assert.equal(applicabilityOf(
    { appliesTo: { models: ['flash'], tools: ['dsh-engram@0.19.46'] } },
    { models: ['pro'], tools: ['dsh-engram@0.19.46'] },
  ), 'partial')
})

check('engram_record：volatility / appliesTo / reviewAfter / reviewNote 落库', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({
    intent: '给研学课 PPT 插一页过渡页',
    action: '克隆相邻页再改字',
    outcome: 'success',
    type: 'PPT / 课件',
    volatility: 'perishable',
    appliesTo: { tools: ['dsh-engram@0.19.46'], environment: 'Windows' },
    reviewAfter: '2027-01-01T00:00:00.000Z',
    reviewNote: '先按旧流程记着',
  })
  assert.equal(made.action, 'added')
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  assert.equal(row.volatility, 'perishable')
  assert.equal(row.reviewAfter, '2027-01-01T00:00:00.000Z')
  assert.deepEqual(row.appliesTo, { models: [], tools: ['dsh-engram@0.19.46'], environment: 'Windows' })
  assert.equal(row.review_note, '先按旧流程记着')
  assert.equal('lastVerifiedAt' in row, false, '记录不等于验证')
})

check('召回门控：stale 降权排在 active 之后；retired/superseded/deleted 默认不出现', () => {
  const dir = newDir()
  writeStoreFile(dir, [
    seedRow({ id: 'ex_active_1', action: '做法甲' }),
    seedRow({ id: 'ex_active_2', action: '做法乙' }),
    seedRow({ id: 'ex_active_3', action: '做法丙' }),
    seedRow({ id: 'ex_stale', action: '旧做法丁', stale_at: iso(5), stale_reason: 'review-due' }),
    seedRow({ id: 'ex_retired', action: '退休做法', retired_at: iso(2), retired_reason: 'manual' }),
    seedRow({ id: 'ex_superseded', action: '被取代做法', superseded_by: 'ex_active_1' }),
    seedRow({ id: 'ex_deleted', action: '已删除做法', deleted_at: iso(1) }),
  ])
  const store = readStore(dir)
  const result = rankExperiences(store, '给研学课 PPT 插一页过渡页', 8, { routing: 'off' })
  const ids = result.candidates.flatMap((candidate) => candidate.evidence.map((evidence) => evidence.id))
  for (const hidden of ['ex_retired', 'ex_superseded', 'ex_deleted']) assert.equal(ids.includes(hidden), false, `${hidden} 不该出现在默认召回`)
  const stale = result.candidates.find((candidate) => candidate.action === '旧做法丁')
  assert.ok(stale !== undefined, 'stale 默认返回（只降权，不隐藏）')
  assert.equal(stale.lifecycle, 'stale')
  assert.ok(Number.isFinite(stale.freshness))
  assert.ok(typeof stale.lifecycle_note === 'string' && stale.lifecycle_note.includes('条件不匹配'))
  const staleIndex = result.candidates.indexOf(stale)
  assert.ok(staleIndex >= 3, `有 3 条 active 时 stale 不能进 top3，实际序号 ${staleIndex}`)
  assert.ok(result.lifecycleNote.includes('stale'))
})

check('engram_review 状态转换：verify → stale → retire → revive（经验）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({ intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success', type: 'PPT / 课件' })
  const id = made.id

  const verified = engine.review({ action: 'verify', id, note: '今天核对仍有效' })
  assert.equal(verified.lifecycle, 'active')
  assert.ok(Number.isFinite(Date.parse(verified.lastVerifiedAt)))
  assert.ok(Date.parse(verified.reviewAfter) > Date.now())

  const stale = engine.review({ action: 'stale', id, reason: 'review-due' })
  assert.equal(stale.lifecycle, 'stale')
  let row = readStore(dir).experiences.find((item) => item.id === id)
  assert.equal(row.stale_reason, 'review-due')
  assert.ok(!row.retired_at, 'stale 不删除、不退休')

  const retired = engine.review({ action: 'retire', id, note: '确认命令已变' })
  assert.equal(retired.lifecycle, 'retired')
  const recallAfterRetire = rankExperiences(readStore(dir), '给研学课 PPT 插一页过渡页', 8, { routing: 'off' })
  const retiredIds = recallAfterRetire.candidates.flatMap((candidate) => candidate.evidence.map((evidence) => evidence.id))
  assert.equal(retiredIds.includes(id), false, 'retired 默认不召回')

  assert.throws(() => engine.review({ action: 'revive', id }), /需要 note/, 'revive 必须有理由')
  const revived = engine.review({ action: 'revive', id, note: '新环境仍适用' })
  assert.equal(revived.lifecycle, 'active')
  row = readStore(dir).experiences.find((item) => item.id === id)
  assert.equal(row.retired_at, null)
  assert.equal(row.stale_at, null)
  assert.ok(Number.isFinite(Date.parse(row.lastVerifiedAt)))
})

check('engram_review：due 列出到期经验；verify 技能更新 meta', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const old = engine.record({ intent: '旧任务', action: '旧做法', outcome: 'success', type: '未分类', volatility: 'semi' })
  // 直接写半年前的 lastVerifiedAt（模拟历史库），再查 due。
  const store = readStore(dir)
  const target = store.experiences.find((item) => item.id === old.id)
  target.lastVerifiedAt = iso(200)
  target.reviewAfter = iso(20)
  writeStore(dir, store)

  const due = engine.review({ action: 'due' })
  assert.ok(due.rows.some((item) => item.id === old.id), JSON.stringify(due))
  assert.ok(due.total >= 1)

  createSkill(dir, { slug: 'verify-demo', name: '验证演示', description: '测试', body: '# 何时用\n测试', typeName: '代码 / 插件' })
  const skillOut = engine.review({ action: 'verify', id: 'skill:verify-demo', note: '在 0.20 上跑过' })
  assert.equal(skillOut.lifecycle, 'active')
  const skill = readSkillBySlug(dir, 'verify-demo')
  assert.ok(Number.isFinite(Date.parse(skill.meta.lastVerifiedAt)))
  assert.equal(skill.meta.verifiedBy, 'manual')
  assert.equal(skill.meta.review_note, '在 0.20 上跑过')
})

check('类型不参与新排序：换类型不改变 active 在 stale 之前', () => {
  const build = (staleType, activeType) => {
    const dir = newDir()
    writeStoreFile(dir, [
      seedRow({ id: 'ex_a', action: '做法甲', typeId: activeType.id, typeName: activeType.name }),
      seedRow({ id: 'ex_s', action: '旧做法', typeId: staleType.id, typeName: staleType.name, stale_at: iso(3) }),
    ])
    return rankExperiences(readStore(dir), '给研学课 PPT 插一页过渡页', 8, { routing: 'off' })
      .candidates.map((candidate) => candidate.action)
  }
  const ppt = { id: 'ty_ppt', name: 'PPT / 课件' }
  const doc = { id: 'ty_doc', name: '文档 / 教案' }
  assert.deepEqual(build(ppt, doc), build(doc, ppt), '同样的时效数据换类型，顺序必须一致')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
