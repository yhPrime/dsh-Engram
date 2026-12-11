#!/usr/bin/env node
/**
 * P4 验收评测（计划书 §5）：四组消融 + top-3 + exp_recall P95。
 *
 * 组：
 *   legacy       无图（legacyRanking:true，旧排序）
 *   graph        有图无重排（词面锚定 + 一阶扩展 + E_cross + beta）
 *   full         全开（graph + 本地 bi-encoder + cross-encoder 重排）
 *   model-off    关模型（graph + gamRerank:on，但 models.available:false 回退）
 *
 * 数据：16 条 exp_record（8 条目标 + 8 条干扰），另建 8 个主题节点与 1 条 cross 边。
 * Run: node eval/p4/ablation.mjs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { buildTools } from '../../kernel/tools.js'
import { closeAllGamStores } from '../../kernel/event/record-bridge.js'
import { openGraphStore } from '../../kernel/graph/graph-store.js'
import { createLocalModels } from '../../kernel/models/index.js'

const ROOT = process.cwd()
const MODEL_DIR = path.join(ROOT, '_tmp', 'p0', 'models')
const TOKENIZERS_ENTRY = 'C:/Users/yh/.dsh/profiles/desktop/node_modules/@huggingface/tokenizers/dist/tokenizers.mjs'

const RECORDS = [
  { intent: '部署前先运行完整测试套件', action: '运行 pnpm test', outcome: 'success' },
  { intent: '部署失败立即回滚到上一版本', action: '执行回滚脚本', outcome: 'success' },
  { intent: '发布前需要负责人审批', action: '提交审批单', outcome: 'success' },
  { intent: '给课件加入引导页', action: '修改 pptx 版式', outcome: 'success' },
  { intent: '从镜像下载本地模型文件', action: '执行下载脚本', outcome: 'success' },
  { intent: '会话被压缩后原话仍然逐字保留', action: '读会话压缩文件', outcome: 'success' },
  { intent: 'git 提交前先检查 diff', action: '运行 git diff', outcome: 'success' },
  { intent: '沙箱写权限被拒绝', action: '改用只读命令', outcome: 'success' },
  { intent: '给客户写周报', action: '汇总本周进展', outcome: 'success' },
  { intent: '整理课件截图', action: '压缩图片', outcome: 'success' },
  { intent: '更新依赖版本', action: '执行 pnpm update', outcome: 'success' },
  { intent: '检查磁盘剩余空间', action: '运行 robocopy 统计', outcome: 'success' },
  { intent: '修复登录超时', action: '调整 token 过期时间', outcome: 'success' },
  { intent: '写发布说明', action: '整理 changelog', outcome: 'success' },
  { intent: '配置网络代理', action: '设置 https_proxy', outcome: 'success' },
  { intent: '备份本地数据库', action: '导出 sqlite 文件', outcome: 'success' },
]

const CASES = [
  { query: '部署前先跑完整测试', expect: 0 },
  { query: '部署失败怎么回滚', expect: 1 },
  { query: '发布前要谁审批', expect: 2 },
  { query: '课件加引导页', expect: 3 },
  { query: '从镜像下载模型', expect: 4 },
  { query: '会话压缩后原话还在吗', expect: 5 },
  { query: 'git 提交前看 diff', expect: 6 },
  { query: '沙箱写权限被拒', expect: 7 },
]

const THEMES = [
  { title: '部署 发布 测试 回滚 审批', members: [0, 1, 2] },
  { title: '课件 引导页 版式', members: [3] },
  { title: '模型 下载 镜像 网络', members: [4] },
  { title: '会话 压缩 原话 记忆', members: [5] },
  { title: 'git 提交 diff 检查', members: [6] },
  { title: '沙箱 写权限 拒绝', members: [7] },
]

function toolsFor(dataDir, extra = {}) {
  const config = {
    dataDir,
    autoBind: false,
    autoRecord: false,
    skillAutoDraft: false,
    usageLog: false,
    slimRecall: false,
    ...extra,
  }
  const built = buildTools((definition) => definition, config)
  return {
    record: built.find((tool) => tool.name === 'exp_record'),
    recall: built.find((tool) => tool.name === 'exp_recall'),
  }
}

function seed(dataDir) {
  const { record } = toolsFor(dataDir, { gamStore: true })
  const receipts = RECORDS.map((row) => record.execute({ ...row, typeName: 'p4', force: true }, {}))
  closeAllGamStores()
  const graph = openGraphStore({ root: path.join(dataDir, 'gam') })
  try {
    const themeIds = []
    for (const theme of THEMES) {
      const node = graph.putNode({
        granularity: 'theme',
        kind: 'theme',
        title: theme.title,
        statement: theme.title,
        cSum: theme.title,
      })
      themeIds.push(node.nodeId)
      for (const index of theme.members) {
        const nodeId = receipts[index].gam && receipts[index].gam.nodeId
        if (nodeId) graph.linkPointer({ from: node.nodeId, to: { kind: 'node', id: nodeId }, role: 'theme', confidence: 0.9, actor: 'eval' })
      }
    }
    if (themeIds.length >= 2) {
      graph.linkPointer({ from: themeIds[0], to: { kind: 'node', id: themeIds[2] }, role: 'cross', confidence: 0.5, actor: 'eval' })
    }
  } finally {
    graph.close()
  }
  return receipts
}

async function loadModels() {
  const ortEntry = pathToFileURL(path.join(MODEL_DIR, 'node_modules', 'onnxruntime-node', 'dist', 'index.js')).href
  const tokEntry = pathToFileURL(TOKENIZERS_ENTRY).href
  return createLocalModels({
    modelDir: MODEL_DIR,
    numThreads: 4,
    loadRuntime: async () => {
      const ortModule = await import(ortEntry)
      const tokModule = await import(tokEntry)
      return { ort: ortModule.default || ortModule, Tokenizer: tokModule.Tokenizer }
    },
  })
}

function makeGroups(dataDir, models) {
  return [
    { name: 'legacy', recall: toolsFor(dataDir, { legacyRanking: true }).recall },
    { name: 'graph', recall: toolsFor(dataDir, { graphRetrieval: true }).recall },
    { name: 'full', recall: toolsFor(dataDir, { graphRetrieval: true, gamRerank: 'on', models }).recall },
    { name: 'model-off', recall: toolsFor(dataDir, { graphRetrieval: true, gamRerank: 'on', models: { available: false, embed: async () => null, rerank: async () => null } }).recall },
  ]
}

async function call(recall, query) {
  const started = performance.now()
  let result = recall.execute({ intent: query, limit: 3, detail: true, mark: false }, {})
  if (result && typeof result.then === 'function') result = await result
  const ms = performance.now() - started
  const ids = (result.candidates || []).map((candidate) => {
    const evidence = (candidate.evidence || [])[0]
    return evidence && evidence.id ? evidence.id : null
  }).filter(Boolean)
  return { ids, ms, mode: result.mode, rerank: result.graph ? result.graph.rerank : null }
}

function percentile(values, p) {
  if (values.length === 0) return null
  const sorted = values.slice().sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function summarizeLatency(samples) {
  const values = samples.map((sample) => sample.ms)
  const mean = values.reduce((sum, value) => sum + value, 0) / (values.length || 1)
  return {
    n: values.length,
    mean: Number(mean.toFixed(2)),
    p50: Number((percentile(values, 50) || 0).toFixed(2)),
    p95: Number((percentile(values, 95) || 0).toFixed(2)),
    max: Number(Math.max(...values).toFixed(2)),
  }
}

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-p4-ablation-'))
  let models = null
  let modelInfo = { available: false, reason: 'not attempted' }
  const report = { generatedAt: new Date().toISOString(), dataDir, groups: [], cases: CASES.length, records: RECORDS.length }
  try {
    const receipts = seed(dataDir)
    const expectedIds = CASES.map((testCase) => receipts[testCase.expect].id)
    try {
      models = await loadModels()
      modelInfo = { available: models.available, reason: models.reason || null }
      if (models.available) await models.warmup()
    } catch (error) {
      modelInfo = { available: false, reason: String((error && error.message) || error) }
    }
    report.model = modelInfo
    const groups = makeGroups(dataDir, models)
    for (const group of groups) {
      const accuracy = []
      for (let index = 0; index < CASES.length; index++) {
        const result = await call(group.recall, CASES[index].query)
        accuracy.push({
          query: CASES[index].query,
          expect: expectedIds[index],
          top3: result.ids.slice(0, 3),
          hit: result.ids.slice(0, 3).includes(expectedIds[index]),
          mode: result.mode,
          rerank: result.rerank,
        })
      }
      const hits = accuracy.filter((row) => row.hit).length
      const latencySamples = []
      const iterations = group.name === 'legacy' || group.name === 'graph' ? 40 : 16
      for (let index = 0; index < iterations; index++) {
        const testCase = CASES[index % CASES.length]
        latencySamples.push(await call(group.recall, testCase.query))
      }
      report.groups.push({
        name: group.name,
        top3: { hits, total: CASES.length, rate: Number((hits / CASES.length).toFixed(4)) },
        latency: summarizeLatency(latencySamples),
        sampleRerank: latencySamples[0] ? latencySamples[0].rerank : null,
        accuracy,
      })
    }
    const legacy = report.groups.find((group) => group.name === 'legacy')
    const graph = report.groups.find((group) => group.name === 'graph')
    report.comparison = {
      legacyTop3: legacy ? legacy.top3 : null,
      graphTop3: graph ? graph.top3 : null,
      legacyP95: legacy ? legacy.latency.p95 : null,
      graphP95: graph ? graph.latency.p95 : null,
      p95Ratio: legacy && graph && legacy.latency.p95 > 0 ? Number((graph.latency.p95 / legacy.latency.p95).toFixed(4)) : null,
    }
  } finally {
    if (models && typeof models.dispose === 'function') await models.dispose()
    closeAllGamStores()
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
  const outDir = path.join(ROOT, '_tmp', 'p4')
  fs.mkdirSync(outDir, { recursive: true })
  const outFile = path.join(outDir, 'ablation.json')
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({
    outFile,
    model: report.model,
    comparison: report.comparison,
    groups: report.groups.map((group) => ({ name: group.name, top3: group.top3, latency: group.latency, sampleRerank: group.sampleRerank })),
  }, null, 2))
}
main().catch((error) => {
  console.error(error && error.stack ? error.stack : String(error))
  process.exitCode = 1
})