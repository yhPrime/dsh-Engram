/**
 * 0.38 方向标签（direction）白盒：受控词表 + 族归属 + 记录/对象引用校验。
 * 方向 = 族内场景（写断言→契约断言/回归断言/探针先行），只认已登记 + 归属族匹配，不收自由文本。
 * Run: node kernel/tests/direction-tags.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { readStore } from '../store.js'
import { readObjects } from '../objects.js'
import { saveTagOverride, validateDirectionForFamily, directionsOfFamily, directionFamilyOf, facetOf, resetTagOverridesForTests } from '../tag-registry.js'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-direction-'))
const defineTool = (definition) => definition
const tools = buildTools(defineTool, { dataDir: dir })
const call = (name, args) => tools.find((tool) => tool.name === name).execute(args)
let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.message ? error.message : error}`) }
}

// —— 词表层：direction 登记必须带族归属 ——
check('saveTagOverride：direction 缺 family 抛错', () => {
  assert.throws(() => saveTagOverride(dir, { name: '契约断言', facet: 'direction' }), /family/u)
})
check('saveTagOverride：非 direction 面不许带 family', () => {
  assert.throws(() => saveTagOverride(dir, { name: '某主题', facet: 'topic', family: '写断言' }), /只有方向标签/u)
})
check('saveTagOverride：direction + family 登记成功并可查', () => {
  saveTagOverride(dir, { name: '契约断言', facet: 'direction', family: '写断言', description: '按宿主契约写断言' })
  saveTagOverride(dir, { name: '回归断言', facet: 'direction', family: '写断言' })
  saveTagOverride(dir, { name: '探针先行', facet: 'direction', family: '写断言' })
  assert.equal(facetOf('契约断言'), 'direction')
  assert.equal(directionFamilyOf('契约断言'), '写断言')
  assert.deepEqual(directionsOfFamily('写断言').sort(), ['契约断言', '回归断言', '探针先行'].sort())
})
check('validateDirectionForFamily：未登记 / 跨族 / 匹配', () => {
  assert.equal(validateDirectionForFamily('随便写', '写断言').ok, false)
  assert.equal(validateDirectionForFamily('契约断言', '跑测试').ok, false) // 归属族不符
  assert.equal(validateDirectionForFamily('契约断言', '写断言').ok, true)
  assert.equal(validateDirectionForFamily('', '写断言').ok, false)
})

// —— 记录层：造一条 写断言 族的经验 ——
const made = call('engram_record', { intent: '给插件写契约断言', action: '按宿主契约写断言并跑绿', outcome: 'success', family: '写断言' })
check('engram_record：显式合法族落库', () => {
  assert.ok(made.id, JSON.stringify(made))
  const row = readStore(dir).experiences.find((item) => item.id === made.id)
  assert.equal(row.family, '写断言')
})
check('engram_record：对象词当族被拒记', () => {
  const out = call('engram_record', { intent: 'x', action: '改内核逻辑以解耦', outcome: 'success', family: '代码' })
  assert.equal(out.skipped, true)
})

// —— engram_type label：方向登记 + 族归属校验 ——
check('engram_type label：facet=direction 缺 family 报错', () => {
  assert.throws(() => call('engram_type', { action: 'label', id: made.id, labels: '新方向甲', facet: 'direction' }), /family/u)
})
check('engram_type label：direction + family 登记并挂到经验', () => {
  const out = call('engram_type', { action: 'label', id: made.id, labels: '契约断言', facet: 'direction', family: '写断言' })
  assert.ok(out.labels.includes('契约断言'))
})
check('engram_type label：方向归属族与经验族不符报错', () => {
  saveTagOverride(dir, { name: '跑校验方向', facet: 'direction', family: '跑校验' })
  assert.throws(() => call('engram_type', { action: 'label', id: made.id, labels: '跑校验方向' }), /不符/u)
})

// —— engram_object：步方向受控 ——
check('engram_object：合法 direction 落库', () => {
  const out = call('engram_object', { action: 'create', object: '写契约断言这件任务', chain: [{ family: '写断言', direction: '契约断言', note: '先读宿主契约' }] })
  assert.match(out.id, /^ob_/u)
  const obj = readObjects(dir).find((item) => item.id === out.id)
  assert.equal(obj.chains[0].steps[0].direction, '契约断言')
})
check('engram_object：未登记 direction 报错', () => {
  assert.throws(() => call('engram_object', { action: 'create', object: '任务乙', chain: [{ family: '写断言', direction: '自由文本方向' }] }), /方向/u)
})
check('engram_object：direction 归属族与步族不符报错', () => {
  assert.throws(() => call('engram_object', { action: 'create', object: '任务丙', chain: [{ family: '写断言', direction: '跑校验方向' }] }), /不属于/u)
})
check('engram_object：对象词族名被拒（不自动建违规族）', () => {
  assert.throws(() => call('engram_object', { action: 'create', object: '任务丁', chain: [{ family: '代码' }] }), /对象词/u)
})
check('engram_object：不带 direction 仍可建（本槽方向可选）', () => {
  const out = call('engram_object', { action: 'create', object: '任务戊', chain: [{ family: '写断言' }] })
  assert.match(out.id, /^ob_/u)
})

fs.rmSync(dir, { recursive: true, force: true })
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
