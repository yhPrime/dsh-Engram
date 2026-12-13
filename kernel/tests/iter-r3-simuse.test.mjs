/**
 * 迭代 R3 · 模拟真实使用（2026-11-16）
 *
 * 第 3 轮：只补「既有 iter-simuse.test.mjs 5 条没覆盖」的真实使用角度，仍是手搓会话 +
 * 真实 `agent/pre-step` 钩子 + 真实 `engram_recall` 工具结果，判据照
 * `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md` §3.2/§3.3/§3.4/§3.5/§5。
 *
 * 五条新角度：
 * 1. 20 轮长会话（3 个技能交替命中）：目录始终 ≤ catalogMaxSkills、只在集合变化时发 3 版、
 *    复用回执锚点始终可对照、末尾 load:true 仍能重取全文；
 * 2. 连续两次压缩：第一次遮掉首发目录、第二次遮掉「补发后的新目录」，两次都能再补发；
 * 3. 技能从库里删掉：目录剔除该条并整份重发，后续步骤不再重复发；
 * 4. 目录消息仍在可见面但 source.entries 被改坏（null）：下一步自愈重发一份可用目录；
 * 5. 两个会话交替命中同一技能：首给/复用计数与各自目录互不影响。
 *
 * 会话仍是手搓的：`seq` 单调递增、每个 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里还在，对应宿主 `shadowedSeqs` 语义）。
 * 目录消息入日志时按 JSON 深拷贝（模拟宿主序列化），第 4 条就在这份拷贝上做「坏数据」。
 *
 * Run: node kernel/tests/iter-r3-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  createSkill,
  createSkillCatalogHook,
  forgetSkill,
  readSkillBySlug,
  resetSkillSessions,
  sessionHashOf,
  skillSessionOf,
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r3-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/** 三个二级标题固定，便于把「锚点」与正文标题逐条对照。 */
const ANCHORS = ['## 做法', '## 避免', '## 常见例外']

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

const SPECS = {
  A: { slug: 'r3-ps1', name: 'PowerShell 脚本写入', description: '写 ps1 时用 UTF-8 BOM 与 CRLF，路径含空格要加引号', triggers: ['ps1'], marker: 'R3PS1A1' },
  B: { slug: 'r3-ppt', name: '研学课 PPT 排版', description: '做研学课 PPT 时先定主题色再排版，标题字号压一档', triggers: ['ppt'], marker: 'R3PPTB2' },
  C: { slug: 'r3-xlsx', name: 'Excel 报表清洗', description: '清洗 xlsx 报表：先规范化表头再处理合并单元格', triggers: ['xlsx'], marker: 'R3XLSXC3' },
  D: { slug: 'r3-git', name: 'Git 工作区收拾', description: '提交前收拾工作区：先看 status 再决定要不要 stash', triggers: ['git'], marker: 'R3GITD4' },
}

function makeSkill(world, spec) {
  return createSkill(world.dataDir, {
    slug: spec.slug,
    name: spec.name,
    description: spec.description,
    typeName: '环境 / 部署',
    context: [],
    triggers: spec.triggers,
    derivedFrom: ['ex_r3_simuse'],
    procedure: '- 见正文',
    body: makeBody(spec.marker),
  })
}

/**
 * 一个数据目录 + 一个真实 pre-step 钩子 + 一个真实 `engram_recall`，可挂多个伪造会话。
 * 会话之间只共享 dataDir（技能库），不共享注册表（注册表按 sessionId 分桶）。
 */
function newWorld(options = {}) {
  const dataDir = newDataDir()
  resetSkillSessions()
  const config = { catalogMaxSkills: 5, catalogDescriptionChars: 300, ...(options.config || {}) }
  const hook = createSkillCatalogHook({ config: { skillCatalog: true, ...config }, dataDirOf: () => dataDir, audit: () => {} })
  const recall = buildTools((definition) => definition, { dataDir, ...config }).find((item) => item.name === 'engram_recall')
  const stages = new Map()
  return {
    dataDir,
    config,
    hook,
    recall,
    stage(sessionId) {
      if (stages.has(sessionId)) return stages.get(sessionId)
      const events = []
      const published = []
      const committed = new Set()
      const session = {
        seq: 0,
        surface: { nodes: [] },
        header: { cwd: '' },
        eventAt(index) {
          if (index < 0 || index >= events.length) return undefined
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
      const stage = {
        sessionId,
        dataDir,
        session,
        events,
        published,
        lastResultSeq: null,
        /** 进第 n 回合：落 `turn/start` 与一条用户消息（回合号供复用回执的 `reused.turn`）。 */
        turn(number) {
          append({ type: 'turn/start', data: { turn: number } })
          append({ type: 'user/message', data: { source: { kind: 'user' }, content: [] } })
        },
        /** 跑真实的 `agent/pre-step` 监听；宿主把新目录消息追加进日志并进可见面。 */
        async preStep() {
          const decision = { messages: [{ id: `keep-${session.seq}` }] }
          const out = await hook.listener({ agent: { id: sessionId, session } }, () => decision)
          const before = published.length
          for (const message of Array.isArray(out && out.messages) ? out.messages : []) {
            if (message === null || message === undefined || message.source === undefined || message.source === null) continue
            if (message.source.kind !== SESSION_CATALOG_KIND) continue
            if (committed.has(message.id)) continue
            committed.add(message.id)
            // 深拷贝：模拟宿主落日志时的序列化，后面「改坏日志」只动日志副本，不动发布对象。
            const sourceCopy = JSON.parse(JSON.stringify(message.source))
            append({ type: 'user/message', data: { source: sourceCopy } })
            published.push({ message, seq: session.seq - 1 })
          }
          return { decision, out, added: published.length - before }
        },
        /** 调真实 `engram_recall`；工具结果落在 `session.seq`（= givenAt），随后进可见面。 */
        call(args) {
          const out = recall.execute(args, { agent: { id: sessionId, session } })
          stage.lastResultSeq = session.seq
          append({ type: 'tool/result', data: { tool: 'engram_recall', value: out } })
          return out
        },
        /** 模拟压缩：被替换的 seq 从可见面移走，日志里仍在。 */
        hide(seqs) {
          const hidden = new Set(seqs)
          session.surface.nodes = session.surface.nodes.filter((seq) => !hidden.has(seq))
        },
        /** 把日志里某条目录消息的 source 改坏（模拟宿主/中间层写入损坏）。 */
        corruptSource(seq, patch) {
          const event = events[seq]
          assert.ok(event, `seq ${seq} 必须有日志事件`)
          assert.equal(event.type, 'user/message')
          assert.equal(event.data.source.kind, SESSION_CATALOG_KIND)
          Object.assign(event.data.source, patch)
        },
        catalogEvents() {
          return events.filter((event) => event !== undefined && event !== null
            && event.type === 'user/message'
            && event.data !== undefined && event.data !== null
            && event.data.source !== undefined && event.data.source !== null
            && event.data.source.kind === SESSION_CATALOG_KIND)
        },
      }
      stages.set(sessionId, stage)
      return stage
    },
  }
}

const CATALOG_KEYS = ['description', 'name']
const assertNoBodyLeak = (text, marker, label) => {
  assert.ok(!String(text).includes(marker), `${label} 不得含正文细节 ${marker}`)
}
const assertNoAbsolutePath = (text, dataDir, label) => {
  assert.ok(!String(text).includes(dataDir), `${label} 不得含绝对路径`)
}
/** 目录条目只有 name + description，带 engram: 前缀。 */
const assertCatalogEntries = (message, expectedNames, label) => {
  assert.equal(message.source.kind, SESSION_CATALOG_KIND, `${label} kind`)
  assert.equal(message.source.form, 'catalog', `${label} form`)
  assert.ok(Array.isArray(message.source.entries), `${label} entries 必须是数组`)
  assert.deepEqual(message.source.entries.map((entry) => entry.name).sort(), expectedNames.slice().sort(), `${label} 条目集合`)
  for (const entry of message.source.entries) {
    assert.deepEqual(Object.keys(entry).sort(), CATALOG_KEYS, `${label} 条目只有 name + description`)
    assert.ok(entry.name.startsWith('engram:'), `${label} 条目要带 engram: 前缀`)
  }
  assert.equal(message.source.bodyHashes.length, expectedNames.length, `${label} bodyHashes 与条目同序同数`)
}
/** 可见面里还剩几条目录消息的 seq（压缩遮罩后应为 0，补发后应为 1）。 */
const visibleCatalogSeqs = (stage) => stage.session.surface.nodes.filter((seq) => {
  const event = stage.session.eventAt(seq)
  return event !== undefined && event !== null
    && event.type === 'user/message'
    && event.data !== undefined && event.data !== null
    && event.data.source !== undefined && event.data.source !== null
    && event.data.source.kind === SESSION_CATALOG_KIND
})

/* -------------------------------------------------------------------------- */
/* 1) 20 轮长会话：3 个技能交替命中，目录 ≤ catalogMaxSkills、锚点仍可重取       */
/* -------------------------------------------------------------------------- */
await check('#1 20轮三技能交替：目录 3 版且 ≤5 条、复用回执锚点可对照、末尾 load:true 重取全文', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const b = makeSkill(world, SPECS.B)
  const c = makeSkill(world, SPECS.C)
  const skills = [a, b, c]
  const bodies = Object.fromEntries(skills.map((skill) => [skill.slug, readSkillBySlug(world.dataDir, skill.slug).body]))
  const stage = world.stage('r3-long-20')
  const order = []
  while (order.length < 20) order.push(SPECS.A, SPECS.B, SPECS.C)

  const outcomes = []
  const publishedCounts = []
  for (let index = 0; index < 20; index += 1) {
    const round = index + 1
    const spec = order[index]
    stage.turn(round)
    await stage.preStep()
    publishedCounts.push(stage.published.length)
    const out = stage.call({ skill: spec.slug })
    if (out.mode === 'skill-reuse') {
      outcomes.push('reuse')
      // §3.4 复用回执：≤400 字、锚点仍是正文三条二级标题、重取指引还在。
      const receiptText = JSON.stringify(out)
      assert.ok(receiptText.length <= 400, `第 ${round} 轮复用回执必须 ≤400 字，实际 ${receiptText.length}`)
      assert.deepEqual(out.anchors, ANCHORS, `第 ${round} 轮锚点必须是正文二级标题原文`)
      for (const anchor of out.anchors) {
        assert.ok(bodies[spec.slug].includes(`${anchor}\n`), `第 ${round} 轮锚点 ${anchor} 必须能在正文里对得上`)
      }
      assert.ok(String(out.note || '').includes('load:true'), `第 ${round} 轮回执要带重取指引`)
      assert.equal(out.reused.chars, bodies[spec.slug].length, `第 ${round} 轮回执的 chars 是全文长度`)
      // 复用回执里的「第几回合给过全文」仍指向本技能首给那一轮，不被后续命中改写。
      assert.equal(out.reused.turn, (index % 3) + 1, `第 ${round} 轮回执的 turn 应指向本技能首给回合`)
    } else {
      outcomes.push(out.give.state)
      assert.ok(out.skill.body.includes(spec.marker), `第 ${round} 轮首给必须给全文`)
    }
  }
  assert.deepEqual(outcomes.slice(0, 3), ['first', 'first', 'first'], '前 3 轮各技能首给全文')
  assert.ok(outcomes.slice(3).every((item) => item === 'reuse'), '第 4 轮起全是复用，不重复发全文')
  // 目录发布节奏：集合稳定后 17 步复用不得重发（LRU 移位不算变化）。
  assert.deepEqual(publishedCounts, [0, 1, 2, 3, ...Array.from({ length: 16 }, () => 3)], '目录只在集合 1→2→3 时各发一版')

  // §3.3 / §5：目录只在技能集合变化时发（1 条 → 2 条 → 3 条），之后 17 步不再重发。
  assert.equal(stage.published.length, 3, '20 轮里目录只在集合变化时发 3 版')
  assert.deepEqual(stage.published.map((item) => item.message.source.entries.length), [1, 2, 3])
  assert.equal(stage.published[0].message.source.update, undefined, '首发不写 update')
  assert.deepEqual(stage.published.slice(1).map((item) => item.message.source.update), [true, true], '集合变化是整份替换')
  const last = stage.published[2].message
  const expectedNames = skills.map((skill) => `engram:${skill.slug}`)
  assertCatalogEntries(last, expectedNames, '长会话末版目录')
  assert.equal(last.source.entries.length, 3, '3 个技能都应留在目录里（未到 catalogMaxSkills=5）')
  assert.ok(last.source.entries.length <= world.config.catalogMaxSkills, '目录条目不得超过 catalogMaxSkills=5')
  for (const marker of [SPECS.A.marker, SPECS.B.marker, SPECS.C.marker]) assertNoBodyLeak(JSON.stringify(last), marker, '长会话目录')
  assertNoAbsolutePath(JSON.stringify(last), world.dataDir, '长会话目录')
  for (const [index, item] of stage.published.entries()) {
    assert.ok(item.message.source.entries.length <= world.config.catalogMaxSkills, `第 ${index + 1} 版目录条目超上限`)
  }

  // 会话稳定后再跑一步：目录可见且 digest 未变 → 不重发。
  stage.turn(21)
  const settled = await stage.preStep()
  assert.equal(settled.out, settled.decision, '第 21 步目录未变，不得重发')
  assert.equal(stage.published.length, 3)

  // 锚点仍可重取：长会话后按 load:true 强制重给全文（§3.5）。
  const reloaded = stage.call({ skill: a.slug, load: true })
  assert.equal(reloaded.mode, 'skill')
  assert.equal(reloaded.give.state, 'regive', 'load:true 走重给')
  assert.equal(reloaded.give.reason, 'load')
  assert.ok(reloaded.skill.body.includes(SPECS.A.marker), '重取必须拿回全文')
  assert.ok(reloaded.skill.body.length > 400)

  // 计量：20 条命中 + 1 条重取；全部同一会话短哈希；catalogSize 与实际目录一致。
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 21, '20 轮命中 + 1 次重取各记一条 usage')
  assert.deepEqual(rows.slice(0, 3).map((row) => row.reused), ['first', 'first', 'first'])
  assert.equal(rows.filter((row) => row.reused === 'reuse').length, 17)
  assert.equal(rows[rows.length - 1].reused, 'regive')
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r3-long-20'), 'usage 只落 8 位会话短哈希')
    assert.ok(row.catalogSize <= world.config.catalogMaxSkills)
    assert.ok(row.chars > 0)
  }
  assert.deepEqual(rows.slice(0, 3).map((row) => row.catalogSize), [1, 2, 3], 'catalogSize 随命中增长')
  assert.ok(rows.slice(3).every((row) => row.catalogSize === 3), '后续复用时 catalogSize 稳定在 3')
})

/* -------------------------------------------------------------------------- */
/* 2) 连续两次压缩：第一次遮目录、第二次遮补发后的新目录                         */
/* -------------------------------------------------------------------------- */
await check('#2 连续两次压缩（遮首发目录、再遮补发目录）：两次都各补发一版 update:true 目录', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const stage = world.stage('r3-double-compact')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')

  stage.turn(2)
  const firstPublish = await stage.preStep()
  assert.equal(firstPublish.added, 1, '命中后发首发目录')
  const firstCatalog = stage.published[0]
  assert.equal(firstCatalog.message.source.update, undefined)

  // 第一次压缩：把首发目录的 seq 移出可见面（日志里仍在）。
  stage.hide([firstCatalog.seq])
  assert.ok(stage.session.eventAt(firstCatalog.seq), '首发目录在日志里仍可读')
  assert.ok(!stage.session.surface.nodes.includes(firstCatalog.seq))
  assert.equal(visibleCatalogSeqs(stage).length, 0, '压缩后可见面里一条目录都没有')

  stage.turn(3)
  const secondPublish = await stage.preStep()
  assert.equal(secondPublish.added, 1, '第一次压缩后要补发目录')
  const secondCatalog = stage.published[1]
  assert.equal(secondCatalog.message.source.update, true, '补发是整份替换')
  assertCatalogEntries(secondCatalog.message, [`engram:${a.slug}`], '第一次补发目录')
  assert.ok(secondCatalog.seq > firstCatalog.seq, '补发要落在新 seq')
  assert.ok(stage.session.surface.nodes.includes(secondCatalog.seq), '补发目录在可见面里')
  assert.deepEqual(visibleCatalogSeqs(stage), [secondCatalog.seq], '可见面里恢复成正好一条目录')
  // 补发目录不改变正文的可见性：工具结果仍在可见面 → 再命中仍走复用。
  const afterFirstRepublish = stage.call({ skill: a.slug })
  assert.equal(afterFirstRepublish.mode, 'skill-reuse', '补发目录不该让正文变成重给')
  assert.ok(JSON.stringify(afterFirstRepublish).length <= 400)
  assert.deepEqual(afterFirstRepublish.anchors, ANCHORS)

  // 第二次压缩：把「补发后的新目录」也移出可见面。
  stage.hide([secondCatalog.seq])
  assert.ok(stage.session.eventAt(secondCatalog.seq), '补发目录在日志里仍可读')
  assert.ok(!stage.session.surface.nodes.includes(secondCatalog.seq))
  assert.equal(visibleCatalogSeqs(stage).length, 0, '第二次压缩后可见面里又是一条目录都没有')

  stage.turn(4)
  const thirdPublish = await stage.preStep()
  assert.equal(thirdPublish.added, 1, '第二次压缩后要再补发目录')
  const thirdCatalog = stage.published[2]
  assert.equal(thirdCatalog.message.source.update, true, '第二次补发同样是整份替换')
  assertCatalogEntries(thirdCatalog.message, [`engram:${a.slug}`], '第二次补发目录')
  assert.ok(thirdCatalog.seq > secondCatalog.seq)
  assert.ok(stage.session.surface.nodes.includes(thirdCatalog.seq))
  assert.deepEqual(visibleCatalogSeqs(stage), [thirdCatalog.seq], '可见面里又恢复成正好一条目录')
  assert.equal(stage.catalogEvents().length, 3, '日志里应有三条目录事件（被遮罩的仍留在日志）')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三版目录消息 id 互不相同')
  for (const item of stage.published.slice(1)) {
    assert.ok(item.message.content[0].text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'), '替换文案要明说旧名单作废')
  }

  // 新目录可见 → 下一步不再重复。
  stage.turn(5)
  const settled = await stage.preStep()
  assert.equal(settled.out, settled.decision)
  assert.equal(stage.published.length, 3)

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse'], '两次压缩不改变命中三态记账')
})

/* -------------------------------------------------------------------------- */
/* 3) 技能从库里删掉：目录剔除该条并重发                                        */
/* -------------------------------------------------------------------------- */
await check('#3 技能被 forgetSkill 删掉后：目录剔除该条并整份重发，下一步不再重复', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const b = makeSkill(world, SPECS.B)
  const stage = world.stage('r3-deleted-skill')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  stage.turn(2)
  await stage.preStep()
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(3)
  const bothPublish = await stage.preStep()
  assert.equal(bothPublish.added, 1)
  assertCatalogEntries(stage.published[1].message, [`engram:${a.slug}`, `engram:${b.slug}`], '删除前目录')

  // 从技能库里删掉 B（等价于控制台/exp_forget 真删）。
  const forgotten = forgetSkill(world.dataDir, b.slug)
  assert.equal(forgotten.deleted, true)
  assert.equal(readSkillBySlug(world.dataDir, b.slug), null, '前置：B 已不在库里')
  assert.ok(skillSessionOf('r3-deleted-skill').skills.has(b.slug), '前置：注册表里仍记着 B（剔除来自磁盘读不到，不是注册表淘汰）')
  // 删库后按名字再取必须明确报错，不静默退回普通召回（§3.5）。
  const gone = stage.call({ skill: b.slug })
  assert.deepEqual(gone, { error: 'no-such-skill', tried: b.slug })

  // 下一步：注册表里仍有 B，但快照读不到正文 → 目录剔除 B 并重发。
  stage.turn(4)
  const republish = await stage.preStep()
  assert.equal(republish.added, 1, '技能被删后目录集合变了，必须重发')
  const message = stage.published[2].message
  assert.equal(message.source.update, true, '删条也是整份替换')
  assertCatalogEntries(message, [`engram:${a.slug}`], '删除后的目录')
  assert.deepEqual(message.source.bodyHashes, [bodyHashOf(readSkillBySlug(world.dataDir, a.slug).body)], '保留条目的正文指纹要按当前正文重算')
  assert.equal(message.source.entries[0].description, SPECS.A.description, '保留条目的描述要重新从技能库读')
  assert.ok(!JSON.stringify(message).includes(`engram:${b.slug}`), '被删技能不得留在目录里')
  assert.ok(message.content[0].text.includes('经验库技能清单已更新'), '替换文案')
  assert.ok(!message.content[0].text.includes(SPECS.B.marker), '目录不带被删技能的正文')
  assertNoAbsolutePath(JSON.stringify(message), world.dataDir, '删除后目录')

  // 下一步：新目录可见且 digest 一致 → 不再重复。
  stage.turn(5)
  const settled = await stage.preStep()
  assert.equal(settled.out, settled.decision)
  assert.equal(stage.published.length, 3)

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug], '删库前两次命中照常记账')
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2])
})

/* -------------------------------------------------------------------------- */
/* 4) 目录还在可见面但 source.entries 被改坏（null）→ 下一步自愈重发             */
/* -------------------------------------------------------------------------- */
await check('#4 目录在可见面但 entries 被改坏为 null：下一步自愈重发可用目录，之后不再重复', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const stage = world.stage('r3-corrupt-entries')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  stage.turn(2)
  const publish = await stage.preStep()
  assert.equal(publish.added, 1)
  const broken = stage.published[0]
  assert.equal(broken.message.source.entries.length, 1)

  // 只改坏日志副本的 source.entries（模拟宿主/中间层把结构写坏）；消息仍在可见面。
  stage.corruptSource(broken.seq, { entries: null })
  const brokenEvent = stage.session.eventAt(broken.seq)
  assert.equal(brokenEvent.data.source.entries, null)
  assert.equal(brokenEvent.data.source.kind, SESSION_CATALOG_KIND)
  assert.ok(stage.session.surface.nodes.includes(broken.seq), '坏目录仍在可见面里（与「被压缩遮罩」区分开）')

  // 下一步：entries 不可读 → digest 判不出来 → 自愈重发一份完整目录。
  stage.turn(3)
  const healed = await stage.preStep()
  assert.equal(healed.added, 1, '目录结构被改坏后必须自愈重发')
  assert.equal(stage.published.length, 2)
  const repair = stage.published[1].message
  assertCatalogEntries(repair, [`engram:${a.slug}`], '自愈重发目录')
  assert.ok(stage.published[1].seq > broken.seq, '自愈要发一条新消息，不修改坏消息')
  assert.deepEqual(repair.source.bodyHashes, [bodyHashOf(readSkillBySlug(world.dataDir, a.slug).body)], '自愈目录的正文指纹从技能库重算')
  assert.equal(repair.source.entries[0].description, SPECS.A.description, '重发目录的描述必须重新从技能库读')
  assert.ok(repair.content[0].text.includes(`engram:${a.slug}`))
  assert.ok(repair.content[0].text.includes('engram_recall'), '重发文案要带取正文指引')
  assertNoBodyLeak(JSON.stringify(repair), SPECS.A.marker, '自愈重发目录')
  assertNoAbsolutePath(JSON.stringify(repair), world.dataDir, '自愈重发目录')
  assert.ok(stage.session.surface.nodes.includes(stage.published[1].seq), '自愈目录要进可见面')
  // 自愈不修旧日志：坏的那条保持原样（宿主历史不可改，只能追加正确目录覆盖）。
  assert.equal(stage.session.eventAt(broken.seq).data.source.entries, null, '坏日志保持原样，自愈靠追加新目录')

  // 自愈后再下一步：新目录可见且 digest 一致 → 不再重复。
  stage.turn(4)
  const settled = await stage.preStep()
  assert.equal(settled.out, settled.decision, '自愈后不得每步重复重发')
  assert.equal(stage.published.length, 2)

  // 自愈目录仍可支撑正文复用（工具结果未被遮罩）。
  const reused = stage.call({ skill: a.slug })
  assert.equal(reused.mode, 'skill-reuse', '目录自愈不影响正文三态')
  assert.deepEqual(reused.anchors, ANCHORS)
})

/* -------------------------------------------------------------------------- */
/* 5) 两会话交替命中同一技能：首给/复用计数与目录互不影响                        */
/* -------------------------------------------------------------------------- */
await check('#5 两会话交替命中同一技能：各自首给一次、计数与目录互不影响', async () => {
  const world = newWorld()
  const x = makeSkill(world, SPECS.A)
  const y = makeSkill(world, SPECS.D)
  const xBody = readSkillBySlug(world.dataDir, x.slug).body
  const alpha = world.stage('r3-sess-alpha')
  const beta = world.stage('r3-sess-beta')

  // 会话 A 第一次命中：首给全文。
  alpha.turn(1)
  const alphaStep1 = await alpha.preStep()
  assert.equal(alphaStep1.out, alphaStep1.decision, 'A 还没命中过，pre-step 原样放行')
  const alphaFirst = alpha.call({ skill: x.slug })
  assert.equal(alphaFirst.give.state, 'first')

  // 会话 B 第一次命中同一技能：注册表按 sessionId 分桶 → 仍必须首给，不能复用 A 的记录。
  beta.turn(1)
  const betaStep1 = await beta.preStep()
  assert.equal(betaStep1.out, betaStep1.decision, 'B 的注册表仍是空的，不得替 A 发目录')
  assert.equal(beta.published.length, 0)
  const betaFirst = beta.call({ skill: x.slug })
  assert.equal(betaFirst.give.state, 'first', '另一个会话命中过，不能把 B 判成复用')
  assert.ok(betaFirst.skill.body.includes(SPECS.A.marker))

  // 两边各自下一步：各发自己的目录（同一技能，各 1 条）。
  alpha.turn(2)
  const alphaPublish = await alpha.preStep()
  assert.equal(alphaPublish.added, 1)
  const alphaReuse = alpha.call({ skill: x.slug })
  assert.equal(alphaReuse.mode, 'skill-reuse')
  assert.equal(alphaReuse.reused.turn, 1, 'A 的复用回执记 A 自己的回合')

  beta.turn(2)
  const betaPublish = await beta.preStep()
  assert.equal(betaPublish.added, 1)
  // 两个会话各发各的目录消息（同一技能、内容相同，但消息 id 与日志条目互不相同）。
  assert.equal(alpha.published[0].message.id !== beta.published[0].message.id, true, '两个会话不得共用同一条目录消息')
  assert.equal(alpha.catalogEvents().length, 1, 'A 的日志里只有 A 的一条目录')
  assert.equal(beta.catalogEvents().length, 1, 'B 的日志里只有 B 的一条目录')
  assert.equal(alpha.session.eventAt(alpha.published[0].seq).data.source.kind, SESSION_CATALOG_KIND)
  assert.equal(beta.session.eventAt(beta.published[0].seq).data.source.kind, SESSION_CATALOG_KIND)
  const betaReuse = beta.call({ skill: x.slug })
  assert.equal(betaReuse.mode, 'skill-reuse')
  assert.equal(betaReuse.reused.turn, 1, 'B 的复用回执也记自己第 1 回合给过全文')
  assert.deepEqual(betaReuse.anchors, ANCHORS)
  assert.equal(betaReuse.reused.chars, xBody.length)

  // A 再命中第二个技能：只影响 A 的目录（1 → 2 条）。
  alpha.turn(3)
  const alphaStep3 = await alpha.preStep()
  assert.equal(alphaStep3.out, alphaStep3.decision, 'A 目录未变时不得重发')
  const alphaSecond = alpha.call({ skill: y.slug })
  assert.equal(alphaSecond.give.state, 'first')
  alpha.turn(4)
  const alphaRepublish = await alpha.preStep()
  assert.equal(alphaRepublish.added, 1)
  assertCatalogEntries(alpha.published[1].message, [`engram:${x.slug}`, `engram:${y.slug}`], 'A 的第二版目录')
  assert.equal(alpha.published[1].message.source.update, true)

  // B 的目录不受 A 新增技能影响：仍 1 条，且下一步不重发。
  beta.turn(3)
  const betaStep3 = await beta.preStep()
  assert.equal(betaStep3.out, betaStep3.decision, 'A 的目录变化不得让 B 重发')
  assert.equal(beta.published.length, 1)
  assertCatalogEntries(beta.published[0].message, [`engram:${x.slug}`], 'B 的目录')
  assert.ok(!JSON.stringify(beta.published[0].message).includes(`engram:${y.slug}`), 'B 的目录不得出现 A 独有的技能')

  // 注册表分桶（计划书 §3.1）：两个会话各自一个 state，互不共享。
  const alphaState = skillSessionOf('r3-sess-alpha')
  const betaState = skillSessionOf('r3-sess-beta')
  assert.notEqual(alphaState, betaState, '两个会话不得共享同一个注册表 state')
  assert.equal(alphaState.skills.size, 2, 'A 的注册表记 2 个技能')
  assert.equal(betaState.skills.size, 1, 'B 的注册表只记 1 个技能')
  assert.ok(betaState.skills.has(x.slug) && !betaState.skills.has(y.slug))

  // usage 按会话短哈希分开：A 三条、B 两条，catalogSize 各自算。
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 5)
  const alphaRows = rows.filter((row) => row.session === sessionHashOf('r3-sess-alpha'))
  const betaRows = rows.filter((row) => row.session === sessionHashOf('r3-sess-beta'))
  assert.equal(alphaRows.length, 3)
  assert.equal(betaRows.length, 2)
  assert.deepEqual(alphaRows.map((row) => row.reused), ['first', 'reuse', 'first'])
  assert.deepEqual(betaRows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(alphaRows.map((row) => row.catalogSize), [1, 1, 2], 'A 的 catalogSize 只随自己的命中增长')
  assert.deepEqual(betaRows.map((row) => row.catalogSize), [1, 1], 'B 的 catalogSize 不受 A 影响')
  assert.deepEqual(alphaRows.map((row) => row.skill), [x.slug, x.slug, y.slug])
  assert.deepEqual(betaRows.map((row) => row.skill), [x.slug, x.slug])
  assert.notEqual(sessionHashOf('r3-sess-alpha'), sessionHashOf('r3-sess-beta'))
})

for (const base of TEMP_DIRS) {
  try {
    fs.rmSync(base, { recursive: true, force: true })
  } catch {}
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
