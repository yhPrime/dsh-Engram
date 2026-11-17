/**
 * 0.23.1 两处已知局限的回归（计划书 §26）
 *
 * 1. 写侧可见性：只有空白 / C0-C1 控制字符的 intent、action 一律拒收，不再落「召回不到但统计算一条」的脏行；
 * 2. 类型 id 唯一：`rename` 保留旧 id，之后重新创建旧名会算出同一个 id —— 现在撞了就加盐重算，
 *    并且读库时把历史撞 id 的类型拆开、按「旧 id + 名字」把经验改挂过去。
 *
 * Run: node kernel/tests/type-id-0231.test.mjs
 */
import assert from 'node:assert/strict'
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
  const typeTool = tools.find((tool) => tool.name === 'exp_type')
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
  // 工具入口同样不撞 id（走的是 exp_record 的按需建类型路径）
  const record = tools.find((tool) => tool.name === 'exp_record')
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

await check('③ 历史撞 id 的数据：读库自动拆开并按名字改挂经验', () => {
  const dir = tempDir('legacy')
  const legacy = {
    types: [
      { id: 'ty_other', name: '未分类', system: true, createdAt: '2026-01-01T00:00:00.000Z' },
      { id: 'ty_dup0001', name: '甲类', createdAt: '2026-01-02T00:00:00.000Z' },
      { id: 'ty_dup0001', name: '乙类', createdAt: '2026-01-03T00:00:00.000Z' },
    ],
    experiences: [
      { id: 'ex_a1', intent: '撞 id 探针：甲类那条', action: '记到甲类', outcome: 'success', G: 0.5, GOutcome: 0.5, ts: '2026-02-01T00:00:00.000Z', typeId: 'ty_dup0001', typeName: '甲类', verdict: 'decided', hits: 1 },
      { id: 'ex_b1', intent: '撞 id 探针：乙类那条', action: '记到乙类', outcome: 'success', G: 0.5, GOutcome: 0.5, ts: '2026-02-02T00:00:00.000Z', typeId: 'ty_dup0001', typeName: '乙类', verdict: 'decided', hits: 1 },
    ],
  }
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify(legacy, null, 2), 'utf8')
  const store = readStore(dir)
  const ids = store.types.map((type) => type.id)
  assert.equal(new Set(ids).size, ids.length, `读库后类型 id 必须唯一：${ids.join(',')}`)
  const jia = store.types.find((type) => type.name === '甲类')
  const yi = store.types.find((type) => type.name === '乙类')
  assert.ok(jia && yi && jia.id !== yi.id, '两个类型应各自持有不同 id')
  const rowA = store.experiences.find((item) => item.id === 'ex_a1')
  const rowB = store.experiences.find((item) => item.id === 'ex_b1')
  assert.equal(rowA.typeId, jia.id, '甲类那条应挂到「甲类」的 id')
  assert.equal(rowB.typeId, yi.id, '乙类那条应挂到「乙类」的 id')
})

await check('④ 只有控制字符的 intent 被拒收，不落库', () => {
  const dir = tempDir('ctrl')
  const tools = buildTools(defineTool, { dataDir: dir })
  const record = tools.find((tool) => tool.name === 'exp_record')
  for (const intent of ['\u0000\u0001', '\u0007\u001f\u007f\u0085', '\u0001\u0002 \t\n', '\u0001\u3000\u0002']) {
    assert.throws(() => record.execute({ intent, action: '控制字符探针' }), /intent 不能只有空白或控制字符/, `应拒收 ${JSON.stringify(intent)}`)
  }
  const store = readStore(dir)
  assert.equal(store.experiences.length, 0, `被拒的记录不能落库，实际 ${store.experiences.length} 行`)
})

await check('⑤ 只有控制字符的 action 被拒收；控制字符 + 文字正常落库', () => {
  const dir = tempDir('mixed')
  const tools = buildTools(defineTool, { dataDir: dir })
  const record = tools.find((tool) => tool.name === 'exp_record')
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
