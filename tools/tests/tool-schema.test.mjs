/**
 * 工具 schema 守卫：宿主严格校验要求每个带 properties 的 object 显式声明
 * additionalProperties；漏了会在安装/激活时报：
 *   JsonSchemaError: parameters.<x>.additionalProperties must be explicitly true or false
 * Run: node tools/tests/tool-schema.test.mjs
 */
import assert from 'node:assert/strict'
import { buildTools } from '../../kernel/tools.js'

const tools = buildTools((definition) => definition, { dataDir: 'C:/tmp/dsh-engram-schema-check' })
let bad = []
function walk(value, path, toolName) {
  if (value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${path}[${index}]`, toolName))
    return
  }
  // 宿主对「只要是 object」就要求显式 additionalProperties（带不带 properties 都一样）：
  // 0.35.0 就是漏在 items 上（`{type:'object'}` 没有 properties），激活时报
  // `parameters.chain.items.additionalProperties must be explicitly true or false`。
  if (value.type === 'object' && value.additionalProperties === undefined) {
    bad.push(`${toolName}.${path}`)
  }
  for (const [key, child] of Object.entries(value)) walk(child, path === '' ? key : `${path}.${key}`, toolName)
}

for (const tool of tools) walk(tool.parameters, '', tool.name)
assert.deepEqual(bad, [], `以下 object schema 缺 additionalProperties：${bad.join(', ')}`)

// 重点回归：0.20.0 在真实宿主上就卡在这两个参数
const names = new Set(tools.map((tool) => tool.name))
assert.ok(names.has('engram_record'))
assert.ok(names.has('engram_recall'))
assert.ok(names.has('engram_review'))
console.log('  ok   tool object schemas declare additionalProperties')
