/**
 * 0.38 第3轮 B3 黑盒：复验第2轮 9 处修复，并换新角度找「第2轮修复没覆盖到的路径」。
 *
 * 复验范围（第2轮修复）：
 *   - engram_record 显式全空白族名 skipped / force 不放行违规族名 / 重记合并带外族方向的告警与落库；
 *   - engram_type label 全空白 family 报错 / 跨族方向拒后词表不留半写 / 超 8 个标签失败后新词不落；
 *   - engram_family rename 后方向归属迁移 / assign 后行里不留旧族方向；
 *   - engram_object 步 family/outcome 非字符串拒 / null 步报「每一步都要有族名」；
 *   - 冷启动（真新进程）时 磁盘已登记方向 在 engram_record / engram_object 也应认。
 *
 * 新角度（第3轮重点）：
 *   - 冷启动对 engram_type label 的覆盖（第2轮只给 record/object 加了 ensureTagOverrides）；
 *   - 族名别名（npm test ↔ 跑测试 / git push ↔ git 推送）在「方向归属」上的字符串比较；
 *   - engram_family merge 的归属迁移（第2轮只验了 rename/assign）；
 *   - 重记「改族/补族名」时旧方向被静默摘除是否有回执告警；
 *   - 方向摘除回执里误报「标签最多保留 8 个」；
 *   - 真新进程（spawn 子进程）模拟冷启动，而不是进程内 reset。
 *
 * 约束：只读代码；只写临时目录（mkdtemp），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。
 * 只用：buildTools 产出的工具接口 + 对外读盘
 *      （readStore / readObjects / readTagOverrides / readFamilyRegistry）。
 *
 * 运行：node kernel/tests/iter-038-r3-b3.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildTools, readStore } from '../core.js'
import { readTagOverrides } from '../tag-registry.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'

const RUN = 'node kernel/tests/iter-038-r3-b3.test.mjs'
const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const CORE_FILE = path.resolve(TESTS_DIR, '..', 'core.js')

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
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

// ---------- 夹具：每个用例一个临时库（唯一写入位置） ----------
const temps = []
function newDir(tag) {
  // 词表索引是进程级单例；工具写路径（record/object）会按 dataDir 重新加载，
  // 所以这里不必也不应 reset，只保证每个用例的标签名唯一、目录独立。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-038-r3-b3-${tag}-`))
  temps.push(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

const rowsOf = (dir) => readStore(dir).experiences
const rowOf = (dir, id) => rowsOf(dir).find((row) => row.id === id)
const tagEntryOf = (dir, name) => readTagOverrides(dir).find((item) => item.name === name)
const objectsOf = (dir) => readObjects(dir)

function errorOf(fn) {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}

// ---------- 真冷启动：spawn 一个全新 node 进程执行工具计划 ----------
// 子进程用文件交换计划/结果（避免依赖管道 stdio），只写当前临时库。
const CHILD_SOURCE = `
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const plan = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))
const core = await import(pathToFileURL(plan.core).href)
const tools = core.buildTools((definition) => definition, { dataDir: plan.dataDir, usageLog: false, autoBind: false })
function call(name, args = {}) {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) return { ok: false, error: 'no tool ' + name }
  try {
    return { ok: true, result: tool.execute(args) }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}
const results = (plan.calls || []).map(([name, args]) => call(name, args))
fs.writeFileSync(plan.out, JSON.stringify({ results }, null, 2), 'utf8')
`

function coldResults(dir, calls, tag) {
  const probeDir = path.join(dir, '.cold-probe')
  fs.mkdirSync(probeDir, { recursive: true })
  const script = path.join(probeDir, 'child.mjs')
  fs.writeFileSync(script, CHILD_SOURCE, 'utf8')
  const planFile = path.join(probeDir, `plan-${tag}.json`)
  const outFile = path.join(probeDir, `out-${tag}.json`)
  fs.writeFileSync(planFile, JSON.stringify({ core: CORE_FILE, dataDir: dir, calls, out: outFile }), 'utf8')
  const run = spawnSync(process.execPath, [script, planFile], { cwd: dir, stdio: 'ignore', timeout: 60000 })
  assert.equal(run.status, 0, `冷启动子进程异常退出（status=${run.status}）`)
  assert.ok(fs.existsSync(outFile), '冷启动子进程没有产出结果文件')
  return JSON.parse(fs.readFileSync(outFile, 'utf8')).results
}

/* ================================================================== */
/* A. engram_record：族名合法性 + force（复验 + 新角度）                  */
/* ================================================================== */

check('A1 engram_record 显式全空白族名（空格/Tab/全角空格）一律 skipped，force 也不放行，且不落行', () => {
  const dir = newDir('a1')
  const call = makeTools(dir)
  const before = rowsOf(dir).length
  const cases = [
    ['空格', '   ', false],
    ['Tab换行', '\t\n', true],
    ['全角空格', '\u3000', false],
  ]
  const problems = []
  for (const [label, family, force] of cases) {
    const out = call('engram_record', {
      intent: `空白族名${label}`,
      action: `按宿主契约写断言并跑绿空白${label}`,
      outcome: 'success',
      family,
      ...(force ? { force: true } : {}),
    })
    if (out.skipped !== true) problems.push(`${label}：显式空白族名应 skipped，实际 ${JSON.stringify(out)}`)
    else if (!/族名不能为空/u.test(String(out.reason))) problems.push(`${label}：reason 应说明族名不能为空，实际「${out.reason}」`)
  }
  if (rowsOf(dir).length !== before) problems.push(`被拒的记录不能落行：${before} -> ${rowsOf(dir).length}`)
  assert.deepEqual(problems, [], `全空白族名仍在静默放行/落行：${problems.join('；')}`)
})

check('A2 engram_record force + 版本号/超长/路径族名：skipped 族名不合法（force 不覆盖族名合法性）', () => {
  const dir = newDir('a2')
  const call = makeTools(dir)
  const cases = [
    ['版本号', 'v2.0', /版本号/u],
    ['超长', '一二三四五六七八九十十一十二', /最多 12 字/u],
    ['路径', 'a/b', /路径\/版本号/u],
  ]
  const problems = []
  for (const [label, family, pattern] of cases) {
    const out = call('engram_record', {
      intent: `force非法族名${label}`,
      action: `按宿主契约写断言并跑绿非法${label}`,
      outcome: 'success',
      family,
      force: true,
    })
    if (out.skipped !== true) problems.push(`${label}：应 skipped，实际 ${JSON.stringify(out)}`)
    else if (!/族名不合法/u.test(String(out.reason)) || !pattern.test(String(out.reason))) {
      problems.push(`${label}：reason 应带「族名不合法」与具体原因，实际「${out.reason}」`)
    }
  }
  assert.deepEqual(problems, [], problems.join('；'))
})

check('A3 engram_record force + 对象词/泛词/保留族名：skipped（回归）', () => {
  const dir = newDir('a3')
  const call = makeTools(dir)
  const cases = [
    ['代码', /对象词不能当族名/u],
    ['执行', /太泛/u],
    ['未分族', /保留族名/u],
  ]
  const problems = []
  for (const [family, pattern] of cases) {
    const out = call('engram_record', {
      intent: `force违规族名${family}`,
      action: `按宿主契约写断言并跑绿违规${family}`,
      outcome: 'success',
      family,
      force: true,
    })
    if (out.skipped !== true) problems.push(`${family}：应 skipped，实际 ${JSON.stringify(out)}`)
    else if (!pattern.test(String(out.reason))) problems.push(`${family}：reason 不符，实际「${out.reason}」`)
  }
  assert.deepEqual(problems, [], problems.join('；'))
})

check('[缺陷] engram_record 显式 family 非字符串（数字/数组/对象）不得静默当没给', () => {
  const dir = newDir('a4')
  const call = makeTools(dir)
  const problems = []
  const cases = [
    ['数字', 123],
    ['数组', ['跑测试']],
    ['对象', { name: '跑测试' }],
  ]
  for (const [label, family] of cases) {
    const out = call('engram_record', {
      intent: `非字符串族名${label}`,
      action: `按宿主契约写断言并跑绿非字符串${label}`,
      outcome: 'success',
      family,
    })
    const skipped = out.skipped === true
    const warned = /族名/u.test(String(out.tagWarning || '')) || /族名/u.test(String(out.reason || ''))
    if (!skipped && !warned) problems.push(`${label}：family=${JSON.stringify(family)} 被静默忽略（回执无 skipped/族名告警：${JSON.stringify(out)}）`)
    if (skipped !== true) {
      const row = out.id ? rowOf(dir, out.id) : undefined
      if (row && row.family !== undefined && row.family !== null && row.family !== '') {
        problems.push(`${label}：显式 family 被忽略后按动作推导出族「${row.family}」，调用方无从察觉`)
      }
    }
  }
  assert.deepEqual(problems, [], `显式族名参数类型错误时必须明确拒收（不能静默当没给）：${problems.join('；')}`)
})

check('A5 engram_record force + 裸单文件：仍可落库（force 仍覆盖记录门槛，回归）', () => {
  const dir = newDir('a5')
  const call = makeTools(dir)
  const out = call('engram_record', { intent: 'force裸单文件复验', action: '改 b9.js', outcome: 'success', typeName: '开发', force: true })
  assert.equal(typeof out.id, 'string', `force 应覆盖裸单文件门槛：${JSON.stringify(out)}`)
  assert.ok(rowOf(dir, out.id), 'force 记录应真的落库')
})

/* ================================================================== */
/* B. engram_record 重记/合并：跨族方向的告警与落库                       */
/* ================================================================== */

check('B1 重记命中别族经验且带外族方向（context）：tagWarning 告警且落库 context 不含该方向', () => {
  const dir = newDir('b1')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底B1', action: '按宿主契约写断言并跑绿铺底B1', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言B1'], facet: 'direction', family: '写断言' })
  const base = call('engram_record', { intent: '合并方向B1', action: '跑冒烟合并动作B1', outcome: 'success', family: '跑测试' })
  assert.equal(typeof base.id, 'string', `铺底经验应落库：${JSON.stringify(base)}`)
  const merged = call('engram_record', { intent: '合并方向B1', action: '跑冒烟合并动作B1', outcome: 'success', context: ['契约断言B1'] })
  const row = rowOf(dir, base.id)
  const problems = []
  if (!/不属于|方向/u.test(String(merged.tagWarning || ''))) problems.push(`回执没有方向告警：${JSON.stringify(merged)}`)
  if (row === undefined) problems.push('铺底经验读不到')
  else {
    if (row.family !== '跑测试') problems.push(`行族应保持 跑测试，实际「${row.family}」`)
    if ((row.context || []).includes('契约断言B1')) problems.push(`外族方向不该落库：${JSON.stringify(row.context)}`)
  }
  assert.deepEqual(problems, [], problems.join('；'))
})

check('B2 重记命中别族经验且经 labels 传入外族方向：同样告警且 context 干净（新角度）', () => {
  const dir = newDir('b2')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底B2', action: '按宿主契约写断言并跑绿铺底B2', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言B2'], facet: 'direction', family: '写断言' })
  const base = call('engram_record', { intent: '合并方向labelsB2', action: '跑冒烟合并动作B2', outcome: 'success', family: '跑测试' })
  const merged = call('engram_record', { intent: '合并方向labelsB2', action: '跑冒烟合并动作B2', outcome: 'success', labels: ['契约断言B2'] })
  const row = rowOf(dir, base.id)
  const problems = []
  if (!/不属于|方向/u.test(String(merged.tagWarning || ''))) problems.push(`回执没有方向告警：${JSON.stringify(merged)}`)
  if (!row || (row.context || []).includes('契约断言B2')) problems.push(`外族方向不该落库：${JSON.stringify(row && row.context)}`)
  assert.deepEqual(problems, [], problems.join('；'))
})

check('B3 同族重记（方向按别名族登记）：方向保留，不被误摘（回归对照）', () => {
  const dir = newDir('b3')
  const call = makeTools(dir)
  const base = call('engram_record', { intent: '跑测试做法B3', action: '跑全量测试并统计失败数B3', outcome: 'success', typeName: '开发', family: '跑测试' })
  call('engram_type', { action: 'label', id: base.id, labels: ['回归断言B3'], facet: 'direction', family: 'npm test' })
  call('engram_record', { intent: '跑测试做法B3', action: '跑全量测试并统计失败数B3', outcome: 'success', typeName: '开发', family: '跑测试', context: ['回归断言B3'] })
  const row = rowOf(dir, base.id)
  assert.ok((row.context || []).includes('回归断言B3'), `同族方向不该被摘：${JSON.stringify(row.context)}`)
})

check('[缺陷] 重记改族/补族名后旧方向被摘除时必须告警，不能静默摘', () => {
  const problems = []

  // (a) 同一条经验改族：旧方向真的不属于新族，应摘除 + 告警
  {
    const dir = newDir('b4a')
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '重记改族B4a', action: '按宿主契约写断言并跑绿B4a', outcome: 'success', family: '写断言' })
    call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言B4a'], facet: 'direction', family: '写断言' })
    const again = call('engram_record', { intent: '重记改族B4a', action: '按宿主契约写断言并跑绿B4a', outcome: 'success', family: '跑测试' })
    const row = rowOf(dir, seed.id)
    const kept = Boolean(row && (row.context || []).includes('契约断言B4a'))
    const warned = /方向/u.test(String(again.tagWarning || ''))
    if (!kept && !warned) problems.push(`(a) 重记改族后方向「契约断言B4a」被静默摘除（回执 tagWarning=${JSON.stringify(again.tagWarning)}，行 context=${JSON.stringify(row && row.context)}）`)
  }

  // (b) 无族行补族名：方向按别名族登记，归一后其实属于新族，应保留（或者至少先告警）
  {
    const dir = newDir('b4b')
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '跑测试铺底B4b', action: '跑全量测试并统计失败数B4b', outcome: 'success', family: '跑测试' })
    call('engram_type', { action: 'label', id: seed.id, labels: ['回归断言B4b'], facet: 'direction', family: 'npm test' })
    const base = call('engram_record', { intent: '无族方向B4b', action: '斟酌措辞与节拍B4b', outcome: 'success', context: ['回归断言B4b'] })
    const again = call('engram_record', { intent: '无族方向B4b', action: '斟酌措辞与节拍B4b', outcome: 'success', family: '跑测试' })
    const row = rowOf(dir, base.id)
    const kept = Boolean(row && (row.context || []).includes('回归断言B4b'))
    const warned = /方向/u.test(String(again.tagWarning || ''))
    if (!kept && !warned) problems.push(`(b) 补族名后方向「回归断言B4b」被静默摘除（回执 tagWarning=${JSON.stringify(again.tagWarning)}，行 context=${JSON.stringify(row && row.context)}）`)
  }

  assert.deepEqual(problems, [], `方向在重记路径被静默摘掉，调用方看不到数据丢失：${problems.join('；')}`)
})

/* ================================================================== */
/* C. engram_type label：校验、原子性、冷启动                               */
/* ================================================================== */

check('C1 engram_type label：全空白 family（空格/Tab/全角空格）报错，词表不留新词', () => {
  const dir = newDir('c1')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '空白族方向C1', action: '按宿主契约写断言并跑绿C1', outcome: 'success', family: '写断言' })
  const before = rowOf(dir, seed.id).context
  const problems = []
  for (const family of ['   ', '\t\n', '\u3000']) {
    const out = errorOf(() => call('engram_type', { action: 'label', id: seed.id, labels: ['空白方向C1'], facet: 'direction', family }))
    if (out.ok) problems.push(`family=${JSON.stringify(family)} 应报错，实际成功`)
    else if (!/必须给 family/u.test(out.error)) problems.push(`family=${JSON.stringify(family)}：报错文案不符，实际「${out.error}」`)
  }
  if (tagEntryOf(dir, '空白方向C1')) problems.push('被拒的方向不该登记进词表')
  assert.deepEqual(rowOf(dir, seed.id).context, before, '被拒的调用不该改行标签')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('[缺陷] 冷启动 engram_type label：磁盘已登记方向可直接复用（与 record/object/labels 一致）', () => {
  const dir = newDir('c2')
  const call = makeTools(dir)
  const base = call('engram_record', { intent: '冷启动标签C2', action: '按宿主契约写断言并跑绿C2', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: base.id, labels: ['契约断言C2'], facet: 'direction', family: '写断言' })
  const [res] = coldResults(dir, [['engram_type', { action: 'label', id: base.id, labels: ['契约断言C2'] }]], 'reuse')
  assert.equal(res.ok, true, `新进程里已登记方向应可直接复用（engram_type label 分支未加载词表）：${res.error}`)
  assert.ok(Array.isArray(res.result.labels) && res.result.labels.includes('契约断言C2'), `labels 回执应含已登记方向：${JSON.stringify(res.result)}`)
})

check('[缺陷] 冷启动 engram_type label 多标签：磁盘方向 + 新词应一次成功，失败也不得留下半写', () => {
  const dir = newDir('c3')
  const call = makeTools(dir)
  const base = call('engram_record', { intent: '冷启动半写C3', action: '按宿主契约写断言并跑绿C3', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: base.id, labels: ['契约断言C3'], facet: 'direction', family: '写断言' })
  const [res] = coldResults(dir, [['engram_type', { action: 'label', id: base.id, labels: ['冷启动新词C3', '契约断言C3'], facet: 'topic' }]], 'half-write')
  const problems = []
  if (res.ok !== true) {
    problems.push(`冷启动下（已登记方向 + 新词）应一次成功，实际报错「${res.error}」`)
    if (tagEntryOf(dir, '冷启动新词C3')) problems.push('整次调用失败，但新词「冷启动新词C3」已被写进 tag-registry.json（半写）')
  } else if (!(res.result.labels || []).includes('冷启动新词C3')) {
    problems.push(`成功回执应含新词，实际 ${JSON.stringify(res.result)}`)
  }
  assert.deepEqual(problems, [], `engram_type label 冷启动路径既不认已登记方向、失败后又留半写：${problems.join('；')}`)
})

check('C4 engram_type label：跨族方向与同批新词一起提交 → 拒收且词表/行都不留半写', () => {
  const dir = newDir('c4')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底C4', action: '按宿主契约写断言并跑绿铺底C4', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言C4'], facet: 'direction', family: '写断言' })
  const base = call('engram_record', { intent: '跨族半写C4', action: '跑全量测试并统计失败数C4', outcome: 'success', family: '跑测试' })
  const before = rowOf(dir, base.id).context
  const out = errorOf(() => call('engram_type', { action: 'label', id: base.id, labels: ['新主题词C4', '契约断言C4'], facet: 'topic' }))
  const problems = []
  if (out.ok) problems.push('跨族方向应被拒收')
  else if (!/不符/u.test(out.error)) problems.push(`报错文案应说明归属族不符，实际「${out.error}」`)
  if (tagEntryOf(dir, '新主题词C4')) problems.push('整次失败后新词「新主题词C4」仍在词表（半写）')
  if ((rowOf(dir, base.id).context || []).includes('契约断言C4')) problems.push('被拒方向写进了行 context')
  assert.deepEqual(rowOf(dir, base.id).context, before, '失败调用不该改行标签')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('C5 engram_type label：已有 8 个标签再登记新方向 → 超限拒收，新方向不落词表', () => {
  const dir = newDir('c5')
  const call = makeTools(dir)
  const eight = ['问答', '社交', '交易', '研学课', '思政', '互动推演', '史实核校', '假绿']
  const seed = call('engram_record', { intent: '八标签C5', action: '写八标签经验C5', outcome: 'success', family: '写断言', context: eight })
  const before = rowOf(dir, seed.id).context
  assert.equal(before.length, 8, `铺底应有 8 个标签：${JSON.stringify(before)}`)
  const out = errorOf(() => call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言C5'], facet: 'direction', family: '写断言' }))
  const problems = []
  if (out.ok) problems.push('第 9 个标签应被拒收')
  else if (!/最多 8 个/u.test(out.error)) problems.push(`报错文案应说最多 8 个，实际「${out.error}」`)
  if (tagEntryOf(dir, '契约断言C5')) problems.push('超限失败后新方向仍登记进词表（半写）')
  assert.deepEqual(rowOf(dir, seed.id).context, before, '失败调用不该改行标签')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('C6 engram_type label：同批含非法标签名时，合法新词也不得先落词表', () => {
  const dir = newDir('c6')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '非法名C6', action: '按宿主契约写断言并跑绿C6', outcome: 'success', family: '写断言' })
  const out = errorOf(() => call('engram_type', { action: 'label', id: seed.id, labels: ['新主题词C6', 'v1.2.3'], facet: 'topic' }))
  const problems = []
  if (out.ok) problems.push('非法标签名应被拒收')
  else if (!/标签不合规/u.test(out.error)) problems.push(`报错文案应说明标签不合规，实际「${out.error}」`)
  if (tagEntryOf(dir, '新主题词C6')) problems.push('整次失败后合法新词「新主题词C6」仍被登记（半写）')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('C7 engram_type label：合法新方向一次登记成功并挂到同族经验（对照）', () => {
  const dir = newDir('c7')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '登记方向C7', action: '按宿主契约写断言并跑绿C7', outcome: 'success', family: '写断言' })
  const out = call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言C7'], facet: 'direction', family: '写断言' })
  assert.ok((out.labels || []).includes('契约断言C7'), `方向没挂上：${JSON.stringify(out)}`)
  assert.ok((rowOf(dir, seed.id).context || []).includes('契约断言C7'), '方向应写进行 context')
  const entry = tagEntryOf(dir, '契约断言C7')
  assert.ok(entry, '方向应登记进磁盘词表')
  assert.equal(entry.facet, 'direction', `磁盘词表 facet 应为 direction：${JSON.stringify(entry)}`)
  assert.equal(entry.family, '写断言', `磁盘词表 family 应为 写断言：${JSON.stringify(entry)}`)
})

/* ================================================================== */
/* D. engram_family：rename / merge / assign 的方向归属                   */
/* ================================================================== */

check('D1 engram_family rename（规范旧名）：方向归属迁到新名，新名下旧方向可记', () => {
  const dir = newDir('d1')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '改名铺底D1', action: '按宿主契约写断言并跑绿D1', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言D1'], facet: 'direction', family: '写断言' })
  call('engram_family', { action: 'rename', family: '写断言', newName: '写断言新名' })
  const entry = tagEntryOf(dir, '契约断言D1')
  assert.ok(entry, '方向条目应还在')
  assert.equal(entry.family, '写断言新名', `方向归属应迁到新名，实际「${entry.family}」（磁盘 tag-registry.json）`)
  assert.equal(rowOf(dir, seed.id).family, '写断言新名', '经验行的族应同步改名')
  const after = call('engram_record', { intent: '改名后D1', action: '按宿主契约写断言并跑绿D1', outcome: 'success', family: '写断言新名', context: ['契约断言D1'] })
  assert.equal(after.skipped, undefined, `改名后旧方向不该再被判跨族：${JSON.stringify(after)}`)
  assert.ok((after.tags || []).includes('契约断言D1'), `方向应随记录落库：${JSON.stringify(after)}`)
})

check('[缺陷] engram_family rename/merge：旧族名用别名、或方向按别名族登记时，归属也要迁移', () => {
  const problems = []

  // (a) rename 用别名当旧族名（工具本身把 sources 归一，说明别名是合法入参）
  {
    const dir = newDir('d2a')
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '别名改名D2a', action: '跑全量测试并统计失败数D2a', outcome: 'success', family: '跑测试' })
    call('engram_type', { action: 'label', id: seed.id, labels: ['回归断言D2a'], facet: 'direction', family: '跑测试' })
    call('engram_family', { action: 'rename', family: 'npm test', newName: '跑测试新名' })
    const entry = tagEntryOf(dir, '回归断言D2a')
    if (!entry || entry.family !== '跑测试新名') problems.push(`(a) rename 用别名旧名后方向归属仍是「${entry && entry.family}」，应为「跑测试新名」`)
    const after = call('engram_record', { intent: '别名改名后D2a', action: '跑全量测试并统计失败数D2a', outcome: 'success', family: '跑测试新名', context: ['回归断言D2a'] })
    if (after.skipped === true) problems.push(`(a) 改名后合法方向被判跨族拒记：${after.reason}`)
  }

  // (b) merge 时方向条目按别名族登记（登记入参是 npm test）
  {
    const dir = newDir('d2b')
    const call = makeTools(dir)
    const seed = call('engram_record', { intent: '别名合并D2b', action: '跑全量测试并统计失败数D2b', outcome: 'success', family: '跑测试' })
    call('engram_type', { action: 'label', id: seed.id, labels: ['回归断言D2b'], facet: 'direction', family: 'npm test' })
    call('engram_record', { intent: '别名合并铺底D2b', action: '按宿主契约写断言并跑绿D2b', outcome: 'success', family: '写断言' })
    call('engram_family', { action: 'merge', names: ['跑测试', '写断言'], newName: '合族新名' })
    const entry = tagEntryOf(dir, '回归断言D2b')
    if (!entry || entry.family !== '合族新名') problems.push(`(b) merge 后方向归属仍是「${entry && entry.family}」，应为「合族新名」`)
    const after = call('engram_record', { intent: '别名合并后D2b', action: '跑全量测试并统计失败数D2b', outcome: 'success', family: '合族新名', context: ['回归断言D2b'] })
    if (after.skipped === true) problems.push(`(b) 合并后合法方向被判跨族拒记：${after.reason}`)
  }

  assert.deepEqual(problems, [], `方向归属迁移没做族名归一（别名族名/别名登记）：${problems.join('；')}`)
})

check('D3 engram_family merge（规范名）：方向归属迁到目标族，目标族下旧方向可记（新角度）', () => {
  const dir = newDir('d3')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '合并铺底D3', action: '跑全量测试并统计失败数D3', outcome: 'success', family: '跑测试' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['回归断言D3'], facet: 'direction', family: '跑测试' })
  call('engram_record', { intent: '合并另一族D3', action: '按宿主契约写断言并跑绿D3', outcome: 'success', family: '写断言' })
  call('engram_family', { action: 'merge', names: ['跑测试', '写断言'], newName: '合族正名' })
  const entry = tagEntryOf(dir, '回归断言D3')
  assert.ok(entry, '方向条目应还在')
  assert.equal(entry.family, '合族正名', `方向归属应迁到合并目标，实际「${entry.family}」`)
  assert.ok(readFamilyRegistry(dir).some((row) => row.name === '合族正名'), '合并目标族应登记进族注册表')
  const after = call('engram_record', { intent: '合并后D3', action: '跑全量测试并统计失败数D3', outcome: 'success', family: '合族正名', context: ['回归断言D3'] })
  assert.equal(after.skipped, undefined, `合并后旧方向不该再被判跨族：${JSON.stringify(after)}`)
})

check('D4 engram_family assign 跨族：旧族方向被摘，非方向标签保留（复验 + 新角度）', () => {
  const dir = newDir('d4')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '指派跨族D4', action: '按宿主契约写断言并跑绿D4', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言D4'], facet: 'direction', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['研学课'] })
  assert.deepEqual(rowOf(dir, seed.id).context, ['契约断言D4', '研学课'], '铺底标签应为 方向 + 主题')
  call('engram_family', { action: 'assign', ids: [seed.id], family: '跑测试' })
  const row = rowOf(dir, seed.id)
  assert.equal(row.family, '跑测试', `行族应改到 跑测试：${row.family}`)
  assert.equal((row.context || []).includes('契约断言D4'), false, `旧族方向应摘掉：${JSON.stringify(row.context)}`)
  assert.ok((row.context || []).includes('研学课'), `非方向标签应保留：${JSON.stringify(row.context)}`)
})

check('D5 engram_family assign 同族（方向按规范族登记）：方向保留（正控）', () => {
  const dir = newDir('d5')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '指派同族D5', action: '按宿主契约写断言并跑绿D5', outcome: 'success', family: '写断言', context: ['研学课'] })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言D5'], facet: 'direction', family: '写断言' })
  call('engram_family', { action: 'assign', ids: [seed.id], family: '写断言' })
  const row = rowOf(dir, seed.id)
  assert.ok((row.context || []).includes('契约断言D5'), `指派到同一个族时方向不该被摘：${JSON.stringify(row.context)}`)
})

check('[缺陷] engram_family assign 同族但方向按别名族登记：合法方向不该被误摘', () => {
  const dir = newDir('d6')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '别名指派D6', action: '跑全量测试并统计失败数D6', outcome: 'success', family: '跑测试' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['回归断言D6'], facet: 'direction', family: 'npm test' })
  call('engram_family', { action: 'assign', ids: [seed.id], family: '跑测试' })
  const row = rowOf(dir, seed.id)
  assert.ok((row.context || []).includes('回归断言D6'), `方向归属族「npm test」与目标「跑测试」归一后相同，不该被摘：${JSON.stringify(row.context)}`)
})

/* ================================================================== */
/* E. engram_object：步骤校验与方向归属                                   */
/* ================================================================== */

check('E1 engram_object 步 family 非字符串：create/append 都明确拒，且不改对象库', () => {
  const dir = newDir('e1')
  const call = makeTools(dir)
  const made = call('engram_object', { action: 'create', object: '步族类型对象E1', chain: [{ family: '跑测试' }] })
  const before = objectsOf(dir).length
  const problems = []
  for (const [label, run] of [
    ['create number', () => call('engram_object', { action: 'create', object: '步族数字对象E1', chain: [{ family: 123 }] })],
    ['create array', () => call('engram_object', { action: 'create', object: '步族数组对象E1', chain: [{ family: ['跑测试'] }] })],
    ['append number', () => call('engram_object', { action: 'append', object: made.id, chain: [{ family: 123 }] })],
  ]) {
    const out = errorOf(run)
    if (out.ok) problems.push(`${label}：非字符串族名应被拒`)
    else if (!/族名必须是字符串/u.test(out.error)) problems.push(`${label}：报错文案不符，实际「${out.error}」`)
  }
  assert.equal(objectsOf(dir).length, before, '被拒的 create 不该留下对象')
  assert.equal(rowOfObjects(objectsOf(dir), made.id).chains[0].steps.length, 1, '被拒的 append 不该加步')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('E2 engram_object 步 outcome 非字符串：create/append/branch 都明确拒，且不改对象', () => {
  const dir = newDir('e2')
  const call = makeTools(dir)
  const made = call('engram_object', { action: 'create', object: '步结果类型对象E2', chain: [{ family: '跑测试', outcome: 'failed' }] })
  const before = structuredClone(objectsOf(dir))
  const problems = []
  for (const [label, run] of [
    ['create number', () => call('engram_object', { action: 'create', object: '步结果数字对象E2', chain: [{ family: '跑测试', outcome: 1 }] })],
    ['append boolean', () => call('engram_object', { action: 'append', object: made.id, chain: [{ family: '跑测试', outcome: false }] })],
    ['branch number', () => call('engram_object', { action: 'branch', object: made.id, chainIndex: 1, stepPath: [1], when: '宿主契约字段缺失', steps: [{ family: '跑测试', outcome: 0 }] })],
  ]) {
    const out = errorOf(run)
    if (out.ok) problems.push(`${label}：非字符串 outcome 应被拒`)
    else if (!/收到非字符串/u.test(out.error)) problems.push(`${label}：报错文案不符，实际「${out.error}」`)
  }
  assert.deepEqual(objectsOf(dir), before, '被拒的 outcome 不该改动对象')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('E3 engram_object null 步 / 空白族名：报「每一步都要有族名」且不落对象', () => {
  const dir = newDir('e3')
  const call = makeTools(dir)
  const made = call('engram_object', { action: 'create', object: '空步基对象E3', chain: [{ family: '跑测试' }] })
  const before = objectsOf(dir).length
  const problems = []
  for (const [label, run] of [
    ['create null', () => call('engram_object', { action: 'create', object: '空步对象E3', chain: [null] })],
    ['create null+2', () => call('engram_object', { action: 'create', object: '空步对象二E3', chain: [null, { family: '跑测试' }] })],
    ['append null', () => call('engram_object', { action: 'append', object: made.id, chain: [null] })],
    ['create 空白', () => call('engram_object', { action: 'create', object: '空白步对象E3', chain: [{ family: '   ' }] })],
  ]) {
    const out = errorOf(run)
    if (out.ok) problems.push(`${label}：应被拒`)
    else if (!/每一步都要有族名/u.test(out.error)) problems.push(`${label}：报错文案不符，实际「${out.error}」`)
  }
  assert.equal(objectsOf(dir).length, before, '被拒的 create 不该留下对象')
  assert.equal(rowOfObjects(objectsOf(dir), made.id).chains.length, 1, '被拒的 append 不该加链')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('E4 engram_object chain/steps 非数组或为空：报「至少要有 1 步」', () => {
  const dir = newDir('e4')
  const call = makeTools(dir)
  const problems = []
  for (const [label, args] of [
    ['chain 字符串', { action: 'create', object: '链字符串E4', chain: 'x' }],
    ['chain 空数组', { action: 'create', object: '空链E4', chain: [] }],
    ['chain 缺省', { action: 'create', object: '缺链E4' }],
  ]) {
    const out = errorOf(() => call('engram_object', args))
    if (out.ok) problems.push(`${label}：应被拒`)
    else if (!/至少要有 1 步/u.test(out.error)) problems.push(`${label}：报错文案不符，实际「${out.error}」`)
  }
  assert.deepEqual(objectsOf(dir), [], '被拒的 create 不该落对象')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('[缺陷] engram_object 方向按别名族登记时：规范族名/别名族名的步都应能建对象', () => {
  const dir = newDir('e5')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '对象别名方向E5', action: '跑全量测试并统计失败数E5', outcome: 'success', family: '跑测试' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['回归断言E5'], facet: 'direction', family: 'npm test' })
  const problems = []
  for (const [label, family] of [['规范族名', '跑测试'], ['别名族名', 'npm test']]) {
    const out = errorOf(() => call('engram_object', { action: 'create', object: `别名方向对象E5-${label}`, chain: [{ family, direction: '回归断言E5' }] }))
    if (!out.ok) problems.push(`${label}：方向「回归断言E5」按 npm test 登记后，归一应属于跑测试，实际报错「${out.error}」`)
  }
  assert.deepEqual(problems, [], `方向归属校验没做族名归一：${problems.join('；')}`)
})

check('E6 engram_object 方向未登记 / 跨族：明确拒（对照）', () => {
  const dir = newDir('e6')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底E6', action: '按宿主契约写断言并跑绿E6', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言E6'], facet: 'direction', family: '写断言' })
  const problems = []
  const unknown = errorOf(() => call('engram_object', { action: 'create', object: '未登记方向E6', chain: [{ family: '跑测试', direction: '没登记方向E6' }] }))
  if (unknown.ok) problems.push('未登记方向应被拒')
  else if (!/已登记的方向标签/u.test(unknown.error)) problems.push(`未登记方向报错文案不符：「${unknown.error}」`)
  const cross = errorOf(() => call('engram_object', { action: 'create', object: '跨族方向E6', chain: [{ family: '跑测试', direction: '契约断言E6' }] }))
  if (cross.ok) problems.push('跨族方向应被拒')
  else if (!/不属于/u.test(cross.error)) problems.push(`跨族方向报错文案不符：「${cross.error}」`)
  assert.deepEqual(objectsOf(dir), [], '被拒的对象不该落库')
  assert.deepEqual(problems, [], problems.join('；'))
})

/* ================================================================== */
/* F. 冷启动：真新进程（不是进程内 reset）                             */
/* ================================================================== */

check('F1 冷启动 engram_record：同族磁盘方向可用，跨族磁盘方向仍被拦', () => {
  const dir = newDir('f1')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '冷启动铺底F1', action: '按宿主契约写断言并跑绿F1', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言F1'], facet: 'direction', family: '写断言' })
  const before = rowsOf(dir).length
  const [positive, cross] = coldResults(dir, [
    ['engram_record', { intent: '冷启动正控F1', action: '按宿主契约写断言并跑绿F1', outcome: 'success', family: '写断言', context: ['契约断言F1'] }],
    ['engram_record', { intent: '冷启动跨族F1', action: '跑全量测试并统计失败数F1', outcome: 'success', family: '跑测试', context: ['契约断言F1'] }],
  ], 'record')
  const problems = []
  if (positive.ok !== true) problems.push(`同族方向记录失败：「${positive.error}」`)
  else if (!(positive.result.tags || []).includes('契约断言F1')) problems.push(`方向应落库：${JSON.stringify(positive.result)}`)
  if (cross.ok !== true) problems.push(`跨族记录调用异常：「${cross.error}」`)
  else if (cross.result.skipped !== true || !/不符|不属于/u.test(String(cross.result.reason))) problems.push(`跨族方向应被拦：${JSON.stringify(cross.result)}`)
  if (rowsOf(dir).length !== before + 1) problems.push(`冷启动记录应只新增 1 条，实际 ${before} -> ${rowsOf(dir).length}`)
  assert.deepEqual(problems, [], problems.join('；'))
})

check('F2 冷启动 engram_object：同族磁盘方向可建对象，跨族方向被拦（新角度：用报错文案区分是否加载词表）', () => {
  const dir = newDir('f2')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '冷启动对象F2', action: '按宿主契约写断言并跑绿F2', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言F2'], facet: 'direction', family: '写断言' })
  const [positive, cross] = coldResults(dir, [
    ['engram_object', { action: 'create', object: '冷启动对象F2', chain: [{ family: '写断言', direction: '契约断言F2' }] }],
    ['engram_object', { action: 'create', object: '冷启动跨族对象F2', chain: [{ family: '跑测试', direction: '契约断言F2' }] }],
  ], 'object')
  const problems = []
  if (positive.ok !== true) problems.push(`同族方向建对象失败：「${positive.error}」`)
  if (cross.ok !== false) problems.push(`跨族方向建对象应报错，实际 ${JSON.stringify(cross)}`)
  else if (!/不属于/u.test(String(cross.error))) problems.push(`跨族报错文案应说明「不属于」（说明词表已加载），实际「${cross.error}」`)
  const objects = objectsOf(dir)
  const created = objects.find((item) => item.object === '冷启动对象F2')
  if (!created) problems.push('同族对象应落库')
  else if (created.chains[0].steps[0].direction !== '契约断言F2') problems.push(`对象步应带方向：${JSON.stringify(created.chains[0].steps[0])}`)
  if (objects.some((item) => item.object === '冷启动跨族对象F2')) problems.push('被拒对象不该落库')
  assert.deepEqual(problems, [], problems.join('；'))
})

check('F3 冷启动 engram_family rename 后同一新进程继续用旧方向：归属迁移 + 记录可用', () => {
  const dir = newDir('f3')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '冷启动改名F3', action: '按宿主契约写断言并跑绿F3', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言F3'], facet: 'direction', family: '写断言' })
  const [renamed, recorded] = coldResults(dir, [
    ['engram_family', { action: 'rename', family: '写断言', newName: '写断言冷改' }],
    ['engram_record', { intent: '冷启动改名后F3', action: '按宿主契约写断言并跑绿F3', outcome: 'success', family: '写断言冷改', context: ['契约断言F3'] }],
  ], 'rename')
  const problems = []
  if (renamed.ok !== true) problems.push(`rename 失败：「${renamed.error}」`)
  if (recorded.ok !== true) problems.push(`改名后记录调用异常：「${recorded.error}」`)
  else if (recorded.result.skipped === true) problems.push(`改名后合法方向被判跨族：${recorded.result.reason}`)
  const entry = tagEntryOf(dir, '契约断言F3')
  if (!entry || entry.family !== '写断言冷改') problems.push(`磁盘方向归属应迁到新名，实际「${entry && entry.family}」`)
  const row = rowOf(dir, seed.id)
  if (!row || row.family !== '写断言冷改') problems.push(`行族应改名，实际「${row && row.family}」`)
  assert.deepEqual(problems, [], problems.join('；'))
})

check('F4 冷启动 + 坏词表文件：记录/对象写路径不崩、坏文件不被改写（新角度）', () => {
  const dir = newDir('f4')
  const badFile = path.join(dir, 'tag-registry.json')
  const badContent = '{"tags":[{"name"'
  fs.writeFileSync(badFile, badContent, 'utf8')
  const [recorded, objected] = coldResults(dir, [
    ['engram_record', { intent: '坏词表记录F4', action: '按宿主契约写断言并跑绿F4', outcome: 'success', family: '写断言' }],
    ['engram_object', { action: 'create', object: '坏词表对象F4', chain: [{ family: '写断言' }] }],
  ], 'bad-registry')
  const problems = []
  if (recorded.ok !== true) problems.push(`坏词表不应阻断记录：「${recorded.error}」`)
  if (objected.ok !== true) problems.push(`坏词表不应阻断对象写入：「${objected.error}」`)
  if (fs.readFileSync(badFile, 'utf8') !== badContent) problems.push('工具写路径不应顺手改写坏词表文件')
  assert.ok(rowsOf(dir).length >= 1, '记录应落库')
  assert.ok(objectsOf(dir).some((item) => item.object === '坏词表对象F4'), '对象应落库')
  assert.deepEqual(problems, [], problems.join('；'))
})

/* ================================================================== */
/* G. 回执文案：方向摘除不能伪装成「标签超限」                         */
/* ================================================================== */

check('[缺陷] 方向被摘除的回执不得再误报「标签最多保留 8 个」', () => {
  const dir = newDir('g1')
  const call = makeTools(dir)
  const seed = call('engram_record', { intent: '写断言铺底G1', action: '按宿主契约写断言并跑绿铺底G1', outcome: 'success', family: '写断言' })
  call('engram_type', { action: 'label', id: seed.id, labels: ['契约断言G1'], facet: 'direction', family: '写断言' })
  const base = call('engram_record', { intent: '回执文案G1', action: '跑冒烟合并动作G1', outcome: 'success', family: '跑测试' })
  const merged = call('engram_record', { intent: '回执文案G1', action: '跑冒烟合并动作G1', outcome: 'success', context: ['研学课', '契约断言G1'] })
  const row = rowOf(dir, base.id)
  const warn = String(merged.tagWarning || '')
  const problems = []
  if (!/方向/u.test(warn)) problems.push(`至少应有一条方向摘除告警：${JSON.stringify(merged)}`)
  if (/最多保留\s*8\s*个/u.test(warn)) problems.push(`方向摘除不是标签超限（本次落库仅 ${JSON.stringify(row && row.context)}），回执却报「标签最多保留 8 个」：${warn}`)
  assert.deepEqual(problems, [], problems.join('；'))
})

/* ================================================================== */
/* 收尾                                                                */
/* ================================================================== */

function rowOfObjects(list, id) {
  return list.find((item) => item.id === id)
}

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清理失败不影响结论 */ }
}

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('失败明细：')
  for (const item of failures) {
    console.log(`- ${item.name}\n  actual: ${String((item.error && item.error.message) || item.error)}`)
  }
}
process.exit(failed === 0 ? 0 : 1)

