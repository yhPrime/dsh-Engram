/** 0.35 对象链：create/append/branch/show/list/delete、族稳定 id、常用分支提示、与经验库隔离。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes, readStore } from '../store.js'
import { familiesFile, readFamilyRegistry, resolveFamilyRef } from '../family-registry.js'
import { buildSteps, objectsFile, readObjects } from '../objects.js'
import { buildTools } from '../core.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-object-'))
const setup = () => {
  const dir = tmp()
  ensureDefaultTypes(dir)
  const tools = buildTools((definition) => definition, { dataDir: dir })
  return { dir, tools, call: (name, args) => tools.find((tool) => tool.name === name).execute(args) }
}

check('create：对象落到库根 objects.jsonl，族拿到稳定 id，library 不受影响', () => {
  const { dir, call } = setup()
  try {
    const out = call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑 npm 测试' }, { family: 'git 提交', note: '只提交这两个文件' }] })
    assert.match(out.id, /^ob_[0-9a-f]{8}$/u)
    assert.ok(fs.existsSync(objectsFile(dir)))
    assert.equal(fs.existsSync(path.join(dir, 'library', 'objects.jsonl')), false)
    const objects = readObjects(dir)
    assert.equal(objects.length, 1)
    assert.equal(objects[0].object, '改标签系统')
    assert.equal(objects[0].chains.length, 1)
    assert.equal(objects[0].chains[0].steps.length, 2)
    assert.match(objects[0].chains[0].steps[0].familyId, /^fm_[0-9a-f]{8}$/u)
    assert.equal(objects[0].chains[0].steps[1].note, '只提交这两个文件')
    const registry = readFamilyRegistry(dir)
    assert.equal(registry.length, 2)
    assert.ok(fs.existsSync(familiesFile(dir)))
    // 经验库读回：对象文件不被当族分片，库仍是 0 条。
    assert.equal(readStore(dir).experiences.length, 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('create：同名对象拒绝（要先 append 或换名）', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑 npm 测试' }] })
    assert.throws(() => call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑 npm 测试' }] }), /对象已存在/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('append：不给 chainIndex 追新链；给了就补到主干末尾', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑 npm 测试' }] })
    call('engram_object', { action: 'append', object: '改标签系统', chain: [{ family: 'git 提交' }, { family: 'git 推送' }] })
    const afterChain = readObjects(dir)[0]
    assert.equal(afterChain.chains.length, 2)
    assert.equal(afterChain.chains[1].steps.length, 2)
    call('engram_object', { action: 'append', object: '改标签系统', chainIndex: 1, chain: [{ family: '安装依赖' }] })
    const afterStep = readObjects(dir)[0]
    assert.equal(afterStep.chains.length, 2)
    assert.equal(afterStep.chains[0].steps.length, 2)
    const installedId = readFamilyRegistry(dir).find((entry) => entry.name === '安装依赖').id
    assert.equal(afterStep.chains[0].steps[1].familyId, installedId)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('branch：只许挂 failed 步骤；when 必填且拒空话；多条分支保序', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑 npm 测试', outcome: 'failed' }, { family: 'git 提交' }] })
    assert.throws(() => call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: 1, stepPath: [2], when: '报错', steps: [{ family: '安装依赖' }] }), /failed/u)
    assert.throws(() => call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: 1, stepPath: [1], when: '', steps: [{ family: '安装依赖' }] }), /when 必填/u)
    assert.throws(() => call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: 1, stepPath: [1], when: '失败', steps: [{ family: '安装依赖' }] }), /具体意外/u)
    call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: 1, stepPath: [1], when: 'Node 版本不对，报 ERR_UNKNOWN_FILE_EXTENSION', steps: [{ family: '安装依赖' }, { family: '跑 npm 测试' }] })
    call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: 1, stepPath: [1], when: '依赖没装，Cannot find module', steps: [{ family: '安装依赖' }] })
    const step = readObjects(dir)[0].chains[0].steps[0]
    assert.equal(step.branches.length, 2)
    assert.equal(step.branches[0].when, 'Node 版本不对，报 ERR_UNKNOWN_FILE_EXTENSION')
    assert.equal(step.branches[1].steps.length, 1)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('branch：嵌套到第 3 层可以，第 4 层拒绝', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '连续改道', chain: [{ family: '跑 npm 测试', outcome: 'failed' }] })
    call('engram_object', { action: 'branch', object: '连续改道', chainIndex: 1, stepPath: [1], when: '第一层：Node 版本不对', steps: [{ family: '安装依赖', outcome: 'failed' }] })
    call('engram_object', { action: 'branch', object: '连续改道', chainIndex: 1, stepPath: [1, 1, 1], when: '第二层：装完还是报错', steps: [{ family: '跑 npm 测试', outcome: 'failed' }] })
    const ok = call('engram_object', { action: 'branch', object: '连续改道', chainIndex: 1, stepPath: [1, 1, 1, 1, 1], when: '第三层：换 Node 20 重跑', steps: [{ family: '跑 npm 测试', outcome: 'failed' }] })
    assert.equal(ok.depth, 3)
    call('engram_object', { action: 'branch', object: '连续改道', chainIndex: 1, stepPath: [1, 1, 1, 1, 1], when: '第三层备选：直接回滚这条分支', steps: [{ family: '安装依赖' }], result: 'aborted' })
    assert.throws(() => call('engram_object', { action: 'branch', object: '连续改道', chainIndex: 1, stepPath: [1, 1, 1, 1, 1, 1, 1], when: '第四层不该存在', steps: [{ family: '安装依赖' }] }), /最多 3 层/u)
    const top = readObjects(dir)[0].chains[0].steps[0]
    const third = top.branches[0].steps[0].branches[0].steps[0].branches
    assert.equal(third.length, 2)
    assert.equal(third[1].result, 'aborted')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('show：族 id 解析成当前名；merge 后旧 id 命中别名；族删除后标「族已删除」', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑 npm 测试' }, { family: '安装依赖' }] })
    call('engram_family', { action: 'rename', family: '跑 npm 测试', newName: '重跑测试' })
    let view = call('engram_object', { action: 'show', object: '改标签系统' })
    assert.equal(view.chains[0].steps[0].family, '重跑测试')
    call('engram_family', { action: 'merge', names: ['安装依赖'], newName: '重跑测试' })
    view = call('engram_object', { action: 'show', object: '改标签系统' })
    assert.equal(view.chains[0].steps[1].family, '重跑测试')
    assert.match(view.chains[0].steps[1].aliasOf, /^fm_/u)
    // 直接把注册表里的目标族摘掉，模拟「族被删且没留别名」：解析不到就得明说。
    const registry = readFamilyRegistry(dir)
    const target = registry.find((entry) => entry.name === '重跑测试')
    const orphanId = target.id
    fs.writeFileSync(familiesFile(dir), JSON.stringify({ families: [] }, null, 2), 'utf8')
    assert.equal(resolveFamilyRef(readFamilyRegistry(dir), orphanId), null)
    view = call('engram_object', { action: 'show', object: '改标签系统' })
    assert.equal(view.chains[0].steps[0].family, '(族已删除)')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('list：清单带链数/族/常用分支提示', () => {
  const { dir, call } = setup()
  try {
    for (let round = 0; round < 3; round += 1) {
      if (round === 0) call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑测试', outcome: 'failed' }] })
      else call('engram_object', { action: 'append', object: '改标签系统', chain: [{ family: '跑测试', outcome: 'failed' }] })
      call('engram_object', { action: 'branch', object: '改标签系统', chainIndex: round + 1, stepPath: [1], when: 'Node 版本不对', steps: [{ family: '安装依赖' }] })
    }
    const list = call('engram_object', { action: 'list' })
    assert.equal(list.count, 1)
    assert.equal(list.objects[0].chains, 3)
    assert.deepEqual(list.objects[0].families.sort(), ['安装依赖', '跑测试'].sort())
    assert.equal(list.objects[0].hints.length, 1)
    assert.equal(list.objects[0].hints[0].count, 3)
    assert.equal(list.objects[0].hints[0].steps[0], '安装依赖')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('常用分支：最近 5 条链里只出现 2 次 → 不提示', () => {
  const { dir, call } = setup()
  try {
    for (let round = 0; round < 2; round += 1) {
      if (round === 0) call('engram_object', { action: 'create', object: '只撞两次', chain: [{ family: '跑测试', outcome: 'failed' }] })
      else call('engram_object', { action: 'append', object: '只撞两次', chain: [{ family: '跑测试', outcome: 'failed' }] })
      call('engram_object', { action: 'branch', object: '只撞两次', chainIndex: round + 1, stepPath: [1], when: '依赖没装', steps: [{ family: '安装依赖' }] })
    }
    const list = call('engram_object', { action: 'list' })
    assert.equal(list.objects[0].hints, undefined)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('delete：删到空就移除对象文件；只影响对象库', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '甲', chain: [{ family: '跑测试' }] })
    call('engram_object', { action: 'create', object: '乙', chain: [{ family: '跑测试' }] })
    const first = call('engram_object', { action: 'delete', object: '甲' })
    assert.equal(first.remaining, 1)
    assert.equal(readObjects(dir).length, 1)
    const second = call('engram_object', { action: 'delete', object: '乙' })
    assert.equal(second.remaining, 0)
    assert.equal(fs.existsSync(objectsFile(dir)), false)
    assert.equal(readStore(dir).experiences.length, 0)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('engram_family delete：族还被对象链引用 → 拒删', () => {
  const { dir, call } = setup()
  try {
    call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '跑测试' }] })
    assert.throws(() => call('engram_family', { action: 'delete', family: '跑测试' }), /对象链引用/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('读路径不建文件：没有对象库时 list/show 都不悄悄建 objects.jsonl', () => {
  const { dir, call } = setup()
  try {
    const list = call('engram_object', { action: 'list' })
    assert.equal(list.count, 0)
    assert.equal(fs.existsSync(objectsFile(dir)), false)
    assert.throws(() => call('engram_object', { action: 'show', object: '不存在' }), /没有这个对象/u)
    assert.equal(fs.existsSync(objectsFile(dir)), false)
    assert.equal(fs.existsSync(familiesFile(dir)), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

// —— 0.38：对象步带方向（direction）——

check('buildSteps：不要求方向时旧形状仍可建（向后兼容）', () => {
  const steps = buildSteps([{ family: '跑 npm 测试', note: 'x' }], () => 'fm_1')
  assert.deepEqual(steps, [{ familyId: 'fm_1', note: 'x' }])
})

check('buildSteps：requireDirection 时缺方向抛错', () => {
  assert.throws(() => buildSteps([{ family: '跑 npm 测试' }], () => 'fm_1', { requireDirection: true, resolveDirection: () => '契约断言' }), /方向标签/u)
})

check('buildSteps：带方向时经 resolveDirection 规范化落库', () => {
  const steps = buildSteps([{ family: '写断言', direction: '契约断言' }], () => 'fm_2', {
    requireDirection: true,
    resolveDirection: (family, direction) => {
      assert.equal(family, '写断言')
      assert.equal(direction, '契约断言')
      return '契约断言'
    },
  })
  assert.equal(steps[0].direction, '契约断言')
  assert.equal(steps[0].familyId, 'fm_2')
})

check('buildSteps：resolveDirection 抛错时冒泡（非法方向不被吞）', () => {
  assert.throws(() => buildSteps([{ family: '写断言', direction: '随便写' }], () => 'fm_2', {
    requireDirection: true,
    resolveDirection: () => { throw new Error('「随便写」不是方向标签') },
  }), /不是方向标签/u)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
