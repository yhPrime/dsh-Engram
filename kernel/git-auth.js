/**
 * 0.52 B-15：GitHub 凭据的状态、公开配置与明文迁移。
 *
 * 单独成模块，避免 settings.js（core 导入图里的模块）拖进 git-credential.js——
 * core-boundary 测试要求 core 只依赖核心模块。这里可以 import node 子进程相关模块。
 */
import fs from 'node:fs'

import { approveCredential, availableCredentialHelper, maskToken, sealToken, unsealToken } from './git-credential.js'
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
      hint: 'settings.json 里还有明文 token：点「保存高级设置」或重新登录 GitHub 即迁移到系统凭据管理器（并留 settings.json.bak）。',
    }
  }
  if (sealed !== '') {
    return {
      storage: 'encrypted',
      label: '加密存储（本机 DPAPI）',
      masked: hint,
      hasLogin,
      hint: '凭据管理器不可用时的兜底：密文只在这台电脑的当前 Windows 用户下可解，换用户或换机读不出来。',
    }
  }
  return {
    storage: 'system',
    label: '系统凭据管理器（git credential）',
    masked: hint,
    hasLogin,
    hint: '插件不保存 token：写在 Windows 凭据管理器里（系统 wincred 或插件自带 helper 写入），settings.json 里不出现明文。',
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
 * 把 settings.json 里的明文 token 迁走：
 * 先备份 settings.json.bak（保留回滚点），再按「凭据管理器 → DPAPI → 删除」的顺序处理。
 * 返回 {migrated, storage, backup, reason}；没有明文时 migrated=false。
 */
export async function migratePlaintextToken(env = process.env, options = {}) {
  const raw = readSettings(env).git
  const git = raw !== null && typeof raw === 'object' ? raw : {}
  let token = String(git.token || '').trim()
  const sealedNow = String(git.tokenEnc || '').trim()
  // 0.52 B-15：存量 DPAPI 密文也要迁到凭据管理器；解不开就原样保留（换机/换用户仍可回滚）。
  if (token === '' && sealedNow !== '') {
    const unseal = typeof options.unseal === 'function' ? options.unseal : unsealToken
    try {
      token = String((await unseal(sealedNow, options)) || '').trim()
    } catch {
      token = ''
    }
    if (token === '') return { migrated: false, storage: 'encrypted', backup: '' }
  }
  if (token === '') return { migrated: false, storage: 'system', backup: '' }
  const file = settingsFile(env)
  const backup = `${file}.bak`
  try {
    // 首次迁移留一份原文件；已有的 .bak 不覆盖（那是更早的回滚点）。
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup)
  } catch {
    // 备份失败不阻断迁移：明文留在 settings.json 里更糟。
  }
  const repoUrl = String(git.repoUrl || '').trim() || 'https://github.com'
  // 0.53：系统 wincred 优先 → 随包 helper；两条路都把凭据写进 Windows 凭据管理器。
  let helperName = ''
  let helperSpec = ''
  if (typeof options.helper === 'function') {
    helperName = String((await options.helper(options)) || '').trim()
  } else {
    const resolveHelper = typeof options.availableHelper === 'function' ? options.availableHelper : availableCredentialHelper
    const found = (await resolveHelper(options)) || { kind: 'none', spec: '' }
    helperName = found.kind === 'none' ? '' : String(found.kind)
    helperSpec = String(found.spec || '')
  }

  const approve = typeof options.approve === 'function' ? options.approve : approveCredential
  // 没配 helper 时 git credential approve 会静默成功但什么都没存，所以先看 helper 在不在。
  const stored = helperName === '' ? { ok: false } : await approve(repoUrl, token, { ...options, helperSpec })
  if (stored !== null && stored !== undefined && stored.ok === true) {
    writeGitConfig({ token: '', tokenEnc: '', tokenHint: maskToken(token) }, env)
    return { migrated: true, storage: 'system', backup }
  }
  const seal = typeof options.seal === 'function' ? options.seal : sealToken
  const sealed = await seal(token, options)
  if (typeof sealed === 'string' && sealed !== '') {
    writeGitConfig({ token: '', tokenEnc: sealed, tokenHint: maskToken(token) }, env)
    return { migrated: true, storage: 'encrypted', backup }
  }
  // 两条路都不可用：仍然清掉明文（验收要求不再出现 gho_），交给用户重新登录。
  writeGitConfig({ token: '', tokenEnc: '', tokenHint: '' }, env)
  return { migrated: true, storage: 'removed', backup, reason: '凭据管理器与 DPAPI 都不可用，已删除明文 token，请重新登录 GitHub' }
}
