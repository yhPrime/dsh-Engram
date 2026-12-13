/**
 * 0.21.3 主分类口径 · 第 3 轮白盒（专攻 R1 新修复的实现细节）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1/D2/D3、§14 九项、§21.1、§22（实施记录）、§23（R1/R2 修复）。
 *
 * 与 R1/R2 白盒的分工：R1 钉「旧取值表达式 + 旧真值表」，R2 钉门槛/origin/typeWarning/
 * 快慢入口/shadow/配置合并/提示段；本轮只打 R1 修复（allowRetype + taskKeyHash/taskKeyOf +
 * GENERIC_TYPE_NAMES）的实现细节：
 *  ① allowRetype 真值表：显式同/异（已存在/新建）类型 → 跨类型就地改；未给/空串 → 继承旧类型走旧逻辑；
 *  ② taskKeyOf(intent, action) 与 upsertExperience 落库值同源：清洗 + 截断（500/2000，按码点不劈 emoji）
 *    后哈希一致；超长/emoji/控制字符/残渣清洗/500-501 边界各验一次；顺带证键分隔符与正文控制字符的碰撞
 *    「只多读、不误合并」；
 *  ③ 快路径(manifest+分片) 与真慢路径(老库单文件) 用同一个键命中同一条：id 不变、hits 累加、typeId 改对、
 *    旧类型的分片与 taskIndex 贡献被摘除；
 *  ④ 跨类型放宽不外溢：退休负样本 / 已被取代 / taskId 不同 / kind 不同 / stepIndex 不同 / 异号仍不合并
 *    （附「同类型成功会退休负样本」的正控，证明夹具本身有区分度）；
 *  ⑤ GENERIC_TYPE_NAMES 含「通用」：不新建类型、落未分类 + 定稿提示；并钉住「显式通用词重记已归属旧条」
 *    会就地重分类为未分类这一现状（观察项，不是放宽）；
 *  ⑥ 门槛范围与 routeCluster 入参契约并存：配置 0 回落 0.08（弱探针不归族、强探针仍归族），
 *    函数入参 minScore:0 仍合法；-1/NaN 入参仍回落 0.17；
 *  ⑦ 合并后 verdict/pending/verdicts 与 usage 行字段不丢（快路径 pending→decided、慢路径 verdicts 回填同号合并、
 *    异号不吞负样本）；
 *  ⑧ 回执自洽性（本轮新角度，预期红）：重记不带 typeName 时回执 typeWarning 与落库 typeName 必须一致；
 *    快/慢路径新建类型的 typeCreated 必须一致。这两条是本轮白盒找到的缺陷证据。
 *
 * 只测不改：不改内核、不改既有断言、不改既有用例。未 commit / push / install / 重启。
 * Run: node kernel/tests/iter-0213-r3-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, taskKeyOf } from '../store.js'
import { manifestPath, taskKeyHash, taskIndexOf } from '../shard-store.js'
import { AUTO_ROUTE_MIN_SCORE, ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

/**
 * 单条用例：不再「第一个断言抛就中断」，而是把所有失败攒下来一起报。
 * 这样 R3 找缺陷时，同一条用例里其余的判据也能跑完并留证据。
 */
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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-0213-r3-wb-'))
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
/** 计划书 §0.1 D1 定稿的缺省回执原文。 */
const D1_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/

/** 快路径夹具：manifest + 分片都在；同一个 intent+action 先归「甲类」。 */
function seedTypedRecord(intent = '白盒探针：同一做法', action = '同一做法', typeName = '甲类') {
  const dir = newDir()
  const out = recordOf(dir).execute({ intent, action, outcome: 'success', typeName })
  return { dir, out }
}
/** 真慢路径夹具：只留 exp-lib.json（没有 manifest / 分片），保证开场没有快路径缓存。 */
function slowPathCopyOf(sourceDir) {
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

/* ------------------------------------------------------------------ */
/* ① allowRetype 真值表                                               */
/* ------------------------------------------------------------------ */
await runCase('① allowRetype 真值表：显式=跨类型就地改；未给/空串=继承旧类型走旧逻辑', async (t) => {
  const table = []

  // A. 显式给同一个已存在类型：合并，类型不变（跨类型放行不改变同类型路径）。
  {
    const { dir, out: first } = seedTypedRecord()
    const again = recordOf(dir).execute({ intent: '白盒探针：同一做法', action: '同一做法', outcome: 'success', typeName: '甲类' })
    t.eq(again.action, 'updated', 'A 同类型：应为 updated')
    t.eq(again.id, first.id, 'A 同类型：id 应不变')
    t.eq(again.hits, 2, 'A 同类型：hits 应累加')
    t.eq(again.typeName, '甲类', 'A 同类型：类型不变')
    t.eq(rowsOf(dir).length, 1, 'A 同类型：不应新增行')
    table.push(`同类型→${again.action}/hits${again.hits}/type=${again.typeName}`)
  }

  // B. 显式给另一个「已存在」类型：跨类型就地改，不新建类型。
  {
    const { dir, out: first } = seedTypedRecord()
    recordOf(dir).execute({ intent: '另一个意图：用来先建乙类', action: '另一做法', outcome: 'success', typeName: '乙类' })
    const beforeTypes = typesOf(dir).length
    const again = recordOf(dir).execute({ intent: '白盒探针：同一做法', action: '同一做法', outcome: 'success', typeName: '乙类' })
    t.eq(again.action, 'updated', 'B 跨到已存在类型：应为 updated（就地改类型）')
    t.eq(again.id, first.id, 'B：id 应不变')
    t.eq(again.hits, 2, 'B：hits 应累加')
    t.eq(again.typeName, '乙类', 'B：类型应改成乙类')
    t.eq(again.typeCreated, undefined, 'B：复用已有类型不该报 typeCreated')
    t.eq(typesOf(dir).length, beforeTypes, 'B：不该新建类型')
    const row = rowsOf(dir).find((item) => item.id === first.id)
    t.eq(row.typeName, '乙类', 'B：落库 typeName 应为乙类')
    t.eq(row.typeId, typeIdOf(dir, '乙类'), 'B：落库 typeId 应指向乙类')
    t.eq(rowsOf(dir).length, 2, 'B：行数 = 老条（已改类型）+ 建乙类那条')
    table.push(`跨到已存在类型→${again.action}/hits${again.hits}/type=${again.typeName}`)
  }

  // C. 显式给一个全新类型：跨类型就地改 + 建类型。
  {
    const { dir, out: first } = seedTypedRecord()
    const again = recordOf(dir).execute({ intent: '白盒探针：同一做法', action: '同一做法', outcome: 'success', typeName: '乙类新' })
    t.eq(again.action, 'updated', 'C 跨到新类型：应为 updated')
    t.eq(again.id, first.id, 'C：id 应不变')
    t.eq(again.hits, 2, 'C：hits 应累加')
    t.eq(again.typeName, '乙类新', 'C：类型应为乙类新')
    t.ok(typeIdOf(dir, '乙类新') !== null, 'C：应真的建出乙类新')
    t.eq(rowsOf(dir).length, 1, 'C：不应新增行（只改老条）')
    t.eq(rowsOf(dir)[0].typeName, '乙类新', 'C：落库类型应为乙类新')
    table.push(`跨到新类型→${again.action}/hits${again.hits}/type=${again.typeName}`)
  }

  // D. 完全不给 typeName：走 0.13 的「继承旧条类型」，仍按旧逻辑合并。
  {
    const { dir, out: first } = seedTypedRecord()
    const again = recordOf(dir).execute({ intent: '白盒探针：同一做法', action: '同一做法', outcome: 'success' })
    const row = rowsOf(dir).find((item) => item.id === first.id)
    t.eq(again.action, 'updated', 'D 未给类型：应继承旧类型并就地合并')
    t.eq(again.id, first.id, 'D：id 应不变')
    t.eq(again.hits, 2, 'D：hits 应累加')
    t.eq(again.typeName, '甲类', 'D：继承来的类型应是甲类')
    t.eq(again.typeName, row.typeName, 'D：回执 typeName 必须等于落库 typeName')
    t.eq(rowsOf(dir).length, 1, 'D：不应新增行')
    table.push(`未给类型→继承${again.typeName}/${again.action}/hits${again.hits}（回执 warning=${JSON.stringify(again.typeWarning)}）`)
  }

  // E. 给空串 / 纯空白：tools 的 typeNameGiven 判定为「没给」，与 D 同路。
  for (const value of ['', '   ']) {
    const label = value === '' ? "''" : "'   '"
    const { dir, out: first } = seedTypedRecord()
    const again = recordOf(dir).execute({ intent: '白盒探针：同一做法', action: '同一做法', outcome: 'success', typeName: value })
    t.eq(again.action, 'updated', `E ${label}：应视为没给类型并继承旧类型`)
    t.eq(again.id, first.id, `E ${label}：id 应不变`)
    t.eq(again.typeName, '甲类', `E ${label}：应继承甲类`)
    t.eq(rowsOf(dir).length, 1, `E ${label}：不应新增行`)
    table.push(`空类型${label}→继承${again.typeName}/${again.action}`)
  }

  // F. 显式给「通用词」（未分类的解析结果）：allowRetype 仍为真，旧条会被重分类回未分类。
  //    这是 R1 修复的直接推论（显式 typeName 一律当字段更新），本轮钉住现状，观察项见报告 §3.2。
  {
    const { dir, out: first } = seedTypedRecord()
    const again = recordOf(dir).execute({ intent: '白盒探针：同一做法', action: '同一做法', outcome: 'success', typeName: '其他' })
    t.eq(again.action, 'updated', 'F 显式通用词：仍按显式类型就地更新')
    t.eq(again.id, first.id, 'F：id 应不变')
    t.eq(again.typeName, '未分类', 'F：显式通用词应落未分类')
    t.eq(rowsOf(dir).length, 1, 'F：不应新增行')
    t.ok(!typesOf(dir).some((item) => item.name === '其他'), 'F：不该建「其他」类型')
    table.push(`显式通用词→${again.action}/重分类为${again.typeName}`)
  }

  console.log(`    真值表：${table.join('；')}`)
})

/* ------------------------------------------------------------------ */
/* ② taskKeyOf 与落库值同源（清洗 + 截断）                              */
/* ------------------------------------------------------------------ */
await runCase('② taskKeyOf 与 upsertExperience 落库值同源：清洗/截断（500/2000 码点）后哈希一致', async (t) => {
  /**
   * 记录一条，然后验证：
   *  - taskKeyOf(原始入参) === taskKeyHash(落库 intent, 落库 action)（键与落库值同源）；
   *  - manifest.taskIndex 里确实有这个键（快路径定位得到）；
   *  - 落库值里没有孤立代理项（按码点截断，不劈 emoji）。
   */
  const verify = (label, args) => {
    const dir = newDir()
    const out = recordOf(dir).execute({ ...args, outcome: 'success', typeName: '甲类' })
    const row = rowsOf(dir).find((item) => item.id === out.id)
    const key = taskKeyOf(args.intent, args.action)
    const storedKey = taskKeyHash(row.intent, row.action)
    const index = taskIndexOf(readManifest(dir))
    t.ok(key !== '', `${label}：前置——键不该为空（intent 非空）`)
    t.eq(storedKey, key, `${label}：键必须与落库值同源（清洗+截断后哈希一致）`)
    t.ok(index !== null && typeof index[key] === 'string', `${label}：manifest.taskIndex 应能按该键定位到旧条，实际 ${JSON.stringify(index)}`)
    t.eq(index[key], row.typeId, `${label}：索引值应指向该行 typeId`)
    t.ok(!LONE_SURROGATE.test(row.intent), `${label}：落库 intent 不得含孤立代理项`)
    t.ok(!LONE_SURROGATE.test(row.action), `${label}：落库 action 不得含孤立代理项`)
    return { dir, row, key, out }
  }

  // ②-1 超长 intent（1200 码点）：截到 500 码点、以 … 收尾；原始串直接哈希与键不同（证明截断参与口径）。
  {
    const rawIntent = '验收：' + '长'.repeat(1200)
    const { row, key } = verify('超长 intent', { intent: rawIntent, action: '做法' })
    t.eq(Array.from(row.intent).length, 500, '超长 intent：落库应为 500 码点（499 + …）')
    t.ok(row.intent.endsWith('…'), '超长 intent：应以 … 收尾')
    t.ok(taskKeyHash(rawIntent, '做法') !== key, '超长 intent：直接哈希原始串必须与键不同（截断真参与）')
    t.ok(row.intent.startsWith('验收：'), '超长 intent：前缀应保留')
    console.log(`    超长 intent：落库 ${Array.from(row.intent).length} 码点 / ${row.intent.length} UTF-16`)
  }

  // ②-2 超长 action（2600 码点）：按 2000 码点截断。
  {
    const rawAction = '做法' + '字'.repeat(2600)
    const { row, key } = verify('超长 action', { intent: '任务意图', action: rawAction })
    t.eq(Array.from(row.action).length, 2000, '超长 action：落库应为 2000 码点')
    t.ok(row.action.endsWith('…'), '超长 action：应以 … 收尾')
    t.ok(taskKeyHash('任务意图', rawAction) !== key, '超长 action：原始串直接哈希必须与键不同')
    console.log(`    超长 action：落库 ${Array.from(row.action).length} 码点`)
  }

  // ②-3 emoji 密集（600 个 emoji = 1200 UTF-16）：按码点截断，不得劈出孤立代理项。
  {
    const rawIntent = '验收：' + '😀'.repeat(600)
    const { row, key } = verify('emoji intent', { intent: rawIntent, action: '做法' })
    t.eq(Array.from(row.intent).length, 500, 'emoji：落库应为 500 码点')
    t.ok(row.intent.endsWith('…'), 'emoji：应以 … 收尾')
    t.ok(taskKeyHash(rawIntent, '做法') !== key, 'emoji：原始串直接哈希必须与键不同')
    console.log(`    emoji：落库 ${Array.from(row.intent).length} 码点 / ${row.intent.length} UTF-16，无孤立代理项`)
  }

  // ②-4 控制字符：sanitizeField 只做恢复性清洗，控制字符原样保留 → 键仍同源。
  {
    const rawIntent = '控制字符\u0000\u0001\u0007\u001b探针'
    const { row, key } = verify('控制字符', { intent: rawIntent, action: '控制做法' })
    t.ok(row.intent.includes('\u0000') && row.intent.includes('\u001b'), '控制字符：应原样保留（清洗不删正文控制字符）')
    console.log(`    控制字符：落库=${JSON.stringify(row.intent)}，键同源=${row.intent !== '' && key.length === 16}`)
  }

  // ②-5 残渣清洗（</note> 去掉、<parameter … 之后截掉）：先清洗再哈希，键与落库值一致。
  {
    const rawIntent = '验收</note>：清残渣'
    const rawAction = '做法<parameter name="type">甲类'
    const { row, key } = verify('残渣清洗', { intent: rawIntent, action: rawAction })
    t.eq(row.intent, '验收：清残渣', '残渣清洗：intent 应去掉 </note> 并 trim')
    t.eq(row.action, '做法', '残渣清洗：action 应在 <parameter 处截断')
    t.ok(taskKeyHash(rawIntent, rawAction) !== key, '残渣清洗：原始串直接哈希必须与键不同')
    console.log(`    残渣清洗：intent=${JSON.stringify(row.intent)} action=${JSON.stringify(row.action)}`)
  }

  // ②-6 截断边界：500 码点 BMP 不截断；501 码点截到 500 且以 … 收尾。
  {
    const exact = '验'.repeat(500)
    const over = '验'.repeat(501)
    const dirExact = newDir()
    recordOf(dirExact).execute({ intent: exact, action: '做法', outcome: 'success', typeName: '甲类' })
    const rowExact = rowsOf(dirExact)[0]
    t.eq(rowExact.intent, exact, '边界：恰好 500 码点不应被截断')
    t.ok(!rowExact.intent.endsWith('…'), '边界：500 码点不应带 …')
    const dirOver = newDir()
    recordOf(dirOver).execute({ intent: over, action: '做法', outcome: 'success', typeName: '甲类' })
    const rowOver = rowsOf(dirOver)[0]
    t.eq(Array.from(rowOver.intent).length, 500, '边界：501 码点应截到 500')
    t.ok(rowOver.intent.endsWith('…'), '边界：501 码点应带 …')
    t.eq(taskKeyOf(over, '做法'), taskKeyHash(rowOver.intent, rowOver.action), '边界：501 码点的键仍与落库值同源')
    console.log('    截断边界：500 码点原样 / 501 码点截到 500 + …')
  }

  // ②-7 键分隔符与正文控制字符的碰撞：taskKeyHash 用 \0 分隔 intent/action，
  //      intent 里也能含 \0 → 两对不同 (intent, action) 可算出同一个键。键只用于**定位**旧条，
  //      真正是否合并仍由 actionKey/kind/taskId/state 相似度决定，所以碰撞只多读分片、不得误合并。
  {
    const intentA = 'A\u0000b'
    const actionA = 'c'
    const intentB = 'A'
    const actionB = 'b\u0000c'
    t.eq(taskKeyOf(intentA, actionA), taskKeyOf(intentB, actionB), '前置：两对 (intent, action) 确实撞同一个键')
    const dirA = newDir()
    const a = recordOf(dirA).execute({ intent: intentA, action: actionA, outcome: 'success', typeName: '甲类' })
    const b = recordOf(dirA).execute({ intent: intentB, action: actionB, outcome: 'success', typeName: '乙类' })
    t.eq(b.action, 'added', '键碰撞：不同 intent/action 不得因撞键被合并')
    t.ok(b.id !== a.id, '键碰撞：应是两条不同的行')
    const rowA = rowsOf(dirA).find((item) => item.id === a.id)
    t.eq(rowA.typeName, '甲类', '键碰撞：旧的 A/b 行类型不得被改')
    t.eq(rowA.hits, 1, '键碰撞：旧的 A/b 行 hits 不得被累加')
    console.log('    键碰撞：\\0 分隔符可撞键，但只多读分片、不误合并（已实测两条独立行）')
  }
})

/* ------------------------------------------------------------------ */
/* ③ 快路径 / 慢路径用同一个键命中同一条                                */
/* ------------------------------------------------------------------ */
await runCase('③ 快路径与真慢路径同一个键命中同一条：id 不变、hits 累加、typeId 改对、索引摘旧', async (t) => {
  const INTENT = '白盒探针：快慢路径同键'
  const ACTION = '同一做法'
  const base = seedTypedRecord(INTENT, ACTION, '甲类')
  const oldTypeId = typeIdOf(base.dir, '甲类')
  const oldRowId = base.out.id
  const key = taskKeyOf(INTENT, ACTION)

  const fastDir = copyDir(base.dir)
  const slowDir = slowPathCopyOf(base.dir)
  t.ok(fs.existsSync(manifestPath(fastDir)) && !fs.existsSync(path.join(fastDir, 'exp-lib.json')), '前置：快路径夹具应有 manifest、无单文件全量库')
  t.eq(readManifest(slowDir), null, '前置：慢路径夹具开场没有 manifest')
  // 快路径开工前，索引里这个键挂的必须是旧类型（否则本用例测不到「跨类型定位」）。
  t.eq(taskIndexOf(readManifest(fastDir))[key], oldTypeId, '前置：快路径 taskIndex 的键应指向甲类')

  const fastOut = recordOf(fastDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '乙类' })
  const slowOut = recordOf(slowDir).execute({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '乙类' })

  const fastRow = rowsOf(fastDir).find((item) => item.id === oldRowId)
  const slowRow = rowsOf(slowDir).find((item) => item.id === oldRowId)

  // 两条路径都要「命中同一条旧条」，不是新开。
  t.eq(fastOut.action, 'updated', '快路径：应 updated（命中旧条）')
  t.eq(slowOut.action, 'updated', '慢路径：应 updated（命中旧条）')
  t.eq(fastOut.id, oldRowId, '快路径：id 应保持旧条 id')
  t.eq(slowOut.id, oldRowId, '慢路径：id 应保持旧条 id')
  t.eq(fastOut.hits, 2, '快路径：hits 应累加到 2')
  t.eq(slowOut.hits, 2, '慢路径：hits 应累加到 2')
  t.eq(fastOut.typeName, '乙类', '快路径：typeName 应改成乙类')
  t.eq(slowOut.typeName, '乙类', '慢路径：typeName 应改成乙类')
  t.eq(rowsOf(fastDir).length, 1, '快路径：不应新增行')
  t.eq(rowsOf(slowDir).length, 1, '慢路径：不应新增行')
  t.ok(fastRow !== undefined && slowRow !== undefined, '两条路径都应能读到同一 id 的行')
  t.eq(fastRow.typeId, slowRow.typeId, '快/慢路径落库 typeId 必须一致')
  t.eq(fastRow.typeId, typeIdOf(fastDir, '乙类'), '快路径：typeId 应指向乙类')
  t.eq(slowRow.typeId, typeIdOf(slowDir, '乙类'), '慢路径：typeId 应指向乙类')
  t.eq(fastRow.hits, slowRow.hits, '快/慢路径 hits 必须一致')
  t.eq(fastRow.intent, INTENT, '落库 intent 应等于入参（未触发截断）')
  t.eq(taskKeyOf(fastRow.intent, fastRow.action), key, '快路径：落库值重算键应仍等于同一个键')
  t.eq(taskKeyOf(slowRow.intent, slowRow.action), key, '慢路径：落库值重算键应仍等于同一个键')

  // 索引迁移：旧类型（甲类）对这个键的贡献必须被摘掉，否则下一次跨类型定位还会读到甲类分片。
  const newTypeId = typeIdOf(fastDir, '乙类')
  t.eq(taskIndexOf(readManifest(fastDir))[key], newTypeId, '快路径：索引键应改指向乙类（甲类贡献摘除）')
  t.eq(taskIndexOf(readManifest(slowDir))[key], newTypeId, '慢路径：写盘后索引键应指向乙类')
  t.eq(typeIdOf(slowDir, '乙类'), newTypeId, '快/慢路径建出的乙类 typeId 应相同（名字派生）')
  console.log(`    快路径=${JSON.stringify({ op: fastOut.action, id: fastOut.id, hits: fastOut.hits, type: fastOut.typeName })}`)
  console.log(`    慢路径=${JSON.stringify({ op: slowOut.action, id: slowOut.id, hits: slowOut.hits, type: slowOut.typeName })}`)
  console.log(`    键=${key}；索引：甲类(${oldTypeId}) → 乙类(${newTypeId})`)
})

/* ------------------------------------------------------------------ */
/* ④ 跨类型放宽不外溢                                                   */
/* ------------------------------------------------------------------ */
await runCase('④ 跨类型放宽不外溢：退休负样本/已被取代/taskId/kind/stepIndex/异号仍不合并', async (t) => {
  // ④-1 退休负样本：失败条在甲类，成功后带乙类重记 → 新开一条，且不得退休别人类型下的负样本。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const neg = rec.execute({ intent: '白盒探针：负样本退休', action: '同一做法', outcome: 'failed', typeName: '甲类' })
    const pos = rec.execute({ intent: '白盒探针：负样本退休', action: '同一做法', outcome: 'success', typeName: '乙类' })
    const rows = rowsOf(dir)
    const negRow = rows.find((item) => item.id === neg.id)
    t.eq(pos.action, 'added', '退休负样本：跨类型成功应新开一条，不得就地合并')
    t.ok(pos.id !== neg.id, '退休负样本：id 应不同')
    t.eq(pos.retired, undefined, '退休负样本：跨类型时不得退休别的类型下的负样本（retired 回执应为空）')
    t.eq(negRow.retired_at, undefined, '退休负样本：负样本行不得被标 retired_at')
    t.eq(negRow.typeName, '甲类', '退休负样本：负样本类型不得被改')
    t.eq(negRow.hits, 1, '退休负样本：负样本 hits 不得被改')
    t.eq(rows.length, 2, '退休负样本：应留下 2 条（正/负对照）')
  }

  // ④-2 正控：同类型成功必须能退休负样本——证明夹具确实具备「退休」能力，④-1 的「不退休」有区分度。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const neg = rec.execute({ intent: '白盒探针：退休正控', action: '同做法', outcome: 'failed', typeName: '甲类' })
    const pos = rec.execute({ intent: '白盒探针：退休正控', action: '同做法', outcome: 'success', typeName: '甲类' })
    const negRow = rowsOf(dir).find((item) => item.id === neg.id)
    t.eq(pos.action, 'added', '退休正控：异号仍新开一条（正负对照都留着）')
    t.ok(Array.isArray(pos.retired) && pos.retired.includes(neg.id), `退休正控：同类型成功应退休负样本，实际 retired=${JSON.stringify(pos.retired)}`)
    t.ok(typeof negRow.retired_at === 'string' && negRow.retired_at !== '', '退休正控：负样本行应被标 retired_at')
  }

  // ④-3 已被取代条：不能因为显式给了新类型就复活/更新它（活性集合仍是可见条）。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const first = rec.execute({ intent: '白盒探针：被取代条', action: '做法甲', outcome: 'success', typeName: '甲类' })
    const second = rec.execute({ intent: '白盒探针：被取代条', action: '做法乙', outcome: 'success', typeName: '甲类' })
    t.eq(second.action, 'superseded', '前置：不同做法应取代旧做法')
    t.eq(second.supersededId, first.id, '前置：supersededId 应指向做法甲')
    const retype = rec.execute({ intent: '白盒探针：被取代条', action: '做法甲', outcome: 'success', typeName: '乙类' })
    const rows = rowsOf(dir)
    const firstRow = rows.find((item) => item.id === first.id)
    t.eq(retype.action, 'added', '已被取代条：跨类型重记不得更新已隐藏行，应新开')
    t.ok(retype.id !== first.id, '已被取代条：id 应不同')
    t.eq(rows.length, 3, '已被取代条：行数应为 2 老 + 1 新')
    t.eq(firstRow.typeName, '甲类', '已被取代条：被取代行的类型不得被改')
    t.eq(firstRow.hits, 1, '已被取代条：被取代行 hits 不得被改')
    t.ok(typeof firstRow.superseded_by === 'string' && firstRow.superseded_by !== '', '已被取代条：取代指针应保持')
  }

  // ④-4 结构三关（同类型，隔离出「类型之外的门仍然生效」）：taskId / kind / stepIndex。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step1 = rec.execute({ intent: '白盒探针：结构门', action: '一步做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 1 })
    const otherTask = rec.execute({ intent: '白盒探针：结构门', action: '一步做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T2', stepIndex: 1 })
    const otherKind = rec.execute({ intent: '白盒探针：结构门', action: '一步做法', outcome: 'success', typeName: '甲类', kind: 'task' })
    const otherIndex = rec.execute({ intent: '白盒探针：结构门', action: '一步做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 2 })
    t.eq(otherTask.action, 'added', 'taskId 不同：不得合并')
    t.eq(otherKind.action, 'added', 'kind 不同：不得合并')
    t.eq(otherIndex.action, 'added', 'stepIndex 不同：不得合并')
    const ids = [step1.id, otherTask.id, otherKind.id, otherIndex.id]
    t.eq(new Set(ids).size, 4, '结构三关：应是 4 条独立行')
    t.eq(rowsOf(dir).length, 4, '结构三关：落库应有 4 条')
    t.eq(rowsOf(dir).find((item) => item.id === step1.id).hits, 1, '结构三关：原 step1 的 hits 不得被改')
  }

  // ④-5 结构门 + 跨类型同时成立：放宽类型也不能越过 taskId/kind/stepIndex。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const step1 = rec.execute({ intent: '白盒探针：复合门', action: '一步做法', outcome: 'success', typeName: '甲类', kind: 'step', taskId: 'T1', stepIndex: 1 })
    const crossTask = rec.execute({ intent: '白盒探针：复合门', action: '一步做法', outcome: 'success', typeName: '乙类', kind: 'step', taskId: 'T9', stepIndex: 1 })
    const crossIndex = rec.execute({ intent: '白盒探针：复合门', action: '一步做法', outcome: 'success', typeName: '乙类', kind: 'step', taskId: 'T1', stepIndex: 9 })
    t.eq(crossTask.action, 'added', '复合门：跨类型 + taskId 不同仍不得合并')
    t.eq(crossIndex.action, 'added', '复合门：跨类型 + stepIndex 不同仍不得合并')
    t.eq(rowsOf(dir).length, 3, '复合门：应有 3 条')
    t.eq(rowsOf(dir).find((item) => item.id === step1.id).typeName, '甲类', '复合门：原行类型不得被改')
  }

  // ④-6 异号（结果翻转）：跨类型 + 正负翻转仍不得合并，否则负样本会被成功覆盖。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const failed = rec.execute({ intent: '白盒探针：异号', action: '同一做法', outcome: 'failed', typeName: '甲类' })
    const success = rec.execute({ intent: '白盒探针：异号', action: '同一做法', outcome: 'success', typeName: '乙类' })
    const failedRow = rowsOf(dir).find((item) => item.id === failed.id)
    t.eq(success.action, 'added', '异号：跨类型 + 正负翻转应新开一条')
    t.eq(failedRow.hits, 1, '异号：失败行 hits 不得被改')
    t.eq(failedRow.outcome, 'failed', '异号：失败行 outcome 不得被改成 success')
    t.ok(Number(failedRow.G) < 0, '异号：失败行 G 仍应为负')
  }
})

/* ------------------------------------------------------------------ */
/* ⑤ GENERIC_TYPE_NAMES 含「通用」                                      */
/* ------------------------------------------------------------------ */
await runCase('⑤ GENERIC_TYPE_NAMES 含「通用」：落未分类 + 定稿提示 + 不新建类型（含重记重分类）', async (t) => {
  // ⑤-1 空库给「通用」：不建类型、落未分类、给 D1 定稿回执。
  {
    const dir = newDir()
    const out = recordOf(dir).execute({ intent: '白盒探针：通用词', action: '做法', outcome: 'success', typeName: '通用' })
    t.eq(out.typeName, '未分类', '通用：应落未分类')
    t.eq(out.typeWarning, D1_WARNING, '通用：应给 §0.1 D1 定稿提示')
    t.eq(out.typeCreated, undefined, '通用：不应报建类型')
    t.eq(out.typeMergedInto, undefined, '通用：不应并到别的类型')
    t.ok(!typesOf(dir).some((item) => item.name === '通用'), '通用：类型表里不得出现「通用」')
    t.eq(typesOf(dir).length, 1, '通用：类型表只应有系统「未分类」')
    t.eq(rowsOf(dir).length, 1, '通用：应正常记下这一条')
    t.eq(rowsOf(dir)[0].typeName, '未分类', '通用：落库类型应为未分类')
  }

  // ⑤-2 带空白/换行的「通用」：归一后仍是通用词（normalizeTypeName trim），同样不建类型。
  for (const value of ['  通用  ', '通用\n']) {
    const dir = newDir()
    const out = recordOf(dir).execute({ intent: '白盒探针：通用词空白', action: `做法 ${value.trim()}`, outcome: 'success', typeName: value })
    t.eq(out.typeName, '未分类', `通用(${JSON.stringify(value)})：应落未分类`)
    t.eq(out.typeWarning, D1_WARNING, `通用(${JSON.stringify(value)})：应给定稿提示`)
    t.ok(!typesOf(dir).some((item) => item.name === '通用'), `通用(${JSON.stringify(value)})：不得建出类型`)
  }

  // ⑤-3 已归属旧条 + 显式「通用」重记：R1 修复让显式类型一律当字段更新 → 旧条被重分类回未分类。
  //     本轮钉住现状（结论见报告 §3.2 观察项）：不新建「通用」类型，但确实会改掉旧条的分类。
  {
    const { dir, out: first } = seedTypedRecord('白盒探针：通用重分类', '同一做法', '甲类')
    const beforeTypes = typesOf(dir).length
    const out = recordOf(dir).execute({ intent: '白盒探针：通用重分类', action: '同一做法', outcome: 'success', typeName: '通用' })
    t.eq(out.typeName, '未分类', '通用重记：回执应为未分类')
    t.eq(out.typeWarning, D1_WARNING, '通用重记：应给定稿提示')
    t.ok(!typesOf(dir).some((item) => item.name === '通用'), '通用重记：不得新建「通用」类型')
    t.eq(typesOf(dir).length, beforeTypes, '通用重记：类型数量不变')
    t.eq(out.id, first.id, '通用重记：应就地更新旧条')
    t.eq(rowsOf(dir).length, 1, '通用重记：不应新增行')
    t.eq(rowsOf(dir)[0].typeName, '未分类', '通用重记：旧条落库类型被改为未分类（现状）')
  }
  console.log('    通用：三种写法均落未分类 + D1 提示 + 零新建；显式通用重记会把旧条就地重分类为未分类（观察项）')
})

/* ------------------------------------------------------------------ */
/* ⑥ 门槛范围与 routeCluster 入参契约并存                               */
/* ------------------------------------------------------------------ */
await runCase('⑥ 门槛范围：配置 0 回落 0.08（不归族），routeCluster 入参 0 仍合法（归族）', async (t) => {
  // 模板：一个真实簇「测试迭代」+ 两个探针（强 > 0.08、弱 ∈ (0, 0.08)）。
  const templateDir = newDir()
  const seedRecord = recordOf(templateDir)
  for (const index of [1, 2, 3]) {
    seedRecord.execute({
      intent: `黑盒测试第 ${index} 轮：技能复用回执`,
      action: '只走工具入口调用，断言回执三态与 usage 契约',
      outcome: 'success',
      typeName: '测试迭代',
      context: ['代码', '校验'],
    })
  }
  const STRONG = '黑盒测试：技能复用回执'
  const WEAK = '技能复用回执'
  const store = readStore(templateDir)
  t.eq(AUTO_ROUTE_MIN_SCORE, 0.08, 'cluster.js 的 AUTO_ROUTE_MIN_SCORE 必须是 0.08')
  const strongScore = Number(routeCluster(store, STRONG).score)
  const weakScore = Number(routeCluster(store, WEAK).score)
  t.ok(strongScore > 0.08, `前置：强探针分数应 > 0.08，实际 ${strongScore}`)
  t.ok(strongScore < ROUTE_MIN_SCORE, `前置：强探针分数应 < ${ROUTE_MIN_SCORE}（否则「配置 0 没回落 0.17」不可区分），实际 ${strongScore}`)
  t.ok(weakScore > 0 && weakScore < 0.08, `前置：弱探针分数应落在 (0, 0.08)，实际 ${weakScore}`)

  // ⑥-1 函数入参 minScore: 0 仍合法：弱探针（0 < score < 0.08）在 minScore 0 下必须命中。
  const zeroFn = routeCluster(store, WEAK, { minScore: 0 })
  t.eq(zeroFn.fallback, false, 'routeCluster(minScore:0)：应归族（0 是既定合法契约）')
  t.eq(Number(zeroFn.score), weakScore, 'routeCluster(minScore:0)：分数应与默认调用一致')

  // ⑥-2 配置 0：入口校验只认 (0,1] → 回落 0.08，弱探针不归族（若 0 被采信则会归族）。
  const weakDir = copyDir(templateDir)
  const weakOut = recordOf(weakDir, { autoRouteMinScore: 0 }).execute({ intent: WEAK, action: '弱探针：配置 0', outcome: 'unknown', origin: 'auto' })
  t.eq(weakOut.typeName, '未分类', '配置 0 + 弱探针：应落未分类（证明门槛没被当成 0）')
  t.eq(weakOut.routedCluster, undefined, '配置 0 + 弱探针：不该归族')
  t.eq(weakOut.typeWarning, undefined, '配置 0 + 弱探针：自动记录不落族也不出补 typeName 回执')

  // ⑥-3 配置 0 下强探针仍归族：回落值必须 ≤ 强探针分数（同时强探针 < 0.17，排除「回落 0.17」）。
  const strongDir = copyDir(templateDir)
  const strongOut = recordOf(strongDir, { autoRouteMinScore: 0 }).execute({ intent: STRONG, action: '强探针：配置 0', outcome: 'unknown', origin: 'auto' })
  t.ok(strongOut.routedCluster !== undefined, '配置 0 + 强探针：应归族（回落门槛 ≤ 分数）')
  t.eq(strongOut.typeName, '测试迭代', '配置 0 + 强探针：应归到测试迭代')
  t.ok(Number(strongOut.routedCluster.score) > 0.08, '配置 0 + 强探针：回执分数应 > 0.08')

  // ⑥-4 低但合法的正门槛（0.0001）必须生效：证明 ⑥-2 的「不归族」来自校验回落，不是路由被关掉。
  const lowDir = copyDir(templateDir)
  const lowOut = recordOf(lowDir, { autoRouteMinScore: 0.0001 }).execute({ intent: WEAK, action: '弱探针：合法低门槛', outcome: 'unknown', origin: 'auto' })
  t.ok(lowOut.routedCluster !== undefined, '门槛 0.0001：弱探针应归族')
  t.eq(lowOut.typeName, '测试迭代', '门槛 0.0001：应归到测试迭代')

  // ⑥-5 函数入参仍是「有限且 ≥0」才合法：-1 / NaN 回落 0.17。
  const negative = routeCluster(store, STRONG, { minScore: -1 })
  const nan = routeCluster(store, STRONG, { minScore: NaN })
  t.eq(negative.fallback, true, 'routeCluster(minScore:-1)：应回落 0.17 并 fallback')
  t.eq(nan.fallback, true, 'routeCluster(minScore:NaN)：应回落 0.17 并 fallback')
  t.eq(Number(negative.score), strongScore, 'routeCluster(minScore:-1)：回执分数仍应是探针分数')
  t.eq(Number(nan.score), strongScore, 'routeCluster(minScore:NaN)：回执分数仍应是探针分数')
  console.log(`    探针分数：强=${strongScore} 弱=${weakScore}；routeCluster(0)=归族；配置 0 → 弱不归族、强归族；门槛 0.0001 弱归族；-1/NaN 回落 0.17`)
})

/* ------------------------------------------------------------------ */
/* ⑦ 合并后 verdict/pending/verdicts 与 usage 行字段不丢                */
/* ------------------------------------------------------------------ */
await runCase('⑦ 跨类型合并后 verdict/pending/verdicts 与 usage 行字段不丢（含异号不吞负样本）', async (t) => {
  // ⑦-1 快路径：pending 旧条被跨类型重记合并 → pending→decided，回执仍带其它 pending，usage 行字段齐全。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const pendingA = rec.execute({ intent: '白盒探针：待判定甲', action: '做法甲', typeName: '甲类' })
    const pendingB = rec.execute({ intent: '白盒探针：待判定乙', action: '做法乙', typeName: '甲类' })
    t.eq(pendingA.verdict, 'pending', '前置：第一条应挂 pending')
    t.eq(pendingB.verdict, 'pending', '前置：第二条应挂 pending')
    const merged = rec.execute({ intent: '白盒探针：待判定甲', action: '做法甲', outcome: 'success', typeName: '乙类' })
    const row = rowsOf(dir).find((item) => item.id === pendingA.id)
    t.eq(merged.action, 'updated', '⑦-1：跨类型合并应为 updated')
    t.eq(merged.id, pendingA.id, '⑦-1：id 应保持')
    t.eq(merged.hits, 2, '⑦-1：hits 应累加')
    t.eq(merged.verdict, 'decided', '⑦-1：回执 verdict 应为 decided')
    t.eq(merged.typeName, '乙类', '⑦-1：回执类型应为乙类')
    t.ok(Array.isArray(merged.pending) && merged.pending.some((item) => item.id === pendingB.id), '⑦-1：回执 pending 仍应列出另一条待判定（字段不丢）')
    t.eq(row.verdict, 'decided', '⑦-1：落库 verdict 应改为 decided')
    t.ok(typeof row.verdictAt === 'string' && row.verdictAt !== '', '⑦-1：落库 verdictAt 应补齐')
    t.eq(row.decidedBy, 'model', '⑦-1：落库 decidedBy 应为 model')
    t.eq(row.hits, 2, '⑦-1：落库 hits 应为 2')
    t.eq(row.typeName, '乙类', '⑦-1：落库类型应为乙类')
    t.eq(row.G, 0.8, '⑦-1：落库 G 应为成功回报')
    t.eq(row.outcome, 'success', '⑦-1：落库 outcome 应为 success')
    t.ok(typeof row.taskId === 'string' && row.taskId !== '', '⑦-1：taskId 不得丢')
    t.ok(typeof row.registeredAt === 'string' && row.registeredAt !== '', '⑦-1：registeredAt 不得丢')
    const usageRows = readUsage(dir, 50).filter((item) => item.tool === 'engram_record')
    const last = usageRows[usageRows.length - 1]
    t.ok(last !== undefined, '⑦-1：应有 usage 行')
    t.eq(last.op, 'updated', '⑦-1 usage：op 应为 updated')
    t.eq(last.id, pendingA.id, '⑦-1 usage：id 应为被合并条')
    t.eq(last.hits, 2, '⑦-1 usage：hits 应为 2')
    t.eq(last.typeName, '乙类', '⑦-1 usage：typeName 应为乙类')
    t.eq(last.verdict, 'decided', '⑦-1 usage：verdict 应为 decided')
    t.eq(last.outcome, 'success', '⑦-1 usage：outcome 应为 success')
    t.eq(last.intent, '白盒探针：待判定甲', '⑦-1 usage：intent 应保留')
    t.eq(last.action, '做法甲', '⑦-1 usage：action 应保留')
    t.ok(Number(last.chars) > 0, '⑦-1 usage：chars 应为正数')
    t.ok(typeof last.at === 'string' && last.at !== '', '⑦-1 usage：at 时间戳应保留')
  }

  // ⑦-2 慢路径（verdicts 回填强制走慢路径）：同号回填 + 跨类型合并，verdicts 摘要与 history 事件都不丢。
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
    t.eq(row.G, 0.8, '⑦-2：落库 G 应为 0.8')
    t.eq(row.GOutcome, 0.8, '⑦-2：落库 GOutcome 应为 0.8')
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

  // ⑦-3 异号回填：负样本不得被「跨类型 + 成功」吞掉（符号门优先于跨类型放宽）。
  {
    const dir = newDir()
    const rec = recordOf(dir)
    const pending = rec.execute({ intent: '白盒探针：异号回填', action: '做法甲', typeName: '甲类' })
    const out = rec.execute({
      intent: '白盒探针：异号回填',
      action: '做法甲',
      outcome: 'success',
      typeName: '乙类',
      verdicts: [{ id: pending.id, outcome: 'corrected' }],
    })
    const rows = rowsOf(dir)
    const old = rows.find((item) => item.id === pending.id)
    t.eq(out.action, 'added', '⑦-3：异号回填后应新开一条（负样本保留）')
    t.eq(rows.length, 2, '⑦-3：应有 2 条（负样本 + 新成功条）')
    t.eq(old.outcome, 'corrected', '⑦-3：负样本 outcome 应为 corrected')
    t.ok(Number(old.G) < 0, '⑦-3：负样本 G 应为负')
    t.eq(old.typeName, '甲类', '⑦-3：负样本分类不得被改')
    t.eq(old.hits, 1, '⑦-3：负样本 hits 不得被改')
    t.eq(old.verdict, 'decided', '⑦-3：回填应把负样本判为 decided')
  }
  console.log('    ⑦：快路径 pending→decided（回执 pending 仍列另一条）；慢路径 verdicts={ok:1} 且 history 保留；异号回填不吞负样本')
})

/* ------------------------------------------------------------------ */
/* ⑧ 回执自洽性（本轮新角度）                                           */
/* ------------------------------------------------------------------ */
await runCase('⑧ 回执自洽性：不带 typeName 的重记不得自称未分类；快/慢路径 typeCreated 必须一致', async (t) => {
  // ⑧-1 重记不带 typeName（含空串/空白）：回执 typeName 已继承旧类型，typeWarning 就不能再说「本条未分类」。
  //      计划书 §0.1 D2 的口径是「缺主分类时给回执」；§22.3 是「未分类时回执必带 typeWarning」。
  for (const [label, args] of [
    ['未给 typeName', {}],
    ["typeName=''", { typeName: '' }],
    ["typeName='   '", { typeName: '   ' }],
  ]) {
    const { dir, out: first } = seedTypedRecord('白盒探针：回执自洽', '同一做法', '甲类')
    const again = recordOf(dir).execute({ intent: '白盒探针：回执自洽', action: '同一做法', outcome: 'success', ...args })
    const row = rowsOf(dir).find((item) => item.id === first.id)
    t.eq(again.id, first.id, `⑧-1 ${label}：应就地更新旧条（继承类型）`)
    t.eq(again.typeName, row.typeName, `⑧-1 ${label}：回执 typeName 必须等于落库 typeName`)
    t.ok(again.typeName !== '未分类', `⑧-1 ${label}：前置——继承后不该是未分类，实际 ${again.typeName}`)
    t.ok(
      !String(again.typeWarning || '').includes('本条未分类'),
      `⑧-1 ${label}：回执自称「本条未分类」但落库是「${row.typeName}」，与 §0.1 D2 / §22.3 口径矛盾（typeWarning=${JSON.stringify(again.typeWarning)}）`,
    )
  }

  // ⑧-2 快路径 vs 慢路径新建类型的回执字段必须一致（typeCreated 表示「本次建了类型」，与走哪条路径无关）。
  {
    const base = newDir()
    recordOf(base).execute({ intent: '白盒探针：新建类型一致性', action: '铺底做法', outcome: 'success', typeName: '甲类' })
    const fastDir = copyDir(base)
    const slowDir = slowPathCopyOf(base)
    t.ok(!fs.existsSync(path.join(fastDir, 'exp-lib.json')), '⑧-2 前置：快路径目录没有单文件全量库')
    const payload = { intent: '白盒探针：新类型回执', action: '新做法', outcome: 'success', typeName: '乙类新' }
    const fastOut = recordOf(fastDir).execute(payload)
    const slowOut = recordOf(slowDir).execute(payload)
    t.eq(fastOut.typeName, '乙类新', '⑧-2：快路径 typeName 应为乙类新')
    t.eq(slowOut.typeName, '乙类新', '⑧-2：慢路径 typeName 应为乙类新')
    t.eq(slowOut.typeCreated, true, '⑧-2：慢路径新建类型应报 typeCreated:true')
    t.eq(fastOut.typeCreated, slowOut.typeCreated, `⑧-2：快/慢路径 typeCreated 必须一致（快=${JSON.stringify(fastOut.typeCreated)} 慢=${JSON.stringify(slowOut.typeCreated)}）`)
    t.eq(typeIdOf(fastDir, '乙类新'), typeIdOf(slowDir, '乙类新'), '⑧-2：两条路径建出的 typeId 应相同')
    t.eq(rowsOf(fastDir).length, 2, '⑧-2：快路径应落 2 条（铺底 + 新条）')
    t.eq(rowsOf(slowDir).length, 2, '⑧-2：慢路径应落 2 条（铺底 + 新条）')
  }
  console.log('    ⑧ 说明：本条是 R3 白盒找到的缺陷证据（回执与落库不一致 / 快慢回执不一致），修复后应转绿；见报告 §3')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
