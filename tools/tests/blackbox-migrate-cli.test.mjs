/**
 * 0.20.6 黑盒真实使用测试 · 迁移 CLI（真实 .exp 的临时副本）
 *
 * 真实 .exp 只读：前后哈希校验；所有写入都在系统临时目录的副本上。
 * 当前真实库已无历史别名，因此先验证「0 变更/不写盘」，再向副本注入历史别名覆盖 apply 路径。
 *
 * 沙箱内 spawn 子进程的管道/重定向被禁（EPERM）；CLI 以进程内 main() 运行同一入口
 *（参数解析、报告、退出码仍走 tools/migrate-tags-v2.mjs 的公开路径）。
 * Run: node tools/tests/blackbox-migrate-cli.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { realExpPath, snapshotHashes, tempDir, worktreeRoot } from './blackbox-harness.mjs'

let passed = 0
let failed = 0
let skipped = 0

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

const toolPath = path.join(worktreeRoot, 'tools', 'migrate-tags-v2.mjs')
const cli = await import(pathToFileURL(toolPath).href)

/** 进程内调用 CLI main()，捕获 stdout（沙箱不允许 spawn 管道）。 */
function runCli(args) {
  const chunks = []
  const original = process.stdout.write
  process.stdout.write = (chunk) => {
    chunks.push(String(chunk))
    return true
  }
  try {
    return { status: cli.main(args), stdout: chunks.join('') }
  } finally {
    process.stdout.write = original
  }
}

function parseJson(run) {
  assert.equal(run.status, 0, `CLI 退出码 ${run.status}：${run.stdout.slice(0, 500)}`)
  return JSON.parse(run.stdout)
}

/** 真实库只读校验：manifest + buckets 内容（不读 .git/skills 大目录）。 */
function sourceHashes(source) {
  const out = new Map()
  const manifest = path.join(source, 'manifest.json')
  if (fs.existsSync(manifest)) out.set('manifest.json', fs.readFileSync(manifest))
  const buckets = path.join(source, 'buckets')
  if (fs.existsSync(buckets)) {
    for (const name of fs.readdirSync(buckets)) {
      const file = path.join(buckets, name)
      if (fs.statSync(file).isFile()) out.set(`buckets/${name}`, fs.readFileSync(file))
    }
  }
  return out
}

/** 复制真实 .exp 的最小子集。 */
function copyRealExp(dest) {
  const source = realExpPath()
  if (!fs.existsSync(path.join(source, 'manifest.json'))) return false
  fs.mkdirSync(dest, { recursive: true })
  fs.copyFileSync(path.join(source, 'manifest.json'), path.join(dest, 'manifest.json'))
  fs.cpSync(path.join(source, 'buckets'), path.join(dest, 'buckets'), { recursive: true })
  for (const name of ['exp-lib.legacy.json', 'usage.jsonl']) {
    if (fs.existsSync(path.join(source, name))) fs.copyFileSync(path.join(source, name), path.join(dest, name))
  }
  return true
}

/** 真实库已迁移干净时，向副本第一行注入历史别名，覆盖迁移写盘路径（只改副本）。 */
function injectLegacyAliases(copy) {
  const manifest = JSON.parse(fs.readFileSync(path.join(copy, 'manifest.json'), 'utf8'))
  for (const bucket of manifest.buckets) {
    const file = path.join(copy, bucket.file)
    if (!fs.existsSync(file)) continue
    const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
    const row = rows.find((item) => Array.isArray(item.context))
    if (row === undefined) continue
    const existing = row.context.filter((tag) => tag !== 'DSH-Engram' && tag !== 'EigenFlux' && tag !== '交友' && tag !== '生意')
    row.context = ['DSH-Engram', 'EigenFlux', '交友', '生意', ...existing].slice(0, 8)
    fs.writeFileSync(file, `${rows.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
    return row.id
  }
  return null
}

const source = realExpPath()
const available = fs.existsSync(path.join(source, 'manifest.json'))
if (!available) {
  skipped += 1
  console.log(`  SKIP 真实 .exp 不可用：${source}`)
}

if (available) {
  const sourceBefore = sourceHashes(source)
  const parent = tempDir('bb0206-migrate-')
  const copy = path.join(parent, '.exp')
  assert.equal(copyRealExp(copy), true)

  const backupNames = () => fs.readdirSync(parent).filter((name) => name.startsWith('.exp.bak-tags-'))
  assert.deepEqual(backupNames(), [])

  check('真实库副本当前已无历史别名：dry-run 0 变更、不写盘、不建备份', () => {
    const before = snapshotHashes(copy)
    const report = parseJson(runCli([`--data=${copy}`, '--json']))
    assert.equal(report.mode, 'dry-run')
    assert.equal(report.ok, true)
    assert.equal(report.applied, false)
    assert.equal(report.counts.changedRows, 0)
    const after = snapshotHashes(copy)
    assert.equal(after.size, before.size)
    for (const [rel, content] of before) assert.deepEqual(after.get(rel), content, `dry-run 改了 ${rel}`)
    assert.deepEqual(backupNames(), [], 'dry-run 建了备份')
  })

  let injectedId = null
  check('向副本注入历史别名：dry-run 报告变更、仍不写盘', () => {
    injectedId = injectLegacyAliases(copy)
    assert.ok(injectedId !== null, '找不到可注入的行')
    const before = snapshotHashes(copy)
    const report = parseJson(runCli([`--data=${copy}`, '--json']))
    assert.equal(report.ok, true)
    assert.ok(report.counts.changedRows >= 1, '注入历史别名后应报告变更')
    assert.ok(report.counts.renames.some((item) => item.from === 'DSH-Engram' && item.to === 'DSH插件'))
    const after = snapshotHashes(copy)
    assert.equal(after.size, before.size)
    for (const [rel, content] of before) assert.deepEqual(after.get(rel), content, `dry-run 改了 ${rel}`)
    assert.deepEqual(backupNames(), [])
  })

  let beforeApply = null
  check('CLI --apply：先备份再写盘；备份是旧内容；只改标签相关文件', () => {
    beforeApply = snapshotHashes(copy)
    const report = parseJson(runCli([`--data=${copy}`, '--json', '--apply']))
    assert.equal(report.mode, 'apply')
    assert.equal(report.ok, true, report.error)
    assert.equal(report.applied, true)
    assert.ok(typeof report.backup === 'string' && fs.existsSync(report.backup), '没有备份目录')
    assert.equal(backupNames().length, 1)
    const backup = snapshotHashes(report.backup)
    for (const [rel, content] of beforeApply) assert.deepEqual(backup.get(rel), content, `备份里的 ${rel} 不是旧内容`)

    const after = snapshotHashes(copy)
    const changed = [...after.keys()].filter((rel) => !beforeApply.has(rel) || !beforeApply.get(rel).equals(after.get(rel)))
    assert.ok(changed.length > 0, 'apply 后没有任何文件变化')
    for (const rel of changed) assert.ok(rel === 'manifest.json' || rel.startsWith('buckets/'), `apply 改了非标签文件：${rel}`)
    for (const rel of ['usage.jsonl', 'exp-lib.legacy.json']) {
      if (!beforeApply.has(rel)) continue
      assert.deepEqual(after.get(rel), beforeApply.get(rel), `apply 改了 ${rel}`)
    }
  })

  check('CLI --apply 第二次：幂等（applied=false、0 变更、不再建备份）', () => {
    const firstAfter = snapshotHashes(copy)
    const report = parseJson(runCli([`--data=${copy}`, '--json', '--apply']))
    assert.equal(report.ok, true)
    assert.equal(report.applied, false)
    assert.equal(report.counts.changedRows, 0)
    assert.equal(backupNames().length, 1, '幂等时又建了备份')
    const secondAfter = snapshotHashes(copy)
    assert.deepEqual([...secondAfter.keys()].sort(), [...firstAfter.keys()].sort())
    for (const [rel, content] of firstAfter) assert.deepEqual(secondAfter.get(rel), content, `第二次 apply 改了 ${rel}`)
  })

  check('真实 .exp：全程只读（manifest/buckets 哈希不变）', () => {
    const sourceAfter = sourceHashes(source)
    assert.deepEqual([...sourceAfter.keys()].sort(), [...sourceBefore.keys()].sort())
    for (const [rel, content] of sourceBefore) assert.deepEqual(sourceAfter.get(rel), content, `真实 .exp 的 ${rel} 被改了`)
  })
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项${skipped > 0 ? `，跳过 ${skipped} 项` : ''}`)
if (failed > 0) process.exit(1)
