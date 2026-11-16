/** 自动记录钩子边界（0.24.1）：失败不崩、缺会话不记、runtime 边界、全文上限。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { buildAutoRecord, createAutoRecorder } from '../auto-record.js'
import { clipSkillBody, runnerForScript, skillRuntimeOf } from '../skills.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

test('record.execute 抛错：回合收尾不崩，审计留痕', async () => {
  const sessionsRoot = tempDir('engram-edge-')
  try {
    writeSession(sessionsRoot, 'sess-fail', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件加自动记录' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const logs = []
    const recorder = createAutoRecorder({
      config: { sessionsRoot },
      record: { execute: async () => { throw new Error('disk full') } },
      audit: (_config, line) => logs.push(line),
    })
    recorder.onToolResult({ agent: { id: 'sess-fail' }, name: 'edit', arguments: { path: 'a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-fail' }, turn: 1 })
    assert.ok(logs.some((line) => line.includes('auto-record failed')), JSON.stringify(logs))
  } finally {
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('会话文件缺失：不记、不抛', async () => {
  const sessionsRoot = tempDir('engram-edge-')
  try {
    let called = 0
    const recorder = createAutoRecorder({
      config: { sessionsRoot },
      record: { execute: async () => { called += 1 } },
      audit: () => {},
    })
    recorder.onToolResult({ agent: { id: 'sess-missing' }, name: 'edit', arguments: { path: 'a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-missing' }, turn: 1 })
    assert.equal(called, 0)
  } finally {
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('没有工具调用：不触发记录', async () => {
  const sessionsRoot = tempDir('engram-edge-')
  try {
    writeSession(sessionsRoot, 'sess-empty', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件加自动记录' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    let called = 0
    const recorder = createAutoRecorder({
      config: { sessionsRoot },
      record: { execute: async () => { called += 1 } },
      audit: () => {},
    })
    await recorder.onTurnStopping({ agent: { id: 'sess-empty' }, turn: 1 })
    assert.equal(called, 0)
  } finally {
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('工具参数为 null / 对象异常：收集不崩', () => {
  const recorder = createAutoRecorder({
    config: {},
    record: { execute: async () => {} },
    audit: () => {},
  })
  assert.doesNotThrow(() => recorder.onToolResult({ agent: { id: 's' }, name: 'edit', arguments: null }, { isError: false }))
  assert.doesNotThrow(() => recorder.onToolResult({ agent: null, name: 'edit' }, null))
  assert.doesNotThrow(() => recorder.onToolResult(null, null))
})

test('runtime：没有脚本时提示按正文做；未知扩展名提示认不出解释器', () => {
  const dir = tempDir('engram-runtime-')
  const empty = tempDir('engram-runtime-empty-')
  try {
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'scripts', 'tool.xyz'), 'x', 'utf8')
    fs.mkdirSync(path.join(dir, 'references'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'references', 'a.md'), '# a', 'utf8')
    const runtime = skillRuntimeOf({ dir })
    assert.equal(runtime.scripts.length, 1)
    assert.equal(runtime.scripts[0].run, null)
    assert.ok(runtime.references.some((item) => item.path === 'references/a.md'))
    assert.match(runtime.usage, /认不出解释器/)
    assert.match(skillRuntimeOf({ dir: empty }).usage, /没有自带脚本/)
    assert.equal(runnerForScript(path.join(dir, 'scripts', 'x.ps1')), `powershell -NoProfile -File "${path.join(dir, 'scripts', 'x.ps1')}"`)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
    fs.rmSync(empty, { recursive: true, force: true })
  }
})

test('全文安全上限：>30000 字符仍保留末尾 Resources 节', () => {
  const raw = `## 步骤\n${'正文。'.repeat(11000)}\n## Resources\n\n- scripts/a.py\n`
  assert.ok(raw.length > 30000)
  const clipped = clipSkillBody(raw, 30000)
  assert.equal(clipped.truncated, true)
  assert.ok(clipped.text.includes('## Resources'))
  assert.ok(clipped.text.includes('中间省略'))
  assert.ok(clipped.text.length <= 30050, `裁剪后过长：${clipped.text.length}`)
})

test('buildAutoRecord：工具参数为 null 也不崩', () => {
  const out = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    intent: '给插件加自动记录',
    tools: [{ name: 'edit', args: null }, { name: 'pwsh', args: undefined }],
  })
  assert.ok(out)
  assert.match(out.action, /改文件/)
})
