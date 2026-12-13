#!/usr/bin/env node
// 用 GitHub Git Data API 推送发布仓提交与 tag——`git push` 连不上 github.com:443 时的兜底。
// 用法：GH_TOKEN=... node tools/push-release-api.mjs --version 0.59.0 [--repo yhPrime/dsh-Engram] [--dir ../dsh-Engram]
// 前提：远端 main 是本地 HEAD 的祖先（发布仓每次 build-release 后提交都在远端之上）。
import { execFileSync } from 'node:child_process'
import path from 'node:path'

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}
const version = arg('version', '')
if (!version) { console.error('缺少 --version X.Y.Z'); process.exit(1) }
const REPO = arg('repo', 'yhPrime/dsh-Engram')
const TAG = 'v' + version
const LOCAL = path.resolve(arg('dir', path.join('..', 'dsh-Engram')))
const TOKEN = process.env.GH_TOKEN
if (!TOKEN) { console.error('缺少环境变量 GH_TOKEN'); process.exit(1) }
const H = { Authorization: 'Bearer ' + TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'dsh-engram-release' }

async function api(method, p, body) {
  const r = await fetch('https://api.github.com' + p, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await r.text()
  let json = null
  try { json = JSON.parse(text) } catch {}
  if (!r.ok) throw new Error(method + ' ' + p + ' -> ' + r.status + ' ' + text.slice(0, 400))
  return json
}
function git(...args) { return execFileSync('git', ['-C', LOCAL, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }) }

const local = new Map()
for (const rec of git('ls-tree', '-r', '-z', 'HEAD').split('\u0000')) {
  if (!rec) continue
  const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(rec)
  if (!m || m[2] !== 'blob') continue
  local.set(m[4], { mode: m[1], sha: m[3] })
}
const headTree = git('rev-parse', 'HEAD^{tree}').trim()
const message = git('log', '-1', '--pretty=%B', 'HEAD').trim()

const remoteRef = await api('GET', '/repos/' + REPO + '/git/ref/heads/main')
const remoteHead = remoteRef.object.sha
const remoteCommit = await api('GET', '/repos/' + REPO + '/git/commits/' + remoteHead)
const remoteTreeSha = remoteCommit.tree.sha
console.log('远端 main', remoteHead, 'tree', remoteTreeSha)
console.log('本地 HEAD', git('rev-parse', 'HEAD').trim(), 'tree', headTree)

const remoteTree = await api('GET', '/repos/' + REPO + '/git/trees/' + remoteTreeSha + '?recursive=1')
const remote = new Map()
for (const e of remoteTree.tree) if (e.type === 'blob') remote.set(e.path, { mode: e.mode, sha: e.sha })

const entries = []
let uploaded = 0
for (const [p, info] of local) {
  const old = remote.get(p)
  if (old && old.sha === info.sha) continue
  const buf = execFileSync('git', ['-C', LOCAL, 'cat-file', 'blob', info.sha], { maxBuffer: 64 * 1024 * 1024 })
  const blob = await api('POST', '/repos/' + REPO + '/git/blobs', { content: buf.toString('base64'), encoding: 'base64' })
  if (blob.sha !== info.sha) console.log('警告：blob sha 不一致', p)
  entries.push({ path: p, mode: info.mode, type: 'blob', sha: blob.sha })
  uploaded++
}
const deleted = [...remote.keys()].filter((p) => !local.has(p))
for (const p of deleted) entries.push({ path: p, mode: '100644', type: 'blob', sha: null })
console.log('改动文件', uploaded, '删除', deleted.length)
if (entries.length === 0) { console.log('远端已是最新'); process.exit(0) }

const tree = await api('POST', '/repos/' + REPO + '/git/trees', { base_tree: remoteTreeSha, tree: entries })
const commit = await api('POST', '/repos/' + REPO + '/git/commits', { message, tree: tree.sha, parents: [remoteHead] })
console.log('新 tree', tree.sha, commit.tree.sha === headTree ? '(与本地 HEAD 树一致)' : '(警告：与本地 HEAD 树不同)')
console.log('新 commit', commit.sha)
await api('PATCH', '/repos/' + REPO + '/git/refs/heads/main', { sha: commit.sha, force: false })
console.log('main 已更新')

let tagSha = null
try { tagSha = (await api('GET', '/repos/' + REPO + '/git/ref/tags/' + TAG)).object.sha } catch (e) { if (!String(e).includes('404')) throw e }
if (tagSha) console.log('tag', TAG, '已存在', tagSha)
else {
  const tagObj = await api('POST', '/repos/' + REPO + '/git/tags', { tag: TAG, message, object: commit.sha, type: 'commit' })
  await api('POST', '/repos/' + REPO + '/git/refs', { ref: 'refs/tags/' + TAG, sha: tagObj.sha })
  console.log('tag', TAG, '已创建', tagObj.sha)
}
console.log('完成：远端 main =', commit.sha)