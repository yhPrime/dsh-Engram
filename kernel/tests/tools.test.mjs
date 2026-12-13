/**
 * 工具测试：engram_record / engram_recall 的存储与语义（独立插件，不再接 Provider）。
 * Run: node tests/tools.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore } from '../store.js'
import { manifestPath } from '../shard-store.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-tools-'))
const defineTool = (definition) => definition
const tools = buildTools(defineTool, { dataDir: dir })
const record = tools.find((tool) => tool.name === 'engram_record')
const recall = tools.find((tool) => tool.name === 'engram_recall')
let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

await check('两个工具都注册，参数 schema 完整', () => {
  assert.ok(record && recall)
  assert.equal(record.parameters.intent.required, true)
  assert.equal(record.parameters.action.required, true)
  // 0.21.0：模型可以只带 skill 调 engram_recall 重取正文，intent 必须可选（计划书 §3.5）。
  assert.ok(recall.parameters.intent.required !== true, 'intent 不应是必填')
  assert.equal(typeof recall.parameters.skill, 'object')
  assert.equal(typeof recall.parameters.load, 'object')
  assert.equal(typeof record.execute, 'function')
  assert.equal(typeof recall.execute, 'function')
})

await check('engram_recall：intent 与 skill 都不给时明确报错', () => {
  assert.throws(() => recall.execute({}), /需要 intent/)
})

await check('engram_record：首次写入 added，落盘到分片 + manifest', () => {
  const out = record.execute({ intent: '制作研学课六页PPT', action: '先定主题色再排版', outcome: 'success', type: 'PPT / 课件', note: '红色党政风' })
  assert.equal(out.action, 'added')
  assert.equal(out.hits, 1)
  assert.equal(out.typeName, 'PPT / 课件')
  assert.equal(out.count, 1)
  assert.ok(fs.existsSync(manifestPath(dir)), '0.14.0 起落盘入口是 manifest.json')
})

await check('engram_record：重复写入就地更新 hits', () => {
  const out = record.execute({ intent: '制作研学课六页PPT', action: '先定主题色再排版', outcome: 'accepted' })
  assert.equal(out.action, 'updated')
  assert.equal(out.hits, 2)
  assert.equal(out.count, 1)
  assert.equal(readStore(dir).experiences.length, 1)
})

await check('engram_record：不同做法 → 新条 + 旧条 superseded', () => {
  const out = record.execute({ intent: '制作研学课六页PPT', action: '先排版再统一调色', outcome: 'partial', type: 'PPT / 课件' })
  assert.equal(out.action, 'superseded')
  assert.ok(out.supersededId)
  const store = readStore(dir)
  assert.equal(store.experiences.length, 2)
  assert.ok(store.experiences.some((item) => item.superseded_by === out.id))
})

await check('engram_recall：返回排序、过滤旧条、带证据', () => {
  const out = recall.execute({ intent: '制作研学课六页PPT', limit: 5 })
  assert.ok(out.candidates.length >= 1)
  assert.equal(out.candidates[0].action, '先排版再统一调色')
  assert.ok(out.candidates[0].evidence.length >= 1)
  assert.equal(out.candidates[0].evidence[0].intent, '制作研学课六页PPT')
})

try {
  fs.rmSync(dir, { recursive: true, force: true })
} catch {}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
