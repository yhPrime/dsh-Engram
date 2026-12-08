/**
 * 被动召回取证回归（0.53 迭代）：
 *  - 宿主注入的提醒（time-context / dsh-ops:* / subagent-settled / agent-message）role=user 但 source.kind!=='user'，
 *    不能被当成真人意图（审计：on 档 153 条 usage 里 97 条 query 是「Your last program did …」）；
 *  - 回合号不能再只认最后 200 个节点内的 turn/start（长回合取不到 → turn 恒 null → 同回合冷却失效）。
 * Run: node kernel/tests/passive-recall-intent.test.mjs
 */
import assert from 'node:assert/strict'

import { PASSIVE_KIND, latestTurnOf, latestUserIntentOf, latestUserIntentsOf } from '../passive-recall.js'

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

function userEvent(kind, text) {
  const data = { role: 'user', content: [{ type: 'text', text }] }
  if (kind !== undefined) data.source = { kind }
  return { type: 'user/message', data }
}

function splicedEvent(inserted) {
  return { type: 'agent/inbox/spliced', data: { inserted } }
}

function makeSession(events) {
  const list = events.map((event, index) => ({ seq: index + 1, ...event }))
  const bySeq = new Map(list.map((event) => [event.seq, event]))
  return {
    surface: { nodes: list.map((event) => event.seq) },
    eventAt: (seq) => (bySeq.has(seq) ? bySeq.get(seq) : null),
  }
}

check('只把真人消息当意图：宿主注入的 kind 一律跳过', () => {
  const session = makeSession([
    userEvent('user', '真实需求：给发布脚本加断点续传'),
    userEvent('time-context', 'Time sampled while preparing turn 1, step 1: …'),
    userEvent('dsh-ops:batching-guidance', 'Your last program did not open with a plan line.'),
    userEvent('subagent-settled', 'Background subagent audit finished and will do no further work.'),
    userEvent('agent-message', '【一痕·经验提醒】…'),
    userEvent(PASSIVE_KIND, '经验提醒：以前这样做过'),
  ])
  assert.deepEqual(latestUserIntentsOf(session, { limit: 4 }), ['真实需求：给发布脚本加断点续传'])
})

check('多条真人消息按时间倒序取；没有 source 的老消息仍算真人', () => {
  const session = makeSession([
    userEvent(undefined, '第一条真人消息'),
    userEvent('time-context', 'Time sampled while preparing turn 2, step 1: …'),
    userEvent('user', '第二条真人消息'),
    userEvent('dsh-ops:plan-nudge', 'Start the next program on its first line with // plan:'),
  ])
  assert.deepEqual(latestUserIntentsOf(session, { limit: 2 }), ['第二条真人消息', '第一条真人消息'])
})

check('latestTurnOf：长回合里超过 200 个事件也能取到 turn/start', () => {
  const events = [{ type: 'turn/start', data: { turn: 7 } }]
  for (let index = 0; index < 400; index += 1) events.push({ type: 'tool/result', data: {} })
  const session = makeSession(events)
  assert.equal(latestTurnOf(session), 7)
})

check('latestTurnOf：step/start 等事件的 data.turn 同样算数（取最近一条）', () => {
  const events = [
    { type: 'turn/start', data: { turn: 3 } },
    { type: 'tool/call', data: {} },
    { type: 'step/start', data: { turn: 4 } },
    { type: 'tool/result', data: {} },
    { type: 'tool/result', data: {} },
  ]
  assert.equal(latestTurnOf(makeSession(events)), 4)
})

check('latestTurnOf：没有任何回合号时返回 null', () => {
  assert.equal(latestTurnOf(makeSession([{ type: 'tool/result', data: {} }])), null)
  assert.equal(latestTurnOf(null), null)
})

check('子智能体任务：agent/inbox/spliced 里的真人正文算意图（盲测 P0）', () => {
  const session = makeSession([
    splicedEvent([
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '修一下 CSV 订单解析器：数量列没校验，NaN 会静默混进来' }] },
    ]),
  ])
  assert.deepEqual(latestUserIntentsOf(session, { limit: 2 }), ['修一下 CSV 订单解析器：数量列没校验，NaN 会静默混进来'])
  assert.equal(latestUserIntentOf(session), '修一下 CSV 订单解析器：数量列没校验，NaN 会静默混进来')
})

check('spliced 里的宿主注入与助手消息不算意图', () => {
  const session = makeSession([
    splicedEvent([
      { role: 'user', source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Time sampled while preparing turn 1…' }] },
      { role: 'user', source: { kind: 'dsh-ops:plan-nudge' }, content: [{ type: 'text', text: 'Your last program did not open with a plan line.' }] },
      { role: 'assistant', content: [{ type: 'text', text: '我先看看这个解析器。' }] },
    ]),
  ])
  assert.deepEqual(latestUserIntentsOf(session, { limit: 2 }), [])
})

check('spliced 与 user/message 混排仍按时间倒序；同一 spliced 内取较新的真人文', () => {
  const session = makeSession([
    userEvent('user', '第一条：先跑一遍现有测试'),
    splicedEvent([
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第二条：再补一个回归' }] },
      { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '第三条：最后交报告' }] },
    ]),
    userEvent('time-context', 'Time sampled while preparing turn 2, step 1 …'),
  ])
  assert.deepEqual(latestUserIntentsOf(session, { limit: 4 }), ['第三条：最后交报告', '第二条：再补一个回归', '第一条：先跑一遍现有测试'])
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
