/**
 * 0.21.3 主分类口径 · 第 5 轮白盒（专攻 R1 新修复的实现细节 · 第五批观测点）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1/D2/D3、§14 九项、§21.1、§22（实施记录）、§23（R1/R2 修复）。
 *
 * 工作树基线：HEAD 2b4c536 + 工作树里未提交的 R3/R4 修复（store.js 的 allowRetype/typeFromRoute/
 * effectiveType，tools.js 的 fastTypeCreated/路由类型快路径/pending 快照过滤，shard-store.js 的
 * taskKeyHash 控制字符-only 空键）。本轮只读验证，不改内核、不改既有用例断言、不删用例；
 * 未 commit / push / install / 重启。
 *
 * 与 R1~R4 白盒的分工（R1/R2 钉旧口径，R3/R4 用工具入口与 store 级各扫过一轮）：
 *   ① allowRetype **新维度**：显式同类型但字符串带空白（原样归一）/ typeFromRoute 守卫下「同类型仍合并」/
 *      旧行 typeId 悬挂（类型已删）时显式改类型能救、未给类型则新开；
 *   ② taskKeyOf 同源：**恰好 500 / 2000 码点但含 emoji（UTF-16 长度超限）** 的边界、ZWJ 家庭 emoji、
 *      action 大小写口径、清洗残渣两种写法算同一个键、首尾空白 trim；
 *   ③ 快/慢同一键：方向 **甲类 → 未分类（显式「通用」）**（R3 甲→乙、R4 未分类→甲），
 *      以及「入参带 </note> 残渣」与「干净入参」算同一键、同一行；
 *   ④ 不外溢 **新组合**：同一键下 kind 不同只改命中形态、索引同时保留两类型；taskId 不同（kind=task）、
 *      kind/stepIndex 不同、退休负样本、已被取代条；另加 stepIndex 字符串归一的正控；
 *   ⑤「通用」：库里已有历史遗留「通用」类型时仍判 generic-name；「通用类 / 通用工具」不是泛化词；
 *      显式「未分类」同判 generic-name；
 *   ⑥ 门槛 (0,1]：1.0000001 越界回落、1 本身生效、true/false 的 Number 强转、字符串/数组强转、
 *      配置 0 回落 0.08 与 routeCluster({minScore:0}) 并存；
 *   ⑦ 已判定条跨类型重记后 verdict/expectedG/predictionError/history/usage 不丢；慢路径多笔 verdicts
 *      {ok:2} 汇总不丢；pending 不自列已判本行（R4 修复回归）；
 *   ⑧ 本轮新增角度：控制字符-only intent 落库但 taskKeyOf 为空键 → 快路径跨类型纠正定位不到旧条
 *      （预期红，缺陷证据）。
 *
 * 只测不改。未 commit / push / install / 重启。
 * Run: node kernel/tests/iter-0213-r5-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import {
  readManifest,
  readStore,
  readUsage,
  resolveTypeForRecord,
  taskKeyOf,
  upsertExperience,
  writeStore,
} from '../store.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
import { manifestPath, readShardRecordsOfTypes, taskKeyHash, taskIndexOf } from '../shard-store.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

/** 单条用例：把同一条里的失败攒完再报，避免第一个断言中断就看不到其余证据。 */
async function runCase(name, body) {
  const problems = []
  const tools = {
    ok(condition, message) {
      if (!condition) problems.push(message)
    },
    eq(actual, expected, message) {
      if (!Object.is(actual, expected)) {
        problems.push(`${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`)
      }
    },
    deepEq(actual, expected, message) {
      try {
        assert.deepEqual(actual, expected)
      } catch {
        problems.push(`${message}（期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}）`)
      }
    },
  }
  try {
    await body(tools)
  } catch (error) {
    problems.push(`异常中断：${error && error.message ? error.message : error}`)
  }
  if (problems.length === 0) {
    passed += 1
    console.log(`  ok   ${name}`)
    return
  }
  failed += 1
  console.log(`  FAIL ${name}`)
  for (const problem of problems) console.log(`       ${problem}`)
}

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-0213-r5-wb-'))
/** autoBind:false：不读真实会话目录，sessionId 留空，结果可重复。 */
const toolsOf = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, autoBind: false, ...config })
const recordOf = (dir, config = {}) => toolsOf(dir, config).find((tool) => tool.name === 'exp_record')
const rowsOf = (dir) => readStore(dir).experiences
const typesOf = (dir) => readStore(dir).types
const typeIdOf = (dir, name) => {
  const type = typesOf(dir).find((item) => item.name === name)
  return type === undefined ? null : type.id
}
const copyDir = (source) => {
  const dir = newDir()
  fs.cpSync(source, dir, { recursive: true })
  return dir
}
/** 真慢路径夹具：只留 exp-lib.json（没有 manifest / 分片），保证开场没有快路径缓存。 */
const slowPathCopyOf = (sourceDir) => {
  const store = readStore(sourceDir)
  const dir = newDir()
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: store.types,
    experiences: store.experiences,
  }, null, 2))
  assert.equal(fs.existsSync(manifestPath(dir)), false, '慢路径夹具开工前不能有 manifest.json')
  return dir
}
const attempt = (fn) => {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, error: String((error && error.message) || error) }
  }
}
const manifestOf = (dir) => JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'))
/** 计划书 §0.1 D1 定稿的缺省回执原文。 */
const D1_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/
const GRIN = String.fromCodePoint(0x1F600)
const FAMILY = String.fromCodePoint(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467, 0x200D, 0x1F466)

/** 造一个真实簇（测试迭代）的模板库；每个用例拿复制品，互不污染。 */
function seedClusterTemplate() {
  const dir = newDir()
  const record = recordOf(dir)
  for (const index of [1, 2, 3]) {
    record.execute({
      intent: `黑盒测试第 ${index} 轮：技能复用回执`,
      action: '只走工具入口调用，断言回执三态与 usage 契约',
      outcome: 'success',
      typeName: '测试迭代',
    })
  }
  return dir
}

/* ------------------------------------------------------------------ */
/* ① allowRetype 真值表（新维度：空白归一 / 路由同型 / 悬挂类型）        */
/* ------------------------------------------------------------------ */
await runCase('① allowRetype 真值表：显式异型才跨类型改；空白归一/路由同型仍合并；悬挂类型靠显式类型救回', async (t) => {
  const store = { version: 1, types: [], clusters: [], experiences: [] }
  const upsert = (input) => upsertExperience(store, input, { skipClusters: true })

  const first = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', type: '甲类' })
  const 甲Id = typeIdOfInStore(store, '甲类')
  t.eq(first.action, 'added', '前置：第一条应 added')
  t.eq(first.experience.typeName, '甲类', '前置：第一条应落甲类')

  // A 显式同类型、但字符串带首尾空白：normalizeTypeName 归一后是同一个类型 → 仍按重复合并。
  const same = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', type: '  甲类  ' })
  t.eq(same.action, 'updated', 'A 显式同类型（带空白）：应 updated')
  t.eq(same.experience.id, first.experience.id, 'A：id 不变')
  t.eq(same.experience.hits, 2, 'A：hits 累加到 2')
  t.eq(same.experience.typeId, 甲Id, 'A：typeId 仍是甲类')
  t.eq(same.experience.typeName, '甲类', 'A：落库类型名不带空白')

  // B typeFromRoute:true 但路由给的类型与旧条相同：守卫只拦「跨类型改写」，同类型合并不受影响。
  const routedSame = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', type: '甲类', typeFromRoute: true })
  t.eq(routedSame.action, 'updated', 'B 路由同型：应 updated（守卫不该把同类型合并也拦掉）')
  t.eq(routedSame.experience.id, first.experience.id, 'B：id 不变')
  t.eq(routedSame.experience.hits, 3, 'B：hits 累加到 3')
  t.eq(routedSame.experience.typeName, '甲类', 'B：类型保持甲类')

  // C 显式跨到另一个「已存在」类型：就地改。
  const 乙 = resolveTypeForRecord(store, '乙类')
  const 乙Id = 乙.type.id
  const crossExisting = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', type: '乙类' })
  t.eq(crossExisting.action, 'updated', 'C 跨到已存在类型：应 updated')
  t.eq(crossExisting.experience.id, first.experience.id, 'C：id 不变')
  t.eq(crossExisting.experience.hits, 4, 'C：hits 累加到 4')
  t.eq(crossExisting.experience.typeId, 乙Id, 'C：typeId 改成乙类')

  // D 显式跨到全新类型：就地改 + 建类型（合并回执里 created 要保留）。
  const crossNew = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', type: '丙类' })
  const 丙Id = typeIdOfInStore(store, '丙类')
  t.eq(crossNew.action, 'updated', 'D 跨到新类型：应 updated')
  t.eq(crossNew.experience.hits, 5, 'D：hits 累加到 5')
  t.eq(crossNew.experience.typeId, 丙Id, 'D：typeId 指向新建的丙类')
  t.eq(crossNew.type.created, true, 'D：合并回执要保留 created=true')

  // E/F/G 未给 / 空串 / 纯空白：继承旧条类型后按旧逻辑合并（不算跨类型改写）。
  for (const [label, input] of [
    ['E 未给', {}],
    ['F 空串', { type: '' }],
    ['G 纯空白', { type: '   ' }],
  ]) {
    const out = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', ...input })
    t.eq(out.action, 'updated', `${label}：应 updated（继承旧类型后合并）`)
    t.eq(out.experience.id, first.experience.id, `${label}：id 不变`)
    t.eq(out.experience.typeName, '丙类', `${label}：应继承旧条类型「丙类」`)
    t.eq(out.type.reason, 'inherited', `${label}：回执 type.reason 应为 inherited`)
    t.eq(out.type.type.id, 丙Id, `${label}：回执 type.type 应指向继承到的丙类`)
  }
  t.eq(store.experiences.length, 1, 'A~G：七次重记都应合并到同一条')
  t.eq(store.experiences[0].hits, 8, 'A~G：hits 应累加到 8')

  // H typeFromRoute:true + 类型不同：guard 生效，必须新开一条，原行不改。
  const routedDiff = upsert({ intent: '白盒R5真值表', action: '同一做法', outcome: 'success', type: '丁类', typeFromRoute: true })
  t.eq(routedDiff.action, 'added', 'H 路由异型：不得跨类型就地改写，应 added')
  t.ok(routedDiff.experience.id !== first.experience.id, 'H：新条 id 应不同')
  t.eq(store.experiences.length, 2, 'H：应留下 2 条')
  const oldRow = store.experiences.find((item) => item.id === first.experience.id)
  t.eq(oldRow.typeName, '丙类', 'H：原行类型不得被路由改掉')
  t.eq(oldRow.hits, 8, 'H：原行 hits 不得被累加')

  // I 旧行 typeId 悬挂（类型被删）、显式给新类型：跨类型定位仍成立 → 就地改。
  const dangling = { version: 1, types: [], clusters: [], experiences: [] }
  const baseI = upsertExperience(dangling, { intent: '悬挂类型探针', action: '同一做法', outcome: 'success', type: '甲类' }, { skipClusters: true })
  dangling.experiences[0].typeId = 'ty_deleted'
  dangling.types = dangling.types.filter((item) => item.name !== '甲类' && item.id !== 'ty_deleted')
  const rescued = upsertExperience(dangling, { intent: '悬挂类型探针', action: '同一做法', outcome: 'success', type: '乙类' }, { skipClusters: true })
  t.eq(rescued.action, 'updated', 'I 悬挂类型 + 显式新类型：应 updated')
  t.eq(rescued.experience.id, baseI.experience.id, 'I：id 不变')
  t.eq(rescued.experience.typeName, '乙类', 'I：类型改成乙类')
  t.eq(rescued.experience.hits, 2, 'I：hits 累加到 2')
  t.eq(dangling.experiences.length, 1, 'I：不应新增行')

  // J 旧行 typeId 悬挂、未给类型：按「没有类型」处理 → 新开一条未分类（旧行保留原样）。
  const dangling2 = { version: 1, types: [], clusters: [], experiences: [] }
  const baseJ = upsertExperience(dangling2, { intent: '悬挂无类型探针', action: '同一做法', outcome: 'success', type: '甲类' }, { skipClusters: true })
  dangling2.experiences[0].typeId = 'ty_deleted'
  dangling2.types = dangling2.types.filter((item) => item.name !== '甲类' && item.id !== 'ty_deleted')
  const orphan = upsertExperience(dangling2, { intent: '悬挂无类型探针', action: '同一做法', outcome: 'success' }, { skipClusters: true })
  t.eq(orphan.action, 'added', 'J 悬挂类型 + 未给类型：应 added（新开一条未分类）')
  t.eq(orphan.experience.typeName, '未分类', 'J：新条应落未分类')
  t.eq(dangling2.experiences.length, 2, 'J：应留下 2 条（悬挂旧条 + 新未分类条）')
  t.eq(dangling2.experiences.find((item) => item.id === baseJ.experience.id).hits, 1, 'J：旧条 hits 不得被改')
  console.log(`    真值表：A~G 同一行 hits=${store.experiences[0].hits}；H 路由异型新开；I 悬挂+显式改名；J 悬挂+未给类型新开未分类`)
})

/** 只在 store 级用例里用：按类型名取 store.types 里的 id（不落盘、不走 readStore）。 */
function typeIdOfInStore(store, name) {
  const type = (store.types || []).find((item) => item.name === name)
  return type === undefined ? null : type.id
}

/* ------------------------------------------------------------------ */
/* ② taskKeyOf 与落库值同源（恰好 500/2000 码点含 emoji 的边界）          */
/* ------------------------------------------------------------------ */
await runCase('② taskKeyOf 与落库值同源：恰好 500/2000 码点含 emoji 不截断、ZWJ 不劈代理项、残渣/空白归一后同键', async (t) => {
  // ②-1 恰好 500 码点、但含 emoji（UTF-16 长 750）：按「500 码点」口径不该截断。
  {
    const dir = newDir()
    const intent = `${GRIN.repeat(250)}${'a'.repeat(250)}`
    const action = '做法'
    t.eq(Array.from(intent).length, 500, '前置：intent 恰好 500 码点')
    recordOf(dir).execute({ intent, action, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(intent, action)
    t.eq(taskKeyHash(row.intent, row.action), key, '②-1：键必须与落库值同源（清洗+截断后哈希一致）')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-1：taskIndex 必须登记同一个键')
    t.eq(Array.from(row.intent).length, 500, '②-1：落库码点数是 500')
    t.ok(row.intent === intent, '②-1：恰好 500 码点（含 emoji）不应被截断——cutField 的「是否超限」判定用的是 UTF-16 length，而不是码点数')
    t.eq(row.intent.endsWith('…'), false, '②-1：恰好 500 码点不应带省略号')
    if (row.intent !== intent) {
      console.log(`    ②-1 实测：入参 500 码点/750 UTF-16，落库 ${Array.from(row.intent).length} 码点/${row.intent.length} UTF-16，结尾 ${JSON.stringify(row.intent.slice(-3))}`)
    }
  }

  // ②-2 恰好 2000 码点、但含 emoji（UTF-16 长 3000）：同样的边界。
  {
    const dir = newDir()
    const action = `${GRIN.repeat(1000)}${'b'.repeat(1000)}`
    t.eq(Array.from(action).length, 2000, '前置：action 恰好 2000 码点')
    recordOf(dir).execute({ intent: '恰好两千码点', action, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf('恰好两千码点', action)
    t.eq(taskKeyHash(row.intent, row.action), key, '②-2：键必须与落库值同源')
    t.ok(row.action === action, '②-2：恰好 2000 码点（含 emoji）不应被截断（同一个 UTF-16 length 边界问题）')
    t.eq(row.action.endsWith('…'), false, '②-2：恰好 2000 码点不应带省略号')
  }

  // ②-3 超限且截断点上是一个 ZWJ 家庭 emoji：按码点截，不得劈出孤立代理项。
  {
    const dir = newDir()
    const intent = `${'x'.repeat(497)}${FAMILY}${'y'.repeat(10)}`
    t.ok(Array.from(intent).length > 500, '前置：ZWJ 探针应超过 500 码点')
    recordOf(dir).execute({ intent, action: '做法', outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(intent, '做法')
    t.eq(Array.from(row.intent).length, 500, '②-3：应截到 500 码点')
    t.ok(row.intent.endsWith('…'), '②-3：截断应以 … 收尾')
    t.ok(!LONE_SURROGATE.test(row.intent), '②-3：落库 intent 不得出现孤立代理项（ZWJ 可被切开，代理对不能）')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-3：键必须与落库值同源')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-3：taskIndex 必须登记同一个键')
  }

  // ②-4 action 的大小写口径：taskKeyHash 对 action 做 trim+lower，所以只差大小写/首尾空白 = 同一个键。
  {
    const key = taskKeyOf('大小写意图', 'DO It')
    t.eq(taskKeyOf('大小写意图', ' do it '), key, '②-4：action 只差大小写/首尾空白时应是同一个键（actionKeyOf 口径）')
    t.ok(taskKeyOf('大小写意图', 'do it') === key, '②-4：再确认一次小写同键')
    t.ok(taskKeyOf('大小写意图', '敲 do it') !== key, '②-4：action 多一个词必须是不同键（防过度归一）')
    const dir = newDir()
    recordOf(dir).execute({ intent: '大小写意图', action: 'DO It', outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    t.eq(row.action, 'DO It', '②-4：落库 action 保留原大小写（不在写侧 lower）')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-4：taskKeyHash(落库行) 仍应等于入参键')
  }

  // ②-5 清洗残渣：入参带 </note> / <parameter…> 与干净入参算同一个键、同一落库值。
  {
    const dir = newDir()
    const rawIntent = '验收</note>：清残渣'
    const rawAction = '做法<parameter name="type">甲类'
    recordOf(dir).execute({ intent: rawIntent, action: rawAction, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(rawIntent, rawAction)
    t.eq(row.intent, '验收：清残渣', '②-5：intent 应去掉 </note> 并 trim')
    t.eq(row.action, '做法', '②-5：action 应在 <parameter 处截断')
    t.eq(key, taskKeyOf('验收：清残渣', '做法'), '②-5：带残渣与干净入参必须算同一个键（清洗发生在哈希之前）')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-5：键必须与落库值同源')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-5：taskIndex 必须登记同一个键')
  }

  // ②-6 首尾空白：sanitizeField trim 后落库，键与落库值同源。
  {
    const dir = newDir()
    recordOf(dir).execute({ intent: '  空白探针\r\n', action: '\t做法\t', outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf('  空白探针\r\n', '\t做法\t')
    t.eq(row.intent, '空白探针', '②-6：intent 首尾空白应被 trim')
    t.eq(row.action, '做法', '②-6：action 首尾空白应被 trim')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-6：键必须与落库值同源')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-6：taskIndex 必须登记同一个键')
  }
  console.log('    同源已验证：500/2000 码点边界、ZWJ、大小写、残渣清洗、首尾空白；键同时出现在 taskIndex')
})

/* ------------------------------------------------------------------ */
/* ③ 快/慢路径同一个键命中同一条（方向：命名类型 → 未分类）              */
/* ------------------------------------------------------------------ */
await runCase('③ 快/慢路径同一个键命中同一条：甲类→未分类（显式「通用」）与「残渣入参/干净入参」两种入口', async (t) => {
  // ③-1 方向甲类 → 未分类：目标类型是 ty_other，旧行在甲类分片，快路径必须靠 taskIndex 把甲类读进来。
  {
    const INTENT = '白盒探针：甲类改未分类'
    const ACTION = '同一做法'
    const baseDir = newDir()
    const base = recordOf(baseDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '甲类' })
    const key = taskKeyOf(INTENT, ACTION)
    t.eq(taskIndexOf(readManifest(baseDir))[key], typeIdOf(baseDir, '甲类'), '③-1 前置：该键挂在甲类下')

    const fastDir = copyDir(baseDir)
    const slowDir = slowPathCopyOf(baseDir)
    const fastOut = recordOf(fastDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '通用' })
    const slowOut = recordOf(slowDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '通用' })

    for (const [label, dir, out] of [['快路径', fastDir, fastOut], ['慢路径', slowDir, slowOut]]) {
      const row = rowsOf(dir).find((item) => item.id === base.id)
      t.eq(out.action, 'updated', `${label}：应 updated（命中甲类旧条）`)
      t.eq(out.id, base.id, `${label}：id 应保持旧条 id`)
      t.eq(out.hits, 2, `${label}：hits 应累加到 2`)
      t.eq(out.typeName, '未分类', `${label}：typeName 应改成未分类`)
      t.eq(out.typeWarning, D1_WARNING, `${label}：显式泛化名应给 §0.1 D1 定稿提示`)
      t.eq(rowsOf(dir).length, 1, `${label}：不应新增行`)
      t.ok(row !== undefined, `${label}：应还能读到同一 id 的行`)
      t.eq(row && row.typeId, 'ty_other', `${label}：落库 typeId 应回落到 ty_other`)
      t.eq(taskIndexOf(readManifest(dir))[key], 'ty_other', `${label}：taskIndex 应改指 ty_other（甲类贡献摘除）`)
    }
    const fastManifest = readManifest(fastDir)
    t.eq(readShardRecordsOfTypes(fastDir, fastManifest, [typeIdOf(fastDir, '甲类')]).records.length, 0, '快路径：甲类分片里不得再留有这条旧行')
    const slowManifest = readManifest(slowDir)
    t.eq(readShardRecordsOfTypes(slowDir, slowManifest, [typeIdOf(slowDir, '甲类')]).records.length, 0, '慢路径写盘后：甲类分片里不得再留有这条旧行')
    console.log(`    ③-1 快=${JSON.stringify({ op: fastOut.action, id: fastOut.id, hits: fastOut.hits, type: fastOut.typeName })}；慢=${JSON.stringify({ op: slowOut.action, id: slowOut.id, hits: slowOut.hits, type: slowOut.typeName })}`)
  }

  // ③-2 「入参带 </note> 残渣」与「干净入参」算同一个键：两条入口都命中同一条并改类型。
  {
    const rawIntent = '清洗键</note>：同一行'
    const cleanIntent = '清洗键：同一行'
    const ACTION = '做法'
    const baseDir = newDir()
    const base = recordOf(baseDir).execute({ intent: rawIntent, action: ACTION, outcome: 'success', typeName: '甲类' })
    t.eq(rowsOf(baseDir)[0].intent, cleanIntent, '③-2 前置：残渣入参落库时已清洗')
    const key = taskKeyOf(cleanIntent, ACTION)
    t.eq(taskKeyOf(rawIntent, ACTION), key, '③-2 前置：残渣入参与干净入参同键')
    t.eq(taskIndexOf(readManifest(baseDir))[key], typeIdOf(baseDir, '甲类'), '③-2 前置：该键挂在甲类下')

    const fastDir = copyDir(baseDir)
    const slowDir = slowPathCopyOf(baseDir)
    const fastOut = recordOf(fastDir).execute({ intent: cleanIntent, action: ACTION, outcome: 'success', typeName: '乙类' })
    const slowOut = recordOf(slowDir).execute({ intent: cleanIntent, action: ACTION, outcome: 'success', typeName: '乙类' })
    for (const [label, dir, out] of [['快路径', fastDir, fastOut], ['慢路径', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `${label}：应 updated（清洗后的键命中旧条）`)
      t.eq(out.id, base.id, `${label}：id 应保持`)
      t.eq(out.hits, 2, `${label}：hits 应累加到 2`)
      t.eq(out.typeName, '乙类', `${label}：类型应改成乙类`)
      t.eq(rowsOf(dir).length, 1, `${label}：不应新增行`)
      t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '乙类'), `${label}：taskIndex 应改指乙类`)
    }
    console.log('    ③-2 残渣/干净入参同键：快慢两入口都 updated/同 id/hits=2')
  }
})

/* ------------------------------------------------------------------ */
/* ④ 跨类型放宽不外溢                                                   */
/* ------------------------------------------------------------------ */
await runCase('④ 跨类型放宽不外溢：同键异形态只改命中形态、taskId/kind/stepIndex/负样本/被取代条仍不合并（含 stepIndex 归一正控）', async (t) => {
  // ④-1 同一 intent+action 下两种形态（kind=task / kind=step）：只改 kind 匹配的那条，另一条与索引贡献不动。
  {
    const INTENT = '同键多形态'
    const ACTION = '同一做法'
    const dir = newDir()
    const rec = recordOf(dir)
    const taskRow = rec.execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '甲类', kind: 'task' })
    const stepRow = rec.execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 1 })
    t.eq(rowsOf(dir).length, 2, '④-1 前置：两种形态应是两条')
    const key = taskKeyOf(INTENT, ACTION)
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '④-1 前置：同键只记一个类型')

    const out = rec.execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '乙类', kind: 'task' })
    const rows = rowsOf(dir)
    t.eq(out.action, 'updated', '④-1：应命中 kind=task 的旧条')
    t.eq(out.id, taskRow.id, '④-1：id 应是 task 那条')
    t.eq(out.hits, 2, '④-1：只有命中的行 hits 累加')
    t.eq(out.typeName, '乙类', '④-1：命中行类型改成乙类')
    t.eq(rows.length, 2, '④-1：行数不变')
    const stepAfter = rows.find((item) => item.id === stepRow.id)
    t.eq(stepAfter.typeName, '甲类', '④-1：kind=step 那条类型不得被连带改掉')
    t.eq(stepAfter.hits, 1, '④-1：kind=step 那条 hits 不得变')
    const indexed = String(taskIndexOf(readManifest(dir))[key] || '').split(',').map((item) => item.trim())
    t.ok(indexed.includes(typeIdOf(dir, '乙类')), '④-1：索引应保留乙类贡献')
    t.ok(indexed.includes(typeIdOf(dir, '甲类')), '④-1：索引应保留仍在甲类的 step 条贡献')
    console.log(`    ④-1 同键两形态：task→乙类/hits2，step 保持甲类/hits1；索引=${JSON.stringify(taskIndexOf(readManifest(dir))[key])}`)
  }

  // ④-2 taskId 不同（kind=task）：即使显式换类型也不得合并。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const first = rec.execute({ intent: '白盒探针：taskId 门', action: '同一做法', outcome: 'success', typeName: '甲类', taskId: 'T1' })
    const other = rec.execute({ intent: '白盒探针：taskId 门', action: '同一做法', outcome: 'success', typeName: '乙类', taskId: 'T2' })
    t.eq(other.action, 'added', '④-2 taskId 不同：不得合并')
    t.ok(other.id !== first.id, '④-2：id 应不同')
    t.eq(rowsOf(dir).length, 2, '④-2：应留下 2 条')
    t.eq(rowsOf(dir).find((item) => item.id === first.id).hits, 1, '④-2：原行 hits 不得变')
  }

  // ④-3 kind 不同（step vs task）：不得合并。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step = rec.execute({ intent: '白盒探针：kind 门', action: '同一做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 1 })
    const task = rec.execute({ intent: '白盒探针：kind 门', action: '同一做法', outcome: 'success', typeName: '乙类', kind: 'task' })
    t.eq(task.action, 'added', '④-3 kind 不同：不得合并')
    t.ok(task.id !== step.id, '④-3：id 应不同')
    t.eq(rowsOf(dir).length, 2, '④-3：应留下 2 条')
  }

  // ④-4 stepIndex 不同：同 kind=step/taskId 也不是同一步，不得合并。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step1 = rec.execute({ intent: '白盒探针：step 门', action: '同一做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 1 })
    const step2 = rec.execute({ intent: '白盒探针：step 门', action: '同一做法', outcome: 'success', typeName: '乙类', kind: 'step', taskId: 'T1', stepIndex: 2 })
    t.eq(step2.action, 'added', '④-4 stepIndex 不同：不得合并')
    t.ok(step2.id !== step1.id, '④-4：id 应不同')
    t.eq(rowsOf(dir).length, 2, '④-4：应留下 2 条')
    t.eq(rowsOf(dir).find((item) => item.id === step1.id).hits, 1, '④-4：原 step1 hits 不得变')
  }

  // ④-5 正控：stepIndex 用字符串 '1' 与数字 1 归一为同一步 → 应合并（证明 ④-4 的「不合并」有区分度）。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step1 = rec.execute({ intent: '白盒探针：step 归一', action: '同一做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 1 })
    const stepStr = rec.execute({ intent: '白盒探针：step 归一', action: '同一做法', outcome: 'success', typeName: '乙类', kind: 'step', taskId: 'T1', stepIndex: '1' })
    t.eq(stepStr.action, 'updated', "④-5 stepIndex '1' 应归一为 1 并合并")
    t.eq(stepStr.id, step1.id, '④-5：id 不变')
    t.eq(stepStr.hits, 2, '④-5：hits 累加到 2')
    t.eq(stepStr.typeName, '乙类', '④-5：类型改成乙类')
    t.eq(rowsOf(dir).length, 1, '④-5：不应新增行')
  }

  // ④-6 退休负样本：异类型成功不得退休、不得改类型/hits。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const neg = rec.execute({ intent: '白盒探针：负样本退休', action: '同一做法', outcome: 'failed', typeName: '甲类' })
    const pos = rec.execute({ intent: '白盒探针：负样本退休', action: '同一做法', outcome: 'success', typeName: '乙类' })
    const negRow = rowsOf(dir).find((item) => item.id === neg.id)
    t.eq(pos.action, 'added', '④-6 负样本：跨类型成功应新开')
    t.eq(pos.retired, undefined, '④-6 负样本：不得退休别的类型下的负样本')
    t.eq(negRow.retired_at, undefined, '④-6 负样本：不得被标 retired_at')
    t.eq(negRow.typeName, '甲类', '④-6 负样本：类型不得被改')
    t.eq(negRow.hits, 1, '④-6 负样本：hits 不得被改')
    t.eq(rowsOf(dir).length, 2, '④-6 负样本：应留下正负对照 2 条')
  }

  // ④-7 已被取代条：跨类型重记不得更新/复活已隐藏行。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const first = rec.execute({ intent: '白盒探针：被取代条', action: '做法甲', outcome: 'success', typeName: '甲类' })
    const second = rec.execute({ intent: '白盒探针：被取代条', action: '做法乙', outcome: 'success', typeName: '甲类' })
    t.eq(second.action, 'superseded', '④-7 前置：不同做法应取代旧做法')
    const retype = rec.execute({ intent: '白盒探针：被取代条', action: '做法甲', outcome: 'success', typeName: '乙类' })
    const firstRow = rowsOf(dir).find((item) => item.id === first.id)
    t.eq(retype.action, 'added', '④-7：已被取代条不得被跨类型重记更新')
    t.ok(retype.id !== first.id, '④-7：id 应不同')
    t.eq(rowsOf(dir).length, 3, '④-7：应留下 3 条')
    t.eq(firstRow.typeName, '甲类', '④-7：被取代行类型不得被改')
    t.eq(firstRow.hits, 1, '④-7：被取代行 hits 不得被改')
    t.ok(typeof firstRow.superseded_by === 'string' && firstRow.superseded_by !== '', '④-7：取代指针应保持')
  }
  console.log('    不外溢：同键异形态只改命中形态；taskId/kind/stepIndex/负样本/被取代条均未被跨类型放宽带崩；stepIndex 归一正控通过')
})

/* ------------------------------------------------------------------ */
/* ⑤ GENERIC_TYPE_NAMES 含「通用」（历史遗留类型 / 非泛化词 / 未分类）    */
/* ------------------------------------------------------------------ */
await runCase('⑤「通用」：历史遗留「通用」类型不被复用，「通用类/通用工具」不是泛化词，显式「未分类」同判 generic-name', async (t) => {
  // ⑤-1 库里已有历史遗留的「通用」类型：显式给「通用」仍判 generic-name，不得复用它、也不得新建。
  {
    const dir = newDir()
    recordOf(dir).execute({ intent: '铺底经验', action: '铺底做法', outcome: 'success', typeName: '甲类' })
    const store = readStore(dir)
    store.types.push({ id: 'ty_legacy_generic', name: '通用', description: '历史遗留类型', createdAt: new Date().toISOString() })
    writeStore(dir, store)
    const beforeTypes = typesOf(dir).length
    const out = recordOf(dir).execute({ intent: '遗留通用探针', action: '做法', outcome: 'success', typeName: '通用' })
    t.eq(out.typeName, '未分类', '⑤-1：显式「通用」应落未分类（即使库里已有同名类型）')
    t.eq(out.typeWarning, D1_WARNING, '⑤-1：应给 §0.1 D1 定稿提示')
    t.eq(out.typeCreated, undefined, '⑤-1：不得报 typeCreated')
    t.eq(out.typeMergedInto, undefined, '⑤-1：不得并入历史遗留的「通用」类型')
    t.eq(typesOf(dir).length, beforeTypes, '⑤-1：类型数量不得变化')
    t.ok(typesOf(dir).some((item) => item.name === '通用' && item.id === 'ty_legacy_generic'), '⑤-1：历史遗留类型应原样保留（不是被清掉）')
    t.eq(rowsOf(dir).find((item) => item.id === out.id).typeName, '未分类', '⑤-1：落库类型应为未分类')
  }

  // ⑤-2 resolve 单元级：泛化词是精确匹配，不是前缀/包含匹配；「未分类」本身也判 generic-name。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const prefix = resolveTypeForRecord(store, '通用类')
    const suffix = resolveTypeForRecord(store, '通用工具')
    t.eq(prefix.created, true, '⑤-2：「通用类」不是泛化词，应新建')
    t.eq(prefix.type.name, '通用类', '⑤-2：应建出「通用类」')
    t.eq(suffix.created, true, '⑤-2：「通用工具」不是泛化词，应新建')
    t.eq(suffix.type.name, '通用工具', '⑤-2：应建出「通用工具」')
    for (const [label, raw] of [
      ['通用', '通用'],
      ['前后空格', '  通用  '],
      ['尾随换行', '通用\n'],
      ['未分类', '未分类'],
    ]) {
      const generic = resolveTypeForRecord(store, raw)
      t.eq(generic.reason, 'generic-name', `⑤-2 ${label}：应判 generic-name`)
      t.eq(generic.created, false, `⑤-2 ${label}：不得新建类型`)
      t.eq(generic.type.id, 'ty_other', `⑤-2 ${label}：应回落到系统未分类`)
    }
    t.ok(!store.types.some((item) => item.name === '通用'), '⑤-2：类型表里不得出现「通用」')
    t.ok(!store.types.some((item) => item.name === '未分类' && item.id !== 'ty_other'), '⑤-2：不得造出第二个「未分类」类型')
  }

  // ⑤-3 工具级显式「未分类」：落未分类 + D1 提示 + 不新建。
  {
    const dir = newDir()
    const out = recordOf(dir).execute({ intent: '显式未分类探针', action: '做法', outcome: 'success', typeName: '未分类' })
    t.eq(out.typeName, '未分类', '⑤-3：显式「未分类」应落未分类')
    t.eq(out.typeWarning, D1_WARNING, '⑤-3：应给 §0.1 D1 定稿提示')
    t.eq(out.typeCreated, undefined, '⑤-3：不得报 typeCreated')
    t.eq(typesOf(dir).length, 1, '⑤-3：类型表只应有系统「未分类」')
    t.ok(!typesOf(dir).some((item) => item.name === '通用'), '⑤-3：不得出现「通用」类型')
  }
  console.log('    通用：历史遗留同名类型不复用；「通用类/通用工具」可新建；「通用/未分类」均 generic-name 回落 ty_other')
})

/* ------------------------------------------------------------------ */
/* ⑥ 门槛 (0,1] 与 routeCluster({minScore:0}) 入参契约并存              */
/* ------------------------------------------------------------------ */
await runCase('⑥ 门槛只认 (0,1]：1.0000001 回落 0.08、1 生效、true/false 强转、字符串/数组强转；routeCluster(minScore:0) 仍合法', async (t) => {
  const template = seedClusterTemplate()
  const store = readStore(template)
  const BOUNDARY = '黑盒测试第1轮：技能复用回执样例'
  const STRONG = '黑盒测试：技能复用回执'
  const boundaryScore = Number(routeCluster(store, BOUNDARY).score)
  const strongScore = Number(routeCluster(store, STRONG).score)
  t.eq(AUTO_ROUTE_MIN_SCORE, 0.08, '前置：cluster.js 的 AUTO_ROUTE_MIN_SCORE 必须是 0.08')
  t.ok(boundaryScore > 0.05 && boundaryScore < 0.08, `前置：边界探针分数应落在 (0.05,0.08)，实际 ${boundaryScore}`)
  t.ok(strongScore > 0.08 && strongScore < 1, `前置：强探针分数应落在 (0.08,1)，实际 ${strongScore}`)

  // 函数入参 minScore:0 仍是既定合法契约（0 = 只要 top1 存在就选它）。
  const fnZero = routeCluster(store, BOUNDARY, { minScore: 0 })
  t.eq(fnZero.fallback, false, '⑥：routeCluster({minScore:0}) 应归族（函数入参 0 合法）')
  t.eq(Number(fnZero.score), boundaryScore, '⑥：函数入参 0 的分数应与默认调用一致')
  t.eq(routeCluster(store, BOUNDARY, { minScore: 0.08 }).fallback, true, '⑥ 对照：函数入参 0.08 时边界探针不归族')

  const run = (config, pathLabel) => {
    const dir = copyDir(template)
    return recordOf(dir, { autoRouteMinScore: config }).execute({
      intent: pathLabel,
      action: `⑥ 门槛 ${String(config)} ${pathLabel}`,
      outcome: 'unknown',
      origin: 'auto',
    })
  }
  const routed = (out) => out.routedCluster !== undefined

  // 配置 0：越界 → 回落 0.08。边界 0.0798 不归族（若把 0 当真，会归族）；强探针 0.1011 归族。
  const atZeroBoundary = run(0, BOUNDARY)
  t.eq(routed(atZeroBoundary), false, '配置 0：边界探针不得归族（0 越界，应回落 0.08）')
  t.eq(atZeroBoundary.typeWarning, undefined, '配置 0：自动记录不归族时不出「补一次 typeName」回执')
  const atZeroStrong = run(0, STRONG)
  t.eq(routed(atZeroStrong), true, '配置 0：强探针应归族（回落值 0.08 ≤ 强探针分数）')

  // 上界：1 本身在 (0,1] 内 → 门槛 1，强探针 0.1011 不归族；1.0000001 越界 → 回落 0.08，强探针归族。
  t.eq(routed(run(1, STRONG)), false, '配置 1：门槛取 1，强探针 0.1011 不该归族')
  t.eq(routed(run(1.0000001, STRONG)), true, '配置 1.0000001：越界应回落 0.08，强探针应归族')

  // Number 强转真值表：true→1（生效）、false→0（回落 0.08）、' 0.0798 '→0.0798（生效）、[0.0798]→0.0798（生效）。
  t.eq(routed(run(true, STRONG)), false, '配置 true：Number(true)=1 在 (0,1] 内 → 门槛 1，强探针不归族')
  t.eq(routed(run(false, STRONG)), true, '配置 false：Number(false)=0 越界 → 回落 0.08，强探针归族')
  t.eq(routed(run(' 0.0798 ', BOUNDARY)), true, "配置 ' 0.0798 '：数字字符串应生效（0.0798 ≥ 0.0798）")
  t.eq(routed(run([0.0798], BOUNDARY)), true, '配置 [0.0798]：Number 强转后 0.0798 在 (0,1] 内 → 生效（观察项：数组也被接受）')
  t.eq(routed(run(null, BOUNDARY)), false, '配置 null：Number(null)=0 越界 → 回落 0.08，边界探针不归族')
  t.eq(routed(run('', BOUNDARY)), false, "配置 ''：Number('')=0 越界 → 回落 0.08，边界探针不归族")
  console.log(`    探针分数：边界=${boundaryScore} 强=${strongScore}；配置 0→0.08、1→1、1.0000001→0.08、true→1、false→0.08、数组/字符串按 Number 强转；routeCluster(minScore:0) 合法`)
})

/* ------------------------------------------------------------------ */
/* ⑦ 合并后 verdict/pending/verdicts 与 usage 行字段不丢                */
/* ------------------------------------------------------------------ */
await runCase('⑦ 跨类型重记后 verdict/expectedG/predictionError/history/usage 不丢；多笔 verdicts {ok:2} 汇总；pending 不自列已判行', async (t) => {
  // ⑦-1 快路径：已判定条跨类型重记（outcome 合并）→ 字段保留、pending 过滤（R4 修复回归）、usage 行齐全。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const first = rec.execute({ intent: '白盒探针：已判定重记', action: '做法甲', outcome: 'success', typeName: '甲类', expectedG: 0.5, note: '第一次' })
    const other = rec.execute({ intent: '白盒探针：另一条待判定', action: '做法乙', typeName: '甲类' })
    t.eq(first.verdict, 'decided', '⑦-1 前置：第一条应 decided')
    t.eq(other.verdict, 'pending', '⑦-1 前置：另一条应 pending')

    const again = rec.execute({ intent: '白盒探针：已判定重记', action: '做法甲', outcome: 'partial', typeName: '乙类' })
    const row = rowsOf(dir).find((item) => item.id === first.id)
    t.eq(again.action, 'updated', '⑦-1：跨类型重记应 updated')
    t.eq(again.id, first.id, '⑦-1：id 应保持')
    t.eq(again.hits, 2, '⑦-1：hits 应累加到 2')
    t.eq(again.verdict, 'decided', '⑦-1：回执 verdict 仍为 decided')
    t.eq(again.typeName, '乙类', '⑦-1：回执类型应为乙类')
    const pendingIds = (again.pending || []).map((item) => item.id)
    t.ok(pendingIds.includes(other.id), '⑦-1：回执 pending 仍应列出另一条待判定')
    t.ok(!pendingIds.includes(first.id), `⑦-1：同一回执已把本条判成 decided，pending 不得再列它（实际 ${JSON.stringify(pendingIds)}）`)
    t.eq(row.verdict, 'decided', '⑦-1：落库 verdict 应为 decided')
    t.ok(typeof row.verdictAt === 'string' && row.verdictAt !== '', '⑦-1：落库 verdictAt 应为时间串')
    t.eq(row.decidedBy, 'model', '⑦-1：落库 decidedBy 应为 model')
    t.eq(row.expectedG, 0.5, '⑦-1：expectedG 不得丢')
    t.eq(row.predictionError, -0.2, '⑦-1：predictionError 应按本次实测重算（0.3 - 0.5 = -0.2）')
    t.eq(row.outcome, 'partial', '⑦-1：outcome 应更新为 partial')
    t.eq(row.G, 0.3, '⑦-1：G 应为 partial 的回报 0.3')
    t.eq(row.GOutcome, 0.3, '⑦-1：GOutcome 应为 0.3')
    t.eq(row.note, '第一次', '⑦-1：重记未给 note 时旧 note 不得丢')
    t.eq(row.typeName, '乙类', '⑦-1：落库类型应为乙类')
    t.eq(rowsOf(dir).length, 2, '⑦-1：应只有 2 条（原条 + 另一待判定条）')

    const usageRows = readUsage(dir, 50).filter((item) => item.tool === 'exp_record')
    const last = usageRows[usageRows.length - 1]
    t.ok(last !== undefined, '⑦-1：应有 usage 行')
    t.eq(last.op, 'updated', '⑦-1 usage：op 应为 updated')
    t.eq(last.id, first.id, '⑦-1 usage：id 应为被合并条')
    t.eq(last.hits, 2, '⑦-1 usage：hits 应为 2')
    t.eq(last.typeName, '乙类', '⑦-1 usage：typeName 应为乙类')
    t.eq(last.verdict, 'decided', '⑦-1 usage：verdict 应为 decided')
    t.eq(last.outcome, 'partial', '⑦-1 usage：outcome 应为 partial')
    t.eq(last.intent, '白盒探针：已判定重记', '⑦-1 usage：intent 应保留')
    t.eq(last.action, '做法甲', '⑦-1 usage：action 应保留')
    t.ok(Number(last.chars) > 0, '⑦-1 usage：chars 应为正数')
    t.ok(typeof last.at === 'string' && last.at !== '', '⑦-1 usage：at 时间戳应保留')
  }

  // ⑦-2 慢路径（verdicts 强制慢路径）：多笔回填汇总 {ok:2}，history 事件与本行合并都不丢，pending 清空。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const a = rec.execute({ intent: '白盒探针：多笔回填甲', action: '做法甲', typeName: '甲类' })
    const b = rec.execute({ intent: '白盒探针：多笔回填乙', action: '做法乙', typeName: '甲类' })
    t.eq(a.verdict, 'pending', '⑦-2 前置：a 应 pending')
    t.eq(b.verdict, 'pending', '⑦-2 前置：b 应 pending')
    const merged = rec.execute({
      intent: '白盒探针：多笔回填甲',
      action: '做法甲',
      outcome: 'success',
      typeName: '乙类',
      verdicts: [{ id: a.id, outcome: 'success' }, { id: b.id, outcome: 'success' }],
    })
    const rowA = rowsOf(dir).find((item) => item.id === a.id)
    const rowB = rowsOf(dir).find((item) => item.id === b.id)
    t.eq(merged.action, 'updated', '⑦-2：回填 + 跨类型应就地合并')
    t.eq(merged.id, a.id, '⑦-2：id 应保持')
    t.eq(merged.hits, 2, '⑦-2：hits 应累加到 2')
    t.eq(merged.typeName, '乙类', '⑦-2：类型应改成乙类')
    t.deepEq(merged.verdicts, { ok: 2 }, '⑦-2：两笔回填应汇总成 {ok:2}（字段不丢）')
    t.eq(merged.verdict, 'decided', '⑦-2：回执 verdict 应为 decided')
    t.eq(merged.pending, undefined, '⑦-2：两条都已判定，回执 pending 应为空')
    t.eq(rowA.verdict, 'decided', '⑦-2：a 应 decided')
    t.eq(rowA.decidedBy, 'model', '⑦-2：a 的 decidedBy 应为 model')
    t.eq(rowA.typeName, '乙类', '⑦-2：a 的类型应为乙类')
    t.ok(Array.isArray(rowA.history) && rowA.history.some((event) => event && event.type === 'verdict'), '⑦-2：a 的 verdict history 事件不得丢')
    t.eq(rowB.verdict, 'decided', '⑦-2：b 应 decided')
    t.eq(rowB.outcome, 'success', '⑦-2：b 的 outcome 应为 success')
    t.eq(rowsOf(dir).length, 2, '⑦-2：应只有 2 条')
  }
  console.log('    ⑦：已判定条重记保留 expectedG/predictionError/note/verdict 且 pending 不自列；慢路径两笔回填 {ok:2}、history 保留')
})

/* ------------------------------------------------------------------ */
/* ⑧ 控制字符-only intent 的快路径定位（本轮新增角度，预期红）          */
/* ------------------------------------------------------------------ */
await runCase('⑧ 控制字符-only intent：R4 修复让它不入索引，但快路径跨类型纠正因此定位不到旧条（与慢路径分裂）', async (t) => {
  const INTENT = '\u0000 \u0001'
  const ACTION = '同一做法'
  const baseDir = newDir()
  const first = recordOf(baseDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '甲类' })
  t.eq(first.action, 'added', '⑧ 前置：控制字符-only intent 被工具接受并落库')
  t.eq(rowsOf(baseDir).length, 1, '⑧ 前置：应落 1 行')
  t.eq(taskKeyOf(INTENT, ACTION), '', '⑧ 前置：R4 修复后控制字符-only intent 的键为空')
  const index = taskIndexOf(readManifest(baseDir))
  t.eq(Object.keys(index).length, 0, '⑧ 前置：空键不进 taskIndex（索引为空对象）')

  const fastDir = copyDir(baseDir)
  const slowDir = slowPathCopyOf(baseDir)
  const fastAttempt = attempt(() => recordOf(fastDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '乙类' }))
  const slowAttempt = attempt(() => recordOf(slowDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '乙类' }))

  // 两条入口必须对「这条输入是可纠正的旧条」给出一致判断（要么都拒、要么都改）。
  t.eq(fastAttempt.ok, slowAttempt.ok, `⑧：快/慢路径的接受/拒绝必须一致（快=${JSON.stringify(fastAttempt.ok ? fastAttempt.value.action : fastAttempt.error)} 慢=${JSON.stringify(slowAttempt.ok ? slowAttempt.value.action : slowAttempt.error)}）`)
  if (fastAttempt.ok && slowAttempt.ok) {
    const fastOut = fastAttempt.value
    const slowOut = slowAttempt.value
    t.eq(fastOut.action, slowOut.action, `⑧：快/慢路径 op 必须一致（快=${fastOut.action} 慢=${slowOut.action}）`)
    t.eq(fastOut.id, slowOut.id, '⑧：快/慢路径必须命中同一条（id 相同）')
    t.eq(rowsOf(fastDir).length, rowsOf(slowDir).length, '⑧：快/慢路径落库行数必须一致')
    t.eq(fastOut.action, 'updated', '⑧：旧条已落库且显式给了新类型，快路径也应就地改类型而不是新开')
    t.eq(fastOut.id, first.id, '⑧：快路径应保持旧条 id')
    t.eq(fastOut.hits, 2, '⑧：快路径 hits 应累加到 2')
    t.eq(fastOut.typeName, '乙类', '⑧：快路径类型应改成乙类')
    t.eq(rowsOf(fastDir).length, 1, '⑧：快路径不应新增行')
  }
  console.log(`    ⑧ 实测：fast=${JSON.stringify(fastAttempt.ok ? { op: fastAttempt.value.action, id: fastAttempt.value.id, hits: fastAttempt.value.hits, type: fastAttempt.value.typeName, rows: rowsOf(fastDir).length } : { error: fastAttempt.error })}`)
  console.log(`    ⑧ 实测：slow=${JSON.stringify(slowAttempt.ok ? { op: slowAttempt.value.action, id: slowAttempt.value.id, hits: slowAttempt.value.hits, type: slowAttempt.value.typeName, rows: rowsOf(slowDir).length } : { error: slowAttempt.error })}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
