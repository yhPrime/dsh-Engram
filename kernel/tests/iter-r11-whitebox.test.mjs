/**
 * 迭代 R11 · 白盒（函数与分支级）：单会话技能目录 V2
 *
 * 去重说明：任务单列的 7 个角度与 **R8 / R10 白盒**同族，且 R2~R10 已把它们反复打过
 * （围栏长度矩阵、代理对、digest 重复/顺序、cap=0/1/整串、givenAt×turn、淘汰复位、
 * 仅井号/深缩进）。照抄同一批断言不能为「连续两轮 0 缺陷」提供独立证据，因此本轮每个角度
 * 都换到 R2~R10 **没断言过**的那一侧，逐条见下（判据出处：计划书 §3.1/§3.2/§3.3/§3.4/§3.5/§5）：
 *
 * 1. ① givenAt 的 **falsy 边界 0**：session.seq=0 时首给必须把 givenAt 记成 0（不是 null）、
 *    下一步 visible={0} 必须复用；turn 由会话内计数独立推进（1→2），回执回合号取 turn 不取 0。
 *    R8/R10 用的 givenAt 都是 20/30/40 这类真值。
 * 2. ② catalogDigestOf 的 **JSON 转义与缺省归一**：名字里的真换行 ≠ 字面 `\n`；引号/反斜杠/
 *    tab/NUL 经 buildCatalogMessage → JSON → 读回 digest 不变；缺省字段、null 快照归一同空序列；
 *    多余键不参与；描述里的换行不得伪造条目边界。
 * 3. ③ 目录描述的 **空白归一发生在截断之前**（tab/全角空格/NBSP → 单空格、先归一后截）、
 *    `catalogDescriptionChars` 0/负数为「回落默认 300」不是「空描述」、298/299 个 `a` + emoji
 *    在 cap=300 的两档对齐（经导出路径 catalogSnapshotOf 触达 safeSliceEnd）。
 * 4. ④ 围栏的 **行分隔与缩进边界**：U+2028/U+2029 行分隔下围栏仍成立；tab（及空格+tab）缩进的
 *    围栏行不是围栏；6bt 开栏只被 ≥6 同种收栏（5bt 不够）、收栏行允许尾随 tab。
 * 5. ⑤ clipChars 的 **上限参数类型**：数字字符串照用、小数截断、true 当 1、false/null/
 *    undefined/对象/数组/空串/Infinity/非数字串回落默认 60；恰好等于上限不加省略号。
 * 6. ⑥ 会话淘汰后 lastCatalogSeq=null 的 **边界锚点**：0 是合法锚点并要记回 0；
 *    负数锚点退回全量反扫并自愈到真实位点；可见面按 `event.seq` 判定而不是数组下标。
 * 7. ⑦ skillAnchorsOf 的 **不可见/异常空白前缀**：零宽空格、垂直制表、换页前缀都不算缩进；
 *    标题尾随 tab 被 trim；Resources/脚本 只跳精确名（大小写变体与带后缀保留）；
 *    U+2029 行分隔照切；无 ASCII 分隔的 `##` 不是标题。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由 createSkill 建库。
 * Run: node kernel/tests/iter-r11-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  buildCatalogMessage,
  buildReuseReceipt,
  catalogDigestOf,
  catalogHistoryOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  readSkillBySlug,
  resetSkillSessions,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r11-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r11-skill',
  name: 'R11 白盒技能',
  description: 'R11 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r11'],
  derivedFrom: ['ex_r11'],
  procedure: '- 步骤',
  body: '## 做法\n- 步骤\n',
  ...over,
})

/** 建技能并读回落盘后的正文/描述（与 hook 读到的同一口径）。 */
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

const newSession = (seq, eventAt = () => ({ type: 'other', seq: 0, data: {} })) => ({ seq, eventAt })

/* -------------------------------------------------------------------------- */
/* 1. ① givenAt=0（falsy 边界）与 turn 的独立性                                */
/* -------------------------------------------------------------------------- */

await check('1 skillGiveDecision：session.seq=0 时 givenAt 必须记 0（不是 null）并可复用；turn 由会话内计数独立推进', async () => {
  resetSkillSessions()
  const sessionId = 'r11-givenat-zero'
  const slug = 'r11-zero-skill'
  const body = '## 甲\n正文一\n## 乙\n正文二\n'
  const session = newSession(0)

  // 首给：seq=0（下一条事件序号就是 0）→ givenAt 必须落 0，不能被 falsy 判断丢成 null。
  const first = skillGiveDecision({ sessionId, session, slug, body, visible: new Set() })
  assert.equal(first.state, 'first')
  assert.equal(first.reason, 'first')
  assert.equal(first.entry.givenAt, 0, 'givenAt=0 是合法锚点（Number.isSafeInteger(0)），不得因 falsy 记成 null')
  assert.equal(first.entry.turn, 1, '没有 turn/start → turn 取会话内计数 1（与 givenAt 是两条来源）')
  assert.notEqual(first.entry.turn, first.entry.givenAt, 'turn 与 givenAt 在此天然不同（1 vs 0）')
  assert.equal(first.entry.giveCount, 1)
  assert.equal(first.entry.reuses, 0)
  assert.equal(first.entry.lastReuseAt, null)
  assert.deepEqual(first.entry.anchors, ['## 甲', '## 乙'])

  // 下一条事件提交后：givenAt=0 在可见面 → 必须复用（方向检查 0 <= 1 也要成立）。
  session.seq = 1
  const reuse = skillGiveDecision({ sessionId, session, slug, body, visible: new Set([0]) })
  assert.equal(reuse.state, 'reuse', 'givenAt=0 在可见面 → 复用')
  assert.equal(reuse.reason, 'visible')
  assert.equal(reuse.entry.givenAt, 0, '复用不得把 givenAt 改成当前 seq')
  assert.equal(reuse.entry.turn, 1, '复用不得推进 turn（turnCounter 只在给全文时走）')
  assert.equal(reuse.entry.giveCount, 1)
  assert.equal(reuse.entry.reuses, 1)

  const receipt = buildReuseReceipt({ slug, entry: reuse.entry, skillFile: 'C:/skills/r11/SKILL.md' })
  assert.equal(receipt.reused.turn, 1, '回执回合号取 turn')
  assert.ok(receipt.note.includes('第 1 回合'), `回执文字必须是「第 1 回合」，实际 ${JSON.stringify(receipt.note)}`)
  assert.equal(receipt.note.includes('第 0'), false, '不得把 givenAt=0 当成回合号')
  assert.ok(JSON.stringify(receipt).length <= 400)

  // 旧全文（0）被遮 → 重给：givenAt 追到 2、turn 这时才推进到 2。
  session.seq = 2
  const regive = skillGiveDecision({ sessionId, session, slug, body, visible: new Set() })
  assert.equal(regive.state, 'regive')
  assert.equal(regive.reason, 'shadowed', 'givenAt=0 不在可见面 → shadowed（不能因为 0 是 falsy 就当没锚点）')
  assert.equal(regive.entry.givenAt, 2)
  assert.equal(regive.entry.turn, 2, '重给时 turnCounter 才前进')
  assert.equal(regive.entry.giveCount, 2)
  assert.equal(regive.entry.reuses, 1, '重给不清空复用计数')
})

/* -------------------------------------------------------------------------- */
/* 2. ② catalogDigestOf：JSON 转义与缺省归一                                    */
/* -------------------------------------------------------------------------- */

await check('2 catalogDigestOf：真换行≠字面\\n、控制字符经发布→JSON→读回 digest 不变、缺省/ null 归一同空序列、多余键不参与', async () => {
  const hash = '0123456789abcdef'
  const digestOf = (entries, bodyHashes = [hash]) => catalogDigestOf({ entries, bodyHashes })

  const base = digestOf([{ name: 'engram:甲', description: '描述' }])
  assert.equal(/^[0-9a-f]{64}$/u.test(base), true, 'digest 是 64 位十六进制')

  // JSON.stringify 把真换行转义成 \n 两个字符：必须与「名字里本来就是 \ 和 n」可分。
  assert.notEqual(
    digestOf([{ name: 'engram:a\nb', description: 'c' }]),
    digestOf([{ name: 'engram:a\\nb', description: 'c' }]),
    '名字里的真换行与字面两字符 \\n 必须不同 digest（JSON 转义不得产生歧义）',
  )

  // 引号/反斜杠/tab/NUL 等控制字符：发布 → JSON 落盘 → 读回，内容与 digest 都不能变。
  const weird = [{ name: 'engram:q"\\\t\u0000', description: '描述"\\\n\u0001' }]
  const message = buildCatalogMessage({ entries: weird, bodyHashes: [hash], update: true })
  const persisted = JSON.parse(JSON.stringify(message))
  assert.deepEqual(persisted.source.entries, weird, '引号/反斜杠/控制字符原样落盘（JSON 转义不丢内容）')
  assert.equal(
    digestOf(persisted.source.entries, persisted.source.bodyHashes),
    digestOf(weird),
    '发布/读回 round-trip 后 digest 必须一致（否则每步都误补发）',
  )

  // 缺省字段 / null 快照归一成「空序列」：调用方不会因为少传字段而算出两套空目录 digest。
  assert.equal(catalogDigestOf({}), catalogDigestOf({ entries: [], bodyHashes: [] }), '缺字段归一同空序列')
  assert.equal(catalogDigestOf(null), catalogDigestOf({ entries: [], bodyHashes: [] }), 'null 快照按空序列')
  assert.notEqual(catalogDigestOf({}), base, '空目录与有目录必须可分')

  // 条目只取 [name, description]：多余键不参与 digest（持久化消息多带字段不会每步误补发）。
  assert.equal(
    digestOf([{ name: 'engram:x', description: 'y', extra: 1, bodyHash: 'zzz' }]),
    digestOf([{ name: 'engram:x', description: 'y' }]),
    '只取 [name, description]，多余键不参与 digest',
  )
  assert.notEqual(
    digestOf([{ name: 'engram:x', description: 'a' }]),
    digestOf([{ name: 'engram:x', description: 'b' }]),
    '同名不同描述必变 digest',
  )
  assert.notEqual(
    digestOf([{ name: 'engram:x', description: 'a' }]),
    digestOf([{ name: 'engram:y', description: 'a' }]),
    '同描述不同名必变 digest',
  )

  // 描述里的换行不得伪造条目边界：一条含换行的 entry ≠ 两条真实 entry。
  assert.notEqual(
    digestOf([{ name: 'engram:a', description: 'b\nengram:c' }]),
    digestOf([{ name: 'engram:a', description: 'b' }, { name: 'engram:c', description: '' }]),
    '描述里的换行不得伪造条目边界（canonical 用 JSON.stringify 转义）',
  )
})

/* -------------------------------------------------------------------------- */
/* 3. ③ 目录描述：空白归一先于截断、cap 非法回落、emoji 298/299 对齐            */
/* -------------------------------------------------------------------------- */

await check('3 目录描述：tab/全角空格/NBSP 先归一后截断；cap=0/负数回落 300；298/299 个 a + emoji 在 300 处不切半', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  makeSkill(dataDir, { slug: 'r11-desc-ws', description: 'a\t\tb\u3000\u3000c\u00a0d', body: '## 甲\n正文\n' })
  makeSkill(dataDir, { slug: 'r11-desc-collapse', description: `${'b'.repeat(299)}\t\u3000c`, body: '## 乙\n正文\n' })
  makeSkill(dataDir, { slug: 'r11-desc-exact', description: 'c'.repeat(300), body: '## 丙\n正文\n' })
  makeSkill(dataDir, { slug: 'r11-desc-over', description: 'c'.repeat(301), body: '## 丁\n正文\n' })
  makeSkill(dataDir, { slug: 'r11-desc-emoji298', description: `${'a'.repeat(298)}😀😀`, body: '## 戊\n正文\n' })
  makeSkill(dataDir, { slug: 'r11-desc-emoji299', description: `${'a'.repeat(299)}😀😀`, body: '## 己\n正文\n' })

  const state = skillSessionOf('r11-desc', { maxGiven: 6 })
  for (const slug of ['r11-desc-ws', 'r11-desc-collapse', 'r11-desc-exact', 'r11-desc-over', 'r11-desc-emoji298', 'r11-desc-emoji299']) {
    state.skills.set(slug, { turn: 1 })
  }
  const descOf = (slug, config = {}) => {
    const snapshot = catalogSnapshotOf(state, dataDir, { catalogMaxSkills: 6, ...config })
    const entry = snapshot.entries.find((item) => item.name === `engram:${slug}`)
    assert.ok(entry, `前置：快照里必须有 ${slug}`)
    return entry.description
  }

  // 空白归一：\s+ → 单空格（tab、全角空格、NBSP 都是 \s）。
  assert.equal(descOf('r11-desc-ws'), 'a b c d', 'tab/全角空格/NBSP 全部折叠成单个空格')
  // 归一发生在截断之前：3 个空白折叠成 1 个之后仍是 301 字 → 299 字 + 省略号。
  assert.equal(descOf('r11-desc-collapse'), `${'b'.repeat(299)}…`, '先归一再截断（不是先截再归一）')
  assert.equal(descOf('r11-desc-collapse').length, 300)

  // cap 边界：整串恰好 300 不加省略号；301 → 299 + 省略号。
  assert.equal(descOf('r11-desc-exact'), 'c'.repeat(300), '整串恰好等于 cap 不加省略号')
  assert.equal(descOf('r11-desc-over'), `${'c'.repeat(299)}…`)
  assert.equal(descOf('r11-desc-over').length, 300)
  // 0/负数不是「空描述」：回落默认 300。
  assert.equal(descOf('r11-desc-over', { catalogDescriptionChars: 0 }), descOf('r11-desc-over'), 'cap=0 回落默认 300')
  assert.equal(descOf('r11-desc-over', { catalogDescriptionChars: -5 }), descOf('r11-desc-over'), 'cap 负数回落默认 300')

  // 298 个 a + 两个 emoji：切点落在第 299 个码元（高代理）前 → 退到 298 个 a + 省略号 = 299 字。
  const emoji298 = descOf('r11-desc-emoji298')
  assert.equal(emoji298, `${'a'.repeat(298)}…`, 'cap=300：298a + emoji 边界 → 298a + …（切点落在代理对中间要退一位）')
  assert.equal(emoji298.length, 299)
  // 299 个 a + 两个 emoji：切点正好落在干净 a 边界 → 299 个 a + 省略号 = 300 字。
  const emoji299 = descOf('r11-desc-emoji299')
  assert.equal(emoji299, `${'a'.repeat(299)}…`, 'cap=300：299a + emoji → 299a + …（边界干净，不白退）')
  assert.equal(emoji299.length, 300)
  for (const [label, desc] of [['298a', emoji298], ['299a', emoji299], ['over', descOf('r11-desc-over')]]) {
    assert.equal(loneSurrogateAt(desc), -1, `${label}：截断不得切出孤立代理码元`)
    assert.ok(desc.length <= 300, `${label}：不得突破 cap，实际 ${desc.length}`)
    assert.equal(desc.endsWith('…'), true, `${label}：截断必须带省略号`)
  }
})

/* -------------------------------------------------------------------------- */
/* 4. ④ 围栏：U+2028/U+2029 行分隔、tab 缩进、6bt 收栏规则                      */
/* -------------------------------------------------------------------------- */

await check('4 围栏：U+2028/U+2029 行分隔仍生效、tab/空格+tab 缩进不是围栏、6bt 只被 ≥6 同种收、收栏尾 tab 合法', async () => {
  const U2028 = '\u2028'
  const U2029 = '\u2029'
  assert.deepEqual(
    skillAnchorsOf(['## 甲', '````', '## 内', '````', '## 乙'].join(U2028), 10),
    ['## 甲', '## 乙'],
    'U+2028 行分隔下 4bt 围栏内的伪标题仍隐藏',
  )
  assert.deepEqual(
    skillAnchorsOf(['## 甲', '````', '## 内', '````', '## 乙'].join(U2029), 10),
    ['## 甲', '## 乙'],
    'U+2029 行分隔下 4bt 围栏同样成立',
  )

  const fence = (lines) => skillAnchorsOf(lines.join('\n'), 10)
  // 围栏行只允许 ≤3 个空格缩进；tab（或空格+tab）是缩进代码块/普通行，不吞后文标题。
  assert.deepEqual(fence(['## 甲', '\t````', '## 乙']), ['## 甲', '## 乙'], 'tab 缩进的 ```` 不是围栏')
  assert.deepEqual(fence(['## 甲', ' \t````', '## 乙']), ['## 甲', '## 乙'], '空格+tab 缩进也不是围栏')
  assert.deepEqual(fence(['## 甲', '\t~~~', '## 乙']), ['## 甲', '## 乙'], 'tab 缩进的 ~~~ 不是围栏')

  // 6bt 开栏：只有 ≥6 个同种标记才收栏；5bt 不够长，围栏里的伪标题继续隐藏。
  assert.deepEqual(
    fence(['## 甲', '``````', '## 内', '`````', '## 仍内', '``````', '## 乙']),
    ['## 甲', '## 乙'],
    '6bt 开栏：5bt 不收栏（「仍内」仍隐藏），6bt 才收栏',
  )
  // 收栏行允许尾随空白（含 tab）。
  assert.deepEqual(
    fence(['## 甲', '~~~~', '## 内', '~~~~\t', '## 乙']),
    ['## 甲', '## 乙'],
    '收栏行允许尾随 tab（收栏判定用 [ \\t]*$）',
  )
})

/* -------------------------------------------------------------------------- */
/* 5. ⑤ clipChars：上限参数类型与恰好等于上限                                  */
/* -------------------------------------------------------------------------- */

await check('5 clipChars 上限类型：数字串照用、小数截断、true 当 1、其余非法值回落 60；恰好等于上限不加省略号', async () => {
  const emojiTitle = `## ${'😀'.repeat(10)}` // 「## 」3 码元 + 20 码元 emoji = 23
  const anchorOf = (body, cap) => skillAnchorsOf(body, 1, { maxChars: cap })[0]

  assert.equal(anchorOf(emojiTitle, '6'), '## 😀…', '数字字符串 "6" 按 6 用（positiveInt 走 Number）')
  assert.equal(anchorOf(emojiTitle, 6.9), '## 😀…', '小数 Math.trunc 成 6')
  assert.equal(anchorOf(emojiTitle, true), '#…', 'true → 1：同 R5 记录的「建议上限」偏差，只钉不切半、不空串')
  assert.equal(loneSurrogateAt(anchorOf(emojiTitle, true)), -1)

  for (const [label, cap] of [
    ['false', false],
    ['null', null],
    ['undefined', undefined],
    ['对象', {}],
    ['数组', []],
    ['空串', ''],
    ['Infinity', Infinity],
    ['非数字串', 'abc'],
  ]) {
    const anchor = anchorOf(emojiTitle, cap)
    assert.equal(anchor, emojiTitle, `${label} 必须回落默认 60（23 字标题原样返回，不截断）`)
    assert.equal(anchor.endsWith('…'), false, `${label} 回落默认上限时不得加省略号`)
  }

  const exact = '## 甲乙丙'
  assert.equal(anchorOf(exact, 6), '## 甲乙丙', '标题长度恰好等于上限 → 原样，不加省略号')
  assert.equal(anchorOf(exact, 5), '## 甲…', '少 1 个 → 前缀 + 省略号，总长仍 ≤ 上限')
  assert.equal(anchorOf(exact, 5).length, 5)
})

/* -------------------------------------------------------------------------- */
/* 6. ⑥ 淘汰后 lastCatalogSeq 复位；0/负数/未来锚点；可见面按 event.seq          */
/* -------------------------------------------------------------------------- */

await check('6 淘汰后 lastCatalogSeq 复位：0 是合法锚点、负数/未来锚点退回全量反扫并自愈、可见面按 event.seq 而非下标', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = makeSkill(dataDir, { slug: 'r11-anchor-skill', description: '锚点技能', body: '## 甲\n一\n' })

  const victim = skillSessionOf('r11-anchor-victim', { maxGiven: 2 })
  victim.lastCatalogSeq = 123
  victim.turnCounter = 7
  victim.skills.set(made.slug, { turn: 1 })

  for (let index = 1; index <= 128; index += 1) skillSessionOf(`r11-anchor-${index}`, { maxGiven: 2 })
  assert.equal(skillSessionRegistry.size, 128, '会话表恒 ≤128')
  assert.equal(skillSessionRegistry.has('r11-anchor-victim'), false, '最早创建的会话被淘汰')

  const revived = skillSessionOf('r11-anchor-victim', { maxGiven: 2 })
  assert.notEqual(revived, victim, '重现必须拿到新 state')
  assert.equal(revived.lastCatalogSeq, null, 'lastCatalogSeq 复位 null（反扫限界不得卡在旧锚点）')
  assert.equal(revived.turnCounter, 0)
  assert.equal(revived.skills.size, 0)

  // 重建后重新命中：日志里一条与本会话快照同版、且 event.seq=0 的目录仍在可见面。
  revived.skills.set(made.slug, { turn: 1 })
  const snapshot = catalogSnapshotOf(revived, dataDir, {})
  assert.equal(snapshot.entries.length, 1)
  const catalog = buildCatalogMessage({ entries: snapshot.entries, bodyHashes: snapshot.bodyHashes, update: true })
  const events = []
  for (let index = 0; index < 5; index += 1) events.push({ type: 'other', seq: index, data: {} })
  events[0] = { type: 'user/message', seq: 0, data: { source: catalog.source } }
  const session = { seq: 3, surface: { nodes: [0] }, eventAt: (index) => events[index] }
  const hook = createSkillCatalogHook({ dataDirOf: () => dataDir, config: {} })

  const run1 = await hook.listener({ agent: { id: 'r11-anchor-victim', session } }, async () => ({ messages: [] }))
  assert.equal(run1.messages.length, 0, '复位后全量反扫必须认出可见的同版目录（不重复发布）')
  assert.equal(revived.lastCatalogSeq, 0, 'lastCatalogSeq 可以是 0：不得因 falsy 丢成 null/不记录')

  // 锚点被伪造成负数：不可用 → 退回全量反扫；找到后自愈回真实发布位点 0。
  revived.lastCatalogSeq = -1
  const run2 = await hook.listener({ agent: { id: 'r11-anchor-victim', session } }, async () => ({ messages: [] }))
  assert.equal(run2.messages.length, 0, '负数锚点不得导致误判「没发过」→ 重复首发目录')
  assert.equal(revived.lastCatalogSeq, 0, '负数锚点被自愈回真实发布位点 0')

  // event.seq 与数组下标分离：可见面判定必须用 event.seq。
  const events2 = []
  for (let index = 0; index < 5; index += 1) events2.push({ type: 'other', seq: index, data: {} })
  events2[0] = { type: 'user/message', seq: 42, data: { source: catalog.source } }
  const bySeq = catalogHistoryOf({ seq: 2, surface: { nodes: [42] }, eventAt: (index) => events2[index] }, null)
  assert.equal(bySeq.visibleSeq, 42, 'surface 含 event.seq=42 → 可见（按 event.seq，不是数组下标 0）')
  assert.equal(bySeq.publishedSeq, 42)
  assert.equal(bySeq.visibleDigest, catalogDigestOf(snapshot), '读回 digest 与当前快照一致')
  const byIndex = catalogHistoryOf({ seq: 2, surface: { nodes: [0] }, eventAt: (index) => events2[index] }, null)
  assert.equal(byIndex.visibleSeq, null, 'surface 只含下标 0、不含 event.seq 42 → 不算可见')
  assert.equal(byIndex.publishedSeq, 42, 'publishedSeq 也是 event.seq')

  // 锚点倒流（99 > seq-1=1）：不可用 → 全量反扫仍能找到目录。
  const future = catalogHistoryOf({ seq: 2, surface: { nodes: [42] }, eventAt: (index) => events2[index] }, { lastCatalogSeq: 99 })
  assert.equal(future.visibleSeq, 42, '未来锚点退回全量反扫（不得得到空窗口）')
  assert.equal(future.publishedSeq, 42)
  // 锚点 0 是合法限界：窗口 0..64 覆盖下标 0。
  const zero = catalogHistoryOf({ seq: 2, surface: { nodes: [42] }, eventAt: (index) => events2[index] }, { lastCatalogSeq: 0 })
  assert.equal(zero.visibleSeq, 42, '锚点 0 的限界窗口必须覆盖下标 0')
  assert.equal(zero.publishedSeq, 42)

  // hook 侧：锚点 0 时按 event.seq=42 认可见、不补发，并把锚点更新到 42。
  const run3 = await hook.listener(
    { agent: { id: 'r11-anchor-victim', session: { seq: 2, surface: { nodes: [42] }, eventAt: (index) => events2[index] } } },
    async () => ({ messages: [] }),
  )
  assert.equal(run3.messages.length, 0, '锚点 0 + event.seq=42 可见 → 不得补发')
  assert.equal(revived.lastCatalogSeq, 42, '发布位点按 event.seq（42）记录，不按下标 0')
})

/* -------------------------------------------------------------------------- */
/* 7. ⑦ skillAnchorsOf：不可见/异常空白前缀、尾随 tab、精确跳过表、U+2029      */
/* -------------------------------------------------------------------------- */

await check('7 skillAnchorsOf：零宽/垂直制表/换页前缀不算缩进、尾随 tab 被 trim、Resources/脚本只跳精确名、U+2029 照切', async () => {
  const U2029 = '\u2029'
  assert.deepEqual(skillAnchorsOf(`## 甲${U2029}## 乙`, 10), ['## 甲', '## 乙'], 'U+2029 行分隔下标题照切')

  assert.deepEqual(skillAnchorsOf('## 甲\t\n## 乙', 10), ['## 甲', '## 乙'], '标题尾随 tab 被 trim 成单空格前缀')

  // 不可见/异常空白前缀：都不是「≤3 空格缩进」，只有第 0 列的 ## 才是标题。
  assert.deepEqual(
    skillAnchorsOf('\u200b## 零宽\n\u000b## 垂直制表\n\f## 换页\n## 真', 10),
    ['## 真'],
    '零宽空格/垂直制表/换页前缀都不算合法缩进，只有第 0 列的 ## 才是标题',
  )

  // 无 ASCII 分隔空白的 ## 不是标题；零宽空格作为「标题文本」按原文保留（见报告 §3 观察，不计缺陷）。
  assert.deepEqual(
    skillAnchorsOf('##\u200b\n##\u200b \n## \u200b', 10),
    ['## \u200b'],
    '只有「## + ASCII 空白」才成立；零宽字符本身是标题文本，按原文保留',
  )

  // 跳过表只跳精确的 Resources/脚本；大小写变体与带后缀的标题都要保留。
  assert.deepEqual(
    skillAnchorsOf('## resources\n## Resources\n## 脚本\n## Resources 附录', 10),
    ['## resources', '## Resources 附录'],
    '跳过表不是大小写/前缀匹配：Resources、脚本 被跳，resources、Resources 附录 保留',
  )

  // 只有井号的标题文本（含零宽/井号组合）按原文保留，不占跳过表。
  assert.deepEqual(skillAnchorsOf('## #\u200b\n## ##', 10), ['## #\u200b', '## ##'])
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
