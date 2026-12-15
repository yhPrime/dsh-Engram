/**
 * P1 可信记忆治理：记录/反馈/复核闭环、图投影一致与 L0 零改写、被动注入与主动召回的 on/shadow/off 行为。
 * 仅用临时目录与假会话/假时钟，不触网、不调用模型、不读写真实 .exp。
 * Run: node --test kernel/tests/memory-governance-flow.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore, readUsage, upsertExperience, writeStore } from '../store.js'
import { closeAllGamStores, getGamStore, syncExperienceGovernance } from '../event/record-bridge.js'
import { openEventLog } from '../event/event-log.js'
import { resetPassiveStateForTests, createPassiveRecallHook, buildPassiveCandidates } from '../passive-recall.js'
import { governanceViewOf } from '../memory-governance.js'

const FUTURE = new Date(Date.now() + 30 * 86400000).toISOString()

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-gov-flow-'))
}

function toolsFor(dataDir, extra = {}) {
  const config = { dataDir, autoBind: false, autoRecord: false, skillAutoDraft: false, usageLog: false, ...extra }
  const built = buildTools((definition) => definition, config)
  return {
    record: built.find((tool) => tool.name === 'engram_record'),
    recall: built.find((tool) => tool.name === 'engram_recall'),
    feedback: built.find((tool) => tool.name === 'engram_feedback'),
    review: built.find((tool) => tool.name === 'engram_review'),
  }
}

function rowOf(dir, id) {
  return readStore(dir).experiences.find((row) => row.id === id)
}

function nodeOf(dir, nodeId) {
  return getGamStore(dir).graph.getNode(nodeId)
}

function makeSession(id) {
  const events = []
  const nodes = []
  let seq = 0
  const push = (type, data) => {
    seq += 1
    events.push({ seq, type, data })
    nodes.push(seq)
  }
  return { session: { id, surface: { nodes }, eventAt: (target) => events.find((event) => event.seq === target) || null }, push }
}

function fakeTurn(handle, turn, text) {
  handle.push('turn/start', { turn })
  handle.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

function passiveHook(dir, config) {
  return createPassiveRecallHook({ config: { dataDir: dir, ...config }, dataDirOf: () => dir })
}

function fileSnapshot(base) {
  const out = new Map()
  if (!fs.existsSync(base)) return out
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else out.set(path.relative(base, full).replaceAll('\\', '/'), fs.readFileSync(full))
    }
  }
  walk(base)
  return out
}

function seedLegacy(dir, input) {
  const store = readStore(dir)
  upsertExperience(store, input)
  writeStore(dir, store)
  const next = readStore(dir)
  const row = next.experiences.find((item) => item.intent === input.intent)
  assert.ok(row, 'legacy 夹具写入失败')
  const id = row.id
  delete row.governance
  writeStore(dir, next)
  return id
}

test('记录/反馈/复核闭环：auto 与缺证据 manual 为 candidate，完整证据与 verify/达标反馈升 trusted，hurt/过期/retire 降级；回执与 store 行一致', () => {
  const dir = tempRoot()
  try {
    const { record, feedback, review } = toolsFor(dir, { gamStore: true, trustGovernance: 'on' })
    const base = { typeName: '测试', force: true, cwd: 'governance-workspace' }

    const auto = record.execute({ ...base, intent: '自动记录部署候选经验', action: '先运行完整测试套件再发布', outcome: 'success', origin: 'auto' }, {})
    assert.equal(auto.governance.level, 'candidate')
    assert.equal(auto.governance.reason, 'auto-recorded')
    assert.equal(auto.governance.label, '候选')
    assert.equal(auto.governance.legacy, false)
    assert.equal(rowOf(dir, auto.id).governance.level, 'candidate')

    const weak = record.execute({ ...base, intent: '显式但缺证据的部署经验', action: '提交前人工复核清单', outcome: 'success', origin: 'manual' }, {})
    assert.equal(weak.governance.level, 'candidate')
    assert.equal(weak.governance.reason, 'evidence-incomplete')
    assert.equal(weak.governance.confirmedBy, null)
    for (const field of ['appliesTo', 'reviewNote', 'reviewAfter']) assert.ok(weak.governance.missing.includes(field), JSON.stringify(weak.governance.missing))

    const complete = record.execute({
      ...base,
      intent: '显式完整证据的部署经验',
      action: '发布前核对版本号与配置并留档',
      outcome: 'success',
      origin: 'manual',
      appliesTo: { models: ['deepseek-flash'], tools: ['engram_recall'], environment: 'local-desktop' },
      reviewNote: '人工核对了来源与适用范围',
      reviewAfter: FUTURE,
    }, {})
    assert.equal(complete.governance.level, 'trusted')
    assert.equal(complete.governance.reason, 'explicit-evidence-complete')
    assert.equal(complete.governance.confirmedBy, 'user')
    assert.equal(complete.governance.label, '可信')
    assert.equal(complete.governance.missing.includes('appliesTo'), false)
    assert.equal(complete.governance.missing.includes('reviewNote'), false)
    assert.equal(complete.governance.missing.includes('reviewAfter'), false)

    // auto 即使误带完整证据字段也不能靠证据升可信。
    const autoWithEvidence = record.execute({
      ...base,
      intent: '自动记录但误带证据字段的经验',
      action: '自动生成的动作说明',
      outcome: 'success',
      origin: 'auto',
      appliesTo: { models: ['deepseek-flash'] },
      reviewNote: '自动写入的说明不算人工证据',
      reviewAfter: FUTURE,
    }, {})
    assert.equal(autoWithEvidence.governance.level, 'candidate')
    assert.equal(autoWithEvidence.governance.reason, 'auto-recorded')

    const toVerify = record.execute({ ...base, intent: '待人工复核的部署经验', action: '先核对部署清单', outcome: 'success', origin: 'manual' }, {})
    assert.equal(toVerify.governance.reason, 'evidence-incomplete')
    const verified = review.execute({ action: 'verify', id: toVerify.id }, {})
    assert.equal(verified.gamSync && verified.gamSync.ok, true, JSON.stringify(verified.gamSync))
    const verifiedRow = rowOf(dir, toVerify.id)
    assert.equal(verifiedRow.verifiedBy, 'manual')
    assert.ok(verifiedRow.lastVerifiedAt)
    assert.equal(verifiedRow.governance.level, 'trusted')
    assert.equal(verifiedRow.governance.reason, 'manual-reviewed')
    assert.equal(verifiedRow.governance.confirmedBy, 'user')

    const fed = record.execute({ ...base, intent: '靠达标反馈提升的部署经验', action: '灰度观察后再全量', outcome: 'success', origin: 'auto' }, {})
    assert.equal(fed.governance.level, 'candidate')
    for (let i = 1; i <= 3; i += 1) {
      const fb = feedback.execute({ id: fed.id, result: 'helped', intent: fed.intent, note: '按此做法完成部署' }, {})
      if (i < 3) assert.equal(rowOf(dir, fed.id).governance.level, 'candidate')
      else {
        assert.equal(fb.gamSync && fb.gamSync.ok, true, JSON.stringify(fb.gamSync))
        const qualified = rowOf(dir, fed.id)
        assert.equal(qualified.governance.level, 'trusted')
        assert.equal(qualified.governance.reason, 'feedback-qualified')
        assert.ok(qualified.governance.evidence.verification === 'feedback')
      }
    }
    const hurt = feedback.execute({ id: fed.id, result: 'hurt', intent: fed.intent, note: '本次按此做法导致返工' }, {})
    assert.equal(hurt.gamSync && hurt.gamSync.ok, true, JSON.stringify(hurt.gamSync))
    const hurtRow = rowOf(dir, fed.id)
    assert.equal(hurtRow.governance.level, 'candidate')
    assert.equal(hurtRow.governance.reason, 'negative-feedback')
    assert.notEqual(hurtRow.governance.level, 'trusted')

    const expiring = record.execute({ ...base, intent: '复核后过期降级的部署经验', action: '按清单校验后发布', outcome: 'success', origin: 'manual' }, {})
    const expiredReceipt = review.execute({ action: 'verify', id: expiring.id, reviewAfter: '2020-01-01T00:00:00.000Z' }, {})
    assert.equal(expiredReceipt.gamSync && expiredReceipt.gamSync.ok, true, JSON.stringify(expiredReceipt.gamSync))
    const expiredRow = rowOf(dir, expiring.id)
    assert.equal(expiredRow.governance.level, 'candidate')
    assert.equal(expiredRow.governance.reason, 'review-expired')

    const retiring = record.execute({ ...base, intent: '复核后被退休的部署经验', action: '旧流程归档备份', outcome: 'success', origin: 'manual', appliesTo: { models: ['deepseek-flash'] }, reviewNote: '人工核对旧流程', reviewAfter: FUTURE }, {})
    assert.equal(retiring.governance.level, 'trusted')
    const retiredReceipt = review.execute({ action: 'retire', id: retiring.id, reason: 'manual' }, {})
    assert.equal(retiredReceipt.gamSync && retiredReceipt.gamSync.ok, true, JSON.stringify(retiredReceipt.gamSync))
    const retiredRow = rowOf(dir, retiring.id)
    assert.equal(retiredRow.governance.level, 'candidate')
    assert.equal(retiredRow.governance.reason, 'lifecycle-retired')

    for (const receipt of [auto, weak, complete, autoWithEvidence, toVerify, fed, expiring, retiring]) {
      const row = rowOf(dir, receipt.id)
      const node = nodeOf(dir, receipt.gam.nodeId)
      assert.ok(node, '缺图节点 ' + receipt.id)
      assert.deepEqual(node.attributes.governance, row.governance, '图/库治理不一致 ' + receipt.id)
    }
  } finally {
    closeAllGamStores()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('图投影与 L0：feedback 同步同 nodeId 追加新版本与治理事件，旧事件/页面原字节前缀不变；重复同步幂等', () => {
  const dir = tempRoot()
  try {
    const { record, feedback } = toolsFor(dir, { gamStore: true, trustGovernance: 'on' })
    const made = record.execute({ intent: '投影同步与零改写验证经验', action: '先做灰度再推广', outcome: 'success', origin: 'auto', typeName: '测试', force: true, cwd: 'governance-workspace' }, {})
    const nodeId = made.gam.nodeId
    const gamRoot = path.join(dir, 'gam')
    const beforeNode = structuredClone(nodeOf(dir, nodeId))
    const eventsBase = path.join(gamRoot, 'events')
    const pagesBase = path.join(gamRoot, 'pages')
    const eventsBefore = fileSnapshot(eventsBase)
    const pagesBefore = fileSnapshot(pagesBase)
    assert.ok(eventsBefore.size >= 1)
    assert.ok(pagesBefore.size >= 1)

    // 重复同步幂等：治理未变不追加事件/节点版本，且不改任何字节。
    const row0 = structuredClone(rowOf(dir, made.id))
    const skip1 = syncExperienceGovernance(dir, { experience: row0, cause: 'feedback', actor: 'user' })
    assert.equal(skip1.ok, true)
    assert.equal(skip1.skipped, true)
    assert.equal(skip1.reason, 'unchanged')
    assert.equal(skip1.eventId, null)
    assert.equal(skip1.version, beforeNode.version)
    const skip2 = syncExperienceGovernance(dir, { experience: row0, cause: 'review', actor: 'user' })
    assert.equal(skip2.skipped, true)
    assert.equal(skip2.reason, 'unchanged')
    assert.equal(nodeOf(dir, nodeId).version, beforeNode.version)
    assert.deepEqual(fileSnapshot(eventsBase), eventsBefore)
    assert.deepEqual(fileSnapshot(pagesBase), pagesBefore)

    // 反馈提升→负反馈降级，多次同步均落到同一 nodeId。
    const receipts = []
    for (let i = 0; i < 3; i += 1) receipts.push(feedback.execute({ id: made.id, result: 'helped', intent: made.intent, note: '按此做法完成发布' }, {}))
    const lastHelped = structuredClone(rowOf(dir, made.id))
    assert.equal(lastHelped.governance.level, 'trusted')
    assert.equal(lastHelped.governance.reason, 'feedback-qualified')
    const trustedNode = nodeOf(dir, nodeId)
    assert.equal(trustedNode.nodeId, nodeId)
    assert.deepEqual(trustedNode.attributes.governance, lastHelped.governance)
    const trustedView = governanceViewOf(trustedNode)
    assert.equal(trustedView.level, 'trusted')
    assert.equal(trustedView.label, '可信')
    assert.equal(trustedView.reason, 'feedback-qualified')
    assert.equal(trustedView.sourceKind, 'auto-record')

    const hurt = feedback.execute({ id: made.id, result: 'hurt', intent: made.intent, note: '按此做法回滚耗时过长' }, {})
    assert.equal(hurt.gamSync && hurt.gamSync.ok, true, JSON.stringify(hurt.gamSync))
    const after = structuredClone(rowOf(dir, made.id))
    assert.equal(after.governance.level, 'candidate')
    assert.equal(after.governance.reason, 'negative-feedback')
    const afterNode = nodeOf(dir, nodeId)
    assert.equal(afterNode.nodeId, nodeId)
    assert.equal(afterNode.version > beforeNode.version, true)
    assert.equal(afterNode.statement, beforeNode.statement)
    assert.equal(afterNode.title, beforeNode.title)
    assert.equal(afterNode.kind, beforeNode.kind)
    assert.equal(afterNode.granularity, beforeNode.granularity)
    assert.deepEqual(afterNode.sourceEventIds.slice(0, beforeNode.sourceEventIds.length), beforeNode.sourceEventIds)
    assert.deepEqual(afterNode.attributes.governance, after.governance)
    // 除 governance 外原有属性保持原样。
    for (const key of Object.keys(beforeNode.attributes)) {
      if (key === 'governance') continue
      assert.deepEqual(afterNode.attributes[key], beforeNode.attributes[key], '属性被意外改写：' + key)
    }

    // L0 旧字节原样：事件与页面都是原字节前缀/完全相等，只追加治理事件。
    const eventsAfter = fileSnapshot(eventsBase)
    const pagesAfter = fileSnapshot(pagesBase)
    for (const [rel, old] of eventsBefore) {
      const current = eventsAfter.get(rel)
      assert.ok(current && current.length >= old.length, '事件文件缩短/消失：' + rel)
      assert.equal(current.subarray(0, old.length).equals(old), true, '旧事件字节被改写：' + rel)
    }
    assert.equal(pagesAfter.size, pagesBefore.size)
    for (const [rel, old] of pagesBefore) assert.equal(pagesAfter.get(rel).equals(old), true, '页面原字节被改写：' + rel)

    closeAllGamStores()
    const log = openEventLog({ root: gamRoot, lock: false })
    try {
      const report = log.verify()
      assert.equal(report.ok, true, JSON.stringify(report.errors))
      const events = log.readAll()
      const oldCount = [...eventsBefore.values()].reduce((sum, buf) => sum + buf.toString('utf8').split('\n').filter((line) => line !== '').length, 0)
      assert.equal(events.length, oldCount + (afterNode.version - beforeNode.version))
      const appended = events.slice(oldCount)
      assert.ok(appended.length >= 2)
      assert.equal(appended.every((event) => event.payload && event.payload.governanceSync === true && event.payload.experienceId === made.id && event.payload.nodeId === nodeId), true)
      assert.equal(appended.every((event) => event.payload.cause === 'feedback' && event.source && event.source.kind === 'tool'), true)
      assert.equal(appended[appended.length - 1].payload.governance.level, 'candidate')
      assert.equal(appended[appended.length - 1].payload.governance.reason, 'negative-feedback')
      assert.ok(appended.some((event) => event.payload.governance.level === 'trusted'))
      for (let i = 1; i < events.length; i += 1) assert.equal(events[i].prev, events[i - 1].hash)
    } finally { log.close() }
  } finally {
    closeAllGamStores()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('被动注入 on：auto 候选经验被过滤并计账，可信经验与 legacy 旧数据可注入且元信息完整', async () => {
  const dir = tempRoot()
  try {
    const { record } = toolsFor(dir, { trustGovernance: 'on' })
    const auto = record.execute({ intent: '部署巡检流程自动候选', action: '自动候选专属动作', outcome: 'success', origin: 'auto', typeName: '测试', force: true }, {})
    const trusted = record.execute({
      intent: '部署巡检流程人工可信',
      action: '人工核验部署预检步骤',
      outcome: 'success',
      origin: 'manual',
      typeName: '测试',
      force: true,
      cwd: 'governance-workspace',
      appliesTo: { models: ['deepseek-flash'] },
      reviewNote: '人工核对了来源与适用范围',
      reviewAfter: FUTURE,
    }, {})
    assert.equal(trusted.governance.level, 'trusted')
    const legacyId = seedLegacy(dir, { intent: '部署巡检流程旧数据经验', action: '旧数据先核对配置再执行预检', outcome: 'success', type: '测试', cwd: '' })
    assert.equal(auto.governance.level, 'candidate')

    const config = { passiveRecall: 'on', trustGovernance: 'on', passiveRecallMinScore: 0.05, passiveRecallMaxItems: 5, passiveRecallMaxChars: 2000, passiveRecallCooldownTurns: 0, currentModel: 'deepseek-flash' }
    resetPassiveStateForTests()
    const hook = createPassiveRecallHook({ config, dataDirOf: () => dir })
    const handle = makeSession('sess-gov-on')
    fakeTurn(handle, 1, '部署巡检流程')
    const decision = { messages: [] }
    await hook.listener({ agent: { id: 'sess-gov-on', session: handle.session } }, async () => decision)
    assert.equal(decision.messages.length, 1)
    const text = decision.messages[0].content[0].text
    const lines = text.split('\n')
    assert.equal(text.includes('自动候选专属动作'), false, 'candidate 不应被注入：' + text)
    assert.equal(text.includes('人工核验部署预检步骤'), true, text)
    assert.equal(text.includes('旧数据先核对配置再执行预检'), true, text)
    const trustedMeta = lines.find((line) => line.includes('来源：') && line.includes('可信') && !line.includes('旧数据'))
    const legacyMeta = lines.find((line) => line.includes('来源：') && line.includes('旧数据/未验证'))
    assert.ok(trustedMeta, '缺可信元信息行：' + text)
    assert.match(trustedMeta, /来源：.*显式记录/)
    assert.match(trustedMeta, /范围：/)
    assert.match(trustedMeta, /观察时间：\d{4}-\d{2}-\d{2}/)
    assert.ok(trustedMeta.includes('可信'))
    assert.ok(legacyMeta, '缺旧数据元信息行：' + text)
    assert.ok(legacyMeta.includes('来源：未提供'), legacyMeta)
    assert.match(legacyMeta, /范围：/)
    assert.match(legacyMeta, /观察时间：/)
    assert.ok(legacyMeta.includes('旧数据/未验证'))

    const usage = readUsage(dir).filter((row) => row.sessionId === 'sess-gov-on' && row.tool === 'passive-recall').at(-1)
    assert.equal(usage.event, 'inject')
    assert.equal(usage.skipped, null)
    assert.equal(usage.governance.mode, 'on')
    assert.ok(usage.governance.experience.candidate >= 1)
    assert.ok(usage.governance.experience.trusted >= 1)
    assert.ok(usage.governance.experience.legacy >= 1)
    assert.ok(usage.governance.wouldFilter >= 1)
    assert.equal(usage.ids.includes(trusted.id), true)
    assert.equal(usage.ids.includes(legacyId), true)
    assert.equal(usage.ids.includes(auto.id), false)
    assert.ok(usage.rejected.some((row) => row.kind === 'experience' && row.id === auto.id && row.reason === 'candidate'), JSON.stringify(usage.rejected))

    // 只有候选时：on 下强制为空，usage 明确给出 emptyIfEnforced/wouldFilter。
    const onlyDir = tempRoot()
    try {
      const { record: rec2 } = toolsFor(onlyDir, { trustGovernance: 'on' })
      const onlyAuto = rec2.execute({ intent: '唯一自动候选巡检经验', action: '唯一自动候选动作', outcome: 'success', origin: 'auto', typeName: '测试', force: true }, {})
      resetPassiveStateForTests()
      const hook2 = createPassiveRecallHook({ config: { ...config, trustGovernance: 'on' }, dataDirOf: () => onlyDir })
      const h2 = makeSession('sess-only-candidate')
      fakeTurn(h2, 1, '唯一自动候选巡检经验')
      const d2 = { messages: [] }
      await hook2.listener({ agent: { id: 'sess-only-candidate', session: h2.session } }, async () => d2)
      assert.equal(d2.messages.length, 0)
      const u2 = readUsage(onlyDir).filter((row) => row.sessionId === 'sess-only-candidate' && row.tool === 'passive-recall').at(-1)
      assert.equal(u2.governance.mode, 'on')
      assert.equal(u2.governance.emptyIfEnforced, true)
      assert.ok(u2.governance.wouldFilter >= 1)
      assert.ok(u2.rejected.some((row) => row.id === onlyAuto.id && row.reason === 'candidate'))
      const built = buildPassiveCandidates({ dataDir: onlyDir, intent: '唯一自动候选巡检经验', config: { ...config, trustGovernance: 'on' } })
      assert.equal(built.items.length, 0)
      assert.equal(built.governance.emptyIfEnforced, true)
    } finally {
      fs.rmSync(onlyDir, { recursive: true, force: true })
    }

    // 可信经验被退休、达标反馈经验被最近 hurt 否决后都不再被动注入。
    const { review, feedback } = toolsFor(dir, { gamStore: true, trustGovernance: 'on' })
    const retiring = record.execute({ intent: '已退休的可信巡检流程', action: '退休可信专属动作', outcome: 'success', origin: 'manual', typeName: '测试', force: true, appliesTo: { models: ['deepseek-flash'] }, reviewNote: '人工核对', reviewAfter: FUTURE }, {})
    review.execute({ action: 'retire', id: retiring.id, reason: 'manual' }, {})
    const hurtRow = record.execute({ intent: '被负反馈否决的巡检流程', action: '负反馈候选专属动作', outcome: 'success', origin: 'auto', typeName: '测试', force: true }, {})
    for (let i = 0; i < 3; i += 1) feedback.execute({ id: hurtRow.id, result: 'helped', intent: hurtRow.intent, note: '帮助过' }, {})
    feedback.execute({ id: hurtRow.id, result: 'hurt', intent: hurtRow.intent, note: '后来导致返工' }, {})
    const config2 = { ...config, passiveRecallMaxItems: 5 }
    resetPassiveStateForTests()
    const hook3 = createPassiveRecallHook({ config: config2, dataDirOf: () => dir })
    for (const [sid, query, turn, blockedId, blockedAction] of [['sess-retired', '已退休的可信巡检流程', 1, retiring.id, '退休可信专属动作'], ['sess-hurt', '被负反馈否决的巡检流程', 1, hurtRow.id, '负反馈候选专属动作']]) {
      const h = makeSession(sid)
      fakeTurn(h, turn, query)
      const d = { messages: [] }
      await hook3.listener({ agent: { id: sid, session: h.session } }, async () => d)
      const injectedText = d.messages.map((message) => message.content.map((part) => part.text || '').join('')).join('\n')
      assert.equal(injectedText.includes(blockedAction), false, sid + ' 被降级经验不应被注入')
      const u = readUsage(dir).filter((row) => row.sessionId === sid && row.tool === 'passive-recall').at(-1)
      assert.equal(u.governance.mode, 'on')
      assert.equal((u.ids || []).includes(blockedId), false, sid + ' 注入记录的 ids 不应含被降级经验')
      const blockedRejected = (u.rejected || []).find((row) => row.kind === 'experience' && row.id === blockedId)
      if (blockedRejected) assert.ok(['candidate', 'invalid'].includes(blockedRejected.reason), sid + ' 拒绝原因异常：' + JSON.stringify(blockedRejected))
      assert.ok(u.governance.wouldFilter >= 1 || u.governance.experience.candidate >= 1 || u.governance.emptyIfEnforced === true)
    }
    assert.ok(rowOf(dir, retiring.id).retired_at, '退休行落库状态应为 retired')
    assert.equal(rowOf(dir, hurtRow.id).governance.level, 'candidate', 'hurt 后行治理应为 candidate')
    assert.equal(rowOf(dir, hurtRow.id).governance.reason, 'negative-feedback')
  } finally {
    resetPassiveStateForTests()
    closeAllGamStores()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('被动注入 shadow：输出与 off 完全一致但 usage 记治理分布与 wouldFilter；无治理字段泄漏到 off；passive shadow 不推进已读/指纹', async () => {
  const dir = tempRoot()
  try {
    const { record } = toolsFor(dir, { trustGovernance: 'off' })
    record.execute({ intent: '治理影子巡检流程自动候选', action: '影子候选专属动作', outcome: 'success', origin: 'auto', typeName: '测试', force: true }, {})
    record.execute({ intent: '治理影子巡检流程显式可信', action: '影子可信专属动作', outcome: 'success', origin: 'manual', typeName: '测试', force: true, appliesTo: { models: ['deepseek-flash'] }, reviewNote: '人工核对', reviewAfter: FUTURE }, {})
    const base = { passiveRecall: 'on', passiveRecallMinScore: 0.05, passiveRecallMaxItems: 5, passiveRecallMaxChars: 1500, passiveRecallCooldownTurns: 0, currentModel: 'deepseek-flash' }

    resetPassiveStateForTests()
    const offHook = passiveHook(dir, { ...base, trustGovernance: 'off' })
    const offHandle = makeSession('sess-gov-off')
    fakeTurn(offHandle, 1, '治理影子巡检流程')
    const dOff = { messages: [] }
    await offHook.listener({ agent: { id: 'sess-gov-off', session: offHandle.session } }, async () => dOff)
    assert.equal(dOff.messages.length, 1)
    const offText = dOff.messages[0].content[0].text
    assert.equal(offText.includes('影子候选专属动作'), true, 'off 不应过滤候选')
    assert.equal(offText.includes('来源：'), false, 'off 不应附治理元信息')
    const rowOff = readUsage(dir).filter((row) => row.sessionId === 'sess-gov-off' && row.tool === 'passive-recall').at(-1)
    assert.equal(rowOff.event, 'inject')
    assert.equal(Object.prototype.hasOwnProperty.call(rowOff, 'governance'), false)
    const builtOff = buildPassiveCandidates({ dataDir: dir, intent: '治理影子巡检流程', config: { ...base, trustGovernance: 'off' } })
    assert.equal(Object.prototype.hasOwnProperty.call(builtOff, 'governance'), false)
    assert.ok(builtOff.items.every((item) => !Object.prototype.hasOwnProperty.call(item, 'governance')))

    resetPassiveStateForTests()
    const shadowHook = passiveHook(dir, { ...base, trustGovernance: 'shadow' })
    const shadowHandle = makeSession('sess-gov-shadow')
    fakeTurn(shadowHandle, 1, '治理影子巡检流程')
    const dShadow = { messages: [] }
    await shadowHook.listener({ agent: { id: 'sess-gov-shadow', session: shadowHandle.session } }, async () => dShadow)
    assert.equal(dShadow.messages.length, 1)
    const shadowText = dShadow.messages[0].content[0].text
    assert.equal(shadowText, offText, 'shadow 注入文本必须与 off 一致')
    const rowShadow = readUsage(dir).filter((row) => row.sessionId === 'sess-gov-shadow' && row.tool === 'passive-recall').at(-1)
    assert.equal(rowShadow.event, 'inject')
    assert.equal(rowShadow.skipped, null)
    assert.deepEqual(rowShadow.ids, rowOff.ids)
    assert.equal(rowShadow.chars, rowOff.chars)
    assert.equal(rowShadow.fingerprint, rowOff.fingerprint)
    assert.equal(rowShadow.governance.mode, 'shadow')
    assert.ok(rowShadow.governance.experience.candidate >= 1)
    assert.ok(rowShadow.governance.experience.trusted >= 1)
    assert.equal(typeof rowShadow.governance.memory, 'object')
    assert.equal(typeof rowShadow.governance.eligible, 'number')
    assert.equal(typeof rowShadow.governance.wouldFilter, 'number')
    assert.equal(typeof rowShadow.governance.emptyIfEnforced, 'boolean')
    const builtShadow = buildPassiveCandidates({ dataDir: dir, intent: '治理影子巡检流程', config: { ...base, trustGovernance: 'shadow' } })
    assert.equal(builtShadow.items.length, builtOff.items.length)
    assert.equal(builtShadow.governance.mode, 'shadow')
    assert.equal(builtShadow.items.some((item) => Object.prototype.hasOwnProperty.call(item, 'governance')), false, 'shadow items 不应带治理视图')

    // passiveRecall=shadow（既有被动模式）只记 shadow、不注入也不推进 seen/指纹；切到 on 后同会话仍可注入，注入后才去重。
    const dedupDir = tempRoot()
    try {
      const { record: rec2 } = toolsFor(dedupDir, { trustGovernance: 'off' })
      const made = rec2.execute({ intent: '被动去重巡检流程', action: '先核对配置再执行巡检', outcome: 'success', typeName: '测试', force: true }, {})
      resetPassiveStateForTests()
      const config = { passiveRecall: 'shadow', trustGovernance: 'off', passiveRecallMinScore: 0.05, passiveRecallMaxItems: 2, passiveRecallMaxChars: 600, passiveRecallCooldownTurns: 0, currentModel: 'deepseek-flash' }
      const hook = createPassiveRecallHook({ config, dataDirOf: () => dedupDir })
      const h = makeSession('sess-dedup')
      fakeTurn(h, 1, '被动去重巡检流程')
      const d1 = { messages: [] }
      await hook.listener({ agent: { id: 'sess-dedup', session: h.session } }, async () => d1)
      assert.equal(d1.messages.length, 0)
      const u1 = readUsage(dedupDir).filter((row) => row.sessionId === 'sess-dedup' && row.tool === 'passive-recall').at(-1)
      assert.equal(u1.event, 'shadow')
      assert.equal(u1.mode, 'shadow')
      assert.equal(rowOf(dedupDir, made.id).retrievals || 0, 0, 'shadow 不应累 retrievals')
      config.passiveRecall = 'on'
      fakeTurn(h, 2, '被动去重巡检流程')
      const d2 = { messages: [] }
      await hook.listener({ agent: { id: 'sess-dedup', session: h.session } }, async () => d2)
      assert.equal(d2.messages.length, 1, 'shadow 阶段不应推进 seen/指纹')
      const u2 = readUsage(dedupDir).filter((row) => row.sessionId === 'sess-dedup' && row.tool === 'passive-recall').at(-1)
      assert.equal(u2.event, 'inject')
      assert.equal(u2.skipped, null)
      assert.ok(Number(rowOf(dedupDir, made.id).retrievals || 0) >= 1, 'on 注入后才记已读')
      fakeTurn(h, 3, '被动去重巡检流程')
      const d3 = { messages: [] }
      await hook.listener({ agent: { id: 'sess-dedup', session: h.session } }, async () => d3)
      assert.equal(d3.messages.length, 0, 'on 注入后同会话同指纹应去重')
      const u3 = readUsage(dedupDir).filter((row) => row.sessionId === 'sess-dedup' && row.tool === 'passive-recall').at(-1)
      assert.equal(u3.skipped, 'repeat')
    } finally {
      resetPassiveStateForTests()
      fs.rmSync(dedupDir, { recursive: true, force: true })
    }
  } finally {
    resetPassiveStateForTests()
    closeAllGamStores()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('主动召回：on 不过滤但附治理视图（候选/unverified 标注、legacy 标注），shadow/off 回执完全不变', () => {
  const dir = tempRoot()
  try {
    const { record } = toolsFor(dir, { gamStore: true, trustGovernance: 'on' })
    const auto = record.execute({ intent: '回滚发布自动候选流程', action: '先停流量再回滚版本', outcome: 'success', origin: 'auto', typeName: '测试', force: true }, {})
    assert.equal(auto.governance.level, 'candidate')
    const legacyId = seedLegacy(dir, { intent: '回滚发布旧数据流程', action: '旧数据先核对配置再回滚版本', outcome: 'success', type: '测试' })

    const recall = (mode, extra) => toolsFor(dir, { gamStore: true, trustGovernance: mode, usageLog: false, ...extra }).recall.execute({ intent: '回滚发布', limit: 5 }, {})

    const onLegacy = recall('on', { legacyRanking: true })
    assert.ok(Array.isArray(onLegacy.candidates))
    const idOf = (item) => item?.id || item?.evidence?.[0]?.id
    const autoCandidate = onLegacy.candidates.find((item) => idOf(item) === auto.id)
    const legacyCandidate = onLegacy.candidates.find((item) => idOf(item) === legacyId)
    assert.ok(autoCandidate, 'on 仍应返回自动候选：' + JSON.stringify(onLegacy.candidates.map(idOf)))
    assert.ok(legacyCandidate, '旧数据应可返回：' + JSON.stringify(onLegacy.candidates.map(idOf)))
    assert.equal(autoCandidate.governance.level, 'candidate')
    assert.equal(autoCandidate.governance.reason, 'auto-recorded')
    assert.equal(autoCandidate.governance.label, '候选')
    assert.equal(autoCandidate.governance.legacy, false)
    assert.equal(autoCandidate.governance.confirmedBy, null)
    assert.deepEqual(autoCandidate.evidence[0].governance, autoCandidate.governance)
    assert.equal(legacyCandidate.governance.legacy, true)
    assert.equal(legacyCandidate.governance.level, 'legacy')
    assert.equal(legacyCandidate.governance.label, '旧数据/未验证')
    assert.equal(legacyCandidate.governance.reason !== 'trusted', true)
    assert.deepEqual(legacyCandidate.evidence[0].governance, legacyCandidate.governance)

    const off = recall('off', { legacyRanking: true, readOnly: true })
    const shadow = recall('shadow', { legacyRanking: true, readOnly: true })
    assert.deepEqual(shadow, off, 'shadow 回执必须与 off 完全一致')
    assert.equal(JSON.stringify(off).includes('"governance"'), false)
    assert.equal(off.candidates.length, onLegacy.candidates.length, 'on 不应过滤主动召回候选')
    assert.ok(off.candidates.every((item) => !Object.prototype.hasOwnProperty.call(item, 'governance')))
    assert.ok(onLegacy.candidates.every((item) => item.governance && typeof item.governance.label === 'string'))

    // 默认图路径同样标注候选，且不因 shadow/off 改变回执。
    const graphOn = toolsFor(dir, { gamStore: true, trustGovernance: 'on', usageLog: false }).recall.execute({ intent: '回滚发布自动候选流程', limit: 5 }, {})
    const graphAuto = (graphOn.candidates || []).find((item) => idOf(item) === auto.id)
    assert.ok(graphAuto, '图路径应返回 auto 候选：' + JSON.stringify(graphOn).slice(0, 500))
    assert.equal(graphAuto.governance.level, 'candidate')
    assert.equal(graphAuto.governance.reason, 'auto-recorded')
    assert.equal(graphAuto.governance.label, '候选')
    assert.deepEqual(graphAuto.evidence[0].governance, graphAuto.governance)
    const graphOff = toolsFor(dir, { gamStore: true, trustGovernance: 'off', usageLog: false, readOnly: true }).recall.execute({ intent: '回滚发布自动候选流程', limit: 5 }, {})
    const graphShadow = toolsFor(dir, { gamStore: true, trustGovernance: 'shadow', usageLog: false, readOnly: true }).recall.execute({ intent: '回滚发布自动候选流程', limit: 5 }, {})
    assert.deepEqual(graphShadow, graphOff)
    assert.equal(JSON.stringify(graphOff).includes('"governance"'), false)
  } finally {
    closeAllGamStores()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
