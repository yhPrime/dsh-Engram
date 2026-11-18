#!/usr/bin/env node
/**
 * 0.27.0 P0 迁移：旧分片布局（buckets/ty_*.jsonl）→ 分族布局（library/<typeId>/<族>.jsonl）。
 *
 * 用法：
 *   node tools/migrate-family-layout.mjs --data-dir <dir> [--dry-run]
 *
 * 安全：只改 .exp 内部布局，不动经验内容；先备份请自行复制整库（或先用副本验证）。
 * 会做迁移前后一致性校验（id 集合、条数、除 family 外字段的 JSON 全等），不一致即非零退出。
 */
import fs from 'node:fs'
import path from 'node:path'

import { readStore, writeStore } from '../kernel/store.js'
import { facetOf, ensureTagOverrides } from '../kernel/tag-registry.js'
import { familyOf, FAMILY_LAYOUT } from '../kernel/shard-store.js'

const args = process.argv.slice(2)
function argValue(name) {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : undefined
}
const dataDir = String(argValue('--data-dir') || '').trim()
const dryRun = args.includes('--dry-run')

if (dataDir === '') {
  console.error('用法：node tools/migrate-family-layout.mjs --data-dir <dir> [--dry-run]')
  process.exit(2)
}
if (!fs.existsSync(path.join(dataDir, 'manifest.json'))) {
  console.error(`不是经验库目录（缺 manifest.json）：${dataDir}`)
  process.exit(2)
}

ensureTagOverrides(dataDir)
const before = readStore(dataDir)
const rows = Array.isArray(before.experiences) ? before.experiences : []

function familyOfRow(row) {
  if (typeof row.family === 'string' && row.family.trim() !== '') return row.family.trim()
  const tags = Array.isArray(row.context) ? row.context : []
  for (const tag of tags) {
    if (facetOf(tag) === 'action') return String(tag)
  }
  return ''
}

const counts = new Map()
const assigned = rows.map((row) => {
  const family = familyOfRow(row)
  if (family === '') {
    counts.set('未分族', (counts.get('未分族') || 0) + 1)
    return row
  }
  counts.set(family, (counts.get(family) || 0) + 1)
  return row.family === family ? row : { ...row, family }
})

console.log(`[migrate] 经验 ${rows.length} 条；族分布：${JSON.stringify([...counts.entries()].sort((a, b) => b[1] - a[1]))}`)
if (dryRun) {
  console.log('[migrate] dry-run：只统计，不写盘')
  process.exit(0)
}

const next = { ...before, experiences: assigned }
writeStore(dataDir, next, { layout: FAMILY_LAYOUT })

const after = readStore(dataDir)
const afterRows = Array.isArray(after.experiences) ? after.experiences : []

function stripFamily(row) {
  const copy = { ...row }
  delete copy.family
  return copy
}
const beforeById = new Map(rows.map((row) => [String(row.id), stripFamily(row)]))
const afterById = new Map(afterRows.map((row) => [String(row.id), stripFamily(row)]))

const problems = []
if (beforeById.size !== afterById.size) problems.push(`条数不一致：迁移前 ${beforeById.size} / 迁移后 ${afterById.size}`)
for (const [id, left] of beforeById) {
  const right = afterById.get(id)
  if (right === undefined) { problems.push(`迁移后缺失 ${id}`); continue }
  if (JSON.stringify(left) !== JSON.stringify(right)) problems.push(`字段不一致 ${id}`)
}
for (const id of afterById.keys()) if (!beforeById.has(id)) problems.push(`迁移后多出 ${id}`)

const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
const families = [...new Set((manifest.buckets || []).map((bucket) => String(bucket.family || '')))]
console.log(JSON.stringify({
  layout: manifest.layout,
  schema: manifest.schema,
  buckets: (manifest.buckets || []).length,
  families: families.length,
  unfiled: (manifest.buckets || []).filter((bucket) => bucket.family === '未分族').reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0),
  problems: problems.slice(0, 10),
  problemsCount: problems.length,
}, null, 1))
if (problems.length > 0) process.exit(1)
console.log('[migrate] 一致性校验通过（0 差异）')
