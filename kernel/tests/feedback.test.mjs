/**
 * 用后反馈（0.4.0）测试：
 *  - helped / hurt / neutral 的语义：G 按 EMA 修正、neutral 不动 G；
 *  - 不动 hits、不新建条目、不改 outcome（反馈是再评估，不是重记一次）；
 *  - 边界：clamp 到 [-1,1]、日志上限、被取代/已删除/未知 id/非法 result 一律拒绝；
 *  - 排序跟随：hurt 到负回报后该条不再排第一；召回证据带 feedback 计数；
 *  - 簇统计（成败计数）跟随反馈；工具落盘。
 * Run: node tests/feedback.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import {
  FEEDBACK_ETA,
  FEEDBACK_LOG_LIMIT,
  FEEDBACK_RESULTS,
  applyFeedback,
  rankExperiences,
  readStore,
  upsertExperience,
} from '../store.js'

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

function tempStore(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  return { dir, store: readStore(dir) }
}

const near = (actual, expected) => Math.abs(Number(actual) - expected) < 1e-9

/* ----------------------------------------------------------- 语义与边界 --- */

const base = tempStore('exp-feedback-')
const made = upsertExperience(base.store, {
  intent: '把经验库装进 desktop profile',
  action: 'npm pack 后 pnpm install 重链',
  outcome: 'success',
  type: '环境 / 部署',
  note: '只换 spec 不重链会留旧包',
})
const id = made.experience.id

check('常量对外可见，FEEDBACK_RESULTS 只有三种', () => {
  assert.deepEqual(Object.keys(FEEDBACK_RESULTS).sort(), ['helped', 'hurt', 'neutral'])
  assert.equal(FEEDBACK_RESULTS.helped, 1)
  assert.equal(FEEDBACK_RESULTS.hurt, -1)
  assert.equal(FEEDBACK_RESULTS.neutral, 0)
  assert.ok(FEEDBACK_ETA > 0 && FEEDBACK_ETA < 1)
  assert.ok(FEEDBACK_LOG_LIMIT > 0)
})

check('helped：G 按 EMA 上调，计数与日志落位，不动 hits / outcome', () => {
  const out = applyFeedback(base.store, id, { result: 'helped', intent: '装插件', note: '确实得重链' })
  assert.equal(out.result, 'helped')
  assert.equal(out.G_before, 0.8)
  assert.ok(near(out.G_after, 0.87), `G_after=${out.G_after}`)
  assert.equal(out.changed, true)
  const experience = base.store.experiences.find((item) => item.id === id)
  assert.equal(experience.GSource, 'feedback')
  assert.equal(experience.outcome, 'success', 'outcome 是首次结果，反馈不改')
  assert.equal(experience.hits, 1, '反馈不动 hits（不是复现）')
  assert.equal(experience.feedback.helped, 1)
  assert.equal(experience.feedback.hurt, 0)
  assert.equal(experience.feedback.lastResult, 'helped')
  assert.equal(experience.feedback_log.length, 1)
  assert.equal(experience.feedback_log[0].intent, '装插件')
  assert.equal(experience.feedback_log[0].note, '确实得重链')
})

check('hurt：两次把正回报拉到负数（一次不翻符号）', () => {
  const { store } = tempStore('exp-feedback-hurt-')
  const experience = upsertExperience(store, { intent: '导出 PPTX 并核对字号', action: '先导出再看字号', outcome: 'success' }).experience
  applyFeedback(store, experience.id, { result: 'hurt' })
  assert.ok(near(experience.G, 0.17), `一次 hurt G=${experience.G}`)
  applyFeedback(store, experience.id, { result: 'hurt' })
  assert.ok(experience.G < 0, `两次 hurt 应变负，G=${experience.G}`)
  assert.ok(near(experience.G, -0.2395), `G=${experience.G}`)
  assert.equal(experience.feedback.hurt, 2)
  assert.equal(experience.outcome, 'success', '结果标签仍记首次结果')
})

check('neutral：只计数，G 不变', () => {
  const { store } = tempStore('exp-feedback-neutral-')
  const experience = upsertExperience(store, { intent: '整理历史归档', action: '按月分目录', outcome: 'success' }).experience
  const out = applyFeedback(store, experience.id, { result: 'neutral' })
  assert.equal(out.G_before, 0.8)
  assert.equal(out.G_after, 0.8)
  assert.equal(out.changed, false)
  assert.equal(experience.feedback.neutral, 1)
  assert.equal(experience.GSource, 'outcome', 'neutral 不动 G，也不把来源改成 feedback')
  assert.equal(experience.feedback_log.length, 1)
})

check('clamp：G 不超过 1、不低于 -1', () => {
  const { store } = tempStore('exp-feedback-clamp-')
  const experience = upsertExperience(store, { intent: '写发布说明', action: '先列改动再写', outcome: 'success' }).experience
  // 默认 η 是渐近的：10 次后 0.9973，永远到不了 1 是正常的；边界用 η=1 直接验证 clamp。
  for (let i = 0; i < 10; i += 1) applyFeedback(store, experience.id, { result: 'helped' })
  assert.ok(experience.G <= 1 && experience.G > 0.99, `G=${experience.G}`)
  applyFeedback(store, experience.id, { result: 'helped' }, { eta: 1 })
  assert.equal(experience.G, 1)
  applyFeedback(store, experience.id, { result: 'hurt' }, { eta: 1 })
  assert.equal(experience.G, -1)
  applyFeedback(store, experience.id, { result: 'hurt' })
  assert.equal(experience.G, -1, '已在端点，再 hurt 仍是 -1')
})

check(`日志上限：超过 ${FEEDBACK_LOG_LIMIT} 条只留最近`, () => {
  const { store } = tempStore('exp-feedback-log-')
  const experience = upsertExperience(store, { intent: '改页码', action: '重算物理页序', outcome: 'success' }).experience
  for (let i = 0; i < FEEDBACK_LOG_LIMIT + 2; i += 1) applyFeedback(store, experience.id, { result: 'neutral', note: `第 ${i} 次` })
  assert.equal(experience.feedback_log.length, FEEDBACK_LOG_LIMIT)
  assert.equal(experience.feedback_log[experience.feedback_log.length - 1].note, `第 ${FEEDBACK_LOG_LIMIT + 1} 次`)
  assert.equal(experience.feedback.neutral, FEEDBACK_LOG_LIMIT + 2, '日志截断不影响计数')
})

check('拒绝：未知 id / 非法 result / 已删除 / 已被取代', () => {
  const { store } = tempStore('exp-feedback-guard-')
  const experience = upsertExperience(store, { intent: '插页', action: '克隆相邻页', outcome: 'success' }).experience
  assert.throws(() => applyFeedback(store, 'ex_not_exists', { result: 'helped' }), /没有这条经验/)
  assert.throws(() => applyFeedback(store, '', { result: 'helped' }), /id 必填/)
  assert.throws(() => applyFeedback(store, experience.id, { result: 'good' }), /helped \/ hurt \/ neutral/)
  assert.throws(() => applyFeedback(store, experience.id, {}), /helped \/ hurt \/ neutral/)
  experience.deleted_at = new Date().toISOString()
  assert.throws(() => applyFeedback(store, experience.id, { result: 'hurt' }), /已删除/)
  experience.deleted_at = null
  experience.superseded_by = 'ex_newer'
  assert.throws(() => applyFeedback(store, experience.id, { result: 'hurt' }), /取代/)
})

/* ------------------------------------------------------------- 排序跟随 --- */

check('hurt 到负回报后，这条经验不再排第一', () => {
  const { store } = tempStore('exp-feedback-rank-')
  const good = upsertExperience(store, {
    intent: '把插件发布到 GitHub',
    action: 'subtree split 出发布分支再 force-with-lease',
    outcome: 'accepted',
    type: '代码 / 插件',
  }).experience
  upsertExperience(store, {
    intent: '把插件发布到 GitHub',
    action: '直接 git push 原始分支',
    outcome: 'failed',
    type: '代码 / 插件',
    note: '推错了旧树',
  })
  const before = rankExperiences(store, '把插件发布到 GitHub', 5)
  assert.equal(before.mode, 'blend', `mode=${before.mode}`)
  assert.equal(before.candidates[0].action, good.action, '反馈前：验证过的做法排第一')
  for (let i = 0; i < 5; i += 1) applyFeedback(store, good.id, { result: 'hurt', note: '这次没帮上' })
  assert.ok(good.G < 0, `反馈后 G=${good.G}`)
  const after = rankExperiences(store, '把插件发布到 GitHub', 5)
  assert.notEqual(after.candidates[0].action, good.action, '反馈后：被否决的做法不该还在第一')
})

check('簇统计跟随反馈：G 转负后 success→fail', () => {
  const { store } = tempStore('exp-feedback-cluster-')
  const experience = upsertExperience(store, { intent: '做一节课的任务单', action: '先列任务再配图', outcome: 'success', type: '文档 / 教案' }).experience
  const clusterOf = () => store.clusters.find((cluster) => cluster.id === experience.typeId)
  assert.equal(clusterOf().stats.success, 1)
  assert.equal(clusterOf().stats.fail, 0)
  for (let i = 0; i < 3; i += 1) applyFeedback(store, experience.id, { result: 'hurt' })
  assert.ok(clusterOf().stats.fail >= 1, `fail=${clusterOf().stats.fail}`)
  assert.equal(clusterOf().stats.success, 0)
})

/* ----------------------------------------------------------------- 工具面 --- */

check('engram_feedback 注册，参数 schema 完整（id 必填，result 可省略三选一，signal 二选一）', () => {
  const schemaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-feedback-schema-'))
  try {
    const tools = buildTools((definition) => definition, { dataDir: schemaDir })
    const names = tools.map((tool) => tool.name)
    assert.deepEqual(names, ['engram_record', 'engram_recall', 'engram_feedback', 'engram_consolidate', 'engram_skill_attach', 'engram_type', 'engram_family', 'engram_object', 'engram_review'])
    const tool = tools.find((item) => item.name === 'engram_feedback')
    assert.equal(tool.parameters.id.required, true)
    assert.notEqual(tool.parameters.result.required, true)
    assert.deepEqual(tool.parameters.result.enum, ['helped', 'hurt', 'neutral'])
    assert.notEqual(tool.parameters.signal.required, true)
    assert.deepEqual(tool.parameters.signal.enum, ['irrelevant', 'outdated'])
    assert.match(tool.description, /result 与 signal 至少给一个/)
    assert.equal(typeof tool.execute, 'function')
  } finally {
    fs.rmSync(schemaDir, { recursive: true, force: true })
  }
})

check('工具：落盘 + 召回证据带 feedback 计数（无反馈时不占字段）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-feedback-tool-'))
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const record = tools.find((tool) => tool.name === 'engram_record')
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  const feedbackTool = tools.find((tool) => tool.name === 'engram_feedback')
  record.execute({ intent: '把 PPTX 导出成 PDF', action: 'LibreOffice 无头转换', outcome: 'success', type: 'PPT / 课件' })
  const first = recall.execute({ intent: '把 PPTX 导出成 PDF', limit: 3 })
  const evidence = first.candidates[0].evidence[0]
  assert.equal(evidence.feedback, undefined, '没有反馈时不应出现 feedback 字段')

  const out = feedbackTool.execute({ id: evidence.id, result: 'hurt', note: '字体被替换了' })
  assert.equal(out.action, 'feedback')
  assert.equal(out.result, 'hurt')
  assert.equal(out.G_before, 0.8)
  assert.ok(out.G_after < out.G_before)
  assert.equal(out.feedbackCovered, 1)
  assert.match(out.hint, /G /)

  const second = recall.execute({ intent: '把 PPTX 导出成 PDF', limit: 3 })
  const after = second.candidates[0].evidence[0]
  assert.deepEqual(after.feedback, { helped: 0, hurt: 1, neutral: 0, window: 1 })
  const persisted = readStore(dir).experiences[0]
  assert.equal(persisted.feedback_log.length, 1)
  assert.equal(persisted.feedback_log[0].note, '字体被替换了')
})

try {
  for (const dir of [base.dir]) fs.rmSync(dir, { recursive: true, force: true })
} catch {}

check('提示里的 η 跟随配置：feedbackEta=0.5 时 hint 不能还写 0.35', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-feedback-eta-'))
  try {
    const tools = buildTools((definition) => definition, { dataDir: dir, feedbackEta: 0.5 })
    const made = tools.find((item) => item.name === 'engram_record').execute({ intent: '写发布说明', action: '先列改动再写', outcome: 'success' })
    const out = tools.find((item) => item.name === 'engram_feedback').execute({ id: made.id, result: 'hurt' })
    assert.ok(out.hint.includes('η=0.5'), out.hint)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('P2-2 工具：仅 signal 调用通过（result 省略），分账不改 G/outcome/helped-hurt 且落盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-feedback-signal-'))
  try {
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const record = tools.find((item) => item.name === 'engram_record')
    const feedbackTool = tools.find((item) => item.name === 'engram_feedback')
    const made = record.execute({ intent: '汇总周报', action: '按项目分组列风险', outcome: 'success' })
    const before = readStore(dir).experiences.find((item) => item.id === made.id)

    const out = feedbackTool.execute({ id: made.id, signal: 'irrelevant', intent: '整理周报', note: '这条注入与当前任务无关' })
    assert.equal(out.action, 'feedback')
    assert.equal(out.id, made.id)
    assert.equal(out.signal, 'irrelevant')
    assert.equal(out.result, undefined)
    assert.equal(out.injectionFeedback.irrelevant, 1)
    assert.equal(out.injectionFeedback.outdated, 0)
    assert.equal(out.injectionFeedback.lastSignal, 'irrelevant')
    assert.equal(out.injectionFeedback.lastNote, '这条注入与当前任务无关')
    assert.equal(out.injectionPenalty.excluded, false)
    assert.equal(out.injectionPenalty.multiplier, 0.5)
    assert.equal(out.G_before, out.G_after)

    const after = readStore(dir).experiences.find((item) => item.id === made.id)
    assert.equal(after.G, before.G)
    assert.equal(after.GOutcome, before.GOutcome)
    assert.equal(after.outcome, before.outcome)
    assert.equal(after.GSource, before.GSource)
    assert.equal(after.hits, before.hits)
    assert.equal(after.feedback, before.feedback)
    assert.equal(after.feedback_log, before.feedback_log)
    assert.equal(after.injectionFeedback.irrelevant, 1)
    assert.equal(after.injection_feedback_log.length, 1)

    feedbackTool.execute({ id: made.id, signal: 'irrelevant' })
    feedbackTool.execute({ id: made.id, signal: 'outdated', note: '接口已改名' })
    const final = readStore(dir).experiences.find((item) => item.id === made.id)
    assert.equal(final.G, before.G)
    assert.equal(final.feedback, before.feedback)
    assert.equal(final.injectionFeedback.irrelevant, 2)
    assert.equal(final.injectionFeedback.outdated, 1)
    assert.equal(final.injectionFeedback.lastSignal, 'outdated')
    assert.equal(final.injectionFeedback.lastNote, '接口已改名')
    assert.equal(final.injection_feedback_log.length, 3)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('P2-2 工具：result+signal 同时给则两账都记、单次落盘且互不覆盖', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-feedback-both-'))
  try {
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const record = tools.find((item) => item.name === 'engram_record')
    const feedbackTool = tools.find((item) => item.name === 'engram_feedback')
    const made = record.execute({ intent: '导出 PDF', action: 'LibreOffice 无头转换', outcome: 'success' })
    const before = readStore(dir).experiences.find((item) => item.id === made.id)
    const out = feedbackTool.execute({ id: made.id, result: 'hurt', signal: 'outdated', note: '过时且用了返工' })
    assert.equal(out.result, 'hurt')
    assert.equal(out.signal, 'outdated')
    assert.equal(out.feedback.hurt, 1)
    assert.equal(out.injectionFeedback.outdated, 1)
    assert.ok(out.G_after < before.G)
    const after = readStore(dir).experiences.find((item) => item.id === made.id)
    assert.equal(after.feedback.hurt, 1)
    assert.equal(after.feedback_log.length, 1)
    assert.equal(after.injectionFeedback.outdated, 1)
    assert.equal(after.feedback_log[0].signal, undefined)
    assert.equal(after.injection_feedback_log.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

check('P2-2 工具：result 与 signal 皆无报旧错；非法 signal / 技能 signal 被拒', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-feedback-guard-'))
  try {
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const record = tools.find((item) => item.name === 'engram_record')
    const feedbackTool = tools.find((item) => item.name === 'engram_feedback')
    const made = record.execute({ intent: '回滚版本', action: '列出发布清单', outcome: 'success' })
    assert.throws(() => feedbackTool.execute({ id: made.id }), /result 只能是 helped \/ hurt \/ neutral/)
    assert.throws(() => feedbackTool.execute({ id: made.id, signal: 'bogus' }), /signal 只能是 irrelevant \/ outdated/)
    assert.throws(() => feedbackTool.execute({ id: 'skill:whatever', signal: 'irrelevant' }), /signal 只适用于经验条目/)
    const row = readStore(dir).experiences.find((item) => item.id === made.id)
    assert.equal(row.feedback_log, undefined)
    assert.equal(row.injectionFeedback, undefined)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
