/**
 * 0.37 P6：engram_recall({family}) 按动作族取经验
 *  - 只读该族分片，不扫全库；
 *  - 族内 ≤8 条按最近使用倒序直接给，>8 条才走 rankExperiences；
 *  - 族不存在明确报错。
 *
 * Run: node kernel/tests/recall-family.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes } from '../store.js'
import { buildTools } from '../core.js'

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

function setup({ bigFamily = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-recall-family-'))
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
  call('engram_record', { intent: '推送发布', action: 'git push', outcome: 'success', family: 'git 推送', type: '开发' })
  call('engram_record', { intent: '再推一次', action: 'git push --tags', outcome: 'success', family: 'git 推送', type: '开发' })
  call('engram_record', { intent: '跑校验', action: 'npm test', outcome: 'success', family: '跑测试', type: '开发' })
  for (let i = 0; i < bigFamily; i += 1) {
    call('engram_record', { intent: `写断言第 ${i} 次`, action: `assert 第 ${i} 次`, outcome: 'success', family: '写断言', type: '开发' })
  }
  return { dir, call }
}

check('按族取：条数与族内一致', () => {
  const { call, dir } = setup()
  try {
    const out = call('engram_recall', { family: 'git 推送' })
    assert.equal(out.mode, 'family')
    assert.equal(out.family, 'git 推送')
    assert.equal(out.count, 2)
    assert.equal(out.candidates.length, 2)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('族内 ≤8 条：直接给，不算相似度', () => {
  const { call, dir } = setup()
  try {
    const out = call('engram_recall', { family: 'git 推送' })
    assert.ok(out.note.includes('没算相似度'), out.note)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('族内 >8 条：走排序', () => {
  const { call, dir } = setup({ bigFamily: 9 })
  try {
    const out = call('engram_recall', { family: '写断言', intent: '写 assert 断言' })
    assert.equal(out.count, 9)
    assert.ok(out.note.includes('族内超过 8 条'), out.note)
    assert.ok(out.candidates.length >= 1 && out.candidates.length <= 8)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('未分族：可显式取', () => {
  const { call, dir } = setup()
  try {
    call('engram_record', { intent: '没给族', action: '随便做', outcome: 'success', type: '开发' })
    const out = call('engram_recall', { family: '未分族' })
    assert.equal(out.count, 1)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('族不存在：明确报错', () => {
  const { call, dir } = setup()
  try {
    assert.throws(() => call('engram_recall', { family: '不存在的族' }), /没有这个族/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('不给 intent / skill / group / family：报错', () => {
  const { call, dir } = setup()
  try {
    assert.throws(() => call('engram_recall', {}), /需要 intent/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
