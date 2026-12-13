/**
 * 数据位置解析测试（独立化）
 *  - config.dataDir > ENGRAM_DATA_DIR > settings.currentRoot > 默认 $DSH_HOME/.exp；
 *  - settings 读写、setCurrentRoot 生效；
 *  - 不依赖记忆插件、不读 providerStateFile。
 * Run: node tests/settings.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { ENGINE_CONFIG_DEFAULTS, moveDataRoot, readEngineConfig, readRuntimeEnv, mergeRuntimeEnv, readSettings, resolveEngramDataDir, setCurrentRoot, settingsFile, storageRootFor, writeEngineConfig } from '../settings.js'
import { ensureDefaultTypes, readStore } from '../store.js'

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
    console.log(`       ${error && error.message ? error.message : error}`)
  }
}

const newEnv = () => ({ DSH_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'engram-settings-')) })

check('设置文件在 $DSH_HOME/engram/settings.json', () => {
  const env = newEnv()
  assert.equal(settingsFile(env), path.join(env.DSH_HOME, 'engram', 'settings.json'))
})

check('默认目录：$DSH_HOME/.exp', () => {
  const env = newEnv()
  assert.equal(resolveEngramDataDir({}, env), path.join(env.DSH_HOME, '.exp'))
})

check('引擎缺省：自动记录默认开（0.51 B-06），可显式关', () => {
  const env = newEnv()
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRecord, true)
  assert.equal(readEngineConfig(env).autoRecord, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRecordDedupeSimilarity, 0.9)
  assert.equal(ENGINE_CONFIG_DEFAULTS.autoRecordSessionCap, 30)
  writeEngineConfig({ autoRecord: false }, env)
  assert.equal(readEngineConfig(env).autoRecord, false, '显式关闭后要能读到 false')
})

check('0.59.0 开箱即用缺省：GAM 采集/巩固/图检索/记忆卡默认开，没存过就生效', () => {
  const env = newEnv()
  assert.equal(ENGINE_CONFIG_DEFAULTS.gamStore, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.graphRetrieval, true)
  assert.equal(ENGINE_CONFIG_DEFAULTS.legacyRanking, false)
  assert.equal(ENGINE_CONFIG_DEFAULTS.consolidation, 'on')
  assert.equal(ENGINE_CONFIG_DEFAULTS.consolidationJobsPerTurn, 2)
  assert.equal(ENGINE_CONFIG_DEFAULTS.passiveRecallMemory, 'on')
  assert.equal(ENGINE_CONFIG_DEFAULTS.passiveRecallMemoryLimit, 2)
  assert.equal(ENGINE_CONFIG_DEFAULTS.passiveRecallMemoryMaxChars, 400)
  assert.equal(ENGINE_CONFIG_DEFAULTS.passiveRecallMemoryMinScore, 0.4)
  const config = readEngineConfig(env)
  assert.equal(config.consolidation, 'on', '没存过时应读到新缺省')
  assert.equal(config.passiveRecallMemory, 'on')
})

check('settings.currentRoot 生效；config.dataDir 优先', () => {
  const env = newEnv()
  const root = path.join(env.DSH_HOME, 'my-root')
  setCurrentRoot(root, env)
  assert.equal(readSettings(env).currentRoot, path.resolve(root))
  assert.equal(resolveEngramDataDir({}, env), path.resolve(root))
  assert.equal(resolveEngramDataDir({ dataDir: 'D:/explicit' }, env), path.resolve('D:/explicit'))
})

check('选择父目录时自动落到 .exp；.exp 本身和旧库保持原样', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-storage-root-'))
  assert.equal(storageRootFor(base), path.join(base, '.exp'))
  assert.equal(storageRootFor(path.join(base, '.exp')), path.join(base, '.exp'))
  const legacy = path.join(base, 'old-lib')
  fs.mkdirSync(legacy, { recursive: true })
  fs.writeFileSync(path.join(legacy, 'manifest.json'), '{}')
  assert.equal(storageRootFor(legacy), legacy)
  fs.rmSync(base, { recursive: true, force: true })
})

check('换到不存在的根：初始化目录 + 默认主分类', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-root-init-'))
  const oldRoot = path.join(base, 'missing-old')
  const newRoot = path.join(base, 'new-root')
  const moved = moveDataRoot(oldRoot, newRoot)
  assert.equal(moved.missing, true)
  ensureDefaultTypes(newRoot)
  assert.ok(fs.existsSync(path.join(newRoot, 'manifest.json')))
  assert.equal(readStore(newRoot).types.filter((type) => type.system !== true).length, 6)
  fs.rmSync(base, { recursive: true, force: true })
})

check('ENGRAM_DATA_DIR 压过 currentRoot', () => {
  const env = newEnv()
  setCurrentRoot(path.join(env.DSH_HOME, 'root'), env)
  const fromEnv = resolveEngramDataDir({}, { ...env, ENGRAM_DATA_DIR: path.join(env.DSH_HOME, 'env-data') })
  assert.equal(fromEnv, path.join(env.DSH_HOME, 'env-data'))
})

check('不读 providerStateFile：独立解析与它无关', () => {
  const env = newEnv()
  const stateFile = path.join(env.DSH_HOME, 'memory-providers.json')
  fs.writeFileSync(stateFile, JSON.stringify({ services: { 'exp-lib': { dataDir: path.join(env.DSH_HOME, 'wrong') } } }), 'utf8')
  const resolved = resolveEngramDataDir({ providerStateFile: stateFile }, env)
  assert.equal(resolved, path.join(env.DSH_HOME, '.exp'))
})

check('切换存储位置：空目标整库搬过去，非空目标拒绝', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-move-'))
  const source = path.join(base, 'old', '.exp')
  const target = path.join(base, 'new', '.exp')
  fs.mkdirSync(source, { recursive: true })
  fs.writeFileSync(path.join(source, 'manifest.json'), '{"x":1}', 'utf8')
  const result = moveDataRoot(source, target)
  assert.equal(result.moved, true)
  assert.equal(fs.existsSync(source), false)
  assert.equal(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'), '{"x":1}')

  const occupied = path.join(base, 'occupied')
  fs.mkdirSync(occupied, { recursive: true })
  fs.writeFileSync(path.join(occupied, 'keep.txt'), 'keep', 'utf8')
  assert.throws(() => moveDataRoot(target, occupied), /已经有数据/)
  assert.equal(fs.existsSync(path.join(occupied, 'keep.txt')), true)
  fs.rmSync(base, { recursive: true, force: true })
})

check('旧配置兼容：只有旧键时运行环境为空（unscoped）', () => {
  const env = newEnv()
  writeEngineConfig({ feedbackEta: 0.5, routing: 'off' }, env)
  assert.equal(readEngineConfig(env).feedbackEta, 0.5)
  const runtime = readRuntimeEnv({}, env)
  assert.equal(runtime.currentModel, '')
  assert.equal(runtime.currentTool, '')
  assert.equal(runtime.currentEnvironment, '')
  assert.deepEqual(runtime.models, [])
  assert.deepEqual(runtime.tools, [])
})

check('运行环境读写：config 覆盖设置，空串=未声明', () => {
  const env = newEnv()
  writeEngineConfig({ currentModel: 'deepseek-flash', currentTool: 'dsh-engram@0.20.0', currentEnvironment: 'Windows' }, env)
  const saved = readRuntimeEnv({}, env)
  assert.equal(saved.currentModel, 'deepseek-flash')
  assert.deepEqual(saved.tools, ['dsh-engram@0.20.0'])
  assert.equal(saved.environment, 'Windows')
  const overridden = readRuntimeEnv({ currentModel: 'deepseek-pro' }, env)
  assert.deepEqual(overridden.models, ['deepseek-pro'], '插件 config 优先于设置')
  assert.deepEqual(overridden.tools, ['dsh-engram@0.20.0'], '未覆盖的字段沿用设置')
  const blank = readRuntimeEnv({ currentModel: '  ' }, env)
  assert.deepEqual(blank.models, [], '空白等于未声明')
})

check('mergeRuntimeEnv：currentEnv 字段级覆盖，不丢设置里的其它维度', () => {
  const base = { models: ['flash'], tools: ['dsh-engram@0.20.0'], environment: 'Windows', currentModel: 'flash', currentTool: 'dsh-engram@0.20.0', currentEnvironment: 'Windows' }
  const byModel = mergeRuntimeEnv(base, { models: ['pro'] })
  assert.deepEqual(byModel.models, ['pro'])
  assert.deepEqual(byModel.tools, ['dsh-engram@0.20.0'])
  assert.equal(byModel.environment, 'Windows')
  const bySingular = mergeRuntimeEnv(base, { tool: 'other-tool' })
  assert.deepEqual(bySingular.tools, ['other-tool'])
  assert.deepEqual(bySingular.models, ['flash'])
  assert.deepEqual(mergeRuntimeEnv(base, null), base)
})

console.log('')
console.log(`结果：通过 ${passed} 项，失败 ${failed} 项`)
if (failed > 0) process.exit(1)
