/**
 * 打包闭包检查（0.52.0 B-13）契约：包内相对 import 必须闭合；入口不可达要报告；
 * 磁盘有但没进包的文件（0.49.0 缺 ui/platform.mjs 的形态）必须 FAIL 点名。
 *
 * Run: node tools/tests/closure-check.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkClosure, expandPackageFiles, formatReport, main, relativeSpecifiersOf } from '../check-closure.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.join(here, '..', '..')

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log('  ok   ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message ? error.message : error))
  }
}

function fixture(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-closure-'))
  for (const rel of Object.keys(files)) {
    const abs = path.join(root, ...rel.split('/'))
    fs.mkdirSync(path.dirname(abs), { recursive: true })
    fs.writeFileSync(abs, files[rel], 'utf8')
  }
  return root
}

const basePkg = { name: 'fixture', version: '0.0.0', type: 'module', main: './index.js', files: ['index.js', 'lib/*.js'] }

check('① 相对 import/export/dynamic/require 都能扫出来（含行号）', () => {
  const specs = relativeSpecifiersOf([
    "import a from './a.js'",
    "export { b } from '../lib/b.js'",
    "const c = await import('./c.js')",
    "const d = require('./d.js')",
    "import 'node:fs'",
  ].join('\n'))
  assert.deepEqual(specs.map((item) => item.spec), ['./a.js', '../lib/b.js', './c.js', './d.js'])
  assert.deepEqual(specs.map((item) => item.line), [1, 2, 3, 4])
})

check('② 闭合包：ok，文件数含 package.json，edges 计数正确', () => {
  const root = fixture({
    'package.json': JSON.stringify(basePkg),
    'index.js': "import { a } from './lib/a.js'\nexport const x = a\n",
    'lib/a.js': 'export const a = 1\n',
  })
  const result = checkClosure({ root: root })
  assert.equal(result.ok, true, JSON.stringify(formatReport(result)))
  assert.equal(result.files, 3)
  assert.equal(result.edges, 1)
  assert.deepEqual(result.unreachable, [])
})

check('③ 缺文件（0.49.0 形态）：FAIL 且点名 importer -> specifier', () => {
  const root = fixture({
    'package.json': JSON.stringify(basePkg),
    'index.js': "import './lib/missing.js'\n",
  })
  const result = checkClosure({ root: root })
  assert.equal(result.ok, false)
  const miss = result.missing.find((item) => item.from === 'index.js' && item.spec === './lib/missing.js')
  assert.ok(miss !== undefined, JSON.stringify(result.missing))
  assert.equal(miss.line, 1)
  const report = formatReport(result)
  assert.ok(report.length <= 3, '报告最多 3 行')
  assert.ok(report[1].includes('./lib/missing.js'), report.join('\n'))
})

check('④ 文件在磁盘但没被 package.json#files 收进包：notInPackage，FAIL', () => {
  const root = fixture({
    'package.json': JSON.stringify(basePkg),
    'index.js': "import './platform.mjs'\n",
    'platform.mjs': 'export const p = 1\n',
  })
  const result = checkClosure({ root: root })
  assert.equal(result.ok, false)
  assert.equal(result.notPackaged.length, 1)
  assert.equal(result.notPackaged[0].target, 'platform.mjs')
  assert.ok(formatReport(result)[1].includes('platform.mjs'))
})

check('⑤ 无 import 的散文件只报告不可达，不算失败', () => {
  const root = fixture({
    'package.json': JSON.stringify(basePkg),
    'index.js': 'export const x = 1\n',
    'lib/loose.js': 'export const loose = 1\n',
  })
  const result = checkClosure({ root: root })
  assert.equal(result.ok, true, JSON.stringify(formatReport(result)))
  assert.deepEqual(result.unreachable, ['lib/loose.js'])
  assert.ok(formatReport(result).some((line) => line.includes('lib/loose.js')))
})

check('⑥ 本仓真包：闭包检查通过、文件数不少于 60、无缺件', () => {
  const result = checkClosure({ root: repoRoot })
  assert.equal(result.ok, true, JSON.stringify(formatReport(result)))
  assert.ok(result.files >= 60, 'files=' + result.files)
  assert.equal(result.missing.length, 0)
  assert.equal(result.notPackaged.length, 0)
  const declared = expandPackageFiles(repoRoot, JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).files)
  for (const rel of ['index.js', 'plugin.js', 'client.js', 'ui/platform.mjs', 'ui/shell.js']) {
    assert.ok(declared.includes(rel), '展开 files 模式应含 ' + rel)
  }
})

check('⑦ CLI 退出码：干净包 0，缺件 1，未知参数 2', () => {
  const clean = fixture({ 'package.json': JSON.stringify(basePkg), 'index.js': 'export const x = 1\n' })
  assert.equal(main([clean]), 0)
  const broken = fixture({ 'package.json': JSON.stringify(basePkg), 'index.js': "import './lib/gone.js'\n" })
  assert.equal(main([broken]), 1)
  assert.equal(main(['--bogus']), 2)
})

console.log('\n通过：' + passed + '，失败：' + failed)
if (failed > 0) process.exitCode = 1
