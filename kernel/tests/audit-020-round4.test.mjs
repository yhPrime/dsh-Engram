/**
 * 0.20.0 第四轮独立复验 · 缺面提示按 savedTags 的收敛守卫
 *
 * 第三轮修复（acaff36）：缺面提示改为按最终落盘标签算。
 * 本文件锁住修复后的完整矩阵，防止再次出现「labels-only 静默 / 保留旧标签却误报」。
 * 只做守卫，不加入 npm test 前也可独立运行。
 *
 * 0.38 口径：object 面已退休、动作面不再必填（动作语义由「族」承担，拍板①）——
 * 缺面提示整体不再产生，本文件改为守卫「标签落盘与回执自洽 + 不回执虚构缺面 +
 * 被拒/截断标签仍点名」，不再断言旧的对象面要求。
 * Run: node kernel/tests/audit-020-round4.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createEngine } from '../engine.js'
import { readStore } from '../store.js'

let passed = 0
let failed = 0

function check(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const INTENT = '给研学课 PPT 插一页过渡页'
const ACTION = '克隆相邻页再改字'
const newDir = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-audit020r4-')), '.exp')

function fresh() {
  const dir = newDir()
  return { dir, engine: createEngine({ dataDir: dir }) }
}

/** 新记一条（不同 intent 防止互相取代/合并），返回 receipts 与落盘行。 */
function recordOnce(extra = {}) {
  const { dir, engine } = fresh()
  // 0.38 记录门槛会拒收裸标识符，用可复用动作描述，确保本条测的是标签回执。
  const made = engine.record({ intent: `任务 ${Math.random()}`, action: ACTION, outcome: 'success', typeName: '开发', ...extra })
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  return { made, row }
}

/** 同一条重记（合并），返回前一条的落盘行。 */
function recordTwice(seedExtra, secondExtra) {
  const { dir, engine } = fresh()
  const first = engine.record({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '开发', ...seedExtra })
  const second = engine.record({ intent: INTENT, action: ACTION, outcome: 'success', typeName: '开发', ...secondExtra })
  const row = readStore(dir).experiences.find((item) => item.id === first.id)
  return { first, second, row }
}

/* -------------------------------------------------------------------------- */
/* 标签落盘矩阵：0.38 不再要求动作面，回执只对被拒/截断标签告警                 */
/* -------------------------------------------------------------------------- */

check('守卫：labels-only 新记录标签照常落盘，不虚构缺面提示', () => {
  const objectOnly = recordOnce({ labels: ['代码'] })
  assert.equal(objectOnly.made.tagWarning, undefined, `动作面非必填，不该提示缺面：${objectOnly.made.tagWarning}`)
  assert.deepEqual(objectOnly.row.context, ['代码'])
  assert.deepEqual(objectOnly.made.tags, objectOnly.row.context)

  // 0.38.1 族即动作：labels 只给 action 面（校验）时落库前剥离，context/回执 tags 都不含它。
  const actionOnly = recordOnce({ labels: ['校验'] })
  assert.equal(actionOnly.made.tagWarning, undefined)
  assert.deepEqual(actionOnly.row.context, [], 'action 面标签应在落库前剥离')

  const full = recordOnce({ labels: ['代码', '校验'] })
  assert.equal(full.made.tagWarning, undefined)
  assert.deepEqual(full.row.context, ['代码'], '动作面标签剥离后只剩主题标签')
  assert.ok(!full.row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
})

check('守卫：context 只有质量标签时也不虚构缺面', () => {
  const out = recordOnce({ context: ['假绿'] })
  assert.equal(out.made.tagWarning, undefined, `质量标签也是合法标签，不该提示缺面：${out.made.tagWarning}`)
  assert.deepEqual(out.row.context, ['假绿'])
})

check('守卫：labels 追加按「旧 + 新」最终标签落盘（代码 保留为主题，动作面剥离）', () => {
  const full = recordTwice({ context: ['代码', '校验'] }, { labels: ['负控'] })
  assert.equal(full.second.action, 'updated')
  // 0.38.1 族即动作：校验 属 action 面被剥离；代码 与追加的 负控 正常落盘。
  assert.deepEqual(full.row.context, ['代码', '负控'])
  assert.ok(!full.row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  assert.equal(full.second.tagWarning, undefined, `不应误报缺面：${full.second.tagWarning}`)

  // labels 只给 action 面时：剥离后不落盘，也不误报缺面。
  const fromObject = recordTwice({ context: ['代码'] }, { labels: ['提交'] })
  assert.deepEqual(fromObject.row.context, ['代码'])
  assert.equal(fromObject.second.tagWarning, undefined)

  // 旧标签只有 action 面（被剥离）时，追加的主题标签 代码 仍落盘。
  const fromAction = recordTwice({ context: ['校验'] }, { labels: ['代码'] })
  assert.deepEqual(fromAction.row.context, ['代码'])
  assert.equal(fromAction.second.tagWarning, undefined)
})

check('守卫：labels 追加后仍只有主题/质量标签，也不提示缺面', () => {
  const fromObject = recordTwice({ context: ['代码'] }, { labels: ['假绿'] })
  assert.deepEqual(fromObject.row.context, ['代码', '假绿'])
  assert.equal(fromObject.second.tagWarning, undefined, `不应误报缺面：${fromObject.second.tagWarning}`)

  const fromAction = recordTwice({ context: ['校验'] }, { labels: ['假绿'] })
  // 0.38.1 族即动作：旧 context 的 校验 被剥离，只剩追加的质量标签 假绿。
  assert.deepEqual(fromAction.row.context, ['假绿'])
  assert.ok(!fromAction.row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  assert.equal(fromAction.second.tagWarning, undefined)
})

check('守卫：全非法 context 保留旧标签时只报被拒标签', () => {
  const full = recordTwice({ context: ['代码', '校验'] }, { context: ['engram-ui'] })
  // 0.38.1 族即动作：校验 属 action 面被剥离，旧标签只剩 代码，全非法 context 不清旧标签。
  assert.deepEqual(full.row.context, ['代码'])
  assert.ok(!full.row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  assert.match(String(full.second.tagWarning), /已忽略「engram-ui」/)
  assert.doesNotMatch(String(full.second.tagWarning), /对象标签/)
  assert.doesNotMatch(String(full.second.tagWarning), /动作标签/)

  const objectOnly = recordTwice({ context: ['代码'] }, { context: ['engram-ui'] })
  assert.deepEqual(objectOnly.row.context, ['代码'])
  assert.match(String(objectOnly.second.tagWarning), /已忽略「engram-ui」/)
  assert.doesNotMatch(String(objectOnly.second.tagWarning), /对象标签/)
  assert.doesNotMatch(String(objectOnly.second.tagWarning), /动作标签/)
})

check('守卫：显式清空 context 后不回执缺面', () => {
  const cleared = recordTwice({ context: ['代码', '校验'] }, { context: [] })
  assert.deepEqual(cleared.row.context, [])
  assert.equal(cleared.second.tagWarning, undefined, `显式清空不应再补缺面：${cleared.second.tagWarning}`)
  assert.doesNotMatch(String(cleared.second.tagWarning), /对象标签|动作标签/)
})

check('守卫：截断后按保留的 8 个落盘，只点名被丢弃的标签', () => {
  // 0.38.1 族即动作：action 面标签（验收/注册…）写入即剥离，压 8 上限改用 主题/质量 标签。
  const nine = ['问答', '社交', '交易', '研学课', '思政', '互动推演', '史实核校', '假绿', '负控']
  const droppedTopic = recordOnce({ context: nine })
  assert.equal(droppedTopic.row.context.length, 8)
  assert.deepEqual(droppedTopic.made.tags, droppedTopic.row.context, '回执 tags 必须等于实际落盘标签')
  assert.doesNotMatch(String(droppedTopic.made.tagWarning), /动作标签/)
  assert.match(String(droppedTopic.made.tagWarning), /负控/)

  // 换一个顺序，被丢弃的标签随位置变化，必须只点名真正被丢弃的那个。
  const keptBoth = recordOnce({ context: ['负控', '假绿', '史实核校', '互动推演', '思政', '研学课', '交易', '社交', '问答'] })
  assert.equal(keptBoth.row.context.length, 8)
  assert.deepEqual(keptBoth.made.tags, keptBoth.row.context)
  assert.doesNotMatch(String(keptBoth.made.tagWarning), /动作标签/)
  assert.match(String(keptBoth.made.tagWarning), /被截断|被丢弃/)
  assert.match(String(keptBoth.made.tagWarning), /问答/)
})

check('守卫：实例名 DSH-Engram 仍被拒，不虚构缺面', () => {
  const out = recordOnce({ labels: ['DSH-Engram'] })
  assert.deepEqual(out.row.context || [], [])
  assert.deepEqual(out.made.tagsRejected, ['DSH-Engram'])
  assert.match(String(out.made.tagWarning), /已忽略「DSH-Engram」/)
  assert.doesNotMatch(String(out.made.tagWarning), /对象标签/)
  assert.doesNotMatch(String(out.made.tagWarning), /动作标签/)
})

check('守卫：非法 labels-only 只报被拒，不误报缺面', () => {
  const out = recordTwice({ context: ['代码', '校验'] }, { labels: ['engram-ui'] })
  // 0.38.1 族即动作：校验 属 action 面被剥离，旧标签只剩 代码。
  assert.deepEqual(out.row.context, ['代码'])
  assert.ok(!out.row.context.includes('校验'), '校验 是 action 面标签，不该落进 context')
  assert.match(String(out.second.tagWarning), /已忽略「engram-ui」/)
  assert.doesNotMatch(String(out.second.tagWarning), /对象标签/)
  assert.doesNotMatch(String(out.second.tagWarning), /动作标签/)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
