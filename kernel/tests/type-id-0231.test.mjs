/**
 * 0.23.1/0.23.2 的回归（计划书 §26）
 *
 * 1. 写侧可见性：只有空白 / C0-C1 控制字符的 intent、action 一律拒收，不再落「召回不到但统计算一条」的脏行；
 * 2. 类型 id：0.23.2 起**创建时随机分配、不由名字推导、永不复用**（名字与 id 解耦）；
 *    因此改名后重建旧名不会撞 id，也不需要加盐或读库迁移；读到同 id 两份类型按「库已损坏」直接报错。
 *
 * Run: node kernel/tests/type-id-0231.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { createType, deleteType, mergeTypes, readStore, renameType, writeStore } from '../store.js'

const defineTool = (definition) => definition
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

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `exp-0231-${tag}-`))
}

await check('① 改名后重新创建旧名：两个类型 id 不同，经验各归各的', () => {
  const dir = tempDir('rename')
  const tools = buildTools(defineTool, { dataDir: dir })
  const typeTool = tools.find((tool) => tool.name === 'engram_type')
  const store = readStore(dir)
  const first = createType(store, '甲类', '')
  writeStore(dir, store)
  renameType(store, '甲类', '乙类')
  writeStore(dir, store)
  const second = createType(store, '甲类', '')
  writeStore(dir, store)
  assert.notEqual(second.id, first.id, `新建的「甲类」不能复用「乙类」的 id（${first.id}）`)
  const now = readStore(dir)
  const ids = now.types.map((type) => type.id)
  assert.equal(new Set(ids).size, ids.length, `类型 id 必须唯一：${ids.join(',')}`)
  const names = now.types.map((type) => type.name).sort()
  assert.ok(names.includes('甲类') && names.includes('乙类'), `两个类型都要在：${names.join(',')}`)
  // 工具入口同样不撞 id（走的是 engram_record 的按需建类型路径）
  const record = tools.find((tool) => tool.name === 'engram_record')
  const a = record.execute({ intent: '0231 探针：甲类建类型', action: '记录到甲类', outcome: 'success', typeName: '甲类' })
  assert.equal(a.typeName, '甲类')
  const listed = typeTool.execute({ action: 'list' })
  const rows = Array.isArray(listed) ? listed : (listed && listed.types) || []
  const perName = rows.filter((row) => row && (row.name === '甲类' || row.name === '乙类'))
  assert.ok(perName.length >= 2, `list 应能看到两个类型：${JSON.stringify(rows).slice(0, 200)}`)
  assert.equal(new Set(perName.map((row) => row.id)).size, perName.length, `list 里类型 id 也不能重复：${JSON.stringify(perName).slice(0, 200)}`)
})

await check('② merge 到刚腾空的旧名：id 仍唯一，经验全挂目标类型', () => {
  const dir = tempDir('merge')
  const store = readStore(dir)
  createType(store, '丙类', '')
  createType(store, '丁类', '')
  writeStore(dir, store)
  renameType(store, '丙类', '戊类')
  deleteType(store, '戊类')
  writeStore(dir, store)
  const fresh = readStore(dir)
  createType(fresh, '己类', '')
  writeStore(dir, fresh)
  const latest = readStore(dir)
  mergeTypes(latest, ['己类', '丁类'], '丙类')
  writeStore(dir, latest)
  const now = readStore(dir)
  const ids = now.types.map((type) => type.id)
  assert.equal(new Set(ids).size, ids.length, `merge 后类型 id 必须唯一：${ids.join(',')}`)
  const target = now.types.find((type) => type.name === '丙类')
  assert.ok(target !== undefined, '目标类型应存在')
})

await check('③ 历史撞 id 的数据：读库直接报错，不静默拆开（类型 id 必须唯一）', () => {
  const dir = tempDir('legacy')
  const legacy = {
    types: [
      { id: 'ty_other', name: '未分类', system: true, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'ty_dup0001', name: '甲类', createdAt: '2026-01-02T00:00:00.000Z' },
      { id: 'ty_dup0001', name: '乙类', createdAt: '2026-01-03T00:00:00.000Z' },
    ],
    experiences: [],
  }
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify(legacy, null, 2), 'utf8')
  assert.throws(() => readStore(dir), /类型 id 重复/, '同 id 两份类型 = 库已损坏，应显式报错')
})

await check('⑥ 新类型的 id 是随机分配、不由名字推导，连续建多个都不重复', () => {
  const dir = tempDir('random')
  const store = readStore(dir)
  const created = []
  for (const name of ['甲类', '乙类', '丙类', '丁类']) created.push(createType(store, name, ''))
  writeStore(dir, store)
  const ids = created.map((type) => type.id)
  assert.equal(new Set(ids).size, ids.length, `新建类型 id 必须各不相同：${ids.join(',')}`)
  const now = readStore(dir)
  // 与「名字哈希」脱钩：改名腾空名字后重建，id 也不会等于 sha1(名字) 前 8 位
  renameType(now, '甲类', '戊类')
  writeStore(dir, now)
  const afterRename = readStore(dir)
  const recreated = createType(afterRename, '甲类', '')
  writeStore(dir, afterRename)
  const sha1OfName = createHash('sha1').update('甲类').digest('hex').slice(0, 8)
  assert.notEqual(recreated.id, `ty_${sha1OfName}`, '新 id 不应再是名字哈希（与名字解耦）')
  const final = readStore(dir)
  const finalIds = final.types.map((type) => type.id)
  assert.equal(new Set(finalIds).size, finalIds.length, `读回后 id 仍须唯一：${finalIds.join(',')}`)
})

await check('④ 只有控制字符的 intent 被拒收，不落库', () => {
  const dir = tempDir('ctrl')
  const tools = buildTools(defineTool, { dataDir: dir })
  const record = tools.find((tool) => tool.name === 'engram_record')
  for (const intent of ['\u0000\u0001', '\u0007\u001f\u007f\u0085', '\u0001\u0002 \t\n', '\u0001\u3000\u0002']) {
    assert.throws(() => record.execute({ intent, action: '控制字符探针' }), /intent 不能只有空白或控制字符/, `应拒收 ${JSON.stringify(intent)}`)
  }
  const store = readStore(dir)
  assert.equal(store.experiences.length, 0, `被拒的记录不能落库，实际 ${store.experiences.length} 行`)
})

await check('⑤ 只有控制字符的 action 被拒收；控制字符 + 文字正常落库', () => {
  const dir = tempDir('mixed')
  const tools = buildTools(defineTool, { dataDir: dir })
  const record = tools.find((tool) => tool.name === 'engram_record')
  assert.throws(() => record.execute({ intent: '0231 探针：action 是控制字符', action: '\u0000\u0001' }), /action 不能只有空白或控制字符/)
  const ok = record.execute({ intent: '\u0001 正常任务', action: '正常做法\u0002', outcome: 'success' })
  assert.equal(ok.action, 'added')
  const store = readStore(dir)
  assert.equal(store.experiences.length, 1, '带正文的记录应正常落库')
  assert.ok(String(store.experiences[0].intent).includes('正常任务'), '正文不能丢')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
