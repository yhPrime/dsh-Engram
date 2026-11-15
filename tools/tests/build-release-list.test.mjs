/**
 * 发布构建清单守卫：tools/build-release.mjs 的 KERNEL_FILES / UI_FILES
 * 必须覆盖实际运行所需的 kernel/*.js 与 ui/*.js。漏一个文件，发布包就会在
 * 用户机器上 import 失败（0.19.43 曾漏 experience-classify.js）。
 * Run: node tools/tests/build-release-list.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const builder = fs.readFileSync(path.join(root, 'tools', 'build-release.mjs'), 'utf8')

function listOf(name) {
  const match = builder.match(new RegExp(`${name} = \\[([\\s\\S]+?)\\]`))
  assert.ok(match, `找不到 ${name}`)
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1])
}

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
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

check('kernel 发布清单覆盖全部 kernel/*.js', () => {
  const listed = new Set(listOf('KERNEL_FILES'))
  const actual = fs.readdirSync(path.join(root, 'kernel')).filter((name) => name.endsWith('.js'))
  const missing = actual.filter((name) => !listed.has(name))
  assert.deepEqual(missing, [], `发布清单漏了 kernel 文件：${missing.join(', ')}`)
  assert.ok(listed.has('tag-registry.js'), '发布清单漏了 tag-registry.js')
  assert.ok(listed.has('tag-rank.js'), '发布清单漏了 tag-rank.js')
  assert.ok(listed.has('experience-classify.js'), '发布清单漏了 experience-classify.js')
})

check('ui 发布清单覆盖全部 ui/*.js', () => {
  const listed = new Set(listOf('UI_FILES'))
  const actual = fs.readdirSync(path.join(root, 'ui')).filter((name) => name.endsWith('.js'))
  const missing = actual.filter((name) => !listed.has(name))
  assert.deepEqual(missing, [], `发布清单漏了 ui 文件：${missing.join(', ')}`)
})

check('运维迁移工具随包发布', () => {
  assert.ok(builder.includes("tools', 'migrate-tags-v2.mjs'"), 'build-release 没复制迁移工具')
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.ok(pkg.files.includes('tools/migrate-tags-v2.mjs'), 'package.files 没包含迁移工具')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed > 0 ? 1 : 0
