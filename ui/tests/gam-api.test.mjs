/**
 * `GET /gam` 只读契约：信封 / missing / empty / corrupt。
 *
 * 独立运行：node ui/tests/gam-api.test.mjs
 * 全部指向临时数据目录，不碰真实记忆图谱。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { API_PREFIX, handleRequest } from '../shell.js'

// 隔离设置文件：否则 resolveEngramDataDir 会读用户真实的 ~/.dsh/engram/settings.json。
const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-gam-api-home-'))
process.env.DSH_HOME = testHome
delete process.env.ENGRAM_DATA_DIR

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

function fakeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value },
    end(body) { this.body = String(body === undefined ? '' : body) },
  }
}

function sourceOf(dataDir) {
  return { read: () => ({ dataDir }), hot: () => ({}) }
}

async function call(dataDir) {
  const res = fakeRes()
  const req = { url: `${API_PREFIX}/gam`, method: 'GET' }
  await handleRequest(req, res, sourceOf(dataDir))
  return JSON.parse(res.body)
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'engram-gam-api-'))
}

function nodesFile(dataDir, content) {
  const dir = path.join(dataDir, 'gam', 'graph')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'nodes.jsonl'), content)
}

await check('envelope：成功也走 { ok: true, data }，与其它路由一致', async () => {
  const dir = tempDir()
  const payload = await call(dir)
  assert.equal(payload.ok, true)
  assert.equal(typeof payload.data, 'object')
  assert.equal(payload.data.status, 'missing')
})

await check('missing：没有 nodes.jsonl 时明确未建图，计数全 0，配置只读透出', async () => {
  const dir = tempDir()
  const payload = await call(dir)
  assert.equal(payload.data.status, 'missing')
  assert.deepEqual(payload.data.counts, { nodes: 0, themes: 0, atomics: 0, edges: 0, pointers: 0, unresolved: 0, pages: 0, events: 0 })
  assert.deepEqual(payload.data.themes, [])
  assert.deepEqual(payload.data.atomics, [])
  assert.deepEqual(payload.data.edges, [])
  assert.equal(payload.data.root, path.join(dir, 'gam'))
  assert.ok('gamStore' in payload.data.config)
  assert.ok('consolidation' in payload.data.config)
})

await check('empty：nodes.jsonl 存在但没有节点时是空图，不是未建图', async () => {
  const dir = tempDir()
  nodesFile(dir, '')
  const payload = await call(dir)
  assert.equal(payload.data.status, 'empty')
  assert.equal(payload.data.counts.nodes, 0)
})

await check('corrupt：截断的尾行明确报损坏，不抛 500', async () => {
  const dir = tempDir()
  nodesFile(dir, '{"v":1,"seq":1}\n{"v":1')
  const payload = await call(dir)
  assert.equal(payload.ok, true)
  assert.equal(payload.data.status, 'corrupt')
  assert.match(String(payload.data.message), /incomplete tail/)
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exitCode = 1
