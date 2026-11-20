/**
 * flat 布局跨 typeId 同族合并（0.37 数据清洗事故回归）
 *
 * 事故：groupRecordsByFamily 按 (typeId,family) 分组，但 flat 族文件路径不含 typeId。
 * 同一族的行来自不同 typeId 时拆成多组写同一文件 → 磁盘只留最后一块、manifest 登记多份
 * → 重复 bucket + 行数对不上，读自愈报「分族文件损坏」。
 * 修复：writeFamilyShards 在 flat 下按族合并。本用例造「同族跨 typeId」数据验证。
 *
 * Run: node kernel/tests/flat-family-merge.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes, readStore, writeStore, visibleExperiences } from '../store.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`) }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-flat-merge-'))
ensureDefaultTypes(dir)
// 造两个自定义类型，模拟分类退场前的存量
const base = readStore(dir)
base.types.push({ id: 'ty_a', name: '甲类' }, { id: 'ty_b', name: '乙类' })
// 同一族「写断言」的行分属 ty_a / ty_b / ty_other；另有一族「跑测试」
base.experiences.push(
  { id: 'm1', intent: 'i1', action: '断言一', outcome: 'success', family: '写断言', typeId: 'ty_a', typeName: '甲类', context: ['校验'], G: 0.8, ts: '2026-11-19T00:00:00.000Z', verdict: 'decided', hits: 1 },
  { id: 'm2', intent: 'i2', action: '断言二', outcome: 'success', family: '写断言', typeId: 'ty_b', typeName: '乙类', context: ['校验'], G: 0.7, ts: '2026-11-19T01:00:00.000Z', verdict: 'decided', hits: 1 },
  { id: 'm3', intent: 'i3', action: '断言三', outcome: 'success', family: '写断言', typeId: 'ty_other', typeName: '未分类', context: ['校验'], G: 0.6, ts: '2026-11-19T02:00:00.000Z', verdict: 'decided', hits: 1 },
  { id: 'm4', intent: 'i4', action: 'npm test', outcome: 'success', family: '跑测试', typeId: 'ty_a', typeName: '甲类', context: ['校验'], G: 0.9, ts: '2026-11-19T03:00:00.000Z', verdict: 'decided', hits: 1 },
)
writeStore(dir, base, { layout: 'family-flat' })

check('flat：同族跨 typeId 写入后一族一文件、无重复 bucket', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  assert.equal(manifest.layout, 'family-flat')
  const files = manifest.buckets.map((b) => b.file)
  assert.equal(new Set(files).size, files.length, `有重复 bucket：${files.join(', ')}`)
  const assertionBuckets = manifest.buckets.filter((b) => b.family === '写断言')
  assert.equal(assertionBuckets.length, 1, `写断言应只有 1 个 bucket，实际 ${assertionBuckets.length}`)
  assert.equal(assertionBuckets[0].count, 3, `写断言 count 应为 3，实际 ${assertionBuckets[0].count}`)
})

check('flat：物理行数 = manifest 声明 = 读回条数', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  let phys = 0
  for (const f of fs.readdirSync(path.join(dir, 'library'))) {
    if (f.endsWith('.jsonl')) phys += fs.readFileSync(path.join(dir, 'library', f), 'utf8').split('\n').filter((l) => l.trim()).length
  }
  const declared = manifest.buckets.reduce((s, b) => s + b.count, 0)
  const read = visibleExperiences(readStore(dir)).length
  assert.equal(phys, 4, `物理行数 ${phys}`)
  assert.equal(declared, 4, `声明 ${declared}`)
  assert.equal(read, 4, `读回 ${read}`)
})

check('flat：再读一次不触发自愈改写（manifest 字节稳定）', () => {
  const p = path.join(dir, 'manifest.json')
  const before = fs.readFileSync(p, 'utf8')
  readStore(dir)
  readStore(dir)
  assert.equal(fs.readFileSync(p, 'utf8'), before, '读路径改写了 manifest')
})

check('flat：跨 typeId 改族后仍一族一文件', () => {
  const store = readStore(dir)
  // 把「跑测试」的 m4 改族到「写断言」（跨 typeId 合并场景）
  for (const r of store.experiences) if (r.id === 'm4') { r.family = '写断言'; r.actionFamily = '写断言' }
  writeStore(dir, store, { layout: 'family-flat' })
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  const files = manifest.buckets.map((b) => b.file)
  assert.equal(new Set(files).size, files.length, '改族后出现重复 bucket')
  const ab = manifest.buckets.filter((b) => b.family === '写断言')
  assert.equal(ab.length, 1)
  assert.equal(ab[0].count, 4, `合并后写断言应 4 条，实际 ${ab[0].count}`)
  assert.equal(visibleExperiences(readStore(dir)).length, 4)
})

fs.rmSync(dir, { recursive: true, force: true })
console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
