/**
 * 0.20.6 黑盒真实使用测试 · 错误路径与公开契约（只走 HTTP）
 *
 * API 文档：ui/API.md §2 / §0.20.0。
 * 【契约】用例是应然行为；当前若不是该状态/错误码，就是产品 BUG 的最小复现。
 * Run: node tools/tests/blackbox-api-errors.test.mjs
 */
import assert from 'node:assert/strict'
import path from 'node:path'

import { isolateHome, tempDir, withApi } from './blackbox-harness.mjs'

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

isolateHome()

const root = () => path.join(tempDir('bb0206-err-'), '.exp')
const apiFor = (dir) => (fn) => withApi({ source: 'live', dataDir: dir }, fn)

async function seed(api) {
  const made = await api.call('/record', { method: 'POST', body: { intent: '错误路径种子', action: '一条正常经验', outcome: 'success', typeName: '开发', context: ['代码', '校验'] } })
  return made.json.data.id
}

/* -------------------------------------------------------------------------- */
/* /review：API.md §0.20.0 明确写的状态码                                      */
/* -------------------------------------------------------------------------- */

await check('契约：/review 缺 id → 400 id-required（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/review', { method: 'POST', body: { action: 'verify' } })
    assert.equal(out.status, 400, `缺 id 应 400，实际 ${out.status}`)
    assert.equal(out.json.error.code, 'id-required')
  })
})

await check('契约：/review 未知 action → 400 bad-action（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const id = await seed(api)
    const out = await api.call('/review', { method: 'POST', body: { action: 'nope', id } })
    assert.equal(out.status, 400, `未知 action 应 400，实际 ${out.status}`)
    assert.equal(out.json.error.code, 'bad-action')
  })
})

await check('契约：/review 不存在的 id → 404 not-found（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/review', { method: 'POST', body: { action: 'verify', id: 'ex_not_exist_0206' } })
    assert.equal(out.status, 404, `不存在 id 应 404，实际 ${out.status}`)
    assert.equal(out.json.error.code, 'not-found')
  })
})

await check('契约：/review 已取代经验 → 409 not-feedbackable（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const first = await api.call('/record', { method: 'POST', body: { intent: '被取代的经验', action: '旧做法', outcome: 'success', typeName: '开发' } })
    const second = await api.call('/record', { method: 'POST', body: { intent: '被取代的经验', action: '新做法', outcome: 'success', typeName: '开发' } })
    assert.equal(second.json.data.action, 'superseded')
    assert.ok(first.json.data.id.length > 0)
    const out = await api.call('/review', { method: 'POST', body: { action: 'verify', id: first.json.data.id } })
    assert.equal(out.status, 409, `已取代经验应 409，实际 ${out.status}`)
    assert.equal(out.json.error.code, 'not-feedbackable')
  })
})

await check('契约：/review revive 缺 note → 400 reason-required（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const id = await seed(api)
    const retired = await api.call('/review', { method: 'POST', body: { action: 'retire', id, note: '退休' } })
    assert.equal(retired.status, 200)
    const out = await api.call('/review', { method: 'POST', body: { action: 'revive', id } })
    assert.equal(out.status, 400, `revive 缺 note 应 400，实际 ${out.status}`)
    assert.equal(out.json.error.code, 'reason-required')
  })
})

await check('契约：/review 非法 reviewAfter → 4xx（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const id = await seed(api)
    const out = await api.call('/review', { method: 'POST', body: { action: 'verify', id, reviewAfter: '不是日期' } })
    assert.ok(out.status >= 400 && out.status < 500, `非法时间应 4xx，实际 ${out.status}`)
    assert.notEqual(out.json.error.code, 'internal')
  })
})

/* -------------------------------------------------------------------------- */
/* /record：校验错误与坏 JSON（API.md §2：bad-request 400）                     */
/* -------------------------------------------------------------------------- */

await check('契约：/record 空 intent → 400（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/record', { method: 'POST', body: { intent: '   ', action: '做法', outcome: 'success' } })
    assert.equal(out.status, 400, `空 intent 应 400，实际 ${out.status}`)
    assert.notEqual(out.json.error.code, 'internal')
  })
})

await check('契约：/record 缺 action → 400（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/record', { method: 'POST', body: { intent: '缺做法', outcome: 'success' } })
    assert.equal(out.status, 400, `缺 action 应 400，实际 ${out.status}`)
    assert.notEqual(out.json.error.code, 'internal')
  })
})

await check('契约：/record 非法 outcome → 400（当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/record', { method: 'POST', body: { intent: '非法结果', action: '做法', outcome: 'great' } })
    assert.equal(out.status, 400, `非法 outcome 应 400，实际 ${out.status}`)
    assert.notEqual(out.json.error.code, 'internal')
  })
})

await check('契约：/record 坏 JSON → 400 bad-request（API.md §2；当前 500 internal）', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/record', { method: 'POST', rawBody: '{ 这不是 JSON', headers: { 'content-type': 'application/json' } })
    assert.equal(out.status, 400, `坏 JSON 应 400，实际 ${out.status}`)
    assert.equal(out.json.error.code, 'bad-request')
  })
})

/* -------------------------------------------------------------------------- */
/* 回归守卫：这些当前就是对的                                                 */
/* -------------------------------------------------------------------------- */

await check('守卫：/recall 缺 intent → 400 intent-required', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/recall', { method: 'POST', body: {} })
    assert.equal(out.status, 400)
    assert.equal(out.json.error.code, 'intent-required')
  })
})

await check('守卫：错误方法 → 405 method-not-allowed', async () => {
  await apiFor(root())(async (api) => {
    const out = await api.call('/state', { method: 'POST' })
    assert.equal(out.status, 405)
    assert.equal(out.json.error.code, 'method-not-allowed')
  })
})

await check('守卫：非法标签不阻断记录，回执 tagsRejected 且不落盘', async () => {
  await apiFor(root())(async (api) => {
    const made = await api.call('/record', { method: 'POST', body: { intent: '非法标签守卫', action: '做法', outcome: 'success', context: ['engram-ui', '0.20.0', 'feat/blackbox'] } })
    assert.equal(made.status, 200)
    assert.deepEqual([...made.json.data.tagsRejected].sort(), ['0.20.0', 'engram-ui', 'feat/blackbox'].sort())
    const list = await api.call('/experiences')
    const row = list.json.data.rows.find((item) => item.id === made.json.data.id)
    assert.deepEqual(row.context, [])
  })
})

await check('契约：/recall 有 stale 候选时顶层带 lifecycleNote（API.md §0.20.0；当前缺失）', async () => {
  await apiFor(root())(async (api) => {
    const made = await api.call('/record', { method: 'POST', body: { intent: 'stale 提示契约', action: '做法', outcome: 'success', typeName: '开发', context: ['代码', '校验'] } })
    const id = made.json.data.id
    await api.call('/review', { method: 'POST', body: { action: 'stale', id, reason: 'review-due' } })
    const recall = await api.call('/recall', { method: 'POST', body: { intent: 'stale 提示契约' } })
    assert.equal(recall.status, 200)
    assert.equal(typeof recall.json.data.lifecycleNote, 'string', '有 stale 候选时顶层缺 lifecycleNote')
  })
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项（失败项=产品 BUG 的最小复现）`)
if (failed > 0) process.exit(1)
