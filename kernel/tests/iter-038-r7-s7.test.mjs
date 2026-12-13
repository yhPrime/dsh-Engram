/**
 * 0.38 第 7 轮「模拟真实使用」测试（S7）· 多进程 + 改名/记录交错
 *
 * 命题：真实宿主里不是只有一个进程在记账。别人冷启动、改名、又在改名前后继续记，
 * 旧族名不能复活成幽灵族，方向不能串族，对象链也要能按新名解析。
 *
 * 进程时间线（每个子进程都是 spawn 出来的独立 node 进程，模块缓存为空 = 冷启动）：
 *   A  铺底：engram_family create 旧族「写断言」、记锚点、engram_type label 登记
 *      「契约断言 / 回归断言」两个方向、再记 1 条带方向的经验（共 2 条）。
 *      A 不退出，停在 barrier 前等放行（模拟长驻宿主）。
 *   B  冷启动（A 还活着）：改名之前，用旧名记 1 条、用新名记 1 条。
 *      此刻新名还没登记进 families.json，但库里已经有新族的行/分片。
 *   A  放行后 rename 旧名→新名：行 3 条迁过去、与 B 先写下的新族行合并。
 *   C  冷启动（改名之后）：用旧名记 1 条、用新名记 1 条（带方向）、用旧名+旧方向记 1 条。
 *      旧名只能「拒记」或「并入新族」；旧名+旧方向必须拒。
 *   D  冷启动：engram_object 用旧名/新名各写一步，show 要解析出新族名；旧名+旧方向不许串族。
 *   E  收尾（本测试进程，另一个宿主）：engram_recall 按新族取；旧族名按族取明确报错；
 *      对账无幽灵旧族、无跨族方向、旧名记录不复活旧族。
 *
 * 夹具：mkdtemp 造临时目录，ensureDefaultTypes + writeStore(layout=family-flat) 初始化，
 * 全程 flat 布局；绝不读写真实库 C:\Users\yh\WorkDeepSeek\.exp。
 *
 * 硬约束：只读 kernel/client 代码，只写本测试文件；不 push / 不安装 / 不重启。
 *
 * Run: node kernel/tests/iter-038-r7-s7.test.mjs
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildTools } from '../core.js'
import { readStore, writeStore, ensureDefaultTypes } from '../store.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
import { readTagOverrides } from '../tag-registry.js'
import { readCreatedFamilies } from '../family-tools.js'
import { normalizeFamilyName } from '../family-name.js'

// 沙箱（如 DSH）禁止子进程管道时本测试无法运行：它靠 spawn + 管道让 A 停在 barrier 等放行。
// 把「环境不允许」与「真失败」分开，避免把环境限制记成回归。
const pipeProbe = spawnSync(process.execPath, ['-e', '0'], { stdio: ['ignore', 'pipe', 'pipe'] })
if (pipeProbe.error && (pipeProbe.error.code === 'EPERM' || pipeProbe.error.code === 'EACCES')) {
  console.log('  SKIP r7-s7：当前沙箱不允许子进程管道（EPERM），多进程改名交错用例无法运行')
  process.exit(0)
}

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
    const detail = error && error.message ? error.message : String(error)
    failures.push({ name, detail })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
  }
}

const norm = (value) => normalizeFamilyName(value)
const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
const CORE_HREF = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core.js')).href

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + flat 布局初始化（绝不碰真实库）                         */
/* -------------------------------------------------------------------------- */

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-038-r7-s7-'))
const dataDir = path.join(base, '.exp')
const sessionsRoot = path.join(base, 'sessions')
const BARRIER = path.join(base, 'rename-go.flag')
fs.mkdirSync(sessionsRoot, { recursive: true })
ensureDefaultTypes(dataDir) // plugin.js 首次启动的同一入口
writeStore(dataDir, readStore(dataDir), { layout: 'family-flat' }) // 明确 flat 初始化

const parentTools = buildTools((definition) => definition, { dataDir, sessionsRoot })
const callInProcess = (name, args) => {
  const tool = parentTools.find((item) => item.name === name)
  if (tool === undefined) throw new Error(`工具不存在：${name}`)
  return tool.execute(args)
}

/* -------------------------------------------------------------------------- */
/* 读盘辅助                                                                     */
/* -------------------------------------------------------------------------- */

const manifestJson = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
const indexJson = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'library', '_index.json'), 'utf8'))
const libraryFiles = () => fs.readdirSync(path.join(dataDir, 'library'))
const shardFiles = () => libraryFiles().filter((name) => name.toLowerCase().endsWith('.jsonl'))
const physicalLineCount = () => shardFiles()
  .reduce((sum, name) => sum + fs.readFileSync(path.join(dataDir, 'library', name), 'utf8').split('\n').filter((line) => line.trim() !== '').length, 0)
const visibleRows = () => (readStore(dataDir).experiences || [])
  .filter((row) => row !== null && typeof row === 'object' && !row.deleted_at && !row.superseded_by && !row.retired_at)
const rowsOfFamily = (family) => visibleRows().filter((row) => norm(row.family) === norm(family))
const rowById = (id) => visibleRows().find((row) => row.id === id)
const familyRegistry = () => readFamilyRegistry(dataDir)
const familyNames = () => familyRegistry().map((item) => norm(item.name))
const directionEntries = () => readTagOverrides(dataDir).filter((item) => item && item.facet === 'direction')
const directionEntry = (name) => directionEntries().find((item) => item.name === name)
const directionOwnerMap = () => new Map(directionEntries().map((item) => [item.name, norm(item.family)]))
const createdFamilies = () => readCreatedFamilies(dataDir).map(norm)
const objectsOnDisk = () => readObjects(dataDir)
const familyCounts = () => {
  const map = new Map()
  for (const item of callInProcess('engram_family', { action: 'list' }).families || []) map.set(norm(item.family), item.count)
  return map
}

function expectAdded(receipt, label) {
  assert.equal(receipt && receipt.skipped, undefined, `「${label}」被拒记了：${JSON.stringify(receipt)}`)
  assert.equal(receipt.action, 'added', `「${label}」没落库：${JSON.stringify(receipt)}`)
  assert.match(String(receipt.id || ''), /^ex_/u, `「${label}」经验 id 形态不对：${JSON.stringify(receipt)}`)
  return receipt
}

function expectSkipped(receipt, label) {
  assert.equal(receipt && receipt.skipped, true, `「${label}」没被拒记：${JSON.stringify(receipt)}`)
  assert.ok(String(receipt.reason || '').trim() !== '', `「${label}」被拒但没给 reason：${JSON.stringify(receipt)}`)
  return receipt
}

function expectThrows(label, fn, pattern) {
  let thrown = null
  let returned
  try {
    returned = fn()
  } catch (error) {
    thrown = error
  }
  assert.ok(thrown !== null, `「${label}」没有被拒（实际返回：${JSON.stringify(returned)}）`)
  if (pattern !== undefined) {
    assert.match(String((thrown && thrown.message) || thrown), pattern, `「${label}」的报错文案不对：${thrown && thrown.message}`)
  }
  return thrown
}

/* -------------------------------------------------------------------------- */
/* 子进程执行器：每次 spawn 都是新 node 进程（模块缓存清空 = 真冷启动）          */
/* -------------------------------------------------------------------------- */

const CHILD_TIMEOUT_MS = 60000

const CHILD_SOURCE = [
  "import fs from 'node:fs'",
  'const [coreHref, planB64] = process.argv.slice(1)',
  "const plan = JSON.parse(Buffer.from(planB64, 'base64').toString('utf8'))",
  'const core = await import(coreHref)',
  'const tools = core.buildTools((definition) => definition, { dataDir: plan.dataDir, sessionsRoot: plan.sessionsRoot })',
  'const call = (name, args) => {',
  "  const tool = tools.find((item) => item.name === name)",
  "  if (tool === undefined) throw new Error('工具不存在：' + name)",
  '  return tool.execute(args)',
  '}',
  'const results = []',
  'const resolveRefs = (value) => {',
  '  if (Array.isArray(value)) return value.map(resolveRefs)',
  "  if (value !== null && typeof value === 'object') {",
  "    if (typeof value.ref === 'string') {",
  "      const source = results.find((item) => item.label === value.ref)",
  "      if (source === undefined || source.ok !== true) throw new Error('引用步骤不存在或未成功：' + value.ref)",
  '      let out = source.value',
  '      for (const key of Array.isArray(value.path) ? value.path : []) out = out === null || out === undefined ? undefined : out[key]',
  '      return out',
  '    }',
  '    const copy = {}',
  '    for (const key of Object.keys(value)) copy[key] = resolveRefs(value[key])',
  '    return copy',
  '  }',
  '  return value',
  '}',
  "const emit = (payload) => { process.stdout.write('__R7__' + JSON.stringify(payload) + '\\n') }",
  'try {',
  '  for (const step of plan.steps) {',
  '    if (step.signalReady === true) {',
  "      results.push({ label: step.label, ready: true })",
  "      process.stdout.write('__R7READY__\\n')",
  '      continue',
  '    }',
  '    if (step.waitForFile !== undefined) {',
  '      const deadline = Date.now() + Number(step.timeoutMs || 60000)',
  '      while (!fs.existsSync(step.waitForFile)) {',
  "        if (Date.now() > deadline) throw new Error('等待放行文件超时：' + step.waitForFile)",
  '        await new Promise((resolve) => setTimeout(resolve, 20))',
  '      }',
  '      results.push({ label: step.label, waited: true })',
  '      continue',
  '    }',
  '    try {',
  '      results.push({ label: step.label, ok: true, value: call(step.tool, resolveRefs(step.args || {})) })',
  '    } catch (error) {',
  '      results.push({ label: step.label, ok: false, error: String((error && error.message) || error) })',
  '    }',
  '  }',
  '  emit({ ok: true, pid: process.pid, results })',
  '  process.exit(0)',
  '} catch (error) {',
  '  emit({ ok: false, pid: process.pid, error: String((error && error.message) || error), results })',
  '  process.exit(1)',
  '}',
].join('\n')

function parsePayload(out) {
  const lines = String(out).split(/\r?\n/u).filter((line) => line.startsWith('__R7__'))
  if (lines.length === 0) return null
  try { return JSON.parse(lines[lines.length - 1].slice('__R7__'.length)) } catch { return null }
}

/**
 * 启动一个子进程。返回 { child, ready, done, out() }：
 *  - ready：子进程跑到 signalReady 步骤时 resolve；
 *  - done：子进程退出后 resolve { code, payload }；
 *  - 每次调用都是冷启动（新进程）。
 */
function runChild(steps, label) {
  const plan = { dataDir, sessionsRoot, steps }
  const planB64 = Buffer.from(JSON.stringify(plan), 'utf8').toString('base64')
  const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SOURCE, CORE_HREF, planB64], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let out = ''
  let err = ''
  let readyResolve = null
  const ready = new Promise((resolve) => { readyResolve = resolve })
  child.stdout.on('data', (chunk) => {
    out += chunk.toString('utf8')
    if (out.includes('__R7READY__')) readyResolve(true)
  })
  child.stderr.on('data', (chunk) => { err += chunk.toString('utf8') })
  const done = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch { /* ignore */ }
      reject(new Error(`子进程超时（${label}）：stdout=${out.slice(-800)} stderr=${err.slice(-800)}`))
    }, CHILD_TIMEOUT_MS)
    child.on('error', (error) => { clearTimeout(timer); reject(error) })
    child.on('exit', (code, signal) => {
      clearTimeout(timer)
      resolve({ code, signal, payload: parsePayload(out), out, err, label })
    })
  })
  return { child, ready, done, label, out: () => out, err: () => err }
}

function childPayload(finished) {
  assert.ok(finished.payload !== null, `${finished.label} 没有回执：stdout=${String(finished.out).slice(-800)} stderr=${String(finished.err).slice(-800)}`)
  assert.equal(finished.payload.ok, true, `${finished.label} 子进程失败：${JSON.stringify(finished.payload)} stderr=${String(finished.err).slice(-800)}`)
  return finished.payload
}

/** 等子进程跑到 signalReady；若它提前退出或超时，明确失败而不是把测试挂死。 */
async function awaitReady(run) {
  let settled = false
  const exitedEarly = run.done.then((finished) => {
    if (settled) return null
    throw new Error(`${run.label} 在 ready 之前退出（code=${finished.code}）：stdout=${String(finished.out).slice(-500)} stderr=${String(finished.err).slice(-500)}`)
  })
  exitedEarly.catch(() => { /* 让 Promise.race 收到即可，避免未处理拒绝 */ })
  let timer = null
  const timedOut = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${run.label} 在 ${CHILD_TIMEOUT_MS}ms 内没有发出 ready`)), CHILD_TIMEOUT_MS + 5000)
  })
  try {
    await Promise.race([run.ready.then(() => { settled = true }), exitedEarly, timedOut])
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

function resultOf(payload, label) {
  const hit = payload.results.find((item) => item.label === label)
  assert.ok(hit !== undefined, `子进程回执里没有步骤「${label}」：${JSON.stringify(payload.results)}`)
  assert.equal(hit.ok, true, `步骤「${label}」抛错：${hit.error}`)
  return hit.value
}

function rawResult(payload, label) {
  const hit = payload.results.find((item) => item.label === label)
  assert.ok(hit !== undefined, `子进程回执里没有步骤「${label}」：${JSON.stringify(payload.results)}`)
  return hit
}

/* -------------------------------------------------------------------------- */
/* 场景常量                                                                     */
/* -------------------------------------------------------------------------- */

const FAMILY_OLD = '写断言'
const FAMILY_NEW = '断言编排'
const DIR_CONTRACT = '契约断言'
const DIR_REGRESSION = '回归断言'
const OBJECT_MAIN = 'R7 多进程改名流程'
const OBJECT_CROSS = 'R7 旧名配旧方向'

let aRun = null
let aPid = null
let bPid = null
let cPid = null
let dPid = null
let bPayload = null
let aPayload = null
let cPayload = null
let dPayload = null
let rowsAfterC = 0

/* ========================================================================== */
/* 夹具隔离 + flat 布局                                                         */
/* ========================================================================== */

await check('S7-0a 夹具隔离：临时数据目录，不指向真实库 .exp', async () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep), `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

await check('S7-0b 临时库按 writeStore(layout=family-flat) 初始化：manifest/目录形状正确', async () => {
  const manifest = manifestJson()
  assert.equal(manifest.layout, 'family-flat', `manifest.layout=${JSON.stringify(manifest.layout)}，预期 family-flat`)
  assert.ok(fs.existsSync(path.join(dataDir, 'library', '_index.json')), 'library/_index.json 不存在')
  assert.ok(fs.existsSync(path.join(dataDir, 'cold')), 'cold/ 不存在')
  assert.ok(fs.existsSync(path.join(dataDir, 'backups')), 'backups/ 不存在')
  assert.equal(fs.existsSync(path.join(dataDir, 'buckets')), false, 'flat 库不该有 buckets/')
  assert.deepEqual(familyNames(), [], `新库不该有族注册表：${JSON.stringify(familyNames())}`)
  assert.deepEqual(directionEntries(), [], '新库不该有方向')
  assert.deepEqual(visibleRows(), [], '新库不该有经验行')
  assert.deepEqual(objectsOnDisk(), [], '新库不该有对象')
})

/* ========================================================================== */
/* 进程 A：铺底（建族+方向+2 条），然后停住等改名                               */
/* ========================================================================== */

await check('S7-1 进程 A 冷启动铺底完成（子进程仍在等 rename 放行）', async () => {
  aRun = runChild([
    { label: 'a-create-old', tool: 'engram_family', args: { action: 'create', family: FAMILY_OLD } },
    {
      label: 'a-anchor',
      tool: 'engram_record',
      args: {
        intent: '改名流程铺底：先记一条写断言锚点',
        action: '按旧族写断言并记下这条锚点经验',
        outcome: 'success',
        family: FAMILY_OLD,
        typeName: '开发',
      },
    },
    {
      label: 'a-directions',
      tool: 'engram_type',
      args: {
        action: 'label',
        id: { ref: 'a-anchor', path: ['id'] },
        labels: [DIR_CONTRACT, DIR_REGRESSION],
        facet: 'direction',
        family: FAMILY_OLD,
        tagDescription: '写断言族内的场景方向',
      },
    },
    {
      label: 'a-dir-row',
      tool: 'engram_record',
      args: {
        intent: '改名流程铺底：记一条带契约断言的写断言经验',
        action: '按契约断言逐字段写断言并核对回执',
        outcome: 'success',
        family: FAMILY_OLD,
        context: [DIR_CONTRACT],
        typeName: '开发',
      },
    },
    { label: 'a-ready', signalReady: true },
    { label: 'a-wait', waitForFile: BARRIER, timeoutMs: 90000 },
    { label: 'a-rename', tool: 'engram_family', args: { action: 'rename', family: FAMILY_OLD, newName: FAMILY_NEW } },
  ], '进程A')

  await awaitReady(aRun)
  // A 已经把铺底写完并停在 barrier 前（还没 rename）。
  assert.equal(fs.existsSync(BARRIER), false, '放行文件已存在，rename 提前发生了')
  assert.equal(visibleRows().length, 2, `A 铺底应 2 条：${visibleRows().length}`)
  assert.equal(rowsOfFamily(FAMILY_OLD).length, 2, `A 铺底行应全在旧族：${JSON.stringify(visibleRows().map((row) => row.family))}`)
  assert.deepEqual(directionEntries().map((item) => item.name).sort(), [DIR_CONTRACT, DIR_REGRESSION].sort(),
    `A 登记的方向不对：${JSON.stringify(directionEntries().map((item) => item.name))}`)
  for (const entry of directionEntries()) {
    assert.equal(norm(entry.family), FAMILY_OLD, `方向「${entry.name}」归属族不对：${JSON.stringify(entry)}`)
  }
  const registry = familyRegistry()
  assert.equal(registry.length, 1, `A 建族后注册表应 1 条：${JSON.stringify(registry)}`)
  assert.equal(norm(registry[0].name), FAMILY_OLD, `注册表族名不对：${JSON.stringify(registry[0])}`)
  assert.match(String(registry[0].id), /^fm_/u, `族 id 形态不对：${JSON.stringify(registry[0])}`)
  assert.equal(manifestJson().layout, 'family-flat', 'A 铺底后布局不是 family-flat')
  assert.equal(aRun.child.exitCode, null, '进程 A 应仍在等待 rename 放行')
})

/* ========================================================================== */
/* 进程 B：改名之前冷启动，旧名/新名各记一条                                    */
/* ========================================================================== */

await check('S7-2 进程 B 冷启动：改名之前用旧名、新名各记一条（新名尚无注册表条目）', async () => {
  const run = runChild([
    {
      label: 'b-old',
      tool: 'engram_record',
      args: {
        intent: '改名之前先用旧族名记一条',
        action: '改名之前用旧族名写一条不带方向的普通经验',
        outcome: 'success',
        family: FAMILY_OLD,
        typeName: '开发',
      },
    },
    {
      label: 'b-new',
      tool: 'engram_record',
      args: {
        intent: '改名之前先用新族名记一条',
        action: '改名之前用新族名记一条不带方向的普通经验',
        outcome: 'success',
        family: FAMILY_NEW,
        typeName: '开发',
      },
    },
  ], '进程B')
  const finished = await run.done
  assert.equal(finished.code, 0, `进程 B 退出码不对：${finished.code}；stderr=${finished.err.slice(-800)}`)
  bPayload = childPayload(finished)
  bPid = bPayload.pid
  assert.notEqual(bPid, process.pid, '进程 B 不该是测试进程自己')

  const receiptOld = expectAdded(resultOf(bPayload, 'b-old'), 'B·旧名')
  assert.equal(norm(rowById(receiptOld.id).family), FAMILY_OLD, `B 旧名那行的族不对：${JSON.stringify(rowById(receiptOld.id))}`)
  const receiptNew = expectAdded(resultOf(bPayload, 'b-new'), 'B·新名')
  assert.equal(norm(rowById(receiptNew.id).family), FAMILY_NEW, `B 新名那行没落到新族：${JSON.stringify(rowById(receiptNew.id))}`)

  assert.equal(visibleRows().length, 4, `A 2 条 + B 2 条应 4 条：${visibleRows().length}`)
  assert.equal(rowsOfFamily(FAMILY_OLD).length, 3, `改名之前旧族应 3 条（A 2 + B 旧名 1）：${rowsOfFamily(FAMILY_OLD).length}`)
  assert.equal(rowsOfFamily(FAMILY_NEW).length, 1, `改名之前新族应已有 B 先写的 1 条：${rowsOfFamily(FAMILY_NEW).length}`)

  // 关键前提：新族此刻「有行、有分片，但还没进 families.json」——真实宿主的交错态。
  assert.deepEqual(familyNames(), [FAMILY_OLD], `改名之前 families.json 应只有旧族：${JSON.stringify(familyNames())}`)
  const buckets = (manifestJson().buckets || []).map((item) => `${norm(item.family)}:${item.count}`).sort()
  assert.deepEqual(buckets, [`${FAMILY_NEW}:1`, `${FAMILY_OLD}:3`].sort(), `改名之前 manifest.buckets 不对：${JSON.stringify(buckets)}`)

  // A 还在等，rename 还没发生。
  assert.equal(fs.existsSync(BARRIER), false)
  assert.equal(aRun.child.exitCode, null, '进程 A 在 B 跑完后应仍在等待')
})

/* ========================================================================== */
/* 进程 A：放行 rename（旧名 → 新名），与 B 先写的新族行合并                     */
/* ========================================================================== */

await check('S7-3 进程 A 放行后 rename：3 条旧行迁入新族、与 B 先写的新族行合并', async () => {
  const oldFamilyId = familyRegistry()[0].id
  fs.writeFileSync(BARRIER, 'go', 'utf8')
  const finished = await aRun.done
  assert.equal(finished.code, 0, `进程 A 退出码不对：${finished.code}；stderr=${finished.err.slice(-800)}`)
  aPayload = childPayload(finished)
  aPid = aPayload.pid
  assert.notEqual(aPid, process.pid, '进程 A 不该是测试进程自己')
  assert.notEqual(aPid, bPid, 'A 与 B 应是两个独立进程')

  const receipt = resultOf(aPayload, 'a-rename')
  assert.equal(receipt.action, 'rename', `rename 回执不对：${JSON.stringify(receipt)}`)
  assert.equal(norm(receipt.target), FAMILY_NEW, `rename 目标不对：${JSON.stringify(receipt)}`)
  assert.deepEqual((receipt.sources || []).map(norm), [FAMILY_OLD], `rename 来源不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 3, `rename 应改 3 条旧行：${JSON.stringify(receipt)}`)
  assert.equal(receipt.merged, true, `目标族已有 B 先写的行，rename 回执应标 merged:true：${JSON.stringify(receipt)}`)

  assert.equal(visibleRows().length, 4, `rename 后总行数应仍 4 条：${visibleRows().length}`)
  assert.equal(rowsOfFamily(FAMILY_OLD).length, 0, `rename 后不该有行还挂旧族：${JSON.stringify(visibleRows().filter((row) => norm(row.family) === FAMILY_OLD).map((row) => row.id))}`)
  assert.equal(rowsOfFamily(FAMILY_NEW).length, 4, `rename 后新族应 4 条：${rowsOfFamily(FAMILY_NEW).length}`)

  const registry = familyRegistry()
  assert.equal(registry.length, 1, `rename 后注册表应 1 条：${JSON.stringify(registry)}`)
  assert.equal(norm(registry[0].name), FAMILY_NEW, `rename 后注册表族名不对：${JSON.stringify(registry)}`)
  assert.equal(registry[0].id, oldFamilyId, `rename 应保留族 id：${registry[0].id} ≠ ${oldFamilyId}`)
  assert.ok(Array.isArray(registry[0].retired) && registry[0].retired.map(norm).includes(FAMILY_OLD),
    `旧名应退休到新族的 retired（旧名仍可解析、不复活）：${JSON.stringify(registry[0])}`)

  for (const name of [DIR_CONTRACT, DIR_REGRESSION]) {
    assert.equal(norm(directionEntry(name).family), FAMILY_NEW, `方向「${name}」没迁到新族：${JSON.stringify(directionEntry(name))}`)
  }
  assert.equal(directionEntries().filter((item) => norm(item.family) === FAMILY_OLD).length, 0, '还有方向挂在旧族名下')
  assert.deepEqual(createdFamilies(), [FAMILY_NEW], `_created-families.json 应只剩新族：${JSON.stringify(createdFamilies())}`)

  assert.deepEqual(shardFiles().filter((name) => name.startsWith(`${FAMILY_OLD}~`)), [], `library 还有旧族分片：${JSON.stringify(shardFiles())}`)
  assert.ok(shardFiles().some((name) => name.startsWith(`${FAMILY_NEW}~`)), `library 没有新族分片：${JSON.stringify(shardFiles())}`)
  assert.equal(manifestJson().layout, 'family-flat', 'rename 后布局不是 family-flat')
  const buckets = (manifestJson().buckets || []).map((item) => `${norm(item.family)}:${item.count}`)
  assert.deepEqual(buckets, [`${FAMILY_NEW}:4`], `rename 后 manifest.buckets 不对：${JSON.stringify(buckets)}`)

  // B 改名之前写下的新族那条必须原样保留（交错写不能丢行）。
  const bNewId = resultOf(bPayload, 'b-new').id
  const kept = rowById(bNewId)
  assert.ok(kept !== undefined, `B 改名之前写的新族行被 rename 弄丢了：${bNewId}`)
  assert.equal(norm(kept.family), FAMILY_NEW, `B 写的新族行族名被改了：${JSON.stringify(kept.family)}`)
})

/* ========================================================================== */
/* 进程 C：改名之后冷启动，旧名/新名/旧名+旧方向各一笔                          */
/* ========================================================================== */

await check('S7-4 进程 C 冷启动：旧名一条（拒或并入新族）、新名一条、旧名+旧方向一条（必拒）', async () => {
  const run = runChild([
    {
      label: 'c-old',
      tool: 'engram_record',
      args: {
        intent: '改名之后仍用旧族名记一条',
        action: '改名之后用旧族名落一条不带方向的普通经验',
        outcome: 'success',
        family: FAMILY_OLD,
        typeName: '开发',
      },
    },
    {
      label: 'c-new',
      tool: 'engram_record',
      args: {
        intent: '改名之后用新族名记一条带回归断言的',
        action: '改名之后在新族名下按回归断言补一条经验',
        outcome: 'success',
        family: FAMILY_NEW,
        context: [DIR_REGRESSION],
        typeName: '开发',
      },
    },
    {
      label: 'c-old-dir',
      tool: 'engram_record',
      args: {
        intent: '改名之后误用旧族名配旧方向',
        action: '改名之后按契约断言写断言（旧族名）',
        outcome: 'success',
        family: FAMILY_OLD,
        context: [DIR_CONTRACT],
        typeName: '开发',
      },
    },
  ], '进程C')
  const finished = await run.done
  assert.equal(finished.code, 0, `进程 C 退出码不对：${finished.code}；stderr=${finished.err.slice(-800)}`)
  cPayload = childPayload(finished)
  cPid = cPayload.pid
  assert.notEqual(cPid, process.pid, '进程 C 不该是测试进程自己')

  const before = 4
  const cOld = resultOf(cPayload, 'c-old')
  if (cOld && cOld.skipped === true) {
    assert.ok(String(cOld.reason || '').trim() !== '', `C 旧名被拒但没给 reason：${JSON.stringify(cOld)}`)
    assert.equal(visibleRows().length, before, 'C 旧名被拒后不该新增行')
  } else {
    const receipt = expectAdded(cOld, 'C·旧名(无方向)')
    const row = rowById(receipt.id)
    assert.ok(row !== undefined, 'C 旧名记录回执有 id 但没落库')
    assert.equal(norm(row.family), FAMILY_NEW, `旧名记录并入新族失败，行族=${JSON.stringify(row.family)}`)
  }

  const cNew = expectAdded(resultOf(cPayload, 'c-new'), 'C·新名+回归断言')
  assert.deepEqual(cNew.tags, [DIR_REGRESSION], `C 新名记录的 tags 不对：${JSON.stringify(cNew.tags)}`)
  assert.equal(norm(rowById(cNew.id).family), FAMILY_NEW, `C 新名记录族不对：${JSON.stringify(rowById(cNew.id))}`)

  const skipped = expectSkipped(resultOf(cPayload, 'c-old-dir'), 'C·旧名+旧方向')
  assert.match(String(skipped.reason), /不符/u, `旧名+旧方向拒绝文案应说明族不符：${skipped.reason}`)
  assert.ok(String(skipped.reason).includes(FAMILY_NEW), `拒绝文案应点出方向现在属于新族「${FAMILY_NEW}」：${skipped.reason}`)

  rowsAfterC = visibleRows().length
  assert.ok(rowsAfterC === 5 || rowsAfterC === 6, `C 之后行数应 5（旧名被拒）或 6（旧名并入）：${rowsAfterC}`)
  assert.equal(rowsOfFamily(FAMILY_OLD).length, 0, `C 之后仍有行挂旧族：${JSON.stringify(visibleRows().filter((row) => norm(row.family) === FAMILY_OLD).map((row) => row.id))}`)
  assert.equal(rowsOfFamily(FAMILY_NEW).length, rowsAfterC, 'C 之后所有行都应在当前族')
})

await check('S7-5 C 之后：族清单只有新族、方向全部归新族、行上无跨族方向', async () => {
  const counts = familyCounts()
  assert.deepEqual([...counts.keys()], [FAMILY_NEW], `族清单应只有新族：${JSON.stringify([...counts])}`)
  assert.equal(counts.get(FAMILY_NEW), rowsAfterC, `新族计数不对：${JSON.stringify([...counts])}`)
  assert.deepEqual(familyNames(), [FAMILY_NEW], `families.json 应只有新族：${JSON.stringify(familyNames())}`)

  const owners = directionOwnerMap()
  assert.deepEqual([...owners.keys()].sort(), [DIR_CONTRACT, DIR_REGRESSION].sort(), `方向词表不对：${JSON.stringify([...owners])}`)
  for (const [name, family] of owners) assert.equal(family, FAMILY_NEW, `方向「${name}」归属族不是新族：${family}`)
  for (const row of visibleRows()) {
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      if (!owners.has(tag)) continue
      assert.equal(owners.get(tag), norm(row.family), `行 ${row.id} 的方向「${tag}」属于 ${owners.get(tag)}，却不属于本行族 ${norm(row.family)}`)
    }
  }
  assert.equal(manifestJson().layout, 'family-flat', 'C 之后布局不是 family-flat')
})

/* ========================================================================== */
/* 进程 D：engram_object 用旧名/新名、show 解析新族                                */
/* ========================================================================== */

await check('S7-6 进程 D 冷启动：对象链旧名/新名各一步，show 解析成新族名', async () => {
  const run = runChild([
    {
      label: 'd-create',
      tool: 'engram_object',
      args: {
        action: 'create',
        object: OBJECT_MAIN,
        note: '改名之后用旧名/新名各写一步',
        chain: [
          { family: FAMILY_OLD, note: '旧族名步（不带方向）' },
          { family: FAMILY_NEW, direction: DIR_CONTRACT, note: '新族名步（带契约断言）' },
        ],
      },
    },
    { label: 'd-show', tool: 'engram_object', args: { action: 'show', object: OBJECT_MAIN } },
    {
      label: 'd-cross',
      tool: 'engram_object',
      args: { action: 'create', object: OBJECT_CROSS, chain: [{ family: FAMILY_OLD, direction: DIR_CONTRACT }] },
    },
  ], '进程D')
  const finished = await run.done
  assert.equal(finished.code, 0, `进程 D 退出码不对：${finished.code}；stderr=${finished.err.slice(-800)}`)
  dPayload = childPayload(finished)
  dPid = dPayload.pid
  assert.notEqual(dPid, process.pid, '进程 D 不该是测试进程自己')
  // A 与 B 在时间上重叠（A 一直活着），它们的 pid 必须不同，证明是两个真进程。
  assert.notEqual(aPid, bPid, 'A 与 B 应是两个独立进程（A 在 B 运行期间一直存活）')

  const created = resultOf(dPayload, 'd-create')
  assert.equal(created.action, 'create', `对象创建回执不对：${JSON.stringify(created)}`)
  assert.equal(created.steps, 2, `对象应有 2 步：${JSON.stringify(created)}`)
  assert.match(String(created.id), /^ob_/u, `对象 id 形态不对：${JSON.stringify(created)}`)

  const shown = resultOf(dPayload, 'd-show')
  const steps = shown.chains[0].steps
  assert.equal(steps.length, 2, `show 应看到 2 步：${JSON.stringify(steps)}`)
  for (const step of steps) {
    assert.notEqual(step.family, '(族已删除)', `对象步解析不到族：${JSON.stringify(step)}`)
    assert.equal(norm(step.family), FAMILY_NEW, `对象步没解析成新族名：${JSON.stringify(step)}`)
  }
  assert.equal(steps[0].direction, undefined, `旧名步没给方向，不该凭空多出方向：${JSON.stringify(steps[0])}`)
  assert.equal(steps[1].direction, DIR_CONTRACT, `新名步的方向丢了：${JSON.stringify(steps[1])}`)

  // 旧名 + 旧方向在对象链上同样不许跨族：要么明确拒，要么解析成新族且方向归新族。
  const cross = rawResult(dPayload, 'd-cross')
  if (cross.ok === false) {
    assert.match(String(cross.error), /不属于|不能用于|不符/u, `旧名+旧方向被拒但文案没说族不符：${cross.error}`)
  } else {
    const view = callInProcess('engram_object', { action: 'show', object: OBJECT_CROSS })
    assert.equal(norm(view.chains[0].steps[0].family), FAMILY_NEW, `旧名+旧方向被接受后没解析成新族：${JSON.stringify(view)}`)
  }

  // 落盘对象：两个对象（若旧名+旧方向被接受）；所有步的族 id 必须指向新族 id。
  const newFamilyId = familyRegistry().find((item) => norm(item.name) === FAMILY_NEW).id
  const expectedObjects = cross.ok === false ? 1 : 2
  assert.equal(objectsOnDisk().length, expectedObjects, `对象库应有 ${expectedObjects} 个对象：${JSON.stringify(objectsOnDisk().map((item) => item.object))}`)
  for (const object of objectsOnDisk()) {
    for (const chain of object.chains) {
      for (const step of chain.steps) {
        assert.equal(step.familyId, newFamilyId, `对象「${object.object}」的步没指向新族 id：${JSON.stringify(step)}`)
      }
    }
  }

  const listed = callInProcess('engram_object', { action: 'list' })
  const mainItem = listed.objects.find((item) => norm(item.object) === norm(OBJECT_MAIN))
  assert.ok(mainItem !== undefined, `对象清单里没有主对象：${JSON.stringify(listed.objects)}`)
  assert.deepEqual((mainItem.families || []).map(norm), [FAMILY_NEW], `对象清单里的族没解析成新族：${JSON.stringify(mainItem.families)}`)
})

/* ========================================================================== */
/* 进程 E（本测试进程）：按新族召回 + 旧族名报错 + 全面对账                     */
/* ========================================================================== */

await check('S7-7 收尾 engram_recall 按新族取：条数/候选族/方向全部对得上', async () => {
  const reply = callInProcess('engram_recall', { family: FAMILY_NEW, limit: 8 })
  assert.equal(reply.mode, 'family', `召回 mode 不对：${JSON.stringify(reply.mode)}`)
  assert.equal(norm(reply.family), FAMILY_NEW, `召回族名不对：${JSON.stringify(reply.family)}`)
  assert.equal(reply.count, rowsAfterC, `新族召回条数不对：期望 ${rowsAfterC}，实际 ${reply.count}`)
  assert.equal((reply.candidates || []).length, rowsAfterC, `<=8 条应全给候选：${(reply.candidates || []).length}`)
  const owners = directionOwnerMap()
  for (const candidate of reply.candidates || []) {
    assert.equal(norm(candidate.family), FAMILY_NEW, `候选丢了/错了 family：${JSON.stringify(candidate)}`)
    for (const tag of Array.isArray(candidate.context) ? candidate.context : []) {
      if (!owners.has(tag)) continue
      assert.equal(owners.get(tag), FAMILY_NEW, `候选「${candidate.id}」的方向「${tag}」不属于新族：${owners.get(tag)}`)
    }
  }
  assert.ok((reply.candidates || []).some((item) => (item.context || []).includes(DIR_CONTRACT)), '召回候选里应能看到 契约断言')
  assert.ok((reply.candidates || []).some((item) => (item.context || []).includes(DIR_REGRESSION)), '召回候选里应能看到 回归断言')
})

await check('S7-8 旧族名按族取明确报「没有这个族」（旧分片不复活）', async () => {
  const thrown = expectThrows('按旧族名召回', () => callInProcess('engram_recall', { family: FAMILY_OLD, limit: 8 }), /没有这个族/u)
  assert.ok(String(thrown.message).includes(FAMILY_OLD), `报错应点出旧族名：${thrown.message}`)
})

await check('S7-9 收尾对账：无幽灵旧族（族表/注册表/创建表/索引/manifest/分片全无旧名）', async () => {
  const current = new Set(visibleRows().map((row) => norm(row.family)))
  assert.deepEqual([...current].sort(), [FAMILY_NEW].sort(), `当前族集合不对：${JSON.stringify([...current])}`)

  assert.deepEqual([...familyCounts().keys()].sort(), [FAMILY_NEW].sort(), `可见族清单有幽灵族：${JSON.stringify([...familyCounts()])}`)
  assert.deepEqual(familyNames().sort(), [FAMILY_NEW].sort(), `families.json 有幽灵族/缺族：${JSON.stringify(familyNames())}`)
  assert.deepEqual(createdFamilies().sort(), [FAMILY_NEW].sort(), `_created-families.json 有幽灵族/缺族：${JSON.stringify(createdFamilies())}`)

  const index = indexJson()
  assert.equal(index.total, rowsAfterC, `_index.json total 不对：${JSON.stringify(index)}`)
  assert.equal(index.unfiled, 0, `_index.json 有未分族：${index.unfiled}`)
  const indexFamilies = [...new Set((index.families || []).map((item) => norm(item.family)))].sort()
  assert.deepEqual(indexFamilies, [FAMILY_NEW].sort(), `_index.json 族清单不对：${JSON.stringify(index.families)}`)

  const manifest = manifestJson()
  assert.equal(manifest.layout, 'family-flat', `收尾布局不是 family-flat：${JSON.stringify(manifest.layout)}`)
  const buckets = (manifest.buckets || [])
  assert.equal(buckets.length, 1, `flat 单族应只有 1 个 bucket：${JSON.stringify(buckets)}`)
  assert.equal(norm(buckets[0].family), FAMILY_NEW, `bucket 族名不对：${JSON.stringify(buckets[0])}`)
  assert.equal(buckets[0].count, rowsAfterC, `bucket count 不对：${JSON.stringify(buckets[0])}`)
  assert.equal((manifest.buckets || []).some((item) => norm(item.family) === FAMILY_OLD), false, `manifest.buckets 还有旧族：${JSON.stringify(manifest.buckets)}`)

  assert.deepEqual(shardFiles().filter((name) => name.startsWith(`${FAMILY_OLD}~`)), [], `library 还有旧族分片：${JSON.stringify(shardFiles())}`)
  assert.equal(shardFiles().every((name) => name.startsWith(`${FAMILY_NEW}~`)), true, `library 有来历不明的分片：${JSON.stringify(shardFiles())}`)
  assert.equal(fs.existsSync(path.join(dataDir, 'buckets')), false, 'flat 库不该出现 buckets/')
  const librarySubdirs = fs.readdirSync(path.join(dataDir, 'library'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  assert.deepEqual(librarySubdirs, [], `flat 布局不该有类型子目录：${JSON.stringify(librarySubdirs)}`)

  assert.equal(physicalLineCount(), rowsAfterC, `物理行数 ${physicalLineCount()} ≠ 可见行 ${rowsAfterC}`)
  const ids = visibleRows().map((row) => row.id)
  assert.equal(new Set(ids).size, ids.length, '收尾有重复经验 id（交错写重复落行）')
})

await check('S7-10 收尾对账：无跨族方向（行 + 对象步）', async () => {
  const owners = directionOwnerMap()
  assert.deepEqual([...owners.keys()].sort(), [DIR_CONTRACT, DIR_REGRESSION].sort(), `方向词表被污染：${JSON.stringify([...owners])}`)
  for (const [name, family] of owners) assert.equal(family, FAMILY_NEW, `方向「${name}」归属族不是新族：${family}`)

  for (const row of visibleRows()) {
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      if (!owners.has(tag)) continue
      assert.equal(owners.get(tag), norm(row.family), `行 ${row.id} 的方向「${tag}」属于 ${owners.get(tag)}，不属于本行族 ${norm(row.family)}`)
    }
  }

  for (const object of objectsOnDisk()) {
    const shown = callInProcess('engram_object', { action: 'show', object: object.id })
    const walk = (steps) => {
      for (const step of Array.isArray(steps) ? steps : []) {
        assert.ok(step.family !== '(族已删除)', `对象「${object.object}」有步解析不到族：${JSON.stringify(step)}`)
        assert.equal(norm(step.family), FAMILY_NEW, `对象「${object.object}」的步族不是新族：${JSON.stringify(step)}`)
        if (step.direction !== undefined) {
          assert.equal(owners.get(step.direction), norm(step.family), `对象「${object.object}」步方向「${step.direction}」跨族：${JSON.stringify(step)}`)
        }
        for (const branch of Array.isArray(step.branches) ? step.branches : []) walk(branch.steps)
      }
    }
    for (const chain of shown.chains) walk(chain.steps)
  }
})

await check('S7-11 收尾复核：本进程用旧族名再记一条，不复活旧族（拒或并入新族）', async () => {
  const before = visibleRows().length
  const beforeFamilies = [...familyCounts().keys()].sort()
  const receipt = callInProcess('engram_record', {
    intent: '收尾时用旧族名再记一条不带方向的',
    action: '收尾时用旧族名落一条没有方向的普通经验',
    outcome: 'success',
    family: FAMILY_OLD,
    typeName: '开发',
  })
  const after = visibleRows().length
  const afterFamilies = [...familyCounts().keys()].sort()

  assert.equal(afterFamilies.includes(FAMILY_OLD), false,
    `旧族名「${FAMILY_OLD}」被复活成幽灵族（回执：${JSON.stringify(receipt)}；族清单 ${JSON.stringify(afterFamilies)}）`)
  assert.deepEqual(afterFamilies, beforeFamilies, `旧族名不该引入新族名：${JSON.stringify(beforeFamilies)} → ${JSON.stringify(afterFamilies)}`)

  if (receipt && receipt.skipped === true) {
    assert.equal(after, before, '被拒后行数变了')
    assert.ok(String(receipt.reason || '').trim() !== '', '被拒但没给 reason')
  } else {
    assert.equal(after, before + 1, '并入新族后应新增 1 行')
    const row = rowById(receipt.id)
    assert.ok(row !== undefined, '回执有 id 但行没落库')
    assert.equal(norm(row.family), FAMILY_NEW, `并入新族后行族不对：${JSON.stringify(row.family)}`)
  }
  assert.equal(rowsOfFamily(FAMILY_OLD).length, 0, '收尾复核后仍有行挂旧族')

  // 召回条数与最终可见行数一致（旧名无论拒/并，都不能让新族分片与行数脱节）。
  const reply = callInProcess('engram_recall', { family: FAMILY_NEW, limit: 8 })
  assert.equal(reply.count, after, `按新族召回 ${reply.count} 条 ≠ 可见行 ${after} 条`)
  for (const candidate of reply.candidates || []) assert.equal(norm(candidate.family), FAMILY_NEW, `最终候选丢了 family：${JSON.stringify(candidate)}`)
})

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log('')
console.log(`PASS: ${passed} FAIL: ${failed}`)
if (failures.length > 0) {
  console.log('失败明细：')
  for (const item of failures) console.log(`- ${item.name} | ${item.detail}`)
  console.log(`临时数据目录（保留排查）：${dataDir}`)
} else {
  fs.rmSync(base, { recursive: true, force: true })
}
process.exitCode = failed > 0 ? 1 : 0
