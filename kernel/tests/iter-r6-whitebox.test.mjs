/**
 * 迭代 R6 · 白盒（函数与分支级）：单会话技能目录 V2（P0/P1）
 *
 * 本轮 7 条，判据来自计划书 §3.1–§3.6 与实现注释；与既有 iter-whitebox（16 条）及
 * R2–R5 白盒的落点不同，这里只做**新断言**：
 * 1. skillAnchorsOf：表格行/单元格、标题层级（H1/H3/H4/无空格 `##标题`）、制表符分隔、
 *    空标题、围栏嵌套（`~` 围栏里的 ``` 不关栏、4 反引号围栏里的 3 反引号不关栏、
 *    反引号围栏的 info string 含反引号时不算开栏）、重复标题 + maxChars 代理对；
 * 2. bodyHashOf 的「归一层」：指纹函数本身不归一（CRLF/LF、行尾空格、BOM 都敏感），
 *    但 readSkill 经 parseFrontmatter 把 CRLF 归一成 LF——用真实 SKILL.md 文件证明，
 *    并验证归一后的正文不会误触发「重给全文」；
 * 3. catalogDigestOf：条目顺序敏感（对齐换序必变）、分隔符注入不歧义（换行/`"],["`）、
 *    已知不可达歧义（bodyHashes 逗号拼接）、64 位十六进制，以及 catalogSnapshotOf
 *    按 name 排序把「注册表插入顺序/复用移位」归一掉（不误判变更）；
 * 4. maxGiven=0/1：非法值回落不踢已有条目、运行中缩小 maxGiven 只在下一次给定时裁剪、
 *    maxGiven=1 时复用/重给都不自淘汰、catalogMaxSkills=1 取排序首条；
 * 5. 会话表 128：sessionId 归一（trim/空/null/数字）、**已存在会话再次访问不改 FIFO 顺序**
 *    （不是 LRU）、300 会话长跑每步 size ≤128、淘汰对象离表、总条目受 128×maxGiven 约束；
 * 6. buildReuseReceipt：用两族输入扫 slug 长度，逐档验证「每步只放松一个旋钮」的收紧阶梯
 *    （丢 giveCount → noteShort → 锚点 60 → skillFile 尾窗 → 48/40/32 → noteMin →
 *    24/18/12/8 → 条数 3→2→1 → 清 skillFile → 丢锚点 → 删 note），以及条数下降时单条
 *    恢复更长的分支；上一档恰好 400（含边界）；
 * 7. clipChars 代理对：经三个真实调用点触达——目录描述截断（300）、锚点 maxChars、
 *    回执 skillFile 尾窗（起点落在低代理时整字符纳入、不加省略号），全程无孤立代理、
 *    无 U+FFFD、可 UTF-8 落盘读回。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由测试自建。
 * Run: node kernel/tests/iter-r6-whitebox.test.mjs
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
  readSkill,
  readSkillBySlug,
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

/** 代理对切半检测（高代理后不跟低代理，或低代理前没有高代理）。 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u
/** JSON.stringify 会把孤立代理转义成 `\udXXX`（合法代理对不会被转义）。 */
const JSON_LONE_SURROGATE = /\\u[dD][89abAB][0-9a-fA-F]{2}/u
const sizeOf = (value) => JSON.stringify(value).length

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6w-')), '.exp')

/** 手写一个技能目录（可控 BOM/CRLF/行尾空格；createSkill 会 trim 正文两端，不适用）。 */
function writeSkillDir(dataDir, slug, text) {
  const dir = path.join(skillsRootOf(dataDir), slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text, 'utf8')
  fs.writeFileSync(path.join(dir, 'skill.json'), JSON.stringify({ id: slug }), 'utf8')
  return dir
}

/** 连续事件的假会话：0..seq-1 每条都有事件（真实日志连续，反扫遇空洞会 break）。 */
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

const give = (options) => skillGiveDecision(options)

/* -------------------------------------------------------------------------- */
/* 1. 锚点抽取：表格 / 标题层级 / 围栏嵌套 / 制表符 / 空标题 / 重复标题           */
/* -------------------------------------------------------------------------- */

await check('1 skillAnchorsOf：表格与单元格里的 ##、H1/H3/H4 与无空格 ##标题 都不冒充二级标题；~ 围栏不被 ``` 关闭、4 反引号围栏不被 3 反引号关闭、info 含反引号的围栏不算开栏；制表符分隔的标题可抽、空标题跳过、重复标题按次序、maxChars 不切代理对', async () => {
  resetSkillSessions()
  const body = [
    '| 列A | 列B |',
    '| --- | --- |',
    '| ## 单元格里的伪标题 | x |',
    '',
    '# 一级标题',
    '### 三级标题',
    '#### 四级标题',
    '##无空格标题（不是 ATX 标题）',
    '## 真一',
    '##\t制表符标题',
    '## ',
    '',
    '~~~md',
    '## 波浪围栏伪标题A',
    '```',
    '## 波浪围栏伪标题B',
    '~~~',
    '## 真二',
    '',
    '````',
    '## 四反引号围栏伪标题',
    '```',
    '````',
    '## 真三',
    '',
    '``` js`x',
    '## info含反引号后面的真标题',
    '```',
    '',
    '## 重复',
    '## 重复',
    '## 重复',
  ].join('\n')

  const all = skillAnchorsOf(body, 9)
  assert.deepEqual(
    all,
    ['## 真一', '## 制表符标题', '## 真二', '## 真三', '## info含反引号后面的真标题'],
    '只认行首 ATX 二级标题；围栏内（含嵌套/不等长围栏）与表格行一律不算',
  )
  assert.equal(all.includes('## 单元格里的伪标题'), false, '表格单元格里的 ## 不得成为锚点')
  assert.equal(all.some((item) => item.includes('一级') || item.includes('三级') || item.includes('四级')), false, 'H1/H3/H4 不得冒充二级标题')
  assert.equal(all.includes('##无空格标题（不是 ATX 标题）'), false, '`##` 后无空白的行不是标题')
  assert.equal(all.includes('## '), false, '空标题必须跳过')
  assert.equal(all.includes('## 波浪围栏伪标题A'), false, '~ 围栏里的 ## 必须隐藏')
  assert.equal(all.includes('## 波浪围栏伪标题B'), false, '``` 行不能关闭 ~ 围栏（同种标记才关）')
  assert.equal(all.includes('## 四反引号围栏伪标题'), false, '4 反引号围栏里的 3 反引号行不得关栏')
  assert.equal(all.includes('## info含反引号后面的真标题'), true, '反引号围栏的 info 里含反引号 → 该行不是开栏，后面的标题要出来')

  // 默认 3 条 + 制表符分隔标题可抽（前缀统一成 `## `，标题原文保留）。
  assert.deepEqual(skillAnchorsOf(body), ['## 真一', '## 制表符标题', '## 真二'])
  assert.equal(skillAnchorsOf(body)[1], '## 制表符标题', '制表符分隔的标题必须抽到，标题原文保留（前缀规范为 `## `）')

  // 重复标题按出现次序保留（不去重），limit 截断只截条数。
  const dup = ['## 重复', '## 重复', '## 重复', '## 重复'].join('\n')
  assert.deepEqual(skillAnchorsOf(dup), ['## 重复', '## 重复', '## 重复'])
  assert.deepEqual(skillAnchorsOf(dup, 2), ['## 重复', '## 重复'])

  // maxChars 切点落在代理对中间：整字符退让，绝不吐半个 emoji。
  const emojiTitle = `## ${'😀'.repeat(4)}`
  const clipped = skillAnchorsOf(emojiTitle, 1, { maxChars: 7 })[0]
  assert.equal(clipped, '## 😀…', 'cap=7 时切点在高代理前退让，结果必须完整包含第一个 emoji')
  assert.equal(LONE_SURROGATE.test(clipped), false)
  assert.equal(clipped.length <= 7, true)
  assert.ok(emojiTitle.startsWith(clipped.slice(0, -1)), '截断结果必须是原标题前缀')
  assert.equal(LONE_SURROGATE.test(emojiTitle), false, '前置：样本本身是合法字符序列')
})

/* -------------------------------------------------------------------------- */
/* 2. bodyHashOf 的归一层：指纹不归一，读取层归一（真实文件证明）                 */
/* -------------------------------------------------------------------------- */

await check('2 bodyHashOf 与读取层归一：CRLF/LF、行尾空格、BOM 在指纹函数上逐项敏感（不归一），但 readSkill 经 parseFrontmatter 把 CRLF 归一成 LF → 同正文不误触发重给；行尾空格与 BOM 仍使正文变化', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const front = '---\nname: 行尾归一\ndescription: 读取层归一测试\n---\n\n'
  writeSkillDir(dataDir, 'r6-eol-lf', `${front}行一\n行二\n`)
  writeSkillDir(dataDir, 'r6-eol-crlf', `${front}行一\r\n行二\n`)
  writeSkillDir(dataDir, 'r6-eol-cr', `${front}行一\r行二\n`)
  writeSkillDir(dataDir, 'r6-space-keep', `${front}行一 \n行二\n`)
  writeSkillDir(dataDir, 'r6-space-strip', `${front}行一\n行二\n`)
  writeSkillDir(dataDir, 'r6-bom', `\uFEFF${front}行一\n行二\n`)

  const lf = readSkill(path.join(skillsRootOf(dataDir), 'r6-eol-lf'), 'r6-eol-lf')
  const crlf = readSkill(path.join(skillsRootOf(dataDir), 'r6-eol-crlf'), 'r6-eol-crlf')
  const cr = readSkill(path.join(skillsRootOf(dataDir), 'r6-eol-cr'), 'r6-eol-cr')
  const spaceKeep = readSkill(path.join(skillsRootOf(dataDir), 'r6-space-keep'), 'r6-space-keep')
  const spaceStrip = readSkill(path.join(skillsRootOf(dataDir), 'r6-space-strip'), 'r6-space-strip')
  const bom = readSkill(path.join(skillsRootOf(dataDir), 'r6-bom'), 'r6-bom')
  assert.equal(lf.body, '行一\n行二\n', '前置：LF 文件逐字读回')
  assert.equal(crlf.body, '行一\n行二\n', 'readSkill 把 CRLF 归一为 LF（正文渲染同口径）')
  assert.equal(bodyHashOf(lf.body), bodyHashOf(crlf.body), 'CRLF 与 LF 读回来的正文相同，指纹必须相同（不误判正文变化）')
  assert.equal(cr.body, '行一\r行二\n', '孤立 \\r 不在 CRLF 拆行规则里，必须原样保留')
  assert.notEqual(bodyHashOf(cr.body), bodyHashOf(lf.body), '孤立 \\r 与 LF 是不同正文，指纹必须不同')
  assert.equal(spaceKeep.body, '行一 \n行二\n', '前置：行尾空格必须原样保留')
  assert.notEqual(bodyHashOf(spaceKeep.body), bodyHashOf(spaceStrip.body), '行尾空格是正文变化，指纹必须不同（不归一）')
  assert.ok(bom.body.startsWith('\uFEFF---'), 'BOM 文件走「frontmatter 不识别」回退，正文含 BOM+原文件')
  assert.notEqual(bodyHashOf(bom.body), bodyHashOf(lf.body), 'BOM 是正文变化，指纹必须不同（不归一）')

  // 指纹函数本身不归一：同内容在原始字符串上换行符不同 → hash 不同。
  assert.notEqual(bodyHashOf('行一\r\n行二'), bodyHashOf('行一\n行二'), 'bodyHashOf 不做 EOL 归一（归一只发生在 parseFrontmatter）')

  // 三态后果：读回归一后的同行不给全文；行尾空格/BOM 必须重给。
  const session = fakeSession(10, [10])
  const visible = new Set([10])
  const giveBody = (body) => give({ sessionId: 'r6-hash-norm', session, slug: 'r6-hash-skill', body, visible })
  assert.equal(giveBody(lf.body).state, 'first')
  assert.equal(giveBody(crlf.body).state, 'reuse', 'CRLF/LF 经读取层归一后正文相同 → 复用（方向安全，不误重给）')
  const spaced = giveBody(spaceKeep.body)
  assert.equal(spaced.state, 'regive')
  assert.equal(spaced.reason, 'body-changed', '行尾空格变化必须重给全文')
  const bommed = giveBody(bom.body)
  assert.equal(bommed.state, 'regive')
  assert.equal(bommed.reason, 'body-changed', 'BOM 变化必须重给全文')

  // 目录指纹同口径：LF/CRLF 同 digest（不补发），BOM/行尾空格变 digest（补发）。
  const digestOfBody = (body) => catalogDigestOf({ entries: [{ name: 'engram:x', description: 'd' }], bodyHashes: [bodyHashOf(body)] })
  assert.equal(digestOfBody(lf.body), digestOfBody(crlf.body), 'LF/CRLF 归一后目录 digest 不变，不误补发')
  assert.notEqual(digestOfBody(lf.body), digestOfBody(bom.body), 'BOM 变 digest，必须补发替换目录')
  assert.notEqual(digestOfBody(lf.body), digestOfBody(spaceKeep.body), '行尾空格变 digest，必须补发替换目录')
})

/* -------------------------------------------------------------------------- */
/* 3. catalogDigestOf：顺序敏感 / 分隔符注入 / 已知歧义 / 排序归一                */
/* -------------------------------------------------------------------------- */

await check('3 catalogDigestOf：条目与 bodyHashes 对齐换序必变 digest、换行与 "],[" 注入不得与两条目歧义、bodyHashes 逗号拼接是已知不可达歧义、输出 64 位十六进制；catalogSnapshotOf 按 name 排序 → 注册表插入顺序与复用移位都不改 digest', async () => {
  resetSkillSessions()
  const entries = [
    { name: 'engram:aa', description: '描述 A' },
    { name: 'engram:bb', description: '描述 B' },
  ]
  const bodyHashes = ['1111111111111111', '2222222222222222']
  const forward = catalogDigestOf({ entries, bodyHashes })
  const reversed = catalogDigestOf({
    entries: [...entries].reverse(),
    bodyHashes: [...bodyHashes].reverse(),
  })
  assert.notEqual(forward, reversed, '条目（连同 bodyHashes）换序必须变 digest：顺序是目录语义的一部分')
  assert.equal(catalogDigestOf({ entries, bodyHashes }), forward, '同输入同 digest（确定性）')
  assert.match(forward, /^[0-9a-f]{64}$/u, 'digest 必须是 sha256 的 64 位小写十六进制')

  // 分隔符注入：描述里塞进换行 + 伪条目行 / `"],["`，不得与「真的两条目」撞 digest。
  const injectedNewline = catalogDigestOf({
    entries: [{ name: 'engram:aa', description: '描述 A\n- `engram:bb`: 描述 B' }],
    bodyHashes: [bodyHashes[0]],
  })
  const twoEntries = catalogDigestOf({ entries, bodyHashes })
  assert.notEqual(injectedNewline, twoEntries, '描述里的换行 + 伪条目行不得与两条目快照歧义（JSON 元组已转义）')
  const injectedDelimiter = catalogDigestOf({
    entries: [{ name: 'engram:aa",["engram:bb', description: '描述 A' }],
    bodyHashes: [bodyHashes[0]],
  })
  assert.notEqual(injectedDelimiter, twoEntries, 'name 里的 "],[" 不得被拼成两条目')
  assert.notEqual(injectedDelimiter, forward, '注入 name 与正常 name 必须区分')

  // 已知不可达歧义：bodyHashes 用逗号直接拼接，非 16-hex 输入上 ['a,b'] 与 ['a','b'] 同 digest。
  // 生产里 bodyHashOf 恒为 16 位十六进制（不含逗号），该歧义不可达；记录口径，不判缺陷。
  assert.equal(
    catalogDigestOf({ entries: [], bodyHashes: ['a,b'] }),
    catalogDigestOf({ entries: [], bodyHashes: ['a', 'b'] }),
    '已知边界：bodyHashes 逗号拼接在非 16-hex 输入上不可区分（生产不可达）',
  )

  // 排序归一：同一组技能，注册表插入顺序不同、复用移位后，快照条目都按 name 升序且 digest 相同。
  const dataDir = newDataDir()
  const made = ['r6-ord-aaa', 'r6-ord-bbb', 'r6-ord-ccc'].map((slug) => createSkill(dataDir, {
    slug,
    name: slug,
    description: `排序测试 ${slug}`,
    body: `## 做法\n- ${slug}\n`,
  }))
  const session = fakeSession(10, [10])
  const visible = new Set([10])
  const hit = (sessionId, slug) => give({ sessionId, session, slug, body: readSkillBySlug(dataDir, slug).body, visible })
  for (const slug of ['r6-ord-ccc', 'r6-ord-aaa', 'r6-ord-bbb']) hit('r6-ord-s1', slug)
  for (const slug of ['r6-ord-aaa', 'r6-ord-bbb', 'r6-ord-ccc']) hit('r6-ord-s2', slug)
  const snap1 = catalogSnapshotOf(skillSessionOf('r6-ord-s1'), dataDir, {})
  const snap2 = catalogSnapshotOf(skillSessionOf('r6-ord-s2'), dataDir, {})
  assert.deepEqual(snap2.entries.map((entry) => entry.name), ['engram:r6-ord-aaa', 'engram:r6-ord-bbb', 'engram:r6-ord-ccc'], '快照条目必须按 name 升序')
  assert.deepEqual(snap1.entries, snap2.entries, '插入顺序不同不得改变快照条目')
  assert.deepEqual(snap1.bodyHashes, snap2.bodyHashes, 'bodyHashes 必须与条目同序')
  assert.equal(catalogDigestOf(snap1), catalogDigestOf(snap2), '插入顺序不同不得改变 digest（否则每步误补发）')
  assert.deepEqual(made.map((item) => item.slug).sort(), ['r6-ord-aaa', 'r6-ord-bbb', 'r6-ord-ccc'])
  for (let index = 0; index < snap1.entries.length; index += 1) {
    const slug = snap1.entries[index].name.replace(/^engram:/u, '')
    assert.equal(snap1.bodyHashes[index], bodyHashOf(readSkillBySlug(dataDir, slug).body), 'bodyHashes 与条目位置绑定且等于该技能正文指纹')
  }
  hit('r6-ord-s1', 'r6-ord-aaa') // 复用命中会把 aaa 移到 Map 末尾
  const afterReuse = catalogSnapshotOf(skillSessionOf('r6-ord-s1'), dataDir, {})
  assert.deepEqual(afterReuse.entries, snap1.entries, '复用移位只改 Map 顺序，快照条目不变')
  assert.equal(catalogDigestOf(afterReuse), catalogDigestOf(snap1), '复用移位不得改 digest')
})

/* -------------------------------------------------------------------------- */
/* 4. maxGiven=0/1：非法值回落、运行中缩小、复用/重给不自淘汰、目录条数上限        */
/* -------------------------------------------------------------------------- */

await check('4 maxGiven=0/-1：回落 5 且不踢已有条目；运行中把 maxGiven 从 5 缩到 1 只在下一给定时裁剪（skillSessionOf 本身不裁）；maxGiven=1 时复用/连续重给都不自淘汰；catalogMaxSkills=1 取排序首条、非法值回落 5', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const session = fakeSession(10, [10])
  const visible = new Set([10])
  const bodyOf = (slug) => `## 做法\n- ${slug}\n`
  const slugs = ['r6-mg-a', 'r6-mg-b', 'r6-mg-c', 'r6-mg-d', 'r6-mg-e']
  for (const slug of slugs) createSkill(dataDir, { slug, name: slug, description: slug, body: bodyOf(slug) })
  const hit = (slug, extra = {}) => give({ sessionId: 'r6-mg', session, slug, body: bodyOf(slug), visible, ...extra })

  for (const slug of ['r6-mg-a', 'r6-mg-b', 'r6-mg-c']) assert.equal(hit(slug, { maxGiven: 3 }).state, 'first')
  let state = skillSessionOf('r6-mg', { maxGiven: 3 })
  assert.equal(state.skills.size, 3)
  assert.deepEqual([...state.skills.keys()], ['r6-mg-a', 'r6-mg-b', 'r6-mg-c'])

  // maxGiven=0 → positiveInt 回落默认 5；已有 3 条不得被踢，新条目照常进入。
  assert.equal(hit('r6-mg-d', { maxGiven: 0 }).state, 'first')
  state = skillSessionOf('r6-mg', { maxGiven: 0 })
  assert.equal(state.maxGiven, 5, 'maxGiven=0 必须回落默认 5')
  assert.equal(state.skills.size, 4, 'maxGiven=0 不得清掉已有条目')
  for (const slug of ['r6-mg-a', 'r6-mg-b', 'r6-mg-c', 'r6-mg-d']) assert.equal(state.skills.has(slug), true, `maxGiven=0 时 ${slug} 必须还在`)

  // maxGiven 负数同样回落 5：再来 2 条（共 5 条）仍不淘汰。
  assert.equal(hit('r6-mg-e', { maxGiven: -1 }).state, 'first')
  state = skillSessionOf('r6-mg', { maxGiven: -1 })
  assert.equal(state.maxGiven, 5, 'maxGiven=-1 必须回落默认 5')
  assert.equal(state.skills.size, 5, 'maxGiven=-1 不得清掉已有条目')
  for (const slug of ['r6-mg-a', 'r6-mg-b', 'r6-mg-c', 'r6-mg-d', 'r6-mg-e']) assert.equal(state.skills.has(slug), true, `maxGiven=-1 时 ${slug} 必须还在`)

  // 运行中缩小 maxGiven：skillSessionOf 只同步配置，不立即裁剪；下一次给定才裁到 1 条。
  assert.equal(skillSessionOf('r6-mg', { maxGiven: 1 }).skills.size, 5, 'skillSessionOf 只更新 maxGiven，不得立即裁剪')
  assert.equal(hit('r6-mg-f', { maxGiven: 1 }).state, 'first')
  state = skillSessionOf('r6-mg', { maxGiven: 1 })
  assert.equal(state.skills.size, 1, '下一次给定必须按 maxGiven=1 裁到 1 条')
  assert.deepEqual([...state.skills.keys()], ['r6-mg-f'], '保留的是刚给的条目')

  // maxGiven=1 + 复用：不淘汰自己，reuses 自增，giveCount 不变。
  const reused = hit('r6-mg-f', { maxGiven: 1 })
  assert.equal(reused.state, 'reuse')
  assert.equal(reused.entry.reuses, 1)
  assert.equal(reused.entry.giveCount, 1, '复用不得改 giveCount')
  assert.equal(skillSessionOf('r6-mg', { maxGiven: 1 }).skills.size, 1, '复用不得把自己淘汰')
  assert.deepEqual([...skillSessionOf('r6-mg', { maxGiven: 1 }).skills.keys()], ['r6-mg-f'])

  // maxGiven=1 + 连续重给（正文变化）：每次只有 1 条，giveCount 累加，绝不空表。
  let lastBody = bodyOf('r6-mg-f')
  for (let round = 1; round <= 5; round += 1) {
    lastBody = `${lastBody}第 ${round} 轮\n`
    const decided = give({ sessionId: 'r6-mg', session, slug: 'r6-mg-f', body: lastBody, visible, maxGiven: 1 })
    assert.equal(decided.state, 'regive')
    assert.equal(decided.reason, 'body-changed')
    assert.equal(skillSessionOf('r6-mg', { maxGiven: 1 }).skills.size, 1, `第 ${round} 次重给后仍只能有 1 条`)
    assert.equal(decided.entry.giveCount, round + 1, '重给必须累加 giveCount')
  }
  assert.deepEqual([...skillSessionOf('r6-mg', { maxGiven: 1 }).skills.keys()], ['r6-mg-f'])
  assert.equal(skillSessionOf('r6-mg', { maxGiven: 1 }).skills.get('r6-mg-f').bodyHash, bodyHashOf(lastBody))

  // 目录条数上限：catalogMaxSkills=1 取排序首条；0/负数回落 5（3 条全要）。
  const sortedState = skillSessionOf('r6-mg-sorted', { maxGiven: 5 })
  for (const slug of ['r6-mg-c', 'r6-mg-a', 'r6-mg-b']) {
    give({ sessionId: 'r6-mg-sorted', session, slug, body: bodyOf(slug), visible })
  }
  assert.equal(sortedState.skills.size, 3)
  const one = catalogSnapshotOf(sortedState, dataDir, { catalogMaxSkills: 1 })
  assert.deepEqual(one.entries.map((entry) => entry.name), ['engram:r6-mg-a'], 'catalogMaxSkills=1 必须取 name 排序后的首条')
  assert.equal(one.bodyHashes.length, 1)
  assert.equal(one.bodyHashes[0], bodyHashOf(bodyOf('r6-mg-a')), '截断后 bodyHashes 必须与条目对齐')
  for (const invalid of [0, -2]) {
    const fallback = catalogSnapshotOf(sortedState, dataDir, { catalogMaxSkills: invalid })
    assert.equal(fallback.entries.length, 3, `catalogMaxSkills=${invalid} 必须回落 5（3 条全要）`)
    assert.equal(fallback.bodyHashes.length, 3)
  }
})

/* -------------------------------------------------------------------------- */
/* 5. 会话表 128：键归一、FIFO（非 LRU）、长跑上限、淘汰对象离表                  */
/* -------------------------------------------------------------------------- */

await check('5 会话表：sessionId trim 归一、空/空白/null 不建桶、数字键按字符串共桶；已存在会话再次访问不改 FIFO 顺序（不是 LRU）；300 会话长跑每步 ≤128、淘汰对象离表且总条目受 128×maxGiven 约束', async () => {
  resetSkillSessions()

  // 键归一：trim 后同键返回同一 state；空/空白/null 返回 null，不建桶。
  const trimmed = skillSessionOf('  r6-key  ', { maxGiven: 3 })
  assert.equal(skillSessionOf('r6-key', { maxGiven: 3 }), trimmed, 'sessionId 必须 trim 后归一为同一个桶')
  assert.equal(skillSessionRegistry.has('r6-key'), true)
  assert.equal(skillSessionRegistry.has('  r6-key  '), false, '不得按未 trim 的原键另建桶')
  const sizeBefore = skillSessionRegistry.size
  for (const empty of ['', '   ', null, undefined]) assert.equal(skillSessionOf(empty), null, `空 sessionId（${String(empty)}）不得建桶`)
  assert.equal(skillSessionRegistry.size, sizeBefore, '空 sessionId 不得改会话表规模')
  assert.equal(skillSessionOf(42, { maxGiven: 3 }), skillSessionOf('42', { maxGiven: 3 }), '数字 sessionId 必须按字符串归一')

  // 128 上限：已存在会话再次访问不得移到队尾（FIFO 而非 LRU）。
  resetSkillSessions()
  const session = fakeSession(10, [10])
  const visible = new Set([10])
  for (let index = 0; index < 128; index += 1) skillSessionOf(`r6-cap-${index}`, { maxGiven: 1 })
  assert.equal(skillSessionRegistry.size, 128, '128 个会话恰好不淘汰')
  assert.equal(skillSessionRegistry.keys().next().value, 'r6-cap-0', '前置：r6-cap-0 最早创建')
  skillSessionOf('r6-cap-0', { maxGiven: 1 }) // 再次访问已存在会话
  assert.equal(skillSessionRegistry.keys().next().value, 'r6-cap-0', '再次访问已存在会话不得改变 FIFO 顺序（不是 LRU）')
  skillSessionOf('r6-cap-128', { maxGiven: 1 })
  assert.equal(skillSessionRegistry.size, 128, '第 129 个会话进来后总量仍为 128')
  assert.equal(skillSessionRegistry.has('r6-cap-0'), false, '被淘汰的必须是创建最早的 r6-cap-0（FIFO）')
  const evictedState = trimmed
  assert.equal([...skillSessionRegistry.values()].includes(evictedState), false, '淘汰后的 state 对象必须离表（不残留引用）')

  // 300 会话长跑：每步 size ≤128；带技能时单会话条目 ≤maxGiven，总条目 ≤128×maxGiven。
  resetSkillSessions()
  let peak = 0
  for (let index = 0; index < 300; index += 1) {
    const sessionId = `r6-run-${index}`
    const state = skillSessionOf(sessionId, { maxGiven: 2 })
    assert.ok(state.skills.size <= 2)
    for (const suffix of ['x', 'y']) {
      give({ sessionId, session, slug: `r6-run-${index}-${suffix}`, body: `## 做法\n- ${suffix}\n`, visible, maxGiven: 2 })
    }
    assert.ok(skillSessionRegistry.size <= 128, `第 ${index} 个会话后会话表必须 ≤128，实际 ${skillSessionRegistry.size}`)
    peak = Math.max(peak, skillSessionRegistry.size)
  }
  assert.equal(peak, 128, `长跑峰值必须恰为 128，实际 ${peak}`)
  assert.equal(skillSessionRegistry.size, 128)
  const states = [...skillSessionRegistry.values()]
  assert.equal(new Set(states).size, 128, '表里必须是 128 个互不相同的 state 对象')
  let totalSkills = 0
  for (const state of states) {
    assert.equal(state.maxGiven, 2, '每次访问都会同步 maxGiven')
    assert.ok(state.skills.size <= 2)
    totalSkills += state.skills.size
  }
  assert.ok(totalSkills <= 128 * 2, `总条目必须受 128×maxGiven 约束，实际 ${totalSkills}`)
  const expectedKeys = Array.from({ length: 128 }, (_, offset) => `r6-run-${172 + offset}`)
  assert.deepEqual([...skillSessionRegistry.keys()], expectedKeys, '只保留最后 128 个会话且按创建序')
})

/* -------------------------------------------------------------------------- */
/* 6. buildReuseReceipt：收紧阶梯逐档形状（每步只放松一个旋钮）                  */
/* -------------------------------------------------------------------------- */

const anchorPrefixOk = (anchor, original) => anchor === original
  || (anchor.endsWith('…') && anchor.length > 1 && original.startsWith(anchor.slice(0, -1)) && !LONE_SURROGATE.test(anchor))
const noteRank = (receipt) => {
  if (!('note' in receipt)) return 0
  if (receipt.note.startsWith('复用回执：')) return 3
  if (receipt.note.startsWith('第 ')) return 2
  return 1
}
const FILE_STATE = (receipt, original) => {
  const file = receipt.reused.skillFile
  if (file === '') return 'empty'
  if (file === original) return 'original'
  return 'tail'
}
const shapeOf = (receipt, original) => ({
  giveCount: 'giveCount' in receipt.reused,
  note: noteRank(receipt),
  count: receipt.anchors.length,
  a0: receipt.anchors.length === 0 ? 0 : receipt.anchors[0].length,
  file: FILE_STATE(receipt, original),
})

await check('6 buildReuseReceipt 收紧阶梯：两族输入扫 slug 长度，每一步只放松一个旋钮（丢 giveCount→noteShort→锚点60→skillFile 尾窗→48/40/32→noteMin→24/18/12/8→条数3→2→1→清 skillFile→丢锚点→删 note），条数下降时单条恢复更长，上一档已顶到 400 边界，锚点只砍尾巴', async () => {
  resetSkillSessions()
  const SIZE = 400
  const MAX_ALLOWED = 400

  // 族 A：短锚点 + 短路径 → 只触达 giveCount / note / 锚点条数三档，不会碰 skillFile。
  const familyA = {
    entryAnchors: ['## 甲', '## 乙', '## 丙'],
    file: 'C:/x/SKILL.md',
  }
  const sweepA = []
  for (let length = 0; length <= 200; length += 1) {
    const receipt = buildReuseReceipt({
      slug: 's'.repeat(length),
      entry: { turn: 3, chars: 5000, giveCount: 4, anchors: familyA.entryAnchors },
      skillFile: familyA.file,
    })
    assert.ok(sizeOf(receipt) <= MAX_ALLOWED, `族A slugLen=${length}：回执突破 400（实际 ${sizeOf(receipt)}）`)
    assert.equal(receipt.mode, 'skill-reuse')
    assert.equal(receipt.reused.turn, 3, '收紧不得改 turn')
    assert.equal(receipt.reused.chars, 5000, '收紧不得改 chars')
    assert.ok(receipt.anchors.length <= 3)
    for (const anchor of receipt.anchors) assert.equal(anchorPrefixOk(anchor, familyA.entryAnchors[receipt.anchors.indexOf(anchor)]), true, '锚点只许砍尾巴')
    sweepA.push({ length, receipt, shape: shapeOf(receipt, familyA.file) })
  }
  const transitionsA = []
  for (let index = 1; index < sweepA.length; index += 1) {
    const before = sweepA[index - 1]
    const after = sweepA[index]
    if (JSON.stringify(before.shape) === JSON.stringify(after.shape)) continue
    transitionsA.push({
      length: after.length,
      changed: Object.keys(after.shape).filter((key) => before.shape[key] !== after.shape[key]).sort(),
      before: before.shape,
      after: after.shape,
      previousSize: sizeOf(before.receipt),
      size: sizeOf(after.receipt),
    })
  }
  assert.equal(transitionsA.length, 8, `族A 应当有 8 次阶梯变化（实际 ${transitionsA.length} 次）`)
  assert.deepEqual(transitionsA.map((item) => item.changed.join('+')), [
    'giveCount',
    'note',
    'note',
    'count',
    'count',
    'file',
    'a0+count',
    'note',
  ], '族A 阶梯必须是：丢 giveCount → noteShort → noteMin → 条数 3→2 → 2→1 → 清 skillFile → 1→0 → 删 note')
  for (const item of transitionsA) {
    assert.ok(item.size <= MAX_ALLOWED, `族A 变化点 ${item.length} 必须 ≤400`)
    assert.ok(item.previousSize <= SIZE, `族A 变化点 ${item.length} 的上一档必须 ≤400，实际 ${item.previousSize}`)
    assert.ok(item.previousSize + 2 > SIZE, `族A 变化点 ${item.length} 的上一档必须已顶到边界（再加 1 个 slug 字就超 400），实际 ${item.previousSize}`)
  }
  // 条数减少时（1→0）a0 同步归零；3→2、2→1 时短锚点形状保持不变。
  const drop2 = transitionsA[3]
  const drop1 = transitionsA[4]
  assert.equal(drop2.before.count, 3)
  assert.equal(drop2.after.count, 2)
  assert.equal(drop2.after.a0, 4, '条数 3→2 时短锚点长度不变')
  assert.equal(drop1.after.count, 1)
  const clearFile = transitionsA[5]
  assert.equal(clearFile.before.count, 1)
  assert.equal(clearFile.after.file, 'empty', '条数压到 1 后仍超预算 → 清 skillFile（路径比锚点次要）')
  assert.equal(clearFile.after.a0, 4, '清 skillFile 时锚点必须还在')
  assert.equal(FILE_STATE(sweepA[sweepA.length - 1].receipt, familyA.file), 'empty', '族A 末端压力下 skillFile 最终被清空（阶梯最后一档）')

  // 族 B：长锚点（3×120）+ 长路径（205）→ 触达锚点长度阶梯与 skillFile 尾窗/清空/丢锚点/删 note。
  const familyB = {
    entryAnchors: [`## ${'甲'.repeat(118)}`, `## ${'乙'.repeat(118)}`, `## ${'丙'.repeat(118)}`],
    file: `C:/${'x'.repeat(200)}/SKILL.md`,
  }
  assert.ok(familyB.file.length > 80, '前置：族B 路径长度必须超过尾窗阈值')
  const sweepB = []
  for (let length = 0; length <= 260; length += 1) {
    const receipt = buildReuseReceipt({
      slug: 's'.repeat(length),
      entry: { turn: 7, chars: 9000, giveCount: 5, anchors: familyB.entryAnchors },
      skillFile: familyB.file,
    })
    assert.ok(sizeOf(receipt) <= MAX_ALLOWED, `族B slugLen=${length}：回执突破 400（实际 ${sizeOf(receipt)}）`)
    for (const anchor of receipt.anchors) assert.equal(LONE_SURROGATE.test(anchor), false, '锚点不得含孤立代理码元')
    for (const anchor of receipt.anchors) {
      const original = familyB.entryAnchors[familyB.entryAnchors.findIndex((item) => anchorPrefixOk(anchor, item))]
      assert.ok(original !== undefined, '锚点必须是某个原始锚点的前缀')
    }
    sweepB.push({ length, receipt, shape: shapeOf(receipt, familyB.file) })
  }
  const transitionsB = []
  for (let index = 1; index < sweepB.length; index += 1) {
    const before = sweepB[index - 1]
    const after = sweepB[index]
    if (JSON.stringify(before.shape) === JSON.stringify(after.shape)) continue
    transitionsB.push({ length: after.length, changed: Object.keys(after.shape).filter((key) => before.shape[key] !== after.shape[key]).sort(), before: before.shape, after: after.shape })
  }
  const changedOf = (needle) => transitionsB.filter((item) => item.changed.join('+') === needle)
  // ① giveCount 在族B 一开始就已丢（压力更大）——记录：族B 起点形状。
  assert.equal(sweepB[0].shape.giveCount, false, '族B 起点压力已超过 giveCount 档')
  assert.equal(sweepB[0].shape.file, 'tail', '族B 起点路径超长必须已截尾')
  // ② 锚点长度阶梯 60→48→40→32→24→18→12→8。
  const a0Sequence = []
  for (const item of sweepB) {
    const a0 = item.shape.a0
    if (a0Sequence[a0Sequence.length - 1] !== a0) a0Sequence.push(a0)
  }
  assert.deepEqual(a0Sequence, [48, 40, 32, 24, 18, 12, 8, 12, 8, 12, 8, 0], `族B 单条锚点长度阶梯与条数恢复顺序不符：${a0Sequence.join('→')}`)
  // ③ noteShort → noteMin → 删 note 的顺序在锚点阶梯之后（noteMin 在 32 与 24 之间）。
  assert.deepEqual(changedOf('note').map((item) => item.after.note), [1, 0], 'note 必须按 short→min→删 单调走（族B 起点已是 short）')
  const noteMinAt = changedOf('note')[0]
  assert.equal(noteMinAt.before.a0, 32, 'noteMin 必须发生在锚点 32 之后、24 之前')
  assert.equal(noteMinAt.after.a0, 32)
  // ④ 条数下降时单条恢复更长（8→12）：条数 3→2 与 2→1 的首次都伴随 a0 上升。
  const countDrops = changedOf('a0+count')
  assert.ok(countDrops.length >= 2, '族B 必须有条数下降（3→2、2→1）各一次')
  assert.equal(countDrops[0].before.a0, 8, '条数 3→2 之前单条已压到 8')
  assert.ok(countDrops[0].after.a0 > countDrops[0].before.a0, `条数下降后单条必须恢复更长，实际 ${countDrops[0].after.a0}`)
  assert.equal(countDrops[1].before.a0, 8, '条数 2→1 之前单条又压到 8')
  assert.ok(countDrops[1].after.a0 > countDrops[1].before.a0, '条数 2→1 后单条也必须恢复更长')
  // ⑤ 清 skillFile 必须发生在「还有锚点」时，之后才丢锚点。
  const fileEmptyAt = transitionsB.find((item) => item.after.file === 'empty')
  assert.ok(fileEmptyAt !== undefined, '族B 必须触达 skillFile 清空档')
  assert.ok(fileEmptyAt.after.count >= 1, '清 skillFile 时锚点必须还在（路径比锚点次要）')
  assert.ok(fileEmptyAt.after.a0 > 0)
  const anchorsEmptyAt = transitionsB.find((item) => item.after.count === 0)
  assert.ok(anchorsEmptyAt !== undefined, '族B 必须触达丢锚点档')
  assert.equal(anchorsEmptyAt.before.file, 'empty', '丢锚点必须先清 skillFile')
  assert.equal('note' in sweepB[sweepB.length - 1].receipt, false, '最后才删 note（族B 长 slug 压力族覆盖到）')
  // ⑥ 每一次路径尾窗都是「…+原路径后 79 字」，共 80 字；锚点只砍尾巴。
  for (const item of sweepB) {
    const file = item.receipt.reused.skillFile
    if (FILE_STATE(item.receipt, familyB.file) === 'tail') {
      assert.equal(file.length, 80, '尾窗必须恰好 80 字')
      assert.equal(file, `…${familyB.file.slice(familyB.file.length - 79)}`, '尾窗必须是原路径后 79 字 + 省略号')
    }
    for (const anchor of item.receipt.anchors) {
      const original = familyB.entryAnchors.find((item2) => anchorPrefixOk(anchor, item2))
      assert.ok(original !== undefined, '锚点必须是原始锚点前缀')
    }
  }

  // 族 C：长锚点 + 短路径 → 压到锚点 60 就装下，验证「单条先截 60 字、条数不变」这一档。
  const familyC = { entryAnchors: familyB.entryAnchors, file: 'C:/x/SKILL.md' }
  const cap60Receipt = buildReuseReceipt({
    slug: 'r6-cap60',
    entry: { turn: 3, chars: 5000, giveCount: 4, anchors: familyC.entryAnchors },
    skillFile: familyC.file,
  })
  assert.ok(sizeOf(cap60Receipt) <= MAX_ALLOWED)
  assert.equal('giveCount' in cap60Receipt.reused, false, '族C：压力先丢 giveCount')
  assert.equal(cap60Receipt.note.startsWith('第 '), true, '族C：再压 noteShort')
  assert.equal(cap60Receipt.anchors.length, 3, '族C：锚点条数先不变')
  assert.equal(cap60Receipt.anchors[0].length, 60, '族C：单条锚点先截到 60（含 `## ` 前缀）')
  assert.equal(cap60Receipt.reused.skillFile, familyC.file, '族C：装得下时不得动 skillFile')
  for (const [index, anchor] of cap60Receipt.anchors.entries()) {
    assert.equal(anchor.endsWith('…'), true, '超长锚点截断必须带省略号')
    assert.ok(familyC.entryAnchors[index].startsWith(anchor.slice(0, -1)), '锚点只砍尾巴')
  }  // ⑦ 装得下时一条都不许动（对照，防「保险先砍」）。
  const small = buildReuseReceipt({
    slug: 'r6-ladder-small',
    entry: { turn: 2, chars: 300, giveCount: 3, anchors: ['## 甲', '## 乙', '## 丙'] },
    skillFile: 'C:/Users/yh/.exp/skills/r6-ladder-small/SKILL.md',
  })
  assert.ok(sizeOf(small) <= MAX_ALLOWED)
  assert.deepEqual(small.anchors, ['## 甲', '## 乙', '## 丙'])
  assert.equal('giveCount' in small.reused, true)
  assert.ok(small.note.startsWith('复用回执：'))
  // ⑧ 入参 >3 条锚点：回执最多 3 条，且是前 3 条（顺序不变）。
  const fiveAnchors = ['## 甲', '## 乙', '## 丙', '## 丁', '## 戊']
  const truncatedCount = buildReuseReceipt({
    slug: 'r6-ladder-five',
    entry: { turn: 1, chars: 10, giveCount: 1, anchors: fiveAnchors },
    skillFile: 'C:/a/SKILL.md',
  })
  assert.deepEqual(truncatedCount.anchors, ['## 甲', '## 乙', '## 丙'], '入参 5 条锚点只保留前 3 条')
})

/* -------------------------------------------------------------------------- */
/* 7. clipChars 代理对：目录描述 / 锚点 / 回执路径尾窗三个调用点                 */
/* -------------------------------------------------------------------------- */

await check('7 clipChars 代理对（三个调用点）：目录描述 300 字截断在 emoji 中间时整字符退让且 ≤300、无 U+FFFD 可落盘；锚点 maxChars 切点同样退让；回执 skillFile 尾窗起点落在低代理时整字符纳入（80 字、不加省略号），回执 JSON 无孤立代理', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const session = fakeSession(10, [10])
  const visible = new Set([10])

  // 7a 目录描述：cap=300 的切点正好落在 emoji 高低代理之间。
  const descTail = 'b'.repeat(10)
  const descAlignedHigh = `${'a'.repeat(298)}${'😀'}${descTail}` // 切点落在高代理（298）上 → 退到 298，加 …
  const descAlignedLow = `${'a'.repeat(297)}${'😀'}${descTail}` // 切点落在低代理（298）上 → 取整枚 emoji
  createSkill(dataDir, { slug: 'r6-desc-hi', name: 'r6-desc-hi', description: descAlignedHigh, body: '## 做法\n- 一\n' })
  createSkill(dataDir, { slug: 'r6-desc-lo', name: 'r6-desc-lo', description: descAlignedLow, body: '## 做法\n- 二\n' })
  for (const slug of ['r6-desc-hi', 'r6-desc-lo']) give({ sessionId: 'r6-clip', session, slug, body: readSkillBySlug(dataDir, slug).body, visible })
  const snapshot = catalogSnapshotOf(skillSessionOf('r6-clip'), dataDir, {})
  const descOf = (name) => snapshot.entries.find((entry) => entry.name === `engram:${name}`).description
  assert.equal(descOf('r6-desc-hi'), `${'a'.repeat(298)}…`, '切点撞高代理：必须退到字符边界后再省略，长度 299')
  assert.equal(descOf('r6-desc-lo'), `${'a'.repeat(297)}😀…`, '切点撞低代理：不得吐出半个 emoji，必须整枚纳入，长度 300')
  for (const name of ['r6-desc-hi', 'r6-desc-lo']) {
    const description = descOf(name)
    assert.ok(description.length <= 300, `${name} 描述必须 ≤300，实际 ${description.length}`)
    assert.equal(LONE_SURROGATE.test(description), false, `${name} 描述不得含孤立代理`)
    const file = path.join(os.tmpdir(), `r6-desc-${name}.txt`)
    fs.writeFileSync(file, description, 'utf8')
    const readBack = fs.readFileSync(file, 'utf8')
    assert.equal(readBack, description, `${name} 描述必须能 UTF-8 落盘读回`)
    assert.equal(readBack.includes('\uFFFD'), false, `${name} 描述落盘读回不得出现 U+FFFD`)
  }
  // 描述恰好 300 字不截断；301 字才截断（边界含 300）。
  createSkill(dataDir, { slug: 'r6-desc-exact', name: 'r6-desc-exact', description: 'c'.repeat(300), body: '## 做法\n- 三\n' })
  createSkill(dataDir, { slug: 'r6-desc-over', name: 'r6-desc-over', description: 'd'.repeat(301), body: '## 做法\n- 四\n' })
  for (const slug of ['r6-desc-exact', 'r6-desc-over']) give({ sessionId: 'r6-clip2', session, slug, body: readSkillBySlug(dataDir, slug).body, visible })
  const snapshot2 = catalogSnapshotOf(skillSessionOf('r6-clip2'), dataDir, {})
  const desc2 = (name) => snapshot2.entries.find((entry) => entry.name === `engram:${name}`).description
  assert.equal(desc2('r6-desc-exact'), 'c'.repeat(300), '恰好 300 字不得截断、不得加省略号')
  assert.equal(desc2('r6-desc-over'), `${'d'.repeat(299)}…`, '301 字截到 300（299 字 + 省略号）')

  // 7b 锚点 maxChars：cap 落在代理对中间时退让，长度可小于 cap。
  const emojiTitle = `## ${'😀'.repeat(8)}`
  for (const cap of [5, 6, 7, 8, 9]) {
    const anchor = skillAnchorsOf(emojiTitle, 1, { maxChars: cap })[0]
    assert.ok(anchor.length <= cap, `cap=${cap} 锚点必须 ≤cap（实际 ${anchor.length}）`)
    assert.equal(LONE_SURROGATE.test(anchor), false, `cap=${cap} 锚点不得含孤立代理`)
    assert.equal(JSON_LONE_SURROGATE.test(JSON.stringify(anchor)), false, `cap=${cap} 锚点序列化不得出现孤立代理转义`)
    assert.ok(emojiTitle.startsWith(anchor.slice(0, -1)) && anchor.endsWith('…'), `cap=${cap} 必须是原标题前缀 + 省略号`)
  }

  // 7c 回执 skillFile 尾窗：起点恰落在低代理（整枚 emoji 的高代理在起点前一位）时，整字符纳入。
  // 路径 = 'C:/' + 37 枚 emoji + '/SK.md'：长度 83，尾窗起点 = 83-79 = 4，charCodeAt(4) 是低代理。
  const emojiPath = `C:/${'😀'.repeat(37)}/SK.md`
  const tailStart = emojiPath.length - 79
  assert.equal(emojiPath.length, 83)
  const startCode = emojiPath.charCodeAt(tailStart)
  const beforeStart = emojiPath.charCodeAt(tailStart - 1)
  assert.ok(startCode >= 0xdc00 && startCode <= 0xdfff, '前置：尾窗起点必须落在低代理上')
  assert.ok(beforeStart >= 0xd800 && beforeStart <= 0xdbff, '前置：起点前一位必须是高代理')
  const anchors = [`## ${'甲'.repeat(118)}`, `## ${'乙'.repeat(118)}`, `## ${'丙'.repeat(118)}`]
  const emojiReceipt = buildReuseReceipt({ slug: 'r6-emoji', entry: { turn: 1, chars: 9, giveCount: 3, anchors }, skillFile: emojiPath })
  assert.ok(sizeOf(emojiReceipt) <= 400, `emoji 路径回执必须 ≤400，实际 ${sizeOf(emojiReceipt)}`)
  assert.equal(emojiReceipt.reused.skillFile, emojiPath.slice(tailStart - 1), '尾窗起点落在低代理时必须把整枚 emoji 纳入（从高代理起切），不得加省略号')
  assert.equal(emojiReceipt.reused.skillFile.length, 80, '整字符退让后仍是 80 字')
  assert.equal(emojiReceipt.reused.skillFile.startsWith('…'), false)
  assert.equal(emojiPath.endsWith(emojiReceipt.reused.skillFile), true, '尾窗必须是原路径后缀')
  assert.equal(LONE_SURROGATE.test(emojiReceipt.reused.skillFile), false)
  assert.equal(JSON_LONE_SURROGATE.test(JSON.stringify(emojiReceipt)), false, '回执整体序列化不得出现孤立代理转义')
  for (const anchor of emojiReceipt.anchors) {
    assert.equal(LONE_SURROGATE.test(anchor), false, 'emoji 路径回执里锚点也不得切出孤立代理')
  }

  // 7d 普通对齐：省略号 + 后 79 字 = 80，且是后缀。
  const plainPath = `C:/${'x'.repeat(150)}/SKILL.md`
  const plainReceipt = buildReuseReceipt({ slug: 'r6-plain', entry: { turn: 1, chars: 9, giveCount: 3, anchors }, skillFile: plainPath })
  assert.equal(plainReceipt.reused.skillFile.length, 80)
  assert.equal(plainReceipt.reused.skillFile, `…${plainPath.slice(plainPath.length - 79)}`)
  assert.equal(plainPath.endsWith(plainReceipt.reused.skillFile.slice(1)), true)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
