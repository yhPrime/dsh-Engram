/**
 * 0.38 · W4 白盒（第 4 轮）：第 3 轮 5 处修复点复验 + 换新角度边界 / 交叉回归
 *
 * 权威口径：
 *  - docs/计划书/计划书-0.38-记录链路与对象记录-2026-11-20.md §3.6/§3.7；
 *  - 第 3 轮修复 commit bcd48ea（W3/R3/B3/S3 之后）：
 *      ① clipText/clipTag 按码元截断、代理对边界退一格；
 *      ② engram_record 显式族名非字符串明确拒；
 *      ③ engram_type label 前 ensureTagOverrides（冷启动认磁盘方向）+ 多标签先全校验再写；
 *      ④ 族名归属比较全部过 normalizeFamilyName（别名/内部多空格），saveTagOverride 存归一值；
 *      ⑤ 不可见/零宽族名拒；对象 outcome 非字符串先于空判拒。
 *
 * 本文件全部换第 3 轮没打过的角度：
 *  A) clip 边界组合：中文+emoji 混排、输入/截断点从高代理项起头、恰好等于 max、
 *     max=60（tagWarning/validateTagSet 两通道一致）、max=200（tagsRejected）、
 *     max=40（engram_type 报错 / engram_family sources）、55–70 全长度扫射。
 *  B) normalizeFamilyName 在 saveTagOverride / directionsOfFamily / validateDirectionForFamily /
 *     assign 四处的别名/大小写/内部多空格/全角组合是否同一族键；另加「磁盘上的旧原始族名」冷读。
 *  C) 不可见字符组合（纯 \u200b / \u200c\u200d / \u2060 / 混可见字）在
 *     validateFamilyName / engram_record / engram_object 三入口的判定是否一致。
 *  D) outcome 各种非字符串（0/false/{}/new String('ok')/空数组/空串数组/空 String 对象）：
 *     buildSteps 与 engram_object 明确拒、报错含「outcome 只能是」、不写半条对象链；
 *     同时交叉检查 engram_record 的 outcome 类型口径。
 *  E) 交叉链路：登记方向 → clip 超长告警 → rename 迁移（含别名/空格族）→ 冷启动后再用方向，
 *     全链路不串族；反方向（旧族/异族引用）必须拒。
 *
 * 约定：
 *  - 只读 kernel 源码；所有夹具在临时目录（fs.mkdtempSync），不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 不改 kernel/client、不安装、不重启；唯一写盘产物是本测试文件；
 *  - [缺陷] 开头的用例断言的是第 3 轮修复口径 / 本轮任务口径，失败即代表实现与口径不一致。
 *
 * Run: node kernel/tests/iter-038-r4-w4.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { normalizeFamilyName } from '../family-name.js'
import { validateFamilyName } from '../family-tools.js'
import { buildSteps, objectsFile } from '../objects.js'
import { clearStoreReadCache, readStore } from '../store.js'
import {
  TAG_REGISTRY_FILE,
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
  validateDirectionForFamily,
  validateTagSet,
} from '../tag-registry.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

const tempDirs = []

/** 每个夹具先回到内建词，避免进程级词表单例串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w4-${tag}-`))
  tempDirs.push(dir)
  return dir
}

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

function rowsOf(dataDir) {
  clearStoreReadCache(dataDir)
  return readStore(dataDir).experiences
}

function rowOf(dataDir, id) {
  return rowsOf(dataDir).find((row) => row.id === id)
}

function wordlistFile(dataDir) {
  return path.join(dataDir, TAG_REGISTRY_FILE)
}

function familiesFile(dataDir) {
  return path.join(dataDir, 'families.json')
}

/** 截断口径的独立预期：长度 ≤ max 原样；否则按码元截，若 cut-1 落在高代理项则退一格。 */
function clipExpected(text, max) {
  if (text.length <= max) return text
  let cut = max
  if (cut > 0) {
    const code = text.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  }
  return `${text.slice(0, cut)}…`
}

/** 从回执 tagWarning / validateTagSet.warning 里取出第一条「…」回显的标签原文。 */
function quotedTag(warning) {
  const text = String(warning || '')
  const start = text.indexOf('「')
  const end = start < 0 ? -1 : text.indexOf('」', start + 1)
  if (start < 0 || end < 0) return null
  return text.slice(start + 1, end)
}

function isWellFormedText(text) {
  const value = String(text)
  return typeof value.isWellFormed === 'function' ? value.isWellFormed() : true
}

function captureThrow(fn) {
  try {
    fn()
    return null
  } catch (error) {
    return String(error && error.message ? error.message : error)
  }
}

/** 生成长度为 n 的中文 + emoji + 拉丁混排串（不同 n 产生不同的代理对对齐）。 */
function mixedOfLength(n) {
  const prefix = '中'.repeat(n % 4)
  const rest = n - prefix.length
  const pairs = Math.floor(rest / 2)
  const tail = 'a'.repeat(rest - pairs * 2)
  return `${prefix}${'😀'.repeat(pairs)}${tail}`
}

function recordWithTag(call, label, tag) {
  return call('engram_record', {
    intent: `超长标签回执截断探针 ${label}`,
    action: `按契约逐字段写断言并跑绿（截断 ${label}）`,
    outcome: 'success',
    family: '写断言',
    context: [tag],
  })
}

/** 预先铺一条「写断言」经验，给 engram_type label 当落点。 */
function seedWriteAssertRow(call) {
  const seed = call('engram_record', {
    intent: '写契约断言的做法',
    action: '按契约逐字段写断言',
    outcome: 'success',
    family: '写断言',
  })
  assert.ok(seed.id, `铺底记录应成功：${JSON.stringify(seed)}`)
  return seed
}

// 全局词表入口统一从这里开始。
resetTagOverridesForTests()

/* ================================================================== */
/* A. clipText / clipTag 截断边界（60 / 200 / 40，中文+emoji 混排）   */
/* ================================================================== */

check('A1 clip 60：中文+emoji 恰好 60 码元不截，clipTag（validateTagSet）与 clipText（tagWarning）两通道一致', () => {
  const dir = newDir('clip-60-exact')
  const call = makeTools(dir)
  const tag = '中'.repeat(30) + '😀'.repeat(15) // 30 + 30 = 60 码元
  assert.equal(tag.length, 60, '夹具长度应为 60 码元')
  assert.equal(quotedTag(validateTagSet([tag]).warning), tag, '恰好 60 码元不应截断（clipTag 通道）')

  const out = recordWithTag(call, 'exact60', tag)
  assert.equal(quotedTag(out.tagWarning), tag, '恰好 60 码元不应截断（clipText/tagWarning 通道）')
  assert.deepEqual(out.tagsRejected, [tag], 'tagsRejected 是 200 通道，60 码元同样原样回显')
})

check('A2 clip 60：61 码元且截断点落在高代理项 → 退一格到 59+省略号（不劈 emoji，两通道一致）', () => {
  const dir = newDir('clip-60-split')
  const call = makeTools(dir)
  const tag = '中'.repeat(31) + '😀'.repeat(15) // 31 + 30 = 61 码元
  assert.equal(tag.length, 61)
  const boundary = tag.charCodeAt(59)
  assert.ok(boundary >= 0xd800 && boundary <= 0xdbff, `夹具第 60 个码元应是高代理项，实际 0x${boundary.toString(16)}`)
  const expected = `${tag.slice(0, 59)}…`
  assert.equal(expected.length, 60, '退一格后 59 码元 + 省略号 = 60 码元')

  assert.equal(quotedTag(validateTagSet([tag]).warning), expected, 'clipTag 应退一格到代理对前')
  const out = recordWithTag(call, 'split60', tag)
  assert.equal(quotedTag(out.tagWarning), expected, 'clipText 应与 clipTag 同口径')
  assert.equal(isWellFormedText(expected), true, '截断结果不得含孤立代理项')
})

check('A3 clip 60：输入从高代理项起头（emoji 开头），截断点落在低代理项后 → 不额外退格、语义不变', () => {
  const dir = newDir('clip-60-emoji-head')
  const call = makeTools(dir)
  const tag = '😀'.repeat(30) + '中' // 0 位就是高代理项；60 + 1 = 61 码元
  assert.equal(tag.length, 61)
  assert.ok(tag.charCodeAt(0) >= 0xd800 && tag.charCodeAt(0) <= 0xdbff, '输入应从高代理项起头')
  const boundary = tag.charCodeAt(59)
  assert.ok(boundary >= 0xdc00 && boundary <= 0xdfff, `第 60 个码元应是低代理项，实际 0x${boundary.toString(16)}`)
  const expected = `${tag.slice(0, 60)}…` // 30 个完整 emoji
  assert.equal(quotedTag(validateTagSet([tag]).warning), expected)
  const out = recordWithTag(call, 'emojihead60', tag)
  assert.equal(quotedTag(out.tagWarning), expected)
  assert.equal(isWellFormedText(expected), true)
})

check('A4 clip 60：BMP 中文超过边界仍按 60 码元截（60/200 边界语义不因退格逻辑改变）', () => {
  const dir = newDir('clip-60-bmp')
  const call = makeTools(dir)
  const tag = '中'.repeat(60) + '😀' // 62 码元，第 60 个码元是中文
  assert.equal(tag.charCodeAt(59), '中'.charCodeAt(0))
  const expected = `${tag.slice(0, 60)}…` // 60 中文 + 省略号 = 61 码元
  assert.equal(expected.length, 61)
  assert.equal(quotedTag(validateTagSet([tag]).warning), expected)
  assert.equal(quotedTag(recordWithTag(call, 'bmp60', tag).tagWarning), expected)
})

check('A5 clip 60 扫射：55–70 每个长度都与独立预期一致、结果始终是合法文本', () => {
  const problems = []
  for (let n = 55; n <= 70; n += 1) {
    const text = mixedOfLength(n)
    assert.equal(text.length, n, `夹具长度应为 ${n}`)
    const quoted = quotedTag(validateTagSet([text]).warning)
    const expected = clipExpected(text, 60)
    if (quoted !== expected) problems.push(`长度 ${n}：回显 ${JSON.stringify(quoted)} ≠ 预期 ${JSON.stringify(expected)}`)
    if (!isWellFormedText(quoted)) problems.push(`长度 ${n}：回显含孤立代理项`)
    if (n <= 60 && quoted !== text) problems.push(`长度 ${n}：≤ 60 不应截断`)
    if (n > 60 && !String(quoted).endsWith('…')) problems.push(`长度 ${n}：> 60 应以省略号结尾`)
  }
  assert.equal(problems.length, 0, problems.join('；'))
})

check('A6 clip 200：中文+emoji 恰好 200 码元不截（tagsRejected 通道）', () => {
  const dir = newDir('clip-200-exact')
  const call = makeTools(dir)
  const tag = '中'.repeat(100) + '😀'.repeat(50) // 100 + 100 = 200 码元
  assert.equal(tag.length, 200)
  const out = recordWithTag(call, 'exact200', tag)
  assert.deepEqual(out.tagsRejected, [tag], '恰好 200 码元应原样回显')
  assert.equal(out.tagsRejected[0].length, 200)
})

check('A7 clip 200：201 码元 BMP → 截 200 + 省略号（200 边界不变）', () => {
  const dir = newDir('clip-200-bmp')
  const call = makeTools(dir)
  const tag = '中'.repeat(201)
  const expected = `${tag.slice(0, 200)}…`
  const out = recordWithTag(call, 'bmp201', tag)
  assert.deepEqual(out.tagsRejected, [expected], '201 个 BMP 码元应截成 200 + 省略号')
  assert.equal(out.tagsRejected[0].length, 201)
})

check('A8 clip 200：201 码元且第 200 个码元是高代理项 → 退一格到 199+省略号（不劈 emoji）', () => {
  const dir = newDir('clip-200-split')
  const call = makeTools(dir)
  const tag = '中'.repeat(101) + '😀'.repeat(50) // 101 + 100 = 201 码元
  assert.equal(tag.length, 201)
  const boundary = tag.charCodeAt(199)
  assert.ok(boundary >= 0xd800 && boundary <= 0xdbff, `夹具第 200 个码元应是高代理项，实际 0x${boundary.toString(16)}`)
  const expected = `${tag.slice(0, 199)}…`
  assert.equal(expected.length, 200, '退一格后 199 码元 + 省略号 = 200 码元')
  const out = recordWithTag(call, 'split200', tag)
  assert.deepEqual(out.tagsRejected, [expected])
  assert.equal(isWellFormedText(expected), true)
})

check('A9 clip 40（engram_type 报错通道）：恰好 40 码元不截，报错回显完整标签', () => {
  const dir = newDir('clip-40-exact')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const tag = '中'.repeat(20) + '😀'.repeat(10) // 20 + 20 = 40 码元
  assert.equal(tag.length, 40)
  const message = captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: [tag], facet: 'topic' }))
  assert.notEqual(message, null, '超长标签应报错')
  const quoted = (String(message).match(/标签不合规：「([\s\S]*?)」/u) || [])[1]
  assert.equal(quoted, tag, `恰好 40 码元应完整回显：${message}`)
})

check('A10 clip 40（engram_type 报错通道）：41 码元且第 40 个码元是高代理项 → 退一格到 39+省略号', () => {
  const dir = newDir('clip-40-split')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const tag = '中'.repeat(21) + '😀'.repeat(10) // 21 + 20 = 41 码元
  assert.equal(tag.length, 41)
  const boundary = tag.charCodeAt(39)
  assert.ok(boundary >= 0xd800 && boundary <= 0xdbff, `夹具第 40 个码元应是高代理项，实际 0x${boundary.toString(16)}`)
  const expected = `${tag.slice(0, 39)}…`
  const message = captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: [tag], facet: 'topic' }))
  assert.notEqual(message, null)
  const quoted = (String(message).match(/标签不合规：「([\s\S]*?)」/u) || [])[1]
  assert.equal(quoted, expected, `报错回显应退一格：${message}`)
  assert.equal(isWellFormedText(message), true, '整条报错不得含孤立代理项')
})

check('A11 clip 40（engram_type 报错通道）：41 个 BMP 中文仍按 40 码元截断', () => {
  const dir = newDir('clip-40-bmp')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const tag = '中'.repeat(41)
  const expected = `${tag.slice(0, 40)}…`
  const message = captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: [tag], facet: 'topic' }))
  assert.notEqual(message, null)
  const quoted = (String(message).match(/标签不合规：「([\s\S]*?)」/u) || [])[1]
  assert.equal(quoted, expected)
})

check('A12 clip 40（engram_family sources 通道）：恰好 40 不截、43 且截断点在高代理项 → 39+省略号', () => {
  const dir = newDir('clip-40-family')
  const call = makeTools(dir)
  const exact = '中'.repeat(20) + '😀'.repeat(10) // 40 码元
  const exactOut = call('engram_family', { action: 'rename', family: exact, newName: '跑测试断言' })
  assert.deepEqual(exactOut.sources, [exact], '恰好 40 码元不应截断')

  const split = '中'.repeat(21) + '😀'.repeat(11) // 21 + 22 = 43 码元
  assert.equal(split.length, 43)
  const boundary = split.charCodeAt(39)
  assert.ok(boundary >= 0xd800 && boundary <= 0xdbff, `夹具第 40 个码元应是高代理项，实际 0x${boundary.toString(16)}`)
  const expected = `${split.slice(0, 39)}…`
  const splitOut = call('engram_family', { action: 'rename', family: split, newName: '跑测试断言' })
  assert.deepEqual(splitOut.sources, [expected], `sources 应按 40 码元退格截断：${JSON.stringify(splitOut.sources)}`)
  assert.equal(isWellFormedText(expected), true)
})

/* ================================================================== */
/* B. normalizeFamilyName 四处（saveTagOverride / directionsOfFamily / */
/*    validateDirectionForFamily / assign）族键是否一致                 */
/* ================================================================== */

check('B1 saveTagOverride：别名/大小写/内部多空格/全角族名都存成 normalizeFamilyName 的归一值', () => {
  const dir = newDir('norm-save')
  const cases = [
    ['契约断言', 'NPM   TEST', '跑测试'],
    ['回归断言', 'ＧＩＴ　ＰＵＳＨ', 'git 推送'],
    ['探针先行', '  跑 测试  ', '跑测试'],
    ['负控先行', 'Git    Push', 'git 推送'],
  ]
  for (const [name, raw, expected] of cases) {
    assert.equal(normalizeFamilyName(raw), expected, `归一函数自身应把 ${JSON.stringify(raw)} 折成 ${expected}`)
    saveTagOverride(dir, { name, facet: 'direction', family: raw })
  }
  const entries = readTagOverrides(dir)
  for (const [name, raw, expected] of cases) {
    const entry = entries.find((item) => item.name === name)
    assert.ok(entry, `应能读回 ${name}`)
    assert.equal(entry.family, expected, `saveTagOverride 应存归一值（${JSON.stringify(raw)} → ${expected}），实际 ${JSON.stringify(entry.family)}`)
  }
})

check('B2 directionsOfFamily：别名/大小写/多空格/全角查询都命中同一个族，且不串到邻族', () => {
  const dir = newDir('norm-directions')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: 'NPM   TEST' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: 'git   PUSH' })

  for (const raw of ['npm test', 'NPM   TEST', '  跑 测试 ', 'pnpm   test']) {
    const names = directionsOfFamily(raw)
    assert.ok(names.includes('契约断言'), `directionsOfFamily(${JSON.stringify(raw)}) 应含契契约断言，实际 ${JSON.stringify(names)}`)
    assert.equal(names.includes('回归断言'), false, `directionsOfFamily(${JSON.stringify(raw)}) 不应串到 git 推送 的方向`)
  }
  for (const raw of ['git push', 'GIT   PUSH', 'ＧＩＴ　ＰＵＳＨ']) {
    const names = directionsOfFamily(raw)
    assert.ok(names.includes('回归断言'), `directionsOfFamily(${JSON.stringify(raw)}) 应含回归断言，实际 ${JSON.stringify(names)}`)
    assert.equal(names.includes('契约断言'), false, `directionsOfFamily(${JSON.stringify(raw)}) 不应串到跑测试的方向`)
  }
})

check('B3 validateDirectionForFamily：别名/空格族视为同族；异族、未登记、非方向词都拒', () => {
  const dir = newDir('norm-validate')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: 'NPM   TEST' })

  for (const raw of ['npm test', 'NPM   TEST', '  跑 测试 ', 'pnpm test']) {
    const result = validateDirectionForFamily('契约断言', raw)
    assert.equal(result.ok, true, `族 ${JSON.stringify(raw)} 应归一成跑测试：${JSON.stringify(result)}`)
  }
  const mismatch = validateDirectionForFamily('契约断言', 'git 推送')
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.reason, /跑测试/u)
  assert.match(mismatch.reason, /git 推送/u)

  const emptyFamily = validateDirectionForFamily('契约断言', '')
  assert.equal(emptyFamily.ok, true, 'family 为空时只校验「是已登记方向」')

  const unknown = validateDirectionForFamily('自由文本方向', '跑测试')
  assert.equal(unknown.ok, false)
  assert.match(unknown.reason, /已登记/u)

  const notDirection = validateDirectionForFamily('问答', '跑测试')
  assert.equal(notDirection.ok, false, '主题面内建词不是方向标签')
  assert.match(notDirection.reason, /不是方向标签/u)
})

check('B4 旧磁盘原始族名（未归一）：directionsOfFamily / validateDirectionForFamily / engram_record / assign 都按归一键处理', () => {
  const dir = newDir('norm-legacy-raw')
  // 历史上写盘可能留下未归一的族名；本轮只读它，验证比较点都过 normalizeFamilyName。
  fs.writeFileSync(wordlistFile(dir), `${JSON.stringify({
    version: 1,
    tags: [{ name: '约定探针', facet: 'direction', description: '', aliases: [], family: 'NPM   TEST' }],
  }, null, 2)}\n`, 'utf8')
  ensureTagOverrides(dir)

  assert.ok(directionsOfFamily('npm test').includes('约定探针'), 'directionsOfFamily 应归一查询')
  assert.equal(validateDirectionForFamily('约定探针', '跑测试').ok, true, 'validateDirectionForFamily 应归一族键')
  assert.equal(normalizeFamilyName(directionFamilyOf('约定探针')), '跑测试', 'directionFamilyOf 返回原始值，交给调用方归一')

  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '跑测试并核对断言（旧原始族名）',
    action: '跑测试并核对断言（旧原始族名）',
    outcome: 'success',
    family: '跑测试',
    context: ['约定探针'],
  })
  assert.ok(row.id, `旧原始族名下的方向应能被记录路径认到：${JSON.stringify(row)}`)
  assert.deepEqual(row.tags, ['约定探针'], `方向不应被误判跨族：${JSON.stringify(row.tags)}`)

  const assigned = call('engram_family', { action: 'assign', ids: [row.id], family: 'NPM  TEST' })
  assert.equal(assigned.changed, 1, JSON.stringify(assigned))
  assert.deepEqual(rowOf(dir, row.id).context, ['约定探针'], 'assign 到同一（归一）族不应摘方向')
})

check('B5 assign：目标族用别名/多空格写法时，与行族的归一键相同 → 不摘本族方向、非方向标签保留', () => {
  const dir = newDir('norm-assign-same')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: 'npm   TEST' })
  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '写契约断言的做法（别名族）',
    action: '按契约逐字段写断言（别名族）',
    outcome: 'success',
    family: 'NPM  TEST',
    context: ['契约断言', 'Word'],
  })
  assert.ok(row.id, JSON.stringify(row))
  assert.deepEqual(rowOf(dir, row.id).context, ['契约断言', 'Word'])

  const out = call('engram_family', { action: 'assign', ids: [row.id], family: '  跑 测试 ' })
  assert.equal(out.changed, 1, JSON.stringify(out))
  const after = rowOf(dir, row.id)
  assert.equal(after.family, '跑测试')
  assert.deepEqual(after.context, ['契约断言', 'Word'], `同族 assign 不应摘方向：${JSON.stringify(after.context)}`)
})

check('B6 assign（负控）：换到真正不同的族时方向被摘、非方向标签保留', () => {
  const dir = newDir('norm-assign-other')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: 'npm test' })
  const call = makeTools(dir)
  const row = call('engram_record', {
    intent: '写契约断言的做法（换族负控）',
    action: '按契约逐字段写断言（换族负控）',
    outcome: 'success',
    family: '跑测试',
    context: ['契约断言', 'Word'],
  })
  assert.ok(row.id, JSON.stringify(row))
  const out = call('engram_family', { action: 'assign', ids: [row.id], family: '改代码' })
  assert.equal(out.changed, 1)
  const after = rowOf(dir, row.id)
  assert.equal(after.family, '改代码')
  assert.deepEqual(after.context, ['Word'], `异族 assign 应摘掉方向、保留 Word：${JSON.stringify(after.context)}`)
})

/* ================================================================== */
/* C. 不可见 / 零宽字符族名：三入口一致拒；混可见字的边界               */
/* ================================================================== */

const PURE_INVISIBLE_FAMILIES = ['\u200b', '\u200c\u200d', '\u2060', '\u200b\u200c\u200d', '\u200b\u3000', '\ufeff\u200b']

check('C1 validateFamilyName：纯零宽/不可见字符组合（含混全角空格/BOM）一律按空族名拒', () => {
  for (const family of PURE_INVISIBLE_FAMILIES) {
    assert.throws(() => validateFamilyName(family), /族名不能为空/u, `family=${JSON.stringify(family)} 应被拒`)
  }
})

check('C2 engram_record：纯零宽/不可见字符族名 skipped，不落任何行', () => {
  const dir = newDir('zero-record')
  const call = makeTools(dir)
  for (const family of PURE_INVISIBLE_FAMILIES) {
    const out = call('engram_record', {
      intent: `零宽族名探针 ${JSON.stringify(family)}`,
      action: '按契约逐字段写断言（零宽族探针）',
      outcome: 'success',
      family,
      force: true,
    })
    assert.equal(out.skipped, true, `family=${JSON.stringify(family)} 应明确拒记：${JSON.stringify(out)}`)
    assert.match(String(out.reason || ''), /族名不能为空/u)
  }
  assert.equal(rowsOf(dir).length, 0, '被拒的零宽族记录不得落库')
})

check('C3 engram_object：纯零宽/不可见字符族名抛错，不写 objects.jsonl / families.json（不留半条）', () => {
  const dir = newDir('zero-object')
  const call = makeTools(dir)
  for (let index = 0; index < PURE_INVISIBLE_FAMILIES.length; index += 1) {
    const family = PURE_INVISIBLE_FAMILIES[index]
    assert.throws(
      () => call('engram_object', { action: 'create', object: `零宽对象 ${index}`, chain: [{ family }] }),
      /族名不能为空/u,
      `family=${JSON.stringify(family)} 应被拒`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的对象不得写出 objects.jsonl')
  assert.equal(fs.existsSync(familiesFile(dir)), false, '被拒的族不得写进 families.json')
})

check('[缺陷] 零宽字符混入可见字：三入口仍一致接受，产生肉眼同名的隐形族（应一并拒）', () => {
  const problems = []
  const mixedVariants = ['写\u200b断言', '写\u200c\u200d断言', '写\u2060断言', '写\ufeff断言']
  for (const family of mixedVariants) {
    const message = captureThrow(() => validateFamilyName(family))
    if (message === null) problems.push(`validateFamilyName 接受 ${JSON.stringify(family)}（仍含零宽/不可见字符）`)
  }

  const dir = newDir('zero-mixed')
  const call = makeTools(dir)
  const seed = call('engram_record', {
    intent: '写断言的可见族铺底',
    action: '按契约逐字段写断言',
    outcome: 'success',
    family: '写断言',
  })
  assert.ok(seed.id, JSON.stringify(seed))

  const mixed = '写\u200b断言'
  const mixedOut = call('engram_record', {
    intent: '写断言的另一条做法（零宽混排族）',
    action: '按契约逐字段写断言（零宽混排族）',
    outcome: 'success',
    family: mixed,
  })
  if (mixedOut.skipped !== true) {
    const row = rowOf(dir, mixedOut.id)
    problems.push(`engram_record 接受零宽混排族名，落库 family=${JSON.stringify(row && row.family)}`)
  }

  let objectError = null
  let objectOut = null
  try {
    objectOut = call('engram_object', { action: 'create', object: '零宽混排对象', chain: [{ family: mixed }] })
  } catch (error) {
    objectError = String(error && error.message ? error.message : error)
  }
  if (objectError === null) problems.push(`engram_object 接受零宽混排族名（对象 id=${objectOut && objectOut.id}）`)

  if (mixedOut.skipped !== true) {
    const listed = (call('engram_family', { action: 'list' }).families || []).map((item) => item.family)
    if (listed.includes('写断言') && listed.includes(mixed)) {
      problems.push(`「写断言」与含零宽空格的同名族「写\\u200b断言」并存：${JSON.stringify(listed)}`)
    }
  }

  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：族名只要含零宽/不可见字符（\\u200b/\\u200c/\\u200d/\\u2060 等）就与纯零宽同口径拒收，`
    + '否则会造出肉眼同名、实际不同的隐形族，重记时还会把可见族顶掉',
  )
})

/* ================================================================== */
/* D. outcome 非字符串：对象步明确拒 + engram_record 类型口径交叉          */
/* ================================================================== */

const resolveFamily = (name) => `fam:${name}`
const NON_STRING_OUTCOMES = [0, false, {}, new String('ok')]

check('D1 buildSteps：0/false/{}/new String(ok) → 明确拒，报错含「outcome 只能是」+「收到非字符串」', () => {
  for (const outcome of NON_STRING_OUTCOMES) {
    assert.throws(
      () => buildSteps([{ family: '跑测试', outcome }], resolveFamily),
      (error) => /outcome 只能是/u.test(error.message) && /收到非字符串/u.test(error.message),
      `outcome=${Object.prototype.toString.call(outcome)} 应报「对象步的 outcome 只能是 …（收到非字符串）」`,
    )
  }
})

check('D2 buildSteps（第 3 轮修复复验）：空数组/空串数组/空 String 对象也不能被当「未提供」', () => {
  for (const outcome of [[], [''], new String('')]) {
    assert.throws(
      () => buildSteps([{ family: '跑测试', outcome }], resolveFamily),
      /收到非字符串/u,
      `outcome=${Object.prototype.toString.call(outcome)} 应先于空判被当成非字符串拒`,
    )
  }
})

check('D3 buildSteps：合法原始值语义不变（ok 不落、空/空白视为未提供、failed 归一、大写拒）', () => {
  assert.equal(buildSteps([{ family: '跑测试', outcome: 'ok' }], resolveFamily)[0].outcome, undefined, 'ok 是默认值不应落库')
  assert.equal(buildSteps([{ family: '跑测试', outcome: ' failed ' }], resolveFamily)[0].outcome, 'failed', '两端空白应归一')
  assert.equal(buildSteps([{ family: '跑测试', outcome: 'skipped' }], resolveFamily)[0].outcome, 'skipped')
  for (const outcome of [undefined, null, '', '   ']) {
    assert.equal(
      buildSteps([{ family: '跑测试', outcome }], resolveFamily)[0].outcome,
      undefined,
      `outcome=${JSON.stringify(outcome)} 应视为未提供`,
    )
  }
  assert.throws(() => buildSteps([{ family: '跑测试', outcome: 'OK' }], resolveFamily), /outcome 只能是/u, 'outcome 大小写敏感')
})

check('D4 engram_object create：outcome 非字符串抛错，且不写 objects.jsonl / families.json', () => {
  const dir = newDir('object-outcome-create')
  const call = makeTools(dir)
  for (const outcome of NON_STRING_OUTCOMES) {
    assert.throws(
      () => call('engram_object', { action: 'create', object: `类型探针 ${String(outcome)}`, chain: [{ family: '跑测试', outcome }] }),
      /outcome 只能是/u,
      `outcome=${Object.prototype.toString.call(outcome)} 应被拒`,
    )
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的 create 不得写出 objects.jsonl')
  assert.equal(fs.existsSync(familiesFile(dir)), false, '被拒的 create 不得顺带写 families.json')
})

check('D5 engram_object append/branch：outcome 非字符串被拒后 objects.jsonl 字节不变（不半写）', () => {
  const dir = newDir('object-outcome-atomic')
  const call = makeTools(dir)
  const created = call('engram_object', { action: 'create', object: '原子性对象', chain: [{ family: '跑测试', note: '铺底' }] })
  assert.ok(created.id, JSON.stringify(created))
  const before = fs.readFileSync(objectsFile(dir), 'utf8')

  const failed = [
    ['append', { action: 'append', object: '原子性对象', chain: [{ family: '跑测试', outcome: {} }] }],
    ['branch', { action: 'branch', object: '原子性对象', chainIndex: 1, stepPath: [1], when: '撞到 X', steps: [{ family: '跑测试', outcome: [] }] }],
  ]
  for (const [label, args] of failed) {
    assert.throws(() => call('engram_object', args), /outcome 只能是/u, `${label} 应拒非字符串 outcome`)
    assert.equal(fs.readFileSync(objectsFile(dir), 'utf8'), before, `${label} 被拒后 objects.jsonl 不得变化`)
  }
})

check('D6 engram_record：0/false/{} 与 new String(ok) 都报「outcome 只能是」（值枚举兜底）', () => {
  const dir = newDir('record-outcome-invalid')
  const call = makeTools(dir)
  for (const outcome of [...NON_STRING_OUTCOMES, new String('ok')]) {
    const message = captureThrow(() => call('engram_record', {
      intent: `非字符串 outcome 无效值 ${Object.prototype.toString.call(outcome)}`,
      action: '按契约逐字段写断言（outcome 类型探针）',
      outcome,
      family: '写断言',
    }))
    assert.notEqual(message, null, `outcome=${Object.prototype.toString.call(outcome)} 应报错`)
    assert.match(String(message), /outcome 只能是/u, `报错应含「outcome 只能是」：${message}`)
  }
})

check('[缺陷] engram_record：可 stringify 成合法词的非字符串 outcome（new String(success)/[success]/带 toString 对象）仍被 String() 收下', () => {
  const dir = newDir('record-outcome-stringify')
  const call = makeTools(dir)
  const problems = []
  const cases = [
    ['new String(success)', new String('success')],
    ['[success]', ['success']],
    ['{toString:failed}', { toString() { return 'failed' } }],
  ]
  for (let index = 0; index < cases.length; index += 1) {
    const [label, outcome] = cases[index]
    let receipt = null
    let message = null
    try {
      receipt = call('engram_record', {
        intent: `可 stringify 的非字符串 outcome ${label}`,
        action: `按契约逐字段写断言（可 stringify ${index}）`,
        outcome,
        family: '写断言',
      })
    } catch (error) {
      message = String(error && error.message ? error.message : error)
    }
    if (message === null) {
      problems.push(`${label} 未拒：String() 得「${String(outcome)}」，回执 outcome=${receipt && receipt.outcome}`)
    } else if (!/outcome 只能是/u.test(message)) {
      problems.push(`${label} 报错文案不含「outcome 只能是」：${message}`)
    }
  }
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：非字符串 outcome 一律拒并报「outcome 只能是」，与对象步的 typeof 校验同口径`
    + '（store.js 的 String(input.outcome) 不能兜住数组 / 对象 / String 包装）',
  )
})

/* ================================================================== */
/* E. 交叉链路：登记方向 → clip 告警 → rename 迁移 → 冷启动再用方向    */
/* ================================================================== */

check('E1 全链路：登记方向 → 超长标签告警（60/200 双通道）→ rename 迁移 → 冷启动后再用，不串族', () => {
  const dir = newDir('chain-main')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)

  const labeled = call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言'], facet: 'direction', family: '写断言' })
  assert.ok((labeled.labels || []).includes('契约断言'), JSON.stringify(labeled))

  // clip 超长告警：一条 201 码元标签，两处 max 同时被触发。
  const longTag = '中'.repeat(101) + '😀'.repeat(50)
  assert.equal(longTag.length, 201)
  const withWarning = call('engram_record', {
    intent: '超长标签告警与方向共存的读法',
    action: '按契约逐字段写断言（超长标签告警）',
    outcome: 'success',
    family: '写断言',
    context: [longTag, '契约断言'],
  })
  assert.ok(withWarning.id, JSON.stringify(withWarning))
  assert.equal(withWarning.tagsRejected[0], clipExpected(longTag, 200), 'tagsRejected 应走 200 截断')
  assert.equal(quotedTag(withWarning.tagWarning), clipExpected(longTag, 60), 'tagWarning 应走 60 截断')
  assert.equal(isWellFormedText(withWarning.tagWarning), true, '告警文本不得含孤立代理项')
  assert.deepEqual(withWarning.tags, ['契约断言'], `合法方向应保留、超长标签应被拒：${JSON.stringify(withWarning.tags)}`)
  assert.equal(String(withWarning.tagWarning || '').includes('不属于'), false, '同族方向不应报跨族告警')

  // rename：族迁移，方向归属必须跟着走。
  const renamed = call('engram_family', { action: 'rename', family: '写断言', newName: '跑测试断言' })
  assert.equal(renamed.target, '跑测试断言', JSON.stringify(renamed))
  assert.ok(renamed.changed >= 1, JSON.stringify(renamed))
  const registryEntry = readTagOverrides(dir).find((item) => item.name === '契约断言')
  assert.equal(registryEntry.family, '跑测试断言', `方向归属应迁到新族：${JSON.stringify(registryEntry)}`)
  assert.deepEqual(directionsOfFamily('写断言'), [], '旧族名下不应还有方向')
  assert.ok(directionsOfFamily('跑测试断言').includes('契约断言'), '新族名下应有该方向')
  for (const row of rowsOf(dir)) {
    assert.equal(row.family, '跑测试断言', `rename 后所有行应迁到新族：${JSON.stringify(row.family)}`)
  }

  // 冷启动（模拟新进程）：内存词表清空，写路径必须自己从磁盘加载已迁移的方向。
  resetTagOverridesForTests()
  const reused = call('engram_record', {
    intent: '改名后的族继续引用同一方向',
    action: '按契约逐字段写断言（改名后冷启动）',
    outcome: 'success',
    family: '跑测试断言',
    context: ['契约断言'],
  })
  assert.notEqual(reused.skipped, true, `冷启动后合法方向应可用：${JSON.stringify(reused)}`)
  assert.deepEqual(reused.tags, ['契约断言'])
  assert.equal(String(reused.tagWarning || '').includes('不属于'), false, '冷启动后不得把同族方向误判跨族')
})

check('E2 反方向：rename 后旧族名/异族引用同一方向都拒，且不写错族', () => {
  const dir = newDir('chain-negative')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言'], facet: 'direction', family: '写断言' })
  call('engram_family', { action: 'rename', family: '写断言', newName: '跑测试断言' })

  for (const family of ['写断言', '改代码']) {
    const out = call('engram_record', {
      intent: `改名后跨族引用方向 ${family}`,
      action: `按契约逐字段写断言（跨族 ${family}）`,
      outcome: 'success',
      family,
      context: ['契约断言'],
    })
    assert.equal(out.skipped, true, `family=${family} 引用跑测试断言的方向应拒：${JSON.stringify(out)}`)
    assert.match(String(out.reason || ''), /跑测试断言/u, `拒收原因应指出真实归属族：${out.reason}`)
  }

  const other = call('engram_record', {
    intent: '改代码的普通做法',
    action: '改代码修逻辑',
    outcome: 'success',
    family: '改代码',
  })
  assert.ok(other.id, JSON.stringify(other))
  const message = captureThrow(() => call('engram_type', {
    action: 'label', id: other.id, labels: ['契约断言'], facet: 'direction', family: '跑测试断言',
  }))
  assert.notEqual(message, null, '异族行引用该方向应被 engram_type 拒')
  assert.match(String(message), /不符/u)
  assert.equal(rowOf(dir, other.id).context.includes('契约断言'), false, '被拒的 label 不得写进行')
})

check('E3 别名族全链路：方向登记在别名族下 → 用别名族记 → 用原始别名 rename 迁移 → 冷启动后再用', () => {
  const dir = newDir('chain-alias')
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: 'npm   TEST' })
  assert.equal(readTagOverrides(dir).find((item) => item.name === '回归断言').family, '跑测试', '登记时应存归一值')

  const call = makeTools(dir)
  const seed = call('engram_record', {
    intent: '跑测试并核对断言（别名族链路）',
    action: '跑测试并核对断言（别名族链路）',
    outcome: 'success',
    family: 'NPM  TEST',
    context: ['回归断言'],
  })
  assert.ok(seed.id, JSON.stringify(seed))
  assert.equal(rowOf(dir, seed.id).family, '跑测试', '行族应落归一值')
  assert.deepEqual(rowOf(dir, seed.id).context, ['回归断言'])

  const renamed = call('engram_family', { action: 'rename', family: 'NPM   TEST', newName: '四轮回归' })
  assert.equal(renamed.target, '四轮回归', JSON.stringify(renamed))
  assert.equal(renamed.changed, 1, JSON.stringify(renamed))
  assert.equal(readTagOverrides(dir).find((item) => item.name === '回归断言').family, '四轮回归', '方向归属应迁到新族')
  assert.deepEqual(directionsOfFamily('跑测试'), [], '旧归一族名下不应还有方向')
  assert.ok(directionsOfFamily('四轮回归').includes('回归断言'), '新族下应有该方向')

  assert.equal(validateDirectionForFamily('回归断言', '四轮 回归').ok, true, '新族带内部空格也应归一同族')
  assert.equal(validateDirectionForFamily('回归断言', 'npm  TEST').ok, false, '迁移后旧别名族不再拥有该方向')

  resetTagOverridesForTests()
  const reused = call('engram_record', {
    intent: '四轮回归冷启动再引用方向',
    action: '跑测试并核对断言（四轮回归冷启动）',
    outcome: 'success',
    family: '四轮 回归',
    context: ['回归断言'],
  })
  assert.notEqual(reused.skipped, true, `冷启动后新族方向应可用：${JSON.stringify(reused)}`)
  assert.deepEqual(reused.tags, ['回归断言'])
})

/* ================================================================== */
/* F. 第 3 轮点②③复验：engram_record 族名类型 / engram_type 冷启动与原子性   */
/* ================================================================== */

check('F1 engram_record：显式族名数字/数组/对象/String 包装/Symbol/BigInt 都明确拒，不落行', () => {
  const dir = newDir('family-type')
  const call = makeTools(dir)
  const cases = [
    ['数字', 123],
    ['数组', ['写断言']],
    ['对象', { toString() { return '写断言' } }],
    ['String 包装', new String('写断言')],
    ['Symbol', Symbol('写断言')],
    ['BigInt', 10n],
    ['布尔', true],
  ]
  for (const [label, family] of cases) {
    const out = call('engram_record', {
      intent: `非字符串族名类型探针 ${label}`,
      action: '按契约逐字段写断言（族名类型探针）',
      outcome: 'success',
      family,
      force: true,
    })
    assert.equal(out.skipped, true, `family=${label} 应明确拒记：${JSON.stringify(out)}`)
    assert.match(String(out.reason || ''), /族名必须是字符串/u, `family=${label} 的拒收原因应写明类型：${out.reason}`)
  }
  assert.equal(rowsOf(dir).length, 0, '类型不合法的 family 不得静默按推导族落库')

  // 对照：null / undefined / '' 是「没给」，按动作推导族。
  for (const [label, family] of [['null', null], ['undefined', undefined], ['空串', '']]) {
    const out = call('engram_record', {
      intent: `未给族名的对照 ${label}`,
      action: '按契约逐字段写断言（未给族名对照）',
      outcome: 'success',
      family,
    })
    assert.notEqual(out.skipped, true, `family=${label} 应走「未提供」：${JSON.stringify(out)}`)
    assert.equal(rowOf(dir, out.id).family, '写断言', `family=${label} 时应按动作推导出「写断言」`)
  }
})

check('F2 engram_type label 冷启动：磁盘上已登记方向（含旧原始别名族名）不带 facet 也能认到', () => {
  // 冷启动 A：普通族名。
  const dirA = newDir('type-cold-plain')
  const callA = makeTools(dirA)
  const seedA = seedWriteAssertRow(callA)
  resetTagOverridesForTests()
  fs.writeFileSync(wordlistFile(dirA), `${JSON.stringify({
    version: 1,
    tags: [{ name: '约定探针', facet: 'direction', description: '', aliases: [], family: '写断言' }],
  }, null, 2)}\n`, 'utf8')
  const labeledA = callA('engram_type', { action: 'label', id: seedA.id, labels: ['约定探针'] })
  assert.ok((labeledA.labels || []).includes('约定探针'), `冷启动应认到磁盘方向：${JSON.stringify(labeledA)}`)

  // 冷启动 B：磁盘上是旧原始别名族名（NPM   TEST），行族是归一值跑测试。
  const dirB = newDir('type-cold-alias')
  const callB = makeTools(dirB)
  const seedB = callB('engram_record', {
    intent: '跑测试并核对断言（冷启动别名族）',
    action: '跑测试并核对断言（冷启动别名族）',
    outcome: 'success',
    family: '跑测试',
  })
  assert.ok(seedB.id, JSON.stringify(seedB))
  resetTagOverridesForTests()
  fs.writeFileSync(wordlistFile(dirB), `${JSON.stringify({
    version: 1,
    tags: [{ name: '回归断言', facet: 'direction', description: '', aliases: [], family: 'NPM   TEST' }],
  }, null, 2)}\n`, 'utf8')
  const labeledB = callB('engram_type', { action: 'label', id: seedB.id, labels: ['回归断言'] })
  assert.ok((labeledB.labels || []).includes('回归断言'), `冷启动 + 旧原始族名也应认到方向：${JSON.stringify(labeledB)}`)
  assert.equal(normalizeFamilyName(directionFamilyOf('回归断言')), '跑测试', '冷启动读入的旧原始族名交给比较点归一')
})

check('F3 engram_type label 多标签原子性：任一标签/归属不合规都不半写，全部通过才一起落盘', () => {
  const dir = newDir('type-atomic')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const namesOnDisk = () => (fs.existsSync(wordlistFile(dir)) ? readTagOverrides(dir).map((item) => item.name) : [])

  const invalidName = captureThrow(() => call('engram_type', {
    action: 'label', id: seed.id, labels: ['新主题甲', '坏/标签.mjs'], facet: 'topic',
  }))
  assert.notEqual(invalidName, null, '含非法标签名应整批拒')
  assert.match(String(invalidName), /标签不合规/u)
  assert.equal(namesOnDisk().includes('新主题甲'), false, '被整批拒时第一个合法标签也不得半写')

  const invalidFamily = captureThrow(() => call('engram_type', {
    action: 'label', id: seed.id, labels: ['新方向甲', '新方向乙'], facet: 'direction', family: '未登记族',
  }))
  assert.notEqual(invalidFamily, null, '方向归属族未登记应整批拒')
  assert.match(String(invalidFamily), /未登记/u)
  assert.equal(namesOnDisk().includes('新方向甲'), false, '归属族不合法时第一个方向也不得半写')
  assert.equal(namesOnDisk().includes('新方向乙'), false, '归属族不合法时第二个方向也不得半写')

  const ok = call('engram_type', { action: 'label', id: seed.id, labels: ['新主题甲', '新主题乙'], facet: 'topic' })
  assert.deepEqual(ok.labels, ['新主题甲', '新主题乙'], JSON.stringify(ok))
  assert.deepEqual(namesOnDisk().sort(), ['新主题乙', '新主题甲'].sort(), '全部校验通过后两个标签应一起落盘')
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

resetTagOverridesForTests()
for (const dir of tempDirs) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 临时目录清不掉不影响结论
  }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
