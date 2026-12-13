/**
 * 迭代 R2 · 健壮性（第二轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录与补发）。
 *
 * 本轮只覆盖既有 iter-robust.test.mjs 12 条之外的新角度：
 * 1) dataDir 被普通文件占用 / 技能锁被占用（含 `.locks` 被文件占用）：写路径抛受控 Error，读路径降级不崩；
 * 2) SKILL.md 为 0 字节 / 只有 frontmatter / 二进制垃圾：读路径与三态均不崩；
 * 3) 正文 1MB 级超长与 0 字节正文：截断、复用回执、目录指纹、注册表条目全部有界；
 * 4) `.exp` 分片 JSON 损坏（部分分片不可读）：整库读明确报错、健康类型定向读可降级、技能路径不崩；
 * 5) 时间戳缺失 / givenAt 为 NaN：三态判定绝不误判复用（非法 givenAt 退回 session.seq，缺失则宁可重给）；
 * 6) 事件 payload 缺 agent / session、pre-step 的 next 返回 undefined / null：hook 只放行不抛；
 * 7) 同一 sessionId 两次并行 pre-step：注册表不产生脏条目，目录落盘后不重复发布；
 * 8) 每轮结束后注册表条目数与内存不随轮次线性增长（usage 日志按轮次增长属磁盘追加）。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》§3.4（三态/≤400 字回执）、
 * §3.2（目录消息）、§3.5（重取入口）、§7.1（健壮性：异常与边界）、§8（注册表涨内存风险）。
 *
 * Run: node kernel/tests/iter-r2-robust.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  applySkillOutcome,
  bodyHashOf,
  buildReuseReceipt,
  catalogDigestOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  listSkills,
  readSkillBySlug,
  resetSkillSessions,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-robust-')), '.exp')

const draftSkill = (over = {}) => ({
  slug: 'r2-alpha',
  name: '第二轮健壮性技能',
  description: '第二轮健壮性用例用技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r2'],
  derivedFrom: ['ex_r2'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n跑第二轮健壮性用例时。\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n',
  ...over,
})

/** 带二级标题的正文：用于断言锚点与「回执不带正文」。 */
const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第二轮健壮性用例时。',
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

/* -------------------------------------------------------------------------- */
/* 1 dataDir 被文件占用 / 技能锁被占用                                         */
/* -------------------------------------------------------------------------- */
await check('1 dataDir 被普通文件占用 / 技能锁被占用：写路径报错可控，读路径降级不崩', async () => {
  resetSkillSessions()
  // 1a dataDir 本身是普通文件（占用文件）
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-file-'))
  const fileDir = path.join(base, 'as-file')
  fs.writeFileSync(fileDir, 'occupied', 'utf8')
  assert.deepEqual(noThrow('listSkills(dataDir 是文件)', () => listSkills(fileDir)), [], '读路径降级为空库，不抛')
  assert.equal(noThrow('readSkillBySlug(dataDir 是文件)', () => readSkillBySlug(fileDir, 'x')), null)
  let fileThrown = null
  try {
    createSkill(fileDir, draftSkill({ slug: 'r2-bad' }))
  } catch (error) {
    fileThrown = error
  }
  assert.ok(fileThrown instanceof Error, 'dataDir 是文件时 createSkill 必须抛受控 Error')
  assert.ok(
    ['ENOTDIR', 'EEXIST', 'EACCES', 'EPERM', 'EROFS'].includes(String(fileThrown.code)),
    `错误码应可识别，实际 ${fileThrown.code}`,
  )
  assert.ok(typeof fileThrown.message === 'string' && fileThrown.message.length > 0)
  assert.equal(fs.readFileSync(fileDir, 'utf8'), 'occupied', '失败不得改坏这个被占用的文件')
  const fileRecall = toolByName(buildTools((definition) => definition, { dataDir: fileDir }), 'engram_recall')
  let fileRecallOut = null
  let fileRecallThrown = null
  try {
    fileRecallOut = fileRecall.execute({ skill: 'x' }, hostExec('r2-file-s', hostSession(5, [5])))
  } catch (error) {
    fileRecallThrown = error
  }
  // 工具入口是写路径（要先取 store 锁）：dataDir 不可用时必须抛受控 Error，绝不能静默返回假成功。
  assert.equal(fileRecallOut, null, 'dataDir 是文件时不得返回任何“成功”结果')
  assert.ok(fileRecallThrown instanceof Error, 'dataDir 是文件时技能路径必须抛受控 Error')
  assert.ok(
    ['EEXIST', 'ENOTDIR', 'EACCES', 'EPERM', 'EROFS'].includes(String(fileRecallThrown.code))
      || /EEXIST|ENOTDIR|EACCES|EPERM|EROFS/.test(String(fileRecallThrown.message)),
    `错误应可识别（code 或 message），实际 code=${fileRecallThrown.code} message=${fileRecallThrown.message}`,
  )
  assert.ok(String(fileRecallThrown.message).length > 0, '错误必须有可读消息')
  // 注册表有命中记录，但 dataDir 不可读：pre-step 不得追加目录、不得抛
  skillGiveDecision({ sessionId: 'r2-file-cat', slug: 'x', body: '## 做法\nx' })
  const fileHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => fileDir })
  const fileDecision = { messages: [{ id: 'keep' }] }
  const fileOut = await mustNotThrow('dataDir 是文件的 pre-step', () => fileHook.listener(preStep('r2-file-cat', fakeSession(10)), () => fileDecision))
  assert.equal(fileOut, fileDecision)
  assert.equal(fileOut.messages.length, 1, 'dataDir 不可读时不得追加目录消息')
  assert.equal(fileHook.isDegraded(), false, 'surface 可读、库为空不算降级')

  // 1b 技能锁被另一个进程占着（.locks/<slug>.lock 新鲜）
  const lockDataDir = newDataDir()
  const made = createSkill(lockDataDir, draftSkill({ slug: 'r2-lock' }))
  assert.equal(made.action, 'created')
  fs.mkdirSync(path.join(lockDataDir, '.locks'), { recursive: true })
  const lockFile = path.join(lockDataDir, '.locks', 'r2-lock.lock')
  fs.writeFileSync(lockFile, `${process.pid} ${Date.now()}`, 'utf8')
  let busyThrown = null
  try {
    createSkill(lockDataDir, draftSkill({ slug: 'r2-lock', name: '改个名' }))
  } catch (error) {
    busyThrown = error
  }
  assert.ok(busyThrown instanceof Error, '锁被占用时 createSkill 必须抛受控 Error')
  assert.match(busyThrown.message, /正在被另一个进程写入/, '错误要说清是并发写入')
  assert.equal(fs.existsSync(lockFile), true, 'busy 时不得删掉别人的锁')
  const stillReadable = noThrow('锁占用时读技能', () => readSkillBySlug(lockDataDir, 'r2-lock'))
  assert.equal(stillReadable.slug, 'r2-lock')
  const busyOutcome = noThrow('锁占用时用后反馈', () => applySkillOutcome(lockDataDir, 'r2-lock', 'success', { timeoutMs: 30 }))
  assert.deepEqual(busyOutcome, { action: 'busy', slug: 'r2-lock' }, '用后反馈遇到锁应返回 busy，不抛')
  fs.rmSync(lockFile)
  const recovered = noThrow('释放锁后再写', () => createSkill(lockDataDir, draftSkill({ slug: 'r2-lock', name: '恢复之后' })))
  assert.equal(recovered.action, 'updated', '锁释放后写路径必须恢复')
  assert.equal(fs.existsSync(lockFile), false, '正常写完不得留锁')

  // 1c `.locks` 本身被普通文件占用
  fs.rmdirSync(path.join(lockDataDir, '.locks'))
  fs.writeFileSync(path.join(lockDataDir, '.locks'), 'i-am-a-file', 'utf8')
  let locksFileThrown = null
  try {
    createSkill(lockDataDir, draftSkill({ slug: 'r2-lock2' }))
  } catch (error) {
    locksFileThrown = error
  }
  assert.ok(locksFileThrown instanceof Error, '`.locks` 被文件占用时必须抛受控 Error')
  assert.ok(
    ['EEXIST', 'ENOTDIR', 'EACCES', 'EPERM'].includes(String(locksFileThrown.code)),
    `错误码应可识别，实际 ${locksFileThrown.code}`,
  )
  fs.rmSync(path.join(lockDataDir, '.locks'))
})

/* -------------------------------------------------------------------------- */
/* 2 SKILL.md 空文件 / 只有 frontmatter / 二进制垃圾                           */
/* -------------------------------------------------------------------------- */
await check('2 SKILL.md 0 字节 / 只有 frontmatter / 二进制垃圾：读路径与三态均不崩', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r2-empty', body: bodyWithAnchors('原始正文') }))
  const skillFile = path.join(dataDir, 'skills', made.slug, 'SKILL.md')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')

  // 2a 0 字节 SKILL.md
  fs.writeFileSync(skillFile, '', 'utf8')
  const emptySkill = noThrow('读 0 字节 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(emptySkill !== null, '空文件不能让技能消失')
  assert.equal(emptySkill.body, '')
  assert.equal(emptySkill.name, made.slug, 'frontmatter 没了 name 应回退目录名')
  assert.equal(emptySkill.description, '')
  const emptySession = hostSession(20, [20])
  const emptyExec = hostExec('r2-empty-s', emptySession)
  const emptyFirst = noThrow('0 字节首给', () => recall.execute({ skill: made.slug }, emptyExec))
  assert.equal(emptyFirst.mode, 'skill')
  assert.equal(emptyFirst.skill.body, '')
  assert.deepEqual(emptyFirst.give, { state: 'first', reason: 'first' })
  emptySession.seq = 22
  emptySession.surface.nodes = [20, 21]
  const emptySecond = noThrow('0 字节复用', () => recall.execute({ skill: made.slug }, emptyExec))
  assert.equal(emptySecond.mode, 'skill-reuse')
  assert.ok(JSON.stringify(emptySecond).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(emptySecond).length}`)
  assert.deepEqual(emptySecond.anchors, [], '空正文没有锚点')
  assert.ok(!JSON.stringify(emptySecond).includes('NaN'))

  // 2b 只有 frontmatter
  resetSkillSessions()
  fs.writeFileSync(skillFile, '---\nname: 只有头\ndescription: 只有描述\n---\n', 'utf8')
  const fmSkill = noThrow('读只有 frontmatter 的 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(fmSkill !== null)
  assert.equal(fmSkill.body, '', '只有 frontmatter 时正文为空')
  assert.equal(fmSkill.name, '只有头')
  assert.equal(fmSkill.description, '只有描述')
  const fmFirst = noThrow('只有 frontmatter 首给', () => recall.execute({ skill: made.slug }, hostExec('r2-fm-s', hostSession(30, [30]))))
  assert.equal(fmFirst.mode, 'skill')
  assert.equal(fmFirst.skill.body, '')

  // 2c 二进制垃圾（非法 UTF-8）
  resetSkillSessions()
  const binary = Buffer.from([0x00, 0xff, 0xfe, 0x41, 0x42, 0x0a, 0x23, 0x23, 0x20, 0x80, 0x81, 0xc3])
  fs.writeFileSync(skillFile, binary)
  const binSkill = noThrow('读二进制 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(binSkill !== null, '二进制垃圾不能让技能消失')
  const decoded = fs.readFileSync(skillFile, 'utf8')
  assert.equal(binSkill.body, decoded, '二进制按 UTF-8 解码，不得抛')
  assert.ok(binSkill.body.includes('\uFFFD'), '非法字节应变成替换字符')
  const binSession = hostSession(40, [40])
  const binExec = hostExec('r2-bin-s', binSession)
  const binFirst = noThrow('二进制正文首给', () => recall.execute({ skill: made.slug }, binExec))
  assert.equal(binFirst.mode, 'skill')
  assert.equal(binFirst.skill.body, decoded)
  binSession.seq = 42
  binSession.surface.nodes = [40, 41]
  const binSecond = noThrow('二进制正文复用', () => recall.execute({ skill: made.slug }, binExec))
  assert.equal(binSecond.mode, 'skill-reuse')
  assert.ok(JSON.stringify(binSecond).length <= 400)
  assert.ok(Array.isArray(binSecond.anchors) && binSecond.anchors.every((item) => typeof item === 'string'))
  // 目录快照：坏正文不影响目录投影，描述回退到 name
  const binSnapshot = noThrow('二进制技能的目录快照', () => catalogSnapshotOf(skillSessionOf('r2-bin-s'), dataDir, {}))
  assert.equal(binSnapshot.entries.length, 1)
  assert.equal(binSnapshot.entries[0].name, `engram:${made.slug}`)
  assert.ok(binSnapshot.entries[0].description.length > 0, '描述为空时回退 name，不能是空串')
})

/* -------------------------------------------------------------------------- */
/* 3 1MB 级超长正文与 0 字节正文                                              */
/* -------------------------------------------------------------------------- */
await check('3 正文 1MB 级与 0 字节：截断、复用回执、目录指纹、注册表条目都有界', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const bigBody = `# 何时用\n大正文回归\n\n## 做法\n${'A'.repeat(1024 * 1024)}\n\n## 避免\n- 不要重发正文\n`
  assert.ok(bigBody.length > 1024 * 1024, '样本必须达到 1MB 级')
  const made = createSkill(dataDir, draftSkill({ slug: 'r2-mega', body: bigBody }))
  const skill = noThrow('读 1MB 技能', () => readSkillBySlug(dataDir, made.slug))
  assert.equal(skill.body.length, bigBody.length, '1MB 正文写入/读回必须逐字一致')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = hostSession(20, [20])
  const exec = hostExec('r2-mega-s', session)
  const firstStarted = Date.now()
  const first = noThrow('1MB 首给', () => recall.execute({ skill: made.slug }, exec))
  const firstMs = Date.now() - firstStarted
  assert.equal(first.mode, 'skill')
  assert.equal(first.skill.bodyTruncated, true)
  assert.equal(first.skill.bodyChars, bigBody.length)
  assert.ok(first.skill.body.length <= 30000 + 200, `截断后正文必须有界，实际 ${first.skill.body.length}`)
  assert.ok(first.skill.body.startsWith('# 何时用'))
  assert.ok(first.skill.body.includes('正文过长已截断'), '截断要给可见提示')
  assert.ok(firstMs < 5000, `1MB 首给耗时有界，实际 ${firstMs}ms`)
  const entry = skillSessionOf('r2-mega-s').skills.get(made.slug)
  assert.equal(entry.chars, bigBody.length)
  assert.equal(entry.bodyHash, bodyHashOf(bigBody))
  assert.match(entry.bodyHash, /^[0-9a-f]{16}$/)
  assert.ok(JSON.stringify(entry).length <= 400, `注册表条目不得存正文，实际 ${JSON.stringify(entry).length}`)
  const digest = catalogDigestOf(catalogSnapshotOf(skillSessionOf('r2-mega-s'), dataDir, {}))
  assert.match(digest, /^[0-9a-f]{64}$/)
  session.seq = 22
  session.surface.nodes = [20, 21]
  const secondStarted = Date.now()
  const second = noThrow('1MB 复用命中', () => recall.execute({ skill: made.slug }, exec))
  const secondMs = Date.now() - secondStarted
  assert.equal(second.mode, 'skill-reuse')
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  assert.deepEqual(second.anchors, ['## 做法', '## 避免'])
  assert.ok(!JSON.stringify(second).includes('A'.repeat(100)), '复用回执不得带 1MB 正文片段')
  assert.equal(second.reused.chars, bigBody.length)
  assert.ok(secondMs < 5000, `1MB 复用耗时有界，实际 ${secondMs}ms`)

  // 0 字节正文
  resetSkillSessions()
  const zeroDir = newDataDir()
  const zeroMade = createSkill(zeroDir, draftSkill({ slug: 'r2-zero' }))
  fs.writeFileSync(path.join(zeroDir, 'skills', zeroMade.slug, 'SKILL.md'), '', 'utf8')
  const zeroSkill = noThrow('读 0 字节技能', () => readSkillBySlug(zeroDir, zeroMade.slug))
  assert.equal(zeroSkill.body, '')
  assert.equal(bodyHashOf(''), createHash('sha256').update('', 'utf8').digest('hex').slice(0, 16))
  const zeroRecall = toolByName(buildTools((definition) => definition, { dataDir: zeroDir }), 'engram_recall')
  const zeroSession = hostSession(50, [50])
  const zeroExec = hostExec('r2-zero-s', zeroSession)
  const zeroFirst = noThrow('0 字节正文首给', () => zeroRecall.execute({ skill: zeroMade.slug }, zeroExec))
  assert.equal(zeroFirst.mode, 'skill')
  assert.equal(zeroFirst.skill.body, '')
  assert.equal(zeroFirst.skill.bodyTruncated, undefined, '空正文不该标截断')
  zeroSession.seq = 52
  zeroSession.surface.nodes = [50, 51]
  const zeroSecond = noThrow('0 字节正文复用', () => zeroRecall.execute({ skill: zeroMade.slug }, zeroExec))
  assert.equal(zeroSecond.mode, 'skill-reuse')
  assert.equal(zeroSecond.reused.chars, 0)
  assert.equal(typeof zeroSecond.reused.turn, 'number')
  assert.deepEqual(zeroSecond.anchors, [])
  assert.ok(JSON.stringify(zeroSecond).length <= 400)
  assert.ok(!JSON.stringify(zeroSecond).includes('NaN'))
  const zeroRows = readUsage(zeroDir, 20)
  assert.equal(zeroRows.length, 2, '两次命中各记一行 usage')
  assert.equal(zeroRows[0].bodyHash, bodyHashOf(''))
})

/* -------------------------------------------------------------------------- */
/* 4 .exp 分片 JSON 损坏（部分分片不可读）                                     */
/* -------------------------------------------------------------------------- */
await check('4 .exp 分片 JSON 损坏：整库读明确报错、健康类型定向读降级、技能路径不崩', () => {
  resetSkillSessions()
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r2-corrupt-'))
  const types = [
    { id: 'ty_0', name: '代码 / 插件', description: '写代码', system: false },
    { id: 'ty_1', name: 'PPT / 课件', description: '做课件', system: false },
  ]
  const rows = []
  for (let index = 0; index < 6; index += 1) {
    const type = types[index % 2]
    rows.push({
      id: `ex_r2_${index}`,
      taskId: `ex_r2_${index}`,
      kind: 'task',
      intent: `损坏注入种子任务 ${index}`,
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
  const made = createSkill(dataDir, draftSkill({ slug: 'r2-corrupt-skill', body: bodyWithAnchors('坏库也要能取正文') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const manifestBefore = readManifest(dataDir)
  assert.ok(manifestBefore !== null, '种子库应有 manifest')
  const victimFiles = fs
    .readdirSync(bucketsPath(dataDir))
    .filter((name) => name.startsWith('ty_0.') && name.endsWith('.jsonl'))
    .map((name) => path.join(bucketsPath(dataDir), name))
  assert.ok(victimFiles.length > 0, '应有 ty_0 分片可注入损坏')
  const victim = victimFiles[0]
  fs.appendFileSync(victim, '{ 这不是 JSON\n', 'utf8')
  const victimBytes = fs.readFileSync(victim)
  assert.throws(() => readStore(dataDir), /分片损坏|读取失败/, '整库读必须明确报错，不静默少行')

  // 控制台降级路径：未损坏类型仍可定向读
  const healthy = noThrow('健康类型定向读', () => readShardRecordsOfTypes(dataDir, manifestBefore, ['ty_1']))
  assert.ok(healthy.records.length > 0, '未损坏类型必须仍可定向读（降级展示）')

  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const exec = hostExec('r2-corrupt-s', hostSession(20, [20]))
  const skillOut = noThrow('坏库下的技能路径', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(skillOut.mode, 'skill')
  assert.equal(skillOut.skill.body, body, '技能正文不依赖经验库分片，坏库必须照给')

  let recallError = null
  try {
    recall.execute({ intent: '损坏注入种子任务' }, exec)
  } catch (error) {
    recallError = error
  }
  assert.ok(recallError instanceof Error, '普通召回在分片损坏时必须抛受控 Error（不能静默给不完整快照）')
  assert.match(recallError.message, /分片损坏/)
  assert.ok(recallError.message.includes(path.basename(victim)), `错误应定位到具体分片，实际：${recallError.message}`)
  assert.deepEqual(fs.readFileSync(victim), victimBytes, '失败读路径不得改写/截断分片')
  const usageRows = readUsage(dataDir, 20)
  assert.equal(usageRows.length, 2, '成功命中 1 行 + 失败调用兜底 1 行（tools.js「失败调用也要留痕」）')
  const successRow = usageRows.find((row) => row.ok !== false)
  const failureRow = usageRows.find((row) => row.ok === false)
  assert.ok(successRow !== undefined, '技能命中照常记账')
  assert.equal(successRow.mode, 'skill')
  assert.equal(successRow.skill, made.slug)
  assert.ok(failureRow !== undefined, '失败召回必须留痕，否则使用率会被高估')
  assert.equal(failureRow.tool, 'engram_recall')
  assert.match(failureRow.error, /分片损坏/)
  assert.equal(noThrow('坏库后再读技能', () => readSkillBySlug(dataDir, made.slug)).body, body, '失败后读路径仍正常')
})

/* -------------------------------------------------------------------------- */
/* 5 时间戳缺失 / givenAt 为 NaN                                              */
/* -------------------------------------------------------------------------- */
await check('5 时间戳缺失 / givenAt=NaN：三态判定绝不误判复用', () => {
  resetSkillSessions()
  const body = bodyWithAnchors('时间戳用例正文')

  // 非法 givenAt（NaN/Infinity/字符串）→ 退回 session.seq，且注册表里不得出现 NaN
  for (const [label, givenAt] of [['NaN', NaN], ['Infinity', Infinity], ['字符串 7', '7']]) {
    resetSkillSessions()
    const session = { seq: 7 }
    const decision = noThrow(`givenAt=${label}`, () => skillGiveDecision({ sessionId: `r2-ts-${label}`, session, slug: 'r2-ts', body, givenAt }))
    assert.equal(decision.state, 'first')
    assert.equal(decision.entry.givenAt, 7, `givenAt=${label} 必须退回 session.seq`)
    assert.equal(Number.isNaN(decision.entry.givenAt), false)
    assert.equal(Number.isFinite(decision.entry.givenAt), true)
  }

  // givenAt 缺失且没有 session → 记为 null；再次命中即使看见旧 seq 也不得判复用
  resetSkillSessions()
  const first = noThrow('无 session 首给', () => skillGiveDecision({ sessionId: 'r2-ts-null', slug: 'r2-ts', body }))
  assert.equal(first.state, 'first')
  assert.equal(first.entry.givenAt, null, '没有任何时间戳时给 null，不能编一个 seq')
  const second = noThrow('无时间戳再命中', () => skillGiveDecision({ sessionId: 'r2-ts-null', slug: 'r2-ts', body, visible: new Set([7]) }))
  assert.equal(second.state, 'regive', 'givenAt 缺失无法证明可见 → 只能重给全文')
  assert.equal(second.reason, 'shadowed')
  assert.equal(second.entry.givenAt, null)
  assert.equal(Number.isNaN(second.entry.givenAt), false)

  // 旧条目（伪造/历史）缺 givenAt：不得当成复用
  resetSkillSessions()
  const legacyState = skillSessionOf('r2-ts-legacy')
  legacyState.skills.set('r2-ts', { name: '旧条目', turn: 1, chars: body.length, bodyHash: bodyHashOf(body), givenAt: undefined })
  const legacy = noThrow('缺 givenAt 的旧条目', () => skillGiveDecision({ sessionId: 'r2-ts-legacy', slug: 'r2-ts', body, visible: new Set([5]) }))
  assert.equal(legacy.state, 'regive')
  assert.notEqual(legacy.state, 'reuse')
  assert.equal(legacy.entry.givenAt, null)
  assert.ok(Number.isSafeInteger(legacy.entry.turn) && legacy.entry.turn > 0)

  // 对照：合法 givenAt + 可见 → 复用
  resetSkillSessions()
  const okFirst = skillGiveDecision({ sessionId: 'r2-ts-ok', slug: 'r2-ts', body, session: { seq: 5 } })
  assert.equal(okFirst.entry.givenAt, 5)
  const okSecond = skillGiveDecision({ sessionId: 'r2-ts-ok', slug: 'r2-ts', body, visible: new Set([5]) })
  assert.equal(okSecond.state, 'reuse')

  // 回执内部 NaN 时间/计数：归一化，不输出 NaN
  const receipt = noThrow('NaN 计数回执', () => buildReuseReceipt({ slug: 'r2-ts', entry: { turn: NaN, chars: NaN, giveCount: NaN, anchors: ['## 做法'] }, skillFile: '' }))
  assert.equal(receipt.reused.turn, 0)
  assert.equal(receipt.reused.chars, 0)
  assert.equal(receipt.reused.giveCount, 1)
  assert.ok(!JSON.stringify(receipt).includes('NaN'))
  assert.ok(JSON.stringify(receipt).length <= 400)
  assert.ok(receipt.note.includes('load:true'), '回执必须保留重取指引')
})

/* -------------------------------------------------------------------------- */
/* 6 事件 payload 缺 agent/session、next 为 undefined                          */
/* -------------------------------------------------------------------------- */
await check('6 事件 payload 缺 agent/session、next 返回 undefined/null：hook 只放行不抛', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r2-hook' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  skillGiveDecision({ sessionId: 'r2-hook-s', session: { seq: 5 }, slug: made.slug, body })
  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })
  const decision = { messages: [{ id: 'keep' }] }

  assert.equal(await mustNotThrow('listener 无参数', () => hook.listener()), undefined)
  assert.equal(await mustNotThrow('只给 payload 没 next', () => hook.listener({})), undefined)
  assert.equal(await mustNotThrow('next 返回 undefined', () => hook.listener({ agent: { id: 'r2-hook-s' } }, () => undefined)), undefined)
  assert.equal(await mustNotThrow('payload 空对象', () => hook.listener({}, () => decision)), decision)
  assert.equal(await mustNotThrow('payload null', () => hook.listener(null, () => decision)), decision)
  assert.equal(await mustNotThrow('agent 为 null', () => hook.listener({ agent: null }, () => decision)), decision)
  assert.equal(await mustNotThrow('agent 缺 id', () => hook.listener({ agent: {} }, () => decision)), decision)
  assert.equal(await mustNotThrow('agent 有 id 无 session', () => hook.listener({ agent: { id: 'r2-hook-s' } }, () => decision)), decision)
  assert.equal(await mustNotThrow('agent.session 为 null', () => hook.listener({ agent: { id: 'r2-hook-s', session: null } }, () => decision)), decision)
  assert.equal(decision.messages.length, 1, '任何缺字段的 payload 都不得往 decision 里塞目录')
  assert.equal(decision.messages[0].id, 'keep')

  // session 缺失 → 可见面不可用 → 只降级一次并写审计
  assert.equal(hook.isDegraded(), true)
  assert.equal(audits.filter((line) => line.includes('surface unavailable')).length, 1, '降级审计只记一次')

  // next 返回 null / reject：原样透传
  assert.equal(await mustNotThrow('next 返回 null', () => hook.listener({ agent: { id: 'r2-hook-s', session: fakeSession(5) } }, () => null)), null)
  const rejectDecision = { kind: 'reject', messages: [] }
  assert.equal(await mustNotThrow('next 返回 reject', () => hook.listener({ agent: { id: 'r2-hook-s', session: fakeSession(5) } }, () => rejectDecision)), rejectDecision)
  assert.deepEqual(rejectDecision.messages, [])
})

/* -------------------------------------------------------------------------- */
/* 7 同一 sessionId 两次并行 pre-step                                         */
/* -------------------------------------------------------------------------- */
await check('7 同一 sessionId 两次并行 pre-step：注册表无脏条目、目录落盘后不重复', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r2-par', body: bodyWithAnchors('并发用例正文') }))
  const session = fakeSession(20)
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const first = noThrow('并行前首给', () => recall.execute({ skill: made.slug }, hostExec('r2-par-s', session)))
  assert.equal(first.mode, 'skill')
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const payload = { agent: { id: 'r2-par-s', session } }
  // A 停在 next() 里，B 先算完；随后放行 A，两条 pre-step 结果都基于同一份注册表。
  const pendingA = hook.listener(payload, () => gate)
  const pendingB = hook.listener(payload, () => ({ messages: [] }))
  release({ messages: [] })
  const [outA, outB] = await mustNotThrow('并行两次 pre-step', () => Promise.all([pendingA, pendingB]))
  const catalogsOf = (out) => (Array.isArray(out.messages) ? out.messages : []).filter((message) => message !== null && message !== undefined && message.source !== null && message.source !== undefined && message.source.kind === SESSION_CATALOG_KIND)
  const catalogsA = catalogsOf(outA)
  const catalogsB = catalogsOf(outB)
  assert.ok(catalogsA.length <= 1 && catalogsB.length <= 1, '单次 pre-step 最多追加一条目录')
  assert.equal(catalogsA.length + catalogsB.length, 2, '两条并行 pre-step 各自基于「尚未落盘」的同一份可见面')
  for (const catalog of [catalogsA[0], catalogsB[0]]) {
    assert.equal(catalog.source.entries.length, 1, '目录条目不得重复/膨胀')
    assert.equal(catalog.source.entries[0].name, `engram:${made.slug}`)
    assert.equal(catalog.source.bodyHashes.length, 1)
    assert.equal(catalog.source.update, undefined, '本会话尚未发布过目录 → 两条都应走首发文案')
  }
  assert.notEqual(catalogsA[0].id, catalogsB[0].id, '两次构建的目录消息 id 必须唯一')
  // 宿主只落盘其中一条：后续 pre-step 必须幂等，不重复发布
  session.appendCatalog(session.seq, catalogsA[0])
  const after = await mustNotThrow('目录落盘后的 pre-step', () => hook.listener(payload, () => ({ messages: [] })))
  assert.equal(catalogsOf(after).length, 0, '目录可见后 digest 相同 → 不得重复发布')
  // 再来一对并行调用：此时目录可见，两条都应原样放行
  const [outC, outD] = await mustNotThrow('目录可见后的并行 pre-step', () => Promise.all([
    hook.listener(payload, () => ({ messages: [] })),
    hook.listener(payload, () => ({ messages: [] })),
  ]))
  assert.equal(catalogsOf(outC).length + catalogsOf(outD).length, 0, '目录可见后并行调用也不得重复发布')
  // 注册表无脏条目：单会话单技能，字段形状固定，giveCount 不被 pre-step 改写
  assert.equal(skillSessionRegistry.size, 1)
  const state = skillSessionOf('r2-par-s')
  assert.equal(state.skills.size, 1)
  const entry = state.skills.get(made.slug)
  assert.deepEqual(
    Object.keys(entry).sort(),
    ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn'],
    '注册表条目字段固定，不得出现并发写入的临时字段',
  )
  assert.equal(entry.giveCount, 1)
  assert.equal(entry.reuses, 0)
  assert.match(entry.bodyHash, /^[0-9a-f]{16}$/)
  assert.ok(Array.isArray(entry.anchors) && entry.anchors.length <= 3 && entry.anchors.every((item) => typeof item === 'string'))
  assert.ok(JSON.stringify(entry).length <= 400)
})

/* -------------------------------------------------------------------------- */
/* 8 注册表不随轮次线性增长                                                   */
/* -------------------------------------------------------------------------- */
await check('8 每轮结束后注册表条目数/内存不随轮次线性增长', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r2-round' }))
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = hostSession(20, [20])
  const exec = hostExec('r2-round-s', session)
  const entryLengths = new Map()
  for (let round = 1; round <= 50; round += 1) {
    const out = noThrow(`第 ${round} 轮命中`, () => recall.execute({ skill: made.slug }, exec))
    assert.equal(out.mode, round === 1 ? 'skill' : 'skill-reuse', `第 ${round} 轮应${round === 1 ? '首给' : '复用'}`)
    if ([1, 10, 50].includes(round)) {
      const entry = skillSessionOf('r2-round-s').skills.get(made.slug)
      entryLengths.set(round, JSON.stringify(entry).length)
      assert.deepEqual(
        Object.keys(entry).sort(),
        ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn'],
        `第 ${round} 轮条目字段不得随轮次增加`,
      )
      assert.ok(entry.anchors.length <= 3, '锚点条数固定上限 3')
      assert.ok(JSON.stringify(entry).length <= 400, `第 ${round} 轮条目必须有界，实际 ${JSON.stringify(entry).length}`)
    }
  }
  const settled = skillSessionOf('r2-round-s')
  assert.equal(skillSessionRegistry.size, 1, '50 轮同一会话只留一个注册表桶')
  assert.equal(settled.skills.size, 1, '同一技能 50 轮只留一条记录')
  const finalEntry = settled.skills.get(made.slug)
  assert.equal(finalEntry.giveCount, 1, '复用轮不叠 giveCount')
  assert.equal(finalEntry.reuses, 49)
  assert.ok(entryLengths.get(50) - entryLengths.get(10) <= 10, `第 10→50 轮条目长度不得线性增长（${entryLengths.get(10)} → ${entryLengths.get(50)}）`)

  // 5 个技能轮换 100 轮：容量封顶、键集合不重复
  resetSkillSessions()
  for (let round = 0; round < 100; round += 1) {
    skillGiveDecision({ sessionId: 'r2-round-many', slug: `r2-many-${round % 5}`, body: '## 做法\n- x\n', maxGiven: 5, visible: new Set([1]), givenAt: 1 })
  }
  const many = skillSessionOf('r2-round-many')
  assert.equal(many.skills.size, 5, '100 轮轮换 5 个技能仍只留 5 条')
  assert.deepEqual([...many.skills.keys()].sort(), ['r2-many-0', 'r2-many-1', 'r2-many-2', 'r2-many-3', 'r2-many-4'])
  const manyTotal = [...many.skills.values()].reduce((sum, item) => sum + JSON.stringify(item).length, 0)
  assert.ok(manyTotal <= 2000, `5 条注册表条目总体积有界，实际 ${manyTotal}`)

  // 30 轮 pre-step：目录只发布一次，注册表不涨
  resetSkillSessions()
  const catDir = newDataDir()
  const catSkill = createSkill(catDir, draftSkill({ slug: 'r2-round-cat' }))
  const catSession = fakeSession(10)
  skillGiveDecision({ sessionId: 'r2-round-cat-s', session: catSession, slug: catSkill.slug, body: readSkillBySlug(catDir, catSkill.slug).body, visible: new Set([]) })
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => catDir })
  let published = 0
  for (let round = 0; round < 30; round += 1) {
    const out = await mustNotThrow(`目录第 ${round} 轮 pre-step`, () => hook.listener(preStep('r2-round-cat-s', catSession), () => ({ messages: [] })))
    const catalog = (out.messages || []).find((message) => message !== null && message !== undefined && message.source !== null && message.source !== undefined && message.source.kind === SESSION_CATALOG_KIND)
    if (catalog !== undefined) {
      published += 1
      catSession.appendCatalog(catSession.seq, catalog)
    }
  }
  assert.equal(published, 1, '30 轮里 digest 不变，目录只发布一次')
  assert.equal(skillSessionRegistry.size, 1)
  assert.equal(skillSessionOf('r2-round-cat-s').skills.size, 1)
  assert.ok(JSON.stringify(skillSessionOf('r2-round-cat-s').skills.get(catSkill.slug)).length <= 400)

  // usage 日志按命中次数线性追加（磁盘日志，不是内存）：50 轮 = 50 行
  const usageRows = readUsage(dataDir, 200)
  assert.equal(usageRows.length, 50, 'usage 按轮次追加属预期（磁盘日志），与注册表内存无关')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
