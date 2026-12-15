/**
 * 被动注入质量闸门与整条预算渲染（白盒 + 对抗样例）。
 * Run: node --test kernel/tests/passive-quality.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { qualityReasonOf, isPassiveQuality } from '../passive-quality.js'
import {
  EXPERIENCE_HEADER,
  MEMORY_HEADER,
  selectExperiencePassive,
  selectMemoryPassive,
  sentenceEndPositions,
} from '../passive-render.js'

test('质量闸门：明确空洞判 hole，包括括号里的未留存/未记录', () => {
  const holes = [
    '（版本号当时未留存）',
    '当时未留存',
    '（名称未记录）',
    '[标识未记录]',
    '【路径未留存】',
    '工具名未留存',
    '结果当时未记录',
  ]
  for (const text of holes) assert.equal(qualityReasonOf(text), 'hole', text)
  assert.equal(isPassiveQuality('（版本号当时未留存）'), false)
})

test('质量闸门：合法占位、结果未留存、省略号、长文本、正常短句都放行', () => {
  const healthy = [
    '读取 <path> 和 <version> 字段后再写配置',
    '调用 <id> 接口前先校验 <url>',
    '结果未留存',
    '结果未记录',
    '正常省略号……后面还有结论',
    '甲'.repeat(300),
    '先看结果。',
    '短句',
    '读取 `path/to/file` 后再回答',
    '示例：\n```\nconst x = 1\n```',
    '结论（已验证）！',
  ]
  for (const text of healthy) assert.equal(qualityReasonOf(text), null, text)
  assert.equal(isPassiveQuality('结果未留存'), true)
})

test('质量闸门：明显碎片判 fragment', () => {
  const fragments = [
    '步骤 →',
    '先读配置 ->',
    '调用 `foo',
    '示例：\n```\nconst x = 1',
    '先这样（再那样',
    '他说：“开始',
    '第一步，',
    '先读后写：',
  ]
  for (const text of fragments) assert.equal(qualityReasonOf(text), 'fragment', text)
})

test('质量闸门：非字符串、空串、纯空白、控制字符判 invalid', () => {
  for (const value of [null, undefined, 12, {}, [], '', '   ', '\n\t ', '含\u0000控制字符']) {
    assert.equal(qualityReasonOf(value), 'invalid', JSON.stringify(value))
  }
})

test('句界：版本号/小数/连续点不切，中文句末与英文句末切在完整句后', () => {
  assert.deepEqual(sentenceEndPositions('升级到 0.59.1 版本'), [])
  assert.deepEqual(sentenceEndPositions('甲'.repeat(40)), [])
  assert.deepEqual(sentenceEndPositions('等等...还没完'), [])
  assert.deepEqual(sentenceEndPositions('第一句。第二句！'), [4, 8])
  assert.deepEqual(sentenceEndPositions('Done. Next! Last?'), [5, 11, 17])
  assert.deepEqual(sentenceEndPositions('He said "Done." Next.'), [15, 21])
})

test('经验卡：完整条放得下时不按字段截断，整条带来源可读', () => {
  const item = {
    id: 'exp_full',
    family: 'F'.repeat(20),
    intent: 'I'.repeat(50) + '。',
    action: 'A'.repeat(90) + '。',
    outcome: 'success',
    applicability: 'partial',
    similarity: 0.8,
    score: 0.7,
  }
  const picked = selectExperiencePassive({ items: [item], maxChars: 2000 }, {})
  assert.equal(picked.items.length, 1)
  assert.ok(picked.text.startsWith(EXPERIENCE_HEADER))
  assert.ok(picked.text.includes('【' + 'F'.repeat(20) + '】'))
  assert.ok(picked.text.includes('I'.repeat(50)))
  assert.ok(picked.text.includes('A'.repeat(90)))
  assert.ok(picked.text.includes('（成功）'))
  assert.ok(picked.text.includes('〔环境部分匹配〕'))
  assert.equal(picked.text.includes('摘要，来源'), false)
  assert.equal(picked.text.includes('…'), false)
  assert.ok(Array.from(picked.text).length <= 2000)
  assert.equal(picked.rejected.length, 0)
})

test('经验卡：超预算只按完整句压缩，保留动作/成败/摘要标记/来源 id', () => {
  const item = {
    id: 'exp_1',
    family: '核验',
    intent: '先核对事实。再查证来源。最后写成清单。再复核结论并留存依据。确认无误后再交付。最后确认交付。',
    action: '逐条核验。补上引用。输出结论。标注每条依据位置。',
    outcome: 'failed',
  }
  const picked = selectExperiencePassive({ items: [item], maxChars: 120 }, {})
  assert.equal(picked.items.length, 1)
  assert.ok(Array.from(picked.text).length <= 120)
  assert.ok(picked.text.startsWith(EXPERIENCE_HEADER + '\n1. 【核验】'))
  assert.ok(picked.text.includes(' → '))
  assert.ok(picked.text.includes('（失败）'))
  assert.ok(picked.text.endsWith('（摘要，来源 exp_1）'), picked.text)
  assert.ok(picked.text.includes('（摘要，来源 exp_1）'))
  const body = picked.text.slice(picked.text.indexOf('\n1. ') + 4)
  const arrow = body.indexOf(' → ')
  const intentCore = body.slice('【核验】'.length, arrow)
  const rest = body.slice(arrow + 3)
  const actionCore = rest.slice(0, rest.indexOf('（失败）'))
  const prefixes = (text) => text.split('。').filter(Boolean).map((_, i, arr) => arr.slice(0, i + 1).join('。') + '。')
  const intents = prefixes(item.intent)
  const actions = prefixes(item.action)
  assert.ok(intents.includes(intentCore), '意图必须是完整句组合：' + intentCore)
  assert.ok(actions.includes(actionCore), '动作必须是完整句组合：' + actionCore)
  assert.equal(intentCore === item.intent && actionCore === item.action, false, '超预算必须触发压缩')
  assert.equal(picked.text.includes('…'), false)
})

test('经验卡：无句界又超预算整条跳过，只留空串与 over-budget', () => {
  const item = { id: 'exp_long', family: '核验', intent: '甲'.repeat(100), action: '乙'.repeat(100), outcome: 'success' }
  const picked = selectExperiencePassive({ items: [item], maxChars: 120 }, {})
  assert.equal(picked.text, '')
  assert.equal(picked.items.length, 0)
  assert.deepEqual(picked.rejected, [{ kind: 'experience', id: 'exp_long', reason: 'over-budget' }])
  assert.equal(picked.text.includes(EXPERIENCE_HEADER), false, '只有头部不出卡')
})

test('经验卡：跳过不留编号空洞，编号只按实际入选顺序', () => {
  const items = [
    { id: 'bad_hole', family: '核验', intent: '（版本号当时未留存）', action: '做', outcome: 'success' },
    { id: 'bad_long', family: '核验', intent: '甲'.repeat(100), action: '乙'.repeat(100), outcome: 'success' },
    { id: 'good', family: '核验', intent: '先核对。', action: '再回答。', outcome: 'success' },
  ]
  const picked = selectExperiencePassive({ items, maxChars: 120 }, {})
  assert.equal(picked.items.length, 1)
  assert.equal(picked.items[0].id, 'good')
  assert.ok(picked.text.includes('\n1. 【核验】先核对。 → 再回答。（成功）'), picked.text)
  assert.equal(picked.text.includes('\n2. '), false)
  assert.equal(picked.text.includes('bad_hole'), false)
  assert.deepEqual(picked.rejected.map((r) => r.reason), ['hole', 'over-budget'])
})

test('经验卡：选择器防御性拒绝空洞条，不放行坏内容', () => {
  const items = [
    { id: 'hole', family: '核验', intent: '先读名称（名称未记录）', action: '再回答', outcome: 'success' },
    { id: 'ok', family: '核验', intent: '先读资料。', action: '再回答。', outcome: 'success' },
  ]
  const picked = selectExperiencePassive({ items, maxChars: 600 }, {})
  assert.equal(picked.items.length, 1)
  assert.equal(picked.items[0].id, 'ok')
  assert.equal(picked.text.includes('未记录'), false)
  assert.ok(picked.text.includes('1. 【核验】先读资料。 → 再回答。（成功）'), picked.text)
  assert.deepEqual(picked.rejected, [{ kind: 'experience', id: 'hole', reason: 'hole' }])
})

test('记忆卡：完整摘要放得下时不提前截断', () => {
  const summary = '系统保留原话与时间线。' + '补充身份与背景资料。'.repeat(20)
  const picked = selectMemoryPassive({ items: [{ nodeId: 'node_full', summary, score: 0.9 }], maxChars: 1200 }, {})
  assert.equal(picked.items.length, 1)
  assert.equal(picked.text, MEMORY_HEADER + '\n1. ' + summary)
  assert.equal(picked.text.includes('摘要，来源'), false)
  assert.equal(picked.text.includes('…'), false)
})

test('记忆卡：超预算按完整句压缩，带摘要标记与 nodeId', () => {
  const summary = '系统保留原话与时间线。' + '第二句补充身份与背景资料。'.repeat(8)
  const picked = selectMemoryPassive({ items: [{ nodeId: 'node_abc', summary, score: 0.9 }], maxChars: 120 }, {})
  assert.equal(picked.items.length, 1)
  assert.ok(Array.from(picked.text).length <= 120)
  assert.ok(picked.text.startsWith(MEMORY_HEADER + '\n1. '))
  assert.ok(picked.text.endsWith('（摘要，来源 node_abc）'), picked.text)
  const core = picked.text.split('\n')[1].replace(/^1\. /u, '').replace(/（摘要，来源 node_abc）$/u, '')
  assert.match(core, /^(?:系统保留原话与时间线。|第二句补充身份与背景资料。)+$/u)
  assert.equal(core.endsWith('。'), true)
  assert.ok((core.match(/第二句补充身份与背景资料。/gu) || []).length < 8)
})

test('记忆卡：无句界超长摘要整条跳过，不返回半句或只有头', () => {
  const picked = selectMemoryPassive({ items: [{ nodeId: 'node_long', summary: '甲'.repeat(300), score: 0.9 }], maxChars: 120 }, {})
  assert.equal(picked.text, '')
  assert.equal(picked.items.length, 0)
  assert.deepEqual(picked.rejected, [{ kind: 'memory', id: 'node_long', reason: 'over-budget' }])
})

test('记忆卡：选择器防御性拒绝空洞条，后续健康条照常编号', () => {
  const picked = selectMemoryPassive({
    items: [
      { nodeId: 'node_hole', summary: '用户名称（名称未记录）', score: 0.9 },
      { nodeId: 'node_ok', summary: '用户希望保留原话与时间线', score: 0.8 },
    ],
    maxChars: 400,
  }, {})
  assert.equal(picked.items.length, 1)
  assert.equal(picked.items[0].nodeId, 'node_ok')
  assert.equal(picked.text, MEMORY_HEADER + '\n1. 用户希望保留原话与时间线')
  assert.deepEqual(picked.rejected, [{ kind: 'memory', id: 'node_hole', reason: 'hole' }])
})

test('两张卡都只返回完整可用条目，budget 上限生效', () => {
  const long = { id: 'e', family: '核', intent: '甲'.repeat(500), action: '乙'.repeat(500), outcome: 'success' }
  assert.equal(selectExperiencePassive({ items: [long], maxChars: 120 }, {}).text, '')
  assert.equal(selectMemoryPassive({ items: [{ nodeId: 'm', summary: '甲'.repeat(500) }], maxChars: 120 }, {}).text, '')
  const okExp = selectExperiencePassive({ items: [{ id: 'e2', family: '核', intent: '短', action: '做', outcome: 'success' }] }, {})
  assert.ok(Array.from(okExp.text).length <= 600)
  const okMem = selectMemoryPassive({ items: [{ nodeId: 'm2', summary: '短摘要' }] }, {})
  assert.ok(Array.from(okMem.text).length <= 400)
})
