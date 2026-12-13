/** 0.51 B-07：自动记录的回合级 outcome（失败信号）与失败工具名。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { autoOutcomeOf, buildAutoRecord } from '../auto-record.js'
import { createTools } from '../engine.js'
import { readStore } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

test('autoOutcomeOf：判据固定（成功/失败/混合/判不出）', () => {
  assert.equal(autoOutcomeOf(1, 0), 'success')
  assert.equal(autoOutcomeOf(0, 1), 'failed')
  assert.equal(autoOutcomeOf(1, 1), 'partial')
  assert.equal(autoOutcomeOf(0, 0), '')
})

test('buildAutoRecord：交付动作全成功 → success + outcomeSource=auto', () => {
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    intent: '给插件加自动判成败',
    tools: [{ name: 'write', args: { path: 'C:\\ws\\kernel\\auto-record.js' }, isError: false }],
  })
  assert.ok(result)
  assert.equal(result.outcome, 'success')
  assert.equal(result.outcomeSource, 'auto')
  assert.equal(result.obstacles, undefined)
})

test('buildAutoRecord：交付动作全失败 → failed，失败工具名落 obstacles', () => {
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 2,
    intent: '跑一遍自动记录测试',
    tools: [{ name: 'pwsh', args: { command: 'npm test' }, isError: true }],
  })
  assert.ok(result)
  assert.equal(result.outcome, 'failed')
  assert.deepEqual(result.obstacles, ['pwsh'])
  assert.match(result.note, /失败：pwsh/)
})

test('buildAutoRecord：成功与失败都有 → partial，obstacles 去重截断', () => {
  const longName = 'x'.repeat(60)
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 3,
    intent: '给设置页加自动记录开关',
    tools: [
      { name: 'edit', args: { path: 'C:\\ws\\client.js' }, isError: false },
      { name: 'pwsh', args: { command: 'npm test' }, isError: true },
      { name: 'pwsh', args: { command: 'npm run lint' }, isError: true },
      { name: longName, args: {}, isError: true },
    ],
  })
  assert.ok(result)
  assert.equal(result.outcome, 'partial')
  assert.deepEqual(result.obstacles, ['pwsh', longName.slice(0, 40)])
})

test('buildAutoRecord：config.autoRecordOutcome=false 时不写 outcome（回滚位）', () => {
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 4,
    intent: '给插件加自动判成败',
    tools: [{ name: 'write', args: { path: 'C:\\ws\\a.js' }, isError: false }],
    outcomeEnabled: false,
  })
  assert.ok(result)
  assert.equal(result.outcome, undefined)
  assert.equal(result.outcomeSource, undefined)
})

test('store：自动记录的 outcomeSource/obstacles 真落库；手动记录不带', async () => {
  const dataDir = tempDir('engram-b07-')
  try {
    const tools = createTools({ dataDir }, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    assert.ok(record, 'engram_record 未注册')
    await record.execute({
      intent: '给插件加自动判成败',
      action: '改 auto-record.js 写 outcome',
      outcome: 'failed',
      outcomeSource: 'auto',
      obstacles: ['pwsh', 'pwsh', ''],
    }, { agent: { id: 's-b07' } })
    await record.execute({
      intent: '手记一条自动判成败的背景',
      action: '写计划书 B-07 一节',
      outcome: 'success',
    }, { agent: { id: 's-b07' } })
    const store = readStore(dataDir)
    const auto = store.experiences.find((item) => item.intent === '给插件加自动判成败')
    assert.ok(auto)
    assert.equal(auto.outcome, 'failed')
    assert.equal(auto.outcomeSource, 'auto')
    assert.deepEqual(auto.obstacles, ['pwsh'])
    const manual = store.experiences.find((item) => item.intent === '手记一条自动判成败的背景')
    assert.ok(manual)
    assert.equal(manual.outcomeSource, undefined)
    assert.equal(manual.obstacles, undefined)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
