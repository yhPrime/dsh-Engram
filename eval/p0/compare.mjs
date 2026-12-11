#!/usr/bin/env node
// Compare two P0 baseline JSON files for reproducibility of decision-relevant fields.
import fs from 'node:fs'

const [aPath, bPath] = process.argv.slice(2)
if (!aPath || !bPath) {
  console.error('usage: node eval/p0/compare.mjs <run-a.json> <run-b.json>')
  process.exit(2)
}
const A = JSON.parse(fs.readFileSync(aPath, 'utf8'))
const B = JSON.parse(fs.readFileSync(bPath, 'utf8'))

const diffs = []
function cmp(label, x, y) {
  const sx = JSON.stringify(x)
  const sy = JSON.stringify(y)
  if (sx !== sy) diffs.push({ field: label, a: sx, b: sy })
}
cmp('active_count', A.recall.active_count, B.recall.active_count)
cmp('sampling_ids', A.recall.sampling.ids, B.recall.sampling.ids)
cmp('before_files', A.before_files, B.before_files)
cmp('recall_row_keys', A.recall.rows.map((r) => ({ id: r.id, variant: r.variant, self_in_top3: r.self_in_top3, self_flat_rank: r.self_flat_rank, self_cand_rank: r.self_cand_rank, mode: r.mode, rank_mode: r.rank_mode, degenerate: r.degenerate, candidate_count: r.candidate_count, top3_evidence: r.top3_evidence })), B.recall.rows.map((r) => ({ id: r.id, variant: r.variant, self_in_top3: r.self_in_top3, self_flat_rank: r.self_flat_rank, self_cand_rank: r.self_cand_rank, mode: r.mode, rank_mode: r.rank_mode, degenerate: r.degenerate, candidate_count: r.candidate_count, top3_evidence: r.top3_evidence })))
cmp('recall_summary_counts', { i: A.recall.summary.intent.hit3, ia: A.recall.summary.intent_action.hit3 }, { i: B.recall.summary.intent.hit3, ia: B.recall.summary.intent_action.hit3 })
cmp('write_inserted_ok', A.write.inserted_ok, B.write.inserted_ok)
cmp('write_final_counts', { active: A.write.final_active_count, total: A.write.final_total_experiences }, { active: B.write.final_active_count, total: B.write.final_total_experiences })
cmp('write_error', A.write.error, B.write.error)

const out = {
  a: aPath,
  b: bPath,
  deterministic_equal: diffs.length === 0,
  diffs,
  latency: {
    recall_p95_ms: { a: A.recall.summary.intent.recall_latency_ms && A.recall.summary.intent.recall_latency_ms.p95_ms, b: B.recall.summary.intent.recall_latency_ms && B.recall.summary.intent.recall_latency_ms.p95_ms },
    write_p95_ms: { a: A.write.latency_ms && A.write.latency_ms.p95_ms, b: B.write.latency_ms && B.write.latency_ms.p95_ms },
  },
}
console.log(JSON.stringify(out, null, 2))
if (!out.deterministic_equal) process.exitCode = 1
