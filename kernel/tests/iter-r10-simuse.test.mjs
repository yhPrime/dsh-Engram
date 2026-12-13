/**
 * 迭代 R10 · 模拟真实使用（2026-11-16，第 10 轮）
 *
 * 被测基线：`dsh-Engram-dev` 0.20.9 / `main` / HEAD `9d83aa2`
 * + 工作区未提交的 `kernel/skills.js`、`kernel/tools.js`（R2~R9 各轮修复；本轮**只读**，不改业务代码）。
 *
 * 本轮与 R9 同名角度换侧取证，不重复堆用例：
 *   ① 改技能正文后「既重给全文又重发目录」：同一步先发替换目录（bodyHashes 取新正文）、
 *      再命中给全文 regive/body-changed；连改两次正文 → 目录与全文各重来一次，锚点跟着换。
 *   ② 目录被两段压缩各遮一部分：段 1 只遮目录（正文都在）→ 补发目录但命中仍复用；
 *      段 2 只遮正文（目录可见）→ 不补发目录但命中重给全文。两条判定完全正交。
 *   ③ emoji/长中文技能名：名字 366 码元（含 ZWJ 家庭 emoji）→ 派生 slug 合法有界、
 *      目录描述按名字回退且截断不切半个代理对；数据目录本身含 emoji 深路径 →
 *      复用回执的 skillFile 尾部窗口不切出孤立代理码元、整份回执仍 ≤400。
 *   ④ 空 sessionId 会话隔离（加强版）：两个具名会话交错命中不同技能，各自的目录/注册表/
 *      复用回合互不污染；空会话 4 次命中始终全文、不建桶、不发目录、不落 session 键。
 *   ⑤ 15 轮 A→AB→A：目录发布次数 = 集合变化次数 + 补发次数，逐版集合/bodyHashes/update
 *      语义核对；另加 15 轮纯增减剧本（无压缩）验证「发布次数只由集合变化决定」。
 *   ⑥（①+② 交叉）正文变化与压缩遮罩同一步发生：下一步只发一版替换目录，
 *      命中按 body-changed 归因给全文（优先于 shadowed），不带压缩 regiveNote。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`：
 * §3.1 注册表按键、§3.2 目录条目/两套文案、§3.3 可见面补发、§3.4 三态/≤400 字、
 * §3.6 计量、§5 配置默认值。
 *
 * 会话是手搓的：`seq` 单调递增、每 seq 一条事件、`surface.nodes` 即可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里仍在，对应宿主 shadowedSeqs）。
 * 目录入日志按 JSON 深拷贝（模拟宿主序列化）。
 *
 * Run: node kernel/tests/iter-r10-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  REUSE_RECEIPT_MAX_CHARS,
  SESSION_CATALOG_KIND,
  assertSafeSlug,
  bodyHashOf,
  catalogDigestOf,
  createSkill,
  createSkillCatalogHook,
  forgetSkill,
  readSkillBySlug,
  resetSkillSessions,
  sessionHashOf,
  skillRuntimeOf,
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r10-simuse-'))
  TEMP_DIRS.push(base)
  return path.join(base, '.exp')
}
/** 数据目录本身在 emoji + 中文深路径下：验证复用回执的 skillFile 尾部窗口。 */
const newEmojiDataDir = () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r10-simuse-'))
  TEMP_DIRS.push(base)
  const deep = path.join(base, `${'🗂️'.repeat(10)}技能库`)
  fs.mkdirSync(deep, { recursive: true })
  return path.join(deep, '.exp')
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
    slug: 'r10-sim-a',
    name: 'R10 模拟 A：PowerShell 写入',
    description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号',
    triggers: ['ps1'],
    marker: 'R10SIMA1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  },
  B: {
    slug: 'r10-sim-b',
    name: 'R10 模拟 B：研学课 PPT',
    description: '做研学课 PPT 先定主题色再排版，标题字号压一档',
    triggers: ['ppt'],
    marker: 'R10SIMB1',
    headings: ['## 排版顺序', '## 字号', '## 交付'],
  },
}

const makeSkill = (dataDir, spec, overrides = {}) => createSkill(dataDir, {
  slug: spec.slug,
  name: spec.name,
  description: spec.description,
  typeName: '环境 / 部署',
  context: [],
  triggers: spec.triggers,
  derivedFrom: ['ex_r10_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
  ...overrides,
})

/**
 * 一个数据目录 + 真实的 `agent/pre-step` 钩子 + 真实的 `engram_recall`，可挂多个伪造会话。
 * 注册表按 sessionId 分桶，只共享技能库（dataDir）。
 */
function newWorld(options = {}) {
  const dataDir = options.dataDir === undefined ? newDataDir() : options.dataDir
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

/** 目录体量上限（§5），条目按 name 字典序、bodyHashes 按当前正文算。 */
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
/* ① 改正文后「既重发目录又重给全文」，连改两次锚点跟着换                          */
/* -------------------------------------------------------------------------- */
await check('R10-1 改正文→同一步重发替换目录(new bodyHash)+命中regive/body-changed；连改两次各重来一次、锚点换新，随后复用', async () => {
  const world = newWorld()
  const spec1 = SPECS.A
  makeSkill(world.dataDir, spec1)
  const body1 = bodyOf(world.dataDir, spec1.slug)
  const hash1 = bodyHashOf(body1)
  const stage = world.stage('r10-body-dir')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0, '注册表还空 → 不发目录')
  const first = stage.call({ skill: spec1.slug })
  assert.equal(first.give.state, 'first')
  assert.equal(first.skill.body, body1)

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1, '集合首次非空 → 首发目录')
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${spec1.slug}`], { update: false, dataDir: world.dataDir })
  assert.equal(v1.message.source.bodyHashes[0], hash1, '首发目录 bodyHash = 当前正文')
  assert.equal(stage.call({ skill: spec1.slug }).mode, 'skill-reuse')

  /* 第一改：正文换（标题也换，锚点必须跟着换）。 */
  const spec2 = {
    ...spec1,
    marker: 'R10SIMA2',
    headings: ['## 新步骤', '## 新避坑', '## 新验收'],
  }
  assert.equal(makeSkill(world.dataDir, spec2).action, 'updated')
  const body2 = bodyOf(world.dataDir, spec1.slug)
  const hash2 = bodyHashOf(body2)
  assert.notEqual(hash1, hash2, '前置：正文确实变了')

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1, '正文变化 → 下一步必须重发目录')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${spec1.slug}`], { update: true, dataDir: world.dataDir })
  assert.equal(v2.message.source.bodyHashes[0], hash2, '替换目录 bodyHash 取新正文（不是旧指纹）')
  assert.ok(!JSON.stringify(v2.message).includes(hash1), '旧正文指纹不得残留在新目录')
  assertCatalogBodyDerived(v2.message, world.dataDir)
  const v2Text = v2.message.content[0].text
  assert.ok(v2Text.includes('经验库技能清单已更新，替换本会话此前所有同类清单'), '替换目录用更新文案')
  assert.ok(!v2Text.includes('这是本会话已命中的经验库技能清单'), '替换目录不得再用首发文案')

  const regive1 = stage.call({ skill: spec1.slug })
  assert.equal(regive1.mode, 'skill', '正文变了 → 同一步必须重给全文')
  assert.equal(regive1.give.state, 'regive')
  assert.equal(regive1.give.reason, 'body-changed')
  assert.equal(('regiveNote' in regive1), false, 'body-changed 不是压缩遮罩，不带 regiveNote')
  assert.equal(regive1.skill.body, body2, '重给正文与磁盘一致')
  assert.ok(v2.seq < stage.lastResultSeq, '目录必须在本步命中之前落日志（同一回合先补目录、再给全文）')

  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '重给后目录稳定')
  const reuse1 = stage.call({ skill: spec1.slug })
  assert.equal(reuse1.mode, 'skill-reuse')
  assert.equal(reuse1.reused.turn, 3, '复用指向重给那一回合')
  assert.deepEqual(reuse1.anchors, spec2.headings, '标题换了 → 复用锚点必须换成新标题')
  assert.ok(JSON.stringify(reuse1).length <= REUSE_RECEIPT_MAX_CHARS)

  /* 第二改：再换一次正文，目录与全文都必须再重来一次。 */
  const spec3 = {
    ...spec1,
    marker: 'R10SIMA3',
    headings: ['## 第三版步骤', '## 第三版避坑', '## 第三版验收'],
  }
  assert.equal(makeSkill(world.dataDir, spec3).action, 'updated')
  const body3 = bodyOf(world.dataDir, spec1.slug)
  const hash3 = bodyHashOf(body3)
  assert.notEqual(hash2, hash3)

  stage.turn(5)
  assert.equal((await stage.preStep()).added, 1, '第二次改正文 → 目录再重发')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, [`engram:${spec1.slug}`], { update: true, dataDir: world.dataDir })
  assert.equal(v3.message.source.bodyHashes[0], hash3)
  assert.ok(!JSON.stringify(v3.message).includes(hash2), '第二版指纹不得出现在第三版目录')
  const regive2 = stage.call({ skill: spec1.slug })
  assert.equal(regive2.give.state, 'regive')
  assert.equal(regive2.give.reason, 'body-changed')
  assert.equal(regive2.skill.body, body3)
  assert.equal(world.state('r10-body-dir').skills.get(spec1.slug).giveCount, 3, '两次改正文 + 首给 = 三次全文')

  stage.turn(6)
  assert.equal((await stage.preStep()).added, 0)
  const reuse2 = stage.call({ skill: spec1.slug })
  assert.equal(reuse2.mode, 'skill-reuse')
  assert.equal(reuse2.reused.turn, 5)
  assert.deepEqual(reuse2.anchors, spec3.headings, '第二次改正文后锚点也要换')

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'body-changed', 'visible', 'body-changed', 'visible'])
  assert.deepEqual(rows.map((row) => row.bodyHash), [hash1, hash1, hash2, hash2, hash3, hash3])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 1, 1, 1, 1])
  for (const row of rows) assert.equal(row.session, sessionHashOf('r10-body-dir'))
})

/* -------------------------------------------------------------------------- */
/* ② 两段压缩各遮一部分：段1只遮目录、段2只遮正文，判定正交                      */
/* -------------------------------------------------------------------------- */
await check('R10-2 段1只遮目录(补发目录但命中仍复用)、段2只遮正文(不补发但命中重给全文)：目录与正文判定互不牵连', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const bodyA = bodyOf(world.dataDir, a.slug)
  const bodyB = bodyOf(world.dataDir, b.slug)
  const stage = world.stage('r10-two-parts')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  const aGiven = stage.lastResultSeq
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, namesA, { update: false, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: a.slug }).mode, 'skill-reuse')

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  const bGiven = stage.lastResultSeq
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 1)
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, namesAB, { update: true, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: b.slug }).mode, 'skill-reuse')

  /* 段 1：只遮目录（两条正文结果都还在可见面）。 */
  stage.hide([v2.seq])
  assert.deepEqual(stage.visibleCatalogSeqs(), [v1.seq], '前置：最新目录被遮，旧目录仍可见')
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 1, '可见目录里没有当前版 → 必须补发整份替换目录')
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, namesAB, { update: true, dataDir: world.dataDir })
  assert.equal(digestOfMessage(v3.message), digestOfMessage(v2.message), '补发内容与当前集合一致')
  assert.ok(v3.seq > v2.seq)
  const reuseA1 = stage.call({ skill: a.slug })
  assert.equal(reuseA1.mode, 'skill-reuse', '正文结果仍可见 → 目录补发不得把正文判成重给')
  assert.equal(reuseA1.reused.turn, 1)
  const reuseB1 = stage.call({ skill: b.slug })
  assert.equal(reuseB1.mode, 'skill-reuse')
  assert.equal(reuseB1.reused.turn, 3)

  /* 段 2：只遮 B 的首给正文结果（目录 v3 仍可见）。 */
  stage.hide([bGiven])
  assert.deepEqual(stage.visibleCatalogSeqs(), [v1.seq, v3.seq], '前置：当前版目录仍可见（旧目录也未遮）')
  stage.turn(6)
  assert.equal((await stage.preStep()).added, 0, '目录可见且 digest 一致 → 不补发')
  const regiveB = stage.call({ skill: b.slug })
  assert.equal(regiveB.mode, 'skill', '正文结果被遮 → 必须重给全文')
  assert.equal(regiveB.give.state, 'regive')
  assert.equal(regiveB.give.reason, 'shadowed')
  assert.equal(regiveB.regiveNote, '上文版本可能已被压缩，以此为准。')
  assert.equal(regiveB.skill.body, bodyB)
  const reuseA2 = stage.call({ skill: a.slug })
  assert.equal(reuseA2.mode, 'skill-reuse', 'A 的正文一直可见 → 不受 B 被遮影响')
  assert.equal(reuseA2.reused.turn, 1)
  assert.equal(reuseA2.skill, a.slug, '复用回执只带技能标识')
  assert.equal('body' in reuseA2, false, '复用回执不带正文')
  assert.equal(world.state('r10-two-parts').skills.get(a.slug).giveCount, 1, 'A 从未重给')
  assert.equal(world.state('r10-two-parts').skills.get(b.slug).giveCount, 2)
  assert.equal(world.state('r10-two-parts').skills.get(a.slug).givenAt, aGiven)

  stage.turn(7)
  assert.equal((await stage.preStep()).added, 0)
  const reuseB2 = stage.call({ skill: b.slug })
  assert.equal(reuseB2.mode, 'skill-reuse')
  assert.equal(reuseB2.reused.turn, 6, '复用指向重给那一回合')
  assert.equal(bodyA, bodyOf(world.dataDir, a.slug))

  assert.equal(stage.catalogEvents().length, 3, '日志里 3 版目录（首发/集合变/补发）')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 3)
  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first', 'reuse', 'reuse', 'reuse', 'regive', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'first', 'visible', 'visible', 'visible', 'shadowed', 'visible', 'visible'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2, 2, 2, 2, 2])
})

/* -------------------------------------------------------------------------- */
/* ③ emoji / 长中文名 + emoji 深路径                                             */
/* -------------------------------------------------------------------------- */
await check('R10-3 名字366码元(ZWJ家庭emoji)→派生slug合法/目录描述截断不切代理对；emoji深路径下复用回执skillFile不切半、≤400', async () => {
  const world = newWorld({ dataDir: newEmojiDataDir() })
  const longName = `${'技'.repeat(295)}👨‍👩‍👧‍👦${'能'.repeat(60)}`
  assert.equal(longName.length, 295 + 11 + 60, '前置：名字 366 个 UTF-16 码元（含 ZWJ 家庭 emoji）')
  assertCleanUnicode(longName, '前置名字')

  const derived = createSkill(world.dataDir, {
    name: longName,
    description: '',
    typeName: '环境 / 部署',
    context: [],
    triggers: ['emoji'],
    derivedFrom: ['ex_r10_simuse'],
    procedure: '- 见正文',
    body: makeBody({ marker: 'R10EMOJI1', headings: ['## 步骤😀', '## 避坑👨‍👩‍👧‍👦', '## 验收✅'] }),
  })
  assert.equal(derived.action, 'created')
  assertSafeSlug(derived.slug)
  assert.ok(derived.slug.length > 0 && derived.slug.length <= 64, '派生 slug 必须有界')
  assert.equal(derived.slug, '技'.repeat(48), '长中文名派生 slug 取前 48 个合法字符')

  const longDescSpec = {
    slug: 'r10-long-desc',
    name: 'R10 长描述',
    description: `${'描'.repeat(350)}`,
    triggers: ['emoji'],
    marker: 'R10EMOJI2',
    headings: ['## 长描述边界', '## 校验', '## 交付'],
  }
  makeSkill(world.dataDir, longDescSpec)

  const stage = world.stage('r10-emoji-session')
  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  const first = stage.call({ skill: derived.slug })
  assert.equal(first.give.state, 'first')
  assert.equal(first.skill.name, longName, '全文回执里的名字必须完整（不截断）')
  assertCleanUnicode(first.skill.name, '全文名字')

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${derived.slug}`], { update: false, dataDir: world.dataDir })
  const entry1 = v1.message.source.entries[0]
  /* 300 上限处正落在 ZWJ 家庭 emoji 的第二个代理对内部：退到完整代理对边界（298 码元）再补省略号。 */
  assert.equal(entry1.description, `${longName.slice(0, 298)}…`, '超长名字回退描述按字符边界截断后带省略号')
  assert.equal(entry1.description.length, 299, '300 上限处切到代理对内部时退一位，结果 299 码元')
  assert.ok(entry1.description.length <= 300, '描述不得超过 300 字')
  assert.ok(entry1.description.endsWith('…'), '超长名字回退描述带省略号')
  assert.equal(longName.startsWith(entry1.description.slice(0, -1)), true, '截断后仍是名字前缀')
  assertCleanUnicode(entry1.description, '长名字回退描述')

  /* 同一步再命中第二个技能：目录扩到两条，描述截断按字符边界。 */
  assert.equal(stage.call({ skill: longDescSpec.slug }).give.state, 'first')
  stage.turn(3)
  assert.equal((await stage.preStep()).added, 1)
  const v2 = stage.published[1]
  const expected = [`engram:${longDescSpec.slug}`, `engram:${derived.slug}`].sort()
  assertCatalogShape(v2.message, expected, { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v2.message, world.dataDir)
  const descEntry = v2.message.source.entries.find((entry) => entry.name === `engram:${longDescSpec.slug}`)
  assert.equal(descEntry.description, `${'描'.repeat(299)}…`, '350 字描述截到 299 字 + 省略号')
  assert.equal(descEntry.description.length, 300)
  const nameEntry = v2.message.source.entries.find((entry) => entry.name === `engram:${derived.slug}`)
  assert.equal(nameEntry.description, entry1.description, '同一技能两版目录的描述一致')

  /* 复用回执：skillFile 在 emoji 深路径下必须不切出孤立代理码元。 */
  const reuse = stage.call({ skill: derived.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse).length <= REUSE_RECEIPT_MAX_CHARS, '复用回执仍 ≤400 字')
  assertCleanUnicode(JSON.stringify(reuse), '复用回执')
  assert.equal(typeof reuse.reused.skillFile, 'string')
  assert.ok(reuse.reused.skillFile.endsWith('SKILL.md'), 'skillFile 尾部必须保留 SKILL.md')
  assertCleanUnicode(reuse.reused.skillFile, '回执 skillFile')
  assert.ok(reuse.note.includes('load:true'), '复用回执必须保留 load:true 重取指引')
  assert.ok(Array.isArray(reuse.anchors) && reuse.anchors.length > 0, '回执至少保留一条锚点')
  for (const anchor of reuse.anchors) assertCleanUnicode(anchor, '回执锚点')

  /* 宿主机径本身是长路径：完整 runtime.skillFile 必须确实超过尾部窗口，才有截断风险。 */
  const runtime = skillRuntimeOf(readSkillBySlug(world.dataDir, derived.slug))
  assert.ok(runtime !== null && runtime.skillFile.length > 80, '前置：完整 skillFile 长于尾部窗口')

  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0)
  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'first', 'reuse'])
  for (const row of rows) assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
})

/* -------------------------------------------------------------------------- */
/* ④ 空 sessionId 隔离（加强版）：两个具名会话互不污染 + 空会话全隔离             */
/* -------------------------------------------------------------------------- */
await check('R10-4 两个具名会话交错命中互不污染、空sessionId会话每次全文不建桶：目录/注册表/复用回合三者严格按会话分桶', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const bodyA = bodyOf(world.dataDir, a.slug)
  const bodyB = bodyOf(world.dataDir, b.slug)
  const s1 = world.stage('r10-iso-named-1')
  const s2 = world.stage('r10-iso-named-2')
  const anon = world.stage('', { tag: 'r10-iso-anon' })

  /* 会话 1：A；会话 2：B。两个具名会话的目录不能互相串。 */
  s1.turn(1)
  assert.equal((await s1.preStep()).added, 0)
  assert.equal(s1.call({ skill: a.slug }).give.state, 'first')
  s1.turn(2)
  assert.equal((await s1.preStep()).added, 1)
  assertCatalogShape(s1.published[0].message, [`engram:${a.slug}`], { update: false, dataDir: world.dataDir })
  assert.equal(s1.call({ skill: a.slug }).mode, 'skill-reuse')

  s2.turn(1)
  assert.equal((await s2.preStep()).added, 0)
  assert.equal(s2.call({ skill: b.slug }).give.state, 'first')
  s2.turn(2)
  assert.equal((await s2.preStep()).added, 1)
  assertCatalogShape(s2.published[0].message, [`engram:${b.slug}`], { update: false, dataDir: world.dataDir })
  assert.equal(entryNames(s2.published[0].message).includes(`engram:${a.slug}`), false, '会话 1 的 A 不得出现在会话 2 的目录')

  /* 会话 2 自己命中 A：必须首给全文（独立注册表），随后目录扩到 [A,B]。 */
  assert.equal(s2.call({ skill: a.slug }).give.state, 'first', '另一会话给过 A 不代表本会话给过')
  s2.turn(3)
  assert.equal((await s2.preStep()).added, 1)
  assertCatalogShape(s2.published[1].message, sortedNames([SPECS.A, SPECS.B]), { update: true, dataDir: world.dataDir })
  assert.equal(s2.call({ skill: b.slug }).mode, 'skill-reuse')
  assert.equal(s2.published[1].message.content[0].text.includes('经验库技能清单已更新'), true, '会话 2 第二版用替换文案')

  /* 会话 1 不受会话 2 的任何命中/发布影响；A 的复用回合仍是 1。 */
  s1.turn(3)
  assert.equal((await s1.preStep()).added, 0, '会话 2 的动作不得让会话 1 重发目录')
  const s1Again = s1.call({ skill: a.slug })
  assert.equal(s1Again.mode, 'skill-reuse')
  assert.equal(s1Again.reused.turn, 1, '会话 1 的复用回合不得被会话 2 推进')
  assert.equal(world.state('r10-iso-named-1').skills.size, 1, '会话 1 注册表只有 A')
  assert.equal(world.state('r10-iso-named-1').skills.get(a.slug).giveCount, 1)

  /* 空 sessionId 会话：4 次命中 A/B 交错，每次全文、不发目录、不落 session 键。 */
  assert.equal(skillSessionOf(''), null, '空 sessionId 不得建桶')
  const anonHits = [a.slug, b.slug, a.slug, b.slug]
  for (let round = 1; round <= 4; round += 1) {
    anon.turn(round)
    const step = await anon.preStep()
    assert.equal(step.added, 0, '空会话不得发目录')
    assert.equal(step.out, step.decision, '空会话 pre-step 必须原样放行')
    const hit = anon.call({ skill: anonHits[round - 1] })
    assert.equal(hit.mode, 'skill', '空会话没有注册表 → 每次全文')
    assert.equal(hit.give.state, 'first')
    assert.equal(hit.give.reason, 'no-session')
    assert.equal(hit.skill.body, anonHits[round - 1] === a.slug ? bodyA : bodyB)
  }

  assert.equal(skillSessionRegistry.has(''), false, '注册表里不得出现空键')
  assert.equal(skillSessionRegistry.size, 2, '只有两个具名会话的桶')
  assert.equal(anon.published.length, 0, '空会话一条目录都没发')
  assert.equal(world.state('r10-iso-named-1').skills.get(a.slug).giveCount, 1)
  assert.equal(world.state('r10-iso-named-2').skills.get(a.slug).giveCount, 1, '两个会话各自首给一次 A')
  assert.equal(world.state('r10-iso-named-2').skills.get(b.slug).giveCount, 1)

  const rows = readUsage(world.dataDir, 100)
  const rowsOf = (sessionId) => rows.filter((row) => row.session === sessionHashOf(sessionId))
  const s1Rows = rowsOf('r10-iso-named-1')
  const s2Rows = rowsOf('r10-iso-named-2')
  const anonRows = rows.filter((row) => !('session' in row))
  assert.deepEqual(s1Rows.map((row) => row.reused), ['first', 'reuse', 'reuse'])
  assert.deepEqual(s1Rows.map((row) => row.catalogSize), [1, 1, 1])
  assert.deepEqual(s2Rows.map((row) => row.reused), ['first', 'first', 'reuse'])
  assert.deepEqual(s2Rows.map((row) => row.catalogSize), [1, 2, 2])
  assert.equal(anonRows.length, 4, '空会话 4 次命中都不落 session 键')
  for (const row of anonRows) {
    assert.equal(row.session, undefined)
    assert.equal(row.catalogSize, 0, '空会话没有目录')
    assert.equal(row.reused, 'first')
  }
  assert.equal(rows.length, 10)
})

/* -------------------------------------------------------------------------- */
/* ⑤ 15 轮 A→AB→A（含删建/正文改/两次压缩）：次数与集合逐版一致                   */
/* -------------------------------------------------------------------------- */
await check('R10-5 15轮A→AB→A(删建+正文改+两次压缩)：发布8版=集合变化4次+正文变化2次+压缩补发2次，逐版bodyHashes/digest一致无抖动', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const hA1 = bodyHashOf(bodyOf(world.dataDir, a.slug))
  const hB1 = bodyHashOf(bodyOf(world.dataDir, b.slug))
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const stage = world.stage('r10-15-rounds')

  /* 每轮：先改库/压缩，再 pre-step，再命中一个在场的技能。 */
  const expectedAdded = [0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 0, 1, 1, 0]
  const hitSlug = [a.slug, a.slug, b.slug, a.slug, b.slug, a.slug, b.slug, a.slug,
    a.slug, b.slug, a.slug, a.slug, b.slug, a.slug, b.slug]
  const expectedStates = ['first', 'reuse', 'first', 'reuse', 'reuse', 'regive', 'reuse', 'reuse',
    'reuse', 'reuse', 'reuse', 'reuse', 'regive', 'reuse', 'reuse']
  const aV2 = { ...SPECS.A, marker: 'R10SIMA2', headings: ['## 步骤二', '## 避坑二', '## 验收二'] }
  const bV2 = { ...SPECS.B, marker: 'R10SIMB2', headings: ['## 排版二', '## 字号二', '## 交付二'] }
  let hA2 = null
  let hB2 = null

  for (let round = 1; round <= 15; round += 1) {
    stage.turn(round)
    if (round === 6) {
      assert.equal(makeSkill(world.dataDir, aV2).action, 'updated', '第 6 轮改 A 正文')
      hA2 = bodyHashOf(bodyOf(world.dataDir, a.slug))
      assert.notEqual(hA2, hA1)
    }
    if (round === 8) {
      assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true, '第 8 轮删 B')
    }
    if (round === 10) {
      assert.equal(makeSkill(world.dataDir, SPECS.B).action, 'created', '第 10 轮同名重建 B（同正文）')
    }
    if (round === 11) {
      const visible = stage.visibleCatalogSeqs()
      assert.ok(visible.length > 0)
      stage.hide(visible)
      assert.deepEqual(stage.visibleCatalogSeqs(), [], '第 11 轮整段压缩后无目录可见')
    }
    if (round === 13) {
      assert.equal(makeSkill(world.dataDir, bV2).action, 'updated', '第 13 轮改 B 正文')
      hB2 = bodyHashOf(bodyOf(world.dataDir, b.slug))
      assert.notEqual(hB2, hB1)
    }
    if (round === 14) {
      const visible = stage.visibleCatalogSeqs()
      assert.equal(visible.length, 2, '第 14 轮：可见面里有第 11 轮补发与新发两版目录')
      stage.hide([visible[visible.length - 1]])
      assert.equal(stage.visibleCatalogSeqs().length, 1, '只遮最新一版，旧一版仍可见')
    }
    const step = await stage.preStep()
    assert.equal(step.added, expectedAdded[round - 1], `第 ${round} 轮目录发布次数`)
    const out = stage.call({ skill: hitSlug[round - 1] })
    if (expectedStates[round - 1] === 'reuse') {
      assert.equal(out.mode, 'skill-reuse', `第 ${round} 轮应复用`)
      assert.ok(JSON.stringify(out).length <= REUSE_RECEIPT_MAX_CHARS)
    } else if (expectedStates[round - 1] === 'regive') {
      assert.equal(out.give.state, 'regive', `第 ${round} 轮应重给`)
      assert.equal(out.give.reason, 'body-changed', `第 ${round} 轮归因正文变化`)
    } else {
      assert.equal(out.give.state, 'first', `第 ${round} 轮应首给`)
    }
  }

  const expectedSets = [namesA, namesAB, namesAB, namesA, namesAB, namesAB, namesAB, namesAB]
  const expectedHashes = [
    [hA1],
    [hA1, hB1],
    [hA2, hB1],
    [hA2],
    [hA2, hB1],
    [hA2, hB1],
    [hA2, hB2],
    [hA2, hB2],
  ]
  assert.equal(stage.published.length, 8, '15 轮共发布 8 版')
  assert.equal(stage.published.length, expectedAdded.reduce((sum, value) => sum + value, 0), '发布次数 = 每步 added 求和')
  stage.published.forEach((item, index) => {
    assertCatalogShape(item.message, expectedSets[index], { update: index > 0, dataDir: world.dataDir })
    assert.deepEqual(item.message.source.bodyHashes, expectedHashes[index], `第 ${index + 1} 版 bodyHashes 按当时正文`)
    assert.equal(item.message.source.update, index === 0 ? undefined : true, `第 ${index + 1} 版 update 语义`)
    if (index >= 1) assert.ok(item.seq > stage.published[index - 1].seq, '目录 seq 严格递增')
  })
  assert.equal(digestOfMessage(stage.published[5].message), digestOfMessage(stage.published[4].message), '第 11 轮压缩补发与第 10 轮同集合 → digest 相同')
  assert.equal(digestOfMessage(stage.published[7].message), digestOfMessage(stage.published[6].message), '第 14 轮压缩补发与第 13 轮同集合 → digest 相同')
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 8, '八版目录 id 互不相同')
  assert.equal(stage.published[7].message.content[0].text.includes('经验库技能清单已更新'), true)

  stage.turn(16)
  assert.equal((await stage.preStep()).added, 0, '第 16 步不得抖动重发')
  assert.equal(stage.catalogEvents().length, 8)

  const state = world.state('r10-15-rounds')
  assert.equal(state.skills.size, 2)
  assert.equal(state.skills.get(a.slug).giveCount, 2, 'A：首给 + 第 6 轮正文改')
  assert.equal(state.skills.get(a.slug).reuses, 7)
  assert.equal(state.skills.get(b.slug).giveCount, 2, 'B：首给 + 第 13 轮正文改')
  assert.equal(state.skills.get(b.slug).reuses, 4)

  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 15)
  assert.deepEqual(rows.map((row) => row.reused), expectedStates)
  assert.deepEqual(rows.map((row) => row.reuseReason), expectedStates.map((value) => {
    if (value === 'first') return 'first'
    if (value === 'regive') return 'body-changed'
    return 'visible'
  }))
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2])
  for (const row of rows) assert.equal(row.session, sessionHashOf('r10-15-rounds'))
})

/* -------------------------------------------------------------------------- */
/* ⑥ ①+② 交叉：正文变化与压缩同一步发生                                          */
/* -------------------------------------------------------------------------- */
await check('R10-6 正文变化+旧目录/旧正文同时被压缩：下一步只发一版替换目录，命中按body-changed重给全文(优先于shadowed)且无压缩note', async () => {
  const world = newWorld()
  const spec = SPECS.A
  makeSkill(world.dataDir, spec)
  const h1 = bodyHashOf(bodyOf(world.dataDir, spec.slug))
  const stage = world.stage('r10-cross')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  const aGiven = stage.lastResultSeq
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: spec.slug }).mode, 'skill-reuse')

  /* 同一步里：旧目录 v1 与首给正文结果都被压缩遮掉，同时正文也改了。 */
  stage.hide([v1.seq, aGiven])
  assert.deepEqual(stage.visibleCatalogSeqs(), [], '前置：目录不可见')
  const spec2 = { ...spec, marker: 'R10SIMA2', headings: ['## 步骤二', '## 避坑二', '## 验收二'] }
  assert.equal(makeSkill(world.dataDir, spec2).action, 'updated')
  const h2 = bodyHashOf(bodyOf(world.dataDir, spec.slug))
  assert.notEqual(h1, h2)

  stage.turn(3)
  const crossStep = await stage.preStep()
  assert.equal(crossStep.added, 1, '目录不可见 → 只补一版，不得因为「正文也变了」再补一版')
  assert.equal(stage.published.length, 2, '总共只有两版目录（首发 + 本次替换）')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${spec.slug}`], { update: true, dataDir: world.dataDir })
  assert.deepEqual(v2.message.source.bodyHashes, [h2], '替换目录直接取新正文指纹')
  assert.ok(!JSON.stringify(v2.message).includes(h1), '旧指纹不得出现')
  assert.equal(v2.message.content[0].text.includes('经验库技能清单已更新'), true)

  const out = stage.call({ skill: spec.slug })
  assert.equal(out.mode, 'skill')
  assert.equal(out.give.state, 'regive')
  assert.equal(out.give.reason, 'body-changed', '正文变化优先于压缩遮罩归因')
  assert.equal(('regiveNote' in out), false, 'body-changed 不带压缩 regiveNote（既有契约）')
  assert.equal(out.skill.body, bodyOf(world.dataDir, spec.slug))

  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0)
  const reuse = stage.call({ skill: spec.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.equal(reuse.reused.turn, 3)
  assert.deepEqual(reuse.anchors, spec2.headings)

  const rows = readUsage(world.dataDir, 100)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'body-changed', 'visible'])
  assert.deepEqual(rows.map((row) => row.bodyHash), [h1, h1, h2, h2])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 1, 1])
})

/* -------------------------------------------------------------------------- */
/* ⑦ 15 轮纯增减（无压缩）：发布次数只由集合变化决定                              */
/* -------------------------------------------------------------------------- */
await check('R10-7 15轮纯A→AB→A增减(无压缩)：12版目录严格对应12次集合变化，同集合各版digest一致、无多余补发', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  makeSkill(world.dataDir, SPECS.B)
  const hA = bodyHashOf(bodyOf(world.dataDir, a.slug))
  const hB = bodyHashOf(bodyOf(world.dataDir, SPECS.B.slug))
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const stage = world.stage('r10-pure-15')

  const expectedAdded = [0, 1, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0]
  const hitSlug = [a.slug, a.slug, SPECS.B.slug, a.slug, a.slug, SPECS.B.slug, a.slug, SPECS.B.slug,
    a.slug, SPECS.B.slug, a.slug, SPECS.B.slug, a.slug, SPECS.B.slug, a.slug]
  for (let round = 1; round <= 15; round += 1) {
    stage.turn(round)
    if (round >= 5 && round <= 14) {
      if (round % 2 === 1) {
        assert.equal(forgetSkill(world.dataDir, SPECS.B.slug).deleted, true, `第 ${round} 轮删 B`)
      } else {
        assert.equal(makeSkill(world.dataDir, SPECS.B).action, 'created', `第 ${round} 轮重建 B（同正文）`)
      }
    }
    assert.equal((await stage.preStep()).added, expectedAdded[round - 1], `第 ${round} 轮目录发布次数`)
    const out = stage.call({ skill: hitSlug[round - 1] })
    if (round === 1) assert.equal(out.give.state, 'first', 'A 首给全文')
    else if (round === 3) assert.equal(out.give.state, 'first', 'B 首给全文')
    else assert.equal(out.mode, 'skill-reuse', `第 ${round} 轮正文未变且可见 → 复用`)
  }

  assert.equal(stage.published.length, 12, '12 次集合变化 → 12 版目录（无压缩补发）')
  const expectedSets = [namesA, namesAB, namesA, namesAB, namesA, namesAB, namesA, namesAB, namesA, namesAB, namesA, namesAB]
  stage.published.forEach((item, index) => {
    assertCatalogShape(item.message, expectedSets[index], { update: index > 0, dataDir: world.dataDir })
    assert.deepEqual(item.message.source.bodyHashes, expectedSets[index].length === 1 ? [hA] : [hA, hB])
    assert.equal(item.message.source.update, index === 0 ? undefined : true)
  })
  for (const index of [2, 4, 6, 8, 10]) {
    assert.equal(digestOfMessage(stage.published[index].message), digestOfMessage(stage.published[0].message), '同集合 A 版 digest 一致')
  }
  for (const index of [3, 5, 7, 9, 11]) {
    assert.equal(digestOfMessage(stage.published[index].message), digestOfMessage(stage.published[1].message), '同集合 AB 版 digest 一致')
  }
  assert.equal(new Set(stage.published.map((item) => item.message.id)).size, 12, '十二版目录 id 互不相同')
  assert.equal(stage.catalogEvents().length, 12)

  stage.turn(16)
  assert.equal((await stage.preStep()).added, 0, '集合稳定后不得抖动')
  const state = world.state('r10-pure-15')
  assert.equal(state.skills.get(a.slug).giveCount, 1, 'A 只给过一次全文')
  assert.equal(state.skills.get(SPECS.B.slug).giveCount, 1, 'B 只给过一次全文')
  assert.equal(state.skills.get(a.slug).reuses, 8, 'A 复用 8 次')
  assert.equal(state.skills.get(SPECS.B.slug).reuses, 5, 'B 复用 5 次')

  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 15)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse'])
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2])
  for (const row of rows) assert.equal(row.session, sessionHashOf('r10-pure-15'))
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
