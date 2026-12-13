/**
 * B-17 装机链路的版本自检：三处版本、启动信息、/health 与设置页都要能核对。
 *
 * Run: node tests/version-selfcheck-b17.test.mjs
 */
import assert from 'node:assert/strict'

import { bootInfoOf, noteBoot, noteMissing, resetBootForTests, runningVersionOf, versionReport, versionReportOf } from '../version.js'
import { handleHealth, pluginVersion } from '../../ui/api-core.js'
import { buildSettings } from '../../ui/api-settings.js'
import { createMockSource } from '../../ui/mock.js'

let passed = 0
let failed = 0

async function check(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.stack ? error.stack : error}`)
  }
}

function healthOf() {
  let body = ''
  const res = {
    statusCode: 0,
    setHeader() {},
    end(chunk) { body += chunk === undefined ? '' : String(chunk) },
  }
  handleHealth({
    req: {},
    res,
    active: { id: 'mock', readOnly: false },
    url: new URL('http://localhost/health'),
    method: 'GET',
    deps: {},
    config: {},
  })
  return { status: res.statusCode, payload: JSON.parse(body) }
}

await check('versionReportOf：同版本一致、异版本分叉、file 依赖不按版本号比', async () => {
  const same = versionReportOf({ running: '0.52.0', installed: '0.52.0', host: '^0.52.0' })
  assert.equal(same.consistent, true)
  assert.equal(same.hostMatch, true)
  const diff = versionReportOf({ running: '0.52.0', installed: '0.51.0', host: '0.50.0' })
  assert.equal(diff.consistent, false)
  assert.equal(diff.hostMatch, false)
  const fileDep = versionReportOf({ running: '0.52.0', installed: '0.52.0', host: 'file:C:/tmp/dsh-engram-0.52.0.tgz' })
  assert.equal(fileDep.consistent, true)
  assert.equal(fileDep.hostMatch, null)
  const noHost = versionReportOf({ running: '0.52.0', installed: '0.52.0', host: '' })
  assert.equal(noHost.hostMatch, null)
  assert.equal(versionReportOf({ running: '', installed: '0.52.0', host: '' }).consistent, false)
})

await check('versionReport：真实包 running 与 installed 一致且是版本号', async () => {
  const report = versionReport()
  assert.match(report.running, /^\d+\.\d+\.\d+/)
  assert.equal(report.installed, report.running)
  assert.equal(report.consistent, true)
  assert.equal(runningVersionOf(), report.running)
})

await check('noteBoot / noteMissing：启动信息可读、缺件去重、reset 可清', async () => {
  resetBootForTests()
  noteBoot({ tools: ['engram_record', 'engram_recall'], toolCount: 2, passiveMode: 'on', ms: 123 })
  noteMissing('./passive-recall.js', 'ERR_MODULE_NOT_FOUND')
  noteMissing('./passive-recall.js', '重复一次不应再加')
  const boot = bootInfoOf()
  assert.deepEqual(boot.tools, ['engram_record', 'engram_recall'])
  assert.equal(boot.toolCount, 2)
  assert.equal(boot.passiveMode, 'on')
  assert.equal(boot.ms, 123)
  assert.equal(boot.missing.length, 1)
  assert.equal(boot.missing[0].module, 'passive-recall.js')
  // 返回的是副本：外部改动不污染模块状态。
  boot.tools.push('hacked')
  assert.equal(bootInfoOf().tools.length, 2)
  resetBootForTests()
  assert.deepEqual(bootInfoOf().tools, [])
  assert.deepEqual(bootInfoOf().missing, [])
})

await check('GET /health：版本三项 + 工具 + 被动召回档位齐全', async () => {
  resetBootForTests()
  noteBoot({ tools: ['engram_record', 'engram_recall', 'engram_feedback'], toolCount: 3, passiveMode: 'on', ms: 42 })
  const { status, payload } = healthOf()
  assert.equal(status, 200)
  assert.equal(payload.ok, true)
  assert.equal(payload.data.version, pluginVersion())
  assert.equal(payload.data.versions.running, pluginVersion())
  assert.equal(payload.data.versions.installed, pluginVersion())
  assert.equal(payload.data.versions.consistent, true)
  assert.deepEqual(payload.data.tools, ['engram_record', 'engram_recall', 'engram_feedback'])
  assert.equal(payload.data.toolCount, 3)
  assert.equal(payload.data.passiveMode, 'on')
  assert.equal(payload.data.bootMs, 42)
  assert.deepEqual(payload.data.missing, [])
})

await check('GET /settings：runtime 带运行中/已装/工具/缺件', async () => {
  resetBootForTests()
  noteMissing('./ui/platform.mjs', 'ERR_MODULE_NOT_FOUND')
  noteBoot({ tools: ['engram_record'], toolCount: 1, passiveMode: 'shadow', ms: 7 })
  const data = buildSettings(createMockSource())
  assert.equal(typeof data.version, 'string')
  assert.equal(data.runtime.versions.installed, data.version)
  assert.equal(data.runtime.versions.consistent, true)
  // buildSettings 里工具清单字段叫 toolNames：readRuntimeEnv() 自带 tools（环境声明的工具），
  // HTTP 层合并时两者不能同名，界面按 toolNames 渲染（client/75-settings.js）。
  assert.deepEqual(data.runtime.toolNames, ['engram_record'])
  assert.equal(data.runtime.toolCount, 1)
  assert.equal(data.runtime.passiveMode, 'shadow')
  assert.equal(data.runtime.bootMs, 7)
  assert.equal(data.runtime.missing.length, 1)
  assert.equal(data.runtime.missing[0].module, 'ui/platform.mjs')
})

console.log(`\n[${passed}/${passed + failed}] version-selfcheck-b17`)
if (failed > 0) process.exitCode = 1
