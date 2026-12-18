#!/usr/bin/env node
/**
 * P5 72h 观测探针（只读）。
 *
 * 固定 20 条查询跑 exp_recall，输出 P50/P95、模式分布、图状态、quarantine
 * 与 plugin-apply.log 错误计数；--snapshot 对数据目录（排除 .cache/.tmp/*.lock）
 * 做前后 sha256 对比，用于证明探测本身不写库。
 *
 * 用法：
 *   node eval/p5/observe.mjs --data-dir C:/Users/yh/WorkDeepSeek/.exp --mode legacy --snapshot --out _tmp/p5/observe-baseline.jsonl
 *   node eval/p5/observe.mjs --data-dir C:/Users/yh/WorkDeepSeek/.exp --mode graph --out _tmp/p5/observe-0h.jsonl
 *
 * 约束：readOnly:true + usageLog:false + autoRecord:false；不写 retrievals/adoptions，
 * 不写 usage。宿主正在运行时 snapshot 可能包含宿主写入，不要把它当探针写库证据。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { buildTools } from '../../kernel/tools.js'
import { openGraphStore } from '../../kernel/graph/graph-store.js'

const QUERIES = [
  'Windows 上 Access is denied 到底是文件被占用还是路径不存在，要不要重试',
  '给带内嵌 git 仓的目录整树搬迁后怎么一次性提交，git add -A 报 does not have a commit checked out',
  '用改文件工具改带 BOM 的 PowerShell 脚本后中文乱码报运算符错误，怎么恢复 BOM',
  '本机没有 PowerPoint 和 WPS，怎么检查课件版式有没有重叠和越界',
  'DSH 在旧工作区留下的沙箱 ACL（Everyone Deny DELETE_CHILD、Low IL）怎么回收，文件要保留',
  'EigenFlux 心跳上传 attention 批次一直报 unknown field，payload 契约到底怎么写',
  '在 MSYS bash 里调用 eigenflux.exe 传 JSON 参数总被吞引号，正确调用方式是什么',
  'DSH 定时任务投递到新会话能不能带完全权限，怎么用会话日志验证',
  '内嵌空 git 仓库导致 git add 失败，.gitignore 要补哪些目录',
  '沙箱 ACL 回收时大目录 Set-Acl 很慢，怎么判断是卡死还是正常传播',
  'eigenflux 报 fork/exec Access is denied，到底是没装还是权限问题',
  '课件预览 PNG 和 pptx 怎么共用一套英寸坐标 DSL，字体大小怎么换算',
  'GAM 重构计划里 P0 基线三数和验收口径是什么',
  '系统怎么记住用户身份和跨会话的长期记忆，不丢原话',
  'DSH 宿主通道怎么探测 ctx.llm 和会话读取 API',
  '本地 bi-encoder 和 cross-encoder 模型怎么在 CPU 上跑推理',
  'GAM 的事件页 page 和原子节点是怎么组织和回读的',
  '记忆巩固 consolidation 什么时候触发，会不会改写原话',
  '图召回 graph retrieval 的 top-3 结果怎么映射回经验候选',
  '迁移备份和发布包怎么核验版本与文件清单',
]
const WARMUP = '预热查询：Windows 文件操作'

function argValue(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  if (index < 0) return fallback
  const value = process.argv[index + 1]
  if (value === undefined || value.startsWith('--')) return true
  return value
}

function round3(value) {
  return Number(Number(value).toFixed(3))
}

function percentile(values, p) {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1))
  return round3(sorted[index])
}

function walkFiles(root, current, out) {
  const dir = current === '' ? root : path.join(root, current)
  let entries = []
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const relative = current === '' ? entry.name : path.join(current, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === '.cache' || entry.name === '.tmp') continue
      walkFiles(root, relative, out)
      continue
    }
    if (!entry.isFile()) continue
    if (entry.name.endsWith('.lock')) continue
    out.push(relative.split(path.sep).join('/'))
  }
  return out
}

function snapshot(root) {
  const result = {}
  for (const relative of walkFiles(root, '', [])) {
    try {
      result[relative] = crypto.createHash('sha256').update(fs.readFileSync(path.join(root, relative))).digest('hex')
    } catch {
      // 读不到的文件不纳入快照。
    }
  }
  return result
}

function diffSnapshot(before, after) {
  const added = []
  const removed = []
  const changed = []
  for (const key of Object.keys(after)) {
    if (!(key in before)) added.push(key)
    else if (before[key] !== after[key]) changed.push(key)
  }
  for (const key of Object.keys(before)) {
    if (!(key in after)) removed.push(key)
  }
  return { added, removed, changed, total: added.length + removed.length + changed.length }
}

function countFiles(dir) {
  if (!fs.existsSync(dir)) return 0
  return walkFiles(dir, '', []).length
}

function auditSummary(dataDir) {
  const file = path.join(dataDir, 'plugin-apply.log')
  if (!fs.existsSync(file)) return { exists: false }
  const lines = String(fs.readFileSync(file, 'utf8')).split(/\r?\n/u).filter((line) => line !== '')
  return {
    exists: true,
    lines: lines.length,
    failed: lines.filter((line) => line.includes('failed:')).length,
    last: lines.slice(-5),
  }
}

function graphSummary(dataDir) {
  const gamRoot = path.join(dataDir, 'gam')
  const nodesFile = path.join(gamRoot, 'graph', 'nodes.jsonl')
  const quarantineDir = path.join(gamRoot, 'graph', 'quarantine')
  const pagesDir = path.join(gamRoot, 'pages')
  const summary = {
    gamExists: fs.existsSync(gamRoot),
    graphData: fs.existsSync(nodesFile),
    pages: countFiles(pagesDir),
    quarantine: countFiles(quarantineDir),
  }
  if (!summary.graphData) return summary
  let store = null
  try {
    store = openGraphStore({ root: gamRoot, lock: false })
    summary.stats = store.stats()
    summary.verify = store.verify()
  } catch (error) {
    summary.error = error && error.message ? error.message : String(error)
  } finally {
    try {
      if (store) store.close()
    } catch {
      // 关闭失败不影响观测。
    }
  }
  return summary
}

const rawDataDir = argValue('data-dir', process.env.GAM_DATA_DIR || '')
if (typeof rawDataDir !== 'string' || rawDataDir === '') {
  console.error('--data-dir is required')
  process.exit(2)
}
const dataDir = path.resolve(rawDataDir)
if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) {
  console.error('data dir not found: ' + dataDir)
  process.exit(2)
}

const mode = String(argValue('mode', 'graph'))
if (mode !== 'graph' && mode !== 'legacy') {
  console.error('--mode must be graph or legacy')
  process.exit(2)
}
const reps = Math.max(1, Math.min(50, Number(argValue('reps', 5)) || 5))
const warmup = Math.max(0, Math.min(20, Number(argValue('warmup', 3)) || 0))
const label = String(argValue('label', mode))
const outFile = argValue('out', '')
const snapshotEnabled = process.argv.includes('--snapshot')

const config = {
  dataDir,
  autoBind: false,
  autoRecord: false,
  skillAutoDraft: false,
  usageLog: false,
  readOnly: true,
  graphRetrieval: mode === 'graph',
  legacyRanking: mode === 'legacy',
  gamRerank: 'off',
  slimRecall: true,
}

const toolList = buildTools((definition) => definition, config)
const recall = toolList.find((tool) => tool.name === 'engram_recall' || tool.name === 'exp_recall')
if (!recall) {
  console.error('exp_recall not found')
  process.exit(2)
}

function call(intent) {
  const started = performance.now()
  const result = recall.execute({ intent, limit: 3 }, {})
  return { ms: round3(performance.now() - started), result }
}

const before = snapshotEnabled ? snapshot(dataDir) : null
for (let index = 0; index < warmup; index += 1) {
  try {
    call(WARMUP)
  } catch {
    // 预热失败不阻断主测量。
  }
}

const samples = []
const perQuery = []
const modeCounts = {}
let empty = 0
let failures = 0
for (const query of QUERIES) {
  const local = []
  for (let index = 0; index < reps; index += 1) {
    try {
      const { ms, result } = call(query)
      samples.push(ms)
      local.push(ms)
      const resultMode = String(result.mode || 'unknown')
      modeCounts[resultMode] = (modeCounts[resultMode] || 0) + 1
      if ((result.candidates || []).length === 0 && (result.memories || []).length === 0) empty += 1
    } catch (error) {
      failures += 1
      console.error('query failed: ' + query + ': ' + (error && error.message ? error.message : String(error)))
    }
  }
  perQuery.push({
    query,
    n: local.length,
    p50: percentile(local, 0.5),
    p95: percentile(local, 0.95),
  })
}

const latency = samples.length === 0 ? null : {
  n: samples.length,
  min: round3(Math.min(...samples)),
  p50: percentile(samples, 0.5),
  p90: percentile(samples, 0.9),
  p95: percentile(samples, 0.95),
  max: round3(Math.max(...samples)),
  mean: round3(samples.reduce((sum, value) => sum + value, 0) / samples.length),
}
const after = snapshotEnabled ? snapshot(dataDir) : null
const record = {
  capturedAt: new Date().toISOString(),
  label,
  mode,
  dataDir,
  config: {
    readOnly: true,
    usageLog: false,
    autoRecord: false,
    graphRetrieval: config.graphRetrieval,
    legacyRanking: config.legacyRanking,
  },
  queries: QUERIES.length,
  reps,
  warmup,
  samples: samples.length,
  failures,
  latency,
  modeCounts,
  empty,
  perQuery,
  graph: graphSummary(dataDir),
  audit: auditSummary(dataDir),
  snapshot: snapshotEnabled ? {
    files: Object.keys(before).length,
    unchanged: diffSnapshot(before, after).total === 0,
    diff: diffSnapshot(before, after),
  } : null,
}

if (typeof outFile === 'string' && outFile !== '') {
  const target = path.resolve(outFile)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.appendFileSync(target, JSON.stringify(record) + '\n', 'utf8')
}
console.log(JSON.stringify(record, null, 2))
process.exitCode = failures > 0 ? 1 : 0