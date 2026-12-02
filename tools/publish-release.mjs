#!/usr/bin/env node
// 给发布仓在 GitHub 上补建 Release，并上传 dsh-engram-<版本>.tgz 资产。
//
// 背景：tag 与 main 只代表「代码推了」；GitHub Releases 是外部可见的发布渠道。
// 2026-12-02 发现 Releases 停在 v0.20.9，0.21.0–0.48.1 只有 tag 没有 Release/资产，
// 外部按 Release 下载的人会拿到旧包。以后每次发版跑一次本脚本。
//
// 用法：
//   GH_TOKEN=<token> node tools/publish-release.mjs [--version 0.48.1] [--repo yhPrime/dsh-Engram]
//        [--tgz ../dsh-Engram/dsh-engram-0.48.1.tgz] [--notes <文件>] [--dry-run]
//
// token 取法（Windows）：Windows 凭据管理器里 target=git:https://github.com 的密码（gho_ 开头）。
// 脚本不打印 token，也不读凭据管理器（避免平台耦合），只认环境变量 GH_TOKEN。

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const releaseDir = path.resolve(here, '../../dsh-Engram')

const args = process.argv.slice(2)
const opt = { version: '', repo: 'yhPrime/dsh-Engram', tgz: '', notes: '', dryRun: false }
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '--version') opt.version = args[++i] ?? ''
  else if (a === '--repo') opt.repo = args[++i] ?? opt.repo
  else if (a === '--tgz') opt.tgz = args[++i] ?? ''
  else if (a === '--notes') opt.notes = args[++i] ?? ''
  else if (a === '--dry-run') opt.dryRun = true
  else { console.error('未知参数：' + a); process.exit(2) }
}

if (!opt.version) {
  const pkg = JSON.parse(fs.readFileSync(path.join(releaseDir, 'package.json'), 'utf8'))
  opt.version = pkg.version
}
const tag = 'v' + opt.version
const tgz = path.resolve(opt.tgz || path.join(releaseDir, 'dsh-engram-' + opt.version + '.tgz'))
if (!fs.existsSync(tgz)) { console.error('找不到包：' + tgz); process.exit(2) }

const token = process.env.GH_TOKEN
if (!token && !opt.dryRun) { console.error('缺少 GH_TOKEN 环境变量'); process.exit(2) }

const api = 'https://api.github.com'
const headers = {
  Authorization: 'Bearer ' + token,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'dsh-engram-publish',
}
const body = opt.notes
  ? fs.readFileSync(path.resolve(opt.notes), 'utf8')
  : '发布 ' + tag + '。变更与验收见发布仓 RELEASES.md。' + String.fromCharCode(10, 10) +
    '安装：npm pack 后 dsh plugin --profile <profile> add ./dsh-engram-' + opt.version + '.tgz，或 dsh plugin add github:' + opt.repo + '。'

const call = async (url, init = {}) => {
  const res = await fetch(url, { ...init, headers: { ...headers, ...(init.headers ?? {}) } })
  const text = await res.text()
  let json = {}
  try { json = text ? JSON.parse(text) : {} } catch { json = { raw: text.slice(0, 300) } }
  return { res, json }
}

console.log('仓库 ' + opt.repo + '，tag ' + tag + '，包 ' + path.basename(tgz) + '（' + fs.statSync(tgz).size + ' B）')
if (opt.dryRun) { console.log('dry-run：不调用 GitHub API'); process.exit(0) }

// 1. tag 必须在远端存在，否则 Release 会指向不存在的提交
const ref = await call(api + '/repos/' + opt.repo + '/git/ref/tags/' + tag)
if (ref.res.status !== 200) {
  console.error('远端没有 tag ' + tag + '（HTTP ' + ref.res.status + '）：先把发布仓提交和 tag 推上去，再建 Release')
  process.exit(1)
}

// 2. 新建或复用 Release
let rel = null
const existing = await call(api + '/repos/' + opt.repo + '/releases/tags/' + tag)
if (existing.res.status === 200) {
  rel = existing.json
  console.log('Release 已存在：' + rel.html_url)
} else {
  const created = await call(api + '/repos/' + opt.repo + '/releases', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ tag_name: tag, name: tag, body, draft: false, prerelease: false, make_latest: 'true' }),
  })
  if (created.res.status !== 201) {
    console.error('建 Release 失败：HTTP ' + created.res.status + ' ' + JSON.stringify(created.json).slice(0, 400))
    process.exit(1)
  }
  rel = created.json
  console.log('Release 已创建：' + rel.html_url)
}

// 3. 上传资产（已存在同名资产就跳过）
const name = path.basename(tgz)
const has = (rel.assets ?? []).some((a) => a.name === name)
if (has) {
  console.log('资产已存在，跳过上传：' + name)
} else {
  const data = fs.readFileSync(tgz)
  const up = await call('https://uploads.github.com/repos/' + opt.repo + '/releases/' + rel.id + '/assets?name=' + encodeURIComponent(name), {
    method: 'POST',
    headers: { 'Content-Type': 'application/gzip', 'Content-Length': String(data.length) },
    body: data,
  })
  if (up.res.status !== 201) {
    console.error('上传资产失败：HTTP ' + up.res.status + ' ' + JSON.stringify(up.json).slice(0, 400))
    process.exit(1)
  }
  console.log('资产已上传：' + up.json.name + '（' + up.json.size + ' B）')
}
console.log('完成：' + rel.html_url)
