/**
 * 0.38 记录链路与对象记录 · 第 6 轮「模拟真实使用」测试（S6）
 *
 * 命题：**一个真实开发者的一周**。模型不是做一次性功能验证，而是像真实宿主里那样：
 * 周一建族登记方向、每天记 2–4 条、周三改名、周四合并、周五整理对象与被指派的经验；
 * 每天收尾都按族取回当天那族，并让自动记录（config 打开时）走「多步→对象、单步→经验」。
 *
 *  周一：engram_family create 写断言/跑校验；各记一条锚点后 engram_type label 登记方向
 *        （写断言→契约断言/回归断言/探针先行；跑校验→分母口径/回执对账），
 *        再各记一条带方向的经验（共 4 条）。收尾：engram_recall({family}) 候选带 family+方向；
 *        buildAutoObject / buildAutoRecord 先空跑（多步→对象、单步→经验）。
 *  周二：补记 写断言/回归断言、跑校验/回执对账；新建 改代码（登记方向）与 跑探针（给自动记录备的族）；
 *        造 3 步对象（每步=方向+族）→ append 一步 → 给 failed 步挂分支；
 *        createAutoRecorder（config 打开）真跑一遍：3 次交付→自动对象、1 次交付→自动经验。
 *  周三：把 tag-registry.json 写坏 → engram_family rename 被明确拒、库不动；
 *        修复词表后 rename 写断言→断言编排：行/方向/族 id/分片一起走；
 *        旧族名 + 旧方向记不进去、旧族名也登不了方向；新族名下记 2 条。收尾按新族取回。
 *  周四：engram_family merge 跑校验→断言编排：方向跟过去、旧族按族取明确报错；
 *        外部进程改词表但**保持 mtime 不变**（内容指纹变了）→ 长驻进程按内容重载，
 *        新登记的方向当场可用于对象补步。
 *  周五：engram_family assign 把 断言编排 的经验指派到 改代码：跨族方向被摘（并应有提示）；
 *        改名后的对象 engram_object show 解析出新族名；自动记录再跑一遍多步→对象、单步→经验；
 *        autoRecord 关闭时零副作用；收尾对账：无跨族方向、无幽灵族、无未分族、对象链可展示。
 *  收尾探测：①「同族既有手动(type=开发)又有自动(type=未分类)记录」这一真实组合会不会把分片写坏；
 *        ②旧族名 + 旧方向记不进去；③旧族名（不带方向）不该把旧族复活成新族。
 *
 * 硬约束：只读 kernel/client 代码，只写本测试文件；夹具只用 mkdtemp 造的临时目录（.exp），
 * 绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；不 push / 不安装 / 不重启。
 *
 * Run: node kernel/tests/iter-038-r6-s6.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { readStore } from '../store.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
import { directionFamilyOf, directionsOfFamily, readTagOverrides } from '../tag-registry.js'
import { normalizeFamilyName } from '../family-name.js'
import { buildAutoObject, buildAutoRecord, classifyAutoTurn, createAutoRecorder } from '../auto-record.js'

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
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 与插件首次启动同一条初始化路径（绝不碰真实库）          */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

function makeFixture(prefix) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动做的同一件事
  const tools = buildTools((definition) => definition, { dataDir })
  const toolOf = (name) => {
    const tool = tools.find((item) => item.name === name)
    if (tool === undefined) throw new Error(`工具不存在：${name}`)
    return tool
  }
  return {
    base,
    dataDir,
    tools,
    toolOf,
    call: (name, args, exec) => toolOf(name).execute(args, exec),
    sessionsRoot: path.join(base, 'sessions'),
  }
}

let main = null
try {
  main = makeFixture('iter-038-r6-s6-')
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call, toolOf, sessionsRoot } = main

/* -------------------------------------------------------------------------- */
/* 读盘辅助                                                                     */
/* -------------------------------------------------------------------------- */

const norm = (value) => normalizeFamilyName(value)
const visibleRowsOf = (dir) => (readStore(dir).experiences || [])
  .filter((row) => row !== null && typeof row === 'object' && !row.deleted_at && !row.superseded_by && !row.retired_at)
const visibleRows = () => visibleRowsOf(dataDir)
const rowById = (id) => (readStore(dataDir).experiences || []).find((row) => row.id === id)
const rowsOfFamily = (family) => visibleRows().filter((row) => norm(row.family) === norm(family))
const directionEntries = () => readTagOverrides(dataDir).filter((item) => item.facet === 'direction')
const directionEntry = (name) => directionEntries().find((item) => item.name === name)
const familyNames = () => readFamilyRegistry(dataDir).map((item) => norm(item.name))
const familyRegistry = () => readFamilyRegistry(dataDir)
const objectsOnDisk = () => readObjects(dataDir)
const objectByName = (name) => objectsOnDisk().find((item) => norm(item.object) === norm(name))
const libraryDir = () => path.join(dataDir, 'library')
const libraryFiles = () => fs.readdirSync(libraryDir())
const indexJson = () => JSON.parse(fs.readFileSync(path.join(libraryDir(), '_index.json'), 'utf8'))
const manifestJson = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
const tagRegistryFile = () => path.join(dataDir, 'tag-registry.json')
const createdFamilies = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(libraryDir(), '_created-families.json'), 'utf8'))
    return Array.isArray(parsed && parsed.created) ? parsed.created.map(norm) : []
  } catch {
    return []
  }
}
const familyCounts = () => {
  const map = new Map()
  for (const item of call('engram_family', { action: 'list' }).families || []) map.set(norm(item.family), item.count)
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

const recallFamily = (family, options = {}) => call('engram_recall', { family, limit: 8, ...options })

/** 按族取回的候选必须带 family；候选上的方向必须属于该族。 */
function assertFamilyCandidates(reply, family, label) {
  assert.equal(reply.mode, 'family', `${label} 召回 mode 不对：${JSON.stringify(reply.mode)}`)
  assert.equal(norm(reply.family), norm(family), `${label} 召回族名不对：${JSON.stringify(reply.family)}`)
  for (const candidate of reply.candidates || []) {
    assert.equal(norm(candidate.family), norm(family), `${label} 候选丢了/错了 family：${JSON.stringify(candidate)}`)
    for (const tag of Array.isArray(candidate.context) ? candidate.context : []) {
      const dirFamily = directionFamilyOf(tag)
      if (dirFamily === null || dirFamily === '') continue
      assert.equal(norm(dirFamily), norm(family), `${label} 候选「${candidate.id}」的方向「${tag}」不属于本族：${dirFamily}`)
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 自动记录夹具：临时会话文件 + createAutoRecorder 真跑一遍                     */
/* -------------------------------------------------------------------------- */

function writeSession(fixture, sessionId, text) {
  const dir = path.join(fixture.sessionsRoot, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  const events = [
    { type: 'session', cwd: 'C:\\ws\\r6' },
    { type: 'user/message', data: { content: [{ type: 'text', text }] } },
    { type: 'assistant/message', data: { turn: 1 } },
  ]
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

/**
 * 跑一个「回合」：把这一回合的工具序列喂给 createAutoRecorder，再触发回合收尾。
 * @returns {Promise<string[]>} audit 行（确认走的是 auto-object 还是 auto-record）
 */
async function runAutoTurn(fixture, { sessionId, intent, tools, autoRecord = true, objectMinSteps = 3 }) {
  writeSession(fixture, sessionId, intent)
  const audit = []
  const recorder = createAutoRecorder({
    config: { autoRecord, autoRecordObjectMinSteps: objectMinSteps, sessionsRoot: fixture.sessionsRoot },
    record: fixture.toolOf('engram_record'),
    object: fixture.toolOf('engram_object'),
    audit: (_config, line) => { audit.push(String(line)) },
  })
  for (const item of tools) {
    recorder.onToolResult({ agent: { id: sessionId }, name: item.name, arguments: item.args || {} }, { isError: item.isError === true })
  }
  await recorder.onTurnStopping({ agent: { id: sessionId }, turn: 1 })
  return audit
}

const writeCall = (file) => ({ name: 'write', args: { path: `kernel/tests/${file}` } })

/* -------------------------------------------------------------------------- */
/* 场景常量                                                                     */
/* -------------------------------------------------------------------------- */

const FAMILY_A = '写断言' // 周一建，周三改名
const FAMILY_NEW = '断言编排' // 周三后的名字
const FAMILY_RUN = '跑校验' // 周一建，周四合并进 FAMILY_NEW
const FAMILY_CODE = '改代码' // 周二建
const FAMILY_AUTO = '跑探针' // 周二建：给自动记录备的族（自动记录推出来的族要能直接落）
const DIR_CONTRACT = '契约断言'
const DIR_REGRESSION = '回归断言'
const DIR_PROBE = '探针先行'
const DIR_DENOM = '分母口径'
const DIR_RECEIPT = '回执对账'
const DIR_CODE_SPLIT = '重构拆分'
const DIR_CODE_EXTRACT = '抽公共函数'
const DIR_EXTERNAL = '复现步骤' // 周四由外部进程写进词表（同 mtime）
const OBJECT_MAIN = '迭代038-R6-断言编排流程'
const AUTO_OBJECT_INTENT = '给改代码补三个小工具文件'
const AUTO_RECORD_INTENT = '给辅助文件补一版实现'
const FRIDAY_OBJECT_INTENT = '给改代码补三个收尾脚本'
const FRIDAY_RECORD_INTENT = '给收尾探针文件补一版实现'

const record = (args) => call('engram_record', args)

let familyAId = ''
let familyRunId = ''
let anchorAId = ''
let anchorRunId = ''
let anchorCodeId = ''
let contractRowId = ''

/* ========================================================================== */
/* 周一前：夹具隔离 + 干净临时库                                                */
/* ========================================================================== */

await check('周一-0a 夹具隔离：临时数据目录，不指向真实库 .exp', async () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep), `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

await check('周一-0b 全新临时库：没有动作族、没有方向、没有对象、没有经验行', async () => {
  assert.deepEqual(call('engram_family', { action: 'list' }).families, [], '新库不该有族')
  assert.deepEqual(directionEntries(), [], '新库不该有方向')
  assert.deepEqual(familyNames(), [], '新库不该有族注册表')
  assert.deepEqual(objectsOnDisk(), [], '新库不该有对象')
  assert.deepEqual(visibleRows(), [], '新库不该有经验行')
})

/* ========================================================================== */
/* 周一：建族、登记方向、记 4 条、收尾按族取回                                  */
/* ========================================================================== */

await check('周一-1a engram_family create 写断言/跑校验：登记成功且拿到稳定族 id', async () => {
  const a = call('engram_family', { action: 'create', family: FAMILY_A })
  assert.equal(a.created, true, `写断言 应报 created:true：${JSON.stringify(a)}`)
  assert.equal(norm(a.family), FAMILY_A)
  const b = call('engram_family', { action: 'create', family: FAMILY_RUN })
  assert.equal(b.created, true, `跑校验 应报 created:true：${JSON.stringify(b)}`)
  const registry = familyRegistry()
  const entryA = registry.find((item) => norm(item.name) === FAMILY_A)
  const entryRun = registry.find((item) => norm(item.name) === FAMILY_RUN)
  assert.ok(entryA !== undefined && entryRun !== undefined, `两族没进 families.json：${JSON.stringify(registry)}`)
  assert.match(String(entryA.id), /^fm_/u, `写断言 id 形态不对：${JSON.stringify(entryA)}`)
  assert.match(String(entryRun.id), /^fm_/u, `跑校验 id 形态不对：${JSON.stringify(entryRun)}`)
  familyAId = entryA.id
  familyRunId = entryRun.id
  assert.deepEqual([...familyCounts().keys()].sort(), [FAMILY_A, FAMILY_RUN].sort(), '空族应可见（count=0）')
})

await check('周一-1b 写断言锚点经验：added、落 写断言、不报 tagWarning', async () => {
  const receipt = expectAdded(record({
    intent: '按方向写断言前先落一条锚点经验',
    action: '先记一条写断言锚点经验：明确这条属于哪个族',
    outcome: 'success',
    family: FAMILY_A,
    typeName: '开发',
  }), '写断言锚点')
  anchorAId = receipt.id
  const row = rowById(receipt.id)
  assert.ok(row !== undefined, '锚点行没落盘')
  assert.equal(norm(row.family), FAMILY_A, `锚点行族不对：${JSON.stringify(row.family)}`)
  assert.equal(receipt.tagWarning, undefined, `有族却报了 tagWarning：${receipt.tagWarning}`)
})

await check('周一-1c engram_type label 登记写断言 3 个方向（facet=direction + family）', async () => {
  const receipt = call('engram_type', {
    action: 'label',
    id: anchorAId,
    labels: [DIR_CONTRACT, DIR_REGRESSION, DIR_PROBE],
    facet: 'direction',
    family: FAMILY_A,
    tagDescription: '写断言族内的场景方向',
  })
  assert.equal(receipt.action, 'label', `回执 action 不对：${JSON.stringify(receipt)}`)
  const entries = directionEntries().filter((item) => norm(item.family) === FAMILY_A)
  assert.deepEqual(entries.map((item) => item.name).sort(), [DIR_CONTRACT, DIR_PROBE, DIR_REGRESSION].sort(),
    `写断言 方向没落词表：${JSON.stringify(directionEntries())}`)
  for (const entry of entries) assert.equal(entry.facet, 'direction', `方向面条目 facet 不对：${JSON.stringify(entry)}`)
  assert.equal(directionEntry(DIR_CONTRACT).family, FAMILY_A, '方向没带归属族')
})

await check('周一-1d 写断言 记带方向经验：回执带方向、无 tagWarning、行族正确', async () => {
  const receipt = expectAdded(record({
    intent: '给记录链路补契约断言',
    action: '按 engram_record 契约逐字段写契约断言，覆盖 id/skipped/tags',
    outcome: 'success',
    family: FAMILY_A,
    context: [DIR_CONTRACT],
    typeName: '开发',
  }), '写断言·契约')
  contractRowId = receipt.id
  assert.deepEqual(receipt.tags, [DIR_CONTRACT], `回执方向不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(receipt.tagWarning, undefined, `带已登记方向却报 tagWarning：${receipt.tagWarning}`)
  const row = rowById(receipt.id)
  assert.equal(norm(row.family), FAMILY_A, `行族不对：${JSON.stringify(row.family)}`)
  assert.deepEqual(row.context, [DIR_CONTRACT], `行方向不对：${JSON.stringify(row.context)}`)
})

await check('周一-1e 跑校验 锚点 + 登记 2 方向 + 记 1 条分母口径', async () => {
  const anchor = expectAdded(record({
    intent: '登记跑校验方向前先落锚点',
    action: '先记一条跑校验锚点经验',
    outcome: 'success',
    family: FAMILY_RUN,
    typeName: '开发',
  }), '跑校验锚点')
  anchorRunId = anchor.id
  const labeled = call('engram_type', {
    action: 'label',
    id: anchorRunId,
    labels: [DIR_DENOM, DIR_RECEIPT],
    facet: 'direction',
    family: FAMILY_RUN,
    tagDescription: '跑校验族内的场景方向',
  })
  assert.equal(labeled.action, 'label', `登记方向回执不对：${JSON.stringify(labeled)}`)
  assert.deepEqual(directionsOfFamily(FAMILY_RUN).sort(), [DIR_DENOM, DIR_RECEIPT].sort(),
    `跑校验 方向不对：${JSON.stringify(directionsOfFamily(FAMILY_RUN))}`)
  const receipt = expectAdded(record({
    intent: '按分母口径对账测试数',
    action: '按测试分母口径统计失败数并记录口径',
    outcome: 'success',
    family: FAMILY_RUN,
    context: [DIR_DENOM],
    typeName: '开发',
  }), '跑校验·分母口径')
  assert.deepEqual(receipt.tags, [DIR_DENOM], `回执方向不对：${JSON.stringify(receipt.tags)}`)
  assert.equal(visibleRows().length, 4, `周一应记 4 条：${visibleRows().length}`)
})

await check('周一-2 收尾：engram_recall 按族取回当天族的经验，候选带 family+方向', async () => {
  const a = recallFamily(FAMILY_A)
  assert.equal(a.count, 2, `写断言 当天应有 2 条：${JSON.stringify(a.count)}`)
  assertFamilyCandidates(a, FAMILY_A, '周一 写断言')
  const candidates = a.candidates || []
  // 登记方向时 label 会把方向挂到锚点行上（同族，合法）；未挂的契约断言行也必须能看见方向。
  assert.ok(candidates.some((item) => Array.isArray(item.context) && item.context.includes(DIR_CONTRACT)),
    `写断言 候选里应能看到方向 ${DIR_CONTRACT}：${JSON.stringify(candidates)}`)
  for (const item of candidates.filter((candidate) => (candidate.context || []).includes(DIR_CONTRACT))) {
    assert.ok(Array.isArray(item.tags) && item.tags.includes(DIR_CONTRACT), '候选 tags 也应带方向')
  }

  const run = recallFamily(FAMILY_RUN)
  assert.equal(run.count, 2, `跑校验 当天应有 2 条：${JSON.stringify(run.count)}`)
  assertFamilyCandidates(run, FAMILY_RUN, '周一 跑校验')
  assert.ok((run.candidates || []).some((item) => (item.context || []).includes(DIR_DENOM)), '跑校验 候选应带 分母口径')
})

await check('周一-3 收尾：buildAutoObject / buildAutoRecord 先空跑（多步→对象、单步→经验）', async () => {
  const multi = [writeCall('r6-m-a.mjs'), writeCall('r6-m-b.mjs'), writeCall('r6-m-c.mjs')]
  const single = [writeCall('r6-m-helper.mjs')]
  assert.equal(classifyAutoTurn(multi, { objectMinSteps: 3 }), 'object', '3 次交付应判对象')
  assert.equal(classifyAutoTurn(single, { objectMinSteps: 3 }), 'experience', '1 次交付应判经验')
  const objectArgs = buildAutoObject({ sessionId: 'sess-r6-dry', turn: 1, cwd: 'C:\\ws', intent: AUTO_OBJECT_INTENT, tools: multi })
  assert.ok(objectArgs !== null, '多步应生成对象入参')
  assert.equal(objectArgs.action, 'create', `对象入参 action 不对：${JSON.stringify(objectArgs)}`)
  assert.equal(objectArgs.chain.length, 3, `对象步数不对：${JSON.stringify(objectArgs.chain)}`)
  for (const step of objectArgs.chain) assert.equal(norm(step.family), FAMILY_CODE, `对象步推导族不对：${JSON.stringify(step)}`)
  const recordArgs = buildAutoRecord({ sessionId: 'sess-r6-dry', turn: 1, cwd: 'C:\\ws', intent: AUTO_RECORD_INTENT, tools: single })
  assert.ok(recordArgs !== null, '单步应生成经验入参')
  assert.equal(recordArgs.origin, 'auto', `自动记录应标 origin=auto：${JSON.stringify(recordArgs)}`)
})

/* ========================================================================== */
/* 周二：补记、建改代码与跑探针、造 3 步对象（append/branch）、自动记录真跑一遍   */
/* ========================================================================== */

await check('周二-1 补记 写断言/回归断言 + 跑校验/回执对账', async () => {
  const regression = expectAdded(record({
    intent: '给回归修复补回归断言',
    action: '修复报错后按回归场景补回归断言并跑一遍',
    outcome: 'success',
    family: FAMILY_A,
    context: [DIR_REGRESSION],
    typeName: '开发',
  }), '写断言·回归')
  assert.deepEqual(regression.tags, [DIR_REGRESSION])
  const receipt = expectAdded(record({
    intent: '按回执对账补校验',
    action: '逐字段核对回执与落盘后再记一条回执对账经验',
    outcome: 'success',
    family: FAMILY_RUN,
    context: [DIR_RECEIPT],
    typeName: '开发',
  }), '跑校验·回执对账')
  assert.deepEqual(receipt.tags, [DIR_RECEIPT])
  assert.equal(rowsOfFamily(FAMILY_A).length, 3, `写断言 应 3 条：${rowsOfFamily(FAMILY_A).length}`)
  assert.equal(rowsOfFamily(FAMILY_RUN).length, 3, `跑校验 应 3 条：${rowsOfFamily(FAMILY_RUN).length}`)
})

await check('周二-2 新建 改代码 并登记方向，记 2 条', async () => {
  const created = call('engram_family', { action: 'create', family: FAMILY_CODE })
  assert.equal(created.created, true, `改代码 应新建：${JSON.stringify(created)}`)
  anchorCodeId = expectAdded(record({
    intent: '登记改代码方向前先落锚点',
    action: '先记一条改代码锚点经验',
    outcome: 'success',
    family: FAMILY_CODE,
    typeName: '开发',
  }), '改代码锚点').id
  const labeled = call('engram_type', {
    action: 'label',
    id: anchorCodeId,
    labels: [DIR_CODE_SPLIT, DIR_CODE_EXTRACT],
    facet: 'direction',
    family: FAMILY_CODE,
    tagDescription: '改代码族内的场景方向',
  })
  assert.equal(labeled.action, 'label', `登记改代码方向失败：${JSON.stringify(labeled)}`)
  const receipt = expectAdded(record({
    intent: '把长函数按职责重构拆分',
    action: '按职责把长函数重构拆分成小函数再逐个验证',
    outcome: 'success',
    family: FAMILY_CODE,
    context: [DIR_CODE_SPLIT],
    typeName: '开发',
  }), '改代码·重构拆分')
  assert.deepEqual(receipt.tags, [DIR_CODE_SPLIT])
  assert.equal(rowsOfFamily(FAMILY_CODE).length, 2, `改代码 应 2 条：${rowsOfFamily(FAMILY_CODE).length}`)
})

await check('周二-3 给自动记录建 跑探针 族：空族可先登记，自动记录的族能直接落', async () => {
  const created = call('engram_family', { action: 'create', family: FAMILY_AUTO })
  assert.equal(created.created, true, `跑探针 应新建：${JSON.stringify(created)}`)
  assert.ok(familyNames().includes(FAMILY_AUTO), `跑探针 没进 families.json：${JSON.stringify(familyNames())}`)
  assert.equal(familyCounts().get(FAMILY_AUTO), 0, `跑探针 现在是空族：${JSON.stringify([...familyCounts()])}`)
})

await check('周二-4 engram_object create：3 步对象，每步=族+方向；第 2 步标 failed', async () => {
  const created = call('engram_object', {
    action: 'create',
    object: OBJECT_MAIN,
    note: '这一件事：按方向把断言链走完',
    chain: [
      { family: FAMILY_A, direction: DIR_CONTRACT, note: '先写契约断言' },
      { family: FAMILY_RUN, direction: DIR_DENOM, note: '按分母口径跑一遍', outcome: 'failed' },
      { family: FAMILY_A, direction: DIR_REGRESSION, note: '把回归断言补齐' },
    ],
  })
  assert.equal(created.action, 'create', `对象创建回执不对：${JSON.stringify(created)}`)
  assert.match(String(created.id), /^ob_/u, `对象 id 形态不对：${JSON.stringify(created)}`)
  assert.equal(created.steps, 3, `对象应有 3 步：${JSON.stringify(created)}`)
  const stored = objectByName(OBJECT_MAIN)
  assert.ok(stored !== undefined, '对象没落 objects.jsonl')
  assert.equal(stored.chains.length, 1, `对象应 1 条链：${JSON.stringify(stored)}`)
  assert.equal(stored.chains[0].steps.length, 3, '链上应有 3 步')
  assert.equal(stored.chains[0].steps[1].outcome, 'failed', `第 2 步应标 failed：${JSON.stringify(stored.chains[0].steps[1])}`)
  assert.equal(directionEntry(DIR_DENOM).family, FAMILY_RUN, '对象步方向登记归属不对')
})

await check('周二-5 engram_object append：往链 1 补第 4 步（写断言/探针先行）', async () => {
  const appended = call('engram_object', {
    action: 'append',
    object: OBJECT_MAIN,
    chainIndex: 1,
    chain: [{ family: FAMILY_A, direction: DIR_PROBE, note: '探针先行再补一步' }],
  })
  assert.equal(appended.action, 'append', `append 回执不对：${JSON.stringify(appended)}`)
  assert.equal(appended.at && appended.at.stepIndex, 4, `应补到第 4 步：${JSON.stringify(appended.at)}`)
  const shown = call('engram_object', { action: 'show', object: OBJECT_MAIN })
  const steps = shown.chains[0].steps
  assert.equal(steps.length, 4, `补步后应 4 步：${JSON.stringify(steps)}`)
  assert.equal(norm(steps[3].family), FAMILY_A, `第 4 步族不对：${JSON.stringify(steps[3])}`)
  assert.equal(steps[3].direction, DIR_PROBE, `第 4 步方向不对：${JSON.stringify(steps[3])}`)
})

await check('周二-6 engram_object branch：给 failed 步挂分支（when 写具体意外）', async () => {
  const branched = call('engram_object', {
    action: 'branch',
    object: OBJECT_MAIN,
    chainIndex: 1,
    stepPath: [2],
    when: '分母口径下断言数不符：期望 3 实际 2',
    result: 'recovered',
    steps: [{ family: FAMILY_RUN, direction: DIR_RECEIPT, note: '改用回执对账定位缺的那条' }],
  })
  assert.equal(branched.action, 'branch', `branch 回执不对：${JSON.stringify(branched)}`)
  assert.equal(branched.depth, 1, `分支深度不对：${JSON.stringify(branched)}`)
  const shown = call('engram_object', { action: 'show', object: OBJECT_MAIN })
  const failedStep = shown.chains[0].steps[1]
  assert.ok(Array.isArray(failedStep.branches) && failedStep.branches.length === 1, `failed 步没挂上分支：${JSON.stringify(failedStep)}`)
  assert.equal(failedStep.branches[0].when, '分母口径下断言数不符：期望 3 实际 2', '分支 when 不对')
  assert.equal(norm(failedStep.branches[0].steps[0].family), FAMILY_RUN, '分支步骤族不对')
  assert.equal(failedStep.branches[0].steps[0].direction, DIR_RECEIPT, '分支步骤方向不对')
})

await check('周二-7 createAutoRecorder（config 打开）：3 次交付 → 自动建对象链', async () => {
  const before = objectsOnDisk().length
  const audit = await runAutoTurn(main, {
    sessionId: 'sess-r6-auto-obj',
    intent: AUTO_OBJECT_INTENT,
    tools: [writeCall('r6-a.mjs'), writeCall('r6-b.mjs'), writeCall('r6-c.mjs')],
  })
  assert.ok(audit.some((line) => line.includes('auto-object')), `多步没走对象：${JSON.stringify(audit)}`)
  assert.equal(objectsOnDisk().length, before + 1, `多步没落对象：${objectsOnDisk().map((item) => item.object).join('、')}`)
  const created = objectByName(AUTO_OBJECT_INTENT)
  assert.ok(created !== undefined, `自动对象名字不对：${JSON.stringify(objectsOnDisk().map((item) => item.object))}`)
  assert.equal(created.chains[0].steps.length, 3, `自动对象应有 3 步：${JSON.stringify(created.chains[0].steps)}`)
  const shown = call('engram_object', { action: 'show', object: AUTO_OBJECT_INTENT })
  for (const step of shown.chains[0].steps) assert.equal(norm(step.family), FAMILY_CODE, `自动对象步族不对：${JSON.stringify(step)}`)
})

await check('周二-8 createAutoRecorder（config 打开）：1 次交付 → 自动记成经验（不建对象）', async () => {
  const rowsBefore = visibleRows().length
  const objectsBefore = objectsOnDisk().length
  const audit = await runAutoTurn(main, {
    sessionId: 'sess-r6-auto-rec',
    intent: AUTO_RECORD_INTENT,
    tools: [writeCall('r6-probe.test.mjs')], // 文件名推出来的族=跑探针（自动记录不猜方向，只按动作文本推族）
  })
  assert.ok(audit.some((line) => line.includes('auto-record')), `单步没走经验：${JSON.stringify(audit)}`)
  assert.equal(visibleRows().length, rowsBefore + 1, `单步应新增 1 条经验：${visibleRows().length - rowsBefore}`)
  assert.equal(objectsOnDisk().length, objectsBefore, '单步不该建对象')
  const autoRow = visibleRows().find((row) => row.origin === 'auto')
  assert.ok(autoRow !== undefined, '自动记录行没落库')
  assert.equal(norm(autoRow.family), FAMILY_AUTO, `自动记录族推导不对：${JSON.stringify(autoRow.family)}`)
  assert.equal(rowsOfFamily(FAMILY_AUTO).length, 1, `跑探针 应 1 条：${rowsOfFamily(FAMILY_AUTO).length}`)
})

await check('周二-9 收尾：engram_recall 取回 改代码 / 跑探针，候选带 family+方向', async () => {
  const code = recallFamily(FAMILY_CODE)
  assert.equal(code.count, 2, `改代码 当天应 2 条：${JSON.stringify(code.count)}`)
  assertFamilyCandidates(code, FAMILY_CODE, '周二 改代码')
  assert.ok((code.candidates || []).some((item) => (item.context || []).includes(DIR_CODE_SPLIT)), '改代码 候选应带 重构拆分')

  const auto = recallFamily(FAMILY_AUTO)
  assert.equal(auto.count, 1, `跑探针 应 1 条：${JSON.stringify(auto.count)}`)
  assertFamilyCandidates(auto, FAMILY_AUTO, '周二 跑探针')
  assert.ok((auto.candidates || []).some((item) => String(item.intent || '') === AUTO_RECORD_INTENT),
    `跑探针 候选应是自动记录那条：${JSON.stringify(auto.candidates)}`)
})

/* ========================================================================== */
/* 周三：坏词表 → rename 被拒 → 修复后改名成功；方向跟过去；旧族不能再记         */
/* ========================================================================== */

await check('周三-1 基线：9 条经验、四族各自计数对得上', async () => {
  assert.equal(visibleRows().length, 9, `周二结束应有 9 条：${visibleRows().length}`)
  const counts = familyCounts()
  assert.equal(counts.get(FAMILY_A), 3, `写断言 应 3 条：${JSON.stringify([...counts])}`)
  assert.equal(counts.get(FAMILY_RUN), 3, `跑校验 应 3 条：${JSON.stringify([...counts])}`)
  assert.equal(counts.get(FAMILY_CODE), 2, `改代码 应 2 条：${JSON.stringify([...counts])}`)
  assert.equal(counts.get(FAMILY_AUTO), 1, `跑探针 应 1 条：${JSON.stringify([...counts])}`)
  assert.equal(directionEntries().length, 7, `方向词表应 7 条：${JSON.stringify(directionEntries().map((item) => item.name))}`)
})

await check('周三-2 词表坏成坏 JSON：engram_family rename 明确被拒，且库一点没动', async () => {
  const goodText = fs.readFileSync(tagRegistryFile(), 'utf8')
  fs.writeFileSync(tagRegistryFile(), '{ "tags": [ 坏掉的 JSON', 'utf8')
  try {
    const thrown = expectThrows('坏词表下 rename', () => call('engram_family', { action: 'rename', family: FAMILY_A, newName: FAMILY_NEW }), /词表不可读/u)
    assert.match(String(thrown.message), /先修复词表/u, `拒收文案应指路：${thrown.message}`)
  } finally {
    fs.writeFileSync(tagRegistryFile(), goodText, 'utf8') // 修好词表
  }
  assert.equal(visibleRows().length, 9, `被拒的 rename 不该动行：${visibleRows().length}`)
  for (const row of rowsOfFamily(FAMILY_A)) assert.equal(norm(row.family), FAMILY_A, '被拒后行族被改了')
  assert.ok(familyNames().includes(FAMILY_A), `被拒后 families.json 动了：${JSON.stringify(familyNames())}`)
  assert.ok(!familyNames().includes(FAMILY_NEW), `被拒后出现了新族：${JSON.stringify(familyNames())}`)
  assert.equal(directionEntries().filter((item) => norm(item.family) === FAMILY_NEW).length, 0, '被拒后方向归属被改')
})

await check('周三-3 词表修复后 rename 写断言→断言编排：行/方向/分片/创建记录一起迁', async () => {
  const receipt = call('engram_family', { action: 'rename', family: FAMILY_A, newName: FAMILY_NEW })
  assert.equal(receipt.action, 'rename', `回执不对：${JSON.stringify(receipt)}`)
  assert.equal(norm(receipt.target), FAMILY_NEW, `rename 目标不对：${JSON.stringify(receipt)}`)
  assert.deepEqual((receipt.sources || []).map(norm), [FAMILY_A], `rename 来源不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 3, `应改 3 条行：${JSON.stringify(receipt)}`)
  for (const row of visibleRows()) {
    assert.notEqual(norm(row.family), FAMILY_A, `rename 后还有行挂在旧族：${JSON.stringify(row.family)}（${row.id}）`)
  }
  assert.equal(rowsOfFamily(FAMILY_NEW).length, 3, `新族行数不对：${rowsOfFamily(FAMILY_NEW).length}`)
  for (const name of [DIR_CONTRACT, DIR_REGRESSION, DIR_PROBE]) {
    assert.equal(norm(directionEntry(name).family), FAMILY_NEW, `方向「${name}」没迁到新族：${JSON.stringify(directionEntry(name))}`)
  }
  assert.equal(directionEntries().filter((item) => norm(item.family) === FAMILY_A).length, 0, '还有方向挂在旧族名下')
  const renamed = familyRegistry().find((item) => norm(item.name) === FAMILY_NEW)
  assert.ok(renamed !== undefined, `families.json 没有新族名：${JSON.stringify(familyRegistry())}`)
  assert.equal(renamed.id, familyAId, `族 id 应保持不变：${renamed.id} ≠ ${familyAId}`)
  assert.ok(!familyNames().includes(FAMILY_A), `families.json 还有幽灵旧族：${JSON.stringify(familyNames())}`)
  assert.ok(!createdFamilies().includes(FAMILY_A), `_created-families.json 还有旧族：${JSON.stringify(createdFamilies())}`)
  assert.deepEqual(libraryFiles().filter((name) => name.startsWith(`${FAMILY_A}~`)), [], `library 还有旧族分片：${JSON.stringify(libraryFiles())}`)
  assert.ok(libraryFiles().some((name) => name.startsWith(`${FAMILY_NEW}~`)), `library 没有新族分片：${JSON.stringify(libraryFiles())}`)
})

await check('周三-4 收尾：旧族名按族取明确报「没有这个族」，新族名取得到', async () => {
  const thrown = expectThrows('旧族名按族取', () => recallFamily(FAMILY_A), /没有这个族/u)
  assert.ok(String(thrown.message).includes(FAMILY_A), `报错应点出旧族名：${thrown.message}`)
  const reply = recallFamily(FAMILY_NEW)
  assert.equal(reply.count, 3, `改名后新族应 3 条：${JSON.stringify(reply.count)}`)
  assertFamilyCandidates(reply, FAMILY_NEW, '周三 断言编排')
})

await check('周三-5 旧族名不能再登方向：engram_type label 以旧族为归属被拒，词表不变', async () => {
  const before = directionEntries().length
  const thrown = expectThrows('旧族登记方向', () => call('engram_type', {
    action: 'label',
    id: contractRowId,
    labels: ['旧族新方向R6'],
    facet: 'direction',
    family: FAMILY_A,
  }), /未登记/u)
  assert.ok(String(thrown.message).includes(FAMILY_A), `报错应点出旧族名：${thrown.message}`)
  assert.equal(directionEntries().length, before, '失败的登记不该写词表')
  assert.equal(directionEntry('旧族新方向R6'), undefined, '失败的登记在词表留了半条')
})

await check('周三-6 旧族名 + 旧方向记不进去（方向已归新族），行数不变', async () => {
  const before = visibleRows().length
  const receipt = expectSkipped(record({
    intent: '改名后仍用旧族名配旧方向',
    action: '按契约逐字段写契约断言（旧族名）',
    outcome: 'success',
    family: FAMILY_A,
    context: [DIR_CONTRACT],
    typeName: '开发',
  }), '旧族名+旧方向')
  assert.match(String(receipt.reason), /不符/u, `reason 应说明族不符：${receipt.reason}`)
  assert.ok(String(receipt.reason).includes(FAMILY_NEW), `reason 应点出方向归属的新族：${receipt.reason}`)
  assert.equal(visibleRows().length, before, '被拒的记录不该落库')
})

await check('周三-7 新族名下记 2 条（契约断言 / 探针先行），当天共 2 条', async () => {
  const first = expectAdded(record({
    intent: '改名后在新族名下补契约断言',
    action: '改名后按契约逐字段补写契约断言',
    outcome: 'success',
    family: FAMILY_NEW,
    context: [DIR_CONTRACT],
    typeName: '开发',
  }), '新族·契约断言')
  contractRowId = first.id // 周五 assign 用这条
  assert.deepEqual(first.tags, [DIR_CONTRACT])
  const second = expectAdded(record({
    intent: '改名后用探针先行验证改名链路',
    action: '先用探针验证旧方向已迁到新族，再补一条探针先行',
    outcome: 'success',
    family: FAMILY_NEW,
    context: [DIR_PROBE],
    typeName: '开发',
  }), '新族·探针先行')
  assert.deepEqual(second.tags, [DIR_PROBE])
  assert.equal(visibleRows().length, 11, `周三结束应 11 条：${visibleRows().length}`)
  assert.equal(rowsOfFamily(FAMILY_NEW).length, 5, `断言编排 应 5 条（3 迁入 + 2 新记）：${rowsOfFamily(FAMILY_NEW).length}`)
})

await check('周三-8 收尾：engram_recall 断言编排 count=5，候选全部带 family', async () => {
  const reply = recallFamily(FAMILY_NEW)
  assert.equal(reply.count, 5, `断言编排 应 5 条：${JSON.stringify(reply.count)}`)
  assertFamilyCandidates(reply, FAMILY_NEW, '周三 断言编排')
})

/* ========================================================================== */
/* 周四：merge 跑校验→断言编排；外部同 mtime 改词表能重载                        */
/* ========================================================================== */

await check('周四-1 engram_family merge 跑校验→断言编排：行/方向一起并、旧族 id 变别名', async () => {
  const receipt = call('engram_family', { action: 'merge', names: [FAMILY_RUN], newName: FAMILY_NEW })
  assert.equal(receipt.action, 'merge', `回执不对：${JSON.stringify(receipt)}`)
  assert.equal(norm(receipt.target), FAMILY_NEW, `merge 目标不对：${JSON.stringify(receipt)}`)
  assert.deepEqual((receipt.sources || []).map(norm), [FAMILY_RUN], `merge 来源不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 3, `应并 3 条行：${JSON.stringify(receipt)}`)
  assert.equal(receipt.merged, true, `目标族已有行应标 merged:true：${JSON.stringify(receipt)}`)
  assert.equal(rowsOfFamily(FAMILY_NEW).length, 8, `合并后 断言编排 应 8 条：${rowsOfFamily(FAMILY_NEW).length}`)
  for (const name of [DIR_DENOM, DIR_RECEIPT]) {
    assert.equal(norm(directionEntry(name).family), FAMILY_NEW, `方向「${name}」没跟着合并：${JSON.stringify(directionEntry(name))}`)
  }
  assert.ok(!familyNames().includes(FAMILY_RUN), `families.json 还有旧族：${JSON.stringify(familyNames())}`)
  const merged = familyRegistry().find((item) => norm(item.name) === FAMILY_NEW)
  assert.ok(Array.isArray(merged.aliases) && merged.aliases.includes(familyRunId),
    `被并族的 id 应进别名（对象步靠它解析）：${JSON.stringify(merged)}`)
  assert.ok(!createdFamilies().includes(FAMILY_RUN), `_created-families.json 还有旧族：${JSON.stringify(createdFamilies())}`)
})

await check('周四-2 旧族名按族取明确报错；旧族名 + 归并过来的方向记不进去', async () => {
  expectThrows('旧族名按族取', () => recallFamily(FAMILY_RUN), /没有这个族/u)
  const before = visibleRows().length
  const receipt = expectSkipped(record({
    intent: '合并后仍用旧族名配分母口径',
    action: '按分母口径统计失败数（旧族名）',
    outcome: 'success',
    family: FAMILY_RUN,
    context: [DIR_DENOM],
    typeName: '开发',
  }), '旧族名+分母口径')
  assert.match(String(receipt.reason), /不符/u, `reason 应说明族不符：${receipt.reason}`)
  assert.equal(visibleRows().length, before, '被拒的记录不该落库')
})

await check('周四-3 合并后旧方向在新族名下可用：记 2 条（分母口径 / 回执对账）', async () => {
  const first = expectAdded(record({
    intent: '合并后在断言编排下按分母口径复核',
    action: '合并后按分母口径复核测试分母并落一条',
    outcome: 'success',
    family: FAMILY_NEW,
    context: [DIR_DENOM],
    typeName: '开发',
  }), '断言编排·分母口径')
  assert.deepEqual(first.tags, [DIR_DENOM])
  const second = expectAdded(record({
    intent: '合并后在断言编排下按回执对账复核',
    action: '合并后逐字段核对回执与落盘补一条回执对账',
    outcome: 'success',
    family: FAMILY_NEW,
    context: [DIR_RECEIPT],
    typeName: '开发',
  }), '断言编排·回执对账')
  assert.deepEqual(second.tags, [DIR_RECEIPT])
  assert.equal(visibleRows().length, 13, `周四结束应 13 条：${visibleRows().length}`)
})

await check('周四-4 外部进程改词表但保持 mtime 不变：缓存按内容识别并重载', async () => {
  const regFile = tagRegistryFile()
  const pinned = new Date(2026, 0, 2, 3, 4, 5, 6)
  fs.utimesSync(regFile, pinned, pinned) // 先把 mtime 钉住（内容没变，不该触发重载）
  const mtimeBefore = fs.statSync(regFile).mtimeMs
  const parsed = JSON.parse(fs.readFileSync(regFile, 'utf8'))
  const tags = Array.isArray(parsed.tags) ? parsed.tags.slice() : []
  assert.ok(!tags.some((item) => item && item.name === DIR_EXTERNAL), `外部方向不该已经存在：${JSON.stringify(tags)}`)
  tags.push({ name: DIR_EXTERNAL, facet: 'direction', family: FAMILY_NEW, description: '外部进程登记（同 mtime）' })
  fs.writeFileSync(regFile, `${JSON.stringify({ ...parsed, tags }, null, 2)}\n`, 'utf8')
  fs.utimesSync(regFile, pinned, pinned) // 关键：mtime 和改之前一模一样
  const mtimeAfter = fs.statSync(regFile).mtimeMs
  assert.equal(mtimeAfter, mtimeBefore, `测试前提不成立：mtime 变了（${mtimeBefore} → ${mtimeAfter}）`)
  // 长驻进程此刻还拿着旧词表：外部方向“看不见”（证明下面的成功来自重载，而不是本来就有）
  assert.equal(directionFamilyOf(DIR_EXTERNAL), null, '缓存已提前看到外部方向，同 mtime 重载没被测到')
  // 真用一次写路径：engram_object 补步用这个外部方向——只有重载后才可能通过
  const appended = call('engram_object', {
    action: 'append',
    object: OBJECT_MAIN,
    chainIndex: 1,
    chain: [{ family: FAMILY_NEW, direction: DIR_EXTERNAL, note: '外部登记方向后补一步' }],
  })
  assert.equal(appended.action, 'append', `同 mtime 外部方向应可用：${JSON.stringify(appended)}`)
  assert.equal(norm(directionFamilyOf(DIR_EXTERNAL)), FAMILY_NEW, '词表没按内容重载（内存里仍认不出外部方向）')
  assert.ok(directionsOfFamily(FAMILY_NEW).includes(DIR_EXTERNAL), '新族方向清单里没有外部方向')
  const entry = directionEntry(DIR_EXTERNAL)
  assert.ok(entry !== undefined && norm(entry.family) === FAMILY_NEW, `外部方向没落词表：${JSON.stringify(entry)}`)
})

await check('周四-5 合并 + 改名后对象可读：show 解析出新族名，合并层标 aliasOf', async () => {
  const shown = call('engram_object', { action: 'show', object: OBJECT_MAIN })
  const steps = shown.chains[0].steps
  assert.equal(steps.length, 5, `对象应 5 步（3 主 + 1 补 + 1 外部方向补）：${JSON.stringify(steps)}`)
  for (const step of steps) {
    assert.equal(norm(step.family), FAMILY_NEW, `对象步没解析到新族名：${JSON.stringify(step)}`)
  }
  assert.equal(steps[1].aliasOf, familyRunId, `被合并族的步应标 aliasOf=${familyRunId}：${JSON.stringify(steps[1])}`)
  assert.equal(steps[4].direction, DIR_EXTERNAL, `第 5 步方向不对：${JSON.stringify(steps[4])}`)
  assert.equal(steps[4].note, '外部登记方向后补一步', `第 5 步说明不对：${JSON.stringify(steps[4])}`)
})

await check('周四-6 收尾：engram_recall 断言编排 count=10，候选带 family+方向', async () => {
  const reply = recallFamily(FAMILY_NEW)
  assert.equal(reply.count, 10, `断言编排 应 10 条：${JSON.stringify(reply.count)}`)
  assertFamilyCandidates(reply, FAMILY_NEW, '周四 断言编排')
  assert.equal((reply.candidates || []).length, 8, `limit=8 应给 8 条候选：${(reply.candidates || []).length}`)
})

/* ========================================================================== */
/* 周五：assign 跨族摘方向、自动记录再跑、收尾对账                              */
/* ========================================================================== */

await check('周五-1 engram_family assign 断言编排→改代码：行族改了，跨族方向被摘掉', async () => {
  assert.ok((rowById(contractRowId).context || []).includes(DIR_CONTRACT), '前置：这条行应带 契约断言')
  const receipt = call('engram_family', { action: 'assign', family: FAMILY_CODE, ids: [contractRowId] })
  assert.equal(receipt.action, 'assign', `回执不对：${JSON.stringify(receipt)}`)
  assert.equal(norm(receipt.target), FAMILY_CODE, `assign 目标不对：${JSON.stringify(receipt)}`)
  assert.equal(receipt.changed, 1, `应指派 1 条：${JSON.stringify(receipt)}`)
  const row = rowById(contractRowId)
  assert.equal(norm(row.family), FAMILY_CODE, `指派后行族不对：${JSON.stringify(row.family)}`)
  assert.ok(!(row.context || []).includes(DIR_CONTRACT), `跨族方向没摘掉：${JSON.stringify(row.context)}`)
  assert.equal((row.context || []).length, 0, `方向摘掉后不该有残留：${JSON.stringify(row.context)}`)
})

await check('周五-2 assign 摘掉跨族方向时有提示（回执说明摘了哪条方向）', async () => {
  // 反向再摘一次：把 改代码 的一条带方向经验指派到 断言编排，同一路径、另一个方向的交叉验证。
  const movable = visibleRows().find((row) => norm(row.family) === FAMILY_CODE
    && Array.isArray(row.context) && row.context.length === 1 && row.context[0] === DIR_CODE_SPLIT)
  assert.ok(movable !== undefined, '前置：应有一条只带 重构拆分 的 改代码 经验')
  const receipt = call('engram_family', { action: 'assign', family: FAMILY_NEW, ids: [movable.id] })
  try {
    assert.equal(receipt.action, 'assign', `回执不对：${JSON.stringify(receipt)}`)
    const row = rowById(movable.id)
    assert.ok(!(row.context || []).includes(DIR_CODE_SPLIT), `跨族方向没摘掉：${JSON.stringify(row.context)}`)
    const text = JSON.stringify(receipt)
    const hinted = ['directionWarning', 'tagWarning', 'note', 'dropped', 'directionsDropped', 'removed']
      .some((key) => receipt[key] !== undefined && String(receipt[key]).includes(DIR_CODE_SPLIT))
      || text.includes(DIR_CODE_SPLIT)
    assert.ok(hinted, `assign 摘掉跨族方向「${DIR_CODE_SPLIT}」却没有任何提示（回执：${text}）。`
      + '预期：指派到另一族时若摘掉方向，回执要说明摘了哪条（与 engram_record 重记的 tagWarning 同口径），不能静默串族')
  } finally {
    // 还回 改代码，保证后面的族计数口径不被这次探测改动
    call('engram_family', { action: 'assign', family: FAMILY_CODE, ids: [movable.id] })
  }
})

await check('周五-3 记 1 条 改代码/抽公共函数；跨族方向仍记不进去', async () => {
  const receipt = expectAdded(record({
    intent: '把重复的断言辅助逻辑抽公共函数',
    action: '把三处重复的断言辅助逻辑抽成公共函数并复跑',
    outcome: 'success',
    family: FAMILY_CODE,
    context: [DIR_CODE_EXTRACT],
    typeName: '开发',
  }), '改代码·抽公共函数')
  assert.deepEqual(receipt.tags, [DIR_CODE_EXTRACT])
  const skipped = expectSkipped(record({
    intent: '在改代码族里误用断言编排的方向',
    action: '按契约逐字段写契约断言（改代码族）',
    outcome: 'success',
    family: FAMILY_CODE,
    context: [DIR_CONTRACT],
    typeName: '开发',
  }), '改代码+契约断言')
  assert.match(String(skipped.reason), /不符/u)
})

await check('周五-4 自动记录再跑一遍：多步→对象（改名后仍可用）', async () => {
  const before = objectsOnDisk().length
  const audit = await runAutoTurn(main, {
    sessionId: 'sess-r6-fri-obj',
    intent: FRIDAY_OBJECT_INTENT,
    tools: [writeCall('r6-f1.mjs'), writeCall('r6-f2.mjs'), writeCall('r6-f3.mjs')],
  })
  assert.ok(audit.some((line) => line.includes('auto-object')), `多步没走对象：${JSON.stringify(audit)}`)
  assert.equal(objectsOnDisk().length, before + 1, '多步没落对象')
  const created = objectByName(FRIDAY_OBJECT_INTENT)
  assert.ok(created !== undefined, `周五自动对象没落：${JSON.stringify(objectsOnDisk().map((item) => item.object))}`)
  const shown = call('engram_object', { action: 'show', object: FRIDAY_OBJECT_INTENT })
  for (const step of shown.chains[0].steps) assert.equal(norm(step.family), FAMILY_CODE, `自动对象步族不对：${JSON.stringify(step)}`)
})

await check('周五-5 自动记录单步→经验；autoRecord 关闭时零副作用', async () => {
  const rowsBefore = visibleRows().length
  const audit = await runAutoTurn(main, {
    sessionId: 'sess-r6-fri-rec',
    intent: FRIDAY_RECORD_INTENT,
    tools: [writeCall('r6-probe2.test.mjs')],
  })
  assert.ok(audit.some((line) => line.includes('auto-record')), `单步没走经验：${JSON.stringify(audit)}`)
  assert.equal(visibleRows().length, rowsBefore + 1, `单步应新增 1 条：${visibleRows().length - rowsBefore}`)
  assert.equal(rowsOfFamily(FAMILY_AUTO).length, 2, `跑探针 应 2 条：${rowsOfFamily(FAMILY_AUTO).length}`)
  const offRows = visibleRows().length
  const offObjects = objectsOnDisk().length
  const offAudit = await runAutoTurn(main, {
    sessionId: 'sess-r6-fri-off',
    intent: '关掉自动记录时这一回合什么都不该落',
    tools: [writeCall('r6-f5.mjs')],
    autoRecord: false,
  })
  assert.deepEqual(offAudit, [], `关闭后不该有 audit：${JSON.stringify(offAudit)}`)
  assert.equal(visibleRows().length, offRows, '关闭自动记录后仍写了经验')
  assert.equal(objectsOnDisk().length, offObjects, '关闭自动记录后仍写了对象')
})

await check('周五-6 收尾对账：15 条经验、三族 9+4+2、无未分族', async () => {
  const rows = visibleRows()
  assert.equal(rows.length, 15, `收尾应有 15 条：${rows.length}`)
  for (const row of rows) {
    const family = norm(row.family)
    assert.notEqual(family, '', `行 ${row.id} 未分族`)
    assert.notEqual(family, '未分族', `行 ${row.id} 落在未分族`)
  }
  const counts = familyCounts()
  assert.equal(counts.get(FAMILY_NEW), 9, `断言编排 应 9 条：${JSON.stringify([...counts])}`)
  assert.equal(counts.get(FAMILY_CODE), 4, `改代码 应 4 条：${JSON.stringify([...counts])}`)
  assert.equal(counts.get(FAMILY_AUTO), 2, `跑探针 应 2 条：${JSON.stringify([...counts])}`)
  const index = indexJson()
  assert.equal(index.total, 15, `_index.json total 不对：${JSON.stringify(index)}`)
  assert.equal(index.unfiled, 0, `_index.json 有未分族：${index.unfiled}`)
})

await check('周五-7 收尾对账：全库无跨族方向（行上的方向都归本行族）', async () => {
  const entries = directionEntries()
  assert.equal(entries.length, 8, `收尾方向词表应 8 条：${JSON.stringify(entries.map((item) => item.name))}`)
  const ownerByName = new Map(entries.map((item) => [item.name, norm(item.family)]))
  for (const row of visibleRows()) {
    const family = norm(row.family)
    for (const tag of Array.isArray(row.context) ? row.context : []) {
      if (!ownerByName.has(tag)) continue
      assert.equal(ownerByName.get(tag), family, `行 ${row.id} 的方向「${tag}」归 ${ownerByName.get(tag)}，不属于 ${family}`)
    }
  }
  for (const entry of entries) {
    assert.ok([FAMILY_NEW, FAMILY_CODE].includes(norm(entry.family)), `方向「${entry.name}」归属族不对：${JSON.stringify(entry)}`)
  }
})

await check('周五-8 收尾对账：无幽灵族（旧族名在族表/注册表/分片/索引/manifest 全消失）', async () => {
  const current = new Set(visibleRows().map((row) => norm(row.family)))
  assert.deepEqual([...current].sort(), [FAMILY_NEW, FAMILY_CODE, FAMILY_AUTO].sort(), `当前族集合不对：${JSON.stringify([...current])}`)
  const listed = [...familyCounts().keys()].sort()
  assert.deepEqual(listed, [...current].sort(), `可见族清单与行不一致（多了空族/幽灵族）：${JSON.stringify(listed)}`)
  assert.deepEqual(familyNames().sort(), [...current].sort(), `families.json 有幽灵族/缺族：${JSON.stringify(familyNames())}`)
  assert.deepEqual(createdFamilies().sort(), [...current].sort(), `_created-families.json 有幽灵族/缺族：${JSON.stringify(createdFamilies())}`)
  const index = indexJson()
  assert.deepEqual([...new Set(index.families.map((item) => norm(item.family)))].sort(), [...current].sort(),
    `_index.json 族清单不对：${JSON.stringify(index.families)}`)
  const manifest = manifestJson()
  const buckets = (Array.isArray(manifest.buckets) ? manifest.buckets : []).map((item) => norm(item.family))
  assert.deepEqual([...new Set(buckets)].sort(), [...current].sort(), `manifest.buckets 不对：${JSON.stringify(manifest.buckets)}`)
  for (const oldName of [FAMILY_A, FAMILY_RUN]) {
    assert.ok(!familyNames().includes(oldName), `families.json 还有旧族 ${oldName}`)
    assert.ok(!createdFamilies().includes(oldName), `_created-families.json 还有旧族 ${oldName}`)
    assert.deepEqual(libraryFiles().filter((name) => name.startsWith(`${oldName}~`)), [], `library 还有旧族 ${oldName} 分片`)
    assert.equal(directionEntries().filter((item) => norm(item.family) === oldName).length, 0, `还有方向挂在旧族 ${oldName}`)
  }
})

await check('周五-9 收尾对账：对象链可展示（3 个对象，步族全部可解析）', async () => {
  const listed = call('engram_object', { action: 'list' })
  assert.equal(listed.count, 3, `收尾应有 3 个对象：${JSON.stringify(listed)}`)
  for (const item of listed.objects) {
    const shown = call('engram_object', { action: 'show', object: item.id })
    let stepCount = 0
    const walk = (steps) => {
      for (const step of Array.isArray(steps) ? steps : []) {
        stepCount += 1
        assert.notEqual(step.family, '(族已删除)', `对象「${item.object}」有步解析不到族：${JSON.stringify(step)}`)
        assert.ok([FAMILY_NEW, FAMILY_CODE].includes(norm(step.family)), `对象「${item.object}」步族不在当前族集合里：${JSON.stringify(step)}`)
        for (const branch of Array.isArray(step.branches) ? step.branches : []) walk(branch.steps)
      }
    }
    for (const chain of shown.chains) walk(chain.steps)
    assert.ok(stepCount >= 3, `对象「${item.object}」步数不合理：${stepCount}`)
  }
  const mainObject = call('engram_object', { action: 'show', object: OBJECT_MAIN })
  const flat = mainObject.chains[0].steps
  assert.equal(flat.length, 5, `主对象应 5 步：${JSON.stringify(flat)}`)
  assert.ok(Array.isArray(flat[1].branches) && flat[1].branches.length === 1, '主对象 failed 步的分支应仍在')
})

await check('周五-10 收尾：三族分别按族取回，候选带 family+方向', async () => {
  const a = recallFamily(FAMILY_NEW)
  assert.equal(a.count, 9, `断言编排 应 9 条：${JSON.stringify(a.count)}`)
  assertFamilyCandidates(a, FAMILY_NEW, '周五 断言编排')
  const b = recallFamily(FAMILY_CODE)
  assert.equal(b.count, 4, `改代码 应 4 条：${JSON.stringify(b.count)}`)
  assertFamilyCandidates(b, FAMILY_CODE, '周五 改代码')
  assert.ok((b.candidates || []).some((item) => (item.context || []).includes(DIR_CODE_EXTRACT)), '改代码 候选应带 抽公共函数')
  const c = recallFamily(FAMILY_AUTO)
  assert.equal(c.count, 2, `跑探针 应 2 条：${JSON.stringify(c.count)}`)
  assertFamilyCandidates(c, FAMILY_AUTO, '周五 跑探针')
})

/* ========================================================================== */
/* 收尾探测①：真实组合「同族既有手动(开发)又有自动(未分类)记录」是否写坏分片     */
/* ========================================================================== */

await check('周五-11 真实组合：同族既有手动(type=开发)又有自动(type=未分类)时，再记一条不得写坏分片', async () => {
  const probe = makeFixture('iter-038-r6-s6-mix-')
  const probeRows = () => (readStore(probe.dataDir).experiences || [])
    .filter((row) => row !== null && typeof row === 'object' && !row.deleted_at && !row.superseded_by && !row.retired_at)
  probe.call('engram_family', { action: 'create', family: FAMILY_CODE })
  expectAdded(probe.call('engram_record', {
    intent: '先把长函数重构拆分',
    action: '按职责把长函数重构拆分成小函数',
    outcome: 'success',
    family: FAMILY_CODE,
    typeName: '开发',
  }), '混合库·手动第一条')
  // 自动记录一回合：单步 → 经验；自动记录没有模型给 typeName，落「未分类」(ty_other)
  const audit = await runAutoTurn(probe, {
    sessionId: 'sess-r6-mix',
    intent: '给辅助文件补一版实现',
    tools: [writeCall('r6-helper.mjs')], // 文件名推出的族 = 改代码，与上面手动那条同族
  })
  assert.ok(audit.some((line) => line.includes('auto-record')), `混合库自动记录没落：${JSON.stringify(audit)}`)
  assert.equal(probeRows().length, 2, `混合库此刻应 2 条：${JSON.stringify(probeRows().map((row) => `${row.id}/${row.typeId}`))}`)
  // 再记一条手动（同族、type=开发）：这一条会按快路径写回 touched 类型
  const third = probe.call('engram_record', {
    intent: '再把重复的断言辅助逻辑抽公共函数',
    action: '把重复的断言辅助逻辑抽成公共函数',
    outcome: 'success',
    family: FAMILY_CODE,
    typeName: '开发',
  })
  assert.equal(third && third.skipped, undefined, `第三条第被拒记：${JSON.stringify(third)}`)
  let readError = null
  let rowsAfter = []
  try {
    rowsAfter = probeRows()
  } catch (error) {
    readError = error && error.message ? error.message : String(error)
  }
  const buckets = (() => {
    try {
      return (JSON.parse(fs.readFileSync(path.join(probe.dataDir, 'manifest.json'), 'utf8')).buckets || [])
        .map((bucket) => `${bucket.typeId}/${bucket.family}/count=${bucket.count}`)
    } catch {
      return []
    }
  })()
  const shard = (() => {
    try {
      return fs.readdirSync(path.join(probe.dataDir, 'library'))
        .filter((name) => name.endsWith('.jsonl'))
        .map((name) => `${name}:${fs.readFileSync(path.join(probe.dataDir, 'library', name), 'utf8').trim().split('\n').filter(Boolean).length}行`)
    } catch {
      return []
    }
  })()
  assert.equal(readError, null, `同一族在「开发」与「未分类」两个 type 下写回后整库读不出来了：${readError}`
    + `（manifest.buckets=${JSON.stringify(buckets)}，物理分片=${JSON.stringify(shard)}）`)
  assert.equal(rowsAfter.length, 3, `应能读回 3 条（手动 2 + 自动 1），实际 ${rowsAfter.length} 条：`
    + `${JSON.stringify(rowsAfter.map((row) => `${row.id}/${row.typeId}/${row.family}`))}；`
    + `manifest.buckets=${JSON.stringify(buckets)}，物理分片=${JSON.stringify(shard)}`)
  assert.ok(rowsAfter.some((row) => row.id === third.id), `第三条记录没读回来：${third.id}`)
  assert.ok(rowsAfter.some((row) => row.origin === 'auto'), '自动记录那条被写丢了（同族跨 type 写回互相覆盖）')
})

/* ========================================================================== */
/* 收尾探测②③：旧族名残留                                                      */
/* ========================================================================== */

await check('周五-12 旧族名 + 旧方向记不进去（收尾复验）', async () => {
  const before = visibleRows().length
  const receipt = expectSkipped(record({
    intent: '收尾时误用旧族名配旧方向再试一次',
    action: '收尾时按契约逐字段写契约断言（旧族名复验）',
    outcome: 'success',
    family: FAMILY_A,
    context: [DIR_CONTRACT],
    typeName: '开发',
  }), '收尾 旧族名+旧方向')
  assert.match(String(receipt.reason), /不符/u)
  assert.equal(visibleRows().length, before, '被拒后行数变了')
})

await check('周五-13 旧族名（不带方向）也不该把旧族复活成幽灵族（拒记或并入新族）', async () => {
  const before = visibleRows().length
  const beforeFamilies = [...familyCounts().keys()].sort()
  const receipt = record({
    intent: '收尾时误用旧族名记一条不带方向的',
    action: '收尾时用旧族名落一条没有方向的普通经验',
    outcome: 'success',
    family: FAMILY_A,
    typeName: '开发',
  })
  const afterFamilies = [...familyCounts().keys()].sort()
  // 0.38：旧族名（改名/合并前）可「拒记」或「并入新族」，但绝不能复活成幽灵旧族。
  assert.equal(afterFamilies.includes(FAMILY_A), false,
    `旧族名「${FAMILY_A}」被复活成幽灵族（实际回执：${JSON.stringify(receipt)}；族清单 ${JSON.stringify(afterFamilies)}）`)
  if (receipt && receipt.skipped === true) {
    assert.equal(visibleRows().length, before, '被拒后行数变了')
  } else {
    assert.equal(visibleRows().length, before + 1, '并入新族后应新增 1 行')
    assert.equal(visibleRows().find((row) => row.family === FAMILY_A), undefined, '行仍挂在旧族名下')
  }
  // 无论拒记还是并入已存在的新族，族清单都不该新增名字（并入新族时新族本就在）。
  assert.deepEqual(afterFamilies, beforeFamilies, '旧族名不该引入新族名，也不该出现旧名')
})

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log('')
console.log(`PASS: ${passed} FAIL: ${failed}`)
if (failures.length > 0) {
  console.log('失败明细：')
  for (const item of failures) console.log(`- ${item.name} | ${item.detail}`)
}
console.log(`临时数据目录：${dataDir}`)
process.exitCode = failed > 0 ? 1 : 0
