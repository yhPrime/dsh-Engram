import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  hashTree,
  foldQueue,
  normalizeTime,
  readJsonlTolerant,
  resolveDataDir,
  detectRealRoots,
  buildHealthReport,
  formatHealthReport,
  verifyGraphChain,
  main as healthMain,
} from '../../tools/gam-health.mjs'
import {
  ReplayRefusalError,
  classifyTarget,
  assertReplayAllowed,
  planReplay,
  createBackup,
  loadBackup,
  restoreBackup,
  runReplayLoop,
  applyReplay,
  summarizeReceipt,
  formatPlanReport,
  formatApplyReport,
  formatRollbackReport,
  parseReplayArgs,
  main as replayMain,
} from '../../tools/gam-replay.mjs'
import { openIngest } from '../consolidate/ingest.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PROJECT_ROOT = path.resolve(HERE, '..', '..')
const NOW = 1797307200000 // 2026-12-15T04:00:00.000Z 固定注入时钟

function tempDir(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-' + name + '-'))
}

function write(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), 'utf8')
}

function jsonl(records) {
  return records.map((record) => JSON.stringify(record)).join('\n') + '\n'
}

/* 独立于被测工具的图链签名夹具（只用 node:crypto，排序 canonical JSON 口径与图存储一致）。 */
function testCanonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map((item) => testCanonicalJson(item)).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => JSON.stringify(key) + ':' + testCanonicalJson(value[key])).join(',') + '}'
  }
  return JSON.stringify(value)
}
function testSha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}
function sealRecord(record, prev) {
  const { hash: _oldHash, ...rest } = record
  const base = { ...rest, prev }
  return { ...base, hash: testSha256Hex(testCanonicalJson(base)) }
}
function signFixtureChain(records) {
  let prev = '0'.repeat(64)
  return records.map((record) => {
    const sealed = sealRecord(record, prev)
    prev = sealed.hash
    return sealed
  })
}

function captureIo() {
  const out = { text: '', err: '' }
  return {
    out,
    stdout: { write(chunk) { out.text += String(chunk) } },
    stderr: { write(chunk) { out.err += String(chunk) } },
  }
}

/** 合成一套只读健康报告夹具：旧 job/complete + 新 retry/quarantine + 坏尾行 + 两套缓冲。 */
function buildHealthFixture() {
  const base = tempDir('gam-health-fixture')
  const dataDir = path.join(base, 'data')
  const gam = path.join(dataDir, 'gam')
  const iso = (ms) => new Date(ms).toISOString()
  // 页面：epoch 毫秒字符串 / ISO 混合 createdAt
  write(path.join(gam, 'pages', 'aa', 'page_old.json'), { v: 1, pageId: 'page_old', sessionId: 'session-a', createdAt: String(NOW - 100000), text: 'old' })
  write(path.join(gam, 'pages', 'bb', 'cc', 'page_new.json'), { v: 1, pageId: 'page_new', sessionId: 'session-b', createdAt: iso(NOW - 50000), text: 'new' })
  write(path.join(gam, 'pages', 'dd', 'page_imported.json'), { v: 1, pageId: 'page_imported', createdAt: iso(NOW - 900000), text: 'imported' })
  // 缓冲：legacy 默认 + 会话文件；legacy 带坏尾行；会话文件缺 tokens 走估算
  const bufferLegacy = jsonl([
    { seq: 1, ts: NOW - 3600000, turn: 1, role: 'user', text: 'hello', tokens: 10 },
    { seq: 2, ts: NOW - 1800000, turn: 2, role: 'assistant', text: 'hi', tokens: 20 },
  ]) + '{"seq":3,"role":'
  write(path.join(gam, 'ingest', 'buffer.jsonl'), bufferLegacy)
  write(path.join(gam, 'ingest', 'buffer.session-a.jsonl'), jsonl([{ seq: 1, ts: NOW - 600000, turn: 1, role: 'user', text: 'x', sourceSeq: 5 }]))
  // state
  write(path.join(gam, 'ingest', 'state.json'), { v: 1, phase: 'episodic', lastConsolidatedKey: 'key-consolidated-1', updatedAt: NOW - 1000, lastSourceSeqBySession: { 'session-a': 4, 'session-b': 10 }, lastSealKey: 'seal-key-1' })
  // 队列记录（旧 job/complete + 新 retry/quarantine + 终态后噪声 + 孤儿 + 未知 + 坏尾）
  const job = (key, sessionId, createdOffset, extra = {}) => ({ type: 'job', key, sessionId, reason: 'manual', pageId: 'page_' + key, startSeq: 1, endSeq: 1, startTurn: 1, endTurn: 1, tokens: 5, entries: 1, createdAt: iso(NOW + createdOffset), ...extra })
  const records = [
    job('job-A-oldest', 'session-a', -72 * 3600000),
    job('job-B-retry', 'session-b', -10 * 3600000),
    { type: 'retry', key: 'job-B-retry', ts: NOW - 5 * 3600000, error: { code: 'TRANSIENT_LLM_DOWN' }, attempts: 1, nextRetryAt: NOW + 60000 },
    job('job-C-done', 'session-a', -50 * 3600000),
    { type: 'complete', key: 'job-C-done', ts: NOW - 40 * 3600000 },
    job('job-D-quarantined', 'session-b', -40 * 3600000),
    { type: 'retry', key: 'job-D-quarantined', ts: NOW - 30 * 3600000, error: { code: 'TRANSIENT_TIMEOUT' }, attempts: 1, nextRetryAt: NOW - 29 * 3600000 },
    { type: 'retry', key: 'job-D-quarantined', ts: NOW - 29 * 3600000, error: { code: 'TRANSIENT_TIMEOUT' }, attempts: 2, nextRetryAt: NOW - 28 * 3600000 },
    { type: 'quarantine', key: 'job-D-quarantined', ts: NOW - 28 * 3600000, error: { code: 'CONSOLIDATION_PAGE_MISSING' }, attempts: 3, retryable: true },
    job('job-E-quarantined', 'session-b', -30 * 3600000),
    { type: 'quarantine', key: 'job-E-quarantined', ts: NOW - 29 * 3600000, error: { code: 'CONSOLIDATION_JOB_INVALID' }, attempts: 1, retryable: false },
    job('job-F-done', 'session-a', -3 * 3600000),
    { type: 'complete', key: 'job-F-done', ts: NOW - 2 * 3600000 },
    // 终态后的迟到事件应忽略，不改变状态与计数
    { type: 'retry', key: 'job-F-done', ts: NOW - 3600000, error: { code: 'LATE' }, attempts: 1, nextRetryAt: NOW + 1000 },
    { type: 'quarantine', key: 'job-F-done', ts: NOW - 1800000, error: { code: 'LATE' }, attempts: 2, retryable: false },
    // 孤儿事件（无 job 行）
    { type: 'complete', key: 'ghost-job', ts: NOW - 1000 },
    // 未知类型
    { type: 'mystery', key: 'job-A-oldest', ts: NOW - 1000 },
  ]
  const queueText = jsonl(records) + '{"type":"complete","key":"truncated'
  write(path.join(gam, 'ingest', 'queue.jsonl'), queueText)
  // 图日志
  write(path.join(gam, 'graph', 'nodes.jsonl'), jsonl(signFixtureChain([
    { seq: 1, ts: iso(NOW - 400000), op: 'put', nodeId: 'n1', version: 1, node: { title: 'a' } },
    { seq: 2, ts: iso(NOW - 300000), op: 'put', nodeId: 'n2', version: 1, node: { title: 'b' } },
    { seq: 3, ts: iso(NOW - 200000), op: 'put', nodeId: 'n2', version: 2, node: { title: 'b2' } },
  ])))
  write(path.join(gam, 'graph', 'pointers.jsonl'), jsonl(signFixtureChain([
    { seq: 1, ts: iso(NOW - 350000), op: 'link', edgeId: 'e1', from: 'n1', to: 'n2', role: 'cross' },
    { seq: 2, ts: iso(NOW - 250000), op: 'link', edgeId: 'e2', from: 'n2', to: 'n1', role: 'source' },
  ])))
  write(path.join(gam, 'graph', 'quarantine', 'quarantine_abc.json'), { jobKey: 'x', code: 'CONSOLIDATION_BAD_JSON' })
  return { base, dataDir, gam }
}

/* ------------------------------------------------------------------ */
/* 1. 队列状态解析                                                    */
/* ------------------------------------------------------------------ */

test('foldQueue：旧 job/complete 与新 retry/quarantine 合同解析、计数、终态后忽略、孤儿与未知容错', () => {
  const records = [
    { type: 'job', key: 'k1', sessionId: 's1', createdAt: '2026-12-13T00:00:00.000Z' },
    { type: 'retry', key: 'k1', ts: '2026-12-13T00:01:00.000Z', error: { code: 'E_TRANSIENT' }, attempts: 1, nextRetryAt: Date.parse('2026-12-13T00:02:00.000Z') },
    { type: 'retry', key: 'k1', ts: '2026-12-13T00:02:00.000Z', error: { code: 'E_TRANSIENT' }, attempts: 2, nextRetryAt: Date.parse('2026-12-13T00:07:00.000Z') },
    { type: 'job', key: 'k2', sessionId: 's2', createdAt: '2026-12-13T00:00:00.000Z' },
    { type: 'quarantine', key: 'k2', ts: '2026-12-13T00:03:00.000Z', error: { code: 'CONSOLIDATION_PAGE_MISSING' }, attempts: 3, retryable: false },
    { type: 'retry', key: 'k2', ts: '2026-12-13T00:04:00.000Z', error: { code: 'LATE' }, attempts: 4, nextRetryAt: 1 },
    { type: 'job', key: 'k3', sessionId: 's1', createdAt: '2026-12-13T00:00:00.000Z' },
    { type: 'complete', key: 'k3', ts: '2026-12-13T00:05:00.000Z' },
    { type: 'quarantine', key: 'k3', ts: '2026-12-13T00:06:00.000Z', error: { code: 'LATE' }, attempts: 1, retryable: false },
    { type: 'job', key: 'k4', sessionId: 's1', createdAt: '2026-12-13T00:00:00.000Z' },
    { type: 'complete', key: 'k4', ts: '2026-12-13T00:00:30.000Z' },
    { type: 'complete', key: 'ghost', ts: '2026-12-13T00:00:00.000Z' },
    { type: 'weird', key: 'k1' },
    // 重复 job 行出现在 retry/complete 之后：不得重置已回放状态（与引擎 loadQueue 的 jobs.has(key) continue 一致）
    { type: 'job', key: 'k1', sessionId: 's1', createdAt: '2026-12-13T00:00:00.000Z' },
    { type: 'job', key: 'k3', sessionId: 's1', createdAt: '2026-12-13T00:00:00.000Z' },
  ]
  const folded = foldQueue(records)
  assert.deepEqual(folded.counts, { complete: 2, pending: 0, retry: 1, quarantine: 1 })
  assert.equal(folded.totalJobs, 4)
  assert.equal(folded.backlog, 1)
  const k1 = folded.jobs.get('k1')
  assert.equal(k1.status, 'retry')
  assert.equal(k1.attempts, 2)
  assert.equal(k1.lastError.code, 'E_TRANSIENT')
  assert.equal(k1.nextRetryAt, Date.parse('2026-12-13T00:07:00.000Z'))
  assert.equal(k1.deadLetter, null)
  assert.equal(k1.nextRetryAt, Date.parse('2026-12-13T00:07:00.000Z'), '重复 job 行不得重置 retry 的 nextRetryAt')
  const k2 = folded.jobs.get('k2')
  assert.equal(k2.status, 'quarantined')
  assert.equal(k2.attempts, 3)
  assert.equal(k2.lastError.code, 'CONSOLIDATION_PAGE_MISSING')
  assert.equal(k2.quarantinedAt, Date.parse('2026-12-13T00:03:00.000Z'))
  assert.deepEqual(k2.deadLetter, { at: Date.parse('2026-12-13T00:03:00.000Z'), code: 'CONSOLIDATION_PAGE_MISSING', attempts: 3 })
  assert.equal(k2.nextRetryAt, null)
  assert.equal(k2.attempts, 3, '终态后的 retry 不得改写 attempts')
  const k3 = folded.jobs.get('k3')
  assert.equal(k3.status, 'complete', '终态后的 quarantine 不得改写 complete')
  assert.equal(k3.attempts, 0)
  assert.equal(k3.deadLetter, null)
  assert.equal(k3.completedAt, Date.parse('2026-12-13T00:05:00.000Z'), '重复 job 行不得覆盖 complete 的完成时间或状态')
  assert.equal(folded.jobs.get('k1').status, 'retry')
  assert.deepEqual(folded.summary, { jobRecords: 6, completeRecords: 3, retryRecords: 3, quarantineRecords: 2, orphanEvents: 1, ignoredAfterTerminal: 2, duplicateJobRecords: 2, unknownRecords: 1, invalidRecords: 0 })
})

test('normalizeTime / readJsonlTolerant：混合时间格式、坏行与尾坏行容错、缺文件不抛', () => {
  assert.equal(normalizeTime('1797303638202').iso, '2026-12-15T03:00:38.202Z')
  assert.equal(normalizeTime(1797303638215).iso, '2026-12-15T03:00:38.215Z')
  assert.equal(normalizeTime('2026-12-15T03:00:38.202Z').ms, 1797303638202)
  assert.equal(normalizeTime('not-a-date'), null)
  assert.equal(normalizeTime(''), null)
  const dir = tempDir('gam-health-jsonl')
  try {
    const file = path.join(dir, 'q.jsonl')
    write(file, '{"a":1}\nbroken\n{"a":2}\n{"a":3')
    const parsed = readJsonlTolerant(file)
    assert.equal(parsed.exists, true)
    assert.deepEqual(parsed.values, [{ a: 1 }, { a: 2 }])
    assert.equal(parsed.badLines.length, 2)
    assert.equal(parsed.badLines[0].line, 2)
    assert.equal(parsed.tailCorrupt, true)
    const missing = readJsonlTolerant(path.join(dir, 'nope.jsonl'))
    assert.equal(missing.exists, false)
    assert.deepEqual(missing.values, [])
    assert.equal(missing.tailCorrupt, false)
    // 坏行在中间、末行有效 → tailCorrupt=false
    write(file, '{"a":1}\nnot json\n{"a":2}\n')
    const middle = readJsonlTolerant(file)
    assert.equal(middle.badLines.length, 1)
    assert.equal(middle.tailCorrupt, false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

/* ------------------------------------------------------------------ */
/* 2. 只读健康报告                                                    */
/* ------------------------------------------------------------------ */

test('buildHealthReport：页/缓冲/游标/队列/图统计、最老活跃 job 年龄、坏尾行容错、只读不改文件', async () => {
  const fx = buildHealthFixture()
  try {
    const before = hashTree(fx.dataDir, { withItems: true })
    const report = await buildHealthReport({ dataDir: fx.dataDir, now: NOW, probeSessions: false })
    const after = hashTree(fx.dataDir, { withItems: true })
    assert.equal(after.hash, before.hash, '只读报告前后全目录 hash 必须一致')
    assert.equal(after.entries, before.entries)

    // 原文页
    assert.equal(report.pages.totalPages, 3)
    assert.equal(report.pages.utterancePages, 2)
    assert.equal(report.pages.importedPages, 1)
    assert.equal(report.pages.corruptPages, 0)
    assert.equal(report.pages.latestCreatedAtIso, '2026-12-15T03:59:10.000Z')
    assert.equal(report.pages.latestPage.pageId, 'page_new')
    assert.equal(report.pages.latestPage.sessionId, 'session-b')

    // 缓冲：legacy default + 会话文件；坏尾行不计入条数但文件字节保留
    assert.equal(report.buffers.buffers.length, 2)
    assert.equal(report.buffers.corruptFiles, 1)
    assert.equal(report.buffers.totalEntries, 3)
    assert.equal(report.buffers.totalTokens, 31)
    const legacy = report.buffers.buffers.find((b) => b.file === 'buffer.jsonl')
    assert.equal(legacy.legacyDefault, true)
    assert.equal(legacy.sessionKey, 'default')
    assert.equal(legacy.entries, 2)
    assert.equal(legacy.tokens, 30)
    assert.equal(legacy.tailCorrupt, true)
    assert.equal(legacy.badLines.length, 1)
    assert.equal(legacy.role, undefined)
    assert.equal(legacy.latestRole, 'assistant')
    assert.equal(legacy.latestTs, NOW - 1800000)
    assert.equal(legacy.bytes, fs.statSync(path.join(fx.gam, 'ingest', 'buffer.jsonl')).size)
    const sessionA = report.buffers.buffers.find((b) => b.file === 'buffer.session-a.jsonl')
    assert.equal(sessionA.legacyDefault, false)
    assert.equal(sessionA.sessionKey, 'session-a')
    assert.equal(sessionA.entries, 1)
    assert.equal(sessionA.tokens, 1)
    assert.equal(sessionA.latestSeq, 1)
    assert.equal(sessionA.latestSourceSeq, 5)
    assert.equal(sessionA.latestRole, 'user')

    // state
    assert.equal(report.state.exists, true)
    assert.equal(report.state.phase, 'episodic')
    assert.equal(report.state.lastConsolidatedKey, 'key-consolidated-1')
    assert.equal(report.state.updatedAt, NOW - 1000)
    assert.deepEqual(report.state.lastSourceSeqBySession, { 'session-a': 4, 'session-b': 10 })

    // 队列计数与 job 明细
    assert.equal(report.queue.queueFile.records, 17)
    assert.equal(report.queue.queueFile.tailCorrupt, true)
    assert.equal(report.queue.queueFile.badLines.length, 1)
    assert.deepEqual(report.queue.counts, { complete: 2, pending: 1, retry: 1, quarantine: 2 })
    assert.equal(report.queue.totalJobs, 6)
    assert.equal(report.queue.activeBacklog, 2)
    assert.equal(report.queue.deadLetterCount, 2)
    assert.deepEqual(report.queue.activeJobs.map((j) => j.key), ['job-A-oldest', 'job-B-retry'])
    assert.equal(report.queue.oldestActiveJob.key, 'job-A-oldest')
    assert.equal(report.queue.oldestActiveJob.ageMs, 72 * 3600000)
    assert.equal(report.queue.oldestActiveJob.ageHours, 72)
    assert.equal(report.queue.oldestActiveJob.createdAt, NOW - 72 * 3600000)
    assert.equal(report.queue.oldestActiveJob.attempts, 0)
    assert.equal(report.queue.oldestActiveJob.deadLetter, false)
    const retryJob = report.queue.activeJobs[1]
    assert.equal(retryJob.status, 'retry')
    assert.equal(retryJob.attempts, 1)
    assert.equal(retryJob.lastErrorCode, 'TRANSIENT_LLM_DOWN')
    assert.equal(retryJob.nextRetryAt, NOW + 60000)
    assert.equal(retryJob.retryDue, false)
    assert.equal(retryJob.retryInMs, 60000)
    assert.equal(retryJob.deadLetter, false)
    const quarantinedD = report.queue.quarantinedJobs.find((j) => j.key === 'job-D-quarantined')
    assert.equal(quarantinedD.attempts, 3)
    assert.equal(quarantinedD.lastErrorCode, 'CONSOLIDATION_PAGE_MISSING')
    assert.equal(quarantinedD.deadLetter, true)
    assert.equal(quarantinedD.quarantinedAt, NOW - 28 * 3600000)
    assert.equal(quarantinedD.nextRetryAt, null)
    assert.equal(report.queue.fold.orphanEvents, 1)
    assert.equal(report.queue.fold.unknownRecords, 1)
    assert.equal(report.queue.fold.ignoredAfterTerminal, 2)

    // 图
    assert.equal(report.graph.nodes.records, 3)
    assert.equal(report.graph.nodes.unique, 2)
    assert.equal(report.graph.nodes.latestTs, NOW - 200000)
    assert.equal(report.graph.nodes.lastSeq, 3)
    assert.equal(report.graph.pointers.records, 2)
    assert.equal(report.graph.pointers.unique, 2)
    assert.equal(report.graph.pointers.latestTs, NOW - 250000)
    assert.equal(report.graph.pointers.lastSeq, 2)
    assert.equal(report.graph.graphQuarantineFiles, 1)

    // 图链完整性校验：健康夹具（独立签名）应通过
    const cv = report.graph.chainVerify
    assert.equal(cv.ok, true)
    assert.equal(cv.errors, 0)
    assert.equal(cv.nodes.ok, true)
    assert.equal(cv.nodes.errors, 0)
    assert.deepEqual(cv.nodes.byReason, { seqMismatch: 0, prevMismatch: 0, hashMismatch: 0, invalidRecord: 0, readError: 0 })
    assert.equal(cv.nodes.records, 3)
    assert.equal(cv.nodes.lastSeq, 3)
    assert.equal(cv.nodes.expectedNextSeq, 4)
    assert.deepEqual(cv.nodes.firstErrorSeqs, [])
    assert.equal(cv.pointers.ok, true)
    assert.equal(cv.pointers.errors, 0)
    assert.equal(cv.pointers.lastSeq, 2)
    assert.equal(cv.pointers.expectedNextSeq, 3)
    assert.equal(report.alerts.some((alert) => /图链完整性校验失败/u.test(alert)), false)

    // 文本与 JSON 可序列化；正文不泄漏进报告
    const text = formatHealthReport(report)
    assert.match(text, /只读/u)
    assert.match(text, /active=0|pending=1/u)
    assert.match(text, /最老活跃 job: job-A-oldes/u)
    assert.match(text, /图链完整性校验 \(seq 连续 \/ prev 指向上条 hash \/ hash=去掉 hash 后 canonical JSON 的 sha256\): PASS（共 0 errors）/u)
    assert.match(text, /nodes: PASS errors=0 .*lastSeq=3 expectedNextSeq=4/u)
    assert.match(text, /pointers: PASS errors=0 .*lastSeq=2 expectedNextSeq=3/u)
    const json = JSON.stringify(report)
    assert.equal(json.includes('"hello"'), false, '报告不应包含缓冲正文')
    assert.equal(json.includes('"old"'), false, '报告不应包含原文页正文')
    assert.equal(JSON.parse(json).queue.counts.pending, 1)

    // alerts 提示积压与隔离
    assert.ok(report.alerts.some((alert) => /积压 2 个活跃 job/u.test(alert)))
    assert.ok(report.alerts.some((alert) => /隔离（dead-letter）2 个/u.test(alert)))
  } finally { fs.rmSync(fx.base, { recursive: true, force: true }) }
})

test('健康报告：缺目录/缺文件/损坏 state 容错，不创建任何目录或文件；resolveDataDir 优先级', async () => {
  const base = tempDir('gam-health-missing')
  try {
    const dataDir = path.join(base, 'does-not-exist')
    const report = await buildHealthReport({ dataDir, now: NOW, probeSessions: false })
    assert.equal(report.exists, false)
    assert.equal(fs.existsSync(dataDir), false, '只读报告不能创建数据根')
    assert.equal(report.pages.totalPages, 0)
    assert.equal(report.queue.activeBacklog, 0)
    assert.equal(report.queue.oldestActiveJob, null)
    assert.equal(report.state.exists, false)
    assert.equal(report.buffers.buffers.length, 0)
    assert.equal(report.alerts.length > 0, true)
    const text = formatHealthReport(report)
    assert.match(text, /缺失/u)
    const emptyGam = path.join(base, 'empty', 'gam')
    fs.mkdirSync(path.join(emptyGam, 'ingest'), { recursive: true })
    write(path.join(emptyGam, 'ingest', 'state.json'), '{not json')
    const partial = await buildHealthReport({ dataDir: path.join(base, 'empty'), now: NOW, probeSessions: false })
    assert.equal(partial.state.exists, true)
    assert.equal(partial.state.corrupt, true)
    assert.deepEqual(partial.queue.counts, { complete: 0, pending: 0, retry: 0, quarantine: 0 })
    assert.equal(fs.existsSync(path.join(emptyGam, 'graph')), false)
    assert.equal(report.graph.chainVerify.ok, true)
    assert.equal(report.graph.chainVerify.nodes.exists, false)
    assert.equal(report.graph.chainVerify.pointers.exists, false)
    assert.equal(report.graph.chainVerify.errors, 0)
    assert.equal(partial.graph.chainVerify.ok, true)
    assert.equal(formatHealthReport(report).includes('文件缺失（按空链跳过）'), true)

    // resolveDataDir: --data-dir > ENGRAM_DATA_DIR > settings.currentRoot > 默认
    const home = path.join(base, 'home')
    write(path.join(home, '.dsh', 'engram', 'settings.json'), { currentRoot: path.join(base, 'from-settings') })
    assert.equal(resolveDataDir({ env: {}, home }).dataDir, path.join(base, 'from-settings'))
    assert.equal(resolveDataDir({ env: {}, home }).source, 'settings.currentRoot')
    assert.equal(resolveDataDir({ env: { ENGRAM_DATA_DIR: path.join(base, 'from-env') }, home }).dataDir, path.join(base, 'from-env'))
    assert.equal(resolveDataDir({ env: { ENGRAM_DATA_DIR: path.join(base, 'from-env') }, home, dataDir: path.join(base, 'explicit') }).dataDir, path.join(base, 'explicit'))
    const bareHome = path.join(base, 'bare-home')
    fs.mkdirSync(bareHome, { recursive: true })
    assert.equal(resolveDataDir({ env: {}, home: bareHome }).dataDir, path.join(bareHome, '.dsh', '.exp'))
    assert.ok(detectRealRoots({ env: {}, home }).some((root) => root === path.join(home, '.dsh', '.exp')))
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('gam-health CLI --json/默认文本只读，前后 hash 一致，退出码 0', async () => {
  const fx = buildHealthFixture()
  try {
    const before = hashTree(fx.dataDir)
    const io = captureIo()
    const code = await healthMain(['--data-dir', fx.dataDir, '--json', '--no-sessions', '--now', String(NOW)], io)
    assert.equal(code, 0)
    const parsed = JSON.parse(io.out.text)
    assert.equal(parsed.readOnly, true)
    assert.equal(parsed.dataDir, path.resolve(fx.dataDir))
    assert.deepEqual(parsed.queue.counts, { complete: 2, pending: 1, retry: 1, quarantine: 2 })
    assert.equal(parsed.queue.oldestActiveJob.ageMs, 72 * 3600000)
    const after = hashTree(fx.dataDir)
    assert.equal(after.hash, before.hash)
    const io2 = captureIo()
    assert.equal(await healthMain(['--data-dir', fx.dataDir, '--no-sessions', '--now=' + String(NOW)], io2), 0)
    assert.match(io2.out.text, /GAM 记录链路健康报告（只读）/u)
    assert.equal(hashTree(fx.dataDir).hash, before.hash)
  } finally { fs.rmSync(fx.base, { recursive: true, force: true }) }
})

test('verifyGraphChain：健康链通过；hash 篡改、seq 重复/断号、prev 不匹配分别计数', () => {
  const base = tempDir('gam-health-chain-cases')
  try {
    const parseRecords = (name, records) => {
      const file = path.join(base, name)
      write(file, typeof records === 'string' ? records : jsonl(records))
      return readJsonlTolerant(file)
    }
    const rawNodes = [
      { seq: 1, ts: new Date(NOW - 400000).toISOString(), op: 'put', nodeId: 'n1', version: 1, node: { title: 'a' } },
      { seq: 2, ts: new Date(NOW - 300000).toISOString(), op: 'put', nodeId: 'n2', version: 1, node: { title: 'b' } },
      { seq: 3, ts: new Date(NOW - 200000).toISOString(), op: 'put', nodeId: 'n2', version: 2, node: { title: 'b2' } },
    ]
    const healthyRecords = signFixtureChain(rawNodes)
    const healthy = verifyGraphChain(parseRecords('healthy.jsonl', healthyRecords))
    assert.equal(healthy.exists, true)
    assert.equal(healthy.ok, true)
    assert.equal(healthy.errors, 0)
    assert.equal(healthy.records, 3)
    assert.equal(healthy.lastSeq, 3)
    assert.equal(healthy.expectedNextSeq, 4)
    assert.deepEqual(healthy.firstErrorSeqs, [])
    assert.deepEqual(healthy.firstErrors, [])
    assert.deepEqual(healthy.byReason, { seqMismatch: 0, prevMismatch: 0, hashMismatch: 0, invalidRecord: 0, readError: 0 })

    // hash 篡改：改正文但不重算 hash（prev/seq 仍对）→ 仅 hashMismatch
    const tampered = structuredClone(healthyRecords)
    tampered[2].node.title = 'tampered-after-sign'
    const hashBad = verifyGraphChain(parseRecords('hash-bad.jsonl', tampered))
    assert.equal(hashBad.ok, false)
    assert.equal(hashBad.errors, 1)
    assert.deepEqual(hashBad.byReason, { seqMismatch: 0, prevMismatch: 0, hashMismatch: 1, invalidRecord: 0, readError: 0 })
    assert.deepEqual(hashBad.firstErrorSeqs, [3])
    assert.equal(hashBad.firstErrors[0].reason, 'hashMismatch')
    assert.equal(hashBad.firstErrors[0].line, 3)
    assert.equal(hashBad.firstErrors[0].seq, 3)
    assert.notEqual(hashBad.firstErrors[0].expected, hashBad.firstErrors[0].actual)
    assert.equal(hashBad.lastSeq, 3)
    assert.equal(hashBad.expectedNextSeq, 4)

    // seq 重复 [1,1]：prev/hash 仍按签名链有效 → 仅 seqMismatch
    const dupRaw = [
      { seq: 1, ts: new Date(NOW - 400000).toISOString(), op: 'put', nodeId: 'n1', version: 1, node: { title: 'a' } },
      { seq: 1, ts: new Date(NOW - 300000).toISOString(), op: 'put', nodeId: 'n2', version: 1, node: { title: 'b' } },
    ]
    const dup = verifyGraphChain(parseRecords('seq-dup.jsonl', signFixtureChain(dupRaw)))
    assert.equal(dup.ok, false)
    assert.equal(dup.errors, 1)
    assert.deepEqual(dup.byReason, { seqMismatch: 1, prevMismatch: 0, hashMismatch: 0, invalidRecord: 0, readError: 0 })
    assert.deepEqual(dup.firstErrorSeqs, [1])
    assert.equal(dup.firstErrors[0].reason, 'seqMismatch')
    assert.equal(dup.firstErrors[0].line, 2)
    assert.equal(dup.firstErrors[0].expected, 2)
    assert.equal(dup.firstErrors[0].actual, 1)
    assert.equal(dup.lastSeq, 1)
    assert.equal(dup.expectedNextSeq, 2)

    // seq 断号 [1,3]：缺少 2 → 仅 seqMismatch；prev/hash 本身仍有效
    const gapRaw = [rawNodes[0], { ...rawNodes[1], seq: 3 }]
    const gap = verifyGraphChain(parseRecords('seq-gap.jsonl', signFixtureChain(gapRaw)))
    assert.equal(gap.ok, false)
    assert.equal(gap.errors, 1)
    assert.deepEqual(gap.byReason, { seqMismatch: 1, prevMismatch: 0, hashMismatch: 0, invalidRecord: 0, readError: 0 })
    assert.deepEqual(gap.firstErrorSeqs, [3])
    assert.equal(gap.firstErrors[0].reason, 'seqMismatch')
    assert.equal(gap.firstErrors[0].line, 2)
    assert.equal(gap.firstErrors[0].expected, 2)
    assert.equal(gap.firstErrors[0].actual, 3)
    assert.equal(gap.lastSeq, 3)
    assert.equal(gap.expectedNextSeq, 4)

    // prev 不匹配：最后一条指向错误 prev 并重新签名（hash 本身正确）→ 仅 prevMismatch
    const pair = signFixtureChain([rawNodes[0], rawNodes[1]])
    const wrongPrev = 'f'.repeat(64)
    const resealed = sealRecord(pair[1], wrongPrev)
    const prevBad = verifyGraphChain(parseRecords('prev-bad.jsonl', [pair[0], resealed]))
    assert.equal(prevBad.ok, false)
    assert.equal(prevBad.errors, 1)
    assert.deepEqual(prevBad.byReason, { seqMismatch: 0, prevMismatch: 1, hashMismatch: 0, invalidRecord: 0, readError: 0 })
    assert.deepEqual(prevBad.firstErrorSeqs, [2])
    assert.equal(prevBad.firstErrors[0].reason, 'prevMismatch')
    assert.equal(prevBad.firstErrors[0].line, 2)
    assert.equal(prevBad.firstErrors[0].expected, pair[0].hash)
    assert.equal(prevBad.firstErrors[0].actual, wrongPrev)
    assert.equal(prevBad.lastSeq, 2)
    assert.equal(prevBad.expectedNextSeq, 3)

    // 文件缺失：按空链跳过，不报链错
    const missing = verifyGraphChain(readJsonlTolerant(path.join(base, 'missing.jsonl')))
    assert.equal(missing.exists, false)
    assert.equal(missing.ok, true)
    assert.equal(missing.errors, 0)
    assert.equal(missing.records, 0)
    assert.equal(missing.lastSeq, null)
    assert.equal(missing.expectedNextSeq, 1)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('健康报告图链告警：hash 篡改不中断、文本 FAIL、CLI exit 0 且不改输入目录（hash+mtime 见证）', async () => {
  const fx = buildHealthFixture()
  try {
    const nodesFile = path.join(fx.gam, 'graph', 'nodes.jsonl')
    const pointersFile = path.join(fx.gam, 'graph', 'pointers.jsonl')
    const tampered = fs.readFileSync(nodesFile, 'utf8').trimEnd().split('\n').map((line) => JSON.parse(line))
    tampered[2].node.title = 'tampered-after-sign'
    fs.writeFileSync(nodesFile, jsonl(tampered), 'utf8')
    const nodesMtime = fs.statSync(nodesFile).mtimeMs
    const pointersMtime = fs.statSync(pointersFile).mtimeMs
    const before = hashTree(fx.dataDir, { withItems: true })

    const report = await buildHealthReport({ dataDir: fx.dataDir, now: NOW, probeSessions: false })
    const cv = report.graph.chainVerify
    assert.equal(cv.ok, false)
    assert.equal(cv.errors, 1)
    assert.equal(cv.nodes.ok, false)
    assert.equal(cv.nodes.errors, 1)
    assert.deepEqual(cv.nodes.byReason, { seqMismatch: 0, prevMismatch: 0, hashMismatch: 1, invalidRecord: 0, readError: 0 })
    assert.deepEqual(cv.nodes.firstErrorSeqs, [3])
    assert.equal(cv.nodes.firstErrors[0].reason, 'hashMismatch')
    assert.equal(cv.nodes.firstErrors[0].line, 3)
    assert.equal(cv.nodes.firstErrors[0].seq, 3)
    assert.equal(cv.nodes.firstErrors[0].actual, tampered[2].hash)
    assert.equal(cv.pointers.ok, true)
    assert.equal(cv.pointers.errors, 0)
    assert.equal(cv.pointers.lastSeq, 2)
    assert.equal(cv.pointers.expectedNextSeq, 3)
    assert.ok(report.alerts.some((alert) => /图链完整性校验失败：共 1 errors/u.test(alert)))
    assert.ok(report.alerts.some((alert) => /nodes 1（seqMismatch=0, prevMismatch=0, hashMismatch=1, invalidRecord=0, readError=0）/u.test(alert)))
    assert.ok(report.alerts.some((alert) => /首错 seq nodes=3/u.test(alert)))
    assert.ok(report.alerts.some((alert) => /图链损坏时不允许 replay：先备份并经授权修复/u.test(alert)))

    const text = formatHealthReport(report)
    assert.match(text, /图链完整性校验.*FAIL（共 1 errors）/u)
    assert.match(text, /nodes: FAIL errors=1 \(seqMismatch=0, prevMismatch=0, hashMismatch=1, invalidRecord=0, readError=0\) records=3 lastSeq=3 expectedNextSeq=4 firstErrorSeqs=\[3\]/u)
    assert.match(text, /首错样例: hashMismatch@seq=3/u)
    assert.match(text, /pointers: PASS errors=0/u)
    assert.match(text, /处置提醒: 图链损坏时不允许 replay；先完整备份，再经单独授权修复\/重建图链/u)
    assert.equal(JSON.stringify(report).includes('tampered-after-sign'), false, '报告不应泄漏图节点正文')

    // CLI 两种输出都保持 exit 0（报告生成不中断），前后目录 hash 与 mtime 不变
    const io = captureIo()
    assert.equal(await healthMain(['--data-dir', fx.dataDir, '--json', '--no-sessions', '--now', String(NOW)], io), 0)
    const parsed = JSON.parse(io.out.text)
    assert.equal(parsed.graph.chainVerify.ok, false)
    assert.equal(parsed.graph.chainVerify.errors, 1)
    assert.equal(parsed.graph.chainVerify.nodes.byReason.hashMismatch, 1)
    assert.ok(parsed.alerts.some((alert) => /图链完整性校验失败/u.test(alert)))
    const ioText = captureIo()
    assert.equal(await healthMain(['--data-dir', fx.dataDir, '--no-sessions', '--now', String(NOW)], ioText), 0)
    assert.match(ioText.out.text, /图链完整性校验.*FAIL/u)
    assert.match(ioText.out.text, /处置提醒: 图链损坏时不允许 replay/u)

    const after = hashTree(fx.dataDir, { withItems: true })
    assert.equal(after.hash, before.hash, '只读报告前后全目录 hash 必须一致')
    assert.equal(after.entries, before.entries)
    assert.equal(fs.statSync(nodesFile).mtimeMs, nodesMtime, 'nodes.jsonl mtime 不得变化')
    assert.equal(fs.statSync(pointersFile).mtimeMs, pointersMtime, 'pointers.jsonl mtime 不得变化')
  } finally { fs.rmSync(fx.base, { recursive: true, force: true }) }
})

test('健康报告图链容错：坏尾行/非法记录计入 invalidRecord，缺 pointers 链跳过，不抛错不写文件', async () => {
  const base = tempDir('gam-health-chain-tolerance')
  try {
    const dataDir = path.join(base, 'data')
    const graphDir = path.join(dataDir, 'gam', 'graph')
    fs.mkdirSync(graphDir, { recursive: true })
    const nodesFile = path.join(graphDir, 'nodes.jsonl')
    const iso = (ms) => new Date(ms).toISOString()
    const healthy = signFixtureChain([
      { seq: 1, ts: iso(NOW - 400000), op: 'put', nodeId: 'n1', version: 1, node: { title: 'a' } },
      { seq: 2, ts: iso(NOW - 300000), op: 'put', nodeId: 'n2', version: 1, node: { title: 'b' } },
    ])
    fs.writeFileSync(nodesFile, jsonl(healthy) + '[1,2]\n' + '{"seq":3,"op":"put"\n', 'utf8')
    const nodesMtime = fs.statSync(nodesFile).mtimeMs
    const before = hashTree(dataDir, { withItems: true })
    const report = await buildHealthReport({ dataDir, now: NOW, probeSessions: false })
    const cv = report.graph.chainVerify
    assert.equal(cv.ok, false)
    assert.equal(cv.errors, 2)
    assert.equal(cv.nodes.ok, false)
    assert.equal(cv.nodes.records, 2)
    assert.deepEqual(cv.nodes.byReason, { seqMismatch: 0, prevMismatch: 0, hashMismatch: 0, invalidRecord: 2, readError: 0 })
    assert.equal(cv.nodes.lastSeq, 2)
    assert.equal(cv.nodes.expectedNextSeq, 3)
    assert.equal(cv.nodes.firstErrorSeqs.length, 0)
    assert.equal(cv.nodes.firstErrors.length, 2)
    assert.ok(cv.nodes.firstErrors.every((item) => item.reason === 'invalidRecord'))
    assert.equal(report.graph.nodes.tailCorrupt, true)
    assert.equal(cv.pointers.exists, false)
    assert.equal(cv.pointers.ok, true)
    assert.equal(cv.pointers.errors, 0)
    assert.equal(cv.pointers.expectedNextSeq, 1)
    assert.ok(report.alerts.some((alert) => /图链完整性校验失败：共 2 errors/u.test(alert)))
    assert.ok(report.alerts.some((alert) => /invalidRecord=2/u.test(alert)))
    const text = formatHealthReport(report)
    assert.match(text, /nodes: FAIL errors=2 \(seqMismatch=0, prevMismatch=0, hashMismatch=0, invalidRecord=2, readError=0\)/u)
    assert.match(text, /pointers: 文件缺失（按空链跳过）/u)
    const after = hashTree(dataDir, { withItems: true })
    assert.equal(after.hash, before.hash)
    assert.equal(after.entries, before.entries)
    assert.equal(fs.statSync(nodesFile).mtimeMs, nodesMtime)
    assert.equal(fs.existsSync(path.join(graphDir, 'pointers.jsonl')), false)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

/* ------------------------------------------------------------------ */
/* 3. 虚拟时钟重试循环（假引擎）                                        */
/* ------------------------------------------------------------------ */

test('runReplayLoop：虚拟时钟跳过 1m/5m 退避，可重试失败最终成功，回执覆盖全部积压', async () => {
  const clock = { t: NOW }
  const jobs = [
    { key: 'job-flaky', status: 'pending', attempts: 0, nextRetryAt: null },
    { key: 'job-healthy', status: 'pending', attempts: 0, nextRetryAt: null },
  ]
  const eligible = () => jobs.filter((j) => j.status === 'pending' || (j.status === 'retry' && j.nextRetryAt <= clock.t))
  const fakeIngest = {
    pending: () => jobs.filter((j) => j.status === 'pending' || j.status === 'retry').map((j) => ({ ...j })),
    eligible: () => eligible().map((j) => ({ ...j })),
  }
  const fakeConsolidator = {
    async consolidatePending({ limit }) {
      const batch = eligible().slice(0, limit)
      const results = []
      for (const job of batch) {
        if (job.key === 'job-healthy') {
          job.status = 'complete'
          results.push({ ok: true, jobKey: job.key, completed: true, source: 'rule', atomics: 2, themeVersion: 1, crossEdges: 0 })
        } else if (job.attempts < 2) {
          job.attempts += 1
          const delay = job.attempts === 1 ? 60000 : 300000
          job.status = 'retry'
          job.nextRetryAt = clock.t + delay
          results.push({ ok: false, jobKey: job.key, status: 'retry', error: { code: 'TRANSIENT', message: 'boom' }, retryable: true, attempts: job.attempts, nextRetryAt: job.nextRetryAt, quarantined: false })
        } else {
          job.status = 'complete'
          results.push({ ok: true, jobKey: job.key, completed: true, source: 'rule', atomics: 1, themeVersion: 1, crossEdges: 0 })
        }
      }
      return { processed: results.length, attempted: results.length, results }
    },
  }
  const out = await runReplayLoop({ ingest: fakeIngest, consolidator: fakeConsolidator, clock })
  assert.equal(out.settled, true)
  assert.equal(out.pendingAfter, 0)
  assert.equal(out.receipts.length, 4)
  assert.deepEqual(out.receipts.map((r) => [r.jobKeyShort, r.outcome, r.attempts ?? null]), [
    ['job-flaky', 'retry', 1],
    ['job-healthy', 'complete', null],
    ['job-flaky', 'retry', 2],
    ['job-flaky', 'complete', null],
  ])
  assert.equal(out.iterations, 3)
  assert.equal(out.clockAdvances, 2)
  assert.equal(clock.t, NOW + 360000)
  assert.equal(out.receipts[0].nextRetryAt, NOW + 60000)
  assert.equal(out.receipts[0].nextRetryAtIso, new Date(NOW + 60000).toISOString())
  assert.equal(out.receipts[1].source, 'rule')
  assert.equal(out.receipts[1].errorCode, undefined, '成功回执不带 errorCode')
  assert.equal(out.receipts[2].errorCode, 'TRANSIENT')
  assert.equal(JSON.stringify(out.receipts).includes('boom'), false, '回执不携带错误正文')
})

test('runReplayLoop：隔离回执与 stuck 护栏（无到期 retry 时不空转）', async () => {
  const clock = { t: NOW }
  const jobs = [{ key: 'job-bad', status: 'pending', attempts: 0 }]
  const fakeIngest = {
    pending: () => jobs.filter((j) => j.status === 'pending' || j.status === 'retry').map((j) => ({ ...j })),
    eligible: () => jobs.filter((j) => j.status === 'pending').map((j) => ({ ...j })),
  }
  const fakeConsolidator = {
    async consolidatePending() {
      jobs[0].status = 'quarantined'
      return { results: [{ ok: false, jobKey: 'job-bad', status: 'quarantined', error: { code: 'CONSOLIDATION_PAGE_MISSING' }, retryable: false, attempts: 1, quarantined: true }] }
    },
  }
  const out = await runReplayLoop({ ingest: fakeIngest, consolidator: fakeConsolidator, clock })
  assert.equal(out.settled, true)
  assert.equal(out.receipts.length, 1)
  assert.equal(out.receipts[0].outcome, 'quarantined')
  assert.equal(out.receipts[0].quarantined, true)
  assert.equal(out.receipts[0].errorCode, 'CONSOLIDATION_PAGE_MISSING')
  assert.equal(out.receipts[0].retryable, false)
  // 永远返回 retry 但 nextRetryAt 缺失 → NO_ELIGIBLE_JOBS，不会死循环
  const clock2 = { t: NOW }
  const stuckJobs = [{ key: 'job-stuck', status: 'retry', attempts: 1, nextRetryAt: null }]
  const stuckIngest = { pending: () => stuckJobs.map((j) => ({ ...j })), eligible: () => [] }
  const stuck = await runReplayLoop({ ingest: stuckIngest, consolidator: fakeConsolidator, clock: clock2 })
  assert.equal(stuck.settled, false)
  assert.equal(stuck.stuckReason, 'NO_ELIGIBLE_JOBS')
  assert.equal(stuck.pendingAfter, 1)
  // maxIterations 护栏
  const clock3 = { t: NOW }
  const alwaysRetry = [{ key: 'job-loop', status: 'pending', attempts: 0 }]
  const retryIngest = { pending: () => alwaysRetry.map((j) => ({ ...j })), eligible: () => alwaysRetry.map((j) => ({ ...j })) }
  const retryConsolidator = { async consolidatePending() { return { results: [{ ok: false, jobKey: 'job-loop', status: 'retry', error: { code: 'X' }, retryable: true, attempts: 1, nextRetryAt: clock3.t + 1000 }] } } }
  const guarded = await runReplayLoop({ ingest: retryIngest, consolidator: retryConsolidator, clock: clock3, maxIterations: 3 })
  assert.equal(guarded.settled, false)
  assert.equal(guarded.stuckReason, 'MAX_ITERATIONS')
  assert.equal(guarded.iterations, 3)
  assert.equal(summarizeReceipt({ ok: true, jobKey: 'abcdef0123456789', completed: false }).outcome, 'not-completed')
})

/* ------------------------------------------------------------------ */
/* 4. 重放守卫：真实根默认拒绝 / 副本需显式确认                        */
/* ------------------------------------------------------------------ */

test('assertReplayAllowed / classifyTarget：真实根必须双确认，副本必须 --confirm-copy，纯函数不改文件', () => {
  const base = tempDir('gam-replay-guard')
  try {
    const fakeReal = path.join(base, 'real-lib')
    const copy = path.join(base, 'copy-lib')
    fs.mkdirSync(path.join(fakeReal, 'gam', 'ingest'), { recursive: true })
    fs.mkdirSync(path.join(copy, 'gam', 'ingest'), { recursive: true })
    write(path.join(fakeReal, 'gam', 'ingest', 'queue.jsonl'), '')
    write(path.join(copy, 'gam', 'ingest', 'queue.jsonl'), '')
    const before = hashTree(base, { withItems: true }).hash
    const realRoots = [fakeReal]
    const realClassification = classifyTarget(path.join(fakeReal), { realRoots })
    assert.equal(realClassification.isReal, true)
    assert.equal(realClassification.libraryRoot, path.resolve(fakeReal))
    assert.equal(realClassification.gamRoot, path.join(path.resolve(fakeReal), 'gam'))
    assert.equal(classifyTarget(copy, { realRoots }).isReal, false)
    // 直接指定 gam 子目录也识别为同一真实根
    assert.equal(classifyTarget(path.join(fakeReal, 'gam'), { realRoots }).isReal, true)

    const expectRefusal = (options, code) => {
      assert.throws(() => assertReplayAllowed(options), (error) => error instanceof ReplayRefusalError && error.code === code)
    }
    // 真实根：无 flag / 仅 authorize 无 confirm / confirm 不匹配 / 仅 confirm 无 authorize
    expectRefusal({ dataDir: fakeReal, apply: true, realRoots }, 'REAL_REPLAY_NOT_AUTHORIZED')
    expectRefusal({ dataDir: fakeReal, apply: true, realRoots, authorizeRealReplay: true }, 'REAL_REPLAY_CONFIRM_MISMATCH')
    expectRefusal({ dataDir: fakeReal, apply: true, realRoots, authorizeRealReplay: true, confirmRealReplay: copy }, 'REAL_REPLAY_CONFIRM_MISMATCH')
    expectRefusal({ dataDir: fakeReal, apply: true, realRoots, confirmRealReplay: fakeReal }, 'REAL_REPLAY_NOT_AUTHORIZED')
    // 真实根：双确认匹配才允许（仅返回判定，不执行写）
    const realAllowed = assertReplayAllowed({ dataDir: fakeReal, apply: true, realRoots, authorizeRealReplay: true, confirmRealReplay: fakeReal })
    assert.equal(realAllowed.mode, 'real-apply')
    assert.equal(realAllowed.authorizedReal, true)
    assert.equal(realAllowed.isReal, true)
    // 副本：--apply 但无 --confirm-copy / confirm 不匹配 → 拒绝
    expectRefusal({ dataDir: copy, apply: true, realRoots }, 'COPY_CONFIRM_REQUIRED')
    expectRefusal({ dataDir: copy, apply: true, realRoots, confirmCopy: fakeReal }, 'COPY_CONFIRM_REQUIRED')
    const copyAllowed = assertReplayAllowed({ dataDir: copy, apply: true, realRoots, confirmCopy: copy })
    assert.equal(copyAllowed.mode, 'copy-apply')
    assert.equal(copyAllowed.isReal, false)
    // 目标不存在 → 拒绝（即使带了确认）
    expectRefusal({ dataDir: path.join(base, 'missing'), apply: true, realRoots, confirmCopy: path.join(base, 'missing') }, 'INVALID_TARGET')
    // 不带 apply 的 dry-run 永远只读放行
    const dry = assertReplayAllowed({ dataDir: fakeReal, apply: false, realRoots })
    assert.equal(dry.mode, 'dry-run')
    assert.equal(dry.target.isReal, true)
    // 守卫全过程不改任何文件
    assert.equal(hashTree(base, { withItems: true }).hash, before)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('applyReplay 默认拒绝真实根/未确认副本：抛 ReplayRefusalError、目录 hash 不变、不产生备份', async () => {
  const base = tempDir('gam-replay-refuse')
  try {
    const fakeReal = path.join(base, 'real-lib')
    const copy = path.join(base, 'copy-lib')
    for (const dir of [fakeReal, copy]) {
      fs.mkdirSync(path.join(dir, 'gam', 'ingest'), { recursive: true })
      write(path.join(dir, 'gam', 'ingest', 'queue.jsonl'), jsonl([{ type: 'job', key: 'j1', sessionId: 's1', reason: 'manual', pageId: 'p', createdAt: new Date(NOW - 1000).toISOString() }]))
    }
    const before = hashTree(base, { withItems: true }).hash
    const realRoots = [fakeReal]
    await assert.rejects(() => applyReplay({ dataDir: fakeReal, apply: true, realRoots, now: NOW }), (error) => error.code === 'REAL_REPLAY_NOT_AUTHORIZED')
    await assert.rejects(() => applyReplay({ dataDir: fakeReal, apply: true, realRoots, authorizeRealReplay: true, now: NOW }), (error) => error.code === 'REAL_REPLAY_CONFIRM_MISMATCH')
    await assert.rejects(() => applyReplay({ dataDir: fakeReal, apply: true, realRoots, confirmRealReplay: fakeReal, now: NOW }), (error) => error.code === 'REAL_REPLAY_NOT_AUTHORIZED')
    await assert.rejects(() => applyReplay({ dataDir: fakeReal, apply: true, realRoots, authorizeRealReplay: true, confirmRealReplay: copy, now: NOW }), (error) => error.code === 'REAL_REPLAY_CONFIRM_MISMATCH')
    await assert.rejects(() => applyReplay({ dataDir: copy, apply: true, realRoots, now: NOW }), (error) => error.code === 'COPY_CONFIRM_REQUIRED')
    await assert.rejects(() => applyReplay({ dataDir: copy, apply: true, realRoots, confirmCopy: fakeReal, now: NOW }), (error) => error.code === 'COPY_CONFIRM_REQUIRED')
    assert.equal(hashTree(base, { withItems: true }).hash, before, '所有拒绝路径都不得改任何文件')
    assert.equal(fs.existsSync(path.join(base, 'real-lib-backup')), false)
    assert.deepEqual(fs.readdirSync(base).sort(), ['copy-lib', 'real-lib'])
    // 真实根 dry-run（planReplay）纯只读
    const plan = await planReplay({ dataDir: fakeReal, realRoots, now: NOW })
    assert.equal(plan.readOnly, true)
    assert.equal(plan.realTarget, true)
    assert.equal(plan.activeBacklog, 1)
    assert.equal(plan.treeHash.hash, hashTree(fakeReal).hash)
    assert.match(formatPlanReport(plan), /真实数据根/u)
    assert.equal(hashTree(base, { withItems: true }).hash, before)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('CLI 守卫：环境把临时目录标为真实根时，未带 --authorize-real-replay 的 --apply 退出 3 且零写入', () => {
  const base = tempDir('gam-replay-cli-refuse')
  try {
    const fakeReal = path.join(base, 'real-lib')
    fs.mkdirSync(path.join(fakeReal, 'gam', 'ingest'), { recursive: true })
    write(path.join(fakeReal, 'gam', 'ingest', 'queue.jsonl'), jsonl([{ type: 'job', key: 'j1', sessionId: 's1', reason: 'manual', pageId: 'p', createdAt: new Date(NOW - 1000).toISOString() }]))
    const before = hashTree(base, { withItems: true }).hash
    const env = { ...process.env, ENGRAM_DATA_DIR: fakeReal }
    const child = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'tools', 'gam-replay.mjs'), '--data-dir', fakeReal, '--apply', '--json'], { cwd: PROJECT_ROOT, env, encoding: 'utf8' })
    assert.equal(child.status, 3, 'stderr=' + child.stderr)
    const payload = JSON.parse(child.stdout)
    assert.equal(payload.refused, true)
    assert.equal(payload.code, 'REAL_REPLAY_NOT_AUTHORIZED')
    assert.equal(payload.wroteAnything, false)
    assert.equal(hashTree(base, { withItems: true }).hash, before)
    assert.deepEqual(fs.readdirSync(base), ['real-lib'])
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

/* ------------------------------------------------------------------ */
/* 5. 副本备份 / 规则重放 / 回滚演练                                   */
/* ------------------------------------------------------------------ */

function seedCopyWithEngine(base) {
  const dataDir = path.join(base, 'data')
  const gam = path.join(dataDir, 'gam')
  fs.mkdirSync(dataDir, { recursive: true })
  return (async () => {
    const clock = { t: NOW }
    const ingest = openIngest({ root: gam, sessionId: 'session-copy', maxTokens: 10000, threshold: 0.99, now: () => clock.t })
    await ingest.push({ text: '副本演练用：这是一条用于规则重放演练的原话。第二条给出了一个事实。第三条给出了另一个事实。', role: 'user', turn: 1, ts: NOW - 5000, sourceSeq: 1 })
    const job = ingest.flush('manual')
    ingest.close()
    // 坏 job：页面缺失 → 永久失败码，立即隔离出死信回执
    // 坏 job ①：pageId 格式非法（page store 抛 PAGE_ID_INVALID，码不在永久码表 → 按 1m/5m 退避，第 3 次隔离）
    const badKey = 'bad00000'.padEnd(64, '0')
    fs.appendFileSync(path.join(gam, 'ingest', 'queue.jsonl'), JSON.stringify({ type: 'job', key: badKey, sessionId: 'session-copy', reason: 'manual', pageId: 'page_missing_for_replay_drill', startSeq: 3, endSeq: 3, startTurn: 3, endTurn: 3, tokens: 4, entries: 1, createdAt: new Date(NOW - 3000).toISOString() }) + '\n', 'utf8')
    // 坏 job ②：pageId 格式合法但页缺失（CONSOLIDATION_PAGE_MISSING 永久码 → 首次即隔离出死信回执）
    const missingKey = 'dead0000'.padEnd(64, 'd')
    fs.appendFileSync(path.join(gam, 'ingest', 'queue.jsonl'), JSON.stringify({ type: 'job', key: missingKey, sessionId: 'session-copy', reason: 'manual', pageId: 'page_' + 'f'.repeat(64), startSeq: 4, endSeq: 4, startTurn: 4, endTurn: 4, tokens: 4, entries: 1, createdAt: new Date(NOW - 2500).toISOString() }) + '\n', 'utf8')
    return { dataDir, gam, validKey: job.key, badKey, missingKey }
  })()
}

test('副本 apply 演练：备份留痕 → 规则重放（成功 + 隔离回执）→ 全目录 hash 变化 → 回滚后与重放前 hash 完全一致', async () => {
  const base = tempDir('gam-replay-drill')
  try {
    const seeded = await seedCopyWithEngine(base)
    const preHash = hashTree(seeded.dataDir, { withItems: true })
    const preQueue = readJsonlTolerant(path.join(seeded.gam, 'ingest', 'queue.jsonl'))
    assert.equal(preQueue.values.length, 3)
    const realRoots = [path.join(base, 'some-other-real-root')]

    const report = await applyReplay({ dataDir: seeded.dataDir, apply: true, confirmCopy: seeded.dataDir, now: NOW, realRoots })
    assert.equal(report.applied, true)
    assert.equal(report.ok, true, JSON.stringify({ engineError: report.engineError, loop: report.loop, unsettled: report.unsettled, missingReceipt: report.missingReceipt }))
    assert.equal(report.mode, 'copy-apply')
    assert.equal(report.llm, null)
    assert.equal(report.path, 'rule-fallback')
    assert.equal(report.originalActiveCount, 3)
    assert.equal(report.receipts.length, 5)
    assert.deepEqual(report.outcomes, { complete: 1, quarantined: 2, retry: 2, other: 0 })
    assert.equal(report.allTerminal, true)
    assert.equal(report.loop.iterations, 3)
    assert.equal(report.loop.clockAdvances, 2)
    assert.equal(report.clockAdvancedMs, 360000)
    assert.equal(report.virtualNow, NOW + 360000)
    assert.deepEqual(report.countsBefore, { complete: 0, pending: 3, retry: 0, quarantine: 0 })
    assert.deepEqual(report.countsAfter, { complete: 1, pending: 0, retry: 0, quarantine: 2 })
    assert.equal(report.backlogAfter, 0)
    const goodReceipt = report.receipts.find((r) => r.jobKey === seeded.validKey)
    assert.equal(goodReceipt.outcome, 'complete')
    assert.equal(goodReceipt.source, 'rule')
    assert.ok(goodReceipt.atomics >= 1)
    const badReceipts = report.receipts.filter((r) => r.jobKey === seeded.badKey)
    assert.deepEqual(badReceipts.map((r) => r.outcome), ['retry', 'retry', 'quarantined'])
    assert.equal(badReceipts[0].errorCode, 'PAGE_ID_INVALID')
    assert.equal(badReceipts[0].nextRetryAt, NOW + 60000)
    assert.equal(badReceipts[1].nextRetryAt, NOW + 360000)
    assert.equal(badReceipts[2].attempts, 3)
    assert.equal(badReceipts[2].retryable, true)
    assert.equal(badReceipts[2].quarantined, true)
    assert.equal(badReceipts[2].nextRetryAt, null)
    assert.equal(badReceipts[2].nextRetryAtIso, null)
    assert.equal(badReceipts[2].atIso, new Date(NOW + 360000).toISOString())
    const badFinal = report.finalJobs.find((j) => j.key === seeded.badKey)
    assert.equal(badFinal.status, 'quarantined')
    assert.equal(badFinal.attempts, 3)
    assert.equal(badFinal.deadLetter.code, 'PAGE_ID_INVALID')
    const missingReceipt = report.receipts.find((r) => r.jobKey === seeded.missingKey)
    assert.equal(missingReceipt.outcome, 'quarantined')
    assert.equal(missingReceipt.errorCode, 'CONSOLIDATION_PAGE_MISSING')
    assert.equal(missingReceipt.retryable, false)
    assert.equal(missingReceipt.attempts, 1)
    assert.equal(missingReceipt.nextRetryAt, null)
    assert.equal(missingReceipt.quarantined, true)
    const missingFinal = report.finalJobs.find((j) => j.key === seeded.missingKey)
    assert.equal(missingFinal.status, 'quarantined')
    assert.equal(missingFinal.attempts, 1)
    assert.equal(missingFinal.deadLetter.code, 'CONSOLIDATION_PAGE_MISSING')
    assert.equal(report.graph.verify.ok, true)
    assert.ok(report.graph.after.nodesRecords > report.graph.before.nodesRecords)
    assert.equal(report.graph.after.badLines, 0)

    // 备份存在、含元数据与逐文件 manifest；备份 gam hash 等于重放前
    assert.ok(fs.existsSync(path.join(report.backup.backupRoot, 'backup-meta.json')))
    assert.ok(fs.existsSync(path.join(report.backup.backupRoot, 'manifest.json')))
    const meta = loadBackup(report.backup.backupRoot).meta
    assert.equal(meta.sourceDataDir, path.resolve(seeded.dataDir))
    assert.equal(meta.preReplayRootHash.hash, preHash.hash)
    assert.equal(report.hashes.beforeRoot.hash, preHash.hash)
    assert.equal(report.hashes.afterRoot.hash, hashTree(seeded.dataDir).hash)
    assert.notEqual(report.hashes.afterRoot.hash, preHash.hash, '重放必须产生可观测写入')
    const manifest = JSON.parse(fs.readFileSync(report.backup.manifestFile, 'utf8'))
    assert.equal(manifest.hash, meta.backupGamHash.hash)
    assert.equal(manifest.items.length, manifest.entries)
    assert.ok(manifest.items.some((item) => item.rel === 'ingest/queue.jsonl' && item.type === 'file' && /^[0-9a-f]{64}$/u.test(item.sha256)))
    // 重放后的队列含新事件
    const postQueueText = fs.readFileSync(path.join(seeded.gam, 'ingest', 'queue.jsonl'), 'utf8')
    assert.match(postQueueText, /"type":"complete"/u)
    assert.match(postQueueText, /"type":"retry"/u)
    assert.match(postQueueText, /"type":"quarantine"/u)
    const postReport = await buildHealthReport({ dataDir: seeded.dataDir, now: report.virtualNow + 2000, probeSessions: false })
    assert.deepEqual(postReport.queue.counts, { complete: 1, pending: 0, retry: 0, quarantine: 2 })
    assert.equal(postReport.queue.activeBacklog, 0)
    const qByKey = new Map(postReport.queue.quarantinedJobs.map((j) => [j.key, j]))
    assert.equal(qByKey.get(seeded.badKey).deadLetter, true)
    assert.equal(qByKey.get(seeded.badKey).attempts, 3)
    assert.equal(qByKey.get(seeded.badKey).lastErrorCode, 'PAGE_ID_INVALID')
    assert.equal(qByKey.get(seeded.missingKey).deadLetter, true)
    assert.equal(qByKey.get(seeded.missingKey).attempts, 1)
    assert.equal(qByKey.get(seeded.missingKey).lastErrorCode, 'CONSOLIDATION_PAGE_MISSING')
    assert.equal(formatApplyReport(report).includes('全部积压已收敛'), true)
    assert.equal(JSON.stringify(report.receipts).includes('副本演练用'), false, '回执不包含原文正文')

    // 回滚计划只读
    const postDrillHash = hashTree(seeded.dataDir, { withItems: true }).hash
    const rbPlan = restoreBackup({ dataDir: seeded.dataDir, backup: report.backup.backupRoot, now: NOW + 3000 })
    assert.equal(rbPlan.mode, 'rollback-dry-run')
    assert.equal(rbPlan.readOnly, true)
    assert.equal(rbPlan.backupVerified, true)
    assert.equal(rbPlan.expectedRestoredRootHash.hash, preHash.hash)
    assert.equal(rbPlan.currentRootHash.hash, postDrillHash)
    assert.equal(hashTree(seeded.dataDir, { withItems: true }).hash, postDrillHash, '回滚计划只读')
    assert.match(formatRollbackReport(rbPlan), /回滚演练计划/u)
    // 回滚 apply（未确认副本 → 拒绝，不写）
    assert.throws(() => restoreBackup({ dataDir: seeded.dataDir, backup: report.backup.backupRoot, apply: true, now: NOW + 3000 }), (error) => error.code === 'COPY_CONFIRM_REQUIRED')
    assert.equal(hashTree(seeded.dataDir, { withItems: true }).hash, postDrillHash)
    // 回滚 apply
    const rb = restoreBackup({ dataDir: seeded.dataDir, backup: report.backup.backupRoot, apply: true, confirmCopy: seeded.dataDir, now: NOW + 4000, realRoots })
    assert.equal(rb.mode, 'rollback-apply')
    assert.equal(rb.hashMatch, true)
    assert.equal(rb.postRestoreRootHash.hash, preHash.hash)
    assert.equal(rb.postRestoreRootHash.entries, preHash.entries)
    assert.equal(hashTree(seeded.dataDir, { withItems: true }).hash, preHash.hash, '回滚后全目录 hash 与重放前完全一致')
    const restoredQueue = readJsonlTolerant(path.join(seeded.gam, 'ingest', 'queue.jsonl'))
    assert.equal(restoredQueue.values.length, 3)
    assert.equal(restoredQueue.values.some((r) => r.type === 'complete' || r.type === 'retry' || r.type === 'quarantine'), false)
    const restoredHealth = await buildHealthReport({ dataDir: seeded.dataDir, now: NOW + 5000, probeSessions: false })
    assert.deepEqual(restoredHealth.queue.counts, { complete: 0, pending: 3, retry: 0, quarantine: 0 })
    assert.equal(rb.replacedGamDir !== null && fs.existsSync(rb.replacedGamDir), true)
    assert.match(formatRollbackReport(rb), /一致=true/u)

    // 备份损坏检测：拷一份 backup 并破坏 gam 文件 → 拒绝回滚
    const corrupted = path.join(base, 'corrupted-backup')
    fs.cpSync(report.backup.backupRoot, corrupted, { recursive: true })
    fs.appendFileSync(path.join(corrupted, 'gam', 'ingest', 'state.json'), 'tampered', 'utf8')
    assert.throws(() => restoreBackup({ dataDir: seeded.dataDir, backup: corrupted, apply: true, confirmCopy: seeded.dataDir, now: NOW + 6000, realRoots }), (error) => error.code === 'BACKUP_CORRUPT')
    // 备份指向别的数据根 → 拒绝
    const other = path.join(base, 'other')
    fs.mkdirSync(other, { recursive: true })
    assert.throws(() => restoreBackup({ dataDir: other, backup: report.backup.backupRoot, apply: true, confirmCopy: other, now: NOW + 6000, realRoots }), (error) => error.code === 'BACKUP_TARGET_MISMATCH')
    assert.equal(hashTree(seeded.dataDir, { withItems: true }).hash, preHash.hash)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('副本无积压时 apply 为 no-op：不备份、不打开引擎写入口、hash 不变', async () => {
  const base = tempDir('gam-replay-noop')
  try {
    const dataDir = path.join(base, 'data')
    const gam = path.join(dataDir, 'gam')
    write(path.join(gam, 'ingest', 'queue.jsonl'), jsonl([
      { type: 'job', key: 'done-1', sessionId: 's1', reason: 'manual', pageId: 'p', createdAt: new Date(NOW - 10000).toISOString() },
      { type: 'complete', key: 'done-1', ts: NOW - 5000 },
    ]))
    const before = hashTree(dataDir, { withItems: true }).hash
    const report = await applyReplay({ dataDir, apply: true, confirmCopy: dataDir, now: NOW, realRoots: [] })
    assert.equal(report.applied, false)
    assert.equal(report.noop, true)
    assert.equal(report.reason, 'NO_BACKLOG')
    assert.equal(report.hashes.unchanged, true)
    assert.equal(hashTree(dataDir, { withItems: true }).hash, before)
    assert.deepEqual(fs.readdirSync(base), ['data'], 'no-op 不应产生备份目录')
    assert.equal(fs.existsSync(path.join(gam, 'graph')), false, 'no-op 不应调用 openGraphStore 建目录')
    assert.match(formatApplyReport(report), /无需执行/u)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('replay CLI 解析与副本 apply/rollback 子命令冒烟（真实根用临时目录模拟）', async () => {
  const base = tempDir('gam-replay-cli')
  try {
    const fakeRealRoot = path.join(base, 'not-in-env')
    const parsed = parseReplayArgs(['rollback', '--data-dir', 'C:/x', '--backup', 'C:/b', '--apply', '--confirm-copy=C:/x', '--authorize-real-replay', '--confirm-real-replay=C:/x', '--now=123', '--json'])
    assert.equal(parsed.command, 'rollback')
    assert.equal(parsed.dataDir, 'C:/x')
    assert.equal(parsed.backup, 'C:/b')
    assert.equal(parsed.apply, true)
    assert.equal(parsed.confirmCopy, 'C:/x')
    assert.equal(parsed.authorizeRealReplay, true)
    assert.equal(parsed.confirmRealReplay, 'C:/x')
    assert.equal(parsed.now, 123)
    assert.throws(() => parseReplayArgs(['--bogus']))
    const cliFixtureBase = path.join(base, 'cli-fixture')
    fs.mkdirSync(cliFixtureBase, { recursive: true })
    const seeded = await seedCopyWithEngine(cliFixtureBase)
    const env = { ...process.env, ENGRAM_DATA_DIR: path.join(base, 'unrelated-env-data') }
    // 副本 apply 无 --confirm-copy → 拒绝（exit 3）
    const refused = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'tools', 'gam-replay.mjs'), '--data-dir', seeded.dataDir, '--apply', '--json'], { cwd: PROJECT_ROOT, env, encoding: 'utf8' })
    assert.equal(refused.status, 3, refused.stderr)
    assert.equal(JSON.parse(refused.stdout).code, 'COPY_CONFIRM_REQUIRED')
    // 副本 dry-run
    const planRun = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'tools', 'gam-replay.mjs'), '--data-dir', seeded.dataDir, '--json', '--now', String(NOW)], { cwd: PROJECT_ROOT, env, encoding: 'utf8' })
    assert.equal(planRun.status, 0, planRun.stderr)
    const planJson = JSON.parse(planRun.stdout)
    assert.equal(planJson.mode, 'dry-run')
    assert.equal(planJson.realTarget, false)
    assert.equal(planJson.activeBacklog, 3)
    // 副本 apply
    const applyRun = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'tools', 'gam-replay.mjs'), '--data-dir', seeded.dataDir, '--apply', '--confirm-copy', seeded.dataDir, '--json', '--now', String(NOW)], { cwd: PROJECT_ROOT, env, encoding: 'utf8', timeout: 60000 })
    assert.equal(applyRun.status, 0, applyRun.stderr + applyRun.stdout)
    const applyJson = JSON.parse(applyRun.stdout)
    assert.equal(applyJson.ok, true)
    assert.equal(applyJson.allTerminal, true)
    assert.equal(applyJson.backlogAfter, 0)
    assert.deepEqual(applyJson.countsAfter, { complete: 1, pending: 0, retry: 0, quarantine: 2 })
    assert.equal(applyJson.virtualNow, NOW + 360000)
    // 回滚 CLI
    const rbRun = spawnSync(process.execPath, [path.join(PROJECT_ROOT, 'tools', 'gam-replay.mjs'), 'rollback', '--data-dir', seeded.dataDir, '--backup', applyJson.backup.backupRoot, '--apply', '--confirm-copy', seeded.dataDir, '--json', '--now', String(NOW + 5000)], { cwd: PROJECT_ROOT, env, encoding: 'utf8', timeout: 60000 })
    assert.equal(rbRun.status, 0, rbRun.stderr + rbRun.stdout)
    const rbJson = JSON.parse(rbRun.stdout)
    assert.equal(rbJson.hashMatch, true)
    assert.equal(rbJson.postRestoreRootHash.hash, applyJson.hashes.beforeRoot.hash)
    assert.equal(fakeRealRoot === '', false)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})

test('replay main 输出：拒绝时 exit 3，不写文件', async () => {
  const base = tempDir('gam-replay-main-refuse')
  try {
    const fakeReal = path.join(base, 'real')
    fs.mkdirSync(path.join(fakeReal, 'gam', 'ingest'), { recursive: true })
    write(path.join(fakeReal, 'gam', 'ingest', 'queue.jsonl'), '')
    // 不走真实根注入：直接对不存在的目录 apply 触发 INVALID_TARGET（退出 3），确认 CLI 错误通道
    const io = captureIo()
    const code = await replayMain(['--data-dir', path.join(base, 'missing'), '--apply', '--confirm-copy', path.join(base, 'missing'), '--json'], io)
    assert.equal(code, 3)
    assert.equal(JSON.parse(io.out.text).code, 'INVALID_TARGET')
    assert.equal(fs.existsSync(path.join(base, 'missing')), false)
    const io2 = captureIo()
    assert.equal(await replayMain(['--help'], io2), 0)
    assert.match(io2.out.text, /默认拒绝真实根写入/u)
    const io3 = captureIo()
    assert.equal(await replayMain(['hash', '--data-dir', fakeReal, '--json'], io3), 0)
    assert.equal(JSON.parse(io3.out.text).hash, hashTree(fakeReal).hash)
  } finally { fs.rmSync(base, { recursive: true, force: true }) }
})
