#!/usr/bin/env node
/**
 * 0.46.0 A3：离线召回度量（同词金标，只读副本）。
 *
 * 查询集：可见经验按 intent 去重，expected = 同 intent 里 ts 最新的一条（同 ts 取 id 小者）。
 * 指标：Hit@5（主）、MRR@5、无关率（Top5 证据与 query 无共享信号）、P50（毫秒）。
 * 档位：--modes auto,advantage,evidence,blend 四档都跑；每档只调用 rankExperiences，
 *       不做 routing / tagRank 对比（0.46 已不靠它们）。
 *
 * 数据安全：--data-dir 与 --out 必须落在仓库 _tmp/ 下，否则 exit 2；绝不写真实 .exp。
 * 用法：node tools/eval-policy.mjs --data-dir _tmp/exp-eval-046/copy --out _tmp/exp-eval-046/report.json
 *
 * 本文件同时导出纯函数（runCli / evaluateMode / prepareQueries），便于单测直接调用：
 * 沙箱里测试进程 spawn 子进程会 EPERM，所以 CLI 不在测试里靠 spawn 验证。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { rankExperiences, readStore } from '../kernel/store.js'
import { sharesSignal, stateOf } from '../kernel/retrieval.js'

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const MODES = Object.freeze(['auto', 'advantage', 'evidence', 'blend'])

class EvalPolicyError extends Error {
  constructor(message) {
    super(message)
    this.name = 'EvalPolicyError'
    this.exitCode = 2
  }
}

function argOf(argv, name, fallback) {
  const index = argv.indexOf(name)
  return index >= 0 ? argv[index + 1] : fallback
}

/** 只接受 <repoRoot>/_tmp/<something>，拒绝真实库、仓库外路径与 _tmp 根本身。 */
export function insideTmp(target, repoRoot = REPO_ROOT) {
  const tmpRoot = path.join(repoRoot, '_tmp')
  const resolved = path.resolve(repoRoot, String(target || ''))
  if (resolved === tmpRoot || !resolved.startsWith(tmpRoot + path.sep)) return null
  return resolved
}

/** 可见行按 intent 去重；expected = ts 最新，同 ts 取 id 小者。按 intent 排序保证可复现。 */
export function prepareQueries(store, maxQueries = 200) {
  const visible = (Array.isArray(store.experiences) ? store.experiences : [])
    .filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at && String(row.intent || '').trim() !== '')
  const expectedByIntent = new Map()
  for (const row of visible) {
    const intent = String(row.intent).trim()
    const ts = String(row.ts || '')
    const id = String(row.id || '')
    const current = expectedByIntent.get(intent)
    if (current === undefined || ts > current.ts || (ts === current.ts && id < current.id)) {
      expectedByIntent.set(intent, { ts, id })
    }
  }
  return [...expectedByIntent.entries()]
    .map(([intent, expected]) => ({ intent, expected: expected.id }))
    .sort((left, right) => left.intent.localeCompare(right.intent))
    .slice(0, Math.max(1, maxQueries))
}

function percentile50(samples) {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil(sorted.length * 0.5) - 1)
  return sorted[index]
}

export function evaluateMode(store, queries, mode, limit = 5) {
  const samples = []
  let hitAt5 = 0
  let reciprocal = 0
  let irrelevant = 0
  let totalEvidence = 0
  let totalCandidates = 0
  for (const query of queries) {
    const started = process.hrtime.bigint()
    const result = rankExperiences(store, query.intent, limit, { retrievalMode: mode, context: [], rankBlend: true })
    samples.push(Number(process.hrtime.bigint() - started) / 1e6)
    const candidates = (Array.isArray(result.candidates) ? result.candidates : []).slice(0, limit)
    totalCandidates += candidates.length
    let foundAt = 0
    candidates.forEach((candidate, candidateIndex) => {
      const evidence = Array.isArray(candidate.evidence) ? candidate.evidence : []
      const ids = evidence.map((item) => String(item.id))
      if (foundAt === 0 && ids.includes(query.expected)) foundAt = candidateIndex + 1
      for (const item of evidence) {
        totalEvidence += 1
        const row = store.experiences.find((entry) => String(entry.id) === String(item.id))
        if (row === undefined) continue
        if (!sharesSignal(stateOf(query.intent), stateOf(row.intent, row.action))) irrelevant += 1
      }
    })
    if (foundAt > 0) {
      hitAt5 += 1
      reciprocal += 1 / foundAt
    }
  }
  const count = queries.length
  return {
    mode,
    queries: count,
    hitAt5: count === 0 ? 0 : Math.round((hitAt5 / count) * 1e4) / 1e4,
    mrrAt5: count === 0 ? 0 : Math.round((reciprocal / count) * 1e4) / 1e4,
    irrelevantRatio: totalEvidence === 0 ? 0 : Math.round((irrelevant / totalEvidence) * 1e4) / 1e4,
    p50Ms: Math.round(percentile50(samples) * 100) / 100,
    totalCandidates,
    totalEvidence,
  }
}

function resolveHead(repoRoot) {
  try {
    const head = fs.readFileSync(path.join(repoRoot, '.git', 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref: ')) return head
    return fs.readFileSync(path.join(repoRoot, '.git', head.slice(5)), 'utf8').trim()
  } catch {
    return null
  }
}

/**
 * CLI 主逻辑，不调用 process.exit，返回 { code, report?, message? }。
 * 测试直接调用它验证 exit 2 契约，避免 spawn。
 */
export function runCli(argv = process.argv.slice(2), { repoRoot = REPO_ROOT } = {}) {
  try {
    const dataDir = insideTmp(argOf(argv, '--data-dir', ''), repoRoot)
    if (dataDir === null) throw new EvalPolicyError('--data-dir 必须是仓库 _tmp/ 下的副本目录（拒绝真实库与仓库外路径）')
    if (!fs.existsSync(dataDir) || !fs.statSync(dataDir).isDirectory()) {
      throw new EvalPolicyError(`--data-dir 不存在或不是目录：${dataDir}`)
    }
    const outPath = insideTmp(argOf(argv, '--out', path.join(repoRoot, '_tmp', 'eval-policy-report.json')), repoRoot)
    if (outPath === null) throw new EvalPolicyError('--out 必须写在仓库 _tmp/ 下')

    const limit = Math.max(1, Math.min(20, Number(argOf(argv, '--limit', '5')) || 5))
    const maxQueries = Math.max(1, Number(argOf(argv, '--max', '200')) || 200)
    const modesArg = String(argOf(argv, '--modes', MODES.join(','))).split(',').map((item) => item.trim()).filter(Boolean)
    if (modesArg.length === 0) throw new EvalPolicyError('--modes 不能为空')
    for (const mode of modesArg) {
      if (!MODES.includes(mode)) throw new EvalPolicyError(`未知档位：${mode}（可选 ${MODES.join('/')}）`)
    }

    const manifestPath = path.join(dataDir, 'manifest.json')
    if (!fs.existsSync(manifestPath)) throw new EvalPolicyError(`副本缺 manifest.json：${manifestPath}`)
    const manifestSha256 = crypto.createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex')

    const store = readStore(dataDir)
    const queries = prepareQueries(store, maxQueries)
    const report = {
      generatedAt: new Date().toISOString(),
      dataDir,
      manifestSha256,
      node: process.version,
      head: resolveHead(repoRoot),
      limit,
      queryCount: queries.length,
      modes: Object.fromEntries(modesArg.map((mode) => [mode, evaluateMode(store, queries, mode, limit)])),
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true })
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n', 'utf8')
    return { code: 0, report }
  } catch (error) {
    if (error instanceof EvalPolicyError) return { code: error.exitCode, message: error.message }
    return { code: 1, message: error && error.message ? error.message : String(error) }
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : ''
if (invokedPath === fileURLToPath(import.meta.url)) {
  const result = runCli()
  if (result.code !== 0) {
    console.error(`eval-policy: ${result.message}`)
    process.exit(result.code)
  }
  console.log(JSON.stringify(result.report, null, 2))
}
