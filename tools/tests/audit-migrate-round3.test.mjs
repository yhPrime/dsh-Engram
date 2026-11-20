/**
 * 0.20.0 第三轮独立复验 · 迁移第二轮修复验收
 *
 * 第二轮修复（48b1e81）：manifest 纳入写前预检；结构不支持错误带行 id、formatReport 不再吞计数。
 * 本文件只做验收守卫，不重复已修项。
 * Run: node tools/tests/audit-migrate-round3.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { writeStore } from '../../kernel/store.js'
import { readManifestFile, readShardRecords } from '../../kernel/shard-store.js'
import { formatReport, runMigration } from '../migrate-tags-v2.mjs'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const at = '2026-11-01T00:00:00.000Z'

function rawRow(id, context) {
  return { id, intent: `意图 ${id}`, action: `做法 ${id}`, note: 'n', typeId: 'ty_dev', typeName: '开发', outcome: 'success', G: 1, GOutcome: 1, GSource: 'outcome', hits: 1, verdict: 'decided', ts: at, lastSeenAt: at, context }
}

function fixture(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit-r3-migrate-'))
  writeStore(dir, { version: 1, types: [{ id: 'ty_dev', name: '开发', system: false }, { id: 'ty_other', name: '未分类', system: true }], experiences: rows })
  return dir
}

function rowsOf(dir) {
  return readShardRecords(dir, readManifestFile(dir))
}

function snapshot(dir) {
  const out = new Map()
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.locks' || entry.name === '.cache') continue
      const full = path.join(current, entry.name)
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) walk(full, rel)
      else out.set(rel, fs.readFileSync(full, 'utf8'))
    }
  }
  walk(dir, '')
  return out
}

function tempFilesOf(dir) {
  const found = []
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(current, entry.name))
      else if (entry.name.includes('.tmp')) found.push(entry.name)
    }
  }
  walk(dir)
  return found
}

/* -------------------------------------------------------------------------- */
/* 【守卫】manifest 只读：预检先拦下，零写入、partial=false、无 .tmp           */
/* -------------------------------------------------------------------------- */

check('守卫：manifest 只读时写前预检先拦（零写入、partial=false、备份可用）', () => {
  // 0.38：用仍在词表里的别名（研学→研学课）才能真的走到写盘预检。
  const dir = fixture([0, 1, 2, 3, 4].map((i) => rawRow(`ex_m_${i}`, ['研学', '代码'])))
  const manifestFile = path.join(dir, 'manifest.json')
  fs.chmodSync(manifestFile, 0o444)
  const before = snapshot(dir)
  let report = null
  try {
    report = runMigration({ dataDir: dir, apply: true })
  } finally {
    fs.chmodSync(manifestFile, 0o666)
  }
  assert.equal(report.ok, false)
  assert.equal(report.applied, false)
  assert.equal(report.partial, false)
  assert.match(String(report.error), /写盘前检查|未写盘/)
  assert.ok(report.backup !== '' && fs.existsSync(report.backup), '预检失败没有可用备份')
  assert.deepEqual(snapshot(dir), before, '预检失败却改了文件')
  assert.deepEqual(tempFilesOf(dir), [], '预检失败留下临时文件')
  assert.equal(rowsOf(dir).filter((row) => row.context.includes('研学课')).length, 0)
})

check('守卫：没有变更时 manifest 只读也不报错（幂等优先）', () => {
  const dir = fixture([rawRow('ex_nochange_r3', ['代码', '校验'])])
  const manifestFile = path.join(dir, 'manifest.json')
  fs.chmodSync(manifestFile, 0o444)
  let report = null
  try {
    report = runMigration({ dataDir: dir, apply: true })
  } finally {
    fs.chmodSync(manifestFile, 0o666)
  }
  assert.equal(report.ok, true)
  assert.equal(report.applied, false)
  assert.match(String(report.note), /幂等/)
})

/* -------------------------------------------------------------------------- */
/* 【守卫】结构不支持：错误/报告都能定位到行                                   */
/* -------------------------------------------------------------------------- */

check('守卫：结构不支持时错误带 id、formatReport 显示计数与明细', () => {
  const dir = fixture([rawRow('ex_bad_r3', ['代码']), rawRow('ex_ok_r3', ['DSH-Engram', '校验'])])
  // 把 ex_bad_r3 的 context 改成对象（模拟历史坏数据）。
  for (const bucket of readManifestFile(dir).buckets) {
    const file = path.join(dir, bucket.file)
    const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
    const row = rows.find((item) => item.id === 'ex_bad_r3')
    if (row === undefined) continue
    row.context = { a: 1 }
    fs.writeFileSync(file, `${rows.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
  }
  const report = runMigration({ dataDir: dir })
  assert.equal(report.ok, false)
  assert.match(String(report.error), /ex_bad_r3/)
  const text = formatReport(report)
  assert.match(text, /结构不支持 1 条/)
  assert.match(text, /ex_bad_r3/)
  assert.match(text, /context 不是字符串数组/)
  assert.deepEqual(report.counts.shapeUnsupportedRows, [{ id: 'ex_bad_r3', reason: 'context 不是字符串数组' }])
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是第三轮复验报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
