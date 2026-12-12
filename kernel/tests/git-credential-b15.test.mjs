/**
 * 0.52 B-15：GitHub 凭据不落 settings.json
 *  - git-credential：git credential 协议 / 掩码 / token 解析顺序（注入版，不跑真 git、不碰真凭据）；
 *  - settings：档位状态（明文/DPAPI/系统）、公开配置剔除 secrets、明文迁移三路；
 *  - 验收：迁移后 settings.json 里不再出现 gho_，.bak 保留回滚点。
 * Run: node tests/git-credential-b15.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  approveCredential,
  credentialHelperOf,
  credentialLines,
  credentialTarget,
  ephemeralCredentialArgs,
  isPlainToken,
  maskToken,
  parseCredential,
  resolveToken,
  sealToken,
  unsealToken,
} from '../git-credential.js'
import { adoptSystemToken, gitCredentialStatus, migratePlaintextToken, publicGitConfig } from '../git-auth.js'
import { readSettings, readGitConfig, settingsFile, writeGitConfig } from '../settings.js'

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

const newEnv = () => ({ DSH_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'engram-cred-b15-')) })
const TOKEN = `gho_${'a'.repeat(30)}`

await check('credentialTarget：只有 http(s) 远端能交给 git credential', () => {
  const https = credentialTarget('https://github.com/yhPrime/dsh-Engram.git')
  assert.deepEqual(https, { protocol: 'https', host: 'github.com' })
  assert.equal(credentialTarget('git@github.com:yhPrime/x.git'), null)
  assert.equal(credentialTarget('D:/repo-local'), null)
  assert.equal(credentialTarget(''), null)
})

await check('credentialLines / parseCredential 往返一致（空行结尾、跳过空值）', () => {
  const target = { protocol: 'https', host: 'github.com' }
  const text = credentialLines(target, { username: 'x-access-token', password: 'secret-123', empty: '' })
  assert.ok(text.endsWith('\n\n'))
  assert.ok(!text.includes('empty='))
  const fields = parseCredential(text)
  assert.equal(fields.protocol, 'https')
  assert.equal(fields.host, 'github.com')
  assert.equal(fields.username, 'x-access-token')
  assert.equal(fields.password, 'secret-123')
  assert.deepEqual(parseCredential('garbage\nkey=v=1\n'), { key: 'v=1' })
})

await check('掩码只露头尾；isPlainToken 认得出 gho_ 明文', () => {
  assert.equal(maskToken(''), '')
  assert.equal(maskToken('short'), '****')
  assert.equal(maskToken(TOKEN), `gho_…${'a'.repeat(4)}`)
  assert.equal(isPlainToken(`{"token":"${TOKEN}"}`), true)
  assert.equal(isPlainToken('nothing here'), false)
})

await check('resolveToken 顺序：显式 > 凭据管理器 > DPAPI 密文 > 空', async () => {
  const calls = []
  const fill = async () => { calls.push('fill'); return { token: 'from-manager', source: 'git-credential' } }
  const unseal = async () => { calls.push('unseal'); return 'from-dpapi' }
  assert.equal((await resolveToken('https://github.com', { token: 'inline-one', fill, unseal })).source, 'inline')
  const manager = await resolveToken('https://github.com', { fill, unseal, tokenEnc: 'CIPHER' })
  assert.equal(manager.token, 'from-manager')
  assert.equal(calls.join(','), 'fill')
  const emptyFill = async () => null
  const sealed = await resolveToken('https://github.com', { fill: emptyFill, unseal, tokenEnc: 'CIPHER' })
  assert.equal(sealed.token, 'from-dpapi')
  assert.equal(sealed.source, 'encrypted')
  const none = await resolveToken('https://github.com', { fill: emptyFill })
  assert.deepEqual(none, { token: '', source: 'none' })
})

await check('凭据档位：明文 / 加密 / 未登录；公开配置剔除 token 与密文', () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', token: TOKEN, login: 'demo' }, env)
  const plain = gitCredentialStatus(env)
  assert.equal(plain.storage, 'plaintext')
  assert.equal(plain.hasLogin, true)
  assert.match(plain.masked, /^gho_…/)
  assert.match(plain.hint, /明文|迁移/)

  writeGitConfig({ token: '', tokenEnc: 'DPAPI-CIPHER', tokenHint: maskToken(TOKEN) }, env)
  assert.equal(gitCredentialStatus(env).storage, 'encrypted')
  assert.match(gitCredentialStatus(env).masked, /^gho_…/)

  writeGitConfig({ tokenEnc: '', tokenHint: '' }, env)
  assert.equal(gitCredentialStatus(env).storage, 'none')
  assert.equal(gitCredentialStatus(env).masked, '')

  writeGitConfig({ token: TOKEN, tokenEnc: 'DPAPI-CIPHER' }, env)
  const open = publicGitConfig(env)
  assert.equal(Object.prototype.hasOwnProperty.call(open, 'token'), false)
  assert.equal(Object.prototype.hasOwnProperty.call(open, 'tokenEnc'), false)
  assert.equal(open.repoUrl, 'https://github.com/x/y.git')
  assert.equal(readGitConfig(env).token, TOKEN, '文件里确实还有，只是不对外')
})

await check('迁移：明文 → DPAPI 密文、留 settings.json.bak、token 不再落盘', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', branch: 'main', token: TOKEN }, env)
  const result = await migratePlaintextToken(env, { seal: async () => 'DPAPI-CIPHER' })
  assert.equal(result.migrated, true)
  assert.equal(result.storage, 'encrypted')
  const file = settingsFile(env)
  const backup = `${file}.bak`
  assert.equal(fs.existsSync(backup), true)
  assert.equal(isPlainToken(fs.readFileSync(backup, 'utf8')), true, '.bak 是回滚点，要留原文')
  assert.equal(isPlainToken(fs.readFileSync(file, 'utf8')), false, 'settings.json 不能再出现 gho_')
  assert.equal(readSettings(env).git.token, undefined)
  assert.equal(readSettings(env).git.tokenEnc, 'DPAPI-CIPHER')
  assert.match(String(readSettings(env).git.tokenHint || ''), /^gho_…/, '迁移后留首尾掩码供设置页显示')
})

await check('迁移：已是 DPAPI 密文时不动（不重封、不丢密文）', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', tokenEnc: 'DPAPI-CIPHER' }, env)
  const result = await migratePlaintextToken(env, { seal: async () => { throw new Error('should not seal') } })
  assert.equal(result.migrated, false)
  assert.equal(result.storage, 'encrypted')
  assert.equal(readSettings(env).git.tokenEnc, 'DPAPI-CIPHER')
})

await check('迁移：已有 .bak 不覆盖（更早的回滚点优先）', async () => {
  const env = newEnv()
  const file = settingsFile(env)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ git: { repoUrl: 'https://github.com/x/y.git', token: TOKEN } }), 'utf8')
  fs.writeFileSync(`${file}.bak`, 'older-backup', 'utf8')
  await migratePlaintextToken(env, { seal: async () => 'DPAPI-CIPHER' })
  assert.equal(fs.readFileSync(`${file}.bak`, 'utf8'), 'older-backup')
})

await check('迁移：明文直接用 DPAPI 封存（不再走 approve）', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', token: TOKEN }, env)
  const result = await migratePlaintextToken(env, { seal: async () => 'DPAPI-CIPHER' })
  assert.equal(result.migrated, true)
  assert.equal(result.storage, 'encrypted')
  assert.equal(readSettings(env).git.token, undefined)
  assert.equal(readSettings(env).git.tokenEnc, 'DPAPI-CIPHER')
})

await check('迁移：DPAPI 不可用 → 仍删明文并说明要重新登录', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', token: TOKEN }, env)
  const result = await migratePlaintextToken(env, { seal: async () => null })
  assert.equal(result.migrated, true)
  assert.equal(result.storage, 'removed')
  assert.match(result.reason, /重新登录/)
  assert.equal(isPlainToken(fs.readFileSync(settingsFile(env), 'utf8')), false)
})

await check('没有明文时迁移是空操作（不写盘、不建 .bak）', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git' }, env)
  const result = await migratePlaintextToken(env)
  assert.equal(result.migrated, false)
  assert.equal(fs.existsSync(`${settingsFile(env)}.bak`), false)
})

await check('真凭据管理器探测：只会回 helper 名字，不执行存储', async () => {
  const helper = await credentialHelperOf()
  assert.equal(typeof helper, 'string')
})

await check('DPAPI 往返（仅 Windows）：密文不含原文、可解回原文', async () => {
  if (process.platform !== 'win32') {
    console.log('       SKIP 非 Windows：DPAPI 不可用')
    return
  }
  const sealed = await sealToken('gho_probe_token_123')
  assert.ok(typeof sealed === 'string' && sealed.length > 40, '应得到 DPAPI 密文')
  assert.ok(!sealed.includes('gho_probe_token_123'))
  assert.equal(await unsealToken(sealed), 'gho_probe_token_123')
})

await check('resolveToken 默认不再碰系统凭据管理器（没显式 fill 就只认密文）', async () => {
  const env = newEnv()
  const none = await resolveToken('https://github.com/x/y.git', { tokenEnc: '' })
  assert.deepEqual(none, { token: '', source: 'none' })
  const sealed = await resolveToken('https://github.com/x/y.git', { tokenEnc: 'CIPHER', unseal: async () => TOKEN })
  assert.equal(sealed.token, TOKEN)
  assert.equal(sealed.source, 'encrypted')
})

await check('ephemeralCredentialArgs：写一次性 store 文件、清空 helper 链、用完即删', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-cred-ephemeral-'))
  const prepared = ephemeralCredentialArgs('https://github.com/x/y.git', TOKEN, { dir })
  try {
    assert.equal(prepared.args[1], 'credential.helper=', '必须先清空继承的 helper 链')
    assert.match(prepared.args[3], /^credential\.helper=store --file=/)
    assert.equal(prepared.args[3].includes(TOKEN), false, 'token 不能出现在 argv')
    assert.equal(fs.existsSync(prepared.file), true)
    assert.match(fs.readFileSync(prepared.file, 'utf8'), /^https:\/\/x-access-token:gho_/)
    assert.equal(fs.readFileSync(prepared.file, 'utf8').includes(TOKEN), true, 'store 文件里是完整 token')
  } finally {
    prepared.cleanup()
  }
  assert.equal(fs.existsSync(prepared.file), false, 'cleanup 后临时文件必须消失')
  const empty = ephemeralCredentialArgs('git@github.com:x/y.git', TOKEN)
  assert.deepEqual(empty.args, [], '非 https 远端不注入凭据')
  assert.deepEqual(ephemeralCredentialArgs('https://github.com/x/y.git', '').args, [])
})

await check('adoptSystemToken：旧版系统凭据一次性搬成 DPAPI 密文', async () => {
  const env = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git', login: 'yhPrime' }, env)
  const adopted = await adoptSystemToken(env, {
    availableHelper: async () => ({ kind: 'system', spec: 'wincred' }),
    fill: async () => ({ token: TOKEN, source: 'git-credential' }),
    seal: async () => 'DPAPI-CIPHER',
  })
  assert.equal(adopted.adopted, true)
  assert.equal(adopted.storage, 'encrypted')
  assert.equal(readSettings(env).git.tokenEnc, 'DPAPI-CIPHER')
  assert.match(String(readSettings(env).git.tokenHint || ''), /^gho_…/)
  const again = await adoptSystemToken(env, { fill: async () => { throw new Error('不该再读') } })
  assert.equal(again.adopted, false)
  assert.equal(again.reason, 'already-stored')
  const noLogin = newEnv()
  writeGitConfig({ repoUrl: 'https://github.com/x/y.git' }, noLogin)
  assert.equal((await adoptSystemToken(noLogin)).reason, 'no-login')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
