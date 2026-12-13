/**
 * 0.24.1「标签来源分面」第 2 轮 · 黑盒测试（独立测试，不改 kernel 源码）
 *
 * 纪律：只看公开契约，不 import autoTagsOf / objectTextOf / actionTextOf 之类内部函数。
 *  - 写入只经 createTools(config, defineTool) 拿到的 engram_record.execute；
 *  - 回合钩子只经 createAutoRecorder({config, record, audit}) 驱动；
 *  - 落库只经 store.js 的 readStore / visibleExperiences 观察；
 *  - 断言口径是「用户/模型能看到什么」：控制台可见行（visibleExperiences）与工具回执
 *    （execute 返回值 + output.render 出来的 JSON 文本）。
 *
 * 覆盖（任务书 1–8）：
 *  1) 事故复现：带「课件/编写」字面量的脚本命令跑完后，意图是「推送发布安装」→ 标签不被污染，
 *     且对象面（DSH插件）与动作面（提交/推送）都在；
 *  2) 正常开发回合（edit .js + npm test + git commit）→ 对象 DSH插件 + 动作 校验/提交；
 *  3) 文档回合（write .pptx，意图含研学课）→ PPT/课件 + 编写（+主题 研学课）；
 *  4) 命令里有 计划书/思政/研学课、意图没有 → 不产生主题标签；意图里有才产生；
 *  5) 命令含 git commit/npm test、意图是纯问答式交付 → 动作标签仍按命令给出；
 *  6) 手动记录（origin=manual）不受分面规则影响：给 context 就存给的，不给就不写；
 *  7) 回执：engram_record 回执是合法 JSON，自动记录行的 type/tags 与落库一致；
 *  8) 幂等：同回合重复 turn-stopping（含钩子重放）仍只一条。
 *
 * 另加 2 组补充：对象面来自产物路径（中性工作区 .mjs → 代码）、编写兜底只在该有动作时缺席；
 * 再加 1 组 characterization：动作面正则扫整条命令正文，字符串字面量也会命中动作词
 * （报告 D1，低、非本轮回归；锁定当前行为、不算失败，供 lead 决定是否收紧）。
 *
 * 所有临时库/会话/工作区都建在 os.tmpdir() 下，绝不触碰真实经验库。
 *
 * Run: node --test kernel/tests/iter-0241-r2-blackbox.test.mjs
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

/** 计划书/面板公布的对象面与动作面（不从 tag-registry 反查，避免自证）。 */
const OBJECT_TAGS = ['代码', 'PPT', 'Word', 'Excel', 'WPS', '课件', '任务卡', '版式', '插页', 'DSH插件', '网页应用', 'Agent', '脚本', '智能体平台', 'DSH']
const ACTION_TAGS = ['提交', '推送', '校验', '验收', '恢复', '分类', '沉淀', '注册', '技能沉淀', '编写']
const TOPIC_TAGS = ['研学课', '思政', '计划书']

/** engram_record 回执公开字段（0.21.3 起冻结的契约）。 */
const RECEIPT_FIELDS = new Set([
  'action', 'id', 'verdict', 'hits', 'outcome', 'G', 'typeName', 'dimensions', 'typeCreated',
  'typeMergedInto', 'typeWarning', 'typeRecoveredFromNote', 'noteSanitized', 'routedCluster',
  'supersededId', 'retired', 'count', 'signWarning', 'verdicts', 'pending', 'tags', 'tagsRejected',
  'tagWarning', 'skill', 'skillWarning',
])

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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-iter0241-r2-'))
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
  assert.ok(record, 'engram_record 未注册')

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
    receipts,
    writeSession,
    /** 用户覆盖词表（公开数据文件），如把「计划书」登记成主题面。 */
    registerTags: (entries) => {
      fs.writeFileSync(path.join(dataDir, 'tag-registry.json'), JSON.stringify({ version: 1, tags: entries }, null, 2), 'utf8')
    },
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

function rowByIntent(h, intent) {
  return h.visible().find((row) => row.intent === intent)
}

function assertClean(tags, forbidden, label) {
  for (const word of forbidden) {
    assert.ok(!tags.includes(word), `${label}：不该出现标签「${word}」，实际 ${JSON.stringify(tags)}`)
  }
}

function assertHasObject(tags, label) {
  assert.ok(tags.some((tag) => OBJECT_TAGS.includes(tag)), `${label}：标签里应有对象面，实际 ${JSON.stringify(tags)}`)
}

/* ---------------------------------------------------------------- 1) 事故复现 */

test('1) 事故复现：命令正文带「课件/编写」字面量、意图是推送发布安装 → 标签不得被污染', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-accident', [
      { type: 'session', cwd: h.workspace },
      userText('推送发布安装 0.24.1'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-accident', 1, [
      // 事故原型：改一个映射文件，脚本正文里带着对象词/动作词字面量。
      { name: 'edit', args: { path: path.join(h.workspace, 'tools', 'tag-mapping.json') } },
      { name: 'pwsh', args: { command: `node -e "const m = {'课件':'编写','PPT':'写作','教案':'编写'}; console.log(Object.keys(m))"` } },
      // 命令里连文件名都带对象词：命令正文不参与对象面，不应因此长出「课件」。
      { name: 'pwsh', args: { command: 'node tools/课件-编写-mapping.js' } },
      { name: 'pwsh', args: { command: 'git add -A && git commit -m "chore: 课件 编写 映射同步"' } },
      { name: 'pwsh', args: { command: 'git push origin main' } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1, '一个交付回合并发只落一条自动记录')
    const row = rows[0]
    assert.equal(row.origin, 'auto', '自动记录必须 origin=auto')
    assert.equal(row.sessionId, 'sess-accident', '记录要挂在本会话上，控制台才看得到')

    const tags = tagsOf(row)
    assertClean(tags, ['课件', '编写', 'PPT', 'Word', '教案'], '事故回合')
    assert.ok(tags.includes('DSH插件'), `事故回合的对象面应是 DSH插件（来自工作区），实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('推送'), `意图里的「推送」应成为动作标签，实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('提交'), `git commit 应成为动作标签「提交」，实际 ${JSON.stringify(tags)}`)
    assertHasObject(tags, '事故回合')

    // 回执与落库一致：事故行的标签不能被回执「洗白」。
    assert.equal(h.receipts.length, 1, '钩子应只发起一次 engram_record')
    const receipt = h.receipts[0].receipt
    assert.deepEqual(receipt.tags, tags, '回执 tags 必须就是实际落盘的标签')
    assert.deepEqual(receipt.tagsRejected, undefined, '内建词没有被拒收')
    assert.equal(receipt.tagWarning, undefined, '对象面+动作面都齐了，不该再提示补标签')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 2) 正常开发回合 */

test('2) 正常开发回合：edit .js + npm test + git commit → 对象 DSH插件、动作 校验/提交', async () => {
  const h = makeHarness()
  try {
    h.writeSession('sess-dev', [
      { type: 'session', cwd: h.workspace },
      userText('把自动记录的标签分面补上'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-dev', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'auto-record.js') } },
      { name: 'pwsh', args: { command: 'npm test' } },
      { name: 'pwsh', args: { command: 'git commit -m "feat: 标签来源分面"' } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1, '开发回合应落且只落一条')
    const row = rows[0]
    assert.equal(row.origin, 'auto')
    const tags = tagsOf(row)
    assert.ok(tags.includes('DSH插件'), `开发回合的对象面应是 DSH插件，实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('校验'), `npm test 应成为动作「校验」，实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('提交'), `git commit 应成为动作「提交」，实际 ${JSON.stringify(tags)}`)
    assertClean(tags, ['课件', '编写', 'PPT'], '开发回合')
    assert.ok(tags.length <= 6, '标签数量仍受 ≤6 上限约束')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 3) 文档回合 */

test('3) 文档回合：write .pptx + 意图含研学课 → PPT/课件 + 编写，主题 研学课', async () => {
  const h = makeHarness({ workspaceName: '备课资料' })
  try {
    h.writeSession('sess-doc', [
      { type: 'session', cwd: h.workspace },
      userText('把研学课第 3 课的课件整理成 PPT 交付'),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-doc', 1, [
      { name: 'write', args: { path: path.join(h.workspace, '第3课-研学课.pptx') } },
    ])

    const rows = h.visible()
    assert.equal(rows.length, 1, '文档回合应落一条')
    const tags = tagsOf(rows[0])
    for (const word of ['PPT', '课件', '编写']) {
      assert.ok(tags.includes(word), `文档回合的标签应含「${word}」，实际 ${JSON.stringify(tags)}`)
    }
    assert.ok(tags.includes('研学课'), `意图里的主题「研学课」应保留，实际 ${JSON.stringify(tags)}`)
    assertClean(tags, ['代码', 'Word'], '文档回合')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 4) 主题只认意图 */

test('4) 主题只认意图：命令里的 计划书/思政/研学课 不算，意图里有才产生', async () => {
  const h = makeHarness({ workspaceName: 'plain-workspace' })
  try {
    // 「计划书」不是内建词：按真实用户用法登记到临时库的 tag-registry.json。
    h.registerTags([{ name: '计划书', facet: 'topic', description: '计划书/方案文档。', aliases: [] }])

    const t1 = '整理这一轮输出'
    const t2 = '把计划书更新一下'
    const t3 = '给思政课补一页'
    const t4 = '把研学课的设计梳理一下'
    h.writeSession('sess-topic', [
      { type: 'session', cwd: h.workspace },
      userText(t1), assistantTurn(1),
      userText(t2), assistantTurn(2),
      userText(t3), assistantTurn(3),
      userText(t4),
    ])
    const recorder = h.recorder()
    // 第 1 回合：主题词只出现在命令正文里。
    await stopTurn(recorder, 'sess-topic', 1, [
      { name: 'pwsh', args: { command: `node -e "console.log('计划书 思政 研学课')"` } },
    ])
    await stopTurn(recorder, 'sess-topic', 2, [{ name: 'pwsh', args: { command: 'echo plan' } }])
    await stopTurn(recorder, 'sess-topic', 3, [{ name: 'pwsh', args: { command: 'echo thought' } }])
    await stopTurn(recorder, 'sess-topic', 4, [{ name: 'pwsh', args: { command: 'echo study' } }])

    const rows = h.visible()
    assert.equal(rows.length, 4, '四个有交付动作的回合各落一条')

    const commandOnly = rowByIntent(h, t1)
    assert.ok(commandOnly, '缺命令里的主题词回合')
    assertClean(tagsOf(commandOnly), TOPIC_TAGS, '命令里出现主题词但意图没有')
    assert.equal(tagsOf(commandOnly).length, 0, '纯命令回合没有动作信号，也不该凭空给主题')

    const byIntent = [
      [t2, '计划书'],
      [t3, '思政'],
      [t4, '研学课'],
    ]
    for (const [intent, expected] of byIntent) {
      const row = rowByIntent(h, intent)
      assert.ok(row, `缺意图「${intent}」的落库行`)
      const tags = tagsOf(row)
      assert.ok(tags.includes(expected), `意图里有「${expected}」才产生该主题标签，实际 ${JSON.stringify(tags)}`)
      for (const other of TOPIC_TAGS.filter((name) => name !== expected)) {
        assert.ok(!tags.includes(other), `意图「${intent}」不该产生主题「${other}」，实际 ${JSON.stringify(tags)}`)
      }
      // 意图里的「研学课」同时命中对象兜底规则（研学课 → 课件），这是对象面，
      // 不属于主题面串味；因此这里只锁「没有动作标签」，不要求主题标签唯一。
      const actionish = tags.filter((tag) => ACTION_TAGS.includes(tag))
      assert.deepEqual(actionish, [], `没有动作信号时不该出现动作标签，实际 ${JSON.stringify(tags)}`)
    }
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 5) 动作认命令 */

test('5) 纯问答式交付：意图里没有动作词，git commit/npm test 仍给出 提交/校验', async () => {
  const h = makeHarness()
  try {
    const intent = '解答一下这个报错的成因并给出结论'
    h.writeSession('sess-qa', [
      { type: 'session', cwd: h.workspace },
      userText(intent),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-qa', 1, [
      { name: 'pwsh', args: { command: 'npm test' } },
      { name: 'pwsh', args: { command: 'git commit -m "chore: 验证结论"' } },
    ])

    const row = rowByIntent(h, intent)
    assert.ok(row, '纯问答式交付回合仍应落一条（有命令交付动作）')
    const tags = tagsOf(row)
    assert.ok(tags.includes('校验'), `命令 npm test 应给动作「校验」，实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('提交'), `命令 git commit 应给动作「提交」，实际 ${JSON.stringify(tags)}`)
    assert.ok(!tags.includes('编写'), '没有写/改/交付工具时不该兜底「编写」')
    assertClean(tags, TOPIC_TAGS, '纯问答式交付回合')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 6) 手动记录不受影响 */

test('6) 手动记录（origin=manual）：给 context 就存给的，不给就不写', () => {
  const h = makeHarness()
  try {
    const withCtx = h.record.execute(
      { intent: '手动：核对标签写入', action: '改 a.md', outcome: 'success', context: ['代码', '编写'] },
      h.exec('sess-manual'),
    )
    assert.match(String(withCtx.id), /^ex_/u)
    const tagged = h.store().experiences.find((row) => row.id === withCtx.id)
    assert.ok(tagged, '手动记录应落库')
    assert.equal(tagged.origin, 'manual', '手动记录 origin 必须仍是 manual')
    assert.deepEqual(tagged.context, ['代码', '编写'], '手动给的 context 原样落盘，不被自动分面规则改写')
    assert.deepEqual(withCtx.tags, ['代码', '编写'], '回执 tags 等于落盘 context')

    const plain = h.record.execute(
      { intent: '手动：不带标签', action: '改 b.md', outcome: 'success' },
      h.exec('sess-manual'),
    )
    const bare = h.store().experiences.find((row) => row.id === plain.id)
    assert.deepEqual(bare.context, [], '手动不给 context 就不写标签')
    assert.equal(plain.tags, undefined, '手动不给预算标签时回执不该出现 tags')

    // 手动记录不会因为工作区是插件仓库就自动挂上 DSH插件。
    assert.deepEqual(bare.context, [])
    assert.ok(!h.visible().some((row) => row.origin === 'auto'), '纯手动调用不该产生自动记录行')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 7) 回执契约 */

test('7) 回执：engram_record 回执可解析，自动记录行的 type/tags 与落库一致', async () => {
  const h = makeHarness()
  try {
    const intent = '这一版改动可以收尾了'
    h.writeSession('sess-receipt', [
      { type: 'session', cwd: h.workspace },
      userText(intent),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-receipt', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'tools.js') } },
      { name: 'pwsh', args: { command: 'npm test' } },
      { name: 'pwsh', args: { command: 'git commit -m "chore: 收尾"' } },
    ])

    assert.equal(h.receipts.length, 1, '钩子应只发起一次 engram_record')
    const { args, receipt } = h.receipts[0]
    assert.equal(args.origin, 'auto', '钩子传给 engram_record 的 origin 必须是 auto')
    assert.equal(args.intent, intent, '自动记录的 intent 应是本回合真实用户消息')

    // 1) 回执本身可 JSON 往返。
    assert.deepEqual(JSON.parse(JSON.stringify(receipt)), receipt, '回执必须可 JSON 往返')

    // 2) 工具声明的渲染器输出的就是宿主/模型看到的那段 JSON 文本。
    assert.ok(h.record.output && typeof h.record.output.render === 'function', 'engram_record 应声明 output.render')
    const rendered = h.record.output.render({}, receipt)
    assert.equal(rendered.length, 1, '回执只渲染成一段文本')
    assert.deepEqual(JSON.parse(rendered[0].text), receipt, '渲染出来的 JSON 必须能解析回同一个对象')

    // 3) 字段不越界、公共必填字段仍在。
    const unknown = Object.keys(receipt).filter((key) => !RECEIPT_FIELDS.has(key))
    assert.deepEqual(unknown, [], `回执出现契约外字段：${unknown.join('、')}`)
    assert.ok(RECEIPT_ACTIONS.has(receipt.action), `回执 action 异常：${receipt.action}`)
    assert.ok(['pending', 'decided'].includes(receipt.verdict), `回执 verdict 异常：${receipt.verdict}`)
    assert.ok(Number.isInteger(receipt.hits) && receipt.hits >= 1, '回执 hits 应为正整数')
    assert.equal(receipt.typeWarning, undefined, '自动记录不应出现「补一次 typeName」的提示')

    // 4) 回执与落库一致（type/tags/count）。
    const rows = h.visible()
    assert.equal(rows.length, 1, '应只落一条自动记录')
    const row = rows[0]
    assert.equal(receipt.typeName, row.typeName, '回执 typeName 必须等于落库 typeName')
    assert.deepEqual(receipt.tags, tagsOf(row), '回执 tags 必须等于落库 context')
    assert.equal(receipt.count, rows.length, '回执 count 应与控制台可见条数一致')
    assert.ok(tagsOf(row).length > 0, '自动记录行必须自带标签')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 8) 幂等 */

test('8) 幂等：同一回合重复 turn-stopping（含钩子重放）仍只一条', async () => {
  const h = makeHarness()
  try {
    const intent = '整理并提交这次改动'
    h.writeSession('sess-idem', [
      { type: 'session', cwd: h.workspace },
      userText(intent),
      assistantTurn(1),
    ])
    const calls = [
      { name: 'edit', args: { path: path.join(h.workspace, 'kernel', 'auto-record.js') } },
      { name: 'pwsh', args: { command: 'git commit -m "chore: 幂等"' } },
    ]
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-idem', 1, calls)
    await stopTurn(recorder, 'sess-idem', 1, calls) // 宿主重复触发同一回合
    assert.equal(h.visible().length, 1, '同一回合重复 turn-stopping 只能落一条')

    // 钩子重放（进程重启 / 通知重发）：新 recorder 再报同一回合，也必须只是一条。
    const replay = h.recorder()
    await stopTurn(replay, 'sess-idem', 1, calls)
    const rows = h.visible().filter((row) => row.intent === intent)
    assert.equal(rows.length, 1, '钩子重放后仍然只能有一条可见记录')
    const tags = tagsOf(rows[0])
    assert.ok(tags.includes('DSH插件'), `重放不能把对象标签冲掉，实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('提交'), `重放不能把动作标签冲掉，实际 ${JSON.stringify(tags)}`)
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 9) 对象的另一来源：产物路径 */

test('9) 对象面来自产物路径：中性工作区写 .mjs → 代码（命令里的对象词不参与）', async () => {
  const h = makeHarness({ workspaceName: 'plain-workspace' })
  try {
    const intent = '整理这一轮输出'
    h.writeSession('sess-path', [
      { type: 'session', cwd: h.workspace },
      userText(intent),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-path', 1, [
      { name: 'edit', args: { path: path.join(h.workspace, 'scratch.mjs') } },
      { name: 'pwsh', args: { command: 'node --test kernel/tests/scratch.test.mjs' } },
    ])

    const row = rowByIntent(h, intent)
    assert.ok(row, '该回合应落一条')
    const tags = tagsOf(row)
    assert.ok(tags.includes('代码'), `产物是 .mjs 时应由产物路径给出对象「代码」，实际 ${JSON.stringify(tags)}`)
    assert.ok(tags.includes('校验'), `node --test 应给动作「校验」，实际 ${JSON.stringify(tags)}`)
    assertClean(tags, ['课件', 'PPT', 'Word', 'DSH插件'], '中性工作区产物路径回合')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 10) 编写兜底只在该出现时出现 */

test('10) 编写兜底：有真实动作信号（git push）时不再追加「编写」', async () => {
  const h = makeHarness({ workspaceName: 'plain-workspace' })
  try {
    const intent = '整理这一轮输出'
    h.writeSession('sess-fallback', [
      { type: 'session', cwd: h.workspace },
      userText(intent),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-fallback', 1, [
      { name: 'write', args: { path: path.join(h.workspace, 'notes.md') } },
      { name: 'pwsh', args: { command: 'git push origin main' } },
    ])

    const row = rowByIntent(h, intent)
    assert.ok(row, '该回合应落一条')
    assert.deepEqual(tagsOf(row), ['推送'], '有推送动作时不该再兜底「编写」')
  } finally {
    h.dispose()
  }
})

/* ---------------------------------------------------------------- 11) 动作面字面量边界（characterization，见报告 D1） */

test('11) 边界（characterization）：只打印动作词字面量的命令仍会被动作面命中（低，非本轮回归）', async () => {
  const h = makeHarness({ workspaceName: 'plain-workspace' })
  try {
    const intent = '整理这一轮输出'
    h.writeSession('sess-literal', [
      { type: 'session', cwd: h.workspace },
      userText(intent),
      assistantTurn(1),
    ])
    const recorder = h.recorder()
    await stopTurn(recorder, 'sess-literal', 1, [
      // 这条命令只把动作词当字符串打印，没有真的跑测试/推送。
      { name: 'pwsh', args: { command: `node -e "console.log('npm test 与 git push 都是别的回合的事')"` } },
    ])

    const row = rowByIntent(h, intent)
    assert.ok(row, '该回合应落一条（pwsh 是交付类工具）')
    // 锁定当前行为：动作面的正则扫的是整条命令正文，字面量也会命中。
    // 这不是 0.24.1 的对象面回归（对象面已经不读命令），而是动作面既有的边界，
    // 报告里作为 D1（低）记录，供 lead 决定是否收紧。
    assert.deepEqual(tagsOf(row), ['推送', '校验'], '复现 D1：动作词只出现在字符串字面量里也会给动作标签')
    assertClean(tagsOf(row), ['提交'], '该命令没有 git commit 字样，不应出现提交')
  } finally {
    h.dispose()
  }
})
