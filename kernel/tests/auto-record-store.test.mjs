/** 自动记录端到端（0.24.1）：钩子 → exp_record 真落库 → pending → verdicts 回填。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createAutoRecorder } from '../auto-record.js'
import { createTools } from '../engine.js'
import { readStore, resolveVerdicts, writeStore } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

test('钩子落库：一行 pending，intent/action/sessionId/turn 对得上；verdicts 能回填成 success', async () => {
  const dataDir = tempDir('engram-store-')
  const sessionsRoot = tempDir('engram-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-e2e', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给设置页加自动记录开关' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const config = { dataDir, sessionsRoot }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'exp_record')
    assert.ok(record, 'exp_record 未注册')
    const recorder = createAutoRecorder({ config, record, audit: () => {} })
    recorder.onToolResult(
      { agent: { id: 'sess-e2e' }, name: 'edit', arguments: { path: 'C:\\ws\\client.js' } },
      { isError: false },
    )
    await recorder.onTurnStopping({ agent: { id: 'sess-e2e' }, turn: 1 })

    const store = readStore(dataDir)
    const row = store.experiences.find((item) => item.intent === '给设置页加自动记录开关')
    assert.ok(row, '自动记录没有落库')
    assert.equal(row.sessionId, 'sess-e2e')
    assert.equal(row.verdict, 'pending')
    assert.match(row.action, /改 client\.js/)
    assert.match(row.note, /\[auto\]/)
    // 0.21.1 P0：来源必须真落库（buildAutoRecord → exp_record → store 的 origin 透传链）。
    assert.equal(row.origin, 'auto')

    // 回填走内核入口（工具层的 exp_record 还要求 intent/action，这里只验 pending→判定链）。
    const store2 = readStore(dataDir)
    const results = resolveVerdicts(store2, [{ id: row.id, outcome: 'success' }], { sessionId: 'sess-e2e', requireSession: true })
    assert.equal(results[0].ok, true)
    writeStore(dataDir, store2)
    const after = readStore(dataDir)
    const filled = after.experiences.find((item) => item.id === row.id)
    assert.equal(filled.verdict, 'decided')
    assert.equal(filled.G, 0.8)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('钩子落库：同一回合重复触发 turn-stopping 只落一条', async () => {
  const dataDir = tempDir('engram-store-')
  const sessionsRoot = tempDir('engram-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-once', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '跑一遍自动记录测试' }] } },
      { type: 'assistant/message', data: { turn: 2 } },
    ])
    const config = { dataDir, sessionsRoot }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'exp_record')
    const recorder = createAutoRecorder({ config, record, audit: () => {} })
    recorder.onToolResult({ agent: { id: 'sess-once' }, name: 'edit', arguments: { path: 'a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-once' }, turn: 2 })
    await recorder.onTurnStopping({ agent: { id: 'sess-once' }, turn: 2 })
    const store = readStore(dataDir)
    const rows = store.experiences.filter((item) => item.intent === '跑一遍自动记录测试')
    assert.equal(rows.length, 1)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})
