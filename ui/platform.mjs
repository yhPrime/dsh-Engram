/**
 * exp-ui 跨平台外壳工具：打开系统浏览器、写系统剪贴板。
 *
 * 目标平台：
 * - Windows：explorer.exe / clip.exe
 * - WSL：/mnt/c/Windows/explorer.exe、/mnt/c/Windows/System32/clip.exe；
 *        WSLg 下优先用 wl-copy，其次 xclip / xsel
 * - Linux：xdg-open；剪贴板 wl-copy → xclip → xsel
 *
 * 约定：对外函数都不抛异常，失败一律返回 false；子进程 detached + unref，
 * 并自带约 1 秒超时，避免系统工具缺失或卡住时把 UI 一起拖死。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'

const WIN = process.platform === 'win32'
const DARWIN = process.platform === 'darwin'
const LINUX = process.platform === 'linux'

/** 默认超时：系统工具正常时远小于 1 秒，卡住时 1 秒后放弃。 */
const DEFAULT_TIMEOUT_MS = 1000

export function isWin() {
  return WIN
}

export function isLinux() {
  return LINUX
}

/** WSL 也是 linux：用 WSL_DISTRO_NAME 或 /proc/version 里的 microsoft 标记判断。 */
export function isWsl() {
  if (!LINUX) return false
  if (String(process.env.WSL_DISTRO_NAME || '').trim() !== '') return true
  try {
    return /microsoft/iu.test(fs.readFileSync('/proc/version', 'utf8'))
  } catch {
    return false
  }
}

/**
 * PATH 里是否有可执行命令（同步探测，不启动子进程）。
 * 传绝对路径时只检查该文件。
 */
export function hasCommand(name) {
  const command = String(name === null || name === undefined ? '' : name).trim()
  if (command === '') return false
  if (command.includes('/') || command.includes('\\')) {
    try {
      const stat = fs.statSync(command)
      if (!stat.isFile()) return false
      fs.accessSync(command, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter((dir) => dir !== '')
  // Windows 的 PATHEXT 要把扩展名补上；同时保留不带扩展名的尝试（clip.exe 这类已经写全的）。
  const exts = WIN ? ['', ...String(process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter((ext) => ext !== '')] : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      try {
        const candidate = path.join(dir, command + ext)
        const stat = fs.statSync(candidate)
        if (!stat.isFile()) continue
        fs.accessSync(candidate, fs.constants.X_OK)
        return true
      } catch {
        // 继续找下一个候选
      }
    }
  }
  return false
}

/**
 * 启动一个脱离父进程的子进程。
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeoutMs?: number, waitExit?: boolean, input?: string }} [options]
 *   waitExit=false：spawn 成功即 resolve(true)，用于打开浏览器；
 *   waitExit=true：退出码 0 才 resolve(true)，用于写剪贴板。
 * @returns {Promise<boolean>} 任何失败（命令不存在/超时/非零退出）都是 false。
 */
export function runDetached(command, args = [], options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS
  const waitExit = options.waitExit === true
  const input = options.input === undefined || options.input === null ? null : String(options.input)
  return new Promise((resolve) => {
    let settled = false
    let timer = null
    let child = null
    const finish = (ok) => {
      if (settled) return
      settled = true
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
      resolve(ok)
    }
    try {
      child = spawn(command, args, {
        detached: true,
        stdio: input === null ? 'ignore' : ['pipe', 'ignore', 'ignore'],
        windowsHide: true,
      })
    } catch {
      finish(false)
      return
    }
    timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // 已经退出
      }
      finish(false)
    }, timeoutMs)
    if (typeof timer.unref === 'function' && !waitExit) timer.unref()
    child.once('error', () => finish(false))
    if (!waitExit) {
      child.once('spawn', () => {
        try {
          child.unref()
        } catch {
          // 忽略
        }
        finish(true)
      })
      return
    }
    child.once('exit', (code, signal) => finish(code === 0 && signal === null))
    if (input !== null) {
      try {
        child.stdin.on('error', () => {})
        child.stdin.end(input)
      } catch {
        finish(false)
      }
    }
  })
}

/** 打开 https:// 浏览器页；非 http(s) 或任何失败返回 false。 */
export async function openExternal(url) {
  const target = String(url === null || url === undefined ? '' : url).trim()
  if (!/^https?:\/\//iu.test(target)) return false
  let command = ''
  let args = []
  if (WIN) {
    command = 'explorer.exe'
    args = [target]
  } else if (DARWIN) {
    command = 'open'
    args = [target]
  } else if (isWsl()) {
    const explorer = '/mnt/c/Windows/explorer.exe'
    command = fs.existsSync(explorer) ? explorer : 'explorer.exe'
    args = [target]
  } else {
    command = 'xdg-open'
    args = [target]
  }
  return await runDetached(command, args)
}

/** 该平台可用的剪贴板命令，按优先级排列；WSL 在 Linux 方案后回退到 Windows clip.exe。 */
function clipboardCandidates() {
  if (WIN) return [{ command: 'clip', args: [] }]
  if (DARWIN) return [{ command: 'pbcopy', args: [] }]
  const candidates = []
  if (hasCommand('wl-copy')) candidates.push({ command: 'wl-copy', args: [] })
  if (hasCommand('xclip')) candidates.push({ command: 'xclip', args: ['-selection', 'clipboard'] })
  if (hasCommand('xsel')) candidates.push({ command: 'xsel', args: ['--clipboard', '--input'] })
  if (isWsl()) {
    const clip = '/mnt/c/Windows/System32/clip.exe'
    if (fs.existsSync(clip)) candidates.push({ command: clip, args: [] })
    else if (hasCommand('clip.exe')) candidates.push({ command: 'clip.exe', args: [] })
  }
  return candidates
}

/** 把文本写进系统剪贴板；空文本或所有方案都失败返回 false。 */
export async function copyToClipboard(text) {
  const value = String(text === null || text === undefined ? '' : text)
  if (value === '') return false
  for (const candidate of clipboardCandidates()) {
    const ok = await runDetached(candidate.command, candidate.args, {
      waitExit: true,
      timeoutMs: DEFAULT_TIMEOUT_MS,
      input: value,
    })
    if (ok) return true
  }
  return false
}
