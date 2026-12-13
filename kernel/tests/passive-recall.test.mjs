/**
 * 0.49.0 被动召回测试：候选构建 / 三道阀 / 注入钩子 / 记账 / 提示段预算。
 * Run: node kernel/tests/passive-recall.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  PASSIVE_KIND,
  buildPassiveCandidates,
  createPassiveRecallHook,
  latestTurnOf,
  latestUserIntentOf,
  normalizePassiveMode,
  passiveQueryVariants,
  renderPassiveMessage,
  resetPassiveStateForTests,
} from '../passive-recall.js'
import { readStore, readUsage, renderHint, upsertExperience, writeStore } from '../store.js'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message ? error.message : error))
  }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-passive-recall-'))
const store = readStore(dir)

const seed = [
  { intent: '给研学课件补一页过渡页', action: '克隆相邻页并改文字', outcome: 'success', type: 'PPT / 课件' },
  { intent: '研学课件史实核校流程', action: '先读史实底稿再落字', outcome: 'success', type: 'PPT / 课件' },
  { intent: '手工重排课件页码的旧做法', action: '手工重排全部页码', outcome: 'corrected', type: 'PPT / 课件' },
  { intent: '整份复制课件的过期做法', action: '直接复制整份课件', outcome: 'failed', type: 'PPT / 课件' },
  { intent: '别的模型专用的课件命令', action: '别的模型专用命令', outcome: 'success', type: 'PPT / 课件' },
]
for (const row of seed) upsertExperience(store, row)
// upsert 只改内存对象；被动召回走 readStore，必须先落盘。
writeStore(dir, store)
const seeded = store
const byIntent = (text) => seeded.experiences.find((row) => row.intent === text)
const superseded = byIntent('手工重排课件页码的旧做法')
assert.ok(superseded, 'superseded fixture 必须存在')
superseded.superseded_by = 'some-newer-id'
const expired = byIntent('整份复制课件的过期做法')
assert.ok(expired, 'expired fixture 必须存在')
expired.valid_to = '2000-01-01T00:00:00.000Z'
const mismatched = byIntent('别的模型专用的课件命令')
assert.ok(mismatched, 'mismatch fixture 必须存在')
mismatched.appliesTo = { models: ['gpt-other'] }
writeStore(dir, seeded)
assert.equal(readStore(dir).experiences.length, seed.length)

const deadIds = new Set([superseded.id, expired.id, mismatched.id])
const baseConfig = { passiveRecall: 'on', passiveRecallMinScore: 0.2, passiveRecallMaxItems: 2, passiveRecallMaxChars: 600, currentModel: 'deepseek-flash' }

function makeSession(id) {
  const events = []
  const nodes = []
  let seq = 0
  const push = (type, data) => {
    seq += 1
    events.push({ seq, type, data })
    nodes.push(seq)
  }
  const session = {
    id,
    surface: { nodes },
    eventAt: (target) => events.find((event) => event.seq === target) || null,
  }
  return { session, push }
}

function fakeTurn(handle, turn, text) {
  handle.push('turn/start', { turn })
  handle.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

await check('normalizePassiveMode：只认三档，未知回落 shadow', () => {
  assert.equal(normalizePassiveMode('off'), 'off')
  assert.equal(normalizePassiveMode(' ON '), 'on')
  assert.equal(normalizePassiveMode('shadow'), 'shadow')
  assert.equal(normalizePassiveMode('bogus'), 'shadow')
  assert.equal(normalizePassiveMode(undefined), 'shadow')
})

await check('buildPassiveCandidates：空意图 / 空目录给明确 skipped', () => {
  assert.equal(buildPassiveCandidates({ dataDir: dir, intent: '', config: baseConfig }).skipped, 'empty')
  assert.equal(buildPassiveCandidates({ dataDir: '', intent: '给研学课件补一页过渡页', config: baseConfig }).skipped, 'error')
})

await check('buildPassiveCandidates：作废 / 过期 / 适用性 mismatch 不出现', () => {
  const built = buildPassiveCandidates({ dataDir: dir, intent: '给研学课件补一页过渡页', config: baseConfig })
  assert.ok(built.items.length >= 1, '至少召回一条')
  assert.equal(built.items.every((item) => !deadIds.has(item.id)), true)
  assert.equal(built.items.length <= 2, true)
  for (const row of [superseded, expired, mismatched]) {
    const hit = buildPassiveCandidates({ dataDir: dir, intent: row.intent, config: baseConfig })
    assert.equal(hit.items.some((item) => item.id === row.id), false, '不应注入 ' + row.intent)
  }
})

await check('buildPassiveCandidates：条数上限生效且正文条目不超 maxItems', () => {
  const built = buildPassiveCandidates({ dataDir: dir, intent: '给研学课件补一页过渡页', config: { ...baseConfig, passiveRecallMaxItems: 1 } })
  assert.equal(built.items.length, 1)
})

await check('renderPassiveMessage：带标题、按 maxChars 截断', () => {
  const built = buildPassiveCandidates({ dataDir: dir, intent: '给研学课件补一页过渡页', config: baseConfig })
  const text = renderPassiveMessage({ ...built, maxChars: 120 }, baseConfig)
  assert.ok(text.startsWith('【忆痕·经验提醒】'))
  assert.ok(Array.from(text).length <= 120)
  assert.ok(text.includes('→'))
})

await check('latestUserIntentOf / latestTurnOf：跳过自注入与技能目录', () => {
  const handle = makeSession('sess-scan')
  handle.push('turn/start', { turn: 2 })
  handle.push('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: '真人问题' }] })
  handle.push('user/message', { source: { kind: PASSIVE_KIND }, content: [{ type: 'text', text: '自注入' }] })
  handle.push('user/message', { source: { kind: 'engram-skill-catalog' }, content: [{ type: 'text', text: '技能目录' }] })
  assert.equal(latestUserIntentOf(handle.session), '真人问题')
  assert.equal(latestTurnOf(handle.session), 2)
})

await check('钩子 off：不读库、不写账、不追加消息', async () => {
  resetPassiveStateForTests()
  const handle = makeSession('sess-off')
  fakeTurn(handle, 1, '给研学课件补一页过渡页')
  const decision = { messages: [] }
  const hook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'off' }, dataDirOf: () => dir })
  await hook.listener({ agent: { id: 'sess-off', session: handle.session } }, async () => decision)
  assert.equal(decision.messages.length, 0)
  assert.equal(readUsage(dir).filter((row) => row.sessionId === 'sess-off').length, 0)
})

await check('钩子 shadow：只记账、不追加消息', async () => {
  resetPassiveStateForTests()
  const handle = makeSession('sess-shadow')
  fakeTurn(handle, 1, '给研学课件补一页过渡页')
  const decision = { messages: [] }
  const hook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'shadow' }, dataDirOf: () => dir })
  await hook.listener({ agent: { id: 'sess-shadow', session: handle.session } }, async () => decision)
  assert.equal(decision.messages.length, 0)
  const rows = readUsage(dir).filter((row) => row.sessionId === 'sess-shadow')
  assert.equal(rows.length, 1)
  assert.equal(rows[0].mode, 'shadow')
  assert.equal(rows[0].skipped, null)
  assert.ok(rows[0].ids.length >= 1)
  assert.equal(rows[0].intent, undefined)
  // B-03：影子只是算过，不能算「被提取」——retrievals 必须保持全 0。
  assert.ok(readStore(dir).experiences.every((row) => !row.retrievals))
})

await check('钩子 on：追加一条普通 UserMessage，并防同轮重复', async () => {
  resetPassiveStateForTests()
  const handle = makeSession('sess-on')
  fakeTurn(handle, 1, '给研学课件补一页过渡页')
  const decision = { messages: [{ id: 'keep-1' }] }
  const hook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'on' }, dataDirOf: () => dir })
  const agent = { id: 'sess-on', session: handle.session }
  await hook.listener({ agent }, async () => decision)
  assert.equal(decision.messages.length, 2)
  const injected = decision.messages[1]
  assert.equal(injected.role, 'user')
  assert.equal(injected.source.kind, PASSIVE_KIND)
  assert.ok(Array.from(injected.content[0].text).length <= 600)
  const first = readUsage(dir).filter((row) => row.sessionId === 'sess-on')
  assert.equal(first.length, 1)
  assert.equal(first[0].skipped, null)
  // B-03：真注入过的经验才累加 retrievals。
  assert.ok(readStore(dir).experiences.some((row) => Number(row.retrievals) >= 1))

  await hook.listener({ agent }, async () => decision)
  assert.equal(decision.messages.length, 2)
  const second = readUsage(dir).filter((row) => row.sessionId === 'sess-on')
  assert.equal(second.length, 2)
  assert.equal(second[1].skipped, 'repeat')
})

await check('钩子 on：用本步领取的 payload.messages 检索，不晚一轮', async () => {
  resetPassiveStateForTests()
  const handle = makeSession('sess-batch')
  fakeTurn(handle, 1, '重启了')
  const hook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'on' }, dataDirOf: () => dir })
  await hook.listener({
    agent: { id: 'sess-batch', session: handle.session },
    turn: 2,
    messages: [{ id: 'u-1', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '给研学课件补一页过渡页' }] }],
  }, async () => ({ messages: [] }))
  const rows = readUsage(dir).filter((row) => row.sessionId === 'sess-batch')
  assert.equal(rows.length, 1)
  // 会话里只有上一轮的「重启了」；判定必须用本步领取的新消息。
  assert.equal(rows[0].query, '给研学课件补一页过渡页')
  assert.ok(rows[0].ids.length >= 1)
  assert.equal(rows[0].skipped, null)

  resetPassiveStateForTests()
  const handle2 = makeSession('sess-batch2')
  fakeTurn(handle2, 1, '重启了')
  const hook2 = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'on' }, dataDirOf: () => dir })
  await hook2.listener({
    agent: { id: 'sess-batch2', session: handle2.session },
    turn: 2,
    messages: [
      { id: 'ctx', role: 'user', source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '当前时间 2026-12-14' }] },
      { id: 'u-2', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '给研学课件补一页过渡页' }] },
    ],
  }, async () => ({ messages: [] }))
  const rows2 = readUsage(dir).filter((row) => row.sessionId === 'sess-batch2')
  // 宿主注入的上下文不能顶掉真人意图。
  assert.equal(rows2[0].query, '给研学课件补一页过渡页')
})

await check('钩子 on：同内容换轮次也按指纹去重', async () => {
  resetPassiveStateForTests()
  const handle = makeSession('sess-fingerprint')
  fakeTurn(handle, 1, '给研学课件补一页过渡页')
  fakeTurn(handle, 2, '给研学课件补一页过渡页')
  const decision = { messages: [] }
  const hook = createPassiveRecallHook({ config: { ...baseConfig, passiveRecall: 'on', passiveRecallCooldownTurns: 0 }, dataDirOf: () => dir })
  const agent = { id: 'sess-fingerprint', session: handle.session }
  await hook.listener({ agent }, async () => decision)
  await hook.listener({ agent }, async () => decision)
  assert.equal(decision.messages.length, 1)
  const rows = readUsage(dir).filter((row) => row.sessionId === 'sess-fingerprint')
  assert.equal(rows[1].skipped, 'repeat')
})

await check('提示段：注入档预算 200，影子档维持 360', () => {
  const onHint = renderHint({ dataDir: dir, passiveRecall: 'on' }, 1400, { budget: 200 })
  const shadowHint = renderHint({ dataDir: dir, passiveRecall: 'shadow' }, 1400)
  assert.ok(onHint.length <= 200, 'onHint=' + onHint.length)
  assert.ok(shadowHint.length <= 360, 'shadowHint=' + shadowHint.length)
})

await check('passiveQueryVariants：原句 + 上一条消息 + 首尾短查询，去重且不超过 3 个', () => {
  const longText = '我先说下背景：这两天一直在处理一个卡住的问题，具体来说，给研学课件补一页过渡页。时间比较紧，麻烦你了。'
  const variants = passiveQueryVariants(longText, ['上一轮说过的内容'])
  assert.ok(variants.length >= 1 && variants.length <= 3)
  assert.equal(new Set(variants).size, variants.length)
  assert.ok(variants.some((text) => text.includes('上一轮说过的内容')), '上一条用户消息应进入变体')
  assert.deepEqual(passiveQueryVariants('补一页过渡页'), ['补一页过渡页'])
})

await check('buildPassiveCandidates：开关关闭退回单查询，开启时变体数 2–3', () => {
  const longText = '我先说下背景：这两天一直在处理一个卡住的问题，前面试过几种办法都不太顺，现在有点着急，希望能尽快推进。具体来说，给研学课件补一页过渡页，风格跟前面保持一致就好。另外时间比较紧，麻烦你直接给结论和下一步，不用再问细节。' 
  const off = buildPassiveCandidates({ dataDir: dir, intent: longText, extraTexts: ['上一轮说过的内容'], config: { ...baseConfig, passiveRecallQueryExpand: false } })
  assert.equal(off.variantCount, 1)
  const on = buildPassiveCandidates({ dataDir: dir, intent: longText, extraTexts: ['上一轮说过的内容'], config: baseConfig })
  assert.ok(on.variantCount > 1 && on.variantCount <= 3, 'variantCount=' + on.variantCount)
})

try {
  fs.rmSync(dir, { recursive: true, force: true })
} catch {}

console.log('')
console.log('结果：通过 ' + passed + ' 项，失败 ' + failed + ' 项')
if (failed > 0) process.exit(1)
