/**
 * 迭代 R11 · 健壮性（第十一轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录/补发）。
 *
 * 与既有十轮健壮性测试的换位说明（避免「改名重跑」；R1=iter-robust，R2..R10=iter-r2..r10-robust）：
 * 任务书的 8 个角度在 R8/R9/R10 已各打过两轮，本轮**每个角度都换到前三轮没断言过的那一侧**：
 * - ① `.exp` 只读：R8 打整个 dataDir 只读、R9 打「锁可写、整库只读」、R10 打「只有 .git 只读」。
 *   本轮打**只读落在 `skills/` 根（新建路径失败）与单个技能目录（更新/附件/反馈三条写入口失败），
 *   而 dataDir 与 `.locks`、`.git` 全部可写**：所有失败都必须是可识别受控错误，既有字节不变、
 *   无半个目录/`scripts`/`.tmp`/锁残留，同库其它技能照写，恢复后立即写成功。
 * - ② 只有 skill.json 没 SKILL.md：R8 顶层孤儿完整、R9 顶层孤儿损坏、R10 套件子路径孤儿。
 *   本轮换到**侧入口**（不经过 createSkill）：解析 id / engram_recall / 反馈 / 附件 / 改元数据 / 忘记技能
 *   六条路径都必须「按不存在处理」且受控，账本与附件字节不变；恢复后 createSkill 仍判 updated 并保留计数。
 * - ③ skill.json 坏 JSON：R8 语法非法、R9 合法非对象、R10 带 BOM/原型污染键。本轮打**两种「JSON.parse
 *   读不出」的异构形状（前半合法+尾随垃圾、纯空白）同时存在**、多坏账本健康检查各报一条，并补
 *   **误报边界**（合法账本带未知字段/嵌套不得被判损坏）；两条各自通过不同写路径修复。
 * - ④ 技能名 >200 字：R8 纯中文 300 字、R9 emoji/ZWJ 1.95 万码元、R10 路径敌意片段。本轮打**不可见字符**
 *   （RLO/LRI/PDI、ZWJ、ZWSP、全角空格、制表符）+ >200 字：slug 只含安全字符、名字原样读回、目录与
 *   描述有界、按显式 slug 再更新可 updated。
 * - ⑤ 并发 createSkill 同名：R8 两进程从空库并发、R9 外部锁新鲜/陈锁、R10 两进程并发更新+跨库锁隔离。
 *   本轮打**三个进程同时争用同一把锁**（终态正文必须是某一方完整内容、失败方只报并发锁错误、无残留），
 *   并验争用结束后普通写入不被拖慢。
 * - ⑥ decision.messages 为 undefined：R8 缺键/显式 undefined/冻结对象、R9 冻结数组里已有目录、
 *   R10 冻结数组夹洞。本轮打**非数组形状**（字符串 / 类数组对象 / null）必须兜底为数组且不抛、
 *   原 decision 不被改写；补 decision 本身为 null/字符串时必须原样放行；落盘后同版不再重复发。
 * - ⑦ surface.nodes 是 Set：R8 验 Set 降级、R9 验 Set→数组恢复、R10 验冻结数组+Map。本轮打**数组形状
 *   但元素是垃圾**（字符串 '5'、NaN、null/undefined 洞、负数、浮点、2^53、对象）与**空数组**：
 *   形状可用但只认严格数字 seq（不得把 '5' 当可见），可疑元素只能降级为重给全文；补 nodes 是
 *   **抛错 getter** 时 hook 原样放行、工具只给全文。
 * - ⑧ givenAt 大于 seq：R8 验三态、R9 验五条分支、R10 验倒流自愈生命周期。本轮打**givenAt 不是安全整数**
 *   （±Infinity、NaN、字符串 '50'、浮点 50.5、负数、null、undefined）：一律不得判复用、givenAt 必须落回
 *   当前 seq、reuses 不增；正文也变时记 body-changed；随后把门牌写回可见面后恢复复用。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》
 * §3.1（注册表纯内存/方向安全）、§3.2（目录消息/两套文案）、§3.3（可见面反扫与补发）、
 * §3.4（三态/≤400 字回执/givenAt 语义）、§3.5（重取入口）、§3.6（usage 旁路记账）、
 * §7.1（健壮性：异常与边界）、§8（回滚/风险）、§10（定稿：3 条锚点）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死（不为变绿放宽）。
 * Run: node kernel/tests/iter-r11-robust.test.mjs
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
  buildCatalogMessage,
  catalogHistoryOf,
  catalogSnapshotOf,
  createSkill,
  createSkillCatalogHook,
  forgetSkill,
  listSkills,
  readSkillBySlug,
  resetSkillSessions,
  resolveSkillId,
  sessionHashOf,
  skillAnchorsOf,
  skillGiveDecision,
  skillSessionOf,
  skillsRootOf,
  updateSkillMeta,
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

const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r11-${tag}-`))
const newDataDir = () => path.join(newWorkDir('robust'), '.exp')

const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第十一轮健壮性用例时。',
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

const draftSkill = (over = {}) => ({
  slug: 'r11-alpha',
  name: '第十一轮健壮性技能',
  description: '第十一轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r11'],
  derivedFrom: ['ex_r11'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: bodyWithAnchors('r11 正文'),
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

/** 不可见/零宽/Bidi/空白字符（slug 里一个都不许有）。 */
const INVISIBLE_CHAR_RE = /[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069\u3000\s]/u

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
    if (Array.isArray(session.surface.nodes)) session.surface.nodes.push(seq)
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

/** 写探测：返回 true 表示「确实写不进去」（只读生效）。逐项读写的失败点必须落在这里。 */
function writeIsBlocked(dir) {
  const probe = path.join(dir, `.r11-write-probe-${process.pid}`)
  try {
    fs.writeFileSync(probe, 'x', 'utf8')
    fs.unlinkSync(probe)
    return false
  } catch {
    return true
  }
}

const WRITE_DENIED_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'EBUSY', 'EISDIR', 'ENOTEMPTY', 'ENOTDIR', 'EEXIST'])

/** 目录里不得残留原子写的临时文件。 */
const tmpResidueOf = (dir) => fs.readdirSync(dir).filter((name) => name.includes('.tmp'))

/** `.locks` 里不得残留技能锁（失败路径必须释放）。 */
const lockResidueOf = (dataDir) => {
  const lockDir = path.join(dataDir, '.locks')
  if (!fs.existsSync(lockDir)) return []
  return fs.readdirSync(lockDir).filter((name) => name.endsWith('.lock'))
}

/* -------------------------------------------------------------------------- */
/* 1 ① 只读落在 skills/ 根 与 单个技能目录（dataDir/.locks/.git 全部可写）        */
/* -------------------------------------------------------------------------- */
await check('1 只读落在 skills/ 根与单个技能目录（.locks/.git 可写）：新建/更新/附件/反馈全受控失败、字节不变、读路径照常；同库其它技能照写，恢复后写成功', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const root = skillsRootOf(dataDir)
  createSkill(dataDir, draftSkill({ slug: 'r11-ro-a', body: bodyWithAnchors('RO-A-BEFORE') }))
  createSkill(dataDir, draftSkill({ slug: 'r11-ro-b', body: bodyWithAnchors('RO-B-BEFORE') }))
  const aDir = path.join(root, 'r11-ro-a')
  const aSkillFile = path.join(aDir, SKILL_FILENAME)
  const aMetaFile = path.join(aDir, META_FILENAME)
  const aSkillBytes = fs.readFileSync(aSkillFile)
  const aMetaBytes = fs.readFileSync(aMetaFile)
  const attachWork = newWorkDir('attach')
  const attachSrc = path.join(attachWork, 'r11-helper.mjs')
  fs.writeFileSync(attachSrc, 'export const r11 = 1\n', 'utf8')

  // A：只让 skills/ 根只读 → 新建技能在 mkdir 阶段失败（锁目录与 dataDir 都还能写）。
  setDirReadOnly(root)
  try {
    assert.equal(writeIsBlocked(root), true, '前置：skills/ 根只读必须真的生效（否则本用例不成立）')
    assert.equal(writeIsBlocked(path.join(dataDir, '.locks')), false, '前置：.locks 必须仍可写（失败点只能在 skills 写入）')
    assert.equal(writeIsBlocked(dataDir), false, '前置：dataDir 必须仍可写（失败点只能在 skills 写入）')
    const createError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r11-ro-new', body: bodyWithAnchors('RO-NEW') })))
    assert.ok(createError instanceof Error, 'skills/ 根只读时新建技能必须抛受控 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(createError.code)), `新建失败的错误码应可识别，实际 ${createError && createError.code}`)
    assert.ok(String(createError.message).length > 0, '新建失败必须有可读消息')
    assert.equal(fs.existsSync(path.join(root, 'r11-ro-new')), false, '失败不得创建半个技能目录')
    assert.deepEqual(lockResidueOf(dataDir), [], '失败必须释放技能锁')

    // 读路径照常（只读不影响读/列/校验/目录投影）。
    const listed = noThrow('只读 skills/ 根下列库', () => listSkills(dataDir))
    assert.deepEqual(listed.map((item) => item.slug), ['r11-ro-a', 'r11-ro-b'], '只读不得影响列库')
    assert.deepEqual(noThrow('只读 skills/ 根下健康检查', () => validateAllSkills(dataDir)), [], '只读不得产生健康问题')
    assert.ok(noThrow('只读 skills/ 根下读正文', () => readSkillBySlug(dataDir, 'r11-ro-a')).body.includes('RO-A-BEFORE'))
    assert.equal(noThrow('只读 skills/ 根下读不存在的技能', () => readSkillBySlug(dataDir, 'r11-ro-new')), null)
    const state = skillSessionOf('r11-ro-s')
    skillGiveDecision({
      sessionId: 'r11-ro-s',
      session: { seq: 4, surface: { nodes: [] }, eventAt: () => undefined },
      slug: 'r11-ro-a',
      body: readSkillBySlug(dataDir, 'r11-ro-a').body,
      visible: new Set(),
    })
    const snapshot = noThrow('只读 skills/ 根下目录快照', () => catalogSnapshotOf(state, dataDir))
    assert.deepEqual(snapshot.entries.map((entry) => entry.name), ['engram:r11-ro-a'], '只读不得影响目录投影')
    console.log(`       实测：skills/ 根只读 → 新建 ${createError.code}（无半个目录、锁已释放、读路径照常）`)
  } finally {
    setDirWritable(root)
  }

  // 恢复后：新建必须成功且提交。
  const created = noThrow('恢复 skills/ 根后新建技能', () => createSkill(dataDir, draftSkill({ slug: 'r11-ro-new', body: bodyWithAnchors('RO-NEW-BACK') })))
  assert.equal(created.action, 'created', '恢复后新建必须判 created')
  assert.equal(created.commit, true, '恢复后（.git 可写）必须提交成功')
  assert.ok(readSkillBySlug(dataDir, 'r11-ro-new').body.includes('RO-NEW-BACK'))

  // B：只让单个技能目录只读 → 更新/附件/反馈三条写入口都在写盘阶段失败。
  setDirReadOnly(aDir)
  try {
    assert.equal(writeIsBlocked(aDir), true, '前置：单个技能目录只读必须真的生效')
    assert.equal(writeIsBlocked(path.join(root, 'r11-ro-b')), false, '前置：同库其它技能目录必须仍可写')

    const updateError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r11-ro-a', body: bodyWithAnchors('RO-A-AFTER') })))
    assert.ok(updateError instanceof Error, '技能目录只读时更新必须抛受控 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(updateError.code)), `更新失败的错误码应可识别，实际 ${updateError && updateError.code}`)
    assert.deepEqual(fs.readFileSync(aSkillFile), aSkillBytes, '更新失败不得改动正文的字节')
    assert.deepEqual(fs.readFileSync(aMetaFile), aMetaBytes, '更新失败不得改动账本的字节')
    assert.deepEqual(tmpResidueOf(aDir), [], '更新失败不得残留 .tmp')
    assert.deepEqual(lockResidueOf(dataDir), [], '更新失败必须释放技能锁')

    const attachError = catchErrorOf(() => attachSkillFiles(dataDir, 'r11-ro-a', [attachSrc]))
    assert.ok(attachError instanceof Error, '技能目录只读时挂附件必须抛受控 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(attachError.code)), `挂附件失败的错误码应可识别，实际 ${attachError && attachError.code}`)
    assert.equal(fs.existsSync(path.join(aDir, 'scripts')), false, '挂附件失败不得留下 scripts 目录')
    assert.deepEqual(lockResidueOf(dataDir), [], '挂附件失败必须释放技能锁')

    const outcomeError = catchErrorOf(() => applySkillOutcome(dataDir, 'r11-ro-a', 'helped'))
    assert.ok(outcomeError instanceof Error, '技能目录只读时反馈写回必须抛受控 Error')
    assert.ok(WRITE_DENIED_CODES.has(String(outcomeError.code)), `反馈写回失败的错误码应可识别，实际 ${outcomeError && outcomeError.code}`)
    assert.deepEqual(fs.readFileSync(aMetaFile), aMetaBytes, '反馈失败不得改动账本字节')
    assert.deepEqual(lockResidueOf(dataDir), [], '反馈失败必须释放技能锁')

    // 同库其它技能照写（只读范围严格限定在 A）。
    const other = noThrow('只读 A 时更新 B', () => createSkill(dataDir, draftSkill({ slug: 'r11-ro-b', body: bodyWithAnchors('RO-B-AFTER') })))
    assert.equal(other.action, 'updated', '同库其它技能必须照常判 updated')
    assert.equal(other.commit, true, '同库其它技能必须照常提交')
    assert.ok(readSkillBySlug(dataDir, 'r11-ro-b').body.includes('RO-B-AFTER'))
    assert.ok(noThrow('只读 A 下仍可读 A', () => readSkillBySlug(dataDir, 'r11-ro-a')).body.includes('RO-A-BEFORE'), 'A 的正文必须仍是旧版')
    console.log(`       实测：A 目录只读 → 更新 ${updateError.code}、附件 ${attachError.code}、反馈 ${outcomeError.code}（字节不变、无 .tmp/锁；B 照写）`)
  } finally {
    setDirWritable(aDir)
  }

  const recoveredA = noThrow('恢复 A 目录后更新技能', () => createSkill(dataDir, draftSkill({ slug: 'r11-ro-a', body: bodyWithAnchors('RO-A-RECOVERED') })))
  assert.equal(recoveredA.action, 'updated', '恢复写权限后更新必须判 updated')
  assert.equal(recoveredA.commit, true, '恢复写权限后必须提交成功')
  const recovered = readSkillBySlug(dataDir, 'r11-ro-a')
  assert.ok(recovered.body.includes('RO-A-RECOVERED'))
  assert.equal(recovered.meta.pendingCommit, false, '提交成功后 pendingCommit 必须清零')
  assert.equal(fs.existsSync(path.join(dataDir, '.git', 'index.lock')), false, '失败/恢复全程不得留下 git index.lock')
})

/* -------------------------------------------------------------------------- */
/* 2 ② 只有 skill.json 没有 SKILL.md：六条侧入口都「按不存在处理」且受控            */
/* -------------------------------------------------------------------------- */
await check('2 顶层孤儿账本（有计数/附件/待提交、无 SKILL.md）：解析 id/engram_recall/反馈/附件/改元数据/忘记技能六条侧入口全受控且不改字节；恢复后 updated 保留计数与附件', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const orphanDir = path.join(skillsRootOf(dataDir), 'r11-orphan')
  fs.mkdirSync(path.join(orphanDir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(orphanDir, 'scripts', 'keep.py'), 'print("r11-orphan")\n', 'utf8')
  const metaFile = path.join(orphanDir, META_FILENAME)
  const ledger = {
    id: 'r11-orphan',
    typeName: '环境',
    confidence: { uses: 4, helped: 3, hurt: 1, lastUsedAt: null },
    files: [{ path: 'scripts/keep.py', bytes: 22 }],
    derivedFrom: ['ex_r11'],
    pendingCommit: true,
  }
  fs.writeFileSync(metaFile, JSON.stringify(ledger, null, 2), 'utf8')
  const metaBytes = fs.readFileSync(metaFile)
  const attachWork = newWorkDir('orphan-attach')
  const attachSrc = path.join(attachWork, 'r11-extra.mjs')
  fs.writeFileSync(attachSrc, 'export const extra = 1\n', 'utf8')

  // 读路径：缺正文 = 不存在（不崩、不进健康检查、不拖垮列表）。
  assert.equal(noThrow('孤儿账本 readSkillBySlug', () => readSkillBySlug(dataDir, 'r11-orphan')), null, '缺 SKILL.md 必须按不存在处理')
  assert.deepEqual(noThrow('孤儿账本 listSkills', () => listSkills(dataDir)), [], '孤儿账本不得出现在列表里')
  assert.deepEqual(noThrow('孤儿账本 validateAllSkills', () => validateAllSkills(dataDir)), [], '无正文的孤儿不进健康检查')

  // 侧入口 1：解析 id 必须给可识别「没有这个技能」错误，不得返回半成品。
  const resolveError = catchErrorOf(() => resolveSkillId(dataDir, 'r11-orphan'))
  assert.ok(resolveError instanceof Error, '孤儿账本解析 id 必须抛受控 Error')
  assert.match(String(resolveError.message), /没有这个技能/, '解析 id 的错误必须说明技能不存在')

  // 侧入口 2：工具入口 engram_recall({skill}) 必须明确报 no-such-skill，不静默退回普通召回。
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const toolOut = noThrow('孤儿账本 engram_recall', () => recall.execute({ skill: 'r11-orphan' }, hostExec('r11-orphan-s', { seq: 1, surface: { nodes: [] }, eventAt: () => undefined })))
  assert.deepEqual(toolOut, { error: 'no-such-skill', tried: 'r11-orphan' }, 'engram_recall 必须明确报 no-such-skill（不得退回普通召回）')

  // 侧入口 3：反馈写回 → action=missing，且账本字节不变（不能把默认账本盖上去）。
  const outcome = noThrow('孤儿账本反馈', () => applySkillOutcome(dataDir, 'r11-orphan', 'helped'))
  assert.deepEqual(outcome, { action: 'missing', slug: 'r11-orphan' }, '孤儿账本反馈必须报 missing')
  assert.deepEqual(fs.readFileSync(metaFile), metaBytes, '反馈失败不得改写孤儿账本')
  assert.deepEqual(lockResidueOf(dataDir), [], '反馈失败必须释放锁')

  // 侧入口 4：挂附件 → 受控「没有这个技能」，不得留下 scripts 新文件/半登记。
  const attachError = catchErrorOf(() => attachSkillFiles(dataDir, 'r11-orphan', [attachSrc]))
  assert.ok(attachError instanceof Error, '孤儿账本挂附件必须抛受控 Error')
  assert.match(String(attachError.message), /没有这个技能/, '挂附件的错误必须说明技能不存在')
  assert.deepEqual(fs.readdirSync(path.join(orphanDir, 'scripts')), ['keep.py'], '挂附件失败不得往 scripts 里写任何文件')
  assert.deepEqual(fs.readFileSync(metaFile), metaBytes, '挂附件失败不得改写孤儿账本')

  // 侧入口 5：改元数据 → 受控，不得凭孤儿账本写回。
  const metaError = catchErrorOf(() => updateSkillMeta(dataDir, 'r11-orphan', { typeName: '别的分类' }))
  assert.ok(metaError instanceof Error, '孤儿账本改元数据必须抛受控 Error')
  assert.match(String(metaError.message), /没有这个技能/)
  assert.deepEqual(fs.readFileSync(metaFile), metaBytes, '改元数据失败不得改写孤儿账本')

  // 侧入口 6：忘记技能 → 受控（按不存在处理），不得递归删掉用户目录。
  const forgetError = catchErrorOf(() => forgetSkill(dataDir, 'r11-orphan'))
  assert.ok(forgetError instanceof Error, '孤儿账本忘记技能必须抛受控 Error')
  assert.match(String(forgetError.message), /没有这个技能/)
  assert.equal(fs.existsSync(orphanDir), true, '忘记技能失败不得删除孤儿目录')
  assert.deepEqual(fs.readFileSync(metaFile), metaBytes, '忘记技能失败不得改写孤儿账本')

  // 恢复：写路径仍判 updated，计数/附件/来源保留，旧 id 按磁盘位置纠正。
  const restored = noThrow('恢复孤儿技能', () => createSkill(dataDir, {
    id: 'r11-orphan',
    name: '孤儿账本恢复技能',
    description: '孤儿账本恢复用的描述',
    body: bodyWithAnchors('ORPHAN-BACK'),
  }))
  assert.equal(restored.action, 'updated', '只剩账本时再写必须判 updated（不能当新建冲掉计数）')
  const back = readSkillBySlug(dataDir, 'r11-orphan')
  assert.ok(back !== null, '恢复后必须可读')
  assert.equal(back.meta.id, 'r11-orphan', '账本 id 必须按磁盘位置纠正')
  assert.equal(back.meta.confidence.uses, 4, '孤儿账本的有效计数必须保留')
  assert.equal(back.meta.confidence.helped, 3)
  assert.equal(back.meta.confidence.hurt, 1)
  assert.deepEqual(back.meta.files.map((item) => item.path), ['scripts/keep.py'], '已登记附件必须保留')
  assert.equal(back.meta.pendingCommit, false, '成功写回后 pendingCommit 必须清零')
  assert.ok(back.body.includes('ORPHAN-BACK'))
  assert.deepEqual(noThrow('恢复后列库', () => listSkills(dataDir)).map((item) => item.slug), ['r11-orphan'])
  assert.deepEqual(noThrow('恢复后健康检查', () => validateAllSkills(dataDir)), [], '恢复后健康检查必须干净')
  assert.deepEqual(lockResidueOf(dataDir), [], '恢复写回也不得残留锁')
  console.log('       实测：孤儿账本 → 读 null/列表空/健康干净；id 解析与 5 条写侧入口全受控且字节不变；恢复后 updated（uses 4=3+1、附件保留）')
})

/* -------------------------------------------------------------------------- */
/* 3 ③ skill.json 坏 JSON 的异构形状 + 误报边界                                  */
/* -------------------------------------------------------------------------- */
await check('3 skill.json 两种「读不出」异构形状（尾随垃圾 / 纯空白）同时存在各自进健康检查；合法账本带未知字段不得误报；两条用不同写路径修复', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  createSkill(dataDir, draftSkill({ slug: 'r11-bad-a', body: bodyWithAnchors('BAD-A-BODY') }))
  createSkill(dataDir, draftSkill({ slug: 'r11-bad-b', body: bodyWithAnchors('BAD-B-BODY') }))
  createSkill(dataDir, draftSkill({ slug: 'r11-good-c', body: bodyWithAnchors('GOOD-C-BODY') }))
  const metaOf = (slug) => path.join(skillsRootOf(dataDir), slug, META_FILENAME)

  // A：前半是合法 JSON、后面跟一段垃圾（JSON.parse 抛错）。
  fs.writeFileSync(metaOf('r11-bad-a'), '{"confidence":{"uses":3,"helped":3,"hurt":0}} trailing-garbage\n', 'utf8')
  // B：只有空白字符（空文件的一种现实形态）。
  fs.writeFileSync(metaOf('r11-bad-b'), ' \n\t\n \n', 'utf8')
  // C：合法账本 + 未知字段/嵌套（不得被判损坏）。
  fs.writeFileSync(metaOf('r11-good-c'), JSON.stringify({
    confidence: { uses: 2, helped: 2, hurt: 0 },
    notes: ['ok'],
    'x-unknown': { a: [1, 2], b: null },
  }, null, 2), 'utf8')
  const goodBytes = fs.readFileSync(metaOf('r11-good-c'))

  const readA = noThrow('读取尾随垃圾账本', () => readSkillBySlug(dataDir, 'r11-bad-a'))
  const readB = noThrow('读取纯空白账本', () => readSkillBySlug(dataDir, 'r11-bad-b'))
  const readC = noThrow('读取合法带未知字段账本', () => readSkillBySlug(dataDir, 'r11-good-c'))
  assert.ok(readA !== null && readA.body.includes('BAD-A-BODY'), '坏账本不得让技能消失、不得丢正文')
  assert.ok(readB !== null && readB.body.includes('BAD-B-BODY'), '坏账本不得让技能消失、不得丢正文')
  assert.ok(readC !== null && readC.body.includes('GOOD-C-BODY'), '合法账本必须正常读出正文')
  assert.equal(readA.meta.corrupt, true, '尾随垃圾必须按「账本损坏」处理')
  assert.equal(readB.meta.corrupt, true, '纯空白必须按「账本损坏」处理')
  assert.notEqual(readC.meta.corrupt, true, '合法账本带未知字段不得误报损坏')
  assert.match(String(readA.meta.metaError), /账本损坏/, '尾随垃圾必须带可读诊断')
  assert.match(String(readB.meta.metaError), /账本损坏/, '纯空白必须带可读诊断')
  assert.equal(String(readC.meta.metaError || '').includes('账本损坏'), false, '合法账本不得带损坏诊断')
  assert.deepEqual([readA.meta.confidence.uses, readB.meta.confidence.uses, readC.meta.confidence.uses], [0, 0, 2], '读不出账本按默认值显示，合法账本保留计数')
  assert.equal(noThrow('坏账本下列库', () => listSkills(dataDir)).length, 3, '坏账本不得把技能从列表里拖掉')

  const healthBefore = noThrow('坏账本健康检查', () => validateAllSkills(dataDir))
  assert.deepEqual(healthBefore.map((item) => item.slug), ['r11-bad-a', 'r11-bad-b'], '两个坏账本各报一条，合法账本不得误报')
  assert.ok(healthBefore.every((item) => item.problems.some((problem) => String(problem).includes('账本损坏'))), '健康检查必须点名「账本损坏」')

  // 修复 A：反馈写回路径。
  const repairedA = noThrow('A 反馈写回修复', () => applySkillOutcome(dataDir, 'r11-bad-a', 'helped'))
  assert.equal(repairedA.action, 'feedback', 'A 反馈必须走 feedback 路径')
  const afterA = readSkillBySlug(dataDir, 'r11-bad-a')
  assert.notEqual(afterA.meta.corrupt, true, 'A 写回修复后不得残留 corrupt')
  assert.equal(afterA.meta.confidence.uses, 1, 'A 写回后计数从默认值正常起步')
  assert.ok(afterA.body.includes('BAD-A-BODY'), 'A 写回修复不得丢正文')
  assert.deepEqual(noThrow('A 修复后健康检查', () => validateAllSkills(dataDir)).map((item) => item.slug), ['r11-bad-b'], 'A 修复后只剩 B 报坏')

  // 修复 B：createSkill 更新写回路径。
  noThrow('B 写回修复', () => createSkill(dataDir, draftSkill({ slug: 'r11-bad-b', body: bodyWithAnchors('BAD-B-BACK') })))
  const afterB = readSkillBySlug(dataDir, 'r11-bad-b')
  assert.notEqual(afterB.meta.corrupt, true, 'B 写回修复后不得残留 corrupt')
  assert.ok(afterB.body.includes('BAD-B-BACK'))
  assert.deepEqual(noThrow('B 修复后健康检查', () => validateAllSkills(dataDir)), [], '两条都修复后健康检查必须归零')
  assert.deepEqual(fs.readFileSync(metaOf('r11-good-c')), goodBytes, '未参与的合法账本字节不得被改写')
  console.log(`       实测：尾随垃圾 → corrupt=${readA.meta.corrupt}/uses=${readA.meta.confidence.uses}；纯空白 → corrupt=${readB.meta.corrupt}；未知字段 → corrupt=${readC.meta.corrupt === true}；健康检查 2 → 1 → 0`)
})

/* -------------------------------------------------------------------------- */
/* 4 ④ 名字 >200 字 + 不可见/Bidi/零宽字符                                       */
/* -------------------------------------------------------------------------- */
await check('4 名字 200+ 字且夹 RLO/LRI/PDI、ZWJ、ZWSP、全角空格、制表符、emoji：slug 只含安全字符、名字原样读回、目录/描述有界；按显式 slug 再更新可 updated', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const hostileName = `\u202E${'不可见长名'.repeat(40)}\u202C\u2066\u200D\u200B\u3000\t${'\uD83D\uDE00'.repeat(12)}`
  assert.ok(hostileName.length > 200, '前置：技能名必须超过 200 字')

  const made = noThrow('不可见字符长名 createSkill', () => createSkill(dataDir, {
    name: hostileName,
    description: `不可见字符长名描述${'\uD83D\uDE00'.repeat(400)}`,
    body: bodyWithAnchors('INVISIBLE-NAME-BODY'),
  }))
  assert.ok(made.slug.length > 0 && made.slug.length <= 64, `派生 slug 必须非空且 ≤64，实际 ${made.slug.length}`)
  assert.doesNotThrow(() => assertSafeSlug(made.slug), '派生 slug 必须通过 assertSafeSlug')
  assert.match(made.slug, /^[a-z0-9\u4e00-\u9fa5-]+$/u, '派生 slug 只允许字母/数字/中文/短横')
  assert.equal(INVISIBLE_CHAR_RE.test(made.slug), false, '派生 slug 不得含不可见/双向/零宽/空白字符')
  const root = skillsRootOf(dataDir)
  assert.equal(path.resolve(made.dir).startsWith(`${path.resolve(root)}${path.sep}`), true, '技能目录必须落在 skillsRoot 内')

  const stored = noThrow('读取不可见字符长名技能', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(stored !== null, '长名技能必须能读回')
  assert.equal(stored.name, hostileName, '名字必须原样读回（RLO/LRI/PDI、ZWJ、ZWSP、全角空格、制表符、emoji 都不得被吃掉）')
  assert.ok(stored.body.includes('INVISIBLE-NAME-BODY'))

  // 目录投影：条目名只用 slug，描述 ≤300 且不切出孤立代理码元。
  const state = skillSessionOf('r11-name-s')
  skillGiveDecision({
    sessionId: 'r11-name-s',
    session: { seq: 5, surface: { nodes: [] }, eventAt: () => undefined },
    slug: made.slug,
    body: stored.body,
    visible: new Set(),
  })
  const snapshot = catalogSnapshotOf(state, dataDir)
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), [`engram:${made.slug}`], '目录条目名必须用 slug，不得用超长不可见原名字')
  assert.ok(snapshot.entries[0].name.length <= 80, `目录条目名必须有界，实际 ${snapshot.entries[0].name.length}`)
  assert.ok(snapshot.entries[0].description.length <= 300, `目录描述必须 ≤300，实际 ${snapshot.entries[0].description.length}`)
  assert.equal(LONE_SURROGATE_RE.test(snapshot.entries[0].description), false, '目录描述截断不得切出孤立代理码元')

  // 按显式 slug 再更新：名字换成另一串不可见长名，仍必须 updated 且读回。
  const nextName = `\u200E${'再次长名'.repeat(60)}\u2069`
  assert.ok(nextName.length > 200)
  const updated = noThrow('按显式 slug 再更新不可见长名技能', () => createSkill(dataDir, {
    slug: made.slug,
    name: nextName,
    description: '第二次描述',
    body: bodyWithAnchors('INVISIBLE-NAME-BACK'),
  }))
  assert.equal(updated.action, 'updated', '按显式 slug 再写必须判 updated')
  const back = readSkillBySlug(dataDir, made.slug)
  assert.equal(back.name, nextName, '更新后名字必须原样读回')
  assert.ok(back.body.includes('INVISIBLE-NAME-BACK'))
  assert.deepEqual(noThrow('长名下列库', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])
  console.log(`       实测：不可见长名(${hostileName.length} 码元) → slug=${made.slug}（${made.slug.length} 字符、无不可见字符），名字原样读回`)
})

/* -------------------------------------------------------------------------- */
/* 5 ⑤ 三个进程同时 createSkill 同名                                             */
/* -------------------------------------------------------------------------- */
await check('5 三个进程同时 createSkill 同名：终态单一完整正文、失败方只报并发锁错误、无 .tmp/锁残留；争用结束后普通写入不被拖慢', async () => {
  resetSkillSessions()
  const workDir = newWorkDir('race3')
  const dataDir = path.join(workDir, '.exp')
  createSkill(dataDir, draftSkill({ slug: 'r11-race', body: bodyWithAnchors('RACE3-SEED') }))

  const workerFile = path.join(workDir, 'worker.mjs')
  const skillsUrl = new URL('../skills.js', import.meta.url).href
  const workerSource = [
    "import fs from 'node:fs'",
    `import { createSkill } from ${JSON.stringify(skillsUrl)}`,
    'const [dataDir, outFile, marker] = process.argv.slice(2)',
    'try {',
    "  const made = createSkill(dataDir, { slug: 'r11-race', name: '三进程并发技能', description: 'three-process race', body: '# 何时用\\nrace\\n\\n## 做法\\n- ' + marker + '\\n\\n## 避免\\n- 别混\\n' })",
    "  fs.writeFileSync(outFile, JSON.stringify({ ok: true, action: made.action, commit: made.commit }), 'utf8')",
    '} catch (error) {',
    "  fs.writeFileSync(outFile, JSON.stringify({ ok: false, name: error && error.name, code: error && error.code, message: String(error && error.message) }), 'utf8')",
    '}',
    '',
  ].join('\n')
  fs.writeFileSync(workerFile, workerSource, 'utf8')

  const markers = ['RACE3-ONE', 'RACE3-TWO', 'RACE3-THREE']
  const outFiles = markers.map((_, index) => path.join(workDir, `out-${index}.json`))
  const runWorker = (outFile, marker) => new Promise((resolve) => {
    const child = spawn(process.execPath, [workerFile, dataDir, outFile, marker], { stdio: 'ignore', windowsHide: true })
    child.on('error', (error) => resolve({ spawnError: error }))
    child.on('close', (code) => resolve({ code }))
  })
  const results = await mustNotThrow('三个子进程并发更新同名技能', () => Promise.all(outFiles.map((outFile, index) => runWorker(outFile, markers[index]))))
  for (const [index, result] of results.entries()) {
    assert.equal(result.spawnError, undefined, `子进程 ${index} 必须能启动`)
    assert.equal(result.code, 0, `子进程 ${index} 必须正常退出（受控失败也不许非零退出）`)
  }
  const outcomes = outFiles.map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))
  assert.ok(outcomes.some((outcome) => outcome.ok === true && outcome.action === 'updated'), '三进程争用至少一方必须成功且判 updated')
  for (const outcome of outcomes.filter((item) => item.ok !== true)) {
    assert.match(String(outcome.message), /正在被另一个进程写入/, '失败方必须是可识别的「并发写入」受控错误')
  }

  // 终态：单一目录、正文只来自某一方（不得拼成多个 marker 的混合体）、账本合法、无残留。
  const dirs = fs.readdirSync(skillsRootOf(dataDir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  assert.deepEqual(dirs, ['r11-race'], `同名并发只能留下一个技能目录，实际 ${JSON.stringify(dirs)}`)
  const finalSkill = readSkillBySlug(dataDir, 'r11-race')
  assert.ok(finalSkill !== null, '并发后技能必须读得回')
  const hitMarkers = markers.filter((marker) => finalSkill.body.includes(marker))
  assert.equal(hitMarkers.length, 1, `终态正文必须是某一方的完整内容，实际命中 ${JSON.stringify(hitMarkers)}`)
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(skillsRootOf(dataDir), 'r11-race', META_FILENAME), 'utf8')), '并发后 skill.json 必须仍是合法 JSON')
  assert.deepEqual(tmpResidueOf(path.join(skillsRootOf(dataDir), 'r11-race')), [], '并发后不得残留 .tmp')
  assert.deepEqual(lockResidueOf(dataDir), [], '并发后不得残留技能锁')

  // 争用结束后：普通写入必须立即成功且不被锁超时窗口拖住。
  const started = Date.now()
  const after = noThrow('争用结束后的普通写入', () => createSkill(dataDir, draftSkill({ slug: 'r11-race', body: bodyWithAnchors('RACE3-AFTER') })))
  const elapsed = Date.now() - started
  assert.equal(after.action, 'updated', '争用结束后的写入必须判 updated')
  assert.ok(elapsed < 2000, `争用结束后写入不得等满锁超时窗口（实测 ${elapsed}ms）`)
  assert.ok(readSkillBySlug(dataDir, 'r11-race').body.includes('RACE3-AFTER'))
  console.log(`       实测：三进程终态 marker=${hitMarkers[0]}；失败 ${outcomes.filter((item) => item.ok !== true).length} 方均报并发锁；随后写入 ${elapsed}ms`)
})

/* -------------------------------------------------------------------------- */
/* 6 ⑥ decision.messages 非数组 + decision 本身不可用                            */
/* -------------------------------------------------------------------------- */
await check('6 decision.messages 是字符串/类数组/null 时兜底为数组且不抛、不改原对象；decision 为 null/字符串时原样放行；落盘后同版不再重复发', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r11-msgs', body: bodyWithAnchors('MSGS-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r11-msgs-s'
  const harness = makeFakeSession(6)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  skillGiveDecision({ sessionId, session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })

  const shapes = [
    { label: '字符串', value: 'not-an-array' },
    { label: '类数组对象', value: { 0: { id: 'x' }, length: 1 } },
    { label: 'null', value: null },
  ]
  for (const shape of shapes) {
    const decision = { kind: 'continue', messages: shape.value, toolCalls: [{ id: 'keep-1' }] }
    const out = await mustNotThrow(`${shape.label} messages 的 decision`, () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => decision))
    assert.ok(out !== null && typeof out === 'object', `${shape.label}：必须返回 decision 对象`)
    assert.ok(Array.isArray(out.messages), `${shape.label}：messages 必须兜底为数组`)
    assert.equal(out.messages.length, 1, `${shape.label}：必须只追加一条目录`)
    assert.ok(isCatalog(out.messages[0]), `${shape.label}：追加的必须是技能目录消息`)
    assert.equal(out.kind, 'continue', `${shape.label}：decision 其它字段必须保留`)
    assert.equal(decision.messages, shape.value, `${shape.label}：原 decision 的 messages 必须原样不被改写`)
    assert.equal(decision.toolCalls, out.toolCalls, `${shape.label}：decision 其它字段必须保真（同一引用）`)
  }

  // decision 本身不可用（null / 字符串）：pre-step 抛错会让整轮失败，必须原样放行。
  const nullOut = await mustNotThrow('decision 为 null 的 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => null))
  assert.equal(nullOut, null, 'decision 为 null 必须原样放行')
  const stringOut = await mustNotThrow('decision 为字符串的 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => 'rejected-by-other-hook'))
  assert.equal(stringOut, 'rejected-by-other-hook', 'decision 为字符串必须原样放行')

  // 冻结 decision 且没有 messages 键：追加且不改写原对象，落盘后同版不再重复发。
  const frozen = Object.freeze({ kind: 'continue', toolCalls: Object.freeze([{ id: 'keep-2' }]) })
  const frozenOut = await mustNotThrow('冻结且无 messages 的 decision', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => frozen))
  assert.equal(frozenOut.messages.length, 1, '冻结 decision 必须只追加一条目录')
  assert.ok(isCatalog(frozenOut.messages[0]))
  assert.equal(Object.prototype.hasOwnProperty.call(frozen, 'messages'), false, '原冻结 decision 不得被补上 messages 键')
  assert.equal(frozenOut.toolCalls, frozen.toolCalls, '冻结 decision 的其它字段必须保真')
  harness.commitCatalogs(frozenOut)

  const again = await mustNotThrow('落盘后的第二次 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: [{ id: 'tail-keep' }] })))
  assert.equal(catalogsOf(again).length, 0, '目录已可见且 digest 一致时不得重复发')
  assert.deepEqual(again.messages.map((message) => message.id), ['tail-keep'], '不重复发时不得改动既有 messages')
  console.log('       实测：字符串/类数组/null 三种非数组 messages 均兜底为 [目录]；decision=null/字符串原样放行；落盘后 0 条')
})

/* -------------------------------------------------------------------------- */
/* 7 ⑦ surface.nodes 数组形状但元素是垃圾；空数组；getter 抛错                     */
/* -------------------------------------------------------------------------- */
await check('7 surface.nodes 是数组但夹字符串/NaN/洞/负数/浮点/对象：形状可用但只认严格数字 seq（"5" 不算可见）；空数组与 getter 抛错都只给全文', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r11-nodes', body: bodyWithAnchors('NODES-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r11-nodes-s'
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const suspiciousNodes = ['5', Number.NaN, null, undefined, -1, 1.5, 2 ** 53, '7', { seq: 5 }, true, ['5']]
  const numericNodes = [0, 1, 2, 3, 4, 5, '5', Number.NaN, null]
  const session = { seq: 12, surface: { nodes: suspiciousNodes }, eventAt: () => undefined }
  skillSessionOf(sessionId).skills.set(made.slug, {
    name: made.slug,
    turn: 2,
    chars: body.length,
    bodyHash: bodyHashOf(body),
    givenAt: 5,
    giveCount: 1,
    reuses: 0,
    lastReuseAt: null,
    anchors: skillAnchorsOf(body),
  })

  // 工具入口：可见面里有字符串 '5'、但没有严格数字 5 → 不得判复用。
  const first = noThrow('垃圾 nodes 下命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
  assert.equal(first.mode, 'skill', 'nodes 里的字符串 "5" / 非数字值不得算作可见')
  assert.deepEqual(first.give, { state: 'regive', reason: 'shadowed' }, '可疑元素只能降级为重给全文')
  assert.ok(first.skill.body.includes('NODES-BODY'))
  const entry = skillSessionOf(sessionId).skills.get(made.slug)
  assert.equal(entry.givenAt, 12, '重给后 givenAt 必须落回当前 seq')
  assert.equal(entry.reuses, 0, '可疑元素不得累加复用次数')

  // 反扫：日志里 seq=5 有一条与当前快照同版的目录，但可见面只有字符串 '5'。
  const snapshot = catalogSnapshotOf(skillSessionOf(sessionId), dataDir)
  assert.equal(snapshot.entries.length, 1, '前置：注册表里必须有该技能，目录才非空')
  const catalog = buildCatalogMessage({ entries: snapshot.entries, bodyHashes: snapshot.bodyHashes })
  const harness = makeFakeSession(6)
  harness.events[5] = { seq: 5, type: 'user/message', data: { source: catalog.source, role: 'user' } }
  harness.session.surface.nodes = [...suspiciousNodes]
  const history = noThrow('垃圾 nodes 反扫', () => catalogHistoryOf(harness.session, skillSessionOf(sessionId)))
  assert.equal(history.available, true, '数组形状仍是可用可见面（不该整份降级）')
  assert.equal(history.published, true, '日志里的目录消息必须被反扫到')
  assert.equal(history.visibleSeq, null, '字符串 "5" 不得算作可见的 seq=5')
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const hookOut = await mustNotThrow('垃圾 nodes 下 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: [] })))
  assert.equal(catalogsOf(hookOut).length, 1, '同版目录在日志里但不可见 → 必须补发一条')
  assert.equal(hookOut.messages[0].source.update, true, '本会话曾发过目录 → 必须是整份替换')

  // 可见面换回严格数字 seq（含真实 5）→ 恢复复用。
  harness.session.seq = 13
  harness.session.surface.nodes = [...numericNodes, 6, 7, 8, 9, 10, 11, 12]
  const reused = noThrow('数字 nodes 恢复后命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, harness.session)))
  assert.equal(reused.mode, 'skill-reuse', '可见面里出现严格数字 seq 后必须恢复复用')
  assert.ok(JSON.stringify(reused).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(reused).length}`)

  // 空数组：形状可用、但没有任何可见 seq → 只能重给全文。
  const emptySession = { seq: 12, surface: { nodes: [] }, eventAt: () => undefined }
  const emptyOut = noThrow('空 nodes 下命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, emptySession)))
  assert.equal(emptyOut.mode, 'skill', '空可见面不得判复用')
  assert.deepEqual(emptyOut.give, { state: 'regive', reason: 'shadowed' }, '空可见面必须记 shadowed 重给全文')

  // nodes 是抛错 getter：宿主形状异常时 hook 必须原样放行、工具只给全文。
  const throwingSession = { seq: 12, surface: { get nodes() { throw new Error('surface-boom') } }, eventAt: () => undefined }
  const guardedHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: () => {} })
  const decision = { messages: [{ id: 'keep' }] }
  const guardedOut = await mustNotThrow('nodes getter 抛错时 pre-step', () => guardedHook.listener({ agent: { id: sessionId, session: throwingSession } }, () => decision))
  assert.equal(guardedOut, decision, '可见面读取抛错必须原样放行（pre-step 不得把整轮会话拖垮）')
  assert.equal(guardedHook.isDegraded(), true, '可见面读取抛错必须打降级标记')
  const throwingOut = noThrow('nodes getter 抛错时命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, throwingSession)))
  assert.equal(throwingOut.mode, 'skill', '可见面读取抛错时不得给复用回执（方向安全：宁可多给全文）')
  assert.deepEqual(throwingOut.give, { state: 'regive', reason: 'surface-unavailable' }, '可见面读取抛错必须记 surface-unavailable')
  console.log(`       实测：垃圾 nodes → regive/shadowed（givenAt=${entry.givenAt}）；数字 nodes → 复用；空数组与 getter 抛错 → 全文`)
})

/* -------------------------------------------------------------------------- */
/* 8 ⑧ givenAt 不是安全整数（±Infinity/NaN/'50'/50.5/-5/null/undefined）          */
/* -------------------------------------------------------------------------- */
await check('8 givenAt 是 ±Infinity/NaN/字符串/浮点/负数/null/undefined：一律不得判复用、givenAt 落回 12、reuses 不增；正文也变时记 body-changed；门牌可见后恢复复用', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r11-given', body: bodyWithAnchors('GIVEN-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = { seq: 12, surface: { nodes: [0, 1, 2, 3, 11] }, eventAt: () => undefined }
  const badGivenAt = [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN, '50', 50.5, -5, null, undefined]
  const observed = []

  for (const [index, value] of badGivenAt.entries()) {
    const sessionId = `r11-given-${index}`
    skillSessionOf(sessionId).skills.set(made.slug, {
      name: made.slug,
      turn: 1,
      chars: body.length,
      bodyHash: bodyHashOf(body),
      givenAt: value,
      giveCount: 1,
      reuses: 0,
      lastReuseAt: null,
      anchors: skillAnchorsOf(body),
    })
    const out = noThrow(`givenAt=${String(value)} 的命中`, () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
    const entry = skillSessionOf(sessionId).skills.get(made.slug)
    observed.push({ label: String(value), mode: out.mode, state: out.give && out.give.state, reason: out.give && out.give.reason, givenAt: entry.givenAt, reuses: entry.reuses })
  }

  assert.deepEqual(observed.map((item) => item.mode), badGivenAt.map(() => 'skill'), '给定时间戳不是安全整数时只能给全文，不得给复用回执')
  assert.deepEqual(observed.map((item) => item.state), badGivenAt.map(() => 'regive'), '八种坏 givenAt 都必须判 regive')
  assert.deepEqual(observed.map((item) => item.reason), badGivenAt.map(() => 'shadowed'), '正文未变时坏 givenAt 的原因必须是 shadowed（不得当成可见）')
  assert.deepEqual(observed.map((item) => item.givenAt), badGivenAt.map(() => 12), '重给后 givenAt 必须落回当前 seq（12）')
  assert.deepEqual(observed.map((item) => item.reuses), badGivenAt.map(() => 0), '坏 givenAt 不得累加复用次数')
  assert.ok(observed.every((item) => Number.isSafeInteger(item.givenAt)), '注册表里的 givenAt 必须是安全整数')

  // 正文也变了 + 坏 givenAt：原因必须是 body-changed（正文变化优先于可见面判定）。
  const bodyChangedId = 'r11-given-body'
  skillSessionOf(bodyChangedId).skills.set(made.slug, {
    name: made.slug,
    turn: 1,
    chars: 10,
    bodyHash: bodyHashOf('旧的正文（已不匹配）'),
    givenAt: Number.POSITIVE_INFINITY,
    giveCount: 1,
    reuses: 0,
    lastReuseAt: null,
    anchors: ['## 旧做法'],
  })
  const changed = noThrow('正文变化 + 坏 givenAt 的命中', () => recall.execute({ skill: made.slug }, hostExec(bodyChangedId, session)))
  assert.equal(changed.mode, 'skill', '正文变化时必须给全文')
  assert.deepEqual(changed.give, { state: 'regive', reason: 'body-changed' }, '正文变化必须记 body-changed')
  assert.equal(skillSessionOf(bodyChangedId).skills.get(made.slug).givenAt, 12, '正文变化重给后 givenAt 也必须落回 12')
  assert.equal(skillSessionOf(bodyChangedId).skills.get(made.slug).reuses, 0, '正文变化重给不得累加复用次数')

  // 自愈：把重给时的 12 放进可见面 → 下一次必须恢复复用（不粘在 regive）。
  const healId = 'r11-given-0'
  const healSession = { seq: 13, surface: { nodes: [0, 1, 2, 3, 11, 12] }, eventAt: () => undefined }
  const healed = noThrow('坏 givenAt 修复后的下一次命中', () => recall.execute({ skill: made.slug }, hostExec(healId, healSession)))
  assert.equal(healed.mode, 'skill-reuse', 'givenAt 落回可见面后必须恢复复用')
  assert.ok(JSON.stringify(healed).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(healed).length}`)
  assert.equal(Array.isArray(healed.anchors) && healed.anchors.length, 3, '§10 定稿：复用回执必须带 3 条锚点')
  assert.match(String(healed.note), /engram_recall\(\{skill:'r11-given', load:true\}\)/, '复用回执必须带 load:true 重取指引')
  assert.equal(skillSessionOf(healId).skills.get(made.slug).reuses, 1, '恢复复用后 reuses 必须为 1')

  const rows = readUsage(dataDir, 50).filter((row) => row.session === sessionHashOf(healId))
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse'], 'usage 必须如实记一次全文 + 一次复用')
  assert.deepEqual(rows.map((row) => row.reused), ['regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['shadowed', 'visible'])
  console.log(`       实测：${badGivenAt.length} 种坏 givenAt → 全 regive/shadowed 且 givenAt 落回 12；正文变化记 body-changed；门牌可见后 ${healed.mode}（reuses=1，回执 ${JSON.stringify(healed).length} 字）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
