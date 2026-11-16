/** 自动记录钩子（0.24.1）：纯函数 + 回合收尾落库的集成行为。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  buildAutoRecord,
  createAutoRecorder,
  intentOfTurn,
  isDeliverTool,
  isRecordableIntent,
  summarizeProcess,
} from '../auto-record.js'

test('isDeliverTool: 写/跑/导出算，只读与记忆自身不算', () => {
  assert.equal(isDeliverTool('write'), true)
  assert.equal(isDeliverTool('edit'), true)
  assert.equal(isDeliverTool('pwsh'), true)
  assert.equal(isDeliverTool('univer_export'), true)
  assert.equal(isDeliverTool('read'), false)
  assert.equal(isDeliverTool('grep'), false)
  assert.equal(isDeliverTool('exp_record'), false)
  assert.equal(isDeliverTool('todo_write'), false)
  assert.equal(isDeliverTool(''), false)
})

test('isRecordableIntent: 寒暄/推进词/时间戳不记', () => {
  assert.equal(isRecordableIntent('给研学课补一页过渡页'), true)
  assert.equal(isRecordableIntent('好'), false)
  assert.equal(isRecordableIntent('继续'), false)
  assert.equal(isRecordableIntent('ok'), false)
  assert.equal(isRecordableIntent('嗯'), false)
  assert.equal(isRecordableIntent('ab'), false)
  assert.equal(isRecordableIntent('Time sampled while preparing turn 1'), false)
})

test('summarizeProcess: 只留交付动作，连续重复合并', () => {
  const tools = [
    { name: 'read', args: { path: 'a.js' } },
    { name: 'write', args: { path: 'C:\\ws\\src\\a.js' } },
    { name: 'write', args: { path: 'C:\\ws\\src\\a.js' } },
    { name: 'pwsh', args: { command: 'npm test\nmore' } },
  ]
  const text = summarizeProcess(tools)
  assert.match(text, /改 a\.js/)
  assert.match(text, /跑 npm test/)
  assert.equal(text.split(' → ').length, 2)
})

test('buildAutoRecord: 没有交付动作 → null', () => {
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    intent: '帮我查一下这个报错',
    tools: [{ name: 'read', args: {} }, { name: 'grep', args: {} }],
  })
  assert.equal(result, null)
})

test('buildAutoRecord: 模型本回合已 exp_record → null（不重复记）', () => {
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    intent: '给插件加自动记录',
    tools: [
      { name: 'edit', args: { path: 'a.js' } },
      { name: 'exp_record', args: { intent: 'x', action: 'y' } },
    ],
  })
  assert.equal(result, null)
})

test('buildAutoRecord: 正常回合落 pending（不写 outcome），note 带过程与产物', () => {
  const result = buildAutoRecord({
    sessionId: 'sess-1',
    turn: 3,
    cwd: 'C:\\ws',
    intent: '给插件加自动记录钩子',
    tools: [
      { name: 'edit', args: { path: 'C:\\ws\\kernel\\auto-record.js' }, isError: false },
      { name: 'pwsh', args: { command: 'npm test' }, isError: true },
    ],
  })
  assert.ok(result)
  assert.equal(result.sessionId, 'sess-1')
  assert.equal(result.turn, 3)
  assert.equal(result.cwd, 'C:\\ws')
  assert.equal(result.outcome, undefined)
  assert.equal(result.volatility, 'perishable')
  assert.match(result.note, /\[auto\]/)
  assert.match(result.note, /1 次工具失败/)
  assert.deepEqual(result.artifacts, ['C:\\ws\\kernel\\auto-record.js'])
})

test('intentOfTurn: 取本回合用户输入（上一回合结束后的第一条）', () => {
  const events = [
    { type: 'session', cwd: 'C:\\ws' },
    { type: 'user/message', data: { content: [{ type: 'text', text: '第一句' }] } },
    { type: 'assistant/message', data: { turn: 1 } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '给插件加自动记录' }] } },
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(events, 2), '给插件加自动记录')
})

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-auto-'))
}

function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

test('createAutoRecorder: 回合收尾时调用 exp_record 落一条 pending', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'sess-auto', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件加自动记录' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const captured = []
    const recorder = createAutoRecorder({
      config: { sessionsRoot: root },
      record: { execute: async (args) => { captured.push(args) } },
      audit: () => {},
    })
    recorder.onToolResult(
      { agent: { id: 'sess-auto' }, name: 'edit', arguments: { path: 'C:\\ws\\a.js' } },
      { isError: false },
    )
    await recorder.onTurnStopping({ agent: { id: 'sess-auto' }, turn: 1 })
    assert.equal(captured.length, 1)
    assert.equal(captured[0].intent, '给插件加自动记录')
    assert.match(captured[0].action, /改 a\.js/)
    assert.equal(captured[0].sessionId, 'sess-auto')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('createAutoRecorder: 只读回合不落库', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'sess-ro', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '这个报错什么意思' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const captured = []
    const recorder = createAutoRecorder({
      config: { sessionsRoot: root },
      record: { execute: async (args) => { captured.push(args) } },
      audit: () => {},
    })
    recorder.onToolResult({ agent: { id: 'sess-ro' }, name: 'read', arguments: {} }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-ro' }, turn: 1 })
    assert.equal(captured.length, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('createAutoRecorder: autoRecord=false 完全关闭', async () => {
  const root = tempRoot()
  try {
    writeSession(root, 'sess-off', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件加自动记录' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const captured = []
    const recorder = createAutoRecorder({
      config: { sessionsRoot: root, autoRecord: false },
      record: { execute: async (args) => { captured.push(args) } },
      audit: () => {},
    })
    recorder.onToolResult({ agent: { id: 'sess-off' }, name: 'edit', arguments: { path: 'a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-off' }, turn: 1 })
    assert.equal(captured.length, 0)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
