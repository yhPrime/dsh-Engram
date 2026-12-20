/**
 * 文档契约：README 版本徽章与包版本一致、API 文档不硬编码历史包版本、API 路由与 shell 实际路由同步。
 *
 * 为什么单独一个测试文件：这三处最容易在发版/改路由时悄悄漂移，而且不会让任何运行时测试变红。
 * Run: node tools/tests/docs-contract.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')

const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const pkg = JSON.parse(read('package.json'))
const readme = read('README.md')
const api = read('ui/API.md')
// 0.45.0 D3：路由体已按领域拆进 ui/api-*.js；契约测试对 shell + 全部 api 模块取并集，避免“拆分=文档漏检”。
const shell = ['ui/shell.js', ...fs.readdirSync(path.join(root, 'ui')).filter((name) => /^api-.*\.js$/u.test(name)).sort().map((name) => 'ui/' + name)].map(read).join('\n')
const releases = read('RELEASES.md')
const plan44 = read(path.join('归档', '计划书-2026-12-11', '计划书', '计划书-0.42-0.44-UI外壳2.0-2026-11-21.md'))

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

// ---- 1. README 版本徽章 == 根 package.json version ----

check('README 版本徽章与 package.json version 一致', () => {
  const match = readme.match(/img\.shields\.io\/badge\/version-([0-9]+\.[0-9]+\.[0-9]+)-/)
  assert.ok(match !== null, 'README 里找不到 version 徽章')
  assert.equal(match[1], pkg.version, `徽章写 ${match[1]}，package.json 是 ${pkg.version}`)
})

check('README 安装示例的 tgz 版本与 package.json version 一致', () => {
  const match = readme.match(/dsh-engram-([0-9]+\.[0-9]+\.[0-9]+)\.tgz/)
  assert.ok(match !== null, 'README 安装示例里找不到 dsh-engram-<版本>.tgz')
  assert.equal(match[1], pkg.version, `安装示例写 ${match[1]}，package.json 是 ${pkg.version}`)
})

// ---- 2. ui/API.md 不硬编码历史包版本 ----

check('ui/API.md 不出现硬编码的历史包版本（0.x.y）', () => {
  const hits = []
  const lines = api.split(/\r?\n/u)
  lines.forEach((line, index) => {
    for (const match of line.matchAll(/0\.[0-9]+\.[0-9]+/gu)) hits.push(`L${index + 1}: ${match[0]}`)
  })
  assert.deepEqual(hits, [], `API.md 仍硬编码历史包版本：${hits.join(', ')}；版本示例请用 <package-version>`)
})

check('ui/API.md 使用 <package-version> 占位', () => {
  assert.ok(api.includes('<package-version>'), 'API.md 没有 <package-version> 版本占位')
})

// ---- 3. ui/API.md 覆盖 shell.js 的真实路由 ----

function routesOf(source) {
  const routes = new Set()
  for (const match of source.matchAll(/route === '([^']+)'/gu)) routes.add(match[1])
  return [...routes].sort()
}

check('ui/API.md 覆盖 ui/shell.js 的全部 handleRequest 路由', () => {
  const routes = routesOf(shell)
  assert.ok(routes.length >= 40, `从 shell.js 只解析到 ${routes.length} 条路由，解析规则可能失效`)
  const missing = routes.filter((route) => !api.includes(route))
  assert.deepEqual(missing, [], `API.md 漏写路由：${missing.join(', ')}`)
})

// ---- 4. 关键契约必须留在文档里 ----

check('ui/API.md 写明 409 classify-conflict 与 /families/backfill 的 dryRun 语义', () => {
  assert.ok(api.includes('classify-conflict'), 'API.md 没写 409 classify-conflict')
  assert.ok(/\/families\/backfill/u.test(api), 'API.md 没写 /families/backfill')
  assert.ok(/dryRun/u.test(api), 'API.md 没写 dryRun 语义')
})

check('ui/API.md 不再把 live 写成只读真实库文件', () => {
  assert.equal(api.includes('只读真实库文件'), false, 'API.md 仍有「live 只读真实库文件」的旧口径')
  assert.ok(api.includes('可写'), 'API.md 应明确 live 可写')
})

// ---- 5. 发布记录与计划书状态口径 ----

check('开发仓 RELEASES.md 顶部标注历史快照并指向 .release 发布线', () => {
  const head = releases.split(/\r?\n/u).slice(0, 12).join('\n')
  assert.ok(head.includes('历史快照'), 'RELEASES.md 顶部缺「历史快照」标注')
  assert.ok(head.includes('.release/RELEASES.md'), 'RELEASES.md 顶部没有指向 .release/RELEASES.md')
})

check('0.42–0.44 计划书状态为「代码完成、真机未验」且无「待定版本号」', () => {
  const head = plan44.split(/\r?\n/u).slice(0, 8).join('\n')
  assert.ok(head.includes('0.44.0'), '计划书头部版本不是 0.44.0')
  assert.ok(head.includes('代码完成、真机未验'), '计划书头部状态不是「代码完成、真机未验」')
  assert.equal(plan44.includes('待定版本号'), false, '计划书仍留着「待定版本号」')
})

console.log(`\n文档契约：${passed} 通过，${failed} 失败`)
if (failed > 0) process.exitCode = 1
