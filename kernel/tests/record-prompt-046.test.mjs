/**
 * 0.46.0 A6：engram_record 只暴露一套「环境特有」记录判据（D8），不按模型大小分档（D8a）。
 * Run: node kernel/tests/record-prompt-046.test.mjs
 */
import assert from 'node:assert/strict'

import { RECORD_TOOL, RECALL_TOOL } from '../tool-schemas.js'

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

const description = String(RECORD_TOOL.description || '')

check('描述含环境特有判据三条与唯一判断标准', () => {
  assert.match(description, /环境特有/)
  assert.match(description, /在这里能成/)
  assert.match(description, /这里会挂/)
  assert.match(description, /这里特有的约束与口径/)
  assert.match(description, /少踩一次坑/)
  assert.match(description, /通用步骤不记/)
  assert.match(description, /命令\/参数\/路径\/版本\/报错原文/)
})

check('不按模型大小分档，也不暴露 recordPolicy/两套规则', () => {
  assert.doesNotMatch(description, /大模型|小模型|超大参数|recordPolicy|按模型/)
  assert.doesNotMatch(description, /rule|规则档/)
})

check('原有的族/方向/拒记契约仍在', () => {
  assert.match(description, /族=可复用动作/)
  assert.match(description, /方向标签=族内场景/)
  assert.match(description, /engram_object/)
  assert.match(description, /tagsRejected/)
})

check('engram_recall 的档位语义仍写着 advantage/evidence', () => {
  const recall = String(RECALL_TOOL.description || '')
  assert.match(recall, /mode=advantage/)
  assert.match(recall, /mode=evidence/)
})

console.log(`\nrecord-prompt-046: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
