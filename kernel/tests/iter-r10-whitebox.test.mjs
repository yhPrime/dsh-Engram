/**
 * 迭代 R10 · 白盒（函数与分支级）：单会话技能目录 V2
 *
 * 本轮 7 条，覆盖任务单给的 7 个角度。**去重说明**：这 7 个角度的同名标题 R8 白盒已跑过，
 * 按「R2~R9 已覆盖的不重复」纪律，每条都换到 R8 没断言过的那一侧（逐条见下），不照抄断言：
 * 1. skillGiveDecision：`givenAt`（可见面锚点，取 session.seq）与 `turn`（对话回合，取
 *    turn/start）是**两条独立来源**——同一 entry 里 30≠7、复用/重给各自更新、换回合但旧
 *    全文仍可见时 turn 不追新；复用回执的「第 N 回合」取 turn 而非 givenAt。
 * 2. catalogDigestOf：重复 bodyHash 按位置保留（不折叠为集合）、重复条目不被去重、
 *    仅 bodyHashes 换序（entries 不动）必变、真实快照哈希恒 16 位 hex 使 `join(',')` 无歧义、
 *    发布 → JSON → 读回 digest 稳定。
 * 3. safeSliceEnd（经 *导出* 路径 clipSkillBody / 目录描述触达）：cap=0/负数回落默认、
 *    cap=1 只能空串、整串/整串-1、emoji 流 98/99/100 边界；目录描述在纯 emoji、
 *    **ASCII+emoji 混合**（切点落在低代理后一位）与「整串恰好等于 cap」三种对齐下
 *    都 ≤ cap、不切半个字符、截断结果仍是原文前缀 + `…`。
 * 4. 四反引号围栏嵌套：**长度相同但带 info string 的收栏行**（````js）不得关闭 4bt 围栏；
 *    3bt 被 4bt 收、4bt 被 5bt 收；4 ~~~ 包 4 ``` 不互关；≤3 空格缩进的围栏合法、
 *    4 空格缩进不是围栏；未闭合 4bt 吞掉后文。
 * 5. clipChars 上限小于 emoji 宽度（经 skillAnchorsOf 的 maxChars 触达）：cap=1 的
 *    2 字「前缀+省略号」是 R5 已记录的建议上限偏差（本轮只钉安全性质，不算缺陷）；
 *    cap=2..8 严格 ≤ 上限、是原文前缀、不切半个代理码元；cap=5 的 emoji 对齐边界。
 * 6. 会话上限淘汰后 lastCatalogSeq 复位：被淘汰会话重现得到新 state（null/0/0），
 *    重置后**从 hook 入口**全量反扫能认出 3900 内仍可见的旧目录（不重复发布）；
 *    旧目录被遮后只能发 `update:true` 的替换目录（不是首发文案），锚点更新到当前 seq。
 * 7. skillAnchorsOf：只有井号/空白的标题文本（含 NBSP、全角空格分隔）被过滤；
 *    tab、4/8 空格、空格+tab 混合、全角/NBSP 缩进一律不算标题；limit 在过滤后仍生效。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由 createSkill 建库。
 * 判据出处：计划书 §3.1（注册表）、§3.2（目录两套文案）、§3.3（可见面/digest）、
 * §3.4（三态/givenAt/锚点）、§3.5（重取）、§5（配置上限）与实现注释。
 * Run: node kernel/tests/iter-r10-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  bodyHashOf,
  buildCatalogMessage,
  buildReuseReceipt,
  catalogDigestOf,
  catalogSnapshotOf,
  clipSkillBody,
  createSkill,
  createSkillCatalogHook,
  readSkillBySlug,
  resetSkillSessions,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
  skillSessionTurnOf,
} from '../skills.js'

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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r10-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r10-skill',
  name: 'R10 白盒技能',
  description: 'R10 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r10'],
  derivedFrom: ['ex_r10'],
  procedure: '- 步骤',
  body: '## 做法\n- 步骤\n',
  ...over,
})

/** 建技能并读回落盘后的正文/描述（与 host 读到的同一口径）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  const skill = readSkillBySlug(dataDir, made.slug)
  return {
    ...made,
    body: skill === null ? '' : skill.body,
    description: skill === null ? '' : skill.description,
  }
}

/** 返回第一个孤立代理码元的下标；-1 表示整串没有任何半个字符。 */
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

/* -------------------------------------------------------------------------- */
/* 1. givenAt（可见面锚点）与 turn（对话回合）是两条独立来源                     */
/* -------------------------------------------------------------------------- */

await check('1 skillGiveDecision：entry 里 givenAt=session.seq、turn=turn/start，二者互不冒充；复用/换回合不追新，回执回合号取 turn', async () => {
  resetSkillSessions()
  const sessionId = 'r10-givenat-turn'
  const slug = 'r10-givenat-turn-skill'
  const body = '## 甲\n正文一\n## 乙\n正文二\n'
  const events = []
  for (let index = 0; index < 46; index += 1) events.push({ type: 'other', seq: index, data: {} })
  events[3] = { type: 'turn/start', seq: 3, data: { turn: 4 } }
  events[22] = { type: 'turn/start', seq: 22, data: { turn: 7 } }
  events[35] = { type: 'turn/start', seq: 35, data: { turn: 8 } }
  events[44] = { type: 'turn/start', seq: 44, data: { turn: 9 } }
  const session = { seq: 30, eventAt: (index) => events[index] }
  const visibleAll = new Set(Array.from({ length: 30 }, (_, index) => index))

  // 首给：此刻 seq=30、最近 turn/start 是 turn=7 → 两个字段天然不同（30 vs 7）。
  const first = skillGiveDecision({ sessionId, session, slug, body, visible: visibleAll })
  assert.equal(first.state, 'first')
  assert.equal(skillSessionTurnOf(session), 7, '前置：日志里最近一条 turn/start 是 7')
  assert.equal(first.entry.givenAt, 30, 'givenAt 取会话 seq（下一条事件序号），不是 turn')
  assert.equal(first.entry.turn, 7, 'turn 取宿主 turn/start，不是 givenAt')
  assert.equal(first.entry.giveCount, 1)
  assert.equal(first.entry.reuses, 0)

  // 下一条事件提交后（seq=31），上次全文所在的 30 仍可见 → 复用；两个字段都不动。
  session.seq = 31
  const reused = skillGiveDecision({ sessionId, session, slug, body, visible: new Set([30]) })
  assert.equal(reused.state, 'reuse')
  assert.equal(reused.entry.givenAt, 30, '复用不得把 givenAt 改成当前 seq=31')
  assert.equal(reused.entry.turn, 7, '复用不得把 turn 改成当前 seq/turn')
  assert.equal(reused.entry.giveCount, 1)
  assert.equal(reused.entry.reuses, 1)

  const receipt = buildReuseReceipt({ slug, entry: reused.entry, skillFile: 'C:/skills/r10/SKILL.md' })
  assert.equal(receipt.reused.turn, 7, '回执里的回合号取 entry.turn')
  assert.ok(receipt.note.includes('第 7 回合'), `回执文字必须是「第 7 回合」，实际 ${JSON.stringify(receipt.note)}`)
  assert.equal(receipt.note.includes('第 30'), false, '不得把 givenAt(30) 当成回合号')
  assert.equal(receipt.note.includes('第 31'), false, '不得把当前 seq(31) 当成回合号')

  // 旧全文（30）被遮 + 新回合 turn=8：重给 → givenAt 追到 40，turn 追到 8，复用计数保留。
  session.seq = 40
  const regiven = skillGiveDecision({ sessionId, session, slug, body, visible: new Set([40]) })
  assert.equal(regiven.state, 'regive')
  assert.equal(regiven.reason, 'shadowed', '旧 givenAt=30 不在可见面 → shadowed（即使 turn 变了）')
  assert.equal(regiven.entry.givenAt, 40, '重给后 givenAt 更新到本次 seq')
  assert.equal(regiven.entry.turn, 8, '重给后 turn 更新到当前宿主回合')
  assert.equal(regiven.entry.giveCount, 2)
  assert.equal(regiven.entry.reuses, 1, '重给不清空复用计数')

  // 再回到可复用：givenAt=40 可见。
  session.seq = 41
  const reusedAgain = skillGiveDecision({ sessionId, session, slug, body, visible: new Set([40]) })
  assert.equal(reusedAgain.state, 'reuse')
  assert.equal(reusedAgain.entry.givenAt, 40)
  assert.equal(reusedAgain.entry.turn, 8)
  assert.equal(reusedAgain.entry.reuses, 2)

  // 对话进入 turn=9（新 turn/start），但给全文的那条结果（40）仍在可见面 → 复用，
  // turn 保持 8：回执说的是「第 8 回合给过全文」，不是「现在第 9 回合」。
  session.seq = 45
  const laterTurn = skillGiveDecision({ sessionId, session, slug, body, visible: new Set([40]) })
  assert.equal(laterTurn.state, 'reuse', '换回合不影响「上次全文仍可见即复用」')
  assert.equal(laterTurn.entry.turn, 8, '复用不得把 turn 追到当前回合 9')
  assert.equal(laterTurn.entry.givenAt, 40, 'givenAt 仍是全文落地位置')
  assert.equal(skillSessionTurnOf(session), 9, '对照：当前宿主回合确实是 9')
})

/* -------------------------------------------------------------------------- */
/* 2. catalogDigestOf：bodyHashes 重复/顺序                                     */
/* -------------------------------------------------------------------------- */

await check('2 catalogDigestOf：重复 bodyHash 不折叠、重复条目不去重、仅 bodyHashes 换序必变、16 位 hex 无拼接歧义、round-trip 稳定', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  // 两个技能正文完全相同 → 真实快照里 bodyHash 必然重复。
  makeSkill(dataDir, { slug: 'r10-dig-a', description: '摘要 A', body: '## 同\n同一段正文\n' })
  makeSkill(dataDir, { slug: 'r10-dig-b', description: '摘要 B', body: '## 同\n同一段正文\n' })
  makeSkill(dataDir, { slug: 'r10-dig-c', description: '摘要 C', body: '## 独\n另一段正文\n' })
  const state = skillSessionOf('r10-digest', { maxGiven: 5 })
  for (const slug of ['r10-dig-a', 'r10-dig-b', 'r10-dig-c']) state.skills.set(slug, { turn: 1 })

  const snapshot = catalogSnapshotOf(state, dataDir, {})
  const digest = catalogDigestOf(snapshot)
  assert.deepEqual(
    snapshot.entries.map((entry) => entry.name),
    ['engram:r10-dig-a', 'engram:r10-dig-b', 'engram:r10-dig-c'],
    '前置：快照按 name 码元序排序',
  )
  assert.equal(snapshot.bodyHashes.length, 3, 'bodyHashes 与条目同数')
  assert.equal(snapshot.bodyHashes[0], snapshot.bodyHashes[1], '同正文的两个技能 → 重复 bodyHash（前置事实）')
  assert.notEqual(snapshot.bodyHashes[0], snapshot.bodyHashes[2])
  assert.equal(new Set(snapshot.bodyHashes).size, 2, '重复项在快照里保留，不提前去重')
  assert.equal(snapshot.bodyHashes.every((hash) => /^[0-9a-f]{16}$/u.test(hash)), true, 'bodyHash 恒 16 位 hex → join(",") 无分隔歧义')
  assert.equal(/^[0-9a-f]{64}$/u.test(digest), true, 'digest 是 64 位十六进制')
  assert.equal(catalogDigestOf(snapshot), digest, '同一快照重复计算必须稳定')

  const entries = snapshot.entries
  const [dupA, dupB, unique] = snapshot.bodyHashes
  // 去重（集合语义）→ 位置序列少一位 → 必变 digest。
  assert.notEqual(catalogDigestOf({ entries, bodyHashes: [dupA, unique] }), digest, '重复项折叠成集合必变 digest')
  // 仅 bodyHashes 换序（entries 不动）→ 必变 digest：这是位置序列，不是无序集合。
  assert.notEqual(
    catalogDigestOf({ entries, bodyHashes: [unique, dupB, dupA] }),
    digest,
    '仅 bodyHashes 换序（entries 不动）必变 digest（与 entries 位置绑定）',
  )
  // 两个重复值之间调换位置不可见（值相同），但与「重复值挪到别处」必须可分。
  assert.notEqual(
    catalogDigestOf({ entries, bodyHashes: [dupA, dupB, unique] }),
    catalogDigestOf({ entries, bodyHashes: [dupA, unique, dupB] }),
    '重复 bodyHash 挪到别的位置必变 digest（重复值不折叠）',
  )
  // 重复条目本身也不得被去重。
  const row = { name: 'engram:r10-row', description: '同一条目' }
  assert.notEqual(
    catalogDigestOf({ entries: [row, row], bodyHashes: ['h1', 'h1'] }),
    catalogDigestOf({ entries: [row], bodyHashes: ['h1'] }),
    '重复条目按条数参与 digest（不去重）',
  )
  // 发布 → JSON 落盘 → 读回再算：catalogHistoryOf 就是用读回的 source 算 digest。
  const message = buildCatalogMessage({ entries, bodyHashes: snapshot.bodyHashes, update: true })
  const persisted = JSON.parse(JSON.stringify(message))
  assert.deepEqual(persisted.source.bodyHashes, snapshot.bodyHashes, '重复 bodyHash 原样落盘、不折叠')
  assert.equal(
    catalogDigestOf({ entries: persisted.source.entries, bodyHashes: persisted.source.bodyHashes }),
    digest,
    '发布/读回 round-trip 后 digest 必须一致（否则每步都误补发）',
  )
})

/* -------------------------------------------------------------------------- */
/* 3. safeSliceEnd：cap=0/1、整串、emoji 边界（含 ASCII+emoji 混合）             */
/* -------------------------------------------------------------------------- */

await check('3 safeSliceEnd：cap=0/负数回落、cap=1 空串、整串与整串-1、98/99/100 边界；目录描述纯 emoji/ASCII+emoji 混合都 ≤ cap 且不切半', async () => {
  resetSkillSessions()
  const emojiBody = '😀'.repeat(50) // 100 个 UTF-16 码元

  // cap=0 / 负数不是「空正文」：按实现回落默认 6000，整串原样不截。
  assert.deepEqual(clipSkillBody(emojiBody, 0), { text: emojiBody, truncated: false }, 'cap=0 回落默认上限')
  assert.deepEqual(clipSkillBody(emojiBody, -5), { text: emojiBody, truncated: false }, '负数上限回落默认上限')
  // 整串与「整串-1」：等于上限不截；少 1 个码元时最后一个 emoji 整字丢弃。
  assert.deepEqual(clipSkillBody(emojiBody, 100), { text: emojiBody, truncated: false }, '整串恰好等于 cap 不截')
  assert.deepEqual(clipSkillBody(emojiBody, 200), { text: emojiBody, truncated: false }, 'cap 大于整串不截')
  // cap=1：装不下一个双码元 emoji → 只能空串，不能切半个。
  const cap1 = clipSkillBody(emojiBody, 1)
  assert.equal(cap1.truncated, true)
  assert.equal(cap1.text, '', 'cap=1 装不下 emoji → 空串（不切半个码元）')
  // 2/3 只能放一个 emoji，4/5 放两个：切点落在代理对中间时退一位。
  assert.equal(clipSkillBody(emojiBody, 2).text, '😀')
  assert.equal(clipSkillBody(emojiBody, 3).text, '😀')
  assert.equal(clipSkillBody(emojiBody, 4).text, '😀😀')
  assert.equal(clipSkillBody(emojiBody, 5).text, '😀😀')
  // 98 码元 = 49 个完整 emoji；99 装不下第 50 个（需 100）→ 仍 98。
  assert.equal(clipSkillBody(emojiBody, 98).text.length, 98)
  assert.equal(clipSkillBody(emojiBody, 98).text, '😀'.repeat(49))
  assert.equal(clipSkillBody(emojiBody, 99).text, '😀'.repeat(49), 'cap=99 装不下第 50 个 emoji → 退到 98')
  for (const cap of [0, -5, 1, 2, 3, 4, 5, 98, 99, 100, 200]) {
    assert.equal(loneSurrogateAt(clipSkillBody(emojiBody, cap).text), -1, `cap=${cap} 不得切出孤立代理码元`)
  }

  // 目录描述（clipCatalogDescription → safeSliceEnd）：纯 emoji、ASCII+emoji 混合、整串恰好等于 cap。
  const dataDir = newDataDir()
  makeSkill(dataDir, { slug: 'r10-desc-emoji', description: '😀'.repeat(60), body: '## 甲\n正文\n' })
  makeSkill(dataDir, { slug: 'r10-desc-mixed', description: 'a😀b😀c😀', body: '## 乙\n正文\n' })
  makeSkill(dataDir, { slug: 'r10-desc-exact', description: 'abcdef', body: '## 丙\n正文\n' })
  const state = skillSessionOf('r10-desc', { maxGiven: 5 })
  for (const slug of ['r10-desc-emoji', 'r10-desc-mixed', 'r10-desc-exact']) state.skills.set(slug, { turn: 1 })
  const descOf = (cap, suffix) => catalogSnapshotOf(state, dataDir, { catalogDescriptionChars: cap })
    .entries.find((entry) => entry.name.endsWith(suffix)).description

  const expected = new Map([
    ['r10-desc-emoji', ['…', '…', '😀…', '😀…', '😀😀…', '😀😀…']],
    ['r10-desc-mixed', ['…', 'a…', 'a…', 'a😀…', 'a😀b…', 'a😀b…']],
    ['r10-desc-exact', ['…', 'a…', 'ab…', 'abc…', 'abcd…', 'abcdef']],
  ])
  for (const [suffix, values] of expected) {
    for (let cap = 1; cap <= values.length; cap += 1) {
      const desc = descOf(cap, suffix)
      assert.equal(desc, values[cap - 1], `${suffix} cap=${cap} 的字符边界对齐`)
      assert.ok(desc.length <= cap, `${suffix} cap=${cap} 不得超过上限，实际 ${desc.length}`)
      assert.equal(loneSurrogateAt(desc), -1, `${suffix} cap=${cap} 不得切出半个字符`)
    }
  }
  // ASCII+emoji 混合：cap=3 时切点落在 emoji 的**代理对中间**（高代理之后、低代理之前，
  // 按码元直切会切出半个字符），实现退到 emoji 前 → 'a…'；cap=4 才把整个 emoji 纳入。
  assert.equal(descOf(3, 'r10-desc-mixed'), 'a…')
  assert.equal(descOf(4, 'r10-desc-mixed'), 'a😀…')
  // 整串恰好等于 cap：不加省略号。
  assert.equal(descOf(6, 'r10-desc-exact'), 'abcdef', '整串等于 cap 时不截、不加省略号')
  // 截断结果必须是原文前缀 + 省略号。
  for (const [suffix, values] of expected) {
    for (let cap = 1; cap <= values.length; cap += 1) {
      const desc = descOf(cap, suffix)
      if (desc.endsWith('…')) assert.ok(desc.slice(0, -1).length <= cap - 1, `${suffix} cap=${cap} 省略号必须占预算`)
    }
  }
})

/* -------------------------------------------------------------------------- */
/* 4. 四反引号围栏嵌套                                                         */
/* -------------------------------------------------------------------------- */

await check('4 围栏：4bt 内长度相同的 ````js 收栏行（带 info）不关栏；3bt 被 4bt 收、4bt 被 5bt 收、4~~~ 与 4``` 不互关；≤3 空格合法/4 空格非法；未闭合吞后文', async () => {
  resetSkillSessions()
  const fence = (lines) => skillAnchorsOf(lines.join('\n'), 10)

  // ① 4bt 开栏；内部 ````js 与 3bt 行都是代码内容（收栏行不能带 info string）→ 只有裸 ```` 收栏。
  assert.deepEqual(
    fence(['## 外一', '````md', '```', '## 内一', '````js', '## 仍内', '````', '## 外二', '']),
    ['## 外一', '## 外二'],
    '4bt 围栏内长度相同但带 info 的 ````js 不是收栏行；围栏内两个伪标题都不得进锚点',
  )

  // ② 3bt 开栏被 4bt 收（长度不短于开栏）。
  assert.deepEqual(
    fence(['## 三', '```', '## 内三', '````', '## 外三', '']),
    ['## 三', '## 外三'],
    '4bt 行可以关闭 3bt 开栏',
  )

  // ③ 4bt 开栏被 5bt 收（更长也合法）。
  assert.deepEqual(
    fence(['## 四', '````', '## 内四', '`````', '## 外四', '']),
    ['## 四', '## 外四'],
    '5bt 行可以关闭 4bt 开栏',
  )

  // ④ 4 个 ~ 包住 4 个 ```：不同标记不互关，只有 ≥4 个 ~ 才收栏。
  assert.deepEqual(
    fence(['## 五', '~~~~', '````', '## 内五', '~~~~  ', '## 外五', '']),
    ['## 五', '## 外五'],
    '4 个 ~ 围栏里的 4 个 ` 行不构成收栏；带尾随空格的 4 个 ~ 才收栏',
  )

  // ⑤ ≤3 空格缩进的围栏合法（开/收都缩进 3 空格）；4 空格缩进是缩进代码块，不是围栏。
  assert.deepEqual(
    fence(['## 六', '   ````', '## 内六', '   ````', '## 外六', '']),
    ['## 六', '## 外六'],
    '3 空格缩进的 4bt 开/收栏合法，围栏内伪标题不出',
  )
  assert.deepEqual(
    fence(['## 七', '    ````', '## 外七', '']),
    ['## 七', '## 外七'],
    '4 空格缩进不是围栏（缩进代码块），其后 ## 仍是正文标题',
  )

  // ⑥ 未闭合的 4bt 围栏吞掉后文全部伪标题。
  assert.deepEqual(
    fence(['## 八', '````', '## 内八', '## 也内']),
    ['## 八'],
    '未闭合 4bt 围栏之后的 ## 行属于代码内容',
  )

  // ⑦ 反引号围栏的 info string 含反引号 → 该行不是开栏，紧跟着的标题要抽到。
  assert.deepEqual(
    fence(['````js`x', '## 外九', '']),
    ['## 外九'],
    '4bt 围栏 info 含反引号 → 不是开栏，后续标题按正文处理',
  )
})

/* -------------------------------------------------------------------------- */
/* 5. clipChars：上限小于 emoji 宽度（经 skillAnchorsOf 的 maxChars 触达）      */
/* -------------------------------------------------------------------------- */

await check('5 clipChars：cap=1 的「前缀+省略号」按 R5 建议上限口径只钉安全性质；cap=2..8 严格 ≤ 上限、是前缀、不切半；cap=5 边界', async () => {
  resetSkillSessions()
  const emojiTitle = `## ${'😀'.repeat(10)}`
  const cjkTitle = `## ${'甲'.repeat(100)}`
  const anchorOf = (body, cap) => skillAnchorsOf(body, 1, { maxChars: cap })[0]

  // cap=1：连「##」都放不下。实测「1 字前缀 + 省略号」＝2 字；R5 §3 已记录这是
  // maxChars「建议上限」的偏差，不是新缺陷——本轮只钉：非空、只含前缀与省略号、不切半。
  for (const [label, body] of [['emoji', emojiTitle], ['CJK', cjkTitle], ['短标题', '## 甲乙']]) {
    const anchor = anchorOf(body, 1)
    assert.equal(anchor, '#…', `${label} cap=1：1 字前缀 + 省略号`)
    assert.ok(anchor.length <= 2, `${label} cap=1：最多 2 字（建议上限偏差，R5 已记录）`)
    assert.equal(loneSurrogateAt(anchor), -1, `${label} cap=1：不得切出半个代理码元`)
  }

  // cap=2..8：严格 ≤ 上限、截断带省略号、是原文前缀、不切半。
  for (const [label, body] of [['emoji', emojiTitle], ['CJK', cjkTitle]]) {
    for (let cap = 2; cap <= 8; cap += 1) {
      const anchor = anchorOf(body, cap)
      assert.equal(typeof anchor, 'string')
      assert.ok(anchor.length <= cap, `${label} cap=${cap}：必须 ≤ 上限，实际 ${anchor.length}`)
      assert.ok(anchor.endsWith('…'), `${label} cap=${cap}：截断必须带省略号`)
      assert.ok(body.startsWith(anchor.slice(0, -1)), `${label} cap=${cap}：结果必须是原文前缀`)
      assert.equal(loneSurrogateAt(anchor), -1, `${label} cap=${cap}：不得切出半个代理码元`)
    }
  }

  // 「上限小于 emoji 宽度」的对齐细节：emoji 占 2 码元，「## 」前缀占 3 码元。
  // cap=3 刚好放下「##」+ 省略号；cap=4 放下「## 」；cap=5 仍放不下 emoji+省略号（需 6）。
  assert.equal(anchorOf(emojiTitle, 2), '#…')
  assert.equal(anchorOf(emojiTitle, 3), '##…')
  assert.equal(anchorOf(emojiTitle, 4), '## …')
  assert.equal(anchorOf(emojiTitle, 5), '## …', 'cap=5 装不下「😀…」（需 6）→ 仍只到空格')
  assert.equal(anchorOf(emojiTitle, 6), '## 😀…', 'cap=6 恰好装下 emoji + 省略号')
  assert.equal(anchorOf(cjkTitle, 2), '#…')
  assert.equal(anchorOf(cjkTitle, 3), '##…')
})

/* -------------------------------------------------------------------------- */
/* 6. 会话上限淘汰后 lastCatalogSeq 复位（含 hook 入口）                        */
/* -------------------------------------------------------------------------- */

await check('6 会话淘汰后 lastCatalogSeq 复位：重建 state 为 null/0/0；hook 全量反扫认出旧可见目录不重发；旧目录被遮后只发 update:true 替换', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = makeSkill(dataDir, { slug: 'r10-evict-skill', description: '淘汰目录', body: '## 甲\n一\n' })

  const victim = skillSessionOf('r10-evict-victim', { maxGiven: 2 })
  victim.lastCatalogSeq = 123
  victim.turnCounter = 7
  victim.skills.set('r10-evict-skill', { turn: 1 })

  for (let index = 1; index <= 128; index += 1) skillSessionOf(`r10-evict-${index}`, { maxGiven: 2 })
  assert.equal(skillSessionRegistry.size, 128, '会话表恒 ≤128')
  assert.equal(skillSessionRegistry.has('r10-evict-victim'), false, '最早创建的会话被淘汰')

  // 被淘汰会话重现：新 state，三个会话级字段复位（lastCatalogSeq 是反扫限界，必须回 null）。
  const revived = skillSessionOf('r10-evict-victim', { maxGiven: 2 })
  assert.notEqual(revived, victim, '重现必须拿到新 state')
  assert.equal(revived.lastCatalogSeq, null, 'lastCatalogSeq 复位 null（否则反扫限界卡在旧锚点）')
  assert.equal(revived.turnCounter, 0)
  assert.equal(revived.skills.size, 0)

  // 重新命中后，日志里 5 处有一条仍可见、内容与当前快照同版的目录。hook 必须靠全量反扫
  // 认出它（digest 相同 → 不追加），并把锚点更新到该目录的 seq。
  revived.skills.set('r10-evict-skill', { turn: 1 })
  const catalog = buildCatalogMessage({
    entries: [{ name: 'engram:r10-evict-skill', description: made.description }],
    bodyHashes: [bodyHashOf(made.body)],
    update: false,
  })
  const events = []
  for (let index = 0; index < 12; index += 1) events.push({ type: 'other', seq: index, data: {} })
  events[5] = { type: 'user/message', seq: 5, data: { source: catalog.source } }
  const session = { seq: 10, surface: { nodes: [5] }, eventAt: (index) => events[index] }
  const hook = createSkillCatalogHook({ dataDirOf: () => dataDir, config: {} })

  const run1 = await hook.listener({ agent: { id: 'r10-evict-victim', session } }, async () => ({ kind: 'ok', messages: [] }))
  assert.equal(run1.messages.length, 0, '复位后全量反扫认出可见同版目录 → 不得补发')
  assert.equal(revived.lastCatalogSeq, 5, '锚点更新到可见目录的 seq')

  // 旧目录被遮（日志里还在、surface 里没了）→ 只能发整份替换：update:true + 替换文案。
  session.seq = 11
  session.surface.nodes = []
  const run2 = await hook.listener({ agent: { id: 'r10-evict-victim', session } }, async () => ({ kind: 'ok', messages: [] }))
  assert.equal(run2.messages.length, 1, '目录被遮 → 补发一条')
  const added = run2.messages[0]
  assert.equal(added.source.kind, 'engram-skill-catalog')
  assert.equal(added.source.update, true, '本会话曾发过目录 → 必须是整份替换（update:true）')
  assert.ok(added.content[0].text.includes('已更新，替换'), '替换文案必须写明「已更新，替换」')
  assert.equal(added.content[0].text.includes('这是本会话已命中的经验库技能清单'), false, '不得再发首发文案')
  assert.equal(revived.lastCatalogSeq, 11, '发布后锚点更新到当前 seq')
})

/* -------------------------------------------------------------------------- */
/* 7. skillAnchorsOf：仅井号与超深缩进过滤                                      */
/* -------------------------------------------------------------------------- */

await check('7 skillAnchorsOf：只有井号/空白的标题文本（含 NBSP/全角分隔）被过滤；tab、4/8 空格、空格+tab、全角/NBSP 缩进都不算标题；limit 在过滤后生效', async () => {
  resetSkillSessions()
  const body = [
    '##', '## ', '##   ', '##\t', '##\u00a0', '##\u3000',
    '###', '#### ', '#####  ', '##\u3000标题', '##\u00a0标题',
    '\t## 制表符', '    ## 四空格', '        ## 八空格', '  \t## 空格制表',
    '\u3000\u3000## 全角缩进', '\u00a0\u00a0## NBSP 缩进',
    '## #', '## ##', '## 真一', '## 真二',
    '',
  ].join('\n')

  assert.deepEqual(
    skillAnchorsOf(body, 20),
    ['## #', '## ##', '## 真一', '## 真二'],
    '只认「## + ASCII 空白 + 标题文本」；无标题文本/深缩进一律过滤；只有井号的标题文本按原文保留',
  )

  const anchors = skillAnchorsOf(body, 20)
  for (const title of ['制表符', '四空格', '八空格', '空格制表', '全角缩进', 'NBSP 缩进', '标题']) {
    assert.equal(anchors.some((anchor) => anchor.includes(title)), false, `缩进或非法分隔里的「${title}」不得成为锚点`)
  }

  // 只有井号 / 空白 / 非 ASCII 空白分隔：全不是二级标题。
  assert.deepEqual(
    skillAnchorsOf('##\n## \n##\t\n##\u00a0\n##\u3000\n###\n####\n#####  \n', 10),
    [],
    '无标题文本/无 ASCII 分隔空白的井号行不得成为锚点',
  )

  // limit 在过滤后仍生效：前面 17 行全被过滤，不占名额。
  assert.deepEqual(skillAnchorsOf(body, 2), ['## #', '## ##'], 'limit 必须按真实标题计数，不被伪标题占名额')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
