/**
 * B-14 加载降级：缺一个可选文件不再让整插件「未运行」。
 *
 * 两个现场：
 *  ① kernel/passive-recall.js 改名 → kernel.apply 不抛，engram_* 工具照常注册，
 *    passive 关掉并写审计（plan 验收原话）。
 *  ② ui/platform.mjs 删除 → 包入口 index.js 仍可 import、根 apply 不抛，
 *    控制台不挂载并写「UI 缺件」审计（0.49.0 F11 现场）。
 *
 * 做法：把 kernel / ui / plugin.js / index.js / package.json 复制到临时目录，
 * 在副本里制造缺件，import 副本的模块——不改真仓。
 *
 * Run: node tests/plugin-degrade-b14.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')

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
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

function makeFixture(options = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-b14-'))
  for (const file of ['package.json', 'plugin.js', 'index.js']) {
    fs.copyFileSync(path.join(root, file), path.join(base, file))
  }
  const kernelRoot = path.join(root, 'kernel')
  fs.cpSync(kernelRoot, path.join(base, 'kernel'), {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(kernelRoot, src)
      return rel !== 'tests' && !rel.startsWith(`tests${path.sep}`) && rel !== '_tmp'
    },
  })
  if (options.copyUi !== false) fs.cpSync(path.join(root, 'ui'), path.join(base, 'ui'), { recursive: true })
  // 2026-12-22：技能线全机来源依赖 vendored skills-manager 与 fflate，夹具一并复制
  fs.cpSync(path.join(root, 'vendor'), path.join(base, 'vendor'), { recursive: true })
  fs.mkdirSync(path.join(base, 'node_modules'), { recursive: true })
  fs.cpSync(path.join(root, 'node_modules', 'fflate'), path.join(base, 'node_modules', 'fflate'), { recursive: true })
  fs.mkdirSync(path.join(base, 'home'), { recursive: true })
  return base
}

function makeCtx() {
  const registered = []
  const sections = []
  const ctx = {
    tools: { register(tool) { registered.push(tool) } },
    systemPrompt: { section(section) { sections.push(section) } },
    effect(callback) { return callback() },
    on() { return () => {} },
  }
  return { ctx, registered, sections }
}

function auditLines(dataDir) {
  try {
    return fs.readFileSync(path.join(dataDir, 'plugin-apply.log'), 'utf8')
  } catch {
    return ''
  }
}

async function withHome(base, fn) {
  const old = process.env.DSH_HOME
  process.env.DSH_HOME = path.join(base, 'home')
  try {
    return await fn()
  } finally {
    if (old === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = old
  }
}

// ① 缺 passive-recall.js：工具面照常，被动召回关掉并写审计。
await check('缺 passive-recall.js：kernel.apply 不抛，engram_record/engram_recall 仍注册，审计点名模块与受影响功能', async () => {
  const base = makeFixture()
  try {
    fs.renameSync(path.join(base, 'kernel', 'passive-recall.js'), path.join(base, 'kernel', 'passive-recall.js.bak'))
    const entry = await import(pathToFileURL(path.join(base, 'kernel', 'plugin.js')).href)
    const { ctx, registered, sections } = makeCtx()
    const dataDir = path.join(base, 'data')
    await withHome(base, () => entry.apply(ctx, { dataDir, hint: true, passiveRecall: 'on', memoryLine: true }))
    const names = registered.map((tool) => tool.name)
    assert.ok(names.includes('engram_record'), `engram_record 没注册：${names.join(',')}`)
    assert.ok(names.includes('engram_recall'), `engram_recall 没注册：${names.join(',')}`)
    assert.equal(sections.length, 1, '提示段应照常注册')
    const log = auditLines(dataDir)
    assert.match(log, /module \.\/passive-recall\.js unavailable \(passive recall disabled\)/)
    assert.match(log, /passive recall mode off \(module unavailable\)/)
    const version = await import(pathToFileURL(path.join(base, 'kernel', 'version.js')).href)
    assert.equal(version.bootInfoOf().passiveMode, 'off', '缺件时 /health 的 passiveMode 必须是 off')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// ② 缺 ui/platform.mjs：包入口可 import，根 apply 不抛，控制台不挂载并写「UI 缺件」。
await check('缺 ui/platform.mjs：index.js 可 import、apply 不抛、工具面可用、审计写 UI 缺件、控制台不挂载', async () => {
  const base = makeFixture()
  try {
    fs.rmSync(path.join(base, 'ui', 'platform.mjs'), { force: true })
    const entry = await import(pathToFileURL(path.join(base, 'index.js')).href)
    assert.equal(entry.API_PREFIX, '/exp-ui/api')
    assert.equal(entry.APP_NAME, 'Engram 记忆图谱')
    assert.equal(typeof entry.buildState, 'function', '构建器名字仍保留')
    await assert.rejects(() => entry.buildState({}), /platform|ERR_MODULE_NOT_FOUND/, '缺件时构建器调用应失败而不是驻留')

    const { ctx, registered } = makeCtx()
    const mounts = []
    ctx.inject = (deps, callback) => {
      mounts.push(deps.join(','))
      callback({ webServer: { register(definition) { mounts.push(definition.path); return () => {} } }, effect: (fn) => fn() })
    }
    const dataDir = path.join(base, 'data')
    await withHome(base, () => entry.apply(ctx, { dataDir, hint: true, memoryLine: true }))
    const names = registered.map((tool) => tool.name)
    assert.ok(names.includes('engram_record'), `engram_record 没注册：${names.join(',')}`)
    assert.equal(mounts.includes('/exp-ui/api'), false, 'UI 缺件时不应挂控制台路由')
    assert.match(auditLines(dataDir), /console api unavailable \(UI 缺件/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

// ③ 升级首启：存量 fake 密文解不开时保留密文，审计可见，且不影响工具面。
await check('启动迁移存量凭据：解不开的密文保留，审计写 noop/encrypted，工具面不受影响', async () => {
  const base = makeFixture()
  try {
    const home = path.join(base, 'home')
    fs.mkdirSync(path.join(home, 'engram'), { recursive: true })
    fs.writeFileSync(path.join(home, 'engram', 'settings.json'), JSON.stringify({ git: { tokenEnc: 'NOT-A-REAL-CIPHER' } }), 'utf8')
    const entry = await import(pathToFileURL(path.join(base, 'kernel', 'plugin.js')).href)
    const { ctx, registered } = makeCtx()
    const dataDir = path.join(base, 'data')
    await withHome(base, () => entry.apply(ctx, { dataDir, hint: false, memoryLine: true }))
    assert.ok(registered.some((tool) => tool.name === 'engram_record'))
    const saved = JSON.parse(fs.readFileSync(path.join(home, 'engram', 'settings.json'), 'utf8'))
    assert.equal(saved.git.tokenEnc, 'NOT-A-REAL-CIPHER', '解不开的密文不能丢')
    assert.match(auditLines(dataDir), /credential migration (noop|encrypted|failed)/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
