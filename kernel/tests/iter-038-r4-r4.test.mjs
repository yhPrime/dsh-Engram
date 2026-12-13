/**
 * 0.38 第 4 轮 · R4 代码健壮性对抗（专打第 3 轮修复面）
 *
 * 对抗清单（第 4 轮新角度）：
 *  1. 族名归一：saveTagOverride 存 'npm test' → '跑测试'；directionsOfFamily /
 *     validateDirectionForFamily / assign / rename 对同一方向的别名、内部多空格、
 *     大小写写法给出一致判定；跨族仍拒。
 *  2. 冷启动：spawn 真新进程连续执行 [engram_record 带方向, engram_object 带方向,
 *     engram_type label 多标签, engram_family rename] 混合计划，词表加载状态不影响判定。
 *  3. 原子性：engram_type label 一次给 [已登记方向, 跨族方向, 新词] → 整批拒且词表/行/
 *     文件零变化；一次给 [新词A, 新词B] 且 B 非法 → A 也不落。
 *  4. 截断：10 万字符族名/方向/标签/intent/note 打到 record/object/label/rename，
 *     全部有界（回执 <2KB）、不崩、不劈 emoji。
 *  5. 不可见字符：纯零宽 / 混合可见 / 组合附着符的族名在各入口都拒或归一，
 *     不落看不见的族名。
 *  6. 并发：同 dataDir 并发/交错 record + rename + assign，最终数据自洽
 *     （无跨族方向、无幽灵族）。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（mkdtempSync），绝不碰真实库
 *    C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - 断言的是任务书要求的**期望行为**（拒收/降级/现场干净），实现修好后用例转绿。
 *
 * Run: node kernel/tests/iter-038-r4-r4.test.mjs
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { buildTools, clearStoreReadCache, ensureDefaultTypes, readStore, writeStore } from '../core.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
import { readCreatedFamilies, validateFamilyName } from '../family-tools.js'
import {
  directionFamilyOf,
  directionsOfFamily,
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
  resetTagOverridesForTests,
  saveTagOverride,
  validateDirectionForFamily,
} from '../tag-registry.js'
import { normalizeFamilyName } from '../family-name.js'

const RUN = 'node kernel/tests/iter-038-r4-r4.test.mjs'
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

/** 每个用例一个已初始化（family-flat）的临时库；词表索引先回内建词，避免串味。 */
function newDir(tag) {
  resetTagOverridesForTests()
  const dir = mkTemp(`engram-038-r4-${tag}-`)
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

function rowsOf(dir) {
  clearStoreReadCache(dir)
  return readStore(dir).experiences
}
function rowOf(dir, id) {
  return rowsOf(dir).find((row) => row.id === id)
}
function objectsOf(dir) {
  return readObjects(dir)
}
function overridesOf(dir) {
  return readTagOverrides(dir)
}
function familyKeyOf(row) {
  return normalizeFamilyName(row && row.family) || '未分族'
}

/** 重新从磁盘加载词表（模拟「本进程还没加载 / 刚打开」）。 */
function reloadWordlist(dir) {
  resetTagOverridesForTests()
  ensureTagOverrides(dir)
}

/** 行上的方向标签必须归属该行的族（调用前先 reloadWordlist）。 */
function crossFamilyDirections(row) {
  const family = familyKeyOf(row)
  const bad = []
  for (const tag of Array.isArray(row && row.context) ? row.context : []) {
    if (facetOf(tag) !== 'direction') continue
    const dirFamily = normalizeFamilyName(directionFamilyOf(tag) || '')
    if (dirFamily !== '' && dirFamily !== family) bad.push({ tag, dirFamily, family })
  }
  return bad
}

const DIRTY_RE = /[\p{Cf}\p{M}]/u
/** 族名里出现的不可见/组合附着码点（Cf = 零宽/格式符，M = 组合符）。 */
function dirtyCodepoints(name) {
  return [...String(name === undefined || name === null ? '' : name)]
    .filter((ch) => DIRTY_RE.test(ch))
    .map((ch) => ch.codePointAt(0).toString(16))
}
/** 族名「干净」：非空、有可见字母/数字、且没有 Cf/M 码点。 */
function isCleanFamilyName(name) {
  const text = String(name === undefined || name === null ? '' : name)
  return text.trim() !== '' && /[\p{L}\p{N}]/u.test(text) && dirtyCodepoints(text).length === 0
}

function walkedFiles(dir) {
  const out = []
  const walk = (current, rel) => {
    let names = []
    try { names = fs.readdirSync(current).sort() } catch { return }
    for (const name of names) {
      const abs = path.join(current, name)
      const next = rel === '' ? name : `${rel}/${name}`
      let stat = null
      try { stat = fs.statSync(abs) } catch { continue }
      if (stat.isDirectory()) walk(abs, next)
      else out.push(next)
    }
  }
  walk(dir, '')
  return out
}

/** 目录内容指纹：路径 + 内容 sha1，用来断言「拒收后现场零变化」。 */
function fingerprint(dir) {
  const hash = crypto.createHash('sha1')
  for (const rel of walkedFiles(dir)) {
    hash.update(rel)
    hash.update('\u0000')
    hash.update(fs.readFileSync(path.join(dir, rel)))
    hash.update('\u0000')
  }
  return hash.digest('hex')
}

/** 残留的临时文件 / 锁目录（写盘必须原子收尾）。 */
function leftovers(dir) {
  return walkedFiles(dir).filter((rel) => {
    const name = path.basename(rel)
    return name.endsWith('.tmp') || name.includes('.tmp') || name.endsWith('.lock')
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

/** 收集值里所有字符串（回执/报错的真实文本，不用 JSON 转义后的串）。 */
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

/* ================================================================== */
/* 真新进程（冷启动 / 并发）                                           */
/* ================================================================== */

// 子进程只写 plan.out（临时目录，不碰真实库）；父进程用文件交换结果。
const CHILD_SOURCE = `
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const core = await import(pathToFileURL(plan.core).href)
const tools = core.buildTools((definition) => definition, { dataDir: plan.dataDir, usageLog: false, autoBind: false })
const results = []
for (const [name, args] of plan.calls || []) {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) { results.push({ ok: false, error: 'no tool ' + name }); continue }
  try { results.push({ ok: true, result: tool.execute(args) }) }
  catch (error) { results.push({ ok: false, error: String((error && error.message) || error) }) }
}
fs.writeFileSync(plan.out, JSON.stringify({ results }, null, 2), 'utf8')
`

let probeSeq = 0
/** 启动一个真新 node 进程执行 calls；返回 Promise<{status, results}>。 */
function spawnPlan(dataDir, calls, tag) {
  probeSeq += 1
  const probe = mkTemp('engram-038-r4-probe-')
  const script = path.join(probe, 'child.mjs')
  fs.writeFileSync(script, CHILD_SOURCE, 'utf8')
  const planFile = path.join(probe, `plan-${tag}-${probeSeq}.json`)
  const outFile = path.join(probe, `out-${tag}-${probeSeq}.json`)
  fs.writeFileSync(planFile, JSON.stringify({ core: CORE_FILE, dataDir, calls, out: outFile }), 'utf8')
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, planFile], { cwd: probe, stdio: 'ignore' })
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
  const failedCall = result.results.findIndex((item) => !item.ok)
  if (failedCall >= 0) return `${label} 第 ${failedCall + 1} 个调用抛错：${result.results[failedCall].error}`
  return ''
}

/* ================================================================== */
/* 1. 族名/方向归一：四处一致 + 跨族仍拒                                 */
/* ================================================================== */

await check('1a 族名归一：saveTagOverride 存 npm test→跑测试；directionsOfFamily/validate/assign/rename 四处写法一致', () => {
  const dir = newDir('norm-family')
  const call = makeTools(dir)

  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: 'npm test' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `显式族名 npm test 必须归一后落库，不能 skipped：${JSON.stringify(seed.value)}`)
  assert.equal(rowOf(dir, seed.value.id).family, '跑测试', '显式族名 npm test 必须归一成 跑测试')
  const seedId = seed.value.id

  const labeled = call('engram_type', { action: 'label', id: seedId, labels: '契约断言', facet: 'direction', family: 'NPM  TEST' })
  assert.equal(labeled.ok, true, `按 npm 写法登记方向抛错：${labeled.error}`)
  // 直接调 saveTagOverride：family 参数必须同样归一。
  saveTagOverride(dir, { name: '风格断言', facet: 'direction', family: 'npm   test' })
  const raw = overridesOf(dir)
  assert.equal(raw.find((item) => item.name === '契约断言').family, '跑测试', `saveTagOverride 存的归属族应归一成 跑测试：${JSON.stringify(raw)}`)
  assert.equal(raw.find((item) => item.name === '风格断言').family, '跑测试', `saveTagOverride 存的归属族应归一成 跑测试：${JSON.stringify(raw)}`)

  reloadWordlist(dir)
  const variants = ['跑测试', 'npm test', 'NPM   TEST', '跑  测试']
  for (const variant of variants) {
    assert.deepEqual(
      [...directionsOfFamily(variant)].sort(),
      ['契约断言', '风格断言'].sort(),
      `directionsOfFamily(${JSON.stringify(variant)}) 应列出同族方向：${JSON.stringify(directionsOfFamily(variant))}`,
    )
    const checkDir = validateDirectionForFamily('契约断言', variant)
    assert.equal(checkDir.ok, true, `validateDirectionForFamily(契约断言, ${JSON.stringify(variant)}) 应通过：${JSON.stringify(checkDir)}`)
    assert.equal(checkDir.name, '契约断言', '通过时方向名应归一')
  }
  assert.equal(validateDirectionForFamily('契约断言', '写断言').ok, false, '跨族方向仍必须拒')

  const rec = call('engram_record', { intent: '别名族再记一条', action: '按宿主契约写断言并跑绿 二', outcome: 'success', family: 'NPM TEST', context: ['契约断言'] })
  assert.equal(rec.ok, true, `别名族记录抛错：${rec.error}`)
  assert.notEqual(rec.value.skipped, true, `别名族 + 本族方向应记录：${JSON.stringify(rec.value)}`)
  assert.equal(rowOf(dir, rec.value.id).family, '跑测试', '别名族写库时应落规范族名')

  const cross = call('engram_record', { intent: '跨族方向', action: '按宿主契约写断言并跑绿 三', outcome: 'success', family: '写  断言', context: ['契约断言'] })
  assert.equal(cross.ok, true, `跨族记录不应抛错：${cross.error}`)
  assert.equal(cross.value.skipped, true, `方向属于 跑测试，写  断言 必须拒：${JSON.stringify(cross.value)}`)

  const obj = call('engram_object', { action: 'create', object: '别名族对象', chain: [{ family: 'NPM TEST', direction: '契约断言' }] })
  assert.equal(obj.ok, true, `别名族 + 方向建对象抛错：${obj.error}`)
  const shown = call('engram_object', { action: 'show', object: '别名族对象' })
  assert.equal(shown.ok, true, `对象读回失败：${shown.error}`)
  assert.equal(shown.value.chains[0].steps[0].family, '跑测试', `对象步族名应归一成 跑测试：${JSON.stringify(shown.value.chains[0].steps[0])}`)

  // assign：目标族用别名/多空格写法，方向同族不能被误摘。
  const assigned = call('engram_family', { action: 'assign', ids: [seedId], family: 'NPM   TEST' })
  assert.equal(assigned.ok, true, `assign 用别名目标族抛错：${assigned.error}`)
  assert.equal(rowOf(dir, seedId).family, '跑测试', 'assign 目标族应归一')
  assert.ok((rowOf(dir, seedId).context || []).includes('契约断言'), `同族方向不应被 assign 摘掉：${JSON.stringify(rowOf(dir, seedId).context)}`)

  // rename：来源族用多空格/大小写写法，方向必须跟走。
  const renamed = call('engram_family', { action: 'rename', family: 'NPM  TEST', newName: '跑测试新' })
  assert.equal(renamed.ok, true, `rename（来源族写成 NPM  TEST）抛错：${renamed.error}`)
  assert.equal(renamed.value.target, '跑测试新', `rename 目标应为 跑测试新：${JSON.stringify(renamed.value)}`)
  reloadWordlist(dir)
  assert.equal(normalizeFamilyName(directionFamilyOf('契约断言') || ''), '跑测试新', `rename 后方向必须跟到新族；实际 ${directionFamilyOf('契约断言')}`)
  assert.deepEqual(directionsOfFamily('跑测试'), [], `rename 后旧族不得再持有方向：${JSON.stringify(directionsOfFamily('跑测试'))}`)
  assert.ok(directionsOfFamily('跑  测试新').includes('契约断言'), `directionsOfFamily 应接受新族的多空格写法：${JSON.stringify(directionsOfFamily('跑  测试新'))}`)
  assert.equal(validateDirectionForFamily('契约断言', '跑测试新').ok, true, '新族 + 方向应通过')
  assert.equal(validateDirectionForFamily('契约断言', '跑测试').ok, false, '旧族 + 方向仍必须拒')
  assert.equal(rowOf(dir, seedId).family, '跑测试新', 'rename 后行族应跟到新族')
  assert.deepEqual(leftovers(dir), [], `归一链路不得残留临时文件：${JSON.stringify(leftovers(dir))}`)
})

await check('1b 方向名别名/大小写/内部多空格：record/object/assign/rename 判定一致', () => {
  const dir = newDir('norm-direction')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const seedId = seed.value.id
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写 断言', aliases: ['contract assert'] })
  reloadWordlist(dir)
  assert.equal(facetOf('CONTRACT   ASSERT'), 'direction', '方向名别名/大小写/多空格应被词表认成同一方向')

  const rec = call('engram_record', { intent: '别名方向记录', action: '按宿主契约写断言并跑绿 别名', outcome: 'success', family: '写  断言', context: ['CONTRACT   ASSERT'] })
  assert.equal(rec.ok, true, `别名方向记录抛错：${rec.error}`)
  assert.notEqual(rec.value.skipped, true, `别名方向应可记录：${JSON.stringify(rec.value)}`)
  const recRow = rowOf(dir, rec.value.id)
  assert.ok((recRow.context || []).includes('契约断言'), `落库方向应归一成规范名：${JSON.stringify(recRow.context)}`)

  const obj = call('engram_object', { action: 'create', object: '别名方向对象', chain: [{ family: '写 断言', direction: ' contract   assert ' }] })
  assert.equal(obj.ok, true, `对象步用别名方向抛错：${obj.error}`)
  const shown = call('engram_object', { action: 'show', object: '别名方向对象' })
  assert.equal(shown.value.chains[0].steps[0].direction, '契约断言', `对象步方向应归一：${JSON.stringify(shown.value.chains[0].steps[0])}`)

  // 模拟旧数据里存的是别名原文，assign 的归属判断必须同样认。
  const store = readStore(dir)
  const dirty = store.experiences.find((row) => row.id === seedId)
  dirty.context = ['Contract  Assert']
  writeStore(dir, store)
  clearStoreReadCache(dir)
  reloadWordlist(dir)

  const same = call('engram_family', { action: 'assign', ids: [seedId], family: '写  断言' })
  assert.equal(same.ok, true, `assign（别名方向 + 同族）抛错：${same.error}`)
  assert.ok((rowOf(dir, seedId).context || []).includes('Contract  Assert'), `同族别名方向不应被 assign 摘掉：${JSON.stringify(rowOf(dir, seedId).context)}`)
  const foreign = call('engram_family', { action: 'assign', ids: [seedId], family: '跑测试' })
  assert.equal(foreign.ok, true, `assign（别名方向 + 跨族）抛错：${foreign.error}`)
  assert.deepEqual(rowOf(dir, seedId).context, [], `跨族别名方向必须被 assign 摘掉：${JSON.stringify(rowOf(dir, seedId).context)}`)

  const renamed = call('engram_family', { action: 'rename', family: '写 断言', newName: '写断言新' })
  assert.equal(renamed.ok, true, `rename（方向来自别名登记）抛错：${renamed.error}`)
  reloadWordlist(dir)
  assert.equal(normalizeFamilyName(directionFamilyOf('contract assert') || ''), '写断言新', `rename 后别名方向也应跟到新族；实际 ${directionFamilyOf('contract assert')}`)
  assert.equal(validateDirectionForFamily('CONTRACT ASSERT', '写  断言新').ok, true, '新族 + 别名方向应通过')
  assert.equal(validateDirectionForFamily('CONTRACT ASSERT', '写断言').ok, false, '旧族 + 别名方向必须拒')
})

/* ================================================================== */
/* 2. 冷启动：真新进程混合计划                                           */
/* ================================================================== */

await check('2a 冷启动混合计划：record/object/label/rename 词表加载状态不影响判定', async () => {
  const dir = newDir('cold-mixed')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '冷启动铺底', action: '按宿主契约写断言并跑绿 冷铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const seedId = seed.value.id
  const lab = call('engram_type', { action: 'label', id: seedId, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(lab.ok, true, `铺底方向登记抛错：${lab.error}`)

  const cold = await spawnPlan(dir, [
    ['engram_record', { intent: '冷启动记录带方向', action: '按宿主契约写断言并跑绿 冷一', outcome: 'success', family: '写断言', context: ['契约断言'] }],
    ['engram_object', { action: 'create', object: '冷启动混合对象', chain: [{ family: '写断言', direction: '契约断言' }] }],
    ['engram_type', { action: 'label', id: seedId, labels: ['契约断言', '回归断言', '探针先行'], facet: 'direction', family: '写 断言' }],
    ['engram_family', { action: 'rename', family: '写  断言', newName: '写断言新' }],
    ['engram_record', { intent: '改名后同进程继续', action: '按宿主契约写断言并跑绿 冷二', outcome: 'success', family: '写断言新', context: ['回归断言'] }],
    ['engram_record', { intent: '旧族名同进程', action: '按宿主契约写断言并跑绿 冷三', outcome: 'success', family: '写断言', context: ['契约断言'] }],
    ['engram_object', { action: 'create', object: '冷启动混合对象二', chain: [{ family: '写断言新', direction: '探针先行' }] }],
  ], 'mixed')

  const childProblem = childFailure(cold, '冷启动混合计划')
  assert.equal(childProblem, '', childProblem)
  const rs = cold.results.map((item) => item.result)
  assert.notEqual(rs[0].skipped, true, `冷启动记录带磁盘已登记方向应成功：${JSON.stringify(rs[0])}`)
  assert.equal(rs[1].action, 'create', `冷启动对象步方向应可解析：${JSON.stringify(rs[1])}`)
  for (const name of ['契约断言', '回归断言', '探针先行']) {
    assert.ok((rs[2].labels || []).includes(name), `冷启动 label 多标签应全部落库（缺 ${name}）：${JSON.stringify(rs[2])}`)
  }
  assert.equal(rs[3].target, '写断言新', `冷启动 rename 应成功：${JSON.stringify(rs[3])}`)
  assert.notEqual(rs[4].skipped, true, `rename 后同进程用新族 + 新方向应成功：${JSON.stringify(rs[4])}`)
  assert.equal(rs[5].skipped, true, `rename 后同进程用旧族 + 方向必须拒：${JSON.stringify(rs[5])}`)
  assert.equal(rs[6].action, 'create', `rename 后同进程对象步应解析到新族方向：${JSON.stringify(rs[6])}`)

  clearStoreReadCache(dir)
  reloadWordlist(dir)
  const rows = rowsOf(dir)
  const badRows = rows.filter((row) => row.family !== '写断言新')
  assert.deepEqual(badRows.map((row) => ({ id: row.id, family: row.family })), [], `冷启动 rename 后所有行族都应是 写断言新：${JSON.stringify(badRows.map((row) => ({ id: row.id, family: row.family })))}`)
  const badDirs = overridesOf(dir).filter((item) => item.facet === 'direction' && item.family !== '写断言新')
  assert.deepEqual(badDirs, [], `冷启动 rename 后所有方向归属都应迁到 写断言新：${JSON.stringify(badDirs)}`)
  for (const name of ['契约断言', '回归断言', '探针先行']) {
    assert.ok(directionsOfFamily('写断言新').includes(name), `新族下应看到方向 ${name}：${JSON.stringify(directionsOfFamily('写断言新'))}`)
  }
  const shown = call('engram_object', { action: 'show', object: '冷启动混合对象' })
  assert.equal(shown.ok, true, `冷启动对象读回失败：${shown.error}`)
  assert.equal(shown.value.chains[0].steps[0].family, '写断言新', `对象步族名应解析到新族：${JSON.stringify(shown.value.chains[0].steps[0])}`)

  // 第二个真新进程：磁盘态必须一致（新族可用、旧族拒）。
  const after = await spawnPlan(dir, [
    ['engram_record', { intent: '改名后冷启动新族', action: '按宿主契约写断言并跑绿 冷四', outcome: 'success', family: '写断言新', context: ['回归断言'] }],
    ['engram_record', { intent: '改名后冷启动旧族', action: '按宿主契约写断言并跑绿 冷五', outcome: 'success', family: '写断言', context: ['回归断言'] }],
  ], 'after')
  const afterProblem = childFailure(after, '冷启动改名后复核')
  assert.equal(afterProblem, '', afterProblem)
  assert.notEqual(after.results[0].result.skipped, true, `新进程里新族 + 迁移后的方向应成功：${JSON.stringify(after.results[0].result)}`)
  assert.equal(after.results[1].result.skipped, true, `新进程里旧族 + 方向必须拒：${JSON.stringify(after.results[1].result)}`)
})

/* ================================================================== */
/* 3. 原子性：engram_type label 批处理                                      */
/* ================================================================== */

function atomicFixture(tag) {
  const dir = newDir(tag)
  const call = makeTools(dir)
  const seedA = call('engram_record', { intent: '原子性铺底 A', action: '按宿主契约写断言并跑绿 原子A', outcome: 'success', family: '写断言' })
  const seedB = call('engram_record', { intent: '原子性铺底 B', action: '按宿主契约写断言并跑绿 原子B', outcome: 'success', family: '跑测试' })
  assert.equal(seedA.ok && seedB.ok, true, `原子性铺底失败：${seedA.error || seedB.error}`)
  assert.notEqual(seedA.value.skipped, true, `原子性铺底 A 被拒：${JSON.stringify(seedA.value)}`)
  assert.notEqual(seedB.value.skipped, true, `原子性铺底 B 被拒：${JSON.stringify(seedB.value)}`)
  const labA = call('engram_type', { action: 'label', id: seedA.value.id, labels: '本族方向', facet: 'direction', family: '写断言' })
  const labB = call('engram_type', { action: 'label', id: seedB.value.id, labels: '外族方向', facet: 'direction', family: '跑测试' })
  assert.equal(labA.ok && labB.ok, true, `原子性方向登记失败：${labA.error || labB.error}`)
  assert.deepEqual(rowOf(dir, seedA.value.id).context, ['本族方向'], '夹具行 A 的初始 context 应为 [本族方向]')
  return { dir, call, idA: seedA.value.id, idB: seedB.value.id }
}

await check('3a 混合批 [本族已登记方向, 跨族方向, 新词] → 整批拒，词表/行/文件零变化', () => {
  const { dir, call, idA } = atomicFixture('atomic-cross')
  const before = fingerprint(dir)
  const out = call('engram_type', { action: 'label', id: idA, labels: ['本族方向', '外族方向', '新词甲'], facet: 'action' })
  assert.equal(out.ok, false, `跨族方向混在批里必须整批拒，实际返回：${JSON.stringify(out.value)}`)
  assert.match(out.error, /方向|族/u, `拒收原因应说明方向/族：${out.error}`)
  assert.equal(fingerprint(dir), before, `整批拒收后磁盘文件必须零变化（词表/行/锁都不能半写）`)
  assert.equal(overridesOf(dir).some((item) => item.name === '新词甲'), false, `被拒批里的新词 新词甲 不得落词表：${JSON.stringify(overridesOf(dir))}`)
  assert.deepEqual(rowOf(dir, idA).context, ['本族方向'], `被拒批不得改行 context：${JSON.stringify(rowOf(dir, idA).context)}`)
  assert.deepEqual(leftovers(dir), [], `被拒批不得残留临时文件：${JSON.stringify(leftovers(dir))}`)
})

await check('3b [新词A, 非法B] → B 非法时 A 也不落（先全量校验再写盘）', () => {
  const { dir, call, idA } = atomicFixture('atomic-invalid')
  const before = fingerprint(dir)
  const out = call('engram_type', { action: 'label', id: idA, labels: ['新词乙', 'a/b'], facet: 'action' })
  assert.equal(out.ok, false, `含非法标签的批必须整批拒：${JSON.stringify(out.value)}`)
  assert.equal(fingerprint(dir), before, `B 非法时整批拒、零落盘；实际文件变了（A 可能已半写）`)
  assert.equal(overridesOf(dir).some((item) => item.name === '新词乙'), false, `B 非法时 A（新词乙）不得落词表：${JSON.stringify(overridesOf(dir))}`)
  assert.deepEqual(rowOf(dir, idA).context, ['本族方向'], `B 非法时行 context 不得变化：${JSON.stringify(rowOf(dir, idA).context)}`)
})

await check('3c 新词A 作为 direction 挂到错误族 → 拒收且 A 不落（行族校验先于写盘）', () => {
  const { dir, call, idA } = atomicFixture('atomic-dirfamily')
  const before = fingerprint(dir)
  const out = call('engram_type', { action: 'label', id: idA, labels: ['新词丙'], facet: 'direction', family: '跑测试' })
  assert.equal(out.ok, false, `方向归属族与经验行族不符时必须拒：${JSON.stringify(out.value)}`)
  assert.match(out.error, /不符|族/u, `拒收原因应说明族不符：${out.error}`)
  assert.equal(fingerprint(dir), before, `方向跨族被拒后磁盘文件必须零变化`)
  assert.equal(overridesOf(dir).some((item) => item.name === '新词丙'), false, `被拒的新方向 新词丙 不得落词表：${JSON.stringify(overridesOf(dir))}`)
})

await check('3d 正控：全法批 [新词丁, 新词戊] 一次落两个（避免上面的拒收是「永远拒」）', () => {
  const { dir, call, idA } = atomicFixture('atomic-ok')
  const before = fingerprint(dir)
  const out = call('engram_type', { action: 'label', id: idA, labels: ['新词丁', '新词戊'], facet: 'topic' })
  assert.equal(out.ok, true, `全法批应成功：${out.error}`)
  const names = overridesOf(dir).map((item) => item.name)
  assert.ok(names.includes('新词丁') && names.includes('新词戊'), `全法批两个新词都应落词表：${JSON.stringify(names)}`)
  const context = rowOf(dir, idA).context || []
  assert.ok(context.includes('新词丁') && context.includes('新词戊'), `全法批两个标签都该落到行上：${JSON.stringify(context)}`)
  assert.notEqual(fingerprint(dir), before, '成功批应实际写盘（正控）')
})

/* ================================================================== */
/* 4. 截断：10 万字符输入                                               */
/* ================================================================== */

const BIG = 100000
const HAN = '写'.repeat(BIG)
const EMOJI = '😀'.repeat(BIG / 2) // 10 万码元
const MIXED_EMOJI = `x${'😀'.repeat(BIG / 2)}`

await check('4a 单条 10 万字符族名/方向/标签/intent/note：record/object/label/rename 回执均 <2KB 且不劈 emoji', () => {
  const dir = newDir('trunc-single')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '截断铺底', action: '按宿主契约写断言并跑绿 截断', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const seedId = seed.value.id
  const direction = call('engram_type', { action: 'label', id: seedId, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(direction.ok, true, `截断夹具登记方向抛错：${direction.error}`)

  const cases = [
    ['record family=HAN', () => call('engram_record', { intent: '截断1', action: '按宿主契约写断言并跑绿 截断1', outcome: 'success', family: HAN })],
    ['record family=EMOJI', () => call('engram_record', { intent: '截断2', action: '按宿主契约写断言并跑绿 截断2', outcome: 'success', family: EMOJI })],
    ['record intent=HAN note=HAN', () => call('engram_record', { intent: HAN, action: '按宿主契约写断言并跑绿 截断3', outcome: 'success', family: '写断言', note: HAN })],
    ['record context=[HAN]', () => call('engram_record', { intent: '截断4', action: '按宿主契约写断言并跑绿 截断4', outcome: 'success', family: '写断言', context: [HAN] })],
    ['record context=[EMOJI]', () => call('engram_record', { intent: '截断5', action: '按宿主契约写断言并跑绿 截断5', outcome: 'success', family: '写断言', context: [EMOJI] })],
    ['record context=[MIXED_EMOJI]', () => call('engram_record', { intent: '截断6', action: '按宿主契约写断言并跑绿 截断6', outcome: 'success', family: '写断言', context: [MIXED_EMOJI] })],
    ['record labels=[HAN]', () => call('engram_record', { intent: '截断7', action: '按宿主契约写断言并跑绿 截断7', outcome: 'success', family: '写断言', labels: [HAN] })],
    ['object family=HAN', () => call('engram_object', { action: 'create', object: '大族对象', chain: [{ family: HAN }] })],
    ['object direction=HAN', () => call('engram_object', { action: 'create', object: '大方向对象', chain: [{ family: '写断言', direction: HAN }] })],
    ['object direction=EMOJI', () => call('engram_object', { action: 'create', object: '大方向对象2', chain: [{ family: '写断言', direction: EMOJI }] })],
    ['object note=HAN', () => call('engram_object', { action: 'create', object: '大note对象', chain: [{ family: '写断言', direction: '契约断言', note: HAN }], note: HAN })],
    ['label labels=HAN', () => call('engram_type', { action: 'label', id: seedId, labels: HAN, facet: 'direction', family: '写断言' })],
    ['label labels=[HAN]', () => call('engram_type', { action: 'label', id: seedId, labels: [HAN], facet: 'direction', family: '写断言' })],
    ['label labels=[MIXED_EMOJI]', () => call('engram_type', { action: 'label', id: seedId, labels: [MIXED_EMOJI], facet: 'action' })],
    ['label family=HAN', () => call('engram_type', { action: 'label', id: seedId, labels: '新方向X', facet: 'direction', family: HAN })],
    ['rename newName=HAN', () => call('engram_family', { action: 'rename', family: '写断言', newName: HAN })],
    ['rename newName=EMOJI', () => call('engram_family', { action: 'rename', family: '写断言', newName: EMOJI })],
    ['rename family=HAN', () => call('engram_family', { action: 'rename', family: HAN, newName: '写断言新' })],
    ['rename family=MIXED_EMOJI', () => call('engram_family', { action: 'rename', family: MIXED_EMOJI, newName: '写断言新' })],
    ['merge names=50xHAN', () => call('engram_family', { action: 'merge', names: Array.from({ length: 50 }, () => HAN), newName: '写断言新' })],
    ['merge names=50xMIXED_EMOJI', () => call('engram_family', { action: 'merge', names: Array.from({ length: 50 }, () => MIXED_EMOJI), newName: '写断言新' })],
    ['create family=HAN', () => call('engram_family', { action: 'create', family: HAN })],
    ['assign family=HAN', () => call('engram_family', { action: 'assign', ids: [seedId], family: HAN })],
  ]

  const problems = []
  for (const [label, fn] of cases) {
    const out = fn()
    const size = receiptSize(out)
    if (size >= 2048) problems.push(`${label} 回执 ${size} 字符（应 <2048）`)
    for (const text of receiptStrings(out)) {
      const index = loneSurrogateIndex(text)
      if (index >= 0) problems.push(`${label} 回执在第 ${index} 个码元处劈开代理对（emoji 被截半）`)
    }
  }
  assert.deepEqual(problems, [], `10 万字符输入有未截断/劈 emoji 的回执：${problems.join('；')}`)
})

await check('4b 截断：record 批量 8 个 10 万字符标签，回执也必须 <2KB', () => {
  const dir = newDir('trunc-batch')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '截断批量铺底', action: '按宿主契约写断言并跑绿 批量铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  const labels = Array.from({ length: 8 }, (_, index) => `${index}${'写'.repeat(BIG)}`)
  const out = call('engram_record', { intent: '截断批量', action: '按宿主契约写断言并跑绿 批量', outcome: 'success', family: '写断言', labels })
  const size = receiptSize(out)
  const badEmoji = receiptStrings(out).map(loneSurrogateIndex).find((index) => index >= 0)
  assert.equal(badEmoji, undefined, `批量标签回执劈开了代理对（位置 ${badEmoji}）`)
  assert.ok(size < 2048, `8 条 10 万字符标签把回执撑到 ${size} 字符（要求 <2048；rejectedTags 每条 200 + tagWarning 每条 60+原因，未见条数/总长上限）`)
})

await check('4c 截断：engram_object 用 10 万字符 object 名，错误回执也必须 <2KB（不得原样回显）', () => {
  const dir = newDir('trunc-object')
  const call = makeTools(dir)
  const out = call('engram_object', { action: 'append', object: HAN, chain: [{ family: '写断言', direction: '契约断言' }] })
  const size = receiptSize(out)
  assert.equal(out.ok, false, `不存在的对象应明确报错：${JSON.stringify(out.value)}`)
  assert.ok(size < 2048, `10 万字符 object 名被原样塞进报错：${size} 字符（要求 <2048）`)
})

/* ================================================================== */
/* 5. 不可见字符族名                                                    */
/* ================================================================== */

await check('5a 纯零宽/纯组合附着符族名：record/object/label/rename/assign/create 全拒', () => {
  const dir = newDir('invisible-pure')
  const call = makeTools(dir)
  const clean = call('engram_record', { intent: '纯净铺底', action: '按宿主契约写断言并跑绿 纯净', outcome: 'success', family: '写断言' })
  assert.equal(clean.ok, true, `铺底记录抛错：${clean.error}`)
  assert.notEqual(clean.value.skipped, true, `铺底记录被拒：${JSON.stringify(clean.value)}`)
  const cleanId = clean.value.id
  const problems = []

  const candidates = ['\u200b\u200b', '\u200d\u2060', '\u0301\u0301']
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    const rec = call('engram_record', { intent: `纯不可见族名 ${index}`, action: `按宿主契约写断言并跑绿 纯不可见${index}`, outcome: 'success', family: candidate })
    if (rec.ok && rec.value.skipped !== true) problems.push(`engram_record 接受了纯不可见族名 ${JSON.stringify(candidate)}`)
    const created = call('engram_family', { action: 'create', family: candidate })
    if (created.ok) problems.push(`engram_family create 接受了纯不可见族名 ${JSON.stringify(candidate)}`)
    const obj = call('engram_object', { action: 'create', object: `纯不可见对象${index}`, chain: [{ family: candidate }] })
    if (obj.ok) problems.push(`engram_object 接受了纯不可见族名 ${JSON.stringify(candidate)}`)
    const renamed = call('engram_family', { action: 'rename', family: '写断言', newName: candidate })
    if (renamed.ok) problems.push(`engram_family rename 接受了纯不可见目标族名 ${JSON.stringify(candidate)}`)
    const assigned = call('engram_family', { action: 'assign', ids: [cleanId], family: candidate })
    if (assigned.ok) problems.push(`engram_family assign 接受了纯不可见目标族名 ${JSON.stringify(candidate)}`)
    const lab = call('engram_type', { action: 'label', id: cleanId, labels: `纯不可见方向${index}`, facet: 'direction', family: candidate })
    if (lab.ok) problems.push(`engram_type label 接受了纯不可见归属族 ${JSON.stringify(candidate)}`)
    const direct = attempt(() => validateFamilyName(candidate))
    if (direct.ok) problems.push(`validateFamilyName 放过了纯不可见族名 ${JSON.stringify(candidate)}: ${JSON.stringify(direct.value)}`)
  }
  const names = [
    ...rowsOf(dir).map((row) => row.family),
    ...readCreatedFamilies(dir),
    ...readFamilyRegistry(dir).map((entry) => entry.name),
    ...overridesOf(dir).filter((item) => item.facet === 'direction').map((item) => item.family),
  ]
  for (const name of names) {
    if (String(name === undefined || name === null ? '' : name).trim() !== '' && /[\p{L}\p{N}]/u.test(String(name)) === false) {
      problems.push(`现场落了看不见的族名 ${JSON.stringify(name)}`)
    }
  }
  assert.deepEqual(problems, [], `纯零宽/组合族名未被全入口拒绝：${problems.join('；')}`)
})

await check('5b 混合可见/组合附着符族名：各入口必须拒收或归一（不落含 Cf/M 码点的族名）', () => {
  const dir = newDir('invisible-mixed')
  const call = makeTools(dir)
  const problems = []
  const candidates = ['写\u200b断言', '写\u202e断言', '写\u0301断言', '写\ufe0f断言']
  const cleanFamilies = ['写断言甲', '写断言乙', '写断言丙', '写断言丁']
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index]
    const cleanFamily = cleanFamilies[index]

    // 逻辑入口：validateFamilyName 必须拒收或归一
    const direct = attempt(() => validateFamilyName(candidate))
    if (direct.ok && !isCleanFamilyName(direct.value)) {
      problems.push(`validateFamilyName 原样接受含不可见码点的族名：${JSON.stringify(candidate)} -> ${JSON.stringify(direct.value)}（码点 ${dirtyCodepoints(direct.value).join(',')}）`)
    }

    const seed = call('engram_record', { intent: `混合不可见铺底 ${index}`, action: `按宿主契约写断言并跑绿 混合铺底${index}`, outcome: 'success', family: cleanFamily })
    if (!seed.ok || seed.value.skipped === true) {
      problems.push(`夹具 ${cleanFamily} 记录失败：${seed.error || JSON.stringify(seed.value)}`)
      continue
    }
    const seedId = seed.value.id

    // engram_record
    const rec = call('engram_record', { intent: `混合不可见记录 ${index}`, action: `按宿主契约写断言并跑绿 混合${index}`, outcome: 'success', family: candidate })
    if (rec.ok && rec.value.skipped !== true) {
      const row = rowOf(dir, rec.value.id)
      if (!isCleanFamilyName(row && row.family)) problems.push(`engram_record 落了带不可见码点的族名：${JSON.stringify(row && row.family)}（码点 ${dirtyCodepoints(row && row.family).join(',')}）`)
    }

    // engram_family create
    const created = call('engram_family', { action: 'create', family: candidate })
    if (created.ok) {
      if (!isCleanFamilyName(created.value.family)) problems.push(`engram_family create 回执落了带不可见码点的族名：${JSON.stringify(created.value.family)}`)
      const createdNames = readCreatedFamilies(dir)
      const dirtyCreated = createdNames.filter((name) => !isCleanFamilyName(name))
      if (dirtyCreated.length > 0) problems.push(`空族登记表落了带不可见码点的族名：${JSON.stringify(dirtyCreated)}`)
    }

    // engram_family rename
    const renamed = call('engram_family', { action: 'rename', family: cleanFamily, newName: candidate })
    if (renamed.ok) {
      if (!isCleanFamilyName(renamed.value.target)) problems.push(`engram_family rename 目标落了带不可见码点的族名：${JSON.stringify(renamed.value.target)}`)
      const row = rowOf(dir, seedId)
      if (!isCleanFamilyName(row && row.family)) problems.push(`engram_family rename 把行族改成带不可见码点的名字：${JSON.stringify(row && row.family)}`)
    }

    // engram_family assign
    const assigned = call('engram_family', { action: 'assign', ids: [seedId], family: candidate })
    if (assigned.ok) {
      const row = rowOf(dir, seedId)
      if (!isCleanFamilyName(row && row.family)) problems.push(`engram_family assign 把行族改成带不可见码点的名字：${JSON.stringify(row && row.family)}`)
    }

    // engram_object
    const obj = call('engram_object', { action: 'create', object: `混合不可见对象${index}`, chain: [{ family: candidate }] })
    if (obj.ok) {
      const dirtyRegistry = readFamilyRegistry(dir).filter((entry) => !isCleanFamilyName(entry.name))
      if (dirtyRegistry.length > 0) problems.push(`对象建族把带不可见码点的族名写进 families.json：${JSON.stringify(dirtyRegistry.map((entry) => entry.name))}`)
      const shown = call('engram_object', { action: 'show', object: `混合不可见对象${index}` })
      const stepFamilies = shown.ok ? shown.value.chains.flatMap((chain) => chain.steps.map((step) => step.family)) : []
      const dirtyStep = stepFamilies.filter((name) => !isCleanFamilyName(name))
      if (dirtyStep.length > 0) problems.push(`对象读视图落了带不可见码点的族名：${JSON.stringify(dirtyStep)}`)
    }

    // engram_type label（族已存在才测：来自上面某条路径落盘 / 行里已有）
    const known = rowsOf(dir).some((row) => normalizeFamilyName(row.family) === normalizeFamilyName(candidate))
      || readFamilyRegistry(dir).some((entry) => normalizeFamilyName(entry.name) === normalizeFamilyName(candidate))
      || readCreatedFamilies(dir).some((name) => normalizeFamilyName(name) === normalizeFamilyName(candidate))
    if (known) {
      const lab = call('engram_type', { action: 'label', id: seedId, labels: `混合方向${index}`, facet: 'direction', family: candidate })
      if (lab.ok) {
        const entry = overridesOf(dir).find((item) => item.name === `混合方向${index}`)
        if (entry && !isCleanFamilyName(entry.family)) problems.push(`engram_type label 把方向挂到带不可见码点的族名：${JSON.stringify(entry.family)}`)
      }
    }
  }

  const dirtyRows = rowsOf(dir).filter((row) => !isCleanFamilyName(row.family))
  if (dirtyRows.length > 0) problems.push(`库里有行族名含不可见码点：${JSON.stringify(dirtyRows.map((row) => ({ id: row.id, family: row.family })))}`)
  const dirtyOverrides = overridesOf(dir).filter((item) => item.facet === 'direction' && !isCleanFamilyName(item.family))
  if (dirtyOverrides.length > 0) problems.push(`词表里有方向挂到含不可见码点的族名：${JSON.stringify(dirtyOverrides.map((item) => ({ name: item.name, family: item.family })))}`)
  const dirtyRegistry = readFamilyRegistry(dir).filter((entry) => !isCleanFamilyName(entry.name))
  if (dirtyRegistry.length > 0) problems.push(`families.json 里有含不可见码点的族名：${JSON.stringify(dirtyRegistry.map((entry) => entry.name))}`)

  assert.deepEqual(problems.slice(0, 12), [], `混合可见/组合附着符族名没有被拒收或归一（共 ${problems.length} 处）：${problems.slice(0, 12).join('；')}`)
})

/* ================================================================== */
/* 6. 并发 / 交错                                                       */
/* ================================================================== */

await check('6a 交错：另一进程 rename 后，已加载词表的本进程继续写 → 判定不得被旧缓存带偏（无跨族方向/幽灵族）', async () => {
  const dir = newDir('stale-interleave')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '交错铺底', action: '按宿主契约写断言并跑绿 交错铺底', outcome: 'success', family: '写断言' })
  assert.equal(seed.ok, true, `铺底记录抛错：${seed.error}`)
  assert.notEqual(seed.value.skipped, true, `铺底记录被拒：${JSON.stringify(seed.value)}`)
  const seedId = seed.value.id
  const lab = call('engram_type', { action: 'label', id: seedId, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(lab.ok, true, `铺底方向登记抛错：${lab.error}`)
  // 本进程词表此时已加载（写路径 ensureTagOverrides 生效）。
  assert.equal(normalizeFamilyName(directionFamilyOf('契约断言') || ''), '写断言', `本进程初始归属应为 写断言；实际 ${directionFamilyOf('契约断言')}`)

  // 另一个进程在同一 dataDir 上 rename：磁盘上方向已迁到 写断言新。
  const child = await spawnPlan(dir, [['engram_family', { action: 'rename', family: '写断言', newName: '写断言新' }]], 'stale-rename')
  const childProblem = childFailure(child, '交错 rename')
  assert.equal(childProblem, '', childProblem)
  assert.equal(child.results[0].result.target, '写断言新', `子进程 rename 应成功：${JSON.stringify(child.results[0].result)}`)
  const diskOverrides = overridesOf(dir)
  assert.equal(diskOverrides.find((item) => item.name === '契约断言').family, '写断言新', `磁盘词表应已迁到 写断言新：${JSON.stringify(diskOverrides)}`)

  const problems = []
  // 磁盘上新族 + 该方向是合法的，本进程不能因为旧缓存拒掉。
  const newFamily = call('engram_record', { intent: '改名后新族继续用', action: '按宿主契约写断言并跑绿 交错新', outcome: 'success', family: '写断言新', context: ['契约断言'] })
  if (!newFamily.ok) problems.push(`新族 + 迁移后方向记录抛错：${newFamily.error}`)
  else if (newFamily.value.skipped === true) problems.push(`新族 + 迁移后方向被旧缓存拒掉：${JSON.stringify(newFamily.value)}`)
  // 磁盘上旧族 + 该方向已非法，本进程不能因为旧缓存放行。
  const oldFamily = call('engram_record', { intent: '改名后旧族继续用', action: '按宿主契约写断言并跑绿 交错旧', outcome: 'success', family: '写断言', context: ['契约断言'] })
  if (!oldFamily.ok) problems.push(`旧族 + 方向记录抛错（应以 skipped 拒，而不是异常）：${oldFamily.error}`)
  else if (oldFamily.value.skipped !== true) problems.push(`旧族 + 方向被旧缓存放行：${JSON.stringify(oldFamily.value)}`)
  // 对象写入口同样不能拿旧缓存判定。
  const obj = call('engram_object', { action: 'create', object: '交错对象', chain: [{ family: '写断言新', direction: '契约断言' }] })
  if (!obj.ok) problems.push(`对象步用新族 + 迁移后方向抛错：${obj.error}`)

  clearStoreReadCache(dir)
  reloadWordlist(dir)
  const rows = rowsOf(dir)
  const cross = []
  const ghosts = []
  for (const row of rows) {
    for (const bad of crossFamilyDirections(row)) cross.push({ id: row.id, family: row.family, ...bad })
    if (row.family === '写断言') ghosts.push({ id: row.id, family: row.family, context: row.context })
  }
  if (cross.length > 0) problems.push(`落库出现跨族方向：${JSON.stringify(cross)}`)
  if (ghosts.length > 0) problems.push(`rename 之后旧族 写断言 又被写回成幽灵族：${JSON.stringify(ghosts)}`)
  assert.deepEqual(problems, [], `已加载词表的进程与另一进程 rename 交错后判定被旧缓存带偏：${problems.join('；')}`)
})

await check('6b 并发：3 个真新进程同时 record/rename/assign，最终数据自洽（无跨族方向、无幽灵族）', async () => {
  const dir = newDir('concurrent')
  const call = makeTools(dir)
  const seedA = call('engram_record', { intent: '并发铺底 A', action: '按宿主契约写断言并跑绿 并发铺底A', outcome: 'success', family: '写断言' })
  const seedB = call('engram_record', { intent: '并发铺底 B', action: '按宿主契约写断言并跑绿 并发铺底B', outcome: 'success', family: '跑测试' })
  assert.equal(seedA.ok && seedB.ok, true, `并发铺底失败：${seedA.error || seedB.error}`)
  assert.notEqual(seedA.value.skipped, true, `并发铺底 A 被拒：${JSON.stringify(seedA.value)}`)
  assert.notEqual(seedB.value.skipped, true, `并发铺底 B 被拒：${JSON.stringify(seedB.value)}`)
  const idA = seedA.value.id
  const idB = seedB.value.id
  const labA = call('engram_type', { action: 'label', id: idA, labels: '契约断言', facet: 'direction', family: '写断言' })
  const labB = call('engram_type', { action: 'label', id: idB, labels: '回归断言', facet: 'direction', family: '跑测试' })
  assert.equal(labA.ok && labB.ok, true, `并发方向登记失败：${labA.error || labB.error}`)

  const runs = await Promise.all([
    spawnPlan(dir, [['engram_family', { action: 'rename', family: '写断言', newName: '写断言新' }]], 'c-rename'),
    spawnPlan(dir, [['engram_family', { action: 'assign', ids: [idB], family: '跑测试乙' }]], 'c-assign'),
    spawnPlan(dir, [
      ['engram_record', { intent: '并发新记录一', action: '按宿主契约写断言并跑绿 并发一', outcome: 'success', family: '写断言新' }],
      ['engram_record', { intent: '并发新记录二', action: '按宿主契约写断言并跑绿 并发二', outcome: 'success', family: '写断言' }],
    ], 'c-record'),
  ])
  const problems = []
  for (const [index, run] of runs.entries()) {
    const problem = childFailure(run, `并发子进程 ${index + 1}`)
    if (problem !== '') problems.push(problem)
  }

  // 收尾：把并发期间可能新写回的 写断言 行并回 写断言新（合法修复操作）。
  const tidy = call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新' })
  if (!tidy.ok) problems.push(`并发收尾 rename 抛错：${tidy.error}`)

  clearStoreReadCache(dir)
  reloadWordlist(dir)
  const rows = rowsOf(dir)
  if (rows.length !== 4) problems.push(`行数应为 4（A 种子 + B 种子 + 并发新记录一/二），实际 ${rows.length}：${JSON.stringify(rows.map((row) => ({ id: row.id, family: row.family })))}`)
  const ids = new Set(rows.map((row) => row.id))
  if (ids.size !== rows.length) problems.push(`出现重复行 id：${rows.length} 行只有 ${ids.size} 个唯一 id`)

  for (const row of rows) {
    if (!isCleanFamilyName(row.family)) problems.push(`行 ${row.id} 的族名不干净：${JSON.stringify(row.family)}`)
    const cross = crossFamilyDirections(row)
    if (cross.length > 0) problems.push(`行 ${row.id}（族=${row.family}）有跨族方向：${JSON.stringify(cross)}`)
    if (row.family === '写断言') problems.push(`并发收尾后仍留旧族 写断言（幽灵族）：${row.id}`)
    if (row.family === '跑测试') problems.push(`并发收尾后 B 种子仍留旧族 跑测试：${row.id}`)
  }
  const listed = call('engram_family', { action: 'list' })
  assert.equal(listed.ok, true, `并发后 engram_family list 抛错：${listed.error}`)
  const families = listed.value.families || []
  const names = families.map((item) => item.family)
  if (names.includes('写断言')) problems.push(`engram_family list 仍列旧族 写断言（幽灵族）：${JSON.stringify(families)}`)
  if (names.includes('跑测试')) problems.push(`engram_family list 仍列旧族 跑测试：${JSON.stringify(families)}`)
  const a2 = families.find((item) => item.family === '写断言新')
  const b3 = families.find((item) => item.family === '跑测试乙')
  if (!a2 || a2.count !== 3) problems.push(`写断言新 应有 3 条：${JSON.stringify(a2)}`)
  if (!b3 || b3.count !== 1) problems.push(`跑测试乙 应有 1 条：${JSON.stringify(b3)}`)
  const created = readCreatedFamilies(dir)
  for (const family of families) {
    if (family.count === 0 && family.family !== undefined && !created.includes(family.family)) {
      problems.push(`list 里有 0 条且未登记的空族（幽灵）：${JSON.stringify(family)}`)
    }
  }
  const registry = readFamilyRegistry(dir)
  if (registry.some((entry) => entry.name === '写断言' || entry.name === '跑测试')) {
    problems.push(`families.json 仍留旧族名：${JSON.stringify(registry.map((entry) => entry.name))}`)
  }
  const leaked = leftovers(dir)
  if (leaked.length > 0) problems.push(`并发写后残留临时文件/锁：${JSON.stringify(leaked)}`)

  assert.deepEqual(problems, [], `并发/交错后数据不自洽：${problems.join('；')}`)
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
