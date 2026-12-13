/**
 * 0.40 R1 健壮性对抗（标签分级收敛：删 action 面 + 父组，留三面）
 *
 * 覆盖《计划书-0.40-标签分级收敛》与任务书对抗清单：
 *  1. `tagTree` 对抗：空行 / 无 context / context 非数组 / 未登记词 / 只有 action 词
 *     —— 不崩、只出 direction/topic/quality 三面、total 正确、未登记不冒充；
 *  2. `saveTagOverride` / `updateTagFacet` 的 facet 对抗：null/number/对象/数组/空串/
 *     'ACTION'/'action'/'Action'/旧词 'object' —— 明确拒、不写盘；
 *  3. 词表兼容：磁盘上遗留 `facet:'action'` 的 override —— 加载不炸、`facetOf` 仍返回 action、
 *     `parentOfTag` 仍归 action、`tagTree` 不展示 action；
 *  4. `parentOfTag` 对抗：null/空串/不可见字符/未登记/各面 —— 不崩；
 *  5. 并发：两子进程同时 `engram_type label(topic)` + `engram_record` —— 不互相破坏（不丢行、不重复登记词表）。
 *
 * 约定：
 *  - 只读源码；所有夹具建在 os.tmpdir()（fs.mkdtempSync），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp；
 *  - 每个断言带「观测值 + 期望」，失败消息直接可当缺陷复现记录；
 *  - [缺陷] 开头的用例断言的是计划书/任务书口径；失败即代表实现与口径不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-040-r1.test.mjs
 * 退出码 0 = 全过。
 */
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { buildTools } from '../tools.js'
import {
  clearStoreReadCache,
  ensureDefaultTypes,
  readStore,
  writeStore,
} from '../store.js'
import {
  ensureTagOverrides,
  facetOf,
  readTagOverrides,
  registrySnapshot,
  resetTagOverridesForTests,
  saveTagOverride,
  updateTagFacet,
  wordlistUnreadable,
} from '../tag-registry.js'
import { parentOfTag, tagTree } from '../family-tools.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log('       复现命令：node kernel/tests/iter-040-r1.test.mjs')
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log('       复现命令：node kernel/tests/iter-040-r1.test.mjs')
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/* ------------------------------------------------------------------ */
/* 夹具与工具                                                          */
/* ------------------------------------------------------------------ */

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_EXP = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
const temps = []

/** 新建临时数据目录；顺手断言绝不落在真实库上。 */
function newDir(tag) {
  // 词表覆盖是进程级单例：每个夹具先回到内建词，避免上一个夹具的方向/用户词串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-040-r1-${tag}-`))
  const resolved = path.resolve(dir)
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir())), `夹具越界（不在 tmp）：${resolved}`)
  assert.ok(!resolved.startsWith(path.resolve(REAL_EXP)), `夹具越界（撞真实库）：${resolved}`)
  temps.push(dir)
  return dir
}

function makeTools(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
  return (name, args = {}) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `工具不存在：${name}`)
    return tool.execute(args)
  }
}

/** 递归快照：相对路径 → `size:mtimeMs:sha1`。用来验「拒绝时不写盘」。 */
function snapshotFiles(root) {
  const out = new Map()
  const walk = (dir, base) => {
    let entries = []
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const rel = base === '' ? entry.name : `${base}/${entry.name}`
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) { walk(full, rel); continue }
      try {
        const stat = fs.statSync(full)
        const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex')
        out.set(rel, `${stat.size}:${stat.mtimeMs}:${hash}`)
      } catch { /* 读不到的瞬态文件不算 */ }
    }
  }
  walk(root, '')
  return out
}

function diffSnapshots(before, after) {
  const diffs = []
  for (const [rel, signature] of before) {
    if (!after.has(rel)) diffs.push(`删除 ${rel}`)
    else if (after.get(rel) !== signature) diffs.push(`改动 ${rel}`)
  }
  for (const rel of after.keys()) if (!before.has(rel)) diffs.push(`新增 ${rel}`)
  return diffs.sort()
}

function assertNoWrite(label, dir, before) {
  const diffs = diffSnapshots(before, snapshotFiles(dir))
  assert.deepEqual(diffs, [], `${label}：拒绝后仍写盘（${diffs.join('；')}）`)
}

/** 期望抛业务错误；返回 error（带消息可读化）。observe 在「没抛」时补充现场证据。 */
function expectThrow(label, fn, pattern, observe) {
  let result
  let error = null
  try {
    result = fn()
  } catch (caught) {
    error = caught
  }
  const extra = error === null && typeof observe === 'function' ? `；观测：${observe()}` : ''
  assert.ok(
    error !== null,
    `${label}：应抛业务错误明确拒绝，实际未抛（返回 ${JSON.stringify(result)}${extra}）`,
  )
  assert.ok(error instanceof Error, `${label}：抛出的不是 Error：${String(error)}`)
  if (pattern !== undefined) {
    assert.match(String(error.message), pattern, `${label}：错误信息没说清拒绝原因：${error.message}`)
  }
  return error
}

function tagRegistryFile(dir) {
  return path.join(dir, 'tag-registry.json')
}

function writeTagRegistryRaw(dir, tags) {
  fs.writeFileSync(tagRegistryFile(dir), `${JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), tags }, null, 2)}\n`, 'utf8')
}

function readTagRegistryRaw(dir) {
  return JSON.parse(fs.readFileSync(tagRegistryFile(dir), 'utf8'))
}

function listTempFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')).sort()
  } catch {
    return []
  }
}

/** 树里某面的全部子节点（children 拍平）。 */
function treeChildren(tree, facet) {
  const groups = tree.facets[facet]
  if (!Array.isArray(groups)) return []
  return groups.flatMap((group) => (Array.isArray(group && group.children) ? group.children : []))
}

/** 树里所有子节点（三面合并）。 */
function allTreeChildren(tree) {
  return Object.keys(tree.facets).flatMap((facet) => treeChildren(tree, facet))
}

const SEED_ROW_ID = 'ex_040_robust_seed'

/** 铺一条经验行（绕过写路径校验，专测读侧/工具 label 面）。 */
function seedRow(dataDir, id = SEED_ROW_ID) {
  ensureDefaultTypes(dataDir)
  const store = readStore(dataDir)
  store.experiences.push({
    id,
    intent: '健壮性夹具：铺一条待打标签的经验',
    action: '建夹具 → 铺行',
    outcome: 'success',
    G: 0.5,
    ts: '2026-11-20T00:00:00.000Z',
    typeId: 'ty_dev',
    typeName: '开发',
    context: [],
  })
  writeStore(dataDir, store)
  clearStoreReadCache(dataDir)
}

/* ------------------------------------------------------------------ */
/* 1. tagTree 对抗                                                     */
/* ------------------------------------------------------------------ */

check('tagTree：[]/undefined/null/字符串/数字/对象入参 → 不崩、total=0、只出三面', () => {
  const inputs = [[], undefined, null, 'rows', 42, { experiences: [] }]
  for (const input of inputs) {
    const tree = tagTree(input)
    const label = JSON.stringify(input) === undefined ? String(input) : JSON.stringify(input)
    assert.deepEqual(
      Object.keys(tree.facets).sort(),
      ['direction', 'quality', 'topic'],
      `${label}：应只出 direction/topic/quality 三面，实际 ${JSON.stringify(Object.keys(tree.facets))}`,
    )
    assert.equal(tree.total, 0, `${label}：空入参 total 应为 0，实际 ${tree.total}`)
    assert.ok(!('action' in tree.facets), `${label}：0.40 起不应出现 action 面`)
  }
})

check('tagTree：空行/无 context/context 非数组/未登记词 → 不崩、未登记不冒充、total=有效行数', () => {
  const rows = [
    null,
    undefined,
    '',
    0,
    {},
    { context: '上下文给成字符串' },
    { context: null },
    { context: 123 },
    { context: [null, undefined, '', 7] },
    { context: ['未登记火星词040'] },
  ]
  const tree = tagTree(rows)
  // 只数非 null 对象行（6 个）；空行/原始值不是可见行，不进分母。
  assert.equal(tree.total, 6, `total 应为有效行数 6，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  assert.ok(!('action' in tree.facets), '不应出现 action 面')
  const names = allTreeChildren(tree).map((item) => item.name)
  assert.ok(!names.includes('未登记火星词040'), `未登记词不应冒充进树：${JSON.stringify(names.slice(0, 5))}…`)
  for (const name of names) {
    assert.notEqual(facetOf(name), null, `树里出现了未登记词「${name}」`)
  }
})

check('tagTree：只有 action 词 → 不崩、无 action 面、action 词不落别的面', () => {
  const tree = tagTree([
    { context: ['提交', '推送'] },
    { context: ['校验'] },
    { context: ['push'] },
  ])
  assert.equal(tree.total, 3, `total 应为 3，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  assert.equal(tree.facets.action, undefined, '0.40 起 tagTree 不应返回 action 面')
  const names = allTreeChildren(tree).map((item) => item.name)
  for (const actionWord of ['提交', '推送', '校验']) {
    assert.ok(!names.includes(actionWord), `action 词「${actionWord}」不应落进可见三面`)
  }
  for (const name of names) {
    assert.ok(
      ['direction', 'topic', 'quality'].includes(facetOf(name)),
      `树里出现了非可见面词「${name}」（facet=${facetOf(name)}）`,
    )
  }
})

check('tagTree：同一条重复词只计一次、别名归一、覆盖率分母正确', () => {
  // 第一行里 研学课 重复 + 别名 研学 归一；第二行再出现一次 → 2/2 = 1。
  const tree = tagTree([
    { context: ['研学课', '研学课', '研学'] },
    { context: ['研学课'] },
  ])
  assert.equal(tree.total, 2, `total 应为 2，实际 ${tree.total}`)
  const child = treeChildren(tree, 'topic').find((item) => item.name === '研学课')
  assert.ok(child, `topic 面应有「研学课」：${JSON.stringify(treeChildren(tree, 'topic').map((item) => item.name))}`)
  assert.equal(child.count, 2, `同条重复词应只计一次（count=2），实际 ${child.count}`)
  assert.equal(child.coverage, 1, `覆盖率应为 2/2=1，实际 ${child.coverage}`)
  const parents = (tree.facets.topic || []).filter((group) => group.children.some((item) => item.name === '研学课'))
  assert.equal(parents.length, 1, '同一个词不应出现在多个父级下')
  assert.equal(parents[0].parent, 'topic', `0.40 父级=面名，实际 ${parents[0].parent}`)
})

check('tagTree：direction 面正常展示（已登记方向词，父级=direction）', () => {
  const dir = newDir('tree-direction')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  const tree = tagTree([
    { context: ['契约断言'] },
    { context: ['契约断言'] },
    { context: ['假绿'] },
  ])
  assert.equal(tree.total, 3, `total 应为 3，实际 ${tree.total}`)
  const directionChild = treeChildren(tree, 'direction').find((item) => item.name === '契约断言')
  assert.ok(directionChild, `direction 面应有「契约断言」：${JSON.stringify(tree.facets.direction)}`)
  assert.equal(directionChild.count, 2, `direction 词 count 应为 2，实际 ${directionChild.count}`)
  assert.equal(directionChild.coverage, 0.6667, `覆盖率应为 2/3≈0.6667，实际 ${directionChild.coverage}`)
  const directionParent = tree.facets.direction.find((group) => group.children.some((item) => item.name === '契约断言'))
  assert.equal(directionParent.parent, 'direction', `direction 父级应为面名，实际 ${directionParent.parent}`)
  const qualityChild = treeChildren(tree, 'quality').find((item) => item.name === '假绿')
  assert.equal(qualityChild.count, 1, `quality 词「假绿」count 应为 1，实际 ${qualityChild && qualityChild.count}`)
})

/* ------------------------------------------------------------------ */
/* 2. saveTagOverride / updateTagFacet 的 facet 对抗                   */
/* ------------------------------------------------------------------ */

const ADVERSE_FACETS = [
  ['null', null],
  ['number', 7],
  ['plainObject', { facet: 'topic' }],
  ['array', ['topic']],
  ['emptyArray', []],
  ['emptyString', ''],
  ['upperACTION', 'ACTION'],
  ['lowerAction', 'action'],
  ['mixedAction', 'Action'],
  ['legacyObject', 'object'],
  ['boolean', true],
]

check('正控：saveTagOverride/updateTagFacet 合法面可登记、可改面，且不留 .tmp', () => {
  const dir = newDir('facet-positive')
  saveTagOverride(dir, { name: '正控主题词', facet: 'topic' })
  assert.equal(facetOf('正控主题词'), 'topic', '正的 topic 登记应立刻生效')
  let file = readTagRegistryRaw(dir)
  assert.equal(file.tags.length, 1, `词表应有 1 条，实际 ${file.tags.length}`)
  assert.equal(file.tags[0].facet, 'topic', `登记面应为 topic，实际 ${file.tags[0].facet}`)
  updateTagFacet(dir, { name: '正控主题词', facet: 'quality' })
  assert.equal(facetOf('正控主题词'), 'quality', '改面应立刻生效')
  file = readTagRegistryRaw(dir)
  assert.equal(file.tags.length, 1, `改面不应新增条目，实际 ${file.tags.length}`)
  assert.equal(file.tags[0].facet, 'quality', `改面后应为 quality，实际 ${file.tags[0].facet}`)
  assert.deepEqual(listTempFiles(dir), [], '写盘成功后不应残留 .tmp 临时文件')
})

for (const [label, facet] of ADVERSE_FACETS) {
  check(`saveTagOverride：facet=${label} → 抛错明确拒、不写盘、不污染内存词表`, () => {
    const dir = newDir(`facet-save-${label}`)
    const name = `坏面词${label}`
    const before = snapshotFiles(dir)
    expectThrow(
      `saveTagOverride facet=${label}`,
      () => saveTagOverride(dir, { name, facet }),
      /标签面|facet/i,
      () => `facetOf=${facetOf(name)}，tag-registry.json=${fs.existsSync(tagRegistryFile(dir)) ? '已生成' : '未生成'}`,
    )
    assert.equal(facetOf(name), null, `被拒的 facet=${label} 不应进内存词表（facetOf=${facetOf(name)}）`)
    assertNoWrite(`saveTagOverride facet=${label}`, dir, before)
    assert.equal(fs.existsSync(tagRegistryFile(dir)), false, `facet=${label} 被拒后不应生成 tag-registry.json`)
    assert.deepEqual(listTempFiles(dir), [], `facet=${label} 被拒后不应残留 .tmp`)
  })
}

for (const [label, facet] of ADVERSE_FACETS) {
  check(`updateTagFacet：facet=${label} → 抛错明确拒、不写盘、不改内存面`, () => {
    const dir = newDir(`facet-update-${label}`)
    saveTagOverride(dir, { name: '已有主题词', facet: 'topic' })
    const before = snapshotFiles(dir)
    expectThrow(
      `updateTagFacet facet=${label}`,
      () => updateTagFacet(dir, { name: '已有主题词', facet }),
      /标签面|facet/i,
      () => {
        const raw = fs.existsSync(tagRegistryFile(dir)) ? readTagRegistryRaw(dir) : null
        return `内存面=${facetOf('已有主题词')}，磁盘面=${raw && raw.tags[0] ? raw.tags[0].facet : '(无)'}`
      },
    )
    assert.equal(facetOf('已有主题词'), 'topic', `被拒的 facet=${label} 不应改内存面（实际 ${facetOf('已有主题词')}）`)
    assertNoWrite(`updateTagFacet facet=${label}`, dir, before)
    assert.deepEqual(listTempFiles(dir), [], `facet=${label} 被拒后不应残留 .tmp`)
  })
}

check('updateTagFacet：未登记/空名/方向缺族 → 明确拒、不写盘', () => {
  const dir = newDir('facet-update-negative')
  saveTagOverride(dir, { name: '已有主题词', facet: 'topic' })
  const before = snapshotFiles(dir)
  expectThrow('未登记词改面', () => updateTagFacet(dir, { name: '不存在的词', facet: 'quality' }), /未登记|不存在/i)
  expectThrow('空名改面', () => updateTagFacet(dir, { name: '', facet: 'quality' }), /不能为空|empty/i)
  expectThrow('方向缺族', () => updateTagFacet(dir, { name: '已有主题词', facet: 'direction' }), /归属族|family/)
  assertNoWrite('updateTagFacet 负向', dir, before)
  assert.equal(facetOf('已有主题词'), 'topic', '拒绝路径不应改面')
})

check('engram_type label：facet=action 明确拒、不写词表、不改行标签', () => {
  const dir = newDir('label-action')
  seedRow(dir)
  const call = makeTools(dir)
  expectThrow(
    'label facet=action',
    () => call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['新动作词'], facet: 'action' }),
    /facet|标签面|action/i,
  )
  assert.equal(facetOf('新动作词'), null, '被拒的 action 新词不应进内存词表')
  assert.equal(fs.existsSync(tagRegistryFile(dir)), false, '被拒的 action 新词不应写盘')
  clearStoreReadCache(dir)
  assert.deepEqual(readStore(dir).experiences[0].context, [], '被拒后行标签不应被改动')
})

check('engram_type label：facet=数组 → 应明确拒、不写词表（facet 被 String 强转）', () => {
  const dir = newDir('label-array')
  seedRow(dir)
  const call = makeTools(dir)
  expectThrow(
    'label facet=数组',
    () => call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['工具数组词'], facet: ['topic'] }),
    /facet|标签面/i,
    () => {
      clearStoreReadCache(dir)
      const context = readStore(dir).experiences[0].context
      return `facetOf=${facetOf('工具数组词')}，tag-registry.json=${fs.existsSync(tagRegistryFile(dir)) ? '已生成' : '未生成'}，行标签=${JSON.stringify(context)}`
    },
  )
  assert.equal(facetOf('工具数组词'), null, `facet=数组 被强转成 topic 后写进了词表（facetOf=${facetOf('工具数组词')}）`)
  assert.equal(fs.existsSync(tagRegistryFile(dir)), false, 'facet=数组 被拒后不应生成 tag-registry.json')
  clearStoreReadCache(dir)
  assert.deepEqual(readStore(dir).experiences[0].context, [], 'facet=数组 被拒后行标签不应被改动')
})

/* ------------------------------------------------------------------ */
/* 3. 词表兼容：磁盘遗留 facet:'action'                                 */
/* ------------------------------------------------------------------ */

const LEGACY_ACTION_TAG = '遗留动作词040'
const LEGACY_ACTION_ALIAS = '遗留别名040'

check('词表兼容：遗留 facet:"action" 覆盖 → 加载不炸、facetOf=action、parentOfTag=action、tagTree 不展示', () => {
  const dir = newDir('legacy-action')
  writeTagRegistryRaw(dir, [
    {
      name: LEGACY_ACTION_TAG,
      facet: 'action',
      description: '0.40 之前手改遗留的动作面条目',
      aliases: [LEGACY_ACTION_ALIAS],
    },
  ])
  let loaded
  assert.doesNotThrow(() => { loaded = ensureTagOverrides(dir) }, '加载遗留 action 覆盖不应抛错')
  assert.equal(loaded, true, '首次加载应返回 true（重载了词表）')
  assert.equal(ensureTagOverrides(dir), false, '内容未变时应返回 false（不重复重载）')
  assert.equal(facetOf(LEGACY_ACTION_TAG), 'action', `遗留 action 词 facetOf 应仍为 action，实际 ${facetOf(LEGACY_ACTION_TAG)}`)
  assert.equal(facetOf(LEGACY_ACTION_ALIAS), 'action', `遗留 alias 应归一，实际 ${facetOf(LEGACY_ACTION_ALIAS)}`)
  assert.equal(parentOfTag(LEGACY_ACTION_TAG), 'action', `parentOfTag 应仍归 action，实际 ${parentOfTag(LEGACY_ACTION_TAG)}`)
  assert.equal(wordlistUnreadable(dir), false, '可解析的词表不应被判为不可读')
  const snapshot = registrySnapshot()
  assert.ok(
    snapshot.groups.action.some((item) => item.name === LEGACY_ACTION_TAG),
    '词表内部仍应保留 action 面（facetOf 的 0.38 兜底依赖它）',
  )
  const tree = tagTree([{ context: [LEGACY_ACTION_TAG] }, { context: ['研学课'] }])
  assert.equal(tree.total, 2, `total 应为 2，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  assert.ok(!('action' in tree.facets), 'tagTree 不应展示 action 面')
  const names = allTreeChildren(tree).map((item) => item.name)
  assert.ok(!names.includes(LEGACY_ACTION_TAG), '遗留 action 词不应出现在 tagTree 的可见三面里')
  const topicChild = treeChildren(tree, 'topic').find((item) => item.name === '研学课')
  assert.equal(topicChild.count, 1, `topic 词「研学课」count 应为 1，实际 ${topicChild && topicChild.count}`)
  assert.equal(topicChild.coverage, 0.5, `覆盖率应为 1/2=0.5，实际 ${topicChild && topicChild.coverage}`)
})

check('词表兼容：遗留坏面（object/数字/null）读取时过滤，不让词表变脏', () => {
  const dir = newDir('legacy-badfacet')
  writeTagRegistryRaw(dir, [
    { name: '遗留对象词040', facet: 'object' },
    { name: '遗留数字面040', facet: 7 },
    { name: '遗留空面040', facet: null },
    { name: LEGACY_ACTION_TAG, facet: 'action' },
  ])
  assert.doesNotThrow(() => ensureTagOverrides(dir), '坏面条目不应把词表加载弄炸')
  const kept = readTagOverrides(dir)
  assert.deepEqual(
    kept.map((item) => `${item.name}:${item.facet}`),
    [`${LEGACY_ACTION_TAG}:action`],
    `读取时应只保留合法面条目，实际 ${JSON.stringify(kept.map((item) => `${item.name}:${item.facet}`))}`,
  )
  for (const name of ['遗留对象词040', '遗留数字面040', '遗留空面040']) {
    assert.equal(facetOf(name), null, `坏面条目「${name}」不应进词表（facetOf=${facetOf(name)}）`)
  }
  assert.equal(facetOf(LEGACY_ACTION_TAG), 'action', '合法 action 条目不应被连坐删除')
  assert.equal(wordlistUnreadable(dir), false, '过滤坏面后词表仍应可读')
})

check('词表兼容：遗留 action 词不能被重新登记成可见面（拒绝且不覆盖磁盘）', () => {
  const dir = newDir('legacy-no-overwrite')
  writeTagRegistryRaw(dir, [{ name: LEGACY_ACTION_TAG, facet: 'action' }])
  ensureTagOverrides(dir)
  const before = snapshotFiles(dir)
  expectThrow(
    '遗留 action 词重登记',
    () => saveTagOverride(dir, { name: LEGACY_ACTION_TAG, facet: 'topic' }),
    /已经登记过/,
  )
  assertNoWrite('遗留 action 词重登记', dir, before)
  assert.equal(facetOf(LEGACY_ACTION_TAG), 'action', '拒绝覆盖后仍应为 action')
  const raw = readTagRegistryRaw(dir)
  assert.equal(raw.tags.length, 1, `词表仍应只有 1 条，实际 ${raw.tags.length}`)
  assert.equal(raw.tags[0].facet, 'action', '磁盘上的 facet 不应被改成 topic')
})

/* ------------------------------------------------------------------ */
/* 4. parentOfTag 对抗                                                 */
/* ------------------------------------------------------------------ */

check('parentOfTag：null/空串/空白/不可见字符/数字/对象/数组/超长 → 不崩、归「其它」', () => {
  const values = [
    null,
    undefined,
    '',
    '   ',
    '\t\n',
    '\u200b',
    '\ufeff',
    '\u0000',
    '\u3000',
    0,
    42,
    NaN,
    {},
    [],
    ['topic'],
    'a'.repeat(10000),
  ]
  for (const value of values) {
    let result
    try {
      result = parentOfTag(value)
    } catch (error) {
      assert.fail(`parentOfTag(${String(value).slice(0, 20)}) 不应抛错：${error && error.message}`)
    }
    assert.equal(
      result,
      '其它',
      `parentOfTag(${JSON.stringify(value)}) 应归「其它」，实际 ${JSON.stringify(result)}`,
    )
  }
})

check('parentOfTag：各面与别名 → 面名（action 面内部保留，父组已删）', () => {
  assert.equal(parentOfTag('提交'), 'action', `「提交」应归 action，实际 ${parentOfTag('提交')}`)
  assert.equal(parentOfTag('推送'), 'action')
  assert.equal(parentOfTag('push'), 'action', '别名 push 应归一成「推送」再归 action')
  assert.equal(parentOfTag('校验'), 'action')
  assert.equal(parentOfTag('研学课'), 'topic')
  assert.equal(parentOfTag('研学'), 'topic', '别名「研学」应归一成「研学课」')
  assert.equal(parentOfTag('skills'), 'topic', '别名 skills 应归一成「技能」')
  assert.equal(parentOfTag('假绿'), 'quality')
  assert.equal(parentOfTag('不可判定'), 'quality')
  // 0.37：object 面已物理删除 → 旧对象词不再有面。
  assert.equal(parentOfTag('代码'), '其它', `「代码」应归「其它」，实际 ${parentOfTag('代码')}`)
  assert.equal(parentOfTag('Word'), '其它')
  assert.equal(parentOfTag('未知词040'), '其它')
  // 0.40：父组已删，不再出现「其它动作 / 交付 / 沉淀」这类父组名。
  for (const banned of ['其它动作', '交付', '沉淀']) {
    assert.notEqual(parentOfTag('提交'), banned, `parentOfTag 不应再返回旧父组「${banned}」`)
  }
})

check('parentOfTag：direction 面（族内场景）→ direction，不冒充其它面', () => {
  const dir = newDir('parent-direction')
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言' })
  assert.equal(parentOfTag('契约断言'), 'direction', `已登记方向词应归 direction，实际 ${parentOfTag('契约断言')}`)
  assert.equal(parentOfTag('写断言'), '其它', '族名不是标签，应归「其它」')
  assert.equal(parentOfTag('回归断言'), '其它', '未登记的兄弟方向词不应冒充 direction')
})

/* ------------------------------------------------------------------ */
/* 5. 并发：两子进程同时 engram_type label(topic) + engram_record            */
/* ------------------------------------------------------------------ */

const WORKER_SOURCE = `
import fs from 'node:fs'
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const dataDir = process.env.ENGRAM_DATA
const role = process.env.ENGRAM_ROLE
const rounds = Number(process.env.ENGRAM_ROUNDS || '4')
const goFile = process.env.ENGRAM_GO
const deadline = Date.now() + 15000
while (!fs.existsSync(goFile)) {
  if (Date.now() > deadline) throw new Error('等待起跑信号超时')
  await new Promise((resolve) => setTimeout(resolve, 5))
}
const tools = buildTools((definition) => definition, { dataDir, usageLog: false, autoBind: false })
const call = (name, args = {}) => {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) throw new Error('missing tool ' + name)
  return tool.execute(args)
}
const out = []
for (let round = 0; round < rounds; round += 1) {
  const tag = '并发标签R' + (round + 1)
  const intent = '健壮性并发夹具：' + role + '角色第' + (round + 1) + '轮记录经验'
  const action = '并发记录 ' + role + ' 角色第 ' + (round + 1) + ' 轮跑测试'
  // 每行给独立 taskId：否则近似意图会被 upsert 判成「重复/近似替换」，行被合并或标 superseded_by，
  // 那测的就不是并发写破坏了。
  const taskId = '并发夹具-' + role + '-第' + (round + 1) + '轮'
  const receipt = call('engram_record', { intent, action, outcome: 'success', family: '跑测试', force: true, taskId })
  if (receipt === null || typeof receipt !== 'object' || receipt.skipped || typeof receipt.id !== 'string' || receipt.id === '') {
    throw new Error('record failed: ' + JSON.stringify(receipt))
  }
  const labeled = call('engram_type', { action: 'label', id: receipt.id, labels: [tag], facet: 'topic' })
  if (labeled === null || typeof labeled !== 'object' || !Array.isArray(labeled.labels) || !labeled.labels.includes(tag)) {
    throw new Error('label failed: ' + JSON.stringify(labeled))
  }
  out.push({ id: receipt.id, tag })
}
console.log(JSON.stringify({ role, out }))
`

function spawnWorker(worker, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [worker], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => resolve({ code: -1, stdout, stderr: `${stderr}${error && error.message ? error.message : error}` }))
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

await checkAsync('并发：两子进程同时 engram_type label(topic) + engram_record，不丢行/不重复登记', async () => {
  const dir = newDir('concurrent')
  ensureDefaultTypes(dir)
  const worker = path.join(dir, '_iter-040-r1-worker.mjs')
  fs.writeFileSync(worker, WORKER_SOURCE, 'utf8')
  const goFile = path.join(dir, '_iter-040-r1-go')
  const toolsUrl = pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href
  const rounds = 4
  const envOf = (role) => ({
    ENGRAM_TOOLS_URL: toolsUrl,
    ENGRAM_DATA: dir,
    ENGRAM_ROLE: role,
    ENGRAM_ROUNDS: String(rounds),
    ENGRAM_GO: goFile,
  })
  // 两个子进程都先等起跑信号：父进程 spawn 完两边再放行，保证真的同时开跑。
  const workerA = spawnWorker(worker, envOf('甲'))
  const workerB = spawnWorker(worker, envOf('乙'))
  fs.writeFileSync(goFile, 'go', 'utf8')
  const [resultA, resultB] = await Promise.all([workerA, workerB])

  for (const [role, result] of [['甲', resultA], ['乙', resultB]]) {
    assert.equal(result.code, 0, `${role} 子进程退出码 ${result.code}：${result.stderr}`)
    assert.equal(result.stderr.trim(), '', `${role} 子进程 stderr 非空：${result.stderr}`)
  }

  const payloads = [resultA, resultB].map((result) => JSON.parse(result.stdout.trim().split('\n').pop()))
  const idToTag = new Map()
  for (const payload of payloads) {
    assert.equal(payload.out.length, rounds, `${payload.role} 应成功处理 ${rounds} 轮，实际 ${payload.out.length}`)
    for (const item of payload.out) {
      assert.ok(!idToTag.has(item.id), `两个子进程出现重复经验 id：${item.id}`)
      idToTag.set(item.id, item.tag)
    }
  }
  assert.equal(idToTag.size, rounds * 2, `应产生 ${rounds * 2} 条不同经验，实际 ${idToTag.size}`)

  clearStoreReadCache(dir)
  const store = readStore(dir)
  const rows = store.experiences
  assert.equal(rows.length, rounds * 2, `经验库应有 ${rounds * 2} 条，实际 ${rows.length}（并发丢更新）`)
  assert.equal(new Set(rows.map((row) => row.id)).size, rows.length, '经验库里出现重复 id')
  for (const row of rows) {
    assert.equal(row.family, '跑测试', `并发记录族被破坏：${JSON.stringify({ id: row.id, family: row.family })}`)
    assert.ok(!row.deleted_at && !row.superseded_by && !row.retired_at, `并发记录行被误标删除/取代/退休：${row.id}`)
    const expectedTag = idToTag.get(row.id)
    assert.ok(expectedTag !== undefined, `经验库里出现不是本次并发写入的行：${row.id}`)
    assert.ok(
      Array.isArray(row.context) && row.context.includes(expectedTag),
      `并发 label 丢失：${JSON.stringify({ id: row.id, context: row.context, expectedTag })}`,
    )
  }

  // 词表：同一轮两个进程抢同一个新标签，最终只能各一条，不能重复/半写。
  const tags = readTagRegistryRaw(dir).tags
  assert.equal(tags.length, rounds, `词表应有 ${rounds} 条并发标签，实际 ${tags.length}（重复登记或半写）`)
  assert.equal(new Set(tags.map((item) => item.name)).size, tags.length, `词表出现重复标签：${JSON.stringify(tags.map((item) => item.name))}`)
  assert.deepEqual(
    tags.map((item) => item.name).sort(),
    Array.from({ length: rounds }, (_, index) => `并发标签R${index + 1}`).sort(),
    `词表标签名不对：${JSON.stringify(tags.map((item) => item.name))}`,
  )
  for (const item of tags) {
    assert.equal(item.facet, 'topic', `并发登记的标签面应为 topic，实际 ${JSON.stringify(item)}`)
  }
  assert.deepEqual(listTempFiles(dir), [], '并发写词表后不应残留 .tmp')
  assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '并发结束后残留写锁目录')

  ensureTagOverrides(dir)
  for (let index = 0; index < rounds; index += 1) {
    const tag = `并发标签R${index + 1}`
    assert.equal(facetOf(tag), 'topic', `并发登记后 facetOf(${tag}) 应为 topic，实际 ${facetOf(tag)}`)
  }
  const tree = tagTree(rows)
  assert.equal(tree.total, rounds * 2, `tagTree total 应为 ${rounds * 2}，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  for (let index = 0; index < rounds; index += 1) {
    const tag = `并发标签R${index + 1}`
    const child = treeChildren(tree, 'topic').find((item) => item.name === tag)
    assert.ok(child, `tagTree topic 面缺少并发标签「${tag}」`)
    assert.equal(child.count, 2, `「${tag}」应被 2 条经验引用，实际 ${child.count}`)
    assert.equal(child.coverage, 2 / (rounds * 2), `「${tag}」覆盖率应为 2/${rounds * 2}，实际 ${child.coverage}`)
  }
})

/* ------------------------------------------------------------------ */
/* 收尾                                                                */
/* ------------------------------------------------------------------ */

for (const dir of temps) {
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 临时目录清不掉不影响结论 */ }
}
resetTagOverridesForTests()

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
