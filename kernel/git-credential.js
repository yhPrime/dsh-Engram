/**
 * GitHub 凭据存取（0.52 B-15）：插件不把 token 落进 settings.json。
 *
 * 主路是系统凭据管理器（Windows 上即 GCM / DPAPI 后端）：
 *   - 存：`git credential approve`，把 protocol/host/username/password 交给 git 配置的 helper；
 *   - 取：`git credential fill`，推送/调 GitHub API 前临时取回，只留在内存里。
 * 兜底是系统 DPAPI 加密串（Windows PowerShell ConvertFrom-SecureString，同一用户可解）：
 * 凭据管理器不可用（没装 helper、被策略禁用）时才用，密文放 settings.json 的 git.tokenEnc。
 *
 * 本模块只处理「怎么拿/怎么存」，不碰 settings 文件本身；迁移与状态展示在 settings.js。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const CREDENTIAL_TIMEOUT_MS = 8000
export const DPAPI_TIMEOUT_MS = 15000
export const DEFAULT_HOST_URL = 'https://github.com'
/** 随包分发的 helper（0.53）：用绝对路径调用，不依赖全局 git 配置。 */
export const BUNDLED_HELPER_FILE = fileURLToPath(new URL('./credential-helper.mjs', import.meta.url))
const PROBE_TARGET = { protocol: 'https', host: 'engram-probe.invalid' }

const SEAL_SCRIPT = '$h=[Console]::In.ReadToEnd(); $b=ConvertTo-SecureString -String $h -AsPlainText -Force | ConvertFrom-SecureString; Write-Output $b'
const UNSEAL_SCRIPT = '$h=[Console]::In.ReadToEnd(); $s=ConvertTo-SecureString $h; Write-Output ([Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)))'

/** 只有 https 远端能交给 git 凭据管理器；ssh / 本机路径返回 null。 */
export function credentialTarget(repoUrl) {
  const url = String(repoUrl || '').trim()
  if (!/^https?:\/\//iu.test(url)) return null
  let host = ''
  try {
    host = new URL(url).hostname
  } catch {
    return null
  }
  if (host === '') return null
  return { protocol: 'https', host }
}

/** git credential 协议输入：每行 key=value，空行结尾。 */
export function credentialLines(target, extra = {}) {
  const lines = [`protocol=${target.protocol}`, `host=${target.host}`]
  for (const key of Object.keys(extra)) {
    if (extra[key] === undefined || extra[key] === null || extra[key] === '') continue
    lines.push(`${key}=${extra[key]}`)
  }
  return `${lines.join('\n')}\n\n`
}

/** 解析 git credential 输出（fill 的 stdout）。 */
export function parseCredential(text) {
  const fields = {}
  for (const line of String(text || '').split(/\r?\n/u)) {
    const at = line.indexOf('=')
    if (at <= 0) continue
    fields[line.slice(0, at).trim()] = line.slice(at + 1)
  }
  return fields
}

/** 给界面看的掩码：不落全量 token，也不把长度当秘密。 */
export function maskToken(token) {
  const value = String(token || '').trim()
  if (value === '') return ''
  if (value.length <= 8) return '****'
  return `${value.slice(0, 4)}…${value.slice(-4)}`
}

/** 粗判一段文本里有没有 GitHub token（验收用：settings.json 不应命中）。 */
export function isPlainToken(text) {
  return /gh[psor]_[A-Za-z0-9]{20,}/u.test(String(text || ''))
}

function runCommand(command, args, input, timeoutMs) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error && error.message ? error.message : error) })
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stdout, stderr })
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已经退出 */ }
      finish(-1)
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr.on('data', (chunk) => { stderr += String(chunk) })
    child.on('error', (error) => {
      stderr += String(error && error.message ? error.message : error)
      finish(-1)
    })
    child.on('close', (code) => finish(typeof code === 'number' ? code : -1))
    child.stdin.on('error', () => { /* 子进程提前退出时忽略 EPIPE */ })
    child.stdin.end(input)
  })
}

/** 向系统凭据管理器要 token；拿不到返回 null（不抛错、不打印内容）。 */
export async function fillCredential(repoUrl, options = {}) {
  const target = credentialTarget(repoUrl)
  if (target === null) return null
  const result = await runCommand(
    options.gitCommand || 'git',
    [...helperArgs(options), 'credential', 'fill'],
    credentialLines(target),
    Number(options.timeoutMs) || CREDENTIAL_TIMEOUT_MS,
  )
  if (result.code !== 0) return null
  const fields = parseCredential(result.stdout)
  const token = String(fields.password || '').trim()
  if (token === '') return null
  return { token, username: String(fields.username || '').trim(), source: 'git-credential' }
}

/** 把 token 交给系统凭据管理器。失败只回原因（不含 token）。 */
export async function approveCredential(repoUrl, token, options = {}) {
  const value = String(token || '').trim()
  if (value === '') return { ok: false, reason: '空 token' }
  const target = credentialTarget(repoUrl)
  if (target === null) return { ok: false, reason: '只有 https 远端能交给系统凭据管理器' }
  const result = await runCommand(
    options.gitCommand || 'git',
    [...helperArgs(options), 'credential', 'approve'],
    credentialLines(target, { username: options.username || 'x-access-token', password: value }),
    Number(options.timeoutMs) || CREDENTIAL_TIMEOUT_MS,
  )
  if (result.code !== 0) {
    const detail = String(result.stderr || '').trim().split(/\r?\n/u)[0] || '未知原因'
    return { ok: false, reason: `凭据管理器不可用（${detail.slice(0, 120)}）` }
  }
  // 0.53 修复（B-18 回归）：git 对「store 失败的 helper」仍然 exit 0（写入成败被吞掉），
  // 只判退出码会把失败当成功，随后调用方清掉 token/tokenEnc → token 静默丢失。
  // 写完用同一个 helper 读回校验；读不回或内容不一致都算失败，交给调用方走 DPAPI 兜底。
  const fill = typeof options.fill === 'function' ? options.fill : fillCredential
  const back = await fill(repoUrl, options)
  if (back === null || back === undefined || String(back.token || '') !== value) {
    return { ok: false, reason: '凭据管理器写入未生效（读回不一致）' }
  }
  return { ok: true, source: 'git-credential' }
}

export function dpapiAvailable(platform = process.platform) {
  return platform === 'win32'
}

/** DPAPI 加密（Windows）：返回密文串；不可用或失败返回 null。 */
export async function sealToken(token, options = {}) {
  const value = String(token || '')
  if (value === '' || !dpapiAvailable()) return null
  const result = await runCommand(
    options.powershellCommand || 'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', SEAL_SCRIPT],
    value,
    Number(options.dpapiTimeoutMs) || DPAPI_TIMEOUT_MS,
  )
  if (result.code !== 0) return null
  const sealed = result.stdout.trim()
  return sealed === '' ? null : sealed
}

/** DPAPI 解密：只在同一 Windows 用户下有效；失败返回 ''。 */
export async function unsealToken(sealed, options = {}) {
  const value = String(sealed || '').trim()
  if (value === '' || !dpapiAvailable()) return ''
  const result = await runCommand(
    options.powershellCommand || 'powershell',
    ['-NoProfile', '-NonInteractive', '-Command', UNSEAL_SCRIPT],
    value,
    Number(options.dpapiTimeoutMs) || DPAPI_TIMEOUT_MS,
  )
  if (result.code !== 0) return ''
  return result.stdout.trim()
}

function quoteArg(value) {
  return `"${String(value).replace(/"/gu, '\\"')}"`
}

/** git 的 `!` helper 语法：交给 shell 执行，路径有空格/中文都能过。 */
export function bundledHelperSpec(nodeCommand = process.execPath, helperFile = BUNDLED_HELPER_FILE) {
  return `!${quoteArg(nodeCommand)} ${quoteArg(helperFile)}`
}

function helperArgs(options = {}) {
  const spec = String(options.helperSpec || '').trim()
  if (spec === '') return []
  // 先置空再登记指定 helper：用户/系统可能全局配了别的 helper（如 GCM manager）。
  // 不重置的话 git 会把同一条凭据同时交给它们，approve 可能写进 A、fill 从 B 读回，
  // B-18 的「写完读回校验」就被绕过，测出来的成败也不是这个 helper 的。
  return ['-c', 'credential.helper=', '-c', `credential.helper=${spec}`]
}

/** wincred 是否真的能跑：没这个子命令时 git 会报 is not a git command。 */
export async function wincredAvailable(options = {}) {
  const result = await runCommand(
    options.gitCommand || 'git',
    ['-c', 'credential.helper=wincred', 'credential', 'fill'],
    credentialLines(PROBE_TARGET),
    Number(options.probeTimeoutMs) || 5000,
  )
  if (/is not a git command|not found|unknown/iu.test(result.stderr)) return false
  // 有 wincred 时 fill 只会因为「库里没有这条」而失败（exit 128 + could not read Username）。
  return result.code === 0 || /could not read (Username|Password)|no credentials/iu.test(result.stderr)
}

let cachedHelper = null

/**
 * 0.53：插件优先用系统 wincred（零体积、系统库），否则用随包 helper。
 * 两者都把凭据放进 Windows 凭据管理器，差别只在谁去写。
 */
export async function availableCredentialHelper(options = {}) {
  if (options.fresh !== true && cachedHelper !== null) return cachedHelper
  const probe = typeof options.wincred === 'function' ? options.wincred : wincredAvailable
  const found = (await probe(options)) === true
    ? { kind: 'system', spec: 'wincred' }
    : { kind: 'bundled', spec: bundledHelperSpec(options.nodeCommand, options.helperFile) }
  if (options.fresh !== true) cachedHelper = found
  return found
}

/** 测试用：清掉 helper 探测缓存。 */
export function resetCredentialHelperCache() {
  cachedHelper = null
}

/**
 * 系统有没有配置 git 凭据 helper（Windows 装 Git for Windows 通常就是 manager）。
 * 没配置时 `git credential approve` 会静默成功但什么都没存，所以要单独问一句。
 */
export async function credentialHelperOf(options = {}) {
  const result = await runCommand(
    options.gitCommand || 'git',
    ['config', '--get-all', 'credential.helper'],
    '',
    Number(options.timeoutMs) || CREDENTIAL_TIMEOUT_MS,
  )
  if (result.code !== 0) return ''
  return result.stdout.split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== '').join(' ')
}

let ephemeralSequence = 0

/**
 * 0.55（照 dsh-mnemon）：每次 git 调用临时写一个凭据 store 文件。
 * 参数里先用空的 `credential.helper=` 清空继承的 helper 链（否则会调到 GCM，
 * 多点登录时弹「Select an account」），再挂 `store --file=<临时文件>`；
 * 调用方用 finally 调 cleanup() 删除，token 不落 argv、不写系统凭据库。
 */
export function ephemeralCredentialArgs(repoUrl, token, options = {}) {
  const value = String(token || '').trim()
  const target = credentialTarget(repoUrl)
  if (value === '' || target === null) return { args: [], file: '', cleanup: () => {} }
  ephemeralSequence += 1
  const dir = String(options.dir || os.tmpdir())
  const file = path.join(dir, `.engram-credentials.${process.pid}.${ephemeralSequence}.tmp`)
  fs.writeFileSync(file, `https://x-access-token:${encodeURIComponent(value)}@${target.host}\n`, { encoding: 'utf8', mode: 0o600 })
  return {
    args: [
      '-c', 'credential.helper=',
      '-c', `credential.helper=store --file=${quoteArg(file)}`,
      '-c', 'credential.useHttpPath=false',
    ],
    file,
    cleanup: () => {
      try { fs.rmSync(file, { force: true }) } catch { /* 已经删掉 */ }
    },
  }
}

/**
 * 取 token 的统一顺序：调用方显式传的（仅内存）→ DPAPI 密文 → 空。
 * 0.55 起默认不再向系统凭据管理器要 token：那会拉起 GCM 的账号选择框。
 * 只有调用方显式传 fill 时才走旧路径（一次性迁移/测试用）。
 * 返回 {token, source}，source 只用于审计与界面状态，不含 token 本身。
 */
export async function resolveToken(repoUrl, options = {}) {
  const inline = String(options.token || '').trim()
  if (inline !== '') return { token: inline, source: 'inline' }
  if (typeof options.fill === 'function') {
    const found = await options.fill(String(repoUrl || '').trim() || DEFAULT_HOST_URL, options)
    if (found !== null && found !== undefined && String(found.token || '') !== '') {
      return { token: String(found.token), source: found.source || 'git-credential' }
    }
  }
  const sealed = String(options.tokenEnc || '').trim()
  if (sealed !== '') {
    const unseal = typeof options.unseal === 'function' ? options.unseal : unsealToken
    const plain = await unseal(sealed, options)
    if (typeof plain === 'string' && plain !== '') return { token: plain, source: 'encrypted' }
  }
  return { token: '', source: 'none' }
}
