#!/usr/bin/env node
/**
 * 0.29/0.30 离线 A/B：用经验库自身 intent 做同词金标集。
 * - tagrank：A=tagRank off（不加标签），B=tagRank on（自动 queryTags + tagBonusOnly）
 * - routing：A=on，B=off（两者都开标签加分）
 * 指标：Recall@5、无关候选占比（Top5 证据与 query 无共享词/信号）。
 * 用法：node tools/eval-policy.mjs [--data-dir <dir>] [--mode tagrank|routing|both] [--limit 5] [--max 200]
 */
import fs from 'node:fs'
import path from 'node:path'
import { readStore } from '../kernel/store.js'
import { rankExperiences } from '../kernel/store.js'
import { extractQueryTags } from '../kernel/tag-registry.js'
import { sharesSignal } from '../kernel/retrieval.js'

function arg(name, fallback) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : fallback
}
const dataDir = String(arg('--data-dir', 'C:/Users/yh/WorkDeepSeek/.exp'))
const mode = String(arg('--mode', 'both'))
const limit = Math.max(1, Number(arg('--limit', '5')) || 5)
const maxQueries = Math.max(1, Number(arg('--max', '200')) || 200)

const store = readStore(dataDir)
const rows = store.experiences.filter((row) => row && !row.deleted_at && !row.superseded_by && !row.retired_at && String(row.intent || '').trim() !== '')
const queries = []
const seen = new Set()
for (const row of rows) {
  const intent = String(row.intent).trim()
  if (seen.has(intent)) continue
  seen.add(intent)
  queries.push({ intent, expected: String(row.id) })
  if (queries.length >= maxQueries) break
}

function evaluate(modeName, optionsFor) {
  let hits = 0
  let irrelevant = 0
  let totalEvidence = 0
  for (const query of queries) {
    const options = optionsFor(query.intent)
    const result = rankExperiences(store, query.intent, limit, options)
    const candidates = Array.isArray(result.candidates) ? result.candidates : []
    const ids = candidates.flatMap((candidate) => (candidate.evidence || []).map((evidence) => String(evidence.id)))
    if (ids.includes(query.expected)) hits += 1
    for (const candidate of candidates) {
      for (const evidence of candidate.evidence || []) {
        totalEvidence += 1
        const row = store.experiences.find((item) => String(item.id) === String(evidence.id))
        if (row !== undefined && !sharesSignal(query.intent, { intent: row.intent, action: row.action, context: row.context })) irrelevant += 1
      }
    }
  }
  return {
    mode: modeName,
    queries: queries.length,
    recallAtK: queries.length === 0 ? 0 : Math.round((hits / queries.length) * 1e4) / 1e4,
    irrelevantRatio: totalEvidence === 0 ? 0 : Math.round((irrelevant / totalEvidence) * 1e4) / 1e4,
  }
}

const baseFor = (routing) => () => ({ routing, context: [], rankBlend: true })
const taggedFor = (routing) => (intent) => {
  const tags = extractQueryTags(intent)
  return { routing, context: [], rankBlend: true, tagBonusOnly: tags.object.length + tags.action.length > 0, tagQuery: { object: tags.object, action: tags.action } }
}

const out = {}
if (mode === 'tagrank' || mode === 'both') {
  out.tagRankOff = evaluate('tagRank=off', baseFor('on'))
  out.tagRankOn = evaluate('tagRank=on', taggedFor('on'))
}
if (mode === 'routing' || mode === 'both') {
  out.routingOn = evaluate('routing=on', taggedFor('on'))
  out.routingOff = evaluate('routing=off', taggedFor('off'))
}
const report = { generatedAt: new Date().toISOString(), dataDir, queries: queries.length, ...out }
try {
  const cacheDir = path.join(dataDir, '.cache')
  fs.mkdirSync(cacheDir, { recursive: true })
  fs.writeFileSync(path.join(cacheDir, 'ab-report.json'), JSON.stringify(report, null, 2) + '\n', 'utf8')
} catch { /* 报告写不了不影响 A/B 输出 */ }
console.log(JSON.stringify(report, null, 2))
