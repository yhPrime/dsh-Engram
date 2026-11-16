/**
 * 迭代 R3 · 白盒（函数与分支级）：单会话技能目录 V2（P0/P1）
 *
 * 本轮 7 条用例，按计划书 §3.1 / §3.3 / §3.4 / §3.6 / §8 的判据写死断言。
 * 与 `iter-whitebox.test.mjs`（16 条）、`iter-r2-whitebox.test.mjs`（8 条）的关系见报告
 * `docs/计划书/迭代-R3-白盒-2026-11-16.md` §4：本轮 7 个角度与 R2 同题，但夹具与断言均另起：
 * 1. skillAnchorsOf：围栏**长度/类型语义**（4 反引号开栏被 3 反引号收不关、`~` 与 `` ` `` 不互关、
 *    未闭合围栏吞掉后文标题、4 空格缩进不是围栏）+ tab 分隔符/无空格/H1·H3·H4 排除 + 表格行 +
 *    重复标题保序 + 中英混排 + 孤立 CR 行分隔 + limit=1；
 * 2. bodyHashOf：**独立 sha256 预言机**逐条比对（证明零归一化/零裁剪）+ NFC↔NFD/tab↔空格/
 *    全角空格↔半角空格/尾随换行/孤立 CR 两两不同 + NFD 变化触发 regive/body-changed；
 * 3. catalogDigestOf：**生产路径**（注册表 Map 的 LRU 移位 → 快照按 name 码元序排序）不误判变更，
 *    裸输入重排会变 digest（方向安全），单条 description 伪造条目边界不得撞 digest；
 * 4. maxGiven=0/1 的淘汰分支：0/负/NaN 回落 5；1 时 regive 不自淘汰、reuse 不淘汰、
 *    5→1 降额后下一次写入才裁剪、catalogSize 与注册表同步；
 * 5. 会话表 >128：**业务入口**（skillGiveDecision / skillCatalogUsageOf）驱动的容量上限、淘汰按创建序
 *    （复用不救回位置）、被淘汰者重建为空桶、峰值不越界、同会话高频访问不增长；
 * 6. buildReuseReceipt 收紧阶梯：条数 3→2→1→0 单向、单条长度只在 60/48/40/32/24/18/12/8 阶梯内、
 *    减条数后单条上限可回升（8→12）、note 三档先后不倒退、超长 skillFile 清空时机、turn/chars 原值不变；
 * 7. 代理对（emoji）：目录描述截断（新路径 clipCatalogDescription）与硬兜底 slug 不得切半个字符；
 *    超长 skillFile 尾部窗口（80 字）不得切出孤立代理码元。
 *
 * Run: node kernel/tests/iter-r3-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  REUSE_RECEIPT_MAX_CHARS,
  bodyHashOf,
  buildReuseReceipt,
  catalogConfigOf,
  catalogDigestOf,
  catalogSnapshotOf,
  createSkill,
  readSkill,
  resetSkillSessions,
  skillAnchorsOf,
  skillCatalogUsageOf,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r3-wb-')), '.exp')

/** 代理对切半检测：孤立高代理或孤立低代理。 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

const sizeOf = (value) => JSON.stringify(value).length

const draft = (over = {}) => ({
  slug: 'r3-wb-alpha',
  name: 'R3 白盒技能',
  description: 'R3 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r3wb'],
  derivedFrom: ['ex_a'],
  procedure: '- 步骤',
  body: '# 何时用\n\n## 做法\n- 一\n',
  ...over,
})

/** 建技能并读回正文（走真实 SKILL.md 落盘/读回）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  const body = readSkill(path.join(skillsRootOf(dataDir), made.slug)).body
  return { ...made, body }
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

/* -------------------------------------------------------------------------- */
/* 1. 锚点：围栏长度/类型语义 + 行分隔符 + 表格/重复/中英混排                    */
/* -------------------------------------------------------------------------- */

await check('1 skillAnchorsOf：围栏长度与类型语义（4bt 开栏不被 3bt 关、~ 与 ` 不互关、未闭合吞后文、4 空格缩进非围栏）+ tab/无空格/H1·H3·H4 + 表格/重复/中英混排/孤立 CR/limit=1', async () => {
  resetSkillSessions()

  // ① 4 反引号开栏：内部 3 反引号行不得收栏，4 反引号才收；围栏内 `##` 不是标题。
  assert.deepEqual(
    skillAnchorsOf('## 一\n\n````md\n## 内\n```\n## 仍内\n````\n\n## 二\n', 10),
    ['## 一', '## 二'],
    '4 反引号开栏内的 3 反引号行不得收栏（CommonMark 围栏长度语义）：围栏里的 ## 与「仍内」都不得进锚点',
  )

  // ② `~` 围栏与 `` ` `` 围栏不互相关闭。
  assert.deepEqual(
    skillAnchorsOf('## 一\n~~~\n## 内\n```\n## 仍内\n~~~\n## 二\n', 10),
    ['## 一', '## 二'],
    '~~~ 围栏内的 ``` 行不得收栏；反引号围栏里的 ~~~ 行同理',
  )

  // ③ 未闭合围栏：其后整段按代码处理，标题全部作废（不得把代码里的 ## 当步骤锚点）。
  assert.deepEqual(
    skillAnchorsOf('## 一\n```js\n## 内\n## 也内\n', 10),
    ['## 一'],
    '未闭合围栏之后的 ## 行属于代码内容，不得进锚点',
  )

  // ④ 4 空格缩进是缩进代码块，不是围栏：它不吞后文标题。
  assert.deepEqual(
    skillAnchorsOf('## 一\n    ```\n## 二\n', 10),
    ['## 一', '## 二'],
    '≤3 空格缩进才是围栏；4 空格缩进是缩进代码块，其后 ## 仍是标题',
  )

  // ⑤ 分隔符与标题层级：tab 分隔可识别（输出归一为 `## ` 前缀）、无空格不算标题、H1/H3/H4 不算。
  assert.deepEqual(
    skillAnchorsOf('# 总览\n##\t部署\t\n##无空格\n### 三级\n#### 四级\n## 验收\n', 10),
    ['## 部署', '## 验收'],
    '二级标题必须 `##` + 空白；H1/H3/H4 与 `##无空格` 都不是二级标题',
  )

  // ⑥ 表格行 + 重复标题（不去重）+ 中英混排（原文保留）。
  assert.deepEqual(
    skillAnchorsOf('| 列 | 值 |\n| --- | --- |\n| ## 表内 | x |\n## 部署\n- 一\n## Deploy / 部署（v2）\n- 二\n## 部署\n- 三\n', 10),
    ['## 部署', '## Deploy / 部署（v2）', '## 部署'],
    '表格单元格里的 ## 不是标题；重复二级标题按出现次序保留两条（不去重）；中英混排按原文',
  )

  // ⑦ 孤立 CR（老 Mac）也是行分隔符，标题不得丢。
  assert.deepEqual(skillAnchorsOf('## 一\r正文\r## 二\r', 10), ['## 一', '## 二'], '孤立 CR 行分隔下仍要抽得出锚点')

  // ⑧ limit=1 只取第一条；锚点内不得含换行。
  const limited = skillAnchorsOf('## 甲\n## 乙\n## 丙\n', 1)
  assert.deepEqual(limited, ['## 甲'], 'limit=1 只给第一条')
  for (const anchor of skillAnchorsOf('## 甲\n## 乙\n', 10)) {
    assert.ok(!/[\r\n]/u.test(anchor), '锚点内不得含换行')
  }
})

/* -------------------------------------------------------------------------- */
/* 2. bodyHashOf：独立 sha256 预言机 + 零归一化                                  */
/* -------------------------------------------------------------------------- */

await check('2 bodyHashOf：逐条等于 sha256(body) 前 16 位（零归一化），且 NFC↔NFD/tab↔空格/全角↔半角空格/尾随换行/孤立 CR 两两不同；NFD 变化触发 regive/body-changed', async () => {
  resetSkillSessions()
  const oracle = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16)
  const lf = '# 何时用\n\n## 做法\n- 一\n'
  const variants = {
    lf,
    crlf: '# 何时用\r\n\r\n## 做法\r\n- 一\r\n',
    loneCr: '# 何时用\r\r## 做法\r- 一\r',
    trailingSpace: '# 何时用\n\n## 做法\n- 一 \n',
    trailingNewline: '# 何时用\n\n## 做法\n- 一\n\n',
    bom: '\uFEFF# 何时用\n\n## 做法\n- 一\n',
    nfc: 'café',
    nfd: 'cafe\u0301',
    tabSep: '- 一\t二',
    spaceSep: '- 一 二',
    ideographicSpace: '- 一\u3000二',
  }
  // 计划书 §3.6：bodyHash = 正文 sha256 前 16 位 → 必须与独立计算的 sha256 完全一致（不得先 trim/归一化）。
  for (const [name, text] of Object.entries(variants)) {
    assert.equal(bodyHashOf(text), oracle(text), `bodyHashOf(${name}) 必须等于 sha256 前 16 位（零归一化）`)
    assert.match(bodyHashOf(text), /^[0-9a-f]{16}$/u, `${name} 必须是 16 位十六进制`)
  }
  const baseline = bodyHashOf(lf)
  for (const name of Object.keys(variants)) {
    if (name === 'lf') continue
    assert.notEqual(bodyHashOf(variants[name]), baseline, `${name} 与 LF 基准必须不同（方向安全：宁可重给一次全文）`)
  }
  assert.notEqual(bodyHashOf(variants.nfc), bodyHashOf(variants.nfd), 'NFC/NFD 不得被静默视为同一版正文')
  assert.notEqual(bodyHashOf(variants.tabSep), bodyHashOf(variants.spaceSep), 'tab 与空格不得等值')
  assert.notEqual(bodyHashOf(variants.ideographicSpace), bodyHashOf(variants.spaceSep), '全角空格与半角空格不得等值')

  // 三态后果：Unicode 归一化变化 → regive/body-changed（不得沿用旧正文给复用回执）。
  const first = skillGiveDecision({ sessionId: 'r3-hash-unicode', slug: 'r3-hash', body: variants.nfc })
  assert.equal(first.state, 'first')
  assert.equal(first.bodyHash, oracle(variants.nfc))
  const changed = skillGiveDecision({ sessionId: 'r3-hash-unicode', slug: 'r3-hash', body: variants.nfd })
  assert.equal(changed.state, 'regive', 'NFC→NFD 必须重给全文')
  assert.equal(changed.reason, 'body-changed')
  assert.equal(changed.entry.giveCount, 2)
  const back = skillGiveDecision({ sessionId: 'r3-hash-unicode', slug: 'r3-hash', body: variants.nfc })
  assert.equal(back.bodyHash, first.bodyHash, '回到同一字节正文必须回到同一 hash')
})

/* -------------------------------------------------------------------------- */
/* 3. catalogDigestOf：生产路径的顺序不变性 + 规范化不可注入                       */
/* -------------------------------------------------------------------------- */

await check('3 catalogDigestOf：注册表 Map 的 LRU 移位（复用把条目移到末尾）不改变目录 digest（快照按 name 码元序排序），裸输入重排会变 digest，单条 description 伪造条目边界不得撞 digest', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  for (const slug of ['aaa', 'BBB', '中中']) {
    makeSkill(dataDir, { slug, name: slug, description: `描述-${slug}` })
  }

  const state = skillSessionOf('r3-cat-order', {})
  for (const slug of ['中中', 'aaa', 'BBB']) state.skills.set(slug, { name: slug })
  const snapshotA = catalogSnapshotOf(state, dataDir, {})
  const digestA = catalogDigestOf(snapshotA)

  // 码元序（大小写敏感）：大写在前、中文在后，与 locale 无关 → 换机器不误判变更。
  const names = snapshotA.entries.map((entry) => entry.name)
  assert.deepEqual(names, ['engram:BBB', 'engram:aaa', 'engram:中中'], '目录条目按 name 码元序排列（locale 无关）')
  assert.deepEqual(names, names.slice().sort(), '排序必须是 JS 默认码元序，不得用 locale 排序')

  // 复用命中会把条目 delete+set 到 Map 末尾（§3.4）；目录内容与 digest 都不得因此变化。
  state.skills.delete('aaa')
  state.skills.set('aaa', { name: 'aaa' })
  assert.notDeepEqual([...state.skills.keys()], ['中中', 'aaa', 'BBB'], '前置条件：Map 顺序确实变了')
  const snapshotB = catalogSnapshotOf(state, dataDir, {})
  assert.deepEqual(snapshotB.entries, snapshotA.entries, 'Map 顺序变化不得改变目录条目')
  assert.deepEqual(snapshotB.bodyHashes, snapshotA.bodyHashes, 'Map 顺序变化不得改变 bodyHashes 对齐')
  assert.equal(catalogDigestOf(snapshotB), digestA, 'LRU 移位不得让 digest 变化（否则复用一次就整份重发目录）')

  // 另一会话以不同插入序建立同一集合 → 同 digest。
  const other = skillSessionOf('r3-cat-order-2', {})
  for (const slug of ['BBB', '中中', 'aaa']) other.skills.set(slug, { name: slug })
  assert.equal(catalogDigestOf(catalogSnapshotOf(other, dataDir, {})), digestA, '同集合不同插入序必须同 digest')

  // 裸输入（绕过快照排序）重排 → digest 变：方向安全，计划书 §1.3 未要求集合语义。
  const a = { name: 'engram:a', description: '描述 A' }
  const b = { name: 'engram:b', description: '描述 B' }
  const ordered = catalogDigestOf({ entries: [a, b], bodyHashes: ['1', '2'] })
  assert.equal(catalogDigestOf({ entries: [{ ...a }, { ...b }], bodyHashes: ['1', '2'] }), ordered, '同序同集合必须同 digest')
  assert.notEqual(catalogDigestOf({ entries: [b, a], bodyHashes: ['2', '1'] }), ordered, '裸输入重排必须变 digest')

  // 规范化不可注入：单条 entry 的 description 里伪造条目边界，不得与两条真实条目同 digest。
  const injected = catalogDigestOf({
    entries: [{ name: 'engram:a', description: 'x"]\n["engram:b","描述 B' }],
    bodyHashes: ['1', '2'],
  })
  assert.notEqual(injected, ordered, 'description 里的引号/换行不得伪造出第二条目边界（JSON 化后仍可区分）')
})

/* -------------------------------------------------------------------------- */
/* 4. maxGiven=0/1 的淘汰分支（写入路径行为）                                    */
/* -------------------------------------------------------------------------- */

await check('4 maxGiven=0/1：0/负/NaN 回落 5；maxGiven=1 时 regive 不自淘汰、reuse 不淘汰、5→1 降额后下一次写入才裁剪、catalogSize 与注册表同步', async () => {
  resetSkillSessions()
  const session = fakeSession(10, [10])
  const visible = new Set([10])

  // 边界回落：0/负数/NaN 视为未设置 → 默认 5（不得变成「永不淘汰」或「恒丢」）。
  assert.equal(skillSessionOf('r3-max-0', { maxGiven: 0 }).maxGiven, 5, 'maxGiven=0 回落默认 5')
  assert.equal(skillSessionOf('r3-max-neg', { maxGiven: -2 }).maxGiven, 5, 'maxGiven<0 回落默认 5')
  assert.equal(skillSessionOf('r3-max-nan', { maxGiven: Number.NaN }).maxGiven, 5, 'maxGiven=NaN 回落默认 5')
  assert.equal(catalogConfigOf({ catalogMaxSkills: 0 }).maxSkills, 5, 'catalogMaxSkills=0 同样回落 5')
  assert.equal(catalogConfigOf({ catalogMaxSkills: 1 }).maxSkills, 1)

  // maxGiven=1 + regive（同 slug 正文变）：不得把自己淘汰掉。
  const giveOne = (sessionId, slug, body) => skillGiveDecision({ sessionId, session, slug, body, visible, maxGiven: 1 })
  assert.equal(giveOne('r3-max1-regive', 'a', 'A').state, 'first')
  const regive = giveOne('r3-max1-regive', 'a', 'A2')
  assert.equal(regive.state, 'regive')
  assert.equal(regive.reason, 'body-changed')
  assert.equal(regive.entry.giveCount, 2)
  const afterRegive = skillSessionOf('r3-max1-regive', { maxGiven: 1 })
  assert.deepEqual([...afterRegive.skills.keys()], ['a'], 'regive 不得把自己淘汰（旧条 = 本条时不得删）')
  assert.equal(afterRegive.skills.size, 1)

  // maxGiven=1 + reuse：不写新条目、不触发淘汰，注册表恒 1 条。
  const reuse = giveOne('r3-max1-reuse', 'a', 'A')
  assert.equal(reuse.state, 'first')
  const reused = skillGiveDecision({ sessionId: 'r3-max1-reuse', session, slug: 'a', body: 'A', visible, maxGiven: 1 })
  assert.equal(reused.state, 'reuse', '可见面内的第二次命中按复用')
  assert.equal(reused.entry.reuses, 1)
  assert.equal(skillSessionOf('r3-max1-reuse', { maxGiven: 1 }).skills.size, 1, '复用不新增条目')

  // 5→1 降额：调用方切换上限后，下一次写入才裁剪到 1（不是立刻缩表）。
  for (let index = 0; index < 5; index += 1) {
    skillGiveDecision({ sessionId: 'r3-max-shrink', session, slug: `k${index}`, body: `b${index}` })
  }
  assert.equal(skillSessionOf('r3-max-shrink', {}).skills.size, 5, '前置条件：默认上限 5 已填满')
  assert.equal(skillSessionOf('r3-max-shrink', { maxGiven: 1 }).maxGiven, 1, '切换上限立即生效于 maxGiven')
  skillGiveDecision({ sessionId: 'r3-max-shrink', session, slug: 'k9', body: 'b9', maxGiven: 1 })
  const shrunk = skillSessionOf('r3-max-shrink', { maxGiven: 1 })
  assert.equal(shrunk.skills.size, 1, '降额后的下一次写入必须裁剪到 1')
  assert.deepEqual([...shrunk.skills.keys()], ['k9'], '留下的是本次写入的条目')

  // catalogSize 与注册表同步（usage 的 catalogSize 不得虚报）。
  assert.equal(skillCatalogUsageOf('r3-max-shrink', { catalogMaxSkills: 1 }).catalogSize, 1)
  assert.equal(skillCatalogUsageOf('r3-max-shrink', { catalogMaxSkills: 1 }).catalogSize, shrunk.skills.size)
})

/* -------------------------------------------------------------------------- */
/* 5. 会话表 >128：业务入口驱动的淘汰与容量上限                                  */
/* -------------------------------------------------------------------------- */

await check('5 会话表：业务入口（skillGiveDecision/skillCatalogUsageOf）驱动 131 个会话仍 ≤128，最早创建者被淘汰、复用不救回位置、被淘汰者重建为空桶、峰值不越界', async () => {
  resetSkillSessions()
  assert.equal(skillSessionRegistry.size, 0)
  const session = fakeSession(10, [10])

  let peak = 0
  for (let index = 0; index < 131; index += 1) {
    skillGiveDecision({ sessionId: `r3-reg-${index}`, session, slug: `k-${index}`, body: `body-${index}` })
    skillCatalogUsageOf(`r3-reg-${index}`, {})
    peak = Math.max(peak, skillSessionRegistry.size)
  }
  assert.ok(peak <= 128, `会话表峰值不得越界（实测峰值 ${peak}，上限 128）`)
  assert.equal(skillSessionRegistry.size, 128, '单进程会话表硬上限 128（不随长跑增长）')
  assert.equal(skillSessionRegistry.has('r3-reg-0'), false, '最早创建的 3 个会话被淘汰')
  assert.equal(skillSessionRegistry.has('r3-reg-1'), false)
  assert.equal(skillSessionRegistry.has('r3-reg-2'), false)
  assert.equal(skillSessionRegistry.has('r3-reg-3'), true, '第 4 个会话保留')
  assert.equal(skillSessionRegistry.has('r3-reg-130'), true, '最新会话保留')

  // 复用不救回被淘汰位置：访问已存在会话不算新建，也不刷新淘汰顺序。
  const touched = skillSessionOf('r3-reg-3', {})
  assert.equal(touched.skills.size, 1, '前置条件：r3-reg-3 仍在表内且有 1 条技能')
  skillCatalogUsageOf('r3-reg-3', {})
  skillGiveDecision({ sessionId: 'r3-reg-131', session, slug: 'k-new', body: 'body-new' })
  assert.equal(skillSessionRegistry.has('r3-reg-3'), false, '复用/访问不得把老会话刷成「最新」，淘汰仍按最早创建')
  assert.equal(skillSessionRegistry.size, 128)

  // 被淘汰者重建：空桶（不残留旧技能），usage 的 catalogSize 归 0。
  const revived = skillSessionOf('r3-reg-0', {})
  assert.equal(revived.skills.size, 0, '被淘汰后重新出现的会话必须是空桶（不残留旧技能）')
  assert.deepEqual(skillCatalogUsageOf('r3-reg-0', {}), { catalog: true, catalogSize: 0 })
  assert.equal(skillSessionRegistry.size, 128, '重建不得突破上限')

  // 同会话高频访问不增长（表里只占一格）。
  resetSkillSessions()
  for (let index = 0; index < 400; index += 1) skillSessionOf('r3-reg-same', {})
  assert.equal(skillSessionRegistry.size, 1, '同一会话 400 次访问只占一格')
})

/* -------------------------------------------------------------------------- */
/* 6. buildReuseReceipt：收紧阶梯与语义不变量                                    */
/* -------------------------------------------------------------------------- */

await check('6 buildReuseReceipt：slug 0→140 全扫 ≤400；条数 3→2→1→0 单向、单条只在 60/48/40/32/24/18/12/8 阶梯、减条数后单条上限回升（8→12）、note 三档先后不倒退、超长 skillFile 只截尾不提前清空、turn/chars 原值不变、缺省输入合规', async () => {
  resetSkillSessions()
  const bigAnchors = ['## ' + '甲'.repeat(500), '## ' + '乙'.repeat(500), '## ' + '丙'.repeat(500)]
  const longPath = `C:/${'目录名/'.repeat(200)}SKILL.md`
  const ladder = [60, 48, 40, 32, 24, 18, 12, 8]
  const rows = []
  for (let length = 0; length <= 140; length += 1) {
    const slug = 's'.repeat(length)
    const receipt = buildReuseReceipt({
      slug,
      entry: { turn: 3, chars: 5000, giveCount: 4, anchors: bigAnchors },
      skillFile: longPath,
    })
    rows.push({
      length,
      slug,
      receipt,
      size: sizeOf(receipt),
      count: receipt.anchors.length,
      cap: receipt.anchors.length > 0 ? receipt.anchors[0].length : null,
      fileLength: receipt.reused.skillFile === '' ? 0 : receipt.reused.skillFile.length,
      noteKind: 'note' in receipt ? (receipt.note.startsWith('第 ') ? 'short' : 'min') : 'none',
      hasGiveCount: 'giveCount' in receipt.reused,
    })
    assert.ok(rows[rows.length - 1].size <= REUSE_RECEIPT_MAX_CHARS, `slugLen=${length} 回执突破 400 字硬上限：${rows[rows.length - 1].size}`)
  }

  // 段划分：条数只在一处单向下降（3→2→1→0），不来回跳。
  const segments = []
  for (const row of rows) {
    if (segments.length === 0 || segments[segments.length - 1].count !== row.count) {
      segments.push({ count: row.count, rows: [] })
    }
    segments[segments.length - 1].rows.push(row)
  }
  assert.deepEqual(segments.map((segment) => segment.count), [3, 2, 1, 0], '锚点条数必须单向 3→2→1→0 下降')
  assert.equal(segments.length, 4, '条数不得在 3/2/1/0 之间来回跳')

  // 3 条档内的单条上限序列（60 档因长路径 + 长 slug 不成立，故从 48 起；其余逐级收紧）。
  const capsOfThree = []
  for (const row of segments[0].rows) {
    if (capsOfThree[capsOfThree.length - 1] !== row.cap) capsOfThree.push(row.cap)
  }
  assert.deepEqual(capsOfThree, [48, 40, 32, 24, 18, 12, 8], '3 条时单条按 48→40→32→24→18→12→8 逐级收紧')
  for (const row of rows) {
    for (const anchor of row.receipt.anchors) {
      assert.ok(ladder.includes(anchor.length), `单条锚点长度 ${anchor.length} 不在收紧阶梯 ${JSON.stringify(ladder)} 内`)
    }
  }

  // 减少条数后单条上限允许回升（先短锚点保条数，最后才减条数）。
  const lastOfThree = segments[0].rows[segments[0].rows.length - 1]
  const firstOfTwo = segments[1].rows[0]
  const lastOfTwo = segments[1].rows[segments[1].rows.length - 1]
  const firstOfOne = segments[2].rows[0]
  assert.equal(lastOfThree.cap, 8, '3 条档的末档是 8 字')
  assert.equal(firstOfTwo.cap, 12, '降到 2 条后单条上限从 8 回升到 12（条数少了，单条可以更长）')
  assert.equal(firstOfOne.cap, 12, '降到 1 条后单条上限同样可从 8 回升')
  assert.ok(firstOfTwo.cap > lastOfThree.cap, '单条上限必须能回升（否则是「先丢条数」而非「先短锚点」）')
  assert.ok(firstOfOne.cap > lastOfTwo.cap, '2→1 时同样成立')

  // note 三档先后不倒退：short → min → 无 note（区间互不重叠）。
  const lastShort = rows.filter((row) => row.noteKind === 'short').pop()
  const firstMin = rows.find((row) => row.noteKind === 'min')
  const firstNone = rows.find((row) => row.noteKind === 'none')
  assert.ok(lastShort !== undefined && firstMin !== undefined && firstNone !== undefined, '前置条件：三档 note 都要出现')
  assert.ok(lastShort.length < firstMin.length, 'noteShort 全部早于 noteMin（不得先压最短再退回长档）')
  assert.ok(firstMin.length < firstNone.length, 'noteMin 全部早于「删 note」（删 note 只能发生在最后）')
  assert.equal(rows.filter((row) => row.noteKind === 'short').every((row) => row.count === 3), true, 'noteShort 期间锚点仍是 3 条')

  // 只要 note 还在，就必须保留「对不上锚点就重取」的硬指引与 slug。
  for (const row of rows) {
    if (row.noteKind === 'none') continue
    assert.ok(row.receipt.note.includes('load:true'), `slugLen=${row.length} 的 note 丢了 load:true 重取指引`)
    assert.ok(row.receipt.note.includes(`skill:'${row.slug}'`), `slugLen=${row.length} 的 note 丢了 slug`)
  }

  // 超长 skillFile 只截尾部 80 字，不得在还有 3/2 条锚点时提前清空。
  for (const row of rows) {
    if (row.count >= 2) assert.equal(row.fileLength, 80, `slugLen=${row.length} 在 ${row.count} 条锚点时不得提前清空 skillFile`)
  }
  const firstEmptyFile = rows.find((row) => row.fileLength === 0)
  assert.equal(firstEmptyFile.count, 1, 'skillFile 首次清空时锚点已降到 1 条')
  for (const row of rows.filter((item) => item.noteKind === 'none')) {
    assert.equal(row.count, 0, '删 note 只能发生在锚点全丢之后')
    assert.equal(row.fileLength, 0, '删 note 时 skillFile 必须已清空')
  }

  // 每级收紧都不得改写 reused 的原始记账值，也不得保留 giveCount（第①档就丢）。
  for (const row of rows) {
    assert.equal(row.receipt.reused.turn, 3, 'turn 原值不得被收紧改写')
    assert.equal(row.receipt.reused.chars, 5000, 'chars 原值不得被收紧改写')
    assert.equal(row.hasGiveCount, false, `slugLen=${row.length} 需要收紧却没先丢 giveCount`)
  }

  // 缺省/非法输入：仍合规，锚点为 []、turn/chars 归一为 0。
  const empty = buildReuseReceipt({ slug: 's', entry: {} })
  assert.deepEqual(empty.anchors, [])
  assert.equal(empty.reused.turn, 0)
  assert.equal(empty.reused.chars, 0)
  assert.ok(sizeOf(empty) <= REUSE_RECEIPT_MAX_CHARS)
  assert.ok(empty.note.includes('load:true'), '缺省输入也要保留重取指引')
  const invalid = buildReuseReceipt({ slug: 's', entry: { turn: 'x', chars: 'y', anchors: null } })
  assert.equal(invalid.reused.turn, 0, '非法 turn 归一为 0')
  assert.equal(invalid.reused.chars, 0, '非法 chars 归一为 0')
  assert.deepEqual(invalid.anchors, [], 'anchors=null 归一为 []')
  const noEntry = buildReuseReceipt({})
  assert.equal(noEntry.skill, '')
  assert.ok(sizeOf(noEntry) <= REUSE_RECEIPT_MAX_CHARS)
})

/* -------------------------------------------------------------------------- */
/* 7. 代理对（emoji）：目录描述 / 硬兜底 slug / skillFile 尾部窗口                */
/* -------------------------------------------------------------------------- */

await check('7 代理对：目录描述截断（cap 3~40）与硬兜底 slug 不切半个字符；超长 skillFile 尾部 80 字窗口不得切出孤立代理码元', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const emojiDescription = 'a😀'.repeat(300)
  const made = makeSkill(dataDir, { slug: 'r3-emoji', name: 'Emoji', description: emojiDescription })
  const state = skillSessionOf('r3-emoji-cat', {})
  state.skills.set(made.slug, { name: made.slug })

  // ① 目录描述截断（clipCatalogDescription 路径）：cap 覆盖 3~40，逐个不得切半、不得超 cap、截断必带省略号。
  const problems = []
  for (let cap = 3; cap <= 40; cap += 1) {
    const description = catalogSnapshotOf(state, dataDir, { catalogDescriptionChars: cap }).entries[0].description
    if (description.length > cap) problems.push(`cap=${cap} 超长：${description.length}`)
    if (LONE_SURROGATE.test(description)) problems.push(`cap=${cap} 切出孤立代理码元：${JSON.stringify(description)}`)
    if (!description.endsWith('…')) problems.push(`cap=${cap} 截断后缺省略号`)
    if (!emojiDescription.startsWith(description.slice(0, -1))) problems.push(`cap=${cap} 截断结果不是原描述前缀`)
  }
  assert.deepEqual(problems, [], `目录描述截断在 emoji 上出错：\n${problems.join('\n')}`)

  // ② 硬兜底截断超长 slug（含 emoji）：≤400 且不得切出孤立代理码元（序列化长度自校正）。
  for (let prefix = 0; prefix <= 3; prefix += 1) {
    const slug = 'a'.repeat(prefix) + '😀'.repeat(500)
    const receipt = buildReuseReceipt({
      slug,
      entry: { turn: 1, chars: 10, giveCount: 1, anchors: ['## 甲', '## 乙', '## 丙'] },
      skillFile: 'C:/x/SKILL.md',
    })
    assert.ok(sizeOf(receipt) <= REUSE_RECEIPT_MAX_CHARS, `prefix=${prefix} 硬兜底后仍超 400：${sizeOf(receipt)}`)
    assert.ok(!LONE_SURROGATE.test(receipt.skill), `prefix=${prefix} 硬兜底把 emoji slug 切成孤立代理码元`)
    assert.ok(slug.startsWith(receipt.skill), `prefix=${prefix} 截断后的 slug 必须是原 slug 的前缀`)
  }

  // ③ 超长 skillFile 只留尾部 79 字 + 省略号：尾部窗口起点落在代理对中间时不得切出孤立码元。
  //    路径尾部补 x 逐个错位 0..8，覆盖窗口起点的各种对齐。
  const longAnchors = ['## ' + '甲'.repeat(500), '## ' + '乙'.repeat(500), '## ' + '丙'.repeat(500)]
  const fileProblems = []
  for (let offset = 0; offset <= 8; offset += 1) {
    const skillFile = `C:/${'目录😀/'.repeat(40)}${'x'.repeat(offset)}SKILL.md`
    const receipt = buildReuseReceipt({
      slug: 's',
      entry: { turn: 1, chars: 10, giveCount: 1, anchors: longAnchors },
      skillFile,
    })
    const kept = receipt.reused.skillFile
    if (kept !== '' && kept.length !== 80) fileProblems.push(`offset=${offset} 尾部长度 ${kept.length} ≠ 80`)
    if (LONE_SURROGATE.test(kept)) {
      fileProblems.push(
        `offset=${offset} 尾部窗口切出孤立代理码元（期望：按字符边界收口）：${JSON.stringify(kept.slice(0, 6))}…`,
      )
    } else if (kept !== '' && !skillFile.endsWith(kept.slice(1)) && !skillFile.endsWith(kept)) {
      fileProblems.push(`offset=${offset} 尾部不是原路径后缀：${JSON.stringify(kept.slice(0, 6))}…`)
    }
  }
  assert.deepEqual(
    fileProblems,
    [],
    `超长 skillFile 的尾部 80 字窗口在代理对（emoji 目录名）上切错了字符：\n${fileProblems.join('\n')}`,
  )
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
