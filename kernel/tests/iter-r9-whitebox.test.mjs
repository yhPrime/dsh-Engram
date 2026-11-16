/**
 * 迭代 R9 · 白盒（函数与分支级）：单会话技能目录 V2
 *
 * 本轮取舍（重要）：任务单列出的 7 个「新角度」已在 **R8 白盒 8/8** 逐条覆盖并全绿
 * （R8 测试文件与报告在库），照抄同一批断言再跑一遍不能为「独立第二轮」提供新证据；
 * 按「R2~R7 已覆盖的不重复」纪律，R9 改打 R2~R8 没打过的函数/分支，并把 R8 修复轮
 * 三个缺陷（D1 会话键、D1 givenAt 上界、D2 corrupt 标记）的可观察契约纳入回归：
 * 1. `sessionIdOfAgent`：agent.id 优先、缺失/空串回退 session.id、脏值/异常兜底；hook 与
 *    工具入口同键发布（R8 D1 修复的直接白盒入口；该函数此前 0 处测试引用）。
 * 2. `pathIsLink`：只判「目录自身」是不是链接；dataDir 是 junction 时，其下正常
 *    skills/ 与 skills/<slug> 不得被误判为链接（近期修复的祖先误判；R6 健壮性只验了
 *    「写入要么拒绝要么可读」，未钉祖先不误判）。
 * 3. `skillGiveDecision` 的 reason 阶梯与优先级：first/body-changed/surface-unavailable/
 *    shadowed/load/receipt-disabled 六种原因，及 load=true 强制全文、givenAt 上界
 *    （伪造未来时间戳 + 可见面谎报）不得判复用（R8 D1 回归）。
 * 4. `createSkillCatalogHook` 的 `existingIndex` 分支：decision.messages 里已有一条目录消息时
 *    必须**原位替换**（保序、其余消息引用不变、不追加第二条）；digest 相同则原样放行；
 *    lastCatalogSeq 随发布/命中更新。（此前 0 处测试构造过「决策里已有目录」）。
 * 5. `skillSessionTurnOf`：从日志末尾回扫最近 `turn/start` 的合法 turn；脏 turn 跳过、
 *    遇到空洞 break、eventAt 抛错/会话缺字段回退 fallback；并验证它是复用回执 turn 的来源。
 * 6. `normalizeMeta` 对**已落盘**的 corrupt/metaError 标记的清洗：旧版本写进合法 JSON 的
 *    诊断标记不得让技能永久显示「账本损坏」；健康检查必须干净；后续写回不得再带标记；
 *    真正损坏的 JSON 仍要能诊断（R8 D2 的「旧数据自愈」分支，健壮性轮只验了「损坏后写回」）。
 * 7. `catalogHistoryOf`：最新目录被遮、较老目录仍可见时 `visibleSeq/visibleDigest/publishedSeq`
 *    的分离语义；以及 bodyHashes 混入非字符串时按 `catalogSourceOf` 过滤后再算 digest。
 * 8. `buildReuseReceipt` / `skillGiveDecision` 的锚点来源：复用态沿用注册表里的锚点（非空），
 *    为空/缺失才按正文重算；回执最多 3 条、非数组兜底、不改写输入数组。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由 createSkill 建库。
 * 判据出处：计划书 §3.1（会话键/注册表）、§3.2（目录消息/空清单）、§3.3（可见面反扫）、
 * §3.4（三态与锚点）、§3.5（load 重取）、§4（改动清单/不变量），以及实现注释里已钉死的语义。
 * Run: node kernel/tests/iter-r9-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  META_FILENAME,
  SESSION_CATALOG_KIND,
  applySkillOutcome,
  buildReuseReceipt,
  catalogDigestOf,
  catalogHistoryOf,
  createSkill,
  createSkillCatalogHook,
  listSkills,
  pathIsLink,
  readSkill,
  readSkillBySlug,
  resetSkillSessions,
  sessionIdOfAgent,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
  skillSessionTurnOf,
  skillsRootOf,
  validateAllSkills,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r9-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r9-skill',
  name: 'R9 白盒技能',
  description: 'R9 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r9'],
  derivedFrom: ['ex_r9'],
  procedure: '- 步骤',
  body: '## 做法\n- 步骤\n',
  ...over,
})

/** 建技能并读回落盘后的正文（与 host 读到的 body 同一口径）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  const skill = readSkillBySlug(dataDir, made.slug)
  return { ...made, body: skill === null ? '' : skill.body }
}

/** 连续事件假会话（照真实宿主：目录消息落在当前 seq，随后 seq+1 并进入可见面）。 */
function fakeSession(startSeq = 0) {
  const bySeq = new Map()
  const session = {
    seq: startSeq,
    surface: { nodes: [] },
    eventAt(index) {
      return bySeq.get(index)
    },
    appendCatalog(message) {
      const seq = session.seq
      bySeq.set(seq, { type: 'user/message', seq, data: { source: message.source } })
      session.seq = seq + 1
      if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
      return seq
    },
    appendOther(count = 1, type = 'other') {
      for (let index = 0; index < count; index += 1) {
        const seq = session.seq
        bySeq.set(seq, { type, seq, data: {} })
        session.seq = seq + 1
        if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
      }
    },
    hide(seq) {
      session.surface.nodes = session.surface.nodes.filter((item) => item !== seq)
    },
  }
  return session
}

const isCatalog = (message) => message !== null
  && message !== undefined
  && message.source !== null
  && message.source !== undefined
  && message.source.kind === SESSION_CATALOG_KIND

const catalogsOf = (out) => (out !== null && out !== undefined && Array.isArray(out.messages) ? out.messages : []).filter(isCatalog)

/** 宿主把上一步返回的目录消息落进会话（供下一步反扫判可见性）。 */
const publish = (session, decision) => {
  for (const message of catalogsOf(decision)) session.appendCatalog(message)
}

/** 在假会话里记一次命中（三态由实现决定，测试只用它的返回值与注册表副作用）。 */
const hit = (sessionId, session, slug, body, visible) => skillGiveDecision({ sessionId, session, slug, body, visible })

/* -------------------------------------------------------------------------- */
/* 1. sessionIdOfAgent：agent.id 优先、session.id 回退；hook 与工具入口同键     */
/* -------------------------------------------------------------------------- */

await check('1 sessionIdOfAgent：agent.id 优先、缺失/空串回退 session.id、脏值与 getter 抛错兜底；hook 用同键发布目录（R8 D1 回归）', async () => {
  resetSkillSessions()

  // 纯函数矩阵。
  assert.equal(sessionIdOfAgent(null), '', 'null agent → 空串')
  assert.equal(sessionIdOfAgent(undefined), '', 'undefined agent → 空串')
  assert.equal(sessionIdOfAgent({}), '', '既无 agent.id 也无 session → 空串')
  assert.equal(sessionIdOfAgent({ id: '' }), '', 'agent.id 为空串且无 session → 空串')
  assert.equal(sessionIdOfAgent({ id: 'agent-a' }), 'agent-a', 'agent.id 非空直接用')
  assert.equal(sessionIdOfAgent({ session: { id: 'session-b' } }), 'session-b', '缺 agent.id → 回退 session.id')
  assert.equal(sessionIdOfAgent({ id: '', session: { id: 'session-c' } }), 'session-c', 'agent.id 为空串 → 回退 session.id')
  assert.equal(sessionIdOfAgent({ id: 0, session: { id: 'session-d' } }), 'session-d', 'agent.id 非字符串 → 回退 session.id')
  assert.equal(sessionIdOfAgent({ id: 'agent-e', session: { id: 'session-e' } }), 'agent-e', '两者都有 → agent.id 优先（两条入口同口径）')
  assert.equal(sessionIdOfAgent({ id: 'agent-f', session: null }), 'agent-f', 'session 为 null 不影响 agent.id')

  // 异常兜底：getter 抛错不得冒泡；文档口径是「异常 → 空串」。
  const throwingId = {}
  Object.defineProperty(throwingId, 'id', { get() { throw new Error('boom-id') } })
  throwingId.session = { id: 'session-g' }
  assert.equal(sessionIdOfAgent(throwingId), '', '读 agent.id 抛错 → 空串（内部吞掉，不冒泡）')
  const throwingSession = { id: '' }
  Object.defineProperty(throwingSession, 'session', { get() { throw new Error('boom-session') } })
  assert.equal(sessionIdOfAgent(throwingSession), '', '读 agent.session 抛错 → 空串')
  assert.equal(sessionIdOfAgent({ id: 'agent-h', session: throwingSession }), 'agent-h', 'agent.id 已命中时不访问会抛错的 session getter')

  // 端到端：工具入口把命中记在 session.id 桶；hook 必须用同一个键才发得出目录。
  const dataDir = newDataDir()
  const made = makeSkill(dataDir, { slug: 'r9-key-skill', body: '## 做法\n- 键对齐\n' })
  const session = fakeSession(10)
  session.id = 'r9-key-session-id'
  hit(session.id, session, made.slug, made.body, new Set([]))
  assert.equal(skillSessionOf(session.id).skills.size, 1, '前置：命中记在 session.id 桶')
  assert.equal(skillSessionRegistry.has(''), false, '不得出现空键桶')

  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })
  const first = await hook.listener({ agent: { id: '', session } }, () => ({ messages: [] }))
  const firstCatalogs = catalogsOf(first)
  assert.equal(firstCatalogs.length, 1, '只有 session.id、没有 agent.id 时目录必须发布（R8 D1：静默失效回归）')
  assert.equal(firstCatalogs[0].source.kind, SESSION_CATALOG_KIND)
  assert.deepEqual(firstCatalogs[0].source.entries.map((entry) => entry.name), [`engram:${made.slug}`], '目录条目来自 session.id 桶')
  assert.deepEqual(audits, [], '正常发布不得写降级审计')

  // 优先级反证：命中只记在 agent.id 桶，session.id 桶为空 → hook 用 agent.id 才能发。
  const session2 = fakeSession(20)
  session2.id = 'r9-key-session-empty'
  hit('r9-key-agent-id', session2, made.slug, made.body, new Set([]))
  const second = await hook.listener({ agent: { id: 'r9-key-agent-id', session: session2 } }, () => ({ messages: [] }))
  assert.equal(catalogsOf(second).length, 1, 'agent.id 桶有命中 → 必须发布')
  assert.deepEqual(catalogsOf(second)[0].source.entries.map((entry) => entry.name), [`engram:${made.slug}`])

  // 反证 2：同一 session 上，agent.id 指向空桶、session.id 指向有命中的桶 → 必须用 agent.id（空桶不发布）。
  const session3 = fakeSession(30)
  session3.id = session.id
  const decision = { messages: [{ id: 'keep' }] }
  const third = await hook.listener({ agent: { id: 'r9-key-agent-empty', session: session3 } }, () => decision)
  assert.equal(third, decision, 'agent.id 优先：空桶原样放行，不得回退 session.id 桶')
  assert.equal(catalogsOf(third).length, 0)
})

/* -------------------------------------------------------------------------- */
/* 2. pathIsLink：只判自身；祖先 dataDir 是 junction 不误判子目录               */
/* -------------------------------------------------------------------------- */

await check('2 pathIsLink：junction 自身识别为链接；其下普通 skills/ 与 skills/<slug> 不得被祖先误判；真正的内层 junction 仍识别', async () => {
  resetSkillSessions()
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r9-junction-'))
  const real = path.join(base, 'real-data')
  const link = path.join(base, 'linked-exp')
  fs.mkdirSync(real, { recursive: true })
  // Windows junction：不需要管理员权限，等价于「把 .exp 指到同步目录」的常见配置
  fs.symlinkSync(real, link, 'junction')

  assert.equal(pathIsLink(link), true, 'dataDir 自身是 junction → true')
  const skillsDir = path.join(link, 'skills')
  const skillDir = path.join(skillsDir, 'r9-link-probe')
  fs.mkdirSync(skillDir, { recursive: true })
  assert.equal(pathIsLink(skillsDir), false, 'dataDir 是 junction，但 skills/ 自身不是链接 → false（祖先不参与判定）')
  assert.equal(pathIsLink(skillDir), false, 'skills/<slug> 自身不是链接 → false（修复前会被 realpath 误判）')
  assert.equal(pathIsLink(path.join(skillsDir, 'no-such-dir')), false, '不存在路径 → false（不抛）')

  // 真正的内层 junction 仍必须识别（不能因为改成「只判自身」就漏掉嵌套链接）。
  const innerTarget = path.join(base, 'inner-target')
  fs.mkdirSync(innerTarget, { recursive: true })
  const innerLink = path.join(skillsDir, 'r9-inner-link')
  fs.symlinkSync(innerTarget, innerLink, 'junction')
  assert.equal(pathIsLink(innerLink), true, 'skills/ 里的嵌套 junction 仍必须识别为链接')

  // 经 junction 读技能：readSkill 的 pathIsLink 守卫不得把正常技能判成链接。
  const probeSkillFile = path.join(skillDir, 'SKILL.md')
  fs.writeFileSync(probeSkillFile, '---\nname: junction 探测技能\ndescription: 经 junction 读取\n---\n\n## 做法\n- 经 junction 读回\n')
  const probe = readSkill(skillDir, 'r9-link-probe')
  assert.ok(probe !== null, '祖先 dataDir 是 junction 时，正常技能目录不得被判为链接而读不出')
  assert.equal(probe.name, 'junction 探测技能')
  assert.ok(probe.body.includes('经 junction 读回'))

  // 经 junction 建技能：必须成功且读得回来（修复前会「写入报成功、读回全空」或直接拒绝）。
  const made = createSkill(link, draft({ slug: 'r9-junction-created', body: '## 做法\n- 经 junction 写入\n' }))
  assert.equal(made.action, 'created', '经 junction dataDir 首次写入必须是 created（不得因祖先链接被拒）')
  const back = readSkillBySlug(link, made.slug)
  assert.ok(back !== null, '经 junction 写入的技能必须读得回来')
  assert.ok(back.body.includes('经 junction 写入'), '读回正文必须一致')
  assert.equal(listSkills(link).map((skill) => skill.slug).includes(made.slug), true, '经 junction 写入的技能必须出现在列表里')
  assert.equal(pathIsLink(path.join(skillsRootOf(link), made.slug)), false, '刚建的技能目录自身不是链接')
})

/* -------------------------------------------------------------------------- */
/* 3. skillGiveDecision：reason 阶梯与 load/reuseReceipt 优先级                  */
/* -------------------------------------------------------------------------- */

await check('3 skillGiveDecision：first/body-changed/surface-unavailable/shadowed/load/receipt-disabled 阶梯；load 恒全文；givenAt 上界不得假复用', async () => {
  resetSkillSessions()
  const sessionId = 'r9-reason'
  const slug = 'r9-reason-skill'
  const body = '## 甲\n正文一\n'
  const stateOf = () => skillSessionRegistry.get(sessionId)
  const call = (seq, visible, extra = {}) => skillGiveDecision({
    sessionId,
    session: { seq, eventAt: () => undefined },
    slug,
    body,
    visible,
    ...extra,
  })

  const first = call(10, new Set([10]))
  assert.equal(first.state, 'first')
  assert.equal(first.reason, 'first')
  assert.equal(first.entry.givenAt, 10)
  assert.equal(first.entry.giveCount, 1)

  // 可见面不可用：给过、正文没变，也只能重给全文。
  const noSurface = call(11, null)
  assert.equal(noSurface.state, 'regive')
  assert.equal(noSurface.reason, 'surface-unavailable')
  assert.equal(noSurface.entry.givenAt, 11, '重给必须把 givenAt 写回本次位点')
  assert.equal(noSurface.entry.giveCount, 2)

  // load=true 强制全文，即使旧全文还可见。
  const loaded = call(12, new Set([11]), { load: true })
  assert.equal(loaded.state, 'regive', 'load=true 必须强制全文')
  assert.equal(loaded.reason, 'load')
  assert.equal(loaded.entry.givenAt, 12)
  assert.equal(loaded.entry.giveCount, 3)

  // reuseReceipt=false：排障模式，即使可见也每次全文。
  const noReceipt = call(13, new Set([12]), { reuseReceipt: false })
  assert.equal(noReceipt.state, 'regive')
  assert.equal(noReceipt.reason, 'receipt-disabled')
  assert.equal(noReceipt.entry.givenAt, 13)
  assert.equal(noReceipt.entry.giveCount, 4)

  // 正式复用：三条件都满足才走短回执；复用不改 givenAt/giveCount。
  const reuse = call(13, new Set([13]))
  assert.equal(reuse.state, 'reuse')
  assert.equal(reuse.reason, 'visible')
  assert.equal(reuse.entry.givenAt, 13, '复用不得改写 givenAt')
  assert.equal(reuse.entry.giveCount, 4, '复用不得累加 giveCount')
  assert.equal(reuse.entry.reuses, 1)

  // 优先级 1：load 在 stillVisible 之后、receipt-disabled 之前。
  const loadOverReceipt = call(14, new Set([13]), { load: true, reuseReceipt: false })
  assert.equal(loadOverReceipt.state, 'regive')
  assert.equal(loadOverReceipt.reason, 'load', 'load 优先于 receipt-disabled')
  assert.equal(loadOverReceipt.entry.giveCount, 5)

  // 优先级 2：被遮罩（shadowed）优先于 load——旧的全文看不见了，原因是遮罩不是 load。
  const shadowedWithLoad = call(15, new Set([15]), { load: true })
  assert.equal(shadowedWithLoad.state, 'regive')
  assert.equal(shadowedWithLoad.reason, 'shadowed', '本条目的 givenAt=14 不在可见面 → shadowed（先于 load）')
  assert.equal(shadowedWithLoad.entry.givenAt, 15)
  assert.equal(shadowedWithLoad.entry.giveCount, 6)

  // 优先级 3：surface-unavailable 优先于 load。
  const noSurfaceWithLoad = call(16, null, { load: true })
  assert.equal(noSurfaceWithLoad.reason, 'surface-unavailable')
  assert.equal(noSurfaceWithLoad.entry.giveCount, 7)

  // R8 D1：伪造 givenAt 大于当前 seq（时间戳倒流），即使可见面谎报含 99，也不得判复用。
  stateOf().skills.set(slug, { ...stateOf().skills.get(slug), givenAt: 99 })
  const future = call(17, new Set([99]))
  assert.equal(future.state, 'regive', 'givenAt=99 > seq=17 不得判复用（时间戳倒流）')
  assert.equal(future.reason, 'shadowed')
  assert.equal(future.entry.givenAt, 17, '重给后 givenAt 必须落回当前 seq')
  assert.equal(future.entry.giveCount, 8)

  // 修好后同条件恢复复用。
  const repaired = call(17, new Set([17]))
  assert.equal(repaired.state, 'reuse')
  assert.equal(repaired.reason, 'visible')
  assert.equal(repaired.entry.givenAt, 17)
  assert.equal(repaired.entry.giveCount, 8, '复用不累加 giveCount')
  assert.equal(repaired.entry.reuses, 2)

  // 优先级 4：正文变了优先于一切（先判哈希，避免拿旧锚点对照新正文）。
  const changed = call(18, null, { load: true, body: '## 乙\n正文二\n' })
  assert.equal(changed.state, 'regive')
  assert.equal(changed.reason, 'body-changed')
  assert.equal(changed.entry.giveCount, 9)
})

/* -------------------------------------------------------------------------- */
/* 4. hook：decision 里已有目录消息 → 原位替换；digest 相同原样放行             */
/* -------------------------------------------------------------------------- */

await check('4 createSkillCatalogHook：决策里已有目录消息时原位替换（保序、其余消息引用不变、不追加第二条）；digest 相同原样放行；lastCatalogSeq 同步', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = makeSkill(dataDir)
  const session = fakeSession(10)
  const sessionId = 'r9-inplace'
  hit(sessionId, session, made.slug, made.body, new Set([]))
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: () => {} })

  // 首发：决策里没有目录消息 → 追加一条。
  const first = await hook.listener({ agent: { id: sessionId, session } }, () => ({ messages: [] }))
  const firstCatalogs = catalogsOf(first)
  assert.equal(firstCatalogs.length, 1)
  const firstCatalog = firstCatalogs[0]
  assert.equal(skillSessionOf(sessionId).lastCatalogSeq, 10, '首发把 lastCatalogSeq 记在发布位点')
  session.appendCatalog(firstCatalog) // seq 10 → 11

  // 遮罩后，决策里已带「上一条目录」：必须原位替换，不能追加第二条。
  session.hide(10)
  const keep1 = { id: 'keep-1' }
  const keep2 = { id: 'keep-2' }
  const decision = { messages: [keep1, firstCatalog, keep2] }
  const replaced = await hook.listener({ agent: { id: sessionId, session } }, () => decision)
  assert.notEqual(replaced, decision, '需要补发时必须返回新的 decision')
  assert.equal(replaced.messages.length, 3, '原位替换不得改变消息条数')
  assert.equal(replaced.messages[0], keep1, '前一条非目录消息必须原引用保留')
  assert.equal(replaced.messages[2], keep2, '后一条非目录消息必须原引用保留')
  assert.equal(replaced.messages[1].source.kind, SESSION_CATALOG_KIND)
  assert.equal(replaced.messages[1].source.update, true, '替换目录必须带 update:true')
  assert.notEqual(replaced.messages[1].id, firstCatalog.id, '原位替换必须是新的目录消息')
  assert.equal(replaced.messages[1].source.entries.length, 1)
  assert.equal(catalogsOf(replaced).length, 1, '结果里只能有一条目录消息（不得追加重复）')
  assert.equal(firstCatalog.source.update, undefined, '旧目录消息不得被原地改写')
  assert.equal(skillSessionOf(sessionId).lastCatalogSeq, 11, '替换发布后 lastCatalogSeq 跟到当前位点')
  session.appendCatalog(replaced.messages[1]) // seq 11 → 12

  // 新目录已可见且 digest 相同：即使决策里带着一条目录消息，也必须原样放行。
  const decision2 = { messages: [keep1, replaced.messages[1], keep2] }
  const noop = await hook.listener({ agent: { id: sessionId, session } }, () => decision2)
  assert.equal(noop, decision2, 'digest 相同必须原样返回（不得重建目录消息）')
  assert.equal(noop.messages[1], replaced.messages[1], '已有目录消息引用不得被替换')
  assert.equal(skillSessionOf(sessionId).lastCatalogSeq, 11, '无补发时 lastCatalogSeq 记可见目录的 seq')
})

/* -------------------------------------------------------------------------- */
/* 5. skillSessionTurnOf：回扫 turn/start，是复用回执 turn 的来源                */
/* -------------------------------------------------------------------------- */

await check('5 skillSessionTurnOf：取最近一条合法 turn/start；脏 turn 跳过、空洞 break、抛错/缺字段回退 fallback；并驱动 entry.turn', async () => {
  resetSkillSessions()

  // 最近一条合法 turn=3；末尾两条 turn/start 的值非法（0 与字符串）必须跳过。
  const events = new Map([
    [1, { type: 'turn/start', data: { turn: 1 } }],
    [3, { type: 'turn/start', data: { turn: 3 } }],
    [4, { type: 'turn/start', data: { turn: 0 } }],
    [5, { type: 'turn/start', data: { turn: '3' } }],
  ])
  const session = { seq: 6, eventAt: (index) => events.get(index) }
  assert.equal(skillSessionTurnOf(session, 0), 3, '跳过 0/字符串等非法 turn，返回最近合法值')

  // 最近合法值优先于更老的合法值（事件表连续，避免空洞提前 break）。
  const older = new Map()
  for (let index = 0; index < 6; index += 1) older.set(index, { type: 'other', data: {} })
  older.set(1, { type: 'turn/start', data: { turn: 2 } })
  older.set(4, { type: 'turn/start', data: { turn: 5 } })
  assert.equal(skillSessionTurnOf({ seq: 6, eventAt: (index) => older.get(index) }, 0), 5, '最近的一条优先')

  // 回扫遇到空洞（undefined）即停，不得越过空洞去拿更老的 turn。
  const gap = new Map([[1, { type: 'turn/start', data: { turn: 1 } }], [2, undefined]])
  assert.equal(skillSessionTurnOf({ seq: 4, eventAt: (index) => gap.get(index) }, 9), 9, '事件空洞 → fallback（不越过空洞）')

  // 没有任何 turn/start → fallback（默认 0，自定义值原样返回）。
  assert.equal(skillSessionTurnOf({ seq: 3, eventAt: () => ({ type: 'other', data: {} }) }, 0), 0)
  assert.equal(skillSessionTurnOf({ seq: 3, eventAt: () => undefined }, 7), 7)

  // 异常/缺字段 → fallback，不冒泡。
  assert.equal(skillSessionTurnOf({ seq: 4, eventAt: () => { throw new Error('boom') } }, 5), 5, 'eventAt 抛错 → fallback')
  assert.equal(skillSessionTurnOf(null, 5), 5)
  assert.equal(skillSessionTurnOf({ seq: 1.5, eventAt: () => undefined }, 6), 6, 'seq 非安全整数 → fallback')
  assert.equal(skillSessionTurnOf({ seq: 3 }, 8), 8, '缺 eventAt → fallback')

  // 集成：entry.turn 优先用宿主 turn，没有 turn/start 时退回会话内递增计数。
  const withTurn = { seq: 10, eventAt: (index) => (index === 9 ? { type: 'turn/start', data: { turn: 4 } } : undefined) }
  const hostTurn = skillGiveDecision({ sessionId: 'r9-turn-host', session: withTurn, slug: 'r9-turn-skill', body: '## 甲\n一\n', visible: null })
  assert.equal(hostTurn.entry.turn, 4, 'entry.turn 必须取宿主最近 turn/start')
  const noTurn = { seq: 5, eventAt: () => undefined }
  const byCounter1 = skillGiveDecision({ sessionId: 'r9-turn-counter', session: noTurn, slug: 'r9-turn-skill', body: '## 甲\n一\n', visible: null })
  const byCounter2 = skillGiveDecision({ sessionId: 'r9-turn-counter', session: noTurn, slug: 'r9-turn-skill', body: '## 甲\n一\n', visible: null })
  assert.equal(byCounter1.entry.turn, 1, '无 turn/start 时用 turnCounter 从 1 开始')
  assert.equal(byCounter2.entry.turn, 2, '每次重给递增会话内计数')
})

/* -------------------------------------------------------------------------- */
/* 6. 已落盘的 corrupt/metaError 标记：不得让技能永久「账本损坏」               */
/* -------------------------------------------------------------------------- */

await check('6 normalizeMeta：旧版本写进合法 skill.json 的 corrupt/metaError 必须被忽略并清洗；健康检查干净；真正损坏的 JSON 仍能诊断（R8 D2 自愈分支）', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = makeSkill(dataDir, { slug: 'r9-legacy-flags', body: '## 做法\n- 旧标记\n' })
  const metaFile = path.join(skillsRootOf(dataDir), made.slug, META_FILENAME)
  const legacy = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
  legacy.corrupt = true
  legacy.metaError = '技能账本损坏：skill.json（旧版本写进磁盘的标记）'
  legacy.confidence = { uses: 5, helped: 3, hurt: 2, lastUsedAt: null }
  fs.writeFileSync(metaFile, `${JSON.stringify(legacy, null, 2)}\n`)

  // 读路径：合法 JSON 就是健康账本；诊断标记是「本次读取」的产物，不是账本字段。
  const read = readSkillBySlug(dataDir, made.slug)
  assert.ok(read !== null)
  assert.equal(read.meta.corrupt, undefined, '合法 JSON 里遗留的 corrupt=true 不得被当成这次读到的事实')
  assert.equal(read.meta.metaError, undefined, '遗留的 metaError 同样不得透出')
  assert.deepEqual(validateAllSkills(dataDir), [], '旧标记不得让健康检查永久报警（否则修好也一直显示账本损坏）')
  assert.deepEqual(
    { uses: read.meta.confidence.uses, helped: read.meta.confidence.helped, hurt: read.meta.confidence.hurt },
    { uses: 5, helped: 3, hurt: 2 },
    '遗留标记不得破坏计数',
  )

  // 写路径：任何引擎写回都不得把旧标记重新带回磁盘。
  const outcome = applySkillOutcome(dataDir, made.slug, 'helped')
  assert.equal(outcome.action, 'feedback')
  const afterWrite = JSON.parse(fs.readFileSync(metaFile, 'utf8'))
  assert.equal('corrupt' in afterWrite, false, '写回后的 skill.json 不得含 corrupt 键')
  assert.equal('metaError' in afterWrite, false, '写回后的 skill.json 不得含 metaError 键')
  assert.deepEqual(
    { uses: afterWrite.confidence.uses, helped: afterWrite.confidence.helped, hurt: afterWrite.confidence.hurt },
    { uses: 6, helped: 4, hurt: 2 },
    '写回只按真实反馈累加，不被旧标记干扰',
  )
  assert.deepEqual(validateAllSkills(dataDir), [], '写回后健康检查必须干净')

  // 对照：真正损坏的 JSON 仍必须打诊断标记、仍进健康检查（清洗不得把诊断能力也削掉）。
  const broken = makeSkill(dataDir, { slug: 'r9-truly-broken', body: '## 做法\n- 真损坏\n' })
  const brokenMeta = path.join(skillsRootOf(dataDir), broken.slug, META_FILENAME)
  fs.writeFileSync(brokenMeta, '{ "confidence": { "uses": 1, ', 'utf8')
  const brokenRead = readSkillBySlug(dataDir, broken.slug)
  assert.equal(brokenRead.meta.corrupt, true, '真正解析不了的 JSON 仍要标 corrupt')
  assert.equal(typeof brokenRead.meta.metaError, 'string', '仍要给出可读诊断')
  assert.deepEqual(
    validateAllSkills(dataDir).map((item) => item.slug),
    [broken.slug],
    '真正损坏的技能仍必须进健康检查（且只有它）',
  )
})

/* -------------------------------------------------------------------------- */
/* 7. catalogHistoryOf：最新被遮、较老仍可见；bodyHashes 过滤                    */
/* -------------------------------------------------------------------------- */

await check('7 catalogHistoryOf：publishedSeq 指向最新合法目录（即使被遮）、visibleSeq/visibleDigest 指向最新可见目录；bodyHashes 非字符串过滤后再算 digest', () => {
  resetSkillSessions()

  // 连续事件表（反扫遇到 undefined 会 break，所以不能留洞）。
  const events = new Map()
  for (let index = 0; index < 12; index += 1) events.set(index, { type: 'other', seq: index, data: {} })
  const putCatalog = (seq, entries, bodyHashes) => {
    events.set(seq, {
      type: 'user/message',
      seq,
      data: { source: { kind: SESSION_CATALOG_KIND, form: 'catalog', entries, bodyHashes } },
    })
  }
  const entriesA = [{ name: 'engram:r9-a', description: '目录 A' }]
  const entriesB = [{ name: 'engram:r9-b', description: '目录 B' }]
  putCatalog(5, entriesA, ['aaaaaaaaaaaaaaaa'])
  putCatalog(9, entriesB, ['bbbbbbbbbbbbbbbb'])

  const session = { seq: 12, surface: { nodes: [5] }, eventAt: (index) => events.get(index) }
  const newestShadowed = catalogHistoryOf(session, null)
  assert.equal(newestShadowed.available, true)
  assert.equal(newestShadowed.published, true)
  assert.equal(newestShadowed.visibleSeq, 5, '可见的是较老的目录 A（5）')
  assert.equal(newestShadowed.publishedSeq, 9, 'publishedSeq 记最新一条合法目录（B，即使被遮）')
  assert.deepEqual(newestShadowed.entries, entriesA, '返回的是可见目录 A 的内容')
  assert.equal(
    newestShadowed.visibleDigest,
    catalogDigestOf({ entries: entriesA, bodyHashes: ['aaaaaaaaaaaaaaaa'] }),
    'visibleDigest 必须由可见目录 A 重算',
  )

  // 用 lastCatalogSeq=9 限界：窗内只剩被遮的 B，A 在窗外 → 判「当前目录不可见」，触发整份替换。
  const bounded = catalogHistoryOf(session, { lastCatalogSeq: 9 })
  assert.equal(bounded.published, true, '窗内仍有发布记录 B')
  assert.equal(bounded.visibleSeq, null)
  assert.equal(bounded.visibleDigest, undefined)
  assert.equal(bounded.publishedSeq, 9)

  // 全部目录都被遮罩：published 仍为 true（日志里有发布记录），visible 为 null。
  const allShadowed = catalogHistoryOf({ ...session, surface: { nodes: [] } }, null)
  assert.equal(allShadowed.published, true)
  assert.equal(allShadowed.visibleSeq, null)
  assert.equal(allShadowed.visibleDigest, undefined)
  assert.equal(allShadowed.publishedSeq, 9)

  // bodyHashes 混入非字符串：catalogSourceOf 只保留 string，digest 按过滤后的序列算。
  putCatalog(7, entriesA, ['aaaaaaaaaaaaaaaa', 42, null, 'bbbbbbbbbbbbbbbb'])
  const filtered = catalogHistoryOf({ ...session, surface: { nodes: [7] } }, null)
  assert.equal(filtered.visibleSeq, 7)
  assert.deepEqual(filtered.entries, entriesA, 'entries 仍按原样读回')
  assert.deepEqual(filtered.bodyHashes, ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'], '非字符串 bodyHash 必须被过滤（不崩、不参与 digest）')
  assert.equal(
    filtered.visibleDigest,
    catalogDigestOf({ entries: entriesA, bodyHashes: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb'] }),
    'digest 必须与过滤后的 bodyHashes 一致',
  )

  // 一条目录都没有：published=false、publishedSeq=null。
  const none = catalogHistoryOf({ seq: 12, surface: { nodes: [] }, eventAt: (index) => ({ type: 'other', seq: index, data: {} }) }, null)
  assert.equal(none.published, false)
  assert.equal(none.publishedSeq, null)
})

/* -------------------------------------------------------------------------- */
/* 8. 锚点来源：复用沿用注册表锚点；回执最多 3 条、非数组兜底、不改写输入       */
/* -------------------------------------------------------------------------- */

await check('8 锚点：复用态沿用注册表锚点（非空），为空/缺失才按正文重算；buildReuseReceipt 最多 3 条、非数组兜底、不改写输入数组', () => {
  resetSkillSessions()
  const sessionId = 'r9-anchors'
  const slug = 'r9-anchors-skill'
  const body = '## 甲\n一\n## 乙\n二\n## 丙\n三\n## 丁\n四\n'
  const give = (seq, visible) => skillGiveDecision({
    sessionId,
    session: { seq, eventAt: () => undefined },
    slug,
    body,
    visible,
  })

  const first = give(10, new Set([10]))
  assert.equal(first.state, 'first')
  assert.deepEqual(first.anchors, ['## 甲', '## 乙', '## 丙'], '锚点默认取正文前 3 个二级标题')
  assert.deepEqual(first.entry.anchors, ['## 甲', '## 乙', '## 丙'], '注册表条目存同一份锚点')

  // 复用：沿用注册表里的锚点（它们对应「已给过的那一版正文」），不重新抽。
  const state = skillSessionOf(sessionId)
  state.skills.get(slug).anchors = ['## 旧一', '## 旧二']
  const reuseWithStored = give(10, new Set([10]))
  assert.equal(reuseWithStored.state, 'reuse')
  assert.deepEqual(reuseWithStored.anchors, ['## 旧一', '## 旧二'], '复用必须沿用注册表锚点')

  // 注册表锚点为空 / 字段缺失：回退到按当前正文重算（保证回执仍有对照物）。
  state.skills.get(slug).anchors = []
  const reuseEmpty = give(10, new Set([10]))
  assert.equal(reuseEmpty.state, 'reuse')
  assert.deepEqual(reuseEmpty.anchors, skillAnchorsOf(body), '锚点为空 → 按正文重算')
  delete state.skills.get(slug).anchors
  const reuseMissing = give(10, new Set([10]))
  assert.deepEqual(reuseMissing.anchors, skillAnchorsOf(body), '锚点字段缺失 → 按正文重算')

  // 回执：条目最多 3 条（注册表/伪造输入更多也只取前 3），且不改写输入数组。
  const fiveAnchors = ['## 一', '## 二', '## 三', '## 四', '## 五']
  const anchorsSnapshot = fiveAnchors.slice()
  const receipt = buildReuseReceipt({
    slug: 'r9-anchors-receipt',
    entry: { turn: 2, chars: 100, giveCount: 1, anchors: fiveAnchors },
    skillFile: '',
  })
  assert.equal(receipt.anchors.length, 3, '复用回执最多 3 条锚点')
  assert.deepEqual(receipt.anchors, ['## 一', '## 二', '## 三'], '取前 3 条')
  assert.deepEqual(fiveAnchors, anchorsSnapshot, 'buildReuseReceipt 不得改写输入 anchors 数组')
  assert.equal(fiveAnchors.length, 5)

  // 非数组/缺失锚点：兜底空数组，不抛。
  assert.deepEqual(buildReuseReceipt({ slug: 'r9-anchors-receipt', entry: { anchors: 'not-array' }, skillFile: '' }).anchors, [], 'anchors 非数组 → 空数组兜底')
  assert.deepEqual(buildReuseReceipt({ slug: 'r9-anchors-receipt', entry: {}, skillFile: '' }).anchors, [], '缺 anchors → 空数组兜底')
  assert.ok(JSON.stringify(receipt).length <= 400, '回执必须 ≤400 字')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
