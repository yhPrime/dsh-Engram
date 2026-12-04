#!/usr/bin/env node
/**
 * 0.53：随插件分发的 git credential helper（不动全局 git 配置）。
 *
 * 由 git 以 `helper get|store|erase` 调用，凭据走 stdin 的 key=value 协议；
 * 后端是 Windows 凭据管理器（advapi32 CredWrite/CredRead/CredDelete，target 沿用
 * wincred 的 `git:<protocol>://<host>` 约定），因此和系统 helper 读同一处。
 * 非 Windows 或 PowerShell 不可用时静默无操作（exit 0），由插件侧的 DPAPI 兜底。
 * 任何分支都不把凭据写进 argv、日志或错误信息。
 */
import { spawn } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const PS_TIMEOUT_MS = 15000

const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$src = @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class EngramCred {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public long LastWritten; public int CredentialBlobSize; public IntPtr CredentialBlob;
    public int Persist; public int AttributeCount; public IntPtr Attributes;
    public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredWriteW(ref CREDENTIAL cred, int flags);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredReadW(string target, int type, int flags, out IntPtr cred);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  public static extern bool CredDeleteW(string target, int type, int flags);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern void CredFree(IntPtr buf);
  public static bool Write(string target, string user, string secret) {
    byte[] b = Encoding.Unicode.GetBytes(secret);
    CREDENTIAL c = new CREDENTIAL();
    c.Type = 1; c.TargetName = target; c.UserName = user; c.Persist = 2;
    c.CredentialBlobSize = b.Length;
    c.CredentialBlob = Marshal.AllocHGlobal(b.Length);
    Marshal.Copy(b, 0, c.CredentialBlob, b.Length);
    try { return CredWriteW(ref c, 0); }
    finally { Marshal.FreeHGlobal(c.CredentialBlob); }
  }
  public static string Read(string target) {
    IntPtr p;
    if (!CredReadW(target, 1, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      return (c.UserName ?? "") + "\u0001" + Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
    } finally { CredFree(p); }
  }
  public static bool Delete(string target) { return CredDeleteW(target, 1, 0); }
}
"@
Add-Type -TypeDefinition $src -Language CSharp
$req = ([Console]::In.ReadToEnd()) | ConvertFrom-Json
switch ($req.op) {
  'store' { if ([EngramCred]::Write($req.target, $req.user, $req.pass)) { 'OK' } else { 'ERR' } }
  'erase' { if ([EngramCred]::Delete($req.target)) { 'OK' } else { 'MISS' } }
  'get' {
    $v = [EngramCred]::Read($req.target)
    if ($v -eq $null) { 'MISS' } else { 'VAL' + $v }
  }
}
`
const PS_ENCODED = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64')

/** git credential 协议输入：key=value 行 + 空行。 */
function readFields(text) {
  const out = {}
  for (const line of String(text || '').split(/\r?\n/u)) {
    const at = line.indexOf('=')
    if (at <= 0) continue
    out[line.slice(0, at).trim()] = line.slice(at + 1)
  }
  return out
}

export function vaultTargetOf(fields) {
  const protocol = String(fields.protocol || 'https').trim() || 'https'
  const host = String(fields.host || '').trim()
  if (host === '') return ''
  return `git:${protocol}://${host}`
}

function runPowerShell(payload, timeoutMs = PS_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let child
    try {
      child = spawn('powershell', ['-NoProfile', '-NonInteractive', '-EncodedCommand', PS_ENCODED], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    } catch {
      resolve('')
      return
    }
    let out = ''
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(out.trim())
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已退出 */ }
      finish()
    }, timeoutMs)
    child.stdout.on('data', (chunk) => { out += String(chunk) })
    child.stderr.on('data', () => { /* 错误只影响成败，不回显 */ })
    child.on('error', finish)
    child.on('close', finish)
    child.stdin.on('error', () => { /* EPIPE */ })
    child.stdin.end(JSON.stringify(payload))
  })
}

/** 后端取：返回 {username, password} 或 null。 */
export async function vaultGet(target) {
  if (target === '' || process.platform !== 'win32') return null
  const out = await runPowerShell({ op: 'get', target })
  if (!out.startsWith('VAL')) return null
  const body = out.slice(3)
  const at = body.indexOf('\u0001')
  if (at < 0) return null
  return { username: body.slice(0, at), password: body.slice(at + 1) }
}

/** 后端存：成功 true。 */
export async function vaultStore(target, username, password) {
  if (target === '' || process.platform !== 'win32') return false
  const out = await runPowerShell({ op: 'store', target, user: username, pass: password })
  return out === 'OK'
}

/** 后端删：成功 true。 */
export async function vaultErase(target) {
  if (target === '' || process.platform !== 'win32') return false
  const out = await runPowerShell({ op: 'erase', target })
  return out === 'OK'
}

async function main() {
  const mode = String(process.argv[2] || 'get').trim()
  const fields = readFields(await new Promise((resolve) => {
    let text = ''
    process.stdin.on('data', (chunk) => { text += String(chunk) })
    process.stdin.on('end', () => resolve(text))
    process.stdin.on('error', () => resolve(text))
  }))
  const target = vaultTargetOf(fields)
  if (target === '') return
  if (mode === 'store') {
    const password = String(fields.password || '')
    if (password === '') return
    const stored = await vaultStore(target, String(fields.username || 'x-access-token'), password)
    // 0.53 修复（B-18 回归）：写失败必须显式非零退出，否则 git 与插件都会以为存成功了。
    // 只回固定文案，不回显 token；git 仍会按自己的退出码继续，插件的读回校验负责最终判定。
    if (stored !== true) {
      process.exitCode = 1
      process.stderr.write('credential store failed\n')
    }
    return
  }
  if (mode === 'erase') {
    await vaultErase(target)
    return
  }
  const found = await vaultGet(target)
  if (found === null || found.password === '') return
  process.stdout.write(`username=${found.username}\npassword=${found.password}\n`)
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href
  } catch {
    return false
  }
})()
// 被测试 import 时不读 stdin，只有 git 直接调用才走协议。
if (invokedDirectly && process.stdin.isTTY !== true) {
  main().catch(() => { /* 静默：git 会按「没有凭据」继续 */ })
}
