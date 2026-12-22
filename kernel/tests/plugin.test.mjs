/**
 * DSH 插件入口测试：apply 注册工具（直接 ctx.tools 或经 inject 回退），不依赖宿主 SDK。
 * Run: node tests/plugin.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-provider-plugin-'))
const mod = await import('../plugin.js')
import { readStore } from '../store.js'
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

function ctxWithTools(registered) {
  return { tools: { register: (tool) => registered.push(tool) } }
}

await check('插件入口：name / inject / apply 存在', () => {
  assert.equal(mod.name, 'dsh-engram')
  assert.deepEqual(mod.inject, ['tools', 'systemPrompt'])
  assert.equal(typeof mod.apply, 'function')
})

await check('apply：ctx.tools 直接注册七个工具', async () => {
  const registered = []
  await mod.apply(ctxWithTools(registered), { dataDir: dir, memoryLine: true })
  assert.deepEqual(registered.map((tool) => tool.name).sort(), ['engram_consolidate', 'engram_family', 'engram_feedback', 'engram_object', 'engram_recall', 'engram_record', 'engram_review', 'engram_skill_attach', 'engram_type'])
  assert.ok(registered.every((tool) => typeof tool.execute === 'function'))
})

await check('apply：没有 ctx.tools 时经 inject 回退注册', async () => {
  const registered = []
  const sections = []
  const ctx = {
    inject(deps, cb) {
      if (deps.includes('tools')) cb({ tools: { register: (tool) => registered.push(tool) } })
      if (deps.includes('systemPrompt')) cb({ systemPrompt: { section: (section) => sections.push(section) } })
    },
  }
  await mod.apply(ctx, { dataDir: dir, memoryLine: true })
  assert.deepEqual(registered.map((tool) => tool.name).sort(), ['engram_consolidate', 'engram_family', 'engram_feedback', 'engram_object', 'engram_recall', 'engram_record', 'engram_review', 'engram_skill_attach', 'engram_type'])
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'exp-lib')
})

await check('每轮提示：renderHint 含类型目录/上限且有长度上限', async () => {
  const { renderHint, renderHintFull } = await import('../store.js')
  const hint = renderHint({ dataDir: dir, providerStateFile: path.join(dir, 'none.json'), mnemonDataDir: path.join(dir, 'none') })
  // 0.13.0：默认瘦身档只留用法与条数，不再列类型目录。
  assert.ok(hint.includes('engram_recall'))
  assert.ok(hint.includes('engram_record'))
  assert.ok(hint.length <= 900)
  // full 档保留类型目录（回滚用）。
  const full = renderHintFull({ dataDir: dir, providerStateFile: path.join(dir, 'none.json'), mnemonDataDir: path.join(dir, 'none') })
  assert.ok(full.includes('未分类'))
  assert.ok(full.includes('类型'))
  assert.ok(full.length <= 900)
})

await check('apply：带事件上下文时注册自动记录钩子', async () => {
  const registered = []
  const listeners = []
  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    on(event, handler) {
      listeners.push({ event, handler })
      return () => {}
    },
    effect(fn) { fn() },
  }
  await mod.apply(ctx, { dataDir: dir, memoryLine: true })
  // 0.49.0：技能目录与被动召回挂 agent/pre-step；2026-12-22 独立技能卡通道再加一个 pre-step，共 3 个。
  // P2：被动召回额外订阅 session/event（compaction 后重置去重状态、disposed 清理）。
  assert.deepEqual([...new Set(listeners.map((item) => item.event))].sort(), ['agent/pre-step', 'agent/turn-stopping', 'session/event', 'tools/result'])
  assert.equal(listeners.filter((item) => item.event === 'agent/pre-step').length, 3)
  assert.equal(listeners.filter((item) => item.event === 'session/event').length, 1)
  assert.ok(listeners.every((item) => typeof item.handler === 'function'))
})

await check('apply：工具写读同一 dataDir', async () => {
  const registered = []
  await mod.apply(ctxWithTools(registered), { dataDir: dir, memoryLine: true })
  const record = registered.find((tool) => tool.name === 'engram_record')
  const recall = registered.find((tool) => tool.name === 'engram_recall')
  record.execute({ intent: '做一份任务卡', action: '生成任务卡 docx 并排版', outcome: 'success', type: '文档 / 教案' })
  const out = recall.execute({ intent: '做一份任务卡', limit: 3 })
  assert.ok(out.candidates.length >= 1)
  // 0.14.0 起落盘入口是 manifest.json（旧单文件迁移为 exp-lib.legacy.json）。
  assert.ok(fs.existsSync(path.join(dir, 'manifest.json')))
})

await check('记忆线总开关关闭：不注册被动召回与记忆提示段，技能目录与工具仍在', async () => {
  const registered = []
  const listeners = []
  const sections = []
  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    systemPrompt: { section: (section) => sections.push(section) },
    on(event, handler) { listeners.push({ event, handler }); return () => {} },
    effect(fn) { fn() },
  }
  await mod.apply(ctx, { dataDir: dir, memoryLine: false })
  assert.ok(registered.length >= 7, '技能线所需工具不应被记忆总开关移除')
  assert.equal(sections.length, 0, '关闭记忆线后不应注册记忆提示段')
  assert.equal(listeners.filter((item) => item.event === 'session/event').length, 0, '关闭后不应注册被动召回（session/event）')
  assert.equal(listeners.filter((item) => item.event === 'agent/pre-step').length, 2, '关闭记忆线后应只剩技能目录 + 独立技能卡两个 pre-step，不含被动召回')
})

try {
  fs.rmSync(dir, { recursive: true, force: true })
} catch {}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
