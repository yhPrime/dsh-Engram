/**
 * 迭代 R6 · 模拟真实使用（2026-11-16）
 *
 * 任务单给的五个角度（①20 轮长会话、②连续两次压缩、③删除后剔除并重发、
 * ④目录可见但 entries 坏掉后自愈、⑤两会话交替命中）在 R2–R5 的 simuse 里
 * 已经各演过一遍（`iter-r2..r5-simuse.test.mjs`，共 21 条）。本文件不复用那些剧本，
 * 而是给同一批角度换**没验过的真实机制**，每条都带新断言：
 *
 * 1. ①+R6：20 轮三技能交替之后**插件重载（注册表纯内存丢失）**。断注册表清空后
 *    pre-step 早退、三个技能在**同一步内**重命全部回落首给（方向安全）、下一步目录
 *    集合与可见版 digest 一致 → **不得多发一版目录**；重给后的复用回执锚点仍可对照、
 *    `load:true` 仍能重取全文；usage 的 `catalogSize` 在重启后从 1 重新长到 3。
 * 2. ②+整段压缩：压缩按宿主语义建模成**一段 span 被摘要节点替换**（不是只藏一条 seq）。
 *    第一次压走「首发目录 + 首给正文结果」整段，第二次压走「补发出来的新目录 + 重给正文」
 *    整段；断言两次都各补发一版、摘要节点不被误认成目录、可见面里当前目录唯一、
 *    旧目录在日志里原样留存。
 * 3. ③+删后重建：技能被 `forgetSkill` 删掉 → 目录剔除该条并整份重发；随后**同名重建**（新正文、
 *    新描述）→ 目录重新收录该条且 bodyHash/描述按新正文重算，命中走 `body-changed` 重给
 *    （**不是** no-such-skill），之后复用回执锚点换成新标题。
 * 4. ④+合法但过期的条目：把可见目录的 `entries` 改成**能解析但已过期**的旧清单
 *    （含已删技能名 + 旧描述）并打乱 `bodyHashes`；下一步必须按技能库重算自愈重发、
 *    不沿用过期条目、坏日志不改写、之后不反复。
 * 5. ⑤+删库再恢复：两个会话交替命中同一技能，技能被删后**两边各自**整份重发成空清单、
 *    命中都明确 no-such-skill；技能按**同一正文**恢复后两边各自再重发一版并回到复用
 *    （正文没变、结果仍可见 → 按 §3.4 就是复用），注册表与 usage 各自计数互不影响。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`：
 * §3.1 会话级注册表（纯内存、重启即丢、方向安全）、§3.2 目录消息形状与两套文案、
 * §3.3 可见面反扫补发（update:true 整份替换）、§3.4 三态（首给全文 / 复用 ≤400 字 + 3 条锚点 /
 * 重给全文）、§3.5 重取与 no-such-skill、§3.6 计量（复用不动 uses/lastUsedAt）、§5 配置默认值。
 *
 * 会话是手搓的：`seq` 单调递增、每 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换区间的 seq 从 `surface.nodes` 移走、追加一条摘要节点（对应宿主
 * `shadowedSeqs` + 摘要事件）；目录入日志按 JSON 深拷贝（模拟宿主序列化）。
 *
 * Run: node kernel/tests/iter-r6-simuse.test.mjs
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
    if (error && error.stack) console.log(`       ${String(error.stack).split('\n').slice(1, 4).join('\n       ')}`)
  }
}

const TEMP_DIRS = []
const newDataDir = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/** 正文 >400 字、恰好三条二级标题；每个技能一套不同标题（锚点必须逐条对上自己）。 */
const makeBody = (spec, headings = spec.headings, note = '') => [
  '# 何时用',
  `遇到 ${spec.marker} 场景时按本技能做${note}。`,
  '',
  headings[0],
  `- 先读 ${spec.marker} 的正文再动手`,
  `- 细节原文：${'细'.repeat(400)}-${spec.marker}`,
  '',
  headings[1],
  `- 别拿清单猜 ${spec.marker} 的步骤`,
  '',
  headings[2],
  `- 做完按 ${spec.marker} 验收`,
  '',
].join('\n')

const SPECS = {
  A: {
    slug: 'r6-sim-a',
    name: 'R6 长会话 PowerShell 写入',
    description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号',
    triggers: ['ps1'],
    marker: 'R6SIMA1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  },
  B: {
    slug: 'r6-sim-b',
    name: 'R6 长会话研学课 PPT',
    description: '做研学课 PPT 先定主题色再排版，标题字号压一档',
    triggers: ['ppt'],
    marker: 'R6SIMB2',
    headings: ['## 排版顺序', '## 字号', '## 交付'],
  },
  C: {
    slug: 'r6-sim-c',
    name: 'R6 长会话 Excel 清洗',
    description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数',
    triggers: ['xlsx'],
    marker: 'R6SIMC3',
    headings: ['## 清洗顺序', '## 校验', '## 回滚'],
  },
}

const makeSkill = (dataDir, spec, over = {}) => createSkill(dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r6_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
  ...over,
})

/**
 * 一个数据目录 + 真实的 `agent/pre-step` 钩子 + 真实的 `engram_recall`，可挂多个伪造会话。
 * 注册表按 sessionId 分桶，只共享技能库（dataDir）。
 */
function newWorld() {
  const dataDir = newDataDir()
  resetSkillSessions()
  const config = { catalogMaxSkills: 5, catalogDescriptionChars: 300 }
  const hook = createSkillCatalogHook({ config: { skillCatalog: true, ...config }, dataDirOf: () => dataDir, audit: () => {} })
  const recall = buildTools((definition) => definition, { dataDir, ...config }).find((item) => item.name === 'engram_recall')
  assert.ok(recall, 'engram_recall 工具必须存在')
  const stages = new Map()
  return {
    dataDir,
    config,
    stage(sessionId) {
      if (stages.has(sessionId)) return stages.get(sessionId)
      const events = []
      const published = []
      const resultSeqs = []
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
        resultSeqs,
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
          resultSeqs.push(session.seq)
          append({ type: 'tool/result', data: { tool: 'engram_recall', value: out } })
          return out
        },
        /**
         * 整段压缩（宿主语义）：把 [lo, hi] 区间的 seq 全部移出可见面（日志里保留），
         * 再追加一条摘要节点替换这一段。返回摘要节点的 seq。
         */
        compact(lo, hi, label) {
          const hidden = []
          for (let index = lo; index <= hi; index += 1) hidden.push(index)
          const set = new Set(hidden)
          session.surface.nodes = session.surface.nodes.filter((seq) => !set.has(seq))
          const summary = append({ type: 'compact/summary', data: { label, shadowedSeqs: hidden } })
          return summary.seq
        },
        /** 改坏日志副本上的目录消息（模拟宿主/中间层写坏数据）。 */
        tamper(seq, mutate) {
          const event = events[seq]
          assert.ok(event, `seq ${seq} 必须有日志事件`)
          assert.equal(event.type, 'user/message')
          assert.equal(event.data.source.kind, SESSION_CATALOG_KIND)
          mutate(event.data.source, event)
        },
        /** 可见面里还有哪些目录消息（按 seq 升序）。 */
        visibleCatalogs() {
          return session.surface.nodes.filter((seq) => {
            const event = session.eventAt(seq)
            return event !== undefined && event !== null
              && event.type === 'user/message'
              && event.data !== undefined && event.data !== null
              && event.data.source !== undefined && event.data.source !== null
              && event.data.source.kind === SESSION_CATALOG_KIND
          })
        },
        /** 日志里的目录事件（含已被遮罩的）。 */
        catalogEvents() {
          return events.filter((event) => event !== undefined && event !== null
            && event.type === 'user/message'
            && event.data !== undefined && event.data !== null
            && event.data.source !== undefined && event.data.source !== null
            && event.data.source.kind === SESSION_CATALOG_KIND)
        },
        summaryEvents() {
          return events.filter((event) => event !== undefined && event !== null && event.type === 'compact/summary')
        },
      }
      stages.set(sessionId, stage)
      return stage
    },
    state(sessionId) {
      return skillSessionOf(sessionId, { maxGiven: config.catalogMaxSkills })
    },
  }
}

const CATALOG_ENTRY_KEYS = ['description', 'name']
const entryNames = (message) => message.source.entries.map((entry) => entry.name)
const sortedNames = (specs) => specs.map((spec) => `engram:${spec.slug}`).sort()
const bodyOf = (dataDir, slug) => readSkillBySlug(dataDir, slug).body
const receiptLength = (value) => JSON.stringify(value).length

/** 目录消息形状（§3.2）：只有 name + description、engram: 前缀、bodyHashes 与条目同数。 */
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
  assert.ok(message.source.entries.length <= 5, '目录条目不得超过 catalogMaxSkills=5')
  for (const entry of message.source.entries) {
    assert.deepEqual(Object.keys(entry).sort(), CATALOG_ENTRY_KEYS, '条目只有 name + description')
    assert.ok(entry.name.startsWith('engram:'), '条目名带 engram: 前缀')
    assert.ok(entry.description.length <= 300, '描述截断到 catalogDescriptionChars=300')
  }
  assert.equal(message.source.bodyHashes.length, expectedNames.length, 'bodyHashes 与条目同数')
  const text = message.content[0].text
  assert.ok(text.includes('<system-reminder>') && text.includes('</system-reminder>'), '目录要有 system-reminder 包裹')
  // 空清单（§3.2 删除场景）只负责让旧名单作废，不带取正文指引；非空清单必须带。
  if (expectedNames.length > 0) assert.ok(text.includes('engram_recall'), '目录文案必须带取正文指引')
  if (options.dataDir !== undefined) {
    assert.ok(!JSON.stringify(message).includes(options.dataDir), '目录不得含绝对路径')
  }
  for (const marker of options.markers || []) {
    assert.ok(!JSON.stringify(message).includes(marker), `目录不得泄漏正文细节 ${marker}`)
  }
  return text
}

/** 目录条目按 name 字典序、bodyHashes 按当前库正文重算。 */
function assertCatalogDerivedFromLibrary(message, dataDir) {
  const names = entryNames(message)
  assert.deepEqual(names, names.slice().sort(), '目录条目必须按 name 字典序')
  names.forEach((name, index) => {
    const slug = name.slice('engram:'.length)
    assert.equal(message.source.bodyHashes[index], bodyHashOf(bodyOf(dataDir, slug)), `bodyHashes[${index}] 要按当前正文计算`)
  })
}

/** 复用回执的硬预算（§3.4）：≤400 字、指向首给回合、锚点是该技能自己的三条标题。 */
function assertReuseReceipt(out, spec, expectedTurn, bodies) {
  assert.equal(out.mode, 'skill-reuse', '应走复用短回执')
  assert.equal(out.skill, spec.slug)
  assert.ok(receiptLength(out) <= 400, `复用回执必须 ≤400 字，实际 ${receiptLength(out)}`)
  assert.equal(out.reused.turn, expectedTurn, '回执指向该技能自己首给全文的回合')
  assert.equal(out.reused.chars, bodies[spec.slug].length, '回执 chars 是全文长度')
  assert.deepEqual(out.anchors, spec.headings, '锚点必须来自该技能自己的正文二级标题')
  for (const anchor of out.anchors) assert.ok(bodies[spec.slug].includes(`${anchor}\n`), `锚点 ${anchor} 要能在正文里对上`)
  assert.ok(String(out.note || '').includes('load:true'), '回执要带 load:true 重取指引')
}

/* -------------------------------------------------------------------------- */
/* 1) ①+R6：20 轮三技能交替 → 插件重载（注册表丢失）→ 一步内重命全部 → 不多发目录 */
/* -------------------------------------------------------------------------- */
await check('R6-1 20轮3技能交替+插件重载：同一步内重命3技能全部回落全文、目录不发第4版，锚点仍可重取', async () => {
  const world = newWorld()
  const specs = [SPECS.A, SPECS.B, SPECS.C]
  for (const spec of specs) makeSkill(world.dataDir, spec)
  const bodies = Object.fromEntries(specs.map((spec) => [spec.slug, bodyOf(world.dataDir, spec.slug)]))
  for (const spec of specs) assert.ok(bodies[spec.slug].length > 400, '前置：正文要够长，才能区分全文与短回执')

  const sessionId = 'r6-long-restart'
  const stage = world.stage(sessionId)
  const firstTurnOf = {}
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
      assert.equal(out.mode, 'skill')
      assert.equal(out.give.state, 'first')
      firstTurnOf[spec.slug] = round
      continue
    }
    assertReuseReceipt(out, spec, firstTurnOf[spec.slug], bodies)
  }

  // 目录：20 轮里集合只在第 2/3/4 步变化 → 只 3 版，条目 1→2→3 且 ≤5。
  assert.equal(stage.published.length, 3, '17 步复用不得触发目录重发')
  assert.deepEqual(stage.published.map((item) => item.message.source.entries.length), [1, 2, 3])
  assert.equal(stage.published[0].message.source.update, undefined, '首发不写 update')
  assert.deepEqual(stage.published.slice(1).map((item) => item.message.source.update), [true, true], '集合变化是整份替换')
  const expectedNames = sortedNames(specs)
  stage.published.forEach((item, index) => {
    assertCatalogShape(item.message, expectedNames.slice(0, index + 1), { markers: specs.map((spec) => spec.marker), dataDir: world.dataDir })
    assertCatalogDerivedFromLibrary(item.message, world.dataDir)
  })
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三版目录 id 互不相同')
  assert.deepEqual(stage.visibleCatalogs(), stage.published.map((item) => item.seq), '三版目录都在可见面里')

  // 注册表 20 步后：3 条、turn 钉在首给回合、giveCount 仍是 1。
  const beforeRestart = world.state(sessionId)
  assert.equal(beforeRestart.skills.size, 3)
  assert.equal(skillSessionRegistry.has(sessionId), true)

  // 插件重载：注册表是纯内存的，重启即丢（§3.1）。会话日志与可见面不动。
  resetSkillSessions()
  assert.equal(skillSessionRegistry.has(sessionId), false, '前置：注册表已清空')
  stage.turn(21)
  const step21 = await stage.preStep()
  assert.equal(step21.added, 0, '注册表为空 → pre-step 早退，不扫日志也不补发')
  assert.equal(step21.out, step21.decision, '注册表为空时原样放行')

  // 同一步内连命三个（真实会话里一个回合用多个技能）：全部回落首给全文（方向安全）。
  const rehits = specs.map((spec) => stage.call({ skill: spec.slug }))
  assert.deepEqual(rehits.map((out) => out.give.state), ['first', 'first', 'first'], '重启后每个命中都回落为全文（宁可多给一次）')
  assert.deepEqual(rehits.map((out) => out.give.reason), ['first', 'first', 'first'])
  rehits.forEach((out, index) => {
    assert.equal(out.mode, 'skill')
    assert.equal(out.skill.body, bodies[specs[index].slug], '重给的是与磁盘一致的全文')
  })
  assert.equal(world.state(sessionId).skills.size, 3, '一步内三次命中都重新记进注册表')

  // 下一步：集合与可见版目录 digest 一致 → 不得再多发一版（重启不应制造重复目录）。
  stage.turn(22)
  const step22 = await stage.preStep()
  assert.equal(step22.added, 0, '重启后重命同一集合 → digest 一致 → 不得多发一版目录')
  assert.equal(stage.published.length, 3, '目录仍只有 3 版')
  assert.deepEqual(stage.visibleCatalogs(), stage.published.map((item) => item.seq), '可见面目录条数不变')
  assert.equal(world.state(sessionId).skills.size, 3)

  // 锚点仍可重取（§3.4/§3.5）：复用回执锚点 → load:true 拿全文 → 再复用指向新回合。
  const reuseA = stage.call({ skill: SPECS.A.slug })
  assertReuseReceipt(reuseA, SPECS.A, 21, bodies)
  const loaded = stage.call({ skill: SPECS.A.slug, load: true })
  assert.equal(loaded.mode, 'skill')
  assert.equal(loaded.give.state, 'regive')
  assert.equal(loaded.give.reason, 'load')
  assert.equal(loaded.skill.body, bodies[SPECS.A.slug], 'load:true 必须拿回完整正文')
  for (const anchor of SPECS.A.headings) assert.ok(loaded.skill.body.includes(`${anchor}\n`), `重取的正文要含锚点 ${anchor}`)
  const reuseAfterLoad = stage.call({ skill: SPECS.A.slug })
  // load 是在第 22 回合发生的重给，所以之后的复用回执指向 22（而不是重启后重给的 21）。
  assertReuseReceipt(reuseAfterLoad, SPECS.A, 22, bodies)

  // 计量（§3.6）：20 轮 + 重启后 3 次重给 + 复用/load/复用；catalogSize 重启后从 1 重新长到 3。
  const rows = readUsage(world.dataDir, 200)
  assert.equal(rows.length, 26, '20 + 3 + 1 + 1 + 1 各记一条 usage')
  assert.deepEqual(rows.map((row) => row.reused), [
    'first', 'first', 'first',
    ...Array.from({ length: 17 }, () => 'reuse'),
    'first', 'first', 'first',
    'reuse', 'regive', 'reuse',
  ])
  assert.deepEqual(rows.map((row) => row.catalogSize), [
    1, 2, 3,
    ...Array.from({ length: 17 }, () => 3),
    1, 2, 3,
    3, 3, 3,
  ], '重启后注册表从空重建，catalogSize 从 1 重新长到 3')
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf(sessionId), 'usage 只落 8 位会话短哈希')
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
    if (row.reused === 'reuse') assert.ok(row.chars <= 400, '复用行按短回执口径记账')
  }
})

/* -------------------------------------------------------------------------- */
/* 2) ②+R6：两次整段压缩（span 被摘要节点替换），各补发一版 update:true          */
/* -------------------------------------------------------------------------- */
await check('R6-2 两次整段压缩（目录+正文同段被摘要节点替换）：两次各补发一版、摘要节点不被当目录、当前目录唯一', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const body = bodyOf(world.dataDir, a.slug)
  const sessionId = 'r6-double-span'
  const stage = world.stage(sessionId)

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0, '还没命中过，不发目录')
  const first = stage.call({ skill: a.slug })
  assert.equal(first.give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1, '命中后发首发目录')
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${a.slug}`], { update: false, markers: [SPECS.A.marker], dataDir: world.dataDir })
  assertCatalogDerivedFromLibrary(v1.message, world.dataDir)
  const result1 = stage.resultSeqs[0]
  assert.ok(v1.seq > result1, '目录落在首给结果之后')

  // 第一次压缩：整段 [首给结果 .. 首发目录] 被一个摘要节点替换（宿主 shadowedSeqs 语义）。
  const summary1 = stage.compact(result1, v1.seq, '第一次压缩：首给正文 + 首发目录')
  assert.deepEqual(stage.visibleCatalogs(), [], '整段压缩后可见面里没有目录了')
  assert.ok(stage.session.surface.nodes.includes(summary1), '摘要节点在可见面里')
  assert.equal(stage.session.eventAt(v1.seq).data.source.entries.length, 1, '日志里的旧目录原样保留')
  assert.equal(stage.session.eventAt(result1).type, 'tool/result', '日志里的正文结果原样保留')

  stage.turn(3)
  const afterFirst = await stage.preStep()
  assert.equal(afterFirst.added, 1, '整段压缩后下一步要补发整份替换')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.ok(v2.message.content[0].text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'), '补发文案要明说旧名单作废')
  assert.ok(v2.seq > v1.seq, '补发落在新 seq')
  assert.deepEqual(stage.visibleCatalogs(), [v2.seq], '可见面里的当前目录就是补发那版')
  assert.ok(stage.session.surface.nodes.includes(summary1), '摘要节点不受补发影响')

  // 正文结果也被压走了 → 下一次命中要重给全文（§3.4 遮罩态）。
  const regive = stage.call({ skill: a.slug })
  assert.equal(regive.mode, 'skill')
  assert.equal(regive.give.state, 'regive')
  assert.equal(regive.give.reason, 'shadowed')
  assert.ok(String(regive.regiveNote || '').includes('压缩'), '重给要明说上文可能已被压缩')
  assert.equal(regive.skill.body, body, '重给要拿回与磁盘一致的全文')
  const result2 = stage.resultSeqs.at(-1)

  // 第二次压缩：整段 [重给结果 .. 补发的新目录] 被第二个摘要节点替换。
  assert.ok(result2 > v2.seq, '重给结果落在补发目录之后')
  const summary2 = stage.compact(v2.seq, result2, '第二次压缩：重给正文 + 补发目录')
  assert.deepEqual(stage.visibleCatalogs(), [], '第二次整段压缩后可见面里又没有目录了')
  assert.ok(stage.session.surface.nodes.includes(summary1) && stage.session.surface.nodes.includes(summary2), '两个摘要节点都还在可见面')

  stage.turn(4)
  const afterSecond = await stage.preStep()
  assert.equal(afterSecond.added, 1, '第二次压缩后仍要补发整份替换')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.deepEqual(stage.visibleCatalogs(), [v3.seq], '可见面里当前目录唯一（就是第二次补发那版）')
  assert.ok(v3.seq > summary2, '第二次补发落在新 seq')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三版目录 id 互不相同')

  // 稳定：再走一步不得重复发；摘要节点不得被当成目录记账。
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 0, '补发后 digest 一致 → 不得重发')
  assert.equal(stage.catalogEvents().length, 3, '日志里恰好 3 条目录事件')
  assert.equal(stage.summaryEvents().length, 2, '日志里恰好 2 条摘要节点')
  assert.equal(stage.session.eventAt(v1.seq).data.source.update, undefined, 'v1 的日志保持首发形态')
  assert.equal(stage.session.eventAt(v2.seq).data.source.update, true, 'v2 的日志保持替换形态')

  // 摘要节点不是目录：它们不进 usage 的 catalogSize 口径，也不改变目录条数。
  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'regive'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'shadowed'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1])
})

/* -------------------------------------------------------------------------- */
/* 3) ③+R6：删掉 → 目录剔除；同名重建（新正文）→ 目录重新收录，命中 body-changed  */
/* -------------------------------------------------------------------------- */
await check('R6-3 技能删库后同名重建（新正文）：目录重新收录按新正文重算，命中走 body-changed 而非 no-such-skill', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const sessionId = 'r6-delete-recreate'
  const stage = world.stage(sessionId)

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  const oldBHash = bodyHashOf(bodyOf(world.dataDir, b.slug))
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  const twoNames = sortedNames([a, b])
  assertCatalogShape(v1.message, twoNames, { update: false, dataDir: world.dataDir })
  assertCatalogDerivedFromLibrary(v1.message, world.dataDir)

  // 删掉 B：目录剔除该条并整份重发；命中明确 no-such-skill（不静默退回普通召回）。
  assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true)
  assert.equal(readSkillBySlug(world.dataDir, b.slug), null, '前置：B 已不在库里')
  stage.turn(3)
  const afterDelete = await stage.preStep()
  assert.equal(afterDelete.added, 1, '注册表里的技能被删必须整份重发')
  const v2 = stage.published[1]
  const v2Text = assertCatalogShape(v2.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.ok(!v2Text.includes(`engram:${b.slug}`), '重发目录不得再列被删的 B')
  assert.equal(stage.session.eventAt(v1.seq).data.source.entries.length, 2, '旧目录日志不改写')
  assert.deepEqual(stage.call({ skill: b.slug }), { error: 'no-such-skill', tried: b.slug })

  // 同名重建：新正文（换成另一套二级标题）+ 新描述（模拟用户改稿后重新「造」这个技能）。
  const recreated = makeSkill(world.dataDir, { ...SPECS.B, description: 'R6 重建后的新描述：先排版再压字号' }, {
    body: makeBody(SPECS.B, ['## 新排版顺序', '## 新字号', '## 新交付'], '（已重建）'),
  })
  assert.equal(recreated.slug, b.slug, '同名重建')
  assert.equal(recreated.action, 'created', '删干净后重建是新技能')
  const newB = readSkillBySlug(world.dataDir, b.slug)
  assert.ok(newB.body.includes('## 新排版顺序'), '前置：重建后的正文是新正文')
  assert.notEqual(bodyHashOf(newB.body), oldBHash, '前置：正文指纹必须真的变了')
  const registryBeforeHit = world.state(sessionId)
  assert.equal(registryBeforeHit.skills.has(b.slug), true, '删库不清注册表（剔除来自磁盘读不到）')
  assert.equal(registryBeforeHit.skills.get(b.slug).bodyHash, oldBHash, '注册表里仍是删除前的正文指纹')

  // 下一步：目录按重建后的正文/描述重算 → 重新收录该条并整份重发。
  stage.turn(4)
  const afterRecreate = await stage.preStep()
  assert.equal(afterRecreate.added, 1, '重建技能后目录集合变化必须整份重发')
  const v3 = stage.published[2]
  const v3Text = assertCatalogShape(v3.message, twoNames, { update: true, dataDir: world.dataDir })
  assertCatalogDerivedFromLibrary(v3.message, world.dataDir)
  assert.ok(v3Text.includes(`engram:${b.slug}`), '重建后的技能要重新出现在目录里')
  const indexB = entryNames(v3.message).indexOf(`engram:${b.slug}`)
  assert.equal(v3.message.source.bodyHashes[indexB], bodyHashOf(newB.body), '重建后的 bodyHash 按新正文重算')
  assert.equal(v3.message.source.entries[indexB].description, 'R6 重建后的新描述：先排版再压字号', '重建后的描述按新技能重读')
  assert.notEqual(v3.message.source.bodyHashes[indexB], oldBHash)

  // 再命中 B：正文变了 → body-changed 重给全文（不是 no-such-skill，也不是复用）。
  const hitB = stage.call({ skill: b.slug })
  assert.equal(hitB.mode, 'skill')
  assert.equal(hitB.give.state, 'regive')
  assert.equal(hitB.give.reason, 'body-changed', '§3.4 正文变了走重给')
  assert.equal(hitB.skill.body, newB.body, '重给要拿重建后的正文')
  assert.ok(!hitB.skill.body.includes('## 排版顺序'), '重给不得再是旧正文')
  // 随后复用回执的锚点换成重建后的标题。
  const reuseB = stage.call({ skill: b.slug })
  assert.equal(reuseB.mode, 'skill-reuse')
  assert.ok(receiptLength(reuseB) <= 400)
  assert.deepEqual(reuseB.anchors, ['## 新排版顺序', '## 新字号', '## 新交付'], '重建后锚点必须换成新标题')
  assert.equal(reuseB.reused.turn, 4, '复用回执指向重建后重给全文的回合')
  const state = world.state(sessionId)
  assert.equal(state.skills.get(b.slug).bodyHash, bodyHashOf(newB.body), '注册表指纹更新为新正文')

  stage.turn(5)
  assert.equal((await stage.preStep()).added, 0, '重建后目录稳定，不得反复重发')

  // 计量：删库那次 no-such-skill 不记 usage；重建重给记 regive。
  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug, b.slug, b.slug])
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'regive', 'reuse'])
  assert.equal(rows[2].bodyHash, bodyHashOf(newB.body), '重给行记新正文指纹')
  assert.equal(rows[1].bodyHash, oldBHash, '删库前的首给行仍记旧指纹')
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2, 2])
})

/* -------------------------------------------------------------------------- */
/* 4) ④+R6：目录在可见面但 entries 是「合法但过期」的旧清单 → 下一步自愈重发       */
/* -------------------------------------------------------------------------- */
await check('R6-4 可见目录 entries 被改成合法但过期的旧清单（含已删技能+乱 bodyHashes）：下一步按库自愈重发、不沿用、不反复', async () => {
  const world = newWorld()
  const specs = [SPECS.A, SPECS.B, SPECS.C]
  for (const spec of specs) makeSkill(world.dataDir, spec)
  const sessionId = 'r6-stale-entries'
  const stage = world.stage(sessionId)

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  for (const spec of specs) assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  const expectedNames = sortedNames(specs)
  assertCatalogShape(v1.message, expectedNames, { update: false, dataDir: world.dataDir })
  assertCatalogDerivedFromLibrary(v1.message, world.dataDir)

  // 写坏但仍是**合法 JSON**：旧清单里留着早已删掉的技能名 + 过期描述，bodyHashes 打乱。
  stage.tamper(v1.seq, (source) => {
    source.entries = [
      { name: 'engram:r6-ghost-skill', description: '早就删掉的技能' },
      { name: `engram:${SPECS.A.slug}`, description: '过期描述：还按旧步骤做' },
    ]
    source.bodyHashes = ['deadbeefdeadbeef', 'cafebabecafebabe']
  })
  assert.notEqual(stage.session.eventAt(v1.seq).data.source.entries, null, '前置：entries 仍是数组（能解析）')
  assert.ok(stage.session.surface.nodes.includes(v1.seq), '前置：坏目录仍在可见面里')

  // 下一步：digest 与库不符 → 必须自愈重发，内容全部按库重算。
  stage.turn(3)
  const heal = await stage.preStep()
  assert.equal(heal.added, 1, '可见目录内容被改成过期清单后必须自愈重发')
  const v2 = stage.published[1]
  const healedText = assertCatalogShape(v2.message, expectedNames, { update: true, markers: specs.map((spec) => spec.marker), dataDir: world.dataDir })
  assertCatalogDerivedFromLibrary(v2.message, world.dataDir)
  assert.ok(v2.seq > v1.seq, '自愈要发一条新消息，不就地改坏消息')
  assert.deepEqual(stage.visibleCatalogs(), [v1.seq, v2.seq], '坏目录仍在可见面，但当前有效版是新发的')
  assert.ok(!healedText.includes('r6-ghost-skill'), '自愈目录不得沿用过期清单里的技能名')
  assert.ok(!JSON.stringify(v2.message).includes('过期描述'), '自愈目录不得沿用过期描述')
  assert.ok(!v2.message.source.bodyHashes.includes('deadbeefdeadbeef'), '自愈目录不得沿用乱写的 bodyHashes')
  assert.deepEqual(
    v2.message.source.entries.map((entry) => entry.description),
    [SPECS.A.description, SPECS.B.description, SPECS.C.description],
    '描述从技能库重读',
  )

  // 坏日志保持原样（历史只追加，不就地修），自愈后不反复。
  assert.deepEqual(stage.session.eventAt(v1.seq).data.source.entries.map((entry) => entry.name), ['engram:r6-ghost-skill', `engram:${SPECS.A.slug}`], '坏日志的条目原样保留')
  assert.deepEqual(stage.session.eventAt(v1.seq).data.source.bodyHashes, ['deadbeefdeadbeef', 'cafebabecafebabe'], '坏日志的 bodyHashes 不被改写')
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '自愈后下一步不得反复重发')

  // 自愈不影响复用回执：正文结果没被遮罩 → 仍是 ≤400 字复用回执。
  const reuseC = stage.call({ skill: SPECS.C.slug })
  assertReuseReceipt(reuseC, SPECS.C, 1, Object.fromEntries(specs.map((spec) => [spec.slug, bodyOf(world.dataDir, spec.slug)])))

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'first', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 3, 3])
})

/* -------------------------------------------------------------------------- */
/* 5) ⑤+R6：两会话同技能，删库→两边各自补发空清单；恢复→两边各自重发并回到复用      */
/* -------------------------------------------------------------------------- */
await check('R6-5 两会话交替命中同一技能：删库后两边各自发空清单、恢复后各自重发一版并回到复用，计数互不影响', async () => {
  const world = newWorld()
  const x = makeSkill(world.dataDir, SPECS.A)
  const xBody = bodyOf(world.dataDir, x.slug)
  const alpha = world.stage('r6-twin-alpha')
  const beta = world.stage('r6-twin-beta')
  const twinNames = [`engram:${x.slug}`]

  // 同一回合两边各自命中同一技能：都必须首给（注册表按 sessionId 分桶）。
  alpha.turn(1)
  assert.equal((await alpha.preStep()).added, 0, 'A 还没命中过，不发目录')
  assert.equal(alpha.call({ skill: x.slug }).give.state, 'first')
  beta.turn(1)
  assert.equal((await beta.preStep()).added, 0, 'B 的注册表独立，A 的命中不替 B 发目录')
  assert.equal(beta.call({ skill: x.slug }).give.state, 'first', '另一个会话给过全文不算 B 用过')

  alpha.turn(2)
  assert.equal((await alpha.preStep()).added, 1)
  beta.turn(2)
  assert.equal((await beta.preStep()).added, 1)
  assert.notEqual(alpha.published[0].message.id, beta.published[0].message.id, '两会话不共用目录消息')
  for (const stage of [alpha, beta]) {
    assertCatalogShape(stage.published[0].message, twinNames, { update: false, dataDir: world.dataDir })
    assertCatalogDerivedFromLibrary(stage.published[0].message, world.dataDir)
    assert.equal(stage.catalogEvents().length, 1, '各自只有一条目录事件')
  }

  // 删掉这个共享技能：两边**各自**整份重发一版空清单。
  assert.equal(forgetSkill(world.dataDir, x.slug).deleted, true)
  for (const stage of [alpha, beta]) {
    stage.turn(3)
    const step = await stage.preStep()
    assert.equal(step.added, 1, '注册表里还有 X，删库后该会话必须重发')
    const empty = stage.published[1]
    const text = assertCatalogShape(empty.message, [], { update: true, dataDir: world.dataDir })
    assert.ok(text.includes('本会话已无可用经验库技能'), '空清单要明说已无可用技能')
    assert.ok(text.includes('此前的经验库技能清单作废'), '空清单要让旧名单作废')
    assert.equal(stage.catalogEvents().length, 2, '各自第二条目录事件')
  }
  assert.equal(new Set([...alpha.published, ...beta.published].map((item) => item.message.id)).size, 4, '四个目录消息 id 互不相同')

  // 删库后两边命中都明确 no-such-skill（不静默退回普通召回），也不产生 usage 行。
  assert.deepEqual(alpha.call({ skill: x.slug }), { error: 'no-such-skill', tried: x.slug })
  assert.deepEqual(beta.call({ skill: x.slug }), { error: 'no-such-skill', tried: x.slug })

  // 按同一正文恢复：两边各自再重发一版（集合 0→1）。
  const restored = makeSkill(world.dataDir, SPECS.A)
  assert.equal(restored.slug, x.slug)
  assert.equal(bodyHashOf(bodyOf(world.dataDir, x.slug)), bodyHashOf(xBody), '前置：恢复的正文与原正文一致')
  for (const stage of [alpha, beta]) {
    stage.turn(4)
    const step = await stage.preStep()
    assert.equal(step.added, 1, '恢复后该会话的集合变化必须重发')
    assertCatalogShape(stage.published[2].message, twinNames, { update: true, dataDir: world.dataDir })
    assertCatalogDerivedFromLibrary(stage.published[2].message, world.dataDir)
    assert.equal(stage.catalogEvents().length, 3, '各自第三条目录事件')
  }

  // 恢复后两边再命中：正文没变、结果仍在可见面 → 按 §3.4 就是复用（删库不重置会话记忆）。
  const alphaReuse = alpha.call({ skill: x.slug })
  const betaReuse = beta.call({ skill: x.slug })
  assertReuseReceipt(alphaReuse, SPECS.A, 1, { [SPECS.A.slug]: xBody })
  assertReuseReceipt(betaReuse, SPECS.A, 1, { [SPECS.A.slug]: xBody })

  // 注册表分桶：两个会话各自一条、各自 giveCount=1（删库/恢复都不动注册表）。
  const alphaState = world.state('r6-twin-alpha')
  const betaState = world.state('r6-twin-beta')
  assert.notEqual(alphaState, betaState, '两会话注册表必须是不同对象')
  for (const state of [alphaState, betaState]) {
    assert.equal(state.skills.size, 1)
    assert.equal(state.skills.get(x.slug).giveCount, 1, '只给过一次全文')
    assert.equal(state.skills.get(x.slug).bodyHash, bodyHashOf(xBody))
  }
  assert.equal(alpha.visibleCatalogs().length, 3, 'A 的可见面：旧目录 + 空清单 + 恢复后的目录')
  assert.equal(beta.visibleCatalogs().length, 3, 'B 的可见面同样三条目录')

  // usage 按会话短哈希分开；catalogSize 各按自己的注册表算（删库不缩小）。
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 4, 'A 两次命中 + B 两次命中')
  const alphaRows = rows.filter((row) => row.session === sessionHashOf('r6-twin-alpha'))
  const betaRows = rows.filter((row) => row.session === sessionHashOf('r6-twin-beta'))
  assert.notEqual(sessionHashOf('r6-twin-alpha'), sessionHashOf('r6-twin-beta'))
  assert.deepEqual(alphaRows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(betaRows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(alphaRows.map((row) => row.catalogSize), [1, 1])
  assert.deepEqual(betaRows.map((row) => row.catalogSize), [1, 1])
  assert.deepEqual(rows.map((row) => row.skill), [x.slug, x.slug, x.slug, x.slug], 'no-such-skill 不产生 usage 行')
})

for (const base of TEMP_DIRS) {
  try {
    fs.rmSync(base, { recursive: true, force: true })
  } catch {}
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
