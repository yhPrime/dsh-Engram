/**
 * 迭代 R6 · 健壮性（第六轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录与补发）。
 *
 * 与既有五轮健壮性测试的换位说明（避免「改名重跑」）：
 * - iter-robust.test.mjs（R1，12 条）：空库/缺 SKILL.md/坏 frontmatter/坏 skill.json、dataDir 不存在或父级是文件、
 *   surface 缺失、坏 source、按 sessionId 并发、maxGiven 边界、skill 参数类型、目录 id 唯一、128 会话上限；
 * - iter-r2-robust.test.mjs（R2，8 条）：dataDir 是文件与锁文件占用、0 字节/二进制 SKILL.md、1MB ASCII 正文、
 *   分片追加坏行、givenAt 脏值、payload 缺字段、并行 pre-step、50 轮增长；
 * - iter-r3-robust.test.mjs（R3，8 组）：目录项类型错乱、frontmatter 藏标题/围栏/控制字符、截断阈值与 digest、
 *   manifest 坏与 usage 坏行、伪造历史条目、async next/Set nodes、next() 期间换技能、多会话多轮；
 * - iter-r4-robust.test.mjs（R4，9 组）：dataDir 只读 ACL、NUL/超长路径、纯空白/CRLF/UTF-16LE、命中之间删文件、
 *   1MB 单行与标题汤、分片内容坏（字节数不变）、givenAt 全脏值、payload 缺 next/agent、并发与 300 轮；
 * - iter-r5-robust.test.mjs（R5，9 条）：记账文件单文件不可写、UTF-8 BOM、目录描述注入、1MB emoji 字符边界、
 *   分片文件被删、turn/start 脏值、pre-step 契约（冻结/next 次数/抛错冒泡）、usage 行完整性、500 轮复用。
 *
 * 本轮 9 条全部换到「前五轮没覆盖的那一侧」，逐条新点：
 * 1) dataDir 侧「被真实占用的文件」（本进程保持 r+ 句柄，Windows 上覆盖重命名必失败）与「悬挂 junction」：
 *    写路径受控报错、现场不被改坏、不残留 .tmp/.lock、读路径与工具入口照常、释放后立即恢复；
 * 2) SKILL.md 形态的「正文指纹等价/不等价」：0 字节 ↔ 只有 frontmatter（正文都是空串）必须判**复用**，
 *    纯空白正文（非空）必须判 body-changed 重给，二进制垃圾可读且目录描述回退；
 * 3) 1MB 正文的**尾节保留**不变量（不能只切前 30000 字）+ 0 字节正文不得出现截断标记/省略标记；
 * 4) `.exp` 分片三种**新坏法**：0 字节截断、被目录占位、UTF-8 BOM 前缀——整库读明确拒绝并点名分片，
 *    定向点查遇 BOM 必须报 BOM（不能返回半份），健康类型/技能命中不崩，修复后复原；
 * 5) 时间戳的 **falsy 但合法**边界：givenAt=0 / session.seq=0 必须能复用（不能被当「缺失」），
 *    三类缺失与 NaN 一律重给，条目与回执永不出现 NaN；
 * 6) 事件 payload 的「可用性二分」：surface={} 是缺失、nodes=[] 是可用（必须发目录）；eventAt 抛错降级一次；
 *    agent.id 空串不得建全局桶；缺 agent/null payload 零副作用且不改写 decision；
 * 7) 跨会话并发 pre-step 互不污染 + A 停在 next() 期间同一会话命中第二技能 + resetSkillSessions 竞态不产生脏桶；
 * 8) 30 轮「压缩遮罩 → 补发」循环：每轮只追加 1 条整份替换目录、lastCatalogSeq 严格单调、注册表体积不随轮次增长；
 *    128 会话上限下被淘汰会话重现必须从零开始、不残留旧条目；
 * 9) dataDir 是 junction（把 .exp 指到真实目录）时：写入不得「报成功却读不回来」（静默不一致）——本轮缺陷项。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》
 * §3.1（注册表纯内存/容量/方向安全）、§3.2（目录消息）、§3.3（补发判定）、§3.4（三态与 ≤400 字回执）、
 * §3.5（重取入口）、§7.1（健壮性：异常与边界）、§8（注册表涨内存风险）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死（不为变绿放宽）。
 * Run: node kernel/tests/iter-r6-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  SKILL_FILENAME,
  bodyHashOf,
  buildReuseReceipt,
  catalogDigestOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  listSkills,
  pathIsLink,
  readSkillBySlug,
  resetSkillSessions,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
  skillsRootOf,
} from '../skills.js'
import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, writeStore } from '../store.js'
import { bucketsPath, readShardRecordsOfTypes } from '../shard-store.js'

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

/** 同步调用：把未捕获异常转成带标签的断言失败。 */
function noThrow(label, fn) {
  try {
    return fn()
  } catch (error) {
    const first = error && error.stack ? error.stack.split('\n')[0] : String(error)
    throw new Error(`${label} 抛了未捕获异常：${first}`)
  }
}

/** 异步调用（pre-step listener）同上。 */
async function mustNotThrow(label, fn) {
  try {
    return await fn()
  } catch (error) {
    const first = error && error.stack ? error.stack.split('\n')[0] : String(error)
    throw new Error(`${label} 抛了未捕获异常：${first}`)
  }
}

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-robust-')), '.exp')

const draftSkill = (over = {}) => ({
  slug: 'r6-alpha',
  name: '第六轮健壮性技能',
  description: '第六轮健壮性用例用技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r6'],
  derivedFrom: ['ex_r6'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n跑第六轮健壮性用例时。\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n',
  ...over,
})

/** 带 3 条二级标题的正文：用于断言锚点与「回执不带正文」。 */
const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第六轮健壮性用例时。',
  '',
  '## 做法',
  '- 先读正文再动手',
  marker,
  '',
  '## 避免',
  '- 别从回执猜步骤',
  '',
  '## 常见例外',
  '- 宿主读不到可见面时每次全文',
  '',
].join('\n')

const toolByName = (tools, name) => tools.find((tool) => tool.name === name)
const hostSession = (seq, nodes) => ({ seq, surface: { nodes: [...nodes] } })
const hostExec = (sessionId, session) => ({ agent: { id: sessionId, session } })

const preStep = (sessionId, session) => {
  const agent = { id: sessionId }
  if (session !== undefined) agent.session = session
  return { agent }
}

/** 假会话：按 seq 存事件；surface.nodes 就是可见面（与 session-catalog.test.mjs 同构）。 */
function fakeSession(numberOfEvents = 0) {
  const bySeq = new Map()
  const session = {
    seq: numberOfEvents,
    surface: { nodes: [] },
    eventAt(index) {
      return bySeq.get(index)
    },
    appendCatalog(seq, message) {
      bySeq.set(seq, { type: 'user/message', seq, data: { source: message.source } })
      session.seq = seq + 1
      if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
    },
    hide(seq) {
      session.surface.nodes = session.surface.nodes.filter((item) => item !== seq)
    },
    bySeq,
  }
  return session
}

const catalogsOf = (out) => (Array.isArray(out && out.messages) ? out.messages : [])
  .filter((message) => message !== null && message !== undefined && message.source !== null && message.source !== undefined && message.source.kind === SESSION_CATALOG_KIND)

/** 种一个两类型、6 条经验的库（分片布局），供分片损坏用例使用。 */
function seedR6Store(dataDir) {
  const types = [
    { id: 'ty_0', name: '代码 / 插件', description: '写代码', system: false },
    { id: 'ty_1', name: 'PPT / 课件', description: '做课件', system: false },
  ]
  const rows = []
  for (let index = 0; index < 6; index += 1) {
    const type = types[index % 2]
    rows.push({
      id: `ex_r6_${index}`,
      taskId: `ex_r6_${index}`,
      kind: 'task',
      intent: `第六轮种子任务 ${index}`,
      action: `种子做法 ${index}`,
      note: `备注 ${index}`,
      ts: new Date(Date.now() - index * 1000).toISOString(),
      lastSeenAt: new Date(Date.now() - index * 1000).toISOString(),
      hits: 1,
      G: 0.8,
      GOutcome: 0.8,
      GSource: 'outcome',
      outcome: 'success',
      typeId: type.id,
      typeName: type.name,
      verdict: 'decided',
    })
  }
  writeStore(dataDir, { version: 1, types, experiences: rows })
}

/** 取某个类型前缀下的第一个分片文件名（manifest 里的 `buckets/ty_0.x.jsonl`）。 */
function bucketFileOf(dataDir, prefix) {
  const root = bucketsPath(dataDir)
  const name = fs.readdirSync(root).filter((item) => item.startsWith(prefix) && item.endsWith('.jsonl'))[0]
  assert.ok(name !== undefined, `应存在 ${prefix}* 分片`)
  return path.join(root, name)
}

/** manifest 里某个类型的条数声明之和（用来核对「健康类型定向读」的期望条数）。 */
function declaredCountOf(manifest, prefix) {
  return manifest.buckets
    .filter((bucket) => String(bucket.file).includes(prefix))
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

/* -------------------------------------------------------------------------- */
/* 1 dataDir 侧：被真实占用的文件 + 悬挂 junction                              */
/* -------------------------------------------------------------------------- */
await check('1 dataDir 侧「被占用文件 / 悬挂 junction」：写报错可控、现场不坏、无残留、读照常、可恢复', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r6-occupy', body: bodyWithAnchors('原正文标记 r6-ORIGINAL') }))
  const skillFile = path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME)
  const beforeBody = noThrow('读被占用前的正文', () => readSkillBySlug(dataDir, made.slug).body)
  assert.ok(beforeBody.includes('r6-ORIGINAL'), '种子正文应带标记')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const recallSession = hostSession(20, [20])
  const recallExec = hostExec('r6-occupy-s', recallSession)
  const firstHit = noThrow('被占用前的首给', () => recall.execute({ skill: made.slug }, recallExec))
  assert.equal(firstHit.mode, 'skill')

  // 真实占用：本进程以 'r+' 打开 SKILL.md 并保持句柄；Windows 下 rename 覆盖被占用的文件必然失败。
  const fd = fs.openSync(skillFile, 'r+')
  let occupiedError = null
  try {
    createSkill(dataDir, draftSkill({ slug: 'r6-occupy', body: bodyWithAnchors('新正文标记 r6-NEW') }))
  } catch (error) {
    occupiedError = error
  }
  try {
    assert.ok(occupiedError instanceof Error, '文件被占用时写路径必须抛受控 Error，不能静默成功')
    assert.ok(
      ['EPERM', 'EBUSY', 'EACCES'].includes(String(occupiedError.code)) || /EPERM|EBUSY|EACCES/.test(String(occupiedError.message)),
      `错误必须可识别（code 或 message），实际 code=${occupiedError.code} message=${occupiedError.message}`,
    )
    assert.ok(String(occupiedError.message).length > 0, '错误必须有可读消息')
    // 现场不得被改坏：原正文逐字保留、无 .tmp 半成品、无锁残留
    assert.equal(noThrow('失败后读正文', () => readSkillBySlug(dataDir, made.slug).body), beforeBody, '写失败不得改坏被占用的 SKILL.md')
    assert.deepEqual(fs.readdirSync(path.join(skillsRootOf(dataDir), made.slug)).filter((name) => name.includes('.tmp')), [], '写失败不得残留 .tmp')
    const lockDir = path.join(dataDir, '.locks')
    assert.deepEqual(fs.existsSync(lockDir) ? fs.readdirSync(lockDir) : [], [], '写失败不得残留技能锁')
    // 读路径与工具入口照常（只读不受占用影响）：换一个没给过的新会话，必须走首给拿到原正文
    assert.equal(listSkills(dataDir).filter((skill) => skill.slug === made.slug).length, 1, '占用期间 listSkills 仍要能列出该技能')
    const freshExec = hostExec('r6-occupy-read-s', hostSession(40, [40]))
    const payload = noThrow('占用期间取正文', () => recall.execute({ skill: made.slug }, freshExec))
    assert.equal(payload.mode, 'skill')
    assert.equal(payload.skill.body, beforeBody, '占用期间工具入口必须给出原正文')
    // 目录钩子只读 SKILL.md，不写盘 → 必须照常发布目录
    const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
    const published = await mustNotThrow('占用期间的 pre-step', () => hook.listener(preStep('r6-occupy-s', fakeSession(10)), () => ({ messages: [{ id: 'keep' }] })))
    assert.equal(published.messages.length, 2, '应追加一条目录消息')
    const catalogs = catalogsOf(published)
    assert.equal(catalogs.length, 1)
    assert.equal(catalogs[0].source.entries[0].name, `engram:${made.slug}`)
  } finally {
    fs.closeSync(fd)
  }
  // 释放句柄后写路径必须立即恢复
  const recovered = noThrow('释放占用后写技能', () => createSkill(dataDir, draftSkill({ slug: 'r6-occupy', body: bodyWithAnchors('新正文标记 r6-NEW') })))
  assert.equal(recovered.action, 'updated', '释放占用后写路径必须恢复为更新')
  assert.ok(noThrow('释放后读正文', () => readSkillBySlug(dataDir, made.slug).body).includes('r6-NEW'))

  // 悬挂 junction 作为 dataDir（目录整体不可用）：读空库、写受控错误、钩子放行不抛
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-dangling-'))
  const dangling = path.join(base, 'dangling-exp')
  fs.symlinkSync(path.join(base, 'never-created'), dangling, 'junction')
  assert.equal(fs.existsSync(dangling), false, '悬挂 junction 的 existsSync 应为 false')
  assert.deepEqual(noThrow('悬挂 junction 上 listSkills', () => listSkills(dangling)), [], '读路径降级为空库，不抛')
  assert.equal(noThrow('悬挂 junction 上 readSkillBySlug', () => readSkillBySlug(dangling, 'x')), null)
  let danglingError = null
  try {
    createSkill(dangling, draftSkill({ slug: 'r6-dangling' }))
  } catch (error) {
    danglingError = error
  }
  assert.ok(danglingError instanceof Error, 'dataDir 不可用时写路径必须抛受控 Error，不能静默成功')
  assert.ok(
    ['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR'].includes(String(danglingError.code)),
    `悬挂 junction 下错误必须可识别，实际 code=${danglingError.code}`,
  )
  // 注册表非空 + dataDir 不可读：钩子不得抛、不得追加目录
  resetSkillSessions()
  skillGiveDecision({ sessionId: 'r6-dangling-s', slug: 'r6-dangling', body: '## 做法\n- x\n', givenAt: 5 })
  const hook2 = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dangling })
  const decision2 = { messages: [{ id: 'keep' }] }
  const out2 = await mustNotThrow('悬挂 junction 的 pre-step', () => hook2.listener(preStep('r6-dangling-s', fakeSession(5)), () => decision2))
  assert.equal(out2, decision2, 'dataDir 不可读时只放行，不改 decision')
  assert.equal(out2.messages.length, 1)
  assert.equal(hook2.isDegraded(), false, 'surface 可读、只是库读不出，不算可见面降级')
})

/* -------------------------------------------------------------------------- */
/* 2 SKILL.md 形态：正文指纹等价 / 不等价                                      */
/* -------------------------------------------------------------------------- */
await check('2 SKILL.md 形态：0 字节 ↔ 只有 frontmatter 正文等价必复用，纯空白必重给，二进制可读', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r6-form', body: bodyWithAnchors('原始正文') }))
  const skillFile = path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME)
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = hostSession(20, [20])
  const exec = hostExec('r6-form-s', session)

  // (1) 0 字节：正文空、name/description 回退到目录名、首给全文
  fs.writeFileSync(skillFile, '', 'utf8')
  const emptySkill = noThrow('读 0 字节 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(emptySkill !== null, '空文件不能让技能消失')
  assert.equal(emptySkill.body, '')
  assert.equal(emptySkill.name, made.slug, '没有 frontmatter 时 name 回退目录名')
  assert.equal(emptySkill.description, '')
  const first = noThrow('0 字节首给', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(first.mode, 'skill')
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  assert.equal(first.skill.body, '')

  // (2) 只有 frontmatter：正文仍是空串 → 正文指纹不变 → name/description 变了也必须复用
  fs.writeFileSync(skillFile, '---\nname: 只有头\ndescription: 只有描述\n---\n', 'utf8')
  const fmSkill = noThrow('读只有 frontmatter 的 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.equal(fmSkill.body, '')
  assert.equal(fmSkill.name, '只有头')
  assert.equal(fmSkill.description, '只有描述')
  assert.equal(bodyHashOf(fmSkill.body), bodyHashOf(emptySkill.body), '两种形态的正文都是空串，正文指纹必须相等')
  session.seq = 22
  session.surface.nodes = [20, 21]
  const second = noThrow('只有 frontmatter 再命中', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(second.mode, 'skill-reuse', 'name/description 变化不参与三态，只有正文参与')
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  assert.deepEqual(catalogsOf(second), [], '复用回执不是目录消息')

  // (3) 纯空白正文：非空字符串 → 正文指纹变 → 必须重给全文
  fs.writeFileSync(skillFile, '   \n\n', 'utf8')
  const whitespace = noThrow('读纯空白正文', () => readSkillBySlug(dataDir, made.slug))
  assert.notEqual(whitespace.body, '', '纯空白正文不是空串')
  assert.notEqual(bodyHashOf(whitespace.body), bodyHashOf(''), '纯空白正文的指纹必须与空正文不同')
  session.seq = 24
  session.surface.nodes = [20, 21, 23]
  const third = noThrow('纯空白正文再命中', () => recall.execute({ skill: made.slug }, exec))
  assert.notEqual(third.mode, 'skill-reuse', '正文变了不得判复用')
  assert.deepEqual(third.give, { state: 'regive', reason: 'body-changed' })

  // (4) 二进制垃圾：可读、非法字节变 U+FFFD、锚点仍是短字符串、目录描述回退且压平单行
  fs.writeFileSync(skillFile, Buffer.from([0x00, 0xff, 0x41, 0x0a, 0x23, 0x23, 0x20, 0x80]))
  const binary = noThrow('读二进制 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(binary !== null, '二进制垃圾不能让技能消失')
  assert.ok(binary.body.includes('\uFFFD'), '非法字节应变成替换字符')
  session.seq = 26
  session.surface.nodes = [20, 21, 23, 25]
  const fourth = noThrow('二进制正文再命中', () => recall.execute({ skill: made.slug }, exec))
  assert.deepEqual(fourth.give, { state: 'regive', reason: 'body-changed' })
  const anchors = noThrow('二进制正文锚点', () => skillAnchorsOf(binary.body))
  assert.ok(anchors.length <= 3, '锚点最多 3 条')
  assert.ok(anchors.every((item) => typeof item === 'string' && !item.includes('\n') && item.length <= 60), '锚点必须是短的字符串')
  const snapshot = noThrow('二进制技能的目录投影', () => catalogSnapshotOf(skillSessionOf('r6-form-s'), dataDir, {}))
  assert.equal(snapshot.entries.length, 1)
  assert.equal(snapshot.entries[0].name, `engram:${made.slug}`)
  assert.equal(snapshot.entries[0].description, made.slug, '描述为空时回退技能名')
  assert.ok(!snapshot.entries[0].description.includes('\n'), '目录描述必须压成单行')
})

/* -------------------------------------------------------------------------- */
/* 3 1MB 正文的尾节保留 + 0 字节正文                                           */
/* -------------------------------------------------------------------------- */
await check('3 正文 1MB 保留尾节且中间省略、锚点/回执有界；0 字节正文不得出现截断标记', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const bigBody = [
    '# 何时用',
    '大正文标记 r6-HEAD',
    '',
    '## 做法',
    '- 先读正文再动手',
    '',
    '## 避免',
    '- 别从回执猜步骤',
    '',
    'A'.repeat(1024 * 1024),
    '',
    '## 收尾清单',
    '- 末尾脚本用法 r6-TAIL',
    '',
  ].join('\n')
  assert.ok(bigBody.length > 1024 * 1024, '样本必须达到 1MB 级')
  const made = createSkill(dataDir, draftSkill({ slug: 'r6-mega', body: bigBody }))
  const stored = noThrow('读 1MB 技能', () => readSkillBySlug(dataDir, made.slug))
  assert.equal(stored.body.length, bigBody.length, '1MB 正文写入/读回必须逐字一致')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = hostSession(20, [20])
  const exec = hostExec('r6-mega-s', session)
  const started = Date.now()
  const first = noThrow('1MB 首给', () => recall.execute({ skill: made.slug }, exec))
  const elapsed = Date.now() - started
  assert.equal(first.mode, 'skill')
  assert.equal(first.skill.bodyTruncated, true)
  assert.equal(first.skill.bodyChars, bigBody.length)
  assert.ok(first.skill.body.length <= 30000 + 400, `截断后正文必须有界，实际 ${first.skill.body.length}`)
  assert.ok(first.skill.body.includes('r6-HEAD'), '头部必须保留')
  assert.ok(first.skill.body.includes('r6-TAIL'), '尾节必须保留（不能只切前 30000 字把尾部脚本用法丢掉）')
  assert.ok(first.skill.body.includes('…（中间省略）…'), '中间必须有省略标记')
  assert.ok(first.skill.body.includes('正文过长已截断'), '截断要给可见提示')
  assert.ok(elapsed < 5000, `1MB 首给耗时有界，实际 ${elapsed}ms`)
  const entry = skillSessionOf('r6-mega-s').skills.get(made.slug)
  assert.equal(entry.chars, bigBody.length)
  assert.equal(entry.bodyHash, bodyHashOf(bigBody))
  assert.match(entry.bodyHash, /^[0-9a-f]{16}$/)
  assert.ok(JSON.stringify(entry).length <= 400, `注册表条目不得存正文，实际 ${JSON.stringify(entry).length}`)
  assert.ok(!JSON.stringify(entry).includes('AAAA'), '注册表条目不得带正文片段')
  assert.deepEqual(entry.anchors, ['## 做法', '## 避免', '## 收尾清单'], '锚点取正文前 3 条二级标题')
  const digest = catalogDigestOf(catalogSnapshotOf(skillSessionOf('r6-mega-s'), dataDir, {}))
  assert.match(digest, /^[0-9a-f]{64}$/)
  session.seq = 22
  session.surface.nodes = [20, 21]
  const second = noThrow('1MB 复用命中', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(second.mode, 'skill-reuse')
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  assert.deepEqual(second.anchors, ['## 做法', '## 避免', '## 收尾清单'])
  assert.ok(!JSON.stringify(second).includes('A'.repeat(100)), '复用回执不得带 1MB 正文片段')
  assert.equal(second.reused.chars, bigBody.length)

  // 0 字节正文：不标截断、不出现省略标记、回执有界
  resetSkillSessions()
  const zeroDir = newDataDir()
  const zeroMade = createSkill(zeroDir, draftSkill({ slug: 'r6-zero' }))
  fs.writeFileSync(path.join(skillsRootOf(zeroDir), zeroMade.slug, SKILL_FILENAME), '', 'utf8')
  const zeroRecall = toolByName(buildTools((definition) => definition, { dataDir: zeroDir }), 'engram_recall')
  const zeroSession = hostSession(30, [30])
  const zeroExec = hostExec('r6-zero-s', zeroSession)
  const zeroFirst = noThrow('0 字节首给', () => zeroRecall.execute({ skill: zeroMade.slug }, zeroExec))
  assert.equal(zeroFirst.mode, 'skill')
  assert.equal(zeroFirst.skill.body, '')
  assert.equal(zeroFirst.skill.bodyTruncated, undefined, '空正文不该标截断')
  assert.equal(zeroFirst.skill.bodyChars, undefined)
  assert.ok(!zeroFirst.skill.body.includes('省略'), '空正文不得出现省略标记')
  zeroSession.seq = 32
  zeroSession.surface.nodes = [30, 31]
  const zeroSecond = noThrow('0 字节复用', () => zeroRecall.execute({ skill: zeroMade.slug }, zeroExec))
  assert.equal(zeroSecond.mode, 'skill-reuse')
  assert.equal(zeroSecond.reused.chars, 0)
  assert.deepEqual(zeroSecond.anchors, [])
  assert.ok(JSON.stringify(zeroSecond).length <= 400)
  assert.ok(!JSON.stringify(zeroSecond).includes('NaN'))
})

/* -------------------------------------------------------------------------- */
/* 4 .exp 分片三种新坏法                                                       */
/* -------------------------------------------------------------------------- */
await check('4 分片 0 字节截断 / 目录占位 / UTF-8 BOM：整库读拒绝并定位、健康类型降级、技能命中不崩、修复复原', () => {
  resetSkillSessions()

  // (a) 0 字节截断：不能当空库，必须说清「声明 count vs 实际 0 行」
  const dirA = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-shard-a-')), '.exp')
  seedR6Store(dirA)
  const madeA = createSkill(dirA, draftSkill({ slug: 'r6-shard-a', body: bodyWithAnchors('坏分片下的正文') }))
  const manifestA = readManifest(dirA)
  assert.ok(manifestA !== null, '种子库应有 manifest')
  const victimA = bucketFileOf(dirA, 'ty_0.')
  const originalA = fs.readFileSync(victimA)
  fs.writeFileSync(victimA, '')
  let errorA = null
  try {
    readStore(dirA)
  } catch (error) {
    errorA = error
  }
  assert.ok(errorA instanceof Error, '0 字节分片必须明确报错，不能静默当空库')
  assert.match(errorA.message, /经验库分片（损坏|读取失败）|经验库分片(损坏|读取失败)/, `错误应是可识别的分片错误，实际：${errorA.message}`)
  assert.ok(errorA.message.includes(path.basename(victimA)), `错误必须定位到具体分片，实际：${errorA.message}`)
  assert.match(errorA.message, /声明 count=\d+/, '必须点名声明条数')
  assert.match(errorA.message, /实际 0 行/, '必须点名实际 0 行（证明不是静默少读）')
  const healthyA = noThrow('0 字节坏分片下健康类型点查', () => readShardRecordsOfTypes(dirA, manifestA, ['ty_1']))
  assert.equal(healthyA.records.length, declaredCountOf(manifestA, 'ty_1'), '未损坏类型必须仍可定向读')
  const recallA = toolByName(buildTools((definition) => definition, { dataDir: dirA }), 'engram_recall')
  const sessionA = hostSession(20, [20])
  const execA = hostExec('r6-shard-a-s', sessionA)
  const hitA = noThrow('坏分片下命中技能', () => recallA.execute({ skill: madeA.slug }, execA))
  assert.equal(hitA.mode, 'skill')
  assert.ok(hitA.skill.body.includes('坏分片下的正文'), '技能正文不依赖经验库分片，坏库必须照给')
  let intentError = null
  try {
    recallA.execute({ intent: '第六轮种子任务 1' }, execA)
  } catch (error) {
    intentError = error
  }
  assert.ok(intentError instanceof Error, '普通召回在分片损坏时必须抛受控 Error（不能静默给不完整快照）')
  assert.match(intentError.message, /经验库分片(损坏|读取失败)/)
  assert.ok(readUsage(dirA, 20).some((row) => row.ok === false), '失败召回必须留痕，否则使用率被高估')
  assert.equal(fs.statSync(victimA).size, 0, '失败读路径不得改写被截断的分片')
  assert.deepEqual(
    fs.readdirSync(dirA).filter((name) => name.endsWith('.lock') || name.includes('.tmp') || name.endsWith('.lock.d')),
    [],
    '失败后不得残留锁/临时文件',
  )
  fs.writeFileSync(victimA, originalA)
  assert.equal(noThrow('修复截断分片后再读', () => readStore(dirA)).experiences.length, 6, '修复后必须恢复原条数')

  // (b) 分片被目录占位：同样拒绝，且不得动那个占位目录
  const dirB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-shard-b-')), '.exp')
  seedR6Store(dirB)
  const madeB = createSkill(dirB, draftSkill({ slug: 'r6-shard-b', body: bodyWithAnchors('目录占位下的正文') }))
  const manifestB = readManifest(dirB)
  const victimB = bucketFileOf(dirB, 'ty_0.')
  fs.rmSync(victimB)
  fs.mkdirSync(victimB)
  let errorB = null
  try {
    readStore(dirB)
  } catch (error) {
    errorB = error
  }
  assert.ok(errorB instanceof Error, '分片被目录占位时必须明确报错，不能当空库')
  assert.match(errorB.message, /经验库分片(损坏|读取失败)/)
  assert.ok(errorB.message.includes(path.basename(victimB)), '错误必须定位到具体分片')
  assert.equal(fs.statSync(victimB).isDirectory(), true, '失败读路径不得删掉/改写这个占位目录')
  assert.equal(noThrow('目录占位下健康类型点查', () => readShardRecordsOfTypes(dirB, manifestB, ['ty_1'])).records.length, declaredCountOf(manifestB, 'ty_1'))
  const hitB = noThrow('目录占位下命中技能', () => toolByName(buildTools((definition) => definition, { dataDir: dirB }), 'engram_recall').execute({ skill: madeB.slug }, hostExec('r6-shard-b-s', hostSession(20, [20]))))
  assert.equal(hitB.mode, 'skill')

  // (c) UTF-8 BOM 前缀：整库读拒绝；定向点查必须报 BOM，绝不能返回半份
  const dirC = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-shard-c-')), '.exp')
  seedR6Store(dirC)
  const madeC = createSkill(dirC, draftSkill({ slug: 'r6-shard-c', body: bodyWithAnchors('BOM 分片下的正文') }))
  const manifestC = readManifest(dirC)
  const victimC = bucketFileOf(dirC, 'ty_0.')
  const originalC = fs.readFileSync(victimC)
  fs.writeFileSync(victimC, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), originalC]))
  let errorC = null
  try {
    readStore(dirC)
  } catch (error) {
    errorC = error
  }
  assert.ok(errorC instanceof Error, '带 BOM 的分片必须明确报错，不能静默容忍')
  assert.match(errorC.message, /经验库分片(损坏|读取失败)/)
  assert.ok(errorC.message.includes(path.basename(victimC)), '错误必须定位到具体分片')
  let bomError = null
  try {
    readShardRecordsOfTypes(dirC, manifestC, ['ty_0'])
  } catch (error) {
    bomError = error
  }
  assert.ok(bomError instanceof Error, '定向点查遇 BOM 分片不得返回半份数据')
  assert.match(bomError.message, /BOM/, `定向点查必须明确报 BOM，实际：${bomError.message}`)
  const healthyC = noThrow('BOM 坏分片下健康类型点查', () => readShardRecordsOfTypes(dirC, manifestC, ['ty_1']))
  assert.equal(healthyC.records.length, declaredCountOf(manifestC, 'ty_1'))
  const hitC = noThrow('BOM 坏分片下命中技能', () => toolByName(buildTools((definition) => definition, { dataDir: dirC }), 'engram_recall').execute({ skill: madeC.slug }, hostExec('r6-shard-c-s', hostSession(20, [20]))))
  assert.equal(hitC.mode, 'skill')
  assert.equal(fs.readFileSync(victimC).length, originalC.length + 3, '失败读路径不得裁剪带 BOM 的分片')
})

/* -------------------------------------------------------------------------- */
/* 5 时间戳的 falsy 合法边界与缺失                                             */
/* -------------------------------------------------------------------------- */
await check('5 时间戳：givenAt=0 / session.seq=0 必须能复用；三类缺失与 NaN 一律重给且条目无 NaN', () => {
  resetSkillSessions()
  const body = bodyWithAnchors('时间戳 falsy 边界')
  const hash = bodyHashOf(body)

  // (1) givenAt=0 是合法安全整数：visible 含 0 → 必须复用（不能被 falsy 判断当「缺失」）
  const firstZero = noThrow('givenAt=0 首给', () => skillGiveDecision({ sessionId: 'r6-ts-zero', slug: 'r6-ts', body, givenAt: 0 }))
  assert.equal(firstZero.state, 'first')
  assert.equal(firstZero.entry.givenAt, 0, 'givenAt=0 必须原样记进条目')
  assert.equal(Number.isSafeInteger(firstZero.entry.givenAt), true)
  assert.equal(firstZero.entry.bodyHash, hash)
  const reuseZero = noThrow('givenAt=0 再命中', () => skillGiveDecision({ sessionId: 'r6-ts-zero', slug: 'r6-ts', body, visible: new Set([0]) }))
  assert.equal(reuseZero.state, 'reuse', '0 在可见面里就是「还在上文」，必须复用')
  assert.equal(reuseZero.reason, 'visible')
  assert.equal(reuseZero.entry.givenAt, 0)
  // visible 不含 0 → 只能重给（0 不能因为 falsy 就被当成「可见面不可判定」）
  const shadowedZero = noThrow('givenAt=0 但不可见', () => skillGiveDecision({ sessionId: 'r6-ts-zero', slug: 'r6-ts', body, visible: new Set([1, 2]) }))
  assert.equal(shadowedZero.state, 'regive')
  assert.equal(shadowedZero.reason, 'shadowed')

  // (2) session.seq=0 同样是合法时间戳
  const seqZero = noThrow('session.seq=0', () => skillGiveDecision({ sessionId: 'r6-ts-seq0', slug: 'r6-ts', body, session: { seq: 0 } }))
  assert.equal(seqZero.state, 'first')
  assert.equal(seqZero.entry.givenAt, 0, 'session.seq=0 必须作为 givenAt 记录')
  assert.equal(skillGiveDecision({ sessionId: 'r6-ts-seq0', slug: 'r6-ts', body, visible: new Set([0]) }).state, 'reuse')

  // (3) 三类缺失：无 session/无 givenAt → null；给 session 但 givenAt=undefined → 退回 seq
  const missing = noThrow('无任何时间戳', () => skillGiveDecision({ sessionId: 'r6-ts-none', slug: 'r6-ts', body }))
  assert.equal(missing.entry.givenAt, null, '没有任何时间戳时只能记 null，不能编一个 seq')
  assert.equal(Number.isNaN(missing.entry.givenAt), false)
  const missingAgain = noThrow('无时间戳再命中', () => skillGiveDecision({ sessionId: 'r6-ts-none', slug: 'r6-ts', body, visible: new Set([0, null, NaN, undefined]) }))
  assert.equal(missingAgain.state, 'regive', 'givenAt 缺失无法证明可见 → 只能重给全文')
  assert.equal(missingAgain.reason, 'shadowed')
  assert.equal(missingAgain.entry.givenAt, null)
  const fromSeq = noThrow('givenAt=undefined 但有 session', () => skillGiveDecision({ sessionId: 'r6-ts-fromseq', slug: 'r6-ts', body, session: { seq: 7 }, givenAt: undefined }))
  assert.equal(fromSeq.entry.givenAt, 7, 'givenAt 缺失但有 session.seq 时必须退回它')

  // (4) 任何入口都不许把 NaN 写进条目；字段类型固定
  for (const [label, entry] of [['givenAt=0', firstZero.entry], ['缺失', missing.entry], ['退回 seq', fromSeq.entry]]) {
    assert.ok(!JSON.stringify(entry).includes('NaN'), `${label} 的条目不得出现 NaN`)
    assert.equal(Number.isSafeInteger(entry.turn) && entry.turn > 0, true, `${label} 的 turn 必须是 ≥1 的安全整数`)
    assert.equal(Number.isSafeInteger(entry.chars) && entry.chars === body.length, true, `${label} 的 chars 必须是正文长度`)
    assert.equal(Number.isSafeInteger(entry.giveCount) && entry.giveCount >= 1, true, `${label} 的 giveCount 必须是 ≥1 的整数`)
    assert.ok(entry.lastReuseAt === null || !Number.isNaN(Date.parse(entry.lastReuseAt)), `${label} 的 lastReuseAt 必须是 null 或合法时间`)
    assert.ok(Number.isSafeInteger(entry.givenAt) || entry.givenAt === null, `${label} 的 givenAt 必须是安全整数或 null`)
  }

  // (5) 0 时间戳条目的复用回执仍有界、带重取指引、不含 NaN
  const receipt = noThrow('givenAt=0 条目的回执', () => buildReuseReceipt({ slug: 'r6-ts', entry: reuseZero.entry, skillFile: '' }))
  assert.ok(JSON.stringify(receipt).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(receipt).length}`)
  assert.ok(!JSON.stringify(receipt).includes('NaN'))
  assert.ok(receipt.note.includes('load:true'), '回执必须保留重取指引')
  assert.equal(receipt.reused.chars, body.length)
  assert.equal(Number.isSafeInteger(receipt.reused.turn), true)
})

/* -------------------------------------------------------------------------- */
/* 6 事件 payload 的可用性二分与零副作用                                       */
/* -------------------------------------------------------------------------- */
await check('6 payload：surface={} 是缺失、nodes=[] 是可用；eventAt 抛错降级一次；空 id 不建桶；缺字段零副作用', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r6-hook' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  skillGiveDecision({ sessionId: 'r6-hook-s', session: { seq: 5 }, slug: made.slug, body, visible: new Set([]) })
  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })
  const keep = { messages: [{ id: 'keep' }] }
  const messagesRef = keep.messages
  const unavailableAudits = () => audits.filter((line) => line.includes('surface unavailable')).length

  // (1) surface = {}（没有 nodes）→ 不可用 → 降级、只记一次审计、原样放行
  const noNodesOut = await mustNotThrow('surface 为 {}', () => hook.listener({ agent: { id: 'r6-hook-s', session: { seq: 10, surface: {}, eventAt: () => undefined } } }, () => keep))
  assert.equal(noNodesOut, keep, 'surface 不可用时只放行，不改 decision')
  assert.equal(hook.isDegraded(), true, 'surface 缺失必须标记降级')
  assert.equal(unavailableAudits(), 1, '降级审计只记一次')

  // (2) surface.nodes = []（空数组）是「可用」不是「缺失」→ 必须发首发目录
  const emptyNodesSession = { seq: 10, surface: { nodes: [] }, eventAt: () => undefined }
  const published = await mustNotThrow('nodes 为空数组', () => hook.listener({ agent: { id: 'r6-hook-s', session: emptyNodesSession } }, () => ({ messages: [] })))
  const publishedCatalogs = catalogsOf(published)
  assert.equal(publishedCatalogs.length, 1, '空可见面仍可用：必须发布目录')
  assert.equal(publishedCatalogs[0].source.update, undefined, '本会话尚未发布过 → 首发文案')
  assert.equal(publishedCatalogs[0].source.entries[0].name, `engram:${made.slug}`)

  // (3) eventAt 抛错 → 不可用 → 不抛、不追加目录、不再记第二条审计
  const throwingSession = { seq: 10, surface: { nodes: [] }, eventAt: () => { throw new Error('r6 eventAt boom') } }
  const eventAtOut = await mustNotThrow('eventAt 抛错', () => hook.listener({ agent: { id: 'r6-hook-s', session: throwingSession } }, () => ({ messages: [] })))
  assert.equal((eventAtOut.messages || []).length, 0, 'eventAt 抛错时不得追加目录')
  assert.equal(unavailableAudits(), 1, '降级审计仍只记一次')

  // (4) agent.id 为空串：不建全局桶、原样放行
  const sizeBefore = skillSessionRegistry.size
  const emptyIdOut = await mustNotThrow('agent.id 空串', () => hook.listener({ agent: { id: '', session: emptyNodesSession } }, () => ({ messages: [] })))
  assert.equal(skillSessionRegistry.has(''), false, '空 sessionId 不得建全局桶')
  assert.equal(skillSessionRegistry.size, sizeBefore, '空 id 不得新增注册表桶')
  assert.equal((emptyIdOut.messages || []).length, 0)

  // (5) payload 为 null / 缺 agent：放行、零副作用（注册表条目数不变）
  const signature = () => JSON.stringify([...skillSessionRegistry.entries()].map(([key, state]) => [key, state.skills.size]).sort())
  const beforeSignature = signature()
  const nullOut = await mustNotThrow('payload 为 null', () => hook.listener(null, () => ({ messages: [] })))
  assert.equal((nullOut.messages || []).length, 0)
  const noAgentOut = await mustNotThrow('缺 agent', () => hook.listener({}, () => ({ messages: [] })))
  assert.equal((noAgentOut.messages || []).length, 0)
  assert.equal(signature(), beforeSignature, '缺字段调用不得改动注册表')

  // (6) 放行的 decision 必须原样（引用与内容都不被改写）
  assert.equal(keep.messages, messagesRef, 'decision.messages 不得被替换')
  assert.equal(keep.messages.length, 1)
  assert.equal(keep.messages[0].id, 'keep')
})

/* -------------------------------------------------------------------------- */
/* 7 并发写：跨会话、next() 未决、reset 竞态                                    */
/* -------------------------------------------------------------------------- */
await check('7 并发写：跨会话并行 pre-step 互不污染、未决期间命中第二技能、reset 竞态不产生脏桶', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skillA = createSkill(dataDir, draftSkill({ slug: 'r6-par-a', body: bodyWithAnchors('A 正文') }))
  const skillB = createSkill(dataDir, draftSkill({ slug: 'r6-par-b', body: bodyWithAnchors('B 正文') }))
  const bodyOf = (slug) => readSkillBySlug(dataDir, slug).body
  const sessionA = fakeSession(10)
  const sessionB = fakeSession(10)
  skillGiveDecision({ sessionId: 'r6-par-a-s', session: sessionA, slug: skillA.slug, body: bodyOf(skillA.slug), visible: new Set([]) })
  skillGiveDecision({ sessionId: 'r6-par-b-s', session: sessionB, slug: skillB.slug, body: bodyOf(skillB.slug), visible: new Set([]) })
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })

  // A 停在 next() 里，B 先算完；A 悬挂期间同一会话再命中第二个技能
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const pendingA = hook.listener(preStep('r6-par-a-s', sessionA), () => gate)
  const outB = await mustNotThrow('B 的 pre-step', () => hook.listener(preStep('r6-par-b-s', sessionB), () => ({ messages: [] })))
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const secondHit = noThrow('A 未决期间命中第二技能', () => recall.execute({ skill: skillB.slug }, { agent: { id: 'r6-par-a-s', session: sessionA } }))
  assert.equal(secondHit.give.state, 'first')
  assert.equal(skillSessionOf('r6-par-a-s').skills.size, 2, 'A 的桶此时应有 2 条（各技能一份，不重复）')
  release({ messages: [] })
  const outA = await mustNotThrow('A 的 pre-step', () => pendingA)

  const catalogsA = catalogsOf(outA)
  const catalogsB = catalogsOf(outB)
  assert.equal(catalogsA.length, 1, 'A 单次 pre-step 最多追加一条目录')
  assert.equal(catalogsB.length, 1, 'B 单次 pre-step 最多追加一条目录')
  assert.deepEqual(catalogsA[0].source.entries.map((entry) => entry.name).sort(), [`engram:${skillA.slug}`, `engram:${skillB.slug}`].sort(), 'A 的目录必须反映放行瞬间 A 的桶')
  assert.deepEqual(catalogsB[0].source.entries.map((entry) => entry.name), [`engram:${skillB.slug}`], 'B 的目录不得被 A 的技能污染')
  assert.notEqual(catalogsA[0].id, catalogsB[0].id, '两个会话的目录消息 id 必须不同')
  assert.equal(new Set(catalogsA[0].source.entries.map((entry) => entry.name)).size, catalogsA[0].source.entries.length, '目录条目不得重复')

  // 注册表：两个桶各自完整、字段固定、无脏值
  assert.equal(skillSessionRegistry.size, 2)
  const entryA = skillSessionOf('r6-par-a-s').skills.get(skillA.slug)
  assert.equal(entryA.giveCount, 1, '同一技能只首给一次，giveCount 不叠')
  assert.equal(entryA.reuses, 0)
  assert.deepEqual(
    Object.keys(entryA).sort(),
    ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn'],
    '注册表条目字段固定，不得出现并发写入的临时字段',
  )
  assert.ok(!JSON.stringify([...skillSessionRegistry.entries()].map(([key, state]) => [key, [...state.skills.keys()]])).includes('NaN'))
  assert.equal(skillSessionOf('r6-par-b-s').skills.size, 1)

  // reset 竞态：A 再次停在 next() 期间清空注册表，放行后不得发目录、不得残留旧条目
  let release2
  const gate2 = new Promise((resolve) => { release2 = resolve })
  const pendingC = hook.listener(preStep('r6-par-a-s', sessionA), () => gate2)
  resetSkillSessions()
  assert.equal(skillSessionRegistry.size, 0)
  release2({ messages: [] })
  const outC = await mustNotThrow('reset 期间放行', () => pendingC)
  assert.equal(catalogsOf(outC).length, 0, '注册表被清空后不得再发目录')
  assert.equal((outC.messages || []).length, 0)
  assert.equal(skillSessionRegistry.size, 1, '只重建被调用的那一个会话桶')
  assert.equal(skillSessionOf('r6-par-a-s').skills.size, 0, '重建的桶必须为空，不得残留旧条目')
})

/* -------------------------------------------------------------------------- */
/* 8 30 轮「遮罩 → 补发」与淘汰会话重现                                        */
/* -------------------------------------------------------------------------- */
await check('8 30 轮遮罩补发：每轮只 1 条整份替换、lastCatalogSeq 单调、注册表体积不涨；淘汰会话重现从零开始', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r6-mask', body: bodyWithAnchors('遮罩循环正文') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const session = fakeSession(10)
  skillGiveDecision({ sessionId: 'r6-mask-s', session, slug: made.slug, body, visible: new Set([]) })
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const stateSize = () => JSON.stringify([...skillSessionOf('r6-mask-s').skills.entries()]).length
  const digestOf = () => catalogDigestOf(catalogSnapshotOf(skillSessionOf('r6-mask-s'), dataDir, {}))
  const digest0 = digestOf()
  const publishedSeqs = []
  const sizes = []
  for (let round = 1; round <= 30; round += 1) {
    const out = await mustNotThrow(`第 ${round} 轮 pre-step`, () => hook.listener(preStep('r6-mask-s', session), () => ({ messages: [] })))
    const messages = Array.isArray(out.messages) ? out.messages : []
    assert.equal(messages.length, 1, `第 ${round} 轮只允许追加 1 条消息（整份替换，不能叠加）`)
    const catalogs = catalogsOf(out)
    assert.equal(catalogs.length, 1)
    const catalog = catalogs[0]
    assert.equal(catalog.source.entries.length, 1, `第 ${round} 轮条目不得重复/膨胀`)
    assert.equal(catalog.source.entries[0].name, `engram:${made.slug}`)
    assert.equal(catalog.source.update, round === 1 ? undefined : true, `第 ${round} 轮 update 标记（被遮罩后必须是整份替换）`)
    session.appendCatalog(session.seq, catalog)
    assert.equal(digestOf(), digest0, `第 ${round} 轮目录指纹不得变化`)
    // 模拟压缩：把刚发布的目录遮掉
    session.hide(session.seq - 1)
    publishedSeqs.push(skillSessionOf('r6-mask-s').lastCatalogSeq)
    if (round === 1 || round === 10 || round === 30) {
      sizes.push(stateSize())
      assert.equal(skillSessionOf('r6-mask-s').skills.size, 1, '同一技能 30 轮只留 1 条')
      assert.ok(JSON.stringify(skillSessionOf('r6-mask-s').skills.get(made.slug)).length <= 400)
    }
  }
  for (let index = 1; index < publishedSeqs.length; index += 1) {
    assert.ok(publishedSeqs[index] > publishedSeqs[index - 1], `lastCatalogSeq 必须严格递增（第 ${index + 1} 轮 ${publishedSeqs[index]} ≤ ${publishedSeqs[index - 1]}）`)
  }
  assert.equal(new Set(publishedSeqs).size, 30, '30 轮各自发布到不同的日志 seq')
  assert.ok(sizes[2] - sizes[0] <= 16, `注册表体积不得随轮次线性增长（${sizes[0]} → ${sizes[2]}）`)
  assert.equal(skillSessionRegistry.size, 1, '同一会话只留一个注册表桶')

  // 淘汰后重现：130 会话只留 128，被淘汰的会话重新命中时必须从零开始
  resetSkillSessions()
  for (let index = 0; index < 130; index += 1) {
    skillGiveDecision({ sessionId: `r6-evict-${index}`, slug: 'r6-evict-skill', body, givenAt: 1 })
  }
  assert.equal(skillSessionRegistry.size, 128, '会话桶总量必须封顶 128')
  assert.equal(skillSessionRegistry.has('r6-evict-0'), false, '最早创建的会话必须被淘汰')
  assert.equal(skillSessionRegistry.has('r6-evict-129'), true, '最近的会话必须保留')
  const revived = noThrow('淘汰会话重现', () => skillGiveDecision({ sessionId: 'r6-evict-0', slug: 'r6-evict-skill', body, givenAt: 2 }))
  assert.equal(revived.state, 'first', '被淘汰后重现必须从零开始，不能续用旧条目')
  assert.equal(revived.entry.giveCount, 1, '重现条目不得继承旧的 giveCount')
  assert.equal(skillSessionOf('r6-evict-0').skills.size, 1, '重建的桶不得残留旧技能')
  assert.equal(skillSessionRegistry.size, 128, '总量继续封顶 128')
})

/* -------------------------------------------------------------------------- */
/* 9 dataDir 是 junction：写入不得「报成功却读不回来」（缺陷项）               */
/* -------------------------------------------------------------------------- */
await check('9 dataDir 是 junction（.exp 指向真实目录）：写入要么明确拒绝，要么必须读得回来', () => {
  resetSkillSessions()
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r6-junction-'))
  const real = path.join(base, 'real-data')
  const link = path.join(base, 'linked-exp')
  fs.mkdirSync(real, { recursive: true })
  // Windows junction：不需要管理员权限，等价于「把 .exp 指到另一块盘/同步目录」的常见配置
  fs.symlinkSync(real, link, 'junction')
  assert.equal(pathIsLink(link), true, 'junction 必须被识别为链接')
  const draft = draftSkill({ slug: 'r6-link' })
  let created = null
  let createError = null
  try {
    created = createSkill(link, draft)
  } catch (error) {
    createError = error
  }
  if (createError !== null) {
    // 允许明确拒绝，但必须是受控错误且不留半成品
    assert.ok(
      ['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'EEXIST'].includes(String(createError.code)) || /链接|junction|symlink/.test(String(createError.message)),
      `明确拒绝时错误必须可识别，实际 code=${createError.code} message=${createError.message}`,
    )
    assert.equal(fs.existsSync(path.join(link, 'skills', draft.slug, SKILL_FILENAME)), false, '明确拒绝时不得留下半成品')
    return
  }
  // 报了成功就必须真的可读、可列：不允许写进一个自己读不回来的位置
  const readBack = noThrow('junction 下读回刚创建的技能', () => readSkillBySlug(link, draft.slug))
  assert.ok(
    readBack !== null,
    `createSkill 返回 ${created && created.action}，但 readSkillBySlug 读不到该技能（写入报成功却静默不可见）`,
  )
  const listed = noThrow('junction 下列出技能', () => listSkills(link))
  assert.deepEqual(listed.map((skill) => skill.slug), [draft.slug], 'listSkills 必须能列出刚写进去的技能')
  // 二次写入也不得出现「第一次成功、第二次抛『技能目录不能是链接』」这种自相矛盾
  const second = noThrow('junction 下二次写入', () => createSkill(link, draftSkill({ slug: 'r6-link', body: bodyWithAnchors('改一版正文') })))
  assert.equal(second.action, 'updated', '同一位置二次写入必须按更新处理')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
