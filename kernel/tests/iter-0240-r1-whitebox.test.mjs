/**
 * 0.24.0「自动记录自带分类与标签」第 1 轮 · 白盒测试
 *
 * 权威口径：docs/计划书/计划书-标签分类与召回治理-2026-11-14.md §27（A1/A2/A3）。
 * 本轮只测分支与边界，不重复既有用例（auto-record*.test.mjs / classify-0213.test.mjs）：
 *  - 既有：对象+动作正例、认不出不硬凑、buildAutoRecord 带 context、system-reminder 跳过；
 *  - 本轮：词面优先级 / 兜底唯一性 / 动作上限 / 未登记词 / 6 个截断 / 空输入；
 *          noise 前缀边界、非法 turn、缺锚点回落（白盒缺陷点）；
 *          buildAutoRecord 的 context 缺省语义与脏输入；tools.js 快慢两条类型兜底路径、
 *          routing=off / 手动记录 / 跨类型改写口径、实例名被拒仍落库。
 *
 * Run: node --test kernel/tests/iter-0240-r1-whitebox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  autoTagsOf,
  buildAutoRecord,
  createAutoRecorder,
  intentOfTurn,
  isNoiseUserText,
  isRecordableIntent,
} from '../auto-record.js'
import { createTools } from '../engine.js'
import { ensureDefaultTypes, readManifest, readStore } from '../store.js'
import { firstUserMessageAfterTurn, userMessagesAfterTurn } from '../session.js'
import { facetOf, resetTagOverridesForTests, saveTagOverride } from '../tag-registry.js'

/* ---------------------------------------------------------------- 夹具 */

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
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

function recordOf(dataDir, config = {}) {
  const tools = createTools({ dataDir, ...config }, (definition) => definition)
  const record = tools.find((tool) => tool.name === 'engram_record')
  assert.ok(record, 'engram_record 未注册')
  return record
}

function userEvent(text) {
  return { type: 'user/message', data: { content: [{ type: 'text', text }] } }
}

/* ---------------------------------------------------------------- a) autoTagsOf */

test('autoTagsOf：词面命中优先于规则兜底；对象兜底只取最具体的一个', () => {
  // 词面已命中 PPT：即使产物在插件目录、带 .js，也不该再叠 DSH插件 / 代码。
  const wordHit = autoTagsOf({
    intent: '给 PPT 补一页过渡页',
    artifacts: [String.raw`C:\ws\插件\a.js`],
    cwd: String.raw`C:\ws`,
  })
  assert.deepEqual(wordHit, ['PPT'], '词面命中后不再走对象兜底')

  // 词面完全没命中：兜底按 OBJECT_RULES 顺序只认第一个（DSH插件 压过 代码）。
  const ruleOne = autoTagsOf({
    intent: '整理一下那个目录',
    artifacts: [String.raw`C:\ws\插件\a.js`],
    cwd: String.raw`C:\ws`,
  })
  assert.deepEqual(ruleOne, ['DSH插件'], '兜底只取最具体的一个，不能同时给 DSH插件 + 代码')

  // 只有扩展名信号时才退到「代码」。
  const codeOnly = autoTagsOf({
    intent: '整理一下那个目录',
    artifacts: [String.raw`C:\ws\a.py`],
    cwd: String.raw`C:\ws`,
  })
  assert.deepEqual(codeOnly, ['代码'])

  // 词面路径可以认两个不同对象（两个文档类型都要能检索到）。
  const twoDocs = autoTagsOf({
    intent: '整理一下那个目录',
    artifacts: [String.raw`C:\ws\x.docx`, String.raw`C:\ws\y.xlsx`],
    cwd: String.raw`C:\ws`,
  })
  assert.deepEqual(twoDocs, ['Word', 'Excel'])
})

test('autoTagsOf：动作最多 2 个——词面优先，规则补齐，第三个规则命中被截掉', () => {
  // 三条动作规则都命中（npm test / plugin_manager / engram_type），只留前两个（分类被截）。
  const rulesOnly = autoTagsOf({
    intent: '收尾整理一下',
    cwd: String.raw`C:\ws`,
    tools: [{ name: 'pwsh', args: { command: 'npm test; plugin_manager install; engram_type action=list' } }],
  })
  assert.deepEqual(rulesOnly, ['校验', '注册'], '动作兜底最多两个，且按 ACTION_RULES 顺序')

  // 词面已经给了一个动作（推送），规则补齐第二个（校验）后就不再追加。
  const wordPlusRule = autoTagsOf({
    intent: '把结果推送上去',
    process: '跑 npm test',
    cwd: String.raw`C:\ws`,
  })
  assert.deepEqual(wordPlusRule, ['推送', '校验'])
  assert.equal(wordPlusRule.length, 2)
})

test('autoTagsOf：未登记自由词不进标签；用户登记后经 dataDir 生效，复位后失效', () => {
  const dir = tempDir('engram-iter240-tagreg-')
  const emptyDir = tempDir('engram-iter240-tagreg-empty-')
  try {
    // 词表外的自由词：不凭空造标签。
    assert.deepEqual(autoTagsOf({ intent: '用 Kubernetes 部署 Terraform 服务', cwd: String.raw`C:\ws` }), [])

    // 用户在数据目录登记后，dataDir 参数让 autoTagsOf 读到词表覆盖。
    saveTagOverride(dir, { name: 'Kubernetes', facet: 'object' })
    assert.deepEqual(
      autoTagsOf({ intent: '用 Kubernetes 部署服务', cwd: String.raw`C:\ws`, dataDir: dir }),
      ['Kubernetes'],
      '已登记词要能进标签',
    )

    // 复位回内建词表：换一个没有覆盖文件的数据目录后旧词不再命中。
    resetTagOverridesForTests()
    assert.equal(facetOf('Kubernetes'), null, '复位后索引应只剩内建词')
    assert.deepEqual(
      autoTagsOf({ intent: '用 Kubernetes 部署服务', cwd: String.raw`C:\ws`, dataDir: emptyDir }),
      [],
    )
  } finally {
    resetTagOverridesForTests()
    cleanup(dir, emptyDir)
  }
})

test('autoTagsOf：最多 6 个（对象→动作→主题）；空输入返回 []，dataDir 不存在不崩', () => {
  const six = autoTagsOf({
    intent: '用 PPT 给研学课做问答和社交环节，Word 稿也带上',
    tools: [{ name: 'pwsh', args: { command: 'npm test; git commit -m x' } }],
    cwd: String.raw`C:\ws`,
  })
  assert.deepEqual(six, ['PPT', 'Word', '提交', '校验', '问答', '社交'])
  assert.equal(six.length, 6, '上限就是 6：对象面 2 + 动作面 2 + 主题面 2')
  for (const tag of six) assert.notEqual(facetOf(tag), null, `标签必须是已登记词：${tag}`)

  assert.deepEqual(autoTagsOf(), [])
  assert.deepEqual(autoTagsOf({ intent: '', process: '   ', artifacts: [], cwd: '' }), [])

  const missingDataDir = path.join(os.tmpdir(), 'engram-iter240-no-such-dir')
  assert.deepEqual(
    autoTagsOf({ intent: '给研学课补一页', cwd: String.raw`C:\ws`, dataDir: missingDataDir }),
    ['课件', '研学课'],
    'dataDir 不存在时按内建词表算，不抛错',
  )
})

/* ---------------------------------------------------------------- b) 噪音与 intent */

test('isNoiseUserText：空白/空值判噪音；前导空白后仍认前缀；前缀出现在中间不算', () => {
  for (const value of [undefined, null, '', '   ', '\n\t \r\n']) {
    assert.equal(isNoiseUserText(value), true, `应判噪音：${JSON.stringify(value)}`)
  }
  // 宿主注入文本即使前面有换行/缩进，trim 后也要认出来。
  assert.equal(isNoiseUserText('\n\n  <system-reminder>\nThe following information describes your current session'), true)
  assert.equal(isNoiseUserText('[MNEMON] 查一下项目文档'), true)
  assert.equal(isNoiseUserText('MNEMON RUNTIME MEMORY SNAPSHOT\nEntry annotations default to importance'), true)
  assert.equal(isNoiseUserText('MNEMON VIEW TOOLS (available in this View): mnemon_recall, mnemon_status'), true)
  assert.equal(isNoiseUserText('background job pwsh-abc (pwsh: $x = 1) finished [status: completed]'), true)
  assert.equal(isNoiseUserText('Time sampled while preparing turn 1, step 1: 2026-11-18T00:50:11+08:00[Asia/Shanghai]'), true)

  // 前缀只在开头生效：中间提到这些词的正文是用户消息，不能吞掉。
  assert.equal(isNoiseUserText('请帮我看看 <system-reminder> 这个标签是谁写的'), false)
  assert.equal(isNoiseUserText('解释一下 background job 的机制'), false)
  assert.equal(isNoiseUserText('今天把 MNEMON VIEW TOOLS 关掉'), false)
})

test('intentOfTurn：非法 turn / 非法 events 不抛错返回空串；首回合无上一锚点仍取到本回合消息', () => {
  const events = [
    { type: 'session', cwd: String.raw`C:\ws` },
    userEvent('给插件补一条自动记录用例'),
    { type: 'assistant/message', data: { turn: 1 } },
  ]
  assert.equal(intentOfTurn(events, Number.NaN), '')
  assert.equal(intentOfTurn(events, undefined), '')
  assert.equal(intentOfTurn(undefined, 1), '')
  assert.equal(intentOfTurn(null, 1), '')
  assert.equal(intentOfTurn('not-an-array', 1), '')
  assert.equal(intentOfTurn(events, 1), '给插件补一条自动记录用例', 'turn=1 没有上一回合锚点，仍要取到本回合消息')
})

test('intentOfTurn：跳过 [MNEMON]/后台任务/时间戳，只取真实用户消息；本回合全噪音返回空串', () => {
  const events = [
    { type: 'session', cwd: String.raw`C:\ws` },
    userEvent('上一轮的真实消息'),
    { type: 'assistant/message', data: { turn: 1 } },
    userEvent('MNEMON VIEW TOOLS (available in this View): mnemon_recall'),
    userEvent('background job pwsh-abc finished [status: completed]'),
    userEvent('Time sampled while preparing turn 2, step 1'),
    userEvent('把自动记录的标签补上'),
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(events, 2), '把自动记录的标签补上')

  const onlyNoise = [
    { type: 'assistant/message', data: { turn: 1 } },
    userEvent('[MNEMON] Search Documents for substantial project records'),
    userEvent('background job pwsh-x (pwsh: $y = 2) finished [status: completed]'),
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(onlyNoise, 2), '', '只有宿主注入文本时不能硬凑意图')

  // 前缀出现在中间 → 仍是用户正文，要原样返回。
  const inlineNoise = [
    { type: 'assistant/message', data: { turn: 1 } },
    userEvent('这段正文里提到 <system-reminder>，但它是用户写的'),
    { type: 'assistant/message', data: { turn: 2 } },
  ]
  assert.equal(intentOfTurn(inlineNoise, 2), '这段正文里提到 <system-reminder>，但它是用户写的')
})

test('intentOfTurn：上一回合缺 assistant/turn-end 锚点时，不能把会话最早的旧意图记到本回合', () => {
  // turn 2 没有任何事件（宿主漏写 assistant/message，或回合被中止），turn 3 收尾。
  const events = [
    userEvent('第一轮的旧意图'),
    { type: 'assistant/message', data: { turn: 1 } },
    userEvent('第二轮的意图'),
    userEvent('第三轮的意图'),
    { type: 'assistant/message', data: { turn: 3 } },
  ]
  // userMessagesAfterTurn(events, 2) 找不到锚点 → 从事件 0 扫起，第一条就是第一轮旧消息；
  // 0.24.0 之前的实现是「取最后一条用户消息」，这里应等价取本回合（第三轮）消息。
  assert.equal(
    intentOfTurn(events, 3),
    '第三轮的意图',
    '缺锚点时应取本回合消息，不能把第一轮旧意图写进第三回合的自动记录',
  )
})

test('userMessagesAfterTurn：锚点取上一回合最后一条 assistant 事件，跳过空文本；首条与 firstUserMessageAfterTurn 一致', () => {
  const events = [
    userEvent('turn1 用户消息'),
    { type: 'assistant/message', data: { turn: 1 } },
    { type: 'user/message', data: { content: [] } },
    userEvent('   '),
    userEvent('turn2 第一条'),
    { type: 'assistant/message', data: { turn: 2 } },
    userEvent('turn2 中间消息（在 turn2 最后一条 assistant 之前）'),
    { type: 'assistant/message', data: { turn: 2 } },
    userEvent('turn3 第一条'),
  ]
  // turn2 有两条 assistant：锚点取最后一条，只留下 turn3 第一条。
  assert.deepEqual(userMessagesAfterTurn(events, 2), ['turn3 第一条'])
  assert.deepEqual(userMessagesAfterTurn(events, 1), [
    'turn2 第一条',
    'turn2 中间消息（在 turn2 最后一条 assistant 之前）',
    'turn3 第一条',
  ], '空 content / 纯空白消息要跳过')
  assert.equal(firstUserMessageAfterTurn(events, 1), 'turn2 第一条', '正常锚点下首条口径一致')
  assert.deepEqual(userMessagesAfterTurn(events, Number.NaN), [])
  assert.deepEqual(userMessagesAfterTurn(null, 1), [])
})

/* ---------------------------------------------------------------- c) buildAutoRecord */

test('buildAutoRecord：tags 为空时对象上没有 context 键；dataDir 缺省/不存在不崩；tools 混入 null 不崩', () => {
  const noTags = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    intent: '随便整理一下',
    // 用一个「交付类但不是写文件」的工具：没有对象/动作词可抽时不该硬塞 context。
    tools: [{ name: 'web_fetch', args: { url: 'https://example.com' } }],
  })
  assert.ok(noTags !== null)
  assert.equal(Object.hasOwn(noTags, 'context'), false, 'tags 为空时不能写 context: []')
  assert.equal('context' in noTags, false)

  const missingDataDir = buildAutoRecord({
    sessionId: 's',
    turn: 1,
    dataDir: path.join(os.tmpdir(), 'engram-iter240-no-such-dir-2'),
    intent: '给研学课补一页',
    tools: [{ name: 'write', args: { path: String.raw`C:\ws\a.unknownext` } }],
  })
  assert.ok(missingDataDir !== null)
  assert.deepEqual(missingDataDir.context, ['课件', '编写', '研学课'], 'dataDir 不存在时按内建词表算标签（write → 动作面「编写」）')

  const messy = buildAutoRecord({
    sessionId: 's',
    turn: 2,
    intent: '改一下那个东西',
    cwd: String.raw`C:\ws`,
    tools: [
      null,
      undefined,
      { name: 'edit' },
      { name: 'pwsh', args: null },
      { name: 'write', args: { path: String.raw`C:\ws\a.js` } },
    ],
  })
  assert.ok(messy !== null, 'tools 里的 null / 缺 args 元素不能拖垮整条自动记录')
  assert.deepEqual(messy.context, ['代码', '编写'])
  assert.match(messy.action, /改 a\.js/u)
})

/* ---------------------------------------------------------------- d) tools.js 类型兜底 */

test('tools.js 类型兜底：有 manifest 与无 manifest（老库慢路径）都凭对象标签落「开发」，PPT 落「办公」', () => {
  const dirFast = tempDir('engram-iter240-fast-')
  const dirOld = tempDir('engram-iter240-old-')
  const dirOffice = tempDir('engram-iter240-office-')
  try {
    // A. 有 manifest：pre-block 按 manifest.types 兜底（随后慢路径落盘）。
    ensureDefaultTypes(dirFast)
    assert.notEqual(readManifest(dirFast), null, '前提：A 库有 manifest')
    const outFast = recordOf(dirFast).execute({
      intent: '整理一下目录内容',
      action: '改了一些文件',
      outcome: 'unknown',
      origin: 'auto',
      context: ['DSH插件', '提交'],
    })
    assert.equal(outFast.typeName, '开发')
    assert.equal(outFast.routedCluster, undefined, '标签兜底不是簇路由，回执不应带 routedCluster')
    const rowFast = readStore(dirFast).experiences.find((row) => row.id === outFast.id)
    assert.ok(rowFast, '自动记录没有落库')
    assert.equal(rowFast.typeName, '开发')
    assert.equal(rowFast.origin, 'auto')

    // B. 老库只有 exp-lib.json、没有 manifest：只能走慢路径，同样按 store.types 兜底。
    fs.writeFileSync(
      path.join(dirOld, 'exp-lib.json'),
      JSON.stringify({
        version: 1,
        types: [{ id: 'ty_dev', name: '开发', description: '代码', source: 'preset' }],
        experiences: [],
      }),
      'utf8',
    )
    assert.equal(readManifest(dirOld), null, '前提：B 库没有 manifest')
    const outOld = recordOf(dirOld).execute({
      intent: '整理一下目录内容',
      action: '改了一些文件',
      outcome: 'unknown',
      origin: 'auto',
      context: ['DSH插件', '提交'],
    })
    assert.equal(outOld.typeName, '开发', '老库慢路径也要按对象标签兜底')
    assert.equal(readStore(dirOld).experiences.find((row) => row.id === outOld.id).typeName, '开发')

    // C. 对象面映射表另一侧：PPT → 办公。
    ensureDefaultTypes(dirOffice)
    const outOffice = recordOf(dirOffice).execute({
      intent: '整理一下目录内容',
      action: '改了一些文件',
      outcome: 'unknown',
      origin: 'auto',
      context: ['PPT', '校验'],
    })
    assert.equal(outOffice.typeName, '办公')
  } finally {
    cleanup(dirFast, dirOld, dirOffice)
  }
})

test('tools.js 类型兜底：routing=off 与手动记录都不兜底，即使标签带对象面', () => {
  const dirOff = tempDir('engram-iter240-off-')
  const dirManual = tempDir('engram-iter240-manual-')
  try {
    // routing=off：自动记录也不兜底（配置语义优先）。
    ensureDefaultTypes(dirOff)
    const outAutoOff = recordOf(dirOff, { routing: 'off' }).execute({
      intent: '整理一下目录内容',
      action: '改了一些文件',
      outcome: 'unknown',
      origin: 'auto',
      context: ['DSH插件', '提交'],
    })
    assert.equal(outAutoOff.typeName, '未分类')
    assert.equal(readStore(dirOff).experiences.find((row) => row.id === outAutoOff.id).typeName, '未分类')

    // 手动记录（origin 不是 auto）：主分类仍由模型负责，不能靠标签兜底。
    ensureDefaultTypes(dirManual)
    const outManual = recordOf(dirManual).execute({
      intent: '整理一下目录内容',
      action: '改了一些文件',
      outcome: 'success',
      context: ['DSH插件', '提交'],
    })
    assert.equal(outManual.typeName, '未分类')
    assert.match(String(outManual.typeWarning), /本条未分类/u)
    assert.equal(readStore(dirManual).experiences.find((row) => row.id === outManual.id).typeName, '未分类')
  } finally {
    cleanup(dirOff, dirManual)
  }
})

test('标签兜底得到的类型不算模型显式分类：不触发 store 的跨类型就地改写', async () => {
  const dataDir = tempDir('engram-iter240-cross-')
  const sessionsRoot = tempDir('engram-iter240-cross-sessions-')
  try {
    ensureDefaultTypes(dataDir)
    writeSession(sessionsRoot, 'sess-cross', [
      { type: 'session', cwd: String.raw`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev` },
      userEvent('整理一下目录内容'),
      { type: 'assistant/message', data: { turn: 1 } },
    ])
    const config = { dataDir, sessionsRoot }
    const record = recordOf(dataDir)

    // 先用「模型显式分类」把它记到办公；动作与自动记录的 process 完全同键（改 tools.js）。
    const manual = record.execute({
      intent: '整理一下目录内容',
      action: '改 tools.js',
      outcome: 'success',
      typeName: '办公',
    })
    assert.equal(manual.typeName, '办公')

    const recorder = createAutoRecorder({ config, record, audit: () => {} })
    recorder.onToolResult(
      {
        agent: { id: 'sess-cross' },
        name: 'edit',
        arguments: { path: String.raw`C:\Users\yh\WorkDeepSeek\插件\dsh-Engram-dev\tools.js` },
      },
      { isError: false },
    )
    await recorder.onTurnStopping({ agent: { id: 'sess-cross' }, turn: 1 })

    const rows = readStore(dataDir).experiences.filter((row) => row.intent === '整理一下目录内容')
    assert.equal(rows.length, 2, '标签兜底类型是「引擎给的」，不能把办公里的同做法旧条就地改类型')
    const manualRow = rows.find((row) => row.origin === 'manual')
    const autoRow = rows.find((row) => row.origin === 'auto')
    assert.ok(manualRow, '缺少手动记录')
    assert.ok(autoRow, '缺少自动记录')
    assert.equal(manualRow.typeName, '办公')
    assert.equal(manualRow.hits, 1, '办公旧条不能被自动记录更新')
    assert.equal(autoRow.typeName, '开发')
    // R3 缺陷①修复（0.24.0）：只写不跑命令的回合也要有动作面，edit/write 兜底成「编写」。
    assert.deepEqual(autoRow.context, ['DSH插件', '编写'], '自动记录要自带对象标签 + 动作标签')
  } finally {
    cleanup(dataDir, sessionsRoot)
  }
})

/* ---------------------------------------------------------------- e) 标签实例名 */

test('标签实例名被拒时不落脏标签但记录仍落库；别名 DSH-Engram 归一成 DSH插件', () => {
  const dataDir = tempDir('engram-iter240-instancetag-')
  try {
    ensureDefaultTypes(dataDir)
    const record = recordOf(dataDir)

    const out = record.execute({
      intent: '整理一下目录内容',
      action: '改了一些文件',
      outcome: 'success',
      context: ['yxjd-explib', '提交'],
      labels: ['engram-ui'],
    })
    assert.ok(typeof out.id === 'string' && out.id !== '')
    assert.match(String(out.tagWarning), /已忽略「yxjd-explib」/u)
    assert.match(String(out.tagWarning), /已忽略「engram-ui」/u)
    const row = readStore(dataDir).experiences.find((item) => item.id === out.id)
    assert.ok(row, '标签被拒不能连带整条记录被拒收')
    assert.deepEqual(row.context, ['提交'], '项目实例名不能落盘')
    assert.ok(!row.context.includes('yxjd-explib'))
    assert.ok(!row.context.includes('engram-ui'))

    // 已登记的别名（DSH-Engram → DSH插件）不算违规：归一后落规范词、无 tagWarning。
    const aliasOut = record.execute({
      intent: '再整理一下目录内容',
      action: '又改了一些文件',
      outcome: 'success',
      context: ['DSH-Engram', '提交'],
    })
    const aliasRow = readStore(dataDir).experiences.find((item) => item.id === aliasOut.id)
    assert.deepEqual(aliasRow.context, ['DSH插件', '提交'])
    assert.equal(aliasOut.tagWarning, undefined)
  } finally {
    cleanup(dataDir)
  }
})

test('isRecordableIntent：宿主注入前缀一律不记（0.24.0 把词表统一走 isNoiseUserText）', () => {
  for (const text of [
    '[MNEMON] Search Documents for substantial project records',
    'MNEMON VIEW TOOLS (available in this View): mnemon_recall',
    'background job pwsh-abc finished [status: completed]',
    '   \n<system-reminder>\nThe following information describes your current session',
  ]) {
    assert.equal(isRecordableIntent(text), false, `不该记：${text}`)
  }
  assert.equal(isRecordableIntent('给自动记录补上分类和标签'), true)
})
