/**
 * 0.52 B-15：GitHub 凭据的状态、公开配置与明文迁移。
 *
 * 单独成模块，避免 settings.js（core 导入图里的模块）拖进 git-credential.js——
 * core-boundary 测试要求 core 只依赖核心模块。这里可以 import node 子进程相关模块。
 */
import fs from 'node:fs'

import { availableCredentialHelper, fillCredential, maskToken, sealToken } from './git-credential.js'
import { readGitConfig, readSettings, settingsFile, writeGitConfig } from './settings.js'

/**
 * 凭据档位（只给掩码与状态，绝不回显 token 本身）。
 * storage：plaintext=文件里还有明文（等迁移） / encrypted=DPAPI 密文 / system=系统凭据管理器。
 */
export function gitCredentialStatus(env = process.env) {
  const raw = readSettings(env).git
  const git = raw !== null && typeof raw === 'object' ? raw : {}
  const inline = String(git.token || '').trim()
  const sealed = String(git.tokenEnc || '').trim()
  const hasLogin = String(git.login || '').trim() !== ''
  // 0.52 B-15：token 已不落盘后，掩码只能靠写入时留下的首尾提示（不含完整 token）。
  const hint = String(git.tokenHint || '').trim()
  if (inline !== '') {
    return {
      storage: 'plaintext',
      label: '明文（待迁移）',
      masked: maskToken(inline),
      hasLogin,
      hint: 'settings.json 里还有明文 token：点「保存高级设置」或重新登录 GitHub 即改为本机 DPAPI 加密保存（并留 settings.json.bak）。',
    }
  }
  if (sealed !== '') {
    return {
      storage: 'encrypted',
      label: '加密存储（本机 DPAPI）',
      masked: hint,
      hasLogin,
      hint: '令牌只用 Windows DPAPI 加密存在本机 settings.json：换用户或换机读不出来；每次推送 / 拉取时临时注入，不写系统凭据库。',
    }
  }
  return {
    storage: 'none',
    label: '未登录',
    masked: '',
    hasLogin,
    hint: '0.55 起 token 只在本机加密保存（DPAPI），每次推送/拉取时临时注入，不写系统凭据库、不弹账号选择。',
  }
}

/** 给界面/接口读的 git 配置：去掉 token 与密文。 */
export function publicGitConfig(env = process.env) {
  const git = readGitConfig(env)
  const out = {}
  for (const key of Object.keys(git)) {
    if (key === 'token' || key === 'tokenEnc') continue
    out[key] = git[key]
  }
  return out
}

/**
 * 把 settings.json 里的明文 token 加密迁走（0.55 起不再写系统凭据管理器）：
 * 先备份 settings.json.bak（保留回滚点），再用 DPAPI 封存；封不住才删掉明文。
 * 返回 {migrated, storage, backup, reason}；没有明文时 migrated=false。
 */
export async function migratePlaintextToken(env = process.env, options = {}) {
  const raw = readSettings(env).git
  const git = raw !== null && typeof raw === 'object' ? raw : {}
  const token = String(git.token || '').trim()
  const sealedNow = String(git.tokenEnc || '').trim()
  if (token === '' && sealedNow !== '') return { migrated: false, storage: 'encrypted', backup: '' }
  if (token === '') return { migrated: false, storage: 'none', backup: '' }
  const file = settingsFile(env)
  const backup = `${file}.bak`
  try {
    // 首次迁移留一份原文件；已有的 .bak 不覆盖（那是更早的回滚点）。
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup)
  } catch {
    // 备份失败不阻断迁移：明文留在 settings.json 里更糟。
  }
  const seal = typeof options.seal === 'function' ? options.seal : sealToken
  const sealed = await seal(token, options)
  if (typeof sealed === 'string' && sealed !== '') {
    writeGitConfig({ token: '', tokenEnc: sealed, tokenHint: maskToken(token) }, env)
    return { migrated: true, storage: 'encrypted', backup }
  }
  // DPAPI 不可用：仍然清掉明文（验收要求不再出现 gho_），交给用户重新登录。
  writeGitConfig({ token: '', tokenEnc: '', tokenHint: '' }, env)
  return { migrated: true, storage: 'removed', backup, reason: 'DPAPI 不可用，已删除明文 token，请重新登录 GitHub' }
}

/**
 * 0.55 一次性升级：旧版把 token 存在 Windows 凭据管理器里，升级后改成 DPAPI 密文。
 * 只读一次（显式指定 wincred/随包 helper，不经过 GCM），写回 tokenEnc；拿不到就等用户重登。
 * 返回 {adopted, storage, reason}。
 */
export async function adoptSystemToken(env = process.env, options = {}) {
  const raw = readSettings(env).git
  const git = raw !== null && typeof raw === 'object' ? raw : {}
  const token = String(git.token || '').trim()
  const sealed = String(git.tokenEnc || '').trim()
  if (token !== '' || sealed !== '') return { adopted: false, reason: 'already-stored' }
  const repoUrl = String(git.repoUrl || '').trim()
  const login = String(git.login || '').trim()
  if (repoUrl === '' || login === '') return { adopted: false, reason: 'no-login' }
  if (!/^https?:\/\//iu.test(repoUrl)) return { adopted: false, reason: 'not-https' }
  let spec = String(options.helperSpec || '').trim()
  if (spec === '') {
    const resolveHelper = typeof options.availableHelper === 'function' ? options.availableHelper : availableCredentialHelper
    const found = (await resolveHelper(options)) || { spec: '' }
    spec = String(found.spec || '')
  }
  if (spec === '') return { adopted: false, reason: 'no-helper' }
  const fill = typeof options.fill === 'function' ? options.fill : fillCredential
  const found = await fill(repoUrl, { ...options, helperSpec: spec })
  const oldToken = String((found && found.token) || '').trim()
  if (oldToken === '') return { adopted: false, reason: 'empty' }
  const seal = typeof options.seal === 'function' ? options.seal : sealToken
  const sealedNew = await seal(oldToken, options)
  if (typeof sealedNew !== 'string' || sealedNew === '') return { adopted: false, reason: 'seal-failed' }
  writeGitConfig({ token: '', tokenEnc: sealedNew, tokenHint: maskToken(oldToken) }, env)
  return { adopted: true, storage: 'encrypted' }
}
