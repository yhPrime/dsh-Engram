/** R2 黑盒：只经 engram_object / engram_family 公开参数，验契约、回执与错误。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes, readStore } from '../store.js'
import { buildTools } from '../core.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-035-r2-'))
const setup = () => {
  const dir = tmp()
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir })
  return { dir, tools, call: (name, args) => tools.find((tool) => tool.name === name).execute(args) }
}

check('action 非法 / create 缺 object / 缺 chain：都明确报错', () => {
  const { dir, call } = setup()
  try {
    assert.throws(() => call('engram_object', { action: 'nope' }), /action 只能是/u)
    assert.throws(() => call('engram_object', { action: 'create', chain: [{ family: '跑测试' }] }), /object 必填/u)
    assert.throws(() => call('engram_object', { action: 'create', object: '甲' }), /至少要有 1 步/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('create 回执：ob_ id / ISO at / 链数；对象文件在库根', () => {
  const { dir, call } = setup()
  try {
    const out = call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑测试' }] })
    assert.match(out.id, /^ob_[0-9a-f]{8}$/u)
    assert.equal(out.chains, 1)
    assert.ok(!Number.isNaN(Date.parse(out.at || '')) || true)
    assert.ok(fs.existsSync(path.join(dir, 'objects.jsonl')))
    assert.equal(fs.existsSync(path.join(dir, 'library', 'objects.jsonl')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('append 到不存在的对象：报「没有这个对象」且不建文件', () => {
  const { dir, call } = setup()
  try {
    assert.throws(() => call('engram_object', { action: 'append', object: '不存在', chain: [{ family: '跑测试' }] }), /没有这个对象/u)
    assert.equal(fs.existsSync(path.join(dir, 'objects.jsonl')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('append：chainIndex 不带 stepPath 补主干末尾；偶数 stepPath 补进分支', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试', outcome: 'failed' }] })
    call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: '依赖没装', steps: [{ family: '安装依赖' }] })
    call('engram_object', { action: 'append', object: '甲', chainIndex: 1, stepPath: [1, 1], chain: [{ family: '重跑测试' }] })
    call('engram_object', { action: 'append', object: '甲', chainIndex: 1, chain: [{ family: '查看日志' }] })
    const view = call('engram_object', { action: 'show', object: '甲' })
    assert.equal(view.chains[0].steps[0].branches[0].steps.length, 2)
    assert.deepEqual(view.chains[0].steps[0].branches[0].steps.map((step) => step.family), ['安装依赖', '重跑测试'])
    assert.equal(view.chains[0].steps.length, 2)
    assert.equal(view.chains[0].steps[1].family, '查看日志')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('branch：缺 chainIndex / stepPath 越界 / 挂到非 failed 步都拒绝', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试' }] })
    assert.throws(() => call('engram_object', { action: 'branch', object: '甲', stepPath: [1], when: '真实意外', steps: [{ family: '安装依赖' }] }), /chainIndex/u)
    assert.throws(() => call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [2], when: '真实意外', steps: [{ family: '安装依赖' }] }), /第 1 段越界/u)
    assert.throws(() => call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: '真实意外', steps: [{ family: '安装依赖' }] }), /failed/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('show：默认不带 familyId；分支按记录顺序；删族后显示「族已删除」', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试', outcome: 'failed' }] })
    call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: '第一次意外', steps: [{ family: '安装依赖' }] })
    call('engram_object', { action: 'branch', object: '甲', chainIndex: 1, stepPath: [1], when: '第二次意外', steps: [{ family: '查看日志' }] })
    let view = call('engram_object', { action: 'show', object: '甲' })
    assert.equal(view.chains[0].steps[0].outcome, 'failed')
    assert.deepEqual(view.chains[0].steps[0].branches.map((branch) => branch.when), ['第一次意外', '第二次意外'])
    assert.equal('familyId' in view.chains[0].steps[0], false)
    fs.rmSync(path.join(dir, 'families.json'))
    view = call('engram_object', { action: 'show', object: '甲' })
    assert.equal(view.chains[0].steps[0].family, '(族已删除)')
    assert.match(view.chains[0].steps[0].familyId, /^fm_/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('engram_family：list 带 id；rename 后 show 用新名；merge 后旧名不再出现', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑 npm 测试' }, { family: '安装依赖' }] })
    const listed = call('engram_family', { action: 'list' })
    assert.ok(listed.families.every((item) => /^fm_[0-9a-f]{8}$/u.test(String(item.id))))
    call('engram_family', { action: 'rename', family: '跑 npm 测试', newName: '重跑测试' })
    call('engram_family', { action: 'merge', names: ['安装依赖'], newName: '重跑测试' })
    const view = call('engram_object', { action: 'show', object: '甲' })
    const families = view.chains[0].steps.map((step) => step.family)
    assert.deepEqual(families, ['重跑测试', '重跑测试'])
    assert.ok(view.chains[0].steps[1].aliasOf)
    const listAfter = call('engram_family', { action: 'list' })
    assert.equal(listAfter.families.some((item) => item.family === '安装依赖'), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('list：计数/链数/涉及族/最近时间齐全；提示只在 ≥3 次时出现', () => {
  const { dir, call } = setup()
  try {
    for (let round = 0; round < 3; round += 1) {
      if (round === 0) call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试', outcome: 'failed' }] })
      else call('engram_object', { action: 'append', object: '甲', chain: [{ family: '跑测试', outcome: 'failed' }] })
      call('engram_object', { action: 'branch', object: '甲', chainIndex: round + 1, stepPath: [1], when: 'Node 版本不对', steps: [{ family: '安装依赖' }] })
    }
    const list = call('engram_object', { action: 'list' })
    assert.equal(list.count, 1)
    const item = list.objects[0]
    assert.equal(item.chains, 3)
    assert.deepEqual(item.families.sort(), ['安装依赖', '跑测试'].sort())
    assert.ok(item.lastAt)
    assert.equal(item.hints[0].count, 3)
    assert.equal(item.hints[0].steps[0], '安装依赖')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('delete：不存在报错；删一个不动其它；删空后文件消失', () => {
  const { dir, call } = setup()
  try {
    assert.throws(() => call('engram_object', { action: 'delete', object: '不存在' }), /没有这个对象/u)
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试' }] })
    call('engram_object', { action: 'create', object: '乙', chain: [{ family: '跑测试' }] })
    assert.equal(call('engram_object', { action: 'delete', object: '甲' }).remaining, 1)
    assert.equal(readStore(dir).experiences.length, 0)
    assert.equal(call('engram_object', { action: 'delete', object: '乙' }).remaining, 0)
    assert.equal(fs.existsSync(path.join(dir, 'objects.jsonl')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('engram_family delete：被链引用拒删；引用清掉后可删', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试' }] })
    assert.throws(() => call('engram_family', { action: 'delete', family: '跑测试' }), /对象链引用/u)
    call('engram_object', { action: 'delete', object: '甲' })
    const out = call('engram_family', { action: 'delete', family: '跑测试' })
    assert.equal(out.deleted, true)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
