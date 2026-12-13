/**
 * 迭代 R10 · 健壮性（第十轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录/补发）。
 *
 * 与既有九轮健壮性测试的换位说明（避免「改名重跑」；R1=iter-robust，R2..R9=iter-r2..r9-robust）：
 * 任务书的 8 个角度在 R8/R9 已各打过一轮，本轮**每个角度都换到 R8/R9 没断言过的那一侧**：
 * - ① `.exp` 只读：R8 打整个 dataDir 只读、R9 把 `.locks` 恢复可写打「锁内写正文失败」。本轮打
 *   **只读发生在 git 提交阶段**（skills/ 与 .locks 都可写、只有 .git 不可写）：写正文必须成功、
 *   `commit=false` 且 `pendingCommit=true`，不得抛错/丢正文；恢复 .git 后再写必须提交成功并把标记清零。
 *   并补 `.locks` 被普通文件占用时写入口受控报错、现场不坏、清掉占用后恢复。
 * - ② 只有 skill.json 没有 SKILL.md：R8 顶层孤儿账本完整、R9 顶层孤儿账本损坏。本轮换到**套件子路径**
 *   （`suite/sub`，账本里 id 还是旧的顶层名，且带 files/confidence/pendingCommit）：读/列/校验不崩，
 *   `createSkill` 判 updated 且保留计数/附件、纠正 id、锁不落子目录；另补 SKILL.md 被**目录**占用的
 *   写入受控失败与清理后恢复（R3 只验了读路径）。
 * - ③ skill.json 坏 JSON：R8 语法非法、R9 合法非对象。本轮打**带 UTF-8 BOM 的合法 JSON**（JSON.parse
 *   读不出 → 必须 corrupt + 进健康检查，写回修复）与**原型污染键**（`__proto__`/`constructor`：
 *   读路径不得污染 Object.prototype，正文/健康检查照常）。
 * - ④ 技能名 >200 字：R8 纯中文 300 字、R9 emoji/ZWJ 1.95 万码元。本轮打**路径敌意**长名
 *   （`../../`、反斜杠、盘符样片段、NUL、Windows 保留字样）：派生 slug 必须过 assertSafeSlug、
 *   不越出 skillsRoot、名字原样落盘读回、目录条目仍用安全 slug。
 * - ⑤ 并发 createSkill 同名：R8 两进程从空库并发、R9 外部锁新鲜/陈锁。本轮打**已有技能的双进程并发更新**
 *   （最终正文必须是某一方的完整内容，不得拼成混合体），并验**不同 dataDir 的同名锁互不阻塞**。
 * - ⑥ decision.messages 为 undefined：R8 缺键/显式 undefined/冻结对象、R9 冻结数组里已有目录。本轮打
 *   **冻结数组里夹着 null/undefined 洞 + 目录在中间**：必须原位替换、洞与其它消息保真、原数组不变；
 *   且落盘后同版不再重复发。
 * - ⑦ surface.nodes 是 Set：R8 验降级、R9 验 Set→数组恢复。本轮打**冻结数组 + 重复/乱序 seq**（可用且
 *   不得被原地改写）与 **Map 这种「非数组但可迭代」形状**（必须降级）→ 再换回冻结数组后复用恢复。
 * - ⑧ givenAt 大于 seq：R8 验三态、R9 验五条分支与 lastCatalogSeq。本轮打**倒流后的自愈生命周期**：
 *   伪造 givenAt=50 > seq=12 且可见面里就有 50 → 必须 regive 并落回 12；下一步可见面含 12 → 必须
 *   恢复复用（reuses=1），usage 两行如实记 regive→reuse；复用回执仍带 3 条锚点且 ≤400 字。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》
 * §3.1（注册表纯内存/方向安全）、§3.2（目录消息/两套文案）、§3.3（可见面反扫与补发）、
 * §3.4（三态/≤400 字回执/givenAt 语义）、§3.5（重取入口）、§3.6（usage 旁路记账）、
 * §7.1（健壮性：异常与边界）、§8（回滚/风险）、§10（定稿：3 条锚点）。
 *
 * 纪律：本文件只读业务实现、不改业务代码；断言按上述判据写死（不为变绿放宽）。
 * Run: node kernel/tests/iter-r10-robust.test.mjs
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

const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r10-${tag}-`))
const newDataDir = () => path.join(newWorkDir('robust'), '.exp')

const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第十轮健壮性用例时。',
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
  slug: 'r10-alpha',
  name: '第十轮健壮性技能',
  description: '第十轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r10'],
  derivedFrom: ['ex_r10'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: bodyWithAnchors('r10 正文'),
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

/** 写探测：返回 true 表示「确实写不进去」（只读生效）。 */
function writeIsBlocked(dir) {
  const probe = path.join(dir, `.r10-write-probe-${process.pid}`)
  try {
    fs.writeFileSync(probe, 'x', 'utf8')
    fs.unlinkSync(probe)
    return false
  } catch {
    return true
  }
}

const WRITE_DENIED_CODES = new Set(['EPERM', 'EACCES', 'EROFS', 'EBUSY', 'EISDIR', 'ENOTEMPTY', 'ENOTDIR', 'EEXIST'])

/* -------------------------------------------------------------------------- */
/* 1 ① 写正文可写、git 提交不可写（以及 .locks 被文件占用）：报错可控/不丢数据     */
/* -------------------------------------------------------------------------- */
await check('1 只有 .git 只读（提交阶段失败）：正文照写、commit=false+pendingCommit=true 不抛；恢复后提交清零；.locks 被文件占用时受控报错', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r10-git', body: bodyWithAnchors('GIT-READONLY-BEFORE') }))
  const skillDir = path.join(skillsRootOf(dataDir), made.slug)
  const skillFile = path.join(skillDir, SKILL_FILENAME)
  const metaFile = path.join(skillDir, META_FILENAME)
  const gitDir = path.join(dataDir, '.git')
  assert.equal(fs.existsSync(gitDir), true, '前置：createSkill 必须已经初始化 dataDir/.git')

  // 只让 .git 不可写：skills/ 与 .locks 仍可写，失败点落在 git 提交（不是写正文）。
  setDirReadOnly(gitDir)
  try {
    assert.equal(writeIsBlocked(gitDir), true, '前置：.git 只读必须真的生效（否则本用例不成立）')
    assert.equal(writeIsBlocked(skillDir), false, '前置：技能目录必须仍可写（失败点只能在提交）')
    const beforeMeta = fs.readFileSync(metaFile)
    const started = Date.now()
    const updated = noThrow('提交失败时更新技能', () => createSkill(dataDir, draftSkill({ slug: 'r10-git', body: bodyWithAnchors('GIT-READONLY-AFTER') })))
    const elapsed = Date.now() - started
    assert.equal(updated.action, 'updated', '既有技能必须判 updated')
    assert.equal(updated.commit, false, 'git 提交失败必须如实返回 commit=false（不得假装提交成功）')
    const written = readSkillBySlug(dataDir, 'r10-git')
    assert.ok(written !== null, '提交失败后技能必须仍可读回')
    assert.ok(written.body.includes('GIT-READONLY-AFTER'), '提交失败绝不能丢正文：磁盘内容必须是本次写入的完整正文')
    assert.equal(written.meta.pendingCommit, true, '提交失败必须把 pendingCommit 置 true（界面/后续提交据此补救）')
    assert.notDeepEqual(fs.readFileSync(metaFile), beforeMeta, 'skill.json 应被本次写回（pendingCommit=true 的新账本）')
    assert.deepEqual(fs.readdirSync(skillDir).filter((name) => name.includes('.tmp')), [], '提交失败不得残留 .tmp')
    assert.equal(fs.existsSync(path.join(gitDir, 'index.lock')), false, '提交失败不得留下 git index.lock')
    console.log(`       实测：.git 只读 → action=updated commit=${updated.commit} pendingCommit=${written.meta.pendingCommit}（等待约 ${elapsed}ms）`)
  } finally {
    setDirWritable(gitDir)
  }

  // 恢复后：下一次写必须提交成功，并把 pendingCommit 清零（不能永久「待补提交」）。
  const recovered = noThrow('恢复 .git 后更新技能', () => createSkill(dataDir, draftSkill({ slug: 'r10-git', body: bodyWithAnchors('GIT-READONLY-BACK') })))
  assert.equal(recovered.action, 'updated')
  assert.equal(recovered.commit, true, '恢复 .git 写权限后必须提交成功')
  const afterRecover = readSkillBySlug(dataDir, 'r10-git')
  assert.ok(afterRecover.body.includes('GIT-READONLY-BACK'))
  assert.equal(afterRecover.meta.pendingCommit, false, '提交成功必须把 pendingCommit 清回 false')

  // 补：`.locks` 路径被普通文件占用（不是目录）——锁基础设施不可用也必须受控失败、现场不坏。
  const locksPath = path.join(dataDir, '.locks')
  fs.rmSync(locksPath, { recursive: true, force: true })
  fs.writeFileSync(locksPath, 'occupied-by-file', 'utf8')
  const bytesBefore = fs.readFileSync(skillFile)
  const locksError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r10-locks-file' })))
  assert.ok(locksError instanceof Error, '.locks 被文件占用时 createSkill 必须抛受控 Error')
  assert.ok(WRITE_DENIED_CODES.has(String(locksError.code)), `.locks 被占用时错误码应可识别，实际 ${locksError && locksError.code}`)
  assert.ok(String(locksError.message).length > 0, '.locks 被占用时错误必须有可读消息')
  assert.equal(fs.readFileSync(locksPath, 'utf8'), 'occupied-by-file', '失败不得改坏占用 .locks 的文件')
  assert.equal(fs.existsSync(path.join(skillsRootOf(dataDir), 'r10-locks-file')), false, '失败不得创建半个技能目录')
  assert.deepEqual(fs.readFileSync(skillFile), bytesBefore, '失败不得改动既有技能正文的字节')
  console.log(`       实测：.locks 被文件占用 → ${locksError.code}（无半成品、既有字节不变）`)

  fs.unlinkSync(locksPath)
  const recoveredLocks = noThrow('清掉 .locks 占用后新建技能', () => createSkill(dataDir, draftSkill({ slug: 'r10-locks-file' })))
  assert.equal(recoveredLocks.action, 'created')
  assert.equal(fs.existsSync(path.join(skillsRootOf(dataDir), 'r10-locks-file', SKILL_FILENAME)), true)
  assert.deepEqual(fs.readdirSync(locksPath).filter((name) => name.endsWith('.lock')), [], '恢复后也不得残留技能锁')
})

/* -------------------------------------------------------------------------- */
/* 2 ② 只有 skill.json 没有 SKILL.md：套件子路径孤儿 + SKILL.md 被目录占用        */
/* -------------------------------------------------------------------------- */
await check('2 套件子路径只剩 skill.json（旧 id/带附件/待提交）：读/列/校验不崩，updated 保留计数与附件、纠正 id；SKILL.md 被目录占用时写入受控失败、清理后恢复', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const id = 'suite/sub'
  const skillDir = path.join(skillsRootOf(dataDir), 'suite', 'sub')
  fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true })
  fs.writeFileSync(path.join(skillDir, 'scripts', 'x.py'), 'print("r10")\n', 'utf8')
  fs.writeFileSync(path.join(skillDir, META_FILENAME), JSON.stringify({
    id: 'stale-top-level',
    typeName: '套件',
    confidence: { uses: 4, helped: 3, hurt: 1, lastUsedAt: null },
    files: [{ path: 'scripts/x.py', bytes: 12 }],
    derivedFrom: ['ex_r10'],
    pendingCommit: true,
  }, null, 2), 'utf8')

  // 读路径：缺正文按不存在处理，不得让整个套件/整库读取抛错。
  assert.equal(noThrow('孤儿账本 readSkillBySlug', () => readSkillBySlug(dataDir, id)), null)
  assert.deepEqual(noThrow('孤儿账本 listSkills', () => listSkills(dataDir)), [], '缺 SKILL.md 的技能不得出现在列表里，但也不能抛')
  assert.deepEqual(noThrow('孤儿账本 validateAllSkills', () => validateAllSkills(dataDir)), [], '无正文的孤儿不进健康检查，但不得抛')

  // 写路径：只剩账本 → updated（不是 created），计数/附件/来源必须保留，旧 id 被磁盘位置纠正。
  const restored = noThrow('恢复套件子技能', () => createSkill(dataDir, {
    id,
    name: '子技能',
    description: '套件子技能描述',
    body: bodyWithAnchors('SUITE-SUB-BACK'),
  }))
  assert.equal(restored.action, 'updated', '只剩账本时再写必须判 updated')
  const back = readSkillBySlug(dataDir, id)
  assert.ok(back !== null, '恢复后套件子技能必须可读')
  assert.equal(back.meta.id, id, '账本里的旧 id 必须按磁盘位置纠正')
  assert.equal(back.meta.confidence.uses, 4, '孤儿账本的有效计数必须保留')
  assert.equal(back.meta.confidence.helped, 3)
  assert.equal(back.meta.confidence.hurt, 1)
  assert.deepEqual(back.meta.files.map((item) => item.path), ['scripts/x.py'], '已登记附件必须保留')
  assert.equal(back.meta.pendingCommit, false, '成功写回后 pendingCommit 必须清零')
  assert.deepEqual(noThrow('恢复后列库', () => listSkills(dataDir)).map((item) => item.slug), [id])
  assert.deepEqual(noThrow('恢复后健康检查', () => validateAllSkills(dataDir)), [])
  assert.deepEqual(fs.readdirSync(path.join(dataDir, '.locks')), [], '套件子路径的锁必须落在 dataDir/.locks，不得在 suite/ 下建锁目录')
  assert.equal(fs.existsSync(path.join(skillsRootOf(dataDir), 'suite', '.locks')), false, '不得在套件目录里创建 .locks')

  // SKILL.md 被目录占用：单条坏技能不拖垮读取；写入必须受控失败、账本/正文不被改坏、无 .tmp/锁残留。
  const dirSkill = noThrow('创建 SKILL.md 被占用的技能', () => createSkill(dataDir, draftSkill({ slug: 'r10-eisdir', body: bodyWithAnchors('EISDIR-BEFORE') })))
  const dirSkillDir = path.join(skillsRootOf(dataDir), dirSkill.slug)
  const dirSkillFile = path.join(dirSkillDir, SKILL_FILENAME)
  const dirMetaFile = path.join(dirSkillDir, META_FILENAME)
  fs.rmSync(dirSkillFile)
  fs.mkdirSync(dirSkillFile)
  fs.writeFileSync(path.join(dirSkillFile, 'keep.txt'), 'do-not-delete-me', 'utf8')
  assert.equal(noThrow('SKILL.md 是目录时 readSkillBySlug', () => readSkillBySlug(dataDir, 'r10-eisdir')), null, 'EISDIR 读路径必须按不存在处理')
  const metaBytesBefore = fs.readFileSync(dirMetaFile)
  const writeError = catchErrorOf(() => createSkill(dataDir, draftSkill({ slug: 'r10-eisdir', body: bodyWithAnchors('EISDIR-AFTER') })))
  assert.ok(writeError instanceof Error, 'SKILL.md 被目录占用时 createSkill 必须抛受控 Error')
  assert.ok(WRITE_DENIED_CODES.has(String(writeError.code)), `错误码应可识别，实际 ${writeError && writeError.code}`)
  assert.ok(String(writeError.message).length > 0, '错误要有可读消息')
  assert.deepEqual(fs.readFileSync(dirMetaFile), metaBytesBefore, '失败不得改写 skill.json')
  assert.deepEqual(fs.readdirSync(dirSkillDir).filter((name) => name.includes('.tmp')), [], '失败不得残留 .tmp')
  assert.deepEqual(fs.readdirSync(path.join(dataDir, '.locks')), [], '失败必须释放技能锁')
  assert.equal(fs.readFileSync(path.join(dirSkillFile, 'keep.txt'), 'utf8'), 'do-not-delete-me', '失败不得递归删除被占用的目录内容')

  fs.rmSync(dirSkillFile, { recursive: true, force: true })
  const recoveredDir = noThrow('清掉目录占用后恢复技能', () => createSkill(dataDir, draftSkill({ slug: 'r10-eisdir', body: bodyWithAnchors('EISDIR-BACK') })))
  assert.equal(recoveredDir.action, 'updated', '类型修好后写路径必须判 updated')
  assert.ok(readSkillBySlug(dataDir, 'r10-eisdir').body.includes('EISDIR-BACK'))
  assert.deepEqual(fs.readdirSync(dirSkillDir).filter((name) => name.includes('.tmp')), [], '恢复写回也不得残留 .tmp')
})

/* -------------------------------------------------------------------------- */
/* 3 ③ skill.json 带 BOM / 原型污染键：读路径与健康检查可控                        */
/* -------------------------------------------------------------------------- */
await check('3 skill.json 带 UTF-8 BOM（合法 JSON 但 readFile+JSON.parse 读不出）：corrupt+健康检查、正文照常、写回修复；__proto__/constructor 键不得污染 Object.prototype', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r10-bom', body: bodyWithAnchors('BOM-BODY') }))
  const metaFile = path.join(skillsRootOf(dataDir), made.slug, META_FILENAME)
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')

  // BOM + 合法 JSON：JSON.parse 不认 BOM → 必须按「账本存在但读不出来」处理，不能静默当默认账本。
  fs.writeFileSync(metaFile, `\uFEFF${JSON.stringify({ confidence: { uses: 2, helped: 2, hurt: 0 } })}`, 'utf8')
  const bom = noThrow('读取 BOM 账本', () => readSkillBySlug(dataDir, 'r10-bom'))
  assert.ok(bom !== null, 'BOM 账本不得让技能消失')
  assert.ok(bom.body.includes('BOM-BODY'), 'BOM 账本不得丢正文')
  assert.equal(bom.meta.corrupt, true, 'BOM 账本必须挂 corrupt（不能静默按默认账本）')
  assert.ok(String(bom.meta.metaError).includes('账本损坏'), 'BOM 账本必须带可读诊断')
  assert.equal(bom.meta.confidence.uses, 0, '读不出账本时按默认值显示')
  const bomHealth = noThrow('BOM 账本健康检查', () => validateAllSkills(dataDir))
  assert.equal(bomHealth.length, 1, 'BOM 坏账本必须进健康检查')
  assert.deepEqual(bomHealth[0].slug, 'r10-bom')
  assert.equal(noThrow('BOM 下列库', () => listSkills(dataDir)).length, 1, '坏账本不得把技能从列表里拖掉')
  const bomPayload = noThrow('BOM 下 engram_recall', () => recall.execute({ skill: 'r10-bom' }, hostExec('r10-bom-s', { seq: 1, surface: { nodes: [] }, eventAt: () => undefined })))
  assert.equal(bomPayload.mode, 'skill', '坏账本不得阻断技能正文')
  assert.ok(bomPayload.skill.body.includes('BOM-BODY'))

  // 写回修复：成功反馈后 corrupt 标记与健康问题必须消失（与 R8 D2 同口径）。
  const repaired = noThrow('BOM 账本写回修复', () => applySkillOutcome(dataDir, 'r10-bom', 'helped'))
  assert.equal(repaired.action, 'feedback')
  const afterRepair = readSkillBySlug(dataDir, 'r10-bom')
  assert.notEqual(afterRepair.meta.corrupt, true, '写回修复后不得残留 corrupt=true')
  assert.equal(afterRepair.meta.confidence.uses, 1, '写回后计数从默认值正常起步')
  assert.deepEqual(noThrow('BOM 修复后健康检查', () => validateAllSkills(dataDir)), [], '写回修复后健康检查必须干净')

  // 原型污染键：JSON.parse 会生成自有 __proto__/constructor 属性；读路径不得把它们写进 Object.prototype。
  const protoBefore = {
    polluted: Object.prototype.polluted,
    p2: Object.prototype.p2,
    protoOwn: Object.prototype.hasOwnProperty('polluted'),
  }
  fs.writeFileSync(metaFile, JSON.stringify({
    __proto__: { polluted: true },
    constructor: { prototype: { p2: true } },
    confidence: { uses: 1, helped: 1, hurt: 0 },
  }), 'utf8')
  const proto = noThrow('读取原型污染账本', () => readSkillBySlug(dataDir, 'r10-bom'))
  assert.ok(proto !== null && proto.body.includes('BOM-BODY'), '原型污染键不得让正文丢失')
  assert.equal(({}).polluted, protoBefore.polluted, '__proto__ 键不得污染 Object.prototype.polluted')
  assert.equal(({}).p2, protoBefore.p2, 'constructor.prototype 键不得污染 Object.prototype.p2')
  assert.equal(Object.prototype.hasOwnProperty('polluted'), protoBefore.protoOwn)
  assert.equal(proto.meta.confidence.uses, 1, '带污染键的账本仍应读出有效计数')
  assert.deepEqual(noThrow('污染键账本健康检查', () => validateAllSkills(dataDir)), [], '污染键本身不得产生健康问题')
  console.log(`       实测：BOM → corrupt=true/health=1、写回修复后 health=0；__proto__/constructor 未污染原型`)
})

/* -------------------------------------------------------------------------- */
/* 4 ④ 名字 >200 字且路径敌意：slug 安全有界、不越 skillsRoot、名字原样读回        */
/* -------------------------------------------------------------------------- */
await check('4 名字 200+ 且含 ../、反斜杠、盘符样片段、NUL、保留字样：slug 过 assertSafeSlug、不越出 skillsRoot、名字原样读回、目录条目仍安全', () => {
  resetSkillSessions()
  const base = newWorkDir('name')
  const dataDir = path.join(base, '.exp')
  const hostileName = `../../evil-${'a'.repeat(240)}\\..\\CON\u0000:end`
  assert.ok(hostileName.length > 200, '前置：技能名必须超过 200 字')
  const made = noThrow('路径敌意长名 createSkill', () => createSkill(dataDir, {
    name: hostileName,
    description: '路径敌意长名的描述'.repeat(60),
    body: bodyWithAnchors('HOSTILE-NAME-BODY'),
  }))
  assert.ok(made.slug.length > 0 && made.slug.length <= 64, `派生 slug 必须非空且 ≤64，实际 ${made.slug.length}`)
  assert.doesNotThrow(() => assertSafeSlug(made.slug), '派生 slug 必须通过 assertSafeSlug')
  assert.equal(/[\\/:*?"<>|\u0000-\u001f]/.test(made.slug), false, '派生 slug 不得含路径/控制字符')

  const root = skillsRootOf(dataDir)
  assert.equal(path.resolve(made.dir).startsWith(`${path.resolve(root)}${path.sep}`), true, '技能目录必须落在 skillsRoot 内')
  assert.deepEqual(
    fs.readdirSync(base).filter((name) => name !== '.exp'),
    [],
    '技能写入不得在 dataDir 之外留任何文件/目录',
  )
  const stored = noThrow('读取路径敌意长名技能', () => readSkillBySlug(dataDir, made.slug))
  assert.ok(stored !== null, '长名技能必须能读回')
  assert.equal(stored.name, hostileName, '路径敌意名字必须原样落盘读回（含 NUL 也不得被截断/改写）')
  assert.ok(stored.body.includes('HOSTILE-NAME-BODY'))
  assert.deepEqual(noThrow('长名下列库', () => listSkills(dataDir)).map((item) => item.slug), [made.slug])

  // 目录投影：条目名只带安全 slug（不随名字无限变长/不带路径），描述 ≤300 且不切出孤立代理。
  const state = skillSessionOf('r10-hostile-s')
  skillGiveDecision({ sessionId: 'r10-hostile-s', session: { seq: 5, surface: { nodes: [] }, eventAt: () => undefined }, slug: made.slug, body: stored.body, visible: new Set() })
  const snapshot = catalogSnapshotOf(state, dataDir)
  assert.deepEqual(snapshot.entries.map((entry) => entry.name), [`engram:${made.slug}`], '目录条目名必须用 slug，不得用超长原名字')
  assert.ok(snapshot.entries[0].name.length <= 80, `目录条目名必须有界，实际 ${snapshot.entries[0].name.length}`)
  assert.ok(snapshot.entries[0].description.length <= 300, `目录描述必须 ≤300，实际 ${snapshot.entries[0].description.length}`)
  assert.equal(LONE_SURROGATE_RE.test(snapshot.entries[0].description), false, '目录描述截断不得切出孤立代理码元')
  console.log(`       实测：敌意长名(${hostileName.length} 码元) → slug=${made.slug}（${made.slug.length} 字符），只写进 skillsRoot`)
})

/* -------------------------------------------------------------------------- */
/* 5 ⑤ 并发 createSkill 同名：已有技能双进程并发更新 + 跨 dataDir 锁互不阻塞       */
/* -------------------------------------------------------------------------- */
await check('5 已有技能的双进程并发更新：最终正文是某一方的完整内容（不混合）、无脏 JSON/.tmp/锁；不同 dataDir 同名锁互不阻塞', async () => {
  resetSkillSessions()
  const workDir = newWorkDir('race')
  const dataDir = path.join(workDir, '.exp')
  createSkill(dataDir, draftSkill({ slug: 'r10-race', body: bodyWithAnchors('RACE-SEED') }))

  const workerFile = path.join(workDir, 'worker.mjs')
  const skillsUrl = new URL('../skills.js', import.meta.url).href
  const workerSource = [
    "import fs from 'node:fs'",
    `import { createSkill } from ${JSON.stringify(skillsUrl)}`,
    'const [dataDir, outFile, marker] = process.argv.slice(2)',
    'try {',
    "  const made = createSkill(dataDir, { slug: 'r10-race', name: '并发更新技能', description: 'concurrent update', body: '# 何时用\\nrace\\n\\n## 做法\\n- ' + marker + '\\n\\n## 避免\\n- 别混\\n' })",
    "  fs.writeFileSync(outFile, JSON.stringify({ ok: true, action: made.action }), 'utf8')",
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
  const results = await mustNotThrow('两个子进程并发更新同名技能', () => Promise.all([
    runWorker(outA, 'RACE-UPDATE-ONE'),
    runWorker(outB, 'RACE-UPDATE-TWO'),
  ]))
  assert.equal(results[0].spawnError, undefined, '子进程 A 必须能启动')
  assert.equal(results[1].spawnError, undefined, '子进程 B 必须能启动')
  assert.equal(results[0].code, 0, '子进程 A 必须正常退出')
  assert.equal(results[1].code, 0, '子进程 B 必须正常退出')
  const outcomes = [outA, outB].map((file) => JSON.parse(fs.readFileSync(file, 'utf8')))
  assert.ok(outcomes.some((outcome) => outcome.ok === true && outcome.action === 'updated'), '并发更新至少有一方必须成功且判 updated')
  for (const outcome of outcomes.filter((item) => item.ok !== true)) {
    assert.match(String(outcome.message), /正在被另一个进程写入/, '失败方必须是可识别的「并发写入」受控错误')
  }

  // 最终磁盘状态：单一目录、正文完整来自某一方（不得拼成「两个 marker 都在」的混合体）。
  const dirs = fs.readdirSync(skillsRootOf(dataDir), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  assert.deepEqual(dirs, ['r10-race'], `同名并发只能留下一个技能目录，实际 ${JSON.stringify(dirs)}`)
  const finalSkill = readSkillBySlug(dataDir, 'r10-race')
  assert.ok(finalSkill !== null, '并发后技能必须读得回')
  const markers = ['RACE-UPDATE-ONE', 'RACE-UPDATE-TWO'].filter((marker) => finalSkill.body.includes(marker))
  assert.equal(markers.length, 1, `最终正文必须是某一方的完整内容，实际命中 ${JSON.stringify(markers)}`)
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(path.join(skillsRootOf(dataDir), 'r10-race', META_FILENAME), 'utf8')), '并发后 skill.json 必须仍是合法 JSON')
  assert.deepEqual(fs.readdirSync(path.join(skillsRootOf(dataDir), 'r10-race')).filter((name) => name.includes('.tmp')), [], '并发后不得残留 .tmp')
  assert.deepEqual(fs.readdirSync(path.join(dataDir, '.locks')).filter((name) => name.endsWith('.lock')), [], '并发后不得残留技能锁')

  // 不同 dataDir 的同名锁必须互不阻塞（锁按 dataDir 隔离）：另一个库持有同名新鲜锁也不影响本库。
  const otherWork = newWorkDir('race-cross')
  const otherDataDir = path.join(otherWork, '.exp')
  const other = createSkill(otherDataDir, draftSkill({ slug: 'r10-cross', body: bodyWithAnchors('CROSS-OTHER') }))
  assert.equal(other.action, 'created')
  fs.mkdirSync(path.join(otherDataDir, '.locks'), { recursive: true })
  fs.writeFileSync(path.join(otherDataDir, '.locks', 'r10-cross.lock'), `${process.pid} ${Date.now()}`, 'utf8')
  const startedCross = Date.now()
  const local = noThrow('不同 dataDir 的同名写入', () => createSkill(dataDir, draftSkill({ slug: 'r10-cross', body: bodyWithAnchors('CROSS-LOCAL') })))
  const elapsedCross = Date.now() - startedCross
  assert.equal(local.action, 'created', '另一个 dataDir 持有同名锁时，本库同名技能仍必须能独立创建')
  assert.ok(elapsedCross < 2000, `跨库同名锁不得让本库等待锁超时窗口（实测 ${elapsedCross}ms）`)
  console.log(`       实测：并发更新终态 marker=${markers[0]}；跨 dataDir 同名写入耗时 ${elapsedCross}ms`)
})

/* -------------------------------------------------------------------------- */
/* 6 ⑥ decision.messages 为 undefined / 冻结数组带 null、undefined 洞：原位替换     */
/* -------------------------------------------------------------------------- */
await check('6 decision 冻结且 messages 缺键：追加一条；冻结数组夹 null/undefined 洞、目录在中间：原位替换、洞与其它消息保真、原数组不变', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r10-msgs', body: bodyWithAnchors('MSGS-ONE') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r10-msgs-s'
  const harness = makeFakeSession(9)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  skillGiveDecision({ sessionId, session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })

  // A：冻结 decision 且完全没有 messages 键（任务书的 undefined 的另一侧：缺键 + 冻结）。
  const toolCalls = Object.freeze([{ id: 'keep-1' }])
  const frozenA = Object.freeze({ kind: 'continue', toolCalls })
  const outA = await mustNotThrow('messages 缺键的冻结 decision', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => frozenA))
  assert.ok(Array.isArray(outA.messages), '追加后 messages 必须是数组')
  assert.equal(outA.messages.length, 1, '必须追加且只追加一条目录')
  assert.ok(isCatalog(outA.messages[0]), '追加的必须是技能目录消息')
  assert.equal(outA.messages[0].source.update, undefined, '此前没有目录消息 → 首发目录')
  assert.equal(Object.prototype.hasOwnProperty.call(frozenA, 'messages'), false, '原冻结 decision 不得被补上 messages 键')
  assert.equal(outA.kind, 'continue', 'decision 其它字段必须原样保留')
  assert.equal(outA.toolCalls, toolCalls, 'decision 其它字段必须保真（同一引用）')
  harness.commitCatalogs(outA)

  // 正文变化 → digest 变化，下一次必须发替换目录；数组里夹 null/undefined 洞，目录在中间。
  fs.appendFileSync(path.join(skillsRootOf(dataDir), made.slug, SKILL_FILENAME), '\n## 新节\nchanged\n', 'utf8')
  const oldCatalog = outA.messages[0]
  const tail = { id: 'tail-keep' }
  const oldMessages = Object.freeze([null, oldCatalog, undefined, tail])
  const frozenB = Object.freeze({ kind: 'continue', messages: oldMessages })
  const outB = await mustNotThrow('冻结数组夹洞的 decision', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => frozenB))
  assert.equal(outB.messages.length, 4, '原位替换不得新增消息')
  assert.equal(outB.messages[0], null, '数组里的 null 洞必须保真')
  assert.equal(outB.messages[2], undefined, '数组里的 undefined 洞必须保真')
  assert.equal(outB.messages[3], tail, '其它消息必须保真（同一引用）')
  assert.notEqual(outB.messages[1], oldCatalog, '已有目录消息必须被替换')
  assert.ok(isCatalog(outB.messages[1]), '替换出来的仍是目录消息')
  assert.equal(outB.messages[1].source.update, true, '替换目录必须写 update:true')
  assert.equal(oldMessages.length, 4, '原冻结数组不得被改写')
  assert.equal(oldMessages[1], oldCatalog, '原数组里的旧目录消息不得被替换')
  assert.notEqual(outB.messages, oldMessages, '返回的必须是新数组（不能原地改冻结数组）')
  assert.equal(outB.kind, 'continue')
  harness.commitCatalogs(outB)

  // 落盘后同样的 undefined 再跑一步：digest 一致 → 不得重复发。
  const outC = await mustNotThrow('落盘后的第二次 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => ({ messages: undefined })))
  assert.equal(catalogsOf(outC).length, 0, '目录已可见且 digest 一致时不得重复发')
})

/* -------------------------------------------------------------------------- */
/* 7 ⑦ surface.nodes 冻结数组（重复/乱序）可用且不改写；Map 形状降级，换回数组恢复  */
/* -------------------------------------------------------------------------- */
await check('7 surface.nodes 冻结数组含重复/乱序 seq：复用与目录照常且数组不被改写；Map 形状降级不粘死，换回冻结数组后恢复', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r10-nodes', body: bodyWithAnchors('NODES-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r10-nodes-s'
  const harness = makeFakeSession(10)
  const frozenNodes = (values) => Object.freeze([...values])
  harness.session.surface.nodes = frozenNodes([...harness.session.surface.nodes, 5, 2])
  const nodesCopy = [...harness.session.surface.nodes]
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')

  skillGiveDecision({ sessionId, session: harness.session, slug: made.slug, body, visible: new Set(harness.session.surface.nodes) })
  harness.session.seq = 11
  harness.session.surface.nodes = frozenNodes([...harness.session.surface.nodes, 10])
  const first = noThrow('冻结数组下第二次命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, harness.session)))
  assert.equal(first.mode, 'skill-reuse', '冻结数组（重复/乱序）仍是可用可见面，正文没变时必须复用')
  assert.ok(JSON.stringify(first).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(first).length}`)

  // 目录：第一次要发，落盘后同版不得重复发；全程不得原地改写冻结数组。
  const decision = { messages: [] }
  const published = await mustNotThrow('冻结数组下 pre-step', () => hookListener(dataDir, sessionId, harness.session, decision))
  assert.equal(catalogsOf(published).length, 1, '冻结数组可用时 hook 必须能发目录')
  assert.equal(published.messages[0].source.update, undefined, '此前没有目录 → 首发')
  const catalog = published.messages[0]
  harness.events[harness.session.seq] = { seq: harness.session.seq, type: 'user/message', data: { source: catalog.source, role: 'user' } }
  harness.session.surface.nodes = frozenNodes([...harness.session.surface.nodes, harness.session.seq])
  harness.session.seq += 1
  const again = await mustNotThrow('冻结数组下第二次 pre-step', () => hookListener(dataDir, sessionId, harness.session, { messages: [] }))
  assert.equal(catalogsOf(again).length, 0, '落盘后同版目录不得重复发')
  assert.deepEqual([...harness.session.surface.nodes].slice(0, nodesCopy.length), nodesCopy, '冻结的 nodes 数组内容不得被改写')

  // Map：非数组但可迭代 → 必须显式降级（不能让 Set 构造器「看起来能用」）。
  harness.session.surface.nodes = new Map([[0, 0], [10, 10], [11, 11]])
  assert.equal(noThrow('Map 形状反扫', () => catalogHistoryOf(harness.session)).available, false, 'nodes 是 Map 时可见面必须显式不可用')
  const degradedDecision = { messages: [{ id: 'keep' }] }
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: () => {} })
  const degradedOut = await mustNotThrow('Map 形状下 pre-step', () => hook.listener({ agent: { id: sessionId, session: harness.session } }, () => degradedDecision))
  assert.equal(degradedOut, degradedDecision, '可见面不可用必须原样放行')
  assert.equal(hook.isDegraded(), true, 'Map 形状要打降级标记')
  const mapHit = noThrow('Map 形状下命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, harness.session)))
  assert.equal(mapHit.mode, 'skill', 'Map 形状下不得给复用回执（方向安全：宁可多给全文）')
  assert.deepEqual(mapHit.give, { state: 'regive', reason: 'surface-unavailable' })

  // 换回冻结数组（含 regive 的 givenAt）：必须立即恢复复用，不粘死在降级态。
  const givenAt = skillSessionOf(sessionId).skills.get(made.slug).givenAt
  assert.ok(Number.isSafeInteger(givenAt), 'regive 后注册表必须写回安全整数 givenAt')
  harness.session.seq = givenAt + 1
  harness.session.surface.nodes = frozenNodes([...Array.from({ length: harness.session.seq }, (_, index) => index)])
  const recovered = noThrow('冻结数组恢复后命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, harness.session)))
  assert.equal(recovered.mode, 'skill-reuse', '可见面恢复为冻结数组后必须能判复用')
  assert.ok(JSON.stringify(recovered).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(recovered).length}`)
  // 前面已真实复用一次（seq 11），恢复后再复用一次：reuses 必须如实累加到 2，Map 降级期间不得偷加。
  assert.equal(skillSessionOf(sessionId).skills.get(made.slug).reuses, 2, '恢复后复用次数应为 2（degraded 期间不累加）')
})

/** 用固定 dataDir 的 hook 跑一次 pre-step（⑦ 用例内部复用，避免 hook 被重复注册/重置）。 */
async function hookListener(dataDir, sessionId, session, decision) {
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  return mustNotThrow('pre-step', () => hook.listener({ agent: { id: sessionId, session } }, () => decision))
}

/* -------------------------------------------------------------------------- */
/* 8 ⑧ givenAt=50 > seq=12 的倒流自愈：regive 落回 12，下一步恢复复用               */
/* -------------------------------------------------------------------------- */
await check('8 givenAt=50 > seq=12 且可见面含 50：必须 regive、givenAt 落回 12；下一步可见 12 → 恢复复用（reuses=1、3 锚点、≤400），usage 如实记 regive→reuse', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r10-future', body: bodyWithAnchors('FUTURE-BODY') }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const sessionId = 'r10-future-s'
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = { seq: 12, surface: { nodes: [0, 1, 2, 3, 11, 50] }, eventAt: () => undefined }
  skillSessionOf(sessionId).skills.set(made.slug, {
    name: made.slug,
    turn: 3,
    chars: body.length,
    bodyHash: bodyHashOf(body),
    givenAt: 50,
    giveCount: 2,
    reuses: 0,
    lastReuseAt: null,
    anchors: skillAnchorsOf(body),
  })

  const first = noThrow('givenAt 倒流的工具入口', () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
  assert.equal(first.mode, 'skill', '时间戳倒流时只能给全文，不得给复用回执')
  assert.deepEqual(first.give, { state: 'regive', reason: 'shadowed' }, '可见面里即使有未来 seq，也不得把未来时间戳算作可见')
  assert.ok(first.skill.body.includes('FUTURE-BODY'))
  const entry = skillSessionOf(sessionId).skills.get(made.slug)
  assert.equal(entry.givenAt, 12, '重给后 givenAt 必须落回当前 seq（12）')
  assert.equal(entry.reuses, 0, '倒流不得累加复用次数')

  // 自愈：下一步可见面包含重给时的 12 → 必须恢复复用（而不是永久 regive）。
  session.seq = 13
  session.surface.nodes = [0, 1, 2, 3, 11, 12, 50]
  const second = noThrow('倒流修复后的下一次命中', () => recall.execute({ skill: made.slug }, hostExec(sessionId, session)))
  assert.equal(second.mode, 'skill-reuse', '给定时间戳落回可见面后必须恢复复用')
  assert.ok(JSON.stringify(second).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(second).length}`)
  // regive 会重建注册表条目：伪造的 turn=3 不可信，turn 由日志回扫/自增重新算出（本伪造会话无 turn/start → 1）。
  assert.equal(second.reused.turn, 1, '复用回执 turn 必须来自 regive 后重建的注册表条目')
  assert.equal(second.reused.chars, body.length, '复用回执 chars 必须来自注册表')
  assert.ok(String(second.reused.skillFile).endsWith('SKILL.md'), '复用回执必须仍指向 SKILL.md')
  assert.equal(Array.isArray(second.anchors) && second.anchors.length, 3, '§10 定稿：复用回执必须带 3 条锚点')
  assert.match(String(second.note), /engram_recall\(\{skill:'r10-future', load:true\}\)/, '复用回执必须带 load:true 重取指引')
  assert.equal(skillSessionOf(sessionId).skills.get(made.slug).reuses, 1, '恢复复用后 reuses 必须为 1')

  const rows = readUsage(dataDir, 20).filter((row) => row.session === sessionHashOf(sessionId))
  assert.deepEqual(rows.map((row) => row.mode), ['skill', 'skill-reuse'], 'usage 必须如实记一次全文 + 一次复用')
  assert.deepEqual(rows.map((row) => row.reused), ['regive', 'reuse'])
  assert.deepEqual(rows.map((row) => row.reuseReason), ['shadowed', 'visible'])
  console.log(`       实测：givenAt=50 > seq=12 → regive/shadowed(givenAt=${entry.givenAt})；seq=13 可见 12 → ${second.mode}（reuses=${skillSessionOf(sessionId).skills.get(made.slug).reuses}，回执 ${JSON.stringify(second).length} 字）`)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
