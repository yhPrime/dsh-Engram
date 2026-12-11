/**
 * kernel/source/session-source.js 的测试（逐文件直跑：node kernel/tests/session-source.test.mjs）。
 *
 * 覆盖计划书 §3.4 / §5 P0 的验收点：
 *   - 合成 zstd 夹具：多帧、尾部半帧、坏行、未知版本 / 缺版本（fail-open 不猜字段）；
 *   - 真实会话文件回读：找到本工作区一条用户原话，逐字取出 seq/time/role/sha256。
 *
 * 环境注意：本机 node --test 会 spawn EPERM，所以只支持直接被 node 执行。
 * 夹具写在 _tmp/p0/l0/fixtures/（本 lane 写入范围内），跑完删除。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

import {
  SOURCE_VERSION, sha256OfText, decodeZstdPayload, parseEventText,
  detectSourceVersion, readSession, readSessionEvents, toUtterances,
  listSessions, sessionCwd, zstdAvailable,
} from '../source/session-source.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const fixtureDir = path.resolve(here, '../../_tmp/p0/l0/fixtures')

// 真实回读锚点：本工作区会话 session-b9054a00… 中用户的原始一条（2026-12-11 记录）。
const ANCHOR_SESSION = 'session-b9054a00-3146-48e8-9332-97c38393d5ec'
const ANCHOR_SEQ = 943
const ANCHOR_TEXT = '不只是经验了，是记忆。我希望在agi到来后，你还能记得我，认为是我，你能认识你，认识我。'
const ANCHOR_SHA256 = '4597846e90b72c31756e3553fd09c750a1f20511e469b39162d889b6135911c4'

function eventLine(payload) {
  return JSON.stringify(payload) + '\n'
}

function sessionHead(cwd, version = SOURCE_VERSION) {
  return eventLine({ seq: 1, time: 1796997000000, type: 'session', cwd, version })
}

function userMessage(seq, text, extra = {}) {
  return eventLine({
    seq,
    time: 1796997000000 + seq,
    type: 'user/message',
    data: { id: 'msg-' + seq, content: [{ type: 'text', text }], source: { kind: 'user' } },
    ...extra,
  })
}

function makeFixtureFile(name, chunks) {
  fs.mkdirSync(fixtureDir, { recursive: true })
  const file = path.join(fixtureDir, name)
  fs.writeFileSync(file, Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))))
  return file
}

function compressFrame(text) {
  return zlib.zstdCompressSync(Buffer.from(text, 'utf8'))
}

test.before(() => {
  assert.equal(zstdAvailable(), true, 'node 自带 zstd 才能跑本测试')
})

test.after(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true })
})

test('decodeZstdPayload: 多帧逐帧解压，拼回全部 JSONL', () => {
  const first = sessionHead(repoRoot) + userMessage(2, '第一帧原话')
  const second = userMessage(3, '第二帧原话')
  const buffer = Buffer.concat([compressFrame(first), compressFrame(second)])
  const payload = decodeZstdPayload(buffer)
  assert.equal(payload.mode, 'zstd')
  assert.equal(payload.frames, 2)
  assert.equal(payload.completeFrames, 2)
  assert.equal(payload.truncatedTail, false)
  assert.ok(payload.text.includes('第一帧原话'), '第一帧内容丢失')
  assert.ok(payload.text.includes('第二帧原话'), '第二帧内容丢失')
})

test('decodeZstdPayload: 尾部半帧只丢尾段，前面完整帧保留', () => {
  const head = sessionHead(repoRoot)
  const complete = compressFrame(userMessage(2, '完整帧原话'))
  const tailSource = compressFrame(userMessage(3, '半帧原话' + 'x'.repeat(400)))
  const half = tailSource.subarray(0, Math.max(8, Math.floor(tailSource.length / 2)))
  const payload = decodeZstdPayload(Buffer.concat([compressFrame(head), complete, half]))
  assert.equal(payload.frames, 3)
  assert.equal(payload.completeFrames, 2)
  assert.equal(payload.truncatedTail, true)
  assert.ok(payload.text.includes('完整帧原话'), '完整帧内容丢失')
  assert.ok(!payload.text.includes('半帧原话'), '半帧不应被算作完整内容')
})

test('parseEventText: 坏行跳过并计数，合法行照常解析', () => {
  const text = sessionHead(repoRoot) + '{这不是 JSON\n' + userMessage(2, '好行') + 'null\n'
  const parsed = parseEventText(text)
  assert.equal(parsed.badLines, 2)
  assert.equal(parsed.events.length, 2)
  assert.equal(parsed.events[1].data.content[0].text, '好行')
  assert.equal(parsed.badLineSamples.length, 2)
})

test('detectSourceVersion: v4 已知；v3 未知且带原因；缺版本明确报缺失', () => {
  assert.deepEqual(detectSourceVersion([{ type: 'session', version: 4 }]), { version: 4, known: true, reason: '' })
  const unknown = detectSourceVersion([{ type: 'session', version: 3 }])
  assert.equal(unknown.known, false)
  assert.equal(unknown.version, 3)
  assert.match(unknown.reason, /unsupported-source-version/)
  const missing = detectSourceVersion([{ type: 'session' }])
  assert.equal(missing.known, false)
  assert.equal(missing.version, null)
  assert.equal(missing.reason, 'source-version-missing')
})

test('readSession: 合成 v4 文件解析成功，元信息与类型计数正确', () => {
  const text = sessionHead(repoRoot) + userMessage(2, '你好') + userMessage(3, '再会')
  const text2 = eventLine({ seq: 4, time: 1796997000004, type: 'assistant/message', data: { message: { id: 'a-4', content: [{ type: 'text', text: '收到' }] } } })
  const file = makeFixtureFile('ok.jsonl.zstd', [compressFrame(text), compressFrame(text2)])
  const result = readSession(file)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'ok')
  assert.equal(result.sourceVersion, 4)
  assert.equal(result.versionKnown, true)
  assert.equal(result.truncatedTail, false)
  assert.equal(result.badLines, 0)
  assert.equal(result.typeCounts['user/message'], 2)
  assert.equal(result.typeCounts['assistant/message'], 1)
  assert.equal(result.eventCount, 4)
  assert.equal(result.frames, 2)
  assert.ok(result.compressedBytes > 0)
  assert.ok(result.decodedBytes > result.compressedBytes / 10)
})

test('readSession: 未知版本 fail-open——事件保留、ok=false、with reason', () => {
  const file = makeFixtureFile('unknown-version.jsonl.zstd', [compressFrame(sessionHead(repoRoot, 3) + userMessage(2, '旧格式也要能读出原话'))])
  const result = readSession(file)
  assert.equal(result.ok, false)
  assert.equal(result.status, 'unknown-version')
  assert.equal(result.versionKnown, false)
  assert.equal(result.sourceVersion, 3)
  assert.equal(result.eventCount, 2, '未知版本也必须保留已解析事件（不猜字段但不丢数据）')
  assert.match(result.reason, /unsupported-source-version: 3/)
  assert.equal(result.events[1].data.content[0].text, '旧格式也要能读出原话')
})

test('readSession: 缺 version 字段报 version-missing，仍返回事件', () => {
  const file = makeFixtureFile('missing-version.jsonl.zstd', [compressFrame(eventLine({ seq: 1, time: 1, type: 'session', cwd: repoRoot }) + userMessage(2, '无版本头'))])
  const result = readSession(file)
  assert.equal(result.status, 'version-missing')
  assert.equal(result.versionKnown, false)
  assert.equal(result.eventCount, 2)
  assert.equal(result.reason, 'source-version-missing')
})

test('readSession: 坏行与尾部半帧同时出现，事件/计数/状态正确', () => {
  const text = sessionHead(repoRoot) + userMessage(2, '有效原话') + '{broken\n'
  const tail = compressFrame(userMessage(3, '被截断')).subarray(0, 10)
  const file = makeFixtureFile('bad-and-tail.jsonl.zstd', [compressFrame(text), tail])
  const result = readSession(file)
  assert.equal(result.status, 'ok')
  assert.equal(result.badLines, 1)
  assert.equal(result.truncatedTail, true)
  assert.match(result.reason, /truncated-tail/)
  assert.equal(result.events.length, 2)
  assert.equal(result.events[1].data.content[0].text, '有效原话')
})

test('readSession: 不存在的文件不抛错，返回 read-failed', () => {
  const result = readSession(path.join(fixtureDir, 'no-such-file.jsonl.zstd'))
  assert.equal(result.ok, false)
  assert.equal(result.status, 'unreadable')
  assert.match(result.reason, /^read-failed: /)
})

test('toUtterances: 抽 user/assistant 原话，sha256 稳定，空文本跳过', () => {
  const events = [
    { seq: 2, time: 10, type: 'user/message', data: { id: 'u2', content: [{ type: 'text', text: '原话甲' }], source: { kind: 'user' } } },
    { seq: 3, time: 11, type: 'assistant/message', data: { message: { id: 'a3', content: [{ type: 'text', text: '回答乙' }] } } },
    { seq: 4, time: 12, type: 'assistant/message', data: { message: { id: 'a4', content: [] } } },
    { seq: 5, time: 13, type: 'assistant/message', data: { message: { id: 'a5', content: [{ type: 'text', text: '   ' }] } } },
    { seq: 6, time: 14, type: 'tool/call', data: { name: 'x' } },
    { seq: 8, time: 16, type: 'user/message', data: { id: 'u8', content: [{ type: 'text', text: '注入上下文' }], source: { kind: 'runtime-context' } } },
  ]
  const says = toUtterances(events)
  assert.equal(says.length, 2, '默认过滤 source.kind 不是 user 的注入消息')
  const injected = toUtterances(events, { includeInjected: true })
  assert.equal(injected.length, 3)
  assert.equal(injected[2].sourceKind, 'runtime-context')
  assert.equal(says[0].role, 'user')
  assert.equal(says[0].messageId, 'u2')
  assert.equal(says[0].sourceKind, 'user')
  assert.equal(says[0].sha256, sha256OfText('原话甲'))
  assert.equal(says[1].role, 'assistant')
  assert.equal(says[1].messageId, 'a3')
  assert.equal(says[1].textBytes, Buffer.byteLength('回答乙', 'utf8'))
  const spliced = toUtterances([{ seq: 7, time: 15, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '注入' }] }] } }])
  assert.equal(spliced.length, 0, '默认不把 agent/inbox 注入当用户原话')
  const withSpliced = toUtterances([{ seq: 7, time: 15, type: 'agent/inbox/spliced', data: { inserted: [{ content: [{ type: 'text', text: '注入' }] }] } }], { includeSpliced: true })
  assert.equal(withSpliced.length, 1)
  assert.equal(withSpliced[0].kind, 'agent/inbox/spliced')
})

test('sessionCwd: 只认首事件 type:"session" 的 cwd', () => {
  const events = parseEventText(sessionHead('D:/demo') + userMessage(2, 'x')).events
  assert.equal(sessionCwd(events), 'D:/demo')
  assert.equal(sessionCwd([{ type: 'user/message', cwd: 'D:/nope' }]), '')
})

test('listSessions: 本工作区会话可列出且按 cwd 过滤命中', () => {
  const sessions = listSessions({ cwd: repoRoot })
  if (sessions.length === 0) {
    test.skip('未找到本工作区会话文件（列表为空），跳过真实集成断言')
    return
  }
  assert.ok(sessions.length >= 1)
  for (const item of sessions) {
    assert.equal(item.file.endsWith('session.v4.jsonl.zstd') || item.file.endsWith('session.v4.jsonl'), true)
    assert.ok(fs.existsSync(item.file), '列出的会话文件必须存在')
    assert.ok(item.bytes > 0)
  }
  const sorted = sessions.slice().sort((left, right) => right.mtime - left.mtime)
  assert.deepEqual(sessions.map((item) => item.sessionId), sorted.map((item) => item.sessionId), 'mtime 倒序')
})

test('真实会话回读：逐字取出 ANCHOR 原话（seq/time/role/sha256）', () => {
  const sessions = listSessions({ cwd: repoRoot })
  if (sessions.length === 0) {
    test.skip('未找到本工作区会话文件，跳过真实回读')
    return
  }
  let found = null
  const checked = []
  for (const session of sessions) {
    const result = readSession(session.file)
    checked.push({ session: session.sessionId, status: result.status, events: result.eventCount })
    if (session.sessionId !== ANCHOR_SESSION) continue
    for (const say of toUtterances(result.events)) {
      if (say.text === ANCHOR_TEXT) {
        found = { say, result }
        break
      }
    }
    if (found !== null) break
  }
  if (found === null) {
    test.skip('锚点会话/原话不在当前会话文件中（可能被宿主清理），真实回读未验证；已检查: ' + JSON.stringify(checked))
    return
  }
  const { say, result } = found
  assert.equal(say.seq, ANCHOR_SEQ)
  assert.equal(say.role, 'user')
  assert.equal(say.messageId, '94b95cdb-f446-4d9e-9271-a0fe82fe2e58')
  assert.equal(say.time, 1796997345200)
  assert.equal(say.textBytes, 126)
  assert.equal(say.sha256, ANCHOR_SHA256)
  assert.equal(sha256OfText(ANCHOR_TEXT), ANCHOR_SHA256, 'sha256 必须按 UTF-8 原文计算')
  assert.equal(result.sourceVersion, 4)
  assert.equal(result.versionKnown, true)
  assert.ok(result.eventCount > ANCHOR_SEQ, '事件总数应大于锚点 seq')
  console.log('[真实回读] ' + JSON.stringify({ session: ANCHOR_SESSION, seq: say.seq, time: say.time, role: say.role, messageId: say.messageId, sha256: say.sha256, compressedBytes: result.compressedBytes, decodedBytes: result.decodedBytes, frames: result.frames, eventCount: result.eventCount }))
})
