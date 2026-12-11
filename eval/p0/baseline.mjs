#!/usr/bin/env node
// P0 baseline harness (dsh-Engram GAM refactor, task-3).
// Measures kernel-level numbers on a byte-identical copy of the real library:
//   A) self-retrieval: top-3 hit rate + rankExperiences latency (intent and intent+action queries)
//   B) exp_record-equivalent write path: readStore -> upsertExperience -> writeStore, 100 synthetic records
// Library copy is never touched; every run clones SRC into a fresh WORK dir.
// Usage: node eval/p0/baseline.mjs [--run run-1] [--src DIR] [--work DIR] [--out FILE] [--limit 200] [--synthetic 100] [--repeats 10] [--warmup 5]
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { readStore, writeStore, readManifest, rankExperiences, visibleExperiences, upsertExperience } from '../../kernel/store.js'
import { readShardRecordsOfTypes, recordShardWrite } from '../../kernel/shard-store.js'

const args = process.argv.slice(2)
function opt(name, def) {
  const i = args.indexOf('--' + name)
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def
}
const SRC = path.resolve(opt('src', '_tmp/p0/baseline/data/real-exp'))
const LABEL = opt('run', 'run-1')
const WORK = path.resolve(opt('work', '_tmp/p0/baseline/data/' + LABEL))
const OUT = path.resolve(opt('out', '_tmp/p0/baseline/baseline-' + LABEL + '.json'))
const LIMIT = Number(opt('limit', '200'))
const SYNTH = Number(opt('synthetic', '100'))
const REPEATS = Number(opt('repeats', '10'))
const WARMUP = Number(opt('warmup', '5'))
const WRITE_MODE = opt('write-mode', 'full')

const TOPICS = [
  '排查磁盘占用并核对复扫数字', '把长命令拆成可回滚的小步骤', '核对版本号与产物哈希',
  '整理交接文档并压缩体量', '给课件补设计版式与示意图', '读取配置文件时避免泄露凭据',
  '用只读命令取证再决定改动', '按 file:line 记录证据链', '把失败分支写进计划书',
  '在沙箱里先跑最小流程', '对表格数据做批量校验', '对比新旧两路输出以验收',
  '检查定时任务投递目标', '把脚本输入参数化以便复跑', '记录环境版本与路径前提',
  '用 sha256 确认文件一致', '把可复用步骤沉淀为经验', '给异常分支留恢复命令',
  '复核远端仓库引用与分支', '把采样规则写清楚再统计',
]

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex')
}
function fileDigests(dir) {
  const out = {}
  function walk(d) {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, entry.name)
      if (entry.isDirectory()) walk(p)
      else {
        const rel = path.relative(dir, p).split(path.sep).join('/')
        out[rel] = sha256(fs.readFileSync(p))
      }
    }
  }
  walk(dir)
  return out
}
function pct(sorted, p) {
  if (sorted.length === 0) return null
  const idx = Math.max(0, Math.ceil(p * sorted.length) - 1)
  return sorted[idx]
}
function stats(values) {
  if (values.length === 0) return null
  const s = [...values].sort((a, b) => a - b)
  const sum = s.reduce((a, b) => a + b, 0)
  return {
    n: s.length,
    mean_ms: Number((sum / s.length).toFixed(3)),
    p50_ms: Number(pct(s, 0.5).toFixed(3)),
    p95_ms: Number(pct(s, 0.95).toFixed(3)),
    max_ms: Number(s[s.length - 1].toFixed(3)),
  }
}
function sampleIds(records, limit) {
  const ids = records.map((r) => String(r.id)).sort()
  if (ids.length <= limit) {
    return { ids, rule: 'N=' + ids.length + ' <= limit=' + limit + ': 全取（等距抽样退化为全量）', step: null }
  }
  const step = ids.length / limit
  const picked = []
  for (let i = 0; i < limit; i++) picked.push(ids[Math.floor(i * step)])
  return { ids: picked, rule: 'N=' + ids.length + ' > limit=' + limit + ': 按 id 升序等距 floor(i*N/limit) 取 ' + limit, step }
}
function cloneDir(src, dst) {
  if (!fs.existsSync(src)) throw new Error('src not found: ' + src)
  if (fs.existsSync(dst)) throw new Error('work dir already exists: ' + dst)
  fs.cpSync(src, dst, { recursive: true, preserveTimestamps: true })
}

function main() {
  const started = new Date().toISOString()
  cloneDir(SRC, WORK)
  const before = fileDigests(WORK)

  // A. self-retrieval on the untouched copy.
  const storeA = readStore(WORK)
  const active = visibleExperiences(storeA)
  const sampling = sampleIds(active, LIMIT)
  const byId = new Map(active.map((r) => [String(r.id), r]))
  const rows = []
  // Warm-up: JIT + page cache, so the first timed sample is not the slowest.
  for (let w = 0; w < WARMUP; w++) {
    const s = readStore(WORK)
    rankExperiences(s, 'P0 baseline warmup ' + w, 8)
  }
  for (const id of sampling.ids) {
    const rec = byId.get(id)
    const intent = String(rec.intent || '').trim()
    const action = String(rec.action || '').trim()
    const variants = [['intent', intent || action]]
    const both = (intent + ' ' + action).trim()
    if (both !== (intent || action)) variants.push(['intent_action', both])
    for (const [variant, q] of variants) {
      let res = null
      const timings = []
      for (let rep = 0; rep < REPEATS; rep++) {
        const t0 = performance.now()
        const s = readStore(WORK)
        const t1 = performance.now()
        const r = rankExperiences(s, q, 8)
        const t2 = performance.now()
        if (res === null) res = r
        timings.push({ read_ms: Number((t1 - t0).toFixed(3)), rank_ms: Number((t2 - t1).toFixed(3)), total_ms: Number((t2 - t0).toFixed(3)) })
      }
      const cands = Array.isArray(res.candidates) ? res.candidates : []
      const top3 = cands.slice(0, 3)
      const top3ids = Array.from(new Set(top3.flatMap((c) => (c.evidence || []).map((e) => String(e.id)))))
      const flat = cands.flatMap((c, ci) => (c.evidence || []).map((e) => ({ id: String(e.id), cand: ci + 1 })))
      const selfIdx = flat.findIndex((x) => x.id === id)
      rows.push({
        id,
        variant,
        query: q,
        repeats: REPEATS,
        latency: timings,
        mode: res.mode,
        rank_mode: res.rankMode,
        degenerate: res.degenerate === true,
        candidate_count: cands.length,
        top3_evidence: top3ids,
        self_in_top3: top3ids.includes(id),
        self_flat_rank: selfIdx >= 0 ? selfIdx + 1 : null,
        self_cand_rank: selfIdx >= 0 ? flat[selfIdx].cand : null,
        result_bytes: Buffer.byteLength(JSON.stringify(res)),
      })
    }
  }
  function recallSummary(variant) {
    const rs = rows.filter((r) => r.variant === variant)
    const hits = rs.filter((r) => r.self_in_top3).length
    const bytes = rs.map((r) => r.result_bytes).sort((a, b) => a - b)
    return {
      variant,
      samples: rs.length,
      hit3: hits,
      hit3_rate: rs.length > 0 ? Number((hits / rs.length).toFixed(4)) : null,
      self_as_top_candidate: rs.filter((r) => r.self_cand_rank === 1).length,
      recall_latency_ms: stats(rs.flatMap((r) => r.latency.map((t) => t.total_ms))),
      read_latency_ms: stats(rs.flatMap((r) => r.latency.map((t) => t.read_ms))),
      rank_latency_ms: stats(rs.flatMap((r) => r.latency.map((t) => t.rank_ms))),
      result_bytes_median: bytes.length > 0 ? bytes[Math.floor((bytes.length - 1) / 2)] : null,
    }
  }
  const recall = {
    active_count: active.length,
    sampling,
    rows,
    summary: { intent: recallSummary('intent'), intent_action: recallSummary('intent_action') },
  }

  // B. exp_record-equivalent write path, 100 synthetic records.
  // full: kernel slow path readStore -> upsertExperience -> writeStore (tools.js:516-543 equivalent).
  // shard: kernel fast path readManifest -> readShardRecordsOfTypes -> upsertExperience(skipClusters)
  //        -> groupRowsByType -> recordShardWrite (tools.js:440-513 equivalent, host tool surface not used).
  const lat = []
  let error = null
  const writeRows = []
  let manifest = WRITE_MODE === 'shard' ? readManifest(WORK) : null
  let targetTypeId = null
  if (WRITE_MODE === 'shard') {
    const target = (storeA.types || []).find((t) => String(t && t.name) === '未分类') || (storeA.types || []).find((t) => String(t && t.id) === 'ty_other') || null
    if (manifest === null || target === null) throw new Error('shard mode needs manifest + 未分类 type')
    targetTypeId = String(target.id)
  }
  for (let i = 0; i < SYNTH; i++) {
    const t0 = performance.now()
    try {
      const input = {
        intent: 'P0 基线写入样本 ' + i + '：' + TOPICS[i % TOPICS.length] + '，用于测量合成记录写入延迟',
        action: '执行第 ' + i + ' 号基线写入步骤并记录耗时',
        outcome: 'success',
        note: 'synthetic P0 write-latency probe; not a real memory',
        taskId: 'task-baseline-p0-' + String(i + 1).padStart(3, '0'),
      }
      let up = null
      if (WRITE_MODE === 'shard') {
        input.type = '未分类'
        const loaded = readShardRecordsOfTypes(WORK, manifest, [targetTypeId]).records
        const partial = { version: manifest.version, types: (manifest.types || []).map((t) => ({ ...t })), clusters: manifest.clusters, experiences: loaded }
        up = upsertExperience(partial, input, { skipClusters: true })
        const rowsByType = {}
        for (const row of partial.experiences) {
          const tid = String((row && row.typeId) || targetTypeId)
          if (rowsByType[tid] === undefined) rowsByType[tid] = []
          rowsByType[tid].push(row)
        }
        const touched = [...new Set([targetTypeId, String((up.experience && up.experience.typeId) || targetTypeId)])]
        const rowsPayload = {}
        for (const tid of touched) rowsPayload[tid] = rowsByType[tid] || []
        manifest = recordShardWrite(WORK, manifest, { touchedTypeIds: touched, rowsByType: rowsPayload, types: partial.types })
      } else {
        const s = readStore(WORK)
        up = upsertExperience(s, input, {})
        writeStore(WORK, s)
      }
      const dt = performance.now() - t0
      lat.push(dt)
      writeRows.push({ i, id: up && up.experience ? up.experience.id : null, upsert_action: up ? up.action : null, ms: Number(dt.toFixed(3)) })
    } catch (e) {
      error = { i, message: String((e && e.message) || e) }
      break
    }
  }
  const finalStore = readStore(WORK)
  const write = {
    mode: WRITE_MODE,
    synthetic_requested: SYNTH,
    inserted_ok: lat.length,
    error,
    latency_ms: stats(lat),
    final_active_count: visibleExperiences(finalStore).length,
    final_total_experiences: finalStore.experiences.length,
    rows: writeRows,
  }

  const after = fileDigests(WORK)
  const changed = Object.keys(Object.assign({}, before, after)).filter((k) => before[k] !== after[k]).sort()
  const report = {
    meta: { label: LABEL, started_at: started, finished_at: new Date().toISOString(), node: process.version, src: SRC, work: WORK, limit: LIMIT, synthetic: SYNTH, repeats: REPEATS, warmup: WARMUP, write_mode: WRITE_MODE },
    before_files: before,
    recall,
    write,
    after_files: after,
    changed_files: changed,
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true })
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
  const brief = {
    label: LABEL,
    out: OUT,
    active_count: active.length,
    sampling: sampling.rule,
    intent: recall.summary.intent,
    intent_action: recall.summary.intent_action,
    write: { inserted_ok: write.inserted_ok, final_active_count: write.final_active_count, latency_ms: write.latency_ms, error: write.error },
    changed_files: changed,
  }
  console.log(JSON.stringify(brief, null, 2))
  if (error) process.exitCode = 1
}
main()
