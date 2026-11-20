/**
 * flat 库读安全（0.37.0 事故回归）
 *
 * 事故：hasShardFiles() 不认 `library/<族>~<hash>.jsonl`（flat 布局文件直接躺在 library 根），
 * 读一次库就把 manifest 判成「没有分片」→ rebuildManifest 掉进 legacy 分支 →
 * 用空 buckets 覆盖 manifest，控制台从 335 条变 0 条。
 *
 * 本用例只读：造一个 flat 库，连续读两次，manifest 的字节必须一个都不变。
 * Run: node kernel/tests/flat-read-safety.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

import { ensureDefaultTypes, readStore, writeStore } from '../store.js'
import { hasShardFiles } from '../shard-store.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-flat-read-'))
const manifestPath = path.join(dir, 'manifest.json')
const sha = () => createHash('sha256').update(fs.readFileSync(manifestPath)).digest('hex')
const readManifestJson = () => JSON.parse(fs.readFileSync(manifestPath, 'utf8'))

function seed() {
  ensureDefaultTypes(dir)
  const store = readStore(dir)
  store.experiences.push(
    { id: 'ex_flat_1', intent: '推送发布', action: 'git push', outcome: 'success', family: 'git 推送', context: ['推送'], G: 0.8, ts: '2026-11-19T00:00:00.000Z', typeId: 'ty_other', typeName: '未分类', verdict: 'decided', hits: 1 },
    { id: 'ex_flat_2', intent: '跑校验', action: 'npm test', outcome: 'success', family: '跑测试', context: ['校验'], G: 0.9, ts: '2026-11-19T01:00:00.000Z', typeId: 'ty_other', typeName: '未分类', verdict: 'decided', hits: 1 },
  )
  writeStore(dir, store)
}
seed()

check('夹具确实是 flat 布局：manifest 声明 family-flat，分片躺在 library 根', () => {
  const manifest = readManifestJson()
  assert.equal(manifest.layout, 'family-flat', `layout=${manifest.layout}`)
  assert.ok(manifest.buckets.length >= 2, `buckets=${manifest.buckets.length}`)
  const flatFiles = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
  assert.ok(flatFiles.length >= 2, `library 根的 jsonl=${flatFiles.length}`)
})

check('hasShardFiles 认得 flat 布局（事故根因）', () => {
  assert.equal(hasShardFiles(dir), true, 'library 根有 *.jsonl 时必须算「有分片」')
})

check('连读两次 readStore：条数不变、manifest 字节不变', () => {
  const before = sha()
  const manifestBefore = readManifestJson()
  const first = readStore(dir)
  assert.equal(first.experiences.length, 2, `第一次读=${first.experiences.length}`)
  const afterFirst = sha()
  assert.equal(afterFirst, before, '第一次读就改写了 manifest（读路径不能写盘）')
  const second = readStore(dir)
  assert.equal(second.experiences.length, 2, `第二次读=${second.experiences.length}`)
  assert.equal(sha(), before, '第二次读改写了 manifest')
  assert.equal(readManifestJson().stats.all, manifestBefore.stats.all, 'stats.all 被改写')
})

check('读完之后写入仍然正常（不被降级成 schema 2）', () => {
  const store = readStore(dir)
  store.experiences.push({ id: 'ex_flat_3', intent: '再记一条', action: 'x', outcome: 'success', family: '跑测试', context: ['校验'], G: 0.5, ts: '2026-11-19T02:00:00.000Z', typeId: 'ty_other', typeName: '未分类', verdict: 'decided', hits: 1 })
  writeStore(dir, store)
  const manifest = readManifestJson()
  assert.equal(manifest.layout, 'family-flat', `写入后 layout=${manifest.layout}`)
  assert.equal(manifest.stats.all, 3, `写入后 stats.all=${manifest.stats.all}`)
  assert.equal(readStore(dir).experiences.length, 3)
})

fs.rmSync(dir, { recursive: true, force: true })

// 真实库冒烟：只读，前后 manifest 必须逐字节一致（库不存在就跳过）。
const real = 'C:\\Users\\yh\\WorkDeepSeek\\.exp'
if (fs.existsSync(path.join(real, 'manifest.json'))) {
  check('真实库冒烟：只读一次，manifest 字节不变', () => {
    const before = createHash('sha256').update(fs.readFileSync(path.join(real, 'manifest.json'))).digest('hex')
    const store = readStore(real)
    const after = createHash('sha256').update(fs.readFileSync(path.join(real, 'manifest.json'))).digest('hex')
    assert.ok(store.experiences.length > 0, `真实库读到 ${store.experiences.length} 条`)
    assert.equal(after, before, '真实库 manifest 被读路径改写（flat 布局回归）')
  })
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
