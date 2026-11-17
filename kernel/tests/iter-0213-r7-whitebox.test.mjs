/**
 * 0.21.3 主分类口径 · 第 7 轮白盒（专攻本轮修复的实现边界 · 全新探针）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1/D2/D3、§14 九项、§21.1、§22、§23、§24。
 *
 * 工作树基线：`main` HEAD f43bb4f（0.21.3 实现 + R1~R5 修复已提交）；**工作树另有未提交的 R6 修复**
 * （`kernel/tools.js` / `kernel/shard-store.js` / `kernel/store.js`，`git diff --stat` 146+/24-），
 * R6 的四个用例文件也在工作树。本轮跑的是「HEAD + 这层未提交修复」，报告里已如实标基线。
 * 本轮只读验证：不改内核、不改既有用例断言、不删用例；未 commit / push / install / 重启。
 *
 * 与 R1~R6 白盒的分工：R6 已用「种子 3 行 + 甲乙类旧条 + 待判定条」这套夹具钉过同样七个角度。
 * 本轮（R7）换**探针与边界**，只打 R6 明确记为「未验」或没碰过的实现边界：
 *   ① typeFromRoute 真值表新增格：自动 + 显式类型（不路由、可跨类型合并）、自动命中 + 旧条在「未分类」、
 *      门槛「恰好等于路由分数」的边界、routing='shadow' 也被自动归族、store 级同类型 typeFromRoute 合并；
 *   ② 快/慢 8 输入矩阵换成 R6 没用过的输入：新类型 / 相似类型名合并 / 500 码点截断键 / action 大小写 /
 *      intent 首尾空白 / 自动命中 + 旧条未分类 / 新记 pending / 判掉 pending；
 *   ③ pending 过滤新增两条 R6 未验路径：pendingTtl 到期的 skipped、快照里「本轮被 supersede 的行」；
 *   ④ cutField 新增：note 2000 码点、10 万码点、截断诱发的同键合并、ZH 组合变音在边界；
 *   ⑤ taskKeyHash 新增：Zs/LineTerminator/零宽字符的分界（U+00A0/U+202F/U+2028/U+200B）、
 *      action 归一、正文夹带控制字符仍参与哈希；
 *   ⑥ fastKeyUsable / fastIndexTrusted 新增：损坏索引值的修复、以及 taskIndex 600 键上限**淘汰后**
 *      跨类型重记的快/慢分歧（R6 §4 点名未验）；
 *   ⑦ 提示段与默认值：有 pending 走「≤320」既有预算（hint-budget.test.mjs）、D1 措辞反向校验（旧口径不得回来）。
 *
 * Run: node kernel/tests/iter-0213-r7-whitebox.test.mjs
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
  visibleExperiences,
  writeStore,
} from '../store.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
import { TASK_INDEX_LIMIT, manifestPath, taskKeyHash, taskIndexOf } from '../shard-store.js'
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-0213-r7-wb-'))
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
const rowOf = (dir, id) => rowsOf(dir).find((item) => item.id === id)

/** 计划书 §0.1 D1 定稿的缺省回执原文。 */
const D1_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/
const GRIN = String.fromCodePoint(0x1F600)
const FAMILY = String.fromCodePoint(0x1F468, 0x200D, 0x1F469, 0x200D, 0x1F467, 0x200D, 0x1F466)

/** 「测试迭代」簇的种子：路由探针 intent 的分数 0.1011（R3~R6 同一探针，跨轮可比）。 */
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
/* ① typeFromRoute 真值表（R6 没碰过的单元格）                          */
/* ------------------------------------------------------------------ */
await runCase('① typeFromRoute 真值表新增格：自动+显式类型不路由（可跨类型合并）、自动命中+旧条未分类、门槛恰好等于分数、shadow 也归族、store 级同类型合并', async (t) => {
  const template = seedClusterTemplate()
  const probe = routeCluster(readStore(template), ROUTE_INTENT, { minScore: 0 })
  t.eq(probe.fallback, false, `前置：「${ROUTE_INTENT}」应命中测试迭代簇（实际 ${JSON.stringify(probe)}）`)
  t.eq(probe.name, '测试迭代', '前置：命中的簇名应是测试迭代')
  t.ok(probe.score >= AUTO_ROUTE_MIN_SCORE, `前置：命中分数应 ≥ 默认自动门槛（实际 ${probe.score}）`)
  t.eq(rowsOf(template).length, 1, '前置：三条同做法种子应合并成 1 行（hits=3）')

  // A 自动 + **显式**类型：不路由；显式类型照样允许跨类型就地合并（typeFromRoute=false）。
  {
    const dir = copyDir(template)
    const record = recordOf(dir)
    const old = record.execute({ intent: ROUTE_INTENT, action: '显式类型做法', outcome: 'success', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '显式类型做法', outcome: 'success', typeName: '乙类', origin: 'auto' })
    t.eq(out.action, 'updated', 'A 自动+显式类型：应就地合并（不是新增）')
    t.eq(out.id, old.id, 'A：id 不变')
    t.eq(out.typeName, '乙类', 'A：落显式给的乙类')
    t.eq(out.routedCluster, undefined, 'A：给了 typeName 就不得再跑路由（无 routedCluster）')
    t.eq(out.hits, 2, 'A：hits 累加到 2')
    t.eq(rowOf(dir, old.id).typeName, '乙类', 'A：旧条类型被显式类型就地改掉（与手动显式同义）')
  }

  // B 自动 + 未给类型 + 命中路由，同键旧条在「未分类」：typeFromRoute 不跨类型改写 → 新增，旧条不动。
  {
    const dir = copyDir(template)
    const old = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '未分类同键做法', outcome: 'success' })
    const out = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '未分类同键做法', outcome: 'success', origin: 'auto' })
    const oldAfter = rowOf(dir, old.id)
    t.eq(old.typeName, '未分类', 'B 前置：旧条应落未分类')
    t.eq(out.action, 'added', 'B：路由类型不得跨类型改动手动未分类条')
    t.eq(out.typeName, '测试迭代', 'B：新条落路由类型')
    t.eq(out.routedCluster && out.routedCluster.name, '测试迭代', 'B：回执应带 routedCluster')
    t.eq(oldAfter.typeName, '未分类', 'B：旧条类型不得被路由改写')
    t.eq(oldAfter.hits, 1, 'B：旧条 hits 不得被累加')
    t.ok(rowsOf(dir).length === rowsOf(template).length + 2, 'B：应多出「旧条 + 路由新条」两行')
  }

  // C 自动 + 未给类型 + 命中路由，同键同类型旧条：合并照旧（路由只决定落哪个类型）。
  {
    const dir = copyDir(template)
    const out = recordOf(dir).execute({ intent: ROUTE_INTENT, action: ROUTE_ACTION, outcome: 'success', origin: 'auto' })
    t.eq(out.action, 'updated', 'C：同键同类型应就地合并')
    t.eq(out.hits, 4, 'C：种子 3 + 本次 1 = 4')
    t.ok(out.routedCluster !== undefined && out.routedCluster.name === '测试迭代', 'C：回执应带 routedCluster')
  }

  // D 门槛边界：routeCluster 用 `best.score < minScore` 判回退 → 恰好等于分数必须命中，高一档必须回退。
  {
    const atScore = recordOf(copyDir(template), { autoRouteMinScore: probe.score }).execute({ intent: ROUTE_INTENT, action: '门槛边界做法', outcome: 'success', origin: 'auto' })
    t.eq(atScore.typeName, '测试迭代', `D：门槛恰好等于路由分数 ${probe.score} 时应命中（实际 ${atScore.typeName}）`)
    t.ok(atScore.routedCluster !== undefined, 'D：门槛恰好相等时应有 routedCluster')
    const above = recordOf(copyDir(template), { autoRouteMinScore: probe.score + 0.0001 }).execute({ intent: ROUTE_INTENT, action: '门槛边界做法', outcome: 'success', origin: 'auto' })
    t.eq(above.typeName, '未分类', 'D：门槛高出一档时应回退未分类')
    t.eq(above.routedCluster, undefined, 'D：回退后不得有 routedCluster')
    t.eq(above.typeWarning, undefined, 'D：自动记录回退未分类也不冒充「补一次 typeName」')
  }

  // E routing='shadow'：自动记录仍归族（autoAssign 只把 'off' 当关闭），手动记录仍不归族。
  {
    const autoShadow = recordOf(copyDir(template), { routing: 'shadow' }).execute({ intent: ROUTE_INTENT, action: '影子路由做法', outcome: 'success', origin: 'auto' })
    t.eq(autoShadow.typeName, '测试迭代', "E：routing='shadow' 下自动记录仍归族")
    t.ok(autoShadow.routedCluster !== undefined, 'E：shadow 下自动记录应有 routedCluster')
    const manualShadow = recordOf(copyDir(template), { routing: 'shadow' }).execute({ intent: ROUTE_INTENT, action: '影子路由做法', outcome: 'success' })
    t.eq(manualShadow.typeName, '未分类', "E：routing='shadow' 下手动记录仍不归族")
    t.eq(manualShadow.routedCluster, undefined, 'E：手动记录不得有 routedCluster')
  }

  // F store 级：typeFromRoute=true 命中**同类型**旧条时照常合并（该字段只拦跨类型改写）。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const upsert = (input) => upsertExperience(store, input, { skipClusters: true })
    const first = upsert({ intent: '真值表F：类型守卫', action: '同一做法', outcome: 'success', type: '甲类' })
    const same = upsert({ intent: '真值表F：类型守卫', action: '同一做法', outcome: 'success', type: '甲类', typeFromRoute: true })
    t.eq(same.action, 'updated', 'F：同类型 + typeFromRoute 应照常合并')
    t.eq(same.experience.id, first.experience.id, 'F：命中首条')
    t.eq(same.experience.hits, 2, 'F：hits 累加到 2')
    t.eq(store.experiences.length, 1, 'F：行数仍为 1')
    const other = upsert({ intent: '真值表F：类型守卫', action: '同一做法', outcome: 'success', type: '乙类', typeFromRoute: true })
    t.eq(other.action, 'added', 'F：异类型 + typeFromRoute 不合并')
    t.eq(store.experiences.length, 2, 'F：留下 2 行')
  }
  console.log(`    真值表新增格：自动+显式类型不路由且可跨类型合并；路由命中+未分类旧条=新增；门槛恰好相等=命中（score=${probe.score}）、+0.0001=回退；shadow 下自动归族/手动不归族；同类型 typeFromRoute 合并`)
})

/* ------------------------------------------------------------------ */
/* ② 快/慢路径同输入同回执矩阵（8 个 R6 没用过的输入）                    */
/* ------------------------------------------------------------------ */
await runCase('② 快/慢同输入同回执矩阵（R7 输入集）：新类型/相似类型名/500 码点截断键/action 大小写/intent 空白/自动命中+未分类旧条/新 pending/判掉 pending × 六字段逐项相等', async (t) => {
  const base = newDir()
  const seed = recordOf(base)
  for (const index of [1, 2, 3]) {
    seed.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: ROUTE_ACTION, outcome: 'success', typeName: '测试迭代' })
  }
  const old = seed.execute({ intent: '矩阵：旧条', action: '同一做法', outcome: 'success', typeName: '甲类' })
  const unc = seed.execute({ intent: ROUTE_INTENT, action: '矩阵未分类做法', outcome: 'success' })
  const pend = seed.execute({ intent: '矩阵：待判定', action: '待办做法', typeName: '甲类' })
  const longIntent = `${'乙'.repeat(500)}丙`
  const longRow = seed.execute({ intent: longIntent, action: '超长做法', outcome: 'success', typeName: '甲类' })
  t.eq(rowsOf(base).length, 5, '前置：种子 1 行 + 旧条 + 未分类条 + 待判定条 + 超长条 = 5 行')
  const manifest = readManifest(base)
  t.ok(manifest !== null, '前置：快路径夹具必须有 manifest')
  t.ok(taskIndexOf(manifest) !== null, '前置：快路径夹具必须有 taskIndex')
  t.eq(pend.verdict, 'pending', '前置：待判定条应 pending')
  t.eq([...longIntent].length, 501, '前置：超长 intent 应为 501 码点（触发 500 码点截断）')

  /** 8 种输入：全部是 R6 矩阵里没有的组合。 */
  const cases = [
    ['A 显式新建类型', { intent: '矩阵A：新类型', action: '做法A', outcome: 'success', typeName: '矩阵新类型A' }, 'added', null],
    ['B 相似类型名重记', { intent: '矩阵：旧条', action: '同一做法', outcome: 'success', typeName: '甲类工具' }, 'updated', old.id],
    ['C 500 码点截断键异类型重记', { intent: longIntent, action: '超长做法', outcome: 'success', typeName: '乙类' }, 'updated', longRow.id],
    ['D action 大小写/空白差异', { intent: '矩阵：旧条', action: '  同一做法  ', outcome: 'success', typeName: '甲类' }, 'updated', old.id],
    ['E intent 首尾空白', { intent: '  矩阵：旧条  ', action: '同一做法', outcome: 'success', typeName: '甲类' }, 'updated', old.id],
    ['F 自动命中路由+未分类旧条', { intent: ROUTE_INTENT, action: '矩阵未分类做法', outcome: 'success', origin: 'auto' }, 'added', null],
    ['G 新记 pending', { intent: '矩阵G：新待判定', action: '待办G', typeName: '甲类' }, 'added', null],
    ['H 判掉旧 pending', { intent: '矩阵：待判定', action: '待办做法', outcome: 'success', typeName: '甲类' }, 'updated', pend.id],
  ]

  const observed = []
  for (const [label, args, expectedOp, expectedId] of cases) {
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ ...args })
    const slowOut = recordOf(slowDir).execute({ ...args })
    const fastSix = sixOf(fastOut)
    const slowSix = sixOf(slowOut)
    t.eq(fastOut.action, expectedOp, `${label}：快路径 op 应为 ${expectedOp}（实际 ${fastOut.action}）`)
    t.eq(slowOut.action, expectedOp, `${label}：慢路径 op 应为 ${expectedOp}（实际 ${slowOut.action}）`)
    t.deepEq(fastSix, slowSix, `${label}：六字段整体快/慢必须相等`)
    for (const key of SIX_KEYS) t.deepEq(fastSix[key], slowSix[key], `${label}：${key} 快/慢必须相等`)
    t.eq(rowsOf(fastDir).length, rowsOf(slowDir).length, `${label}：快/慢落库行数必须相等`)
    if (expectedId === null) {
      // added 的 id 是随机新 id（newId 用时间+随机数），两个独立目录必然不同；判「都不是基座里的旧行」。
      t.ok(!rowsOf(base).some((item) => item.id === fastOut.id), `${label}：added 必须是库里没有的新行（快）`)
      t.ok(!rowsOf(base).some((item) => item.id === slowOut.id), `${label}：added 必须是库里没有的新行（慢）`)
    } else {
      t.eq(fastOut.id, expectedId, `${label}：updated 必须命中预期的旧条（快）`)
      t.eq(slowOut.id, expectedId, `${label}：updated 必须命中预期的旧条（慢）`)
    }
    observed.push({ label, op: fastOut.action, hits: fastSix.hits, created: fastSix.typeCreated, warning: fastSix.typeWarning, routed: fastSix.routedCluster && fastSix.routedCluster.name })
  }

  // 逐项抽检：证明这 8 个输入确实把六字段区分开了，否则「相等」没有信息量。
  t.eq(observed[0].created, true, 'A：新建类型应报 typeCreated')
  t.eq(observed[0].warning, null, 'A：显式新类型不该有 typeWarning')
  t.eq(observed[1].hits, 2, 'B：相似类型名合并后 hits=2')
  t.eq(observed[2].hits, 2, 'C：501 码点 intent 截断后仍与旧条同键，hits=2')
  t.eq(observed[3].hits, 2, 'D：action 只差大小写/空白应合法并 hits=2')
  t.eq(observed[4].hits, 2, 'E：intent 只差首尾空白应合法并 hits=2')
  t.eq(observed[5].routed, '测试迭代', 'F：自动命中应报 routedCluster=测试迭代')
  t.eq(observed[6].op, 'added', 'G：新 pending 应 added')
  t.eq(observed[6].hits, 1, 'G：hits=1')
  t.eq(observed[7].warning, null, 'H：判掉 pending 不该报未分类提示')
  const rowsAfter = rowsOf(base)
  t.eq(rowsAfter.length, 5, '矩阵跑完后基座行数不变（每格都在副本上跑）')
  t.ok(rowsAfter.every((item) => item.verdict === 'decided' || item.verdict === 'pending'), '基座里没有 skipped')
  console.log(`    矩阵：${observed.map((item) => `${item.label.split(' ')[0]}:${item.op}/hits=${item.hits}`).join(' ')}`)
})

/* ------------------------------------------------------------------ */
/* ③ pending 过滤三情形 + TTL 到期（R6 只做到会话上限）                  */
/* ------------------------------------------------------------------ */
await runCase('③ pending 过滤：outcome 判掉 / verdicts 回填 / 新记 pending 三情形 + pendingTtl 到期转 skipped，pendingOut 都不含本轮刚判定或刚 skipped 的行', async (t) => {
  // (a) outcome 在本行触发 decided：旧快照里的这条必须被过滤。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const p1 = record.execute({ intent: '待判定甲：任务', action: '做法甲', typeName: '甲类' })
    const p2 = record.execute({ intent: '待判定乙：任务', action: '做法乙', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: '待判定甲：任务', action: '做法甲', outcome: 'success', typeName: '甲类' })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'updated', '(a)：命中 p1')
    t.eq(out.id, p1.id, '(a)：id 为 p1')
    t.eq(out.verdict, 'decided', '(a)：本行 decided')
    t.deepEq(ids, [p2.id], '(a)：pending 只应剩 p2（本轮刚判掉的 p1 必须被过滤）')
    t.eq(rowOf(dir, p1.id).verdict, 'decided', '(a)：p1 落库 decided')
    t.eq(rowsOf(dir).length, 2, '(a)：行数不变')
  }

  // (b) verdicts 回填：被回填的旧条不得再出现在同一份回执里；刚新记的 pending 也不自列。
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
    t.eq(out.verdicts.ok, 1, '(b)：回填应记 1 条成功')
    t.eq(out.verdict, 'pending', '(b)：新条未给 outcome → pending')
    t.deepEq(ids, [q2.id], '(b)：pending 只应剩 q2')
    t.ok(!ids.includes(out.id), '(b)：pending 不得自列刚新记的本条')
    t.eq(rowOf(dir, q1.id).verdict, 'decided', '(b)：q1 落库 decided')
    t.eq(rowsOf(dir).length, 3, '(b)：行数 3')
  }

  // (c) 新记 pending：只报库里的旧 pending，不报自己。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const s1 = record.execute({ intent: '旧待判定：任务', action: '做法旧', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: '新记待判定：任务', action: '做法戊', typeName: '甲类' })
    const ids = (out.pending || []).map((item) => item.id)
    t.deepEq(ids, [s1.id], '(c)：pending 只应剩 s1')
    t.ok(!ids.includes(out.id), '(c)：本轮新记的 pending 不得当轮自列')
    t.eq(rowsOf(dir).length, 2, '(c)：行数 2')
  }

  // (d) pendingTtl 到期：第二次提醒（reminders=2 > ttl=1）把行转 skipped，回执不得再把它当 pending。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const v1 = record.execute({ intent: 'TTL 到期：任务', action: '做法甲', typeName: '甲类' })
    t.eq(v1.pending, undefined, '(d) 前置：刚记的 pending 不自列')
    const first = recordOf(dir, { pendingTtl: 3 }).execute({ intent: 'TTL 其他一', action: '做法乙', outcome: 'success', typeName: '甲类' })
    t.deepEq((first.pending || []).map((item) => item.id), [v1.id], '(d)：第一次提醒应列 v1（reminders=1）')
    t.eq(rowOf(dir, v1.id).pendingReminders, 1, '(d)：第一次提醒后 pendingReminders=1')
    const second = recordOf(dir, { pendingTtl: 1 }).execute({ intent: 'TTL 其他二', action: '做法丙', outcome: 'success', typeName: '甲类' })
    const v1After = rowOf(dir, v1.id)
    t.eq(v1After.verdict, 'skipped', '(d)：reminders=2 > ttl=1 应转 skipped')
    t.eq(v1After.decidedBy, 'auto-ttl', '(d)：decidedBy 应为 auto-ttl')
    t.eq(second.pending, undefined, '(d)：刚转 skipped 的行不得出现在同一份回执的 pending 里')
    t.ok(!visibleExperiences(readStore(dir)).some((item) => item.id === v1.id && item.verdict === 'pending'), '(d)：skipped 行不得再算 pending')
  }
  console.log('    pending：判掉/回填/新记三情形都不含刚判定行；TTL 到期转 skipped 后回执不再列它，decidedBy=auto-ttl')
})

/* ------------------------------------------------------------------ */
/* ③附 pending 快照里「本轮被 supersede 的行」                          */
/* ------------------------------------------------------------------ */
await runCase('③附 pending 快照自洽：本轮被 superseded 的待判定行不得再作为 pending 出现在同一份回执里（快/慢两路径）', async (t) => {
  // 前提：pending 快照在 upsert 之前取（「刚记的 pending 不当轮提醒」），过滤在 upsert 之后做。
  // 过滤若只判 verdict==='pending'、不判「本轮刚被取代」，回执会列一个已经隐藏的行——本用例先钉红，
  // 修复后（过滤补 !superseded_by 等可见性判据）按正确行为断言 p1 不再出现。
  const build = () => {
    const dir = newDir()
    const record = recordOf(dir)
    const p1 = record.execute({ intent: '被取代待判定：任务', action: '旧做法', typeName: '甲类' })
    const p2 = record.execute({ intent: '被取代待判定：另一条', action: '另一做法', typeName: '甲类' })
    return { dir, p1, p2 }
  }
  const fast = build()
  const slowBase = build()
  const slowDir = slowPathCopyOf(slowBase.dir)

  const fastOut = recordOf(fast.dir).execute({ intent: '被取代待判定：任务', action: '新做法', outcome: 'success', typeName: '甲类' })
  const slowOut = recordOf(slowDir).execute({ intent: '被取代待判定：任务', action: '新做法', outcome: 'success', typeName: '甲类' })

  for (const [label, dir, out, p1] of [['快路径', fast.dir, fastOut, fast.p1], ['慢路径', slowDir, slowOut, slowBase.p1]]) {
    const p1Row = rowOf(dir, p1.id)
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'superseded', `${label}：新做法应取代旧 pending 行`)
    t.eq(out.supersededId, p1.id, `${label}：supersededId 应是 p1`)
    t.eq(p1Row.superseded_by !== null && p1Row.superseded_by !== undefined, true, `${label}：p1 应被标记 superseded_by`)
    t.eq(visibleExperiences(readStore(dir)).some((item) => item.id === p1.id), false, `${label}：p1 已不可见`)
    t.ok(!ids.includes(p1.id), `${label}：已被取代的 p1 不得再作为 pending 列出（回执自相矛盾）`)
    t.ok(ids.includes(p1.id) === false, `${label}：p1 不在 pending（严格断言）`)
    t.eq(p1Row.verdict, 'pending', `${label}：证据——p1 的 verdict 仍是 pending（过滤只看起来像判定，没看取代）`)
  }
  // 两路径的行 id 是各自目录里新生成的，不能逐个比；只比「同形」：都不再列被取代的 p1。
  const fastIds = (fastOut.pending || []).map((item) => item.id)
  const slowIds = (slowOut.pending || []).map((item) => item.id)
  t.eq(fastIds.includes(fast.p1.id), false, '修复后：快路径不得再列被取代的 p1')
  t.eq(slowIds.includes(slowBase.p1.id), false, '修复后：慢路径不得再列被取代的 p1')
  t.eq(fastIds.length, slowIds.length, '快/慢两路径的 pending 条数同形（不是单侧实现问题）')
  t.eq(fastOut.action, slowOut.action, '快/慢两路径的 op 同形（superseded）')
  console.log('    观察：被取代行 p1 仍留在 pending 快照里（快/慢同形）；p1 已不可见，但回执还让模型回填它')
})

/* ------------------------------------------------------------------ */
/* ④ cutField 码点边界（note 2000 / 10 万码点 / 截断同键合并）            */
/* ------------------------------------------------------------------ */
await runCase('④ cutField 码点边界：intent 500/499/501 与 action 2000/1999/2001 × 5 字符集 + note 2000 + 10 万码点 + 截断诱发的同键合并', async (t) => {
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
  const groups = []
  for (const kind of kinds) {
    for (const count of [499, 500, 501]) groups.push({ field: 'intent', kind, count, limit: 500 })
    for (const count of [1999, 2000, 2001]) groups.push({ field: 'action', kind, count, limit: 2000 })
  }
  groups.push({ field: 'note', kind: 'emoji', count: 2001, limit: 2000 })
  groups.push({ field: 'note', kind: 'cjk', count: 2000, limit: 2000 })
  groups.push({ field: 'intent', kind: 'ascii', count: 100000, limit: 500 })

  let cuts = 0
  for (const item of groups) {
    const label = `${item.field}/${item.kind}=${item.count}码点`
    const text = unitOf(item.kind, item.count)
    t.eq([...text].length, item.count, `${label}：前置——构造的字符串码点数应为 ${item.count}`)
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const input = item.field === 'note'
      ? { intent: '备注边界探针', action: '做法', note: text, outcome: 'success', type: '甲类' }
      : item.field === 'intent'
        ? { intent: text, action: '做法', outcome: 'success', type: '甲类' }
        : { intent: '动作边界探针', action: text, outcome: 'success', type: '甲类' }
    const out = upsertExperience(store, input, { skipClusters: true })
    const row = out.experience
    const stored = item.field === 'note' ? row.note : (item.field === 'intent' ? row.intent : row.action)
    const storedPoints = Array.from(stored)
    if (item.count <= item.limit) {
      t.eq(stored, text, `${label}：未超限必须原样落库（码点口径不能误截）`)
      t.eq(storedPoints.length, item.count, `${label}：落库码点数应为 ${item.count}`)
      t.eq(stored.endsWith('…'), false, `${label}：未超限不得带省略号`)
    } else {
      cuts += 1
      t.eq(storedPoints.length, item.limit, `${label}：超限应截到恰好 ${item.limit} 码点`)
      t.eq(stored.endsWith('…'), true, `${label}：截断应以 … 收尾`)
      t.eq(storedPoints.slice(0, -1).join(''), Array.from(text).slice(0, item.limit - 1).join(''), `${label}：截断前缀应等于原文前 ${item.limit - 1} 码点`)
      if (item.kind === 'emoji' || item.kind === 'zwj') {
        t.ok(text.length > item.limit, `${label}：前置——该探针 UTF-16 长度应 > ${item.limit}（旧口径会误截）`)
      }
    }
    t.ok(!LONE_SURROGATE.test(stored), `${label}：落库文本不得出现孤立代理项`)
    if (item.field !== 'note') {
      t.eq(taskKeyOf(input.intent, input.action), taskKeyHash(row.intent, row.action), `${label}：键必须与落库值同源`)
    }
  }

  // 截断诱发的同键合并：两个只在第 501 码点不同的 intent，截断后同键 → 就地合并（数据保真让位于 500 码点上限）。
  {
    const dir = newDir()
    const record = recordOf(dir)
    const head = '甲'.repeat(500)
    const first = record.execute({ intent: `${head}乙`, action: '截断同键做法', outcome: 'success', typeName: '甲类' })
    const second = record.execute({ intent: `${head}丙`, action: '截断同键做法', outcome: 'success', typeName: '甲类' })
    t.eq(taskKeyOf(`${head}乙`, '截断同键做法'), taskKeyOf(`${head}丙`, '截断同键做法'), '前置：两个 501 码点 intent 截断后应同键')
    t.eq(second.action, 'updated', '截断同键：第二条应就地合并（不新开）')
    t.eq(second.id, first.id, '截断同键：id 不变')
    t.eq(second.hits, 2, '截断同键：hits=2')
    t.eq(rowsOf(dir).length, 1, '截断同键：只留 1 行')
    t.eq([...rowsOf(dir)[0].intent].length, 500, '截断同键：落库 intent 为 500 码点（含 …）')
  }
  console.log(`    码点边界：${groups.length} 组（含 note 2000 / 10 万码点），其中 ${cuts} 组触发截断全部符合；截断同键两条合并为 1 行`)
})

/* ------------------------------------------------------------------ */
/* ⑤ taskKeyHash 空键分界 + 索引登记                                   */
/* ------------------------------------------------------------------ */
await runCase('⑤ taskKeyHash：C0/C1/纯空白/Zs/LineTerminator/BOM 归一为空键，零宽字符（Cf）仍造出有效键（观察）；空键不入 taskIndex、正文夹带控制字符仍参与哈希', async (t) => {
  // 空键：C0/C1 控制字符、C1 边界、纯空白、Zs（NBSP/窄不换行/全角空格）、行分隔符、BOM。
  const emptyProbes = [
    ['C0-only', '\u0000\u0001'],
    ['C0 全组', '\u0000\u0001\u0007\u000b\u001c\u001f'],
    ['C1-only', '\u0080\u0085\u009f'],
    ['C0 边界+空白', '\u0001\u0002 \t\n'],
    ['纯空格', '   '],
    ['制表/换行/回车', '\t\n\r'],
    ['行分隔符 U+2028', '\u2028'],
    ['段分隔符 U+2029', '\u2029'],
    ['全角空格 U+3000', '\u3000'],
    ['不换行空格 U+00A0', '\u00a0'],
    ['窄不换行 U+202F', '\u202f'],
    ['BOM U+FEFF', '\ufeff'],
    ['控制字符+全角空格', '\u0001\u3000\u0002'],
    ['空串', ''],
  ]
  for (const [label, intent] of emptyProbes) {
    t.eq(taskKeyHash(intent, '做法'), '', `⑤ ${label}：应得到空键`)
  }
  // 有效键：剥控制字符后仍有正文（前/后/全角空格+BOM 前置）。
  for (const [label, intent] of [
    ['控制字符+文字', '\u0001 任务'],
    ['文字+控制字符', '任务\u0002'],
    ['全角空格+文字', '\u3000任务'],
    ['BOM+文字', '\ufeff任务'],
    ['C1+文字', '\u0085任务'],
  ]) {
    const key = taskKeyHash(intent, '做法')
    t.ok(/^[0-9a-f]{16}$/.test(key), `⑤ ${label}：应得到 16 位十六进制有效键（实际 ${JSON.stringify(key)}）`)
  }
  // 正文里夹带的控制字符仍参与哈希（只判「整串是否只剩不可见字符」）。
  t.ok(taskKeyHash('任务\u0001甲', '做法') !== taskKeyHash('任务甲', '做法'), '⑤ 正文中夹带的控制字符仍参与哈希')
  t.ok(taskKeyHash('任务甲', '做法') !== taskKeyHash('任务乙', '做法'), '⑤ 不同正文应是不同键')
  t.eq(taskKeyHash('任务甲', ' Do It '), taskKeyHash('任务甲', 'do it'), '⑤ action 只差大小写/首尾空白应同键')
  // 观察项（Cf 零宽字符不在 C0/C1 口径内）：现状会造出有效键 → 不可见残渣仍能进索引。
  const zw = taskKeyHash('\u200b', '做法')
  t.ok(zw !== '', `⑤ 观察项：零宽空格 U+200B（Cf）现状仍得到有效键（${JSON.stringify(zw)}）——R4 只剥 C0/C1，属口径边界`)

  // 空键不入 taskIndex；有效键（含控制字符+文字）按时登记。
  {
    const dir = newDir()
    const record = recordOf(dir)
    record.execute({ intent: '\u0000 \u0001', action: '同一做法', outcome: 'success', typeName: '甲类' })
    record.execute({ intent: '\u0002\u0003', action: '另一做法', outcome: 'success', typeName: '甲类' })
    t.eq(rowsOf(dir).length, 2, '⑤ 空键行照常落库（2 行，写侧不拒收是既有契约）')
    t.deepEq(taskIndexOf(readManifest(dir)), {}, '⑤ 空键不得进 taskIndex（索引应为空对象）')
    t.ok(!Object.prototype.hasOwnProperty.call(taskIndexOf(readManifest(dir)), ''), '⑤ taskIndex 里不得出现空字符串键')
  }
  {
    const dir = newDir()
    const record = recordOf(dir)
    const intent = '\u0001 有效键任务'
    record.execute({ intent, action: '做法X', outcome: 'success', typeName: '甲类' })
    const key = taskKeyOf(intent, '做法X')
    t.ok(key !== '', '⑤ 前置：控制字符+文字的键非空')
    const index = taskIndexOf(readManifest(dir))
    const typeId = typesOf(dir).find((item) => item.name === '甲类').id
    t.eq(index[key], typeId, '⑤ 有效键应登记到 taskIndex，指向甲类')
    t.ok(!Object.prototype.hasOwnProperty.call(index, ''), '⑤ 索引里不得混入空键')
    t.eq(taskKeyHash(rowsOf(dir)[0].intent, rowsOf(dir)[0].action), key, '⑤ 落库行重算的键应等于入参键')
  }
  console.log('    空键：C0/C1/Zs/行分隔符/BOM 共 14 类全为空键且不入索引；观察项：零宽空格（Cf）仍造出有效键')
})

/* ------------------------------------------------------------------ */
/* ⑥ fastKeyUsable / fastIndexTrusted 分支 + taskIndex 600 键淘汰边界    */
/* ------------------------------------------------------------------ */
await runCase('⑥ fastKeyUsable/fastIndexTrusted：空键+显式同类型、空键+显式无旧条、空键+未给类型、损坏索引值修复；以及 600 键上限淘汰后跨类型重记的快/慢分歧', async (t) => {
  const CK_INTENT = '\u0000 \u0001'
  const CK_ACTION = '空键做法'

  // 路径 1：空键 + 显式类型 + 同类型旧条 → 退慢路径就地合并，不是 added/2 行。
  {
    const dir = newDir()
    const first = recordOf(dir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: '甲类' })
    t.eq(out.action, 'updated', '⑥-1 空键+显式同类型：应就地合并')
    t.eq(out.id, first.id, '⑥-1：id 不变')
    t.eq(out.hits, 2, '⑥-1：hits=2')
    t.eq(rowsOf(dir).length, 1, '⑥-1：行数 1（空键不得退化成 2 行）')
    t.deepEq(taskIndexOf(readManifest(dir)), {}, '⑥-1：空键行仍不进索引')
  }

  // 路径 2：空键 + 显式类型 + 没有旧条 → added 1 行，索引仍为空。
  {
    const dir = newDir()
    const out = recordOf(dir).execute({ intent: CK_INTENT, action: '全新空键做法', outcome: 'success', typeName: '甲类' })
    t.eq(out.action, 'added', '⑥-2 空键+显式无旧条：应 added')
    t.eq(out.hits, 1, '⑥-2：hits=1')
    t.eq(rowsOf(dir).length, 1, '⑥-2：行数 1')
    t.deepEq(taskIndexOf(readManifest(dir)), {}, '⑥-2：空键不进索引')
  }

  // 路径 3：空键 + 未给类型 + 旧条未分类 → 未分类继承路径，两入口同形。
  {
    const base = newDir()
    const first = recordOf(base).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success' })
    t.eq(first.typeName, '未分类', '⑥-3 前置：首条落未分类')
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success' })
    const slowOut = recordOf(slowDir).execute({ intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: undefined })
    for (const [label, dir, out] of [['快路径目录', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-3 ${label}：应就地合并`)
      t.eq(out.id, first.id, `⑥-3 ${label}：id 不变`)
      t.eq(out.hits, 2, `⑥-3 ${label}：hits=2`)
      t.eq(rowsOf(dir).length, 1, `⑥-3 ${label}：行数 1`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-3：六字段快/慢一致')
  }

  // 路径 4：有效键 + 显式类型，但 taskIndex 的值被写坏（''）→ fastIndexTrusted=false 退慢路径，写回后索引修复。
  {
    const base = newDir()
    const first = recordOf(base).execute({ intent: '损坏索引：任务', action: '同一做法', outcome: 'success', typeName: '甲类' })
    const key = taskKeyOf('损坏索引：任务', '同一做法')
    const manifest = readManifest(base)
    t.eq(manifest.taskIndex[key], typesOf(base).find((item) => item.name === '甲类').id, '⑥-4 前置：索引应指向甲类')
    manifest.taskIndex[key] = ''
    fs.writeFileSync(manifestPath(base), JSON.stringify(manifest, null, 2))
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ intent: '损坏索引：任务', action: '同一做法', outcome: 'success', typeName: '乙类' })
    const slowOut = recordOf(slowDir).execute({ intent: '损坏索引：任务', action: '同一做法', outcome: 'success', typeName: '乙类' })
    for (const [label, dir, out] of [['损坏索引目录', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-4 ${label}：应就地改类型（不是新增）`)
      t.eq(out.id, first.id, `⑥-4 ${label}：id 不变`)
      t.eq(out.hits, 2, `⑥-4 ${label}：hits=2`)
      t.eq(out.typeName, '乙类', `⑥-4 ${label}：类型改成乙类`)
      t.eq(rowsOf(dir).length, 1, `⑥-4 ${label}：行数 1`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-4：六字段快/慢一致')
    const repaired = taskIndexOf(readManifest(fastDir))[key]
    t.eq(repaired, typesOf(fastDir).find((item) => item.name === '乙类').id, '⑥-4：写回后索引应被修复并指向乙类')
  }

  // 路径 5（R6 §4 点名未验的实现边界）：taskIndex 600 键上限淘汰后，被淘汰键的旧条在别的类型。
  // 「键不存在」被 fastIndexTrusted 当成「确实没有别的类型挂这个键」，但淘汰后这个结论不再成立。
  {
    const N = TASK_INDEX_LIMIT + 5
    const base = newDir()
    const record = recordOf(base)
    for (let index = 0; index < N; index += 1) {
      record.execute({ intent: `溢出探针 ${index}：任务`, action: `做法 ${index}`, outcome: 'success', typeName: '甲类' })
    }
    const rows = rowsOf(base)
    t.eq(rows.length, N, `⑥-5 前置：应落 ${N} 行`)
    const index = taskIndexOf(readManifest(base))
    t.eq(Object.keys(index).length, TASK_INDEX_LIMIT, `⑥-5 前置：taskIndex 应被截到 ${TASK_INDEX_LIMIT} 键`)
    const firstRow = rows[0]
    const firstKey = taskKeyOf(firstRow.intent, firstRow.action)
    t.ok(firstKey !== '', '⑥-5 前置：首条的键非空')
    t.eq(firstKey in index, false, '⑥-5 前置：首条的键应已被淘汰（不在索引里）')

    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    const fastOut = recordOf(fastDir).execute({ intent: firstRow.intent, action: firstRow.action, outcome: 'success', typeName: '乙类' })
    const slowOut = recordOf(slowDir).execute({ intent: firstRow.intent, action: firstRow.action, outcome: 'success', typeName: '乙类' })
    const fastSameKey = rowsOf(fastDir).filter((item) => item.intent === firstRow.intent && item.action === firstRow.action)
    t.eq(slowOut.action, 'updated', '⑥-5 慢路径基准：能看到甲类旧条 → 就地改类型')
    t.eq(slowOut.id, firstRow.id, '⑥-5 慢路径基准：id 不变')
    t.eq(slowOut.hits, 2, '⑥-5 慢路径基准：hits=2')
    t.eq(fastOut.action, slowOut.action, '⑥-5 快/慢必须同 op（索引淘汰不得让快路径改口径）')
    t.eq(fastOut.id, slowOut.id, '⑥-5 快/慢必须命中同一条（不得新开一条）')
    t.eq(fastOut.hits, slowOut.hits, '⑥-5 快/慢 hits 必须相等')
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-5 快/慢六字段必须相等')
    t.eq(rowsOf(fastDir).length, rowsOf(slowDir).length, '⑥-5 快/慢行数必须相等（不得多出重复行）')
    t.eq(fastSameKey.length, 1, `⑥-5 同 intent+action 只能有 1 行（实际 ${fastSameKey.map((item) => `${item.typeName}/${item.hits}`).join('+') || '无'}）`)
  }
  console.log('    fastKeyUsable：空键三路径均不退化；损坏索引值退慢并修复；⑥-5 打 taskIndex 600 键淘汰边界')
})

/* ------------------------------------------------------------------ */
/* ⑦ 提示段与默认值                                                    */
/* ------------------------------------------------------------------ */
await runCase('⑦ 提示段与默认值：常态瘦身档 ≤130、有 pending ≤320（既有预算）、D1 措辞正反两向、ENGINE_CONFIG_DEFAULTS 三键冻结', async (t) => {
  const emptyDir = newDir()
  const hintEmpty = renderHintSlim({ dataDir: emptyDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintEmpty.length <= 130, `⑦ 空库瘦身档应 ≤130 字符（实际 ${hintEmpty.length}）：${hintEmpty}`)
  t.ok(hintEmpty.includes('主分类'), '⑦ 空库提示段应含「主分类」引导')
  t.ok(hintEmpty.includes('顺手给主分类'), '⑦ 引导应表达「顺手给主分类」')
  t.ok(hintEmpty.includes('分不出'), '⑦ 引导应带「分不出才留空」的默认方向')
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
  t.ok(hintBig.length <= 130, `⑦ 大库瘦身档应 ≤130 字符（实际 ${hintBig.length}）`)
  t.ok(hintBig.includes('12345'), '⑦ 大库提示段应如实写条数')

  const pendingDir = newDir()
  recordOf(pendingDir).execute({ intent: '提示段待判定：任务', action: '做法', typeName: '甲类' })
  const hintPending = renderHintSlim({ dataDir: pendingDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintPending.includes('待判定'), '⑦ 有 pending 时提示段应含待判定行')
  t.ok(hintPending.length <= 320, `⑦ 有 pending 的瘦身档应 ≤320 字符（既有预算，实际 ${hintPending.length}）`)

  // D1 措辞：正向两句话必须在，v0.21.2 的「可选。不填归」反向措辞不得回来。
  const record = recordOf(newDir())
  const typeNameDescription = String(record.parameters.typeName.description || '')
  t.ok(typeNameDescription.includes('先自己判断'), `⑦ typeName 描述缺「先自己判断」：${typeNameDescription}`)
  t.ok(typeNameDescription.includes('实在判断不出来才留空'), `⑦ typeName 描述缺「实在判断不出来才留空」：${typeNameDescription}`)
  t.ok(typeNameDescription.includes('未分类'), '⑦ typeName 描述应说明留空的后果')
  t.ok(!typeNameDescription.includes('可选。不填归'), `⑦ typeName 描述不得回退到 v0.21.2 的「可选。不填归」口径：${typeNameDescription}`)
  t.ok(!typeNameDescription.includes('不填归「未分类」'), '⑦ typeName 描述不得含旧默认值方向（不填归未分类）')

  // 内核默认值三键仍在、取值正确、对象冻结、严格模式下写入被拒。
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
  console.log(`    提示段：空库 ${hintEmpty.length} 字符 / 大库 ${hintBig.length} 字符（≤130）；有 pending ${hintPending.length} 字符（≤320 既有预算）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
