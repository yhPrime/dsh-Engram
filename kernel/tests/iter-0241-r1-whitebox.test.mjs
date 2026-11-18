/**
 * 0.24.1「标签来源分面」第 1 轮白盒迭代（独立测试，不改 kernel 源码）。
 *
 * 被测对象：kernel/auto-record.js 的 autoTagsOf / objectTextOf / actionTextOf 分面契约。
 * 覆盖角度（任务书 8 项）：
 *  1) 对象面不读命令正文（命令里的对象词不进对象标签；cwd/产物路径仍能给出对象）；
 *  2) 动作面读命令（git commit / git push / npm test / plugin_manager 只影响动作）；
 *  3) 动作词只认意图（命令字面量里的 校验/验收/编写/提交 不算动作）；
 *  4) 主题面只认意图（命令里的主题词—含用户覆盖登记的「计划书」—不产生主题标签）；
 *  5) 编写兜底（write/edit/present 无动作信号 → 编写；有动作时不重复给）；
 *  6) 顺序与上限（对象 → 动作 → 主题，≤6，去重）；
 *  7) 边界（intent 非字符串 / artifacts 含非字符串 / tools 含 null / emoji 与超长）；
 *  8) 词表覆盖（dataDir 有 tag-registry.json 时主题标签按覆盖生效；坏文件与撞内建名不破坏内建词表）。
 *
 * 另附 2 组「分面文本上限」characterization 用例：总上限 12000 / 意图裁 6000 时，
 * 超出的来源会被静默丢弃（见报告缺陷 D1，低）。这类极端输入不影响常见回合，
 * 因此测试锁定当前行为、不算失败，供 lead 决定是补文档还是收紧实现。
 *
 * 所有临时词表目录都建在 os.tmpdir() 下，绝不触碰真实经验库。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after, beforeEach } from 'node:test'

import { autoTagsOf, buildAutoRecord, clipByCodePoint } from '../auto-record.js'
import { facetOf, resetTagOverridesForTests } from '../tag-registry.js'

/** 中性工作区：不含任何对象词，避免 cwd 干扰断言。 */
const NEUTRAL = 'C:\\neutral\\ws'
const REPO_CWD = 'C:\\Users\\yh\\WorkDeepSeek\\插件\\dsh-Engram-dev'

const pwsh = (command) => ({ name: 'pwsh', args: { command } })
const write = (target) => ({ name: 'write', args: { path: target } })
const edit = (target) => ({ name: 'edit', args: { path: target } })
const present = (...targets) => ({ name: 'present', args: { files: targets.map((p) => ({ path: p })) } })

const tempDirs = []

/** 在 os.tmpdir() 下造一个带 tag-registry.json 的数据目录（写坏内容也算合法用例）。 */
function registryDir(entries, raw) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-iter0241-'))
  tempDirs.push(dir)
  const body = raw !== undefined ? raw : JSON.stringify({ version: 1, tags: entries })
  fs.writeFileSync(path.join(dir, 'tag-registry.json'), body, 'utf8')
  return dir
}

// 词表覆盖是模块级单例：每个用例开始前回到内建词表，避免用例间串味。
beforeEach(() => resetTagOverridesForTests())
after(() => {
  resetTagOverridesForTests()
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

/* ───────────────────────── 1) 对象面不读命令正文 ───────────────────────── */

test('对象面不读命令：命令里的 课件/PPT/Word/教案 字面量不进对象标签（0.24.0 事故回归）', () => {
  const tags = autoTagsOf({
    intent: '推送发布安装 0.24.1',
    process: '跑 git push origin main',
    artifacts: ['C:\\neutral\\ws\\RELEASES.md'],
    cwd: NEUTRAL,
    tools: [
      // 事故原型：脚本正文里带着对象词与动作词字面量。
      pwsh("node -e \"const t = ['课件', 'PPT', 'Word', '教案', '编写']; console.log(t)\""),
      pwsh('git push origin main'),
    ],
  })
  assert.deepEqual(tags, ['推送'], '命令正文里的对象词/编写字面量都不该成为标签')
  for (const word of ['课件', 'PPT', 'Word', '教案', '编写']) {
    assert.equal(tags.includes(word), false, `不该出现 ${word}`)
  }
})

test('对象面仍认 cwd 与产物路径：cwd 带课件目录 / 产物是 .pptx 时能给出对象', () => {
  // cwd 给出对象：课件目录 → 课件；命令里的 PPT/Word/教案 仍不算。
  const byCwd = autoTagsOf({
    intent: '推送发布安装',
    cwd: 'C:\\neutral\\课件\\第3课',
    tools: [pwsh('echo "PPT Word 教案"')],
  })
  assert.deepEqual(byCwd, ['课件', '推送'])

  // 产物路径给出对象：deck.pptx → PPT（别名命中）。
  const byArtifact = autoTagsOf({
    intent: '推送发布安装',
    cwd: NEUTRAL,
    artifacts: ['C:\\neutral\\ws\\deck.pptx'],
    tools: [pwsh('echo "课件 Word 教案"')],
  })
  assert.deepEqual(byArtifact, ['PPT', '推送'])

  // 过程摘要也不喂对象面：process 里的对象词不算。
  const byProcess = autoTagsOf({
    intent: '推送发布安装',
    process: '跑 echo 课件 PPT Word 教案',
    cwd: NEUTRAL,
    tools: [pwsh('echo ok')],
  })
  assert.deepEqual(byProcess, ['推送'])
})

test('对象面在真实写入路径下也成立：buildAutoRecord 的 context 只留插件对象与推送/提交', () => {
  const record = buildAutoRecord({
    sessionId: 'sess-0241',
    turn: 3,
    cwd: 'C:\\Users\\yh\\WorkDeepSeek\\插件',
    intent: '推送发布安装',
    tools: [
      pwsh("node -e \"console.log(\\\"tags: ['课件', '编写']\\\")\""),
      pwsh('git commit -m x; git push origin main'),
    ],
  })
  assert.ok(record)
  assert.deepEqual(record.context, ['DSH插件', '推送', '提交'], '计划书 §28.3 的回归口径')
})

/* ───────────────────────── 2) 动作面读命令 ───────────────────────── */

test('动作面读命令：git commit / git push / npm test 各自只给一个动作，不带对象', () => {
  const cases = [
    ['git commit -m "chore: x"', '提交'],
    ['git push origin main', '推送'],
    ['npm test', '校验'],
  ]
  for (const [command, expected] of cases) {
    const tags = autoTagsOf({ intent: '整理这一轮输出', process: '', cwd: NEUTRAL, tools: [pwsh(command)] })
    assert.deepEqual(tags, [expected], `${command} 应只给动作「${expected}」`)
  }
})

test('动作面读命令：plugin_manager 走真实工具名（过程摘要）就是注册，命令里出现也是注册', () => {
  // 真实路径：buildAutoRecord 会先 summarizeProcess，plugin_manager 出现在过程摘要里。
  const viaTool = buildAutoRecord({
    sessionId: 'sess-pm',
    turn: 1,
    cwd: NEUTRAL,
    intent: '把这个插件装上',
    tools: [{ name: 'plugin_manager', args: { action: 'list_plugins' } }],
  })
  assert.ok(viaTool)
  assert.deepEqual(viaTool.context, ['注册'])

  // 命令形态：结构化信号只落在动作面。
  const viaCommand = autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [pwsh('node cli.js plugin_manager list')] })
  assert.deepEqual(viaCommand, ['注册'])
})

test('动作面不越界：命令只证明动作，不因此给对象（代码/DSH插件）', () => {
  const tags = autoTagsOf({
    intent: '整理这一轮输出',
    process: '',
    cwd: NEUTRAL,
    tools: [pwsh('node --test kernel/tests/auto-record.test.mjs')],
  })
  assert.deepEqual(tags, ['校验'], '只该有动作「校验」，对象词不该从命令里长出来')
})

/* ───────────────────────── 3) 动作词只认意图 ───────────────────────── */

test('动作词只认意图：命令字面量里的 校验/验收/编写/提交 不因字符串出现而入标签', () => {
  const tags = autoTagsOf({
    intent: '整理这一轮输出',
    process: '跑 echo "校验 验收 编写 提交"',
    cwd: NEUTRAL,
    tools: [pwsh('echo "校验 验收 编写 提交"')],
  })
  assert.deepEqual(tags, [], '命令只是打印这些词，不是这一轮做的动作')

  // 同一批词放进用户意图就算动作。
  const byIntent = autoTagsOf({ intent: '这次要校验并验收', cwd: NEUTRAL, tools: [pwsh('echo hi')] })
  assert.deepEqual(byIntent, ['校验', '验收'])
})

test('动作词只认意图：命令里带 write/edit 路径字面量也不产生额外动作', () => {
  const tags = autoTagsOf({
    intent: '整理这一轮输出',
    process: '',
    cwd: NEUTRAL,
    tools: [pwsh('Write-Output "edit C:\\ws\\a.js; write b.md; present c.pptx"')],
  })
  assert.deepEqual(tags, [], '纯命令回合、无结构化动作信号时不给动作标签')
})

/* ───────────────────────── 4) 主题面只认意图 ───────────────────────── */

test('主题面只认意图：命令里的主题词（思政/研学课/史实核校）不产生主题标签', () => {
  const tags = autoTagsOf({
    intent: '整理这一轮输出',
    process: '',
    cwd: NEUTRAL,
    tools: [pwsh('echo "思政 研学课 史实核校 互动推演"')],
  })
  assert.deepEqual(tags, [])

  // 同一个主题词放进意图就生效（思政不触发 OBJECT_RULES，便于单独看主题面）。
  const byIntent = autoTagsOf({ intent: '给思政课补一页', cwd: NEUTRAL, tools: [pwsh('echo hi')] })
  assert.deepEqual(byIntent, ['思政'])
})

test('主题面只认意图：用户覆盖登记的「计划书」也只由意图触发', () => {
  const dir = registryDir([{ name: '计划书', facet: 'topic', description: '计划书/方案文档。', aliases: [] }])

  const byIntent = autoTagsOf({
    intent: '把计划书更新一下，顺便跑一遍检查',
    cwd: NEUTRAL,
    dataDir: dir,
    tools: [pwsh('npm test')],
  })
  assert.deepEqual(byIntent, ['校验', '计划书'], '动作在前、主题在后')

  const byCommand = autoTagsOf({
    intent: '整理这一轮输出',
    cwd: NEUTRAL,
    dataDir: dir,
    tools: [pwsh('echo "计划书"')],
  })
  assert.deepEqual(byCommand, [], '命令里出现「计划书」不该给主题标签')
})

/* ───────────────────────── 5) 编写兜底 ───────────────────────── */

test('编写兜底：write/edit/present 且无任何动作信号 → 编写（三个工具只给一个）', () => {
  assert.deepEqual(autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [write('a.md')] }), ['编写'])
  assert.deepEqual(autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [edit('a.md')] }), ['编写'])
  assert.deepEqual(autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [present('a.md')] }), ['编写'])
  assert.deepEqual(
    autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [write('a.md'), edit('b.md'), present('c.md')] }),
    ['编写'],
    '三个产出工具也只给一个「编写」',
  )
})

test('编写兜底不越界：有命令动作或意图动作时不重复给「编写」', () => {
  const withPush = autoTagsOf({
    intent: '整理这一轮输出',
    process: '',
    cwd: NEUTRAL,
    tools: [write('a.md'), pwsh('git push')],
  })
  assert.deepEqual(withPush, ['推送'], '有推送就不再兜底编写')

  const withIntentAction = autoTagsOf({
    intent: '提交这一版',
    cwd: NEUTRAL,
    tools: [write('a.md')],
  })
  assert.deepEqual(withIntentAction, ['提交'], '意图里的动作也算动作面，不再兜底编写')
})

test('编写兜底在真实记录路径生效：present 交付 .pptx → PPT + 编写', () => {
  const record = buildAutoRecord({
    sessionId: 'sess-present',
    turn: 2,
    cwd: NEUTRAL,
    intent: '交付这一版课件',
    tools: [present('C:\\neutral\\ws\\课件\\第3课.pptx')],
  })
  assert.ok(record)
  assert.deepEqual(record.context, ['PPT', '课件', '编写'])
  assert.deepEqual(record.artifacts, ['C:\\neutral\\ws\\课件\\第3课.pptx'])
})

/* ───────────────────────── 6) 顺序与上限 ───────────────────────── */

test('顺序与上限：对象 → 动作 → 主题，最多 6 个，不重复', () => {
  const order = autoTagsOf({
    intent: '把课件整理成 PPT，做完提交推送，这个属于研学课场景',
    cwd: NEUTRAL,
    tools: [pwsh('npm test')],
  })
  assert.deepEqual(order, ['PPT', '课件', '提交', '推送', '研学课'], '对象最前、动作居中、主题最后')
  assert.equal(order.length <= 6, true)

  // 塞满：对象 2 + 动作 2 + 主题 2 = 6，正好到上限。
  const full = autoTagsOf({
    intent: 'PPT 课件 提交 推送 研学课 思政',
    cwd: NEUTRAL,
    tools: [write('a.md')],
  })
  assert.equal(full.length, 6)
  assert.deepEqual(full, ['PPT', '课件', '提交', '推送', '研学课', '思政'])
  assert.equal(new Set(full.map((tag) => tag.toLowerCase())).size, full.length, '不允许重复标签')

  // 同名词重复出现（意图里敲三遍、命令里跑三遍）只留一个。
  const deduped = autoTagsOf({
    intent: '提交 提交 推送',
    cwd: NEUTRAL,
    tools: [pwsh('git commit -m x; git push; git commit -m y')],
  })
  assert.deepEqual(deduped, ['提交', '推送'])
})

/* ───────────────────────── 7) 边界 ───────────────────────── */

test('边界：intent 非字符串（数字/对象/null/undefined）不崩、不臆造标签', () => {
  for (const intent of [42, 0, { a: 1 }, null, undefined, ['推送发布']]) {
    const tags = autoTagsOf({ intent, cwd: NEUTRAL, tools: [pwsh('git push')] })
    assert.deepEqual(tags, ['推送'], `intent=${JSON.stringify(intent)} 时只该按命令给推送`)
  }
  assert.deepEqual(autoTagsOf(), [], '完全不传参也不能崩')
  assert.deepEqual(autoTagsOf({ intent: '', process: '', artifacts: [], cwd: '', tools: [] }), [])
})

test('边界：artifacts 含非字符串 / tools 含 null 与非对象不崩，也不从坏值里凑标签', () => {
  const tags = autoTagsOf({
    intent: '推送发布',
    cwd: NEUTRAL,
    artifacts: [null, 5, { path: '课件' }, ['x'], 'C:\\neutral\\ws\\deck.pptx'],
    tools: [null, 'pwsh', { name: null }, { name: 'pwsh' }, { name: 'pwsh', args: null }, { name: 'pwsh', args: { command: 123 } }],
  })
  assert.deepEqual(tags, ['PPT', '推送'], '只有字符串产物路径算数，坏工具项被跳过')

  // artifacts 不是数组也不崩。
  const notArray = autoTagsOf({ intent: '推送发布', cwd: NEUTRAL, artifacts: 'C:\\neutral\\ws\\deck.pptx' })
  assert.deepEqual(notArray, ['推送'], '非数组 artifacts 不参与对象面')

  // tools 含 null 时编写兜底不崩。
  assert.deepEqual(autoTagsOf({ intent: '整理这一轮输出', cwd: NEUTRAL, tools: [null, write('a.md')] }), ['编写'])
})

test('边界：命令含 emoji 与超长时按 2000 码点安全截断，不劈代理对、不崩', () => {
  // 截断函数本身：刀口落在代理对高位时退一格（结果里不能有孤立代理项）。
  const clipped = clipByCodePoint(`${'a'.repeat(1999)}😀`, 2000)
  assert.equal(clipped.length, 1999)
  const last = clipped.charCodeAt(clipped.length - 1)
  assert.equal(last >= 0xd800 && last <= 0xdbff, false, '不能以代理对高位结尾')

  // 1500 个 emoji（3000 码元）+ git push：命令被截到 2000 码元，尾部信号不在窗口内。
  const emoji = autoTagsOf({
    intent: '整理这一轮输出',
    process: '',
    cwd: NEUTRAL,
    tools: [pwsh(`${'😀'.repeat(1500)} git push`)],
  })
  assert.deepEqual(emoji, [], '超窗口的 push 不该被认出来（也不该崩）')

  // 动作信号在 2000 码元窗口内 → 正常认出。
  assert.deepEqual(
    autoTagsOf({ intent: '整理这一轮输出', process: '', cwd: NEUTRAL, tools: [pwsh(`${'z'.repeat(1990)} git push`)] }),
    ['推送'],
  )
  // 信号被截断到窗口外 → 认不出（记录当前 2000 码元截断口径）。
  assert.deepEqual(
    autoTagsOf({ intent: '整理这一轮输出', process: '', cwd: NEUTRAL, tools: [pwsh(`${'z'.repeat(2000)} git push`)] }),
    [],
  )

  // 超长意图（含 emoji）不崩，标签按前段词面推出。
  const hugeIntent = `${'😀'.repeat(3000)} 推送发布`
  assert.deepEqual(autoTagsOf({ intent: hugeIntent, cwd: NEUTRAL, tools: [pwsh('echo hi')] }), [])
})

/* ───── 分面文本总上限（characterization：见报告缺陷 D1，低，不影响常见回合） ───── */

test('分面文本上限：命令总量超 12000 码元后，后续命令的动作信号不再被读', () => {
  const filler = `echo ${'y'.repeat(1995)}` // 单条正好 2000 码元
  const pushLast = 'cd C:\\very\\long\\path\\to\\workspace; git push'

  // 5 条填充 + push：约 10022 码元，未到上限 → push 可见。
  const under = [...Array(5)].map(() => pwsh(filler)).concat(pwsh(pushLast))
  assert.deepEqual(autoTagsOf({ intent: '整理这一轮输出', process: '', cwd: NEUTRAL, tools: under }), ['推送'])

  // 6 条填充 + push：约 12031 码元，第 7 条命令被整条挤出 12000 窗口 → 推送丢失。
  const over = [...Array(6)].map(() => pwsh(filler)).concat(pwsh(pushLast))
  assert.deepEqual(autoTagsOf({ intent: '整理这一轮输出', process: '', cwd: NEUTRAL, tools: over }), [], 'D1 复现：尾部动作信号被静默丢弃')
})

test('分面文本上限：超长意图占满 12000 后，产物路径与命令信号同时失效', () => {
  const tags = autoTagsOf({
    intent: 'x'.repeat(13000),
    cwd: NEUTRAL,
    artifacts: ['C:\\neutral\\ws\\deck.pptx'],
    tools: [pwsh('npm test')],
  })
  assert.deepEqual(tags, [], 'D1 复现：一次粘贴长文本的极端回合会一个标签都不带')
})

test('分面文本上限：意图 6000 与对象面 12000 的口径不对称，7000 字处的对象词认得、主题/动作词已丢', () => {
  const tail = 'x'.repeat(7000)
  // 对象面读原始意图（上限 12000）→ 7000 字后的 PPT 仍能命中。
  assert.deepEqual(autoTagsOf({ intent: `${tail} PPT`, cwd: NEUTRAL, tools: [pwsh('echo hi')] }), ['PPT'])
  // 动作/主题面只读裁剪到 6000 的 intentText → 同一位置的思政/推送词已不可见。
  assert.deepEqual(autoTagsOf({ intent: `${tail} 思政`, cwd: NEUTRAL, tools: [pwsh('echo hi')] }), [])
  assert.deepEqual(autoTagsOf({ intent: `${tail} 推送`, cwd: NEUTRAL, tools: [pwsh('echo hi')] }), [])
  // 6000 以内同一批词照常生效，说明丢失是裁剪边界而不是词表问题。
  const inside = 'x'.repeat(5900)
  assert.deepEqual(autoTagsOf({ intent: `${inside} 思政`, cwd: NEUTRAL, tools: [pwsh('echo hi')] }), ['思政'])
})

/* ───────────────────────── 8) 词表覆盖 ───────────────────────── */

test('词表覆盖：dataDir 的 tag-registry.json 让主题标签按覆盖生效，且不伤内建词表', () => {
  const dir = registryDir([{ name: '计划书', facet: 'topic', description: '计划书这类产出。', aliases: [] }])

  const record = buildAutoRecord({
    sessionId: 'sess-plan',
    turn: 1,
    cwd: NEUTRAL,
    intent: '把计划书更新一下',
    dataDir: dir,
    tools: [edit('C:\\neutral\\ws\\计划书.md')],
  })
  assert.ok(record)
  assert.deepEqual(record.context, ['编写', '计划书'], '覆盖的主题词要随 dataDir 一路传到 buildAutoRecord')

  // 内建词表仍在（覆盖只追加，不改内建面）。
  assert.deepEqual(autoTagsOf({ intent: '给课件补一页', cwd: NEUTRAL, dataDir: dir, tools: [pwsh('echo hi')] }), ['课件'])
  assert.equal(facetOf('课件'), 'object')
})

test('词表覆盖：坏文件按内建词表算，同名撞内建名不夺走内建面，新对象词可用', () => {
  // 坏 JSON：读坏不拖垮标签推导。
  const broken = registryDir([], '{ not json')
  assert.deepEqual(autoTagsOf({ intent: '给课件补一页', cwd: NEUTRAL, dataDir: broken, tools: [pwsh('echo hi')] }), ['课件'])
  assert.deepEqual(autoTagsOf({ intent: '把计划书更新一下', cwd: NEUTRAL, dataDir: broken, tools: [pwsh('echo hi')] }), [])

  // 撞内建名：用户想把「课件」登记成主题面，但不能改内建面。
  const clash = registryDir([{ name: '课件', facet: 'topic' }])
  assert.equal(facetOf('课件'), 'object', '内建面优先')
  assert.deepEqual(autoTagsOf({ intent: '给课件补一页', cwd: NEUTRAL, dataDir: clash, tools: [pwsh('echo hi')] }), ['课件'])

  // 用户新增的对象词（词表外自由标签不造，覆盖登记后才收）。
  const custom = registryDir([{ name: '复盘', facet: 'object', aliases: [] }])
  assert.deepEqual(autoTagsOf({ intent: '做一次复盘', cwd: NEUTRAL, dataDir: custom, tools: [pwsh('echo hi')] }), ['复盘'])
  // 覆盖是模块级单例：先回到内建词表再验证「没登记就不收」。
  resetTagOverridesForTests()
  assert.deepEqual(autoTagsOf({ intent: '做一次复盘', cwd: NEUTRAL, tools: [pwsh('echo hi')] }), [], '没有覆盖登记时该词不入标签')
})
