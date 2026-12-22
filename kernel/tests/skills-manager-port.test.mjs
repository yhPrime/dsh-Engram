/**
 * @michengai/dsh-skills-manager v1.5.19 移植回归（dsh-engram 适配层）。
 * 只验证本地 vendor 的宿主挂载路径与多来源读取，不联网、不写真实数据根。
 * Run: node kernel/tests/skills-manager-port.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { mountSkillsManager } from '../skills-manager-host.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}`); console.log(`       ${error && error.stack ? error.stack : error}`) }
}

function fakeHost() {
  const events = []
  const providers = []
  const tools = []
  const routes = []
  const disposed = []
  const ctx = {
    skills: { registerProvider(fn) { providers.push(fn); return () => {} } },
    tools: { register(def) { tools.push(def.name); return () => {} } },
    on(event, _fn) { events.push(event); return () => {} },
    effect(fn) { const d = fn(); if (typeof d === 'function') disposed.push(d); return () => {} },
    get() { return undefined },
    logger: { warn() {}, info() {}, debug() {}, error() {} },
    emit() {},
    inject(deps, cb) {
      if (deps.includes('skills')) { cb(ctx); return }
      if (deps.includes('webServer')) {
        cb({
          webServer: { register(def) { routes.push(def); return () => {} } },
          effect(fn) { const d = fn(); if (typeof d === 'function') disposed.push(d); return () => {} },
        })
      }
    },
  }
  return { ctx, events, providers, tools, routes }
}

const vendor = path.join(root, 'vendor', 'dsh-skills-manager')

await check('vendor 署名、协议与来源记录齐全（Apache-2.0 / v1.5.19 / PROVENANCE）', () => {
  const license = fs.readFileSync(path.join(vendor, 'LICENSE'), 'utf8')
  assert.match(license, /Apache License/)
  const provenance = fs.readFileSync(path.join(vendor, 'PROVENANCE.md'), 'utf8')
  assert.match(provenance, /v1\.5\.19/)
  assert.match(provenance, /Apache-2\.0/)
  const notice = fs.readFileSync(path.join(root, 'THIRD-PARTY-NOTICES.md'), 'utf8')
  assert.match(notice, /dsh-skills-manager v1\.5\.19/)
  assert.match(notice, /Apache-2\.0/)
})

await check('挂载进 Engram：注册 provider、create_skill 工具、管理路由与宿主事件', async () => {
  const host = fakeHost()
  const audit = []
  const scheduled = await mountSkillsManager(host.ctx, {}, { audit: (line) => audit.push(line) })
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(scheduled, true)
  assert.equal(host.providers.length, 1, '应有且只有一个全局技能 provider')
  assert.deepEqual(host.tools, ['create_skill'])
  assert.ok(host.routes.some((route) => route.path === '/api/michengai/dsh-skills-manager' && route.kind === 'prefix'), '未注册技能管理 API 前缀')
  for (const name of ['agent/created', 'agent/disposed', 'tools/pre-execute']) assert.ok(host.events.includes(name), '缺事件 ' + name)
  assert.ok(audit.some((line) => line.includes('mounted')), '未记录挂载审计：' + audit.join(' | '))
})

await check('skillsManager=false 时不挂载（留给开关的显式关闭位）', async () => {
  const host = fakeHost()
  const scheduled = await mountSkillsManager(host.ctx, { skillsManager: false }, { audit: () => {} })
  await new Promise((resolve) => setTimeout(resolve, 20))
  assert.equal(scheduled, false)
  assert.equal(host.providers.length, 0)
  assert.deepEqual(host.tools, [])
})

await check('provider 实读全机来源：公共 Agent 与 Codex 目录里的 SKILL.md 进入候选并可取正文', async () => {
  const keys = ['DSH_HOME', 'DSH_AGENTS_HOME', 'DSH_CODEX_HOME']
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-sm-port-'))
  const writeSkill = (base, slug) => {
    const dir = path.join(base, 'skills', slug)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${slug}\ndescription: port test ${slug}\n---\n\n# ${slug}\n`, 'utf8')
  }
  process.env.DSH_HOME = path.join(tmp, 'dsh-home')
  process.env.DSH_AGENTS_HOME = path.join(tmp, 'agents-home')
  process.env.DSH_CODEX_HOME = path.join(tmp, 'codex-home')
  // DSH 原生目录由宿主原生 provider 直接提供（上游不重复给 overlay 候选）；
  // 外部 Agent 来源经上游 provider 进入宿主目录。
  writeSkill(path.join(tmp, 'dsh-home'), 'port-alpha')
  writeSkill(path.join(tmp, 'agents-home'), 'port-beta')
  writeSkill(path.join(tmp, 'codex-home'), 'port-gamma')
  try {
    const host = fakeHost()
    await mountSkillsManager(host.ctx, {}, { audit: () => {} })
    await new Promise((resolve) => setTimeout(resolve, 60))
    assert.equal(host.providers.length, 1)
    const provider = host.providers[0]({ invalidate() {} })
    const candidates = await provider.list({ cwd: tmp })
    const byName = new Map(candidates.map((item) => [item.name, item]))
    assert.ok(byName.has('port-beta'), 'DSH_AGENTS_HOME/skills 的 port-beta 未进入候选')
    assert.ok(byName.has('port-gamma'), 'DSH_CODEX_HOME/skills 的 port-gamma 未进入候选')
    assert.equal(byName.get('port-beta').source, 'agent-agents')
    assert.equal(byName.get('port-gamma').source, 'agent-codex')
    const got = await provider.get(byName.get('port-beta'), { cwd: tmp })
    assert.ok(got && String(got.content).includes('# port-beta'), 'provider.get 未返回正文')
  } finally {
    for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key] }
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
