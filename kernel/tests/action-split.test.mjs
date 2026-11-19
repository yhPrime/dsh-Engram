/** 0.32 动作拆分纯函数：占位符、步骤切分、动作族、负面经验。 */
import assert from 'node:assert/strict'
import { classifyStep, placeholderize, splitExperience, splitStore, splitSteps } from '../action-split.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}

check('placeholderize：URL/路径/版本/日期/ID/引号统一占位', () => {
  const text = 'cd C:\\Users\\yh\\repo && git push https://github.com/a/b.git v1.2.3 2026-11-19 ex_abc123def456 "dsh-engram"'
  const out = placeholderize(text)
  assert.ok(out.includes('<path>'), out)
  assert.ok(out.includes('<url>'), out)
  assert.ok(out.includes('<version>'), out)
  assert.ok(out.includes('<date>'), out)
  assert.ok(out.includes('<id>'), out)
  assert.ok(out.includes('<name>'), out)
  assert.ok(!out.includes('C:\\Users'), out)
})

check('splitSteps：分号/箭头/然后切分并保序', () => {
  const steps = splitSteps('跑 cd .; git add -A → git commit -m "x"; 然后 git push')
  assert.deepEqual(steps, ['跑 cd .', 'git add -A', 'git commit -m <name>', 'git push'])
})

check('classifyStep：动作族关键词', () => {
  assert.equal(classifyStep('git commit -m x'), '提交')
  assert.equal(classifyStep('git push origin main'), '推送')
  assert.equal(classifyStep('npm test'), '校验')
  assert.equal(classifyStep('修复 xxx 报错'), '修复')
  assert.equal(classifyStep('写文档'), '编写')
  assert.equal(classifyStep('随便什么'), '其它动作')
})

check('splitExperience：GitHub 推送按动作拆分、命令保序、占位符', () => {
  const row = {
    id: 'ex_push', outcome: 'success',
    action: 'cd C:\\repo; git add -A; git commit -m "release: 0.31.1"; git tag v0.31.1; git push origin main; git push origin v0.31.1',
    note: '成功', ts: '2026-11-19T00:00:00.000Z',
  }
  const split = splitExperience(row)
  assert.equal(split.unparsed, '')
  assert.equal(split.negatives.length, 0)
  const families = split.actions.map((item) => item.actionFamily)
  assert.deepEqual(families, ['执行', '提交', '推送'])
  const push = split.actions.find((item) => item.actionFamily === '推送')
  assert.deepEqual(push.steps, ['git tag v<version>', 'git push origin main', 'git push origin v<version>'])
  assert.ok(split.actions.every((item) => item.kind === 'action' && item.context.includes(item.family)))
})

check('splitExperience：失败原因单独成负面经验', () => {
  const row = {
    id: 'ex_fail', outcome: 'failed',
    action: 'git push origin main',
    note: 'Connection was reset；重试后成功', ts: '2026-11-19T00:00:00.000Z',
  }
  const split = splitExperience(row)
  assert.equal(split.actions.length, 0)
  assert.equal(split.negatives.length, 1)
  const negative = split.negatives[0]
  assert.equal(negative.kind, 'action-negative')
  assert.equal(negative.actionFamily, '推送')
  assert.match(negative.failure.reason, /Connection was reset/u)
  assert.ok(negative.context.includes('失败'))
})

check('splitStore：每条原始行至少产出 1 条，否则进 unparsed', () => {
  const split = splitStore({
    version: 1,
    types: [{ id: 'ty_dev', name: '开发' }],
    experiences: [
      { id: 'a', outcome: 'success', action: 'git add -A; git commit -m "x"' },
      { id: 'b', outcome: 'failed', action: 'npm test', note: '断言失败' },
      { id: 'c', outcome: 'success', action: '' },
    ],
  })
  assert.equal(split.report.actionRows, 1)
  assert.equal(split.report.negativeRows, 1)
  assert.deepEqual(split.report.unparsed, ['c'])
  assert.equal(split.store.types[0].id, 'ty_action')
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
