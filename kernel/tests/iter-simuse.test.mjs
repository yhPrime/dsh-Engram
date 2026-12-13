/**
 * 迭代 3 · 模拟真实使用（多轮会话剧本）（2026-11-16）
 *
 * 按计划书 §7.1「模拟真实使用 5 条」用伪造的 session / pre-step decision 演一段多轮会话：
 * 命中 → 复用 → 目录 → 压缩 → 补发 → 重取，外加一段 ≥8 轮的多技能长会话。
 *
 * 判据全部照计划书：
 * - §3.4 三态（首给全文 / 复用 ≤400 字短回执 / 重给全文）；
 * - §3.3 补发判定（判「在不在」用 `surface.nodes`，不是日志存在性；替换目录带 update:true）；
 * - §3.2 目录条目（`engram:` 前缀、只有 name + 截断描述、不带正文/绝对路径）；
 * - §3.5 `engram_recall({skill, load:true})` 重取；
 * - §3.6 计量（复用只记 usage，不动 uses / lastUsedAt）；
 * - §5 `catalogMaxSkills` 上限。
 *
 * 会话是手搓的：`seq` 单调递增、每个 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里还在，对应宿主 `shadowedSeqs`）。
 *
 * Run: node kernel/tests/iter-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  applySkillOutcome,
  bodyHashOf,
  createSkill,
  createSkillCatalogHook,
  readSkill,
  resetSkillSessions,
  sessionHashOf,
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/** 剧本里的技能：marker 必须独一份，用来判「正文有没有泄漏进目录/回执」。 */
const SPECS = {
  A: { slug: 'sim-ps1', name: 'PowerShell 脚本写入', description: '写 ps1 时用 UTF-8 BOM 与 CRLF，路径含空格要加引号', triggers: ['ps1', '编码', 'crlf'], marker: 'PS1DETAIL4F2A' },
  B: { slug: 'sim-ppt', name: '研学课 PPT 排版', description: '做研学课 PPT 时先定主题色再排版，标题字号压一档', triggers: ['ppt', '课件', '排版'], marker: 'PPTDETAIL9C1B' },
  C: { slug: 'sim-xlsx', name: 'Excel 报表清洗', description: '清洗 xlsx 报表：先规范化表头再处理合并单元格', triggers: ['xlsx', '表格', '清洗'], marker: 'XLSXDETAIL7E3C' },
  D: { slug: 'sim-docx', name: 'Word 公文排版', description: '公文 docx 排版：页边距、字体、编号一次性定死', triggers: ['docx', '公文', '排版'], marker: 'DOCXDETAIL2B8D' },
  E: { slug: 'sim-git', name: 'Git 工作区收拾', description: '提交前收拾工作区：先看 status 再决定要不要 stash', triggers: ['git', '提交', '工作区'], marker: 'GITDETAIL6A4E' },
}

/** 正文 ≥ 400 字、恰好 3 条二级标题（复用回执要能给出 3 条锚点）。 */
const makeBody = (marker) => [
  '# 何时用',
  `遇到 ${marker} 场景时用本技能。`,
  '',
  '## 做法',
  `- 第一步：先读 ${marker} 的正文再动手`,
  `- 细节原文：${'细'.repeat(400)}-${marker}`,
  '',
  '## 避免',
  `- 别拿清单猜 ${marker} 的步骤`,
  '',
  '## 常见例外',
  `- ${marker} 宿主读不到可见面时每次给全文`,
  '',
].join('\n')

const makeSkill = (dataDir, spec, options = {}) => {
  const made = createSkill(dataDir, {
    slug: spec.slug,
    name: spec.name,
    description: spec.description,
    typeName: '环境 / 部署',
    context: [],
    triggers: spec.triggers,
    derivedFrom: ['ex_simuse'],
    procedure: '- 见正文',
    body: makeBody(spec.marker),
  })
  // 走 intent 命中需要高确定；显式 {skill} 命中不需要。
  if (options.confident === true) for (let index = 0; index < 3; index += 1) applySkillOutcome(dataDir, made.slug, 'helped')
  return made
}

/**
 * 伪造一段会话 + 真实的 pre-step 钩子 + 真实的 engram_recall 工具。
 * - `turn(n)`：进第 n 回合（落 `turn/start` 与一条用户消息）；
 * - `preStep()`：跑 `agent/pre-step` 监听，宿主把新增的目录消息追加进日志；
 * - `call(args)`：调 `engram_recall`，随后宿主把工具结果追加到 `session.seq`（即 givenAt）；
 * - `hide(seqs)`：模拟压缩——被替换的 seq 从可见面移除，日志里仍在。
 */
function makeStage(options = {}) {
  const sessionId = options.sessionId
  const config = options.config || {}
  resetSkillSessions()
  const dataDir = newDataDir()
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
  const hook = createSkillCatalogHook({ config: { skillCatalog: true, ...config }, dataDirOf: () => dataDir, audit: () => {} })
  const recall = buildTools((definition) => definition, { dataDir, ...config }).find((item) => item.name === 'engram_recall')
  const published = []
  const committed = new Set()
  const stage = {
    sessionId,
    dataDir,
    session,
    hook,
    recall,
    published,
    lastResultSeq: null,
    turn(number) {
      append({ type: 'turn/start', data: { turn: number } })
      append({ type: 'user/message', data: { source: { kind: 'user' }, content: [] } })
    },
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
    call(args) {
      const out = recall.execute(args, { agent: { id: sessionId, session } })
      // 工具结果的落点是 givenAt：三态判定按「这条结果还在不在可见面」复用。
      stage.lastResultSeq = session.seq
      append({ type: 'tool/result', data: { tool: 'engram_recall', value: out } })
      return out
    },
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

const CATALOG_KEYS = ['description', 'name']
const bodyOf = (stage, slug) => readSkill(path.join(skillsRootOf(stage.dataDir), slug)).body
const assertNoBodyLeak = (text, marker, label) => {
  assert.ok(!String(text).includes(marker), `${label} 不得含正文细节 ${marker}`)
}
const assertNoAbsolutePath = (text, dataDir, label) => {
  assert.ok(!String(text).includes(dataDir), `${label} 不得含绝对路径`)
}

/* 剧本 1：命中 A → 首发目录 → 再命中 A → 短回执、目录不重复 */
await check('剧本1：命中A → 首发目录（engram:）→ 再命中A → 短回执，不重复发目录', async () => {
  const stage = makeStage({ sessionId: 'sim-sess-1' })
  const skill = makeSkill(stage.dataDir, SPECS.A, { confident: true })
  const marker = SPECS.A.marker
  const fullBody = bodyOf(stage, skill.slug)
  assert.ok(fullBody.length > 400, '正文本身要够长，才能区分全文与短回执')

  // 第 1 回合：注册表为空 → pre-step 原样放行，不扫日志
  stage.turn(1)
  const firstStep = await stage.preStep()
  assert.equal(firstStep.out, firstStep.decision, '还没命中过技能时 pre-step 必须原样放行')
  const first = stage.call({ intent: '写 PowerShell 脚本 ps1 编码' })
  assert.equal(first.mode, 'skill')
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '§3.4 首给')
  assert.ok(first.skill.body.includes(marker), '首次命中必须给全文')
  assert.ok(first.skill.body.length > 400)

  // 第 2 回合：命中过 → pre-step 首发目录
  stage.turn(2)
  const publish = await stage.preStep()
  assert.equal(publish.added, 1, '首次命中后必须发一条会话技能目录')
  const catalog = stage.published[0]
  assert.equal(catalog.message.role, 'user')
  assert.equal(catalog.message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(catalog.message.source.form, 'catalog')
  assert.equal(catalog.message.source.update, undefined, '首发不写 update（§3.2）')
  assert.equal(typeof catalog.message.id, 'string')
  assert.ok(catalog.message.id.length >= 8, '目录消息要有 id')
  assert.equal(catalog.message.source.entries.length, 1)
  assert.equal(catalog.message.source.entries[0].name, `engram:${skill.slug}`, '§10.3 目录条目加 engram: 前缀')
  assert.deepEqual(Object.keys(catalog.message.source.entries[0]).sort(), CATALOG_KEYS, '条目只有 name + description')
  const firstText = catalog.message.content[0].text
  assert.ok(firstText.includes('这是本会话已命中的经验库技能清单'))
  assert.ok(firstText.includes('engram_recall({skill, load:true})'), '首发文案要写明用 engram_recall 重取')
  assert.ok(firstText.includes(`engram:${skill.slug}`))
  assertNoBodyLeak(JSON.stringify(catalog.message), marker, '首发目录')
  assertNoAbsolutePath(JSON.stringify(catalog.message), stage.dataDir, '首发目录')

  // 同回合再命中 A：复用短回执，不重发全文
  const second = stage.call({ intent: '写 PowerShell 脚本 ps1 编码' })
  assert.equal(second.mode, 'skill-reuse', '§3.4 复用')
  const receiptText = JSON.stringify(second)
  assert.ok(receiptText.length <= 400, `复用回执必须 ≤400 字，实际 ${receiptText.length}`)
  assert.equal(second.skill, skill.slug)
  assert.equal(second.reused.turn, 1, '回执里记「第几回合给过全文」')
  assert.equal(second.reused.chars, fullBody.length)
  assert.deepEqual(second.anchors, ['## 做法', '## 避免', '## 常见例外'], '§10.4 三条锚点')
  assert.ok(second.note.includes('load:true'), '回执要带重取指引')
  assertNoBodyLeak(receiptText, marker, '复用回执')

  // 第 3 回合：目录仍在可见面且 digest 未变 → 不重复发
  stage.turn(3)
  const thirdStep = await stage.preStep()
  assert.equal(thirdStep.out, thirdStep.decision, '目录可见且未变时不得重复发')
  assert.equal(stage.published.length, 1)
  assert.equal(stage.catalogEvents().length, 1, '日志里只应有一条目录')

  const rows = readUsage(stage.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse'])
  for (const row of rows) {
    assert.equal(row.skill, skill.slug)
    assert.equal(row.session, sessionHashOf('sim-sess-1'), 'usage 只落 8 位 session 短哈希')
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
    assert.equal(row.catalog, true)
    assert.equal(row.catalogSize, 1)
  }
  assert.ok(rows[1].chars <= 400, '复用那条 usage 的体量是短回执口径')
  assert.equal(rows[0].bodyHash, bodyHashOf(fullBody))
})

/* 剧本 2：再命中 B → 目录变两条 → 重发 update:true 整份替换 */
await check('剧本2：再命中技能B → 目录变两条 → 重发 update:true 替换目录', async () => {
  const stage = makeStage({ sessionId: 'sim-sess-2' })
  const a = makeSkill(stage.dataDir, SPECS.A)
  const b = makeSkill(stage.dataDir, SPECS.B)

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  stage.turn(2)
  const firstPublish = await stage.preStep()
  assert.equal(firstPublish.added, 1)
  assert.equal(stage.published[0].message.source.update, undefined)
  assert.equal(stage.published[0].message.source.entries.length, 1)

  // 第 2 回合再命中技能 B（模型按目录里的名字用 engram_recall({skill}) 取）
  const bFirst = stage.call({ skill: b.slug })
  assert.equal(bFirst.mode, 'skill')
  assert.equal(bFirst.give.state, 'first')
  assert.ok(bFirst.skill.body.includes(SPECS.B.marker))

  // 第 3 回合：注册表 1 → 2 条 → digest 变 → 整份替换
  stage.turn(3)
  const republish = await stage.preStep()
  assert.equal(republish.added, 1, '技能集合变了必须重发目录')
  const replacement = stage.published[1].message
  assert.equal(replacement.source.kind, SESSION_CATALOG_KIND)
  assert.equal(replacement.source.update, true, '§3.3 替换目录带 update:true')
  assert.equal(replacement.source.entries.length, 2)
  assert.deepEqual(replacement.source.entries.map((entry) => entry.name).sort(), [`engram:${a.slug}`, `engram:${b.slug}`].sort())
  assert.equal(replacement.source.bodyHashes.length, 2)
  for (const entry of replacement.source.entries) {
    assert.deepEqual(Object.keys(entry).sort(), CATALOG_KEYS)
    assert.ok(entry.name.startsWith('engram:'))
  }
  const replacementText = replacement.content[0].text
  assert.ok(replacementText.includes('经验库技能清单已更新，替换本会话此前所有同类清单'), '§3.2 替换文案要明说旧名单作废')
  assertNoBodyLeak(JSON.stringify(replacement), SPECS.A.marker, '替换目录')
  assertNoBodyLeak(JSON.stringify(replacement), SPECS.B.marker, '替换目录')
  assertNoAbsolutePath(JSON.stringify(replacement), stage.dataDir, '替换目录')

  // 第 4 回合：新目录可见 → 不再重复
  stage.turn(4)
  const settled = await stage.preStep()
  assert.equal(settled.out, settled.decision)
  assert.equal(stage.published.length, 2)

  const rows = readUsage(stage.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first'])
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2])
})

/* 剧本 3：压缩把目录 seq 移出可见面 → 下一步补发替换目录 */
await check('剧本3：模拟压缩把目录 seq 移出可见面 → 下一步补发替换目录', async () => {
  const stage = makeStage({ sessionId: 'sim-sess-3' })
  const a = makeSkill(stage.dataDir, SPECS.A)
  const b = makeSkill(stage.dataDir, SPECS.B)

  stage.turn(1)
  await stage.preStep()
  stage.call({ skill: a.slug })
  stage.turn(2)
  await stage.preStep()
  stage.call({ skill: b.slug })
  stage.turn(3)
  const secondPublish = await stage.preStep()
  assert.equal(secondPublish.added, 1)
  assert.equal(stage.published.length, 2)
  const visibleCatalog = stage.published[1]
  assert.equal(visibleCatalog.message.source.entries.length, 2)

  // 压缩：这条目录的 seq 从可见面消失，但日志里仍在（宿主 shadowedSeqs 语义）
  stage.hide([visibleCatalog.seq])
  const logged = stage.session.eventAt(visibleCatalog.seq)
  assert.ok(logged, '目录事件仍留在日志里')
  assert.equal(logged.data.source.kind, SESSION_CATALOG_KIND)
  assert.ok(!stage.session.surface.nodes.includes(visibleCatalog.seq), '可见面里已经没有这条目录')

  // 下一步：按可见面判定 → 补发整份替换（§3.3「判在不在用 surface.nodes，不是日志存在性」）
  stage.turn(4)
  const republish = await stage.preStep()
  assert.equal(republish.added, 1, '目录被压缩遮罩后必须补发')
  const republished = stage.published[2]
  assert.equal(republished.message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(republished.message.source.update, true, '补发是整份替换')
  assert.equal(republished.message.source.entries.length, 2)
  assert.ok(republished.message.content[0].text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'))
  assert.ok(republished.seq > visibleCatalog.seq, '补发要落在新的 seq')
  assert.ok(stage.session.surface.nodes.includes(republished.seq), '补发的目录要在可见面里')
  assertNoBodyLeak(JSON.stringify(republished.message), SPECS.A.marker, '补发目录')
  assertNoBodyLeak(JSON.stringify(republished.message), SPECS.B.marker, '补发目录')

  // 再下一步：新目录可见 → 不再重复
  stage.turn(5)
  const settled = await stage.preStep()
  assert.equal(settled.out, settled.decision)
  assert.equal(stage.published.length, 3)
})

/* 剧本 4：压缩后按 engram_recall({skill, load:true}) 重取 → 全文回来，usage 记 regive */
await check('剧本4：压缩后 engram_recall({skill, load:true}) 重取 → 全文回来，usage 记 regive', async () => {
  const stage = makeStage({ sessionId: 'sim-sess-4' })
  const skill = makeSkill(stage.dataDir, SPECS.A)
  const marker = SPECS.A.marker
  const fullBody = bodyOf(stage, skill.slug)

  stage.turn(1)
  await stage.preStep()
  const first = stage.call({ skill: skill.slug })
  assert.equal(first.give.state, 'first')
  assert.ok(first.skill.body.includes(marker))
  const firstResultSeq = stage.lastResultSeq
  stage.turn(2)
  const publish = await stage.preStep()
  assert.equal(publish.added, 1, '命中后目录已发布')

  // 第一段压缩：只压走目录，正文结果仍在可见面 → load:true 必须强制全文
  stage.hide([stage.published[0].seq])
  stage.turn(3)
  const reloaded = stage.call({ skill: skill.slug, load: true })
  assert.equal(reloaded.mode, 'skill')
  assert.equal(reloaded.give.state, 'regive', '§3.5 load:true 走重给')
  assert.equal(reloaded.give.reason, 'load', 'load:true 必须忽略复用态')
  assert.ok(reloaded.skill.body.includes(marker), '重取必须把全文拿回来')
  assert.ok(reloaded.skill.body.length > 400)
  const reloadResultSeq = stage.lastResultSeq

  // 第二段压缩：连正文结果也被遮罩 → 不给 load 也要重给全文，并明说上文可能已被压缩
  stage.hide([firstResultSeq, reloadResultSeq])
  stage.turn(4)
  const regiven = stage.call({ skill: skill.slug })
  assert.equal(regiven.mode, 'skill')
  assert.equal(regiven.give.state, 'regive', '§3.4 给过但被压缩遮罩 → 重给全文')
  assert.equal(regiven.give.reason, 'shadowed')
  assert.ok(String(regiven.regiveNote || '').includes('压缩'), '重给要明说上文版本可能已被压缩')
  assert.ok(regiven.skill.body.includes(marker))
  assert.ok(regiven.skill.body.length > 400)

  const rows = readUsage(stage.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'regive', 'regive'], 'usage 记 regive（§6.1）')
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'load', 'shadowed'])
  for (const row of rows) {
    assert.equal(row.skill, skill.slug)
    assert.equal(row.session, sessionHashOf('sim-sess-4'))
    assert.equal(row.bodyHash, bodyHashOf(fullBody))
  }
  assert.ok(rows[1].chars > 400 && rows[2].chars > 400, '重给按全文计量，不是短回执口径')
})

/* 剧本 5：≥8 轮多技能长会话 */
await check('剧本5：≥8 轮多技能长会话 → 复用不改 uses/lastUsedAt、目录 ≤ catalogMaxSkills、无正文泄漏', async () => {
  const maxSkills = 3
  const stage = makeStage({ sessionId: 'sim-sess-5', config: { catalogMaxSkills: maxSkills } })
  const specs = [SPECS.A, SPECS.B, SPECS.C, SPECS.D, SPECS.E]
  const made = {}
  for (const spec of specs) made[spec.slug] = makeSkill(stage.dataDir, spec, { confident: true })

  const metaFileOf = (slug) => path.join(skillsRootOf(stage.dataDir), slug, 'skill.json')
  const confidenceOf = (slug) => JSON.parse(fs.readFileSync(metaFileOf(slug), 'utf8')).confidence
  const ledgerOf = (slug) => {
    const confidence = confidenceOf(slug)
    return { uses: confidence.uses, helped: confidence.helped, hurt: confidence.hurt, lastUsedAt: confidence.lastUsedAt }
  }
  const baseline = {}
  for (const spec of specs) baseline[spec.slug] = ledgerOf(spec.slug)
  for (const spec of specs) {
    assert.ok(baseline[spec.slug].uses >= 3, '前置：技能已是高确定（3 次 helped）')
    assert.ok(typeof baseline[spec.slug].lastUsedAt === 'string' && baseline[spec.slug].lastUsedAt !== '', '前置：lastUsedAt 有值，否则「没被改」是空断言')
  }

  // 9 轮：前 4 轮逐条首给（第 4 条触发淘汰），中间复用，再进一条新技能，再复用
  const order = [SPECS.A, SPECS.B, SPECS.C, SPECS.D, SPECS.B, SPECS.C, SPECS.E, SPECS.B, SPECS.C]
  const outcomes = []
  for (let index = 0; index < order.length; index += 1) {
    const round = index + 1
    stage.turn(round)
    await stage.preStep()
    const out = stage.call({ skill: order[index].slug })
    outcomes.push(out.mode === 'skill-reuse' ? 'reuse' : out.give.state)
    // 每一轮结束都核对账本：复用路径不得改 uses/lastUsedAt（§3.6）
    for (const spec of specs) {
      assert.deepEqual(ledgerOf(spec.slug), baseline[spec.slug], `第 ${round} 轮后 ${spec.slug} 的 uses/helped/hurt/lastUsedAt 被改了`)
    }
  }
  assert.ok(order.length >= 8, '长会话至少 8 轮')
  assert.deepEqual(outcomes, ['first', 'first', 'first', 'first', 'reuse', 'reuse', 'first', 'reuse', 'reuse'])

  // usage：9 条，session/bodyHash/catalogSize 都齐全，catalogSize 不超过上限
  const rows = readUsage(stage.dataDir, 100)
  assert.equal(rows.length, 9)
  assert.equal(rows.filter((row) => row.reused === 'reuse').length, 4, '长会话里确实走了复用路径')
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('sim-sess-5'))
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
    assert.equal(row.catalog, true)
    assert.ok(row.catalogSize <= maxSkills, `catalogSize 不得超过 catalogMaxSkills，实际 ${row.catalogSize}`)
    if (row.reused === 'reuse') assert.ok(row.chars <= 400, '复用那条的体量是短回执口径')
  }

  // 目录：条目 ≤ catalogMaxSkills；只有 name + 截断描述；无正文/绝对路径
  assert.ok(stage.published.length >= 4, '集合变化要多次重发目录')
  assert.equal(stage.published[0].message.source.update, undefined)
  for (const item of stage.published.slice(1)) assert.equal(item.message.source.update, true)
  const maxPublished = Math.max(...stage.published.map((item) => item.message.source.entries.length))
  assert.equal(maxPublished, maxSkills, '长会话里目录应真的到过上限，否则「≤ 上限」是空断言')
  for (const item of stage.published) {
    const source = item.message.source
    assert.ok(source.entries.length <= maxSkills, `目录条目 ${source.entries.length} 超过 catalogMaxSkills=${maxSkills}`)
    for (const entry of source.entries) {
      assert.deepEqual(Object.keys(entry).sort(), CATALOG_KEYS)
      assert.ok(entry.name.startsWith('engram:'))
      assert.ok(entry.description.length <= 300, '描述截断到 catalogDescriptionChars')
    }
    const serialized = JSON.stringify(item.message)
    for (const spec of specs) assertNoBodyLeak(serialized, spec.marker, '长会话目录')
    assertNoAbsolutePath(serialized, stage.dataDir, '长会话目录')
    assert.ok(!item.message.content[0].text.includes('## '), '目录不带正文二级标题')
  }

  // 末次核对：所有技能账本仍是基线
  for (const spec of specs) assert.deepEqual(ledgerOf(spec.slug), baseline[spec.slug], '整段长会话后账本被动过')
})

for (const base of TEMP_DIRS) {
  try {
    fs.rmSync(base, { recursive: true, force: true })
  } catch {}
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
