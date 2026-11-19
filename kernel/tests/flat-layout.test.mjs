/** 0.33 单层族布局：初始化、写入、读回、exp_family 管理。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes, readStore } from '../store.js'
import { readCreatedFamilies } from '../family-tools.js'
import { buildTools } from '../core.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-flat-'))

check('初始化空库：family-flat + library/_index.json + cold/backups，无 buckets', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    assert.equal(manifest.layout, 'family-flat')
    assert.equal(manifest.schema, 4)
    assert.ok(fs.existsSync(path.join(dir, 'library', '_index.json')))
    assert.ok(fs.existsSync(path.join(dir, 'cold')))
    assert.ok(fs.existsSync(path.join(dir, 'backups')))
    assert.equal(fs.existsSync(path.join(dir, 'buckets')), false)
    assert.equal(fs.readdirSync(path.join(dir, 'library')).filter((name) => {
      try { return fs.statSync(path.join(dir, 'library', name)).isDirectory() } catch { return false }
    }).length, 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('写入/读回：族文件直接在 library 根，行内 typeId/typeName 保留', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const record = tools.find((tool) => tool.name === 'exp_record')
    record.execute({ intent: '推送发布', action: 'git push origin main', outcome: 'success', family: '推送', type: '开发' })
    record.execute({ intent: '跑校验', action: 'npm test', outcome: 'success', family: '校验', type: '开发' })
    const store = readStore(dir)
    assert.equal(store.experiences.length, 2)
    assert.ok(store.experiences.every((row) => row.typeId !== undefined && row.typeName !== undefined))
    const files = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, 2)
    assert.equal(fs.readdirSync(path.join(dir, 'library')).filter((name) => {
      try { return fs.statSync(path.join(dir, 'library', name)).isDirectory() } catch { return false }
    }).length, 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('exp_family：list / rename / merge / assign / 缺省未分族', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('exp_record', { intent: '推送发布', action: 'git push', outcome: 'success', family: '推送', type: '开发' })
    call('exp_record', { intent: '跑校验', action: 'npm test', outcome: 'success', family: '校验', type: '开发' })
    call('exp_record', { intent: '没给族', action: '随便做', outcome: 'success', type: '开发' })
    const listed = call('exp_family', { action: 'list' })
    assert.ok(listed.families.some((item) => item.family === '推送'))
    assert.ok(listed.families.some((item) => item.family === '未分族'))
    call('exp_family', { action: 'rename', family: '推送', newName: '提交' })
    let store = readStore(dir)
    assert.equal(store.experiences.filter((row) => row.family === '提交').length, 1)
    assert.equal(store.experiences.filter((row) => row.family === '推送').length, 0)
    call('exp_family', { action: 'merge', names: ['校验'], newName: '提交' })
    store = readStore(dir)
    assert.equal(store.experiences.filter((row) => row.family === '提交').length, 2)
    const unfiled = store.experiences.find((row) => row.family === undefined || row.family === '' || row.family === '未分族')
    assert.ok(unfiled)
    call('exp_family', { action: 'assign', family: '提交', ids: [unfiled.id] })
    store = readStore(dir)
    assert.equal(store.experiences.filter((row) => row.family === '提交').length, 3)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('flat 多类型：族文件共享 library 根，GC 不误删其它类型', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('exp_record', { intent: '开发推送', action: 'git push', outcome: 'success', family: '推送', type: '开发' })
    call('exp_record', { intent: '办公校验', action: '检查文档', outcome: 'success', family: '校验', type: '办公' })
    let files = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, 2)
    call('exp_family', { action: 'rename', family: '推送', newName: '提交' })
    files = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, 2, '改名不应删掉另一个类型的族文件')
    const store = readStore(dir)
    assert.equal(store.experiences.length, 2)
    assert.deepEqual(store.experiences.map((row) => row.family).sort(), ['提交', '校验'])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('exp_family create：空族登记可见、可删除，第一次写入前就有名字', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    const created = call('exp_family', { action: 'create', family: '新族' })
    assert.equal(created.created, true)
    assert.deepEqual(readCreatedFamilies(dir), ['新族'])
    const listed = call('exp_family', { action: 'list' })
    assert.ok(listed.families.some((item) => item.family === '新族' && item.count === 0))
    call('exp_family', { action: 'delete', family: '新族' })
    assert.deepEqual(readCreatedFamilies(dir), [])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
