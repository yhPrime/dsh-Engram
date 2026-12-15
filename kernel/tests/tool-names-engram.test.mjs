/** 0.57.0 工具名契约：对外工具面只有 engram_*；源码/活文档不残留 exp_* 旧名。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildTools } from '../tools.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const OLD = ['exp_record', 'exp_recall', 'exp_feedback', 'exp_consolidate', 'exp_skill_attach', 'exp_type', 'exp_family', 'exp_object', 'exp_review']
const EXPECTED = ['engram_record', 'engram_recall', 'engram_feedback', 'engram_consolidate', 'engram_skill_attach', 'engram_type', 'engram_family', 'engram_object', 'engram_review']

check('buildTools 只注册 engram_* 九个工具', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-names-'))
  try {
    const names = []
    buildTools((definition) => { names.push(definition.name); return definition }, { dataDir: dir, usageLog: false })
    assert.deepEqual(names.slice().sort(), EXPECTED.slice().sort())
    for (const name of names) assert.ok(!name.startsWith('exp_'), `${name} 仍是旧前缀`)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('源码与活文档不残留旧工具名 exp_*（tools/ 的旧名守卫断言除外）', () => {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        walk(path.join(dir, entry.name))
      } else if (/\.(js|mjs|json|md)$/.test(entry.name)) files.push(path.join(dir, entry.name))
    }
  }
  for (const area of ['kernel', 'ui', 'client']) {
    const base = path.join(ROOT, area)
    if (fs.existsSync(base)) walk(base)
  }
  const hits = []
  for (const file of files) {
    const rel = path.relative(ROOT, file).replace(/\\/g, '/')
    if (rel === 'kernel/tests/tool-names-engram.test.mjs') continue // 本文件自带旧名清单
    if (rel.startsWith('kernel/tests/iter-r3-simuse.test.mjs')) continue // 历史注释里的 exp_forget 不在旧名清单内
    const text = fs.readFileSync(file, 'utf8')
    for (const old of OLD) if (new RegExp(`\\b${old}\\b`).test(text)) hits.push(`${rel}: ${old}`)
  }
  assert.deepEqual(hits, [])
})

check('被动召回提示块头部用产品名「忆痕」', () => {
  const text = ['passive-recall.js', 'passive-render.js']
    .map((name) => fs.readFileSync(path.join(ROOT, 'kernel', name), 'utf8'))
    .join('\n')
  assert.ok(text.includes('【忆痕·经验提醒】'), '缺少【忆痕·经验提醒】')
  assert.ok(!text.includes('【一痕·经验提醒】'), '仍残留【一痕·经验提醒】')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
