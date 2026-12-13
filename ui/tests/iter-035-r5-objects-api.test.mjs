/** R5 补测：GET /objects 的 HTTP 契约（0.36 路由 + 0.35 内核数据形状）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { API_PREFIX, handleRequest } from '../shell.js'
import { createMockSource } from '../mock.js'
import { createLiveSource } from '../live.js'
import { ensureDefaultTypes } from '../../kernel/store.js'
import { buildTools } from '../../kernel/core.js'

let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value },
    end(body) { this.body = String(body === undefined ? '' : body) },
  }
}
function fakeReq(url, method = 'GET') {
  return { url, method, async *[Symbol.asyncIterator]() { /* 无 body */ } }
}
async function get(source, route) {
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${route}`), res, source)
  return { status: res.statusCode, payload: JSON.parse(res.body) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-035-r5api-'))

await check('mock 数据源：available=false、total=0、不报错', async () => {
  const { payload } = await get(createMockSource(), '/objects')
  assert.equal(payload.ok, true)
  assert.equal(payload.data.available, false)
  assert.equal(payload.data.total, 0)
  assert.deepEqual(payload.data.objects, [])
})

await check('live 空目录：available=true、total=0、不建 objects.jsonl', async () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const { payload } = await get(createLiveSource({ dataDir: dir }), '/objects')
    assert.equal(payload.data.available, true)
    assert.equal(payload.data.total, 0)
    assert.equal(fs.existsSync(path.join(dir, 'objects.jsonl')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

await check('live 有对象：链/失败步/分支/族名逐字段可读，GET 不改文件', async () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('engram_object', { action: 'create', object: '改标签系统', note: '第一段', chain: [{ family: '写内核模块' }, { family: '跑 npm 测试', outcome: 'failed' }] })
    call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: 1, stepPath: [2], when: 'Node 版本不对', steps: [{ family: '安装依赖' }, { family: '跑 npm 测试' }] })
    const file = path.join(dir, 'objects.jsonl')
    const before = fs.readFileSync(file, 'utf8')
    const { status, payload } = await get(createLiveSource({ dataDir: dir }), '/objects')
    assert.equal(status, 200)
    assert.equal(payload.data.available, true)
    assert.equal(payload.data.total, 1)
    const obj = payload.data.objects[0]
    assert.equal(obj.object, '改标签系统')
    assert.equal(obj.chains.length, 1)
    assert.equal(obj.chains[0].note, '第一段')
    assert.deepEqual(obj.chains[0].steps.map((step) => step.family), ['写内核模块', '跑 npm 测试'])
    assert.equal(obj.chains[0].steps[1].outcome, 'failed')
    assert.equal(obj.chains[0].steps[1].branches[0].when, 'Node 版本不对')
    assert.deepEqual(obj.chains[0].steps[1].branches[0].steps.map((step) => step.family), ['安装依赖', '跑 npm 测试'])
    assert.deepEqual(obj.hints, [])
    assert.equal(fs.readFileSync(file, 'utf8'), before, 'GET /objects 不得改写对象库')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

await check('live 常用分支：hints 给出概率与族 id（契约里已注明是 id）', async () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    for (let round = 0; round < 3; round += 1) {
      if (round === 0) call('engram_object', { action: 'create', object: '每次都装依赖', chain: [{ family: '跑 npm 测试', outcome: 'failed' }] })
      else call('engram_object', { action: 'append', object: '每次都装依赖', chain: [{ family: '跑 npm 测试', outcome: 'failed' }] })
      call('engram_object', { action: 'branch', object: '每次都装依赖', chainIndex: round + 1, stepPath: [1], when: '依赖没装', steps: [{ family: '安装依赖' }] })
    }
    const { payload } = await get(createLiveSource({ dataDir: dir }), '/objects')
    const hints = payload.data.objects[0].hints
    assert.equal(hints.length, 1)
    assert.equal(hints[0].count, 3)
    assert.equal(hints[0].reason, 'steps')
    assert.match(String(hints[0].steps[0]), /^fm_/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

await check('坏对象库：available=false 且带 error，不把整页打崩', async () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    fs.writeFileSync(path.join(dir, 'objects.jsonl'), '{"id":"ob_1"}\n半截\n', 'utf8')
    const { status, payload } = await get(createLiveSource({ dataDir: dir }), '/objects')
    assert.equal(status, 200)
    assert.equal(payload.data.available, false)
    assert.equal(payload.data.total, 0)
    assert.match(String(payload.data.error), /第 2 行不是合法对象/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
