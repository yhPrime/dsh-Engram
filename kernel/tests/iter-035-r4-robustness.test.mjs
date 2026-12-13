/** R4 健壮性：脏输入、坏文件、长跑、Unicode、唯一性、坏注册表恢复。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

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
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-035-r4-'))
const setup = () => {
  const dir = tmp()
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir })
  return { dir, tools, call: (name, args) => tools.find((tool) => tool.name === name).execute(args) }
}

check('脏对象名：超长拒绝、空白/大小写同名拒绝、emoji 原样往返', () => {
  const { dir, call } = setup()
  try {
    assert.throws(() => call('engram_object', { action: 'create', object: '名'.repeat(500), chain: [{ family: '跑测试' }] }), /最多 40 字/u)
    call('engram_object', { action: 'create', object: '  Fix   Tag  System  ', chain: [{ family: '跑测试' }] })
    assert.throws(() => call('engram_object', { action: 'create', object: 'fix tag system', chain: [{ family: '跑测试' }] }), /对象已存在/u)
    call('engram_object', { action: 'create', object: '👩‍🔧 修机器人 🤖', chain: [{ family: '改前端' }] })
    const list = call('engram_object', { action: 'list' })
    assert.equal(list.objects.length, 2)
    assert.ok(list.objects.some((item) => item.object === '👩‍🔧 修机器人 🤖'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('脏 steps：非数组、null 项、空对象都拒绝且不落文件', () => {
  const { dir, call } = setup()
  try {
    assert.throws(() => call('engram_object', { action: 'create', object: '甲', chain: { family: '跑测试' } }), /至少要有 1 步/u)
    assert.throws(() => call('engram_object', { action: 'create', object: '甲', chain: [null] }), /每一步都要有族名/u)
    assert.throws(() => call('engram_object', { action: 'create', object: '甲', chain: [{}] }), /每一步都要有族名/u)
    assert.equal(fs.existsSync(path.join(dir, 'objects.jsonl')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('脏 when / result：空话、超长、非法枚举都拒绝，合法值落盘', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试', outcome: 'failed' }] })
    for (const bad of ['', '   ', '失败', '出错了。', 'FAILED', 'y'.repeat(300)]) {
      assert.throws(() => call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: bad, steps: [{ family: '安装依赖' }] }))
    }
    assert.throws(() => call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: '真实意外', steps: [{ family: '安装依赖' }], result: 'ok' }), /result 只能是/u)
    const out = call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: '依赖没装', steps: [{ family: '安装依赖' }], result: 'aborted' })
    assert.equal(out.depth, 1)
    const view = call('engram_object', { action: 'show', object: '甲' })
    assert.equal(view.chains[0].steps[0].branches[0].result, 'aborted')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('脏 stepPath：0 / 负数 / 小数 / 空数组都拒绝', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试', outcome: 'failed' }] })
    for (const bad of [[0], [-1], [1.5], []]) {
      assert.throws(() => call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: bad, when: '真实意外', steps: [{ family: '安装依赖' }] }))
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('坏 objects.jsonl：明文报行号；修好后照常读写', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试' }] })
    const file = path.join(dir, 'objects.jsonl')
    fs.appendFileSync(file, '{"半截"\n', 'utf8')
    assert.throws(() => call('engram_object', { action: 'list' }), /第 2 行不是合法对象/u)
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim() !== '' && !line.includes('半截'))
    fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
    assert.equal(call('engram_object', { action: 'list' }).count, 1)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('坏 families.json：读成空表不崩；show 显示「族已删除」；新建对象重新生成注册表', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试' }] })
    fs.writeFileSync(path.join(dir, 'families.json'), '{"families":]', 'utf8')
    assert.deepEqual(readFamilyRegistry(dir), [])
    const view = call('engram_object', { action: 'show', object: '甲' })
    assert.equal(view.chains[0].steps[0].family, '(族已删除)')
    call('engram_object', { action: 'create', object: '乙', chain: [{ family: '跑测试' }] })
    assert.equal(readFamilyRegistry(dir).length, 1)
    assert.equal(call('engram_object', { action: 'show', object: '乙' }).chains[0].steps[0].family, '跑测试')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('坏注册表条目：坏 id / 空名 / 重复 id / 自指别名都被过滤', () => {
  const { dir } = setup()
  try {
    fs.writeFileSync(path.join(dir, 'families.json'), JSON.stringify({ families: [
      { id: 'fm_aaaaaaaa', name: '甲', aliases: ['fm_aaaaaaaa'] },
      { id: 'fm_aaaaaaaa', name: '乙' },
      { id: 'x', name: '丙' },
      { id: 'fm_bbbbbbbb', name: '  ' },
    ] }), 'utf8')
    const registry = readFamilyRegistry(dir)
    assert.equal(registry.length, 1)
    assert.equal(registry[0].name, '甲')
    assert.deepEqual(registry[0].aliases, [])
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('长跑：200 条链追加后读回完整，耗时可控', () => {
  const { dir, call } = setup()
  try {
    const started = Date.now()
    call('engram_object', { action: 'create', object: '长跑', chain: [{ family: '跑测试' }] })
    for (let index = 0; index < 199; index += 1) {
      call('engram_object', { action: 'append', object: '长跑', chain: [{ family: '跑测试', note: `第 ${index + 2} 轮` }] })
    }
    const cost = Date.now() - started
    assert.equal(readObjects(dir)[0].chains.length, 200)
    assert.ok(cost < 20000, `200 次追加耗时 ${cost}ms`)
    assert.equal(call('engram_object', { action: 'list' }).objects[0].chains, 200)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('唯一性：40 个对象的 id 互不相同', () => {
  const { dir, call } = setup()
  try {
    const ids = new Set()
    for (let index = 0; index < 40; index += 1) {
      ids.add(call('engram_object', { action: 'create', object: `对象${index}`, chain: [{ family: '跑测试' }] }).id)
    }
    assert.equal(ids.size, 40)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
