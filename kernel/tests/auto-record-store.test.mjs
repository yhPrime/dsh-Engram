/** 自动记录端到端（0.24.1）：钩子 → engram_record 真落库（outcome 缺省落 unknown）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createAutoRecorder } from '../auto-record.js'
import { createTools } from '../engine.js'
import { ensureDefaultTypes, readStore } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

test('钩子落库：0.51 B-07 起按工具成败落 outcome（单次成功 → success），intent/action/sessionId/turn 对得上', async () => {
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
    const record = tools.find((tool) => tool.name === 'engram_record')
    assert.ok(record, 'engram_record 未注册')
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
    assert.equal(row.outcome, 'success')
    assert.equal(row.outcomeSource, 'auto')
    assert.match(row.action, /改 client\.js/)
    assert.match(row.note, /\[auto\]/)
    // 0.21.1 P0：来源必须真落库（buildAutoRecord → engram_record → store 的 origin 透传链）。
    assert.equal(row.origin, 'auto')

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
    const record = tools.find((tool) => tool.name === 'engram_record')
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

test('自动记录自带分类与标签：标签落库，对象面兜底选档案柜', async () => {
  const dataDir = tempDir('engram-store-')
  const sessionsRoot = tempDir('engram-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-tags', [
      { type: 'session', cwd: 'C:\\Users\\yh\\WorkDeepSeek\\插件\\dsh-Engram-dev' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件补一次校验并提交' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    ensureDefaultTypes(dataDir)
    const config = { dataDir, sessionsRoot }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const recorder = createAutoRecorder({ config, record, audit: () => {} })
    recorder.onToolResult(
      { agent: { id: 'sess-tags' }, name: 'pwsh', arguments: { command: 'npm test; git commit -m x' } },
      { isError: false },
    )
    recorder.onToolResult(
      { agent: { id: 'sess-tags' }, name: 'edit', arguments: { path: 'C:\\ws\\kernel\\tools.js' } },
      { isError: false },
    )
    await recorder.onTurnStopping({ agent: { id: 'sess-tags' }, turn: 1 })

    const store = readStore(dataDir)
    const row = store.experiences.find((item) => item.intent === '给插件补一次校验并提交')
    assert.ok(row, '自动记录没有落库')
    // 0.32：对象面退出标签体系，DSH插件 这类对象标签写入即丢弃。
    // 0.38.1 族即动作：action 面标签（提交/校验）也不再落 context（族已承担动作，标签只留方向/主题）。
    assert.deepEqual(row.context, [])
    // 但族必须仍按动作推导正确：git commit -m x → 「git 提交」。
    assert.equal(row.family, 'git 提交')
    // 对象标签不再用于类型兜底：空库没有簇时落「未分类」。
    assert.equal(row.typeName, '未分类')
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})