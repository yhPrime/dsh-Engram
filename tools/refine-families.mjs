#!/usr/bin/env node
/**
 * 0.34 迁移：把宽族按 action 重拆成具体族；只删除“完全无动作信息”的行。
 *
 * 用法：
 *   node tools/refine-families.mjs --data-dir <dir> [--dry-run]
 *   node tools/refine-families.mjs --data-dir <dir> --apply
 */
import fs from 'node:fs'
import path from 'node:path'

import { readStore, writeStore } from '../kernel/store.js'
import { hasNoActionInfo, specificFamilyOf } from '../kernel/family-name.js'

const args = process.argv.slice(2)
const index = args.indexOf('--data-dir')
const dataDir = index >= 0 ? String(args[index + 1] || '').trim() : ''
const apply = args.includes('--apply')
if (dataDir === '') {
  console.error('用法：node tools/refine-families.mjs --data-dir <dir> [--dry-run|--apply]')
  process.exit(2)
}
if (!fs.existsSync(path.join(dataDir, 'manifest.json'))) {
  console.error(`不是经验库目录（缺 manifest.json）：${dataDir}`)
  process.exit(2)
}

const store = readStore(dataDir)
const before = store.experiences.length
const reassigned = []
const deleted = []
const nextRows = []
for (const row of store.experiences) {
  const family = specificFamilyOf(row.action)
  if (family !== '') {
    if (row.family !== family) reassigned.push(row.id)
    row.family = family
    row.actionFamily = family
    nextRows.push(row)
    continue
  }
  if (hasNoActionInfo(row.action)) {
    deleted.push(row.id)
    continue
  }
  if (row.family !== '未分族') reassigned.push(row.id)
  row.family = '未分族'
  row.actionFamily = '未分族'
  nextRows.push(row)
}
const summary = {
  rowsBefore: before,
  rowsAfter: nextRows.length,
  reassigned: reassigned.length,
  deleted: deleted.length,
  unfiled: nextRows.filter((row) => row.family === '未分族').length,
  families: new Set(nextRows.map((row) => row.family)).size,
  dryRun: !apply,
}
console.log(JSON.stringify(summary, null, 2))
console.log('deleted sample', deleted.slice(0, 10))
if (!apply) {
  console.log('[refine-families] dry-run：只统计，不写盘')
  process.exit(0)
}

const stamp = new Date().toISOString().replace(/[:.]/gu, '-')
const backupDir = path.join(path.dirname(dataDir), '备份', new Date().toISOString().slice(0, 10), `exp-before-refine-${stamp}`)
fs.mkdirSync(backupDir, { recursive: true })
fs.cpSync(dataDir, backupDir, { recursive: true })
console.log(`[refine-families] 备份：${backupDir}`)

store.experiences = nextRows
writeStore(dataDir, store, { layout: 'family-flat' })
const verify = readStore(dataDir)
const problems = []
if (verify.experiences.length !== nextRows.length) problems.push(`行数不符：期望 ${nextRows.length}，实际 ${verify.experiences.length}`)
if (verify.experiences.some((row) => row.family === '执行' || row.family === '其它动作')) problems.push('仍有宽族残留')
if (problems.length > 0) {
  console.error('[refine-families] 校验失败：')
  for (const problem of problems) console.error(` - ${problem}`)
  process.exit(1)
}
console.log(JSON.stringify({ ...summary, dryRun: false, rowsAfter: verify.experiences.length, backupDir }, null, 2))
console.log('[refine-families] 迁移完成，校验通过')
