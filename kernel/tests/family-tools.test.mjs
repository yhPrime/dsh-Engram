/** 0.28/0.29 纯函数：标签分级树、补族规则、族代表。 */
import assert from 'node:assert/strict'
import { TAG_PARENT_MAP, backfillFamilies, derivedFamilyOf, parentOfTag, representativesOf, tagTree } from '../family-tools.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}

const rows = [
  { id: 'a1', typeId: 'ty_dev', typeName: '开发', family: '校验', context: ['代码', '校验', '推送'], G: 0.8, lastSeenAt: '2026-11-01' },
  { id: 'a2', typeId: 'ty_dev', typeName: '开发', family: '校验', context: ['代码', '校验'], G: 0.9, lastSeenAt: '2026-11-02' },
  { id: 'a3', typeId: 'ty_dev', typeName: '开发', context: ['代码', '推送'], G: 0.5, lastSeenAt: '2026-11-03' },
  { id: 'b1', typeId: 'ty_office', typeName: '办公', family: '编写', context: ['Word', '编写'] },
  { id: 'x1', typeId: 'ty_dev', typeName: '开发', context: ['代码'], G: 0.1 },
]

check('parentOfTag：动作面分组、其它面以面为父、未登记归其它', () => {
  assert.equal(parentOfTag('提交'), '交付')
  assert.equal(parentOfTag('校验'), '校验')
  // 0.37：object 面已物理删除，Word 不再是登记词，按未登记归「其它」；主题面用现存词验证。
  assert.equal(parentOfTag('研学课'), 'topic')
  assert.equal(parentOfTag('Word'), '其它')
  assert.equal(parentOfTag('未知词'), '其它')
  assert.equal(TAG_PARENT_MAP.推送, '交付')
})

check('tagTree：覆盖率按可见行计、核心词 0 次也在树上、自由词进其它父级', () => {
  const tree = tagTree(rows)
  assert.equal(tree.total, 5)
  const action = tree.facets.action
  const delivery = action.find((group) => group.parent === '交付')
  assert.ok(delivery && delivery.children.some((child) => child.name === '推送' && child.count === 2))
  const validation = action.find((group) => group.parent === '校验')
  assert.ok(validation.children.some((child) => child.name === '校验' && child.coverage === 0.4))
  // 0.32：对象面退出标签体系，树里不再有 object 分区。
  assert.equal(tree.facets.object, undefined)
  assert.ok(tree.facets.action.some((group) => group.children.some((child) => child.name === '编写')))
})

check('derivedFamilyOf：显式族优先、否则首个动作面标签、无动作返回空', () => {
  assert.equal(derivedFamilyOf({ family: '自定义', context: ['推送'] }), '自定义')
  assert.equal(derivedFamilyOf({ context: ['Word', '推送', '校验'] }), '推送')
  assert.equal(derivedFamilyOf({ context: ['Word'] }), '')
})

check('backfillFamilies：只补未分族，resolver 预留接口可覆盖', () => {
  const preview = backfillFamilies({ experiences: rows })
  assert.equal(preview.scanned, 5)
  assert.deepEqual(preview.changes.map((change) => [change.id, change.to]), [['a3', '推送'], ['x1', '']].filter((pair) => pair[1] !== '') ) // x1 无动作不填
  const withResolver = backfillFamilies({ experiences: rows }, { resolver: ({ row }) => (row.id === 'x1' ? '手工族' : '') })
  assert.ok(withResolver.changes.some((change) => change.id === 'x1' && change.to === '手工族'))
})

check('representativesOf：同族取 G 最高，tie 取 lastSeenAt 新者', () => {
  const reps = representativesOf({ experiences: rows })
  const devValidation = reps.get('ty_dev\u0000校验')
  assert.equal(devValidation.id, 'a2')
  const devPush = reps.get('ty_dev\u0000推送')
  assert.equal(devPush.id, 'a3')
  assert.equal(reps.get('ty_office\u0000编写').id, 'b1')
})

console.log(`\n结果：通过 ${passed} 项，失败 ${failed} 项`)
process.exit(failed === 0 ? 0 : 1)
