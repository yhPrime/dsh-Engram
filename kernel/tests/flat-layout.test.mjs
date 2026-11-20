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
    record.execute({ intent: '推送发布', action: 'git add -A; git commit -m "x"; git push origin main', outcome: 'success', family: 'git 推送', type: '开发' })
    record.execute({ intent: '跑校验', action: 'npm test; npm run build; node --test', outcome: 'success', family: '跑测试', type: '开发' })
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
    call('exp_record', { intent: '推送发布', action: 'git add -A; git commit -m "x"; git push origin main', outcome: 'success', family: 'git 推送', type: '开发' })
    call('exp_record', { intent: '跑校验', action: 'npm test; npm run build; node --test', outcome: 'success', family: '跑测试', type: '开发' })
    call('exp_record', { intent: '没给族', action: '随便做', outcome: 'success', type: '开发' })
    const listed = call('exp_family', { action: 'list' })
    assert.ok(listed.families.some((item) => item.family === 'git 推送'))
    assert.ok(listed.families.some((item) => item.family === '未分族'))
    call('exp_family', { action: 'rename', family: 'git 推送', newName: 'git 提交' })
    let store = readStore(dir)
    assert.equal(store.experiences.filter((row) => row.family === 'git 提交').length, 1)
    assert.equal(store.experiences.filter((row) => row.family === 'git 推送').length, 0)
    call('exp_family', { action: 'merge', names: ['跑测试'], newName: 'git 提交' })
    store = readStore(dir)
    assert.equal(store.experiences.filter((row) => row.family === 'git 提交').length, 2)
    const unfiled = store.experiences.find((row) => row.family === undefined || row.family === '' || row.family === '未分族')
    assert.ok(unfiled)
    call('exp_family', { action: 'assign', family: 'git 提交', ids: [unfiled.id] })
    store = readStore(dir)
    assert.equal(store.experiences.filter((row) => row.family === 'git 提交').length, 3)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('flat 多类型：族文件共享 library 根，GC 不误删其它类型', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('exp_record', { intent: '开发推送', action: 'git add -A; git commit -m "x"; git push origin main', outcome: 'success', family: 'git 推送', type: '开发' })
    call('exp_record', { intent: '办公校验', action: 'npm test; npm run build; node --test', outcome: 'success', family: '跑测试', type: '办公' })
    let files = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, 2)
    call('exp_family', { action: 'rename', family: 'git 推送', newName: 'git 提交' })
    files = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, 2, '改名不应删掉另一个类型的族文件')
    const store = readStore(dir)
    assert.equal(store.experiences.length, 2)
    assert.deepEqual(store.experiences.map((row) => row.family).sort(), ['git 提交', '跑测试'])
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

check('flat 同族跨类型写不互相覆盖；manifest 降级/外部追加后读自愈保持 flat（P0 回归）', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('exp_record', { intent: '任务甲', action: '做法甲', outcome: 'success', family: '族一', type: '类型甲' })
    call('exp_record', { intent: '任务乙', action: '做法乙', outcome: 'success', family: '族一', type: '类型乙' })
    const store = readStore(dir)
    assert.equal(store.experiences.length, 2, '同族跨类型两条都要在（定向写不能覆盖）')
    const files = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(files.length, 1, '同族只应有一个 flat 族文件')
    const rowsInFile = fs.readFileSync(path.join(dir, 'library', files[0]), 'utf8').trim().split('\n').length
    assert.equal(rowsInFile, 2)

    // manifest 被降级成空（多设备/Git 合并后常见）：读必须按 library 的 flat 族文件自愈。
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 2, version: 1, types: raw.types, stats: { all: 0 }, buckets: [] }), 'utf8')
    const healed = readStore(dir)
    assert.equal(healed.experiences.length, 2, '空桶 manifest 不能把库读成 0 条')
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).layout, 'family-flat')

    // manifest 被写成 family / legacy / 空字符串 + 0 桶（降级/合并的变体）：也必须按磁盘 flat 自愈。
    for (const layout of ['family', 'legacy', '']) {
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ schema: 2, version: 1, layout, types: raw.types, stats: { all: 0 }, buckets: [] }), 'utf8')
      const rows = readStore(dir).experiences.length
      assert.equal(rows, 2, `layout=${layout} 的 0 桶 manifest 不能把 flat 库读成 0 条`)
      assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).layout, 'family-flat')
    }

    // 外部追加一行（另一台设备 / Git 合并）：读要能吸收并保持 flat。
    fs.appendFileSync(path.join(dir, 'library', files[0]), JSON.stringify({ id: 'ex_external', intent: '外部追加', action: 'x', family: '族一', typeId: 'ty_other', typeName: '未分类', outcome: 'success', ts: '2026-11-20T00:00:00.000Z', lastSeenAt: '2026-11-20T00:00:00.000Z' }) + '\n', 'utf8')
    const merged = readStore(dir)
    assert.equal(merged.experiences.length, 3, '外部追加的行要被读回')
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).layout, 'family-flat')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
