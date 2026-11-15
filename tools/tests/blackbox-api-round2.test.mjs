/**
 * 0.20.6 黑盒第二轮复验：主仓 0c8f60c 修复项 + 扩展边界（只走公开 HTTP）。
 *
 * 覆盖：
 *  - /review 六类错误码；/record 四类错误码（精确 code，不只状态码）
 *  - /recall 有 stale 候选：slim 与 detail 顶层 lifecycleNote
 *  - C4 旧标签 DSH-Engram 在列表/详情/graph label 边统一为 DSH插件；未登记自由标签不丢
 *  - E2 坏 manifest：无 legacy/空 buckets 明确 storeError；有 legacy 回退
 *  - E6 空库 /types 每行有数字 count
 *  - 额外：405/404、重复坏请求、坏 manifest + 空 buckets
 *
 * Run: node tools/tests/blackbox-api-round2.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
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

const newRoot = () => path.join(tempDir('bb0206r2-'), '.exp')
const apiFor = (dir) => (fn) => withApi({ source: 'live', dataDir: dir }, fn)

async function record(api, body) {
  return api.call('/record', { method: 'POST', body })
}

async function review(api, body) {
  return api.call('/review', { method: 'POST', body })
}

/** 在临时库的分片里改某条记录的 context（仅 fixture；不读产品实现）。 */
function patchContext(root, id, context) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  for (const bucket of manifest.buckets) {
    const file = path.join(root, bucket.file)
    if (!fs.existsSync(file)) continue
    const rows = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
    const row = rows.find((item) => item.id === id)
    if (row === undefined) continue
    row.context = context
    fs.writeFileSync(file, `${rows.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8')
    return true
  }
  return false
}

/* -------------------------------------------------------------------------- */
/* /review、/record 的错误码（0c8f60c 修复项）                                 */
/* -------------------------------------------------------------------------- */

await check('/review 六类错误码：id-required / bad-action / not-found / not-feedbackable / reason-required / bad-request', async () => {
  await apiFor(newRoot())(async (api) => {
    const made = await record(api, { intent: '错误码种子', action: '正常做法', outcome: 'success', typeName: '开发' })
    const id = made.json.data.id

    const noId = await review(api, { action: 'verify' })
    assert.equal(noId.status, 400)
    assert.equal(noId.json.error.code, 'id-required')

    const badAction = await review(api, { action: 'nope', id })
    assert.equal(badAction.status, 400)
    assert.equal(badAction.json.error.code, 'bad-action')

    const badId = await review(api, { action: 'verify', id: 'ex_nope_0206' })
    assert.equal(badId.status, 404)
    assert.equal(badId.json.error.code, 'not-found')

    const first = await record(api, { intent: '被取代错误码', action: '旧做法', outcome: 'success', typeName: '开发' })
    const second = await record(api, { intent: '被取代错误码', action: '新做法', outcome: 'success', typeName: '开发' })
    assert.equal(second.json.data.action, 'superseded')
    const superseded = await review(api, { action: 'verify', id: first.json.data.id })
    assert.equal(superseded.status, 409)
    assert.equal(superseded.json.error.code, 'not-feedbackable')

    const retired = await record(api, { intent: 'revive 错误码', action: '做法', outcome: 'success', typeName: '开发' })
    await review(api, { action: 'retire', id: retired.json.data.id, note: '退休' })
    const noNote = await review(api, { action: 'revive', id: retired.json.data.id })
    assert.equal(noNote.status, 400)
    assert.equal(noNote.json.error.code, 'reason-required')

    const badTime = await review(api, { action: 'verify', id: made.json.data.id, reviewAfter: '不是日期' })
    assert.equal(badTime.status, 400)
    assert.equal(badTime.json.error.code, 'bad-request')
  })
})

await check('/record 四类错误码 + 坏 JSON 都是 400，正常/重复记录不受影响', async () => {
  await apiFor(newRoot())(async (api) => {
    const emptyIntent = await record(api, { intent: '   ', action: '做法', outcome: 'success' })
    assert.equal(emptyIntent.status, 400)
    assert.equal(emptyIntent.json.error.code, 'intent-required')

    const missingAction = await record(api, { intent: '缺做法', outcome: 'success' })
    assert.equal(missingAction.status, 400)
    assert.equal(missingAction.json.error.code, 'action-required')

    const badOutcome = await record(api, { intent: '坏结果', action: '做法', outcome: 'great' })
    assert.equal(badOutcome.status, 400)
    assert.equal(badOutcome.json.error.code, 'bad-outcome')

    const badJson = await api.call('/record', { method: 'POST', rawBody: '{ 这不是 JSON', headers: { 'content-type': 'application/json' } })
    assert.equal(badJson.status, 400)
    assert.equal(badJson.json.error.code, 'bad-request')

    const normal = await record(api, { intent: '正常记录不受影响', action: '做法', outcome: 'success', typeName: '开发' })
    assert.equal(normal.status, 200)
    const again = await record(api, { intent: '正常记录不受影响', action: '做法', outcome: 'success', typeName: '开发' })
    assert.equal(again.status, 200)
    assert.equal(again.json.data.action, 'updated')
    assert.equal(again.json.data.id, normal.json.data.id)
  })
})

/* -------------------------------------------------------------------------- */
/* /recall stale：slim 与 detail 顶层 lifecycleNote                            */
/* -------------------------------------------------------------------------- */

await check('/recall 有 stale 候选：slim 与 detail 顶层都带 lifecycleNote', async () => {
  await apiFor(newRoot())(async (api) => {
    const made = await record(api, { intent: 'stale slim/detail', action: '做法', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
    await review(api, { action: 'stale', id: made.json.data.id, reason: 'review-due' })
    for (const [label, body] of [['slim', { intent: 'stale slim/detail' }], ['detail', { intent: 'stale slim/detail', detail: true }]]) {
      const recall = await api.call('/recall', { method: 'POST', body })
      assert.equal(recall.status, 200, label)
      assert.equal(typeof recall.json.data.lifecycleNote, 'string', `${label} 缺顶层 lifecycleNote`)
      assert.match(recall.json.data.lifecycleNote, /stale|待复核/)
      const candidate = recall.json.data.candidates.find((item) => (item.evidence || []).some((evidence) => evidence.id === made.json.data.id))
      assert.ok(candidate !== undefined, `${label} 找不到 stale 候选`)
      assert.equal(candidate.lifecycle, 'stale')
    }
  })
})

/* -------------------------------------------------------------------------- */
/* C4：旧标签在列表/详情/graph label 边统一归一；自由标签保留                   */
/* -------------------------------------------------------------------------- */

await check('C4 旧标签 DSH-Engram 在列表/详情/graph 统一成 DSH插件；未登记自由标签保留', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const a = await record(api, { intent: '归一验证 A', action: '做法 A', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
    const b = await record(api, { intent: '归一验证 B', action: '做法 B', outcome: 'success', typeName: '办公', context: ['PPT', '校验'] })
    assert.equal(patchContext(root, a.json.data.id, ['DSH-Engram', '一次性自由标签', '代码', '校验']), true)
    assert.equal(patchContext(root, b.json.data.id, ['DSH-Engram', 'PPT', '校验']), true)

    const list = await api.call('/experiences')
    const rowA = list.json.data.rows.find((row) => row.id === a.json.data.id)
    const rowB = list.json.data.rows.find((row) => row.id === b.json.data.id)
    assert.deepEqual(rowA.context, ['DSH插件', '一次性自由标签', '代码', '校验'])
    assert.deepEqual(rowB.context, ['DSH插件', 'PPT', '校验'])
    assert.equal(list.json.data.rows.some((row) => row.context.includes('DSH-Engram')), false, '列表里还有旧标签原文')
    assert.equal(rowA.context.includes('一次性自由标签'), true, '未登记自由标签被丢掉')

    const detail = await api.call(`/experience?id=${a.json.data.id}`)
    assert.deepEqual(detail.json.data.row.context, ['DSH插件', '一次性自由标签', '代码', '校验'])

    const graph = await api.call('/graph')
    const labelEdges = graph.json.data.edges.filter((edge) => edge.kind === 'label')
    const between = labelEdges.filter((edge) => (
      (edge.source === `exp:${a.json.data.id}` && edge.target === `exp:${b.json.data.id}`)
      || (edge.source === `exp:${b.json.data.id}` && edge.target === `exp:${a.json.data.id}`)
    ))
    assert.ok(between.length >= 1, '共享标签的两条经验之间没有 label 边')
    assert.ok(between.every((edge) => edge.label !== 'DSH-Engram'), 'label 边仍显示旧标签原文')
    assert.ok(between.some((edge) => edge.label === 'DSH插件'), 'label 边没有归一成 DSH插件')
  })
})

/* -------------------------------------------------------------------------- */
/* E2：坏 manifest 的三种形态                                                  */
/* -------------------------------------------------------------------------- */

await check('E2 坏 manifest：无 legacy/空 buckets 时 experiences.storeError 明确', async () => {
  const empty = newRoot()
  fs.mkdirSync(empty, { recursive: true })
  await withApi({ source: 'live', dataDir: empty }, async (api) => {
    const list = await api.call('/experiences')
    assert.equal(list.status, 200)
    assert.equal(list.json.data.rows.length, 0)
    assert.equal(list.json.data.storeError, null)
    assert.match(String(list.json.data.notice), /没有找到经验库文件/)
  })

  for (const withBuckets of [false, true]) {
    const dir = newRoot()
    fs.mkdirSync(dir, { recursive: true })
    if (withBuckets) fs.mkdirSync(path.join(dir, 'buckets'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{ 这不是 JSON', 'utf8')
    await withApi({ source: 'live', dataDir: dir }, async (api) => {
      const list = await api.call('/experiences')
      assert.equal(list.status, 200)
      assert.equal(list.json.data.rows.length, 0)
      assert.equal(list.json.data.storeError.code, 'store-unreadable')
      assert.match(String(list.json.data.notice), /读不了/)
      const detail = await api.call('/experience?id=nope')
      assert.equal(detail.status, 503)
      assert.equal(detail.json.error.code, 'store-unreadable')
      const graph = await api.call('/graph')
      assert.equal(graph.json.data.storeError.code, 'store-unreadable')
    })
  }
})

await check('E2 坏 manifest + legacy：回退到旧单文件数据', async () => {
  const dir = newRoot()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{ 这不是 JSON', 'utf8')
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_legacy', name: '旧类型' }],
    experiences: [
      { id: 'ex_legacy_1', intent: '旧数据一', action: '做法一', outcome: 'success', G: 1, typeId: 'ty_legacy', typeName: '旧类型', ts: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' },
      { id: 'ex_legacy_2', intent: '旧数据二', action: '做法二', outcome: 'success', G: 1, typeId: 'ty_legacy', typeName: '旧类型', ts: '2026-01-01T00:00:00.000Z', lastSeenAt: '2026-01-01T00:00:00.000Z' },
    ],
  }), 'utf8')
  await withApi({ source: 'live', dataDir: dir }, async (api) => {
    const list = await api.call('/experiences')
    assert.equal(list.status, 200)
    assert.equal(list.json.data.total, 2)
    assert.equal(list.json.data.rows.length, 2)
    assert.equal(list.json.data.storeError, null)
    const detail = await api.call('/experience?id=ex_legacy_1')
    assert.equal(detail.status, 200)
    assert.equal(detail.json.data.row.intent, '旧数据一')
  })
})

/* -------------------------------------------------------------------------- */
/* E6 + 额外边界                                                              */
/* -------------------------------------------------------------------------- */

await check('E6 空库 /types 每行有数字 count（含 0）', async () => {
  await apiFor(newRoot())(async (api) => {
    const types = await api.call('/types')
    assert.equal(types.status, 200)
    assert.ok(types.json.data.types.length >= 6)
    for (const row of types.json.data.types) {
      assert.equal(Object.prototype.hasOwnProperty.call(row, 'count'), true, `${row.name} 缺 count`)
      assert.equal(typeof row.count, 'number', `${row.name} count 不是数字`)
    }
    assert.equal(types.json.data.types.filter((row) => row.system !== true).length, 6)
  })
})

await check('额外：405/404 保持文档口径；重复坏请求幂等且不产生数据', async () => {
  await apiFor(newRoot())(async (api) => {
    const wrongMethod = await api.call('/state', { method: 'POST' })
    assert.equal(wrongMethod.status, 405)
    assert.equal(wrongMethod.json.error.code, 'method-not-allowed')

    const missingRoute = await api.call('/definitely-not-a-route')
    assert.equal(missingRoute.status, 404)
    assert.equal(missingRoute.json.error.code, 'not-found')

    const first = await api.call('/record', { method: 'POST', rawBody: '{ bad', headers: { 'content-type': 'application/json' } })
    const second = await api.call('/record', { method: 'POST', rawBody: '{ bad', headers: { 'content-type': 'application/json' } })
    assert.equal(first.status, 400)
    assert.equal(second.status, 400)
    assert.equal(first.json.error.code, 'bad-request')
    assert.equal(second.json.error.code, 'bad-request')
    const list = await api.call('/experiences')
    assert.equal(list.json.data.total, 0, '坏请求不应产生经验')
  })
})

await check('额外：技能复核同样走文档错误码（未知技能 404、坏 action 400）', async () => {
  await apiFor(newRoot())(async (api) => {
    const missing = await review(api, { action: 'verify', id: 'skill:not-exist-0206' })
    assert.equal(missing.status, 404)
    assert.equal(missing.json.error.code, 'not-found')
    const badAction = await review(api, { action: 'nope', id: 'skill:not-exist-0206' })
    assert.equal(badAction.status, 400)
    assert.equal(badAction.json.error.code, 'bad-action')
  })
})

await check('额外：manifest 指向的分片文件缺失 → 200 + storeError（不静默当空库）', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const made = await record(api, { intent: '分片缺失边界', action: '做法', outcome: 'success', typeName: '开发' })
    assert.equal(made.status, 200)
  })
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  assert.ok(manifest.buckets.length >= 1)
  fs.rmSync(path.join(root, manifest.buckets[0].file), { force: true })
  await apiFor(root)(async (api) => {
    const list = await api.call('/experiences')
    assert.equal(list.status, 200)
    assert.equal(list.json.data.rows.length, 0)
    assert.equal(list.json.data.storeError.code, 'store-unreadable')
    assert.match(String(list.json.data.notice), /读不了/)
  })
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
