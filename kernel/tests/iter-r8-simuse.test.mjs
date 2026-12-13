/**
 * 迭代 R8 · 模拟真实使用（2026-11-16，第 8 轮）
 *
 * 被测基线：`dsh-Engram-dev` 0.20.9 / `main` / HEAD `9d83aa2`
 * + 工作区未提交的 `kernel/skills.js`（前几轮迭代修复：safeSliceEnd/safeSliceStart、
 *   围栏状态机、pathIsLink、catalogSnapshotOf 排序等；本轮只读）。
 *
 * 本文件按任务单的五个新角度演「真实长跑剧本」，并额外拆出「会话键一致性」探针：
 *   ① 会话中途改技能正文（bodyHash 变）→ 下一步同时重发目录（新 bodyHashes）+ 命中 regive 全文；
 *   ② 目录历史被两段压缩各遮一部分（部分可见）→ 当前版可见时不重发；只剩过期旧版可见时必须补发；
 *   ③ 技能名 = 200 字中文 + emoji：目录描述截断不得切出孤立代理码元 / U+FFFD，全文回执名字不得截坏；
 *   ④ 复用回执在 emoji 锚点 / 超长 emoji skillFile 下仍 ≤400 字，且尾部窗口按字符边界对齐；
 *   ⑤ 匿名（sessionId 为空）会话：不建桶、每次全文、不发目录、usage 不落会话键，且不污染具名会话；
 *   ⑥ 只有 `session.id`、没有 `agent.id` 的会话：工具入口（hostSessionOf 会回退 session.id）与
 *      目录钩子必须用同一个 sessionId 键，否则该会话「命中记账了但目录永远不出现」；
 *   ⑦ 15 轮技能集合 A→AB→A 反复增减：目录发布次数与集合变化一一对应（8 版），不抖动。
 *
 * 判据照 `docs/计划书/计划书-单会话技能目录-V2-官方恢复机制-2026-11-16.md`：
 * §3.1 注册表按键（hostSessionOf 的 sessionId）、§3.2 目录条目/两套文案、§3.3 可见面补发、
 * §3.4 三态（首给全文 / 复用 ≤400 字 + 3 条锚点 / 重给全文）、§3.6 计量、§5 配置项默认值。
 *
 * 会话是手搓的：`seq` 单调递增、每 seq 一条事件、`surface.nodes` 就是可见面；
 * 压缩 = 把被替换的 seq 从 `surface.nodes` 移走（日志里仍在，对应宿主 shadowedSeqs）。
 * 目录入日志按 JSON 深拷贝（模拟宿主序列化）。
 *
 * Run: node kernel/tests/iter-r8-simuse.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  REUSE_RECEIPT_MAX_CHARS,
  SESSION_CATALOG_KIND,
  bodyHashOf,
  buildReuseReceipt,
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
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r8-simuse-'))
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
    slug: 'r8-sim-a',
    name: 'R8 长会话 PowerShell 写入',
    description: '写 ps1 用 UTF-8 BOM 与 CRLF，路径含空格要引号',
    triggers: ['ps1'],
    marker: 'R8SIMA1',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  },
  B: {
    slug: 'r8-sim-b',
    name: 'R8 长会话研学课 PPT',
    description: '做研学课 PPT 先定主题色再排版，标题字号压一档',
    triggers: ['ppt'],
    marker: 'R8SIMB2',
    headings: ['## 排版顺序', '## 字号', '## 交付'],
  },
  C: {
    slug: 'r8-sim-c',
    name: 'R8 长会话 Excel 清洗',
    description: '清洗 xlsx：先规范表头再处理合并单元格，最后校验行数',
    triggers: ['xlsx'],
    marker: 'R8SIMC3',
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
  derivedFrom: ['ex_r8_simuse'],
  procedure: '- 见正文',
  body: makeBody(spec),
})

/**
 * 一个数据目录 + 真实的 `agent/pre-step` 钩子 + 真实的 `engram_recall`，可挂多个伪造会话。
 * 注册表按 sessionId 分桶，只共享技能库（dataDir）。
 *
 * `stage(sessionId, options)`：
 * - `options.tag`：同一 sessionId 需要多个互不相同的伪造会话时区分 Map 键；
 * - `options.idInSession`：给伪造 session 设置 `session.id`（模拟宿主只暴露 session.id）；
 * - `options.omitAgentId`：调用时 agent 不带 id（模拟只有 session.id 的宿主）。
 */
function newWorld(options = {}) {
  const dataDir = newDataDir()
  resetSkillSessions()
  const config = { catalogMaxSkills: 5, catalogDescriptionChars: 300, ...(options.config || {}) }
  const hook = createSkillCatalogHook({ config: { skillCatalog: true, ...config }, dataDirOf: () => dataDir, audit: () => {} })
  const recall = buildTools((definition) => definition, { dataDir, skillCatalog: true, ...config }).find((item) => item.name === 'engram_recall')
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
const digestOfSource = (source) => catalogDigestOf({ entries: source.entries, bodyHashes: source.bodyHashes })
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

/** 目录体量上限（§5：默认 5），且条目按 name 字典序、bodyHashes 按当前正文算。 */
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
/* 1) 会话中途改技能正文：下一步同时重发目录（新 bodyHash）+ 命中 regive 全文    */
/* -------------------------------------------------------------------------- */
await check('R8-1 会话中途改正文：下一步同时重发目录(新bodyHashes)且命中regive(body-changed全文)，之后复用锚点换新', async () => {
  const world = newWorld()
  const spec = SPECS.A
  const created = makeSkill(world.dataDir, spec)
  assert.equal(created.action, 'created')
  const body1 = bodyOf(world.dataDir, spec.slug)
  const stage = world.stage('r8-body-change')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0, '注册表为空，不发目录')
  const first = stage.call({ skill: spec.slug })
  assert.equal(first.give.state, 'first')
  assert.equal(first.skill.body, body1)

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1, '集合首次非空 → 首发目录')
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir })
  assertCatalogBodyDerived(v1.message, world.dataDir)
  assert.equal(v1.message.source.bodyHashes[0], bodyHashOf(body1))
  const rehearsal = stage.call({ skill: spec.slug })
  assert.equal(rehearsal.mode, 'skill-reuse')
  assert.deepEqual(rehearsal.anchors, spec.headings, '改正文前锚点对旧正文')
  assert.equal(rehearsal.reused.turn, 1)

  /* 会话中途改技能正文：同 slug 更新，新正文、新三条二级标题、新 marker。 */
  const spec2 = { ...spec, marker: 'R8A2NEW', headings: ['## 新步骤', '## 新避坑', '## 新验收'] }
  const updated = createSkill(world.dataDir, {
    slug: spec.slug,
    name: spec.name,
    description: spec.description,
    typeName: '环境 / 部署',
    context: [],
    triggers: spec.triggers,
    body: makeBody(spec2),
  })
  assert.equal(updated.action, 'updated')
  const body2 = bodyOf(world.dataDir, spec.slug)
  assert.notEqual(bodyHashOf(body2), bodyHashOf(body1), '前置：正文指纹确实变了')
  assert.ok(body2.includes('R8A2NEW'))
  assert.ok(!body2.includes(spec.marker), '前置：新正文不保留旧正文段')

  /* 下一步：目录与新正文同一回合重发（bodyHashes 变 → digest 变）。 */
  stage.turn(3)
  const step = await stage.preStep()
  assert.equal(step.added, 1, 'bodyHash 变了 → 下一步必须整份重发目录')
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, [`engram:${spec.slug}`], { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v2.message, world.dataDir)
  assert.equal(v2.message.source.bodyHashes[0], bodyHashOf(body2), '新目录 bodyHashes 必须按新正文重算')
  assert.notEqual(v2.message.source.bodyHashes[0], v1.message.source.bodyHashes[0], '新旧 bodyHashes 不得相同')
  assert.deepEqual(v2.message.source.entries, v1.message.source.entries, '描述/名字没改 → 条目文案不变')

  /* 同一步里命中：必须重给全文（不是复用），归因 body-changed。 */
  const regive = stage.call({ skill: spec.slug })
  assert.equal(regive.mode, 'skill', '正文变了必须重给全文')
  assert.equal(regive.give.state, 'regive')
  assert.equal(regive.give.reason, 'body-changed')
  assert.equal(regive.skill.body, body2, '重给的正文必须与磁盘一致')
  assert.ok(regive.skill.body.includes('R8A2NEW'))
  assert.ok(!('regiveNote' in regive), '只有压缩遮罩才带 regiveNote')
  assert.equal(regive.give.state === 'regive' && regive.skill.bodyTruncated, undefined, '短正文不应被截断')

  /* 之后恢复复用：锚点换成新正文的标题。 */
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 0, '重给后目录稳定，不得反复重发')
  const reuse = stage.call({ skill: spec.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.equal(reuse.reused.turn, 3, '回执指向重给全文那一回合')
  assert.deepEqual(reuse.anchors, spec2.headings, '复用锚点必须换成新正文的标题')
  assert.ok(JSON.stringify(reuse).length <= 400)
  for (const anchor of reuse.anchors) {
    assert.ok(body2.includes(`${anchor}\n`), `锚点 ${anchor} 能在新正文里对上`)
    assert.ok(!body1.includes(`${anchor}\n`), `锚点 ${anchor} 不应来自旧正文`)
  }

  const rows = readUsage(world.dataDir, 50)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'visible', 'body-changed', 'visible'])
  assert.deepEqual(rows.map((row) => row.bodyHash), [bodyHashOf(body1), bodyHashOf(body1), bodyHashOf(body2), bodyHashOf(body2)])
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r8-body-change'))
    assert.equal(row.skill, spec.slug)
  }
})

/* -------------------------------------------------------------------------- */
/* 2) 两段压缩各遮一部分目录：当前版可见不发；只剩过期旧版可见必须补发           */
/* -------------------------------------------------------------------------- */
await check('R8-2 目录被两段压缩各遮一部分：当前版可见时不重发；只剩过期旧版可见(部分可见)时必须补发当前集合', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const stage = world.stage('r8-partial-mask')
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: a.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, namesA, { update: false, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: a.slug }).mode, 'skill-reuse')

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 0, '集合没变 → 不重发')
  assert.equal(stage.call({ skill: b.slug }).give.state, 'first')
  stage.turn(4)
  assert.equal((await stage.preStep()).added, 1)
  const v2 = stage.published[1]
  assertCatalogShape(v2.message, namesAB, { update: true, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: b.slug }).mode, 'skill-reuse')

  /* 集合 AB → A：删掉 B。 */
  assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true)
  stage.turn(5)
  assert.equal((await stage.preStep()).added, 1)
  const v3 = stage.published[2]
  assertCatalogShape(v3.message, namesA, { update: true, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: a.slug }).mode, 'skill-reuse')

  /* 集合 A → AB：同名重建 B（同正文/同描述）。 */
  assert.equal(makeSkill(world.dataDir, SPECS.B).action, 'created')
  stage.turn(6)
  assert.equal((await stage.preStep()).added, 1)
  const v4 = stage.published[3]
  assertCatalogShape(v4.message, namesAB, { update: true, dataDir: world.dataDir })
  assert.equal(stage.call({ skill: b.slug }).mode, 'skill-reuse')
  assert.equal(stage.published.length, 4, '前置：已有四版目录')

  /* 压缩段 1：遮住较早的 v1/v2；当前版 v4 仍可见 → 不得重发。 */
  stage.hide([v1.seq, v2.seq])
  stage.turn(7)
  assert.equal((await stage.preStep()).added, 0, '当前版仍可见 → 不因旧版被遮而重发')
  assert.deepEqual(stage.visibleCatalogSeqs(), [v3.seq, v4.seq], '前置：可见面还剩 v3/v4')

  /* 压缩段 2：遮住当前版 v4；可见面只剩过期的 v3（[A]）→ 部分可见 ≠ 当前。 */
  stage.hide([v4.seq])
  assert.deepEqual(stage.visibleCatalogSeqs(), [v3.seq], '前置：只剩过期旧版可见（部分可见）')
  assert.notEqual(digestOfSource(stage.events[v3.seq].data.source), digestOfMessage(stage.published[3].message), '前置：过期可见版与当前集合 digest 不同')

  stage.turn(8)
  const heal = await stage.preStep()
  assert.equal(heal.added, 1, '只剩过期版本可见 → 必须补发当前集合（可见 ≠ 当前）')
  const v5 = stage.published[4]
  assertCatalogShape(v5.message, namesAB, { update: true, dataDir: world.dataDir })
  assertCatalogBodyDerived(v5.message, world.dataDir)
  assert.ok(v5.seq > v4.seq, '补发严格追加')
  assert.equal(digestOfMessage(v5.message), digestOfMessage(v2.message), '当前内容与 v2 相同（digest 也相同）')
  assert.notEqual(digestOfMessage(v5.message), digestOfSource(stage.events[v3.seq].data.source), '与被遮的过期可见版 digest 不同')

  /* 旧日志原样：过期版条目没被就地改写，当前版 bodyHashes 也没变。 */
  assert.deepEqual(entryNames(stage.events[v3.seq].data), namesA, '过期目录日志原样')
  assert.deepEqual(stage.events[v4.seq].data.source.bodyHashes, v4.message.source.bodyHashes, '被遮当前版日志原样')

  stage.turn(9)
  assert.equal((await stage.preStep()).added, 0, '补发后当前版可见 → 不得反复')

  /* 再遮掉补发版 v5：可见面又只剩过期 v3 → 必须再补一版（部分可见会反复要求补发）。 */
  stage.hide([v5.seq])
  stage.turn(10)
  assert.equal((await stage.preStep()).added, 1, '当前版再被遮、只剩过期旧版 → 必须再补')
  const v6 = stage.published[5]
  assertCatalogShape(v6.message, namesAB, { update: true, dataDir: world.dataDir })
  assert.ok(v6.message.id !== v5.message.id, '补发是新消息')
  assert.deepEqual(stage.visibleCatalogSeqs(), [v3.seq, v6.seq])

  stage.turn(11)
  assert.equal((await stage.preStep()).added, 0, '稳定后不再重发')
  assert.equal(stage.catalogEvents().length, 6, '日志里 6 条目录事件')

  const rows = readUsage(world.dataDir, 50)
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'reuse', 'first', 'reuse', 'reuse', 'reuse'])
  assert.equal(rows.length, 6, '补发/遮罩不产生 usage 行')
})

/* -------------------------------------------------------------------------- */
/* 3) 技能名 = 200 字中文 + emoji：目录描述截断按字符边界，不切出乱码            */
/* -------------------------------------------------------------------------- */
await check('R8-3 技能名 emoji+200字中文：目录描述截断回退到字符边界（无孤立代理码元/U+FFFD），全文回执名字完整', async () => {
  const world = newWorld({ config: { catalogDescriptionChars: 50 } })
  const name = `${'中'.repeat(48)}😀${'中'.repeat(152)}`
  assert.equal([...name].length, 201, '前置：200 个汉字 + 1 个 emoji（201 码点）')
  assert.equal((name.match(/中/gu) || []).length, 200, '前置：汉字正好 200 个')
  const spec = {
    slug: 'r8-emoji-name',
    name,
    description: '',
    triggers: ['emoji'],
    marker: 'R8EMOJI',
    headings: ['## 步骤', '## 避坑', '## 验收'],
  }
  makeSkill(world.dataDir, spec)
  const stage = world.stage('r8-emoji-name-session')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  const first = stage.call({ skill: spec.slug })
  assert.equal(first.give.state, 'first')
  assert.equal(first.skill.name, name, '全文回执里的名字必须完整（不截断、不改写）')
  assertCleanUnicode(first.skill.name, '全文名字')

  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  const v1 = stage.published[0]
  const text = assertCatalogShape(v1.message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir, maxDescription: 50 })
  const entry = v1.message.source.entries[0]
  /* 描述为空 → 回退用 name；50 字上限下，第 50 个码元正好落在 emoji 的低代理码元上。 */
  assert.equal(entry.description, `${'中'.repeat(48)}…`, '截断点落在代理对中间时必须退一位再补省略号')
  assert.equal(entry.description.length, 49)
  assertCleanUnicode(JSON.stringify(v1.message), '目录消息')
  assertCleanUnicode(text, '目录正文')
  assert.ok(!text.includes('😀'), '被截断的 emoji 不得以半个码元/U+FFFD 出现')
  assert.equal(v1.message.source.bodyHashes[0], bodyHashOf(bodyOf(world.dataDir, spec.slug)))

  stage.turn(3)
  assert.equal((await stage.preStep()).added, 0)
  const reuse = stage.call({ skill: spec.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse).length <= 400)
  assertCleanUnicode(JSON.stringify(reuse), '复用回执')
})

/* -------------------------------------------------------------------------- */
/* 4) 复用回执：emoji 锚点 + 超长 emoji skillFile 下仍 ≤400 且按字符边界截断     */
/* -------------------------------------------------------------------------- */
await check('R8-4 复用回执在emoji锚点与超长emoji skillFile下：≤400字、锚点与skillFile尾部都按字符边界对齐', async () => {
  const world = newWorld()
  const heading = `## ${'中'.repeat(55)}😀${'中'.repeat(20)}`
  const spec = {
    slug: 'r8-emoji-receipt',
    name: 'R8 emoji 回执',
    description: 'emoji 锚点与超长路径',
    triggers: ['emoji'],
    marker: 'R8RECEIPT',
    headings: [heading, '## 避坑', '## 验收'],
  }
  makeSkill(world.dataDir, spec)
  const body = bodyOf(world.dataDir, spec.slug)
  const stage = world.stage('r8-emoji-receipt-session')

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  assert.equal(stage.call({ skill: spec.slug }).give.state, 'first')
  stage.turn(2)
  assert.equal((await stage.preStep()).added, 1)
  stage.turn(3)
  const reuse = stage.call({ skill: spec.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.ok(JSON.stringify(reuse).length <= REUSE_RECEIPT_MAX_CHARS, `复用回执必须 ≤400，实际 ${JSON.stringify(reuse).length}`)
  assertCleanUnicode(JSON.stringify(reuse), '复用回执')
  assert.ok(reuse.anchors.length >= 1, '复用回执必须带锚点')
  for (const anchor of reuse.anchors) {
    assertCleanUnicode(anchor, '锚点')
    const plain = anchor.replace(/…$/u, '')
    assert.ok(body.includes(plain), `锚点 ${anchor} 必须是正文二级标题的前缀`)
  }
  assert.ok(reuse.anchors[0].includes('中'))

  /* 直接构造最坏回执：超长 emoji 锚点 + 尾部窗口起点正好落在低代理码元的 skillFile。 */
  const prefix = 'C:\\用户\\'
  const skillFile = `${prefix}${'a'.repeat(150)}😀${'b'.repeat(69)}\\SKILL.md`
  const tailStart = skillFile.length - 79
  assert.ok(skillFile.charCodeAt(tailStart) >= 0xdc00 && skillFile.charCodeAt(tailStart) <= 0xdfff, '前置：skillFile 尾部窗口起点正好落在低代理码元')
  const longAnchors = [`## ${'中'.repeat(100)}😀`, `## ${'步'.repeat(120)}`, '## 尾😀']
  const receipt = buildReuseReceipt({
    slug: spec.slug,
    entry: { turn: 3, chars: body.length, giveCount: 2, anchors: longAnchors },
    skillFile,
  })
  assert.ok(JSON.stringify(receipt).length <= REUSE_RECEIPT_MAX_CHARS, `直接构造的回执也必须 ≤400，实际 ${JSON.stringify(receipt).length}`)
  assertCleanUnicode(JSON.stringify(receipt), '直接构造的回执')
  const clippedFile = receipt.reused.skillFile
  assert.ok(clippedFile.length <= 80, `skillFile 尾部窗口 ≤80 字，实际 ${clippedFile.length}`)
  assert.ok(clippedFile.startsWith('😀'), '尾部窗口起点落在低代理码元时必须退一位，保住整个 emoji')
  assert.ok(clippedFile.endsWith('SKILL.md'))
  assert.ok(skillFile.endsWith(clippedFile), 'skillFile 必须是原路径的真实尾部')
  for (const anchor of receipt.anchors) assertCleanUnicode(anchor, '收紧后的锚点')
})

/* -------------------------------------------------------------------------- */
/* 5) 匿名/空 sessionId：不建桶、每次全文、不发目录、usage 不落会话键           */
/* -------------------------------------------------------------------------- */
await check('R8-5 匿名/空sessionId会话：不建桶、每次全文、不发目录、usage不落会话键，且不污染具名会话', async () => {
  const world = newWorld()
  const spec = SPECS.A
  makeSkill(world.dataDir, spec)
  const named = world.stage('r8-named-live')

  named.turn(1)
  assert.equal((await named.preStep()).added, 0)
  assert.equal(named.call({ skill: spec.slug }).give.state, 'first')
  named.turn(2)
  assert.equal((await named.preStep()).added, 1)
  assertCatalogShape(named.published[0].message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir })
  const namedReuse = named.call({ skill: spec.slug })
  assert.equal(namedReuse.mode, 'skill-reuse')
  assert.equal(namedReuse.reused.giveCount, 1)

  assert.equal(skillSessionOf(''), null, '空 sessionId 不得建桶')
  assert.equal(skillSessionOf(undefined), null, 'undefined sessionId 不得建桶')
  assert.equal(skillSessionRegistry.has(''), false, '注册表里不得出现空键')

  const anon1 = world.stage('', { tag: 'r8-anon-1' })
  const anon2 = world.stage('', { tag: 'r8-anon-2' })
  const anonymousStages = [anon1, anon2]
  for (let index = 0; index < anonymousStages.length; index += 1) {
    const stage = anonymousStages[index]
    stage.turn(index + 1)
    const step = await stage.preStep()
    assert.equal(step.added, 0, `匿名会话 ${index + 1} 不得发目录`)
    assert.equal(step.out, step.decision, '匿名会话 pre-step 必须原样放行')
    const hit = stage.call({ skill: spec.slug })
    assert.equal(hit.mode, 'skill')
    assert.equal(hit.give.state, 'first')
    assert.equal(hit.give.reason, 'no-session')
    assert.equal(hit.skill.body, bodyOf(world.dataDir, spec.slug), '匿名会话每次给全文')
  }

  /* 同一个匿名会话再次命中仍是全文（无注册表 → 不复用）；两个匿名会话之间也不共享。 */
  anon1.turn(3)
  assert.equal((await anon1.preStep()).added, 0)
  const anonAgain = anon1.call({ skill: spec.slug })
  assert.equal(anonAgain.give.state, 'first', '匿名会话没有注册表 → 每次全文')
  assert.equal(anonAgain.give.reason, 'no-session')

  /* 连 agent 都没有的裸调用：不崩、不建桶。 */
  const bare = world.recall.execute({ skill: spec.slug }, {})
  assert.equal(bare.give.state, 'first')
  assert.equal(bare.give.reason, 'no-session')

  assert.equal(skillSessionRegistry.size, 1, '注册表里只有具名会话一个桶')
  const namedState = world.state('r8-named-live')
  assert.equal(namedState.skills.size, 1)
  const namedEntry = namedState.skills.get(spec.slug)
  assert.equal(namedEntry.giveCount, 1, '匿名命中不得让具名会话多给一次全文')
  assert.equal(namedEntry.reuses, 1, '匿名命中不得影响具名会话的复用计数')
  assert.equal(named.published.length, 1, '匿名会话不得替具名会话发目录')

  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 6, '具名 2 行 + 匿名 3 行 + 裸调用 1 行')
  const namedRows = rows.filter((row) => row.session === sessionHashOf('r8-named-live'))
  assert.equal(namedRows.length, 2)
  assert.deepEqual(namedRows.map((row) => row.reused), ['first', 'reuse'])
  assert.deepEqual(namedRows.map((row) => row.catalogSize), [1, 1])
  const anonRows = rows.filter((row) => !('session' in row))
  assert.equal(anonRows.length, 4, '匿名调用 usage 不落 session 键（不落原始 id 也不落空串）')
  assert.deepEqual(anonRows.map((row) => row.reused), ['first', 'first', 'first', 'first'])
  for (const row of anonRows) {
    assert.equal(row.session, undefined)
    assert.equal(row.catalogSize, 0, '匿名会话没有目录')
    assert.equal(row.skill, spec.slug)
  }
})

/* -------------------------------------------------------------------------- */
/* 6) 会话键一致性：只有 session.id、没有 agent.id 时，工具与目录钩子必须同键    */
/* -------------------------------------------------------------------------- */
await check('R8-6 只有session.id没有agent.id的会话：工具与目录钩子必须用同一个sessionId键（目录要能发布）', async () => {
  const world = newWorld()
  const spec = SPECS.A
  makeSkill(world.dataDir, spec)
  const stage = world.stage('r8-session-id-only', { omitAgentId: true, idInSession: true })

  stage.turn(1)
  assert.equal((await stage.preStep()).added, 0)
  const first = stage.call({ skill: spec.slug })
  assert.equal(first.give.state, 'first')
  /* hostSessionOf 的回退口径：agent.id 缺失 → 用 session.id；命中应记在 session.id 桶。 */
  assert.equal(skillSessionRegistry.has('r8-session-id-only'), true, '工具入口按 hostSessionOf 口径把命中记在 session.id 桶')
  assert.equal(skillSessionRegistry.has(''), false, '不得退化成空键/全局桶')
  assert.equal(world.state('r8-session-id-only').skills.size, 1)

  /* 计划书 §3.1：注册表键用 sessionId（hostSessionOf 已能拿到）。目录钩子必须取同一个桶，
   * 否则本会话「命中记账了但目录永远不出现」——静默失效。 */
  stage.turn(2)
  const step = await stage.preStep()
  assert.equal(step.added, 1, '同一会话（仅有 session.id）命中后必须发布目录')
  const v1 = stage.published[0]
  assertCatalogShape(v1.message, [`engram:${spec.slug}`], { update: false, dataDir: world.dataDir })

  /* 目录与回执指向同一个桶：下一步命中仍是复用。 */
  stage.turn(3)
  const reuse = stage.call({ skill: spec.slug })
  assert.equal(reuse.mode, 'skill-reuse')
  assert.equal(reuse.reused.turn, 1)
})

/* -------------------------------------------------------------------------- */
/* 7) 15 轮技能集合 A→AB→A 反复增减：目录发布次数与集合变化一一对应             */
/* -------------------------------------------------------------------------- */
await check('R8-7 15轮A→AB→A反复增减：目录发布次数与集合变化一一对应（8版）、update语义/bodyHashes按库重算、无抖动', async () => {
  const world = newWorld()
  const a = makeSkill(world.dataDir, SPECS.A)
  const b = makeSkill(world.dataDir, SPECS.B)
  const namesA = sortedNames([SPECS.A])
  const namesAB = sortedNames([SPECS.A, SPECS.B])
  const bBodyV1 = bodyOf(world.dataDir, SPECS.B.slug)
  const bSpecV2 = { ...SPECS.B, marker: 'R8B2NEW', headings: ['## 新排版', '## 新字号', '## 新交付'] }
  const stage = world.stage('r8-15-rounds')

  const expectedAdded = [0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1]
  const expectedStates = [
    'first', 'reuse', 'first', 'reuse', 'reuse', 'reuse', 'reuse', 'reuse',
    'reuse', 'reuse', 'regive', 'reuse', 'reuse', 'reuse', 'reuse',
  ]
  const expectedReasons = [
    'first', 'visible', 'first', 'visible', 'visible', 'visible', 'visible', 'visible',
    'visible', 'visible', 'body-changed', 'visible', 'visible', 'visible', 'visible',
  ]

  for (let round = 1; round <= 15; round += 1) {
    stage.turn(round)
    /* 集合变化都发生在「本回合的 pre-step 之前」：删/重建技能让库里的集合与上一版目录不同。 */
    if (round === 5 || round === 9 || round === 13) {
      assert.equal(forgetSkill(world.dataDir, b.slug).deleted, true)
    }
    if (round === 7) {
      assert.equal(makeSkill(world.dataDir, SPECS.B).action, 'created', '同名重建（同正文同描述）')
    }
    if (round === 11) {
      assert.equal(createSkill(world.dataDir, {
        slug: SPECS.B.slug,
        name: SPECS.B.name,
        description: SPECS.B.description,
        typeName: '环境 / 部署',
        context: [],
        triggers: SPECS.B.triggers,
        body: makeBody(bSpecV2),
      }).action, 'created', '同名重建（新正文）')
    }
    if (round === 15) {
      assert.equal(createSkill(world.dataDir, {
        slug: SPECS.B.slug,
        name: SPECS.B.name,
        description: SPECS.B.description,
        typeName: '环境 / 部署',
        context: [],
        triggers: SPECS.B.triggers,
        body: makeBody(bSpecV2),
      }).action, 'created', '同名重建（与第 11 轮同正文）')
    }

    const step = await stage.preStep()
    assert.equal(step.added, expectedAdded[round - 1], `第 ${round} 轮目录发布次数`)

    /* 命中顺序照剧本：第 1/2 轮 A、第 3/4 轮 B，之后每个集合段各命中两次。 */
    const spec = [1, 2, 5, 6, 9, 10, 13, 14].includes(round) ? SPECS.A : SPECS.B
    const out = stage.call({ skill: spec.slug })
    if (expectedStates[round - 1] === 'reuse') {
      assert.equal(out.mode, 'skill-reuse', `第 ${round} 轮应复用`)
      assert.ok(JSON.stringify(out).length <= 400, `第 ${round} 轮复用回执 ≤400，实际 ${JSON.stringify(out).length}`)
    } else {
      assert.equal(out.give.state, expectedStates[round - 1], `第 ${round} 轮三态`)
      assert.equal(out.give.reason, expectedReasons[round - 1], `第 ${round} 轮三态归因`)
    }
  }

  /* 发布次数 = 集合变化次数（含 ∅→A 的首发），版本内容与集合一一对应。 */
  const expectedSets = [namesA, namesAB, namesA, namesAB, namesA, namesAB, namesA, namesAB]
  const bBodyV2 = bodyOf(world.dataDir, SPECS.B.slug)
  const aHash = bodyHashOf(bodyOf(world.dataDir, SPECS.A.slug))
  const bHashOld = bodyHashOf(bBodyV1)
  const bHashNew = bodyHashOf(bBodyV2)
  assert.notEqual(bHashNew, bHashOld, '第 11 轮改了 B 的正文')
  assert.equal(stage.published.length, 8, '15 轮里集合共变化 8 次（含首发）')
  assert.equal(stage.published.length, expectedAdded.reduce((sum, value) => sum + value, 0), '发布次数与每步 added 求和一致')
  stage.published.forEach((item, index) => {
    assertCatalogShape(item.message, expectedSets[index], { update: index > 0, dataDir: world.dataDir })
    /* bodyHashes 按**该版发布时**的库重算：v2/v4 里 B 还是旧正文，v6/v8 才是第 11 轮的新正文。 */
    const names = entryNames(item.message)
    assert.equal(item.message.source.bodyHashes.length, names.length)
    assert.equal(item.message.source.bodyHashes[names.indexOf(`engram:${SPECS.A.slug}`)], aHash, `第 ${index + 1} 版 A 指纹按库计算`)
    if (names.length === 2) {
      const expectedB = index >= 5 ? bHashNew : bHashOld
      assert.equal(item.message.source.bodyHashes[names.indexOf(`engram:${SPECS.B.slug}`)], expectedB, `第 ${index + 1} 版 B 指纹对应该版正文`)
    }
    assert.equal(item.message.source.update, index === 0 ? undefined : true, `第 ${index + 1} 版 update 语义`)
  })
  const ids = stage.published.map((item) => item.message.id)
  assert.equal(new Set(ids).size, 8, '八版目录消息 id 互不相同')
  for (let index = 1; index < stage.published.length; index += 1) {
    assert.ok(stage.published[index].seq > stage.published[index - 1].seq, '补发严格追加')
  }

  /* bodyHashes 按库重算：B 的两版正文（旧 / 第 11 轮起的新）指纹要分别对上。 */
  const bIndex = expectedSets[1].indexOf(`engram:${SPECS.B.slug}`)
  assert.equal(stage.published[1].message.source.bodyHashes[bIndex], bHashOld, 'v2 里 B 用旧正文指纹')
  assert.equal(stage.published[5].message.source.bodyHashes[bIndex], bHashNew, 'v6 里 B 用新正文指纹')
  assert.equal(stage.published[7].message.source.bodyHashes[bIndex], bHashNew, 'v8 里 B 仍是新正文指纹')

  /* 稳定一步：第 16 步不产生新目录（15 轮剧本之外的稳定性探针）。 */
  stage.turn(16)
  assert.equal((await stage.preStep()).added, 0, '集合稳定后不得抖动重发')
  assert.deepEqual(stage.catalogEvents().length, 8)

  /* 注册表口径：A 一直没被删；B 每次删库不清注册表（bodyHash 变了才重给）。 */
  const aEntry = world.state('r8-15-rounds').skills.get(SPECS.A.slug)
  const bEntry = world.state('r8-15-rounds').skills.get(SPECS.B.slug)
  assert.equal(aEntry.giveCount, 1, 'A 只给过一次全文')
  assert.equal(aEntry.reuses, 7, 'A 复用 7 次（第 2/5/6/9/10/13/14 轮）')
  assert.equal(bEntry.giveCount, 2, 'B 给过两次全文：首给 + 第 11 轮 body-changed 重给')
  assert.equal(bEntry.reuses, 5, 'B 复用 5 次（第 4/7/8/12/15 轮）')

  const rows = readUsage(world.dataDir, 100)
  assert.equal(rows.length, 15, '15 轮 = 15 条命中记账')
  assert.deepEqual(rows.map((row) => row.reused), expectedStates)
  assert.deepEqual(rows.map((row) => row.reuseReason), expectedReasons)
  assert.equal(rows.filter((row) => row.reused === 'first').length, 2)
  assert.equal(rows.filter((row) => row.reused === 'regive').length, 1)
  assert.equal(rows.filter((row) => row.reused === 'reuse').length, 12)
  assert.deepEqual(rows.map((row) => row.catalogSize), [1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2])
  for (const row of rows) {
    assert.equal(row.session, sessionHashOf('r8-15-rounds'))
    assert.match(row.bodyHash, /^[0-9a-f]{16}$/)
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
