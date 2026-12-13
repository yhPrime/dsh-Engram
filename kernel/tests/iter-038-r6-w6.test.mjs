/**
 * 0.38 · W6 白盒（第 6 轮）：第 5 轮 6 处修复点复验 + 换新角度回归
 *
 * 权威口径：
 *  - docs/计划书/计划书-0.38-记录链路与对象记录-2026-11-20.md 缺陷表第 5 轮（第 210–212 行）：
 *      flat 布局全量写把根 `_index.json` 清空 → 根索引按全量 entries 只写一次，不按 typeId 覆盖；
 *      族名不可见字符扩到 `\p{Cf}` + `\p{Default_Ignorable_Code_Point}` + U+2800，
 *      先归一判组合符、再查原始串；buildSteps 复用 `validateFamilyName` 同口径；
 *      engram_record 显式族名校验原始串（BOM 不被 NFKC 吃掉）；
 *      词表缓存键 = 内容指纹（长度 + sha1），同 mtime 也能发现；坏 JSON 判不可读；
 *      engram_recall({family}) rank 分支 lastSeenAt 从原始行兜底；无效族名报错截断且不漏 undefined。
 *  - 第 5 轮修复 commit 31b2de6（修 r5 9 处缺陷）。
 *
 * 本文件全部换第 5 轮没打过的角度：
 *  A) 不可见字符矩阵扩到 31 个码点（Cf / Default_Ignorable 非 Cf / U+2800 / U+0301 / U+FE0F），
 *     每个码点构造「前缀 / 中缀 / 后缀 / 纯码点」四种形态，在 validateFamilyName / engram_record.family /
 *     engram_object 步 / engram_family create / engram_family assign / engram_type label 六入口逐条对拍裁定与文案。
 *     新角度 1：U+FEFF 在 JS 里是 WhiteSpace，engram_type label 先 `String(args.family).trim()` 再校验，
 *     前/后置 BOM 会被 trim 吃掉——同一条串其它入口都拒，label 却接受并落词表。
 *     新角度 2：纯 U+FEFF 的归一结果为空，engram_record / buildSteps 在 validateFamilyName 之前
 *     先走「归一后空」分支，文案与校验器不一致（「不能只给空白字符」/「每一步都要有族名」）。
 *  B) 合法拉丁组合（cafe + U+0301）正例：六入口必须接受并归一为 café（不能把 NFKC 能合成的重音误拒）。
 *  C) buildSteps 与 engram_record 对同一原始族名逐条对拍（直接调 buildSteps，不经过工具门面），
 *     专门盯「两边是否真的复用同一校验、文案是否一致」。
 *  D) 词表缓存指纹（长度 + sha1）：同内容换 mtime 不重载、同 mtime 换内容必重载（同长度也发现）、
 *     空文件、坏 JSON、saveTagOverride 写后指纹自洽、删文件六条边界；全部用行为（ensureTagOverrides
 *     返回值 + directionFamilyOf 立刻改边 + wordlistUnreadable）取证，不碰私有的指纹函数。
 *  E) flat 全量写：多族多 typeId 下根 `library/_index.json` 的 families/total/unfiled 与
 *     manifest.buckets、分片正文逐字段一致；0 行 typeId 不覆盖根索引；根索引一次事务只写一次。
 *     新角度：全量写正确之后，紧随一次「同族跨 typeId」的增量记录（flat 下族文件不分目录），
 *     看增量路径是否仍按 (typeId, family) 拆桶——第 5 轮只修了全量写，这条要抓回归。
 *  F) engram_recall({family}) 回执体量：rank / recent 两分支候选字段集合必须完全相同（含空 context 场景）。
 *
 * 约定：
 *  - 只读 kernel 源码；所有夹具在临时目录（fs.mkdtempSync），不碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 不改 kernel/client、不安装、不重启；唯一写盘产物是本测试文件；
 *  - [缺陷] 开头的用例断言的是本轮任务口径 / 计划书口径，失败即代表实现与口径不一致。
 *
 * Run: node kernel/tests/iter-038-r6-w6.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildSteps } from '../objects.js'
import { validateFamilyName } from '../family-tools.js'
import { clearStoreReadCache, ensureDefaultTypes, readStore, writeStore } from '../store.js'
import {
  TAG_REGISTRY_FILE,
  directionFamilyOf,
  ensureTagOverrides,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
  wordlistUnreadable,
} from '../tag-registry.js'
import { buildTools } from '../tools.js'

let passed = 0
let failed = 0

const tempDirs = []

/** 每个夹具先回到内建词，避免进程级词表单例串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w6-${tag}-`))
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

/** 统一捕获返回值/异常，矩阵对拍时不用每个入口写一遍 try/catch。 */
function attempt(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, message: String(error && error.message ? error.message : error) }
  }
}

/** 一个「写断言」铺底行，给 create/assign/label 当落点。 */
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

/* ================================================================== */
/* 不可见码点矩阵                                                      */
/* ================================================================== */

/**
 * 31 个码点：Cf（200B/200C/200D/200E/200F/202A-202E/2060-2064/2066-2069/00AD/061C/180E/FFF9/FEFF）、
 * Default_Ignorable 但非 Cf（034F/115F/3164/FE0F/180B/FE00）、U+2800、组合符 U+0301。
 */
const INVISIBLE_CODE_POINTS = [
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2060, 0x2061, 0x2062, 0x2063, 0x2064, 0x2066, 0x2067, 0x2068, 0x2069,
  0x00ad, 0x061c, 0x180e, 0xfff9,
  0x034f, 0x115f, 0x3164, 0xfe0f, 0x180b, 0xfe00,
  0x2800, 0x0301,
]

const FEFF = 0xfeff

function mixedForms(ch) {
  return [`写${ch}断言`, `${ch}写断言`, `写断言${ch}`]
}

/**
 * 六入口跑同一条原始族名：
 *  - validateFamilyName 直接抛文案；
 *  - engram_record 返回 { skipped, reason }，reason 前缀「族名不合法：」剥掉后对拍；
 *  - engram_object / engram_family create / engram_family assign / engram_type label 直接抛文案。
 */
function entryOutcomes(call, seedId, raw, seq) {
  const recordOut = call('engram_record', {
    intent: `不可见族名矩阵 ${seq}`,
    action: `按契约逐字段写断言（矩阵 ${seq}）`,
    outcome: 'success',
    family: raw,
    force: true,
  })
  const record = recordOut !== null && typeof recordOut === 'object' && recordOut.skipped === true
    ? { ok: false, message: String(recordOut.reason).replace(/^族名不合法：/u, '') }
    : { ok: true, value: recordOut }
  return {
    validate: attempt(() => validateFamilyName(raw)),
    record,
    object: attempt(() => call('engram_object', { action: 'create', object: `矩阵对象 ${seq}`, chain: [{ family: raw }] })),
    create: attempt(() => call('engram_family', { action: 'create', family: raw })),
    assign: attempt(() => call('engram_family', { action: 'assign', ids: [seedId], family: raw })),
    label: attempt(() => call('engram_type', {
      action: 'label', id: seedId, labels: [`矩阵方向 ${seq}`], facet: 'direction', family: raw,
    })),
  }
}

const ENTRY_NAMES = ['record', 'object', 'create', 'assign', 'label']

/**
 * 断言六入口与 validateFamilyName 的裁定/文案完全一致。
 * 接受与拒绝都要一致：expected.ok === true 时五个入口也必须接受。
 */
function compareSixEntries(raw, outcomes, problems) {
  const expected = outcomes.validate
  for (const name of ENTRY_NAMES) {
    const got = outcomes[name]
    if (expected.ok === true) {
      if (got.ok !== true) problems.push(`${JSON.stringify(raw)} ${name} 拒收=${JSON.stringify(got.message)}，预期接受`)
      continue
    }
    if (got.ok === true) {
      problems.push(`${JSON.stringify(raw)} ${name}=接受，预期拒绝「${expected.message}」`)
      continue
    }
    if (got.message !== expected.message) {
      problems.push(`${JSON.stringify(raw)} ${name}=${JSON.stringify(got.message)}，预期 ${JSON.stringify(expected.message)}`)
    }
  }
}

function matrixProblems(call, seedId, codePoints, options = {}) {
  const { forms = 'mixed', skip = [], startSeq = 0 } = options
  const problems = []
  let seq = startSeq
  for (const cp of codePoints) {
    if (skip.includes(cp)) continue
    const ch = String.fromCodePoint(cp)
    const raws = forms === 'pure' ? [ch] : mixedForms(ch)
    for (const raw of raws) {
      seq += 1
      const outcomes = entryOutcomes(call, seedId, raw, seq)
      compareSixEntries(raw, outcomes, problems)
    }
  }
  return problems
}

check('A1 混合可见形式（30 个非 BOM 码点 × 前/中/后缀）：六入口同一裁定与文案', () => {
  const { dir, call } = (() => {
    const root = newDir('matrix-mixed')
    return { dir: root, call: makeTools(root) }
  })()
  const seed = seedWriteAssertRow(call)
  const before = snapshotDir(dir)
  const problems = matrixProblems(call, seed.id, INVISIBLE_CODE_POINTS, { skip: [FEFF] })
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
  assert.deepEqual(snapshotDir(dir), before, '被拒的不可见族名不得写行/词表/对象')
})

check('[缺陷] U+FEFF 前置/后置：engram_type label 先 trim 后校验，接受并与其它五入口不一致', () => {
  const dir = newDir('matrix-feff-mixed')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const problems = matrixProblems(call, seed.id, [FEFF])
  // 中缀「写\ufeff断言」本来就该被拒；前/后置会被 labelFamily 的 trim 吃掉。
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：U+FEFF 也是 \\p{Cf}，同一条族名在六个入口必须给出同一裁定与文案，`
    + 'label 不能把原始串里的 BOM 当首尾空白 trim 掉（应先按原始串跑 validateFamilyName）',
  )
})

check('A3 纯不可见码点（30 个非 BOM）：六入口同一裁定与文案，库零变化', () => {
  const dir = newDir('matrix-pure')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const before = snapshotDir(dir)
  const problems = matrixProblems(call, seed.id, INVISIBLE_CODE_POINTS, { forms: 'pure', skip: [FEFF] })
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
  assert.deepEqual(snapshotDir(dir), before, '被拒的纯不可见族名不得写行/词表/对象')
})

check('[缺陷] 纯 U+FEFF：record/object 先走「归一后为空」分支，文案与 validateFamilyName 不一致', () => {
  const dir = newDir('matrix-feff-pure')
  const call = makeTools(dir)
  const seed = seedWriteAssertRow(call)
  const problems = matrixProblems(call, seed.id, [FEFF], { forms: 'pure' })
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：纯 U+FEFF 与 validateFamilyName 一样报「族名不能为空」`
    + '（record 的「不能只给空白字符」、object 的「每一步都要有族名」、label 的「必须给 family」都不是同一口径）',
  )
})

check('A5 合法拉丁组合 cafe+U+0301：六入口接受并归一为 café（不能误拒 NFKC 可合成的重音）', () => {
  const dir = newDir('matrix-latin')
  const call = makeTools(dir)
  const raw = 'cafe\u0301'
  assert.equal(validateFamilyName(raw), 'café', 'validateFamilyName 应把 cafe+0301 归一为 café 并接受')

  const resolved = []
  const steps = buildSteps([{ family: raw }], (name) => {
    resolved.push(name)
    return `fm_${name}`
  })
  assert.equal(resolved[0], 'café', 'buildSteps 应把合法拉丁组合归一后交给 resolveFamily')
  assert.equal(steps[0].familyId, 'fm_café')

  const record = call('engram_record', {
    intent: '合法拉丁组合族名正例', action: '按契约逐字段写断言（拉丁组合）', outcome: 'success', family: raw,
  })
  assert.ok(record.id, `合法拉丁组合应可记录：${JSON.stringify(record)}`)
  const row = rowOf(dir, record.id)
  assert.equal(row.family, 'café', '落库族名应为归一后的 café')

  assert.equal(attempt(() => call('engram_family', { action: 'create', family: raw })).ok, true, 'create 应接受合法拉丁组合')
  assert.equal(attempt(() => call('engram_family', { action: 'assign', ids: [record.id], family: raw })).ok, true, 'assign 应接受合法拉丁组合')
  const label = attempt(() => call('engram_type', {
    action: 'label', id: record.id, labels: ['契约断言'], facet: 'direction', family: raw,
  }))
  assert.equal(label.ok, true, `label 应接受合法拉丁组合：${label.message || ''}`)
  assert.equal(directionFamilyOf('契约断言'), 'café', '登记的方向应归属归一后的 café')
  const object = attempt(() => call('engram_object', {
    action: 'create', object: '拉丁组合对象', chain: [{ family: raw, direction: '契约断言' }],
  }))
  assert.equal(object.ok, true, `engram_object 步应接受合法拉丁组合：${object.message || ''}`)
})

/* ================================================================== */
/* B. buildSteps 与 engram_record 对同一原始族名的裁定                     */
/* ================================================================== */

function recordFamilyMessage(call, raw, seq) {
  const out = call('engram_record', {
    intent: `buildSteps 对拍 ${seq}`,
    action: `按契约逐字段写断言（对拍 ${seq}）`,
    outcome: 'success',
    family: raw,
    force: true,
  })
  if (out !== null && typeof out === 'object' && out.skipped === true) {
    return { ok: false, message: String(out.reason).replace(/^族名不合法：/u, '') }
  }
  return { ok: true, value: out }
}

function buildStepsFamilyMessage(raw) {
  return attempt(() => buildSteps([{ family: raw }], (name) => `fm_${name}`))
}

function compareBuildStepsAndRecord(call, raws) {
  const problems = []
  let seq = 0
  for (const raw of raws) {
    seq += 1
    const expected = attempt(() => validateFamilyName(raw))
    const record = recordFamilyMessage(call, raw, seq)
    const steps = buildStepsFamilyMessage(raw)
    for (const [entry, got] of [['engram_record', record], ['buildSteps', steps]]) {
      if (expected.ok === true) {
        if (got.ok !== true) problems.push(`${JSON.stringify(raw)} ${entry} 拒收=${JSON.stringify(got.message)}，预期接受`)
        continue
      }
      if (got.ok === true) problems.push(`${JSON.stringify(raw)} ${entry}=接受，预期拒绝「${expected.message}」`)
      else if (got.message !== expected.message) problems.push(`${JSON.stringify(raw)} ${entry}=${JSON.stringify(got.message)}，预期 ${JSON.stringify(expected.message)}`)
    }
  }
  return problems
}

check('B1 buildSteps 与 engram_record 对同一原始族名逐条一致（30 码点 × 前/中/后缀）', () => {
  const dir = newDir('buildsteps-mixed')
  const call = makeTools(dir)
  const raws = []
  for (const cp of INVISIBLE_CODE_POINTS) {
    const ch = String.fromCodePoint(cp)
    raws.push(...mixedForms(ch))
  }
  const problems = compareBuildStepsAndRecord(call, raws)
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
})

check('B2 buildSteps 与 engram_record 对同一原始族名逐条一致（30 个纯非 BOM 码点）', () => {
  const dir = newDir('buildsteps-pure')
  const call = makeTools(dir)
  const raws = INVISIBLE_CODE_POINTS.filter((cp) => cp !== FEFF).map((cp) => String.fromCodePoint(cp))
  const problems = compareBuildStepsAndRecord(call, raws)
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
})

check('[缺陷] buildSteps 对纯 U+FEFF 先走归一空判，未复用 validateFamilyName 的文案', () => {
  const dir = newDir('buildsteps-feff')
  const call = makeTools(dir)
  const raw = String.fromCodePoint(FEFF)
  const expected = attempt(() => validateFamilyName(raw))
  const record = recordFamilyMessage(call, raw, 1)
  const steps = buildStepsFamilyMessage(raw)
  const problems = []
  if (expected.ok !== false || expected.message !== '族名不能为空') problems.push(`validateFamilyName=${JSON.stringify(expected.ok ? '接受' : expected.message)}，预期「族名不能为空」`)
  if (record.ok === true) problems.push('engram_record 接受纯 U+FEFF')
  else if (record.message !== expected.message) problems.push(`engram_record=${JSON.stringify(record.message)}，预期 ${JSON.stringify(expected.message)}`)
  if (steps.ok === true) problems.push('buildSteps 接受纯 U+FEFF')
  else if (steps.message !== expected.message) problems.push(`buildSteps=${JSON.stringify(steps.message)}，预期 ${JSON.stringify(expected.message)}`)
  assert.equal(
    problems.length,
    0,
    `${problems.join('；')}；预期：buildSteps 与 engram_record 应对原始族名复用同一个 validateFamilyName 校验，`
    + '不能先按 normalizeFamilyName 的空结果走各自的「缺族名」文案',
  )
})

/* ================================================================== */
/* C. 词表缓存指纹（长度 + sha1）                                       */
/* ================================================================== */

const wordlistFile = (dir) => path.join(dir, TAG_REGISTRY_FILE)

function wordlistText(tags) {
  return `${JSON.stringify({ version: 1, updatedAt: '2026-01-01T00:00:00.000Z', tags }, null, 2)}\n`
}

function directionEntry(name, family) {
  return { name, facet: 'direction', description: '', aliases: [], family }
}

function writeRawWordlist(dir, text, mtime = null) {
  const file = wordlistFile(dir)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
  if (mtime !== null) fs.utimesSync(file, mtime, mtime)
}

check('D1 同内容换 mtime：指纹不变、不重载（不能只看 mtime）', () => {
  const dir = newDir('fp-same-content')
  const file = wordlistFile(dir)
  assert.equal(ensureTagOverrides(dir), true, '第一次进入目录应加载一次')
  assert.equal(ensureTagOverrides(dir), false, '同一目录同一内容应跳过')

  writeRawWordlist(dir, wordlistText([directionEntry('契约断言', '写断言')]), new Date('2020-01-01T00:00:00Z'))
  assert.equal(ensureTagOverrides(dir), true, '内容变了应重载')
  const stat = fs.statSync(file)
  fs.utimesSync(file, new Date(stat.mtimeMs + 60_000), new Date(stat.mtimeMs + 60_000))
  assert.equal(
    ensureTagOverrides(dir),
    false,
    '只改 mtime、内容指纹（长度+sha1）不变 → 不应重载；否则长驻进程会每轮白读词表',
  )
  assert.equal(directionFamilyOf('契约断言'), '写断言')
})

check('D2 同 mtime 换内容（同长度）：sha1 不同必须重载，方向归属立刻改边', () => {
  const dir = newDir('fp-same-mtime')
  const file = wordlistFile(dir)
  const time = new Date('2021-01-01T00:00:00Z')
  const textA = wordlistText([directionEntry('契约断言', '写断言')])
  const textB = wordlistText([directionEntry('契约断言', '跑测试')])
  assert.equal(textA.length, textB.length, '夹具应同长度，证明不是靠长度差异发现')
  writeRawWordlist(dir, textA, time)
  assert.equal(ensureTagOverrides(dir), true, '首次加载')
  assert.equal(directionFamilyOf('契约断言'), '写断言')

  writeRawWordlist(dir, textB, time)
  assert.equal(fs.statSync(file).mtimeMs, time.getTime(), 'mtime 应保持完全一致')
  assert.equal(
    ensureTagOverrides(dir),
    true,
    'mtime 不变但内容 sha1 变了 → 必须重载；只看 mtime 的长驻进程会继续用旧方向归属',
  )
  assert.equal(directionFamilyOf('契约断言'), '跑测试', '重载后方向归属应立刻改边')
  assert.equal(ensureTagOverrides(dir), false, '重载后同一指纹应稳定为 false')
})

check('D3 空文件：指纹空内容稳定、不崩溃；空内容与纯空白文件不是同一指纹', () => {
  const dir = newDir('fp-empty')
  writeRawWordlist(dir, '')
  assert.equal(ensureTagOverrides(dir), true, '空文件首次加载')
  assert.equal(ensureTagOverrides(dir), false, '空文件同内容应跳过')
  assert.deepEqual(readTagOverrides(dir), [], '空文件应读成空词表')
  assert.equal(wordlistUnreadable(dir), true, '空文件不是合法 JSON（空串 parse 失败）→ 判不可读，rename/merge 要拒收')

  writeRawWordlist(dir, '   ')
  assert.equal(ensureTagOverrides(dir), true, '空内容 → 纯空白是不同长度/不同 sha1，应重载')
  assert.equal(ensureTagOverrides(dir), false)
  assert.equal(wordlistUnreadable(dir), true, '纯空白也不是合法 JSON')
})

check('D4 坏 JSON：重载后按空词表处理且判不可读，不沿用旧缓存；修好后能立刻恢复', () => {
  const dir = newDir('fp-bad-json')
  const file = wordlistFile(dir)
  writeRawWordlist(dir, wordlistText([directionEntry('契约断言', '写断言')]))
  assert.equal(ensureTagOverrides(dir), true)
  assert.equal(directionFamilyOf('契约断言'), '写断言')

  writeRawWordlist(dir, '{bad')
  assert.equal(ensureTagOverrides(dir), true, '坏 JSON 内容不同应重载')
  assert.equal(ensureTagOverrides(dir), false, '坏 JSON 的指纹也应稳定（不能每轮都重读）')
  assert.deepEqual(readTagOverrides(dir), [], '坏 JSON 读成空词表，不拖垮面板')
  assert.equal(wordlistUnreadable(dir), true, '坏 JSON 必须判不可读（rename/merge 拒收）')
  assert.equal(directionFamilyOf('契约断言'), null, '坏 JSON 重载后不能继续沿用旧缓存里的方向归属')

  fs.writeFileSync(file, wordlistText([directionEntry('契约断言', '跑测试')]), 'utf8')
  assert.equal(ensureTagOverrides(dir), true, '修好后内容指纹变化应重载')
  assert.equal(directionFamilyOf('契约断言'), '跑测试')
  assert.equal(wordlistUnreadable(dir), false)
})

check('D5 写后读指纹自洽：saveTagOverride 立刻把指纹记成磁盘内容，外部原样重写不触发重载', () => {
  const dir = newDir('fp-write-read')
  const file = wordlistFile(dir)
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '跑测试' })
  assert.equal(ensureTagOverrides(dir), false, 'saveTagOverride 写完应已把签名对齐磁盘，不需要再重载')
  assert.equal(directionFamilyOf('回归断言'), '跑测试')
  const overrides = readTagOverrides(dir)
  assert.equal(overrides.length, 1)
  assert.equal(overrides[0].family, '跑测试')

  const raw = fs.readFileSync(file, 'utf8')
  fs.writeFileSync(file, raw, 'utf8')
  assert.equal(ensureTagOverrides(dir), false, '同一份内容原样重写（mtime 变了）指纹不变 → 不应重载')
})

check('D6 删文件：指纹变为空内容并重载，读成空词表、不再判不可读', () => {
  const dir = newDir('fp-missing')
  const file = wordlistFile(dir)
  writeRawWordlist(dir, wordlistText([directionEntry('契约断言', '写断言')]))
  assert.equal(ensureTagOverrides(dir), true)
  fs.unlinkSync(file)
  assert.equal(ensureTagOverrides(dir), true, '文件删掉应重载')
  assert.equal(ensureTagOverrides(dir), false, '删掉后的空指纹应稳定')
  assert.deepEqual(readTagOverrides(dir), [])
  assert.equal(wordlistUnreadable(dir), false, '文件不存在 = 空词表，算可读')
  assert.equal(directionFamilyOf('契约断言'), null)
})

/* ================================================================== */
/* E. flat 全量写 / 0 行 typeId / 根索引一次写                          */
/* ================================================================== */

function expectedFlatIndex(rows) {
  const byFamily = new Map()
  for (const row of rows) {
    const raw = typeof row.family === 'string' ? row.family.trim() : ''
    const family = raw === '' ? '未分族' : raw
    const item = byFamily.get(family) || { family, count: 0, latestTs: '' }
    item.count += 1
    const ts = String(row.lastSeenAt || row.ts || row.registeredAt || '')
    if (ts > item.latestTs) item.latestTs = ts
    byFamily.set(family, item)
  }
  return byFamily
}

/** 六条行：5 个族、5 个有行 typeId（+ ty_system 0 行），其中「跑测试」两行同族同 typeId。 */
function prepareFlatStore(tag) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w6-${tag}-`))
  tempDirs.push(dir)
  ensureDefaultTypes(dir)
  const call = makeTools(dir)
  const specs = [
    ['开发', '跑测试', '跑测试并核对断言甲', '跑测试做法甲'],
    ['开发', '跑测试', '跑测试并核对断言乙', '跑测试做法乙'],
    ['办公', '写断言', '按契约逐字段写断言丙', '写断言做法丙'],
    ['内容', '分类整理', '按主题分类整理丁', '分类整理做法丁'],
    ['运维', '', '处理一件小事戊', '未分族做法戊'],
    ['项目', '统计结果', '统计核对结果己', '统计结果做法己'],
  ]
  for (const [typeName, family, action, intent] of specs) {
    const out = call('engram_record', { intent, action, outcome: 'success', family, typeName, force: true })
    assert.ok(out.id, `夹具记录应成功：${JSON.stringify(out)}`)
  }
  clearStoreReadCache(dir)
  const store = readStore(dir)
  assert.equal(store.experiences.length, specs.length, `夹具应落 ${specs.length} 行，实际 ${store.experiences.length}`)
  return { dir, call, store, rows: store.experiences, expected: expectedFlatIndex(store.experiences) }
}

function readFlatMeta(dir) {
  return {
    index: JSON.parse(fs.readFileSync(path.join(dir, 'library', '_index.json'), 'utf8')),
    manifest: JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')),
  }
}

function verifyFlatIndex(dir, index, manifest, rows, expected) {
  const problems = []
  if (manifest.layout !== 'family-flat') problems.push(`manifest.layout=${JSON.stringify(manifest.layout)}，预期 family-flat`)
  if (!Array.isArray(index.families)) {
    problems.push('根 _index.json 缺 families 数组')
    return problems
  }
  if (index.families.length !== expected.size) {
    problems.push(`根索引 families=${index.families.length}，行集合族数=${expected.size}`)
  }
  if (manifest.buckets.length !== expected.size) {
    problems.push(`manifest.buckets=${manifest.buckets.length}，行集合族数=${expected.size}`)
  }

  const indexFiles = new Set()
  for (const entry of index.families) {
    if (indexFiles.has(entry.file)) problems.push(`根索引重复登记同一文件：${entry.file}`)
    indexFiles.add(entry.file)
    const bucket = manifest.buckets.find((item) => item.file === entry.file)
    if (bucket === undefined) {
      problems.push(`根索引登记的文件不在 manifest.buckets 里：${entry.file}`)
      continue
    }
    for (const key of ['family', 'count', 'bytes', 'latestTs', 'hash']) {
      if (entry[key] !== bucket[key]) {
        problems.push(`${entry.file} ${key}: _index=${JSON.stringify(entry[key])} manifest=${JSON.stringify(bucket[key])}`)
      }
    }
    const expectedFamily = expected.get(entry.family)
    if (expectedFamily === undefined) {
      problems.push(`根索引出现行集合里没有的族：${entry.family}`)
    } else {
      if (entry.count !== expectedFamily.count) {
        problems.push(`族 ${entry.family} count=${entry.count}，实际行 ${expectedFamily.count}`)
      }
      if (entry.latestTs !== expectedFamily.latestTs) {
        problems.push(`族 ${entry.family} latestTs=${JSON.stringify(entry.latestTs)}，实际 ${JSON.stringify(expectedFamily.latestTs)}`)
      }
    }

    let text = null
    try {
      text = fs.readFileSync(path.join(dir, entry.file), 'utf8')
    } catch (error) {
      problems.push(`族文件读不到：${entry.file}（${error && error.message ? error.message : error}）`)
      continue
    }
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    if (lines.length !== entry.count) problems.push(`${entry.file} 声明 count=${entry.count}，实际 ${lines.length} 行`)
    if (Buffer.byteLength(text, 'utf8') !== entry.bytes) {
      problems.push(`${entry.file} bytes=${entry.bytes}，实际 ${Buffer.byteLength(text, 'utf8')}`)
    }
    if (createHash('sha1').update(text).digest('hex') !== entry.hash) {
      problems.push(`${entry.file} hash 与文件内容 sha1 不符`)
    }
  }

  for (const bucket of manifest.buckets) {
    if (!indexFiles.has(bucket.file)) problems.push(`manifest.buckets 的文件没进根索引：${bucket.file}`)
  }

  const summed = index.families.reduce((sum, entry) => sum + Number(entry.count || 0), 0)
  if (index.total !== summed) problems.push(`根索引 total=${index.total}，families 求和=${summed}`)
  if (index.total !== rows.length) problems.push(`根索引 total=${index.total}，库里行数=${rows.length}`)
  const unfiled = expected.get('未分族') === undefined ? 0 : expected.get('未分族').count
  if (index.unfiled !== unfiled) problems.push(`根索引 unfiled=${index.unfiled}，实际未分族=${unfiled}`)
  if (index.created !== undefined) problems.push(`非空库根索引不应带 created:true（${JSON.stringify(index.created)}）`)
  return problems
}

function fullWrite(fx) {
  writeStore(fx.dir, fx.store)
  return readFlatMeta(fx.dir)
}

check('E1 flat 全量写：根 _index.json 的 families/total/unfiled 与 manifest/分片逐字段一致', () => {
  const fx = prepareFlatStore('flat-e1')
  const { index, manifest } = fullWrite(fx)
  const problems = verifyFlatIndex(fx.dir, index, manifest, fx.rows, fx.expected)
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
  assert.ok(index.families.length >= 3, `夹具应至少 3 个族，实际 ${index.families.length}`)
  assert.ok(new Set(fx.rows.map((row) => row.typeId)).size >= 3, '夹具应至少 3 个有行的 typeId')
})

check('E2 flat 全量写：0 行 typeId 不覆盖根索引（families/total 仍等于全量行）', () => {
  const fx = prepareFlatStore('flat-e2')
  const { index, manifest } = fullWrite(fx)
  const zeroRowTypes = manifest.types.filter((type) => !manifest.buckets.some((bucket) => bucket.typeId === type.id))
  const problems = verifyFlatIndex(fx.dir, index, manifest, fx.rows, fx.expected)
  if (zeroRowTypes.length === 0) problems.push('夹具应含 0 行 typeId（ty_system 等）')
  if (index.families.length === 0) problems.push('根索引 families 被 0 行 typeId 覆盖成空数组')
  if (index.total !== fx.rows.length) problems.push(`根索引 total=${index.total}，全量行=${fx.rows.length}`)
  if (index.created !== undefined) problems.push(`根索引不应带 created:true（${JSON.stringify(index.created)}）`)
  assert.equal(problems.length, 0, `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}`)
})

check('E3 flat 全量写：根 _index.json 一次事务只写一次（不按 typeId 逐个覆盖）', () => {
  const fx = prepareFlatStore('flat-e3')
  const originalRename = fs.renameSync
  const rootIndexWrites = []
  fs.renameSync = function patchedRename(from, to) {
    const target = String(to).replace(/\\/g, '/')
    if (target.endsWith('/library/_index.json')) rootIndexWrites.push(target)
    return originalRename.call(fs, from, to)
  }
  try {
    writeStore(fx.dir, fx.store)
  } finally {
    fs.renameSync = originalRename
  }
  assert.equal(rootIndexWrites.length, 1, `根 _index.json 应只提交一次，实际 ${rootIndexWrites.length} 次`)
  const { index, manifest } = readFlatMeta(fx.dir)
  const problems = verifyFlatIndex(fx.dir, index, manifest, fx.rows, fx.expected)
  assert.equal(problems.length, 0, `只写一次后索引仍应与全量条目一致：${problems.slice(0, 6).join('；')}`)
})

check('[缺陷] flat 增量写：同族跨 typeId 记录未合并未触及分片，丢旧行且根索引重复登记', () => {
  const fx = prepareFlatStore('flat-e4')
  fullWrite(fx)
  const beforeIds = fx.rows.map((row) => row.id)
  const record = attempt(() => fx.call('engram_record', {
    intent: '跑测试新做法庚',
    action: '跑测试并核对断言庚',
    outcome: 'success',
    family: '跑测试',
    typeName: '系统',
    force: true,
  }))
  const problems = []
  if (record.ok !== true) problems.push(`记录应成功，实际抛错：${JSON.stringify(record.message)}`)

  const { index, manifest } = readFlatMeta(fx.dir)
  const seenFiles = new Set()
  for (const entry of index.families) {
    if (seenFiles.has(entry.file)) problems.push(`根索引同一族文件登记多次：${entry.file}`)
    seenFiles.add(entry.file)
  }

  const idsOnDisk = []
  for (const bucket of manifest.buckets) {
    let text = null
    try {
      text = fs.readFileSync(path.join(fx.dir, bucket.file), 'utf8')
    } catch (error) {
      problems.push(`分片读不到：${bucket.file}（${error && error.message ? error.message : error}）`)
      continue
    }
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    if (lines.length !== Number(bucket.count)) {
      problems.push(`${bucket.file} 声明 count=${bucket.count}，实际 ${lines.length} 行`)
    }
    for (const line of lines) {
      try {
        const row = JSON.parse(line)
        if (row && row.id) idsOnDisk.push(String(row.id))
      } catch {
        // 坏行由 readStore 报错，这里只收集 id
      }
    }
  }
  const missingOld = beforeIds.filter((id) => !idsOnDisk.includes(id))
  if (missingOld.length > 0) problems.push(`旧行丢失 ${missingOld.length}/${beforeIds.length}：${missingOld.slice(0, 3).join(',')}`)

  const readBack = attempt(() => {
    clearStoreReadCache(fx.dir)
    return readStore(fx.dir)
  })
  if (readBack.ok !== true) {
    problems.push(`写后 readStore 抛错：${JSON.stringify(readBack.message)}`)
  } else {
    const afterRows = readBack.value.experiences
    if (afterRows.length !== fx.rows.length + 1) {
      problems.push(`readStore 行数=${afterRows.length}，预期 ${fx.rows.length + 1}`)
    }
    const afterIds = new Set(afterRows.map((row) => row.id))
    const missingAfterRead = beforeIds.filter((id) => !afterIds.has(id))
    if (missingAfterRead.length > 0) problems.push(`readStore 少 ${missingAfterRead.length} 条旧行`)
  }

  assert.equal(
    problems.length,
    0,
    `${problems.slice(0, 8).join('；')}${problems.length > 8 ? `；…共 ${problems.length} 处` : ''}；`
    + '预期：flat 下族文件与 typeId 无关，增量写也要像全量写一样按族合并未触及分片，'
    + '根 _index.json 一个族文件只能登记一次，旧行一条都不能丢',
  )
})

/* ================================================================== */
/* F. engram_recall({family}) rank / recent 两分支候选字段集合             */
/* ================================================================== */

function recallFamilyFixture(tag, withContext) {
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-w6-${tag}-`))
  tempDirs.push(dir)
  ensureDefaultTypes(dir)
  const call = makeTools(dir)
  for (let index = 0; index < 11; index += 1) {
    const out = call('engram_record', {
      intent: `跑测试的第 ${index} 种做法`,
      action: `跑测试并核对断言（第 ${index} 种做法）`,
      outcome: 'success',
      family: '跑测试',
      ...(withContext ? { context: ['回归断言'] } : {}),
      force: true,
    })
    assert.ok(out.id, `铺底记录应成功：${JSON.stringify(out)}`)
  }
  return { dir, call, rows: rowsOf(dir) }
}

check('F1 engram_recall({family}) rank/recent 两分支候选字段集合完全相同（带 context/tags）', () => {
  const { call, rows } = recallFamilyFixture('recall-context', true)
  const recent = call('engram_recall', { family: '跑测试' })
  const rank = call('engram_recall', { family: '跑测试', intent: '跑测试的相似做法', limit: 3 })
  assert.equal(recent.mode, 'family')
  assert.equal(rank.mode, 'family')
  assert.equal(recent.count, rows.length)
  assert.equal(rank.count, rows.length)
  assert.equal(recent.candidates.length, 3, 'recent 分支应给 limit 条（默认 3）')
  assert.equal(rank.candidates.length, 3, 'rank 分支应给 limit 条')

  const expectedKeys = ['G', 'action', 'context', 'family', 'id', 'intent', 'lastSeenAt', 'outcome', 'tags'].join('|')
  const keysOf = (payload) => new Set(payload.candidates.map((candidate) => Object.keys(candidate).sort().join('|')))
  const recentKeys = keysOf(recent)
  const rankKeys = keysOf(rank)
  assert.deepEqual([...recentKeys], [expectedKeys], `recent 分支字段集合=${[...recentKeys].join(' / ')}`)
  assert.deepEqual([...rankKeys], [expectedKeys], `rank 分支字段集合=${[...rankKeys].join(' / ')}`)
  assert.deepEqual([...rankKeys].sort(), [...recentKeys].sort(), 'rank/recent 两分支候选字段集合必须完全相同')

  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const candidate of [...recent.candidates, ...rank.candidates]) {
    const row = byId.get(candidate.id)
    assert.ok(row, `候选应来自本族行：${candidate.id}`)
    for (const key of ['intent', 'action', 'outcome', 'G', 'family']) {
      assert.deepEqual(candidate[key], row[key], `${candidate.id}.${key} 应与原始行一致`)
    }
    assert.ok(String(candidate.lastSeenAt || '') !== '', `${candidate.id}.lastSeenAt 不应为空`)
    assert.deepEqual(candidate.context, row.context, `${candidate.id}.context 应与原始行一致`)
    assert.deepEqual(candidate.tags, row.context, `${candidate.id}.tags 应与 context 一致`)
  }
})

check('F2 engram_recall({family}) rank/recent 两分支在无 context 时字段集合仍完全相同', () => {
  const { call, rows } = recallFamilyFixture('recall-no-context', false)
  const recent = call('engram_recall', { family: '跑测试' })
  const rank = call('engram_recall', { family: '跑测试', intent: '跑测试的相似做法', limit: 3 })
  assert.equal(recent.count, rows.length)
  assert.equal(rank.count, rows.length)
  const expectedKeys = ['G', 'action', 'family', 'id', 'intent', 'lastSeenAt', 'outcome'].join('|')
  const keysOf = (payload) => new Set(payload.candidates.map((candidate) => Object.keys(candidate).sort().join('|')))
  assert.deepEqual([...keysOf(recent)], [expectedKeys], `recent 无 context 时字段集合=${[...keysOf(recent)].join(' / ')}`)
  assert.deepEqual([...keysOf(rank)], [expectedKeys], `rank 无 context 时字段集合=${[...keysOf(rank)].join(' / ')}`)
  assert.deepEqual([...keysOf(rank)].sort(), [...keysOf(recent)].sort(), '无 context 时两分支字段集合也必须相同')
  for (const candidate of [...recent.candidates, ...rank.candidates]) {
    assert.equal(Object.prototype.hasOwnProperty.call(candidate, 'context'), false, `${candidate.id} 无 context 时不应凭空造空数组字段`)
    assert.equal(Object.prototype.hasOwnProperty.call(candidate, 'tags'), false, `${candidate.id} 无 context 时不应凭空造空数组字段`)
  }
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
