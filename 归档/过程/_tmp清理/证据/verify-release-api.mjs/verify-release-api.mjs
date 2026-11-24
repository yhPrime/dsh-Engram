import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-release-home-'))
process.env.DSH_HOME = home
const pkg = '../../_tmp/verify-release/package'
const { importSkills } = await import(`${pkg}/kernel/import-skill.js`)
const { handleRequest, API_PREFIX } = await import(`${pkg}/ui/shell.js`)
const { createLiveSource } = await import(`${pkg}/ui/live.js`)

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-release-api-'))
const dataDir = path.join(root, 'exp')
const suite = path.join(root, 'pkg-suite')
fs.mkdirSync(path.join(suite, 'child-a', 'scripts'), { recursive: true })
fs.writeFileSync(path.join(suite, 'SKILL.md'), '---\nname: 发布根\ndescription: 根\n---\n\n# 根\n', 'utf8')
fs.writeFileSync(path.join(suite, 'child-a', 'SKILL.md'), '---\nname: 发布子\ndescription: 子\n---\n\n# 子\n', 'utf8')
fs.writeFileSync(path.join(suite, 'child-a', 'scripts', 'keep.py'), 'print(1)\n', 'utf8')

const imported = await importSkills({ dataDir, filePath: suite })
const source = createLiveSource({ dataDir })

function fakeRes() {
  return { statusCode: 0, headers: {}, body: '', setHeader(n, v) { this.headers[String(n).toLowerCase()] = v }, end(b) { this.body = String(b ?? '') } }
}
function fakeReq(url, method = 'GET', body) {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), 'utf8')]
  return { url, method, async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk } }
}
async function call(route, options = {}) {
  const res = fakeRes()
  await handleRequest(fakeReq(`${API_PREFIX}${route}`, options.method || 'GET', options.body), res, source)
  return { status: res.statusCode, payload: JSON.parse(res.body || '{}') }
}

const listed = await call('/skills')
const tree = listed.payload.data.tree
const registered = await call('/skill-node', { method: 'POST', body: { path: 'pkg-suite', action: 'register' } })
const unregistered = await call('/skill-node', { method: 'POST', body: { path: 'pkg-suite', action: 'unregister' } })
const badForget = await call('/skill-node', { method: 'POST', body: { path: 'pkg-suite', action: 'forget', expect: 1 } })
const forgotten = await call('/skill-node', { method: 'POST', body: { path: 'pkg-suite', action: 'forget', expect: 2 } })
const after = await call('/skills')
const result = {
  imported: { suite: imported.suite, rootName: imported.rootName, count: imported.count },
  tree: tree.map((node) => [node.path, node.kind, node.skillCount, node.children.length]),
  row: listed.payload.data.skills.map((row) => [row.id, row.rootName, row.depth]),
  register: [registered.status, registered.payload.data?.ok, registered.payload.data?.total],
  unregister: [unregistered.status, unregistered.payload.data?.ok],
  badForget: [badForget.status, badForget.payload.error?.code],
  forget: [forgotten.status, forgotten.payload.data?.deleted],
  remaining: after.payload.data.total,
}
console.log(JSON.stringify(result, null, 2))
fs.rmSync(root, { recursive: true, force: true })
fs.rmSync(home, { recursive: true, force: true })
if (result.tree.length !== 1 || result.tree[0][2] !== 2 || result.register[1] !== 2 || result.remaining !== 0) process.exit(1)
