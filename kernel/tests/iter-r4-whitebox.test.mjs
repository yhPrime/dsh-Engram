/**
 * 迭代 R4 · 白盒（函数与分支级）：单会话技能目录 V2（P0/P1）
 *
 * 判据来源：计划书 §3.1（方向安全：宁可多给一次全文）、§3.3（digest 与补发）、
 * §3.4（三态/锚点/≤400 字）、§3.6（bodyHash 零归一化）、§8（注册表上限与清理）。
 *
 * 与 `iter-whitebox.test.mjs`（16 条）、`iter-r2-whitebox.test.mjs`（8 条）、
 * `iter-r3-whitebox.test.mjs`（7 条）的关系：本轮 7 条仍是同题七角，但每条都换更细的子角度，
 * 断言全部另起（边界值、路径级归一、输入不可变、业务钩子、序列化/落盘 round-trip）：
 * 1. skillAnchorsOf：围栏**合法性**边界（反引号 info string 不是开栏、4 空格缩进的收栏行不关栏、
 *    `~` 围栏的 info string 允许反引号）+ 围栏内容不占锚点名额（limit 不被代码块吃掉）；
 * 2. bodyHashOf 的「要不要归一」决策：函数本身零归一化，但**真实落盘/读回路径**已把 CRLF 与
 *    首部 BOM 归一（写路径 trim / 读路径 parseFrontmatter）；目录 digest 只对真实正文差异变化，
 *    中段行尾空格仍敏感；外部直接改文件注入的 BOM 仍被看见；
 * 3. catalogDigestOf：bodyHashes 换序必变 digest；快照 maxSkills 截断发生在 name 码元序**排序之后**，
 *    超出上限的新技能不改变 digest（不白发目录），挤进前 N 才改变；
 * 4. maxGiven=1 的淘汰分支：只清 skills 条目，不重置 turnCounter / lastCatalogSeq / maxGiven；
 *    被淘汰者回来 giveCount 从 1 重计、turn 不回退（回执里的回合号仍是真实会话回合）；
 * 5. 会话表：128 个**恰好**不淘汰、第 129 个才淘汰 1 个；被淘汰会话在 pre-step hook 里重建为空桶、
 *    不扫日志、不把表放大（内存不泄漏）；
 * 6. buildReuseReceipt：400 字**恰好**不收紧、401 才收紧且第一刀先丢 `reused.giveCount`；
 *    收紧只读输入（entry/anchors 原样、幂等，不把截短后的锚点写回注册表）；
 * 7. clipChars（经 skillAnchorsOf 触达）：emoji 在各对齐下按字符边界截断（默认 60 与阶梯最小 8），
 *    落盘再读回不得出现 U+FFFD，JSON 序列化不得出现孤立代理转义。
 *
 * Run: node kernel/tests/iter-r4-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  bodyHashOf,
  buildReuseReceipt,
  catalogDigestOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  readSkill,
  resetSkillSessions,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
  skillsRootOf,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r4-wb-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r4-wb-alpha',
  name: 'R4 白盒技能',
  description: 'R4 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r4wb'],
  derivedFrom: ['ex_a'],
  procedure: '- 步骤',
  body: '# 何时用\n\n## 做法\n- 一\n',
  ...over,
})

/** 建技能并读回正文（走真实 SKILL.md 落盘/读回路径）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  return { ...made, body: readSkill(path.join(skillsRootOf(dataDir), made.slug)).body }
}

/** 假会话：事件连续，surface.nodes 即可见面。 */
function fakeSession(seq = 10, nodes = [10]) {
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

/** 孤立高代理或孤立低代理（代理对被切一半的检测器）。 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const sizeOf = (value) => JSON.stringify(value).length

/* -------------------------------------------------------------------------- */
/* 1. 锚点：围栏合法性边界 + 围栏内容不占锚点名额                                */
/* -------------------------------------------------------------------------- */

await check('1 skillAnchorsOf：反引号 info string 不是开栏、4 空格缩进收栏行不关栏、~ 围栏允许反引号 info；围栏内容不占锚点名额', async () => {
  resetSkillSessions()

  // ① CommonMark：反引号围栏的 info string 里不能再有反引号 → 这一行不是围栏，下一行仍是正文标题。
  assert.deepEqual(
    skillAnchorsOf('``` `js`\n## 反引号info不是围栏\n', 5),
    ['## 反引号info不是围栏'],
    '反引号围栏的 info string 含反引号时不构成开栏（CommonMark 围栏语法），不得吞掉后续标题',
  )

  // ② `~` 围栏的 info string 允许反引号：仍是围栏，内部 ## 是代码内容。
  assert.deepEqual(
    skillAnchorsOf('~~~ `js`\n## 假\n~~~\n## 真\n', 5),
    ['## 真'],
    '波浪号围栏的 info string 允许反引号（仍是围栏），围栏内 ## 不得当标题',
  )

  // ③ 4 空格缩进的收栏行不是合法收栏：围栏继续吞后文，直到真正的 0 空格收栏行。
  assert.deepEqual(
    skillAnchorsOf('```\n    ```\n## 仍内\n```\n## 真\n', 5),
    ['## 真'],
    '≤3 空格缩进才是围栏：4 空格缩进的 ``` 行是代码内容，不得收栏（围栏内 ## 仍不作标题）',
  )

  // ④ 围栏里的伪标题不占 limit 名额：limit=3 必须给出 3 条真实二级标题。
  const body = [
    '## 一',
    '```bash',
    '## 假1',
    '## 假2',
    '## 假3',
    '```',
    '## 二',
    '## 三',
    '## 四',
    '',
  ].join('\n')
  assert.deepEqual(
    skillAnchorsOf(body, 3),
    ['## 一', '## 二', '## 三'],
    '围栏代码块里的 ## 不得占用 limit 名额（否则复用回执少给锚点）',
  )
})

/* -------------------------------------------------------------------------- */
/* 2. bodyHashOf：零归一化 + 落盘/读回路径的归一侧写                            */
/* -------------------------------------------------------------------------- */

await check('2 bodyHashOf：函数零归一化（CRLF/BOM/中段行尾空格都敏感），但落盘读回已归一 CRLF 与首部 BOM；digest 只对真实正文差异变化', async () => {
  resetSkillSessions()
  const lf = '# 何时用\n\n## 做法\n- 一\n'
  const crlf = '# 何时用\r\n\r\n## 做法\r\n- 一\r\n'
  const trail = '# 何时用\n\n## 做法 \n- 一\n'
  const bom = '\uFEFF# 何时用\n\n## 做法\n- 一\n'

  // 前置事实（决定要不要归一的原因）：函数本身逐字节敏感。
  assert.notEqual(bodyHashOf(crlf), bodyHashOf(lf), '直接调用 bodyHashOf 时 CRLF 与 LF 必须不同')
  assert.notEqual(bodyHashOf(trail), bodyHashOf(lf), '直接调用时中段行尾空格必须不同')
  assert.notEqual(bodyHashOf(bom), bodyHashOf(lf), '直接调用时首部 BOM 必须不同')

  // 真实写入/读回路径的行为（白盒事实）：
  const dirLf = newDataDir()
  const dirCrlf = newDataDir()
  const dirTrail = newDataDir()
  const dirBom = newDataDir()
  const skillLf = makeSkill(dirLf, { slug: 'a', body: lf })
  const skillCrlf = makeSkill(dirCrlf, { slug: 'a', body: crlf })
  const skillTrail = makeSkill(dirTrail, { slug: 'a', body: trail })
  const skillBom = makeSkill(dirBom, { slug: 'a', body: bom })

  assert.equal(skillCrlf.body, skillLf.body, '读路径（parseFrontmatter 按 \\r?\\n 切行）已把 CRLF 归一成 LF：同一正文 CRLF 落盘读回与 LF 相同')
  assert.equal(bodyHashOf(skillCrlf.body), bodyHashOf(skillLf.body), 'CRLF↔LF 在真实读回路径上不得造成「正文变了」的误判')
  assert.equal(skillBom.body, skillLf.body, '写路径（renderSkillMd 的 trim）已把首部 BOM 当空白去掉')
  assert.equal(bodyHashOf(skillBom.body), bodyHashOf(skillLf.body), '经 API 落盘的首部 BOM 不产生正文差异')
  assert.notEqual(skillTrail.body, skillLf.body, '中段行尾空格不在 trim 范围，必须保留')
  assert.ok(skillTrail.body.includes('## 做法 \n'), '中段行尾空格必须原样读回（素材：目录 digest 的敏感来源）')
  assert.notEqual(bodyHashOf(skillTrail.body), bodyHashOf(skillLf.body), '中段行尾空格是真实正文差异，必须被看见')

  // 传导到目录 digest：CRLF/BOM 变体同 digest（不白发目录），行尾空格变体必变 digest。
  let snapshotSeq = 0
  const snapshotFor = (dataDir) => {
    snapshotSeq += 1
    const state = skillSessionOf(`r4-hash-${snapshotSeq}`, {})
    state.skills.set('a', { name: 'a' })
    return catalogSnapshotOf(state, dataDir, {})
  }
  const snapLf = snapshotFor(dirLf)
  const snapCrlf = snapshotFor(dirCrlf)
  const snapTrail = snapshotFor(dirTrail)
  const snapBom = snapshotFor(dirBom)
  assert.equal(snapLf.bodyHashes[0], bodyHashOf(skillLf.body))
  assert.equal(snapCrlf.bodyHashes[0], snapLf.bodyHashes[0], 'CRLF 规范化后 bodyHashes 必须与 LF 相同')
  assert.equal(snapBom.bodyHashes[0], snapLf.bodyHashes[0], '首部 BOM 经写路径 trim 后 bodyHashes 与 LF 相同')
  assert.equal(catalogDigestOf(snapCrlf), catalogDigestOf(snapLf), 'CRLF↔LF 不得让目录 digest 变化')
  assert.equal(catalogDigestOf(snapBom), catalogDigestOf(snapLf), '首部 BOM 不得让目录 digest 变化')
  assert.notEqual(catalogDigestOf(snapTrail), catalogDigestOf(snapLf), '中段行尾空格必须让目录 digest 变化（方向安全：多发一次替换目录）')

  // 外部编辑器直接往正文首部插 BOM（不经写路径 trim）：读回可见、hash 与 digest 都变。
  const skillFile = path.join(skillsRootOf(dirLf), 'a', 'SKILL.md')
  const original = fs.readFileSync(skillFile, 'utf8')
  assert.ok(original.includes('\n\n# 何时用'), '前置：SKILL.md 正文首部紧跟空行')
  fs.writeFileSync(skillFile, original.replace('\n\n# 何时用', '\n\n\uFEFF# 何时用'), 'utf8')
  const injected = readSkill(path.join(skillsRootOf(dirLf), 'a')).body
  assert.ok(injected.startsWith('\uFEFF'), '外部注入的 BOM 必须落进读回的正文（否则正文变更被静默吞掉）')
  assert.notEqual(bodyHashOf(injected), bodyHashOf(skillLf.body), '外部注入 BOM 必须改变 bodyHash')
  const snapInjected = snapshotFor(dirLf)
  assert.notEqual(catalogDigestOf(snapInjected), catalogDigestOf(snapLf), '外部注入 BOM 必须让目录 digest 变化（触发整份替换）')
  fs.writeFileSync(skillFile, original, 'utf8')
  assert.equal(catalogDigestOf(snapshotFor(dirLf)), catalogDigestOf(snapLf), '恢复原字节后 digest 必须回到原值')
})

/* -------------------------------------------------------------------------- */
/* 3. catalogDigestOf：bodyHashes 顺序 + maxSkills 截断时序                     */
/* -------------------------------------------------------------------------- */

await check('3 catalogDigestOf：bodyHashes 换序必变；快照 maxSkills 截断在排序之后，超出上限的新技能不改 digest，挤进前 N 才改', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  for (const slug of ['b', 'c', 'a']) makeSkill(dataDir, { slug, body: `# ${slug}\n\n## 做法\n- ${slug}\n` })
  const skillA = readSkill(path.join(skillsRootOf(dataDir), 'a'))
  const skillB = readSkill(path.join(skillsRootOf(dataDir), 'b'))

  const state = skillSessionOf('r4-cat-order', {})
  for (const slug of ['b', 'c', 'a']) state.skills.set(slug, { name: slug })

  // 截断发生在排序之后：插入序 b,c,a，maxSkills=2 选到的应是码元序最小的 a,b。
  const two = catalogSnapshotOf(state, dataDir, { catalogMaxSkills: 2 })
  assert.deepEqual(two.entries.map((entry) => entry.name), ['engram:a', 'engram:b'], 'maxSkills 截断必须发生在 name 码元序排序之后（与插入序无关）')
  assert.deepEqual(two.bodyHashes, [bodyHashOf(skillA.body), bodyHashOf(skillB.body)], '截断后 bodyHashes 仍与选中条目同序对齐')
  const digestTwo = catalogDigestOf(two)

  // 新增一条排在前 2 的技能 → 挤掉 b，digest 必变（需要重发目录）。
  makeSkill(dataDir, { slug: 'a0', body: '# a0\n\n## 做法\n- a0\n' })
  state.skills.set('a0', { name: 'a0' })
  const displaced = catalogSnapshotOf(state, dataDir, { catalogMaxSkills: 2 })
  assert.deepEqual(displaced.entries.map((entry) => entry.name), ['engram:a', 'engram:a0'], 'a0 挤进前 2，b 被截掉')
  assert.notEqual(catalogDigestOf(displaced), digestTwo, '挤进前 N 的技能必须让 digest 变化')

  // 新增一条排在 N 之外的技能 → 快照内容不变、digest 不变（不白发一次替换目录）。
  state.skills.delete('a0')
  makeSkill(dataDir, { slug: 'zz', body: '# zz\n\n## 做法\n- zz\n' })
  state.skills.set('zz', { name: 'zz' })
  const beyondCap = catalogSnapshotOf(state, dataDir, { catalogMaxSkills: 2 })
  assert.deepEqual(beyondCap.entries.map((entry) => entry.name), ['engram:a', 'engram:b'], '超上限的 zz 不得进目录（被截断）')
  assert.equal(catalogDigestOf(beyondCap), digestTwo, '超出 maxSkills 的新技能不得改变目录 digest（补发也不会改变可见清单）')

  // bodyHashes 自身顺序敏感：同一 entries、两个 bodyHash 换位必须可区分。
  const entries = [{ name: 'engram:a', description: 'A' }, { name: 'engram:b', description: 'B' }]
  const straight = catalogDigestOf({ entries, bodyHashes: ['1111111111111111', '2222222222222222'] })
  assert.equal(catalogDigestOf({ entries: entries.map((entry) => ({ ...entry })), bodyHashes: ['1111111111111111', '2222222222222222'] }), straight, '同序同集合必须同 digest（对照）')
  assert.notEqual(
    catalogDigestOf({ entries, bodyHashes: ['2222222222222222', '1111111111111111'] }),
    straight,
    'bodyHashes 换序必须变 digest（bodyHash 与条目按位置绑定，不得退化成无序集合）',
  )
})

/* -------------------------------------------------------------------------- */
/* 4. maxGiven=1 的淘汰分支：只清条目，不重置会话级计数                          */
/* -------------------------------------------------------------------------- */

await check('4 maxGiven=1 淘汰：只清 skills 条目，不重置 turnCounter/lastCatalogSeq/maxGiven；被淘汰者回来 giveCount=1 而 turn 不回退', async () => {
  resetSkillSessions()
  const session = fakeSession(10, [10])
  const give = (slug, body) => skillGiveDecision({
    sessionId: 'r4-max1',
    session,
    slug,
    body,
    visible: new Set([10]),
    maxGiven: 1,
  })

  assert.equal(give('a', 'A').entry.turn, 1, '第一条按会话回合计数 1')
  assert.equal(give('b', 'BB').entry.turn, 2, '第二条回合计数 2，并把 a 挤出')
  const state = skillSessionOf('r4-max1', { maxGiven: 1 })
  assert.deepEqual([...state.skills.keys()], ['b'], 'maxGiven=1 时只留最近写入的 b')
  assert.equal(state.skills.size, 1)
  state.lastCatalogSeq = 42

  const back = give('a', 'A')
  assert.equal(back.state, 'first', '被淘汰者再取按首给（方向安全）')
  assert.equal(back.reason, 'first')
  assert.equal(back.entry.giveCount, 1, '被淘汰者的 giveCount 必须从 1 重新计数（旧条目已不在注册表）')
  assert.equal(back.entry.reuses, 0, '被淘汰者的复用计数必须归零')
  assert.equal(back.entry.lastReuseAt, null, '被淘汰者的 lastReuseAt 必须归零')
  assert.equal(back.entry.turn, 3, '淘汰只删条目：turnCounter 不回退，回执里的回合号仍是真实会话回合')
  assert.equal(state.turnCounter, 3, '会话级 turnCounter 不得被淘汰分支重置')
  assert.equal(state.lastCatalogSeq, 42, '淘汰分支不得清 lastCatalogSeq（反扫限界仍有效）')
  assert.equal(state.maxGiven, 1, '淘汰分支不得改 maxGiven')
  assert.deepEqual([...state.skills.keys()], ['a'], '淘汰 b，只留本次写入的 a')
  assert.equal(back.entry.givenAt, 10, 'givenAt 取会话 seq（下一条事件序号）')
})

/* -------------------------------------------------------------------------- */
/* 5. 会话表：128/129 边界 + 被淘汰会话的 pre-step hook 行为                     */
/* -------------------------------------------------------------------------- */

await check('5 会话表：128 恰好不淘汰、第 129 个才淘汰 1 个；被淘汰会话在 hook 里重建为空桶、不扫日志、表不放大', async () => {
  resetSkillSessions()
  assert.equal(skillSessionRegistry.size, 0)

  for (let index = 0; index < 128; index += 1) skillSessionOf(`r4-reg-${index}`, {})
  assert.equal(skillSessionRegistry.size, 128, '恰好 128 个会话时不得提前淘汰')
  assert.equal(skillSessionRegistry.has('r4-reg-0'), true, '第 128 个会话建立后最早的仍必须在表内')
  assert.equal(skillSessionRegistry.has('r4-reg-127'), true)

  skillSessionOf('r4-reg-128', {})
  assert.equal(skillSessionRegistry.size, 128, '第 129 个会话建立时表仍恰好 128（只淘汰 1 个）')
  assert.equal(skillSessionRegistry.has('r4-reg-0'), false, '只淘汰最早创建的 r4-reg-0')
  assert.equal(skillSessionRegistry.has('r4-reg-1'), true, 'r4-reg-1 必须还在（不得一次清多个）')
  assert.equal(skillSessionRegistry.has('r4-reg-128'), true, '新会话保留')

  // 被淘汰会话：pre-step hook 里重建出来的是空桶 → 直接放行，不扫日志、不发目录、不残留旧技能。
  let eventAtCalls = 0
  const spySession = {
    seq: 7,
    surface: { nodes: [] },
    eventAt() {
      eventAtCalls += 1
      return { type: 'assistant/message', data: {} }
    },
  }
  const audits = []
  const hook = createSkillCatalogHook({
    config: { skillCatalog: true },
    dataDirOf: () => path.join(os.tmpdir(), 'r4-no-such-data-dir'),
    audit: (message) => audits.push(message),
  })
  const decision = { messages: [{ id: 'keep' }] }
  const out = await hook.listener({ agent: { id: 'r4-reg-0', session: spySession } }, () => decision)
  assert.equal(out, decision, '空注册表原样放行（不得插入目录消息）')
  assert.equal(eventAtCalls, 0, '空注册表不得反扫会话日志（避免每步 O(n)）')
  assert.deepEqual(audits, [], '正常路径不得写降级审计')
  assert.equal(skillSessionRegistry.size, 128, 'hook 重建会话后表仍不得超过 128（不泄漏）')
  assert.equal(skillSessionRegistry.has('r4-reg-0'), true, '被淘汰会话重建后回到表内')
  assert.equal(skillSessionOf('r4-reg-0', {}).skills.size, 0, '重建出来的必须是空桶（不残留旧技能）')
  assert.equal(skillSessionRegistry.has('r4-reg-1'), false, '重建插入把当前最老的 r4-reg-1 挤出（仍是 FIFO 128）')
})

/* -------------------------------------------------------------------------- */
/* 6. buildReuseReceipt：400/401 边界 + 收紧只读输入                             */
/* -------------------------------------------------------------------------- */

await check('6 buildReuseReceipt：恰 400 字不收紧、401 才收紧且第一刀丢 giveCount；收紧不改写输入 entry/anchors，结果幂等', async () => {
  resetSkillSessions()

  // 由骨架量出「加一个锚点元素」的 JSON 增量 = 锚点长度 + 2（两侧引号），据此把总长钉在 400/401。
  const skeleton = buildReuseReceipt({
    slug: 's',
    entry: { turn: 1, chars: 10, giveCount: 1, anchors: [] },
    skillFile: '',
  })
  assert.ok(sizeOf(skeleton) < 400, '前置：骨架必须装得下')
  const anchorChars = 400 - sizeOf(skeleton) - 2
  assert.ok(anchorChars >= 10, `前置：可钉到 400 的锚点长度 ${anchorChars} 必须够长`)

  const exact = buildReuseReceipt({
    slug: 's',
    entry: { turn: 1, chars: 10, giveCount: 1, anchors: [`## ${'甲'.repeat(anchorChars - 3)}`] },
    skillFile: '',
  })
  assert.equal(sizeOf(exact), 400, '总长恰好 400 字时必须原样返回（预算是 ≤400，不是 <400）')
  assert.ok('giveCount' in exact.reused, '恰好 400 时不得提前丢 giveCount')
  assert.equal(exact.anchors[0].length, anchorChars, '恰好 400 时不收紧锚点（fits 即返回）')
  assert.ok(exact.note.startsWith('复用回执：第 1 回合已给过全文'), '恰好 400 时 note 仍是最详细的一档')

  const over = buildReuseReceipt({
    slug: 's',
    entry: { turn: 1, chars: 10, giveCount: 1, anchors: [`## ${'甲'.repeat(anchorChars - 2)}`] },
    skillFile: '',
  })
  assert.equal(sizeOf(over) <= 400, true, `401 字输入收紧后必须 ≤400，实际 ${sizeOf(over)}`)
  assert.ok(!('giveCount' in over.reused), '第一刀必须先丢 reused.giveCount')
  assert.equal(over.anchors[0].length, anchorChars + 1, '丢 giveCount 已够时不得再截锚点（收紧顺序：先丢冗余字段）')
  assert.ok(over.note.startsWith('复用回执：第 1 回合已给过全文'), '第一刀后 note 仍是 noteFull（未到降档条件）')

  // 收紧只读输入：注册表里的锚点原文不得被截短、entry 对象不得被改写、结果可重复。
  const anchors = ['## ' + '甲'.repeat(500), '## ' + '乙'.repeat(500), '## ' + '丙'.repeat(500)]
  const entry = { turn: 3, chars: 5000, giveCount: 4, anchors }
  const entryBefore = JSON.stringify(entry)
  const longPath = `C:/${'目录名/'.repeat(200)}SKILL.md`
  const first = buildReuseReceipt({ slug: 'r4-receipt', entry, skillFile: longPath })
  const second = buildReuseReceipt({ slug: 'r4-receipt', entry, skillFile: longPath })
  assert.deepEqual(first, second, '同一输入的两次收紧结果必须深相等（确定性/幂等）')
  assert.equal(JSON.stringify(entry), entryBefore, 'buildReuseReceipt 不得改写输入 entry（否则注册表里的原文被永久截短）')
  assert.equal(entry.anchors, anchors, '输入 anchors 数组引用不得被替换')
  assert.equal(anchors[0].length, 503, '输入锚点原文长度不得被收紧改动')
  assert.notEqual(first.anchors, anchors, '回执必须用新数组，不能把内部数组暴露成注册表的锚点数组')
  assert.ok(first.anchors.every((anchor) => anchor.length <= 60), '回执里的锚点必须已收紧到 ≤60')
  assert.ok(sizeOf(first) <= 400, `收紧后仍须 ≤400，实际 ${sizeOf(first)}`)
  assert.equal(first.reused.turn, 3)
  assert.equal(first.reused.chars, 5000)
  assert.equal(first.reused.skillFile.length, 80, '超长 skillFile 只留尾部 80 字（本档应保留可读回全文的路径尾巴）')
})

/* -------------------------------------------------------------------------- */
/* 7. clipChars（经 skillAnchorsOf）：emoji 各对齐 + 落盘 round-trip            */
/* -------------------------------------------------------------------------- */

await check('7 clipChars：emoji 各对齐下按字符边界截断（60 与阶梯最小 8），落盘读回无 U+FFFD，序列化无孤立代理转义', async () => {
  resetSkillSessions()
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r4-emoji-'))
  const problems = []
  for (let prefix = 0; prefix <= 8; prefix += 1) {
    const title = 'x'.repeat(prefix) + '😀'.repeat(60)
    const full = `## ${title}`
    for (const cap of [60, 8]) {
      const anchor = skillAnchorsOf(full, 1, { maxChars: cap })[0]
      const label = `prefix=${prefix} cap=${cap}`
      if (typeof anchor !== 'string' || anchor.length > cap) problems.push(`${label} 超长：${anchor && anchor.length}`)
      if (anchor && LONE_SURROGATE.test(anchor)) problems.push(`${label} 切出孤立代理码元：${JSON.stringify(anchor)}`)
      if (anchor && !anchor.endsWith('…')) problems.push(`${label} 截断缺省略号`)
      if (anchor && !full.startsWith(anchor.slice(0, -1))) problems.push(`${label} 截断结果不是原标题前缀`)
      if (anchor && /\\u[dD][89abAB][0-9a-fA-F]{2}/u.test(JSON.stringify(anchor))) {
        problems.push(`${label} 序列化出现孤立代理转义`)
      }
      if (!anchor) continue
      // 落盘再读回：孤立代理在 UTF-8 落盘时会被替换成 U+FFFD，round-trip 能抓住。
      const file = path.join(scratch, `a-${prefix}-${cap}.txt`)
      fs.writeFileSync(file, anchor, 'utf8')
      const back = fs.readFileSync(file, 'utf8')
      if (back !== anchor) problems.push(`${label} 落盘读回不一致（换了字符）`)
      if (back.includes('\uFFFD')) problems.push(`${label} 落盘读回出现 U+FFFD（代理对被切半）`)
    }
  }
  assert.deepEqual(problems, [], `emoji 锚点按字符边界截断失败：\n${problems.join('\n')}`)

  // 回执路径同样不得把 emoji 锚点切半（短 skillFile：锚点收紧到 60 就应装下）。
  const emojiAnchors = [0, 1, 2].map((prefix) => `## ${'y'.repeat(prefix)}${'😀'.repeat(80)}`)
  const receipt = buildReuseReceipt({
    slug: 'r4-emoji',
    entry: { turn: 2, chars: 4000, giveCount: 2, anchors: emojiAnchors },
    skillFile: 'C:/Users/yh/.exp/skills/r4-emoji/SKILL.md',
  })
  assert.ok(sizeOf(receipt) <= 400)
  assert.equal(receipt.anchors.length, 3, '短路径下 3 条锚点必须都保住')
  for (const anchor of receipt.anchors) {
    assert.ok(anchor.length <= 60, `回执锚点超过 60：${anchor.length}`)
    assert.ok(!LONE_SURROGATE.test(anchor), `回执锚点切出孤立代理码元：${JSON.stringify(anchor)}`)
    assert.ok(anchor.endsWith('…'), '回执锚点截断必须带省略号')
  }
  assert.ok(!LONE_SURROGATE.test(JSON.stringify(receipt)), '回执整体不得含孤立代理码元')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
