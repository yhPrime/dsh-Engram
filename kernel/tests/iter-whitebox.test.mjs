/**
 * 迭代 1 · 白盒（函数与分支级）：单会话技能目录 V2（P0/P1）
 *
 * 覆盖（计划书 §3.1–§3.5、§7.1 白盒 16 条）：
 * - bodyHashOf / sessionHashOf：指纹稳定性/变化/空正文、8 位短哈希；
 * - skillAnchorsOf：二级标题原文、≤3 条、跳过 Resources/脚本、无标题降级；
 * - skillGiveDecision 三态：first（no-session）、reuse（可见面）、regive（body-changed / shadowed / load / surface-unavailable / receipt-disabled）；
 * - buildReuseReceipt：≤400 字、reused/turn/chars/skillFile + 3 锚点 +「别凭印象执行步骤」；
 * - catalogSnapshotOf：engram: 前缀、描述截断 300、无正文/绝对路径、条目顺序稳定；
 * - catalogDigestOf：同集合同 digest、update 不进 digest、bodyHash/描述变化变 digest；
 * - catalogHistoryOf：空日志、visibleDigest 命中/未命中、lastCatalogSeq 限界、空注册表不扫日志；
 * - skillSession 淘汰：超 maxGiven 淘汰「最早且最久未复用」。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由 createSkill 建库。
 * Run: node kernel/tests/iter-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  buildReuseReceipt,
  catalogDigestOf,
  catalogHistoryOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  readSkill,
  resetSkillSessions,
  sessionHashOf,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
  skillsRootOf,
} from '../skills.js'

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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter1-')), '.exp')

/** 默认正文带 3 条标准二级标题（做法/避免/常见例外），可塞正文标记。 */
const bodyWithAnchors = (marker = '正文') => [
  '# 何时用',
  '白盒测试时。',
  '',
  '## 做法',
  '- 先读正文再动手',
  marker,
  '',
  '## 避免',
  '- 别从复用回执猜步骤',
  '',
  '## 常见例外',
  '- 宿主读不到可见面时每次全文',
  '',
].join('\n')

const draft = (over = {}) => ({
  slug: 'wb-alpha',
  name: '白盒技能 A',
  description: '白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['wb'],
  derivedFrom: ['ex_a'],
  procedure: '- 步骤',
  body: bodyWithAnchors(),
  ...over,
})

/** 建技能并读回正文（createSkill 只返回 {action,slug,...}，正文在 SKILL.md 里）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  const body = readSkill(path.join(skillsRootOf(dataDir), made.slug)).body
  return { ...made, body }
}

/**
 * 连续事件的假会话：0..seq-1 每条都有事件（真实日志连续，反扫遇到空洞会 break）。
 * surface.nodes 就是可见面。
 */
function fakeSession(seq = 20, nodes = []) {
  const events = []
  for (let index = 0; index < seq; index += 1) events.push({ type: 'assistant/message', seq: index, data: {} })
  return {
    events,
    seq,
    surface: { nodes: [...nodes] },
    eventAt(index) {
      return events[index]
    },
  }
}

const catalogEvent = (seq, entries, bodyHashes) => ({
  type: 'user/message',
  seq,
  data: { source: { kind: SESSION_CATALOG_KIND, form: 'catalog', entries, bodyHashes } },
})

/* -------------------------------------------------------------------------- */
/* 1. 指纹：bodyHashOf / sessionHashOf                                         */
/* -------------------------------------------------------------------------- */

await check('1 bodyHashOf：sha256 前 16 位、同正文稳定、变化即变、空正文有确定值', async () => {
  resetSkillSessions()
  assert.equal(bodyHashOf('abc'), 'ba7816bf8f01cfea', '必须是 sha256("abc") 的前 16 位')
  const digest = bodyHashOf('正文内容')
  assert.match(digest, /^[0-9a-f]{16}$/)
  assert.equal(bodyHashOf('正文内容'), digest, '同正文必须稳定')
  assert.equal(bodyHashOf(String('正文内容')), digest)
  assert.notEqual(bodyHashOf('正文内容2'), digest, '正文变一个字也必须变')
  assert.equal(bodyHashOf(''), 'e3b0c44298fc1c14', '空正文 = sha256("") 前 16 位')
  assert.equal(bodyHashOf(null), bodyHashOf(''))
  assert.equal(bodyHashOf(undefined), bodyHashOf(''))
  assert.notEqual(bodyHashOf(''), digest)
})

await check('2 sessionHashOf：8 位十六进制、同 session 稳定、不同 session 不同、空值不落哈希', async () => {
  resetSkillSessions()
  const hashA = sessionHashOf('sess-a')
  assert.match(hashA, /^[0-9a-f]{8}$/)
  assert.equal(sessionHashOf('sess-a'), hashA, '同 session 必须稳定')
  assert.notEqual(sessionHashOf('sess-b'), hashA, '不同 session 必须不同')
  assert.equal(sessionHashOf(''), '', '空 sessionId 不给假标识')
  assert.equal(sessionHashOf(null), '')
  assert.ok(!hashA.includes('sess-a'), '不得把原始 sessionId 写进去')
  assert.match(sessionHashOf('会话-中文-id-很长很长'), /^[0-9a-f]{8}$/, '任意 sessionId 都归一成 8 位')
})

/* -------------------------------------------------------------------------- */
/* 2. 锚点：skillAnchorsOf                                                     */
/* -------------------------------------------------------------------------- */

await check('3 skillAnchorsOf：只取二级标题原文、默认 ≤3 条、limit 生效', async () => {
  resetSkillSessions()
  const body = '# 何时用\n\n### 子步骤\n\n## 做法\n- 一\n\n##   避免  \n- 二\n\n## 常见例外\n- 三\n\n## 第四条\n- 四\n'
  assert.deepEqual(skillAnchorsOf(body), ['## 做法', '## 避免', '## 常见例外'], '一级/三级不算，空格归一，最多 3 条')
  assert.deepEqual(skillAnchorsOf(body, 2), ['## 做法', '## 避免'], 'limit 参数生效')
  assert.deepEqual(skillAnchorsOf('## 带\t制表的标题\t\n'), ['## 带\t制表的标题'])
})

await check('4 skillAnchorsOf：跳过 Resources/脚本节；无标题/空正文降级为空数组不抛错', async () => {
  resetSkillSessions()
  assert.deepEqual(
    skillAnchorsOf('## 步骤\n## Resources\n## 脚本\n## 验证\n'),
    ['## 步骤', '## 验证'],
    'Resources/脚本 是收尾节，不当步骤锚点',
  )
  assert.deepEqual(skillAnchorsOf('# 只有一级标题\n正文\n'), [])
  assert.deepEqual(skillAnchorsOf(''), [])
  assert.deepEqual(skillAnchorsOf(null), [])
  assert.deepEqual(skillAnchorsOf('## Resources\n## 脚本\n'), [])
})

/* -------------------------------------------------------------------------- */
/* 3. 三态：skillGiveDecision                                                  */
/* -------------------------------------------------------------------------- */

await check('5 skillGiveDecision：无会话 → first/no-session 且不建桶；有会话首给 → first 带记账字段', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = makeSkill(dataDir, { slug: 'wb-first' })
  const noSession = skillGiveDecision({ sessionId: '', slug: skill.slug, body: skill.body })
  assert.equal(noSession.state, 'first')
  assert.equal(noSession.reason, 'no-session')
  assert.equal(noSession.entry, null)
  assert.equal(noSession.bodyHash, bodyHashOf(skill.body))
  assert.deepEqual(noSession.anchors, ['## 做法', '## 避免', '## 常见例外'])
  assert.equal(skillSessionRegistry.size, 0, '无会话不得建全局桶')

  const session = fakeSession(20, [20])
  const first = skillGiveDecision({ sessionId: 'sess-first', session, slug: skill.slug, body: skill.body, visible: new Set([20]) })
  assert.equal(first.state, 'first')
  assert.equal(first.reason, 'first')
  assert.equal(first.entry.name, skill.slug)
  assert.equal(first.entry.chars, skill.body.length)
  assert.equal(first.entry.givenAt, 20)
  assert.equal(first.entry.giveCount, 1)
  assert.equal(first.entry.reuses, 0)
  assert.equal(first.entry.lastReuseAt, null)
  assert.equal(first.entry.turn, 1)

  const other = makeSkill(dataDir, { slug: 'wb-first-b' })
  const firstB = skillGiveDecision({ sessionId: 'sess-first', session, slug: other.slug, body: other.body, visible: new Set([20]) })
  assert.equal(firstB.state, 'first', '同会话里没给过的技能仍是 first')
  assert.equal(firstB.reason, 'first')
})

await check('6 skillGiveDecision：可见面 → reuse（reuses 自增）；load/body-changed/shadowed/无可见面/关回执 → regive', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skill = makeSkill(dataDir, { slug: 'wb-reuse' })
  const changedBody = `${skill.body}\n## 新章节\n- 正文已变化\n`
  const session = fakeSession(20, [20])
  const give = (body = skill.body, extra = {}) => skillGiveDecision({
    sessionId: 'sess-reuse',
    session,
    slug: skill.slug,
    body,
    visible: new Set([20]),
    ...extra,
  })
  assert.equal(give().state, 'first')
  const reuse1 = give()
  assert.equal(reuse1.state, 'reuse')
  assert.equal(reuse1.reason, 'visible')
  assert.equal(reuse1.entry.reuses, 1)
  assert.ok(typeof reuse1.entry.lastReuseAt === 'string' && reuse1.entry.lastReuseAt !== '')
  assert.equal(reuse1.entry.giveCount, 1, '复用不得改 giveCount')
  assert.deepEqual(reuse1.anchors, ['## 做法', '## 避免', '## 常见例外'])
  const reuse2 = give()
  assert.equal(reuse2.state, 'reuse')
  assert.equal(reuse2.entry.reuses, 2)

  const forced = give(skill.body, { load: true })
  assert.equal(forced.state, 'regive')
  assert.equal(forced.reason, 'load')
  assert.equal(forced.entry.giveCount, 2)
  assert.equal(forced.entry.reuses, 2, 'load 重给不得清空复用计数')
  const bodyChanged = give(changedBody)
  assert.equal(bodyChanged.state, 'regive')
  assert.equal(bodyChanged.reason, 'body-changed')
  assert.equal(bodyChanged.bodyHash, bodyHashOf(changedBody))
  assert.notEqual(bodyChanged.bodyHash, bodyHashOf(skill.body))
  const shadowed = give(changedBody, { visible: new Set([]) })
  assert.equal(shadowed.state, 'regive')
  assert.equal(shadowed.reason, 'shadowed', '被遮罩必须整份重给')
  const noSurface = give(changedBody, { visible: null })
  assert.equal(noSurface.state, 'regive')
  assert.equal(noSurface.reason, 'surface-unavailable')
  const disabled = give(changedBody, { reuseReceipt: false })
  assert.equal(disabled.state, 'regive')
  assert.equal(disabled.reason, 'receipt-disabled')
  assert.equal(disabled.entry.giveCount, 6, '只有 regive 累加 giveCount')
  assert.equal(disabled.entry.reuses, 2, 'regive 不得清空复用计数')
})

/* -------------------------------------------------------------------------- */
/* 4. 复用回执：buildReuseReceipt                                              */
/* -------------------------------------------------------------------------- */

await check('7 buildReuseReceipt：≤400 字、reused/turn/chars/skillFile + 3 锚点 + 别凭印象执行步骤', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const marker = `正文细节标记${'细'.repeat(400)}`
  const skill = makeSkill(dataDir, { slug: 'wb-receipt', body: bodyWithAnchors(marker) })
  const session = fakeSession(20, [20])
  const first = skillGiveDecision({ sessionId: 'sess-receipt', session, slug: skill.slug, body: skill.body, visible: new Set([20]) })
  const skillFile = 'C:/Users/yh/.exp/skills/wb-receipt/SKILL.md'
  const receipt = buildReuseReceipt({ slug: skill.slug, entry: first.entry, skillFile })
  const text = JSON.stringify(receipt)
  assert.equal(receipt.mode, 'skill-reuse')
  assert.equal(receipt.skill, skill.slug)
  assert.equal(receipt.reused.turn, 1)
  assert.equal(receipt.reused.chars, skill.body.length)
  assert.equal(receipt.reused.skillFile, skillFile)
  assert.deepEqual(receipt.anchors, ['## 做法', '## 避免', '## 常见例外'])
  assert.ok(receipt.note.includes('别凭印象执行步骤'), '回执必须带硬约束')
  assert.ok(receipt.note.includes('load:true'), '回执必须给重取入口')
  assert.ok(text.length <= 400, `复用回执必须 ≤400 字，实际 ${text.length}`)
  assert.ok(!text.includes(marker), '复用回执不得含正文大段')

  // 超长绝对路径（真实深目录）：逐级收紧后仍 ≤400。
  const longPath = `C:/Users/yh/WorkDeepSeek/${'很长的目录名/'.repeat(80)}SKILL.md`
  const trimmed = buildReuseReceipt({ slug: skill.slug, entry: first.entry, skillFile: longPath })
  const trimmedText = JSON.stringify(trimmed)
  assert.ok(trimmedText.length <= 400, `超长 skillFile 收紧后仍应 ≤400，实际 ${trimmedText.length}`)
  assert.ok(trimmed.reused.skillFile.length < longPath.length, '超长路径必须收紧')
  assert.deepEqual(trimmed.anchors, ['## 做法', '## 避免', '## 常见例外'], '收紧不得丢锚点')
})

await check('8 buildReuseReceipt：超长锚点（3 条 120 字二级标题）仍满足 400 字硬上限', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const longBody = [
    '# 何时用',
    '白盒边界测试。',
    '',
    `## ${'甲'.repeat(120)}`,
    '- 一',
    '',
    `## ${'乙'.repeat(120)}`,
    '- 二',
    '',
    `## ${'丙'.repeat(120)}`,
    '- 三',
    '',
  ].join('\n')
  const skill = makeSkill(dataDir, { slug: 'wb-long-anchor', body: longBody })
  const session = fakeSession(20, [20])
  const first = skillGiveDecision({ sessionId: 'sess-long-anchor', session, slug: skill.slug, body: skill.body, visible: new Set([20]) })
  assert.equal(first.anchors.length, 3, '正文确实有 3 条二级标题锚点')
  const receipt = buildReuseReceipt({
    slug: skill.slug,
    entry: first.entry,
    skillFile: 'C:/Users/yh/.exp/skills/wb-long-anchor/SKILL.md',
  })
  assert.equal(receipt.anchors.length, 3)
  const size = JSON.stringify(receipt).length
  assert.ok(size <= 400, `复用回执 400 字硬上限被突破：实际 ${size} 字（3 条锚点各 120 字，收紧分支已走到底仍超限）`)
})

/* -------------------------------------------------------------------------- */
/* 5. 目录快照：catalogSnapshotOf                                              */
/* -------------------------------------------------------------------------- */

await check('9 catalogSnapshotOf：engram: 前缀、描述截断 300、不带正文与绝对路径', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const first = makeSkill(dataDir, { slug: 'wb-snap-a', name: '快照技能 A', description: 'D'.repeat(400), body: bodyWithAnchors('正文标记SNAP') })
  const second = makeSkill(dataDir, { slug: 'wb-snap-b', name: '快照技能 B', description: '第二个技能' })
  const session = fakeSession(20, [20])
  const hit = (skill) => skillGiveDecision({ sessionId: 'sess-snap', session, slug: skill.slug, body: skill.body, visible: new Set([20]) })
  hit(first)
  hit(second)
  const snapshot = catalogSnapshotOf(skillSessionOf('sess-snap', {}), dataDir, {})
  assert.equal(snapshot.entries.length, 2)
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), [`engram:${first.slug}`, `engram:${second.slug}`], '条目名必须带 engram: 前缀')
  assert.deepEqual(Object.keys(snapshot.entries[0]), ['name', 'description'], '每条只有 name + description')
  assert.equal(snapshot.entries[0].description.length, 300, '描述截断到 300 字')
  assert.ok(snapshot.entries[0].description.endsWith('…'))
  assert.equal(snapshot.entries[1].description, '第二个技能')
  assert.deepEqual(snapshot.bodyHashes, [bodyHashOf(first.body), bodyHashOf(second.body)], 'bodyHashes 与条目同序')
  const text = JSON.stringify(snapshot)
  assert.ok(!text.includes('正文标记SNAP'), '目录不得带正文')
  assert.ok(!text.includes(dataDir), '目录不得带绝对路径')
  assert.ok(!text.includes('SKILL.md'), '目录不得带技能文件路径')
})

await check('10 catalogSnapshotOf：条目顺序稳定、缺文件跳过、null 状态空快照、maxSkills 生效', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const first = makeSkill(dataDir, { slug: 'wb-snap2-a', name: '技能 A', description: 'A' })
  const second = makeSkill(dataDir, { slug: 'wb-snap2-b', name: '技能 B', description: 'B' })
  const session = fakeSession(20, [20])
  const hit = (skill) => skillGiveDecision({ sessionId: 'sess-snap2', session, slug: skill.slug, body: skill.body, visible: new Set([20]) })
  hit(first)
  hit(second)
  // 注册表里有一条文件已不在的技能：快照要跳过，不能抛错。
  hit({ slug: 'wb-snap2-ghost', body: 'x' })
  const state = skillSessionOf('sess-snap2', {})
  const firstRead = catalogSnapshotOf(state, dataDir, {})
  const secondRead = catalogSnapshotOf(state, dataDir, {})
  assert.deepEqual(firstRead, secondRead, '同一注册表两次读取顺序必须一致')
  assert.deepEqual(firstRead.entries.map((entry) => entry.name), [`engram:${first.slug}`, `engram:${second.slug}`])
  assert.equal(firstRead.entries.length, 2, '缺文件的技能跳过')
  assert.deepEqual(catalogSnapshotOf(null, dataDir, {}), { entries: [], bodyHashes: [] })
  const capped = catalogSnapshotOf(state, dataDir, { catalogMaxSkills: 1 })
  assert.equal(capped.entries.length, 1, 'catalogMaxSkills 限制条数')
  assert.equal(capped.entries[0].name, `engram:${first.slug}`, '截断保留先进入注册表的条目')
  assert.equal(capped.bodyHashes.length, 1)
})

/* -------------------------------------------------------------------------- */
/* 6. 目录指纹：catalogDigestOf                                                */
/* -------------------------------------------------------------------------- */

await check('11 catalogDigestOf：同集合同 digest、增删变 digest、空快照稳定且与有内容不同', async () => {
  resetSkillSessions()
  const snapshot = {
    entries: [{ name: 'engram:wb-a', description: '描述 A' }],
    bodyHashes: ['0123456789abcdef'],
  }
  const digest = catalogDigestOf(snapshot)
  assert.match(digest, /^[0-9a-f]{64}$/)
  assert.equal(
    catalogDigestOf({ entries: JSON.parse(JSON.stringify(snapshot.entries)), bodyHashes: [...snapshot.bodyHashes] }),
    digest,
    '同一集合（深拷贝、不同对象）必须同 digest',
  )
  const empty = catalogDigestOf({ entries: [], bodyHashes: [] })
  assert.equal(catalogDigestOf({}), empty, '缺字段按空快照处理')
  assert.notEqual(empty, digest)
  const added = catalogDigestOf({
    entries: [...snapshot.entries, { name: 'engram:wb-b', description: 'B' }],
    bodyHashes: [...snapshot.bodyHashes, 'fedcba9876543210'],
  })
  assert.notEqual(added, digest, '技能增加 → digest 变')
  assert.notEqual(catalogDigestOf({ entries: [], bodyHashes: [] }), added, '技能删空 → digest 变')
  assert.equal(
    catalogDigestOf({ entries: snapshot.entries.slice(0, 1), bodyHashes: snapshot.bodyHashes.slice(0, 1) }),
    digest,
    '删回原集合 → digest 回到原值',
  )
})

await check('12 catalogDigestOf：update 标记不进 digest、bodyHash 变化变 digest、描述变化变 digest', async () => {
  resetSkillSessions()
  const entries = [{ name: 'engram:wb-a', description: 'A' }]
  const base = { entries, bodyHashes: ['1111111111111111'] }
  const digest = catalogDigestOf(base)
  assert.equal(catalogDigestOf({ ...base, update: true }), digest, 'update 是发布标记，不能进 digest')
  assert.equal(catalogDigestOf({ ...base, update: false }), digest)
  assert.notEqual(catalogDigestOf({ entries, bodyHashes: ['2222222222222222'] }), digest, '正文变 → digest 变')
  assert.notEqual(
    catalogDigestOf({ entries: [{ name: 'engram:wb-a', description: 'A2' }], bodyHashes: ['1111111111111111'] }),
    digest,
    '目录条目内容变 → digest 变',
  )
})

/* -------------------------------------------------------------------------- */
/* 7. 可见面反扫：catalogHistoryOf                                             */
/* -------------------------------------------------------------------------- */

await check('13 catalogHistoryOf：无目录 published:false；可见命中给 digest；日志有但被遮罩 → undefined；不可用降级', async () => {
  resetSkillSessions()
  const entries = [{ name: 'engram:wb-a', description: '描述 A' }]
  const bodyHashes = ['aaaaaaaaaaaaaaaa']
  const emptySession = fakeSession(20, [])
  const none = catalogHistoryOf(emptySession, null)
  assert.equal(none.available, true)
  assert.equal(none.published, false)
  assert.equal(none.visibleDigest, undefined)
  assert.equal(none.visibleSeq, null)
  assert.equal(none.publishedSeq, null)
  assert.deepEqual(none.entries, [])
  assert.deepEqual(none.bodyHashes, [])

  const visibleSession = fakeSession(30, [10])
  visibleSession.events[10] = catalogEvent(10, entries, bodyHashes)
  const visible = catalogHistoryOf(visibleSession, null)
  assert.equal(visible.available, true)
  assert.equal(visible.published, true)
  assert.equal(visible.visibleSeq, 10)
  assert.equal(visible.publishedSeq, 10)
  assert.equal(visible.visibleDigest, catalogDigestOf({ entries, bodyHashes }), '可见目录的 digest 必须可复算')
  assert.deepEqual(visible.entries, entries)
  assert.deepEqual(visible.bodyHashes, bodyHashes)

  const shadowedSession = fakeSession(30, [])
  shadowedSession.events[10] = catalogEvent(10, entries, bodyHashes)
  const shadowed = catalogHistoryOf(shadowedSession, null)
  assert.equal(shadowed.available, true)
  assert.equal(shadowed.published, true, '日志里有发布记录')
  assert.equal(shadowed.visibleDigest, undefined, '被遮罩 = 模型看不见')
  assert.equal(shadowed.visibleSeq, null)
  assert.equal(shadowed.publishedSeq, 10)

  const foreign = fakeSession(20, [10])
  foreign.events[10] = catalogEvent(10, entries, bodyHashes)
  foreign.events[10].data.source.kind = 'skill-catalog'
  assert.equal(catalogHistoryOf(foreign, null).published, false, '别的 kind 不算我们的目录')

  assert.equal(catalogHistoryOf(null, null).available, false)
  assert.equal(catalogHistoryOf({ seq: 5 }, null).available, false, '缺 surface/eventAt 必须降级')

  // 空注册表：pre-step 直接返回，不扫日志。
  resetSkillSessions()
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => '/nonexistent-data-dir' })
  let eventAtCalls = 0
  const spySession = fakeSession(10, [])
  spySession.eventAt = function eventAt() { eventAtCalls += 1; return undefined }
  const decision = { messages: [{ id: 'keep' }] }
  const out = await hook.listener({ agent: { id: 'sess-empty-hook', session: spySession } }, () => decision)
  assert.equal(out, decision, '空注册表原样放行')
  assert.equal(eventAtCalls, 0, '空注册表不得扫日志')
})

await check('14 catalogHistoryOf：lastCatalogSeq 限界——锚点处可见目录算命中，锚点之前的老目录不再认', async () => {
  resetSkillSessions()
  const entries = [{ name: 'engram:wb-a', description: '描述 A' }]
  const bodyHashes = ['aaaaaaaaaaaaaaaa']
  const session = fakeSession(200, [100, 150])
  session.events[100] = catalogEvent(100, entries, bodyHashes)
  session.events[150] = catalogEvent(150, entries, bodyHashes)

  const unbounded = catalogHistoryOf(session, null)
  assert.equal(unbounded.visibleSeq, 150, '无界反扫命中最新的可见目录')

  const atAnchor = catalogHistoryOf(session, { lastCatalogSeq: 150 })
  assert.equal(atAnchor.visibleSeq, 150, '锚点 seq 自身的目录在扫描窗内')
  assert.equal(atAnchor.visibleDigest, catalogDigestOf({ entries, bodyHashes }))

  // 目录只存在于 100（可见），lastCatalogSeq=150：限界后不把老目录当“当前目录”。
  const older = fakeSession(200, [100])
  older.events[100] = catalogEvent(100, entries, bodyHashes)
  const bounded = catalogHistoryOf(older, { lastCatalogSeq: 150 })
  assert.equal(bounded.available, true)
  assert.equal(bounded.published, false, '限界窗内没有目录')
  assert.equal(bounded.visibleDigest, undefined)
  assert.equal(bounded.publishedSeq, null)
  assert.equal(catalogHistoryOf(older, null).visibleSeq, 100, '无界时能看到这条，证明限界确实起作用')
})

/* -------------------------------------------------------------------------- */
/* 8. 会话注册表淘汰                                                          */
/* -------------------------------------------------------------------------- */

await check('15 淘汰：超过 maxGiven 淘汰最早且最久未复用的入口，被淘汰者再取按首给', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const first = makeSkill(dataDir, { slug: 'wb-evict-a', name: '淘汰 A' })
  const second = makeSkill(dataDir, { slug: 'wb-evict-b', name: '淘汰 B' })
  const third = makeSkill(dataDir, { slug: 'wb-evict-c', name: '淘汰 C' })
  const session = fakeSession(20, [20])
  const give = (skill, seq) => {
    session.seq = seq
    return skillGiveDecision({
      sessionId: 'sess-evict',
      session,
      slug: skill.slug,
      body: skill.body,
      visible: new Set([20]),
      maxGiven: 2,
    })
  }
  assert.equal(give(first, 20).state, 'first')
  assert.equal(give(second, 22).state, 'first')
  assert.equal(give(third, 24).state, 'first')
  const state = skillSessionOf('sess-evict', { maxGiven: 2 })
  assert.equal(state.skills.size, 2, '注册表不得超过 maxGiven')
  assert.deepEqual([...state.skills.keys()], [second.slug, third.slug], '淘汰最早进入的 A')
  assert.equal(give(first, 26).state, 'first', '被淘汰的技能再取按首给（方向安全）')
})

await check('16 淘汰：复用会把入口移到最近使用端，淘汰的是“最早且最久未复用”的那条', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const first = makeSkill(dataDir, { slug: 'wb-lru-a', name: '近期 A' })
  const second = makeSkill(dataDir, { slug: 'wb-lru-b', name: '闲置 B' })
  const third = makeSkill(dataDir, { slug: 'wb-lru-c', name: '新增 C' })
  const session = fakeSession(20, [20])
  const give = (skill, seq) => {
    session.seq = seq
    return skillGiveDecision({
      sessionId: 'sess-lru',
      session,
      slug: skill.slug,
      body: skill.body,
      visible: new Set([20]),
      maxGiven: 2,
    })
  }
  give(first, 20)
  give(second, 22)
  const reuse = give(first, 22)
  assert.equal(reuse.state, 'reuse')
  assert.equal(reuse.entry.reuses, 1)
  assert.deepEqual([...skillSessionOf('sess-lru', { maxGiven: 2 }).skills.keys()], [second.slug, first.slug], '复用后 A 移到最近使用端')
  give(third, 24)
  const state = skillSessionOf('sess-lru', { maxGiven: 2 })
  assert.deepEqual([...state.skills.keys()], [first.slug, third.slug], '淘汰最久未复用的 B，保留刚复用的 A')
  assert.equal(state.skills.get(first.slug).reuses, 1, '复用记账在淘汰后仍保留')
  assert.equal(state.skills.get(first.slug).giveCount, 1)
  assert.equal(give(second, 26).state, 'first', '被淘汰的 B 再取按首给')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
