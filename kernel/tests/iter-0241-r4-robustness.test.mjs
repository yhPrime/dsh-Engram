/**
 * 0.24.1「标签来源分面」第 4 轮 · 健壮性测试（独立测试，不改 kernel 源码）
 *
 * 目的：坏输入不崩、不写脏标签、不误伤真实经验库。按派单覆盖 14 组 test()：
 *  1) objective 坏类型：intent 是数字/对象/数组/null；buildAutoRecord 的取舍；
 *  2) artifacts 含 null/对象/嵌套数组/非数组，cwd 是对象；
 *  3) tools 畸形：字符串、null 元素、缺 args、args 非对象；
 *  4) args.command 是数组/对象/数字（autoTagsOf 与 buildAutoRecord 两侧）；
 *  5) 2MB 单行含 regex 元字符：不崩 + 计时（>1s 记缺陷）；
 *  6) 命令里塞满对象词 / 换行注入：对象标签必须为空（强断言）；
 *  7) emoji 第 2000 码元正好切在代理对中间：不劈代理项、不崩；
 *  8) 对象面不读命令的强断言（课件/PPT/Word/教案/codex/dsh-engram）；
 *  9) 动作面边界 `git commit --help`：如实记录现状，不判缺陷；
 * 10) tag-registry 文件坏（坏 JSON / 数组 / 空文件）→ 不崩、退回内建；
 * 11) 用户新增对象词登记后：只在意图/产物/工作区命中，命令命中无效；
 * 12) buildAutoRecord 端到端：坏输入下 null 或干净标签，落库后 readStore 读回合法；
 * 13) 性能：100 条 2000 码点命令的 autoTagsOf 耗时（只报数，>1s 记缺陷）；
 * 14) 真实经验库只读：manifest.json 的 sha256 前后一致。
 *
 * 边界口径：`git commit --help` 目前与真提交同样给「提交」——这是被测实现的现状，
 * 本文件锁定现状、写进日志，不判缺陷（派单第 5 条）。
 *
 * 所有写入只落在 os.tmpdir()；真实库 C:\Users\yh\WorkDeepSeek\.exp 全程只读。
 *
 * Run: node --test kernel/tests/iter-0241-r4-robustness.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import test, { after, beforeEach } from 'node:test'

import { autoTagsOf, buildAutoRecord, clipByCodePoint } from '../auto-record.js'
import { createTools } from '../engine.js'
import { ensureDefaultTypes, readStore } from '../store.js'
import { facetOf, resetTagOverridesForTests } from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与全局状态 */

/** 中性工作区：不含任何对象词，避免 cwd 干扰对象面断言。 */
const NEUTRAL = String.raw`C:\neutral\ws`
/** 真实经验库（只读）：任务派单指定的绝对路径。 */
const REAL_EXP_DIR = String.raw`C:\Users\yh\WorkDeepSeek\.exp`
const REAL_EXP_MANIFEST = path.join(REAL_EXP_DIR, 'manifest.json')
/** 本进程创建的临时目录（收尾统一清理，并用于证明没碰真实库）。 */
const createdDirs = []

const pwsh = (command) => ({ name: 'pwsh', args: { command } })
const write = (target) => ({ name: 'write', args: { path: target } })
const edit = (target) => ({ name: 'edit', args: { path: target } })
const present = (...targets) => ({ name: 'present', args: { files: targets.map((p) => ({ path: p })) } })

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** 测试开始前拍一次真实库指纹（只读）。 */
const realManifestHashBefore = fs.existsSync(REAL_EXP_MANIFEST) ? sha256File(REAL_EXP_MANIFEST) : ''

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function cleanup(...dirs) {
  for (const dir of dirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言
    }
  }
}

/** 在 os.tmpdir() 下造一个带 tag-registry.json 的数据目录（raw 给了就按原样写）。 */
function registryDir(entries, raw) {
  const dir = tempDir('engram-iter241-r4-tag-')
  const body = raw !== undefined ? raw : JSON.stringify({ version: 1, tags: entries })
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), body, 'utf8')
  return dir
}

/** 造一条空的默认库（写入只发生在临时目录）。 */
function freshLibrary() {
  const dataDir = tempDir('engram-iter241-r4-lib-')
  ensureDefaultTypes(dataDir)
  return dataDir
}

function recordOf(dataDir) {
  const tools = createTools({ dataDir, sessionsRoot: tempDir('engram-iter241-r4-sessions-') }, (definition) => definition)
  const record = tools.find((tool) => tool.name === 'engram_record')
  assert.ok(record, 'engram_record 未注册')
  return record
}

/** 标签必须是词表内、去重、≤6 的字符串（脏标签统一从这里失败）。 */
function assertTagsClean(tags, label) {
  assert.ok(Array.isArray(tags), `${label}：标签不是数组`)
  assert.ok(tags.length <= 6, `${label}：标签超过 6 个：${JSON.stringify(tags)}`)
  const seen = new Set()
  for (const tag of tags) {
    assert.equal(typeof tag, 'string', `${label}：标签不是字符串：${JSON.stringify(tag)}`)
    assert.notEqual(String(tag).trim(), '', `${label}：出现空标签`)
    assert.equal(seen.has(tag.toLowerCase()), false, `${label}：标签重复：${tag}`)
    seen.add(tag.toLowerCase())
    assert.notEqual(facetOf(tag), null, `${label}：出现词表外的脏标签「${tag}」`)
  }
}

function objectTagsOf(tags) {
  return tags.filter((tag) => facetOf(tag) === 'object')
}

const isHighSurrogate = (unit) => unit >= 0xd800 && unit <= 0xdbff
const isLowSurrogate = (unit) => unit >= 0xdc00 && unit <= 0xdfff

/** 找出孤立代理项（高代理后必须跟低代理，低代理前必须有高代理）的下标。 */
function loneSurrogateIndexes(text) {
  const out = []
  const value = String(text === undefined || text === null ? '' : text)
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index)
    const next = index + 1 < value.length ? value.charCodeAt(index + 1) : -1
    const prev = index > 0 ? value.charCodeAt(index - 1) : -1
    if (isHighSurrogate(unit) && !isLowSurrogate(next)) out.push(index)
    if (isLowSurrogate(unit) && !isHighSurrogate(prev)) out.push(index)
  }
  return out
}

// 词表覆盖是模块级单例：每个用例开始前回到内建词表，避免用例间串味。
beforeEach(() => resetTagOverridesForTests())
after(() => {
  resetTagOverridesForTests()
  for (const dir of createdDirs) cleanup(dir)
})

/* ───────────────────────── 1) objective 坏类型 ───────────────────────── */

test('1) objective 坏类型：intent 数字/对象/数组/null 不崩、不臆造对象标签；buildAutoRecord 该 null 就 null', () => {
  const tools = [pwsh('git push')]
  const observed = []

  for (const intent of [42, 0, { a: 1 }, ['推送发布'], null, undefined, true]) {
    let tags
    assert.doesNotThrow(() => {
      tags = autoTagsOf({ intent, cwd: NEUTRAL, tools })
    }, `intent=${JSON.stringify(intent)} 拖垮了 autoTagsOf`)
    assertTagsClean(tags, `intent=${JSON.stringify(intent)}`)
    assert.deepEqual(tags, ['推送'], `intent=${JSON.stringify(intent)} 时只该按命令给「推送」，实际 ${JSON.stringify(tags)}`)
    assert.deepEqual(objectTagsOf(tags), [], '坏意图不该从命令里长出对象标签')
    observed.push({ intent: JSON.stringify(intent), tags })
  }

  // buildAutoRecord：数字/0/null/undefined/空白一律不记。
  for (const intent of [42, 0, null, undefined, '', '   ', []]) {
    assert.doesNotThrow(() => {
      const record = buildAutoRecord({ sessionId: 'sess-bad-intent', turn: 1, cwd: NEUTRAL, intent, tools: [write('a.md')] })
      assert.equal(record, null, `intent=${JSON.stringify(intent)} 不该生成自动记录`)
    }, `intent=${JSON.stringify(intent)} 拖垮了 buildAutoRecord`)
  }

  // 数组意图被 String() 转成文本（当前口径）：内容合法、标签干净即可。
  const fromArray = buildAutoRecord({
    sessionId: 'sess-bad-intent',
    turn: 2,
    cwd: NEUTRAL,
    intent: ['推送发布'],
    tools: [write('a.md')],
  })
  assert.ok(fromArray, '数组意图（可转成合法文本）仍应生成记录')
  assert.equal(fromArray.intent, '推送发布')
  assertTagsClean(fromArray.context || [], '数组意图')

  // 对象意图：buildAutoRecord 目前会 String 成 "[object Object]" 并落成一条记录。
  // 这里只锁定「不崩 + 标签干净」，把意图文本现状写进日志（见报告低危观察，非本轮回归）。
  let fromObject
  assert.doesNotThrow(() => {
    fromObject = buildAutoRecord({
      sessionId: 'sess-bad-intent',
      turn: 3,
      cwd: NEUTRAL,
      intent: { a: 1 },
      tools: [write('a.md')],
    })
  }, '对象意图拖垮了 buildAutoRecord')
  if (fromObject !== null) {
    assert.equal(typeof fromObject.intent, 'string')
    assertTagsClean(fromObject.context || [], '对象意图')
  }
  console.log('R4_BAD_INTENT ' + JSON.stringify({
    probes: observed,
    objectIntentRecord: fromObject === null ? null : { intent: fromObject.intent, context: fromObject.context || [] },
  }))
})

/* ──────────────── 2) artifacts / cwd 坏类型 ──────────────── */

test('2) artifacts 含 null/对象/嵌套数组/非数组、cwd 是对象：不崩，坏值不进对象面', () => {
  // 只有字符串产物路径算数：嵌套数组里的 deck.pptx 不算，坏对象不算。
  const nested = autoTagsOf({
    intent: '推送发布',
    cwd: NEUTRAL,
    artifacts: [null, 5, { path: '课件' }, ['C:\\neutral\\ws\\deck.pptx'], 'C:\\neutral\\ws\\deck.pptx'],
    tools: [pwsh('echo 课件 PPT Word')],
  })
  assertTagsClean(nested, 'artifacts 坏值')
  assert.deepEqual(nested, ['PPT', '推送'], '只有字符串产物该进对象面')

  // artifacts 根本不是数组：忽略，不崩。
  const notArray = autoTagsOf({ intent: '推送发布', cwd: NEUTRAL, artifacts: 'C:\\neutral\\ws\\deck.pptx' })
  assert.deepEqual(notArray, ['推送'])

  // artifacts 全是坏值：对象面退化为空，只剩意图里的动作。
  const allBad = autoTagsOf({ intent: '推送发布', cwd: NEUTRAL, artifacts: [null, { a: 1 }, ['x'], 42] })
  assert.deepEqual(allBad, ['推送'])

  // cwd 是对象：忽略，不崩；产物路径仍可正常给对象。
  const cwdObject = autoTagsOf({
    intent: '推送发布',
    cwd: { path: 'C:\\neutral\\课件' },
    artifacts: ['C:\\neutral\\ws\\deck.pptx'],
  })
  assertTagsClean(cwdObject, 'cwd 对象')
  assert.deepEqual(cwdObject, ['PPT', '推送'])

  // cwd=null/数字/数组也不崩。
  for (const cwd of [null, 42, ['C:\\neutral\\课件']]) {
    assert.doesNotThrow(() => {
      const tags = autoTagsOf({ intent: '推送发布', cwd })
      assert.deepEqual(tags, ['推送'])
    }, `cwd=${JSON.stringify(cwd)} 拖垮了 autoTagsOf`)
  }

  console.log('R4_BAD_ARTIFACTS ' + JSON.stringify({ nested, notArray, cwdObject }))
})

/* ───────────────────────── 3) tools 畸形 ───────────────────────── */

test('3) tools 畸形（字符串/null 元素/缺 args/args 非对象）：不崩、坏项被跳过', () => {
  const base = { sessionId: 'sess-bad-tools', turn: 1, cwd: NEUTRAL, intent: '整理这一轮输出' }

  // autoTagsOf：tools 不是数组或元素是垃圾 → 当作没有工具信号。
  for (const tools of ['write', 42, { name: 'write' }, null, undefined]) {
    assert.doesNotThrow(() => {
      const tags = autoTagsOf({ ...base, tools })
      assert.deepEqual(tags, [], `tools=${String(tools)} 应被安全忽略`)
    }, `tools=${String(tools)} 拖垮了 autoTagsOf`)
  }
  const junk = [null, 'pwsh', 7, { name: null }, { name: 'pwsh' }, { name: 'pwsh', args: null }, { name: 'pwsh', args: { command: 123 } }]
  assert.deepEqual(autoTagsOf({ ...base, tools: junk }), [], '垃圾工具项不该凑出标签，也不该崩')

  // buildAutoRecord：缺 args / args 非对象仍能压出过程，且标签干净。
  const missingArgs = buildAutoRecord({ ...base, tools: [{ name: 'write' }] })
  assert.ok(missingArgs, '缺 args 的 write 仍算交付动作')
  assert.match(missingArgs.action, /^改文件/u)
  assert.deepEqual(missingArgs.context, ['编写'])

  const argsString = buildAutoRecord({ ...base, tools: [{ name: 'write', args: String.raw`C:\ws\a.js` }] })
  assert.ok(argsString)
  assert.match(argsString.action, /^改文件/u)
  assert.deepEqual(argsString.context, ['编写'])

  const argsNull = buildAutoRecord({ ...base, tools: [{ name: 'pwsh', args: null }] })
  assert.ok(argsNull)
  assert.match(argsNull.action, /^跑命令/u)
  assert.deepEqual(argsNull.context ?? [], [])

  // 全是垃圾元素：没有交付动作 → null。
  assert.equal(buildAutoRecord({ ...base, tools: [null, 'pwsh', 7, {}, { args: {} }] }), null)

  // 垃圾项 + 正常项：正常项照记，垃圾不挤掉它。
  const mixed = buildAutoRecord({ ...base, tools: [null, 'write', 7, { args: {} }, write('a.md')] })
  assert.ok(mixed)
  assert.match(mixed.action, /^改 a\.md$/u)
  assert.deepEqual(mixed.context, ['编写'])
  console.log('R4_BAD_TOOLS ' + JSON.stringify({
    missingArgs: missingArgs.action,
    argsNull: argsNull.action,
    mixed: mixed.action,
  }))
})

/* ───────────────────────── 4) args.command 坏类型 ───────────────────────── */

test('4) args.command 是数组/对象/数字、args 非对象：不崩、不写对象脏标签', () => {
  const base = { sessionId: 'sess-bad-command', turn: 1, cwd: NEUTRAL, intent: '整理这一轮输出' }

  // autoTagsOf：只认字符串命令；数组/对象/数字一律跳过，不崩。
  for (const command of [['git push'], { cmd: 'git push' }, 42, true, Symbol('x')]) {
    assert.doesNotThrow(() => {
      const tags = autoTagsOf({ ...base, tools: [{ name: 'pwsh', args: { command } }] })
      assert.deepEqual(tags, [], `command=${String(command)} 不该产生标签`)
    }, `command=${String(command)} 拖垮了 autoTagsOf`)
  }

  // buildAutoRecord：数组命令会被 describeTool 压成 "跑 git push"（进而给动作「推送」），
  // 但对象/数字命令只剩描述文本，不给任何标签；两侧都不产生对象标签。
  const arrayCommand = buildAutoRecord({ ...base, tools: [{ name: 'pwsh', args: { command: ['git push'] } }] })
  assert.ok(arrayCommand)
  assert.match(arrayCommand.action, /^跑 git push/u)
  assert.deepEqual(arrayCommand.context, ['推送'], '数组命令里的 git push 是真实动作，可以给动作标签')
  assert.deepEqual(objectTagsOf(arrayCommand.context), [])

  const objectWordsArray = buildAutoRecord({
    ...base,
    tools: [{ name: 'pwsh', args: { command: ['课件', 'PPT', 'Word', '教案'] } }],
  })
  assert.ok(objectWordsArray)
  assert.deepEqual(objectWordsArray.context ?? [], [], '数组命令里的对象词不能成为对象标签')

  for (const command of [{ cmd: 'git push' }, 42]) {
    const record = buildAutoRecord({ ...base, tools: [{ name: 'pwsh', args: { command } }] })
    assert.ok(record, `command=${String(command)} 仍是交付回合`)
    assert.match(record.action, /^跑 /u)
    assert.deepEqual(record.context ?? [], [], `command=${String(command)} 不该凑出标签`)
  }

  // args 本身不是对象（字符串）：不崩，命令丢失但记录仍在。
  const argsString = buildAutoRecord({ ...base, tools: [{ name: 'pwsh', args: 'git commit -m x' }] })
  assert.ok(argsString)
  assert.match(argsString.action, /^跑命令/u)
  assert.deepEqual(argsString.context ?? [], [])
  console.log('R4_BAD_COMMAND ' + JSON.stringify({
    array: { action: arrayCommand.action, context: arrayCommand.context },
    objectWords: objectWordsArray.context,
    argsString: argsString.action,
  }))
})

/* ───────────────────────── 5) 2MB 单行 + regex 元字符 ───────────────────────── */

test('5) 2MB 单行含 regex 元字符：不崩、不灾难性回溯（计时 >1s 记缺陷）', () => {
  const payload = '('.repeat(2 * 1024 * 1024 - 'git push'.length) + 'git push'
  assert.equal(payload.length, 2 * 1024 * 1024, '前提：单行正好 2MB')

  const started = performance.now()
  let tags
  assert.doesNotThrow(() => {
    tags = autoTagsOf({
      intent: '整理这一轮输出',
      process: '('.repeat(2 * 1024 * 1024),
      cwd: NEUTRAL,
      tools: [pwsh(payload)],
    })
  }, '2MB 单行命令拖垮了 autoTagsOf')
  const elapsed = performance.now() - started

  assertTagsClean(tags, '2MB 命令')
  assert.deepEqual(tags, [], '命令尾部信号被 2000 码点窗口截掉，且元字符不构成动作')
  assert.ok(Number.isFinite(elapsed), '计时不是有限数')
  console.log('R4_2MB ' + JSON.stringify({ chars: payload.length, processChars: 2 * 1024 * 1024, elapsedMs: Math.round(elapsed * 100) / 100, tags }))
  assert.ok(elapsed < 1000, `2MB 单行命令耗时 ${elapsed.toFixed(1)}ms，超过 1s（灾难性回溯缺陷）`)
})

/* ───────────────── 6) 命令塞对象词 / 换行注入 ───────────────── */

test('6) 命令里塞满对象词与换行注入：对象标签必须为空（强断言）', () => {
  const FORBIDDEN = ['课件', 'PPT', 'Word', '教案', 'Excel', 'WPS', '任务卡', '版式', '插页', '编写', 'codex', 'dsh-engram']

  const stuffed = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    tools: [pwsh('echo 课件 PPT Word 教案 Excel WPS 任务卡 版式 插页 编写 codex dsh-engram')],
  })
  assertTagsClean(stuffed, '对象词塞满命令')
  assert.deepEqual(stuffed, [], '命令只是打印对象词，不是这一轮做的事')
  for (const word of FORBIDDEN) {
    assert.equal(stuffed.includes(word), false, `命令里的「${word}」不该成为标签`)
  }

  const literalArray = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    tools: [pwsh("node -e \"console.log(['课件','PPT','Word','教案','编写'])\"")],
  })
  assert.deepEqual(literalArray, [], '脚本字面量里的对象词/动作词不算')

  // 换行注入：对象词放在第二行；只有同一行的 git push 算动作。
  const multiline = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    tools: [pwsh('echo ok\ngit push origin main\n# 课件 PPT Word 教案')],
  })
  assertTagsClean(multiline, '换行注入')
  assert.deepEqual(multiline, ['推送'], '只有同行真实出现的 git push 给动作，对象词仍不算')
  assert.deepEqual(objectTagsOf(multiline), [])

  // 注入对象词到 cwd 才会成为对象标签（对照，证明上面的空不是顺带失效）。
  const byCwd = autoTagsOf({ intent: '整理这一轮输出', cwd: 'C:\\neutral\\课件\\第3课' })
  assert.deepEqual(byCwd, ['课件'])
  console.log('R4_COMMAND_STUFF ' + JSON.stringify({ stuffed, multiline, byCwd }))
})

/* ───────────────── 7) emoji 切在代理对中间 ───────────────── */

test('7) 第 2000 码元切在代理对中间：不劈孤立代理项、不崩、窗口外信号不认', () => {
  const split = `${'a'.repeat(1999)}😀tail`
  const clipped = clipByCodePoint(split, 2000)
  assert.equal(clipped.length, 1999, '刀口落在代理对高位时应退一格')
  assert.deepEqual(loneSurrogateIndexes(clipped), [], '截断结果不能有孤立代理项')

  const splitCommand = `${'a'.repeat(1999)}😀 git push`
  const tags = autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [pwsh(splitCommand)] })
  assertTagsClean(tags, '代理对切断命令')
  assert.deepEqual(tags, [], 'git push 在第 2000 码元窗口之外，不该被认出来')

  // 代理对完整落在 2000 窗口内：结果仍是合法字符串。
  const fullPair = `${'a'.repeat(1998)}😀 git push`
  const fullClip = clipByCodePoint(fullPair, 2000)
  assert.equal(fullClip.length, 2000)
  assert.deepEqual(loneSurrogateIndexes(fullClip), [])

  // 信号在窗口内：正常认出。
  assert.deepEqual(
    autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [pwsh(`git push ${'😀'.repeat(1500)}`)] }),
    ['推送'],
  )
  // 纯 emoji 超长命令：不崩。
  assert.doesNotThrow(() => {
    const emojiTags = autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [pwsh('😀'.repeat(5000))] })
    assert.deepEqual(emojiTags, [])
  }, '纯 emoji 命令拖垮了 autoTagsOf')

  console.log('R4_SURROGATE ' + JSON.stringify({
    clippedLength: clipped.length,
    fullClipLength: fullClip.length,
    splitCommandTags: tags,
  }))
})

/* ───────────── 8) 对象面不读命令：强断言 ───────────── */

test('8) 对象面不读命令：命令塞满对象词（含 codex/dsh-engram）时对象标签必须为空', () => {
  const withoutAction = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    tools: [pwsh('echo 课件 PPT Word 教案 codex dsh-engram awesome-dsh-plugin 研学课 思政')],
  })
  assertTagsClean(withoutAction, '对象面不读命令')
  assert.deepEqual(withoutAction, [], 'intent/产物/工作区都与对象词无关时不该有标签')

  const withAction = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    tools: [pwsh('git push origin main; echo 课件 PPT Word 教案 codex dsh-engram')],
  })
  assertTagsClean(withAction, '对象面不读命令（带动作）')
  assert.deepEqual(withAction, ['推送'], '只该保留命令证明的动作面')
  assert.deepEqual(objectTagsOf(withAction), [], '对象标签必须来自意图/产物/工作区，不能来自命令')
  for (const word of ['课件', 'PPT', 'Word', '教案', 'codex', 'dsh-engram']) {
    assert.equal(withAction.includes(word), false, `命令里的「${word}」不该成为标签`)
  }

  // 对照：同一个对象词放在意图里就生效，说明空不是因为词表不认。
  assert.deepEqual(autoTagsOf({ intent: '给课件补一页', cwd: NEUTRAL, tools: [pwsh('echo hi')] }), ['课件'])
  console.log('R4_NO_COMMAND_FACE ' + JSON.stringify({ withoutAction, withAction }))
})

/* ───────────── 9) 动作面边界：--help ───────────── */

test('9) 动作面边界：git commit --help 目前与真提交同样给「提交」（如实记录现状，不判缺陷）', () => {
  const cases = [
    ['git commit --help', ['提交']],
    ['git help commit', ['提交']],
    ['git push --help', ['推送']],
    ['npm test --help', ['校验']],
    ['git log --oneline', []],
  ]
  const observed = []
  for (const [command, expected] of cases) {
    const tags = autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [pwsh(command)] })
    assertTagsClean(tags, command)
    assert.deepEqual(tags, expected, `${command} 的当前口径是 ${JSON.stringify(expected)}`)
    observed.push({ command, tags })
  }
  // 这些是只读/帮助命令，实现目前无法区分；本用例只锁定现状，不上报为缺陷。
  console.log('R4_HELP_BOUNDARY ' + JSON.stringify({ observed, note: '帮助命令与真动作同标签：现状，非本轮缺陷' }))
})

/* ───────────── 10) tag-registry 文件坏 ───────────── */

test('10) tag-registry.json 坏（坏 JSON / 顶层数组 / 空文件）：不崩、退回内建词表', () => {
  const cases = [
    { label: '坏 JSON', raw: '{ this is not json' },
    { label: '顶层数组', raw: JSON.stringify([{ name: 'PPT', facet: 'object' }, null, 42]) },
    { label: '空文件', raw: '' },
    { label: 'tags 不是数组', raw: JSON.stringify({ version: 1, tags: 'oops' }) },
  ]
  const results = []

  try {
    for (const item of cases) {
      const dataDir = registryDir([], item.raw)
      resetTagOverridesForTests()

      let tags
      assert.doesNotThrow(() => {
        tags = autoTagsOf({ intent: '给 PPT 补一页过渡页', cwd: NEUTRAL, dataDir, tools: [pwsh('echo hi')] })
      }, `${item.label}：autoTagsOf 崩了`)
      assertTagsClean(tags, item.label)
      assert.ok(tags.includes('PPT'), `${item.label}：没退回内建词表，标签是 ${JSON.stringify(tags)}`)
      assert.equal(facetOf('PPT'), 'object', `${item.label}：内建对象面丢了`)
      assert.equal(facetOf('编写'), 'action', `${item.label}：内建动作面丢了`)

      // 内建词表之外的用户词没登记就不该出现（坏文件不能被当成有效覆盖）。
      assert.deepEqual(
        autoTagsOf({ intent: '把计划书更新一下', cwd: NEUTRAL, dataDir, tools: [pwsh('echo hi')] }),
        [],
        `${item.label}：坏文件不该提供「计划书」`,
      )

      // buildAutoRecord 走同一条 dataDir 加载路径，也不能崩。
      let record
      assert.doesNotThrow(() => {
        record = buildAutoRecord({
          sessionId: 'sess-bad-registry',
          turn: 1,
          cwd: NEUTRAL,
          intent: '给 PPT 补一页过渡页',
          dataDir,
          tools: [write('C:\\neutral\\ws\\deck.pptx')],
        })
      }, `${item.label}：buildAutoRecord 崩了`)
      assert.ok(record, `${item.label}：不该返回 null`)
      assert.deepEqual(record.context, ['PPT', '编写'], `${item.label}：标签不正确`)
      results.push({ label: item.label, tags: record.context })
    }
  } finally {
    resetTagOverridesForTests()
  }
  console.log('R4_BAD_REGISTRY ' + JSON.stringify(results))
})

/* ───────── 11) 用户新增对象词只认意图/产物/工作区 ───────── */

test('11) tag-registry 新增对象词：意图/产物/工作区命中，命令命中无效', () => {
  const dataDir = registryDir([{ name: '复盘', facet: 'object', description: '复盘文档。', aliases: [] }])

  // 先走一次 autoTagsOf，让覆盖生效（loadTagOverrides）。
  const byIntent = autoTagsOf({ intent: '做一次复盘', cwd: NEUTRAL, dataDir, tools: [pwsh('echo hi')] })
  assert.deepEqual(byIntent, ['复盘'])
  assert.equal(facetOf('复盘'), 'object', '用户登记的对象面没生效')

  // 产物路径命中。
  const byArtifact = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    artifacts: ['C:\\neutral\\ws\\复盘.md'],
    dataDir,
    tools: [pwsh('echo hi')],
  })
  assert.deepEqual(byArtifact, ['复盘'])

  // 工作区命中。
  const byCwd = autoTagsOf({ intent: '整理这一轮输出', cwd: 'C:\\neutral\\复盘', dataDir, tools: [pwsh('echo hi')] })
  assert.deepEqual(byCwd, ['复盘'])

  // 命令命中无效：对象面不读命令正文。
  const byCommand = autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, dataDir, tools: [pwsh('echo 复盘')] })
  assert.deepEqual(byCommand, [], '命令里的用户对象词不该给对象标签')

  const commandWithAction = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    dataDir,
    tools: [pwsh('git push; echo 复盘')],
  })
  assert.deepEqual(commandWithAction, ['推送'], '命令只证明动作，不证明对象')
  assert.deepEqual(objectTagsOf(commandWithAction), [])

  // buildAutoRecord 端到端也遵守分面。
  const record = buildAutoRecord({
    sessionId: 'sess-custom-object',
    turn: 1,
    cwd: NEUTRAL,
    intent: '整理这一轮输出',
    dataDir,
    tools: [pwsh('echo 复盘'), write('C:\\neutral\\ws\\复盘.md')],
  })
  assert.ok(record)
  assert.deepEqual(record.context, ['复盘', '编写'], '产物路径给对象，write 给编写；命令里的「复盘」不额外贡献')
  console.log('R4_CUSTOM_OBJECT ' + JSON.stringify({ byIntent, byArtifact, byCwd, byCommand, record: record.context }))
})

/* ───────── 12) buildAutoRecord 端到端 + 落库读回 ───────── */

test('12) buildAutoRecord 端到端：坏输入下 null 或干净标签；落库后 readStore 读回合法', () => {
  const dataDir = freshLibrary()
  const record = recordOf(dataDir)
  const base = { sessionId: 'sess-r4-e2e', turn: 7, cwd: NEUTRAL }

  // 坏意图：数字/空数组/null/空白一律 null，不落库。
  for (const intent of [42, 0, [], null, undefined, '  ']) {
    const args = buildAutoRecord({ ...base, intent, tools: [write('a.md')] })
    assert.equal(args, null, `intent=${JSON.stringify(intent)} 不该生成记录`)
  }

  // 对象意图当前会被 String 成 "[object Object]"（与用例 1 同口径）：只要求不崩、标签干净。
  let objectIntentArgs
  assert.doesNotThrow(() => {
    objectIntentArgs = buildAutoRecord({ ...base, intent: { a: 1 }, tools: [write('a.md')] })
  }, '对象意图拖垮了 buildAutoRecord')
  if (objectIntentArgs !== null) assertTagsClean(objectIntentArgs.context || [], '对象意图端到端')

  // 坏工具 + 脏命令：仍生成记录，但标签必须干净。
  const args = buildAutoRecord({
    ...base,
    intent: '推送发布安装',
    tools: [
      null,
      'write',
      { name: 'pwsh', args: { command: ['git commit', '-m', 'x'] } },
      { name: 'present', args: { files: [null, { path: 42 }, { path: 'C:\\neutral\\ws\\a.md' }] } },
      write('C:\\neutral\\ws\\a.md'),
    ],
  })
  assert.ok(args, '有交付动作的回合应生成记录')
  assertTagsClean(args.context || [], '端到端记录')
  assert.deepEqual(args.context, ['推送', '提交'], '当前口径：意图给推送、命令数组压出的过程给提交')
  assert.deepEqual(objectTagsOf(args.context), [], '不该有对象脏标签')
  assert.equal(args.origin, 'auto')
  assert.equal(args.volatility, 'perishable')
  assert.ok(args.artifacts.includes('C:\\neutral\\ws\\a.md'))

  // 落库 + 读回。
  let receipt
  assert.doesNotThrow(() => {
    receipt = record.execute(args)
  }, 'engram_record 写入崩了')
  assert.ok(receipt && typeof receipt.id === 'string', '记录没有落库')

  const store = readStore(dataDir)
  const row = store.experiences.find((entry) => entry.id === receipt.id)
  assert.ok(row, '写入后 readStore 读不回来')
  assert.equal(row.intent, args.intent)
  assert.equal(row.action, args.action)
  assert.equal(row.origin, 'auto')
  assert.equal(row.volatility, 'perishable')
  assert.deepEqual(row.context, args.context, '读回的标签与写入不一致')
  assert.deepEqual(row.artifacts, args.artifacts)
  assert.match(row.note, /^\[auto\] /u)
  assertTagsClean(row.context, '读回的记录')

  // 坏意图不落库：库里只有这一条。
  assert.equal(store.experiences.length, 1, `坏输入不应落库，实际 ${store.experiences.length} 条`)
  console.log('R4_E2E ' + JSON.stringify({
    context: row.context,
    typeName: row.typeName,
    verdict: receipt.verdict,
    count: store.experiences.length,
  }))
})

/* ───────── 13) 性能：100 条 2000 码点命令 ───────── */

test('13) 性能：100 条 2000 码点命令的 autoTagsOf 耗时只报数（>1s 记缺陷）', () => {
  const command = `${'x'.repeat(1991)} git push`
  assert.equal(command.length, 2000, '前提：每条命令正好 2000 码点')
  const tools = Array.from({ length: 100 }, () => pwsh(command))

  const started = performance.now()
  let tags
  assert.doesNotThrow(() => {
    tags = autoTagsOf({ intent: '整理这一轮输出', process: '', cwd: NEUTRAL, tools })
  }, '100 条长命令拖垮了 autoTagsOf')
  const elapsed = performance.now() - started

  assertTagsClean(tags, '100 条长命令')
  // 第 1 条命令（2000 码点内）末尾的 git push 仍可见 → 当前口径给「推送」；只报耗时，不锁标签。
  console.log('R4_PERF ' + JSON.stringify({
    commands: tools.length,
    charsPerCommand: command.length,
    totalChars: tools.length * command.length,
    elapsedMs: Math.round(elapsed * 100) / 100,
    tags,
  }))
  assert.ok(Number.isFinite(elapsed), '计时不是有限数')
  assert.ok(elapsed < 1000, `100 条 2000 码点命令耗时 ${elapsed.toFixed(1)}ms，超过 1s（性能缺陷）`)
})

/* ───────── 14) 真实经验库只读 ───────── */

test('14) 真实经验库全程只读：manifest.json 的 sha256 前后一致', () => {
  assert.ok(fs.existsSync(REAL_EXP_MANIFEST), `找不到真实经验库 manifest：${REAL_EXP_MANIFEST}`)
  assert.notEqual(realManifestHashBefore, '', '测试开始时没拍到真实库指纹')
  const afterHash = sha256File(REAL_EXP_MANIFEST)
  assert.equal(afterHash, realManifestHashBefore,
    `测试期间真实经验库的 manifest.json 被改写了：\n前 ${realManifestHashBefore}\n后 ${afterHash}`)

  // 所有写入目录都必须落在临时目录，不能有任何一条指向真实库。
  const realRoot = path.resolve(REAL_EXP_DIR)
  for (const dir of createdDirs) {
    const resolved = path.resolve(dir)
    assert.ok(!`${resolved}${path.sep}`.startsWith(`${realRoot}${path.sep}`),
      `测试建了指向真实库的目录：${resolved}`)
  }
  console.log('R4_REAL_LIB ' + JSON.stringify({
    manifest: REAL_EXP_MANIFEST,
    sha256: realManifestHashBefore,
    tempDirs: createdDirs.length,
  }))
})
