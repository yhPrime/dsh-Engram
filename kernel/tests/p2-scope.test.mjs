/**
 * P2 作用域隔离 + 注入负反馈读侧接线测试。仅用系统 Temp 与假数据，不触真实库/网络/LLM。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import {
  buildAtomGovernance,
  buildExperienceGovernance,
  buildThemeGovernance,
  governanceViewOf,
  normalizeSource,
  scopeDistributionOf,
  scopeEligibilityOf,
  workspaceKeyOf,
} from '../memory-governance.js'
import { buildPassiveCandidates, createPassiveRecallHook, resetPassiveStateForTests, workspaceKeyFromContextOf } from '../passive-recall.js'
import { buildPassiveMemory } from '../passive-memory.js'
import { buildTools } from '../tools.js'
import { readStore, readUsage, upsertExperience, writeStore } from '../store.js'
import { closeAllGamStores } from '../event/record-bridge.js'
import { openGraphStore } from '../graph/graph-store.js'
import { openPageStore } from '../event/page-store.js'
import { createGamPipeline, sessionCwdOfEvents } from '../consolidate/runtime.js'
import { openIngest } from '../consolidate/ingest.js'

const ROOT_ALPHA = 'C:\\Work\\Alpha'
const ROOT_BETA = 'C:\\Work\\Beta'
const KEY_ALPHA = workspaceKeyOf(ROOT_ALPHA)
const KEY_BETA = workspaceKeyOf('c:/work/beta/')
const QUERY = '部署前先运行完整测试套件'
const THEME_TEXT = '用户希望系统保留原话、身份与时间线'

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-p2-scope-'))
}

function cleanup(dir) {
  try { closeAllGamStores() } catch { /* ignore */ }
  try { resetPassiveStateForTests() } catch { /* ignore */ }
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

function toolsFor(dataDir, extra = {}) {
  const built = buildTools((definition) => definition, {
    dataDir, autoBind: false, autoRecord: false, skillAutoDraft: false, usageLog: false, ...extra,
  })
  return {
    record: built.find((tool) => tool.name === 'engram_record'),
    recall: built.find((tool) => tool.name === 'engram_recall'),
  }
}

function hostExec(id, cwd) {
  return { agent: { id, session: { header: { cwd } } } }
}

const BASE_PASSIVE_CONFIG = {
  passiveRecall: 'on', passiveRecallMemory: 'off', passiveRecallMinScore: 0.05, passiveRecallMaxItems: 5,
  passiveRecallMaxChars: 1200, passiveRecallCooldownTurns: 0, currentModel: 'deepseek-flash',
}

function seedExperienceRows(dataDir, rows) {
  const store = readStore(dataDir)
  for (const row of rows) upsertExperience(store, row)
  writeStore(dataDir, store)
  return store
}

function seedMemoryGraph(dataDir, cwd) {
  const root = path.join(dataDir, 'gam')
  const pages = openPageStore({ root })
  const page = pages.put({ text: THEME_TEXT, sessionId: 'session-memory', seqFrom: 10, seqTo: 20, tokenCount: 120 })
  const graph = openGraphStore({ root })
  const source = { kind: 'session-consolidation', cwd, sessionId: 'session-memory' }
  const governance = buildThemeGovernance({ id: 'theme-memory' }, { source })
  const theme = graph.putNode({
    granularity: 'theme', kind: 'memory', title: '记忆与身份', cSum: THEME_TEXT,
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 10, endSeq: 20, entities: ['记忆', '身份'], governance },
  })
  const atomic = graph.putNode({
    granularity: 'atomic', kind: 'fact', statement: '用户要求即使 AGI 到来也要认出本人',
    attributes: { sessionId: 'session-memory', pageId: page.pageId, startSeq: 10, endSeq: 20, order: 0, conf: 0.9, governance },
  })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'page', id: page.pageId }, role: 'source' })
  graph.linkPointer({ from: atomic.nodeId, to: { kind: 'page', id: page.pageId }, role: 'source' })
  graph.linkPointer({ from: theme.nodeId, to: { kind: 'node', id: atomic.nodeId }, role: 'theme', confidence: 0.9 })
  graph.close()
}

test('1. 默认配置只新增 scopeIsolation=shadow，不动既有阈值与治理默认', () => {
  assert.equal(ENGINE_CONFIG_DEFAULTS.scopeIsolation, 'shadow')
  assert.equal(ENGINE_CONFIG_DEFAULTS.trustGovernance, 'shadow')
  assert.equal(ENGINE_CONFIG_DEFAULTS.passiveRecallMinScore, 0.2)
  assert.equal(ENGINE_CONFIG_DEFAULTS.passiveRecallMemoryMinScore, 0.4)
})

test('2. workspaceKeyOf 规范化 Windows 路径并产出稳定短键', () => {
  const key = workspaceKeyOf('  C:\\Work\\Alpha  ')
  assert.match(key, /^ws_[0-9a-f]{16}$/)
  assert.equal(key, workspaceKeyOf('c:/work/alpha///'))
  assert.equal(key, workspaceKeyOf('C:/WORK/ALPHA/'))
  assert.notEqual(key, workspaceKeyOf(ROOT_BETA))
  assert.equal(workspaceKeyOf(''), '')
  assert.equal(workspaceKeyOf('   '), '')
  assert.equal(workspaceKeyOf(null), '')
  assert.equal(workspaceKeyOf(42), '')
  const long = workspaceKeyOf('C:\\' + 'very-long-directory-name-'.repeat(20))
  assert.equal(long, workspaceKeyOf('c:/' + 'very-long-directory-name-'.repeat(20)))
  assert.equal(long.length, key.length)
})

test('3. normalizeSource 保留 cwd/turn/sessionId，三个治理构建器写入 workspaceKey 且 legacy 透传空键', () => {
  const src = normalizeSource({ kind: 'session-consolidation', cwd: ROOT_ALPHA, turn: 3, sessionId: 'sess-1' })
  assert.equal(src.cwd, ROOT_ALPHA)
  assert.equal(src.turn, 3)
  assert.equal(src.sessionId, 'sess-1')
  const experienceGov = buildExperienceGovernance({ id: 'e1', intent: 'i', action: 'a', outcome: 'success' }, { source: { cwd: ROOT_ALPHA, sessionId: 'sess-1' } })
  assert.equal(experienceGov.workspaceKey, KEY_ALPHA)
  assert.equal(experienceGov.scope, 'workspace')
  const atomGov = buildAtomGovernance({ id: 'a1', kind: 'fact', statement: '事实' }, { source: { kind: 'session-consolidation', cwd: ROOT_BETA, sessionId: 'sess-2' } })
  assert.equal(atomGov.workspaceKey, KEY_BETA)
  assert.equal(atomGov.scope, 'workspace')
  const themeGov = buildThemeGovernance({ id: 't1' }, { source: { kind: 'session-consolidation', cwd: ROOT_ALPHA, sessionId: 'sess-1' } })
  assert.equal(themeGov.workspaceKey, KEY_ALPHA)
  assert.equal(governanceViewOf(atomGov).workspaceKey, KEY_BETA)
  const legacy = governanceViewOf({ id: 'old', intent: '旧经验', action: '旧做法' })
  assert.equal(legacy.legacy, true)
  assert.equal(legacy.workspaceKey, '')
  const prime = buildAtomGovernance({ id: 'p1', kind: 'fact', statement: '导入记忆' }, { scope: 'unknown' })
  assert.equal(prime.workspaceKey, '')
  assert.equal(prime.scope, 'unknown')
})

test('4. scopeEligibilityOf 纯函数规则矩阵', () => {
  const ws = (key) => ({ governance: { version: 1, kind: 'experience', level: 'trusted', reason: 'ok', scope: 'workspace', workspaceKey: key, source: { kind: 'manual', cwd: ROOT_ALPHA } } })
  const rowAlpha = ws(KEY_ALPHA)
  for (const mode of ['off', 'shadow', undefined]) {
    assert.deepEqual(scopeEligibilityOf(rowAlpha, { mode, workspaceKey: KEY_BETA }), { eligible: true, enforced: false, reason: 'not-enforced' })
    assert.deepEqual(scopeEligibilityOf({ governance: { scope: 'unknown' } }, { mode }), { eligible: true, enforced: false, reason: 'not-enforced' })
  }
  const on = (input, context = {}) => scopeEligibilityOf(input, { mode: 'on', ...context })
  assert.deepEqual(on({ id: 'legacy-row' }, { workspaceKey: KEY_ALPHA }), { eligible: true, enforced: true, reason: 'legacy' })
  assert.equal(on(governanceViewOf({ id: 'legacy-row' }), { workspaceKey: KEY_BETA }).eligible, true)
  assert.equal(on(rowAlpha, { workspaceKey: KEY_ALPHA }).eligible, true)
  assert.equal(on(rowAlpha, { workspaceKey: KEY_BETA }).reason, 'workspace-mismatch')
  assert.equal(on(rowAlpha, {}).reason, 'workspace-unknown')
  assert.equal(on(ws(''), { workspaceKey: KEY_ALPHA }).reason, 'workspace-mismatch')
  const gov = (scope, extra = {}) => ({ governance: { version: 1, kind: 'experience', level: 'trusted', reason: 'ok', scope, ...extra } })
  assert.equal(on(gov('global', { workspaceKey: '' }), {}).eligible, true)
  assert.equal(on(gov('global', { workspaceKey: '' }), {}).reason, 'global')
  const sessionRow = gov('session', { source: { sessionId: 'sess-a' } })
  assert.equal(on(sessionRow, { sessionId: 'sess-a' }).eligible, true)
  assert.equal(on({ governance: { version: 1, kind: 'experience', level: 'trusted', scope: 'session' }, sessionId: 'sess-b' }, { sessionId: 'sess-b' }).eligible, true)
  assert.equal(on(sessionRow, { sessionId: 'sess-b' }).reason, 'session-mismatch')
  assert.equal(on(sessionRow, {}).reason, 'session-mismatch')
  assert.equal(on(gov('unknown'), { workspaceKey: KEY_ALPHA }).reason, 'scope-unknown')
  const dist = scopeDistributionOf([rowAlpha, gov('global'), gov('unknown'), { id: 'legacy' }], { workspaceKey: KEY_ALPHA })
  assert.equal(dist.total, 4)
  assert.equal(dist.wouldFilter, 1)
  assert.equal(dist.byReason['scope-unknown'], 1)
})

test('5. sessionCwdOfEvents 兼容多种会话头形状，缺失为 null', () => {
  assert.equal(sessionCwdOfEvents([{ seq: 1, type: 'session', cwd: ROOT_ALPHA }]), ROOT_ALPHA)
  assert.equal(sessionCwdOfEvents([{ seq: 1, type: 'session/created', data: { cwd: ROOT_BETA } }]), ROOT_BETA)
  assert.equal(sessionCwdOfEvents([{ seq: 1, type: 'turn/start', payload: { cwd: '  C:\\Work\\Gamma  ' } }]), 'C:\\Work\\Gamma')
  assert.equal(sessionCwdOfEvents([{ seq: 1, type: 'session', data: { session: { cwd: 'C:/Work/Delta' } } }]), 'C:/Work/Delta')
  assert.equal(sessionCwdOfEvents([{ seq: 1, type: 'turn/start' }]), null)
  assert.equal(sessionCwdOfEvents([]), null)
})

test('6. ingest job 记录批次 cwd / options.cwd，旧 job 无 cwd 保持 null', async () => {
  const dir = tempRoot()
  try {
    const root = path.join(dir, 'gam')
    fs.mkdirSync(path.join(root, 'ingest'), { recursive: true })
    fs.writeFileSync(path.join(root, 'ingest', 'queue.jsonl'), JSON.stringify({ type: 'job', key: 'old-key', sessionId: 'old-sess', pageId: 'p-old', status: 'pending' }) + '\n')
    const ingest = openIngest({ root, sessionId: 's-cwd', maxTokens: 10000, threshold: 0.99 })
    assert.equal(ingest.pending().find((job) => job.key === 'old-key').cwd, null)
    await ingest.push({ text: '第一条批次原话，用来验证 cwd 进入 job。', role: 'user', turn: 1, sourceSeq: 1, cwd: '  ' + ROOT_BETA + '  ' })
    const sealed = ingest.seal('manual')
    assert.equal(sealed.cwd, ROOT_BETA)
    const root2 = path.join(dir, 'gam2')
    const ingest2 = openIngest({ root: root2, sessionId: 's-cwd2', cwd: ROOT_ALPHA, maxTokens: 10000, threshold: 0.99 })
    await ingest2.push({ text: '第二条批次原话没有逐条 cwd，应回落到 options.cwd。', role: 'user', turn: 1, sourceSeq: 1 })
    assert.equal(ingest2.seal('manual').cwd, ROOT_ALPHA)
  } finally { cleanup(dir) }
})

test('7. runtime→ingest→consolidator：会话文件 cwd 进入原子与主题治理 workspaceKey（临时库/规则降级，无网络）', async () => {
  const dir = tempRoot()
  try {
    const sessionsRoot = path.join(dir, 'sessions')
    const sessionDir = path.join(sessionsRoot, 's-cwd')
    fs.mkdirSync(sessionDir, { recursive: true })
    const lines = [JSON.stringify({ seq: 1, type: 'session', cwd: ROOT_ALPHA })]
    let seq = 1
    for (let turn = 1; turn <= 4; turn += 1) {
      seq += 1
      const userText = '第 ' + turn + ' 轮原话：部署前先运行完整测试套件，再核对回滚记录，任何结论都能回到证据。'
      lines.push(JSON.stringify({ seq, type: 'user/message', data: { turn, source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }))
      seq += 1
      const assistantText = '第 ' + turn + ' 轮回复：已记录测试套件、回滚记录与审批证据，按步骤核对全部条目。'
      lines.push(JSON.stringify({ seq, type: 'assistant/message', data: { turn, message: { content: [{ type: 'text', text: assistantText }] } } }))
    }
    fs.writeFileSync(path.join(sessionDir, 'session.v4.jsonl'), lines.join('\n') + '\n')
    const pipeline = createGamPipeline({
      config: { consolidation: 'on', consolidationMaxTokens: 20, consolidationThreshold: 0.5, sessionsRoot },
      dataDirOf: () => dir,
      llm: null,
      audit: () => {},
    })
    const result = await pipeline.ingestSession('s-cwd')
    assert.ok(result && result.consolidated && result.consolidated.processed >= 1, JSON.stringify(result).slice(0, 400))
    pipeline.close()
    const graph = openGraphStore({ root: path.join(dir, 'gam'), lock: false })
    try {
      const nodes = graph.listNodes({ limit: 1000 }).items
      const governed = nodes.filter((node) => node.attributes && node.attributes.governance && typeof node.attributes.governance === 'object')
      const atomics = governed.filter((node) => node.granularity === 'atomic')
      const themes = governed.filter((node) => node.granularity === 'theme')
      assert.ok(atomics.length >= 1, '至少一个原子节点带治理')
      assert.ok(themes.length >= 1, '至少一个主题节点带治理')
      for (const node of [...atomics, ...themes]) {
        const gov = node.attributes.governance
        assert.equal(gov.workspaceKey, KEY_ALPHA)
        assert.equal(gov.scope, 'workspace')
        assert.equal(gov.source.cwd, ROOT_ALPHA)
        assert.equal(gov.source.sessionId, 's-cwd')
      }
    } finally { graph.close() }
  } finally { cleanup(dir) }
})

test('8. shadow 不改被动经验输出，只在治理统计/usage 里给出 scope.wouldFilter；trust off 不被作用域 shadow 影响', () => {
  const dir = tempRoot()
  try {
    seedExperienceRows(dir, [
      { intent: QUERY, action: '运行 alpha 测试脚本', outcome: 'success', type: '范围Alpha', cwd: ROOT_ALPHA },
      { intent: QUERY, action: '运行 beta 测试脚本', outcome: 'success', type: '范围Beta', cwd: ROOT_BETA },
    ])
    const offConfig = { ...BASE_PASSIVE_CONFIG, trustGovernance: 'shadow', scopeIsolation: 'off' }
    const shadowConfig = { ...BASE_PASSIVE_CONFIG, trustGovernance: 'shadow', scopeIsolation: 'shadow' }
    const off = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: offConfig, workspaceKey: KEY_ALPHA, sessionId: 'sess-alpha' })
    const shadow = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: shadowConfig, workspaceKey: KEY_ALPHA, sessionId: 'sess-alpha' })
    assert.ok(off.items.length >= 1)
    assert.deepEqual(shadow.items, off.items)
    assert.equal(shadow.items.length, 2)
    assert.equal(shadow.governance.scope.mode, 'shadow')
    assert.ok(shadow.governance.scope.wouldFilter >= 1)
    assert.ok(shadow.governance.scope.eligible >= 1)
    const trustOffShadow = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: { ...BASE_PASSIVE_CONFIG, trustGovernance: 'off', scopeIsolation: 'shadow' }, workspaceKey: KEY_ALPHA })
    const trustOff = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: { ...BASE_PASSIVE_CONFIG, trustGovernance: 'off', scopeIsolation: 'off' }, workspaceKey: KEY_ALPHA })
    assert.deepEqual(trustOffShadow.items, trustOff.items)
    assert.equal(Object.prototype.hasOwnProperty.call(trustOffShadow, 'governance'), false)
    assert.equal(Object.prototype.hasOwnProperty.call(trustOffShadow, 'scope'), false)
  } finally { cleanup(dir) }
})

test('9. scopeIsolation=on + trustGovernance=off 仍按作用域过滤被动经验：同区/global/legacy/session 允许，跨区/unknown 拒绝并记原因', () => {
  const dir = tempRoot()
  try {
    const rows = [
      { intent: QUERY, action: '运行 alpha 测试脚本', outcome: 'success', type: '范围Alpha', cwd: ROOT_ALPHA },
      { intent: QUERY, action: '运行 beta 测试脚本', outcome: 'success', type: '范围Beta', cwd: ROOT_BETA },
      { intent: QUERY, action: '运行全局测试脚本', outcome: 'success', type: '范围Global', cwd: ROOT_ALPHA },
      { intent: QUERY, action: '运行会话测试脚本', outcome: 'success', type: '范围Session', cwd: ROOT_ALPHA, sessionId: 'sess-allowed' },
      { intent: QUERY, action: '运行别的会话测试脚本', outcome: 'success', type: '范围Other', cwd: ROOT_ALPHA, sessionId: 'sess-other' },
      { intent: QUERY, action: '运行旧数据测试脚本', outcome: 'success', type: '范围Legacy', cwd: ROOT_ALPHA },
      { intent: QUERY, action: '运行未知作用域测试脚本', outcome: 'success', type: '范围Unknown', cwd: ROOT_ALPHA },
    ]
    const store = seedExperienceRows(dir, rows)
    const byAction = (action) => store.experiences.find((row) => row.action === action)
    const globalRow = byAction('运行全局测试脚本')
    globalRow.governance = { ...globalRow.governance, scope: 'global', workspaceKey: '' }
    const sessionRow = byAction('运行会话测试脚本')
    sessionRow.governance = { ...sessionRow.governance, scope: 'session', workspaceKey: '', source: { ...sessionRow.governance.source, sessionId: 'sess-allowed' } }
    const otherRow = byAction('运行别的会话测试脚本')
    otherRow.governance = { ...otherRow.governance, scope: 'session', workspaceKey: '', source: { ...otherRow.governance.source, sessionId: 'sess-other' } }
    delete byAction('运行旧数据测试脚本').governance
    const unknownRow = byAction('运行未知作用域测试脚本')
    unknownRow.governance = { ...unknownRow.governance, scope: 'unknown' }
    writeStore(dir, store)
    const config = { ...BASE_PASSIVE_CONFIG, trustGovernance: 'off', scopeIsolation: 'on' }
    const result = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config, workspaceKey: KEY_ALPHA, sessionId: 'sess-allowed' })
    const actions = result.items.map((item) => item.action).sort()
    assert.deepEqual(actions, ['运行 alpha 测试脚本', '运行会话测试脚本', '运行全局测试脚本', '运行旧数据测试脚本'].sort(), JSON.stringify(result.items.map((i) => i.action)))
    const rejectedOf = (id) => result.rejected.find((row) => row.kind === 'experience' && row.id === id)
    assert.equal(rejectedOf(byAction('运行 beta 测试脚本').id).reason, 'workspace-mismatch')
    assert.equal(rejectedOf(otherRow.id).reason, 'session-mismatch')
    assert.equal(rejectedOf(unknownRow.id).reason, 'scope-unknown')
    assert.equal(Object.prototype.hasOwnProperty.call(result, 'governance'), false)
    assert.equal(result.scope.mode, 'on')
    assert.ok(result.scope.wouldFilter >= 3)
    assert.ok(result.scope.eligible >= 4)
    // 当前工作区未知时：workspace 条目被拒 reason workspace-unknown，global/legacy 仍可注入。
    const noCtx = buildPassiveCandidates({ dataDir: dir, intent: QUERY, config: { ...config, passiveRecallMinScore: 0.05 }, workspaceKey: '', sessionId: '' })
    assert.deepEqual(noCtx.items.map((item) => item.action).sort(), ['运行全局测试脚本', '运行旧数据测试脚本'].sort(), JSON.stringify(noCtx.items.map((i) => i.action)))
    assert.ok(noCtx.rejected.some((row) => row.reason === 'workspace-unknown'))
  } finally { cleanup(dir) }
})

test('10. 图记忆卡 on 按 workspaceKey 过滤并记 reason；shadow 只统计不改 items', () => {
  const dir = tempRoot()
  try {
    seedMemoryGraph(dir, ROOT_ALPHA)
    const base = { passiveRecallMemory: 'on', passiveRecallMemoryMinScore: 0.05, passiveRecallMemoryMaxChars: 400 }
    const alpha = buildPassiveMemory({ dataDir: dir, intent: THEME_TEXT, config: { ...base, trustGovernance: 'off', scopeIsolation: 'on' }, workspaceKey: KEY_ALPHA, sessionId: 'sess-alpha' })
    assert.ok(alpha.items.length >= 1, JSON.stringify(alpha).slice(0, 500))
    assert.equal(alpha.scope.mode, 'on')
    assert.ok(alpha.scope.eligible >= 1)
    const beta = buildPassiveMemory({ dataDir: dir, intent: THEME_TEXT, config: { ...base, trustGovernance: 'off', scopeIsolation: 'on' }, workspaceKey: KEY_BETA, sessionId: 'sess-beta' })
    assert.deepEqual(beta.items, [])
    assert.ok(beta.rejected.some((row) => row.kind === 'memory' && row.reason === 'workspace-mismatch'), JSON.stringify(beta.rejected))
    assert.ok(beta.scope.wouldFilter >= 1)
    const off = buildPassiveMemory({ dataDir: dir, intent: THEME_TEXT, config: { ...base, trustGovernance: 'shadow', scopeIsolation: 'off' }, workspaceKey: KEY_BETA })
    const shadow = buildPassiveMemory({ dataDir: dir, intent: THEME_TEXT, config: { ...base, trustGovernance: 'shadow', scopeIsolation: 'shadow' }, workspaceKey: KEY_BETA })
    assert.ok(off.items.length >= 1)
    assert.equal(shadow.items.length, off.items.length, 'shadow 不得改变记忆卡条目数')
    assert.deepEqual(shadow.items.map((item) => item.nodeId), off.items.map((item) => item.nodeId))
    assert.equal(shadow.governance.scope.mode, 'shadow')
    assert.ok(shadow.governance.scope.wouldFilter >= 1)
  } finally { cleanup(dir) }
})

test('11. workspaceKeyFromContextOf 从 session/payload 多字段兼容提取工作区键', () => {
  assert.equal(workspaceKeyFromContextOf({ header: { cwd: ROOT_ALPHA } }, {}), KEY_ALPHA)
  assert.equal(workspaceKeyFromContextOf({ cwd: ROOT_ALPHA }, {}), KEY_ALPHA)
  assert.equal(workspaceKeyFromContextOf(null, { agent: { session: { meta: { cwd: ROOT_BETA } } } }), KEY_BETA)
  assert.equal(workspaceKeyFromContextOf(null, { workspace: ROOT_ALPHA }), KEY_ALPHA)
  assert.equal(workspaceKeyFromContextOf({}, {}), '')
})

test('12. 主动召回·图路径：on 默认按执行上下文工作区过滤；includeCrossScope 返回跨区并标 crossScope；off/shadow 回执不变', () => {
  const dir = tempRoot()
  try {
    const { record } = toolsFor(dir, { gamStore: true })
    record.execute({ intent: QUERY, action: '运行 alpha 完整测试脚本', outcome: 'success', typeName: '测试Alpha', force: true, cwd: ROOT_ALPHA }, hostExec('seed-alpha', ROOT_ALPHA))
    record.execute({ intent: QUERY, action: '运行 beta 完整测试脚本', outcome: 'success', typeName: '测试Beta', force: true, cwd: ROOT_BETA }, hostExec('seed-beta', ROOT_BETA))
    closeAllGamStores()
    const execAlpha = hostExec('sess-alpha', ROOT_ALPHA)
    const run = (extra, args = {}) => toolsFor(dir, { trustGovernance: 'off', readOnly: true, usageLog: false, ...extra }).recall.execute({ intent: QUERY, limit: 5, ...args }, execAlpha)
    const off = run({ scopeIsolation: 'off' })
    const shadow = run({ scopeIsolation: 'shadow' })
    assert.deepEqual(shadow, off, 'scope shadow 不得改变回执')
    assert.equal(JSON.stringify(off).includes('"governance"'), false)
    assert.ok(off.candidates.length >= 2, JSON.stringify(off).slice(0, 600))
    const scoped = run({ scopeIsolation: 'on' })
    assert.ok(scoped.candidates.length >= 1, JSON.stringify(scoped).slice(0, 600))
    for (const candidate of scoped.candidates) {
      assert.equal(candidate.governance.workspaceKey, KEY_ALPHA)
      const alpha = JSON.stringify(candidate).includes('alpha') || (candidate.evidence || []).some((e) => String(e.id || '').includes('alpha') || String(e.action || '').includes('alpha'))
      assert.ok(alpha, '默认只返回当前工作区 alpha 条目：' + JSON.stringify(candidate).slice(0, 300))
    }
    assert.ok(scoped.scope && scoped.scope.mode === 'on' && scoped.scope.enforced === true)
    assert.ok(scoped.scope.filtered >= 1, JSON.stringify(scoped.scope))
    assert.equal(scoped.scope.includeCrossScope, false)
    const cross = run({ scopeIsolation: 'on' }, { includeCrossScope: true })
    assert.equal(cross.candidates.length, off.candidates.length, 'includeCrossScope 应返回同量候选')
    assert.equal(cross.scope.includeCrossScope, true)
    const flags = cross.candidates.map((c) => c.governance.crossScope)
    assert.ok(flags.includes(true), '跨区条目标 crossScope=true：' + JSON.stringify(flags))
    assert.ok(flags.includes(false), '同区条目标 crossScope=false：' + JSON.stringify(flags))
    for (const c of cross.candidates) {
      if (c.governance.workspaceKey === KEY_BETA) assert.equal(c.governance.crossScope, true)
      if (c.governance.workspaceKey === KEY_ALPHA) assert.equal(c.governance.crossScope, false)
    }
  } finally { cleanup(dir) }
})

test('13. 主动召回·图路径 memories：on 过滤跨区图节点，includeCrossScope 返回并标 crossScope', () => {
  const dir = tempRoot()
  try {
    seedMemoryGraph(dir, ROOT_BETA)
    const execBeta = hostExec('sess-beta', ROOT_BETA)
    const execAlpha = hostExec('sess-alpha', ROOT_ALPHA)
    const recallTool = (extra = {}) => toolsFor(dir, { trustGovernance: 'off', readOnly: true, usageLog: false, ...extra }).recall
    const blocked = recallTool({ scopeIsolation: 'on' }).execute({ intent: THEME_TEXT, limit: 5, memoryLimit: 5 }, execAlpha)
    assert.ok(blocked, '全过滤时仍应返回空回执而非空值')
    assert.deepEqual(blocked.memories || [], [])
    assert.ok(blocked.scope.filtered >= 1, JSON.stringify(blocked.scope))
    const allowed = recallTool({ scopeIsolation: 'on' }).execute({ intent: THEME_TEXT, limit: 5, memoryLimit: 5 }, execBeta)
    assert.ok(Array.isArray(allowed.memories) && allowed.memories.length >= 1, JSON.stringify(allowed).slice(0, 500))
    for (const mem of allowed.memories) assert.equal(mem.governance.crossScope, false)
    const cross = recallTool({ scopeIsolation: 'on' }).execute({ intent: THEME_TEXT, limit: 5, memoryLimit: 5, includeCrossScope: true }, execAlpha)
    assert.ok(Array.isArray(cross.memories) && cross.memories.length >= 1, JSON.stringify(cross).slice(0, 500))
    for (const mem of cross.memories) {
      assert.equal(mem.governance.workspaceKey, KEY_BETA)
      assert.equal(mem.governance.crossScope, true)
    }
  } finally { cleanup(dir) }
})

test('14. 主动召回·legacy 路径：on 过滤与 includeCrossScope，usage 记 scope 账；off/shadow 回执不变', () => {
  const dir = tempRoot()
  try {
    const { record } = toolsFor(dir, { gamStore: true })
    record.execute({ intent: QUERY, action: '运行 alpha 完整测试脚本', outcome: 'success', typeName: '测试Alpha', force: true, cwd: ROOT_ALPHA })
    record.execute({ intent: QUERY, action: '运行 beta 完整测试脚本', outcome: 'success', typeName: '测试Beta', force: true, cwd: ROOT_BETA })
    closeAllGamStores()
    const execAlpha = hostExec('sess-alpha', ROOT_ALPHA)
    const off = toolsFor(dir, { legacyRanking: true, readOnly: true, usageLog: false, trustGovernance: 'off', scopeIsolation: 'off' }).recall.execute({ intent: QUERY, limit: 5 }, execAlpha)
    const shadow = toolsFor(dir, { legacyRanking: true, readOnly: true, usageLog: false, trustGovernance: 'off', scopeIsolation: 'shadow' }).recall.execute({ intent: QUERY, limit: 5 }, execAlpha)
    assert.deepEqual(shadow, off, 'legacy scope shadow 不得改变回执')
    assert.equal(JSON.stringify(off).includes('"governance"'), false)
    assert.ok(off.candidates.length >= 2, JSON.stringify(off).slice(0, 700))
    const recallTool = toolsFor(dir, { legacyRanking: true, readOnly: true, usageLog: true, trustGovernance: 'off', scopeIsolation: 'on' }).recall
    const scoped = recallTool.execute({ intent: QUERY, limit: 5 }, execAlpha)
    assert.equal(scoped.candidates.length, 1, JSON.stringify(scoped).slice(0, 700))
    assert.equal(scoped.candidates[0].governance.workspaceKey, KEY_ALPHA)
    assert.equal(scoped.candidates[0].governance.crossScope, false)
    assert.equal(scoped.scope.mode, 'on')
    assert.ok(scoped.scope.filtered >= 1)
    const rows = readUsage(dir).filter((row) => row.tool === 'engram_recall')
    const last = rows[rows.length - 1]
    assert.ok(last && last.scope && last.scope.mode === 'on', JSON.stringify(last && last.scope))
    assert.ok(last.scope.filtered >= 1)
    const cross = recallTool.execute({ intent: QUERY, limit: 5, includeCrossScope: true }, execAlpha)
    assert.equal(cross.candidates.length, off.candidates.length)
    assert.equal(cross.scope.includeCrossScope, true)
    const flags = cross.candidates.map((c) => c.governance.crossScope)
    assert.ok(flags.includes(true) && flags.includes(false), JSON.stringify(flags))
    for (const c of cross.candidates) {
      if (c.governance.workspaceKey === KEY_BETA) assert.equal(c.governance.crossScope, true)
      if (c.governance.workspaceKey === KEY_ALPHA) assert.equal(c.governance.crossScope, false)
    }
  } finally { cleanup(dir) }
})

test('15. 注入负反馈：irrelevant 一次乘子 0.5（保留原分），两次隔离 injection-negative，outdated 隔离 injection-outdated', () => {
  const dir = tempRoot()
  try {
    const store = seedExperienceRows(dir, [
      { intent: QUERY, action: '运行 alpha 缓存清理脚本', outcome: 'success', type: '负反馈A', cwd: ROOT_ALPHA },
      { intent: QUERY, action: '运行 beta 缓存清理脚本', outcome: 'success', type: '负反馈B', cwd: ROOT_ALPHA },
      { intent: QUERY, action: '运行 gamma 缓存清理脚本', outcome: 'success', type: '负反馈C', cwd: ROOT_ALPHA },
    ])
    const config = { ...BASE_PASSIVE_CONFIG, trustGovernance: 'off', scopeIsolation: 'off', passiveRecallMaxItems: 5 }
    const call = () => buildPassiveCandidates({ dataDir: dir, intent: QUERY, config })
    const baseline = call()
    assert.equal(baseline.items.length, 3, JSON.stringify(baseline.items.map((i) => i.action)))
    const baseScore = new Map(baseline.items.map((item) => [item.id, item.score]))
    const find = (action) => store.experiences.find((row) => row.action === action)
    const a = find('运行 alpha 缓存清理脚本')
    const b = find('运行 beta 缓存清理脚本')
    const c = find('运行 gamma 缓存清理脚本')
    a.injectionFeedback = { irrelevant: 2 }
    b.injectionFeedback = { outdated: 1, irrelevant: 3 }
    c.injectionFeedback = { irrelevant: 1 }
    writeStore(dir, store)
    const penalized = call()
    assert.deepEqual(penalized.items.map((item) => item.id), [c.id])
    assert.ok(penalized.rejected.some((row) => row.kind === 'experience' && row.id === a.id && row.reason === 'injection-negative'))
    assert.ok(penalized.rejected.some((row) => row.kind === 'experience' && row.id === b.id && row.reason === 'injection-outdated'))
    const itemC = penalized.items[0]
    assert.equal(itemC.injectionMultiplier, 0.5)
    assert.equal(itemC.originalScore, baseScore.get(c.id))
    assert.equal(itemC.score, Math.round(baseScore.get(c.id) * 0.5 * 10000) / 10000)
    assert.ok(itemC.score <= itemC.originalScore)
    // 中性条目输出形状不变：不带 originalScore / injectionMultiplier。
    assert.equal(baseline.items.some((item) => Object.prototype.hasOwnProperty.call(item, 'injectionMultiplier')), false)
  } finally { cleanup(dir) }
})

test('16. 被动召回钩子：scope shadow 的统计写进 usage，session/event 生命周期重置去重状态且 shadow 不记 seen', async () => {
  const dir = tempRoot()
  try {
    const store = readStore(dir)
    const added = upsertExperience(store, { intent: QUERY, action: '运行 alpha 完整测试脚本', outcome: 'success', type: '钩子范围Alpha', cwd: ROOT_ALPHA })
    upsertExperience(store, { intent: QUERY, action: '运行 beta 完整测试脚本', outcome: 'success', type: '钩子范围Beta', cwd: ROOT_BETA })
    writeStore(dir, store)
    const alphaId = added.experience.id
    const baseConfig = { ...BASE_PASSIVE_CONFIG, passiveRecallMaxItems: 2, passiveRecallMaxChars: 600, passiveRecallCooldownTurns: 1, usageLog: true }
    const makeSession = (id, cwd) => {
      const events = []
      const nodes = []
      let seq = 0
      const push = (type, data) => { seq += 1; events.push({ seq, type, data }); nodes.push(seq) }
      return { push, session: { id, header: { cwd }, surface: { nodes }, eventAt: (target) => events.find((event) => event.seq === target) || null } }
    }
    const handle = makeSession('sess-hook', ROOT_ALPHA)
    handle.push('turn/start', { turn: 1 })
    handle.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: QUERY }] })
    const handlers = {}
    let unregistered = false
    const hook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'on', trustGovernance: 'shadow', scopeIsolation: 'shadow' }, dataDirOf: () => dir })
    const unregister = hook.register({ on: (name, fn) => { (handlers[name] ||= []).push(fn); return () => { handlers[name] = handlers[name].filter((f) => f !== fn); unregistered = true } } })
    assert.equal(typeof handlers['agent/pre-step']?.[0], 'function')
    assert.equal(typeof handlers['session/event']?.[0], 'function')
    const agent = { id: 'sess-hook', session: handle.session }
    const firstDecision = { messages: [] }
    await handlers['agent/pre-step'][0]({ agent }, async () => firstDecision)
    assert.equal(firstDecision.messages.length, 1)
    const firstRows = readUsage(dir).filter((row) => row.tool === 'passive-recall' && row.sessionId === 'sess-hook')
    const latest = firstRows[firstRows.length - 1]
    assert.equal(latest.governance.scope.mode, 'shadow')
    assert.ok(latest.governance.scope.wouldFilter >= 1, JSON.stringify(latest.governance.scope))
    assert.equal(handlers['agent/pre-step'].length, 1)
    assert.equal(handlers['session/event'].length, 1, 'register 同时挂 pre-step 与 session/event 两个监听')
    // 带 error 的 compaction/end 不重置：同轮冷却仍生效。
    handlers['session/event'][0]({ id: 'sess-hook' }, { type: 'compaction/end', error: 'boom' })
    const secondDecision = { messages: [] }
    await handlers['agent/pre-step'][0]({ agent }, async () => secondDecision)
    assert.equal(secondDecision.messages.length, 0)
    const secondRows = readUsage(dir).filter((row) => row.tool === 'passive-recall' && row.sessionId === 'sess-hook')
    assert.equal(secondRows[secondRows.length - 1].skipped, 'repeat')
    // 成功压缩无 error → 重置指纹/seen/冷却，同轮再次可注入。
    handlers['session/event'][0]({ id: 'sess-hook' }, { type: 'compaction/end', compactionId: 'c-ok' })
    const thirdDecision = { messages: [] }
    await handlers['agent/pre-step'][0]({ agent }, async () => thirdDecision)
    assert.equal(thirdDecision.messages.length, 1)
    const thirdRows = readUsage(dir).filter((row) => row.tool === 'passive-recall' && row.sessionId === 'sess-hook')
    assert.equal(thirdRows[thirdRows.length - 1].skipped, null)
    assert.ok(thirdRows[thirdRows.length - 1].ids.includes(alphaId))
    // session/disposed 删除会话条目：再次调用从头开始，仍能注入。
    handlers['session/event'][0]({ id: 'sess-hook' }, { type: 'session/disposed' })
    const fourthDecision = { messages: [] }
    await handlers['agent/pre-step'][0]({ agent }, async () => fourthDecision)
    assert.equal(fourthDecision.messages.length, 1)
    const fourthRows = readUsage(dir).filter((row) => row.tool === 'passive-recall' && row.sessionId === 'sess-hook')
    assert.equal(fourthRows[fourthRows.length - 1].skipped, null)
    unregister()
    assert.equal(unregistered, true)
    assert.equal(handlers['session/event'].length, 0)
    assert.equal(handlers['agent/pre-step'].length, 0)
    // shadow 模式只记账不记 seen/fingerprints：同轮回调重复运行不会变 repeat。
    resetPassiveStateForTests()
    const shadowHook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'shadow', passiveRecallCooldownTurns: 0, trustGovernance: 'off', scopeIsolation: 'on' }, dataDirOf: () => dir })
    const handleShadow = makeSession('sess-shadow', ROOT_ALPHA)
    handleShadow.push('turn/start', { turn: 1 })
    handleShadow.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: QUERY }] })
    const shadowDecision = { messages: [] }
    await shadowHook.listener({ agent: { id: 'sess-shadow', session: handleShadow.session } }, async () => shadowDecision)
    await shadowHook.listener({ agent: { id: 'sess-shadow', session: handleShadow.session } }, async () => shadowDecision)
    assert.equal(shadowDecision.messages.length, 0)
    const shadowRows = readUsage(dir).filter((row) => row.tool === 'passive-recall' && row.sessionId === 'sess-shadow')
    assert.equal(shadowRows.length, 2)
    assert.equal(shadowRows[0].skipped, null)
    assert.equal(shadowRows[1].skipped, null, 'shadow 不得记 seen/fingerprint')
  } finally { cleanup(dir) }
})