/**
 * 运行环境 + appliesTo 门控（P1）
 *  - 设置里的 currentModel / currentTool / currentEnvironment 作为默认运行环境；
 *  - engram_recall 的 currentEnv 可字段级覆盖；
 *  - match 正常返回、partial 降权保留、mismatch 默认隐藏（includeMismatched 才返回）；
 *  - 未配置/旧配置 → unscoped，不硬拦。
 * Run: node kernel/tests/runtime-env.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { writeEngineConfig, readEngineConfig } from '../settings.js'

const testHome = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-runtime-env-'))
process.env.DSH_HOME = testHome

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
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

const resetSettings = () => writeEngineConfig({ currentModel: null, currentTool: null, currentEnvironment: null })
const newAgent = () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-runtime-lib-')), '.exp')
  const tools = buildTools((definition) => definition, { dataDir: dir })
  const call = (name, args) => tools.find((item) => item.name === name).execute(args)
  return {
    dir,
    record: (input) => call('engram_record', input),
    recall: (args) => call('engram_recall', { detail: true, limit: 8, ...args }),
  }
}

/** 4 条同意图、不同做法：声明工具匹配 / 不匹配 / 模型+工具部分匹配 / 未声明。 */
function seed(agent) {
  // 用 kind=step + 不同 stepIndex：避免「同意图不同做法、都成功」被取代规则合并成一条。
  const base = { intent: '给研学课 PPT 插一页过渡页', outcome: 'success', type: 'PPT / 课件', kind: 'step', taskId: 'task-runtime', stepTotal: 4 }
  agent.record({ ...base, stepIndex: 1, action: '克隆相邻页再改字', appliesTo: { tools: ['dsh-engram@0.20.0'] } })
  agent.record({ ...base, stepIndex: 2, action: '直接改原页文案', appliesTo: { tools: ['old-tool@0.9'] } })
  agent.record({ ...base, stepIndex: 3, action: '先写讲义再倒推', appliesTo: { models: ['flash'], tools: ['dsh-engram@0.20.0'] } })
  agent.record({ ...base, stepIndex: 4, action: '没有声明范围' })
}

const candidateOf = (result, action) => (result.candidates || []).find((candidate) => candidate.action === action)

check('默认未配置运行环境：applicability=unscoped，不隐藏任何经验', () => {
  resetSettings()
  const agent = newAgent()
  seed(agent)
  const result = agent.recall({ intent: '给研学课 PPT 插一页过渡页' })
  assert.equal(result.candidates.length, 4)
  assert.ok(result.candidates.every((candidate) => candidate.applicability === 'unscoped'))
  assert.equal(result.applicabilityFiltered, undefined)
  assert.equal(result.applicabilityNote, undefined)
  assert.equal(result.currentEnv, undefined, '没声明环境就不回显')
})

check('设置 currentTool 生效：match 返回、mismatch 默认隐藏并给说明', () => {
  resetSettings()
  writeEngineConfig({ currentTool: 'dsh-engram@0.20.0' }, process.env)
  const agent = newAgent()
  seed(agent)
  const result = agent.recall({ intent: '给研学课 PPT 插一页过渡页' })
  assert.equal(candidateOf(result, '克隆相邻页再改字').applicability, 'match')
  assert.equal(candidateOf(result, '没有声明范围').applicability, 'unscoped')
  assert.equal(candidateOf(result, '直接改原页文案'), undefined, 'mismatch 默认不返回')
  assert.equal(result.applicabilityFiltered, 1)
  assert.match(result.applicabilityNote, /不匹配/)
  assert.match(result.applicabilityNote, /includeMismatched/)
  assert.deepEqual(result.currentEnv, { models: [], tools: ['dsh-engram@0.20.0'], environment: '' })
})

check('partial：模型不匹配、工具匹配 → 保留但降权并提示', () => {
  resetSettings()
  writeEngineConfig({ currentModel: 'deepseek-pro', currentTool: 'dsh-engram@0.20.0' }, process.env)
  const agent = newAgent()
  seed(agent)
  const result = agent.recall({ intent: '给研学课 PPT 插一页过渡页' })
  const partial = candidateOf(result, '先写讲义再倒推')
  assert.ok(partial !== undefined, 'partial 不应被隐藏')
  assert.equal(partial.applicability, 'partial')
  assert.match(result.applicabilityNote, /部分匹配/)
})

check('includeMismatched=true：mismatch 返回并标注，不静默丢', () => {
  resetSettings()
  writeEngineConfig({ currentTool: 'dsh-engram@0.20.0' }, process.env)
  const agent = newAgent()
  seed(agent)
  const result = agent.recall({ intent: '给研学课 PPT 插一页过渡页', includeMismatched: true })
  const mismatch = candidateOf(result, '直接改原页文案')
  assert.ok(mismatch !== undefined)
  assert.equal(mismatch.applicability, 'mismatch')
  assert.equal(result.applicabilityFiltered, undefined)
  assert.match(result.applicabilityNote, /显式打开/)
})

check('currentEnv 覆盖设置（字段级）：覆盖工具后匹配关系反转', () => {
  resetSettings()
  writeEngineConfig({ currentTool: 'dsh-engram@0.20.0' }, process.env)
  const agent = newAgent()
  seed(agent)
  const result = agent.recall({ intent: '给研学课 PPT 插一页过渡页', currentEnv: { tool: 'old-tool@0.9' } })
  assert.equal(candidateOf(result, '直接改原页文案').applicability, 'match', '覆盖后旧工具经验应匹配')
  assert.equal(candidateOf(result, '克隆相邻页再改字'), undefined, '未覆盖的设置不再生效于本次调用')
  assert.deepEqual(result.currentEnv.tools, ['old-tool@0.9'])
})

check('旧配置兼容：只有旧键时运行环境为空，不报错、不隐藏', () => {
  writeEngineConfig({ currentModel: null, currentTool: null, currentEnvironment: null, feedbackEta: 0.5 }, process.env)
  assert.equal(readEngineConfig(process.env).feedbackEta, 0.5)
  const agent = newAgent()
  seed(agent)
  const result = agent.recall({ intent: '给研学课 PPT 插一页过渡页' })
  assert.equal(result.candidates.length, 4)
  assert.ok(result.candidates.every((candidate) => candidate.applicability === 'unscoped'))
})

fs.rmSync(testHome, { recursive: true, force: true })
console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
