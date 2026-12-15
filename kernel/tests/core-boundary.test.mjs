/**
 * core 边界测试（M1）
 *
 * 1. 导入图守卫：core.js 递归 import 只允许核心模块，禁止 provider/plugin/index 与 @deepseek-ai；
 * 2. 纯 Node 可用：core 在无 DSH 的情况下能加载，工具工厂能建出工具并完成一次记录/召回。
 *
 * Run: node tests/core-boundary.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const kernelDir = path.dirname(here)

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

// tag-registry.js（0.20.0 P0）：标签面/别名/命名校验，纯逻辑 + 只读可选覆盖文件，属核心模块。
// tag-rank.js（P1 影子）：标签排序影子，只读 store，不写盘，属核心模块。
// P1（计划书 §5）：事件层/原文页/图骨架/记录桥均为纯 Node 存储模块，属核心。
// P4（计划书 §5）：图检索与本地模型均为纯 Node 模块（模型依赖惰性 import），属核心。
// P1/P2：治理规则、注入负反馈与用量账本均为纯 Node 模块（无 DSH/provider/写入口依赖），随核心加载。
const ALLOWED_CORE = new Set(['memory-governance.js', 'injection-feedback.js', 'usage.js', 'kernel.js', 'retrieval.js', 'cluster.js', 'store.js', 'store-lock.js', 'shard-store.js', 'shard-paths.js', 'shard-io.js', 'shard-cold.js', 'skills.js', 'skill-paths.js', 'skill-files.js', 'skill-registry.js', 'tools.js', 'settings.js', 'session.js', 'token-budget.js', 'ooxml.js', 'artifact-diff.js', 'tag-registry.js', 'tag-rank.js', 'family-tools.js', 'family-name.js', 'family-registry.js', 'objects.js', 'tool-helpers.js', 'tool-schemas.js', 'event-log.js', 'page-store.js', 'record-bridge.js', 'graph-store.js', 'graph-recall.js', 'retriever.js', 'index.js'])
const FORBIDDEN_IMPORTS = ['@deepseek-ai/', './provider', './plugin', './index']

function importsOf(file) {
  const text = fs.readFileSync(file, 'utf8')
  const found = []
  for (const match of text.matchAll(/from\s+['"]([^'"]+)['"]/g)) found.push(match[1])
  for (const match of text.matchAll(/import\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) found.push(match[1])
  return { text, found }
}

function walk(file, seen) {
  const base = path.basename(file)
  if (seen.has(base)) return
  seen.add(base)
  const { found } = importsOf(file)
  for (const spec of found) {
    for (const bad of FORBIDDEN_IMPORTS) {
      assert.ok(!spec.includes(bad), `${base} 引用了禁止的模块：${spec}`)
    }
    if (spec.startsWith('@deepseek-ai/')) assert.fail(`${base} 引用了 DSH 包：${spec}`)
    if (spec.startsWith('node:')) continue
    if (!spec.startsWith('.')) continue
    const target = path.resolve(path.dirname(file), spec)
    const relativeBase = path.basename(target)
    assert.ok(ALLOWED_CORE.has(relativeBase), `core 不应依赖 ${relativeBase}（来自 ${base}）`)
    walk(target, seen)
  }
}

await check('导入图：core 只依赖核心模块，不含 DSH/provider', () => {
  const seen = new Set()
  walk(path.join(kernelDir, 'core.js'), seen)
  assert.ok(seen.size >= 3, `core 导入图过小：${[...seen].join(',')}`)
})

await check('core 可在纯 Node 下加载，稳定导出齐全', async () => {
  const core = await import('../core.js')
  for (const name of ['buildTools', 'readStore', 'writeStore', 'rankExperiences', 'createSkill', 'readSkill', 'validateSkill', 'matchSkill', 'renderHint']) {
    assert.equal(typeof core[name], 'function', `缺少导出：${name}`)
  }
})

await check('core 工具工厂：无 DSH 也能建出工具并记录/召回', async () => {
  const core = await import('../core.js')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-core-'))
  const tools = core.buildTools((definition) => definition, { dataDir: dir })
  const names = tools.map((tool) => tool.name).sort()
  assert.deepEqual(names, ['engram_consolidate', 'engram_family', 'engram_feedback', 'engram_object', 'engram_recall', 'engram_record', 'engram_review', 'engram_skill_attach', 'engram_type'])
  const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
  const recorded = call('engram_record', { intent: '冒烟：给插件跑测试', action: '先跑 npm test', outcome: 'success', type: '代码 / 插件' })
  assert.equal(recorded.action, 'added')
  const recalled = call('engram_recall', { intent: '给插件跑测试' })
  assert.ok(recalled.candidates.length >= 1)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
