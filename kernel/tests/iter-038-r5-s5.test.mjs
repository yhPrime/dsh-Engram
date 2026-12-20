/**
 * 0.38 第 5 轮「模拟真实使用」测试（S5）· 多进程/长驻进程下的族与方向一致性
 *
 * 命题：真实宿主里 Engram 不是单进程单次调用——模型会在**不同的真进程**里写经验、
 * 也会有**长驻进程**跨过「族改名」继续干活。本测试用 child_process.spawn 起真新进程，
 * 按题面流程走一遍（每个进程都只通过工具接口操作同一个临时库）：
 *
 *   A（长驻，真新进程）：冷启动登记 写断言 族 + 契约断言/回归断言 两个方向，记经验；
 *   B（长驻，真新进程）：冷启动 engram_record family=写断言 + 契约断言 → 必须成功
 *                       （ensureTagOverrides 冷启动要认到磁盘上 A 登记的方向）；
 *   A（同一进程，不重启）：engram_family rename 写断言→写断言新（方向归属一起迁移）；
 *   B（同一进程，不重启）：engram_record family=写断言新 + 契约断言 → 必须成功
 *                       （词表 mtime 变了，长驻进程必须重载，不能拿旧缓存判定）；
 *   B（同一进程）：engram_record family=写断言 + 契约断言 → 必须被拒（旧族不能再落）；
 *   C（冷启动，真新进程）：engram_object 用 写断言新 + 契约断言 → 成功；用旧 写断言 → 拒；
 *   D（冷启动，真新进程）：做全库收尾对账——旧族按族取经验明确报「没有这个族」。
 *
 * 最后直接读盘断言：全库无跨族方向、无幽灵旧族、无未分族，且 `library/_index.json`
 * （族清单）与 manifest/分片对得上。
 *
 * 硬约束（第 5 轮）：只读 kernel/client 代码，只写本测试文件；进程夹具只用 mkdtemp 造的
 * 临时目录（.exp），绝不碰真实库 C:\Users\yh\WorkDeepSeek\.exp。子进程跑的是一个在临时目录
 * 里生成的极简 runner（不是仓库文件），只负责把工具调用转发给 kernel 的 buildTools。
 *
 * Run: node kernel/tests/iter-038-r5-s5.test.mjs
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ensureDefaultTypes } from '../core.js'
import { readStore } from '../store.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'
import { readTagOverrides } from '../tag-registry.js'
import { normalizeFamilyName } from '../family-name.js'

// 沙箱（如 DSH）禁止子进程管道时本测试无法运行：它的命题就是多进程通过 pipe 通信。
// 用同样的探测把「环境不允许」与「真失败」分开，避免把环境限制记成回归。
const pipeProbe = spawnSync(process.execPath, ['-e', '0'], { stdio: ['ignore', 'pipe', 'pipe'] })
if (pipeProbe.error && (pipeProbe.error.code === 'EPERM' || pipeProbe.error.code === 'EACCES')) {
  console.log('  SKIP r5-s5：当前沙箱不允许子进程管道（EPERM），多进程一致性用例无法运行')
  process.exit(0)
}

let passed = 0
let failed = 0
const failures = []

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    const detail = error && error.message ? error.message : String(error)
    const stack = error && error.stack ? String(error.stack).split('\n').slice(1, 4).join('\n       ') : ''
    failures.push({ name, detail })
    console.log(`  FAIL ${name}`)
    console.log(`       期望/实际：${detail}`)
    if (stack !== '') console.log(`       ${stack}`)
  }
}

/* -------------------------------------------------------------------------- */
/* 夹具：临时数据目录 + 在临时目录里生成的子进程 runner（仓库只读）              */
/* -------------------------------------------------------------------------- */

const REAL_STORE = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
const HERE = path.dirname(fileURLToPath(import.meta.url))
const KERNEL_CORE = path.resolve(HERE, '..', 'core.js')
const REPO_ROOT = path.resolve(HERE, '..', '..')

const fixtureBase = fs.mkdtempSync(path.join(os.tmpdir(), 'iter-038-r5-s5-'))
const dataDir = path.join(fixtureBase, '.exp')
const runnerPath = path.join(fixtureBase, 'engram-r5-s5-runner.mjs')

ensureDefaultTypes(dataDir) // 与插件首次启动同一条初始化路径

const runnerSource = `
import readline from 'node:readline'
import { buildTools, ensureDefaultTypes } from ${JSON.stringify(pathToFileURL(KERNEL_CORE).href)}

const MARK = '@@R@@'
const [dataDir, mode] = process.argv.slice(2)
const emit = (payload) => { process.stdout.write(MARK + JSON.stringify(payload) + '\\n') }

let tools = null
let initError = null
try {
  ensureDefaultTypes(dataDir)
  tools = buildTools((definition) => definition, { dataDir })
} catch (error) {
  initError = error
}

async function run(request) {
  const tool = tools.find((item) => item.name === request.tool)
  if (tool === undefined) {
    return { ok: false, seq: request.seq, error: { message: '工具不存在：' + String(request.tool) } }
  }
  try {
    const result = await tool.execute(request.args || {})
    return { ok: true, seq: request.seq, result: result === undefined ? null : result }
  } catch (error) {
    const message = String((error && error.message) || error)
    const code = error && error.code !== undefined ? String(error.code) : undefined
    return { ok: false, seq: request.seq, error: { message, code } }
  }
}

async function main() {
  if (mode === '--serve') {
    const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of rl) {
      if (line.trim() === '') continue
      let request
      try { request = JSON.parse(line) } catch { emit({ ok: false, seq: null, error: { message: '请求不是 JSON' } }); continue }
      emit(await run(request))
    }
    return
  }
  let text = ''
  for await (const chunk of process.stdin) text += chunk
  const request = JSON.parse(text)
  emit(await run(request))
}

if (initError !== null) {
  emit({ ok: false, seq: null, initError: String((initError && initError.stack) || initError) })
  process.exitCode = 3
} else {
  await main()
}
`
fs.writeFileSync(runnerPath, runnerSource, 'utf8')
assert.ok(runnerPath.startsWith(path.resolve(fixtureBase) + path.sep), 'runner 没落在临时目录')

const PREFIX = '@@R@@'

/** 一个真子进程：暴露 pid / 存活状态 / 按 seq 收发工具调用。 */
class RealProcess {
  constructor(label, mode = 'serve') {
    this.label = label
    this.pending = new Map()
    this.seq = 0
    this.logs = []
    this.stderr = ''
    this.exited = false
    this.exitCode = null
    this.initError = null
    const args = [runnerPath, dataDir, mode === 'once' ? '--once' : '--serve']
    this.child = spawn(process.execPath, args, {
      cwd: REPO_ROOT,
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.pid = this.child.pid
    let buffer = ''
    this.child.stdout.setEncoding('utf8')
    this.child.stdout.on('data', (chunk) => {
      buffer += chunk
      let index = buffer.indexOf('\n')
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/u, '')
        buffer = buffer.slice(index + 1)
        if (line.startsWith(PREFIX)) {
          let payload = null
          try { payload = JSON.parse(line.slice(PREFIX.length)) } catch (error) {
            this.failAll(new Error(`${this.label} 回执不是 JSON：${line.slice(0, 300)}（${error && error.message}）`))
          }
          if (payload !== null) this.deliver(payload)
        } else if (line.trim() !== '') {
          this.logs.push(line)
        }
        index = buffer.indexOf('\n')
      }
    })
    this.child.stderr.setEncoding('utf8')
    this.child.stderr.on('data', (chunk) => { this.stderr += chunk })
    this.child.on('error', (error) => this.failAll(new Error(`${this.label} 子进程启动失败：${error.message}`)))
    this.child.on('exit', (code, signal) => {
      this.exited = true
      this.exitCode = code
      const detail = this.initError !== null ? `；初始化失败：${this.initError.slice(0, 800)}` : ''
      this.failAll(new Error(`${this.label} 子进程在回执前退出（code=${code}, signal=${signal}）${detail}${this.stderr !== '' ? `；stderr：${this.stderr.slice(0, 500)}` : ''}`))
    })
  }

  deliver(payload) {
    if (payload && payload.initError !== undefined) {
      // 初始化回执 seq 为 null，可能早于 send() 登记 pending；留下原因，
      // 否则退出后的第一条调用只能看到 exit=3，真正堆栈会丢失。
      this.initError = String(payload.initError)
      this.failAll(new Error(`${this.label} 子进程初始化失败：${String(payload.initError).slice(0, 800)}`))
      return
    }
    const waiter = this.pending.get(payload && payload.seq)
    if (waiter === undefined) {
      this.failAll(new Error(`${this.label} 收到无法配对的回执：${JSON.stringify(payload).slice(0, 300)}`))
      return
    }
    this.pending.delete(payload.seq)
    clearTimeout(waiter.timer)
    waiter.resolve(payload)
  }

  failAll(error) {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this.pending.clear()
  }

  send(tool, args, timeoutMs = 120000) {
    if (this.exited) return Promise.reject(new Error(`${this.label} 已退出，无法调用 ${tool}（exit=${this.exitCode}）${this.initError !== null ? `；初始化失败：${this.initError.slice(0, 1200)}` : ''}`))
    const seq = this.seq + 1
    this.seq = seq
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq)
        reject(new Error(`${this.label} 调用 ${tool} 超时（${timeoutMs}ms）；stderr：${this.stderr.slice(0, 500)}`))
      }, timeoutMs)
      this.pending.set(seq, { resolve, reject, timer })
      this.child.stdin.write(`${JSON.stringify({ seq, tool, args })}\n`, 'utf8')
    })
  }

  async close(timeoutMs = 20000) {
    if (this.exited) return
    try { this.child.stdin.end() } catch { /* 已关闭就算了 */ }
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { this.child.kill() } catch { /* 已退出就算了 */ }
        resolve()
      }, timeoutMs)
      this.child.once('exit', () => {
        clearTimeout(timer)
        resolve()
      })
    })
  }
}

const procs = []
function launch(label, mode = 'serve') {
  const proc = new RealProcess(label, mode)
  procs.push(proc)
  return proc
}

/** 调工具：成功返回 result；工具抛错或子进程失败都当测试失败抛出。 */
async function callTool(proc, tool, args) {
  const payload = await proc.send(tool, args)
  if (payload.ok !== true) {
    throw new Error(`${proc.label} ${tool} 本应成功却报错：${payload.error ? payload.error.message : JSON.stringify(payload)}`)
  }
  return payload.result
}

/** 调工具：期望工具明确抛错（对象/族/标签校验拒绝），返回错误对象。 */
async function expectToolError(proc, tool, args, label) {
  const payload = await proc.send(tool, args)
  assert.equal(payload.ok, false, `${label || `${proc.label} ${tool}`} 本应被拒，实际成功：${JSON.stringify(payload.result)}`)
  assert.ok(payload.error && String(payload.error.message || '').trim() !== '', `${label || tool} 被拒但没给可读错误`)
  return payload.error
}

/* -------------------------------------------------------------------------- */
/* 读盘辅助（测试进程只读数据目录，不复用子进程内存状态）                       */
/* -------------------------------------------------------------------------- */

const visibleRows = () => (readStore(dataDir).experiences || [])
  .filter((row) => row !== null && typeof row === 'object' && !row.deleted_at && !row.superseded_by && !row.retired_at)
const directionEntries = () => readTagOverrides(dataDir).filter((item) => item.facet === 'direction')
const familyNames = () => readFamilyRegistry(dataDir).map((item) => item.name)
const objectsOnDisk = () => readObjects(dataDir)
const indexJson = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'library', '_index.json'), 'utf8'))
const createdFamilies = () => {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dataDir, 'library', '_created-families.json'), 'utf8'))
    return Array.isArray(parsed && parsed.created) ? parsed.created : []
  } catch { return [] }
}

function expectAdded(receipt, label) {
  assert.equal(receipt && receipt.skipped, undefined, `「${label}」被拒记了：${JSON.stringify(receipt)}`)
  assert.equal(receipt.action, 'added', `「${label}」没落库：${JSON.stringify(receipt)}`)
  assert.match(String(receipt.id || ''), /^ex_/u, `「${label}」经验 id 形态不对：${JSON.stringify(receipt)}`)
  return receipt
}

function expectSkipped(receipt, label) {
  assert.equal(receipt && receipt.skipped, true, `「${label}」没被拒记：${JSON.stringify(receipt)}`)
  assert.ok(String(receipt.reason || '').trim() !== '', `「${label}」被拒但没给 reason：${JSON.stringify(receipt)}`)
  return receipt
}

/* -------------------------------------------------------------------------- */
/* 场景常量                                                                     */
/* -------------------------------------------------------------------------- */

const WA = '写断言'
const WA_NEW = '写断言新'
const D_CONTRACT = '契约断言'
const D_REGRESSION = '回归断言'
const OBJECT_NEW = '迭代038-R5-对象'
const OBJECT_OLD = '迭代038-R5-旧族对象'

let A = null
let B = null
let C = null
let D = null
let aPid = 0
let bPid = 0
let contractRowId = ''
let mtimeBeforeRename = 0

try {
  /* ------------------------------------------------------------------------ */
  /* 起真进程 A / B                                                           */
  /* ------------------------------------------------------------------------ */

  A = launch('A')
  B = launch('B')
  aPid = A.pid
  bPid = B.pid

  await check('S5-0a 夹具隔离：临时数据目录，不指向真实库 .exp', async () => {
    assert.ok(fs.existsSync(dataDir), '临时数据目录没创建')
    assert.ok(path.resolve(dataDir).startsWith(path.resolve(os.tmpdir()) + path.sep),
      `数据目录不在临时区：${dataDir}`)
    assert.notEqual(path.resolve(dataDir), path.resolve(REAL_STORE), '数据目录指向了真实库')
    assert.ok(!path.resolve(dataDir).startsWith(path.resolve(REAL_STORE) + path.sep), '数据目录落在真实库子路径下')
    assert.ok(fs.existsSync(runnerPath), 'runner 没生成')
    assert.ok(runnerPath.startsWith(path.resolve(fixtureBase) + path.sep), 'runner 落在临时目录之外')
  })

  await check('S5-0b 全新临时库：没有动作族、没有方向、没有对象', async () => {
    assert.deepEqual(await callTool(A, 'engram_family', { action: 'list' }).then((reply) => reply.families), [], '新库不该有族')
    assert.deepEqual(directionEntries(), [], `新库不该有用户方向：${JSON.stringify(directionEntries())}`)
    assert.deepEqual(objectsOnDisk(), [], '新库不该有对象')
    assert.deepEqual(visibleRows(), [], '新库不该有经验行')
  })

  await check('S5-0c 三个角色都是真新进程：A/B 的 pid 与测试进程不同且彼此不同', async () => {
    assert.ok(aPid > 0 && bPid > 0, `子进程没有 pid：A=${aPid}, B=${bPid}`)
    assert.notEqual(aPid, process.pid, 'A 没有真的另起进程')
    assert.notEqual(bPid, process.pid, 'B 没有真的另起进程')
    assert.notEqual(aPid, bPid, 'A/B 复用了同一个进程')
    assert.equal(A.exited, false, 'A 刚起就退出了')
    assert.equal(B.exited, false, 'B 刚起就退出了')
  })

  /* ------------------------------------------------------------------------ */
  /* A：登记 写断言 族 + 两个方向，记经验（真长驻进程）                         */
  /* ------------------------------------------------------------------------ */

  let anchor = null

  await check('S5-A1 A 冷启动 engram_family create 写断言：族登记成功、拿到稳定族 id', async () => {
    const created = await callTool(A, 'engram_family', { action: 'create', family: WA })
    assert.equal(created.family, WA, `族名回执不对：${JSON.stringify(created)}`)
    assert.equal(created.created, true, `新族应报 created:true：${JSON.stringify(created)}`)
    const entry = readFamilyRegistry(dataDir).find((item) => item.name === WA)
    assert.ok(entry !== undefined, `写断言 没进 families.json：${JSON.stringify(readFamilyRegistry(dataDir))}`)
    assert.match(String(entry.id), /^fm_/u, `族 id 形态不对：${JSON.stringify(entry)}`)
  })

  await check('S5-A2 A 记一条锚点经验：族落 写断言，不报 tagWarning', async () => {
    anchor = expectAdded(await callTool(A, 'engram_record', {
      intent: '按方向补写断言前先落一条锚点',
      action: '先记一条写断言锚点经验',
      outcome: 'success',
      family: WA,
      typeName: '开发',
    }), '写断言锚点')
    const row = visibleRows().find((item) => item.id === anchor.id)
    assert.ok(row !== undefined, `锚点行没落盘：${anchor.id}`)
    assert.equal(normalizeFamilyName(row.family), WA, `锚点行族不对：${JSON.stringify(row)}`)
    assert.equal(anchor.tagWarning, undefined, `有族却报了 tagWarning：${anchor.tagWarning}`)
  })

  await check('S5-A3 A engram_type label 一次登记 契约断言/回归断言 两个方向（facet=direction + family=写断言）', async () => {
    const receipt = await callTool(A, 'engram_type', {
      action: 'label',
      id: anchor.id,
      labels: [D_CONTRACT, D_REGRESSION],
      facet: 'direction',
      family: WA,
      tagDescription: '写断言族内场景',
    })
    assert.equal(receipt.action, 'label', `回执 action 不对：${JSON.stringify(receipt)}`)
    for (const name of [D_CONTRACT, D_REGRESSION]) {
      assert.ok((receipt.labels || []).includes(name), `登记后方向「${name}」没挂上：${JSON.stringify(receipt.labels)}`)
    }
    assert.equal(receipt.tagWarning, undefined, `登记方向后报了 tagWarning：${receipt.tagWarning}`)
  })

  await check('S5-A4 A 记契约断言经验：added、回执带方向、无 tagWarning', async () => {
    const receipt = expectAdded(await callTool(A, 'engram_record', {
      intent: '给记录链路写契约断言',
      action: '按 engram_record 契约逐字段写契约断言',
      outcome: 'success',
      family: WA,
      context: [D_CONTRACT],
      typeName: '开发',
    }), '契约断言经验')
    contractRowId = receipt.id
    assert.deepEqual(receipt.tags, [D_CONTRACT], `回执方向不对：${JSON.stringify(receipt.tags)}`)
    assert.equal(receipt.tagWarning, undefined, `带已登记方向却报 tagWarning：${receipt.tagWarning}`)
    const row = visibleRows().find((item) => item.id === receipt.id)
    assert.ok(row !== undefined, '契约断言行没落盘')
    assert.equal(normalizeFamilyName(row.family), WA, `契约断言行族不对：${JSON.stringify(row.family)}`)
  })

  await check('S5-A5 方向已落盘：恰好两个 direction，归属族=写断言', async () => {
    const entries = directionEntries()
    assert.deepEqual(entries.map((item) => item.name).sort(), [D_CONTRACT, D_REGRESSION].sort(),
      `方向词表不对：${JSON.stringify(entries)}`)
    for (const item of entries) {
      assert.equal(normalizeFamilyName(item.family), WA, `方向「${item.name}」归属族不对：${JSON.stringify(item)}`)
    }
  })

  /* ------------------------------------------------------------------------ */
  /* B：冷启动，认到 A 登记的方向，engram_record 成功                              */
  /* ------------------------------------------------------------------------ */

  await check('S5-B1 B 冷启动 engram_record family=写断言 + 契约断言：added（ensureTagOverrides 冷启动可认方向）', async () => {
    const receipt = expectAdded(await callTool(B, 'engram_record', {
      intent: '冷启动进程按写断言族补契约断言',
      action: '冷启动按 engram_record 契约补写契约断言经验',
      outcome: 'success',
      family: WA,
      context: [D_CONTRACT],
      typeName: '开发',
    }), 'B 冷启动契约断言')
    assert.deepEqual(receipt.tags, [D_CONTRACT], `B 回执方向不对：${JSON.stringify(receipt.tags)}`)
    assert.equal(receipt.tagWarning, undefined, `B 冷启动把已登记方向当普通标签了：${receipt.tagWarning}`)
    const row = visibleRows().find((item) => item.id === receipt.id)
    assert.equal(normalizeFamilyName(row.family), WA, `B 写的行族不对：${JSON.stringify(row)}`)
    assert.equal(visibleRows().length, 3, `B 落库后行数不对：${visibleRows().length}`)
  })

  await check('S5-B2 B 仍是同一个真进程（没有重启），A 也仍存活', async () => {
    assert.equal(B.pid, bPid, 'B 的 pid 变了，不是同一个长驻进程')
    assert.equal(B.exited, false, 'B 中途退出了')
    assert.equal(A.pid, aPid, 'A 的 pid 变了，不是同一个长驻进程')
    assert.equal(A.exited, false, 'A 中途退出了')
  })

  await check('S5-B3 改名前的基线：library/_index.json 与落盘一致（total=3、族=写断言）', async () => {
    const index = indexJson()
    assert.equal(index.total, 3, `改名前 _index.json total 不对：${JSON.stringify(index)}`)
    assert.deepEqual(index.families.map((item) => normalizeFamilyName(item.family)), [WA],
      `改名前 _index.json 族清单不对：${JSON.stringify(index.families)}`)
    assert.equal(index.unfiled, 0, `改名前 _index.json 有未分族：${index.unfiled}`)
  })

  /* ------------------------------------------------------------------------ */
  /* A：同一长驻进程里 rename 写断言→写断言新                                    */
  /* ------------------------------------------------------------------------ */

  await check('S5-A6 A 原地 engram_family rename 写断言→写断言新：行与族一起改', async () => {
    const registryFile = path.join(dataDir, 'tag-registry.json')
    const registryBeforeRename = fs.readFileSync(registryFile, 'utf8')
    mtimeBeforeRename = fs.statSync(registryFile).mtimeMs
    const receipt = await callTool(A, 'engram_family', { action: 'rename', family: WA, newName: WA_NEW })
    assert.equal(receipt.target, WA_NEW, `rename 目标不对：${JSON.stringify(receipt)}`)
    assert.deepEqual(receipt.sources, [WA], `rename 来源不对：${JSON.stringify(receipt)}`)
    const mtimeAfter = fs.statSync(registryFile).mtimeMs
    // exFAT 的 mtime 粒度粗到一个写入周期内可能不变；产品按内容指纹发现跨进程改动，
    // 不能把严格 mtime 前进当作重载前提。这里验证内容变了且 mtime 没倒退，
    // B 是否真的在不重启时识别到变化由下面的 B4/B5 行为断言。
    assert.notEqual(fs.readFileSync(registryFile, 'utf8'), registryBeforeRename, 'rename 后词表内容没变')
    assert.ok(mtimeAfter >= mtimeBeforeRename, `rename 后词表 mtime 倒退（${mtimeBeforeRename} → ${mtimeAfter}）`)
    for (const row of visibleRows()) {
      assert.equal(normalizeFamilyName(row.family), WA_NEW, `rename 后行族没改：${JSON.stringify(row.family)}（${row.id}）`)
    }
    assert.deepEqual(familyNames(), [WA_NEW], `families.json 里还有别的族：${JSON.stringify(familyNames())}`)
  })

  await check('S5-A7 rename 同步迁移方向归属：两个方向都归 写断言新，旧族名下没有方向', async () => {
    const entries = directionEntries()
    assert.equal(entries.length, 2, `方向条数不对：${JSON.stringify(entries)}`)
    for (const item of entries) {
      assert.equal(normalizeFamilyName(item.family), WA_NEW, `方向「${item.name}」没迁到新族：${JSON.stringify(item)}`)
    }
    assert.ok(!entries.some((item) => normalizeFamilyName(item.family) === WA), '还有方向挂在旧族名下')
  })

  await check('S5-A8 旧族名从 families.json/创建记录/分片里消失，只剩 写断言新', async () => {
    assert.ok(!familyNames().includes(WA), `families.json 还有幽灵旧族：${JSON.stringify(familyNames())}`)
    assert.ok(!createdFamilies().includes(WA), `_created-families.json 还有旧族：${JSON.stringify(createdFamilies())}`)
    const libraryFiles = fs.readdirSync(path.join(dataDir, 'library'))
    assert.deepEqual(libraryFiles.filter((name) => name.startsWith(`${WA}~`)), [],
      `library 里还有旧族分片：${JSON.stringify(libraryFiles)}`)
    const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
    assert.deepEqual(manifest.buckets.map((item) => normalizeFamilyName(item.family)), [WA_NEW],
      `manifest.buckets 不对：${JSON.stringify(manifest.buckets)}`)
  })

  await check('S5-A9 rename 后 library/_index.json 与 manifest/分片一致（族清单/计数）', async () => {
    const index = indexJson()
    const expectedFamilies = [WA_NEW]
    assert.deepEqual(index.families.map((item) => normalizeFamilyName(item.family)), expectedFamilies,
      `rename 后 _index.json 族清单与落盘不一致：${JSON.stringify(index)}`)
    assert.equal(index.total, 3, `rename 后 _index.json total 与落盘不一致：${JSON.stringify(index)}`)
    assert.equal(index.unfiled, 0, `rename 后 _index.json 有未分族：${index.unfiled}`)
  })

  /* ------------------------------------------------------------------------ */
  /* B：不重启，mtime 重载后新族可用、旧族不可用                                 */
  /* ------------------------------------------------------------------------ */

  await check('S5-B4 B 不重启 engram_record family=写断言新 + 契约断言：added（mtime 重载）', async () => {
    const receipt = expectAdded(await callTool(B, 'engram_record', {
      intent: '改名后继续按新族写契约断言',
      action: '改名后在新族名下补契约断言记录',
      outcome: 'success',
      family: WA_NEW,
      context: [D_CONTRACT],
      typeName: '开发',
    }), 'B 新族契约断言')
    assert.deepEqual(receipt.tags, [D_CONTRACT], `B 新族回执方向不对：${JSON.stringify(receipt.tags)}`)
    assert.equal(receipt.tagWarning, undefined, `B 新族记录报了 tagWarning：${receipt.tagWarning}`)
    const row = visibleRows().find((item) => item.id === receipt.id)
    assert.equal(normalizeFamilyName(row.family), WA_NEW, `B 新族行族不对：${JSON.stringify(row)}`)
    assert.equal(visibleRows().length, 4, `B 新族落库后行数不对：${visibleRows().length}`)
  })

  await check('S5-B5 B 不重启 engram_record family=写断言 + 契约断言：被拒，不能往旧族落', async () => {
    const payload = await B.send('engram_record', {
      intent: '改名后仍用旧族写契约断言',
      action: '改名后误用旧族名字写契约断言',
      outcome: 'success',
      family: WA,
      context: [D_CONTRACT],
      typeName: '开发',
    })
    assert.equal(payload.ok, true, `旧族记录应该是业务拒记（不是异常）：${JSON.stringify(payload.error)}`)
    expectSkipped(payload.result, 'B 旧族契约断言')
    assert.ok(String(payload.result.reason).includes(WA_NEW), `拒记原因没指出方向已归新族：${payload.result.reason}`)
    assert.ok(String(payload.result.reason).includes(WA), `拒记原因没指出是哪个族不符：${payload.result.reason}`)
    assert.equal(visibleRows().length, 4, `旧族被拒后行数变了：${visibleRows().length}`)
    assert.ok(!visibleRows().some((row) => normalizeFamilyName(row.family) === WA), '旧族被拒后仍有行落在旧族')
  })

  await check('S5-B6 B 不重启 engram_record family=写断言 + 回归断言：同样被拒', async () => {
    const payload = await B.send('engram_record', {
      intent: '改名后旧族名配回归断言再试一次',
      action: '改名后误用旧族名字写回归断言',
      outcome: 'success',
      family: WA,
      context: [D_REGRESSION],
      typeName: '开发',
    })
    assert.equal(payload.ok, true, `旧族记录应该是业务拒记（不是异常）：${JSON.stringify(payload.error)}`)
    expectSkipped(payload.result, 'B 旧族回归断言')
    assert.equal(visibleRows().length, 4, `第二次旧族被拒后行数变了：${visibleRows().length}`)
  })

  await check('S5-B7 两次旧族拒收后：族清单只有 写断言新、注册表无旧族、方向全归新族', async () => {
    const list = await callTool(B, 'engram_family', { action: 'list' })
    assert.deepEqual(list.families.map((item) => normalizeFamilyName(item.family)), [WA_NEW],
      `B 视角族清单不对：${JSON.stringify(list.families)}`)
    assert.ok(!familyNames().includes(WA), `families.json 出现幽灵旧族：${JSON.stringify(familyNames())}`)
    for (const item of directionEntries()) {
      assert.equal(normalizeFamilyName(item.family), WA_NEW, `方向「${item.name}」归属不对：${JSON.stringify(item)}`)
    }
  })

  /* ------------------------------------------------------------------------ */
  /* C：冷启动做对象链                                                          */
  /* ------------------------------------------------------------------------ */

  C = launch('C')

  await check('S5-C1 C 冷启动 engram_object 用 写断言新 + 契约断言：create 成功', async () => {
    const receipt = await callTool(C, 'engram_object', {
      action: 'create',
      object: OBJECT_NEW,
      chain: [{ family: WA_NEW, direction: D_CONTRACT, note: '冷启动对象链' }],
    })
    assert.equal(receipt.action, 'create', `回执不对：${JSON.stringify(receipt)}`)
    assert.equal(receipt.steps, 1, `步数不对：${JSON.stringify(receipt)}`)
    assert.match(String(receipt.id || ''), /^ob_/u, `对象 id 形态不对：${JSON.stringify(receipt)}`)
  })

  await check('S5-C2 C engram_object show：族解析成 写断言新，方向仍是 契约断言', async () => {
    const view = await callTool(C, 'engram_object', { action: 'show', object: OBJECT_NEW })
    const steps = (((view.chains || [])[0] || {}).steps) || []
    assert.equal(steps.length, 1, `对象步数不对：${JSON.stringify(view)}`)
    assert.equal(normalizeFamilyName(steps[0].family), WA_NEW, `对象步族名不对：${JSON.stringify(steps[0])}`)
    assert.equal(steps[0].direction, D_CONTRACT, `对象步方向不对：${JSON.stringify(steps[0])}`)
  })

  await check('S5-C3 C 冷启动 engram_object 用旧 写断言 + 契约断言：明确拒（跨族方向）', async () => {
    const error = await expectToolError(C, 'engram_object', {
      action: 'create',
      object: OBJECT_OLD,
      chain: [{ family: WA, direction: D_CONTRACT, note: '旧族硬挂新方向' }],
    }, 'C 旧族对象')
    assert.ok(String(error.message).includes(WA_NEW), `拒收文案没指出方向属于新族：${error.message}`)
    assert.ok(String(error.message).includes(WA), `拒收文案没指出被用的旧族：${error.message}`)
  })

  await check('S5-C4 C 的拒收没写对象、没造幽灵旧族', async () => {
    assert.deepEqual(objectsOnDisk().map((item) => item.object), [OBJECT_NEW],
      `拒收后对象清单不对：${JSON.stringify(objectsOnDisk().map((item) => item.object))}`)
    assert.ok(!familyNames().includes(WA), `拒收后 families.json 出现旧族：${JSON.stringify(familyNames())}`)
    assert.ok(!createdFamilies().includes(WA), `拒收后 _created-families.json 出现旧族：${JSON.stringify(createdFamilies())}`)
    assert.deepEqual(directionEntries().map((item) => normalizeFamilyName(item.family)), [WA_NEW, WA_NEW],
      `拒收后方向归属被改：${JSON.stringify(directionEntries())}`)
  })

  /* ------------------------------------------------------------------------ */
  /* D：冷启动做全库收尾对账（旧族名在按族读路径上也要消失）                     */
  /* ------------------------------------------------------------------------ */

  D = launch('D')

  await check('S5-D1 D 冷启动 engram_family list：只剩 写断言新，计数=4', async () => {
    const list = await callTool(D, 'engram_family', { action: 'list' })
    assert.deepEqual(list.families.map((item) => [normalizeFamilyName(item.family), item.count]),
      [[WA_NEW, 4]], `收尾族清单不对：${JSON.stringify(list.families)}`)
  })

  await check('S5-D2 D 冷启动按旧族 engram_recall：明确报「没有这个族」', async () => {
    const error = await expectToolError(D, 'engram_recall', { family: WA, limit: 8 }, 'D 旧族召回')
    assert.match(String(error.message), /没有这个族/u, `旧族召回没明确报错：${error.message}`)
  })

  await check('S5-D3 D 冷启动按新族 engram_recall：取到 4 条，且都带 写断言新', async () => {
    const reply = await callTool(D, 'engram_recall', { family: WA_NEW, limit: 8 })
    assert.equal(reply.mode, 'family', `召回 mode 不对：${JSON.stringify(reply.mode)}`)
    assert.equal(reply.count, 4, `新族召回条数不对：${reply.count}`)
    for (const item of reply.candidates || []) {
      assert.equal(normalizeFamilyName(item.family), WA_NEW, `召回候选族名不对：${JSON.stringify(item)}`)
    }
  })

  /* ------------------------------------------------------------------------ */
  /* 最终读盘：无跨族方向、无幽灵旧族、无未分族                                 */
  /* ------------------------------------------------------------------------ */

  await check('S5-F1 全库行：4 条、全部有族=写断言新、没有未分族', async () => {
    const rows = visibleRows()
    assert.equal(rows.length, 4, `行数不对：${rows.length}`)
    for (const row of rows) {
      assert.equal(normalizeFamilyName(row.family), WA_NEW, `行 ${row.id} 族不对：${JSON.stringify(row.family)}`)
      assert.notEqual(normalizeFamilyName(row.family), '', `行 ${row.id} 未分族`)
    }
    const index = indexJson()
    assert.equal(index.unfiled, 0, `_index.json 还有未分族：${index.unfiled}`)
    assert.equal(index.total, 4, `_index.json 总数不对：${index.total}`)
  })

  await check('S5-F2 全库无跨族方向：每条经验里的方向都归它自己的族', async () => {
    const byName = new Map(directionEntries().map((item) => [item.name, normalizeFamilyName(item.family)]))
    assert.equal(byName.size, 2, `方向词表不是 2 条：${JSON.stringify([...byName])}`)
    for (const row of visibleRows()) {
      const rowFamily = normalizeFamilyName(row.family)
      for (const tag of Array.isArray(row.context) ? row.context : []) {
        if (!byName.has(tag)) continue
        assert.equal(byName.get(tag), rowFamily, `行 ${row.id} 的方向「${tag}」归 ${byName.get(tag)}，不属于 ${rowFamily}`)
      }
    }
    for (const item of directionEntries()) {
      assert.equal(normalizeFamilyName(item.family), WA_NEW, `方向「${item.name}」不在 写断言新：${JSON.stringify(item)}`)
    }
  })

  await check('S5-F3 全库无幽灵旧族：families.json / 创建记录 / 分片 / 清单都没有 写断言', async () => {
    assert.deepEqual(familyNames(), [WA_NEW], `families.json 不对：${JSON.stringify(familyNames())}`)
    assert.deepEqual(createdFamilies(), [WA_NEW], `_created-families.json 不对：${JSON.stringify(createdFamilies())}`)
    const libraryFiles = fs.readdirSync(path.join(dataDir, 'library'))
    assert.deepEqual(libraryFiles.filter((name) => name.endsWith('.jsonl') && name.startsWith(`${WA}~`)), [],
      `library 还有旧族分片：${JSON.stringify(libraryFiles)}`)
    const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'))
    const bucketFamilies = (Array.isArray(manifest.buckets) ? manifest.buckets : []).map((item) => normalizeFamilyName(item.family))
    assert.deepEqual([...new Set(bucketFamilies)], [WA_NEW], `manifest.buckets 不对：${JSON.stringify(manifest.buckets)}`)
  })
} catch (error) {
  // 场景驱动本身出错（子进程起不来/超时等）：记一条失败，保证报告仍能给出计数。
  failed += 1
  failures.push({ name: 'S5-场景驱动', detail: error && error.message ? error.message : String(error) })
  console.log('  FAIL S5-场景驱动')
  console.log(`       ${error && error.stack ? error.stack : error}`)
} finally {
  for (const proc of procs.slice().reverse()) {
    try { await proc.close() } catch { /* 清理失败不影响断言结论 */ }
  }
}

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

console.log('')
console.log(`PASS: ${passed} FAIL: ${failed}`)
if (failures.length > 0) {
  console.log('失败明细：')
  for (const item of failures) console.log(`- ${item.name} | ${item.detail}`)
}
process.exitCode = failed > 0 ? 1 : 0
