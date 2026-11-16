/**
 * 迭代 R2 · 白盒（函数与分支级）：单会话技能目录 V2（P0/P1）
 *
 * 本轮避开 `iter-whitebox.test.mjs` 的 16 条，只做新角度：
 * 1. skillAnchorsOf：表格行 / 重复二级标题 / 中英混排标题 / CRLF 正文的抽取；
 * 2. skillAnchorsOf：围栏代码块（``` 与 ~~~）里的 `##` 行不得当作二级标题；
 * 3. bodyHashOf：CRLF↔LF、尾随空格、BOM 的敏感度（以及三态后果：变化必须重给全文）；
 * 4. catalogDigestOf：条目重排的顺序敏感性（entries 与 bodyHashes 必须同序对齐）；
 * 5. maxGiven=0/1：0 回落默认 5、1 的淘汰分支；
 * 6. 会话表 >128 的淘汰与容量上限（长跑不涨、被淘汰者复用为空桶）；
 * 7. buildReuseReceipt：收紧阶梯顺序（锚点 60→48→40→32→24→18→12→8、条数 3→2→1、
 *    清 skillFile、丢锚点、删 note）与最终硬兜底；
 * 8. clipChars 在代理对（emoji）上不得切半个字符（经 skillAnchorsOf / buildReuseReceipt 触达）。
 *
 * 判据来源：计划书 §3.1（方向安全：宁可多给一次全文）/ §3.4（锚点=正文二级标题原文、回执≤400 字）
 * / §3.6（bodyHash）/ §3.3（digest）/ §8（注册表上限与清理）。
 * Run: node kernel/tests/iter-r2-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  bodyHashOf,
  buildReuseReceipt,
  catalogConfigOf,
  catalogDigestOf,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-wb-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r2-wb-alpha',
  name: 'R2 白盒技能',
  description: 'R2 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r2wb'],
  derivedFrom: ['ex_a'],
  procedure: '- 步骤',
  body: '# 何时用\n\n## 做法\n- 一\n',
  ...over,
})

/** 建技能并读回正文（走真实 SKILL.md 落盘/读回，确认围栏等正文原样保留）。 */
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

/** 代理对切半检测（高代理后不跟低代理，或低代理前没有高代理）。 */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

/* -------------------------------------------------------------------------- */
/* 1. 锚点抽取：表格 / 重复标题 / 中英混排 / CRLF                              */
/* -------------------------------------------------------------------------- */

await check('1 skillAnchorsOf：表格行不算标题、重复二级标题按次序保留、中英混排原文保留、limit 生效', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const body = [
    '# 何时用',
    '',
    '## 准备',
    '- 一',
    '',
    '| 列A | 列B |',
    '| --- | --- |',
    '| ## 表内 | x |',
    '',
    '## Deploy / 部署',
    '- 二',
    '',
    '## 验收（中文/EN 混排）',
    '- 三',
    '',
    '### 子步骤（三级不算）',
    '- 四',
    '',
    '## Resources',
    '',
    '## 脚本',
    '',
  ].join('\n')
  const skill = makeSkill(dataDir, { slug: 'r2-anchors', body })
  assert.equal(skill.body, body, '正文经 SKILL.md 落盘/读回必须原样，否则后续锚点断言没有意义')

  const all = skillAnchorsOf(skill.body, 10)
  assert.deepEqual(
    all,
    ['## 准备', '## Deploy / 部署', '## 验收（中文/EN 混排）'],
    '表格行/三级标题/Resources/脚本不进锚点；中英混排标题按原文保留',
  )
  assert.deepEqual(skillAnchorsOf(skill.body), ['## 准备', '## Deploy / 部署', '## 验收（中文/EN 混排）'], '默认最多 3 条')
  assert.deepEqual(skillAnchorsOf(skill.body, 2), ['## 准备', '## Deploy / 部署'], 'limit 参数生效')
  assert.ok(all.every((anchor) => anchor.startsWith('## ')), '锚点必须带二级标题前缀')
  assert.ok(!JSON.stringify(all).includes('表内'), '表格单元格里的 ## 不得当标题')

  // 重复二级标题：两条同名章节是两处真实步骤，按出现次序都保留（不去重）。
  const dup = skillAnchorsOf('## 准备\n- a\n\n## 其他\n\n## 准备\n- b\n', 10)
  assert.deepEqual(dup, ['## 准备', '## 其他', '## 准备'], '重复二级标题按出现次序保留两条，不静默去重')

  // CRLF 正文（Windows 落盘）仍要抽得出锚点。
  assert.deepEqual(
    skillAnchorsOf('## 做法\r\n- 一\r\n\r\n## 避免\r\n- 二\r\n'),
    ['## 做法', '## 避免'],
    'CRLF 换行不得把锚点抽丢',
  )
})

/* -------------------------------------------------------------------------- */
/* 2. 围栏代码块里的 `##` 不是二级标题                                        */
/* -------------------------------------------------------------------------- */

await check('2 skillAnchorsOf：围栏代码块（``` / ~~~）内的 ## 行不得当作二级标题', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const body = [
    '# 何时用',
    '',
    '## 准备',
    '- 一',
    '',
    '```bash',
    '## run tests',
    'npm test',
    '```',
    '',
    '~~~md',
    '## tilde 内标题',
    '~~~',
    '',
    '## 部署',
    '- 二',
    '',
  ].join('\n')
  const skill = makeSkill(dataDir, { slug: 'r2-fence', body })
  assert.deepEqual(
    skillAnchorsOf(skill.body, 10),
    ['## 准备', '## 部署'],
    '围栏代码块里的 `## ...` 是代码内容，不是正文二级标题；按计划书 §3.4「锚点=正文二级标题原文」，两处都不得进锚点',
  )
})

/* -------------------------------------------------------------------------- */
/* 3. bodyHashOf：换行/尾随空格/BOM 的敏感度                                   */
/* -------------------------------------------------------------------------- */

await check('3 bodyHashOf：CRLF↔LF、尾随空格、BOM 均被视为正文变化（方向安全：宁可重给一次全文）', async () => {
  resetSkillSessions()
  const lf = '# 何时用\n\n## 做法\n- 一\n'
  const crlf = '# 何时用\r\n\r\n## 做法\r\n- 一\r\n'
  const trailing = '# 何时用\n\n## 做法\n- 一 \n'
  const bom = '\uFEFF# 何时用\n\n## 做法\n- 一\n'

  assert.equal(bodyHashOf(lf), bodyHashOf('# 何时用\n\n## 做法\n- 一\n'), '同字节正文必须同 hash')
  assert.notEqual(bodyHashOf(crlf), bodyHashOf(lf), 'CRLF 与 LF 必须被看见（不得静默当同一版正文）')
  assert.notEqual(bodyHashOf(trailing), bodyHashOf(lf), '尾随空格变化必须被看见')
  assert.notEqual(bodyHashOf(bom), bodyHashOf(lf), 'BOM 变化必须被看见')

  // 三态后果：hash 变了 → regive/body-changed（计划书 §3.4；方向安全见 §3.1）。
  const first = skillGiveDecision({ sessionId: 'sess-r2-hash', slug: 'r2-hash', body: lf })
  assert.equal(first.state, 'first')
  const changed = skillGiveDecision({ sessionId: 'sess-r2-hash', slug: 'r2-hash', body: crlf })
  assert.equal(changed.state, 'regive', '换行变化必须重给全文，不能沿用旧正文给复用回执')
  assert.equal(changed.reason, 'body-changed')
  assert.notEqual(changed.bodyHash, first.bodyHash)
  assert.equal(changed.entry.giveCount, 2)
  const back = skillGiveDecision({ sessionId: 'sess-r2-hash', slug: 'r2-hash', body: lf })
  assert.equal(back.state, 'regive', '换回 LF 仍相对上一条 CRLF 版本变化')
  assert.equal(back.bodyHash, first.bodyHash, '同字节正文的 hash 必须回到第一次的值')
  const spaced = skillGiveDecision({ sessionId: 'sess-r2-hash', slug: 'r2-hash', body: trailing })
  assert.equal(spaced.state, 'regive')
  assert.equal(spaced.reason, 'body-changed', '尾随空格也是变化')
})

/* -------------------------------------------------------------------------- */
/* 4. catalogDigestOf：条目顺序敏感性                                          */
/* -------------------------------------------------------------------------- */

await check('4 catalogDigestOf：同序同集合稳定；条目重排必变 digest；entries 与 bodyHashes 必须同序对齐', async () => {
  resetSkillSessions()
  const a = { name: 'engram:r2-a', description: '描述 A' }
  const b = { name: 'engram:r2-b', description: '描述 B' }
  const base = catalogDigestOf({ entries: [a, b], bodyHashes: ['1111111111111111', '2222222222222222'] })
  assert.match(base, /^[0-9a-f]{64}$/)
  assert.equal(
    catalogDigestOf({ entries: [{ ...a }, { ...b }], bodyHashes: ['1111111111111111', '2222222222222222'] }),
    base,
    '同序、同集合（不同对象）必须同 digest',
  )

  const swapped = catalogDigestOf({ entries: [b, a], bodyHashes: ['2222222222222222', '1111111111111111'] })
  assert.notEqual(swapped, base, '条目重排必须变 digest（顺序敏感；重排会多发一条替换目录，属方向安全，计划书未要求集合语义）')

  const mismatched = catalogDigestOf({ entries: [b, a], bodyHashes: ['1111111111111111', '2222222222222222'] })
  assert.notEqual(mismatched, base, 'entries 重排而 bodyHashes 未同步必须变 digest')
  assert.notEqual(mismatched, swapped, 'entries 与 bodyHashes 顺序错位必须能与一致重排区分')

  const one = catalogDigestOf({ entries: [a], bodyHashes: ['1111111111111111'] })
  assert.equal(catalogDigestOf({ entries: [{ ...a }], bodyHashes: ['1111111111111111'] }), one, '单条同序稳定')
  assert.notEqual(one, base, '少一条必须变 digest')
})

/* -------------------------------------------------------------------------- */
/* 5. maxGiven=0/1 的淘汰分支                                                  */
/* -------------------------------------------------------------------------- */

await check('5 maxGiven=0/1：0/负数/NaN 回落默认 5，1 严格只留最近一条并淘汰旧条', async () => {
  resetSkillSessions()
  assert.equal(skillSessionOf('sess-r2-max-0', { maxGiven: 0 }).maxGiven, 5, 'maxGiven=0 视为未设置 → 默认 5（不得变成“永不淘汰/不记账”）')
  assert.equal(skillSessionOf('sess-r2-max-neg', { maxGiven: -3 }).maxGiven, 5)
  assert.equal(skillSessionOf('sess-r2-max-nan', { maxGiven: Number.NaN }).maxGiven, 5)
  assert.equal(skillSessionOf('sess-r2-max-one', { maxGiven: 1 }).maxGiven, 1)
  assert.equal(skillSessionOf('sess-r2-max-two', { maxGiven: 2 }).maxGiven, 2)
  assert.equal(skillSessionOf('sess-r2-max-float', { maxGiven: 2.9 }).maxGiven, 2, '小数向下取整')
  assert.equal(catalogConfigOf({ catalogMaxSkills: 0 }).maxSkills, 5, 'catalogMaxSkills=0 同样回落默认 5')
  assert.equal(catalogConfigOf({ catalogMaxSkills: 1 }).maxSkills, 1)

  const session = fakeSession(10, [10])
  const give = (sessionId, slug, body, maxGiven) => skillGiveDecision({ sessionId, session, slug, body, visible: new Set([10]), maxGiven })

  // maxGiven=1：每进一条新技能就淘汰上一条；注册表恒为 1 条。
  assert.equal(give('sess-r2-max1', 'r2-max-a', 'A', 1).state, 'first')
  assert.equal(give('sess-r2-max1', 'r2-max-b', 'BB', 1).state, 'first')
  const one = skillSessionOf('sess-r2-max1', { maxGiven: 1 })
  assert.equal(one.skills.size, 1, 'maxGiven=1 时注册表恒为 1 条')
  assert.deepEqual([...one.skills.keys()], ['r2-max-b'], '淘汰的是更早那条')
  assert.equal(give('sess-r2-max1', 'r2-max-a', 'A', 1).state, 'first', '被淘汰者再取按首给（方向安全）')
  assert.deepEqual([...skillSessionOf('sess-r2-max1', { maxGiven: 1 }).skills.keys()], ['r2-max-a'])
  assert.equal(skillSessionOf('sess-r2-max1', { maxGiven: 1 }).skills.size, 1)

  // 默认 5：给 6 条丢最早一条；随后调用传入的 maxGiven 会覆盖该会话上限。
  resetSkillSessions()
  for (let index = 0; index < 6; index += 1) {
    skillGiveDecision({ sessionId: 'sess-r2-max5', session, slug: `r2-max5-${index}`, body: `body-${index}` })
  }
  const five = skillSessionOf('sess-r2-max5', {})
  assert.equal(five.skills.size, 5, '默认上限 5')
  assert.deepEqual(
    [...five.skills.keys()],
    ['r2-max5-1', 'r2-max5-2', 'r2-max5-3', 'r2-max5-4', 'r2-max5-5'],
    '淘汰最早进入的一条',
  )
  assert.equal(skillSessionOf('sess-r2-max5', { maxGiven: 2 }).maxGiven, 2, '同一会话再次取时按新参数更新上限')
})

/* -------------------------------------------------------------------------- */
/* 6. 会话表 >128：淘汰与容量上限                                              */
/* -------------------------------------------------------------------------- */

await check('6 会话表：超过 128 个会话淘汰最早创建；长跑不涨；被淘汰会话重建为空桶', async () => {
  resetSkillSessions()
  assert.equal(skillSessionRegistry.size, 0)
  for (let index = 0; index < 130; index += 1) skillSessionOf(`sess-r2-reg-${index}`, {})
  assert.equal(skillSessionRegistry.size, 128, '单进程会话表硬上限 128')
  assert.equal(skillSessionRegistry.has('sess-r2-reg-0'), false, '最早创建的两个会话先淘汰')
  assert.equal(skillSessionRegistry.has('sess-r2-reg-1'), false)
  assert.equal(skillSessionRegistry.has('sess-r2-reg-2'), true)
  assert.equal(skillSessionRegistry.has('sess-r2-reg-129'), true, '最新会话保留')

  // 已存在会话再次访问不算“新建”，不刷新淘汰顺序（口径：淘汰最早创建）。
  skillSessionOf('sess-r2-reg-2', {})
  skillSessionOf('sess-r2-reg-130', {})
  assert.equal(skillSessionRegistry.has('sess-r2-reg-2'), false, '再次访问不得把老会话刷成“最新”')
  assert.equal(skillSessionRegistry.size, 128)

  // 长跑：2000 个会话后仍是 128，过程中也不得越界。
  resetSkillSessions()
  let peak = 0
  for (let index = 0; index < 2000; index += 1) {
    skillSessionOf(`sess-r2-loop-${index}`, {})
    peak = Math.max(peak, skillSessionRegistry.size)
  }
  assert.equal(peak, 128, '过程中峰值也不得突破 128')
  assert.equal(skillSessionRegistry.size, 128, '长跑后仍在容量上限（不泄漏）')
  const revived = skillSessionOf('sess-r2-loop-0', {})
  assert.equal(revived.skills.size, 0, '被淘汰后重新出现的会话必须是空桶（不残留旧技能）')
  assert.equal(skillSessionRegistry.size, 128)
  assert.equal(skillSessionRegistry.has('sess-r2-loop-1999'), true)
})

/* -------------------------------------------------------------------------- */
/* 7. buildReuseReceipt：收紧阶梯顺序与硬兜底                                  */
/* -------------------------------------------------------------------------- */

await check('7 buildReuseReceipt：按 锚点60/48/40/32/24/18/12/8 → noteMin → 条数3→2→1 → 清 skillFile → 丢锚点 → 删 note 的顺序收紧', async () => {
  resetSkillSessions()
  const bigAnchors = ['## ' + '甲'.repeat(200), '## ' + '乙'.repeat(200), '## ' + '丙'.repeat(200)]

  // ① 短 skillFile：只截锚点到 60、先丢 giveCount、note 仍为 noteShort；skillFile 不动。
  const shortFile = buildReuseReceipt({
    slug: 's',
    entry: { turn: 1, chars: 1, giveCount: 3, anchors: bigAnchors },
    skillFile: 'C:/a/SKILL.md',
  })
  assert.deepEqual(shortFile.anchors.map((anchor) => anchor.length), [60, 60, 60], '锚点第一档截到 60')
  assert.equal(shortFile.reused.skillFile, 'C:/a/SKILL.md', '短 skillFile 不应被动')
  assert.ok(!('giveCount' in shortFile.reused), '先丢 reused.giveCount')
  assert.ok(shortFile.note.startsWith('第 1 回合已给全文；'), 'note 先降到 noteShort')
  assert.ok(JSON.stringify(shortFile).length <= 400)

  // ② 长 skillFile + 超长锚点：按 slug 长度加压扫一遍，验证阶梯先后顺序。
  const longPath = `C:/${'目录名/'.repeat(200)}SKILL.md`
  const ladder = [60, 48, 40, 32, 24, 18, 12, 8]
  const receipts = []
  for (let length = 0; length <= 130; length += 1) {
    const receipt = buildReuseReceipt({
      slug: 's'.repeat(length),
      entry: { turn: 3, chars: 5000, giveCount: 4, anchors: ['## ' + '甲'.repeat(500), '## ' + '乙'.repeat(500), '## ' + '丙'.repeat(500)] },
      skillFile: longPath,
    })
    receipts.push(receipt)
    const size = JSON.stringify(receipt).length
    assert.ok(size <= 400, `slugLen=${length} 的复用回执突破 400 字硬上限：${size}`)
  }
  const countOf = (receipt) => (Array.isArray(receipt.anchors) ? receipt.anchors.length : 0)
  const capOf = (receipt) => (countOf(receipt) > 0 ? receipt.anchors[0].length : null)
  const counts = receipts.map(countOf)
  for (let index = 1; index < counts.length; index += 1) {
    assert.ok(counts[index] <= counts[index - 1], `顺序 ${counts[index - 1]}→${counts[index]}：锚点条数只能单向减少，不得回升`)
  }
  assert.ok(counts.every((count) => [0, 1, 2, 3].includes(count)), '锚点条数只允许 3/2/1/0')

  const caps3 = []
  for (const receipt of receipts) {
    if (countOf(receipt) !== 3) continue
    const cap = capOf(receipt)
    if (caps3[caps3.length - 1] !== cap) caps3.push(cap)
  }
  assert.deepEqual(caps3, [48, 40, 32, 24, 18, 12, 8], '3 条锚点时单条长度按 48→40→32→24→18→12→8 逐级收紧（60 见上一段）')

  for (const receipt of receipts) {
    for (const anchor of receipt.anchors) {
      assert.ok(ladder.includes(anchor.length), `单条锚点长度 ${anchor.length} 不在收紧阶梯 ${JSON.stringify(ladder)} 内`)
    }
    assert.ok(receipt.reused.skillFile === '' || receipt.reused.skillFile.length === 80, '超长 skillFile 只截到尾部 80 字或清空')
  }

  const firstDropped = receipts.findIndex((receipt) => countOf(receipt) < 3)
  assert.ok(firstDropped > 0, '扫描范围内必须真的发生条数减少（否则本用例没压到第⑥档）')
  assert.ok(
    receipts.slice(0, firstDropped).some((receipt) => countOf(receipt) === 3 && capOf(receipt) === 8),
    '减条数之前必须先把 3 条锚点紧到 8 字',
  )

  const firstNoteMin = receipts.findIndex((receipt) => typeof receipt.note === 'string' && !receipt.note.startsWith('第 '))
  assert.ok(firstNoteMin > 0, '扫描范围内必须真的压到 noteMin')
  assert.equal(countOf(receipts[firstNoteMin]), 3, 'note 压到最短语义时锚点条数仍为 3')
  assert.equal(capOf(receipts[firstNoteMin]), 32, 'noteMin 发生在阶梯③（48/40/32）走完之后、阶梯⑤（24/18/12/8）之前')
  assert.ok(
    receipts.slice(firstNoteMin).some((receipt) => countOf(receipt) === 3 && capOf(receipt) < 32),
    'noteMin 之后仍需继续收紧单条锚点（24/18/12/8）',
  )

  for (const receipt of receipts) {
    if (receipt.reused.skillFile === '') {
      assert.ok(countOf(receipt) <= 1, '清空 skillFile 只发生在条数已降到 1 之后')
    }
    if (countOf(receipt) === 0) {
      assert.equal(receipt.reused.skillFile, '', '丢锚点之前必须已清空 skillFile')
    }
    if (!('note' in receipt)) {
      assert.equal(countOf(receipt), 0, '删 note 只能发生在丢光锚点之后（最终硬兜底）')
    }
  }

  // ③ 最终硬兜底：超长 slug 也必须在 return 前压进 400 字。
  const hugeSlug = 's'.repeat(1000)
  const huge = buildReuseReceipt({
    slug: hugeSlug,
    entry: { turn: 1, chars: 10, giveCount: 1, anchors: ['## 甲', '## 乙', '## 丙'] },
    skillFile: 'C:/x/SKILL.md',
  })
  assert.ok(JSON.stringify(huge).length <= 400, '超长 slug 也必须 ≤400')
  assert.ok(huge.skill.length < hugeSlug.length, '超长 slug 必须被截断')
  assert.ok(hugeSlug.startsWith(huge.skill), '截断后的 slug 必须是原 slug 的前缀（不能切出乱码）')
  assert.equal(huge.anchors.length, 0)
  assert.equal(huge.reused.skillFile, '')
  assert.ok(!('note' in huge))
  assert.equal(huge.reused.turn, 1)
  assert.equal(huge.reused.chars, 10)

  // ④ 输入超过 3 条锚点时只留前 3 条。
  const five = buildReuseReceipt({
    slug: 's',
    entry: { turn: 1, chars: 1, giveCount: 1, anchors: ['## a', '## b', '## c', '## d', '## e'] },
    skillFile: '',
  })
  assert.deepEqual(five.anchors, ['## a', '## b', '## c'])
})

/* -------------------------------------------------------------------------- */
/* 8. 代理对（emoji）不得切半个字符                                            */
/* -------------------------------------------------------------------------- */

await check('8 代理对：skillAnchorsOf / buildReuseReceipt 截断 emoji 标题时不得留下半个字符', async () => {
  resetSkillSessions()
  // 造一个在默认 60 字上限处正好落在代理对中间的标题（'a😀' 3 个码元一组，56 % 3 = 2）。
  const emojiTitle = 'a😀'.repeat(80)
  const problems = []
  const anchor = skillAnchorsOf(`## ${emojiTitle}`)[0]
  if (anchor.length > 60) problems.push(`锚点超长：${anchor.length}`)
  if (LONE_SURROGATE.test(anchor)) problems.push(`skillAnchorsOf 切出半个字符：${JSON.stringify(anchor)}`)
  // 整字符边界（纯 emoji 标题）本来就不该切，作为对照。
  assert.ok(!LONE_SURROGATE.test(skillAnchorsOf(`## ${'😀'.repeat(100)}`)[0]), '对照：整字符边界不应切半')

  const receipt = buildReuseReceipt({
    slug: 's',
    entry: {
      turn: 1,
      chars: 1,
      giveCount: 1,
      anchors: [`## ${emojiTitle}`, `## ${'b😀'.repeat(80)}`, `## ${'c😀'.repeat(80)}`],
    },
    skillFile: 'C:/a/SKILL.md',
  })
  assert.ok(JSON.stringify(receipt).length <= 400)
  assert.equal(receipt.anchors.length, 3)
  for (const item of receipt.anchors) {
    if (LONE_SURROGATE.test(item)) problems.push(`buildReuseReceipt 切出半个字符：${JSON.stringify(item)}`)
  }
  assert.deepEqual(problems, [], `截断 emoji 标题产生了孤立代理码元（期望：长度受限但仍是完整字符）：\n${problems.join('\n')}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
