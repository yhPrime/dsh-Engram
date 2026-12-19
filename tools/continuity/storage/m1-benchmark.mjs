#!/usr/bin/env node
/**
 * M1 persistence performance baseline (independent benchmark tool).
 *
 * Safety: operates ONLY on a freshly created synthetic database under os.tmpdir().
 * It never opens a real .exp directory or user profile, never modifies persistence
 * implementation/test files, and removes its temporary directory on exit.
 *
 * Usage:
 *   node tools/continuity/storage/m1-benchmark.mjs --scale 1 --out docs/过程/evidence/m1-bench-1x.json
 *   node tools/continuity/storage/m1-benchmark.mjs --scale 10 --out ...
 *   node tools/continuity/storage/m1-benchmark.mjs --scale 100 --out ...
 *
 * Writes: sealed by the real worker-thread write actor (synchronous=FULL); logical
 * bytes = UTF-8 length of canonical JSON of the write input payload. Record bytes
 * = UTF-8 length of the appended gam_log.record_json for the measured writes.
 * WAL bytes = file size delta of engram.sqlite3-wal across the measured phase.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { canonicalJson } from '../../../kernel/event/event-log.js'
import {
  openWriterConnection, withImmediateTransaction, migrateDatabase, applyGamPutNode, applyGamLinkPointer,
  writeStoreStateAtomic, primaryDbPath, openReadIndex, openWriteActor, probeRuntimeCapabilities, readSchemaVersion,
} from '../../../kernel/persistence/index.js'
import { normalizeNodeInput, normalizePointerInput } from '../../../kernel/persistence/gam-repository.js'
import { verifyBackup } from '../../../kernel/persistence/backup.js'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const TOOL_VERSION = 1
const BASE_EPOCH_MS = 1790000000000
const M0_PRNG_SEED = 0x9e3779b9
const BASE = Object.freeze({ versions: 3176, currentNodes: 3171, edges: 9578, experiences: 466, skills: 32, pages: 2480 });
const ROLE_DIST = Object.freeze([['source', 58], ['theme', 32], ['causal', 6.5], ['supports', 2], ['cross', 0.8], ['mention', 0.4], ['contradicts', 0.3]]);
const ATOMIC_KINDS = Object.freeze([['fact', 50], ['preference', 15], ['decision', 15], ['method', 10], ['constraint', 5], ['observation', 5]]);
const THEME_KINDS = Object.freeze([['theme', 80], ['project', 12], ['domain', 8]]);
const TYPE_NAMES = Object.freeze(['写断言', '跑测试', '修缺陷', '读文档', '写计划', '做评审', '迁移数据', '调性能', '改配置', '建索引', '查日志', '做备份', '写报告', '做实验', '整接口', '清现场']);
const FAMILY_NAMES = Object.freeze(['验证', '实现', '分析', '交付', '治理', '探索', '修复', '测试', '文档', '数据', '运维', '评审']);
const VOCAB = Object.freeze(['记忆', '索引', '约束', '回归', '证据', '主题', '原子', '指针', '快照', '校准', '预算', '查询', '事务', '日志', '恢复', '迁移', '摘要', '验证', '计划', '评审', '偏好', '经验', '规则', '任务', '步骤', '结果', '边界', '稳定', '重复', '增量', '校验', '隔离', '清理', '路径', '时间', '顺序', '窗口', '等待', '队列', '同步', '持久', '轮转', '检查', '恢复力', '可复跑', '低噪声', '基准', '性能', '读写', '放大']);

const DEFAULTS = Object.freeze({
  warmupReads: 60, readSamples: 240, writeRounds: 100, burstWrites: 80, warmupWrites: 5,
  queueLimit: 256, seedBatch: 1000, keepTemp: false, fullVerify: null,
  seedMode: 'fast', seedCheckpointBatches: 4, skipAux: false,
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
}
function hashInt(text) { let h = 2166136261 >>> 0; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function rngFor(label) { return mulberry32((M0_PRNG_SEED ^ hashInt(label)) >>> 0); }
function sha256Hex(text) { return crypto.createHash('sha256').update(text).digest('hex'); }
function hashResult(value) { return sha256Hex(canonicalJson(value)); }
function byteLength(text) { return Buffer.byteLength(text, 'utf8'); }
function round(n, digits = 4) { return Number.isFinite(n) ? Number(Number(n).toFixed(digits)) : null; }
function quantile(sorted, q) { if (sorted.length === 0) return null; const pos = (sorted.length - 1) * q; const lo = Math.floor(pos); const hi = Math.ceil(pos); if (lo === hi) return sorted[lo]; return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo); }
function summarize(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const s = values.slice().sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return { n: s.length, p50: round(quantile(s, 0.50)), p95: round(quantile(s, 0.95)), p99: round(quantile(s, 0.99)), min: round(s[0]), max: round(s[s.length - 1]), mean: round(sum / s.length) };
}
function pickWeighted(rng, dist) { const r = rng(); let acc = 0; for (const [value, weight] of dist) { acc += weight; if (r * 100 < acc) return value; } return dist[dist.length - 1][0]; }
function pick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }
function pad(i, width = 8) { return String(i).padStart(width, '0'); }
function iso(ms) { return new Date(ms).toISOString(); }

function makeText(rng, sentencesMin, sentencesMax) {
  const count = sentencesMin + Math.floor(rng() * (sentencesMax - sentencesMin + 1));
  const parts = [];
  for (let s = 0; s < count; s++) {
    const words = 7 + Math.floor(rng() * 9);
    const tokens = [];
    for (let w = 0; w < words; w++) tokens.push(pick(rng, VOCAB));
    parts.push(tokens.join(' ') + '。');
  }
  return parts.join('');
}

/** Granularity mix is identical at every scale: floor-scaled theme share (~8.01%). */
function themeCountFor(currentNodes) { return Math.round(currentNodes * 0.08); }
function granularityForIndex(i, currentNodes, themeCount) {
  return Math.floor(((i + 1) * themeCount) / currentNodes) > Math.floor((i * themeCount) / currentNodes) ? 'theme' : 'atomic';
}

/** Deterministic synthetic node generator shared by fixture and measured write rounds. */
function makeNodeInput({ index, rng, idempotencyKey, forcedGranularity = null }) {
  const granularity = forcedGranularity || (rng() < 0.08 ? 'theme' : 'atomic');
  const pinned = false;
  let title = null; let statement = null; let cSum = null; const attributes = { benchmark: 'm1', ordinal: index, domain: pick(rng, VOCAB), weight: Number((0.1 + rng() * 0.9).toFixed(3)), tags: [pick(rng, VOCAB), pick(rng, VOCAB)] };
  let kind;
  if (granularity === 'theme') {
    kind = pickWeighted(rng, THEME_KINDS);
    title = pick(rng, VOCAB) + ' / ' + pick(rng, VOCAB) + ' 主题#' + index;
    if (title.length > 400) title = title.slice(0, 400);
    cSum = makeText(rng, 1, 2).slice(0, 380);
    attributes.themeKey = 'theme:' + idempotencyKey;
  } else {
    kind = pickWeighted(rng, ATOMIC_KINDS);
    statement = makeText(rng, 2, 4).slice(0, 1500);
    if (index % 5 === 0) title = pick(rng, VOCAB) + ' / ' + pick(rng, VOCAB) + ' 要点#' + index;
  }
  return {
    idempotencyKey,
    granularity, kind, title, statement, cSum, attributes, pinned,
    validFrom: null, validTo: null,
  };
}

function makeSecondVersionInput(original, nodeId) {
  const revised = { ...original, idempotencyKey: original.idempotencyKey + ':v2', nodeId, attributes: { ...original.attributes, revised: true } };
  if (original.title !== null) revised.title = (original.title + '〔复核〕').slice(0, 400);
  if (original.statement !== null) revised.statement = (original.statement + ' 复核：' + pick(rngFor(original.idempotencyKey), VOCAB) + '。').slice(0, 4000);
  if (original.cSum !== null) revised.cSum = (original.cSum + '〔复核〕').slice(0, 800);
  return revised;
}

function fileSizes(dataDir) {
  const dbPath = primaryDbPath(dataDir);
  const statSize = (p) => { try { return fs.statSync(p).size; } catch (e) { if (e && e.code === 'ENOENT') return 0; throw e; } };
  return { dbBytes: statSize(dbPath), walBytes: statSize(dbPath + '-wal'), shmBytes: statSize(dbPath + '-shm'), files: fs.readdirSync(dataDir).filter((n) => n.startsWith('engram.')).sort() };
}

function parseArgs(argv) {
  const out = { ...DEFAULTS };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]; const next = () => { const v = argv[++i]; if (v === undefined) throw new Error('missing value for ' + arg); return v; };
    if (arg === '--scale') out.scale = Number(next());
    else if (arg === '--out') out.out = next();
    else if (arg === '--label') out.label = next();
    else if (arg === '--warmup-reads') out.warmupReads = Number(next());
    else if (arg === '--samples') out.readSamples = Number(next());
    else if (arg === '--writes') out.writeRounds = Number(next());
    else if (arg === '--burst') out.burstWrites = Number(next());
    else if (arg === '--seed-batch') out.seedBatch = Number(next());
    else if (arg === '--seed-mode') out.seedMode = next();
    else if (arg === '--seed-checkpoint-batches') out.seedCheckpointBatches = Number(next());
    else if (arg === '--skip-aux') out.skipAux = true;
    else if (arg === '--queue-limit') out.queueLimit = Number(next());
    else if (arg === '--full-verify') out.fullVerify = true;
    else if (arg === '--no-full-verify') out.fullVerify = false;
    else if (arg === '--keep-temp') out.keepTemp = true;
    else if (arg === '--verify-manifest') out.verifyManifest = next();
    else if (arg === '--probe') out.probe = next();
    else if (arg === '--probe-queue-limit') out.probeQueueLimit = Number(next());
    else if (arg === '--probe-attempts') out.probeAttempts = Number(next());
    else if (arg === '--probe-samples') out.probeSamples = Number(next());
    else if (arg === '--probe-warmup') out.probeWarmup = Number(next());
    else if (arg === '--probe-warmup-writes') out.probeWarmupWrites = Number(next());
    else if (arg === '--probe-backups') out.probeBackups = Number(next());
    else if (arg === '--probe-checkpoints') out.probeCheckpoints = Number(next());
    else throw new Error('unknown argument: ' + arg);
  }
  return out;
}

function seedSimpleTables(db, counts, materializeL0Dir = null) {
  const baseIso = iso(BASE_EPOCH_MS);
  const expInsert = db.prepare('INSERT INTO experience_index(id, type_id, type_name, family, kind, task_id, step_index, step_total, failed_step, intent, action, outcome, quality_g, expected_g, prediction_error, hits, retrievals, state_json, labels_json, context_json, artifacts_json, deleted_at, superseded_by, volatility, last_seen_at, source_file, source_line, source_row_hash, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const outcomes = ['accepted', 'success', 'partial', 'unknown', 'failed', 'corrected', 'aborted'];
  const batchSize = 1000;
  for (let start = 0; start < counts.experiences; start += batchSize) {
    const end = Math.min(counts.experiences, start + batchSize);
    withImmediateTransaction(db, () => {
      for (let i = start; i < end; i++) {
        const t = i % 16; const f = i % 12; const dead = i % 31 === 0; const sup = (!dead && i % 53 === 1) ? 'exp_' + pad((i + 7) % counts.experiences) : null;
        const g = Number((((i * 37) % 201) / 100 - 1).toFixed(3));
        expInsert.run('exp_' + pad(i), 'type_' + String(t).padStart(2, '0'), TYPE_NAMES[t], 'family_' + String(f).padStart(2, '0'), i % 4 === 0 ? 'task' : 'step', 'task_' + pad(Math.floor(i / 3), 7), i % 9, 9, i % 4 === 0 ? (i % 7 === 0 ? 3 : null) : null, makeText(rngFor('exp-intent:' + i), 1, 1).slice(0, 160), '做法 ' + pick(rngFor('exp-action:' + i), VOCAB) + ' ' + (i % 97), outcomes[i % outcomes.length], g, Number(((i * 53) % 181 / 100 - 0.5).toFixed(3)), Number((((i * 13) % 51) / 50).toFixed(3)), i % 11, i % 3, canonicalJson({ state: i % 5 }), canonicalJson([pick(rngFor('exp-label:' + i), ['验证', '实现', '分析', '交付'])]), canonicalJson({ idx: i }), canonicalJson([]), dead ? iso(BASE_EPOCH_MS + i * 1000) : null, sup, i % 3 === 0 ? 'stable' : (i % 3 === 1 ? 'semi' : 'perishable'), new Date(BASE_EPOCH_MS - i * 60000).toISOString(), '.exp/experiences/synthetic-' + pad(f, 2) + '.md', 10 + (i % 200), sha256Hex('exp-row:' + i), baseIso);
      }
    });
  }
  const skillInsert = db.prepare('INSERT INTO skill_index(skill_dir, skill_id, name, type_name, description, manifest_path, manifest_hash, skill_md_path, skill_md_hash, confidence_json, graph_json, pending_commit, source_dir, indexed_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (let start = 0; start < counts.skills; start += batchSize) {
    const end = Math.min(counts.skills, start + batchSize);
    withImmediateTransaction(db, () => { for (let i = start; i < end; i++) {
      const t = i % 16; const dir = 'skill_' + pad(i, 5);
      skillInsert.run(dir, 'skill-id-' + pad(i, 5), '技能 ' + TYPE_NAMES[t] + ' #' + i, TYPE_NAMES[t], '合成技能说明 ' + pick(rngFor('skill:' + i), VOCAB) + ' / ' + pick(rngFor('skill2:' + i), VOCAB), 'skills/' + dir + '/skill.json', sha256Hex('skill-manifest:' + i), 'skills/' + dir + '/SKILL.md', sha256Hex('skill-md:' + i), canonicalJson({ confidence: Number((0.4 + (i % 6) * 0.1).toFixed(2)), uses: i % 20 }), canonicalJson({ nodes: 3 + (i % 5), edges: i % 7 }), i % 11 === 0 ? 1 : 0, 'skills/' + dir, baseIso);
    } });
  }
  const pageInsert = db.prepare('INSERT INTO l0_objects(id, kind, hash_algo, content_hash, storage_tier, rel_path, offset, length, encoding, object_hash, raw_bytes, stored_bytes, mime_type, source_ref_json, status, created_at, verified_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  for (let start = 0; start < counts.pages; start += batchSize) {
    const end = Math.min(counts.pages, start + batchSize);
    withImmediateTransaction(db, () => { for (let i = start; i < end; i++) {
      const text = 'SYNTHETIC_PAGE ' + pad(i) + ' ' + makeText(rngFor('page:' + i), 1, 1).slice(0, 300);
      const bytes = Buffer.from(text, 'utf8'); const hash = sha256Hex(bytes);
      const relPath = 'l0/pages/' + hash.slice(0, 2) + '/' + hash + '.txt';
      pageInsert.run('page_' + hash, 'page', 'sha256', hash, 'hot', relPath, null, null, 'identity', hash, bytes.length, bytes.length, 'text/plain; charset=utf-8', canonicalJson({ benchmark: true, ordinal: i }), 'present', baseIso, baseIso);
      if (materializeL0Dir) {
        const payloadPath = path.join(materializeL0Dir, ...relPath.split('/'));
        fs.mkdirSync(path.dirname(payloadPath), { recursive: true });
        fs.writeFileSync(payloadPath, bytes);
      }
    } });
  }
  return { pages: counts.pages, materialized: materializeL0Dir !== null };
}

function seedGraph(db, counts, batchSize, progress) {
  let clockMs = BASE_EPOCH_MS;
  const now = () => clockMs++;
  const themeCount = themeCountFor(counts.currentNodes);
  const extraVersions = counts.versions - counts.currentNodes;
  const nodeRng = mulberry32(M0_PRNG_SEED);
  const nodeIds = new Array(counts.currentNodes);
  const themeIds = [];
  const savedOriginals = new Array(extraVersions);
  let created = 0;
  for (let start = 0; start < counts.currentNodes; start += batchSize) {
    const end = Math.min(counts.currentNodes, start + batchSize);
    withImmediateTransaction(db, () => {
      for (let i = start; i < end; i++) {
        const gran = granularityForIndex(i, counts.currentNodes, themeCount);
        const input = makeNodeInput({ index: i, rng: nodeRng, idempotencyKey: 'bench:n:' + i, forcedGranularity: gran });
        input.pinned = i % 37 === 0;
        if (i < extraVersions) savedOriginals[i] = input;
        const res = applyGamPutNode(db, input, { now });
        if (!res.created || res.version !== 1 || res.idempotent) throw new Error('seed node creation invariant failed at ' + i);
        nodeIds[i] = res.nodeId; if (gran === 'theme') themeIds.push(res.nodeId); created++;
      }
    });
    if (progress && (end === counts.currentNodes || end % 100000 === 0)) progress('nodes v1', end, counts.currentNodes);
  }
  let extraDone = 0;
  for (let start = 0; start < extraVersions; start += batchSize) {
    const end = Math.min(extraVersions, start + batchSize);
    withImmediateTransaction(db, () => {
      for (let i = start; i < end; i++) {
        const input = makeSecondVersionInput(savedOriginals[i], nodeIds[i]);
        const res = applyGamPutNode(db, input, { now });
        if (res.created || res.version !== 2 || res.idempotent) throw new Error('seed v2 invariant failed at ' + i);
        extraDone++;
      }
    });
  }
  if (progress) progress('nodes v2', extraVersions, extraVersions);
  const atomicIds = nodeIds.slice(); // used with themeCount offset
  const atomicCount = counts.currentNodes - themeCount;
  let edgeCreated = 0; let duplicateRetries = 0;
  const edgeRng = mulberry32(0x85ebca6b);
  let edgeBatch = 0;
  const commitEdgeBatch = () => { if (edgeBatch > 0) edgeBatch = 0; };
  let inTx = false;
  withImmediateTransaction(db, () => { inTx = true; }); // placeholder to keep shape simple (immediately commits nothing)
  while (edgeCreated < counts.edges) {
    const chunkStart = edgeCreated;
    withImmediateTransaction(db, () => {
      let madeInChunk = 0;
      while (madeInChunk < batchSize && edgeCreated < counts.edges) {
        const fromR = edgeRng();
        let from;
        if (fromR < 0.92) from = nodeIds[themeCount + Math.floor(edgeRng() * atomicCount) % atomicCount];
        else from = themeIds[Math.floor(edgeRng() * themeIds.length) % themeIds.length];
        const role = pickWeighted(edgeRng, ROLE_DIST);
        let toKind;
        if (role === 'source') toKind = edgeRng() < 0.8 ? 'event' : 'page';
        else if (role === 'mention') { const r = edgeRng(); toKind = r < 0.6 ? 'node' : r < 0.9 ? 'page' : 'event'; }
        else if (role === 'theme') toKind = 'theme';
        else toKind = 'node';
        let toId;
        if (toKind === 'node') toId = nodeIds[themeCount + Math.floor(edgeRng() * atomicCount) % atomicCount];
        else if (toKind === 'theme') toId = themeIds[Math.floor(edgeRng() * themeIds.length) % themeIds.length];
        else if (toKind === 'event') toId = 'evt_' + pad(Math.floor(edgeRng() * 4096 * counts.scale), 10);
        else toId = 'page_' + pad(Math.floor(edgeRng() * counts.pages), 10);
        const confidence = edgeCreated % 7 === 0 ? null : Number((0.55 + edgeRng() * 0.45).toFixed(3));
        const evidence = edgeCreated % 5 === 0 ? [] : ['ev:' + (edgeCreated % 97), 'k:' + pad(edgeCreated % 13, 2)];
        let resolvedDesired = null;
        if (toKind === 'event' || toKind === 'page') { const r = edgeRng(); resolvedDesired = r < 0.65 ? true : r < 0.90 ? false : null; }
        const input = { from, to: { kind: toKind, id: toId }, role, confidence, evidence };
        const ctx = resolvedDesired === null ? { now } : { now, resolveRef: () => resolvedDesired };
        const res = applyGamLinkPointer(db, input, ctx);
        if (res.created) { edgeCreated++; madeInChunk++; } else duplicateRetries++;
      }
    });
    if (progress && (edgeCreated === counts.edges || edgeCreated - chunkStart >= 1 && edgeCreated % 100000 < batchSize)) progress('edges', edgeCreated, counts.edges);
  }
  return { nodeIds, themeIds, themeCount, atomicCount, extraVersions, duplicateRetries };
}


/**
 * Fast synthetic-fixture seeder. It writes the same rows, canonical JSON, hash chains and
 * clocks as applyGamPutNode/applyGamLinkPointer (gam-repository.js) with prepared statements,
 * a few in-memory running states and periodic WAL truncation. The production write actor is
 * never patched and no product file is changed. Fidelity is validated at 1x with gam.verify()
 * and by count checks; --seed-mode apply keeps the pure production-apply seeding path.
 */
function seedGraphFast(db, counts, batchSize, progress, checkpointEveryBatches = 4, walCheckpointActive = true) {
  const ZERO_HASH = '0'.repeat(64);
  let clockMs = BASE_EPOCH_MS;
  const now = () => clockMs++;
  const themeCount = themeCountFor(counts.currentNodes);
  const atomicCount = counts.currentNodes - themeCount;
  const extraVersions = counts.versions - counts.currentNodes;
  const nodeRng = mulberry32(M0_PRNG_SEED);
  const nodeIds = new Array(counts.currentNodes);
  const themeIds = [];
  const savedOriginals = new Array(extraVersions);
  const nodeState = new Map();
  const edgeIds = new Set();
  const stmt = {
    insLog: db.prepare('INSERT INTO gam_log(stream, seq, ts, op, entity_id, entity_version, record_json, prev_hash, record_hash, imported_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    insVersion: db.prepare('INSERT INTO gam_node_versions(node_id, version, log_seq, ts, op, idempotency_key, actor, source_event_ids_json, granularity, kind, title, statement, c_sum_json, attributes_json, pinned, valid_from, valid_to, node_json, node_hash, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    insNode: db.prepare('INSERT INTO gam_nodes(node_id, version, granularity, kind, title, statement, c_sum_json, attributes_json, pinned, theme_key, valid_from, valid_to, actor, idempotency_key, source_event_ids_json, ts, node_hash, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(node_id) DO UPDATE SET version=excluded.version, granularity=excluded.granularity, kind=excluded.kind, title=excluded.title, statement=excluded.statement, c_sum_json=excluded.c_sum_json, attributes_json=excluded.attributes_json, pinned=excluded.pinned, theme_key=excluded.theme_key, valid_from=excluded.valid_from, valid_to=excluded.valid_to, actor=excluded.actor, idempotency_key=excluded.idempotency_key, source_event_ids_json=excluded.source_event_ids_json, ts=excluded.ts, node_hash=excluded.node_hash, record_hash=excluded.record_hash'),
    delTopic: db.prepare('DELETE FROM topics WHERE node_id=?'),
    insTopic: db.prepare('INSERT INTO topics(topic_key, node_id, title, node_kind, summary, status, updated_at, source_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    insProtection: db.prepare("INSERT INTO protections(target_kind, target_id, revision, active, pinned_by, pin_reason, pin_source, pinned_at, created_at) VALUES ('gam_node', ?, 1, 1, 'system', 'gam_node.pinned', 'gam.putNode', ?, ?)"),
    insEdge: db.prepare('INSERT INTO gam_edges(edge_id, from_node_id, to_kind, to_id, role, confidence, evidence_json, resolved, actor, ts, log_seq, record_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    insFeed: db.prepare('INSERT INTO change_feed(seq, tx_id, entity_kind, entity_id, revision, op, actor_kind, actor_id, occurred_at, payload_hash, prev_hash, entry_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    insAudit: db.prepare('INSERT INTO audit_log(id, ts, change_seq, actor_kind, actor_id, action, target_kind, target_id, reason, request_id, tx_id, before_hash, after_hash, detail_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    upsertClock: db.prepare("INSERT INTO store_clock(name, value, updated_at) VALUES ('change_feed_seq', ?, ?) ON CONFLICT(name) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at"),
    checkpoint: db.prepare('PRAGMA wal_checkpoint(TRUNCATE)'),
  };
  let changeSeq = 0; let feedPrev = ZERO_HASH;
  let nodeTailHash = ZERO_HASH; let nodeSeq = 0;
  let edgeTailHash = ZERO_HASH; let edgeSeq = 0;
  let lastTs = iso(BASE_EPOCH_MS);
  let batchesSinceCheckpoint = 0; let checkpointsDuringSeed = 0;
  const afterBatch = () => {
    batchesSinceCheckpoint++;
    if (walCheckpointActive && checkpointEveryBatches > 0 && batchesSinceCheckpoint >= checkpointEveryBatches) { stmt.checkpoint.all(); checkpointsDuringSeed++; batchesSinceCheckpoint = 0; }
  };
  const appendFeedAndAuditFast = (info) => {
    const seq = ++changeSeq; const txId = 'tx_' + crypto.randomUUID();
    const row = { seq, tx_id: txId, entity_kind: info.entityKind, entity_id: info.entityId, revision: info.revision === undefined ? null : info.revision, op: info.op, actor_kind: 'system', actor_id: null, occurred_at: info.ts, payload_hash: info.payloadHash, prev_hash: feedPrev };
    row.entry_hash = sha256Hex(canonicalJson(row)); feedPrev = row.entry_hash;
    stmt.insFeed.run(row.seq, row.tx_id, row.entity_kind, row.entity_id, row.revision, row.op, row.actor_kind, row.actor_id, row.occurred_at, row.payload_hash, row.prev_hash, row.entry_hash);
    const detail = { entity_id: info.entityId, revision: row.revision, op: info.op, ...info.detail };
    stmt.insAudit.run('aud_' + crypto.randomUUID(), info.ts, seq, 'system', null, info.auditAction, info.targetKind, info.entityId, null, null, txId, info.beforeHash === undefined ? null : info.beforeHash, info.afterHash === undefined ? null : info.afterHash, canonicalJson(detail));
  };
  const putNodeFast = (input) => {
    const node = normalizeNodeInput(input);
    const idempotencyKey = input.idempotencyKey === undefined || input.idempotencyKey === null ? null : String(input.idempotencyKey);
    const explicitId = input.nodeId ? String(input.nodeId) : '';
    let nodeId = explicitId;
    if (nodeId === '') { const identity = idempotencyKey || node.title || node.statement; nodeId = 'node_' + sha256Hex(canonicalJson({ granularity: node.granularity, kind: node.kind, identity })).slice(0, 32); }
    const existing = nodeState.get(nodeId) || null;
    const version = existing ? existing.version + 1 : 1;
    const ts = iso(now()); lastTs = ts;
    const effectiveActor = input.actor !== undefined && input.actor !== null ? String(input.actor) : 'system';
    const sourceEventIds = Array.isArray(input.sourceEventIds) ? input.sourceEventIds.map((id) => String(id)) : [];
    const seq = ++nodeSeq; const prevHash = nodeTailHash;
    const record = { v: 1, seq, ts, op: 'put', nodeId, version, idempotencyKey, actor: effectiveActor, sourceEventIds, node };
    const hash = sha256Hex(canonicalJson({ ...record, prev: prevHash }));
    const stored = { ...record, prev: prevHash, hash };
    nodeTailHash = hash;
    stmt.insLog.run('nodes', seq, ts, 'put', nodeId, version, canonicalJson(stored), prevHash, hash, null);
    const nodeJson = canonicalJson(node); const nodeHash = sha256Hex(nodeJson);
    const cSumJson = node.cSum === null ? null : canonicalJson(node.cSum);
    const attributesJson = canonicalJson(node.attributes);
    const sourceIdsJson = canonicalJson(sourceEventIds);
    stmt.insVersion.run(nodeId, version, seq, ts, 'put', idempotencyKey, effectiveActor, sourceIdsJson, node.granularity, node.kind, node.title, node.statement, cSumJson, attributesJson, node.pinned ? 1 : 0, node.validFrom, node.validTo, nodeJson, nodeHash, hash);
    let themeKey = null;
    if (node.granularity === 'theme') {
      const raw = Object.prototype.hasOwnProperty.call(node.attributes, 'themeKey') ? node.attributes.themeKey : null;
      const chosen = raw !== null && raw !== undefined ? raw : (idempotencyKey !== null ? idempotencyKey : nodeId);
      themeKey = chosen === null || chosen === undefined ? null : String(chosen);
    }
    stmt.insNode.run(nodeId, version, node.granularity, node.kind, node.title, node.statement, cSumJson, attributesJson, node.pinned ? 1 : 0, themeKey, node.validFrom, node.validTo, effectiveActor, idempotencyKey, sourceIdsJson, ts, nodeHash, hash);
    if (node.granularity === 'theme') {
      const summary = node.cSum !== null ? node.cSum : node.statement !== null ? node.statement : null;
      const sourceHash = sha256Hex(canonicalJson({ title: node.title, nodeKind: node.kind, summary }));
      stmt.delTopic.run(nodeId);
      stmt.insTopic.run(themeKey, nodeId, node.title, node.kind, summary, 'active', ts, sourceHash);
    }
    // During seed all pinned nodes stay pinned across versions; production inserts one active protection revision at v1.
    if (node.pinned && version === 1) stmt.insProtection.run(nodeId, ts, ts);
    appendFeedAndAuditFast({ entityKind: 'gam_node', entityId: nodeId, revision: version, op: 'put', ts, payloadHash: nodeHash, auditAction: 'gam.putNode', targetKind: 'gam_node', beforeHash: existing ? existing.recordHash : null, afterHash: hash, detail: { nodeId, version, granularity: node.granularity, pinned: node.pinned } });
    nodeState.set(nodeId, { version, recordHash: hash });
    return { nodeId, version, created: version === 1, idempotent: false, hash };
  };
  const linkPointerFast = (input, resolvedDesired) => {
    const normalized = normalizePointerInput(input);
    let resolved;
    if (normalized.to.kind === 'node' || normalized.to.kind === 'theme') resolved = nodeState.has(normalized.to.id);
    else resolved = resolvedDesired === null ? null : Boolean(resolvedDesired);
    const identity = canonicalJson({ from: normalized.from, to: normalized.to, role: normalized.role });
    const edgeId = 'edge_' + sha256Hex(identity).slice(0, 32);
    if (edgeIds.has(edgeId)) return { edgeId, created: false, idempotent: true, resolved };
    const ts = iso(now()); lastTs = ts;
    const seq = ++edgeSeq; const prevHash = edgeTailHash; const effectiveActor = 'system';
    const record = { v: 1, seq, ts, op: 'link', edgeId, ...normalized, resolved, actor: effectiveActor };
    const hash = sha256Hex(canonicalJson({ ...record, prev: prevHash }));
    const stored = { ...record, prev: prevHash, hash };
    edgeTailHash = hash;
    stmt.insLog.run('pointers', seq, ts, 'link', edgeId, null, canonicalJson(stored), prevHash, hash, null);
    stmt.insEdge.run(edgeId, normalized.from, normalized.to.kind, normalized.to.id, normalized.role, normalized.confidence, canonicalJson(normalized.evidence), resolved === null ? null : resolved ? 1 : 0, effectiveActor, ts, seq, hash);
    const payload = { edgeId, from: normalized.from, to: normalized.to, role: normalized.role, confidence: normalized.confidence, evidence: normalized.evidence, resolved };
    const payloadHash = sha256Hex(canonicalJson(payload));
    appendFeedAndAuditFast({ entityKind: 'gam_edge', entityId: edgeId, revision: null, op: 'link', ts, payloadHash, auditAction: 'gam.linkPointer', targetKind: 'gam_edge', beforeHash: null, afterHash: hash, detail: { edgeId, from: normalized.from, to: normalized.to, role: normalized.role, resolved } });
    edgeIds.add(edgeId);
    return { edgeId, created: true, idempotent: false, resolved };
  };
  let created = 0;
  for (let start = 0; start < counts.currentNodes; start += batchSize) {
    const end = Math.min(counts.currentNodes, start + batchSize);
    withImmediateTransaction(db, () => {
      for (let i = start; i < end; i++) {
        const gran = granularityForIndex(i, counts.currentNodes, themeCount);
        const input = makeNodeInput({ index: i, rng: nodeRng, idempotencyKey: 'bench:n:' + i, forcedGranularity: gran });
        input.pinned = i % 37 === 0;
        if (i < extraVersions) savedOriginals[i] = input;
        const res = putNodeFast(input);
        if (!res.created || res.version !== 1 || res.idempotent) throw new Error('fast seed node creation invariant failed at ' + i);
        nodeIds[i] = res.nodeId; if (gran === 'theme') themeIds.push(res.nodeId); created++;
      }
    });
    afterBatch();
    if (progress && (end === counts.currentNodes || end % 100000 === 0)) progress('nodes v1', end, counts.currentNodes);
  }
  let extraDone = 0;
  for (let start = 0; start < extraVersions; start += batchSize) {
    const end = Math.min(extraVersions, start + batchSize);
    withImmediateTransaction(db, () => {
      for (let i = start; i < end; i++) {
        const input = makeSecondVersionInput(savedOriginals[i], nodeIds[i]);
        const res = putNodeFast(input);
        if (res.created || res.version !== 2 || res.idempotent) throw new Error('fast seed v2 invariant failed at ' + i);
        extraDone++;
      }
    });
    afterBatch();
  }
  if (progress) progress('nodes v2', extraVersions, extraVersions);
  let edgeCreated = 0; let duplicateRetries = 0;
  const edgeRng = mulberry32(0x85ebca6b);
  while (edgeCreated < counts.edges) {
    const chunkStart = edgeCreated;
    withImmediateTransaction(db, () => {
      let madeInChunk = 0;
      while (madeInChunk < batchSize && edgeCreated < counts.edges) {
        const fromR = edgeRng();
        let from;
        if (fromR < 0.92) from = nodeIds[themeCount + Math.floor(edgeRng() * atomicCount) % atomicCount];
        else from = themeIds[Math.floor(edgeRng() * themeIds.length) % themeIds.length];
        const role = pickWeighted(edgeRng, ROLE_DIST);
        let toKind;
        if (role === 'source') toKind = edgeRng() < 0.8 ? 'event' : 'page';
        else if (role === 'mention') { const r = edgeRng(); toKind = r < 0.6 ? 'node' : r < 0.9 ? 'page' : 'event'; }
        else if (role === 'theme') toKind = 'theme';
        else toKind = 'node';
        let toId;
        if (toKind === 'node') toId = nodeIds[themeCount + Math.floor(edgeRng() * atomicCount) % atomicCount];
        else if (toKind === 'theme') toId = themeIds[Math.floor(edgeRng() * themeIds.length) % themeIds.length];
        else if (toKind === 'event') toId = 'evt_' + pad(Math.floor(edgeRng() * 4096 * counts.scale), 10);
        else toId = 'page_' + pad(Math.floor(edgeRng() * counts.pages), 10);
        const confidence = edgeCreated % 7 === 0 ? null : Number((0.55 + edgeRng() * 0.45).toFixed(3));
        const evidence = edgeCreated % 5 === 0 ? [] : ['ev:' + (edgeCreated % 97), 'k:' + pad(edgeCreated % 13, 2)];
        let resolvedDesired = null;
        if (toKind === 'event' || toKind === 'page') { const r = edgeRng(); resolvedDesired = r < 0.65 ? true : r < 0.90 ? false : null; }
        const input = { from, to: { kind: toKind, id: toId }, role, confidence, evidence };
        const res = linkPointerFast(input, resolvedDesired);
        if (res.created) { edgeCreated++; madeInChunk++; } else duplicateRetries++;
      }
    });
    afterBatch();
    if (progress && (edgeCreated === counts.edges || edgeCreated - chunkStart >= 1 && edgeCreated % 100000 < batchSize)) progress('edges', edgeCreated, counts.edges);
  }
  stmt.upsertClock.run(changeSeq, lastTs);
  if (walCheckpointActive) { stmt.checkpoint.all(); checkpointsDuringSeed++; }
  return { nodeIds, themeIds, themeCount, atomicCount, extraVersions, duplicateRetries, checkpointsDuringSeed, changeSeq };
}

function makeCheckpoint(actor, mode) { return actor.request({ op: 'maintenance.checkpoint', payload: { mode }, priority: 'maintenance' }); }

function readCounts(db) {
  const one = (sql) => Number(db.prepare(sql).get().n);
  return {
    currentNodes: one('SELECT COUNT(*) AS n FROM gam_nodes'),
    versions: one('SELECT COUNT(*) AS n FROM gam_node_versions'),
    edges: one('SELECT COUNT(*) AS n FROM gam_edges'),
    experiences: one('SELECT COUNT(*) AS n FROM experience_index'),
    skills: one('SELECT COUNT(*) AS n FROM skill_index'),
    pages: one('SELECT COUNT(*) AS n FROM l0_objects'),
    themes: one("SELECT COUNT(*) AS n FROM gam_nodes WHERE granularity='theme'"),
    atomics: one("SELECT COUNT(*) AS n FROM gam_nodes WHERE granularity='atomic'"),
    unresolved: one('SELECT COUNT(*) AS n FROM gam_edges WHERE resolved=0'),
    unknownResolved: one('SELECT COUNT(*) AS n FROM gam_edges WHERE resolved IS NULL'),
    resolvedEdges: one('SELECT COUNT(*) AS n FROM gam_edges WHERE resolved=1'),
    pinned: one('SELECT COUNT(*) AS n FROM gam_nodes WHERE pinned=1'),
    topics: one('SELECT COUNT(*) AS n FROM topics'),
    protections: one('SELECT COUNT(*) AS n FROM protections'),
    nodeLogSeq: one("SELECT COALESCE(MAX(seq),0) AS n FROM gam_log WHERE stream='nodes'"),
    pointerLogSeq: one("SELECT COALESCE(MAX(seq),0) AS n FROM gam_log WHERE stream='pointers'"),
    changeFeedSeq: one('SELECT COALESCE(MAX(seq),0) AS n FROM change_feed'),
    auditRows: one('SELECT COUNT(*) AS n FROM audit_log'),
  };
}

function readSqliteValue(db, sql, ...params) { return db.prepare(sql).get(...params); }
function pickEvenOffsets(total, count) { const out = []; for (let i = 0; i < count; i++) out.push(Math.floor((total * (i + 0.5)) / count)); return out; }

function buildTargets(db) {
  const counts = readCounts(db);
  const atomicCount = counts.atomics; const themeCount = counts.themes;
  const atomStmt = db.prepare("SELECT node_id, granularity FROM gam_nodes WHERE granularity='atomic' ORDER BY rowid LIMIT 1 OFFSET ?");
  const themeStmt = db.prepare("SELECT node_id, granularity FROM gam_nodes WHERE granularity='theme' ORDER BY rowid LIMIT 1 OFFSET ?");
  const nodeTargets = [];
  for (const off of pickEvenOffsets(atomicCount, 12)) { const row = atomStmt.get(off); if (!row) throw new Error('missing atomic target at offset ' + off); nodeTargets.push({ nodeId: row.node_id, granularity: row.granularity }); }
  for (const off of pickEvenOffsets(themeCount, 4)) { const row = themeStmt.get(off); if (!row) throw new Error('missing theme target at offset ' + off); nodeTargets.push({ nodeId: row.node_id, granularity: row.granularity }); }
  const edgeStmt = db.prepare('SELECT edge_id, from_node_id, to_id, to_kind, role, resolved FROM gam_edges ORDER BY log_seq ASC LIMIT 1 OFFSET ?');
  const edgeTargets = [];
  for (const off of pickEvenOffsets(counts.edges, 16)) { const row = edgeStmt.get(off); if (!row) throw new Error('missing edge target at offset ' + off); edgeTargets.push({ edgeId: row.edge_id, from: row.from_node_id, toId: row.to_id, toKind: row.to_kind, role: row.role, resolved: row.resolved }); }
  const outgoingTargets = []; const seenFrom = new Set();
  for (let i = 0; i < 96 && outgoingTargets.length < 8; i++) { const off = Math.floor((counts.edges * (i + 0.5)) / 96); const row = edgeStmt.get(off); if (!row) continue; if (seenFrom.has(row.from_node_id)) continue; seenFrom.add(row.from_node_id); outgoingTargets.push({ from: row.from_node_id, role: row.role }); }
  if (outgoingTargets.length < 8) throw new Error('could not pick 8 distinct outgoing targets');
  const incomingTargets = []; const seenIn = new Set();
  const incomingTotal = Number(db.prepare("SELECT COUNT(*) AS n FROM gam_edges WHERE to_kind IN ('node','theme')").get().n);
  const incomingStmt = db.prepare("SELECT to_id, to_kind FROM gam_edges WHERE to_kind IN ('node','theme') ORDER BY log_seq ASC LIMIT 1 OFFSET ?");
  for (let i = 0; i < 96 && incomingTargets.length < 8; i++) { const off = Math.floor((incomingTotal * (i + 0.5)) / 96); const row = incomingStmt.get(off); if (!row) continue; const dk = row.to_id + '|' + row.to_kind; if (seenIn.has(dk)) continue; seenIn.add(dk); incomingTargets.push({ toId: row.to_id, kind: row.to_kind }); }
  if (incomingTargets.length < 8) throw new Error('could not pick 8 distinct incoming targets');
  const expRow = db.prepare('SELECT id FROM experience_index WHERE id = ?').get('exp_00000100');
  if (!expRow) throw new Error('missing experience target exp_00000100');
  const skillRow = db.prepare('SELECT skill_dir FROM skill_index ORDER BY skill_dir LIMIT 1').get();
  return { counts, nodeTargets, edgeTargets, outgoingTargets, incomingTargets, experienceTargets: { typeId: 'type_00', family: 'family_00', id: 'exp_00000100', fillers: { typeTotal: counts.experiences } }, skillTarget: skillRow ? skillRow.skill_dir : null };
}

function buildReadDefs(targets) {
  const t = targets;
  const defs = [
    { name: 'getNode', core: true, category: 'hot-read', description: 'Point materialized node read (12 atomic + 4 theme targets, evenly spread).', targets: t.nodeTargets, keyOf: (x) => x.nodeId, run: (v, x) => v.gam.getNode(x.nodeId), valid: (r, x) => r !== null && r !== undefined && r.nodeId === x.nodeId },
    { name: 'getEdge', core: true, category: 'hot-read', description: 'Point edge read including gam_log record join (16 evenly spread edges).', targets: t.edgeTargets, keyOf: (x) => x.edgeId, run: (v, x) => v.gam.getEdge(x.edgeId), valid: (r, x) => r !== null && r !== undefined && r.edgeId === x.edgeId },
    { name: 'outgoing', core: true, category: 'hot-read', description: 'All outgoing edges of a node, ordered by log_seq (8 distinct sources).', targets: t.outgoingTargets, keyOf: (x) => x.from, run: (v, x) => v.gam.outgoing(x.from), valid: (r, x) => Array.isArray(r) && r.length > 0 && r.every((e) => e.from === x.from) },
    { name: 'outgoing_role', core: false, category: 'hot-read-aux', description: 'Outgoing edges filtered by role (same 8 sources, role of a sampled edge).', targets: t.outgoingTargets, keyOf: (x) => x.from + '|' + x.role, run: (v, x) => v.gam.outgoing(x.from, { role: x.role }), valid: (r, x) => Array.isArray(r) && r.length > 0 && r.every((e) => e.from === x.from && e.role === x.role) },
    { name: 'incoming', core: true, category: 'hot-read', description: 'All incoming edges of a node/theme target, no kind/role filter (8 distinct targets).', targets: t.incomingTargets, keyOf: (x) => x.toId, run: (v, x) => v.gam.incoming(x.toId), valid: (r, x) => Array.isArray(r) && r.length > 0 && r.every((e) => e.to && e.to.id === x.toId) },
    { name: 'incoming_kind', core: false, category: 'hot-read-aux', description: 'Incoming edges filtered by to_kind (same 8 targets, kind of the sampled edge).', targets: t.incomingTargets, keyOf: (x) => x.toId + '|' + x.kind, run: (v, x) => v.gam.incoming(x.toId, { kind: x.kind }), valid: (r, x) => Array.isArray(r) && r.length > 0 && r.every((e) => e.to && e.to.id === x.toId && e.to.kind === x.kind) },
    { name: 'unresolved', core: true, category: 'hot-read', description: 'First page of unresolved pointer index: unresolved({limit:100,offset:0}).', targets: [{ key: 'limit=100,offset=0' }], keyOf: (x) => x.key, run: (v) => v.gam.unresolved({ limit: 100, offset: 0 }), valid: (r) => Array.isArray(r) && r.length > 0 && r.length <= 100 && r.every((e) => e.resolved === false) },
    { name: 'unknownResolved', core: false, category: 'hot-read-aux', description: 'First page of resolved-IS-NULL pointers: unknownResolved({limit:100,offset:0}).', targets: [{ key: 'limit=100,offset=0' }], keyOf: (x) => x.key, run: (v) => v.gam.unknownResolved({ limit: 100, offset: 0 }), valid: (r) => Array.isArray(r) && r.length > 0 && r.length <= 100 && r.every((e) => e.resolved === null) },
    { name: 'unresolved_page', core: false, category: 'hot-read-aux', description: 'Unresolved page with total: listUnresolvedPage({limit:100,offset:0}).', targets: [{ key: 'limit=100,offset=0' }], keyOf: (x) => x.key, run: (v) => v.gam.listUnresolvedPage({ limit: 100, offset: 0 }), valid: (r) => r && Array.isArray(r.items) && r.items.length > 0 && r.items.length <= 100 && r.total >= r.items.length && r.items.every((e) => e.resolved === false) },
    { name: 'experiences_type_page', core: true, category: 'hot-read', description: 'Experience metadata filter by typeId=type_00, limit=100, offset=0 (non-deleted only). Returned set grows 100x with scale.', targets: [t.experienceTargets], keyOf: () => 'type_00', run: (v, x) => v.experiences.listMeta({ typeId: x.typeId, limit: 100, offset: 0 }), valid: (r, x) => r && Array.isArray(r.items) && r.items.length === Math.min(100, r.total) && r.total > 0 && r.items.every((e) => e.type_id === x.typeId && e.deleted_at === null) },
    { name: 'experiences_family_page', core: true, category: 'hot-read', description: 'Experience metadata filter by family=family_00, limit=100, offset=0 (non-deleted only). Returned set grows 100x with scale.', targets: [t.experienceTargets], keyOf: () => 'family_00', run: (v, x) => v.experiences.listMeta({ family: x.family, limit: 100, offset: 0 }), valid: (r, x) => r && Array.isArray(r.items) && r.items.length === Math.min(100, r.total) && r.total > 0 && r.items.every((e) => e.family === x.family && e.deleted_at === null) },
    { name: 'experiences_get_meta', core: false, category: 'hot-read-aux', description: 'Point experience metadata read (exp_00000100).', targets: [{ id: 'exp_00000100' }], keyOf: (x) => x.id, run: (v, x) => v.experiences.getMeta(x.id), valid: (r, x) => r !== null && r !== undefined && r.id === x.id },
  ];
  if (t.skillTarget) defs.push({ name: 'skills_get_meta', core: false, category: 'hot-read-aux', description: 'Point skill metadata read (first skill_dir).', targets: [{ skillDir: t.skillTarget }], keyOf: (x) => x.skillDir, run: (v, x) => v.skills.getMeta(x.skillDir), valid: (r, x) => r !== null && r !== undefined && r.skill_dir === x.skillDir });
  return defs;
}

function measureRead(def, { readIndex, warmup, samples }) {
  const refHashes = new Map(); const raw = []; const samplesMs = []; let invalidSamples = 0; const invalidDetails = [];
  const one = (ti) => readIndex.withSnapshot((view) => def.run(view, def.targets[ti]));
  for (let i = 0; i < warmup; i++) {
    const ti = i % def.targets.length; const target = def.targets[ti];
    const result = one(ti);
    if (!def.valid(result, target)) throw new Error('read warmup shape invalid for ' + def.name + ' target ' + def.keyOf(target));
    const h = hashResult(result);
    if (!refHashes.has(ti)) refHashes.set(ti, h); else if (refHashes.get(ti) !== h) throw new Error('read warmup hash unstable for ' + def.name + ' target ' + def.keyOf(target));
  }
  for (let i = 0; i < samples; i++) {
    const ti = i % def.targets.length; const target = def.targets[ti];
    const t0 = performance.now(); const result = one(ti); const dt = performance.now() - t0;
    const okShape = def.valid(result, target); const h = hashResult(result); const okHash = h === refHashes.get(ti);
    raw.push(dt); samplesMs.push(round(dt));
    if (!okShape || !okHash) { invalidSamples++; if (invalidDetails.length < 5) invalidDetails.push({ sampleIndex: i, target: def.keyOf(target), okShape, okHash }); }
  }
  const resultHashes = {}; for (let ti = 0; ti < def.targets.length; ti++) resultHashes[def.keyOf(def.targets[ti])] = refHashes.get(ti);
  return {
    name: def.name, core: def.core, category: def.category, description: def.description,
    targets: def.targets, warmupSamples: warmup, samples: samples, samplesMs, resultHashes,
    statsMs: summarize(raw), valid: invalidSamples === 0, invalidSamples, invalidDetails,
  };
}

function collectIndexes(db) {
  return db.prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY tbl_name, name").all();
}
function collectDbPragmas(db) {
  const p = (name) => { const row = db.prepare('PRAGMA ' + name).get(); return row ? row[name] : null; };
  return { page_size: p('page_size'), journal_mode: p('journal_mode'), synchronous: p('synchronous'), wal_autocheckpoint: p('wal_autocheckpoint'), foreign_keys: p('foreign_keys'), user_version: p('user_version'),};
}

function collectQueryPlans(db) {
  const EDGE_SELECT = "SELECT e.log_seq, l.record_json FROM gam_edges e JOIN gam_log l ON l.stream='pointers' AND l.seq=e.log_seq";
  const qs = {
    getNode: ['SELECT * FROM gam_nodes WHERE node_id=?', ['placeholder']],
    getEdge: [EDGE_SELECT + ' WHERE e.edge_id=?', ['placeholder']],
    outgoing_no_filter: [EDGE_SELECT + ' WHERE e.from_node_id=? ORDER BY e.log_seq ASC', ['placeholder']],
    outgoing_role: [EDGE_SELECT + ' WHERE e.from_node_id=? AND e.role=? ORDER BY e.log_seq ASC', ['placeholder', 'theme']],
    incoming_no_filter: [EDGE_SELECT + ' WHERE e.to_id=? ORDER BY e.log_seq ASC', ['placeholder']],
    incoming_kind: [EDGE_SELECT + ' WHERE e.to_id=? AND e.to_kind=? ORDER BY e.log_seq ASC', ['placeholder', 'node']],
    unresolved: [EDGE_SELECT.replace('FROM gam_edges e', 'FROM gam_edges e INDEXED BY idx_gam_edges_unresolved') + ' WHERE e.resolved=0 ORDER BY e.log_seq ASC LIMIT ? OFFSET ?', [100, 0]],
    unknownResolved: [EDGE_SELECT.replace('FROM gam_edges e', 'FROM gam_edges e INDEXED BY idx_gam_edges_unknown_resolved') + ' WHERE e.resolved IS NULL ORDER BY e.log_seq ASC LIMIT ? OFFSET ?', [100, 0]],
    unresolved_count: ['SELECT COUNT(*) AS n FROM gam_edges INDEXED BY idx_gam_edges_unresolved WHERE resolved=0', []],
    experiences_type_page: ['SELECT * FROM experience_index WHERE type_id=? AND deleted_at IS NULL ORDER BY (last_seen_at IS NULL) ASC, last_seen_at DESC, id ASC LIMIT ? OFFSET ?', ['type_00', 100, 0]],
    experiences_type_count: ['SELECT COUNT(*) AS n FROM experience_index WHERE type_id=? AND deleted_at IS NULL', ['type_00']],
    experiences_family_page: ['SELECT * FROM experience_index WHERE family=? AND deleted_at IS NULL ORDER BY (last_seen_at IS NULL) ASC, last_seen_at DESC, id ASC LIMIT ? OFFSET ?', ['family_00', 100, 0]],
    experiences_get_meta: ['SELECT * FROM experience_index WHERE id=?', ['placeholder']],
  };
  const out = {};
  for (const [name, [sql, params]] of Object.entries(qs)) {
    let plan = null; try { plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...params).map((row) => row.detail); } catch (e) { plan = ['ERROR: ' + String(e && e.message || e)]; }
    out[name] = { sql, plan };
  }
  return out;
}

function buildWriteNodeInputs(phase, count) {
  const rng = mulberry32((M0_PRNG_SEED ^ hashInt('write-nodes:' + phase)) >>> 0);
  const inputs = [];
  for (let k = 0; k < count; k++) {
    const gran = k % 7 === 0 ? 'theme' : 'atomic';
    const input = makeNodeInput({ index: k, rng, idempotencyKey: 'bench:w:' + phase + ':n:' + k, forcedGranularity: gran });
    input.pinned = false; inputs.push(input);
  }
  return inputs;
}
function buildWriteEdgeInputs(phase, fromNodes, themeIds) {
  const roleCycle = ['causal', 'supports', 'cross', 'mention'];
  return fromNodes.map((from, k) => {
    const even = k % 2 === 0;
    const to = even ? { kind: 'theme', id: themeIds[(k * 7 + 3) % themeIds.length] } : { kind: 'node', id: fromNodes[(k + 1) % fromNodes.length].nodeId };
    return { from: from.nodeId, to, role: even ? 'theme' : roleCycle[k % roleCycle.length], confidence: Number((0.6 + ((k * 17) % 40) / 100).toFixed(2)), evidence: k % 3 === 0 ? [] : ['bench:write:' + phase + ':' + k] };
  });
}

function verifyNodeReadBack(input, result, got) {
  if (!got) return 'materialized node missing';
  if (got.nodeId !== result.nodeId) return 'nodeId mismatch';
  if (got.version !== result.version) return 'version mismatch: ' + got.version + ' vs ' + result.version;
  if (got.idempotencyKey !== input.idempotencyKey) return 'idempotencyKey mismatch';
  if (got.granularity !== input.granularity || got.kind !== input.kind) return 'granularity/kind mismatch';
  if (got.title !== input.title || got.statement !== input.statement || got.cSum !== input.cSum) return 'content text mismatch';
  if (got.pinned !== input.pinned) return 'pinned mismatch';
  if (canonicalJson(got.attributes) !== canonicalJson(input.attributes)) return 'attributes mismatch';
  return null;
}
function verifyEdgeReadBack(input, result, got) {
  if (!got) return 'edge record missing';
  if (got.edgeId !== result.edgeId || got.from !== input.from) return 'edgeId/from mismatch';
  if (!got.to || got.to.id !== input.to.id || got.to.kind !== input.to.kind) return 'edge to mismatch';
  if (got.role !== input.role) return 'edge role mismatch';
  if (got.confidence !== input.confidence) return 'edge confidence mismatch';
  if (canonicalJson(got.evidence) !== canonicalJson(input.evidence)) return 'edge evidence mismatch';
  if (got.resolved !== true) return 'edge resolved mismatch: ' + got.resolved;
  if (typeof got.hash !== 'string') return 'edge hash missing';
  return null;
}

async function checkpointRecorded(actor, dataDir, mode, label) {
  const before = fileSizes(dataDir);
  const res = await makeCheckpoint(actor, mode);
  const after = fileSizes(dataDir);
  return { label, mode, result: res, walBytesBefore: before.walBytes, walBytesAfter: after.walBytes, dbBytesBefore: before.dbBytes, dbBytesAfter: after.dbBytes };
}


function recordBytesSince(db, stream, startSeq) {
  const row = db.prepare('SELECT COALESCE(SUM(length(CAST(record_json AS BLOB))),0) AS bytes, COUNT(*) AS rows FROM gam_log WHERE stream=? AND seq>?').get(stream, startSeq);
  return { bytes: Number(row.bytes), rows: Number(row.rows) };
}
function walFrameSize(pageSize) { return pageSize + 24; }
// Benchmark-local read-only WAL generation tracker. Unlike the product observer
// (which exposes only counts), this keeps the 32-byte header salts/checkpointSeq
// so the benchmark can sum raw frames generated across an automatic PASSIVE
// checkpoint boundary (new generation) instead of reporting only the final file
// size delta. It never writes, locks or checkpoints SQLite.
function createWalGenerationTracker(walPath) {
  let state = null;
  return {
    observe() {
      let fd = null;
      try {
        fd = fs.openSync(walPath, 'r'); const stat = fs.fstatSync(fd);
        if (stat.size < 32) { state = null; return { frames: 0, bytes: 0, fileBytes: stat.size, generation: null }; }
        const header = Buffer.allocUnsafe(32);
        if (fs.readSync(fd, header, 0, 32, 0) !== 32) return { frames: 0, bytes: 0, fileBytes: stat.size, generation: null };
        const magic = header.readUInt32BE(0);
        if (magic !== 0x377f0682 && magic !== 0x377f0683) return { frames: 0, bytes: 0, fileBytes: stat.size, generation: null };
        let pageSize = header.readUInt32BE(8); if (pageSize === 1) pageSize = 65536;
        if (!Number.isInteger(pageSize) || pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) return { frames: 0, bytes: 0, fileBytes: stat.size, generation: null };
        const frameSize = 24 + pageSize;
        const salt1 = header.readUInt32BE(16); const salt2 = header.readUInt32BE(20); const checkpointSeq = header.readUInt32BE(12);
        const generation = salt1 + ':' + salt2 + ':' + checkpointSeq;
        const sameGeneration = state !== null && state.generation === generation && state.frameSize === frameSize && stat.size >= state.scannedBytes;
        let frames = sameGeneration ? state.frames : 0;
        let offset = sameGeneration ? state.scannedBytes : 32;
        const frameHeader = Buffer.allocUnsafe(24);
        while (offset + frameSize <= stat.size) {
          if (fs.readSync(fd, frameHeader, 0, 24, offset) !== 24) break;
          if (frameHeader.readUInt32BE(8) !== salt1 || frameHeader.readUInt32BE(12) !== salt2) break;
          frames++; offset += frameSize;
        }
        state = { generation, pageSize, frameSize, frames, scannedBytes: offset };
        return { frames, bytes: frames > 0 ? 32 + frames * frameSize : 0, fileBytes: stat.size, generation, pageSize, frameSize };
      } catch (error) {
        if (error && error.code === 'ENOENT') { state = null; return { frames: 0, bytes: 0, fileBytes: 0, generation: null }; }
        throw error;
      } finally { if (fd !== null) { try { fs.closeSync(fd); } catch { /* ignore */ } } }
    },
  };
}
function newWalTracker(dataDir) { return { observer: createWalGenerationTracker(primaryDbPath(dataDir) + '-wal'), previous: null, totalFrames: 0, generations: 0, resets: 0, maxLogicalBytes: 0, maxFileBytes: 0, frameSize: 4120, pageSize: 4096 }; }
function sampleWalTracker(tracker) {
  const s = tracker.observer.observe();
  if (!s.generation) return s;
  tracker.frameSize = s.frameSize || tracker.frameSize; tracker.pageSize = s.pageSize || tracker.pageSize;
  if (!tracker.previous || tracker.previous.generation !== s.generation) {
    tracker.generations++; if (tracker.previous) tracker.resets++;
    tracker.totalFrames += s.frames;
  } else if (s.frames > tracker.previous.frames) {
    tracker.totalFrames += s.frames - tracker.previous.frames;
  }
  tracker.previous = s;
  tracker.maxLogicalBytes = Math.max(tracker.maxLogicalBytes, s.bytes);
  tracker.maxFileBytes = Math.max(tracker.maxFileBytes, s.fileBytes);
  return s;
}
function walTrackerMetrics(tracker, rows, inputBytesTotal, recordBytes) {
  const frameSize = walFrameSize(tracker.pageSize);
  // A generation header is 32 bytes; SQLite may reuse the same file length, so
  // report frame bytes and headers separately from final file size delta.
  const frameBytes = tracker.totalFrames * frameSize;
  const bytes = frameBytes + 32 * tracker.generations;
  return {
    walGenerationTrackingNote: 'Benchmark-local read-only WAL tracker sampled after each acknowledged write: sums raw valid frames in every new WAL generation (complete PASSIVE checkpoint resets salts). Generated bytes = frames*frameSize + 32*generations. walDeltaBytes/writeAmpWalOverInput/writeAmpWalOverRecord remain FILE-SIZE DELTA over the phase and UNDERCOUNT raw WAL when auto-checkpoint ran; use walGenerated* for raw write amplification.',
    walGeneratedFrames: tracker.totalFrames, walGeneratedFrameBytes: frameBytes, walGeneratedBytes: bytes, walGeneratedBytesPerWrite: round(bytes / rows),
    walGeneratedFramesPerWrite: round(tracker.totalFrames / rows, 4), walGenerationsObserved: tracker.generations, walGenerationResets: tracker.resets,
    walGeneratedOverInput: inputBytesTotal > 0 ? round(bytes / inputBytesTotal, 4) : null,
    writeAmpGeneratedOverInput: inputBytesTotal > 0 ? round(bytes / inputBytesTotal, 4) : null,
    walGeneratedOverRecord: recordBytes > 0 ? round(bytes / recordBytes, 4) : null,
    writeAmpGeneratedOverRecord: recordBytes > 0 ? round(bytes / recordBytes, 4) : null,
    walMaxLogicalBytesObserved: tracker.maxLogicalBytes, walMaxFileBytesObserved: tracker.maxFileBytes,
  };
}
function walFrames(walBytes, pageSize) { return walBytes > 32 ? Math.floor((walBytes - 32) / walFrameSize(pageSize)) : 0; }
function sizeMetrics({ kind, mode, inputs, before, after, afterPassive, afterTruncate, inputBytesTotal, recordInfo, pageSize, rows }) {
  const n = inputs; const walDelta = after.walBytes - before.walBytes; const walPassiveDelta = afterPassive.walBytesAfter - before.walBytes;
  const dbGrowth = afterTruncate.dbBytesAfter - before.dbBytes;
  const frames = walFrames(after.walBytes, pageSize);
  return {
    kind, mode,
    logicalInputBytes: inputBytesTotal,
    logicalRecordBytes: recordInfo.bytes,
    recordRows: recordInfo.rows,
    inputBytesPerWrite: round(inputBytesTotal / n),
    recordBytesPerWrite: round(recordInfo.bytes / n),
    walBytesBefore: before.walBytes, walBytesAfterWrites: after.walBytes, walDeltaBytes: walDelta,
    walBytesPerWrite: round(walDelta / n),
    walFrames: frames, walFrameSizeBytes: walFrameSize(pageSize), walHeaderBytes: 32, walFramesPerWrite: round(frames / n, 4),
    walBytesAfterPassiveCheckpoint: afterPassive.walBytesAfter, walBytesAfterTruncateCheckpoint: afterTruncate.walBytesAfter,
    dbBytesBefore: before.dbBytes, dbBytesAfterWrites: after.dbBytes, dbBytesAfterPassive: afterPassive.dbBytesAfter, dbBytesAfterTruncate: afterTruncate.dbBytesAfter,
    dbGrowthBytes: dbGrowth, dbGrowthBytesPerWrite: round(dbGrowth / n),
    writeAmpWalOverInput: inputBytesTotal > 0 ? round(walDelta / inputBytesTotal, 4) : null,
    writeAmpWalOverRecord: recordInfo.bytes > 0 ? round(walDelta / recordInfo.bytes, 4) : null,
    dbGrowthOverInput: inputBytesTotal > 0 ? round(dbGrowth / inputBytesTotal, 4) : null,
    dbGrowthOverRecord: recordInfo.bytes > 0 ? round(dbGrowth / recordInfo.bytes, 4) : null,
  };
}

async function runSequentialWrites({ kind, actor, readIndex, dataDir, inputs, pageSize }) {
  const stream = kind === 'node' ? 'nodes' : 'pointers';
  const db = readIndex._connection;
  const before = fileSizes(dataDir);
  const walTracker = newWalTracker(dataDir);
  const startSeq = Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM gam_log WHERE stream=?').get(stream).n);
  const raw = []; const samplesMs = []; const rounds = []; let logicalInputBytes = 0; let invalidSamples = 0; const invalidDetails = []; const manifest = [];
  for (let k = 0; k < inputs.length; k++) {
    const input = inputs[k]; const inputBytes = byteLength(canonicalJson(input)); logicalInputBytes += inputBytes;
    const t0 = performance.now();
    const result = kind === 'node' ? await actor.putNode(input) : await actor.linkPointer(input);
    const t1 = performance.now(); const dt = t1 - t0; raw.push(dt); samplesMs.push(round(dt));
    sampleWalTracker(walTracker);
    let ok = true; let error = null; let expectedHash = null; let item = null;
    if (kind === 'node') {
      const got = readIndex.withSnapshot((view) => view.gam.getNode(result.nodeId));
      const verr = verifyNodeReadBack(input, result, got);
      if (verr) error = verr; else if (result.created !== true || result.idempotent !== false || result.version !== 1) error = 'unexpected putNode result flags';
      if (got) expectedHash = hashResult(got);
      item = { nodeId: result.nodeId, version: result.version, expectedHash };
    } else {
      const got = readIndex.withSnapshot((view) => view.gam.getEdge(result.edgeId));
      const verr = verifyEdgeReadBack(input, result, got);
      if (verr) error = verr; else if (result.created !== true || result.idempotent !== false || result.resolved !== true) error = 'unexpected linkPointer result flags';
      if (got) expectedHash = hashResult(got);
      item = { edgeId: result.edgeId, expectedHash };
    }
    if (error) { ok = false; invalidSamples++; if (invalidDetails.length < 5) invalidDetails.push({ round: k, error }); }
    manifest.push(item);
    rounds.push({ k, ms: round(dt), logicalInputBytes: inputBytes, verified: ok, ...(error ? { error } : {}) });
  }
  const after = fileSizes(dataDir);
  const recordInfo = recordBytesSince(db, stream, startSeq);
  const afterPassive = await checkpointRecorded(actor, dataDir, 'PASSIVE', kind + ':sequential:passive');
  const afterTruncate = await checkpointRecorded(actor, dataDir, 'TRUNCATE', kind + ':sequential:truncate');
  const wal = sizeMetrics({ kind, mode: 'sequential', inputs: inputs.length, before, after, afterPassive, afterTruncate, inputBytesTotal: logicalInputBytes, recordInfo, pageSize, rows: inputs.length });
  if (recordInfo.rows !== inputs.length) { invalidSamples++; }
  return {
    name: kind === 'node' ? 'putNode' : 'linkPointer', mode: 'sequential', rounds: inputs.length,
    statsMs: summarize(raw), samplesMs, valid: invalidSamples === 0, invalidSamples, invalidDetails,
    ...wal,
    ...walTrackerMetrics(walTracker, inputs.length, logicalInputBytes, recordInfo.bytes),
    walRemainderBytes: after.walBytes > 32 ? (after.walBytes - 32) % walFrameSize(pageSize) : 0,
    recordRowsMatch: recordInfo.rows === inputs.length,
    checkpointPassive: afterPassive, checkpointTruncate: afterTruncate,
    roundDetails: rounds, manifest,
  };
}

async function runBurst({ kind, actor, readIndex, dataDir, inputs, pageSize, queueLimit }) {
  const stream = kind === 'node' ? 'nodes' : 'pointers';
  const db = readIndex._connection;
  const before = fileSizes(dataDir);
  const walTracker = newWalTracker(dataDir);
  const startSeq = Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM gam_log WHERE stream=?').get(stream).n);
  const entries = inputs.map((input, k) => ({ k, input, logicalInputBytes: byteLength(canonicalJson(input)), enqueueAt: 0, ackAt: null, result: null, error: null, verified: false, verifyError: null, expectedHash: null }));
  const promises = entries.map((e) => {
    e.enqueueAt = performance.now();
    let p;
    try { p = kind === 'node' ? actor.putNode(e.input) : actor.linkPointer(e.input); }
    catch (err) { e.ackAt = performance.now(); e.error = String(err && err.message || err); return Promise.resolve(); }
    return Promise.resolve(p).then((r) => { e.ackAt = performance.now(); e.result = r; }, (err) => { e.ackAt = performance.now(); e.error = String(err && err.message || err); });
  });
  await Promise.all(promises);
  sampleWalTracker(walTracker);
  const order = entries.slice().sort((a, b) => a.ackAt - b.ackAt || a.k - b.k);
  const roundtripRaw = []; const queueRaw = []; const serviceRaw = []; let prevAck = null; const sequence = [];
  for (const e of order) {
    const roundtrip = e.ackAt - e.enqueueAt;
    const queueWait = prevAck === null ? 0 : Math.max(0, prevAck - e.enqueueAt);
    const service = prevAck === null ? roundtrip : Math.max(0, e.ackAt - prevAck);
    prevAck = e.ackAt;
    roundtripRaw.push(roundtrip); queueRaw.push(queueWait); serviceRaw.push(service);
    sequence.push({ order: sequence.length, k: e.k, roundtripMs: round(roundtrip), queueWaitMs: round(queueWait), serviceIntervalMs: round(service), error: e.error });
  }
  let logicalInputBytes = 0; let invalidSamples = 0; const invalidDetails = []; const manifest = [];
  for (const e of entries) {
    logicalInputBytes += e.logicalInputBytes;
    if (e.error || !e.result) { invalidSamples++; if (invalidDetails.length < 5) invalidDetails.push({ k: e.k, error: e.error || 'no result' }); continue; }
    let error = null; let got = null;
    if (kind === 'node') {
      got = readIndex.withSnapshot((view) => view.gam.getNode(e.result.nodeId));
      error = verifyNodeReadBack(e.input, e.result, got);
      if (!error && (e.result.created !== true || e.result.idempotent !== false || e.result.version !== 1)) error = 'unexpected putNode result flags';
      manifest.push({ nodeId: e.result.nodeId, version: e.result.version, expectedHash: got ? hashResult(got) : null });
    } else {
      got = readIndex.withSnapshot((view) => view.gam.getEdge(e.result.edgeId));
      error = verifyEdgeReadBack(e.input, e.result, got);
      if (!error && (e.result.created !== true || e.result.idempotent !== false || e.result.resolved !== true)) error = 'unexpected linkPointer result flags';
      manifest.push({ edgeId: e.result.edgeId, expectedHash: got ? hashResult(got) : null });
    }
    if (error) { invalidSamples++; if (invalidDetails.length < 5) invalidDetails.push({ k: e.k, error }); } else { e.verified = true; e.expectedHash = got ? hashResult(got) : null; }
    if (invalidSamples === 1 && error && invalidDetails.length === 0) invalidDetails.push({ k: e.k, error });
  }
  const after = fileSizes(dataDir);
  const recordInfo = recordBytesSince(db, stream, startSeq);
  const afterPassive = await checkpointRecorded(actor, dataDir, 'PASSIVE', kind + ':burst:passive');
  const afterTruncate = await checkpointRecorded(actor, dataDir, 'TRUNCATE', kind + ':burst:truncate');
  const wal = sizeMetrics({ kind, mode: 'burst', inputs: inputs.length, before, after, afterPassive, afterTruncate, inputBytesTotal: logicalInputBytes, recordInfo, pageSize, rows: inputs.length });
  if (recordInfo.rows !== inputs.length) invalidSamples++;
  const firstEnqueue = Math.min(...entries.map((e) => e.enqueueAt)); const lastAck = Math.max(...entries.map((e) => e.ackAt));
  return {
    name: kind === 'node' ? 'putNode' : 'linkPointer', mode: 'burst', concurrency: inputs.length, queueLimit,
    roundtripStatsMs: summarize(roundtripRaw), queueWaitStatsMs: summarize(queueRaw), serviceIntervalStatsMs: summarize(serviceRaw),
    roundtripMs: roundtripRaw.map(round), queueWaitMs: queueRaw.map(round), serviceIntervalMs: serviceRaw.map(round), completionOrder: sequence,
    verifiedCount: entries.filter((e) => e.verified).length, valid: invalidSamples === 0, invalidSamples, invalidDetails,
    enqueueSpanMs: round(Math.max(...entries.map((e) => e.enqueueAt)) - firstEnqueue), wallFromFirstEnqueueToLastAckMs: round(lastAck - firstEnqueue),
    serviceIntervalNote: 'serviceInterval = ack[i]-ack[i-1] in completion order; for the first ack it equals roundtrip. It includes worker execution, COMMIT/fsync and result handoff, not pure worker-internal execution time.',
    queueWaitNote: 'queueWait = max(0, ack[i-1] - enqueue[i]) in completion order; 0 for the first completion. All enqueues happen synchronously before any ack is delivered.',
    ...wal,
    ...walTrackerMetrics(walTracker, inputs.length, logicalInputBytes, recordInfo.bytes),
    walRemainderBytes: after.walBytes > 32 ? (after.walBytes - 32) % walFrameSize(pageSize) : 0,
    recordRowsMatch: recordInfo.rows === inputs.length,
    checkpointPassive: afterPassive, checkpointTruncate: afterTruncate,
    manifest,
  };
}

async function runWarmupWrites({ actor, readIndex, dataDir, themeIds, count }) {
  const nodeInputs = buildWriteNodeInputs('warmup', count); const nodes = []; let verified = 0; const errors = [];
  for (const input of nodeInputs) {
    const res = await actor.putNode(input); const got = readIndex.withSnapshot((view) => view.gam.getNode(res.nodeId)); const err = verifyNodeReadBack(input, res, got);
    if (err) errors.push(err); else verified++; nodes.push({ nodeId: res.nodeId, input });
  }
  const edgeInputs = nodes.map((n, k) => ({ from: n.nodeId, to: { kind: 'theme', id: themeIds[(k * 5 + 1) % themeIds.length] }, role: 'theme', confidence: 0.8, evidence: ['bench:warmup'] }));
  let edgesVerified = 0;
  for (const input of edgeInputs) {
    const res = await actor.linkPointer(input); const got = readIndex.withSnapshot((view) => view.gam.getEdge(res.edgeId)); const err = verifyEdgeReadBack(input, res, got);
    if (err) errors.push(err); else edgesVerified++;
  }
  return { nodeWrites: nodeInputs.length, edgeWrites: edgeInputs.length, nodesVerified: verified, edgesVerified, errors, verified: errors.length === 0 };
}

function summarizeForPrint(ev) {
  const reads = {}; for (const [name, r] of Object.entries(ev.reads || {})) reads[name] = { core: r.core, p50: r.statsMs?.p50, p95: r.statsMs?.p95, p99: r.statsMs?.p99, valid: r.valid };
  const w = ev.writes || {}; const brief = (x) => x ? { rounds: x.rounds ?? x.concurrency, roundtrip: x.roundtripStatsMs || x.statsMs, queueWait: x.queueWaitStatsMs || null, service: x.serviceIntervalStatsMs || null, walBytesPerWrite: x.walBytesPerWrite, walFramesPerWrite: x.walFramesPerWrite, writeAmpWalOverInput: x.writeAmpWalOverInput, writeAmpWalOverRecord: x.writeAmpWalOverRecord, dbGrowthBytesPerWrite: x.dbGrowthBytesPerWrite, valid: x.valid } : null;
  return { scale: ev.scale, label: ev.label, valid: ev.valid, seedCounts: ev.seedCounts, finalCounts: ev.finalCounts, reads, writes: { sequentialPutNode: brief(w.sequential?.putNode), sequentialLinkPointer: brief(w.sequential?.linkPointer), burstPutNode: brief(w.burst?.putNode), burstLinkPointer: brief(w.burst?.linkPointer) }, restartOk: ev.restart?.ok, durationMs: ev.durationMs, cleanup: ev.cleanup, error: ev.error ? ev.error.split('\n')[0] : undefined };
}


function probeEnvironment(startedAt) {
  const probe = probeRuntimeCapabilities();
  return { platform: process.platform, arch: process.arch, osRelease: os.release(), osVersion: os.version ? os.version() : null, node: process.version, processVersions: { node: process.versions.node, v8: process.versions.v8, sqlite: process.versions.sqlite || null }, sqliteVersion: probe.sqliteVersion, sqliteFromNode: probe.nodeSqlite, probe, cpuModel: (os.cpus()[0] || {}).model || null, cpuCount: os.cpus().length, totalMemoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(), loadavg: os.loadavg ? os.loadavg() : null, tmpdir: os.tmpdir(), cwd: process.cwd(), pid: process.pid, startedAt: new Date(startedAt).toISOString() };
}
async function openProbeActor(dataDir, queueLimit, failures) {
  for (let attempt = 1; ; attempt++) {
    try { return await openWriteActor({ dataDir, actor: 'system', actorId: 'm1-benchmark-controls', queueLimit }); }
    catch (err) {
      const transient = err && (err.name === 'SyntaxError' || err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'ACTOR_DEAD');
      if (!transient || attempt >= 8) throw err;
      failures.push(String(err.message || err));
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}
function seedProbeFixture(tempDir, opts, log) {
  const dbPath = primaryDbPath(tempDir); let db = openWriterConnection(dbPath);
  try {
    { const rawPrepare = db.prepare.bind(db); const cache = new Map(); db.prepare = (sql) => { let stmt = cache.get(sql); if (!stmt) { stmt = rawPrepare(sql); cache.set(sql, stmt); } return stmt; }; }
    migrateDatabase(db, { appliedBy: 'm1-benchmark-probe-seed' });
    const schemaVersion = readSchemaVersion(db);
    writeStoreStateAtomic(tempDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'm1bench-controls-' + Date.now(), schemaVersion, activatedAt: iso(BASE_EPOCH_MS) });
    const counts = { scale: 1, versions: BASE.versions, currentNodes: BASE.currentNodes, edges: BASE.edges, experiences: BASE.experiences, skills: BASE.skills, pages: BASE.pages };
    // Temporary synthetic fixture loader only: no durability requirement while generating scratch rows.
    // The product connections/actor are opened later in normal WAL + synchronous=FULL mode.
    const journalModeBefore = String(db.prepare('PRAGMA journal_mode').get().journal_mode);
    db.exec('PRAGMA synchronous=OFF');
    db.exec('PRAGMA journal_mode=MEMORY');
    db.exec('PRAGMA cache_size=-131072');
    const fixtureLoad = { strategy: 'benchmark-local synthetic fixture load only', journalModeBefore, journalModeDuring: String(db.prepare('PRAGMA journal_mode').get().journal_mode), synchronousDuring: Number(db.prepare('PRAGMA synchronous').get().synchronous), cacheSizeKiB: 131072 };
    log('seeding synthetic 1x simple tables (fixture-only journal_mode=' + fixtureLoad.journalModeDuring + ', synchronous=OFF)');
    // Controls materialize the same synthetic text bytes that l0_objects registers, so
    // backup.create can produce and verify a truly self-contained snapshot. This writes
    // only under the freshly created probe tempDir; the row/file hashes stay identical.
    const materializeL0 = opts.probeMaterializeL0 !== false;
    const simpleTables = seedSimpleTables(db, counts, materializeL0 ? tempDir : null);
    log('seeding synthetic 1x graph with fast fixture seeder (L0 payload materialized=' + simpleTables.materialized + ')');
    const seedStart = performance.now();
    const seed = seedGraphFast(db, counts, opts.seedBatch, (label, done, total) => log('seed ' + label + ' ' + done + '/' + total), opts.seedCheckpointBatches, false);
    const seedMs = round(performance.now() - seedStart);
    db.exec('PRAGMA synchronous=FULL');
    db.exec('PRAGMA journal_mode=WAL');
    fixtureLoad.restoredJournalMode = String(db.prepare('PRAGMA journal_mode').get().journal_mode); fixtureLoad.restoredSynchronous = Number(db.prepare('PRAGMA synchronous').get().synchronous);
    const checkpointTruncate = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all(); fixtureLoad.restoreCheckpoint = checkpointTruncate;
    return { counts, seed, seedMs, checkpointTruncate, fixtureLoad, simpleTables };
  } finally { try { db.close(); } catch (e) { /* ignore */ } }
}
function probeCleanup(evidence, tempDir, opts) {
  if (opts.keepTemp) { evidence.cleanup = { removed: false, kept: true, tempDir }; return; }
  try {
    fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 });
    const removed = !fs.existsSync(tempDir);
    evidence.cleanup = { removed, tempDir };
    if (!removed) evidence.valid = false;
  } catch (err) { evidence.cleanup = { removed: false, tempDir, error: String(err && err.message || err) }; evidence.valid = false; }
}
async function runSaturationProbe(opts) {
  const startedAt = Date.now(); const startedPerf = performance.now(); const phasesMs = {}; let markAt = performance.now();
  const mark = (label) => { const now = performance.now(); phasesMs[label] = round(now - markAt); markAt = now; };
  const log = (msg) => process.stderr.write('[m1-bench controls-saturation +' + ((performance.now() - startedPerf) / 1000).toFixed(1) + 's] ' + msg + '\n');
  const queueLimit = opts.probeQueueLimit === undefined ? 8 : opts.probeQueueLimit;
  const attempts = opts.probeAttempts === undefined ? 20 : opts.probeAttempts;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m1bench-saturation-'));
  const evidence = { tool: 'm1-benchmark-controls', toolVersion: TOOL_VERSION, kind: 'queue-saturation', label: opts.label || 'saturation-1x', options: { ...opts, out: undefined }, environment: probeEnvironment(startedAt), valid: false, tempDir, cleanup: null, phasesMs };
  let actor = null; let readIndex = null;
  try {
    const seeded = seedProbeFixture(tempDir, opts, log); mark('seed');
    evidence.seed = { seedMode: 'fast', counts: seeded.counts, seedGraphMs: seeded.seedMs, themeNodes: seeded.seed.themeCount, atomicNodes: seeded.seed.atomicCount, checkpointTruncate: seeded.checkpointTruncate, pagesMaterialized: seeded.simpleTables.materialized, l0Payloads: seeded.simpleTables.pages, l0PayloadNote: 'controls materialize real synthetic L0 text files under tempDir for self-contained backup verification' };
    const failures = []; actor = await openProbeActor(tempDir, queueLimit, failures); evidence.actorOpenFailures = failures; mark('actorOpen');
    readIndex = openReadIndex(tempDir); mark('readIndexOpen');
    const dbRead = readIndex._connection; evidence.dbPragmasReadOrdered = collectDbPragmas(dbRead); evidence.seedCounts = readCounts(dbRead); evidence.pageSize = Number(dbRead.prepare('PRAGMA page_size').get().page_size);
    const inputs = buildWriteNodeInputs('saturation', attempts);
    const entries = inputs.map((input, k) => ({ k, input, enqueueAtMs: 0, settleAtMs: null, status: 'pending', code: null, message: null, result: null }));
    log('submitting ' + attempts + ' synchronous putNode requests with queueLimit=' + queueLimit);
    const t0 = performance.now();
    const promises = entries.map((e) => {
      e.enqueueAtMs = round(performance.now() - t0); let p;
      try { p = actor.putNode(e.input); }
      catch (err) { e.settleAtMs = round(performance.now() - t0); e.status = 'rejected'; e.code = err && err.code || null; e.message = String(err && err.message || err); return Promise.resolve(); }
      return Promise.resolve(p).then((r) => { e.settleAtMs = round(performance.now() - t0); e.status = 'fulfilled'; e.result = r; }, (err) => { e.settleAtMs = round(performance.now() - t0); e.status = 'rejected'; e.code = err && err.code || null; e.message = String(err && err.message || err); });
    });
    await Promise.all(promises); mark('submitAndSettle');
    const accepted = entries.filter((e) => e.status === 'fulfilled'); const rejected = entries.filter((e) => e.status === 'rejected'); const manifest = []; const invalidDetails = []; let verified = 0;
    for (const e of entries) {
      const detail = { k: e.k, status: e.status, enqueueAtMs: e.enqueueAtMs, settleAtMs: e.settleAtMs, code: e.code, message: e.message };
      if (e.status === 'fulfilled') {
        let got = null; let err = null;
        try { got = readIndex.withSnapshot((view) => view.gam.getNode(e.result.nodeId)); err = verifyNodeReadBack(e.input, e.result, got); if (!err && (e.result.created !== true || e.result.idempotent !== false || e.result.version !== 1)) err = 'unexpected putNode result flags: ' + JSON.stringify({ created: e.result.created, idempotent: e.result.idempotent, version: e.result.version }); }
        catch (ex) { err = String(ex && ex.stack || ex); }
        detail.verified = !err; detail.nodeId = e.result.nodeId; detail.version = e.result.version; detail.hash = got ? hashResult(got) : null;
        if (err) { detail.verifyError = err; invalidDetails.push({ k: e.k, error: err }); } else { verified++; manifest.push({ nodeId: e.result.nodeId, version: 1, expectedHash: detail.hash }); }
      }
      entries[e.k] = detail;
    }
    const expected = { accepted: queueLimit + 1, rejected: Math.max(0, attempts - (queueLimit + 1)), note: 'the queue limit counts waiting requests; one additional request may be in flight' };
    evidence.expected = expected; evidence.results = { attempted: attempts, acceptedCount: accepted.length, rejectedCount: rejected.length, verifiedAccepted: verified, invalidDetails, details: entries, manifest }; mark('verifyAccepted');
    const statsAfterDrain = await actor.stats(); evidence.statsAfterDrain = statsAfterDrain;
    const extraInput = buildWriteNodeInputs('saturation-after-drain', 1)[0]; let extra = { ok: false, error: null, nodeId: null, hash: null };
    try { const res = await actor.putNode(extraInput); const got = readIndex.withSnapshot((view) => view.gam.getNode(res.nodeId)); const err = verifyNodeReadBack(extraInput, res, got); extra = { ok: !err, error: err || null, nodeId: res.nodeId, hash: got ? hashResult(got) : null }; }
    catch (err) { extra = { ok: false, error: String(err && err.stack || err), nodeId: null, hash: null }; }
    const statsFinal = await actor.stats(); evidence.postDrain = { extraWrite: extra, statsAfterExtraWrite: statsFinal }; mark('postDrain');
    evidence.checks = {
      countsMatch: accepted.length === expected.accepted && rejected.length === expected.rejected,
      allRejectedBusyQueueFull: rejected.length > 0 && rejected.every((e) => e.code === 'STORE_BUSY_QUEUE_FULL'),
      acceptedAllVerified: accepted.length > 0 && verified === accepted.length,
      queueDrained: statsAfterDrain.queueDepth === 0 && statsAfterDrain.inflight === null && statsAfterDrain.state === 'ready',
      extraWriteAfterDrainOk: extra.ok === true,
      finalQueueEmpty: statsFinal.queueDepth === 0 && statsFinal.inflight === null && statsFinal.state === 'ready',
    };
    evidence.valid = Object.values(evidence.checks).every(Boolean); evidence.durationMs = Date.now() - startedAt; evidence.finishedAt = new Date().toISOString();
    return evidence;
  } catch (err) { evidence.error = String(err && err.stack || err); throw Object.assign(err instanceof Error ? err : new Error(String(err)), { evidence }); }
  finally { try { if (actor) await actor.close(); } catch (e) { /* ignore */ } try { if (readIndex) readIndex.close(); } catch (e) { /* ignore */ } probeCleanup(evidence, tempDir, opts); evidence.phasesMs = phasesMs; }
}
function summarizeProbeJob(rec) {
  let resultKeys = null; let resultText = null; let truncated = false;
  if (rec.result !== undefined && rec.result !== null) { try { resultKeys = rec.result && typeof rec.result === 'object' ? Object.keys(rec.result) : null; const text = JSON.stringify(rec.result); if (text && text.length > 5000) { resultText = text.slice(0, 5000) + '...[truncated]'; truncated = true; } else resultText = text; } catch (e) { resultText = String(rec.result); } }
  return { op: rec.op, payload: rec.payload, status: rec.status, code: rec.code || null, error: rec.error || null, resultKeys, resultText, resultTruncated: truncated, offlineVerification: rec.verification || null };
}
async function runMaintenanceAb(opts) {
  const startedAt = Date.now(); const startedPerf = performance.now(); const phasesMs = {}; let markAt = performance.now();
  const mark = (label) => { const now = performance.now(); phasesMs[label] = round(now - markAt); markAt = now; };
  const log = (msg) => process.stderr.write('[m1-bench controls-maintenance-ab +' + ((performance.now() - startedPerf) / 1000).toFixed(1) + 's] ' + msg + '\n');
  const samples = opts.probeSamples === undefined ? 120 : opts.probeSamples; const warmup = opts.probeWarmup === undefined ? 20 : opts.probeWarmup;
  const backups = opts.probeBackups === undefined ? 3 : opts.probeBackups; const checkpoints = opts.probeCheckpoints === undefined ? 4 : opts.probeCheckpoints;
  const warmWrites = opts.probeWarmupWrites === undefined ? 20 : opts.probeWarmupWrites;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m1bench-maintenance-ab-'));
  const evidence = { tool: 'm1-benchmark-controls', toolVersion: TOOL_VERSION, kind: 'maintenance-ab', label: opts.label || 'maintenance-ab-1x', options: { ...opts, out: undefined }, environment: probeEnvironment(startedAt), valid: false, tempDir, cleanup: null, phasesMs };
  let actor = null; let readIndex = null;
  try {
    const seeded = seedProbeFixture(tempDir, opts, log); mark('seed');
    evidence.seed = { seedMode: 'fast', counts: seeded.counts, seedGraphMs: seeded.seedMs, themeNodes: seeded.seed.themeCount, atomicNodes: seeded.seed.atomicCount, checkpointTruncate: seeded.checkpointTruncate, pagesMaterialized: seeded.simpleTables.materialized, l0Payloads: seeded.simpleTables.pages, l0PayloadNote: 'controls materialize real synthetic L0 text files under tempDir for self-contained backup verification' };
    const failures = []; actor = await openProbeActor(tempDir, opts.queueLimit, failures); evidence.actorOpenFailures = failures; mark('actorOpen');
    readIndex = openReadIndex(tempDir); mark('readIndexOpen'); const dbRead = readIndex._connection;
    evidence.dbPragmasReadOrdered = collectDbPragmas(dbRead); evidence.seedCounts = readCounts(dbRead); evidence.pageSize = Number(dbRead.prepare('PRAGMA page_size').get().page_size);
    const targets = buildTargets(dbRead); evidence.targets = { nodeTargets: targets.nodeTargets, edgeTargets: targets.edgeTargets, outgoingTargets: targets.outgoingTargets, incomingTargets: targets.incomingTargets, experienceTargets: targets.experienceTargets, skillTarget: targets.skillTarget };
    const coreDefs = buildReadDefs(targets).filter((def) => def.core);
    evidence.readConfig = { warmupSamples: warmup, measuredSamples: samples, queries: coreDefs.map((def) => def.name), sampling: 'same readIndex.withSnapshot + sha256(canonicalJson(result)) warmup-reference validation as runScale', note: 'Exploratory limited A/B probe at 1x only: synchronous measured read loop on main thread while the actor worker executes queued checkpoint/backup maintenance. Not full background-maintenance gate evidence; FTS refresh/rebuild not exercised.' };
    const warm = await runWarmupWrites({ actor, readIndex, dataDir: tempDir, themeIds: seeded.seed.themeIds, count: warmWrites }); mark('warmupWrites');
    evidence.warmupWrites = { ...warm, excludedFromMeasurement: true, purpose: 'create dirty WAL before checkpoint jobs and pre-advance DB identically for A and B' };
    if (!warm.verified) throw new Error('warmup writes verification failed: ' + JSON.stringify(warm.errors));
    evidence.walAfterWarmup = fileSizes(tempDir);
    evidence.baseline = { name: 'A_baseline', reads: {} }; evidence.withMaintenance = { name: 'B_with_background_maintenance', jobsQueued: [], reads: {}, jobs: [] };
    log('phase A baseline reads samples=' + samples);
    for (const def of coreDefs) { const r = measureRead(def, { readIndex, warmup, samples }); evidence.baseline.reads[def.name] = r; log('A ' + def.name + ' p50=' + r.statsMs.p50 + ' p95=' + r.statsMs.p95 + ' p99=' + r.statsMs.p99 + ' valid=' + r.valid); }
    mark('A_baseline');
    const jobs = [];
    const queueJob = (op, payload) => {
      const rec = { op, payload, status: 'pending', result: null, error: null, code: null }; jobs.push(rec); let promise;
      try { promise = actor.request({ op, payload, priority: 'maintenance' }); } catch (err) { promise = Promise.reject(err); }
      Promise.resolve(promise).then((result) => { rec.status = 'fulfilled'; rec.result = result; }, (err) => { rec.status = 'rejected'; rec.error = String(err && err.message || err); rec.code = err && err.code || null; });
      evidence.withMaintenance.jobsQueued.push({ op, payload });
    };
    for (let i = 0; i < checkpoints; i++) queueJob('maintenance.checkpoint', { mode: 'PASSIVE' });
    for (let i = 0; i < backups; i++) queueJob('backup.create', { reason: 'm1-bench-maintenance-ab-' + (i + 1) });
    await new Promise((resolve) => setImmediate(resolve));
    log('queued ' + jobs.length + ' maintenance jobs; phase B reads samples=' + samples); mark('maintenanceQueued');
    const tB = performance.now();
    for (const def of coreDefs) { const r = measureRead(def, { readIndex, warmup, samples }); evidence.withMaintenance.reads[def.name] = r; log('B ' + def.name + ' p50=' + r.statsMs.p50 + ' p95=' + r.statsMs.p95 + ' p99=' + r.statsMs.p99 + ' valid=' + r.valid); }
    evidence.withMaintenance.readWallMs = round(performance.now() - tB); mark('B_withMaintenance');
    await new Promise((resolve) => { const done = () => { if (jobs.every((j) => j.status !== 'pending')) resolve(); else setTimeout(done, 25); }; done(); });
    mark('maintenanceSettled');
    // Independently re-read every snapshot and verify DB hash/integrity/schema/counts and
    // every listed L0 payload file before temp cleanup. A rejected backup cannot pass.
    for (const rec of jobs) {
      if (rec.op !== 'backup.create') continue;
      if (rec.status !== 'fulfilled' || !rec.result || rec.result.ok !== true || typeof rec.result.backupDir !== 'string') { rec.verification = { ok: false, error: 'backup job not fulfilled; verifyBackup not run' }; continue; }
      try {
        const v = verifyBackup(rec.result.backupDir);
        rec.verification = { ok: v.ok === true && v.kind === 'sqlite' && v.integrity === 'ok' && v.foreignKeys === 'ok', kind: v.kind, integrity: v.integrity, foreignKeys: v.foreignKeys, schemaVersion: v.schemaVersion, counts: v.counts, l0Verified: v.l0Verified, fileCount: v.fileCount, totalBytes: v.totalBytes, dbSha256: v.dbSha256 };
      } catch (err) { rec.verification = { ok: false, error: String(err && err.message || err), code: err && err.code || null }; }
    }
    evidence.withMaintenance.jobs = jobs.map(summarizeProbeJob);
    const backupJobs = jobs.filter((j) => j.op === 'backup.create');
    const backupsVerified = backupJobs.every((j) => j.status === 'fulfilled' && j.result && j.result.ok === true && j.verification && j.verification.ok === true);
    const statsAfter = await actor.stats(); const finalCounts = readCounts(dbRead);
    let entries = []; try { entries = fs.readdirSync(tempDir); } catch (e) { /* ignore */ }
    let backupsEntries = []; try { const bdir = path.join(tempDir, 'backups'); if (fs.existsSync(bdir)) backupsEntries = fs.readdirSync(bdir); } catch (e) { /* ignore */ }
    evidence.post = { actorStats: statsAfter, walAfterMaintenance: fileSizes(tempDir), finalCounts, artifacts: { tempDirEntries: entries, backupsDirEntries: backupsEntries } };
    evidence.comparison = {};
    for (const def of coreDefs) { const a = evidence.baseline.reads[def.name].statsMs; const b = evidence.withMaintenance.reads[def.name].statsMs; evidence.comparison[def.name] = { A: a, B: b, deltaP50Ms: round(b.p50 - a.p50), deltaP95Ms: round(b.p95 - a.p95), deltaP99Ms: round(b.p99 - a.p99), deltaP50Pct: a.p50 ? round((b.p50 - a.p50) / a.p50 * 100, 2) : null, deltaP95Pct: a.p95 ? round((b.p95 - a.p95) / a.p95 * 100, 2) : null, deltaP99Pct: a.p99 ? round((b.p99 - a.p99) / a.p99 * 100, 2) : null }; }
    const allReadsValid = [...Object.values(evidence.baseline.reads), ...Object.values(evidence.withMaintenance.reads)].every((r) => r.valid);
    const jobsFulfilled = jobs.length > 0 && jobs.every((j) => j.status === 'fulfilled');
    evidence.checks = { allReadsValid, allMaintenanceJobsFulfilled: jobsFulfilled, backupsVerified, actorReadyAfter: statsAfter.state === 'ready' && statsAfter.queueDepth === 0 && statsAfter.inflight === null };
    evidence.valid = Object.values(evidence.checks).every(Boolean); evidence.durationMs = Date.now() - startedAt; evidence.finishedAt = new Date().toISOString();
    return evidence;
  } catch (err) { evidence.error = String(err && err.stack || err); throw Object.assign(err instanceof Error ? err : new Error(String(err)), { evidence }); }
  finally { try { if (actor) await actor.close(); } catch (e) { /* ignore */ } try { if (readIndex) readIndex.close(); } catch (e) { /* ignore */ } probeCleanup(evidence, tempDir, opts); evidence.phasesMs = phasesMs; }
}
function summarizeProbeForPrint(ev) {
  if (ev.kind === 'queue-saturation') return { tool: ev.tool, kind: ev.kind, label: ev.label, valid: ev.valid, checks: ev.checks, expected: ev.expected, results: ev.results ? { attempted: ev.results.attempted, acceptedCount: ev.results.acceptedCount, rejectedCount: ev.results.rejectedCount, verifiedAccepted: ev.results.verifiedAccepted, invalidDetails: ev.results.invalidDetails, codes: ev.results.details.map((d) => ({ k: d.k, status: d.status, code: d.code, enqueueAtMs: d.enqueueAtMs, settleAtMs: d.settleAtMs })) } : null, statsAfterDrain: ev.statsAfterDrain, postDrain: ev.postDrain, phasesMs: ev.phasesMs, durationMs: ev.durationMs, cleanup: ev.cleanup, error: ev.error };
  const brief = (r) => ({ p50: r.statsMs.p50, p95: r.statsMs.p95, p99: r.statsMs.p99, valid: r.valid });
  const baseline = {}; for (const [k, r] of Object.entries(ev.baseline?.reads || {})) baseline[k] = brief(r);
  const withMaint = {}; for (const [k, r] of Object.entries(ev.withMaintenance?.reads || {})) withMaint[k] = brief(r);
  return { tool: ev.tool, kind: ev.kind, label: ev.label, valid: ev.valid, checks: ev.checks, comparison: Object.fromEntries(Object.entries(ev.comparison || {}).map(([k, v]) => [k, { A_p50: v.A.p50, A_p95: v.A.p95, A_p99: v.A.p99, B_p50: v.B.p50, B_p95: v.B.p95, B_p99: v.B.p99, deltaP95Pct: v.deltaP95Pct }])), jobs: (ev.withMaintenance?.jobs || []).map((j) => ({ op: j.op, payload: j.payload, status: j.status, code: j.code, error: j.error, resultKeys: j.resultKeys, offlineVerification: j.offlineVerification ? { ok: j.offlineVerification.ok, l0Verified: j.offlineVerification.l0Verified, fileCount: j.offlineVerification.fileCount, integrity: j.offlineVerification.integrity, error: j.offlineVerification.error } : null })), post: ev.post ? { actorStats: ev.post.actorStats, walAfterMaintenance: ev.post.walAfterMaintenance, finalCounts: ev.post.finalCounts, artifacts: ev.post.artifacts } : null, phasesMs: ev.phasesMs, durationMs: ev.durationMs, cleanup: ev.cleanup, error: ev.error };
}

function runVerifyManifest(manifestPath) {
  const out = { mode: 'restart-verify', ok: false, checkedNodes: 0, checkedEdges: 0, errors: [] };
  let readIndex = null;
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    out.dataDir = manifest.dataDir;
    readIndex = openReadIndex(manifest.dataDir);
    out.status = readIndex.status();
    out.processVersion = process.version; out.sqliteVersion = probeRuntimeCapabilities().sqliteVersion;
    out.counts = readCounts(readIndex._connection);
    for (const [k, v] of Object.entries(manifest.expectedCounts || {})) { if (out.counts[k] !== v) out.errors.push('count mismatch ' + k + ': got ' + out.counts[k] + ', expected ' + v); }
    if (out.status && out.status.asOfSeq !== out.counts.changeFeedSeq) out.errors.push('status.asOfSeq mismatch: ' + out.status.asOfSeq + ' vs ' + out.counts.changeFeedSeq);
    readIndex.withSnapshot((view) => {
      for (const item of manifest.nodes || []) {
        const got = view.gam.getNode(item.nodeId);
        if (!got) { out.errors.push('missing node ' + item.nodeId); continue; }
        const h = hashResult(got); if (h !== item.expectedHash) out.errors.push('node hash mismatch ' + item.nodeId); else out.checkedNodes++;
      }
      for (const item of manifest.edges || []) {
        const got = view.gam.getEdge(item.edgeId);
        if (!got) { out.errors.push('missing edge ' + item.edgeId); continue; }
        const h = hashResult(got); if (h !== item.expectedHash) out.errors.push('edge hash mismatch ' + item.edgeId); else out.checkedEdges++;
      }
    });
    out.expectedNodes = (manifest.nodes || []).length; out.expectedEdges = (manifest.edges || []).length;
    out.ok = out.errors.length === 0 && out.checkedNodes === out.expectedNodes && out.checkedEdges === out.expectedEdges && out.expectedNodes + out.expectedEdges > 0;
  } catch (err) { out.error = String(err && err.stack || err); out.ok = false; }
  finally { try { if (readIndex) readIndex.close(); } catch (e) { /* ignore */ } }
  return out;
}

async function runScale(opts) {
  const scale = Number(opts.scale);
  if (![1, 10, 100].includes(scale)) throw new Error('--scale must be 1, 10 or 100 (got ' + opts.scale + ')');
  const startedAt = Date.now(); const startedPerf = performance.now();
  const phasesMs = {}; let markAt = performance.now();
  const mark = (label) => { const now = performance.now(); phasesMs[label] = round(now - markAt); markAt = now; };
  const log = (msg) => process.stderr.write('[m1-bench ' + (opts.label || scale + 'x') + ' +' + ((performance.now() - startedPerf) / 1000).toFixed(1) + 's] ' + msg + '\n');
  const probe = probeRuntimeCapabilities();
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-engram-m1bench-' + scale + 'x-'));
  const evidence = {
    tool: 'm1-benchmark', toolVersion: TOOL_VERSION, label: opts.label || ('synthetic-' + scale + 'x'), scale, baseCounts: BASE, baseEpochMs: BASE_EPOCH_MS,
    options: { ...opts, out: undefined },
    environment: { platform: process.platform, arch: process.arch, osRelease: os.release(), osVersion: os.version ? os.version() : null, node: process.version, processVersions: { node: process.versions.node, v8: process.versions.v8, sqlite: process.versions.sqlite || null }, sqliteVersion: probe.sqliteVersion, sqliteFromNode: probe.nodeSqlite, probe, cpuModel: (os.cpus()[0] || {}).model || null, cpuCount: os.cpus().length, totalMemoryBytes: os.totalmem(), freeMemoryBytes: os.freemem(), loadavg: os.loadavg ? os.loadavg() : null, tmpdir: os.tmpdir(), cwd: process.cwd(), pid: process.pid, startedAt: new Date().toISOString() },
    valid: false, tempDir, cleanup: null, phasesMs, fullVerify: null, reads: {}, writes: { warmup: null, sequential: {}, burst: {} },
  };
  let readIndex = null; let actor = null; let db = null;
  try {
    log('seeding synthetic fixture in ' + tempDir);
    const dbPath = primaryDbPath(tempDir);
    db = openWriterConnection(dbPath);
    // Seeding speed-up only: reuse compiled statements on the seed connection. Production
    // applyGamPutNode/applyGamLinkPointer call db.prepare(sql) repeatedly; caching the same
    // StatementSync objects avoids recompiling SQL for ~1.3M synthetic seed operations while
    // keeping the exact production write logic, hashes and transactions. The actor uses a
    // separate, unpatched connection opened by openWriteActor.
    { const rawPrepare = db.prepare.bind(db); const seedStmtCache = new Map(); db.prepare = (sql) => { let stmt = seedStmtCache.get(sql); if (!stmt) { stmt = rawPrepare(sql); seedStmtCache.set(sql, stmt); } return stmt; }; }
    migrateDatabase(db, { appliedBy: 'm1-benchmark-seed' });
    const schemaVersion = readSchemaVersion(db);
    writeStoreStateAtomic(tempDir, { v: 1, backend: 'sqlite', db: 'engram.sqlite3', generation: 'm1bench-' + scale + 'x-' + startedAt, schemaVersion, activatedAt: iso(BASE_EPOCH_MS) });
    const counts = { scale, versions: BASE.versions * scale, currentNodes: BASE.currentNodes * scale, edges: BASE.edges * scale, experiences: BASE.experiences * scale, skills: BASE.skills * scale, pages: BASE.pages * scale };
    evidence.expectedSeedCounts = counts;
    const useFastSeed = opts.seedMode === 'fast';
    if (!['fast', 'apply'].includes(opts.seedMode)) throw new Error('--seed-mode must be fast or apply');
    // Benchmark-local fixture loading only: generating ~1.3M synthetic scratch rows through
    // WAL would write ~160GB of WAL. The scratch DB is newly created under os.tmpdir and has
    // no durability requirement yet. Load rows with an in-memory rollback journal, then
    // restore WAL + synchronous=FULL and checkpoint before ANY product read/write connection
    // is opened. Per-row canonical rows/hashes/clocks and gam.verify() fidelity are unchanged;
    // all measured reads/writes use product connections with normal durability.
    let fixtureLoad = null;
    if (useFastSeed) {
      const journalModeBefore = String(db.prepare('PRAGMA journal_mode').get().journal_mode);
      db.exec('PRAGMA synchronous=OFF');
      db.exec('PRAGMA journal_mode=MEMORY');
      db.exec('PRAGMA cache_size=-131072');
      fixtureLoad = { strategy: 'fixture-only load: temporary MEMORY rollback journal + synchronous=OFF + 128MiB cache; restored to WAL + synchronous=FULL before actor/readIndex open', journalModeBefore, journalModeDuring: String(db.prepare('PRAGMA journal_mode').get().journal_mode), synchronousDuring: Number(db.prepare('PRAGMA synchronous').get().synchronous), cacheSizeKiB: 131072, restoredJournalMode: null, restoredSynchronous: null, restoreCheckpoint: null };
      log('fast fixture loader mode: journal_mode=' + fixtureLoad.journalModeDuring + ' synchronous=' + fixtureLoad.synchronousDuring + ' (synthetic scratch only; actor later uses WAL/FULL)');
    }
    evidence.seed = { seedBatchCommits: opts.seedBatch, seedMode: opts.seedMode, simpleTables: 'direct prepared inserts in explicit IMMEDIATE transactions', graph: useFastSeed ? 'fast synthetic-fixture seeder: direct prepared inserts mirroring applyGamPutNode/applyGamLinkPointer rows, canonical JSON and hash chains; fidelity checked by counts and gam.verify() at 1x; actor path untouched' : 'production applyGamPutNode/applyGamLinkPointer in explicit IMMEDIATE transactions', seedCheckpointBatches: useFastSeed ? opts.seedCheckpointBatches : null, pagesMaterialized: false, pagesNote: 'l0_objects rows only; page payload files are not materialized (L0 payload I/O is outside this SQLite hot-read baseline)' };
    evidence.seed.fixtureLoad = fixtureLoad;
    seedSimpleTables(db, counts); mark('seedSimpleTables'); log('simple tables seeded');
    const seedStart = performance.now();
    const seed = useFastSeed ? seedGraphFast(db, counts, opts.seedBatch, (label, done, total) => log('seed ' + label + ' ' + done + '/' + total), opts.seedCheckpointBatches, false) : seedGraph(db, counts, opts.seedBatch, (label, done, total) => log('seed ' + label + ' ' + done + '/' + total));
    evidence.seed.seedGraphMs = round(performance.now() - seedStart); mark('seedGraph');
    evidence.seed.duplicateEdgeAttemptsRetried = seed.duplicateRetries; evidence.seed.themeNodes = seed.themeCount; evidence.seed.atomicNodes = seed.atomicCount; evidence.seed.extraVersions = seed.extraVersions;
    evidence.seed.checkpointsDuringSeed = seed.checkpointsDuringSeed === undefined ? null : seed.checkpointsDuringSeed;
    if (useFastSeed) {
      db.exec('PRAGMA synchronous=FULL');
      db.exec('PRAGMA journal_mode=WAL');
      fixtureLoad.restoredJournalMode = String(db.prepare('PRAGMA journal_mode').get().journal_mode); fixtureLoad.restoredSynchronous = Number(db.prepare('PRAGMA synchronous').get().synchronous);
      fixtureLoad.restoreCheckpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all();
      if (fixtureLoad.restoredJournalMode !== 'wal' || fixtureLoad.restoredSynchronous !== 2) throw new Error('fixture loader failed to restore WAL + FULL: ' + JSON.stringify(fixtureLoad));
      log('fixture loader restored journal_mode=' + fixtureLoad.restoredJournalMode + ' synchronous=' + fixtureLoad.restoredSynchronous);
    }
    const seedCkptRows = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all();
    db.close(); db = null; mark('seedClose'); log('seed checkpoint/close done; opening actor');
    evidence.seed.checkpointTruncate = seedCkptRows;
    // The persistence modules may be edited concurrently in this shared worktree. A
    // worker that starts during a non-atomic external edit can reject with SyntaxError;
    // retry only transient startup parse/module errors and record every attempt.
    const actorOpenFailures = [];
    for (let attempt = 1; ; attempt++) {
      try { actor = await openWriteActor({ dataDir: tempDir, actor: 'system', actorId: 'm1-benchmark', queueLimit: opts.queueLimit }); break; }
      catch (err) {
        const transient = err && (err.name === 'SyntaxError' || err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'ACTOR_DEAD');
        if (!transient || attempt >= 8) throw err;
        actorOpenFailures.push(String(err.message || err)); log('transient actor startup failure attempt ' + attempt + ': ' + String(err.message || err) + '; retrying');
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    evidence.actorOpenFailures = actorOpenFailures;
    evidence.actor = { queueLimit: opts.queueLimit, stats: await actor.stats() }; mark('actorOpen');
    evidence.baselineCheckpoint = await checkpointRecorded(actor, tempDir, 'TRUNCATE', 'baseline');
    readIndex = openReadIndex(tempDir); evidence.readIndexStatus = readIndex.status(); mark('readIndexOpen');
    const dbRead = readIndex._connection;
    evidence.dbPragmasReadOrdered = collectDbPragmas(dbRead);
    const pageSize = Number(dbRead.prepare('PRAGMA page_size').get().page_size); evidence.pageSize = pageSize;
    const seedCounts = readCounts(dbRead); evidence.seedCounts = seedCounts;
    const countChecks = [
      ['versions', seedCounts.versions, counts.versions], ['currentNodes', seedCounts.currentNodes, counts.currentNodes], ['edges', seedCounts.edges, counts.edges], ['experiences', seedCounts.experiences, counts.experiences], ['skills', seedCounts.skills, counts.skills], ['pages', seedCounts.pages, counts.pages], ['themes', seedCounts.themes, seed.themeCount], ['atomics', seedCounts.atomics, seed.atomicCount],
    ];
    evidence.seedCountChecks = countChecks.map(([name, actual, expected]) => ({ name, actual, expected, ok: actual === expected }));
    if (evidence.seedCountChecks.some((c) => !c.ok)) throw new Error('seed count mismatch: ' + JSON.stringify(evidence.seedCountChecks.filter((c) => !c.ok)));
    evidence.seedWallSizesAfterClose = fileSizes(tempDir);
    const runFullVerify = opts.fullVerify === null ? scale <= 1 : Boolean(opts.fullVerify);
    if (runFullVerify) { log('running full gam.verify() on seeded DB'); const v = readIndex.withSnapshot((view) => view.gam.verify()); evidence.fullVerify = { ran: true, ok: v.ok === true, nodes: v.nodes, edges: v.edges, errorCount: Array.isArray(v.errors) ? v.errors.length : null, errorsSample: Array.isArray(v.errors) ? v.errors.slice(0, 5) : [] }; log('full verify ok=' + evidence.fullVerify.ok); }
    else evidence.fullVerify = { ran: false, reason: 'skipped by default for scale>1; pass --full-verify to run' };
    mark('fullVerify');
    const targets = buildTargets(dbRead);
    evidence.targets = { nodeTargets: targets.nodeTargets, edgeTargets: targets.edgeTargets, outgoingTargets: targets.outgoingTargets, incomingTargets: targets.incomingTargets, experienceTargets: targets.experienceTargets, skillTarget: targets.skillTarget };
    evidence.indexes = collectIndexes(dbRead);
    evidence.queryPlans = collectQueryPlans(dbRead);
    evidence.queryPlansNote = 'Captured from the benchmark read-only connection, on the seeded database (no ANALYZE was run by the benchmark). SQL strings mirror the current persistence read repository at run time; only used as diagnostic evidence.';
    evidence.readConfig = { warmupSamples: opts.warmupReads, measuredSamples: opts.readSamples, sampling: 'round-robin over targets; each sample is one readIndex.withSnapshot (BEGIN DEFERRED + waterline MAX(seq) + query + ROLLBACK)', hashCheck: 'sha256(canonicalJson(result)) compared with warmup reference for the same target, same round', warmupExcluded: true };
    const ALL_AUX_READS = new Set(['outgoing_role', 'incoming_kind', 'unknownResolved', 'unresolved_page', 'experiences_get_meta', 'skills_get_meta']);
    const readDefs = buildReadDefs(targets).filter((def) => !(opts.skipAux && ALL_AUX_READS.has(def.name)));
    evidence.readConfig.skippedAux = opts.skipAux === true; evidence.readConfig.measuredTargets = readDefs.map((def) => def.name);
    for (const def of readDefs) { const r = measureRead(def, { readIndex, warmup: opts.warmupReads, samples: opts.readSamples }); evidence.reads[def.name] = r; log('read ' + def.name + ' p50=' + r.statsMs.p50 + 'ms p95=' + r.statsMs.p95 + 'ms p99=' + r.statsMs.p99 + 'ms valid=' + r.valid); }
    mark('reads');
    const warm = await runWarmupWrites({ actor, readIndex, dataDir: tempDir, themeIds: seed.themeIds, count: DEFAULTS.warmupWrites }); mark('warmupWrites');
    const warmCkpt = await checkpointRecorded(actor, tempDir, 'TRUNCATE', 'after-warmup');
    evidence.writes.warmup = { ...warm, excludedFromMeasurement: true, checkpointTruncate: warmCkpt }; log('warmup writes done verified=' + warm.verified);
    log('sequential putNode rounds=' + opts.writeRounds);
    const seqNodeInputs = buildWriteNodeInputs('seq', opts.writeRounds);
    const seqNode = await runSequentialWrites({ kind: 'node', actor, readIndex, dataDir: tempDir, inputs: seqNodeInputs, pageSize }); seqNode.autoCheckpointAfter = (await actor.stats()).autoCheckpoint; evidence.writes.sequential.putNode = seqNode; log('sequential putNode p95=' + seqNode.statsMs.p95 + 'ms rawWalB/write=' + seqNode.walGeneratedBytesPerWrite + ' WA(input)=' + seqNode.writeAmpGeneratedOverInput + ' WA(record)=' + seqNode.writeAmpGeneratedOverRecord + ' auto=' + JSON.stringify(seqNode.autoCheckpointAfter && seqNode.autoCheckpointAfter.lastAuto) + ' valid=' + seqNode.valid); mark('sequentialPutNode');
    log('sequential linkPointer rounds=' + opts.writeRounds);
    const seqEdgeInputs = buildWriteEdgeInputs('seq', seqNode.manifest, seed.themeIds);
    const seqEdge = await runSequentialWrites({ kind: 'edge', actor, readIndex, dataDir: tempDir, inputs: seqEdgeInputs, pageSize }); seqEdge.autoCheckpointAfter = (await actor.stats()).autoCheckpoint; evidence.writes.sequential.linkPointer = seqEdge; log('sequential linkPointer p95=' + seqEdge.statsMs.p95 + 'ms rawWalB/write=' + seqEdge.walGeneratedBytesPerWrite + ' WA(input)=' + seqEdge.writeAmpGeneratedOverInput + ' WA(record)=' + seqEdge.writeAmpGeneratedOverRecord + ' auto=' + JSON.stringify(seqEdge.autoCheckpointAfter && seqEdge.autoCheckpointAfter.lastAuto) + ' valid=' + seqEdge.valid); mark('sequentialLinkPointer');
    log('burst putNode concurrency=' + opts.burstWrites);
    const burstNodeInputs = buildWriteNodeInputs('burst', opts.burstWrites);
    const burstNode = await runBurst({ kind: 'node', actor, readIndex, dataDir: tempDir, inputs: burstNodeInputs, pageSize, queueLimit: opts.queueLimit }); burstNode.autoCheckpointAfter = (await actor.stats()).autoCheckpoint; evidence.writes.burst.putNode = burstNode; log('burst putNode rt p95=' + burstNode.roundtripStatsMs.p95 + 'ms wait p95=' + burstNode.queueWaitStatsMs.p95 + 'ms auto=' + JSON.stringify(burstNode.autoCheckpointAfter && burstNode.autoCheckpointAfter.lastAuto) + ' valid=' + burstNode.valid); mark('burstPutNode');
    log('burst linkPointer concurrency=' + opts.burstWrites);
    const burstEdgeInputs = buildWriteEdgeInputs('burst', burstNode.manifest, seed.themeIds);
    const burstEdge = await runBurst({ kind: 'edge', actor, readIndex, dataDir: tempDir, inputs: burstEdgeInputs, pageSize, queueLimit: opts.queueLimit }); burstEdge.autoCheckpointAfter = (await actor.stats()).autoCheckpoint; evidence.writes.burst.linkPointer = burstEdge; log('burst linkPointer rt p95=' + burstEdge.roundtripStatsMs.p95 + 'ms wait p95=' + burstEdge.queueWaitStatsMs.p95 + 'ms auto=' + JSON.stringify(burstEdge.autoCheckpointAfter && burstEdge.autoCheckpointAfter.lastAuto) + ' valid=' + burstEdge.valid); mark('burstLinkPointer');
    const finalCounts = readCounts(dbRead); evidence.finalCounts = finalCounts; mark('finalCounts');
    const manifest = { dataDir: tempDir, nodes: [...seqNode.manifest, ...burstNode.manifest], edges: [...seqEdge.manifest, ...burstEdge.manifest], expectedCounts: finalCounts };
    const manifestPath = path.join(tempDir, '.bench-verify-manifest.json'); fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const sizesBeforeRestart = fileSizes(tempDir);
    const finalCheckpoint = await checkpointRecorded(actor, tempDir, 'TRUNCATE', 'final-before-restart'); mark('finalCheckpoint');
    const sizesAfterCheckpoint = fileSizes(tempDir);
    if (readIndex) { readIndex.close(); readIndex = null; }
    await actor.close(); actor = null; mark('closeBeforeRestart');
    const sizesAfterClose = fileSizes(tempDir);
    log('spawning fresh-process restart verification for ' + manifest.nodes.length + ' nodes + ' + manifest.edges.length + ' edges');
    let child = null; const childStartupFailures = [];
    for (let attempt = 1; ; attempt++) {
      child = spawnSync(process.execPath, [SCRIPT_PATH, '--verify-manifest', manifestPath], { encoding: 'utf8', timeout: 900000, maxBuffer: 10 * 1024 * 1024 });
      const stderrText = String(child.stderr || '');
      if (child.status === 0 || attempt >= 8) break;
      // The fresh-process verifier can also hit a transient external edit while importing modules.
      if (!/SyntaxError|ERR_MODULE_NOT_FOUND|ERR_UNKNOWN_BUILTIN_MODULE/.test(stderrText)) break;
      childStartupFailures.push(stderrText.slice(0, 500)); log('transient restart verifier startup failure attempt ' + attempt + '; retrying');
      spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { timeout: 5000 });
    }
    const outLines = String(child.stdout || '').trim().split(/\r?\n/).filter(Boolean); let parsed = null; try { parsed = JSON.parse(outLines[outLines.length - 1]); } catch (e) { parsed = null; }
    const childOk = child.status === 0 && parsed && parsed.ok === true;
    evidence.restart = { ok: childOk, childExit: child.status, childSignal: child.signal, childStartupFailures, childStdout: parsed, rawStdout: parsed ? undefined : String(child.stdout || '').slice(0, 2000), childStderr: String(child.stderr || '').slice(0, 4000), expectedNodes: manifest.nodes.length, expectedEdges: manifest.edges.length, manifest, expectedCounts: finalCounts, sizesBeforeRestart, sizesAfterCheckpoint, sizesAfterClose };
    mark('restartVerify'); log('restart verification ok=' + childOk);
    const readResults = Object.values(evidence.reads); const allReadsValid = readResults.length > 0 && readResults.every((r) => r.valid);
    const ws = evidence.writes; const writeResults = [ws.sequential.putNode, ws.sequential.linkPointer, ws.burst.putNode, ws.burst.linkPointer];
    const allWritesValid = writeResults.every((w) => w && w.valid);
    const fullVerifyOk = !evidence.fullVerify || evidence.fullVerify.ran !== true || evidence.fullVerify.ok === true;
    evidence.valid = Boolean(allReadsValid && allWritesValid && warm.verified && childOk && fullVerifyOk);
    evidence.durationMs = Date.now() - startedAt; evidence.finishedAt = new Date().toISOString(); evidence.wallDurationMs = round(performance.now() - startedPerf);
    return evidence;
  } catch (err) {
    evidence.error = String(err && err.stack || err); evidence.valid = false; evidence.durationMs = Date.now() - startedAt; evidence.phasesMs = phasesMs;
    throw Object.assign((err instanceof Error ? err : new Error(String(err))), { evidence });
  } finally {
    try { if (actor) await actor.close(); } catch (e) { /* cleanup */ }
    try { if (readIndex) readIndex.close(); } catch (e) { /* cleanup */ }
    try { if (db) db.close(); } catch (e) { /* cleanup */ }
    if (!opts.keepTemp) {
      try { fs.rmSync(tempDir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }); evidence.cleanup = { removed: !fs.existsSync(tempDir), tempDir }; if (!evidence.cleanup.removed) evidence.valid = false; }
      catch (e) { evidence.cleanup = { removed: false, tempDir, error: String(e && e.message || e) }; evidence.valid = false; }
    } else evidence.cleanup = { removed: false, kept: true, tempDir };
    evidence.phasesMs = phasesMs;
  }
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); } catch (err) { process.stderr.write(String(err && err.message || err) + '\n'); return 2; }
  if (opts.verifyManifest) { const out = runVerifyManifest(opts.verifyManifest); process.stdout.write(JSON.stringify(out) + '\n'); return out.ok ? 0 : 1; }
  if (opts.probe) {
    let evidence;
    try {
      if (opts.probe === 'saturation') evidence = await runSaturationProbe(opts);
      else if (opts.probe === 'maintenance-ab') evidence = await runMaintenanceAb(opts);
      else throw new Error('--probe must be saturation or maintenance-ab');
    } catch (err) {
      evidence = err && err.evidence ? err.evidence : { valid: false, error: String(err && err.stack || err) };
      if (opts.out) { try { const outPath = path.resolve(opts.out); fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n'); } catch (e) { /* best effort */ } }
      process.stderr.write('[m1-bench controls] FAILED: ' + String(err && err.stack || err) + '\n'); return 1;
    }
    if (opts.out) { const outPath = path.resolve(opts.out); fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n'); }
    process.stdout.write(JSON.stringify(summarizeProbeForPrint(evidence), null, 2) + '\n');
    return evidence.valid ? 0 : 1;
  }
  if (!opts.scale) { process.stderr.write('missing --scale 1|10|100\n'); return 2; }
  let evidence;
  try { evidence = await runScale(opts); }
  catch (err) {
    evidence = err && err.evidence ? err.evidence : { valid: false, error: String(err && err.stack || err) };
    if (opts.out) { try { const outPath = path.resolve(opts.out); fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n'); } catch (e) { /* best effort */ } }
    process.stderr.write('[m1-bench] FAILED: ' + String(err && err.stack || err) + '\n'); return 1;
  }
  if (opts.out) { const outPath = path.resolve(opts.out); fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(evidence, null, 2) + '\n'); }
  process.stdout.write(JSON.stringify(summarizeForPrint(evidence), null, 2) + '\n');
  return evidence.valid ? 0 : 1;
}

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT_PATH);
if (IS_MAIN) {
  main().then((code) => { process.exitCode = code; }).catch((err) => { process.stderr.write(String(err && err.stack || err) + '\n'); process.exitCode = 1; });
}

export { makeNodeInput, seedGraph, summarize, mulberry32, runScale, runVerifyManifest };
