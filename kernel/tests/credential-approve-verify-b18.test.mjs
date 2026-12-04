/**
 * 0.53 B-18 回归：approve 写完必须读回校验，避免「helper 失败但 git 仍 exit 0」被当成存成功。
 *  - 原缺陷：git credential approve 对失败 helper 返回 0；storeGithubToken 随后清空 token/tokenEnc，
 *    token 静默丢失（审计探针：假 helper exit 1 → {"ok":true}）。
 *  - 验收：失败 helper → ok:false（调用方据此落 DPAPI）；真凭据库 → 读回一致才 ok:true。
 * Run: node kernel/tests/credential-approve-verify-b18.test.mjs
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

import { approveCredential, credentialLines, fillCredential, wincredAvailable } from '../git-credential.js'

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

const FAILING_SPEC = '!node -e "process.exit(1)"'
const PROBE_URL = 'https://engram-b18-verify.invalid/x/y.git'
const PROBE_TARGET = { protocol: 'https', host: 'engram-b18-verify.invalid' }

await check('写失败的 helper：approve 判失败（不把 git 的 exit 0 当成功）', async () => {
  const saved = await approveCredential(PROBE_URL, 'probe-token-verify', { helperSpec: FAILING_SPEC, timeoutMs: 20000 })
  assert.equal(saved.ok, false, JSON.stringify(saved))
  assert.match(String(saved.reason || ''), /读回|未生效|不可用/u)
})

await check('真凭据库（仅 Windows）：写入后读回一致才 ok:true，用完擦除', async () => {
  if (process.platform !== 'win32' || (await wincredAvailable()) !== true) {
    console.log('       SKIP 没有可用 wincred')
    return
  }
  const secret = 'probe-secret-verify'
  let gone = null
  try {
    const saved = await approveCredential(PROBE_URL, secret, { helperSpec: 'wincred' })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    const got = await fillCredential(PROBE_URL, { helperSpec: 'wincred' })
    assert.equal(got && got.token, secret)
  } finally {
    spawnSync('git', ['-c', 'credential.helper=wincred', 'credential', 'reject'], {
      input: credentialLines(PROBE_TARGET, { username: 'x-access-token', password: secret }),
      encoding: 'utf8',
      timeout: 30000,
    })
    gone = await fillCredential(PROBE_URL, { helperSpec: 'wincred' })
  }
  assert.equal(gone, null, '擦除后 fill 应取不到')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
