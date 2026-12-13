/**
 * 0.40 R2 健壮性对抗（标签分级收敛：复验 + 新洞）
 *
 * 覆盖任务书《0.40 第二轮健壮性对抗》五项：
 *  1. facet 非字符串全入口：saveTagOverride / updateTagFacet / engram_type label 传
 *     ['topic'] / {a:1} / 1 / true（外加 new String('topic')）→ 明确拒、不写盘、不污染内存词表；
 *  2. 遗留 action override：手写 tag-registry.json 造 facet:'action'（带别名）+ 一条 topic →
 *     加载不炸、facetOf 仍 action、parentOfTag 仍 action、tagTree / GET /tag-tree 不展示；
 *  3. tagTree 对抗：空库 / 无 context / context 非数组 / 只有 action 词 / 只有未登记词 / 1000 行 →
 *     不崩、只出三面、total 对、未登记不冒充；
 *  4. parentOfTag：null/undefined/空串/不可见字符/超长/各面/别名/遗留 action → 不崩、父级正确；
 *  5. 并发：两子进程同时 engram_record + engram_type label(topic) + GET /tag-tree（共享标签 + 各自标签），
 *     不丢行、词表不重复/不半写、/tag-tree 形状不被破坏。
 *
 * 新洞（R2 新增）：冷进程（未跑过任何 engram_* 工具的进程）直接 GET /tag-tree 时，
 * 词表覆盖文件还没有被进程级索引加载——视图是否还能看到磁盘上已登记的标签。
 *
 * 约定：
 *  - 只读源码；所有写入都在 os.tmpdir() 的 mkdtemp 目录，绝不碰真实库；
 *  - 每个断言带「观测值 + 期望」，失败消息可直接当缺陷复现记录；
 *  - [缺陷] 前缀的用例断言计划书/任务书口径；失败即实现与口径不一致（不是用例写错）。
 *
 * Run: node kernel/tests/iter-040-r2.test.mjs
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
  TAG_FACETS,
  TAG_VISIBLE_FACETS,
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
import { createLiveSource } from '../../ui/live.js'
import { API_PREFIX, handleRequest } from '../../ui/shell.js'

const RUN = 'node kernel/tests/iter-040-r2.test.mjs'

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
    console.log(`       repro: ${RUN}`)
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
    console.log(`       repro: ${RUN}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

/* ------------------------------------------------------------------ */
/* 夹具与工具                                                          */
/* ------------------------------------------------------------------ */

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REAL_EXP = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
const temps = []

/** 新建临时数据目录；断言绝不落在真实库上。 */
function newDir(tag) {
  // 词表覆盖是进程级单例：每个夹具先回到内建词，避免串味。
  resetTagOverridesForTests()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `engram-040-r2-${tag}-`))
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

/** 期望抛业务错误；返回 error。observe 在「没抛」时补充现场证据。 */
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

const SEED_ROW_ID = 'ex_040_r2_seed'

/** 铺一条经验行（绕过写路径校验，专测读侧/工具 label 面）。 */
function seedRow(dataDir, id = SEED_ROW_ID, context = []) {
  ensureDefaultTypes(dataDir)
  const store = readStore(dataDir)
  if (!store.experiences.some((row) => row.id === id)) {
    store.experiences.push({
      id,
      intent: '健壮性夹具：铺一条待打标签的经验',
      action: '建夹具 → 铺行',
      outcome: 'success',
      G: 0.5,
      ts: '2026-11-20T00:00:00.000Z',
      typeId: 'ty_dev',
      typeName: '开发',
      family: '跑测试',
      context: Array.isArray(context) ? context.slice() : [],
    })
    writeStore(dataDir, store)
  }
  clearStoreReadCache(dataDir)
}

/* ---------- HTTP 视图夹具（GET /tag-tree，指向临时库的 live source） ---------- */

function fakeReq(url, method = 'GET') {
  return { url, method, async *[Symbol.asyncIterator]() {} }
}

function fakeRes() {
  return { statusCode: 0, body: '', setHeader() {}, end(body) { this.body = String(body === undefined ? '' : body) } }
}

async function getJson(dataDir, route) {
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${route}`), res, createLiveSource({ dataDir }))
  let payload = null
  try { payload = JSON.parse(res.body) } catch { /* 非 JSON 留在 body 里 */ }
  return { status: res.statusCode, payload, body: res.body }
}

function spawnNode(worker, env) {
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

function lastJson(stdout) {
  const line = String(stdout).trim().split('\n').filter((item) => item.trim() !== '').pop()
  assert.ok(line !== undefined, `子进程没有输出 JSON：${JSON.stringify(String(stdout).slice(0, 500))}`)
  return JSON.parse(line)
}

/* ------------------------------------------------------------------ */
/* 1. facet 非字符串：三个入口全矩阵                                    */
/* ------------------------------------------------------------------ */

const BAD_FACETS = [
  ['array', ['topic']],
  ['plainObject', { a: 1 }],
  ['number', 1],
  ['boolean', true],
  ['stringObject', new String('topic')],
]

check('正控：三入口合法面都能登记/改面（topic → quality，direction 带族）', () => {
  const dir = newDir('facet-positive')
  saveTagOverride(dir, { name: '正控主题R2', facet: 'topic' })
  assert.equal(facetOf('正控主题R2'), 'topic', 'saveTagOverride topic 应立刻生效')
  updateTagFacet(dir, { name: '正控主题R2', facet: 'quality' })
  assert.equal(facetOf('正控主题R2'), 'quality', 'updateTagFacet → quality 应立刻生效')
  saveTagOverride(dir, { name: '正控方向R2', facet: 'direction', family: '跑测试' })
  assert.equal(facetOf('正控方向R2'), 'direction', 'saveTagOverride direction 应立刻生效')
  seedRow(dir)
  const call = makeTools(dir)
  const out = call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['正控工具R2'], facet: 'topic' })
  assert.ok(Array.isArray(out.labels) && out.labels.includes('正控工具R2'), `工具入口 topic 登记失败：${JSON.stringify(out)}`)
  assert.equal(facetOf('正控工具R2'), 'topic', '工具登记的新主题词应立刻生效')
  assert.deepEqual(listTempFiles(dir), [], '成功路径不应残留 .tmp')
})

for (const [label, facet] of BAD_FACETS) {
  check(`saveTagOverride：facet=${label} → 明确拒、不写盘、不污染内存词表`, () => {
    const dir = newDir(`facet-save-${label}`)
    const name = `坏面词R2${label}`
    const before = snapshotFiles(dir)
    expectThrow(
      `saveTagOverride facet=${label}`,
      () => saveTagOverride(dir, { name, facet }),
      /标签面|facet/i,
      () => `facetOf=${facetOf(name)}，tag-registry.json=${fs.existsSync(tagRegistryFile(dir)) ? '已生成' : '未生成'}`,
    )
    assert.equal(facetOf(name), null, `facet=${label} 被拒后不应进内存词表（facetOf=${facetOf(name)}）`)
    assertNoWrite(`saveTagOverride facet=${label}`, dir, before)
    assert.equal(fs.existsSync(tagRegistryFile(dir)), false, `facet=${label} 被拒后不应生成 tag-registry.json`)
    assert.deepEqual(listTempFiles(dir), [], `facet=${label} 被拒后不应残留 .tmp`)
  })
}

for (const [label, facet] of BAD_FACETS) {
  check(`updateTagFacet：facet=${label} → 明确拒、不写盘、不改内存面`, () => {
    const dir = newDir(`facet-update-${label}`)
    saveTagOverride(dir, { name: '已有主题R2', facet: 'topic' })
    const before = snapshotFiles(dir)
    expectThrow(
      `updateTagFacet facet=${label}`,
      () => updateTagFacet(dir, { name: '已有主题R2', facet }),
      /标签面|facet/i,
      () => {
        const raw = fs.existsSync(tagRegistryFile(dir)) ? readTagRegistryRaw(dir) : null
        return `内存面=${facetOf('已有主题R2')}，磁盘面=${raw && raw.tags[0] ? raw.tags[0].facet : '(无)'}`
      },
    )
    assert.equal(facetOf('已有主题R2'), 'topic', `facet=${label} 被拒后不应改内存面（实际 ${facetOf('已有主题R2')}）`)
    assertNoWrite(`updateTagFacet facet=${label}`, dir, before)
    assert.deepEqual(listTempFiles(dir), [], `facet=${label} 被拒后不应残留 .tmp`)
  })
}

for (const [label, facet] of BAD_FACETS) {
  check(`engram_type label：facet=${label} → 明确拒、不写盘、不改行标签`, () => {
    const dir = newDir(`facet-label-${label}`)
    seedRow(dir)
    const call = makeTools(dir)
    const before = snapshotFiles(dir)
    const error = expectThrow(
      `label facet=${label}`,
      () => call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['坏面工具R2'], facet }),
      /facet|标签面/i,
      () => {
        clearStoreReadCache(dir)
        return `facetOf=${facetOf('坏面工具R2')}，词表=${fs.existsSync(tagRegistryFile(dir)) ? '已生成' : '未生成'}`
      },
    )
    assert.equal(error.code, 'invalid', `facet=${label} 应是业务拒收（error.code=invalid），实际 code=${error.code}`)
    assert.equal(facetOf('坏面工具R2'), null, `facet=${label} 被拒后不应进内存词表（facetOf=${facetOf('坏面工具R2')}）`)
    assertNoWrite(`label facet=${label}`, dir, before)
    assert.equal(fs.existsSync(tagRegistryFile(dir)), false, `facet=${label} 被拒后不应生成 tag-registry.json`)
    clearStoreReadCache(dir)
    const row = readStore(dir).experiences.find((item) => item.id === SEED_ROW_ID)
    assert.deepEqual(row.context, [], `facet=${label} 被拒后行标签不应被改动：${JSON.stringify(row.context)}`)
    assert.deepEqual(listTempFiles(dir), [], `facet=${label} 被拒后不应残留 .tmp`)
  })
}

check('engram_type label：facet=数组但标签全都已登记 → 仍明确拒（不能因无新词就静默放行）', () => {
  const dir = newDir('facet-label-known')
  seedRow(dir, SEED_ROW_ID, ['研学课'])
  const call = makeTools(dir)
  const before = snapshotFiles(dir)
  // '研学课' 是内建词：unknown 为空，只有 facet 类型检查能挡住坏面。
  expectThrow(
    'label facet=数组 + 已登记标签',
    () => call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['研学课'], facet: ['topic'] }),
    /facet|标签面/i,
  )
  assertNoWrite('label 坏面 + 已登记标签', dir, before)
  clearStoreReadCache(dir)
  assert.deepEqual(readStore(dir).experiences[0].context, ['研学课'], '被拒后行标签不应变化')
})

check('拒收后可恢复：同目录再传合法 facet 仍能正常登记/打标', () => {
  const dir = newDir('facet-recovery')
  seedRow(dir)
  const call = makeTools(dir)
  expectThrow('先拒一次', () => call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['恢复主题R2'], facet: 1 }), /facet|标签面/i)
  const out = call('engram_type', { action: 'label', id: SEED_ROW_ID, labels: ['恢复主题R2'], facet: 'topic' })
  assert.ok(Array.isArray(out.labels) && out.labels.includes('恢复主题R2'), `恢复后应能登记：${JSON.stringify(out)}`)
  assert.equal(facetOf('恢复主题R2'), 'topic', '恢复后的词面应为 topic')
  assert.equal(readTagRegistryRaw(dir).tags.length, 1, '词表应只有 1 条（前一次拒收不留半写）')
  assert.deepEqual(listTempFiles(dir), [], '恢复路径不应残留 .tmp')
})

/* ------------------------------------------------------------------ */
/* 2. 遗留 action override（手写词表）                                  */
/* ------------------------------------------------------------------ */

const LEGACY_ACTION = '遗留动作R2'
const LEGACY_ACTION_ALIAS = '遗留动作别名R2'
const LEGACY_TOPIC = '遗留主题R2'

check('词表兼容：手写 action 覆盖 + topic 覆盖 → 加载不炸、facetOf 仍 action、缓存指纹稳定', () => {
  const dir = newDir('legacy-load')
  writeTagRegistryRaw(dir, [
    { name: LEGACY_ACTION, facet: 'action', description: '0.40 之前手改遗留的动作面条目', aliases: [LEGACY_ACTION_ALIAS] },
    { name: LEGACY_TOPIC, facet: 'topic', description: '同文件里的合法可见面条目' },
  ])
  let loaded
  assert.doesNotThrow(() => { loaded = ensureTagOverrides(dir) }, '加载遗留 action 覆盖不应抛错')
  assert.equal(loaded, true, '首次加载应返回 true（重载了词表）')
  assert.equal(ensureTagOverrides(dir), false, '内容未变时应返回 false（不重复重载）')
  assert.equal(facetOf(LEGACY_ACTION), 'action', `遗留 action 词 facetOf 应仍为 action，实际 ${facetOf(LEGACY_ACTION)}`)
  assert.equal(facetOf(LEGACY_ACTION_ALIAS), 'action', `遗留别名应归一成 action，实际 ${facetOf(LEGACY_ACTION_ALIAS)}`)
  assert.equal(facetOf(LEGACY_TOPIC), 'topic', `同文件 topic 词应正常加载，实际 ${facetOf(LEGACY_TOPIC)}`)
  assert.equal(parentOfTag(LEGACY_ACTION), 'action', `parentOfTag 应仍归 action，实际 ${parentOfTag(LEGACY_ACTION)}`)
  assert.equal(wordlistUnreadable(dir), false, '可解析的词表不应被判为不可读')
  assert.deepEqual(
    readTagOverrides(dir).map((item) => `${item.name}:${item.facet}`).sort(),
    [`${LEGACY_ACTION}:action`, `${LEGACY_TOPIC}:topic`].sort(),
    `读覆盖应保留合法四面条目，实际 ${JSON.stringify(readTagOverrides(dir).map((item) => `${item.name}:${item.facet}`))}`,
  )
})

check('词表兼容：TAG_FACETS 仍四面（内部识别），TAG_VISIBLE_FACETS 只三面，snapshot.action 保留遗留词', () => {
  assert.deepEqual(TAG_FACETS, ['action', 'direction', 'topic', 'quality'], `内部面被改：${JSON.stringify(TAG_FACETS)}`)
  assert.deepEqual(TAG_VISIBLE_FACETS, ['direction', 'topic', 'quality'], `可见面被改：${JSON.stringify(TAG_VISIBLE_FACETS)}`)
  const snapshot = registrySnapshot()
  assert.ok(
    snapshot.groups.action.some((item) => item.name === LEGACY_ACTION),
    '词表内部仍应保留 action 面（facetOf/record 剥标签兜底依赖它）',
  )
})

check('tagTree：遗留 action 词不展示、三面齐全、total/覆盖率按可见行算', () => {
  const tree = tagTree([
    { context: [LEGACY_ACTION] },
    { context: ['研学课'] },
    { context: [LEGACY_TOPIC] },
  ])
  assert.equal(tree.total, 3, `total 应为 3，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'], `应只出三面：${JSON.stringify(Object.keys(tree.facets))}`)
  assert.equal(tree.facets.action, undefined, '0.40 起 tagTree 不应返回 action 面')
  const names = allTreeChildren(tree).map((item) => item.name)
  assert.ok(!names.includes(LEGACY_ACTION), '遗留 action 词不应出现在 tagTree 的可见三面里')
  const topicChild = treeChildren(tree, 'topic').find((item) => item.name === LEGACY_TOPIC)
  assert.ok(topicChild !== undefined, `topic 面应有「${LEGACY_TOPIC}」`)
  assert.equal(topicChild.count, 1, `「${LEGACY_TOPIC}」count 应为 1，实际 ${topicChild.count}`)
  assert.equal(topicChild.coverage, 0.3333, `覆盖率应为 1/3≈0.3333，实际 ${topicChild.coverage}`)
  const yanxue = treeChildren(tree, 'topic').find((item) => item.name === '研学课')
  assert.ok(yanxue !== undefined, '内建 topic 词「研学课」应仍在树里')
  assert.equal(yanxue.count, 1, `「研学课」count 应为 1，实际 ${yanxue.count}`)
})

check('词表兼容：遗留 action 词不能再登记成可见面（拒绝且不覆盖磁盘）', () => {
  const dir = newDir('legacy-register')
  writeTagRegistryRaw(dir, [{ name: LEGACY_ACTION, facet: 'action' }])
  ensureTagOverrides(dir)
  const before = snapshotFiles(dir)
  expectThrow(
    '遗留 action 词重登记',
    () => saveTagOverride(dir, { name: LEGACY_ACTION, facet: 'topic' }),
    /已经登记过/,
  )
  assertNoWrite('遗留 action 词重登记', dir, before)
  assert.equal(facetOf(LEGACY_ACTION), 'action', '拒绝覆盖后仍应为 action')
  const raw = readTagRegistryRaw(dir)
  assert.equal(raw.tags.length, 1, `词表仍应只有 1 条，实际 ${raw.tags.length}`)
  assert.equal(raw.tags[0].facet, 'action', '磁盘上的 facet 不应被改成 topic')
})

check('GET /tag-tree：遗留 action 词不展示，三面 + total 正确', async () => {
  const dir = newDir('legacy-view')
  writeTagRegistryRaw(dir, [{ name: LEGACY_ACTION, facet: 'action' }])
  ensureTagOverrides(dir)
  seedRow(dir, 'ex_legacy_1', [LEGACY_ACTION])
  seedRow(dir, 'ex_legacy_2', ['研学课'])
  const { status, payload, body } = await getJson(dir, '/tag-tree')
  assert.equal(status, 200, `状态码应为 200，实际 ${status}：${String(body).slice(0, 300)}`)
  assert.equal(payload.ok, true, `回执应 ok:true：${String(body).slice(0, 300)}`)
  assert.equal(payload.data.total, 2, `total 应为 2，实际 ${payload.data.total}`)
  assert.deepEqual(Object.keys(payload.data.facets).sort(), ['direction', 'quality', 'topic'], `应只出三面：${JSON.stringify(Object.keys(payload.data.facets))}`)
  const names = Object.values(payload.data.facets).flatMap((groups) => groups.flatMap((group) => group.children.map((child) => child.name)))
  assert.ok(!names.includes(LEGACY_ACTION), 'GET /tag-tree 不应展示遗留 action 词')
  assert.ok(names.includes('研学课'), 'GET /tag-tree 应展示内建 topic 词「研学课」')
})

/* ------------------------------------------------------------------ */
/* 3. tagTree 对抗                                                     */
/* ------------------------------------------------------------------ */

check('tagTree：[]/undefined/null/字符串/数字/对象入参 → 不崩、total=0、只出三面', () => {
  for (const input of [[], undefined, null, 'rows', 42, { experiences: [] }]) {
    const label = typeof input === 'string' ? JSON.stringify(input) : String(input)
    const tree = tagTree(input)
    assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'], `${label}：应只出三面，实际 ${JSON.stringify(Object.keys(tree.facets))}`)
    assert.equal(tree.total, 0, `${label}：空入参 total 应为 0，实际 ${tree.total}`)
    assert.ok(!('action' in tree.facets), `${label}：不应出现 action 面`)
  }
})

check('GET /tag-tree：空库（无 exp-lib.json）→ 200、total=0、三面都在', async () => {
  const dir = newDir('tree-empty-db')
  const { status, payload, body } = await getJson(dir, '/tag-tree')
  assert.equal(status, 200, `状态码应为 200，实际 ${status}：${String(body).slice(0, 300)}`)
  assert.equal(payload.ok, true, `回执应 ok:true：${String(body).slice(0, 300)}`)
  assert.equal(payload.data.total, 0, `空库 total 应为 0，实际 ${payload.data.total}`)
  assert.deepEqual(Object.keys(payload.data.facets).sort(), ['direction', 'quality', 'topic'], `应只出三面：${JSON.stringify(Object.keys(payload.data.facets))}`)
  for (const facet of ['direction', 'topic', 'quality']) {
    assert.ok(Array.isArray(payload.data.facets[facet]), `${facet} 面应是数组，实际 ${typeof payload.data.facets[facet]}`)
  }
})

check('tagTree：无 context/context 非数组/垃圾值/只有未登记词 → 不崩、total=有效行数、未登记不冒充', () => {
  const rows = [
    null,
    undefined,
    '',
    0,
    'row',
    {},
    { context: '字符串' },
    { context: null },
    { context: 123 },
    { context: {} },
    { context: ['未登记火星词R2'] },
    { context: [null, undefined, '', 0, true, {}, []] },
  ]
  const tree = tagTree(rows)
  // 有效行 = 非 null 的对象行：{}、4 个 context 畸形、1 个未登记词、1 个垃圾值 → 7。
  assert.equal(tree.total, 7, `total 应为有效对象行数 7，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  assert.ok(!('action' in tree.facets), '不应出现 action 面')
  const names = allTreeChildren(tree).map((item) => item.name)
  assert.ok(!names.includes('未登记火星词R2'), `未登记词不应冒充进树：${JSON.stringify(names.slice(0, 8))}…`)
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
    assert.ok(['direction', 'topic', 'quality'].includes(facetOf(name)), `树里出现了非可见面词「${name}」（facet=${facetOf(name)}）`)
  }
})

check('tagTree：同条重复词只计一次、别名归一、父级=面名、覆盖率分母=行数', () => {
  const tree = tagTree([
    { context: ['研学课', '研学课', '研学'] },
    { context: ['研学课'] },
  ])
  assert.equal(tree.total, 2, `total 应为 2，实际 ${tree.total}`)
  const child = treeChildren(tree, 'topic').find((item) => item.name === '研学课')
  assert.ok(child, `topic 面应有「研学课」：${JSON.stringify(treeChildren(tree, 'topic').map((item) => item.name))}`)
  assert.equal(child.count, 2, `同条重复词应只计一次（count=2），实际 ${child.count}`)
  assert.equal(child.coverage, 1, `覆盖率应为 2/2=1，实际 ${child.coverage}`)
  const groups = (tree.facets.topic || []).filter((group) => group.children.some((item) => item.name === '研学课'))
  assert.equal(groups.length, 1, '同一个词不应出现在多个父级下')
  assert.equal(groups[0].parent, 'topic', `0.40 父级=面名，实际 ${groups[0].parent}`)
})

check('tagTree：direction 面正常展示（已登记方向词，父级=direction）', () => {
  const dir = newDir('tree-direction')
  saveTagOverride(dir, { name: '契约断言R2', facet: 'direction', family: '写断言' })
  const tree = tagTree([
    { context: ['契约断言R2'] },
    { context: ['契约断言R2'] },
    { context: ['假绿'] },
  ])
  assert.equal(tree.total, 3, `total 应为 3，实际 ${tree.total}`)
  const directionChild = treeChildren(tree, 'direction').find((item) => item.name === '契约断言R2')
  assert.ok(directionChild, `direction 面应有「契约断言R2」：${JSON.stringify(tree.facets.direction)}`)
  assert.equal(directionChild.count, 2, `direction 词 count 应为 2，实际 ${directionChild.count}`)
  assert.equal(directionChild.coverage, 0.6667, `覆盖率应为 2/3≈0.6667，实际 ${directionChild.coverage}`)
  const directionParent = tree.facets.direction.find((group) => group.children.some((item) => item.name === '契约断言R2'))
  assert.equal(directionParent.parent, 'direction', `direction 父级应为面名，实际 ${directionParent.parent}`)
  const qualityChild = treeChildren(tree, 'quality').find((item) => item.name === '假绿')
  assert.equal(qualityChild.count, 1, `quality 词「假绿」count 应为 1，实际 ${qualityChild && qualityChild.count}`)
})

check('tagTree：1000 行 → 不崩、只出三面、total=1000、count/coverage 正确', () => {
  const rows = Array.from({ length: 1000 }, (_, index) => ({
    id: `ex_bulk_${index}`,
    context: index % 2 === 0 ? ['研学课', '假绿', '提交', '未登记火星词R2'] : ['研学课', '假绿', '提交'],
  }))
  const tree = tagTree(rows)
  assert.equal(tree.total, 1000, `total 应为 1000，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  const yanxue = treeChildren(tree, 'topic').find((item) => item.name === '研学课')
  assert.equal(yanxue.count, 1000, `「研学课」count 应为 1000，实际 ${yanxue && yanxue.count}`)
  assert.equal(yanxue.coverage, 1, `「研学课」覆盖率应为 1，实际 ${yanxue && yanxue.coverage}`)
  const jialv = treeChildren(tree, 'quality').find((item) => item.name === '假绿')
  assert.equal(jialv.count, 1000, `「假绿」count 应为 1000，实际 ${jialv && jialv.count}`)
  const names = allTreeChildren(tree).map((item) => item.name)
  assert.ok(!names.includes('提交'), 'action 词「提交」不应进可见三面')
  assert.ok(!names.includes('未登记火星词R2'), '未登记词不应进可见三面')
})

check('GET /tag-tree：1000 行热档 → 200、只出三面、total=1000、count 正确', async () => {
  const dir = newDir('tree-1000-http')
  ensureDefaultTypes(dir)
  const store = readStore(dir)
  for (let index = 0; index < 1000; index += 1) {
    store.experiences.push({
      id: `ex_http_bulk_${index}`,
      intent: `千行夹具第 ${index} 行：跑测试并核对`,
      action: `千行夹具第 ${index} 行跑测试`,
      outcome: 'success',
      G: 0.5,
      ts: '2026-11-20T00:00:00.000Z',
      typeId: 'ty_dev',
      typeName: '开发',
      family: '跑测试',
      context: index % 2 === 0 ? ['研学课', '假绿', '提交', '未登记火星词R2'] : ['研学课', '假绿', '提交'],
    })
  }
  writeStore(dir, store)
  clearStoreReadCache(dir)
  const { status, payload, body } = await getJson(dir, '/tag-tree')
  assert.equal(status, 200, `状态码应为 200，实际 ${status}：${String(body).slice(0, 300)}`)
  assert.equal(payload.ok, true, `回执应 ok:true：${String(body).slice(0, 300)}`)
  assert.equal(payload.data.total, 1000, `total 应为 1000，实际 ${payload.data.total}`)
  assert.deepEqual(Object.keys(payload.data.facets).sort(), ['direction', 'quality', 'topic'], `应只出三面：${JSON.stringify(Object.keys(payload.data.facets))}`)
  const topicChildren = payload.data.facets.topic.flatMap((group) => group.children)
  const yanxue = topicChildren.find((item) => item.name === '研学课')
  assert.equal(yanxue.count, 1000, `「研学课」count 应为 1000，实际 ${yanxue && yanxue.count}`)
  assert.equal(yanxue.coverage, 1, `「研学课」覆盖率应为 1，实际 ${yanxue && yanxue.coverage}`)
  const allNames = Object.values(payload.data.facets).flatMap((groups) => groups.flatMap((group) => group.children.map((child) => child.name)))
  assert.ok(!allNames.includes('提交'), 'action 词「提交」不应出现在 /tag-tree')
  assert.ok(!allNames.includes('未登记火星词R2'), '未登记词不应出现在 /tag-tree')
})

/* ------------------------------------------------------------------ */
/* 4. parentOfTag 对抗                                                 */
/* ------------------------------------------------------------------ */

check('parentOfTag：null/undefined/空串/空白/不可见字符/数字/布尔/数组/对象/函数/超长 → 不崩、归「其它」', () => {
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
    Infinity,
    true,
    false,
    [],
    ['topic'],
    {},
    () => '研学课',
    'a'.repeat(10000),
  ]
  for (const value of values) {
    let result
    try {
      result = parentOfTag(value)
    } catch (error) {
      assert.fail(`parentOfTag(${String(value).slice(0, 20)}) 不应抛错：${error && error.message}`)
    }
    assert.equal(result, '其它', `parentOfTag(${JSON.stringify(value)}) 应归「其它」，实际 ${JSON.stringify(result)}`)
  }
})

check('parentOfTag：各面/别名/空白包裹/遗留 action → 面名正确；未登记/对象词 → 其它', () => {
  // 遗留 action + 方向词都要在本进程词表里：新建目录后显式加载。
  const dir = newDir('parent-facets')
  writeTagRegistryRaw(dir, [
    { name: LEGACY_ACTION, facet: 'action' },
    { name: '契约断言R2', facet: 'direction', family: '写断言' },
  ])
  ensureTagOverrides(dir)
  assert.equal(parentOfTag('提交'), 'action', `「提交」应归 action，实际 ${parentOfTag('提交')}`)
  assert.equal(parentOfTag('推送'), 'action')
  assert.equal(parentOfTag('push'), 'action', '别名 push 应归一成「推送」再归 action')
  assert.equal(parentOfTag('PUSH'), 'action', '别名应大小写不敏感')
  assert.equal(parentOfTag('校验'), 'action')
  assert.equal(parentOfTag('研学课'), 'topic')
  assert.equal(parentOfTag('  研学课  '), 'topic', '前后空白应被归一后仍认出')
  assert.equal(parentOfTag('研学'), 'topic', '别名「研学」应归一成「研学课」')
  assert.equal(parentOfTag('skills'), 'topic', '别名 skills 应归一成「技能」')
  assert.equal(parentOfTag('假绿'), 'quality')
  assert.equal(parentOfTag('负控'), 'quality')
  assert.equal(parentOfTag(LEGACY_ACTION), 'action', '遗留 action 词应仍归 action')
  assert.equal(parentOfTag('契约断言R2'), 'direction', '已登记方向词应归 direction')
  assert.equal(parentOfTag('代码'), '其它', `0.37 起旧对象词「代码」应归「其它」，实际 ${parentOfTag('代码')}`)
  assert.equal(parentOfTag('Word'), '其它')
  assert.equal(parentOfTag('未知词R2'), '其它')
  for (const facetName of ['action', 'direction', 'topic', 'quality', 'object']) {
    assert.equal(parentOfTag(facetName), '其它', `面名「${facetName}」不是标签，应归「其它」，实际 ${parentOfTag(facetName)}`)
  }
})

check('parentOfTag：不再返回旧父组（其它动作/交付/沉淀/维护/整理/产出）', () => {
  const banned = ['其它动作', '交付', '沉淀', '维护', '整理', '产出']
  for (const value of ['提交', '推送', '校验', '编写', '研学课', '假绿', '未登记词R2']) {
    const parent = parentOfTag(value)
    assert.ok(!banned.includes(parent), `parentOfTag(「${value}」) 返回了已删的旧父组「${parent}」`)
    assert.ok(['action', 'direction', 'topic', 'quality', '其它'].includes(parent), `parentOfTag(「${value}」) 返回未知父级「${parent}」`)
  }
})

/* ------------------------------------------------------------------ */
/* 5. 并发：两子进程 label(topic) + engram_record + GET /tag-tree          */
/* ------------------------------------------------------------------ */

let CONC_DIR = null

const CONC_WORKER = `
import fs from 'node:fs'
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const { createLiveSource } = await import(process.env.ENGRAM_LIVE_URL)
const { handleRequest, API_PREFIX } = await import(process.env.ENGRAM_SHELL_URL)
const dir = process.env.ENGRAM_DATA
const role = process.env.ENGRAM_ROLE
const rounds = 3
const shared = '并发共享R2'
const goFile = process.env.ENGRAM_GO
const deadline = Date.now() + 15000
while (!fs.existsSync(goFile)) {
  if (Date.now() > deadline) throw new Error('等待起跑信号超时')
  await new Promise((resolve) => setTimeout(resolve, 5))
}
const tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false, autoBind: false })
const call = (name, args = {}) => {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) throw new Error('missing tool ' + name)
  return tool.execute(args)
}
const source = createLiveSource({ dataDir: dir })
const fakeRes = () => ({ statusCode: 0, body: '', setHeader() {}, end(body) { this.body = String(body === undefined ? '' : body) } })
async function tree() {
  const res = fakeRes()
  await handleRequest({ url: API_PREFIX + '/tag-tree', method: 'GET', async *[Symbol.asyncIterator]() {} }, res, source)
  if (res.statusCode !== 200) throw new Error('tag-tree status ' + res.statusCode + ': ' + res.body.slice(0, 200))
  const payload = JSON.parse(res.body)
  if (!payload.ok) throw new Error('tag-tree not ok: ' + res.body.slice(0, 200))
  const keys = Object.keys(payload.data.facets).sort().join(',')
  if (keys !== 'direction,quality,topic') throw new Error('tag-tree facets=' + keys)
  const names = Object.values(payload.data.facets).flatMap((groups) => groups.flatMap((group) => group.children.map((child) => child.name)))
  return { total: payload.data.total, names }
}
const out = []
for (let round = 1; round <= rounds; round += 1) {
  const tag = round === 1 ? shared : ('并发' + role + 'R2-' + round)
  const rec = call('engram_record', {
    intent: '健壮性并发复验：' + role + '角色第' + round + '轮记录经验',
    action: '并发复验 ' + role + ' 角色第 ' + round + ' 轮跑测试',
    outcome: 'success',
    family: '跑测试',
    force: true,
    taskId: '并发复验-' + role + '-' + round,
  })
  if (rec === null || typeof rec !== 'object' || rec.skipped || typeof rec.id !== 'string' || rec.id === '') {
    throw new Error('record failed: ' + JSON.stringify(rec))
  }
  const labeled = call('engram_type', { action: 'label', id: rec.id, labels: [tag], facet: 'topic' })
  if (labeled === null || typeof labeled !== 'object' || !Array.isArray(labeled.labels) || !labeled.labels.includes(tag)) {
    throw new Error('label failed: ' + JSON.stringify(labeled))
  }
  const t = await tree()
  if (!t.names.includes(tag)) throw new Error('tag-tree 缺本轮标签 ' + tag + '：' + JSON.stringify(t.names.slice(0, 30)))
  if (!(t.total >= round && t.total <= rounds * 2)) throw new Error('tag-tree total 越界：' + t.total)
  out.push({ id: rec.id, tag, total: t.total })
}
console.log(JSON.stringify({ role, out }))
`

await checkAsync('并发：两子进程同时 engram_record + engram_type label(topic) + GET /tag-tree，不丢行/不重复登记', async () => {
  const dir = newDir('concurrent')
  CONC_DIR = dir
  ensureDefaultTypes(dir)
  const worker = path.join(dir, '_iter-040-r2-worker.mjs')
  fs.writeFileSync(worker, CONC_WORKER, 'utf8')
  const goFile = path.join(dir, '_iter-040-r2-go')
  const envOf = (role) => ({
    ENGRAM_TOOLS_URL: pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href,
    ENGRAM_LIVE_URL: pathToFileURL(path.join(projectRoot, 'ui', 'live.js')).href,
    ENGRAM_SHELL_URL: pathToFileURL(path.join(projectRoot, 'ui', 'shell.js')).href,
    ENGRAM_DATA: dir,
    ENGRAM_ROLE: role,
    ENGRAM_WORKER: worker,
    ENGRAM_GO: goFile,
  })
  const workerA = spawnNode(worker, envOf('甲'))
  const workerB = spawnNode(worker, envOf('乙'))
  fs.writeFileSync(goFile, 'go', 'utf8')
  const [resultA, resultB] = await Promise.all([workerA, workerB])
  for (const [role, result] of [['甲', resultA], ['乙', resultB]]) {
    assert.equal(result.code, 0, `${role} 子进程退出码 ${result.code}：${result.stderr}`)
    assert.equal(result.stderr.trim(), '', `${role} 子进程 stderr 非空：${result.stderr}`)
  }
  const payloads = [resultA, resultB].map((result) => lastJson(result.stdout))
  const idToTag = new Map()
  for (const payload of payloads) {
    assert.equal(payload.out.length, 3, `${payload.role} 应成功处理 3 轮，实际 ${payload.out.length}`)
    for (const item of payload.out) {
      assert.ok(!idToTag.has(item.id), `两个子进程出现重复经验 id：${item.id}`)
      idToTag.set(item.id, item.tag)
    }
  }
  assert.equal(idToTag.size, 6, `应产生 6 条不同经验，实际 ${idToTag.size}`)

  clearStoreReadCache(dir)
  const rows = readStore(dir).experiences
  assert.equal(rows.length, 6, `经验库应有 6 条，实际 ${rows.length}（并发丢更新）`)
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

  // 共享标签（第 1 轮两个进程同时登记）+ 4 个各自标签 → 词表恰好 5 条，不重复/不半写。
  const tags = readTagRegistryRaw(dir).tags
  assert.equal(tags.length, 5, `词表应有 5 条并发标签，实际 ${tags.length}（重复登记或半写）`)
  assert.equal(new Set(tags.map((item) => item.name)).size, tags.length, `词表出现重复标签：${JSON.stringify(tags.map((item) => item.name))}`)
  assert.deepEqual(
    tags.map((item) => item.name).sort(),
    ['并发共享R2', '并发甲R2-2', '并发甲R2-3', '并发乙R2-2', '并发乙R2-3'].sort(),
    `词表标签名不对：${JSON.stringify(tags.map((item) => item.name))}`,
  )
  for (const item of tags) {
    assert.equal(item.facet, 'topic', `并发登记的标签面应为 topic，实际 ${JSON.stringify(item)}`)
  }
  assert.deepEqual(listTempFiles(dir), [], '并发写词表后不应残留 .tmp')
  assert.equal(fs.existsSync(path.join(dir, 'exp-lib.json.lock')), false, '并发结束后残留 exp-lib.json.lock')
  const leftovers = (() => {
    try { return fs.readdirSync(dir).filter((name) => name.endsWith('.lock') || name.endsWith('.tmp')) } catch { return [] }
  })()
  assert.deepEqual(leftovers, [], `并发结束后残留临时文件/锁目录：${JSON.stringify(leftovers)}`)

  ensureTagOverrides(dir)
  for (const tag of ['并发共享R2', '并发甲R2-2', '并发甲R2-3', '并发乙R2-2', '并发乙R2-3']) {
    assert.equal(facetOf(tag), 'topic', `并发登记后 facetOf(${tag}) 应为 topic，实际 ${facetOf(tag)}`)
  }
})

check('并发后 GET /tag-tree：三面、total=6、共享标签 count=2/各自 count=1', () => {
  // 接上一个 check 的临时库（并发夹具目录）。
  const dir = CONC_DIR
  assert.ok(dir !== null, '并发夹具没有建起来，上一条 check 已失败')
  clearStoreReadCache(dir)
  const rows = readStore(dir).experiences
  const tree = tagTree(rows)
  assert.equal(tree.total, 6, `total 应为 6，实际 ${tree.total}`)
  assert.deepEqual(Object.keys(tree.facets).sort(), ['direction', 'quality', 'topic'])
  const topicChildren = treeChildren(tree, 'topic')
  const shared = topicChildren.find((item) => item.name === '并发共享R2')
  assert.ok(shared, `topic 面应有「并发共享R2」：${JSON.stringify(topicChildren.map((item) => item.name).slice(0, 20))}`)
  assert.equal(shared.count, 2, `共享标签 count 应为 2，实际 ${shared.count}`)
  assert.equal(shared.coverage, 0.3333, `共享标签覆盖率应为 2/6≈0.3333，实际 ${shared.coverage}`)
  for (const tag of ['并发甲R2-2', '并发甲R2-3', '并发乙R2-2', '并发乙R2-3']) {
    const child = topicChildren.find((item) => item.name === tag)
    assert.ok(child, `topic 面应有「${tag}」`)
    assert.equal(child.count, 1, `「${tag}」count 应为 1，实际 ${child.count}`)
    assert.equal(child.coverage, 0.1667, `「${tag}」覆盖率应为 1/6≈0.1667，实际 ${child.coverage}`)
  }
})

/* ------------------------------------------------------------------ */
/* 6. 新洞：冷进程 GET /tag-tree 是否加载磁盘词表                        */
/* ------------------------------------------------------------------ */

const COLD_WRITE = `
import fs from 'node:fs'
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const dir = process.env.ENGRAM_DATA
const tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false, autoBind: false })
const call = (name, args = {}) => {
  const tool = tools.find((item) => item.name === name)
  if (tool === undefined) throw new Error('missing ' + name)
  return tool.execute(args)
}
const rec = call('engram_record', {
  intent: '冷启动复验：先登记一个主题标签，再看新进程的视图',
  action: '跑测试验证冷启动 /tag-tree 视图',
  outcome: 'success',
  family: '跑测试',
  force: true,
  taskId: '冷启动复验R2',
})
const labeled = call('engram_type', { action: 'label', id: rec.id, labels: ['冷启动主题R2'], facet: 'topic' })
const registry = JSON.parse(fs.readFileSync(dir + '/tag-registry.json', 'utf8'))
console.log(JSON.stringify({ id: rec.id, labels: labeled.labels, registry: registry.tags.map((item) => item.name) }))
`

const COLD_READ = `
const { buildTools } = await import(process.env.ENGRAM_TOOLS_URL)
const { createLiveSource } = await import(process.env.ENGRAM_LIVE_URL)
const { handleRequest, API_PREFIX } = await import(process.env.ENGRAM_SHELL_URL)
const dir = process.env.ENGRAM_DATA
const source = createLiveSource({ dataDir: dir })
const fakeRes = () => ({ statusCode: 0, body: '', setHeader() {}, end(body) { this.body = String(body === undefined ? '' : body) } })
async function getJson(route) {
  const res = fakeRes()
  await handleRequest({ url: API_PREFIX + route, method: 'GET', async *[Symbol.asyncIterator]() {} }, res, source)
  if (res.statusCode !== 200) throw new Error(route + ' status ' + res.statusCode + ': ' + res.body.slice(0, 200))
  return JSON.parse(res.body)
}
const namesOf = (payload) => Object.values(payload.data.facets).flatMap((groups) => groups.flatMap((group) => group.children.map((child) => child.name)))
const tag = '冷启动主题R2'
// 先看：新进程里还没跑过任何 engram_* 工具。
const tree0 = await getJson('/tag-tree')
const registry = await getJson('/tag-registry')
const registryNames = Object.values((registry.data && registry.data.groups) || {}).flatMap((list) => list.map((item) => item.name))
// 再跑一次工具（会触发 ensureTagOverrides），看同一进程的视图是否变化。
const tools = buildTools((definition) => definition, { dataDir: dir, usageLog: false, autoBind: false })
const labels = tools.find((item) => item.name === 'engram_type').execute({ action: 'labels' })
const labelNames = (Array.isArray(labels.labels) ? labels.labels : []).map((item) => (item && item.name) || item)
const tree1 = await getJson('/tag-tree')
console.log(JSON.stringify({
  tree0Has: namesOf(tree0).includes(tag),
  tree0Total: tree0.data.total,
  tree0Facets: Object.keys(tree0.data.facets).sort(),
  registryHas: registryNames.includes(tag),
  labelsHas: labelNames.includes(tag),
  tree1Has: namesOf(tree1).includes(tag),
}))
`

await checkAsync('[缺陷·新洞] 冷进程 GET /tag-tree 应加载磁盘词表（已登记标签不能消失）', async () => {
  const dir = newDir('cold-start')
  ensureDefaultTypes(dir)
  const writeWorker = path.join(dir, '_iter-040-r2-cold-write.mjs')
  const readWorker = path.join(dir, '_iter-040-r2-cold-read.mjs')
  fs.writeFileSync(writeWorker, COLD_WRITE, 'utf8')
  fs.writeFileSync(readWorker, COLD_READ, 'utf8')
  const env = {
    ENGRAM_TOOLS_URL: pathToFileURL(path.join(projectRoot, 'kernel', 'tools.js')).href,
    ENGRAM_LIVE_URL: pathToFileURL(path.join(projectRoot, 'ui', 'live.js')).href,
    ENGRAM_SHELL_URL: pathToFileURL(path.join(projectRoot, 'ui', 'shell.js')).href,
    ENGRAM_DATA: dir,
  }
  const writeResult = await spawnNode(writeWorker, env)
  assert.equal(writeResult.code, 0, `写入子进程退出码 ${writeResult.code}：${writeResult.stderr}`)
  assert.equal(writeResult.stderr.trim(), '', `写入子进程 stderr 非空：${writeResult.stderr}`)
  const written = lastJson(writeResult.stdout)
  assert.ok(written.registry.includes('冷启动主题R2'), `写入后词表应含登记标签：${JSON.stringify(written.registry)}`)

  const readResult = await spawnNode(readWorker, env)
  assert.equal(readResult.code, 0, `读取子进程退出码 ${readResult.code}：${readResult.stderr}`)
  assert.equal(readResult.stderr.trim(), '', `读取子进程 stderr 非空：${readResult.stderr}`)
  const observed = lastJson(readResult.stdout)
  const evidence = JSON.stringify(observed)
  assert.deepEqual(observed.tree0Facets, ['direction', 'quality', 'topic'], `冷进程首次 /tag-tree 应只出三面：${evidence}`)
  assert.equal(observed.tree0Total, 1, `冷进程首次 /tag-tree total 应为 1（经验行可见）：${evidence}`)
  assert.ok(observed.registryHas, `同一冷进程 /tag-registry 应能看到已登记标签（写入确实落盘）：${evidence}`)
  assert.ok(observed.labelsHas, `同一冷进程 engram_type labels 应能看到已登记标签：${evidence}`)
  assert.ok(observed.tree1Has, `调用过工具（词表已加载）后 /tag-tree 应看到已登记标签：${evidence}`)
  assert.ok(
    observed.tree0Has,
    `冷进程首次 /tag-tree 没加载磁盘词表：已登记标签「冷启动主题R2」在视图里消失（${evidence}） | 期望：新进程 GET /tag-tree 先加载 dataDir 的 tag-registry.json（与 /tag-registry 同口径），已登记标签必须出现在树里`,
  )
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
