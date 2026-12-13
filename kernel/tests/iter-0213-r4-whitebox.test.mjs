/**
 * 0.21.3 主分类口径 · 第 4 轮白盒（专攻 R1 新修复的实现细节 · 新一轮角度）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1/D2/D3、§14 九项、§21.1、§22（实施记录）、§23（R1/R2 修复）。
 *
 * 工作树基线：HEAD 2b4c536 + 工作树里未提交的 R3 修复（store.js 的 allowRetype/typeFromRoute/effectiveType，
 * tools.js 的 fastTypeCreated/路由类型快路径）。本轮只读验证，不改内核、不改既有用例断言、不删用例；
 * 未 commit / push / install / 重启。
 *
 * 与 R1/R2/R3 白盒的分工：
 *   R1 钉旧取值表达式与旧真值表；R2 钉门槛/origin/typeWarning/快慢入口/shadow/配置合并/提示段；
 *   R3 用**工具入口**覆盖 ①②③④⑦。本轮刻意换到**更底层/更靠边**的观测点，打 R3 没覆盖的实现细节：
 *   ① `upsertExperience` **store 级**真值表：显式同/异（已存在/新建）/未给/空串/空白/无主继承/`typeFromRoute` 守卫，
 *      直接钉 allowRetype 布尔表达式与 R3 新增的路由类型守卫（R3 只在工具入口测行为）；
 *   ② taskKeyOf 同源：500/2000 截断、**emoji 双字节落在截断点仍整对保留**（R3 用的是全被截掉的 600 emoji）、
 *      控制字符、`taskIndex` 定位键——每条都比 R3 更靠边界；
 *   ③ 快/慢路径同一个键命中同一条，**方向换成「未分类 → 命名类型」**（R3 测的是甲类 → 乙类）：
 *      旧行在 `ty_other` 分片里，验快路径会按 taskIndex 把未分类分片一起读进来、改类型后旧分片物理清空；
 *   ④ 不外溢：**同一夹具里**同类型负样本该退休、跨类型负样本不得退休（R3 是两个独立夹具）；
 *      deleted_at 墓碑不得被合并（R3 未测）；taskId/kind/stepIndex 三关复验；
 *   ⑤ 「通用」：`resolveTypeForRecord` 单元级 generic-name（先于相似类型名合并），R3 只从工具回执看；
 *   ⑥ 门槛：用 0.0798 的**边界探针**（R3 用 0.0188/0.1011），验配置 0 → 0.08 不路由、0.05/0.079 生效、
 *      0.08 不路由，同时 routeCluster({minScore:0}) 仍合法；
 *   ⑦ 合并后 verdict/pending/verdicts/usage 字段不丢（快路径 outcome 合并 + 慢路径 verdicts 回填）；
 *   ⑧ 本轮新增角度（预期红）：同一回执里 `pending` 不得列出已被本条判成 decided 的行——R4 找到的缺陷证据。
 *
 * 只测不改。未 commit / push / install / 重启。
 * Run: node kernel/tests/iter-0213-r4-whitebox.test.mjs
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-0213-r4-wb-'))
/** autoBind:false：不读真实会话目录，sessionId 留空，结果可重复。 */
const toolsOf = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, autoBind: false, ...config })
const recordOf = (dir, config = {}) => toolsOf(dir, config).find((tool) => tool.name === 'engram_record')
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
  return dir
}
/** 计划书 §0.1 D1 定稿的缺省回执原文。 */
const D1_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/
const SEED_INTENT = (index) => `黑盒测试第 ${index} 轮：技能复用回执`
const SEED_ACTION = '只走工具入口调用，断言回执三态与 usage 契约'
/** 边界探针：分数 0.0798，落在 (0.05, 0.08)（R3 用的是 0.0188/0.1011，区分不了 0.05 与 0.08）。 */
const PROBE_BOUNDARY = '黑盒测试第1轮：技能复用回执样例'

/** 造一个真实簇（测试迭代）的模板库；每个用例拿复制品，互不污染。 */
function seedClusterTemplate() {
  const dir = newDir()
  const record = recordOf(dir)
  for (const index of [1, 2, 3]) {
    record.execute({ intent: SEED_INTENT(index), action: SEED_ACTION, outcome: 'success', typeName: '测试迭代' })
  }
  return dir
}

/* ------------------------------------------------------------------ */
/* ① allowRetype 真值表（store 级）                                     */
/* ------------------------------------------------------------------ */
await runCase('① allowRetype 真值表（store 级）：显式同/异=就地改；未给/空串/空白=继承；无主=未分类；typeFromRoute 不触发', async (t) => {
  const store = { version: 1, types: [], clusters: [], experiences: [] }
  const upsert = (input) => upsertExperience(store, input, { skipClusters: true })
  const first = upsert({ intent: '白盒④真值表', action: '同一做法', outcome: 'success', type: '甲类' })
  const 甲Id = typeIdOfInStore(store, '甲类')
  t.eq(first.action, 'added', '前置：第一条应 added')
  t.eq(first.experience.typeName, '甲类', '前置：第一条应落甲类')
  // 预置一个「已存在」的乙类，供「显式不同且已存在」这一格使用。
  resolveTypeForRecord(store, '乙类')
  const 乙Id = typeIdOfInStore(store, '乙类')

  // A. 显式给同一个已存在类型：仍走重复合并，类型不变。
  const same = upsert({ intent: '白盒④真值表', action: '同一做法', outcome: 'success', type: '甲类' })
  t.eq(same.action, 'updated', 'A 同类型：应 updated')
  t.eq(same.experience.id, first.experience.id, 'A 同类型：id 不变')
  t.eq(same.experience.hits, 2, 'A 同类型：hits 累加到 2')
  t.eq(same.experience.typeId, 甲Id, 'A 同类型：typeId 不变')

  // B. 显式给另一个「已存在」类型：跨类型就地改，不新增行、不新建类型。
  const other = upsert({ intent: '白盒④真值表', action: '同一做法', outcome: 'success', type: '乙类' })
  t.eq(other.action, 'updated', 'B 跨到已存在类型：应 updated')
  t.eq(other.experience.id, first.experience.id, 'B 跨类型：id 不变（就地改，不是新增）')
  t.eq(other.experience.hits, 3, 'B 跨类型：hits 累加到 3')
  t.eq(other.experience.typeId, 乙Id, 'B 跨类型：typeId 应改成乙类')
  t.eq(other.experience.typeName, '乙类', 'B 跨类型：typeName 应改成乙类')
  t.eq(store.experiences.length, 1, 'B 跨类型：store 里只能有 1 条（没有新旧两台的重复）')

  // C. 显式给一个全新类型：跨类型就地改 + 建类型（created=true 要在合并回执里保留）。
  const fresh = upsert({ intent: '白盒④真值表', action: '同一做法', outcome: 'success', type: '丙类' })
  const 丙Id = typeIdOfInStore(store, '丙类')
  t.eq(fresh.action, 'updated', 'C 跨到新类型：应 updated')
  t.eq(fresh.experience.id, first.experience.id, 'C 跨到新类型：id 不变')
  t.eq(fresh.experience.hits, 4, 'C 跨到新类型：hits 累加到 4')
  t.eq(fresh.experience.typeId, 丙Id, 'C 跨到新类型：typeId 应指向丙类')
  t.eq(fresh.type.created, true, 'C 跨到新类型：合并回执应保留 created=true')

  // D/E/F. 未给 / 空串 / 纯空白：走 0.13 的「继承旧条类型」再按旧逻辑合并，不算跨类型改写。
  for (const [label, input] of [
    ['D 未给', {}],
    ['E 空串', { type: '' }],
    ['F 纯空白', { type: '   ' }],
  ]) {
    const out = upsert({ intent: '白盒④真值表', action: '同一做法', outcome: 'success', ...input })
    t.eq(out.action, 'updated', `${label}：应 updated（继承旧类型后合并）`)
    t.eq(out.experience.id, first.experience.id, `${label}：id 不变`)
    t.eq(out.experience.typeName, '丙类', `${label}：应继承旧条类型「丙类」`)
    t.eq(out.type.reason, 'inherited', `${label}：回执 type.reason 应为 inherited`)
    t.eq(out.type.type.id, 丙Id, `${label}：回执 type.type 应指向继承到的丙类`)
  }
  t.eq(store.experiences.length, 1, 'A~F：六次重记都应合并到同一条')
  t.eq(store.experiences[0].hits, 7, 'A~F：hits 应累加到 7')

  // G. 「未给」且没有可继承的旧类型：仍按旧逻辑落未分类（这是 D1 允许的落点，不是跨类型改写）。
  const empty = { version: 1, types: [], clusters: [], experiences: [] }
  const untyped = upsertExperience(empty, { intent: '无主探针', action: '做法', outcome: 'success' }, { skipClusters: true })
  t.eq(untyped.action, 'added', 'G 无主：第一条应 added')
  t.eq(untyped.experience.typeName, '未分类', 'G 无主：应落未分类')
  t.eq(untyped.type.reason, 'no-type', 'G 无主：回执 reason 应为 no-type')

  // H. 路由类型守卫（R3 修复）：hasExplicitType 为真但类型来自引擎路由时，不得触发跨类型就地改写。
  const routed = { version: 1, types: [], clusters: [], experiences: [] }
  const base = upsertExperience(routed, { intent: '路由守卫探针', action: '做法', outcome: 'success', type: '甲类' }, { skipClusters: true })
  const retyped = upsertExperience(routed, {
    intent: '路由守卫探针',
    action: '做法',
    outcome: 'success',
    type: '乙类',
    typeFromRoute: true,
  }, { skipClusters: true })
  t.eq(retyped.action, 'added', 'H typeFromRoute：路由类型不得触发跨类型合并，应新开一条')
  t.eq(retyped.experience.typeName, '乙类', 'H typeFromRoute：新条落路由给的类型')
  t.eq(routed.experiences.length, 2, 'H typeFromRoute：应有 2 条（手动甲类 + 路由乙类）')
  t.eq(routed.experiences[0].id, base.experience.id, 'H typeFromRoute：原甲类行的 id 不变')
  t.eq(routed.experiences[0].typeName, '甲类', 'H typeFromRoute：原甲类行的类型不得被路由改写')
  t.eq(routed.experiences[0].hits, 1, 'H typeFromRoute：原甲类行 hits 不得被累加')
  console.log('    真值表：显式同/异(已存在/新建)=就地改；未给/空串/空白=继承；无主=未分类；typeFromRoute=新开')
  console.log(`    A~F 同一行 hits=${store.experiences[0].hits}；typeId 甲类(${甲Id})→乙类(${乙Id})→丙类(${丙Id})`)
})

/** 只在 store 级用例里用：按类型名取 store.types 里的 id（不落盘、不走 readStore）。 */
function typeIdOfInStore(store, name) {
  const type = (store.types || []).find((item) => item.name === name)
  return type === undefined ? null : type.id
}

/* ------------------------------------------------------------------ */
/* ② taskKeyOf 与落库值同源（更靠边的截断/编码）                         */
/* ------------------------------------------------------------------ */
await runCase('② taskKeyOf 与落库值同源：超长 intent/action、emoji 截断点整对保留、控制字符、taskIndex 同键', async (t) => {
  // ②-1 超长 intent：1200 码点 → 落库 500 码点 + …，键与落库值同源，索引也认这个键。
  {
    const dir = newDir()
    const intent = '整'.repeat(1200)
    const action = '做法'
    recordOf(dir).execute({ intent, action, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(intent, action)
    t.eq(Array.from(row.intent).length, 500, '②-1 超长 intent 应截到 500 码点')
    t.ok(row.intent.endsWith('…'), '②-1 超长 intent 应带省略号')
    t.eq(taskKeyOf(intent, action), key, '②-1 taskKeyOf 必须稳定（幂等）')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-1 taskKeyHash(落库行) 必须等于入参键')
    t.eq(taskKeyOf(row.intent, row.action), key, '②-1 对已截断值再算键仍应同源')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-1 manifest.taskIndex 必须登记同一个键')
  }

  // ②-2 超长 action：2600 码点 → 落库 2000 码点 + …。
  {
    const dir = newDir()
    const intent = '长动作意图'
    const action = '做'.repeat(2600)
    recordOf(dir).execute({ intent, action, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(intent, action)
    t.eq(Array.from(row.action).length, 2000, '②-2 超长 action 应截到 2000 码点')
    t.ok(row.action.endsWith('…'), '②-2 超长 action 应带省略号')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-2 taskKeyHash(落库行) 必须等于入参键')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-2 manifest.taskIndex 必须登记同一个键')
  }

  // ②-3 emoji 恰好被截断点切开：498 个 a + 😀 + 10 个 x（UTF-16 长 510）→
  //      按码点截到 499 码点（含整个 😀）+ …；若按 UTF-16 硬切会留下孤立代理项。
  {
    const dir = newDir()
    const intent = `${'a'.repeat(498)}😀${'x'.repeat(10)}`
    const action = '做法'
    recordOf(dir).execute({ intent, action, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(intent, action)
    t.eq(Array.from(row.intent).length, 500, '②-3 emoji 截断：落库应为 500 码点')
    t.ok(row.intent.includes('😀'), '②-3 emoji 截断：截断点上的 emoji 必须整对保留（不能被劈掉）')
    t.ok(row.intent.endsWith('😀…'), `②-3 emoji 截断：应以「😀…」结尾，实际结尾 ${JSON.stringify(row.intent.slice(-4))}`)
    t.ok(!LONE_SURROGATE.test(row.intent), '②-3 emoji 截断：落库值不得出现孤立代理项')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-3 emoji 截断：taskKeyHash(落库行) 必须等于入参键')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-3 emoji 截断：taskIndex 必须登记同一个键')
  }

  // ②-4 控制字符：sanitizeField 只 trim，正文里的 \0/\1/\a/\e 原样保留，键仍同源。
  {
    const dir = newDir()
    const intent = '控制\u0000字符\u0001探针\u0007'
    const action = '做法\n换行\t制表\u001b'
    recordOf(dir).execute({ intent, action, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir)[0]
    const key = taskKeyOf(intent, action)
    t.eq(row.intent, intent, '②-4 控制字符：intent 应原样保留（只 trim，不删正文控制字符）')
    t.eq(row.action, action, '②-4 控制字符：action 应原样保留')
    t.eq(taskKeyHash(row.intent, row.action), key, '②-4 控制字符：taskKeyHash(落库行) 必须等于入参键')
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), '②-4 控制字符：taskIndex 必须登记同一个键')
  }
  console.log('    同源已验证：500/2000 码点截断、emoji 双字节整对保留、控制字符原样；键同时出现在 taskIndex')
})

/* ------------------------------------------------------------------ */
/* ③ 快/慢路径同一个键命中同一条（方向：未分类 → 命名类型）              */
/* ------------------------------------------------------------------ */
await runCase('③ 快/慢路径同一个键命中同一条：未分类→甲类，id 不变、hits 累加、typeId 改对、旧分片物理清空', async (t) => {
  const INTENT = '白盒探针：未分类改类型'
  const ACTION = '同一做法'
  const baseDir = newDir()
  const baseOut = recordOf(baseDir).execute({ intent: INTENT, action: ACTION, outcome: 'success' })
  t.eq(baseOut.typeName, '未分类', '前置：第一条应落未分类')
  const key = taskKeyOf(INTENT, ACTION)
  t.eq(taskIndexOf(readManifest(baseDir))[key], 'ty_other', '前置：taskIndex 应把该键挂在 ty_other 下')

  const fastDir = copyDir(baseDir)
  const slowDir = slowPathCopyOf(baseDir)
  t.eq(readManifest(slowDir), null, '前置：慢路径夹具开场没有 manifest')

  // 快路径：显式甲类。目标类型分片里没有旧条，必须靠 taskIndex 把 ty_other 分片也读进来。
  const fastOut = recordOf(fastDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '甲类' })
  // 慢路径：老库单文件全量读。
  const slowOut = recordOf(slowDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '甲类' })

  for (const [label, dir, out] of [['快路径', fastDir, fastOut], ['慢路径', slowDir, slowOut]]) {
    const rows = rowsOf(dir)
    const row = rows.find((item) => item.id === baseOut.id)
    t.eq(out.action, 'updated', `${label}：应 updated（命中未分类旧条）`)
    t.eq(out.id, baseOut.id, `${label}：id 应保持旧条 id`)
    t.eq(out.hits, 2, `${label}：hits 应累加到 2`)
    t.eq(out.typeName, '甲类', `${label}：typeName 应改成甲类`)
    t.eq(rows.length, 1, `${label}：不应新增行`)
    t.ok(row !== undefined, `${label}：应还能读到同一 id 的行`)
    t.eq(row.typeId, typeIdOf(dir, '甲类'), `${label}：typeId 应指向甲类`)
    t.eq(row.typeName, '甲类', `${label}：落库 typeName 应为甲类`)
    t.eq(taskIndexOf(readManifest(dir))[key], typeIdOf(dir, '甲类'), `${label}：taskIndex 应改指甲类（ty_other 贡献摘除）`)
  }
  t.eq(fastOut.id, slowOut.id, '快/慢路径应命中同一条（id 相同）')
  t.eq(fastOut.hits, slowOut.hits, '快/慢路径 hits 必须一致')
  t.eq(typeIdOf(fastDir, '甲类'), typeIdOf(slowDir, '甲类'), '快/慢路径建出的甲类 typeId 应相同（名字派生）')

  // 旧类型分片必须物理清空：只靠 taskIndex 指过去还不够，分片里留着旧行下次会被再读出来。
  const fastManifest = readManifest(fastDir)
  const otherShard = readShardRecordsOfTypes(fastDir, fastManifest, ['ty_other']).records
  t.eq(otherShard.length, 0, '快路径：ty_other 分片里不得再留有这条旧行')
  const namedShard = readShardRecordsOfTypes(fastDir, fastManifest, [typeIdOf(fastDir, '甲类')]).records
  t.ok(namedShard.some((item) => item.id === baseOut.id), '快路径：甲类分片里应有改好类型的同一条')
  console.log(`    快=${JSON.stringify({ op: fastOut.action, id: fastOut.id, hits: fastOut.hits, type: fastOut.typeName })}`)
  console.log(`    慢=${JSON.stringify({ op: slowOut.action, id: slowOut.id, hits: slowOut.hits, type: slowOut.typeName })}；索引 ty_other → 甲类`)
})

/* ------------------------------------------------------------------ */
/* ④ 跨类型放宽不外溢                                                   */
/* ------------------------------------------------------------------ */
await runCase('④ 跨类型放宽不外溢：同类型负样本该退休/跨类型不得退休、deleted 墓碑不合并、taskId/kind/stepIndex 仍卡住', async (t) => {
  // ④-1 同一个夹具里两种负样本：甲类负样本应被同类型成功退休，乙类负样本不得被跨类型连带退休。
  //      为什么手工造乙类负样本：工具入口连续记两条 failed（甲/乙）会先按 allowRetype 合并成一条，
  //      造不出「两条同做法负样本」的对照；这里直接写库造出另一类型的独立负样本（白盒夹具，不是产品路径）。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const neg甲 = rec.execute({ intent: '白盒探针：负样本收口', action: '同一做法', outcome: 'failed', typeName: '甲类' })
    const store = readStore(dir)
    const 乙Id = 'ty_r4_neg_b'
    store.types.push({ id: 乙Id, name: '乙类', description: '', createdAt: new Date().toISOString() })
    const base = store.experiences.find((item) => item.id === neg甲.id)
    store.experiences.push({
      ...JSON.parse(JSON.stringify(base)),
      id: 'ex_r4_neg_b',
      taskId: 'ex_r4_neg_b',
      typeId: 乙Id,
      typeName: '乙类',
    })
    writeStore(dir, store)
    const pos甲 = rec.execute({ intent: '白盒探针：负样本收口', action: '同一做法', outcome: 'success', typeName: '甲类' })
    const rows = rowsOf(dir)
    const row甲 = rows.find((item) => item.id === neg甲.id)
    const row乙 = rows.find((item) => item.id === 'ex_r4_neg_b')
    t.eq(pos甲.action, 'added', '④-1：正负翻转仍应新开（负样本保留）')
    t.ok(Array.isArray(pos甲.retired) && pos甲.retired.includes(neg甲.id), `④-1：同类型负样本应被退休，实际 retired=${JSON.stringify(pos甲.retired)}`)
    t.ok(row甲 !== undefined && typeof row甲.retired_at === 'string' && row甲.retired_at !== '', '④-1：甲类负样本应标 retired_at')
    t.ok(row乙 !== undefined, '④-1：乙类负样本（手造）应仍在库里')
    t.eq(row乙 && row乙.retired_at, undefined, '④-1：跨类型负样本不得被连带退休（放宽不外溢）')
    t.eq(row乙 && row乙.typeName, '乙类', '④-1：跨类型负样本类型不得被改')
    t.eq(row乙 && row乙.hits, 1, '④-1：跨类型负样本 hits 不得被改')
    t.eq(rows.length, 3, '④-1：应留下 3 条（甲负/乙负/甲正）')
  }

  // ④-2 deleted_at 墓碑：不在 active 里，跨类型重记不得更新/复活它。
  {
    const dir = newDir()
    recordOf(dir).execute({ intent: '白盒探针：墓碑', action: '同一做法', outcome: 'success', typeName: '甲类' })
    const store = readStore(dir)
    const tomb = store.experiences[0]
    tomb.deleted_at = new Date().toISOString()
    writeStore(dir, store)
    const out = recordOf(dir).execute({ intent: '白盒探针：墓碑', action: '同一做法', outcome: 'success', typeName: '乙类' })
    const rows = rowsOf(dir)
    const tombRow = rows.find((item) => item.id === tomb.id)
    t.eq(out.action, 'added', '④-2 墓碑：应新开一条，不得更新已删除行')
    t.ok(out.id !== tomb.id, '④-2 墓碑：新条 id 应与墓碑不同')
    t.eq(rows.length, 2, '④-2 墓碑：应有 2 条（墓碑 + 新条）')
    t.eq(tombRow.typeName, '甲类', '④-2 墓碑：墓碑类型不得被改')
    t.eq(tombRow.hits, 1, '④-2 墓碑：墓碑 hits 不得被改')
    t.ok(typeof tombRow.deleted_at === 'string' && tombRow.deleted_at !== '', '④-2 墓碑：deleted_at 必须保留')
  }

  // ④-3 taskId 不同：跨类型也越不过 taskId 门。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const first = rec.execute({ intent: '白盒探针：task 门', action: '同一做法', outcome: 'success', typeName: '甲类', taskId: 'T1' })
    const other = rec.execute({ intent: '白盒探针：task 门', action: '同一做法', outcome: 'success', typeName: '乙类', taskId: 'T2' })
    t.eq(other.action, 'added', '④-3 taskId 不同：不得合并')
    t.ok(other.id !== first.id, '④-3 taskId 不同：id 应不同')
    t.eq(rowsOf(dir).length, 2, '④-3 taskId 不同：应有 2 条')
    t.eq(rowsOf(dir).find((item) => item.id === first.id).hits, 1, '④-3 taskId 不同：原行 hits 不得被改')
  }

  // ④-4 kind 不同：task 与 step 不是同一任务形态。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step = rec.execute({ intent: '白盒探针：kind 门', action: '同一做法', outcome: 'success', typeName: '甲类', kind: 'step', stepIndex: 1 })
    const task = rec.execute({ intent: '白盒探针：kind 门', action: '同一做法', outcome: 'success', typeName: '乙类', kind: 'task' })
    t.eq(task.action, 'added', '④-4 kind 不同：不得合并')
    t.ok(task.id !== step.id, '④-4 kind 不同：id 应不同')
    t.eq(rowsOf(dir).length, 2, '④-4 kind 不同：应有 2 条')
  }

  // ④-5 stepIndex 不同：同 kind=step 也不是同一步。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step1 = rec.execute({ intent: '白盒探针：step 门', action: '同一做法', outcome: 'success', typeName: '甲类', kind: 'step', stepIndex: 1 })
    const step2 = rec.execute({ intent: '白盒探针：step 门', action: '同一做法', outcome: 'success', typeName: '乙类', kind: 'step', stepIndex: 2 })
    t.eq(step2.action, 'added', '④-5 stepIndex 不同：不得合并')
    t.ok(step2.id !== step1.id, '④-5 stepIndex 不同：id 应不同')
    t.eq(rowsOf(dir).length, 2, '④-5 stepIndex 不同：应有 2 条')
    t.eq(rowsOf(dir).find((item) => item.id === step1.id).hits, 1, '④-5 stepIndex 不同：原 step1 hits 不得被改')
  }
  console.log('    不外溢：同类型负样本退休 / 跨类型负样本保留；墓碑不更新；taskId/kind/stepIndex 三关仍生效')
})

/* ------------------------------------------------------------------ */
/* ⑤ GENERIC_TYPE_NAMES 含「通用」（resolve 单元级 + 工具级）            */
/* ------------------------------------------------------------------ */
await runCase('⑤ 「通用」：resolveTypeForRecord 判 generic-name（先于相似类型名合并），工具回执未分类 + 零新建', async (t) => {
  // ⑤-1 单元级：先造一个名字很像的「通用工具」类型，再 resolve「通用」——泛化词判定必须先于相似名合并。
  const store = { version: 1, types: [], clusters: [], experiences: [] }
  const similar = resolveTypeForRecord(store, '通用工具')
  t.eq(similar.created, true, '⑤-1 前置：应能建出「通用工具」类型')
  const generic = resolveTypeForRecord(store, '通用')
  t.eq(generic.created, false, '⑤-1 「通用」不得新建类型')
  t.eq(generic.reason, 'generic-name', '⑤-1 「通用」的 reason 应为 generic-name')
  t.eq(generic.type.id, 'ty_other', '⑤-1 「通用」应回落到系统未分类类型')
  t.eq((store.types || []).filter((item) => item.name === '通用').length, 0, '⑤-1 类型表里不得出现「通用」')
  // 空白/换行也归一后命中泛化词。
  for (const [label, raw] of [['前后空格', '  通用  '], ['尾随换行', '通用\n']]) {
    const out = resolveTypeForRecord(store, raw)
    t.eq(out.reason, 'generic-name', `⑤-1 ${label}：也应判 generic-name`)
    t.eq(out.type.id, 'ty_other', `⑤-1 ${label}：应回落未分类`)
  }
  t.eq(store.types.length, 2, '⑤-1 单元级：类型表只应有「未分类 + 通用工具」两条')

  // ⑤-2 工具级：落未分类 + D1 定稿提示，且不新建「通用」类型（即便已有相似类型名）。
  const dir = newDir()
  const rec = recordOf(dir)
  rec.execute({ intent: '铺底经验', action: '铺底做法', outcome: 'success', typeName: '通用工具' })
  const before = typesOf(dir).length
  for (const [label, typeName] of [['通用', '通用'], ['前后空格', '  通用  ']]) {
    const out = rec.execute({ intent: `泛化名探针 ${label}`, action: '做法', outcome: 'success', typeName })
    t.eq(out.typeName, '未分类', `⑤-2 ${label}：应落未分类`)
    t.eq(out.typeWarning, D1_WARNING, `⑤-2 ${label}：应给 §0.1 D1 定稿提示`)
    t.eq(out.typeCreated, undefined, `⑤-2 ${label}：不得报 typeCreated`)
    t.eq(out.typeMergedInto, undefined, `⑤-2 ${label}：不得并入相似类型名`)
  }
  const after = typesOf(dir)
  t.eq(after.length, before, '⑤-2 工具级：类型数量不得变化')
  t.eq(after.filter((item) => item.name === '通用').length, 0, '⑤-2 工具级：类型表里不得出现「通用」')
  t.ok(after.some((item) => item.name === '通用工具'), '⑤-2 工具级：原有「通用工具」类型应保留（不是被清掉）')
  console.log('    通用：resolve 级 generic-name / 回执未分类 + D1 提示 / 类型表零新增（相似类型名也不吸收）')
})

/* ------------------------------------------------------------------ */
/* ⑥ 门槛 (0,1] 与 routeCluster({minScore:0}) 入参契约并存              */
/* ------------------------------------------------------------------ */
await runCase('⑥ 门槛只认 (0,1]：边界探针 0.0798 下配置 0→0.08 不路由、0.05/0.079 生效、0.08 不路由；函数入参 0 仍合法', async (t) => {
  const template = seedClusterTemplate()
  const store = readStore(template)
  const routeWithZero = routeCluster(store, PROBE_BOUNDARY, { minScore: 0 })
  const score = Number(routeWithZero.score)
  t.eq(AUTO_ROUTE_MIN_SCORE, 0.08, '前置：cluster.js 的 AUTO_ROUTE_MIN_SCORE 必须是 0.08')
  t.eq(routeWithZero.fallback, false, '前置：routeCluster({minScore:0}) 对该探针应归族（函数入参 0 合法）')
  t.ok(score > 0.05 && score < 0.08, `前置：边界探针分数应落在 (0.05, 0.08)，实际 ${score}`)
  t.eq(routeWithZero.name, '测试迭代', '前置：边界探针应归「测试迭代」簇')
  t.eq(routeCluster(store, PROBE_BOUNDARY, { minScore: 0.08 }).fallback, true, '对照：函数入参 0.08 时该探针不归族')

  const run = (config, tag) => recordOf(copyDir(template), { autoRouteMinScore: config }).execute({
    intent: PROBE_BOUNDARY,
    action: `⑥ 边界门槛 ${tag}`,
    outcome: 'unknown',
    origin: 'auto',
  })
  // 配置 0 越界 → 回落 0.08 → 0.0798 不归族（若错把 0 当真，会归族）。
  const atZero = run(0, '0')
  t.eq(atZero.routedCluster, undefined, '配置 0：应回落 0.08，0.0798 < 0.08 不得归族')
  t.eq(atZero.typeName, '未分类', '配置 0：应落未分类')
  t.eq(atZero.typeWarning, undefined, '配置 0：自动记录不归族时不出「补一次 typeName」回执')
  // 合法低门槛：0.05 / 0.079 都 <= 0.0798 → 归族，证明配置值真的按数字生效。
  for (const [config, label] of [[0.05, '0.05'], [0.079, '0.079']]) {
    const out = run(config, label)
    t.ok(out.routedCluster !== undefined, `配置 ${label}：0.0798 >= ${label} 应归族`)
    t.eq(out.routedCluster && out.routedCluster.name, '测试迭代', `配置 ${label}：应归「测试迭代」`)
    t.eq(out.routedCluster && Number(out.routedCluster.score), score, `配置 ${label}：归族分数应等于探针分数 ${score}`)
    t.eq(out.typeName, '测试迭代', `配置 ${label}：落库类型应为测试迭代`)
  }
  // 0.08 本身在 (0,1] 内：门槛取 0.08，0.0798 < 0.08 → 不归族。
  t.eq(run(0.08, '0.08').routedCluster, undefined, '配置 0.08：0.0798 < 0.08 不得归族')
  console.log(`    探针分数=${score}；配置 0→回落 0.08（不归族）；0.05/0.079 归族；0.08 不归族；routeCluster(minScore:0) 合法`)
})

/* ------------------------------------------------------------------ */
/* ⑦ 合并后 verdict/pending/verdicts 与 usage 行字段不丢                */
/* ------------------------------------------------------------------ */
await runCase('⑦ 跨类型合并后 verdict/pending/verdicts 与 usage 行字段不丢（快路径 outcome + 慢路径 verdicts）', async (t) => {
  // ⑦-1 快路径：pending 旧条被跨类型重记合并 → pending→decided；回执仍带另一条 pending；usage 行字段齐全。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const pendingA = rec.execute({ intent: '白盒探针：待判定甲', action: '做法甲', typeName: '甲类' })
    const pendingB = rec.execute({ intent: '白盒探针：待判定乙', action: '做法乙', typeName: '甲类' })
    t.eq(pendingA.verdict, 'pending', '⑦-1 前置：第一条应挂 pending')
    t.eq(pendingB.verdict, 'pending', '⑦-1 前置：第二条应挂 pending')
    const merged = rec.execute({ intent: '白盒探针：待判定甲', action: '做法甲', outcome: 'success', typeName: '乙类' })
    const row = rowsOf(dir).find((item) => item.id === pendingA.id)
    t.eq(merged.action, 'updated', '⑦-1：跨类型合并应为 updated')
    t.eq(merged.id, pendingA.id, '⑦-1：id 应保持')
    t.eq(merged.hits, 2, '⑦-1：hits 应累加')
    t.eq(merged.verdict, 'decided', '⑦-1：回执 verdict 应为 decided')
    t.eq(merged.typeName, '乙类', '⑦-1：回执类型应为乙类')
    t.ok(Array.isArray(merged.pending) && merged.pending.some((item) => item.id === pendingB.id), '⑦-1：回执 pending 仍应列出另一条待判定（字段不丢）')
    t.eq(row.verdict, 'decided', '⑦-1：落库 verdict 应为 decided')
    t.ok(typeof row.verdictAt === 'string' && row.verdictAt !== '', '⑦-1：落库 verdictAt 应补齐')
    t.eq(row.decidedBy, 'model', '⑦-1：落库 decidedBy 应为 model')
    t.eq(row.hits, 2, '⑦-1：落库 hits 应为 2')
    t.eq(row.typeName, '乙类', '⑦-1：落库类型应为乙类')
    t.eq(row.outcome, 'success', '⑦-1：落库 outcome 应为 success')
    t.eq(row.G, 0.8, '⑦-1：落库 G 应为成功回报')
    t.ok(typeof row.taskId === 'string' && row.taskId !== '', '⑦-1：taskId 不得丢')
    t.ok(typeof row.registeredAt === 'string' && row.registeredAt !== '', '⑦-1：registeredAt 不得丢')
    const usageRows = readUsage(dir, 50).filter((item) => item.tool === 'engram_record')
    const last = usageRows[usageRows.length - 1]
    t.ok(last !== undefined, '⑦-1：应有 usage 行')
    t.eq(last.op, 'updated', '⑦-1 usage：op 应为 updated')
    t.eq(last.id, pendingA.id, '⑦-1 usage：id 应为被合并条')
    t.eq(last.intent, '白盒探针：待判定甲', '⑦-1 usage：intent 应保留')
    t.eq(last.action, '做法甲', '⑦-1 usage：action 应保留')
    t.eq(last.outcome, 'success', '⑦-1 usage：outcome 应保留')
    t.eq(last.verdict, 'decided', '⑦-1 usage：verdict 应保留')
    t.eq(last.typeName, '乙类', '⑦-1 usage：typeName 应为新类型')
    t.eq(last.hits, 2, '⑦-1 usage：hits 应为 2')
    t.ok(Number(last.chars) > 0, '⑦-1 usage：chars 应为正数')
    t.ok(typeof last.at === 'string' && last.at !== '', '⑦-1 usage：at 时间戳应保留')
  }

  // ⑦-2 慢路径（verdicts 回填强制慢路径）：回填自己 + 跨类型合并，verdicts 摘要与 history 事件不丢。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const pending = rec.execute({ intent: '白盒探针：回填合并', action: '做法甲', typeName: '甲类' })
    const merged = rec.execute({
      intent: '白盒探针：回填合并',
      action: '做法甲',
      outcome: 'success',
      typeName: '乙类',
      verdicts: [{ id: pending.id, outcome: 'success' }],
    })
    const row = rowsOf(dir).find((item) => item.id === pending.id)
    t.eq(merged.action, 'updated', '⑦-2：回填 + 跨类型应就地合并')
    t.eq(merged.id, pending.id, '⑦-2：id 应保持')
    t.eq(merged.hits, 2, '⑦-2：hits 应累加')
    t.deepEq(merged.verdicts, { ok: 1 }, '⑦-2：回执 verdicts 应为 {ok:1}（字段不丢）')
    t.eq(merged.typeName, '乙类', '⑦-2：回执类型应为乙类')
    t.eq(row.verdict, 'decided', '⑦-2：落库 verdict 应为 decided')
    t.eq(row.decidedBy, 'model', '⑦-2：落库 decidedBy 应为 model')
    t.ok(typeof row.verdictAt === 'string' && row.verdictAt !== '', '⑦-2：落库 verdictAt 应存在')
    t.eq(row.typeName, '乙类', '⑦-2：落库类型应为乙类')
    t.ok(Array.isArray(row.history) && row.history.some((event) => event && event.type === 'verdict'), '⑦-2：回填产生的 history 事件不得丢')
    t.eq(rowsOf(dir).length, 1, '⑦-2：应只有一条（就地合并）')
    const usageRows = readUsage(dir, 50).filter((item) => item.tool === 'engram_record')
    const last = usageRows[usageRows.length - 1]
    t.ok(last !== undefined, '⑦-2：应有 usage 行')
    t.eq(last.op, 'updated', '⑦-2 usage：op 应为 updated')
    t.eq(last.id, pending.id, '⑦-2 usage：id 应为被合并条')
    t.eq(last.hits, 2, '⑦-2 usage：hits 应为 2')
    t.eq(last.typeName, '乙类', '⑦-2 usage：typeName 应为乙类')
    t.eq(last.verdict, 'decided', '⑦-2 usage：verdict 应为 decided')
  }
  console.log('    ⑦：快路径 pending→decided（回执 pending 仍列另一条）；慢路径 verdicts={ok:1} 且 history 保留；usage 字段齐全')
})

/* ------------------------------------------------------------------ */
/* ⑧ 回执自洽性（本轮新角度，预期红 → 缺陷证据）                        */
/* ------------------------------------------------------------------ */
await runCase('⑧ 回执自洽性（新角度）：pending 不得列出同一回执已判成 decided 的行（快/慢路径的 outcome 合并）', async (t) => {
  // 背景：慢路径带 verdicts 回填时，resolveVerdicts 先跑、pendingTasks 后取，已判定的行不会出现在 pending 里
  //（⑦-2 已证）。但「主记录 outcome 在 upsert 内部把 pending 旧条判成 decided」时，pending 快照取在 upsert 之前，
  // 于是同一份回执会同时说 verdict=decided 和 pending=[该行]。这里把「回执自洽」写成契约，预期红。

  // ⑧-1 快路径（有 manifest）：A、B 两条 pending，重记 A 并判成功 → 回执 pending 不得再列 A。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const a = rec.execute({ intent: '白盒探针：回执自洽甲', action: '做法甲', typeName: '甲类' })
    const b = rec.execute({ intent: '白盒探针：回执自洽乙', action: '做法乙', typeName: '甲类' })
    const merged = rec.execute({ intent: '白盒探针：回执自洽甲', action: '做法甲', outcome: 'success', typeName: '乙类' })
    const pendingIds = (merged.pending || []).map((item) => item.id)
    t.eq(merged.verdict, 'decided', '⑧-1 前置：本条回执 verdict 应为 decided')
    t.ok(pendingIds.includes(b.id), '⑧-1 前置：回执 pending 应仍列另一条 pending B')
    t.ok(!pendingIds.includes(a.id), `⑧-1 快路径：同一回执已把 ${a.id} 判成 decided，pending 不得再列它（实际 pending=${JSON.stringify(pendingIds)}）`)
  }

  // ⑧-2 慢路径（老库单文件、无 verdicts）：同一语义，回执 pending 同样不得列刚判定的行。
  {
    const seed = newDir()
    const rec = recordOf(seed)
    const a = rec.execute({ intent: '白盒探针：慢回执自洽甲', action: '做法甲', typeName: '甲类' })
    const b = rec.execute({ intent: '白盒探针：慢回执自洽乙', action: '做法乙', typeName: '甲类' })
    const slowDir = slowPathCopyOf(seed)
    const merged = recordOf(slowDir).execute({ intent: '白盒探针：慢回执自洽甲', action: '做法甲', outcome: 'success', typeName: '乙类' })
    const pendingIds = (merged.pending || []).map((item) => item.id)
    t.eq(merged.verdict, 'decided', '⑧-2 前置：本条回执 verdict 应为 decided')
    t.ok(pendingIds.includes(b.id), '⑧-2 前置：回执 pending 应仍列另一条 pending B')
    t.ok(!pendingIds.includes(a.id), `⑧-2 慢路径：同一回执已把 ${a.id} 判成 decided，pending 不得再列它（实际 pending=${JSON.stringify(pendingIds)}）`)
  }

  // ⑧-3 补充证据：verdicts 只回填 B 时，B 不出现在 pending（说明契约可满足），
  //      而同一次调用里被 outcome 判定的 A 仍出现在 pending（同一缺陷的第二个入口）。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const a = rec.execute({ intent: '白盒探针：对照甲', action: '做法甲', typeName: '甲类' })
    const b = rec.execute({ intent: '白盒探针：对照乙', action: '做法乙', typeName: '甲类' })
    const merged = rec.execute({ intent: '白盒探针：对照甲', action: '做法甲', outcome: 'success', typeName: '乙类', verdicts: [{ id: b.id, outcome: 'success' }] })
    const pendingIds = (merged.pending || []).map((item) => item.id)
    t.ok(!pendingIds.includes(b.id), '⑧-3 对照：verdicts 判定的 B 不得出现在 pending（契约可满足）')
    t.ok(!pendingIds.includes(a.id), '⑧-3：同一次调用里被 outcome 判定的 A 也不得出现在 pending（实际仍出现，同一缺陷）')
  }
  console.log('    ⑧ 说明：这是 R4 白盒新找到的回执自洽缺陷（同一回执 verdict=decided 与 pending 互斥），见报告 §3')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
