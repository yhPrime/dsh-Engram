/**
 * 0.41 · W41 白盒测试：对象搜索 / 写规则 / 不纳入召回
 *
 * 覆盖（计划书-0.41 §2–§4）：
 *  1) `engram_object list` 新增 `query`：按对象名 + 各链的步（族名/方向/note）模糊搜，
 *     复用 stateSimilarity（token/bigram 双信号），只返回 score>0 的 top-5；
 *     不传 query 仍全量列；空串/纯空白 = 全量；非字符串/超长 query 不崩。
 *  2) 匹配面：对象名、族名、方向、某一步的 note 都能命中；命中按分数降序。
 *  3) `engram_recall` 口径不变：对象不进候选、回执里没有任何对象名/note/id/chains。
 *  4) 提示段「写」句含 engram_object，且 ≤160 字、仍含 verdicts/不必每轮/流水账。
 *  5) 工具描述：engram_object 补「什么时候写 + 粒度」；engram_record 点明「可复用经验 vs 任务流水」分工。
 *
 * 只读代码 + 只写临时目录（fs.mkdtempSync），不触碰真实经验库 C:\Users\yh\WorkDeepSeek\.exp。
 * Run: node kernel/tests/iter-041-w1.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools, ensureDefaultTypes } from '../core.js'
import { OBJECTS_FILE, readObjects } from '../objects.js'
import { readStore, renderHint, renderHintSlim } from '../store.js'

const tempDirs = []
function makeTemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
function cleanup() {
  for (const dir of tempDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败不影响断言 */ }
  }
}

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
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

// —————————————————————————————————————————————————————————————
// 夹具：临时数据目录 + 两个族 + 两个方向 + 5 个对象
// —————————————————————————————————————————————————————————————
const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
let fixture = null
try {
  const base = makeTemp('iter-041-w1-')
  const dataDir = path.join(base, '.exp')
  ensureDefaultTypes(dataDir)
  const tools = buildTools((definition) => definition, { dataDir })
  const call = (name, args) => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool !== undefined, `工具不存在：${name}`)
    return tool.execute(args)
  }
  fixture = { base, dataDir, tools, call }
} catch (error) {
  console.log('夹具初始化失败（不是被测功能失败，先查夹具）：')
  console.log(error && error.stack ? error.stack : error)
  process.exit(1)
}
const { dataDir, tools, call } = fixture
const objectsFile = path.join(dataDir, OBJECTS_FILE)

check('0) 夹具隔离：数据目录在系统临时区，不指向真实库 .exp', () => {
  assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
  assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep), `数据目录不在临时区：${dataDir}`)
  assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
})

for (const family of ['写断言', '跑测试', '改代码']) {
  const created = call('engram_family', { action: 'create', family })
  assert.equal(created.family, family, `建族回执不对：${JSON.stringify(created)}`)
}

// 方向标签只能挂到已有经验上（engram_type label 的工具形态），先记锚点经验再登记。
const anchor = call('engram_record', {
  intent: '给插件按宿主契约写断言',
  action: '按宿主契约写断言并跑绿',
  outcome: 'success',
  family: '写断言',
  typeName: '开发',
})
assert.match(String(anchor.id || ''), /^ex_/u, `锚点经验没落库：${JSON.stringify(anchor)}`)

const registerDirection = (name) => call('engram_type', {
  action: 'label',
  id: anchor.id,
  labels: [name],
  facet: 'direction',
  family: '写断言',
})
for (const direction of ['契约断言', '回归断言']) {
  const out = registerDirection(direction)
  assert.ok((out.labels || []).includes(direction), `方向「${direction}」没登记上：${JSON.stringify(out)}`)
}

const OBJ_NAME = '对象列表模糊搜索'      // 名字 + 方向 + note 都高相关
const OBJ_WEAK = '对象列表改版'          // 只共享对象名前缀，排序应落后
const OBJ_NOTE = '给插件补回归测试'      // note「全量跑一遍」是唯一命中的强信号
const OBJ_DIRECTION = '调整提示段长度'   // 方向「回归断言」参与匹配
const OBJ_FAMILY = '同步版本号'          // 族「跑测试」是唯一命中的强信号

const createObject = (object, chain) => call('engram_object', { action: 'create', object, chain })
createObject(OBJ_NAME, [{ family: '写断言', direction: '契约断言', note: '给 list query 写命中排序断言' }])
createObject(OBJ_WEAK, [{ family: '跑测试', note: '只改版式' }])
createObject(OBJ_NOTE, [{ family: '跑测试', note: '全量跑一遍再补断言' }])
createObject(OBJ_DIRECTION, [{ family: '写断言', direction: '回归断言', note: '把 engram_object 塞进写句' }])
createObject(OBJ_FAMILY, [{ family: '跑测试', note: '只看清单' }])

const FIXTURE_TOTAL = 5
const namesOf = (out) => (out.objects || []).map((item) => item.object)
const assertQueryShape = (out, { total, query }) => {
  assert.equal(out.action, 'list', `回执 action 不对：${JSON.stringify(out)}`)
  // 0.41：超长 query 回执截到 200 码点（不放大成超长集合），但仍示意搜了这次。
  assert.ok(out.query.length <= 200, `回执 query 应截到 200 码点，实际 ${out.query.length}`)
  assert.equal(out.query, Array.from(query).slice(0, 200).join(''), `回执 query 应是截到 200 码点的值：${JSON.stringify(out.query)}`)
  assert.equal(out.total, total, `回执 total 应是库里对象数 ${total}，实际 ${out.total}`)
  assert.ok(Array.isArray(out.objects), '回执 objects 应是数组')
  assert.equal(out.count, out.objects.length, 'count 应等于返回条数')
  assert.ok(out.count <= 5, `query 结果最多 5 条，实际 ${out.count}`)
  for (const item of out.objects) {
    assert.equal(typeof item.score, 'number', `${item.object} 缺 score`)
    assert.ok(item.score > 0, `${item.object} 的 score 应 > 0，实际 ${item.score}`)
  }
  for (let index = 1; index < out.objects.length; index += 1) {
    assert.ok(out.objects[index - 1].score >= out.objects[index].score,
      `结果应按 score 降序：${out.objects.map((item) => item.score).join(' >= ')}`)
  }
}

check('1) 前置：5 个对象都落进 objects.jsonl（不是靠经验库冒充）', () => {
  assert.equal(readObjects(dataDir).length, FIXTURE_TOTAL)
  assert.equal(readStore(dataDir).experiences.some((row) => String(row.intent).includes(OBJ_NAME)), false,
    '对象名不该出现在经验库里')
})

// —————————————————————————————————————————————————————————————
// 1) 全量 list：不传 / 空串 / 纯空白 / 非字符串
// —————————————————————————————————————————————————————————————
check('1) 不传 query 仍全量列：count=objects.length=5，不返回 score/query', () => {
  const out = call('engram_object', { action: 'list' })
  assert.equal(out.action, 'list')
  assert.equal(out.count, FIXTURE_TOTAL)
  assert.equal(out.objects.length, FIXTURE_TOTAL)
  assert.deepEqual(new Set(namesOf(out)), new Set([OBJ_NAME, OBJ_WEAK, OBJ_NOTE, OBJ_DIRECTION, OBJ_FAMILY]))
  assert.equal('query' in out, false, `全量分支不该有 query：${JSON.stringify(out.query)}`)
  for (const item of out.objects) assert.equal('score' in item, false, '全量分支不该带 score')
})

check('1) query 空串 / 纯空白 = 全量（不算模糊搜）', () => {
  for (const query of ['', '   ', '\n\t ']) {
    const out = call('engram_object', { action: 'list', query })
    assert.equal(out.count, FIXTURE_TOTAL, `query=${JSON.stringify(query)} 应全量，实际 count=${out.count}`)
    assert.equal(out.objects.length, FIXTURE_TOTAL)
    assert.equal('query' in out, false, `query=${JSON.stringify(query)} 不该走模糊搜分支`)
  }
})

check('1) query 非字符串（数字/null/布尔/数组/对象/undefined）= 全量，不崩', () => {
  for (const query of [42, 0, null, true, [], {}, ['契约断言']]) {
    const out = call('engram_object', { action: 'list', query })
    assert.equal(out.count, FIXTURE_TOTAL, `query=${JSON.stringify(query)} 应全量，实际 count=${out.count}`)
    assert.equal(out.objects.length, FIXTURE_TOTAL)
    assert.equal('query' in out, false, `query=${JSON.stringify(query)} 不该走模糊搜分支`)
  }
  const noQuery = call('engram_object', { action: 'list', query: undefined })
  assert.equal(noQuery.count, FIXTURE_TOTAL)
})

// 用生僻字当「完全无关」：stateSimilarity 是字符级 token，常见汉字偶尔撞一个也会 score>0。
const UNRELATED_QUERY = '龘靐齉爩'
check('1) query 超长（约 3200 字、与对象完全无关）不崩，回执结构完整且不命中', () => {
  const longQuery = UNRELATED_QUERY.repeat(800)
  const out = call('engram_object', { action: 'list', query: longQuery })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: longQuery.trim() })
  assert.equal(out.count, 0, `无关超长 query 应 0 命中，实际：${namesOf(out).join('、')}`)
  assert.deepEqual(out.objects, [])
})

check('1) list 只读：query 后 objects.jsonl 字节不变', () => {
  const before = fs.readFileSync(objectsFile, 'utf8')
  call('engram_object', { action: 'list', query: '契约断言' })
  const after = fs.readFileSync(objectsFile, 'utf8')
  assert.equal(after, before, 'list query 不该改写对象库')
})

// —————————————————————————————————————————————————————————————
// 2) query 命中面：对象名 / 方向 / note / 族名 + 排序 + 过滤
// —————————————————————————————————————————————————————————————
check('2) query 命中对象名：OBJ_NAME 第一，共享前缀的 OBJ_WEAK 排在后面', () => {
  const out = call('engram_object', { action: 'list', query: '对象列表模糊搜索' })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: '对象列表模糊搜索' })
  const names = namesOf(out)
  assert.equal(names[0], OBJ_NAME, `名字最相关的应排第一，实际：${names.join('、')}`)
  assert.ok(names.includes(OBJ_WEAK), `共享「对象列表」前缀的 OBJ_WEAK 应命中，实际：${names.join('、')}`)
  const scoreOf = (name) => out.objects.find((item) => item.object === name).score
  assert.ok(scoreOf(OBJ_NAME) > scoreOf(OBJ_WEAK), '完全命中对象名应比只共享前缀分高')
})

check('2) query 命中某一步的方向：契约断言 → OBJ_NAME 第一，OBJ_DIRECTION 靠「断言」命中', () => {
  const out = call('engram_object', { action: 'list', query: '契约断言' })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: '契约断言' })
  assert.equal(namesOf(out)[0], OBJ_NAME, `方向完全匹配的应排第一，实际：${namesOf(out).join('、')}`)
  assert.ok(namesOf(out).includes(OBJ_DIRECTION), '方向里的「断言」应让 OBJ_DIRECTION 也命中')
  assert.ok(!namesOf(out).includes(OBJ_WEAK), `无关对象被误召回：${namesOf(out).join('、')}`)
  assert.ok(!namesOf(out).includes(OBJ_FAMILY), `无关对象被误召回：${namesOf(out).join('、')}`)
})

check('2) query 命中某一步的 note：全量跑一遍 → OBJ_NOTE 第一', () => {
  const out = call('engram_object', { action: 'list', query: '全量跑一遍' })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: '全量跑一遍' })
  assert.equal(namesOf(out)[0], OBJ_NOTE, `note 完全命中的应排第一，实际：${namesOf(out).join('、')}`)
  assert.ok(!namesOf(out).includes(OBJ_NAME), `无关对象被误召回：${namesOf(out).join('、')}`)
})

check('2) query 命中族名：跑测试 → 名字/note 都不含该词的 OBJ_FAMILY 靠族名命中', () => {
  const out = call('engram_object', { action: 'list', query: '跑测试' })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: '跑测试' })
  assert.equal(OBJ_FAMILY.includes('跑测试'), false, 'OBJ_FAMILY 的对象名本身不含「跑测试」')
  assert.ok(namesOf(out).includes(OBJ_FAMILY), `族名「跑测试」没让 OBJ_FAMILY 命中：${namesOf(out).join('、')}`)
  assert.ok(namesOf(out).includes(OBJ_NOTE), 'OBJ_NOTE 的族与 note 都带跑/测试信号，应命中')
})

check('2) query 首尾空白先 trim 再匹配（回执 query 也是 trim 后的）', () => {
  const out = call('engram_object', { action: 'list', query: '  契约断言  ' })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: '契约断言' })
  assert.equal(namesOf(out)[0], OBJ_NAME)
})

check('2) 完全无关的 query 返回空数组但 total 仍是库内对象数（过滤生效）', () => {
  const out = call('engram_object', { action: 'list', query: UNRELATED_QUERY })
  assertQueryShape(out, { total: FIXTURE_TOTAL, query: UNRELATED_QUERY })
  assert.equal(out.count, 0)
  assert.deepEqual(out.objects, [])
})

// —————————————————————————————————————————————————————————————
// 3) top-5 上限：7 个同前缀对象全部命中时只回 5 条
// —————————————————————————————————————————————————————————————
for (let index = 1; index <= 7; index += 1) {
  createObject(`批量搜索对象${index}`, [{ family: '改代码', note: '批量造的对象' }])
}
const BATCH_TOTAL = FIXTURE_TOTAL + 7

check('3) 7 个对象都命中时只返回 top-5，count=5、score 降序、全是同前缀对象', () => {
  const out = call('engram_object', { action: 'list', query: '批量搜索对象' })
  assertQueryShape(out, { total: BATCH_TOTAL, query: '批量搜索对象' })
  assert.equal(out.count, 5, `top-5 上限应只回 5 条，实际 ${out.count}`)
  for (const name of namesOf(out)) {
    assert.ok(name.startsWith('批量搜索对象'), `top-5 应全是高相关的批量对象，实际混入「${name}」`)
  }
  assert.equal(new Set(namesOf(out)).size, 5, '返回对象不应重复')
})

check('3) 加了 7 个对象后全量 list 仍是全量（12 条）', () => {
  const out = call('engram_object', { action: 'list' })
  assert.equal(out.count, BATCH_TOTAL)
  assert.equal(out.objects.length, BATCH_TOTAL)
})

check('3) 批量对象加入后，无关 query 仍不命中（total 更新为 12）', () => {
  const out = call('engram_object', { action: 'list', query: UNRELATED_QUERY })
  assertQueryShape(out, { total: BATCH_TOTAL, query: UNRELATED_QUERY })
  assert.equal(out.count, 0)
})

// —————————————————————————————————————————————————————————————
// 4) engram_recall 口径不变：对象不纳入召回
// —————————————————————————————————————————————————————————————
const recallCall = call('engram_record', {
  intent: '给插件补回归断言并跑绿',
  action: '补回归断言后跑绿',
  outcome: 'success',
  family: '写断言',
  typeName: '开发',
})
assert.equal(recallCall.action, 'added', `召回夹具经验没落库：${JSON.stringify(recallCall)}`)

check('4) 前置：对象库 12 条、经验库独立有行，两者物理分家', () => {
  assert.equal(readObjects(dataDir).length, BATCH_TOTAL)
  assert.ok(readStore(dataDir).experiences.length >= 1, '经验库应至少有召回夹具')
})

check('4) engram_recall 回执没有 objects / chains / score 字段，候选 id 全是 ex_', () => {
  const out = call('engram_recall', { intent: '找对象链的模糊搜索入口', limit: 8 })
  assert.equal('objects' in out, false, `engram_recall 不该返回对象字段：${JSON.stringify(Object.keys(out))}`)
  assert.equal('chains' in out, false, 'engram_recall 回执不该有 chains')
  assert.ok(Array.isArray(out.candidates), 'candidates 应是数组')
  for (const candidate of out.candidates) {
    assert.match(String(candidate.id || ''), /^ex_/u, `候选应是经验行，实际 ${candidate.id}`)
    assert.equal('chains' in candidate, false, '经验候选不该带对象链')
  }
})

check('4) engram_recall 回执文本里没有任何对象名 / 对象步的 note / 对象 id', () => {
  for (const args of [
    { intent: '找对象链的模糊搜索入口', limit: 8 },
    { intent: '对象链搜索入口', all: true, limit: 8 },
  ]) {
    const text = JSON.stringify(call('engram_recall', args))
    for (const name of [OBJ_NAME, OBJ_WEAK, OBJ_NOTE, OBJ_DIRECTION, OBJ_FAMILY, '批量搜索对象1']) {
      assert.equal(text.includes(name), false, `engram_recall 回执漏出了对象名「${name}」`)
    }
    for (const note of ['给 list query 写命中排序断言', '全量跑一遍再补断言', '批量造的对象']) {
      assert.equal(text.includes(note), false, `engram_recall 回执漏出了对象步 note「${note}」`)
    }
    assert.equal(/ob_[0-9a-f]{8}/u.test(text), false, 'engram_recall 回执漏出了对象 id')
  }
})

// —————————————————————————————————————————————————————————————
// 5) 提示段：含 engram_object，≤160 字，仍含 verdicts/不必每轮/流水账
// —————————————————————————————————————————————————————————————
const hintDir = makeTemp('iter-041-w1-hint-')
const hint = renderHintSlim({ dataDir: hintDir, hintSkills: false }, 160)
const guide = hint.split('\n').find((line) => line.includes('engram_recall'))

check('5) 提示段指引行 ≤160 字，含 engram_object/verdicts/不必每轮/流水账', () => {
  assert.ok(guide !== undefined, `提示段应含 engram_recall，实际 ${JSON.stringify(hint)}`)
  assert.ok([...guide].length <= 160, `指引行应 ≤160 字，实际 ${[...guide].length}`)
  for (const word of ['engram_object', 'verdicts', '不必每轮', '流水账']) {
    assert.ok(guide.includes(word), `提示段应含「${word}」，实际 ${JSON.stringify(guide)}`)
  }
  assert.ok([...hint].length <= 160, `空库提示段应 ≤160 字，实际 ${[...hint].length}`)
})

check('5) 提示段「写」句同时指向 engram_record 与 engram_object（多步任务/任务流水用 engram_object）', () => {
  const writeSentence = guide.slice(guide.indexOf('写：'))
  assert.ok(writeSentence.includes('engram_record'), `「写」句缺 engram_record：${writeSentence}`)
  assert.ok(writeSentence.includes('engram_object'), `「写」句缺 engram_object：${writeSentence}`)
  assert.match(writeSentence, /多步任务|任务流水/u, `「写」句没说清什么时候用 engram_object：${writeSentence}`)
})

check('5) renderHint 默认走瘦身档：同样 ≤160 字且含 engram_object/verdicts', () => {
  const out = renderHint({ dataDir: hintDir })
  assert.ok([...out].length <= 160, `默认提示段应 ≤160 字，实际 ${[...out].length}`)
  assert.ok(out.includes('engram_object'), `默认提示段缺 engram_object：${JSON.stringify(out)}`)
  assert.ok(out.includes('verdicts'), `默认提示段缺 verdicts：${JSON.stringify(out)}`)
})

// —————————————————————————————————————————————————————————————
// 6) 工具描述：写规则 + 分工
// —————————————————————————————————————————————————————————————
const objectDesc = tools.find((tool) => tool.name === 'engram_object').description
const recordDesc = tools.find((tool) => tool.name === 'engram_record').description

check('6) engram_object 描述含【什么时候写】+ 粒度三件套（对象名=任务 / 一条链=一次做法 / 一步=族+方向）', () => {
  assert.ok(objectDesc.includes('【什么时候写】'), `缺【什么时候写】：${objectDesc}`)
  assert.ok(objectDesc.includes('对象名=任务'), `粒度缺「对象名=任务」：${objectDesc}`)
  assert.ok(objectDesc.includes('一条链=一次做法'), `粒度缺「一条链=一次做法」：${objectDesc}`)
  assert.ok(objectDesc.includes('一步=族+方向'), `粒度缺「一步=族+方向」：${objectDesc}`)
})

check('6) engram_object 描述说明 list 可带 query 模糊搜（top 5），且仍声明不参与召回', () => {
  assert.ok(/list[^。]*query/u.test(objectDesc), `list query 没讲清：${objectDesc}`)
  assert.match(objectDesc, /top\s*5|top-5/u, `没写 top 5 上限：${objectDesc}`)
  assert.ok(objectDesc.includes('不参与召回'), `对象不参与召回的口径丢了：${objectDesc}`)
})

check('6) engram_record 描述点明分工：可复用做法 vs 一件具体任务的任务流水（指向 engram_object）', () => {
  assert.ok(recordDesc.includes('可复用'), `engram_record 描述没讲「可复用」：${recordDesc}`)
  assert.ok(recordDesc.includes('engram_object'), `engram_record 描述没指向 engram_object：${recordDesc}`)
  assert.match(recordDesc, /任务流水|具体任务/u, `engram_record 描述没点明「任务流水用 engram_object」的分工：${recordDesc}`)
})

// —————————————————————————————————————————————————————————————
cleanup()
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
