import test from 'node:test'
import assert from 'node:assert/strict'

import {
  entitiesOf,
  extractiveSummary,
  fallbackConsolidation,
  parseModelJson,
  splitSegments,
  validateConsolidation,
} from '../consolidate/summarize.js'

test('splitSegments 按标点切段、长句按字符切、超限并尾段', () => {
  assert.deepEqual(splitSegments('甲。乙！丙？'), ['甲', '乙', '丙'])
  assert.deepEqual(splitSegments('第一行\n第二行'), ['第一行', '第二行'])
  const long = '字'.repeat(500)
  const chunks = splitSegments(long, { maxChars: 100 })
  assert.equal(chunks.length, 5)
  assert.equal(chunks.join(''), long)
  const many = splitSegments('一二三四五六七八九十。'.repeat(20), { maxSegments: 3 })
  assert.equal(many.length, 3)
  assert.ok(many[2].length > 0)
})

test('extractiveSummary 取首两段与末段并截断', () => {
  assert.equal(extractiveSummary(['甲', '乙', '丙', '丁']), '甲。乙。丁')
  assert.equal(extractiveSummary([]), '')
  const long = extractiveSummary(['一'.repeat(100), '二'.repeat(100), '三'.repeat(100)], 50)
  assert.equal(long.length, 50)
  assert.ok(long.endsWith('…'))
})

test('entitiesOf 抽中文二元组与英文词并去停用词', () => {
  const entities = entitiesOf('函数和方程的 FunctionGraph 很重要')
  assert.ok(entities.includes('函数'))
  assert.ok(entities.includes('方程'))
  assert.ok(entities.includes('functiongraph'))
  assert.ok(!entities.includes('我们'))
  assert.deepEqual(entities, [...entities].sort())
})

test('validateConsolidation 接受合法形状并夹取置信度', () => {
  const value = validateConsolidation({
    theme: { title: '函数', summary: '关于函数', entities: ['函数'] },
    atomics: [
      { statement: '函数是一一对应', kind: 'fact', confidence: 2 },
      { statement: '方程有根', kind: 'fact', confidence: 0.8 },
    ],
    relations: [{ from: 0, to: 1, role: 'causal', confidence: -1 }],
  })
  assert.equal(value.theme.title, '函数')
  assert.equal(value.atomics[0].confidence, 1)
  assert.equal(value.relations.length, 1)
  assert.equal(value.relations[0].confidence, 0)
})

test('validateConsolidation 拒绝缺字段、空 atomics 与越界关系', () => {
  const bad = [
    null,
    {},
    { theme: { title: 'x', summary: 'y' }, atomics: [] },
    { theme: { title: '', summary: 'y' }, atomics: [{ statement: 'x' }] },
    { theme: { title: 't', summary: 's' }, atomics: [{ statement: 'x' }], relations: [{ from: 0, to: 0, role: 'causal' }] },
    { theme: { title: 't', summary: 's' }, atomics: [{ statement: 'x' }], relations: [{ from: 0, to: 1, role: 'causal' }] },
    { theme: { title: 't', summary: 's' }, atomics: [{ statement: 'x' }], relations: [{ from: 0, to: 0, role: 'unknown' }] },
  ]
  for (const value of bad) {
    assert.throws(() => validateConsolidation(value), (error) => error && error.code === 'CONSOLIDATION_SCHEMA_INVALID')
  }
})

test('parseModelJson 接受围栏/前后废话，坏 JSON 抛 BAD_JSON', () => {
  const fence = String.fromCharCode(96).repeat(3)
  const payload = { theme: { title: '函数', summary: '关于函数' }, atomics: [{ statement: '函数是一一对应' }] }
  assert.equal(parseModelJson(JSON.stringify(payload)).theme.title, '函数')
  assert.equal(parseModelJson('前言\n' + fence + 'json\n' + JSON.stringify(payload) + '\n' + fence + '\n后记').theme.title, '函数')
  assert.throws(() => parseModelJson('没有 JSON'), (error) => error && error.code === 'CONSOLIDATION_BAD_JSON')
  assert.throws(() => parseModelJson('{坏 json}'), (error) => error && error.code === 'CONSOLIDATION_BAD_JSON')
})

test('fallbackConsolidation 产出主题、逐段原子与相邻因果边', () => {
  const output = fallbackConsolidation({ job: { key: 'job-1' }, page: { text: '甲。乙。丙。' } })
  assert.equal(output.atomics.length, 3)
  assert.equal(output.relations.length, 2)
  assert.equal(output.relations[0].from, 0)
  assert.equal(output.relations[1].to, 2)
  assert.equal(output.theme.title, '甲')
  assert.ok(output.theme.summary.includes('乙'))
  assert.equal(output.meta.jobKey, 'job-1')
})
