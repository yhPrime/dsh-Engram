/** 0.28/0.29 UI 接口契约：标签分级树、分类/族树、补族预览、检索策略。mock 只在内存里。 */
import assert from 'node:assert/strict'
import { API_PREFIX, buildState, handleRequest } from '../shell.js'
import { createMockSource } from '../mock.js'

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

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
