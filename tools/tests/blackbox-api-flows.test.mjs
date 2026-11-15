/**
 * 0.20.6 黑盒真实使用测试 · 主流程（只走公开 HTTP API）
 *
 * 不用 kernel 内部函数；每个场景用临时 dataDir + ui/shell.js 的 createApi 起本地 HTTP。
 * Run: node tools/tests/blackbox-api-flows.test.mjs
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

const PRESET_NAMES = ['开发', '办公', '内容', '项目', '运维', '系统']
const newRoot = () => path.join(tempDir('bb0206-data-'), '.exp')
/** 返回一个「起一个全新临时库再执行」的函数。 */
const apiFor = (root) => (fn) => withApi({ source: 'live', dataDir: root }, fn)

async function record(api, body) {
  return api.call('/record', { method: 'POST', body })
}

async function review(api, body) {
  return api.call('/review', { method: 'POST', body })
}

/* -------------------------------------------------------------------------- */

await check('全新空库：/types 有 6 个预设主分类 + 系统兜底；/state 是 live 空库', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const state = await api.call('/state')
    assert.equal(state.status, 200)
    assert.equal(state.json.data.source.mode, 'live')
    assert.equal(state.json.data.totals.visible, 0)
    assert.match(String(state.json.data.version), /^0\.20\./)

    const types = await api.call('/types')
    assert.equal(types.status, 200)
    const rows = types.json.data.types
    const presets = rows.filter((row) => row.system !== true)
    assert.equal(presets.length, 6, `预设主分类应为 6，实际 ${presets.length}`)
    assert.deepEqual(presets.map((row) => row.name).sort(), [...PRESET_NAMES].sort())
    assert.ok(rows.some((row) => row.name === '未分类' && row.system === true), '缺未分类兜底')
  })
})

await check('GET /graph：空库有 root/type 节点；共享标签的经验之间有 label 边', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    await api.call('/types') // 首次访问 /types 才会播种 6 个预设主分类
    const empty = await api.call('/graph')
    assert.equal(empty.status, 200)
    assert.deepEqual(empty.json.data.edges.map((edge) => edge.kind).filter((kind) => kind === 'label'), [])
    assert.ok(empty.json.data.nodes.some((node) => node.kind === 'root'))
    assert.ok(empty.json.data.nodes.filter((node) => node.kind === 'type').length >= 6)

    const a = await record(api, { intent: '给研学课 PPT 插一页过渡页', action: '克隆相邻页再改字', outcome: 'success', typeName: '开发', context: ['代码', '校验', '提交'] })
    const b = await record(api, { intent: '给研学课 PPT 插一页过渡页', action: '换模板重排', outcome: 'success', typeName: '办公', context: ['PPT', '研学课', '校验'] })
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)
    const graph = await api.call('/graph')
    assert.equal(graph.status, 200)
    const labelEdges = graph.json.data.edges.filter((edge) => edge.kind === 'label')
    assert.ok(labelEdges.length >= 1, '共享标签「校验」应产生 label 边')
    const ids = new Set([`exp:${a.json.data.id}`, `exp:${b.json.data.id}`])
    assert.ok(labelEdges.some((edge) => ids.has(edge.source) && ids.has(edge.target)), 'label 边没连到两条经验')
  })
})

await check('POST /record：context/labels/appliesTo/volatility 落库，列表与详情字段一致', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const made = await record(api, {
      intent: '记录字段完整性：给课件插页',
      action: '克隆相邻页再改标题',
      outcome: 'success',
      typeName: '开发',
      context: ['代码', '校验'],
      labels: ['提交'],
      appliesTo: { models: ['deepseek-flash'], tools: 'dsh-engram@0.20.6', environment: 'Windows' },
      volatility: 'perishable',
      reviewAfter: '2027-01-01T00:00:00.000Z',
    })
    assert.equal(made.status, 200)
    const id = made.json.data.id
    assert.ok(Array.isArray(made.json.data.tags) && made.json.data.tags.includes('提交'))

    const list = await api.call('/experiences')
    assert.equal(list.status, 200)
    const row = list.json.data.rows.find((item) => item.id === id)
    assert.ok(row !== undefined, '列表里找不到新记录')
    assert.deepEqual(row.context, ['代码', '校验', '提交'])
    assert.deepEqual(row.appliesTo.models, ['deepseek-flash'])
    assert.deepEqual(row.appliesTo.tools, ['dsh-engram@0.20.6'])
    assert.equal(row.appliesTo.environment, 'Windows')
    assert.equal(row.volatility, 'perishable')
    assert.equal(row.reviewAfter, '2027-01-01T00:00:00.000Z')
    assert.equal(row.lifecycle.state, 'active')

    const detail = await api.call(`/experience?id=${id}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.json.data.row.id, id)
    assert.deepEqual(detail.json.data.row.context, ['代码', '校验', '提交'])

    const missing = await api.call('/experience')
    assert.equal(missing.status, 400)
    assert.equal(missing.json.error.code, 'id-required')
    const nope = await api.call('/experience?id=nope')
    assert.equal(nope.status, 404)
    assert.equal(nope.json.error.code, 'not-found')
  })
})

await check('POST /recall：tagShadow 默认关闭；appliesTo mismatch 默认隐藏，includeMismatched 可查', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const gated = await record(api, {
      intent: '范围门控：给课件插页',
      action: '带适用范围的旧做法',
      outcome: 'success',
      typeName: '开发',
      context: ['代码', '校验'],
      appliesTo: { models: ['deepseek-flash'] },
    })
    await record(api, { intent: '范围门控：给课件插页', action: '不写范围的通用做法', outcome: 'success', typeName: '办公', context: ['PPT', '校验'] })

    const normal = await api.call('/recall', { method: 'POST', body: { intent: '范围门控：给课件插页' } })
    assert.equal(normal.status, 200)
    assert.equal(normal.json.data.tagShadow, undefined, '默认不应有 tagShadow')
    assert.ok(normal.json.data.candidates.length >= 1)
    const shadow = await api.call('/recall', { method: 'POST', body: { intent: '范围门控：给课件插页', tagShadow: true } })
    console.log(`       tagShadow=true => ${shadow.json.data.tagShadow === undefined ? '未返回（HTTP 面未暴露）' : '已返回'}`)

    const hidden = await api.call('/recall', { method: 'POST', body: { intent: '范围门控：给课件插页', currentEnv: { models: ['other-model'] } } })
    assert.equal(hidden.status, 200)
    const hiddenIds = hidden.json.data.candidates.flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id))
    assert.equal(hiddenIds.includes(gated.json.data.id), false, 'mismatch 应默认隐藏')
    assert.equal(hidden.json.data.applicabilityFiltered, 1)
    assert.deepEqual(hidden.json.data.currentEnv.models, ['other-model'])

    const shown = await api.call('/recall', { method: 'POST', body: { intent: '范围门控：给课件插页', currentEnv: { models: ['other-model'] }, includeMismatched: true } })
    const shownIds = shown.json.data.candidates.flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id))
    assert.ok(shownIds.includes(gated.json.data.id), 'includeMismatched 应带出 mismatch')
    const gatedCandidate = shown.json.data.candidates.find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === gated.json.data.id))
    assert.equal(gatedCandidate.applicability, 'mismatch')
  })
})

await check('POST /review：stale/verify/retire/revive 页面级状态与召回过滤', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const made = await record(api, { intent: '复核状态流转：给课件插页', action: '克隆相邻页', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
    const id = made.json.data.id
    const intent = '复核状态流转：给课件插页'

    const stale = await review(api, { action: 'stale', id, reason: 'review-due' })
    assert.equal(stale.status, 200)
    assert.equal(stale.json.data.lifecycle, 'stale')
    const staleList = await api.call('/experiences?lifecycle=stale')
    assert.ok(staleList.json.data.rows.some((row) => row.id === id && row.lifecycle.state === 'stale'))
    const staleRecall = await api.call('/recall', { method: 'POST', body: { intent } })
    const staleCandidate = staleRecall.json.data.candidates.find((candidate) => (candidate.evidence || []).some((evidence) => evidence.id === id))
    assert.ok(staleCandidate !== undefined)
    assert.equal(staleCandidate.lifecycle, 'stale')
    // 注：顶层 lifecycleNote 是 API.md §0.20.0 的契约；当前缺失，已在 blackbox-api-errors 里做红用例。

    const verified = await review(api, { action: 'verify', id, note: '复核仍有效' })
    assert.equal(verified.status, 200)
    assert.equal(verified.json.data.lifecycle, 'active')
    assert.ok(Number.isFinite(Date.parse(verified.json.data.lastVerifiedAt)))

    const retired = await review(api, { action: 'retire', id, note: '确认失效' })
    assert.equal(retired.status, 200)
    assert.equal(retired.json.data.lifecycle, 'retired')
    const retiredList = await api.call('/experiences?lifecycle=retired')
    assert.ok(retiredList.json.data.rows.some((row) => row.id === id))
    const retiredRecall = await api.call('/recall', { method: 'POST', body: { intent } })
    const retiredIds = retiredRecall.json.data.candidates.flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id))
    assert.equal(retiredIds.includes(id), false, 'retired 默认不召回')

    const revived = await review(api, { action: 'revive', id, note: '恢复使用' })
    assert.equal(revived.status, 200)
    assert.equal(revived.json.data.lifecycle, 'active')
    const activeList = await api.call('/experiences?lifecycle=active')
    assert.ok(activeList.json.data.rows.some((row) => row.id === id))

    const due = await review(api, { action: 'due' })
    assert.equal(due.status, 200)
    assert.ok(Array.isArray(due.json.data.rows) && Array.isArray(due.json.data.skills))
  })
})

await check('/tag-registry、/type labels、/classify 只走公开入口', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const made = await record(api, { intent: '标签与分类入口', action: '写一条带标签的经验', outcome: 'success', typeName: '开发', context: ['代码', '校验'] })
    const id = made.json.data.id

    const reg = await api.call('/tag-registry')
    assert.equal(reg.status, 200)
    assert.deepEqual(reg.json.data.facets, ['object', 'action', 'topic', 'quality'])
    assert.equal(reg.json.data.maxCount, 8)
    assert.ok(reg.json.data.groups.object.some((item) => item.name === '代码' && item.facet === 'object'))

    const labels = await api.call('/type', { method: 'POST', body: { action: 'labels' } })
    assert.equal(labels.status, 200)
    assert.ok(Array.isArray(labels.json.data.labels))
    assert.ok(labels.json.data.labels.some((item) => item.name === '代码'))

    const classified = await api.call('/classify', { method: 'POST', body: { id } })
    assert.equal(classified.status, 200)
    assert.equal(classified.json.data.id, id)
    assert.ok(typeof classified.json.data.classifier === 'string')
    // 模型路径：本环境不能保证有宿主模型会话；classifier 值如实记录，模型侧标记「未验」。
    console.log(`       classify.classifier=${classified.json.data.classifier}`)
  })
})

await check('POST /settings：换到全新父目录 → parent/.exp、默认分类、旧数据迁移；可换回', async () => {
  isolateHome()
  const initialParent = tempDir('bb0206-initial-')
  const newParent = tempDir('bb0206-new-')
  await withApi({ source: 'live' }, async (api) => {
    const saved = await api.call('/settings', { method: 'POST', body: { currentRoot: initialParent } })
    assert.equal(saved.status, 200)
    let settings = await api.call('/settings')
    assert.equal(settings.json.data.dataDir, path.join(initialParent, '.exp'))

    const a = await record(api, { intent: '迁移前的经验 A', action: '做法 A', outcome: 'success', typeName: '开发' })
    const b = await record(api, { intent: '迁移前的经验 B', action: '做法 B', outcome: 'success', typeName: '办公' })
    assert.equal(a.status, 200)
    assert.equal(b.status, 200)

    const moved = await api.call('/settings', { method: 'POST', body: { currentRoot: newParent } })
    assert.equal(moved.status, 200)
    settings = await api.call('/settings')
    assert.equal(settings.json.data.dataDir, path.join(newParent, '.exp'))
    assert.equal(settings.json.data.currentRoot, path.join(newParent, '.exp'))
    assert.equal(settings.json.data.exists, true)
    assert.ok(fs.existsSync(path.join(newParent, '.exp', 'manifest.json')), '新根没有 manifest')

    const types = await api.call('/types')
    const presets = types.json.data.types.filter((row) => row.system !== true)
    assert.equal(presets.length, 6, '新根应自动带 6 个默认主分类')
    const list = await api.call('/experiences')
    assert.equal(list.json.data.total, 2, '旧数据没有迁移到新根')
    assert.ok(list.json.data.rows.some((row) => row.id === a.json.data.id))
    assert.ok(list.json.data.rows.some((row) => row.id === b.json.data.id))

    const back = await api.call('/settings', { method: 'POST', body: { currentRoot: initialParent } })
    assert.equal(back.status, 200)
    settings = await api.call('/settings')
    assert.equal(settings.json.data.dataDir, path.join(initialParent, '.exp'))
    const listBack = await api.call('/experiences')
    assert.equal(listBack.json.data.total, 2, '换回后数据丢了')
  })
})

await check('边界：缺 dataDir 自动建库；越界 limit 被夹住；缺 root 不 500', async () => {
  const missingRoot = path.join(tempDir('bb0206-missing-'), 'nested', '.exp')
  await withApi({ source: 'live', dataDir: missingRoot }, async (api) => {
    const types = await api.call('/types')
    assert.equal(types.status, 200)
    assert.equal(types.json.data.types.filter((row) => row.system !== true).length, 6)
    const made = await record(api, { intent: '缺目录自动建库', action: '直接记录', outcome: 'success' })
    assert.equal(made.status, 200)
    assert.ok(fs.existsSync(missingRoot), '记录后没有建出数据根')
  })

  const root = newRoot()
  await apiFor(root)(async (api) => {
    for (let i = 0; i < 3; i += 1) await record(api, { intent: `limit 边界 ${i}`, action: `做法 ${i}`, outcome: 'success' })
    const big = await api.call('/experiences?limit=99999')
    assert.equal(big.status, 200)
    assert.ok(big.json.data.rows.length <= 300, '列表 limit 没有夹到 300')
    const neg = await api.call('/experiences?limit=-5')
    assert.equal(neg.status, 200)
    const recallBig = await api.call('/recall', { method: 'POST', body: { intent: 'limit 边界', limit: 999 } })
    assert.equal(recallBig.status, 200)

    const noRoot = await api.call('/settings', { method: 'POST', body: {} })
    assert.equal(noRoot.status, 200, '空 body 的 settings 保存不应 500')
    const badRoot = await api.call('/settings', { method: 'POST', body: { currentRoot: 'Z:\\definitely\\nope-blackbox' } })
    assert.ok(badRoot.status >= 400 && badRoot.status < 500, `坏 root 应 4xx，实际 ${badRoot.status}`)
  })
})

await check('并发/重复：8 个并发记录都成功且 id 唯一；同请求重放是更新不是新条', async () => {
  const root = newRoot()
  await apiFor(root)(async (api) => {
    const results = await Promise.all(Array.from({ length: 8 }, (_, index) => record(api, { intent: `并发记录 ${index}`, action: `做法 ${index}`, outcome: 'success' })))
    assert.deepEqual(results.map((item) => item.status), Array(8).fill(200))
    const ids = new Set(results.map((item) => item.json.data.id))
    assert.equal(ids.size, 8, '并发记录出现重复 id')
    const list = await api.call('/experiences')
    assert.equal(list.json.data.total, 8)

    const first = await record(api, { intent: '重复提交同一条', action: '同一做法', outcome: 'success' })
    const second = await record(api, { intent: '重复提交同一条', action: '同一做法', outcome: 'success' })
    assert.equal(first.status, 200)
    assert.equal(second.status, 200)
    assert.equal(second.json.data.action, 'updated')
    assert.equal(second.json.data.id, first.json.data.id)
    assert.ok(second.json.data.hits >= 2)
    const after = await api.call('/experiences')
    assert.equal(after.json.data.total, 9, '重复提交不应新增一条')
  })
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
