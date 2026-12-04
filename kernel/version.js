/**
 * 版本与启动自检（0.52 B-17）：装机链路原来纯手工，升级失败的信号只有弹窗一句。
 *
 * 这里只回答三件事，不改任何运行行为：
 * ① 三处版本对齐：正在跑的代码版本（模块加载时读到的 package.json）/ 磁盘上当前的
 *    包 package.json / 宿主 profile 对本包的依赖声明。手改 node_modules 里的版本号，
 *    running 与 installed 就会分叉，/health 与设置页都能看出来。
 * ② 本次加载注册了什么：工具名、启动耗时、被动召回档位。让「装的是 0.50 跑的也是
 *    0.50」「装了 9 个工具」变成可核对的事实，而不是凭印象。
 * ③ 缺件：可选模块加载失败时记下来（B-14 的降级路径），/health 与设置页据此提示。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_URL = new URL('../package.json', import.meta.url)
const PACKAGE_ROOT = path.dirname(fileURLToPath(PACKAGE_URL))

function readVersion(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (typeof raw.version === 'string' && raw.version !== '') return raw.version
  } catch {
    // 读不到就当没有：调用方自己判空。
  }
  return ''
}

// 模块加载时读一次，代表「进程里正在跑的这份代码」的版本。
const RUNNING_VERSION = readVersion(PACKAGE_URL) || '0.0.0'

/** 正在运行的代码版本（加载时快照，之后改文件不会变）。 */
export function runningVersionOf() {
  return RUNNING_VERSION
}

/** 磁盘上包 package.json 的版本（每次现读，用于发现手改/半装）。 */
export function installedVersionOf() {
  return readVersion(PACKAGE_URL)
}

/** 宿主 profile 的 package.json 里对本包的依赖声明；dev 直接跑包根或读不到时为 ''。 */
export function hostDependencyOf() {
  try {
    const profileJson = JSON.parse(fs.readFileSync(path.resolve(PACKAGE_ROOT, '..', '..', 'package.json'), 'utf8'))
    const deps = { ...(profileJson.dependencies || {}), ...(profileJson.devDependencies || {}) }
    for (const key of ['dsh-engram', 'dshEngram']) {
      if (typeof deps[key] === 'string' && deps[key] !== '') return deps[key]
    }
  } catch {
    // dev 目录不在 profile/node_modules 下：正常情况。
  }
  return ''
}

function plainVersion(value) {
  const match = String(value || '').trim().match(/^[~^]?\s*(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/)
  return match === null ? '' : match[1]
}

/**
 * 纯函数版对齐判断（测试用）。
 * consistent 只看 running 与 installed：宿主依赖常写 file: 路径，不能按版本号比。
 * hostMatch：依赖声明是普通版本号时才有值（null = 不可比）。
 */
export function versionReportOf({ running, installed, host }) {
  const run = String(running || '')
  const disk = String(installed || '')
  const declared = String(host || '')
  const hostPlain = plainVersion(declared)
  const consistent = run !== '' && disk !== '' && run === disk
  const hostMatch = hostPlain === '' ? null : hostPlain === disk
  return { running: run, installed: disk, host: declared, consistent, hostMatch }
}

export function versionReport() {
  return versionReportOf({
    running: RUNNING_VERSION,
    installed: installedVersionOf(),
    host: hostDependencyOf(),
  })
}

// 本次加载的启动信息 + 缺件清单（只有本进程有效）。
let boot = { tools: [], toolCount: 0, passiveMode: '', ms: 0 }
let missing = []

export function noteBoot(info = {}) {
  boot = {
    tools: Array.isArray(info.tools) ? info.tools.slice() : boot.tools,
    toolCount: Number(info.toolCount) || 0,
    passiveMode: String(info.passiveMode || ''),
    ms: Number(info.ms) || 0,
  }
}

export function noteMissing(moduleName, detail = '') {
  const name = String(moduleName || '').trim().replace(/^\.\//, '')
  if (name === '' || missing.some((item) => item.module === name)) return
  missing.push({ module: name, detail: String(detail).slice(0, 200) })
}

export function bootInfoOf() {
  return { ...boot, tools: boot.tools.slice(), missing: missing.map((item) => ({ ...item })) }
}

/** 测试专用：清掉模块级启动状态。 */
export function resetBootForTests() {
  boot = { tools: [], toolCount: 0, passiveMode: '', ms: 0 }
  missing = []
}
