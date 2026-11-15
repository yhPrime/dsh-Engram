/**
 * 黑盒测试脚手架（0.20.x）
 *
 * 设计原则：
 *  - **只从用户可见入口进**：npm pack 产物 → 解压 → 包入口 apply / HTTP 面板 API；
 *  - **不读实现源码**：需要知道 API 形状时，用运行时探测（Object.keys / 试调）而不是看代码；
 *  - **不碰真实数据**：所有数据根都在 `os.tmpdir()` 下的隔离目录，DSH_HOME 也指向临时目录；
 *  - **不装进当前 profile**：只解压 tgz 后 `import`，不进 node_modules。
 *
 * 沙箱注意：Node 在这里用 `stdio: 'pipe'` 起子进程会 EPERM，所以 npm pack / tar 一律
 * `stdio: 'inherit'`；子进程输出直接进测试日志。
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 起一个临时工作根（内含 pkg/ extract/ 与各测试用的数据根）。 */
export function makeWorkRoot(tag = 'dsh-engram-blackbox') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `${tag}-${stamp}-`))
  for (const name of ['pkg', 'extract', 'npm-cache', 'homes']) {
    fs.mkdirSync(path.join(root, name), { recursive: true })
  }
  return root
}

/**
 * `npm pack` 出 tgz 再解压到 `<workRoot>/extract/package`。
 *
 * 沙箱里 Node 起子进程只能用 `stdio: 'inherit'`（pipe 会 EPERM），而且 **不能** 走
 * `cmd.exe /c "..."` 拼引号（npm 会把引号当路径一部分）。这里直接用 node 跑 npm-cli.js。
 * @returns {{tgz: string, pkgRoot: string, pkgFiles: string[]}}
 */
export function packAndExtract(repoRoot, workRoot) {
  const pkgDir = path.join(workRoot, 'pkg')
  const cache = path.join(workRoot, 'npm-cache')
  const env = { ...process.env, npm_config_cache: cache, npm_config_update_notifier: 'false' }
  const npmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js')
  if (!fs.existsSync(npmCli)) throw new Error(`找不到 npm-cli.js：${npmCli}`)
  execFileSync(process.execPath, [npmCli, 'pack', '--pack-destination', pkgDir], { cwd: repoRoot, stdio: 'inherit', env })
  const tarballs = fs.readdirSync(pkgDir).filter((name) => name.endsWith('.tgz')).map((name) => path.join(pkgDir, name))
  if (tarballs.length === 0) throw new Error(`npm pack 没有产出 tgz：${pkgDir}`)
  const tgz = tarballs.sort().at(-1)
  const extract = path.join(workRoot, 'extract')
  execFileSync('tar', ['-xzf', tgz, '-C', extract], { stdio: 'inherit' })
  const pkgRoot = path.join(extract, 'package')
  if (!fs.existsSync(path.join(pkgRoot, 'package.json'))) throw new Error(`tgz 解压后没有 package.json：${pkgRoot}`)
  return { tgz, pkgRoot, pkgFiles: walkFiles(pkgRoot) }
}

/** 递归列出目录下的相对文件路径（用 / 分隔，和 tar 列表口径一致）。 */
export function walkFiles(root) {
  const out = []
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) walk(path.join(dir, entry.name), rel)
      else out.push(rel)
    }
  }
  walk(root, '')
  return out.sort()
}

/** 隔离的 DSH_HOME：必须在 import 包模块之前调用。 */
export function useIsolatedHome(workRoot, name = 'default') {
  const home = path.join(workRoot, 'homes', name)
  fs.mkdirSync(home, { recursive: true })
  process.env.DSH_HOME = home
  delete process.env.ENGRAM_DATA_DIR
  return home
}

/** 动态 import 包里的某个文件（黑盒：只知道导出路径）。 */
export function importFromPkg(pkgRoot, rel) {
  const file = path.join(pkgRoot, rel)
  return import(`file:///${file.replace(/\\/g, '/')}`)
}

/** 假 HTTP 请求/响应 + 调 shell 的 handleRequest（完全走面板同一入口）。 */
export function makeCaller({ handleRequest, prefix }) {
  const mkRes = () => ({
    statusCode: 0,
    body: '',
    setHeader() {},
    end(body) { this.body = String(body === undefined || body === null ? '' : body) },
  })
  return async function call(source, route, method = 'GET', body) {
    const res = mkRes()
    const req = {
      url: `${prefix}${route}`,
      method,
      async *[Symbol.asyncIterator]() {
        if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8')
      },
    }
    await handleRequest(req, res, source)
    return { status: res.statusCode, payload: safeJson(res.body) }
  }
}

function safeJson(text) {
  try { return JSON.parse(text) } catch { return { raw: text } }
}

/**
 * 测试套件：check（必须绿）/ bug（已知产品缺陷，红用例）/ note（记录但不算）。
 * 退出码：0 = 契约检查全绿（已知 BUG 照常标注）；1 = 契约检查有回归；2 = 脚手架/环境错误。
 */
export function createSuite(options = {}) {
  const strict = options.strict === true
  const results = []
  const logs = []
  let current = ''

  const record = (kind, id, name, error, extra = {}) => {
    results.push({ kind, id, name, ok: error === undefined, error, ...extra })
    if (kind === 'bug') {
      if (error === undefined) console.log(`  ok   [${id}] ${name}（已修复）`)
      else {
        console.log(`  RED  [${id}] ${name}`)
        console.log(`       证据：${error.message}`)
        if (extra.repro) console.log(`       最小复现：${extra.repro}`)
      }
      return
    }
    if (error === undefined) console.log(`  ok   [${id}] ${name}`)
    else {
      console.log(`  FAIL [${id}] ${name}`)
      console.log(`       ${error && error.stack ? error.stack.split('\n').slice(0, 4).join('\n       ') : error}`)
    }
  }

  return {
    section(title) { current = title; console.log(`\n== ${title} ==`) },
    note(text) { logs.push(text); console.log(`  ·    ${text}`) },
    check(id, name, fn) {
      try { fn(); record('check', id, name) } catch (error) { record('check', id, name, error) }
    },
    async checkAsync(id, name, fn) {
      try { await fn(); record('check', id, name) } catch (error) { record('check', id, name, error) }
    },
    bug(id, name, fn, repro = '' ) {
      try { fn(); record('bug', id, name, undefined, { repro }) } catch (error) { record('bug', id, name, error, { repro }) }
    },
    async bugAsync(id, name, fn, repro = '') {
      try { await fn(); record('bug', id, name, undefined, { repro }) } catch (error) { record('bug', id, name, error, { repro }) }
    },
    get current() { return current },
    summary() {
      const checks = results.filter((item) => item.kind === 'check')
      const bugs = results.filter((item) => item.kind === 'bug')
      const failedChecks = checks.filter((item) => !item.ok)
      const openBugs = bugs.filter((item) => !item.ok)
      const fixedBugs = bugs.filter((item) => item.ok)
      console.log('\n================ 汇总 ================')
      console.log(`契约检查：${checks.length - failedChecks.length}/${checks.length} 通过`)
      console.log(`已知 BUG 用例：${openBugs.length} 红 / ${fixedBugs.length} 已修复（共 ${bugs.length}）`)
      if (failedChecks.length > 0) {
        console.log('契约回归：')
        for (const item of failedChecks) console.log(`  - [${item.id}] ${item.name}`)
      }
      if (openBugs.length > 0) {
        console.log('未修复产品 BUG：')
        for (const item of openBugs) console.log(`  - [${item.id}] ${item.name}`)
      }
      const exitCode = failedChecks.length > 0 || (strict && openBugs.length > 0) ? 1 : 0
      console.log(`退出码：${exitCode}${strict ? '（strict：已知 BUG 也算失败）' : ''}`)
      return { exitCode, results, failedChecks, openBugs, fixedBugs }
    },
  }
}

/** 造一个「旧字段库」：单文件 exp-lib.json，行只有 0.19 时代的字段。 */
export function writeLegacyLibrary(dataDir, options = {}) {
  fs.mkdirSync(dataDir, { recursive: true })
  const rows = options.rows || [
    { id: 'ex_old_1', intent: '用 DSH-Engram 修插件', action: '改内核', typeId: 'ty_custom', typeName: '我的分类', outcome: 'success', G: 0.8, ts: '2026-11-01T00:00:00.000Z', lastSeenAt: '2026-11-01T00:00:00.000Z', note: '旧字段库', context: ['DSH-Engram', '代码'] },
    { id: 'ex_old_2', intent: '给 DSH-Engram 加能力', action: '加工具', typeId: 'ty_custom', typeName: '我的分类', outcome: 'success', G: 0.9, ts: '2026-11-02T00:00:00.000Z', lastSeenAt: '2026-11-02T00:00:00.000Z', context: ['DSH-Engram', '校验'] },
  ]
  const lib = {
    version: 1,
    types: [
      { id: 'ty_custom', name: '我的分类', description: '' },
      { id: 'ty_other', name: '未分类', system: true },
    ],
    experiences: rows,
  }
  const file = path.join(dataDir, 'exp-lib.json')
  fs.writeFileSync(file, JSON.stringify(lib, null, 2), 'utf8')
  return { file, lib }
}

/** 造一个「坏 manifest」库（JSON 语法错）。 */
export function writeCorruptManifest(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'buckets'), { recursive: true })
  const file = path.join(dataDir, 'manifest.json')
  fs.writeFileSync(file, '{ this is not json', 'utf8')
  return file
}

/** 造一个「manifest 声明 3 条、分片文件缺失」的库（对照：这种损坏必须报错）。 */
export function writeMissingBucketLibrary(dataDir) {
  fs.mkdirSync(path.join(dataDir, 'buckets'), { recursive: true })
  const manifest = {
    schema: 2,
    version: 1,
    types: [{ id: 'ty_other', name: '未分类', system: true }],
    buckets: [{ file: 'buckets/ty_other.0.jsonl', typeId: 'ty_other', count: 3 }],
    clusters: [],
    pending: [],
    recent: [],
    stats: {},
    cold: null,
  }
  const file = path.join(dataDir, 'manifest.json')
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2), 'utf8')
  return file
}

/** 目录里数据文件的「大小 + mtime」指纹（证明只读要求没被违反）。 */
export function dataFingerprint(dataDir) {
  const out = []
  const walk = (dir, prefix) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '.locks' || entry.name === '.cache' || entry.name.endsWith('.tmp')) continue
      const full = path.join(dir, entry.name)
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) walk(full, rel)
      else {
        const stat = fs.statSync(full)
        out.push(`${rel}|${stat.size}|${stat.mtimeMs}`)
      }
    }
  }
  if (fs.existsSync(dataDir)) walk(dataDir, '')
  return out.sort().join('\n')
}
