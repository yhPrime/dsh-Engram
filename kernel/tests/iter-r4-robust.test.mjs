/**
 * 迭代 R4 · 健壮性（第四轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录与补发）。
 *
 * 本轮角度与既有 iter-robust.test.mjs（R1，12 条）、iter-r2-robust.test.mjs（R2，8 条）、
 * iter-r3-robust.test.mjs（R3，8 组）都不重复，换的是「现场坏掉之后还能不能继续用」这一层：
 * 1) dataDir 只读（OS 级 ACL 拒绝写）：读/列/目录投影照常，写与带锁的工具入口给受控错误，
 *    不产生半成品、不残留锁目录；
 * 2) dataDir 路径本身非法（含 NUL / 组件超长）：读路径降级为空库、写路径给可识别错误，
 *    目录钩子拿到坏 dataDir 也不抛、不发目录；
 * 3) SKILL.md 非 UTF-8 形态：纯空白正文、CRLF + 无尾换行的「只有 frontmatter」、UTF-16LE（记事本
 *    常见编码）——都能读、不抛、锚点为空、三态照常走且回执有界；
 * 4) 两次命中之间 SKILL.md 被删：工具明确 no-such-skill（不静默退回普通召回）、注册表条目保留、
 *    目录补发 update:true 的「已无可用」整份替换且不重复刷屏，恢复文件后又整份换回；
 * 5) 1MB 级病态正文（无标题单行 / 20 万条 `## ` 标题汤 / 0 字节）：锚点只取前 3 且单行有界、
 *    耗时上界、注册表条目与复用回执都 ≤400 字，0 字节正文的目录描述回退到技能名；
 * 6) `.exp` 分片 JSON 损坏（部分桶不可读、字节数不变）：全量读与坏簇召回报可读错误（含文件+行号），
 *    健康簇按 manifest 下推只读自己的分片仍能召回；技能命中与目录投影完全不依赖 .exp JSON 照常工作；
 *    manifest 一个字节没被改、无锁残留、修复后读回原条数；
 * 7) 时间戳缺失 / givenAt 为 NaN/Infinity/字符串/小数：三态一律判 regive，并写回合法整数 givenAt
 *    （visible 含 NaN 也不得复用，Set.has(NaN) 为 true 也不能被当成「还在可见面」）；
 * 8) 事件 payload 缺 next / 缺 agent / 缺 session / next 返回 undefined：不抛、原样放行/返回 undefined，
 *    缺 session 时按 surface 不可用降级且只记一次审计；
 * 9) 同一 sessionId 的并发命中：注册表只有一条、giveCount 单调、bodyHash 取最后一次、无 NaN 脏字段；
 *    128 会话上限与 300 轮单会话增长：条目数恒定、序列化上界、不存正文、堆增量有界。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》§3.1（注册表/淘汰）、§3.2（目录消息）、
 * §3.3（补发判定）、§3.4（三态与 ≤400 字回执）、§3.5（重取入口）、§7.1（健壮性：异常与边界）、
 * §8（注册表涨内存风险）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死。
 *
 * Run: node kernel/tests/iter-r4-robust.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  buildReuseReceipt,
  catalogSnapshotOf,
  clipSkillBody,
  createSkill,
  createSkillCatalogHook,
  listSkills,
  readSkillBySlug,
  resetSkillSessions,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillSessionRegistry,
} from '../skills.js'
import { readManifest, readStore, upsertExperience, writeStore } from '../store.js'
import { buildTools } from '../tools.js'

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

/** 跑一次并返回错误对象（用于「该路径必须不抛」的取证断言）。 */
function catchErrorOf(fn) {
  try {
    fn()
    return null
  } catch (error) {
    return error
  }
}

const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r4-${tag}-`))
const newDataDir = () => path.join(newWorkDir('robust'), '.exp')

const draftSkill = (over = {}) => ({
  slug: 'r4-alpha',
  name: '第四轮健壮性技能',
  description: '第四轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r4'],
  derivedFrom: ['ex_r4'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n跑第四轮健壮性用例时。\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n',
  ...over,
})

/** 技能目录（createSkill 之后的落点）。 */
const skillDirOf = (dataDir, slug) => path.join(dataDir, 'skills', slug)
const skillFileOf = (dataDir, slug) => path.join(skillDirOf(dataDir, slug), 'SKILL.md')

/** 直接落一份 SKILL.md（避开 createSkill 的正文 trim，用于精确控制字符/字节长度与编码）。 */
function writeSkillFile(dataDir, slug, content) {
  const dir = skillDirOf(dataDir, slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), content)
}

/** 带 frontmatter 的 SKILL.md（body 逐字保留，便于精确断言长度）。 */
const skillMdWith = (body) => `---\nname: 第四轮边界技能\ndescription: 边界正文样本\n---\n\n${body}`

const toolByName = (tools, name) => tools.find((tool) => tool.name === name)
const hostSession = (seq, nodes) => ({ seq, surface: { nodes: [...nodes] } })
const hostExec = (sessionId, session) => ({ agent: { id: sessionId, session } })

const isCatalog = (message) => message !== null
  && message !== undefined
  && message.source !== null
  && message.source !== undefined
  && message.source.kind === SESSION_CATALOG_KIND
const catalogsOf = (out) => (out !== null && out !== undefined && Array.isArray(out.messages) ? out.messages : []).filter(isCatalog)

/** 连续事件假会话（照真实宿主：目录消息落在当前 seq，随后 seq+1 并进入可见面）。 */
function fakeSession(startSeq = 0) {
  const bySeq = new Map()
  const session = {
    seq: startSeq,
    surface: { nodes: [] },
    eventAt(index) {
      return bySeq.get(index)
    },
    /** 宿主写入一条目录消息：消息 seq = 当前 seq，然后 seq+1 且进可见面。 */
    appendCatalog(message) {
      const seq = session.seq
      bySeq.set(seq, { type: 'user/message', seq, data: { source: message.source } })
      session.seq = seq + 1
      if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
      return seq
    },
    /** 宿主写入普通事件（保持事件表连续，反扫不会提前 break）。 */
    appendOther(count = 1, type = 'other') {
      for (let index = 0; index < count; index += 1) {
        const seq = session.seq
        bySeq.set(seq, { type, seq, data: {} })
        session.seq = seq + 1
        if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
      }
    },
    hide(seq) {
      session.surface.nodes = session.surface.nodes.filter((item) => item !== seq)
    },
  }
  return session
}

/** 把上一步返回的目录消息按宿主行为落进会话（供下一步反扫判可见性）。 */
const publish = (session, decision) => {
  for (const message of catalogsOf(decision)) session.appendCatalog(message)
}

/** 记一次命中（三态由实现决定，测试只用它的返回值与注册表副作用）。 */
const hit = (sessionId, session, slug, body, visible) => skillGiveDecision({ sessionId, session, slug, body, visible })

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
  const probe = path.join(dir, '.r4-write-probe')
  try {
    fs.writeFileSync(probe, 'x', 'utf8')
    fs.unlinkSync(probe)
    return false
  } catch {
    return true
  }
}

/* 错误码白名单：不同 OS/文件系统对「写不进去」的报法不同，但都必须是可识别的受控错误。 */
const WRITE_DENIED_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'EBUSY'])
const INVALID_PATH_CODES = new Set(['ERR_INVALID_ARG_VALUE', 'EINVAL', 'ENOENT', 'ENAMETOOLONG', 'ERR_INVALID_ARG_TYPE'])

/* -------------------------------------------------------------------------- */
/* 1 dataDir 只读（ACL 拒绝写）：读照常、写报错可控、无半成品/锁残留            */
/* -------------------------------------------------------------------------- */
await check('1 dataDir 只读：读/列/目录照常，写与带锁工具入口受控报错，不留半成品与锁', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r4-readonly' }))
  const skill = readSkillBySlug(dataDir, made.slug)
  assert.ok(skill !== null && skill.body.length > 0, '前置：可读技能要建出来')

  // 命中一次（只写内存注册表），供目录投影用。
  const session = fakeSession(10)
  hit('r4-readonly-s', session, made.slug, skill.body, new Set(session.surface.nodes))

  setDirReadOnly(dataDir)
  try {
    assert.equal(writeIsBlocked(dataDir), true, '前置：ACL 必须真的拒绝写入（否则本用例不成立）')

    // 读路径照常：列库、读正文、目录投影都不该受「不能写」影响。
    assert.deepEqual(noThrow('listSkills(只读)', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])
    const reread = noThrow('readSkillBySlug(只读)', () => readSkillBySlug(dataDir, made.slug))
    assert.equal(reread.body, skill.body, '只读不该影响正文')
    const hook = createSkillCatalogHook({ config: {}, dataDirOf: () => dataDir, audit: () => {} })
    const decision = await mustNotThrow('只读下 pre-step', () => hook.listener({ agent: { id: 'r4-readonly-s', session } }, () => ({ messages: [] })))
    const catalogs = catalogsOf(decision)
    assert.equal(catalogs.length, 1, '只读库仍要能发目录（投影只读文件）')
    assert.equal(catalogs[0].source.entries[0].name, `engram:${made.slug}`)

    // 写路径：受控错误（可识别 code + 可读消息），不是静默失败、不是未捕获崩溃。
    const writeError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r4-readonly-new' })))
    assert.ok(writeError instanceof Error, '只读目录下 createSkill 必须抛 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(writeError.code)), `只读写入错误码应可识别，实际 ${writeError.code}`)
    assert.ok(String(writeError.message).length > 0, '错误要有可读消息')
    assert.equal(fs.existsSync(skillDirOf(dataDir, 'r4-readonly-new')), false, '写失败不得留半成品目录')
    assert.equal(listSkills(dataDir).length, 1, '写失败不得改动已有技能')

    // 带文件锁的工具入口：锁目录建不出来时同样是受控错误，且失败后不留锁目录。
    const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
    const recallError = catchErrorOf(() => recall.execute({ skill: made.slug }, hostExec('r4-readonly-s', hostSession(10, [10]))))
    assert.ok(recallError instanceof Error, '只读库下 engram_recall 必须抛受控错误，不能静默不记账')
    assert.ok(WRITE_DENIED_CODES.has(String(recallError.code)), `工具入口错误码应可识别，实际 ${recallError.code}`)
    assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '失败不得残留 exp-lib.json.lock')
    const locksDir = path.join(dataDir, '.locks')
    if (fs.existsSync(locksDir)) {
      assert.deepEqual(
        fs.readdirSync(locksDir).filter((name) => name.includes('r4-readonly-new')),
        [],
        '失败不得残留技能锁文件',
      )
    }
    console.log(`       实测：createSkill=${writeError.code} / engram_recall=${recallError.code}，只读下目录仍发 ${catalogs.length} 条`)
  } finally {
    // 无论断言如何都要恢复权限，避免把自己锁在临时目录外面。
    setDirWritable(dataDir)
  }
})

/* -------------------------------------------------------------------------- */
/* 2 dataDir 路径本身非法（NUL / 超长组件）：读降级、写受控、钩子不抛            */
/* -------------------------------------------------------------------------- */
await check('2 dataDir 路径非法（含 NUL / 组件 300 字）：读空库、写受控错误、钩子不抛不发目录', async () => {
  resetSkillSessions()
  const base = newWorkDir('badpath')

  // 2a 含 NUL 字节的 dataDir：读路径一律降级，写路径给可识别错误。
  const nulDir = path.join(base, '.exp\0hidden')
  assert.deepEqual(noThrow('listSkills(NUL)', () => listSkills(nulDir)), [], 'NUL 路径按空库处理，不抛')
  assert.equal(noThrow('readSkillBySlug(NUL)', () => readSkillBySlug(nulDir, 'whatever')), null)
  const nulError = catchErrorOf(() => createSkill(nulDir, draftSkill({ slug: 'r4-nul' })))
  assert.ok(nulError instanceof Error, 'NUL 路径下 createSkill 必须抛 Error')
  assert.ok(INVALID_PATH_CODES.has(String(nulError.code)), `NUL 路径错误码应可识别，实际 ${nulError.code}`)
  assert.equal(fs.existsSync(path.join(base, '.exp')), false, 'NUL 路径写失败不得在父目录留半成品')

  // 2b 单个路径组件 300 字（超 Windows MAX_PATH 组件上限）：同上是受控错误。
  const longComponent = 'L'.repeat(300)
  const longDir = path.join(base, longComponent, '.exp')
  assert.deepEqual(noThrow('listSkills(超长组件)', () => listSkills(longDir)), [])
  assert.equal(noThrow('readSkillBySlug(超长组件)', () => readSkillBySlug(longDir, 'x')), null)
  const longError = catchErrorOf(() => createSkill(longDir, draftSkill({ slug: 'r4-long' })))
  assert.ok(longError instanceof Error, '超长组件下 createSkill 必须抛 Error')
  assert.ok(INVALID_PATH_CODES.has(String(longError.code)), `超长组件错误码应可识别，实际 ${longError.code}`)
  assert.equal(fs.existsSync(path.join(base, longComponent)), false, '写失败不得留下半成品目录')

  // 2c 钩子拿到坏 dataDir：不发目录、不抛（不能因为路径写错让整轮会话失败）。
  const goodDir = newDataDir()
  const good = createSkill(goodDir, draftSkill({ slug: 'r4-good' }))
  const goodBody = readSkillBySlug(goodDir, good.slug).body
  const session = fakeSession(10)
  hit('r4-badpath-s', session, good.slug, goodBody, new Set(session.surface.nodes))
  const hook = createSkillCatalogHook({ config: {}, dataDirOf: () => nulDir, audit: () => {} })
  const decision = { messages: [{ id: 'keep' }] }
  const out = await mustNotThrow('坏 dataDir 下 pre-step', () => hook.listener({ agent: { id: 'r4-badpath-s', session } }, () => decision))
  assert.equal(out, decision, '拿不到技能快照时原样放行')
  assert.equal(catalogsOf(out).length, 0, '坏 dataDir 下不得发目录')
})

/* -------------------------------------------------------------------------- */
/* 3 SKILL.md 非 UTF-8 形态：空白正文 / CRLF frontmatter / UTF-16LE              */
/* -------------------------------------------------------------------------- */
await check('3 SKILL.md 形态（纯空白 / CRLF frontmatter / UTF-16LE）：可读、可复用、回执有界', async () => {
  // 3a 纯空白正文：不是空串也不是正文消失，锚点为 0、三态照常。
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r4-shape' }))
  const whitespace = '   \n\n\t\n  '
  fs.writeFileSync(skillFileOf(dataDir, made.slug), whitespace, 'utf8')
  const blank = noThrow('读纯空白 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(blank !== null, '纯空白不能让技能消失')
  assert.equal(blank.body, whitespace, '纯空白正文按原文保留（不当成 frontmatter）')
  assert.equal(blank.name, made.slug, '没有 frontmatter 时 name 回退目录名')
  assert.deepEqual(skillAnchorsOf(blank.body), [], '空白正文没有锚点')
  const sessionA = fakeSession(10)
  const firstA = hit('r4-shape-a', sessionA, made.slug, blank.body, new Set(sessionA.surface.nodes))
  assert.equal(firstA.state, 'first')
  sessionA.seq = 11
  sessionA.surface.nodes = [10]
  const secondA = hit('r4-shape-a', sessionA, made.slug, blank.body, new Set([10]))
  assert.equal(secondA.state, 'reuse', '空白正文同样可以走复用态')
  const receiptA = buildReuseReceipt({ slug: made.slug, entry: secondA.entry, skillFile: skillFileOf(dataDir, made.slug) })
  assert.ok(JSON.stringify(receiptA).length <= 400, '空白正文回执仍 ≤400')
  assert.deepEqual(receiptA.anchors, [])
  assert.equal(receiptA.reused.chars, whitespace.length)

  // 3b 只有 frontmatter、CRLF 换行、且没有尾换行：正文必须为空串，name/description 要读出来。
  resetSkillSessions()
  fs.writeFileSync(skillFileOf(dataDir, made.slug), '---\r\nname: 只有头\r\ndescription: 只有描述\r\n---', 'utf8')
  const onlyFront = noThrow('读 CRLF 只有 frontmatter 的 SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(onlyFront !== null)
  assert.equal(onlyFront.body, '', '只有 frontmatter 时正文是空串')
  assert.equal(onlyFront.name, '只有头')
  assert.equal(onlyFront.description, '只有描述')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const sessionB = hostSession(20, [20])
  const firstB = noThrow('只有 frontmatter 首给', () => recall.execute({ skill: made.slug }, hostExec('r4-shape-b', sessionB)))
  assert.equal(firstB.mode, 'skill')
  assert.equal(firstB.skill.body, '')
  assert.equal(firstB.skill.bodyTruncated, undefined, '空正文不该标截断')
  sessionB.seq = 22
  sessionB.surface.nodes = [20, 21]
  const secondB = noThrow('只有 frontmatter 复用', () => recall.execute({ skill: made.slug }, hostExec('r4-shape-b', sessionB)))
  assert.equal(secondB.mode, 'skill-reuse', '空正文同样给复用回执（不重发全文）')
  assert.ok(JSON.stringify(secondB).length <= 400)
  assert.deepEqual(secondB.anchors, [])
  assert.equal(secondB.reused.chars, 0)

  // 3c UTF-16LE（记事本 UTF-16 + BOM）：按 UTF-8 解码成乱码也不能抛，锚点为空，三态照常。
  resetSkillSessions()
  const utf16Text = '---\nname: u16\n---\n\n## 做法\n- 用 UTF-16 存了一份\n'
  fs.writeFileSync(
    skillFileOf(dataDir, made.slug),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(utf16Text, 'utf16le')]),
  )
  const utf16 = noThrow('读 UTF-16LE SKILL.md', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(utf16 !== null, 'UTF-16LE 不能让技能消失')
  assert.equal(utf16.body, fs.readFileSync(skillFileOf(dataDir, made.slug), 'utf8'), '按 UTF-8 解码原文，不得抛')
  assert.ok(utf16.body.includes('\uFFFD'), '非法 UTF-8 字节应变成替换字符（而不是抛错）')
  assert.equal(utf16.name, made.slug, 'UTF-16LE 下 frontmatter 认不出，name 回退目录名')
  assert.deepEqual(skillAnchorsOf(utf16.body), [], '乱码里没有可信的 `## ` 标题')
  const sessionC = fakeSession(30)
  const firstC = hit('r4-shape-c', sessionC, made.slug, utf16.body, new Set(sessionC.surface.nodes))
  assert.equal(firstC.state, 'first')
  sessionC.seq = 31
  sessionC.surface.nodes = [30]
  const secondC = hit('r4-shape-c', sessionC, made.slug, utf16.body, new Set([30]))
  assert.equal(secondC.state, 'reuse', 'UTF-16LE 正文也走复用态')
  const receiptC = buildReuseReceipt({ slug: made.slug, entry: secondC.entry, skillFile: skillFileOf(dataDir, made.slug) })
  assert.ok(JSON.stringify(receiptC).length <= 400)
  assert.ok(!JSON.stringify(receiptC).includes('NaN'))
})

/* -------------------------------------------------------------------------- */
/* 4 两次命中之间 SKILL.md 被删：no-such-skill + 目录补发「已无可用」再恢复     */
/* -------------------------------------------------------------------------- */
await check('4 命中之间 SKILL.md 被删：工具 no-such-skill、条目保留、目录发「已无可用」再换回', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r4-deleted' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const session = fakeSession(10)
  hit('r4-deleted-s', session, made.slug, body, new Set(session.surface.nodes))
  const hook = createSkillCatalogHook({ config: {}, dataDirOf: () => dataDir, audit: () => {} })
  const first = await hook.listener({ agent: { id: 'r4-deleted-s', session } }, () => ({ messages: [] }))
  assert.equal(catalogsOf(first).length, 1, '前置：先发一份含该技能的目录')
  publish(session, first)
  const entryBefore = { ...skillSessionOf('r4-deleted-s').skills.get(made.slug) }

  const skillFile = skillFileOf(dataDir, made.slug)
  const original = fs.readFileSync(skillFile)
  fs.unlinkSync(skillFile)

  // 4a 工具入口：明确报 no-such-skill，不静默退回普通召回（免得模型拿到不相干的经验却以为技能还在）。
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const missing = noThrow('SKILL.md 被删后按技能取', () => recall.execute({ skill: made.slug }, hostExec('r4-deleted-s', hostSession(20, [10]))))
  assert.deepEqual(missing, { error: 'no-such-skill', tried: made.slug })

  // 4b 目录：可见面上还是「有这条技能」的旧清单 → 必须补发整份替换（0 条，明说旧清单作废）。
  const second = await mustNotThrow('SKILL.md 被删后 pre-step', () => hook.listener({ agent: { id: 'r4-deleted-s', session } }, () => ({ messages: [] })))
  const secondCatalogs = catalogsOf(second)
  assert.equal(secondCatalogs.length, 1, '技能消失要发一条替换目录')
  const emptyCatalog = secondCatalogs[0]
  assert.equal(emptyCatalog.source.update, true, '替换目录必须 update:true')
  assert.deepEqual(emptyCatalog.source.entries, [], '条目应为 0')
  assert.deepEqual(emptyCatalog.source.bodyHashes, [])
  const emptyText = emptyCatalog.content[0].text
  assert.ok(emptyText.includes('已无可用经验库技能'), '要明说本会话已无可用技能')
  assert.ok(emptyText.includes('此前的经验库技能清单作废'), '要明说旧清单作废')
  publish(session, second)

  // 4c 空清单落到可见面后不得每步重复刷屏。
  const third = await hook.listener({ agent: { id: 'r4-deleted-s', session } }, () => ({ messages: [] }))
  assert.equal(catalogsOf(third).length, 0, '空清单可见后不再重复发')

  // 4d 注册表是内存事实：文件没了也不清条目（下一轮命中仍按 bodyHash 判定）。
  const state = skillSessionOf('r4-deleted-s')
  assert.equal(state.skills.size, 1, '文件消失不得清注册表条目')
  const entryAfter = state.skills.get(made.slug)
  assert.equal(entryAfter.bodyHash, entryBefore.bodyHash, '删文件不改已记的正文指纹')
  assert.equal(entryAfter.chars, entryBefore.chars)

  // 4e 恢复文件：目录再整份换回（update:true、条目 1），说明空清单不是终态。
  fs.writeFileSync(skillFile, original)
  const fourth = await mustNotThrow('恢复 SKILL.md 后 pre-step', () => hook.listener({ agent: { id: 'r4-deleted-s', session } }, () => ({ messages: [] })))
  const restored = catalogsOf(fourth)
  assert.equal(restored.length, 1, '技能恢复要再发一条替换目录')
  assert.equal(restored[0].source.update, true)
  assert.deepEqual(restored[0].source.entries.map((entry) => entry.name), [`engram:${made.slug}`])
})

/* -------------------------------------------------------------------------- */
/* 5 1MB 级病态正文（无标题单行 / 标题汤 / 0 字节）：锚点、耗时、条目与回执上界   */
/* -------------------------------------------------------------------------- */
await check('5 1MB 病态正文与 0 字节：锚点只取前 3、耗时/条目/回执有界、0 字节目录描述回退', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()

  // 5a 1MB 单行（除开头两个二级标题外没有换行）：锚点有界，读取/抽锚点耗时有界。
  const singleLineBody = `# 何时用\n单行大正文\n\n## 做法\n${'A'.repeat(1024 * 1024)}`
  writeSkillFile(dataDir, 'r4-mega-line', skillMdWith(singleLineBody))
  const startedA = Date.now()
  const single = noThrow('读 1MB 单行正文', () => readSkillBySlug(dataDir, 'r4-mega-line'))
  const anchorsA = skillAnchorsOf(single.body)
  const elapsedA = Date.now() - startedA
  assert.ok(single !== null)
  assert.equal(single.body, singleLineBody, '1MB 单行正文必须逐字读回')
  assert.ok(single.body.length > 1024 * 1024)
  assert.deepEqual(anchorsA, ['## 做法'], '只有一个二级标题时锚点就一条')
  assert.ok(elapsedA < 5000, `读 1MB 单行正文耗时有界，实际 ${elapsedA}ms`)
  assert.match(bodyHashOf(single.body), /^[0-9a-f]{16}$/)
  const singleDecision = hit('r4-mega-line-s', { seq: 10, surface: { nodes: [] } }, 'r4-mega-line', single.body, new Set())
  assert.equal(singleDecision.state, 'first')
  assert.equal(singleDecision.entry.chars, singleLineBody.length)
  assert.ok(JSON.stringify(singleDecision.entry).length <= 400, `注册表条目不得存正文且 ≤400，实际 ${JSON.stringify(singleDecision.entry).length}`)
  const longPath = path.join(dataDir, 'skills', 'r4-mega-line', 'x'.repeat(5000), 'SKILL.md')
  const longPathReceipt = buildReuseReceipt({ slug: 'r4-mega-line', entry: singleDecision.entry, skillFile: longPath })
  assert.ok(JSON.stringify(longPathReceipt).length <= 400, `超长 skillFile 下回执仍 ≤400，实际 ${JSON.stringify(longPathReceipt).length}`)
  assert.ok(longPathReceipt.reused.skillFile.length <= 80, '超长 skillFile 只留尾部 80 字')
  assert.ok(longPathReceipt.reused.skillFile.endsWith('SKILL.md'), '保留的尾部要能看出是 SKILL.md')
  const megaRecall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const megaStarted = Date.now()
  const megaOut = noThrow('1MB 单行正文工具入口', () => megaRecall.execute({ skill: 'r4-mega-line' }, hostExec('r4-mega-line-tool', hostSession(10, [10]))))
  const megaMs = Date.now() - megaStarted
  assert.equal(megaOut.mode, 'skill')
  assert.equal(megaOut.skill.bodyTruncated, true)
  assert.equal(megaOut.skill.bodyChars, singleLineBody.length)
  assert.ok(megaOut.skill.body.length <= 30000 + 200, `截断后正文必须有界，实际 ${megaOut.skill.body.length}`)
  assert.ok(megaOut.skill.body.includes('正文过长已截断'))
  assert.ok(megaMs < 5000, `1MB 工具入口耗时有界，实际 ${megaMs}ms`)
  console.log(`       实测：单行 1MB 读+锚点 ${elapsedA}ms、工具入口 ${megaMs}ms；条目 ${JSON.stringify(singleDecision.entry).length} 字、超长路径回执 ${JSON.stringify(longPathReceipt).length} 字`)

  // 5b 标题汤：20 万条 `## 标题`，只取前 3 条、每条单行有界，不能因条数多而变慢/变大。
  const soup = '## 标题\n'.repeat(200000)
  const soupStarted = Date.now()
  const soupAnchors = skillAnchorsOf(soup)
  const soupMs = Date.now() - soupStarted
  assert.ok(soup.length > 1024 * 1024)
  assert.equal(soupAnchors.length, 3, '锚点最多 3 条')
  assert.deepEqual(soupAnchors, ['## 标题', '## 标题', '## 标题'])
  assert.ok(soupAnchors.every((anchor) => typeof anchor === 'string' && anchor.length <= 60 && !anchor.includes('\n')), '每条锚点单行且 ≤60 字')
  assert.ok(soupMs < 5000, `20 万条标题抽锚点耗时有界，实际 ${soupMs}ms`)
  const soupDecision = hit('r4-mega-soup', { seq: 20, surface: { nodes: [] } }, 'r4-mega-soup', soup, new Set())
  assert.equal(soupDecision.entry.chars, soup.length)
  assert.ok(JSON.stringify(soupDecision.entry).length <= 400, `标题汤条目也要有界，实际 ${JSON.stringify(soupDecision.entry).length}`)
  console.log(`       实测：20 万条标题汤抽锚点 ${soupMs}ms、锚点 ${soupAnchors.length} 条（每条 ${soupAnchors[0].length} 字）`)

  // 5c 0 字节正文：读回空串、不标截断、目录描述回退到技能名（不能是空串/绝对路径）。
  writeSkillFile(dataDir, 'r4-zero', '')
  const zero = noThrow('读 0 字节 SKILL.md', () => readSkillBySlug(dataDir, 'r4-zero'))
  assert.ok(zero !== null)
  assert.equal(zero.body, '')
  assert.equal(zero.name, 'r4-zero', '空文件 name 回退目录名')
  assert.deepEqual(clipSkillBody(''), { text: '', truncated: false }, '0 字节正文不标截断')
  const zeroDecision = hit('r4-zero-s', { seq: 30, surface: { nodes: [] } }, 'r4-zero', zero.body, new Set())
  assert.equal(zeroDecision.entry.chars, 0)
  assert.equal(bodyHashOf(zero.body), bodyHashOf(''), '空正文指纹稳定')
  const zeroSnapshot = noThrow('0 字节目录快照', () => catalogSnapshotOf(skillSessionOf('r4-zero-s'), dataDir, {}))
  assert.equal(zeroSnapshot.entries.length, 1)
  assert.equal(zeroSnapshot.entries[0].name, 'engram:r4-zero')
  assert.equal(zeroSnapshot.entries[0].description, 'r4-zero', '描述为空时回退技能名')
  assert.ok(!zeroSnapshot.entries[0].description.includes(dataDir), '目录描述不得带绝对路径')
})

/* -------------------------------------------------------------------------- */
/* 6 .exp 分片 JSON 损坏（部分桶不可读）：报错可读、健康簇不崩、V2 不受影响      */
/* -------------------------------------------------------------------------- */
await check('6 分片损坏（部分桶不可读）：全量/坏簇报可读错误、健康簇照常、技能命中与目录不崩、现场不改', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  fs.mkdirSync(dataDir, { recursive: true })
  const store = readStore(dataDir)
  for (let index = 0; index < 4; index += 1) {
    upsertExperience(store, { intent: `做 PPT 课件第 ${index} 页`, action: `按大纲排版第 ${index} 页`, outcome: 'success', type: 'PPT / 课件' })
  }
  for (let index = 0; index < 3; index += 1) {
    upsertExperience(store, { intent: `排查网络心跳第 ${index} 次`, action: `先看心跳日志第 ${index} 次`, outcome: 'success', type: '网络 / 心跳' })
  }
  writeStore(dataDir, store)
  const made = createSkill(dataDir, draftSkill({ slug: 'r4-shard' }))
  const skillBody = readSkillBySlug(dataDir, made.slug).body

  const manifest = readManifest(dataDir)
  assert.ok(manifest !== null, '前置：分片库要建出来')
  assert.equal(readStore(dataDir).experiences.length, 7, '前置：7 条经验')
  const networkType = manifest.types.find((type) => type.name === '网络 / 心跳')
  assert.ok(networkType !== undefined, '前置：网络类型存在')
  const targetBucket = manifest.buckets.find((bucket) => String(bucket.typeId) === String(networkType.id))
  assert.ok(targetBucket !== undefined, '前置：网络类型有分片')
  const bucketFile = path.join(dataDir, targetBucket.file)
  const originalBucket = fs.readFileSync(bucketFile)
  const manifestPath = path.join(dataDir, 'manifest.json')
  const manifestBefore = fs.readFileSync(manifestPath)
  const bucketNamesBefore = fs.readdirSync(path.join(dataDir, 'buckets')).sort()

  // 破坏首行但保持字节数不变（manifest 的字节指纹对不上会走自愈，那是另一条路径；这里只测「内容坏」）。
  const brokenBucket = Buffer.from(originalBucket)
  const firstNewline = brokenBucket.indexOf(0x0a)
  for (let index = 0; index < (firstNewline < 0 ? brokenBucket.length : firstNewline); index += 1) brokenBucket[index] = 0x5a
  fs.writeFileSync(bucketFile, brokenBucket)

  // 6a 全量读：必须明确报错并指出文件+行号，不能静默返回空库/少条（少读会被下次写回抹掉）。
  const readError = catchErrorOf(() => readStore(dataDir))
  assert.ok(readError instanceof Error, '全量读必须抛 Error，不能静默少读')
  assert.match(String(readError.message), /经验库分片损坏/u, `错误消息要能看出是分片损坏，实际 ${readError.message}`)
  assert.ok(String(readError.message).includes(targetBucket.file), '错误消息要带分片文件名')
  assert.match(String(readError.message), /第 1 行/u, '错误消息要带行号')

  const exec = hostExec('r4-shard-s', hostSession(5, [5]))
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')

  // 6b 部分坏：健康簇按 manifest 下推只读自己的分片 → 仍能召回（一桶坏不能把整库召回打死）。
  const healthy = noThrow('健康簇召回', () => recall.execute({ intent: '给研学课做 PPT 的一页', cluster: 'PPT / 课件' }, exec))
  assert.ok(Array.isArray(healthy.candidates), '健康簇要返回 candidates')
  assert.ok(healthy.candidates.length > 0, `健康簇仍应召回到经验，实际 ${healthy.candidates.length} 条`)

  // 6c 坏簇：明确报可读错误（而不是悄悄给空候选）。
  const badClusterError = catchErrorOf(() => recall.execute({ intent: '网络心跳排查', cluster: '网络 / 心跳' }, exec))
  assert.ok(badClusterError instanceof Error, '坏簇召回必须抛 Error，不能静默给空')
  assert.match(String(badClusterError.message), /经验库分片损坏/u)
  assert.ok(String(badClusterError.message).includes(targetBucket.file), '坏簇错误要带出问题的分片名')

  // 6d V2 完全不依赖 .exp JSON：技能命中、复用回执、目录投影照常。
  const session = hostSession(10, [10])
  const firstHit = noThrow('坏分片下技能首给', () => recall.execute({ skill: made.slug }, hostExec('r4-shard-s', session)))
  assert.equal(firstHit.mode, 'skill')
  assert.equal(firstHit.skill.body, skillBody)
  session.seq = 12
  session.surface.nodes = [10, 11]
  const secondHit = noThrow('坏分片下技能复用', () => recall.execute({ skill: made.slug }, hostExec('r4-shard-s', session)))
  assert.equal(secondHit.mode, 'skill-reuse')
  assert.ok(JSON.stringify(secondHit).length <= 400)
  const catSession = fakeSession(40)
  hit('r4-shard-cat', catSession, made.slug, skillBody, new Set(catSession.surface.nodes))
  const hook = createSkillCatalogHook({ config: {}, dataDirOf: () => dataDir, audit: () => {} })
  const decision = await mustNotThrow('坏分片下 pre-step', () => hook.listener({ agent: { id: 'r4-shard-cat', session: catSession } }, () => ({ messages: [] })))
  assert.equal(catalogsOf(decision).length, 1, '坏分片下目录仍要能发')
  assert.equal(catalogsOf(decision)[0].source.entries[0].name, `engram:${made.slug}`)

  // 6e 失败路径不得改现场：manifest 一字节不动、分片文件集合不变、无锁残留。
  assert.equal(Buffer.compare(manifestBefore, fs.readFileSync(manifestPath)), 0, '读失败不得改写 manifest')
  assert.deepEqual(fs.readdirSync(path.join(dataDir, 'buckets')).sort(), bucketNamesBefore, '读失败不得增删分片')
  assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '读失败后锁目录必须已释放')

  // 6f 修好分片后读回原条数（坏文件不是终态）。
  fs.writeFileSync(bucketFile, originalBucket)
  assert.equal(noThrow('修复后读库', () => readStore(dataDir)).experiences.length, 7)
  console.log(`       实测：健康簇召回 ${healthy.candidates.length} 条；坏桶=${targetBucket.file}；全量读错误「${String(readError.message).slice(0, 48)}…」`)
})

/* -------------------------------------------------------------------------- */
/* 7 时间戳缺失 / givenAt 脏值：一律 regive 并写回合法整数 givenAt              */
/* -------------------------------------------------------------------------- */
await check('7 时间戳缺失 / givenAt 为 NaN 等脏值：三态必须 regive 并写回合法整数 givenAt', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r4-timestamp' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const bodyHash = bodyHashOf(body)

  // 7a 历史条目缺 givenAt（undefined）：可见面里没有可判定为「仍在」的 seq → regive，并补上合法 givenAt。
  resetSkillSessions()
  const state = skillSessionOf('r4-ts', {})
  state.skills.set(made.slug, { name: made.slug, turn: 1, chars: body.length, bodyHash, giveCount: 1, reuses: 0, lastReuseAt: null, anchors: skillAnchorsOf(body) })
  const first = hit('r4-ts', { seq: 30, surface: { nodes: [30] } }, made.slug, body, new Set([30]))
  assert.equal(first.state, 'regive', '缺 givenAt 不得判复用')
  assert.equal(first.reason, 'shadowed')
  assert.ok(Number.isSafeInteger(first.entry.givenAt), `补写的 givenAt 必须是安全整数，实际 ${first.entry.givenAt}`)
  assert.equal(first.entry.givenAt, 30, 'givenAt 约定为命中时的 session.seq')

  // 7b 补写后下一步即可复用（自愈，不是永久降级）。
  const second = hit('r4-ts', { seq: 32, surface: { nodes: [30, 31] } }, made.slug, body, new Set([30, 31]))
  assert.equal(second.state, 'reuse', '给定合法 givenAt 且仍在可见面时下一步应复用')
  assert.equal(second.entry.givenAt, 30)
  assert.equal(second.entry.reuses, 1)

  // 7c 其余脏值（null/字符串/NaN/Infinity/小数/超安全整数）：visible 里就算放了同一个脏值也不得复用。
  const dirtyValues = [null, '12', NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 2]
  for (const dirty of dirtyValues) {
    resetSkillSessions()
    const bucket = skillSessionOf('r4-ts-dirty', {})
    bucket.skills.set(made.slug, { name: made.slug, turn: 1, chars: body.length, bodyHash, givenAt: dirty, giveCount: 1, reuses: 0, lastReuseAt: null, anchors: [] })
    const decision = hit('r4-ts-dirty', { seq: 40, surface: { nodes: [40] } }, made.slug, body, new Set([dirty]))
    assert.equal(decision.state, 'regive', `givenAt=${String(dirty)} 不得判复用（Set.has 命中也不行）`)
    assert.ok(Number.isSafeInteger(decision.entry.givenAt), `givenAt=${String(dirty)} 之后要写回安全整数`)
    assert.equal(decision.entry.givenAt, 40)
    assert.ok(!JSON.stringify(decision.entry).includes('NaN'), `givenAt=${String(dirty)} 后条目不得含 NaN`)
  }

  // 7d visible 集合里只有 NaN（Set.has(NaN) 为 true）：同样不能当「还在可见面」。
  resetSkillSessions()
  const nanBucket = skillSessionOf('r4-ts-nan', {})
  nanBucket.skills.set(made.slug, { name: made.slug, turn: 1, chars: body.length, bodyHash, givenAt: NaN, giveCount: 1, reuses: 0, lastReuseAt: null, anchors: [] })
  const nanDecision = hit('r4-ts-nan', { seq: 50, surface: { nodes: [] } }, made.slug, body, new Set([NaN]))
  assert.equal(nanDecision.state, 'regive')
  assert.ok(Number.isSafeInteger(nanDecision.entry.givenAt))
  assert.ok(!Object.is(nanDecision.entry.givenAt, NaN))
})

/* -------------------------------------------------------------------------- */
/* 8 事件 payload 缺 next / agent / session：不抛、原样放行、缺 session 降级一次   */
/* -------------------------------------------------------------------------- */
await check('8 payload 缺 next/agent/session：不抛、原样返回，缺 session 按 surface 不可用降级', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r4-payload' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const audits = []
  const hook = createSkillCatalogHook({ config: {}, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })

  // 8a 完全没有 next：返回 undefined（不能抛）。
  assert.equal(await mustNotThrow('无 next', () => hook.listener({ agent: { id: 'r4-payload' } })), undefined)

  // 8b next 返回 undefined（宿主不给决策对象）：原样返回 undefined。
  assert.equal(await mustNotThrow('next 返回 undefined', () => hook.listener({ agent: { id: 'r4-payload' } }, () => undefined)), undefined)

  // 8c payload 是 null / 缺 agent / agent 是字符串：决策对象原样透传。
  const decisionA = { messages: [{ id: 'keep' }] }
  assert.equal(await mustNotThrow('payload 为 null', () => hook.listener(null, () => decisionA)), decisionA)
  const decisionB = { messages: [] }
  assert.equal(await mustNotThrow('缺 agent', () => hook.listener({}, () => decisionB)), decisionB)
  const decisionC = { messages: [] }
  assert.equal(await mustNotThrow('agent 是字符串', () => hook.listener({ agent: 'oops' }, () => decisionC)), decisionC)

  // 8d next 返回 reject 决策：原样透传（同一对象）。
  const reject = { kind: 'reject', messages: [] }
  assert.equal(await mustNotThrow('reject 决策', () => hook.listener({ agent: { id: 'r4-payload' } }, () => reject)), reject)

  // 8e 注册表非空但没有 session：按 surface 不可用降级、不发目录、只记一次审计。
  hit('r4-payload', { seq: 10, surface: { nodes: [] } }, made.slug, body, new Set())
  const decisionD = { messages: [] }
  const outD = await mustNotThrow('agent 缺 session', () => hook.listener({ agent: { id: 'r4-payload' } }, () => decisionD))
  assert.equal(outD, decisionD, '缺 session 时不得追加目录')
  assert.equal(catalogsOf(outD).length, 0)
  assert.equal(hook.isDegraded(), true, '缺 session 应标记为降级')
  assert.equal(audits.filter((line) => line.includes('surface unavailable')).length, 1, '降级只记一次审计')
  const outE = await mustNotThrow('再次缺 session', () => hook.listener({ agent: { id: 'r4-payload' } }, () => ({ messages: [] })))
  assert.equal(catalogsOf(outE).length, 0)
  assert.equal(audits.filter((line) => line.includes('surface unavailable')).length, 1, '重复降级不得刷审计')
})

/* -------------------------------------------------------------------------- */
/* 9 并发命中与注册表增长：无脏条目、条目数恒定、序列化有界                     */
/* -------------------------------------------------------------------------- */
await check('9 同一 sessionId 并发命中 + 128 会话上限 + 300 轮增长：无脏条目、条目数恒定、内存有界', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const alpha = createSkill(dataDir, draftSkill({ slug: 'r4-con-a', body: '# 何时用\n并发 A\n\n## 做法\n- A1\n' }))
  const alphaBody = readSkillBySlug(dataDir, alpha.slug).body
  const changedBody = '# 何时用\n并发 A 改过\n'

  // 9a 同一 sessionId 并行三次命中同一 slug（第三次正文变了）：注册表只留一条、计数单调、指纹取最后一次。
  const session = { seq: 10, surface: { nodes: [] } }
  const parallel = await Promise.all([
    Promise.resolve().then(() => hit('r4-con', session, alpha.slug, alphaBody, new Set())),
    Promise.resolve().then(() => hit('r4-con', session, alpha.slug, alphaBody, new Set())),
    Promise.resolve().then(() => hit('r4-con', session, alpha.slug, changedBody, new Set())),
  ])
  assert.deepEqual(parallel.map((item) => item.state), ['first', 'regive', 'regive'])
  const conState = skillSessionOf('r4-con')
  assert.equal(conState.skills.size, 1, '同一 slug 并发只能有一条注册表条目')
  const conEntry = conState.skills.get(alpha.slug)
  assert.deepEqual(
    Object.keys(conEntry).sort(),
    ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn'],
    '注册表条目字段必须固定（不得混入正文/脏字段）',
  )
  assert.equal(conEntry.giveCount, 3, 'giveCount 按命中次数单调累加')
  assert.equal(conEntry.bodyHash, bodyHashOf(changedBody), 'bodyHash 取最后一次命中的正文')
  assert.equal(conEntry.chars, changedBody.length)
  assert.equal(conEntry.givenAt, 10, 'givenAt 是命中时的 session.seq')
  assert.ok(Number.isSafeInteger(conEntry.givenAt))
  assert.ok(!JSON.stringify(conEntry).includes('NaN'), '并发不得写出 NaN')

  // 9b maxGiven=1 时并行命中两个技能：只留最后一条，没有孤儿条目；被淘汰的技能再命中重走 first。
  resetSkillSessions()
  const beta = createSkill(dataDir, draftSkill({ slug: 'r4-con-b', body: '# 何时用\n并发 B\n' }))
  const betaBody = readSkillBySlug(dataDir, beta.slug).body
  const sessionB = { seq: 20, surface: { nodes: [] } }
  await Promise.all([
    Promise.resolve().then(() => skillGiveDecision({ sessionId: 'r4-con-cap', session: sessionB, slug: alpha.slug, body: alphaBody, visible: new Set(), maxGiven: 1 })),
    Promise.resolve().then(() => skillGiveDecision({ sessionId: 'r4-con-cap', session: sessionB, slug: beta.slug, body: betaBody, visible: new Set(), maxGiven: 1 })),
  ])
  const capState = skillSessionOf('r4-con-cap')
  assert.equal(capState.skills.size, 1, 'maxGiven=1 时并发后只能有一条')
  assert.deepEqual([...capState.skills.keys()], [beta.slug], '最后写入的技能保留')
  const evictedHit = skillGiveDecision({ sessionId: 'r4-con-cap', session: { seq: 22, surface: { nodes: [] } }, slug: alpha.slug, body: alphaBody, visible: new Set(), maxGiven: 1 })
  assert.equal(evictedHit.state, 'first', '被淘汰的技能再命中必须重走首给')

  // 9c 单进程 128 会话上限：200 个会话后只留最近 128 个，最老的被淘汰（再命中判 first，不复活旧目录）。
  resetSkillSessions()
  for (let index = 0; index < 200; index += 1) {
    hit(`cap-${index}`, { seq: 10 + index, surface: { nodes: [] } }, 'cap-skill', `# 何时用\n会话 ${index}\n`, new Set())
  }
  assert.equal(skillSessionRegistry.size, 128, `会话上限 128，实际 ${skillSessionRegistry.size}`)
  const cappedSessions = skillSessionRegistry.size
  assert.equal(skillSessionRegistry.has('cap-0'), false, '最老的会话应被淘汰')
  assert.equal(skillSessionRegistry.has('cap-199'), true, '最新的会话应保留')
  const oldestAgain = hit('cap-0', { seq: 5, surface: { nodes: [] } }, 'cap-skill', '# 何时用\n会话 0\n', new Set())
  assert.equal(oldestAgain.state, 'first', '被淘汰会话的注册表信息已丢，再命中必须判 first')
  assert.ok(skillSessionRegistry.size <= 128, '淘汰会话后总量仍不得超上限')

  // 9d 300 轮 × 6 技能（各自 200KB 正文）：条目数封顶 5、注册表不存正文、序列化与堆增量有界。
  resetSkillSessions()
  const roundBodies = []
  for (let index = 0; index < 6; index += 1) {
    const made = createSkill(dataDir, draftSkill({ slug: `r4-round-${index}`, body: `# 何时用\n第 ${index} 个\n\n## 做法\n${'B'.repeat(200 * 1024)}` }))
    roundBodies.push({ slug: made.slug, body: readSkillBySlug(dataDir, made.slug).body })
  }
  const heapBefore = process.memoryUsage().heapUsed
  const sizes = []
  let seq = 1000
  for (let round = 0; round < 300; round += 1) {
    const item = roundBodies[round % roundBodies.length]
    hit('r4-rounds', { seq, surface: { nodes: [seq - 1] } }, item.slug, item.body, new Set([seq - 1]))
    seq += 1
    if (round < 6 || round === 299) sizes.push(skillSessionOf('r4-rounds').skills.size)
  }
  const heapAfter = process.memoryUsage().heapUsed
  const roundsState = skillSessionOf('r4-rounds')
  assert.equal(roundsState.skills.size, 5, '单会话条目数封顶 maxGiven=5')
  assert.equal(skillSessionRegistry.size, 1, '只应有一个会话桶')
  assert.ok(sizes.every((size) => size <= 5), `每轮后条目数都不得超 5，实际 ${sizes.join(',')}`)
  assert.equal(sizes[sizes.length - 1], 5, '300 轮后仍是 5 条（不随轮次增长）')
  const serialized = JSON.stringify([...roundsState.skills.entries()])
  assert.ok(serialized.length <= 4096, `注册表序列化必须有界，实际 ${serialized.length}`)
  assert.ok(!serialized.includes('B'.repeat(64)), '注册表不得存正文')
  assert.ok(!serialized.includes('NaN'), '注册表不得含 NaN')
  const heapDelta = heapAfter - heapBefore
  assert.ok(heapDelta < 64 * 1024 * 1024, `300 轮堆增量必须远小于正文总量，实际 ${(heapDelta / 1048576).toFixed(1)}MB`)
  console.log(`       实测：300 轮后条目 ${roundsState.skills.size} 条、注册表序列化 ${serialized.length} 字、堆增量 ${(heapDelta / 1048576).toFixed(1)}MB；200 会话时桶数封顶 ${cappedSessions}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
