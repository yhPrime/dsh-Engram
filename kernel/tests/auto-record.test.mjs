/** 自动记录钩子（0.24.1）：纯函数 + 回合收尾落库的集成行为。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  autoTagsOf,
  buildAutoRecord,
  createAutoRecorder,
  intentOfTurn,
  isDeliverTool,
  isRecordableIntent,
  summarizeProcess,
} from '../auto-record.js'
import { resetTagOverridesForTests } from '../tag-registry.js'

test('isDeliverTool: 写/跑/导出算，只读与记忆自身不算', () => {
  assert.equal(isDeliverTool('write'), true)
  assert.equal(isDeliverTool('edit'), true)
  assert.equal(isDeliverTool('pwsh'), true)
  assert.equal(isDeliverTool('univer_export'), true)
  assert.equal(isDeliverTool('read'), false)
  assert.equal(isDeliverTool('grep'), false)
  assert.equal(isDeliverTool('engram_record'), false)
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

test('buildAutoRecord: 模型本回合已 engram_record → null（不重复记）', () => {
  const result = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    intent: '给插件加自动记录',
    tools: [
      { name: 'edit', args: { path: 'a.js' } },
      { name: 'engram_record', args: { intent: 'x', action: 'y' } },
    ],
  })
  assert.equal(result, null)
})

test('buildAutoRecord: 0.51 B-07 起按交付动作判 outcome（成功+失败 → partial），note 带过程与产物', async () => {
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
  assert.equal(result.outcome, 'partial')
  assert.equal(result.outcomeSource, 'auto')
  assert.deepEqual(result.obstacles, ['pwsh'])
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

test('createAutoRecorder: 回合收尾时调用 engram_record 落一条经验', async () => {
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

test('isRecordableIntent: 宿主注入的提醒不当意图', () => {
  assert.equal(isRecordableIntent('<system-reminder>\nThe following information describes your current session'), false)
  assert.equal(isRecordableIntent('MNEMON RUNTIME MEMORY SNAPSHOT\nEntry annotations default to importance'), false)
  assert.equal(isRecordableIntent('background job pwsh-abc (pwsh: $x = 1) finished [status: completed]'), false)
  assert.equal(isRecordableIntent('[MNEMON] Search Documents for substantial project records'), false)
})

test('autoTagsOf: 动作能从真实命令里认出来（对象面已删，路径不再产对象标签）', () => {
  resetTagOverridesForTests() // 隔离：前面集成测试可能加载过真实词表（含「版本」等），这里只验内建词
  const tags = autoTagsOf({
    intent: '把旧版本清掉，发布当前版本',
    process: '跑 cd C:\\ws; git add -A; git commit -m x',
    artifacts: ['C:\\ws\\kernel\\tools.js'],
    cwd: 'C:\\Users\\yh\\WorkDeepSeek\\插件\\dsh-Engram-dev',
    tools: [{ name: 'pwsh', args: { command: 'cd C:\\ws; git add -A; git commit -m x; git push' } }],
  })
  // 0.37：object 面物理删除后，「DSH插件」不再是登记词，只留动作面。
  assert.deepEqual(tags, ['提交', '推送'])
})

test('autoTagsOf: 认不出对象就不硬凑标签', () => {
  resetTagOverridesForTests()
  const tags = autoTagsOf({ intent: '随便整理一下', process: '', cwd: '' })
  assert.deepEqual(tags, [])
})

test('buildAutoRecord: 自动记录自带 context 标签', () => {
  const r = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    cwd: 'C:\\Users\\yh\\WorkDeepSeek\\插件\\dsh-Engram-dev',
    intent: '给插件补一次校验并提交',
    tools: [
      { name: 'pwsh', args: { command: 'npm test; git commit -m x' } },
      { name: 'edit', args: { path: 'C:\\ws\\kernel\\tools.js' } },
    ],
  })
  assert.ok(r !== null)
  // 0.37：object 面已删，自动记录只带动作面。
  assert.deepEqual(r.context, ['提交', '校验'])
})
test('intentOfTurn: 本回合先说宿主提醒，仍取后面那条真实用户消息', () => {
  const events = [
    { type: 'session', cwd: 'C:\\ws' },
    { type: 'user/message', data: { content: [{ type: 'text', text: '给插件加自动记录' }] } },
    { type: 'assistant/message', data: { turn: 1 } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '<system-reminder>\nThe following information describes your current session' }] } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '现在还是有自动记录，没有分类也没有标签' }] } },
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(events, 2), '现在还是有自动记录，没有分类也没有标签')
})

test('intentOfTurn: 只有宿主提醒时不硬凑上一条（返回空 → 不记）', () => {
  const events = [
    { type: 'session', cwd: 'C:\\ws' },
    { type: 'user/message', data: { content: [{ type: 'text', text: '上一轮的话' }] } },
    { type: 'assistant/message', data: { turn: 1 } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 'background job pwsh-abc finished [status: completed]' }] } },
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(events, 2), '')
})
test('autoTagsOf：命令正文里的标签字面量不当对象/动作标签（0.24.1 回归）', () => {
  resetTagOverridesForTests()
  // 0.24.0 的原始事故：改回填脚本的命令里带着 `tags: ['课件', '编写']` 字面量，
  // 于是「推送发布安装」被安上了对象「课件」和动作「编写」。
  const tags = autoTagsOf({
    intent: '推送发布安装',
    process: '改 RELEASES.md → 跑 git push origin main',
    artifacts: ['C:\\ws\\RELEASES.md'],
    cwd: 'C:\\Users\\yh\\WorkDeepSeek\\插件',
    tools: [
      { name: 'pwsh', args: { command: "$t = $t.Replace(\"tags: ['课件', '编写']\", 'x')" } },
      { name: 'pwsh', args: { command: 'git commit -m x; git push origin main' } },
    ],
  })
  // 0.37：object 面已物理删除，「DSH插件」不再是登记词，标签只剩动作面。
  assert.deepEqual(tags, ['推送', '提交'], '命令里的「课件/编写」字面量不该进标签；对象面已删也不该再出 DSH插件')
})