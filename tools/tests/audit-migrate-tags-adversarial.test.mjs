/**
 * 0.20.0 独立审计 · 标签迁移工具 migrate-tags-v2 的对抗测试
 *
 * 与既有 migrate-tags-v2.test.mjs 互补（那边覆盖主路径）：
 *  - 守卫：备份字节级一致、只改 context、manifest/分片 count+bytes+hash 一致、
 *          types/cold/stats/pending/recent 不被迁移改写、幂等、坏分片/坏 manifest 不写盘、空库；
 *  - 复现：context 是对象被写成 "[object Object]"；写盘中途失败留下部分迁移（非原子）。
 *
 * 只用临时 fixture，不碰真实 .exp；不加入 npm test。
 * Run: node tools/tests/audit-migrate-tags-adversarial.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { writeStore } from '../../kernel/store.js'
import { contentHash, readManifestFile, readShardRecords } from '../../kernel/shard-store.js'
import { BACKUP_PREFIX, planRowOf, runMigration } from '../migrate-tags-v2.mjs'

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

function rawRow(id, context, extra = {}) {
  return {
    id,
    intent: `意图 ${id}`,
    action: `做法 ${id}`,
    note: `备注 ${id}（正文不能被改）`,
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
    ...(context === undefined ? {} : { context }),
    ...extra,
  }
}

function fixture(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit-migrate-'))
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

/** 目录里所有数据文件的内容快照（与备份口径一致：跳过 .locks/.cache/*.tmp）。 */
function snapshot(dir) {
  const out = new Map()
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.locks' || entry.name === '.cache' || entry.name.endsWith('.tmp')) continue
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
  return fs.readdirSync(parent).filter((name) => name.startsWith(`${base}${BACKUP_PREFIX}`))
}

/** 每个分片文件按 manifest 声明核对 count / bytes / hash（迁移后必须自洽）。 */
function assertManifestConsistent(dir) {
  const manifest = readManifestFile(dir)
  assert.ok(manifest !== null)
  const rows = readShardRecords(dir, manifest)
  let declared = 0
  for (const bucket of manifest.buckets) {
    const file = path.join(dir, bucket.file)
    assert.equal(fs.existsSync(file), true, `manifest 指向的分片不存在：${bucket.file}`)
    const text = fs.readFileSync(file, 'utf8')
    const lines = text.split(/\r?\n/).filter((line) => line.trim() !== '').length
    assert.equal(Number(bucket.count), lines, `${bucket.file} count=${bucket.count} 实际 ${lines} 行`)
    assert.equal(Number(bucket.bytes), Buffer.byteLength(text, 'utf8'), `${bucket.file} bytes 不符`)
    assert.equal(String(bucket.hash), contentHash(text), `${bucket.file} hash 不符`)
    declared += Number(bucket.count) || 0
  }
  assert.equal(declared, rows.length, `manifest 声明 ${declared} 行，实际 ${rows.length} 行`)
  return { manifest, rows }
}

const SEED = [
  rawRow('ex_a', ['DSH-Engram', '代码']),
  rawRow('ex_b', ['EigenFlux', '生意', '交友', 'ppt']),
  rawRow('ex_c', ['  ', 'PPT', 'ppt', '校验']),
  rawRow('ex_d', undefined),
]

/* -------------------------------------------------------------------------- */
/* 【守卫】apply：备份字节级一致 + 只改 context + manifest 一致                 */
/* -------------------------------------------------------------------------- */

check('守卫：apply 前备份字节级等于迁移前；只改 context；manifest/分片自洽', () => {
  const dir = fixture(SEED)
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), '{"at":"2026-11-01T00:00:00.000Z","tool":"engram_recall"}\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'exp-lib.legacy.json'), '{"version":1,"experiences":[]}\n', 'utf8')
  const beforeFiles = snapshot(dir)
  const beforeRows = rowsOf(dir)
  const beforeManifest = readManifestFile(dir)

  const report = runMigration({ dataDir: dir, apply: true, limit: 10 })
  assert.equal(report.ok, true, report.error)
  assert.equal(report.applied, true)
  assert.notEqual(report.backup, '')
  // 备份 = 迁移前整包（字节级）
  const backupFiles = snapshot(report.backup)
  assert.equal(backupFiles.size, beforeFiles.size, '备份文件数与迁移前不一致')
  for (const [rel, text] of beforeFiles) assert.equal(backupFiles.get(rel), text, `备份里的 ${rel} 不是旧内容`)

  const { manifest, rows } = assertManifestConsistent(dir)
  // 只改 context：其它字段逐字段相等、行顺序不变
  assert.deepEqual(rows.map((row) => row.id), beforeRows.map((row) => row.id), '迁移改了行顺序')
  for (const oldRow of beforeRows) {
    const newRow = rows.find((row) => row.id === oldRow.id)
    const { context: oldContext, ...restOld } = oldRow
    const { context: newContext, ...restNew } = newRow
    assert.deepEqual(restNew, restOld, `${oldRow.id} 的非 context 字段被改`)
    void oldContext
    void newContext
  }
  // 0.38：object 面已退休，DSH-Engram / EigenFlux / ppt 不再是别名，只归一主题标签。
  assert.deepEqual(rows.find((row) => row.id === 'ex_a').context, ['DSH-Engram', '代码'])
  assert.deepEqual(rows.find((row) => row.id === 'ex_b').context, ['EigenFlux', '交易', '社交', 'ppt'])
  // manifest 的其它区块不被迁移改写
  assert.deepEqual(manifest.types, beforeManifest.types)
  assert.deepEqual(manifest.cold, beforeManifest.cold)
  assert.deepEqual(manifest.stats, beforeManifest.stats)
  assert.deepEqual(manifest.pending, beforeManifest.pending)
  assert.deepEqual(manifest.recent, beforeManifest.recent)
  // 非分片数据不碰
  assert.equal(snapshot(dir).get('usage.jsonl'), beforeFiles.get('usage.jsonl'), 'usage.jsonl 被迁移改了')
  assert.equal(snapshot(dir).get('exp-lib.legacy.json'), beforeFiles.get('exp-lib.legacy.json'), 'legacy 被迁移改了')
})

check('守卫：第二次 apply 幂等（无变更、不建备份、字节不变）', () => {
  const dir = fixture(SEED)
  runMigration({ dataDir: dir, apply: true })
  const afterFirst = snapshot(dir)
  const backupCount = backupsOf(dir).length
  const second = runMigration({ dataDir: dir, apply: true })
  assert.equal(second.ok, true)
  assert.equal(second.applied, false)
  assert.equal(second.counts.changedRows, 0)
  assert.deepEqual(snapshot(dir), afterFirst, '第二次 apply 又改了盘')
  assert.equal(backupsOf(dir).length, backupCount, '无变更时仍建了备份')
})

/* -------------------------------------------------------------------------- */
/* 【守卫】失败安全：坏分片 / 坏 manifest / 空库                                */
/* -------------------------------------------------------------------------- */

check('守卫：损坏分片 → 报告失败、不建备份、一个字节都不写', () => {
  const dir = fixture([rawRow('ex_bad', ['DSH-Engram', '代码'])])
  const manifest = readManifestFile(dir)
  fs.appendFileSync(path.join(dir, manifest.buckets[0].file), '{ broken json\n', 'utf8')
  const before = snapshot(dir)
  const backupsBefore = backupsOf(dir)
  const report = runMigration({ dataDir: dir, apply: true })
  assert.equal(report.ok, false)
  assert.match(report.error, /读分片失败|损坏/)
  assert.deepEqual(snapshot(dir), before, '读失败却写了盘')
  assert.deepEqual(backupsOf(dir), backupsBefore, '读失败却建了备份')
})

check('守卫：manifest 是坏 JSON → 报告失败、不写盘', () => {
  const dir = fixture([rawRow('ex_m', ['DSH-Engram', '代码'])])
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{ 这不是 JSON', 'utf8')
  const before = snapshot(dir)
  const report = runMigration({ dataDir: dir, apply: true })
  assert.equal(report.ok, false)
  assert.deepEqual(snapshot(dir), before)
})

check('守卫：空库（0 行）→ ok、无变更、不建备份', () => {
  const dir = fixture([])
  const before = snapshot(dir)
  const report = runMigration({ dataDir: dir, apply: true })
  assert.equal(report.ok, true)
  assert.equal(report.applied, false)
  assert.equal(report.counts.changedRows, 0)
  assert.deepEqual(snapshot(dir), before)
  assert.equal(backupsOf(dir).length, 0)
})

/* -------------------------------------------------------------------------- */
/* 【守卫】planRowOf：只改 context、结构修正、去重、8 上限                      */
/* -------------------------------------------------------------------------- */

check('守卫：planRowOf 的结构修正/别名/去重/截断，不改其它字段', () => {
  const row = rawRow('ex_plan', '研学')
  const plan = planRowOf(row)
  assert.equal(plan.changed, true)
  assert.equal(plan.shapeFixed, true)
  assert.deepEqual(plan.after, ['研学课'])

  const dup = planRowOf(rawRow('ex_dup', ['PPT', 'ppt', '校验', '校验']))
  assert.deepEqual(dup.after, ['PPT', '校验'])
  assert.equal(dup.deduped, 2)

  const many = planRowOf(rawRow('ex_many', ['代码', 'PPT', 'Word', '课件', '提交', '推送', '校验', '验收', '恢复', '分类']))
  assert.equal(many.after.length, 8)
  assert.equal(many.overflow, 2)
})

/* -------------------------------------------------------------------------- */
/* 【复现】非数组/非字符串 context 被 stringify 成 "[object Object]"           */
/* -------------------------------------------------------------------------- */

check('复现：context 是对象时，迁移不得把数据写成 "[object Object]"', () => {
  const dir = fixture([rawRow('ex_obj', ['代码', '校验'])])
  const manifest = readManifestFile(dir)
  const bucketFile = path.join(dir, manifest.buckets[0].file)
  const rows = fs.readFileSync(bucketFile, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
  rows[0].context = { project: '某具体项目', note: '结构化旧数据' }
  fs.writeFileSync(bucketFile, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`, 'utf8')

  const report = runMigration({ dataDir: dir, apply: true })
  const after = rowsOf(dir)[0]
  const corrupted = JSON.stringify(after.context) === JSON.stringify(['[object Object]'])
  const preserved = JSON.stringify(after.context) === JSON.stringify({ project: '某具体项目', note: '结构化旧数据' })
  assert.ok(preserved || report.ok === false, `对象 context 被写坏成 ${JSON.stringify(after.context)}（report.ok=${report.ok}）`)
  assert.equal(corrupted, false)
})

/* -------------------------------------------------------------------------- */
/* 【复现】写盘中途失败留下部分迁移（非原子，manifest 与分片 hash 不一致）      */
/* -------------------------------------------------------------------------- */

check('复现：apply 中途写失败时不得留下「一半行已迁移」的状态', () => {
  const rows = []
  // 0.38：用仍在词表里的别名（研学→研学课）才能真的走到写盘路径。
  for (let i = 0; i < 30; i += 1) rows.push(rawRow(`ex_p_${i}`, ['研学', '代码']))
  const dir = fixture(rows)
  const manifest = readManifestFile(dir)
  assert.ok(manifest.buckets.length >= 2, 'fixture 至少要两个分片才能观测部分写')
  const lastBucket = path.join(dir, manifest.buckets[manifest.buckets.length - 1].file)
  fs.chmodSync(lastBucket, 0o444)
  let threw = null
  try {
    runMigration({ dataDir: dir, apply: true })
  } catch (error) {
    threw = error
  } finally {
    fs.chmodSync(lastBucket, 0o666)
  }
  const afterRows = (() => {
    try {
      return rowsOf(dir)
    } catch {
      return null
    }
  })()
  assert.notEqual(afterRows, null, '写失败后库变得读不出来')
  const migrated = afterRows.filter((row) => Array.isArray(row.context) && row.context.includes('研学课')).length
  assert.ok(
    migrated === 0 || migrated === afterRows.length,
    `写失败后留下部分迁移：${migrated}/${afterRows.length} 行已改；抛错=${threw ? threw.message : '(无)'}`,
  )
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项是本次审计报出的 BUG/风险复现）`)
if (failed > 0) process.exit(1)
