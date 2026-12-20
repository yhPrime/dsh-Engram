/**
 * P3 巩固与读取并发（计划书 §5）：
 * 假 LLM 等待窗口内连续 engram_recall，读不抛错；巩固完成后图召回命中。
 * Run: node kernel/tests/consolidate-read-concurrency.test.mjs
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildTools } from '../tools.js'
import { openIngest } from '../consolidate/ingest.js'
import { openConsolidator } from '../consolidate/consolidator.js'
import { openGraphStore } from '../graph/graph-store.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function percentile95(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]
}

function recallFor(dataDir) {
  const built = buildTools((definition) => definition, {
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
  return built.find((tool) => tool.name === 'engram_recall')
}

test('巩固进行中 engram_recall 读取不阻塞，完成后命中图记忆', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'engram-consolidate-read-'))
  const root = path.join(dataDir, 'gam')
  let ingest = null
  let graph = null
  try {
    ingest = openIngest({ root, maxTokens: 10000, threshold: 0.99 })
    graph = openGraphStore({
      root,
      resolveRef: (ref) => (ref && ref.kind === 'page' ? ingest.pageStore.has(ref.id) : true),
    })
    const llm = async () => {
      // 这是给并发读取留的观测窗口，不是产品延迟阈值。原 120ms 在较快的 C 盘
      // 足够获得多条样本；exFAT 上单次同步 legacy recall 实测可需 40–70ms，
      // 120ms 只能采到 2–3 条，无法达到本用例要求的最小样本数。延长假 LLM 的
      // 等待时间仍保持读取是非阻塞的（若被写/锁阻塞只会得到 0 或 1 条）。
      await sleep(500)
      return JSON.stringify({
        theme: {
          title: '记忆与身份',
          summary: '用户要求系统保留原话与身份，即使 AGI 到来也要认出本人。',
          entities: ['记忆', '身份', '原话'],
        },
        atomics: [
          { statement: '用户要求保留原话与时间线。', kind: 'fact', confidence: 0.9 },
          { statement: '用户希望系统在 AGI 到来后仍能认出本人。', kind: 'fact', confidence: 0.9 },
        ],
        relations: [{ from: 0, to: 1, role: 'supports', confidence: 0.8 }],
      })
    }
    const consolidator = openConsolidator({ root, ingest, graph, llm })
    await ingest.push({
      text: '不只是经验，是记忆。用户希望保留原话、身份与时间线，即使 AGI 到来也要认出本人。',
      turn: 1,
    })
    const job = await ingest.flush('manual')
    assert.ok(job && job.key, 'expected one sealed job')
    const recall = recallFor(dataDir)

    let settled = false
    const pending = consolidator.consolidateJob(job).then(
      (value) => { settled = true; return value },
      (error) => { settled = true; throw error },
    )
    const reads = []
    for (let index = 0; index < 40 && !settled; index += 1) {
      const started = performance.now()
      const result = recall.execute({ intent: '记忆 身份 原话', limit: 3 }, {})
      reads.push({ ms: performance.now() - started, mode: result && result.mode })
      await sleep(1)
    }
    const result = await pending
    const p95 = percentile95(reads.map((row) => row.ms))
    assert.equal(result.ok, true)
    assert.equal(result.source, 'llm')
    assert.equal(result.completed, true)
    assert.ok(reads.length >= 5, 'expected reads while consolidation pending, got ' + reads.length + '; samples=' + JSON.stringify(reads.map((row) => Math.round(row.ms * 100) / 100)))
    assert.ok(p95 < 500, 'read p95 too slow: ' + p95.toFixed(2) + 'ms')
    assert.equal(graph.verify().ok, true)
    const final = recall.execute({ intent: '记忆 身份 原话', limit: 3 }, {})
    assert.equal(final.mode, 'graph-memory', JSON.stringify(final).slice(0, 500))
    assert.ok(final.memories.length >= 1, JSON.stringify(final).slice(0, 500))
    assert.ok(
      final.memories.some((item) => String(item.summary || '').includes('记忆') || String(item.excerpt || '').includes('记忆')),
      JSON.stringify(final).slice(0, 800),
    )
    console.log('pending reads=' + reads.length + ' p95=' + p95.toFixed(2) + 'ms final=' + final.mode)
  } finally {
    try { if (graph) graph.close() } catch { /* 已关闭 */ }
    try { if (ingest) ingest.close() } catch { /* 已关闭 */ }
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})
