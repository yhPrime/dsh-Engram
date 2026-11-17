/**
 * 0.21.3 主分类口径 · 第 8 轮白盒（专攻本轮修复的实现边界 · 全新探针）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1/D2/D3、§14 九项、§21.1、§22、§23、§24。
 *
 * 工作树基线（如实标）：`main` HEAD **f43bb4f**（0.21.3 实现 + R1~R5 修复已提交）；
 * **工作树另有未提交的 R6/R7 修复**（`kernel/tools.js` / `kernel/shard-store.js` / `kernel/store.js`，
 * `git diff --stat` 合计 321+/74-），R6/R7 的 8 个用例文件也在工作树里未跟踪。
 * 本轮跑的就是「HEAD + 这层未提交修复」，不冒充 HEAD 干净。本轮只读验证：
 * 不改内核、不改既有用例断言、不删用例；未 commit / push / install / 重启；数字全部真跑。
 *
 * 与 R1~R7 白盒的分工：R6/R7 已把「路由真值表 / 快慢矩阵 / pending / 码点截断 / 空键 / 提示段」
 * 各钉过一轮。本轮（R8）按任务书给的七个角度**换探针**，只打这几处修复的实现边界：
 *   ① typeFromRoute 真值表：手动未给类型 × routing on/off、自动未命中（autoAssign=false）× 有/无旧条、
 *      自动命中 × 旧条在甲类 / 旧条 pending / 签名相反，显式类型 × 跨类型 —— 逐格问「允许跨类型合并吗」
 *      与「只决定落哪个类型吗」；
 *   ② 快/慢路径「同输入同回执」矩阵：8 个 R6/R7 没用过的输入（自动命中+异类型旧条、自动命中无旧条、
 *      verdicts 回填、符号翻转、无 outcome 合并、空键跨类型、500 码点 ZWJ 新类型、step 同意图）× 六字段；
 *   ③ pending 过滤三情形（outcome 判掉 / verdicts 回填 / 新记 pending）在**快路径与真慢路径**各跑一遍，
 *      待判定行还故意分散在甲/乙两类（跨类型 pendingRefs）；
 *   ④ cutField 码点边界 30 组（intent 499/500/501 与 action 1999/2000/2001 × 5 字符集）走**工具入口**
 *      （不是直接调 upsert），另加 note 2000 边界、taskIndex 键登记、截断诱发的同键合并；
 *   ⑤ taskKeyHash：控制字符-only / 控制字符+文字 / 纯空白 / 全角空格，另加「raw 哈希 vs 写侧键」的
 *      全角空格对比、以及「控制字符前缀 + 文字且超 500 码点被截断后键被省略号救活」的实现边界；
 *   ⑥ fastKeyUsable 三分支：空键+显式类型+**异类型**旧条、空键+未给类型+**有类型**旧条、有效键+显式类型
 *      +异类型旧条，逐路径比 op / id / 行数 / hits，并比快慢六字段；
 *   ⑦ 提示段与默认值未回归：瘦身档 ≤130、D1 提示句逐字进提示段且只出现一次、有 pending ≤320、
 *      ENGINE_CONFIG_DEFAULTS 三键仍在且冻结（严格模式写入被拒）。
 *
 * Run: node kernel/tests/iter-0213-r8-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import {
  readManifest,
  readStore,
  renderHint,
  renderHintSlim,
  taskKeyOf,
  upsertExperience,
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-0213-r8-wb-'))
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

/** 「测试迭代」簇的种子：路由探针 intent 的分数 0.1011（R3~R7 同一探针，跨轮可比）。 */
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
/** 5 种字符集的「恰好 N 码点」构造器（emoji/ZWJ/组合变音按码点算，不按 UTF-16 码元）。 */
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

/* ------------------------------------------------------------------ */
/* ① typeFromRoute 真值表：手动 routing on/off、自动未命中、命中、显式   */
/* ------------------------------------------------------------------ */
await runCase('① typeFromRoute 真值表：手动未给类型×routing on/off（都继承旧类型）、自动未命中×有/无旧条、自动命中×异类型/pending/符号翻转、自动+显式类型跨类型合并', async (t) => {
  const template = seedClusterTemplate()
  const probe = routeCluster(readStore(template), ROUTE_INTENT, { minScore: 0 })
  t.eq(probe.fallback, false, `前置：「${ROUTE_INTENT}」应命中测试迭代簇（实际 ${JSON.stringify(probe)}）`)
  t.eq(probe.name, '测试迭代', '前置：命中的簇名应是测试迭代')
  t.ok(probe.score >= AUTO_ROUTE_MIN_SCORE, `前置：命中分数应 ≥ 默认自动门槛（实际 ${probe.score}）`)

  // ①-1 / ①-2 手动 + 未给类型 + 同键旧条在甲类：routing on 与 off 都只走「继承」，回执六字段必须相同。
  const manualReceipts = []
  for (const routing of ['on', 'off']) {
    const dir = seedClusterTemplate()
    const old = recordOf(dir).execute({ intent: '真值表：手动继承', action: '做法甲', outcome: 'success', typeName: '甲类' })
    const out = recordOf(dir, { routing }).execute({ intent: '真值表：手动继承', action: '做法甲', outcome: 'success' })
    t.eq(out.action, 'updated', `① 手动+routing=${routing}：未给类型重记应继承旧类型就地合并`)
    t.eq(out.id, old.id, `① 手动+routing=${routing}：id 不变`)
    t.eq(out.typeName, '甲类', `① 手动+routing=${routing}：类型跟着旧条（不是未分类）`)
    t.eq(out.hits, 2, `① 手动+routing=${routing}：hits=2`)
    t.eq(out.routedCluster, undefined, `① 手动+routing=${routing}：手动记录不得出现 routedCluster`)
    t.eq(out.typeWarning, undefined, `① 手动+routing=${routing}：继承来的归属不得报「本条未分类」`)
    t.eq(rowsOf(dir).length, rowsOf(template).length + 1, `① 手动+routing=${routing}：只多出旧条 1 行`)
    manualReceipts.push(sixOf(out))
  }
  t.deepEq(manualReceipts[0], manualReceipts[1], '① 手动路径的六字段必须与 routing on/off 无关')

  // ①-3 手动 + 未给类型 + 无旧条：routing off 也落未分类 + §0.1 D1 定稿提示（不路由、不静默）。
  {
    const dir = seedClusterTemplate()
    const out = recordOf(dir, { routing: 'off' }).execute({ intent: '真值表：手动全新', action: '做法乙', outcome: 'success' })
    t.eq(out.action, 'added', '① 手动+routing off+无旧条：应新增')
    t.eq(out.typeName, '未分类', '① 手动+routing off+无旧条：落未分类（手动不路由）')
    t.eq(out.routedCluster, undefined, '① 手动+routing off+无旧条：不得有 routedCluster')
    t.eq(out.typeWarning, D1_WARNING, '① 手动+routing off+无旧条：应给 D1 定稿提示')
  }

  // ①-4 自动 + 未给类型 + autoAssign=false + 同键旧条：路由关了，但 store 的「继承」不属于路由，照旧合并。
  {
    const dir = seedClusterTemplate()
    const old = recordOf(dir).execute({ intent: '真值表：自动未命中继承', action: '做法丙', outcome: 'success', typeName: '甲类' })
    const out = recordOf(dir, { autoAssign: false }).execute({ intent: '真值表：自动未命中继承', action: '做法丙', outcome: 'success', origin: 'auto' })
    t.eq(out.action, 'updated', '① 自动未命中+旧条：应继承旧类型合并（继承不是路由）')
    t.eq(out.id, old.id, '① 自动未命中+旧条：id 不变')
    t.eq(out.typeName, '甲类', '① 自动未命中+旧条：类型跟着旧条')
    t.eq(out.hits, 2, '① 自动未命中+旧条：hits=2')
    t.eq(out.routedCluster, undefined, '① 自动未命中+旧条：无 routedCluster')
    t.eq(out.typeWarning, undefined, '① 自动未命中+旧条：自动记录不冒充「补一次 typeName」')
  }

  // ①-5 自动 + 未给类型 + autoAssign=false + 无旧条：落未分类，无 routedCluster、无提示（自动记录不面对模型）。
  {
    const out = recordOf(seedClusterTemplate(), { autoAssign: false }).execute({ intent: '真值表：自动未命中全新', action: '做法丁', outcome: 'success', origin: 'auto' })
    t.eq(out.action, 'added', '① 自动未命中+无旧条：应新增')
    t.eq(out.typeName, '未分类', '① 自动未命中+无旧条：落未分类')
    t.eq(out.routedCluster, undefined, '① 自动未命中+无旧条：无 routedCluster')
    t.eq(out.typeWarning, undefined, '① 自动未命中+无旧条：无 typeWarning')
  }

  // ①-6 自动 + 未给类型 + 命中路由 + 同键旧条在甲类：路由类型只决定新条落哪，不得跨类型改写旧条。
  {
    const dir = seedClusterTemplate()
    const old = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '真值表：路由异类型旧条', outcome: 'success', typeName: '甲类' })
    const beforeOld = rowOf(dir, old.id)
    const out = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '真值表：路由异类型旧条', outcome: 'success', origin: 'auto' })
    const afterOld = rowOf(dir, old.id)
    t.eq(out.action, 'added', '① 自动命中+异类型旧条：应新增（路由类型不得跨类型合并）')
    t.eq(out.typeName, '测试迭代', '① 自动命中+异类型旧条：新条落路由类型')
    t.eq(out.routedCluster && out.routedCluster.name, '测试迭代', '① 自动命中+异类型旧条：回执带 routedCluster')
    t.eq(afterOld.typeName, beforeOld.typeName, '① 自动命中+异类型旧条：旧条类型不得被路由改写')
    t.eq(afterOld.hits, beforeOld.hits, '① 自动命中+异类型旧条：旧条 hits 不得累加')
    t.eq(rowsOf(dir).length, rowsOf(template).length + 2, '① 自动命中+异类型旧条：旧条 + 路由新条共多 2 行')
  }

  // ①-7 自动 + 未给类型 + 命中路由 + 同键旧条是 pending：路由类型命中同类型 pending 条 → 合并并判掉。
  {
    const dir = seedClusterTemplate()
    const old = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '真值表：路由 pending 旧条', typeName: '测试迭代' })
    t.eq(old.verdict, 'pending', '① 前置：旧条应 pending')
    const out = recordOf(dir).execute({ intent: ROUTE_INTENT, action: '真值表：路由 pending 旧条', outcome: 'success', origin: 'auto' })
    t.eq(out.action, 'updated', '① 自动命中+pending 旧条：应就地合并')
    t.eq(out.id, old.id, '① 自动命中+pending 旧条：id 不变')
    t.eq(out.verdict, 'decided', '① 自动命中+pending 旧条：合并后应 decided')
    t.eq(out.hits, 2, '① 自动命中+pending 旧条：hits=2')
    t.ok(out.routedCluster !== undefined && out.routedCluster.name === '测试迭代', '① 自动命中+pending 旧条：回执带 routedCluster')
    t.eq(out.pending, undefined, '① 自动命中+pending 旧条：刚判掉的本条不得再列 pending')
  }

  // ①-8 自动 + 显式类型 + 同键旧条在另一类型：显式类型不跑路由，但照旧允许跨类型就地合并。
  {
    const dir = seedClusterTemplate()
    const old = recordOf(dir).execute({ intent: '真值表：显式类型', action: '做法戊', outcome: 'success', typeName: '甲类' })
    const out = recordOf(dir).execute({ intent: '真值表：显式类型', action: '做法戊', outcome: 'success', typeName: '乙类', origin: 'auto' })
    t.eq(out.action, 'updated', '① 自动+显式类型+异类型旧条：显式类型允许跨类型合并')
    t.eq(out.id, old.id, '① 自动+显式类型+异类型旧条：id 不变')
    t.eq(out.typeName, '乙类', '① 自动+显式类型+异类型旧条：落显式类型')
    t.eq(out.routedCluster, undefined, '① 自动+显式类型：给了类型就不得再跑路由')
    t.eq(out.typeCreated, true, '① 自动+显式类型：乙类首次出现应报 typeCreated')
  }
  console.log('    真值表：手动 routing on/off 同形（继承旧类型）；自动未命中不吞继承、命中不改写异类型旧条/可判 pending；显式类型跨类型合并')
})

/* ------------------------------------------------------------------ */
/* ①附 store 级 typeFromRoute：只决定落哪个类型，不豁免签名/替换口径      */
/* ------------------------------------------------------------------ */
await runCase('①附 store 级 typeFromRoute：挡住显式类型跨类型合并、不挡继承；路由类型仍走签名翻转退休与近似替换', async (t) => {
  // (a) typeFromRoute=true + 显式类型 + 异类型旧条 → added，旧条不动。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const up = (input) => upsertExperience(store, input, { skipClusters: true })
    const first = up({ intent: 'store 真值：跨类型', action: '做法 S', outcome: 'success', type: '乙类' })
    const blocked = up({ intent: 'store 真值：跨类型', action: '做法 S', outcome: 'success', type: '甲类', typeFromRoute: true })
    t.eq(blocked.action, 'added', '(a) typeFromRoute+显式异类型：不得跨类型合并')
    t.eq(store.experiences.length, 2, '(a) 行数 2')
    t.eq(blocked.experience.typeName, '甲类', '(a) 新条落甲类')
    t.eq(store.experiences.find((item) => item.id === first.experience.id).typeName, '乙类', '(a) 旧条类型不得被改写')
  }
  // (b) typeFromRoute=true + 显式类型 + 同类型旧条 → updated（只拦跨类型）。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const up = (input) => upsertExperience(store, input, { skipClusters: true })
    const first = up({ intent: 'store 真值：同类型', action: '做法 T', outcome: 'success', type: '甲类' })
    const same = up({ intent: 'store 真值：同类型', action: '做法 T', outcome: 'success', type: '甲类', typeFromRoute: true })
    t.eq(same.action, 'updated', '(b) 同类型 + typeFromRoute：照常合并')
    t.eq(same.experience.id, first.experience.id, '(b) 命中首条')
    t.eq(same.experience.hits, 2, '(b) hits=2')
  }
  // (c) typeFromRoute=true 但没给类型：继承仍生效（typeFromRoute 只关显式类型的跨类型改写）。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const up = (input) => upsertExperience(store, input, { skipClusters: true })
    up({ intent: 'store 真值：继承', action: '做法 U', outcome: 'success', type: '乙类' })
    const inherited = up({ intent: 'store 真值：继承', action: '做法 U', outcome: 'success', typeFromRoute: true })
    t.eq(inherited.action, 'updated', '(c) typeFromRoute+无类型：应继承合并')
    t.eq(inherited.experience.typeName, '乙类', '(c) 继承旧类型乙类')
    t.eq(inherited.experience.hits, 2, '(c) hits=2')
    t.eq(inherited.type.reason, 'inherited', '(c) 回执原因应为 inherited，不得自称 no-type')
  }
  // (d) 手动显式类型（typeFromRoute 缺省 false）跨类型 → 就地改类型。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const up = (input) => upsertExperience(store, input, { skipClusters: true })
    up({ intent: 'store 真值：手动改类型', action: '做法 V', outcome: 'success', type: '乙类' })
    const retyped = up({ intent: 'store 真值：手动改类型', action: '做法 V', outcome: 'success', type: '甲类' })
    t.eq(retyped.action, 'updated', '(d) 手动显式类型：应跨类型就地合并')
    t.eq(store.experiences.length, 1, '(d) 只留 1 行')
    t.eq(retyped.experience.typeName, '甲类', '(d) 类型改成甲类')
  }
  // (e) 路由类型只决定落哪个类型：签名翻转照样新开 + 退休旧负样本。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const up = (input) => upsertExperience(store, input, { skipClusters: true })
    const failed = up({ intent: 'store 真值：签名', action: '做法 W', outcome: 'failed', type: '测试迭代' })
    const success = up({ intent: 'store 真值：签名', action: '做法 W', outcome: 'success', type: '测试迭代', typeFromRoute: true })
    t.eq(success.action, 'added', '(e) 路由类型+签名翻转：应新开（路由不豁免签名规则）')
    t.deepEq(success.retired, [failed.experience.id], '(e) 旧失败条应被退休')
    t.eq(store.experiences.find((item) => item.id === failed.experience.id).retired_reason, 'superseded-by-success', '(e) 退休原因正确')
    t.eq(store.experiences.length, 2, '(e) 行数 2（成功 + 历史失败）')
  }
  // (f) 路由类型在「近似替换」里就是真类型：同类型近似意图 + 不同做法 → 取代旧条。
  {
    const store = { version: 1, types: [], clusters: [], experiences: [] }
    const up = (input) => upsertExperience(store, input, { skipClusters: true })
    const old = up({ intent: 'store 真值：近似替换意图', action: '旧做法', outcome: 'success', type: '测试迭代' })
    const next = up({ intent: 'store 真值：近似替换意图', action: '新做法', outcome: 'success', type: '测试迭代', typeFromRoute: true })
    t.eq(next.action, 'superseded', '(f) 路由类型+近似替换：应取代旧条')
    t.eq(next.supersededId, old.experience.id, '(f) supersededId 指向旧条')
    t.eq(Boolean(store.experiences.find((item) => item.id === old.experience.id).superseded_by), true, '(f) 旧条被标记 superseded_by')
  }
  console.log('    store 级：typeFromRoute 只拦「显式类型跨类型合并」，不拦继承；路由类型仍受签名/替换规则约束')
})

/* ------------------------------------------------------------------ */
/* ② 快/慢路径「同输入同回执」矩阵（8 个 R6/R7 没用过的输入）            */
/* ------------------------------------------------------------------ */
await runCase('② 快/慢同输入同回执矩阵（R8 输入集）：自动命中+异类型旧条/自动命中无旧条/verdicts/符号翻转/无 outcome 合并/空键跨类型/500 码点 ZWJ 新类型/step 同意图 × 六字段逐项相等', async (t) => {
  const base = newDir()
  const seed = recordOf(base)
  for (const index of [1, 2, 3]) {
    seed.execute({ intent: `黑盒测试第 ${index} 轮：技能复用回执`, action: ROUTE_ACTION, outcome: 'success', typeName: '测试迭代' })
  }
  const aOld = seed.execute({ intent: ROUTE_INTENT, action: '矩阵A做法', outcome: 'success', typeName: '甲类' })
  const dOld = seed.execute({ intent: '矩阵D：符号翻转', action: '做法D', outcome: 'success', typeName: '甲类' })
  const eOld = seed.execute({ intent: '矩阵E：无 outcome 合并', action: '做法E', outcome: 'success', typeName: '甲类' })
  const fOld = seed.execute({ intent: '\u0000 \u0001', action: '矩阵F做法', outcome: 'success', typeName: '甲类' })
  const hOld = seed.execute({ intent: '矩阵H：步骤', action: '做法H', outcome: 'success', typeName: '甲类' })
  const q1 = seed.execute({ intent: '矩阵C：回填目标', action: '做法C1', typeName: '乙类' })
  const q2 = seed.execute({ intent: '矩阵C：留下待判定', action: '做法C2', typeName: '甲类' })
  t.eq(rowsOf(base).length, 8, '前置：种子 1 行 + 甲类旧条 / 符号翻转条 / 无 outcome 条 / 空键条 / step 条 + 2 条 pending = 8 行')
  const baseIds = new Set(rowsOf(base).map((item) => item.id))
  t.eq(q1.verdict, 'pending', '前置：q1 pending')
  t.eq(q2.verdict, 'pending', '前置：q2 pending')
  t.eq(fOld.typeName, '甲类', '前置：空键旧条在甲类')
  t.eq(rowOf(base, hOld.id).kind, 'task', '前置：矩阵 H 的旧条是整条任务（回执不带 kind，读落库行）')
  const gIntent = FAMILY.repeat(70) + '甲乙丙丁戊己庚辛壬癸'
  t.eq([...gIntent].length, 500, '前置：矩阵 G 的 intent 应恰好 500 码点（未触发截断的 ZWJ 边界）')
  const manifest = readManifest(base)
  t.ok(manifest !== null, '前置：快路径夹具必须有 manifest')
  t.ok(taskIndexOf(manifest) !== null, '前置：快路径夹具必须有 taskIndex')

  const cases = [
    ['A 自动命中+异类型旧条', { intent: ROUTE_INTENT, action: '矩阵A做法', outcome: 'success', origin: 'auto' }, 'added', null],
    ['B 自动命中+无旧条', { intent: ROUTE_INTENT, action: '矩阵B做法', outcome: 'success', origin: 'auto' }, 'added', null],
    ['C verdicts 回填', { intent: '矩阵C：新条', action: '做法C3', typeName: '甲类', verdicts: [{ id: q1.id, outcome: 'success' }] }, 'added', null],
    ['D 符号翻转', { intent: '矩阵D：符号翻转', action: '做法D', outcome: 'failed', typeName: '甲类' }, 'added', null],
    ['E 无 outcome 合并', { intent: '矩阵E：无 outcome 合并', action: '做法E', typeName: '甲类' }, 'updated', eOld.id],
    ['F 空键+显式类型跨类型', { intent: '\u0000 \u0001', action: '矩阵F做法', outcome: 'success', typeName: '乙类' }, 'updated', fOld.id],
    ['G 500 码点 ZWJ+新类型', { intent: gIntent, action: '矩阵G做法', outcome: 'success', typeName: '矩阵G新类型' }, 'added', null],
    ['H step 同意图', { intent: '矩阵H：步骤', action: '做法H', outcome: 'success', typeName: '甲类', kind: 'step', stepIndex: 1, stepTotal: 2 }, 'added', null],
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
      t.ok(!baseIds.has(fastOut.id), `${label}：added 必须是库里没有的新行（快）`)
      t.ok(!baseIds.has(slowOut.id), `${label}：added 必须是库里没有的新行（慢）`)
    } else {
      t.eq(fastOut.id, expectedId, `${label}：updated 必须命中预期的旧条（快）`)
      t.eq(slowOut.id, expectedId, `${label}：updated 必须命中预期的旧条（慢）`)
    }
    observed.push({ label, op: fastOut.action, six: fastSix, typeName: fastOut.typeName, rows: rowsOf(fastDir).length })
  }

  // 逐项抽检：证明这 8 个输入确实把六字段区分开了，否则「相等」没有信息量。
  t.eq(observed[0].six.routedCluster && observed[0].six.routedCluster.name, '测试迭代', 'A：自动命中应报 routedCluster=测试迭代')
  t.eq(rowOf(base, aOld.id).typeName, '甲类', 'A：异类型旧条在基座里仍是甲类（副本上的新增没动它）')
  t.eq(rowOf(base, aOld.id).hits, 1, 'A：异类型旧条 hits 未被累加')
  t.eq(observed[1].six.routedCluster && observed[1].six.routedCluster.name, '测试迭代', 'B：自动命中无旧条也报 routedCluster')
  t.eq(observed[2].six.verdict, 'pending', 'C：verdicts 回填的新条本身仍是 pending')
  t.ok(observed[2].six.pending !== null && observed[2].six.pending.some((item) => item.id === q2.id), 'C：回填后 pending 应剩 q2')
  t.ok(observed[2].six.pending !== null && !observed[2].six.pending.some((item) => item.id === q1.id), 'C：被回填的 q1 不得再列 pending')
  t.eq(observed[3].op, 'added', 'D：符号翻转应新增（不覆盖成功条）')
  t.eq(observed[3].six.hits, 1, 'D：新条 hits=1')
  t.eq(observed[4].op, 'updated', 'E：无 outcome 合并应 updated')
  t.eq(observed[4].six.hits, 2, 'E：hits=2')
  t.eq(observed[4].six.verdict, 'decided', 'E：无 outcome 重记已判定条不得把它降级成 pending')
  t.eq(observed[5].typeName, '乙类', 'F：空键跨类型应把旧条改成乙类')
  t.eq(observed[5].six.hits, 2, 'F：hits=2')
  t.eq(observed[5].rows, 8, 'F：行数仍 8（旧条就地改类型，不新增）')
  t.eq(observed[6].six.typeCreated, true, 'G：新类型应报 typeCreated（快路径 created 合并）')
  t.eq(observed[6].typeName, '矩阵G新类型', 'G：落新类型')
  t.eq(observed[6].rows, 9, 'G：500 码点 intent 未截断，仍新增 1 行')
  t.eq(observed[7].six.hits, 1, 'H：step 与 task 不合并，hits=1')
  t.eq(observed[7].rows, 9, 'H：多出 1 行 step')
  const rowsAfter = rowsOf(base)
  t.eq(rowsAfter.length, 8, '矩阵跑完后基座行数不变（每格都在副本上跑）')
  console.log(`    矩阵：${observed.map((item) => `${item.label.split(' ')[0]}:${item.op}/hits=${item.six.hits}`).join(' ')}`)
})

/* ------------------------------------------------------------------ */
/* ③ pending 过滤三情形 × 快/慢两路径                                   */
/* ------------------------------------------------------------------ */
await runCase('③ pending 过滤：outcome 判掉 / verdicts 回填 / 新记 pending 三情形在快路径与真慢路径各跑一遍（待判定行跨甲/乙两类），pendingOut 都不含本轮刚判定行', async (t) => {
  const buildBase = (kind, pendingCount = 2) => {
    const dir = newDir()
    const record = recordOf(dir)
    const p1 = record.execute({ intent: `R8 待判定甲：${kind}`, action: '做法甲', typeName: '乙类' })
    const p2 = pendingCount >= 2
      ? record.execute({ intent: `R8 待判定乙：${kind}`, action: '做法乙', typeName: '甲类' })
      : null
    return { dir, p1, p2 }
  }
  const pendingCounts = { a: [], b: [], c: [] }

  // (a) outcome 触发 decided：p1 在乙类、p2 在甲类；快路径要跨类型读 pending 所在分片。
  for (const mode of ['fast', 'slow']) {
    const base = buildBase(`a${mode}`)
    const dir = mode === 'fast' ? copyDir(base.dir) : slowPathCopyOf(base.dir)
    const out = recordOf(dir).execute({ intent: `R8 待判定甲：a${mode}`, action: '做法甲', outcome: 'success', typeName: '乙类' })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'updated', `(a/${mode})：命中 p1`)
    t.eq(out.id, base.p1.id, `(a/${mode})：id 为 p1`)
    t.eq(out.verdict, 'decided', `(a/${mode})：本行 decided`)
    t.deepEq(ids, [base.p2.id], `(a/${mode})：pending 只应剩跨类型的 p2（刚判掉的 p1 必须被过滤）`)
    t.ok(!ids.includes(out.id), `(a/${mode})：pending 不得自列本轮刚判掉的本条`)
    t.eq(rowOf(dir, base.p1.id).verdict, 'decided', `(a/${mode})：p1 落库 decided`)
    t.eq(rowsOf(dir).length, 2, `(a/${mode})：行数不变`)
    pendingCounts.a.push(ids.length)
  }

  // (b) verdicts 回填：被回填的旧条不得再出现在同一份回执里；新记的 pending 也不自列。
  for (const mode of ['fast', 'slow']) {
    const base = buildBase(`b${mode}`)
    const dir = mode === 'fast' ? copyDir(base.dir) : slowPathCopyOf(base.dir)
    const out = recordOf(dir).execute({
      intent: `R8 回填新条：b${mode}`,
      action: '做法新',
      typeName: '甲类',
      verdicts: [{ id: base.p1.id, outcome: 'success' }],
    })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.verdicts.ok, 1, `(b/${mode})：回填应记 1 条成功`)
    t.eq(out.verdict, 'pending', `(b/${mode})：新条未给 outcome → pending`)
    t.deepEq(ids, [base.p2.id], `(b/${mode})：pending 只应剩 q2`)
    t.ok(!ids.includes(out.id), `(b/${mode})：pending 不得自列刚新记的本条`)
    t.ok(!ids.includes(base.p1.id), `(b/${mode})：被回填的 q1 不得再列 pending`)
    t.eq(rowOf(dir, base.p1.id).verdict, 'decided', `(b/${mode})：q1 落库 decided`)
    t.eq(rowsOf(dir).length, 3, `(b/${mode})：行数 3`)
  }

  // (c) 新记 pending：只报库里的旧 pending（一条，避免撞会话 pending 上限），不报自己；旧 pending 跨类型仍能列出。
  for (const mode of ['fast', 'slow']) {
    const base = buildBase(`c${mode}`, 1)
    const dir = mode === 'fast' ? copyDir(base.dir) : slowPathCopyOf(base.dir)
    const out = recordOf(dir).execute({ intent: `R8 新记待判定：c${mode}`, action: '做法戊', typeName: '甲类' })
    const ids = (out.pending || []).map((item) => item.id)
    t.eq(out.action, 'added', `(c/${mode})：应新增`)
    t.eq(out.verdict, 'pending', `(c/${mode})：新条 pending`)
    t.deepEq(ids, [base.p1.id], `(c/${mode})：pending 应列出跨类型的旧 pending（乙类）`)
    t.ok(!ids.includes(out.id), `(c/${mode})：本轮新记的 pending 不得当轮自列`)
    t.eq(rowsOf(dir).length, 2, `(c/${mode})：行数 2`)
    pendingCounts.c.push(ids.length)
  }

  // (d) 快/慢两路径在 (a)(c) 上的 pending 条数与顺序必须同形（不是单侧实现问题）：
  // 同一情形的快/慢两条目录用同一份基座副本，pending id 相同，因此可逐项比。
  t.deepEq(pendingCounts.a, [1, 1], '(d) (a) 快/慢两路径 pending 条数都应为 1')
  t.deepEq(pendingCounts.c, [1, 1], '(d) (c) 快/慢两路径 pending 条数都应为 1')
  console.log('    pending：判掉/回填/新记三情形在快路径与真慢路径都不含刚判定行；跨类型 pending 正常列出；快/慢 pending 条数同形')
})

/* ------------------------------------------------------------------ */
/* ④ cutField 码点边界（工具入口 + taskIndex + 截断同键）                 */
/* ------------------------------------------------------------------ */
await runCase('④ cutField 码点边界：intent 499/500/501 与 action 1999/2000/2001 × 5 字符集（工具入口）落库长度与键同源；note 2000；taskIndex 登记；截断诱发同键合并', async (t) => {
  const kinds = ['ascii', 'cjk', 'emoji', 'zwj', 'combining']
  let groups = 0
  let cuts = 0
  for (const kind of kinds) {
    for (const field of ['intent', 'action']) {
      const dir = newDir()
      const record = recordOf(dir)
      for (const count of field === 'intent' ? [499, 500, 501] : [1999, 2000, 2001]) {
        const label = `${field}/${kind}=${count}码点`
        const text = unitOf(kind, count)
        t.eq([...text].length, count, `${label}：前置——构造的字符串码点数应为 ${count}`)
        const limit = field === 'intent' ? 500 : 2000
        const input = field === 'intent'
          ? { intent: text, action: `做法-${kind}-${count}`, outcome: 'success', typeName: '甲类' }
          : { intent: `动作探针-${kind}-${count}`, action: text, outcome: 'success', typeName: '甲类' }
        const out = record.execute(input)
        const row = rowOf(dir, out.id)
        t.ok(row !== undefined, `${label}：必须能按回执 id 找到落库行`)
        const stored = field === 'intent' ? row.intent : row.action
        groups += 1
        const storedPoints = Array.from(stored)
        if (count <= limit) {
          t.eq(stored, text, `${label}：未超限必须原样落库（码点口径不能误截）`)
          t.eq(storedPoints.length, count, `${label}：落库码点数应为 ${count}`)
          t.eq(stored.endsWith('…'), false, `${label}：未超限不得带省略号`)
        } else {
          cuts += 1
          t.eq(storedPoints.length, limit, `${label}：超限应截到恰好 ${limit} 码点`)
          t.eq(stored.endsWith('…'), true, `${label}：截断应以 … 收尾`)
          t.eq(storedPoints.slice(0, -1).join(''), Array.from(text).slice(0, limit - 1).join(''), `${label}：截断前缀应等于原文前 ${limit - 1} 码点`)
        }
        t.ok(!LONE_SURROGATE.test(stored), `${label}：落库文本不得出现孤立代理项`)
        t.eq(taskKeyOf(input.intent, input.action), taskKeyHash(row.intent, row.action), `${label}：taskKeyOf(入参) 必须等于落库行重算的键`)
        t.eq(taskKeyOf(input.intent, input.action), taskKeyOf(row.intent, row.action), `${label}：键必须与落库值同源（对落库值再算一次）`)
      }
    }
  }
  t.eq(groups, 30, '前置：应覆盖 5 字符集 × 2 字段 × 3 边界 = 30 组')
  t.ok(cuts >= 10, `前置：应有 ≥10 组触发截断（实际 ${cuts}）`)

  // note 2000 边界（note 不进键，只验落库长度与不劈码点）。
  for (const [label, text, expectCut] of [
    ['note/emoji=2000', GRIN.repeat(2000), false],
    ['note/emoji=2001', GRIN.repeat(2001), true],
    ['note/combining=2000', 'e\u0301'.repeat(1000), false],
    ['note/combining=2001', 'e\u0301'.repeat(1000) + 'e', true],
  ]) {
    const dir = newDir()
    const out = recordOf(dir).execute({ intent: '备注边界探针', action: '做法', note: text, outcome: 'success', typeName: '甲类' })
    const stored = rowOf(dir, out.id).note
    t.eq(Array.from(stored).length, 2000, `${label}：note 落库应恰好 2000 码点`)
    t.eq(stored.endsWith('…'), expectCut, `${label}：截断标记与预期一致`)
    t.ok(!LONE_SURROGATE.test(stored), `${label}：note 不得出现孤立代理项`)
  }

  // taskIndex 登记：501 码点 intent / 2001 码点 action 的截断键必须进索引（快路径才定位得到）。
  for (const field of ['intent', 'action']) {
    const dir = newDir()
    const text = unitOf('emoji', field === 'intent' ? 501 : 2001)
    const input = field === 'intent'
      ? { intent: text, action: '索引探针做法', outcome: 'success', typeName: '甲类' }
      : { intent: '索引探针意图', action: text, outcome: 'success', typeName: '甲类' }
    const out = recordOf(dir).execute(input)
    const key = taskKeyOf(input.intent, input.action)
    t.ok(key !== '', `④ 前置：${field} 截断后键应非空`)
    t.eq(taskIndexTypeOf(dir, key), '甲类', `④ ${field} 截断键应登记到 taskIndex 并指向甲类`)
    t.eq(taskKeyHash(rowOf(dir, out.id).intent, rowOf(dir, out.id).action), key, `④ ${field} 落库行的键应等于索引键`)
  }

  // 截断诱发同键合并：两个不同入参截断后落库值完全相同 → 就地合并。
  {
    const dir = newDir()
    const head = '甲'.repeat(499)
    const first = recordOf(dir).execute({ intent: head + '乙'.repeat(100), action: '截断同键做法', outcome: 'success', typeName: '甲类' })
    const second = recordOf(dir).execute({ intent: head + '丙'.repeat(100), action: '截断同键做法', outcome: 'success', typeName: '甲类' })
    t.eq(taskKeyOf(head + '乙'.repeat(100), '截断同键做法'), taskKeyOf(head + '丙'.repeat(100), '截断同键做法'), '④ 前置：两个 599 码点 intent 截断后应同键')
    t.eq(second.action, 'updated', '④ intent 截断同键：第二条应就地合并')
    t.eq(second.id, first.id, '④ intent 截断同键：id 不变')
    t.eq(second.hits, 2, '④ intent 截断同键：hits=2')
    t.eq(rowsOf(dir).length, 1, '④ intent 截断同键：只留 1 行')
    t.eq([...rowOf(dir, first.id).intent].length, 500, '④ intent 截断同键：落库 intent 为 500 码点（含 …）')
  }
  {
    const dir = newDir()
    const head = 'a'.repeat(1999)
    const first = recordOf(dir).execute({ intent: '动作截断同键', action: head + '…', outcome: 'success', typeName: '甲类' })
    const second = recordOf(dir).execute({ intent: '动作截断同键', action: head + 'xyz', outcome: 'success', typeName: '甲类' })
    t.eq(taskKeyOf('动作截断同键', head + '…'), taskKeyOf('动作截断同键', head + 'xyz'), '④ 前置：2003 码点 action 截断后应等于 2000 码点「…」action')
    t.eq(second.action, 'updated', '④ action 截断同键：第二条应就地合并')
    t.eq(second.id, first.id, '④ action 截断同键：id 不变')
    t.eq(second.hits, 2, '④ action 截断同键：hits=2')
    t.eq(rowsOf(dir).length, 1, '④ action 截断同键：只留 1 行')
    t.eq(Array.from(rowOf(dir, first.id).action).length, 2000, '④ action 截断同键：落库 action 为 2000 码点')
  }
  console.log(`    码点边界：${groups} 组，其中 ${cuts} 组触发截断全部符合；note 2000；截断键进索引；intent/action 截断同键各合并为 1 行`)
})

/* ------------------------------------------------------------------ */
/* ⑤ taskKeyHash 空键/有效键分界 + 索引 + raw vs 写侧                    */
/* ------------------------------------------------------------------ */
await runCase('⑤ taskKeyHash：控制字符-only / 纯空白 / 全角空格 → 空键，控制字符+文字 → 有效键；空键不入 taskIndex；全角空格的 raw 哈希与写侧键口径不同（观察）；控制字符前缀+文字超 500 码点被省略号救活（观察）', async (t) => {
  // 空键探针（taskKeyHash 层）。
  const emptyProbes = [
    ['C0-only', '\u0000\u0001'],
    ['C1-only', '\u0080\u0085\u009f'],
    ['C0 边界+空白', '\u0001\u0002 \t\n'],
    ['纯空格', '   '],
    ['制表/换行/回车', '\t\n\r'],
    ['全角空格 U+3000', '\u3000'],
    ['全角空格×3', '\u3000\u3000\u3000'],
    ['行分隔符 U+2028', '\u2028'],
    ['段分隔符 U+2029', '\u2029'],
    ['不换行空格 U+00A0', '\u00a0'],
    ['空串', ''],
  ]
  for (const [label, intent] of emptyProbes) {
    t.eq(taskKeyHash(intent, '做法'), '', `⑤ ${label}：应得到空键`)
  }
  // 有效键探针。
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
  t.ok(taskKeyHash('任务\u0001甲', '做法') !== taskKeyHash('任务甲', '做法'), '⑤ 正文中夹带的控制字符仍参与哈希')
  t.eq(taskKeyHash('任务甲', ' Do It '), taskKeyHash('任务甲', 'do it'), '⑤ action 只差大小写/首尾空白应同键')

  // raw 哈希 vs 写侧键：写侧 sanitizeField 先 trim（吃掉全角空格），raw 哈希按原串算 → 两者口径不同（观察，不是缺陷）。
  t.ok(taskKeyHash('\u3000任务', '做法') !== taskKeyHash('任务', '做法'), '⑤ 观察：taskKeyHash 对全角空格前导敏感（raw 口径）')
  t.eq(taskKeyOf('\u3000任务', '做法'), taskKeyOf('任务', '做法'), '⑤ 写侧 taskKeyOf 先 sanitize/trim，全角空格不应造成两个键')

  // 记录级：控制字符-only 落 1 行但不进索引；纯空白/全角空格-only 在写侧被「intent 必填」拒收。
  {
    const dir = newDir()
    const record = recordOf(dir)
    record.execute({ intent: '\u0000\u0001', action: '空键一', outcome: 'success', typeName: '甲类' })
    record.execute({ intent: '\u0000 \u0001', action: '空键二', outcome: 'success', typeName: '甲类' })
    t.eq(rowsOf(dir).length, 2, '⑤ 控制字符-only 两行照常落库（写侧不拒收是既有契约）')
    for (const [label, intent] of [['纯空白', '   '], ['全角空格', '\u3000'], ['空串', '']]) {
      let message = ''
      try {
        record.execute({ intent, action: '空键三', outcome: 'success', typeName: '甲类' })
      } catch (error) {
        message = String(error && error.message ? error.message : error)
      }
      t.ok(message.includes('intent 与 action 必填'), `⑤ ${label}：写侧应拒收（实际 ${JSON.stringify(message)}）`)
    }
    t.deepEq(taskIndexOf(readManifest(dir)), {}, '⑤ 空键不得进 taskIndex（索引应为空对象）')
    t.ok(!Object.prototype.hasOwnProperty.call(taskIndexOf(readManifest(dir)), ''), '⑤ taskIndex 里不得出现空字符串键')
  }

  // 有效键 + 空键混写：索引只登记有效键，且指向正确类型。
  {
    const dir = newDir()
    const record = recordOf(dir)
    record.execute({ intent: '\u0000\u0001', action: '混写空键', outcome: 'success', typeName: '甲类' })
    record.execute({ intent: '有效任务甲', action: '做法', outcome: 'success', typeName: '乙类' })
    record.execute({ intent: '\u0001 有效残渣', action: '做法', outcome: 'success', typeName: '甲类' })
    const index = taskIndexOf(readManifest(dir))
    const keyB = taskKeyOf('有效任务甲', '做法')
    const keyA = taskKeyOf('\u0001 有效残渣', '做法')
    t.eq(Object.keys(index).length, 2, '⑤ 索引应只有 2 个有效键')
    t.eq(index[keyB], typeIdOf(dir, '乙类'), '⑤ 有效键应指向乙类')
    t.eq(index[keyA], typeIdOf(dir, '甲类'), '⑤ 控制字符+文字的有效键应指向甲类')
    t.ok(!Object.prototype.hasOwnProperty.call(index, ''), '⑤ 索引里不得混入空键')
  }

  // 观察项（实现边界）：控制字符前缀 + 文字、总长超 500 码点 → 截断后是「控制字符+…」，
  // 省略号让控制字符-only 判据不再成立，键被救活；键与落库值仍同源（不是数据不自洽）。
  {
    const dir = newDir()
    const longResidue = '\u0000 '.repeat(300) + '文字'
    t.ok([...longResidue].length > 500, '⑤ 观察：构造的残渣 intent 应超 500 码点')
    const out = recordOf(dir).execute({ intent: longResidue, action: '残渣做法', outcome: 'success', typeName: '甲类' })
    const row = rowOf(dir, out.id)
    const stored = row.intent
    const key = taskKeyOf(longResidue, '残渣做法')
    t.eq([...stored].length, 500, '⑤ 观察：落库 intent 应恰好 500 码点')
    t.eq(stored.endsWith('…'), true, '⑤ 观察：落库 intent 以省略号收尾')
    t.ok(key !== '', '⑤ 观察：截断后键被省略号救活（非空）')
    t.eq(taskKeyHash(stored, row.action), key, '⑤ 观察：救活的键与落库值仍同源')
    t.eq(taskIndexTypeOf(dir, key), '甲类', '⑤ 观察：救活的键会进 taskIndex')
  }
  console.log('    空键：C0/C1/纯空白/全角空格/行分隔符/BOM 全为空键；纯空白与全角空格在写侧被「必填」拒收；观察：全角空格 raw vs 写侧不同源、控制字符前缀+截断后键被省略号救活')
})

/* ------------------------------------------------------------------ */
/* ⑥ fastKeyUsable 三分支                                               */
/* ------------------------------------------------------------------ */
await runCase('⑥ fastKeyUsable 三分支：空键+显式类型+异类型旧条、空键+未给类型+有类型旧条、有效键+显式类型+异类型旧条，逐路径比 op/id/行数/hits 且快慢六字段相等', async (t) => {
  const CK_INTENT = '\u0000 \u0001'
  const CK_ACTION = '空键分支做法'
  const build = (label) => {
    const dir = newDir()
    const old = recordOf(dir).execute({ intent: label.startsWith('空键') ? CK_INTENT : '有效键分支任务', action: CK_ACTION, outcome: 'success', typeName: '甲类' })
    return { dir, old }
  }

  // 路径 1：空键 + 显式类型 + 旧条在**乙类之外**（甲类）→ fastKeyUsable=false 退慢路径，必须跨类型就地改类型。
  {
    const base = build('空键显式')
    const fastDir = copyDir(base.dir)
    const slowDir = slowPathCopyOf(base.dir)
    const args = { intent: CK_INTENT, action: CK_ACTION, outcome: 'success', typeName: '乙类' }
    const fastOut = recordOf(fastDir).execute({ ...args })
    const slowOut = recordOf(slowDir).execute({ ...args })
    for (const [label, dir, out] of [['快路径目录', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-1 ${label}：空键+显式类型+异类型旧条应就地改类型（不是 added）`)
      t.eq(out.id, base.old.id, `⑥-1 ${label}：id 不变`)
      t.eq(out.typeName, '乙类', `⑥-1 ${label}：类型应改成乙类`)
      t.eq(out.hits, 2, `⑥-1 ${label}：hits=2`)
      t.eq(rowsOf(dir).length, 1, `⑥-1 ${label}：行数 1（空键不得退化成 2 行）`)
      t.eq(rowOf(dir, base.old.id).typeName, '乙类', `⑥-1 ${label}：旧条类型被就地改掉`)
      t.deepEq(taskIndexOf(readManifest(dir)), {}, `⑥-1 ${label}：空键仍不进索引`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-1：六字段快/慢一致')
  }

  // 路径 2：空键 + 未给类型 + 旧条**有类型**（甲类）→ 走继承（跨类型继承必须慢路径），不是新开未分类。
  {
    const base = build('空键无类型')
    const fastDir = copyDir(base.dir)
    const slowDir = slowPathCopyOf(base.dir)
    const args = { intent: CK_INTENT, action: CK_ACTION, outcome: 'success' }
    const fastOut = recordOf(fastDir).execute({ ...args })
    const slowOut = recordOf(slowDir).execute({ ...args })
    for (const [label, dir, out] of [['快路径目录', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-2 ${label}：空键+未给类型应继承旧条合并`)
      t.eq(out.id, base.old.id, `⑥-2 ${label}：id 不变`)
      t.eq(out.typeName, '甲类', `⑥-2 ${label}：继承旧类型甲类`)
      t.eq(out.hits, 2, `⑥-2 ${label}：hits=2`)
      t.eq(out.typeWarning, undefined, `⑥-2 ${label}：继承来的归属不得报未分类提示`)
      t.eq(rowsOf(dir).length, 1, `⑥-2 ${label}：行数 1`)
      t.deepEq(taskIndexOf(readManifest(dir)), {}, `⑥-2 ${label}：空键仍不进索引`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-2：六字段快/慢一致')
  }

  // 路径 3：有效键 + 显式类型 + 异类型旧条 → taskIndex 定位到甲类，快路径加载两侧分片并就地改类型，索引改指乙类。
  {
    const base = build('有效键显式')
    const key = taskKeyOf('有效键分支任务', CK_ACTION)
    t.ok(key !== '', '⑥-3 前置：有效键非空')
    t.eq(taskIndexTypeOf(base.dir, key), '甲类', '⑥-3 前置：索引应指向甲类')
    const fastDir = copyDir(base.dir)
    const slowDir = slowPathCopyOf(base.dir)
    const args = { intent: '有效键分支任务', action: CK_ACTION, outcome: 'success', typeName: '乙类' }
    const fastOut = recordOf(fastDir).execute({ ...args })
    const slowOut = recordOf(slowDir).execute({ ...args })
    for (const [label, dir, out] of [['快路径目录', fastDir, fastOut], ['真慢路径目录', slowDir, slowOut]]) {
      t.eq(out.action, 'updated', `⑥-3 ${label}：有效键+显式类型+异类型旧条应就地改类型`)
      t.eq(out.id, base.old.id, `⑥-3 ${label}：id 不变`)
      t.eq(out.typeName, '乙类', `⑥-3 ${label}：类型改成乙类`)
      t.eq(out.hits, 2, `⑥-3 ${label}：hits=2`)
      t.eq(rowsOf(dir).length, 1, `⑥-3 ${label}：行数 1`)
    }
    t.deepEq(sixOf(fastOut), sixOf(slowOut), '⑥-3：六字段快/慢一致')
    t.eq(taskIndexTypeOf(fastDir, key), '乙类', '⑥-3：写回后索引应改指乙类（快路径定向写）')
  }
  console.log('    fastKeyUsable：空键两路径都退慢路径（跨类型改类型 / 跨类型继承），有效键路径按索引定位；三条路径行数都是 1、hits 都是 2')
})

/* ------------------------------------------------------------------ */
/* ⑦ 提示段与默认值                                                     */
/* ------------------------------------------------------------------ */
await runCase('⑦ 提示段与默认值：瘦身档 ≤130、D1 提示句逐字进提示段且只出现一次、有 pending ≤320、ENGINE_CONFIG_DEFAULTS 三键在且冻结', async (t) => {
  const HINT_D1_SENTENCE = 'exp_record 顺手给主分类（分不出才留空）'
  const emptyDir = newDir()
  const hintEmpty = renderHintSlim({ dataDir: emptyDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintEmpty.length <= 130, `⑦ 空库瘦身档应 ≤130 字符（实际 ${hintEmpty.length}）：${hintEmpty}`)
  t.ok(hintEmpty.includes(HINT_D1_SENTENCE), '⑦ 提示段应逐字包含 D1 定稿句「exp_record 顺手给主分类（分不出才留空）」')
  t.eq(hintEmpty.split(HINT_D1_SENTENCE).length - 1, 1, '⑦ D1 定稿句在提示段里只能出现一次')
  t.eq(hintEmpty.split('主分类').length - 1, 1, '⑦ 「主分类」全提示段只出现一次（不重复堆提示）')
  t.ok(hintEmpty.includes('exp_recall'), '⑦ 提示段应仍含 exp_recall 用法')
  t.ok(hintEmpty.includes('共 0 条'), '⑦ 空库应如实写 0 条')
  t.eq(hintEmpty.split('\n').length, 1, '⑦ 空库瘦身档应只有一行')

  // 有记录但无 pending：仍 ≤130；条数如实。
  const recDir = newDir()
  for (const index of [1, 2, 3]) {
    recordOf(recDir).execute({ intent: `常态经验 ${index}`, action: `做法 ${index}`, outcome: 'success', typeName: '甲类' })
  }
  const hintRec = renderHintSlim({ dataDir: recDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintRec.length <= 130, `⑦ 常态库瘦身档应 ≤130 字符（实际 ${hintRec.length}）`)
  t.ok(hintRec.includes('共 3 条'), '⑦ 常态库应如实写 3 条')
  t.ok(!hintRec.includes('待判定'), '⑦ 无 pending 时不得出现待判定行')

  // 有 pending：既有预算 ≤320，且 pending 行带 id。
  const pendDir = newDir()
  const pend = recordOf(pendDir).execute({ intent: '提示段待判定：任务', action: '做法', typeName: '甲类' })
  const hintPending = renderHintSlim({ dataDir: pendDir, hintMode: 'slim', hintSkills: false }, 1400)
  t.ok(hintPending.includes('待判定 1 条'), '⑦ 有 pending 时应出待判定行')
  t.ok(hintPending.includes(pend.id), '⑦ 待判定行应带 id 便于 verdicts 回填')
  t.ok(hintPending.length <= 320, `⑦ 有 pending 的瘦身档应 ≤320 字符（既有预算，实际 ${hintPending.length}）`)

  // 默认入口 renderHint 未指定 hintMode 时也必须落瘦身档（≤130）且带 D1 句。
  const hintDefault = renderHint({ dataDir: newDir(), hintSkills: false }, 1400)
  t.ok(hintDefault.length <= 130, `⑦ 默认入口应落瘦身档（实际 ${hintDefault.length}）`)
  t.ok(hintDefault.includes(HINT_D1_SENTENCE), '⑦ 默认入口也应带 D1 定稿句')

  // 内核默认值三键仍在、取值正确、冻结、严格模式写入被拒。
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
  console.log(`    提示段：空库 ${hintEmpty.length} / 常态 ${hintRec.length} / 默认入口 ${hintDefault.length} 字符（≤130）；有 pending ${hintPending.length} 字符（≤320）`)
})

/** 某个键在 taskIndex 里指向的类型名（没有该键/索引缺失返回 null）。 */
function taskIndexTypeOf(dir, key) {
  const index = taskIndexOf(readManifest(dir))
  if (index === null || index === undefined) return null
  const raw = index[key]
  if (raw === undefined || raw === null) return null
  const typeId = String(raw).split(',')[0]
  const type = typesOf(dir).find((item) => item.id === typeId)
  return type === undefined ? null : type.name
}
/** 类型名 → typeId（找不到返回 null）。 */
function typeIdOf(dir, name) {
  const type = typesOf(dir).find((item) => item.name === name)
  return type === undefined ? null : type.id
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
