/**
 * 迭代 R5 · 模拟真实使用（2026-11-16）
 *
 * 第 5 轮按任务单给的五个角度演真实长跑剧本，但**剧本与断言都不复用**既有
 * `iter-simuse.test.mjs`、`iter-r2-simuse.test.mjs`、`iter-r3-simuse.test.mjs`、
 * `iter-r4-simuse.test.mjs`：
 *
 * 1. 20 轮 3 技能交替：三种技能各自三条不同二级标题 → 复用回执的锚点必须**按技能**对上，
 *    目录只发 3 版（17 步复用不触发重发），注册表 giveCount/turn/reuses 逐项核；末尾只遮
 *    B 的正文结果 → B 单条 regive，A/C 仍 reuse（同一会话内**按技能**判可见面，不是整会话）。
 * 2. 连续两次压缩之间技能正文被更新：两次压缩补发都带 update:true，但第二次补发里的
 *    bodyHash/描述必须按更新后的库重算（不是重放第一次补发的旧值）；正文变了再命中走
 *    `body-changed` 重给，回执锚点换成新标题。
 * 3. 删掉**从没命中过**的库内技能 → 目录不变、不重发；再删掉注册表里的技能 → 剔除该条、
 *    整份重发，注册表不被删库动作清理，按名重取明确 no-such-skill。
 * 4. 目录在可见面但 `entries=null`（同时正文文本被写成一句假清单）→ 下一步按库自愈重发，
 *    条目/bodyHashes 全部重算、不沿用假清单，坏日志保持原样，之后稳定。
 * 5. 两会话交替命中同一技能：各自首次都判 first（注册表按会话分桶），B 多命中一个技能、
 *    删掉该技能后只有 B 的目录变（A 不动）；压缩只作用于 A 时 A regive/B 仍 reuse。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`：
 * §3.1 注册表/淘汰、§3.2 目录条目与两套文案、§3.3 可见面补发（update:true）、
 * §3.4 三态（首给全文 / 复用 ≤400 字 + 3 条锚点 / 重给全文）、§3.5 重取与 no-such-skill、
 * §3.6 计量（复用只记 usage，不动 uses/lastUsedAt）、§5 配置项默认值。
 *
 * 会话是手搓的：`seq` 单调递增、每 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里仍在，对应宿主 shadowedSeqs）。
 * 目录入日志按 JSON 深拷贝（模拟宿主序列化），第 4 条就在日志副本上改坏数据。
 *
 * Run: node kernel/tests/iter-r5-simuse.test.mjs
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r5-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/**
 * 正文 >400 字、恰好三条二级标题。
 * 每个技能用**不同的**二级标题：复用回执的锚点必须逐条对上自己的正文，不能张冠李戴。
 */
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
    slug: 'r5-sim-a',
    name: 'R5 长会话 PowerShell 写入',
    description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号',
    triggers: ['ps1'],
    marker: 'R5SIMA1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  },
  B: {
    slug: 'r5-sim-b',
    name: 'R5 长会话研学课 PPT',
    description: '做研学课 PPT 先定主题色再排版，标题字号压一档',
    triggers: ['ppt'],
    marker: 'R5SIMB2',
    headings: ['## 排版顺序', '## 字号', '## 交付'],
  },
  C: {
    slug: 'r5-sim-c',
    name: 'R5 长会话 Excel 清洗',
    description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数',
    triggers: ['xlsx'],
    marker: 'R5SIMC3',
    headings: ['## 清洗顺序', '## 校验', '## 回滚'],
  },
  U: {
    slug: 'r5-sim-u',
    name: 'R5 没命中过的技能',
    description: '本会话从没命中过的库内技能，只用来验证「删它不影响目录」',
    triggers: ['unused'],
    marker: 'R5SIMU4',
    headings: ['## 用法', '## 注意', '## 收尾'],
  },
}

const makeSkill = (dataDir, spec, over = {}) => createSkill(dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r5_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
  ...over,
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
          resultSeqs.push(session.seq)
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
      }
      stages.set(sessionId, stage)
      return stage
    },
  }
}

const CATALOG_ENTRY_KEYS = ['description', 'name']
const entryNames = (message) => message.source.entries.map((entry) => entry.name)
const bodyOf = (dataDir, slug) => readSkillBySlug(dataDir, slug).body
const assertNoBodyLeak = (text, marker, label) => {
  assert.ok(!String(text).includes(marker), `${label} 不得含正文细节 ${marker}`)
}
const assertNoAbsolutePath = (text, dataDir, label) => {
  assert.ok(!String(text).includes(dataDir), `${label} 不得含绝对路径`)
}
/** 可见面里剩下的目录消息 seq。 */
const visibleCatalogSeqs = (stage) => stage.session.surface.nodes.filter((seq) => {
  const event = stage.session.eventAt(seq)
  return event !== undefined && event !== null
    && event.type === 'user/message'
    && event.data !== undefined && event.data !== null
    && event.data.source !== undefined && event.data.source !== null
    && event.data.source.kind === SESSION_CATALOG_KIND
})
/** 目录消息形状（§3.2）：只有 name + description、engram: 前缀、bodyHashes 与条目同序同数。 */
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
  for (const marker of options.markers || []) assertNoBodyLeak(JSON.stringify(message), marker, '目录')
  if (options.dataDir !== undefined) assertNoAbsolutePath(JSON.stringify(message), options.dataDir, '目录')
  return text
}
/** 目录条目按 name 字典序：注册表 LRU 顺序不得改变目录内容（digest 稳定）。 */
const assertCatalogOrderAndHashes = (message, dataDir) => {
  const names = entryNames(message)
  assert.deepEqual(names, names.slice().sort(), '目录条目必须按 name 字典序')
  names.forEach((name, index) => {
    const slug = name.slice('engram:'.length)
    const body = bodyOf(dataDir, slug)
    assert.equal(message.source.bodyHashes[index], bodyHashOf(body), `bodyHashes[${index}] 要按当前正文计算`)
  })
}

/* -------------------------------------------------------------------------- */
/* 1) 20 轮 3 技能交替：3 版目录、按技能锚点、只遮 B 时 B 单条 regive            */
/* -------------------------------------------------------------------------- */
await check('#1 20轮3技能交替：目录只3版且≤5、锚点按技能对上；只遮B的正文 → B regive、A/C 仍 reuse', async () => {
  const world = newWorld()
  assert.equal(world.config.catalogMaxSkills, 5, '前置：§5 默认上限就是 5')
  const specs = [SPECS.A, SPECS.B, SPECS.C]
  for (const spec of specs) makeSkill(world.dataDir, spec)
  const bodies = Object.fromEntries(specs.map((spec) => [spec.slug, bodyOf(world.dataDir, spec.slug)]))
  for (const spec of specs) assert.ok(bodies[spec.slug].length > 400, '前置：正文要够长，才能区分全文与短回执')

  const stage = world.stage('r5-long-20')
  const receipts = []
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
      assert.equal(out.mode, 'skill', `第 ${round} 轮该技能本会话没给过 → 全文`)
      assert.equal(out.give.state, 'first')
      assert.ok(out.skill.body.includes(spec.marker))
      firstTurnOf[spec.slug] = round
      continue
    }
    assert.equal(out.mode, 'skill-reuse', `第 ${round} 轮应走复用短回执`)
    const receiptText = JSON.stringify(out)
    assert.ok(receiptText.length <= 400, `第 ${round} 轮复用回执必须 ≤400 字，实际 ${receiptText.length}`)
    assert.equal(out.skill, spec.slug)
    assert.equal(out.reused.turn, firstTurnOf[spec.slug], '回执指向该技能自己首给全文的回合')
    assert.equal(out.reused.chars, bodies[spec.slug].length, '回执 chars 是全文长度')
    assert.deepEqual(out.anchors, spec.headings, '锚点必须是**该技能**正文的三条二级标题，不能张冠李戴')
    for (const anchor of out.anchors) assert.ok(bodies[spec.slug].includes(`${anchor}\n`), `锚点 ${anchor} 要能在正文里对上`)
    assert.ok(String(out.note || '').includes('load:true'), '回执要带 load:true 重取指引')
    receipts.push(out)
  }
  assert.equal(receipts.length, 17, '20 轮里第 4 轮起都是复用')
  // 每个技能各拿到自己标题的锚点（不是写死一套）。
  for (const spec of specs) {
    const own = receipts.filter((item) => item.skill === spec.slug)
    assert.ok(own.length > 0)
    for (const item of own) assert.deepEqual(item.anchors, spec.headings)
  }

  // 目录：20 轮里集合只在第 2/3/4 步变化 → 只 3 版；条目 1→2→3 且 ≤ catalogMaxSkills。
  assert.equal(stage.published.length, 3, '17 步复用不得触发目录重发')
  assert.deepEqual(stage.published.map((item) => item.message.source.entries.length), [1, 2, 3])
  assert.equal(stage.published[0].message.source.update, undefined, '首发不写 update')
  assert.deepEqual(stage.published.slice(1).map((item) => item.message.source.update), [true, true], '集合变化是整份替换')
  const expectedNames = specs.map((spec) => `engram:${spec.slug}`)
  for (const [index, item] of stage.published.entries()) {
    const names = entryNames(item.message)
    assert.ok(names.length <= world.config.catalogMaxSkills, '目录条目不得超过 catalogMaxSkills=5')
    // 集合只增不减：第 k 版目录正好是前 k+1 个技能（按 name 字典序）。
    assert.deepEqual(names, expectedNames.slice(0, index + 1), '目录条目应当是逐步增长的同一集合')
    for (const name of names) assert.ok(expectedNames.includes(name), `目录不得出现库外技能 ${name}`)
    assertCatalogShape(item.message, names, {
      markers: specs.map((spec) => spec.marker),
      dataDir: world.dataDir,
    })
    assertCatalogOrderAndHashes(item.message, world.dataDir)
  }
  assert.deepEqual(entryNames(stage.published[2].message), [`engram:${SPECS.A.slug}`, `engram:${SPECS.B.slug}`, `engram:${SPECS.C.slug}`].sort())
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三版目录 id 互不相同')

  // 注册表计数：giveCount 仍是 1（复用不重置），turn 钉在首给回合，reuses 各自累计。
  const state = world.state('r5-long-20')
  assert.equal(state.skills.size, 3)
  const expectedReuses = { [SPECS.A.slug]: 6, [SPECS.B.slug]: 6, [SPECS.C.slug]: 5 }
  for (const spec of specs) {
    const entry = state.skills.get(spec.slug)
    assert.equal(entry.turn, firstTurnOf[spec.slug], `${spec.slug} 的 turn 必须一直是首给回合`)
    assert.equal(entry.giveCount, 1, `${spec.slug} 只给过一次全文`)
    assert.equal(entry.reuses, expectedReuses[spec.slug], `${spec.slug} 的复用次数要精确累计`)
    assert.equal(entry.bodyHash, bodyHashOf(bodies[spec.slug]))
  }

  // 第 21 步：只把 B 的正文结果移出可见面（A/C 的结果仍在）。
  stage.hide([stage.resultSeqs[1]])
  assert.deepEqual(visibleCatalogSeqs(stage), stage.published.map((item) => item.seq), '目录一条没动')
  stage.turn(21)
  const step21 = await stage.preStep()
  assert.equal(step21.added, 0, '目录没被压缩、正文变了不改变目录内容 → 不得重发')
  const afterA = stage.call({ skill: SPECS.A.slug })
  const afterB = stage.call({ skill: SPECS.B.slug })
  const afterC = stage.call({ skill: SPECS.C.slug })
  assert.equal(afterA.mode, 'skill-reuse', 'A 的正文结果仍可见 → 继续复用')
  assert.deepEqual(afterA.anchors, SPECS.A.headings)
  assert.equal(afterB.mode, 'skill', '只有 B 的结果被遮罩 → B 必须重给全文')
  assert.equal(afterB.give.state, 'regive')
  assert.equal(afterB.give.reason, 'shadowed', '按可见面判遮罩')
  assert.ok(String(afterB.regiveNote || '').includes('压缩'), '重给要明说上文可能已被压缩')
  assert.equal(afterB.skill.body, bodies[SPECS.B.slug], '重给要拿回与磁盘一致的全文')
  assert.equal(afterC.mode, 'skill-reuse', 'C 的正文结果仍可见 → 继续复用')
  assert.deepEqual(afterC.anchors, SPECS.C.headings)
  // 重给后 B 的锚点回合换成第 21 回合；A/C 不受影响。
  const afterBReuse = stage.call({ skill: SPECS.B.slug })
  assert.equal(afterBReuse.mode, 'skill-reuse')
  assert.equal(afterBReuse.reused.turn, 21, '重给后复用回执指向新的给全文回合')

  // 锚点仍可重取（§3.5）：load:true 强制全文，之后复用回执指向第 21 回合。
  const reloaded = stage.call({ skill: SPECS.A.slug, load: true })
  assert.equal(reloaded.mode, 'skill')
  assert.equal(reloaded.give.state, 'regive')
  assert.equal(reloaded.give.reason, 'load')
  assert.equal(reloaded.skill.body, bodies[SPECS.A.slug], 'load:true 必须拿回完整正文')
  const afterReloadReuse = stage.call({ skill: SPECS.A.slug })
  assert.equal(afterReloadReuse.mode, 'skill-reuse')
  assert.equal(afterReloadReuse.reused.turn, 21, 'load 重给后复用回执指向本回合')
  assert.deepEqual(afterReloadReuse.anchors, SPECS.A.headings)

  // 再走一步：目录仍稳定；注册表大小不超上限。
  stage.turn(22)
  assert.equal((await stage.preStep()).added, 0, '目录内容稳定，不得重发')
  assert.ok(world.state('r5-long-20').skills.size <= world.config.catalogMaxSkills)

  // 计量（§3.6）：20 轮 + 第 21 回合 4 次命中 + 1 次 load + 1 次复用。
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 26, '20 + 4 + 1 + 1 各记一条 usage')
  assert.equal(rows.filter((row) => row.reused === 'first').length, 3)
  assert.equal(rows.filter((row) => row.reused === 'reuse').length, 21)
  assert.equal(rows.filter((row) => row.reused === 'regive').length, 2)
  assert.deepEqual(rows.map((row) => row.reused), [
    'first', 'first', 'first',
    ...Array.from({ length: 17 }, () => 'reuse'),
    'reuse', 'regive', 'reuse', 'reuse', 'regive', 'reuse',
  ])
  assert.deepEqual(rows.slice(0, 3).map((row) => row.catalogSize), [1, 2, 3], 'catalogSize 随首次命中增长')
  assert.ok(rows.slice(3).every((row) => row.catalogSize === 3), '复用时 catalogSize 稳定在 3')
  assert.equal(rows[21].reuseReason, 'shadowed', 'B 的重给按 shadowed 记账')
  assert.equal(rows[24].reuseReason, 'load', 'load 重取按 load 记账')
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r5-long-20'), 'usage 只落 8 位会话短哈希')
    assert.ok(specs.some((spec) => spec.slug === row.skill), `usage 的 skill 只能是本剧本的三个技能：${row.skill}`)
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
    if (row.reused === 'reuse') assert.ok(row.chars <= 400, '复用行按短回执口径记账')
  }
})

/* -------------------------------------------------------------------------- */
/* 2) 连续两次压缩之间正文被更新：补发按当前库重算，bodyHash/描述不是旧值        */
/* -------------------------------------------------------------------------- */
await check('#2 连续两次压缩+中间正文更新：两次补发都 update:true，第二次按新正文重算，命中走 body-changed', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const body1 = bodyOf(world.dataDir, a.slug)
  const firstTurnEntry = { bodyHash: bodyHashOf(body1) }
  const stage = world.stage('r5-double-compact-body')

  stage.turn(1)
  await stage.preStep()
  const firstHit = stage.call({ skill: a.slug })
  assert.equal(firstHit.give.state, 'first')

  stage.turn(2)
  const firstPublish = await stage.preStep()
  assert.equal(firstPublish.added, 1, '命中后发首发目录')
  const v1 = stage.published[0]
  assert.equal(v1.message.source.update, undefined)
  assertCatalogShape(v1.message, [`engram:${a.slug}`], { markers: [SPECS.A.marker], dataDir: world.dataDir })
  assert.deepEqual(v1.message.source.bodyHashes, [firstTurnEntry.bodyHash])
  assert.equal(v1.message.source.entries[0].description, SPECS.A.description)

  // 第一次压缩：遮掉首发目录（日志里仍在）。
  stage.hide([v1.seq])
  assert.ok(stage.session.eventAt(v1.seq), '首发目录仍在日志里')
  assert.equal(visibleCatalogSeqs(stage).length, 0)
  stage.turn(3)
  const secondPublish = await stage.preStep()
  assert.equal(secondPublish.added, 1, '第一次压缩后要补发整份替换')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.deepEqual(v2.message.source.bodyHashes, [firstTurnEntry.bodyHash], '此时正文没变，补发沿用旧正文指纹')
  assert.ok(v2.message.content[0].text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'), '补发要明说旧名单作废')
  assert.ok(v2.seq > v1.seq, '补发落在新 seq')
  assert.deepEqual(visibleCatalogSeqs(stage), [v2.seq], '可见面里换成补发的新目录')

  // 第一次压缩不影响正文可见性 → 再命中仍复用。
  const reuseBeforeEdit = stage.call({ skill: a.slug })
  assert.equal(reuseBeforeEdit.mode, 'skill-reuse')
  assert.deepEqual(reuseBeforeEdit.anchors, SPECS.A.headings)

  // 两次压缩之间：技能正文与描述都被更新（模拟用户回写/改稿）。
  const updated = makeSkill(world.dataDir, { ...SPECS.A, description: 'R5 改稿后的描述：先写步骤再验收' }, {
    body: makeBody(SPECS.A, ['## 新做法', '## 新避坑', '## 新验收'], '（已改稿）'),
  })
  assert.equal(updated.slug, a.slug, '同一 slug 覆盖更新')
  const body2 = bodyOf(world.dataDir, a.slug)
  assert.notEqual(bodyHashOf(body2), bodyHashOf(body1), '前置：正文指纹必须真的变了')
  assert.notEqual(body2, body1)

  stage.turn(4)
  const editPublish = await stage.preStep()
  assert.equal(editPublish.added, 1, '正文变了 digest 就变 → 必须整份重发')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.deepEqual(v3.message.source.bodyHashes, [bodyHashOf(body2)], '重发必须按更新后的正文重算（不是重放旧值）')
  assert.equal(v3.message.source.entries[0].description, 'R5 改稿后的描述：先写步骤再验收', '描述也要按更新后的技能重读')
  assertNoBodyLeak(JSON.stringify(v3.message), SPECS.A.marker, '改稿后的目录')

  // 正文变了再命中 → body-changed 重给全文；随后复用回执锚点换成新标题。
  const afterEdit = stage.call({ skill: a.slug })
  assert.equal(afterEdit.mode, 'skill')
  assert.equal(afterEdit.give.state, 'regive')
  assert.equal(afterEdit.give.reason, 'body-changed', '§3.4 正文变了走重给')
  assert.equal(afterEdit.skill.body, body2, '重给要拿更新后的正文')
  assert.ok(afterEdit.skill.body.includes('## 新做法'))
  const reuseAfterEdit = stage.call({ skill: a.slug })
  assert.equal(reuseAfterEdit.mode, 'skill-reuse')
  assert.deepEqual(reuseAfterEdit.anchors, ['## 新做法', '## 新避坑', '## 新验收'], '改稿后锚点必须换成新标题')

  // 第二次压缩：遮掉「第一次压缩补发出来的新目录」以及改稿后重发的目录，下一步仍要补发。
  stage.hide([stage.published.at(-1).seq])
  stage.turn(5)
  const thirdPublish = await stage.preStep()
  assert.equal(thirdPublish.added, 1, '第二次压缩后仍要补发整份替换')
  const v4 = stage.published[3]
  assertCatalogShape(v4.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.deepEqual(v4.message.source.bodyHashes, [bodyHashOf(body2)], '第二次补发也按当前库重算')
  assert.ok(v4.seq > v3.seq)
  assert.deepEqual(visibleCatalogSeqs(stage), [v2.seq, v4.seq], 'v2 仍可见，但当前目录是 v4')

  // 稳定：再走一步不得重复发。
  stage.turn(6)
  assert.equal((await stage.preStep()).added, 0, 'v4 可见且 digest 一致 → 不得重发')

  // 日志：4 条目录事件都保留原样（v1 旧描述、v2 旧正文指纹、v3 新描述）。
  assert.equal(stage.catalogEvents().length, 4)
  assert.equal(stage.session.eventAt(v1.seq).data.source.entries[0].description, SPECS.A.description)
  assert.equal(stage.session.eventAt(v2.seq).data.source.update, true)
  assert.equal(stage.session.eventAt(v3.seq).data.source.entries[0].description, 'R5 改稿后的描述：先写步骤再验收')

  // 计量：bodyHash 在改稿前后必须分得开。
  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse'], '一次首给、压缩后复用、改稿重给、改稿复用')
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'body-changed', 'visible'])
  assert.equal(rows[0].bodyHash, bodyHashOf(body1))
  assert.equal(rows[1].bodyHash, bodyHashOf(body1), '复用行仍记旧正文指纹')
  assert.equal(rows[2].bodyHash, bodyHashOf(body2), '改稿重给记新正文指纹')
  assert.equal(rows[3].bodyHash, bodyHashOf(body2))
  for (const row of rows) assert.equal(row.session, sessionHashOf('r5-double-compact-body'))
})

/* -------------------------------------------------------------------------- */
/* 3) 删除：先删「没命中过」的技能（目录不动），再删注册表里的技能（剔除并重发）   */
/* -------------------------------------------------------------------------- */
await check('#3 删掉没命中过的库内技能 → 目录不重发；删掉注册表里的技能 → 剔除该条整份重发', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const unused = makeSkill(world.dataDir, SPECS.U)
  const stage = world.stage('r5-delete-two-kinds')

  stage.turn(1)
  await stage.preStep()
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${a.slug}`, `engram:${b.slug}`], { update: false, dataDir: world.dataDir })
  assert.equal(stage.published.length, 1)

  // 删掉从没命中过的库内技能：注册表没有它 → 目录快照不变 → 不得重发。
  assert.ok(readSkillBySlug(world.dataDir, unused.slug) !== null)
  assert.equal(world.state('r5-delete-two-kinds').skills.has(unused.slug), false, '前置：U 不在注册表里')
  assert.equal(forgetSkill(world.dataDir, unused.slug).deleted, true)
  stage.turn(3)
  const untouched = await stage.preStep()
  assert.equal(untouched.added, 0, '删除没命中过的技能不得触发目录重发')
  assert.equal(untouched.out, untouched.decision, '目录未变时 pre-step 原样放行')
  assert.equal(stage.published.length, 1)

  // 删掉注册表里的 B：快照读不到 B → 目录剔除该条并整份重发。
  assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true)
  assert.equal(readSkillBySlug(world.dataDir, b.slug), null, '前置：B 已不在库里')
  assert.ok(world.state('r5-delete-two-kinds').skills.has(b.slug), '前置：删库不清注册表（剔除来自磁盘读不到）')
  stage.turn(4)
  const republish = await stage.preStep()
  assert.equal(republish.added, 1, '注册表里的技能被删必须整份重发')
  assert.equal(stage.published.length, 2)
  const v2 = stage.published[1]
  const text = assertCatalogShape(v2.message, [`engram:${a.slug}`], { update: true, dataDir: world.dataDir })
  assert.ok(!text.includes(`engram:${b.slug}`), '重发目录不得再列被删的 B')
  assert.ok(!text.includes(SPECS.B.description), '重发目录不得再留 B 的描述')
  assertCatalogOrderAndHashes(v2.message, world.dataDir)
  assert.ok(v2.seq > v1.seq, '重发落在新 seq')
  assert.deepEqual(visibleCatalogSeqs(stage), [v1.seq, v2.seq], '旧目录仍在可见面，但当前是新目录')

  // 删库后按名重取必须明确报错（§3.5），不静默退回普通召回。
  assert.deepEqual(stage.call({ skill: b.slug }), { error: 'no-such-skill', tried: b.slug })

  // 剩下的 A 仍可复用；之后再走一步目录稳定。
  const reuseA = stage.call({ skill: a.slug })
  assert.equal(reuseA.mode, 'skill-reuse')
  assert.deepEqual(reuseA.anchors, SPECS.A.headings)
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 0, '目录稳定后不得重复重发')

  // 计量：B 的 no-such-skill 不记 usage；catalogSize 仍按注册表（A+B）算。
  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug, a.slug], '删库报错不产生 usage 行')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2], 'catalogSize 是注册表口径，不因删库变小')
})

/* -------------------------------------------------------------------------- */
/* 4) 目录可见但 entries=null 且正文被写成假清单 → 下一步自愈重发、不沿用假清单  */
/* -------------------------------------------------------------------------- */
await check('#4 目录可见但 entries=null（正文被写成假清单）→ 下一步按库自愈重发，坏日志不改写', async () => {
  const world = newWorld()
  const specs = [SPECS.A, SPECS.B, SPECS.C]
  for (const spec of specs) makeSkill(world.dataDir, spec)
  const stage = world.stage('r5-corrupt-entries')

  stage.turn(1)
  await stage.preStep()
  for (const spec of specs) assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  const expectedNames = specs.map((spec) => `engram:${spec.slug}`).sort()
  assertCatalogShape(v1.message, expectedNames, { update: false, dataDir: world.dataDir })
  assertCatalogOrderAndHashes(v1.message, world.dataDir)

  // 模拟宿主/中间层写坏：entries 变 null，正文还被写成一句「假清单」。
  stage.tamper(v1.seq, (source, event) => {
    source.entries = null
    event.data.content = [{ type: 'text', text: 'engram:ghost-skill：本会话可用的假技能' }]
  })
  assert.equal(stage.session.eventAt(v1.seq).data.source.entries, null, '前置：entries 已坏')
  assert.ok(stage.session.surface.nodes.includes(v1.seq), '坏目录仍在可见面里（与压缩遮罩区分）')

  // 下一步：entries 读不出 → 必须自愈重发；内容/指纹全部按库重算，不沿用假清单。
  stage.turn(3)
  const heal = await stage.preStep()
  assert.equal(heal.added, 1, '目录结构被改坏后必须自愈重发')
  assert.equal(stage.published.length, 2)
  const v2 = stage.published[1]
  const healedText = assertCatalogShape(v2.message, expectedNames, { dataDir: world.dataDir })
  assertCatalogOrderAndHashes(v2.message, world.dataDir)
  assert.ok(v2.seq > v1.seq, '自愈要发一条新消息，不修改坏消息')
  assert.ok(stage.session.surface.nodes.includes(v2.seq), '自愈目录要进可见面')
  assert.ok(!healedText.includes('ghost-skill'), '自愈目录不得沿用假清单里的技能名')
  assert.ok(!JSON.stringify(v2.message).includes('本会话可用的假技能'), '自愈目录不得沿用假清单的文本')
  assert.deepEqual(v2.message.source.entries.map((entry) => entry.description), [SPECS.A.description, SPECS.B.description, SPECS.C.description], '描述从技能库重读')

  // 坏日志保持原样（历史只追加，不就地修）。
  assert.equal(stage.session.eventAt(v1.seq).data.source.entries, null)
  assert.equal(stage.session.eventAt(v1.seq).data.content[0].text, 'engram:ghost-skill：本会话可用的假技能')

  // 自愈后稳定；正文复用不受影响（工具结果没被遮罩）。
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '自愈后下一步不得反复重发')
  const reuse = stage.call({ skill: SPECS.C.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.deepEqual(reuse.anchors, SPECS.C.headings, '自愈不影响复用回执锚点')
  assert.ok(JSON.stringify(reuse).length <= 400)

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'first', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 3, 3])
})

/* -------------------------------------------------------------------------- */
/* 5) 两会话：同一技能各自首给；B 多一个技能，删它只让 B 换目录；压缩只作用于 A   */
/* -------------------------------------------------------------------------- */
await check('#5 两会话交替命中同一技能：首给/计数/目录按会话隔离，删技能与压缩都只影响自己', async () => {
  const world = newWorld()
  const x = makeSkill(world.dataDir, SPECS.A)
  const y = makeSkill(world.dataDir, SPECS.B)
  const xBody = bodyOf(world.dataDir, x.slug)
  const alpha = world.stage('r5-twin-alpha')
  const beta = world.stage('r5-twin-beta')

  // 同一回合两边各自命中同一技能：都必须首给（注册表按 sessionId 分桶）。
  alpha.turn(1)
  assert.equal((await alpha.preStep()).added, 0, 'A 还没命中过，不发目录')
  assert.equal(alpha.call({ skill: x.slug }).give.state, 'first')
  beta.turn(1)
  assert.equal((await beta.preStep()).added, 0, 'B 的注册表独立，A 的命中不替 B 发目录')
  const betaFirst = beta.call({ skill: x.slug })
  assert.equal(betaFirst.give.state, 'first', '另一个会话给过全文，不能把 B 判成复用')
  assert.equal(betaFirst.skill.body, xBody)

  // 各自下一步各发自己的目录（同一技能、各 1 条，但消息 id 与日志互不相同）。
  alpha.turn(2)
  assert.equal((await alpha.preStep()).added, 1)
  beta.turn(2)
  assert.equal((await beta.preStep()).added, 1)
  assert.notEqual(alpha.published[0].message.id, beta.published[0].message.id, '两会话不共用目录消息')
  assert.equal(alpha.catalogEvents().length, 1)
  assert.equal(beta.catalogEvents().length, 1)

  // A 再命中 X → 复用（指向自己第 1 回合）；B 命中第二个技能 Y → 只 B 的目录要变。
  alpha.turn(3)
  assert.equal((await alpha.preStep()).added, 0, 'A 的目录未变，不得重发')
  const alphaReuse = alpha.call({ skill: x.slug })
  assert.equal(alphaReuse.mode, 'skill-reuse')
  assert.equal(alphaReuse.reused.turn, 1)
  assert.deepEqual(alphaReuse.anchors, SPECS.A.headings)
  beta.turn(3)
  assert.equal((await beta.preStep()).added, 0, 'B 目录未变时也不得重发')
  assert.equal(beta.call({ skill: y.slug }).give.state, 'first')

  beta.turn(4)
  const betaGrow = await beta.preStep()
  assert.equal(betaGrow.added, 1, 'B 的集合 1→2，必须整份重发')
  assertCatalogShape(beta.published[1].message, [`engram:${x.slug}`, `engram:${y.slug}`].sort(), { update: true, dataDir: world.dataDir })
  assert.equal(beta.published[1].message.source.update, true)
  alpha.turn(4)
  assert.equal((await alpha.preStep()).added, 0, 'B 新增技能不得让 A 重发目录')
  assert.equal(alpha.published.length, 1)
  assert.ok(!JSON.stringify(alpha.published[0].message).includes(`engram:${y.slug}`), 'A 的目录不得出现 B 独有的技能')

  // 删掉 Y（只在 B 的注册表里）：B 的目录剔除 Y 并重发；A 完全不动。
  assert.equal(forgetSkill(world.dataDir, y.slug).deleted, true)
  beta.turn(5)
  const betaShrink = await beta.preStep()
  assert.equal(betaShrink.added, 1, 'B 的注册表里有 Y，删库后 B 必须重发')
  assertCatalogShape(beta.published[2].message, [`engram:${x.slug}`], { update: true, dataDir: world.dataDir })
  alpha.turn(5)
  assert.equal((await alpha.preStep()).added, 0, 'A 的注册表里没有 Y，删 Y 不得让 A 重发')
  assert.equal(alpha.published.length, 1)
  assert.equal(beta.published[2].message.source.entries.length, 1)
  assert.ok(!JSON.stringify(beta.published[2].message).includes(`engram:${y.slug}`))

  // 两边再命中 X：都还能复用（删 Y 不改 X 的正文可见性）。
  const alphaReuse2 = alpha.call({ skill: x.slug })
  const betaReuse = beta.call({ skill: x.slug })
  assert.equal(alphaReuse2.mode, 'skill-reuse')
  assert.equal(betaReuse.mode, 'skill-reuse')
  assert.equal(alphaReuse2.reused.turn, 1)
  assert.equal(betaReuse.reused.turn, 1)
  assert.equal(betaReuse.reused.chars, xBody.length)

  // 只压缩 A：遮掉 A 的 X 正文结果 → A 下一步不重发目录，但命中要重给；B 仍复用。
  alpha.turn(6)
  alpha.hide([alpha.resultSeqs[0]])
  assert.equal(visibleCatalogSeqs(alpha).length, 1, 'A 的目录仍在可见面')
  const alphaStep6 = await alpha.preStep()
  assert.equal(alphaStep6.added, 0, '只遮正文不遮目录 → 不得重发目录')
  const alphaRegive = alpha.call({ skill: x.slug })
  assert.equal(alphaRegive.mode, 'skill')
  assert.equal(alphaRegive.give.state, 'regive')
  assert.equal(alphaRegive.give.reason, 'shadowed')
  assert.equal(alphaRegive.skill.body, xBody)
  const betaStillReuse = beta.call({ skill: x.slug })
  assert.equal(betaStillReuse.mode, 'skill-reuse', 'A 的压缩不得影响 B')
  assert.equal(betaStillReuse.reused.turn, 1)

  // 注册表分桶：各自 state 不同，计数各自累计。
  const alphaState = world.state('r5-twin-alpha')
  const betaState = world.state('r5-twin-beta')
  assert.notEqual(alphaState, betaState)
  assert.equal(alphaState.skills.size, 1, 'A 只记 X')
  assert.equal(betaState.skills.size, 2, 'B 记 X/Y（删库不清注册表）')
  assert.equal(alphaState.skills.get(x.slug).giveCount, 2, 'A 给过两次全文（首给 + 压缩重给）')
  assert.equal(betaState.skills.get(x.slug).giveCount, 1, 'B 只给过一次全文')

  // usage 按会话短哈希分开，catalogSize 各按自己的注册表算。
  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 8, 'A 四次命中 + B 四次命中')
  const alphaRows = rows.filter((row) => row.session === sessionHashOf('r5-twin-alpha'))
  const betaRows = rows.filter((row) => row.session === sessionHashOf('r5-twin-beta'))
  assert.notEqual(sessionHashOf('r5-twin-alpha'), sessionHashOf('r5-twin-beta'))
  assert.deepEqual(alphaRows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'regive'])
  assert.deepEqual(betaRows.map((row) => row.reused), ['first', 'first', 'reuse', 'reuse'])
  assert.deepEqual(alphaRows.map((row) => row.catalogSize), [1, 1, 1, 1])
  assert.deepEqual(betaRows.map((row) => row.catalogSize), [1, 2, 2, 2], 'B 的 Y 删库后注册表仍记着')
  assert.equal(alphaRows[3].reuseReason, 'shadowed')
  for (const row of [...alphaRows, ...betaRows]) assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
})

for (const base of TEMP_DIRS) {
  try {
    fs.rmSync(base, { recursive: true, force: true })
  } catch {}
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
