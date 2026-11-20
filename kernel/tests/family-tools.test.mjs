/** 0.28/0.29 纯函数：标签分级树、补族规则、族代表。 */
import assert from 'node:assert/strict'
import { backfillFamilies, derivedFamilyOf, parentOfTag, representativesOf, tagTree } from '../family-tools.js'

let passed = 0
let failed = 0
function check(name, fn) {
  try { fn(); passed += 1; console.log(`  ok   ${name}`) }
  catch (error) { failed += 1; console.log(`  FAIL ${name}\n       ${error && error.stack ? error.stack : error}`) }
}

const rows = [
  { id: 'a1', typeId: 'ty_dev', typeName: '开发', family: '校验', context: ['代码', '校验', '推送', '研学课'], G: 0.8, lastSeenAt: '2026-11-01' },
  { id: 'a2', typeId: 'ty_dev', typeName: '开发', family: '校验', context: ['代码', '校验', '研学课'], G: 0.9, lastSeenAt: '2026-11-02' },
  { id: 'a3', typeId: 'ty_dev', typeName: '开发', context: ['代码', '推送'], G: 0.5, lastSeenAt: '2026-11-03' },
  { id: 'b1', typeId: 'ty_office', typeName: '办公', family: '编写', context: ['Word', '编写'] },
  { id: 'x1', typeId: 'ty_dev', typeName: '开发', context: ['代码'], G: 0.1 },
]

check('parentOfTag：0.40 起只按面名分（action 面已收敛，不再有交付/沉淀父组）、未登记归其它', () => {
  // 0.40：action 面从「视图/可登记」收敛，父级 = 面名本身；不再有「交付/校验」这类父组。
  assert.equal(parentOfTag('提交'), 'action')
  assert.equal(parentOfTag('校验'), 'action')
  // 0.37：object 面已物理删除，Word 不再是登记词，按未登记归「其它」；主题面用现存词验证。
  assert.equal(parentOfTag('研学课'), 'topic')
  assert.equal(parentOfTag('Word'), '其它')
  assert.equal(parentOfTag('未知词'), '其它')
})

check('tagTree：0.40 起只出三面（action 面收敛）、覆盖率按可见行计、未登记不冒充', () => {
  const tree = tagTree(rows)
  assert.equal(tree.total, 5)
  // 0.40：action 面从视图收敛，树里不再有 action 分区；object 面 0.32 已退出。
  assert.equal(tree.facets.action, undefined, '0.40 起 action 面不再出现')
  assert.equal(tree.facets.object, undefined)
  // topic 面仍有内容，覆盖率按可见行（2/5=0.4）。
  const topic = tree.facets.topic
  assert.ok(Array.isArray(topic) && topic.length >= 1, `topic 面应有内容：${JSON.stringify(tree.facets)}`)
  const child = topic.flatMap((group) => group.children).find((item) => item.name === '研学课')
  assert.ok(child && child.coverage === 0.4, `研学课覆盖率应为 0.4：${JSON.stringify(topic)}`)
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
