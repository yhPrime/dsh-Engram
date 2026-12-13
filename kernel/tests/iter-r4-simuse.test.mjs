/**
 * 迭代 R4 · 模拟真实使用（2026-11-16）
 *
 * 与既有 `iter-simuse.test.mjs`（5 条）、`iter-r2-simuse.test.mjs`（6 条）、
 * `iter-r3-simuse.test.mjs`（5 条）同题的部分，本文件不复用它们的剧本与断言，改换更贴近
 * 真实长跑的触发条件（报告 §1/§4 有逐条差异说明）：
 *
 * 1. 20 轮长会话、6 个技能轮转、默认 `catalogMaxSkills=5`：把 §3.1 的 LRU 淘汰逼到真实
 *    生效（既有用例只跑 3 个技能、上限 5，上限断言是空的）；每轮给全文后再复用一次。
 * 2. 把库里技能删到**一个不剩**：走计划书 §3.2 的删除分支「已无可用技能」空清单，
 *    随后新建技能还能从空清单恢复成一条（既有用例只删 2 条中的 1 条）。
 * 3. 目录消息结构合法但 digest 被改坏：`bodyHashes=null`；以及 entries 里塞进库里不存在的
 *    技能名。两种都要从技能库重算并自愈（既有用例只改坏 entries=null）。
 * 4. 两会话交替命中同一技能，随后**只压缩 A 会话**：A 走 regive 且换新目录，B 仍复用、
 *    不重发目录；usage 与会话账本互不串（既有用例只验 first/reuse，未验 regive 的隔离）。
 * 5. 防抖动：目录重发后旧目录消息仍留在 surface（两条可见），digest 相同必须不重发；
 *    只遮掉新目录后，旧目录的 digest 已过期，必须认出来并再补发（不能把旧目录当当前目录）。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`
 * §3.1（注册表/淘汰）、§3.2（目录条目与删除分支）、§3.3（可见面补发）、
 * §3.4（三态）、§3.5（重取）、§3.6（计量不碰 uses/lastUsedAt）、§5（配置项）。
 *
 * 会话是手搓的：`seq` 单调递增、每个 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里还在，对应宿主 shadowedSeqs）。
 * 目录入日志按 JSON 深拷贝（模拟宿主序列化），第 3 条就在日志副本上改坏数据。
 *
 * Run: node kernel/tests/iter-r4-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  catalogDigestOf,
  catalogHistoryOf,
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r4-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/** 三条二级标题固定，复用回执的锚点必须与它们逐条对得上。 */
const ANCHORS = ['## 做法', '## 避免', '## 常见例外']

/** 正文 > 400 字、恰好 3 条二级标题。 */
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
  A: { slug: 'r4-sim-a', name: '长会话 PowerShell 写入', description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号', triggers: ['ps1'], marker: 'R4SIMA1' },
  B: { slug: 'r4-sim-b', name: '长会话研学课 PPT', description: '做研学课 PPT 先定主题色再排版，标题字号压一档', triggers: ['ppt'], marker: 'R4SIMB2' },
  C: { slug: 'r4-sim-c', name: '长会话 Excel 清洗', description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数', triggers: ['xlsx'], marker: 'R4SIMC3' },
  D: { slug: 'r4-sim-d', name: '空清单后恢复的技能', description: '库被删空后新建的技能：正文仍可正常取', triggers: ['docx'], marker: 'R4SIMD4' },
  E: { slug: 'r4-sim-e', name: '长会话 Git 收拾', description: '提交前先看 status 再决定 stash，别把半成品带进提交', triggers: ['git'], marker: 'R4SIME5' },
  F: { slug: 'r4-sim-f', name: '长会话 Word 公文', description: '公文 docx 一次性定死页边距、字体与编号', triggers: ['docx'], marker: 'R4SIMF6' },
}

const makeSkill = (world, spec) => createSkill(world.dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r4_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec.marker),
})

/**
 * 一个数据目录 + 真实 pre-step 钩子 + 真实 `engram_recall`，可挂多个伪造会话。
 * 注册表按 sessionId 分桶，只共享 dataDir（技能库）。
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
        lastResultSeq: null,
        /** 进第 n 回合：落 turn/start 与一条用户消息。 */
        turn(number) {
          append({ type: 'turn/start', data: { turn: number } })
          append({ type: 'user/message', data: { source: { kind: 'user' }, content: [] } })
        },
        /** 跑真实 `agent/pre-step`；宿主把新增的目录消息追加进日志（深拷贝，模拟序列化）。 */
        async preStep() {
          const decision = { messages: [{ id: `keep-${session.seq}` }] }
          const out = await hook.listener({ agent: { id: sessionId, session } }, () => decision)
          const before = published.length
          for (const message of Array.isArray(out && out.messages) ? out.messages : []) {
            if (message === null || message === undefined || message.source === undefined || message.source === null) continue
            if (message.source.kind !== SESSION_CATALOG_KIND) continue
            if (committed.has(message.id)) continue
            committed.add(message.id)
            const sourceCopy = JSON.parse(JSON.stringify(message.source))
            append({ type: 'user/message', data: { source: sourceCopy, role: message.role } })
            published.push({ message, seq: session.seq - 1 })
          }
          return {
            decision,
            out,
            added: published.length - before,
            catalogMessages: (Array.isArray(out && out.messages) ? out.messages : []).filter((message) => message !== null
              && message !== undefined && message.source !== undefined && message.source !== null
              && message.source.kind === SESSION_CATALOG_KIND),
          }
        },
        /** 调真实 `engram_recall`；工具结果落在 `session.seq`（= givenAt）。 */
        call(args) {
          const out = recall.execute(args, { agent: { id: sessionId, session } })
          stage.lastResultSeq = session.seq
          resultSeqs.push(session.seq)
          append({ type: 'tool/result', data: { tool: 'engram_recall', value: out } })
          return out
        },
        hide(seqs) {
          const hidden = new Set(seqs)
          session.surface.nodes = session.surface.nodes.filter((seq) => !hidden.has(seq))
        },
        /** 改坏日志副本上的目录 source（模拟宿主/中间层写坏数据）。 */
        tamper(seq, mutate) {
          const event = events[seq]
          assert.ok(event, `seq ${seq} 必须有日志事件`)
          assert.equal(event.type, 'user/message')
          assert.equal(event.data.source.kind, SESSION_CATALOG_KIND)
          mutate(event.data.source, event)
        },
        catalogEventAt(seq) {
          return events[seq]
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

const CATALOG_ENTRY_KEYS = ['description', 'name']
const entryNames = (message) => message.source.entries.map((entry) => entry.name)
/** 可见面里还剩几条目录消息的 seq。 */
const visibleCatalogSeqs = (stage) => stage.session.surface.nodes.filter((seq) => {
  const event = stage.session.eventAt(seq)
  return event !== undefined && event !== null
    && event.type === 'user/message'
    && event.data !== undefined && event.data !== null
    && event.data.source !== undefined && event.data.source !== null
    && event.data.source.kind === SESSION_CATALOG_KIND
})
const assertNoBodyLeak = (text, marker, label) => {
  assert.ok(!String(text).includes(marker), `${label} 不得含正文细节 ${marker}`)
}
const assertNoAbsolutePath = (text, dataDir, label) => {
  assert.ok(!String(text).includes(dataDir), `${label} 不得含绝对路径`)
}
/** 目录消息的形状（§3.2）：只有 name + 截断描述、engram: 前缀、bodyHashes 同数。 */
function assertCatalogShape(message, expectedNames, options = {}) {
  assert.equal(message.role, 'user')
  assert.equal(message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(message.source.form, 'catalog')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length >= 8, '目录消息要有 id')
  if (options.update === true) assert.equal(message.source.update, true, '替换目录必须带 update:true')
  if (options.update === false) assert.equal(message.source.update, undefined, '首发不写 update')
  assert.ok(Array.isArray(message.source.entries), '目录条目必须是数组')
  assert.deepEqual(entryNames(message).sort(), expectedNames.slice().sort(), '目录条目集合')
  for (const entry of message.source.entries) {
    assert.deepEqual(Object.keys(entry).sort(), CATALOG_ENTRY_KEYS, '条目只有 name + description')
    assert.ok(entry.name.startsWith('engram:'), '条目名带 engram: 前缀')
    assert.ok(entry.description.length <= 300, '描述截断到 catalogDescriptionChars=300')
  }
  assert.equal(message.source.bodyHashes.length, expectedNames.length, 'bodyHashes 与条目同数')
  for (const marker of options.markers || []) assertNoBodyLeak(JSON.stringify(message), marker, '目录')
  if (options.dataDir !== undefined) assertNoAbsolutePath(JSON.stringify(message), options.dataDir, '目录')
  const text = message.content[0].text
  assert.ok(text.includes('<system-reminder>') && text.includes('</system-reminder>'), '目录要有 system-reminder 包裹')
  return text
}

/* -------------------------------------------------------------------------- */
/* 1) 20 轮 6 技能轮转 + 默认上限 5：LRU 淘汰真实生效，目录始终 ≤ 5，锚点仍可重取 */
/* -------------------------------------------------------------------------- */
await check('#1 20轮6技能轮转（catalogMaxSkills=5）→ 目录始终 ≤5 且顶到上限、淘汰可按名字验证、锚点仍可重取', async () => {
  const world = newWorld()
  const maxSkills = world.config.catalogMaxSkills
  assert.equal(maxSkills, 5, '前置：默认上限就是计划书 §5 的 5')
  const specs = [SPECS.A, SPECS.B, SPECS.C, SPECS.D, SPECS.E, SPECS.F]
  const made = specs.map((spec) => makeSkill(world, spec))
  const bodies = Object.fromEntries(made.map((skill) => [skill.slug, readSkillBySlug(world.dataDir, skill.slug).body]))
  const stage = world.stage('r4-long-20')
  const receipts = []

  for (let round = 1; round <= 20; round += 1) {
    const spec = specs[(round - 1) % specs.length]
    stage.turn(round)
    const step = await stage.preStep()
    if (round === 1) {
      assert.equal(step.added, 0, '第 1 轮注册表为空，不发目录')
    } else {
      assert.equal(step.added, 1, `第 ${round} 轮：技能集合变了必须重发且只发一版目录`)
      assert.equal(step.catalogMessages.length, 1, `第 ${round} 轮一次 pre-step 只准追加一条目录`)
    }
    const state = world.state('r4-long-20')
    assert.ok(state.skills.size <= maxSkills, `第 ${round} 轮注册表 ${state.skills.size} 条，超过上限 ${maxSkills}`)

    // 每轮先给全文、再复用一次，逐轮核对三态与锚点。
    const full = stage.call({ skill: spec.slug })
    assert.equal(full.mode, 'skill', `第 ${round} 轮首次命中要给全文`)
    assert.equal(full.give.state, 'first', `第 ${round} 轮：该技能已被淘汰或从未给过 → 必须给全文`)
    assert.ok(full.skill.body.includes(spec.marker), `第 ${round} 轮全文含 marker`)
    assert.deepEqual(full.skill.body, bodies[spec.slug], '全文与磁盘正文一致')

    const reuse = stage.call({ skill: spec.slug })
    assert.equal(reuse.mode, 'skill-reuse')
    const receiptText = JSON.stringify(reuse)
    assert.ok(receiptText.length <= 400, `第 ${round} 轮复用回执必须 ≤400 字，实际 ${receiptText.length}`)
    assert.deepEqual(reuse.anchors, ANCHORS, `第 ${round} 轮锚点必须是正文三条二级标题`)
    for (const anchor of reuse.anchors) assert.ok(bodies[spec.slug].includes(`${anchor}\n`), `第 ${round} 轮锚点 ${anchor} 要能在正文里对上`)
    assert.equal(reuse.reused.turn, round, '复用回执的 turn 指向本回合的给全文')
    assert.equal(reuse.reused.chars, bodies[spec.slug].length, '复用回执的 chars 是全文长度')
    assert.ok(String(reuse.note || '').includes('load:true'), '回执要带重取指引')
    receipts.push(reuse)
    assert.ok(world.state('r4-long-20').skills.size <= maxSkills, `第 ${round} 轮复用后注册表也超上限`)
  }
  assert.equal(receipts.length, 20, '20 轮各有一份复用回执')
  assert.ok(receipts.every((item) => JSON.stringify(item).length <= 400))

  // 第 20 轮命中改动集合 → 第 21 步补一版；第 22 步必须稳定。
  stage.turn(21)
  const settle = await stage.preStep()
  assert.equal(settle.added, 1, '第 20 轮命中改动了目录集合，第 21 步要补一版')
  stage.turn(22)
  const stable = await stage.preStep()
  assert.equal(stable.added, 0, '集合稳定后不得每步重发目录')
  assert.equal(stable.out, stable.decision, '稳定时 pre-step 原样放行')

  // 目录：20 版，条目数 1→2→3→4→5 后钉在 5；确实顶到上限。
  assert.equal(stage.published.length, 20, '20 轮里集合每轮都变 → 20 版目录')
  const sizes = []
  for (const [index, item] of stage.published.entries()) {
    const message = item.message
    const text = assertCatalogShape(message, entryNames(message), {
      update: index === 0 ? false : true,
      markers: specs.map((spec) => spec.marker),
      dataDir: world.dataDir,
    })
    const count = message.source.entries.length
    sizes.push(count)
    assert.ok(count <= maxSkills, `第 ${index + 1} 版目录 ${count} 条，超过 catalogMaxSkills=${maxSkills}`)
    assert.equal(message.source.bodyHashes.length, count)
    message.source.entries.forEach((entry, entryIndex) => {
      const slug = entry.name.slice('engram:'.length)
      assert.ok(bodies[slug] !== undefined, `目录里不得出现库外技能 ${slug}`)
      assert.equal(message.source.bodyHashes[entryIndex], bodyHashOf(bodies[slug]), 'bodyHashes 要按当前正文重算')
    })
    assert.ok(!text.includes('## '), '目录不带正文二级标题')
  }
  assert.deepEqual(sizes, [1, 2, 3, 4, 5, ...Array.from({ length: 15 }, () => 5)], '条目数到 5 后钉在上限')
  assert.equal(Math.max(...sizes), maxSkills, '20 轮必须真的顶到 catalogMaxSkills=5，否则「≤ 上限」是空断言')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, stage.published.length, '每版目录消息 id 互不相同')

  // 淘汰按名字可验证：第一个 5 条目版含 A；命中 F 后的第一个 5 条目版必须不含 A、含 F。
  const fullCatalogs = stage.published.filter((item) => item.message.source.entries.length === 5)
  assert.ok(fullCatalogs.length >= 15, '20 轮里应有多版满 5 条的目录')
  const firstFull = entryNames(fullCatalogs[0].message).sort()
  assert.deepEqual(firstFull, specs.slice(0, 5).map((spec) => `engram:${spec.slug}`).sort(), '第 5 轮后满目录是 A~E')
  const secondFull = entryNames(fullCatalogs[1].message).sort()
  assert.deepEqual(secondFull, specs.slice(1, 6).map((spec) => `engram:${spec.slug}`).sort(), '命中 F 后淘汰 A，满目录变成 B~F')
  assert.ok(!secondFull.includes(`engram:${SPECS.A.slug}`), '§3.1 淘汰：最早的 A 必须被挤出目录')
  const finalState = world.state('r4-long-20')
  assert.equal(finalState.skills.size, maxSkills, '20 轮后注册表正好在上限')

  // 锚点仍可重取（§3.5）：在册技能 load:true → regive/load；被淘汰的技能 → first/first（安全方向）。
  const inRegistry = new Set(finalState.skills.keys())
  const present = specs.filter((spec) => inRegistry.has(spec.slug))
  const absent = specs.filter((spec) => !inRegistry.has(spec.slug))
  assert.equal(present.length, 5)
  assert.equal(absent.length, 1)
  assert.deepEqual(absent.map((spec) => spec.slug), [SPECS.C.slug], '20 轮末被淘汰的是 C')
  for (const spec of [...present, ...absent]) {
    const reloaded = stage.call({ skill: spec.slug, load: true })
    assert.equal(reloaded.mode, 'skill', 'load:true 必须给全文')
    assert.ok(reloaded.skill.body.includes(spec.marker), 'load:true 要拿回带 marker 的全文')
    assert.ok(reloaded.skill.body.length > 400, '全文不得被裁剪')
    if (inRegistry.has(spec.slug)) {
      assert.equal(reloaded.give.state, 'regive')
      assert.equal(reloaded.give.reason, 'load')
    } else {
      assert.equal(reloaded.give.state, 'first', '被淘汰的技能在注册表里没有记录 → 只能当首次给')
      assert.equal(reloaded.give.reason, 'first')
    }
  }

  // 计量（§3.6）：40 次命中（20 首给 + 20 复用）+ 6 次 load 重取。
  const rows = readUsage(world.dataDir, 500)
  assert.equal(rows.length, 20 * 2 + 6, '20 轮各 2 次调用 + 6 次 load')
  assert.equal(rows.filter((row) => row.reused === 'reuse').length, 20, '20 次复用各记一条')
  assert.equal(rows.filter((row) => row.reused === 'regive').length, present.length, '在册技能 load 记 regive')
  assert.equal(rows.filter((row) => row.reused === 'first').length, 20 + absent.length, '首给口径')
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r4-long-20'), 'usage 只落 8 位会话短哈希')
    assert.ok(row.catalogSize <= maxSkills, `usage 的 catalogSize 超上限：${row.catalogSize}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
  }
  assert.equal(Math.max(...rows.map((row) => row.catalogSize)), maxSkills, 'catalogSize 要真的到过上限')
  for (const row of rows.filter((item) => item.reused === 'reuse')) assert.ok(row.chars <= 400, '复用行按短回执口径记账')
})

/* -------------------------------------------------------------------------- */
/* 2) 删到最后一个技能：走 §3.2 删除分支「已无可用技能」空清单，之后还能恢复       */
/* -------------------------------------------------------------------------- */
await check('#2 技能删到一个不剩 → 发「已无可用技能」空清单，下一步不重复；新建技能后恢复成一条', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const b = makeSkill(world, SPECS.B)
  const stage = world.stage('r4-last-deleted')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  assertCatalogShape(stage.published[0].message, [`engram:${a.slug}`, `engram:${b.slug}`], { update: false, dataDir: world.dataDir })

  // 删掉 B：目录剔除 B（§3.3 集合变化）。
  assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true)
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1, '删掉一条也要整份重发')
  assertCatalogShape(stage.published[1].message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })

  // 再删掉最后一个 A：注册表仍记着 A（目录剔除来自磁盘读不到），但快照条目为 0。
  assert.equal(forgetSkill(world.dataDir, a.slug).deleted, true)
  assert.equal(readSkillBySlug(world.dataDir, a.slug), null, '前置：A 已不在库里')
  assert.equal(world.state('r4-last-deleted').skills.size, 2, '前置：注册表仍记着两条（删库不动内存注册表）')
  assert.deepEqual(stage.call({ skill: a.slug }), { error: 'no-such-skill', tried: a.slug }, '删库后按名取必须明确报错（§3.5）')

  // §3.2 删除分支：曾发过目录 → 发一条「已无可用技能」的空清单（不能静默不发）。
  stage.turn(4)
  const emptyStep = await stage.preStep()
  assert.equal(emptyStep.added, 1, '技能删空后必须发一条空清单告知旧名单作废')
  const empty = stage.published[2]
  assert.equal(empty.message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(empty.message.source.form, 'catalog')
  assert.equal(empty.message.source.update, true, '空清单是整份替换')
  assert.deepEqual(empty.message.source.entries, [], '空清单 entries 为空数组')
  assert.deepEqual(empty.message.source.bodyHashes, [])
  const emptyText = empty.message.content[0].text
  assert.ok(emptyText.includes('（本会话已无可用经验库技能）'), '空清单要明说已无可用技能')
  assert.ok(emptyText.includes('此前的经验库技能清单作废'), '空清单要声明旧名单作废')
  assert.ok(!emptyText.includes('engram:'), '空清单不得再列任何技能名')
  assert.ok(stage.session.surface.nodes.includes(empty.seq))
  assertNoAbsolutePath(JSON.stringify(empty.message), world.dataDir, '空清单')

  // 空清单 digest 稳定：下一步不再重复。
  stage.turn(5)
  const stable = await stage.preStep()
  assert.equal(stable.added, 0, '空清单可见且 digest 一致 → 不重复发')
  assert.equal(stable.out, stable.decision)

  // 恢复：库里有新技能后，命中它 → 目录从空清单恢复成一条（update:true）。
  const d = makeSkill(world, SPECS.D)
  const dOut = stage.call({ skill: d.slug })
  assert.equal(dOut.give.state, 'first', '新技能本会话没给过 → 首给')
  assert.ok(dOut.skill.body.includes(SPECS.D.marker))
  stage.turn(6)
  const recoverStep = await stage.preStep()
  assert.equal(recoverStep.added, 1, '空清单后出现新技能要补发目录')
  const recovered = stage.published[3]
  const recoveredText = assertCatalogShape(recovered.message, [`engram:${d.slug}`], {
    update: true,
    markers: [SPECS.D.marker],
    dataDir: world.dataDir,
  })
  assert.ok(!recoveredText.includes('（本会话已无可用经验库技能）'), '恢复后不得再留着空清单文案')
  assert.equal(recovered.message.source.bodyHashes.length, 1)
  assert.equal(recovered.message.source.bodyHashes[0], bodyHashOf(readSkillBySlug(world.dataDir, d.slug).body))
  stage.turn(7)
  assert.equal((await stage.preStep()).added, 0, '恢复后目录稳定')

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug, d.slug], '删库前后的正常命中照常记账')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'first'])
  // 删库不剔注册表：D 命中时 A/B 还占着注册表条目，所以 catalogSize=3（目录快照里只有 D）。
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 3])
})

/* -------------------------------------------------------------------------- */
/* 3) 目录结构合法但 digest 被改坏：bodyHashes=null；entries 名字被篡改成库外技能  */
/* -------------------------------------------------------------------------- */
await check('#3 目录可见但 bodyHashes=null / entries 名字被篡改 → 都从技能库重算并自愈，旧日志不改写', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const b = makeSkill(world, SPECS.B)
  const aBody = readSkillBySlug(world.dataDir, a.slug).body
  const bBody = readSkillBySlug(world.dataDir, b.slug).body
  const expectedHashes = [bodyHashOf(aBody), bodyHashOf(bBody)]
  const stage = world.stage('r4-damaged-digest')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${a.slug}`, `engram:${b.slug}`], { update: false, dataDir: world.dataDir })
  assert.deepEqual(v1.message.source.bodyHashes, expectedHashes)

  // 坏法 1：entries 结构合法，但 bodyHashes 被写成 null（digest 里的正文指纹丢了）。
  stage.tamper(v1.seq, (source) => { source.bodyHashes = null })
  assert.ok(stage.session.surface.nodes.includes(v1.seq), '坏目录仍在可见面（不是被遮罩）')
  assert.ok(Array.isArray(stage.session.eventAt(v1.seq).data.source.entries), 'entries 仍合法，坏的是 digest 依据')
  stage.turn(3)
  const heal1 = await stage.preStep()
  assert.equal(heal1.added, 1, 'bodyHashes 读不出时 digest 判不出来，必须自愈重发')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${a.slug}`, `engram:${b.slug}`], { update: true, dataDir: world.dataDir })
  assert.deepEqual(v2.message.source.bodyHashes, expectedHashes, 'bodyHashes 必须从技能库重算')
  assert.deepEqual(v2.message.source.entries.map((entry) => entry.description), [SPECS.A.description, SPECS.B.description], '描述从技能库重读')
  assert.ok(v2.seq > v1.seq)
  assert.equal(stage.session.eventAt(v1.seq).data.source.bodyHashes, null, '坏日志保持原样（历史只追加）')

  // 坏法 2：entries 里塞进库里不存在的技能名（结构合法、digest 与快照不符）。
  stage.tamper(v2.seq, (source) => {
    source.entries[0] = { name: 'engram:evil-injected', description: '瞎写的描述' }
  })
  stage.turn(4)
  const heal2 = await stage.preStep()
  assert.equal(heal2.added, 1, 'entries 被篡改后 digest 与快照不符，必须自愈重发')
  const v3 = stage.published[2]
  const v3Text = assertCatalogShape(v3.message, [`engram:${a.slug}`, `engram:${b.slug}`], { update: true, dataDir: world.dataDir })
  assert.ok(!v3Text.includes('evil-injected'), '自愈目录不得沿用被篡改的技能名')
  assert.ok(!JSON.stringify(v3.message).includes('瞎写的描述'), '自愈目录不得沿用被篡改的描述')
  assert.deepEqual(v3.message.source.bodyHashes, expectedHashes, '自愈后正文指纹仍与库一致')
  assert.equal(stage.catalogEvents().length, 3)
  assert.equal(stage.session.eventAt(v2.seq).data.source.entries[0].name, 'engram:evil-injected', '被篡改的日志保持原样（不修历史）')

  // 自愈后稳定，且正文复用不受影响。
  stage.turn(5)
  const stable = await stage.preStep()
  assert.equal(stable.added, 0, '自愈后下一步不得反复重发')
  const reuse = stage.call({ skill: a.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.deepEqual(reuse.anchors, ANCHORS)
  assert.ok(JSON.stringify(reuse).length <= 400)
  assert.equal(reuse.reused.chars, aBody.length)
})

/* -------------------------------------------------------------------------- */
/* 4) 两会话同一技能：只压缩 A → A 重给并换目录，B 仍复用、目录不动               */
/* -------------------------------------------------------------------------- */
await check('#4 两会话同技能、只压缩 A：A regive+换目录、B 仍 reuse 且不发目录，账本互不串', async () => {
  const world = newWorld()
  const x = makeSkill(world, SPECS.A)
  const xBody = readSkillBySlug(world.dataDir, x.slug).body
  const alpha = world.stage('r4-twin-a')
  const beta = world.stage('r4-twin-b')

  alpha.turn(1)
  assert.equal((await alpha.preStep()).added, 0, 'A 还没命中过，不发目录')
  assert.equal(alpha.call({ skill: x.slug }).give.state, 'first')
  beta.turn(1)
  assert.equal((await beta.preStep()).added, 0, 'B 的注册表独立，A 的命中不替 B 发目录')
  const betaFirst = beta.call({ skill: x.slug })
  assert.equal(betaFirst.give.state, 'first', '另一个会话给过全文，不能把 B 判成复用')

  alpha.turn(2)
  assert.equal((await alpha.preStep()).added, 1)
  beta.turn(2)
  assert.equal((await beta.preStep()).added, 1)
  assert.notEqual(alpha.published[0].message.id, beta.published[0].message.id, '两会话不共用同一条目录消息')
  assert.equal(alpha.catalogEvents().length, 1)
  assert.equal(beta.catalogEvents().length, 1)
  assert.deepEqual(visibleCatalogSeqs(beta), [beta.published[0].seq], 'B 的目录在可见面里')

  const alphaReuse = alpha.call({ skill: x.slug })
  assert.equal(alphaReuse.mode, 'skill-reuse')
  assert.equal(alphaReuse.reused.turn, 1, 'A 的回执记 A 自己第 1 回合')
  assert.equal(alphaReuse.reused.chars, xBody.length)
  const betaReuse = beta.call({ skill: x.slug })
  assert.equal(betaReuse.mode, 'skill-reuse')
  assert.equal(betaReuse.reused.turn, 1, 'B 的回执也记自己第 1 回合')
  assert.deepEqual(betaReuse.anchors, ANCHORS)

  // 只压缩 A：遮罩 A 的目录和 A 的全部工具结果；B 的可见面一条不动。
  const betaCatalogSeq = beta.published[0].seq
  alpha.hide([alpha.published[0].seq, ...alpha.resultSeqs])
  assert.equal(visibleCatalogSeqs(alpha).length, 0, 'A 的目录被遮罩')
  assert.equal(visibleCatalogSeqs(beta).length, 1, 'B 的目录不受 A 压缩影响')

  // B 下一步：目录没变、正文结果还在 → 不重发、继续复用。
  beta.turn(3)
  const betaStep3 = await beta.preStep()
  assert.equal(betaStep3.added, 0, 'A 被压缩不得让 B 重发目录')
  assert.equal(betaStep3.out, betaStep3.decision)
  const betaReuse2 = beta.call({ skill: x.slug })
  assert.equal(betaReuse2.mode, 'skill-reuse', 'B 的正文结果没被遮罩，仍走复用')
  assert.equal(betaReuse2.reused.turn, 1)
  assert.equal(betaReuse2.regiveNote, undefined, '复用回执不带「上文可能被压缩」提示')

  // A 下一步：目录被遮罩 → 补发；正文结果被遮罩 → 命中重给全文。
  alpha.turn(3)
  const alphaStep3 = await alpha.preStep()
  assert.equal(alphaStep3.added, 1, 'A 的目录被遮罩后必须补发')
  const alphaV2 = alpha.published[1]
  assertCatalogShape(alphaV2.message, [`engram:${x.slug}`], { update: true, markers: [SPECS.A.marker], dataDir: world.dataDir })
  assert.notEqual(alphaV2.message.id, alpha.published[0].message.id)
  assert.notEqual(alphaV2.message.id, beta.published[0].message.id)
  const alphaRegive = alpha.call({ skill: x.slug })
  assert.equal(alphaRegive.mode, 'skill')
  assert.equal(alphaRegive.give.state, 'regive')
  assert.equal(alphaRegive.give.reason, 'shadowed')
  assert.ok(String(alphaRegive.regiveNote || '').includes('压缩'), 'A 的重给要明说上文可能已被压缩')
  assert.ok(alphaRegive.skill.body.includes(SPECS.A.marker))
  assert.equal(alphaRegive.skill.body.length, xBody.length)
  // 重给之后本会话的回执指向新的给全文回合。
  const alphaReuseAfter = alpha.call({ skill: x.slug })
  assert.equal(alphaReuseAfter.mode, 'skill-reuse')
  assert.equal(alphaReuseAfter.reused.turn, 3, '重给后复用回执指向第 3 回合的新全文')

  // 可见面与日志：A 两条目录、B 一条；B 的目录 seq 始终在可见面里。
  assert.equal(alpha.catalogEvents().length, 2)
  assert.equal(beta.catalogEvents().length, 1)
  assert.deepEqual(visibleCatalogSeqs(beta), [betaCatalogSeq], 'B 的目录 seq 始终不变')
  assert.deepEqual(visibleCatalogSeqs(alpha), [alphaV2.seq], 'A 的可见面里换成补发的新目录')

  // 注册表按会话分桶（§3.1）：giveCount 各自累计，不共享。
  const stateA = world.state('r4-twin-a')
  const stateB = world.state('r4-twin-b')
  assert.notEqual(stateA, stateB)
  assert.equal(stateA.skills.size, 1)
  assert.equal(stateB.skills.size, 1)
  assert.equal(stateA.skills.get(x.slug).giveCount, 2, 'A 给过两次全文（首给 + 重给）')
  assert.equal(stateB.skills.get(x.slug).giveCount, 1, 'B 只给过一次全文')

  // 两边的下一步都稳定。
  beta.turn(4)
  assert.equal((await beta.preStep()).added, 0)
  alpha.turn(4)
  assert.equal((await alpha.preStep()).added, 0)

  // usage：A 四条、B 三条，按会话短哈希分开，同一技能的 bodyHash 一致。
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 7)
  const alphaRows = rows.filter((row) => row.session === sessionHashOf('r4-twin-a'))
  const betaRows = rows.filter((row) => row.session === sessionHashOf('r4-twin-b'))
  assert.notEqual(sessionHashOf('r4-twin-a'), sessionHashOf('r4-twin-b'))
  assert.equal(alphaRows.length, 4)
  assert.equal(betaRows.length, 3)
  assert.deepEqual(alphaRows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse'])
  assert.deepEqual(betaRows.map((row) => row.reused), ['first', 'reuse', 'reuse'])
  assert.deepEqual(alphaRows.map((row) => row.catalogSize), [1, 1, 1, 1])
  assert.deepEqual(betaRows.map((row) => row.catalogSize), [1, 1, 1])
  for (const row of [...alphaRows, ...betaRows]) {
    assert.equal(row.skill, x.slug)
    assert.equal(row.bodyHash, bodyHashOf(xBody))
  }
  assert.equal(alphaRows[2].reuseReason, 'shadowed', 'A 的重给按 shadowed 记账')
  assert.equal(betaRows[1].reuseReason, 'visible', 'B 的复用仍按 visible 记账')
  assert.equal(betaRows[2].reuseReason, 'visible', 'B 第二次复用也按 visible 记账')
})

/* -------------------------------------------------------------------------- */
/* 5) 防抖动：旧目录仍可见而 digest 相同不重发；旧目录 digest 过期时必须补发      */
/* -------------------------------------------------------------------------- */
await check('#5 重发后旧目录仍在 surface：digest 相同不重发；只藏新目录后旧目录过期必须补发', async () => {
  const world = newWorld()
  const a = makeSkill(world, SPECS.A)
  const b = makeSkill(world, SPECS.B)
  const c = makeSkill(world, SPECS.C)
  const bodies = {
    [a.slug]: readSkillBySlug(world.dataDir, a.slug).body,
    [b.slug]: readSkillBySlug(world.dataDir, b.slug).body,
    [c.slug]: readSkillBySlug(world.dataDir, c.slug).body,
  }
  const stage = world.stage('r4-anti-jitter')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${a.slug}`, `engram:${b.slug}`], { update: false, dataDir: world.dataDir })

  // 再命中 C：集合 2→3，v2 整份替换；v1 仍留在 surface 里（宿主不删被替换的旧消息）。
  assert.equal(stage.call({ skill: c.slug }).give.state, 'first')
  stage.turn(3)
  const v2Step = await stage.preStep()
  assert.equal(v2Step.added, 1, '集合变了要整份重发')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${a.slug}`, `engram:${b.slug}`, `engram:${c.slug}`], {
    update: true,
    markers: [SPECS.A.marker, SPECS.B.marker, SPECS.C.marker],
    dataDir: world.dataDir,
  })
  assert.equal(v2.message.source.update, true)
  assert.deepEqual(visibleCatalogSeqs(stage), [v1.seq, v2.seq], '旧目录 v1 与新目录 v2 同时在可见面里')
  const historyWhenTwoVisible = catalogHistoryOf(stage.session, world.state('r4-anti-jitter'))
  assert.equal(historyWhenTwoVisible.visibleSeq, v2.seq, '可见面有多条目录时，当前目录取最新一条')

  // 但两条目录的 digest 不同（v1 是旧集合）：只要最新可见的 v2 与快照一致，就必须不再重发。
  assert.equal(historyWhenTwoVisible.entries.length, 3, '当前目录（v2）是三条')
  assert.equal(v1.message.source.entries.length, 2, '前置：旧目录 v1 只有两条，与当前目录确实不同')
  assert.notEqual(historyWhenTwoVisible.visibleDigest, catalogDigestOf({
    entries: v1.message.source.entries,
    bodyHashes: v1.message.source.bodyHashes,
  }), '前置：旧目录 v1 的 digest 与当前目录不同，旧目录不是当前目录')
  for (let step = 4; step <= 8; step += 1) {
    stage.turn(step)
    const stableStep = await stage.preStep()
    assert.equal(stableStep.added, 0, `第 ${step} 步：最新可见目录 digest 相同，不得因旧目录还在而重发`)
    assert.equal(stableStep.out, stableStep.decision, `第 ${step} 步应原样放行`)
    assert.equal(stage.published.length, 2)
  }

  // 只压缩新目录 v2：可见面里还留着旧目录 v1，但 v1 的 digest 已过期（少一个技能）。
  stage.hide([v2.seq])
  assert.deepEqual(visibleCatalogSeqs(stage), [v1.seq], '压缩后只剩旧目录 v1 在可见面')
  assert.ok(stage.session.surface.nodes.includes(v1.seq))
  stage.turn(9)
  const staleStep = await stage.preStep()
  assert.equal(staleStep.added, 1, '可见的旧目录 digest 已过期，必须再补发（不能把旧目录当当前目录）')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, [`engram:${a.slug}`, `engram:${b.slug}`, `engram:${c.slug}`], {
    update: true,
    dataDir: world.dataDir,
  })
  assert.ok(v3.seq > v2.seq, '补发落在新 seq')
  assert.equal(v3.message.source.update, true, '补发是整份替换')
  assert.equal(v3.message.source.bodyHashes.length, 3)
  assert.equal(v3.message.source.bodyHashes[0], bodyHashOf(bodies[a.slug]))
  assert.equal(v3.message.source.bodyHashes[1], bodyHashOf(bodies[b.slug]))
  assert.equal(v3.message.source.bodyHashes[2], bodyHashOf(bodies[c.slug]))
  assert.deepEqual(visibleCatalogSeqs(stage), [v1.seq, v3.seq], '旧目录 v1 仍在，但当前目录是 v3')
  assert.equal(catalogHistoryOf(stage.session, world.state('r4-anti-jitter')).visibleSeq, v3.seq)

  // 防抖动：v3 可见后再连走多步，不得反复补发。
  for (let step = 10; step <= 13; step += 1) {
    stage.turn(step)
    const stableStep = await stage.preStep()
    assert.equal(stableStep.added, 0, `第 ${step} 步：最新可见目录 digest 相同，不得重发`)
  }
  assert.equal(stage.published.length, 3)
  assert.equal(stage.catalogEvents().length, 3)
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三版目录 id 互不相同')
  assert.equal(stage.catalogEvents().filter((event) => event.data.source.entries.length === 2).length, 1, '日志里那条旧的两条目目录保持原样')

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug, c.slug], '三次命中照常记账')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'first'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 3])
})

for (const base of TEMP_DIRS) {
  try {
    fs.rmSync(base, { recursive: true, force: true })
  } catch {}
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
