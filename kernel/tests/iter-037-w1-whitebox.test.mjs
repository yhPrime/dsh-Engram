/**
 * 0.37 技能索引导航 · 第一轮验收（W1 白盒）
 *
 * 覆盖 0.37 已实施改动的白盒行为：
 *  - skillGroupsOf：套件入口同组 / 纯根下 / 空数组 / 单组；
 *  - listSkillsCached：skills 树 mtime 签名失效（增删当次可见）、签名不变命中缓存、签名拿不到时的 TTL 兜底；
 *  - readFamilyByName：精确 / 大小写不敏感 / 族不存在 / 空串；
 *  - engram_recall({group})：空组（未分组为空）与不存在的组；
 *  - engram_recall({family})：族内 ≤8 条直接给、>8 条走排序；
 *  - extractQueryTags：固定三面 action/topic/quality，不含 object 键。
 *
 * 只读源码、只建 mkdtemp 夹具，不写真实库。
 * Run: node kernel/tests/iter-037-w1-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { listSkillsCached, skillGroupsOf } from '../skills.js'
import { readFamilyByName } from '../shard-store.js'
import { ensureDefaultTypes } from '../store.js'
import { TAG_FACETS, extractQueryTags, facetOf, registrySnapshot, resetTagOverridesForTests } from '../tag-registry.js'
import { buildTools } from '../tools.js'

const REPRO = 'node kernel/tests/iter-037-w1-whitebox.test.mjs'

let passed = 0
const failures = []
const tempDirs = []

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    const message = error && error.message ? error.message : String(error)
    failures.push({ name, message })
    console.log(`  FAIL ${name}`)
    console.log(`       ${message}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具                                                                        */
/* -------------------------------------------------------------------------- */

function mkdtemp(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

/** 同步小睡：让目录 mtime 有可观测的推进（某些文件系统时间粒度较粗）。 */
function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

function makeSkill(dataDir, rel, name, description) {
  const skillDir = path.join(dataDir, 'skills', rel)
  fs.mkdirSync(skillDir, { recursive: true })
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n## 做法\n正文\n`,
    'utf8',
  )
}

function makeCall(dataDir) {
  const tools = buildTools((definition) => definition, { dataDir })
  return (name, args) => tools.find((tool) => tool.name === name).execute(args)
}

function skillSlugs(list) {
  return list.map((skill) => String((skill && (skill.slug || skill.id)) || ''))
}

/* -------------------------------------------------------------------------- */
/* 1. skillGroupsOf 的四种形态                                                  */
/* -------------------------------------------------------------------------- */

check('skillGroupsOf：套件入口（无斜杠）与子技能同组', () => {
  const out = skillGroupsOf([{ slug: 'suite' }, { slug: 'suite/a' }, { slug: 'suite/b' }, { slug: 'solo' }])
  assert.equal(out.groups.length, 1, `应只有 1 个组，实际 ${out.groups.map((group) => group.name).join(',')}`)
  assert.equal(out.groups[0].name, 'suite')
  assert.deepEqual(
    out.groups[0].skills.map((skill) => skill.slug).sort(),
    ['suite', 'suite/a', 'suite/b'],
    '套件入口应与两个子技能同组',
  )
  assert.deepEqual(out.ungrouped.map((skill) => skill.slug), ['solo'], '根下独立技能应进未分组')
})

check('skillGroupsOf：入口出现在子技能之后也归同组（顺序无关）', () => {
  const out = skillGroupsOf([{ slug: 'suite/a' }, { slug: 'suite' }])
  assert.equal(out.groups.length, 1)
  assert.deepEqual(
    out.groups[0].skills.map((skill) => skill.slug).sort(),
    ['suite', 'suite/a'],
    '入口在列表末尾时仍应进同名组',
  )
  assert.deepEqual(out.ungrouped, [])
})

check('skillGroupsOf：纯根下技能 → 无组、全部 ungrouped', () => {
  const out = skillGroupsOf([{ slug: 'alpha' }, { slug: 'beta' }])
  assert.deepEqual(out.groups, [], '没有斜杠 slug 时不应造出组')
  assert.deepEqual(out.ungrouped.map((skill) => skill.slug), ['alpha', 'beta'])
})

check('skillGroupsOf：空数组 → groups 与 ungrouped 都为空', () => {
  const out = skillGroupsOf([])
  assert.deepEqual(out.groups, [])
  assert.deepEqual(out.ungrouped, [])
  // 防御：非数组入参按空处理（0.37 新增函数，调用方可能传 undefined）
  const nullOut = skillGroupsOf(null)
  assert.deepEqual(nullOut.groups, [])
  assert.deepEqual(nullOut.ungrouped, [])
})

check('skillGroupsOf：单组 → 只有该组、ungrouped 为空', () => {
  const out = skillGroupsOf([{ slug: '动画/a' }, { slug: '动画/b' }])
  assert.equal(out.groups.length, 1)
  assert.equal(out.groups[0].name, '动画')
  assert.equal(out.groups[0].skills.length, 2)
  assert.deepEqual(out.ungrouped, [])
})

/* -------------------------------------------------------------------------- */
/* 2. listSkillsCached：mtime 签名失效 + TTL 兜底                               */
/* -------------------------------------------------------------------------- */

check('listSkillsCached：新增/删除技能（目录 mtime 变）当次可见，不等 TTL', () => {
  const dataDir = mkdtemp('engram-037w1-skillcache-')
  makeSkill(dataDir, 'alpha', '甲技能', '甲的一句话')
  const root = path.join(dataDir, 'skills')

  const first = listSkillsCached(dataDir, { onlyLocal: true })
  assert.deepEqual(skillSlugs(first), ['alpha'], `首次应只看到 alpha，实际 ${skillSlugs(first)}`)

  const beforeAdd = fs.statSync(root).mtimeMs
  sleepMs(40)
  makeSkill(dataDir, 'beta', '乙技能', '乙的一句话')
  if (!(fs.statSync(root).mtimeMs > beforeAdd)) {
    // 目录 mtime 粒度较粗（<1s）时显式推进：用例要测的是「签名变化 → 重扫」这条路径。
    const bump = new Date(beforeAdd + 5000)
    fs.utimesSync(root, bump, bump)
  }
  const second = listSkillsCached(dataDir, { onlyLocal: true })
  assert.deepEqual(skillSlugs(second), ['alpha', 'beta'], `新增技能应立即可见，实际 ${skillSlugs(second)}`)

  const beforeDelete = fs.statSync(root).mtimeMs
  sleepMs(40)
  fs.rmSync(path.join(root, 'beta'), { recursive: true, force: true })
  if (!(fs.statSync(root).mtimeMs > beforeDelete)) {
    const bump = new Date(beforeDelete + 5000)
    fs.utimesSync(root, bump, bump)
  }
  const third = listSkillsCached(dataDir, { onlyLocal: true })
  assert.deepEqual(skillSlugs(third), ['alpha'], `删除技能应立即可见，实际 ${skillSlugs(third)}`)
})

check('listSkillsCached：签名不变 → 命中缓存（同一数组引用）', () => {
  const dataDir = mkdtemp('engram-037w1-skillcache-hit-')
  makeSkill(dataDir, 'alpha', '甲技能', '甲的一句话')
  const first = listSkillsCached(dataDir, { onlyLocal: true })
  const second = listSkillsCached(dataDir, { onlyLocal: true })
  assert.equal(second, first, '签名一致时应返回缓存里的同一个数组，而不是重扫出来的新数组')
})

check('listSkillsCached：签名拿不到（skills 根消失）→ TTL 内退回计时缓存，过期后重扫', () => {
  const dataDir = mkdtemp('engram-037w1-skillcache-ttl-')
  makeSkill(dataDir, 'alpha', '甲技能', '甲的一句话')
  const root = path.join(dataDir, 'skills')

  const warm = listSkillsCached(dataDir, { onlyLocal: true })
  assert.deepEqual(skillSlugs(warm), ['alpha'], '前置：缓存里应有 alpha')

  fs.rmSync(root, { recursive: true, force: true })
  assert.equal(fs.existsSync(root), false, '前置：skills 根已删除（签名应为 null）')

  const stale = listSkillsCached(dataDir, { onlyLocal: true })
  assert.equal(stale, warm, '签名拿不到且在 TTL 内 → 退回计时缓存（同一数组）')

  const realNow = Date.now
  try {
    Date.now = () => realNow() + 11000
    const rescanned = listSkillsCached(dataDir, { onlyLocal: true })
    assert.notEqual(rescanned, warm, 'TTL 过期后应重扫（新数组），不再返回计时缓存')
    assert.deepEqual(skillSlugs(rescanned), [], '重扫时目录不存在 → 空列表')
  } finally {
    Date.now = realNow
  }

  // 根目录重建：签名由 null 变非 null，应立即重扫（不必等 TTL）
  makeSkill(dataDir, 'gamma', '丙技能', '丙的一句话')
  const revived = listSkillsCached(dataDir, { onlyLocal: true })
  assert.deepEqual(skillSlugs(revived), ['gamma'], `根目录重建后应立刻看到 gamma，实际 ${skillSlugs(revived)}`)
})

/* -------------------------------------------------------------------------- */
/* 3. readFamilyByName：精确 / 大小写 / 不存在 / 空串                          */
/* -------------------------------------------------------------------------- */

let familyFixture = null
function getFamilyFixture() {
  if (familyFixture !== null) return familyFixture
  const dataDir = mkdtemp('engram-037w1-family-')
  ensureDefaultTypes(dataDir)
  const call = makeCall(dataDir)
  call('engram_record', { intent: '推送发布', action: 'git push', outcome: 'success', family: 'git 推送', type: '开发' })
  call('engram_record', { intent: '再推一次', action: 'git push --tags', outcome: 'success', family: 'git 推送', type: '开发' })
  call('engram_record', { intent: '跑校验', action: 'npm test', outcome: 'success', family: '跑测试', type: '开发' })
  for (let index = 0; index < 9; index += 1) {
    call('engram_record', {
      intent: `写断言第 ${index} 次`,
      action: `assert 第 ${index} 次`,
      outcome: 'success',
      family: '写断言',
      type: '开发',
    })
  }
  familyFixture = { dataDir, call }
  return familyFixture
}

check('readFamilyByName：精确族名 → 只返回该族记录', () => {
  const { dataDir } = getFamilyFixture()
  const rows = readFamilyByName(dataDir, 'git 推送')
  assert.equal(rows.length, 2, `「git 推送」应有 2 条，实际 ${rows.length}`)
  assert.ok(rows.every((row) => row.family === 'git 推送'), `返回行应都属于该族，实际 ${rows.map((row) => row.family).join(',')}`)
  assert.ok(rows.every((row) => String(row.id || '') !== ''), '返回行都应带 id')
})

check('readFamilyByName：大小写不敏感 → 与精确查询同一批记录', () => {
  const { dataDir } = getFamilyFixture()
  const exact = readFamilyByName(dataDir, 'git 推送')
  const upper = readFamilyByName(dataDir, 'GIT 推送')
  assert.equal(upper.length, exact.length, `大小写变体应返回同样条数，实际 ${upper.length} vs ${exact.length}`)
  assert.deepEqual(
    upper.map((row) => row.id).sort(),
    exact.map((row) => row.id).sort(),
    '大小写变体应命中同一个族分片',
  )
})

check('readFamilyByName：族不存在 → 明确报错（列出已有族）', () => {
  const { dataDir } = getFamilyFixture()
  let message = ''
  try {
    readFamilyByName(dataDir, '不存在的族')
  } catch (error) {
    message = String(error && error.message || '')
  }
  assert.match(message, /没有这个族/u, `应报「没有这个族」，实际「${message}」`)
  assert.match(message, /现有如/u, `错误信息应列出已有族，实际「${message}」`)
})

check('readFamilyByName：空串 / 空白 / null / undefined → 报「族名不能为空」', () => {
  const { dataDir } = getFamilyFixture()
  for (const value of ['', '   ', null, undefined]) {
    assert.throws(
      () => readFamilyByName(dataDir, value),
      /族名不能为空/u,
      `入参 ${JSON.stringify(value)} 应报族名不能为空`,
    )
  }
})

/* -------------------------------------------------------------------------- */
/* 4. engram_recall({group})：空组与不存在的组                                     */
/* -------------------------------------------------------------------------- */

let groupFixture = null
function getGroupFixture() {
  if (groupFixture !== null) return groupFixture
  const dataDir = mkdtemp('engram-037w1-group-')
  // 只放套件子技能：根下没有独立技能 → 未分组为空组
  makeSkill(dataDir, 'suite/child-a', '子技能甲', '甲的一句话')
  makeSkill(dataDir, 'suite/child-b', '子技能乙', '乙的一句话')
  groupFixture = { dataDir, call: makeCall(dataDir) }
  return groupFixture
}

check('engram_recall({group})：空组（未分组无技能）→ count 0、skills 为空数组', () => {
  const { call } = getGroupFixture()
  // 前置：组目录本身是有的（否则「空组」没有意义）
  const suite = call('engram_recall', { group: 'suite' })
  assert.equal(suite.count, 2, `前置：suite 组应有 2 个技能，实际 ${suite.count}`)

  const out = call('engram_recall', { group: '未分组' })
  assert.equal(out.mode, 'skill-group')
  assert.equal(out.group, '未分组')
  assert.equal(out.count, 0, `空组 count 应为 0，实际 ${out.count}`)
  assert.deepEqual(out.skills, [], `空组 skills 应为空数组，实际 ${JSON.stringify(out.skills)}`)
  assert.match(out.note, /engram_recall\(\{skill/u, '组视图应提示用 {skill} 取正文')
})

check('engram_recall({group})：UNGROUPED 别名落到未分组（空组）', () => {
  const { call } = getGroupFixture()
  const out = call('engram_recall', { group: 'UNGROUPED' })
  assert.equal(out.group, '未分组')
  assert.equal(out.count, 0)
})

check('engram_recall({group})：组不存在 → 明确报错，不静默回退', () => {
  const { call } = getGroupFixture()
  let message = ''
  try {
    call('engram_recall', { group: '不存在的组' })
  } catch (error) {
    message = String(error && error.message || '')
  }
  assert.match(message, /没有这个技能组/u, `应报「没有这个技能组」，实际「${message}」`)
  assert.match(message, /未分组/u, `错误信息应列出已有组（含未分组），实际「${message}」`)
})

/* -------------------------------------------------------------------------- */
/* 5. engram_recall({family})：≤8 与 >8 两个分支                                   */
/* -------------------------------------------------------------------------- */

check('engram_recall({family})：族内 ≤8 条 → 按最近使用倒序直接给，不算相似度', () => {
  const { call } = getFamilyFixture()
  const out = call('engram_recall', { family: 'git 推送' })
  assert.equal(out.mode, 'family')
  assert.equal(out.family, 'git 推送')
  assert.equal(out.count, 2, `count 应报全族条数 2，实际 ${out.count}`)
  assert.equal(out.candidates.length, 2, `≤8 应全部给出 2 条，实际 ${out.candidates.length}`)
  assert.match(out.note, /没算相似度/u, `≤8 回执应说明未算相似度，实际「${out.note}」`)
  const times = out.candidates.map((candidate) => String(candidate.lastSeenAt || ''))
  for (let index = 1; index < times.length; index += 1) {
    assert.ok(times[index - 1].localeCompare(times[index]) >= 0, `应按最近使用倒序，实际 ${times.join(' -> ')}`)
  }
  assert.ok(out.candidates.every((candidate) => String(candidate.id || '') !== '' && String(candidate.intent || '') !== ''), '候选应带 id 与 intent')
})

check('engram_recall({family})：≤8 分支也尊重 limit（count 报全族条数）', () => {
  const { call } = getFamilyFixture()
  const out = call('engram_recall', { family: 'git 推送', limit: 1 })
  assert.equal(out.candidates.length, 1, `limit=1 应只给 1 条，实际 ${out.candidates.length}`)
  assert.equal(out.count, 2, `count 应报全族条数 2，实际 ${out.count}`)
})

check('engram_recall({family})：族内 >8 条 → 走相似度排序，最多 8 条', () => {
  const { call } = getFamilyFixture()
  const out = call('engram_recall', { family: '写断言', intent: '写 assert 断言' })
  assert.equal(out.mode, 'family')
  assert.equal(out.family, '写断言')
  assert.equal(out.count, 9, `count 应报全族条数 9，实际 ${out.count}`)
  assert.match(out.note, /族内超过 8 条/u, `>8 回执应说明走排序，实际「${out.note}」`)
  assert.ok(out.candidates.length >= 1, `>8 分支应至少给出 1 条，实际 ${out.candidates.length}`)
  assert.ok(out.candidates.length <= 8, `>8 分支最多给 8 条，实际 ${out.candidates.length}`)
})

check('engram_recall({family})：≤8 与 >8 两分支的候选形状应一致（顶层带 id/intent）', () => {
  const { call } = getFamilyFixture()
  const small = call('engram_recall', { family: 'git 推送' })
  const big = call('engram_recall', { family: '写断言', intent: '写 assert 断言' })
  const smallKeys = JSON.stringify(Object.keys(small.candidates[0] || {}).sort())
  const bigKeys = JSON.stringify(Object.keys(big.candidates[0] || {}).sort())
  const missing = big.candidates.filter((candidate) => (
    String((candidate && candidate.id) || '') === '' || (candidate && candidate.intent === undefined)
  ))
  assert.equal(
    missing.length,
    0,
    `>8 分支候选应像 ≤8 一样带顶层 id/intent；本次返回 ${big.candidates.length} 条候选，其中 ${missing.length} 条缺顶层字段。`
      + `>8 顶层键=${bigKeys}；≤8 顶层键=${smallKeys}。`
      + `>8 的 id 只藏在 evidence[0].id=${JSON.stringify(big.candidates[0] && big.candidates[0].evidence && big.candidates[0].evidence[0] && big.candidates[0].evidence[0].id)}`,
  )
  const ids = big.candidates.map((candidate) => String((candidate && candidate.id) || ''))
  assert.equal(new Set(ids).size, ids.length, `候选 id 不应重复，实际 ${JSON.stringify(ids)}`)
})

/* -------------------------------------------------------------------------- */
/* 6. 三面 extractQueryTags 不含 object 键                                      */
/* -------------------------------------------------------------------------- */

check('extractQueryTags：固定三面 action/topic/quality，没有 object 键', () => {
  resetTagOverridesForTests()
  assert.deepEqual([...TAG_FACETS], ['action', 'topic', 'quality'], '面顺序应为 action/topic/quality')

  const empty = extractQueryTags('')
  assert.deepEqual(Object.keys(empty).sort(), ['action', 'quality', 'topic'], `空意图应返回三面，实际 ${Object.keys(empty).join(',')}`)
  assert.equal(Object.prototype.hasOwnProperty.call(empty, 'object'), false, '空意图结果不得带 object 键')

  const tags = extractQueryTags('git push 提交，研学课 假绿')
  assert.deepEqual(Object.keys(tags).sort(), ['action', 'quality', 'topic'], `实际键 ${Object.keys(tags).join(',')}`)
  assert.equal('object' in tags, false, '查询标签不得再出现 object 面')
  assert.ok(tags.action.includes('提交'), `动作面应含「提交」，实际 ${tags.action.join(',')}`)
  assert.ok(tags.action.includes('推送'), `动作面应含「推送」，实际 ${tags.action.join(',')}`)
  assert.ok(tags.topic.includes('研学课'), `主题面应含「研学课」，实际 ${tags.topic.join(',')}`)
  assert.ok(tags.quality.includes('假绿'), `质量面应含「假绿」，实际 ${tags.quality.join(',')}`)
})

check('extractQueryTags：词表快照只剩三面，旧对象面词不再解析出面', () => {
  resetTagOverridesForTests()
  const groups = registrySnapshot().groups
  assert.deepEqual(Object.keys(groups).sort(), ['action', 'quality', 'topic'], `快照面应为三面，实际 ${Object.keys(groups).join(',')}`)
  assert.equal('object' in groups, false, 'registrySnapshot 不得再有 object 面')
  assert.equal(facetOf('代码'), null, 'object 面已物理删除，旧对象面词不应再解析出面')
})

/* -------------------------------------------------------------------------- */
/* 收尾                                                                        */
/* -------------------------------------------------------------------------- */

for (const dir of tempDirs) {
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // 清理失败不影响结论
  }
}

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failures.length} 项`)
if (failures.length > 0) {
  console.log('')
  console.log(`失败明细（复现：${REPRO}）`)
  for (const item of failures) {
    console.log(`- ${item.name}`)
    console.log(`  期望/实际：${item.message}`)
  }
  process.exit(1)
}
