/**
 * 标签迁移工具测试（0.20 P1）
 *
 * 只用临时 fixture，不碰真实 .exp。覆盖：
 *  - dry-run 不写盘（字节级对比）、不建备份；
 *  - --apply 写盘 + 自动备份（备份里是旧内容）+ 只改 context；
 *  - 幂等：第二次 apply 无变更、字节不变；
 *  - 未知/非法标签策略（keep 保留并计数 / drop 丢弃）；
 *  - 别名归一：研学→研学课、交友→社交、生意→交易（0.38 起 object 面已退休，
 *    DSH-Engram / EigenFlux / ppt 这类实例名与产物名不再是别名，迁移原样保留）；
 *  - 去重、超上限截断、context 非数组修正、无 context 字段不碰；
 *  - 安全阀：旧单文件库拒绝、分片条数不符拒绝；
 *  - 计数报告 + CLI（--json / 坏参数退出码）；
 *  - 备份跳过 .locks / .cache / *.tmp。
 *
 * Run: node tools/tests/migrate-tags-v2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { writeStore } from '../../kernel/store.js'
import { readManifestFile, readShardRecords } from '../../kernel/shard-store.js'
import { BACKUP_PREFIX, formatReport, main, parseArgs, planRowOf, runMigration } from '../migrate-tags-v2.mjs'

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

/** 造一条「老数据」行：context 故意保留历史别名（绕过 upsert 的归一）。 */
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
    registeredAt: at,
    ...(context === undefined ? {} : { context }),
    ...extra,
  }
}

/** 建一个分片库 fixture（直接写原始行，模拟迁移前的历史数据）。 */
function fixture(rows, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-migrate-tags-'))
  if (options.legacy === true) {
    fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({ version: 1, types: [], experiences: rows }, null, 2), 'utf8')
    return dir
  }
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

/** 目录里所有数据文件的内容快照（跳过锁/缓存/临时文件，和备份口径一致）。 */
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
  const manifest = readManifestFile(dir)
  return readShardRecords(dir, manifest)
}

function backupsOf(dir) {
  const parent = path.dirname(path.resolve(dir))
  const base = path.basename(path.resolve(dir))
  return fs.readdirSync(parent).filter((name) => name.startsWith(`${base}${BACKUP_PREFIX}`))
}

const SEED = [
  rawRow('ex_a', ['DSH-Engram', '代码']),
  rawRow('ex_b', ['EigenFlux', '生意', '交友']),
  rawRow('ex_c', ['PPT', 'ppt', 'PPT', '校验']),
  rawRow('ex_d', ['研学', '提交']),
  rawRow('ex_e', undefined),
]

check('planRowOf：别名归一 + 去重 + 只改 context（纯函数，无副作用）', () => {
  const plan = planRowOf({ context: ['研学', '代码', '代码'] })
  assert.equal(plan.changed, true)
  assert.deepEqual(plan.after, ['研学课', '代码'])
  assert.deepEqual(plan.renames, [{ from: '研学', to: '研学课' }])
  assert.equal(plan.deduped, 1)
  const planar = planRowOf({ context: ['EigenFlux', '交友', '生意', '研学课'] })
  assert.deepEqual(planar.after, ['EigenFlux', '社交', '交易', '研学课'])
  // 0.38：object 面已退休，实例名/产物名不再是别名——迁移既不归一也不丢数据。
  assert.deepEqual(planRowOf({ context: ['DSH-Engram', 'PPT'] }).after, ['DSH-Engram', 'PPT'])
  const none = planRowOf({})
  assert.equal(none, null)
})

check('dry-run：不写盘、不建备份，但报告给全计数', () => {
  const dir = fixture(SEED)
  const parentBefore = backupsOf(dir)
  const before = snapshot(dir)
  const report = runMigration({ dataDir: dir, limit: 10 })
  assert.equal(report.ok, true)
  assert.equal(report.mode, 'dry-run')
  assert.equal(report.applied, false)
  assert.equal(report.totals.rows, 5)
  assert.equal(report.totals.rowsWithContext, 4, '没有 context 字段的行不算')
  // 0.38：ex_a 的 DSH-Engram/代码 已无别名可归一（object 面退休），算未变更。
  assert.equal(report.counts.changedRows, 3)
  assert.equal(report.counts.unchangedRows, 1)
  assert.deepEqual(snapshot(dir), before, 'dry-run 改了盘')
  assert.deepEqual(backupsOf(dir), parentBefore, 'dry-run 建了备份')
})

check('报告内容：别名计数、面缺口、明细上限', () => {
  const dir = fixture(SEED)
  const report = runMigration({ dataDir: dir, limit: 2 })
  const renames = new Map(report.counts.renames.map((item) => [item.from, item]))
  assert.equal(renames.get('研学').to, '研学课')
  assert.equal(renames.get('交友').to, '社交')
  assert.equal(renames.get('生意').to, '交易')
  // 0.38：object 面已退休，DSH-Engram / ppt 不再是别名，不该出现在别名表里。
  assert.equal(renames.size, 3)
  assert.equal(renames.has('DSH-Engram'), false)
  assert.equal(renames.has('ppt'), false)
  assert.equal(report.changes.length, 2, '明细按 limit 截断')
  assert.equal(report.changesTotal, 3)
  // ex_b 有主题、无动作；ex_c 有校验动作；ex_d 有提交动作 → 只有 ex_b 缺动作。
  // 0.38：object 面已退休，missingObject 恒等于变更行数（该字段仅为兼容保留）。
  assert.equal(report.counts.facetGaps.missingObject, 3)
  assert.equal(report.counts.facetGaps.missingAction, 1)
  const text = formatReport(report)
  assert.ok(text.includes('研学 → 研学课'), '人读报告缺别名行')
  assert.ok(text.includes('冷档：未读取'), '人读报告缺冷档说明')
})

check('--apply：先备份再写盘，只改 context，其它字段逐字段不变', () => {
  const dir = fixture(SEED)
  const before = rowsOf(dir)
  const beforeFiles = snapshot(dir)
  const backupBefore = backupsOf(dir)
  const report = runMigration({ dataDir: dir, apply: true, limit: 10 })
  assert.equal(report.ok, true, report.error)
  assert.equal(report.applied, true)
  assert.ok(report.backup !== '' && fs.existsSync(report.backup), '备份目录不存在')
  assert.equal(fs.existsSync(path.join(report.backup, 'manifest.json')), true, '备份里没有 manifest')
  // 备份放的是旧内容
  const backupRows = rowsOf(report.backup)
  assert.deepEqual(backupRows.find((row) => row.id === 'ex_a').context, ['DSH-Engram', '代码'], '备份不是旧内容')
  // 写盘结果
  const after = rowsOf(dir)
  assert.deepEqual(after.find((row) => row.id === 'ex_a').context, ['DSH-Engram', '代码'])
  assert.deepEqual(after.find((row) => row.id === 'ex_b').context, ['EigenFlux', '交易', '社交'])
  assert.deepEqual(after.find((row) => row.id === 'ex_c').context, ['PPT', '校验'])
  assert.deepEqual(after.find((row) => row.id === 'ex_d').context, ['研学课', '提交'])
  assert.equal(after.find((row) => row.id === 'ex_e').context, undefined, '没有 context 的行被加了字段')
  // 除 context 外所有字段不变
  for (const oldRow of before) {
    const newRow = after.find((row) => row.id === oldRow.id)
    const { context: oldContext, ...oldRest } = oldRow
    const { context: newContext, ...newRest } = newRow
    assert.deepEqual(newRest, oldRest, `${oldRow.id} 的非标签字段被改了`)
  }
  assert.notDeepEqual(snapshot(dir), beforeFiles, 'apply 之后文件没变化')
  assert.equal(report.reapplied.changedRows, 0, '写后复算不是 0')
  assert.equal(backupsOf(dir).length, backupBefore.length + 1, '应当正好多一个备份')
})

check('幂等：第二次 --apply 无变更、不写盘、不再备份', () => {
  const dir = fixture(SEED)
  runMigration({ dataDir: dir, apply: true })
  const afterFirst = snapshot(dir)
  const countAfterFirst = backupsOf(dir).length
  const second = runMigration({ dataDir: dir, apply: true })
  assert.equal(second.ok, true)
  assert.equal(second.applied, false)
  assert.equal(second.counts.changedRows, 0)
  assert.deepEqual(snapshot(dir), afterFirst, '第二次 apply 又改盘了')
  assert.equal(backupsOf(dir).length, countAfterFirst, '无变更时不该建备份')
})

check('非法标签：默认 keep 保留原文（不丢数据）并计数；--unknown=drop 才丢弃', () => {
  const illegal = '这个标签明显超过十二个字了'
  const dir = fixture([rawRow('ex_x', [illegal, '代码'])])
  const dry = runMigration({ dataDir: dir })
  assert.equal(dry.counts.invalid.length, 1)
  assert.equal(dry.counts.invalid[0].value, illegal)
  assert.equal(dry.counts.changedRows, 0, 'keep 策略下原文不变化 → 不算变更')
  runMigration({ dataDir: dir, apply: true })
  assert.deepEqual(rowsOf(dir)[0].context, [illegal, '代码'], 'keep 把非法标签弄丢了')

  const dir2 = fixture([rawRow('ex_y', [illegal, '代码'])])
  const dropped = runMigration({ dataDir: dir2, apply: true, unknown: 'drop' })
  assert.equal(dropped.counts.changedRows, 1)
  assert.deepEqual(rowsOf(dir2)[0].context, ['代码'])
  assert.equal(dropped.counts.dropped.length, 1)
})

check('结构修正：context 不是数组也能迁（并按条计数）；空标签丢弃', () => {
  const dir = fixture([rawRow('ex_s', '研学'), rawRow('ex_t', ['  ', '交友'])])
  const report = runMigration({ dataDir: dir })
  assert.equal(report.counts.shapeFixed, 1)
  runMigration({ dataDir: dir, apply: true })
  assert.deepEqual(rowsOf(dir).find((row) => row.id === 'ex_s').context, ['研学课'])
  assert.deepEqual(rowsOf(dir).find((row) => row.id === 'ex_t').context, ['社交'])
})

check('超上限截断：>8 个标签截到 8 并计数', () => {
  const many = ['代码', 'PPT', 'Word', '课件', '提交', '推送', '校验', '验收', '恢复', '分类']
  const dir = fixture([rawRow('ex_m', many)])
  const report = runMigration({ dataDir: dir })
  assert.equal(report.counts.overflow, 2)
  runMigration({ dataDir: dir, apply: true })
  assert.equal(rowsOf(dir)[0].context.length, 8)
})

check('安全阀：旧单文件库拒绝迁移（不写盘）', () => {
  const dir = fixture([rawRow('ex_l', ['DSH-Engram'])], { legacy: true })
  const before = snapshot(dir)
  const report = runMigration({ dataDir: dir, apply: true })
  assert.equal(report.ok, false)
  assert.match(report.error, /旧单文件库/)
  assert.deepEqual(snapshot(dir), before, '拒绝时却写了盘')
})

check('安全阀：分片条数与 manifest 声明不符 → 拒绝（不写盘）', () => {
  const dir = fixture([rawRow('ex_a', ['研学'])])
  const manifestFile = path.join(dir, 'manifest.json')
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  manifest.buckets[0].count = (Number(manifest.buckets[0].count) || 0) + 3
  fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2), 'utf8')
  const before = snapshot(dir)
  const report = runMigration({ dataDir: dir, apply: true })
  assert.equal(report.ok, false)
  // 条数不符可能先被 shard-store 的「分片损坏」守卫拦下，也可能被工具自己的「不一致」守卫拦下。
  assert.match(report.error, /不一致|声明 count=/)
  assert.deepEqual(snapshot(dir), before, '拒绝时却写了盘')
})

check('数据目录不存在 → ok:false（不抛异常）', () => {
  const report = runMigration({ dataDir: path.join(os.tmpdir(), 'definitely-not-here-xyz') })
  assert.equal(report.ok, false)
  assert.match(report.error, /不存在/)
})

check('备份跳过锁/缓存/临时文件', () => {
  const dir = fixture([rawRow('ex_a', ['研学'])])
  fs.mkdirSync(path.join(dir, '.locks'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.locks', 'store.lock'), '1', 'utf8')
  fs.mkdirSync(path.join(dir, '.cache'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.cache', 'blob'), 'x', 'utf8')
  fs.writeFileSync(path.join(dir, 'manifest.json.123.tmp'), 'x', 'utf8')
  const report = runMigration({ dataDir: dir, apply: true })
  assert.equal(report.applied, true)
  assert.equal(fs.existsSync(path.join(report.backup, '.locks')), false, '备份带了 .locks')
  assert.equal(fs.existsSync(path.join(report.backup, '.cache')), false, '备份带了 .cache')
  assert.equal(fs.existsSync(path.join(report.backup, 'manifest.json.123.tmp')), false, '备份带了临时文件')
  assert.equal(fs.existsSync(path.join(report.backup, 'manifest.json')), true)
})

check('CLI：--json 输出可解析、退出码 0；坏参数退出码 2（进程内跑，不 spawn）', () => {
  const dir = fixture([rawRow('ex_a', ['研学'])])
  const originalOut = process.stdout.write
  const originalErr = process.stderr.write
  let out = ''
  let err = ''
  process.stdout.write = (chunk) => { out += String(chunk); return true }
  process.stderr.write = (chunk) => { err += String(chunk); return true }
  try {
    const code = main([`--data=${dir}`, '--json'])
    assert.equal(code, 0)
    const report = JSON.parse(out)
    assert.equal(report.mode, 'dry-run')
    assert.equal(report.counts.changedRows, 1)
    assert.equal(report.ok, true)

    out = ''
    const badCode = main([`--data=${dir}`, '--unknown=nope'])
    assert.equal(badCode, 2)
    assert.match(err, /--unknown 只能是 keep 或 drop/)

    // 失败路径：数据目录不存在 → 退出码 1（不是 0，也不能崩）
    out = ''
    const missingCode = main([`--data=${path.join(os.tmpdir(), 'nope-tag-migrate-xyz')}`])
    assert.equal(missingCode, 1)
    assert.match(out, /失败/)
  } finally {
    process.stdout.write = originalOut
    process.stderr.write = originalErr
  }
})

check('parseArgs：各种写法', () => {
  const ok = parseArgs(['--apply', '--unknown=drop', '--limit=5', '--json', '--data=D:/x/.exp'])
  assert.deepEqual(ok.options, { dataDir: 'D:/x/.exp', apply: true, unknown: 'drop', limit: 5, json: true, quiet: false })
  const spaced = parseArgs(['--data', 'D:/x/.exp', '--quiet'])
  assert.deepEqual(spaced.options, { dataDir: 'D:/x/.exp', apply: false, unknown: 'keep', limit: 20, json: false, quiet: true })
  assert.match(parseArgs(['--data']).error, /--data 需要目录参数/)
  assert.match(parseArgs(['--data', '--apply']).error, /--data 需要目录参数/)
  assert.match(parseArgs(['--nope']).error, /不认识的参数/)
  assert.equal(parseArgs(['--help']).help, true)
})

check('main()：--quiet 只打结论行（不写盘）', () => {
  const dir = fixture([rawRow('ex_a', ['研学'])])
  const before = snapshot(dir)
  const original = process.stdout.write
  let text = ''
  process.stdout.write = (chunk) => { text += String(chunk); return true }
  try {
    const code = main([`--data=${dir}`, '--quiet'])
    assert.equal(code, 0)
  } finally {
    process.stdout.write = original
  }
  assert.match(text, /dry-run：变更 1 条/)
  assert.deepEqual(snapshot(dir), before)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
