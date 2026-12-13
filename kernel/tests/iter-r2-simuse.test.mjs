/**
 * 迭代 R2 · 模拟真实使用（2026-11-16）
 *
 * 第 2 轮「模拟真实使用」按计划书 §3/§4/§5 的新角度演五段真实剧本（避开 iter-simuse.test.mjs 的 5 条）：
 * 1) 20 轮长会话：3 个技能交替命中 → 目录条目 ≤ 5、回执锚点仍等于正文二级标题、压缩后能再重取；
 * 2) 连续两次压缩：第一次遮罩首条目录、第二次遮罩补发出来的新目录 → 两次都要整份补发；
 * 3) 技能从库里删掉 → 目录剔除该条并整份重发，engram_recall({skill}) 明确 no-such-skill；
 * 4) 目录消息仍在可见面但 entries 被改坏（null）→ 下一步自愈重发、之后不再反复；
 * 5) 两会话交替命中不同技能 → 各自计数、目录、注册表互不影响；
 * 6) 复用命中只做 LRU 移位 → 下一步不得重发整份目录（§3.4 节流口径）。
 *
 * 判据全部照计划书：
 * - §3.3 补发判定：判「在不在」用 `surface.nodes`（不是日志存在性），补发是整份替换（update:true）；
 * - §3.4 三态：首给全文 / 复用 ≤400 字短回执（3 条锚点）/ 重给全文；
 * - §3.5 `engram_recall({skill, load:true})` 重取、找不到就 `no-such-skill`；
 * - §3.2 目录条目只有 `name` + 截断描述、`engram:` 前缀、不带正文/绝对路径；
 * - §5 `catalogMaxSkills` 默认 5。
 *
 * 会话是手搓的：`seq` 单调递增、每个 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里还在，对应宿主 `shadowedSeqs`）。
 *
 * Run: node kernel/tests/iter-r2-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  catalogHistoryOf,
  createSkill,
  createSkillCatalogHook,
  forgetSkill,
  readSkill,
  resetSkillSessions,
  sessionHashOf,
  skillAnchorsOf,
  skillSessionOf,
  skillsRootOf,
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

const TEMP_DIRS = []
const newDataDir = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-sim-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/** 五段剧本用的技能：marker 独一份（用来判正文有没有泄漏进目录），三条二级标题就是锚点。 */
const SPECS = {
  A: { slug: 'r2-live-ps1', name: '长会话 PowerShell 写入', description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号', triggers: ['ps1', 'r2'], marker: 'R2PS1DETAIL8F1A', anchors: ['## 步骤', '## 避坑', '## 验收'] },
  B: { slug: 'r2-live-ppt', name: '长会话研学课 PPT', description: '做研学课 PPT 先定主题色再排版，标题字号压一档', triggers: ['ppt', 'r2'], marker: 'R2PPTDETAIL3C7B', anchors: ['## 排版顺序', '## 字号', '## 交付'] },
  C: { slug: 'r2-live-xlsx', name: '长会话 Excel 清洗', description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数', triggers: ['xlsx', 'r2'], marker: 'R2XLSXDETAIL5E2C', anchors: ['## 清洗顺序', '## 合并单元格', '## 校验'] },
}

/** 正文 > 400 字、恰好三条二级标题（复用回执要能给出 3 条锚点）。 */
const makeBody = (spec) => {
  const [first, second, third] = spec.anchors
  return [
    '# 何时用',
    `遇到 ${spec.marker} 场景时按本技能做。`,
    '',
    first,
    `- 先读 ${spec.marker} 的正文再动手`,
    `- 细节原文：${'细'.repeat(400)}-${spec.marker}`,
    '',
    second,
    `- 别拿清单猜 ${spec.marker} 的步骤`,
    '',
    third,
    `- 做完按 ${spec.marker} 验收`,
    '',
  ].join('\n')
}

const makeSkill = (dataDir, spec) => createSkill(dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r2_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
})

const bodyOf = (dataDir, slug) => readSkill(path.join(skillsRootOf(dataDir), slug)).body

const CATALOG_ENTRY_KEYS = ['description', 'name']
const entryNames = (message) => message.source.entries.map((entry) => entry.name)

/** 目录消息的通用形状断言（§3.2，另加「条目 ≤ catalogMaxSkills 默认 5」）。 */
function assertCatalogMessage(message, dataDir, options = {}) {
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(message.source.form, 'catalog')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 8, '目录消息要有 id')
  if (options.update === true) assert.equal(message.source.update, true, '替换目录必须带 update:true')
  if (options.update === false) assert.equal(message.source.update, undefined, '首发不写 update')
  assert.ok(Array.isArray(message.source.entries), '条目必须是数组')
  assert.ok(message.source.entries.length <= 5, `条目数不得超过 catalogMaxSkills（5），实际 ${message.source.entries.length}`)
  for (const entry of message.source.entries) {
    assert.deepEqual(Object.keys(entry).sort(), CATALOG_ENTRY_KEYS, '条目只有 name + description')
    assert.ok(entry.name.startsWith('engram:'), '条目名带 engram: 前缀')
    assert.ok(entry.description.length <= 300, '描述截断到 300 字')
  }
  const text = message.content[0].text
  assert.ok(text.includes('<system-reminder>') && text.includes('</system-reminder>'), '目录要有 system-reminder 包裹')
  assert.ok(!text.includes(dataDir), '目录不得含绝对路径')
  for (const marker of options.markers || []) assert.ok(!text.includes(marker), `目录不得含正文细节 ${marker}`)
  return text
}

/** 真实 engram_recall 工具（同一临时库），供各段剧本调用。 */
const makeRecall = (dataDir, config = {}) => {
  const tools = buildTools((definition) => definition, { dataDir, ...config })
  const tool = tools.find((item) => item.name === 'engram_recall')
  assert.ok(tool, 'engram_recall 工具必须存在')
  return tool
}

/**
 * 一段伪造会话 + 真实的 pre-step 钩子 + 真实的 engram_recall 调用。
 * 不在这里 reset 注册表：第 5 段要两条会话共用同一个进程注册表。
 */
function makeStage({ sessionId, dataDir, recall, config = {} }) {
  const events = []
  const session = {
    seq: 0,
    surface: { nodes: [] },
    header: { cwd: '' },
    eventAt(index) {
      return events[index]
    },
  }
  const append = (event) => {
    const seq = session.seq
    events[seq] = { seq, ...event }
    session.seq = seq + 1
    if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
    return events[seq]
  }
  const hook = createSkillCatalogHook({
    config: { skillCatalog: true, ...config },
    dataDirOf: () => dataDir,
    audit: () => {},
  })
  const published = []
  const resultSeqs = []
  const committed = new Set()
  const stage = {
    sessionId,
    session,
    events,
    dataDir,
    recall,
    hook,
    published,
    resultSeqs,
    /** 进第 n 回合：落 turn/start 与一条用户消息。 */
    turn(number) {
      append({ type: 'turn/start', data: { turn: number } })
      append({ type: 'user/message', data: { source: { kind: 'user' }, content: [] } })
    },
    /** 跑 agent/pre-step；宿主把新追加的目录消息落进日志（seq = 当时 session.seq）。 */
    async preStep() {
      const decision = { messages: [{ id: `keep-${session.seq}` }] }
      const out = await hook.listener({ agent: { id: sessionId, session } }, () => decision)
      const before = published.length
      for (const message of Array.isArray(out && out.messages) ? out.messages : []) {
        if (message === null || message === undefined || message.source === undefined || message.source === null) continue
        if (message.source.kind !== SESSION_CATALOG_KIND) continue
        if (committed.has(message.id)) continue
        committed.add(message.id)
        append({ type: 'user/message', data: { source: message.source, role: message.role } })
        published.push({ message, seq: session.seq - 1 })
      }
      return { decision, out, added: published.length - before }
    },
    /** 调 engram_recall；工具结果落进日志（即三态判定里的 givenAt 位置）。 */
    call(args) {
      const out = recall.execute(args, { agent: { id: sessionId, session } })
      resultSeqs.push(session.seq)
      append({ type: 'tool/result', data: { tool: 'engram_recall', value: out } })
      return out
    },
    /** 模拟压缩：把 seq 从可见面移走，日志里仍留着（宿主 shadowedSeqs 语义）。 */
    hide(seqs) {
      const hidden = new Set(seqs)
      session.surface.nodes = session.surface.nodes.filter((seq) => !hidden.has(seq))
    },
    catalogEvents() {
      return events.filter((event) => event !== undefined && event !== null
        && event.type === 'user/message'
        && event.data !== undefined && event.data !== null
        && event.data.source !== undefined && event.data.source !== null
        && event.data.source.kind === SESSION_CATALOG_KIND)
    },
  }
  return stage
}

/* 剧本 1：20 轮长会话（3 个技能交替） */
await check('活1：20 轮三技能交替长会话 → 目录条目 ≤5、锚点仍来自正文、压缩后能再重取', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const specs = [SPECS.A, SPECS.B, SPECS.C]
  for (const spec of specs) makeSkill(dataDir, spec)
  const recall = makeRecall(dataDir)
  const stage = makeStage({ sessionId: 'r2-live-long', dataDir, recall })

  const outcomes = []
  const bResultSeqs = []
  let lastOut = null
  let lastSpec = null
  for (let round = 1; round <= 20; round += 1) {
    const spec = specs[(round - 1) % specs.length]
    stage.turn(round)
    await stage.preStep()
    const out = stage.call({ skill: spec.slug })
    outcomes.push(out.mode === 'skill-reuse' ? 'reuse' : out.give.state)
    if (spec === SPECS.B) bResultSeqs.push(stage.resultSeqs[stage.resultSeqs.length - 1])
    lastOut = out
    lastSpec = spec
  }
  assert.equal(outcomes.length, 20, '必须真的跑满 20 轮')
  assert.equal(outcomes.filter((item) => item === 'first').length, 3, '三条技能各自只在首次命中给全文')
  assert.equal(outcomes.filter((item) => item === 'reuse').length, 17, '其余 17 轮都走复用短回执')
  assert.equal(lastSpec, SPECS.B, '前置：第 20 轮落在技能 B 上')

  // 末轮复用回执：≤400 字，锚点是正文二级标题原文（不是从清单猜的）
  const lastBody = bodyOf(dataDir, SPECS.B.slug)
  assert.equal(lastOut.mode, 'skill-reuse')
  assert.ok(JSON.stringify(lastOut).length <= 400, `复用回执必须 ≤400 字，实际 ${JSON.stringify(lastOut).length}`)
  assert.deepEqual(lastOut.anchors, SPECS.B.anchors, '回执必须给本技能的 3 条锚点')
  assert.deepEqual(lastOut.anchors, skillAnchorsOf(lastBody), '锚点必须等于正文二级标题原文')
  assert.ok(lastOut.anchors.every((anchor) => lastBody.includes(anchor)), '锚点要能在正文里对上')
  assert.equal(lastOut.reused.chars, lastBody.length, '回执记的体量是全文长度')

  // 目录：20 轮后条目 ≤5（实际 3 条），只有 name+description、无正文/绝对路径
  assert.equal(skillSessionOf('r2-live-long').skills.size, 3, '注册表里正好三条')
  console.log(`  [诊断] 20 轮长会话目录条数 = ${stage.published.length}（集合变化 3 次）`)
  for (const item of stage.published) assertCatalogMessage(item.message, dataDir, { markers: specs.map((spec) => spec.marker) })
  const finalCatalog = stage.published[stage.published.length - 1].message
  assert.deepEqual(entryNames(finalCatalog).sort(), specs.map((spec) => `engram:${spec.slug}`).sort())
  assert.ok(entryNames(finalCatalog).length <= 5, '长会话后目录条目必须 ≤5')

  // usage：20 条，session 短哈希一致、bodyHash 按技能对得上、复用行 ≤400 字口径
  const rows = readUsage(dataDir, 100)
  assert.equal(rows.length, 20)
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r2-live-long'))
    assert.ok(row.catalogSize <= 5, `catalogSize 不得超过 5，实际 ${row.catalogSize}`)
    if (row.reused === 'reuse') assert.ok(row.chars <= 400, '复用那条的体量是短回执口径')
  }
  assert.deepEqual(rows.map((row) => row.skill), Array.from({ length: 20 }, (unused, index) => specs[index % 3].slug))
  assert.equal(rows.filter((row) => row.reused === 'reuse').length, 17)

  // 模拟整段压缩：遮罩 B 的全部工具结果 + 末条目录 → 下一步补发目录、再按需重取全文
  stage.hide([...bResultSeqs, stage.published[stage.published.length - 1].seq])
  const beforeRepublish = catalogHistoryOf(stage.session, skillSessionOf('r2-live-long'))
  assert.equal(beforeRepublish.available, true)
  assert.equal(beforeRepublish.published, true, '日志里仍留着目录')
  assert.equal(beforeRepublish.visibleSeq, null, '可见面里已经没有目录（判在不在用 surface.nodes）')

  stage.turn(21)
  const republish = await stage.preStep()
  assert.equal(republish.added, 1, '目录被压缩遮罩后必须补发')
  const republished = stage.published[stage.published.length - 1]
  assertCatalogMessage(republished.message, dataDir, { update: true, markers: specs.map((spec) => spec.marker) })
  assert.equal(republished.message.source.entries.length, 3, '补发仍是完整三条')
  assert.ok(stage.session.surface.nodes.includes(republished.seq))

  const regiveB = stage.call({ skill: SPECS.B.slug })
  assert.equal(regiveB.mode, 'skill')
  assert.equal(regiveB.give.state, 'regive', '被压缩遮罩的技能再命中要重给全文')
  assert.equal(regiveB.give.reason, 'shadowed')
  assert.ok(regiveB.skill.body.includes(SPECS.B.marker))
  assert.equal(regiveB.skill.body.length, lastBody.length, '重给的全文不能被裁剪')

  const reloadA = stage.call({ skill: SPECS.A.slug, load: true })
  assert.equal(reloadA.give.reason, 'load', 'load:true 必须强制全文')
  assert.ok(reloadA.skill.body.includes(SPECS.A.marker), '锚点对不上时能按 load:true 重取正文')

  const tailRows = readUsage(dataDir, 100)
  assert.deepEqual(tailRows.map((row) => row.reused).slice(-2), ['regive', 'regive'])
  assert.deepEqual(tailRows.map((row) => row.reuseReason).slice(-2), ['shadowed', 'load'])
})

/* 剧本 2：连续两次压缩 */
await check('活2：连续两次压缩（首条目录→补发的新目录）→ 两次都整份补发，之后稳定', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const spec = SPECS.A
  makeSkill(dataDir, spec)
  const recall = makeRecall(dataDir)
  const stage = makeStage({ sessionId: 'r2-live-twice', dataDir, recall })

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const first = stage.published[0]
  assertCatalogMessage(first.message, dataDir, { update: false, markers: [spec.marker] })

  // 第一次压缩：遮罩首条目录
  stage.hide([first.seq])
  const history1 = catalogHistoryOf(stage.session, skillSessionOf('r2-live-twice'))
  assert.equal(history1.available, true)
  assert.equal(history1.published, true, '首条目录仍在日志里')
  assert.equal(history1.visibleSeq, null, '首条目录已不在可见面')
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1, '第一次遮罩后必须补发')
  const second = stage.published[1]
  assertCatalogMessage(second.message, dataDir, { update: true, markers: [spec.marker] })
  assert.ok(second.seq > first.seq, '补发要落在新 seq')
  assert.ok(second.message.content[0].text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'))
  assert.ok(stage.session.surface.nodes.includes(second.seq))

  // 第二次压缩：遮罩补发出来的新目录（lastCatalogSeq 已指向它）
  stage.hide([second.seq])
  const history2 = catalogHistoryOf(stage.session, skillSessionOf('r2-live-twice'))
  assert.equal(history2.published, true)
  assert.equal(history2.visibleSeq, null, '补发的新目录也被遮罩')
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 1, '第二次遮罩后仍必须补发')
  const third = stage.published[2]
  assertCatalogMessage(third.message, dataDir, { update: true, markers: [spec.marker] })
  assert.ok(third.seq > second.seq)
  assert.deepEqual(entryNames(third.message), [`engram:${spec.slug}`])
  assert.ok(stage.session.surface.nodes.includes(third.seq))
  assert.equal(stage.catalogEvents().length, 3, '日志里应有三次目录事件')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三条目录 id 必须唯一')

  // 自愈后稳定：可见目录 digest 未变，不再刷
  stage.turn(5)
  const settled = await stage.preStep()
  assert.equal(settled.added, 0, '可见面里已有同 digest 目录时不得重复发')
  assert.equal(settled.out, settled.decision)
  assert.equal(stage.published.length, 3)
})

/* 剧本 3：技能从库里删掉 */
await check('活3：技能从库里删掉 → 目录剔除该条并整份重发，engram_recall 明确 no-such-skill', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const kept = SPECS.A
  const gone = SPECS.B
  makeSkill(dataDir, kept)
  makeSkill(dataDir, gone)
  const recall = makeRecall(dataDir)
  const stage = makeStage({ sessionId: 'r2-live-forget', dataDir, recall })

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: kept.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: gone.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const before = stage.published[0]
  assert.deepEqual(entryNames(before.message).sort(), [`engram:${kept.slug}`, `engram:${gone.slug}`].sort())

  const removed = forgetSkill(dataDir, gone.slug)
  assert.equal(removed.deleted, true)
  assert.ok(!fs.existsSync(path.join(skillsRootOf(dataDir), gone.slug)), '技能目录必须真的删掉')

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1, '技能被删后目录 digest 变了，必须重发')
  const after = stage.published[1]
  const afterText = assertCatalogMessage(after.message, dataDir, { update: true, markers: [kept.marker, gone.marker] })
  assert.deepEqual(entryNames(after.message), [`engram:${kept.slug}`], '目录要剔除已删技能')
  assert.ok(!afterText.includes(`engram:${gone.slug}`), '替换目录不得再出现被删技能名')
  assert.ok(afterText.includes(`engram:${kept.slug}`), '保留的技能仍在目录里')
  assert.ok(stage.session.surface.nodes.includes(after.seq))

  const goneOut = stage.call({ skill: gone.slug })
  assert.equal(goneOut.error, 'no-such-skill', '被删技能再取必须明确报错')
  assert.equal(goneOut.tried, gone.slug)
  assert.equal(goneOut.mode, undefined, '不得静默退回普通召回')

  const keptReuse = stage.call({ skill: kept.slug })
  assert.equal(keptReuse.mode, 'skill-reuse', '别的技能的账号/可见面不受删除影响')
  assert.ok(JSON.stringify(keptReuse).length <= 400)
})

/* 剧本 4：目录消息还在可见面但内容被改坏 */
await check('活4：目录消息可见但 entries 被改成 null → 下一步自愈重发，之后不反复', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const spec = SPECS.A
  makeSkill(dataDir, spec)
  const recall = makeRecall(dataDir)
  const stage = makeStage({ sessionId: 'r2-live-damaged', dataDir, recall })

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const broken = stage.published[0]

  // 模拟宿主/别的环节把这条目录改坏：仍在可见面，但 entries/bodyHashes 读不出来。
  const brokenEvent = stage.session.eventAt(broken.seq)
  assert.ok(brokenEvent, '前置：目录事件在日志里')
  brokenEvent.data.source.entries = null
  brokenEvent.data.source.bodyHashes = null
  brokenEvent.data.content = [{ type: 'text', text: '损坏的清单' }]
  assert.ok(stage.session.surface.nodes.includes(broken.seq), '坏目录仍在可见面（是内容坏了，不是被遮罩）')

  stage.turn(3)
  const heal = await stage.preStep()
  assert.equal(heal.added, 1, '可见的目录读不出条目时必须自愈重发')
  const healed = stage.published[1]
  assertCatalogMessage(healed.message, dataDir, { markers: [spec.marker] })
  assert.deepEqual(entryNames(healed.message), [`engram:${spec.slug}`], '自愈后的条目必须完整')
  assert.ok(healed.seq > broken.seq)
  assert.notEqual(healed.message.id, broken.message.id, '自愈要发新消息，不是复用坏消息')
  assert.ok(stage.session.surface.nodes.includes(healed.seq))
  assert.ok(healed.message.content[0].text.includes(`engram:${spec.slug}`))

  stage.turn(4)
  const settled = await stage.preStep()
  assert.equal(settled.added, 0, '自愈后下一步不得反复重发')
  assert.equal(stage.published.length, 2)
})

/* 剧本 5：两会话交替命中不同技能 */
await check('活5：两会话交替命中不同技能 → 各自计数、目录、注册表互不影响', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const first = SPECS.A
  const second = SPECS.B
  makeSkill(dataDir, first)
  makeSkill(dataDir, second)
  const recall = makeRecall(dataDir)
  const stageA = makeStage({ sessionId: 'r2-live-twin-A', dataDir, recall })
  const stageB = makeStage({ sessionId: 'r2-live-twin-B', dataDir, recall })

  // A 首命中技能 1；B 首命中技能 2
  stageA.turn(1)
  assert.equal((await stageA.preStep()).added, 0, 'A 还没命中过，不发目录')
  assert.equal(stageA.call({ skill: first.slug }).give.state, 'first')
  stageB.turn(1)
  assert.equal((await stageB.preStep()).added, 0, 'B 的注册表独立，A 的命中不能触发 B 的目录')
  assert.equal(stageB.call({ skill: second.slug }).give.state, 'first', 'B 首次命中必须是首给，不能复用 A 的')

  stageA.turn(2)
  assert.equal((await stageA.preStep()).added, 1)
  stageB.turn(2)
  assert.equal((await stageB.preStep()).added, 1)
  const aCatalog1 = stageA.published[0].message
  const bCatalog1 = stageB.published[0].message
  assert.deepEqual(entryNames(aCatalog1), [`engram:${first.slug}`], 'A 的目录只列 A 命中过的技能')
  assert.deepEqual(entryNames(bCatalog1), [`engram:${second.slug}`], 'B 的目录只列 B 命中过的技能')
  assert.ok(!aCatalog1.content[0].text.includes(`engram:${second.slug}`), 'A 的目录不得出现 B 命中的技能')
  assert.ok(!bCatalog1.content[0].text.includes(`engram:${first.slug}`), 'B 的目录不得出现 A 命中的技能')

  const aReuse = stageA.call({ skill: first.slug })
  assert.equal(aReuse.mode, 'skill-reuse')
  assert.equal(aReuse.reused.turn, 1, 'A 的回执记 A 自己第 1 回合给过全文')
  const bReuse = stageB.call({ skill: second.slug })
  assert.equal(bReuse.mode, 'skill-reuse')
  assert.equal(bReuse.reused.turn, 1, 'B 的回执记 B 自己第 1 回合给过全文')

  stageA.turn(3)
  assert.equal((await stageA.preStep()).added, 0, 'A 的目录没变，不得重发')
  stageB.turn(3)
  assert.equal((await stageB.preStep()).added, 0, 'B 的目录没变，不得重发')

  // A 再命中第二个技能：只有 A 的目录该变
  assert.equal(stageA.call({ skill: second.slug }).give.state, 'first', 'A 没给过第二个技能全文，必须首给')
  stageB.turn(4)
  assert.equal((await stageB.preStep()).added, 0, 'A 命中新技能不得改动 B 的目录')
  stageA.turn(4)
  assert.equal((await stageA.preStep()).added, 1)
  const aCatalog2 = stageA.published[1].message
  assert.equal(aCatalog2.source.update, true)
  assert.deepEqual(entryNames(aCatalog2).sort(), [`engram:${first.slug}`, `engram:${second.slug}`].sort())
  assert.equal(stageB.published.length, 1, 'B 的目录条数不因 A 改变')

  // 注册表两桶独立
  const stateA = skillSessionOf('r2-live-twin-A')
  const stateB = skillSessionOf('r2-live-twin-B')
  assert.notEqual(stateA.skills, stateB.skills)
  assert.deepEqual([...stateA.skills.keys()].sort(), [first.slug, second.slug].sort())
  assert.deepEqual([...stateB.skills.keys()], [second.slug])

  // usage：按 session 短哈希各自成序列，计数互不串
  const rows = readUsage(dataDir, 50)
  assert.equal(rows.length, 5)
  const rowsA = rows.filter((row) => row.session === sessionHashOf('r2-live-twin-A'))
  const rowsB = rows.filter((row) => row.session === sessionHashOf('r2-live-twin-B'))
  assert.equal(new Set(rows.map((row) => row.session)).size, 2, '两会话的 session 短哈希必须不同')
  assert.deepEqual(rowsA.map((row) => row.reused), ['first', 'reuse', 'first'])
  assert.deepEqual(rowsB.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(rowsA.map((row) => row.catalogSize), [1, 1, 2])
  assert.deepEqual(rowsB.map((row) => row.catalogSize), [1, 1])
  assert.deepEqual(rowsA.map((row) => row.skill), [first.slug, first.slug, second.slug])
  assert.deepEqual(rowsB.map((row) => row.skill), [second.slug, second.slug])
})

/* 剧本 6：复用命中不能触发整份目录重发（§3.4 / §1.3 节流口径） */
await check('活6：复用只该给 ≤400 字回执 → 下一步不得因 LRU 移位重发整份目录', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  makeSkill(dataDir, SPECS.A)
  makeSkill(dataDir, SPECS.B)
  const recall = makeRecall(dataDir)
  const stage = makeStage({ sessionId: 'r2-live-throttle', dataDir, recall })

  // 同一回合先给两条全文（模型照目录逐个取），集合稳定后发一条两条目的目录。
  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: SPECS.A.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: SPECS.B.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const catalog = stage.published[0].message
  assert.deepEqual(entryNames(catalog).sort(), [`engram:${SPECS.A.slug}`, `engram:${SPECS.B.slug}`].sort())

  // 再命中 A：技能集合、描述、正文都没变，只该给短回执 + 记账。
  const reuse = stage.call({ skill: SPECS.A.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse).length <= 400)

  stage.turn(3)
  const step = await stage.preStep()
  if (step.added > 0) {
    // 诊断：确实发生了重发时，把「内容没变、只有顺序变了」这一点固化下来。
    const republished = stage.published[1].message
    assert.deepEqual(entryNames(republished).sort(), entryNames(catalog).sort(), '诊断：目录条目集合没变')
    assert.deepEqual(
      [...republished.source.bodyHashes].sort(),
      [...catalog.source.bodyHashes].sort(),
      '诊断：正文指纹集合没变',
    )
    assert.notDeepEqual(entryNames(republished), entryNames(catalog), '诊断：真正变的只有条目顺序（LRU 把 A 移到末尾）')
  }
  assert.equal(
    step.added,
    0,
    '技能集合/描述/正文都没变（复用只把条目在注册表里移到末尾），按 §3.4 只该给 ≤400 字回执；'
      + `实际又发了 ${step.added} 条整份目录（条目顺序漂移被当成 digest 变化）`,
  )
})

for (const base of TEMP_DIRS) {
  try {
    fs.rmSync(base, { recursive: true, force: true })
  } catch {}
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
