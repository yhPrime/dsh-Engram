/**
 * 迭代 R9 · 模拟真实使用（2026-11-16，第 9 轮）
 *
 * 被测基线：`dsh-Engram-dev` 0.20.9 / `main` / HEAD `9d83aa2`
 * + 工作区未提交的 `kernel/skills.js`、`kernel/tools.js`（R2~R9 各轮修复：
 *   安全切片、围栏状态机、catalogSnapshotOf 排序、目录锚点倒流、合法非对象账本、
 *   超长复用回执兜底等；本轮**只读**，不改业务代码）。
 *
 * 本文件按任务单的五个角度演 6 条多轮剧本，每条都换到 **R8 同名剧本没断言过的那一侧**
 * （R8 已按同名标题跑过一轮，改名重跑没有新证据）：
 *   ① 两段压缩：段 1 遮「旧目录 + 首给正文结果」、段 2 遮「当前目录」——
 *      验证「目录补发」与「正文重给」是两条独立判定：段 1 之后目录不用补发但要重给全文，
 *      段 2 之后必须补发替换目录、而别会话技能的正文仍走复用；补发文案必须是**替换**不是首发。
 *   ② 正文两步内连改两次 + 描述单独改：下一步只发**一版**目录（取最终正文）、命中 regive
 *      归因 body-changed（不是 shadowed）；之后只改描述 → 目录重发而命中仍复用（正文没变）。
 *   ③ 名字 = 100 汉字 + 😀 + 99 汉字（200 码点，默认 300 上限下不截断）与
 *      描述恰在 300 字处撞 emoji 的两个技能：目录/回执不乱码、不漏半个代理码元、
 *      序列化往返不变形；截断点落在代理对中间时退一位再补省略号。
 *   ④ 空 sessionId 会话与具名会话**交错命中不同技能**：空会话不建桶、每次全文、不发目录，
 *      它命中的技能不得出现在具名会话目录里，也不得推进具名会话的复用回合号/给全文次数。
 *   ⑤ 15 轮 A→AB→A 反复增减 + 两次整段压缩：发布次数 = 集合变化 8 次 + 补发 2 次 = 10 版，
 *      每次补发与上一同集合版 digest 相同、seq 严格递增、无抖动。
 *   ⑥（附加，长会话真实形态）`catalogMaxSkills=2` 下同会话命中 3 个技能：LRU 淘汰后目录
 *      始终 ≤2 条；被淘汰技能再命中必须重给全文（方向安全），淘汰只改目录不改正文可见性。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`：
 * §3.1 注册表按键与淘汰、§3.2 目录条目/两套文案、§3.3 可见面补发、§3.4 三态与 ≤400 字、
 * §3.6 计量（复用不动 uses）、§5 配置项默认值。
 *
 * 会话是手搓的：`seq` 单调递增、每 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里仍在，对应宿主 shadowedSeqs）。
 * 目录入日志按 JSON 深拷贝（模拟宿主序列化）。
 *
 * Run: node kernel/tests/iter-r9-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  REUSE_RECEIPT_MAX_CHARS,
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

const TEMP_DIRS = []
const newDataDir = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r9-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}

/** 正文 >400 字、恰好三条二级标题；每个技能标题不同，锚点张冠李戴就会红。 */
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
    slug: 'r9-sim-a',
    name: 'R9 长会话 PowerShell 写入',
    description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号',
    triggers: ['ps1'],
    marker: 'R9SIMA1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  },
  B: {
    slug: 'r9-sim-b',
    name: 'R9 长会话研学课 PPT',
    description: '做研学课 PPT 先定主题色再排版，标题字号压一档',
    triggers: ['ppt'],
    marker: 'R9SIMB2',
    headings: ['## 排版顺序', '## 字号', '## 交付'],
  },
  C: {
    slug: 'r9-sim-c',
    name: 'R9 长会话 Excel 清洗',
    description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数',
    triggers: ['xlsx'],
    marker: 'R9SIMC3',
    headings: ['## 清洗顺序', '## 校验', '## 回滚'],
  },
}

const makeSkill = (dataDir, spec, overrides = {}) => createSkill(dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r9_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
  ...overrides,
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
  const recall = buildTools((definition) => definition, { dataDir, skillCatalog: true, ...config })
    .find((item) => item.name === 'engram_recall')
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
    stage(sessionId, stageOptions = {}) {
      const key = stageOptions.tag === undefined ? sessionId : stageOptions.tag
      if (stages.has(key)) return stages.get(key)
      const events = []
      const published = []
      const committed = new Set()
      const session = {
        id: stageOptions.idInSession === true ? sessionId : undefined,
        seq: 0,
        surface: { nodes: [] },
        header: { cwd: '' },
        eventAt(index) {
          if (index < 0 || index >= events.length) return undefined
          return events[index]
        },
      }
      const agentOf = () => (stageOptions.omitAgentId === true ? { session } : { id: sessionId, session })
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
          const out = await hook.listener({ agent: agentOf() }, () => decision)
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
          const out = recall.execute(args, { agent: agentOf() })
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
      stages.set(key, stage)
      return stage
    },
  }
}

const CATALOG_ENTRY_KEYS = ['description', 'name']
const entryNames = (eventOrMessage) => {
  const source = eventOrMessage.source !== undefined ? eventOrMessage.source : eventOrMessage.data.source
  return source.entries.map((entry) => entry.name)
}
const bodyOf = (dataDir, slug) => readSkillBySlug(dataDir, slug).body
const digestOfMessage = (message) => catalogDigestOf({ entries: message.source.entries, bodyHashes: message.source.bodyHashes })
const sortedNames = (specs) => specs.map((spec) => `engram:${spec.slug}`).sort()

/** 返回第一个孤立代理码元的下标；没有返回 -1。 */
function loneSurrogateAt(text) {
  const value = String(text)
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return index
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return index
    }
  }
  return -1
}

/** 截断/切片后不得留下半个字符：无孤立代理码元、无 UTF-8 替换符。 */
function assertCleanUnicode(value, label) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  assert.equal(loneSurrogateAt(text), -1, `${label}：不得出现孤立代理码元（emoji 被切半）`)
  assert.ok(!text.includes('\uFFFD'), `${label}：不得出现 U+FFFD（编码坏掉）`)
}

/** 目录形状（§3.2）：role/form/id/engram 前缀/条目只有 name+description/bodyHashes 同数。 */
function assertCatalogShape(message, expectedNames, options = {}) {
  const maxDescription = options.maxDescription === undefined ? 300 : options.maxDescription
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
    assert.ok(entry.description.length <= maxDescription, `描述截断到 ${maxDescription} 字`)
    assertCleanUnicode(entry.description, '目录条目描述')
  }
  assert.equal(message.source.bodyHashes.length, expectedNames.length, 'bodyHashes 与条目同数')
  assertCleanUnicode(JSON.stringify(message), '目录消息整体')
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

/** 目录体量上限（§5：默认 5），条目按 name 字典序、bodyHashes 按当前正文算。 */
function assertCatalogBodyDerived(message, dataDir, options = {}) {
  const maxSkills = options.maxSkills === undefined ? 5 : options.maxSkills
  const names = entryNames(message)
  assert.deepEqual(names, names.slice().sort(), '目录条目必须按 name 字典序')
  assert.ok(names.length <= maxSkills, `目录条目不得超过 catalogMaxSkills=${maxSkills}`)
  names.forEach((name, index) => {
    const body = bodyOf(dataDir, name.slice('engram:'.length))
    assert.equal(message.source.bodyHashes[index], bodyHashOf(body), `bodyHashes[${index}] 要按当前正文计算`)
  })
}

/* -------------------------------------------------------------------------- */
/* ① 两段压缩各遮一部分：段1遮旧目录+首给正文；段2遮当前目录                     */
/* -------------------------------------------------------------------------- */
await check('R9-1 两段压缩：段1遮旧目录+首给正文(目录不补发但A重给全文)、段2遮当前目录(补发必须用替换文案)，B正文始终可见仍复用', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  assert.equal(a.action, 'created')
  assert.equal(b.action, 'created')
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const aBody = bodyOf(world.dataDir, a.slug)
  const bBody = bodyOf(world.dataDir, b.slug)
  const stage = world.stage('r9-two-compactions')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0, '注册表为空，不发目录')
  const firstA = stage.call({ skill: a.slug })
  assert.equal(firstA.give.state, 'first')
  assert.equal(firstA.skill.body, aBody)
  const aGiven = stage.lastResultSeq
  assert.equal(world.state('r9-two-compactions').skills.get(a.slug).givenAt, aGiven, '前置：givenAt 就是首给正文结果的 seq')

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1, '集合首次非空 → 首发目录')
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, namesA, { update: false, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: a.slug }).mode, 'skill-reuse')

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 0, '集合没变 → 不重发')
  const firstB = stage.call({ skill: b.slug })
  assert.equal(firstB.give.state, 'first')
  assert.equal(firstB.skill.body, bBody)
  const bGiven = stage.lastResultSeq

  stage.turn(4)
  assert.equal((await stage.preStep()).added, 1)
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, namesAB, { update: true, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: b.slug }).mode, 'skill-reuse')

  /* 压缩段 1：遮住旧目录 v1 + A 的首给正文结果（两样都在同一段里被压掉）。 */
  stage.hide([v1.seq, aGiven])
  assert.deepEqual(stage.visibleCatalogSeqs(), [v2.seq], '前置：当前版 v2 仍可见')
  stage.turn(5)
  const afterSegment1 = await stage.preStep()
  assert.equal(afterSegment1.added, 0, '当前版目录仍可见 → 目录不需要补发（旧目录被遮不算）')

  const regiveA = stage.call({ skill: a.slug })
  assert.equal(regiveA.mode, 'skill', '正文结果被遮 → 必须重给全文')
  assert.equal(regiveA.give.state, 'regive')
  assert.equal(regiveA.give.reason, 'shadowed')
  assert.equal(regiveA.regiveNote, '上文版本可能已被压缩，以此为准。', '被压缩遮罩的重给要带 regiveNote')
  assert.equal(regiveA.skill.body, aBody, '重给正文与磁盘一致')
  assert.equal(world.state('r9-two-compactions').skills.get(a.slug).giveCount, 2)

  /* 压缩段 2：遮住当前目录 v2 → 没有任何目录可见，必须补发；A 的正文刚重给过仍在可见面。 */
  stage.hide([v2.seq])
  assert.deepEqual(stage.visibleCatalogSeqs(), [], '前置：可见面已无目录')
  stage.turn(6)
  const afterSegment2 = await stage.preStep()
  assert.equal(afterSegment2.added, 1, '目录被整段压走 → 下一步必须补发')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, namesAB, { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v3.message, world.dataDir)
  assert.ok(v3.seq > v2.seq, '补发严格追加')
  assert.equal(digestOfMessage(v3.message), digestOfMessage(v2.message), '补发内容与当前集合一致')
  /* 替换文案（§3.2）：本会话发过目录，绝不能再发「首发」文案。 */
  const v3Text = v3.message.content[0].text
  assert.ok(v3Text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'), '补发必须用替换文案')
  assert.ok(!v3Text.includes('这是本会话已命中的经验库技能清单'), '补发不得再用首发文案')
  assert.equal(v1.message.content[0].text.includes('这是本会话已命中的经验库技能清单'), true, '对照：首版用的是首发文案')

  /* 同一步：A（正文刚重给、可见）复用；B（正文一直可见）复用——目录重发不影响正文判定。 */
  const reuseA = stage.call({ skill: a.slug })
  assert.equal(reuseA.mode, 'skill-reuse')
  assert.equal(reuseA.reused.turn, 5, '复用回执指向重给全文那一回合')
  const reuseB = stage.call({ skill: b.slug })
  assert.equal(reuseB.mode, 'skill-reuse')
  assert.equal(reuseB.reused.turn, 3, 'B 的复用回合仍是它首给那一步（未被目录遮罩牵连）')
  assert.equal(world.state('r9-two-compactions').skills.get(b.slug).giveCount, 1, 'B 的正文没被遮 → 不得重给')

  stage.turn(7)
  assert.equal((await stage.preStep()).added, 0, '补发后当前版可见 → 不得反复')

  const events = stage.catalogEvents()
  assert.equal(events.length, 3, '日志里 3 条目录事件（首发 / 集合变 / 补发）')
  for (let index = 1; index < events.length; index += 1) assert.ok(events[index].seq > events[index - 1].seq, '目录事件严格递增')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3, '三版目录 id 互不相同')

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first', 'reuse', 'regive', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'first', 'visible', 'shadowed', 'visible', 'visible'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2, 2, 2])
  for (const row of rows) assert.equal(row.session, sessionHashOf('r9-two-compactions'))
})

/* -------------------------------------------------------------------------- */
/* ② 正文两步内连改两次 + 描述单独改                                            */
/* -------------------------------------------------------------------------- */
await check('R9-2 正文两步内连改两次：下一步只发一版目录(取最终正文)且命中regive/body-changed；随后只改描述→目录重发而命中仍复用', async () => {
  const world = newWorld()
  const spec = SPECS.A
  makeSkill(world.dataDir, spec)
  const body1 = bodyOf(world.dataDir, spec.slug)
  const stage = world.stage('r9-body-twice')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const pub1 = stage.published[0]
  assertCatalogShape(pub1.message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: spec.slug }).mode, 'skill-reuse')

  /* 同一回合内连改两次正文（标题不变）、描述也换：只应留下最后一版。 */
  const specV2 = { ...spec, marker: 'R9SIMA2', description: '第二版描述：先写 BOM 再写内容' }
  const specV3 = { ...spec, marker: 'R9SIMA3', description: '第三版描述：CRLF 与 BOM 都要写' }
  assert.equal(makeSkill(world.dataDir, specV2).action, 'updated')
  assert.equal(makeSkill(world.dataDir, specV3).action, 'updated')
  const body3 = bodyOf(world.dataDir, spec.slug)
  const hash1 = bodyHashOf(body1)
  const hash3 = bodyHashOf(body3)
  const hash2 = bodyHashOf(makeBody(specV2))
  assert.notEqual(hash1, hash3)
  assert.notEqual(hash2, hash3, '前置：第二版与第三版正文不同')

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1, '两步之间改了两次，下一步只发一版目录')
  const pub2 = stage.published[1]
  assertCatalogShape(pub2.message, [`engram:${spec.slug}`], { update: true, dataDir: world.dataDir })
  assert.equal(pub2.message.source.entries[0].description, specV3.description, '目录描述取最后一版')
  assert.equal(pub2.message.source.bodyHashes[0], hash3, '目录 bodyHashes 取最后正文')
  assert.ok(!stage.catalogEvents().some((event) => JSON.stringify(event).includes(hash2)), '中间版正文指纹不得出现在任何目录里')

  const regive = stage.call({ skill: spec.slug })
  assert.equal(regive.mode, 'skill')
  assert.equal(regive.give.state, 'regive')
  assert.equal(regive.give.reason, 'body-changed', '正文变了归因 body-changed（不是 shadowed）')
  assert.equal(regive.give.reason === 'shadowed', false)
  assert.equal('regiveNote' in regive, false, 'body-changed 不是压缩遮罩，不带 regiveNote')
  assert.equal(regive.skill.body, body3)
  assert.deepEqual(regive.skill.body.includes('R9SIMA3'), true)

  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '重给后目录稳定')
  const reuse = stage.call({ skill: spec.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.equal(reuse.reused.turn, 3, '复用指向重给全文那一回合')
  assert.deepEqual(reuse.anchors, spec.headings, '标题没变 → 锚点与首给相同')
  assert.ok(JSON.stringify(reuse).length <= REUSE_RECEIPT_MAX_CHARS)

  /* 只改描述、不动正文：目录必须重发（描述参与 digest），但命中仍复用（正文没变）。 */
  assert.equal(makeSkill(world.dataDir, { ...specV3, description: '第四版描述：只改描述' }).action, 'updated')
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 1, '描述变了 → digest 变 → 下一步重发目录')
  const pub3 = stage.published[2]
  assertCatalogShape(pub3.message, [`engram:${spec.slug}`], { update: true, dataDir: world.dataDir })
  assert.equal(pub3.message.source.entries[0].description, '第四版描述：只改描述')
  assert.deepEqual(pub3.message.source.bodyHashes, pub2.message.source.bodyHashes, '正文没变 → bodyHashes 不变')
  assert.equal(pub3.message.source.bodyHashes[0], hash3)

  const reuseAfterDesc = stage.call({ skill: spec.slug })
  assert.equal(reuseAfterDesc.mode, 'skill-reuse', '只改描述不影响正文判定 → 仍复用')
  assert.equal(reuseAfterDesc.reused.turn, 3)
  assert.equal(world.state('r9-body-twice').skills.get(spec.slug).giveCount, 2, '本会话只给过两次全文')

  stage.turn(6)
  assert.equal((await stage.preStep()).added, 0, '稳定后不再重发')

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'body-changed', 'visible', 'visible'])
  assert.deepEqual(rows.map((row) => row.bodyHash), [hash1, hash1, hash3, hash3, hash3])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 1, 1, 1])
})

/* -------------------------------------------------------------------------- */
/* ③ emoji + 200 字中文名；描述恰在 300 字处撞 emoji                             */
/* -------------------------------------------------------------------------- */
await check('R9-3 名字200码点(含emoji)与描述300字撞emoji：目录/回执不乱码、不切半个代理码元、序列化往返不变形', async () => {
  const world = newWorld()
  const name = `${'中'.repeat(100)}😀${'文'.repeat(99)}`
  assert.equal([...name].length, 200, '前置：名字 200 个码点（含 emoji）')
  assert.equal(name.length, 201, '前置：UTF-16 长度 201')
  const specName = {
    slug: 'r9-emoji-name',
    name,
    description: '',
    triggers: ['emoji'],
    marker: 'R9EMOJI1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  }
  /* 描述 300 个码点（298 字 + emoji + 1 字）：300 上限下切点落在 emoji 的低代理码元上。 */
  const specDesc = {
    slug: 'r9-emoji-desc',
    name: 'R9 emoji 描述边界',
    description: `${'描'.repeat(298)}😀尾`,
    triggers: ['emoji'],
    marker: 'R9EMOJI2',
    headings: ['## 边界', '## 校验', '## 交付'],
  }
  assert.equal([...specDesc.description].length, 300, '前置：描述 300 个码点')
  assert.equal(specDesc.description.length, 301, '前置：UTF-16 长度 301（超 300 码元）')
  makeSkill(world.dataDir, specName)
  makeSkill(world.dataDir, specDesc)
  const stage = world.stage('r9-emoji-session')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  const first = stage.call({ skill: specName.slug })
  assert.equal(first.give.state, 'first')
  assert.equal(first.skill.name, name, '全文回执里的名字必须完整（不截断、不改写）')
  assertCleanUnicode(first.skill.name, '全文名字')

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  const text1 = assertCatalogShape(v1.message, [`engram:${specName.slug}`], { update: false, dataDir: world.dataDir })
  const entry1 = v1.message.source.entries[0]
  assert.equal(entry1.description, name, '描述为空时回退用名字；200 码点 < 300 → 原样不截断')
  assert.equal(entry1.description.includes('😀'), true, '未截断时 emoji 必须原样保留')
  assertCleanUnicode(text1, '目录正文')

  stage.turn(2)
  assert.equal(stage.call({ skill: specDesc.slug }).give.state, 'first')
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1)
  const v2 = stage.published[1]
  const expected = ['engram:r9-emoji-desc', 'engram:r9-emoji-name'].sort()
  assertCatalogShape(v2.message, expected, { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v2.message, world.dataDir)
  const entryDesc = v2.message.source.entries.find((entry) => entry.name === `engram:${specDesc.slug}`)
  const entryName = v2.message.source.entries.find((entry) => entry.name === `engram:${specName.slug}`)
  assert.equal(entryDesc.description, `${'描'.repeat(298)}…`, '300 处撞 emoji：退一位到字符边界再补省略号')
  assert.equal(entryDesc.description.length, 299)
  assert.ok(!entryDesc.description.includes('😀'), '被截断的 emoji 不得以半个码元/U+FFFD 出现')
  assert.equal(entryName.description, name, '另一条的 200 码点名字仍原样')

  /* 宿主序列化往返：JSON 深拷贝与 UTF-8 编解码都不得变形。 */
  const roundTrip = JSON.parse(JSON.stringify(v2.message))
  assert.deepEqual(roundTrip, v2.message, 'JSON 序列化往返必须逐字段相等')
  const text2 = v2.message.content[0].text
  assert.equal(Buffer.from(text2, 'utf8').toString('utf8'), text2, '目录正文 UTF-8 往返不变')
  assert.equal(roundTrip.content[0].text, text2)
  assert.equal(roundTrip.source.entries[1].description, name, '深拷贝后名字描述仍完整')

  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0)
  const reuse = stage.call({ skill: specName.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse).length <= REUSE_RECEIPT_MAX_CHARS)
  assertCleanUnicode(JSON.stringify(reuse), '复用回执')

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse'])
  for (const row of rows) assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
})

/* -------------------------------------------------------------------------- */
/* ④ 空 sessionId 会话与具名会话交错命中不同技能                                 */
/* -------------------------------------------------------------------------- */
await check('R9-4 空sessionId会话与具名会话交错命中不同技能：空会话不建桶/每次全文/不发目录，且不污染具名会话目录与复用计数', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const bodyB = bodyOf(world.dataDir, b.slug)
  const named = world.stage('r9-named-live')

  named.turn(1)
  assert.equal((await named.preStep()).added, 0)
  assert.equal(named.call({ skill: a.slug }).give.state, 'first')
  named.turn(2)
  assert.equal((await named.preStep()).added, 1)
  assertCatalogShape(named.published[0].message, namesA, { update: false, dataDir: world.dataDir })
  const namedReuse = named.call({ skill: a.slug })
  assert.equal(namedReuse.mode, 'skill-reuse')

  /* 空 sessionId 会话（同库、另一个伪造会话）反复命中**另一个技能 B**。 */
  assert.equal(skillSessionOf(''), null, '空 sessionId 不得建桶')
  assert.equal(skillSessionOf(undefined), null)
  const anon = world.stage('', { tag: 'r9-anon-live' })
  for (let round = 1; round <= 3; round += 1) {
    anon.turn(round)
    const step = await anon.preStep()
    assert.equal(step.added, 0, '空会话不得发目录')
    assert.equal(step.out, step.decision, '空会话 pre-step 必须原样放行')
    const hit = anon.call({ skill: b.slug })
    assert.equal(hit.mode, 'skill', '空会话没有注册表 → 每次全文')
    assert.equal(hit.give.state, 'first')
    assert.equal(hit.give.reason, 'no-session')
    assert.equal(hit.skill.body, bodyB, '空会话每次给完整正文')
  }

  /* 具名会话：空会话命中的 B 不得出现在它的目录里，也不得推进它的复用回合/给全文次数。 */
  named.turn(3)
  assert.equal((await named.preStep()).added, 0, '空会话命中 B 不得让具名会话重发目录')
  const namedAgain = named.call({ skill: a.slug })
  assert.equal(namedAgain.mode, 'skill-reuse')
  assert.equal(namedAgain.reused.turn, 1, '空会话不得推进具名会话的复用回合')
  const namedState = world.state('r9-named-live')
  assert.equal(namedState.skills.size, 1, '具名会话注册表里只有 A')
  assert.equal(namedState.skills.has(b.slug), false, '空会话命中 B 不得写进具名会话注册表')
  assert.equal(namedState.skills.get(a.slug).giveCount, 1)

  /* 具名会话语义命中 B：此时目录才应扩到 [A,B]。 */
  assert.equal(named.call({ skill: b.slug }).give.state, 'first')
  named.turn(4)
  assert.equal((await named.preStep()).added, 1)
  assertCatalogShape(named.published[1].message, namesAB, { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(named.published[1].message, world.dataDir)

  /* 空会话仍旧每次全文，不被具名会话的目录/注册表带偏。 */
  anon.turn(4)
  assert.equal((await anon.preStep()).added, 0)
  const anonAgain = anon.call({ skill: b.slug })
  assert.equal(anonAgain.give.state, 'first')
  assert.equal(anonAgain.give.reason, 'no-session')

  assert.equal(skillSessionRegistry.has(''), false, '注册表里不得出现空键')
  assert.equal(skillSessionRegistry.size, 1, '只有具名会话一个桶')
  assert.equal(world.state('r9-named-live').skills.size, 2)
  assert.equal(anon.published.length, 0, '空会话一条目录都没发')

  const rows = readUsage(world.dataDir, 100)
  const namedRows = rows.filter((row) => row.session === sessionHashOf('r9-named-live'))
  assert.deepEqual(namedRows.map((row) => row.reused), ['first', 'reuse', 'reuse', 'first'])
  assert.deepEqual(namedRows.map((row) => row.catalogSize), [1, 1, 1, 2])
  const anonRows = rows.filter((row) => !('session' in row))
  assert.equal(anonRows.length, 4, '空会话命中 4 次都不落 session 键')
  for (const row of anonRows) {
    assert.equal(row.session, undefined)
    assert.equal(row.catalogSize, 0, '空会话没有目录')
    assert.equal(row.skill, b.slug)
    assert.equal(row.reused, 'first')
  }
  assert.equal(rows.length, 8)
})

/* -------------------------------------------------------------------------- */
/* ⑤ 15 轮 A→AB→A + 两次整段压缩                                              */
/* -------------------------------------------------------------------------- */
await check('R9-5 15轮A→AB→A反复增减+两次整段压缩：发布=集合变化8版+补发2版=10版，补发digest与同集合版相同、无抖动', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  makeSkill(world.dataDir, SPECS.B)
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const aHash = bodyHashOf(bodyOf(world.dataDir, a.slug))
  const bHash = bodyHashOf(makeBody(SPECS.B))
  const stage = world.stage('r9-15-rounds')

  /* 每轮：先改库（增/删/压缩），再 pre-step（看是否发布），再命中一个在场的技能。 */
  /* 第 1 轮 pre-step 时注册表还空（首给发生在本轮命中），首发目录落在第 2 轮：
   * 集合变化 8 次（∅→A 算第 2 轮、AB→A/A→AB 各 3 次）+ 第 10/14 轮整段压缩补发 2 次 = 10 版。 */
  const expectedAdded = [0, 1, 0, 1, 1, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1]
  const hitSpec = [SPECS.A, SPECS.A, SPECS.B, SPECS.A, SPECS.A, SPECS.A, SPECS.B, SPECS.A,
    SPECS.A, SPECS.A, SPECS.B, SPECS.A, SPECS.A, SPECS.A, SPECS.B]
  const expectedStates = ['first', 'reuse', 'first', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse',
    'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse']

  for (let round = 1; round <= 15; round += 1) {
    stage.turn(round)
    if (round === 5 || round === 9 || round === 13) {
      assert.equal(forgetSkill(world.dataDir, SPECS.B.slug).deleted, true, `第 ${round} 轮删 B`)
    }
    if (round === 7 || round === 11 || round === 15) {
      assert.equal(makeSkill(world.dataDir, SPECS.B).action, 'created', `第 ${round} 轮同名重建 B（同正文）`)
    }
    if (round === 10 || round === 14) {
      const visible = stage.visibleCatalogSeqs()
      assert.ok(visible.length > 0, `前置：第 ${round} 轮压缩前可见面有目录`)
      stage.hide(visible)
      assert.deepEqual(stage.visibleCatalogSeqs(), [], `前置：第 ${round} 轮整段压缩后无目录可见`)
    }
    const step = await stage.preStep()
    assert.equal(step.added, expectedAdded[round - 1], `第 ${round} 轮目录发布次数`)
    const out = stage.call({ skill: hitSpec[round - 1].slug })
    if (expectedStates[round - 1] === 'reuse') {
      assert.equal(out.mode, 'skill-reuse', `第 ${round} 轮应复用`)
      assert.ok(JSON.stringify(out).length <= REUSE_RECEIPT_MAX_CHARS)
    } else {
      assert.equal(out.give.state, 'first', `第 ${round} 轮应首给全文`)
      assert.equal(out.give.reason, 'first')
    }
  }

  const expectedSets = [namesA, namesAB, namesA, namesAB, namesA, namesA, namesAB, namesA, namesA, namesAB]
  assert.equal(stage.published.length, 10, '15 轮共发布 10 版（8 次集合变化 + 2 次压缩补发）')
  assert.equal(stage.published.length, expectedAdded.reduce((sum, value) => sum + value, 0), '发布次数与每步 added 求和一致')
  stage.published.forEach((item, index) => {
    assertCatalogShape(item.message, expectedSets[index], { update: index > 0, dataDir: world.dataDir })
    assert.equal(item.message.source.bodyHashes[0], aHash, `第 ${index + 1} 版 A 指纹按库计算`)
    if (expectedSets[index] === namesAB) {
      assert.equal(item.message.source.bodyHashes[1], bHash, `第 ${index + 1} 版 B 指纹按库计算`)
    }
    assert.equal(item.message.source.update, index === 0 ? undefined : true, `第 ${index + 1} 版 update 语义`)
  })
  /* 第 6 版（第 10 轮）与第 5 版（第 9 轮）同为 A：补发内容与上一同集合版完全同 digest。 */
  assert.deepEqual(expectedSets[5], namesA)
  assert.equal(digestOfMessage(stage.published[5].message), digestOfMessage(stage.published[4].message), '第 10 轮补发与第 9 轮同集合 → digest 相同')
  assert.equal(digestOfMessage(stage.published[8].message), digestOfMessage(stage.published[7].message), '第 14 轮补发与第 13 轮同集合 → digest 相同')
  assert.ok(stage.published[5].seq > stage.published[4].seq)
  assert.ok(stage.published[8].seq > stage.published[7].seq)
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 10, '十版目录 id 互不相同')

  stage.turn(16)
  assert.equal((await stage.preStep()).added, 0, '集合稳定后不得抖动重发')
  assert.equal(stage.catalogEvents().length, 10)

  const state = world.state('r9-15-rounds')
  assert.equal(state.skills.size, 2, 'A/B 都在注册表里（删库不清注册表）')
  assert.equal(state.skills.get(SPECS.A.slug).giveCount, 1, 'A 只给过一次全文')
  assert.equal(state.skills.get(SPECS.A.slug).reuses, 10, 'A 复用 10 次')
  assert.equal(state.skills.get(SPECS.B.slug).giveCount, 1, 'B 只给过一次全文')
  assert.equal(state.skills.get(SPECS.B.slug).reuses, 3, 'B 复用 3 次（第 7/11/15 轮）')

  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 15, '15 轮 = 15 条命中记账')
  assert.deepEqual(rows.map((row) => row.reused), expectedStates)
  assert.deepEqual(rows.map((row) => row.reuseReason), expectedStates.map((value) => (value === 'first' ? 'first' : 'visible')))
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2])
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r9-15-rounds'))
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
  }
})

/* -------------------------------------------------------------------------- */
/* ⑥ catalogMaxSkills=2 下命中 3 个技能：LRU 淘汰与再命中重给全文                */
/* -------------------------------------------------------------------------- */
await check('R9-6 catalogMaxSkills=2下同会话命中3个技能：LRU淘汰后目录≤2条、被淘汰技能再命中重给全文，目录按注册表重发', async () => {
  const world = newWorld({ config: { catalogMaxSkills: 2 } })
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const c = makeSkill(world.dataDir, SPECS.C)
  const names = (specs) => specs.map((spec) => `engram:${spec.slug}`).sort()
  const bodyA = bodyOf(world.dataDir, a.slug)
  const bodyB = bodyOf(world.dataDir, b.slug)
  const stage = world.stage('r9-lru')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  assertCatalogShape(stage.published[0].message, names([SPECS.A]), { update: false, dataDir: world.dataDir, maxSkills: 2 })

  stage.turn(2)
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1)
  assertCatalogShape(stage.published[1].message, names([SPECS.A, SPECS.B]), { update: true, dataDir: world.dataDir, maxSkills: 2 })

  /* A 被复用 → LRU 移到末尾（不改目录内容）。 */
  stage.turn(3)
  assert.equal(stage.call({ skill: a.slug }).mode, 'skill-reuse')
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '复用只改 Map 顺序，目录内容/digest 不变')
  assert.deepEqual([...world.state('r9-lru').skills.keys()], [b.slug, a.slug], '前置：A 复用后被移到末尾')

  /* 第三个技能进场 → 淘汰最久未复用的 B（只留 2 条）。 */
  const firstC = stage.call({ skill: c.slug })
  assert.equal(firstC.give.state, 'first')
  assert.deepEqual([...world.state('r9-lru').skills.keys()], [a.slug, c.slug], '淘汰最久未复用的 B')
  assert.equal(world.state('r9-lru').skills.has(b.slug), false)
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 1, '注册表集合变了 → 目录重发')
  assertCatalogShape(stage.published[2].message, names([SPECS.A, SPECS.C]), { update: true, dataDir: world.dataDir, maxSkills: 2 })
  assert.equal(stage.call({ skill: c.slug }).mode, 'skill-reuse')

  /* B 的正文结果还在可见面，但注册表已淘汰它 → 再命中必须重给全文（方向安全），不是复用。 */
  const reB = stage.call({ skill: b.slug })
  assert.equal(reB.mode, 'skill', '注册表里没有 B → 重给全文')
  assert.equal(reB.give.state, 'first', '被淘汰后重新给出的计数从 first 开始')
  assert.equal(reB.give.reason, 'first')
  assert.equal(reB.skill.body, bodyB, '重给正文与磁盘一致')
  assert.equal(world.state('r9-lru').skills.get(b.slug).giveCount, 1, '新条目 giveCount 归 1')
  assert.deepEqual([...world.state('r9-lru').skills.keys()], [c.slug, b.slug], '再命中 B 淘汰掉 A')
  stage.turn(6)
  assert.equal((await stage.preStep()).added, 1)
  assertCatalogShape(stage.published[3].message, names([SPECS.B, SPECS.C]), { update: true, dataDir: world.dataDir, maxSkills: 2 })

  /* A 也被淘汰 → 再命中重给全文；目录始终 ≤2 条。 */
  const reA = stage.call({ skill: a.slug })
  assert.equal(reA.give.state, 'first')
  assert.equal(reA.skill.body, bodyA)
  assert.deepEqual([...world.state('r9-lru').skills.keys()], [b.slug, a.slug], '再命中 A 淘汰掉 C')

  for (const item of stage.published) {
    assert.ok(item.message.source.entries.length <= 2, '目录条目不得超过 catalogMaxSkills=2')
    assert.equal(item.message.source.bodyHashes.length, item.message.source.entries.length)
  }
  assert.equal(stage.published.length, 4, '四次集合变化 → 四版目录')
  assert.equal(stage.catalogEvents().length, 4)

  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 7, '7 次命中')
  assert.deepEqual(rows.map((row) => row.skill), [a.slug, b.slug, a.slug, c.slug, c.slug, b.slug, a.slug])
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse', 'first', 'reuse', 'first', 'first'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 2, 2, 2, 2, 2, 2])
  for (const row of rows) assert.ok(row.catalogSize <= 2, 'usage 里的目录槽位也不得超过上限')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
for (const dir of TEMP_DIRS) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 临时目录清理失败不影响结果。
  }
}
if (failed > 0) process.exit(1)
