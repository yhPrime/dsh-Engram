/**
 * M5 pre-work harness: isolated, small, real-SQLite self-check on currently available
 * M1 + M2 interfaces. Explicitly NOT M3/M4/M5 acceptance evidence.
 * Writes only under os.tmpdir()/dsh-engram-m5-selfcheck-* and removes that root on exit.
 * Never reads .exp, a user profile, credentials, or the real workspace database.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
// Import the concrete M1/M2 modules directly, not the aggregate index facade:
// during M5 preparation the facade also imports in-progress M3/M4 modules, which
// must not be able to block this narrow M1/M2 self-check (or vice versa).
import { PRIMARY_DB_FILENAME, primaryDbPath, writeStoreStateAtomic } from '../../../kernel/persistence/paths.js';
import { openWriterConnection } from '../../../kernel/persistence/driver.js';
import { migrateDatabase } from '../../../kernel/persistence/migrations.js';
import { openWriteActor } from '../../../kernel/persistence/write-actor.js';
import { openReadIndex } from '../../../kernel/persistence/read-index.js';
import { openM2Runtime } from '../../../kernel/persistence/m2-runtime.js';
import { openM2ReadIndex } from '../../../kernel/persistence/m2-read-index.js';
import { canonicalJson } from '../../../kernel/event/event-log.js';
import { M5_GENERATOR_VERSION, M5_SEED, buildWorkloadRecipe, generateLongSessionTrace, summarizeTrace } from './generators.mjs';

export const M5_HARNESS_VERSION = 1;
const T0 = Date.parse('2026-12-19T12:00:00.000Z');
const GENERATION = 'm5-selfcheck-isolated';
const sha256 = (value) => crypto.createHash('sha256').update(canonicalJson(value)).digest('hex');
const ms = (startNs) => Number((Number(process.hrtime.bigint() - startNs) / 1e6).toFixed(4));
const iso = (offset = 0) => new Date(T0 + offset).toISOString();

function fileSizes(dir) {
  const p = primaryDbPath(dir);
  const size = (f) => { try { return fs.statSync(f).size; } catch (e) { if (e && e.code === 'ENOENT') return 0; throw e; } };
  return { dbBytes: size(p), walBytes: size(p + '-wal'), shmBytes: size(p + '-shm') };
}
function summarize(values) {
  const s = values.slice().sort((a, b) => a - b);
  const at = (q) => s[Math.floor((s.length - 1) * q)];
  return { n: s.length, min: s[0], p50: at(0.5), p95: at(0.95), p99: at(0.99), max: s[s.length - 1] };
}
function tempRoot() {
  const resolvedTmp = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(resolvedTmp, 'dsh-engram-m5-selfcheck-'));
  const resolvedRoot = fs.realpathSync(root);
  if (!resolvedRoot.toLowerCase().startsWith((resolvedTmp + path.sep).toLowerCase()) || !path.basename(resolvedRoot).startsWith('dsh-engram-m5-selfcheck-')) throw new Error('refusing unexpected temp path: ' + resolvedRoot);
  return resolvedRoot;
}
function bootstrap(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = openWriterConnection(primaryDbPath(dir));
  try { migrateDatabase(db, { appliedBy: 'm5-selfcheck', now: () => T0 }); } finally { db.close(); }
  writeStoreStateAtomic(dir, { v: 1, backend: 'sqlite', db: PRIMARY_DB_FILENAME, generation: GENERATION, schemaVersion: 1, previousBackend: 'legacy', activatedAt: iso() });
}

export async function runSelfCheck({ keepTemp = false } = {}) {
  const startedNs = process.hrtime.bigint(); const startedAt = new Date().toISOString();
  const root = tempRoot(); const dirs = { m1: path.join(root, 'm1'), m2: path.join(root, 'm2') };
  const evidence = {
    tool: 'tools/continuity/m5/harness.mjs', toolVersion: M5_HARNESS_VERSION, generatorVersion: M5_GENERATOR_VERSION,
    kind: 'm5-prework-selfcheck', notGate: true, m5Accepted: false, m3M4Accepted: false, valid: false,
    label: 'm5-selfcheck-isolated', synthetic: true, tempRoot: root, keepTemp, cleanup: null,
    environment: { platform: process.platform, arch: process.arch, release: os.release(), node: process.version, v8: process.versions.v8, sqlite: new DatabaseSync(':memory:').prepare('select sqlite_version() as v').get().v, cpuModel: os.cpus()[0]?.model ?? null, cpuCount: os.cpus().length, totalMemory: os.totalmem(), tmpdir: os.tmpdir() },
    scope: { tested: ['M1 real runtime putNode/linkPointer + readback + restart hash', 'M2 real runtime startThread/proposeRevision/commitRevision + effective view readback + restart hash'], notTested: ['M3 artifact/FTS/vector retrieval', 'M4 rule review/activation/pin/cold-hot/erase', 'scale 1x/10x/100x', 'crash injection/recovery', 'backup/restore', 'token/cache accounting', 'UI/host integration'], caveat: 'Small interface smoke on uncommitted M2 implementation at the time of execution; insufficient for any M5 exit gate.' },
    bootstrap: { generation: GENERATION, appliedBy: 'm5-selfcheck', baseTime: iso() }, workloads: { traceSummary: summarizeTrace(generateLongSessionTrace({ rounds: 24, seed: M5_SEED })), recipe1x: buildWorkloadRecipe({ scale: 1 }) }, m1: null, m2: null,
  };
  let a1 = null, a2 = null, r1 = null, r2 = null;
  try {
    // ---- M1 isolated store: real actor writes and the frozen M1 read facade.
    bootstrap(dirs.m1); const sizes1Before = fileSizes(dirs.m1);
    const l1 = { writesMs: [], readsMs: [], nodes: [], edges: [], errors: [], restartCheckedNodes: 0, restartCheckedEdges: 0 };
    evidence.m1 = l1;
    a1 = await openWriteActor({ dataDir: dirs.m1, actor: 'm5-selfcheck', actorId: 'm5-selfcheck:m1' });
    r1 = openReadIndex(dirs.m1);
    const nodeInputs = [0, 1, 2].map((i) => ({ idempotencyKey: 'm5:self:n:' + i, granularity: 'atomic', kind: i === 2 ? 'decision' : 'fact', title: i === 2 ? null : '合成要点 ' + i, statement: 'SYNTHETIC_M5 memory node ' + i + '. 仅用于隔离自检。', cSum: null, attributes: { synthetic: true, ordinal: i }, pinned: false, validFrom: null, validTo: null }));
    for (const input of nodeInputs) {
      const t = process.hrtime.bigint(); const res = await a1.putNode(input); l1.writesMs.push(ms(t));
      if (!res || res.created !== true || res.version !== 1 || res.idempotent !== false || typeof res.nodeId !== 'string') { l1.errors.push('putNode unexpected result ' + JSON.stringify(res)); continue; }
      const got = r1.withSnapshot((s) => s.gam.getNode(res.nodeId)); const hash = got ? sha256(got) : null;
      if (!got || got.nodeId !== res.nodeId) { l1.errors.push('putNode readback missing ' + res.nodeId); continue; }
      l1.nodes.push({ nodeId: res.nodeId, inputKey: input.idempotencyKey, version: res.version, expectedHash: hash });
    }
    const edgeInputs = l1.nodes.length === 3 ? [{ from: l1.nodes[0].nodeId, to: { kind: 'node', id: l1.nodes[1].nodeId }, role: 'supports', confidence: 0.8, evidence: ['m5:self:e:0'] }, { from: l1.nodes[1].nodeId, to: { kind: 'node', id: l1.nodes[2].nodeId }, role: 'causal', confidence: 0.7, evidence: ['m5:self:e:1'] }] : [];
    for (const input of edgeInputs) {
      const t = process.hrtime.bigint(); const res = await a1.linkPointer(input); l1.writesMs.push(ms(t));
      if (!res || res.created !== true || res.idempotent !== false || typeof res.edgeId !== 'string') { l1.errors.push('linkPointer unexpected result ' + JSON.stringify(res)); continue; }
      const got = r1.withSnapshot((s) => s.gam.getEdge(res.edgeId)); const hash = got ? sha256(got) : null;
      if (!got || got.edgeId !== res.edgeId) { l1.errors.push('linkPointer readback missing ' + res.edgeId); continue; }
      l1.edges.push({ edgeId: res.edgeId, version: res.version ?? null, resolved: res.resolved === true, expectedHash: hash, role: input.role });
    }
    l1.sizesBefore = sizes1Before; l1.sizesAfterWrites = fileSizes(dirs.m1);
    l1.actorStats = await a1.stats();
    r1.close(); r1 = null; await a1.close(); a1 = null;
    // Restart proof: brand new read facade reads the files closed by the actor.
    r1 = openReadIndex(dirs.m1);
    for (const item of l1.nodes) { const t = process.hrtime.bigint(); const got = r1.withSnapshot((s) => s.gam.getNode(item.nodeId)); l1.readsMs.push(ms(t)); if (got && sha256(got) === item.expectedHash) l1.restartCheckedNodes++; else l1.errors.push('restart node hash mismatch ' + item.nodeId); }
    for (const item of l1.edges) { const t = process.hrtime.bigint(); const got = r1.withSnapshot((s) => s.gam.getEdge(item.edgeId)); l1.readsMs.push(ms(t)); if (got && sha256(got) === item.expectedHash) l1.restartCheckedEdges++; else l1.errors.push('restart edge hash mismatch ' + item.edgeId); }
    l1.readIndexStatus = r1.status(); r1.close(); r1 = null;
    l1.writeMsStats = summarize(l1.writesMs); l1.readMsStats = summarize(l1.readsMs); l1.valid = l1.errors.length === 0 && l1.nodes.length === 3 && l1.edges.length === 2 && l1.restartCheckedNodes === 3 && l1.restartCheckedEdges === 2;

    // ---- M2 isolated store: runtime explicitly activates schema v2, actor facade writes, M2 reader reads.
    bootstrap(dirs.m2); const sizes2Before = fileSizes(dirs.m2);
    const l2 = { writesMs: [], readsMs: [], errors: [], valid: false };
    evidence.m2 = l2;
    a2 = await openM2Runtime({ dataDir: dirs.m2, actor: 'm5-selfcheck', actorId: 'm5-selfcheck:m2' });
    l2.markerUpgradedTo = a2.markerUpgradedTo ?? null;
    r2 = openM2ReadIndex(dirs.m2);
    const threadId = 'm5-synth-thread-0001';
    const baseView = { goal: 'SYNTHETIC_M5 仅验证小规模持久化自检', constraints: ['仅临时合成数据'], plan: ['记录目标'], done: [], decisions: [], deliverables: [], blockers: [], next_steps: ['提交修订'] };
    let t = process.hrtime.bigint();
    const started = await a2.m2.startThread({ threadId, workspaceKey: 'C:/Synthetic/M5', title: 'M5 synthetic selfcheck', userText: 'SYNTHETIC_M5_start_0000', view: baseView, at: iso() });
    l2.writesMs.push(ms(t));
    if (!started || started.idempotent !== false || !started.revision) l2.errors.push('startThread unexpected result ' + JSON.stringify({ idempotent: started?.idempotent, hasRevision: !!started?.revision }));
    const initialGot = r2.withSnapshot((s) => s.ledger.getWorkView(threadId));
    l2.initialView = { revision_no: initialGot.revision_no, goal: initialGot.goal, hash: sha256(initialGot) };
    if (initialGot.revision_no !== 1 || initialGot.goal !== baseView.goal) l2.errors.push('initial work view mismatch');
    const nextView = { ...baseView, plan: ['记录目标', '提交修订'], next_steps: ['重启读回核对'] };
    t = process.hrtime.bigint();
    const proposed = await a2.m2.proposeRevision(threadId, { view: nextView, origin: 'agent', authority: 'assistant', idempotencyKey: 'm5:self:rev:1', at: iso(1000) });
    l2.writesMs.push(ms(t));
    if (!proposed || !proposed.candidate || typeof proposed.candidate.candidateId !== 'string') { l2.errors.push('proposeRevision missing candidate'); throw new Error('M2 candidate missing: ' + JSON.stringify(proposed)); }
    t = process.hrtime.bigint();
    const committed = await a2.m2.commitRevision(proposed.candidate.candidateId, { at: iso(2000) });
    l2.writesMs.push(ms(t));
    if (!committed || !committed.revision || committed.revision.revisionNo !== 2) l2.errors.push('commitRevision unexpected result ' + JSON.stringify({ revisionNo: committed?.revision?.revisionNo }));
    const v = r2.withSnapshot((s) => s.ledger.getWorkView(threadId)); const hash = sha256(v);
    l2.finalView = { threadId, revision_no: v.revision_no, revision_id: v.revision_id, goal: v.goal, plan: v.plan, next_steps: v.next_steps, expectedHash: hash };
    if (v.revision_no !== 2 || v.goal !== baseView.goal || canonicalJson(v.plan) !== canonicalJson(nextView.plan) || canonicalJson(v.next_steps) !== canonicalJson(nextView.next_steps)) l2.errors.push('final effective view mismatch');
    l2.readIndexStatus = r2.status(); l2.threadsListed = r2.withSnapshot((s) => s.ledger.listThreads({}).items ? s.ledger.listThreads({}).items.length : s.ledger.listThreads({}).length);
    l2.sizesBefore = sizes2Before; l2.sizesAfterWrites = fileSizes(dirs.m2); l2.actorStats = await a2.stats();
    r2.close(); r2 = null; await a2.close(); a2 = null;
    // Restart M2 runtime + separate read facade; ensure migration/open is repeatable and persisted view hash matches.
    a2 = await openM2Runtime({ dataDir: dirs.m2, actor: 'm5-selfcheck', actorId: 'm5-selfcheck:m2-restart' }); l2.reopened = true;
    r2 = openM2ReadIndex(dirs.m2);
    t = process.hrtime.bigint(); const again = r2.withSnapshot((s) => s.ledger.getWorkView(threadId)); l2.readsMs.push(ms(t));
    l2.restart = { viewHashMatches: sha256(again) === hash, revisionNo: again.revision_no, checkedThreads: 1 };
    if (!l2.restart.viewHashMatches || again.revision_no !== 2) l2.errors.push('M2 restart readback mismatch');
    l2.readMsStats = summarize(l2.readsMs); l2.writeMsStats = summarize(l2.writesMs); l2.valid = l2.errors.length === 0 && l2.restart.viewHashMatches;

    evidence.valid = l1.valid === true && l2.valid === true;
  } catch (e) {
    evidence.valid = false; evidence.error = String(e && e.stack || e);
  } finally {
    try { if (r1) r1.close(); } catch { /* cleanup */ }
    try { if (r2) r2.close(); } catch { /* cleanup */ }
    try { if (a1) await a1.close(); } catch { /* cleanup */ }
    try { if (a2) await a2.close(); } catch { /* cleanup */ }
    // Explicit TRUNCATE after close, recorded separately from measured short writes.
    evidence.checkpointAfterClose = {};
    for (const [name, dir] of Object.entries(dirs)) { try { const sizeBefore = fileSizes(dir); const db = openWriterConnection(primaryDbPath(dir)); let row; try { row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get(); } finally { db.close(); } evidence.checkpointAfterClose[name] = { sizeBefore, row, sizeAfter: fileSizes(dir) }; } catch (e) { evidence.checkpointAfterClose[name] = { error: String(e && e.message || e) }; } }
    if (!keepTemp) { try { fs.rmSync(root, { recursive: true, force: true }); evidence.cleanup = { removed: !fs.existsSync(root), root }; } catch (e) { evidence.cleanup = { removed: false, error: String(e && e.message || e) }; evidence.valid = false; } }
    evidence.durationMs = ms(startedNs); evidence.startedAt = startedAt; evidence.finishedAt = new Date().toISOString();
  }
  return evidence;
}

async function main(argv) {
  if (argv.includes('--help')) { process.stdout.write('Usage: node tools/continuity/m5/harness.mjs [--out <file>]\nRuns an isolated M1+M2 real-SQLite self-check; NOT M5 acceptance.\n'); return 0; }
  let out = null; for (let i = 0; i < argv.length; i++) { if (argv[i] === '--out') { out = argv[++i]; if (!out) throw new Error('missing --out path'); } else throw new Error('unknown argument: ' + argv[i]); }
  const ev = await runSelfCheck(); const text = JSON.stringify(ev, null, 2) + '\n';
  if (out) fs.writeFileSync(path.resolve(out), text, 'utf8'); else process.stdout.write(text);
  return ev.valid ? 0 : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exitCode = await main(process.argv.slice(2));
