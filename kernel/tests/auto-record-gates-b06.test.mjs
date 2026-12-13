/** 0.51 B-06（R7）：自动记录默认开 + 三闸（交付动作 / 同会话意图去重 / 每会话上限）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { countSessionRecords, createAutoRecorder, pickNearDuplicate } from '../auto-record.js'
import { createTools } from '../engine.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'
import { bumpNearDuplicate, intentKeyOf, intentSimilarityOf, readStore } from '../store.js'

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

test('闸②口径：intent 归一去空白/标点/全角，近重复高分、无关低分', () => {
  assert.equal(intentKeyOf('给 插件 加，被动召回！'), intentKeyOf('给插件加被动召回'))
  assert.equal(intentSimilarityOf('给 插件 加，被动召回！', '给插件加被动召回'), 1)
  const near = intentSimilarityOf('给插件加被动召回', '给插件加被动召回开关')
  assert.ok(near < 0.9, `近重复不该到 0.9：${near}`)
  assert.ok(near > 0.5, `同一句话加个后缀不该掉太低：${near}`)
  assert.equal(intentSimilarityOf('修 C 盘空间', '写发布说明'), 0)
  assert.equal(intentSimilarityOf('', '任意'), 0)
})

test('闸②判定：只认同会话活记录，墓碑与别的会话不参与，阈值可调', () => {
  const rows = [
    { id: 'old', sessionId: 's1', intent: '给插件加被动召回' },
    { id: 'dead', sessionId: 's1', intent: '给插件加被动召回开关', deleted_at: 'x' },
    { id: 'other', sessionId: 's2', intent: '给插件加被动召回开关' },
  ]
  assert.equal(pickNearDuplicate(rows, 's1', '给插件加被动召回。').id, 'old')
  assert.equal(pickNearDuplicate(rows, 's1', '给插件加被动召回开关'), null)
  assert.equal(pickNearDuplicate(rows, 's1', '给插件加被动召回开关', 0.7).id, 'old', '调低阈值后同会话的近重复应命中')
  assert.equal(countSessionRecords(rows, 's1'), 1)
})

test('bumpNearDuplicate：hits+1 且 ts/lastSeenAt 推到当前', () => {
  const dataDir = tempDir('engram-b06-bump-')
  try {
    const tools = createTools({ dataDir }, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const out = record.execute({ intent: '给自动记录加近重复合并', action: '改近重复合并逻辑：归一键 + 二元组相似度', outcome: 'success' })
    const before = readStore(dataDir).experiences.find((row) => row.id === out.id)
    assert.ok(before, 'engram_record 没落库')
    assert.equal(before.hits, 1)
    assert.equal(bumpNearDuplicate(dataDir, out.id), true)
    const after = readStore(dataDir).experiences.find((row) => row.id === out.id)
    assert.equal(after.hits, 2)
    assert.ok(Date.parse(after.ts) >= Date.parse(before.ts))
    assert.ok(after.lastSeenAt)
    assert.equal(bumpNearDuplicate(dataDir, 'ex_missing'), false)
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

test('闸②集成：同会话两回合同 intent 改不同文件 → 只 1 条且 hits=2', async () => {
  const dataDir = tempDir('engram-b06-dedupe-')
  const sessionsRoot = tempDir('engram-b06-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-dedupe', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给自动记录加近重复合并' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给自动记录加近重复合并。' }] } },
      { type: 'assistant/message', data: { turn: 2 } },
    ])
    const audits = []
    const config = { dataDir, sessionsRoot }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const recorder = createAutoRecorder({ config, record, audit: (cfg, line) => audits.push(line) })
    recorder.onToolResult({ agent: { id: 'sess-dedupe' }, name: 'edit', arguments: { path: 'C:\\ws\\a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-dedupe' }, turn: 1 })
    recorder.onToolResult({ agent: { id: 'sess-dedupe' }, name: 'edit', arguments: { path: 'C:\\ws\\b.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-dedupe' }, turn: 2 })
    const rows = readStore(dataDir).experiences.filter((row) => row.sessionId === 'sess-dedupe')
    assert.equal(rows.length, 1, `同 intent 应合并成 1 条：${JSON.stringify(rows.map((row) => row.intent))}`)
    assert.equal(rows[0].hits, 2)
    assert.match(rows[0].action, /改 a\.js/)
    assert.ok(audits.some((line) => line.includes('near-duplicate')), JSON.stringify(audits))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('闸③集成：每会话上限 1 时第二个不同 intent 不落', async () => {
  const dataDir = tempDir('engram-b06-cap-')
  const sessionsRoot = tempDir('engram-b06-cap-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-cap', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给自动记录加每会话上限' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
      { type: 'user/message', data: { content: [{ type: 'text', text: '整理发布说明文档' }] } },
      { type: 'assistant/message', data: { turn: 2 } },
    ])
    const audits = []
    const config = { dataDir, sessionsRoot, autoRecordSessionCap: 1 }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const recorder = createAutoRecorder({ config, record, audit: (cfg, line) => audits.push(line) })
    recorder.onToolResult({ agent: { id: 'sess-cap' }, name: 'edit', arguments: { path: 'C:\\ws\\a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-cap' }, turn: 1 })
    recorder.onToolResult({ agent: { id: 'sess-cap' }, name: 'edit', arguments: { path: 'C:\\ws\\b.md' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-cap' }, turn: 2 })
    const rows = readStore(dataDir).experiences.filter((row) => row.sessionId === 'sess-cap')
    assert.equal(rows.length, 1, `到顶后不该再落：${JSON.stringify(rows.map((row) => row.intent))}`)
    assert.match(rows[0].intent, /每会话上限/)
    assert.ok(audits.some((line) => line.includes('session cap 1')), JSON.stringify(audits))
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('默认值：autoRecord 默认开，两闸默认 0.9 / 30', () => {
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRecord, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRecordDedupeSimilarity, 0.9)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRecordSessionCap, 30)
})

test('autoRecord=false 彻底静默：不落库、不写 audit', async () => {
  const dataDir = tempDir('engram-b06-off-')
  const sessionsRoot = tempDir('engram-b06-off-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-off', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给自动记录加开关' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const audits = []
    const config = { dataDir, sessionsRoot, autoRecord: false }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const recorder = createAutoRecorder({ config, record, audit: (line) => audits.push(line) })
    recorder.onToolResult({ agent: { id: 'sess-off' }, name: 'edit', arguments: { path: 'C:\\ws\\a.js' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-off' }, turn: 1 })
    assert.equal(audits.length, 0, JSON.stringify(audits))
    const storePath = path.join(dataDir, 'manifest.json')
    if (fs.existsSync(storePath)) {
      assert.equal(readStore(dataDir).experiences.length, 0)
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})

test('纯聊天：0 次工具调用不落', async () => {
  const dataDir = tempDir('engram-b06-chat-')
  const sessionsRoot = tempDir('engram-b06-chat-sessions-')
  try {
    writeSession(sessionsRoot, 'sess-chat', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '这个报错什么意思' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const config = { dataDir, sessionsRoot }
    const tools = createTools(config, (definition) => definition)
    const record = tools.find((tool) => tool.name === 'engram_record')
    const recorder = createAutoRecorder({ config, record, audit: () => {} })
    await recorder.onTurnStopping({ agent: { id: 'sess-chat' }, turn: 1 })
    const storePath = path.join(dataDir, 'manifest.json')
    if (fs.existsSync(storePath)) {
      assert.equal(readStore(dataDir).experiences.length, 0)
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true })
    fs.rmSync(sessionsRoot, { recursive: true, force: true })
  }
})
