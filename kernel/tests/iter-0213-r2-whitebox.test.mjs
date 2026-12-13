/**
 * 0.21.3 主分类口径 · 第 2 轮白盒（实施细节级）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1~D4、§14 九项、§18.3、§21.1、§22（实施记录）。
 *
 * 与 R1 白盒的分工：R1 钉的是「旧取值表达式 + 旧真值表」，R1 健壮性 D1 修复后那张表已过期；
 * 本轮按**当前工作树**（HEAD e2d9961 + R1 修复）重新钉口径，只打 R1 未覆盖到的实现细节：
 *  ① autoRouteMinScore 真值表（NaN/null/''/0/1/-1/'0.05'/Infinity）：本轮找到分数 0.0798 的边界探针，
 *     R1 未验的「'0.05' 与默认 0.08 行为可区分」这一格因此真正被证出来；
 *  ② origin 门控真值表，含字符串强转边角（数组 / 自定义 toString）——R1 只测了字面量与 Symbol/对象；
 *  ③ typeWarning 三个 reason + rejected 优先级（generic 先于 rejected）+ 新增 rate 拒绝分支 + 自动记录措辞；
 *  ④ 快路径(manifest) / 真慢路径(老库单文件) / 「删掉 manifest.json 但分片仍在」三条入口的归族一致性，
 *     以及 manifest 缺 taskIndex 时走慢路径也**不重复路由**（幽灵簇反证）；
 *  ⑤ shadow 落盘：先 slice(0,5) 再过滤（不是先过滤再 slice）+ null/缺 id 被过滤 + overlapAt5 自洽；
 *  ⑥ readEngineConfig 合并优先级：保存值无条件覆盖默认值（0/'' 也保留原值，校验在 tools 入口）；
 *  ⑦ 瘦身档提示段 active=0 / active=12345 都 ≤160 且「主分类」句在第一行（技能目录之前）。
 *
 * 只测不改：不改内核、不改既有断言。未 commit / push / install / 重启。
 * Run: node kernel/tests/iter-0213-r2-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, renderHintSlim, writeStore } from '../store.js'
import {
  ENGINE_CONFIG_DEFAULTS,
  readEngineConfig,
  readEngineConfigWithDefaults,
  readSavedEngineConfig,
  writeEngineConfig,
} from '../settings.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
import { manifestPath, taskIndexOf } from '../shard-store.js'

const defineTool = (definition) => definition
let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-wb-'))
/** 计划书 §0.1 D1 定稿的缺省回执原文（缺字/改字都算契约漂移）。 */
const LONG_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const SEED_INTENT = (index) => `黑盒测试第 ${index} 轮：技能复用回执`
const SEED_ACTION = '只走工具入口调用，断言回执三态与 usage 契约'
/** 强探针：分数 > 0.08 且 < 1（区分门槛 1）。 */
const PROBE_STRONG = '黑盒测试：技能复用回执'
/** 边界探针：分数落在 (0.05, 0.08)（区分门槛 0.05 与 0.08，R1 缺的正是这一格）。 */
const PROBE_BOUNDARY = '黑盒测试第1轮：技能复用回执样例'
/** 弱探针：分数落在 (0, 0.05)（区分门槛 0 与 0.05/0.08）。 */
const PROBE_WEAK = '技能复用回执'

/** 造一个「有 manifest + 一个真实簇（测试迭代）」的模板库；每个用例拿复制品，互不污染。 */
function seedTemplate() {
  const dir = newDir()
  const tools = buildTools(defineTool, { dataDir: dir })
  const record = tools.find((tool) => tool.name === 'engram_record')
  for (const index of [1, 2, 3]) {
    record.execute({ intent: SEED_INTENT(index), action: SEED_ACTION, outcome: 'success', typeName: '测试迭代', context: ['代码', '校验'] })
  }
  return dir
}

const TEMPLATE = seedTemplate()
const copyOfTemplate = () => {
  const dir = newDir()
  fs.cpSync(TEMPLATE, dir, { recursive: true })
  return dir
}
const toolsOf = (dir, config = {}) => buildTools(defineTool, { dataDir: dir, ...config })
const recordOf = (dir, config = {}) => toolsOf(dir, config).find((tool) => tool.name === 'engram_record')

/* ------------------------------------------------------------------ */
/* ① autoRouteMinScore 边界真值表                                       */
/* ------------------------------------------------------------------ */
await check('① autoRouteMinScore 真值表：NaN/null/\'\'/0/1/-1/\'0.05\'/Infinity 最终门槛', () => {
  // cluster.js 的常量是唯一默认值来源。
  assert.equal(AUTO_ROUTE_MIN_SCORE, 0.08, 'cluster.js 的 AUTO_ROUTE_MIN_SCORE 必须是 0.08')

  const templateStore = readStore(TEMPLATE)
  const scoreStrong = Number(routeCluster(templateStore, PROBE_STRONG).score)
  const scoreBoundary = Number(routeCluster(templateStore, PROBE_BOUNDARY).score)
  const scoreWeak = Number(routeCluster(templateStore, PROBE_WEAK).score)
  // 夹具前置条件（不满足就说明簇签名漂了，先修夹具再谈结论）。
  assert.ok(scoreStrong > 0.08 && scoreStrong < 1, `强探针分数要落在 (0.08, 1)，实际 ${scoreStrong}`)
  assert.ok(scoreBoundary > 0.05 && scoreBoundary < 0.08, `边界探针分数要落在 (0.05, 0.08)，实际 ${scoreBoundary}`)
  assert.ok(scoreWeak > 0 && scoreWeak < 0.05, `弱探针分数要落在 (0, 0.05)，实际 ${scoreWeak}`)

  // [标签, 配置值, 期望最终门槛]：只认「有限且 (0,1]」的实数，其余回落 AUTO_ROUTE_MIN_SCORE。
  const rows = [
    ['未给', undefined, 0.08],
    ['NaN', NaN, 0.08],
    ['null', null, 0.08],
    ["''", '', 0.08],
    ['0', 0, 0.08],
    ['1', 1, 1],
    ['-1', -1, 0.08],
    ["'0.05'", '0.05', 0.05],
    ['Infinity', Infinity, 0.08],
  ]
  const observed = []
  for (const [label, value, expected] of rows) {
    const config = value === undefined ? {} : { autoRouteMinScore: value }
    const run = (intent, tag) => recordOf(copyOfTemplate(), config).execute({
      intent,
      action: `① 门槛 ${label} ${tag}`,
      outcome: 'unknown',
      origin: 'auto',
    })
    const strong = run(PROBE_STRONG, '强')
    const boundary = run(PROBE_BOUNDARY, '边界')
    const weak = run(PROBE_WEAK, '弱')

    const expectStrong = scoreStrong >= expected
    const expectBoundary = scoreBoundary >= expected
    const expectWeak = scoreWeak >= expected
    for (const [tag, out, expectRoute, score] of [
      ['强', strong, expectStrong, scoreStrong],
      ['边界', boundary, expectBoundary, scoreBoundary],
      ['弱', weak, expectWeak, scoreWeak],
    ]) {
      const routed = out.routedCluster !== undefined
      assert.equal(
        routed,
        expectRoute,
        `${label}：最终门槛 ${expected}，${tag}探针分数 ${score}，期望${expectRoute ? '归族' : '不归族'}，实际${routed ? '归族' : '不归族'}`,
      )
      if (expectRoute) {
        assert.notEqual(out.typeName, '未分类', `${label} ${tag}：归族后类型不该是未分类`)
        assert.ok(Math.abs(Number(out.routedCluster.score) - score) < 1e-9, `${label} ${tag}：归族分数应等于探针分数 ${score}`)
      } else {
        assert.equal(out.typeName, '未分类', `${label} ${tag}：不归族应落未分类`)
        assert.equal(out.typeWarning, undefined, `${label} ${tag}：自动记录不落族时不出「补 typeName」回执`)
      }
    }
    observed.push(`${label}→门槛${expected}（强${expectStrong ? '归族' : '不'} / 边界${expectBoundary ? '归族' : '不'} / 弱${expectWeak ? '归族' : '不'}）`)
  }
  console.log(`    探针分数：强=${scoreStrong} 边界=${scoreBoundary} 弱=${scoreWeak}`)
  console.log(`    真值表：${observed.join('；')}`)
  console.log('    说明：边界探针 0.0798 同时压住「0.05 用数字」与「0.08 回落默认」两侧——R1 这一格当时没有可区分夹具。')
})

/* ------------------------------------------------------------------ */
/* ② origin 门控真值表（含字符串强转边角）                              */
/* ------------------------------------------------------------------ */
await check('② origin 门控真值表：字面量 auto 大小写算自动，强转后等于 auto 的也算，其余按手动', () => {
  const autoHost = { toString() { return 'auto' } }
  const cases = [
    ['auto', 'auto', true],
    ['AUTO', 'AUTO', true],
    ['Auto', 'Auto', true],
    ["' auto '（前后空格，不 trim）", ' auto ', false],
    ["'auto\\n'（尾随换行）", 'auto\n', false],
    ['1（数字）', 1, false],
    ['true（布尔）', true, false],
    ['{}（普通对象）', {}, false],
    ['null', null, false],
    ['undefined', undefined, false],
    ['Symbol', Symbol('auto'), false],
    ["['auto']（单元素数组，String() 强转 = 'auto'）", ['auto'], true],
    ['{toString:()=>\'auto\'}（自定义 toString）', autoHost, true],
  ]
  const observed = []
  for (const [label, origin, expectedAuto] of cases) {
    const out = recordOf(copyOfTemplate(), { autoRouteMinScore: 0.05 }).execute({
      intent: PROBE_STRONG,
      action: `② 来源门控 ${label}`,
      outcome: 'unknown',
      ...(origin === undefined ? {} : { origin }),
    })
    const routed = out.routedCluster !== undefined
    observed.push(`${label}→${routed ? '自动' : '手动'}`)
    assert.equal(routed, expectedAuto, `${label} 应${expectedAuto ? '算' : '不算'}自动记录（实际 ${routed ? '算' : '不算'}）`)
    if (expectedAuto) {
      assert.notEqual(out.typeName, '未分类', `${label} 应归族`)
      assert.equal(out.typeWarning, undefined, `${label}：自动记录不该出「补一次 typeName」那句回执`)
      assert.equal(out.routedCluster.name, out.typeName, `${label}：routedCluster.name 应与落库类型一致`)
    } else {
      assert.equal(out.typeName, '未分类', `${label} 应落未分类`)
      assert.equal(out.routedCluster, undefined)
      assert.equal(out.typeWarning, LONG_WARNING, `${label}：手动/未知来源要出未分类回执`)
    }
  }
  console.log(`    门控：${observed.join('；')}`)
  console.log('    说明：门控是 String(args.origin||\'\').toLowerCase() === \'auto\'，所以单元素数组与自定义 toString 也会算自动记录（见报告 §3 观察项）。')
})

/* ------------------------------------------------------------------ */
/* ③ typeWarning 三个 reason 分支 + rejected 优先级 + 自动记录措辞       */
/* ------------------------------------------------------------------ */
await check('③ typeWarning：no-type/generic-name/invalid-name + limit/rate 拒绝优先 + 自动记录闭嘴', () => {
  const dir = newDir()
  const record = recordOf(dir)

  // no-type：纯空白 typeName 视为没给。
  const noType = record.execute({ intent: '整理一下那个表格', action: '按列排序后另存', outcome: 'success', typeName: '   ' })
  assert.equal(noType.typeName, '未分类')
  assert.equal(noType.typeWarning, LONG_WARNING, `no-type 回执应是定稿原文，实际 ${noType.typeWarning}`)

  // invalid-name：归一化后为空（长度 <2 的 typeName 归一到空串）。
  const invalid = record.execute({ intent: '整理一下那个表格', action: '再换一种做法', outcome: 'success', typeName: '!' })
  assert.equal(invalid.typeName, '未分类')
  assert.equal(invalid.typeWarning, LONG_WARNING, `invalid-name 回执应是定稿原文，实际 ${invalid.typeWarning}`)

  // generic-name：泛名词表（含 0.21.3 R1 补的「通用」）与大小写不敏感。
  for (const genericName of ['其他', '通用', 'OTHER']) {
    const generic = record.execute({ intent: '整理一下那个表格', action: `换成 ${genericName} 做法`, outcome: 'success', typeName: genericName })
    assert.equal(generic.typeName, '未分类', `${genericName} 应落未分类`)
    assert.equal(generic.typeWarning, LONG_WARNING, `${genericName} 应是 generic-name 定稿回执，实际 ${generic.typeWarning}`)
  }

  // rejected（类型上限）优先：原因式，不落「补一次 typeName」。
  const limitDir = newDir()
  const limitRecord = recordOf(limitDir, { maxTypes: 1 })
  assert.equal(limitRecord.execute({ intent: '写代码', action: '改结构', outcome: 'success', typeName: '开发' }).typeName, '开发')
  const rejected = limitRecord.execute({ intent: '写代码二', action: '改结构二', outcome: 'success', typeName: '全新类型甲乙丙' })
  assert.equal(rejected.typeName, '未分类')
  assert.equal(rejected.typeWarning, '已达到类型上限 1（已归「未分类」）', `rejected(limit) 回执应为原因式，实际 ${rejected.typeWarning}`)
  assert.ok(!rejected.typeWarning.includes('补一次 typeName'), 'rejected 优先：不能落「补一次 typeName」那句')

  // 优先级：泛名词先于「类型上限」判定（generic-name 在 resolveTypeForRecord 里排在 maxTypes 之前）。
  const genericBeatsLimit = limitRecord.execute({ intent: '写代码三', action: '改结构三', outcome: 'success', typeName: '其他' })
  assert.equal(genericBeatsLimit.typeName, '未分类')
  assert.equal(genericBeatsLimit.typeWarning, LONG_WARNING, `generic-name 应优先于 limit，实际 ${genericBeatsLimit.typeWarning}`)

  // rejected（每日新建速率）：reason 里带实际配额。
  const rateDir = newDir()
  const rateRecord = recordOf(rateDir, { newTypesPerDay: 1 })
  assert.equal(rateRecord.execute({ intent: '记录甲', action: '做法甲', outcome: 'success', typeName: '甲类' }).typeName, '甲类')
  const rate = rateRecord.execute({ intent: '记录乙', action: '做法乙', outcome: 'success', typeName: '乙类' })
  assert.equal(rate.typeName, '未分类')
  assert.equal(rate.typeWarning, '每天最多新建 1 个类型（已归「未分类」）', `rejected(rate) 回执应为原因式，实际 ${rate.typeWarning}`)

  // 自动记录：无类型未归族 / 泛名词 → 都不出「补一次 typeName」；但 rejected 仍要如实说原因。
  const autoDir = newDir()
  const autoRecord = recordOf(autoDir, { autoRouteMinScore: 0.9 })
  const autoNoType = autoRecord.execute({ intent: '黑盒测试：技能复用回执', action: '自动记录无类型', outcome: 'unknown', origin: 'auto' })
  assert.equal(autoNoType.typeName, '未分类')
  assert.equal(autoNoType.routedCluster, undefined, '前置：高门槛下自动记录确实没归族')
  assert.equal(autoNoType.typeWarning, undefined, `自动记录不该出「补一次 typeName」回执，实际 ${autoNoType.typeWarning}`)
  const autoGeneric = autoRecord.execute({ intent: '黑盒测试：技能复用回执', action: '自动记录泛化名', outcome: 'unknown', origin: 'auto', typeName: '其他' })
  assert.equal(autoGeneric.typeWarning, undefined, `自动记录 + generic-name 也不该出补 typeName 那句，实际 ${autoGeneric.typeWarning}`)

  const autoLimitDir = newDir()
  const autoLimitRecord = recordOf(autoLimitDir, { maxTypes: 1 })
  autoLimitRecord.execute({ intent: '建一个类型', action: '做法', outcome: 'success', typeName: '开发' })
  const autoRejected = autoLimitRecord.execute({ intent: '自动记录越限', action: '做法二', outcome: 'unknown', origin: 'auto', typeName: '全新类型甲乙丙' })
  assert.equal(autoRejected.typeName, '未分类')
  assert.equal(autoRejected.typeWarning, '已达到类型上限 1（已归「未分类」）', `自动记录的 rejected 仍要如实说原因，实际 ${autoRejected.typeWarning}`)
  assert.ok(!String(autoRejected.typeWarning).includes('补一次 typeName'), '自动记录 + rejected 也不能冒充「补一次 typeName」')
  console.log('    分支：no-type / invalid-name / generic-name(其他|通用|OTHER)=定稿原文；limit/rate=原因式；generic 优先于 limit；自动记录三态均不冒充补 typeName')
})

/* ------------------------------------------------------------------ */
/* ④a 快路径 / 真慢路径 / 删掉 manifest.json 三条入口归族一致             */
/* ------------------------------------------------------------------ */
await check('④a 快路径(manifest) 与真慢路径(老库单文件)归族一致；删掉 manifest.json 走自愈而非慢路径', () => {
  // 快路径：manifest + 分片都在。
  const fastDir = copyOfTemplate()
  assert.ok(fs.existsSync(manifestPath(fastDir)), '快路径夹具应有 manifest.json')
  const fastOut = recordOf(fastDir).execute({ intent: PROBE_STRONG, action: '④a 快路径探针', outcome: 'unknown', origin: 'auto' })
  assert.notEqual(fastOut.typeName, '未分类', '快路径应归族')

  // 真慢路径：老库只有单文件 exp-lib.json（没有 manifest / 分片）。
  const seedStore = readStore(TEMPLATE)
  const slowDir = newDir()
  fs.writeFileSync(path.join(slowDir, 'exp-lib.json'), JSON.stringify({ version: 1, types: seedStore.types, experiences: seedStore.experiences }, null, 2))
  assert.equal(fs.existsSync(manifestPath(slowDir)), false, '慢路径夹具开工前不能有 manifest.json')
  const slowOut = recordOf(slowDir).execute({ intent: PROBE_STRONG, action: '④a 快路径探针', outcome: 'unknown', origin: 'auto' })
  assert.equal(slowOut.typeName, fastOut.typeName, `快/慢路径 typeName 不一致：${fastOut.typeName} vs ${slowOut.typeName}`)
  assert.deepEqual(slowOut.routedCluster, fastOut.routedCluster, `快/慢路径 routedCluster 不一致：${JSON.stringify(fastOut.routedCluster)} vs ${JSON.stringify(slowOut.routedCluster)}`)
  assert.ok(fs.existsSync(manifestPath(slowDir)), '慢路径写完应落成 manifest（迁移由写路径完成）')
  const slowRows = readStore(slowDir).experiences.length
  assert.equal(slowRows, seedStore.experiences.length + 1, `慢路径迁移后行数应 = 旧库 + 新条，实际 ${slowRows}`)

  // 删掉 manifest.json 但分片仍在：readManifest 自愈重建（不是慢路径），taskIndex 一并补齐。
  const healDir = copyOfTemplate()
  const beforeRows = readStore(healDir).experiences
  assert.equal(beforeRows.length, 1, '模板库的 3 次同做法记录已就地合并成 1 条')
  const beforeHits = beforeRows[0].hits
  fs.rmSync(manifestPath(healDir))
  assert.equal(fs.existsSync(manifestPath(healDir)), false, '前置：manifest.json 已删')
  const healed = readManifest(healDir)
  assert.notEqual(healed, null, '分片仍在时应自愈重建 manifest，而不是返回 null')
  assert.notEqual(taskIndexOf(healed), null, '自愈重建的 manifest 必须带 taskIndex（否则会误退慢路径）')
  const healOut = recordOf(healDir).execute({ intent: PROBE_STRONG, action: '④a 快路径探针', outcome: 'unknown', origin: 'auto' })
  assert.equal(healOut.typeName, fastOut.typeName, `删 manifest 自愈后 typeName 应与快路径一致：${fastOut.typeName} vs ${healOut.typeName}`)
  assert.deepEqual(healOut.routedCluster, fastOut.routedCluster, `删 manifest 自愈后 routedCluster 应与快路径一致：${JSON.stringify(fastOut.routedCluster)} vs ${JSON.stringify(healOut.routedCluster)}`)
  const healedRows = readStore(healDir).experiences
  assert.equal(healedRows.length, 2, `自愈后行数应 = 旧 1 条 + 新 1 条，实际 ${healedRows.length}`)
  assert.equal(healedRows.find((row) => row.intent === SEED_INTENT(1)).hits, beforeHits, '自愈不能丢老行的 hits')
  console.log(`    快=${JSON.stringify(fastOut.routedCluster)} 慢=${JSON.stringify(slowOut.routedCluster)} 自愈=${JSON.stringify(healOut.routedCluster)}`)
  console.log('    说明：删掉 manifest.json 时若分片还在，readManifest 会重建缓存（仍快路径）；只有「无 manifest 且无分片、只剩 exp-lib.json」才是真慢路径。')
})

/* ------------------------------------------------------------------ */
/* ④b manifest 缺 taskIndex 退慢路径时不重复路由                         */
/* ------------------------------------------------------------------ */
await check('④b manifest 缺 taskIndex：路由复用快路径那一次（幽灵簇反证慢路径不二次路由），写盘后索引补齐', () => {
  const dir = copyOfTemplate()
  const raw = JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'))
  const realCluster = raw.clusters.find((cluster) => cluster.name === '测试迭代')
  assert.ok(realCluster !== undefined, 'manifest 里应有真实簇「测试迭代」')
  const ghost = { ...JSON.parse(JSON.stringify(realCluster)), id: 'ty_ghost', stats: { ...realCluster.stats, count: 5 } }
  raw.clusters = [...raw.clusters, ghost]
  delete raw.taskIndex
  fs.writeFileSync(manifestPath(dir), JSON.stringify(raw, null, 2))

  // 前置：索引确实缺失（这才会让快路径主动退慢路径），且两套来源给出不同答案。
  assert.equal(taskIndexOf(readManifest(dir)), null, '前置：manifest 的 taskIndex 应缺失')
  const manifestRoute = routeCluster({ types: raw.types, clusters: raw.clusters }, PROBE_STRONG, { minScore: 0.08 })
  assert.equal(manifestRoute.fallback, false, '篡改后的 manifest 缓存应能命中')
  assert.equal(manifestRoute.clusterId, 'ty_ghost')
  const storeRoute = routeCluster(readStore(dir), PROBE_STRONG, { minScore: 0.08 })
  assert.notEqual(storeRoute.clusterId, 'ty_ghost', '全量 store 的簇 id 必须与幽灵簇不同，否则断言无区分度')

  const out = recordOf(dir).execute({ intent: PROBE_STRONG, action: '④b 缺索引探针', outcome: 'unknown', origin: 'auto' })
  assert.equal(out.typeName, '测试迭代')
  assert.equal(
    out.routedCluster.clusterId,
    'ty_ghost',
    `routedCluster 应保留第一次（manifest 缓存）路由结果；若慢路径二次路由会变成全量 store 的 ${storeRoute.clusterId}`,
  )
  assert.equal(out.routedCluster.score, manifestRoute.score, 'routedCluster 分数也应是那一次的值')

  // 慢路径这一次写入要把索引补上，否则下一笔还会退慢路径（0.21.3 R1 修复的「写盘补齐」）。
  const after = JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'))
  const afterIndex = taskIndexOf(after)
  assert.notEqual(afterIndex, null, '写盘后 manifest 必须带 taskIndex')
  assert.ok(Object.keys(afterIndex).length >= 2, `索引至少应有「老簇键 + 本条键」两项，实际 ${Object.keys(afterIndex).length}`)
  assert.equal(readStore(dir).experiences.length, 2, '行数 = 老 1 条 + 新 1 条')
  console.log(`    快路径缓存=${manifestRoute.clusterId}/${manifestRoute.score}；全量 store 会给出 ${storeRoute.clusterId}/${storeRoute.score}；回执=${out.routedCluster.clusterId}/${out.routedCluster.score}`)
  console.log(`    写盘后 taskIndex 键数=${Object.keys(afterIndex).length}`)
})

/* ------------------------------------------------------------------ */
/* ⑤ shadow 落盘：先 slice 再过滤 + 脏 id + overlapAt5                    */
/* ------------------------------------------------------------------ */
await check('⑤ shadow 落盘：先截 top5 再过滤脏 id、6th 合法 id 不被提上来、overlapAt5 与交集一致', () => {
  const dir = newDir()
  const base = {
    intent: '提交 PPT 文件',
    action: '做法',
    context: ['提交', 'PPT'],
    G: 0.8,
    GOutcome: 0.8,
    outcome: 'success',
    typeId: 'ty_ppt',
    typeName: 'PPT / 课件',
    verdict: 'decided',
    hits: 1,
  }
  const row = (id, lastSeenAt) => ({
    ...base,
    ...(id === undefined ? {} : { id }),
    ts: lastSeenAt,
    lastSeenAt,
  })
  // 按 lastSeenAt 降序排：1=ex_a、2=null id、3=缺 id 字段、4=空串 id、5=ex_e、6=ex_f、7=ex_g。
  // 若实现是「先过滤再 slice」，tagTop 会是 ex_a/ex_e/ex_f（3 条）；「先 slice 再过滤」只能是 ex_a/ex_e（2 条）。
  fs.writeFileSync(path.join(dir, 'exp-lib.json'), JSON.stringify({
    version: 1,
    types: [{ id: 'ty_ppt', name: 'PPT / 课件', description: '' }],
    experiences: [
      row('ex_a', '2026-11-10T00:00:06.000Z'),
      row(null, '2026-11-10T00:00:05.000Z'),
      row(undefined, '2026-11-10T00:00:04.000Z'),
      row('', '2026-11-10T00:00:03.000Z'),
      row('ex_e', '2026-11-10T00:00:02.000Z'),
      row('ex_f', '2026-11-10T00:00:01.000Z'),
      row('ex_g', '2026-11-10T00:00:00.000Z'),
    ],
  }, null, 2))

  const recall = toolsOf(dir).find((tool) => tool.name === 'engram_recall')
  const payload = recall.execute({ intent: '提交 PPT 文件', tagShadow: true, limit: 8 })
  const inMemory = payload.tagShadow.tagTop
  assert.equal(inMemory.length, 5, `影子内存 tagTop 应截到 5 条，实际 ${inMemory.length}`)
  assert.ok(inMemory.some((item) => item && (item.id === '' || item.id === null || item.id === undefined)), '前置：前 5 条里确实混着空/缺 id（否则没测到过滤分支）')
  assert.ok(inMemory.some((item) => item && item.id === 'ex_f') === false, '前置：ex_f 应在第 6 位、不在内存 top5 里')

  const rows = readUsage(dir, 20).filter((item) => item.tool === 'engram_recall')
  const last = rows[rows.length - 1]
  assert.ok(last && last.shadow !== undefined, 'usage 行应带 shadow')
  const shadow = last.shadow
  assert.deepEqual(shadow.tagTop, ['ex_a', 'ex_e'], `落盘 tagTop 应是「先 slice(0,5) 再过滤」的结果，实际 ${JSON.stringify(shadow.tagTop)}`)
  assert.ok(!shadow.tagTop.includes('ex_f'), 'ex_f 在第 6 位：先 slice 再过滤时不能被提上来')
  assert.ok(shadow.tagTop.length < 5, `过滤发生在截断之后，长度应 <5，实际 ${shadow.tagTop.length}`)
  assert.ok(shadow.tagTop.every((id) => typeof id === 'string' && id !== ''), '落盘 tagTop 不能含 null/空串/非字符串')
  assert.ok(Array.isArray(shadow.typeTop) && shadow.typeTop.length <= 5, 'typeTop 最多 5 条')
  assert.ok(shadow.typeTop.every((id) => typeof id === 'string' && id !== ''), 'typeTop 只记非空字符串 id')
  const expectedOverlap = shadow.tagTop.filter((id) => shadow.typeTop.includes(id)).length
  assert.equal(shadow.overlapAt5, expectedOverlap, `overlapAt5=${shadow.overlapAt5}，tagTop∩typeTop=${expectedOverlap}`)
  assert.ok(Number.isInteger(shadow.overlapAt5) && shadow.overlapAt5 >= 0 && shadow.overlapAt5 <= 5, 'overlapAt5 应是 0..5 的整数')
  assert.equal(payload.tagShadow.overlapAt5, shadow.overlapAt5, '落盘与返回体的 overlapAt5 必须一致')
  assert.deepEqual(Object.keys(shadow).sort(), ['overlapAt5', 'tagTop', 'typeTop'], `shadow 字段集合应恰为三键，实际 ${Object.keys(shadow)}`)
  assert.ok(!('tagShadow' in last), '落盘字段名仍是 shadow')
  assert.ok(!JSON.stringify(shadow).includes('提交 PPT 文件'), 'shadow 只记 id，不写正文')
  console.log(`    shadow=${JSON.stringify(shadow)}；内存 top5 含脏 id 3 条、ex_f 在第 6 位`)
})

/* ------------------------------------------------------------------ */
/* ⑥ readEngineConfig 合并优先级 + 默认值冻结                            */
/* ------------------------------------------------------------------ */
await check('⑥ readEngineConfig：保存值无条件覆盖默认（0/\'\' 不删键）、默认值冻结、别名同源', () => {
  const env = { DSH_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-env-')) }

  const defaults = readEngineConfig(env)
  assert.equal(defaults.routing, 'on')
  assert.equal(defaults.autoAssign, true)
  assert.equal(defaults.autoRouteMinScore, 0.08)

  // 默认值对象冻结：严格模式下写它会抛，且值不变。
  assert.ok(Object.isFrozen(ENGINE_CONFIG_DEFAULTS), 'ENGINE_CONFIG_DEFAULTS 必须被 Object.freeze')
  assert.throws(() => { ENGINE_CONFIG_DEFAULTS.autoRouteMinScore = 0.9 }, TypeError, '写默认值对象必须抛 TypeError')
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08)

  // 返回的是可变副本，改它不污染默认值。
  assert.equal(Object.isFrozen(defaults), false, 'readEngineConfig 返回的是可变副本')
  defaults.autoRouteMinScore = 0.9
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08, '改副本不能污染默认值')

  // 保存值覆盖默认值；未保存键仍走默认值。
  writeEngineConfig({ autoRouteMinScore: 0.5, routing: 'off', autoAssign: false }, env)
  const merged = readEngineConfig(env)
  assert.equal(merged.autoRouteMinScore, 0.5, '保存值必须覆盖默认值')
  assert.equal(merged.routing, 'off')
  assert.equal(merged.autoAssign, false)
  assert.equal(merged.skillCatalog, ENGINE_CONFIG_DEFAULTS.skillCatalog, '未保存的键仍走默认值')
  assert.equal(readSavedEngineConfig(env).autoRouteMinScore, 0.5, 'readSavedEngineConfig 读的是磁盘原值')

  // 0 与 '' 是「保存值」不是「删键」：合并层原样保留（所以校验必须在 tools 入口做，见 ①）。
  writeEngineConfig({ autoRouteMinScore: 0, routing: '' }, env)
  const zero = readEngineConfig(env)
  assert.equal(zero.autoRouteMinScore, 0, '0 必须原样保留，不能被当成「没保存」')
  assert.equal(zero.routing, '', "'' 必须原样保留")
  assert.equal(readSavedEngineConfig(env).autoRouteMinScore, 0)

  // 别名同源。
  assert.deepEqual(readEngineConfigWithDefaults(env), readEngineConfig(env), 'readEngineConfigWithDefaults 应与 readEngineConfig 同源')

  // null 才是删键语义：删掉回默认，未删的键保持。
  writeEngineConfig({ autoRouteMinScore: null }, env)
  assert.equal(readEngineConfig(env).autoRouteMinScore, 0.08, '删除保存值后应回到默认 0.08')
  assert.equal(readEngineConfig(env).routing, '', "没有删的 routing 保持保存值 ''")
  console.log(`    合并：默认 0.08 → 保存 0.5 → 保存 0（原样）→ 删键回 0.08；默认值 frozen，返回副本可变`)
})

/* ------------------------------------------------------------------ */
/* ⑦ 瘦身档提示段长度 + 主分类引导                                        */
/* ------------------------------------------------------------------ */
await check('⑦ 瘦身档提示段：active=0 / active=12345 都 ≤160、含「主分类」且在第一行', () => {
  const hintOf = (dir) => renderHintSlim({ dataDir: dir, hintMode: 'slim', hintSkills: false }, 1400)

  const emptyDir = newDir()
  const hintEmpty = hintOf(emptyDir)
  assert.ok(hintEmpty.length <= 160, `active=0 实长 ${hintEmpty.length}：${hintEmpty}`)
  assert.ok(hintEmpty.includes('engram_record'), '主分类引导要挂在 engram_record 上')
  assert.ok(hintEmpty.includes('主分类'), `active=0 提示段缺「主分类」：${hintEmpty}`)
  assert.ok(hintEmpty.includes('分不出才留空'), `主分类引导要用「分不出才留空」口径：${hintEmpty}`)
  const firstLineEmpty = hintEmpty.split('\n')[0]
  assert.ok(firstLineEmpty.includes('主分类'), `「主分类」句必须在第一行（技能目录之前），实际第一行：${firstLineEmpty}`)
  assert.ok(hintEmpty.includes('0 条'), '条数要如实写进提示段')

  const bigDir = newDir()
  const store = readStore(bigDir)
  store.experiences = Array.from({ length: 12345 }, (_, index) => ({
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
  writeStore(bigDir, store)
  const hintBig = hintOf(bigDir)
  assert.ok(hintBig.length <= 160, `active=12345 实长 ${hintBig.length}：${hintBig}`)
  assert.ok(hintBig.includes('主分类'), `active=12345 提示段缺「主分类」：${hintBig}`)
  assert.ok(hintBig.includes('分不出才留空'), 'active=12345 仍要保留完整引导口径')
  assert.ok(hintBig.includes('12345'), '条数要如实写进提示段')
  assert.ok(hintBig.split('\n')[0].includes('主分类'), '条数变长也不能把「主分类」挤出第一行')
  console.log(`    长度：active=0 → ${hintEmpty.length} 字符；active=12345 → ${hintBig.length} 字符（均 ≤160）`)
  console.log(`    提示段第一行：${hintEmpty.split('\n')[0]}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
