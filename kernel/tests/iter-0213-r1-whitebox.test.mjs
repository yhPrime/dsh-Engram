/**
 * 0.21.3 主分类口径 · 第 1 轮白盒（实施细节级）
 *
 * 对照计划书 docs/计划书/计划书-标签分类与召回治理-2026-11-14.md
 *   §0.1 D1~D4、§14 九项、§18.3、§21.1、§22（实施记录）。
 *
 * 只看「实现细节是否照定稿口径落地」，8 条用例：
 *  ① autoRouteMinScore 取值真值表：NaN / null / '' / 0 / 1 / -1 / '0.05' / Infinity
 *     最终用的是这个数字还是 AUTO_ROUTE_MIN_SCORE；
 *  ② origin 路由门控真值表：'auto' / 'AUTO' / ' auto ' / 'Auto' / 1 / {} / null / undefined / Symbol；
 *  ③ typeWarning 三个 reason 分支（no-type / generic-name / invalid-name）+ rejected 优先级
 *     + 自动记录不冒充「补一次 typeName」；
 *  ④ 快路径（有 manifest）与慢路径（老库 exp-lib.json，无 manifest）同一 intent 归族一致；
 *  ②b 命中时慢路径不重复路由（routedCluster 只保留快路径那一次的结果）；
 *  ⑤ shadow 落盘：top5 截断、tagTop 只留非空 id、overlapAt5 与 tagTop∩typeTop 一致；
 *  ⑥ readEngineConfig 合并优先级：保存值覆盖默认值；默认值对象被 Object.freeze；
 *  ⑦ 瘦身档提示段在 active=0 / active=12345 下都 ≤160 字符且含「主分类」。
 *
 * Run: node kernel/tests/iter-0213-r1-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { rankByTags } from '../tag-rank.js'
import { readStore, readUsage, renderHintSlim, writeStore } from '../store.js'
import { ENGINE_CONFIG_DEFAULTS, readEngineConfig, writeEngineConfig } from '../settings.js'
import { AUTO_ROUTE_MIN_SCORE, routeCluster } from '../cluster.js'
import { manifestPath } from '../shard-store.js'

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

const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r1-wb-'))
/** 计划书 §0.1 D1 定稿的缺省回执原文（缺字/改字都算契约漂移）。 */
const LONG_WARNING = '本条未分类——能分就再补一次 typeName，分不出来就保持原样。'
const SEED_INTENT = (i) => `黑盒测试第 ${i} 轮：技能复用回执`
const SEED_ACTION = '只走工具入口调用，断言回执三态与 usage 契约'
/** 强探针：分数落在 (0.08, 1)，区分「按数字路由」与「门槛 1」。 */
const PROBE_STRONG = '黑盒测试：技能复用回执'
/** 弱探针：分数落在 (0, 0.05)，区分「门槛 0」与「门槛 0.05/0.08」。 */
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
/* ① autoRouteMinScore 取值边界真值表                                    */
/* ------------------------------------------------------------------ */
await check('① autoRouteMinScore 真值表：NaN/null/\'\'/0/1/-1/\'0.05\'/Infinity 最终用哪个数', () => {
  // 白盒钉住取值链路（0.21.3 R1 健壮性缺陷 4 修完后的定稿规则）：只认 (0, 1] 内的有限数，其余一律回落默认。
  // 为什么必须有范围：Number('')=0、负数都会让门槛失效，自动记录于是把 score=0 的无关意图也归族。
  const toolsSource = fs.readFileSync(new URL('../tools.js', import.meta.url), 'utf8')
  assert.match(
    toolsSource,
    /Number\.isFinite\(rawAutoRouteMinScore\)\s*&&\s*rawAutoRouteMinScore\s*>\s*0\s*&&\s*rawAutoRouteMinScore\s*<=\s*1/,
    'tools.js 的门槛取值规则变了：应为 Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : AUTO_ROUTE_MIN_SCORE',
  )
  assert.match(toolsSource, /autoRouteMinScore\s*=\s*Number\.isFinite/, '取值必须先经 Number.isFinite 判断')
  assert.equal(AUTO_ROUTE_MIN_SCORE, 0.08, 'cluster.js 的 AUTO_ROUTE_MIN_SCORE 必须是 0.08')

  const templateStore = readStore(TEMPLATE)
  const scoreStrong = Number(routeCluster(templateStore, PROBE_STRONG).score)
  const scoreWeak = Number(routeCluster(templateStore, PROBE_WEAK).score)
  assert.ok(scoreStrong > 0.08 && scoreStrong < 1, `强探针分数要落在 (0.08, 1)，实际 ${scoreStrong}`)
  assert.ok(scoreWeak > 0 && scoreWeak < 0.05, `弱探针分数要落在 (0, 0.05)，实际 ${scoreWeak}`)

  const resolve = (value) => {
    const raw = Number(value)
    return Number.isFinite(raw) && raw > 0 && raw <= 1 ? raw : AUTO_ROUTE_MIN_SCORE
  }
  // [标签, 配置值, 期望解析出的最终门槛]（0.21.3 R1 缺陷 4 修完后：越界与 0 一律回落 0.08）
  const rows = [
    ['未给', undefined, 0.08],
    ['NaN', NaN, 0.08],
    ['Infinity', Infinity, 0.08],
    ['null', null, 0.08],
    ["''", '', 0.08],
    ['0', 0, 0.08],
    ['1', 1, 1],
    ['-1', -1, 0.08],
    ["'0.05'", '0.05', 0.05],
  ]
  const observed = []
  for (const [label, value, expected] of rows) {
    assert.equal(resolve(value), expected, `${label} 解析值应为 ${expected}，解析规则给出 ${resolve(value)}`)
    const config = value === undefined ? {} : { autoRouteMinScore: value }
    const strong = recordOf(copyOfTemplate(), config).execute({ intent: PROBE_STRONG, action: `真值表强探针 ${label}`, outcome: 'unknown', origin: 'auto' })
    const weak = recordOf(copyOfTemplate(), config).execute({ intent: PROBE_WEAK, action: `真值表弱探针 ${label}`, outcome: 'unknown', origin: 'auto' })
    const observedStrong = strong.routedCluster !== undefined
    const observedWeak = weak.routedCluster !== undefined
    observed.push(`${label}→${expected}（强${observedStrong ? '归族' : '不归族'}/弱${observedWeak ? '归族' : '不归族'}）`)
    // 由「最终门槛」推出的期望：分数 ≥ 门槛才归族。
    assert.equal(observedStrong, scoreStrong >= expected, `${label}：最终门槛 ${expected}，强探针分数 ${scoreStrong}，期望${scoreStrong >= expected ? '归族' : '不归族'}，实际${observedStrong ? '归族' : '不归族'}`)
    assert.equal(observedWeak, scoreWeak >= expected, `${label}：最终门槛 ${expected}，弱探针分数 ${scoreWeak}，期望${scoreWeak >= expected ? '归族' : '不归族'}，实际${observedWeak ? '归族' : '不归族'}`)
    if (observedStrong) {
      assert.ok(Math.abs(Number(strong.routedCluster.score) - scoreStrong) < 1e-9, `${label}：归族分数应等于强探针分数`)
      assert.notEqual(strong.typeName, '未分类')
    } else {
      assert.equal(strong.typeName, '未分类')
      assert.equal(strong.routedCluster, undefined)
    }
  }
  console.log(`    探针：强=${scoreStrong} 弱=${scoreWeak}；${observed.join(' ')}`)
  console.log('    说明：0 / 负数 / 空串 / null 一律回落 0.08（门槛只认 (0,1] 的有限数）；')
  console.log('          \'0.05\' 落在 (0,1] 且本夹具探针分数不落在 (0.05, 0.08)，这格由上面的取值规则钉住，行为不可区分。')
})

/* ------------------------------------------------------------------ */
/* ② origin 门控真值表                                                 */
/* ------------------------------------------------------------------ */
await check('② origin 门控真值表：auto/AUTO/Auto 算自动记录，其余（含 \' auto \'）不算', () => {
  const cases = [
    ['auto', 'auto', true],
    ['AUTO', 'AUTO', true],
    ['Auto', 'Auto', true],
    ["' auto '（前后空格，不 trim）", ' auto ', false],
    ['1（数字）', 1, false],
    ['{}（对象）', {}, false],
    ['null', null, false],
    ['undefined', undefined, false],
    ['Symbol', Symbol('auto'), false],
  ]
  const observed = []
  for (const [label, origin, expectedAuto] of cases) {
    const out = recordOf(copyOfTemplate(), { autoRouteMinScore: 0.05 }).execute({
      intent: PROBE_STRONG,
      action: `来源门控 ${label}`,
      outcome: 'unknown',
      ...(origin === undefined ? {} : { origin }),
    })
    const routed = out.routedCluster !== undefined
    observed.push(`${label}→${routed ? '自动' : '手动'}`)
    assert.equal(routed, expectedAuto, `${label} 应${expectedAuto ? '算' : '不算'}自动记录（实际 ${routed ? '算' : '不算'}）`)
    if (expectedAuto) {
      assert.notEqual(out.typeName, '未分类', `${label} 应归族`)
      assert.equal(out.typeWarning, undefined, `${label}：自动记录不该出「补一次 typeName」那句回执`)
    } else {
      assert.equal(out.typeName, '未分类', `${label} 应落未分类`)
      assert.equal(out.routedCluster, undefined)
      assert.equal(out.typeWarning, LONG_WARNING, `${label}：手动/未知来源要出未分类回执`)
    }
  }
  console.log(`    门控：${observed.join('；')}`)
})

/* ------------------------------------------------------------------ */
/* ③ typeWarning 三个 reason + rejected 优先级 + 自动记录措辞            */
/* ------------------------------------------------------------------ */
await check('③ typeWarning：no-type/generic-name/invalid-name 三分支 + rejected 优先 + 自动记录不冒充补 typeName', () => {
  const dir = newDir()
  const record = recordOf(dir)

  const noType = record.execute({ intent: '整理一下那个表格', action: '按列排序后另存', outcome: 'success' })
  assert.equal(noType.typeName, '未分类')
  assert.equal(noType.typeWarning, LONG_WARNING, `no-type 回执应是定稿原文，实际 ${noType.typeWarning}`)

  const generic = record.execute({ intent: '整理一下那个表格', action: '换成先筛选再排序', outcome: 'success', typeName: '其他' })
  assert.equal(generic.typeName, '未分类')
  assert.equal(generic.typeWarning, LONG_WARNING, `generic-name 回执应是定稿原文，实际 ${generic.typeWarning}`)

  // normalizeTypeName 返回空且原文非空 → invalid-name（'!' 归一后为空串）。
  const invalid = record.execute({ intent: '整理一下那个表格', action: '再换一种做法', outcome: 'success', typeName: '!' })
  assert.equal(invalid.typeName, '未分类')
  assert.equal(invalid.typeWarning, LONG_WARNING, `invalid-name 回执应是定稿原文，实际 ${invalid.typeWarning}`)

  // rejected（类型上限）优先：走「原因（已归未分类）」，不能落到「补一次 typeName」那句。
  const limitDir = newDir()
  const limitRecord = recordOf(limitDir, { maxTypes: 1 })
  const existing = limitRecord.execute({ intent: '写代码', action: '改结构', outcome: 'success', typeName: '开发' })
  assert.equal(existing.typeName, '开发')
  assert.equal(existing.typeWarning, undefined, '已有类型不该出 typeWarning')
  const rejected = limitRecord.execute({ intent: '写代码二', action: '改结构二', outcome: 'success', typeName: '全新类型甲乙丙' })
  assert.equal(rejected.typeName, '未分类')
  assert.equal(rejected.typeWarning, '已达到类型上限 1（已归「未分类」）', `rejected 回执应为原因式，实际 ${rejected.typeWarning}`)
  assert.ok(!rejected.typeWarning.includes('补一次 typeName'), 'rejected 优先：不能落「补一次 typeName」那句')

  // 自动记录（无类型、无路由）：不冒充「补一次 typeName」——按 §22.1 只留 rejected 说法，这里应静默。
  const autoDir = newDir()
  const autoRecord = recordOf(autoDir, { autoRouteMinScore: 0.9 })
  const autoNoType = autoRecord.execute({ intent: '黑盒测试：技能复用回执', action: '自动记录无类型', outcome: 'unknown', origin: 'auto' })
  assert.equal(autoNoType.typeName, '未分类')
  assert.equal(autoNoType.typeWarning, undefined, `自动记录不该出「补一次 typeName」回执，实际 ${autoNoType.typeWarning}`)
  assert.equal(autoNoType.routedCluster, undefined, '空库/高门槛时自动记录确实不归族（去掉这句才说明上面是「不出提示」而非「没走自动路径」）')

  const autoGeneric = autoRecord.execute({ intent: '黑盒测试：技能复用回执', action: '自动记录泛化名', outcome: 'unknown', origin: 'auto', typeName: '其他' })
  assert.equal(autoGeneric.typeName, '未分类')
  assert.equal(autoGeneric.typeWarning, undefined, `自动记录 + generic-name 也不该出补 typeName 那句，实际 ${autoGeneric.typeWarning}`)
  console.log('    分支：no-type / generic-name / invalid-name 均为定稿原文；rejected=原因式；自动记录两种情形均无补 typeName 提示')
})

/* ------------------------------------------------------------------ */
/* ④ 快路径(manifest) vs 慢路径(老库无 manifest) 归族一致                 */
/* ------------------------------------------------------------------ */
await check('④ 快路径(manifest) 与慢路径(老库 exp-lib.json) 同一 intent 归族一致', () => {
  const fastDir = copyOfTemplate()
  assert.ok(fs.existsSync(manifestPath(fastDir)), '快路径夹具应有 manifest.json')
  const fastStore = readStore(fastDir)

  // 老库：只有单文件 exp-lib.json，没有 manifest / buckets。
  const slowDir = newDir()
  fs.writeFileSync(path.join(slowDir, 'exp-lib.json'), JSON.stringify({ version: 1, types: fastStore.types, experiences: fastStore.experiences }, null, 2))
  assert.equal(fs.existsSync(manifestPath(slowDir)), false, '慢路径夹具开工前不能有 manifest.json')

  const args = { intent: PROBE_STRONG, action: '同一意图同一做法：快慢路径对照', outcome: 'unknown', origin: 'auto' }
  const fastOut = recordOf(fastDir, { autoRouteMinScore: 0.05 }).execute(args)
  const slowOut = recordOf(slowDir, { autoRouteMinScore: 0.05 }).execute(args)

  assert.notEqual(fastOut.typeName, '未分类', '快路径应归族')
  assert.equal(slowOut.typeName, fastOut.typeName, `快慢路径 typeName 不一致：${fastOut.typeName} vs ${slowOut.typeName}`)
  assert.deepEqual(slowOut.routedCluster, fastOut.routedCluster, `快慢路径 routedCluster 不一致：${JSON.stringify(fastOut.routedCluster)} vs ${JSON.stringify(slowOut.routedCluster)}`)
  assert.ok(fastOut.routedCluster !== undefined && fastOut.routedCluster.score > 0.05)
  assert.ok(fs.existsSync(manifestPath(slowDir)), '慢路径写完应落成 manifest（迁移由写路径完成）')
  console.log(`    快=${JSON.stringify(fastOut.routedCluster)} 慢=${JSON.stringify(slowOut.routedCluster)}`)
})

/* ------------------------------------------------------------------ */
/* ②b 命中时慢路径不重复路由（routedCluster 只算一次）                    */
/* ------------------------------------------------------------------ */
await check('②b 快路径命中后慢路径不重复路由：routedCluster 保留 manifest 缓存那一次', () => {
  const dir = copyOfTemplate()
  // 全量 store 重算的簇（= 慢路径若二次路由会拿到的结果）
  const storeRoute = routeCluster(readStore(dir), PROBE_STRONG, { minScore: 0.05 })
  assert.equal(storeRoute.fallback, false)

  // 篡改 manifest.clusters：复制真实簇、改 id 并抬高 count，使快路径只可能选中它。
  // manifest 只是缓存（§18.2），改 clusters 不会触发分片字节数校验失败。
  const raw = JSON.parse(fs.readFileSync(manifestPath(dir), 'utf8'))
  const realCluster = raw.clusters.find((cluster) => cluster.name === '测试迭代')
  assert.ok(realCluster !== undefined, 'manifest 里应有真实簇「测试迭代」')
  const ghost = { ...JSON.parse(JSON.stringify(realCluster)), id: 'ty_ghost', stats: { ...realCluster.stats, count: 5 } }
  raw.clusters = [...raw.clusters, ghost]
  fs.writeFileSync(manifestPath(dir), JSON.stringify(raw, null, 2))

  const manifestRoute = routeCluster({ types: raw.types, clusters: raw.clusters }, PROBE_STRONG, { minScore: 0.05 })
  assert.equal(manifestRoute.fallback, false, '篡改后的 manifest 缓存应能命中')
  assert.equal(manifestRoute.clusterId, 'ty_ghost')
  assert.notEqual(storeRoute.clusterId, 'ty_ghost', '全量 store 的簇 id 必须与幽灵簇不同，否则断言无区分度')

  const out = recordOf(dir, { autoRouteMinScore: 0.05 }).execute({ intent: PROBE_STRONG, action: '幽灵簇探针', outcome: 'unknown', origin: 'auto' })
  assert.equal(out.typeName, '测试迭代')
  assert.equal(
    out.routedCluster.clusterId,
    'ty_ghost',
    `routedCluster 应保留快路径（manifest 缓存）那次结果；若慢路径二次路由会变成全量 store 的 ${storeRoute.clusterId}`,
  )
  assert.equal(out.routedCluster.name, manifestRoute.name)
  assert.equal(out.routedCluster.score, manifestRoute.score)
  console.log(`    快路径命中=${out.routedCluster.clusterId}/${out.routedCluster.score}；全量 store 会给出 ${storeRoute.clusterId}/${storeRoute.score}`)
})

/* ------------------------------------------------------------------ */
/* ⑥ readEngineConfig 合并优先级 + 默认值冻结                            */
/* ------------------------------------------------------------------ */
await check('⑥ readEngineConfig：保存值覆盖默认值；ENGINE_CONFIG_DEFAULTS 冻结且只读副本', () => {
  const env = { DSH_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r1-env-')) }

  const defaults = readEngineConfig(env)
  assert.equal(defaults.routing, 'on')
  assert.equal(defaults.autoAssign, true)
  assert.equal(defaults.autoRouteMinScore, 0.08)

  assert.ok(Object.isFrozen(ENGINE_CONFIG_DEFAULTS), 'ENGINE_CONFIG_DEFAULTS 必须被 Object.freeze')
  assert.throws(() => { ENGINE_CONFIG_DEFAULTS.autoRouteMinScore = 0.9 }, TypeError, '默认值对象写入必须抛 TypeError（ESM 严格模式）')
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08)

  assert.equal(Object.isFrozen(defaults), false, 'readEngineConfig 返回的是可变副本')
  defaults.autoRouteMinScore = 0.9
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRouteMinScore, 0.08, '改副本不能污染默认值')

  writeEngineConfig({ autoRouteMinScore: 0.5, routing: 'off', autoAssign: false }, env)
  const merged = readEngineConfig(env)
  assert.equal(merged.autoRouteMinScore, 0.5, '保存值必须覆盖默认值')
  assert.equal(merged.routing, 'off')
  assert.equal(merged.autoAssign, false)
  assert.equal(merged.skillCatalog, ENGINE_CONFIG_DEFAULTS.skillCatalog, '未保存的键仍走默认值')
  assert.equal(merged.reuseReceipt, ENGINE_CONFIG_DEFAULTS.reuseReceipt)

  // null 是「删键」语义：删掉后回到默认值。
  writeEngineConfig({ autoRouteMinScore: null }, env)
  assert.equal(readEngineConfig(env).autoRouteMinScore, 0.08, '删除保存值后应回到默认 0.08')
  assert.equal(readEngineConfig(env).routing, 'off', '未删除的键保持保存值')
  console.log('    合并：默认 0.08 → 保存 0.5 → 删键回 0.08；默认值对象 frozen，返回副本可变')
})

/* ------------------------------------------------------------------ */
/* ⑦ 瘦身档提示段长度 + 主分类引导                                        */
/* ------------------------------------------------------------------ */
await check('⑦ 瘦身档提示段：active=0 与 active=12345 都 ≤160 字符且含「主分类」', () => {
  const emptyDir = newDir()
  const hintEmpty = renderHintSlim({ dataDir: emptyDir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(hintEmpty.length <= 160, `active=0 实长 ${hintEmpty.length}：${hintEmpty}`)
  assert.ok(hintEmpty.includes('主分类'), `active=0 提示段缺「主分类」：${hintEmpty}`)
  assert.ok(hintEmpty.includes('engram_record'), '主分类引导要挂在 engram_record 上')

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
  const hintBig = renderHintSlim({ dataDir: bigDir, hintMode: 'slim', hintSkills: false }, 1400)
  assert.ok(hintBig.length <= 160, `active=12345 实长 ${hintBig.length}：${hintBig}`)
  assert.ok(hintBig.includes('主分类'), `active=12345 提示段缺「主分类」：${hintBig}`)
  assert.ok(hintBig.includes('12345'), '条数要如实写进提示段')
  console.log(`    长度：active=0 → ${hintEmpty.length} 字符；active=12345 → ${hintBig.length} 字符（均 ≤160）`)
})

/* ------------------------------------------------------------------ */
/* ⑤ shadow 落盘：top5 截断 / 只记 id / overlapAt5 自洽                  */
/* ------------------------------------------------------------------ */
await check('⑤ shadow 落盘：top5 截断、tagTop 只留非空 id、overlapAt5 与 tagTop∩typeTop 一致', () => {
  const dir = newDir()
  const tools = toolsOf(dir)
  const record = tools.find((tool) => tool.name === 'engram_record')
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  const intents = ['提交并校验 PPT 课件甲', '提交并校验 PPT 课件乙', '提交并校验 PPT 课件丙', '提交并校验 PPT 课件丁', '提交并校验 PPT 课件戊', '提交并校验 PPT 课件己', '提交并校验 PPT 课件庚', '提交并校验 PPT 课件辛']
  intents.forEach((intent, index) => {
    record.execute({ intent, action: `第 ${index} 种做法：提交并校验`, outcome: index % 2 === 0 ? 'success' : 'failed', typeName: 'PPT / 课件', context: ['提交', 'PPT'], kind: 'step', taskId: `tk-${index}`, stepIndex: 1, stepTotal: 1 })
  })

  const intent = '提交并校验 PPT 课件'
  const payload = recall.execute({ intent, limit: 8, tagShadow: true })
  assert.equal(payload.candidates.length, 8, `候选需 ≥6 才能验证 typeTop 真的截到 5，实际 ${payload.candidates.length}`)

  const ranked8 = rankByTags(readStore(dir), intent, { limit: 8 })
  const ranked5 = rankByTags(readStore(dir), intent, { limit: 5 })
  assert.ok(ranked8.top.length > 5, `标签侧候选需 >5 才能验证 tagTop 截断，实际 ${ranked8.top.length}`)
  assert.deepEqual(
    payload.tagShadow.tagTop.map((item) => item.id),
    ranked5.top.map((item) => item.id),
    'tagShadow.tagTop 必须是 rankByTags 的 top5（不是全部命中）',
  )

  const rows = readUsage(dir, 20)
  const last = rows[rows.length - 1]
  assert.equal(last.tool, 'engram_recall')
  assert.ok(last.shadow !== undefined && last.shadow !== null, 'tagShadow 开启时 usage 行必须有 shadow')
  const shadow = last.shadow

  assert.deepEqual(Object.keys(shadow).sort(), ['overlapAt5', 'tagTop', 'typeTop'], `shadow 字段集合应只有三个键，实际 ${Object.keys(shadow)}`)
  assert.equal(shadow.tagTop.length, 5, `tagTop 必须截到 5，实际 ${shadow.tagTop.length}`)
  assert.equal(shadow.typeTop.length, 5, `typeTop 必须截到 5（候选 8 条），实际 ${shadow.typeTop.length}`)
  assert.ok(shadow.tagTop.every((id) => typeof id === 'string' && id !== ''), `tagTop 里混进了 null/缺 id：${JSON.stringify(shadow.tagTop)}`)
  assert.ok(shadow.typeTop.every((id) => typeof id === 'string' && id !== ''), `typeTop 只记 id（不写正文），实际 ${JSON.stringify(shadow.typeTop)}`)

  assert.deepEqual(shadow.tagTop, payload.tagShadow.tagTop.map((item) => item.id).slice(0, 5), '落盘 tagTop 应与返回体 top5 一致')
  const candidateIds = payload.candidates.map((candidate) => ((candidate.evidence || [])[0] || {}).id).filter((id) => typeof id === 'string' && id !== '')
  assert.deepEqual(shadow.typeTop, candidateIds.slice(0, 5), '落盘 typeTop 应是候选 top5 的 evidence id')

  const expectedOverlap = shadow.tagTop.filter((id) => shadow.typeTop.includes(id)).length
  assert.equal(shadow.overlapAt5, expectedOverlap, `overlapAt5=${shadow.overlapAt5}，但 tagTop∩typeTop=${expectedOverlap}`)
  assert.equal(payload.tagShadow.overlapAt5, shadow.overlapAt5, '落盘与返回体的 overlapAt5 必须一致')
  console.log(`    shadow=${JSON.stringify(shadow)}；候选 8 / tagTop 5 / typeTop 5 / overlap ${shadow.overlapAt5}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
