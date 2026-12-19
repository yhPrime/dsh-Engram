/**
 * 发布构建清单守卫：tools/build-release.mjs 的复制清单必须与实际运行文件、
 * 根 package.json#files 三者一致。
 * - 漏一个文件，发布包就会在用户机器上 import 失败（0.19.43 曾漏 experience-classify.js）。
 * - 复制了但没进 package.json#files，则 npm pack 不带，运维脚本在安装包里就是空的。
 * Run: node tools/tests/build-release-list.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ROOT_FILES,
  KERNEL_FILES,
  KERNEL_ASSET_FILES,
  CHANNEL_FILES,
  UI_FILES,
  TOOL_FILES,
  collectSources,
  checkPackaging,
  matchesPattern,
} from '../build-release.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
const builder = fs.readFileSync(path.join(root, 'tools', 'build-release.mjs'), 'utf8')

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

check('kernel 发布清单覆盖全部 kernel/*.js', () => {
  const listed = new Set(KERNEL_FILES)
  const actual = fs.readdirSync(path.join(root, 'kernel')).filter((name) => name.endsWith('.js'))
  const missing = actual.filter((name) => !listed.has(name))
  assert.deepEqual(missing, [], '发布清单漏了 kernel 文件：' + missing.join(', '))
  assert.ok(listed.has('tag-registry.js'), '发布清单漏了 tag-registry.js')
  assert.ok(listed.has('tag-rank.js'), '发布清单漏了 tag-rank.js')
  assert.ok(listed.has('experience-classify.js'), '发布清单漏了 experience-classify.js')
})

check('consolidate/runtime.js 与 channel 发布清单覆盖实际模块', () => {
  assert.ok(KERNEL_FILES.includes('consolidate/runtime.js'), '发布清单漏了 consolidate/runtime.js')
  const actualChannel = fs.readdirSync(path.join(root, 'channel')).filter((name) => name.endsWith('.mjs')).sort()
  assert.deepEqual(actualChannel, CHANNEL_FILES.slice().sort(), 'channel 发布清单与实际 .mjs 不一致')
  assert.ok(pkg.files.includes('channel/*.mjs'), 'package.files 没包含 channel/*.mjs')
  const sources = collectSources(root)
  const missing = actualChannel.filter((name) => !sources.entries.some((entry) => entry.rel === 'channel/' + name && entry.pack))
  assert.deepEqual(missing, [], '构建清单漏了 channel 文件：' + missing.join(', '))
})

check('ui 发布清单覆盖全部 ui/*.js', () => {
  const listed = new Set(UI_FILES)
  const actual = fs.readdirSync(path.join(root, 'ui')).filter((name) => name.endsWith('.js'))
  const missing = actual.filter((name) => !listed.has(name))
  assert.deepEqual(missing, [], '发布清单漏了 ui 文件：' + missing.join(', '))
})

check('包根发布入口文件都在 ROOT_FILES 里且真实存在', () => {
  for (const file of ROOT_FILES) {
    assert.ok(fs.existsSync(path.join(root, file)), 'ROOT_FILES 里的文件不存在：' + file)
  }
  for (const must of ['index.js', 'plugin.js', 'client.js', 'cordis.patch.yml', 'icon.svg']) {
    assert.ok(ROOT_FILES.includes(must), 'ROOT_FILES 漏了 ' + must)
  }
  assert.ok(ROOT_FILES.length === 5, 'ROOT_FILES 数量异常：' + ROOT_FILES.length)
})

check('运维工具随包发布，且复制清单与 package.json#files 双向一致', () => {
  for (const name of TOOL_FILES) {
    const rel = 'tools/' + name
    assert.ok(pkg.files.includes(rel), 'package.files 没包含 ' + rel)
  }
  const listedTools = pkg.files.filter((item) => item.startsWith('tools/')).sort()
  const builtTools = TOOL_FILES.map((name) => 'tools/' + name).sort()
  assert.deepEqual(listedTools, builtTools, 'build-release 复制清单与 package.json#files 的 tools 不一致')
  assert.ok(TOOL_FILES.includes('split-actions.mjs'), 'split-actions.mjs 应纳入发布清单')
  assert.ok(TOOL_FILES.includes('flatten-types.mjs'), 'flatten-types.mjs 应纳入发布清单')
  assert.ok(TOOL_FILES.includes('migrate-tags-v2.mjs'), 'migrate-tags-v2.mjs 应纳入发布清单')
  assert.ok(TOOL_FILES.includes('graph-perf-report.mjs'), 'graph-perf-report.mjs 应纳入发布清单')
})

check('全部受管文件都被 package.json#files 覆盖（docs/images 为仓库展示资源，不进 npm 包）', () => {
  const sources = collectSources(root)
  const packaging = checkPackaging(sources.entries, sources.releasePkg)
  assert.deepEqual(packaging.missing, [], '这些受管文件不会被 npm pack 带上：' + packaging.missing.join(', '))
  assert.ok(packaging.exempt.length > 0, 'docs/images 应作为 repo-only 资源存在')
  const badExempt = packaging.exempt.filter((rel) => !rel.startsWith('docs/images/'))
  assert.deepEqual(badExempt, [], 'repo-only 豁免只应来自 docs/images：' + badExempt.join(', '))
  for (const name of TOOL_FILES) {
    const entry = sources.entries.find((item) => item.rel === 'tools/' + name)
    assert.ok(entry, '构建清单缺工具：' + name)
    assert.ok(entry.pack, '工具应进 npm 包：' + name)
  }
})

check('清单匹配器支持 kernel/*.js、ui/locale/*.json 与精确路径', () => {
  assert.ok(matchesPattern('kernel/*.js', 'kernel/store.js'))
  assert.ok(!matchesPattern('kernel/*.js', 'kernel/nested/store.js'))
  assert.ok(matchesPattern('ui/locale/*.json', 'ui/locale/zh.json'))
  assert.ok(matchesPattern('tools/split-actions.mjs', 'tools/split-actions.mjs'))
  assert.ok(!matchesPattern('tools/split-actions.mjs', 'tools/other.mjs'))
})

check('发布脚本改为「身份守卫 + 构建清单」且不再递归清空目标仓', () => {
  assert.ok(builder.includes('assertReleaseRoot'), '缺少目标仓身份守卫')
  assert.ok(!builder.includes('rmSync(releaseRoot'), '不得对目标仓递归删除')
  assert.ok(builder.includes('unlinkSync'), '过期产物应逐项 unlink')
  assert.ok(builder.includes('rmdirSync'), '过期空目录应逐项 rmdir')
  assert.ok(builder.includes('.release-manifest.json'), '缺少构建清单文件')
  assert.ok(builder.includes("if (!fs.existsSync(gitignorePath))"), '.gitignore 应仅在缺失时创建')
  assert.ok(!builder.includes('Engram（记忆痕迹）：经验与技能引擎 + **经验库控制台**'), 'README 死写模板应已删除（README 只认开发仓一份）')
})

check('持续装配的计量模块与钉定的真实 tokenizer 资产纳入发布清单且被 package.files 覆盖', () => {
  for (const name of ['continuity/meter-observer.js','continuity/tokenizer.js','persistence/meter-migrations.js','persistence/meter-schema.js','persistence/meter-repository.js','persistence/meter-runtime.js']) assert.ok(KERNEL_FILES.includes(name), '发布清单漏了 ' + name)
  assert.ok(pkg.files.includes('kernel/continuity/tokenizer-assets/deepseek-v4/*.json'), 'package.files 漏了真实 tokenizer 资产')
  const sources = collectSources(root)
  for (const name of KERNEL_ASSET_FILES) { const entry = sources.entries.find((item) => item.rel === 'kernel/' + name); assert.ok(entry, '清单漏了资产 ' + name); assert.ok(entry.pack, '资产必须随包 ' + name) }
  assert.ok(KERNEL_ASSET_FILES.some((name) => name.endsWith('/tokenizer.json')))
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exitCode = failed > 0 ? 1 : 0
