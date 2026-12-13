/**
 * 迭代 R7 · 健壮性（第七轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录与补发）。
 *
 * 与既有六轮健壮性测试的换位说明（避免「改名重跑」；R1=iter-robust，R2..R6=iter-r2..r6-robust）：
 * - ① dataDir：R1 父级是文件 / R2 dataDir 是文件与锁占用 / R3 skills 项类型错乱 / R4 整个 dataDir 只读 ACL /
 *   R5 usage.jsonl 不可写 / R6 打开句柄占用与悬挂 junction —— 本轮换到「**只有 skills 根只读**」：
 *   dataDir 其余部分仍可写，写技能必须受控失败，而只读命中/目录投影/usage 记账必须照常，恢复后写立即成功；
 * - ② SKILL.md：R1/R2/R6 打的是读路径（0 字节/frontmatter/二进制不崩），本轮换到「**写路径的账本保护**」：
 *   SKILL.md 空/被删/二进制而 skill.json 完好时，createSkill 必须判 updated 且 confidence 不被冲回默认；
 * - ③ 正文：R2/R6 是 1MB ASCII 全文、R4 是 1MB 单行/标题汤、R5 是 1MB emoji —— 本轮换到「**1MB 中文 +
 *   clip 模式**」：3MB 级落盘字节 vs 字符数口径、尾节保留、payload/回执有界；并核对 0 字节在 clip 模式无截断标记；
 * - ④ .exp 损坏：R2 追加坏行 / R4 同字节数内容坏 / R5 分片被删 / R6 0 字节·目录占位·BOM —— 本轮换到
 *   「**合法 JSON 但不是对象**」「**末行截断**」「**manifest 分片路径越界**」三种新坏法，且越界文件不得被读；
 * - ⑤ 时间戳：R3/R4/R6 打的是「options.givenAt 脏值 / 伪造条目」—— 本轮换到「**工具入口 + usage 记账**」：
 *   注册表里已是 NaN/缺失 givenAt 的历史条目，下一次 engram_recall 必须判 regive（不是 reuse）、把条目修回
 *   安全整数，并把 reused=regive 如实记账；
 * - ⑥ payload：R3 打 surface getter 抛错、R4/R5 打缺 next/agent/session —— 本轮换到「**agent/session/id
 *   三个 getter 本身抛错**」：hook 必须内部吞掉、原样放行、只记一次审计；
 * - ⑦ 并发：R2/R4/R6 打的是直接判定或跨会话 pre-step —— 本轮换到「**同一 sessionId 的并行工具入口调用**」：
 *   Promise.all 里 A / B / A(load:true) 三路并发，注册表不得出现重复键、脏字段或丢失 giveCount；
 * - ⑧ 增长：R2/R3/R6 是单技能多轮或 20 会话 × 40 轮 —— 本轮换到「**单会话 200 轮 × 5 技能轮转**」：
 *   注册表桶数 1、技能条目恒 5、序列化体积不随轮次增长、每次补发只有 1 条且 digest 恒定。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》
 * §3.1（注册表纯内存/容量/方向安全）、§3.2（目录消息）、§3.3（补发判定）、§3.4（三态与 ≤400 字回执）、
 * §3.5（重取入口）、§3.6（usage 只是旁路记账）、§7.1（健壮性：异常与边界）、§8（注册表涨内存风险）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死（不为变绿放宽）。
 * Run: node kernel/tests/iter-r7-robust.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  SKILL_FILENAME,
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
  sessionHashOf,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
  skillsRootOf,
} from '../skills.js'
import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, writeStore } from '../store.js'
import { bucketsPath, manifestPath, readShardRecordsOfTypes } from '../shard-store.js'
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

/** 跑一次并返回错误对象（用于「该路径必须抛受控错误」的取证断言）。 */
function catchErrorOf(fn) {
  try {
    fn()
    return null
  } catch (error) {
    return error
  }
}

const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r7-${tag}-`))
const newDataDir = () => path.join(newWorkDir('robust'), '.exp')

const draftSkill = (over = {}) => ({
  slug: 'r7-alpha',
  name: '第七轮健壮性技能',
  description: '第七轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r7'],
  derivedFrom: ['ex_r7'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n跑第七轮健壮性用例时。\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n',
  ...over,
})

/** 带 3 条二级标题的正文：用于锚点断言。 */
const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第七轮健壮性用例时。',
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

const isCatalog = (message) => message !== null
  && message !== undefined
  && message.source !== null
  && message.source !== undefined
  && message.source.kind === SESSION_CATALOG_KIND
const catalogsOf = (out) => (out !== null && out !== undefined && Array.isArray(out.messages) ? out.messages : []).filter(isCatalog)

/* -------------------------------------------------------------------------- */
/* ACL（只读目录）辅助：Windows 用 icacls 去掉写权限，其它平台用 chmod 0555。     */
/* -------------------------------------------------------------------------- */

function aclUser() {
  if (process.env.USERDOMAIN && process.env.USERNAME) return `${process.env.USERDOMAIN}\\${process.env.USERNAME}`
  return execFileSync('whoami', { encoding: 'utf8' }).trim()
}

function setDirReadOnly(dir) {
  if (process.platform === 'win32') {
    execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', `${aclUser()}:(OI)(CI)(RX)`])
    return
  }
  fs.chmodSync(dir, 0o555)
}

function setDirWritable(dir) {
  if (process.platform === 'win32') {
    execFileSync('icacls', [dir, '/grant', `${aclUser()}:(OI)(CI)F`])
    return
  }
  fs.chmodSync(dir, 0o755)
}

/** 写探测：返回 true 表示「确实写不进去」（只读生效）。 */
function writeIsBlocked(dir) {
  const probe = path.join(dir, '.r7-write-probe')
  try {
    fs.writeFileSync(probe, 'x', 'utf8')
    fs.unlinkSync(probe)
    return false
  } catch {
    return true
  }
}

const WRITE_DENIED_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'EBUSY'])

/* -------------------------------------------------------------------------- */
/* 1 ① 只有 skills 根只读（dataDir 其余可写）：局部降级、命中照常、恢复即写回      */
/* -------------------------------------------------------------------------- */
await check('1 skills 根只读：写技能受控失败、无半成品/锁残留；命中/目录/usage 照常，恢复后立即写回', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r7-ro', body: bodyWithAnchors('只读前的原正文 r7-RO') }))
  const before = noThrow('读只读前正文', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(before !== null && before.body.includes('r7-RO'), '前置：可读技能要建出来')
  const skillsRoot = skillsRootOf(dataDir)
  const skillDir = path.join(skillsRoot, made.slug)
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')

  // 命中一次（只写内存注册表 + dataDir 上的锁/usage），供目录投影与 usage 断言。
  const session = hostSession(10, [10])
  const first = noThrow('只读前首给', () => recall.execute({ skill: made.slug }, hostExec('r7-ro-s', session)))
  assert.equal(first.mode, 'skill')

  setDirReadOnly(skillsRoot)
  try {
    assert.equal(writeIsBlocked(skillsRoot), true, '前置：skills 根的只读必须真的生效（否则本用例不成立）')

    // 读路径与目录投影不受影响（skills 根只读，dataDir 仍可写，所以工具入口照常拿锁与记账）。
    assert.deepEqual(noThrow('只读下 listSkills', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])
    assert.equal(noThrow('只读下 readSkillBySlug', () => readSkillBySlug(dataDir, made.slug)).body, before.body)
    const hitUnderReadOnly = noThrow('只读下工具命中', () => recall.execute({ skill: made.slug }, hostExec('r7-ro-hit-s', hostSession(20, [20]))))
    assert.equal(hitUnderReadOnly.mode, 'skill', 'skills 根只读不该挡住只读取正文')
    assert.ok(hitUnderReadOnly.skill.body.includes('r7-RO'))
    const usageRows = readUsage(dataDir, 20)
    assert.equal(usageRows.length, 2, '两次命中必须各记一行 usage（dataDir 其余部分仍可写）')
    assert.ok(usageRows.every((row) => row.mode === 'skill' && row.session === sessionHashOf('r7-ro-hit-s') || row.session === sessionHashOf('r7-ro-s')))

    // 目录钩子只读 SKILL.md → 必须照常发目录，不能因为 skills 根不可写而静默不发。
    const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
    const fakeSession = { seq: 22, surface: { nodes: [] }, eventAt: () => undefined }
    const published = await mustNotThrow('只读下 pre-step', () => hook.listener({ agent: { id: 'r7-ro-hit-s', session: fakeSession } }, () => ({ messages: [] })))
    const catalogs = catalogsOf(published)
    assert.equal(catalogs.length, 1, '只读库仍要能发目录（投影只读文件）')
    assert.equal(catalogs[0].source.entries[0].name, `engram:${made.slug}`)

    // 写路径：受控错误（可识别 code + 可读消息），不改坏已有技能、不留半成品/锁。
    const writeError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r7-ro-new' })))
    assert.ok(writeError instanceof Error, 'skills 根只读时 createSkill 必须抛 Error，不能静默成功')
    assert.ok(WRITE_DENIED_CODES.has(String(writeError.code)), `只读写入错误码应可识别，实际 ${writeError.code}`)
    assert.ok(String(writeError.message).length > 0, '错误要有可读消息')
    assert.equal(fs.existsSync(path.join(skillsRoot, 'r7-ro-new')), false, '写失败不得留下半成品目录')
    assert.equal(noThrow('写失败后读原正文', () => readSkillBySlug(dataDir, made.slug)).body, before.body, '写失败不得改坏已有技能')
    assert.deepEqual(fs.readdirSync(skillDir).filter((name) => name.includes('.tmp')), [], '写失败不得残留 .tmp')
    const locksDir = path.join(dataDir, '.locks')
    assert.deepEqual(fs.existsSync(locksDir) ? fs.readdirSync(locksDir) : [], [], '写失败不得残留技能锁')
    assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '失败不得残留 store 锁')
  } finally {
    setDirWritable(skillsRoot)
  }

  // 恢复权限后写入必须立即成功，且读得回来（不能停在「降级」状态）。
  const recovered = noThrow('恢复权限后写技能', () => createSkill(dataDir, draftSkill({ slug: 'r7-ro-new', body: bodyWithAnchors('恢复后的正文 r7-BACK') })))
  assert.equal(recovered.action, 'created')
  assert.ok(noThrow('恢复后读新技能', () => readSkillBySlug(dataDir, 'r7-ro-new')).body.includes('r7-BACK'))
})

/* -------------------------------------------------------------------------- */
/* 2 ② SKILL.md 空/被删/二进制 + skill.json 完好：写路径必须保住累积账本           */
/* -------------------------------------------------------------------------- */
await check('2 SKILL.md 空/被删/二进制而账本完好：createSkill 判 updated，confidence 不冲回默认', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slug = 'r7-ledger'
  const skillDir = path.join(skillsRootOf(dataDir), slug)
  const skillFile = path.join(skillDir, SKILL_FILENAME)
  const created = createSkill(dataDir, draftSkill({ slug, body: bodyWithAnchors('账本保护原始正文') }))
  assert.equal(created.action, 'created')
  applySkillOutcome(dataDir, slug, 'helped')
  applySkillOutcome(dataDir, slug, 'helped')
  applySkillOutcome(dataDir, slug, 'hurt')
  const seeded = readSkillBySlug(dataDir, slug)
  assert.deepEqual(
    { uses: seeded.meta.confidence.uses, helped: seeded.meta.confidence.helped, hurt: seeded.meta.confidence.hurt },
    { uses: 3, helped: 2, hurt: 1 },
    '前置：账本要累积到 3 次',
  )

  // (a) SKILL.md 被删（readSkill 返回 null）但 skill.json 还在：仍算更新，不能当新建重置 ledger。
  fs.rmSync(skillFile)
  assert.equal(noThrow('被删后读技能', () => readSkillBySlug(dataDir, slug)), null)
  assert.deepEqual(noThrow('被删后仍能列库（不抛）', () => listSkills(dataDir)), [], 'SKILL.md 缺失时读路径口径是「不在列表里」，但绝不能抛')
  const fromDeleted = noThrow('SKILL.md 被删后 createSkill', () => createSkill(dataDir, draftSkill({ slug, body: '# 何时用\n恢复正文\n\n## 做法\n- 从被删恢复\n' })))
  assert.equal(fromDeleted.action, 'updated', 'SKILL.md 读不出但账本在，必须按「更新已有技能」处理')
  const afterDeleted = readSkillBySlug(dataDir, slug)
  assert.deepEqual(
    { uses: afterDeleted.meta.confidence.uses, helped: afterDeleted.meta.confidence.helped, hurt: afterDeleted.meta.confidence.hurt },
    { uses: 3, helped: 2, hurt: 1 },
    'confidence 不得被冲回默认值',
  )
  assert.ok(afterDeleted.body.includes('从被删恢复'))

  // (b) SKILL.md 是 0 字节（readSkill 非 null、正文空串）：同样是更新，ledger 保留。
  fs.writeFileSync(skillFile, '', 'utf8')
  const emptyRead = noThrow('读 0 字节 SKILL.md', () => readSkillBySlug(dataDir, slug))
  assert.ok(emptyRead !== null)
  assert.equal(emptyRead.body, '')
  const fromEmpty = noThrow('空 SKILL.md 后 createSkill', () => createSkill(dataDir, draftSkill({ slug, body: '# 何时用\n从空文件恢复\n\n## 做法\n- x\n' })))
  assert.equal(fromEmpty.action, 'updated')
  const afterEmpty = readSkillBySlug(dataDir, slug)
  assert.deepEqual(
    { uses: afterEmpty.meta.confidence.uses, helped: afterEmpty.meta.confidence.helped, hurt: afterEmpty.meta.confidence.hurt },
    { uses: 3, helped: 2, hurt: 1 },
    '空正文不得重置 ledger',
  )

  // (c) SKILL.md 是二进制垃圾：读路径不崩；写路径仍是更新且保留 ledger。
  fs.writeFileSync(skillFile, Buffer.from([0x00, 0xff, 0x41, 0x0a, 0x23, 0x23, 0x20, 0x80]))
  const binary = noThrow('读二进制 SKILL.md', () => readSkillBySlug(dataDir, slug))
  assert.ok(binary !== null && binary.body.includes('\uFFFD'))
  const fromBinary = noThrow('二进制 SKILL.md 后 createSkill', () => createSkill(dataDir, draftSkill({ slug, body: '# 何时用\n从二进制恢复\n\n## 做法\n- y\n' })))
  assert.equal(fromBinary.action, 'updated')
  const afterBinary = readSkillBySlug(dataDir, slug)
  assert.deepEqual(
    { uses: afterBinary.meta.confidence.uses, helped: afterBinary.meta.confidence.helped, hurt: afterBinary.meta.confidence.hurt },
    { uses: 3, helped: 2, hurt: 1 },
    '二进制正文不得重置 ledger',
  )
  assert.ok(afterBinary.body.includes('从二进制恢复'))
  assert.deepEqual(fs.readdirSync(skillDir).filter((name) => name.includes('.tmp')), [], '写路径不得残留 .tmp')
})

/* -------------------------------------------------------------------------- */
/* 3 ③ 1MB 中文正文 + clip 模式：字节/字符口径与 0 字节正文                      */
/* -------------------------------------------------------------------------- */
await check('3 1MB 中文正文（clip 模式）：3MB 级落盘、字符数口径、尾节保留、payload/回执有界；0 字节无截断标记', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const headMarker = 'r7-CJK-HEAD'
  const tailMarker = 'r7-CJK-TAIL'
  const bigBody = `# 何时用\n${headMarker}\n\n## 做法\n- 先读正文\n\n${'测'.repeat(1024 * 1024)}\n\n## 脚本\n- 用法 ${tailMarker}\n`
  assert.ok(bigBody.length > 1024 * 1024, '样本必须达到 1MB 字符级')
  const made = createSkill(dataDir, draftSkill({ slug: 'r7-cjk', body: bigBody }))
  const stored = readSkillBySlug(dataDir, made.slug)
  const skillFile = path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME)
  const fileBytes = fs.statSync(skillFile).size
  assert.equal(stored.body.trim(), bigBody.trim(), '1MB 中文正文写入/读回必须逐字一致（首尾空白按落盘口径归一）')
  assert.ok(stored.body.length >= bigBody.trim().length, '读回的正文不得比写入的短')
  assert.ok(fileBytes > 3 * 1000 * 1000, `中文正文按 UTF-8 落盘应超过 3MB，实际 ${fileBytes}`)
  assert.ok(fileBytes >= stored.body.length * 3, '中文 3 字节/字符的落盘字节数口径必须成立')

  const recall = toolByName(buildTools((definition) => definition, { dataDir, skillBodyMode: 'clip' }), 'engram_recall')
  const session = hostSession(20, [20])
  const exec = hostExec('r7-cjk-s', session)
  const first = noThrow('1MB 中文 clip 首给', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(first.mode, 'skill')
  assert.equal(first.skill.bodyTruncated, true, '1MB 正文必须标截断')
  assert.equal(first.skill.bodyChars, stored.body.length, 'bodyChars 按原文字符数报')
  assert.ok(first.skill.body.length <= 6000 + 120, `clip 模式截断后必须有界，实际 ${first.skill.body.length}`)
  assert.ok(first.skill.body.includes(headMarker), '头部必须保留')
  assert.ok(first.skill.body.includes(tailMarker), '收尾节必须保留（clip 模式不能只切前 6000 字）')
  assert.ok(first.skill.body.includes('…（中间省略）…'), '中间必须有省略标记')
  assert.ok(JSON.stringify(first).length < 40000, `1MB 中文正文的 payload 必须有界，实际 ${JSON.stringify(first).length}`)
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  const entry = skillSessionOf('r7-cjk-s').skills.get(made.slug)
  assert.equal(entry.chars, stored.body.length)
  assert.equal(entry.bodyHash, bodyHashOf(stored.body))
  assert.deepEqual(entry.anchors, ['## 做法'], '脚本节是收尾节，不作锚点')

  session.seq = 22
  session.surface.nodes = [20, 21]
  const second = noThrow('1MB 中文续命中', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(second.mode, 'skill-reuse')
  assert.equal(second.reused.chars, stored.body.length)
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  assert.ok(!JSON.stringify(second).includes('测'.repeat(50)), '复用回执不得带 1MB 正文片段')
  assert.ok(!JSON.stringify(second).includes('NaN'))

  // 0 字节正文：clip 模式不得出现截断/省略标记，复用回执 chars=0 且有界。
  const zeroDir = newDataDir()
  const zeroMade = createSkill(zeroDir, draftSkill({ slug: 'r7-cjk-zero' }))
  fs.writeFileSync(path.join(skillsRootOf(zeroDir), zeroMade.slug, SKILL_FILENAME), '', 'utf8')
  const zeroRecall = toolByName(buildTools((definition) => definition, { dataDir: zeroDir, skillBodyMode: 'clip' }), 'engram_recall')
  const zeroSession = hostSession(30, [30])
  const zeroExec = hostExec('r7-cjk-zero-s', zeroSession)
  const zeroFirst = noThrow('0 字节 clip 首给', () => zeroRecall.execute({ skill: zeroMade.slug }, zeroExec))
  assert.equal(zeroFirst.mode, 'skill')
  assert.equal(zeroFirst.skill.body, '')
  assert.equal(zeroFirst.skill.bodyTruncated, undefined, '0 字节正文不得标截断')
  assert.equal(zeroFirst.skill.bodyChars, undefined)
  assert.ok(!JSON.stringify(zeroFirst).includes('省略'), '0 字节正文不得出现省略标记')
  zeroSession.seq = 32
  zeroSession.surface.nodes = [30, 31]
  const zeroSecond = noThrow('0 字节 clip 续命中', () => zeroRecall.execute({ skill: zeroMade.slug }, zeroExec))
  assert.equal(zeroSecond.mode, 'skill-reuse')
  assert.equal(zeroSecond.reused.chars, 0)
  assert.ok(JSON.stringify(zeroSecond).length <= 400)
})

/* -------------------------------------------------------------------------- */
/* 4 ④ 分片合法 JSON 但非对象 / 末行截断 / manifest 路径越界：拒绝并定位、不越界读   */
/* -------------------------------------------------------------------------- */

/** 种一个两类型、6 条经验的库（分片布局）。 */
function seedStore(dataDir) {
  const types = [
    { id: 'ty_0', name: '代码 / 插件', description: '写代码', system: false },
    { id: 'ty_1', name: 'PPT / 课件', description: '做课件', system: false },
  ]
  const rows = []
  for (let index = 0; index < 6; index += 1) {
    const type = types[index % 2]
    rows.push({
      id: `ex_r7_${index}`,
      taskId: `ex_r7_${index}`,
      kind: 'task',
      intent: `第七轮种子任务 ${index}`,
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

function bucketFileOf(dataDir, prefix) {
  const root = bucketsPath(dataDir)
  const name = fs.readdirSync(root).filter((item) => item.startsWith(prefix) && item.endsWith('.jsonl'))[0]
  assert.ok(name !== undefined, `应存在 ${prefix}* 分片`)
  return path.join(root, name)
}

function declaredCountOf(manifest, prefix) {
  return manifest.buckets
    .filter((bucket) => String(bucket.file).includes(prefix))
    .reduce((sum, bucket) => sum + (Number(bucket.count) || 0), 0)
}

await check('4 分片「JSON 非对象」/「末行截断」/「manifest 路径越界」：受控报错并定位，不静默少读、不越界读', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  seedStore(dataDir)
  const made = createSkill(dataDir, draftSkill({ slug: 'r7-shard', body: bodyWithAnchors('坏分片下的技能正文') }))
  const manifest = readManifest(dataDir)
  assert.ok(manifest !== null, '种子库应有 manifest')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const victim = bucketFileOf(dataDir, 'ty_0.')
  const original = fs.readFileSync(victim)
  const originalText = original.toString('utf8')

  // (a) 合法 JSON 但不是对象，且**字节数不变** → 不能走「大小不符→重建」兜底，必须由行解析器点名。
  const lines = originalText.split('\n')
  const firstLineBytes = Buffer.byteLength(lines[0])
  assert.ok(firstLineBytes > 2, '前置：首行要有足够字节可替换')
  lines[0] = `"${'x'.repeat(firstLineBytes - 2)}"`
  assert.equal(Buffer.byteLength(lines[0]), firstLineBytes, '替换行必须与原行字节数相同（绕开字节数自愈）')
  fs.writeFileSync(victim, lines.join('\n'), 'utf8')
  const notObjectBytes = fs.readFileSync(victim)
  assert.notDeepEqual(notObjectBytes, original, '前置：非对象坏行确实写进去了')
  const notObjectError = catchErrorOf(() => readStore(dataDir))
  assert.ok(notObjectError instanceof Error, '合法 JSON 非对象的分片必须明确报错，不能当空库/少读')
  assert.match(notObjectError.message, /经验库分片损坏/, '错误必须是可识别的分片损坏')
  assert.ok(notObjectError.message.includes(path.basename(victim)), `错误必须定位到具体分片，实际：${notObjectError.message}`)
  assert.match(notObjectError.message, /第 1 行不是对象/, `必须点名「第 1 行不是对象」，实际：${notObjectError.message}`)
  const healthy = noThrow('坏分片下健康类型点查', () => readShardRecordsOfTypes(dataDir, manifest, ['ty_1']))
  assert.equal(healthy.records.length, declaredCountOf(manifest, 'ty_1'), '未损坏类型必须仍可定向读')
  const hitA = noThrow('坏分片下命中技能', () => recall.execute({ skill: made.slug }, hostExec('r7-shard-s', hostSession(20, [20]))))
  assert.equal(hitA.mode, 'skill', '技能正文不依赖经验库分片，坏库必须照给')
  assert.ok(hitA.skill.body.includes('坏分片下的技能正文'))
  assert.deepEqual(fs.readFileSync(victim), notObjectBytes, '失败读路径不得改写坏分片')
  assert.deepEqual(fs.readdirSync(dataDir).filter((name) => name.includes('.tmp') || name.endsWith('.lock')), [], '失败后不得残留临时文件/锁')

  fs.writeFileSync(victim, original)
  assert.equal(noThrow('修复非对象分片后再读', () => readStore(dataDir)).experiences.length, 6)

  // (b) 末行被截断（不是合法 JSON）：报错必须带文件与行号，不许当「少一行」继续。
  const lines2 = originalText.split('\n')
  const lastIndex = lines2.length - 2 // 末尾是空串
  assert.ok(lastIndex >= 0 && lines2[lastIndex] !== '', '前置：末行要有内容')
  lines2[lastIndex] = lines2[lastIndex].slice(0, Math.max(1, Math.floor(lines2[lastIndex].length / 2)))
  fs.writeFileSync(victim, lines2.join('\n'), 'utf8')
  const truncatedError = catchErrorOf(() => readStore(dataDir))
  assert.ok(truncatedError instanceof Error, '末行截断必须明确报错，不能静默丢行')
  assert.match(truncatedError.message, /经验库分片损坏/)
  assert.ok(truncatedError.message.includes(path.basename(victim)), `错误必须定位到具体分片，实际：${truncatedError.message}`)
  assert.match(truncatedError.message, /第 \d+ 行不是合法 JSON/, `必须点名行号与「不是合法 JSON」，实际：${truncatedError.message}`)
  assert.equal(noThrow('末行损坏下健康类型点查', () => readShardRecordsOfTypes(dataDir, manifest, ['ty_1'])).records.length, declaredCountOf(manifest, 'ty_1'))
  fs.writeFileSync(victim, original)
  assert.equal(noThrow('修复末行后再读', () => readStore(dataDir)).experiences.length, 6)

  // (c) manifest 里分片路径越界：拒绝读，绝不真的去读 dataDir 之外的文件。
  const outside = path.join(dataDir, '..', 'r7-outside.jsonl')
  fs.writeFileSync(outside, '{"id":"outside-sensitive"}\n', 'utf8')
  const outsideBefore = fs.readFileSync(outside, 'utf8')
  const rawManifest = JSON.parse(fs.readFileSync(manifestPath(dataDir), 'utf8'))
  rawManifest.buckets[0].file = 'buckets/../../r7-outside.jsonl'
  fs.writeFileSync(manifestPath(dataDir), `${JSON.stringify(rawManifest, null, 2)}\n`, 'utf8')
  const traversalError = catchErrorOf(() => readStore(dataDir))
  assert.ok(traversalError instanceof Error, 'manifest 分片路径越界必须明确报错')
  assert.match(traversalError.message, /越界/, `错误应点名路径越界，实际：${traversalError.message}`)
  assert.equal(fs.readFileSync(outside, 'utf8'), outsideBefore, '越界路径指向的文件不得被读取/改写')
  const hitC = noThrow('路径越界下命中技能', () => recall.execute({ skill: made.slug }, hostExec('r7-shard-c-s', hostSession(20, [20]))))
  assert.equal(hitC.mode, 'skill', 'manifest 越界不影响技能目录读取')
  fs.rmSync(manifestPath(dataDir))
  assert.equal(noThrow('删掉坏 manifest 后按分片重建', () => readStore(dataDir)).experiences.length, 6, 'manifest 是可重建缓存，坏掉后必须能从健康分片恢复')
  assert.equal(fs.readFileSync(outside, 'utf8'), outsideBefore, '恢复过程也不得读取越界文件')
})

/* -------------------------------------------------------------------------- */
/* 5 ⑤ 工具入口 + usage：历史条目 givenAt=NaN/缺失必须 regive 并修回安全整数       */
/* -------------------------------------------------------------------------- */
await check('5 历史条目 givenAt=NaN/缺失：工具入口判 regive（非 reuse）、条目修回安全整数、usage 如实记 regive', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r7-ts', body: bodyWithAnchors('时间戳修复正文') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const hash = bodyHashOf(body)
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')

  // (a) 注册表里是 NaN 的 givenAt；可见面里也放 NaN（Set.has(NaN) 为 true）——绝不能因此判复用。
  const stateA = skillSessionOf('r7-ts-a')
  stateA.skills.set(made.slug, {
    name: made.slug, turn: 1, chars: body.length, bodyHash: hash,
    givenAt: NaN, giveCount: 1, reuses: 0, lastReuseAt: null, anchors: skillAnchorsOf(body),
  })
  const sessionA = hostSession(21, [NaN, 5])
  const firstA = noThrow('NaN givenAt 首命中', () => recall.execute({ skill: made.slug }, hostExec('r7-ts-a', sessionA)))
  assert.equal(firstA.mode, 'skill', 'givenAt=NaN 不能判复用，必须给全文')
  assert.deepEqual(firstA.give, { state: 'regive', reason: 'shadowed' })
  const repaired = stateA.skills.get(made.slug)
  assert.ok(Number.isSafeInteger(repaired.givenAt) && repaired.givenAt === 21, `给定 session.seq=21 时必须修回 21，实际 ${String(repaired.givenAt)}`)
  assert.equal(repaired.giveCount, 2, 'regive 应累加 giveCount')
  assert.ok(!JSON.stringify(repaired).includes('NaN'), '修复后的条目不得含 NaN')
  assert.equal(repaired.bodyHash, hash)

  // 修好之后、命中结果落在可见面里，才允许复用。
  sessionA.seq = 22
  sessionA.surface.nodes = [21]
  const secondA = noThrow('修复后复用', () => recall.execute({ skill: made.slug }, hostExec('r7-ts-a', sessionA)))
  assert.equal(secondA.mode, 'skill-reuse')
  assert.ok(JSON.stringify(secondA).length <= 400)
  assert.equal(stateA.skills.get(made.slug).reuses, 1)

  // usage：第一次是 skill/regive/shadowed，第二次才是 skill-reuse/reuse/visible。
  const rowsA = readUsage(dataDir, 20).filter((row) => row.session === sessionHashOf('r7-ts-a'))
  assert.deepEqual(rowsA.map((row) => row.mode), ['skill', 'skill-reuse'], '第一次 NaN 命中不得记成复用')
  assert.deepEqual(rowsA.map((row) => row.reused), ['regive', 'reuse'])
  assert.deepEqual(rowsA.map((row) => row.reuseReason), ['shadowed', 'visible'])

  // (b) 历史条目完全缺 givenAt：可见面里塞 null 也不能复用；修回 session.seq 后条目合法。
  const stateB = skillSessionOf('r7-ts-b')
  stateB.skills.set(made.slug, {
    name: made.slug, turn: 2, chars: body.length, bodyHash: hash,
    giveCount: 1, reuses: 0, lastReuseAt: null, anchors: skillAnchorsOf(body),
  })
  const sessionB = hostSession(31, [null, 0, undefined])
  const firstB = noThrow('缺失 givenAt 首命中', () => recall.execute({ skill: made.slug }, hostExec('r7-ts-b', sessionB)))
  assert.equal(firstB.mode, 'skill')
  assert.deepEqual(firstB.give, { state: 'regive', reason: 'shadowed' })
  const repairedB = stateB.skills.get(made.slug)
  assert.equal(repairedB.givenAt, 31, '缺失 givenAt 时用命中时的 session.seq 补写')
  assert.ok(Number.isSafeInteger(repairedB.givenAt))
  assert.ok(!JSON.stringify(repairedB).includes('NaN'))
  const rowsB = readUsage(dataDir, 20).filter((row) => row.session === sessionHashOf('r7-ts-b'))
  assert.deepEqual(rowsB.map((row) => [row.mode, row.reused]), [['skill', 'regive']])

  // 回执：用修复后的条目构建，不得泄漏 NaN，且仍 ≤400、带重取指引。
  const receipt = buildReuseReceipt({ slug: made.slug, entry: repairedB, skillFile: path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME) })
  assert.ok(JSON.stringify(receipt).length <= 400)
  assert.ok(!JSON.stringify(receipt).includes('NaN'))
  assert.ok(receipt.note.includes('load:true'))
  assert.equal(receipt.reused.chars, body.length)
  assert.equal(Number.isSafeInteger(receipt.reused.turn), true)
})

/* -------------------------------------------------------------------------- */
/* 6 ⑥ payload 的 agent/session/id 三个 getter 抛错 + next 缺失/返回 null/reject  */
/* -------------------------------------------------------------------------- */
await check('6 payload getter 抛错（agent/session/id）：hook 内部吞掉、原样放行、只记一次审计；缺 next 不抛', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r7-getter' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  skillGiveDecision({ sessionId: 'r7-getter-s', session: { seq: 5 }, slug: made.slug, body, visible: new Set([]) })
  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })
  const keep = { messages: [{ id: 'keep' }] }
  const messagesRef = keep.messages
  const signature = () => JSON.stringify([...skillSessionRegistry.entries()].map(([key, state]) => [key, state.skills.size]).sort())
  const before = signature()

  // (1) payload.agent 的 getter 抛错。
  const agentThrow = { get agent() { throw new Error('r7 agent getter boom') } }
  const out1 = await mustNotThrow('agent getter 抛错', () => hook.listener(agentThrow, () => keep))
  assert.equal(out1, keep, 'getter 抛错只允许原样放行')
  assert.equal(out1.messages, messagesRef, 'decision.messages 不得被替换')
  assert.equal(hook.isDegraded(), true, '内部吞掉异常要标记降级')
  assert.equal(audits.length, 1, '降级审计只记一次')
  assert.match(audits[0], /catalog: skipped/, '审计要写清跳过原因')
  assert.match(audits[0], /agent getter boom/)

  // (2) agent.session 的 getter 抛错。
  const sessionThrow = { agent: { get session() { throw new Error('r7 session getter boom') }, id: 'r7-getter-s' } }
  const out2 = await mustNotThrow('session getter 抛错', () => hook.listener(sessionThrow, () => keep))
  assert.equal(out2, keep)
  assert.equal(audits.length, 1, '第二次降级不得刷第二条审计')

  // (3) agent.id 的 getter 抛错。
  const idThrow = { agent: { get id() { throw new Error('r7 id getter boom') }, session: { seq: 9, surface: { nodes: [] }, eventAt: () => undefined } } }
  const out3 = await mustNotThrow('id getter 抛错', () => hook.listener(idThrow, () => keep))
  assert.equal(out3, keep)
  assert.equal(audits.length, 1)
  assert.equal(signature(), before, 'getter 抛错不得改动注册表')

  // (4) pre-step 没有 next：必须返回 undefined，不能抛。
  assert.equal(await mustNotThrow('缺 next', () => hook.listener({ agent: { id: 'r7-getter-s' } })), undefined)
  // (5) next 返回 null：原样返回 null（不能把 null 当 decision 去改）。
  assert.equal(await mustNotThrow('next 返回 null', () => hook.listener({ agent: { id: 'r7-getter-s' } }, async () => null)), null)
  // (6) next 返回 reject：原样透传，不追加目录。
  const reject = { kind: 'reject' }
  assert.equal(await mustNotThrow('next 返回 reject', () => hook.listener({ agent: { id: 'r7-getter-s' } }, () => reject)), reject)
  assert.equal(audits.length, 1, '以上放行路径都不该新增审计')
})

/* -------------------------------------------------------------------------- */
/* 7 ⑦ 同一 sessionId 的并行工具入口：A / B / A(load:true) 不产生脏条目           */
/* -------------------------------------------------------------------------- */
await check('7 同 sessionId 并行工具调用（A/B/A+load）：注册表无重复键/无脏字段，giveCount 与 usage 对得上', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skillA = createSkill(dataDir, draftSkill({ slug: 'r7-par-a', body: bodyWithAnchors('并行 A 正文') }))
  const skillB = createSkill(dataDir, draftSkill({ slug: 'r7-par-b', body: bodyWithAnchors('并行 B 正文') }))
  const bodyA = readSkillBySlug(dataDir, skillA.slug).body
  const bodyB = readSkillBySlug(dataDir, skillB.slug).body
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = hostSession(30, [30])
  const exec = hostExec('r7-par-s', session)

  const results = await mustNotThrow('三路并行工具调用', () => Promise.all([
    Promise.resolve().then(() => recall.execute({ skill: skillA.slug }, exec)),
    Promise.resolve().then(() => recall.execute({ skill: skillB.slug }, exec)),
    Promise.resolve().then(() => recall.execute({ skill: skillA.slug, load: true }, exec)),
  ]))
  assert.equal(results.length, 3)
  for (const result of results) assert.equal(result.mode, 'skill')
  assert.deepEqual(results.map((result) => result.give.state).sort(), ['first', 'first', 'regive'], 'A 首给 / B 首给 / A+load 重给')

  assert.equal(skillSessionRegistry.size, 1, '同一 sessionId 只能有一个桶')
  const state = skillSessionOf('r7-par-s')
  assert.equal(state.skills.size, 2, '两个技能各一条，不得因并发写重复')
  const entryA = state.skills.get(skillA.slug)
  const entryB = state.skills.get(skillB.slug)
  assert.equal(entryA.giveCount, 2, 'A 首给 + load 重给 = giveCount 2')
  assert.equal(entryB.giveCount, 1, 'B 只首给一次')
  assert.equal(entryA.reuses, 0)
  assert.equal(entryB.reuses, 0)
  assert.equal(entryA.givenAt, 30)
  assert.equal(entryB.givenAt, 30)
  assert.equal(entryA.bodyHash, bodyHashOf(bodyA))
  assert.equal(entryB.bodyHash, bodyHashOf(bodyB))
  const expectedKeys = ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn']
  for (const [label, entry] of [['A', entryA], ['B', entryB]]) {
    assert.deepEqual(Object.keys(entry).sort(), expectedKeys, `${label} 条目字段必须固定，不得出现并发临时字段`)
    assert.ok(!JSON.stringify(entry).includes('NaN'), `${label} 条目不得含 NaN`)
    assert.equal(Number.isSafeInteger(entry.givenAt), true)
    assert.equal(Number.isSafeInteger(entry.giveCount), true)
    assert.ok(Array.isArray(entry.anchors))
  }

  const rows = readUsage(dataDir, 20)
  assert.equal(rows.length, 3, '三次命中各记一行 usage')
  assert.equal(new Set(rows.map((row) => row.session)).size, 1, '同一会话的短哈希必须一致')
  assert.equal(rows[0].session, sessionHashOf('r7-par-s'))
  const rowsA = rows.filter((row) => row.skill === skillA.slug)
  const rowsB = rows.filter((row) => row.skill === skillB.slug)
  assert.deepEqual(rowsA.map((row) => row.reused), ['first', 'regive'], 'A 的 usage 顺序 first → regive')
  assert.deepEqual(rowsA.map((row) => row.reuseReason), ['first', 'load'])
  assert.deepEqual(rowsB.map((row) => row.reused), ['first'])
  assert.ok(rows.every((row) => row.bodyHash === bodyHashOf(row.skill === skillA.slug ? bodyA : bodyB)))

  // 第二轮并行：同一 sessionId 再并发 A/B，必须都复用，条目不增、giveCount 不变、reuses 各 +1。
  session.seq = 32
  session.surface.nodes = [30, 31]
  const second = await mustNotThrow('第二轮并行工具调用', () => Promise.all([
    Promise.resolve().then(() => recall.execute({ skill: skillA.slug }, exec)),
    Promise.resolve().then(() => recall.execute({ skill: skillB.slug }, exec)),
  ]))
  assert.deepEqual(second.map((result) => result.mode), ['skill-reuse', 'skill-reuse'])
  assert.equal(state.skills.size, 2, '复用不得新增条目')
  assert.equal(state.skills.get(skillA.slug).giveCount, 2, '复用不叠 giveCount')
  assert.equal(state.skills.get(skillB.slug).giveCount, 1)
  assert.equal(state.skills.get(skillA.slug).reuses, 1)
  assert.equal(state.skills.get(skillB.slug).reuses, 1)
  assert.equal(readUsage(dataDir, 20).length, 5, '两次复用继续各记一行 usage')
  assert.ok(!JSON.stringify([...state.skills.entries()]).includes('NaN'))
})

/* -------------------------------------------------------------------------- */
/* 8 ⑧ 单会话 200 轮 × 5 技能轮转：条目数与序列化体积不随轮次线性增长              */
/* -------------------------------------------------------------------------- */
await check('8 200 轮 5 技能轮转：注册表桶恒 1、条目恒 5、序列化体积不涨、每轮补发只 1 条且 digest 恒定', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slugs = ['r7-r0', 'r7-r1', 'r7-r2', 'r7-r3', 'r7-r4']
  for (const slug of slugs) createSkill(dataDir, draftSkill({ slug, body: bodyWithAnchors(`轮转正文 ${slug}`) }))
  const bodies = Object.fromEntries(slugs.map((slug) => [slug, readSkillBySlug(dataDir, slug).body]))
  const session = { seq: 100, surface: { nodes: [] }, eventAt: () => undefined }
  const state = skillSessionOf('r7-round-s')

  // 预热：5 个技能各命中一次，givenAt 落在可见面里。
  const nodes = []
  for (const slug of slugs) {
    const seq = session.seq
    session.seq += 1
    nodes.push(seq)
    session.surface.nodes = nodes.slice()
    const decision = skillGiveDecision({ sessionId: 'r7-round-s', session, slug, body: bodies[slug], visible: new Set(nodes), givenAt: seq })
    assert.equal(decision.state, 'first')
  }

  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const sizes = {}
  const digests = new Set()
  let catalogPublications = 0
  let catalogMessages = 0
  const catalogEntryCounts = []
  let reuseRounds = 0

  for (let round = 1; round <= 200; round += 1) {
    const slug = slugs[round % slugs.length]
    session.seq += 1
    const decision = noThrow(`第 ${round} 轮命中`, () => skillGiveDecision({ sessionId: 'r7-round-s', session, slug, body: bodies[slug], visible: new Set(session.surface.nodes) }))
    assert.equal(decision.state, 'reuse', `预热后第 ${round} 轮必须复用（不重复发全文）`)
    reuseRounds += 1

    if (round % 5 === 0) {
      const out = await mustNotThrow(`第 ${round} 轮 pre-step`, () => hook.listener({ agent: { id: 'r7-round-s', session } }, () => ({ messages: [] })))
      const messages = Array.isArray(out.messages) ? out.messages : []
      const catalogs = catalogsOf(out)
      assert.equal(catalogs.length <= 1, true, `第 ${round} 轮最多 1 条目录消息`)
      if (catalogs.length === 1) {
        catalogPublications += 1
        catalogMessages += messages.length
        assert.equal(messages.length, 1, '每次补发只追加 1 条消息（整份替换，不叠加）')
        assert.equal(catalogs[0].source.entries.length, 5, '目录条目恒 5 条，不随轮次膨胀')
        catalogEntryCounts.push(catalogs[0].source.entries.length)
      }
      digests.add(catalogDigestOf(catalogSnapshotOf(state, dataDir, {})))
    }

    if (round === 10 || round === 100 || round === 200) {
      sizes[round] = JSON.stringify([...state.skills.entries()]).length
      assert.equal(state.skills.size, 5, `第 ${round} 轮技能条目必须恒为 5`)
      assert.equal(skillSessionRegistry.size, 1, '同一会话只能有一个注册表桶')
    }
  }

  assert.equal(reuseRounds, 200, '200 轮全部是复用')
  assert.equal(catalogPublications, 40, '每 5 轮补发一次：共 40 次')
  assert.equal(catalogMessages, 40, '40 次补发共 40 条消息，没有叠加')
  assert.ok(catalogEntryCounts.every((count) => count === 5), '每次目录都只有 5 条')
  assert.equal(digests.size, 1, '正文/条目不变时目录 digest 恒定')
  assert.ok(sizes[200] < 1500, `注册表序列化体积必须有绝对上界，实际 ${sizes[200]}`)
  assert.ok(sizes[200] - sizes[10] <= 32, `注册表体积不得随轮次线性增长（第 10 轮 ${sizes[10]} → 第 200 轮 ${sizes[200]}）`)
  assert.equal(skillSessionRegistry.size, 1)
  assert.equal(state.skills.size, 5)
  for (const slug of slugs) {
    const entry = state.skills.get(slug)
    assert.equal(entry.giveCount, 1, `${slug} 只首给一次`)
    assert.equal(entry.reuses, 40, `${slug} 在 200 轮里被复用 40 次`)
    assert.ok(!JSON.stringify(entry).includes('正文'), '注册表条目不得存正文')
    assert.ok(JSON.stringify(entry).length <= 400, '单条注册表条目仍 ≤400 字')
  }
  // 目录条目只来自本会话命中，且排序稳定（复用造成的 LRU 移位不得改变目录顺序）。
  const snapshot = catalogSnapshotOf(state, dataDir, {})
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), slugs.map((slug) => `engram:${slug}`))
  assert.equal(new Set(snapshot.entries.map((entry) => entry.name)).size, 5, '目录条目不得重复')
  assert.equal(snapshot.bodyHashes.length, 5)
  assert.equal(catalogDigestOf(snapshot), [...digests][0], '最终快照 digest 仍与补发时一致')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
