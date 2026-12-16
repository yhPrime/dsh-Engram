/**
 * GAM 图链修复 / 隔离重放前准备（0.60.x 运维工具）。
 *
 * 安全模型：
 *  - 默认纯只读计划，不加锁、不建目录、不写任何文件。
 *  - --apply 时必须确认目标：副本给 --confirm-copy <data-dir>；真实根还必须给
 *    --authorize-real-repair 与 --confirm-real-repair <data-dir>，否则拒绝且不写。
 *  - 修复只重封日志链：保留全部记录、文件顺序与业务字段；仅重算 seq/prev/hash。
 *    原 hash 已经对不上内容的记录数单独标为 re-signed，不能当作原签名可信。
 *  - apply 先持 gam 根写锁与 graph 写锁，再把待改文件原样备份到 audit-dir/before/，
 *    临时文件落盘后原子替换；替换后调用真实 openGraphStore.verify()，失败自动还原。
 *  - 隔离重放只处理「恰好只有一条 quarantine 终态事件、没有 retry/complete」的 job，
 *    移除该终态行前完整归档原 queue.jsonl，使旧 job 重新成为 pending（attempts=0）。
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { canonicalJson, sha256Hex, acquireDirLock } from '../kernel/event/event-log.js'
import { openGraphStore } from '../kernel/graph/graph-store.js'
import { classifyTarget, normalizeTarget } from './gam-replay.mjs'
import { samePath } from './gam-health.mjs'

export const REPAIR_TOOL_VERSION = 1
export const DEFAULT_REOPEN_CODE = 'CONSOLIDATION_GRAPH_INVALID'
export const REPAIR_USAGE = [
  '用法:',
  '  node tools/gam-repair.mjs --data-dir <dir> [--json]                         # 纯只读计划',
  '  node tools/gam-repair.mjs --data-dir <copy> --apply --confirm-copy <copy> --audit-dir <newDir> [--reopen-quarantine CONSOLIDATION_GRAPH_INVALID] [--keys k1,k2] [--json]',
  '  真实根还需 --authorize-real-repair --confirm-real-repair <真实 data-dir>；真实根必须先停宿主/确认锁空闲。',
  '  不带 --reopen-quarantine 时只修图链；该选项仅移除匹配的孤立 quarantine 终态行，原队列完整保留在审计备份。',
].join('\n')

export class RepairRefusalError extends Error {
  constructor(code, message, detail = undefined) {
    super(message)
    this.name = 'RepairRefusalError'
    this.code = code
    this.detail = detail || null
  }
}

const ZERO = '0'.repeat(64)
function fileHash(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }
function writeJson(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8') }
function compactStamp(ms) { return new Date(ms).toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z') }
function splitRawLines(text) {
  const lines = text.split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** 纯函数：按文件顺序重封一条日志。业务内容必须逐条保持 canonical 等价。 */
export function buildRechain(records) {
  let prev = ZERO
  const out = []
  const changes = []
  const summary = { records: records.length, rewritten: 0, untouched: 0, reSigned: 0, reLinkedOnly: 0, seqChanged: 0, prevChanged: 0, hashChanged: 0, hashInvalidBefore: 0 }
  let expectedSeq = 1
  for (let i = 0; i < records.length; i += 1) {
    const original = records[i]
    if (!original || typeof original !== 'object' || Array.isArray(original)) throw new RepairRefusalError('GRAPH_RECORD_INVALID', 'graph line ' + (i + 1) + ' is not a JSON object')
    const { hash: oldHash, ...withoutHash } = original
    const recomputedOld = sha256Hex(canonicalJson(withoutHash))
    const hashValid = recomputedOld === oldHash
    const reasons = []
    if (original.seq !== expectedSeq) reasons.push('seqMismatch')
    if (original.prev !== prev) reasons.push('prevMismatch')
    if (!hashValid) { reasons.push('hashMismatch'); summary.hashInvalidBefore += 1 }
    const candidate = { ...original, seq: expectedSeq, prev }
    delete candidate.hash
    const signed = sha256Hex(canonicalJson(candidate))
    const stored = { ...candidate, hash: signed }
    // 重封前后，除链字段外的业务内容必须完全相同；不修内容，不改记录顺序。
    const { seq: _s1, prev: _p1, hash: _h1, ...originalContent } = original
    const { seq: _s2, prev: _p2, hash: _h2, ...repairedContent } = stored
    if (canonicalJson(originalContent) !== canonicalJson(repairedContent)) throw new RepairRefusalError('REPAIR_CONTENT_DRIFT', 'rechain would change non-chain fields at line ' + (i + 1))
    out.push(stored)
    if (original.seq !== stored.seq) summary.seqChanged += 1
    if (original.prev !== stored.prev) summary.prevChanged += 1
    if (original.hash !== stored.hash) summary.hashChanged += 1
    const changed = original.seq !== stored.seq || original.prev !== stored.prev || original.hash !== stored.hash
    if (changed) {
      summary.rewritten += 1
      if (!hashValid) summary.reSigned += 1
      else summary.reLinkedOnly += 1
      changes.push({ line: i + 1, oldSeq: original.seq, newSeq: stored.seq, reasons, oldHash: original.hash ?? null, newHash: signed, op: original.op ?? null, nodeId: original.nodeId ?? null, edgeId: original.edgeId ?? null })
    } else summary.untouched += 1
    expectedSeq += 1
    prev = signed
  }
  const text = out.map((record) => JSON.stringify(record)).join('\n') + (out.length ? '\n' : '')
  return { records: out, text, changes, summary }
}

function readStrictRecords(file) {
  if (!fs.existsSync(file)) return { exists: false, text: '', records: [] }
  const text = fs.readFileSync(file, 'utf8')
  if (text !== '' && !text.endsWith('\n')) throw new RepairRefusalError('GRAPH_TAIL_INCOMPLETE', 'graph log has an incomplete tail line; refusing to guess: ' + file)
  const records = []
  for (const line of splitRawLines(text)) {
    if (line === '') continue
    try {
      const value = JSON.parse(line)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
      records.push(value)
    } catch (error) { throw new RepairRefusalError('GRAPH_LINE_INVALID', 'bad graph JSON line in ' + file + ': ' + (error && error.message ? error.message : String(error))) }
  }
  return { exists: true, text, records }
}

/** 与 kernel/graph/graph-store.js verify() 逐条同口径：expected 跟随上一条实际 seq/存储 hash，
 *  因此只报告真正让原日志校验失败的行，不把被旧校验器接受的后续行算成错误。 */
function analyzeRecords(records) {
  let expected = 1
  let prev = ZERO
  const issues = []
  const byReason = { seqMismatch: 0, prevMismatch: 0, hashMismatch: 0 }
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]
    if (Number(record.seq) !== expected) { byReason.seqMismatch += 1; issues.push({ line: i + 1, seq: record.seq ?? null, reason: 'seqMismatch', expected }) }
    if (record.prev !== prev) { byReason.prevMismatch += 1; issues.push({ line: i + 1, seq: record.seq ?? null, reason: 'prevMismatch' }) }
    const { hash, ...rest } = record
    const recomputed = sha256Hex(canonicalJson(rest))
    if (recomputed !== hash) { byReason.hashMismatch += 1; issues.push({ line: i + 1, seq: record.seq ?? null, reason: 'hashMismatch' }) }
    expected = Number(record.seq) + 1
    prev = String(hash || '')
  }
  return { ok: issues.length === 0, issues, byReason }
}

/** 只读：为 nodes/pointers 生成修复计划，不打开写句柄。 */
export function planGraphRepair(gamRoot) {
  const files = []
  let needsRepair = false
  let errorCount = 0
  for (const name of ['nodes', 'pointers']) {
    const file = path.join(gamRoot, 'graph', name + '.jsonl')
    const source = readStrictRecords(file)
    const before = analyzeRecords(source.records)
    errorCount += before.issues.length
    const built = buildRechain(source.records)
    const healthyBytesUnchanged = before.ok && built.text === source.text
    const needs = source.exists && !before.ok
    if (needs) needsRepair = true
    files.push({ name, file, exists: source.exists, records: source.records.length, bytes: Buffer.byteLength(source.text, 'utf8'), sha256: source.exists ? sha256File(file) : null, issues: before.issues.length, byReason: before.byReason, needsRepair: needs, summary: built.summary, newText: needs ? built.text : source.text, changes: needs ? built.changes : [], canonicalWouldBeIdentical: healthyBytesUnchanged })
  }
  return { ok: errorCount === 0, needsRepair, errorCount, files }
}
function sha256File(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') }

function queueErrorCode(record) { return record && record.error && record.error.code ? String(record.error.code) : 'CONSOLIDATION_FAILED' }

/** 纯函数：删除指定孤立 quarantine 终态行，其余原始行逐字节保留。 */
export function buildQueueReopen(text, { code = DEFAULT_REOPEN_CODE, keys = null } = {}) {
  const hasTrailing = text.endsWith('\n')
  const rawLines = splitRawLines(text)
  const jobs = new Map()
  for (let i = 0; i < rawLines.length; i += 1) {
    const raw = rawLines[i]
    if (raw.trim() === '') continue
    let record
    try { record = JSON.parse(raw) } catch { throw new RepairRefusalError('QUEUE_LINE_INVALID', 'bad queue JSON at line ' + (i + 1)) }
    if (record.type === 'job' && record.key) {
      if (!jobs.has(record.key)) jobs.set(record.key, { key: record.key, jobLine: i + 1, status: 'pending', events: [], terminalType: null, terminalCode: null })
      continue
    }
    if (!record.key || !jobs.has(record.key)) continue
    const job = jobs.get(record.key)
    if (job.terminalType) continue
    if (record.type === 'complete') { job.events.push({ index: i, type: 'complete' }); job.terminalType = 'complete'; job.status = 'complete' }
    else if (record.type === 'retry') { job.events.push({ index: i, type: 'retry' }); job.status = 'retry' }
    else if (record.type === 'quarantine') { job.events.push({ index: i, type: 'quarantine' }); job.terminalType = 'quarantine'; job.terminalCode = queueErrorCode(record); job.status = 'quarantined' }
  }
  const wanted = Array.isArray(keys) ? new Set(keys.map(String).filter(Boolean)) : null
  if (wanted && wanted.size === 0) throw new RepairRefusalError('REOPEN_KEYS_EMPTY', '--keys 给出但为空')
  const candidates = []
  const ineligible = []
  const drop = new Set()
  for (const job of jobs.values()) {
    if (wanted && !wanted.has(job.key)) continue
    if (job.terminalType !== 'quarantine') {
      if (wanted) ineligible.push({ key: job.key, status: job.status, reason: 'not-quarantined' })
      continue
    }
    if (job.terminalCode !== code) { if (wanted) ineligible.push({ key: job.key, status: job.status, code: job.terminalCode, reason: 'code-mismatch' }); continue }
    if (job.events.length !== 1 || job.events[0].type !== 'quarantine') {
      if (wanted) ineligible.push({ key: job.key, status: job.status, code: job.terminalCode, reason: 'history-not-isolated-quarantine-only' })
      continue
    }
    candidates.push({ key: job.key, jobLine: job.jobLine, quarantineLine: job.events[0].index + 1, code: job.terminalCode })
    drop.add(job.events[0].index)
  }
  if (wanted) {
    const found = new Set([...candidates.map((c) => c.key), ...ineligible.map((c) => c.key)])
    for (const key of wanted) if (!found.has(key)) ineligible.push({ key, reason: 'not-found' })
    if (ineligible.length) throw new RepairRefusalError('QUEUE_REOPEN_INELIGIBLE', '指定的 job 不是只有一条 quarantine 终态的事件历史，拒绝重开: ' + ineligible.map((x) => String(x.key).slice(0, 12) + ':' + x.reason).join(','), { ineligible })
  }
  const kept = rawLines.filter((_, index) => !drop.has(index))
  const newText = drop.size ? kept.join('\n') + (hasTrailing ? '\n' : '') : text
  const removed = candidates.map((c) => ({ ...c, removedLine: rawLines[c.quarantineLine - 1] }))
  return { text: newText, changed: drop.size > 0, candidates, ineligible, droppedLines: [...drop].sort((a, b) => a - b), removed, jobs: jobs.size }
}

export function planQuarantineReopen(gamRoot, options = {}) {
  const file = path.join(gamRoot, 'ingest', 'queue.jsonl')
  if (!fs.existsSync(file)) return { file, exists: false, changed: false, candidates: [], ineligible: [], removed: [], sha256: null, bytes: 0, newText: null }
  const before = fs.readFileSync(file, 'utf8')
  const built = buildQueueReopen(before, options)
  return { file, exists: true, changed: built.changed, candidates: built.candidates, ineligible: built.ineligible, removed: built.removed, jobs: built.jobs, sha256: sha256File(file), bytes: Buffer.byteLength(before, 'utf8'), newText: built.changed ? built.text : null }
}

export function assertRepairAllowed(options = {}) {
  const target = classifyTarget(options.dataDir, options)
  if (!options.apply) return { ok: true, target, mode: 'dry-run', isReal: target.isReal, authorizedReal: false }
  let stat = null; try { stat = fs.statSync(target.gamRoot) } catch { stat = null }
  if (!stat || !stat.isDirectory()) throw new RepairRefusalError('INVALID_TARGET', '目标 gam 目录不存在: ' + target.gamRoot, { target })
  if (target.isReal) {
    if (options.authorizeRealRepair !== true) throw new RepairRefusalError('REAL_REPAIR_NOT_AUTHORIZED', '拒绝：目标是真实数据根，缺少 --authorize-real-repair；未写入任何文件。', { target })
    const confirm = options.confirmRealRepair
    if (!confirm || (!samePath(confirm, target.libraryRoot) && !samePath(confirm, target.dataDirInput) && !samePath(confirm, target.gamRoot))) throw new RepairRefusalError('REAL_REPAIR_CONFIRM_MISMATCH', '拒绝：真实根还须 --confirm-real-repair <路径> 且与目标一致；未写入任何文件。', { target })
    return { ok: true, target, mode: 'real-apply', isReal: true, authorizedReal: true }
  }
  const confirm = options.confirmCopy
  if (!confirm || (!samePath(confirm, target.libraryRoot) && !samePath(confirm, target.dataDirInput))) throw new RepairRefusalError('COPY_CONFIRM_REQUIRED', '拒绝：副本写入须显式 --apply 且 --confirm-copy <data-dir 路径> 与目标一致；未写入任何文件。', { target })
  return { ok: true, target, mode: 'copy-apply', isReal: false, authorizedReal: false }
}

function fsyncFile(file) { const fd = fs.openSync(file, 'r+'); try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) } }
function fileInfo(file) { if (!fs.existsSync(file)) return null; const st = fs.statSync(file); return { bytes: st.size, sha256: fileHash(file) } }

/** 计划部分可序列化（去掉待写文本）。 */
function publicPlan(graph, queue) {
  return {
    graph: { ok: graph.ok, needsRepair: graph.needsRepair, errorCount: graph.errorCount, files: graph.files.map(({ newText, ...rest }) => rest) },
    queue: queue ? { changed: queue.changed, candidates: queue.candidates, ineligible: queue.ineligible, jobs: queue.jobs, sha256: queue.sha256 } : null,
  }
}

export function analyzeTarget(options = {}) {
  const target = normalizeTarget(options.dataDir, options)
  const graph = planGraphRepair(target.gamRoot)
  const wantsReopen = typeof options.reopenQuarantine === 'string' && options.reopenQuarantine !== ''
  const queue = wantsReopen ? planQuarantineReopen(target.gamRoot, { code: options.reopenQuarantine, keys: options.reopenKeys || null }) : null
  return { target, graph, queue }
}

/** 仅做计划/只读报告。 */
export function repairPlan(options = {}) {
  const guard = assertRepairAllowed({ ...options, apply: false })
  const { target, graph, queue } = analyzeTarget(options)
  return {
    tool: 'gam-repair', version: REPAIR_TOOL_VERSION, mode: 'dry-run', readOnly: true, wouldMutate: false,
    generatedAtIso: new Date().toISOString(), dataDir: target.libraryRoot, gamRoot: target.gamRoot, realTarget: target.isReal,
    ...publicPlan(graph, queue),
    requiredToApply: ['--apply', target.isReal ? '--authorize-real-repair --confirm-real-repair <' + target.libraryRoot + '>' : '--confirm-copy <' + target.libraryRoot + '>', '--audit-dir <newDir>'],
    note: '只读计划：未加锁、未备份、未写任何文件。errors 与 graph-store verify / gam-health 同口径。修复按文件行序重封 seq=1..N：首处断链后的记录即使原 seq 合法也会顺延编号，hash/prev 随之级联更新；re-signed 仅表示原 hash 已对不上当前内容、按当前内容重新签名，不等于原始内容未被改动。',
  }
}

export function applyRepair(options = {}) {
  const guard = assertRepairAllowed(options)
  if (guard.mode === 'dry-run') return repairPlan(options)
  const target = guard.target
  const nowMs = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  const wantsReopen = typeof options.reopenQuarantine === 'string' && options.reopenQuarantine !== ''
  let auditDir = options.auditDir ? path.resolve(String(options.auditDir)) : null
  if (!auditDir) {
    const base = path.join(path.dirname(target.libraryRoot), path.basename(target.libraryRoot) + '-gam-repair-' + compactStamp(nowMs))
    auditDir = base; let n = 2; while (fs.existsSync(auditDir)) { auditDir = base + '-' + n; n += 1 }
  }
  if (fs.existsSync(auditDir)) throw new RepairRefusalError('AUDIT_DIR_EXISTS', '审计/备份目录已存在，拒绝覆盖: ' + auditDir)
  const lockWaitMs = Number.isFinite(Number(options.lockWaitMs)) ? Number(options.lockWaitMs) : 1000
  let releaseRoot = null, releaseGraph = null
  try {
    try { releaseRoot = acquireDirLock(path.join(target.gamRoot, 'writer.lock'), { lockWaitMs }) }
    catch (error) { throw new RepairRefusalError('ROOT_LOCK_BUSY', 'gam 根写锁被活跃进程占用，拒绝写入: ' + (error && error.message ? error.message : error), { cause: error && error.code || null }) }
    try { releaseGraph = acquireDirLock(path.join(target.gamRoot, 'graph', 'writer.lock'), { lockWaitMs }) }
    catch (error) { throw new RepairRefusalError('GRAPH_LOCK_BUSY', 'graph 写锁被活跃进程占用，拒绝写入: ' + (error && error.message ? error.message : error), { cause: error && error.code || null }) }
    const { graph, queue } = analyzeTarget(options)
    const beforeRecords = graph.files.map((f) => ({ name: f.name, file: f.file, exists: f.exists, ...fileInfo(f.file) }))
    const queueBefore = queue && queue.exists ? { file: queue.file, ...fileInfo(queue.file), originalText: fs.readFileSync(queue.file, 'utf8') } : null
    const changed = graph.needsRepair || Boolean(queue && queue.changed)
    fs.mkdirSync(auditDir, { recursive: true })
    const report = {
      tool: 'gam-repair', version: REPAIR_TOOL_VERSION, mode: guard.mode, applied: false, noop: !changed, ok: true,
      generatedAt: nowMs, generatedAtIso: new Date(nowMs).toISOString(), dataDir: target.libraryRoot, gamRoot: target.gamRoot, realTarget: guard.isReal, authorizedReal: guard.authorizedReal, auditDir,
      ...publicPlan(graph, queue), removedQuarantineLines: [],
    }
    // 归档将要替换的原文件与本次重开移除的队列原始行。
    fs.mkdirSync(path.join(auditDir, 'before'), { recursive: true })
    for (const f of beforeRecords) if (f.exists) { const dest = path.join(auditDir, 'before', 'gam', 'graph', f.name + '.jsonl'); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(f.file, dest); if (fileHash(dest) !== f.sha256) throw new RepairRefusalError('BACKUP_HASH_MISMATCH', '归档后 hash 不一致: ' + f.name) }
    if (queueBefore) { const dest = path.join(auditDir, 'before', 'gam', 'ingest', 'queue.jsonl'); fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(queue.file, dest); if (fileHash(dest) !== queueBefore.sha256) throw new RepairRefusalError('BACKUP_HASH_MISMATCH', '队列归档后 hash 不一致') }
    if (!changed) { report.verified = { skipped: true, reason: 'NOTHING_TO_CHANGE' }; writeJson(path.join(auditDir, 'report.json'), report); return report }

    const staged = []
    const cleanupStaged = () => { for (const item of staged) { try { if (fs.existsSync(item.tmp)) fs.unlinkSync(item.tmp) } catch { /* ignore */ } } }
    const rollbackFiles = () => {
      const rolled = []
      for (const f of beforeRecords) {
        if (!f.exists) continue
        const backupFile = path.join(auditDir, 'before', 'gam', 'graph', f.name + '.jsonl')
        try { fs.copyFileSync(backupFile, f.file); rolled.push({ name: f.name, sha256: fileHash(f.file) }) } catch (error) { rolled.push({ name: f.name, error: error && error.message || String(error) }) }
      }
      return rolled
    }
    let graphVerify = null
    let queueWritten = false
    try {
      // 1) 重封需要修的图日志；先写完全部临时文件，再逐个同目录原子替换。
      for (const f of graph.files) if (f.needsRepair) {
        const item = { kind: 'graph', name: f.name, file: f.file, tmp: f.file + '.gam-repair-' + process.pid + '-' + nowMs + '.tmp' }
        fs.writeFileSync(item.tmp, f.newText, { encoding: 'utf8', flag: 'wx' }); fsyncFile(item.tmp); staged.push(item)
      }
      for (const item of staged) fs.renameSync(item.tmp, item.file)
      // 2) 用真实图存储重开并校验；读取失败也不能掩盖。
      let store = null
      try { store = openGraphStore({ root: target.gamRoot, lock: false }); graphVerify = store.verify(); graphVerify.stats = store.stats() }
      finally { try { if (store) store.close() } catch { /* ignore */ } }
      if (!graphVerify || graphVerify.ok !== true) {
        const rolledBack = rollbackFiles()
        throw new RepairRefusalError('REPAIR_VERIFY_FAILED', '修复后图校验未通过，已还原原始图日志: ' + JSON.stringify(graphVerify && graphVerify.errors ? graphVerify.errors.slice(0, 3) : graphVerify), { rolledBack, graphVerify })
      }
      report.graphVerify = graphVerify
      // 3) 可选：将孤立 quarantine 终态行的原始字节保存到报告后，从活动队列移除，使其回到 pending。
      if (queue && queue.changed) {
        if (queueBefore) { for (const gone of queue.removed) fs.appendFileSync(path.join(auditDir, 'removed-quarantine-lines.jsonl'), JSON.stringify({ key: gone.key, jobLine: gone.jobLine, quarantineLine: gone.quarantineLine, code: gone.code, raw: gone.removedLine }) + '\n', 'utf8') }
        const item = { kind: 'queue', file: queue.file, tmp: queue.file + '.gam-repair-' + process.pid + '-' + nowMs + '.tmp' }
        fs.writeFileSync(item.tmp, queue.newText, { encoding: 'utf8', flag: 'wx' }); fsyncFile(item.tmp); staged.push(item)
        fs.renameSync(item.tmp, queue.file); queueWritten = true
      }
    } catch (error) {
      cleanupStaged()
      // 若图替换已经发生而后续失败，还原图文件；队列尚未 rename 或已成功，分别记录。
      if (!(error instanceof RepairRefusalError && error.code === 'REPAIR_VERIFY_FAILED')) {
        const graphChangedOnDisk = graph.files.some((f) => f.needsRepair && f.exists && fileHash(f.file) !== f.sha256)
        if (graphChangedOnDisk) { const rolledBack = rollbackFiles(); if (error && typeof error === 'object') error.rolledBack = rolledBack }
      }
      report.ok = false; report.applied = graph.files.some((f) => f.needsRepair) || queueWritten; report.error = { code: error && error.code || 'REPAIR_FAILED', message: error && error.message || String(error) }; report.queueWritten = queueWritten
      report.graphAfter = graph.files.map((f) => ({ name: f.name, ...fileInfo(f.file) })); report.queueAfter = queue && queue.exists ? fileInfo(queue.file) : null
      try { writeJson(path.join(auditDir, 'report.json'), report) } catch { /* original error wins */ }
      throw error
    }
    report.applied = true
    report.after = { graph: graph.files.map((f) => ({ name: f.name, ...fileInfo(f.file) })), queue: queue && queue.exists ? fileInfo(queue.file) : null, queueReopened: queueWritten }
    report.removedQuarantineLines = queue && queue.changed ? queue.removed.map(({ key, jobLine, quarantineLine, code }) => ({ key, jobLine, quarantineLine, code })) : []
    if (queueWritten) { const check = planQuarantineReopen(target.gamRoot, { code: options.reopenQuarantine, keys: options.reopenKeys || null }); report.queueRemainingMatching = check.candidates.length; report.queueAfterChanged = check.changed }
    writeJson(path.join(auditDir, 'report.json'), report)
    return report
  } finally {
    try { if (releaseGraph) releaseGraph() } catch { /* ignore */ }
    try { if (releaseRoot) releaseRoot() } catch { /* ignore */ }
  }
}

export function parseRepairArgs(argv = []) {
  const options = { apply: false, json: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--apply') options.apply = true
    else if (arg === '--json') options.json = true
    else if (arg === '--authorize-real-repair') options.authorizeRealRepair = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (['--data-dir', '--confirm-copy', '--confirm-real-repair', '--audit-dir', '--reopen-quarantine', '--keys', '--lock-wait-ms'].includes(arg)) {
      const value = argv[i + 1]; if (value === undefined || value.startsWith('--')) throw new RepairRefusalError('ARG_MISSING_VALUE', arg + ' 缺少值'); i += 1
      if (arg === '--data-dir') options.dataDir = value
      else if (arg === '--confirm-copy') options.confirmCopy = value
      else if (arg === '--confirm-real-repair') options.confirmRealRepair = value
      else if (arg === '--audit-dir') options.auditDir = value
      else if (arg === '--reopen-quarantine') options.reopenQuarantine = value
      else if (arg === '--keys') options.reopenKeys = value.split(',').map((s) => s.trim()).filter(Boolean)
      else if (arg === '--lock-wait-ms') options.lockWaitMs = Number(value)
    } else throw new RepairRefusalError('ARG_UNKNOWN', '未知参数: ' + arg)
  }
  if (!options.help && (!options.dataDir || !String(options.dataDir).trim())) throw new RepairRefusalError('ARG_DATA_DIR_REQUIRED', '必须给 --data-dir <dir>')
  if (options.reopenKeys && !options.reopenQuarantine) throw new RepairRefusalError('ARG_KEYS_NEED_REOPEN', '--keys 必须与 --reopen-quarantine <CODE> 一起用')
  return options
}

export function formatRepairReport(report) {
  if (report.mode === 'dry-run') {
    const out = ['gam-repair 只读计划 @ ' + report.generatedAtIso, '目标: ' + report.dataDir + (report.realTarget ? ' [真实根]' : ' [副本]'), '图链: ' + (report.graph.ok ? '健康，无需修复' : report.graph.errorCount + ' errors，需要重封（保留全部记录与顺序）')]
    for (const f of report.graph.files) out.push('  ' + f.name + ': ' + f.records + ' records, issues ' + f.issues + ' ' + JSON.stringify(f.byReason) + ', 将改写 ' + f.summary.rewritten + '（seq 顺延 ' + f.summary.seqChanged + '，prev 级联 ' + f.summary.prevChanged + '），其中原 hash 已失效需重新签名 ' + f.summary.reSigned)
    if (report.queue) out.push('隔离重开候选: ' + report.queue.candidates.length + '，仅移除孤立 quarantine 终态行')
    out.push('未写入任何文件。apply 需显式确认与 --audit-dir。')
    return out.join('\n')
  }
  if (report.noop) return 'gam-repair: 无需改动，未写业务文件。审计: ' + report.auditDir
  return 'gam-repair: ' + (report.ok ? '完成并校验通过' : '失败') + '；图链 ' + (report.graphVerify && report.graphVerify.ok ? 'ok' : '未确认') + '；重开 ' + report.removedQuarantineLines.length + ' 个隔离 job。审计: ' + report.auditDir
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  try {
    const options = parseRepairArgs(argv)
    if (options.help) { io.stdout.write(REPAIR_USAGE + '\n'); return 0 }
    const report = options.apply ? applyRepair(options) : repairPlan(options)
    if (options.json) io.stdout.write(JSON.stringify(report, null, 2) + '\n'); else io.stdout.write(formatRepairReport(report) + '\n')
    return report.ok === false ? 1 : 0
  } catch (error) {
    const code = error && error.code ? error.code : 'REPAIR_FAILED'
    io.stderr.write('gam-repair refused/failed [' + code + ']: ' + (error && error.message ? error.message : String(error)) + '\n')
    return 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main()
}
