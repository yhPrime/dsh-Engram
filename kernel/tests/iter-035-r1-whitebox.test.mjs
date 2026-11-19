/** R1 白盒：objects.js / family-registry.js 的内部契约（直接调函数，不经工具）。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  MAX_BRANCH_DEPTH,
  PROMOTE_MIN,
  PROMOTE_WINDOW,
  addBranch,
  appendChain,
  appendToObject,
  buildSteps,
  chainReferences,
  createObject,
  locateContainer,
  locateStep,
  objectView,
  promotionHints,
  readObjects,
  writeObjects,
} from '../objects.js'
import {
  dropFamilyEntry,
  ensureFamilyEntry,
  familyIdByName,
  familyIdSetOf,
  mergeFamilyEntries,
  readFamilyRegistry,
  renameFamilyEntry,
  resolveFamilyRef,
  writeFamilyRegistry,
} from '../family-registry.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-035-r1-'))
const stepOf = (familyId, extra = {}) => ({ familyId, ...extra })
const chainOf = (steps) => ({ at: new Date().toISOString(), steps })

check('readObjects：缺文件=[]；坏 JSON / 非对象行带行号报错；空行跳过', () => {
  const dir = tmp()
  try {
    assert.deepEqual(readObjects(dir), [])
    fs.writeFileSync(path.join(dir, 'objects.jsonl'), '\n{"id":"ob_1","object":"甲","at":"t","chains":[]}\n\n', 'utf8')
    assert.equal(readObjects(dir).length, 1)
    fs.writeFileSync(path.join(dir, 'objects.jsonl'), '{"id":"ob_1"}\n{bad json\n', 'utf8')
    assert.throws(() => readObjects(dir), /第 2 行不是合法对象/u)
    fs.writeFileSync(path.join(dir, 'objects.jsonl'), '[1,2]\n', 'utf8')
    assert.throws(() => readObjects(dir), /第 1 行不是合法对象/u)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('writeObjects：空数组删文件；正常写读回逐字段相等', () => {
  const dir = tmp()
  try {
    writeObjects(dir, [{ id: 'ob_1', object: '甲', at: 't', chains: [] }])
    assert.equal(readObjects(dir)[0].object, '甲')
    writeObjects(dir, [])
    assert.equal(fs.existsSync(path.join(dir, 'objects.jsonl')), false)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('buildSteps：空组/缺族名/非法 outcome 拒绝；note 截 200；ok 不落字段', () => {
  const resolve = (name) => `fm_${String(name).padEnd(8, '0').slice(0, 8)}`
  assert.throws(() => buildSteps([], resolve), /至少要有 1 步/u)
  assert.throws(() => buildSteps([{ note: '只有备注' }], resolve), /每一步都要有族名/u)
  assert.throws(() => buildSteps([{ family: '跑测试', outcome: '乱写' }], resolve), /outcome 只能是/u)
  const steps = buildSteps([{ family: '跑测试', note: 'x'.repeat(5000), outcome: 'ok' }, '安装依赖'], resolve)
  assert.equal([...steps[0].note].length, 200)
  assert.equal('outcome' in steps[0], false)
  assert.equal(steps[1].familyId.startsWith('fm_'), true)
})

check('locateStep：链/步/分支越界与非奇数路径都报错', () => {
  const obj = { chains: [chainOf([stepOf('fm_a'), stepOf('fm_b')])] }
  assert.equal(locateStep(obj, 1, [2]).step.familyId, 'fm_b')
  assert.throws(() => locateStep(obj, 0, [1]), /chainIndex 越界/u)
  assert.throws(() => locateStep(obj, 2, [1]), /chainIndex 越界/u)
  assert.throws(() => locateStep(obj, 1, []), /stepPath 必须/u)
  assert.throws(() => locateStep(obj, 1, [1, 1]), /stepPath 必须/u)
  assert.throws(() => locateStep(obj, 1, [3]), /第 1 段越界/u)
  obj.chains[0].steps[0].branches = [{ when: 'w', steps: [stepOf('fm_c')] }]
  assert.equal(locateStep(obj, 1, [1, 1, 1]).step.familyId, 'fm_c')
  assert.throws(() => locateStep(obj, 1, [1, 2, 1]), /第 2 段越界/u)
})

check('locateContainer：空路径=主干；偶数路径=分支；奇数路径拒绝', () => {
  const obj = { chains: [chainOf([stepOf('fm_a', { outcome: 'failed', branches: [{ when: 'w', steps: [] }] })])] }
  assert.equal(locateContainer(obj, 1, []).steps.length, 1)
  assert.equal(locateContainer(obj, 1, [1, 1]).steps.length, 0)
  assert.throws(() => locateContainer(obj, 1, [1, 1, 1]), /指向分支本身/u)
})

check('addBranch：深度上限、非 failed、空话 when、超长 when、非法 result', () => {
  const obj = { chains: [chainOf([stepOf('fm_a', { outcome: 'failed' })])] }
  const good = () => addBranch(obj, { chainIndex: 1, stepPath: [1], when: 'Node 版本不对', steps: [stepOf('fm_b', { outcome: 'failed' })] })
  assert.throws(() => addBranch({ chains: [chainOf([stepOf('fm_a')])] }, { chainIndex: 1, stepPath: [1], when: '真实意外', steps: [stepOf('fm_b')] }), /failed/u)
  assert.throws(() => addBranch(obj, { chainIndex: 1, stepPath: [1], when: '   ', steps: [stepOf('fm_b')] }), /when 必填/u)
  assert.throws(() => addBranch(obj, { chainIndex: 1, stepPath: [1], when: '失败', steps: [stepOf('fm_b')] }), /具体意外/u)
  assert.throws(() => addBranch(obj, { chainIndex: 1, stepPath: [1], when: 'y'.repeat(300), steps: [stepOf('fm_b')] }), /最多 200 字/u)
  assert.throws(() => addBranch(obj, { chainIndex: 1, stepPath: [1], when: '真实意外', steps: [stepOf('fm_b')], result: 'maybe' }), /result 只能是/u)
  assert.equal(good().depth, 1)
  // 第一层分支里的步再挂 → 第 2 层；到第 4 层拒
  addBranch(obj, { chainIndex: 1, stepPath: [1, 1, 1], when: '第二层', steps: [stepOf('fm_c', { outcome: 'failed' })] })
  addBranch(obj, { chainIndex: 1, stepPath: [1, 1, 1, 1, 1], when: '第三层', steps: [stepOf('fm_d', { outcome: 'failed' })] })
  assert.equal(MAX_BRANCH_DEPTH, 3)
  assert.throws(() => addBranch(obj, { chainIndex: 1, stepPath: [1, 1, 1, 1, 1, 1, 1], when: '第四层', steps: [stepOf('fm_e')] }), /最多 3 层/u)
  assert.equal(obj.chains[0].steps[0].branches.length, 1)
})

check('族注册表：坏数据过滤、id 稳定、rename 保 id、撞名合并、别名链、摘登记', () => {
  const dir = tmp()
  try {
    fs.writeFileSync(path.join(dir, 'families.json'), JSON.stringify({ families: [
      { id: 'bad', name: 'x' },
      { id: 'fm_aaaaaaaa', name: '  ' },
      { id: 'fm_aaaaaaaa', name: '跑测试', aliases: ['fm_zzzzzzzz'] },
      { id: 'fm_aaaaaaaa', name: '重复 id' },
    ] }), 'utf8')
    const registry = readFamilyRegistry(dir)
    assert.equal(registry.length, 1)
    assert.equal(registry[0].name, '跑测试')
    const id = familyIdByName(registry, '跑测试')
    assert.match(id, /^fm_[0-9a-f]{8}$/u)
    renameFamilyEntry(registry, '跑测试', '重跑测试')
    assert.equal(familyIdByName(registry, '重跑测试'), id)
    const newId = ensureFamilyEntry(registry, '安装依赖')
    renameFamilyEntry(registry, '安装依赖', '重跑测试')
    assert.equal(registry.find((entry) => entry.id === newId), undefined)
    assert.equal(resolveFamilyRef(registry, newId).name, '重跑测试')
    // A→B 后再 B→C：A 仍应解析到 C
    const a = ensureFamilyEntry(registry, '甲族')
    const b = ensureFamilyEntry(registry, '乙族')
    mergeFamilyEntries(registry, ['甲族'], '乙族')
    mergeFamilyEntries(registry, ['乙族'], '丙族')
    assert.equal(resolveFamilyRef(registry, a).name, '丙族')
    assert.equal(resolveFamilyRef(registry, b).name, '丙族')
    assert.deepEqual([...familyIdSetOf(registry, '丙族')].sort(), [a, b, familyIdByName(registry, '丙族')].sort())
    writeFamilyRegistry(dir, registry)
    assert.equal(readFamilyRegistry(dir).length, registry.length)
    dropFamilyEntry(registry, '丙族')
    assert.equal(readFamilyRegistry(dir).length > 0, true)
    assert.equal(resolveFamilyRef(registry, a), null)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('chainReferences：三层嵌套也能定位到精确 stepPath', () => {
  const nested = { chains: [chainOf([
    stepOf('fm_top', { outcome: 'failed', branches: [
      { when: '一', steps: [stepOf('fm_mid', { outcome: 'failed', branches: [{ when: '二', steps: [stepOf('fm_deep')] }] })] },
    ] }),
  ])] }
  const hits = chainReferences([nested], new Set(['fm_deep']))
  assert.equal(hits.length, 1)
  assert.deepEqual(hits[0].stepPath, [1, 1, 1, 1, 1])
  assert.equal(chainReferences([nested], new Set(['fm_none'])).length, 0)
})

check(`常用分支：窗口只数最近 ${PROMOTE_WINDOW} 条；steps 相同计数；when 相同另成一条`, () => {
  const obj = { chains: [] }
  for (let index = 0; index < 6; index += 1) {
    appendChain(obj, [stepOf('fm_a', { outcome: 'failed', branches: [{ when: '同一个意外', steps: [stepOf('fm_b')] }] })])
  }
  assert.equal(promotionHints(obj)[0].count, PROMOTE_WINDOW)
  assert.equal(PROMOTE_MIN, 3)
  const byWhen = { chains: [] }
  for (let index = 0; index < 3; index += 1) {
    appendChain(byWhen, [stepOf('fm_a', { outcome: 'failed', branches: [{ when: '同样的意外', steps: [stepOf(`fm_c${index}`)] }] })])
  }
  const hints = promotionHints(byWhen)
  assert.equal(hints.length, 1)
  assert.equal(hints[0].reason, 'when')
  assert.equal(hints[0].count, 3)
  const few = { chains: [] }
  appendChain(few, [stepOf('fm_a', { outcome: 'failed', branches: [{ when: '只一次', steps: [stepOf('fm_b')] }] })])
  assert.equal(promotionHints(few).length, 0)
})

check('objectView：别名标 aliasOf，族没了标「族已删除」并留 familyId', () => {
  const dir = tmp()
  try {
    const registry = readFamilyRegistry(dir)
    const id = ensureFamilyEntry(registry, '跑测试')
    const obj = createObject([], '取视图', buildSteps([{ family: '跑测试' }], () => id))
    const view = objectView(obj, registry)
    assert.equal(view.chains[0].steps[0].family, '跑测试')
    assert.equal('familyId' in view.chains[0].steps[0], false)
    renameFamilyEntry(registry, '跑测试', '重跑测试')
    assert.equal(objectView(obj, registry).chains[0].steps[0].family, '重跑测试')
    mergeFamilyEntries(registry, ['重跑测试'], '总测试')
    assert.equal(objectView(obj, registry).chains[0].steps[0].aliasOf, id)
    const orphanView = objectView(obj, [])
    assert.equal(orphanView.chains[0].steps[0].family, '(族已删除)')
    assert.equal(orphanView.chains[0].steps[0].familyId, id)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('appendToObject：追新链 / 补主干 / 补分支三种落点', () => {
  const obj = { chains: [chainOf([stepOf('fm_a', { outcome: 'failed', branches: [{ when: 'w', steps: [stepOf('fm_b')] }] })])] }
  appendChain(obj, [stepOf('fm_c')])
  assert.equal(obj.chains.length, 2)
  appendToObject(obj, { chainIndex: 1, stepPath: [1, 1], step: stepOf('fm_d') })
  assert.equal(obj.chains[0].steps[0].branches[0].steps.length, 2)
  appendToObject(obj, { chainIndex: 1, step: stepOf('fm_e') })
  assert.equal(obj.chains[0].steps.length, 2)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
