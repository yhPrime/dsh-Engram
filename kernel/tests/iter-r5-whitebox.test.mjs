/**
 * 迭代 R5 · 白盒（函数与分支级）：单会话技能目录 V2（P0/P1）
 *
 * 本轮 7 条，全部是「既有 iter-whitebox 16 条与 R2/R3/R4 白盒之外」的新判据点：
 * 1. skillAnchorsOf：缩进代码块不冒充标题、闭合井号保留原文、重复标题按次序、
 *    中英混排逐字符保真、limit / maxChars 非法值回落；
 * 2. bodyHashOf：EOL / 尾随空格 / BOM / 同长异字 / NFC-NFD 共 13 个变体两两不同，
 *    逐条等于「sha256(正文 UTF-8) 前 16 位」，且任一变体在会话里必须重给全文（方向安全）；
 * 3. catalogDigestOf：3 条目 6 种排列两两不同、bodyHashes 与 entries 位置绑定、
 *    重复条目计数敏感、目录消息发布→读回闭环 digest 相等；
 * 4. maxGiven 参数矩阵（0 / 负数 / NaN / Infinity 回落 5、1.9→1、'2'→2）与
 *    maxGiven=1 时「同 slug 重给不自淘汰、异 slug 淘汰、被淘汰者回 first」；
 * 5. 会话表 128：FIFO 淘汰、被淘汰 state 对象离表且未被改写、重建为**新**空桶、
 *    优先级重置、400 会话长跑峰值不越界；
 * 6. buildReuseReceipt：在 slug 长度压力族上逐档记录「首次触发」序号，
 *    验证收紧阶梯与 §3.4/实现注释的先后完全一致（阶梯是前缀序），且每条 ≤400；
 * 7. clipChars（经 skillAnchorsOf / buildReuseReceipt 触达）：cap 2~16 × 6 种对齐
 *    全都不切半个代理对，且不需要截断时不得加省略号。
 *
 * 判据来源：计划书 §3.1（方向安全）/ §3.4（锚点=正文二级标题原文、回执≤400 字）/
 * §3.6（bodyHash）/ §3.3（digest 触发补发）/ §8（注册表上限与清理）。
 * Run: node kernel/tests/iter-r5-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  buildCatalogMessage,
  buildReuseReceipt,
  catalogDigestOf,
  catalogHistoryOf,
  resetSkillSessions,
  skillAnchorsOf,
  skillCatalogUsageOf,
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

/** 代理对切半检测（高代理后不跟低代理，或低代理前没有高代理）。 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const sizeOf = (value) => JSON.stringify(value).length

/** 连续事件的假会话：0..seq-1 每条都有事件（真实日志连续，反扫遇空洞会 break）。 */
function fakeSession(seq = 10, nodes = []) {
  const events = []
  for (let index = 0; index < seq; index += 1) events.push({ type: 'assistant/message', seq: index, data: {} })
  return {
    events,
    seq,
    surface: { nodes: [...nodes] },
    eventAt(index) {
      return events[index]
    },
  }
}

const give = (options) => skillGiveDecision(options)

/* -------------------------------------------------------------------------- */
/* 1. 锚点抽取：缩进代码块 / 闭合井号 / 重复标题 / 中英混排 / 非法参数            */
/* -------------------------------------------------------------------------- */

await check('1 skillAnchorsOf：缩进代码块与围栏里的 ## 不冒充标题、闭合井号按原文保留、重复标题按次序、中英混排逐字符保真、limit 与 maxChars 非法值回落', async () => {
  resetSkillSessions()
  const mixed = '## 中英混排 Mixed (v2)·测试 —— 全角：！？😀'
  const body = [
    '# 何时用',
    '',
    '    ## 四空格缩进代码块里的伪标题',
    '',
    '## 做法',
    '- 一',
    '',
    '```js',
    '## 围栏里的伪标题',
    '```',
    '',
    '## 做法',
    '- 重复节（同名标题）',
    '',
    '## 做法 ##',
    '- 闭合井号',
    '',
    '## Resources',
    '## 脚本',
    '',
    mixed,
    '- 四',
    '',
  ].join('\n')

  // 拉满上限取全量：缩进代码块 / 围栏两条伪标题不得占锚点；Resources/脚本 仍跳过。
  assert.deepEqual(
    skillAnchorsOf(body, 9),
    ['## 做法', '## 做法', '## 做法 ##', mixed],
    '只认真正的二级标题行；重复标题按出现次序全保留；闭合井号按原文保留',
  )
  assert.equal(skillAnchorsOf(body, 9)[3], mixed, '中英混排 + 全角标点 + emoji 必须逐字符保真')
  assert.ok(body.includes(mixed), '锚点必须是正文里真实存在的标题行（原文）')

  // 默认上限 3：第 3 条是 `## 做法 ##`，第四条混排标题不进来。
  assert.deepEqual(skillAnchorsOf(body), ['## 做法', '## 做法', '## 做法 ##'])

  // limit 非法值回退默认 3；字符串数字按数字用。
  const five = '## a\n## b\n## c\n## d\n## e\n'
  for (const bad of [0, -1, NaN, 'x', null, undefined]) {
    assert.equal(skillAnchorsOf(five, bad).length, 3, `limit=${String(bad)} 必须回落默认 3`)
  }
  assert.deepEqual(skillAnchorsOf(five, '2'), ['## a', '## b'], "limit='2' 按 2 处理")

  // maxChars 非法值回退 60（建议上限），不是 0/负数。
  const longTitle = `## ${'甲'.repeat(200)}`
  for (const bad of [0, -5, NaN, 'abc']) {
    const anchors = skillAnchorsOf(longTitle, 1, { maxChars: bad })
    assert.equal(anchors.length, 1)
    assert.equal(anchors[0].length, 60, `maxChars=${String(bad)} 必须回落 60，实际 ${anchors[0].length}`)
    assert.ok(anchors[0].endsWith('…'))
  }
})

/* -------------------------------------------------------------------------- */
/* 2. 正文指纹：bodyHashOf 的敏感度矩阵与三态后果                                 */
/* -------------------------------------------------------------------------- */

await check('2 bodyHashOf：13 个变体两两不同且逐条等于 sha256 前 16 位；正文一变会话必须 regive/body-changed；同正文换 slug 不变哈希', async () => {
  resetSkillSessions()
  const base = '行一\n行二'
  const variants = {
    lf: base,
    crlf: '行一\r\n行二',
    cr: '行一\r行二',
    trailingSpace: `${base} `,
    trailingNewline: `${base}\n`,
    bomStart: `\uFEFF${base}`,
    bomEnd: `${base}\uFEFF`,
    tab: '行一\t行二',
    ideographicSpace: '行一\u3000行二',
    cjkA: '甲乙丙',
    cjkB: '甲乙丁',
    nfc: 'café',
    nfd: 'cafe\u0301',
  }
  const hashes = new Map()
  for (const [name, body] of Object.entries(variants)) {
    const digest = bodyHashOf(body)
    assert.match(digest, /^[0-9a-f]{16}$/u, `${name}：必须是 16 位小写十六进制`)
    assert.equal(
      digest,
      createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 16),
      `${name}：必须是 sha256(正文 UTF-8) 前 16 位（不得有任何归一化）`,
    )
    hashes.set(name, digest)
  }
  const distinct = new Set(hashes.values())
  assert.equal(distinct.size, Object.keys(variants).length, '13 个变体必须两两不同（CRLF/LF、尾随空格、BOM、同长异字、NFC/NFD 都是正文变化）')
  assert.notEqual(variants.nfc.length, variants.nfd.length, '前置条件：NFC/NFD 码元长度不同（不同哈希说明不做 Unicode 归一）')

  // 三态后果：同一会话先给 LF 全文，再给任一「内容变了」的变体 → regive/body-changed（方向安全，宁可重给一次全文）。
  const session = fakeSession(10, [10])
  const visible = new Set([10])
  const giveBody = (body) => give({ sessionId: 'r5-hash', session, slug: 'r5-hash-skill', body, visible })
  assert.equal(giveBody(variants.lf).state, 'first')
  assert.equal(giveBody(variants.lf).state, 'reuse', '同正文再命中原样复用（对照，证明敏感度来自内容）')
  for (const name of ['crlf', 'trailingSpace', 'bomStart', 'nfd']) {
    const decided = giveBody(variants[name])
    assert.equal(decided.state, 'regive', `${name} 变化必须重给全文`)
    assert.equal(decided.reason, 'body-changed', `${name} 变化的原因必须是 body-changed`)
  }

  // 只对正文敏感：正文相同、slug/name 不同 → 同一 bodyHash（目录 bodyHashes 只反映正文）。
  const shared = '同一份正文\n'
  assert.equal(bodyHashOf(shared), bodyHashOf(shared), '同正文稳定')
  const otherSlug = give({ sessionId: 'r5-hash', session, slug: 'r5-hash-skill-2', name: '另一个名字', body: shared, visible })
  assert.equal(otherSlug.state, 'first')
  assert.equal(otherSlug.bodyHash, bodyHashOf(shared), 'bodyHash 只由正文决定，与 slug/name 无关')

  // 已知边界（不判缺陷）：正文只来自 UTF-8 读文件，永不出现孤立代理；
  // UTF-8 编码会把孤立代理都替换成 U+FFFD，所以两个不同的孤立代理会撞同一个哈希。
  assert.equal(bodyHashOf('\uD800'), bodyHashOf('\uD801'), '记录：孤立代理在 UTF-8 编码时都变成 U+FFFD（生产不可达）')
})

/* -------------------------------------------------------------------------- */
/* 3. 目录指纹：catalogDigestOf 的顺序敏感与发布-读回闭环                         */
/* -------------------------------------------------------------------------- */

await check("3 catalogDigestOf：3 条目 6 种排列两两不同、bodyHashes 与 entries 位置绑定、重复计数敏感、目录消息读回后 digest 与快照一致", async () => {
  resetSkillSessions()
  const entries = [
    { name: 'engram:aaa', description: '描述 A' },
    { name: 'engram:bbb', description: '描述 B' },
    { name: 'engram:ccc', description: '描述 C' },
  ]
  const bodyHashes = ['1111111111111111', '2222222222222222', '3333333333333333']
  const permutations = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ]
  const digests = permutations.map((order) => catalogDigestOf({
    entries: order.map((index) => entries[index]),
    bodyHashes: order.map((index) => bodyHashes[index]),
  }))
  assert.equal(new Set(digests).size, 6, '3 条目的 6 种排列必须两两不同 digest（重排=顺序变化，必须触发补发）')

  // 位置绑定：entries 换序但 bodyHashes 不跟着换 → 与「一一对齐换序」不同 digest。
  const flipped = catalogDigestOf({ entries: [entries[1], entries[0], entries[2]], bodyHashes })
  assert.notEqual(flipped, digests[0], 'entries 换序而 bodyHashes 不动，必须与对齐换序区分开')
  const hashSwapped = catalogDigestOf({ entries, bodyHashes: [bodyHashes[1], bodyHashes[0], bodyHashes[2]] })
  assert.notEqual(hashSwapped, digests[0], '仅 bodyHashes 换序也必须变 digest（正文与条目位置绑定）')

  // 重复条目：条数与重复次数都参与 digest。
  const single = catalogDigestOf({ entries: [entries[0]], bodyHashes: [bodyHashes[0]] })
  const doubled = catalogDigestOf({ entries: [entries[0], entries[0]], bodyHashes: [bodyHashes[0], bodyHashes[0]] })
  assert.notEqual(doubled, single, '同一条目出现两次与一次必须区分（不得当集合去重）')
  const tripled = catalogDigestOf({ entries: [entries[0], entries[1], entries[1]], bodyHashes: [bodyHashes[0], bodyHashes[1], bodyHashes[1]] })
  const twice = catalogDigestOf({ entries: [entries[0], entries[1]], bodyHashes: [bodyHashes[0], bodyHashes[1]] })
  assert.notEqual(tripled, twice, '重复次数变化必须变 digest')

  // 发布-读回闭环：手搓目录消息 → 反扫读回 → digest 必须等于发布时的快照 digest。
  const message = buildCatalogMessage({ entries, bodyHashes })
  assert.equal(message.source.kind, SESSION_CATALOG_KIND)
  assert.equal(message.source.form, 'catalog')
  const session = fakeSession(6, [2])
  session.events[2] = { type: 'user/message', seq: 2, data: { source: message.source } }
  const history = catalogHistoryOf(session, null)
  assert.equal(history.available, true)
  assert.equal(history.published, true)
  assert.equal(history.visibleSeq, 2)
  assert.deepEqual(history.entries, entries, '读回的条目必须与发布时同序同内容')
  assert.deepEqual(history.bodyHashes, bodyHashes, '读回的 bodyHashes 必须与发布时同序')
  assert.equal(history.visibleDigest, catalogDigestOf({ entries, bodyHashes }), '读回 digest 必须等于快照 digest（否则每步误判变更、整份重发）')

  // update 是发布标记，不进 digest：替换版目录读回同一 digest。
  const replacement = buildCatalogMessage({ entries, bodyHashes, update: true })
  session.events[3] = { type: 'user/message', seq: 3, data: { source: replacement.source } }
  session.surface.nodes = [3]
  const replacementHistory = catalogHistoryOf(session, null)
  assert.equal(replacementHistory.visibleSeq, 3, '前置条件：反扫命中最新的可见目录（替换版）')
  assert.equal(replacementHistory.visibleDigest, history.visibleDigest, 'update 标记不得改变 digest')
})

/* -------------------------------------------------------------------------- */
/* 4. maxGiven 参数矩阵与 maxGiven=1 的淘汰分支                                  */
/* -------------------------------------------------------------------------- */

await check('4 maxGiven：0/-3/NaN/Infinity 回落 5、1.9→1、"2"→2；maxGiven=1 时同 slug 重给不自淘汰、异 slug 淘汰后旧技能回 first', async () => {
  resetSkillSessions()
  const session = fakeSession(10, [10])
  const visible = new Set([10])
  const slugs = ['r5-mg-a', 'r5-mg-b', 'r5-mg-c', 'r5-mg-d', 'r5-mg-e', 'r5-mg-f']
  const feed = (sessionId, count, maxGiven, body = '## 做法\n- 一\n') => {
    for (let index = 0; index < count; index += 1) {
      give({ sessionId, session, slug: slugs[index], body, visible, maxGiven })
    }
    return skillSessionOf(sessionId, { maxGiven })
  }

  for (const fallback of [0, -3, NaN, Infinity]) {
    const sessionId = `r5-mg-fallback-${String(fallback)}`
    const state = feed(sessionId, 6, fallback)
    assert.equal(state.maxGiven, 5, `maxGiven=${String(fallback)} 必须回落默认 5`)
    assert.equal(state.skills.size, 5, `maxGiven=${String(fallback)} 时注册表保留 5 条`)
    assert.deepEqual([...state.skills.keys()], slugs.slice(1), `maxGiven=${String(fallback)} 淘汰最早进入的 a`)
  }
  const decimal = feed('r5-mg-1.9', 3, 1.9)
  assert.equal(decimal.maxGiven, 1, '1.9 必须截断为 1')
  assert.equal(decimal.skills.size, 1)
  const stringy = feed('r5-mg-str', 3, '2')
  assert.equal(stringy.maxGiven, 2, "字符串 '2' 必须按 2 处理")
  assert.equal(stringy.skills.size, 2)

  // maxGiven=1 的写入分支：同 slug 正文变化 → regive，不淘汰自己，giveCount 累加、锚点换成新正文的。
  const oneSession = fakeSession(10, [10])
  const oneGive = (slug, body) => give({ sessionId: 'r5-mg-one', session: oneSession, slug, body, visible, maxGiven: 1 })
  assert.equal(oneGive('r5-mg-solo', '## 做法\n- 旧\n').state, 'first')
  const regiven = oneGive('r5-mg-solo', '## 新章节\n- 新正文\n')
  assert.equal(regiven.state, 'regive')
  assert.equal(regiven.reason, 'body-changed')
  assert.equal(regiven.entry.giveCount, 2, '同 slug 重给累加 giveCount')
  assert.deepEqual(regiven.anchors, ['## 新章节'], '重给后锚点来自新正文')
  const soloState = skillSessionOf('r5-mg-one', { maxGiven: 1 })
  assert.equal(soloState.skills.size, 1, '重给不得把自己淘汰掉')
  assert.deepEqual([...soloState.skills.keys()], ['r5-mg-solo'])
  assert.equal(soloState.maxGiven, 1)

  // 异 slug 进来必须淘汰旧条；旧条再取按首给（方向安全）。
  assert.equal(oneGive('r5-mg-intruder', '## 做法\n- 一\n').state, 'first')
  const afterIntruder = skillSessionOf('r5-mg-one', { maxGiven: 1 })
  assert.equal(afterIntruder.skills.size, 1)
  assert.deepEqual([...afterIntruder.skills.keys()], ['r5-mg-intruder'])
  assert.equal(oneGive('r5-mg-solo', '## 做法\n- 旧\n').state, 'first', '被淘汰的技能再取按首给')
})

/* -------------------------------------------------------------------------- */
/* 5. 会话表 128：FIFO 淘汰、对象离表、重建新桶、优先级重置、长跑不越界          */
/* -------------------------------------------------------------------------- */

await check('5 会话表 128：FIFO 淘汰且被淘汰 state 对象离表未被改写、重建得到**新**空桶、被淘汰会话重新访问后排队尾、400 会话长跑峰值恰 128', async () => {
  resetSkillSessions()
  const session = fakeSession(10, [10])
  const visible = new Set([10])

  // 先给 s0 塞 2 条，拿到它的 state 对象引用（之后用来验「离表 + 未被改写」）。
  const held = skillSessionOf('r5-cap-0', { maxGiven: 5 })
  give({ sessionId: 'r5-cap-0', session, slug: 'r5-cap-skill-a', body: '## 甲\n', visible })
  give({ sessionId: 'r5-cap-0', session, slug: 'r5-cap-skill-b', body: '## 乙\n', visible })
  assert.equal(held.skills.size, 2, '前置条件：s0 有 2 条')
  for (let index = 1; index < 128; index += 1) skillSessionOf(`r5-cap-${index}`, { maxGiven: 5 })
  assert.equal(skillSessionRegistry.size, 128, '128 个会话恰好不淘汰')
  assert.equal(skillSessionRegistry.keys().next().value, 'r5-cap-0', '前置条件：s0 是最早创建的')

  skillSessionOf('r5-cap-128', { maxGiven: 5 })
  assert.equal(skillSessionRegistry.size, 128, '第 129 个会话进来后总量仍为 128')
  assert.equal(skillSessionRegistry.has('r5-cap-0'), false, '第 129 个会话淘汰最早创建的 s0')
  assert.equal(skillSessionRegistry.keys().next().value, 'r5-cap-1', '淘汰后最早的是 s1')
  // 对象离表：表里 128 个 state 都不是被淘汰的那个对象，且对象本身没被清空/复用。
  const states = [...skillSessionRegistry.values()]
  assert.equal(new Set(states).size, 128, '表里必须存 128 个互不相同的 state 对象')
  assert.equal(states.includes(held), false, '被淘汰的 state 对象必须真的离表（不留引用 → 可回收）')
  assert.equal(held.skills.size, 2, '淘汰只是移出注册表，不得改写被淘汰对象里的条目')

  // 重建得到新对象、新空桶；插入位置在队尾 → 下一次淘汰轮到 s1。
  const rebuilt = skillSessionOf('r5-cap-0', { maxGiven: 5 })
  assert.notEqual(rebuilt, held, '被淘汰会话再访问必须重建 state 对象（不得复用旧对象）')
  assert.equal(rebuilt.skills.size, 0, '重建是空桶（方向安全：宁可重给全文）')
  assert.equal(rebuilt.turnCounter, 0)
  assert.equal(rebuilt.lastCatalogSeq, null)
  assert.equal(skillSessionRegistry.size, 128, '重建后会再淘汰一个，总量仍是 128')
  assert.equal(skillSessionRegistry.has('r5-cap-1'), false, '重新访问的会话排在队尾，淘汰的是队首 s1')

  // 长跑：400 个会话、每个都命中 2 个技能（maxGiven=3），峰值与总量都不得越界。
  resetSkillSessions()
  let peak = 0
  for (let index = 0; index < 400; index += 1) {
    const sessionId = `r5-run-${index}`
    skillCatalogUsageOf(sessionId, { catalogMaxSkills: 3 })
    give({ sessionId, session, slug: `r5-run-skill-${index}-a`, body: '## 甲\n', visible, maxGiven: 3 })
    give({ sessionId, session, slug: `r5-run-skill-${index}-b`, body: '## 乙\n', visible, maxGiven: 3 })
    peak = Math.max(peak, skillSessionRegistry.size)
  }
  assert.equal(peak, 128, `长跑期间注册表峰值必须恰为 128，实际 ${peak}`)
  assert.equal(skillSessionRegistry.size, 128, '长跑结束后总量仍为 128')
  const keys = [...skillSessionRegistry.keys()]
  assert.deepEqual(keys, Array.from({ length: 128 }, (_, offset) => `r5-run-${272 + offset}`), '只保留最后 128 个会话且按创建序')
  let totalSkills = 0
  for (const state of skillSessionRegistry.values()) {
    assert.equal(state.maxGiven, 3, '每次访问都会同步配置里的 maxGiven')
    assert.ok(state.skills.size <= 3, `单会话条目数不得超过 maxGiven，实际 ${state.skills.size}`)
    totalSkills += state.skills.size
  }
  assert.ok(totalSkills <= 128 * 3, `长跑后总条目数必须受 128×maxGiven 约束，实际 ${totalSkills}`)
})

/* -------------------------------------------------------------------------- */
/* 6. 复用回执收紧阶梯：压力族上逐档「首次触发」序号必须与阶梯同序               */
/* -------------------------------------------------------------------------- */

await check('6 buildReuseReceipt：压力族逐档记录首次触发序号——丢 giveCount→noteShort→锚点 60→skillFile 截尾→48→40→32→noteMin→24→18→12→8→条数 2→1→清 skillFile→丢锚点→删 note，严格同序且每条 ≤400', async () => {
  resetSkillSessions()
  const anchors = [`## ${'甲'.repeat(118)}`, `## ${'乙'.repeat(118)}`, `## ${'丙'.repeat(118)}`]
  const BASE_LADDER = [
    'dropGiveCount', 'noteShort', 'cap60', 'cap48', 'cap40', 'cap32',
    'noteMin', 'cap24', 'cap18', 'cap12', 'cap8', 'count2', 'count1',
    'skillFileEmpty', 'anchorsEmpty', 'noteDeleted',
  ]
  const ladderOf = (skillFile) => {
    const ladder = BASE_LADDER.slice()
    if (skillFile.length > 80) ladder.splice(3, 0, 'skillFileTail')
    return ladder
  }
  const activeOf = (receipt, skillFile) => {
    const active = new Set()
    if (!('giveCount' in receipt.reused)) active.add('dropGiveCount')
    if (typeof receipt.note === 'string' && !receipt.note.startsWith('复用回执：')) active.add('noteShort')
    if (receipt.anchors.length === 3 && receipt.anchors[0].length <= 60) active.add('cap60')
    if (skillFile.length > 80 && receipt.reused.skillFile !== skillFile) active.add('skillFileTail')
    for (const [cap, name] of [[48, 'cap48'], [40, 'cap40'], [32, 'cap32'], [24, 'cap24'], [18, 'cap18'], [12, 'cap12'], [8, 'cap8']]) {
      if (receipt.anchors.length === 3 && receipt.anchors[0].length <= cap) active.add(name)
    }
    if (typeof receipt.note === 'string' && receipt.note.startsWith('对不上锚点')) active.add('noteMin')
    if (receipt.anchors.length <= 2) active.add('count2')
    if (receipt.anchors.length <= 1) active.add('count1')
    if (receipt.reused.skillFile === '') active.add('skillFileEmpty')
    if (receipt.anchors.length === 0) active.add('anchorsEmpty')
    if (!('note' in receipt)) active.add('noteDeleted')
    return active
  }

  for (const fileLen of [0, 200]) {
    const skillFile = `C:/${'x'.repeat(fileLen)}/SKILL.md`
    const ladder = ladderOf(skillFile)
    const first = new Map()
    let previousCount = 3
    for (let pressure = 0; pressure <= 300; pressure += 1) {
      const receipt = buildReuseReceipt({
        slug: 's'.repeat(pressure),
        entry: { turn: 3, chars: 5000, giveCount: 4, anchors },
        skillFile,
      })
      const size = sizeOf(receipt)
      assert.ok(size <= 400, `slugLen=${pressure} fileLen=${fileLen}：复用回执突破 400 字硬上限（实际 ${size}）`)
      assert.ok(receipt.anchors.length <= 3, '锚点条数不得超过 3')
      assert.equal(receipt.reused.turn, 3, '收紧不得改写 turn')
      assert.equal(receipt.reused.chars, 5000, '收紧不得改写 chars')
      if (typeof receipt.note === 'string') {
        assert.ok(receipt.note.includes('load:true'), 'note 只要在，就必须保留重取入口 load:true')
        assert.ok(receipt.note.includes("skill:'" + 's'.repeat(pressure) + "'") || pressure > 200, 'note 里的 slug 必须对得上（极端长 slug 由硬兜底截断）')
      }
      for (const anchor of receipt.anchors) {
        assert.equal(LONE_SURROGATE.test(anchor), false, '锚点不得含孤立代理码元')
        const original = anchors.find((item) => item !== anchor && item.startsWith(anchor.replace(/…$/u, '')))
        assert.ok(original !== undefined || anchors.some((item) => item === anchor), '锚点必须是原锚点的前缀（截断只许砍尾巴）')
      }
      assert.ok(receipt.anchors.length <= previousCount, `slugLen=${pressure}：条数只能单向减少，不得回升`)
      previousCount = receipt.anchors.length
      for (const stage of activeOf(receipt, skillFile)) if (!first.has(stage)) first.set(stage, pressure)
    }
    for (const stage of ladder) {
      assert.ok(first.has(stage), `fileLen=${fileLen} 的压力族必须真的触发到 ${stage}（否则本档没验到）`)
    }
    const order = ladder.map((stage) => first.get(stage))
    for (let index = 1; index < order.length; index += 1) {
      assert.ok(
        order[index] >= order[index - 1],
        `fileLen=${fileLen}：阶梯顺序错位——${ladder[index - 1]} 首次触发于 ${order[index - 1]}，而 ${ladder[index]} 更早（${order[index]}）`,
      )
    }
  }

  // 对照：装得下时一条都不许动（不得为了“保险”先砍一刀）。
  const small = buildReuseReceipt({
    slug: 'r5-ladder-small',
    entry: { turn: 2, chars: 300, giveCount: 3, anchors: ['## 甲', '## 乙', '## 丙'] },
    skillFile: 'C:/Users/yh/.exp/skills/r5-ladder-small/SKILL.md',
  })
  assert.ok(sizeOf(small) <= 400)
  assert.deepEqual(small.anchors, ['## 甲', '## 乙', '## 丙'], '装得下时锚点必须原样')
  assert.equal('giveCount' in small.reused, true, '装得下时不得丢 giveCount')
  assert.ok(small.note.startsWith('复用回执：'), '装得下时用完整 note')
  assert.equal(small.reused.skillFile, 'C:/Users/yh/.exp/skills/r5-ladder-small/SKILL.md', '装得下时路径原样')
})

/* -------------------------------------------------------------------------- */
/* 7. clipChars 代理对：cap 2~16 × 6 种对齐全都不切半个字符                      */
/* -------------------------------------------------------------------------- */

await check('7 clipChars：cap 2~16 与 6 种对齐（前导 x / emoji 起始 / 尾部 x）全都不切半个代理对、长度 ≤ cap、截断带省略号；不需要截断时不加省略号', async () => {
  resetSkillSessions()
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r5-emoji-'))
  const titles = []
  for (let prefix = 0; prefix <= 5; prefix += 1) {
    titles.push({ label: `前导x${prefix}`, title: `${'x'.repeat(prefix)}${'😀'.repeat(40)}` })
    titles.push({ label: `emoji起始x尾${prefix}`, title: `${'😀'.repeat(40)}${'x'.repeat(prefix)}` })
  }
  assert.equal(titles.length, 12)
  const problems = []
  for (const { label, title } of titles) {
    for (let cap = 2; cap <= 16; cap += 1) {
      const full = `## ${title}`
      const anchor = skillAnchorsOf(full, 1, { maxChars: cap })[0]
      const tag = `${label}/cap=${cap}`
      if (typeof anchor !== 'string' || anchor === '') { problems.push(`${tag} 没返回锚点`); continue }
      if (anchor.length > cap) problems.push(`${tag} 超过上限：${anchor.length}`)
      if (LONE_SURROGATE.test(anchor)) problems.push(`${tag} 切出孤立代理码元：${JSON.stringify(anchor)}`)
      if (LONE_SURROGATE.test(JSON.stringify(anchor))) problems.push(`${tag} 序列化出现孤立代理转义`)
      if (!anchor.endsWith('…')) problems.push(`${tag} 截断缺省略号：${JSON.stringify(anchor)}`)
      if (!full.startsWith(anchor.slice(0, -1))) problems.push(`${tag} 截断结果不是原标题前缀`)
      const file = path.join(scratch, `a-${label}-${cap}.txt`)
      fs.writeFileSync(file, anchor, 'utf8')
      const back = fs.readFileSync(file, 'utf8')
      if (back !== anchor) problems.push(`${tag} 落盘读回不一致`)
      if (back.includes('\uFFFD')) problems.push(`${tag} 落盘读回出现 U+FFFD（代理对被切半）`)
    }
  }
  assert.deepEqual(problems, [], `小上限下 emoji 截断失败：\n${problems.join('\n')}`)

  // 不需要截断时：原样返回，不得加省略号。
  for (const body of ['## 短标题', '## 😀短', '## ' + '😀'.repeat(3)]) {
    assert.equal(skillAnchorsOf(body, 1, { maxChars: 60 })[0], body, `装得下时必须原样：${body}`)
  }
  // 恰好等于上限时也不截断。
  const exact = `## ${'😀'.repeat(3)}`
  assert.equal(skillAnchorsOf(exact, 1, { maxChars: exact.length })[0], exact, '恰好等于上限不得截断')

  // 回执深阶梯（锚点 60→…→8）里也不许把 emoji 锚点切半。
  const emojiAnchors = [0, 1, 2].map((prefix) => `## ${'y'.repeat(prefix)}${'😀'.repeat(80)}`)
  const receipt = buildReuseReceipt({
    slug: 'r5-emoji',
    entry: { turn: 2, chars: 4000, giveCount: 2, anchors: emojiAnchors },
    skillFile: 'C:/' + '目录/'.repeat(60) + 'SKILL.md',
  })
  assert.ok(sizeOf(receipt) <= 400, `emoji 回执必须 ≤400，实际 ${sizeOf(receipt)}`)
  assert.equal(LONE_SURROGATE.test(JSON.stringify(receipt)), false, '回执整体不得含孤立代理码元')
  for (const anchor of receipt.anchors) {
    assert.equal(LONE_SURROGATE.test(anchor), false, `回执锚点切出孤立代理码元：${JSON.stringify(anchor)}`)
    assert.ok(anchor.length <= 60, `回执锚点超过 60：${anchor.length}`)
  }
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
