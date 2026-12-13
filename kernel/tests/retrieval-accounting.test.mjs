/**
 * B-03 提取计数回归（0.50.0）：召回即计数、影子不计数。
 *
 * 修之前：只有 engram_recall({mark:true}) 才累加 retrievals，全库 429 条恒为 0，
 * 「经验到底被用过没有」不可证。修之后：
 *   1) engram_recall 正常返回候选就累加；
 *   2) shadow 被动召回只写 usage，不动 retrievals；
 *   3) bumpRetrievals 对不存在的 id 不做任何写入；
 *   4) mark:true 另外累加 adoptions（采纳），未 mark 不加。
 *
 * Run: node tests/retrieval-accounting.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { bumpAdoptions, bumpRetrievals, readStore } from '../store.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-retrieval-'))

function agentOf(dir) {
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return {
    record: (input) => call('engram_record', input),
    recall: (intent, extra = {}) => call('engram_recall', { intent, ...extra }),
    rowOf: (id) => readStore(dir).experiences.find((row) => row.id === id),
  }
}

check('召回即计数：未传 mark 也累加 retrievals', () => {
  const dir = newDir()
  const agent = agentOf(dir)
  const recorded = agent.record({ intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success', type: 'PPT / 课件' })
  assert.equal(agent.rowOf(recorded.id).retrievals, undefined)
  const first = agent.recall('给研学课 PPT 插一页过渡页')
  assert.ok(first.candidates.length > 0)
  assert.equal(agent.rowOf(recorded.id).retrievals, 1)
  agent.recall('给研学课 PPT 插一页过渡页')
  assert.equal(agent.rowOf(recorded.id).retrievals, 2)
})

check('冷档查询不计数', () => {
  const dir = newDir()
  const agent = agentOf(dir)
  const recorded = agent.record({ intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success', type: 'PPT / 课件' })
  agent.recall('给研学课 PPT 插一页过渡页', { cold: true })
  assert.equal(agent.rowOf(recorded.id).retrievals, undefined)
})

check('bumpRetrievals 只动命中的 id，未知 id 不写盘', () => {
  const dir = newDir()
  const agent = agentOf(dir)
  const recorded = agent.record({ intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success', type: 'PPT / 课件' })
  assert.equal(bumpRetrievals(dir, ['not-exist']), 0)
  assert.equal(agent.rowOf(recorded.id).retrievals, undefined)
  assert.equal(bumpRetrievals(dir, [recorded.id, recorded.id]), 1)
  assert.equal(agent.rowOf(recorded.id).retrievals, 1)
})

check('mark:true 另外累加 adoptions，未 mark 不加', () => {
  const dir = newDir()
  const agent = agentOf(dir)
  const recorded = agent.record({ intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success', type: 'PPT / 课件' })
  agent.recall('给研学课 PPT 插一页过渡页')
  assert.equal(agent.rowOf(recorded.id).adoptions, undefined)
  agent.recall('给研学课 PPT 插一页过渡页', { mark: true })
  assert.equal(agent.rowOf(recorded.id).retrievals, 2)
  assert.equal(agent.rowOf(recorded.id).adoptions, 1)
  assert.equal(bumpAdoptions(dir, [recorded.id]), 1)
  assert.equal(agent.rowOf(recorded.id).adoptions, 2)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
