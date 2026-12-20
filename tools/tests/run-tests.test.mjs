/**
 * tools/run-tests.mjs + tools/test-suites.json 的自测（登记在 current.tools）。
 *
 * 覆盖计划书 §6.2 / §6.4：--check 通过、三层合计等于磁盘实际、无重复、
 * --list 数量与清单一致、未知领域报错。数字口径见 docs/测试体系.md。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNNER = path.join(ROOT, 'tools', 'run-tests.mjs')
const MANIFEST_PATH = path.join(ROOT, 'tools', 'test-suites.json')
const AREAS = ['kernel', 'ui', 'tools', 'channel']
const SELF = 'tools/tests/run-tests.test.mjs'
// 历史回归第一批登记数：现有四入口之外的全部用例，只登记不删除。
const EXPECTED_LEGACY = 210
// current 下限：四入口并集 151 + 本测试文件 + 文档契约；只会因“新增回归登记进 current”而增加。
const MIN_CURRENT = 153
// 计划书 §6.4 点名必须进 current 的文件。
const MUST_HAVE = [
  'ui/tests/ia-nav.test.mjs',
  'ui/tests/ui-shell-043.test.mjs',
  'ui/tests/ui-shell-044.test.mjs',
  'tools/tests/refine-families.test.mjs',
  'tools/tests/build-release-safety.test.mjs'
]

function runRunner(args) {
  // 沙箱可能禁止子进程管道；用临时文件接 stdout/stderr，别再走 encoding 的内部 pipe。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-tests-'))
  const outFile = path.join(dir, 'out.txt')
  const errFile = path.join(dir, 'err.txt')
  const outFd = fs.openSync(outFile, 'w')
  const errFd = fs.openSync(errFile, 'w')
  let result
  try {
    result = spawnSync(process.execPath, [RUNNER, ...args], { cwd: ROOT, stdio: ['ignore', outFd, errFd] })
  } finally {
    fs.closeSync(outFd)
    fs.closeSync(errFd)
  }
  const stdout = fs.readFileSync(outFile, 'utf8')
  const stderr = fs.readFileSync(errFile, 'utf8')
  fs.rmSync(dir, { recursive: true, force: true })
  return { ...result, stdout, stderr }
}

function readManifest() {
  return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
}

function groupFiles(manifest, group) {
  return AREAS.flatMap((area) => manifest[group][area])
}

function list(args) {
  const result = runRunner(['--list', ...args])
  assert.equal(result.status, 0, '--list 应成功：' + result.stdout + result.stderr)
  return result.stdout.split('\n').filter((line) => line.length > 0)
}

function scanTestFiles() {
  const found = []
  const visit = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!['.git', 'node_modules', '_tmp'].includes(entry.name)) visit(path.join(dir, entry.name))
      } else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
        found.push(path.relative(ROOT, path.join(dir, entry.name)).split(path.sep).join('/'))
      }
    }
  }
  visit(ROOT)
  return found.sort()
}

test('--check 通过：文件存在、无重复、无未分类、合计与磁盘一致', () => {
  const result = runRunner(['--check'])
  assert.equal(result.status, 0, '--check 不应有失败：' + result.stdout + result.stderr)
  assert.match(result.stdout, /OK：无重复、无未分类、无缺失，合计与磁盘一致/)
})

test('current + legacy + excluded 合计等于磁盘实际 *.test.mjs', () => {
  const manifest = readManifest()
  const current = groupFiles(manifest, 'current')
  const legacy = groupFiles(manifest, 'legacy')
  const excluded = manifest.excluded.map((item) => item.file)
  const onDisk = scanTestFiles()

  assert.equal(legacy.length, EXPECTED_LEGACY, '历史回归登记数与第一批口径不一致')
  assert.equal(excluded.length, 0, '初始 excluded 应为空；确需排除必须逐条写 reason')
  assert.ok(current.length >= MIN_CURRENT, 'current 不得少于四入口并集 + 本测试文件：' + current.length)
  assert.equal(current.length + legacy.length + excluded.length, onDisk.length, '三层合计必须等于磁盘实际文件数')

  const check = runRunner(['--check'])
  const seen = Number((check.stdout.match(/磁盘实际 \*\.test\.mjs：(\d+)/) || [])[1])
  const total = Number((check.stdout.match(/合计：(\d+)/) || [])[1])
  assert.equal(seen, onDisk.length)
  assert.equal(total, onDisk.length)
})

test('current 含必需回归与本文件自身，legacy 与 current 互斥', () => {
  const manifest = readManifest()
  const current = new Set(groupFiles(manifest, 'current'))
  const legacy = new Set(groupFiles(manifest, 'legacy'))

  for (const file of MUST_HAVE) assert.ok(current.has(file), '必须在 current：' + file)
  assert.ok(current.has(SELF), '本测试文件必须登记在 current.tools：' + SELF)

  const overlap = [...current].filter((file) => legacy.has(file))
  assert.deepEqual(overlap, [], 'current 与 legacy 不得重复')
})

test('清单无重复登记，且每条 excluded 都写了原因', () => {
  const manifest = readManifest()
  const all = [...groupFiles(manifest, 'current'), ...groupFiles(manifest, 'legacy'), ...manifest.excluded.map((item) => item.file)]
  assert.equal(new Set(all).size, all.length, '清单内存在重复登记')
  for (const item of manifest.excluded) {
    assert.ok(item.file, 'excluded 条目缺少 file')
    assert.ok(String(item.reason || '').trim().length > 0, 'excluded 条目缺少 reason：' + item.file)
  }
})

test('package.json 已接线到 runner：test = 闭包门禁 + runner，其余单条命令', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  // B-13：npm test 先跑打包闭包检查再跑全部 current，仍只保留这一条两段命令链。
  assert.equal(pkg.scripts.test, 'node tools/check-closure.mjs && node tools/run-tests.mjs')
  assert.equal(pkg.scripts['check:closure'], 'node tools/check-closure.mjs')
  assert.equal(pkg.scripts.test.split(' && ').length, 2, 'test 只允许闭包门禁 + runner 两段')
  assert.equal(pkg.scripts['test:kernel'], 'node tools/run-tests.mjs --area kernel')
  assert.equal(pkg.scripts['test:ui'], 'node tools/run-tests.mjs --area ui')
  assert.equal(pkg.scripts['test:tools'], 'node tools/run-tests.mjs --area tools')
  assert.equal(pkg.scripts['test:legacy'], 'node tools/run-tests.mjs legacy')
  assert.equal(pkg.scripts['test:release'], 'node tools/run-tests.mjs release')
  for (const name of ['test:kernel', 'test:ui', 'test:tools', 'test:legacy', 'test:release']) {
    assert.ok(!pkg.scripts[name].includes(' && '), name + ' 不应再使用命令链')
  }
})

test('--list 默认列出的就是 current，数量与清单一致', () => {
  const manifest = readManifest()
  const current = groupFiles(manifest, 'current')
  const listed = list([])
  assert.equal(listed.length, current.length)
  assert.deepEqual([...listed].sort(), [...current].sort())
})

test('--area 只列 current 对应领域，数量与清单一致', () => {
  const manifest = readManifest()
  for (const area of AREAS) {
    const listed = list(['--area', area])
    assert.equal(listed.length, manifest.current[area].length, '--area ' + area + ' 数量不符')
    for (const file of listed) {
      // 领域按顶层目录划分；工具领域也包含 tools/continuity/m5 下的真实测试。
      // 但任何带 /tests/ 的路径仍必须属于本领域，防止把别的领域测试塞进本区。
      assert.ok(file.startsWith(area + '/'), '--area ' + area + ' 混入其他领域：' + file)
      const testsAt = file.indexOf('/tests/')
      if (testsAt !== -1) assert.equal(file.slice(0, testsAt + '/tests/'.length), area + '/tests/', '--area ' + area + ' 混入其他领域测试：' + file)
    }
  }
})

test('legacy 列出全部历史回归；release 至少覆盖 current', () => {
  const manifest = readManifest()
  const legacy = list(['legacy'])
  assert.equal(legacy.length, EXPECTED_LEGACY)
  assert.deepEqual([...legacy].sort(), [...groupFiles(manifest, 'legacy')].sort())

  const release = list(['release'])
  const current = new Set(groupFiles(manifest, 'current'))
  for (const file of current) assert.ok(release.includes(file), 'release 缺少 current 文件：' + file)
  for (const file of manifest.release.include) assert.ok(release.includes(file), 'release 缺少 include 文件：' + file)
  assert.equal(new Set(release).size, release.length, 'release 不得重复')
})

test('未知领域与未知参数直接报错退出，不静默降级', () => {
  const badArea = runRunner(['--area', 'nope'])
  assert.notEqual(badArea.status, 0)
  assert.match(badArea.stderr, /未知领域：nope/)

  const badArg = runRunner(['--nope'])
  assert.notEqual(badArg.status, 0)
  assert.match(badArg.stderr, /未知参数：--nope/)
})
