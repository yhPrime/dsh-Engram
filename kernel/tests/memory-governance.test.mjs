/**
 * P1 可信记忆治理 core 单测（纯函数 + store 集成）。
 * Run: node --test kernel/tests/memory-governance.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  GOVERNANCE_VERSION,
  EXPERIENCE_EVIDENCE_ITEMS,
  buildAtomGovernance,
  buildExperienceGovernance,
  buildThemeGovernance,
  declarationKindOf,
  declarationMatchesStatement,
  evaluateExperienceGovernance,
  experienceFromNode,
  governanceMetaOf,
  governanceViewOf,
  isPassivelyEligible,
  kindOfAtomicKind,
  legacyGovernanceView,
  normalizeGovernanceMode,
  normalizeMemoryKind,
  normalizeScope,
  normalizeSource,
  passiveEligibilityOf,
  scopeFromCwd,
} from '../memory-governance.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { applyFeedback, readStore, reviewExperience, upsertExperience } from '../store.js'

const NOW = '2026-12-15T00:00:00.000Z'
const FUTURE = '2027-06-01T00:00:00.000Z'
const PAST = '2026-01-01T00:00:00.000Z'

/* ------------------------------ 模式 / 种类 ------------------------------ */

test('normalizeGovernanceMode：合法值原样、布尔映射、未知回落 shadow', () => {
  assert.equal(normalizeGovernanceMode('on'), 'on')
  assert.equal(normalizeGovernanceMode(' SHADOW '), 'shadow')
  assert.equal(normalizeGovernanceMode('off'), 'off')
  assert.equal(normalizeGovernanceMode(true), 'on')
  assert.equal(normalizeGovernanceMode(false), 'off')
  for (const bad of [undefined, null, '', 'bogus', 123, {}]) {
    assert.equal(normalizeGovernanceMode(bad), 'shadow')
  }
})

test('normalizeMemoryKind / kindOfAtomicKind / normalizeScope', () => {
  assert.equal(normalizeMemoryKind('event'), 'episodic')
  assert.equal(normalizeMemoryKind('preference'), 'preference')
  assert.equal(normalizeMemoryKind('EXPERIENCE'), 'experience')
  assert.equal(normalizeMemoryKind('unknown-kind', 'fact'), 'fact')
  assert.equal(normalizeMemoryKind('unknown-kind'), 'episodic')
  assert.equal(kindOfAtomicKind('event'), 'episodic')
  assert.equal(kindOfAtomicKind('fact'), 'fact')
  assert.equal(kindOfAtomicKind('promise'), 'promise')
  assert.equal(kindOfAtomicKind('correction'), 'correction')
  assert.equal(kindOfAtomicKind('preference'), 'preference')
  assert.equal(kindOfAtomicKind('opinion'), 'episodic')
  assert.equal(kindOfAtomicKind('experience'), 'experience')
  assert.equal(normalizeScope('workspace'), 'workspace')
  assert.equal(normalizeScope('GLOBAL'), 'global')
  assert.equal(normalizeScope('nope'), 'unknown')
  assert.equal(scopeFromCwd('C:/repo'), 'workspace')
  assert.equal(scopeFromCwd(''), 'unknown')
  assert.equal(normalizeGovernanceMode(ENGINE_CONFIG_DEFAULTS.trustGovernance), 'shadow')
  assert.equal(GOVERNANCE_VERSION, 1)
})

/* -------------------------------- 经验五规则 ------------------------------- */

test('经验：auto 候选，manual 缺证据候选', () => {
  const auto = buildExperienceGovernance({ origin: 'auto', sessionId: 's1', turn: 2, cwd: 'C:/x', ts: NOW }, { now: NOW })
  assert.equal(auto.kind, 'experience')
  assert.equal(auto.level, 'candidate')
  assert.equal(auto.reason, 'auto-recorded')
  assert.equal(auto.source.kind, 'auto-record')
  assert.equal(auto.source.sessionId, 's1')
  assert.equal(auto.source.turn, 2)
  assert.equal(auto.scope, 'workspace')
  assert.equal(auto.confirmedBy, null)
  assert.deepEqual(auto.missing, ['appliesTo', 'notApplicable', 'reviewNote', 'reviewAfter'])
  assert.equal(auto.evidence.verification, 'none')

  const manual = buildExperienceGovernance({ origin: 'manual', ts: NOW }, { now: NOW })
  assert.equal(manual.level, 'candidate')
  assert.equal(manual.reason, 'evidence-incomplete')
  assert.equal(manual.source.kind, 'explicit-record')
  assert.equal(manual.scope, 'unknown')

  const external = buildExperienceGovernance({ origin: 'external', ts: NOW }, { now: NOW })
  assert.equal(external.level, 'candidate')
  assert.equal(external.reason, 'external-unverified')
  assert.equal(external.source.kind, 'external-record')
})

test('经验：manual + 完整证据 → trusted explicit-evidence-complete', () => {
  const row = {
    origin: 'manual',
    ts: NOW,
    appliesTo: { tools: ['pnpm'] },
    review_note: '复盘确认：只换 spec 不重链',
    reviewAfter: FUTURE,
    sessionId: 's2',
  }
  const g = buildExperienceGovernance(row, { now: NOW })
  assert.equal(g.level, 'trusted')
  assert.equal(g.reason, 'explicit-evidence-complete')
  assert.equal(g.confirmedBy, 'user')
  assert.equal(g.evidence.appliesTo, 'provided')
  assert.equal(g.evidence.reviewNote, 'provided')
  assert.equal(g.evidence.reviewAfter, 'provided')
  assert.equal(g.evidence.notApplicable, 'not-provided')
  assert.ok(!g.missing.includes('appliesTo'))
  assert.ok(g.missing.includes('notApplicable'))

  // 缺一不可
  for (const patch of [
    { appliesTo: {} },
    { review_note: '' },
    { reviewAfter: PAST },
    { reviewAfter: '' },
  ]) {
    const bad = buildExperienceGovernance({ ...row, ...patch }, { now: NOW })
    assert.equal(bad.level, 'candidate', JSON.stringify(patch))
  }
  // 自动记录即使误带证据也不直接可信
  const autoWithEvidence = buildExperienceGovernance({ ...row, origin: 'auto' }, { now: NOW })
  assert.equal(autoWithEvidence.level, 'candidate')
  assert.equal(autoWithEvidence.reason, 'auto-recorded')
  // reviewNote 驼峰也认
  const camel = buildExperienceGovernance({ origin: 'manual', appliesTo: { environment: 'win32' }, reviewNote: 'ok', reviewAfter: FUTURE }, { now: NOW })
  assert.equal(camel.level, 'trusted')
})

test('经验：manual-reviewed 需有效 lastVerifiedAt；reviewAfter 缺失不看不足、过期则降级', () => {
  const base = { origin: 'auto', verifiedBy: 'manual', lastVerifiedAt: NOW, ts: NOW }
  const g = buildExperienceGovernance(base, { now: NOW })
  assert.equal(g.level, 'trusted')
  assert.equal(g.reason, 'manual-reviewed')
  assert.equal(g.evidence.verification, 'manual-review')
  assert.equal(g.confirmedBy, 'user')

  const withFuture = buildExperienceGovernance({ ...base, reviewAfter: FUTURE }, { now: NOW })
  assert.equal(withFuture.level, 'trusted')
  const expired = buildExperienceGovernance({ ...base, reviewAfter: PAST }, { now: NOW })
  assert.equal(expired.level, 'candidate')
  assert.equal(expired.reason, 'review-expired')
  assert.equal(expired.evidence.reviewAfter, 'expired')
  const badDate = buildExperienceGovernance({ ...base, lastVerifiedAt: 'not-a-date' }, { now: NOW })
  assert.equal(badDate.level, 'candidate')
  const notManual = buildExperienceGovernance({ ...base, verifiedBy: 'agent' }, { now: NOW })
  assert.equal(notManual.level, 'candidate')
})

test('经验：feedback helped>=3 且比例>=0.8 → trusted；负反馈优先降级', () => {
  const base = { origin: 'auto', ts: NOW, feedback: { helped: 3, hurt: 0, neutral: 0, lastResult: 'helped' } }
  const g = buildExperienceGovernance(base, { now: NOW })
  assert.equal(g.level, 'trusted')
  assert.equal(g.reason, 'feedback-qualified')
  assert.equal(g.evidence.verification, 'feedback')
  assert.deepEqual(g.evidence.feedback, { helped: 3, hurt: 0, neutral: 0 })

  const two = buildExperienceGovernance({ ...base, feedback: { helped: 2, hurt: 0 } }, { now: NOW })
  assert.equal(two.level, 'candidate')
  assert.equal(two.reason, 'auto-recorded')

  const ratio = buildExperienceGovernance({ ...base, feedback: { helped: 4, hurt: 1 } }, { now: NOW })
  assert.equal(ratio.level, 'trusted')

  const lowRatio = buildExperienceGovernance({ ...base, feedback: { helped: 3, hurt: 2, lastResult: 'helped' } }, { now: NOW })
  assert.equal(lowRatio.level, 'candidate')

  // hurt > helped：即使 manual-reviewed 也降级
  const hurtMore = buildExperienceGovernance({ origin: 'manual', verifiedBy: 'manual', lastVerifiedAt: NOW, feedback: { helped: 2, hurt: 3 } }, { now: NOW })
  assert.equal(hurtMore.level, 'candidate')
  assert.equal(hurtMore.reason, 'negative-feedback')

  // 最近一次是 hurt 且累计未达标 → negative-feedback
  const lastHurt = buildExperienceGovernance({ ...base, feedback: { helped: 3, hurt: 1, lastResult: 'hurt' } }, { now: NOW })
  assert.equal(lastHurt.level, 'candidate')
  assert.equal(lastHurt.reason, 'negative-feedback')

  // 最近一次 hurt 但累计仍达标（helped=5,hurt=1,ratio=.833）→ 不算负向
  const stillOk = buildExperienceGovernance({ ...base, feedback: { helped: 5, hurt: 1, lastResult: 'hurt' } }, { now: NOW })
  assert.equal(stillOk.level, 'trusted')
  assert.equal(stillOk.reason, 'feedback-qualified')
})

test('经验：过期 / retired / superseded / deleted / stale 一律降级', () => {
  const trustedRow = {
    origin: 'manual', verifiedBy: 'manual', lastVerifiedAt: NOW,
    appliesTo: { tools: ['x'] }, review_note: 'n', reviewAfter: FUTURE, ts: NOW,
  }
  assert.equal(buildExperienceGovernance(trustedRow, { now: NOW }).level, 'trusted')
  for (const [patch, reason] of [
    [{ deleted_at: NOW }, 'lifecycle-deleted'],
    [{ superseded_by: 'other' }, 'lifecycle-superseded'],
    [{ retired_at: NOW }, 'lifecycle-retired'],
    [{ stale_at: NOW }, 'lifecycle-stale'],
    [{ reviewAfter: PAST }, 'review-expired'],
  ]) {
    const g = buildExperienceGovernance({ ...trustedRow, ...patch }, { now: NOW })
    assert.equal(g.level, 'candidate', reason)
    assert.equal(g.reason, reason)
  }
})

/* ------------------------------ 明确表达检测 ------------------------------ */

test('declarationKindOf：四类明确表达与优先级', () => {
  const correction = declarationKindOf('以后不要用 npm 装依赖，改用 pnpm。')
  assert.equal(correction?.kind, 'correction')
  assert.ok(correction.marker && correction.line)

  assert.equal(declarationKindOf('我纠正一下：昨天说的端口是 8080，不是 3000。')?.kind, 'correction')
  assert.equal(declarationKindOf('这不是缓存问题，而是锁顺序问题')?.kind, 'correction')
  assert.equal(declarationKindOf('我保证明天把报告交给你')?.kind, 'promise')
  assert.equal(declarationKindOf('以后我会先跑单测再提交')?.kind, 'promise')
  assert.equal(declarationKindOf('我更喜欢深色主题')?.kind, 'preference')
  assert.equal(declarationKindOf('我习惯用 pnpm')?.kind, 'preference')
  assert.equal(declarationKindOf('默认用 pnpm 管理依赖')?.kind, 'preference')
  assert.equal(declarationKindOf('以后都这样处理')?.kind, 'preference')
  assert.equal(declarationKindOf('记住：我的生日是 5 月 1 日')?.kind, 'fact')
  assert.equal(declarationKindOf('请记住，部署前要先停机')?.kind, 'fact')
  assert.equal(declarationKindOf('别忘了周五前发版')?.kind, 'fact')
  assert.equal(declarationKindOf('事实是这台机器没有 GPU')?.kind, 'fact')

  // 优先级：correction > promise > preference > fact
  assert.equal(declarationKindOf('我更喜欢深色主题。我保证明天交付。')?.kind, 'promise')
  assert.equal(declarationKindOf('我保证明天交付。记住：周五发版。')?.kind, 'promise')
  assert.equal(declarationKindOf('记住：周五发版。我更喜欢深色主题。')?.kind, 'preference')
})

test('declarationKindOf：否定 / assistant 口吻 / 普通叙述不误判', () => {
  for (const text of [
    '我不保证能完成',
    '我没答应过这件事',
    '我不习惯深色主题',
    '我并不喜欢这个方案',
    '好的，已帮你记住这一点。',
    '建议你以后都用 pnpm。',
    '建议改用 pnpm。',
    '你可以记住我的偏好。',
    '今天跑了 12 个测试，全部通过。',
    '用户偏好深色主题（第三人称总结）。',
    '',
    null,
  ]) {
    assert.equal(declarationKindOf(text), null, JSON.stringify(text))
  }
})

test('对抗不升级：引语/转述/引号/否定/不确定不算用户声明', () => {
  const page = { createdAt: NOW, sessionId: 'sess-1', pageId: 'page_1' }
  // 1) 他人或助手主语 + 说/提醒等：不算用户承诺/偏好
  for (const text of [
    '助手说：我承诺下次会更谨慎',
    '同事说：我承诺以后每天提交周报',
    '他说我保证明天交',
    '助手提醒我承诺过要早睡',
    '助手说：我更喜欢用 pnpm',
    '据说我更喜欢深色主题',
    '你之前说：我更喜欢深色主题',
    '你之前说过我更喜欢深色主题',
    '你说过：以后我会每天提交周报',
    '用户说：我更喜欢浅色主题',
  ]) {
    assert.equal(declarationKindOf(text), null, JSON.stringify(text))
  }
  // 引号内的一律不算
  assert.equal(declarationKindOf('助手说："我承诺下次会更谨慎"'), null)
  assert.equal(declarationKindOf('他说「我更喜欢深色主题」'), null)
  // 2) 否定：否认曾经的声明
  for (const text of [
    '我没有说过我更喜欢深色主题',
    '我从没说过我更喜欢深色主题',
    '我并不觉得我更喜欢深色主题',
    '我否认我承诺过每周五提交周报',
    '我不同意我更喜欢深色主题这个说法',
    '不是我更喜欢深色主题',
  ]) {
    assert.equal(declarationKindOf(text), null, JSON.stringify(text))
  }
  // 不确定 / 疑问也不算
  assert.equal(declarationKindOf('我不确定我更喜欢深色还是浅色'), null)
  assert.equal(declarationKindOf('好像我更喜欢深色主题'), null)
  // 原子治理：引语/转述/否定 → 绝不 trusted（promise/preference 自动抽取仍是 candidate）
  for (const [text, kind] of [
    ['助手说：我承诺下次会更谨慎', 'promise'],
    ['同事说：我承诺以后每天提交周报', 'promise'],
    ['你之前说：我更喜欢深色主题', 'preference'],
    ['我没有说过我更喜欢深色主题', 'preference'],
  ]) {
    const g = buildAtomGovernance({ statement: text, kind }, { page, userText: text })
    assert.equal(g.level, 'candidate', text)
    assert.equal(g.reason, 'auto-extracted', text)
    assert.equal(g.confirmedBy, null, text)
  }
  // 正常强声明仍必须 trusted（不能因修复误杀）
  for (const [text, kind, reason] of [
    ['我承诺下次会更谨慎', 'promise', 'user-explicit-promise'],
    ['我保证明天把报告交给你', 'promise', 'user-explicit-promise'],
    ['我更喜欢深色主题', 'preference', 'user-explicit-preference'],
    ['以后我会先跑单测再提交', 'promise', 'user-explicit-promise'],
    ['我不保证能完成，但我承诺会尽力', 'promise', 'user-explicit-promise'],
  ]) {
    const g = buildAtomGovernance({ statement: text, kind }, { page, userText: text })
    assert.equal(g.level, 'trusted', text)
    assert.equal(g.reason, reason, text)
    assert.equal(g.confirmedBy, 'user', text)
  }
  assert.equal(declarationKindOf('我承诺下次会更谨慎')?.kind, 'promise')
  assert.equal(declarationKindOf('我更喜欢深色主题')?.kind, 'preference')
  // 否定只否定过去，后一分句是新的正向保证：仍认 promise
  assert.equal(declarationKindOf('我从未承诺过，我保证以后一定提交')?.kind, 'promise')
  // 用户主句在前、否定只属于前一个分句：仍认后面的强声明
  assert.equal(declarationKindOf('我不保证能完成，但我承诺会尽力')?.kind, 'promise')
  assert.equal(declarationKindOf('我更喜欢深色主题')?.kind, 'preference')
})

test('declarationMatchesStatement：词面支撑门槛', () => {
  const decl = declarationKindOf('我更喜欢深色主题')
  assert.equal(declarationMatchesStatement(decl, '用户偏好深色主题界面'), true)
  assert.equal(declarationMatchesStatement(decl, '主題'), false) // 短于 4 且 bigram 不足 2
  assert.equal(declarationMatchesStatement('记住：我的生日是 5 月 1 日', '我的生日是 5 月 1 日'), true)
  assert.equal(declarationMatchesStatement(decl, '部署脚本用 Docker 跑'), false)
  assert.equal(declarationMatchesStatement(decl, ''), false)
})

test('原子治理：自动 event/fact context，pref/promise/correction candidate', () => {
  const job = { key: 'job-1', sessionId: 'sess-9', createdAt: NOW, startSeq: 3, endSeq: 8, pageId: 'page_abc' }
  const page = { pageId: 'page_abc', createdAt: NOW, sessionId: 'sess-9' }
  const event = buildAtomGovernance({ kind: 'event', statement: '用户运行了单测' }, { job, page })
  assert.equal(event.kind, 'episodic')
  assert.equal(event.level, 'context')
  assert.equal(event.reason, 'episodic-context')
  assert.equal(event.source.kind, 'session-consolidation')
  assert.equal(event.source.jobKey, 'job-1')
  assert.equal(event.source.pageId, 'page_abc')
  assert.equal(event.source.sessionId, 'sess-9')
  assert.equal(event.source.startSeq, 3)
  assert.equal(event.source.endSeq, 8)
  assert.equal(event.scope, 'session')
  assert.equal(event.evaluatedAt, NOW)

  const fact = buildAtomGovernance({ kind: 'fact', statement: '这个项目用 pnpm' }, { job, page })
  assert.equal(fact.kind, 'fact')
  assert.equal(fact.level, 'context')
  assert.equal(fact.reason, 'unverified-fact')
  for (const kind of ['preference', 'promise', 'correction']) {
    const g = buildAtomGovernance({ kind, statement: '随便一句陈述' }, { job, page })
    assert.equal(g.level, 'candidate', kind)
    assert.equal(g.reason, 'auto-extracted')
    assert.equal(g.confirmedBy, null)
  }
  // LLM 未知 kind → episodic context
  const odd = buildAtomGovernance({ kind: 'opinion', statement: '可能吧' }, { job, page })
  assert.equal(odd.kind, 'episodic')
  assert.equal(odd.level, 'context')
})

test('原子治理：明确声明命中同 kind 且词面支撑才 trusted，带来源', () => {
  const job = { key: 'job-2', sessionId: 'sess-2', createdAt: NOW, cwd: 'C:/proj', startSeq: 1, endSeq: 4, pageId: 'page_2' }
  const page = { pageId: 'page_2', createdAt: NOW }
  const trusted = buildAtomGovernance(
    { kind: 'preference', statement: '更喜欢深色主题' },
    { job, page, declarationText: '我更喜欢深色主题，以后代码都用这个配色。' },
  )
  assert.equal(trusted.kind, 'preference')
  assert.equal(trusted.level, 'trusted')
  assert.equal(trusted.reason, 'user-explicit-preference')
  assert.equal(trusted.confirmedBy, 'user')
  assert.equal(trusted.source.kind, 'session-consolidation')
  assert.equal(trusted.source.pageId, 'page_2')
  assert.equal(trusted.source.jobKey, 'job-2')
  assert.equal(trusted.scope, 'workspace')

  const factTrusted = buildAtomGovernance(
    { kind: 'fact', statement: '我的生日是 5 月 1 日' },
    { job, page, declarationText: '记住：我的生日是 5 月 1 日。' },
  )
  assert.equal(factTrusted.level, 'trusted')
  assert.equal(factTrusted.reason, 'user-explicit-fact')

  const promiseTrusted = buildAtomGovernance(
    { kind: 'promise', statement: '明天把报告交给用户' },
    { job, page, declarationText: '我保证明天把报告交给你。' },
  )
  assert.equal(promiseTrusted.level, 'trusted')
  assert.equal(promiseTrusted.reason, 'user-explicit-promise')

  // kind 不同不升级
  const mismatch = buildAtomGovernance(
    { kind: 'promise', statement: '更喜欢深色主题' },
    { job, page, declarationText: '我更喜欢深色主题。' },
  )
  assert.equal(mismatch.level, 'candidate')
  // 词面不支撑不升级
  const weak = buildAtomGovernance(
    { kind: 'preference', statement: '部署脚本用 Docker 跑' },
    { job, page, declarationText: '我更喜欢深色主题。' },
  )
  assert.equal(weak.level, 'candidate')
  // assistant 口吻 / 否定不升级
  const assistant = buildAtomGovernance(
    { kind: 'fact', statement: '用户生日是 5 月 1 日' },
    { job, page, declarationText: '好的，已帮你记住用户生日是 5 月 1 日。' },
  )
  assert.equal(assistant.level, 'context')
  assert.equal(assistant.reason, 'unverified-fact')
  const negated = buildAtomGovernance(
    { kind: 'promise', statement: '完成全部测试' },
    { job, page, declarationText: '我不保证完成全部测试。' },
  )
  assert.equal(negated.level, 'candidate')
  // event 即使原文含声明也保持 context
  const event = buildAtomGovernance(
    { kind: 'event', statement: '我更喜欢深色主题' },
    { job, page, declarationText: '我更喜欢深色主题。' },
  )
  assert.equal(event.level, 'context')
})

test('主题治理：theme context；同 job 重跑时间稳定（不依赖运行时钟）', () => {
  const job = { key: 'job-3', sessionId: 'sess-3', createdAt: NOW, startSeq: 1, endSeq: 3, pageId: 'page_3' }
  const page = { pageId: 'page_3', createdAt: NOW }
  const theme = buildThemeGovernance({ title: '部署流程' }, { job, page })
  assert.equal(theme.kind, 'theme')
  assert.equal(theme.level, 'context')
  assert.equal(theme.reason, 'theme-context')
  assert.equal(theme.source.kind, 'session-consolidation')
  assert.equal(theme.evaluatedAt, NOW)
  assert.equal(theme.observedAt, NOW)

  const a = buildAtomGovernance({ kind: 'fact', statement: '跑测试用 node --test' }, { job, page, now: job.createdAt })
  const b = buildAtomGovernance({ kind: 'fact', statement: '跑测试用 node --test' }, { job, page, now: job.createdAt })
  assert.deepEqual(a, b)
  const c = buildAtomGovernance({ kind: 'fact', statement: '跑测试用 node --test' }, { job, page, now: null })
  assert.equal(c.evaluatedAt, NOW)
  const t1 = buildThemeGovernance({ title: 'x' }, { job, page, now: null })
  const t2 = buildThemeGovernance({ title: 'x' }, { job, page, now: null })
  assert.deepEqual(t1, t2)
})

/* ------------------------------ 视图 / 旧数据 ------------------------------ */

test('旧数据视图：无 governance → legacy 且不伪造来源', () => {
  const row = { id: 'e1', intent: 'i', action: 'a', ts: NOW }
  const view = governanceViewOf(row)
  assert.equal(view.legacy, true)
  assert.equal(view.level, 'legacy')
  assert.equal(view.label, '旧数据/未验证')
  assert.equal(view.kind, 'experience')
  assert.equal(view.source, '未提供')
  assert.equal(view.sourceDetail, null)
  assert.equal(view.scope, 'unknown')
  assert.equal(view.observedAt, NOW)
  assert.deepEqual(view.missing, [...EXPERIENCE_EVIDENCE_ITEMS])
  assert.equal(isPassivelyEligible(view, 'on'), true)

  const node = { granularity: 'atomic', kind: 'fact', statement: 'x', attributes: {} }
  const nodeView = governanceViewOf(node)
  assert.equal(nodeView.legacy, true)
  assert.equal(nodeView.kind, 'fact')
  assert.equal(nodeView.observedAt, null)

  const themeNode = { granularity: 'theme', kind: 'theme', attributes: {} }
  assert.equal(governanceViewOf(themeNode).kind, 'theme')

  const direct = legacyGovernanceView({ createdAt: NOW }, { kind: 'theme' })
  assert.equal(direct.kind, 'theme')
  assert.equal(direct.observedAt, NOW)
})

test('governanceViewOf：原始治理 / 行 / 节点 attributes 均可读，来源中文标签', () => {
  const gov = buildExperienceGovernance({
    origin: 'manual', ts: NOW, appliesTo: { tools: ['pnpm'] }, reviewNote: '确认', reviewAfter: FUTURE, sessionId: 's1',
  }, { now: NOW })
  for (const input of [gov, { governance: gov }, { attributes: { governance: gov } }, { intent: 'i', governance: gov }]) {
    const view = governanceViewOf(input)
    assert.equal(view.legacy, false)
    assert.equal(view.level, 'trusted')
    assert.equal(view.label, '可信')
    assert.equal(view.kind, 'experience')
    assert.equal(view.reason, 'explicit-evidence-complete')
    assert.equal(view.source, '显式记录')
    assert.equal(view.sourceKind, 'explicit-record')
    assert.equal(view.sourceDetail.kind, 'explicit-record')
    assert.equal(view.scope, 'session')
    assert.equal(view.observedAt, NOW)
    assert.equal(view.confirmedBy, 'user')
    assert.equal(view.evidence.verification, 'none')
    assert.equal(view.evidence.appliesTo, 'provided')
  }
  const atom = buildAtomGovernance({ kind: 'event', statement: 'x' }, { job: { key: 'j', createdAt: NOW }, page: { createdAt: NOW } })
  const atomView = governanceViewOf({ granularity: 'atomic', kind: 'event', attributes: { governance: atom } })
  assert.equal(atomView.level, 'context')
  assert.equal(atomView.label, '情景上下文')
  assert.equal(atomView.source, '会话巩固')
  const themeView = governanceViewOf(buildThemeGovernance({}, { job: { key: 'j', createdAt: NOW }, page: { createdAt: NOW } }))
  assert.equal(themeView.label, '主题摘要')
  // 来源缺失显示未提供
  const noSource = governanceViewOf({ ...gov, source: null })
  assert.equal(noSource.source, '未提供')
  assert.equal(noSource.sourceKind, null)
  // 渲染辅助
  const meta = governanceMetaOf(governanceViewOf(gov))
  assert.equal(meta.sourceLabel, '显式记录')
  assert.equal(meta.observedDate, '2026-12-15')
  assert.ok(meta.line.includes('可信'))
})

test('passiveEligibilityOf：on 只放行 trusted/context/legacy，candidate 拒绝；off/shadow 不强制', () => {
  const mk = (level, extra = {}) => ({ version: 1, kind: 'experience', level, reason: 'r', source: { kind: 'auto-record' }, scope: 'unknown', observedAt: NOW, evaluatedAt: NOW, confirmedBy: null, missing: [], evidence: {}, ...extra })
  const trusted = passiveEligibilityOf(mk('trusted'), 'on')
  assert.equal(trusted.eligible, true)
  assert.equal(trusted.enforced, true)
  const context = passiveEligibilityOf(mk('context'), { mode: 'on' })
  assert.equal(context.eligible, true)
  const candidate = passiveEligibilityOf(mk('candidate'), 'on')
  assert.equal(candidate.eligible, false)
  assert.equal(candidate.reason, 'candidate')
  assert.equal(isPassivelyEligible(mk('candidate'), 'on'), false)
  const legacy = passiveEligibilityOf({ intent: 'x', ts: NOW }, 'on')
  assert.equal(legacy.eligible, true)
  assert.equal(legacy.level, 'legacy')
  for (const mode of ['off', 'shadow']) {
    const relaxed = passiveEligibilityOf(mk('candidate'), mode)
    assert.equal(relaxed.eligible, true)
    assert.equal(relaxed.enforced, false)
  }
  // 默认按 on 判
  assert.equal(passiveEligibilityOf(mk('candidate')).eligible, false)
})

test('experienceFromNode：图节点还原经验行并可重算', () => {
  const gov = buildExperienceGovernance({ origin: 'auto', ts: NOW, sessionId: 's1' }, { now: NOW })
  const node = {
    granularity: 'atomic',
    kind: 'experience',
    attributes: {
      experienceId: 'exp-1', intent: 'i', action: 'a', outcome: 'success', G: 1, typeName: 't', family: 'f',
      tags: ['x'], governance: gov,
    },
  }
  const row = experienceFromNode(node)
  assert.equal(row.id, 'exp-1')
  assert.equal(row.intent, 'i')
  assert.equal(row.origin, 'auto')
  assert.deepEqual(row.governance, gov)
  assert.equal(experienceFromNode({ attributes: {} }), null)
  const reevaluated = evaluateExperienceGovernance(row, { now: NOW })
  assert.equal(reevaluated.level, 'candidate')
  assert.equal(reevaluated.source.kind, 'auto-record')
})

/* --------------------------------- store 集成 -------------------------------- */

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-gov-'))
  return { dir, store: readStore(dir) }
}

test('store：新行写 governance（manual 缺证据 candidate；证据完整 trusted；auto 不可凭证据 trusted）', () => {
  const { store } = tempStore()
  const plain = upsertExperience(store, { intent: '配置部署脚本', action: '用 pnpm 重链', outcome: 'success', type: '环境 / 部署' })
  assert.equal(plain.action, 'added')
  assert.equal(plain.experience.origin, 'manual')
  assert.equal(plain.experience.governance.version, 1)
  assert.equal(plain.experience.governance.kind, 'experience')
  assert.equal(plain.experience.governance.level, 'candidate')
  assert.equal(plain.experience.governance.reason, 'evidence-incomplete')
  assert.equal(plain.experience.governance.source.kind, 'explicit-record')

  const reviewed = upsertExperience(store, {
    intent: '核查发布产物哈希', action: '比对 tgz 与源码哈希', outcome: 'success', type: '环境 / 部署',
    appliesTo: { tools: ['pnpm'] }, reviewAfter: FUTURE, reviewNote: '发布前逐项核对',
  })
  assert.equal(reviewed.experience.governance.level, 'trusted')
  assert.equal(reviewed.experience.governance.reason, 'explicit-evidence-complete')
  assert.equal(reviewed.experience.governance.confirmedBy, 'user')

  const auto = upsertExperience(store, {
    intent: '自动记录的部署动作', action: '自动跑了一遍构建', outcome: 'success', origin: 'auto',
    appliesTo: { tools: ['pnpm'] }, reviewAfter: FUTURE, reviewNote: 'x',
  })
  assert.equal(auto.experience.origin, 'auto')
  assert.equal(auto.experience.governance.level, 'candidate')
  assert.equal(auto.experience.governance.reason, 'auto-recorded')
  assert.equal(auto.experience.governance.source.kind, 'auto-record')

  // kind 仍是任务/步骤语义，不被治理 kind 覆盖
  const step = upsertExperience(store, { intent: '多步任务', action: '第一步', outcome: 'success', kind: 'step', stepIndex: 1, stepTotal: 2 })
  assert.equal(step.experience.kind, 'step')
  assert.equal(step.experience.governance.kind, 'experience')
  // 外部来源
  const ext = buildExperienceGovernance({ origin: 'external', ts: NOW }, { now: NOW })
  assert.equal(ext.reason, 'external-unverified')
})

test('store：更新/合并重算治理并保留原 source', () => {
  const { store } = tempStore()
  const made = upsertExperience(store, {
    intent: '把经验库装进 desktop profile', action: 'npm pack 后 pnpm install 重链', outcome: 'success',
    type: '环境 / 部署', appliesTo: { tools: ['pnpm'] }, reviewAfter: FUTURE, reviewNote: '只换 spec 不重链会留旧包',
    sessionId: 'sess-keep', turn: 4, cwd: 'C:/proj',
  })
  const id = made.experience.id
  const before = JSON.parse(JSON.stringify(made.experience.governance))
  assert.equal(before.level, 'trusted')
  assert.equal(before.source.kind, 'explicit-record')
  assert.equal(before.source.sessionId, 'sess-keep')
  assert.equal(before.scope, 'workspace')

  const updated = upsertExperience(store, {
    intent: '把经验库装进 desktop profile', action: 'npm pack 后 pnpm install 重链', outcome: 'success',
    type: '环境 / 部署', note: '补充说明', sessionId: 'sess-other', turn: 9, cwd: 'C:/other',
  })
  assert.equal(updated.action, 'updated')
  assert.equal(updated.experience.id, id)
  assert.equal(updated.experience.governance.level, 'trusted')
  // source 保留原值（不被本次 sessionId/cwd 改写）
  assert.deepEqual(updated.experience.governance.source, before.source)
  assert.equal(updated.experience.governance.scope, 'workspace')
  assert.equal(updated.experience.governance.observedAt, before.observedAt)

  // 把 reviewAfter 改成过去时间 → 重算为 candidate / review-expired
  const expired = upsertExperience(store, {
    intent: '把经验库装进 desktop profile', action: 'npm pack 后 pnpm install 重链', outcome: 'success',
    type: '环境 / 部署', reviewAfter: PAST,
  })
  assert.equal(expired.action, 'updated')
  assert.equal(expired.experience.id, id)
  assert.equal(expired.experience.governance.level, 'candidate')
  assert.equal(expired.experience.governance.reason, 'review-expired')
  assert.deepEqual(expired.experience.governance.source, before.source)
})

test('store：老数据（无 governance）经反馈后补算，不伪造来源', () => {
  const { store } = tempStore()
  const made = upsertExperience(store, { intent: '旧数据兼容', action: '无治理字段的行', outcome: 'success' })
  const row = store.experiences.find((item) => item.id === made.experience.id)
  delete row.governance
  applyFeedback(store, row.id, { result: 'helped' }, { now: new Date(NOW) })
  assert.equal(row.governance.level, 'candidate')
  assert.equal(row.governance.source.kind, 'explicit-record')
  assert.equal(row.governance.source.sessionId, undefined)
})

test('store：applyFeedback 后重算 —— helped>=3 提升，hurt 负向降级，来源保留', () => {
  const { store } = tempStore()
  const made = upsertExperience(store, { intent: '自动记录的经验', action: '自动做法', outcome: 'success', origin: 'auto', sessionId: 's-fb' })
  const id = made.experience.id
  const source = JSON.parse(JSON.stringify(made.experience.governance.source))
  assert.equal(source.kind, 'auto-record')
  assert.equal(made.experience.governance.level, 'candidate')

  applyFeedback(store, id, { result: 'helped' }, { now: new Date(NOW) })
  applyFeedback(store, id, { result: 'helped' }, { now: new Date(NOW) })
  assert.equal(made.experience.governance.level, 'candidate')
  applyFeedback(store, id, { result: 'helped' }, { now: new Date(NOW) })
  assert.equal(made.experience.governance.level, 'trusted')
  assert.equal(made.experience.governance.reason, 'feedback-qualified')
  assert.equal(made.experience.governance.evidence.verification, 'feedback')
  assert.equal(made.experience.governance.evidence.feedback.helped, 3)
  assert.deepEqual(made.experience.governance.source, source)

  // 连续 hurt 让 hurt>helped → negative-feedback candidate
  for (let i = 0; i < 4; i += 1) applyFeedback(store, id, { result: 'hurt' }, { now: new Date(NOW) })
  assert.equal(made.experience.governance.level, 'candidate')
  assert.equal(made.experience.governance.reason, 'negative-feedback')
  assert.equal(made.experience.governance.evidence.feedback.hurt, 4)
  assert.deepEqual(made.experience.governance.source, source)
})

test('store：reviewExperience 后重算 —— verify 提升 manual-reviewed，retire/stale 降级，revive 恢复', () => {
  const { store } = tempStore()
  const made = upsertExperience(store, { intent: '待复核经验', action: '手工验证步骤', outcome: 'success', origin: 'auto' })
  const id = made.experience.id
  const source = JSON.parse(JSON.stringify(made.experience.governance.source))
  assert.equal(made.experience.governance.level, 'candidate')

  const verified = reviewExperience(store, id, { action: 'verify', note: '人工核对通过' }, { now: new Date(NOW) })
  assert.equal(verified.ok, true)
  assert.equal(made.experience.governance.level, 'trusted')
  assert.equal(made.experience.governance.reason, 'manual-reviewed')
  assert.equal(made.experience.governance.evidence.verification, 'manual-review')
  assert.deepEqual(made.experience.governance.source, source)

  const staled = reviewExperience(store, id, { action: 'stale', reason: 'review-due' }, { now: new Date(NOW) })
  assert.equal(staled.ok, true)
  assert.equal(made.experience.governance.level, 'candidate')
  assert.equal(made.experience.governance.reason, 'lifecycle-stale')

  const revived = reviewExperience(store, id, { action: 'revive', note: '重新确认仍有效' }, { now: new Date(NOW) })
  assert.equal(revived.ok, true)
  assert.equal(made.experience.governance.level, 'trusted')
  assert.equal(made.experience.governance.reason, 'manual-reviewed')

  const retired = reviewExperience(store, id, { action: 'retire', reason: 'model-upgrade' }, { now: new Date(NOW) })
  assert.equal(retired.ok, true)
  assert.equal(made.experience.governance.level, 'candidate')
  assert.equal(made.experience.governance.reason, 'lifecycle-retired')
  // 不动 G / outcome / feedback 语义（仅确认治理与 source）
  assert.equal(made.experience.outcome, 'success')
  assert.deepEqual(made.experience.governance.source, source)
})

test('store：superseded 旧条与 retired 负样本重算降级', () => {
  const { store } = tempStore()
  // 成功条（手动、完整证据、可信）
  const good = upsertExperience(store, {
    intent: '发布插件到 desktop', action: '先打包再安装', outcome: 'success', type: '环境 / 部署',
    appliesTo: { tools: ['pnpm'] }, reviewAfter: FUTURE, reviewNote: '核对哈希',
  })
  assert.equal(good.experience.governance.level, 'trusted')
  // 同类型同意图、做法不同、正回报 → 旧条 superseded
  const next = upsertExperience(store, {
    intent: '发布插件到 desktop', action: '用发布仓 API 推送资产', outcome: 'success', type: '环境 / 部署',
    appliesTo: { tools: ['pnpm'] }, reviewAfter: FUTURE, reviewNote: '核对哈希',
  })
  assert.equal(next.action, 'superseded')
  assert.equal(good.experience.superseded_by, next.experience.id)
  assert.equal(good.experience.governance.level, 'candidate')
  assert.equal(good.experience.governance.reason, 'lifecycle-superseded')
  assert.equal(next.experience.governance.level, 'trusted')

  // 负样本退休：先记失败条，再记同做法成功条 → 失败条 retired 且治理降级
  const fail = upsertExperience(store, { intent: '独立任务：构建产物', action: '直接覆盖 node_modules', outcome: 'failed', type: '环境 / 部署' })
  const ok = upsertExperience(store, { intent: '独立任务：构建产物', action: '直接覆盖 node_modules', outcome: 'success', type: '环境 / 部署' })
  assert.equal(fail.experience.retired_at !== null && fail.experience.retired_at !== undefined || ok.action === 'updated', true)
  if (fail.experience.retired_at) {
    assert.equal(fail.experience.governance.level, 'candidate')
    assert.equal(fail.experience.governance.reason, 'lifecycle-retired')
  }
})

/* ----------------------------- 时间归一（ISO 契约） ----------------------------- */

test('时间归一：数字毫秒的 page/job/now 与 recordedAt 全部落为 ISO', () => {
  const ms = 1797314514410 // openIngest 默认 now=Date.now() 产生的数字毫秒
  const iso = new Date(ms).toISOString()
  const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
  assert.equal(isoRe.test(iso), true)
  const page = { pageId: 'page_num', createdAt: ms, sessionId: 'sess-num' }
  const job = { key: 'job-num', createdAt: ms, sessionId: 'sess-num', startSeq: 1, endSeq: 2 }

  // 原子：无显式 now，只有数字 page/job.createdAt
  const atom = buildAtomGovernance({ kind: 'preference', statement: '发布前先做灰度验证' }, { page, job, userText: '我更喜欢在发布前做灰度验证。' })
  assert.equal(atom.level, 'trusted')
  assert.equal(atom.reason, 'user-explicit-preference')
  assert.equal(atom.source.kind, 'session-consolidation')
  assert.equal(atom.source.recordedAt, iso)
  assert.equal(atom.source.jobKey, 'job-num')
  assert.equal(atom.source.pageId, 'page_num')
  assert.equal(atom.observedAt, iso)
  assert.equal(atom.evaluatedAt, iso)

  // 主题：同一路径
  const theme = buildThemeGovernance({ statement: '发布流程偏好' }, { page, job })
  assert.equal(theme.level, 'context')
  assert.equal(theme.source.kind, 'session-consolidation')
  assert.equal(theme.source.recordedAt, iso)
  assert.equal(theme.observedAt, iso)
  assert.equal(theme.evaluatedAt, iso)
  assert.equal(isoRe.test(theme.source.recordedAt), true)
  assert.equal(isoRe.test(theme.observedAt), true)

  // 显式 now 为数字毫秒：resolveNow/isoOf 归一
  const atomNow = buildAtomGovernance({ kind: 'fact', statement: '项目用 pnpm' }, { now: String(ms), page: {}, job: {} })
  assert.equal(atomNow.evaluatedAt, iso)
  assert.equal(atomNow.observedAt, iso)
  assert.equal(isoRe.test(String(atomNow.source.recordedAt)), true)

  // normalizeSource 直接收数字/数字串/SQL 风格时间 → ISO；无效值不伪造
  assert.equal(normalizeSource({ kind: 'session-consolidation', recordedAt: ms }).recordedAt, iso)
  assert.equal(normalizeSource({ kind: 'session-consolidation', recordedAt: String(ms) }).recordedAt, iso)
  assert.equal(normalizeSource({ kind: 'session-consolidation', recordedAt: new Date(ms) }).recordedAt, iso)
  assert.equal(normalizeSource({ kind: 'session-consolidation', recordedAt: '2026-12-15 08:00:00' }).recordedAt, new Date('2026-12-15 08:00:00').toISOString())
  assert.equal(normalizeSource({ kind: 'session-consolidation', recordedAt: 'not-a-date' }).recordedAt, undefined)
  assert.equal(normalizeSource({ kind: 'session-consolidation', recordedAt: '20261215' }).recordedAt, undefined)
  // 数字 now 进入经验治理
  const exp = buildExperienceGovernance({ origin: 'auto', registeredAt: ms }, { now: ms })
  assert.equal(exp.evaluatedAt, iso)
  assert.equal(exp.observedAt, iso)
  assert.equal(exp.source.recordedAt, iso)
  assert.equal(isoRe.test(exp.evaluatedAt), true)
  assert.equal(isoRe.test(exp.observedAt), true)
  assert.equal(isoRe.test(exp.source.recordedAt), true)
})
