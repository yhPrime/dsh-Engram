/**
 * 迭代 R7 · 白盒（函数与分支级）：单会话技能目录 V2
 *
 * 本轮只看函数/分支层面，且避开 iter-whitebox.test.mjs 的 16 条既有角度：
 * 1. skillAnchorsOf：表格行不当标题、重复二级标题不合并、中英混排/行内竖线标题原文；
 * 2. skillAnchorsOf：代码围栏（``` 与 ~~~、开栏长度、收栏必须同种且不短于开栏、
 *    info string 带反引号的反引号围栏不算围栏、围栏可 ≤3 空格缩进、CRLF 切行）；
 * 3. bodyHashOf：CRLF/LF、行尾空格、BOM 的敏感度，以及 readSkill 读路径的归一范围
 *    （决定「要不要在哈希层再归一」）；给出决策层后果（方向安全的多给一次全文）；
 * 4. catalogDigestOf：条目顺序敏感；catalogSnapshotOf 按 name 排序后，
 *    注册表插入顺序与 LRU 复用移位都不改变 digest（不误判变更）；
 * 5. maxGiven=0/1/降档：0 回退默认 5、1 只留最新、降档后下一次全量给时收紧；
 * 6. 会话表 >128：淘汰最早创建的会话、size 恒 ≤128、reset 清空（内存不涨）；
 * 7. buildReuseReceipt：收紧阶梯逐级顺序（锚点 60→48→40→32→24→18→12→8、
 *    条数 3→2→1、清 skillFile、丢锚点、删 note/截 slug 硬兜底）；
 * 8. clipChars（经 skillAnchorsOf / catalogSnapshotOf / buildReuseReceipt 间接覆盖）：
 *    代理对（emoji）不被切成孤立码元，也不落 U+FFFD。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由 createSkill 建库。
 * Run: node kernel/tests/iter-r7-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  CATALOG_MAX_SKILLS,
  REUSE_RECEIPT_MAX_CHARS,
  bodyHashOf,
  buildReuseReceipt,
  catalogDigestOf,
  catalogSnapshotOf,
  createSkill,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r7-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r7-skill',
  name: 'R7 白盒技能',
  description: 'R7 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r7'],
  derivedFrom: ['ex_r7'],
  procedure: '- 步骤',
  body: '## 做法\n- 步骤\n',
  ...over,
})

/** 建技能并读回落盘后的正文（与 host 读到的 body 同一口径）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  const body = readSkill(path.join(skillsRootOf(dataDir), made.slug)).body
  return { ...made, body }
}

/** 连续事件的假会话（真实日志连续，反扫遇空洞会 break）。 */
function fakeSession(seq = 20, nodes = []) {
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
/* 1. 锚点：表格 / 重复二级标题 / 中英混排                                      */
/* -------------------------------------------------------------------------- */

await check('1 skillAnchorsOf：表格行不算标题、重复二级标题不合并、中英混排与行内竖线原文保留', async () => {
  resetSkillSessions()
  const body = [
    '# 使用说明',
    '| 列 | 说明 |',
    '| --- | --- |',
    '| ## 表格伪标题 | 这一格不是标题 |',
    '## 步骤 | 结果',
    '- 一',
    '## Build 构建流程 v2',
    '- 二',
    '## 步骤 | 结果',
    '- 三',
    '## API：错误处理（English/中文）',
    '- 四',
    '##   多空格   标题',
    '- 五',
    '',
  ].join('\n')

  assert.deepEqual(
    skillAnchorsOf(body, 10),
    ['## 步骤 | 结果', '## Build 构建流程 v2', '## 步骤 | 结果', '## API：错误处理（English/中文）', '## 多空格   标题'],
    '表格单元格里的 ##/重复标题/中英混排必须按原文抽取；重复标题不得去重',
  )
  assert.deepEqual(skillAnchorsOf(body, 3), ['## 步骤 | 结果', '## Build 构建流程 v2', '## 步骤 | 结果'], '默认/limit 条数仍生效')
  assert.ok(!skillAnchorsOf(body, 10).some((anchor) => anchor.includes('表格伪标题')), '表格行不得当锚点')

  // 表格分隔行与单元格里带竖线的普通行都不产生锚点。
  assert.deepEqual(
    skillAnchorsOf('| a | b |\n| --- | --- |\n| c | d |\n## 真标题\n', 10),
    ['## 真标题'],
    '纯表格 + 一条标题只抽标题',
  )
})

/* -------------------------------------------------------------------------- */
/* 2. 锚点：代码围栏                                                            */
/* -------------------------------------------------------------------------- */

await check('2 skillAnchorsOf：代码围栏里的 ## 不算标题；开栏长度/收栏条件/info 反引号/CRLF 都按围栏规则', async () => {
  resetSkillSessions()
  const lines = [
    '## 真一',
    '```',
    '## 代码伪一',
    '```',
    '## 真二',
    '``` 后置文字',
    '## 代码伪二',
    '```',
    '## 真三',
    '   ```',
    '## 代码伪三',
    '   ```',
    '## 真四',
    '~~~',
    '## 波浪伪',
    '~~~',
    '## 真五',
    '````md',
    '```',
    '## 四反伪',
    '````',
    '## 真六',
    '```js`x',
    '## 不是围栏标题',
    '```',
    '## 真七',
  ]
  const expected = ['## 真一', '## 真二', '## 真三', '## 真四', '## 真五', '## 真六', '## 不是围栏标题']

  assert.deepEqual(skillAnchorsOf(lines.join('\n'), 10), expected, 'LF 围栏规则')
  assert.deepEqual(skillAnchorsOf(lines.join('\r\n'), 10), expected, 'CRLF 切行不得把围栏行切坏')

  // 「``` 后置文字」不是收栏（收栏行只允许空白），所以它后面的伪标题仍在围栏内。
  assert.ok(!skillAnchorsOf(lines.join('\n'), 10).includes('## 代码伪二'))
  // info string 带反引号的反引号围栏不是合法开栏，紧跟的标题按正文处理。
  assert.ok(skillAnchorsOf(lines.join('\n'), 10).includes('## 不是围栏标题'))
  // 未闭合围栏一直吃到正文末尾。
  assert.deepEqual(skillAnchorsOf('## 真\n```\n## 伪\n', 10), ['## 真'], '未闭合围栏吞到结尾')
})

/* -------------------------------------------------------------------------- */
/* 3. 正文指纹：bodyHashOf 的敏感度与读路径归一                                  */
/* -------------------------------------------------------------------------- */

await check('3 bodyHashOf：CRLF/行尾空格/BOM 在哈希层均敏感；readSkill 已归一换行与首尾空白，无需再加一层归一', async () => {
  resetSkillSessions()
  const lf = 'line1\nline2\n'
  const crlf = 'line1\r\nline2\r\n'
  const hashLf = bodyHashOf(lf)
  assert.notEqual(bodyHashOf(crlf), hashLf, 'CRLF 与 LF 在哈希层必须不同（bodyHashOf 不隐式归一）')
  assert.notEqual(bodyHashOf('line1  \nline2\n'), hashLf, '行尾空格敏感')
  assert.notEqual(bodyHashOf(`\uFEFF${lf}`), hashLf, 'BOM 敏感')
  assert.equal(bodyHashOf(lf), hashLf, '同正文稳定')

  // 读路径：renderSkillMd 的 trim + parseFrontmatter 的 \r?\n 归一，使「落盘后读到的 body」与换行/BOM 前导无关。
  const dataDir = newDataDir()
  const skillLf = makeSkill(dataDir, { slug: 'r7-hash-lf', body: lf })
  const skillCrlf = makeSkill(dataDir, { slug: 'r7-hash-crlf', body: crlf })
  const skillBom = makeSkill(dataDir, { slug: 'r7-hash-bom', body: `\uFEFF${lf}` })
  assert.equal(skillLf.body, lf, 'LF 正文原样读回')
  assert.equal(skillCrlf.body, lf, 'CRLF 正文读回已归一为 LF')
  assert.ok(!skillCrlf.body.includes('\r'), '读回正文不得残留 CR')
  assert.equal(skillBom.body, lf, '首 BOM 在读/写边界被归掉')
  assert.equal(bodyHashOf(skillCrlf.body), bodyHashOf(skillLf.body), '归一后 CRLF/LF 指纹相同 → 不会误判正文变化')
  assert.equal(bodyHashOf(skillBom.body), bodyHashOf(skillLf.body), '归一后 BOM 不影响指纹')

  // 未归一的两类：正文中间的行尾空格与正文中间的 BOM —— 落盘后仍保留，指纹因此变化。
  const skillTrail = makeSkill(dataDir, { slug: 'r7-hash-trail', body: 'line1  \nline2\n' })
  const skillBomMid = makeSkill(dataDir, { slug: 'r7-hash-bom-mid', body: 'line1\nli\uFEFFne2\n' })
  assert.equal(skillTrail.body, 'line1  \nline2\n', '中间行尾空格保留')
  assert.notEqual(bodyHashOf(skillTrail.body), hashLf, '中间行尾空格仍使指纹变化（未归一）')
  assert.ok(skillBomMid.body.includes('\uFEFF'), '正文中间的 BOM 保留')
  assert.notEqual(bodyHashOf(skillBomMid.body), hashLf, '正文中间 BOM 仍使指纹变化（未归一）')

  // 决策层：哈希层不归一 → 传入不同换行的同一语义正文会整份重给（方向安全，不多省一次全文，但绝不漏给）。
  const session = fakeSession(20, [20])
  const give = (body) => skillGiveDecision({ sessionId: 'r7-hash-decision', session, slug: 'r7-hash-lf', body, visible: new Set([20]) })
  assert.equal(give(crlf).state, 'first')
  const changed = give(lf)
  assert.equal(changed.state, 'regive')
  assert.equal(changed.reason, 'body-changed', '换行差异导致 body-changed（哈希层不做归一）')
  assert.equal(give(skillLf.body).state, 'reuse', '读路径归一后的稳定正文再取走复用，证明实际链路不会反复重给')
})

/* -------------------------------------------------------------------------- */
/* 4. 目录指纹：顺序敏感性 vs 快照排序稳定性                                     */
/* -------------------------------------------------------------------------- */

await check('4 catalogDigestOf：条目顺序敏感；快照按 name 排序后插入顺序与 LRU 重排都不改 digest', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const zeta = makeSkill(dataDir, { slug: 'r7-order-zeta', name: '顺序 Z', body: '## 甲\n内容 Z\n' })
  const alpha = makeSkill(dataDir, { slug: 'r7-order-alpha', name: '顺序 A', body: '## 乙\n内容 A\n' })
  const session = fakeSession(20, [20])
  const give = (sessionId, skill) => skillGiveDecision({
    sessionId,
    session,
    slug: skill.slug,
    body: skill.body,
    visible: new Set([20]),
  })

  // 两个会话，插入顺序相反。
  give('r7-order-a', zeta)
  give('r7-order-a', alpha)
  give('r7-order-b', alpha)
  give('r7-order-b', zeta)
  const stateA = skillSessionOf('r7-order-a', {})
  const stateB = skillSessionOf('r7-order-b', {})
  assert.deepEqual([...stateA.skills.keys()], [zeta.slug, alpha.slug], '会话 A 注册表按插入序')
  assert.deepEqual([...stateB.skills.keys()], [alpha.slug, zeta.slug], '会话 B 注册表按插入序（与 A 相反）')

  const snapA = catalogSnapshotOf(stateA, dataDir, {})
  const snapB = catalogSnapshotOf(stateB, dataDir, {})
  assert.deepEqual(snapA.entries.map((entry) => entry.name), [`engram:${alpha.slug}`, `engram:${zeta.slug}`], '快照必须按 name 排序，不跟注册表顺序')
  assert.deepEqual(snapA, snapB, '插入顺序不同 → 快照完全一致')
  const digestA = catalogDigestOf(snapA)
  assert.equal(catalogDigestOf(snapB), digestA, '插入顺序不同 → digest 相同（不会因注册表顺序误判变更）')

  // 直接喂 catalogDigestOf：它本身对条目顺序敏感（所以生产路径必须靠快照排序）。
  assert.notEqual(
    catalogDigestOf({ entries: [...snapA.entries].reverse(), bodyHashes: [...snapA.bodyHashes].reverse() }),
    digestA,
    'catalogDigestOf 对条目顺序敏感（原样重排会误判）',
  )
  assert.notEqual(
    catalogDigestOf({ entries: snapA.entries, bodyHashes: [...snapA.bodyHashes].reverse() }),
    digestA,
    'bodyHashes 与 entries 的顺序绑定也参与 digest',
  )

  // LRU 复用会把条目移到注册表末尾；快照排序后 digest 必须不变。
  const reused = give('r7-order-a', zeta)
  assert.equal(reused.state, 'reuse')
  assert.deepEqual([...stateA.skills.keys()], [alpha.slug, zeta.slug], '复用后 zeta 移到注册表末尾')
  assert.equal(catalogDigestOf(catalogSnapshotOf(stateA, dataDir, {})), digestA, 'LRU 重排不得触发目录重发')
})

/* -------------------------------------------------------------------------- */
/* 5. maxGiven = 0 / 1 / 降档                                                   */
/* -------------------------------------------------------------------------- */

await check('5 maxGiven：0/负数/非数字回退默认 5；1 只留最新；降档后下一次全量给时收紧', async () => {
  resetSkillSessions()
  assert.equal(skillSessionOf('r7-mg0', { maxGiven: 0 }).maxGiven, CATALOG_MAX_SKILLS, 'maxGiven=0 不是「一条不留」，回退默认 5')
  assert.equal(skillSessionOf('r7-mgn', { maxGiven: -3 }).maxGiven, CATALOG_MAX_SKILLS, '负数回退默认')
  assert.equal(skillSessionOf('r7-mgx', { maxGiven: 'abc' }).maxGiven, CATALOG_MAX_SKILLS, '非数字回退默认')
  assert.equal(skillSessionOf('r7-mgf', { maxGiven: 1.9 }).maxGiven, 1, '正数小数截断')

  // maxGiven=0：连续给 6 个技能，等价于默认 5，淘汰最早一个。
  const session = fakeSession(20, [20])
  const give = (sessionId, slug, maxGiven) => skillGiveDecision({
    sessionId,
    session,
    slug,
    body: '## 甲\n内容\n',
    visible: new Set([20]),
    maxGiven,
  })
  for (const slug of ['r7-mg-a', 'r7-mg-b', 'r7-mg-c', 'r7-mg-d', 'r7-mg-e', 'r7-mg-f']) give('r7-mg-zero', slug, 0)
  // 直接用注册表读取，避免再调 skillSessionOf 把 maxGiven 重置成默认值。
  const zeroState = skillSessionRegistry.get('r7-mg-zero')
  assert.equal(zeroState.maxGiven, CATALOG_MAX_SKILLS)
  assert.equal(zeroState.skills.size, 5, 'maxGiven=0 等价默认 5 条')
  assert.deepEqual([...zeroState.skills.keys()], ['r7-mg-b', 'r7-mg-c', 'r7-mg-d', 'r7-mg-e', 'r7-mg-f'], '淘汰最早的 a')

  // maxGiven=1：只留最新一条；被淘汰的再取按首给。
  assert.equal(give('r7-mg-one', 'r7-mg-one-a', 1).state, 'first')
  assert.equal(give('r7-mg-one', 'r7-mg-one-b', 1).state, 'first')
  assert.deepEqual([...skillSessionRegistry.get('r7-mg-one').skills.keys()], ['r7-mg-one-b'], 'maxGiven=1 只留最新')
  assert.equal(give('r7-mg-one', 'r7-mg-one-a', 1).state, 'first', '被淘汰的 a 再取按首给')
  assert.deepEqual([...skillSessionRegistry.get('r7-mg-one').skills.keys()], ['r7-mg-one-a'], '只留刚给的 a')

  // 降档：先按 3 给 3 条，再按 1 给新技能 → 一次收紧到 1 条。
  give('r7-mg-shrink', 'r7-mg-s-a', 3)
  give('r7-mg-shrink', 'r7-mg-s-b', 3)
  give('r7-mg-shrink', 'r7-mg-s-c', 3)
  assert.equal(skillSessionRegistry.get('r7-mg-shrink').skills.size, 3)
  give('r7-mg-shrink', 'r7-mg-s-d', 1)
  assert.equal(skillSessionRegistry.get('r7-mg-shrink').maxGiven, 1)
  assert.deepEqual([...skillSessionRegistry.get('r7-mg-shrink').skills.keys()], ['r7-mg-s-d'], '降档后下一次给全量收紧到新上限')
})

/* -------------------------------------------------------------------------- */
/* 6. 会话表 >128 淘汰与内存上限                                                */
/* -------------------------------------------------------------------------- */

await check('6 会话表：超过 128 个会话淘汰最早创建的；size 恒 ≤128；reset 清空', async () => {
  resetSkillSessions()
  const droppedState = skillSessionOf('r7-tbl-0', { maxGiven: 2 })
  droppedState.skills.set('k0', { turn: 1 })
  for (let index = 1; index <= 129; index += 1) {
    const state = skillSessionOf(`r7-tbl-${index}`, { maxGiven: 2 })
    state.skills.set('k', { turn: index })
  }
  assert.equal(skillSessionRegistry.size, 128, '会话表恒 ≤128')
  assert.equal(skillSessionRegistry.has('r7-tbl-0'), false, '最早创建的会话被淘汰')
  assert.equal(skillSessionRegistry.has('r7-tbl-1'), false, '第二个也被淘汰（130 超 128）')
  assert.equal(skillSessionRegistry.has('r7-tbl-129'), true, '最新会话保留')
  assert.ok(![...skillSessionRegistry.values()].includes(droppedState), '被淘汰会话的 state 不再挂在注册表里')

  // 每个会话自身的技能表也受限：不会随会话存在而无限涨。
  for (const state of skillSessionRegistry.values()) {
    assert.ok(state.skills.size <= state.maxGiven, '单会话技能表不得超过 maxGiven')
  }

  // 继续创建 20 个会话，仍恒 ≤128；淘汰线跟着前移。
  for (let index = 130; index <= 149; index += 1) skillSessionOf(`r7-tbl-${index}`, { maxGiven: 2 }).skills.set('k', {})
  assert.equal(skillSessionRegistry.size, 128)
  assert.equal(skillSessionRegistry.has('r7-tbl-21'), false, '最早的一批继续被淘汰')
  assert.equal(skillSessionRegistry.has('r7-tbl-149'), true)

  // 访问已存在会话不新增条目。
  skillSessionOf('r7-tbl-149', { maxGiven: 2 })
  assert.equal(skillSessionRegistry.size, 128, '已存在会话不重复占位')

  resetSkillSessions()
  assert.equal(skillSessionRegistry.size, 0, 'reset 清空注册表')
})

/* -------------------------------------------------------------------------- */
/* 7. 复用回执：收紧阶梯顺序                                                    */
/* -------------------------------------------------------------------------- */

/** 回执 note 的档位：full（原始长句）> short（去掉冗余前缀）> min（最短语义）> none（硬兜底删掉）。 */
function noteClassOf(receipt) {
  if (!Object.prototype.hasOwnProperty.call(receipt, 'note')) return 'none'
  if (receipt.note.startsWith('复用回执')) return 'full'
  if (receipt.note.startsWith('第 ')) return 'short'
  return 'min'
}

const NOTE_RANK = { none: 0, min: 1, short: 2, full: 3 }

await check('7 buildReuseReceipt：锚点 60→48→40→32→（note 最短）→24→18→12→8、条数 3→2→1、清 skillFile、丢锚点', async () => {
  resetSkillSessions()
  const anchors = ['## ' + '甲'.repeat(57), '## ' + '乙'.repeat(57), '## ' + '丙'.repeat(57)]
  assert.deepEqual(anchors.map((anchor) => anchor.length), [60, 60, 60], '测试锚点本身 60 字（不触发「①按 60 截」）')
  const entry = { turn: 1, chars: 1000, giveCount: 1, anchors }

  // 用 slug 长度当压力旋钮：slug 同时进 receipt.skill 与 note，压力随长度单调增。
  const sweep = (skillFile) => {
    const stages = []
    for (let len = 1; len <= 200; len += 1) {
      const receipt = buildReuseReceipt({ slug: 's'.repeat(len), entry, skillFile })
      const size = JSON.stringify(receipt).length
      const cap = receipt.anchors.length === 0 ? 0 : Math.max(...receipt.anchors.map((anchor) => anchor.length))
      const sample = {
        len,
        receipt,
        size,
        count: receipt.anchors.length,
        cap,
        pair: `${receipt.anchors.length}:${cap}`,
        note: noteClassOf(receipt),
        skillFile: receipt.reused.skillFile,
      }
      const seen = stages.some((item) => item.pair === sample.pair && item.note === sample.note && (item.skillFile === '') === (sample.skillFile === ''))
      if (!seen) stages.push(sample)
    }
    return stages
  }

  const noPath = sweep('')
  const noPathPairs = noPath.map((stage) => stage.pair).filter((pair, index, list) => index === 0 || pair !== list[index - 1])
  assert.deepEqual(
    noPathPairs,
    ['3:60', '3:48', '3:40', '3:32', '3:24', '3:18', '3:12', '3:8', '2:12', '2:8', '1:12', '1:8', '0:0'],
    '条数优先：3 条时单条锚点按 60/48/40/32/24/18/12/8 收紧，到达 8 之后才 3→2→1，最后丢锚点',
  )
  for (let index = 1; index < noPath.length; index += 1) {
    assert.ok(NOTE_RANK[noPath[index].note] <= NOTE_RANK[noPath[index - 1].note], 'note 只会越压越短，不会回涨')
  }
  const firstMin = noPath.find((stage) => stage.note === 'min')
  assert.equal(firstMin.pair, '3:32', 'note 压到最短发生在锚点 32 之后、24 之前（③→④→⑤ 的顺序）')
  const firstShort = noPath.find((stage) => stage.note === 'short')
  assert.equal(firstShort.pair, '3:60', 'note 去冗余前缀发生在任何锚点收紧之前')
  for (const stage of noPath) assert.ok(stage.size <= REUSE_RECEIPT_MAX_CHARS, `任何一级都必须 ≤${REUSE_RECEIPT_MAX_CHARS} 字，实际 ${stage.size}`)
  const dropped = noPath[noPath.length - 1]
  assert.equal(dropped.count, 0, '最后一级丢锚点')
  assert.equal(dropped.note, 'none', '丢锚点仍不够才删 note（硬兜底在最后）')

  // 长 skillFile：② 先截路径尾部，再走锚点阶梯；⑦ 清路径必须在丢锚点之前。
  const longPath = `C:/Users/yh/WorkDeepSeek/${'长目录/'.repeat(80)}SKILL.md`
  const withPath = sweep(longPath)
  const first = withPath[0]
  assert.equal(first.count, 3)
  assert.ok(first.cap < 60, '② 路径先收紧后，锚点才被压到 60 以下')
  assert.equal(first.skillFile.length, 80, '超长路径只留尾部 80 字')
  assert.ok(first.skillFile.startsWith('…'))
  assert.ok(longPath.endsWith(first.skillFile.slice(1)), '保留的必须是原路径后缀')
  const firstCountDrop = withPath.find((stage) => stage.count === 2)
  assert.ok(firstCountDrop, '必须能观察到 3→2 的降条')
  const eightBeforeDrop = withPath.findIndex((stage) => stage.pair === '3:8')
  assert.ok(eightBeforeDrop >= 0 && withPath.indexOf(firstCountDrop) > eightBeforeDrop, '3 条锚点压到 8 之后才降条')
  const firstPathCleared = withPath.find((stage) => stage.skillFile === '')
  assert.ok(firstPathCleared, '长路径压力足够时能观察到「清 skillFile」')
  assert.equal(firstPathCleared.count, 1, '清 skillFile 之前条数已降到 1')
  assert.equal(firstPathCleared.cap, 8, '清 skillFile 之前单条锚点已到最短档 8')
  for (const stage of withPath) {
    if (stage.count === 0) assert.equal(stage.skillFile, '', '丢锚点必须在清 skillFile 之后（锚点空时路径必为空）')
    assert.ok(stage.size <= REUSE_RECEIPT_MAX_CHARS)
  }

  // ② 在不动锚点的前提下先截路径：小锚点 + 215 字路径 → 只截路径，3 条锚点与重取指引都保留。
  const smallAnchors = ['## 甲', '## 乙', '## 丙']
  const longTail = `C:/Users/yh/WorkDeepSeek/${'d'.repeat(120)}/${'e'.repeat(60)}/SKILL.md`
  const receipt = buildReuseReceipt({ slug: 'r7-ladder-sf', entry: { turn: 1, chars: 1000, giveCount: 2, anchors: smallAnchors }, skillFile: longTail })
  assert.deepEqual(receipt.anchors, smallAnchors, '② 截路径不得动锚点')
  assert.equal(receipt.reused.skillFile.length, 80)
  assert.ok(receipt.reused.skillFile.startsWith('…'))
  assert.ok(receipt.note.includes('load:true'))
  assert.ok(JSON.stringify(receipt).length <= REUSE_RECEIPT_MAX_CHARS)

  // 硬兜底：超长 slug 走到底 → 删 note；仍不够才截 slug，最终仍 ≤400。
  const hugeSlug = 's'.repeat(500)
  const extreme = buildReuseReceipt({ slug: hugeSlug, entry, skillFile: '' })
  assert.equal(extreme.anchors.length, 0, '极端压力下先丢锚点')
  assert.equal(extreme.reused.skillFile, '', '极端压力下 skillFile 已清空')
  assert.ok(!Object.prototype.hasOwnProperty.call(extreme, 'note'), '极端压力下删 note')
  assert.ok(extreme.skill.length < hugeSlug.length, '仍超出时截断超长 slug')
  assert.ok(hugeSlug.startsWith(extreme.skill), '截断后仍是原 slug 前缀')
  assert.ok(JSON.stringify(extreme).length <= REUSE_RECEIPT_MAX_CHARS, '硬兜底必须 ≤400')
})

/* -------------------------------------------------------------------------- */
/* 8. 代理对：clipChars 不切半个 emoji                                          */
/* -------------------------------------------------------------------------- */

await check('8 clipChars：锚点/目录描述/路径尾窗都按字符边界切，不产生孤立代理码元或 U+FFFD', async () => {
  resetSkillSessions()
  // 锚点：55 个 a 之后接 emoji，默认 60 字上限正好落在代理对中间。
  const emojiBody = `## ${'a'.repeat(55)}😀😀😀\n`
  const anchor = skillAnchorsOf(emojiBody)[0]
  assert.ok(anchor.length <= 60, `锚点不得超过 60 字，实际 ${anchor.length}`)
  assert.ok(anchor.endsWith('…'), '超长锚点必须带省略号')
  assert.equal(loneSurrogateAt(anchor), -1, '锚点不得切出孤立代理码元')
  assert.ok(!anchor.includes('\uFFFD'), '锚点不得出现 U+FFFD')

  // maxChars 小档：4/6 都落在 emoji 边界上，结果必须短于上限或恰好，且 emoji 完整。
  const tiny4 = skillAnchorsOf(`## ${'😀'.repeat(20)}`, 3, { maxChars: 4 })[0]
  const tiny6 = skillAnchorsOf(`## ${'😀'.repeat(20)}`, 3, { maxChars: 6 })[0]
  assert.equal(tiny4, '## …', '上限 4：连一个 emoji 都放不下时退到前缀 + 省略号')
  assert.equal(loneSurrogateAt(tiny4), -1)
  assert.equal(tiny6, '## 😀…', '上限 6：完整保留一个 emoji')
  assert.equal(loneSurrogateAt(tiny6), -1)

  // 目录描述：298 个 D 之后接 emoji，300 字截断点同样落在代理对中间。
  const dataDir = newDataDir()
  const description = `${'D'.repeat(298)}😀😀😀`
  makeSkill(dataDir, { slug: 'r7-emoji-desc', description, body: '## 甲\n正文\n' })
  const session = fakeSession(20, [20])
  skillGiveDecision({ sessionId: 'r7-emoji-sess', session, slug: 'r7-emoji-desc', body: '## 甲\n正文\n', visible: new Set([20]) })
  const snapshot = catalogSnapshotOf(skillSessionOf('r7-emoji-sess', {}), dataDir, {})
  const clippedDescription = snapshot.entries[0].description
  assert.ok(clippedDescription.length <= 300, `描述不得超过 300 字，实际 ${clippedDescription.length}`)
  assert.ok(clippedDescription.endsWith('…'))
  assert.equal(loneSurrogateAt(clippedDescription), -1, '描述截断不得切出孤立代理码元')
  assert.ok(!clippedDescription.includes('\uFFFD'))

  // 复用回执的 skillFile 尾窗：深层 emoji 目录名让窗口起点落在代理对中间。
  const entry = { turn: 1, chars: 1000, giveCount: 1, anchors: ['## 甲', '## 乙', '## 丙'] }
  // 起点落在低代理（窗口从 emoji 中间开始）→ 必须把整个字符纳入，且不再加省略号。
  const expandedPath = `C:/${'😀'.repeat(100)}/${'x'.repeat(10)}/SKILL.md`
  const expanded = buildReuseReceipt({ slug: 'r7-emoji-path-a', entry, skillFile: expandedPath })
  const expandedFile = expanded.reused.skillFile
  const expandedTailStart = expandedPath.length - 79
  assert.ok(expandedPath.charCodeAt(expandedTailStart) >= 0xdc00 && expandedPath.charCodeAt(expandedTailStart) <= 0xdfff, '构造命中：窗口起点是低代理')
  assert.equal(expandedFile.length, 80, '纳入整个 emoji 后仍是 80 字窗口')
  assert.equal(expandedFile.startsWith('…'), false, '字符边界外扩时不再加省略号（否则会顶成 81 字）')
  assert.ok(expandedPath.endsWith(expandedFile), '必须是原路径后缀')
  assert.equal(loneSurrogateAt(expandedFile), -1, '尾窗不得切出孤立代理码元')

  // 起点落在高代理（窗口恰好从 emoji 开头开始）→ 保留省略号 + 完整 emoji。
  const cursorPath = `C:/${'😀'.repeat(100)}/${'x'.repeat(11)}/SKILL.md`
  const cursor = buildReuseReceipt({ slug: 'r7-emoji-path-b', entry, skillFile: cursorPath })
  const cursorFile = cursor.reused.skillFile
  const cursorTailStart = cursorPath.length - 79
  assert.ok(cursorPath.charCodeAt(cursorTailStart) >= 0xd800 && cursorPath.charCodeAt(cursorTailStart) <= 0xdbff, '构造命中：窗口起点是高代理')
  assert.equal(cursorFile.length, 80)
  assert.ok(cursorFile.startsWith('…'), '边界本身干净时保留省略号')
  assert.ok(cursorPath.endsWith(cursorFile.slice(1)), '省略号之后仍是原路径后缀')
  assert.equal(loneSurrogateAt(cursorFile), -1, '尾窗不得切出孤立代理码元')

  assert.ok(JSON.stringify(expanded).length <= REUSE_RECEIPT_MAX_CHARS)
  assert.ok(JSON.stringify(cursor).length <= REUSE_RECEIPT_MAX_CHARS)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
