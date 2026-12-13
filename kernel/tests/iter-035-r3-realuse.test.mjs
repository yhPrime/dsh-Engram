/** R3 模拟真实使用：多轮剧本跑完一件真实工作（0.35 落地本身），并验与经验库隔离。 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ensureDefaultTypes } from '../store.js'
import { buildTools } from '../core.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'engram-035-r3-'))

check('剧本：一件工作跨 4 轮记录（含一次失败改道、一次改名、两次重复分支）', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)

    // 第 1 轮：建对象，第一段工作跑测试失败 → 改测试 → 重跑。
    call('engram_object', {
      action: 'create',
      object: '0.35 对象链落地',
      note: '把对象链写进内核',
      chain: [
        { family: '写内核模块', note: 'objects.js + family-registry.js' },
        { family: '跑测试', outcome: 'failed' },
      ],
    })
    call('engram_object', {
      action: 'branch', object: '0.35 对象链落地', chainIndex: 1, stepPath: [2],
      when: '深度用例先撞到「只能给 failed 台阶挂分支」，不是深度上限',
      steps: [{ family: '改测试' }, { family: '跑测试' }],
    })

    // 第 2 轮：第二段工作，正常跑通。
    call('engram_object', {
      action: 'append', object: '0.35 对象链落地',
      chain: [{ family: '写测试' }, { family: '跑测试' }],
    })

    // 第 3 轮：族改名（用户把「跑测试」改得更具体），历史链必须跟着解析。
    call('engram_family', { action: 'rename', family: '跑测试', newName: '跑 npm 测试' })

    // 第 4、5 轮：同样的意外又撞两次，常用分支应当被提示。
    for (let round = 0; round < 2; round += 1) {
      call('engram_object', {
        action: 'append', object: '0.35 对象链落地',
        chain: [{ family: '跑 npm 测试', outcome: 'failed' }],
      })
      call('engram_object', {
        action: 'branch', object: '0.35 对象链落地', chainIndex: 3 + round, stepPath: [1],
        when: '深度用例先撞到「只能给 failed 台阶挂分支」，不是深度上限',
        steps: [{ family: '改测试' }, { family: '跑 npm 测试' }],
      })
    }

    const view = call('engram_object', { action: 'show', object: '0.35 对象链落地' })
    assert.equal(view.chains.length, 4)
    // 改名后历史链与分支里的族都该显示新名。
    assert.deepEqual(view.chains[0].steps.map((step) => step.family), ['写内核模块', '跑 npm 测试'])
    assert.deepEqual(view.chains[0].steps[1].branches[0].steps.map((step) => step.family), ['改测试', '跑 npm 测试'])
    // 常用分支：第一次（链 1）+ 后两次（链 3、4）= 3 次，最近 5 条链内。
    assert.equal(view.hints.length, 1)
    assert.equal(view.hints[0].count, 3)
    assert.deepEqual(view.hints[0].steps, ['改测试', '跑 npm 测试'])

    // 对象还引用这个族 → 删族必须被拦下，并指出是哪个对象。
    assert.throws(() => call('engram_family', { action: 'delete', family: '跑 npm 测试' }), /0\.35 对象链落地/u)

    // 隔离：同库照常记经验、照常召回，库文件里没有对象链。
    const recorded = call('engram_record', {
      intent: '给插件跑对象链测试', action: 'node kernel/tests/iter-035-r3-realuse.test.mjs',
      outcome: 'success', family: '跑 npm 测试', type: '开发',
    })
    assert.equal(recorded.action, 'added')
    const recalled = call('engram_recall', { intent: '给插件跑对象链测试' })
    assert.ok(recalled.candidates.length >= 1)
    const libraryFiles = fs.readdirSync(path.join(dir, 'library')).filter((name) => name.endsWith('.jsonl'))
    assert.equal(libraryFiles.some((name) => name.includes('objects')), false)
    assert.ok(fs.existsSync(path.join(dir, 'objects.jsonl')))
    assert.ok(fs.existsSync(path.join(dir, 'families.json')))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('剧本：两件不同工作可并存，清单按链数/族正确汇总', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('engram_object', { action: 'create', object: '改标签系统', chain: [{ family: '写内核模块' }] })
    call('engram_object', { action: 'create', object: '修关系图', chain: [{ family: '改前端' }, { family: '跑 npm 测试' }] })
    call('engram_object', { action: 'append', object: '修关系图', chain: [{ family: '提交改动' }] })
    const list = call('engram_object', { action: 'list' })
    assert.equal(list.count, 2)
    const byName = Object.fromEntries(list.objects.map((item) => [item.object, item]))
    assert.equal(byName['改标签系统'].chains, 1)
    assert.equal(byName['修关系图'].chains, 2)
    assert.deepEqual(byName['修关系图'].families.sort(), ['改前端', '提交改动', '跑 npm 测试'].sort())
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

check('剧本：升级成主分支——按提示把分支并进下一条链，历史链保持原样', () => {
  const dir = tmp()
  try {
    ensureDefaultTypes(dir)
    const tools = buildTools((definition) => definition, { dataDir: dir })
    const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
    call('engram_object', { action: 'create', object: '每次都要装依赖', chain: [{ family: '跑 npm 测试', outcome: 'failed' }] })
    for (let round = 0; round < 2; round += 1) {
      call('engram_object', { action: 'append', object: '每次都要装依赖', chain: [{ family: '跑 npm 测试', outcome: 'failed' }] })
      call('engram_object', { action: 'branch', object: '每次都要装依赖', chainIndex: round + 1, stepPath: [1], when: '依赖没装', steps: [{ family: '安装依赖' }] })
    }
    call('engram_object', { action: 'branch', object: '每次都要装依赖', chainIndex: 1, stepPath: [1], when: '依赖没装', steps: [{ family: '安装依赖' }] })
    const hinted = call('engram_object', { action: 'show', object: '每次都要装依赖' })
    assert.equal(hinted.hints.length, 1)
    // 人照提示写新链：把安装依赖直接放进主干。
    call('engram_object', { action: 'append', object: '每次都要装依赖', chain: [{ family: '安装依赖' }, { family: '跑 npm 测试' }] })
    const after = call('engram_object', { action: 'show', object: '每次都要装依赖' })
    assert.deepEqual(after.chains[3].steps.map((step) => step.family), ['安装依赖', '跑 npm 测试'])
    // 历史三条链没被改写：第一条被追加过一次分支（2 条），第二条 1 条，第三条 1 条。
    assert.equal(after.chains[0].steps[0].branches.length, 2)
    assert.equal(after.chains[1].steps[0].branches.length, 1)
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
