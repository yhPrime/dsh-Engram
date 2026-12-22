/**
 * 设置面覆盖守卫（2026-12-22 全量开关补齐）：
 * 内核每个可调开关/档位都能在 SETTINGS_SPEC 找到控件；仅结构化/内部键与死键例外，且例外必须显式列名。
 * Run: node ui/tests/settings-coverage.test.mjs
 */
import assert from 'node:assert/strict'
import { ENGINE_CONFIG_DEFAULTS } from '../../kernel/settings.js'
import { SETTINGS_SPEC } from '../shell.js'

// 不进普通表单的键及理由：结构化对象/数组没有合适的单控件；死键明确不暴露。
const EXEMPT = new Map([
  ['m4ForgettingGrayScopes', '数组型实验治理范围，需专门 UI，不是布尔/档位开关'],
  ['m3LocalEmbedding', '对象型本地模型路径配置，需可信绝对路径，不放进普通表单'],
  ['forgetting', '死键：无任何内核读取点，不应提供假开关'],
])
const fields = SETTINGS_SPEC.config
const keys = fields.map((field) => field.key)
const defaults = Object.keys(ENGINE_CONFIG_DEFAULTS)
const missing = defaults.filter((key) => !keys.includes(key) && !EXEMPT.has(key))
assert.deepEqual(missing, [], '内核默认键没有界面控件：' + missing.join(', '))
for (const key of keys) assert.ok(fields.filter((field) => field.key === key).length === 1, 'SETTINGS_SPEC.config 重复键：' + key)
for (const field of fields) {
  assert.ok(['boolean', 'number', 'enum', 'string'].includes(field.type), '未知控件类型：' + field.key + ' ' + field.type)
  assert.ok(typeof field.label === 'string' && field.label.length > 0, '缺标签：' + field.key)
  assert.ok(typeof field.tip === 'string' && field.tip.length > 8, '缺说明：' + field.key)
  if (field.type === 'enum') { assert.ok(Array.isArray(field.values) && field.values.length > 0, 'enum 缺 values：' + field.key); if (field.labels) for (const value of field.values) assert.ok(typeof field.labels[value] === 'string', 'enum 缺中文标签：' + field.key + '/' + value) }
}
// 关键缺口的回归钉：曾缺失的 30+ 内核键必须有控件；布尔默认应与 ENGINE_CONFIG_DEFAULTS 一致。
for (const key of ['skillGraph', 'skillAutoCandidate', 'skillCardChars', 'skillCardMax', 'skillCardThemeScore', 'catalogMaxSkills', 'catalogDescriptionChars', 'retrievalMode', 'criticUnknownMode', 'legacyRanking', 'graphRetrieval', 'gamStore', 'gamRerank', 'consolidation', 'consolidationJobsPerTurn', 'passiveRecallQueryExpand', 'passiveRecallMemory', 'passiveRecallMemoryLimit', 'passiveRecallMemoryMaxChars', 'passiveRecallMemoryMinScore', 'trustGovernance', 'scopeIsolation', 'coldStart', 'coldStartTurns', 'coldStartMinConfidence', 'm4ForgettingMode', 'continuityAssembly', 'v14SoftMemory', 'v14AlwaysPresent', 'v14TaskContinuity']) {
  assert.ok(keys.includes(key), '曾缺失的内核键没有补上控件：' + key)
}
for (const key of ['memoryLine', 'hint', 'usageLog', 'induction', 'skillGraph', 'graphRetrieval', 'gamStore', 'passiveRecallQueryExpand', 'skillCatalog']) {
  const field = fields.find((item) => item.key === key)
  if (key in ENGINE_CONFIG_DEFAULTS) assert.equal(field.default, ENGINE_CONFIG_DEFAULTS[key], '布尔默认显示与内核不一致：' + key)
}
const uiFields = SETTINGS_SPEC.ui
assert.ok(uiFields.some((item) => item.key === 'graphBloom' && item.default === true), 'graphBloom 默认显示应为开')
assert.ok(uiFields.some((item) => item.key === 'graphGlitch' && item.default === true), 'graphGlitch 默认显示应为开')
const body = fields.find((item) => item.key === 'skillBodyMode')
assert.deepEqual(body.values, ['sections', 'full', 'clip'], 'skillBodyMode 三档不完整')
console.log(`ok 设置覆盖：${defaults.length} 个内核键 / ${fields.length} 个 config 控件 / ${EXEMPT.size} 个显式例外`)
