import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { buildTools } from '../../kernel/tools.js'

const dataDir = path.resolve(process.env.GAM_DATA_DIR || '_tmp/p4/runtime-host')
const list = buildTools((definition) => definition, {
  dataDir,
  autoBind: false,
  autoRecord: false,
  skillAutoDraft: false,
  usageLog: false,
  graphRetrieval: true,
  legacyRanking: false,
  gamRerank: 'off',
  slimRecall: false,
})
const recall = list.find((tool) => tool.name === 'exp_recall')
const queries = ['Engram 长期记忆 重构 验收', '宿主模型通道 原始会话回读', '图检索 经验召回契约']
const out = []
for (const intent of queries) {
  const started = performance.now()
  const result = recall.execute({ intent, limit: 3 }, {})
  out.push({
    intent,
    ms: Number((performance.now() - started).toFixed(3)),
    mode: result.mode,
    candidates: (result.candidates || []).length,
    memories: (result.memories || []).map((m) => ({ granularity: m.granularity, summary: m.summary, sessionId: m.sessionId, pageId: m.pageId, seqFrom: m.seqFrom, seqTo: m.seqTo, excerpt: m.excerpt })),
  })
}
console.log(JSON.stringify({ dataDir, out }, null, 2))