/**
 * 0.20.9 新功能黑盒：真实 HTTP + 安装包 tgz 解包后加载。
 * 不读内核内部模块；数据根与 DSH_HOME 全在临时目录。
 * Run: node tools/tests/blackbox-0209.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { isolateHome, tempDir, withApi, worktreeRoot } from './blackbox-harness.mjs'
import { makeWorkRoot, packAndExtract } from '../blackbox/harness.mjs'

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

isolateHome()

const newDataDir = () => path.join(tempDir('bb0209-data-'), '.exp')

/** 造一个最小会话文件（钩子靠它取 intent）。 */
function writeSession(sessionsRoot, sessionId, events) {
  const dir = path.join(sessionsRoot, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

await check('真 HTTP：/record 的 stepRewards 越界夹紧、非法值 400', async () => {
  await withApi({ source: 'live', dataDir: newDataDir() }, async (api) => {
    const ok = await api.call('/record', {
      method: 'POST',
      body: { intent: '黑盒分步回报', action: '两步走', outcome: 'success', stepRewards: [0.9, -5] },
    })
    assert.equal(ok.status, 200, ok.text)
    assert.equal(ok.json.data.G, -1)
    const bad = await api.call('/record', {
      method: 'POST',
      body: { intent: '黑盒非法分步', action: '两步走', outcome: 'success', stepRewards: ['abc'] },
    })
    assert.equal(bad.status, 400, bad.text)
  })
})

await check('真 HTTP：/settings 的 autoRecord 默认关、可开可关', async () => {
  await withApi({ source: 'live', dataDir: newDataDir() }, async (api) => {
    const first = await api.call('/settings')
    const field = first.json.data.spec.config.find((item) => item.key === 'autoRecord')
    assert.ok(field, 'spec 缺 autoRecord')
    assert.equal(field.default, false)
    assert.equal(first.json.data.config.autoRecord, false, '没存过时应按默认关')
    await api.call('/settings', { method: 'POST', body: { config: { autoRecord: true } } })
    const on = await api.call('/settings')
    assert.equal(on.json.data.config.autoRecord, true)
    await api.call('/settings', { method: 'POST', body: { config: { autoRecord: false } } })
    const off = await api.call('/settings')
    assert.equal(off.json.data.config.autoRecord, false)
  })
})

await check('安装包：tgz 解包后入口可加载，注册工具与自动记录钩子', async () => {
  const workRoot = makeWorkRoot('bb0209-pack')
  const { pkgRoot, pkgFiles } = packAndExtract(worktreeRoot, workRoot)
  assert.ok(pkgFiles.includes('kernel/auto-record.js'), '发布包缺 kernel/auto-record.js')
  assert.ok(pkgFiles.includes('kernel/skills.js'), '发布包缺 kernel/skills.js')
  const entry = await import(pathToFileURL(path.join(pkgRoot, 'index.js')).href)
  const registered = []
  const handlers = {}
  const ctx = {
    tools: { register: (tool) => registered.push(tool) },
    on(event, handler) {
      handlers[event] = handler
      assert.equal(typeof handler, 'function')
      return () => {}
    },
    effect(fn) { fn() },
  }
  const dataDir = newDataDir()
  const sessionsRoot = tempDir('bb0209-sessions-')
  writeSession(sessionsRoot, 'sess-pkg', [
    { type: 'session', cwd: 'C:\\ws' },
    { type: 'user/message', data: { content: [{ type: 'text', text: '黑盒自动记录' }] } },
    { type: 'assistant/message', data: { turn: 1 } },
  ])
  await entry.apply(ctx, { dataDir, sessionsRoot })
  const names = registered.map((tool) => tool.name)
  assert.ok(names.includes('exp_record'), JSON.stringify(names))
  assert.deepEqual(Object.keys(handlers).sort(), ['agent/turn-stopping', 'tools/result'])
  const record = registered.find((tool) => tool.name === 'exp_record')
  const out = record.execute({ intent: '黑盒安装包写入', action: '解包后直接调工具', outcome: 'success' })
  assert.equal(out.action, 'added')

  // 模拟宿主事件：工具结果 → 回合收尾，包内钩子应自动落一条 pending。
  handlers['tools/result']({ agent: { id: 'sess-pkg' }, name: 'edit', arguments: { path: 'C:\\ws\\a.js' } }, { isError: false })
  await handlers['agent/turn-stopping']({ agent: { id: 'sess-pkg' }, turn: 1 })
  const engine = entry.createEngine({ dataDir })
  const pending = engine.pending(5)
  assert.ok(pending.some((row) => row.intent === '黑盒自动记录'), JSON.stringify(pending))
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
