/**
 * 迭代 R8 · 健壮性（第八轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录/补发）。
 *
 * 与既有七轮健壮性测试的换位说明（避免「改名重跑」；R1=iter-robust，R2..R7=iter-r2..r7-robust）：
 * - ① `.exp` 只读：R4 打整个 dataDir 只读（createSkill + engram_recall），R7 打 skills 根只读；
 *   本轮把「写入口覆盖面」补全：createSkill 新建/更新、attachSkillFiles、applySkillOutcome 四类写入口
 *   在 `.exp` 只读下都要受控失败，且按**字节**核对既有 SKILL.md/skill.json 没被改、无 .tmp/锁残留，
 *   恢复权限后四类写入口立即恢复；
 * - ② 只有 skill.json 没有 SKILL.md：R7 只验证「写路径保住账本」；本轮加**目录投影**一侧：
 *   技能正文消失后注册表里仍记着它，下一步必须发「整份替换」目录（条目收缩），重新 createSkill
 *   恢复后必须再发回两条例目，且 confidence 不被冲掉；
 * - ③ skill.json 内容损坏 JSON：R2/R3/R6 打的是经验分片/整库 JSON 损坏；本轮打**技能账本**：
 *   读路径降级、validateAllSkills 能诊断、engram_recall/目录投影照常；再验「引擎写回修复后诊断标记必须消失」；
 * - ④ 技能名 >200 字：新角度。slug 派生、落盘/读回、目录条目、复用回执都要有界；
 * - ⑤ 并发 createSkill 同名竞态：R2/R3/R4/R6/R7 的并发都在同进程工具入口/pre-step；本轮用**两个独立
 *   node 子进程**同时 createSkill 同一 slug，验锁的跨进程互斥与最终单目录/单账本完整性；
 * - ⑥ pre-step 的 decision.messages 为 undefined：R3 打过非数组值（null/'x'/{}）；本轮补**缺键**、
 *   **undefined**、**冻结对象**三种，且验原 decision 不被改写、其它字段保真、目录落盘后不重复发；
 * - ⑦ surface.nodes 是 Set 而非数组：R3 已确认 hook 降级；本轮补**工具入口**的方向安全：
 *   形状不对时 engram_recall 只能给全文（regive/surface-unavailable），绝不允许判复用；
 * - ⑧ givenAt 大于当前 seq（时间戳倒流）：新角度。伪造注册表条目 givenAt=50、当前 seq=12 且可见面
 *   也谎报含 50 时，三态判定不得假复用；重给后注册表里的 givenAt 必须落回当前 seq 内。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》
 * §3.1（注册表纯内存/方向安全：宁可多给一次全文）、§3.2（目录消息/空清单）、§3.3（可见面反扫与补发）、
 * §3.4（三态与 ≤400 字回执、givenAt 语义）、§3.5（重取入口）、§3.6（usage 旁路记账）、
 * §7.1（健壮性：异常与边界）、§8（回滚/风险）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死（不为变绿放宽）。
 * Run: node kernel/tests/iter-r8-robust.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  META_FILENAME,
  SESSION_CATALOG_KIND,
  SKILL_FILENAME,
  applySkillOutcome,
  assertSafeSlug,
  attachSkillFiles,
  bodyHashOf,
  catalogHistoryOf,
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
  validateAllSkills,
} from '../skills.js'
import { buildTools } from '../tools.js'
import { readUsage } from '../store.js'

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

const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r8-${tag}-`))
const newDataDir = () => path.join(newWorkDir('robust'), '.exp')

const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第八轮健壮性用例时。',
  '',
  '## 做法',
  '- 先读正文再动手',
  marker,
  '',
  '## 避免',
  '- 别从回执猜步骤',
  '',
].join('\n')

const draftSkill = (over = {}) => ({
  slug: 'r8-alpha',
  name: '第八轮健壮性技能',
  description: '第八轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r8'],
  derivedFrom: ['ex_r8'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: bodyWithAnchors('r8 正文'),
  ...over,
})

const isCatalog = (message) => message !== null
  && message !== undefined
  && message.source !== null
  && message.source !== undefined
  && message.source.kind === SESSION_CATALOG_KIND

const catalogsOf = (out) => (out !== null && out !== undefined && Array.isArray(out.messages) ? out.messages : []).filter(isCatalog)

const toolByName = (tools, name) => tools.find((tool) => tool.name === name)
const hostExec = (sessionId, session) => ({ agent: { id: sessionId, session } })

/**
 * 一段最小可信会话：seq 从 initialSeq 起，0..initialSeq-1 填噪声事件（反扫遇到空洞会提前 break，
 * 所以不能只放目录事件）；surface.nodes 同步维护；append 模拟宿主提交一条事件。
 */
function makeFakeSession(initialSeq = 0) {
  const events = []
  for (let index = 0; index < initialSeq; index += 1) events[index] = { seq: index, type: 'noise', data: {} }
  const session = {
    seq: initialSeq,
    surface: { nodes: Array.from({ length: initialSeq }, (_, index) => index) },
    header: { cwd: '' },
    eventAt(index) { return events[index] },
  }
  const committed = new Set()
  const append = (event) => {
    const seq = session.seq
    events[seq] = { seq, ...event }
    session.seq = seq + 1
    if (!session.surface.nodes.includes(seq)) session.surface.nodes.push(seq)
    return events[seq]
  }
  /** 宿主把 hook 追加的目录消息落进日志（seq = 当时 session.seq），并保持在可见面。 */
  const commitCatalogs = (out) => {
    for (const message of Array.isArray(out && out.messages) ? out.messages : []) {
      if (!isCatalog(message) || committed.has(message.id)) continue
      committed.add(message.id)
      append({ type: 'user/message', data: { source: message.source, role: message.role } })
    }
  }
  return { session, events, append, commitCatalogs }
}

/** 跑一次 pre-step，并把 hook 追加的目录消息「落盘」进伪造会话。 */
async function runPreStep(sessionId, harness, hook, decision = { messages: [] }) {
  const out = await mustNotThrow(`pre-step(${sessionId})`, () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => decision))
  harness.commitCatalogs(out)
  return out
}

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
  const probe = path.join(dir, '.r8-write-probe')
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
/* 1 ① .exp 只读：四类写入口受控失败、无半成品；读/目录照常；恢复后写回          */
/* -------------------------------------------------------------------------- */
await check('1 .exp 只读：createSkill 新建/更新、attach、outcome 四类写入口受控失败，字节不变无残留，恢复后写回', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r8-ro', body: bodyWithAnchors('只读前正文 R8-RO') }))
  const skillDir = path.join(skillsRootOf(dataDir), made.slug)
  const skillFile = path.join(skillDir, SKILL_FILENAME)
  const metaFile = path.join(skillDir, META_FILENAME)
  const beforeSkill = fs.readFileSync(skillFile)
  const beforeMeta = fs.readFileSync(metaFile)
  const body = readSkillBySlug(dataDir, made.slug).body
  assert.ok(body.includes('R8-RO'), '前置：技能要能被读回')

  // 注册表先有命中，供只读下的目录投影断言。
  const harness = makeFakeSession(10)
  skillGiveDecision({ sessionId: 'r8-ro-s', session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })
  harness.append({ type: 'tool/result', data: { tool: 'engram_recall' } })

  // 附件源文件放在 dataDir 外，排除「源文件读不到」的干扰。
  const sourceFile = path.join(path.dirname(dataDir), 'r8-attach.py')
  fs.writeFileSync(sourceFile, 'print("r8")\n', 'utf8')

  setDirReadOnly(dataDir)
  try {
    assert.equal(writeIsBlocked(dataDir), true, '前置：.exp 的只读必须真的生效（否则本用例不成立）')

    // 读路径、列库、目录投影都不该受「不能写」影响。
    assert.deepEqual(noThrow('只读下 listSkills', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])
    assert.equal(noThrow('只读下 readSkillBySlug', () => readSkillBySlug(dataDir, made.slug)).body, body)
    const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
    const out = await mustNotThrow('只读下 pre-step', () => hook.listener({ agent: { id: 'r8-ro-s', session: harness.session } }, () => ({ messages: [] })))
    const catalogs = catalogsOf(out)
    assert.equal(catalogs.length, 1, '.exp 只读仍要能发目录（投影只读文件）')
    assert.equal(catalogs[0].source.entries[0].name, `engram:${made.slug}`)

    // 四类写入口：必须是受控错误（可识别 code + 可读消息），不是静默成功。
    const createError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r8-ro-new' })))
    assert.ok(createError instanceof Error, '只读下 createSkill（新建）必须抛 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(createError.code)), `新建错误码应可识别，实际 ${createError && createError.code}`)
    assert.ok(String(createError.message).length > 0, '新建错误要有可读消息')
    assert.equal(fs.existsSync(path.join(skillsRootOf(dataDir), 'r8-ro-new')), false, '新建失败不得留半成品目录')

    const updateError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: made.slug, body: bodyWithAnchors('只读下不该写进去') })))
    assert.ok(updateError instanceof Error, '只读下 createSkill（更新）必须抛 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(updateError.code)), `更新错误码应可识别，实际 ${updateError && updateError.code}`)

    const attachError = catchErrorOf(() => attachSkillFiles(dataDir, made.slug, [sourceFile]))
    assert.ok(attachError instanceof Error, '只读下 attachSkillFiles 必须抛 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(attachError.code)), `attach 错误码应可识别，实际 ${attachError && attachError.code}`)

    const outcomeError = catchErrorOf(() => applySkillOutcome(dataDir, made.slug, 'helped'))
    assert.ok(outcomeError instanceof Error, '只读下 applySkillOutcome 必须抛 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(outcomeError.code)), `outcome 错误码应可识别，实际 ${outcomeError && outcomeError.code}`)

    // 不留下半成品：既有文件按字节不变，没有 .tmp、锁、scripts 目录。
    assert.deepEqual(fs.readFileSync(skillFile), beforeSkill, '失败不得改动已有 SKILL.md 的任何一个字节')
    assert.deepEqual(fs.readFileSync(metaFile), beforeMeta, '失败不得改动已有 skill.json 的任何一个字节')
    assert.deepEqual(fs.readdirSync(skillDir).filter((name) => name.includes('.tmp')), [], '失败不得残留 .tmp')
    assert.equal(fs.existsSync(path.join(skillDir, 'scripts')), false, 'attach 失败不得建出 scripts 目录')
    const locksDir = path.join(dataDir, '.locks')
    assert.deepEqual(fs.existsSync(locksDir) ? fs.readdirSync(locksDir) : [], [], '失败不得残留技能锁')
    assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '失败不得残留 store 锁')
    console.log(`       实测：create=${createError.code} update=${updateError.code} attach=${attachError.code} outcome=${outcomeError.code}，只读下目录仍发 ${catalogs.length} 条`)
  } finally {
    setDirWritable(dataDir)
  }

  // 恢复权限后四类写入口必须立即恢复（不能停在降级状态）。
  const recovered = noThrow('恢复权限后更新技能', () => createSkill(dataDir, draftSkill({ slug: made.slug, body: bodyWithAnchors('恢复后的正文 R8-BACK') })))
  assert.equal(recovered.action, 'updated')
  assert.ok(noThrow('恢复后读新正文', () => readSkillBySlug(dataDir, made.slug)).body.includes('R8-BACK'))
  const feedback = noThrow('恢复权限后用后反馈', () => applySkillOutcome(dataDir, made.slug, 'helped'))
  assert.equal(feedback.action, 'feedback')
  assert.equal(noThrow('恢复后读账本', () => readSkillBySlug(dataDir, made.slug)).meta.confidence.uses, 1)
})

/* -------------------------------------------------------------------------- */
/* 2 ② 只有 skill.json 没有 SKILL.md：目录收缩补发、恢复后再补回、账本保留      */
/* -------------------------------------------------------------------------- */
await check('2 只有 skill.json 没有 SKILL.md：列表/取正文按不存在处理；目录发整份替换并收缩，恢复后再补回且账本保留', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slugA = 'r8-orphan-a'
  const slugB = 'r8-orphan-b'
  createSkill(dataDir, draftSkill({ slug: slugA, name: '孤儿技能 A', description: '孤儿 A 的描述', body: bodyWithAnchors('A 正文') }))
  createSkill(dataDir, draftSkill({ slug: slugB, name: '孤儿技能 B', description: '孤儿 B 的描述', body: bodyWithAnchors('B 正文') }))
  applySkillOutcome(dataDir, slugA, 'helped')
  applySkillOutcome(dataDir, slugA, 'hurt')
  assert.deepEqual(
    { uses: readSkillBySlug(dataDir, slugA).meta.confidence.uses, helped: readSkillBySlug(dataDir, slugA).meta.confidence.helped, hurt: readSkillBySlug(dataDir, slugA).meta.confidence.hurt },
    { uses: 2, helped: 1, hurt: 1 },
    '前置：账本要累积到 2 次',
  )

  const sessionId = 'r8-orphan-s'
  const harness = makeFakeSession(10)
  for (const slug of [slugA, slugB]) {
    const body = readSkillBySlug(dataDir, slug).body
    skillGiveDecision({ sessionId, session: harness.session, slug, body, visible: new Set(harness.session.surface.nodes) })
    harness.append({ type: 'tool/result', data: { tool: 'engram_recall' } })
  }
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })

  const first = await runPreStep(sessionId, harness, hook)
  const firstCatalogs = catalogsOf(first)
  assert.equal(firstCatalogs.length, 1, '首次 pre-step 要发一条目录')
  assert.equal(firstCatalogs[0].source.update, undefined, '首发目录不写 update 标记')
  assert.deepEqual(firstCatalogs[0].source.entries.map((entry) => entry.name), [`engram:${slugA}`, `engram:${slugB}`], '目录按 name 排序')

  // 删掉 A 的 SKILL.md（skill.json 保留）：正文消失，但注册表仍记着它。
  fs.rmSync(path.join(skillsRootOf(dataDir), slugA, SKILL_FILENAME))
  assert.equal(noThrow('缺 SKILL.md 时 readSkillBySlug', () => readSkillBySlug(dataDir, slugA)), null)
  assert.deepEqual(noThrow('缺 SKILL.md 时 listSkills', () => listSkills(dataDir)).map((item) => item.slug), [slugB], '缺 SKILL.md 的技能不出现在列表里，但不能抛')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  assert.deepEqual(
    noThrow('缺 SKILL.md 时 engram_recall', () => recall.execute({ skill: slugA }, hostExec('r8-orphan-tool', makeFakeSession(1).session))),
    { error: 'no-such-skill', tried: slugA },
    '缺 SKILL.md 时按不存在处理，不静默退回普通召回',
  )

  // 注册表里 A 仍在，但投影读不到正文 → 快照收缩，必须发「整份替换」目录。
  const second = await runPreStep(sessionId, harness, hook)
  const secondCatalogs = catalogsOf(second)
  assert.equal(secondCatalogs.length, 1, '条目变化要补发目录')
  assert.equal(secondCatalogs[0].source.update, true, '曾发过目录后再发必须是替换')
  assert.deepEqual(secondCatalogs[0].source.entries.map((entry) => entry.name), [`engram:${slugB}`], '目录条目必须随可见技能收缩')
  assert.equal(secondCatalogs[0].source.entries.length, secondCatalogs[0].source.bodyHashes.length, 'bodyHashes 与条目同序同长')
  const replacementText = secondCatalogs[0].content[0].text
  assert.ok(replacementText.includes('经验库技能清单已更新'), '替换目录要明说清单已更新')
  assert.ok(replacementText.includes('只用这份'), '替换目录要明说只用这份')

  // 用 createSkill 恢复 A（只剩账本 → 判 updated，不能把 confidence 冲回默认）。
  const restored = noThrow('恢复 A', () => createSkill(dataDir, draftSkill({ slug: slugA, name: '孤儿技能 A', description: '孤儿 A 的描述', body: bodyWithAnchors('A 恢复后的正文 R8-ORPHAN-BACK') })))
  assert.equal(restored.action, 'updated', '只剩账本时再写必须判 updated')
  const back = readSkillBySlug(dataDir, slugA)
  assert.ok(back !== null && back.body.includes('R8-ORPHAN-BACK'))
  assert.deepEqual(
    { uses: back.meta.confidence.uses, helped: back.meta.confidence.helped, hurt: back.meta.confidence.hurt },
    { uses: 2, helped: 1, hurt: 1 },
    '恢复正文不得冲掉累积账本',
  )
  assert.deepEqual(noThrow('恢复后 validateAllSkills', () => validateAllSkills(dataDir)), [], '恢复后技能健康检查必须干净')

  const third = await runPreStep(sessionId, harness, hook)
  const thirdCatalogs = catalogsOf(third)
  assert.equal(thirdCatalogs.length, 1, '技能恢复后要再补发目录')
  assert.equal(thirdCatalogs[0].source.update, true)
  assert.deepEqual(thirdCatalogs[0].source.entries.map((entry) => entry.name), [`engram:${slugA}`, `engram:${slugB}`], '恢复后条目要补回来')
})

/* -------------------------------------------------------------------------- */
/* 3 ③ skill.json 内容损坏 JSON：诊断/读穿透，引擎写回修复后标记必须消失          */
/* -------------------------------------------------------------------------- */
await check('3 skill.json 损坏 JSON：读路径降级不崩、能诊断、正文与目录照常；修复写回后 corrupt 标记与健康问题必须消失', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slug = 'r8-corrupt'
  const made = createSkill(dataDir, draftSkill({ slug, body: bodyWithAnchors('R8-CORRUPT-BODY') }))
  const metaFile = path.join(skillsRootOf(dataDir), slug, META_FILENAME)
  fs.writeFileSync(metaFile, '{ "confidence": { "uses": 7, ', 'utf8')

  // 读路径：正文可用、账本按默认值显示、但必须打上「损坏」标记；列表/校验都不能抛。
  const corruptRead = noThrow('读损坏账本', () => readSkillBySlug(dataDir, slug))
  assert.ok(corruptRead !== null, '账本坏了但 SKILL.md 在，技能本身仍要可读')
  assert.ok(corruptRead.body.includes('R8-CORRUPT-BODY'), '正文不得因账本损坏而丢')
  assert.equal(corruptRead.meta.corrupt, true, '损坏账本必须带 corrupt 标记')
  assert.equal(typeof corruptRead.meta.metaError, 'string', '损坏账本必须带可读诊断')
  assert.match(corruptRead.meta.metaError, /账本损坏/)
  assert.equal(corruptRead.meta.confidence.uses, 0, '损坏时按默认账本显示（计数无法恢复）')
  assert.deepEqual(noThrow('损坏账本下列库', () => listSkills(dataDir)).map((item) => item.slug), [slug], '坏账本不得把技能从列表里拖掉')
  const diagnosis = noThrow('损坏账本下 validateAllSkills', () => validateAllSkills(dataDir))
  assert.equal(diagnosis.length, 1, '健康检查要能报出损坏账本')
  assert.equal(diagnosis[0].slug, slug)
  assert.ok(diagnosis[0].problems.some((problem) => problem.includes('账本损坏')), '诊断文本要说明账本损坏')

  // 工具入口与目录投影：正文/缓存不依赖 skill.json，照常工作。
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const payload = noThrow('损坏账本下 engram_recall', () => recall.execute({ skill: slug }, hostExec('r8-corrupt-tool', makeFakeSession(1).session)))
  assert.equal(payload.mode, 'skill', '坏账本不得阻断技能正文')
  assert.ok(payload.skill.body.includes('R8-CORRUPT-BODY'))
  skillGiveDecision({ sessionId: 'r8-corrupt-s', session: { seq: 5 }, slug, body: corruptRead.body, visible: new Set([]) })
  const snapshot = catalogSnapshotOf(skillSessionOf('r8-corrupt-s'), dataDir)
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), [`engram:${slug}`], '坏账本不得让目录条目消失')

  // 引擎写回修复：createSkill 重写 SKILL.md 与 skill.json 后，旧损坏标记必须清掉。
  const repaired = noThrow('createSkill 修复损坏账本', () => createSkill(dataDir, draftSkill({ slug, body: bodyWithAnchors('R8-REPAIRED-BODY') })))
  assert.equal(repaired.action, 'updated', '已有技能（坏账本）再写应判 updated')
  const raw = fs.readFileSync(metaFile, 'utf8')
  const parsed = JSON.parse(raw)
  assert.equal(parsed.confidence.uses, 0, '新账本从默认计数开始（损坏的计数不可恢复）')
  assert.deepEqual(fs.readdirSync(path.join(skillsRootOf(dataDir), slug)).filter((name) => name.includes('.tmp')), [], '修复写回不得残留 .tmp')
  const afterWrite = readSkillBySlug(dataDir, slug)
  assert.ok(afterWrite.body.includes('R8-REPAIRED-BODY'), '修复后正文必须更新')

  // 用后反馈也是「引擎写回」：同样不允许把 corrupt 标记带进新快照。
  applySkillOutcome(dataDir, slug, 'helped')
  const afterOutcome = readSkillBySlug(dataDir, slug)
  const healthAfter = validateAllSkills(dataDir)
  console.log(`       实测：损坏读 corrupt=${String(corruptRead.meta.corrupt)}；createSkill 修复后 corrupt=${String(afterWrite.meta.corrupt)}；applySkillOutcome 后 corrupt=${String(afterOutcome.meta.corrupt)}；validate=${JSON.stringify(healthAfter)}`)
  assert.notEqual(afterWrite.meta.corrupt, true, '引擎写回修复后不得继续保留 corrupt=true（否则技能永远显示账本损坏）')
  assert.notEqual(afterOutcome.meta.corrupt, true, '用后反馈写回后同样不得保留 corrupt=true')
  assert.deepEqual(healthAfter, [], '修复后的技能健康检查必须干净（否则 validateAllSkills 永远报警）')
  assert.notEqual(parsed.corrupt, true, '修复后的 skill.json 不得把 corrupt 标记写进磁盘')
})

/* -------------------------------------------------------------------------- */
/* 4 ④ 技能名 >200 字：slug/落盘/目录/回执全部有界                             */
/* -------------------------------------------------------------------------- */
await check('4 技能名 300 字：slug 仍合法有界、名字落盘读回一致、目录条目与复用回执有界', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const longName = '超长技能名'.repeat(60)
  assert.ok(longName.length > 200, '前置：技能名必须超过 200 字')
  const made = noThrow('300 字技能名 createSkill', () => createSkill(dataDir, {
    name: longName,
    description: '描述'.repeat(200),
    body: bodyWithAnchors('长名字技能正文 R8-LONG'),
  }))
  assert.ok(made.slug.length > 0 && made.slug.length <= 64, `派生 slug 必须非空且 ≤64，实际 ${made.slug.length}`)
  assert.doesNotThrow(() => assertSafeSlug(made.slug), '派生 slug 必须通过 assertSafeSlug（不能靠超长名字绕过路径规则）')
  const stored = noThrow('读长名字技能', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(stored !== null, '长名字技能必须能读回')
  assert.equal(stored.name, longName, '名字原样落盘读回（静默截断会让用户找不到）')
  assert.ok(stored.body.includes('R8-LONG'))
  assert.deepEqual(noThrow('长名字下列库', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])

  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = { seq: 10, surface: { nodes: [] }, eventAt: () => undefined }
  const exec = hostExec('r8-long-s', session)
  const first = noThrow('长名字首给', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(first.mode, 'skill')
  assert.ok(first.skill.body.includes('R8-LONG'))
  assert.ok(JSON.stringify(first).length < 40000, `长名字首给 payload 必须有界，实际 ${JSON.stringify(first).length}`)
  session.seq = 12
  session.surface.nodes = [10, 11]
  const second = noThrow('长名字复用', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(second.mode, 'skill-reuse', '正文没变且结果可见时必须复用')
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  assert.ok(String(second.reused.skillFile).endsWith('SKILL.md'), '超长路径只留尾部也必须仍指向 SKILL.md')

  const snapshot = catalogSnapshotOf(skillSessionOf('r8-long-s'), dataDir)
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), [`engram:${made.slug}`], '目录条目名用 slug，不随名字无限变长')
  assert.ok(snapshot.entries[0].description.length <= 300, `目录描述必须截断到 300，实际 ${snapshot.entries[0].description.length}`)
  assert.equal(snapshot.bodyHashes.length, 1)

  const updated = noThrow('长名字再更新', () => createSkill(dataDir, { name: longName, description: '新描述', body: bodyWithAnchors('R8-LONG-BACK') }))
  assert.equal(updated.action, 'updated')
  assert.equal(readSkillBySlug(dataDir, made.slug).name, longName, '更新后长名字仍原样保留')
  assert.ok(readSkillBySlug(dataDir, made.slug).body.includes('R8-LONG-BACK'))
})

/* -------------------------------------------------------------------------- */
/* 5 ⑤ 两个独立进程并发 createSkill 同名：锁互斥、最终单目录单账本               */
/* -------------------------------------------------------------------------- */
await check('5 两个独立 node 进程并发 createSkill 同名：至多一个 busy、至多一份目录/账本，无 .tmp/锁残留', async () => {
  resetSkillSessions()
  const workDir = newWorkDir('race')
  const dataDir = path.join(workDir, '.exp')
  const workerFile = path.join(workDir, 'worker.mjs')
  const skillsUrl = new URL('../skills.js', import.meta.url).href
  const workerSource = [
    "import fs from 'node:fs'",
    `import { createSkill } from ${JSON.stringify(skillsUrl)}`,
    "const [dataDir, outFile, marker] = process.argv.slice(2)",
    'try {',
    "  const made = createSkill(dataDir, { slug: 'r8-race', name: '并发竞态技能', description: 'concurrent createSkill', body: '# 何时用\\nrace\\n\\n## 做法\\n- ' + marker + '\\n' })",
    "  fs.writeFileSync(outFile, JSON.stringify({ ok: true, action: made.action, slug: made.slug }), 'utf8')",
    '} catch (error) {',
    "  fs.writeFileSync(outFile, JSON.stringify({ ok: false, name: error && error.name, code: error && error.code, message: String(error && error.message) }), 'utf8')",
    '}',
    '',
  ].join('\n')
  fs.writeFileSync(workerFile, workerSource, 'utf8')

  const outA = path.join(workDir, 'out-a.json')
  const outB = path.join(workDir, 'out-b.json')
  const runWorker = (outFile, marker) => new Promise((resolve) => {
    const child = spawn(process.execPath, [workerFile, dataDir, outFile, marker], { stdio: 'ignore', windowsHide: true })
    child.on('error', (error) => resolve({ spawnError: error }))
    child.on('close', (code) => resolve({ code }))
  })
  const results = await mustNotThrow('两个子进程并发 createSkill', () => Promise.all([
    runWorker(outA, 'RACE-ONE'),
    runWorker(outB, 'RACE-TWO'),
  ]))
  assert.equal(results[0].spawnError, undefined, '子进程 A 必须能启动')
  assert.equal(results[1].spawnError, undefined, '子进程 B 必须能启动')
  assert.equal(results[0].code, 0, '子进程 A 必须正常退出')
  assert.equal(results[1].code, 0, '子进程 B 必须正常退出')
  const outcomes = [outA, outB].map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))
  assert.ok(outcomes.some((outcome) => outcome.ok === true), '同名并发至少有一方必须成功，不能两边都被 busy 挡掉')
  for (const outcome of outcomes.filter((item) => item.ok !== true)) {
    assert.match(String(outcome.message), /正在被另一个进程写入/, '失败方必须是可识别的「并发写入」受控错误')
  }

  // 最终磁盘状态：单目录、单账本、正文是其中一方的完整内容、无 .tmp/锁。
  const dirs = fs.readdirSync(skillsRootOf(dataDir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  assert.deepEqual(dirs, ['r8-race'], `同名并发只能留下一个技能目录，实际 ${JSON.stringify(dirs)}`)
  const finalSkill = noThrow('并发后读技能', () => readSkillBySlug(dataDir, 'r8-race'))
  assert.ok(finalSkill !== null, '并发后技能必须读得回')
  const markers = ['RACE-ONE', 'RACE-TWO'].filter((marker) => finalSkill.body.includes(marker))
  assert.equal(markers.length, 1, `最终正文必须是其中一方的完整内容，实际命中 ${JSON.stringify(markers)}`)
  const metaRaw = fs.readFileSync(path.join(skillsRootOf(dataDir), 'r8-race', META_FILENAME), 'utf8')
  assert.doesNotThrow(() => JSON.parse(metaRaw), '并发后 skill.json 必须仍是合法 JSON')
  assert.deepEqual(fs.readdirSync(path.join(skillsRootOf(dataDir), 'r8-race')).filter((name) => name.includes('.tmp')), [], '并发后不得残留 .tmp')
  const locksDir = path.join(dataDir, '.locks')
  assert.deepEqual(fs.existsSync(locksDir) ? fs.readdirSync(locksDir) : [], [], '并发后不得残留技能锁')
  assert.deepEqual(noThrow('并发后列库', () => listSkills(dataDir)).map((item) => item.slug), ['r8-race'], '并发后列表里只能有一个同名技能')

  // 竞态结束后普通写路径必须照常（锁没有卡死）。
  const after = noThrow('竞态后再写', () => createSkill(dataDir, { slug: 'r8-race', name: '并发竞态技能', description: 'after race', body: bodyWithAnchors('RACE-AFTER') }))
  assert.equal(after.action, 'updated')
  assert.ok(readSkillBySlug(dataDir, 'r8-race').body.includes('RACE-AFTER'))
})

/* -------------------------------------------------------------------------- */
/* 6 ⑥ decision.messages 为 undefined：缺键/undefined/冻结对象都不崩，原对象不变   */
/* -------------------------------------------------------------------------- */
await check('6 decision.messages 为 undefined（缺键/显式 undefined/冻结对象）：不抛、追加一条目录、原 decision 与其它字段保真、落盘后不重发', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r8-msgs' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const variants = [
    { label: '缺 messages 键', make: () => ({ kind: 'continue' }) },
    { label: 'messages 显式 undefined', make: () => ({ messages: undefined, toolCalls: [{ id: 'keep-1' }] }) },
    { label: '冻结对象', make: () => Object.freeze({ messages: undefined, kind: 'continue', toolCalls: [{ id: 'keep-2' }] }) },
  ]

  for (let index = 0; index < variants.length; index += 1) {
    const variant = variants[index]
    const sessionId = `r8-msgs-${index}`
    const harness = makeFakeSession(8)
    const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
    skillGiveDecision({ sessionId, session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })
    harness.append({ type: 'tool/result', data: { tool: 'engram_recall' } })

    const decision = variant.make()
    const out = await mustNotThrow(`${variant.label} 的 pre-step`, () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => decision))
    assert.ok(Array.isArray(out.messages), `${variant.label}：追加后 messages 必须是数组`)
    assert.equal(out.messages.length, 1, `${variant.label}：必须追加且只追加一条目录`)
    assert.ok(isCatalog(out.messages[0]), `${variant.label}：追加的必须是技能目录消息`)
    assert.equal(decision.messages, undefined, `${variant.label}：原 decision.messages 不得被改写`)
    if (decision.kind !== undefined) assert.equal(out.kind, decision.kind, `${variant.label}：decision.kind 必须原样保留`)
    if (decision.toolCalls !== undefined) {
      assert.deepEqual(out.toolCalls, decision.toolCalls, `${variant.label}：decision 的其它字段必须原样保留`)
    }

    // 宿主把目录落盘后，同样的 undefined 再跑一步：目录可见且 digest 一致 → 不得重复发。
    harness.commitCatalogs(out)
    const second = await mustNotThrow(`${variant.label} 的第二次 pre-step`, () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: undefined })))
    assert.equal(catalogsOf(second).length, 0, `${variant.label}：目录已可见时不得重复发`)
  }
})

/* -------------------------------------------------------------------------- */
/* 7 ⑦ surface.nodes 是 Set 而非数组：工具入口只能给全文，绝不假复用            */
/* -------------------------------------------------------------------------- */
await check('7 surface.nodes 是 Set：反扫降级、hook 原样放行，工具入口每次只给全文（regive/surface-unavailable），绝不判复用', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r8-set', body: bodyWithAnchors('R8-SET-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const nodesSet = new Set([3, 4])
  const history = noThrow('Set 反扫', () => catalogHistoryOf({ seq: 5, surface: { nodes: nodesSet }, eventAt: () => undefined }))
  assert.equal(history.available, false, 'nodes 非数组时可见面不可用，必须显式降级')

  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = { seq: 5, surface: { nodes: new Set([3, 4]) }, eventAt: () => undefined }
  const first = noThrow('Set 首命中', () => recall.execute({ skill: made.slug }, hostExec('r8-set-s', session)))
  assert.equal(first.mode, 'skill', 'nodes 是 Set 时不得给复用回执（方向安全：宁可多给全文）')
  assert.ok(first.skill.body.includes('R8-SET-BODY'))
  assert.deepEqual(first.give, { state: 'first', reason: 'first' }, '首次命中就是首给')

  session.seq = 7
  session.surface.nodes = new Set([5, 6])
  const second = noThrow('Set 再命中', () => recall.execute({ skill: made.slug }, hostExec('r8-set-s', session)))
  assert.equal(second.mode, 'skill', '可见面形状不对时第二次也只能给全文')
  assert.deepEqual(second.give, { state: 'regive', reason: 'surface-unavailable' }, '第二命中必须判 regive/surface-unavailable')
  const state = skillSessionOf('r8-set-s')
  const entry = state.skills.get(made.slug)
  assert.equal(entry.giveCount, 2, '两次都算重给')
  assert.equal(entry.reuses, 0, 'Set 形状下不得累加复用次数')
  assert.ok(Number.isSafeInteger(entry.givenAt), `givenAt 必须是安全整数，实际 ${String(entry.givenAt)}`)

  // hook：同一个 Set 会话必须降级放行，不能抛、不能追加目录。
  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })
  const decision = { messages: [{ id: 'keep' }] }
  const out = await mustNotThrow('Set 下 pre-step', () => hook.listener({ agent: { id: 'r8-set-s', session } }, () => decision))
  assert.equal(out, decision, '可见面不可用必须原样放行')
  assert.equal(out.messages.length, 1, '降级时不得追加目录')
  assert.equal(hook.isDegraded(), true, '降级要打标记')
  assert.ok(audits.some((line) => line.includes('degrade')), '降级要写审计')

  const rows = readUsage(dataDir, 20).filter((row) => row.session === sessionHashOf('r8-set-s'))
  assert.equal(rows.length, 2, '两次命中各记一行 usage')
  assert.equal(rows.every((row) => row.mode === 'skill'), true, 'Set 形状下不得记成 skill-reuse')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'regive'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'surface-unavailable'])
  assert.equal(skillSessionRegistry.get('r8-set-s').skills.get(made.slug).reuses, 0, '注册表必须是 0 复用')
})

/* -------------------------------------------------------------------------- */
/* 8 ⑧ givenAt 大于当前 seq（时间戳倒流）：不得假复用，重给后 givenAt 落回当前 seq  */
/* -------------------------------------------------------------------------- */
await check('8 givenAt=50 > 当前 seq=12：三态不得判复用（直接调用与工具入口），重给后 givenAt 必须落回当前 seq 内', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r8-future', body: bodyWithAnchors('R8-FUTURE-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const futureEntry = () => ({
    name: made.slug,
    turn: 3,
    chars: body.length,
    bodyHash: bodyHashOf(body),
    givenAt: 50,
    giveCount: 1,
    reuses: 0,
    lastReuseAt: null,
    anchors: skillAnchorsOf(body),
  })

  // 直接判定：注册表说 50 给过，当前 seq 才 12，可见面（谎报）也含 50。
  const directSession = { seq: 12, surface: { nodes: [50, 11] }, eventAt: () => undefined }
  skillSessionOf('r8-future-direct').skills.set(made.slug, futureEntry())
  const direct = noThrow('givenAt 倒流的直接判定', () => skillGiveDecision({
    sessionId: 'r8-future-direct',
    session: directSession,
    slug: made.slug,
    body,
    visible: new Set([50, 11]),
  }))

  // 工具入口：同一份伪造状态走 engram_recall，回执不得是 skill-reuse。
  const toolSession = { seq: 12, surface: { nodes: [50, 11] }, eventAt: () => undefined }
  skillSessionOf('r8-future-tool').skills.set(made.slug, futureEntry())
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const toolOut = noThrow('givenAt 倒流的工具入口', () => recall.execute({ skill: made.slug }, hostExec('r8-future-tool', toolSession)))

  console.log(`       实测：givenAt=50 > seq=12 → 直接判定 ${direct.state}/${direct.reason}；工具入口 ${toolOut.mode}${toolOut.give ? `/${toolOut.give.state}` : ''}`)
  assert.notEqual(direct.state, 'reuse', '时间戳倒流（givenAt > 当前 seq）不得判复用：结果不可能在可见面里')
  assert.equal(direct.state, 'regive', '倒流的唯一安全处理是重给全文')
  assert.ok(Number.isSafeInteger(direct.entry.givenAt) && direct.entry.givenAt <= 12, `重给后 givenAt 必须落回当前 seq 内，实际 ${String(direct.entry.givenAt)}`)
  assert.equal(toolOut.mode, 'skill', '工具入口在时间戳倒流时也只能给全文')
  assert.equal(toolOut.give && toolOut.give.state, 'regive', '工具入口必须判 regive')
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
