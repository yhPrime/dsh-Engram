/**
 * 迭代 R9 · 健壮性（第九轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录/补发）。
 *
 * 与既有八轮健壮性测试的换位说明（避免「改名重跑」；R1=iter-robust，R2..R8=iter-r2..r8-robust）：
 * 任务书给的 8 个角度在 R8 已按「同一标题」打过一轮，本轮**每个角度都换到 R8 没断言过的那一侧**：
 * - ① `.exp` 只读：R8 打整个 dataDir 只读（锁目录也写不了，失败发生在 `mkdir .locks`）。本轮把
 *   `.locks` 单独恢复可写，让**锁已拿到、写正文才失败**这条路径被真实走到：锁必须释放、现场按字节不变、
 *   恢复后立即成功（锁泄漏会表现为 2s 后 busy）。create/update/outcome/attach 四类写入口照测；
 * - ② 只有 skill.json 没有 SKILL.md：R8 的账本完整（2/1 计数保留）。本轮把**孤儿账本本身写坏**：
 *   读路径/列表/校验/取正文/目录投影都不能崩，目录要收缩；`createSkill` 恢复时判 `updated`、新账本
 *   从默认值开始且 `corrupt` 不残留，目录再补回；
 * - ③ skill.json 损坏 JSON：R8 打「语法非法 JSON」并修了 corrupt 标记永生。本轮打**合法 JSON 但不是
 *   账本对象**（`[]` / `"x"` / `123` / `true`）：readSkill 契约「存在但读不出来要挂 corrupt + 进健康检查」
 *   必须同样成立（`null` 是库里已支持的对照）；
 * - ④ 技能名 >200 字：R8 是 300 字纯中文。本轮换 1.95 万码元的 emoji/ZWJ 长名 + 含换行长名：
 *   slug 派生/落盘读回/目录描述/复用回执全部有界，描述截断不得切出孤立代理码元；
 * - ⑤ 并发 createSkill 同名：R8 是两个进程真并发（只覆盖到 created+updated）。本轮做**确定性锁争用**：
 *   新鲜外部锁 → 2s 超时给「正在被另一个进程写入」且**不删别人的锁**、不留技能目录；超过 stale
 *   窗口的锁 → 回收并成功，锁不残留；
 * - ⑥ decision.messages 为 undefined：R8 打缺键/显式 undefined/冻结。本轮加「decision 冻结 + 数组冻结 +
 *   数组里已有一条目录消息」：必须原位替换、不新增、不改原数组、其余消息同一引用；
 * - ⑦ surface.nodes 是 Set：R8 验了降级本身。本轮验**降级不粘死**：Set→数组后 hook 立即恢复发布、
 *   工具入口从「两次全文」恢复到可复用，且改写回数组后不重复发布；
 * - ⑧ givenAt 大于当前 seq：R8 修了 `givenAt` 上界。本轮把同一类「时间戳倒流」扩到**目录反扫锚点**
 *   `lastCatalogSeq > session.seq`：可见面里仍有同版目录时不得漏判、不得重复发一条「首发」目录；
 *   并复验 givenAt 倒流的五条分支（visible/load/body-changed/surface 不可用/关回执）都只给全文。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》
 * §3.1（注册表纯内存/方向安全）、§3.2（目录消息/空清单/两套文案）、§3.3（可见面反扫与补发、判在不在
 * 用 surface.nodes）、§3.4（三态与 ≤400 字回执、givenAt 语义）、§3.5（重取入口）、§3.6（usage 旁路记账）、
 * §7.1（健壮性：异常与边界）、§8（回滚/风险）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死（不为变绿放宽）。
 * Run: node kernel/tests/iter-r9-robust.test.mjs
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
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
  catalogDigestOf,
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

const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r9-${tag}-`))
const newDataDir = () => path.join(newWorkDir('robust'), '.exp')

const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第九轮健壮性用例时。',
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
  slug: 'r9-alpha',
  name: '第九轮健壮性技能',
  description: '第九轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r9'],
  derivedFrom: ['ex_r9'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: bodyWithAnchors('r9 正文'),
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

/** 孤立代理码元检测（截断点落在 emoji/ZWJ 中间时会出现）。 */
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u

/**
 * 一段最小可信会话：seq 从 initialSeq 起，0..initialSeq-1 填噪声事件（反扫遇到空洞会提前 break，
 * 所以不能只放目录事件）；surface.nodes 同步维护；append 模拟宿主提交一条事件。
 * options.nodesSet=true 时把可见面换成 Set（⑦ 用）。
 */
function makeFakeSession(initialSeq = 0, options = {}) {
  const events = []
  for (let index = 0; index < initialSeq; index += 1) events[index] = { seq: index, type: 'noise', data: {} }
  const session = {
    seq: initialSeq,
    surface: { nodes: Array.from({ length: initialSeq }, (_, index) => index) },
    header: { cwd: '' },
    eventAt(index) { return events[index] },
  }
  if (options.nodesSet === true) session.surface.nodes = new Set(session.surface.nodes)
  const committed = new Set()
  const append = (event) => {
    const seq = session.seq
    events[seq] = { seq, ...event }
    session.seq = seq + 1
    const nodes = session.surface.nodes
    if (Array.isArray(nodes)) {
      if (!nodes.includes(seq)) nodes.push(seq)
    } else if (nodes !== null && nodes !== undefined && typeof nodes.add === 'function') {
      nodes.add(seq)
    }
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
  const probe = path.join(dir, `.r9-write-probe-${process.pid}`)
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
/* 1 ① .exp 只读 + .locks 可写：锁已拿到、写正文才失败 → 锁必须释放                 */
/* -------------------------------------------------------------------------- */
await check('1 .exp 只读但 .locks 可写：四类写入口在锁内受控失败、锁不残留、字节不变，恢复后立即成功', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r9-ro', body: bodyWithAnchors('只读前正文 R9-RO') }))
  const skillDir = path.join(skillsRootOf(dataDir), made.slug)
  const skillFile = path.join(skillDir, SKILL_FILENAME)
  const metaFile = path.join(skillDir, META_FILENAME)
  const beforeSkill = fs.readFileSync(skillFile)
  const beforeMeta = fs.readFileSync(metaFile)
  const body = readSkillBySlug(dataDir, made.slug).body
  assert.ok(body.includes('R9-RO'), '前置：技能要能被读回')

  // .locks 先建出来并单独保留写权限：让「锁拿到、写正文失败」这条路径真的被执行。
  const locksDir = path.join(dataDir, '.locks')
  fs.mkdirSync(locksDir, { recursive: true })

  // 注册表先有命中，供只读下的目录投影断言。
  const harness = makeFakeSession(10)
  skillGiveDecision({ sessionId: 'r9-ro-s', session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })
  harness.append({ type: 'tool/result', data: { tool: 'engram_recall' } })

  // 附件源文件放在 dataDir 外，排除「源文件读不到」的干扰。
  const sourceFile = path.join(path.dirname(dataDir), 'r9-attach.py')
  fs.writeFileSync(sourceFile, 'print("r9")\n', 'utf8')

  setDirReadOnly(dataDir)
  // .locks 单独恢复可写：锁能拿到，失败点落在写 SKILL.md 上（R8 是整目录只读，失败在 mkdir .locks）。
  setDirWritable(locksDir)
  try {
    const skillBlocked = writeIsBlocked(skillDir)
    const locksBlocked = writeIsBlocked(locksDir)
    assert.equal(skillBlocked, true, '前置：技能目录只读必须真的生效（否则本用例不成立）')
    assert.equal(locksBlocked, false, '前置：.locks 必须可写（否则走不到锁内失败路径）')

    // 读路径、列库、目录投影都不该受「不能写」影响。
    assert.deepEqual(noThrow('只读下 listSkills', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])
    assert.equal(noThrow('只读下 readSkillBySlug', () => readSkillBySlug(dataDir, made.slug)).body, body)
    const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
    const out = await mustNotThrow('只读下 pre-step', () => hook.listener({ agent: { id: 'r9-ro-s', session: harness.session } }, () => ({ messages: [] })))
    const catalogs = catalogsOf(out)
    assert.equal(catalogs.length, 1, '.exp 只读仍要能发目录（投影只读文件）')
    assert.equal(catalogs[0].source.entries[0].name, `engram:${made.slug}`)

    // 四类写入口：必须是受控错误（可识别 code + 可读消息），不是静默成功。
    const createError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r9-ro-new' })))
    assert.ok(createError instanceof Error, '只读下 createSkill（新建）必须抛 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(createError.code)), `新建错误码应可识别，实际 ${createError && createError.code}`)
    assert.ok(String(createError.message).length > 0, '新建错误要有可读消息')
    assert.equal(fs.existsSync(path.join(skillsRootOf(dataDir), 'r9-ro-new')), false, '新建失败不得留半成品目录')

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
    // 关键新点：锁是在可写 .locks 里真拿到过的，失败路径必须自己释放；否则下一次写入会 busy 2s。
    assert.deepEqual(fs.readdirSync(locksDir), [], '锁内失败必须释放技能锁（不得留 .lock）')
    assert.equal(fs.existsSync(path.join(dataDir, 'exp-lib.json.lock')), false, '失败不得残留 store 锁')
    console.log(`       实测：create=${createError.code} update=${updateError.code} attach=${attachError.code} outcome=${outcomeError.code}，锁内失败后 .locks 为空`)
  } finally {
    setDirWritable(dataDir)
  }

  // 恢复权限后四类写入口必须立即恢复（锁若泄漏，这里会 2s 后抛 busy，而不是 updated）。
  const recovered = noThrow('恢复权限后更新技能', () => createSkill(dataDir, draftSkill({ slug: made.slug, body: bodyWithAnchors('恢复后的正文 R9-BACK') })))
  assert.equal(recovered.action, 'updated')
  assert.ok(noThrow('恢复后读新正文', () => readSkillBySlug(dataDir, made.slug)).body.includes('R9-BACK'))
  const feedback = noThrow('恢复权限后用后反馈', () => applySkillOutcome(dataDir, made.slug, 'helped'))
  assert.equal(feedback.action, 'feedback')
  assert.equal(noThrow('恢复后读账本', () => readSkillBySlug(dataDir, made.slug)).meta.confidence.uses, 1)
  assert.deepEqual(fs.existsSync(locksDir) ? fs.readdirSync(locksDir) : [], [], '恢复后也不得残留锁')
})

/* -------------------------------------------------------------------------- */
/* 2 ② 只有 skill.json 没有 SKILL.md，且账本本身损坏：目录收缩、恢复后 updated      */
/* -------------------------------------------------------------------------- */
await check('2 只剩 skill.json（且已损坏）没有 SKILL.md：读/列/校验/取正文不崩，目录收缩；恢复后 updated、账本清、目录补回', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slugA = 'r9-orphan-a'
  const slugB = 'r9-orphan-b'
  createSkill(dataDir, draftSkill({ slug: slugA, name: '孤儿技能 A', description: '孤儿 A 的描述', body: bodyWithAnchors('A 正文') }))
  createSkill(dataDir, draftSkill({ slug: slugB, name: '孤儿技能 B', description: '孤儿 B 的描述', body: bodyWithAnchors('B 正文') }))
  const aDir = path.join(skillsRootOf(dataDir), slugA)

  // 先按「两个技能都还在」注册并发一份目录（R8 的起点）；再把 A 的正文删掉、账本写坏。
  const sessionId = 'r9-orphan-s'
  const harness = makeFakeSession(10)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  for (const slug of [slugA, slugB]) {
    const body = readSkillBySlug(dataDir, slug).body
    skillGiveDecision({ sessionId, session: harness.session, slug, body, visible: new Set(harness.session.surface.nodes) })
    harness.append({ type: 'tool/result', data: { tool: 'engram_recall' } })
  }
  const first = await runPreStep(sessionId, harness, hook)
  assert.deepEqual(catalogsOf(first)[0].source.entries.map((entry) => entry.name), [`engram:${slugA}`, `engram:${slugB}`], '首次目录含两条')

  fs.rmSync(path.join(aDir, SKILL_FILENAME))
  // 孤儿账本本身也写坏：与 R8「孤儿但账本完整」不同，本轮连计数都无法恢复。
  fs.writeFileSync(path.join(aDir, META_FILENAME), '{ "confidence": { "uses": 7, ', 'utf8')

  assert.equal(noThrow('缺 SKILL.md 时 readSkillBySlug', () => readSkillBySlug(dataDir, slugA)), null)
  assert.deepEqual(noThrow('缺 SKILL.md 时 listSkills', () => listSkills(dataDir)).map((item) => item.slug), [slugB], '缺 SKILL.md 的技能不出现在列表里，但不能抛')
  assert.deepEqual(noThrow('缺 SKILL.md 时 validateAllSkills', () => validateAllSkills(dataDir)), [], '孤儿的坏账本不进健康检查（它没有正文，列表也不可见），但不能抛')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  assert.deepEqual(
    noThrow('缺 SKILL.md 时 engram_recall', () => recall.execute({ skill: slugA }, hostExec('r9-orphan-tool', makeFakeSession(1).session))),
    { error: 'no-such-skill', tried: slugA },
    '缺 SKILL.md 时按不存在处理，不静默退回普通召回',
  )

  // 注册表里 A 仍在，但投影读不到正文 → 快照收缩，必须发「整份替换」目录。
  const second = await runPreStep(sessionId, harness, hook)
  const secondCatalogs = catalogsOf(second)
  assert.equal(secondCatalogs.length, 1, '条目变化要补发目录')
  assert.equal(secondCatalogs[0].source.update, true, '曾发过目录后再发必须是替换')
  assert.deepEqual(secondCatalogs[0].source.entries.map((entry) => entry.name), [`engram:${slugB}`], '目录条目必须随可见技能收缩')
  assert.ok(secondCatalogs[0].content[0].text.includes('经验库技能清单已更新'), '替换目录要明说清单已更新')

  // 用 createSkill 恢复 A：只剩坏账本 → 判 updated（不是 created），旧坏账本被重写为合法对象。
  const restored = noThrow('恢复 A', () => createSkill(dataDir, draftSkill({ slug: slugA, name: '孤儿技能 A', description: '孤儿 A 的描述', body: bodyWithAnchors('A 恢复后的正文 R9-ORPHAN-BACK') })))
  assert.equal(restored.action, 'updated', '只剩账本时再写必须判 updated（坏账本也是已有技能）')
  const back = readSkillBySlug(dataDir, slugA)
  assert.ok(back !== null && back.body.includes('R9-ORPHAN-BACK'), '恢复后正文必须可读')
  assert.equal(back.meta.confidence.uses, 0, '坏账本的计数无法恢复，只能从默认值开始')
  assert.notEqual(back.meta.corrupt, true, '恢复写回后不得残留 corrupt 标记')
  assert.deepEqual(noThrow('恢复后 validateAllSkills', () => validateAllSkills(dataDir)), [], '恢复后技能健康检查必须干净')
  assert.deepEqual(fs.readdirSync(aDir).filter((name) => name.includes('.tmp')), [], '恢复写回不得残留 .tmp')

  const third = await runPreStep(sessionId, harness, hook)
  assert.equal(catalogsOf(third).length, 1, '技能恢复后要再补发目录')
  assert.equal(catalogsOf(third)[0].source.update, true)
  assert.deepEqual(catalogsOf(third)[0].source.entries.map((entry) => entry.name), [`engram:${slugA}`, `engram:${slugB}`], '恢复后条目要补回来')
})

/* -------------------------------------------------------------------------- */
/* 3 ③ 合法 JSON 但不是账本对象：也要挂 corrupt 并进健康检查（R8 只打语法坏）       */
/* -------------------------------------------------------------------------- */
await check('3 skill.json 是合法 JSON 但非账本对象：读/列/取正文/目录不崩；必须挂 corrupt、进健康检查（[] / "x" / 123 / true）', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slug = 'r9-shape'
  const made = createSkill(dataDir, draftSkill({ slug, body: bodyWithAnchors('R9-SHAPE-BODY') }))
  const metaFile = path.join(skillsRootOf(dataDir), slug, META_FILENAME)

  const shapes = ['[]', '"x"', '123', 'true']
  const observed = []
  for (const raw of shapes) {
    fs.writeFileSync(metaFile, raw, 'utf8')
    const read = noThrow(`读形状 ${raw}`, () => readSkillBySlug(dataDir, slug))
    assert.ok(read !== null, `${raw}：正文仍在，技能本身必须可读`)
    assert.ok(read.body.includes('R9-SHAPE-BODY'), `${raw}：正文不得因账本形状坏而丢`)
    assert.equal(read.meta.confidence.uses, 0, `${raw}：读不出账本时按默认值显示`)
    assert.deepEqual(noThrow(`${raw} 下列库`, () => listSkills(dataDir)).map((item) => item.slug), [slug], `${raw}：坏账本不得把技能从列表里拖掉`)
    const payload = noThrow(`${raw} 下 engram_recall`, () => toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall').execute({ skill: slug }, hostExec(`r9-shape-${raw}`, makeFakeSession(1).session)))
    assert.equal(payload.mode, 'skill', `${raw}：坏账本不得阻断技能正文`)
    assert.ok(payload.skill.body.includes('R9-SHAPE-BODY'), `${raw}：正文照给`)
    observed.push({
      raw,
      corrupt: read.meta.corrupt === true,
      metaError: typeof read.meta.metaError === 'string' && read.meta.metaError.includes('账本损坏'),
      health: validateAllSkills(dataDir).length,
    })
    // 引擎写回修复：形状坏也算「修复后可恢复计数」，写回后不得残留诊断标记（与 R8 D2 同口径）。
    const repaired = noThrow(`${raw} 后 applySkillOutcome 修复`, () => applySkillOutcome(dataDir, slug, 'helped'))
    assert.equal(repaired.action, 'feedback')
    const after = readSkillBySlug(dataDir, slug)
    assert.notEqual(after.meta.corrupt, true, `${raw}：写回修复后不得保留 corrupt=true`)
    assert.deepEqual(validateAllSkills(dataDir), [], `${raw}：写回修复后健康检查必须干净`)
  }

  // 对照：JSON 字面量 null 会走「解析结果为空」分支，库已按损坏处理。
  fs.writeFileSync(metaFile, 'null', 'utf8')
  const nullRead = noThrow('读 null 账本', () => readSkillBySlug(dataDir, slug))
  assert.equal(nullRead.meta.corrupt, true, '对照：JSON null 已按损坏处理')
  assert.equal(validateAllSkills(dataDir).length, 1, '对照：JSON null 已进健康检查')

  console.log(`       实测：合法非对象账本 corrupt/health = ${JSON.stringify(observed.map((item) => ({ raw: item.raw, corrupt: item.corrupt, metaError: item.metaError, health: item.health })))}`)
  assert.deepEqual(observed.map((item) => item.corrupt), [true, true, true, true], `合法但非账本的 JSON 也必须挂 corrupt=true；实际 ${JSON.stringify(observed)}`)
  assert.deepEqual(observed.map((item) => item.metaError), [true, true, true, true], `合法但非账本的 JSON 也必须带可读「账本损坏」诊断；实际 ${JSON.stringify(observed)}`)
  assert.deepEqual(observed.map((item) => item.health), [1, 1, 1, 1], `健康检查必须报出坏账本；实际 ${JSON.stringify(observed)}`)
})

/* -------------------------------------------------------------------------- */
/* 4 ④ 名字 >200 字（1.95 万码元 emoji/ZWJ + 含换行）：slug/落盘/目录/回执有界      */
/* -------------------------------------------------------------------------- */
await check('4 名字 1.95 万码元 emoji/ZWJ 与含换行：slug 合法有界、名字/正文可读回、目录描述 ≤300 不切代理对、回执 ≤400', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const longName = '👩‍👩‍👧‍👦😀'.repeat(1500)
  assert.ok(longName.length > 200, '前置：技能名必须超过 200 字')
  const made = noThrow('emoji 长名 createSkill', () => createSkill(dataDir, {
    name: longName,
    description: '描述'.repeat(800),
    body: bodyWithAnchors('长名字技能正文 R9-LONG'),
  }))
  assert.ok(made.slug.length > 0 && made.slug.length <= 64, `派生 slug 必须非空且 ≤64，实际 ${made.slug.length}`)
  assert.doesNotThrow(() => assertSafeSlug(made.slug), '派生 slug 必须通过 assertSafeSlug（不能靠超长名字绕过路径规则）')
  const stored = noThrow('读 emoji 长名技能', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(stored !== null, '长名字技能必须能读回')
  assert.equal(stored.name, longName, 'emoji/ZWJ 名字必须原样落盘读回')
  assert.ok(stored.body.includes('R9-LONG'))
  assert.deepEqual(noThrow('长名字下列库', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])

  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = { seq: 10, surface: { nodes: [] }, eventAt: () => undefined }
  const exec = hostExec('r9-long-s', session)
  const first = noThrow('长名字首给', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(first.mode, 'skill')
  assert.ok(first.skill.body.includes('R9-LONG'))
  assert.ok(JSON.stringify(first).length < 40000, `长名字首给 payload 必须有界，实际 ${JSON.stringify(first).length}`)
  session.seq = 12
  session.surface.nodes = [10, 11]
  const second = noThrow('长名字复用', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(second.mode, 'skill-reuse', '正文没变且结果可见时必须复用')
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  assert.ok(String(second.reused.skillFile).endsWith('SKILL.md'), '超长路径只留尾部也必须仍指向 SKILL.md')

  const snapshot = catalogSnapshotOf(skillSessionOf('r9-long-s'), dataDir)
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), [`engram:${made.slug}`], '目录条目名用 slug，不随名字无限变长')
  const description = snapshot.entries[0].description
  assert.ok(description.length <= 300, `目录描述必须截断到 300，实际 ${description.length}`)
  assert.equal(LONE_SURROGATE_RE.test(description), false, '目录描述截断不得切出孤立代理码元')
  assert.equal(snapshot.bodyHashes.length, 1)

  // 含换行的长名：frontmatter 只能单行，读回必须稳定归一为单行（不丢字符、不崩）。
  const nameWithNewline = `名字\n第二行${'😀'.repeat(250)}`
  const made2 = noThrow('换行长名 createSkill', () => createSkill(dataDir, { name: nameWithNewline, description: '换行名字描述', body: bodyWithAnchors('R9-NL') }))
  const flattened = nameWithNewline.replace(/[\r\n]+/g, ' ').trim()
  const stored2 = readSkillBySlug(dataDir, made2.slug)
  assert.equal(stored2.name, flattened, '含换行名字读回必须稳定归一为单行且不丢字符')
  assert.equal(/[\r\n]/.test(stored2.name), false, '读回的名字不得含换行（否则 frontmatter 会被拆坏）')
  assert.ok(stored2.body.includes('R9-NL'))

  const updated = noThrow('长名字再更新', () => createSkill(dataDir, { slug: made.slug, name: longName, description: '新描述', body: bodyWithAnchors('R9-LONG-BACK') }))
  assert.equal(updated.action, 'updated')
  assert.equal(readSkillBySlug(dataDir, made.slug).name, longName, '更新后长名字仍原样保留')
  assert.ok(readSkillBySlug(dataDir, made.slug).body.includes('R9-LONG-BACK'))
})

/* -------------------------------------------------------------------------- */
/* 5 ⑤ 同名 createSkill 的确定性锁争用：新鲜外部锁 busy、陈锁回收                   */
/* -------------------------------------------------------------------------- */
await check('5 同名 createSkill 锁争用（确定性）：新鲜外部锁 → busy 受控错误且不删别人的锁/不留目录；陈锁 → 回收并成功', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const lockDir = path.join(dataDir, '.locks')
  fs.mkdirSync(lockDir, { recursive: true })
  const lockFile = path.join(lockDir, 'r9-race.lock')
  fs.writeFileSync(lockFile, 'foreign-owner', 'utf8')

  const started = Date.now()
  const freshError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r9-race', body: bodyWithAnchors('R9-RACE-ONE') })))
  const elapsed = Date.now() - started
  assert.ok(freshError instanceof Error, '被新鲜外部锁占住时必须抛 Error')
  assert.match(String(freshError.message), /正在被另一个进程写入/, '失败必须是可识别的「并发写入」受控错误')
  assert.ok(elapsed >= 1500, `必须真的等到锁超时窗口（实测 ${elapsed}ms）`)
  assert.equal(fs.existsSync(lockFile), true, '失败方不得删掉别人的锁文件')
  assert.equal(fs.readFileSync(lockFile, 'utf8'), 'foreign-owner', '失败方不得改写别人的锁内容')
  assert.equal(fs.existsSync(path.join(skillsRootOf(dataDir), 'r9-race')), false, '失败不得创建半个技能目录')
  assert.deepEqual(noThrow('busy 后列库', () => listSkills(dataDir)), [], 'busy 后库仍是空的')

  // 超过 stale 窗口的锁：视为上次进程崩溃残留，必须回收并成功。
  const stale = Date.now() - 10000
  fs.utimesSync(lockFile, new Date(stale), new Date(stale))
  const made = noThrow('陈锁下 createSkill', () => createSkill(dataDir, draftSkill({ slug: 'r9-race', body: bodyWithAnchors('R9-RACE-TWO') })))
  assert.equal(made.action, 'created')
  assert.equal(fs.existsSync(lockFile), false, '成功后锁必须释放')
  assert.deepEqual(fs.readdirSync(lockDir), [], '成功后 .locks 不得残留')
  const finalSkill = readSkillBySlug(dataDir, 'r9-race')
  assert.ok(finalSkill !== null && finalSkill.body.includes('R9-RACE-TWO'), '最终正文必须是本次写入的完整内容')
  assert.deepEqual(fs.readdirSync(path.join(skillsRootOf(dataDir), 'r9-race')).filter((name) => name.includes('.tmp')), [], '不得残留 .tmp')

  // 竞态结束后普通写路径必须照常（没有被锁卡死）。
  const after = noThrow('竞态后再写', () => createSkill(dataDir, draftSkill({ slug: 'r9-race', body: bodyWithAnchors('R9-RACE-AFTER') })))
  assert.equal(after.action, 'updated')
  assert.ok(readSkillBySlug(dataDir, 'r9-race').body.includes('R9-RACE-AFTER'))
  assert.deepEqual(fs.readdirSync(lockDir), [], '后续写也不得残留锁')
})

/* -------------------------------------------------------------------------- */
/* 6 ⑥ decision.messages 为 undefined + 冻结数组里已有目录：原位替换、不改原对象     */
/* -------------------------------------------------------------------------- */
await check('6 decision.messages 为 undefined（冻结 decision）：不抛、追加一条；冻结数组里已有目录：原位替换、不新增、不改原数组', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r9-msgs', body: bodyWithAnchors('R9-MSGS-ONE') }))
  const sessionId = 'r9-msgs-s'
  const harness = makeFakeSession(9)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  skillGiveDecision({ sessionId, session: harness.session, slug: made.slug, body: readSkillBySlug(dataDir, made.slug).body, visible: new Set(harness.session.surface.nodes) })
  const published = await runPreStep(sessionId, harness, hook)
  const oldCatalog = catalogsOf(published)[0]
  assert.ok(isCatalog(oldCatalog), '前置：先发过一条目录')
  assert.equal(oldCatalog.source.update, undefined, '前置：首条目录是首发')

  // 正文变化 → digest 变化：下一次必须发替换目录（update:true）。
  fs.appendFileSync(path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME), '\n## 新节\nchanged\n', 'utf8')

  // 变体 A：decision.messages 显式 undefined，且 decision 被冻结。
  const frozenDecision = Object.freeze({ messages: undefined, kind: 'continue', toolCalls: [{ id: 'keep-1' }] })
  const outA = await mustNotThrow('messages=undefined 的 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => frozenDecision))
  assert.ok(Array.isArray(outA.messages), '追加后 messages 必须是数组')
  assert.equal(outA.messages.length, 1, '必须追加且只追加一条目录')
  assert.ok(isCatalog(outA.messages[0]), '追加的必须是技能目录消息')
  assert.equal(outA.messages[0].source.update, true, '曾发过目录后必须是替换目录')
  assert.equal(frozenDecision.messages, undefined, '原 decision.messages 不得被改写')
  assert.equal(outA.kind, 'continue', 'decision 其它字段必须原样保留')
  assert.deepEqual(outA.toolCalls, frozenDecision.toolCalls, 'decision 其它字段必须原样保留')

  // 变体 B：messages 是冻结数组，且数组里已经有一条目录消息：必须原位替换。
  const keep = { id: 'keep-2' }
  const tail = { id: 'tail' }
  const oldMessages = Object.freeze([keep, oldCatalog, tail])
  const decisionB = Object.freeze({ messages: oldMessages, kind: 'continue' })
  const outB = await mustNotThrow('冻结数组里已有目录的 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => decisionB))
  assert.equal(outB.messages.length, 3, '原位替换不得新增消息')
  assert.equal(outB.messages[0], keep, '其它消息必须保真（同一引用）')
  assert.equal(outB.messages[2], tail, '其它消息必须保真（同一引用）')
  assert.notEqual(outB.messages[1], oldCatalog, '已有目录消息必须被替换')
  assert.ok(isCatalog(outB.messages[1]), '替换出来的仍是目录消息')
  assert.equal(outB.messages[1].source.update, true, '替换目录必须写 update:true')
  assert.equal(oldMessages.length, 3, '原冻结数组不得被改写')
  assert.equal(oldMessages[1], oldCatalog, '原数组里的旧目录消息不得被替换')
  assert.notEqual(outB.messages, oldMessages, '返回的必须是一个新数组（不能原地改冻结数组）')

  // 目录落盘后，同样的 undefined 再跑一步：digest 一致 → 不得重复发。
  harness.commitCatalogs(outB)
  const second = await mustNotThrow('落盘后的第二次 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: undefined })))
  assert.equal(catalogsOf(second).length, 0, '目录已可见且 digest 一致时不得重复发')
})

/* -------------------------------------------------------------------------- */
/* 7 ⑦ surface.nodes 是 Set：降级不粘死，Set→数组后目录/复用立即恢复               */
/* -------------------------------------------------------------------------- */
await check('7 surface.nodes 是 Set：反扫/目录/工具全部降级；改回数组后 hook 立即发布一次、工具恢复复用、不重复发布', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r9-set', body: bodyWithAnchors('R9-SET-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r9-set-s'
  const harness = makeFakeSession(9)
  harness.session.surface.nodes = new Set(harness.session.surface.nodes)
  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })

  // 工具入口先来：Set 下两次都只能给全文，绝不判复用。
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = harness.session
  session.seq = 9
  const first = noThrow('Set 首命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
  assert.equal(first.mode, 'skill', 'nodes 是 Set 时不得给复用回执（方向安全：宁可多给全文）')
  assert.deepEqual(first.give, { state: 'first', reason: 'first' })
  session.seq = 11
  const second = noThrow('Set 再命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
  assert.equal(second.mode, 'skill', '可见面形状不对时第二次也只能给全文')
  assert.deepEqual(second.give, { state: 'regive', reason: 'surface-unavailable' })
  assert.equal(skillSessionOf(sessionId).skills.get(made.slug).reuses, 0, 'Set 形状下不得累加复用次数')

  // Set 下：反扫显式不可用，hook 原样放行且只记一次降级审计。
  assert.equal(noThrow('Set 反扫', () => catalogHistoryOf(harness.session)).available, false, 'nodes 非数组时可见面不可用，必须显式降级')
  const decision = { messages: [{ id: 'keep' }] }
  const out = await mustNotThrow('Set 下 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => decision))
  assert.equal(out, decision, '可见面不可用必须原样放行')
  assert.equal(out.messages.length, 1, '降级时不得追加目录')
  assert.equal(hook.isDegraded(), true, '降级要打标记')
  assert.equal(audits.filter((line) => line.includes('degrade')).length, 1, '降级只记一次审计')

  // 改回数组：hook 必须立即恢复发布（不是永久降级），且落盘后不重复。
  session.surface.nodes = Array.from({ length: 11 }, (_, index) => index)
  const recoveredHook = await runPreStep(sessionId, harness, hook)
  const recoveredCatalogs = catalogsOf(recoveredHook)
  assert.equal(recoveredCatalogs.length, 1, '可见面恢复为数组后必须立即补发目录')
  assert.equal(recoveredCatalogs[0].source.update, undefined, '此前没有可见目录（被降级跳过），恢复后是首发')
  const again = await runPreStep(sessionId, harness, hook)
  assert.equal(catalogsOf(again).length, 0, '落盘后同版目录不得重复发')

  // 工具入口也要从「只能全文」恢复到可复用。
  const entry = skillSessionOf(sessionId).skills.get(made.slug)
  session.seq = entry.givenAt + 1
  session.surface.nodes = Array.from({ length: session.seq }, (_, index) => index)
  const third = noThrow('数组恢复后复用', () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
  assert.equal(third.mode, 'skill-reuse', '可见面恢复后必须能判复用')
  assert.ok(JSON.stringify(third).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(third).length}`)
  assert.equal(skillSessionOf(sessionId).skills.get(made.slug).reuses, 1, '恢复后复用次数应为 1')

  const rows = readUsage(dataDir, 20).filter((row) => row.session === sessionHashOf(sessionId))
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill', 'skill-reuse'], 'usage 必须如实记两次全文 + 一次复用')
  assert.deepEqual(rows.map((row) => row.reused), ['first', 'regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['first', 'surface-unavailable', 'visible'])
})

/* -------------------------------------------------------------------------- */
/* 8 ⑧ givenAt > 当前 seq：五条分支都只给全文，重给后 givenAt 落回 seq            */
/* -------------------------------------------------------------------------- */
await check('8 givenAt=50 > 当前 seq=12：visible/load/body-changed/surface 不可用/关回执五条分支都只给全文，givenAt 落回 12', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r9-future', body: bodyWithAnchors('R9-FUTURE-BODY') }))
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
  const session = { seq: 12, surface: { nodes: [50, 11] }, eventAt: () => undefined }

  const variants = [
    { label: 'visible', options: {}, reason: 'shadowed' },
    { label: 'load', options: { load: true } },
    { label: 'body-changed', options: { body: `${body}\n## 新节\nchanged\n` }, reason: 'body-changed' },
    { label: 'surface-unavailable', options: { visible: null }, reason: 'surface-unavailable' },
    { label: 'receipt-disabled', options: { reuseReceipt: false } },
  ]
  const observed = []
  for (const variant of variants) {
    const sessionId = `r9-future-${variant.label}`
    skillSessionOf(sessionId).skills.set(made.slug, futureEntry())
    const decision = noThrow(`givenAt 倒流 ${variant.label}`, () => skillGiveDecision({
      sessionId,
      session,
      slug: made.slug,
      body: variant.options.body === undefined ? body : variant.options.body,
      visible: Object.prototype.hasOwnProperty.call(variant.options, 'visible') ? variant.options.visible : new Set([50, 11]),
      load: variant.options.load === true,
      reuseReceipt: variant.options.reuseReceipt,
    }))
    observed.push({ label: variant.label, state: decision.state, reason: decision.reason, givenAt: decision.entry && decision.entry.givenAt })
    assert.notEqual(decision.state, 'reuse', `${variant.label}：时间戳倒流不得判复用`)
    assert.equal(decision.state, 'regive', `${variant.label}：唯一安全处理是重给全文`)
    if (variant.reason !== undefined) assert.equal(decision.reason, variant.reason, `${variant.label}：reason 必须是 ${variant.reason}`)
    assert.ok(Number.isSafeInteger(decision.entry.givenAt) && decision.entry.givenAt <= 12, `${variant.label}：重给后 givenAt 必须落回当前 seq 内，实际 ${String(decision.entry.givenAt)}`)
    assert.equal(decision.entry.reuses, 0, `${variant.label}：倒流不得累加复用次数`)
  }

  // 工具入口：同一份伪造状态走 engram_recall，回执不得是 skill-reuse。
  const toolSession = { seq: 12, surface: { nodes: [50, 11] }, eventAt: () => undefined }
  skillSessionOf('r9-future-tool').skills.set(made.slug, futureEntry())
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const toolOut = noThrow('givenAt 倒流的工具入口', () => recall.execute({ skill: made.slug }, hostExec('r9-future-tool', toolSession)))
  assert.equal(toolOut.mode, 'skill', '工具入口在时间戳倒流时也只能给全文')
  assert.equal(toolOut.give && toolOut.give.state, 'regive', '工具入口必须判 regive')
  assert.ok(String(toolOut.skill.body).includes('R9-FUTURE-BODY'), '工具入口必须真的给正文')
  const rows = readUsage(dataDir, 20).filter((row) => row.session === sessionHashOf('r9-future-tool'))
  assert.equal(rows.length, 1, '工具入口只记一行 usage')
  assert.equal(rows[0].mode, 'skill')
  assert.equal(rows[0].reused, 'regive')
  assert.equal(rows[0].reuseReason, 'shadowed')

  console.log(`       实测：givenAt=50 > seq=12 → ${JSON.stringify(observed)}；工具入口 ${toolOut.mode}/${toolOut.give && toolOut.give.state}`)
})

/* -------------------------------------------------------------------------- */
/* 9 ⑨ lastCatalogSeq > 当前 seq（目录反扫锚点倒流）：可见目录不得漏判/重复发布      */
/* -------------------------------------------------------------------------- */
await check('9 lastCatalogSeq=50 > 当前 seq=12（目录锚点倒流）：可见面里同版目录必须被识别，不得重复发「首发」目录', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r9-anchor', body: bodyWithAnchors('R9-ANCHOR-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r9-anchor-s'
  const harness = makeFakeSession(12)
  const state = skillSessionOf(sessionId)
  skillGiveDecision({ sessionId, session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })
  const snapshot = catalogSnapshotOf(state, dataDir)
  const snapshotDigest = catalogDigestOf(snapshot)
  // 可见面里仍有一条与当前快照完全同版的目录（seq=5）。
  harness.events[5] = {
    seq: 5,
    type: 'user/message',
    data: { source: { kind: SESSION_CATALOG_KIND, form: 'catalog', entries: snapshot.entries, bodyHashes: snapshot.bodyHashes }, role: 'user' },
  }
  // 模拟注册表因会话回退/损坏留下的「未来锚点」。
  state.lastCatalogSeq = 50
  const history = noThrow('future anchor 反扫', () => catalogHistoryOf(harness.session, state))
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const out = await mustNotThrow('future anchor pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: [] })))
  const firstRun = {
    published: history.published,
    visibleSeq: history.visibleSeq,
    digestMatch: history.visibleDigest === snapshotDigest,
    appended: catalogsOf(out).length,
    update: catalogsOf(out).length > 0 ? catalogsOf(out)[0].source.update === true : null,
  }

  // 第二次仍从同一个未来锚点起扫：可见目录已在，仍不得重复发。
  state.lastCatalogSeq = 50
  const out2 = await mustNotThrow('future anchor 第二次 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: [] })))
  const secondRun = { appended: catalogsOf(out2).length }

  // 正文变了 + 未来锚点：可见面里仍有旧目录 → 只能发「整份替换」，不能发「首发」。
  fs.appendFileSync(path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME), '\n## 新节\nchanged\n', 'utf8')
  state.lastCatalogSeq = 50
  const out3 = await mustNotThrow('future anchor + body-changed pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: [] })))
  const thirdCatalogs = catalogsOf(out3)
  const thirdRun = {
    appended: thirdCatalogs.length,
    update: thirdCatalogs.length > 0 ? thirdCatalogs[0].source.update === true : null,
    firstWording: thirdCatalogs.length > 0 ? thirdCatalogs[0].content[0].text.includes('这是本会话已命中的经验库技能清单') : null,
    replacementWording: thirdCatalogs.length > 0 ? thirdCatalogs[0].content[0].text.includes('经验库技能清单已更新') : null,
  }

  const observed = { firstRun, secondRun, thirdRun }
  console.log(`       实测：lastCatalogSeq=50 > seq=12 → ${JSON.stringify(observed)}`)
  // 判据（计划书 §3.3「判在不在用 surface.nodes」+ §3.2 两套文案）：
  // 1) 同版目录仍可见 → 反扫必须命中（published/visibleSeq/digest 都对），hook 不得再发；
  // 2) 再从未来锚点跑一步 → 仍不得重复发；
  // 3) 可见旧目录 + 正文变化 → 必须发 update:true 的替换目录，不能发首发文案。
  assert.deepEqual(observed, {
    firstRun: { published: true, visibleSeq: 5, digestMatch: true, appended: 0, update: null },
    secondRun: { appended: 0 },
    thirdRun: { appended: 1, update: true, firstWording: false, replacementWording: true },
  }, `目录反扫锚点倒流时不得漏判可见目录/重复发首发目录；实际 ${JSON.stringify(observed)}`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
