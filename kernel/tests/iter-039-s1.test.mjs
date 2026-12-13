/**
 * 0.39 经验召回与族搜索 · 模拟真实使用（S39）
 *
 * 场景：模拟模型「不知道族名」时的真实找族流程，验证「只搜不列全」。
 *   1) 临时库造 60 个有经验的动作族 + 3 个「已登记但还没有记录」的空族，模拟族多到列不全；
 *      其中若干族登记了方向标签（含 改课件→插页排版，用来验证「族名 + 方向」双信号）。
 *   2) 模型模拟「不知道族名」：
 *      a. engram_family list query='给 PPT 插页' / '跑测试' / 'git push' 搜族，期望拿到最像的 top-5；
 *      b. 直接 engram_recall({intent:'给研学课 PPT 插页过渡页'})，期望回执 routes[] 给出命中族；
 *      c. 用 routes[0].family 再 engram_recall({family}) 取经验，期望能取到且候选带该族（和方向）。
 *   3) 提示段本身不依赖「列全族」：不含「所有族 / 完整列表」这类要求，含「不知族名先 list query」。
 *   4) 搜不到：完全无关的 query 返回空或极少，不抛错、不硬凑假族。
 *
 * 夹具只用 mkdtemp 造的临时目录（.exp），不读写真实库；被测代码只读，不改 kernel/client。
 * Run: node kernel/tests/iter-039-s1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { renderHint } from '../store.js'

let passed = 0
let failed = 0
const failures = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    const detail = error && error.message ? error.message : String(error)
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail, stack })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 按插件首次启动的方式初始化（绝不碰真实库）              */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')

let fixture = null
try {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-039-s1-realuse-'))
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir) // plugin.js 首次启动干的同一件事
  const tools = buildTools((definition) => definition, { dataDir })
  const toolByName = new Map(tools.map((tool) => [tool.name, tool]))
  const call = (name, args) => {
    const tool = toolByName.get(name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  fixture = { base, dataDir, call, toolByName }
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { base, dataDir, call, toolByName } = fixture

check('步骤0-a 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
    `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
  assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
})

/* -------------------------------------------------------------------------- */
/* 步骤 1：造 60 个有经验的动作族 + 3 个空族                                    */
/* -------------------------------------------------------------------------- */

/** [族名, intent, action]；每条动作都不同，避免被「近似替换」合成一条。 */
const FAMILY_SEEDS = [
  ['写断言', '给插件补宿主契约断言', '先读宿主契约再写断言并跑绿'],
  ['跑校验', '四轮迭代跑校验', '按白盒黑盒真实使用健壮性跑完记结论'],
  ['跑测试', '全量回归跑测试', '先跑内核再跑 UI 并收集失败清单'],
  ['改代码', '修内核状态机的空值分支', '补空值兜底并加回归断言'],
  ['改文档', '更新 README 与 API 文档', '同步接口说明与版本条目'],
  ['git 推送', '把发布仓推到远端', '先核对远端再按策略推送'],
  ['git 提交', '提交本轮 0.39 改动', '写清范围后提交并核对 diff'],
  ['git 查看', '看远端与本地的分叉', '用 log 对比两条历史再决定'],
  ['git 克隆', '把发布仓克隆到临时目录', '克隆后核对 tag 与文件清单'],
  ['定位问题', '定位族搜索结果的排序异常', '先缩小到查询层再逐层加日志'],
  ['改设计', '改族搜索的设计口径', '先写约束再改设计与接口'],
  ['写脚本', '写一键跑四轮的脚本', '按参数化脚本组织四轮命令'],
  ['跑探针', '跑一个失败探针验证缺陷', '先写会红的探针再补实现'],
  ['改路径', '改临时目录的解析路径', '统一 resolve 后再拼子路径'],
  ['改缓存', '改提示段缓存失效条件', '用内容指纹替代 mtime'],
  ['改锁', '改写锁的等待策略', '加心跳与超时清理'],
  ['看日志', '看插件启动失败日志', '先看 apply 日志再定位入口'],
  ['检查进程', '检查占用端口的进程', '列出监听端口再按 pid 收尾'],
  ['迁移数据', '把旧桶布局迁到分族布局', '先备份再在副本试跑迁移'],
  ['修复报错', '修复工具 schema 报错', '去掉与关键字同名参数再验证'],
  ['复现缺陷', '复现召回为零的缺陷', '用最小数据固定复现条件'],
  ['验收产物', '验收 0.39 的产物', '按计划书逐条对验收证据'],
  ['编写文档', '编写 0.39 发布说明', '按能力变更写清版本条目'],
  ['生成产物', '生成发布用的单包', '用 build-release 生成并核对清单'],
  ['整理目录', '整理测试与归档目录', '按年份归档旧计划书'],
  ['沉淀技能', '把四轮流程沉淀成技能', '把步骤写成 SKILL 正文'],
  ['安装注册', '把技能注册到全局', '先确认目录再建链接'],
  ['部署发布', '部署发布仓的新版本', '先打包再打 tag'],
  ['修改配置', '修改引擎的召回参数', '改设置后核对生效层次'],
  ['回滚恢复', '回滚坏版本到上一个 tag', '先备份再按 tag 恢复'],
  ['分类整理', '整理族与标签的对应', '先归一旧名再合并近义族'],
  ['分析调研', '分析族搜索的匹配信号', '用真实库样本统计命中率'],
  ['对比结果', '对比两版搜索的效果', '用同一组查询逐条对比 top5'],
  ['统计结果', '统计召回候选的族分布', '按族计候选条数再算占比'],
  ['转换格式', '把 xlsx 转成 csv', '保留表头后按行转出'],
  ['阅读资料', '阅读 0.39 计划书与提交', '摘出验收口径再动手'],
  ['核对结果', '核对全量测试的结果', '按文件列出失败与通过'],
  ['新建产物', '新建一页过渡页模板', '定母版与占位再落页'],
  ['补充内容', '补充换代课的课堂活动', '按环节补足互动任务'],
  ['生成课件', '生成研学课的课件骨架', '先列环节再生成页面'],
  ['导出表格', '导出统计表给教研组', '先定列再导出 xlsx'],
  ['整理笔记', '整理会议笔记成纪要', '按结论与待办重排'],
  ['部署插件', '把插件装到桌面 profile', '先打包再装到目标 profile'],
  ['备份数据', '备份经验库再动结构', '打包到备份目录后校验条数'],
  ['解析 asar', '解析宿主 asar 里的入口', '按偏移读入口再核对模块'],
  ['读取文件', '读取计划书正文', '按行读入再做摘要'],
  ['写入文件', '写入测试结果文件', '先写临时文件再改名'],
  ['移动文件', '把产物移到发布仓', '先核对目标再移动'],
  ['复制文件', '把模板复制到新目录', '复制后核对字节一致'],
  ['删除文件', '删掉过期的临时产物', '先确认路径再删除'],
  ['新建目录', '新建四轮测试的目录', '按轮次建子目录'],
  ['搜索文本', '搜索仓库里的旧族名', '按关键词列出命中行'],
  ['检查路径', '检查数据目录是否可写', '用探针文件验证再清理'],
  ['启动程序', '启动开发服务器看页面', '先看端口再启动'],
  ['跑 workflow', '跑一次多智能体工作流', '按阶段分工再汇总'],
  ['安装插件', '安装新插件到 profile', '先查版本再安装并验证工具面'],
  ['同步技能', '把技能同步到全局目录', '先比对再同步差异'],
  ['改 provider', '改记忆提供者的设置', '先读映射再改数据目录'],
  ['重命名目录', '重命名归档目录', '先查引用再改名'],
]

const PPT_FAMILY = '改课件'
const PPT_INTENT = '给研学课 PPT 插入过渡页并统一版式'
const PPT_ACTION_A = '先定母版再插过渡页，最后统一版式'
const PPT_INTENT_B = '研学课 PPT 课件补过渡页与版式检查'
const PPT_ACTION_B = '重排插页占位再补过渡页'
const PPT_DIRECTION = '插页排版'

const recordProblems = []
const idByFamily = new Map()
const record = (family, intent, action) => {
  try {
    const receipt = call('engram_record', { intent, action, outcome: 'success', family, typeName: '开发' })
    if (receipt.skipped === true) {
      recordProblems.push(`族「${family}」被拒记：${JSON.stringify(receipt)}`)
      return null
    }
    if (receipt.action !== 'added') {
      recordProblems.push(`族「${family}」没落库：${JSON.stringify(receipt)}`)
      return null
    }
    if (!idByFamily.has(family)) idByFamily.set(family, receipt.id)
    return receipt
  } catch (error) {
    recordProblems.push(`族「${family}」记录抛错：${error && error.message ? error.message : error}`)
    return null
  }
}
for (const [family, intent, action] of FAMILY_SEEDS) record(family, intent, action)
let pptAnchor = record(PPT_FAMILY, PPT_INTENT, PPT_ACTION_A)
record(PPT_FAMILY, PPT_INTENT_B, PPT_ACTION_B)

check('步骤1-a 60 个动作族各记一条经验（族多到列不全的库）', () => {
  assert.equal(recordProblems.length, 0, recordProblems.join('；'))
  assert.ok(FAMILY_SEEDS.length >= 55, `填的族只有 ${FAMILY_SEEDS.length} 个`)
  assert.ok(idByFamily.size >= 55, `真正落库的族只有 ${idByFamily.size} 个：${[...idByFamily.keys()].join('、')}`)
  assert.ok(String(pptAnchor && pptAnchor.id || '').startsWith('ex_'), '改课件锚点经验没有 id')
})

// 真实库里「已登记但还没记录」的空族是合法状态（engram_family create 路径），它们同样会被 list 看到。
const EMPTY_FAMILIES = ['迁移旧库', '压缩日志', '扫描依赖']
const emptyProblems = []
for (const family of EMPTY_FAMILIES) {
  try {
    const receipt = call('engram_family', { action: 'create', family })
    if (receipt.family !== family) emptyProblems.push(`空族「${family}」回执不对：${JSON.stringify(receipt)}`)
  } catch (error) {
    emptyProblems.push(`空族「${family}」创建抛错：${error && error.message ? error.message : error}`)
  }
}

check('步骤1-b 登记 3 个空族（engram_family create；真实库也可能有 0 条族）', () => {
  assert.equal(emptyProblems.length, 0, emptyProblems.join('；'))
})

/** 登记方向标签（0.39 搜族会同时匹配族名 + 该族方向标签）。 */
const DIRECTION_SEEDS = [
  [PPT_FAMILY, PPT_DIRECTION],
  ['写断言', '契约断言'],
  ['跑测试', '回归套件'],
  ['改代码', '热修'],
  ['定位问题', '二分定位'],
  ['导出表格', '合并单元格'],
  ['git 推送', '远端强推'],
]
const directionProblems = []
for (const [family, direction] of DIRECTION_SEEDS) {
  const anchorId = idByFamily.get(family)
  if (!anchorId) {
    directionProblems.push(`族「${family}」没有锚点经验，无法登记方向`)
    continue
  }
  try {
    const receipt = call('engram_type', {
      action: 'label',
      id: anchorId,
      labels: [direction],
      facet: 'direction',
      family,
      tagDescription: '0.39 真实使用模拟：族内方向',
    })
    if (!Array.isArray(receipt.labels) || !receipt.labels.includes(direction)) {
      directionProblems.push(`方向「${direction}」没登记到族「${family}」：${JSON.stringify(receipt)}`)
    }
  } catch (error) {
    directionProblems.push(`方向「${direction}」登记抛错：${error && error.message ? error.message : error}`)
  }
}

check('步骤1-c 给 7 个族登记方向标签（含 改课件→插页排版）', () => {
  assert.equal(directionProblems.length, 0, directionProblems.join('；'))
})

let fullList = null
check('步骤1-d 全量 list 能看到 60+ 个族（含 3 个空族）', () => {
  fullList = call('engram_family', { action: 'list' })
  assert.ok(Array.isArray(fullList.families), `list 没返回 families：${JSON.stringify(fullList)}`)
  const names = new Set(fullList.families.map((item) => item.family))
  for (const family of [PPT_FAMILY, '写断言', '跑校验', '改代码', '改文档', 'git 推送', '定位问题']) {
    assert.ok(names.has(family), `全量 list 里没有族「${family}」`)
  }
  for (const family of EMPTY_FAMILIES) {
    assert.ok(names.has(family), `空族「${family}」没出现在 list 里`)
  }
  assert.ok(fullList.families.length >= 60, `族总数只有 ${fullList.families.length}，模拟不了「列不全」`)
})

/** 已知真实族集合：用于断言搜索结果不凭空造族（空族也算真实存在）。 */
const knownFamilies = new Set((fullList && Array.isArray(fullList.families) ? fullList.families : [])
  .map((item) => item.family))

/* -------------------------------------------------------------------------- */
/* 步骤 2a：不知道族名 → engram_family list query=<任务描述> 搜族                   */
/* -------------------------------------------------------------------------- */

const SEARCH_CASES = [
  { query: '给 PPT 插页', expect: PPT_FAMILY, label: '给 PPT 插页' },
  { query: '跑测试', expect: '跑测试', label: '跑测试' },
  { query: 'git push', expect: 'git 推送', label: 'git push' },
]
const searchResults = new Map()
const searchProblems = []
for (const item of SEARCH_CASES) {
  try {
    const receipt = call('engram_family', { action: 'list', query: item.query })
    searchResults.set(item.query, receipt)
    if (!Array.isArray(receipt.families)) {
      searchProblems.push(`query=${item.query} 没返回 families：${JSON.stringify(receipt)}`)
      continue
    }
    const names = receipt.families.map((entry) => entry.family)
    if (!names.includes(item.expect)) {
      searchProblems.push(`query=${item.query} 的候选里没有「${item.expect}」：${JSON.stringify(names)}`)
    }
  } catch (error) {
    searchProblems.push(`query=${item.query} 抛错：${error && error.message ? error.message : error}`)
  }
}

check('步骤2a-1 query=给 PPT 插页 / 跑测试 / git push 都能把目标族搜进候选', () => {
  assert.equal(searchProblems.length, 0, searchProblems.join('；'))
})

check('步骤2a-2 搜族回执只含「搜到的族」且最多 5 条（只搜不列全）', () => {
  const problems = []
  for (const item of SEARCH_CASES) {
    const receipt = searchResults.get(item.query)
    if (!receipt || !Array.isArray(receipt.families)) {
      problems.push(`query=${item.query} 没有可检查的回执`)
      continue
    }
    if (receipt.families.length > 5) {
      problems.push(`query=${item.query} 返回了 ${receipt.families.length} 条：${JSON.stringify(receipt.families.map((entry) => entry.family))}`)
    }
    for (const entry of receipt.families) {
      if (!(Number(entry.score) > 0)) {
        problems.push(`query=${item.query} 的回执混进了没有分数的族「${entry.family}」：${JSON.stringify(entry)}`)
      }
      if (!knownFamilies.has(entry.family)) {
        problems.push(`query=${item.query} 回执里出现库里没有的族「${entry.family}」`)
      }
    }
  }
  assert.equal(problems.length, 0, problems.join('；'))
})

check('步骤2a-3 搜族回执带 total（全库族数），用于说明「还有多少没列」', () => {
  for (const item of SEARCH_CASES) {
    const receipt = searchResults.get(item.query)
    assert.ok(receipt && Number(receipt.total) >= 60,
      `query=${item.query} 的 total 不对：${JSON.stringify(receipt && receipt.total)}`)
    assert.equal(receipt.query, item.query, `query=${item.query} 回执的 query 字段不对：${receipt.query}`)
  }
})

/* -------------------------------------------------------------------------- */
/* 步骤 2b：直接给 intent，回执 routes[] 带命中族                                */
/* -------------------------------------------------------------------------- */

const RECALL_INTENT = '给研学课 PPT 插页过渡页'
const recall = call('engram_recall', { intent: RECALL_INTENT })

check('步骤2b-1 engram_recall({intent}) 回执顶层 routes[] 给出命中族（≤3）', () => {
  assert.ok(Array.isArray(recall.routes), `回执没有 routes[]：${JSON.stringify(recall)}`)
  assert.ok(recall.routes.length > 0, `routes[] 是空的：${JSON.stringify(recall)}`)
  assert.ok(recall.routes.length <= 3, `routes[] 超过 3 条：${JSON.stringify(recall.routes)}`)
  for (const route of recall.routes) {
    assert.equal(typeof route.family, 'string', `route 没有族名：${JSON.stringify(route)}`)
    assert.ok(route.family.trim() !== '', `route 的族名是空的：${JSON.stringify(route)}`)
    assert.ok(Number(route.count) > 0, `route 的 count 不是正数：${JSON.stringify(route)}`)
    assert.ok(knownFamilies.has(route.family), `routes 里出现库里没有的族「${route.family}」`)
  }
})

check('步骤2b-2 routes 里能看到和「PPT 插页」最相关的族（改课件）', () => {
  assert.ok(Array.isArray(recall.routes) && recall.routes.length > 0, 'routes 缺失，无法判断命中族')
  assert.ok(recall.routes.some((route) => route.family === PPT_FAMILY),
    `routes 里没有「${PPT_FAMILY}」：${JSON.stringify(recall.routes)}`)
})

check('步骤2b-3 工具描述怎么说就怎么给：承诺 evidence[].family 时默认回执要能读到', () => {
  // 0.39 的 engram_recall 描述写了「candidates[].evidence[].family 是每条所属族」。
  // 模型是按描述读回执的：要么默认回执带这个字段，要么描述别承诺它（只承诺 routes）。
  const description = String(toolByName.get('engram_recall').description || '')
  if (!/candidates\[\]\.evidence\[\]\.family/u.test(description)) return
  assert.ok(Array.isArray(recall.candidates) && recall.candidates.length > 0, '回执没有候选，无法读证据族')
  const evidenceRows = recall.candidates.flatMap((candidate) => (Array.isArray(candidate.evidence) ? candidate.evidence : []))
  assert.ok(evidenceRows.length > 0, '候选里没有 evidence')
  const withFamily = evidenceRows.filter((entry) => typeof entry.family === 'string' && entry.family.trim() !== '')
  assert.ok(withFamily.length > 0, `描述承诺 evidence[].family，但默认回执一条族名都没有：${JSON.stringify(recall.candidates)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 2c：用 routes[0].family 回头取该族经验                                  */
/* -------------------------------------------------------------------------- */

check('步骤2c-1 用 routes[0].family 调 engram_recall({family}) 能取到经验', () => {
  const routeFamily = Array.isArray(recall.routes) && recall.routes[0] ? recall.routes[0].family : ''
  assert.ok(typeof routeFamily === 'string' && routeFamily !== '',
    'routes[0].family 缺失，无法按 routes 给的族名取经验')
  const reply = call('engram_recall', { family: routeFamily })
  assert.equal(reply.mode, 'family', `mode 不对：${JSON.stringify(reply.mode)}`)
  assert.equal(reply.family, routeFamily, `family 回执不对：${JSON.stringify(reply.family)}`)
  assert.ok(Number(reply.count) > 0, `族「${routeFamily}」里没有可见经验：${JSON.stringify(reply)}`)
  assert.ok(Array.isArray(reply.candidates) && reply.candidates.length > 0, `族「${routeFamily}」没给出候选`)
  for (const candidate of reply.candidates) {
    assert.equal(candidate.family, routeFamily, `候选没带族名：${JSON.stringify(candidate)}`)
  }
})

check('步骤2c-2 按已知族名兜底取经验：候选带该族与方向（对象=描述+族+方向）', () => {
  const reply = call('engram_recall', { family: PPT_FAMILY })
  assert.equal(reply.mode, 'family', `mode 不对：${JSON.stringify(reply.mode)}`)
  assert.equal(reply.family, PPT_FAMILY, `family 回执不对：${JSON.stringify(reply.family)}`)
  assert.equal(reply.count, 2, `族内条数不对：${JSON.stringify(reply.count)}`)
  for (const candidate of reply.candidates) {
    assert.equal(candidate.family, PPT_FAMILY, `候选没带族名：${JSON.stringify(candidate)}`)
  }
  const hasDirection = reply.candidates.some((candidate) => (
    Array.isArray(candidate.context) ? candidate.context : (Array.isArray(candidate.tags) ? candidate.tags : [])
  ).includes(PPT_DIRECTION))
  assert.ok(hasDirection, `候选里看不到方向「${PPT_DIRECTION}」：${JSON.stringify(reply.candidates)}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 3：提示段不依赖「列全族」，教「不知族名先搜」                            */
/* -------------------------------------------------------------------------- */

check('步骤3-a 瘦身提示段含「不知族名先 list query」的搜族指引', () => {
  const hint = renderHint({ dataDir }, 900)
  assert.ok(hint.length > 0, '提示段是空的')
  assert.match(hint, /不知族名先[^。\n]*list query/u, `提示段没教「不知族名先 list query」：${hint}`)
  assert.match(hint, /族=可复用动作/u, `提示段没写「族=可复用动作」：${hint}`)
  assert.match(hint, /engram_recall\(intent=/u, `提示段没教 engram_recall(intent=...)：${hint}`)
})

check('步骤3-b 提示段不要求「列全族」（不含 所有族/完整列表/列出全部）', () => {
  const hint = renderHint({ dataDir }, 900)
  assert.doesNotMatch(hint, /所有族|完整列表|列出全部|列全族|全量列族/u, `提示段在要求列全族：${hint}`)
  assert.ok(hint.length <= 360, `提示段超出 360 字软上限：${hint.length} 字`)
})

check('步骤3-c 工具描述同样「只搜不列全」：engram_family/engram_recall 都指向 query 搜族', () => {
  const familyDesc = String(toolByName.get('engram_family').description || '')
  const recallDesc = String(toolByName.get('engram_recall').description || '')
  assert.match(familyDesc, /query/u, `engram_family 描述没提 query 搜族：${familyDesc}`)
  assert.match(familyDesc, /top 5/u, `engram_family 描述没写返回 top 5：${familyDesc}`)
  assert.doesNotMatch(familyDesc, /所有族|完整列表|列出全部|列全族/u, `engram_family 描述在要求列全族：${familyDesc}`)
  assert.match(recallDesc, /不知[道]?族名先[^。]*engram_family list query/u,
    `engram_recall 描述没教「不知族名先 engram_family list query」：${recallDesc}`)
  assert.match(recallDesc, /routes\[\]\.family/u, `engram_recall 描述没写结果怎么读（routes[].family）：${recallDesc}`)
  assert.doesNotMatch(recallDesc, /所有族|完整列表|列出全部|列全族/u, `engram_recall 描述在要求列全族：${recallDesc}`)
})

/* -------------------------------------------------------------------------- */
/* 步骤 4：搜不到时不硬凑假族                                                    */
/* -------------------------------------------------------------------------- */

check('步骤4-a 完全无关的 query 返回空或极少，且不抛错', () => {
  const receipt = call('engram_family', { action: 'list', query: '火星殖民咖啡机' })
  assert.ok(Array.isArray(receipt.families), `回执没有 families：${JSON.stringify(receipt)}`)
  assert.ok(receipt.families.length <= 2,
    `无关 query 返回了 ${receipt.families.length} 条：${JSON.stringify(receipt.families.map((entry) => entry.family))}`)
  assert.ok(Number(receipt.total) >= 60, `无关 query 也要回报全库族数：${JSON.stringify(receipt.total)}`)
  for (const entry of receipt.families) {
    assert.ok(knownFamilies.has(entry.family), `无关 query 硬凑了假族「${entry.family}」`)
  }
})

check('步骤4-b 纯英文垃圾词 / 纯停用词 query 返回空，不硬凑', () => {
  const garbage = call('engram_family', { action: 'list', query: 'zzzqqqxxx' })
  assert.deepEqual(garbage.families, [], `垃圾词 query 硬凑了族：${JSON.stringify(garbage.families)}`)
  const stopwords = call('engram_family', { action: 'list', query: '给 的 了' })
  assert.deepEqual(stopwords.families, [], `纯停用词 query 硬凑了族：${JSON.stringify(stopwords.families)}`)
})

/* -------------------------------------------------------------------------- */

fs.rmSync(base, { recursive: true, force: true })

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) {
  console.log('')
  console.log('失败详情：')
  for (const item of failures) {
    console.log(`- ${item.name}`)
    console.log(`  ${item.detail}`)
  }
  console.log('')
  console.log('复现命令：node kernel/tests/iter-039-s1.test.mjs')
  process.exit(1)
}
