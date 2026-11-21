/** 0.28/0.29 UI 接口契约：标签分级树、分类/族树、补族预览、检索策略。mock 只在内存里。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { API_PREFIX, buildState, handleRequest } from '../shell.js'
import { createMockSource } from '../mock.js'
import { createLiveSource } from '../live.js'
import { createEngine } from '../../kernel/engine.js'
import { readStore, writeStore } from '../../kernel/store.js'
import { readCreatedFamilies } from '../../kernel/family-tools.js'

let passed = 0
let failed = 0
async function check(name, fn) {
  try { await fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
function fakeRes() { return { statusCode: 0, body: '', setHeader() {}, end(body) { this.body = String(body === undefined ? '' : body) } } }
function fakeReq(url, method, body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return { url, method, async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk } }
}
async function call(route, options = {}) {
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${route}`, options.method || 'GET', options.body), res, createMockSource())
  let payload = null
  try { payload = JSON.parse(res.body) } catch { payload = null }
  return { status: res.statusCode, payload }
}

await check('GET /tag-tree：三面 + 父级分组 + 覆盖率', async () => {
  const { status, payload } = await call('/tag-tree')
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  for (const facet of ['direction', 'topic', 'quality']) assert.ok(Array.isArray(payload.data.facets[facet]), facet)
  assert.ok(payload.data.total >= 0)
  // 0.40：action 面收敛，tag-tree 只剩三面。
  assert.equal(payload.data.facets.action, undefined, '0.40 起 action 面不再出现')
  for (const facet of ['direction', 'topic', 'quality']) {
    assert.ok(payload.data.facets[facet].every((group) => typeof group.parent === 'string' && Array.isArray(group.children)), facet)
  }
})

await check('GET /families：分类→族、计数、代表', async () => {
  const { status, payload } = await call('/families')
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  assert.ok(Array.isArray(payload.data.types))
  assert.equal(typeof payload.data.unfiled, 'number')
  // 示例数据可能全是未分族：形状校验即可（有族时 representative 允许为 null）。
  for (const type of payload.data.types) {
    assert.ok(type.typeId && Array.isArray(type.families))
    assert.ok(type.families.every((family) => typeof family.count === 'number' && Object.hasOwn(family, 'representative')))
  }
})

await check('POST /families/backfill：mock 强制 dryRun，返回 changes 结构', async () => {
  const { status, payload } = await call('/families/backfill', { method: 'POST', body: { dryRun: false } })
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  assert.equal(payload.data.dryRun, true)
  assert.ok(Array.isArray(payload.data.changes))
})

await check('GET /state.storage：分族字段形状', async () => {
  const state = buildState(createMockSource())
  assert.equal(state.storage.layout, 'family-flat')
  assert.equal(typeof state.storage.typeDirs, 'number')
  assert.equal(typeof state.storage.familyFiles, 'number')
  assert.equal(typeof state.storage.familyBytes, 'number')
  assert.equal(typeof state.storage.indexFiles, 'number')
  assert.equal(typeof state.storage.indexBytes, 'number')
})

await check('GET /retrieval-policy：档位 + 可见/族统计', async () => {
  const { status, payload } = await call('/retrieval-policy')
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  assert.ok(['shadow', 'on'].includes(payload.data.tagRank))
  assert.ok(['on', 'shadow', 'off'].includes(payload.data.routing))
  assert.ok(payload.data.visible >= 0 && payload.data.families >= 0)
})

/* ------------------------------------------------------------------------- *
 * 0.44.1 P0-A：live 写接口（/families/backfill、/families/manage）
 *
 * 写路径统一「进锁 → 无缓存 readStore → 业务判断 → 修改 → writeStore」；
 * hot() 的冻结缓存只服务只读页面。以下用例只写 os.tmpdir() 临时库。
 * ------------------------------------------------------------------------- */

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-ui-family-live-')), '.exp')

function liveTypes() {
  return [
    { id: 'ty_other', name: '未分类', system: true },
    { id: 'ty_dev', name: '开发' },
    { id: 'ty_ops', name: '运维' },
  ]
}

function expRow(over = {}) {
  return {
    id: 'ex_seed_1',
    ts: '2026-11-20T00:00:00.000Z',
    lastSeenAt: '2026-11-20T00:00:00.000Z',
    hits: 1,
    intent: '跑一遍测试',
    action: '先跑 node 测试文件',
    outcome: 'success',
    G: 0.8,
    GOutcome: 0.8,
    GSource: 'outcome',
    verdict: 'decided',
    typeId: 'ty_dev',
    typeName: '开发',
    context: ['校验'],
    ...over,
  }
}

function seedLiveStore(dataDir, experiences, types = liveTypes()) {
  fs.mkdirSync(dataDir, { recursive: true })
  writeStore(dataDir, { types, experiences })
  return dataDir
}

async function callSource(source, route, options = {}) {
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${route}`, options.method || 'GET', options.body), res, source, options.deps)
  let payload = null
  try { payload = JSON.parse(res.body) } catch { payload = null }
  return { status: res.statusCode, payload }
}

await check('POST /families/backfill（live）：dryRun:false 真写落盘，不抛只读对象错误', async () => {
  const dataDir = seedLiveStore(newDataDir(), [expRow({ id: 'ex_bf_1', family: '', context: ['校验'] })])
  const source = createLiveSource({ dataDir })
  const hotBefore = source.hot()
  assert.equal(hotBefore.store.experiences.length, 1)
  assert.equal(hotBefore.store.experiences[0].family, '')
  // 只读缓存仍然深冻结（本槽不改 deepFreeze）；写路径不得再碰它。
  assert.throws(() => { hotBefore.store.experiences[0].family = '污染' }, /read only|not extensible/)
  const { status, payload } = await callSource(source, '/families/backfill', { method: 'POST', body: { dryRun: false } })
  assert.equal(status, 200, JSON.stringify(payload))
  assert.equal(payload.ok, true)
  assert.equal(payload.data.dryRun, false)
  assert.deepEqual(payload.data.changes, [{ id: 'ex_bf_1', from: '', to: '校验' }])
  const after = readStore(dataDir)
  assert.equal(after.experiences.find((row) => row.id === 'ex_bf_1').family, '校验', '回执与落盘必须同一快照')
})

await check('POST /families/manage（live）：rename 真写且重读一致，空族登记同锁完成', async () => {
  const dataDir = seedLiveStore(newDataDir(), [
    expRow({ id: 'ex_rn_1', family: '跑测试' }),
    expRow({ id: 'ex_rn_2', family: '跑测试' }),
    expRow({ id: 'ex_rn_3', family: '改代码' }),
  ])
  const source = createLiveSource({ dataDir })
  const { status, payload } = await callSource(source, '/families/manage', {
    method: 'POST',
    body: { action: 'rename', family: '跑测试', newName: '跑单元测试' },
  })
  assert.equal(status, 200, JSON.stringify(payload))
  assert.equal(payload.data.changed, 2)
  assert.equal(payload.data.target, '跑单元测试')
  const after = readStore(dataDir)
  for (const id of ['ex_rn_1', 'ex_rn_2']) {
    const row = after.experiences.find((item) => item.id === id)
    assert.equal(row.family, '跑单元测试')
    assert.equal(row.actionFamily, '跑单元测试')
  }
  assert.equal(after.experiences.find((row) => row.id === 'ex_rn_3').family, '改代码', '无关族不能被顺手改')
  assert.ok(readCreatedFamilies(dataDir).includes('跑单元测试'), '空族登记表与族操作同一外层锁内同步')
})

await check('POST /families/manage（live）：merge 真写且重读一致', async () => {
  const dataDir = seedLiveStore(newDataDir(), [
    expRow({ id: 'ex_mg_1', family: '跑测试' }),
    expRow({ id: 'ex_mg_2', family: '跑单元测试' }),
  ])
  const source = createLiveSource({ dataDir })
  const { status, payload } = await callSource(source, '/families/manage', {
    method: 'POST',
    body: { action: 'merge', names: ['跑测试'], newName: '跑单元测试' },
  })
  assert.equal(status, 200, JSON.stringify(payload))
  assert.equal(payload.data.changed, 1)
  assert.equal(payload.data.merged, true)
  const after = readStore(dataDir)
  assert.equal(after.experiences.find((row) => row.id === 'ex_mg_1').family, '跑单元测试')
  assert.equal(after.experiences.find((row) => row.id === 'ex_mg_2').family, '跑单元测试')
})

await check('POST /families/manage（live）：assign 真写且重读一致', async () => {
  const dataDir = seedLiveStore(newDataDir(), [expRow({ id: 'ex_as_1', family: '' })])
  const source = createLiveSource({ dataDir })
  const { status, payload } = await callSource(source, '/families/manage', {
    method: 'POST',
    body: { action: 'assign', ids: ['ex_as_1'], family: '跑专门测试' },
  })
  assert.equal(status, 200, JSON.stringify(payload))
  assert.equal(payload.data.changed, 1)
  const after = readStore(dataDir)
  assert.equal(after.experiences.find((row) => row.id === 'ex_as_1').family, '跑专门测试')
})

await check('POST /families/backfill（live）：先 hot() 形成缓存，写路径仍取最新无缓存快照', async () => {
  const dataDir = seedLiveStore(newDataDir(), [expRow({ id: 'ex_stale_1', family: '', context: ['校验'] })])
  const source = createLiveSource({ dataDir })
  source.hot() // 先读一次：形成冻结缓存（写路径不能复用它）
  // 另一个写者在本请求发出前追加一条经验
  const engine = createEngine({ dataDir })
  const added = engine.record({ intent: '并发追加的经验', action: '另一个写者写入', outcome: 'success' })
  const { status, payload } = await callSource(source, '/families/backfill', { method: 'POST', body: { dryRun: false } })
  assert.equal(status, 200, JSON.stringify(payload))
  assert.deepEqual(payload.data.changes.map((change) => change.id), ['ex_stale_1'])
  const after = readStore(dataDir)
  assert.ok(after.experiences.some((row) => row.id === added.id), 'hot() 缓存不能被当成写快照（并发新增必须保留）')
  assert.equal(after.experiences.find((row) => row.id === 'ex_stale_1').family, '校验')
})

await check('POST /families/backfill（live）：dryRun:true 不写盘（既有行为不变）', async () => {
  const dataDir = seedLiveStore(newDataDir(), [expRow({ id: 'ex_dry_1', family: '', context: ['校验'] })])
  const source = createLiveSource({ dataDir })
  const { status, payload } = await callSource(source, '/families/backfill', { method: 'POST', body: {} })
  assert.equal(status, 200)
  assert.equal(payload.data.dryRun, true)
  assert.equal(payload.data.changes.length, 1)
  assert.equal(readStore(dataDir).experiences.find((row) => row.id === 'ex_dry_1').family, '', 'dryRun 不能落盘')
})

await check('POST /families/manage（mock）：既有 dryRun 回执不变', async () => {
  const { status, payload } = await call('/families/manage', {
    method: 'POST',
    body: { action: 'rename', family: '未分族', newName: '跑测试' },
  })
  assert.equal(status, 200, JSON.stringify(payload))
  assert.equal(payload.ok, true)
  assert.equal(payload.data.dryRun, true, 'mock 不写真实库，回执标记 dryRun')
  assert.equal(payload.data.action, 'rename')
  assert.ok(payload.data.changed >= 1)
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)