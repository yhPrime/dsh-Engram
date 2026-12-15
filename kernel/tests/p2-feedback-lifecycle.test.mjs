/**
 * P2-2 / P2-3 / P2-4 回归：注入负反馈分账、纠正→只推荐新项、撤回→召回排除，以及去重状态生命周期 helper。
 * 仅使用系统临时目录与假数据，不读写真实 .exp，不触网、不调用模型。
 * Run: node --test kernel/tests/p2-feedback-lifecycle.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import {
  applyFeedback,
  correctExperience,
  injectionGovernanceReasonOf,
  purgeTombstones,
  rankExperiences,
  rankPenaltyOf,
  readStore,
  recordInjectionFeedback,
  upsertExperience,
  visibleExperiences,
  withdrawExperience,
  writeStore,
} from '../store.js'
import {
  INJECTION_IRRELEVANT_ONCE_MULTIPLIER,
  INJECTION_SIGNALS,
  injectionGovernanceReasonOf as pureGovernanceReasonOf,
  onSessionLifecycle,
  rankPenaltyOf as pureRankPenaltyOf,
  resetSessionState,
} from '../injection-feedback.js'
import { closeAllGamStores, getGamStore } from '../event/record-bridge.js'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-p2-feedback-'))
}

function cleanup(dir) {
  try { closeAllGamStores() } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch {}
}

function toolsFor(dir, extra = {}) {
  const config = { dataDir: dir, autoBind: false, autoRecord: false, skillAutoDraft: false, usageLog: false, ...extra }
  const built = buildTools((definition) => definition, config)
  return {
    record: built.find((tool) => tool.name === 'engram_record'),
    recall: built.find((tool) => tool.name === 'engram_recall'),
    feedback: built.find((tool) => tool.name === 'engram_feedback'),
  }
}

function rowOf(dir, id) {
  return readStore(dir).experiences.find((row) => row.id === id)
}

function seed(store, input) {
  const made = upsertExperience(store, { outcome: 'success', note: '原始说明保留', ...input })
  return made.experience
}

function recalledIds(result) {
  return (result.candidates || []).map((item) => item.evidence?.[0]?.id ?? item.id).filter(Boolean)
}

function snapshotAccounts(row) {
  return JSON.stringify({
    G: row.G,
    GOutcome: row.GOutcome,
    GSource: row.GSource,
    outcome: row.outcome,
    hits: row.hits,
    feedback: row.feedback ?? null,
    feedback_log: row.feedback_log ?? null,
    governance: row.governance ?? null,
    generation: row.generation ?? null,
  })
}

function freshEntry() {
  return {
    fingerprints: new Set(['fp-old']),
    seenExperienceIds: new Set(['exp-old']),
    seenMemoryNodeIds: new Set(['mem-old']),
    lastInjectTurn: 7,
    lastAttemptTurn: 8,
  }
}

/* ---------------------------------------------------------- schema --- */

test('schema：engram_feedback 增加可选 signal 枚举，result 不再 required，说明至少给一个', () => {
  const dir = tempRoot()
  try {
    const { feedback } = toolsFor(dir)
    assert.deepEqual(feedback.parameters.signal.enum, ['irrelevant', 'outdated'])
    assert.notEqual(feedback.parameters.signal.required, true)
    assert.notEqual(feedback.parameters.result.required, true)
    assert.deepEqual(feedback.parameters.result.enum, ['helped', 'hurt', 'neutral'])
    assert.equal(feedback.parameters.id.required, true)
    assert.match(feedback.description, /result 与 signal 至少给一个/)
    assert.match(feedback.parameters.signal.description, /注入负反馈分账/)
    assert.deepEqual(INJECTION_SIGNALS, ['irrelevant', 'outdated'])
  } finally {
    cleanup(dir)
  }
})

/* -------------------------------------------------------- P2-2 分账 --- */

test('P2-2 纯函数：rankPenaltyOf / injectionGovernanceReasonOf 阈值与 store 重导出一致', () => {
  assert.equal(pureRankPenaltyOf, rankPenaltyOf)
  assert.equal(pureGovernanceReasonOf, injectionGovernanceReasonOf)
  assert.equal(INJECTION_IRRELEVANT_ONCE_MULTIPLIER, 0.5)
  assert.deepEqual(rankPenaltyOf({}), { excluded: false, multiplier: 1 })
  // 用后 helps/hurts 不参与注入排序分账
  assert.deepEqual(rankPenaltyOf({ feedback: { helped: 0, hurt: 5, neutral: 0 } }), { excluded: false, multiplier: 1 })
  assert.deepEqual(rankPenaltyOf({ injectionFeedback: { irrelevant: 1, outdated: 0 } }), { excluded: false, multiplier: 0.5 })
  assert.deepEqual(rankPenaltyOf({ injectionFeedback: { irrelevant: 2, outdated: 0 } }), { excluded: true, reason: 'injection-negative' })
  assert.deepEqual(rankPenaltyOf({ injectionFeedback: { irrelevant: 0, outdated: 1 } }), { excluded: true, reason: 'injection-outdated' })
  // outdated 优先于多次 irrelevant
  assert.deepEqual(rankPenaltyOf({ injectionFeedback: { irrelevant: 3, outdated: 1 } }), { excluded: true, reason: 'injection-outdated' })
  assert.equal(injectionGovernanceReasonOf({}), null)
  assert.equal(injectionGovernanceReasonOf({ injectionFeedback: { irrelevant: 1 } }), null)
  assert.equal(injectionGovernanceReasonOf({ injectionFeedback: { irrelevant: 2 } }), 'injection-negative')
  assert.equal(injectionGovernanceReasonOf({ injectionFeedback: { outdated: 1 } }), 'injection-outdated')
})

test('P2-2 API：irrelevant/outdated 分账累计，不改 G/outcome/hits/helped-hurt/generation/governance；写盘重读保留', () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const row = seed(store, { intent: '核对验收清单', action: '逐项对照需求文档签字确认', type: '项目 / 验收' })
    row.generation = 'gen-7'
    const before = snapshotAccounts(row)
    const firstAt = new Date('2026-12-15T00:00:00.000Z')
    const first = recordInjectionFeedback(store, row.id, {
      signal: 'irrelevant',
      note: '无关说明'.repeat(60),
      intent: '任务'.repeat(120),
      actor: 'user',
      now: firstAt,
    })
    assert.equal(first.id, row.id)
    assert.equal(first.signal, 'irrelevant')
    assert.equal(first.injectionFeedback.irrelevant, 1)
    assert.equal(first.injectionFeedback.outdated, 0)
    assert.equal(first.injectionFeedback.lastSignal, 'irrelevant')
    assert.equal(first.injectionFeedback.lastAt, firstAt.toISOString())
    assert.equal(first.injectionFeedback.lastNote.length, 200)
    assert.equal(first.injectionFeedback.lastIntent.length, 200)
    assert.deepEqual(first.penalty, { excluded: false, multiplier: 0.5 })
    assert.equal(first.governanceReason, null)
    assert.equal(snapshotAccounts(row), before, '注入反馈不应改任何用后账/治理字段')

    const second = recordInjectionFeedback(store, row.id, { signal: 'irrelevant', now: firstAt })
    assert.equal(second.injectionFeedback.irrelevant, 2)
    assert.equal(second.injectionFeedback.lastNote, undefined, '最新一次没给 note 不应沿用旧 note')
    assert.deepEqual(second.penalty, { excluded: true, reason: 'injection-negative' })
    assert.equal(second.governanceReason, 'injection-negative')
    assert.equal(snapshotAccounts(row), before)

    const third = recordInjectionFeedback(store, row.id, { signal: 'outdated', note: '接口已过时', now: firstAt.getTime() })
    assert.equal(third.injectionFeedback.irrelevant, 2)
    assert.equal(third.injectionFeedback.outdated, 1)
    assert.equal(third.injectionFeedback.lastSignal, 'outdated')
    assert.deepEqual(third.penalty, { excluded: true, reason: 'injection-outdated' })
    assert.equal(snapshotAccounts(row), before)
    assert.equal(row.injection_feedback_log.length, 3)
    assert.equal(row.injection_feedback_log[2].signal, 'outdated')
    assert.equal(row.injection_feedback_log[2].note, '接口已过时')
    assert.ok(row.history.some((event) => event.type === 'injection-feedback' && event.signal === 'outdated'))

    writeStore(dir, store)
    const reread = rowOf(dir, row.id)
    assert.equal(snapshotAccounts(reread), before, '重读后分账字段保持原值')
    assert.deepEqual(reread.injectionFeedback, third.injectionFeedback)
    assert.equal(reread.injection_feedback_log.length, 3)
    assert.equal(reread.injection_feedback_log[0].signal, 'irrelevant')
    assert.equal(reread.injectionFeedback.lastNote, '接口已过时')
  } finally {
    cleanup(dir)
  }
})

test('P2-2 API：行模式直接记注入反馈；审计日志上限 20 条', () => {
  const row = { id: 'row-1', G: 0.5, outcome: 'success', history: [] }
  for (let index = 0; index < 23; index += 1) {
    recordInjectionFeedback(row, { signal: index === 22 ? 'outdated' : 'irrelevant', note: `n${index}`, now: '2026-12-15T00:00:00.000Z' })
  }
  assert.equal(row.G, 0.5)
  assert.equal(row.injectionFeedback.irrelevant, 22)
  assert.equal(row.injectionFeedback.outdated, 1)
  assert.equal(row.injection_feedback_log.length, 20)
  assert.equal(row.injection_feedback_log[0].note, 'n3')
  assert.equal(row.injection_feedback_log[19].signal, 'outdated')
  assert.equal(rankPenaltyOf(row).reason, 'injection-outdated')
})

test('P2-2 API 边界：空 id/不存在/非法 signal/已退休/已被取代/已删除都拒绝且不写账', () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const row = seed(store, { intent: '清理构建缓存', action: '删除 dist 后重新打包', type: '项目 / 构建' })
    assert.throws(() => recordInjectionFeedback(store, '', { signal: 'irrelevant' }), /id 必填/)
    assert.throws(() => recordInjectionFeedback(store, 'missing-id', { signal: 'irrelevant' }), /没有这条经验/)
    assert.throws(() => recordInjectionFeedback(store, row.id, { signal: 'bogus' }), /signal 只能是 irrelevant \/ outdated/)
    assert.throws(() => recordInjectionFeedback(store, row.id, {}), /signal 只能是 irrelevant \/ outdated/)
    assert.equal(row.injectionFeedback, undefined)
    row.retired_at = '2026-12-15T00:00:00.000Z'
    assert.throws(() => recordInjectionFeedback(store, row.id, { signal: 'irrelevant' }), /已退休/)
    delete row.retired_at
    row.superseded_by = 'newer-id'
    assert.throws(() => recordInjectionFeedback(store, row.id, { signal: 'irrelevant' }), /已被 newer-id 取代/)
    delete row.superseded_by
    row.deleted_at = '2026-12-15T00:00:00.000Z'
    assert.throws(() => recordInjectionFeedback(store, row.id, { signal: 'irrelevant' }), /已删除/)
    assert.equal(row.injectionFeedback, undefined)
    assert.equal(row.injection_feedback_log, undefined)
  } finally {
    cleanup(dir)
  }
})

test('P2-2 工具：仅 signal 落盘持久、不改 G；result+signal 同时给两账都记；皆无报旧错、旧 result 行为不变', () => {
  const dir = tempRoot()
  try {
    const { record, feedback } = toolsFor(dir)
    const made = record.execute({ intent: '汇总周报', action: '按项目分组列风险', outcome: 'success' })
    const before = rowOf(dir, made.id)
    const out = feedback.execute({ id: made.id, signal: 'irrelevant', note: '这条注入与当前任务无关', intent: '整理周报' })
    assert.equal(out.action, 'feedback')
    assert.equal(out.id, made.id)
    assert.equal(out.signal, 'irrelevant')
    assert.equal(out.result, undefined)
    assert.equal(out.injectionFeedback.irrelevant, 1)
    assert.equal(out.injectionFeedback.lastNote, '这条注入与当前任务无关')
    assert.deepEqual(out.injectionPenalty, { excluded: false, multiplier: 0.5 })
    assert.equal(out.injectionGovernanceReason, null)
    assert.equal(out.G_before, before.G)
    assert.equal(out.G_after, before.G)
    const persisted = rowOf(dir, made.id)
    assert.equal(persisted.G, before.G)
    assert.equal(persisted.outcome, before.outcome)
    assert.equal(persisted.feedback_log, before.feedback_log)
    assert.equal(persisted.feedback, before.feedback)
    assert.equal(persisted.injectionFeedback.irrelevant, 1)
    assert.equal(persisted.injection_feedback_log.length, 1)

    // 旧 result 调用语义不变
    const hurt = feedback.execute({ id: made.id, result: 'hurt', note: '用了返工' })
    assert.equal(hurt.result, 'hurt')
    assert.equal(hurt.signal, undefined)
    assert.equal(hurt.feedback.hurt, 1)
    assert.ok(hurt.G_after < before.G)
    assert.equal(rowOf(dir, made.id).injectionFeedback.irrelevant, 1, 'result-only 不应再动注入账')

    // 同时给：两个账都记
    const both = feedback.execute({ id: made.id, result: 'helped', signal: 'outdated', note: '太旧了但帮上忙' })
    assert.equal(both.result, 'helped')
    assert.equal(both.signal, 'outdated')
    assert.equal(both.feedback.helped, 1)
    assert.equal(both.injectionFeedback.outdated, 1)
    const bothRow = rowOf(dir, made.id)
    assert.equal(bothRow.feedback_log.length, 2)
    assert.equal(bothRow.injection_feedback_log.length, 2)
    assert.equal(bothRow.feedback_log.some((event) => event.signal !== undefined), false, '注入信号不能混进用后 feedback_log')

    assert.throws(() => feedback.execute({ id: made.id }), /result 只能是 helped \/ hurt \/ neutral/)
    assert.throws(() => feedback.execute({ id: made.id, signal: 'nope' }), /signal 只能是 irrelevant \/ outdated/)
    assert.throws(() => feedback.execute({ id: 'skill:missing', signal: 'irrelevant' }), /signal 只适用于经验条目/)
  } finally {
    cleanup(dir)
  }
})

test('P2-2 GAM 审计：已有 gam 时只追加 feedback 事件（不建节点、不改 G/治理）', () => {
  const dir = tempRoot()
  try {
    const { record, feedback } = toolsFor(dir, { gamStore: true, trustGovernance: 'on' })
    const made = record.execute({ intent: '校验发布包哈希', action: 'sha256sum 对照发布单', outcome: 'success' })
    const beforeRow = rowOf(dir, made.id)
    const beforeEvents = getGamStore(dir).readAll().length
    const out = feedback.execute({ id: made.id, signal: 'irrelevant', note: '用户明确标记无关' })
    assert.equal(out.gamAudit?.ok, true)
    assert.ok(out.gamAudit.eventSeq > 0)
    const events = getGamStore(dir).readAll()
    assert.equal(events.length, beforeEvents + 1, '只追加一条 feedback 事件')
    const audit = events[events.length - 1]
    assert.equal(audit.kind, 'feedback')
    assert.equal(audit.payload.injectionFeedback, true)
    assert.equal(audit.payload.experienceId, made.id)
    assert.equal(audit.payload.signal, 'irrelevant')
    assert.equal(audit.payload.injectionFeedbackState.irrelevant, 1)
    const afterRow = rowOf(dir, made.id)
    assert.equal(afterRow.G, beforeRow.G)
    assert.equal(JSON.stringify(afterRow.governance), JSON.stringify(beforeRow.governance))
    assert.equal(afterRow.injectionFeedback.irrelevant, 1)
  } finally {
    cleanup(dir)
  }
})

/* -------------------------------------------------------- P2-4 纠正 --- */

test('P2-4 纠正 A→B：旧项变 superseded、旧原文保留、只推荐 B；幂等不重复写审计；重读保留', () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const a = seed(store, { intent: '部署媒体服务器：容器方案', action: '用 Docker Compose 编排并启动容器', type: '环境 / 部署', note: 'A 的原始长说明' })
    const b = seed(store, { intent: '部署媒体服务器：系统服务方案', action: '用 systemd 托管并启动服务', type: '环境 / 部署', note: 'B 的原始长说明' })
    assert.notEqual(a.id, b.id)
    assert.ok(!a.superseded_by, '夹具 A 不应在写入时被自动取代')
    const query = '部署媒体服务器 启动服务'
    const before = recalledIds(rankExperiences(store, query, 5))
    assert.ok(before.includes(a.id), `纠正前应同时召回 A，实际 ${before}`)
    assert.ok(before.includes(b.id), `纠正前应同时召回 B，实际 ${before}`)
    const originalA = { intent: a.intent, action: a.action, note: a.note, G: a.G, outcome: a.outcome, hits: a.hits }
    const now = new Date('2026-12-15T02:00:00.000Z')
    const corrected = correctExperience(store, { fromId: a.id, toId: b.id, reason: '改用 systemd 方案', actor: 'user', now })
    assert.equal(corrected.ok, true)
    assert.equal(corrected.changed, true)
    assert.equal(corrected.idempotent, false)
    assert.equal(a.superseded_by, b.id)
    assert.equal(a.superseded_at, now.toISOString())
    assert.equal(a.superseded_reason, '改用 systemd 方案')
    assert.equal(b.supersedes, a.id)
    assert.equal(a.intent, originalA.intent)
    assert.equal(a.action, originalA.action)
    assert.equal(a.note, originalA.note)
    assert.equal(a.G, originalA.G)
    assert.equal(a.outcome, originalA.outcome)
    assert.equal(a.hits, originalA.hits)
    assert.ok(!a.deleted_at, '纠正不能删除旧项')
    assert.ok(a.history.some((event) => event.type === 'superseded' && event.by === b.id && event.corrected === true && event.actor === 'user'))
    assert.equal(visibleExperiences(store).some((row) => row.id === a.id), false)
    const after = recalledIds(rankExperiences(store, query, 5))
    assert.equal(after.includes(a.id), false, '被取代的旧项不应再被推荐')
    assert.equal(after.includes(b.id), true, '新项应被推荐')

    const again = correctExperience(store, { fromId: a.id, toId: b.id, reason: '重复调用', now: new Date('2026-12-16T00:00:00.000Z') })
    assert.equal(again.ok, true)
    assert.equal(again.changed, false)
    assert.equal(again.idempotent, true)
    assert.equal(a.superseded_at, now.toISOString(), '幂等调用不应改写首次审计')
    assert.equal(a.history.filter((event) => event.type === 'superseded' && event.corrected === true).length, 1)

    writeStore(dir, store)
    const reread = readStore(dir)
    const saved = reread.experiences.find((row) => row.id === a.id)
    assert.equal(saved.superseded_by, b.id)
    assert.equal(saved.intent, originalA.intent)
    assert.equal(saved.action, originalA.action)
    assert.equal(saved.note, originalA.note)
    assert.equal(saved.G, originalA.G)
    assert.ok(saved.history.some((event) => event.type === 'superseded' && event.by === b.id))
    const rereadIds = recalledIds(rankExperiences(reread, query, 5))
    assert.equal(rereadIds.includes(a.id), false)
    assert.equal(rereadIds.includes(b.id), true)
  } finally {
    cleanup(dir)
  }
})

test('P2-4 纠正边界：同 id/缺失/目标已删或退休/已被别的项取代都报错；旧项已删不能纠正', () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const a = seed(store, { intent: '压缩图片素材：PNG 方案', action: '用 pngquant 批量压缩', type: '素材 / 图片' })
    const b = seed(store, { intent: '压缩图片素材：WebP 方案', action: '用 sharp 转 WebP', type: '素材 / 图片' })
    const c = seed(store, { intent: '压缩图片素材：视频帧方案', action: '抽取关键帧后压缩', type: '素材 / 图片' })
    assert.throws(() => correctExperience(store, { fromId: a.id, toId: a.id }), /不能是同一条/)
    assert.throws(() => correctExperience(store, { fromId: '', toId: b.id }), /fromId/)
    assert.throws(() => correctExperience(store, { fromId: a.id, toId: '' }), /toId/)
    assert.throws(() => correctExperience(store, { fromId: 'missing', toId: b.id }), /没有这条经验/)
    assert.throws(() => correctExperience(store, { fromId: a.id, toId: 'missing' }), /没有这条经验/)
    const ok = correctExperience(store, { fromId: a.id, toId: b.id, reason: 'WebP 更小' })
    assert.equal(ok.changed, true)
    assert.throws(() => correctExperience(store, { fromId: a.id, toId: c.id }), /已被 .* 取代，不能重复纠正/)
    withdrawExperience(store, c.id, { reason: '不再使用' })
    assert.throws(() => correctExperience(store, { fromId: b.id, toId: c.id }), /已删除\/撤回，不能作为纠正目标/)
    withdrawExperience(store, b.id, { reason: '撤回 B' })
    assert.throws(() => correctExperience(store, { fromId: b.id, toId: a.id }), /旧经验已删除\/撤回，不能纠正/)
  } finally {
    cleanup(dir)
  }
})

/* -------------------------------------------------------- P2-4 撤回 --- */

test('P2-4 撤回：保留原文/历史/G，召回与可见性排除，幂等；重读保留，墓碑不物理清理', () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const row = seed(store, { intent: '同步供应商报价：邮件方案', action: '每周一导出 CSV 后群发邮件', type: '采购 / 报价', note: '原始报价流程说明' })
    const original = { intent: row.intent, action: row.action, note: row.note, G: row.G, outcome: row.outcome, hits: row.hits }
    const now = new Date('2026-12-15T03:00:00.000Z')
    const out = withdrawExperience(store, row.id, { reason: '方案已废弃', actor: 'user', now })
    assert.equal(out.ok, true)
    assert.equal(out.changed, true)
    assert.equal(out.idempotent, false)
    assert.equal(row.withdrawn_at, now.toISOString())
    assert.equal(row.deleted_at, now.toISOString())
    assert.equal(row.withdrawn_reason, '方案已废弃')
    assert.equal(row.withdrawn_by, 'user')
    assert.equal(row.intent, original.intent)
    assert.equal(row.action, original.action)
    assert.equal(row.note, original.note)
    assert.equal(row.G, original.G)
    assert.equal(row.outcome, original.outcome)
    assert.equal(row.hits, original.hits)
    assert.ok(row.history.some((event) => event.type === 'withdrawn' && event.reason === '方案已废弃' && event.actor === 'user'))
    assert.equal(visibleExperiences(store).some((item) => item.id === row.id), false)
    assert.equal(recalledIds(rankExperiences(store, '同步供应商报价 邮件', 5)).includes(row.id), false)

    const again = withdrawExperience(store, row.id, { reason: '重复撤回', now: new Date('2026-12-16T00:00:00.000Z') })
    assert.equal(again.ok, true)
    assert.equal(again.changed, false)
    assert.equal(again.idempotent, true)
    assert.equal(row.withdrawn_at, now.toISOString(), '幂等撤回不应改首次时间')
    assert.equal(row.history.filter((event) => event.type === 'withdrawn').length, 1)
    assert.throws(() => applyFeedback(store, row.id, { result: 'hurt' }), /已删除/)
    assert.throws(() => recordInjectionFeedback(store, row.id, { signal: 'irrelevant' }), /已撤回/)
    assert.throws(() => withdrawExperience(store, 'missing-id'), /没有这条经验/)

    writeStore(dir, store)
    const reread = readStore(dir)
    const saved = reread.experiences.find((item) => item.id === row.id)
    assert.ok(saved, '撤回后行仍在库中（保留原文与历史）')
    assert.equal(saved.withdrawn_at, now.toISOString())
    assert.equal(saved.deleted_at, now.toISOString())
    assert.equal(saved.intent, original.intent)
    assert.equal(saved.action, original.action)
    assert.equal(saved.note, original.note)
    assert.equal(saved.G, original.G)
    assert.equal(visibleExperiences(reread).some((item) => item.id === row.id), false)
    assert.equal(recalledIds(rankExperiences(reread, '同步供应商报价 邮件', 5)).includes(row.id), false)
    assert.equal(purgeTombstones(reread, 1, Date.parse('2027-12-31T00:00:00.000Z')), 0, '撤回墓碑不应被 TTL 物理清理')
    assert.equal(reread.experiences.some((item) => item.id === row.id), true)
  } finally {
    cleanup(dir)
  }
})

/* -------------------------------------------------------- P2-3 helper --- */

test('P2-3 resetSessionState：原地清空三个 Set 与两个 turn 标记，保留引用与容量上限；重置后可再注入', () => {
  const entry = freshEntry()
  const fingerprints = entry.fingerprints
  fingerprints.capacity = 120
  assert.equal(resetSessionState(entry), true)
  assert.equal(entry.fingerprints, fingerprints, 'Set 引用必须保留')
  assert.equal(entry.fingerprints.size, 0)
  assert.equal(entry.seenExperienceIds.size, 0)
  assert.equal(entry.seenMemoryNodeIds.size, 0)
  assert.equal(entry.lastInjectTurn, null)
  assert.equal(entry.lastAttemptTurn, null)
  assert.equal(entry.fingerprints.capacity, 120, '容量上限属性保留')
  // 重置后可再次注入同一指纹 / 同一经验 id
  assert.equal(entry.fingerprints.has('fp-old'), false)
  entry.fingerprints.add('fp-old')
  entry.seenExperienceIds.add('exp-old')
  entry.lastInjectTurn = 9
  assert.equal(entry.fingerprints.size, 1)
  assert.equal(entry.seenExperienceIds.has('exp-old'), true)
  assert.equal(resetSessionState(null), false)
  assert.equal(resetSessionState({}), true)
})

test('P2-3 resetSessionState：数组形态也原地清空；被挤出后重召回语义可恢复', () => {
  const entry = { fingerprints: ['fp-a', 'fp-b'], seenExperienceIds: ['exp-1', 'exp-2'], seenMemoryNodeIds: [], lastInjectTurn: 3, lastAttemptTurn: 4 }
  const fingerprintsRef = entry.fingerprints
  const seenRef = entry.seenExperienceIds
  assert.equal(resetSessionState(entry), true)
  assert.equal(entry.fingerprints, fingerprintsRef)
  assert.equal(entry.seenExperienceIds, seenRef)
  assert.equal(entry.fingerprints.length, 0)
  assert.equal(entry.seenExperienceIds.length, 0)
  // 模拟容量 2 的去重集合：新 id 挤出最老的 exp-1，重置后被挤出的 exp-1 重新可注入
  const capacity = 2
  const seen = entry.seenExperienceIds
  const remember = (id) => {
    seen.push(id)
    while (seen.length > capacity) seen.shift()
  }
  remember('exp-1')
  remember('exp-2')
  remember('exp-3')
  assert.equal(seen.includes('exp-1'), false, 'exp-1 已被挤出')
  entry.lastInjectTurn = 10
  assert.equal(resetSessionState(entry), true)
  assert.equal(entry.seenExperienceIds, seen)
  assert.equal(seen.length, 0)
  assert.equal(entry.lastInjectTurn, null)
  remember('exp-1')
  assert.deepEqual(seen, ['exp-1'], '重置后被挤出项可再次记入/注入')
})

test('P2-3 onSessionLifecycle：compaction/end 无 error 重置该会话、记录 lastCompaction，其他会话与引用不动', () => {
  const entry = freshEntry()
  const other = freshEntry()
  const fingerprints = entry.fingerprints
  const state = new Map([['s1', entry], ['s2', other]])
  const handled = onSessionLifecycle(state, { type: 'compaction/end', compactionId: 'cmp-1', at: '2026-12-15T04:00:00.000Z' }, 's1')
  assert.equal(handled, true)
  assert.equal(state.get('s1'), entry)
  assert.equal(entry.fingerprints, fingerprints)
  assert.equal(entry.fingerprints.size, 0)
  assert.equal(entry.seenExperienceIds.size, 0)
  assert.equal(entry.seenMemoryNodeIds.size, 0)
  assert.equal(entry.lastInjectTurn, null)
  assert.equal(entry.lastAttemptTurn, null)
  assert.deepEqual(entry.lastCompaction, { compactionId: 'cmp-1', at: '2026-12-15T04:00:00.000Z' })
  assert.equal(other.fingerprints.size, 1, '其他会话不应被重置')
  assert.equal(other.lastInjectTurn, 7)
  assert.equal(other.lastCompaction, undefined)
})

test('P2-3 onSessionLifecycle：error 不重置；未知会话/未知事件返回 false 且不改状态', () => {
  const entry = freshEntry()
  const state = new Map([['s1', entry]])
  assert.equal(onSessionLifecycle(state, { type: 'compaction/end', error: 'compaction failed', compactionId: 'cmp-bad' }, 's1'), false)
  assert.equal(entry.fingerprints.size, 1)
  assert.equal(entry.seenExperienceIds.size, 1)
  assert.equal(entry.seenMemoryNodeIds.size, 1)
  assert.equal(entry.lastInjectTurn, 7)
  assert.equal(entry.lastAttemptTurn, 8)
  assert.equal(entry.lastCompaction, undefined)
  assert.equal(onSessionLifecycle(state, { type: 'compaction/start', compactionId: 'cmp-0' }, 's1'), false)
  assert.equal(onSessionLifecycle(state, { type: 'turn/end' }, 's1'), false)
  assert.equal(onSessionLifecycle(state, { type: 'compaction/end', compactionId: 'cmp-missing' }, 'unknown-session'), false)
  assert.equal(onSessionLifecycle(state, { type: 'compaction/end', compactionId: 'cmp-no-sid' }), false)
  assert.equal(entry.fingerprints.size, 1)
})

test('P2-3 onSessionLifecycle：session/disposed 删除会话（幂等 false），支持 host {session,event} 对象与 session 对象传参', () => {
  const entry = freshEntry()
  const other = freshEntry()
  const state = new Map([['s1', entry], ['s2', other]])
  assert.equal(onSessionLifecycle(state, { type: 'session/disposed' }, 's1'), true)
  assert.equal(state.has('s1'), false)
  assert.equal(state.get('s2'), other)
  assert.equal(onSessionLifecycle(state, { type: 'session/disposed' }, 's1'), false)
  // session 对象作为第三参
  assert.equal(onSessionLifecycle(state, { type: 'compaction/end', compactionId: 'cmp-2' }, { id: 's2' }), true)
  assert.equal(other.fingerprints.size, 0)
  assert.deepEqual(other.lastCompaction, { compactionId: 'cmp-2' })
  other.fingerprints.add('fp-new')
  // host 包装形参 { session, event }
  assert.equal(onSessionLifecycle(state, { session: { id: 's2' }, event: { type: 'compaction/end', compactionId: 'cmp-3' } }), true)
  assert.equal(other.fingerprints.size, 0)
  assert.deepEqual(other.lastCompaction, { compactionId: 'cmp-3' })
  assert.equal(onSessionLifecycle(state, { session: { id: 's2' }, event: { type: 'session/disposed' } }), true)
  assert.equal(state.has('s2'), false)
  assert.equal(state.size, 0)
})
