/**
 * 0.38 · W5 白盒（第 5 轮）：第 4 轮 5 处修复点复验 + 换新角度回归
 *
 * 权威口径：
 *  - docs/计划书/计划书-0.38-记录链路与对象记录-2026-11-20.md §3.6/§3.7，缺陷表第 5、6 条
 *    （回执上限：tagsRejected 截前 4 条/200 码元、tagWarning 截 900、对象名截 40，整包 <2KB；
 *      长驻进程词表缓存按 mtime 重载）；
 *  - 第 4 轮修复 commit 5cdd7e6（修 r4 12 处缺陷）与 a98011e（engram_recall({family}) 候选带 family + context/tags）。
 *
 * 本文件全部换第 4 轮没打过的角度：
 *  A) \p{Cf}/\p{M} 不只在 validateFamilyName 里打，而是逐字符在六个入口
 *     （validateFamilyName / engram_record.family / engram_object 步 / engram_family create / engram_family assign / label）
 *     跑成一致性矩阵：纯不可见 vs 混可见 的文案是否稳定、各入口是否同一裁定。
 *     新角度：U+FEFF 在 JS 里是 WhiteSpace，会被 normalizeFamilyName 的 `\s+`→空格 + 汉字间空格折叠吃掉，
 *     于是「先归一后校验」的入口（engram_record / engram_object）与「先校验」的入口（validateFamilyName /
 *     engram_family / label）对同一串给出不同裁定——这条正是本轮要抓的入口不一致。
 *     另一个新角度：r4 只挡 \p{Cf}/\p{M}，Unicode 里还有别的「肉眼不可见但非 Cf/M」的填充符
 *     （HANGUL FILLER U+3164 / U+115F / U+FFA0、BRANLE BLANK U+2800），它们仍能造出隐形同名族。
 *  B) mtime 重载：首次 true / 同 mtime false / 改文件 true 且方向立刻改边（不复用旧缓存）；
 *     缺文件→建文件、删文件、切目录、词表被目录占用四条边界。
 *  C) clip 精确边界：199/200/201、59/60/61、39/40/41 三段各自的高/低代理错位（emoji 两向都不劈）、
 *     前 4 条截断、900 汇总独立模型对拍、整包 <2KB、对象名 40、merge sources ≤20×40。
 *  D) saveTagOverride / remapDirectionFamily 写后「模块索引 == 磁盘」逐条对拍，且 ensureTagOverrides 返回 false。
 *  E) 非字符串 family 在 record/object/label/recall/family 五处都拒，且词表/库零变化（目录内容快照对拍）。
 *  F) 第 4 轮点⑤（engram_recall({family}) 候选带 family + context/tags）两条分支复验 + 新角度缺陷。
 *
 * 约定：
 *  - 只读 kernel 源码；所有夹具在临时目录（fs.mkdtempSync），不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 不改 kernel/client、不安装、不重启；唯一写盘产物是本测试文件；
 *  - [缺陷] 开头的用例断言的是本轮任务口径 / 计划书口径，失败即代表实现与口径不一致。
 *
 * Run: node kernel/tests/iter-038-r5-w5.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes } from '../core.js'
import { normalizeFamilyName } from '../family-name.js'
import { validateFamilyName } from '../family-tools.js'
import { readFamilyRegistry } from '../family-registry.js'
import { objectsFile } from '../objects.js'
import { clearStoreReadCache, readStore } from '../store.js'
import {
  TAG_REGISTRY_FILE,
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
  remapDirectionFamily,
  resetTagOverridesForTests,
  saveTagOverride,
  validateDirectionForFamily,
  validateNewTagName,
  validateTagSet,
  wordlistUnreadable,
} from '../tag-registry.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

const tempDirs = []

/** 每个夹具先回到内建词，避免进程级词表单例串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w5-${tag}-`))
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

function makeTools(dataDir, config = {}) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false, ...config })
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

const wordlistFile = (dataDir) => path.join(dataDir, TAG_REGISTRY_FILE)
const familiesFile = (dataDir) => path.join(dataDir, 'families.json')

/** 目录内容快照（只看文件内容，不看 mtime）：用来断言「零变化」。 */
function snapshotDir(dir) {
  const out = new Map()
  const walk = (current, rel) => {
    let entries = []
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const abs = path.join(current, entry.name)
      const next = rel === '' ? entry.name : `${rel}/${entry.name}`
      if (entry.isDirectory()) {
        walk(abs, next)
        continue
      }
      if (!entry.isFile()) continue
      out.set(next, fs.readFileSync(abs, 'utf8'))
    }
  }
  walk(dir, '')
  return [...out.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1))
}

function captureThrow(fn) {
  try {
    fn()
    return null
  } catch (error) {
    return String(error && error.message ? error.message : error)
  }
}

/** 截断口径的独立预期：长度 ≤ max 原样；否则按码元截，若 cut-1 落在高代理项则退一格。 */
function clipExpected(text, max) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value.length <= max) return value
  let cut = max
  if (cut > 0) {
    const code = value.charCodeAt(cut - 1)
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1
  }
  return `${value.slice(0, cut)}…`
}

/** 从 tagWarning / 报错里取第一条「…」回显的标签原文（value 与 reason 都可能带引号）。 */
function quotedTag(text) {
  const value = String(text || '')
  const start = value.indexOf('「')
  const end = start < 0 ? -1 : value.indexOf('」', start + 1)
  if (start < 0 || end < 0) return null
  return value.slice(start + 1, end)
}

function isWellFormedText(text) {
  const value = String(text)
  return typeof value.isWellFormed === 'function' ? value.isWellFormed() : true
}

/** 回执/告警里「已忽略」段落的独立模型（value 走 60 通道，reason 走 120 通道，最多前 4 条）。 */
function rejectedPartsModel(values) {
  return values.slice(0, 4).map((value) => {
    const text = String(value).trim()
    const reason = validateNewTagName(text).reason
    return `已忽略「${clipExpected(text, 60)}」：${clipExpected(reason, 120)}`
  })
}

/** 铺一条「写断言」经验，给 label / assign 当落点。 */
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
/* A. \p{Cf}/\p{M} 六入口一致性矩阵 + 纯 vs 混 文案稳定                */
/* ================================================================== */

const PURE_CF = ['\u200b', '\u202e', '\ufeff', '\u2060', '\u00ad', '\u180e', '\u2062', '\u2063', '\u2064', '\ufff9']
const MIXED_CF = ['\u200b', '\u202e', '\u2060', '\u00ad', '\u180e', '\u2062', '\u2063', '\u2064', '\ufff9']
const PURE_M = ['\u0301', '\ufe0f', '\u20e3', '\u0338', '\u034f', '\ufe00']
const MIXED_M = ['\u0301', '\ufe0f', '\u20e3', '\u0338', '\u034f', '\ufe00']

check('A1 validateFamilyName：纯 \\p{Cf}（200B/202E/FEFF/2060/00AD/180E/2062…）一律报「族名不能为空」', () => {
  for (const ch of PURE_CF) {
    const message = captureThrow(() => validateFamilyName(ch))
    assert.equal(message, '族名不能为空', `family=${JSON.stringify(ch)} 应报空名，实际 ${JSON.stringify(message)}`)
  }
})

check('A2 validateFamilyName：混可见字的 \\p{Cf} 一律报「不能含零宽/不可见字符」（含前置/后置），文案稳定', () => {
  for (const ch of MIXED_CF) {
    for (const raw of [`写${ch}断言`, `${ch}写断言`, `写断言${ch}`]) {
      const message = captureThrow(() => validateFamilyName(raw))
      assert.equal(message, '族名不能含零宽/不可见字符', `family=${JSON.stringify(raw)} 应报零宽字符，实际 ${JSON.stringify(message)}`)
    }
  }
})

check('A3 validateFamilyName：纯 \\p{M}（0301/FE0F/20E3/0338/034F/FE00）一律报「族名不能为空」', () => {
  for (const ch of PURE_M) {
    const message = captureThrow(() => validateFamilyName(ch))
    assert.equal(message, '族名不能为空', `family=${JSON.stringify(ch)} 应报空名，实际 ${JSON.stringify(message)}`)
  }
})

check('A4 validateFamilyName：混可见字的 \\p{M} 一律报「不能含组合/不可见字符」（前置/后置/连续多个）', () => {
  for (const ch of MIXED_M) {
    for (const raw of [`写断言${ch}`, `${ch}写断言`, `写断言${ch}${ch}`]) {
      const message = captureThrow(() => validateFamilyName(raw))
      assert.equal(message, '族名不能含组合/不可见字符', `family=${JSON.stringify(raw)} 应报组合符，实际 ${JSON.stringify(message)}`)
    }
  }
})

check('A5 文案优先级稳定：不可见字符先于「版本号/对象词/泛词」判，不被后续规则抢走', () => {
  const cases = [
    ['123\u200b', '族名不能含零宽/不可见字符'],
    ['v1.2.3\u200b', '族名不能含零宽/不可见字符'],
    ['代码\u200b', '族名不能含零宽/不可见字符'],
    ['执行\u200b', '族名不能含零宽/不可见字符'],
    ['写断言\u0301', '族名不能含组合/不可见字符'],
    ['执行\u0301', '族名不能含组合/不可见字符'],
  ]
  for (const [raw, expected] of cases) {
    assert.equal(captureThrow(() => validateFamilyName(raw)), expected, `family=${JSON.stringify(raw)}`)
  }
})

check('A6 engram_record.family：\\p{Cf}/\\p{M}（除 U+FEFF）全部 skipped，reason =「族名不合法：<原文案>」，零行落库', () => {
  const dir = newDir('entry-record')
  const call = makeTools(dir)
  const variants = [...MIXED_CF, ...PURE_CF.filter((ch) => ch !== '\ufeff'), ...MIXED_M, ...PURE_M]
  for (let index = 0; index < variants.length; index += 1) {
    const raw = variants[index]
    const expected = `族名不合法：${captureThrow(() => validateFamilyName(normalizeFamilyName(raw)))}`
    const out = call('engram_record', {
      intent: `不可见族名入口探针 ${index}`,
      action: `按契约逐字段写断言（不可见族名 ${index}）`,
      outcome: 'success',
      family: raw,
      force: true,
    })
    assert.equal(out.skipped, true, `family=${JSON.stringify(raw)} 应明确拒记：${JSON.stringify(out)}`)
    assert.equal(String(out.reason), expected, `family=${JSON.stringify(raw)} 的拒收文案应稳定：${out.reason}`)
  }
  assert.equal(rowsOf(dir).length, 0, '被拒的不可见族名不得落库')
})

check('A7 engram_object 步：\\p{Cf}/\\p{M}（除 U+FEFF）抛原文案，objects.jsonl / families.json 都不写', () => {
  const dir = newDir('entry-object')
  const call = makeTools(dir)
  const variants = [...MIXED_CF, ...PURE_CF.filter((ch) => ch !== '\ufeff'), ...MIXED_M, ...PURE_M]
  for (let index = 0; index < variants.length; index += 1) {
    const raw = variants[index]
    const expected = captureThrow(() => validateFamilyName(raw))
    const message = captureThrow(() => call('engram_object', { action: 'create', object: `不可见族对象 ${index}`, chain: [{ family: raw }] }))
    assert.equal(message, expected, `family=${JSON.stringify(raw)} 应抛原文案，实际 ${JSON.stringify(message)}`)
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的对象不得写出 objects.jsonl')
  assert.equal(fs.existsSync(familiesFile(dir)), false, '被拒的族不得写进 families.json')
})

check('A8 engram_family create / assign：\\p{Cf}/\\p{M}（除 U+FEFF）抛原文案，族不登记、行不改', () => {
  const dir = newDir('entry-family')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const variants = [...MIXED_CF, ...PURE_CF.filter((ch) => ch !== '\ufeff'), ...MIXED_M, ...PURE_M]
  for (let index = 0; index < variants.length; index += 1) {
    const raw = variants[index]
    const expected = captureThrow(() => validateFamilyName(raw))
    const createMessage = captureThrow(() => call('engram_family', { action: 'create', family: raw }))
    assert.equal(createMessage, expected, `create family=${JSON.stringify(raw)} 应抛原文案，实际 ${JSON.stringify(createMessage)}`)
    const assignMessage = captureThrow(() => call('engram_family', { action: 'assign', ids: [seed.id], family: raw }))
    assert.equal(assignMessage, expected, `assign family=${JSON.stringify(raw)} 应抛原文案，实际 ${JSON.stringify(assignMessage)}`)
  }
  assert.equal(rowOf(dir, seed.id).family, '写断言', '被拒的 assign 不得改行族')
  assert.equal(fs.existsSync(familiesFile(dir)), false, '被拒的 create 不得写 families.json')
})

check('A9 label（engram_type label，facet=direction）：\\p{Cf}/\\p{M}（除 U+FEFF）抛原文案，行/词表零变化', () => {
  const dir = newDir('entry-label')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const before = snapshotDir(dir)
  const variants = [...MIXED_CF, ...PURE_CF.filter((ch) => ch !== '\ufeff'), ...MIXED_M, ...PURE_M]
  for (let index = 0; index < variants.length; index += 1) {
    const raw = variants[index]
    const expected = captureThrow(() => validateFamilyName(raw))
    const message = captureThrow(() => call('engram_type', {
      action: 'label', id: seed.id, labels: [`方向探针${index}甲`], facet: 'direction', family: raw,
    }))
    assert.equal(message, expected, `label family=${JSON.stringify(raw)} 应抛原文案，实际 ${JSON.stringify(message)}`)
  }
  assert.deepEqual(snapshotDir(dir), before, '被拒的 label 不得写行/词表')
})

check('A10 六入口一致性矩阵：同一不可见族名在 validateFamilyName/record/object/create/assign/label 裁定与文案完全一致', () => {
  const dir = newDir('entry-matrix')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const variants = [
    ...MIXED_CF.map((ch) => `写${ch}断言`),
    ...PURE_CF.filter((ch) => ch !== '\ufeff'),
    ...MIXED_M.map((ch) => `写断言${ch}`),
    ...PURE_M,
  ]
  const problems = []
  for (let index = 0; index < variants.length; index += 1) {
    const raw = variants[index]
    const expected = captureThrow(() => validateFamilyName(raw))
    const recordOut = call('engram_record', {
      intent: `矩阵探针 ${index}`,
      action: `按契约逐字段写断言（矩阵探针 ${index}）`,
      outcome: 'success',
      family: raw,
      force: true,
    })
    const recordVerdict = recordOut.skipped === true
      ? String(recordOut.reason).replace(/^族名不合法：/u, '')
      : 'accept'
    const verdicts = [
      ['validateFamilyName', expected],
      ['engram_record', recordVerdict],
      ['engram_object', captureThrow(() => call('engram_object', { action: 'create', object: `矩阵对象 ${index}`, chain: [{ family: raw }] }))],
      ['engram_family.create', captureThrow(() => call('engram_family', { action: 'create', family: raw }))],
      ['engram_family.assign', captureThrow(() => call('engram_family', { action: 'assign', ids: [seed.id], family: raw }))],
      ['label', captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: [`矩阵方向${index}`], facet: 'direction', family: raw }))],
    ]
    for (const [entry, verdict] of verdicts) {
      if (verdict !== expected) problems.push(`family=${JSON.stringify(raw)} ${entry}=${JSON.stringify(verdict)} ≠ ${JSON.stringify(expected)}`)
    }
  }
  assert.equal(problems.length, 0, `${problems.slice(0, 6).join('；')}；预期：同一串不可见族名在六个入口给出同一裁定与同一文案`)
})

check('U+FEFF 混可见：六入口一致拒收（validateFamilyName / create / label / record / object）', () => {
  const raw = '写\ufeff断言'
  const problems = []

  const validateMessage = captureThrow(() => validateFamilyName(raw))
  if (validateMessage !== '族名不能含零宽/不可见字符') problems.push(`validateFamilyName=${JSON.stringify(validateMessage)}`)

  const dirA = newDir('feff-create')
  const callA = makeTools(dirA)
  const createMessage = captureThrow(() => callA('engram_family', { action: 'create', family: raw }))
  if (createMessage !== '族名不能含零宽/不可见字符') problems.push(`engram_family.create=${JSON.stringify(createMessage)}`)

  const dirB = newDir('feff-label')
  const callB = makeTools(dirB)
  const seed = seedWriteAssertRow(callB)
  const labelMessage = captureThrow(() => callB('engram_type', {
    action: 'label', id: seed.id, labels: ['BOM 方向探针'], facet: 'direction', family: raw,
  }))
  if (labelMessage !== '族名不能含零宽/不可见字符') problems.push(`label=${JSON.stringify(labelMessage)}`)

  const dirC = newDir('feff-record')
  const callC = makeTools(dirC)
  const recordOut = callC('engram_record', {
    intent: 'BOM 混写族名探针',
    action: '按契约逐字段写断言（BOM 混写族名）',
    outcome: 'success',
    family: raw,
    force: true,
  })
  if (recordOut.skipped !== true) {
    const landed = rowOf(dirC, recordOut.id)
    problems.push(`engram_record 接受了「写\\uFEFF断言」并落库为 ${JSON.stringify(landed && landed.family)}（应与其它入口一致拒收）`)
  } else if (!/零宽|不可见/u.test(String(recordOut.reason || ''))) {
    problems.push(`engram_record 拒收文案不是不可见字符：${JSON.stringify(recordOut.reason)}`)
  }
  const dirD = newDir('feff-object')
  const callD = makeTools(dirD)
  const objectMessage = captureThrow(() => callD('engram_object', { action: 'create', object: 'BOM 对象', chain: [{ family: raw }] }))
  if (objectMessage === null) {
    const registry = readFamilyRegistry(dirD)
    problems.push(`engram_object 接受并登记族 ${JSON.stringify(registry.map((entry) => entry.name))}（没有抛任何错）`)
  } else if (!/零宽|不可见/u.test(objectMessage)) {
    problems.push(`engram_object 报错文案不是不可见字符：${JSON.stringify(objectMessage)}`)
  }

  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：U+FEFF 也是 \\p{Cf}，同一串在六个入口必须一致拒收，`,
  )
})

check('[缺陷] 非 \\p{Cf}/\\p{M} 的不可见填充符（U+3164/U+115F/U+FFA0/U+2800）仍能当族名：肉眼同名的隐形族', () => {
  const problems = []
  for (const ch of ['\u3164', '\u115f', '\uffa0', '\u2800']) {
    const message = captureThrow(() => validateFamilyName(`写${ch}断言`))
    if (message === null) problems.push(`validateFamilyName 接受了 ${JSON.stringify(ch)}（应拒：肉眼同名的隐形族）`)
  }
  const dir = newDir('invisible-filler')
  const call = makeTools(dir)
  const seed = call('engram_record', {
    intent: '可见族铺底',
    action: '按契约逐字段写断言',
    outcome: 'success',
    family: '写断言',
  })
  assert.ok(seed.id, JSON.stringify(seed))
  for (const ch of ['\u3164', '\u115f', '\uffa0', '\u2800']) {
    const out = call('engram_record', {
      intent: `不可见填充符探针 U+${ch.codePointAt(0).toString(16).toUpperCase()}`,
      action: `按契约逐字段写断言（填充符 U+${ch.codePointAt(0).toString(16).toUpperCase()}）`,
      outcome: 'success',
      family: `写${ch}断言`,
      force: true,
    })
    if (out.skipped !== true) {
      const landed = rowOf(dir, out.id)
      problems.push(`U+${ch.codePointAt(0).toString(16).toUpperCase()} 被 engram_record 接受并落库为 ${JSON.stringify(landed && landed.family)}（应拒收）`)
      continue
    }
  }
  const families = (call('engram_family', { action: 'list' }).families || []).map((item) => item.family)
  const lookAlike = families.filter((name) => name.replace(/[\u3164\u115f\uffa0\u2800]/gu, '') === '写断言' && name !== '写断言')
  if (lookAlike.length > 0) problems.push(`engram_family list 里与「写断言」肉眼同名的隐形族并存：${JSON.stringify(lookAlike)}`)
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：不可见字符（不论 \\p{Cf}/\\p{M} 还是 U+3164 HANGUL FILLER、U+2800 BRAILLE BLANK 这类空白填充符）`
    + '都应与纯不可见同口径拒收——r4 只挡了 Cf/M 两个 Unicode 类，其余填充符仍能造出「看起来一模一样」的第二族，'
    + '按族召回/改名/合并时会按不可见字符悄悄分裂',
  )
})

check('A12 口径边界（非隐身场景）：U+00A0 空格与拉丁基字组合重音，六入口一致折算到同一可见族（不算隐形族）', () => {
  const dir = newDir('boundary-fold')
  const call = makeTools(dir)
  // U+00A0 是 Zs（不是 Cf/M）：归一后与普通空格等价，各入口都折成「写断言」。
  const nbsp = '写\u00a0断言'
  assert.equal(captureThrow(() => validateFamilyName(nbsp)), null, 'NBSP 不是隐形字符，validateFamilyName 应接受')
  assert.equal(normalizeFamilyName(nbsp), '写断言')
  const created = call('engram_family', { action: 'create', family: nbsp })
  assert.equal(created.family, '写断言', JSON.stringify(created))
  const rec = call('engram_record', {
    intent: 'NBSP 族名折算',
    action: '按契约逐字段写断言（NBSP 族名）',
    outcome: 'success',
    family: nbsp,
  })
  assert.equal(rowOf(dir, rec.id).family, '写断言', 'engram_record 应与 engram_family 折到同一族')
  const obj = call('engram_object', { action: 'create', object: 'NBSP 对象', chain: [{ family: nbsp }] })
  assert.ok(obj.id, JSON.stringify(obj))
  assert.deepEqual(readFamilyRegistry(dir).map((entry) => entry.name), ['写断言'], '对象步应折到同一族键')

  // 拉丁基字 + U+0301：NFKC 合成成 é，不是隐形族；各入口一致收。
  const composed = 'cafe\u0301'
  assert.equal(captureThrow(() => validateFamilyName(composed)), null, 'NFKC 可合成的组合重音不构成隐形族')
  assert.equal(normalizeFamilyName(composed), 'café')
})

/* ================================================================== */
/* B. ensureTagOverrides 按 mtime 重载                                 */
/* ================================================================== */

const T1 = 1700000001000
const T2 = 1700000002000

function writeWordlist(dir, tags, mtimeMs) {
  const file = wordlistFile(dir)
  fs.writeFileSync(file, `${JSON.stringify({ version: 1, tags }, null, 2)}\n`, 'utf8')
  fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs))
  return file
}

check('B1 mtime 重载：首次 true → 同 mtime false → 改文件 true，且方向归属立刻改边（不拿旧缓存）', () => {
  const dir = newDir('mtime-basic')
  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' }], T1)
  assert.equal(ensureTagOverrides(dir), true, '首次加载应返回 true')
  assert.deepEqual(directionsOfFamily('写断言'), ['契约断言'])
  assert.equal(ensureTagOverrides(dir), false, '同目录同 mtime 应返回 false（不重载）')

  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '跑测试' }], T2)
  assert.equal(ensureTagOverrides(dir), true, 'mtime 变了应重载并返回 true')
  assert.deepEqual(directionsOfFamily('写断言'), [], '旧族名下不应还留着方向')
  assert.deepEqual(directionsOfFamily('跑测试'), ['契约断言'], '新族名下应立刻可见')
  assert.equal(directionFamilyOf('契约断言'), '跑测试')
  assert.equal(validateDirectionForFamily('契约断言', '跑测试').ok, true)
  assert.equal(validateDirectionForFamily('契约断言', '写断言').ok, false, '旧族不能再拥有该方向')
})

check('B2 外部新增方向（同一文件再写一次）：mtime 变化即重载，冷启动判定与新方向同时生效', () => {
  const dir = newDir('mtime-add')
  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' }], T1)
  assert.equal(ensureTagOverrides(dir), true)
  writeWordlist(dir, [
    { name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' },
    { name: '回归断言', facet: 'direction', description: '', aliases: [], family: '写断言' },
  ], T2)
  assert.equal(ensureTagOverrides(dir), true, '新增条目应触发重载')
  assert.deepEqual(directionsOfFamily('写断言').sort(), ['回归断言', '契约断言'].sort())
  assert.equal(facetOf('回归断言'), 'direction')
})

check('B3 mtime 被强制不变时返回 false：缓存不失效、内容变化不可见（记录为口径上界，不是本轮缺陷）', () => {
  const dir = newDir('mtime-pinned')
  // writeWordlist 接收毫秒时间戳；1700000600 会被当成 1970 年（低于 exFAT 可表达范围而 EINVAL）。
  const pinned = 1700000600000
  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' }], pinned)
  assert.equal(ensureTagOverrides(dir), true)
  // 内容改了但把 mtime 钉回同一个值：按内容指纹缓存也必须认出变化并重载（不能只靠 mtime）。
  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '跑测试' }], pinned)
  assert.equal(ensureTagOverrides(dir), true, '同 mtime 但内容变了应重载（不能只靠 mtime）')
  assert.equal(directionFamilyOf('契约断言'), '跑测试', '同 mtime 内容变化也必须可见')
})

check('B4 缺文件→建文件、删文件：都返回 true，索引跟磁盘（删文件后回到内建词）', () => {
  const dir = newDir('mtime-lifecycle')
  assert.equal(ensureTagOverrides(dir), true, '空目录首次加载返回 true（mtime=-1）')
  assert.deepEqual(directionsOfFamily('写断言'), [])
  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' }], T1)
  assert.equal(ensureTagOverrides(dir), true, '从「没有文件」到「有文件」应重载')
  assert.deepEqual(directionsOfFamily('写断言'), ['契约断言'])
  fs.rmSync(wordlistFile(dir), { force: true })
  assert.equal(ensureTagOverrides(dir), true, '文件被删应重载')
  assert.deepEqual(directionsOfFamily('写断言'), [], '文件删掉后方向应消失（回到内建词）')
  assert.equal(facetOf('契约断言'), null)
})

check('B5 切目录：A→B→A 每次都返回 true，索引始终跟随当前目录', () => {
  const dirA = newDir('mtime-dir-a')
  const dirB = newDir('mtime-dir-b')
  writeWordlist(dirA, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' }], T1)
  writeWordlist(dirB, [{ name: '回归断言', facet: 'direction', description: '', aliases: [], family: '跑测试' }], T1)
  assert.equal(ensureTagOverrides(dirA), true)
  assert.deepEqual(directionsOfFamily('写断言'), ['契约断言'])
  assert.equal(ensureTagOverrides(dirB), true, '换目录必须重载（即使 mtime 相同）')
  assert.deepEqual(directionsOfFamily('写断言'), [])
  assert.deepEqual(directionsOfFamily('跑测试'), ['回归断言'])
  assert.equal(ensureTagOverrides(dirA), true, '再切回 A 也必须重载')
  assert.deepEqual(directionsOfFamily('写断言'), ['契约断言'])
})

check('B6 词表被目录占用：ensure 不抛、返回 true、索引回内建词，wordlistUnreadable 为 true', () => {
  const dir = newDir('mtime-unreadable')
  writeWordlist(dir, [{ name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' }], T1)
  assert.equal(ensureTagOverrides(dir), true)
  assert.equal(wordlistUnreadable(dir), false)
  fs.rmSync(wordlistFile(dir), { force: true })
  fs.mkdirSync(wordlistFile(dir))
  assert.equal(wordlistUnreadable(dir), true)
  let message = null
  let result = null
  try {
    result = ensureTagOverrides(dir)
  } catch (error) {
    message = String(error && error.message)
  }
  assert.equal(message, null, `词表不可读不得抛错：${message}`)
  assert.equal(result, true, '路径类型变化（文件→目录）应视为 mtime 变化并重载')
  assert.deepEqual(directionsOfFamily('写断言'), [], '词表不可读时索引回内建词')
})

/* ================================================================== */
/* C. clip 精确边界（200 / 60 / 40 / 900）                             */
/* ================================================================== */

let clipSeq = 0
function recordWithOnlyTag(call, tag) {
  clipSeq += 1
  return call('engram_record', {
    intent: `clip 探针 ${clipSeq}`,
    action: `按契约逐字段写断言（clip 探针 ${clipSeq}）`,
    outcome: 'success',
    family: '写断言',
    context: [tag],
  })
}

check('C1 200 通道：199/200 码元原样，201 码元截成 200+省略号（BMP 精确边界）', () => {
  const dir = newDir('clip-200-bmp')
  const call = makeTools(dir)
  for (const n of [199, 200]) {
    const tag = '中'.repeat(n)
    const out = recordWithOnlyTag(call, tag)
    assert.deepEqual(out.tagsRejected, [tag], `${n} 码元不应截断`)
    assert.equal(out.tagsRejected[0].length, n)
  }
  const tag = '中'.repeat(201)
  const out = recordWithOnlyTag(call, tag)
  assert.deepEqual(out.tagsRejected, [`${tag.slice(0, 200)}…`])
  assert.equal(out.tagsRejected[0].length, 201)
})

check('C2 200 通道 emoji 错位：第 200 码元是高代理 → 199+省略号；是低代理 → 200+省略号（两向都不劈）', () => {
  const dir = newDir('clip-200-emoji')
  const call = makeTools(dir)

  const highAt200 = `${'中'.repeat(199)}${'😀'.repeat(10)}`
  assert.equal(highAt200.charCodeAt(199), 0xd83d, '夹具：第 200 码元应是高代理')
  const highOut = recordWithOnlyTag(call, highAt200)
  assert.deepEqual(highOut.tagsRejected, [`${highAt200.slice(0, 199)}…`], '高代理错位应退一格')
  assert.equal(highOut.tagsRejected[0].length, 200)
  assert.equal(isWellFormedText(highOut.tagsRejected[0]), true, '不得含孤立代理项')

  const lowAt200 = `${'中'.repeat(198)}${'😀'.repeat(10)}`
  assert.equal(lowAt200.charCodeAt(199), 0xde00, '夹具：第 200 码元应是低代理')
  const lowOut = recordWithOnlyTag(call, lowAt200)
  assert.deepEqual(lowOut.tagsRejected, [`${lowAt200.slice(0, 200)}…`], '低代理错位不需要退格')
  assert.equal(lowOut.tagsRejected[0].length, 201)
  assert.equal(lowOut.tagsRejected[0].slice(198, 200), '😀', '低代理错位时 emoji 应完整保留')
  assert.equal(isWellFormedText(lowOut.tagsRejected[0]), true)
})

check('C3 60 通道（tagWarning）：59/60 码元原样，61 码元截成 60+省略号', () => {
  const dir = newDir('clip-60-bmp')
  const call = makeTools(dir)
  for (const n of [59, 60]) {
    const tag = '中'.repeat(n)
    assert.equal(quotedTag(recordWithOnlyTag(call, tag).tagWarning), tag, `${n} 码元不应截断`)
  }
  const tag = '中'.repeat(61)
  const quoted = quotedTag(recordWithOnlyTag(call, tag).tagWarning)
  assert.equal(quoted, `${tag.slice(0, 60)}…`)
  assert.equal(quoted.length, 61)
})

check('C4 60 通道 emoji 错位：高代理在第 60 位→59+省略号；低代理→60+省略号（两向都不劈）', () => {
  const dir = newDir('clip-60-emoji')
  const call = makeTools(dir)

  const highAt60 = `${'中'.repeat(59)}😀${'中'.repeat(5)}`
  assert.equal(highAt60.charCodeAt(59), 0xd83d)
  const highQuoted = quotedTag(recordWithOnlyTag(call, highAt60).tagWarning)
  assert.equal(highQuoted, `${highAt60.slice(0, 59)}…`, '高代理错位应退到 59')
  assert.equal(highQuoted.length, 60)
  assert.equal(isWellFormedText(highQuoted), true)

  const lowAt60 = `${'中'.repeat(58)}😀${'中'.repeat(5)}`
  assert.equal(lowAt60.charCodeAt(59), 0xde00)
  const lowQuoted = quotedTag(recordWithOnlyTag(call, lowAt60).tagWarning)
  assert.equal(lowQuoted, `${lowAt60.slice(0, 60)}…`, '低代理错位不需要退格')
  assert.equal(lowQuoted.length, 61)
  assert.equal(lowQuoted.slice(58, 60), '😀')
  assert.equal(isWellFormedText(lowQuoted), true)
})

check('C5 40 通道（engram_family sources）：39/40 码元原样，41 码元截成 40+省略号', () => {
  const dir = newDir('clip-40-bmp')
  const call = makeTools(dir)
  for (const n of [39, 40]) {
    const source = '中'.repeat(n)
    const out = call('engram_family', { action: 'rename', family: source, newName: '跑测试断言' })
    assert.deepEqual(out.sources, [source], `${n} 码元不应截断`)
  }
  const source = '中'.repeat(41)
  const out = call('engram_family', { action: 'rename', family: source, newName: '跑测试断言' })
  assert.deepEqual(out.sources, [`${source.slice(0, 40)}…`])
  assert.equal(out.sources[0].length, 41)
})

check('C6 40 通道 emoji 错位：高代理在第 40 位→39+省略号；低代理→40+省略号（两向都不劈）', () => {
  const dir = newDir('clip-40-emoji')
  const call = makeTools(dir)

  const highAt40 = `${'中'.repeat(39)}${'😀'.repeat(5)}`
  assert.equal(highAt40.charCodeAt(39), 0xd83d)
  const highOut = call('engram_family', { action: 'rename', family: highAt40, newName: '跑测试断言' })
  assert.deepEqual(highOut.sources, [`${highAt40.slice(0, 39)}…`], '高代理错位应退到 39')
  assert.equal(highOut.sources[0].length, 40)
  assert.equal(isWellFormedText(highOut.sources[0]), true)

  const lowAt40 = `${'中'.repeat(38)}${'😀'.repeat(5)}`
  assert.equal(lowAt40.charCodeAt(39), 0xde00)
  const lowOut = call('engram_family', { action: 'rename', family: lowAt40, newName: '跑测试断言' })
  assert.deepEqual(lowOut.sources, [`${lowAt40.slice(0, 40)}…`], '低代理错位不需要退格')
  assert.equal(lowOut.sources[0].length, 41)
  assert.equal(isWellFormedText(lowOut.sources[0]), true)
})

check('C7 40 通道（label 报错）：39/40 原样回显、41 退格截断，整条报错无孤立代理', () => {
  const dir = newDir('clip-40-label')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  for (const n of [39, 40]) {
    const tag = '中'.repeat(n)
    const message = captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: [tag], facet: 'topic' }))
    assert.notEqual(message, null, '超长标签应报错')
    assert.equal(quotedTag(message), tag, `${n} 码元不应截断`)
  }
  const highAt40 = `${'中'.repeat(39)}${'😀'.repeat(3)}`
  const message = captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: [highAt40], facet: 'topic' }))
  assert.equal(quotedTag(message), `${highAt40.slice(0, 39)}…`)
  assert.equal(isWellFormedText(message), true, '整条报错不得含孤立代理项')
})

check('C8 前 4 条截断：tagsRejected 只有 4 条、tagWarning 只含前 4 段「已忽略」，第 5 条不出现', () => {
  const dir = newDir('clip-first4')
  const call = makeTools(dir)
  const values = ['甲'.repeat(205), '乙'.repeat(205), '丙'.repeat(205), '丁'.repeat(205), '戊'.repeat(205)]
  const out = call('engram_record', {
    intent: '前 4 条截断探针',
    action: '按契约逐字段写断言（前 4 条截断）',
    outcome: 'success',
    family: '写断言',
    context: values,
  })
  assert.equal(out.tagsRejected.length, 4, 'tagsRejected 只留前 4 条')
  const parts = (out.tagWarning.match(/已忽略/gu) || []).length
  assert.equal(parts, 4, `tagWarning 只应含前 4 段，实际 ${parts} 段`)
  assert.equal(out.tagWarning.includes('戊'), false, '第 5 条不应出现在告警里')
})

check('C9 900 汇总独立模型对拍：4 段拼装（60 通道 value + 120 通道 reason）与回执逐字符一致', () => {
  const dir = newDir('clip-900-model')
  const call = makeTools(dir)
  const four = ['甲'.repeat(205), '乙'.repeat(205), '丙'.repeat(205), '丁'.repeat(205)]
  const out = call('engram_record', {
    intent: '900 汇总模型探针',
    action: '按契约逐字段写断言（900 汇总模型）',
    outcome: 'success',
    family: '写断言',
    context: four,
  })
  const expected = rejectedPartsModel(four).join('；')
  assert.equal(out.tagWarning, expected, '汇总文本应与独立模型逐字符一致')
  assert.ok(out.tagWarning.length <= 901, `汇总长度应 ≤901（900 码元 + 省略号），实际 ${out.tagWarning.length}`)
  assert.equal(isWellFormedText(out.tagWarning), true)

  // 20 条超长标签：仍只取前 4 条，汇总长度不随输入条数线性膨胀。
  const twenty = Array.from({ length: 20 }, (_, index) => `${'中'.repeat(398)}超${index}`)
  const big = call('engram_record', {
    intent: '20 条超长标签探针',
    action: '按契约逐字段写断言（20 条超长标签）',
    outcome: 'success',
    family: '写断言',
    context: twenty,
  })
  assert.equal(big.tagWarning, rejectedPartsModel(twenty).join('；'), '20 条输入也只汇总前 4 条')
  assert.ok(big.tagWarning.length <= 901, `汇总长度应 ≤901，实际 ${big.tagWarning.length}`)
})

check('C10 整包 <2KB：20 条超长标签 + 4 条超长拒绝时，回执 JSON 不超过 2048 字符', () => {
  const dir = newDir('clip-2kb')
  const call = makeTools(dir)
  const huge = Array.from({ length: 20 }, (_, index) => `${'中'.repeat(5000)}${index}`)
  const out = call('engram_record', {
    intent: '回执 2KB 预算探针',
    action: '按契约逐字段写断言（回执 2KB 预算）',
    outcome: 'success',
    family: '写断言',
    context: huge,
    labels: [huge[0]],
  })
  const size = JSON.stringify(out).length
  assert.ok(size < 2048, `回执应 <2048 字符，实际 ${size}`)
  for (const item of out.tagsRejected || []) {
    assert.ok(item.length <= 201, `tagsRejected 单条应 ≤201 码元，实际 ${item.length}`)
  }
  assert.ok((out.tagWarning || '').length <= 901, 'tagWarning 应 ≤901 码元')
})

check('C11 对象名 40 截断：缺失对象报错不原样回显 10 万字符，退格不劈 emoji', () => {
  const dir = newDir('clip-object')
  const call = makeTools(dir)
  const hugeName = `${'中'.repeat(21)}${'😀'.repeat(15)}尾`
  const expected = `没有这个对象：${clipExpected(hugeName, 40)}；先 create`
  const message = captureThrow(() => call('engram_object', { action: 'show', object: hugeName }))
  assert.equal(message, expected, `对象名应按 40 码元退格截断：${message}`)
  assert.ok(message.length <= 60, `报错长度应有界，实际 ${message.length}`)
  assert.equal(isWellFormedText(message), true)

  const tenWidth = '中'.repeat(100000)
  const bigMessage = captureThrow(() => call('engram_object', { action: 'delete', object: tenWidth }))
  assert.ok(bigMessage.length < 80, `10 万字符对象名不得原样回显，实际 ${bigMessage.length}`)
  assert.equal(isWellFormedText(bigMessage), true)
})

check('C12 engram_family merge：sources 只留 20 条、每条 ≤41 码元，不劈 emoji', () => {
  const dir = newDir('clip-sources')
  const call = makeTools(dir)
  const names = Array.from({ length: 25 }, (_, index) => `${'中'.repeat(41)}${'😀'.repeat(2)}${index}`)
  const out = call('engram_family', { action: 'merge', names, newName: '四轮回归' })
  assert.equal(out.sources.length, 20, `sources 只应留 20 条，实际 ${out.sources.length}`)
  for (let index = 0; index < out.sources.length; index += 1) {
    assert.equal(out.sources[index], clipExpected(normalizeFamilyName(names[index]), 40), `第 ${index + 1} 条来源族名截断不符`)
    assert.ok(out.sources[index].length <= 41, '单条 ≤41 码元（40 + 省略号）')
  }
  assert.equal(out.target, '四轮回归')
})

/* ================================================================== */
/* D. saveTagOverride / remapDirectionFamily 写后索引 == 磁盘          */
/* ================================================================== */

/** 磁盘上的方向：{ name → family }。 */
function diskDirections(dir) {
  const out = new Map()
  for (const entry of readTagOverrides(dir)) {
    if (entry.facet === 'direction') out.set(entry.name, entry.family)
  }
  return out
}

/** 模块索引里的方向：同一形状。 */
function indexDirections() {
  const out = new Map()
  for (const family of ['写断言', '跑测试', '四轮回归', 'git 推送']) {
    for (const name of directionsOfFamily(family)) out.set(name, directionFamilyOf(name))
  }
  return out
}

check('D1 saveTagOverride 写后：磁盘条目 == 模块索引，ensure 返回 false，方向立即可用', () => {
  const dir = newDir('write-save')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  const disk = diskDirections(dir)
  assert.equal(disk.get('契约断言'), '写断言', '磁盘应写明归属族')
  assert.equal(ensureTagOverrides(dir), false, 'saveTagOverride 已更新索引与 mtime，ensure 不应再重载')
  assert.equal(directionFamilyOf('契约断言'), '写断言', '模块索引应与磁盘一致')
  assert.equal(facetOf('契约断言'), 'direction')
  assert.deepEqual(directionsOfFamily('写断言'), ['契约断言'])
  assert.equal(validateDirectionForFamily('契约断言', '写断言').ok, true)
  assert.equal(validateDirectionForFamily('契约断言', '跑测试').ok, false)
  assert.deepEqual(indexDirections(), disk, '索引与磁盘应逐条一致')
})

check('D2 saveTagOverride 族名归一：别名/多空格/全角写盘都落归一值，索引与磁盘同一键', () => {
  const dir = newDir('write-save-norm')
  const cases = [
    ['契约断言', 'NPM   TEST', '跑测试'],
    ['回归断言', 'ＧＩＴ　ＰＵＳＨ', 'git 推送'],
    ['探针先行', '  写 断言  ', '写断言'],
  ]
  for (const [name, raw, expected] of cases) {
    saveTagOverride(dir, { name, facet: 'direction', family: raw })
    assert.equal(normalizeFamilyName(raw), expected, `归一函数应把 ${JSON.stringify(raw)} 折成 ${expected}`)
  }
  const disk = diskDirections(dir)
  for (const [name, , expected] of cases) {
    assert.equal(disk.get(name), expected, `磁盘应存归一值：${name}`)
    assert.equal(directionFamilyOf(name), expected, `索引应存归一值：${name}`)
    assert.deepEqual(directionsOfFamily(expected).includes(name), true, `按归一族键应能查到 ${name}`)
  }
  assert.deepEqual(indexDirections(), disk, '索引与磁盘应逐条一致')
})

check('D3 remapDirectionFamily 写后：moved 计数、磁盘族归一、索引迁移、ensure 返回 false', () => {
  const dir = newDir('write-remap')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: 'NPM   TEST' })
  const moved = remapDirectionFamily(dir, [['跑  测试', '四轮  回归']])
  assert.deepEqual(moved, { moved: 1 }, `应迁移 1 条：${JSON.stringify(moved)}`)
  const disk = diskDirections(dir)
  assert.equal(disk.get('契约断言'), '四轮回归', `磁盘应写归一目标族：${JSON.stringify([...disk.entries()])}`)
  assert.equal(ensureTagOverrides(dir), false, 'remap 后 mtime 与索引都已更新，ensure 不应重载')
  assert.equal(directionFamilyOf('契约断言'), '四轮回归', '模块索引应与磁盘一致')
  assert.deepEqual(directionsOfFamily('跑测试'), [], '旧族名下不应还有方向')
  assert.deepEqual(directionsOfFamily('四轮回归'), ['契约断言'])
  assert.equal(validateDirectionForFamily('契约断言', '四轮 回归').ok, true, '新族（带空格写法）应命中')
  assert.equal(validateDirectionForFamily('契约断言', '跑测试').ok, false, '旧族不应再命中')
  assert.deepEqual(indexDirections(), disk, '索引与磁盘应逐条一致')
})

check('D4 remap 无命中 / 旧=新：moved 0 且词表文件字节不变', () => {
  const dir = newDir('write-remap-noop')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  const before = fs.readFileSync(wordlistFile(dir), 'utf8')
  assert.deepEqual(remapDirectionFamily(dir, [['跑测试', '四轮回归']]), { moved: 0 }, '没有命中应 moved 0')
  assert.equal(fs.readFileSync(wordlistFile(dir), 'utf8'), before, '无命中不得重写文件')
  assert.deepEqual(remapDirectionFamily(dir, [['写  断言', '写断言']]), { moved: 0 }, '归一后旧=新应 moved 0')
  assert.equal(fs.readFileSync(wordlistFile(dir), 'utf8'), before, '旧=新不得重写文件')
  assert.deepEqual(remapDirectionFamily(dir, []), { moved: 0 }, '空映射应 moved 0')
})

check('D5 外部改盘后重载：ensure true → 模块索引与磁盘全量逐条一致（不残留旧条目）', () => {
  const dir = newDir('write-reload-consistency')
  writeWordlist(dir, [
    { name: '契约断言', facet: 'direction', description: '', aliases: [], family: '写断言' },
    { name: '探针先行', facet: 'direction', description: '', aliases: [], family: '写断言' },
  ], T1)
  assert.equal(ensureTagOverrides(dir), true)
  assert.deepEqual(indexDirections(), diskDirections(dir))

  // 外部把两条都换族、再加一条：重载后必须与磁盘完全对齐，旧归属不能残留。
  writeWordlist(dir, [
    { name: '契约断言', facet: 'direction', description: '', aliases: [], family: '跑测试' },
    { name: '回归断言', facet: 'direction', description: '', aliases: [], family: '四轮回归' },
  ], T2)
  assert.equal(ensureTagOverrides(dir), true, 'mtime 变化应重载')
  const disk = diskDirections(dir)
  assert.deepEqual(indexDirections(), disk, '索引与磁盘应逐条一致')
  assert.equal(disk.get('契约断言'), '跑测试')
  assert.equal(directionFamilyOf('探针先行'), null, '磁盘上删掉的条目不得残留在索引里')
  assert.deepEqual(directionsOfFamily('写断言'), [], '旧族名下不应残留方向')
})

/* ================================================================== */
/* E. 非字符串 family 五处都拒 + 词表/库零变化                         */
/* ================================================================== */

const NON_STRING_FAMILIES = [
  ['数字', 123],
  ['数组', ['写断言']],
  ['对象', { toString() { return '写断言' } }],
  ['String 包装', new String('写断言')],
  ['布尔', true],
  ['BigInt', 10n],
]

check('E1 engram_record：六种非字符串 family 全部 skipped「族名必须是字符串」，零行落库、目录零变化', () => {
  const dir = newDir('nonstring-record')
  const call = makeTools(dir)
  call('engram_recall', { intent: '铺底读一次' })
  const before = snapshotDir(dir)
  for (const [label, family] of NON_STRING_FAMILIES) {
    const out = call('engram_record', {
      intent: `非字符串族名探针 ${label}`,
      action: `按契约逐字段写断言（非字符串族名 ${label}）`,
      outcome: 'success',
      family,
      force: true,
    })
    assert.equal(out.skipped, true, `family=${label} 应明确拒记：${JSON.stringify(out)}`)
    assert.equal(out.reason, '族名必须是字符串', `family=${label} 应报类型错误：${out.reason}`)
  }
  assert.equal(rowsOf(dir).length, 0, '非字符串族名不得静默按推导族落库')
  assert.deepEqual(snapshotDir(dir), before, '被拒的记录不得改动词表/库')
})

check('E2 engram_object：六种非字符串族名抛「每一步的族名必须是字符串」，objects/families 都不写', () => {
  const dir = newDir('nonstring-object')
  const call = makeTools(dir)
  for (const [label, family] of NON_STRING_FAMILIES) {
    const message = captureThrow(() => call('engram_object', { action: 'create', object: `非字符串对象 ${label}`, chain: [{ family }] }))
    assert.match(String(message), /每一步的族名必须是字符串/u, `family=${label} 应报步内类型错误：${message}`)
  }
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的对象不得写 objects.jsonl')
  assert.equal(fs.existsSync(familiesFile(dir)), false, '被拒的族不得写 families.json')
})

check('E3 label：六种非字符串 family 抛「方向归属族必须是非空字符串」，行/词表零变化', () => {
  const dir = newDir('nonstring-label')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const before = snapshotDir(dir)
  for (const [label, family] of NON_STRING_FAMILIES) {
    const message = captureThrow(() => call('engram_type', {
      action: 'label', id: seed.id, labels: ['非字符串方向探针'], facet: 'direction', family,
    }))
    assert.match(String(message), /方向归属族必须是非空字符串/u, `family=${label}：${message}`)
  }
  assert.deepEqual(rowOf(dir, seed.id).context, [], '被拒的 label 不得写行')
  assert.deepEqual(snapshotDir(dir), before, '被拒的 label 不得写词表')
})

check('E4 engram_recall({family})：六种非字符串族名抛「族名必须是字符串（family）」，库零变化', () => {
  const dir = newDir('nonstring-recall')
  const call = makeTools(dir)
  call('engram_record', { intent: 'recall 铺底', action: '按契约逐字段写断言（recall 铺底）', outcome: 'success', family: '写断言' })
  const before = snapshotDir(dir)
  for (const [label, family] of NON_STRING_FAMILIES) {
    const message = captureThrow(() => call('engram_recall', { family }))
    assert.match(String(message), /族名必须是字符串/u, `family=${label}：${message}`)
  }
  assert.deepEqual(snapshotDir(dir), before, '只读路径被拒时不得改库')
})

check('E5 engram_family：create/assign/rename/merge/delete 对非字符串族名都拒，且各给类型文案', () => {
  const dir = newDir('nonstring-family')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const before = snapshotDir(dir)
  for (const [label, family] of NON_STRING_FAMILIES) {
    const cases = [
      ['create', () => call('engram_family', { action: 'create', family }), /族名必须是字符串/u],
      ['assign', () => call('engram_family', { action: 'assign', ids: [seed.id], family }), /族名必须是字符串/u],
      ['rename-source', () => call('engram_family', { action: 'rename', family, newName: '跑测试断言' }), /来源族名必须是字符串/u],
      ['rename-target', () => call('engram_family', { action: 'rename', family: '写断言', newName: family }), /族名必须是字符串/u],
      ['merge-sources', () => call('engram_family', { action: 'merge', names: [family], newName: '四轮回归' }), /来源族名必须是字符串/u],
      ['delete', () => call('engram_family', { action: 'delete', family }), /族名必须是字符串/u],
    ]
    for (const [action, run, pattern] of cases) {
      const message = captureThrow(run)
      assert.match(String(message), pattern, `family=${label} action=${action}：${message}`)
    }
  }
  assert.equal(rowOf(dir, seed.id).family, '写断言', '被拒的族管理不得改行')
  assert.deepEqual(snapshotDir(dir), before, '被拒的族管理不得改库/词表')
})

check('E6 交叉：record/object/label/recall/family 五处连打非字符串族名后，目录内容快照与打之前逐字节一致', () => {
  const dir = newDir('nonstring-cross')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  const before = snapshotDir(dir)
  for (const [, family] of NON_STRING_FAMILIES) {
    captureThrow(() => call('engram_record', { intent: '交叉探针', action: '按契约逐字段写断言（交叉探针）', outcome: 'success', family, force: true }))
    captureThrow(() => call('engram_object', { action: 'create', object: '交叉对象', chain: [{ family }] }))
    captureThrow(() => call('engram_type', { action: 'label', id: seed.id, labels: ['交叉方向探针'], facet: 'direction', family }))
    captureThrow(() => call('engram_recall', { family }))
    captureThrow(() => call('engram_family', { action: 'create', family }))
    captureThrow(() => call('engram_family', { action: 'assign', ids: [seed.id], family }))
  }
  assert.deepEqual(snapshotDir(dir), before, '五入口连打后词表/库必须逐字节不变')
  assert.equal(fs.existsSync(objectsFile(dir)), false, '被拒的对象不得留下 objects.jsonl')
})

/* ================================================================== */
/* F. 第 4 轮点⑤复验：engram_recall({family}) 候选字段（两条分支）         */
/* ================================================================== */

function familyFlatFixture(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w5-${tag}-`))
  tempDirs.push(dir)
  ensureDefaultTypes(dir)
  return { dir, call: makeTools(dir) }
}

check('F1 family 模式（≤8 条，recent 分支）：候选带 family + context/tags，与行数据一致', () => {
  const { dir, call } = familyFlatFixture('recall-recent')
  const ids = []
  for (let index = 0; index < 3; index += 1) {
    const out = call('engram_record', {
      intent: `跑测试做法 ${index}`,
      action: `跑测试并核对断言 ${index}`,
      outcome: 'success',
      family: '跑测试',
      context: ['回归断言'],
    })
    ids.push(out.id)
  }
  const payload = call('engram_recall', { family: '跑测试' })
  assert.equal(payload.mode, 'family')
  assert.equal(payload.count, 3)
  assert.equal(payload.candidates.length, 3)
  const byId = new Map(rowsOf(dir).map((row) => [row.id, row]))
  for (const candidate of payload.candidates) {
    assert.ok(ids.includes(candidate.id), `候选应是本族的行：${candidate.id}`)
    assert.equal(candidate.family, '跑测试', '候选必须带族名（点⑤）')
    assert.deepEqual(candidate.context, ['回归断言'], '候选必须带 context（点⑤）')
    assert.deepEqual(candidate.tags, ['回归断言'], '候选必须带 tags（点⑤）')
    assert.equal(candidate.family, byId.get(candidate.id).family, '候选族名应与行族一致')
  }
  assert.match(String(payload.note || ''), /不足 8 条/u, `note 应说明未排序：${payload.note}`)
})

check('F2 family 模式（>8 条 + intent，rank 分支）：候选同样带 family + context/tags（点⑤复验）', () => {
  const { call } = familyFlatFixture('recall-rank')
  for (let index = 0; index < 11; index += 1) {
    call('engram_record', {
      intent: `跑测试的第 ${index} 种做法`,
      action: `跑测试并核对断言（第 ${index} 种做法）`,
      outcome: 'success',
      family: '跑测试',
      context: ['回归断言'],
    })
  }
  const payload = call('engram_recall', { family: '跑测试', intent: '跑测试的相似做法', limit: 3 })
  assert.equal(payload.mode, 'family')
  assert.equal(payload.count, 11)
  assert.ok(payload.candidates.length <= 3, `candidates 不应超过 limit=3，实际 ${payload.candidates.length}`)
  assert.match(String(payload.note || ''), /相似度/u, `rank 分支 note 应说明按相似度：${payload.note}`)
  for (const candidate of payload.candidates) {
    assert.equal(candidate.family, '跑测试', 'rank 分支候选也必须带族名（点⑤）')
    assert.deepEqual(candidate.context, ['回归断言'], 'rank 分支候选也必须带 context（点⑤）')
    assert.deepEqual(candidate.tags, ['回归断言'], 'rank 分支候选也必须带 tags（点⑤）')
  }
})

check('[缺陷] engram_recall({family}) rank 分支候选丢 lastSeenAt：recent 分支有值、rank 分支恒为空串（回执形状不一致）', () => {
  const { call } = familyFlatFixture('recall-lastseen')
  for (let index = 0; index < 11; index += 1) {
    call('engram_record', {
      intent: `跑测试的写法 ${index}`,
      action: `跑测试并核对断言（写法 ${index}）`,
      outcome: 'success',
      family: '跑测试',
    })
  }
  const recent = call('engram_recall', { family: '跑测试' })
  const rank = call('engram_recall', { family: '跑测试', intent: '跑测试的相似做法', limit: 3 })
  const recentMissing = recent.candidates.filter((item) => String(item.lastSeenAt || '') === '')
  const rankMissing = rank.candidates.filter((item) => String(item.lastSeenAt || '') === '')
  assert.equal(recentMissing.length, 0, 'recent 分支应带 lastSeenAt')
  assert.equal(
    rankMissing.length,
    0,
    `rank 分支 ${rankMissing.length}/${rank.candidates.length} 条候选 lastSeenAt 为空串；`
    + '预期：同一族两种分支的候选形状一致（id/intent/action/outcome/G/lastSeenAt/family/context），'
    + '否则调用方按 lastSeenAt 判断新鲜度时，族内超过 8 条就全部看起来「没有时间」',
  )
})

check('[缺陷] engram_recall({family}) 在非按族分片的库上报「现有如：undefined」：报错泄露 undefined 且不可行动', () => {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-038-w5-recall-legacy-'))
  tempDirs.push(dir)
  const call = makeTools(dir)
  call('engram_record', { intent: '旧布局族探针', action: '按契约逐字段写断言（旧布局族探针）', outcome: 'success', family: '写断言' })
  const message = captureThrow(() => call('engram_recall', { family: '写断言' }))
  assert.notEqual(message, null, '读不到族应报错，不能静默回退全库')
  assert.match(String(message), /没有这个族/u)
  assert.equal(
    String(message).includes('undefined'),
    false,
    `报错原文：${message}；预期：不泄露 undefined，并说明「当前库不是按族分片（legacy 桶布局），先迁移/ensureDefaultTypes 后按族取」`,
  )
  assert.doesNotMatch(String(message), /现有如：?$/u, '不能给出空的「现有如」尾巴')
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
