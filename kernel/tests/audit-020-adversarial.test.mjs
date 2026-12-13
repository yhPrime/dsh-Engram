/**
 * 0.20.0 独立审计 · 时效治理 / 标签写入 / 环境门控 / 标签影子（复现 + 守卫）
 *
 * 这个文件是审计产物，**不加入 npm test**：
 *  - 每条都以当前实现为「被测对象」，标注【守卫】的通过、【复现】的是已报 BUG/风险；
 *  - 复现用例按计划书/工具描述应然行为断言，因此在修复前是红的；
 *  - 修完后再跑本文件应全绿（修复验收）。
 *
 * Run: node kernel/tests/audit-020-adversarial.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from '../engine.js'
import { rankExperiences, readStore, writeStore } from '../store.js'
import { lifecycleOf, reviewDueOf } from '../retrieval.js'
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

const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit020-')), '.exp')
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString()
const oldIso = new Date(Date.now() - 200 * 86400000).toISOString()

let idSeq = 0
function seedRow(overrides = {}) {
  idSeq += 1
  return {
    id: `ex_audit_${idSeq}`,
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
    ...overrides,
  }
}

function writeLegacyStore(dir, rows) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [
      { id: 'ty_ppt', name: 'PPT / 课件', description: '' },
      { id: 'ty_dev', name: '开发', description: '' },
      { id: 'ty_other', name: '未分类', description: '', system: true },
    ],
    experiences: rows,
  }, null, 2), 'utf8')
}

/* -------------------------------------------------------------------------- */
/* 【守卫】生命周期与时效排序                                                  */
/* -------------------------------------------------------------------------- */

check('守卫：生命周期优先级 deleted > superseded > retired > stale > active', () => {
  const now = new Date()
  assert.equal(lifecycleOf({ deleted_at: 'x', superseded_by: 'y', retired_at: 'z', stale_at: 'w' }, { now }), 'deleted')
  assert.equal(lifecycleOf({ superseded_by: 'y', retired_at: 'z', stale_at: 'w' }, { now }), 'superseded')
  assert.equal(lifecycleOf({ retired_at: 'z', stale_at: 'w' }, { now }), 'retired')
  assert.equal(lifecycleOf({ stale_at: 'w' }, { now }), 'stale')
  assert.equal(lifecycleOf({}, { now }), 'active')
})

check('守卫：reviewAfter 边界（等于 now 算到期，未来 1 秒不算）', () => {
  const now = new Date()
  assert.equal(reviewDueOf({ reviewAfter: now.toISOString() }, { now }), true)
  assert.equal(reviewDueOf({ reviewAfter: new Date(now.getTime() + 1000).toISOString() }, { now }), false)
})

check('守卫：stale 不压 active（limit=1 时 stale 再高 G 也不能占首条）', () => {
  const dir = newDir()
  writeLegacyStore(dir, [
    seedRow({ id: 'ex_active', action: '活跃做法', G: 0.1 }),
    seedRow({ id: 'ex_stale', action: '待复核做法', G: 1, stale_at: iso(2), stale_reason: 'manual' }),
  ])
  const result = rankExperiences(readStore(dir), '给研学课 PPT 插一页过渡页', 1, { routing: 'off' })
  assert.equal(result.candidates.length, 1)
  assert.equal(result.candidates[0].action, '活跃做法', 'stale 抢了 top1')
})

check('守卫：freshness 只影响排序，不改 G / advantage / rank_score', () => {
  const build = (lastVerifiedAt) => {
    const dir = newDir()
    writeLegacyStore(dir, [seedRow({ id: 'ex_f', lastVerifiedAt })])
    return { store: readStore(dir), result: rankExperiences(readStore(dir), '给研学课 PPT 插一页过渡页', 5, { routing: 'off' }) }
  }
  const fresh = build(iso(1))
  const old = build(iso(400))
  assert.equal(fresh.store.experiences[0].G, old.store.experiences[0].G, 'G 被 freshness 改写')
  assert.equal(fresh.result.candidates[0].advantage, old.result.candidates[0].advantage, 'advantage(Â) 被 freshness 改写')
  assert.equal(fresh.result.candidates[0].rank_score, old.result.candidates[0].rank_score, 'rank_score 被 freshness 改写')
  assert.ok(fresh.result.candidates[0].freshness > old.result.candidates[0].freshness, 'freshness 没算出来')
})

/* -------------------------------------------------------------------------- */
/* 【守卫】标签写入：别名归一 / 实例名拒绝 / 8 上限内正常                       */
/* -------------------------------------------------------------------------- */

check('守卫：别名归一（交友/生意）+ 实例名拒收 + 对象面退休（代码/ppt 保留为主题）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({
    intent: '别名归一审计',
    action: '一次写入四个旧标签',
    outcome: 'success',
    typeName: '开发',
    context: ['DSH-Engram', 'EigenFlux', '交友', '生意', 'ppt'],
    labels: ['校验', '代码'],
  })
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  // 0.38 已改：object 面已物理删除，代码/ppt 不再按对象标签丢弃，改为普通主题标签落盘；
  // EigenFlux 的原别名目标（智能体平台）随对象面一起删除，现按原词保留。
  // DSH-Engram 仍按项目实例名拒收，交友/生意 继续按别名归一成 社交/交易。
  // 0.38.1 族即动作：校验 属已登记 action 面，落库前剥离，不再出现在 context / 回执 tags。
  assert.deepEqual(row.context, ['EigenFlux', '社交', '交易', 'ppt', '代码'])
  assert.ok(!row.context.includes('校验'), 'action 面标签 校验 不该落进 context')
  assert.deepEqual(made.tagsRejected, ['DSH-Engram'])
})

check('守卫：项目实例名 / 版本 / 路径 / 提交号写入被拒且不落盘', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({
    intent: '实例名标签审计',
    action: '尝试写实例名与路径',
    outcome: 'success',
    typeName: '开发',
    context: ['engram-ui', 'yxjd-explib', '0.20.0', 'feat/exp-020-audit', '代码', '校验'],
  })
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  // 0.38：代码 不再是对象标签，按普通主题标签保留；四个实例名/版本/路径/提交号仍必须被拒。
  // 0.38.1 族即动作：校验 是 action 面标签，落库前剥离。
  assert.deepEqual(row.context, ['代码'])
  assert.ok(!row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  for (const bad of ['engram-ui', 'yxjd-explib', '0.20.0', 'feat/exp-020-audit']) {
    assert.ok((made.tagsRejected || []).includes(bad), `${bad} 没进 tagsRejected`)
  }
  assert.ok(!(made.tagsRejected || []).includes('代码'), '代码 已不是对象标签，不应再被拒')
})

check('守卫：空环境 + 无 appliesTo → unscoped，不因此隐藏任何经验', () => {
  const dir = newDir()
  writeLegacyStore(dir, [seedRow({ id: 'ex_u', context: ['PPT'] })])
  const engine = createEngine({ dataDir: dir })
  const out = engine.recall({ intent: '给研学课 PPT 插一页过渡页', limit: 5 })
  const ids = out.candidates.flatMap((candidate) => candidate.evidence.map((evidence) => evidence.id))
  assert.ok(ids.includes('ex_u'))
  assert.equal(out.applicabilityFiltered, undefined)
})

/* -------------------------------------------------------------------------- */
/* 【复现】标签 8 上限：回执不能谎报已存数量                                   */
/* -------------------------------------------------------------------------- */

check('复现：9 个合规标签时，回执 tags 必须等于落盘 context（多出的要有提示）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  // 0.38.1 族即动作：action 面标签写入即剥离，压 8 上限改用 9 个 主题/质量 标签。
  const nine = ['问答', '社交', '交易', '研学课', '思政', '互动推演', '史实核校', '假绿', '负控']
  const made = engine.record({ intent: '九个标签审计', action: '一次写九个合规标签', outcome: 'success', typeName: '开发', context: nine })
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  assert.equal(row.context.length, 8, '落盘应截到 8（当前实现行为）')
  assert.deepEqual(made.tags, row.context, `回执 tags=${JSON.stringify(made.tags)} 与落盘=${JSON.stringify(row.context)} 不一致，且 tagWarning=${JSON.stringify(made.tagWarning)}`)

  // 9 个全是 action 面时：全部剥离，回执 tags 仍必须等于落盘（都是空），不能谎报已存数量。
  const actions = ['提交', '推送', '校验', '验收', '恢复', '注册', '沉淀', '分类', '编写']
  const stripped = engine.record({ intent: '九个动作标签审计', action: '一次写九个动作标签', outcome: 'success', typeName: '开发', context: actions })
  const strippedRow = readStore(dir).experiences.find((item) => item.id === stripped.id)
  assert.deepEqual(strippedRow.context, [], 'action 面标签应在落库前全部剥离')
  assert.deepEqual(stripped.tags || [], strippedRow.context, `剥离后回执 tags=${JSON.stringify(stripped.tags)} 与落盘=${JSON.stringify(strippedRow.context)} 不一致`)
})

/* -------------------------------------------------------------------------- */
/* 【复现】重记时全非法标签会静默清空旧标签                                     */
/* -------------------------------------------------------------------------- */

check('复现：重记只给非法标签，不应静默清空已有标签（或回执必须说清）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const first = engine.record({ intent: '重记清空审计', action: '先写两个合规标签', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
  const second = engine.record({ intent: '重记清空审计', action: '先写两个合规标签', outcome: 'success', typeName: '开发', context: ['engram-ui'] })
  assert.equal(second.id, first.id, '应命中同一条更新')
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  const explained = /清空|替换|删除/.test(String(second.tagWarning || ''))
  assert.ok(row.context.length > 0 || explained, `旧标签被清成 ${JSON.stringify(row.context)}，tagWarning=${JSON.stringify(second.tagWarning)}`)
})

/* -------------------------------------------------------------------------- */
/* 【复现】appliesTo 字符串与 currentEnv 字符串行为不一致（静默降级 unscoped）   */
/* -------------------------------------------------------------------------- */

check('复现：appliesTo.models 给字符串时不得静默吞掉（归一或明确报错）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({
    intent: '字符串适用范围审计',
    action: 'models 传单个字符串',
    outcome: 'success',
    typeName: '开发',
    appliesTo: { models: 'deepseek-flash' },
  })
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  assert.ok(row.appliesTo !== null && row.appliesTo !== undefined, '字符串 models 被静默丢成 unscoped（currentEnv 侧却接受字符串）')
  assert.deepEqual(row.appliesTo.models, ['deepseek-flash'])
})

/* -------------------------------------------------------------------------- */
/* 【复现】reviewAfter 非法字符串被静默忽略                                     */
/* -------------------------------------------------------------------------- */

check('复现：reviewAfter 传非法字符串时必须报错或回执警告，不能静默回退', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  const made = engine.record({ intent: '复核时间审计', action: '先记一条', outcome: 'success', typeName: '开发' })
  let threw = null
  let out = null
  try {
    out = engine.review({ action: 'verify', id: made.id, reviewAfter: '不是日期' })
  } catch (error) {
    threw = error
  }
  assert.ok(threw !== null || out.warning !== undefined, `非法 reviewAfter 被静默忽略，返回 reviewAfter=${out && out.reviewAfter}`)
})

/* -------------------------------------------------------------------------- */
/* 【复现】技能 stale 原因未按枚举校验（经验侧校验了）                          */
/* -------------------------------------------------------------------------- */

check('复现：技能 review stale 的 reason 必须与经验侧同口径校验', () => {
  const dir = newDir()
  createSkill(dir, { slug: 'audit-skill', name: '审计技能', description: '测试', body: '# 何时用\n测试', typeName: '开发' })
  const engine = createEngine({ dataDir: dir })
  engine.review({ action: 'stale', id: 'skill:audit-skill', reason: '乱写原因' })
  const skill = readSkillBySlug(dir, 'audit-skill')
  assert.ok(['manual', 'review-due', 'negative-feedback', 'model-upgrade'].includes(skill.meta.stale_reason), `技能 stale_reason 落成 ${JSON.stringify(skill.meta.stale_reason)}`)
})

/* -------------------------------------------------------------------------- */
/* 【复现】due 的 limit 不是全局上限（经验 + 技能各切一次）                     */
/* -------------------------------------------------------------------------- */

check('复现：engram_review due 的 limit 应是总数上限（当前经验/技能各返回 limit 条）', () => {
  const dir = newDir()
  const engine = createEngine({ dataDir: dir })
  for (let i = 0; i < 2; i += 1) {
    const made = engine.record({ intent: `到期经验 ${i}`, action: `旧做法 ${i}`, outcome: 'success', typeName: '开发' })
    const store = readStore(dir)
    store.experiences.find((item) => item.id === made.id).reviewAfter = oldIso
    writeStore(dir, store)
  }
  for (const slug of ['due-a', 'due-b']) {
    createSkill(dir, { slug, name: slug, description: '测试', body: '# 何时用\nx', typeName: '开发' })
    updateSkillMeta(dir, slug, { reviewAfter: oldIso })
  }
  const due = engine.review({ action: 'due', limit: 1 })
  assert.ok(due.total <= 1, `limit=1 却返回 total=${due.total}（rows=${due.rows.length} + skills=${due.skills.length}）`)
})

/* -------------------------------------------------------------------------- */
/* 【守卫】tagShadow：默认关闭；开启后候选完全不变；stale/retired 过滤正确       */
/* -------------------------------------------------------------------------- */

check('守卫：tagShadow 开启后 candidates 完全不变（含 stale / mismatch / includeMismatched）', () => {
  const dir = newDir()
  writeLegacyStore(dir, [
    seedRow({ id: 'ex_match', context: ['PPT', '校验', '提交'], appliesTo: { environment: '' } }),
    seedRow({ id: 'ex_stale', context: ['PPT', '校验'], stale_at: iso(2) }),
    seedRow({ id: 'ex_retired', context: ['PPT', '校验'], retired_at: iso(2) }),
    seedRow({ id: 'ex_mismatch', context: ['PPT', '校验'], appliesTo: { tools: ['other-tool'] } }),
  ])
  const args = { intent: '给 PPT 做校验并提交', limit: 5, currentEnv: { tools: ['dsh-engram@0.20.0'] }, includeMismatched: true }
  const off = createEngine({ dataDir: dir }).recall(args)
  const on = createEngine({ dataDir: dir, config: { tagShadow: true } }).recall(args)
  // 0.50.0 B-03：召回本身会累加 retrievals（落盘计数），两次召回后证据里的计数必然不同；
  // 本条守卫只验 tagShadow 不改候选，故比对前剥掉计数。
  const stripCounters = (list) => JSON.parse(JSON.stringify(list, (key, value) => (key === 'retrievals' || key === 'adoptions' ? undefined : value)))
  assert.equal(JSON.stringify(stripCounters(on.candidates)), JSON.stringify(stripCounters(off.candidates)), 'tagShadow 改变了 candidates')
  assert.equal(on.tagShadow === undefined, false, 'config.tagShadow=true 没打开影子')
  assert.ok(on.tagShadow.tagTop.every((item) => item.id !== 'ex_retired'), '影子把 retired 算进来了')
  assert.ok(on.tagShadow.tagTop.some((item) => item.id === 'ex_stale' && item.stale === true), '影子应保留 stale 但标 stale')
  // 0.38 已改：object 面从 queryTags 删除，intent 里的动作词只落 action 面；PPT 这类产物词不再抽成标签。
  assert.equal('object' in on.tagShadow.queryTags, false, 'object 面已删除')
  assert.ok(on.tagShadow.queryTags.action.includes('校验') && on.tagShadow.queryTags.action.includes('提交'), `动作面没抽到校验/提交：${JSON.stringify(on.tagShadow.queryTags)}`)
  assert.ok(Array.isArray(on.tagShadow.queryTags.topic), '主题面仍应返回数组')
  assert.ok(Number.isFinite(on.tagShadow.overlapAt5))
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是本次审计报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
