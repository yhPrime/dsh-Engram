/**
 * 0.34 迁移工具测试：tools/refine-families.mjs（宽族按 action 重拆 + 只删无动作信息行）
 *
 * 只用临时 fixture，不碰真实 .exp、不对真实库执行 apply。覆盖：
 *  - planRefinement 纯函数：宽族 → 具体族；规则认不出但**有文字** → 未分族（不删）；
 *    空 / 纯标点 → 只进删除清单；不改入参行；
 *  - dry-run：不写盘（字节级对比）、不建备份、回执含改族/删除计数 + 剩余族列表 familyList；
 *  - apply：先整库备份（备份里是旧内容、含被删行）再写盘；行按 action 重分配；
 *    非族字段逐字段不变；被删行不再出现在活动的库里；读回校验通过；
 *  - 只删无动作信息：纯标点/空白删；「有动作信息但规则认不出」的一律保留；
 *  - 幂等：第二次 --apply 回执 applied:false、不写盘、不新增备份；第三次 dry-run 计数为 0；
 *  - 空库 apply：无变更、不建备份；
 *  - CLI：parseArgs、坏参数/缺 manifest 退出码 2、正常 dry-run/apply 退出码 0 且 JSON 可解析；
 *  - 回执：deletedSample 至多 10 条。
 *
 * Run: node tools/tests/refine-families.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readStore, writeStore } from '../../kernel/store.js'
import {
  BACKUP_PREFIX,
  WIDE_FAMILIES,
  main,
  parseArgs,
  planRefinement,
  runRefinement,
  summarizePlan,
  verifyRefinement,
} from '../refine-families.mjs'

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

/** 造一条存量行（带旧宽族 family，模拟迁移前的数据）。 */
function rawRow(id, action, family = '执行', extra = {}) {
  return {
    id,
    intent: `意图 ${id}`,
    action,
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
    family,
    ...extra,
  }
}

/** 8 行混合样本：4 类「能推导」、1 类「同族不改」、1 类「有文字认不出」、2 类「无动作信息」。 */
const SEED = () => [
  rawRow('ex_push', 'git push origin main', '执行'),
  rawRow('ex_commit', 'git commit -m "feat: x"', '执行'),
  rawRow('ex_test', 'npm test', '其它动作'),
  rawRow('ex_build', 'npm run build', '未分族'),
  rawRow('ex_same', 'git push origin dev', 'git 推送'),
  rawRow('ex_unfiled', '把结果发给我', '执行'),
  rawRow('ex_empty', '', '执行'),
  rawRow('ex_punct', '  ——  ', '执行'),
]

function fixture(rows = SEED(), options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-refine-families-'))
  const dataDir = path.join(root, 'lib')
  writeStore(dataDir, {
    version: 1,
    types: [
      { id: 'ty_dev', name: '开发', system: false, description: '' },
      { id: 'ty_other', name: '未分类', system: true, description: '' },
    ],
    experiences: options.empty === true ? [] : rows,
  }, { layout: 'family-flat' })
  return { root, dataDir }
}

/** 数据目录里所有数据文件的内容快照（逐文件、逐字节）。 */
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

/** 同级 `备份/<日期>/` 下的备份目录（每个 fixture 的父目录独立，等价于只看本库的备份）。 */
function backupsOf(dataDir) {
  const parent = path.dirname(path.resolve(dataDir))
  const backupRoot = path.join(parent, '备份')
  if (!fs.existsSync(backupRoot)) return []
  const out = []
  for (const day of fs.readdirSync(backupRoot)) {
    const dayDir = path.join(backupRoot, day)
    if (!fs.statSync(dayDir).isDirectory()) continue
    for (const name of fs.readdirSync(dayDir)) {
      if (name.startsWith(BACKUP_PREFIX)) out.push(path.join(dayDir, name))
    }
  }
  return out
}

function rowsOf(dataDir) {
  return readStore(dataDir).experiences
}

function rowById(dataDir, id) {
  return rowsOf(dataDir).find((row) => row.id === id)
}

/** 跑一段会打印的代码并抓 stdout/stderr（不 spawn，进程内跑 CLI）。 */
function capture(fn) {
  const originalOut = process.stdout.write
  const originalErr = process.stderr.write
  let out = ''
  let err = ''
  process.stdout.write = (chunk) => { out += String(chunk); return true }
  process.stderr.write = (chunk) => { err += String(chunk); return true }
  try {
    const code = fn()
    return { code, out, err }
  } finally {
    process.stdout.write = originalOut
    process.stderr.write = originalErr
  }
}

/* ---------------------------------------------------------------- 纯函数 */

check('planRefinement：能推导的改具体族；有文字认不出的落未分族；空/纯标点才进删除清单', () => {
  const rows = SEED()
  const plan = planRefinement(rows)
  const familyOf = new Map(plan.nextRows.map((row) => [row.id, row.family]))
  assert.equal(familyOf.get('ex_push'), 'git 推送')
  assert.equal(familyOf.get('ex_commit'), 'git 提交')
  assert.equal(familyOf.get('ex_test'), '跑测试')
  assert.equal(familyOf.get('ex_build'), '构建产物')
  assert.equal(familyOf.get('ex_same'), 'git 推送', '已经是具体族的行保持原族')
  assert.equal(familyOf.get('ex_unfiled'), '未分族', '有文字但规则认不出 → 未分族，不删')
  assert.ok(!familyOf.has('ex_empty'), '空 action 行应被删除')
  assert.ok(!familyOf.has('ex_punct'), '纯标点行应被删除')
  assert.deepEqual(plan.deleted.sort(), ['ex_empty', 'ex_punct'])
  assert.equal(plan.reassigned.length, 5, 'push/commit/test/build/unfiled 五条要改族（ex_same 不改）')
  // 每个保留行都带活动族键
  for (const row of plan.nextRows) assert.equal(row.actionFamily, row.family)
  // 不应原地改入参：dry-run 的数据视图不能被污染
  assert.equal(rows.find((row) => row.id === 'ex_push').family, '执行')
  assert.equal(rows.find((row) => row.id === 'ex_empty').family, '执行')
})

check('planRefinement：空数组 / 脏元素不崩', () => {
  assert.deepEqual(planRefinement([]), { nextRows: [], reassigned: [], deleted: [] })
  const plan = planRefinement([null, undefined, 'x', 42, rawRow('ex_a', 'git push')])
  assert.deepEqual(plan.nextRows.map((row) => row.id), ['ex_a'])
})

check('summarizePlan：计数 + 计划书要求的剩余族列表（排序、去重）', () => {
  const rows = SEED()
  const summary = summarizePlan(rows.length, planRefinement(rows), true)
  assert.equal(summary.rowsBefore, 8)
  assert.equal(summary.rowsAfter, 6)
  assert.equal(summary.reassigned, 5)
  assert.equal(summary.deleted, 2)
  assert.equal(summary.unfiled, 1)
  assert.equal(summary.families, 5)
  assert.deepEqual(summary.familyList, ['git 推送', 'git 提交', '未分族', '构建产物', '跑测试'])
  assert.equal(summary.dryRun, true)
})

/* ---------------------------------------------------------------- dry-run */

check('dry-run：不写盘、不建备份，但回执给全计数与剩余族列表', () => {
  const { dataDir } = fixture()
  const before = snapshot(dataDir)
  const backupsBefore = backupsOf(dataDir)
  const result = runRefinement({ dataDir })
  assert.equal(result.ok, true)
  assert.equal(result.applied, false)
  assert.equal(result.unchanged, false)
  assert.equal(result.summary.rowsBefore, 8)
  assert.equal(result.summary.deleted, 2)
  assert.equal(result.summary.reassigned, 5)
  assert.equal(result.summary.dryRun, true)
  assert.deepEqual(result.summary.familyList, ['git 推送', 'git 提交', '未分族', '构建产物', '跑测试'])
  assert.deepEqual(result.deletedSample, ['ex_empty', 'ex_punct'])
  assert.deepEqual(snapshot(dataDir), before, 'dry-run 改了盘')
  assert.deepEqual(backupsOf(dataDir), backupsBefore, 'dry-run 建了备份')
})

/* ---------------------------------------------------------------- apply */

check('--apply：先备份（备份是旧内容）再写盘，行按动作重分配', () => {
  const { dataDir } = fixture()
  const before = rowsOf(dataDir)
  const result = runRefinement({ dataDir, apply: true })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.applied, true)
  assert.ok(result.backupDir !== '' && fs.existsSync(result.backupDir), '备份目录不存在')
  assert.equal(fs.existsSync(path.join(result.backupDir, 'manifest.json')), true, '备份里没有 manifest')

  // 备份里必须是迁移前的旧内容（宽族 + 被删行都还在）
  const backupRows = rowsOf(result.backupDir)
  assert.equal(backupRows.length, 8)
  assert.equal(backupRows.find((row) => row.id === 'ex_push').family, '执行', '备份不是旧内容')
  assert.ok(backupRows.some((row) => row.id === 'ex_empty'), '被删除的行不在备份里')

  // 写盘结果
  const after = rowsOf(dataDir)
  assert.equal(after.length, 6, '删除后行数应为 6')
  assert.equal(rowById(dataDir, 'ex_push').family, 'git 推送')
  assert.equal(rowById(dataDir, 'ex_commit').family, 'git 提交')
  assert.equal(rowById(dataDir, 'ex_test').family, '跑测试')
  assert.equal(rowById(dataDir, 'ex_build').family, '构建产物')
  assert.equal(rowById(dataDir, 'ex_unfiled').family, '未分族', '认不出的行保留为未分族')
  assert.equal(rowById(dataDir, 'ex_empty'), undefined, '空 action 行应被删除')
  assert.equal(rowById(dataDir, 'ex_punct'), undefined, '纯标点行应被删除')

  // 除 family/actionFamily 外，保留行的字段逐字段不变
  for (const oldRow of before) {
    if (['ex_empty', 'ex_punct'].includes(oldRow.id)) continue
    const newRow = rowById(dataDir, oldRow.id)
    const { family: oldFamily, actionFamily: oldActionFamily, ...oldRest } = oldRow
    const { family: newFamily, actionFamily: newActionFamily, ...newRest } = newRow
    assert.deepEqual(newRest, oldRest, `${oldRow.id} 的族以外字段被改了`)
    assert.equal(newFamily, newActionFamily)
    assert.ok(!WIDE_FAMILIES.includes(newFamily), `${oldRow.id} 还是宽族`)
  }
  assert.deepEqual(backupsOf(dataDir).length, 1, 'apply 应正好建一个备份')
})

check('apply 回读校验：verifyRefinement 无问题，库里无宽族残留', () => {
  const { dataDir } = fixture()
  const plan = planRefinement(rowsOf(dataDir))
  const result = runRefinement({ dataDir, apply: true })
  assert.equal(result.ok, true)
  assert.deepEqual(verifyRefinement(dataDir, plan), [])
  for (const row of rowsOf(dataDir)) {
    assert.ok(!WIDE_FAMILIES.includes(row.family), `宽族残留：${row.id} → ${row.family}`)
    assert.equal(row.family, row.actionFamily)
  }
  // 回执里的剩余族列表必须与读回的族表一致
  const families = [...new Set(rowsOf(dataDir).map((row) => row.family))].sort()
  assert.deepEqual(result.summary.familyList, families)
  assert.deepEqual(result.summary.familyList, ['git 推送', 'git 提交', '未分族', '构建产物', '跑测试'])
})

check('只删无动作信息：纯标点/空白删；有动词/工具痕迹但规则认不出的一律保留', () => {
  const rows = [
    rawRow('ex_blank', '   ', '执行'),
    rawRow('ex_punct', '——，。！', '执行'),
    rawRow('ex_text', '把那份材料发给对方', '执行'),
    rawRow('ex_words', '回忆一下上次为什么失败', '执行'),
  ]
  const { dataDir } = fixture(rows)
  const result = runRefinement({ dataDir, apply: true })
  assert.equal(result.ok, true, result.error)
  assert.deepEqual(result.deletedSample.sort(), ['ex_blank', 'ex_punct'])
  const kept = rowsOf(dataDir).map((row) => row.id).sort()
  assert.deepEqual(kept, ['ex_text', 'ex_words'], '有文字的行不能被删')
  assert.equal(rowById(dataDir, 'ex_text').family, '未分族')
})

/* ---------------------------------------------------------------- 幂等 */

check('幂等：第二次 --apply 无变更、不写盘、不新增备份；第三次 dry-run 计数为 0', () => {
  const { dataDir } = fixture()
  runRefinement({ dataDir, apply: true })
  const afterFirst = snapshot(dataDir)
  const backupsAfterFirst = backupsOf(dataDir).length

  const second = runRefinement({ dataDir, apply: true })
  assert.equal(second.ok, true)
  assert.equal(second.applied, false, '无变更时不该再写盘')
  assert.equal(second.unchanged, true)
  assert.equal(second.summary.reassigned, 0)
  assert.equal(second.summary.deleted, 0)
  assert.deepEqual(snapshot(dataDir), afterFirst, '第二次 apply 又改盘了')
  assert.equal(backupsOf(dataDir).length, backupsAfterFirst, '无变更时不该新建备份')

  const third = runRefinement({ dataDir })
  assert.equal(third.summary.reassigned, 0)
  assert.equal(third.summary.deleted, 0)
  assert.equal(third.summary.rowsBefore, 6)
})

check('空库 apply：无变更、不建备份、行数 0', () => {
  const { dataDir } = fixture([], { empty: true })
  const backupsBefore = backupsOf(dataDir)
  const result = runRefinement({ dataDir, apply: true })
  assert.equal(result.ok, true)
  assert.equal(result.applied, false)
  assert.equal(result.unchanged, true)
  assert.equal(result.summary.rowsBefore, 0)
  assert.deepEqual(backupsOf(dataDir), backupsBefore)
})

/* ---------------------------------------------------------------- 边界与回执 */

check('deletedSample 至多 10 条（删除数如实计数）', () => {
  const rows = []
  for (let index = 0; index < 12; index += 1) rows.push(rawRow(`ex_blank_${index}`, '', '执行'))
  rows.push(rawRow('ex_keep', 'git push origin main', '执行'))
  const { dataDir } = fixture(rows)
  const result = runRefinement({ dataDir })
  assert.equal(result.summary.deleted, 12)
  assert.equal(result.deletedSample.length, 10)
})

check('坏参数 / 缺 manifest / 目录不存在 → ok:false、code 2，不写盘不建备份', () => {
  const empty = runRefinement({ dataDir: '' })
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 2)
  assert.match(empty.error, /用法/)

  const missing = runRefinement({ dataDir: path.join(os.tmpdir(), 'definitely-not-a-lib-xyz') })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 2)
  assert.match(missing.error, /manifest/)

  // 有目录、没 manifest：不写任何东西
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-refine-nomanifest-'))
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'x', 'utf8')
  const before = snapshot(dir)
  const result = runRefinement({ dataDir: dir, apply: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 2)
  assert.deepEqual(snapshot(dir), before, '报错路径写了盘')
})

/* ---------------------------------------------------------------- CLI */

check('parseArgs：--data-dir / --apply / 缺值', () => {
  assert.deepEqual(parseArgs(['--data-dir', 'D:/x/.exp', '--apply']), { dataDir: 'D:/x/.exp', apply: true })
  assert.deepEqual(parseArgs(['--data-dir', 'D:/x/.exp', '--dry-run']), { dataDir: 'D:/x/.exp', apply: false })
  assert.deepEqual(parseArgs(['--apply']), { dataDir: '', apply: true })
  assert.deepEqual(parseArgs(['--data-dir']), { dataDir: '', apply: false })
})

check('main()：dry-run 退出码 0 且 JSON 可解析；apply 退出码 0；坏参数退出码 2', () => {
  const { dataDir } = fixture()
  const dry = capture(() => main(['--data-dir', dataDir]))
  assert.equal(dry.code, 0)
  // stdout 里第一段 JSON 是回执统计（后面还有 deleted sample / 提示行）
  const drySummary = JSON.parse(dry.out.slice(0, dry.out.indexOf('\n}') + 2))
  assert.equal(drySummary.dryRun, true)
  assert.equal(drySummary.deleted, 2)
  assert.ok(drySummary.backupDir === undefined)

  const applied = capture(() => main(['--data-dir', dataDir, '--apply']))
  assert.equal(applied.code, 0)
  assert.match(applied.out, /\[refine-families\] 备份：/)
  assert.match(applied.out, /迁移完成，校验通过/)

  const bad = capture(() => main(['--data-dir']))
  assert.equal(bad.code, 2)
  assert.match(bad.err, /用法/)

  const missing = capture(() => main(['--data-dir', path.join(os.tmpdir(), 'nope-refine-xyz')]))
  assert.equal(missing.code, 2)
  assert.match(missing.err, /manifest/)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
