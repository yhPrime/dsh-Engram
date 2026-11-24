import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSkill } from '../../_tmp/verify-release/package/kernel/skills.js'
import { createLiveSource } from '../../_tmp/verify-release/package/ui/live.js'
import { buildSkills } from '../../_tmp/verify-release/package/ui/shell.js'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-release-smoke-'))
const dataDir = path.join(root, 'exp')
for (const [id, name] of [['pkg-suite/a', '发布甲'], ['pkg-suite/b', '发布乙'], ['solo', '独立丙']]) {
  createSkill(dataDir, { id, name, description: name, body: '# 何时用\n' + name, typeName: '代码 / 插件' })
}
const data = buildSkills(createLiveSource({ dataDir }))
const summary = {
  total: data.total,
  roots: data.tree.map((node) => [node.path, node.kind, node.skillCount]),
  rows: data.skills.map((row) => [row.id, row.rootName, row.depth, row.childCount]),
  hasNodeActionDoc: fs.readFileSync(new URL('../../_tmp/verify-release/package/ui/shell.js', import.meta.url), 'utf8').includes("route === '/skill-node'"),
}
console.log(JSON.stringify(summary))
fs.rmSync(root, { recursive: true, force: true })


