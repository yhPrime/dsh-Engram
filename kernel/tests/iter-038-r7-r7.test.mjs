/**
 * 0.38 第 7 轮 · R7 代码健壮性对抗（第 7 轮新角度）
 *
 * 对抗清单：
 *  1. retired 脏数据 fuzz：families.json 的 retired 含当前名/同义重复/超长/非字符串/嵌套数组，
 *     readFamilyRegistry 不崩、归一到干净集合（字符串、去重、≤12 码点、无隐形字符、≠当前名），
 *     且写回/再读稳定、不落临时文件。
 *  2. 改名链 fuzz：A→B→C→A 反复改名；行/方向/对象链都跟到当前族，registry 无幽灵族；
 *     旧名不得通过 engram_family create/rename 复活成第二条 0 行族。
 *  3. flat 写并发：两子进程同时 record 同族不同 typeId + rename；最终 readStore 可读、行不丢、
 *     manifest 每个 .jsonl 恰好一桶，根 _index 与磁盘一致。
 *  4. 回执 fuzz：10 万字符 family/oldName/newName/names/droppedDirections 打到
 *     record/object/family assign/rename/merge，回执 <2KB、不劈代理对。
 *  5. 方向迁移幂等：rename A→B 两次、merge 后 rename、之后反复改名；方向不重复、不漂移，
 *     retired 不随重复改名增长；超长旧名/来源名不得让 retired 无限膨胀。
 *  6. 不可见字符矩阵：Cf / Default_Ignorable / M 各抽 8 个码点 + U+2800 拼进族名，
 *     六入口（family create/rename/assign、object create、record、type label）一致拒；
 *     合法拉丁组合（e+U+0301、A+U+030A、n+U+0303）六入口放行且落盘为合成后的规范名。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（mkdtempSync），绝不碰真实库
 *    C:\Users\yh\WorkDeepSeek\.exp；
 *  - 只写本测试文件；不改 kernel/client，不 push/安装/重启；
 *  - 断言的是任务书要求的**期望行为**（拒收/降级/归一到干净集合），实现修好后用例转绿。
 *
 * Run: node kernel/tests/iter-038-r7-r7.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { buildTools, ensureDefaultTypes, readStore, writeStore } from '../core.js'
import {
  familiesFile,
  readFamilyRegistry,
  writeFamilyRegistry,
} from '../family-registry.js'
import { readCreatedFamilies } from '../family-tools.js'
import { FAMILY_INVISIBLE_RE, FAMILY_NAME_MAX_CHARS, normalizeFamilyName } from '../family-name.js'
import {
  directionFamilyOf,
  ensureTagOverrides,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
} from '../tag-registry.js'
import { FLAT_LAYOUT, LIBRARY_DIR, readManifestFile } from '../shard-store.js'

const RUN = 'node kernel/tests/iter-038-r7-r7.test.mjs'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const CORE_FILE = path.resolve(TESTS_DIR, '..', 'core.js')

let passed = 0
let failed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`  FAIL ${name}`)
    console.log(`       repro: ${RUN}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/* ================================================================== */
/* 夹具与通用工具                                                      */
/* ================================================================== */

const temps = []
function mkTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  temps.push(dir)
  return dir
}

/** 每个用例一个已初始化（family-flat）的临时库；词表索引先回内置词，避免串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = mkTemp(`engram-038-r7-${tag}-`)
  ensureDefaultTypes(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return attempt(() => tool.execute(args))
  }
}

function attempt(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}

function readJsonStrict(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')), error: '' }
  } catch (error) {
    return { ok: false, value: null, error: String((error && error.message) || error) }
  }
}

function rowsOf(dir) {
  return readStore(dir).experiences || []
}

function treePaths(dir) {
  const out = []
  const walk = (current, rel) => {
    let names = []
    try { names = fs.readdirSync(current).sort() } catch { return }
    for (const name of names) {
      const abs = path.join(current, name)
      const next = rel === '' ? name : `${rel}/${name}`
      let stat = null
      try { stat = fs.statSync(abs) } catch { continue }
      out.push(next)
      if (stat.isDirectory()) walk(abs, next)
    }
  }
  walk(dir, '')
  return out
}

function leftovers(dir) {
  return treePaths(dir).filter((rel) => {
    const name = path.basename(rel)
    return name.includes('.tmp') || name.endsWith('.tmp')
      || name.includes('.bak') || name.endsWith('.bak')
      || name.endsWith('.lock')
  })
}

function loneSurrogateIndex(text) {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return index
      index += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return index
    }
  }
  return -1
}

function allStrings(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) { for (const item of value) allStrings(item, out) }
  else if (value !== null && typeof value === 'object') { for (const key of Object.keys(value)) allStrings(value[key], out) }
  return out
}

function receiptSize(out) {
  if (!out.ok) return out.error.length
  try { return JSON.stringify(out.value).length } catch { return Number.POSITIVE_INFINITY }
}

function receiptStrings(out) {
  return out.ok ? allStrings(out.value) : [out.error]
}

function inspectReceipt(label, out, problems) {
  const size = receiptSize(out)
  if (!Number.isFinite(size)) problems.push(`${label} 回执无法序列化（可能含循环/异常值）`)
  else if (size >= 2048) problems.push(`${label} 回执 ${size} 字符（要求 <2048）`)
  for (const text of receiptStrings(out)) {
    const index = loneSurrogateIndex(text)
    if (index >= 0) problems.push(`${label} 回执在第 ${index} 个码元处劈开代理对：${JSON.stringify(text.slice(Math.max(0, index - 8), index + 8))}`)
  }
}

function isRejected(out) {
  if (!out.ok) return true
  return out.value !== null && typeof out.value === 'object' && out.value.skipped === true
}

function rejectionMessage(out) {
  if (!out.ok) return String(out.error || '')
  const value = out.value
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  const pieces = []
  for (const key of ['reason', 'error', 'note', 'suggestion']) {
    if (typeof value[key] === 'string' && value[key] !== '') pieces.push(value[key])
  }
  return pieces.length > 0 ? pieces.join('；') : JSON.stringify(value)
}

function sampleCodepoints(re, count) {
  const out = []
  for (let cp = 0; cp <= 0x10ffff && out.length < count; cp += 1) {
    if (cp >= 0xd800 && cp <= 0xdfff) continue
    const ch = String.fromCodePoint(cp)
    if (!re.test(ch)) continue
    out.push({ cp, ch })
  }
  return out
}

/* ================================================================== */
/* 1. retired 脏数据 fuzz                                              */
/* ================================================================== */

/** 干净集合的判据：retired 只能是规范化后的字符串；去重、≠当前名、≤12 码点、无隐形字符。 */
function retiredProblems(registry, label) {
  const problems = []
  for (const entry of registry) {
    const name = String(entry && entry.name || '')
    if (entry.retired === undefined) continue
    if (!Array.isArray(entry.retired)) {
      problems.push(`${label} ${name} 的 retired 不是数组：${JSON.stringify(entry.retired).slice(0, 80)}`)
      continue
    }
    const seen = new Set()
    for (const raw of entry.retired) {
      if (typeof raw !== 'string') {
        problems.push(`${label} ${name} 的 retired 含非字符串：${JSON.stringify(raw).slice(0, 80)}`)
        continue
      }
      if (raw !== normalizeFamilyName(raw)) problems.push(`${label} ${name} 的 retired 未归一：${JSON.stringify(raw).slice(0, 80)}`)
      if (raw === name) problems.push(`${label} ${name} 的 retired 含当前名：${JSON.stringify(raw)}`)
      if ([...raw].length > FAMILY_NAME_MAX_CHARS) problems.push(`${label} ${name} 的 retired 超长（${[...raw].length} 码点）：${JSON.stringify(raw.slice(0, 24))}…`)
      if (FAMILY_INVISIBLE_RE.test(raw)) problems.push(`${label} ${name} 的 retired 含隐形字符：${JSON.stringify(raw.slice(0, 40))}`)
      if (seen.has(raw)) problems.push(`${label} ${name} 的 retired 归一后重复：${JSON.stringify(raw)}`)
      seen.add(raw)
      for (const dirty of ['123', '嵌,套', '[object object]']) {
        if (raw === dirty) problems.push(`${label} ${name} 的 retired 把脏值强转成了族名：${JSON.stringify(raw)}`)
      }
    }
  }
  return problems
}

await check('1 retired 脏数据 fuzz：当前名/同义重复/超长/非字符串/嵌套数组读回不崩，归一到干净集合', () => {
  const dir = newDir('retired-dirty')
  const file = familiesFile(dir)
  const problems = []

  // 读回不崩：各种坏形态都要返回数组（坏 JSON/错层/错类型/坏条目）。
  const variants = [
    '{ not json',
    JSON.stringify([]),
    JSON.stringify({ families: 'nope' }),
    JSON.stringify({ families: { a: 1 } }),
    JSON.stringify({ families: [null, 1, 'x', [], { id: 'bad', name: '坏 id' }] }),
    JSON.stringify({ families: [{ id: 'fm_aaaa1111', name: '单族', retired: '不是数组' }] }),
  ]
  for (let index = 0; index < variants.length; index += 1) {
    fs.writeFileSync(file, variants[index], 'utf8')
    const out = attempt(() => readFamilyRegistry(dir))
    if (!out.ok) problems.push(`坏形态 #${index} readFamilyRegistry 抛错：${out.error}`)
    else if (!Array.isArray(out.value)) problems.push(`坏形态 #${index} 返回的不是数组：${JSON.stringify(out.value)}`)
  }

  // 主夹具：retired 里混入当前名/同义重复/超长/非字符串/嵌套数组/隐形字符。
  const overlong200 = '超长'.repeat(100)
  const overlong300 = 'x'.repeat(300)
  const dirty = {
    families: [
      {
        id: 'fm_dirt0001',
        name: '当前族',
        aliases: ['fm_dirt0002', 'fm_dirt0002', 42, null, ['fm_dirt0003']],
        retired: [
          '当前族', '当前族',
          '旧 名', '旧名',
          123, null,
          ['嵌', '套'],
          { a: 1 },
          overlong200,
          '好名',
          '旧\u200b名',
        ],
      },
      { id: 'fm_dirt0002', name: '另族', retired: [overlong300, '另族'] },
      { id: 'fm_dirt0003', name: 'abc', retired: ['好名'] },
      { id: 'fm_dirt0004', name: '末族' },
    ],
  }
  fs.writeFileSync(file, JSON.stringify(dirty), 'utf8')
  const loaded = attempt(() => readFamilyRegistry(dir))
  assert.equal(loaded.ok, true, `脏 retired 夹具让 readFamilyRegistry 抛错：${loaded.error}`)
  assert.ok(Array.isArray(loaded.value), `readFamilyRegistry 应返回数组，实际 ${typeof loaded.value}`)

  problems.push(...retiredProblems(loaded.value, '脏夹具'))

  // 写回再读：归一化必须稳定（第二次写/读不再变化），且不落 .tmp。
  const written = attempt(() => writeFamilyRegistry(dir, loaded.value))
  if (!written.ok) problems.push(`writeFamilyRegistry 写回脏夹具抛错：${written.error}`)
  else {
    const again = attempt(() => readFamilyRegistry(dir))
    if (!again.ok) problems.push(`写回后再读抛错：${again.error}`)
    else problems.push(...retiredProblems(again.value, '写回后'))
  }
  const leaked = leftovers(dir).filter((rel) => rel.includes('.tmp') || rel.includes('.bak'))
  if (leaked.length > 0) problems.push(`families.json 写回后残留临时文件：${JSON.stringify(leaked)}`)

  assert.deepEqual(
    problems,
    [],
    `families.json 的 retired 脏数据未被归一到干净集合（前 8 条）：${problems.slice(0, 8).join('；')}`,
  )
})

/* ================================================================== */
/* 2. 改名链 fuzz                                                      */
/* ================================================================== */

const FAMILY_A = '写断言'
const FAMILY_B = '写断言甲'
const FAMILY_C = '写断言乙'

function renameChain(dir, call) {
  for (const [from, to] of [[FAMILY_A, FAMILY_B], [FAMILY_B, FAMILY_C], [FAMILY_C, FAMILY_A]]) {
    const out = call('engram_family', { action: 'rename', family: from, newName: to })
    assert.equal(out.ok, true, `改名链 ${from}→${to} 抛错：${out.error}`)
    assert.notEqual(out.value.skipped, true, `改名链 ${from}→${to} 被跳过：${JSON.stringify(out.value)}`)
  }
}

function registryNames(dir) {
  return readFamilyRegistry(dir).map((entry) => entry.name)
}

function directionEntriesOf(dir) {
  return readTagOverrides(dir).filter((item) => item.facet === 'direction')
}

await check('2a 改名链 A→B→C→A 反复两轮：行/方向/对象链都跟到当前族，registry 无幽灵族、retired 干净且不增长', () => {
  const dir = newDir('rename-cycle')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '改名链铺底', action: '按契约写断言并跑绿 改名链铺底', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `改名链铺底抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `改名链铺底被拒：${JSON.stringify(seed.value)}`)
  const labeled = call('engram_type', { action: 'label', id: seed.value.id, labels: '契约断言', facet: 'direction', family: FAMILY_A })
  assert.equal(labeled.ok, true, `改名链方向登记抛错：${labeled.error}`)
  const object = call('engram_object', { action: 'create', object: '改名链对象', chain: [{ family: FAMILY_A, direction: '契约断言' }] })
  assert.equal(object.ok, true, `改名链对象创建抛错：${object.error}`)

  // 反复两轮 A→B→C→A。
  renameChain(dir, call)
  renameChain(dir, call)

  const problems = []
  const rows = rowsOf(dir)
  if (rows.length !== 1) problems.push(`改名链后行数应为 1，实际 ${rows.length}`)
  for (const row of rows) {
    if (row.family !== FAMILY_A) problems.push(`行 ${row.id} 的族不是 ${FAMILY_A}：${JSON.stringify(row.family)}`)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      const dirFamily = directionFamilyOf(tag)
      if (dirFamily !== null && dirFamily !== '' && normalizeFamilyName(dirFamily) !== FAMILY_A) {
        problems.push(`行 ${row.id} 有跨族方向：${JSON.stringify({ tag, dirFamily, family: row.family })}`)
      }
    }
  }
  const entries = directionEntriesOf(dir)
  if (entries.length !== 1) problems.push(`改名链后方向应恰好 1 条，实际 ${entries.length}：${JSON.stringify(entries)}`)
  for (const item of entries) {
    if (normalizeFamilyName(item.family) !== FAMILY_A) problems.push(`方向 ${item.name} 归属漂移：${JSON.stringify(item.family)}`)
  }

  const registry = readFamilyRegistry(dir)
  const names = registry.map((entry) => entry.name)
  if (names.length !== 1 || names[0] !== FAMILY_A) problems.push(`registry 应只剩当前族 ${FAMILY_A}，实际 ${JSON.stringify(names)}`)
  for (const oldName of [FAMILY_B, FAMILY_C]) {
    if (names.includes(oldName)) problems.push(`registry 出现幽灵族 ${oldName}：${JSON.stringify(names)}`)
  }
  const entry = registry[0]
  if (entry !== undefined) {
    const retired = Array.isArray(entry.retired) ? entry.retired : []
    if (retired.length !== 2) problems.push(`retired 应稳定为 2 个旧名（${FAMILY_B}/${FAMILY_C}），实际 ${JSON.stringify(retired)}`)
    for (const oldName of [FAMILY_B, FAMILY_C]) {
      if (!retired.includes(oldName)) problems.push(`retired 缺旧名 ${oldName}：${JSON.stringify(retired)}`)
    }
    if (retired.includes(FAMILY_A)) problems.push(`retired 含当前名 ${FAMILY_A}：${JSON.stringify(retired)}`)
    if (new Set(retired).size !== retired.length) problems.push(`retired 重复：${JSON.stringify(retired)}`)
    if ([...retired].length > 2) problems.push(`retired 随重复改名增长：${JSON.stringify(retired)}`)
  }
  problems.push(...retiredProblems(registry, '改名链'))

  const created = readCreatedFamilies(dir)
  if (created.length !== 1 || created[0] !== FAMILY_A) problems.push(`空族登记表应只剩 ${FAMILY_A}，实际 ${JSON.stringify(created)}`)

  const listed = call('engram_family', { action: 'list' })
  if (!listed.ok) problems.push(`engram_family list 抛错：${listed.error}`)
  else {
    const listedNames = (listed.value.families || []).map((item) => item.family)
    if (listedNames.length !== 1 || listedNames[0] !== FAMILY_A) problems.push(`list 应只列 ${FAMILY_A}，实际 ${JSON.stringify(listedNames)}`)
  }

  const shown = call('engram_object', { action: 'show', object: '改名链对象' })
  if (!shown.ok) problems.push(`对象读回抛错：${shown.error}`)
  else {
    const step = shown.value.chains[0].steps[0]
    if (step.family !== FAMILY_A) problems.push(`对象步族名未解析到当前族：${JSON.stringify(step)}`)
    if (step.direction !== '契约断言') problems.push(`对象步方向漂移：${JSON.stringify(step)}`)
  }

  // 旧名再来一条：只能归到当前族，不能复活旧族。
  for (const oldName of [FAMILY_B, FAMILY_C]) {
    const out = call('engram_record', { intent: `旧名 ${oldName} 复用`, action: `按契约写断言并跑绿 旧名复用 ${oldName}`, outcome: 'success', family: oldName })
    if (!out.ok) problems.push(`旧名 ${oldName} 记录抛错：${out.error}`)
    else if (out.value.skipped === true) problems.push(`旧名 ${oldName} 记录被拒：${JSON.stringify(out.value)}`)
    if (rowsOf(dir).some((row) => row.family === oldName)) problems.push(`旧名 ${oldName} 在行里复活`)
  }
  const namesAfter = registryNames(dir)
  if (namesAfter.length !== 1 || namesAfter[0] !== FAMILY_A) problems.push(`旧名记录后 registry 漂移：${JSON.stringify(namesAfter)}`)

  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`改名链后残留临时文件/锁：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `改名链 A→B→C→A 后状态不干净：${problems.join('；')}`)
})

await check('2b 旧名不得通过 engram_family create 复活：不得出现第二条 0 行旧名族', () => {
  const dir = newDir('ghost-create')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '幽灵 create 铺底', action: '按契约写断言并跑绿 幽灵create', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `幽灵 create 铺底抛错：${seed.error}`)
  renameChain(dir, call)

  const before = registryNames(dir)
  assert.deepEqual(before, [FAMILY_A], `铺底改名链后 registry 应只剩 ${FAMILY_A}，实际 ${JSON.stringify(before)}`)

  const out = call('engram_family', { action: 'create', family: FAMILY_B })
  const problems = []
  if (out.ok && out.value && out.value.skipped !== true) {
    const names = registryNames(dir)
    if (names.includes(FAMILY_B)) {
      problems.push(`engram_family create 旧名 ${FAMILY_B} 后 registry 多出同名新族（幽灵族）：${JSON.stringify(names)}`)
    }
    const listed = call('engram_family', { action: 'list' })
    if (listed.ok) {
      const ghosts = (listed.value.families || []).filter((item) => item.family === FAMILY_B)
      if (ghosts.length > 0 && ghosts.every((item) => item.count === 0)) {
        problems.push(`engram_family list 出现 0 行旧名幽灵族：${JSON.stringify(ghosts)}`)
      }
    }
  }
  // 无论拒绝还是归一到当前族，都不允许旧名重新成为独立族。
  const namesAfter = registryNames(dir)
  if (namesAfter.filter((name) => name === FAMILY_B).length > 0) {
    problems.push(`旧名 ${FAMILY_B} 在 registry 里复活：${JSON.stringify(namesAfter)}`)
  }
  assert.deepEqual(problems, [], `旧名通过 create 复活成幽灵族：${problems.join('；')}`)
})

await check('2c 旧名不得通过 engram_family rename 复活：不得留下 0 行新族且当前族还在', () => {
  const dir = newDir('ghost-rename')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '幽灵 rename 铺底', action: '按契约写断言并跑绿 幽灵rename', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `幽灵 rename 铺底抛错：${seed.error}`)
  renameChain(dir, call)

  const target = '写断言丁'
  const out = call('engram_family', { action: 'rename', family: FAMILY_B, newName: target })
  const problems = []
  const names = registryNames(dir)
  const rows = rowsOf(dir)
  const currentStillHasRows = rows.some((row) => row.family === FAMILY_A)
  const targetExists = names.includes(target)
  if (out.ok && out.value && out.value.skipped !== true) {
    if (targetExists && currentStillHasRows) {
      problems.push(`用旧名 ${FAMILY_B} rename 到 ${target} 后同时留下当前族 ${FAMILY_A} 与 0 行目标族（幽灵族）：${JSON.stringify(names)}`)
    }
    if (targetExists && !rows.some((row) => row.family === target)) {
      problems.push(`rename 旧名产生了 0 行族 ${target}：行族 ${JSON.stringify(rows.map((row) => row.family))}`)
    }
    if (names.includes(FAMILY_A) && rows.every((row) => row.family !== FAMILY_A)) {
      problems.push(`rename 旧名后当前族名下没有行，族名与行分叉：${JSON.stringify(names)}`)
    }
  }
  assert.deepEqual(problems, [], `旧名通过 rename 复活成幽灵族：${problems.join('；')}`)
})

/* ================================================================== */
/* 3. flat 写并发（真子进程）                                          */
/* ================================================================== */

const CHILD_SOURCE = `
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const results = []
let core = null
let tools = null
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

for (const op of plan.ops || []) {
  try {
    if (op.kind === 'barrier') {
      const deadline = Date.now() + (op.timeoutMs || 15000)
      while (Date.now() < deadline) {
        if (fs.existsSync(op.path)) break
        sleep(5)
      }
      results.push({ ok: fs.existsSync(op.path), value: null })
    } else if (op.kind === 'tool') {
      if (core === null) core = await import(pathToFileURL(plan.core).href)
      if (tools === null) tools = core.buildTools((definition) => definition, { dataDir: plan.dataDir, usageLog: false, autoBind: false })
      const tool = tools.find((item) => item.name === op.name)
      if (tool === undefined) throw new Error('no tool ' + op.name)
      results.push({ ok: true, value: tool.execute(op.args || {}) })
    } else {
      throw new Error('unknown op ' + String(op.kind))
    }
  } catch (error) {
    results.push({ ok: false, error: String((error && error.message) || error) })
  }
}
fs.writeFileSync(plan.out, JSON.stringify({ results }, null, 2), 'utf8')
`

const probeRoot = mkTemp('engram-038-r7-probe-')
const childScript = path.join(probeRoot, 'child.mjs')
fs.writeFileSync(childScript, CHILD_SOURCE, 'utf8')
let probeSeq = 0

function spawnPlan(dataDir, ops, tag) {
  probeSeq += 1
  const id = `${tag}-${probeSeq}`
  const planFile = path.join(probeRoot, `plan-${id}.json`)
  const outFile = path.join(probeRoot, `out-${id}.json`)
  fs.writeFileSync(planFile, JSON.stringify({ core: CORE_FILE, dataDir, ops, out: outFile }), 'utf8')
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [childScript, planFile], { cwd: probeRoot, stdio: 'ignore' })
    const timer = setTimeout(() => { try { child.kill('SIGKILL') } catch { /* ignore */ } }, 120000)
    child.on('error', (error) => {
      clearTimeout(timer)
      resolve({ status: -1, results: null, error: String((error && error.message) || error) })
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      let results = null
      try { results = JSON.parse(fs.readFileSync(outFile, 'utf8')).results } catch { results = null }
      resolve({ status: code, results })
    })
  })
}

function childFailure(result, label) {
  if (result.status !== 0) return `${label} 子进程退出码 ${result.status}（status 应为 0）`
  if (!Array.isArray(result.results)) return `${label} 子进程没有产出结果文件`
  return ''
}

const LOCK_ERROR_RE = /正被另一个进程写入|另一个进程|锁|超时|busy|EBUSY|EPERM|EACCES/ui

function shardFilesOf(dir) {
  let names = []
  try { names = fs.readdirSync(path.join(dir, LIBRARY_DIR)).sort() } catch { names = [] }
  return names.filter((name) => name.toLowerCase().endsWith('.jsonl'))
}

function readShard(file) {
  const text = fs.readFileSync(file, 'utf8')
  const rows = text.split('\n').filter((line) => line !== '').map((line) => JSON.parse(line))
  return { text, rows }
}

await check('3 两子进程并发 record 同族不同 typeId + rename：readStore 可读、行不丢、manifest 每文件一桶', async () => {
  const dir = newDir('conc-flat')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '并发 flat 铺底', action: '按契约写断言并跑绿 并发铺底', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `并发铺底抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `并发铺底被拒：${JSON.stringify(seed.value)}`)
  const typeA = call('engram_type', { action: 'create', name: '类型甲' })
  const typeB = call('engram_type', { action: 'create', name: '类型乙' })
  assert.equal(typeA.ok && typeB.ok, true, `并发用例建类型失败：${typeA.error || typeB.error}`)

  const barrier = path.join(probeRoot, 'conc-flat.go')
  const renameArgs = { action: 'rename', family: FAMILY_A, newName: '写断言新' }
  const planA = [
    { kind: 'barrier', path: barrier },
    { kind: 'tool', name: 'engram_record', args: { intent: '并发记录甲', action: '按契约写断言并跑绿 并发记录甲', outcome: 'success', family: FAMILY_A, typeName: '类型甲' } },
    { kind: 'tool', name: 'engram_family', args: renameArgs },
  ]
  const planB = [
    { kind: 'barrier', path: barrier },
    { kind: 'tool', name: 'engram_record', args: { intent: '并发记录乙', action: '按契约写断言并跑绿 并发记录乙', outcome: 'success', family: FAMILY_A, typeName: '类型乙' } },
    { kind: 'tool', name: 'engram_family', args: renameArgs },
  ]
  const runA = spawnPlan(dir, planA, 'conc-flat-a')
  const runB = spawnPlan(dir, planB, 'conc-flat-b')
  await new Promise((resolve) => setTimeout(resolve, 200))
  fs.writeFileSync(barrier, 'go')
  const [a, b] = await Promise.all([runA, runB])

  const problems = []
  const childRecordIds = []
  for (const [label, run] of [['A', a], ['B', b]]) {
    const problem = childFailure(run, `并发 flat 子进程 ${label}`)
    if (problem !== '') { problems.push(problem); continue }
    const record = run.results[1]
    const rename = run.results[2]
    if (record === undefined) problems.push(`子进程 ${label} 没有 record 结果`)
    else if (record.ok !== true || record.value === undefined) problems.push(`子进程 ${label} record 失败：${JSON.stringify(record).slice(0, 300)}`)
    else if (record.value.skipped === true) problems.push(`子进程 ${label} record 被拒：${JSON.stringify(record.value)}`)
    else childRecordIds.push(String(record.value.id || ''))
    if (rename === undefined) problems.push(`子进程 ${label} 没有 rename 结果`)
    else if (rename.ok !== true && !LOCK_ERROR_RE.test(String(rename.error || ''))) {
      problems.push(`子进程 ${label} rename 抛出非竞争错误：${rename.error}`)
    }
  }

  // readStore 必须可读（不抛错），行不丢（seed + 两个子进程各 1 条）。
  const readBack = attempt(() => readStore(dir))
  if (!readBack.ok) problems.push(`并发写后 readStore 抛错：${readBack.error}`)
  const rows = readBack.ok ? readBack.value.experiences : []
  if (readBack.ok && rows.length !== 3) {
    problems.push(`并发写后行数应为 3（seed + 2），实际 ${rows.length}：${JSON.stringify(rows.map((row) => ({ id: row.id, family: row.family })))}`)
  }
  const ids = new Set(rows.map((row) => String(row.id)))
  if (!ids.has(String(seed.value.id))) problems.push(`并发写后铺底行丢失：${seed.value.id}`)
  for (const id of childRecordIds) {
    if (!ids.has(id)) problems.push(`并发写后子进程记录丢失：${id}`)
  }
  for (const row of rows) {
    if (row.family !== '写断言新') problems.push(`行 ${row.id} 的族不是 写断言新：${JSON.stringify(row.family)}`)
  }

  // manifest：flat、每文件恰好一桶、count 与磁盘行数一致、根 _index 与磁盘一致。
  let manifest = null
  try { manifest = readManifestFile(dir) } catch (error) { problems.push(`并发写后 manifest 读不出：${error && error.message ? error.message : error}`) }
  if (manifest !== null) {
    if (manifest.layout !== FLAT_LAYOUT) problems.push(`manifest.layout=${JSON.stringify(manifest.layout)}，期望 ${FLAT_LAYOUT}`)
    const buckets = Array.isArray(manifest.buckets) ? manifest.buckets : []
    const files = shardFilesOf(dir)
    const bucketNames = buckets.map((bucket) => path.basename(String(bucket && bucket.file || '')))
    if (new Set(bucketNames).size !== bucketNames.length) problems.push(`manifest 同一文件登记多桶：${JSON.stringify(bucketNames)}`)
    for (const name of files) {
      const matched = buckets.filter((bucket) => path.basename(String(bucket && bucket.file || '')) === name)
      if (matched.length !== 1) problems.push(`分片 ${name} 在 manifest 里登记 ${matched.length} 次（应恰好 1 桶）`)
    }
    for (const bucket of buckets) {
      const name = path.basename(String(bucket && bucket.file || ''))
      if (!files.includes(name)) problems.push(`manifest 登记的 ${name} 在磁盘上不存在`)
    }
    let declared = 0
    for (const bucket of buckets) {
      const name = path.basename(String(bucket && bucket.file || ''))
      declared += Number(bucket && bucket.count) || 0
      const shard = attempt(() => readShard(path.join(dir, LIBRARY_DIR, name)))
      if (!shard.ok) { problems.push(`分片 ${name} 读不出：${shard.error}`); continue }
      if (shard.value.rows.length !== Number(bucket && bucket.count)) {
        problems.push(`分片 ${name} 实际 ${shard.value.rows.length} 行，manifest 登记 ${JSON.stringify(bucket && bucket.count)}`)
      }
    }
    if (declared !== rows.length) problems.push(`manifest 声明 ${declared} 行，readStore 读到 ${rows.length} 行`)

    const rootIndex = readJsonStrict(path.join(dir, LIBRARY_DIR, '_index.json'))
    if (!rootIndex.ok) problems.push(`根 _index.json 不是合法 JSON：${rootIndex.error}`)
    else {
      const indexFiles = (Array.isArray(rootIndex.value.families) ? rootIndex.value.families : []).map((item) => path.basename(String(item && item.file || '')))
      if (new Set(indexFiles).size !== indexFiles.length) problems.push(`根 _index 同一文件登记多次：${JSON.stringify(indexFiles)}`)
      for (const name of files) {
        if (indexFiles.filter((item) => item === name).length !== 1) problems.push(`根 _index 对 ${name} 的登记不是恰好 1 次`)
      }
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`并发写后残留临时文件/锁：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `并发 flat 写后状态不一致：${problems.join('；')}`)
})

/* ================================================================== */
/* 4. 回执体量 fuzz                                                     */
/* ================================================================== */

const BIG = 100000
const HAN_BIG = '写'.repeat(BIG)
const EMOJI_BIG = '😀'.repeat(BIG / 2)

await check('4a 10 万字符 family/oldName/newName/names 打到 record/object/family：回执 <2KB、不劈 emoji、不崩', () => {
  const dir = newDir('receipt-fuzz')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '回执 fuzz 铺底', action: '按契约写断言并跑绿 回执铺底', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `回执 fuzz 铺底抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `回执 fuzz 铺底被拒：${JSON.stringify(seed.value)}`)

  const cases = [
    ['record family=100k HAN', 'reject', () => call('engram_record', { intent: '大族名', action: '按契约写断言并跑绿 大族名', outcome: 'success', family: HAN_BIG })],
    ['record family=100k EMOJI', 'reject', () => call('engram_record', { intent: '大族名2', action: '按契约写断言并跑绿 大族名2', outcome: 'success', family: EMOJI_BIG })],
    ['object chain family=100k HAN', 'reject', () => call('engram_object', { action: 'create', object: '大族对象甲', chain: [{ family: HAN_BIG }] })],
    ['object chain family=100k EMOJI', 'reject', () => call('engram_object', { action: 'create', object: '大族对象乙', chain: [{ family: EMOJI_BIG }] })],
    ['family rename oldName=100k HAN', 'either', () => call('engram_family', { action: 'rename', family: HAN_BIG, newName: '超长旧名族甲' })],
    ['family rename oldName=100k EMOJI', 'either', () => call('engram_family', { action: 'rename', family: EMOJI_BIG, newName: '超长旧名族乙' })],
    ['family rename newName=100k HAN', 'reject', () => call('engram_family', { action: 'rename', family: FAMILY_A, newName: HAN_BIG })],
    ['family rename newName=100k EMOJI', 'reject', () => call('engram_family', { action: 'rename', family: FAMILY_A, newName: EMOJI_BIG })],
    ['family merge names=8x100k HAN', 'either', () => call('engram_family', { action: 'merge', names: Array.from({ length: 8 }, (_, index) => `${HAN_BIG}${index}`), newName: '超长来源族甲' })],
    ['family merge names=8x100k EMOJI + newName=100k', 'reject', () => call('engram_family', { action: 'merge', names: Array.from({ length: 8 }, (_, index) => `${EMOJI_BIG}${index}`), newName: HAN_BIG })],
    ['family assign family=100k HAN', 'reject', () => call('engram_family', { action: 'assign', ids: [seed.value.id], family: HAN_BIG })],
    ['family assign family=100k EMOJI', 'reject', () => call('engram_family', { action: 'assign', ids: [seed.value.id], family: EMOJI_BIG })],
  ]

  const problems = []
  for (const [label, expectation, fn] of cases) {
    const out = fn()
    inspectReceipt(label, out, problems)
    if (expectation === 'reject' && !isRejected(out)) {
      problems.push(`${label} 应明确拒收，实际整条成功：${JSON.stringify(out.value).slice(0, 200)}`)
    }
    if (expectation === 'accept' && isRejected(out)) {
      problems.push(`${label} 应降级/截断后完成，实际被拒：${rejectionMessage(out).slice(0, 200)}`)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`回执 fuzz 残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `10 万字符字段使回执超限/劈 emoji/崩溃：${problems.join('；')}`)
})

await check('4b 10 万字符 droppedDirections 打到 engram_family assign：回执 <2KB、不劈 emoji、不静默丢标签', () => {
  const dir = newDir('receipt-dropped')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: 'droppedDirections 铺底', action: '按契约写断言并跑绿 方向铺底', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `droppedDirections 铺底抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `droppedDirections 铺底被拒：${JSON.stringify(seed.value)}`)

  const HUGE_DIRECTION = `x${'😀'.repeat(BIG / 2 - 1)}`
  const saved = attempt(() => saveTagOverride(dir, { name: HUGE_DIRECTION, facet: 'direction', family: FAMILY_A }))
  assert.equal(saved.ok, true, `登记超长方向失败：${saved.error}`)

  // 直接把超长方向挂到行上（正常 engram_record 会按 12 字上限拒标签，这里是回执 fuzz 的对抗夹具）。
  const store = readStore(dir)
  const row = store.experiences.find((item) => item.id === seed.value.id)
  assert.ok(row, '铺底行读不回来')
  row.context = [HUGE_DIRECTION]
  writeStore(dir, store)

  const out = call('engram_family', { action: 'assign', ids: [seed.value.id], family: '跑测试' })
  const problems = []
  inspectReceipt('assign droppedDirections=100k', out, problems)
  if (!out.ok) problems.push(`assign 被超长方向整条炸掉：${out.error}`)
  else {
    const dropped = Array.isArray(out.value.droppedDirections) ? out.value.droppedDirections : []
    if (dropped.length !== 1) problems.push(`droppedDirections 应恰好 1 条，实际 ${JSON.stringify(dropped.map((item) => String(item).slice(0, 20)))}`)
    if (typeof out.value.directionWarning !== 'string' || out.value.directionWarning === '') problems.push('assign 摘方向未给 directionWarning（静默丢标签）')
  }
  const after = rowsOf(dir).find((item) => item.id === seed.value.id)
  if (after !== undefined && Array.isArray(after.context) && after.context.includes(HUGE_DIRECTION)) problems.push('assign 后超长方向仍挂在行上')
  assert.deepEqual(problems, [], `droppedDirections 超长回执不合格：${problems.join('；')}`)
})

/* ================================================================== */
/* 5. 方向迁移幂等 / retired 不增长                                     */
/* ================================================================== */

await check('5a rename A→B 两次、merge 后 rename、再反复改名：方向不重复不漂移、retired 稳定、旧族不复活', () => {
  const dir = newDir('idem-chain')
  const call = makeTools(dir)
  const rowA = call('engram_record', { intent: '迁移链铺底 A', action: '按契约写断言并跑绿 迁移链A', outcome: 'success', family: FAMILY_A })
  const rowB = call('engram_record', { intent: '迁移链铺底 B', action: '按契约写断言并跑绿 迁移链B', outcome: 'success', family: FAMILY_A })
  assert.equal(rowA.ok && rowB.ok, true, `迁移链铺底失败：${rowA.error || rowB.error}`)
  const labA = call('engram_type', { action: 'label', id: rowA.value.id, labels: '契约断言', facet: 'direction', family: FAMILY_A })
  const labB = call('engram_type', { action: 'label', id: rowB.value.id, labels: '回归断言', facet: 'direction', family: FAMILY_A })
  assert.equal(labA.ok && labB.ok, true, `迁移链方向登记失败：${labA.error || labB.error}`)
  const obj = call('engram_object', { action: 'create', object: '迁移链对象', chain: [{ family: FAMILY_A, direction: '契约断言' }] })
  assert.equal(obj.ok, true, `迁移链对象创建失败：${obj.error}`)

  const rename1 = call('engram_family', { action: 'rename', family: FAMILY_A, newName: FAMILY_B })
  assert.equal(rename1.ok, true, `第一次 rename 抛错：${rename1.error}`)
  assert.equal(rename1.value.target, FAMILY_B, `第一次 rename 目标不对：${JSON.stringify(rename1.value)}`)
  const rename2 = call('engram_family', { action: 'rename', family: FAMILY_A, newName: FAMILY_B })
  assert.equal(rename2.ok, true, `第二次 rename 抛错：${rename2.error}`)
  const merge = call('engram_family', { action: 'merge', names: [FAMILY_B], newName: '合并族' })
  assert.equal(merge.ok, true, `merge 抛错：${merge.error}`)
  const rename3 = call('engram_family', { action: 'rename', family: '合并族', newName: '最终族' })
  assert.equal(rename3.ok, true, `merge 后 rename 抛错：${rename3.error}`)

  const problems = []
  if (rename2.value.changed !== 0) problems.push(`第二次 rename 应为空操作（changed=0），实际 ${JSON.stringify(rename2.value)}`)

  const checkState = (label, expectedFamily, retiredLimit) => {
    const rows = rowsOf(dir)
    if (rows.length !== 2) problems.push(`${label} 行数应为 2，实际 ${rows.length}`)
    for (const row of rows) {
      if (row.family !== expectedFamily) problems.push(`${label} 行 ${row.id} 的族不是 ${expectedFamily}：${JSON.stringify(row.family)}`)
      for (const tag of Array.isArray(row.context) ? row.context : []) {
        const dirFamily = directionFamilyOf(tag)
        if (dirFamily !== null && dirFamily !== '' && normalizeFamilyName(dirFamily) !== normalizeFamilyName(expectedFamily)) {
          problems.push(`${label} 行 ${row.id} 有跨族方向：${JSON.stringify({ tag, dirFamily, family: row.family })}`)
        }
      }
    }
    const entries = directionEntriesOf(dir)
    if (entries.length !== 2) problems.push(`${label} 方向应恰好 2 条，实际 ${entries.length}：${JSON.stringify(entries)}`)
    const dirNames = entries.map((item) => String(item.name))
    if (new Set(dirNames).size !== dirNames.length) problems.push(`${label} 方向重复：${JSON.stringify(dirNames)}`)
    for (const item of entries) {
      if (normalizeFamilyName(item.family) !== normalizeFamilyName(expectedFamily)) problems.push(`${label} 方向 ${item.name} 归属漂移：${JSON.stringify(item.family)}`)
    }
    const registry = readFamilyRegistry(dir)
    const names = registry.map((entry) => entry.name)
    if (names.length !== 1 || names[0] !== expectedFamily) problems.push(`${label} registry 应只剩 ${expectedFamily}，实际 ${JSON.stringify(names)}`)
    const entry = registry[0]
    if (entry !== undefined) {
      const retired = Array.isArray(entry.retired) ? entry.retired : []
      if (retired.length > retiredLimit) problems.push(`${label} retired 长度 ${retired.length} 超过 ${retiredLimit}：${JSON.stringify(retired)}`)
      if (retired.includes(expectedFamily)) problems.push(`${label} retired 含当前名：${JSON.stringify(retired)}`)
      if (new Set(retired).size !== retired.length) problems.push(`${label} retired 重复：${JSON.stringify(retired)}`)
    }
    problems.push(...retiredProblems(registry, label))
    const created = readCreatedFamilies(dir)
    if (created.length !== 1 || created[0] !== expectedFamily) problems.push(`${label} 空族登记表应只剩 ${expectedFamily}，实际 ${JSON.stringify(created)}`)
    const listed = call('engram_family', { action: 'list' })
    if (!listed.ok) problems.push(`${label} engram_family list 抛错：${listed.error}`)
    else {
      const listedNames = (listed.value.families || []).map((item) => item.family)
      if (listedNames.length !== 1 || listedNames[0] !== expectedFamily) problems.push(`${label} list 应只列 ${expectedFamily}，实际 ${JSON.stringify(listedNames)}`)
    }
  }

  checkState('merge 后 rename', '最终族', 3)

  // 反复改名：retired 只轮换不增长（最多 4 个互不相同的旧名）。
  let current = '最终族'
  let firstRetiredLength = null
  for (let index = 0; index < 6; index += 1) {
    const next = index % 2 === 0 ? '最终族甲' : '最终族'
    const out = call('engram_family', { action: 'rename', family: current, newName: next })
    if (!out.ok) problems.push(`第 ${index + 1} 次反复改名抛错：${out.error}`)
    current = next
    checkState(`反复改名第 ${index + 1} 次`, current, 4)
    const entry = readFamilyRegistry(dir)[0]
    const length = entry && Array.isArray(entry.retired) ? entry.retired.length : 0
    if (firstRetiredLength === null) firstRetiredLength = length
    else if (length !== firstRetiredLength) problems.push(`反复改名后 retired 长度从 ${firstRetiredLength} 漂到 ${length}（应稳定）`)
  }

  // 旧名不复活：行里不得出现任何历史旧名。
  const rows = rowsOf(dir)
  for (const oldName of [FAMILY_A, FAMILY_B, '合并族', '最终族', '最终族甲']) {
    if (rows.some((row) => row.family === oldName && oldName !== current)) problems.push(`旧族 ${oldName} 在行里复活（当前族 ${current}）`)
  }
  const shown = call('engram_object', { action: 'show', object: '迁移链对象' })
  if (!shown.ok) problems.push(`对象读回失败：${shown.error}`)
  else {
    const step = shown.value.chains[0].steps[0]
    if (step.family !== current) problems.push(`对象步族名未解析到当前族 ${current}：${JSON.stringify(step)}`)
    if (step.direction !== '契约断言') problems.push(`对象步方向被漂移：${JSON.stringify(step)}`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`迁移链后残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `merge/rename 迁移不幂等或方向漂移：${problems.join('；')}`)
})

await check('5b retired 不无限增长：10 万字符旧名/来源名不得原样写进 retired（families.json 有界）', () => {
  const dir = newDir('retired-growth')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: 'retired 增长铺底', action: '按契约写断言并跑绿 retired', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `retired 增长铺底抛错：${seed.error}`)

  const problems = []
  // 拒收（ok:false / skipped）也是合格的修复路径：只要不把超长串原样写进 retired/撑大文件。
  const rename = call('engram_family', { action: 'rename', family: HAN_BIG, newName: '超长旧名族' })
  const merge = call('engram_family', { action: 'merge', names: Array.from({ length: 8 }, (_, index) => `${HAN_BIG}${index}`), newName: '超长来源族' })

  const registry = attempt(() => readFamilyRegistry(dir))
  if (!registry.ok) problems.push(`超长旧名后 readFamilyRegistry 抛错：${registry.error}`)
  else {
    problems.push(...retiredProblems(registry.value, '超长旧名'))
    for (const entry of registry.value) {
      for (const item of Array.isArray(entry.retired) ? entry.retired : []) {
        if ([...String(item)].length > FAMILY_NAME_MAX_CHARS) {
          problems.push(`retired 保留了超过 ${FAMILY_NAME_MAX_CHARS} 码点的旧名（${[...String(item)].length} 码点）：${JSON.stringify(String(item).slice(0, 24))}…`)
        }
      }
    }
  }
  const file = familiesFile(dir)
  let size = 0
  try { size = fs.statSync(file).size } catch { size = 0 }
  if (size >= 8192) problems.push(`families.json 被超长旧名撑到 ${size} 字节（要求 <8192；超长旧名应拒收或截断/丢弃）`)
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`retired 增长用例残留临时文件：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `超长旧名/来源名让 retired 无限增长：${problems.slice(0, 8).join('；')}`)
})

/* ================================================================== */
/* 6. 不可见字符矩阵                                                    */
/* ================================================================== */

/** 六入口：family create/rename/assign、object create、record、type label。 */
function sixEntryPoints(call, id, candidate, tagIndex) {
  return [
    ['engram_family create', () => call('engram_family', { action: 'create', family: candidate })],
    ['engram_family rename', () => call('engram_family', { action: 'rename', family: FAMILY_A, newName: candidate })],
    ['engram_family assign', () => call('engram_family', { action: 'assign', ids: [id], family: candidate })],
    ['engram_object create', () => call('engram_object', { action: 'create', object: `隐形对象${tagIndex}`, chain: [{ family: candidate }] })],
    ['engram_record', () => call('engram_record', { intent: `隐形记录${tagIndex}`, action: `按宿主契约写断言并跑绿 隐形${tagIndex}`, outcome: 'success', family: candidate })],
    ['engram_type label', () => call('engram_type', { action: 'label', id, labels: `隐形方向${tagIndex}`, facet: 'direction', family: candidate })],
  ]
}

await check('6a 不可见字符矩阵（Cf/Default_Ignorable/M 各 8 + U+2800）x 六入口：一致拒、现场不落隐形族名', () => {
  const samples = [
    ...sampleCodepoints(/\p{Cf}/u, 8).map((item) => ({ ...item, cls: 'Cf' })),
    ...sampleCodepoints(/\p{Default_Ignorable_Code_Point}/u, 8).map((item) => ({ ...item, cls: 'Default_Ignorable' })),
    ...sampleCodepoints(/\p{M}/u, 8).map((item) => ({ ...item, cls: 'M' })),
    { cp: 0x2800, ch: '\u2800', cls: 'U+2800' },
  ]
  assert.equal(samples.length, 25, `不可见样本应为 25 个（Cf/DI/M 各 8 + U+2800），实际 ${samples.length}`)

  // 抽样自检：拼在「写断言」后仍必须是隐形的（否则样本不能代表隐形同名族）。
  const sampleProblems = []
  for (const item of samples) {
    const candidate = `${FAMILY_A}${item.ch}`
    if (!FAMILY_INVISIBLE_RE.test(candidate) && !/\p{M}/u.test(candidate)) {
      sampleProblems.push(`U+${item.cp.toString(16).toUpperCase()}（${item.cls}）拼进族名后已不可见地查不到`)
    }
  }
  assert.deepEqual(sampleProblems, [], `不可见码点抽样夹具不成立：${sampleProblems.join('；')}`)

  const dir = newDir('invisible-matrix')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '隐形矩阵铺底', action: '按契约写断言并跑绿 隐形铺底', outcome: 'success', family: FAMILY_A })
  assert.equal(seed.ok, true, `隐形矩阵铺底抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `隐形矩阵铺底被拒：${JSON.stringify(seed.value)}`)

  const problems = []
  let rejectedCount = 0
  for (let index = 0; index < samples.length; index += 1) {
    const { cp, ch, cls } = samples[index]
    const candidate = `${FAMILY_A}${ch}`
    const entries = sixEntryPoints(call, seed.value.id, candidate, index)
    for (const [entryName, fn] of entries) {
      const out = fn()
      if (!isRejected(out)) {
        problems.push(`${entryName} 接受了 U+${cp.toString(16).toUpperCase()}（${cls}）：${JSON.stringify(out.value).slice(0, 200)}`)
        continue
      }
      rejectedCount += 1
      if (!/空|不可见|组合/u.test(rejectionMessage(out))) {
        problems.push(`${entryName} 对 U+${cp.toString(16).toUpperCase()}（${cls}）的拒收文案不点名「空/不可见/组合」：${JSON.stringify(rejectionMessage(out).slice(0, 200))}`)
      }
    }
  }
  if (rejectedCount !== samples.length * 6) problems.push(`六入口拒收次数 ${rejectedCount}，应为 ${samples.length * 6}`)

  const spellings = [
    ...rowsOf(dir).map((row) => row.family),
    ...readTagOverrides(dir).filter((item) => item.facet === 'direction').map((item) => item.family),
    ...readFamilyRegistry(dir).map((entry) => entry.name),
    ...readCreatedFamilies(dir),
  ]
  for (const name of spellings) {
    if (/[\p{Cf}\p{Default_Ignorable_Code_Point}\p{M}\u2800]/u.test(String(name))) {
      problems.push(`现场落了隐形族名：${JSON.stringify(String(name).slice(0, 40))}`)
    }
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`隐形矩阵残留：${JSON.stringify(leaked)}`)
  assert.deepEqual(problems, [], `不可见族名从某个入口漏进库或文案未归一（前 8 条）：${problems.slice(0, 8).join('；')}`)
})

await check('6b 合法拉丁组合 e+U+0301 / A+U+030A / n+U+0303：六入口放行且落盘为合成后的规范名', () => {
  const candidates = ['cafe\u0301', 'A\u030A', 'n\u0303']
  const problems = []
  const noMarks = (name) => !/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/u.test(String(name))
  const norms = candidates.map((candidate) => normalizeFamilyName(candidate))
  if (norms[0] !== 'café') problems.push(`夹具 e+U+0301 归一后应为 café，实际 ${JSON.stringify(norms[0])}`)
  if (norms[1] !== 'å') problems.push(`夹具 A+U+030A 归一后应为 å，实际 ${JSON.stringify(norms[1])}`)
  if (norms[2] !== 'ñ') problems.push(`夹具 n+U+0303 归一后应为 ñ，实际 ${JSON.stringify(norms[2])}`)

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    const norm = norms[index]

    // family create
    {
      const dir = newDir(`legal-create-${index}`)
      const call = makeTools(dir)
      const out = call('engram_family', { action: 'create', family: candidate })
      if (!out.ok) problems.push(`engram_family create 拒绝了合法组合 ${JSON.stringify(candidate)}：${out.error}`)
      else if (out.value.family !== norm) problems.push(`engram_family create 返回 ${JSON.stringify(out.value.family)}，期望 ${JSON.stringify(norm)}`)
    }
    // family rename
    {
      const dir = newDir(`legal-rename-${index}`)
      const call = makeTools(dir)
      const seed = call('engram_record', { intent: '合法改名铺底', action: '按契约写断言并跑绿 合法改名', outcome: 'success', family: FAMILY_A })
      if (!seed.ok || seed.value.skipped === true) problems.push(`合法改名铺底失败：${seed.error || JSON.stringify(seed.value)}`)
      const out = call('engram_family', { action: 'rename', family: FAMILY_A, newName: candidate })
      if (!out.ok) problems.push(`engram_family rename 拒绝了合法组合 ${JSON.stringify(candidate)}：${out.error}`)
      else if (out.value.target !== norm) problems.push(`engram_family rename target=${JSON.stringify(out.value.target)}，期望 ${JSON.stringify(norm)}`)
      const row = rowsOf(dir).find((item) => item.id === seed.value.id)
      if (row && row.family !== norm) problems.push(`rename 后行族 ${JSON.stringify(row.family)}，期望 ${JSON.stringify(norm)}`)
      if (row && !noMarks(row.family)) problems.push(`rename 落盘族名仍带组合标记：${JSON.stringify(row.family)}`)
    }
    // family assign
    {
      const dir = newDir(`legal-assign-${index}`)
      const call = makeTools(dir)
      const seed = call('engram_record', { intent: '合法指派铺底', action: '按契约写断言并跑绿 合法指派', outcome: 'success', family: FAMILY_A })
      if (!seed.ok || seed.value.skipped === true) problems.push(`合法指派铺底失败：${seed.error || JSON.stringify(seed.value)}`)
      const out = call('engram_family', { action: 'assign', ids: [seed.value.id], family: candidate })
      if (!out.ok) problems.push(`engram_family assign 拒绝了合法组合 ${JSON.stringify(candidate)}：${out.error}`)
      const row = rowsOf(dir).find((item) => item.id === seed.value.id)
      if (!row) problems.push('合法 assign 后行丢了')
      else if (row.family !== norm) problems.push(`assign 后行族 ${JSON.stringify(row.family)}，期望 ${JSON.stringify(norm)}`)
      else if (!noMarks(row.family)) problems.push(`assign 落盘族名仍带组合标记：${JSON.stringify(row.family)}`)
    }
    // object create
    {
      const dir = newDir(`legal-object-${index}`)
      const call = makeTools(dir)
      const out = call('engram_object', { action: 'create', object: `合法组合对象${index}`, chain: [{ family: candidate }] })
      if (!out.ok) problems.push(`engram_object create 拒绝了合法组合 ${JSON.stringify(candidate)}：${out.error}`)
      else {
        const shown = call('engram_object', { action: 'show', object: `合法组合对象${index}` })
        const stepFamily = shown.ok ? shown.value.chains?.[0]?.steps?.[0]?.family : undefined
        if (stepFamily !== norm) problems.push(`object 步族名 ${JSON.stringify(stepFamily)}，期望 ${JSON.stringify(norm)}`)
        else if (!noMarks(stepFamily)) problems.push(`object 落盘族名仍带组合标记：${JSON.stringify(stepFamily)}`)
      }
    }
    // record
    {
      const dir = newDir(`legal-record-${index}`)
      const call = makeTools(dir)
      const out = call('engram_record', { intent: '合法组合记录', action: '按契约写断言并跑绿 合法记录', outcome: 'success', family: candidate })
      if (!out.ok) problems.push(`engram_record 抛错拒绝了合法组合 ${JSON.stringify(candidate)}：${out.error}`)
      else if (out.value.skipped === true) problems.push(`engram_record 把合法组合当非法族拒了：${JSON.stringify(out.value)}`)
      else {
        const row = rowsOf(dir).find((item) => item.id === out.value.id)
        if (!row) problems.push('合法组合 record 后行丢了')
        else if (row.family !== norm) problems.push(`record 落盘族名 ${JSON.stringify(row.family)}，期望 ${JSON.stringify(norm)}`)
        else if (!noMarks(row.family)) problems.push(`record 落盘族名仍带组合标记：${JSON.stringify(row.family)}`)
      }
    }
    // type label（方向归属族）
    {
      const dir = newDir(`legal-label-${index}`)
      const call = makeTools(dir)
      const seed = call('engram_record', { intent: '合法方向铺底', action: '按契约写断言并跑绿 合法方向', outcome: 'success', family: candidate })
      if (!seed.ok || seed.value.skipped === true) problems.push(`合法 label 铺底失败：${seed.error || JSON.stringify(seed.value)}`)
      const out = call('engram_type', { action: 'label', id: seed.value.id, labels: '合法方向', facet: 'direction', family: candidate })
      if (!out.ok) problems.push(`engram_type label 拒绝了合法组合 ${JSON.stringify(candidate)}：${out.error}`)
      else {
        resetTagOverridesForTests()
        ensureTagOverrides(dir)
        const dirFamily = directionFamilyOf('合法方向')
        if (dirFamily === null) problems.push('合法组合 direction 未登记进词表')
        else if (normalizeFamilyName(dirFamily) !== norm) problems.push(`方向归属族 ${JSON.stringify(dirFamily)}，期望 ${JSON.stringify(norm)}`)
        else if (!noMarks(dirFamily)) problems.push(`方向落盘族名仍带组合标记：${JSON.stringify(dirFamily)}`)
      }
    }
  }
  assert.deepEqual(problems, [], `合法拉丁组合被误拒/落盘非规范：${problems.slice(0, 8).join('；')}`)
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响判定 */ }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failures.length > 0) {
  console.log('失败用例：')
  for (const failure of failures) console.log(`  - ${failure.name}`)
}
process.exit(failed === 0 ? 0 : 1)
