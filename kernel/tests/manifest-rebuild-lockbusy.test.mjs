/**
 * 回归：manifest / 分片不一致时，重建必须抛出真实原因（hash、count 不符），
 * 不能因为 lockBusyError 未定义抛 ReferenceError 把原因吞掉。
 * 事故：2026-11-29 手改 library/*.jsonl 不同步 manifest 后，所有经验库工具只回一行
 * "lockBusyError is not defined"。
 * Run: node kernel/tests/manifest-rebuild-lockbusy.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { readStore, rebuildManifest, writeStore } from '../store.js'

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

function tmpDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'exp-manifest-')) }

function seedRow() {
  return {
    id: 'ex_manifest0001',
    ts: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    hits: 1,
    intent: '造一条经验',
    action: '写用例',
    state: {},
    G: 0.5,
    outcome: 'success',
    note: '正文',
    origin: 'manual',
    typeId: 'ty_other',
    typeName: '未分类',
    deleted_at: null,
    superseded_by: null,
  }
}

/** 只造分片、不造 manifest：形状与真实分族库一致（library/<typeId>/<name>.jsonl）。 */
function seedShard(dir, rows = 1) {
  const typeDir = path.join(dir, 'library', 'ty_other')
  fs.mkdirSync(typeDir, { recursive: true })
  const name = 'ty_other~deadbeef.jsonl'
  const text = Array.from({ length: rows }, (_, i) => `${JSON.stringify({ ...seedRow(), id: `ex_manifest000${i + 1}` })}\n`).join('')
  fs.writeFileSync(path.join(typeDir, name), text, 'utf8')
  return { rel: `library/ty_other/${name}`, typeDir, name, text }
}

function capture(fn) {
  try { fn(); return null } catch (error) { return error }
}

function escapeRe(text) { return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

function assertRealCause(error, label) {
  assert.ok(error, `${label}：应当抛错`)
  const message = String((error && error.message) || '')
  assert.equal(error instanceof ReferenceError, false, `${label}：不应是 ReferenceError：${message}`)
  assert.equal(/is not defined/u.test(message), false, `${label}：不应出现 is not defined：${message}`)
  assert.match(message, /manifest\/分片不一致/u, `${label}：缺少「manifest/分片不一致」前缀：${message}`)
  return message
}

check('manifest 声明 hash 与分片不符（_index 不认该文件）：抛 hash 不符，不是 ReferenceError', () => {
  const dir = tmpDir()
  const { rel } = seedShard(dir)
  const error = capture(() => rebuildManifest(dir, { buckets: [{ file: rel, count: 1, hash: '0'.repeat(40) }] }))
  const message = assertRealCause(error, 'hash 不符')
  assert.match(message, /hash\s*不符/u, `应说明 hash 不符：${message}`)
  assert.match(message, new RegExp(escapeRe(rel), 'u'), `应带桶相对路径：${message}`)
  assert.match(message, /00000000/u, `应带声明 hash 前 8 位：${message}`)
})

check('_index 声明 hash 与分片不符：抛 hash 不符，且带声明/实际 hash 前 8 位', () => {
  const dir = tmpDir()
  const { typeDir, name } = seedShard(dir)
  fs.writeFileSync(path.join(typeDir, '_index.json'), JSON.stringify({
    families: [{ file: name, count: 1, hash: '1'.repeat(40) }],
  }), 'utf8')
  const error = capture(() => rebuildManifest(dir))
  const message = assertRealCause(error, '_index hash 不符')
  assert.match(message, /hash\s*不符/u, `应说明 hash 不符：${message}`)
  assert.match(message, /声明 11111111/u, `应带声明 hash 前 8 位：${message}`)
  assert.match(message, /实际 [0-9a-f]{8}/u, `应带实际 hash 前 8 位：${message}`)
})

check('分片行数少于 manifest 声明：抛 count 不符，不是 ReferenceError', () => {
  const dir = tmpDir()
  const { rel } = seedShard(dir, 1)
  const error = capture(() => rebuildManifest(dir, { buckets: [{ file: rel, count: 3, hash: '' }] }))
  const message = assertRealCause(error, 'count 不符')
  assert.match(message, /count=3，实际 1 行/u, `应带声明/实际行数：${message}`)
})

check('正常库：重建照旧成功（修复没把正常路径变成报错）', () => {
  const dir = tmpDir()
  const store = readStore(dir)
  store.experiences.push(seedRow())
  writeStore(dir, store)
  const rebuilt = rebuildManifest(dir)
  assert.ok(rebuilt && Array.isArray(rebuilt.buckets), '重建应返回带 buckets 的 manifest')
  const total = rebuilt.buckets.reduce((sum, bucket) => sum + Number(bucket.count || 0), 0)
  assert.equal(total, 1, `重建后总条数应为 1，实际 ${total}`)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
