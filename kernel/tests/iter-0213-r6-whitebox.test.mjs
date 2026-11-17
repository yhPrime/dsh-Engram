/**
 * 0.21.3 主分类口径 · 第 6 轮白盒（专攻本轮修复的实现边界 · 全新角度）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1/D2/D3、§14 九项、§21.1、§22、§23、§24。
 *
 * 工作树基线：HEAD f43bb4f（0.21.3 实现 + R1~R5 修复全部已提交）。
 * 本轮只读验证：不改内核、不改既有用例断言、不删用例；未 commit / push / install / 重启。
 *
 * 与 R1~R5 白盒的分工（R1/R2 钉旧口径，R3/R4/R5 已扫过 allowRetype / taskKeyOf 同源 /
 * 快慢同键 / 不外溢 / 「通用」/ 门槛 (0,1] / verdict 字段 / 控制字符空键）。本轮七个**新**角度：
 *   ① typeFromRoute 真值表：手动未给类型（routing on/off）、自动命中/未命中/被配置关掉、
 *      显式给类型、自动命中但旧条在别的类型 —— 哪些允许跨类型合并，哪些只决定落哪个类型；
 *   ② 快/慢路径「同输入同回执」矩阵：8 种输入 × {typeCreated, routedCluster, typeWarning,
 *      pending, verdict, hits} 逐项相等（另加 op/行数，updated 输入再比 id）；
 *   ③ pending 过滤三情形：outcome 触发 decided / verdicts 回填 / 新记 pending，
 *      pendingOut 是否都不含本轮刚判定行（也不自列刚新记的 pending）；
 *   ④ cutField 码点边界：500/499/501 与 2000/1999/2001 码点 × {ASCII, 中文, emoji,
 *      ZWJ 家庭, 组合变音} 的落库长度 + 键与落库值同源 + 不劈代理项；
 *   ⑤ taskKeyHash：控制字符-only / 控制字符+文字 / 纯空白 / 全角空格 的空键判定，
 *      以及空键不入 taskIndex、非空键按时登记；
 *   ⑥ fastKeyUsable 分支：空键+显式类型 / 空键+未给类型 / 有效键+显式类型 的 op/id/行数/hits；
 *   ⑦ 提示段与默认值未回归：瘦身档 ≤130、ENGINE_CONFIG_DEFAULTS 三键仍在且冻结。
 *
 * Run: node kernel/tests/iter-0213-r6-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import {
  readManifest,
  readStore,
  renderHintSlim,
  taskKeyOf,
  upsertExperience,
  writeStore,
} from '../store.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
import { manifestPath, taskKeyHash, taskIndexOf } from '../shard-store.js'
import { ENGINE_CONFIG_DEFAULTS } from '../settings.js'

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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-0213-r6-wb-'))
/** autoBind:false：不读真实会话目录，sessionId 留空，结果可重复。 */
const toolsOf = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, autoBind: false, ...config })
const recordOf = (dir, config = {}) => toolsOf(dir, config).find((tool) => tool.name === 'exp_record')
const rowsOf = (dir) => readStore(dir).experiences
const typesOf = (dir) => readStore(dir).types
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
const typeIdOf = (dir, name) => {
  const type = typesOf(dir).find((item) => item.name === name)
  return type === undefined ? null : type.id
}
const typeIdOfInStore = (store, name) => {
  const type = (store.types || []).find((item) => item.name === name)
  return type === undefined ? null : type.id
}

/** 计划书 §0.1 D1 定稿的缺省回执原文。 */
const D1_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/
const GRIN = String.fromCodePoint(0x1F600)
const FAMILY = String.fromCodePoint(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467, 0x200D, 0x1F466)

/** 「测试迭代」簇的种子：路由探针 intent 的分数 0.1011，边界探针 0.0894（都 ≥ autoRouteMinScore 0.08）。 */
const ROUTE_INTENT = '黑盒测试：技能复用回执'
const ROUTE_ACTION = '只走工具入口调用，断言回执三态与 usage 契约'
const seedClusterTemplate = () => {
  const dir = newDir()
  const record = recordOf(dir)
  for (const index of [1, 2, 3]) {
    record.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: ROUTE_ACTION, outcome: 'success', typeName: '测试迭代' })
  }
  return dir
}

/** 回执里可以逐项对比的六个字段（undefined 归一为 null，方便 deepEqual）。 */
const SIX_KEYS = ['typeCreated', 'routedCluster', 'typeWarning', 'pending', 'verdict', 'hits']
const sixOf = (receipt) => {
  const out = {}
  for (const key of SIX_KEYS) out[key] = receipt[key] === undefined ? null : receipt[key]
  return out
}

/* ------------------------------------------------------------------ */
/* ① typeFromRoute 真值表                                              */
/* ------------------------------------------------------------------ */
await runCase('① typeFromRoute 真值表：手动不归族（routing 开/关同）、自动命中/未命中/被关、显式类型才可跨类型合并', async (t) => {
  const template = seedClusterTemplate()
  const routed = routeCluster(readStore(template), ROUTE_INTENT, { minScore: AUTO_ROUTE_MIN_SCORE })
  t.eq(routed.fallback, false, `前置：「${ROUTE_INTENT}」应命中测试迭代簇（实际 ${JSON.stringify(routed)}）`)
  t.eq(routed.name, '测试迭代', '前置：命中的簇名应是测试迭代')
  t.ok(Number(routed.score) >= AUTO_ROUTE_MIN_SCORE, `前置：命中分数应 ≥ ${AUTO_ROUTE_MIN_SCORE}（实际 ${routed.score}）`)
  t.eq(rowsOf(template).length, 1, '前置：三条同做法种子应合并成 1 行（hits=3）')

  // A/B 手动 + 未给类型：routing 开/关都不归族（autoAssign 只服务自动记录）。
  const manualOn = recordOf(copyDir(template), { routing: 'on' }).execute({ intent: '真值表A：手动无类型', action: '做法A', outcome: 'success' })
  const manualOff = recordOf(copyDir(template), { routing: 'off' }).execute({ intent: '真值表A：手动无类型', action: '做法A', outcome: 'success' })
  for (const [label, out] of [['A routing=on', manualOn], ['B routing=off', manualOff]]) {
    t.eq(out.action, 'added', `${label}：手动无类型应新增`)
    t.eq(out.typeName, '未分类', `${label}：落未分类（不路由）`)
    t.eq(out.routedCluster, undefined, `${label}：手动记录不得出现 routedCluster`)
    t.eq(out.typeWarning, D1_WARNING, `${label}：应给 §0.1 D1 定稿提示`)
  }
  const manualOnSix = sixOf(manualOn)
  const manualOffSix = sixOf(manualOff)
  t.deepEq(manualOnSix, manualOffSix, 'A/B：手动路径的六字段不随 routing 开关变化（路由与手动解耦）')

  // C/D 自动 + 命中意图，但 routing=off / autoAssign=false：都不归族。
  const autoOff = recordOf(copyDir(template), { routing: 'off' }).execute({ intent: ROUTE_INTENT, action: '做法C', outcome: 'success', origin: 'auto' })
  const autoNoAssign = recordOf(copyDir(template), { autoAssign: false }).execute({ intent: ROUTE_INTENT, action: '做法C', outcome: 'success', origin: 'auto' })
  for (const [label, out] of [['C routing=off', autoOff], ['D autoAssign=false', autoNoAssign]]) {
    t.eq(out.action, 'added', `${label}：自动记录应新增`)
    t.eq(out.typeName, '未分类', `${label}：被关掉后落未分类`)
    t.eq(out.routedCluster, undefined, `${label}：被关掉后不得有 routedCluster`)
    t.eq(out.typeWarning, undefined, `${label}：自动记录不冒充「补一次 typeName」（无 typeWarning）`)
  }
  t.deepEq(sixOf(autoOff), sixOf(autoNoAssign), 'C/D：两种关闭方式的结果一致')

  // E 自动 + 命中路由 + 库里同键同类型旧条：路由只决定落哪个类型，合并照旧。
  {
    const dir = copyDir(template)
    const out = recordOf(dir).execute({ intent: ROUTE_INTENT, action: ROUTE_ACTION, outcome: 'success', origin: 'auto' })
    t.eq(out.action, 'updated', 'E 自动命中：同键同类型旧条应就地合并')
    t.eq(out.typeName, '测试迭代', 'E：落路由给的类型')
    t.eq(out.hits, 4, 'E：hits 应累加到 4（种子行 3 + 本次 1）')
    t.ok(out.routedCluster !== undefined && out.routedCluster.name === '测试迭代', 'E：回执应带 routedCluster')
    t.eq(rowsOf(dir).length, 1, 'E：不应新增行')
  }

  // F 自动 + 命中路由 + 旧条在**别的类型**同键：typeFromRoute 不得跨类型改写（R3 缺陷 3 守卫）。
  {
    const dir = copyDir(template)
    const old = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '路由守卫做法', outcome: 'success', typeName: '甲类' })
    const auto = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '路由守卫做法', outcome: 'success', origin: 'auto' })
    const oldAfter = rowsOf(dir).find((item) => item.id === old.id)
    t.eq(auto.action, 'added', 'F：自动记录的归族类型不得跨类型改动手动旧条')
    t.eq(auto.typeName, '测试迭代', 'F：新条落路由类型')
    t.eq(oldAfter.typeName, '甲类', 'F：旧条类型不得被路由改写')
    t.eq(oldAfter.hits, 1, 'F：旧条 hits 不得被累加')
    t.eq(rowsOf(dir).length, 3, 'F：应留下 3 行（种子 + 旧条 + 路由新条）')

    // F 的对照：把同一个类型**显式**给出来（手动），允许跨类型合并 —— 差别只在 typeFromRoute。
    const manual = recordOf(copyDir(template)).execute({ intent: ROUTE_INTENT, action: '路由守卫做法', outcome: 'success', typeName: '甲类' })
    const dir2 = copyDir(template)
    const old2 = recordOf(dir2).execute({ intent: ROUTE_INTENT, action: '路由守卫做法', outcome: 'success', typeName: '甲类' })
    const retyped = recordOf(dir2).execute({ intent: ROUTE_INTENT, action: '路由守卫做法', outcome: 'success', typeName: '测试迭代' })
    t.eq(manual.action, 'added', 'F 对照前置：搭建甲类旧条')
    t.eq(retyped.action, 'updated', 'F 对照：手动显式给异类型应允许跨类型就地合并')
    t.eq(retyped.id, old2.id, 'F 对照：id 不变')
    t.eq(retyped.typeName, '测试迭代', 'F 对照：类型改成显式给的类型')
    t.eq(retyped.hits, 2, 'F 对照：hits 累加到 2')
  }

  // G 显式给类型（手动）跨到另一个已存在类型：允许跨类型合并（allowRetype 的唯一入口）。
  {
    const dir = copyDir(template)
    const old = recordOf(dir).execute({ intent: '真值表G：显式改类型', action: '同一做法', outcome: 'success', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: '真值表G：显式改类型', action: '同一做法', outcome: 'success', typeName: '乙类' })
    t.eq(out.action, 'updated', 'G 显式异类型：应就地合并')
    t.eq(out.id, old.id, 'G：id 不变')
    t.eq(out.typeName, '乙类', 'G：类型改成乙类')
    t.eq(out.hits, 2, 'G：hits 累加到 2')
    t.eq(rowsOf(dir).length, 2, 'G：不应新增行')
  }

  // H store 级：typeFromRoute:true 时 allowRetype 被排除（与 G 形成唯一差别：只差一个字段）。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const upsert = (input) => upsertExperience(store, input, { skipClusters: true })
    const first = upsert({ intent: '真值表H：单元守卫', action: '同一做法', outcome: 'success', type: '甲类' })
    const 甲Id = typeIdOfInStore(store, '甲类')
    t.eq(first.action, 'added', 'H 前置：首条 added')
    const blocked = upsert({ intent: '真值表H：单元守卫', action: '同一做法', outcome: 'success', type: '乙类', typeFromRoute: true })
    t.eq(blocked.action, 'added', 'H：typeFromRoute=true 的异类型不得合并，应 added')
    t.eq(store.experiences.length, 2, 'H：应留下 2 行')
    const oldRow = store.experiences.find((item) => item.id === first.experience.id)
    t.eq(oldRow.typeName, '甲类', 'H：旧行类型不得被改')
    t.eq(oldRow.hits, 1, 'H：旧行 hits 不得被累加')
    t.eq(oldRow.typeId, 甲Id, 'H：旧行 typeId 仍是甲类')
    // 同输入去掉 typeFromRoute：跨类型就地合并（真值表里唯一的开关）。
    const allowed = upsert({ intent: '真值表H：单元守卫', action: '同一做法', outcome: 'success', type: '乙类' })
    t.eq(allowed.action, 'updated', 'H 对照：去掉 typeFromRoute 后应就地合并')
    t.eq(allowed.experience.id, first.experience.id, 'H 对照：命中同一条')
    t.eq(allowed.experience.typeName, '乙类', 'H 对照：类型改成乙类')
    t.eq(store.experiences.length, 2, 'H 对照：行数仍为 2')
  }
  console.log('    真值表：手动不归族（routing 开/关同）；自动 routing=off / autoAssign=false 不归族；自动命中同类型合并、异类型新开；仅「显式类型且非 typeFromRoute」可跨类型合并')
})

/* ------------------------------------------------------------------ */
/* ② 快/慢路径「同输入同回执」矩阵                                      */
/* ------------------------------------------------------------------ */
await runCase('② 快/慢路径同输入同回执矩阵：8 种输入 × 六字段逐项相等（另比 op/行数，updated 再比 id）', async (t) => {
  const base = newDir()
  const record = recordOf(base)
  for (const index of [1, 2, 3]) {
    record.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: ROUTE_ACTION, outcome: 'success', typeName: '测试迭代' })
  }
  record.execute({ intent: '矩阵探针：旧条', action: '同一做法', outcome: 'success', typeName: '甲类' })
  const pendingRow = record.execute({ intent: '矩阵探针：待判定条', action: '做法', typeName: '甲类' })
  t.eq(rowsOf(base).length, 3, '前置：种子 1 行 + 旧条 + 待判定条 = 3 行')
  const baseIds = new Set(rowsOf(base).map((row) => row.id))
  const manifest = readManifest(base)
  t.ok(manifest !== null, '前置：快路径夹具必须有 manifest')
  t.ok(taskIndexOf(manifest) !== null, '前置：快路径夹具必须有 taskIndex（否则会强制退慢路径）')
  t.eq(pendingRow.verdict, 'pending', '前置：待判定条应 pending')

  /** 8 种输入：手动/自动、给不给类型、命中不命中路由、新条/重记/把 pending 判掉。 */
  const cases = [
    ['A 手动新增未分类', { intent: '矩阵A：全新未分类', action: '做法A', outcome: 'success' }, 'added'],
    ['B 手动显式新建类型', { intent: '矩阵B：新类型', action: '做法B', outcome: 'success', typeName: '新类型B' }, 'added'],
    ['C 手动显式同类型重记', { intent: '矩阵探针：旧条', action: '同一做法', outcome: 'success', typeName: '甲类' }, 'updated'],
    ['D 手动显式跨类型重记', { intent: '矩阵探针：旧条', action: '同一做法', outcome: 'success', typeName: '乙类' }, 'updated'],
    ['E 手动未给类型重记旧条', { intent: '矩阵探针：旧条', action: '同一做法', outcome: 'success' }, 'updated'],
    ['F 自动命中路由', { intent: ROUTE_INTENT, action: ROUTE_ACTION, outcome: 'success', origin: 'auto' }, 'updated'],
    ['G 自动未命中路由（无 outcome）', { intent: '矩阵G：独立意图', action: '做法G', origin: 'auto' }, 'added'],
    ['H 把待判定条判掉', { intent: '矩阵探针：待判定条', action: '做法', outcome: 'success' }, 'updated'],
  ]

  const observed = []
  for (const [label, args, expectedOp] of cases) {
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ ...args })
    const slowOut = recordOf(slowDir).execute({ ...args })
    const fastSix = sixOf(fastOut)
    const slowSix = sixOf(slowOut)
    t.eq(fastOut.action, expectedOp, `${label}：快路径 op 应为 ${expectedOp}`)
    for (const key of SIX_KEYS) {
      t.deepEq(fastSix[key], slowSix[key], `${label}：六字段 ${key} 快/慢必须相等`)
    }
    t.deepEq(fastSix, slowSix, `${label}：六字段整体快/慢必须相等`)
    t.eq(rowsOf(fastDir).length, rowsOf(slowDir).length, `${label}：快/慢落库行数必须相等`)
    if (expectedOp === 'updated') {
      t.eq(fastOut.id, slowOut.id, `${label}：命中同一条（id 相等）`)
      t.ok(baseIds.has(fastOut.id), `${label}：updated 必须命中库里已有行（不得新开）`)
    } else {
      t.ok(!baseIds.has(fastOut.id), `${label}：added 必须是库里没有的新行 id`)
    }
    observed.push({ label, fast: fastSix, op: fastOut.action, id: fastOut.id, rows: rowsOf(fastDir).length })
  }

  // 逐项抽检：六字段在 8 种输入下确实被区分开了，否则「逐项相等」没有信息量。
  t.eq(observed[0].fast.typeWarning, D1_WARNING, 'A：typeWarning 应为 D1 定稿提示')
  t.eq(observed[1].fast.typeCreated, true, 'B：typeCreated 应为 true（快路径 resolve 过一次仍要合并回执）')
  t.eq(observed[2].fast.typeCreated, null, 'C：同类型重记不该报 typeCreated')
  t.eq(observed[3].fast.typeCreated, true, 'D：跨到新类型时 typeCreated 应为 true')
  t.eq(observed[4].fast.typeWarning, null, 'E：继承旧类型时不得再报「未分类」提示')
  t.eq(observed[5].fast.routedCluster && observed[5].fast.routedCluster.name, '测试迭代', 'F：routedCluster 应命中测试迭代')
  t.eq(observed[6].fast.verdict, 'pending', 'G：无 outcome 应 pending')
  t.eq(observed[6].fast.pending.length, 1, 'G：只列库里的待判定条（不自列刚记的 pending）')
  t.eq(observed[7].fast.pending, null, 'H：把唯一待判定条判掉后回执不该再列 pending')
  t.eq(observed[7].fast.verdict, 'decided', 'H：本行应 decided')
  console.log(`    矩阵：${observed.map((item) => `${item.label.split(' ')[0]}:${item.op}/hits=${item.fast.hits}`).join(' ')}`)
})

/* ------------------------------------------------------------------ */
/* ③ pending 过滤三情形                                                */
/* ------------------------------------------------------------------ */
await runCase('③ pending 过滤：outcome 判掉 / verdicts 回填 / 新记 pending 三情形，pendingOut 都不含本轮刚判定行、也不自列刚记的 pending', async (t) => {
  // (a) outcome 在同一行上触发 decided：旧快照里的这条必须被过滤掉。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const p1 = record.execute({ intent: '待判定甲：任务', action: '做法甲', typeName: '甲类' })
    const p2 = record.execute({ intent: '待判定乙：任务', action: '做法乙', typeName: '甲类' })
    t.eq(p1.verdict, 'pending', '(a) 前置：p1 pending')
    t.eq(p1.pending, undefined, '(a) 前置：刚记的 pending 不当轮自列')
    t.eq(p2.verdict, 'pending', '(a) 前置：p2 pending')
    const out = recordOf(dir).execute({ intent: '待判定甲：任务', action: '做法甲', outcome: 'success', typeName: '甲类' })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'updated', '(a)：命中 p1')
    t.eq(out.id, p1.id, '(a)：id 为 p1')
    t.eq(out.verdict, 'decided', '(a)：本行 decided')
    t.deepEq(ids, [p2.id], '(a)：pending 只应剩 p2（本轮刚判掉的 p1 必须被过滤）')
    t.eq(rowsOf(dir).find((item) => item.id === p1.id).verdict, 'decided', '(a)：p1 落库 decided')
    t.eq(rowsOf(dir).length, 2, '(a)：行数不变')
  }

  // (b) verdicts 回填：回填的旧条不得再出现在同一份回执的 pending 里；新记的 pending 也不自列。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const q1 = record.execute({ intent: '回填甲：任务', action: '做法甲', typeName: '甲类' })
    const q2 = record.execute({ intent: '回填乙：任务', action: '做法乙', typeName: '甲类' })
    const out = recordOf(dir).execute({
      intent: '回填新条：任务',
      action: '做法新',
      typeName: '甲类',
      verdicts: [{ id: q1.id, outcome: 'success' }],
    })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'added', '(b)：新条应 added')
    t.eq(out.verdict, 'pending', '(b)：新条未给 outcome → pending')
    t.eq(out.verdicts.ok, 1, '(b)：回填应记 1 条成功')
    t.deepEq(ids, [q2.id], '(b)：pending 只应剩 q2（被回填的 q1 与刚新记的本条都不得出现）')
    t.ok(!ids.includes(out.id), '(b)：pending 不得自列刚新记的本条')
    t.eq(rowsOf(dir).find((item) => item.id === q1.id).verdict, 'decided', '(b)：q1 落库 decided')
    t.eq(rowsOf(dir).length, 3, '(b)：行数 3')
  }

  // (c) 新记 pending：库里只有 1 条旧 pending，本轮只报旧的，不报自己。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const s1 = record.execute({ intent: '旧待判定：任务', action: '做法旧', typeName: '甲类' })
    t.eq(s1.verdict, 'pending', '(c) 前置：s1 pending')
    const out = recordOf(dir).execute({ intent: '新记待判定：任务', action: '做法戊', typeName: '甲类' })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'added', '(c)：新条 added')
    t.eq(out.verdict, 'pending', '(c)：新条 pending')
    t.deepEq(ids, [s1.id], '(c)：pending 只应剩 s1')
    t.ok(!ids.includes(out.id), '(c)：本轮新记的 pending 不得当轮自列')
    t.eq(rowsOf(dir).find((item) => item.id === out.id).verdict, 'pending', '(c)：新条落库 pending')
    t.eq(rowsOf(dir).length, 2, '(c)：行数 2')
  }

  // (d) 负控：三条 pending 时新记会把最旧的按会话上限转 skipped —— 不得因为过滤而误报成 pending。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const n1 = record.execute({ intent: '上限甲：任务', action: '做法甲', typeName: '甲类' })
    record.execute({ intent: '上限乙：任务', action: '做法乙', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: '上限丙：任务', action: '做法丙', typeName: '甲类' })
    const ids = (out.pending || []).map((item) => item.id)
    const n1After = rowsOf(dir).find((item) => item.id === n1.id)
    t.eq(n1After.verdict, 'skipped', '(d)：第三条 pending 触发会话上限，最旧的应转 skipped')
    t.ok(!ids.includes(n1.id), '(d)：转 skipped 的行不得出现在 pending 里')
    t.eq(ids.length, 1, '(d)：pending 应只报 1 条（过滤后）')
  }
  console.log('    pending：判掉/回填/新记三情形都不含刚判定行；新记 pending 不自列；会话上限转 skipped 后也不误报')
})

/* ------------------------------------------------------------------ */
/* ④ cutField 码点边界（500/2000 × 5 种字符集）                         */
/* ------------------------------------------------------------------ */
await runCase('④ cutField 码点边界：500/499/501 与 2000/1999/2001 × {ASCII,中文,emoji,ZWJ 家庭,组合变音} 落库长度、不劈代理项、键与落库值同源', async (t) => {
  /** 造恰好 codepoints 个码点的字符串（ZWJ 家庭 7 码点/单位，组合变音 2 码点/单位）。 */
  const unitOf = (kind, count) => {
    if (kind === 'ascii') return 'a'.repeat(count)
    if (kind === 'cjk') return '中'.repeat(count)
    if (kind === 'emoji') return GRIN.repeat(count)
    if (kind === 'zwj') {
      const family = Math.floor(count / 7)
      return FAMILY.repeat(family) + 'z'.repeat(count - family * 7)
    }
    const pair = Math.floor(count / 2)
    return `e\u0301`.repeat(pair) + 'z'.repeat(count - pair * 2)
  }
  const kinds = ['ascii', 'cjk', 'emoji', 'zwj', 'combining']
  const cases = []
  for (const kind of kinds) {
    for (const count of [499, 500, 501]) cases.push({ kind, count, limit: 500, field: 'intent' })
    for (const count of [1999, 2000, 2001]) cases.push({ kind, count, limit: 2000, field: 'action' })
  }

  const summaries = []
  for (const item of cases) {
    const label = `${item.field}/${item.kind}=${item.count}码点`
    const text = unitOf(item.kind, item.count)
    t.eq(Array.from(text).length, item.count, `${label}：前置——构造的字符串码点数应为 ${item.count}`)
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const input = item.field === 'intent'
      ? { intent: text, action: '做法', outcome: 'success', type: '甲类' }
      : { intent: '动作边界探针', action: text, outcome: 'success', type: '甲类' }
    const out = upsertExperience(store, input, { skipClusters: true })
    const row = out.experience
    const stored = item.field === 'intent' ? row.intent : row.action
    const storedPoints = Array.from(stored)
    const expectCut = item.count > item.limit
    if (!expectCut) {
      t.eq(stored, text, `${label}：未超限必须原样落库（码点口径不能误截）`)
      t.eq(storedPoints.length, item.count, `${label}：落库码点数应为 ${item.count}`)
      t.eq(stored.endsWith('…'), false, `${label}：未超限不得带省略号`)
    } else {
      t.eq(storedPoints.length, item.limit, `${label}：超限应截到恰好 ${item.limit} 码点`)
      t.eq(stored.endsWith('…'), true, `${label}：截断应以 … 收尾`)
      t.eq(storedPoints.slice(0, -1).join(''), Array.from(text).slice(0, item.limit - 1).join(''), `${label}：截断前缀应等于原文前 ${item.limit - 1} 码点`)
    }
    // 为证明「码点 vs UTF-16」口径有区别：emoji/ZWJ 在恰好 limit 码点时 UTF-16 长度已超 limit。
    if (item.kind === 'emoji' || item.kind === 'zwj') {
      t.ok(text.length > item.limit, `${label}：前置——该探针的 UTF-16 长度应 > ${item.limit}（旧口径会误截）`)
    }
    t.ok(!LONE_SURROGATE.test(stored), `${label}：落库文本不得出现孤立代理项`)
    t.eq(taskKeyOf(input.intent, input.action), taskKeyHash(row.intent, row.action), `${label}：键必须与落库值同源`)
    t.eq(taskKeyOf(input.intent, input.action), taskKeyOf(row.intent, row.action), `${label}：入参键与落库值重算的键必须一致`)
    if (expectCut) summaries.push(`${item.field}/${item.kind}:${item.count}→${storedPoints.length}`)
  }
  console.log(`    码点边界：30 组全部符合；截断样例 ${summaries.slice(0, 6).join(' ')} …（共 ${summaries.length} 组截断）`)
})

/* ------------------------------------------------------------------ */
/* ⑤ taskKeyHash 空键判定与 taskIndex                                   */
/* ------------------------------------------------------------------ */
await runCase('⑤ taskKeyHash：控制字符-only / 纯空白 / 全角空格 → 空键；控制字符+文字 → 有效键；空键不入 taskIndex、有效键按时登记', async (t) => {
  // 空键（控制字符整串不可见 / 只留空白）
  for (const [label, intent] of [
    ['控制字符-only', '\u0000\u0001'],
    ['控制字符+控制字符', '\u0007\u001f\u007f\u0085'],
    ['控制字符+空白', '\u0001\u0002 \t\n'],
    ['纯空格', '   '],
    ['tab/换行/回车', '\t\n\r'],
    ['全角空格', '\u3000'],
    ['控制字符+全角空格', '\u0001\u3000\u0002'],
  ]) {
    t.eq(taskKeyHash(intent, '做法'), '', `⑤ ${label}：应得到空键`)
  }
  t.eq(taskKeyHash('', '做法'), '', '⑤ 空 intent：应得到空键')

  // 有效键（剥控制字符后仍有正文）
  for (const [label, intent] of [
    ['控制字符+文字', '\u0001 任务'],
    ['文字+控制字符', '任务\u0002'],
    ['全角空格+文字', '\u3000任务'],
  ]) {
    const key = taskKeyHash(intent, '做法')
    t.ok(typeof key === 'string' && /^[0-9a-f]{16}$/.test(key), `⑤ ${label}：应得到 16 位十六进制有效键（实际 ${JSON.stringify(key)}）`)
  }
  // 正文里夹带的控制字符仍参与哈希（只判「整串是否只剩不可见字符」）。
  t.ok(taskKeyHash('任务\u0001甲', '做法') !== taskKeyHash('任务甲', '做法'), '⑤ 正文中夹带的控制字符仍参与哈希（不得被静默剔除）')
  // 正文不同 → 键不同（防过度归一）。
  t.ok(taskKeyHash('任务甲', '做法') !== taskKeyHash('任务乙', '做法'), '⑤ 不同正文应是不同键')
  // action 口径：trim+lower（与 actionKeyOf 同源）。
  t.eq(taskKeyHash('任务甲', ' Do It '), taskKeyHash('任务甲', 'do it'), '⑤ action 只差大小写/首尾空白应同键')

  // 空键不入 taskIndex
  {
    const dir = newDir()
    const record = recordOf(dir)
    const first = record.execute({ intent: '\u0000 \u0001', action: '同一做法', outcome: 'success', typeName: '甲类' })
    t.eq(first.action, 'added', '⑤ 控制字符-only 首条：应落库（写侧不拒收，已知局限不变）')
    t.eq(rowsOf(dir).length, 1, '⑤ 控制字符-only：应落 1 行')
    const index = taskIndexOf(readManifest(dir))
    t.deepEq(index, {}, '⑤ 空键不得进 taskIndex（索引应为空对象）')
    t.ok(!Object.prototype.hasOwnProperty.call(index, ''), '⑤ taskIndex 里不得出现空字符串键')
    // 再多一条空键行：索引依然为空。
    record.execute({ intent: '\u0002\u0003', action: '另一做法', outcome: 'success', typeName: '甲类' })
    t.deepEq(taskIndexOf(readManifest(dir)), {}, '⑤ 多条空键行都不进 taskIndex')
    t.eq(rowsOf(dir).length, 2, '⑤ 空键行照常落库（2 行）')
  }

  // 有效键按时登记（控制字符+文字）
  {
    const dir = newDir()
    const record = recordOf(dir)
    const intent = '\u0001 有效键任务'
    record.execute({ intent, action: '做法X', outcome: 'success', typeName: '甲类' })
    const key = taskKeyOf(intent, '做法X')
    t.ok(key !== '', '⑤ 前置：控制字符+文字的键非空')
    const index = taskIndexOf(readManifest(dir))
    t.eq(index[key], typeIdOf(dir, '甲类'), '⑤ 有效键应登记到 taskIndex，指向甲类')
    t.ok(!Object.prototype.hasOwnProperty.call(index, ''), '⑤ 索引里不得混入空键')
    t.eq(taskKeyHash(rowsOf(dir)[0].intent, rowsOf(dir)[0].action), key, '⑤ 落库行重算的键应等于入参键')
  }
  console.log('    空键：控制字符-only/纯空白/全角空格均为空键且不入索引；控制字符+文字为有效键并登记；正文内控制字符不剔除')
})

/* ------------------------------------------------------------------ */
/* ⑥ fastKeyUsable 分支                                                */
/* ------------------------------------------------------------------ */
await runCase('⑥ fastKeyUsable：空键+显式类型退慢路径（不是 added/2 行）、空键+未给类型、有效键+显式类型 的 op/id/行数/hits', async (t) => {
  const CK_INTENT = '\u0000 \u0001'
  const CK_ACTION = '同一做法'

  // 路径 1：空键 + 显式类型。fastKeyUsable=false → 必须与真慢路径同结果（R5 缺陷 ⑧ 的回归）。
  {
    const base = newDir()
    const first = recordOf(base).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: '甲类' })
    t.eq(first.action, 'added', '⑥-1 前置：首条 added（甲类）')
    t.eq(taskKeyOf(CK_INTENT, CK_ACTION), '', '⑥-1 前置：该 intent 换算出的键为空')
    t.deepEq(taskIndexOf(readManifest(base)), {}, '⑥-1 前置：空键不进索引')
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: '乙类' })
    const slowOut = recordOf(slowDir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: '乙类' })
    for (const [label, dir, out] of [['快路径目录（空键→退慢）', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-1 ${label}：应就地改类型（不是 added）`)
      t.eq(out.id, first.id, `⑥-1 ${label}：id 应保持首条`)
      t.eq(out.hits, 2, `⑥-1 ${label}：hits 应累加到 2`)
      t.eq(out.typeName, '乙类', `⑥-1 ${label}：类型应改成乙类`)
      t.eq(rowsOf(dir).length, 1, `⑥-1 ${label}：行数应为 1（空键不得退化成 2 行）`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-1：六字段快/慢必须一致')
    t.deepEq(taskIndexOf(readManifest(fastDir)), {}, '⑥-1：空键行仍不进索引')
  }

  // 路径 2：空键 + 未给类型（fastKeyUsable 为 true，但「未分类继承」把它送回慢路径）。
  {
    const base = newDir()
    const first = recordOf(base).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success' })
    t.eq(first.action, 'added', '⑥-2 前置：首条 added（未分类）')
    t.eq(first.typeName, '未分类', '⑥-2 前置：首条落未分类')
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success' })
    const slowOut = recordOf(slowDir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success' })
    for (const [label, dir, out] of [['快路径目录', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-2 ${label}：同键同类型（未分类）应就地合并`)
      t.eq(out.id, first.id, `⑥-2 ${label}：id 不变`)
      t.eq(out.hits, 2, `⑥-2 ${label}：hits 累加到 2`)
      t.eq(out.typeName, '未分类', `⑥-2 ${label}：仍是未分类`)
      t.eq(rowsOf(dir).length, 1, `⑥-2 ${label}：行数 1`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-2：六字段快/慢必须一致')
  }

  // 路径 3：有效键 + 显式类型（正常快路径）。
  {
    const base = newDir()
    const first = recordOf(base).execute({ intent: '有效键探针：任务', action: '同一做法', outcome: 'success', typeName: '甲类' })
    t.ok(taskKeyOf('有效键探针：任务', '同一做法') !== '', '⑥-3 前置：有效键非空')
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ intent: '有效键探针：任务', action: '同一做法', outcome: 'success', typeName: '乙类' })
    const slowOut = recordOf(slowDir).execute({ intent: '有效键探针：任务', action: '同一做法', outcome: 'success', typeName: '乙类' })
    for (const [label, dir, out] of [['快路径', fastDir, fastOut], ['真慢路径', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-3 ${label}：应就地合并`)
      t.eq(out.id, first.id, `⑥-3 ${label}：id 不变`)
      t.eq(out.hits, 2, `⑥-3 ${label}：hits 累加到 2`)
      t.eq(out.typeName, '乙类', `⑥-3 ${label}：类型改成乙类`)
      t.eq(rowsOf(dir).length, 1, `⑥-3 ${label}：行数 1`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-3：六字段快/慢必须一致')
    const key = taskKeyOf('有效键探针：任务', '同一做法')
    t.eq(taskIndexOf(readManifest(fastDir))[key], typeIdOf(fastDir, '乙类'), '⑥-3：索引应改指乙类')
  }
  console.log('    三路径：空键+显式类型 updated/同 id/1 行/hits2（退慢路径，不是 added）；空键+未给类型 updated/1 行/hits2；有效键+显式类型 updated/1 行/hits2')
})

/* ------------------------------------------------------------------ */
/* ⑦ 提示段与内核默认值未回归                                           */
/* ------------------------------------------------------------------ */
await runCase('⑦ 提示段与默认值：瘦身档 ≤130 且含主分类引导；ENGINE_CONFIG_DEFAULTS 的 routing/autoAssign/autoRouteMinScore 仍在、取值正确且冻结', async (t) => {
  // 瘦身档（无 pending 时的一行常态）预算 ≤130。
  const emptyDir = newDir()
  const hintEmpty = renderHintSlim({ dataDir: emptyDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintEmpty.length <= 130, `⑦ 空库瘦身档应 ≤130 字符（实际 ${hintEmpty.length}）：${hintEmpty}`)
  t.ok(hintEmpty.includes('主分类'), '⑦ 空库提示段应含「主分类」引导')
  t.ok(hintEmpty.includes('exp_record'), '⑦ 主分类引导应挂在 exp_record 上')
  t.ok(hintEmpty.includes('exp_recall'), '⑦ 提示段应仍含 exp_recall 用法')

  const bigDir = newDir()
  const bigStore = readStore(bigDir)
  bigStore.experiences = Array.from({ length: 12345 }, (_, index) => ({
    id: `ex_big_${index}`,
    intent: `批量经验 ${index}`,
    action: `做法 ${index}`,
    outcome: 'success',
    G: 0.8,
    ts: '2026-11-01T00:00:00.000Z',
    typeId: 'ty_other',
    typeName: '未分类',
    verdict: 'decided',
    hits: 1,
  }))
  writeStore(bigDir, bigStore)
  const hintBig = renderHintSlim({ dataDir: bigDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintBig.length <= 130, `⑦ 大库瘦身档应 ≤130 字符（实际 ${hintBig.length}）：${hintBig}`)
  t.ok(hintBig.includes('主分类'), '⑦ 大库提示段应含「主分类」引导')
  t.ok(hintBig.includes('12345'), '⑦ 大库提示段应如实写条数')

  // 有 pending 时多一行（设计如此），只记录长度与内容，不额外发明阈值。
  const pendingDir = newDir()
  recordOf(pendingDir).execute({ intent: '提示段待判定：任务', action: '做法', typeName: '甲类' })
  const hintPending = renderHintSlim({ dataDir: pendingDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintPending.includes('待判定'), '⑦ 有 pending 时提示段应含待判定行')

  // 内核默认值三键仍在、取值正确、对象冻结。
  for (const key of ['routing', 'autoAssign', 'autoRouteMinScore']) {
    t.ok(Object.prototype.hasOwnProperty.call(ENGINE_CONFIG_DEFAULTS, key), `⑦ ENGINE_CONFIG_DEFAULTS 应仍含 ${key}`)
  }
  t.eq(ENGINE_CONFIG_DEFAULTS.routing, 'on', "⑦ routing 默认应为 'on'（影子期不切）")
  t.eq(ENGINE_CONFIG_DEFAULTS.autoAssign, true, '⑦ autoAssign 默认应为 true')
  t.eq(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08, '⑦ autoRouteMinScore 默认应为 0.08')
  t.eq(AUTO_ROUTE_MIN_SCORE, 0.08, '⑦ cluster.js 的 AUTO_ROUTE_MIN_SCORE 仍应与默认值同为 0.08')
  t.eq(Object.isFrozen(ENGINE_CONFIG_DEFAULTS), true, '⑦ ENGINE_CONFIG_DEFAULTS 必须冻结')
  let mutationBlocked = false
  try {
    ENGINE_CONFIG_DEFAULTS.routing = 'off'
  } catch {
    mutationBlocked = true
  }
  t.eq(mutationBlocked, true, '⑦ 严格模式下改冻结默认值应抛错（防止运行期被就地改口径）')
  t.eq(ENGINE_CONFIG_DEFAULTS.routing, 'on', '⑦ 被拒的写入不得改变默认值')

  console.log(`    提示段：空库 ${hintEmpty.length} 字符 / 大库 ${hintBig.length} 字符（均 ≤130）；有 pending 时 ${hintPending.length} 字符（含待判定行，设计上多一行）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
