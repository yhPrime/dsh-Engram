/**
 * 0.24.1「标签来源分面」第 3 轮 · 模拟真实使用（独立测试，不改 kernel 源码）
 *
 * 目的：用「真有人在用」的形状跑一遍 0.24.1 的自动记录，重点看分面修复在真实会话里站不站得住：
 *  - 真实库（~/.exp）只读复制到 os.tmpdir()：manifest.json + buckets/ + tag-registry.json，
 *    源目录一个字节都不写（manifest.json 的 sha256 前后一致是硬断言）；
 *  - 会话文件按真实 DSH v4 形状写：首事件 {type:'session', cwd}；user/message 的
 *    data.content[{type:'text'}]；assistant/message 带 data.turn；tool/call 带
 *    data.turn/name/arguments；turn/end；宿主同款 session.v4.jsonl.zstd（无 zstd 时退回 .jsonl）；
 *  - 一个 recorder 贯穿 6 个会话、24 个回合：
 *      开发交付 5 / 文档交付 4 / 数据整理 4（污染型）/ 发布 4 / 只读排查 3 / 宿主注入开头 4；
 *  - 写入只经 createTools 的 engram_record；观察只经 readStore / visibleExperiences / engram_recall
 *    与 manifest.json + buckets/*.jsonl 的公开文件格式。
 *
 * 断言口径（派单 §4）：
 *  a) 污染型回合（数据整理）新增行的对象标签只能是「代码」，不得出现 课件/PPT/Word/教案 等；
 *  b) 新增可见行：未分类 = 0、无标签 = 0；每条至少一个对象面 + 一个动作面；
 *  c) 抽查 3 条新增行，用它的标签词做 engram_recall 的 intent 能召回自己；
 *     召回不到按「已知缺口」跳过该断言（0.24.0 的 pending 新行 top-8 问题未修）；
 *  d) 库规模自洽：manifest 声明条数 = 分片解析条数 = readStore 条数；基线 + 新增 = 写入后；
 *     真实库 manifest.json 的 sha256 前后一致；
 *  e) 每回合平均写入耗时只报数，不设阈值。
 *
 * Run: node --test kernel/tests/iter-0241-r3-realuse.test.mjs
 */
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'
import zlib from 'node:zlib'

import { createAutoRecorder } from '../auto-record.js'
import { createTools } from '../engine.js'
import { readStore, visibleExperiences } from '../store.js'
import { ensureTagOverrides, facetOf } from '../tag-registry.js'

/* ---------------------------------------------------------------- 常量与口径 */

const REAL_EXP_DIR = String(process.env.ENGRAM_REAL_EXP_DIR || '').trim()
  || path.join(os.homedir(), 'WorkDeepSeek', '.exp')
/** 只复制这三样：分片库的事实源 + 标签词表覆盖。 */
const COPY_ENTRIES = new Set(['manifest.json', 'buckets', 'tag-registry.json'])
/** 宿主注入文本前缀：它们绝不能成为自动记录的 intent。 */
const NOISE_PREFIXES = [
  '<system-reminder>',
  'system-reminder',
  '[MNEMON]',
  'MNEMON RUNTIME MEMORY SNAPSHOT',
  'MNEMON VIEW TOOLS',
  'background job ',
  'Time sampled while preparing',
]
/** 污染型回合里作为「脚本字面量」出现、但绝不能成为对象标签的词。 */
const POLLUTION_WORDS = ['课件', 'PPT', 'Word', '教案', 'Excel', 'WPS', '任务卡', '版式', '插页']
const DEV_CWD = 'C:\\Users\\yh\\WorkDeepSeek\\插件\\dsh-Engram-dev'
const OFFICE_CWD = 'C:\\Users\\yh\\WorkDeepSeek\\基地课件'
const DATA_CWD = 'C:\\Users\\yh\\WorkDeepSeek\\数据整理'
const ZSTD_READY = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function'
const SESSION_FILE = ZSTD_READY ? 'session.v4.jsonl.zstd' : 'session.v4.jsonl'

/* ---------------------------------------------------------------- 小工具 */

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** 真实库的只读指纹（manifest + 全部 buckets + tag-registry）。 */
function hashRealLibrary() {
  const hash = createHash('sha256')
  hash.update(sha256File(path.join(REAL_EXP_DIR, 'manifest.json')))
  const bucketDir = path.join(REAL_EXP_DIR, 'buckets')
  for (const name of fs.readdirSync(bucketDir).filter((item) => item.endsWith('.jsonl')).sort()) {
    hash.update(name)
    hash.update(sha256File(path.join(bucketDir, name)))
  }
  hash.update(sha256File(path.join(REAL_EXP_DIR, 'tag-registry.json')))
  return hash.digest('hex')
}

/**
 * manifest 声明条数 vs 分片实际条数（直接读公开文件格式，避开 readStore 的自愈重写）。
 * 这样「写入把条数写丢」不会被下一次读时的 manifest 重建掩盖。
 */
function shardStats(dataDir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
  const declared = (Array.isArray(manifest.buckets) ? manifest.buckets : [])
    .reduce((sum, bucket) => sum + (Number(bucket && bucket.count) || 0), 0)
  const bucketDir = path.join(dataDir, 'buckets')
  let parsed = 0
  let bad = 0
  const ids = new Set()
  if (fs.existsSync(bucketDir)) {
    for (const name of fs.readdirSync(bucketDir).filter((item) => item.endsWith('.jsonl')).sort()) {
      for (const line of fs.readFileSync(path.join(bucketDir, name), 'utf8').split(/\r?\n/u)) {
        if (line.trim() === '') continue
        try {
          const row = JSON.parse(line)
          parsed += 1
          if (row && typeof row.id === 'string') ids.add(row.id)
        } catch {
          bad += 1
        }
      }
    }
  }
  return { manifest, declared, parsed, bad, unique: ids.size }
}

/** 真实 DSH 的工作区目录名：C:\Users\a\插件 → --C-Users-a-~63D2~4EF6--。 */
function workspaceDirName(cwd) {
  const drive = /^([A-Za-z]):[\\/]/u.exec(cwd)
  const rest = drive === null ? cwd : cwd.slice(drive[0].length)
  const prefixed = drive === null ? rest : `${drive[1]}-${rest}`
  const encoded = prefixed
    .replace(/[\\/:]/gu, '-')
    .replace(/[^\x20-\x7E]/gu, (char) => `~${char.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}`)
  return `--${encoded}--`
}

function tagsOf(row) {
  return Array.isArray(row && row.context) ? row.context : []
}

function avgOf(numbers) {
  return numbers.length === 0 ? 0 : numbers.reduce((sum, value) => sum + value, 0) / numbers.length
}

function round2(value) {
  return Math.round(value * 100) / 100
}

/* ---------------------------------------------------------------- 会话驱动 */

/**
 * 真实 DSH v4 会话夹具：
 *  - 首事件 {type:'session', version:4, id, cwd}；
 *  - 每回合 turn/start → （噪声 user/message）→ 真实 user/message → assistant/message
 *    → tool/call* → turn/end；
 *  - 文件按宿主落盘方式写成 session.v4.jsonl.zstd（整包压缩；每回合重写，等价于宿主刷盘后的内容）。
 */
function createSessionHost(sessionsRoot) {
  const sessions = new Map()

  function flush(session) {
    const text = session.events.map((event) => JSON.stringify(event)).join('\n') + '\n'
    const data = ZSTD_READY ? zlib.zstdCompressSync(Buffer.from(text, 'utf8')) : Buffer.from(text, 'utf8')
    fs.writeFileSync(path.join(session.dir, SESSION_FILE), data)
  }

  function push(session, type, data) {
    const event = { type, seq: session.seq, time: Date.now() }
    session.seq += 1
    if (data !== undefined) event.data = data
    session.events.push(event)
  }

  function userMessage(session, text) {
    push(session, 'user/message', {
      content: [{ type: 'text', text }],
      source: { kind: 'user' },
      role: 'user',
      id: `msg-${randomUUID()}`,
    })
  }

  function assistantMessage(session, turn, calls) {
    push(session, 'assistant/message', {
      turn,
      step: 1,
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: `第 ${turn} 回合的处理说明（夹具）` },
          ...calls.map((call, index) => ({
            type: 'tool-call',
            id: `call_${turn}_${index}`,
            name: call.name,
            arguments: JSON.stringify(call.args || {}),
          })),
        ],
      },
    })
    calls.forEach((call, index) => {
      push(session, 'tool/call', {
        turn,
        step: 1,
        callId: `call_${turn}_${index}`,
        name: call.name,
        arguments: JSON.stringify(call.args || {}),
      })
    })
  }

  return {
    open(cwd) {
      const id = `session-${randomUUID()}`
      const dir = path.join(sessionsRoot, workspaceDirName(cwd), id)
      fs.mkdirSync(dir, { recursive: true })
      const session = {
        id,
        cwd,
        dir,
        seq: 0,
        events: [{
          type: 'session',
          version: 4,
          id,
          createdAt: Date.now(),
          cwd,
          isSeeded: false,
          delegationDepth: 0,
          agentPreset: 'standard',
        }],
      }
      sessions.set(id, session)
      flush(session)
      return session
    },
    push,
    userMessage,
    assistantMessage,
    flush,
    all: () => [...sessions.values()],
  }
}

/* ---------------------------------------------------------------- 场景数据 */

const TOOL = {
  edit: (target) => ({ name: 'edit', args: { path: target } }),
  write: (target) => ({ name: 'write', args: { path: target } }),
  read: (target) => ({ name: 'read', args: { path: target } }),
  grep: (pattern) => ({ name: 'grep', args: { pattern } }),
  glob: (pattern) => ({ name: 'glob', args: { pattern } }),
  pwsh: (command) => ({ name: 'pwsh', args: { command } }),
  present: (...files) => ({ name: 'present', args: { files: files.map((file) => ({ path: file, description: '交付产物' })) } }),
  plugin: (action, target) => ({ name: 'plugin_manager', args: { action, target } }),
}

const DEV_TOOLS = (target) => [
  TOOL.edit(target),
  TOOL.pwsh('npm test'),
  TOOL.pwsh('git add -A && git commit -m "feat: 0.24.1 分面修复"'),
  TOOL.pwsh('git push origin main'),
]

/**
 * 6 类真实场景 × 24 回合。
 *  - 数据整理 4 回合是「污染型」：pwsh 命令里带 课件/PPT/Word/教案 字面量，
 *    但意图/产物/工作区都不涉及它们，新增对象标签必须只有「代码」；
 *  - 宿主注入开头：噪声 user/message 排在真实消息前面。
 */
function scenarioSpecs() {
  return [
    {
      key: 'dev',
      name: '开发交付',
      cwd: DEV_CWD,
      turns: [
        { user: '把标签来源分面的回归用例补上，跑完测试就提交推送', calls: DEV_TOOLS(path.join(DEV_CWD, 'kernel', 'auto-record.js')) },
        {
          user: '把自动记录的对象面规则和词表对齐',
          calls: [
            TOOL.edit(path.join(DEV_CWD, 'kernel', 'tag-registry.js')),
            TOOL.pwsh('npm test'),
            TOOL.pwsh('git commit -m "fix: 对象面规则"'),
          ],
        },
        {
          user: '补上计划书里说的主题面只认意图',
          calls: [
            TOOL.edit(path.join(DEV_CWD, 'kernel', 'auto-record.js')),
            TOOL.pwsh('node --test kernel/tests/auto-record.test.mjs'),
            TOOL.pwsh('git push origin main'),
          ],
        },
        {
          user: '跑一遍自动记录的全量回归，顺便补注释',
          calls: [
            TOOL.edit(path.join(DEV_CWD, 'kernel', 'auto-record.js')),
            TOOL.pwsh('npm test'),
          ],
        },
        {
          user: '把分面用例整理进测试并提交',
          calls: [
            TOOL.edit(path.join(DEV_CWD, 'kernel', 'tests', 'iter-0241-r3-realuse.test.mjs')),
            TOOL.pwsh('npm test'),
            TOOL.pwsh('git commit -m "test: R3 真实使用"'),
            TOOL.pwsh('git push origin main'),
          ],
        },
      ],
    },
    {
      key: 'doc',
      name: '文档交付',
      cwd: OFFICE_CWD,
      turns: [
        {
          user: '把研学课第 3 课 PPT 的过渡页补齐，Word 教案也顺一下',
          calls: [
            TOOL.write(path.join(OFFICE_CWD, '研学课-第3课.pptx')),
            TOOL.write(path.join(OFFICE_CWD, '教案-第3课.docx')),
            TOOL.present(path.join(OFFICE_CWD, '研学课-第3课.pptx')),
          ],
        },
        {
          user: '给四渡赤水课件加一页地图讲解，Word 讲义一起改',
          calls: [
            TOOL.write(path.join(OFFICE_CWD, '四渡赤水-课件.pptx')),
            TOOL.write(path.join(OFFICE_CWD, '四渡赤水-讲义.docx')),
            TOOL.present(path.join(OFFICE_CWD, '四渡赤水-课件.pptx'), path.join(OFFICE_CWD, '四渡赤水-讲义.docx')),
          ],
        },
        {
          user: '把家长会 PPT 的版式统一，通知也改成 Word',
          calls: [
            TOOL.write(path.join(OFFICE_CWD, '家长会.pptx')),
            TOOL.write(path.join(OFFICE_CWD, '家长会通知.docx')),
          ],
        },
        {
          user: '把结课报告的 PPT 收尾，导出就交付这一版',
          calls: [
            TOOL.write(path.join(OFFICE_CWD, '结课报告.pptx')),
            TOOL.present(path.join(OFFICE_CWD, '结课报告.pptx')),
          ],
        },
      ],
    },
    {
      key: 'data',
      name: '数据整理（污染型）',
      cwd: DATA_CWD,
      turns: [
        {
          user: '把本轮的标签映射表整理一下，旧词归并到新词表',
          calls: [
            TOOL.edit(path.join(DATA_CWD, 'migrate-mapping.mjs')),
            // 脚本正文里的对象词只是数据字面量，不是这一轮做的事。
            TOOL.pwsh('node -e "const map={\'课件\':\'研学\',\'PPT\':\'演示\',\'Word\':\'讲义\',\'教案\':\'方案\'};require(\'fs\').writeFileSync(\'mapping.json\',JSON.stringify(map))"'),
          ],
        },
        {
          user: '把映射里的历史别名统一成规范词，整理完写回',
          calls: [
            TOOL.edit(path.join(DATA_CWD, 'normalize-alias.mjs')),
            TOOL.pwsh('node tools/normalize-alias.mjs --field 课件 --to 研学 --also PPT'),
          ],
        },
        {
          user: '整理这批数据的去重映射，把重复项合并掉',
          calls: [
            TOOL.edit(path.join(DATA_CWD, 'dedupe-mapping.mjs')),
            TOOL.pwsh('node -e "const m={\'教案\':\'方案\',\'PPT\':\'演示\'};console.log(Object.keys(m).length)"'),
          ],
        },
        {
          user: '把映射整理完做一次校验，确认没有冲突',
          calls: [
            TOOL.edit(path.join(DATA_CWD, 'check-mapping.mjs')),
            TOOL.pwsh('node tools/check-mapping.mjs --expect 课件,PPT'),
          ],
        },
      ],
    },
    {
      key: 'release',
      name: '发布',
      cwd: DEV_CWD,
      turns: [
        {
          user: '把 0.24.1 打包发布到插件仓，再装回本机',
          calls: [
            TOOL.pwsh('npm pack'),
            TOOL.plugin('install_bundle', 'dsh-engram@0.24.1'),
            TOOL.pwsh('git push origin main'),
          ],
        },
        {
          user: '把打好的包发到插件仓',
          calls: [
            TOOL.pwsh('npm pack'),
            TOOL.plugin('install_bundle', 'dsh-engram@0.24.1'),
            TOOL.pwsh('git push origin main'),
          ],
        },
        {
          user: '本机插件升级到 0.24.1，旧版先卸掉',
          calls: [
            TOOL.plugin('remove_bundle', 'dsh-engram@0.24.0'),
            TOOL.plugin('install_bundle', 'dsh-engram@0.24.1'),
            TOOL.pwsh('git push origin main'),
          ],
        },
        {
          user: '打包后把发布信息推到远端仓库',
          calls: [
            TOOL.pwsh('npm pack'),
            TOOL.pwsh('git push origin main'),
            TOOL.plugin('install_bundle', 'dsh-engram@0.24.1'),
          ],
        },
      ],
    },
    {
      key: 'read',
      name: '只读排查',
      cwd: DEV_CWD,
      turns: [
        { user: '帮我读一下插件应用日志里的报错', calls: [TOOL.read('plugin-apply.log'), TOOL.grep('error')] },
        { user: '搜一下仓库里还有哪些地方在用 routedCluster', calls: [TOOL.grep('routedCluster'), TOOL.read(path.join(DEV_CWD, 'kernel', 'tools.js'))] },
        { user: '看看会话文件里 turn 是怎么写的', calls: [TOOL.glob('session.v4.jsonl*'), TOOL.read('session.v4.jsonl')] },
      ],
    },
    {
      key: 'injection',
      name: '宿主注入开头',
      cwd: DEV_CWD,
      turns: [
        {
          noise: '<system-reminder>\nThe following information describes your current session. It replaces earlier versions of this context.',
          user: '把脏意图过滤的回归用例补上，跑测试后提交推送',
          calls: DEV_TOOLS(path.join(DEV_CWD, 'kernel', 'auto-record.js')),
        },
        {
          noise: '[MNEMON] Search Documents for substantial project records; do not cache retrieved evidence.',
          user: '把自动记录钩子的注释更新一下，提交推送',
          calls: DEV_TOOLS(path.join(DEV_CWD, 'kernel', 'auto-record.js')),
        },
        {
          noise: 'background job pwsh-r3abc (pwsh: npm test) finished [status: completed]',
          user: '把 0.24.1 的发布记录写进计划书',
          calls: [
            TOOL.edit(path.join(DEV_CWD, 'docs', '计划书', '计划书-标签分类与召回治理-2026-11-14.md')),
            TOOL.pwsh('npm test'),
            TOOL.pwsh('git commit -m "docs: 0.24.1 发布记录"'),
            TOOL.pwsh('git push origin main'),
          ],
        },
        {
          noise: 'Time sampled while preparing turn 4, step 1: 2026-11-18T09:20:38+08:00[Asia/Shanghai]',
          user: '修一下 git-sync 的推送重试，跑测试后提交推送',
          calls: DEV_TOOLS(path.join(DEV_CWD, 'kernel', 'git-sync.js')),
        },
      ],
    },
  ]
}

/* ---------------------------------------------------------------- 主流程 */

async function setupAndDrive() {
  assert.ok(fs.existsSync(path.join(REAL_EXP_DIR, 'manifest.json')),
    `找不到真实经验库：${REAL_EXP_DIR}（可用 ENGRAM_REAL_EXP_DIR 指定）`)
  assert.ok(fs.existsSync(path.join(REAL_EXP_DIR, 'buckets')), `真实经验库缺少 buckets/：${REAL_EXP_DIR}`)

  const realManifestShaBefore = sha256File(path.join(REAL_EXP_DIR, 'manifest.json'))
  const realHashBefore = hashRealLibrary()
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-iter241-r3-realuse-'))
  const dataDir = path.join(root, 'exp')
  const sessionsRoot = path.join(root, 'sessions')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(sessionsRoot, { recursive: true })

  // 只读复制：源目录只出现在 cpSync 的 source 位置，之后所有读写都指向 dataDir。
  fs.cpSync(REAL_EXP_DIR, dataDir, {
    recursive: true,
    filter(src) {
      const rel = path.relative(REAL_EXP_DIR, src)
      if (rel === '') return true
      return COPY_ENTRIES.has(rel.split(path.sep)[0])
    },
  })
  const realManifestShaAfterCopy = sha256File(path.join(REAL_EXP_DIR, 'manifest.json'))
  const realHashAfterCopy = hashRealLibrary()

  // 标签词表覆盖按数据目录加载：facetOf 与 autoTagsOf 用的是同一份复制品。
  ensureTagOverrides(dataDir)

  const baselineShards = shardStats(dataDir)
  const baselineStore = readStore(dataDir)
  const baselineVisible = visibleExperiences(baselineStore)
  const baselineVisibleIds = new Set(baselineVisible.map((row) => row.id))
  const baselineRecordIds = new Set(baselineStore.experiences.map((row) => row.id))

  const auditLines = []
  const recordCalls = []
  let currentKey = ''
  const config = { dataDir, sessionsRoot }
  const tools = createTools(config, (definition) => {
    if (definition.name !== 'engram_record') return definition
    const original = definition.execute
    return {
      ...definition,
      execute(args, exec) {
        const key = currentKey
        const output = original(args, exec)
        const keep = (receipt) => {
          recordCalls.push({ key, args, receipt })
          return receipt
        }
        return output !== null && typeof output === 'object' && typeof output.then === 'function'
          ? output.then(keep)
          : keep(output)
      },
    }
  })
  const record = tools.find((tool) => tool.name === 'engram_record')
  const recall = tools.find((tool) => tool.name === 'engram_recall')
  assert.ok(record, 'engram_record 未注册')
  assert.ok(recall, 'engram_recall 未注册')
  const recorder = createAutoRecorder({ config, record, audit: (_config, line) => auditLines.push(String(line)) })
  const host = createSessionHost(sessionsRoot)

  const sessions = new Map()
  const turnReports = []
  const specs = scenarioSpecs()

  for (const scenario of specs) {
    const session = host.open(scenario.cwd)
    sessions.set(scenario.key, session)
    for (let index = 0; index < scenario.turns.length; index += 1) {
      const spec = scenario.turns[index]
      const turn = index + 1
      host.push(session, 'turn/start', { turn })
      if (spec.noise) host.userMessage(session, spec.noise)
      host.userMessage(session, spec.user)
      host.assistantMessage(session, turn, spec.calls)
      host.flush(session)

      for (const call of spec.calls) {
        recorder.onToolResult(
          { agent: { id: session.id }, name: call.name, arguments: call.args || {} },
          { isError: false },
        )
      }
      currentKey = `${session.id}:${turn}`
      const startedAt = process.hrtime.bigint()
      await recorder.onTurnStopping({ agent: { id: session.id }, turn })
      const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6

      host.push(session, 'turn/end', { turn, reason: { kind: 'completed' } })
      host.flush(session)

      turnReports.push({
        scenario: scenario.key,
        scenarioName: scenario.name,
        sessionId: session.id,
        turn,
        user: spec.user,
        noise: spec.noise || '',
        calls: spec.calls,
        expectWrite: scenario.key !== 'read',
        elapsedMs,
      })
    }
  }

  const rawAfter = shardStats(dataDir)
  const afterStore = readStore(dataDir)
  const afterVisible = visibleExperiences(afterStore)
  const newVisible = afterVisible.filter((row) => !baselineVisibleIds.has(row.id))
  const newRecords = afterStore.experiences.filter((row) => !baselineRecordIds.has(row.id))

  const facetsOf = (row) => tagsOf(row).map((tag) => ({ tag, facet: facetOf(tag) }))
  const withoutObject = newVisible.filter((row) => !facetsOf(row).some((item) => item.facet === 'object'))
  const withoutAction = newVisible.filter((row) => !facetsOf(row).some((item) => item.facet === 'action'))
  const unknownTags = newVisible.flatMap((row) => facetsOf(row).filter((item) => item.facet === null).map((item) => ({ row, ...item })))

  const rowOfReceipt = (receipt) => newVisible.find((row) => row.id === receipt.id)
  // 召回探针用独立会话 id：不触发 pending 提醒写盘，避免观察行为反过来改库。
  const recallExec = (cwd) => ({ agent: { id: 'session-r3-recall-probe', session: { header: { cwd } } } })
  const recallIds = (payload) => (payload.candidates || [])
    .flatMap((candidate) => (candidate.evidence || []).map((evidence) => evidence.id))
  const recallRun = async (args, cwd) => {
    const payload = await recall.execute(args, recallExec(cwd))
    return { payload, ids: recallIds(payload) }
  }
  const recallSample = async (row) => {
    const tags = tagsOf(row)
    const query = tags.join(' ')
    // 口径 a：只用标签词做 intent（派单要求的抽查方式），不限定簇。
    const byTags = await recallRun({ intent: query, limit: 8 }, row.cwd)
    // 口径 b（诊断）：标签词 + 本条所在簇，排除「簇路由都没进」。
    const byTagsClustered = await recallRun({ intent: query, cluster: row.typeName, limit: 8 }, row.cwd)
    // 口径 c（对照）：用这条记录自己的 intent；它必须召得回，否则说明根本不是标签的问题。
    const byIntent = await recallRun({ intent: row.intent, limit: 8 }, row.cwd)
    return {
      query,
      rowId: row.id,
      typeName: row.typeName,
      intent: row.intent,
      action: row.action,
      tags,
      hit: byTags.ids.includes(row.id),
      hitClustered: byTagsClustered.ids.includes(row.id),
      hitByIntent: byIntent.ids.includes(row.id),
      ids: byTags.ids,
      clusteredIds: byTagsClustered.ids,
      intentIds: byIntent.ids,
      candidates: (byTags.payload.candidates || []).length,
    }
  }

  const report = {
    root,
    dataDir,
    sessionsRoot,
    realManifestShaBefore,
    realManifestShaAfterCopy,
    realHashBefore,
    realHashAfterCopy,
    baselineShards,
    baselineStore,
    baselineVisible,
    rawAfter,
    afterStore,
    afterVisible,
    newVisible,
    newRecords,
    auditLines,
    recordCalls,
    turnReports,
    withoutObject,
    withoutAction,
    unknownTags,
    rowOfReceipt,
    recallSample,
    recall,
    sessions,
    tools,
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  }
  return report
}

const ctx = await setupAndDrive()

const avgAllMs = avgOf(ctx.turnReports.map((turn) => turn.elapsedMs))
const avgWriteMs = avgOf(ctx.turnReports.filter((turn) => turn.expectWrite).map((turn) => turn.elapsedMs))
const writeTurns = ctx.turnReports.filter((turn) => turn.expectWrite)
const addedCalls = ctx.recordCalls.filter((call) => call.receipt && call.receipt.action === 'added')
const updatedCalls = ctx.recordCalls.filter((call) => call.receipt && call.receipt.action !== 'added')
const typeNames = new Set(ctx.afterStore.types.map((type) => type.name))
const unclassifiedRows = ctx.newVisible.filter((row) => row.typeName === '未分类')
const untaggedRows = ctx.newVisible.filter((row) => tagsOf(row).length === 0)
const invalidTypeRows = ctx.newVisible.filter((row) => !typeNames.has(row.typeName))
const dirtyIntentRows = ctx.newVisible.filter((row) => NOISE_PREFIXES.some((prefix) => String(row.intent || '').startsWith(prefix)))
const readSession = ctx.sessions.get('read')
const injectionSession = ctx.sessions.get('injection')
const readOnlyCalls = ctx.recordCalls.filter((call) => String(call.key).startsWith(`${readSession.id}:`))
const readOnlyRows = ctx.newRecords.filter((row) => row.sessionId === readSession.id)
const injectionTurns = ctx.turnReports.filter((turn) => turn.scenario === 'injection')

/** 某场景某回合的回执行（按回合固定，不随分片顺序漂移）。 */
const rowOfTurn = (scenarioKey, turn) => {
  const session = ctx.sessions.get(scenarioKey)
  const call = ctx.recordCalls.find((item) => item.key === `${session.id}:${turn}`)
  return call ? ctx.rowOfReceipt(call.receipt) : undefined
}

// 抽查 3 条：开发 / 文档 / 数据整理 各自第 1 回合。
const sampleRows = [
  ['dev', 1, rowOfTurn('dev', 1)],
  ['doc', 1, rowOfTurn('doc', 1)],
  ['data', 1, rowOfTurn('data', 1)],
]
const recallResults = []
for (const [key, turn, row] of sampleRows) {
  if (row) recallResults.push(await ctx.recallSample(row))
  else recallResults.push({ scenario: key, turn, rowId: '', missing: true, hit: false, hitClustered: false, hitByIntent: false, query: '' })
}

// 污染型回合：数据整理场景的 4 个回合。
const dataSession = ctx.sessions.get('data')
const dataTurns = ctx.turnReports.filter((turn) => turn.scenario === 'data')
const pollutionReports = dataTurns.map((turn) => {
  const call = ctx.recordCalls.find((item) => item.key === `${turn.sessionId}:${turn.turn}`)
  const row = call ? ctx.rowOfReceipt(call.receipt) : undefined
  const commands = turn.calls.filter((call) => call.name === 'pwsh').map((call) => String(call.args.command || ''))
  const commandText = commands.join('\n')
  const objectSource = [turn.user, ...(row ? (row.artifacts || []) : []), dataSession.cwd].join('\n')
  return {
    turn: turn.turn,
    user: turn.user,
    rowId: row ? row.id : '',
    tags: row ? tagsOf(row) : [],
    objectTags: row ? tagsOf(row).filter((tag) => facetOf(tag) === 'object') : [],
    actionTags: row ? tagsOf(row).filter((tag) => facetOf(tag) === 'action') : [],
    commandHasPollution: POLLUTION_WORDS.filter((word) => commandText.includes(word)),
    objectSourceHasPollution: POLLUTION_WORDS.filter((word) => objectSource.includes(word)),
  }
})
const pollutionTurnsWithLiteral = pollutionReports.filter((item) => item.commandHasPollution.length > 0)

// 文档交付是正向对照：意图/产物真的涉及 PPT/Word 时，对象标签照常给出。
const docTurns = ctx.turnReports.filter((turn) => turn.scenario === 'doc')
const docReports = docTurns.map((turn) => {
  const call = ctx.recordCalls.find((item) => item.key === `${turn.sessionId}:${turn.turn}`)
  const row = call ? ctx.rowOfReceipt(call.receipt) : undefined
  return {
    turn: turn.turn,
    user: turn.user,
    tags: row ? tagsOf(row) : [],
    objectTags: row ? tagsOf(row).filter((tag) => facetOf(tag) === 'object') : [],
    actionTags: row ? tagsOf(row).filter((tag) => facetOf(tag) === 'action') : [],
  }
})

// 诊断（只打印，不进断言）：全部新增行在 top-8 的标签词召回 / 原 intent 召回。
const allRecall = []
for (const row of ctx.newVisible) allRecall.push(await ctx.recallSample(row))

// 供报告消费的统计行（断言失败也会先打印出来）。
const stats = {
  回合数: ctx.turnReports.length,
  交付回合数: writeTurns.length,
  场景: [...new Set(ctx.turnReports.map((turn) => turn.scenarioName))],
  基线可见条数: ctx.baselineVisible.length,
  基线全量条数: ctx.baselineStore.experiences.length,
  新增记录数: ctx.newRecords.length,
  新增可见行数: ctx.newVisible.length,
  未分类数: unclassifiedRows.length,
  无标签数: untaggedRows.length,
  无对象面数: ctx.withoutObject.length,
  无动作面数: ctx.withoutAction.length,
  未登记标签数: ctx.unknownTags.length,
  脏意图新增行: dirtyIntentRows.length,
  只读回合落库数: readOnlyRows.length,
  只读回合记录调用数: readOnlyCalls.length,
  新增回执added: addedCalls.length,
  新增回执updated: updatedCalls.length,
  平均耗时ms_全部回合: round2(avgAllMs),
  平均耗时ms_交付回合: round2(avgWriteMs),
  污染回合计: pollutionReports.length,
  污染回合命令含字面量: pollutionTurnsWithLiteral.length,
  污染回合对象标签: pollutionReports.map((item) => `${item.turn}:${JSON.stringify(item.objectTags)}`),
  manifest自洽: ctx.rawAfter.declared === ctx.rawAfter.parsed
    && ctx.rawAfter.parsed === ctx.afterStore.experiences.length
    && ctx.rawAfter.bad === 0,
  库条数_基线声明: ctx.baselineShards.declared,
  库条数_写入后声明: ctx.rawAfter.declared,
  库条数_写入后解析: ctx.rawAfter.parsed,
  库条数_写入后readStore: ctx.afterStore.experiences.length,
  标签词召回抽查: `${recallResults.filter((item) => item.hit).length}/${recallResults.length}`,
  标签词召回_限定簇: `${recallResults.filter((item) => item.hitClustered).length}/${recallResults.length}`,
  意图自召回抽查: `${recallResults.filter((item) => item.hitByIntent).length}/${recallResults.length}`,
  标签词召回_全部新增行: `${allRecall.filter((item) => item.hit).length}/${allRecall.length}`,
  意图召回_全部新增行: `${allRecall.filter((item) => item.hitByIntent).length}/${allRecall.length}`,
  召回样本: recallResults.map((item) => ({
    query: item.query,
    rowId: item.rowId,
    tagHit: item.hit,
    tagHitClustered: item.hitClustered,
    intentHit: item.hitByIntent,
    candidates: item.candidates,
  })),
  写入后visible: ctx.afterVisible.length,
  真实库manifestSha未变: ctx.realManifestShaBefore === ctx.realManifestShaAfterCopy,
  真实库整体hash未变: ctx.realHashBefore === ctx.realHashAfterCopy,
}
console.log('R3_STATS ' + JSON.stringify(stats, null, 2))
for (const turn of ctx.turnReports) {
  console.log('R3_TURN ' + JSON.stringify({
    scenario: turn.scenario,
    turn: turn.turn,
    ms: round2(turn.elapsedMs),
    expectWrite: turn.expectWrite,
    hasNoise: turn.noise !== '',
    intent: turn.user,
  }))
}
for (const call of ctx.recordCalls) {
  console.log('R3_RECEIPT ' + JSON.stringify({
    key: call.key,
    action: call.receipt && call.receipt.action,
    id: call.receipt && call.receipt.id,
    typeName: call.receipt && call.receipt.typeName,
    tags: call.receipt && call.receipt.tags,
  }))
}
for (const row of ctx.newVisible) {
  console.log('R3_ROW ' + JSON.stringify({
    id: row.id,
    typeName: row.typeName,
    intent: row.intent,
    tags: tagsOf(row),
    facets: tagsOf(row).map((tag) => [tag, facetOf(tag)]),
    origin: row.origin,
  }))
}
for (const item of pollutionReports) console.log('R3_POLLUTION ' + JSON.stringify(item))
for (const item of docReports) console.log('R3_DOC ' + JSON.stringify(item))
for (const item of recallResults) console.log('R3_RECALL ' + JSON.stringify(item))
for (const item of allRecall) {
  console.log('R3_ROW_RECALL ' + JSON.stringify({
    rowId: item.rowId,
    typeName: item.typeName,
    tags: item.tags,
    tagHit: item.hit,
    tagHitClustered: item.hitClustered,
    intentHit: item.hitByIntent,
  }))
}

after(() => ctx.dispose())

/* ---------------------------------------------------------------- 1) 真实库复制 */

test('1) 真实库只读复制：基线规模自洽，manifest.json 的 sha256 未被改动', () => {
  assert.deepEqual(ctx.baselineShards.bad, 0, '基线分片里有坏行')
  assert.equal(ctx.baselineShards.declared, ctx.baselineShards.parsed,
    `基线 manifest 声明 ${ctx.baselineShards.declared} 条，分片解析 ${ctx.baselineShards.parsed} 条`)
  assert.equal(ctx.baselineShards.unique, ctx.baselineShards.parsed, '基线分片出现重复 id，复制的不是干净库')
  assert.equal(ctx.baselineStore.experiences.length, ctx.baselineShards.declared,
    '基线 readStore 条数与 manifest 声明不一致')
  assert.ok(ctx.baselineVisible.length >= 100, `基线可见条数异常：${ctx.baselineVisible.length}`)
  assert.equal(ctx.realManifestShaBefore, ctx.realManifestShaAfterCopy,
    '复制时改动了真实经验库的 manifest.json')
  assert.equal(ctx.realHashBefore, ctx.realHashAfterCopy, '读源目录时改动了真实经验库')
  assert.ok(fs.existsSync(path.join(ctx.dataDir, 'manifest.json')))
  assert.ok(fs.existsSync(path.join(ctx.dataDir, 'buckets')))
  assert.ok(fs.existsSync(path.join(ctx.dataDir, 'tag-registry.json')))
  assert.ok(!fs.existsSync(path.join(ctx.dataDir, 'skills')), '只应复制 manifest/buckets/tag-registry 三样')
  console.log(`R3 基线：可见 ${ctx.baselineVisible.length} / 全量 ${ctx.baselineStore.experiences.length}，分片 ${ctx.baselineShards.parsed} 行；manifest sha=${ctx.realManifestShaBefore.slice(0, 12)}…`)
})

/* ---------------------------------------------------------------- 2) 真实形状驱动 */

test('2) 真实会话形状：24 回合 / 6 类场景都被真实钩子消费，回执与意图对得上', () => {
  assert.equal(ctx.turnReports.length, 24, '应模拟 24 个回合（5+4+4+4+3+4）')
  assert.equal(writeTurns.length, 21, '交付类回合应为 21 个')
  assert.equal(ctx.recordCalls.length, writeTurns.length,
    `每个交付回合应发起一次 engram_record，实际 ${ctx.recordCalls.length} 次 / 交付回合 ${writeTurns.length} 个`)
  assert.equal(ctx.newRecords.length, writeTurns.length,
    `21 个交付回合应各新增一条记录，实际新增 ${ctx.newRecords.length} 条`)
  assert.equal(addedCalls.length, ctx.newRecords.length,
    `有回合被就地更新而不是新增：added=${addedCalls.length} updated=${updatedCalls.length}`)
  assert.equal(ctx.auditLines.filter((line) => line.includes('auto-record failed')).length, 0,
    `钩子报错：${ctx.auditLines.filter((line) => line.includes('failed')).join(' | ')}`)
  assert.equal(ctx.auditLines.filter((line) => line.startsWith('auto-record: turn')).length, writeTurns.length,
    '审计行数应等于交付回合数')

  const turnByKey = new Map(ctx.turnReports.map((turn) => [`${turn.sessionId}:${turn.turn}`, turn]))
  for (const call of ctx.recordCalls) {
    const turn = turnByKey.get(call.key)
    assert.ok(turn, `回执找不到对应回合：${call.key}`)
    assert.equal(call.args.origin, 'auto', '钩子传给 engram_record 的 origin 必须是 auto')
    assert.equal(call.args.intent, turn.user, `回合 ${call.key} 的 intent 不是真实用户消息`)
    assert.ok(Array.isArray(call.args.context) && call.args.context.length > 0,
      `回合 ${call.key} 的自动记录没有自带标签`)
    for (const tag of call.args.context) {
      assert.ok(facetOf(tag) !== null, `回合 ${call.key} 带了未登记标签「${tag}」`)
    }
    const row = ctx.rowOfReceipt(call.receipt)
    assert.ok(row, `回合 ${call.key} 的记录不在新增可见行里`)
    assert.deepEqual(tagsOf(row), call.receipt.tags, `回合 ${call.key} 的落库标签与回执不一致`)
  }

  // 会话文件确实是宿主形状：首事件带顶层 cwd，且是 zstd（当前 Node 支持时）。
  for (const session of ctx.sessions.values()) {
    const dir = path.join(ctx.sessionsRoot, workspaceDirName(session.cwd), session.id)
    assert.ok(fs.existsSync(path.join(dir, SESSION_FILE)), `会话文件形状不对：${dir}\\${SESSION_FILE}`)
    const events = session.events
    assert.equal(events[0].type, 'session')
    assert.equal(events[0].cwd, session.cwd, '首事件 cwd 必须在顶层')
    assert.ok(events.some((event) => event.type === 'user/message' && Array.isArray(event.data.content)))
    assert.ok(events.some((event) => event.type === 'tool/call' && event.data.name))
    assert.ok(events.some((event) => event.type === 'turn/end' && Number(event.data.turn) > 0))
  }
})

/* ---------------------------------------------------------------- 3) 未分类/无标签 */

test('3) 新增可见行：未分类 = 0、无标签 = 0、类型都真实存在', () => {
  assert.equal(unclassifiedRows.length, 0,
    `新增可见行里有未分类：${unclassifiedRows.map((row) => row.intent).join(' | ')}`)
  assert.equal(untaggedRows.length, 0,
    `新增可见行里有无标签：${untaggedRows.map((row) => row.intent).join(' | ')}`)
  assert.equal(invalidTypeRows.length, 0,
    `新增可见行的类型在 types 里不存在：${invalidTypeRows.map((row) => `${row.typeName}/${row.intent}`).join(' | ')}`)
  for (const row of ctx.newVisible) {
    assert.equal(row.origin, 'auto', `新增行不是自动记录：${row.intent}`)
  }
})

/* ---------------------------------------------------------------- 4) 对象面 */

test('4) 每条新增行至少一个对象面标签，且标签都在已登记词表里', () => {
  assert.equal(ctx.unknownTags.length, 0,
    `出现未登记标签：${ctx.unknownTags.map((item) => `${item.tag}@${item.row.intent}`).join(' | ')}`)
  assert.equal(ctx.withoutObject.length, 0,
    `缺对象面标签 ${ctx.withoutObject.length} 条：${ctx.withoutObject.map((row) => `${row.intent} → ${JSON.stringify(tagsOf(row))}`).join(' | ')}`)
})

/* ---------------------------------------------------------------- 5) 动作面 */

test('5) 每条新增行至少一个动作面标签（文档交付回合必须也被覆盖）', () => {
  assert.equal(ctx.withoutAction.length, 0,
    `缺动作面标签 ${ctx.withoutAction.length}/${ctx.newVisible.length} 条：`
    + ctx.withoutAction.map((row) => `「${row.intent}」→ ${JSON.stringify(tagsOf(row))}`).join(' | '))
})

/* ---------------------------------------------------------------- 6) 污染型回合 */

test('6) 污染型回合：命令里带 课件/PPT/Word/教案 字面量，新增对象标签只有「代码」', () => {
  assert.equal(ctx.turnReports.length, 24, '污染型回合统计覆盖 24 个回合')
  assert.equal(pollutionReports.length, 4, '数据整理场景应有 4 个污染型回合')
  assert.equal(pollutionTurnsWithLiteral.length, 4,
    `有污染型回合的命令里没有对象词字面量，用例没真正压到回归点：`
    + JSON.stringify(pollutionReports.map((item) => ({ turn: item.turn, hit: item.commandHasPollution }))))
  for (const item of pollutionReports) {
    assert.ok(item.rowId !== '', `污染型回合 ${item.turn} 没有落库`)
    assert.ok(item.actionTags.length > 0,
      `污染型回合 ${item.turn} 缺动作面：${JSON.stringify(item.tags)}`)
    assert.deepEqual(item.objectSourceHasPollution, [],
      `污染型回合 ${item.turn} 的意图/产物/工作区真的涉及了对象词，用例前提不成立：`
      + JSON.stringify(item.objectSourceHasPollution))
    assert.deepEqual(item.objectTags, ['代码'],
      `污染型回合 ${item.turn} 的对象标签被命令正文污染：${JSON.stringify(item.tags)}（命令字面量：${JSON.stringify(item.commandHasPollution)}）`)
    for (const word of POLLUTION_WORDS) {
      assert.equal(item.tags.includes(word), false,
        `污染型回合 ${item.turn} 的新增行出现了对象词「${word}」：${JSON.stringify(item.tags)}`)
    }
  }
  console.log(`R3 污染型回合：${pollutionReports.length} 个，对象标签 = ${JSON.stringify(pollutionReports.map((item) => item.objectTags))}；`
    + `命令字面量 = ${JSON.stringify(pollutionReports.map((item) => item.commandHasPollution))}`)
})

/* ---------------------------------------------------------------- 7) 正向对照 */

test('7) 正向对照：文档交付真的涉及 PPT/Word 时，对象标签照常给出（不过度抑制）', () => {
  assert.equal(docReports.length, 4, '文档交付场景应有 4 个回合')
  for (const item of docReports) {
    assert.ok(item.objectTags.length > 0, `文档回合 ${item.turn} 缺对象面：${JSON.stringify(item.tags)}`)
    assert.ok(item.actionTags.length > 0, `文档回合 ${item.turn} 缺动作面：${JSON.stringify(item.tags)}`)
  }
  const allObjectTags = docReports.flatMap((item) => item.objectTags)
  for (const word of ['PPT', 'Word']) {
    assert.ok(allObjectTags.includes(word), `文档交付全部 4 回合里没有出现对象标签「${word}」：${JSON.stringify(allObjectTags)}`)
  }
  console.log(`R3 文档正向对照：${JSON.stringify(docReports.map((item) => item.objectTags))}`)
})

/* ---------------------------------------------------------------- 8) 只读不落库 */

test('8) 只读排查回合不落库（read/grep/glob 不是交付动作）', () => {
  assert.equal(readOnlyRows.length, 0,
    `只读回合落了 ${readOnlyRows.length} 条：${readOnlyRows.map((row) => row.intent).join(' | ')}`)
  assert.equal(readOnlyCalls.length, 0,
    `只读回合发起了 ${readOnlyCalls.length} 次 engram_record`)
  const readTurns = ctx.turnReports.filter((turn) => turn.scenario === 'read')
  assert.equal(readTurns.length, 3, '只读场景应跑 3 个回合')
})

/* ---------------------------------------------------------------- 9) 宿主注入 */

test('9) 宿主注入文本不当 intent：落库的是真实消息，脏行 = 0', () => {
  assert.equal(dirtyIntentRows.length, 0,
    `新增行出现宿主注入 intent：${dirtyIntentRows.map((row) => row.intent.slice(0, 60)).join(' | ')}`)
  assert.equal(injectionTurns.length, 4, '宿主注入场景应跑 4 个回合')
  for (const turn of injectionTurns) {
    assert.ok(NOISE_PREFIXES.some((prefix) => turn.noise.startsWith(prefix)),
      `夹具噪声前缀不在词表里：${turn.noise.slice(0, 60)}`)
    const call = ctx.recordCalls.find((item) => item.key === `${turn.sessionId}:${turn.turn}`)
    assert.ok(call, `注入回合 ${turn.turn} 没发起记录`)
    const row = ctx.rowOfReceipt(call.receipt)
    assert.ok(row, `注入回合 ${turn.turn} 的记录不在新增可见行里`)
    assert.equal(row.intent, turn.user, `注入回合 ${turn.turn} 的 intent 不是真实消息`)
    for (const prefix of NOISE_PREFIXES) {
      assert.ok(!String(row.intent || '').startsWith(prefix), `注入回合 ${turn.turn} 的 intent 是噪声：${row.intent.slice(0, 60)}`)
    }
  }
})

/* ---------------------------------------------------------------- 10) 标签词召回 */

// 已知缺口（2026-11-18 R3 复核，0.24.0 起未修，不在 0.24.1 范围内）：
// 标签只落库，召回排序仍主要走 intent/action 词面；新写入的 pending 行还会被成熟条挤出簇内 top-8。
// 派单要求「召回不到就如实写成已知缺口并跳过该断言」，所以这里只校验探针本身可执行，
// 命中不足时用 skip 留证据（不判失败、也不做绿）。
test('10) 抽查 3 条新增行：用它的标签词做 intent，engram_recall 能召回自己（召回不到按已知缺口跳过）', (t) => {
  assert.equal(sampleRows.length, 3, '应抽查 3 条新增行')
  for (const [key, turn, row] of sampleRows) {
    assert.ok(row, `没有找到 ${key} 场景第 ${turn} 回合的新增行，无法抽查`)
  }
  assert.equal(recallResults.length, 3, '召回探针应覆盖 3 条新增行')
  for (const item of recallResults) {
    assert.ok(item.query.trim() !== '', '标签词召回探针的 intent 不能为空')
  }
  const hits = recallResults.filter((item) => item.hit)
  if (hits.length < 3) {
    const detail = recallResults.map((item) => `${item.rowId}(${item.typeName}): tag=${item.hit ? '中' : '未中'}`
      + ` / 簇内=${item.hitClustered ? '中' : '未中'} / 原intent=${item.hitByIntent ? '中' : '未中'}`).join('；')
    console.log(`R3 召回已知缺口：标签词召回 ${hits.length}/3；${detail}；`
      + `全量新增行标签词召回 ${allRecall.filter((item) => item.hit).length}/${allRecall.length}`)
    t.skip(`已知缺口（0.24.0 的 top-8 问题未修）：标签词召回 ${hits.length}/3；${detail}`)
    return
  }
  assert.equal(hits.length, 3, '3 条抽查都应该被标签词召回')
})

/* ---------------------------------------------------------------- 11) 库规模 */

test('11) 写入后库规模自洽：manifest 声明 = 分片解析 = readStore，真实库 manifest.json 未变', () => {
  assert.equal(ctx.rawAfter.bad, 0, `写入后分片出现 ${ctx.rawAfter.bad} 行坏 JSON`)
  assert.equal(ctx.rawAfter.declared, ctx.rawAfter.parsed,
    `写入后 manifest 声明 ${ctx.rawAfter.declared} 条，分片解析 ${ctx.rawAfter.parsed} 条`)
  assert.equal(ctx.afterStore.experiences.length, ctx.rawAfter.declared,
    `readStore 读到 ${ctx.afterStore.experiences.length} 条，manifest 声明 ${ctx.rawAfter.declared} 条`)
  assert.equal(ctx.rawAfter.unique, ctx.rawAfter.parsed, '写入后分片出现重复 id')
  assert.equal(ctx.rawAfter.declared, ctx.baselineShards.declared + ctx.newRecords.length,
    `写入后条数 ${ctx.rawAfter.declared} ≠ 基线 ${ctx.baselineShards.declared} + 新增 ${ctx.newRecords.length}`)
  const statsAll = ctx.rawAfter.manifest.stats && Number(ctx.rawAfter.manifest.stats.all)
  assert.equal(statsAll, ctx.rawAfter.declared, `manifest.stats.all=${statsAll} 与声明条数不一致`)
  const statsVisible = ctx.rawAfter.manifest.stats && Number(ctx.rawAfter.manifest.stats.visible)
  assert.equal(statsVisible, ctx.afterVisible.length,
    `manifest.stats.visible=${statsVisible} 与可见行 ${ctx.afterVisible.length} 不一致`)

  // 真实库：manifest.json 的 sha256 必须与测试开始时一致（全程只读）。
  const realManifestShaEnd = sha256File(path.join(REAL_EXP_DIR, 'manifest.json'))
  assert.equal(realManifestShaEnd, ctx.realManifestShaBefore,
    `测试期间真实经验库的 manifest.json 被改写了：${ctx.realManifestShaBefore} → ${realManifestShaEnd}`)
  assert.equal(hashRealLibrary(), ctx.realHashBefore, '测试期间真实经验库被改写了（必须全程只读）')
  console.log(`R3 库规模：基线 ${ctx.baselineShards.declared} + 新增 ${ctx.newRecords.length} = ${ctx.rawAfter.declared}；`
    + `manifest sha 前后一致 ${ctx.realManifestShaBefore.slice(0, 12)}…`)
})

/* ---------------------------------------------------------------- 12) 耗时 */

test('12) 每回合平均写入耗时（只报数，不设阈值）', () => {
  assert.equal(ctx.turnReports.length, 24, '耗时统计覆盖全部 24 个回合')
  assert.ok(Number.isFinite(avgAllMs) && avgAllMs > 0, `平均耗时异常：${avgAllMs}`)
  assert.ok(Number.isFinite(avgWriteMs) && avgWriteMs > 0, `交付回合平均耗时异常：${avgWriteMs}`)
  const writeSorted = [...writeTurns.map((turn) => turn.elapsedMs)].sort((left, right) => left - right)
  const p50 = writeSorted[Math.floor(writeSorted.length / 2)]
  const max = writeSorted[writeSorted.length - 1]
  const min = writeSorted[0]
  console.log(`R3 耗时：全部回合均值 ${round2(avgAllMs)} ms；交付回合均值 ${round2(avgWriteMs)} ms；`
    + `交付回合 P50 ${round2(p50)} ms；最小 ${round2(min)} ms；最大 ${round2(max)} ms`)
})
