/**
 * B-16 数据体积治理：用法折叠、隐藏行归档/还原、技能历史版本守恒。
 *
 * Run: node tests/retention-b16.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readStore, upsertExperience, writeStore } from '../store.js'
import { applyRetention, planRetention, restoreArchive } from '../retention.js'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.stack ? error.stack : error))
  }
}

const DAY = 86400000
const NOW = Date.parse('2026-12-04T12:00:00.000Z')
const iso = (daysAgo) => new Date(NOW - daysAgo * DAY).toISOString()

function freshStore() {
  return { version: 1, types: [{ id: 'ty_test', name: '测试', description: '', system: false }], experiences: [] }
}

function addRow(store, name) {
  return upsertExperience(store, { intent: name + ' 的任务', action: '做法 ' + name, outcome: 'success', type: '测试' }).experience
}

function makeFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-b16-'))
  const store = freshStore()
  const activeA = addRow(store, '活跃甲')
  const activeB = addRow(store, '活跃乙')
  const supOld = addRow(store, '旧取代')
  supOld.superseded_by = activeA.id
  supOld.superseded_at = iso(120)
  supOld.ts = iso(200)
  const supNew = addRow(store, '新取代')
  supNew.superseded_by = activeB.id
  supNew.superseded_at = iso(10)
  supNew.ts = iso(20)
  const delOld = addRow(store, '旧删除')
  delOld.deleted_at = iso(100)
  delOld.ts = iso(300)
  const delNew = addRow(store, '新删除')
  delNew.deleted_at = iso(5)
  delNew.ts = iso(8)
  writeStore(dir, store)
  // 用法日志：旧行 3 条（含轮转文件 1 条）+ 新行 1 条。
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), [
    JSON.stringify({ at: iso(40), tool: 'engram_recall' }),
    JSON.stringify({ at: iso(35), tool: 'engram_recall' }),
    JSON.stringify({ at: iso(1), tool: 'engram_record' }),
    '',
  ].join('\n'), 'utf8')
  fs.writeFileSync(path.join(dir, 'usage.jsonl.1'), JSON.stringify({ at: iso(80), tool: 'engram_record' }) + '\n', 'utf8')
  // 技能历史版本：5 份旧快照。
  const history = path.join(dir, 'skills', 'demo', '.history')
  fs.mkdirSync(history, { recursive: true })
  fs.writeFileSync(path.join(dir, 'skills', 'demo', 'SKILL.md'), '# demo\n', 'utf8')
  for (let index = 1; index <= 5; index += 1) {
    fs.writeFileSync(path.join(history, 'SKILL-2026-01-0' + index + 'T00-00-00-000Z.md'), 'v' + index, 'utf8')
  }
  return { dir, ids: { activeA, activeB, supOld, supNew, delOld, delNew } }
}

const dirs = []
function fixture() {
  const made = makeFixture()
  dirs.push(made.dir)
  return made
}

await check('清单：只算旧行与旧隐藏行，活跃条数不变', () => {
  const { dir } = fixture()
  const plan = planRetention(dir, { now: NOW })
  assert.equal(plan.usage.fold, 3)
  assert.equal(plan.usage.keep, 1)
  assert.equal(plan.archive.count, 2)
  assert.equal(plan.archive.active, 2)
  assert.equal(plan.skills.historyFiles, 5)
  assert.equal(plan.skills.prunable, 2)
  assert.equal(plan.git.isRepo, false)
  assert.ok(plan.total.bytes > 0)
  assert.equal(readStore(dir).experiences.length, 6)
})

await check('执行：折叠旧用法、归档旧隐藏行、技能只留 3 份，active 前后一致', async () => {
  const { dir, ids } = fixture()
  const usageBefore = fs.statSync(path.join(dir, 'usage.jsonl')).size
  const result = await applyRetention(dir, { now: NOW, commit: false })
  assert.equal(result.ok, true)
  assert.equal(result.activeBefore, 2)
  assert.equal(result.activeAfter, 2)
  assert.equal(result.activeUnchanged, true)
  assert.equal(result.folded, 3)
  assert.equal(result.archive.count, 2)
  assert.equal(result.skills.pruned, 2)
  assert.ok(fs.statSync(path.join(dir, 'usage.jsonl')).size < usageBefore)
  const usage = fs.readFileSync(path.join(dir, 'usage.jsonl'), 'utf8').split('\n').filter((line) => line.trim() !== '')
  assert.equal(usage.length, 1)
  assert.ok(usage[0].includes('engram_record'))
  assert.equal(fs.existsSync(path.join(dir, 'usage.jsonl.1')), false)
  const summary = fs.readFileSync(path.join(dir, 'usage-summary.jsonl'), 'utf8').split('\n').filter((line) => line.trim() !== '')
  assert.ok(summary.length >= 2)
  const store = readStore(dir)
  assert.equal(store.experiences.length, 4)
  assert.ok(!store.experiences.some((row) => row.id === ids.supOld.id))
  assert.ok(!store.experiences.some((row) => row.id === ids.delOld.id))
  assert.ok(store.experiences.some((row) => row.superseded_by && row.superseded_at))
  const historyFiles = fs.readdirSync(path.join(dir, 'skills', 'demo', '.history'))
  assert.equal(historyFiles.length, 3)
  assert.ok(fs.existsSync(path.join(dir, 'archive', 'index.json')))
})

await check('归档可还原：还原后旧行回到库里，重复还原幂等', async () => {
  const { dir } = fixture()
  const result = await applyRetention(dir, { now: NOW, commit: false })
  assert.ok(result.archive.file !== '')
  assert.equal(planRetention(dir, { now: NOW }).archive.files.length, 1)
  assert.equal(planRetention(dir, { now: NOW }).archive.files[0].file, result.archive.file)
  const first = restoreArchive(dir, result.archive.file)
  assert.equal(first.ok, true)
  assert.equal(first.restored, 2)
  assert.equal(readStore(dir).experiences.length, 6)
  const second = restoreArchive(dir, result.archive.file)
  assert.equal(second.ok, true)
  assert.equal(second.restored, 0)
  assert.equal(second.skipped, 2)
})

await check('没有旧数据时是空操作；没有 git 仓库时跳过提交', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-b16-'))
  dirs.push(dir)
  const store = freshStore()
  addRow(store, '只有活跃')
  writeStore(dir, store)
  fs.writeFileSync(path.join(dir, 'usage.jsonl'), JSON.stringify({ at: iso(0), tool: 'engram_recall' }) + '\n', 'utf8')
  const plan = planRetention(dir, { now: NOW })
  assert.equal(plan.usage.fold, 0)
  assert.equal(plan.archive.count, 0)
  const result = await applyRetention(dir, { now: NOW, commit: false })
  assert.equal(result.ok, true)
  assert.equal(result.activeAfter, 1)
  assert.equal(result.archive.count, 0)
  assert.equal(result.folded, 0)
  assert.equal(result.git.skipped, true)
})

for (const dir of dirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响结论 */ }
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exit(failed === 0 ? 0 : 1)
