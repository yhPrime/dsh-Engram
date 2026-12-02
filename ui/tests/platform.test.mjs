/**
 * ui/platform.mjs 的跨平台行为测试（不依赖具体桌面环境）。
 *
 * 只验证：平台判定、命令探测、子进程超时/失败不抛异常、
 * 外部打开与剪贴板在非法输入下安全返回 false。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyToClipboard, hasCommand, isLinux, isWin, isWsl, openExternal, runDetached } from '../platform.mjs'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

function expectedWsl() {
  if (process.platform !== 'linux') return false
  if (String(process.env.WSL_DISTRO_NAME || '').trim() !== '') return true
  try {
    return /microsoft/iu.test(fs.readFileSync('/proc/version', 'utf8'))
  } catch {
    return false
  }
}

await check('平台判定互斥且与 process.platform 一致', () => {
  assert.equal(isWin(), process.platform === 'win32')
  assert.equal(isLinux(), process.platform === 'linux')
  assert.equal(isWsl(), expectedWsl())
  assert.ok(!(isWin() && isLinux()))
})

await check('hasCommand 认得绝对路径，不存在的命令为 false', () => {
  assert.equal(hasCommand(process.execPath), true)
  assert.equal(hasCommand('eng_no_such_command_xyz'), false)
  assert.equal(hasCommand(''), false)
})

await check('runDetached：正常退出（waitExit）返回 true', async () => {
  const ok = await runDetached(process.execPath, ['-e', 'process.exit(0)'], { waitExit: true, timeoutMs: 5000 })
  assert.equal(ok, true)
})

await check('runDetached：非零退出返回 false', async () => {
  const ok = await runDetached(process.execPath, ['-e', 'process.exit(3)'], { waitExit: true, timeoutMs: 5000 })
  assert.equal(ok, false)
})

await check('runDetached：超时约 1s 返回 false 且不抛异常', async () => {
  const startedAt = Date.now()
  const ok = await runDetached(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { waitExit: true, timeoutMs: 150 })
  assert.equal(ok, false)
  assert.ok(Date.now() - startedAt < 3000)
})

await check('runDetached：命令不存在返回 false', async () => {
  const ok = await runDetached('eng_no_such_command_xyz', [])
  assert.equal(ok, false)
})

await check('openExternal：非 http(s) 或空串返回 false', async () => {
  assert.equal(await openExternal(''), false)
  assert.equal(await openExternal('file:///etc/passwd'), false)
})

await check('copyToClipboard：空文本返回 false', async () => {
  assert.equal(await copyToClipboard(''), false)
})

if (failed > 0) {
  console.log(`\nplatform: ${passed} passed, ${failed} failed`)
  process.exitCode = 1
} else {
  console.log(`\nplatform: ${passed} passed, ${failed} failed`)
}
