/**
 * 0.20.0 第二轮独立复验 · 标签迁移修复回归 + 扩展边界
 *
 * 第一轮修复了「对象 context 被写成 [object Object]」和「写到一半失败」；
 * 本文件盯修复的完整性：
 *  - 对象 context 拒绝写盘（含混合行）是否真的零写入；
 *  - 可写性预检覆盖 manifest 与分片；
 *  - 预检失败是否零写入、能否用备份恢复、有无残留临时文件；
 *  - 拒绝原因是否可定位到具体行（错误/报告里有没有 id）。
 *
 * 不加入 npm test；【复现】在修复前是红的。
 * Run: node tools/tests/audit-migrate-round2.test.mjs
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
  return {
    id,
    intent: `意图 ${id}`,
    action: `做法 ${id}`,
    note: `备注 ${id}`,
    typeId: 'ty_dev',
    typeName: '开发',
    outcome: 'success',
    G: 1,
    GOutcome: 1,
    GSource: 'outcome',
    hits: 2,
    verdict: 'decided',
    ts: at,
    lastSeenAt: at,
    context,
  }
}

function fixture(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit-r2-migrate-'))
  writeStore(dir, {
    version: 1,
    types: [
      { id: 'ty_dev', name: '开发', system: false, description: '' },
      { id: 'ty_other', name: '未分类', system: true, description: '' },
    ],
    experiences: rows,
  })
  return dir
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

function rowsOf(dir) {
  return readShardRecords(dir, readManifestFile(dir))
}

function backupsOf(dir) {
  const parent = path.dirname(path.resolve(dir))
  const base = path.basename(path.resolve(dir))
  return fs.readdirSync(parent).filter((name) => name.startsWith(`${base}.bak-tags-`))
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

/** 把某个 id 的 context 改成对象（模拟历史坏数据），返回是否找到。 */
function patchContextById(dir, id, value) {
  const manifest = readManifestFile(dir)
  for (const bucket of manifest.buckets) {
    const file = path.join(dir, bucket.file)
    const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
    const row = rows.find((item) => item.id === id)
    if (row === undefined) continue
    row.context = value
    fs.writeFileSync(file, `${rows.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
    return true
  }
  return false
}

/* -------------------------------------------------------------------------- */
/* 【守卫】对象 context：拒绝写盘（含混合行），零写入、零备份                   */
/* -------------------------------------------------------------------------- */

check('守卫：对象 context 拒绝写盘；混合正常行时也整批拒绝，零写入零备份', () => {
  // 0.38：ex_ok_2 用仍在词表里的别名（交友→社交），保证「混合行里有真会变的行」，拒绝才验得实。
  const dir = fixture([rawRow('ex_ok_1', ['研学', '代码']), rawRow('ex_struct_bad', ['代码']), rawRow('ex_ok_2', ['交友', '校验'])])
  assert.equal(patchContextById(dir, 'ex_struct_bad', { project: '某具体项目' }), true)
  const before = snapshot(dir)
  const backupsBefore = backupsOf(dir)

  const dry = runMigration({ dataDir: dir })
  assert.equal(dry.ok, false, 'dry-run 没识别结构不支持')
  assert.equal(dry.counts.shapeUnsupported, 1)

  const applied = runMigration({ dataDir: dir, apply: true })
  assert.equal(applied.ok, false)
  assert.equal(applied.applied, false)
  assert.deepEqual(snapshot(dir), before, '拒绝写盘却改了文件')
  assert.deepEqual(backupsOf(dir), backupsBefore, '拒绝写盘却建了备份')
})

/* -------------------------------------------------------------------------- */
/* 【守卫】分片只读：预检先拦下，零写入、无临时文件、备份可回退                 */
/* -------------------------------------------------------------------------- */

check('守卫：分片只读时预检先拦（零写入、partial=false、无 .tmp、备份路径可用）', () => {
  // 0.38：用仍在词表里的别名（研学→研学课）才能真的走到写盘预检。
  const dir = fixture([0, 1, 2, 3, 4].map((i) => rawRow(`ex_ro_${i}`, ['研学', '代码'])))
  const manifest = readManifestFile(dir)
  const lastBucket = path.join(dir, manifest.buckets[manifest.buckets.length - 1].file)
  fs.chmodSync(lastBucket, 0o444)
  const before = snapshot(dir)
  let report = null
  try {
    report = runMigration({ dataDir: dir, apply: true })
  } finally {
    fs.chmodSync(lastBucket, 0o666)
  }
  assert.equal(report.ok, false)
  assert.equal(report.applied, false)
  assert.equal(report.partial, false)
  assert.match(String(report.error), /写盘前检查|未写盘/)
  assert.ok(report.backup !== '' && fs.existsSync(report.backup), '预检失败没有可用备份路径')
  assert.deepEqual(snapshot(dir), before, '预检失败却改了文件')
  assert.deepEqual(tempFilesOf(dir), [], '预检/写盘失败留下临时文件')
  assert.equal(rowsOf(dir).filter((row) => row.context.includes('研学课')).length, 0, '预检失败却已有行被迁移')
})

check('守卫：没有变更时，只读分片也不该报错（幂等优先于预检）', () => {
  const dir = fixture([rawRow('ex_nochange', ['代码', '校验'])])
  const manifest = readManifestFile(dir)
  const bucket = path.join(dir, manifest.buckets[0].file)
  fs.chmodSync(bucket, 0o444)
  let report = null
  try {
    report = runMigration({ dataDir: dir, apply: true })
  } finally {
    fs.chmodSync(bucket, 0o666)
  }
  assert.equal(report.ok, true)
  assert.equal(report.applied, false)
  assert.match(String(report.note), /幂等/)
})

/* -------------------------------------------------------------------------- */
/* 【守卫】写前预检覆盖 manifest：manifest 只读时零写入、不部分迁移             */
/* -------------------------------------------------------------------------- */

check('守卫：manifest 只读时，写前预检先拦（零写入）', () => {
  const dir = fixture([0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => rawRow(`ex_manifest_ro_${i}`, ['研学', '代码'])))
  const manifestFile = path.join(dir, 'manifest.json')
  fs.chmodSync(manifestFile, 0o444)
  let report = null
  try {
    report = runMigration({ dataDir: dir, apply: true })
  } finally {
    fs.chmodSync(manifestFile, 0o666)
  }
  const migrated = rowsOf(dir).filter((row) => row.context.includes('研学课')).length
  assert.equal(migrated, 0, `manifest 只读时已改 ${migrated} 行（partial=${report.partial}，error=${String(report.error).slice(0, 60)}）`)
})

/* -------------------------------------------------------------------------- */
/* 【复现】结构不支持的报错没有行 id，formatReport 也看不到明细                 */
/* -------------------------------------------------------------------------- */

check('复现：结构不支持时应能定位到具体行（错误或报告里有 id）', () => {
  const dir = fixture([rawRow('ex_struct_bad', ['代码']), rawRow('ex_ok', ['DSH-Engram', '校验'])])
  assert.ok(patchContextById(dir, 'ex_struct_bad', { a: 1 }))
  const report = runMigration({ dataDir: dir })
  assert.equal(report.ok, false)
  const text = `${String(report.error)}\n${formatReport(report)}`
  assert.match(text, /ex_struct_bad/, `报错/报告没有行 id，无法定位：${String(report.error)}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是第二轮复验报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
