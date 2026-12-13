/**
 * 编码特异性测试（0.25.0）
 *  - engram_record 可选 context（≤5 个标签、≤24 字符、去重小写）；
 *  - engram_recall 带 context 时，情境匹配的候选优先；
 *  - 证据带 context / contextMatch；不带查询 context 时不影响排序；
 *  - Agent 工作流：同一意图、不同情境应该想起不同做法。
 * Run: node tests/context.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readStore } from '../store.js'
import { buildTools } from '../tools.js'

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

const newAgent = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-ctx-'))
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return {
    dir,
    record: (input) => call('engram_record', input),
    recall: (intent, extra = {}) => call('engram_recall', { intent, ...extra }),
    all: () => readStore(dir).experiences,
  }
}

function seed(agent) {
  // 用 kind=step + 不同 stepIndex，避免「同意图不同做法、都成功 → 互相取代」。
  agent.record({
    intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success',
    type: 'PPT / 课件', context: ['研学课'], taskId: 'task-ctx', kind: 'step', stepIndex: 1, stepTotal: 2,
  })
  agent.record({
    intent: '给研学课 PPT 插一页过渡页', action: '直接改写原页文案', outcome: 'success',
    type: 'PPT / 课件', context: ['思政'], taskId: 'task-ctx', kind: 'step', stepIndex: 2, stepTotal: 2,
  })
}

check('context 规范化：按词表归一（去重/别名/大小写）、超长丢弃、最多 8 个', () => {
  const agent = newAgent()
  const made = agent.record({
    intent: '做 PPT', action: '克隆页', outcome: 'success', type: 'PPT / 课件',
    context: [' 提交 ', 'commit', 'a'.repeat(40), 'x', 'y', 'z', 'u', 'v', 'w', '推送'],
  })
  const row = agent.all().find((item) => item.id === made.id)
  // 超 12 字的不是标签 → 丢弃（0.20.0 起不再截断成 24 字）。
  // 0.38.1 族即动作：已登记 action 面标签（提交 / 别名 commit / 推送）不落 context，只留方向/主题。
  assert.deepEqual(row.context.slice(0, 3), ['x', 'y', 'z'])
  assert.equal(row.context.length, 6)
  assert.ok(!row.context.includes('提交') && !row.context.includes('推送'), `action 面标签不该落库：${JSON.stringify(row.context)}`)
})

check('labels 作为次级分类并入 context', () => {
  const agent = newAgent()
  const made = agent.record({
    intent: '给关系图加主题', action: '改调色板', outcome: 'success', type: 'UI / 视觉',
    context: ['主题'], labels: ['插件', '性能'],
  })
  const row = agent.all().find((item) => item.id === made.id)
  assert.deepEqual(row.context.slice(0, 3), ['主题', '插件', '性能'])
})

check('重复记录时 labels 是追加，不覆盖已有标签', () => {
  const agent = newAgent()
  agent.record({ intent: '给图加主题', action: '改调色板', outcome: 'success', type: '开发', labels: ['主题'] })
  agent.record({ intent: '给图加主题', action: '改调色板', outcome: 'success', type: '开发', labels: ['性能'] })
  const rows = agent.all().filter((row) => row.intent === '给图加主题')
  const row = rows[rows.length - 1]
  assert.ok(row.context.includes('主题'))
  assert.ok(row.context.includes('性能'))
})

check('同一意图不同情境：召回应想起匹配的那条（研学课 vs 思政）', () => {
  const agent = newAgent()
  seed(agent)
  const forDeck = agent.recall('给研学课 PPT 插一页过渡页', { context: ['研学课'] })
  assert.equal(forDeck.candidates[0].action, '克隆相邻页再改字')
  const forDoc = agent.recall('给研学课 PPT 插一页过渡页', { context: ['思政'] })
  assert.equal(forDoc.candidates[0].action, '直接改写原页文案')
})

check('证据带 context 与 contextMatch；不带查询情境时两字段不出现', () => {
  const agent = newAgent()
  seed(agent)
  const withCtx = agent.recall('给研学课 PPT 插一页过渡页', { context: ['研学课'] })
  const evidence = withCtx.candidates[0].evidence[0]
  assert.deepEqual(evidence.context, ['研学课'])
  assert.equal(evidence.contextMatch, 1)

  const noCtx = agent.recall('给研学课 PPT 插一页过渡页')
  const plain = noCtx.candidates[0].evidence[0]
  assert.equal('contextMatch' in plain, false)
})

check('没有匹配情境时不影响候选集合', () => {
  const agent = newAgent()
  seed(agent)
  const withCtx = agent.recall('给研学课 PPT 插一页过渡页', { context: ['完全不相关的标签'] })
  assert.equal(withCtx.candidates.length, 2)
  // contextMatch 是「查询情境的命中比例」：没命中就是 0。
  // 回执会过一遍瘦身（compact 去掉 0 值），所以 0 可能表现为字段缺失——两种都表示「没有情境加成」。
  assert.ok(withCtx.candidates.every((candidate) => candidate.contextMatch === 0 || candidate.contextMatch === undefined))
})

check('重记时可更新情境线索（不传则保留）', () => {
  const agent = newAgent()
  const made = agent.record({ intent: '做 PPT', action: '克隆页', outcome: 'success', type: 'PPT / 课件', context: ['研学课'] })
  agent.record({ intent: '做 PPT', action: '克隆页', outcome: 'success', type: 'PPT / 课件', context: ['研学课', '思政'] })
  let row = agent.all().find((item) => item.id === made.id)
  assert.deepEqual(row.context, ['研学课', '思政'])
  agent.record({ intent: '做 PPT', action: '克隆页', outcome: 'success', type: 'PPT / 课件' })
  row = agent.all().find((item) => item.id === made.id)
  assert.deepEqual(row.context, ['研学课', '思政'], '不传 context 时保留')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
