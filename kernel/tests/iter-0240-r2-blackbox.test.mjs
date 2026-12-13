/**
 * 0.24.0「自动记录自带分类与标签」第 2 轮 · 黑盒测试
 *
 * 纪律：只看公开契约，不碰内部纯函数。
 *  - 写入只经 createTools(config, defineTool) 拿到的 engram_record.execute；
 *  - 回合钩子只经 0.24.0 变更本身暴露的钩子面 createAutoRecorder({config, record}) 驱动；
 *  - 落库只经 store.js 的 readStore / visibleExperiences 观察；
 *  - 断言口径是「用户/模型能看到什么」：控制台可见行（readStore → visibleExperiences）
 *    与工具回执（execute 返回值 + output.render 出来的 JSON 文本）。
 *
 * 覆盖（任务书 a–h）：
 *  a) 开发回合端到端：改文件 + git commit + git push → 落「开发」、标签含对象面与动作面、
 *     回执不出现误导性的 typeWarning；
 *  a2) 自动标签只落类型词：用户提项目实例名（DSH-Engram）时归一成 DSH插件；
 *  b) 办公回合：改 .pptx/.docx → 落「办公」、标签含 PPT/Word 这类对象面；
 *  b2) 对象标签兜底只挑「已有类型」：把「办公」删掉后，办公回合不得凭空新建类型；
 *  c) 纯只读回合 / 寒暄回合不落库（回归）；
 *  d) 宿主注入 intent 的回合不落库，库里不出现 <system-reminder>/background job 这类脏行；
 *  d2) 噪音排在真实消息前面时，落库的 intent 是真实消息而不是噪音；
 *  e) 手动记录回归：不带 typeName → 未分类 + typeWarning；带 typeName → 归该类；
 *  e2) 手动记录不因自动兜底被改类型（同做法跨类型两条并存）；
 *  f) 回执契约：render 出来仍是合法 JSON，字段不越界，自动/手动差异只在约定字段上；
 *  g) 可见性：连续多轮后，可见行里「未分类 / 无标签」的新增数量为 0；
 *  h) 幂等：同一回合重复 turn-stopping（含钩子重放）只落一条。
 *
 * Run: node --test kernel/tests/iter-0240-r2-blackbox.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createAutoRecorder } from '../auto-record.js'
import { createTools } from '../engine.js'
import { ensureDefaultTypes, readStore, visibleExperiences } from '../store.js'

/* ---------------------------------------------------------------- 外部口径 */

/**
 * 对象面 / 动作面：直接取计划书里对用户公布的词表（不 import tag-registry，
 * 避免用「产生标签的同一份注册表」去验证标签，形成自证）。
 */
const OBJECT_TAGS = ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式', '插页', 'DSH插件', '网页应用', 'Agent', '脚本', '智能体平台', 'DSH']
const ACTION_TAGS = ['提交', '推送', '校验', '验收', '恢复', '分类', '沉淀', '注册', '技能沉淀']

/** engram_record 回执公开字段（0.21.3 起冻结的契约；出现白名单外的键说明契约漂移）。 */
const RECEIPT_FIELDS = new Set([
  'action', 'id', 'verdict', 'hits', 'outcome', 'G', 'typeName', 'dimensions', 'typeCreated',
  'typeMergedInto', 'typeWarning', 'typeRecoveredFromNote', 'noteSanitized', 'routedCluster',
  'supersededId', 'retired', 'count', 'signWarning', 'verdicts', 'pending', 'tags', 'tagsRejected',
  'tagWarning', 'skill', 'skillWarning',
])

/** 宿主注入的文本前缀：这些绝不能成为自动记录的 intent。 */
const HOST_NOISE_PREFIXES = ['<system-reminder>', '[MNEMON]', 'background job ', 'Time sampled while preparing']

const RECEIPT_ACTIONS = new Set(['added', 'updated', 'superseded', 'revived'])

/* ---------------------------------------------------------------- 夹具 */

function userText(text) {
  return { type: 'user/message', data: { content: [{ type: 'text', text }] } }
}

function assistantTurn(turn) {
  return { type: 'assistant/message', data: { turn } }
}

/**
 * 一个隔离的经验库：临时数据目录 + 临时会话目录 + 临时工作区。
 * defineTool 包装只做一件事——把 engram_record 的回执抄一份出来（模拟宿主看到的那份），
 * 不改变任何入参/行为。
 */
function makeHarness(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-iter240-r2-'))
  const dataDir = path.join(root, 'exp')
  const sessionsRoot = path.join(root, 'sessions')
  const workspace = path.join(root, 'ws', options.workspaceName || 'dsh-engram-dev')
  for (const dir of [dataDir, sessionsRoot, workspace]) fs.mkdirSync(dir, { recursive: true })
  ensureDefaultTypes(dataDir)

  const receipts = []
  const config = { dataDir, sessionsRoot }
  const tools = createTools(config, (definition) => {
    const original = definition.execute
    return {
      ...definition,
      execute: (args, exec) => {
        const output = original(args, exec)
        const keep = (value) => {
          if (definition.name === 'engram_record') receipts.push({ args, receipt: value })
          return value
        }
        return output !== null && typeof output === 'object' && typeof output.then === 'function'
          ? output.then(keep)
          : keep(output)
      },
    }
  })
  const record = tools.find((tool) => tool.name === 'engram_record')
  const typeTool = tools.find((tool) => tool.name === 'engram_type')
  assert.ok(record, 'engram_record 未注册')
  assert.ok(typeTool, 'engram_type 未注册')

  const writeSession = (sessionId, events) => {
    const dir = path.join(sessionsRoot, `session-${sessionId}`)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'session.v4.jsonl'), events.map((event) => JSON.stringify(event)).join('\n'), 'utf8')
  }

  return {
    root,
    dataDir,
    sessionsRoot,
    workspace,
    config,
    tools,
    record,
    typeTool,
    receipts,
    writeSession,
    recorder: () => createAutoRecorder({ config, record, audit: () => {} }),
    store: () => readStore(dataDir),
    visible: () => visibleExperiences(readStore(dataDir)),
    exec: (sessionId) => ({ agent: { id: sessionId, session: { header: { cwd: workspace } } } }),
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}

/** 跑一个回合：先把本回合的工具结果喂给钩子，再触发 turn-stopping。 */
async function stopTurn(recorder, sessionId, turn, calls = []) {
  for (const call of calls) {
    recorder.onToolResult(
      { agent: { id: sessionId }, name: call.name, arguments: call.args || {} },
      { isError: call.isError === true },
    )
  }
  await recorder.onTurnStopping({ agent: { id: sessionId }, turn })
}

function tagsOf(row) {
  return Array.isArray(row.context) ? row.context : []
}

function assertHasObjectFacet(row, label) {
  const tags = tagsOf(row)
  assert.ok(tags.some((tag) => OBJECT_TAGS.includes(tag)), `${label}：标签里应有对象面，实际 ${JSON.stringify(tags)}`)
}

function assertHasActionFacet(row, label) {
  const tags = tagsOf(row)
  assert.ok(tags.some((tag) => ACTION_TAGS.includes(tag)), `${label}：标签里应有动作面，实际 ${JSON.stringify(tags)}`)
}

function assertNoDirtyIntent(row, label) {
  for (const prefix of HOST_NOISE_PREFIXES) {
    assert.ok(!String(row.intent || '').startsWith(prefix), `${label}：intent 不能是宿主注入文本，实际「${row.intent}」`)
  }
}

/* ---------------------------------------------------------------- a) 开发回合 */

test('a) 开发回合端到端：改文件 + git commit + git push 落「开发」，标签含对象面与动作面，回执无 typeWarning', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-dev', [
      { type: 'session', cwd: h.workspace },
      userText('把自动记录的分类和标签补上'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-dev', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'tools.js') } },
      { name: 'pwsh', args: { command: 'git add -A && git commit -m "feat: 自动记录标签"' } },
      { name: 'pwsh', args: { command: 'git push origin main' } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1, '一个包含交付动作的回合应落且只落一条自动记录')
    const row = rows[0]

    assert.equal(row.origin, 'auto', '自动记录要能和模型手记区分（origin=auto）')
    assert.equal(row.sessionId, 'sess-dev', '记录要挂在发起回合的会话上，控制台才看得到')
    // 注：turn 只由宿主 ``engram_record tool/call`` 绑定；钩子自己发起的写入没有这条事件，
    // 所以自动记录行的 turn 是否落盘不在本轮契约内，这里不对它断言。
    assert.notEqual(row.typeName, '未分类', `开发回合不该落「未分类」，实际 ${row.typeName}`)
    assert.equal(row.typeName, '开发', '对象面是 DSH插件/代码，应落「开发」')
    assertHasObjectFacet(row, '开发回合')
    assertHasActionFacet(row, '开发回合')
    assert.ok(tagsOf(row).includes('提交') || tagsOf(row).includes('推送'), 'git commit/push 至少要转成一个动作标签')

    // 回执：自动记录不该出现「补一次 typeName」这种给模型看的提示（模型看不到这条回执）。
    assert.equal(h.receipts.length, 1, '钩子应只发起一次 engram_record')
    const { args, receipt } = h.receipts[0]
    assert.equal(args.origin, 'auto', '钩子传给 engram_record 的 origin 必须是 auto')
    assert.equal(args.intent, '把自动记录的分类和标签补上', '自动记录的 intent 应是本回合真实用户消息')
    assert.equal(receipt.typeWarning, undefined, `自动记录的回执不该有误导性 typeWarning，实际「${receipt.typeWarning}」`)
    assert.equal(receipt.tagWarning, undefined, '对象面+动作面都齐了，不该再提示补标签')
    assert.equal(receipt.typeName, '开发')
    assert.deepEqual(receipt.tags, tagsOf(row), '回执里的 tags 必须就是实际落盘的标签')
    assert.equal(receipt.count, rows.length, '回执 count 应与控制台可见条数一致')
  } finally {
    h.dispose()
  }
})

test('a2) 自动标签只落类型词：用户提项目实例名时归一成 DSH插件，不把实例名写进标签', async () => {
  // 工作区故意不含项目名：对象面只能来自用户那句话里的实例名。
  const h = makeHarness({ workspaceName: 'myapp' })
  try {
    h.writeSession('sess-instance', [
      { type: 'session', cwd: h.workspace },
      userText('把 DSH-Engram 自动记录的分类和标签补上'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-instance', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'index.js') } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1)
    const tags = tagsOf(rows[0])
    assert.ok(tags.includes('DSH插件'), `实例名应归一成类型词 DSH插件，实际 ${JSON.stringify(tags)}`)
    assert.ok(!tags.some((tag) => /dsh-engram/iu.test(tag)), `项目实例名不能进标签，实际 ${JSON.stringify(tags)}`)
    assert.equal(rows[0].typeName, '开发', '对象面 DSH插件 应落「开发」')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- b) 办公回合 */
test('b) 办公回合：改 .pptx/.docx 落「办公」，标签含 PPT/Word 这类对象面', async () => {
  const h = makeHarness({ workspaceName: '研学课备课' })
  try {
    h.writeSession('sess-office', [
      { type: 'session', cwd: h.workspace },
      userText('把研学课 PPT 的过渡页补齐，Word 稿也顺一下'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-office', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, '研学课-第3课.pptx') } },
      { name: 'edit', args: { path: path.join(h.workspace, '教案-第3课.docx') } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1, '办公回合应落一条自动记录')
    const row = rows[0]
    assert.equal(row.origin, 'auto')
    assert.equal(row.typeName, '办公', `PPT/Word 产物应落「办公」，实际 ${row.typeName}`)
    assert.ok(
      tagsOf(row).some((tag) => ['PPT', 'Word', '课件'].includes(tag)),
      `办公记录的标签里应有 PPT/Word/课件 这类对象面，实际 ${JSON.stringify(tagsOf(row))}`,
    )
    assert.equal(h.receipts[0].receipt.typeWarning, undefined, '办公回合同样不该出现 typeWarning')
  } finally {
    h.dispose()
  }
})

test('b2) 对象标签兜底只挑已有类型：删掉「办公」后，办公回合不得凭空新建分类', async () => {
  const h = makeHarness({ workspaceName: '研学课备课' })
  try {
    const before = h.store().types.map((type) => type.name)
    assert.ok(before.includes('办公'), '前提：新库自带「办公」')
    h.typeTool.execute({ action: 'delete', name: '办公' }, h.exec('sess-type'))
    assert.ok(!h.store().types.map((type) => type.name).includes('办公'), '前提：「办公」已删除')

    h.writeSession('sess-office2', [
      { type: 'session', cwd: h.workspace },
      userText('把研学课 PPT 的过渡页补齐'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-office2', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, '研学课.pptx') } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1)
    assert.equal(rows[0].typeName, '未分类', '映射不到已有类型时应保持「未分类」，不能硬造分类')
    assert.ok(tagsOf(rows[0]).includes('PPT'), '分类没接住，但标签仍要照常带上')
    assert.ok(!h.store().types.map((type) => type.name).includes('办公'), '标签兜底不能凭空新建「办公」类型')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- c) 不落库 */

test('c) 纯只读回合与寒暄回合不落库（回归）', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-read', [
      { type: 'session', cwd: h.workspace },
      userText('帮我看看这几份日志里的错误'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-read', 1, [
      { name: 'read', args: { path: 'app.log' } },
      { name: 'grep', args: { pattern: 'error' } },
    ])
    assert.equal(h.visible().length, 0, '纯只读回合不该落库')

    h.writeSession('sess-chat', [
      { type: 'session', cwd: h.workspace },
      userText('好的'),
      assistantTurn(1),
    ])
    const recorder2 = h.recorder()
    await stopTurn(recorder2, 'sess-chat', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'a.js') } },
    ])
    assert.equal(h.visible().length, 0, '寒暄回合即使有写文件动作也不该落库（没有可复用的任务意图）')
    assert.equal(h.store().experiences.length, 0, '库里不应有任何行')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- d) 宿主注入 */

test('d) 宿主注入文本不当意图：整回合不落库，也不产生脏 intent 行', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-noise', [
      { type: 'session', cwd: h.workspace },
      userText('<system-reminder>\nThe following information describes your current session'),
      userText('MNEMON VIEW TOOLS (available in this View): mnemon_recall, mnemon_status'),
      userText('background job pwsh-abc (pwsh: $x = 1) finished [status: completed]'),
      userText('Time sampled while preparing turn 1, step 1: 2026-11-18T00:50:11+08:00[Asia/Shanghai]'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-noise', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'tools.js') } },
    ])

    assert.equal(h.visible().length, 0, '只有宿主注入文本的回合不该自动记录')
    assert.equal(h.store().experiences.length, 0, '不能留下任何行')
    const dirty = h.store().experiences.filter((row) => HOST_NOISE_PREFIXES.some((prefix) => String(row.intent || '').startsWith(prefix)))
    assert.deepEqual(dirty.map((row) => row.intent), [], '库里不能有 intent 为宿主注入文本的行')
  } finally {
    h.dispose()
  }
})

test('d2) 噪音排在真实消息前面时，落库的 intent 是真实消息而不是噪音', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-mixed', [
      { type: 'session', cwd: h.workspace },
      userText('<system-reminder>\nThe following information describes your current session'),
      assistantTurn(1),
      userText('[MNEMON] Search Documents for substantial project records'),
      userText('background job pwsh-abc finished [status: completed]'),
      userText('把 auto-record.js 的脏意图过滤补上'),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-mixed', 2, [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'auto-record.js') } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1, '本回合有真实用户消息，应该落一条')
    assert.equal(rows[0].intent, '把 auto-record.js 的脏意图过滤补上', '噪音不能顶替真实意图')
    assert.notEqual(rows[0].typeName, '未分类', '.js 产物应被认成开发工作')
    for (const row of rows) assertNoDirtyIntent(row, '混合回合')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- e) 手动记录回归 */

test('e) 手动记录回归：不带 typeName → 未分类 + typeWarning；带 typeName → 归该类；只给标签不自动归族', () => {
  const h = makeHarness()
  try {
    const exec = h.exec('sess-manual')

    const plain = h.record.execute({ intent: '手动回归：整理目录', action: '改 a.py', outcome: 'success' }, exec)
    assert.equal(plain.typeName, '未分类', '手动记录不给 typeName 仍落「未分类」')
    assert.match(String(plain.typeWarning), /本条未分类/u, '手动记录必须提示模型补 typeName')
    assert.equal(h.store().experiences.find((row) => row.id === plain.id).typeName, '未分类')

    const typed = h.record.execute({ intent: '手动回归：整理目录（带类型）', action: '改 b.js', outcome: 'success', typeName: '办公' }, exec)
    assert.equal(typed.typeName, '办公', '手动给了 typeName 就归该类')
    assert.equal(typed.typeWarning, undefined, '归到类里就不该再给 typeWarning')
    assert.equal(h.store().experiences.find((row) => row.id === typed.id).typeName, '办公')

    // 手动记录即使自带对象/动作标签，也不走自动兜底（主分类仍由模型负责）。
    const tagged = h.record.execute({ intent: '手动回归：只给标签不给类型', action: '改 c.js', outcome: 'success', context: ['代码', '提交'] }, exec)
    assert.equal(tagged.typeName, '未分类', '手动记录的标签不能触发自动归族')
    assert.match(String(tagged.typeWarning), /本条未分类/u)
    const taggedRow = h.store().experiences.find((row) => row.id === tagged.id)
    assert.equal(taggedRow.typeName, '未分类')
    assert.deepEqual(taggedRow.context, ['代码', '提交'], '标签照常落盘，只是不参与选类型')
    assert.equal(taggedRow.origin, 'manual', '手动记录不带 origin=auto')
  } finally {
    h.dispose()
  }
})

test('e2) 手动记录不因自动兜底被改类型：同做法跨类型应并存两条', async () => {
  const h = makeHarness()
  try {
    // 模型显式把「整理一下目录内容 / 改 tools.js」记到办公。
    const manual = h.record.execute(
      { intent: '整理一下目录内容', action: '改 tools.js', outcome: 'success', typeName: '办公' },
      h.exec('sess-cross'),
    )
    assert.equal(manual.typeName, '办公')
    // 计划书 §27.2 边界：A1~A3 不得动已有行的 hits/G/outcome/note/分类/标签。
    const manualBefore = h.store().experiences.find((row) => row.id === manual.id)
    const snapshot = {
      hits: manualBefore.hits,
      G: manualBefore.G,
      outcome: manualBefore.outcome,
      note: manualBefore.note,
      typeName: manualBefore.typeName,
      context: manualBefore.context,
    }

    // 同一回合自动记录：动作描述撞上同一做法键，但类型由对象标签兜底成「开发」。
    h.writeSession('sess-cross', [
      { type: 'session', cwd: h.workspace },
      userText('整理一下目录内容'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-cross', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'tools.js') } },
    ])

    const rows = h.visible().filter((row) => row.intent === '整理一下目录内容')
    assert.equal(rows.length, 2, '自动记录的兜底类型不能把办公里的同做法旧条就地改写')
    const manualRow = rows.find((row) => row.origin === 'manual')
    const autoRow = rows.find((row) => row.origin === 'auto')
    assert.ok(manualRow, '缺少手动记录')
    assert.ok(autoRow, '缺少自动记录')
    assert.equal(manualRow.typeName, '办公', '手动记录的类型必须保持原样')
    assert.equal(manualRow.hits, 1, '手动记录不能被自动记录当成更新')
    assert.deepEqual(
      {
        hits: manualRow.hits,
        G: manualRow.G,
        outcome: manualRow.outcome,
        note: manualRow.note,
        typeName: manualRow.typeName,
        context: manualRow.context,
      },
      snapshot,
      '自动记录不得改动已有行的 hits/G/outcome/note/分类/标签（A1~A3 边界）',
    )
    assert.equal(autoRow.typeName, '开发', '自动记录按对象标签落开发')
    assertHasObjectFacet(autoRow, '跨类型自动记录')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- f) 回执契约 */

test('f) 回执契约：render 出来是合法 JSON、字段不越界，自动与手动的差异只在约定字段上', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-receipt', [
      { type: 'session', cwd: h.workspace },
      userText('把自动记录的标签回执核对一下'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-receipt', 1, [
      { name: 'pwsh', args: { command: 'git commit -m "test: 回执契约"' } },
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'tools.js') } },
    ])
    const autoReceipt = h.receipts[0].receipt
    const manualReceipt = h.record.execute(
      { intent: '手动回执：核对字段', action: '改 d.js', outcome: 'success' },
      h.exec('sess-manual'),
    )

    for (const [label, receipt] of [['自动', autoReceipt], ['手动', manualReceipt]]) {
      // 1) 值本身可 JSON 往返（宿主就是 JSON.stringify 后发给模型）。
      assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt, `${label}回执必须可 JSON 往返`)

      // 2) 走工具声明的渲染器，模型收到的就是这段 JSON 文本。
      assert.ok(h.record.output && typeof h.record.output.render === 'function', 'engram_record 应声明 output.render')
      const rendered = h.record.output.render({}, receipt)
      assert.equal(rendered.length, 1, `${label}回执只渲染成一段文本`)
      const parsed = JSON.parse(rendered[0].text)
      assert.deepEqual(parsed, receipt, `${label}回执渲染出来的 JSON 必须能解析回同一个对象`)

      // 3) 字段不越界：白名单外的键说明回执契约漂移。
      const unknown = Object.keys(receipt).filter((key) => !RECEIPT_FIELDS.has(key))
      assert.deepEqual(unknown, [], `${label}回执出现契约外字段：${unknown.join('、')}`)

      // 4) 公共必填字段。
      assert.ok(RECEIPT_ACTIONS.has(receipt.action), `${label}回执 action 异常：${receipt.action}`)
      assert.match(String(receipt.id), /^ex_/u, `${label}回执要有可回填的 id`)
      assert.ok(['pending', 'decided'].includes(receipt.verdict), `${label}回执 verdict 异常：${receipt.verdict}`)
      assert.ok(Number.isInteger(receipt.hits) && receipt.hits >= 1, `${label}回执 hits 应为正整数`)
      assert.ok(Number.isInteger(receipt.count) && receipt.count >= 1, `${label}回执 count 应为正整数`)
      assert.equal(typeof receipt.typeName, 'string')
      assert.notEqual(receipt.typeName, '')
    }

    // 5) 约定差异：自动记录不带 typeWarning、自带 tags；手动未分类带 typeWarning。
    assert.equal(autoReceipt.typeWarning, undefined)
    assert.ok(Array.isArray(autoReceipt.tags) && autoReceipt.tags.length > 0)
    assert.equal(manualReceipt.typeName, '未分类')
    assert.match(String(manualReceipt.typeWarning), /本条未分类/u)
    assert.equal(manualReceipt.tags, undefined, '手动记录没给标签，回执就不该有 tags')
    const autoKeys = new Set(Object.keys(autoReceipt))
    const manualKeys = new Set(Object.keys(manualReceipt))
    const onlyAuto = [...autoKeys].filter((key) => !manualKeys.has(key))
    const onlyManual = [...manualKeys].filter((key) => !autoKeys.has(key))
    assert.deepEqual(onlyAuto.sort(), ['tags'], `自动/手动回执的差异超出约定字段：${onlyAuto.join('、')}`)
    assert.deepEqual(onlyManual.sort(), ['typeWarning'], `自动/手动回执的差异超出约定字段：${onlyManual.join('、')}`)
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- g) 可见性 */

test('g) 可见性：连续多轮（开发/办公/只读/docx）后，可见行里未分类与无标签新增为 0', async () => {
  const h = makeHarness()
  try {
    // 先造一条历史遗留（手动记录、没分类没标签）当基线，只验「新增」不含它。
    const legacy = h.record.execute(
      { intent: '历史遗留：手动记了一条没分类的', action: '只写了一句话', outcome: 'success' },
      h.exec('sess-legacy'),
    )
    assert.equal(legacy.typeName, '未分类', '前提：历史行是未分类')
    const isBare = (row) => row.typeName === '未分类' || tagsOf(row).length === 0
    const baseline = h.visible().filter(isBare).length
    assert.equal(baseline, 1, '前提：可见行里已有 1 条未分类/无标签的历史行')

    h.writeSession('sess-multi', [
      { type: 'session', cwd: h.workspace },
      userText('把自动记录的分类和标签补上'),
      assistantTurn(1),
      userText('把研学课 PPT 的过渡页补齐'),
      assistantTurn(2),
      userText('帮我读一下这几份日志'),
      assistantTurn(3),
      userText('把教案 Word 稿的版式顺一下'),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-multi', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'tools.js') } },
    ])
    await stopTurn(recorder, 'sess-multi', 2, [
      { name: 'edit', args: { path: path.join(h.workspace, '研学课.pptx') } },
    ])
    await stopTurn(recorder, 'sess-multi', 3, [
      { name: 'read', args: { path: 'app.log' } },
    ])
    await stopTurn(recorder, 'sess-multi', 4, [
      { name: 'edit', args: { path: path.join(h.workspace, '教案.docx') } },
    ])

    const rows = h.visible()
    const autoRows = rows.filter((row) => row.origin === 'auto')
    assert.equal(autoRows.length, 3, '三个交付回合各落一条（只读回合不落）')
    for (const row of autoRows) assert.equal(row.sessionId, 'sess-multi')

    // 核心口径：未分类/无标签的「新增」为 0——基线那条历史行仍在，但本轮没加新的。
    const after = rows.filter(isBare)
    assert.equal(after.length, baseline, `可见行里未分类/无标签的新增应为 0，实际 ${after.length - baseline} 条`)
    assert.ok(after.every((row) => row.origin === 'manual'), '剩下的未分类/无标签只能还是那条历史行')

    const typeNames = new Set(h.store().types.map((type) => type.name))
    for (const row of autoRows) assert.ok(typeNames.has(row.typeName), `类型必须真实存在：${row.typeName}`)
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- h) 幂等 */

test('h) 幂等：同一回合重复 turn-stopping 只落一条（含钩子重放）', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-idem', [
      { type: 'session', cwd: h.workspace },
      userText('整理仓库并提交这次改动'),
      assistantTurn(1),
    ])
    const calls = [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'tools.js') } },
      { name: 'pwsh', args: { command: 'git commit -m "chore: 幂等"' } },
    ]
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-idem', 1, calls)
    await stopTurn(recorder, 'sess-idem', 1, calls) // 宿主重复触发同一回合
    assert.equal(h.visible().length, 1, '同一回合重复 turn-stopping 只能落一条')

    // 钩子重放（进程重启 / 通知重发）：新 recorder 再报同一回合，也必须只是一条。
    const replay = h.recorder()
    await stopTurn(replay, 'sess-idem', 1, calls)
    const rows = h.visible().filter((row) => row.intent === '整理仓库并提交这次改动')
    assert.equal(rows.length, 1, '钩子重放后仍然只能有一条可见记录')
    assert.notEqual(rows[0].typeName, '未分类', '重放不能把分类冲掉')
    assertHasObjectFacet(rows[0], '幂等回合')
  } finally {
    h.dispose()
  }
})
