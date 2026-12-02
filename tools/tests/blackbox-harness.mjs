/**
 * 0.20.6 黑盒 API 测试 harness（只走公开 HTTP / CLI，不 import kernel 内部模块）。
 *
 * 用法：
 *   isolateHome()      隔离 DSH_HOME（settings / 数据根都落到临时目录）
 *   startApi(config)   用 ui/shell.js 的公开 createApi 起本地 HTTP
 *   tempDir(prefix)    临时目录
 *   call / raw         发请求（自动 JSON，返回 { status, json, text }）
 *
 * 说明：createApi 是 ui/shell.js 的公开导出（API 文档约定的外壳入口），
 * harness 只依赖它，不直接调用 kernel 函数，也不读实现细节。
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { pathToFileURL, fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
export const worktreeRoot = path.join(here, '..', '..')
const shellPath = path.join(worktreeRoot, 'ui', 'shell.js')

let shellModule = null

export function tempDir(prefix = 'bb0206-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/** 每个测试文件/场景用自己的 DSH_HOME，避免读到本机真实 settings。 */
export function isolateHome() {
  const home = tempDir('bb0206-home-')
  process.env.DSH_HOME = home
  delete process.env.ENGRAM_DATA_DIR
  return home
}

/**
 * 真实 .exp 目录：环境变量优先（ENGRAM_REAL_EXP / ENGRAM_REAL_EXP_DIR / REAL_EXP），
 * 其次 ~/WorkDeepSeek/.exp；Windows 无变量且目录不存在时保留作者本机路径回退。
 */
export function realExpPath() {
  const configured = String(process.env.ENGRAM_REAL_EXP || process.env.ENGRAM_REAL_EXP_DIR || process.env.REAL_EXP || '').trim()
  if (configured !== '') return /\.json$/iu.test(configured) ? path.dirname(configured) : configured
  const candidate = path.join(os.homedir(), 'WorkDeepSeek', '.exp')
  if (fs.existsSync(candidate)) return candidate
  if (process.platform === 'win32') return 'C:\\Users\\yh\\WorkDeepSeek\\.exp'
  return candidate
}

export async function loadShell() {
  if (shellModule !== null) return shellModule
  shellModule = await import(pathToFileURL(shellPath).href)
  return shellModule
}

/**
 * 起一个本地 API 服务。
 * @param {object} config - createApi 的 config；`{source:'live', dataDir}` 或 `{source:'live'}`（走 settings.currentRoot）
 */
export async function startApi(config = {}) {
  const { createApi, API_PREFIX } = await loadShell()
  const server = http.createServer(createApi(config))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const prefix = `http://127.0.0.1:${port}${API_PREFIX}`

  async function raw(route, options = {}) {
    const response = await fetch(`${prefix}${route}`, {
      method: options.method || 'GET',
      headers: options.headers || (options.body === undefined ? {} : { 'content-type': 'application/json' }),
      body: options.rawBody !== undefined ? options.rawBody : (options.body === undefined ? undefined : JSON.stringify(options.body)),
    })
    const text = await response.text()
    let json = null
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
    return { status: response.status, json, text }
  }

  async function close() {
    await new Promise((resolve) => server.close(resolve))
  }

  return { server, port, prefix, call: raw, close }
}

/** 起服务 → 执行 → 一定关闭。 */
export async function withApi(config, fn) {
  const api = await startApi(config)
  try {
    return await fn(api)
  } finally {
    await api.close()
  }
}

/** 目录内容哈希快照（跳过 .locks/.cache/*.tmp），用于验证「没碰文件」。 */
export function snapshotHashes(dir) {
  const out = new Map()
  const walk = (current, prefix) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.locks' || entry.name === '.cache' || entry.name.endsWith('.tmp')) continue
      const full = path.join(current, entry.name)
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (entry.isDirectory()) walk(full, rel)
      else out.set(rel, fs.readFileSync(full))
    }
  }
  if (fs.existsSync(dir)) walk(dir, '')
  return out
}

export function hashText(bufferOrText) {
  return createHash('sha1').update(bufferOrText).digest('hex')
}
