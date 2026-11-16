/**
 * 迭代 R8 · 白盒（函数与分支级）：单会话技能目录 V2
 *
 * 本轮换 R2~R7 没打过的角度（围栏状态机、代理对、目录排序、淘汰阶梯、收紧阶梯已覆盖的不再重复）：
 * 1. skillGiveDecision：可见性**只锚定条目 givenAt**——surface 含别的 seq（含本次调用位点）不代表
 *    上次全文还在；旧结果被遮必须重给；复用不改写 givenAt/giveCount。
 * 2. catalogDigestOf：bodyHashes 是**逐条对齐的位置序列**（重复项不折叠成集合）、条目键序无关、
 *    发布 → JSON 落盘 → 读回 round-trip 后 digest 稳定、旧消息缺 bodyHashes 必不同、
 *    描述内换行不产生分隔歧义；bodyHash 恒 16 位 hex 使 join(',') 无歧义。
 * 3. safeSliceEnd 边界（经 *导出* 路径 clipSkillBody / catalogSnapshotOf 的目录描述触达；
 *    safeSliceEnd 是私有函数，白盒只能打它的可观察行为）：cap=0 回落默认、cap=1 只能空串、
 *    cap=2/3 只取整字符、cap=99≠100、整串不截、emoji 起始窗口、头+尾节分支。
 * 4. safeSliceStart 尾窗（经 buildReuseReceipt 的 ② 级触达）：起点落在低代理→纳入整字符且不加
 *    省略号；高代理/干净边界→省略号；长度恒 80 且是原路径后缀；80/81 边界只在预算超限时才截。
 * 5. clipChars 上限小于 emoji 宽度（cap=1）：不空串、不切半个字符；cap≥2 严格 ≤ 上限且是原文前缀。
 * 6. Markdown 嵌套围栏 + 收栏长度矩阵：4 反引号包 3 反引号只被 ≥4 同种标记关闭；3 反引号开栏可被
 *    4 反引号收；5 反引号开栏不被 4 反引号收；反引号 info 带反引号不是开栏；不同标记不互关。
 * 7. 会话表上限淘汰后 lastCatalogSeq 是否复位：被淘汰会话重现是新 state（lastCatalogSeq=null、
 *    技能表/turnCounter 清空）；幸存会话不受影响；复位成 null 才能回退全量反扫认出已可见目录。
 * 8. skillAnchorsOf：「##」无标题文本（含只多几个井号）被过滤；≥4 空格/tab 深缩进被过滤；
 *    只有井号的标题文本（`## #`/`## ##`）按原文保留。
 *
 * 全部函数级调用，不依赖真实 DSH 宿主；临时 dataDir 由 createSkill 建库。
 * 判据出处：计划书 §3.1/§3.4/§3.3 与计划书 §3.4「锚点 = 正文二级标题原文」。
 * Run: node kernel/tests/iter-r8-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  REUSE_RECEIPT_MAX_CHARS,
  bodyHashOf,
  buildCatalogMessage,
  buildReuseReceipt,
  catalogDigestOf,
  catalogHistoryOf,
  catalogSnapshotOf,
  clipSkillBody,
  createSkill,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-iter-r8-')), '.exp')

const draft = (over = {}) => ({
  slug: 'r8-skill',
  name: 'R8 白盒技能',
  description: 'R8 白盒描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r8'],
  derivedFrom: ['ex_r8'],
  procedure: '- 步骤',
  body: '## 做法\n- 步骤\n',
  ...over,
})

/** 建技能并读回落盘后的正文（与 host 读到的 body 同一口径）。 */
function makeSkill(dataDir, over = {}) {
  const made = createSkill(dataDir, draft(over))
  const skill = readSkillBySlug(dataDir, made.slug)
  return { ...made, body: skill === null ? '' : skill.body }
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

/** 某个码元下标是代理对的高位 / 低位 / 非代理。 */
function kindOf(value, index) {
  const code = value.charCodeAt(index)
  if (code >= 0xd800 && code <= 0xdbff) return 'high'
  if (code >= 0xdc00 && code <= 0xdfff) return 'low'
  return 'clean'
}

/* -------------------------------------------------------------------------- */
/* 1. skillGiveDecision：可见性锚定条目 givenAt                                  */
/* -------------------------------------------------------------------------- */

await check('1 skillGiveDecision：surface 含别的 seq 不算复用（旧 givenAt 被遮必须重给）；复用不改写 givenAt/giveCount', async () => {
  resetSkillSessions()
  const sessionId = 'r8-vis'
  const slug = 'r8-vis-skill'
  const body = '## 甲\n正文一\n## 乙\n正文二\n'
  const stateOf = () => skillSessionRegistry.get(sessionId)
  const give = (givenAt, visible, seq) => skillGiveDecision({ sessionId, slug, body, session: { seq }, visible, givenAt })

  const first = give(20, new Set([20]), 20)
  assert.equal(first.state, 'first')
  assert.equal(first.reason, 'first')
  assert.equal(first.entry.givenAt, 20, '首给把 givenAt 记为命中时的 session.seq')
  assert.equal(first.entry.giveCount, 1)
  assert.equal(first.entry.reuses, 0)

  // 调用位点前进到 40（本次 givenAt=40），但旧全文仍在可见面（20 可见）→ 复用：判定看条目 givenAt，不看本次位点。
  const oldStillVisible = give(40, new Set([20]), 40)
  assert.equal(oldStillVisible.state, 'reuse', '条目 givenAt=20 仍可见 → 复用（本次位点 40 不参与判定）')
  assert.equal(oldStillVisible.reason, 'visible')
  assert.equal(oldStillVisible.entry.givenAt, 20, '复用不得改写 givenAt（全文仍在 20）')
  assert.equal(oldStillVisible.entry.giveCount, 1, '复用不得累加 giveCount')
  assert.equal(oldStillVisible.entry.reuses, 1)

  // surface 里有本次调用位点 40（还有别的 seq），但没有条目 givenAt=20 → 不能复用，必须重给全文。
  const callPointVisible = give(40, new Set([40]), 40)
  assert.equal(callPointVisible.state, 'regive', 'surface 含 40 但条目结果 20 已被遮 → 重给')
  assert.equal(callPointVisible.reason, 'shadowed')
  assert.equal(callPointVisible.entry.givenAt, 40, '重给后 givenAt 指向本次位点')
  assert.equal(callPointVisible.entry.giveCount, 2)
  assert.equal(callPointVisible.entry.reuses, 1, '重给不得清空复用计数')

  // 紧接着同条件 → 复用（刚才重给的全文落在 40 且可见）。
  const reusable = give(40, new Set([40]), 40)
  assert.equal(reusable.state, 'reuse')
  assert.equal(reusable.entry.givenAt, 40)
  assert.equal(reusable.entry.reuses, 2)

  // 伪造条目 givenAt=999：surface 含 20/40/60（都是「别的 seq」）但不含 999 → 仍然重给。
  stateOf().skills.set(slug, { ...stateOf().skills.get(slug), givenAt: 999 })
  const otherSeqsVisible = give(60, new Set([20, 40, 60]), 60)
  assert.equal(otherSeqsVisible.state, 'regive', 'surface 里有别的条目 seq 不等于这次给过的位置可见')
  assert.equal(otherSeqsVisible.reason, 'shadowed')
  assert.equal(otherSeqsVisible.entry.givenAt, 60)
  assert.equal(otherSeqsVisible.entry.giveCount, 3)

  // 修好后（60 可见）→ 复用；条目 givenAt 保持本次位点。
  const repaired = give(60, new Set([60]), 60)
  assert.equal(repaired.state, 'reuse')
  assert.equal(repaired.reason, 'visible')
  assert.equal(repaired.entry.givenAt, 60)
  assert.equal(repaired.entry.giveCount, 3, '复用不累加 giveCount')
  assert.equal(repaired.entry.reuses, 3)
})

/* -------------------------------------------------------------------------- */
/* 2. catalogDigestOf：重复 bodyHash / 顺序 / round-trip                        */
/* -------------------------------------------------------------------------- */

await check('2 catalogDigestOf：bodyHashes 重复项按位置保留、键序无关、发布读回稳定、旧消息缺哈希必不同、描述换行不分隔', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  // 两个技能正文完全相同 → bodyHash 重复（真实快照里确实会出现重复项）。
  makeSkill(dataDir, { slug: 'r8-dig-a', name: '摘要 A', description: '重复正文一', body: '## 同\n同一段正文\n' })
  makeSkill(dataDir, { slug: 'r8-dig-b', name: '摘要 B', description: '重复正文二', body: '## 同\n同一段正文\n' })
  makeSkill(dataDir, { slug: 'r8-dig-c', name: '摘要 C', description: '独立正文', body: '## 独\n另一段正文\n' })
  const state = skillSessionOf('r8-digest', { maxGiven: 5 })
  for (const slug of ['r8-dig-a', 'r8-dig-b', 'r8-dig-c']) state.skills.set(slug, { turn: 1 })

  const snapshot = catalogSnapshotOf(state, dataDir, {})
  const digest = catalogDigestOf(snapshot)
  assert.deepEqual(
    snapshot.entries.map((entry) => entry.name),
    ['engram:r8-dig-a', 'engram:r8-dig-b', 'engram:r8-dig-c'],
    '快照按 name 排序后取条目',
  )
  assert.equal(snapshot.bodyHashes.length, snapshot.entries.length, 'bodyHashes 与条目同数')
  assert.equal(snapshot.bodyHashes.every((hash) => /^[0-9a-f]{16}$/u.test(hash)), true, 'bodyHash 恒 16 位 hex → join(",") 无分隔歧义')
  assert.equal(snapshot.bodyHashes[0], snapshot.bodyHashes[1], '同正文的两个技能 → 重复 bodyHash（前置事实）')
  assert.equal(new Set(snapshot.bodyHashes).size, 2)

  assert.equal(catalogDigestOf(snapshot), digest, '同一快照重复计算必须稳定')
  assert.notEqual(catalogDigestOf({ entries: snapshot.entries, bodyHashes: [...new Set(snapshot.bodyHashes)] }), digest, 'bodyHashes 是逐条对齐的位置序列，去重（集合语义）即变 digest')
  assert.notEqual(catalogDigestOf({ entries: snapshot.entries, bodyHashes: snapshot.bodyHashes.slice(0, -1) }), digest, '少一条 bodyHash 必须变 digest（位置绑定）')
  assert.equal(
    catalogDigestOf({
      entries: snapshot.entries.map((entry) => ({ description: entry.description, name: entry.name })),
      bodyHashes: snapshot.bodyHashes,
    }),
    digest,
    '条目对象的键序不影响 digest（canonical 只按 [name, description] 取字段）',
  )

  // 发布 → JSON 落盘 → 读回再算：catalogHistoryOf 就是用读回的 source 算 digest，必须一致。
  const message = buildCatalogMessage({ entries: snapshot.entries, bodyHashes: snapshot.bodyHashes, update: true })
  const persisted = JSON.parse(JSON.stringify(message))
  assert.equal(
    catalogDigestOf({ entries: persisted.source.entries, bodyHashes: persisted.source.bodyHashes }),
    digest,
    '发布/读回 round-trip 后 digest 必须一致（否则每步都会误补发目录）',
  )
  assert.deepEqual(persisted.source.bodyHashes, snapshot.bodyHashes, '重复 bodyHash 必须原样落盘、不得折叠')

  // 旧消息（V1 形态）没有 bodyHashes：digest 必与当前不同 → 触发一次整份替换（方向安全）。
  assert.notEqual(catalogDigestOf({ entries: snapshot.entries }), digest, '缺 bodyHashes 的旧消息必须与当前 digest 不同')
  assert.equal(catalogDigestOf({ entries: [] }), catalogDigestOf({ entries: [], bodyHashes: [] }), '缺省 bodyHashes 与空数组等价')

  // 描述里的换行/逗号不能被当成条目分隔符（canonical 用 JSON.stringify，会转义）。
  assert.notEqual(
    catalogDigestOf({ entries: [{ name: 'engram:x', description: '甲\n乙' }], bodyHashes: [] }),
    catalogDigestOf({ entries: [{ name: 'engram:x', description: '甲' }, { name: 'engram:乙', description: '' }], bodyHashes: [] }),
    '描述内换行不得与两条目的分隔混淆',
  )
})

/* -------------------------------------------------------------------------- */
/* 3. safeSliceEnd 边界（经导出路径：clipSkillBody / 目录描述）                  */
/* -------------------------------------------------------------------------- */

await check('3 safeSliceEnd 边界：cap=0 回落默认、1 只能空串、2/3 只取整字符、99≠100、整串不截、头+尾节分支不切半个 emoji', async () => {
  resetSkillSessions()
  const emojiBody = '😀'.repeat(50) // 100 个 UTF-16 码元

  assert.deepEqual(clipSkillBody(emojiBody, 100), { text: emojiBody, truncated: false }, '整串（恰好等于上限）不截')
  assert.deepEqual(clipSkillBody(emojiBody, 200), { text: emojiBody, truncated: false }, '上限大于整串不截')
  assert.deepEqual(clipSkillBody(emojiBody, 0), { text: emojiBody, truncated: false }, 'cap=0 不是「空正文」，按实现回落默认 6000（生产默认值）')
  assert.deepEqual(clipSkillBody(emojiBody, -5), { text: emojiBody, truncated: false }, '负数上限同样回落默认')

  const cap1 = clipSkillBody(emojiBody, 1)
  assert.equal(cap1.truncated, true)
  assert.ok(cap1.text.length <= 1, `cap=1 不得超过上限，实际 ${cap1.text.length}`)
  assert.equal(cap1.text, '', 'cap=1 装不下一个双码元 emoji → 只能空串（不能切半个字符）')
  assert.equal(loneSurrogateAt(cap1.text), -1)

  for (const [cap, expected] of [[2, '😀'], [3, '😀'], [4, '😀😀'], [5, '😀😀']]) {
    const out = clipSkillBody(emojiBody, cap)
    assert.equal(out.text, expected, `cap=${cap} 必须只保留完整字符（safeSliceEnd 退让到字符边界）`)
    assert.ok(out.text.length <= cap, `cap=${cap} 不得超过上限`)
    assert.equal(loneSurrogateAt(out.text), -1, `cap=${cap} 不得切出半个 emoji`)
  }
  const cap99 = clipSkillBody(emojiBody, 99)
  assert.equal(cap99.text.length, 98, '99 码元装不下第 50 个 emoji（需 100 码元）→ 取 98 码元 / 49 个 emoji')
  assert.equal(cap99.text, '😀'.repeat(49))
  assert.equal(loneSurrogateAt(cap99.text), -1)

  // 头 + 尾节分支：两处切口都在 emoji 流上（safeSliceEnd 的第二处调用点）。
  const withTail = `${'😀'.repeat(40)}\n## 脚本\n用法\n`
  for (const cap of [50, 60, 70, 80]) {
    const out = clipSkillBody(withTail, cap)
    assert.equal(out.truncated, true, `cap=${cap} 需要截断`)
    assert.ok(out.text.length <= cap, `cap=${cap} 头部窗口 + 中间省略 + 尾节不得超过上限，实际 ${out.text.length}`)
    assert.ok(out.text.includes('…（中间省略）…'), `cap=${cap} 保留尾节时必须标中间省略`)
    assert.ok(out.text.endsWith('## 脚本\n用法\n'), `cap=${cap} 尾节必须完整保留`)
    assert.equal(loneSurrogateAt(out.text), -1, `cap=${cap} 头部窗口不得切出半个 emoji`)
    assert.ok(out.text.startsWith('😀'), `cap=${cap} 头部窗口必须从正文开头起、且是完整字符`)
  }

  // 目录描述（clipCatalogDescription → safeSliceEnd）：emoji 起始、cap 小于字符宽度、cap=0 回落。
  const dataDir = newDataDir()
  makeSkill(dataDir, { slug: 'r8-desc-emoji', description: '😀'.repeat(200), body: '## 甲\n正文\n' })
  makeSkill(dataDir, { slug: 'r8-desc-cjk', description: '甲'.repeat(200), body: '## 乙\n正文\n' })
  const state = skillSessionOf('r8-desc', { maxGiven: 3 })
  state.skills.set('r8-desc-emoji', { turn: 1 })
  state.skills.set('r8-desc-cjk', { turn: 1 })
  const descOf = (cap, suffix) => catalogSnapshotOf(state, dataDir, { catalogDescriptionChars: cap })
    .entries.find((entry) => entry.name.endsWith(suffix)).description

  assert.equal(descOf(1, 'r8-desc-emoji'), '…', 'cap=1：截断点必落在 emoji 前 → 只留省略号，不是空串')
  assert.equal(descOf(2, 'r8-desc-emoji'), '…', 'cap=2 正好等于一个 emoji 宽度，配不上省略号 → 只留省略号')
  assert.equal(descOf(3, 'r8-desc-emoji'), '😀…', 'cap=3：完整 emoji + 省略号')
  assert.equal(descOf(4, 'r8-desc-emoji'), '😀…', 'cap=4 装不下两个 emoji + 省略号 → 一个')
  assert.equal(descOf(5, 'r8-desc-emoji'), '😀😀…')
  assert.equal(descOf(2, 'r8-desc-cjk'), '甲…', 'CJK 一码元一字：cap=2 → 一字 + 省略号')
  assert.equal(descOf(3, 'r8-desc-cjk'), '甲甲…')
  const fallback = descOf(0, 'r8-desc-emoji')
  assert.ok(fallback.length <= 300 && fallback.length > 200, `cap=0 必须回落 300，实际长度 ${fallback.length}`)
  assert.ok(fallback.endsWith('…'))
  assert.equal(loneSurrogateAt(fallback), -1, '回落 300 时截断也不得切半个 emoji')
})

/* -------------------------------------------------------------------------- */
/* 4. safeSliceStart 尾窗（经 buildReuseReceipt 第 ② 级）                        */
/* -------------------------------------------------------------------------- */

await check('4 safeSliceStart 尾窗：低代理起点纳入整字符且不加省略号；高代理/干净边界加省略号；恒 80 字且是原路径后缀；80/81 边界', async () => {
  resetSkillSessions()
  const shortEntry = { turn: 1, chars: 1000, giveCount: 1, anchors: ['## 甲', '## 乙', '## 丙'] }
  /** 长路径（>80）且回执超 400 → 触发 ② 级「只留尾部 80 字」。 */
  const windowPath = (emojiCount, asciiCount) => `C:/${'😀'.repeat(emojiCount)}${'x'.repeat(asciiCount)}/SKILL.md`
  const checkWindow = (label, skillFile, expectEllipsis) => {
    const out = buildReuseReceipt({ slug: 'r8-sf', entry: shortEntry, skillFile })
    const kept = out.reused.skillFile
    assert.equal(kept.length, 80, `${label}：尾窗恒 80 字，实际 ${kept.length}`)
    assert.equal(loneSurrogateAt(kept), -1, `${label}：尾窗不得切出孤立代理码元`)
    assert.equal(kept.startsWith('…'), expectEllipsis, `${label}：${expectEllipsis ? '干净边界保留省略号' : '外扩对齐时不加省略号（否则会顶成 81 字）'}`)
    assert.ok(skillFile.endsWith(expectEllipsis ? kept.slice(1) : kept), `${label}：保留的必须是原路径后缀`)
    assert.ok(JSON.stringify(out).length <= REUSE_RECEIPT_MAX_CHARS, `${label}：回执必须 ≤${REUSE_RECEIPT_MAX_CHARS} 字`)
    return kept
  }

  // 起点落在高代理（正好是 emoji 开头）→ 省略号 + 79 码元（内含完整 emoji）。
  const high = windowPath(100, 0)
  assert.equal(kindOf(high, high.length - 79), 'high', '构造命中：窗口起点是高代理')
  checkWindow('高代理起点', high, true)

  // 起点落在低代理（emoji 中间）→ 退一位把整个字符纳入，不再加省略号，仍是 80 字。
  const low = windowPath(100, 1)
  assert.equal(kindOf(low, low.length - 79), 'low', '构造命中：窗口起点是低代理')
  const lowKept = checkWindow('低代理起点', low, false)
  assert.equal(kindOf(lowKept, 0), 'high', '低代理起点必须退到高代理，即从整个 emoji 开头')
  assert.equal(kindOf(lowKept, 1), 'low', '纳入的整个字符必须是完整代理对')

  // 起点在 ASCII（干净边界）→ 省略号 + 79 字。
  const clean = windowPath(100, 70)
  assert.equal(kindOf(clean, clean.length - 79), 'clean', '构造命中：窗口起点是普通字符')
  checkWindow('干净边界', clean, true)

  // 整串 ≤ 80：不截（无需收紧时路径原样）。
  const short = 'C:/a/b/SKILL.md'
  assert.equal(buildReuseReceipt({ slug: 'r8-sf-short', entry: shortEntry, skillFile: short }).reused.skillFile, short, '整串 ≤80 时原样')

  // 80/81 边界：只在回执超预算、走到 ② 级时才截；80 不截、81 截到 80（丢一个字符 + 省略号）。
  // 用 3 条 60 字长锚点制造预算压力，保证确实走到 ② 级。
  const longAnchors = ['## ' + '甲'.repeat(57), '## ' + '乙'.repeat(57), '## ' + '丙'.repeat(57)]
  const pressureEntry = { turn: 1, chars: 1000, giveCount: 1, anchors: longAnchors }
  const at80 = `C:/${'y'.repeat(68)}/SKILL.md`
  const at81 = `C:/${'y'.repeat(69)}/SKILL.md`
  assert.equal(at80.length, 80)
  assert.equal(at81.length, 81)
  const kept80 = buildReuseReceipt({ slug: 'r8-sf', entry: pressureEntry, skillFile: at80 })
  assert.equal(kept80.reused.skillFile, at80, '整串恰好 80 字不截（>80 才截）')
  const kept81 = buildReuseReceipt({ slug: 'r8-sf', entry: pressureEntry, skillFile: at81 })
  assert.equal(kept81.reused.skillFile.length, 80, '81 字截到 80')
  assert.equal(kept81.reused.skillFile, `…${at81.slice(2)}`, '81 → 省略号 + 原路径第 2 位起（总长仍 80）')
  assert.ok(JSON.stringify(kept81).length <= REUSE_RECEIPT_MAX_CHARS)
})

/* -------------------------------------------------------------------------- */
/* 5. clipChars：上限小于 emoji 宽度（cap=1）                                    */
/* -------------------------------------------------------------------------- */

await check('5 clipChars cap 小于 emoji 宽度：cap=1 不空串、不切半个字符；cap≥2 严格 ≤ 上限且是原文前缀', async () => {
  resetSkillSessions()
  const emojiTitle = `## ${'😀'.repeat(10)}`
  const cjkTitle = `## ${'甲'.repeat(100)}`
  const anchorOf = (body, cap) => skillAnchorsOf(body, 1, { maxChars: cap })[0]

  // cap=1：连「##」前缀都装不全。实测是「1 字前缀 + 省略号」＝2 字（超上限 1）；
  // R5 §3 已记录该偏差（maxChars 是「建议上限」口径），本轮不重复判红，只钉安全性质。
  for (const [label, body] of [['emoji 标题', emojiTitle], ['CJK 标题', cjkTitle], ['短标题', '## 甲乙']]) {
    const anchor = anchorOf(body, 1)
    assert.equal(typeof anchor, 'string')
    assert.ok(anchor.length >= 1, `${label}：cap=1 不得返回空串`)
    assert.ok(anchor.startsWith('#') && anchor.endsWith('…'), `${label}：cap=1 只能是「前缀 + 省略号」，实际 ${JSON.stringify(anchor)}`)
    assert.ok(anchor.length <= 2, `${label}：cap=1 最多 2 字（1 字前缀 + 省略号，R5 已记录），实际 ${anchor.length}`)
    assert.equal(loneSurrogateAt(anchor), -1, `${label}：cap=1 不得切出半个代理码元`)
  }

  // cap=2 起：严格 ≤ 上限、截断带省略号、结果必须是原文前缀、不得切半个代理码元。
  for (const [label, body] of [['emoji', emojiTitle], ['CJK', cjkTitle]]) {
    for (let cap = 2; cap <= 8; cap += 1) {
      const anchor = anchorOf(body, cap)
      assert.equal(typeof anchor, 'string')
      assert.ok(anchor.length <= cap, `${label} cap=${cap}：必须 ≤ 上限，实际 ${anchor.length}`)
      assert.ok(anchor.endsWith('…'), `${label} cap=${cap}：截断必须带省略号`)
      assert.ok(body.startsWith(anchor.slice(0, -1)), `${label} cap=${cap}：截断结果必须是原文前缀`)
      assert.equal(loneSurrogateAt(anchor), -1, `${label} cap=${cap}：不得切出半个代理码元`)
      assert.equal(/\\u[dD][89abAB]/u.test(JSON.stringify(anchor)), false, `${label} cap=${cap}：序列化不得出现孤立代理转义`)
    }
  }

  // 小上限下的具体对齐（`## ` 前缀占 3 码元；emoji 占 2 码元）。
  assert.equal(anchorOf(emojiTitle, 2), '#…', 'cap=2：装不下「##」，只留 1 字 + 省略号')
  assert.equal(anchorOf(emojiTitle, 3), '##…', 'cap=3：刚好放下「##」+ 省略号')
  assert.equal(anchorOf(emojiTitle, 4), '## …', 'cap=4：放下「## 」+ 省略号，放不下 emoji')
  assert.equal(anchorOf(emojiTitle, 5), '## …', 'cap=5：放不下「emoji + 省略号」（需 6）→ 仍只到空格')
  assert.equal(anchorOf(emojiTitle, 6), '## 😀…', 'cap=6：完整 emoji + 省略号')
  assert.equal(anchorOf(cjkTitle, 2), '#…')
  assert.equal(anchorOf(cjkTitle, 3), '##…')
})

/* -------------------------------------------------------------------------- */
/* 6. 嵌套围栏与收栏长度矩阵                                                     */
/* -------------------------------------------------------------------------- */

await check('6 嵌套围栏：4 反引号包 3 反引号只被 ≥4 同种标记关闭；3 反引号开栏可被 4 反引号收；5 反引号开栏不被 4 反引号收；反引号 info 带反引号不是开栏', async () => {
  resetSkillSessions()
  const fence = (lines) => skillAnchorsOf(lines.join('\n'), 10)

  // 四反引号包三反引号：内层 3bt 行（两对）都不关闭 4bt 外层，围栏内两个伪标题都不出。
  assert.deepEqual(
    fence(['## 外一', '````md', '```', '## 内一', '```', '## 内二', '````', '## 外二', '']),
    ['## 外一', '## 外二'],
    '4bt 围栏内的 3bt 行是代码内容，不关闭外层；内层伪标题不出、外层收栏后的标题要出',
  )

  // 三反引号开栏 + 四反引号收栏：CommonMark 允许「收栏至少与开栏等长」。
  assert.deepEqual(
    fence(['## 三', '```', '## 内三', '````', '## 外三', '']),
    ['## 三', '## 外三'],
    '4bt 行可以关闭 3bt 开栏（长度不短于开栏）',
  )

  // 五反引号开栏：4bt 不够长不关，5bt 才关。
  assert.deepEqual(
    fence(['## 五', '`````', '## 内五', '````', '## 仍内', '`````', '## 外五', '']),
    ['## 五', '## 外五'],
    '5bt 开栏只被 ≥5 同种标记关闭',
  )

  // 四反引号开栏 + 五反引号收栏（更长也合法）。
  assert.deepEqual(
    fence(['## 八', '````', '## 内八', '`````', '## 外八', '']),
    ['## 八', '## 外八'],
    '5bt 行可以关闭 4bt 开栏',
  )

  // 反引号围栏的 info string 里带反引号 → 不是开栏（CommonMark），其后标题按正文处理。
  assert.deepEqual(
    fence(['````js`x', '## 外六', '````', '']),
    ['## 外六'],
    '4bt 围栏 info 含反引号 → 该行不是开栏，紧跟着的标题必须抽到',
  )

  // 不同标记不互关：``` 围栏里的 ~~~ 行是代码内容；~~~ 里的伪标题仍隐藏。
  assert.deepEqual(
    fence(['## 七', '```', '~~~', '## 内七', '~~~', '```', '## 外七', '']),
    ['## 七', '## 外七'],
    '反引号围栏里的波浪号行不构成收栏，围栏内伪标题必须隐藏',
  )

  // 收栏行带后置文字不算收栏：围栏继续吞到真正的收栏。
  assert.deepEqual(
    fence(['## 九', '````', '## 内九', '```` x', '## 仍内', '````', '## 外九', '']),
    ['## 九', '## 外九'],
    '收栏行只允许空白后缀，带后置文字的行不关闭围栏',
  )
})

/* -------------------------------------------------------------------------- */
/* 7. 会话表淘汰后 lastCatalogSeq 是否复位                                       */
/* -------------------------------------------------------------------------- */

await check('7 会话表淘汰：被淘汰会话重现时 lastCatalogSeq 复位 null、技能表/turnCounter 清空；幸存会话不受影响；复位后才能全量反扫认出已可见目录', async () => {
  resetSkillSessions()
  const victim = skillSessionOf('r8-evict-victim', { maxGiven: 2 })
  victim.lastCatalogSeq = 123
  victim.turnCounter = 7
  victim.skills.set('r8-evict-skill', { turn: 1 })

  for (let index = 1; index <= 128; index += 1) skillSessionOf(`r8-evict-${index}`, { maxGiven: 2 })
  assert.equal(skillSessionRegistry.size, 128, '会话表恒 ≤128')
  assert.equal(skillSessionRegistry.has('r8-evict-victim'), false, '最早创建的会话被淘汰')

  // 幸存会话（最新）的 lastCatalogSeq 与技能表不受淘汰影响。
  const survivor = skillSessionRegistry.get('r8-evict-128')
  survivor.lastCatalogSeq = 77
  survivor.skills.set('r8-survivor-skill', { turn: 2 })
  skillSessionOf('r8-evict-129', { maxGiven: 2 }) // 再挤掉一个最老会话
  assert.equal(skillSessionRegistry.size, 128)
  assert.equal(skillSessionRegistry.has('r8-evict-128'), true, '最新会话仍留在表里')
  assert.equal(survivor.lastCatalogSeq, 77, '淘汰别人不得重置幸存会话的 lastCatalogSeq')
  assert.equal(survivor.skills.size, 1, '淘汰别人不得动幸存会话的技能表')

  // 被淘汰的会话重现：重建全新 state，三个会话级字段全部复位。
  const revived = skillSessionOf('r8-evict-victim', { maxGiven: 2 })
  assert.notEqual(revived, victim, '重现必须拿到新 state，不能复用被淘汰对象')
  assert.equal(revived.lastCatalogSeq, null, 'lastCatalogSeq 必须复位为 null（否则反扫限界会卡在旧锚点）')
  assert.equal(revived.turnCounter, 0)
  assert.equal(revived.skills.size, 0)
  assert.equal(revived.maxGiven, 2, 'maxGiven 按本次调用重新给')

  // 复位成 null 的意义：目录在 3900 条事件之前、仍可见时，全量反扫仍能找到（不误发首发目录）。
  const events = []
  for (let index = 0; index < 4000; index += 1) events.push({ type: 'assistant/message', seq: index, data: {} })
  const catalogEntries = [{ name: 'engram:r8-evict-skill', description: '淘汰后重现' }]
  const catalogHashes = ['0123456789abcdef']
  const catalog = buildCatalogMessage({ entries: catalogEntries, bodyHashes: catalogHashes, update: false })
  events[3900] = { type: 'user/message', seq: 3900, data: { source: catalog.source } }
  const session = { events, seq: 4000, surface: { nodes: [3900] }, eventAt: (index) => events[index] }

  const history = catalogHistoryOf(session, revived)
  assert.equal(history.available, true)
  assert.equal(history.published, true, '复位后按全量反扫（最多回看 4000 条）必须找到 3900 处的目录')
  assert.equal(history.visibleSeq, 3900)
  assert.equal(
    history.visibleDigest,
    catalogDigestOf({ entries: catalogEntries, bodyHashes: catalogHashes }),
    '读回的目录 digest 必须等于发布时快照的 digest（否则会误补发）',
  )

  // 对照：若旧锚点没复位（仍是 123），反扫限界会卡在 122..187，漏掉 3900 的目录，误判「没发过」。
  const stale = catalogHistoryOf(session, { lastCatalogSeq: 123 })
  assert.equal(stale.published, false, '旧锚点会把反扫限界卡在 [122,187]，正面证明「淘汰后必须复位」')
})

/* -------------------------------------------------------------------------- */
/* 8. skillAnchorsOf：无标题文本与深缩进过滤                                     */
/* -------------------------------------------------------------------------- */

await check('8 skillAnchorsOf：「##」无标题文本与 ≥4 空格/tab 深缩进被过滤；只有井号的标题文本按原文保留', async () => {
  resetSkillSessions()
  const body = [
    '##', '## ', '##   ', '###', '#### ', '##\t',
    '\t##\t',
    '## #', '## ##', '##\t#',
    '    ## 四空格',
    '        ## 八空格',
    '            ## 十二空格',
    '\t## 制表符',
    ' \t## 空格制表',
    '## 真一',
    '## 真二',
    '',
  ].join('\n')

  assert.deepEqual(
    skillAnchorsOf(body, 12),
    ['## #', '## ##', '## #', '## 真一', '## 真二'],
    '只认「## + 空白 + 标题文本」的 ATX 标题；无标题文本/深缩进一律过滤；只有井号的标题文本按原文保留',
  )

  const anchors = skillAnchorsOf(body, 12)
  for (const title of ['四空格', '八空格', '十二空格', '制表符', '空格制表']) {
    assert.equal(anchors.some((anchor) => anchor.includes(title)), false, `≥4 空格/tab 缩进里的「${title}」不得成为锚点（缩进代码块）`)
  }

  // 「##」后没有标题文本（行尾、只有空白、只有更多井号但没有分隔空白）→ 都不是二级标题。
  assert.deepEqual(skillAnchorsOf('##\n## \n##   \n###\n####\n##### \n', 5), [], '无标题文本/无分隔空白的井号行不得成为锚点')
  assert.deepEqual(skillAnchorsOf('##\t\n## \t \n', 5), [], '制表符分隔但没有标题文本的也过滤')

  // 只有井号的标题文本是合法 ATX 标题（`## #` / `## ##`），按原文保留。
  assert.deepEqual(skillAnchorsOf('## #\n## ##\n', 5), ['## #', '## ##'], '标题文本是井号时按原文保留')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
