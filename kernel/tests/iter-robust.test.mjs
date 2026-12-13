/**
 * 迭代4 · 代码健壮性（异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录与补发）。
 *
 * 判据按计划书《单会话技能目录-V2-官方恢复机制》§3.2/§3.4/§3.5/§7.1：
 * 1) 空库/无技能 → 不发目录、不抛错；
 * 2) 正文 >30000 / 二级标题超长 → 全文上限不崩、复用回执仍有界；
 * 3) SKILL.md 缺失/坏 frontmatter / 坏 skill.json → 不抛错、回执可用；
 * 4) dataDir 只读（Windows 用 ENOTDIR 等价注入）/ 不存在 → 报错可控、不静默成功；
 * 5) surface 缺失 → 降级不抛错并记一次审计；
 * 6) 坏 source（entries 非数组/null/坏条目）→ catalogHistoryOf 不抛；
 * 7) 并发：两个 sessionId 交替命中同一技能 → 各自独立记账；
 * 8) maxGiven=0/1 边界；
 * 9) skill 参数非字符串/空串 → 明确报错、绝不静默变成技能取；
 * 10) load:true 且 skill 不存在 → no-such-skill；
 * 11) 目录消息 id 唯一（两次发布不同 uuid）；
 * 12) 大量会话（>128）注册表淘汰不泄漏。
 *
 * 每条用例都断言「不抛未捕获异常」+ 具体结果。
 * Run: node kernel/tests/iter-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  buildCatalogMessage,
  catalogConfigOf,
  catalogHistoryOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  listSkills,
  readSkillBySlug,
  renderCatalogText,
  resetSkillSessions,
  sessionHashOf,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
} from '../skills.js'
import { buildTools } from '../tools.js'
import { readUsage } from '../store.js'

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

/** 同步调用：把未捕获异常转成带标签的断言失败（用例里「不抛未捕获异常」的显式断言）。 */
function noThrow(label, fn) {
  try {
    return fn()
  } catch (error) {
    const first = error && error.stack ? error.stack.split('\n')[0] : String(error)
    throw new Error(`${label} 抛了未捕获异常：${first}`)
  }
}

/** 异步调用（pre-step listener）同上。 */
async function mustNotThrow(label, fn) {
  try {
    return await fn()
  } catch (error) {
    const first = error && error.stack ? error.stack.split('\n')[0] : String(error)
    throw new Error(`${label} 抛了未捕获异常：${first}`)
  }
}

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-robust-')), '.exp')

const draftSkill = (over = {}) => ({
  slug: 'robust-alpha',
  name: '健壮性技能 A',
  description: '健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['robust'],
  derivedFrom: ['ex_a'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n跑健壮性用例时。\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n\n## 常见例外\n- 宿主读不到可见面时每次全文\n',
  ...over,
})

/** 带 3 条二级标题 + 一段够长正文（复用回执不得含它）。 */
const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑健壮性用例时。',
  '',
  '## 做法',
  '- 先读正文再动手',
  marker,
  '',
  '## 避免',
  '- 别从回执猜步骤',
  '',
  '## 常见例外',
  '- 宿主读不到可见面时每次全文',
  '',
].join('\n')

const toolByName = (tools, name) => tools.find((tool) => tool.name === name)
const hostSession = (seq, nodes) => ({ seq, surface: { nodes: [...nodes] } })
const hostExec = (sessionId, session) => ({ agent: { id: sessionId, session } })
const preStep = (sessionId, session) => {
  const agent = { id: sessionId }
  if (session !== undefined) agent.session = session
  return { agent }
}

/** 假会话：按 seq 存事件；surface.nodes 就是可见面（与 session-catalog.test.mjs 同构）。 */
function fakeSession(numberOfEvents = 0) {
  const bySeq = new Map()
  const session = {
    seq: numberOfEvents,
    surface: { nodes: [] },
    eventAt(index) {
      return bySeq.get(index)
    },
    appendCatalog(seq, message) {
      bySeq.set(seq, { type: 'user/message', seq, data: { source: message.source } })
      session.seq = seq + 1
      if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
    },
    hide(seq) {
      session.surface.nodes = session.surface.nodes.filter((item) => item !== seq)
    },
    bySeq,
  }
  return session
}

const ev = (seq, data) => ({ type: 'user/message', seq, data })
const eventSession = (events, nodes) => ({ seq: events.length, surface: { nodes }, eventAt: (index) => events[index] })

/* -------------------------------------------------------------------------- */
/* 1 空库/无技能                                                              */
/* -------------------------------------------------------------------------- */
await check('1 空库/无技能：不发目录、不抛错', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const auditLines = []
  const hook = createSkillCatalogHook({
    config: { skillCatalog: true },
    dataDirOf: () => dataDir,
    audit: (line) => auditLines.push(line),
  })
  const session = fakeSession(10)
  const decision = { messages: [{ id: 'keep' }] }
  // 注册表为空：直接放行，不扫日志、不查 dataDir、不记降级
  const out = await mustNotThrow('注册表为空的 pre-step', () => hook.listener(preStep('r-empty', session), () => decision))
  assert.equal(out, decision)
  assert.deepEqual(auditLines, [])
  assert.equal(hook.isDegraded(), false)
  // 空库快照与「已无可用技能」文案（§3.2）
  const snap = catalogSnapshotOf(skillSessionOf('r-empty'), dataDir, {})
  assert.deepEqual(snap, { entries: [], bodyHashes: [] })
  assert.ok(renderCatalogText([], true).includes('本会话已无可用经验库技能'))
  // 有命中记录、但磁盘上的 SKILL.md 已删：不发目录、不抛
  const made = createSkill(dataDir, draftSkill({ slug: 'r-gone' }))
  const goneBody = readSkillBySlug(dataDir, 'r-gone').body
  skillGiveDecision({ sessionId: 'r-gone-s', session, slug: 'r-gone', body: goneBody, visible: new Set([]) })
  fs.rmSync(path.join(dataDir, 'skills', 'r-gone', 'SKILL.md'))
  const deleted = await mustNotThrow('技能被删后的 pre-step', () => hook.listener(preStep('r-gone-s', session), () => ({ messages: [] })))
  assert.equal(deleted.messages.length, 0)
  // dataDir 从未创建：库为空 → 不发目录、不抛
  const ghostDir = path.join(newDataDir(), 'never-created')
  assert.deepEqual(noThrow('listSkills(不存在的数据目录)', () => listSkills(ghostDir)), [])
  const ghostHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => ghostDir })
  skillGiveDecision({ sessionId: 'r-ghost-cat', slug: 'x', body: '## 做法\nx', visible: new Set([]) })
  const ghost = await mustNotThrow('dataDir 不存在的 pre-step', () => ghostHook.listener(preStep('r-ghost-cat', fakeSession(5)), () => ({ messages: [] })))
  assert.equal(ghost.messages.length, 0)
})

/* -------------------------------------------------------------------------- */
/* 2 正文超长（>30000）与超长二级标题                                          */
/* -------------------------------------------------------------------------- */
await check('2 正文超长（>30000）/二级标题超长：全文上限不崩、复用回执仍有界', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const bigBody = `# 何时用\n超长正文\n\n## 做法\n${'A'.repeat(20000)}\n\n## 避免\n${'B'.repeat(15000)}\n\n## Resources\n- scripts/big.py\n`
  assert.ok(bigBody.length > 30000, '样本正文必须 >30000')
  const made = createSkill(dataDir, draftSkill({ slug: 'r-big', body: bigBody }))
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = hostSession(20, [20])
  const exec = hostExec('r-big-s', session)
  const out = noThrow('超长正文首给', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(out.mode, 'skill')
  assert.equal(out.skill.bodyTruncated, true, '超过 30000 必须标 bodyTruncated')
  assert.equal(out.skill.bodyChars, bigBody.length, 'bodyChars 报原始字符数')
  assert.ok(out.skill.body.length <= 30000 + 200, `截断后正文必须有界，实际 ${out.skill.body.length}`)
  assert.ok(out.skill.body.startsWith('# 何时用'))
  assert.ok(out.skill.body.includes('正文过长已截断'), '截断要给可见提示')
  assert.ok(out.skill.body.endsWith('SKILL.md）'), '截断提示要给出读全文的路径')
  assert.deepEqual(skillAnchorsOf(bigBody), ['## 做法', '## 避免'], 'Resources 是收尾节，不作锚点')
  // 超长正文的复用回执仍 ≤400，且不重发正文
  session.seq = 22
  session.surface.nodes = [20, 21]
  const receipt = noThrow('超长正文复用命中', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(receipt.mode, 'skill-reuse')
  assert.ok(JSON.stringify(receipt).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(receipt).length}`)
  assert.ok(!JSON.stringify(receipt).includes('AAAA'), '复用回执不得重发正文')
  // clip 模式按 6000 上限
  const clipRecall = toolByName(buildTools((definition) => definition, { dataDir, skillBodyMode: 'clip' }), 'engram_recall')
  const clipped = noThrow('clip 模式', () => clipRecall.execute({ skill: made.slug }, hostExec('r-big-clip', hostSession(10, []))))
  assert.equal(clipped.skill.bodyTruncated, true)
  assert.ok(clipped.skill.body.length <= 6000 + 200, `clip 模式截断到 6000，实际 ${clipped.skill.body.length}`)
  // 二级标题超长：回执必须仍满足 §3.4「≤400 字」硬上限
  resetSkillSessions()
  const dataDir2 = newDataDir()
  const longTitle = '标'.repeat(150)
  const titleBody = `# 何时用\nx\n\n## ${longTitle}A\n- x\n\n## ${longTitle}B\n- x\n\n## ${longTitle}C\n- x\n`
  const madeTitle = createSkill(dataDir2, draftSkill({ slug: 'r-longtitle', body: titleBody }))
  const recall2 = toolByName(buildTools((definition) => definition, { dataDir: dataDir2 }), 'engram_recall')
  const session2 = hostSession(20, [20])
  const exec2 = hostExec('r-lt-s', session2)
  recall2.execute({ skill: madeTitle.slug }, exec2)
  session2.seq = 22
  session2.surface.nodes = [20, 21]
  const titleReceipt = noThrow('超长标题复用命中', () => recall2.execute({ skill: madeTitle.slug }, exec2))
  assert.equal(titleReceipt.mode, 'skill-reuse')
  assert.equal(titleReceipt.anchors.length, 3, '锚点仍取前 3 条')
  const titleLen = JSON.stringify(titleReceipt).length
  assert.ok(titleLen <= 400, `§3.4 复用回执硬上限 400 字；超长二级标题下实测 ${titleLen} 字（缺陷 D1）`)
})

/* -------------------------------------------------------------------------- */
/* 3 SKILL.md 缺失 / 坏 frontmatter / 坏 skill.json                            */
/* -------------------------------------------------------------------------- */
await check('3 SKILL.md 缺失/坏 frontmatter：不抛错、回执可用', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  // 3a SKILL.md 缺失 → 读路径返回 null，工具明确报 no-such-skill，不抛
  createSkill(dataDir, draftSkill({ slug: 'r-missing' }))
  fs.rmSync(path.join(dataDir, 'skills', 'r-missing', 'SKILL.md'))
  assert.equal(noThrow('readSkillBySlug(SKILL.md 缺失)', () => readSkillBySlug(dataDir, 'r-missing')), null)
  const missingOut = noThrow('SKILL.md 缺失时取技能', () => recall.execute({ skill: 'r-missing' }, hostExec('r-missing-s', hostSession(10, [10]))))
  assert.deepEqual(missingOut, { error: 'no-such-skill', tried: 'r-missing' })
  // 3b 坏 frontmatter 但分隔符闭合：正文必须保留，两次命中第二次给可用短回执
  createSkill(dataDir, draftSkill({ slug: 'r-fm-broken', body: bodyWithAnchors('坏 frontmatter 保留正文') }))
  const brokenFile = path.join(dataDir, 'skills', 'r-fm-broken', 'SKILL.md')
  fs.writeFileSync(brokenFile, '---\njust-a-word\n::: bad: [x\n---\n' + bodyWithAnchors('坏 frontmatter 保留正文'), 'utf8')
  const skillBroken = noThrow('读坏 frontmatter', () => readSkillBySlug(dataDir, 'r-fm-broken'))
  assert.ok(skillBroken !== null)
  assert.ok(skillBroken.body.includes('坏 frontmatter 保留正文'), '分隔符闭合时正文不能丢')
  const sessionBroken = hostSession(10, [10])
  const execBroken = hostExec('r-fm-broken-s', sessionBroken)
  const firstBroken = noThrow('坏 frontmatter 首给', () => recall.execute({ skill: 'r-fm-broken' }, execBroken))
  assert.equal(firstBroken.mode, 'skill')
  assert.ok(firstBroken.skill.body.includes('坏 frontmatter 保留正文'))
  const secondBroken = noThrow('坏 frontmatter 复用命中', () => recall.execute({ skill: 'r-fm-broken' }, execBroken))
  assert.equal(secondBroken.mode, 'skill-reuse')
  assert.ok(JSON.stringify(secondBroken).length <= 400)
  assert.deepEqual(secondBroken.anchors, ['## 做法', '## 避免', '## 常见例外'])
  assert.ok(secondBroken.note.includes('load:true'), '回执要带重取指引')
  // 3c 无闭合分隔符：不抛错；实现口径把整段当 frontmatter（正文为空），回执仍可用
  fs.writeFileSync(brokenFile, '---\nname: 探针\nbroken: [x\n## 做法\n- 未闭合\n', 'utf8')
  const skillUnclosed = noThrow('读无闭合 frontmatter', () => readSkillBySlug(dataDir, 'r-fm-broken'))
  assert.ok(skillUnclosed !== null)
  assert.equal(skillUnclosed.body, '', '当前实现口径：缺闭合 --- 时正文为空（本用例只判不抛错与回执可用）')
  const sessionUnclosed = hostSession(10, [10])
  const execUnclosed = hostExec('r-fm-unclosed-s', sessionUnclosed)
  const firstUnclosed = noThrow('无闭合 frontmatter 首给', () => recall.execute({ skill: 'r-fm-broken' }, execUnclosed))
  assert.equal(firstUnclosed.mode, 'skill')
  assert.equal(firstUnclosed.skill.body, '')
  const secondUnclosed = noThrow('无闭合 frontmatter 复用命中', () => recall.execute({ skill: 'r-fm-broken' }, execUnclosed))
  assert.equal(secondUnclosed.mode, 'skill-reuse')
  assert.ok(JSON.stringify(secondUnclosed).length <= 400)
  assert.equal(typeof secondUnclosed.note, 'string')
  assert.deepEqual(secondUnclosed.anchors, [])
  // 3d skill.json 损坏：读路径不抛，标 corrupt 且正文可用
  fs.writeFileSync(path.join(dataDir, 'skills', 'r-fm-broken', 'skill.json'), '{ not json', 'utf8')
  const skillCorrupt = noThrow('读坏 skill.json', () => readSkillBySlug(dataDir, 'r-fm-broken'))
  assert.equal(skillCorrupt.meta.corrupt, true, '坏账本要标 corrupt，不能静默当默认账本')
  assert.ok(typeof skillCorrupt.meta.metaError === 'string' && skillCorrupt.meta.metaError.length > 0)
})

/* -------------------------------------------------------------------------- */
/* 4 dataDir 不可用 / 不存在                                                  */
/* -------------------------------------------------------------------------- */
await check('4 dataDir 不可写/不存在：报错可控、不静默成功', async () => {
  resetSkillSessions()
  // 4a 不存在的 dataDir：读路径一律空、不抛
  const ghostDir = path.join(newDataDir(), 'never-created')
  assert.equal(fs.existsSync(ghostDir), false)
  assert.deepEqual(noThrow('listSkills(不存在)', () => listSkills(ghostDir)), [])
  assert.equal(noThrow('readSkillBySlug(不存在)', () => readSkillBySlug(ghostDir, 'x')), null)
  assert.deepEqual(noThrow('catalogSnapshotOf(不存在)', () => catalogSnapshotOf(null, ghostDir, {})), { entries: [], bodyHashes: [] })
  const ghostRecall = toolByName(buildTools((definition) => definition, { dataDir: ghostDir }), 'engram_recall')
  assert.deepEqual(
    noThrow('engram_recall(不存在的数据目录)', () => ghostRecall.execute({ skill: 'x' }, hostExec('r-ghost-s', hostSession(5, [5])))),
    { error: 'no-such-skill', tried: 'x' },
  )
  // 4b 可创建但尚不存在的 dataDir：createSkill 能建（这不是错误路径）
  const creatableDir = path.join(newDataDir(), 'created-later')
  const created = noThrow('createSkill(可创建的路径)', () => createSkill(creatableDir, draftSkill({ slug: 'r-created' })))
  assert.equal(created.action, 'created')
  // 4c 不可写路径（父级是普通文件 → Windows 上稳定注入 ENOTDIR）：必须抛可控 Error，不留半成品
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-robust-bad-'))
  const blocker = path.join(base, 'blocked')
  fs.writeFileSync(blocker, 'x')
  const badDir = path.join(blocker, '.exp')
  let thrown = null
  try {
    createSkill(badDir, draftSkill({ slug: 'r-bad' }))
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown instanceof Error, '不可写路径必须抛 Error，不能静默成功')
  assert.ok(typeof thrown.message === 'string' && thrown.message.length > 0, '错误要有可读消息')
  assert.ok(['ENOTDIR', 'EEXIST', 'EACCES', 'EPERM', 'EROFS'].includes(String(thrown.code)), `错误码应可识别，实际 ${thrown.code}`)
  assert.equal(fs.existsSync(badDir), false, '失败不得留下半成品目录')
  assert.equal(fs.existsSync(path.join(badDir, 'skills')), false)
  // 4d 注册表有技能但 dataDir 不可用：pre-step 不抛、不发目录
  skillGiveDecision({ sessionId: 'r-bad-s', slug: 'r-bad', body: '## 做法\nx', visible: new Set([]) })
  const badHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => badDir })
  const decision = { messages: [{ id: 'keep' }] }
  const out = await mustNotThrow('不可写 dataDir 的 pre-step', () => badHook.listener(preStep('r-bad-s', fakeSession(10)), () => decision))
  assert.equal(out, decision)
})

/* -------------------------------------------------------------------------- */
/* 5 surface 缺失                                                             */
/* -------------------------------------------------------------------------- */
await check('5 surface 缺失：降级不抛错、只记一次审计、每次命中仍给全文', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r-nosurf' }))
  const skillBody = readSkillBySlug(dataDir, made.slug).body
  const bareSession = { seq: 5, eventAt: () => undefined } // 没有 surface
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const exec = hostExec('r-nosurf-s', bareSession)
  // 工具入口：首给全文 → 再命中仍是全文（reason: surface-unavailable）+ 说明
  const first = noThrow('surface 缺失首给', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(first.give.state, 'first')
  assert.ok(first.skill.body.includes('## 做法'))
  bareSession.seq = 7
  const second = noThrow('surface 缺失再命中', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(second.mode, 'skill', '读不到可见面时方向安全：每次给全文')
  assert.deepEqual(second.give, { state: 'regive', reason: 'surface-unavailable' })
  assert.ok(second.skill.body.includes('## 做法'))
  // 普通召回入口（意图命中）在降级时还要带「尾部重取提示」（计划书 §9 G2）
  bareSession.seq = 9
  const normalHit = noThrow('普通召回（surface 缺失）', () => recall.execute({ intent: '跑健壮性用例时先读正文' }, exec))
  assert.ok(['skill', 'skill-trial'].includes(normalHit.mode), `普通召回应命中技能，实际 ${normalHit.mode}`)
  assert.equal(normalHit.give.reason, 'surface-unavailable')
  assert.ok(normalHit.skill.body.includes('## 做法'), '降级时普通召回也给全文')
  assert.ok(String(normalHit.regiveNote).includes('可见面读不到'), '降级时普通召回要带重取提示')
  // pre-step：降级不抛、不发目录、只记一次审计
  const auditLines = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => auditLines.push(line) })
  const decision = { messages: [{ id: 'keep' }] }
  const out = await mustNotThrow('surface 缺失的 pre-step', () => hook.listener(preStep('r-nosurf-s', bareSession), () => decision))
  assert.equal(out, decision)
  assert.equal(hook.isDegraded(), true)
  assert.ok(auditLines.some((line) => line.includes('surface unavailable')), '降级要写审计')
  const before = auditLines.length
  const again = await mustNotThrow('surface 缺失的第二次 pre-step', () => hook.listener(preStep('r-nosurf-s', bareSession), () => decision))
  assert.equal(again, decision)
  assert.equal(auditLines.length, before, '降级审计只记一次，不刷日志')
  // 直接调判定函数：visible=null → surface-unavailable
  const direct = noThrow('skillGiveDecision(visible=null)', () => skillGiveDecision({ sessionId: 'r-nosurf-s', session: bareSession, slug: made.slug, body: skillBody }))
  assert.equal(direct.reason, 'surface-unavailable')
})

/* -------------------------------------------------------------------------- */
/* 6 坏 source                                                                */
/* -------------------------------------------------------------------------- */
await check('6 坏 source（entries 非数组/null/坏条目）：catalogHistoryOf 不抛', () => {
  const badEvents = [
    ev(0, {}),
    ev(1, { source: null }),
    ev(2, { source: { kind: SESSION_CATALOG_KIND, entries: null } }),
    ev(3, { source: { kind: SESSION_CATALOG_KIND, entries: 'x' } }),
    ev(4, { source: { kind: SESSION_CATALOG_KIND, entries: [null] } }),
    ev(5, { source: { kind: SESSION_CATALOG_KIND, entries: [{ name: '', description: 'x' }] } }),
    ev(6, { source: { kind: SESSION_CATALOG_KIND, entries: [{ name: 'engram:a', description: 42 }] } }),
  ]
  const history = noThrow('坏 source 反扫', () => catalogHistoryOf(eventSession(badEvents, [0, 1, 2, 3, 4, 5, 6])))
  assert.equal(history.available, true, 'surface/eventAt 可读就不该整段降级')
  assert.equal(history.published, false, '坏 source 一律当「不是我们的目录」跳过')
  assert.equal(history.visibleDigest, undefined)
  assert.deepEqual(history.entries, [])
  assert.deepEqual(history.bodyHashes, [])
  assert.equal(history.publishedSeq, null)
  // 合法空目录（删除场景，§3.2）要能读回
  const legalEvents = badEvents.concat([ev(7, { source: { kind: SESSION_CATALOG_KIND, form: 'catalog', entries: [], bodyHashes: [] } })])
  const legal = noThrow('合法空目录反扫', () => catalogHistoryOf(eventSession(legalEvents, [0, 1, 2, 3, 4, 5, 6, 7])))
  assert.equal(legal.published, true)
  assert.deepEqual(legal.entries, [])
  assert.equal(typeof legal.visibleDigest, 'string')
  assert.equal(legal.visibleSeq, 7)
  // 读 source 时抛错：整个反扫降级为不可用（调用方不再发目录），不冒泡
  const throwy = {
    seq: 2,
    surface: { nodes: [0] },
    eventAt: () => ({ type: 'user/message', seq: 0, get data() { throw new Error('boom') } }),
  }
  const thrown = noThrow('读取 source 抛错', () => catalogHistoryOf(throwy))
  assert.equal(thrown.available, false)
  assert.equal(thrown.published, false)
  // 结构坏：session 为 null/字符串、surface.nodes 非数组、node 值脏
  for (const [label, session] of [
    ['null session', null],
    ['string session', 'session'],
    ['nodes 非数组', { seq: 3, surface: { nodes: 'x' }, eventAt: () => undefined }],
    ['无 surface', { seq: 3, eventAt: () => undefined }],
    ['seq 非整数', { seq: 1.5, surface: { nodes: [] }, eventAt: () => undefined }],
  ]) {
    const result = noThrow(label, () => catalogHistoryOf(session))
    assert.equal(result.available, false, `${label} 应降级为 available:false`)
  }
  const junkNodes = noThrow('脏 node 值', () => catalogHistoryOf({ seq: 2, surface: { nodes: [null, 'x', undefined] }, eventAt: () => undefined }))
  assert.equal(junkNodes.available, true)
  assert.equal(junkNodes.published, false)
})

/* -------------------------------------------------------------------------- */
/* 7 并发会话                                                                 */
/* -------------------------------------------------------------------------- */
await check('7 并发：两个 sessionId 交替命中同一技能，各自独立记账', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const marker = `并发正文标记${'细'.repeat(500)}`
  const made = createSkill(dataDir, draftSkill({ slug: 'r-conc', body: bodyWithAnchors(marker) }))
  const skill = readSkillBySlug(dataDir, made.slug)
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const sessionA = hostSession(20, [20])
  const sessionB = hostSession(20, [20])
  const execA = hostExec('r-conc-A', sessionA)
  const execB = hostExec('r-conc-B', sessionB)
  // 交替：A 首给 → B 首给 → A 复用 → B 复用
  const aFirst = noThrow('会话 A 首给', () => recall.execute({ skill: made.slug }, execA))
  const bFirst = noThrow('会话 B 首给', () => recall.execute({ skill: made.slug }, execB))
  assert.equal(aFirst.give.state, 'first')
  assert.equal(bFirst.give.state, 'first', 'B 不能被 A 的首给记成复用')
  assert.ok(aFirst.skill.body.includes(marker))
  assert.ok(bFirst.skill.body.includes(marker))
  sessionA.seq = 22
  sessionA.surface.nodes = [20, 21]
  sessionB.seq = 22
  sessionB.surface.nodes = [20, 21]
  const aSecond = noThrow('会话 A 复用', () => recall.execute({ skill: made.slug }, execA))
  const bSecond = noThrow('会话 B 复用', () => recall.execute({ skill: made.slug }, execB))
  assert.equal(aSecond.mode, 'skill-reuse')
  assert.equal(bSecond.mode, 'skill-reuse')
  assert.ok(JSON.stringify(aSecond).length <= 400)
  assert.ok(JSON.stringify(bSecond).length <= 400)
  // usage 行：4 条、两条会话短哈希各自 2 行 [first, reuse]
  const rows = readUsage(dataDir, 30)
  assert.equal(rows.length, 4)
  assert.equal(new Set(rows.map((row) => row.session)).size, 2, '两会话的 session 短哈希必须不同')
  for (const [sessionId, expected] of [['r-conc-A', ['first', 'reuse']], ['r-conc-B', ['first', 'reuse']]]) {
    const own = rows.filter((row) => row.session === sessionHashOf(sessionId))
    assert.deepEqual(own.map((row) => row.reused), expected, `${sessionId} 的记账必须独立`)
    assert.ok(own.every((row) => row.catalogSize === 1), `${sessionId} 的目录记数应各为 1`)
    assert.ok(own.every((row) => row.bodyHash === bodyHashOf(skill.body)))
  }
  // 注册表两桶独立：各 1 条、giveCount 各 1（复用不叠 giveCount）
  assert.equal(skillSessionRegistry.size, 2)
  const stateA = skillSessionOf('r-conc-A')
  const stateB = skillSessionOf('r-conc-B')
  assert.notEqual(stateA.skills, stateB.skills)
  assert.equal(stateA.skills.get(made.slug).giveCount, 1)
  assert.equal(stateB.skills.get(made.slug).giveCount, 1)
  assert.equal(stateA.skills.get(made.slug).reuses, 1)
  assert.equal(stateB.skills.get(made.slug).reuses, 1)
})

/* -------------------------------------------------------------------------- */
/* 8 maxGiven=0/1                                                             */
/* -------------------------------------------------------------------------- */
await check('8 maxGiven=0/1 边界：0 按默认 5、1 只留最近一条，均不抛', () => {
  resetSkillSessions()
  // 0 / 负数 / 非数字 / null / undefined → 退回默认 5（positiveInt 口径），不抛
  for (const value of [0, -3, 'abc', NaN, null, undefined]) {
    const label = `maxGiven=${String(value)}`
    const state = noThrow(label, () => skillSessionOf(`r-max-${String(value)}`, { maxGiven: value }))
    assert.equal(state.maxGiven, 5, `${label} 应按默认 5，不能变成 0 条`)
  }
  // maxGiven=0 实测不会把目录压成 0 条
  resetSkillSessions()
  for (let index = 0; index < 6; index += 1) {
    skillGiveDecision({ sessionId: 'r-max-zero', slug: `z-${index}`, body: '## 做法\nx', maxGiven: 0 })
  }
  assert.equal(skillSessionOf('r-max-zero', { maxGiven: 0 }).skills.size, 5)
  // maxGiven=1：只留最近一条（FIFO 淘汰）
  resetSkillSessions()
  for (const slug of ['m-a', 'm-b', 'm-c']) {
    skillGiveDecision({ sessionId: 'r-max-one', slug, body: '## 做法\nx', maxGiven: 1 })
  }
  const one = skillSessionOf('r-max-one', { maxGiven: 1 })
  assert.equal(one.skills.size, 1)
  assert.deepEqual([...one.skills.keys()], ['m-c'])
  // 被淘汰的技能再命中回到 first（不能假装复用）
  const back = skillGiveDecision({ sessionId: 'r-max-one', slug: 'm-a', body: '## 做法\nx', maxGiven: 1, visible: new Set([5]), givenAt: 5 })
  assert.equal(back.state, 'first')
  // 容量 1 时同一技能二次命中：不把自己挤掉 → 复用
  const again = skillGiveDecision({ sessionId: 'r-max-one', slug: 'm-a', body: '## 做法\nx', maxGiven: 1, visible: new Set([5]), givenAt: 5 })
  assert.equal(again.state, 'reuse')
  assert.equal(one.skills.size, 1)
  // 配置边界：0 / 负数按默认，非对象配置不抛
  assert.equal(catalogConfigOf({ catalogMaxSkills: 0 }).maxSkills, 5)
  assert.equal(catalogConfigOf({ catalogMaxSkills: -1 }).maxSkills, 5)
  assert.equal(catalogConfigOf({ catalogMaxSkills: 1 }).maxSkills, 1)
  assert.equal(catalogConfigOf({ catalogMaxSkills: 999 }).maxSkills, 999)
  assert.equal(catalogConfigOf({ catalogDescriptionChars: 0 }).descriptionChars, 300)
  assert.equal(catalogConfigOf(null).enabled, true)
  assert.equal(catalogConfigOf('x').maxSkills, 5)
})

/* -------------------------------------------------------------------------- */
/* 9 skill 参数非字符串 / 空串                                                 */
/* -------------------------------------------------------------------------- */
await check('9 skill 传非字符串/空串：明确报错、绝不静默变成技能取', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r-str' }))
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const exec = hostExec('r-str-s', hostSession(10, [10]))
  // 非字符串的有效值：一律明确 error（no-such-skill），不得静默走普通召回或返回技能正文
  for (const [value, tried] of [
    [123, '123'],
    [true, 'true'],
    [{}, '[object Object]'],
    [['r-str', 'other'], 'r-str,other'],
  ]) {
    const out = noThrow(`skill=${JSON.stringify(value)}`, () => recall.execute({ skill: value }, exec))
    assert.deepEqual(out, { error: 'no-such-skill', tried }, `skill=${JSON.stringify(value)} 必须明确报错`)
    assert.equal(out.mode, undefined)
  }
  // 空串/空白/null/undefined/[]：视为未提供；没有 intent 时明确抛错（不是静默成功）
  for (const value of ['', '   ', null, undefined, []]) {
    assert.throws(
      () => noThrow(`skill=${JSON.stringify(value)} 无 intent`, () => recall.execute({ skill: value }, exec)),
      /需要 intent/,
      `skill=${JSON.stringify(value)} 且无 intent 必须明确报错`,
    )
  }
  // 空串 + intent：按「未提供 skill」处理（String 强转口径），走普通召回；空库时不得凭空给技能
  const emptyDir = newDataDir()
  const emptyRecall = toolByName(buildTools((definition) => definition, { dataDir: emptyDir }), 'engram_recall')
  const evidence = noThrow('skill=空串 + intent', () => emptyRecall.execute({ skill: '', intent: 'zzz 完全没有关联的意图 qqq' }, hostExec('r-str-empty', hostSession(10, [10]))))
  assert.equal(evidence.mode, 'evidence', '空库的普通召回应回到 evidence')
  assert.equal(evidence.give, undefined, '空串不能进三态分支')
  assert.equal(evidence.skill, undefined, '空串不能凭空给技能正文')
  assert.equal(skillSessionRegistry.has('r-str-empty'), false, '空串不应按技能记会话账')
  const emptyRows = readUsage(emptyDir, 20)
  assert.equal(emptyRows.length, 1)
  assert.equal(emptyRows[0].mode, 'evidence')
  assert.equal(emptyRows[0].skill, undefined, '没按技能取就不该有 skill 记账键')
  assert.equal(emptyRows[0].reused, undefined)
  // 任何脏输入都不许抛非 Error
  for (const value of [{}, [], 0, false]) {
    try {
      recall.execute({ skill: value, intent: 'x' })
    } catch (error) {
      assert.ok(error instanceof Error, `skill=${JSON.stringify(value)} 只能抛 Error`)
    }
  }
  // 有效字符串仍正常（对照，避免上面把正常路径也判成错）
  assert.equal(noThrow('正常 skill 字符串', () => recall.execute({ skill: made.slug }, hostExec('r-str-ok', hostSession(10, [10])))).mode, 'skill')
})

/* -------------------------------------------------------------------------- */
/* 10 load:true 且 skill 不存在                                               */
/* -------------------------------------------------------------------------- */
await check('10 load:true 且 skill 不存在：no-such-skill，不退回普通召回', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const exec = hostExec('r-ghost-skill-s', hostSession(10, [10]))
  const out = noThrow('load:true + 不存在', () => recall.execute({ skill: 'r-ghost-skill', load: true }, exec))
  assert.deepEqual(out, { error: 'no-such-skill', tried: 'r-ghost-skill' })
  assert.equal(out.candidates, undefined, '不得静默退回普通召回')
  assert.equal(out.brief, undefined)
  assert.equal(skillSessionRegistry.has('r-ghost-skill-s'), false, '失败不应建会话注册表')
  assert.equal(readUsage(dataDir, 20).length, 0, '失败不应写 usage 行')
  // 带 intent、带 skill: 前缀也一样
  const withIntent = noThrow('load:true + intent', () => recall.execute({ skill: 'skill:r-ghost-skill', intent: '查经验', load: true }, exec))
  assert.equal(withIntent.error, 'no-such-skill')
  assert.equal(withIntent.tried, 'skill:r-ghost-skill')
  // 对照组：技能存在时 load:true 正常给全文
  const made = createSkill(dataDir, draftSkill({ slug: 'r-exists', body: bodyWithAnchors('load 对照正文') }))
  const ok = noThrow('load:true + 存在', () => recall.execute({ skill: made.slug, load: true }, exec))
  assert.equal(ok.mode, 'skill')
  assert.ok(ok.skill.body.includes('load 对照正文'))
})

/* -------------------------------------------------------------------------- */
/* 11 目录消息 id 唯一                                                        */
/* -------------------------------------------------------------------------- */
await check('11 目录消息 id 唯一：两次发布不同 uuid', async () => {
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  const entries = [{ name: 'engram:a', description: '描述' }]
  const first = noThrow('buildCatalogMessage #1', () => buildCatalogMessage({ entries, bodyHashes: ['x'] }))
  const second = noThrow('buildCatalogMessage #2', () => buildCatalogMessage({ entries, bodyHashes: ['x'] }))
  assert.notEqual(first.id, second.id, '同一内容两次构建也必须是不同 uuid')
  for (const message of [first, second]) {
    assert.match(message.id, uuidV4, '目录消息 id 必须是 uuid v4')
    assert.equal(message.role, 'user')
    assert.equal(message.source.kind, SESSION_CATALOG_KIND)
    assert.equal(message.source.form, 'catalog')
  }
  // 走 hook 的两次真实发布（首发 + 遮罩后补发）也必须不同 id
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r-id' }))
  const session = fakeSession(10)
  skillGiveDecision({ sessionId: 'r-id-s', session, slug: made.slug, body: readSkillBySlug(dataDir, made.slug).body, visible: new Set([]) })
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const publishFirst = await mustNotThrow('首发目录', () => hook.listener(preStep('r-id-s', session), () => ({ messages: [] })))
  assert.equal(publishFirst.messages.length, 1)
  const firstId = publishFirst.messages[0].id
  assert.match(firstId, uuidV4)
  session.appendCatalog(10, publishFirst.messages[0])
  session.hide(10)
  const publishSecond = await mustNotThrow('遮罩后补发目录', () => hook.listener(preStep('r-id-s', session), () => ({ messages: [] })))
  assert.equal(publishSecond.messages.length, 1)
  assert.equal(publishSecond.messages[0].source.update, true)
  assert.match(publishSecond.messages[0].id, uuidV4)
  assert.notEqual(publishSecond.messages[0].id, firstId, '两次发布必须不同 uuid')
})

/* -------------------------------------------------------------------------- */
/* 12 大量会话淘汰                                                            */
/* -------------------------------------------------------------------------- */
await check('12 大量会话（>128）注册表淘汰不泄漏：容量封顶、最旧淘汰、最近会话保留', () => {
  resetSkillSessions()
  const total = 200
  for (let index = 0; index < total; index += 1) {
    noThrow(`创建会话 r-sweep-${index}`, () => skillSessionOf(`r-sweep-${index}`))
  }
  assert.equal(skillSessionRegistry.size, 128, '注册表必须封顶 128')
  assert.equal(skillSessionRegistry.has('r-sweep-0'), false, '最旧会话必须被淘汰')
  assert.equal(skillSessionRegistry.has('r-sweep-71'), false)
  assert.equal(skillSessionRegistry.has('r-sweep-72'), true)
  assert.equal(skillSessionRegistry.has('r-sweep-199'), true)
  // 最近会话的记账保留（淘汰只丢最旧，不误伤新会话）
  skillGiveDecision({ sessionId: 'r-sweep-199', slug: 'r-keep', body: '## 做法\nx', maxGiven: 5 })
  for (let index = 0; index < 10; index += 1) skillSessionOf(`r-late-${index}`)
  assert.equal(skillSessionRegistry.size, 128, '继续新建也不得突破上限')
  const kept = skillSessionOf('r-sweep-199')
  assert.ok(kept.skills.has('r-keep'), '最近会话的记账不能被误淘汰')
  // 空 sessionId 不建全局桶（避免所有无会话调用串到一个桶里）
  const sizeBefore = skillSessionRegistry.size
  assert.equal(noThrow('skillSessionOf(空串)', () => skillSessionOf('')), null)
  assert.equal(skillSessionRegistry.size, sizeBefore)
  // 空 sessionId 的判定仍不抛，且按「首给」处理
  const noSession = noThrow('skillGiveDecision(空 sessionId)', () => skillGiveDecision({ sessionId: '', slug: 'x', body: '## 做法\nx' }))
  assert.equal(noSession.state, 'first')
  assert.equal(noSession.reason, 'no-session')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
