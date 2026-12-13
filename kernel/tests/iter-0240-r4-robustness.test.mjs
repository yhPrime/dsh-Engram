/**
 * 0.24.0「自动记录自带分类与标签」第 4 轮 · 健壮性测试
 *
 * 目的：坏输入不崩、不写脏数据、不误伤真实数据。覆盖派单里的 8 个角度、16 组 test()：
 *  1) buildAutoRecord 的坏 tools（字符串/数字/对象/null、缺 name、args 畸形、command 数组/对象、深层嵌套）；
 *  2) buildAutoRecord 的截断（intent 500 / 命令预览 40 / note 2000）是否劈开代理对；
 *  3) 纯控制字符意图端到端（坏意图不落脏数据、钩子不崩、审计留证）；
 *  4) autoTagsOf 的坏 cwd / dataDir、12000 拼接上限、2MB 单行命令的计时（回溯检查）；
 *  5) isNoiseUserText 的非字符串类型；
 *  6) intentOfTurn 的坏 events 与 '2'/NaN/Infinity/负数 turn；
 *  7) userMessagesAfterTurn / userMessagesOfSession 的畸形内容块；
 *  8) createAutoRecorder：record.execute 同步抛错 / 异步拒绝（不崩、audit failed）；
 *  9) createAutoRecorder：findSessionFile 找不到会话（不记、缓冲清空）；
 * 10) 同一会话 250 个工具（>200 截断，保留最后 200）；
 * 11) 多会话交错 onToolResult/onTurnStopping（不串、同 key 幂等）；
 * 12) <dataDir>/tag-registry.json 损坏（坏 JSON / 数组 / 空文件）时 autoTagsOf 与 engram_record 都不崩；
 * 13) tools.js 类型兜底：manifest.types 含 null / 非字符串名 / 字符串元素时不崩、不误判；
 * 14) 标签全被拒（只有实例名）时不硬套对象面；
 * 15) routing='shadow' 时自动记录的分类行为（与默认一致，off 例外）；
 * 16) 真实经验库 C:\Users\yh\WorkDeepSeek\.exp 全程只读（manifest.json sha256 前后一致）。
 *
 * 真实库只读：所有写入只落在 os.tmpdir() 的临时数据目录，绝不设 dataDir 指向真实库。
 *
 * Run: node --test kernel/tests/iter-0240-r4-robustness.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import { autoTagsOf, buildAutoRecord, createAutoRecorder, intentOfTurn, isNoiseUserText } from '../auto-record.js'
import { createTools } from '../engine.js'
import { ensureDefaultTypes, readManifest, readStore } from '../store.js'
import { userMessagesAfterTurn, userMessagesOfSession } from '../session.js'
import { facetOf, resetTagOverridesForTests } from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与全局状态 */

/** 真实经验库（只读）：任务派单指定的绝对路径。 */
const REAL_EXP_DIR = String.raw`C:\Users\yh\WorkDeepSeek\.exp`
const REAL_EXP_MANIFEST = path.join(REAL_EXP_DIR, 'manifest.json')
/** 一个代理对字符（U+20BB7，𠮷）。 */
const CP = String.fromCodePoint(0x20BB7)
/** 本进程创建的临时目录（收尾统一清理，并用于证明没碰真实库）。 */
const createdDirs = []

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** 真实库指纹在测试开始前拍一次（只读）。 */
const realManifestHashBefore = fs.existsSync(REAL_EXP_MANIFEST) ? sha256File(REAL_EXP_MANIFEST) : ''

/* ---------------------------------------------------------------- 小工具 */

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

function writeSession(root, sessionId, events) {
  const dir = path.join(root, 'ws', `session-${sessionId}`)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
}

/** 按真实 DSH v4 形状造会话事件：session 首事件 + 每回合 turn/start → (噪声) → user → assistant。 */
function sessionEvents(cwd, turns) {
  const events = [{ type: 'session', version: 4, id: 'fixture', cwd }]
  for (const spec of turns) {
    events.push({ type: 'turn/start', data: { turn: spec.turn } })
    if (spec.noise) events.push(userEvent(spec.noise))
    events.push(userEvent(spec.user))
    events.push({ type: 'assistant/message', data: { turn: spec.turn } })
  }
  return events
}

function userEvent(text) {
  return { type: 'user/message', data: { content: [{ type: 'text', text }] } }
}

function recordOf(dataDir, config = {}) {
  const tools = createTools({ dataDir, ...config }, (definition) => definition)
  const record = tools.find((tool) => tool.name === 'engram_record')
  assert.ok(record, 'engram_record 未注册')
  return record
}

function feedTools(recorder, sessionId, calls) {
  for (const call of calls) {
    recorder.onToolResult(
      { agent: { id: sessionId }, name: call.name, arguments: call.args || {} },
      { isError: call.isError === true },
    )
  }
}

const isHighSurrogate = (unit) => unit >= 0xD800 && unit <= 0xDBFF
const isLowSurrogate = (unit) => unit >= 0xDC00 && unit <= 0xDFFF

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

function unitHex(text, index) {
  return `U+${String(text.charCodeAt(index).toString(16).toUpperCase()).padStart(4, '0')}`
}

/** 造一条空的默认库（写 manifest / 类型），写入只发生在临时目录。 */
function freshLibrary() {
  const dataDir = tempDir('engram-iter240-r4-lib-')
  ensureDefaultTypes(dataDir)
  return dataDir
}

after(() => {
  for (const dir of createdDirs) cleanup(dir)
})

/* ---------------------------------------------------------------- 1) buildAutoRecord 坏 tools */

test('1) buildAutoRecord 坏 tools 输入：不抛错；该记的照记、不该记的返回 null', () => {
  const base = { sessionId: 'sess-bad-tools', turn: 1, cwd: String.raw`C:\ws`, intent: '把讲义里的目录整理一下' }
  const deepArgs = { deep: {} }
  let cursor = deepArgs.deep
  for (let index = 0; index < 500; index += 1) {
    cursor.next = {}
    cursor = cursor.next
  }
  cursor.path = 'C:\\ws\\a.js'

  const malformed = [
    { label: 'tools=字符串', tools: 'write', expect: null },
    { label: 'tools=数字', tools: 42, expect: null },
    { label: 'tools=普通对象', tools: { name: 'write' }, expect: null },
    { label: 'tools=null', tools: null, expect: null },
    { label: 'tools=undefined', tools: undefined, expect: null },
    { label: 'tools=空数组', tools: [], expect: null },
    { label: '只有非交付工具', tools: [{ name: 'read', args: { path: 'C:\\ws\\a.js' } }], expect: null },
    { label: '元素缺 name', tools: [{ args: { path: 'C:\\ws\\a.js' } }], expect: null },
    { label: '数组里全是垃圾元素', tools: [null, undefined, 7, 'write', {}, { args: {} }], expect: null },
    { label: '元素缺 name + 正常项', tools: [{ args: {} }, { name: 'write', args: { path: 'C:\\ws\\a.js' } }], expect: 'record' },
    { label: 'write 无 args', tools: [{ name: 'write' }], expect: 'record' },
    { label: 'args=字符串', tools: [{ name: 'write', args: 'C:\\ws\\a.js' }], expect: 'record' },
    { label: 'args=null 的 pwsh', tools: [{ name: 'pwsh', args: null }], expect: 'record' },
    { label: 'args 深层嵌套', tools: [{ name: 'write', args: deepArgs }], expect: 'record' },
    { label: 'command=数组', tools: [{ name: 'pwsh', args: { command: ['git commit', '-m', 'x'] } }], expect: 'record' },
    { label: 'command=对象', tools: [{ name: 'pwsh', args: { command: { cmd: 'git commit -m x' } } }], expect: 'record' },
    { label: 'files=字符串', tools: [{ name: 'present', args: { files: 'C:\\ws\\a.pptx' } }], expect: 'record' },
    { label: 'files 含 null/非字符串', tools: [{ name: 'present', args: { files: [null, { path: 42 }, { path: 'C:\\ws\\a.pptx' }] } }], expect: 'record' },
  ]

  const results = []
  for (const item of malformed) {
    let out
    assert.doesNotThrow(() => {
      out = buildAutoRecord({ ...base, tools: item.tools })
    }, `坏输入拖垮了 buildAutoRecord：${item.label}`)
    if (item.expect === null) {
      assert.equal(out, null, `${item.label}：不该生成记录，实际生成了`)
    } else {
      assert.ok(out !== null, `${item.label}：应生成自动记录，实际是 null`)
      assert.equal(typeof out.intent, 'string')
      assert.equal(typeof out.action, 'string')
      assert.equal(typeof out.note, 'string')
      assert.ok(Array.isArray(out.artifacts), 'artifacts 必须是数组')
      assert.equal(out.origin, 'auto')
      results.push({ label: item.label, action: out.action, artifacts: out.artifacts.length })
    }
  }

  // 手动已 engram_record 的回合不重复记。
  assert.equal(buildAutoRecord({
    ...base,
    tools: [{ name: 'write', args: { path: 'C:\\ws\\a.js' } }, { name: 'engram_record' }],
  }), null, '本回合手动 engram_record 过，不该再自动记')

  // 寒暄不构成任务意图（即使有交付动作）。
  assert.equal(buildAutoRecord({
    ...base,
    intent: '继续',
    tools: [{ name: 'write', args: { path: 'C:\\ws\\a.js' } }],
  }), null, '寒暄不该生成自动记录')

  // 具体字段的良性行为（不崩之外还要能读）。
  const messy = buildAutoRecord({
    ...base,
    tools: [{ args: {} }, { name: 'write', args: { path: 'C:\\ws\\a.js' } }],
  })
  assert.match(messy.action, /改 a\.js/u, '缺 name 的垃圾元素不能挤掉正常的交付工具')
  const commandArray = buildAutoRecord({
    ...base,
    tools: [{ name: 'pwsh', args: { command: ['git commit', '-m', 'x'] } }],
  })
  assert.match(commandArray.action, /^跑 /u, 'command 是数组时也要压成一句过程')
  const nested = buildAutoRecord({ ...base, tools: [{ name: 'write', args: deepArgs }] })
  assert.deepEqual(nested.artifacts, [], '深层嵌套 args 里没有可识别路径，不能瞎写产物')
  console.log('R4_TOOLS_OK ' + JSON.stringify(results))
})

/* ---------------------------------------------------------------- 2) 截断劈开代理对 */

test('2) 截断不得劈开代理对：intent / 命令预览 / note 都只能是完整码点', () => {
  const violations = []

  // a) intent 上限 500（UTF-16 码元）：「a」+ 300 个代理对字符 = 601 码元，第 500 刀落在代理对中间。
  const longIntent = `a${CP.repeat(300)}`
  assert.equal(longIntent.length, 601, '前提：构造的意图长度是 601 码元')
  const rec = buildAutoRecord({
    sessionId: 'sess-surrogate',
    turn: 1,
    cwd: String.raw`C:\ws`,
    intent: longIntent,
    tools: [{ name: 'write', args: { path: String.raw`C:\ws\a.js` } }],
  })
  assert.ok(rec !== null, '前提：这条坏意图应生成自动记录')
  for (const [field, text] of [['intent', rec.intent], ['action', rec.action], ['note', rec.note]]) {
    const indexes = loneSurrogateIndexes(text)
    if (indexes.length > 0) {
      violations.push(`buildAutoRecord.${field} 含孤立代理项：索引 ${indexes.slice(0, 3).join(',')}，`
        + `末字符 ${unitHex(text, text.length - 1)}（长度 ${text.length}）`)
    }
  }

  // b) 落库读回：写进临时库，再读回来检查是不是坏字符进了事实源。
  const dataDir = freshLibrary()
  const record = recordOf(dataDir, { sessionsRoot: tempDir('engram-iter240-r4-surrogate-sessions-') })
  const receipt = record.execute(rec)
  assert.ok(receipt && typeof receipt.id === 'string', '前提：带坏意图的记录应能写入')
  const stored = readStore(dataDir).experiences.find((row) => row.id === receipt.id)
  assert.ok(stored, '前提：写入后应能读回这条记录')
  const storedLone = loneSurrogateIndexes(stored.intent)
  if (storedLone.length > 0) {
    violations.push(`落库读回 intent 仍是孤立代理项：索引 ${storedLone.slice(0, 3).join(',')}，`
      + `末字符 ${unitHex(stored.intent, stored.intent.length - 1)}（长度 ${stored.intent.length}）`)
  }
  if (stored.intent !== rec.intent) {
    violations.push(`落库读回 intent 与入参不一致（入参 ${rec.intent.length} / 读回 ${stored.intent.length}）`)
  }

  // c) pwsh 命令预览按 40 码元截断：「a」+ 60 个代理对字符，第 40 刀落在代理对中间。
  const recCommand = buildAutoRecord({
    sessionId: 'sess-surrogate-2',
    turn: 1,
    cwd: String.raw`C:\ws`,
    intent: '跑一下这个命令',
    tools: [{ name: 'pwsh', args: { command: `a${CP.repeat(60)}` } }],
  })
  assert.ok(recCommand !== null, '前提：pwsh 交付回合应生成记录')
  if (loneSurrogateIndexes(recCommand.action).length > 0) {
    violations.push(`buildAutoRecord.action（命令预览 40 码元截断）含孤立代理项：`
      + `索引 ${loneSurrogateIndexes(recCommand.action).slice(0, 3).join(',')}`)
  }
  if (loneSurrogateIndexes(recCommand.note).length > 0) {
    violations.push('buildAutoRecord.note 里嵌入了被劈开的命令预览')
  }

  // d) note 上限 2000：把产物路径拉长，让第 2000 刀正落在代理对的高位上。
  const shortArtifact = String.raw`C:\ws\a.docx`
  const baseNote = buildAutoRecord({
    sessionId: 'sess-surrogate-3',
    turn: 1,
    cwd: String.raw`C:\ws`,
    intent: '整理一下那个目录',
    tools: [{ name: 'write', args: { path: shortArtifact } }],
  })
  const prefixLength = baseNote.note.length - shortArtifact.length
  const artifactPrefix = 'C:\\ws\\'
  const fillerLength = 1999 - prefixLength - artifactPrefix.length
  assert.ok(fillerLength > 0, '前提：note 拼接前缀比 2000 短')
  const longArtifact = `${artifactPrefix}${'p'.repeat(fillerLength)}${CP.repeat(10)}\\a.docx`
  const recNote = buildAutoRecord({
    sessionId: 'sess-surrogate-4',
    turn: 1,
    cwd: String.raw`C:\ws`,
    intent: '整理一下那个目录',
    tools: [{ name: 'write', args: { path: longArtifact } }],
  })
  // 修复后按码点退一格，所以长度是 2000 或 1999（刀口正好在代理对时退一格）。
  assert.ok(recNote.note.length <= 2000 && recNote.note.length >= 1999,
    `前提：note 应截到 ≤2000（实际 ${recNote.note.length}）`)
  if (loneSurrogateIndexes(recNote.note).length > 0) {
    violations.push(`buildAutoRecord.note（2000 码元截断）含孤立代理项：`
      + `索引 ${loneSurrogateIndexes(recNote.note).slice(0, 3).join(',')}，`
      + `末字符 ${unitHex(recNote.note, recNote.note.length - 1)}`)
  }

  console.log('R4_SURROGATE ' + JSON.stringify({
    intentLength: rec.intent.length,
    intentLastUnit: unitHex(rec.intent, rec.intent.length - 1),
    storedLastUnit: stored && stored.intent.length > 0 ? unitHex(stored.intent, stored.intent.length - 1) : '',
    commandActionLastUnit: unitHex(recCommand.action, recCommand.action.length - 1),
    noteLength: recNote.note.length,
    noteLastUnit: unitHex(recNote.note, recNote.note.length - 1),
    violations,
  }))

  assert.deepEqual(violations, [], `自动记录按 UTF-16 码元截断，劈开了代理对：\n${violations.join('\n')}`)
})

/* ---------------------------------------------------------------- 3) 坏意图：纯控制字符 */

test('3) 纯控制字符意图：写侧预过滤（不产记录、不留失败审计、不落脏数据）', async () => {
  const controlOnly = '\u0000\u0001\u0002\u0003'
  // R4 缺陷②修复（0.24.0）：isRecordableIntent 现在按「可见性」预过滤，buildAutoRecord 直接返回 null，
  // 不再把注定被 store 拒收的记录交出去、也不再每回合制造一条 'auto-record failed' 审计噪音。
  const built = buildAutoRecord({
    sessionId: 'sess-ctrl',
    turn: 1,
    cwd: String.raw`C:\ws`,
    intent: controlOnly,
    tools: [{ name: 'write', args: { path: String.raw`C:\ws\a.js` } }],
  })
  assert.equal(built, null, '纯控制字符意图不该产出待写入记录')

  const dataDir = freshLibrary()
  const sessionsRoot = tempDir('engram-iter240-r4-ctrl-sessions-')
  writeSession(sessionsRoot, 'sess-ctrl', sessionEvents(String.raw`C:\ws`, [{ turn: 1, user: controlOnly }]))
  const record = recordOf(dataDir, { sessionsRoot })
  const audits = []
  const recorder = createAutoRecorder({ config: { dataDir, sessionsRoot }, record, audit: (_config, line) => audits.push(String(line)) })
  feedTools(recorder, 'sess-ctrl', [{ name: 'write', args: { path: String.raw`C:\ws\a.js` } }])

  await assert.doesNotReject(recorder.onTurnStopping({ agent: { id: 'sess-ctrl' }, turn: 1 }),
    '纯控制字符意图把钩子打断了')
  const store = readStore(dataDir)
  assert.equal(store.experiences.length, 0, `纯控制字符意图落了脏数据：${store.experiences.map((row) => JSON.stringify(row.intent)).join(',')}`)
  assert.equal(audits.some((line) => line.includes('auto-record failed')), false,
    `不应再靠下游拒收兜底（一次失败审计 = 一个脏回合）：${JSON.stringify(audits)}`)
  console.log('R4_CTRL ' + JSON.stringify({
    buildReturnsRecord: built !== null,
    rows: store.experiences.length,
    audits,
  }))
})

/* ---------------------------------------------------------------- 4) autoTagsOf 坏输入与上限 */

test('4) autoTagsOf 坏 cwd/dataDir 不崩；12000 拼接上限生效；2MB 单行命令不灾难性回溯', () => {
  const tagsOf = (options) => {
    let tags
    assert.doesNotThrow(() => { tags = autoTagsOf(options) }, `autoTagsOf 被坏输入拖垮：${JSON.stringify(Object.keys(options))}`)
    return tags
  }

  // cwd 是数组 / 对象 / 数字 / null：非字符串一律忽略，标签照常从意图推。
  for (const cwd of [[], {}, 42, null, undefined, { toString() { return String.raw`C:\ws\插件` } }]) {
    assert.deepEqual(tagsOf({ intent: '给 PPT 补一页过渡页', cwd }), ['PPT'], `cwd=${JSON.stringify(cwd)} 时标签被污染`)
  }

  // dataDir 是数字 / 对象 / 空串：词表覆盖加载失败要静默退回内建词。
  for (const dataDir of [123, {}, [], '', null]) {
    const tags = tagsOf({ intent: '给 PPT 补一页过渡页', dataDir })
    assert.ok(tags.includes('PPT'), `dataDir=${JSON.stringify(dataDir)} 时内建词表失效：${JSON.stringify(tags)}`)
    assert.equal(facetOf('PPT'), 'object')
  }

  // 12000 码元拼接上限：上限内的词命中，上限外的词不命中（说明真的截了）。
  const atLimit = tagsOf({ intent: `${'a'.repeat(11000)}PPT`, cwd: '' })
  const beyondLimit = tagsOf({ intent: `${'a'.repeat(13000)}PPT`, cwd: '' })
  assert.deepEqual(atLimit, ['PPT'], '12000 以内的词应命中')
  assert.deepEqual(beyondLimit, [], `12000 之外的词仍被命中，说明拼接上限没生效：${JSON.stringify(beyondLimit)}`)

  // 2MB 单行命令：规则表不得灾难性回溯（>1s 记缺陷）。头尾各测一次。
  const big = 'x'.repeat(2 * 1024 * 1024)
  const headStarted = process.hrtime.bigint()
  const headTags = tagsOf({
    intent: '执行一下',
    cwd: String.raw`C:\ws`,
    tools: [{ name: 'pwsh', args: { command: `${'git commit -m "x"'}${big}` } }],
  })
  const headMs = Number(process.hrtime.bigint() - headStarted) / 1e6
  const tailStarted = process.hrtime.bigint()
  const tailTags = tagsOf({
    intent: '执行一下',
    cwd: String.raw`C:\ws`,
    tools: [{ name: 'pwsh', args: { command: `${big} git commit -m "x"` } }],
  })
  const tailMs = Number(process.hrtime.bigint() - tailStarted) / 1e6

  assert.ok(headMs < 1000, `2MB 单行命令（命中在头部）耗时 ${headMs.toFixed(1)}ms，超过 1s`)
  assert.ok(tailMs < 1000, `2MB 单行命令（命中在尾部）耗时 ${tailMs.toFixed(1)}ms，超过 1s`)
  assert.ok(headTags.includes('提交'), `命令头部的 git commit 没被认出来：${JSON.stringify(headTags)}`)
  assert.ok(!tailTags.includes('提交'), '单条命令只取前 2000 码元参与词面匹配，尾部命令不应命中')
  console.log('R4_TAGS ' + JSON.stringify({
    atLimit,
    beyondLimit,
    headMs: Number(headMs.toFixed(2)),
    tailMs: Number(tailMs.toFixed(2)),
    headTags,
    tailTags,
  }))
})

/* ---------------------------------------------------------------- 5) isNoiseUserText 非字符串 */

test('5) isNoiseUserText 非字符串类型：不抛错，且语义稳定', () => {
  const cases = [
    { value: undefined, expect: true },
    { value: null, expect: true },
    { value: 0, expect: false },
    { value: 1, expect: false },
    { value: false, expect: false },
    { value: true, expect: false },
    { value: {}, expect: false },
    { value: [], expect: true },
    { value: new String('hi'), expect: false },
    { value: Symbol('x'), expect: false },
    { value: 10n, expect: false },
    { value: { toString() { return '   ' } }, expect: true },
    { value: { toString() { return '<system-reminder> 宿主注入' } }, expect: true },
  ]
  const got = []
  for (const item of cases) {
    let value
    assert.doesNotThrow(() => { value = isNoiseUserText(item.value) }, `isNoiseUserText 在 ${String(item.value)} 上抛错`)
    assert.equal(typeof value, 'boolean', `返回值不是布尔：${String(item.value)} → ${String(value)}`)
    got.push({ input: String(item.value), value, expect: item.expect })
    assert.equal(value, item.expect, `isNoiseUserText(${String(item.value)}) 期望 ${item.expect}，实际 ${value}`)
  }
  assert.equal(isNoiseUserText(''), true)
  assert.equal(isNoiseUserText('好的'), false)
  assert.equal(isNoiseUserText('background job pwsh-1 finished'), true)
  assert.equal(isNoiseUserText('Time sampled while preparing turn 1'), true)
  console.log('R4_NOISE ' + JSON.stringify(got))
})

/* ---------------------------------------------------------------- 6) intentOfTurn 坏 events/turn */

test("6) intentOfTurn 坏 events 与 '2'/NaN/Infinity/负数 turn：不崩、不串意图", () => {
  const cwd = String.raw`C:\ws`
  const events = [
    { type: 'session', cwd },
    { type: 'turn/start', data: { turn: 1 } },
    userEvent('第一回合的要求：整理讲义目录'),
    { type: 'assistant/message', data: { turn: 1 } },
    { type: 'turn/start', data: { turn: 2 } },
    userEvent('<system-reminder> 宿主注入的第一条'),
    userEvent('第二回合的要求：把 PPT 补一页'),
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(events, 1), '第一回合的要求：整理讲义目录')
  assert.equal(intentOfTurn(events, 2), '第二回合的要求：把 PPT 补一页')
  assert.equal(intentOfTurn(events, '2'), '第二回合的要求：把 PPT 补一页', "turn='2' 应按 2 处理")
  assert.equal(intentOfTurn(events, 2.0), '第二回合的要求：把 PPT 补一页')
  // 找不到锚点时退回「会话最后一条真实用户消息」。
  assert.equal(intentOfTurn(events, 5), '第二回合的要求：把 PPT 补一页')
  // 首回合语义：<=1 从头扫，跳过噪声。
  assert.equal(intentOfTurn(events, 0), '第一回合的要求：整理讲义目录')
  assert.equal(intentOfTurn(events, -3), '第一回合的要求：整理讲义目录')

  for (const turn of [NaN, Infinity, -Infinity, '2abc', undefined, {}]) {
    let value
    assert.doesNotThrow(() => { value = intentOfTurn(events, turn) }, `turn=${String(turn)} 拖垮了 intentOfTurn`)
    assert.equal(value, '', `turn=${String(turn)} 应返回空意图，实际 ${JSON.stringify(value)}`)
  }
  // null 被 Number(null) 强制成 0，走「首回合」分支；不崩、也不串成别的回合的意图。
  assert.equal(intentOfTurn(events, null), '第一回合的要求：整理讲义目录',
    'turn=null 会按 0 处理（首回合语义），至少不能串成后续回合的意图')
  for (const bad of [null, 'not-an-array', 42, {}, undefined]) {
    assert.equal(intentOfTurn(bad, 1), '', `events=${String(bad)} 应返回空意图`)
  }

  // 畸形事件元素 / 内容块：一律跳过，不抛错。
  const malformed = [
    null,
    42,
    'x',
    {},
    { type: 'user/message', data: null },
    { type: 'user/message', data: { content: 'string-content' } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 42 }] } },
    { type: 'user/message', data: { content: [null, { type: 'text' }, { text: 'x' }] } },
    { type: 'user/message' },
    { type: 'assistant/message', data: { turn: 1 } },
  ]
  assert.equal(intentOfTurn(malformed, 1), '', '畸形事件里不该抽出意图')
  assert.equal(intentOfTurn([...malformed, null, undefined], 1), '')

  // 只有宿主注入的候选：返回空，不能把上一轮的话搬过来。
  const onlyNoise = [
    { type: 'session', cwd },
    userEvent('[MNEMON] 宿主注入'),
    { type: 'assistant/message', data: { turn: 1 } },
    userEvent('MNEMON RUNTIME MEMORY SNAPSHOT'),
  ]
  assert.equal(intentOfTurn(onlyNoise, 2), '', '全是噪声候选时应返回空意图')
})

/* ---------------------------------------------------------------- 7) userMessages* 畸形内容 */

test('7) userMessagesAfterTurn / userMessagesOfSession 畸形内容块：跳过坏块、严格锚点', () => {
  const events = [
    userEvent('第一条'),
    { type: 'user/message', data: { message: { content: [{ type: 'text', text: '旧夹具形状' }] } } },
    { type: 'assistant/message', data: { turn: 1 } },
    userEvent('第二条'),
    null,
    42,
    'oops',
    { type: 'user/message', data: null },
    { type: 'user/message', data: { content: 'not-array' } },
    { type: 'user/message', data: { content: [{ type: 'text', text: 42 }, { type: 'text', text: '' }] } },
    { type: 'user/message', data: { content: [{ type: 'image', url: 'x' }] } },
  ]

  assert.deepEqual(userMessagesAfterTurn(events, 1), ['第二条'])
  assert.deepEqual(userMessagesAfterTurn(events, '1'), ['第二条'])
  assert.deepEqual(userMessagesAfterTurn(events, -1), ['第一条', '旧夹具形状', '第二条'],
    'turn=-1 表示从头扫，但要跳过所有畸形块')
  assert.deepEqual(userMessagesOfSession(events), ['第一条', '旧夹具形状', '第二条'])

  for (const turn of [NaN, Infinity, -Infinity, '1abc', undefined, null, {}]) {
    let value
    assert.doesNotThrow(() => { value = userMessagesAfterTurn(events, turn) }, `turn=${String(turn)} 拖垮了 userMessagesAfterTurn`)
    assert.deepEqual(value, [], `turn=${String(turn)} 应返回空数组`)
  }
  for (const bad of [null, 'not-an-array', 42, {}, undefined]) {
    assert.deepEqual(userMessagesAfterTurn(bad, 1), [], `events=${String(bad)} 应返回空数组`)
    let values
    assert.doesNotThrow(() => { values = userMessagesOfSession(bad) }, `events=${String(bad)} 拖垮了 userMessagesOfSession`)
    assert.deepEqual(values, [], `events=${String(bad)} 应返回空数组`)
  }
  // 没有锚点且 turn>=0：不能从头扫（否则会把会话最早的旧意图当成本回合输入）。
  assert.deepEqual(userMessagesAfterTurn(events, 9), [], '没有锚点时必须返回空数组')
  assert.deepEqual(userMessagesAfterTurn([], 1), [])
})

/* ---------------------------------------------------------------- 8) record.execute 抛错 */

test('8) createAutoRecorder：record.execute 同步抛错 / 异步拒绝都不崩，审计留 failed', async () => {
  const sessionsRoot = tempDir('engram-iter240-r4-boom-sessions-')
  const dataDir = tempDir('engram-iter240-r4-boom-exp-')
  writeSession(sessionsRoot, 'sess-boom', sessionEvents(String.raw`C:\ws`, [{ turn: 1, user: '把讲义目录整理一下' }]))
  const writeCall = [{ name: 'write', args: { path: String.raw`C:\ws\a.js` } }]

  const syncAudits = []
  const syncRecorder = createAutoRecorder({
    config: { dataDir, sessionsRoot },
    record: { execute() { throw new Error('boom-sync') } },
    audit: (_config, line) => syncAudits.push(String(line)),
  })
  feedTools(syncRecorder, 'sess-boom', writeCall)
  await assert.doesNotReject(syncRecorder.onTurnStopping({ agent: { id: 'sess-boom' }, turn: 1 }),
    '同步抛错从 onTurnStopping 冒了出来')
  assert.ok(syncAudits.some((line) => line.includes('auto-record failed') && line.includes('boom-sync')),
    `同步失败没进审计：${JSON.stringify(syncAudits)}`)
  assert.ok(!syncAudits.some((line) => line.startsWith('auto-record: turn')),
    '失败的回合不该留成功审计行')

  const asyncAudits = []
  const asyncRecorder = createAutoRecorder({
    config: { dataDir, sessionsRoot },
    record: { execute() { return Promise.reject(new Error('boom-async')) } },
    audit: (_config, line) => asyncAudits.push(String(line)),
  })
  feedTools(asyncRecorder, 'sess-boom', writeCall)
  await assert.doesNotReject(asyncRecorder.onTurnStopping({ agent: { id: 'sess-boom' }, turn: 1 }),
    '异步拒绝从 onTurnStopping 冒了出来')
  assert.ok(asyncAudits.some((line) => line.includes('auto-record failed') && line.includes('boom-async')),
    `异步失败没进审计：${JSON.stringify(asyncAudits)}`)
  // 什么都不写到盘上（record 是桩，但钩子自己也不该写库）。
  assert.equal(readStore(dataDir).experiences.length, 0)
  console.log('R4_BOOM ' + JSON.stringify({ syncAudits, asyncAudits }))
})

/* ---------------------------------------------------------------- 9) 找不到会话 */

test('9) createAutoRecorder：findSessionFile 找不到会话则不记，且不残留旧缓冲', async () => {
  const sessionsRoot = tempDir('engram-iter240-r4-nosession-sessions-')
  const dataDir = tempDir('engram-iter240-r4-nosession-exp-')
  const calls = []
  const audits = []
  const recorder = createAutoRecorder({
    config: { dataDir, sessionsRoot },
    record: { execute(args) { calls.push(args); return { action: 'added' } } },
    audit: (_config, line) => audits.push(String(line)),
  })

  feedTools(recorder, 'sess-missing', [{ name: 'write', args: { path: String.raw`C:\ws\a.js` } }])
  await assert.doesNotReject(recorder.onTurnStopping({ agent: { id: 'sess-missing' }, turn: 1 }))
  assert.equal(calls.length, 0, '找不到会话文件时不该记录')
  assert.deepEqual(audits, [], `找不到会话不该留审计：${JSON.stringify(audits)}`)

  // 补上会话文件后（模拟宿主延迟刷盘），下一回合只能带新工具，不能把上一次的缓冲再写一遍。
  writeSession(sessionsRoot, 'sess-missing', sessionEvents(String.raw`C:\ws`, [
    { turn: 1, user: '第一回合：整理讲义目录' },
    { turn: 2, user: '第二回合：把 PPT 补一页' },
  ]))
  feedTools(recorder, 'sess-missing', [{ name: 'edit', args: { path: String.raw`C:\ws\b.js` } }])
  await assert.doesNotReject(recorder.onTurnStopping({ agent: { id: 'sess-missing' }, turn: 2 }))
  assert.equal(calls.length, 1, `补上会话后应只记 1 条，实际 ${calls.length}`)
  assert.equal(calls[0].intent, '第二回合：把 PPT 补一页')
  assert.match(calls[0].note, /^\[auto\] 1 次交付动作/u, '旧缓冲被带进了新回合')
})

/* ---------------------------------------------------------------- 10) 200+ 工具 */

test('10) 同一会话 250 次工具调用：缓冲截到 200、只保留最后 200 个（不撑爆）', async () => {
  const sessionsRoot = tempDir('engram-iter240-r4-many-sessions-')
  const dataDir = tempDir('engram-iter240-r4-many-exp-')
  writeSession(sessionsRoot, 'sess-many', sessionEvents(String.raw`C:\ws`, [
    { turn: 1, user: '批量改文件，跑一轮测试后提交' },
  ]))
  const calls = []
  const recorder = createAutoRecorder({
    config: { dataDir, sessionsRoot },
    record: { execute(args) { calls.push(args); return { action: 'added' } } },
    audit: () => {},
  })
  const tools = Array.from({ length: 250 }, (_value, index) => ({
    name: 'write',
    args: { path: `C:\\ws\\f${index}.js` },
  }))
  feedTools(recorder, 'sess-many', tools)
  await recorder.onTurnStopping({ agent: { id: 'sess-many' }, turn: 1 })

  assert.equal(calls.length, 1, '一个回合只该记一条')
  assert.match(calls[0].note, /^\[auto\] 200 次交付动作/u, `缓冲没截到 200：${calls[0].note.slice(0, 60)}`)
  assert.equal(calls[0].artifacts.length, 5, '产物仍有 5 个上限')
  assert.equal(calls[0].artifacts[0], 'C:\\ws\\f50.js', '截断必须丢最旧的，保留最后 200 个')
  assert.ok(calls[0].action.length <= 2000, `action 过长：${calls[0].action.length}`)
  console.log('R4_MANY ' + JSON.stringify({
    noteHead: calls[0].note.slice(0, 40),
    firstArtifact: calls[0].artifacts[0],
    artifactCount: calls[0].artifacts.length,
    actionLength: calls[0].action.length,
  }))
})

/* ---------------------------------------------------------------- 11) 多会话并发 */

test('11) 多会话交错 onToolResult / onTurnStopping：缓冲不串、同一回合幂等', async () => {
  const sessionsRoot = tempDir('engram-iter240-r4-multi-sessions-')
  const dataDir = tempDir('engram-iter240-r4-multi-exp-')
  writeSession(sessionsRoot, 'sess-a', sessionEvents(String.raw`C:\ws\A`, [
    { turn: 1, user: '把 A 项目的讲义整理一下' },
  ]))
  writeSession(sessionsRoot, 'sess-b', sessionEvents(String.raw`C:\ws\B`, [
    { turn: 1, user: '把 B 项目的 PPT 补一页' },
  ]))
  const calls = []
  const recorder = createAutoRecorder({
    config: { dataDir, sessionsRoot },
    record: { execute(args) { calls.push(args); return { action: 'added' } } },
    audit: () => {},
  })

  recorder.onToolResult({ agent: { id: 'sess-a' }, name: 'write', arguments: { path: 'C:\\ws\\A\\a.js' } }, { isError: false })
  recorder.onToolResult({ agent: { id: 'sess-b' }, name: 'write', arguments: { path: 'C:\\ws\\B\\b.pptx' } }, { isError: false })
  recorder.onToolResult({ agent: { id: 'sess-a' }, name: 'edit', arguments: { path: 'C:\\ws\\A\\a2.js' } }, { isError: false })
  recorder.onToolResult({ agent: { id: 'sess-b' }, name: 'present', arguments: { files: [{ path: 'C:\\ws\\B\\b.pptx' }] } }, { isError: false })

  await Promise.all([
    recorder.onTurnStopping({ agent: { id: 'sess-a' }, turn: 1 }),
    recorder.onTurnStopping({ agent: { id: 'sess-b' }, turn: 1 }),
  ])
  assert.equal(calls.length, 2, `两个会话应各记一条，实际 ${calls.length}`)
  const bySession = new Map(calls.map((args) => [args.sessionId, args]))
  assert.ok(bySession.has('sess-a') && bySession.has('sess-b'))
  assert.equal(bySession.get('sess-a').intent, '把 A 项目的讲义整理一下')
  assert.equal(bySession.get('sess-b').intent, '把 B 项目的 PPT 补一页')
  assert.match(bySession.get('sess-a').action, /a\.js/u)
  assert.ok(!bySession.get('sess-a').action.includes('b.pptx'), 'A 会话混进了 B 的工具')
  assert.match(bySession.get('sess-b').action, /b\.pptx/u)
  assert.ok(!bySession.get('sess-b').action.includes('a.js'), 'B 会话混进了 A 的工具')

  // 同一回合重复触发：handled 记着，不重复记。
  await recorder.onTurnStopping({ agent: { id: 'sess-a' }, turn: 1 })
  assert.equal(calls.length, 2, '同一回合重复触发应幂等')
  console.log('R4_MULTI ' + JSON.stringify(calls.map((args) => ({ sessionId: args.sessionId, intent: args.intent, action: args.action }))))
})

/* ---------------------------------------------------------------- 12) 词表覆盖文件损坏 */

test('12) <dataDir>/tag-registry.json 损坏（坏 JSON / 数组 / 空文件）：autoTagsOf 与 engram_record 都不崩', () => {
  const cases = [
    { label: '坏 JSON', content: '{ this is not json' },
    { label: '顶层是数组', content: JSON.stringify([{ name: 'PPT', facet: 'object' }]) },
    { label: '空文件', content: '' },
  ]
  const results = []
  try {
    for (const item of cases) {
      const dataDir = tempDir('engram-iter240-r4-tagfile-')
      fs.writeFileSync(path.join(dataDir, 'tag-registry.json'), item.content, 'utf8')
      resetTagOverridesForTests()

      let tags
      assert.doesNotThrow(() => { tags = autoTagsOf({ intent: '给 PPT 补一页过渡页', dataDir }) },
        `${item.label}：autoTagsOf 崩了`)
      assert.ok(tags.includes('PPT'), `${item.label}：没退回内建词表，标签是 ${JSON.stringify(tags)}`)
      assert.equal(facetOf('PPT'), 'object', `${item.label}：内建词的面丢了`)
      assert.equal(facetOf('编写'), 'action')

      ensureDefaultTypes(dataDir)
      const record = recordOf(dataDir, { sessionsRoot: tempDir('engram-iter240-r4-tagfile-sessions-') })
      let receipt
      assert.doesNotThrow(() => {
        receipt = record.execute({
          intent: '给 PPT 补一页过渡页',
          action: '改 a.pptx',
          context: ['PPT', '编写'],
          origin: 'auto',
        })
      }, `${item.label}：engram_record 崩了`)
      assert.ok(receipt && typeof receipt.id === 'string', `${item.label}：记录没落库`)
      const row = readStore(dataDir).experiences.find((entry) => entry.id === receipt.id)
      assert.ok(row, `${item.label}：写入后读不回来`)
      assert.deepEqual(row.context, ['PPT', '编写'], `${item.label}：标签没落库`)
      results.push({ label: item.label, tags, typeName: receipt.typeName })
    }
  } finally {
    resetTagOverridesForTests()
  }
  console.log('R4_TAGFILE ' + JSON.stringify(results))
})

/* ---------------------------------------------------------------- 13) types 坏数据 */

test('13) tools.js 类型兜底：manifest.types 含 null / 字符串元素 / 非字符串名时不崩、不误判', () => {
  const variants = [
    {
      label: 'null 元素',
      mutate: (types) => [null, ...types],
    },
    {
      label: '字符串与数字元素',
      mutate: (types) => [...types, 'oops', 42],
    },
    {
      label: '名字是数字',
      mutate: (types) => [{ id: 'ty_bad_num', name: 12345, description: '' }, ...types],
    },
    {
      label: '名字是 null',
      mutate: (types) => [...types, { id: 'ty_bad_null', name: null }],
    },
    {
      label: '缺 id 的类型',
      mutate: (types) => [...types, { name: '办公' }],
    },
  ]
  const results = []
  for (const variant of variants) {
    const dataDir = freshLibrary()
    const manifest = readManifest(dataDir)
    assert.ok(manifest !== null, '前提：默认库有 manifest')
    manifest.types = variant.mutate(manifest.types.map((type) => ({ ...type })))
    fs.writeFileSync(path.join(dataDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')
    const record = recordOf(dataDir, { autoRouteMinScore: 1, sessionsRoot: tempDir('engram-iter240-r4-types-sessions-') })

    let receipt
    assert.doesNotThrow(() => {
      receipt = record.execute({
        intent: '把讲义排一版',
        action: '改 a.docx',
        context: ['Word', '编写'],
        origin: 'auto',
      })
    }, `${variant.label}：engram_record 崩了`)
    assert.ok(receipt && typeof receipt.id === 'string', `${variant.label}：没有落库`)
    assert.equal(receipt.typeName, '办公', `${variant.label}：对象标签「Word」应按兜底落到「办公」，实际「${receipt.typeName}」`)

    const store = readStore(dataDir)
    assert.ok(store.types.every((type) => type && typeof type === 'object' && typeof type.id === 'string'),
      `${variant.label}：读回来的 types 仍有坏元素`)
    const row = store.experiences.find((entry) => entry.id === receipt.id)
    assert.ok(row, `${variant.label}：写入后读不回来`)
    assert.equal(row.typeName, '办公')
    results.push({ label: variant.label, typeName: receipt.typeName, types: store.types.length })
  }
  console.log('R4_TYPES ' + JSON.stringify(results))
})

/* ---------------------------------------------------------------- 14) 标签全被拒 */

test('14) 标签全是项目实例名（全被拒）：不硬套对象面、不写脏标签、记录仍可落库', () => {
  const dataDir = freshLibrary()
  const record = recordOf(dataDir, { autoRouteMinScore: 1, sessionsRoot: tempDir('engram-iter240-r4-reject-sessions-') })
  const instanceTags = ['yxjd-explib', 'engram-ui', 'dsh-engram-console']
  const receipt = record.execute({
    intent: '把讲义排一版',
    action: '改 a.docx',
    context: instanceTags,
    origin: 'auto',
  })
  assert.ok(receipt && typeof receipt.id === 'string', '标签全被拒不该连带整条记录被拒')
  assert.equal(receipt.typeName, '未分类', `没有可用对象标签时不能硬套类型，实际「${receipt.typeName}」`)
  assert.ok(String(receipt.tagWarning || '').includes('已忽略'), `拒绝原因应体现在回执里：${String(receipt.tagWarning || '')}`)
  const row = readStore(dataDir).experiences.find((entry) => entry.id === receipt.id)
  assert.ok(row, '写入后读不回来')
  for (const tag of instanceTags) {
    assert.ok(!(Array.isArray(row.context) ? row.context : []).includes(tag), `项目实例名「${tag}」被写成了标签`)
  }
  // 对照：有对象标签时照常兜底（说明上面的「未分类」不是顺带失效）。
  const positive = record.execute({
    intent: '再排一版讲义',
    action: '改 b.docx',
    context: ['Word', '编写'],
    origin: 'auto',
  })
  assert.equal(positive.typeName, '办公')
  console.log('R4_REJECT ' + JSON.stringify({ rejected: receipt.typeName, warning: String(receipt.tagWarning || '').slice(0, 80), positive: positive.typeName }))
})

/* ---------------------------------------------------------------- 15) routing=shadow */

test("15) routing='shadow'：自动记录仍按簇路由归族（与默认一致），'off' 才关闭兜底", () => {
  const probe = (config) => {
    const dataDir = freshLibrary()
    const record = recordOf(dataDir, { ...config, sessionsRoot: tempDir('engram-iter240-r4-routing-sessions-') })
    // 先用手动记录建立一个可路由的簇。
    const first = record.execute({ intent: '整理一下目录内容', action: '改了一些文件', outcome: 'success', typeName: '开发' })
    const second = record.execute({
      intent: '整理一下目录内容',
      action: '又改了一些文件',
      outcome: 'unknown',
      origin: 'auto',
      context: ['DSH插件', '提交'],
    })
    return { first: first.typeName, second: second.typeName, routed: second.routedCluster }
  }
  const plain = probe({})
  const shadow = probe({ routing: 'shadow' })
  const off = probe({ routing: 'off' })

  assert.equal(plain.second, '开发', `默认配置下自动记录应按簇归到「开发」，实际「${plain.second}」`)
  assert.equal(shadow.second, plain.second, `routing=shadow 时自动记录分类应与默认一致：${shadow.second} vs ${plain.second}`)
  assert.equal(shadow.first, '开发', 'shadow 不影响手动显式分类')
  assert.equal(off.second, '未分类', `routing=off 时自动记录不该兜底，实际「${off.second}」`)
  console.log('R4_ROUTING ' + JSON.stringify({ plain, shadow, off }))
})

/* ---------------------------------------------------------------- 16) 不写真实库 */

test('16) 真实经验库全程只读：manifest.json 的 sha256 前后一致', () => {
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
