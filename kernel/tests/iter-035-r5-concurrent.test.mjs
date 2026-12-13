/** R5 补测：两个进程同时写对象库（跨进程锁与丢行检查）。 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { ensureDefaultTypes } from '../store.js'
import { buildTools } from '../core.js'
import { readObjects } from '../objects.js'
import { readFamilyRegistry } from '../family-registry.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const workerSource = `
const [coreHref, dataDir, count] = process.argv.slice(2)
const { buildTools } = await import(coreHref)
const tools = buildTools((definition) => definition, { dataDir })
const append = tools.find((tool) => tool.name === 'engram_object')
for (let index = 0; index < Number(count); index += 1) {
  append.execute({ action: 'append', object: '并发写', chain: [{ family: '跑测试', note: 'worker' }] })
}
`

function runWorker(workerPath, coreHref, dataDir, count) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [workerPath, coreHref, dataDir, String(count)], { stdio: 'inherit' })
    child.on('error', reject)
    child.on('exit', (code) => resolve(code))
  })
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-035-r5-'))
try {
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir })
  tools.find((tool) => tool.name === 'engram_object').execute({ action: 'create', object: '并发写', chain: [{ family: '跑测试' }] })
  const workerPath = path.join(dir, 'worker.mjs')
  fs.writeFileSync(workerPath, workerSource, 'utf8')
  const coreHref = pathToFileURL(path.join(repoRoot, 'kernel', 'core.js')).href

  const codes = await Promise.all([runWorker(workerPath, coreHref, dir, 20), runWorker(workerPath, coreHref, dir, 20)])
  check('两个进程各写 20 条链：都退出 0', () => {
    assert.deepEqual(codes, [0, 0])
  })
  check('跨进程不丢行：1 条建链 + 40 条追加 = 41', () => {
    const objects = readObjects(dir)
    assert.equal(objects.length, 1)
    assert.equal(objects[0].chains.length, 41)
  })
  check('文件仍是合法 JSONL：每行可解析、无半截行', () => {
    const text = fs.readFileSync(path.join(dir, 'objects.jsonl'), 'utf8')
    const lines = text.split('\n').filter((line) => line.trim() !== '')
    assert.equal(lines.length, 1)
    for (const line of lines) JSON.parse(line)
  })
  check('注册表没被写坏：族 id 唯一、族名仍在', () => {
    const registry = readFamilyRegistry(dir)
    assert.equal(registry.filter((entry) => entry.name === '跑测试').length, 1)
    const ids = registry.map((entry) => entry.id)
    assert.equal(new Set(ids).size, ids.length)
  })
  check('锁目录与临时文件已清理', () => {
    const names = fs.readdirSync(dir)
    assert.equal(names.some((name) => name.endsWith('.lock')), false)
    assert.equal(names.some((name) => name.includes('.tmp')), false)
  })
} finally {
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
