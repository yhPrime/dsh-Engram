/**
 * 0.53 B-18：插件自带凭据 helper（windows 凭据管理器）
 *  - 系统 wincred 可用 → 直接用（零体积）；否则 → 随包 credential-helper.mjs；
 *  - 两条路都走 git credential 协议，token 只进 stdin，不进 argv；
 *  - 验收：store 后 fill 回来、erase/reject 后取不到；迁移路径把 helperSpec 传给 approve。
 * Run: node tests/credential-helper-b18.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import {
  approveCredential,
  availableCredentialHelper,
  bundledHelperSpec,
  fillCredential,
  resetCredentialHelperCache,
  resolveToken,
} from '../git-credential.js'
import { migratePlaintextToken } from '../git-auth.js'
import { readSettings, settingsFile, writeGitConfig } from '../settings.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const HELPER = path.join(HERE, '..', 'credential-helper.mjs')
const PROBE_URL = 'https://engram-b18.invalid/x/y.git'
const PROBE_HOST = 'engram-b18.invalid'
const PROBE_USER = 'x-access-token'
const PROBE_SECRET = 'probe-secret-b18'
const TOKEN = 'gho_' + 'c'.repeat(30)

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

/** git credential 协议的请求体：store 需要 username/password，get/erase 只要 protocol/host。 */
function requestLines(withSecret) {
  const lines = ['protocol=https', `host=${PROBE_HOST}`]
  if (withSecret) lines.push(`username=${PROBE_USER}`, `password=${PROBE_SECRET}`)
  return `${lines.join('\n')}\n\n`
}

function runHelper(action) {
  return spawnSync(process.execPath, [HELPER, action], {
    input: requestLines(action === 'store'),
    encoding: 'utf8',
    timeout: 30000,
  })
}

/** 用同一个 helper 擦除：系统 wincred 和随包 helper 的存储目标不同，不能混着擦。 */
function eraseVia(spec) {
  if (spec === '') {
    const local = runHelper('erase')
    assert.equal(local.status, 0, local.stderr)
    return
  }
  const result = spawnSync('git', ['-c', `credential.helper=${spec}`, 'credential', 'reject'], {
    input: requestLines(true),
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(result.status, 0, result.stderr)
}

const newEnv = () => ({ DSH_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'engram-cred-b18-')) })

await check('bundledHelperSpec：走 git 的 ! 语法，node 与 helper 路径都带引号（空格/中文可用）', async () => {
  const spec = bundledHelperSpec('C:\\Program Files\\nodejs\\node.exe', 'C:\\Users\\yh\\Work DeepSeek\\helper.mjs')
  assert.equal(spec.startsWith('!'), true, '! 前缀是 git 的 shell helper 语法')
  assert.equal(spec.includes('"C:\\Program Files\\nodejs\\node.exe"'), true)
  assert.equal(spec.includes('"C:\\Users\\yh\\Work DeepSeek\\helper.mjs"'), true)
  const real = bundledHelperSpec()
  assert.match(real, /credential-helper\.mjs/u)
  assert.equal(real.startsWith('!'), true)
})

await check('availableCredentialHelper：wincred 可用走系统档；不可用回落到随包 helper；fresh 绕过缓存', async () => {
  resetCredentialHelperCache()
  let probes = 0
  const system = await availableCredentialHelper({ wincred: async () => { probes += 1; return true } })
  assert.deepEqual(system, { kind: 'system', spec: 'wincred' })
  const cached = await availableCredentialHelper({ wincred: async () => { probes += 1; return true } })
  assert.deepEqual(cached, system)
  assert.equal(probes, 1, '缓存命中时不再探测')
  const bundled = await availableCredentialHelper({ fresh: true, wincred: async () => false })
  assert.equal(bundled.kind, 'bundled')
  assert.match(bundled.spec, /credential-helper\.mjs/u)
  resetCredentialHelperCache()
})

await check('helper 协议（仅 Windows）：store → get 回原文 → erase → get 空，token 只在 stdin', async () => {
  if (process.platform !== 'win32') {
    console.log('       SKIP 非 Windows：凭据管理器不可用')
    return
  }
  try {
    const store = runHelper('store')
    assert.equal(store.status, 0, store.stderr)
    assert.equal(store.stdout.includes(PROBE_SECRET), false, 'store 不回显 token')
    const got = runHelper('get')
    assert.equal(got.status, 0, got.stderr)
    assert.match(got.stdout, /username=x-access-token/u)
    assert.match(got.stdout, /password=probe-secret-b18/u)
  } finally {
    const erase = runHelper('erase')
    assert.equal(erase.status, 0, erase.stderr)
  }
  const after = runHelper('get')
  assert.equal(after.stdout.trim(), '', 'erase 后应取不到')
})

await check('approve/fill/resolveToken 带 helperSpec（仅 Windows）：真凭据库往返，用完同 helper 擦除', async () => {
  if (process.platform !== 'win32') {
    console.log('       SKIP 非 Windows：凭据管理器不可用')
    return
  }
  const { spec } = await availableCredentialHelper({ fresh: true })
  assert.notEqual(spec, '')
  let gone = null
  try {
    const saved = await approveCredential(PROBE_URL, PROBE_SECRET, { helperSpec: spec })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    const got = await fillCredential(PROBE_URL, { helperSpec: spec })
    assert.equal(got && got.token, PROBE_SECRET)
    const resolved = await resolveToken(PROBE_URL, { helperSpec: spec })
    assert.equal(resolved.token, PROBE_SECRET)
    assert.equal(resolved.source, 'git-credential')
  } finally {
    eraseVia(spec)
    gone = await fillCredential(PROBE_URL, { helperSpec: spec })
  }
  assert.equal(gone, null, '擦除后 fill 应取不到')
})

await check('迁移：系统 wincred 档位把 helperSpec=wincred 传给 approve，明文清空', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', token: TOKEN }, env)
  const calls = []
  const result = await migratePlaintextToken(env, {
    availableHelper: async () => ({ kind: 'system', spec: 'wincred' }),
    approve: async (_url, token, options) => { calls.push({ token, spec: options.helperSpec }); return { ok: true } },
  })
  assert.equal(result.migrated, true)
  assert.equal(result.storage, 'system')
  assert.deepEqual(calls, [{ token: TOKEN, spec: 'wincred' }])
  assert.equal(readSettings(env).git.token, undefined)
  assert.equal(fs.readFileSync(settingsFile(env), 'utf8').includes(TOKEN), false)
})

await check('迁移：随包 helper 档位把 !node …/credential-helper.mjs 传给 approve', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', token: TOKEN }, env)
  let seen = ''
  const result = await migratePlaintextToken(env, {
    availableHelper: async () => ({ kind: 'bundled', spec: '!"C:\\node\\node.exe" "C:\\p\\credential-helper.mjs"' }),
    approve: async (_url, _token, options) => { seen = options.helperSpec; return { ok: true } },
  })
  assert.equal(result.storage, 'system')
  assert.match(seen, /^!/u)
  assert.match(seen, /credential-helper\.mjs/u)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
