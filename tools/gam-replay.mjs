#!/usr/bin/env node
/**
 * GAM 记录链路副本重放 / 备份 / 回滚工具（P0-A5）。
 *
 * 安全模型：
 *  - 默认可省略 --apply：dry-run/plan 纯只读（只走 gam-health 的 fs 读），不 import 引擎写入口、不建备份。
 *  - --apply 只改显式确认的目标：临时副本需 --confirm-copy <data-dir 路径>；
 *    真实数据根（配置根、ENGRAM_DATA_DIR、~/.dsh/.exp、~/WorkDeepSeek/.exp）必须同时给出
 *    --authorize-real-replay 与 --confirm-real-replay <真实 data-dir 路径>，否则拒绝且不写任何文件。
 *  - apply 前先把整个 gam 目录复制到数据根同级的 <name>-backup-<UTC时间戳>/ 并写 backup-meta.json + manifest.json；
 *    回滚用 rollback --data-dir <copy> --backup <backupDir> --apply 还原并校验全目录 hash。
 *  - 重放只走无 LLM 的规则回退路径（consolidator llm:null），用可控虚拟时钟跳过退避；
 *    每条积压必须有 complete 或 quarantine 终态回执，否则报告未收敛。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  hashTree,
  normalizeTime,
  readJsonlTolerant,
  foldQueue,
  buildHealthReport,
  resolveDataDir,
  detectRealRoots,
  samePath,
} from './gam-health.mjs'

export const REPLAY_TOOL_VERSION = 2
export const REPLAY_USAGE = [
  '用法:',
  '  node tools/gam-replay.mjs --data-dir <copy> [--now <epochMs>] [--json]                  # dry-run/plan，纯只读',
  '  node tools/gam-replay.mjs --data-dir <copy> --apply --confirm-copy <copy> [--now <ms>] [--json]',
  '  可选（仅 --apply）: --adopt-materialized   # 对账已完整写图的旧 job，只补队列 complete，不改节点/指针；其余交规则回退',
  '  node tools/gam-replay.mjs rollback --data-dir <copy> --backup <backupDir> [--json]       # 回滚演练计划',
  '  node tools/gam-replay.mjs rollback --data-dir <copy> --backup <backupDir> --apply --confirm-copy <copy> [--json]',
  '  node tools/gam-replay.mjs hash --data-dir <path> [--json]',
  '真实数据根重放/回滚还必须同时给: --authorize-real-replay --confirm-real-replay <真实 data-dir 路径>',
  '默认拒绝真实根写入；真实库请先停宿主并另行书面授权。',
].join('\n')

export class ReplayRefusalError extends Error {
  constructor(code, message, detail = undefined) {
    super(message)
    this.name = 'ReplayRefusalError'
    this.code = code
    this.detail = detail || null
  }
}

function compactStamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/gu, '').replace(/\.\d{3}Z$/u, 'Z')
}

function shortKey(key) {
  return String(key || '').slice(0, 12)
}

/** 把 --data-dir 归一成 { libraryRoot, gamRoot }；允许直接给到 gam 子目录。 */
export function normalizeTarget(dataDir, options = {}) {
  const home = options.home || os.homedir()
  const expanded = String(dataDir || '').trim().startsWith('~')
    ? path.resolve(String(dataDir).trim().replace(/^~(?=$|[\\/])/u, home))
    : path.resolve(String(dataDir || ''))
  const isGamDir = path.basename(expanded).toLowerCase() === 'gam'
  const libraryRoot = isGamDir ? path.dirname(expanded) : expanded
  const gamRoot = isGamDir ? expanded : path.join(expanded, 'gam')
  return { libraryRoot, gamRoot, dataDirInput: expanded }
}

export function classifyTarget(dataDir, options = {}) {
  const target = normalizeTarget(dataDir, options)
  const roots = Array.isArray(options.realRoots) ? options.realRoots : detectRealRoots(options)
  let matchedRealRoot = null
  for (const root of roots) {
    if (!root) continue
    const realLibrary = normalizeTarget(root, options).libraryRoot
    if (samePath(realLibrary, target.libraryRoot)) { matchedRealRoot = path.resolve(String(root)); break }
  }
  return { ...target, isReal: matchedRealRoot !== null, matchedRealRoot }
}

/**
 * 写入许可守卫。返回 {ok:true, target, mode:'dry-run'|'copy-apply'|'real-apply'}；不允许时抛 ReplayRefusalError。
 * 纯函数，不触碰文件系统（除 realpath 解析外只读）。
 */
export function assertReplayAllowed(options = {}) {
  const target = classifyTarget(options.dataDir, options)
  if (!options.apply) {
    return { ok: true, target, mode: 'dry-run', isReal: target.isReal, authorizedReal: false }
  }
  let stat = null
  try { stat = fs.statSync(target.gamRoot) } catch { stat = null }
  if (!stat || !stat.isDirectory()) {
    throw new ReplayRefusalError('INVALID_TARGET', '目标不是已有的数据根（gam 目录不存在）: ' + target.gamRoot, { target })
  }
  if (target.isReal) {
    if (options.authorizeRealReplay !== true) {
      throw new ReplayRefusalError('REAL_REPLAY_NOT_AUTHORIZED', '拒绝：目标是真实数据根，未给 --authorize-real-replay；未写入任何文件。', { target })
    }
    const confirm = options.confirmRealReplay
    if (!confirm || (!samePath(confirm, target.libraryRoot) && !samePath(confirm, target.dataDirInput) && !samePath(confirm, target.gamRoot))) {
      throw new ReplayRefusalError('REAL_REPLAY_CONFIRM_MISMATCH', '拒绝：真实数据根写入还须 --confirm-real-replay <真实 data-dir 路径> 且与目标一致；未写入任何文件。', { target })
    }
    return { ok: true, target, mode: 'real-apply', isReal: true, authorizedReal: true }
  }
  const confirm = options.confirmCopy
  if (!confirm || (!samePath(confirm, target.libraryRoot) && !samePath(confirm, target.dataDirInput))) {
    throw new ReplayRefusalError('COPY_CONFIRM_REQUIRED', '拒绝：副本写入须显式 --apply 且 --confirm-copy <data-dir 路径> 与目标一致；未写入任何文件。', { target })
  }
  return { ok: true, target, mode: 'copy-apply', isReal: false, authorizedReal: false }
}

/* ------------------------------------------------------------------ */
/* 只读计划                                                            */
/* ------------------------------------------------------------------ */

export async function planReplay(options = {}) {
  const target = classifyTarget(options.dataDir, options)
  const nowMs = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  const report = await buildHealthReport({ dataDir: target.libraryRoot, now: nowMs, probeSessions: false, env: options.env, home: options.home })
  const tree = hashTree(target.libraryRoot)
  const plannedJobs = report.queue.activeJobs.map((job) => ({ key: job.key, keyShort: job.keyShort, sessionId: job.sessionId, status: job.status, attempts: job.attempts, createdAt: job.createdAtIso, ageHours: job.ageHours }))
  const requiredToApply = target.isReal
    ? ['--apply', '--authorize-real-replay', '--confirm-real-replay <' + target.libraryRoot + '>']
    : ['--apply', '--confirm-copy <' + target.libraryRoot + '>']
  return {
    tool: 'gam-replay',
    version: REPLAY_TOOL_VERSION,
    mode: 'dry-run',
    readOnly: true,
    wouldMutate: false,
    generatedAt: nowMs,
    generatedAtIso: new Date(nowMs).toISOString(),
    dataDir: target.libraryRoot,
    gamRoot: target.gamRoot,
    realTarget: target.isReal,
    matchedRealRoot: target.matchedRealRoot,
    treeHash: tree,
    counts: report.queue.counts,
    activeBacklog: report.queue.activeBacklog,
    plannedJobs,
    oldestActiveJob: report.queue.oldestActiveJob,
    requiredToApply,
    note: 'dry-run 未打开引擎写入口、未备份、未改任何文件。apply 会先备份副本 gam 再重放；真实根默认拒绝。',
  }
}

/* ------------------------------------------------------------------ */
/* 备份与回滚                                                          */
/* ------------------------------------------------------------------ */

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

/**
 * 备份整个 gam 目录到数据根同级目录，留痕 manifest（逐文件 sha256）与全目录 hash。
 * 只应在非真实根或已获授权的真实根 apply 中调用。
 */
export function createBackup(options = {}) {
  const target = normalizeTarget(options.dataDir, options)
  const nowMs = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  if (!fs.existsSync(target.gamRoot)) throw new Error('createBackup: gam dir missing: ' + target.gamRoot)
  const parent = path.dirname(target.libraryRoot)
  const base = path.basename(target.libraryRoot)
  const stamp = compactStamp(nowMs)
  let backupRoot = options.backupRoot ? path.resolve(options.backupRoot) : path.join(parent, base + '-backup-' + stamp)
  if (!options.backupRoot) {
    let n = 2
    while (fs.existsSync(backupRoot)) { backupRoot = path.join(parent, base + '-backup-' + stamp + '-' + n); n += 1 }
  }
  fs.mkdirSync(backupRoot, { recursive: true })
  const backupGamDir = path.join(backupRoot, 'gam')
  fs.cpSync(target.gamRoot, backupGamDir, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false })
  const sourceGam = hashTree(target.gamRoot, { withItems: true })
  const backupGam = hashTree(backupGamDir, { withItems: true })
  if (sourceGam.hash !== backupGam.hash) {
    throw new Error('createBackup: backup gam hash mismatch (source changed during copy?) expected ' + sourceGam.hash + ' got ' + backupGam.hash)
  }
  const preRoot = hashTree(target.libraryRoot)
  const manifestFile = path.join(backupRoot, 'manifest.json')
  const metaFile = path.join(backupRoot, 'backup-meta.json')
  writeJson(manifestFile, { algorithm: sourceGam.algorithm, gamRel: 'gam', hash: sourceGam.hash, files: sourceGam.files, dirs: sourceGam.dirs, bytes: sourceGam.bytes, entries: sourceGam.entries, items: sourceGam.items })
  const meta = {
    v: REPLAY_TOOL_VERSION,
    kind: 'gam-replay-backup',
    createdAt: nowMs,
    createdAtIso: new Date(nowMs).toISOString(),
    sourceDataDir: target.libraryRoot,
    gamDir: target.gamRoot,
    backupGamDir: 'gam',
    preReplayRootHash: preRoot,
    backupGamHash: { algorithm: sourceGam.algorithm, hash: sourceGam.hash, files: sourceGam.files, dirs: sourceGam.dirs, bytes: sourceGam.bytes, entries: sourceGam.entries },
    manifest: 'manifest.json',
  }
  writeJson(metaFile, meta)
  return { backupRoot, backupGamDir, manifestFile, metaFile, meta }
}

export function loadBackup(backupDir) {
  const root = path.resolve(String(backupDir || ''))
  const metaFile = path.join(root, 'backup-meta.json')
  let meta = null
  try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) } catch (error) { throw new ReplayRefusalError('BACKUP_INVALID', '备份元数据不可读: ' + metaFile + ' (' + (error && error.message ? error.message : String(error)) + ')') }
  if (!meta || meta.kind !== 'gam-replay-backup' || !meta.backupGamHash || !meta.preReplayRootHash) throw new ReplayRefusalError('BACKUP_INVALID', '备份元数据格式不符: ' + metaFile)
  return { root, meta, metaFile, gamDir: path.join(root, 'gam') }
}

/** 校验备份自身完整并给出回滚计划；apply=true 时才写盘。 */
export function restoreBackup(options = {}) {
  const target = normalizeTarget(options.dataDir, options)
  const backup = loadBackup(options.backup)
  if (!fs.existsSync(backup.gamDir)) throw new ReplayRefusalError('BACKUP_INVALID', '备份内 gam 目录缺失: ' + backup.gamDir)
  const backupHash = hashTree(backup.gamDir)
  if (backupHash.hash !== backup.meta.backupGamHash.hash) {
    throw new ReplayRefusalError('BACKUP_CORRUPT', '备份内 gam 与 backup-meta 记录的 hash 不一致，拒绝回滚。', { expected: backup.meta.backupGamHash.hash, actual: backupHash.hash })
  }
  if (!samePath(backup.meta.sourceDataDir, target.libraryRoot)) {
    throw new ReplayRefusalError('BACKUP_TARGET_MISMATCH', '备份来源 ' + backup.meta.sourceDataDir + ' 与目标 ' + target.libraryRoot + ' 不一致，拒绝回滚。')
  }
  const nowMs = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  const plan = {
    tool: 'gam-replay',
    version: REPLAY_TOOL_VERSION,
    mode: options.apply ? 'rollback-apply' : 'rollback-dry-run',
    readOnly: options.apply !== true,
    dataDir: target.libraryRoot,
    backupRoot: backup.root,
    backupVerified: true,
    backupGamHash: backupHash.hash,
    expectedRestoredRootHash: backup.meta.preReplayRootHash,
    currentRootHash: hashTree(target.libraryRoot),
    generatedAt: nowMs,
  }
  if (options.apply !== true) {
    plan.note = '回滚演练计划（只读）；加 --apply 与副本确认后才还原。'
    return plan
  }
  // 写入前守卫（真实根需双确认）。
  const guard = assertReplayAllowed({ ...options, dataDir: target.dataDirInput, apply: true })
  const stamp = compactStamp(nowMs)
  let replacedDir = null
  if (fs.existsSync(target.gamRoot)) {
    replacedDir = path.join(backup.root, 'replaced-' + stamp)
    fs.mkdirSync(replacedDir, { recursive: true })
    fs.renameSync(target.gamRoot, path.join(replacedDir, 'gam'))
  }
  fs.cpSync(backup.gamDir, target.gamRoot, { recursive: true, preserveTimestamps: true, errorOnExist: true, force: false })
  const postHash = hashTree(target.libraryRoot)
  const hashMatch = postHash.hash === backup.meta.preReplayRootHash.hash
  const rollbackMetaFile = path.join(backup.root, 'rollback-meta.json')
  const rollbackMeta = { rolledBackAt: nowMs, rolledBackAtIso: new Date(nowMs).toISOString(), dataDir: target.libraryRoot, restoredFrom: backup.gamDir, replacedGamDir: replacedDir ? path.join(replacedDir, 'gam') : null, expectedRootHash: backup.meta.preReplayRootHash.hash, postRestoreRootHash: postHash, hashMatch }
  writeJson(rollbackMetaFile, rollbackMeta)
  return { ...plan, mode: 'rollback-apply', readOnly: false, guardMode: guard.mode, replacedGamDir: rollbackMeta.replacedGamDir, rollbackMetaFile, postRestoreRootHash: postHash, hashMatch, ok: hashMatch }
}

/* ------------------------------------------------------------------ */
/* 重放循环（可注入假引擎做单元测试）                                  */
/* ------------------------------------------------------------------ */

export function summarizeReceipt(item) {
  if (item && item.ok === true) {
    return {
      jobKey: item.jobKey || null,
      jobKeyShort: shortKey(item.jobKey),
      ok: true,
      outcome: item.completed === false ? 'not-completed' : 'complete',
      status: 'complete',
      completed: item.completed !== false,
      source: item.source || null,
      degraded: Boolean(item.degraded),
      atomics: Number.isFinite(Number(item.atomics)) ? Number(item.atomics) : null,
      crossEdges: Number.isFinite(Number(item.crossEdges)) ? Number(item.crossEdges) : null,
      themeVersion: Number.isFinite(Number(item.themeVersion)) ? Number(item.themeVersion) : null,
    }
  }
  const status = item && item.status ? String(item.status) : (item && item.quarantined ? 'quarantined' : 'failed')
  const outcome = status === 'quarantined' || item.quarantined === true ? 'quarantined' : (status === 'retry' ? 'retry' : 'failed')
  const nextRaw = item ? item.nextRetryAt : null
  const nextRetryAt = nextRaw !== null && nextRaw !== undefined && Number.isFinite(Number(nextRaw)) ? Number(nextRaw) : null
  return {
    jobKey: item && item.jobKey ? item.jobKey : null,
    jobKeyShort: shortKey(item && item.jobKey),
    ok: false,
    outcome,
    status,
    completed: false,
    errorCode: item && item.error && item.error.code ? String(item.error.code) : 'CONSOLIDATION_FAILED',
    retryable: item && item.retryable !== undefined ? Boolean(item.retryable) : null,
    attempts: item && item.attempts !== null && item.attempts !== undefined && Number.isFinite(Number(item.attempts)) ? Number(item.attempts) : null,
    nextRetryAt,
    nextRetryAtIso: nextRetryAt === null ? null : new Date(nextRetryAt).toISOString(),
    quarantined: outcome === 'quarantined',
  }
}

/**
 * 用虚拟时钟驱动 consolidatePending，直到无活跃 job 或触发护栏。
 * clock 是可变的 { t: number }，调用方把 now=()=>clock.t 注入引擎；假引擎测试可直接读 clock.t。
 */
function replayScalar(value) {
  return value === undefined || value === null ? null : String(value)
}

function replayNonEmptyText(value) {
  return typeof value === 'string' && value.trim() !== ''
}

function listAllReplayNodes(graph) {
  const nodes = []
  for (let offset = 0; ; offset += 10000) {
    const page = graph.listNodes({ limit: 10000, offset })
    const items = Array.isArray(page && page.items) ? page.items : []
    nodes.push(...items)
    if (items.length === 0 || nodes.length >= Number(page.total)) break
  }
  return nodes
}

/**
 * 只读对账：一个仍在 pending 的旧 job 是否已经有完整、自洽、可追溯的物化产物。
 * 旧版 LLM 写图与今天规则回退生成的正文不同；不能拿规则结果重写旧节点。
 * 这里不要求今天的 governance 字段（旧产物没有），但要求节点身份、归属、正文与核心指针完整。
 */
export function validateMaterializedJob({ job, ingest, graph, allNodes = null } = {}) {
  const key = job && job.key ? String(job.key) : ''
  const issues = []
  const themeId = 'theme_' + crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 32)
  if (!key) issues.push('job key missing')
  const nodes = Array.isArray(allNodes) ? allNodes : listAllReplayNodes(graph)
  const theme = key ? graph.getNode(themeId) : null
  const owned = key ? nodes.filter((node) => node && node.attributes && replayScalar(node.attributes.jobKey) === key) : []
  const present = Boolean(theme || owned.length > 0)
  const themeAttributes = theme && theme.attributes && typeof theme.attributes === 'object' ? theme.attributes : {}
  const jobPage = replayScalar(job && job.pageId)
  const themePage = replayScalar(themeAttributes.pageId)
  const pageId = jobPage || themePage || ''
  const pageExists = (id) => {
    try { return Boolean(id) && ingest.pageStore.has(String(id)) } catch { return false }
  }
  if (jobPage && themePage && jobPage !== themePage) issues.push('source pageId differs between job and theme')
  if (!pageId) issues.push('missing source pageId')
  else if (!pageExists(pageId)) issues.push('source page missing: ' + pageId)
  if (!theme) {
    issues.push('missing theme node: ' + themeId)
  } else {
    if (theme.nodeId !== themeId) issues.push('theme id mismatch')
    if (theme.granularity !== 'theme') issues.push('theme granularity mismatch')
    if (theme.kind !== 'theme') issues.push('theme kind mismatch')
    if (theme.idempotencyKey !== 'theme:' + key) issues.push('theme idempotencyKey mismatch')
    if (replayScalar(themeAttributes.jobKey) !== key) issues.push('theme jobKey mismatch')
    if (pageId && themePage !== pageId) issues.push('theme source pageId mismatch')
    if (replayScalar(themeAttributes.sessionId) !== replayScalar(job && job.sessionId)) issues.push('theme sessionId mismatch')
    if (replayScalar(themeAttributes.startSeq) !== replayScalar(job && job.startSeq)) issues.push('theme startSeq mismatch')
    if (replayScalar(themeAttributes.endSeq) !== replayScalar(job && job.endSeq)) issues.push('theme endSeq mismatch')
    if (!replayNonEmptyText(theme.title)) issues.push('theme title empty')
    if (!replayNonEmptyText(theme.cSum)) issues.push('theme cSum empty')
    if (!Number.isInteger(theme.version) || theme.version < 1) issues.push('theme version invalid')
  }
  const atomics = owned
    .filter((node) => node.granularity === 'atomic')
    .slice()
    .sort((left, right) => Number(left.attributes && left.attributes.order) - Number(right.attributes && right.attributes.order))
  if (atomics.length === 0) issues.push('no atomic nodes')
  for (let index = 0; index < atomics.length; index += 1) {
    const node = atomics[index]
    const attributes = node.attributes && typeof node.attributes === 'object' ? node.attributes : {}
    const expectedId = 'atomic_' + crypto.createHash('sha256').update(key + String.fromCharCode(0) + index, 'utf8').digest('hex').slice(0, 32)
    if (attributes.order !== index) issues.push('atomic order gap at ' + index + ' got ' + replayScalar(attributes.order))
    if (node.nodeId !== expectedId) issues.push('atomic id mismatch at ' + index)
    if (node.idempotencyKey !== 'atomic:' + key + ':' + index) issues.push('atomic idempotencyKey mismatch at ' + index)
    if (node.granularity !== 'atomic') issues.push('atomic granularity mismatch at ' + index)
    if (!replayNonEmptyText(node.kind)) issues.push('atomic kind empty at ' + index)
    if (!replayNonEmptyText(node.statement)) issues.push('atomic statement empty at ' + index)
    if (replayScalar(attributes.jobKey) !== key) issues.push('atomic jobKey mismatch at ' + index)
    if (pageId && replayScalar(attributes.pageId) !== pageId) issues.push('atomic source pageId mismatch at ' + index)
    if (replayScalar(attributes.sessionId) !== replayScalar(job && job.sessionId)) issues.push('atomic sessionId mismatch at ' + index)
    if (!Number.isInteger(node.version) || node.version < 1) issues.push('atomic version invalid at ' + index)
  }
  const allowedOwned = new Set([themeId, ...atomics.map((node) => node.nodeId)])
  const unexpected = owned.filter((node) => !allowedOwned.has(node.nodeId) || (node.nodeId !== themeId && node.granularity !== 'atomic'))
  if (unexpected.length > 0) issues.push('unexpected owned nodes: ' + unexpected.map((node) => node.nodeId).join(','))
  if (owned.length !== atomics.length + (owned.some((node) => node.nodeId === themeId) ? 1 : 0)) issues.push('owned node count mismatch')
  const ownEdges = new Map()
  const ownedIds = [...new Set([...(theme ? [themeId] : []), ...owned.map((node) => node.nodeId)])]
  if (typeof graph.outgoing === 'function') {
    for (const from of ownedIds) {
      for (const edge of graph.outgoing(from) || []) {
        if (!edge || !Array.isArray(edge.evidence) || !edge.evidence.includes(key)) continue
        ownEdges.set(edge.edgeId || (String(edge.seq) + ':' + from), edge)
      }
    }
  }
  for (const edge of ownEdges.values()) {
    if (edge.resolved === false) issues.push('unresolved owned pointer: ' + edge.role)
    if (!edge.to || typeof edge.to !== 'object') { issues.push('malformed owned pointer: ' + edge.role); continue }
    if (edge.to.kind === 'node' || edge.to.kind === 'theme') {
      if (!graph.getNode(edge.to.id)) issues.push('dangling owned pointer target: ' + edge.role)
    } else if (edge.to.kind === 'page') {
      if (!pageExists(edge.to.id)) issues.push('dangling owned pointer page: ' + edge.role)
    }
  }
  const hasEdge = (from, to, role) => {
    if (typeof graph.outgoing !== 'function') return false
    return (graph.outgoing(from) || []).some((edge) => edge && edge.from === from && edge.role === role && edge.to && edge.to.kind === to.kind && edge.to.id === to.id && Array.isArray(edge.evidence) && edge.evidence.includes(key) && edge.resolved !== false)
  }
  const requireEdge = (from, to, role, label) => { if (!hasEdge(from, to, role)) issues.push('missing pointer: ' + label) }
  if (theme && pageId) requireEdge(themeId, { kind: 'page', id: pageId }, 'source', 'theme->page source')
  for (let index = 0; index < atomics.length; index += 1) {
    const node = atomics[index]
    if (pageId) requireEdge(node.nodeId, { kind: 'page', id: pageId }, 'source', 'atomic[' + index + ']->page source')
    if (theme && node.nodeId !== themeId) requireEdge(themeId, { kind: 'node', id: node.nodeId }, 'theme', 'theme->atomic[' + index + '] theme')
    if (index + 1 < atomics.length) requireEdge(node.nodeId, { kind: 'node', id: atomics[index + 1].nodeId }, 'causal', 'atomic[' + index + ']->atomic[' + (index + 1) + '] causal')
  }
  const edgeRoles = {}
  for (const edge of ownEdges.values()) edgeRoles[String(edge.role)] = (edgeRoles[String(edge.role)] || 0) + 1
  return {
    jobKey: key, jobKeyShort: shortKey(key), ok: issues.length === 0, present, issues, themeId,
    pageId: pageId || null, atomics: atomics.length,
    themeVersion: theme && Number.isInteger(theme.version) ? theme.version : null,
    title: theme && typeof theme.title === 'string' ? theme.title : null,
    updatedAt: theme && theme.updatedAt ? String(theme.updatedAt) : null,
    consolidation: themeAttributes.consolidation || null,
    governancePresent: Boolean(themeAttributes.governance),
    edgeCount: ownEdges.size, edgeRoles,
  }
}

/**
 * opt-in 收编：先全量只读校验，再仅对通过者补队列 complete；不写节点、边或页面。
 * 返回的 receipts 可直接并入重放回执。未通过者保持 pending，由规则回退路径正常处理。
 */
export function adoptMaterializedPending({ ingest, graph, clock } = {}) {
  if (!ingest || !graph || !clock || !Number.isFinite(Number(clock.t))) throw new Error('adoptMaterializedPending requires ingest, graph and clock { t: epochMs }')
  const report = { requested: true, enabled: false, graphVerifiedBefore: false, adoptedCount: 0, adopted: [], receipts: [], rejected: [], notMaterialized: [], candidates: [] }
  let verified
  try { verified = graph.verify() } catch (error) { report.reason = 'GRAPH_VERIFY_FAILED'; report.graphError = error && error.message ? error.message : String(error); return report }
  if (!verified || verified.ok !== true) { report.reason = 'GRAPH_INVALID'; report.graphErrors = verified && Array.isArray(verified.errors) ? verified.errors : []; return report }
  report.enabled = true
  report.graphVerifiedBefore = true
  const pending = ingest.pending()
  if (pending.length === 0) return report
  let allNodes
  try { allNodes = listAllReplayNodes(graph) } catch (error) { report.enabled = false; report.reason = 'GRAPH_SCAN_FAILED'; report.graphError = error && error.message ? error.message : String(error); report.notMaterialized = pending.map((job) => job.key); return report }
  const validated = []
  for (const job of pending) {
    if (!job || !job.key) { report.rejected.push({ jobKey: job && job.key ? String(job.key) : null, issues: ['job key missing'] }); continue }
    let result
    try { result = validateMaterializedJob({ job, ingest, graph, allNodes }) }
    catch (error) { report.rejected.push({ jobKey: job.key, issues: ['validation error: ' + (error && error.message ? error.message : String(error))] }); continue }
    report.candidates.push(result)
    if (result.ok) validated.push({ job, result })
    else if (result.present) report.rejected.push({ jobKey: result.jobKey, issues: result.issues })
    else report.notMaterialized.push(result.jobKey)
  }
  const at = Number(clock.t)
  for (const { job, result } of validated) {
    try {
      const completed = ingest.complete(job.key)
      if (completed !== true) { report.rejected.push({ jobKey: job.key, issues: ['queue complete was refused'] }); continue }
    } catch (error) { report.rejected.push({ jobKey: job.key, issues: ['queue complete failed: ' + (error && error.message ? error.message : String(error))] }); continue }
    const summary = { jobKey: job.key, jobKeyShort: shortKey(job.key), source: 'existing-graph', pageId: result.pageId, atomics: result.atomics, themeVersion: result.themeVersion, title: result.title, updatedAt: result.updatedAt, consolidation: result.consolidation, governancePresent: result.governancePresent, edgeCount: result.edgeCount, edgeRoles: result.edgeRoles }
    report.adopted.push(summary)
    report.receipts.push({
      ...summarizeReceipt({ ok: true, jobKey: job.key, completed: true, source: 'existing-graph', degraded: false, atomics: result.atomics, crossEdges: Number(result.edgeRoles.cross) || 0, themeVersion: result.themeVersion }),
      adoptedExisting: true, at, atIso: new Date(at).toISOString(), pageId: result.pageId, title: result.title, edgeCount: result.edgeCount, edgeRoles: result.edgeRoles,
    })
  }
  report.adoptedCount = report.receipts.length
  return report
}

export async function runReplayLoop({ ingest, consolidator, clock, maxIterations = 500, maxClockAdvances = 200, maxBatch = 1000 } = {}) {
  if (!clock || !Number.isFinite(Number(clock.t))) throw new Error('runReplayLoop requires clock { t: epochMs }')
  const receipts = []
  let iterations = 0
  let clockAdvances = 0
  let stuckReason = null
  for (;;) {
    const pending = ingest.pending()
    if (!pending || pending.length === 0) break
    if (iterations >= maxIterations) { stuckReason = 'MAX_ITERATIONS'; break }
    if (clockAdvances > maxClockAdvances) { stuckReason = 'MAX_CLOCK_ADVANCES'; break }
    const eligible = typeof ingest.eligible === 'function' ? ingest.eligible() : pending
    if (!eligible || eligible.length === 0) {
      const due = pending.filter((job) => job && job.status === 'retry' && job.nextRetryAt !== null && job.nextRetryAt !== undefined && Number.isFinite(Number(job.nextRetryAt))).map((job) => Number(job.nextRetryAt))
      if (due.length === 0) { stuckReason = 'NO_ELIGIBLE_JOBS'; break }
      const earliest = Math.min(...due)
      const before = clock.t
      clock.t = earliest > clock.t ? earliest : clock.t + 1
      if (clock.t === before) clock.t += 1
      clockAdvances += 1
      continue
    }
    iterations += 1
    const atClock = clock.t
    const result = await consolidator.consolidatePending({ limit: Math.max(1, Math.min(eligible.length, maxBatch)) })
    const items = Array.isArray(result && result.results) ? result.results : []
    if (items.length === 0) { stuckReason = 'NO_PROGRESS'; break }
    for (const item of items) receipts.push({ ...summarizeReceipt(item), at: atClock, atIso: new Date(atClock).toISOString() })
  }
  const pendingAfter = ingest.pending()
  return {
    receipts,
    iterations,
    clockAdvances,
    virtualNow: clock.t,
    settled: pendingAfter.length === 0,
    pendingAfter: pendingAfter.length,
    stuckReason,
  }
}

function removeCopiedLocks(gamRoot) {
  const removed = []
  for (const rel of ['graph/writer.lock', 'writer.lock']) {
    const abs = path.join(gamRoot, rel)
    if (fs.existsSync(abs)) {
      fs.rmSync(abs, { recursive: true, force: true })
      removed.push(rel)
    }
  }
  return removed
}

/* ------------------------------------------------------------------ */
/* apply：备份 + 规则路径重放                                           */
/* ------------------------------------------------------------------ */

export async function applyReplay(options = {}) {
  const guard = assertReplayAllowed(options)
  const target = guard.target
  const baseNow = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now()
  if (guard.mode === 'dry-run') return planReplay(options)

  // 先只读看队列：没有活跃积压则 no-op，不备份、不碰引擎。
  const preHealth = await buildHealthReport({ dataDir: target.libraryRoot, now: baseNow, probeSessions: false, env: options.env, home: options.home })
  const initialActive = preHealth.queue.activeJobs.map((job) => ({ key: job.key, keyShort: job.keyShort, sessionId: job.sessionId, status: job.status, attempts: job.attempts, createdAtIso: job.createdAtIso }))
  if (initialActive.length === 0) {
    const hash = hashTree(target.libraryRoot)
    return {
      tool: 'gam-replay',
      version: REPLAY_TOOL_VERSION,
      mode: guard.mode,
      applied: false,
      noop: true,
      reason: 'NO_BACKLOG',
      dataDir: target.libraryRoot,
      realTarget: guard.isReal,
      generatedAt: baseNow,
      generatedAtIso: new Date(baseNow).toISOString(),
      initialActive: [],
      receipts: [],
      countsBefore: preHealth.queue.counts,
      countsAfter: preHealth.queue.counts,
      hashes: { before: hash, after: hash, unchanged: true },
      allTerminal: true,
      note: '没有活跃积压：未备份、未打开引擎写入口、未改任何文件。',
    }
  }

  const backup = createBackup({ dataDir: target.libraryRoot, now: baseNow, home: options.home })
  const beforeGamHash = backup.meta.backupGamHash
  const removedLocks = guard.isReal ? [] : removeCopiedLocks(target.gamRoot)
  const clock = { t: baseNow }
  const nowFn = () => clock.t
  let ingest = null
  let graph = null
  let engineError = null
  let loopResult = null
  let adoption = null
  let finalJobs = []
  let graphVerify = null
  let graphStats = null
  try {
    const { openIngest } = await import('../kernel/consolidate/ingest.js')
    const { openGraphStore } = await import('../kernel/graph/graph-store.js')
    const { openConsolidator } = await import('../kernel/consolidate/consolidator.js')
    ingest = openIngest({ root: target.gamRoot, sessionId: 'replay', now: nowFn })
    graph = openGraphStore({
      root: target.gamRoot,
      now: nowFn,
      resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true),
    })
    const consolidator = openConsolidator({ root: target.gamRoot, ingest, graph, llm: null, now: nowFn })
    if (options.adoptMaterialized === true) adoption = adoptMaterializedPending({ ingest, graph, clock })
    loopResult = await runReplayLoop({ ingest, consolidator, clock })
    finalJobs = ingest.jobs().map((job) => ({
      key: job.key,
      keyShort: shortKey(job.key),
      status: job.status,
      attempts: Number.isFinite(Number(job.attempts)) ? Number(job.attempts) : 0,
      lastErrorCode: job.lastError && job.lastError.code ? String(job.lastError.code) : null,
      nextRetryAt: job.nextRetryAt || null,
      quarantinedAt: job.quarantinedAt || null,
      deadLetter: job.deadLetter || null,
    }))
    graphVerify = graph.verify()
    graphStats = graph.stats()
  } catch (error) {
    engineError = { code: error && error.code ? String(error.code) : 'REPLAY_ERROR', message: error && error.message ? String(error.message) : String(error) }
  } finally {
    try { if (graph) graph.close() } catch { /* ignore */ }
    try { if (ingest) ingest.close() } catch { /* ignore */ }
  }

  const afterHealth = await buildHealthReport({ dataDir: target.libraryRoot, now: clock.t, probeSessions: false, env: options.env, home: options.home })
  const afterHash = hashTree(target.libraryRoot)
  const adoptedCount = adoption ? adoption.receipts.length : 0
  const ruleReceiptCount = loopResult && Array.isArray(loopResult.receipts) ? loopResult.receipts.length : 0
  const receipts = [...(adoption ? adoption.receipts : []), ...(loopResult ? loopResult.receipts : [])]
  const receiptKeys = new Set(receipts.map((item) => item.jobKey).filter(Boolean))
  const finalByKey = new Map(finalJobs.map((job) => [job.key, job]))
  const unsettled = []
  const missingReceipt = []
  for (const active of initialActive) {
    const final = finalByKey.get(active.key) || null
    const terminal = Boolean(final && (final.status === 'complete' || final.status === 'quarantined'))
    if (!terminal) unsettled.push({ key: active.key, keyShort: active.keyShort, status: final ? final.status : 'missing' })
    if (!receiptKeys.has(active.key)) missingReceipt.push({ key: active.key, keyShort: active.keyShort, status: final ? final.status : 'missing' })
  }
  const allTerminal = engineError === null && loopResult !== null && loopResult.settled === true && unsettled.length === 0 && missingReceipt.length === 0 && afterHealth.queue.activeBacklog === 0
  const outcomes = { complete: 0, quarantined: 0, retry: 0, other: 0 }
  for (const receipt of receipts) {
    if (receipt.outcome === 'complete') outcomes.complete += 1
    else if (receipt.outcome === 'quarantined') outcomes.quarantined += 1
    else if (receipt.outcome === 'retry') outcomes.retry += 1
    else outcomes.other += 1
  }
  return {
    tool: 'gam-replay',
    version: REPLAY_TOOL_VERSION,
    mode: guard.mode,
    applied: true,
    noop: false,
    ok: allTerminal && engineError === null,
    dataDir: target.libraryRoot,
    gamRoot: target.gamRoot,
    realTarget: guard.isReal,
    authorizedReal: guard.authorizedReal,
    generatedAt: baseNow,
    generatedAtIso: new Date(baseNow).toISOString(),
    llm: null,
    path: adoptedCount === 0 ? 'rule-fallback' : (ruleReceiptCount > 0 ? 'adopted-existing+rule-fallback' : 'adopted-existing'),
    adoption,
    backup: {
      backupRoot: backup.backupRoot,
      metaFile: backup.metaFile,
      manifestFile: backup.manifestFile,
      preReplayRootHash: backup.meta.preReplayRootHash,
      backupGamHash: beforeGamHash,
    },
    removedCopiedLocks: removedLocks,
    baseNow,
    virtualNow: clock.t,
    virtualNowIso: new Date(clock.t).toISOString(),
    clockAdvancedMs: clock.t - baseNow,
    loop: loopResult ? { iterations: loopResult.iterations, clockAdvances: loopResult.clockAdvances, virtualNow: loopResult.virtualNow, settled: loopResult.settled, pendingAfter: loopResult.pendingAfter, stuckReason: loopResult.stuckReason } : null,
    engineError,
    initialActive,
    originalActiveCount: initialActive.length,
    receipts,
    outcomes,
    finalJobs,
    countsBefore: preHealth.queue.counts,
    countsAfter: afterHealth.queue.counts,
    backlogBefore: preHealth.queue.activeBacklog,
    backlogAfter: afterHealth.queue.activeBacklog,
    oldestActiveJobBefore: preHealth.queue.oldestActiveJob,
    graph: { before: { nodesRecords: preHealth.graph.nodes.records, nodesUnique: preHealth.graph.nodes.unique, pointersRecords: preHealth.graph.pointers.records, latestNodesTs: preHealth.graph.nodes.latestTsIso, latestPointersTs: preHealth.graph.pointers.latestTsIso }, after: { nodesRecords: afterHealth.graph.nodes.records, nodesUnique: afterHealth.graph.nodes.unique, pointersRecords: afterHealth.graph.pointers.records, pointersUnique: afterHealth.graph.pointers.unique, latestNodesTs: afterHealth.graph.nodes.latestTsIso, latestPointersTs: afterHealth.graph.pointers.latestTsIso, badLines: afterHealth.graph.nodes.badLines.length + afterHealth.graph.pointers.badLines.length }, verify: graphVerify, stats: graphStats },
    hashes: { beforeRoot: backup.meta.preReplayRootHash, afterRoot: afterHash, rootChanged: afterHash.hash !== backup.meta.preReplayRootHash.hash, beforeGam: beforeGamHash, afterGam: afterHealth && target.gamRoot ? hashTree(target.gamRoot) : null },
    unsettled,
    missingReceipt,
    allTerminal,
  }
}

/* ------------------------------------------------------------------ */
/* 格式化                                                              */
/* ------------------------------------------------------------------ */

function fmtTime(ms) {
  const t = normalizeTime(ms)
  return t ? t.iso : '—'
}

export function formatPlanReport(plan) {
  const lines = []
  lines.push('GAM 副本重放计划（dry-run，只读）')
  lines.push('生成时间: ' + plan.generatedAtIso)
  lines.push('数据根: ' + plan.dataDir + (plan.realTarget ? '  [真实数据根匹配: ' + plan.matchedRealRoot + ']' : '  [非真实根/副本]'))
  lines.push('GAM: ' + plan.gamRoot)
  lines.push('全目录 hash: ' + plan.treeHash.hash + '  files=' + plan.treeHash.files + ' bytes=' + plan.treeHash.bytes)
  lines.push('队列: complete=' + plan.counts.complete + ' pending=' + plan.counts.pending + ' retry=' + plan.counts.retry + ' quarantine=' + plan.counts.quarantine + '  活跃积压=' + plan.activeBacklog)
  if (plan.oldestActiveJob) lines.push('最老活跃 job: ' + plan.oldestActiveJob.keyShort + '… 年龄=' + plan.oldestActiveJob.ageHours + 'h')
  lines.push('待重放 job (' + plan.plannedJobs.length + '):')
  for (const job of plan.plannedJobs) lines.push('  - ' + job.keyShort + '… session=' + (job.sessionId || '—') + ' status=' + job.status + ' attempts=' + job.attempts + ' created=' + (job.createdAt || '—') + ' age=' + job.ageHours + 'h')
  lines.push('要真正 apply 还需: ' + plan.requiredToApply.join(' '))
  lines.push('未打开引擎写入口、未备份、未修改任何文件。')
  return lines.join('\n') + '\n'
}

export function formatApplyReport(report) {
  const lines = []
  if (report.noop) {
    lines.push('GAM 副本重放：无需执行（无活跃积压）')
    lines.push('数据根: ' + report.dataDir)
    lines.push('全目录 hash: ' + report.hashes.before.hash + '（前后一致=' + report.hashes.unchanged + '）')
    lines.push('未备份、未打开引擎写入口、未修改任何文件。')
    return lines.join('\n') + '\n'
  }
  lines.push('GAM 副本重放演练结果（' + (report.adoption ? '旧 LLM 产物对账收编' + (report.path === 'adopted-existing' ? '，无规则回退' : ' + 规则回退') : '规则回退路径') + '，llm=null）')
  lines.push('数据根: ' + report.dataDir + (report.realTarget ? '  [真实根，已授权]' : '  [副本]'))
  lines.push('结果: ' + (report.ok ? '全部积压已收敛（成功或隔离）' : '未完全收敛/出现错误') + (report.engineError ? ' engineError=' + report.engineError.code + ': ' + report.engineError.message : ''))
  lines.push('备份: ' + report.backup.backupRoot)
  lines.push('  preReplayRootHash: ' + report.backup.preReplayRootHash.hash + ' (files=' + report.backup.preReplayRootHash.files + ', bytes=' + report.backup.preReplayRootHash.bytes + ')')
  lines.push('  gam manifest hash: ' + report.backup.backupGamHash.hash + ' (files=' + report.backup.backupGamHash.files + ')')
  if (report.removedCopiedLocks && report.removedCopiedLocks.length) lines.push('  备份后清理副本内陈旧锁: ' + report.removedCopiedLocks.join(', '))
  lines.push('时钟: base=' + fmtTime(report.baseNow) + ' virtualNow=' + fmtTime(report.virtualNow) + ' 前进=' + Math.round(report.clockAdvancedMs / 1000) + 's')
  lines.push('计数 前→后: complete ' + report.countsBefore.complete + '→' + report.countsAfter.complete + ', pending ' + report.countsBefore.pending + '→' + report.countsAfter.pending + ', retry ' + report.countsBefore.retry + '→' + report.countsAfter.retry + ', quarantine ' + report.countsBefore.quarantine + '→' + report.countsAfter.quarantine + '  (活跃积压 ' + report.backlogBefore + '→' + report.backlogAfter + ')')
  lines.push('回执: ' + report.receipts.length + ' 条 (complete=' + report.outcomes.complete + ', quarantined=' + report.outcomes.quarantined + ', retry=' + report.outcomes.retry + ', other=' + report.outcomes.other + ')')
  for (const r of report.receipts) {
    if (r.ok) lines.push('  - ' + r.jobKeyShort + '… → ' + r.outcome + ' source=' + (r.source || '—') + ' atomics=' + (r.atomics ?? '—') + ' degraded=' + r.degraded + ' at=' + fmtTime(r.at))
    else lines.push('  - ' + r.jobKeyShort + '… → ' + r.outcome + ' error=' + (r.errorCode || '—') + ' attempts=' + (r.attempts ?? '—') + ' retryable=' + r.retryable + ' nextRetryAt=' + (r.nextRetryAtIso || '—') + ' at=' + fmtTime(r.at))
  }
  if (report.adoption) {
    const adoption = report.adoption
    lines.push('旧产物收编: adopted=' + adoption.adoptedCount + ', rejected=' + adoption.rejected.length + ', notMaterialized=' + adoption.notMaterialized.length + ', graphVerifiedBefore=' + adoption.graphVerifiedBefore)
    for (const item of adoption.adopted) lines.push('  - ' + item.jobKeyShort + '… → existing-graph theme=' + (item.themeVersion ?? '—') + ' atomics=' + item.atomics + ' edges=' + item.edgeCount + ' governancePresent=' + item.governancePresent)
    for (const item of adoption.rejected) lines.push('  - ' + String(item.jobKey).slice(0, 12) + '… 拒绝收编: ' + item.issues.join('; '))
  }
  if (report.unsettled && report.unsettled.length) lines.push('未终态 job: ' + report.unsettled.map((u) => u.keyShort + ':' + u.status).join(', '))
  if (report.missingReceipt && report.missingReceipt.length) lines.push('缺回执 job: ' + report.missingReceipt.map((u) => u.keyShort).join(', '))
  lines.push('图 前→后: nodes records ' + report.graph.before.nodesRecords + '→' + report.graph.after.nodesRecords + ', pointers ' + report.graph.before.pointersRecords + '→' + report.graph.after.pointersRecords + ', verify=' + (report.graph.verify ? (report.graph.verify.ok ? 'ok' : 'FAILED') : '未验证') + (report.graph.stats ? ' (nodes=' + report.graph.stats.nodes + ', edges=' + report.graph.stats.edges + ', unresolved=' + report.graph.stats.unresolved + ')' : ''))
  lines.push('全目录 hash: 前=' + report.hashes.beforeRoot.hash + ' 后=' + report.hashes.afterRoot.hash + '  changed=' + report.hashes.rootChanged)
  lines.push('回滚: node tools/gam-replay.mjs rollback --data-dir <' + report.dataDir + '> --backup <' + report.backup.backupRoot + '> --apply --confirm-copy <' + report.dataDir + '>')
  return lines.join('\n') + '\n'
}

export function formatRollbackReport(result) {
  const lines = []
  if (result.mode === 'rollback-dry-run') {
    lines.push('GAM 回滚演练计划（只读）')
    lines.push('数据根: ' + result.dataDir)
    lines.push('备份: ' + result.backupRoot + ' (备份 gam hash 校验=' + result.backupVerified + ')')
    lines.push('期望还原后的全目录 hash: ' + result.expectedRestoredRootHash.hash + ' (files=' + result.expectedRestoredRootHash.files + ', bytes=' + result.expectedRestoredRootHash.bytes + ')')
    lines.push('当前全目录 hash: ' + result.currentRootHash.hash + '  与目标一致=' + (result.currentRootHash.hash === result.expectedRestoredRootHash.hash))
    lines.push('加 --apply 与副本确认后才还原；未修改任何文件。')
    return lines.join('\n') + '\n'
  }
  lines.push('GAM 回滚结果')
  lines.push('数据根: ' + result.dataDir)
  lines.push('备份来源: ' + result.backupRoot)
  lines.push('还原后全目录 hash: ' + result.postRestoreRootHash.hash + ' (files=' + result.postRestoreRootHash.files + ', bytes=' + result.postRestoreRootHash.bytes + ')')
  lines.push('期望回滚前 hash: ' + result.expectedRestoredRootHash.hash + '  一致=' + result.hashMatch)
  lines.push('回滚 meta: ' + result.rollbackMetaFile)
  return lines.join('\n') + '\n'
}

/* ------------------------------------------------------------------ */
/* CLI                                                                 */
/* ------------------------------------------------------------------ */

export function parseReplayArgs(argv) {
  const out = { command: 'plan', dataDir: null, json: false, apply: false, confirmCopy: null, authorizeRealReplay: false, confirmRealReplay: null, adoptMaterialized: false, now: null, backup: null, help: false }
  const args = Array.isArray(argv) ? argv.slice() : []
  const takeValue = (index, flag) => {
    if (index >= args.length) throw new Error(flag + ' requires a value')
    return args[index]
  }
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === 'plan' || arg === 'rollback' || arg === 'hash') { out.command = arg; continue }
    if (arg === '--json') { out.json = true; continue }
    if (arg === '--apply') { out.apply = true; continue }
    if (arg === '--adopt-materialized') { out.adoptMaterialized = true; continue }
    if (arg === '--authorize-real-replay') { out.authorizeRealReplay = true; continue }
    if (arg === '--help' || arg === '-h') { out.help = true; continue }
    if (arg === '--data-dir') { out.dataDir = takeValue(++i, arg); continue }
    if (arg.startsWith('--data-dir=')) { out.dataDir = arg.slice('--data-dir='.length); continue }
    if (arg === '--confirm-copy') { out.confirmCopy = takeValue(++i, arg); continue }
    if (arg.startsWith('--confirm-copy=')) { out.confirmCopy = arg.slice('--confirm-copy='.length); continue }
    if (arg === '--confirm-real-replay') { out.confirmRealReplay = takeValue(++i, arg); continue }
    if (arg.startsWith('--confirm-real-replay=')) { out.confirmRealReplay = arg.slice('--confirm-real-replay='.length); continue }
    if (arg === '--now') { out.now = Number(takeValue(++i, arg)); if (!Number.isFinite(out.now)) throw new Error('--now requires epoch ms'); continue }
    if (arg.startsWith('--now=')) { out.now = Number(arg.slice('--now='.length)); if (!Number.isFinite(out.now)) throw new Error('--now requires epoch ms'); continue }
    if (arg === '--backup') { out.backup = takeValue(++i, arg); continue }
    if (arg.startsWith('--backup=')) { out.backup = arg.slice('--backup='.length); continue }
    throw new Error('unknown argument: ' + arg)
  }
  return out
}

export async function main(argv = process.argv.slice(2), io = { stdout: process.stdout, stderr: process.stderr }) {
  let cli
  try { cli = parseReplayArgs(argv) } catch (error) { io.stderr.write(String(error.message || error) + '\n' + REPLAY_USAGE + '\n'); return 2 }
  if (cli.help) { io.stdout.write(REPLAY_USAGE + '\n'); return 0 }
  if (cli.adoptMaterialized && !(cli.apply && cli.command === 'plan')) { io.stderr.write('--adopt-materialized requires --apply (plan apply only)\n'); return 2 }
  if (!cli.dataDir) {
    if (cli.command === 'hash') { const resolved = resolveDataDir(); cli.dataDir = resolved.dataDir } else { io.stderr.write('--data-dir <path> is required\n' + REPLAY_USAGE + '\n'); return 2 }
  }
  const emit = (obj, text) => io.stdout.write(cli.json ? JSON.stringify(obj, null, 2) + '\n' : text)
  try {
    if (cli.command === 'hash') {
      const target = normalizeTarget(cli.dataDir)
      const summary = hashTree(fs.existsSync(path.join(target.libraryRoot, 'gam')) ? target.libraryRoot : target.dataDirInput)
      emit(summary, 'hash: ' + summary.hash + '\nroot: ' + summary.root + '\nexists=' + summary.exists + ' files=' + summary.files + ' dirs=' + summary.dirs + ' bytes=' + summary.bytes + '\n')
      return 0
    }
    if (cli.command === 'rollback') {
      if (!cli.backup) { io.stderr.write('rollback requires --backup <backupDir>\n'); return 2 }
      const result = restoreBackup({ dataDir: cli.dataDir, backup: cli.backup, apply: cli.apply, now: cli.now === null ? undefined : cli.now, confirmCopy: cli.confirmCopy, authorizeRealReplay: cli.authorizeRealReplay, confirmRealReplay: cli.confirmRealReplay, applyFlag: cli.apply })
      emit(result, formatRollbackReport(result))
      if (result.mode === 'rollback-apply' && result.ok !== true) return 1
      return 0
    }
    if (cli.apply) {
      const report = await applyReplay({ dataDir: cli.dataDir, apply: true, adoptMaterialized: cli.adoptMaterialized, now: cli.now === null ? undefined : cli.now, confirmCopy: cli.confirmCopy, authorizeRealReplay: cli.authorizeRealReplay, confirmRealReplay: cli.confirmRealReplay })
      emit(report, formatApplyReport(report))
      if (report.noop) return 0
      return report.ok ? 0 : 1
    }
    const plan = await planReplay({ dataDir: cli.dataDir, now: cli.now === null ? undefined : cli.now })
    emit(plan, formatPlanReport(plan))
    return 0
  } catch (error) {
    if (error instanceof ReplayRefusalError || (error && typeof error.code === 'string' && error.name === 'ReplayRefusalError')) {
      const payload = { refused: true, code: error.code, message: error.message, readOnly: true, wroteAnything: false, detail: error.detail || null }
      if (cli.json) io.stdout.write(JSON.stringify(payload, null, 2) + '\n')
      else io.stderr.write(error.message + '\n')
      return 3
    }
    const payload = { error: true, code: error && error.code ? String(error.code) : 'REPLAY_ERROR', message: error && error.message ? String(error.message) : String(error) }
    if (cli.json) io.stdout.write(JSON.stringify(payload, null, 2) + '\n')
    else io.stderr.write(payload.message + '\n')
    return 1
  }
}

const isMain = (() => {
  try { return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) } catch { return false }
})()

if (isMain) {
  main().then((code) => { if (code) process.exitCode = code }).catch((error) => { process.stderr.write((error && error.stack ? error.stack : String(error)) + '\n'); process.exitCode = 1 })
}
