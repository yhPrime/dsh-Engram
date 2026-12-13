/**
 * 迭代 R7 · 模拟真实使用（2026-11-16）
 *
 * 按任务单给的五个角度演真实长跑剧本，剧本与断言相对既有
 * `iter-simuse.test.mjs` / `iter-r2..r6-simuse.test.mjs` **全部换新**（见每例注释里的「本轮新角度」）：
 *
 * 1. 20 轮 3 技能交替之后，对每个技能 `engram_recall({skill, load:true})` 重取全文 →
 *    复用计数不重置（giveCount 递增）、回执回合改指向重取回合；再把三版目录**一次性全遮**
 *    → 补发第 4 版 update:true，条目仍 3 条且 bodyHashes 按库重算。
 * 2. 连续两次压缩**只遮目录、不动正文结果**、正文全程不变：三版目录 digest 完全相同，
 *    但 v2/v3 都必须补发（补发由 `surface.nodes` 驱动，不靠 digest 兜底）；命中始终是复用。
 * 3. 一次删掉两个已命中技能（3→1）：只补发**一版**（不是两版），条目/bodyHashes 按库重算，
 *    目录不抖动；剩余技能仍复用且锚点不变；被删的两个按名重取明确 no-such-skill。
 * 4. 最新目录 entries=null（可见面里还有更早一版有效目录）：下一步自愈重发、坏日志原样；
 *    自愈版再被遮罩 → 必须走**替换语义**（update:true）再补一版，条目仍按库重算。
 * 5. 两会话交替命中同一技能：回合归属、giveCount、目录互不影响（A 走 load:true 后
 *    giveCount=2 而 B 仍为 1；A 重发目录不动 B 的目录消息）。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`：
 * §3.1 注册表、§3.2 目录条目与两套文案、§3.3 可见面补发（update:true）、
 * §3.4 三态（首给全文 / 复用 ≤400 字 + 3 条锚点 / 重给全文）、§3.5 重取与 no-such-skill、
 * §3.6 计量、§5 配置项默认值。
 *
 * 会话是手搓的：`seq` 单调递增、每 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里仍在，对应宿主 shadowedSeqs）。
 * 目录入日志按 JSON 深拷贝（模拟宿主序列化），第 4 例在日志副本上改坏数据。
 *
 * Run: node kernel/tests/iter-r7-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  catalogDigestOf,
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r7-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/**
 * 正文 >400 字、恰好三条二级标题；每个技能的标题不同，
 * 这样复用回执的锚点必须逐条对上自己的正文，张冠李戴就会红。
 */
const makeBody = (spec) => [
  '# 何时用',
  `遇到 ${spec.marker} 场景时按本技能做。`,
  '',
  spec.headings[0],
  `- 先读 ${spec.marker} 的正文再动手`,
  `- 细节原文：${'细'.repeat(400)}-${spec.marker}`,
  '',
  spec.headings[1],
  `- 别拿清单猜 ${spec.marker} 的步骤`,
  '',
  spec.headings[2],
  `- 做完按 ${spec.marker} 验收`,
  '',
].join('\n')

const SPECS = {
  A: {
    slug: 'r7-sim-a',
    name: 'R7 长会话 PowerShell 写入',
    description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号',
    triggers: ['ps1'],
    marker: 'R7SIMA1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  },
  B: {
    slug: 'r7-sim-b',
    name: 'R7 长会话研学课 PPT',
    description: '做研学课 PPT 先定主题色再排版，标题字号压一档',
    triggers: ['ppt'],
    marker: 'R7SIMB2',
    headings: ['## 排版顺序', '## 字号', '## 交付'],
  },
  C: {
    slug: 'r7-sim-c',
    name: 'R7 长会话 Excel 清洗',
    description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数',
    triggers: ['xlsx'],
    marker: 'R7SIMC3',
    headings: ['## 清洗顺序', '## 校验', '## 回滚'],
  },
}

const makeSkill = (dataDir, spec) => createSkill(dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r7_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
})

/**
 * 一个数据目录 + 真实的 `agent/pre-step` 钩子 + 真实的 `engram_recall`，可挂多个伪造会话。
 * 注册表按 sessionId 分桶，只共享技能库（dataDir）。
 */
function newWorld(options = {}) {
  const dataDir = newDataDir()
  resetSkillSessions()
  const config = { catalogMaxSkills: 5, catalogDescriptionChars: 300, ...(options.config || {}) }
  const hook = createSkillCatalogHook({ config: { skillCatalog: true, ...config }, dataDirOf: () => dataDir, audit: () => {} })
  const recall = buildTools((definition) => definition, { dataDir, ...config }).find((item) => item.name === 'engram_recall')
  assert.ok(recall, 'engram_recall 工具必须存在')
  const stages = new Map()
  return {
    dataDir,
    config,
    hook,
    recall,
    state(sessionId) {
      return skillSessionOf(sessionId, { maxGiven: config.catalogMaxSkills })
    },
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
        session,
        events,
        published,
        lastResultSeq: null,
        turn(number) {
          append({ type: 'turn/start', data: { turn: number } })
          append({ type: 'user/message', data: { source: { kind: 'user' }, content: [] } })
        },
        /** 跑真实 `agent/pre-step`；宿主把新目录消息追加进日志（深拷贝）并进可见面。 */
        async preStep() {
          const decision = { messages: [{ id: `keep-${session.seq}` }] }
          const out = await hook.listener({ agent: { id: sessionId, session } }, () => decision)
          const before = published.length
          for (const message of Array.isArray(out && out.messages) ? out.messages : []) {
            if (message === null || message === undefined || message.source === undefined || message.source === null) continue
            if (message.source.kind !== SESSION_CATALOG_KIND) continue
            if (committed.has(message.id)) continue
            committed.add(message.id)
            append({
              type: 'user/message',
              data: {
                source: JSON.parse(JSON.stringify(message.source)),
                content: JSON.parse(JSON.stringify(message.content)),
                role: message.role,
              },
            })
            published.push({ message, seq: session.seq - 1 })
          }
          return { decision, out, added: published.length - before }
        },
        /** 调真实 `engram_recall`；工具结果落在 `session.seq`（= 注册表 givenAt）。 */
        call(args) {
          const out = recall.execute(args, { agent: { id: sessionId, session } })
          stage.lastResultSeq = session.seq
          append({ type: 'tool/result', data: { tool: 'engram_recall', value: out } })
          return out
        },
        hide(seqs) {
          const hidden = new Set(seqs)
          session.surface.nodes = session.surface.nodes.filter((seq) => !hidden.has(seq))
        },
        /** 改坏日志副本上的目录消息（模拟宿主/中间层写坏数据）。 */
        tamper(seq, mutate) {
          const event = events[seq]
          assert.ok(event, `seq ${seq} 必须有日志事件`)
          assert.equal(event.type, 'user/message')
          assert.equal(event.data.source.kind, SESSION_CATALOG_KIND)
          mutate(event.data.source, event)
        },
        catalogEvents() {
          return events.filter((event) => event !== undefined && event !== null
            && event.type === 'user/message'
            && event.data !== undefined && event.data !== null
            && event.data.source !== undefined && event.data.source !== null
            && event.data.source.kind === SESSION_CATALOG_KIND)
        },
        visibleCatalogSeqs() {
          return session.surface.nodes.filter((seq) => {
            const event = stage.events[seq]
            return event !== undefined && event !== null
              && event.type === 'user/message'
              && event.data !== undefined && event.data !== null
              && event.data.source !== undefined && event.data.source !== null
              && event.data.source.kind === SESSION_CATALOG_KIND
          })
        },
      }
      stages.set(sessionId, stage)
      return stage
    },
  }
}

const CATALOG_ENTRY_KEYS = ['description', 'name']
const entryNames = (message) => message.source.entries.map((entry) => entry.name)
const bodyOf = (dataDir, slug) => readSkillBySlug(dataDir, slug).body
const digestOfMessage = (message) => catalogDigestOf({ entries: message.source.entries, bodyHashes: message.source.bodyHashes })

/** 目录形状（§3.2）：role/form/id/engram 前缀/条目只有 name+description/bodyHashes 同数。 */
function assertCatalogShape(message, expectedNames, options = {}) {
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(message.source.form, 'catalog')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 8, '目录消息要有 id')
  if (options.update === true) assert.equal(message.source.update, true, '替换目录必须带 update:true')
  if (options.update === false) assert.equal(message.source.update, undefined, '首发不写 update')
  assert.ok(Array.isArray(message.source.entries), '目录条目必须是数组')
  assert.deepEqual(entryNames(message), expectedNames, '目录条目集合/顺序')
  for (const entry of message.source.entries) {
    assert.deepEqual(Object.keys(entry).sort(), CATALOG_ENTRY_KEYS, '条目只有 name + description')
    assert.ok(entry.name.startsWith('engram:'), '条目名带 engram: 前缀')
    assert.ok(entry.description.length <= 300, '描述截断到 catalogDescriptionChars=300')
  }
  assert.equal(message.source.bodyHashes.length, expectedNames.length, 'bodyHashes 与条目同数')
  const text = message.content[0].text
  assert.ok(text.includes('<system-reminder>') && text.includes('</system-reminder>'), '目录要有 system-reminder 包裹')
  assert.ok(text.includes('engram_recall'), '目录文案必须带取正文指引')
  for (const marker of options.markers || []) {
    assert.ok(!JSON.stringify(message).includes(marker), `目录不得含正文细节 ${marker}`)
  }
  if (options.dataDir !== undefined) {
    assert.ok(!JSON.stringify(message).includes(options.dataDir), '目录不得含绝对路径')
  }
  return text
}

/** 目录体量上限（§5：默认 5），且条目按 name 字典序、bodyHashes 按当前正文算。 */
function assertCatalogBodyDerived(message, dataDir) {
  const names = entryNames(message)
  assert.deepEqual(names, names.slice().sort(), '目录条目必须按 name 字典序')
  assert.ok(names.length <= 5, '目录条目不得超过 catalogMaxSkills=5')
  names.forEach((name, index) => {
    const body = bodyOf(dataDir, name.slice('engram:'.length))
    assert.equal(message.source.bodyHashes[index], bodyHashOf(body), `bodyHashes[${index}] 要按当前正文计算`)
  })
}

const sortedNames = (specs) => specs.map((spec) => `engram:${spec.slug}`).sort()

/* -------------------------------------------------------------------------- */
/* 1) 20 轮 3 技能交替 → load:true 重取链 → 三版目录全遮后补发第 4 版            */
/* -------------------------------------------------------------------------- */
await check('R7-1 20轮3技能：目录3版≤5、锚点按技能；load重取全文不重置复用计数；三版全遮后补发第4版且bodyHashes按库重算', async () => {
  const world = newWorld()
  assert.equal(world.config.catalogMaxSkills, 5, '前置：§5 默认上限就是 5')
  const specs = [SPECS.A, SPECS.B, SPECS.C]
  for (const spec of specs) makeSkill(world.dataDir, spec)
  const bodies = Object.fromEntries(specs.map((spec) => [spec.slug, bodyOf(world.dataDir, spec.slug)]))
  for (const spec of specs) assert.ok(bodies[spec.slug].length > 400, '前置：正文要够长，才能区分全文与短回执')

  const stage = world.stage('r7-long-20')
  const firstTurnOf = {}
  const reuseReceipts = []
  for (let round = 1; round <= 20; round += 1) {
    const spec = specs[(round - 1) % specs.length]
    stage.turn(round)
    const step = await stage.preStep()
    if (round === 1) {
      assert.equal(step.added, 0, '第 1 轮注册表为空，不发目录')
    } else if (round <= 4) {
      assert.equal(step.added, 1, `第 ${round} 轮首次出现新技能，要发一版目录`)
    } else {
      assert.equal(step.added, 0, `第 ${round} 轮只是复用，集合没变 → 不得重发目录`)
      assert.equal(step.out, step.decision, `第 ${round} 轮应原样放行`)
    }
    const out = stage.call({ skill: spec.slug })
    if (round <= 3) {
      assert.equal(out.give.state, 'first', `第 ${round} 轮该技能本会话没给过 → 全文`)
      assert.ok(out.skill.body.includes(spec.marker))
      firstTurnOf[spec.slug] = round
      continue
    }
    assert.equal(out.mode, 'skill-reuse', `第 ${round} 轮应走复用短回执`)
    assert.ok(JSON.stringify(out).length <= 400, `第 ${round} 轮复用回执必须 ≤400 字，实际 ${JSON.stringify(out).length}`)
    assert.equal(out.reused.turn, firstTurnOf[spec.slug], '回执指向该技能自己首给全文的回合')
    assert.equal(out.reused.chars, bodies[spec.slug].length, '回执 chars 是全文长度')
    assert.deepEqual(out.anchors, spec.headings, '锚点必须是**该技能**正文的三条二级标题')
    for (const anchor of out.anchors) assert.ok(bodies[spec.slug].includes(`${anchor}\n`), `锚点 ${anchor} 要能在正文里对上`)
    reuseReceipts.push(out)
  }
  assert.equal(reuseReceipts.length, 17, '20 轮里第 4 轮起都是复用')
  assert.equal(stage.published.length, 3, '集合只变 3 次 → 只 3 版目录')
  assert.deepEqual(stage.published.map((item) => item.message.source.entries.length), [1, 2, 3])
  assert.deepEqual(entryNames(stage.published[2].message), sortedNames(specs))
  assert.equal(stage.published[0].message.source.update, undefined, '首发不写 update')
  for (const item of stage.published.slice(1)) assert.equal(item.message.source.update, true, '集合变化必须整份替换')
  assert.ok(stage.published[2].message.source.entries.length <= world.config.catalogMaxSkills, '条目 ≤ catalogMaxSkills')
  const reusesBefore = { [SPECS.A.slug]: 6, [SPECS.B.slug]: 6, [SPECS.C.slug]: 5 }

  /* 本轮新角度①：20 轮后逐个 load:true 重取全文 —— 三态回到全文，但复用计数保留。 */
  const loadReasons = []
  for (let index = 0; index < specs.length; index += 1) {
    const spec = specs[index]
    stage.turn(21 + index)
    assert.equal((await stage.preStep()).added, 0, 'load 重取不得触发目录重发（digest 未变）')
    const again = stage.call({ skill: spec.slug, load: true })
    assert.equal(again.mode, 'skill', `load:true 必须给全文（${spec.slug}）`)
    assert.equal(again.give.state, 'regive', '§3.4 重给')
    assert.equal(again.give.reason, 'load', 'load:true 归因 load，不是 shadowed')
    assert.equal(again.skill.body, bodies[spec.slug], '重给的正文必须是完整原文')
    assert.ok(again.skill.body.includes(spec.marker))
    loadReasons.push(again.give.reason)
    // 注册表里的复用次数不能被一次“重取全文”清零。
    const entry = world.state('r7-long-20').skills.get(spec.slug)
    assert.equal(entry.reuses, reusesBefore[spec.slug], '前置：20 轮里该技能的复用次数')
    assert.equal(entry.giveCount, 2, '给全文次数 = 首次 + 本次重取')
  }
  assert.deepEqual(loadReasons, ['load', 'load', 'load'])

  /* 重取后再命中 A：仍是复用（正文没变、重取结果仍在可见面），回执指向重取回合。 */
  stage.turn(24)
  assert.equal((await stage.preStep()).added, 0, '重取不改目录内容 → 不得重发')
  const afterLoad = stage.call({ skill: SPECS.A.slug })
  assert.equal(afterLoad.mode, 'skill-reuse', '重取不破坏复用态')
  assert.equal(afterLoad.reused.turn, 21, '回执回合改指最近一次给全文（load 那次）')
  assert.equal(afterLoad.reused.chars, bodies[SPECS.A.slug].length)
  assert.deepEqual(afterLoad.anchors, SPECS.A.headings, '锚点仍能对上正文')
  assert.ok(JSON.stringify(afterLoad).length <= 400, '复用回执仍 ≤400 字')

  /* 本轮新角度①：三版目录一次性全被遮罩 → 必须补发第 4 版整份替换。 */
  const oldSeqs = stage.published.map((item) => item.seq)
  stage.hide(oldSeqs)
  assert.deepEqual(stage.visibleCatalogSeqs(), [], '前置：三版目录都不在可见面')
  stage.turn(25)
  const heal = await stage.preStep()
  assert.equal(heal.added, 1, '可见面一份目录都没有时必须补发')
  assert.equal(stage.published.length, 4, '只补一版，不按旧版数量补')
  const v4 = stage.published[3]
  assert.equal(v4.message.source.update, true, '会话发过目录 → 第 4 版必须是替换语义')
  assertCatalogShape(v4.message, sortedNames(specs), { update: true, markers: specs.map((spec) => spec.marker), dataDir: world.dataDir })
  assertCatalogBodyDerived(v4.message, world.dataDir)
  assert.ok(!oldSeqs.includes(v4.seq), '补发是新消息，seq 不与旧版重复')
  assert.deepEqual(stage.visibleCatalogSeqs(), [v4.seq], '当前可见目录只有第 4 版')
  assert.equal(stage.catalogEvents().length, 4, '日志里 4 条目录事件（旧版仍保留）')
  oldSeqs.forEach((seq, index) => {
    assert.equal(stage.events[seq].data.source.entries.length, index + 1, '旧目录条目不被改写')
  })
  stage.turn(26)
  assert.equal((await stage.preStep()).added, 0, '补发后下一步不得反复重发')

  const rows = readUsage(world.dataDir, 200)
  assert.equal(rows.length, 24, '3 次首给 + 17 次复用 + 3 次 load 重取 + 1 次复用')
  assert.deepEqual(rows.slice(0, 3).map((row) => row.reused), ['first', 'first', 'first'])
  assert.deepEqual(rows.slice(3, 20).map((row) => row.reused), new Array(17).fill('reuse'))
  assert.deepEqual(rows.slice(20, 23).map((row) => row.reused), ['regive', 'regive', 'regive'])
  assert.deepEqual(rows.slice(20, 23).map((row) => row.reuseReason), ['load', 'load', 'load'])
  assert.equal(rows[23].reused, 'reuse')
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r7-long-20'), 'usage 只落 8 位会话短哈希')
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
  }
})

/* -------------------------------------------------------------------------- */
/* 2) 连续两次压缩只遮目录、正文不变：三版 digest 相同仍各补发一版                */
/* -------------------------------------------------------------------------- */
await check('R7-2 连续两次压缩只遮目录（正文不变、正文结果仍可见）：三版目录 digest 完全相同仍各补发 update:true，命中始终复用', async () => {
  const world = newWorld()
  const spec = SPECS.A
  const skill = makeSkill(world.dataDir, spec)
  const fullBody = bodyOf(world.dataDir, spec.slug)
  const stage = world.stage('r7-double-compact')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0, '还没命中过，不发目录')
  assert.equal(stage.call({ skill: skill.slug }).give.state, 'first')

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir })

  /* 第一次压缩：只把目录 seq 移出可见面，正文结果仍在。 */
  stage.hide([v1.seq])
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1, '目录被遮罩后必须补发替换目录')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${spec.slug}`], { update: true, dataDir: world.dataDir })
  const reuse1 = stage.call({ skill: skill.slug })
  assert.equal(reuse1.mode, 'skill-reuse', '只遮目录不遮正文结果 → 命中仍是复用（不是 regive）')

  /* 第二次压缩：把**补发的那版**再移出可见面，正文仍不变。 */
  stage.hide([v2.seq])
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 1, '补发的那版再被遮罩，必须再补一版')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, [`engram:${spec.slug}`], { update: true, dataDir: world.dataDir })
  const reuse2 = stage.call({ skill: skill.slug })
  assert.equal(reuse2.mode, 'skill-reuse', '第二次压缩后命中仍是复用')
  assert.deepEqual(reuse2.anchors, spec.headings)
  assert.ok(JSON.stringify(reuse2).length <= 400)
  assert.equal(reuse2.reused.turn, 1, '复用仍指向第 1 回合给过的全文')

  /* 本轮新角度②：三版内容/digest 完全相同 —— 补发由可见面驱动，不是 digest 差异兜底。 */
  assert.deepEqual(v2.message.source.entries, v1.message.source.entries, '正文不变 → v2 条目与 v1 相同')
  assert.deepEqual(v3.message.source.entries, v1.message.source.entries, '第三次条目仍与首版相同')
  assert.deepEqual(v2.message.source.bodyHashes, v1.message.source.bodyHashes)
  assert.deepEqual(v3.message.source.bodyHashes, v1.message.source.bodyHashes)
  assert.equal(digestOfMessage(v2.message), digestOfMessage(v1.message), 'digest 不变也必须补发（判在不在用 surface.nodes）')
  assert.equal(digestOfMessage(v3.message), digestOfMessage(v1.message), '第二次补发的 digest 也与首版相同')
  assert.equal(v1.message.source.update, undefined, '首发不写 update')
  assert.equal(v2.message.source.update, true)
  assert.equal(v3.message.source.update, true)
  const ids = stage.published.map((item) => item.message.id)
  assert.equal(new Set(ids).size, 3, '三版目录消息 id 互不相同')

  /* 旧版仍在日志里且内容原样；可见面只剩 v3。 */
  assert.equal(stage.catalogEvents().length, 3)
  assert.deepEqual(stage.visibleCatalogSeqs(), [v3.seq])
  assert.deepEqual(stage.events[v1.seq].data.source.entries, v1.message.source.entries, '被遮罩的旧目录不被改写')
  assert.deepEqual(stage.events[v2.seq].data.source.entries, v2.message.source.entries, '第二次被遮罩的目录不被改写')
  assert.ok(v1.seq < v2.seq && v2.seq < v3.seq, '补发严格追加，不插队')

  stage.turn(5)
  assert.equal((await stage.preStep()).added, 0, '补发后下一步不得反复重发')

  const rows = readUsage(world.dataDir, 50)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'reuse'])
  assert.equal(rows[0].bodyHash, bodyHashOf(fullBody), '正文从未变化')
})

/* -------------------------------------------------------------------------- */
/* 3) 一次删掉两个已命中技能（3→1）：只补发一版、目录不抖、剩余技能仍可复用      */
/* -------------------------------------------------------------------------- */
await check('R7-3 一次删两个已命中技能(3→1)：只补一版update:true且条目按库剔除；剩余技能复用/锚点不变、删后目录不抖动', async () => {
  const world = newWorld()
  const [a, b, c] = [makeSkill(world.dataDir, SPECS.A), makeSkill(world.dataDir, SPECS.B), makeSkill(world.dataDir, SPECS.C)]
  const stage = world.stage('r7-delete-two')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  for (const skill of [a, b, c]) assert.equal(stage.call({ skill: skill.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, sortedNames([SPECS.A, SPECS.B, SPECS.C]), { update: false, dataDir: world.dataDir })

  /* 同一回合里连删两个都在注册表里的技能。 */
  assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true)
  assert.equal(forgetSkill(world.dataDir, c.slug).deleted, true)
  stage.turn(3)
  const step = await stage.preStep()
  assert.equal(step.added, 1, '注册表里两个技能没了 → 一次补发一版（不是删一个发一版）')
  assert.equal(stage.published.length, 2, '两个删除只触发一次重发')
  const v2 = stage.published[1]
  const text = assertCatalogShape(v2.message, sortedNames([SPECS.A]), { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v2.message, world.dataDir)
  assert.ok(!text.includes(b.slug), '目录不得再出现被删技能 B')
  assert.ok(!text.includes(c.slug), '目录不得再出现被删技能 C')
  assert.ok(!JSON.stringify(v2.message).includes(b.slug) && !JSON.stringify(v2.message).includes(c.slug), '条目/bodyHashes 都不得残留被删技能')
  assert.equal(v2.message.source.bodyHashes[0], bodyHashOf(bodyOf(world.dataDir, SPECS.A.slug)))

  /* 删库后目录不抖动：连续两步都不再重发（快照按库重读，注册表残留不影响）。 */
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '删库后下一步不得反复重发')
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 0, '再下一步仍不重发')
  assert.equal(stage.catalogEvents().length, 2, '日志里只有首发 + 一版剔除后的目录')

  /* 剩余技能仍按 §3.4 复用，锚点/体量不变；被删技能按名重取明确报错且不记账。 */
  stage.turn(6)
  const reuse = stage.call({ skill: a.slug })
  assert.equal(reuse.mode, 'skill-reuse', '删别的技能不得影响 A 的复用态')
  assert.equal(reuse.reused.turn, 1)
  assert.equal(reuse.reused.chars, bodyOf(world.dataDir, SPECS.A.slug).length)
  assert.deepEqual(reuse.anchors, SPECS.A.headings)
  assert.ok(JSON.stringify(reuse).length <= 400)
  const before = readUsage(world.dataDir, 100).length
  assert.deepEqual(stage.call({ skill: b.slug }), { error: 'no-such-skill', tried: b.slug })
  assert.deepEqual(stage.call({ skill: c.slug }), { error: 'no-such-skill', tried: c.slug })
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, before, 'no-such-skill 不产生 usage 行')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'first', 'reuse'])
})

/* -------------------------------------------------------------------------- */
/* 4) 最新目录 entries=null（更早一版仍可见）：自愈重发；自愈版再遮罩走替换语义   */
/* -------------------------------------------------------------------------- */
await check('R7-4 最新目录entries=null且更早一版仍可见：下一步按库自愈重发、坏日志原样；自愈版再被遮罩必须补一版update:true', async () => {
  const world = newWorld()
  const specs = [SPECS.A, SPECS.B]
  for (const spec of specs) makeSkill(world.dataDir, spec)
  const stage = world.stage('r7-corrupt-latest')
  const expectedNames = sortedNames(specs)

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: SPECS.A.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, sortedNames([SPECS.A]), { update: false, dataDir: world.dataDir })

  assert.equal(stage.call({ skill: SPECS.B.slug }).give.state, 'first')
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1)
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, expectedNames, { update: true, dataDir: world.dataDir })

  /* 本轮新角度④：把**最新**那版的 entries 改坏成 null，更早一版 v1 仍合法且在可见面。 */
  const originalText = v2.message.content[0].text
  stage.tamper(v2.seq, (source) => {
    source.entries = null
  })
  assert.equal(stage.events[v2.seq].data.source.entries, null, '前置：最新目录 entries 已坏')
  assert.ok(stage.session.surface.nodes.includes(v1.seq), '前置：更早一版有效目录仍在可见面')
  assert.ok(stage.session.surface.nodes.includes(v2.seq), '前置：坏目录也在可见面（与压缩遮罩区分）')

  stage.turn(4)
  const heal = await stage.preStep()
  assert.equal(heal.added, 1, '最新目录结构坏掉后必须自愈重发（更早那版条目不完整，不能顶替）')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, expectedNames, { markers: specs.map((spec) => spec.marker), dataDir: world.dataDir })
  assertCatalogBodyDerived(v3.message, world.dataDir)
  assert.ok(v3.seq > v2.seq, '自愈要发新消息，不就地修坏消息')

  /* 坏日志保持原样：entries 仍是 null、正文仍是原来的替换文案。 */
  assert.equal(stage.events[v2.seq].data.source.entries, null, '坏 entries 不被就地修好')
  assert.equal(stage.events[v2.seq].data.content[0].text, originalText, '坏目录正文不被改写')
  assert.deepEqual(entryNames(stage.events[v1.seq].data), entryNames(v1.message), '更早的有效目录也不被改写')

  /* 自愈后稳定一步。 */
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 0, '自愈后下一步不得反复重发')

  /* 本轮新角度④续：自愈版再被压缩遮罩 → 会话确实发过目录 → 必须走替换语义。 */
  stage.hide([v3.seq])
  stage.turn(6)
  const again = await stage.preStep()
  assert.equal(again.added, 1, '自愈版被遮罩后还必须再补一版')
  const v4 = stage.published[3]
  assertCatalogShape(v4.message, expectedNames, { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v4.message, world.dataDir)
  assert.ok(v4.message.content[0].text.includes('经验库技能清单已更新'), '替换文案：替换本会话此前所有同类清单')
  assert.ok(v4.seq > v3.seq)
  assert.notEqual(v4.message.id, v3.message.id, '补发是新消息 id')

  stage.turn(7)
  assert.equal((await stage.preStep()).added, 0, '替换补发后不得反复')
  assert.deepEqual(stage.visibleCatalogSeqs(), [v1.seq, v2.seq, v4.seq], '坏目录/旧目录仍在可见面，当前有效版是 v4')

  const rows = readUsage(world.dataDir, 50)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first'], '自愈/补发都不产生 usage 行')
})

/* -------------------------------------------------------------------------- */
/* 5) 两会话交替命中同一技能：回合归属/giveCount/目录互不影响                     */
/* -------------------------------------------------------------------------- */
await check('R7-5 两会话交替命中同一技能：回合与giveCount各自记账（A load后giveCount=2、B仍1），A重发目录不动B的目录', async () => {
  const world = newWorld()
  const skill = makeSkill(world.dataDir, SPECS.A)
  const fullBody = bodyOf(world.dataDir, skill.slug)
  const alpha = world.stage('r7-twin-alpha')
  const beta = world.stage('r7-twin-beta')
  const twinNames = [`engram:${SPECS.A.slug}`]

  /* A 第 1 回合命中 → first；B 第 3 回合才命中同一技能 → 也必须是 first（注册表按会话分桶）。 */
  alpha.turn(1)
  assert.equal((await alpha.preStep()).added, 0, 'A 还没命中过，不发目录')
  assert.equal(alpha.call({ skill: skill.slug }).give.state, 'first')
  alpha.turn(2)
  assert.equal((await alpha.preStep()).added, 1)
  assertCatalogShape(alpha.published[0].message, twinNames, { update: false, dataDir: world.dataDir })

  beta.turn(3)
  assert.equal((await beta.preStep()).added, 0, 'B 的注册表独立，A 的命中不替 B 发目录')
  const betaFirst = beta.call({ skill: skill.slug })
  assert.equal(betaFirst.give.state, 'first', '另一个会话给过全文不算 B 用过')
  assert.equal(betaFirst.skill.body, fullBody)
  beta.turn(4)
  assert.equal((await beta.preStep()).added, 1)
  assertCatalogShape(beta.published[0].message, twinNames, { update: false, dataDir: world.dataDir })
  assert.notEqual(alpha.published[0].message.id, beta.published[0].message.id, '两会话不共用目录消息')

  /* 各自复用：回执回合是**自己**首给全文的回合，互不串。 */
  alpha.turn(5)
  assert.equal((await alpha.preStep()).added, 0, 'A 目录未变，不得重发')
  const alphaReuse = alpha.call({ skill: skill.slug })
  assert.equal(alphaReuse.mode, 'skill-reuse')
  assert.equal(alphaReuse.reused.turn, 1, 'A 的回执指向 A 的首给回合 1')
  assert.equal(alphaReuse.reused.giveCount, 1)
  assert.deepEqual(alphaReuse.anchors, SPECS.A.headings)

  beta.turn(6)
  assert.equal((await beta.preStep()).added, 0, 'B 目录未变，不得重发')
  const betaReuse = beta.call({ skill: skill.slug })
  assert.equal(betaReuse.mode, 'skill-reuse')
  assert.equal(betaReuse.reused.turn, 3, 'B 的回执指向 B 的首给回合 3（不是 A 的 1）')
  assert.equal(betaReuse.reused.giveCount, 1, 'B 的 giveCount 不受 A 影响')
  assert.deepEqual(betaReuse.anchors, SPECS.A.headings)

  /* A 用 load:true 重取全文 → A 的 giveCount 增到 2，B 不受影响。 */
  alpha.turn(7)
  const alphaLoad = alpha.call({ skill: skill.slug, load: true })
  assert.equal(alphaLoad.give.state, 'regive')
  assert.equal(alphaLoad.give.reason, 'load')
  assert.equal(alphaLoad.skill.body, fullBody)
  alpha.turn(8)
  const alphaAfterLoad = alpha.call({ skill: skill.slug })
  assert.equal(alphaAfterLoad.mode, 'skill-reuse')
  assert.equal(alphaAfterLoad.reused.turn, 7, 'A 的回执改指重取回合')
  assert.equal(alphaAfterLoad.reused.giveCount, 2, 'A 给过两次全文')
  assert.deepEqual(alphaAfterLoad.anchors, SPECS.A.headings)

  beta.turn(9)
  assert.equal((await beta.preStep()).added, 0, 'A 重取全文不得让 B 的目录重发')
  const betaAgain = beta.call({ skill: skill.slug })
  assert.equal(betaAgain.mode, 'skill-reuse')
  assert.equal(betaAgain.reused.turn, 3, 'B 的回合归属仍按 B 自己记')
  assert.equal(betaAgain.reused.giveCount, 1, 'A 的 load 不能让 B 的 giveCount 也变 2')
  assert.equal(alpha.published.length, 1, 'A 的目录仍是首发那一版')
  assert.equal(beta.published.length, 1, 'B 的目录也是首发那一版')

  /* A 的目录被压缩遮罩 → 只 A 补发一版替换目录；B 的目录消息原样。 */
  const betaCatalogJSON = JSON.stringify(beta.published[0].message)
  alpha.hide([alpha.published[0].seq])
  alpha.turn(10)
  const alphaHeal = await alpha.preStep()
  assert.equal(alphaHeal.added, 1, 'A 的目录被遮罩 → A 必须补发')
  assertCatalogShape(alpha.published[1].message, twinNames, { update: true, dataDir: world.dataDir })
  assert.notEqual(alpha.published[1].message.id, alpha.published[0].message.id)
  beta.turn(10)
  assert.equal((await beta.preStep()).added, 0, 'A 压缩目录不得让 B 重发（目录按会话分桶）')
  assert.equal(beta.catalogEvents().length, 1, 'B 的日志里只有自己那一版目录')
  assert.equal(JSON.stringify(beta.published[0].message), betaCatalogJSON, 'B 的目录消息原样未被改动')

  /* 计数按会话分组：各自 giveCount 与 usage 行互不影响。 */
  const alphaEntry = world.state('r7-twin-alpha').skills.get(skill.slug)
  const betaEntry = world.state('r7-twin-beta').skills.get(skill.slug)
  assert.notEqual(world.state('r7-twin-alpha'), world.state('r7-twin-beta'), '两会话注册表是不同对象')
  assert.equal(alphaEntry.giveCount, 2, 'A：首给 + load 重取')
  assert.equal(alphaEntry.reuses, 2, 'A：两次复用')
  assert.equal(betaEntry.giveCount, 1, 'B：只有首给')
  assert.equal(betaEntry.reuses, 2, 'B：两次复用（与 A 无关）')

  const rows = readUsage(world.dataDir, 100)
  const alphaRows = rows.filter((row) => row.session === sessionHashOf('r7-twin-alpha'))
  const betaRows = rows.filter((row) => row.session === sessionHashOf('r7-twin-beta'))
  assert.deepEqual(alphaRows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse'], 'A 自己四条记账')
  assert.deepEqual(betaRows.map((row) => row.reused), ['first', 'reuse', 'reuse'], 'B 自己三条记账')
  assert.equal(alphaRows.length + betaRows.length, rows.length, 'usage 行只属于这两个会话')
  for (const row of rows) assert.equal(row.skill, skill.slug)
  assert.deepEqual(alphaRows.slice(2).map((row) => row.reuseReason), ['load', 'visible'], 'load 行归因 load，之后复用归因 visible')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
