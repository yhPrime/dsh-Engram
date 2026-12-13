/**
 * 0.38 P5：自动记录「多步→对象链 / 单步→经验」分流（默认关，开启后生效）。
 * Run: node kernel/tests/auto-record-object.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { classifyAutoTurn, buildAutoObject, createAutoRecorder, DEFAULT_OBJECT_MIN_STEPS } from '../auto-record.js'

let passed = 0
let failed = 0
const pending = []
function check(name, fn) {
  try {
    const result = fn()
    if (result && typeof result.then === 'function') {
      pending.push(result.then(
        () => { passed += 1; console.log(`  ok   ${name}`) },
        (error) => { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`) },
      ))
    } else { passed += 1; console.log(`  ok   ${name}`) }
  } catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`) }
}
const tempDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p))
function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((e) => JSON.stringify(e)).join('\n'), 'utf8')
}
const pwsh = (command) => ({ name: 'pwsh', args: { command }, isError: false })

// —— classifyAutoTurn ——
check('classifyAutoTurn：交付步数达门槛→object，否则 experience', () => {
  assert.equal(classifyAutoTurn([pwsh('git push'), pwsh('npm test'), pwsh('npm pack')]), 'object')
  assert.equal(classifyAutoTurn([pwsh('npm test')]), 'experience')
  assert.equal(classifyAutoTurn([]), 'experience')
})
check('classifyAutoTurn：只读工具不算交付步', () => {
  assert.equal(classifyAutoTurn([{ name: 'read', args: {} }, { name: 'grep', args: {} }, pwsh('npm test')]), 'experience')
})
check('classifyAutoTurn：门槛可配（不定死）', () => {
  const two = [pwsh('git push'), pwsh('npm test')]
  assert.equal(classifyAutoTurn(two, { objectMinSteps: 2 }), 'object')
  assert.equal(classifyAutoTurn(two, { objectMinSteps: 5 }), 'experience')
  assert.equal(DEFAULT_OBJECT_MIN_STEPS >= 2, true)
})

// —— buildAutoObject ——
check('buildAutoObject：多步生成对象链，每步带推导族', () => {
  const out = buildAutoObject({ sessionId: 's', turn: 1, cwd: 'C:\\ws', intent: '发布插件到 GitHub', tools: [pwsh('git add -A'), pwsh('git commit -m x'), pwsh('git push origin main')] })
  assert.ok(out, '应生成对象入参')
  assert.equal(out.action, 'create')
  assert.equal(out.object, '发布插件到 GitHub')
  assert.ok(out.chain.length >= 2)
  assert.ok(out.chain.every((step) => typeof step.family === 'string' && step.family !== ''))
})
check('buildAutoObject：单步/不足门槛返回 null', () => {
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '发布插件到 GitHub', tools: [pwsh('git push')] }), null)
})
check('buildAutoObject：推不出族的步骤跳过；全推不出返回 null', () => {
  const out = buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '做一件杂事', tools: [pwsh('xyzunknowncommand'), pwsh('anotherunknown'), pwsh('thirdunknown')] })
  assert.equal(out, null)
})
check('buildAutoObject：意图不可记返回 null', () => {
  assert.equal(buildAutoObject({ sessionId: 's', turn: 1, cwd: '', intent: '嗯', tools: [pwsh('git push'), pwsh('npm test'), pwsh('npm pack')] }), null)
})

// —— 路由集成（autoRecord 显式开启）——
check('路由：多步回合走 engram_object，单步走 engram_record', async () => {
  const root = tempDir('exp-auto-obj-')
  try {
    writeSession(root, 'sess-obj', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件做发布并验证' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const recordCalls = []
    const objectCalls = []
    const recorder = createAutoRecorder({
      config: { autoRecord: true, sessionsRoot: root },
      record: { execute: async (args) => { recordCalls.push(args) } },
      object: { execute: async (args) => { objectCalls.push(args) } },
      audit: () => {},
    })
    for (const command of ['git add -A', 'git commit -m x', 'git push origin main']) {
      recorder.onToolResult({ agent: { id: 'sess-obj' }, name: 'pwsh', arguments: { command } }, { isError: false })
    }
    await recorder.onTurnStopping({ agent: { id: 'sess-obj' }, turn: 1 })
    assert.equal(objectCalls.length, 1, '多步应走对象')
    assert.equal(recordCalls.length, 0)
    assert.equal(objectCalls[0].action, 'create')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
check('路由：默认关（autoRecord 未开）完全不落', async () => {
  const root = tempDir('exp-auto-off-')
  try {
    writeSession(root, 'sess-off', [
      { type: 'session', cwd: 'C:\\ws' },
      { type: 'user/message', data: { content: [{ type: 'text', text: '给插件做发布并验证' }] } },
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const recordCalls = []
    const objectCalls = []
    const recorder = createAutoRecorder({
      config: { autoRecord: false, sessionsRoot: root },
      record: { execute: async (args) => { recordCalls.push(args) } },
      object: { execute: async (args) => { objectCalls.push(args) } },
      audit: () => {},
    })
    recorder.onToolResult({ agent: { id: 'sess-off' }, name: 'pwsh', arguments: { command: 'git push' } }, { isError: false })
    await recorder.onTurnStopping({ agent: { id: 'sess-off' }, turn: 1 })
    assert.equal(recordCalls.length, 0)
    assert.equal(objectCalls.length, 0)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

await Promise.all(pending)
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
