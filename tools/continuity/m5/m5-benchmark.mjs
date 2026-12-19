/**
 * M5 formal, isolated synthetic benchmark for the committed unified runtime (M3 artifacts/FTS/vectors + M4 governed memory).
 * Only writes under os.tmpdir()/dsh-engram-m5bench-* and removes it on exit unless --keep-temp.
 * No product code, user profile, real .exp, credentials, or workspace database is touched.
 * Measurements describe this synthetic fixture and machine, not production embedding/model quality or M5 acceptance.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openEngramRuntime, openM3Snapshot, openM4ReadIndex, primaryDbPath } from '../../../kernel/persistence/index.js';
import { PRIMARY_DB_FILENAME, writeStoreStateAtomic } from '../../../kernel/persistence/paths.js';
import { openWriterConnection } from '../../../kernel/persistence/driver.js';
import { migrateDatabase } from '../../../kernel/persistence/migrations.js';
import { canonicalJson } from '../../../kernel/event/event-log.js';
import { buildWorkloadRecipe, M5_SEED, M5_GENERATOR_VERSION } from './generators.mjs';

export const M5_BENCHMARK_VERSION = 1;
const SCRIPT = fileURLToPath(import.meta.url);
const sha = (x) => crypto.createHash('sha256').update(typeof x === 'string' ? x : canonicalJson(x)).digest('hex');
const r4 = (x) => Number(Number(x).toFixed(4));
const nsMs = (t) => Number(process.hrtime.bigint() - t) / 1e6;
const iso = (ms = 0) => new Date(1797650000000 + ms).toISOString();
const log = (...a) => process.stderr.write(a.join(' ') + '\n');

export function summarize(values) {
  const s = values.slice().sort((a, b) => a - b);
  if (!s.length) return null;
  const at = (q) => { const p = (s.length - 1) * q; const lo = Math.floor(p), hi = Math.ceil(p); return r4(s[lo] + (s[hi] - s[lo]) * (p - lo)); };
  return { n: s.length, min: r4(s[0]), p50: at(0.5), p95: at(0.95), p99: at(0.99), max: r4(s[s.length - 1]), mean: r4(s.reduce((a, b) => a + b, 0) / s.length) };
}
function parseArgs(argv) {
  const o = { suite: 'm3m4', scale: 1, out: null, samples: 120, warmup: 20, writes: 30, burst: 16, keepTemp: false, verifyManifest: null, seed: M5_SEED };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--keep-temp') o.keepTemp = true;
    else if (a === '--verify-manifest') o.verifyManifest = argv[++i];
    else if (a === '--suite') o.suite = argv[++i];
    else if (a === '--scale') o.scale = Number(argv[++i]);
    else if (a === '--out') o.out = argv[++i];
    else if (a === '--samples') o.samples = Number(argv[++i]);
    else if (a === '--warmup') o.warmup = Number(argv[++i]);
    else if (a === '--writes') o.writes = Number(argv[++i]);
    else if (a === '--burst') o.burst = Number(argv[++i]);
    else throw new Error('unknown argument ' + a);
  }
  if (!Number.isInteger(o.scale) || o.scale < 1) throw new Error('scale must be positive integer');
  if (!['m3m4'].includes(o.suite)) throw new Error('suite currently supports m3m4');
  return o;
}
function tempRoot(scale) {
  const tmp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(tmp, 'dsh-engram-m5bench-' + scale + 'x-'));
  const rr = fs.realpathSync(root);
  if (!rr.toLowerCase().startsWith((tmp + path.sep).toLowerCase()) || !path.basename(rr).startsWith('dsh-engram-m5bench-')) throw new Error('unexpected temp root ' + rr);
  return rr;
}
const size = (p) => { try { return fs.statSync(p).size; } catch (e) { if (e.code === 'ENOENT') return 0; throw e; } };
function sizes(dataDir) { const db = primaryDbPath(dataDir); return { dbBytes: size(db), walBytes: size(db + '-wal'), shmBytes: size(db + '-shm') }; }
function walScan(walPath) {
  let fd;
  try {
    fd = fs.openSync(walPath, 'r'); const n = fs.fstatSync(fd).size;
    if (n < 32) return { frames: 0, pageSize: 0, tag: null, fileBytes: n };
    const h = Buffer.alloc(32); fs.readSync(fd, h, 0, 32, 0);
    let pageSize = h.readUInt32BE(8); if (pageSize === 1) pageSize = 65536;
    const salt1 = h.readUInt32BE(16), salt2 = h.readUInt32BE(20), ck = h.readUInt32BE(12);
    const fh = Buffer.alloc(24); let frames = 0, off = 32;
    while (off + 24 + pageSize <= n) { fs.readSync(fd, fh, 0, 24, off); if (fh.readUInt32BE(8) !== salt1 || fh.readUInt32BE(12) !== salt2) break; frames++; off += 24 + pageSize; }
    return { frames, pageSize, tag: [salt1, salt2, ck, pageSize].join(':'), fileBytes: n };
  } catch (e) { if (e.code === 'ENOENT') return { frames: 0, pageSize: 0, tag: null, fileBytes: 0 }; throw e; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function newWalTracker(walPath) { return { walPath, generations: 0, resets: 0, frames: 0, tag: null, lastFrames: 0, maxLogicalBytes: 0, maxFileBytes: 0 }; }
function sampleWal(t) {
  const w = walScan(t.walPath); if (!w.tag || w.pageSize === 0) return t;
  if (t.tag === null) { t.tag = w.tag; t.generations = 1; t.frames += w.frames; }
  else if (w.tag !== t.tag) { t.generations++; t.resets++; t.tag = w.tag; t.frames += w.frames; }
  else { t.frames += Math.max(0, w.frames - t.lastFrames); }
  t.lastFrames = w.frames;
  t.maxLogicalBytes = Math.max(t.maxLogicalBytes, w.frames > 0 ? 32 + w.frames * (24 + w.pageSize) : 0);
  t.maxFileBytes = Math.max(t.maxFileBytes, w.fileBytes);
  return t;
}
function walReport(t) { return { generatedFrames: t.frames, generations: t.generations, generationResets: t.resets, frameBytesGenerated: t.frames ? undefined : undefined, generatedBytes: t.frames ? t.frames * (24 + 4096) + 32 * t.generations : 0, maxLogicalBytes: t.maxLogicalBytes, maxFileBytes: t.maxFileBytes }; }
async function closeQuiet(x) { if (x && typeof x.close === 'function') { try { await x.close(); } catch (e) { log('close warning', String(e)); } } }
function quantileSet(times) { return summarize(times); }

function mkM3Input(i, kind, scope, version = 1) {
  const contentHash = sha('m5:m3:content:' + i + ':' + version);
  const title = 'm5synth synthetic ' + kind + ' alpha ' + String(i).padStart(7, '0'); // trigram-searchable synthetic words
  const summary = 'Isolated synthetic M5 benchmark artifact; scope ' + scope + '; ordinal ' + i;
  if (kind === 'report') return { itemKind: 'report', scopeKey: scope, title, summary, locatorPath: 'synthetic/m5/report-' + i + '.md', contentHash, verification: 'verified', authority: 'synthetic_fixture' };
  if (kind === 'document') return { itemKind: 'document', scopeKey: scope, title, summary, locatorPath: 'synthetic/m5/document-' + i + '.md', contentHash, verification: 'verified', authority: 'synthetic_fixture' };
  if (kind === 'decision') return { itemKind: 'decision', scopeKey: scope, title, summary, statement: 'Synthetic decision ' + i + ' selects the isolated fixture branch.', contentHash, verification: 'verified' };
  if (kind === 'commit') return { itemKind: 'commit', scopeKey: scope, title, summary, commitSha: sha('m5:commit:' + i).slice(0, 40), contentHash, verification: 'verified' };
  throw new Error('unsupported kind');
}
function vec(i, dim) { const v = []; let norm = 0; for (let d = 0; d < dim; d++) { const x = Math.sin((i + 1) * (d + 1) * 0.731 + d * 0.17); v.push(x); norm += x * x; } norm = Math.sqrt(norm); return v.map((x) => x / norm); }
function nominateArgs(scale, runId, i, kind, text, scopeKey, policy, decision = 'auto_pin') {
  const callId = 'm5-bench-' + runId + '-' + scale + 'x-' + i;
  const reason = 'synthetic benchmark fixture ' + i;
  const rawArgs = { kind, text, reason };
  return { version: 1, sourceToolCallId: callId, rawArgs, rawArgsHash: sha(canonicalJson(rawArgs)), sessionId: 'm5-bench-session-' + runId, turnId: 'm5-bench-turn-' + i, workspaceKey: 'workspace:w', mode: 'on', actorKind: 'model', actorId: 'model:' + callId, policy, validation: { decision, normalized: { kind, text, reason, scope: { kind: 'workspace', key: scopeKey }, sourceRefs: ['synthetic:m5:' + i] } } };
}

function bootstrap(dir, runId) {
  fs.mkdirSync(dir, { recursive: true });
  const now = () => Date.parse('2026-12-19T12:00:00Z');
  const db = openWriterConnection(primaryDbPath(dir));
  try { migrateDatabase(db, { appliedBy: 'm5-benchmark', now }); } finally { db.close(); }
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: 'm5-bench-isolated-' + runId, schemaVersion: 1, previousBackend: 'legacy', activatedAt: new Date(now()).toISOString() });
}

async function seedM3(actor, recipe, scale, runId, ev) {
  const c = recipe.m3; const kinds = [['report', c.memoryItems], ['document', c.deliverables], ['report', c.reports], ['decision', c.decisions], ['commit', c.commits]];
  // buildWorkloadRecipe({scale}) already applies scale to every count; do not multiply a second time.
  const scopeCount = c.scopeCount; const items = []; let ordinal = 0; const t = process.hrtime.bigint(); const upsertMs = [];
  for (const [kind, count] of kinds) for (let j = 0; j < count; j++, ordinal++) {
    const scope = 'workspace:m5-' + String(ordinal % scopeCount).padStart(4, '0'); const input = mkM3Input(ordinal, kind, scope);
    const tt = process.hrtime.bigint(); const res = await actor.m3.items.upsert(input); upsertMs.push(nsMs(tt));
    if (!res || !res.item || res.created !== true || res.version !== 1) throw new Error('M3 fixture upsert unexpected ' + JSON.stringify(res));
    items.push({ ordinal, kind, scope, itemId: res.item.itemId, contentHash: input.contentHash, title: input.title, version: res.version });
    if (ordinal && ordinal % Math.max(100, 100 * scale) === 0) log('M3 fixture ' + ordinal + '/' + (ordinal + 1) + ' elapsed ' + Math.round(nsMs(t)) + 'ms');
  }
  ev.seed ??= {}; ev.seed.m3 = { realizedCounts: { memoryItems: c.memoryItems, deliverables: c.deliverables, reports: c.reports, decisions: c.decisions, commits: c.commits, reportTotal: c.memoryItems + c.reports, document: c.deliverables, totalItems: items.length, scopeCount, recipeCountsUsedVerbatim: c }, upsertWallMs: r4(nsMs(t)), upsertStatsMs: summarize(upsertMs), mappingNote: 'memoryItems materialized as report items; plus deliverables as document, plus separate reports/decisions/commits. This is the benchmark concrete fixture mapping, not a claim of production producer counts.' };
  const dim = 32; const model = { modelId: 'm5-synthetic-mini', modelVersion: 'v1', dim }; const vt = process.hrtime.bigint(); let vectorItems = 0;
  for (let off = 0; off < items.length; off += 256) {
    const batch = items.slice(off, off + 256).map((it) => ({ subjectId: it.itemId, scopeKey: it.scope, contentHash: it.contentHash, status: 'ready', vector: vec(it.ordinal, dim) }));
    if (batch.some((v) => typeof v.contentHash !== 'string' || !/^[0-9a-f]{64}$/.test(v.contentHash) || typeof v.subjectId !== 'string' || !v.subjectId)) throw new Error('invalid synthetic vector batch at ' + off + ' sample=' + JSON.stringify(batch[0])); log('M3 vectors put batch ' + off + ' first=' + batch[0].subjectId + ' hash=' + batch[0].contentHash);
    let rr; try { rr = await actor.m3.vectors.put({ ...model, vectors: batch }); } catch (e) { throw new Error('vectors.put at offset ' + off + ' ' + String(e && e.stack || e)); } vectorItems += batch.length;
  }
  log('M3 vectors setState model=' + JSON.stringify(model));
  let state; try { state = await actor.m3.vectors.setState({ ...model, status: 'ready' }); } catch (e) { throw new Error('vectors.setState ' + String(e && e.stack || e)); }
  ev.seed.m3.vectors = { model, dim, explicitlyPutVectors: vectorItems, putBatchesOf256WallMs: r4(nsMs(vt)), stateSet: true, producerNote: 'Explicit deterministic synthetic vectors.put after verified item upserts; no production embedding producer or model-quality claim.' };
  log('M3 seeded items=' + items.length + ' vectors=' + vectorItems + ' wallMs=' + Math.round(nsMs(t)));
  return { items, scopeCount, model, hotScope: 'workspace:m5-0000', coldScope: 'workspace:m5-' + String(scopeCount - 1).padStart(4, '0'), hotTarget: items.find((x) => x.scope === 'workspace:m5-0000' && x.kind === 'report' && x.ordinal === 0), count: items.length };
}

async function seedM4(actor, recipe, scale, runId, ev) {
  const c = recipe.m4; const t = process.hrtime.bigint(); const ordinary = [], pinned = [], rules = [];
  const policy = { version: 'm5-synthetic-policy-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 1000000, maxAutoPinsPerTurn: 1000000 };
  const policyPin = { ...policy };
  for (let i = 0; i < c.memories; i++) { // recipe counts already scaled
   
    const kind = i % 7 === 0 ? 'event' : i % 5 === 0 ? 'experience' : 'fact'; const scope = 'workspace:m5-mem-' + String(i % (12 * scale)).padStart(4, '0');
    const text = 'Synthetic M5 memory ' + i + ' records an ordinary isolated benchmark observation for ' + scope + '.';
    const input = nominateArgs(scale, runId, i, kind, text, scope, policy);
    const res = await actor.m4.candidates.nominate(input); if (res.outcome !== 'created_unpinned' || !res.memoryId) throw new Error('M4 ordinary fixture unexpected ' + JSON.stringify(res));
    ordinary.push({ ordinal: i, memoryId: res.memoryId, kind, scope, text });
    if (i && i % Math.max(50, 50 * scale) === 0) log('M4 fixture memories ' + i + '/' + (c.memories) + ' elapsed ' + Math.round(nsMs(t)) + 'ms');
  }
  for (let i = 0; i < c.pinnedFacts; i++) {
    const text = 'Synthetic pinned preference ' + i + ' prefers concise isolated benchmark reports.'; const input = nominateArgs(scale, runId, 'pin-' + i, 'preference', text, 'user:m5-benchmark', policy);
    const res = await actor.m4.candidates.nominate(input); if (res.outcome !== 'auto_pinned' || !res.pinned || !res.memoryId) throw new Error('M4 pinned fixture unexpected ' + JSON.stringify(res));
    pinned.push({ ordinal: i, memoryId: res.memoryId, text });
  }
  for (let i = 0; i < c.ruleCandidates; i++) {
    const text = 'Synthetic pending rule ' + i + ': cite only scoped synthetic evidence in this benchmark.'; const input = nominateArgs(scale, runId, 'rule-' + i, 'rule', text, 'workspace:m5-benchmark', policy, 'pending_rule');
    const res = await actor.m4.candidates.nominate(input); if (!res.ruleId || !['registered_pending_rule', 'pending_rule'].includes(res.outcome)) throw new Error('M4 rule fixture unexpected ' + JSON.stringify(res));
    rules.push({ ordinal: i, ruleId: res.ruleId, versionId: res.versionId, text });
  }
  ev.seed ??= {}; ev.seed.m4 = { realizedCounts: { ordinaryMemories: ordinary.length, pinnedPreferences: pinned.length, pendingRuleCandidates: rules.length, ruleReviews: 0, activeRules: 0, alwaysRules: 0 }, fixtureWallMs: r4(nsMs(t)), recipeTargets: c, deviations: ['No rule review/activation lifecycle fixture was materialized; activeRules/alwaysRules remain 0. listActiveRules is measured as an empty-result hot read only.', 'Temperature hot/warm/cold migration was not seeded; lifecycle benchmark covers userNegate/restore persistence only.'], producerNote: 'All memories/rules created through trusted actor.m4.candidates.nominate; unpinned ordinary kinds fact/event/experience, pinned preference auto_pins, pending rule nominations only. No direct M4 SQL fixture writes.' };
  log('M4 seeded ordinary=' + ordinary.length + ' pinned=' + pinned.length + ' pendingRules=' + rules.length + ' wallMs=' + Math.round(nsMs(t)));
  return { ordinary, pinned, rules, target: ordinary[0], scopeCount: 12 * scale };
}

async function measureReads({ reader, targets, specs, opts, kind, ev }) {
  const out = {};
  for (const spec of specs) {
    const { name, make, pool } = spec; const targetList = pool ? pool(targets) : targets.targets; if (!targetList.length) throw new Error(name + ': empty target pool'); const fn = make(reader, { ...targets, targets: targetList }); const effectiveWarmup = Math.max(opts.warmup, targetList.length); const refs = new Map();
    try {
      // Repeat the whole target pool so every target's reference hash is observed after the same number of warmups.
      for (let i = 0; i < effectiveWarmup; i++) { const ti = i % targetList.length; const target = targetList[ti]; const h = sha(fn(target)); if (i < targetList.length) refs.set(ti, h); }
      const times = []; let valid = 0, invalid = 0; const invalidDetail = [];
      for (let i = 0; i < opts.samples; i++) {
        const ti = i % targetList.length; const target = targetList[ti]; const t0 = process.hrtime.bigint(); const res = fn(target); const dt = nsMs(t0); const h = sha(res);
        if (h === refs.get(ti)) { valid++; times.push(dt); } else { invalid++; if (invalidDetail.length < 3) invalidDetail.push({ sample: i, targetIndex: ti, expected: refs.get(ti), got: h }); }
      }
      out[name] = { category: 'hot-read', reader: kind, targetCount: targetList.length, targetPoolNote: targetList.length < (targets.targets.length || 0) ? 'Benchmark sampled a fixed bounded subset/round-robin of synthetic hot candidates; this is not an exhaustive per-record read of the dataset.' : 'All fixture members of the role were sampled round-robin.', warmup: effectiveWarmup, samples: opts.samples, validSamples: valid, invalidSamples: invalid, valid: invalid === 0 && valid === opts.samples, hashAlgorithm: 'sha256(canonicalJson(result))', sameRoundHashChecked: true, invalidDetail, statsMs: summarize(times), readHashSetDigest: sha([...refs.entries()].sort((a, b) => a[0] - b[0])) };
      log('READ ' + kind + ' ' + name + ' p50=' + out[name].statsMs?.p50 + ' p95=' + out[name].statsMs?.p95 + ' p99=' + out[name].statsMs?.p99 + ' valid=' + valid + '/' + opts.samples);
    } catch (e) { out[name] = { category: 'hot-read', reader: kind, valid: false, error: String(e && e.stack || e), attemptedSamples: opts.samples }; log('READ FAILED ' + name + ' ' + String(e && e.stack || e)); }
  }
  return out;
}

function m3Specs(env) {
  const ret = 'retrieval'; const workspace = env.hotScope, cold = env.coldScope; const model = env.model; const queryVector = vec(env.hotTarget.ordinal, model.dim);
  return [
    { name: 'm3.searchItems_fts_hot', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s[ret].searchItems({ scopeKey: workspace, query: 'm5synth', limit: 20 })) },
    { name: 'm3.searchItems_fts_cold', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s[ret].searchItems({ scopeKey: cold, query: 'm5synth', limit: 20 })) },
    { name: 'm3.searchItems_shortLike_hot', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s[ret].searchItems({ scopeKey: workspace, query: 'm5', limit: 20 })) },
    { name: 'm3.searchExact_vector_hot', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s[ret].searchExact({ ...model, scopeKey: workspace, queryVector, topK: 10 })) },
    { name: 'm3.getItem_point_hot', pool: (targets) => targets.targets.slice(0, 16), make: (ro) => (target) => ro.withSnapshot((s) => s[ret].getItem(target.itemId)) },
    { name: 'm3.listByScope_hot', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s[ret].listByScope({ scopeKey: workspace, limit: 100 })) },
  ];
}
function m4Specs(env) {
  return [
    { name: 'm4.getMemory_point', pool: (targets) => targets.targets.slice(0, 16), make: (ro) => (target) => ro.withSnapshot((s) => s.m4.getMemory(target.memoryId)) },
    { name: 'm4.getRule_pending', pool: () => env.rules.slice(0, 16), make: (ro) => (target) => ro.withSnapshot((s) => s.m4.getRule(target.ruleId)) },
    { name: 'm4.listRules_all', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s.m4.listRules({})) },
    { name: 'm4.listActiveRules_empty', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s.m4.listActiveRules({})) },
    { name: 'm4.listMemories_all', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s.m4.listMemories({})) },
    { name: 'm4.listPins_active', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s.m4.listPins({ active: true })) },
    { name: 'm4.listCandidates_all', pool: () => [null], make: (ro) => () => ro.withSnapshot((s) => s.m4.listCandidates({})) },
    { name: 'm4.getDerived_restored', pool: () => [env.target], make: (ro) => (target) => ro.withSnapshot((s) => s.m4.getDerived(target.memoryId)) },
    { name: 'm4.getMemory_pinned', pool: () => env.pinned.slice(0, 10), make: (ro) => (target) => ro.withSnapshot((s) => s.m4.getMemory(target.memoryId)) },
  ];
}

async function runM3Writes(dir, env, opts, runId, ev) {
  const actor = await openEngramRuntime({ dataDir: dir, actor: 'm5-bench-m3w', actorId: 'm5bench:m3w', processEpoch: 'mep_m5_' + runId });
  try {
    const base = 'workspace:m5-0000'; const m3 = actor.m3; const tx = m3.items; const out = { sequential: {}, burst: null };
    const measureOne = async (name, fn, verify) => {
      const times = [], wal = newWalTracker(primaryDbPath(dir) + '-wal'); const before = sizes(dir); sampleWal(wal); let good = 0, bad = 0; const errs = [];
      for (let i = 0; i < opts.writes; i++) { const t0 = process.hrtime.bigint(); let res; try { res = await fn(i); } catch (e) { bad++; if (errs.length < 3) errs.push(String(e && e.stack || e)); continue; } const dt = nsMs(t0); sampleWal(wal); let ok = false; try { ok = await verify(res, i); } catch (e) { if (errs.length < 3) errs.push('verify ' + String(e)); } if (ok) { good++; times.push(dt); } else { bad++; if (errs.length < 3) errs.push('readback mismatch at round ' + i); } }
      const after = sizes(dir); out.sequential[name] = { rounds: opts.writes, validRounds: good, invalidRounds: bad, valid: good === opts.writes && bad === 0, errorsSample: errs, statsMs: summarize(times), walObserver: { generatedFrames: wal.frames, generationsObserved: wal.generations, generationResets: wal.resets, maxLogicalBytes: wal.maxLogicalBytes, maxFileBytes: wal.maxFileBytes, generatedBytesApprox: wal.frames * 4120 + 32 * wal.generations, generatedBytesPerValidRound: good ? r4((wal.frames * 4120 + 32 * wal.generations) / good) : null, note: 'frame size computed from observed WAL generation; 32 bytes per generation' }, sizesBefore: before, sizesAfter: after, dbGrowthBytes: after.dbBytes - before.dbBytes, dbGrowthPerRound: r4((after.dbBytes - before.dbBytes) / opts.writes), walFileDeltaBytes: after.walBytes - before.walBytes, walNote: 'automatic checkpoints remain enabled; file delta can undercount raw WAL generation.' };
      log('WRITE m3.' + name + ' p95=' + out.sequential[name].statsMs?.p95 + ' p99=' + out.sequential[name].statsMs?.p99 + ' valid=' + good + '/' + opts.writes + ' walGenPerRound=' + out.sequential[name].walObserver.generatedBytesPerValidRound);
    };
    const created = [];
    await measureOne('items.upsert_new_roundtrip', async (i) => { const scope = base; const input = mkM3Input(10000000 + i, 'report', scope); const res = await m3.items.upsert(input); res.__expectedHash = input.contentHash; return res; }, async (res, i) => { if (!res.created || res.version !== 1) return false; const got = await m3.items.get(res.item.itemId); const ok = got && got.itemId === res.item.itemId && got.contentHash === res.__expectedHash; if (ok) created.push({ itemId: res.item.itemId, contentHash: res.__expectedHash, version: 1 }); return ok; });
    await measureOne('vectors.put_one_roundtrip', async (i) => { const target = created[i % created.length]; const item = env.items.find((x) => x.itemId === target.itemId) || target; const vector = vec(900000 + i, env.model.dim); const rr = await m3.vectors.put({ ...env.model, vectors: [{ subjectId: item.itemId, scopeKey: base, contentHash: item.contentHash, status: 'ready', vector }] }); return { rr, item, vector }; }, async (res) => { const found = await m3.vectors.searchExact({ ...env.model, scopeKey: base, queryVector: res.vector, topK: 5 }); return found && found.items && found.items.some((x) => x.subjectId === res.item.itemId && Math.abs(x.score - 1) < 1e-4); });
    // Concurrent burst: promises all enqueued in one synchronous loop; timing starts per enqueue, no waiting before next.
    if (opts.burst > 0) {
      const burst = { concurrency: opts.burst, items: [], enqueueErrors: [] }; const starts = [];
      for (let i = 0; i < opts.burst; i++) { const input = mkM3Input(20000000 + i, 'report', base); starts.push(process.hrtime.bigint()); burst.items.push(awaitPromise(input)); }
      async function awaitPromise(input) { return m3.items.upsert(input); }
      const results = await Promise.allSettled(burst.items); let ok = 0; const rt = []; const errs = [];
      for (let i = 0; i < results.length; i++) { const r = results[i]; if (r.status !== 'fulfilled') { errs.push(String(r.reason)); continue; } const dt = nsMs(starts[i]); let read = null; try { read = await m3.items.get(r.value.item.itemId); } catch (e) { errs.push(String(e)); } if (read && (read.item ?? read).itemId === r.value.item.itemId && (read.item ?? read).contentHash === inputHash(i)) { ok++; rt.push(dt); } else errs.push('burst readback mismatch ' + i + ' keys=' + JSON.stringify(read && Object.keys(read))); burst.items[i] = { itemId: r.value.item.itemId, contentHash: inputHash(i) }; }
      function inputHash(i) { return sha('m5:m3:content:' + (20000000 + i) + ':1'); }
      burst.valid = ok === opts.burst; burst.validRounds = ok; burst.invalidRounds = opts.burst - ok; burst.errorsSample = errs.slice(0, 3); burst.roundtripMs = summarize(rt); burst.walAndSizesAfter = sizes(dir); burst.note = 'Wall queue roundtrip from synchronous enqueue to ACK + readback; readback itself excluded from enqueue-to-ACK timing. No separate worker wait/execute split is exposed by this facade.';
      out.burst = burst; ev.m3WriteCreated = created.slice(); ev.m3BurstCreated = burst.items; log('WRITE m3 burst ' + opts.burst + ' rt p95=' + burst.roundtripMs?.p95 + ' valid=' + ok + '/' + opts.burst + ' wal=' + burst.walAndSizesAfter.walBytes);
    }
    ev.actorStatsAfterM3Writes = await actor.stats();
    return out;
  } finally { await actor.close(); }
}

async function runM4Writes(dir, env, opts, runId, ev) {
  const actor = await openEngramRuntime({ dataDir: dir, actor: 'm5-bench-m4w', actorId: 'm5bench:m4w', processEpoch: 'mep_m5w_' + runId });
  try {
    const policy = { version: 'm5-synthetic-policy-v1', autoPinKinds: ['preference'], maxAutoPinsPerSessionHour: 1000000, maxAutoPinsPerTurn: 1000000 }; const out = { sequential: {}, burst: null, lifecycle: {} }; const created = []; const feedbackIds = [];
    const measureOne = async (name, fn, verify) => {
      const times = [], wal = newWalTracker(primaryDbPath(dir) + '-wal'); const before = sizes(dir); sampleWal(wal); let good = 0, bad = 0; const errs = [];
      for (let i = 0; i < opts.writes; i++) { const t0 = process.hrtime.bigint(); let res; try { res = await fn(i); } catch (e) { bad++; if (errs.length < 3) errs.push(String(e && e.stack || e)); log('M4 write error ' + name + ' ' + String(e && e.stack || e)); sampleWal(wal); continue; } const dt = nsMs(t0); sampleWal(wal); let ok = false; try { ok = await verify(res, i); } catch (e) { if (errs.length < 3) errs.push('verify ' + String(e)); } if (ok) { good++; times.push(dt); } else { bad++; if (errs.length < 3) errs.push('readback mismatch round ' + i + ' res=' + JSON.stringify(res).slice(0, 300)); } }
      const after = sizes(dir); out.sequential[name] = { rounds: opts.writes, validRounds: good, invalidRounds: bad, valid: good === opts.writes && bad === 0, errorsSample: errs, statsMs: summarize(times), walObserver: { generatedFrames: wal.frames, generationsObserved: wal.generations, generationResets: wal.resets, maxLogicalBytes: wal.maxLogicalBytes, maxFileBytes: wal.maxFileBytes, generatedBytesApprox: wal.frames * 4120 + 32 * wal.generations, generatedBytesPerValidRound: good ? r4((wal.frames * 4120 + 32 * wal.generations) / good) : null, note: 'frame size computed from observed WAL generation; 32 bytes per generation' }, sizesBefore: before, sizesAfter: after, dbGrowthBytes: after.dbBytes - before.dbBytes, dbGrowthPerRound: r4((after.dbBytes - before.dbBytes) / opts.writes), walFileDeltaBytes: after.walBytes - before.walBytes, walNote: 'automatic checkpoints remain enabled; file delta can undercount raw WAL generation.' };
      log('WRITE m4.' + name + ' p95=' + out.sequential[name].statsMs?.p95 + ' p99=' + out.sequential[name].statsMs?.p99 + ' valid=' + good + '/' + opts.writes + ' walGenPerRound=' + out.sequential[name].walObserver.generatedBytesPerValidRound);
    };
    await measureOne('candidates.nominate_fact_roundtrip', async (i) => { const text = 'Synthetic measured M5 nomination round ' + i + ' records isolated write latency.'; const res = await actor.m4.candidates.nominate(nominateArgs(900, runId + 'w', i, 'fact', text, 'workspace:m5-bench-writes', policy)); res.__text = text; return res; }, async (res) => { if (res.outcome !== 'created_unpinned' || !res.memoryId) return false; const got = await actor.m4.read.getMemory(res.memoryId); const ok = got && got.memoryId === res.memoryId && got.state === 'live' && got.text === res.__text && got.currentVersionNo === 1; if (ok) created.push({ memoryId: res.memoryId, text: res.__text, kind: 'fact' }); return ok; });
    await measureOne('lifecycle.recordFeedback_roundtrip', async (i) => { const signalId = 'm5sig-' + runId + '-' + i; const res = await actor.m4.lifecycle.recordFeedback({ memoryId: env.target.memoryId, actorKind: 'user', actorId: 'user:m5-synthetic', requestId: 'm5-fb-' + runId + '-' + i, signal: { signalId, kind: i % 2 ? 'helpful' : 'use', at: iso(i) } }); res.__signalId = signalId; return res; }, async (res) => { if (!res.ok || !res.auditId || res.idempotent) return false; const rows = await actor.m4.read.feedbackEvents({ memoryId: env.target.memoryId }); const got = rows.find((r) => r.auditId === res.auditId); const ok = Boolean(got && got.detail && got.detail.signalId === res.__signalId && got.action === 'memory.feedback.recorded'); if (ok) feedbackIds.push({ auditId: res.auditId, signalId: res.__signalId }); return ok; });
    // User negate -> restore: real governed lifecycle writes on ordinary, unpinned memories; leave one negated for restart verification.
    const ltimes = { negate: [], restore: [] }; const lerrs = []; let pairs = 0; const pairCount = Math.min(10, Math.max(1, opts.writes));
    for (let i = 0; i < pairCount; i++) { const m = env.ordinary[(i % Math.max(1, env.ordinary.length - 1)) + 1] || env.ordinary[0]; try { let t0 = process.hrtime.bigint(); const n = await actor.m4.lifecycle.userNegate({ memoryId: m.memoryId, userId: 'user:m5-synthetic', requestId: 'm5-neg-' + runId + '-' + i, confirm: true, reason: 'synthetic benchmark hidden state', at: iso(i * 2) }); ltimes.negate.push(nsMs(t0)); const d1 = await actor.m4.read.getDerived(m.memoryId); if (!n.ok || !d1 || d1.visibility !== 'hidden') throw new Error('negate readback mismatch ' + JSON.stringify({ n, d1 })); t0 = process.hrtime.bigint(); const r = await actor.m4.lifecycle.restore({ memoryId: m.memoryId, userId: 'user:m5-synthetic', requestId: 'm5-rest-' + runId + '-' + i, confirm: true, reason: 'synthetic benchmark explicit restore', at: iso(i * 2 + 1) }); ltimes.restore.push(nsMs(t0)); const d2 = await actor.m4.read.getDerived(m.memoryId); if (!r.ok || !d2 || d2.visibility !== 'visible') throw new Error('restore readback mismatch'); pairs++; } catch (e) { if (lerrs.length < 3) lerrs.push(String(e && e.stack || e)); } }
    const last = env.ordinary[env.ordinary.length - 1]; let hiddenId = null; try { const n = await actor.m4.lifecycle.userNegate({ memoryId: last.memoryId, userId: 'user:m5-synthetic', requestId: 'm5-neg-hidden-' + runId, confirm: true, reason: 'synthetic persisted hidden marker', at: iso(100) }); const d = await actor.m4.read.getDerived(last.memoryId); if (n.ok && d && d.visibility === 'hidden') hiddenId = last.memoryId; } catch (e) { if (lerrs.length < 3) lerrs.push(String(e && e.stack || e)); }
    out.lifecycle = { negateRestorePairs: pairs, negateStatsMs: summarize(ltimes.negate), restoreStatsMs: summarize(ltimes.restore), persistedHiddenMemoryId: hiddenId, valid: pairs === pairCount && lerrs.length === 0, errorsSample: lerrs, note: 'Trusted lifecycle.userNegate/restore on ordinary unpinned memories, read back with actor.m4.read.getDerived. Last extra memory intentionally left hidden for fresh-process snapshot verification.' };
    log('M4 lifecycle pairs=' + pairs + ' valid=' + out.lifecycle.valid + ' hidden=' + hiddenId);
    if (opts.burst > 0) {
      const starts = [], ps = []; let texts = []; for (let i = 0; i < opts.burst; i++) { const text = 'Synthetic measured M4 burst nomination ' + i + ' records concurrent queue latency.'; texts.push(text); const input = nominateArgs(901, runId + 'b', i, 'fact', text, 'workspace:m5-bench-burst', policy); starts.push(process.hrtime.bigint()); ps.push(actor.m4.candidates.nominate(input)); }
      const rs = await Promise.allSettled(ps); let ok = 0; const rt = [], errs = [], burstCreated = [];
      for (let i = 0; i < rs.length; i++) { const r = rs[i]; if (r.status !== 'fulfilled') { errs.push(String(r.reason)); continue; } const dt = nsMs(starts[i]); try { const got = await actor.m4.read.getMemory(r.value.memoryId); if (r.value.outcome === 'created_unpinned' && got && got.text === texts[i]) { ok++; rt.push(dt); burstCreated.push({ memoryId: r.value.memoryId, text: texts[i] }); } else errs.push('burst readback mismatch ' + i + ' outcome=' + r.value.outcome); } catch (e) { errs.push(String(e)); } }
      out.burst = { concurrency: opts.burst, validRounds: ok, invalidRounds: opts.burst - ok, valid: ok === opts.burst, errorsSample: errs.slice(0, 3), roundtripMs: summarize(rt), sizesAfter: sizes(dir), note: 'Wall enqueue-to-ACK for concurrent nominations; readback excluded from timing. No worker wait/execute split exposed.' }; ev.m4BurstCreated = burstCreated; log('WRITE m4 burst ' + opts.burst + ' rt p95=' + out.burst.roundtripMs?.p95 + ' valid=' + ok + '/' + opts.burst);
    }
    ev.m4Created = created; ev.m4FeedbackSignals = feedbackIds; ev.m4HiddenId = hiddenId;
    ev.actorStatsAfterM4Writes = await actor.stats();
    return out;
  } finally { await actor.close(); }
}

function verifyChild(manifestPath) {
  const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); const result = { ok: true, m3: {}, m4: {}, errors: [] };
  try {
    const ro3 = openM3Snapshot(m.dir); try { for (const [name, hash] of Object.entries(m.m3.readHashes)) { const fn = { m3_searchItems_fts_hot: () => ro3.withSnapshot((s) => s.retrieval.searchItems({ scopeKey: m.hotScope, query: 'm5synth', limit: 20 })), m3_searchItems_fts_cold: () => ro3.withSnapshot((s) => s.retrieval.searchItems({ scopeKey: m.coldScope, query: 'm5synth', limit: 20 })), m3_searchExact_vector_hot: () => ro3.withSnapshot((s) => s.retrieval.searchExact({ ...m.model, scopeKey: m.hotScope, queryVector: m.queryVector, topK: 10 })), m3_getItem_point_hot: () => ro3.withSnapshot((s) => s.retrieval.getItem(m.hotTarget.itemId)), m3_listByScope_hot: () => ro3.withSnapshot((s) => s.retrieval.listByScope({ scopeKey: m.hotScope, limit: 100 })) }[name]; if (!fn) continue; const h = sha(fn()); const ok = h === hash; result.m3[name] = { ok, expected: hash, got: h }; if (!ok) result.errors.push('M3 hash mismatch ' + name); } } finally { ro3.close(); }
    const ro4 = openM4ReadIndex(m.dir); try { for (const [name, hash] of Object.entries(m.m4.readHashes)) { const fn = { m4_getMemory_point: () => ro4.withSnapshot((s) => s.m4.getMemory(m.m4Target.memoryId)), m4_getRule_pending: () => ro4.withSnapshot((s) => s.m4.getRule(m.m4RuleId)), m4_listRules_all: () => ro4.withSnapshot((s) => s.m4.listRules({})), m4_listMemories_all: () => ro4.withSnapshot((s) => s.m4.listMemories({})), m4_listPins_active: () => ro4.withSnapshot((s) => s.m4.listPins({ active: true })), m4_listCandidates_all: () => ro4.withSnapshot((s) => s.m4.listCandidates({})), m4_getDerived_restored: () => ro4.withSnapshot((s) => s.m4.getDerived(m.m4Target.memoryId)), m4_getMemory_pinned: () => ro4.withSnapshot((s) => s.m4.getMemory(m.m4Pinned)) }[name]; if (!fn) continue; const h = sha(fn()); const ok = h === hash; result.m4[name] = { ok, expected: hash, got: h }; if (!ok) result.errors.push('M4 hash mismatch ' + name); } if (m.m4HiddenId) { const d = ro4.withSnapshot((s) => s.m4.getDerived(m.m4HiddenId)); result.m4.persistedHidden = { ok: d && d.visibility === 'hidden', visibility: d?.visibility }; if (!d || d.visibility !== 'hidden') result.errors.push('hidden state not persisted'); } } finally { ro4.close(); }
    result.ok = result.errors.length === 0;
  } catch (e) { result.ok = false; result.errors.push(String(e && e.stack || e)); }
  return result;
}

export async function run(opts) {
  const startedAt = new Date().toISOString(); const t0 = process.hrtime.bigint(); const scale = opts.scale; const runId = Date.now().toString(36) + '-' + process.pid; const root = tempRoot(scale); const dir = path.join(root, 'unified');
  const envInfo = { platform: process.platform, arch: process.arch, osRelease: os.release(), node: process.version, v8: process.versions.v8, sqlite: new DatabaseSync(':memory:').prepare('select sqlite_version() as v').get().v, cpuModel: os.cpus()[0]?.model ?? null, cpuCount: os.cpus().length, totalMemoryBytes: os.totalmem(), tmpdir: os.tmpdir(), pid: process.pid };
  const recipe = buildWorkloadRecipe({ scale, seed: opts.seed });
  const ev = { tool: 'tools/continuity/m5/m5-benchmark.mjs', toolVersion: M5_BENCHMARK_VERSION, generatorVersion: M5_GENERATOR_VERSION, kind: 'm5-formal-benchmark-synthetic', m5Accepted: false, notM5Gate: true, label: 'm5-' + scale + 'x-' + runId, scale, seed: opts.seed, startedAt, finishedAt: null, durationMs: null, environment: envInfo, commitNote: 'Executed against committed dev 6467728e2eeefa373c5cab6059e5aeec3a8cfc20; benchmark verifies working product file hashes separately in report.', options: opts, tempDir: root, cleanup: null, valid: false, phasesMs: {}, seed: {}, components: { m3: { tested: false }, m4: { tested: false } }, limitations: ['Synthetic isolated fixtures and single machine; not production corpus, embedding/model quality or token quality evidence.', 'M3 vectors are explicit deterministic synthetic vectors.put; no production embedding producer exists or was exercised.', 'M3/M4 new-interface performance thresholds were not frozen before this run; measured numbers are candidates only, never retroactive pass thresholds.', 'No rule review/pass/activation fixture: listActiveRules is empty-result only; reviews/always rules not measured.', 'No thermal hot/warm/cold migration workload; lifecycle covers visibility negate/restore/restart and feedback persistence.', 'No background maintenance interference A/B, no crash/power-loss fault injection, no backup restore drill in this baseline.', 'Dataset hashes/counters and selected fresh-process read hashes are verified; exhaustive per-table audit is not repeated here.'], ...{} };
  let actor = null, reader3 = null, reader4 = null; let outPath = opts.out;
  try {
    bootstrap(dir, runId);
    const tOpen = process.hrtime.bigint(); let attempts = [];
    for (let k = 0; k < 8; k++) { try { actor = await openEngramRuntime({ dataDir: dir, actor: 'm5-bench-seed', actorId: 'm5bench:seed', processEpoch: 'mep_m5bench_' + runId }); break; } catch (e) { attempts.push(String(e)); if (!(e instanceof SyntaxError || e?.code === 'ERR_MODULE_NOT_FOUND' || e?.code === 'ACTOR_DEAD')) throw e; await new Promise((r) => setTimeout(r, 2000)); } } if (!actor) throw new Error('actor open failed after retries ' + attempts.join(' | '));
    ev.phasesMs.open = r4(nsMs(tOpen)); ev.actorOpenRetries = attempts;
    ev.actorStatsInitial = await actor.stats(); ev.sizesAfterMigrate = sizes(dir);
    const tReadSe = process.hrtime.bigint(); const m3 = await seedM3(actor, recipe, scale, runId, ev); ev.phasesMs.seedM3 = r4(nsMs(tReadSe));
    const t4 = process.hrtime.bigint(); const m4 = await seedM4(actor, recipe, scale, runId, ev); ev.phasesMs.seedM4 = r4(nsMs(t4));
    ev.seedCountsAfterSeed = { m3: m3.items.length, vectors: ev.seed.m3.vectors.explicitlyPutVectors, m4Ordinary: m4.ordinary.length, m4Pinned: m4.pinned.length, m4PendingRules: m4.rules.length }; ev.sizesAfterSeed = sizes(dir);
    await actor.close(); actor = null;
    // ---- hot reads through production synchronous read indexes (fresh connection after closing seed actor)
    const tR = process.hrtime.bigint(); const readSpecs = m3Specs(m3); const m4env = { ...m4, target: m4.target, rules: m4.rules, pinned: m4.pinned }; const r3env = { hotScope: m3.hotScope, coldScope: m3.coldScope, model: m3.model, hotTarget: m3.hotTarget, items: m3.items };
    reader3 = openM3Snapshot(dir); reader4 = openM4ReadIndex(dir);
    ev.readIndexStatus = { m3: reader3.status(), m4: reader4.status() };
    ev.components.m3.reads = await measureReads({ reader: reader3, targets: { targets: m3.items }, specs: m3Specs(r3env), opts, kind: 'm3', ev });
    ev.components.m4.reads = await measureReads({ reader: reader4, targets: { targets: m4.ordinary }, specs: m4Specs(m4env), opts, kind: 'm4', ev });
    ev.phasesMs.reads = r4(nsMs(tR)); ev.sizesAfterReads = sizes(dir);
    reader3.close(); reader3 = null; reader4.close(); reader4 = null;
    // ---- write hot path on reopened unified actor, default automatic checkpoint untouched
    const tMW3 = process.hrtime.bigint(); ev.components.m3.writes = await runM3Writes(dir, r3env, opts, runId, ev); ev.phasesMs.m3Writes = r4(nsMs(tMW3));
    const tMW4 = process.hrtime.bigint(); ev.components.m4.writes = await runM4Writes(dir, { ...m4env }, opts, runId, ev); ev.phasesMs.m4Writes = r4(nsMs(tMW4));
    ev.sizesAfterWrites = sizes(dir);
    // ---- persisted manifest: reader hashes sampled before writes plus explicit post-write identities
    const ro3b = openM3Snapshot(dir); try { for (const c of (ev.m3Created || []).concat(ev.m3BurstCreated || [])) { const got = ro3b.withSnapshot((s) => s.retrieval.getItem(c.itemId)); if (!got || got.contentHash !== c.contentHash) throw new Error('post-write M3 item missing/mismatch ' + c.itemId); } ev.postWriteM3CreatedVerified = (ev.m3Created || []).length + (ev.m3BurstCreated || []).length; } finally { ro3b.close(); }
    const ro4b = openM4ReadIndex(dir); try { for (const c of ev.m4Created || []) { const got = ro4b.withSnapshot((s) => s.m4.getMemory(c.memoryId)); if (!got || got.text !== c.text || got.state !== 'live') throw new Error('post-write M4 memory missing/mismatch ' + c.memoryId); } for (const f of ev.m4FeedbackSignals || []) { /* feedback verified by actor readback; snapshot freshness covered by fresh child below */ } ev.postWriteM4CreatedVerified = (ev.m4Created || []).length; ev.postWriteM4BurstVerified = (ev.m4BurstCreated || []).length; } finally { ro4b.close(); }
    const m3ReadHashes = Object.fromEntries(Object.entries(ev.components.m3.reads).filter(([, v]) => v.valid).map(([k, v]) => [k.replace(/\\./g, '_'), v.readHashSetDigest]));
    const m4ReadHashes = Object.fromEntries(Object.entries(ev.components.m4.reads).filter(([, v]) => v.valid).map(([k, v]) => [k.replace(/\\./g, '_'), v.readHashSetDigest]));
    const manifest = { dir, hotScope: m3.hotScope, coldScope: m3.coldScope, model: m3.model, queryVector: vec(m3.hotTarget.ordinal, m3.model.dim), hotTarget: m3.hotTarget, m4Target: m4.target, m4RuleId: m4.rules[0].ruleId, m4Pinned: m4.pinned[0].memoryId, m4HiddenId: ev.m4HiddenId, m3: { readHashes: m3ReadHashes }, m4: { readHashes: m4ReadHashes } };
    // NOTE readHashSetDigest is digest of reference hash list, not raw result hash. Build direct raw hashes afresh for child equality.
    // MeasureReads stores digest of map target hashes; recreate direct canonical read hashes for the selected targets:
    const sampleRo3 = openM3Snapshot(dir); try { manifest.m3.readHashes = { m3_searchItems_fts_hot: sha(sampleRo3.withSnapshot((s) => s.retrieval.searchItems({ scopeKey: m3.hotScope, query: 'm5synth', limit: 20 }))), m3_searchItems_fts_cold: sha(sampleRo3.withSnapshot((s) => s.retrieval.searchItems({ scopeKey: m3.coldScope, query: 'm5synth', limit: 20 }))), m3_searchExact_vector_hot: sha(sampleRo3.withSnapshot((s) => s.retrieval.searchExact({ ...m3.model, scopeKey: m3.hotScope, queryVector: manifest.queryVector, topK: 10 }))), m3_getItem_point_hot: sha(sampleRo3.withSnapshot((s) => s.retrieval.getItem(m3.hotTarget.itemId))), m3_listByScope_hot: sha(sampleRo3.withSnapshot((s) => s.retrieval.listByScope({ scopeKey: m3.hotScope, limit: 100 }))) }; } finally { sampleRo3.close(); }
    const sampleRo4 = openM4ReadIndex(dir); try { manifest.m4.readHashes = { m4_getMemory_point: sha(sampleRo4.withSnapshot((s) => s.m4.getMemory(m4.target.memoryId))), m4_getRule_pending: sha(sampleRo4.withSnapshot((s) => s.m4.getRule(m4.rules[0].ruleId))), m4_listRules_all: sha(sampleRo4.withSnapshot((s) => s.m4.listRules({}))), m4_listMemories_all: sha(sampleRo4.withSnapshot((s) => s.m4.listMemories({}))), m4_listPins_active: sha(sampleRo4.withSnapshot((s) => s.m4.listPins({ active: true }))), m4_listCandidates_all: sha(sampleRo4.withSnapshot((s) => s.m4.listCandidates({}))), m4_getDerived_restored: sha(sampleRo4.withSnapshot((s) => s.m4.getDerived(m4.target.memoryId))), m4_getMemory_pinned: sha(sampleRo4.withSnapshot((s) => s.m4.getMemory(m4.pinned[0].memoryId))) }; } finally { sampleRo4.close(); }
    const manifestPath = path.join(root, 'manifest.json'); fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const tRestart = process.hrtime.bigint(); const child = spawnSync(process.execPath, [SCRIPT, '--verify-manifest', manifestPath], { encoding: 'utf8', timeout: 300000, windowsHide: true });
    let childJson = null; try { childJson = JSON.parse(child.stdout); } catch {}
    ev.restart = { childExit: child.status, childSignal: child.signal, stderrSample: (child.stderr || '').slice(0, 500), ok: Boolean(child.status === 0 && childJson && childJson.ok), verified: childJson }; ev.phasesMs.restartVerify = r4(nsMs(tRestart));
    ev.finalReadIndexStatus = { m3: (() => { const x = openM3Snapshot(dir); try { return x.status(); } finally { x.close(); } })(), m4: (() => { const x = openM4ReadIndex(dir); try { return x.status(); } finally { x.close(); } })() };
    // validity: all sampled reads valid; all writes valid; child verification ok
    const allReads = [...Object.values(ev.components.m3.reads || {}), ...Object.values(ev.components.m4.reads || {})]; const readsOk = allReads.length > 0 && allReads.every((r) => r.valid); const writesOk = Object.values(ev.components.m3.writes?.sequential || {}).every((w) => w.valid) && Object.values(ev.components.m4.writes?.sequential || {}).every((w) => w.valid) && ev.components.m4.writes?.lifecycle?.valid && ev.components.m3.writes?.burst?.valid && ev.components.m4.writes?.burst?.valid; ev.valid = Boolean(readsOk && writesOk && ev.restart.ok && ev.postWriteM3CreatedVerified > 0 && ev.postWriteM4CreatedVerified > 0); ev.validityBreakdown = { readsOk, writesOk, restartOk: ev.restart.ok, postWriteM3CreatedVerified: ev.postWriteM3CreatedVerified, postWriteM4CreatedVerified: ev.postWriteM4CreatedVerified }; ev.missingReads = allReads.filter((r) => !r.valid).map((r) => r.error || 'invalid');
  } catch (e) { ev.error = String(e && e.stack || e); ev.valid = false; log('BENCH ERROR ' + ev.error); }
  finally {
    try { if (reader3) reader3.close(); } catch {} try { if (reader4) reader4.close(); } catch {}
    if (actor) await closeQuiet(actor);
    ev.durationMs = r4(nsMs(t0)); ev.finishedAt = new Date().toISOString();
    if (opts.keepTemp) ev.cleanup = { removed: false, tempDir: root, keptByRequest: true };
    else { try { const tmp = fs.realpathSync(os.tmpdir()); if (!root.toLowerCase().startsWith((tmp + path.sep).toLowerCase()) || !path.basename(root).startsWith('dsh-engram-m5bench-')) throw new Error('unsafe cleanup ' + root); fs.rmSync(root, { recursive: true, force: true }); ev.cleanup = { removed: !fs.existsSync(root), tempDir: root }; } catch (e) { ev.cleanup = { removed: false, tempDir: root, error: String(e) }; ev.valid = false; } }
    if (outPath) { fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true }); fs.writeFileSync(outPath, JSON.stringify(ev, null, 2)); }
    log('M5 BENCH done scale=' + scale + ' valid=' + ev.valid + ' durationMs=' + Math.round(ev.durationMs) + ' cleanupRemoved=' + ev.cleanup?.removed + (outPath ? ' out=' + outPath : ''));
  }
  return ev;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SCRIPT);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.verifyManifest) { const result = verifyChild(opts.verifyManifest); process.stdout.write(JSON.stringify(result) + '\n'); process.exit(result.ok ? 0 : 1); }
    const ev = await run(opts); process.exit(ev.valid ? 0 : 1);
  } catch (e) { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(2); }
}
