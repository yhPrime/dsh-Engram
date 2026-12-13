/**
 * 迭代 R3 · 健壮性（第三轮，异常与边界）测试（单会话技能目录 V2：P0 记账/复用回执 + P1 目录与补发）。
 *
 * 本轮角度与既有 iter-robust.test.mjs（R1，12 条）、iter-r2-robust.test.mjs（R2，8 条）都不重复，
 * 全部换成更深一层的断言：
 * 1) 目录项类型错乱（EISDIR/ENOTDIR）：`skills/` 被普通文件占用、`SKILL.md` 是目录、`skill.json` 是目录、
 *    `skills/<slug>` 是文件——读路径降级不抛、写路径抛受控 Error 且不改坏现场、工具入口明确报错；
 * 2) SKILL.md 内容形态：frontmatter 里藏的 `## ` 不算正文标题、CR/CRLF 混行锚点不带 `\r`、
 *    代码围栏里的 `## ` 不算锚点、未闭合围栏不炸、控制字符/孤立代理下回执仍有界；
 * 3) 正文截断阈值边界：恰好 30000 / 30001、clip 模式 6000 / 6001，以及「改正文 → bodyHash 变 →
 *    目录 digest 变 → pre-step 发整份替换 + 工具命中判 regive(body-changed)」；
 * 4) `.exp` 库 JSON 损坏：manifest.json 坏（分片健康）必须自愈重建而不是当空库、命中照常；
 *    usage.jsonl 出现半行/垃圾行（含轮转 `.1`）时读回跳过坏行、后续记账照常；
 * 5) 时间戳脏值：givenAt 为小数/负数/2^53/布尔/对象/Infinity、session.seq 为 NaN/字符串/小数/负数、
 *    伪造历史条目 bodyHash/anchors/giveCount 脏——绝不产生假复用，注册表里绝不出现 NaN；
 * 6) 事件 payload 深度脏值：`next` 是 async 函数、`decision.messages` 非数组、`decision.kind==='reject'`、
 *    `surface` getter 抛错、`nodes` 是 Set、`agent.id` 非字符串、args 带多余参数、`seq` 超大；
 * 7) 同一 sessionId 并发写：A 停在 `next()` 期间工具命中第二个技能，放行后只追加一条「整份替换」目录，
 *    条目无重复、注册表无脏字段；
 * 8) 多会话 × 多轮（20 会话 × 40 轮 × 5 技能）注册表条目数恒定、真实堆内存不随轮次线性增长。
 *
 * 判据来源：计划书《单会话技能目录-V2-官方恢复机制-2026-11-16》§3.1（注册表/淘汰）、§3.2（目录消息）、
 * §3.4（三态与 ≤400 字回执）、§3.5（重取入口）、§7.1（健壮性：异常与边界）、§8（注册表涨内存风险）。
 *
 * Run: node kernel/tests/iter-r3-robust.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  SESSION_CATALOG_KIND,
  bodyHashOf,
  buildReuseReceipt,
  catalogDigestOf,
  catalogSnapshotOf,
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
import { buildTools } from '../tools.js'
import { readManifest, readStore, readUsage, writeStore } from '../store.js'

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

const newDataDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r3-robust-')), '.exp')
const newWorkDir = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `exp-r3-${tag}-`))

const draftSkill = (over = {}) => ({
  slug: 'r3-alpha',
  name: '第三轮健壮性技能',
  description: '第三轮健壮性用例用的技能描述',
  typeName: '环境 / 部署',
  context: ['windows'],
  triggers: ['r3'],
  derivedFrom: ['ex_r3'],
  procedure: '- 先读正文\n- 再按锚点执行',
  body: '# 何时用\n跑第三轮健壮性用例时。\n\n## 做法\n- 先读正文\n- 再按锚点执行\n\n## 避免\n- 别从清单猜步骤\n',
  ...over,
})

/** 带 3 条二级标题的正文（复用回执不得含 marker 正文）。 */
const bodyWithAnchors = (marker) => [
  '# 何时用',
  '跑第三轮健壮性用例时。',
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

/** 直接落一份 SKILL.md（不经 createSkill 的正文 trim，用于精确控制字节/字符长度）。 */
const writeSkillFile = (dataDir, slug, text) => {
  const dir = path.join(dataDir, 'skills', slug)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'SKILL.md'), text, 'utf8')
  return dir
}

const skillFileOf = (dataDir, slug) => path.join(dataDir, 'skills', slug, 'SKILL.md')
const metaFileOf = (dataDir, slug) => path.join(dataDir, 'skills', slug, 'skill.json')

/** 跑一次并返回错误对象（用于「该路径必须不抛」的取证断言）。 */
const catchErrorOf = (fn) => {
  try {
    fn()
    return null
  } catch (error) {
    return error
  }
}

const toolByName = (tools, name) => tools.find((tool) => tool.name === name)
const hostSession = (seq, nodes) => ({ seq, surface: { nodes: [...nodes] } })
const hostExec = (sessionId, session) => ({ agent: { id: sessionId, session } })
const isCatalog = (message) => message !== null
  && message !== undefined
  && message.source !== null
  && message.source !== undefined
  && message.source.kind === SESSION_CATALOG_KIND
const catalogsOf = (out) => (out !== null && out !== undefined && Array.isArray(out.messages) ? out.messages : []).filter(isCatalog)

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
/* 1 目录项类型错乱（EISDIR / ENOTDIR）                                        */
/* -------------------------------------------------------------------------- */
await check('1 目录项类型错乱：skills/ 被文件占用、SKILL.md 是目录、skill.json 是目录、skills/<slug> 是文件', async () => {
  resetSkillSessions()
  // 1a `skills/` 被普通文件占用：读空库、写抛受控 Error、现场不被改坏
  const base = newWorkDir('type')
  const occupiedDir = path.join(base, '.exp')
  fs.mkdirSync(occupiedDir, { recursive: true })
  const occupiedSkills = path.join(occupiedDir, 'skills')
  fs.writeFileSync(occupiedSkills, 'occupied-by-file', 'utf8')
  assert.deepEqual(noThrow('listSkills(skills 是文件)', () => listSkills(occupiedDir)), [], '读路径降级为空库，不抛')
  assert.equal(noThrow('readSkillBySlug(skills 是文件)', () => readSkillBySlug(occupiedDir, 'x')), null)
  let writeThrown = null
  try {
    createSkill(occupiedDir, draftSkill({ slug: 'r3-occupied' }))
  } catch (error) {
    writeThrown = error
  }
  assert.ok(writeThrown instanceof Error, 'skills/ 被文件占用时 createSkill 必须抛受控 Error')
  assert.ok(
    ['ENOTDIR', 'EEXIST', 'EACCES', 'EPERM', 'EROFS', 'EISDIR'].includes(String(writeThrown.code)),
    `错误码应可识别，实际 ${writeThrown.code}`,
  )
  assert.ok(String(writeThrown.message).length > 0, '错误要有可读消息')
  assert.equal(fs.readFileSync(occupiedSkills, 'utf8'), 'occupied-by-file', '写失败不得改坏被占用的文件')
  assert.equal(fs.existsSync(path.join(occupiedSkills, 'r3-occupied')), false, '失败不得在文件下留半成品')

  // 1a-2 注册表有命中记录但 skills/ 不可读：pre-step 不发目录、不抛
  skillGiveDecision({ sessionId: 'r3-type-cat', slug: 'x', body: '## 做法\nx', visible: new Set([]) })
  const typeHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => occupiedDir })
  const typeDecision = { messages: [{ id: 'keep' }] }
  const typeOut = await mustNotThrow('skills/ 是文件时的 pre-step', () => typeHook.listener({ agent: { id: 'r3-type-cat', session: fakeSession(10) } }, () => typeDecision))
  assert.equal(typeOut, typeDecision)
  assert.equal(typeOut.messages.length, 1, 'skills/ 不可读时不得追加目录')

  // 1b `skills/<slug>` 是普通文件（不是目录）：不算技能
  const dataDir = newDataDir()
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const fileDir = path.join(dataDir, 'skills', 'r3-as-file')
  fs.mkdirSync(path.join(dataDir, 'skills'), { recursive: true })
  fs.writeFileSync(fileDir, 'i-am-a-file', 'utf8')
  assert.equal(noThrow('readSkillBySlug(skills/<slug> 是文件)', () => readSkillBySlug(dataDir, 'r3-as-file')), null)
  assert.equal(noThrow('listSkills(skills/<slug> 是文件)', () => listSkills(dataDir)).some((item) => item.slug === 'r3-as-file'), false)
  const fileSkillOut = noThrow('skills/<slug> 是文件时取技能', () => recall.execute({ skill: 'r3-as-file' }, hostExec('r3-file-s', hostSession(10, [10]))))
  assert.deepEqual(fileSkillOut, { error: 'no-such-skill', tried: 'r3-as-file' })

  // 1c `skill.json` 是目录（EISDIR）：正文照给，账本明确标 corrupt
  const metaSkill = createSkill(dataDir, draftSkill({ slug: 'r3-metadir', body: bodyWithAnchors('账本是目录') }))
  const metaFile = metaFileOf(dataDir, metaSkill.slug)
  fs.rmSync(metaFile)
  fs.mkdirSync(metaFile)
  const metaDirSkill = noThrow('读 skill.json 是目录的技能', () => readSkillBySlug(dataDir, metaSkill.slug))
  assert.ok(metaDirSkill !== null, '账本读不出来不能让技能消失')
  assert.ok(metaDirSkill.body.includes('账本是目录'))
  assert.equal(metaDirSkill.meta.corrupt, true, '账本不可解析必须标 corrupt，不能静默当默认账本')
  assert.ok(String(metaDirSkill.meta.metaError).length > 0)
  const metaOut = noThrow('skill.json 是目录时取技能', () => recall.execute({ skill: metaSkill.slug }, hostExec('r3-metadir-s', hostSession(10, [10]))))
  assert.equal(metaOut.mode, 'skill', '账本坏但正文可用 → 照给全文')

  // 1d `SKILL.md` 是目录（readFileSync → EISDIR）：单个坏技能项不得拖垮整库读取
  const healthy = createSkill(dataDir, draftSkill({ slug: 'r3-eisdir-ok', body: bodyWithAnchors('健康技能正文') }))
  const broken = createSkill(dataDir, draftSkill({ slug: 'r3-eisdir' }))
  fs.rmSync(skillFileOf(dataDir, broken.slug))
  fs.mkdirSync(skillFileOf(dataDir, broken.slug))
  assert.equal(noThrow('readSkillBySlug(SKILL.md 是目录)', () => readSkillBySlug(dataDir, broken.slug)), null, 'EISDIR 应降级为 null，不抛')
  const eisdirOut = noThrow('SKILL.md 是目录时按名取技能', () => recall.execute({ skill: broken.slug }, hostExec('r3-eisdir-s', hostSession(10, [10]))))
  assert.deepEqual(eisdirOut, { error: 'no-such-skill', tried: broken.slug }, 'EISDIR 必须明确 no-such-skill，不得给伪造正文')
  // 健康技能照常可读、可列，坏的那条必须只是被跳过
  const healthyOut = noThrow('同库里健康技能仍可读', () => readSkillBySlug(dataDir, healthy.slug))
  assert.ok(healthyOut !== null && healthyOut.body.includes('健康技能正文'))
  // 缺陷 D1（红）：一个 SKILL.md 是目录的技能，让「整库列表」和「普通召回」一起抛 EISDIR。
  const listError = catchErrorOf(() => listSkills(dataDir))
  const intentError = catchErrorOf(() => recall.execute({ intent: '健康技能正文 用法' }, hostExec('r3-eisdir-intent', hostSession(10, [10]))))
  assert.equal(
    listError,
    null,
    `单个坏技能项不得让整库读取抛错：listSkills ${listError === null ? '正常' : `抛了 ${listError.code} ${listError.message}`}；`
      + `同条件下 engram_recall({intent}) ${intentError === null ? '正常' : `抛了 ${intentError.code} ${intentError.message}`}`,
  )
  // 修好类型后写路径必须恢复
  fs.rmSync(skillFileOf(dataDir, broken.slug), { recursive: true, force: true })
  const recovered = noThrow('EISDIR 清掉后再写', () => createSkill(dataDir, draftSkill({ slug: broken.slug, body: bodyWithAnchors('EISDIR 清掉后正文') })))
  assert.equal(recovered.action, 'updated', '类型错乱修好后写路径必须恢复')
  assert.ok(readSkillBySlug(dataDir, broken.slug).body.includes('EISDIR 清掉后正文'))
})

/* -------------------------------------------------------------------------- */
/* 2 SKILL.md 内容形态：frontmatter / 换行 / 围栏 / 控制字符                    */
/* -------------------------------------------------------------------------- */
await check('2 SKILL.md 内容形态：frontmatter 藏标题、CR-CRLF 混行、围栏标题、控制字符与孤立代理', () => {
  resetSkillSessions()
  const dataDir = newDataDir()

  // 2a frontmatter 里出现 `## ` 不得被当成正文标题
  writeSkillFile(dataDir, 'r3-fm-anchor', [
    '---',
    'name: 探针',
    'description: 描述里藏着 ## 假标题 与 ## 另一个假标题',
    '---',
    '## 做法',
    '- 先读正文',
    '',
    '## 避免',
    '- 别猜',
    '',
    '## 常见例外',
    '- x',
    '',
  ].join('\n'))
  const fmSkill = noThrow('读 frontmatter 带标题的技能', () => readSkillBySlug(dataDir, 'r3-fm-anchor'))
  assert.ok(fmSkill !== null)
  assert.ok(!fmSkill.body.includes('假标题'), 'frontmatter 不得混进正文')
  assert.deepEqual(skillAnchorsOf(fmSkill.body), ['## 做法', '## 避免', '## 常见例外'], '锚点只来自正文二级标题')

  // 2b CRLF / CR 混行：锚点必须是干净的单行，不带 \r / \n
  writeSkillFile(dataDir, 'r3-cr', '---\r\nname: 探针\r\n---\r\n## 做法\r\n- a\r\n## 避免\r- b\r\n## 常见例外\r\n- c\r\n')
  const crSkill = noThrow('读 CR/CRLF 混行技能', () => readSkillBySlug(dataDir, 'r3-cr'))
  assert.ok(crSkill !== null)
  const crAnchors = noThrow('CR/CRLF 混行抽锚点', () => skillAnchorsOf(crSkill.body))
  assert.deepEqual(crAnchors, ['## 做法', '## 避免', '## 常见例外'], `混行正文也要按行切，实际 ${JSON.stringify(crAnchors)}`)
  for (const anchor of crAnchors) {
    assert.ok(!anchor.includes('\r') && !anchor.includes('\n'), `锚点必须是单行，实际 ${JSON.stringify(anchor)}`)
  }

  // 2c 代码围栏（``` / ~~~）里的 `## ` 是代码内容，不是标题
  const fenced = [
    '## 做法',
    '- x',
    '```',
    '## 代码里的假标题',
    '```',
    '## 避免',
    '- y',
    '~~~js',
    '## 波浪围栏里的假标题',
    '~~~',
    '## 常见例外',
    '- z',
    '',
  ].join('\n')
  assert.deepEqual(skillAnchorsOf(fenced), ['## 做法', '## 避免', '## 常见例外'], '围栏里的 ## 不得成为锚点')
  // 未闭合围栏：后面全是代码，至少不能把代码里的标题当锚点、也不能抛
  const unclosed = noThrow('未闭合围栏抽锚点', () => skillAnchorsOf('## 做法\n- x\n```\n## 假\n- y\n'))
  assert.ok(Array.isArray(unclosed))
  assert.equal(unclosed[0], '## 做法')
  assert.equal(unclosed.includes('## 假'), false, '未闭合围栏之后的内容按代码处理')

  // 2d 控制字符 / 孤立代理：抽锚点不抛、锚点仍是单行字符串，回执仍有界
  const dirty = '## 做法\u0000\n- x\n## 避免\n- \uD800 孤立代理\n'
  const dirtyAnchors = noThrow('含控制字符/孤立代理抽锚点', () => skillAnchorsOf(dirty))
  assert.ok(Array.isArray(dirtyAnchors) && dirtyAnchors.length >= 1)
  for (const anchor of dirtyAnchors) {
    assert.equal(typeof anchor, 'string')
    assert.ok(!anchor.includes('\n'), '锚点不得跨行')
  }
  writeSkillFile(dataDir, 'r3-dirty', dirty)
  const dirtySkill = noThrow('读含控制字符的 SKILL.md', () => readSkillBySlug(dataDir, 'r3-dirty'))
  assert.ok(dirtySkill !== null, '含控制字符不能让技能消失')
  assert.ok(dirtySkill.body.includes('## 做法'))
  const dirtyReceipt = noThrow('坏正文复用回执', () => buildReuseReceipt({
    slug: 'r3-dirty',
    entry: { turn: 1, chars: dirtySkill.body.length, anchors: dirtyAnchors },
    skillFile: 'C:\\tmp\\r3\\SKILL.md',
  }))
  assert.ok(JSON.stringify(dirtyReceipt).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(dirtyReceipt).length}`)
  assert.deepEqual(JSON.parse(JSON.stringify(dirtyReceipt)), dirtyReceipt, '回执必须可 JSON 往返')

  // 2e UTF-8 BOM 开头：不崩、正文可读（BOM 会让首行 `---` 认不出来，只作观察项）
  writeSkillFile(dataDir, 'r3-bom', '\uFEFF---\nname: BOM 探针\n---\n## 做法\n- x\n')
  const bomSkill = noThrow('读 BOM 开头的 SKILL.md', () => readSkillBySlug(dataDir, 'r3-bom'))
  assert.ok(bomSkill !== null, 'BOM 不能让技能消失')
  assert.ok(bomSkill.body.includes('## 做法'), 'BOM 文件正文仍要可读')
  assert.ok(skillAnchorsOf(bomSkill.body).includes('## 做法'))
})

/* -------------------------------------------------------------------------- */
/* 3 截断阈值边界 + 正文变化后的 digest/补发/三态                               */
/* -------------------------------------------------------------------------- */
await check('3 正文截断阈值边界（30000/30001、6000/6001）与改正文后的 digest/补发/三态', async () => {
  resetSkillSessions()
  /** 造一段长度恰好 total 的正文（首行标题 + 中间填充 + 末节）。 */
  const exactBody = (total) => {
    const head = '# 何时用\n'
    const tail = '\n## 做法\n- 按步骤做\n'
    return head + 'A'.repeat(Math.max(0, total - head.length - tail.length)) + tail
  }

  // 3a full 模式边界：恰好 30000 不截断；30001 截断且报原始字数
  const dataDir = newDataDir()
  writeSkillFile(dataDir, 'r3-exact', exactBody(30000))
  const exact = noThrow('读 30000 字正文', () => readSkillBySlug(dataDir, 'r3-exact'))
  assert.equal(exact.body.length, 30000, '样本正文长度必须精确 30000')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const exactOut = noThrow('30000 字首给', () => recall.execute({ skill: 'r3-exact' }, hostExec('r3-exact-s', hostSession(10, [10]))))
  assert.equal(exactOut.mode, 'skill')
  assert.equal(exactOut.skill.bodyTruncated, undefined, '恰好等于上限不得标截断')
  assert.equal(exactOut.skill.body, exact.body, '恰好等于上限必须逐字给出')

  writeSkillFile(dataDir, 'r3-over', exactBody(30001))
  const over = noThrow('读 30001 字正文', () => readSkillBySlug(dataDir, 'r3-over'))
  assert.equal(over.body.length, 30001, '样本正文长度必须精确 30001')
  const overOut = noThrow('30001 字首给', () => recall.execute({ skill: 'r3-over' }, hostExec('r3-over-s', hostSession(10, [10]))))
  assert.equal(overOut.mode, 'skill')
  assert.equal(overOut.skill.bodyTruncated, true, '超出上限 1 个字符也必须标截断')
  assert.equal(overOut.skill.bodyChars, 30001, 'bodyChars 报原始字符数')
  assert.ok(overOut.skill.body.length <= 30000 + 200, `截断后正文必须有界，实际 ${overOut.skill.body.length}`)
  assert.ok(overOut.skill.body.includes('正文过长已截断'))
  assert.ok(overOut.skill.body.includes('SKILL.md'), '截断提示要给出读全文的路径')

  // 3b clip 模式边界：恰好 6000 不截断；6001 截断
  const clipRecall = toolByName(buildTools((definition) => definition, { dataDir, skillBodyMode: 'clip' }), 'engram_recall')
  writeSkillFile(dataDir, 'r3-clip-exact', exactBody(6000))
  const clipExactSkill = noThrow('读 6000 字正文', () => readSkillBySlug(dataDir, 'r3-clip-exact'))
  assert.equal(clipExactSkill.body.length, 6000)
  const clipExactOut = noThrow('6000 字 clip 模式', () => clipRecall.execute({ skill: 'r3-clip-exact' }, hostExec('r3-clip-exact-s', hostSession(10, [10]))))
  assert.equal(clipExactOut.skill.bodyTruncated, undefined, '恰好等于 clip 上限不得标截断')
  writeSkillFile(dataDir, 'r3-clip-over', exactBody(6001))
  const clipOverOut = noThrow('6001 字 clip 模式', () => clipRecall.execute({ skill: 'r3-clip-over' }, hostExec('r3-clip-over-s', hostSession(10, [10]))))
  assert.equal(clipOverOut.skill.bodyTruncated, true)
  assert.ok(clipOverOut.skill.body.length <= 6000 + 200, `clip 模式截断后必须有界，实际 ${clipOverOut.skill.body.length}`)

  // 3c 改正文 → bodyHash 变 → 目录 digest 变 → pre-step 发整份替换；工具命中判 regive(body-changed)
  resetSkillSessions()
  const digestDir = newDataDir()
  const bodyV1 = bodyWithAnchors('第一版正文')
  const bodyV2 = bodyWithAnchors('第二版正文（改过）')
  writeSkillFile(digestDir, 'r3-digest', bodyV1)
  const digestRecall = toolByName(buildTools((definition) => definition, { dataDir: digestDir }), 'engram_recall')
  const session = fakeSession(10)
  const exec = hostExec('r3-digest-s', session)
  const giveV1 = noThrow('第一版首给', () => digestRecall.execute({ skill: 'r3-digest' }, exec))
  assert.equal(giveV1.give.state, 'first', '没有给过 → first')
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => digestDir })
  const publish1 = await mustNotThrow('第一版目录首发', () => hook.listener({ agent: { id: 'r3-digest-s', session } }, () => ({ messages: [] })))
  const catalog1 = catalogsOf(publish1)[0]
  assert.ok(catalog1 !== undefined, '注册表已有命中 → 必须发目录')
  assert.equal(catalog1.source.update, undefined, '本会话首版目录不写 update')
  assert.deepEqual(catalog1.source.bodyHashes, [bodyHashOf(bodyV1)], '目录指纹必须带正文 hash')
  session.appendCatalog(session.seq, catalog1)
  const digest1 = catalogDigestOf(catalogSnapshotOf(skillSessionOf('r3-digest-s'), digestDir, {}))
  assert.match(digest1, /^[0-9a-f]{64}$/)

  writeSkillFile(digestDir, 'r3-digest', bodyV2)
  const digest2 = catalogDigestOf(catalogSnapshotOf(skillSessionOf('r3-digest-s'), digestDir, {}))
  assert.notEqual(digest1, digest2, '正文变了 digest 必须变（否则压缩后不会补发）')
  const publish2 = await mustNotThrow('第二版目录替换', () => hook.listener({ agent: { id: 'r3-digest-s', session } }, () => ({ messages: [] })))
  const catalog2 = catalogsOf(publish2)[0]
  assert.ok(catalog2 !== undefined, 'digest 变了必须补发整份替换目录')
  assert.equal(catalog2.source.update, true, '替换目录必须标 update')
  assert.deepEqual(catalog2.source.bodyHashes, [bodyHashOf(bodyV2)])
  assert.deepEqual(catalog2.source.entries.map((entry) => entry.name), ['engram:r3-digest'], '替换目录条目不得膨胀')

  const giveV2 = noThrow('第二版命中', () => digestRecall.execute({ skill: 'r3-digest' }, exec))
  assert.equal(giveV2.give.state, 'regive', '正文变了不能假装复用')
  assert.equal(giveV2.give.reason, 'body-changed')
  assert.ok(giveV2.skill.body.includes('第二版正文（改过）'), '正文变了必须给新全文')
})

/* -------------------------------------------------------------------------- */
/* 4 .exp 库 JSON 损坏：manifest 自愈 + usage 坏行跳过                          */
/* -------------------------------------------------------------------------- */
await check('4 .exp 库 JSON 损坏：manifest 坏必须自愈重建、usage 坏行跳过、命中不崩', () => {
  resetSkillSessions()
  // 4a manifest.json 损坏但分片健康：必须自愈重建，不能当空库、不能抛
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-r3-corrupt-'))
  const types = [{ id: 'ty_r3a', name: '代码 / 插件', description: '写代码', system: false }]
  const rows = []
  for (let index = 0; index < 5; index += 1) {
    const ts = new Date(Date.now() - index * 1000).toISOString()
    rows.push({
      id: `ex_r3_${index}`,
      taskId: `ex_r3_${index}`,
      kind: 'task',
      intent: `R3 损坏注入种子 ${index}`,
      action: `种子做法 ${index}`,
      note: `备注 ${index}`,
      ts,
      lastSeenAt: ts,
      hits: 1,
      G: 0.8,
      GOutcome: 0.8,
      GSource: 'outcome',
      outcome: 'success',
      typeId: 'ty_r3a',
      typeName: '代码 / 插件',
      verdict: 'decided',
    })
  }
  writeStore(dataDir, { version: 1, types, experiences: rows })
  const made = createSkill(dataDir, draftSkill({ slug: 'r3-corrupt-skill', body: bodyWithAnchors('坏库也要能取正文') }))
  const skillBody = readSkillBySlug(dataDir, made.slug).body
  fs.writeFileSync(path.join(dataDir, 'manifest.json'), '{ 这不是 JSON 也不是完整对象', 'utf8')
  const rebuilt = noThrow('坏 manifest 读 manifest', () => readManifest(dataDir))
  assert.ok(rebuilt !== null, '分片健康时坏 manifest 必须自愈重建，不能当空库')
  const store = noThrow('坏 manifest 后整库读', () => readStore(dataDir))
  assert.equal(store.experiences.length, 5, '自愈后记录数必须完整')
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const exec = hostExec('r3-corrupt-s', hostSession(10, [10]))
  const hit = noThrow('坏 manifest 下普通召回', () => recall.execute({ intent: 'R3 损坏注入种子 0' }, exec))
  assert.equal(hit.error, undefined, '坏 manifest 自愈后普通召回不得报错')
  assert.ok(Array.isArray(hit.candidates) && hit.candidates.length >= 1, '自愈后必须仍能命中')
  const skillOut = noThrow('坏 manifest 下技能路径', () => recall.execute({ skill: made.slug }, exec))
  assert.equal(skillOut.mode, 'skill', '技能正文不依赖分片，坏 manifest 也必须照给')
  assert.equal(skillOut.skill.body, skillBody)

  // 4b usage.jsonl 半行/垃圾行 + 轮转文件：读回跳过坏行、后续记账照常
  const usageDir = newDataDir()
  const madeUsage = createSkill(usageDir, draftSkill({ slug: 'r3-usage' }))
  const usageRecall = toolByName(buildTools((definition) => definition, { dataDir: usageDir }), 'engram_recall')
  usageRecall.execute({ skill: madeUsage.slug }, hostExec('r3-usage-s', hostSession(10, [10])))
  const usageFile = path.join(usageDir, 'usage.jsonl')
  assert.equal(readUsage(usageDir, 20).length, 1, '正常记账 1 行')
  // 模拟写到一半被杀：半行 + 纯垃圾行
  fs.appendFileSync(usageFile, '{"at":"2026-11-16T00:00:00.000Z","tool":"engram_recall","mo\n\u0000\u0001 完全不是 JSON\n{ broken\n', 'utf8')
  fs.writeFileSync(`${usageFile}.1`, `${JSON.stringify({ at: new Date(Date.now() - 60000).toISOString(), tool: 'engram_recall', mode: 'skill', rotated: true })}\n`, 'utf8')
  const usageRows = noThrow('读含坏行的 usage', () => readUsage(usageDir, 50))
  assert.equal(usageRows.length, 2, `坏行必须跳过、轮转行必须保留（实际 ${usageRows.length} 行）`)
  assert.ok(usageRows.every((row) => row !== null && typeof row === 'object'), '读回的行必须是对象')
  assert.ok(usageRows.some((row) => row.rotated === true), '轮转文件 usage.jsonl.1 必须一起读')
  assert.ok(usageRows.some((row) => row.mode === 'skill'), '好行不能因坏行丢')
  // 坏行之后继续记账：追加成功、坏行仍被跳过
  const logged = usageRecall.execute({ skill: madeUsage.slug }, hostExec('r3-usage-s2', hostSession(10, [10])))
  assert.equal(logged.error, undefined)
  assert.equal(readUsage(usageDir, 50).length, 3, '坏行之后记账必须照常')
})

/* -------------------------------------------------------------------------- */
/* 5 时间戳脏值：绝不产生假复用、注册表绝不出现 NaN                              */
/* -------------------------------------------------------------------------- */
await check('5 时间戳/历史条目脏值：givenAt 小数负数 2^53、session.seq 脏、伪造条目——绝不假复用', () => {
  resetSkillSessions()
  const body = bodyWithAnchors('时间戳脏值正文')

  // 5a givenAt 脏值：只允许「合法整数 → 复用」，其余一律不得判复用，且绝不 NaN
  const dirtyGivenAts = [
    ['小数 5.5', 5.5],
    ['负数 -1', -1],
    ['2^53', 2 ** 53],
    ['布尔 true', true],
    ['对象', { seq: 7 }],
    ['Infinity', Infinity],
    ['字符串 "7"', '7'],
    ['null', null],
  ]
  for (const [label, givenAt] of dirtyGivenAts) {
    resetSkillSessions()
    const sessionId = `r3-ts-${label}`
    const first = noThrow(`givenAt=${label} 首给`, () => skillGiveDecision({ sessionId, session: { seq: 7 }, slug: 'r3-ts', body, givenAt }))
    assert.equal(first.state, 'first', `givenAt=${label} 第一次必须是首给`)
    assert.equal(Number.isNaN(first.entry.givenAt), false, `givenAt=${label} 注册表里不得出现 NaN`)
    assert.ok(first.entry.givenAt === null || Number.isSafeInteger(first.entry.givenAt), `givenAt=${label} 必须是 null 或安全整数，实际 ${String(first.entry.givenAt)}`)
    const second = noThrow(`givenAt=${label} 再命中`, () => skillGiveDecision({ sessionId, slug: 'r3-ts', body, visible: new Set([7]) }))
    const expectedReuse = first.entry.givenAt === 7
    assert.equal(second.state === 'reuse', expectedReuse, `givenAt=${label}：只有时间戳真的落在可见面 [7] 上才允许复用，实际 ${second.state}/${second.reason}`)
    if (!expectedReuse) assert.notEqual(second.state, 'reuse', '脏时间戳绝不产生假复用')
    assert.ok(second.entry === null || second.entry.givenAt === null || Number.isSafeInteger(second.entry.givenAt))
  }

  // 5b session.seq 脏值：拿不到可信 seq 时 givenAt 只能是 null；负数 seq 这类「安全整数但不可信」
  //    一律退到「不产生假复用」这一条安全性质上（计划书只要求 givenAt = 给全文时 session.seq）。
  for (const [label, seq, mustBeNull] of [
    ['NaN', NaN, true],
    ['字符串 "7"', '7', true],
    ['小数 2.5', 2.5, true],
    ['2^53', 2 ** 53, true],
    ['Infinity', Infinity, true],
    ['负数 -3', -3, false],
  ]) {
    resetSkillSessions()
    const sessionId = `r3-seq-${label}`
    const first = noThrow(`session.seq=${label}`, () => skillGiveDecision({ sessionId, session: { seq }, slug: 'r3-ts', body }))
    assert.equal(first.state, 'first')
    assert.equal(Number.isNaN(first.entry.givenAt), false, `session.seq=${label} 注册表里不得出现 NaN`)
    if (mustBeNull) {
      assert.equal(first.entry.givenAt, null, `session.seq=${label} 不得编造 givenAt，实际 ${String(first.entry.givenAt)}`)
    } else {
      assert.ok(first.entry.givenAt === null || Number.isSafeInteger(first.entry.givenAt), `session.seq=${label} 必须是 null 或安全整数`)
    }
    const second = noThrow(`session.seq=${label} 再命中`, () => skillGiveDecision({ sessionId, session: { seq }, slug: 'r3-ts', body, visible: new Set([7, 0]) }))
    assert.notEqual(second.state, 'reuse', 'seq 不可信 → 没有可信时间戳，不得假复用')
    assert.equal(Number.isNaN(second.entry.givenAt), false)
  }

  // 5c 伪造历史条目：bodyHash 脏 → regive(body-changed)，不许当复用
  resetSkillSessions()
  const state = skillSessionOf('r3-forged')
  state.skills.set('r3-ts', { name: '脏条目', turn: 1, chars: body.length, bodyHash: undefined, givenAt: 5, giveCount: 9, reuses: 0, anchors: 'not-an-array' })
  const forged = noThrow('bodyHash 缺失的历史条目', () => skillGiveDecision({ sessionId: 'r3-forged', slug: 'r3-ts', body, visible: new Set([5]) }))
  assert.equal(forged.state, 'regive', 'bodyHash 对不上只能重给全文')
  assert.notEqual(forged.state, 'reuse')
  assert.equal(forged.reason, 'body-changed')
  assert.ok(Array.isArray(forged.anchors), '脏 anchors 必须被重算成数组')
  assert.equal(forged.entry.giveCount, 10, 'giveCount 按已有计数累加，不得变 NaN')
  assert.equal(Number.isFinite(forged.entry.giveCount), true)

  // 5d 合法条目 + 脏 anchors（字符串）+ 非法 lastReuseAt：复用照常，但锚点重算、时间被写成合法 ISO
  resetSkillSessions()
  skillGiveDecision({ sessionId: 'r3-reuse-dirty', slug: 'r3-ts', body, session: { seq: 5 } })
  const reuseState = skillSessionOf('r3-reuse-dirty')
  const seeded = reuseState.skills.get('r3-ts')
  reuseState.skills.set('r3-ts', { ...seeded, anchors: 'not-an-array', lastReuseAt: '不是时间' })
  const reused = noThrow('脏 anchors 的复用', () => skillGiveDecision({ sessionId: 'r3-reuse-dirty', slug: 'r3-ts', body, visible: new Set([5]) }))
  assert.equal(reused.state, 'reuse')
  assert.ok(Array.isArray(reused.anchors) && reused.anchors.length > 0, '脏 anchors 必须重算')
  assert.match(String(reused.entry.lastReuseAt), /^\d{4}-\d{2}-\d{2}T/, '复用时间必须写成合法 ISO')
  assert.ok(!JSON.stringify(reused.entry).includes('NaN'), '注册表条目不得含 NaN')

  // 5e 回执里的脏计数/脏锚点：仍 ≤400 字且可 JSON 往返
  const dirtyReceipt = noThrow('脏计数回执', () => buildReuseReceipt({
    slug: 'r3-ts',
    entry: { turn: 'abc', chars: {}, giveCount: -1, anchors: [null, 42, { a: 1 }] },
    skillFile: 'C:\\x\\SKILL.md',
  }))
  assert.ok(JSON.stringify(dirtyReceipt).length <= 400, `复用回执硬上限 400，实际 ${JSON.stringify(dirtyReceipt).length}`)
  assert.equal(Number.isNaN(dirtyReceipt.reused.turn), false)
  assert.deepEqual(JSON.parse(JSON.stringify(dirtyReceipt)), dirtyReceipt, '回执必须可 JSON 往返')
  assert.ok(Array.isArray(dirtyReceipt.anchors))
})

/* -------------------------------------------------------------------------- */
/* 6 事件 payload 深度脏值                                                     */
/* -------------------------------------------------------------------------- */
await check('6 事件 payload 深度脏值：async next、messages 非数组、surface getter 抛错、nodes 是 Set', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const made = createSkill(dataDir, draftSkill({ slug: 'r3-hook' }))
  const body = readSkillBySlug(dataDir, made.slug).body
  const audits = []
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })

  // 6a next 是 async 函数：listener 必须 await 到最终 decision 再挂目录
  const sessionA = fakeSession(10)
  skillGiveDecision({ sessionId: 'r3-h-async', session: { seq: 5 }, slug: made.slug, body })
  const asyncOut = await mustNotThrow('async next', () => hook.listener({ agent: { id: 'r3-h-async', session: sessionA } }, async () => ({ messages: [{ id: 'keep' }] })))
  assert.equal(asyncOut instanceof Promise, false, 'listener 必须返回已 resolve 的 decision，不是裸 Promise')
  assert.equal(asyncOut.messages.length, 2)
  assert.equal(asyncOut.messages[0].id, 'keep', '原有 messages 必须保留')
  assert.ok(isCatalog(asyncOut.messages[1]))

  // 6b decision.messages 非数组：追加时不得崩，结果仍是数组
  let variant = 0
  for (const messages of [null, 'x', {}, 42, false]) {
    variant += 1
    const sessionId = `r3-h-msgs-${variant}`
    const session = fakeSession(10)
    skillGiveDecision({ sessionId, session: { seq: 5 }, slug: made.slug, body })
    const decision = { messages }
    const out = await mustNotThrow(`messages=${String(messages)}`, () => hook.listener({ agent: { id: sessionId, session } }, () => decision))
    assert.ok(Array.isArray(out.messages), `messages=${String(messages)} 追加后必须是数组，实际 ${typeof out.messages}`)
    assert.equal(out.messages.length, 1)
    assert.ok(isCatalog(out.messages[0]))
  }

  // 6c decision.kind === 'reject'：原样透传（连同一个对象）
  const reject = { kind: 'reject', messages: [] }
  const sessionReject = fakeSession(10)
  skillGiveDecision({ sessionId: 'r3-h-reject', session: { seq: 5 }, slug: made.slug, body })
  assert.equal(await mustNotThrow('reject 透传', () => hook.listener({ agent: { id: 'r3-h-reject', session: sessionReject } }, () => reject)), reject)

  // 6d surface 是抛错的 getter：hook 内部吞掉，只放行 + 记一次降级
  const throwingHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir, audit: (line) => audits.push(line) })
  const throwingSession = {
    seq: 5,
    get surface() {
      throw new Error('surface getter boom')
    },
    eventAt: () => undefined,
  }
  skillGiveDecision({ sessionId: 'r3-h-surface', session: { seq: 5 }, slug: made.slug, body })
  const throwDecision = { messages: [{ id: 'keep' }] }
  const thrownOut = await mustNotThrow('surface getter 抛错', () => throwingHook.listener({ agent: { id: 'r3-h-surface', session: throwingSession } }, () => throwDecision))
  assert.equal(thrownOut, throwDecision, 'surface 读不了必须原样放行')
  assert.equal(thrownOut.messages.length, 1, '降级时不得追加目录')
  assert.equal(throwingHook.isDegraded(), true)
  assert.ok(audits.some((line) => line.includes('catalog: skipped')), '降级必须写审计')

  // 6e surface.nodes 是 Set（不是数组）：不可用 → 降级
  const setHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const setSession = { seq: 5, surface: { nodes: new Set([1, 2]) }, eventAt: () => undefined }
  skillGiveDecision({ sessionId: 'r3-h-set', session: { seq: 5 }, slug: made.slug, body })
  const setOut = await mustNotThrow('nodes 是 Set', () => setHook.listener({ agent: { id: 'r3-h-set', session: setSession } }, () => ({ messages: [] })))
  assert.equal(setOut.messages.length, 0, 'nodes 非数组 → 不发目录')
  assert.equal(setHook.isDegraded(), true)

  // 6f agent.id 非字符串（数字/对象）：不建会话桶、只放行
  const sizeBefore = skillSessionRegistry.size
  for (const id of [42, { name: 'x' }, null, undefined]) {
    const out = await mustNotThrow(`agent.id=${String(id)}`, () => throwingHook.listener({ agent: { id, session: fakeSession(10) } }, () => ({ messages: [] })))
    assert.equal(Array.isArray(out.messages) ? out.messages.length : 0, 0, '没有合法 sessionId 不得发目录')
  }
  assert.equal(skillSessionRegistry.size, sizeBefore, '非法 agent.id 不得新建注册表桶')

  // 6g args 带多余参数（host 传 event 之类）：仍按最后一个是 next 处理
  const extraPayload = { agent: { id: 'r3-h-extra', session: fakeSession(10) } }
  skillGiveDecision({ sessionId: 'r3-h-extra', session: { seq: 5 }, slug: made.slug, body })
  const extraOut = await mustNotThrow('args 带多余参数', () => hook.listener(extraPayload, { some: 'event' }, () => ({ messages: [] })))
  assert.equal(extraOut.messages.length, 1, '最后一个函数必须是 next')

  // 6h session.seq 超大：反扫范围必须有界、不抛；这次会话没有已发布目录，最多追加一条首发目录
  const hugeHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const hugeSession = { seq: 2 ** 40, surface: { nodes: [] }, eventAt: () => undefined }
  skillGiveDecision({ sessionId: 'r3-h-huge', session: { seq: 5 }, slug: made.slug, body })
  const hugeStarted = Date.now()
  const hugeOut = await mustNotThrow('seq 超大', () => hugeHook.listener({ agent: { id: 'r3-h-huge', session: hugeSession } }, () => ({ messages: [] })))
  const hugeMs = Date.now() - hugeStarted
  assert.ok(Array.isArray(hugeOut.messages) && hugeOut.messages.length <= 1, '超大 seq 下最多追加一条目录')
  if (hugeOut.messages.length === 1) assert.ok(isCatalog(hugeOut.messages[0]))
  assert.ok(hugeMs < 3000, `超大 seq 下反扫必须有界，实际 ${hugeMs}ms`)
  const boomHook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })
  const boomSession = { seq: 5, surface: { nodes: [1] }, eventAt: () => { throw new Error('eventAt boom') } }
  skillGiveDecision({ sessionId: 'r3-h-evat', session: { seq: 5 }, slug: made.slug, body })
  const boomOut = await mustNotThrow('eventAt 抛错', () => boomHook.listener({ agent: { id: 'r3-h-evat', session: boomSession } }, () => ({ messages: [] })))
  assert.equal(boomOut.messages.length, 0, '读日志抛错必须降级，不冒泡')
  assert.equal(boomHook.isDegraded(), true)
})

/* -------------------------------------------------------------------------- */
/* 7 同一 sessionId 并发写：next() 期间工具命中第二个技能                        */
/* -------------------------------------------------------------------------- */
await check('7 同一 sessionId 并发写：A 停在 next() 时命中第二技能，只发一条整份替换目录、无脏条目', async () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const skillOne = createSkill(dataDir, draftSkill({ slug: 'r3-par-one', body: bodyWithAnchors('并发正文一') }))
  const skillTwo = createSkill(dataDir, draftSkill({ slug: 'r3-par-two', body: bodyWithAnchors('并发正文二') }))
  const recall = toolByName(buildTools((definition) => definition, { dataDir }), 'engram_recall')
  const session = fakeSession(20)
  const exec = hostExec('r3-par-s', session)
  const hook = createSkillCatalogHook({ config: { skillCatalog: true }, dataDirOf: () => dataDir })

  // 先给技能一并发首版目录（落盘）
  const giveOne = noThrow('并发前给技能一', () => recall.execute({ skill: skillOne.slug }, exec))
  assert.equal(giveOne.give.state, 'first')
  const publish1 = await mustNotThrow('并发前首版目录', () => hook.listener({ agent: { id: 'r3-par-s', session } }, () => ({ messages: [] })))
  const catalog1 = catalogsOf(publish1)[0]
  assert.ok(catalog1 !== undefined)
  session.appendCatalog(session.seq, catalog1)

  // A 停在 next() 里；期间工具命中技能二；随后放行 A
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const decision = { messages: [{ id: 'keep' }] }
  const pendingA = hook.listener({ agent: { id: 'r3-par-s', session } }, () => gate)
  const giveTwo = noThrow('并发期间给技能二', () => recall.execute({ skill: skillTwo.slug }, exec))
  assert.equal(giveTwo.give.state, 'first', '技能二在本会话是首给')
  release(decision)
  const outA = await mustNotThrow('放行 A', () => pendingA)

  const catalogsA = catalogsOf(outA)
  assert.equal(catalogsA.length, 1, '一次 pre-step 只追加一条目录')
  const catalogA = catalogsA[0]
  assert.equal(catalogA.source.update, true, '本会话已发布过目录 → 必须走整份替换')
  assert.deepEqual(catalogA.source.entries.map((entry) => entry.name), ['engram:r3-par-one', 'engram:r3-par-two'], '目录条目必须覆盖两个技能且按名排序、不重复')
  assert.equal(new Set(catalogA.source.entries.map((entry) => entry.name)).size, 2, '目录条目不得重复')
  assert.deepEqual(catalogA.source.bodyHashes, [bodyHashOf(readSkillBySlug(dataDir, skillOne.slug).body), bodyHashOf(readSkillBySlug(dataDir, skillTwo.slug).body)])
  assert.equal(outA.messages.length, 2)
  assert.equal(outA.messages[0].id, 'keep')

  // 注册表：两条、字段形状固定、无脏字段
  assert.equal(skillSessionRegistry.size, 1, '并发不得多建会话桶')
  const state = skillSessionOf('r3-par-s')
  assert.equal(state.skills.size, 2)
  for (const slug of [skillOne.slug, skillTwo.slug]) {
    const entry = state.skills.get(slug)
    assert.deepEqual(
      Object.keys(entry).sort(),
      ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn'],
      '注册表条目字段固定，不得出现并发写入的临时字段',
    )
    assert.equal(entry.giveCount, 1, '并发下同一技能只记一次首给')
    assert.equal(entry.reuses, 0)
    assert.match(entry.bodyHash, /^[0-9a-f]{16}$/, 'bodyHash 必须是 16 位十六进制，不能是 undefined')
    assert.ok(Number.isSafeInteger(entry.givenAt), 'givenAt 必须是安全整数')
    assert.ok(JSON.stringify(entry).length <= 400)
    assert.ok(!JSON.stringify(entry).includes('NaN'))
  }

  // 目录落盘后再并发两条 pre-step：digest 相同 → 都不发
  session.appendCatalog(session.seq, catalogA)
  const [outB, outC] = await mustNotThrow('目录可见后并发两条 pre-step', () => Promise.all([
    hook.listener({ agent: { id: 'r3-par-s', session } }, () => ({ messages: [] })),
    hook.listener({ agent: { id: 'r3-par-s', session } }, () => ({ messages: [] })),
  ]))
  assert.equal(catalogsOf(outB).length + catalogsOf(outC).length, 0, '目录可见且 digest 一致时不得重复发布')
  assert.equal(skillSessionOf('r3-par-s').skills.size, 2, 'pre-step 不得增加注册表条目')

  // 并发两次工具命中同一技能：一条 giveCount=1、一次复用，usage 必须是 [first, reuse]
  resetSkillSessions()
  const pairDir = newDataDir()
  const pairSkill = createSkill(pairDir, draftSkill({ slug: 'r3-par-pair', body: bodyWithAnchors('并发同一技能') }))
  const pairRecall = toolByName(buildTools((definition) => definition, { dataDir: pairDir }), 'engram_recall')
  const pairSession = hostSession(20, [20])
  const pairExec = hostExec('r3-par-pair-s', pairSession)
  const [pairA, pairB] = noThrow('并发两次命中同一技能', () => [
    pairRecall.execute({ skill: pairSkill.slug }, pairExec),
    pairRecall.execute({ skill: pairSkill.slug }, pairExec),
  ])
  assert.equal(pairA.give.state, 'first', '第一次必须首给')
  assert.equal(pairB.mode, 'skill-reuse', '同一可见面下第二次必须复用，不能重复全文')
  assert.equal(skillSessionOf('r3-par-pair-s').skills.size, 1, '并发两次只留一条记录')
  const pairEntry = skillSessionOf('r3-par-pair-s').skills.get(pairSkill.slug)
  assert.equal(pairEntry.giveCount, 1)
  assert.equal(pairEntry.reuses, 1)
  const pairRows = readUsage(pairDir, 20)
  assert.deepEqual(pairRows.map((row) => row.reused), ['first', 'reuse'], 'usage 必须按 first→reuse 记账')
})

/* -------------------------------------------------------------------------- */
/* 8 多会话 × 多轮：条目数恒定、堆内存不随轮次线性增长                          */
/* -------------------------------------------------------------------------- */
await check('8 20 会话 × 40 轮 × 5 技能：注册表条目数恒定、真实堆内存不随轮次线性增长', () => {
  resetSkillSessions()
  const dataDir = newDataDir()
  const slugs = []
  for (let index = 0; index < 5; index += 1) {
    const made = createSkill(dataDir, draftSkill({ slug: `r3-round-${index}`, body: bodyWithAnchors(`轮次正文 ${index}`) }))
    slugs.push(made.slug)
  }
  const bodies = slugs.map((slug) => readSkillBySlug(dataDir, slug).body)
  const sessionCount = 20
  const givenEntryKeys = ['anchors', 'bodyHash', 'chars', 'giveCount', 'givenAt', 'lastReuseAt', 'name', 'reuses', 'turn']
  const snapshots = []

  const runRound = (round) => {
    for (let session = 0; session < sessionCount; session += 1) {
      const sessionId = `r3-round-s${session}`
      slugs.forEach((slug, index) => {
        skillGiveDecision({ sessionId, slug, body: bodies[index], visible: new Set(), givenAt: null })
      })
    }
    if (round % 5 === 0 || round === 1) {
      let total = 0
      for (let session = 0; session < sessionCount; session += 1) {
        const state = skillSessionOf(`r3-round-s${session}`)
        total += state.skills.size
        assert.ok(state.skills.size <= 5, `会话 ${session} 超过 catalogMaxSkills 上限，实际 ${state.skills.size}`)
      }
      snapshots.push({ round, buckets: skillSessionRegistry.size, entries: total })
    }
  }

  // 预热：条目已在第 1 轮建满，之后每轮只做替换
  runRound(1)
  const warmEntries = snapshots[snapshots.length - 1]
  assert.equal(warmEntries.buckets, sessionCount, '20 个会话各一个桶')
  assert.equal(warmEntries.entries, sessionCount * 5, '每会话 5 条，共 100 条')
  const heapWarm = process.memoryUsage().heapUsed

  for (let round = 2; round <= 40; round += 1) runRound(round)
  const heapAfter = process.memoryUsage().heapUsed

  // 每轮结束后条目数恒定（不随轮次增长）
  for (const snapshot of snapshots) {
    assert.equal(snapshot.buckets, sessionCount, `第 ${snapshot.round} 轮桶数必须恒定 20，实际 ${snapshot.buckets}`)
    assert.equal(snapshot.entries, sessionCount * 5, `第 ${snapshot.round} 轮条目数必须恒定 100，实际 ${snapshot.entries}`)
  }
  // 每条记录字段固定、体积有界
  let totalBytes = 0
  for (let session = 0; session < sessionCount; session += 1) {
    const state = skillSessionOf(`r3-round-s${session}`)
    for (const slug of slugs) {
      const entry = state.skills.get(slug)
      assert.deepEqual(Object.keys(entry).sort(), givenEntryKeys, '条目字段不得随轮次增加')
      assert.ok(JSON.stringify(entry).length <= 400, `条目必须有界，实际 ${JSON.stringify(entry).length}`)
      totalBytes += JSON.stringify(entry).length
    }
    // 计数器是单个整数（线性增长的是它，不是内存结构）
    assert.ok(Number.isSafeInteger(state.turnCounter) && state.turnCounter > 0)
  }
  assert.ok(totalBytes <= 100 * 400, `100 条记录总体积有界，实际 ${totalBytes}`)
  // 堆内存：条目已恒定后继续 39 轮（≈3900 次判定）不得线性涨；阈值 8MB（只为抓「每条命中都留副本」这类泄漏）
  const heapGrowth = heapAfter - heapWarm
  assert.ok(heapGrowth < 8 * 1024 * 1024, `预热后 39 轮堆增长必须有界（<8MB），实际 ${(heapGrowth / 1024 / 1024).toFixed(2)}MB`)

  // 清空后注册表归零，再来一轮只留 100 条（不残留旧会话）
  resetSkillSessions()
  assert.equal(skillSessionRegistry.size, 0, 'resetSkillSessions 后注册表必须清空')
  runRound(1)
  assert.equal(skillSessionRegistry.size, sessionCount)
  assert.equal(skillSessionOf('r3-round-s0').skills.size, 5)
  assert.equal(skillSessionOf('r3-round-s19').skills.size, 5)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
