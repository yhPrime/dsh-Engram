/**
 * M5 read-only replay accounting.
 * Reads captured DSH session v4 logs and a consistent copy of engram SQLite;
 * emits metadata/hashes/counters only (never card, prompt, message, or DB JSON text).
 * No model, host, product, test, or source-profile writes. The only writes are an
 * OS-temp SQLite copy and the explicit --out evidence path.
 * Usage: node replay-accounting.mjs --source-root <captured m2-h root> --out <evidence.json>
 *        node replay-accounting.mjs --source-root <root> --verify-evidence <evidence.json>
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = 'm5.replay-accounting.v1';
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const safeInt = (v) => Number.isSafeInteger(v) && v >= 0;
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const parseArgs = (argv) => {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { out.help = true; continue; }
    if (!['--source-root', '--out', '--verify-evidence'].includes(a)) throw new Error('unknown option: ' + a);
    if (i + 1 >= argv.length) throw new Error('missing value for ' + a);
    out[a.slice(2)] = argv[++i];
  }
  return out;
};
const usage = 'Usage: node replay-accounting.mjs --source-root <captured-root> --out <evidence.json>\n       node replay-accounting.mjs --source-root <captured-root> --verify-evidence <evidence.json>';
let args;
try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); console.error(usage); process.exit(2); }
if (args.help) { console.log(usage); process.exit(0); }
if (!args['source-root']) { console.error('--source-root is required (no implicit real-profile path)'); console.error(usage); process.exit(2); }
if (!args.out && !args['verify-evidence']) { console.error('--out or --verify-evidence is required'); console.error(usage); process.exit(2); }
if (args.out && args['verify-evidence']) { console.error('choose one of --out / --verify-evidence'); process.exit(2); }
const sourceRoot = path.resolve(args['source-root']);
const checks = [];
const check = (name, condition) => { assert.equal(condition, true, 'replay check failed: ' + name); checks.push(name); };
const relPosix = (p) => p.split(path.sep).join('/');

function listSessionFiles(root) {
  const sessionsRoot = path.join(root, 'home', 'sessions');
  assert.equal(fs.statSync(sessionsRoot).isDirectory(), true, 'home/sessions missing');
  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name === 'session.v4.jsonl.zstd') files.push(p);
    }
  };
  walk(sessionsRoot);
  return files.sort();
}

function extractUsage(raw) {
  if (!raw || typeof raw !== 'object') return { state: 'not-captured', usage: null };
  const map = { inputTokens: raw.inputTokens, outputTokens: raw.outputTokens, cacheReadTokens: raw.cacheReadTokens, cacheWriteTokens: raw.cacheWriteTokens, totalTokens: raw.totalTokens };
  for (const [k, v] of Object.entries(map)) assert.ok(safeInt(v), 'reported usage field is not a safe nonnegative integer: ' + k);
  const buckets = [map.inputTokens, map.outputTokens, map.cacheReadTokens, map.cacheWriteTokens];
  const fourBucketSum = sum(buckets);
  return { state: 'reported', usage: { ...map, fourBucketSum, totalMinusFourBuckets: map.totalTokens - fourBucketSum, reasoningTokens: safeInt(raw.reasoningTokens) ? raw.reasoningTokens : null, arithmeticExact: map.totalTokens === fourBucketSum } };
}

function extractSemanticUsage(s) {
  for (const k of ['input_tokens', 'output_tokens', 'total_tokens']) assert.ok(safeInt(s[k]), 'semantic reported usage missing required counter: ' + k);
  for (const k of ['cache_read_tokens', 'cache_write_tokens', 'reasoning_tokens']) if (s[k] !== null && s[k] !== undefined) assert.ok(safeInt(s[k]), 'semantic optional usage counter invalid: ' + k);
  const usage = { inputTokens: s.input_tokens, outputTokens: s.output_tokens, cacheReadTokens: s.cache_read_tokens ?? null, cacheWriteTokens: s.cache_write_tokens ?? null, totalTokens: s.total_tokens, knownInputPlusOutput: s.input_tokens + s.output_tokens, residualTotalMinusKnownInputOutput: s.total_tokens - s.input_tokens - s.output_tokens, completeFourBuckets: false };
  return { state: 'reported', usage };
}

function summarizeUsage(rows) {
  const f = ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens'];
  const totals = Object.fromEntries(f.map((k) => [k, sum(rows.map((r) => r.usage[k]))]));
  return { records: rows.length, ...totals, fourBucketSum: sum(rows.map((r) => r.usage.fourBucketSum)), totalEqualsFourBucketSum: totals.totalTokens === sum(rows.map((r) => r.usage.fourBucketSum)), allArithmeticExact: rows.every((r) => r.usage.arithmeticExact) };
}

function readRawLogs() {
  const rawLogs = [];
  let allCards = [], allMainReported = [], allMainUnknown = [], allCompactions = [], allTitle = [];
  for (const file of listSessionFiles(sourceRoot)) {
    const compressed = fs.readFileSync(file);
    const jsonl = zlib.zstdDecompressSync(compressed);
    const lines = jsonl.toString('utf8').split(/\r?\n/).filter((l) => l.length > 0);
    let header = null; const events = [];
    for (const line of lines) {
      const obj = JSON.parse(line);
      if (obj.type === 'session' && typeof obj.seq !== 'number') header = obj;
      else if (typeof obj.seq === 'number') events.push(obj);
    }
    assert.ok(header && typeof header.id === 'string', 'session header/id missing');
    const sid = header.id;
    assert.notEqual(events.length, 0, 'no events: ' + sid);
    const contiguous = events.every((e, i) => e.seq === i);
    check('session-seq-contiguous:' + sid, contiguous);
    const typeCounts = {};
    for (const e of events) typeCounts[e.type] = (typeCounts[e.type] || 0) + 1;
    const cards = []; const mainReported = []; const mainUnknown = []; const compStarts = []; const compSummaries = []; const compEnds = []; const titleReqs = []; const promptResets = [];
    for (const e of events) {
      const d = e.data || {};
      const at = e.time ?? e.ts ?? null;
      if (e.type === 'user/message' && d.source && d.source.kind === 'engram-continuation-card') {
        const src = d.source; const blocks = Array.isArray(d.content) ? d.content : [];
        const text = blocks.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
        const actualTextSha256 = sha256(text);
        assert.equal(actualTextSha256, src.textSha256, 'card textSha256 mismatch: ' + sid + ':' + e.seq);
        assert.equal(blocks.length === 1 && blocks[0].type === 'text', true, 'unexpected card block layout');
        cards.push({ sessionId: sid, eventSeq: e.seq, time: at, form: src.form ?? null, schemaVersion: src.schemaVersion ?? null, cardKind: src.cardKind ?? null, materialId: src.materialId ?? null, contentHash: src.contentHash ?? null, textSha256: actualTextSha256, textShaMatchesDeclared: true, textBytes: Buffer.byteLength(text, 'utf8'), textChars: text.length, deliveryId: src.deliveryId ?? null, fingerprint: src.fingerprint ?? null, threadId: src.threadId ?? null, revisionId: src.revisionId ?? null, revisionNo: src.revisionNo ?? null, revisionHash: src.revisionHash ?? null, baseRevisionId: src.baseRevisionId ?? null, asOfSeq: src.asOfSeq ?? null, contextEpoch: src.contextEpoch ?? null, sourceTokens: src.tokens ?? null, sourceTokenizerId: src.tokenizerId ?? null, sourceCountKind: src.tokenizerId === 'preflight' ? 'preflight-estimate' : (src.tokenizerId === 'deepseek-v4-tokenizer' ? 'tokenizer-measured' : 'unclassified') });
      }
      if (e.type === 'system/message') {
        const msg = d.message || {};
        if (msg.source && msg.source.reset === true) promptResets.push(e.seq);
      }
      if (e.type === 'assistant/message') {
        const src = d.message?.source || {};
        const u = extractUsage(d.usage);
        assert.equal(src.kind, 'model', 'assistant/message source is not model: ' + sid + ':' + e.seq);
        assert.equal(u.state, 'reported', 'assistant/message usage missing: ' + sid + ':' + e.seq);
        mainReported.push({ sessionId: sid, eventSeq: e.seq, time: at, turn: d.turn ?? null, step: d.step ?? null, provider: src.provider ?? null, model: src.model ?? null, usage: u.usage });
      }
      if (e.type === 'assistant/attempt') {
        // Probe compact stream frames too: an attempt has no top-level usage in DSH v24.22.3.
        let stream = d.stream; let found = null;
        const frames = Array.isArray(stream) ? stream : (stream && Array.isArray(stream.records) ? stream.records : []);
        for (const f of frames) { const ch = f?.chunk ?? f?.record ?? f; if (ch?.type === 'usage' && ch.usage) found = ch.usage; }
        let state = found ? extractUsage(found).state : 'not-captured';
        mainUnknown.push({ sessionId: sid, eventSeq: e.seq, time: at, turn: d.turn ?? null, step: d.step ?? null, provider: null, model: null, kind: 'assistant/attempt', usageState: state, streamFrameCount: frames.length, hasTopLevelUsage: Object.prototype.hasOwnProperty.call(d, 'usage') });
      }
      if (e.type === 'compaction/start') compStarts.push({ compactionId: d.compactionId, seq: e.seq, time: at, turn: d.turn ?? null });
      if (e.type === 'compaction/summary') compSummaries.push(e);
      if (e.type === 'compaction/end') compEnds.push({ compactionId: d.compactionId, seq: e.seq, time: at, error: d.error ?? null });
      if (e.type === 'session/title-llm-request') titleReqs.push({ sessionId: sid, eventSeq: e.seq, time: at, titleProvider: d.titleProvider ?? null, routeProvider: d.route?.provider ?? null, routeModel: d.route?.model ?? null, usageFieldsCaptured: Object.prototype.hasOwnProperty.call(d, 'usage'), usageState: 'not-captured' });
    }
    const compactions = compStarts.map((st) => {
      const summaries = compSummaries.filter((e) => e.data?.compactionId === st.compactionId);
      const ends = compEnds.filter((e) => e.compactionId === st.compactionId);
      assert.ok(summaries.length <= 1 && ends.length <= 1, 'duplicate compaction terminal events');
      const sm = summaries[0]; const en = ends[0];
      let usage = null; let usageState = 'not-captured';
      if (sm && sm.data?.usage) { const u = extractUsage(sm.data.usage); usage = u.usage; usageState = u.state; }
      return { sessionId: sid, compactionId: st.compactionId, startSeq: st.seq, startTime: st.time, turn: st.turn, summarySeq: sm?.seq ?? null, summaryTime: sm?.time ?? null, endSeq: en?.seq ?? null, endTime: en?.time ?? null, endOutcome: en ? (en.error ? 'error' : 'ok') : 'incomplete', endError: en?.error ?? null, provider: sm?.data?.provider ?? null, model: sm?.data?.model ?? null, maxTokens: sm?.data?.maxTokens ?? null, shadowedSeqCount: Array.isArray(sm?.data?.shadowedSeqs) ? sm.data.shadowedSeqs.length : null, shadowedTokenCount: sm?.data?.shadowedTokenCount ?? null, usageState, usage };
    });
    allCards.push(...cards); allMainReported.push(...mainReported); allMainUnknown.push(...mainUnknown); allCompactions.push(...compactions); allTitle.push(...titleReqs);
    rawLogs.push({ sessionId: sid, fileBasename: path.basename(file), compressedBytes: compressed.length, compressedSha256: sha256(compressed), decompressedBytes: jsonl.length, decompressedSha256: sha256(jsonl), header: { version: header.version ?? null, createdAt: header.createdAt ?? null, id: header.id, isSeeded: header.isSeeded ?? null, delegationDepth: header.delegationDepth ?? null }, lineCount: lines.length, eventCount: events.length, seqFirst: events[0].seq, seqLast: events.at(-1).seq, typeCounts, systemPromptResetSeqs: promptResets, rawCardDeliveryCount: cards.length, mainReportedCount: mainReported.length, mainUnknownCount: mainUnknown.length, titleRequestSignals: titleReqs.length, compactionAttempts: compactions.length });
  }
  rawLogs.sort((a, b) => String(a.sessionId).localeCompare(String(b.sessionId)));
  allMainReported.forEach((x, i) => { x.order = i + 1; });
  return { rawLogs, cards: allCards, mainReported: allMainReported, mainUnknown: allMainUnknown, compactions: allCompactions, titleRequests: allTitle };
}

function workLedger(db) {
  const has = (name) => !!db.prepare("select 1 from sqlite_master where type='table' and name=?").get(name);
  const counts = {};
  for (const t of db.prepare("select name from sqlite_master where type='table' order by name").all()) counts[t.name] = db.prepare('select count(*) n from "' + t.name.replaceAll('"', '""') + '"').get().n;
  const safeCols = (table, want) => { const have = new Set(db.prepare('pragma table_info("' + table + '")').all().map((r) => r.name)); return want.filter((k) => have.has(k)); };
  const select = (table, want, order) => { const cols = safeCols(table, want); return db.prepare('select ' + cols.map((c) => '"' + c + '"').join(',') + ' from "' + table + '"' + (order ? ' order by ' + order : '')).all(); };
  const out = { counts, integrityCheck: db.prepare('PRAGMA integrity_check').get().integrity_check, schemaVersion: has('schema_migrations') ? db.prepare('select version from schema_migrations order by version desc limit 1').get()?.version ?? null : null };
  out.epochs = has('meter_epochs') ? select('meter_epochs', ['process_epoch', 'started_at', 'actor', 'actor_id'], 'started_at') : [];
  out.deliveries = has('work_deliveries') ? db.prepare('select state, count(*) n, sum(case when delivered_at is not null then 1 else 0 end) with_delivered_at, sum(case when adopted_at is not null then 1 else 0 end) with_adopted_at, sum(case when unknown_at is not null then 1 else 0 end) with_unknown_at, sum(case when failed_at is not null then 1 else 0 end) with_failed_at from work_deliveries group by state order by state').all() : [];
  out.deliveryRows = has('work_deliveries') ? select('work_deliveries', ['delivery_id', 'session_id', 'context_epoch', 'thread_id', 'revision_id', 'revision_no', 'kind', 'material_id', 'text_sha256', 'state', 'prepared_at', 'delivered_at', 'adopted_at', 'unknown_at', 'failed_at', 'reason', 'host_message_id', 'host_request_id', 'ack_ref'], 'prepared_at') : [];
  out.deliveryAttempts = has('work_delivery_attempts') ? db.prepare('select event_type, authority, coalesce(from_state,\'\') from_state, coalesce(to_state,\'\') to_state, count(*) n from work_delivery_attempts group by event_type, authority, from_state, to_state order by event_type, authority, from_state, to_state').all() : [];
  out.deliveryTransitions = has('work_delivery_attempts') ? select('work_delivery_attempts', ['attempt_no', 'at', 'event_type', 'authority', 'from_state', 'to_state', 'reason'], 'at') : [];
  out.threads = has('work_threads') ? select('work_threads', ['thread_id', 'status', 'origin', 'authority', 'revision_no', 'current_revision_id', 'created_at', 'updated_at'], 'created_at') : [];
  out.revisions = has('work_revisions') ? select('work_revisions', ['revision_id', 'thread_id', 'revision_no', 'parent_revision_id', 'supersedes_revision_id', 'superseded_by_revision_id', 'origin', 'authority', 'revision_hash', 'as_of_seq', 'created_at', 'candidate_id'], 'created_at') : [];
  out.candidatesByStatus = has('work_revision_candidates') ? db.prepare('select status, origin, authority, count(*) n from work_revision_candidates group by status, origin, authority order by status').all() : [];
  out.eventsByKind = has('work_events') ? db.prepare('select kind, source, authority, count(*) n from work_events group by kind, source, authority order by kind').all() : [];
  out.evidenceRefsByKind = has('work_evidence_refs') ? db.prepare('select kind, verification, count(*) n from work_evidence_refs group by kind, verification order by kind').all() : [];
  out.bindingsByStatus = has('work_bindings') ? db.prepare('select status, count(*) n from work_bindings group by status order by status').all() : [];
  out.bindingDecisionsByAction = has('work_binding_decisions') ? db.prepare('select action, count(*) n from work_binding_decisions group by action order by action').all() : [];
  out.auditActions = has('audit_log') ? db.prepare('select actor_kind, action, target_kind, count(*) n from audit_log group by actor_kind, action, target_kind order by action, target_kind').all() : [];
  return out;
}

let tmpDir = null; let db = null;
try {
  const beforeFiles = [];
  const dbSourceDir = path.join(sourceRoot, 'engram');
  // The supplied capture stores SQLite under <root>/engram. Allow --db-dir? No: fixed observed layout only.
  assert.equal(fs.existsSync(path.join(dbSourceDir, 'engram.sqlite3')), true, 'captured engram/engram.sqlite3 missing');
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'm5-replay-account-'));
  const copyNames = ['engram.sqlite3', 'engram.sqlite3-wal', 'engram.sqlite3-shm', 'engram-store.json'];
  const sqliteInventory = [];
  for (const name of copyNames) {
    const p = path.join(dbSourceDir, name);
    if (!fs.existsSync(p)) continue;
    const b = fs.readFileSync(p); const h = sha256(b); beforeFiles.push({ name, sha256: h });
    fs.copyFileSync(p, path.join(tmpDir, name), fs.constants.COPYFILE_EXCL);
    sqliteInventory.push({ name, bytes: b.length, sha256: h });
  }
  // Hash source session logs before opening anything, and confirm read-only behavior afterwards.
  const rawFiles = listSessionFiles(sourceRoot);
  const logShasBefore = new Map(rawFiles.map((file) => [file, sha256(fs.readFileSync(file))]));
  const raw = readRawLogs();
  db = new DatabaseSync(path.join(tmpDir, 'engram.sqlite3'), { readOnly: true });
  db.exec('PRAGMA query_only=ON');
  assert.equal(db.prepare('PRAGMA query_only').get().query_only, 1, 'temp DB copy must be query_only');
  const work = workLedger(db);
  check('sqlite-integrity-ok', work.integrityCheck === 'ok');
  const facts = db.prepare('select * from meter_usage_facts order by observed_at').all();
  const semantics = db.prepare('select * from meter_semantic_invocations order by observed_at').all();
  const dispatches = db.prepare('select * from meter_dispatches order by dispatch_seq').all();
  const receiptRows = db.prepare('select * from meter_injection_receipts order by created_at').all();
  const materialRows = db.prepare('select m.*, d.dispatch_seq, d.observed_at as dispatch_observed_at, r.material_id as receipt_material_id, r.session_id as receipt_session_id, r.slot as receipt_slot, r.count_state as receipt_count_state, r.tokenizer_id as receipt_tokenizer_id, r.token_count as receipt_token_count, r.text_sha256 as receipt_text_sha256, r.created_at as receipt_created_at, r.issuer_epoch as receipt_issuer_epoch, r.record_hash as receipt_record_hash from meter_dispatch_materials m join meter_dispatches d on d.request_id=m.request_id join meter_injection_receipts r on r.receipt_id=m.receipt_id order by d.dispatch_seq,m.message_index').all();
  const dbCols = (rows) => rows.map((r) => ({ ...r }));

  // Main provider usage: match raw assistant/message evidence to reported meter facts within meter epochs.
  const epochStarts = (work.epochs || []).map((e) => ({ ...e, ms: Date.parse(e.started_at) }));
  const firstEpochMs = Math.min(...epochStarts.map((e) => e.ms));
  const mainReported = raw.mainReported;
  const rawReportedByKey = new Map(mainReported.map((r) => [r.sessionId + ':' + r.eventSeq, r]));
  const dbFacts = facts.map((f) => { const km = /^host-assistant-usage:(.+):(\d+)$/.exec(f.evidence_key || ''); const keySeq = km ? Number(km[2]) : null; return { usageId: f.usage_id, epoch: f.observer_epoch, evidenceKey: f.evidence_key, sessionId: f.session_id, storedEventSeq: f.evidence_event_seq, eventSeq: f.evidence_event_seq ?? keySeq, observedAt: f.observed_at, status: f.status, inputTokens: f.input_tokens, outputTokens: f.output_tokens, cacheReadTokens: f.cache_read_tokens, cacheWriteTokens: f.cache_write_tokens, totalTokens: f.total_tokens, claimedRequestId: f.claimed_request_id, boundRequestId: f.bound_request_id, autoBindingState: f.auto_binding_state, autoBindingReason: f.auto_binding_reason, recordHash: f.record_hash }; });
  const reportedFacts = dbFacts.filter((f) => f.status === 'reported');
  check('meter-usage-facts-total-10', dbFacts.length === 10);
  check('meter-usage-reported-9', reportedFacts.length === 9);
  check('meter-usage-missing-1', dbFacts.filter((f) => f.status !== 'reported').length === 1);
  check('all-meter-usage-facts-unbound', dbFacts.every((f) => f.claimedRequestId === null && f.boundRequestId === null));
  const factMatches = [];
  for (const f of reportedFacts) {
    const key = f.sessionId + ':' + f.eventSeq; const rr = rawReportedByKey.get(key);
    assert.ok(rr, 'reported meter fact has no raw assistant/message: ' + key);
    assert.deepEqual({ input: f.inputTokens, output: f.outputTokens, cacheRead: f.cacheReadTokens, cacheWrite: f.cacheWriteTokens, total: f.totalTokens }, { input: rr.usage.inputTokens, output: rr.usage.outputTokens, cacheRead: rr.usage.cacheReadTokens, cacheWrite: rr.usage.cacheWriteTokens, total: rr.usage.totalTokens }, 'meter fact differs from raw usage: ' + key);
    factMatches.push({ sessionId: f.sessionId, eventSeq: f.eventSeq, usageId: f.usageId, equalFields: ['input', 'output', 'cacheRead', 'cacheWrite', 'total'] });
  }
  check('nine-reported-meter-facts-field-equal-raw', factMatches.length === 9);
  for (const r of mainReported) {
    const rr = { ...r.usage }; const metered = (typeof r.time === 'number' ? r.time : Date.parse(r.time)) >= firstEpochMs; r.meteredEra = metered; r.inDatabase = reportedFacts.some((f) => f.sessionId === r.sessionId && f.eventSeq === r.eventSeq);
    if (metered) check('metered-main-reported-in-db:' + r.sessionId + ':' + r.eventSeq, r.inDatabase); else check('pre-meter-main-not-in-meter-facts:' + r.sessionId + ':' + r.eventSeq, !r.inDatabase);
  }
  const preMeterMain = mainReported.filter((r) => !r.meteredEra); const meteredMain = mainReported.filter((r) => r.meteredEra);
  check('raw-main-17-reported', mainReported.length === 17);
  check('raw-main-8-premeter-9-metered', preMeterMain.length === 8 && meteredMain.length === 9);
  check('main-reported-all-bucket-arithmetic-exact', mainReported.every((r) => r.usage.arithmeticExact));
  check('raw-main-unknown-6-attempts', raw.mainUnknown.length === 6);
  check('meter-missing-fact-is-fe-attempt', dbFacts.find((f) => f.status !== 'reported')?.sessionId === 'session-fe834639-a2cf-49f1-81e1-7ca2ef28d458');

  // Semantic auxiliary invocations: provider-reported values are copied verbatim; null buckets stay unknown.
  const semanticRows = semantics.map((s) => { const u = s.status === 'reported' ? extractSemanticUsage(s) : { state: s.status, usage: null }; return { semanticId: s.semantic_id, epoch: s.observer_epoch, purpose: s.purpose, provider: s.provider, model: s.model, status: s.status, outcome: s.outcome, errorCode: s.error_code, latencyMs: s.latency_ms, observedAt: s.observed_at, inputTokens: s.input_tokens, outputTokens: s.output_tokens, cacheReadTokens: s.cache_read_tokens, cacheWriteTokens: s.cache_write_tokens, totalTokens: s.total_tokens, rawUsageHash: s.raw_usage_hash, recordHash: s.record_hash, usage: u.usage, usageCompleteness: s.status === 'reported' ? (s.cache_read_tokens !== null && s.cache_write_tokens !== null ? 'four-buckets-present' : 'cache-buckets-unknown') : (s.status === 'malformed' ? 'unknown-malformed-usage' : 'not-captured') }; });
  check('semantic-rows-12', semanticRows.length === 12);
  check('semantic-reported-5-malformed-2-missing-5', semanticRows.filter((s) => s.status === 'reported').length === 5 && semanticRows.filter((s) => s.status === 'malformed').length === 2 && semanticRows.filter((s) => s.status === 'missing').length === 5);
  const semReported = semanticRows.filter((s) => s.status === 'reported'); const semTotals = { rows: semReported.length, inputTokens: sum(semReported.map((s) => s.inputTokens)), outputTokens: sum(semReported.map((s) => s.outputTokens)), cacheReadTokens: null, cacheWriteTokens: null, totalTokens: sum(semReported.map((s) => s.totalTokens)), reportedCacheFieldCount: sum(semReported.map((s) => s.cacheReadTokens === null ? 0 : 1)) + sum(semReported.map((s) => s.cacheWriteTokens === null ? 0 : 1)) };
  semTotals.knownInputPlusOutput = semTotals.inputTokens + semTotals.outputTokens; semTotals.unallocatedResidualTotalMinusKnownInputOutput = semTotals.totalTokens - semTotals.knownInputPlusOutput;
  check('semantic-cache-buckets-all-unknown', semReported.every((s) => s.cacheReadTokens === null && s.cacheWriteTokens === null));

  // Compaction provider calls: summary usage is the only captured provider usage for this auxiliary purpose.
  const compReported = raw.compactions.filter((c) => c.usageState === 'reported').map((c) => ({ ...c, usage: c.usage }));
  check('compaction-4-starts-3-reported-1-error-unknown', raw.compactions.length === 4 && compReported.length === 3 && raw.compactions.filter((c) => c.endOutcome === 'error' && c.usageState === 'not-captured').length === 1);
  check('compaction-reported-arithmetic-exact', compReported.every((c) => c.usage.arithmeticExact));
  check('title-request-signals-10-usage-not-captured', raw.titleRequests.length === 10 && raw.titleRequests.every((r) => !r.usageFieldsCaptured));

  // Dispatch and card materials.
  const rawCards = raw.cards;
  check('raw-card-deliveries-10', rawCards.length === 10);
  check('raw-card-text-hashes-verified-10', rawCards.every((c) => c.textShaMatchesDeclared));
  const receipts = receiptRows.map((r) => ({ receiptId: r.receipt_id, epoch: r.issuer_epoch, sessionId: r.session_id, materialId: r.material_id, issuanceId: r.material_id, issuanceIdNote: 'meter_injection_receipts.material_id is the raw-card source.materialId', slot: r.slot, form: r.form, schemaVersion: r.schema_version, contextEpoch: r.context_epoch, contentHash: r.content_hash, textSha256: r.text_sha256, textBytes: r.text_bytes, countState: r.count_state, tokenizerId: r.tokenizer_id, tokenCount: r.token_count, reportedTokenizerId: r.reported_tokenizer_id, reportedTokenCount: r.reported_token_count, deliveryId: r.delivery_id, revisionId: r.revision_id, threadId: r.thread_id, hostMessageId: r.host_message_id, createdAt: r.created_at }));
  check('db-receipts-5', receipts.length === 5);
  const receiptMatches = [];
  for (const receipt of receipts) {
    const card = rawCards.find((c) => c.materialId === receipt.materialId);
    assert.ok(card, 'receipt has no raw card source.materialId: ' + receipt.receiptId);
    assert.equal(card.textSha256, receipt.textSha256, 'receipt/card textSha256 mismatch'); assert.equal(card.textBytes, receipt.textBytes, 'receipt/card textBytes mismatch'); assert.equal(card.contentHash, receipt.contentHash, 'receipt/card contentHash mismatch'); assert.equal(card.deliveryId, receipt.deliveryId, 'receipt/card deliveryId mismatch'); assert.equal(card.revisionId, receipt.revisionId, 'receipt/card revisionId mismatch'); assert.equal(card.eventSeq ? true : false, true);
    receiptMatches.push({ materialId: receipt.materialId, receiptId: receipt.receiptId, rawSessionId: card.sessionId, rawEventSeq: card.eventSeq, matched: ['materialId', 'textSha256', 'textBytes', 'contentHash', 'deliveryId', 'revisionId'] });
  }
  check('all-5-receipts-match-raw-cards', receiptMatches.length === 5);
  // Work delivery ledger covers all ten minted cards, including the five earlier preflight-counted deliveries.
  const workMatches = rawCards.map((card) => { const d = work.deliveryRows.find((r) => r.delivery_id === card.deliveryId); assert.ok(d, 'raw card delivery absent from work_deliveries: ' + card.deliveryId); assert.equal(d.material_id, card.materialId, 'work delivery materialId mismatch'); assert.equal(d.text_sha256, card.textSha256, 'work delivery textSha256 mismatch'); assert.equal(d.revision_id, card.revisionId, 'work delivery revisionId mismatch'); return { deliveryId: d.delivery_id, materialId: d.material_id, sessionId: d.session_id, state: d.state, reason: d.reason, rawSessionId: card.sessionId, rawEventSeq: card.eventSeq, matched: ['deliveryId', 'materialId', 'textSha256', 'threadId', 'revisionId'] }; });
  check('all-10-raw-cards-match-work-deliveries', workMatches.length === 10);
  check('all-10-work-deliveries-adopted-with-three-attempts', work.deliveryRows.length === 10 && work.deliveryRows.every((d) => d.state === 'adopted' && d.delivered_at !== null && d.adopted_at !== null));
  check('work-delivery-attempts-30-reserve-ack-observe', work.deliveryAttempts.length === 3 && work.deliveryAttempts.every((a) => a.n === 10));
  check('work-deliveries-receipts-consistent-subset', receipts.every((r) => work.deliveryRows.some((d) => d.delivery_id === r.deliveryId && d.material_id === r.materialId)));
  const measuredRawCards = rawCards.filter((c) => c.sourceCountKind === 'tokenizer-measured'); const preflightRawCards = rawCards.filter((c) => c.sourceCountKind === 'preflight-estimate');
  check('raw-cards-5-measured-5-preflight-estimate', measuredRawCards.length === 5 && preflightRawCards.length === 5);
  check('measured-raw-cards-equal-receipts', measuredRawCards.every((c) => receipts.some((r) => r.materialId === c.materialId && r.tokenCount === c.sourceTokens)));
  for (const r of receipts) check('receipt-measured-tokenizer:' + r.receiptId, r.countState === 'measured' && r.tokenizerId === 'deepseek-v4-tokenizer' && safeInt(r.tokenCount));
  const preflightTokenSum = sum(preflightRawCards.map((c) => c.sourceTokens));
  const rawCardTotals = { durableCardDeliveryEvents: rawCards.length, bySourceCountKind: { 'tokenizer-measured': { events: measuredRawCards.length, sourceTokensSum: sum(measuredRawCards.map((c) => c.sourceTokens)) }, 'preflight-estimate': { events: preflightRawCards.length, sourceTokensSum: preflightTokenSum } }, allCardTextBytes: sum(rawCards.map((c) => c.textBytes)), receiptsMatchingRawCards: receipts.length, unmeteredRawCards: rawCards.length - receipts.length, provenanceNote: 'Raw durable user/message card events are minted deliveries, one per card text; repeated copies in later requests are the meter_dispatches/materials dimension, not extra user messages. Pre-meter raw cards have no rows in the supplied meter tables.' };

  const copies = materialRows.map((m) => ({ dispatchSeq: m.dispatch_seq, epoch: m.receipt_issuer_epoch, materialId: m.receipt_material_id, receiptId: m.receipt_id, observerEpoch: m.observer_epoch, messageIndex: m.message_index, lastMessageIndex: m.last_message_index, copyCount: m.copy_count, isNew: m.is_new === 1, slot: m.receipt_slot, countState: m.count_state, tokenizerId: m.tokenizer_id, tokenCount: m.token_count, receiptTokenCount: m.receipt_token_count, textBytes: m.text_bytes, textSha256: m.text_sha256, receiptTextSha256: m.receipt_text_sha256, recordHash: m.record_hash, receiptRecordHash: m.receipt_record_hash, createdAt: m.receipt_created_at }));
  check('dispatch-rows-10', dispatches.length === 10);
  check('material-copy-rows-18', copies.length === 18);
  check('all-material-copies-new-or-old-and-count1', copies.every((c) => safeInt(c.isNew ? 1 : 0) && c.copyCount === 1 && c.countState === 'measured' && c.tokenizerId === 'deepseek-v4-tokenizer'));
  const newCopies = copies.filter((c) => c.isNew); const oldCopies = copies.filter((c) => !c.isNew);
  check('material-new-rows-5', newCopies.length === 5); check('material-repeated-rows-13', oldCopies.length === 13);
  check('material-all-copies-join-receipts', copies.every((c) => receipts.some((r) => r.materialId === c.materialId && r.receiptId === c.receiptId && r.tokenCount === c.tokenCount && r.textSha256 === c.textSha256)));
  check('material-all-new-rows-unique-material', new Set(newCopies.map((c) => c.materialId)).size === 5);
  check('material-all-old-rows-match-prior-new-material', oldCopies.every((c) => { const firstSeq = copies.find((x) => x.isNew && x.materialId === c.materialId)?.dispatchSeq; return Number.isInteger(firstSeq) && firstSeq < c.dispatchSeq; }));
  const newTokenSum = sum(newCopies.map((c) => c.tokenCount)); const oldTokenSum = sum(oldCopies.map((c) => c.tokenCount)); const allCopyTokenSum = sum(copies.map((c) => c.tokenCount));
  check('material-new-token-sum-1337', newTokenSum === 1337); check('material-repeated-token-sum-2985', oldTokenSum === 2985); check('material-all-copy-token-sum-4322', allCopyTokenSum === 4322);
  const dispatchSummaries = dispatches.map((d) => { const rows = copies.filter((c) => c.dispatchSeq === d.dispatch_seq); const rids = [...new Set(rows.map((r) => r.receiptId))]; const rs = receipts.filter((r) => rids.includes(r.receiptId)); const sessions = [...new Set(rs.map((r) => r.sessionId))]; return { dispatchSeq: d.dispatch_seq, requestId: d.request_id, observerEpoch: d.observer_epoch, observedAt: d.observed_at, purpose: d.purpose, transport: d.transport, provider: d.provider, model: d.model, turn: d.turn, step: d.step, attempt: d.attempt, contextEpoch: d.context_epoch, bindingState: 'unbound', materialRowCount: rows.length, newRowCount: rows.filter((r) => r.isNew).length, repeatedRowCount: rows.filter((r) => !r.isNew).length, measuredTokensAllCopies: sum(rows.map((r) => r.tokenCount)), newMeasuredTokens: sum(rows.filter((r) => r.isNew).map((r) => r.tokenCount)), repeatedMeasuredTokens: sum(rows.filter((r) => !r.isNew).map((r) => r.tokenCount)), receiptIds: rows.map((r) => r.receiptId), materialIds: rows.map((r) => r.materialId), receiptSessionIds: sessions, slots: rows.map((r) => r.slot), tokenCounts: rows.map((r) => r.tokenCount) }; });
  check('dispatch-group-tokens-total-4322', sum(dispatchSummaries.map((d) => d.measuredTokensAllCopies)) === allCopyTokenSum);
  const perSessionCopy = {}; for (const ds of dispatchSummaries) { const sid = ds.receiptSessionIds.join(','); if (!perSessionCopy[sid]) perSessionCopy[sid] = { sessionId: sid, dispatchCount: 0, materialRows: 0, newRows: 0, repeatedRows: 0, copiesTokens: 0, newTokens: 0, repeatedTokens: 0 }; const x = perSessionCopy[sid]; x.dispatchCount++; x.materialRows += ds.materialRowCount; x.newRows += ds.newRowCount; x.repeatedRows += ds.repeatedRowCount; x.copiesTokens += ds.measuredTokensAllCopies; x.newTokens += ds.newMeasuredTokens; x.repeatedTokens += ds.repeatedMeasuredTokens; }

  const oldDb = db; db.close(); db = null; for (const f of beforeFiles) { const p = path.join(dbSourceDir, f.name); assert.equal(sha256(fs.readFileSync(p)), f.sha256, 'source SQLite changed (must be read-only): ' + f.name); check('sqlite-source-unchanged:' + f.name, true); }
  for (const file of rawFiles) check('raw-session-source-unchanged:' + path.basename(path.dirname(file)), sha256(fs.readFileSync(file)) === logShasBefore.get(file));
  fs.rmSync(tmpDir, { recursive: true, force: true }); tmpDir = null;

  const sids = raw.rawLogs.map((l) => l.sessionId);
  const c9 = raw.compactions.filter((c) => c.usageState === 'reported');
  const evidence = {
    schema: SCHEMA,
    scope: { title: 'M5 long-horizon replay and cumulative token accounting (captured evidence only)', newModelCalls: 0, productionOrProfileWrites: 0, sourceMutated: false, notes: ['Provider usage fields are copied from durable reported usage; no estimated usage is added to them.', 'Token count on continuation cards is tokenizer-measured or preflight-estimated text accounting, not provider usage.', 'DB observer links are unbound; no request id, turn, or provider billing identity is claimed.', 'No captured wire request payload exists here; repeated-history card copies are tracked materials, not the full provider prompt or a full prompt token decomposition.', 'M5 formal acceptance / comparable old-vs-new cost savings are not established by this replay.'] },
    inputIntegrity: { sessionLogCount: raw.rawLogs.length, sessionIds: sids, logs: raw.rawLogs, sqlite: { integrityCheck: work.integrityCheck, schemaVersion: work.schemaVersion, files: sqliteInventory } },
    mainRequests: { definition: 'assistant/message or assistant/attempt in captured session.v4 logs; assistant/message carries provider-reported usage; assistant/attempt usage is unknown if no usage captured.', reported: mainReported, unknown: raw.mainUnknown, totals: { attemptsEvidenced: mainReported.length + raw.mainUnknown.length, reportedCount: mainReported.length, unknownCount: raw.mainUnknown.length, preMeterReported: { sessions: [...new Set(preMeterMain.map((r) => r.sessionId))], count: preMeterMain.length, usage: summarizeUsage(preMeterMain) }, meteredReported: { sessions: [...new Set(meteredMain.map((r) => r.sessionId))], count: meteredMain.length, usage: summarizeUsage(meteredMain) }, allReported: summarizeUsage(mainReported), dbReportedFactCount: reportedFacts.length, dbMissingFactCount: dbFacts.length - reportedFacts.length } },
    meterUsageFacts: { rows: dbFacts, equalityChecks: factMatches, binding: { autoBindingStates: [...new Set(dbFacts.map((f) => f.autoBindingState))], allUnbound: dbFacts.every((f) => f.claimedRequestId === null && f.boundRequestId === null) } },
    semantic: { definition: 'Independent provider invocation for semantic continuity candidates, recorded in meter_semantic_invocations; not an injected main-loop card.', rows: semanticRows, counts: { rows: semanticRows.length, byStatus: Object.fromEntries(['reported', 'malformed', 'missing'].map((s) => [s, semanticRows.filter((r) => r.status === s).length])), byOutcome: Object.fromEntries(['success', 'failed'].map((s) => [s, semanticRows.filter((r) => r.outcome === s).length])), reportedOutcomeSuccess: semReported.filter((r) => r.outcome === 'success').length, reportedOutcomeFailed: semReported.filter((r) => r.outcome === 'failed').length, missingProviderError: semanticRows.filter((r) => r.errorCode === 'SEMANTIC_PROVIDER_PROVIDER_ERROR').length, missingRouteUnavailable: semanticRows.filter((r) => r.errorCode === 'SEMANTIC_PROVIDER_ROUTE_UNAVAILABLE').length }, reportedUsageTotals: semTotals, cacheUnknownNote: 'cache_read_tokens and cache_write_tokens are NULL in every reported semantic row; residual is not assigned to either cache bucket.' },
    compaction: { definition: 'compaction/start -> compaction/summary -> compaction/end auxiliary model lifecycle in the captured session.', attempts: raw.compactions, totals: { started: raw.compactions.length, reportedUsageCount: c9.length, knownUsage: c9.length ? summarizeUsage(c9) : null, failedAttemptWithoutUsageEvidence: raw.compactions.filter((c) => c.endOutcome === 'error' && c.usageState === 'not-captured').length, unknownUsageCount: raw.compactions.filter((c) => c.usageState !== 'reported').length }, unknownNote: 'The failed fourth compaction ended with a size error and emitted no summary/usage. Whether it made a billable provider call is not established; its usage is unknown, not zero.' },
    titleGeneration: { definition: 'session/title-llm-request auxiliary request signals in captured logs; separate from main and semantic/continuity.', requestSignals: raw.titleRequests, count: raw.titleRequests.length, usageFieldsCaptured: 0, usageState: 'not-captured', note: 'Usage is not recorded on these request events. They are disclosed separately, not added to reported totals or counted as zero-cost; successful billable execution is not established here.' },
    materials: { rawCardDeliveries: rawCards, rawCardTotals, receipts, receiptMatchesRawCards: receiptMatches, workDeliveryMatchesRawCards: workMatches, dispatchCopies: dispatchSummaries, allMaterialRows: copies, totals: { rawDurableCardEvents: rawCards.length, measuredRawCards: measuredRawCards.length, preflightEstimatedRawCards: preflightRawCards.length, preflightEstimatedSourceTokensSum: preflightTokenSum, dbReceipts: receipts.length, dbDispatchRows: dispatches.length, dbMaterialCopyRows: copies.length, newMaterialRows: newCopies.length, repeatedMaterialRows: oldCopies.length, newMaterialRowsMeasuredTokens: newTokenSum, repeatedCopyMeasuredTokens: oldTokenSum, allCopiesMeasuredTokensIncidences: allCopyTokenSum, byReceiptSession: Object.values(perSessionCopy) }, accountingIdentity: { checked: 'new rows (5) + repeated rows (13) = 18 rows; 1337 + 2985 = 4322 measured token incidences', holds: newCopies.length + oldCopies.length === copies.length && newTokenSum + oldTokenSum === allCopyTokenSum }, measurementNote: 'The five preflight-counted raw cards have work_deliveries adoption rows but no meter_injection_receipts rows; their source.tokens are estimates. The five metered receipts cover the later measured cards. card source.tokens and receipt.token_count measure card text only; they do not partition provider inputTokens/cacheReadTokens or outputTokens. New unique material measured tokens are not a per-request prompt increment when old materials are re-copied. Every dispatch material row joins its receipt for material identity.' },
    workLedger: work,
    protectionRulesAvailability: { schemaVersion: work.schemaVersion, tables: { m4_usage_events: work.counts.m4_usage_events ?? null, m4_injection_receipts: work.counts.m4_injection_receipts ?? null, gam_nodes: work.counts.gam_nodes ?? null, gam_edges: work.counts.gam_edges ?? null, experience_table_count: Object.entries(work.counts).filter(([k]) => /^experience/.test(k)).reduce((a, [, v]) => a + v, 0), l0_table_count: Object.entries(work.counts).filter(([k]) => /^l0_/.test(k)).reduce((a, [, v]) => a + v, 0) }, cardReceiptSlots: [...new Set(receipts.map((r) => r.slot))], note: 'Supplied SQLite is schema v3 and has no m4 usage/receipt table; all 5 receipts are continuation cards and the 10 card source kinds are engram-continuation-card. No independent protected-rule injection receipt is observable in these tables. This does not prove absence of any rule-like prose inside system/card text.' },
    combinedReportedTotals: { completeFourBucketRows: { categories: ['main17', 'compaction3'], rows: mainReported.length + c9.length, ...(() => { const a = summarizeUsage(mainReported), b = summarizeUsage(c9); return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens, cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens, totalTokens: a.totalTokens + b.totalTokens, fourBucketSum: a.fourBucketSum + b.fourBucketSum, totalEqualsFourBucketSum: a.totalTokens + b.totalTokens === a.fourBucketSum + b.fourBucketSum && a.allArithmeticExact && b.allArithmeticExact }; })() }, semanticReportedRowsWithUnknownCache: semTotals, note: 'Do not add semantic reported input/output/total into the four-bucket-complete total as if cache were zero: five semantic rows have NULL cache fields. Adoption in work_deliveries is a host delivery/observation state, not evidence that provider usage was captured or that the main response succeeded.' },
    verification: { ok: checks.every(Boolean), passedChecks: checks.length, checks },
  };
  assert.equal(evidence.mainRequests.totals.allReported.inputTokens, 57701); assert.equal(evidence.mainRequests.totals.allReported.outputTokens, 1821); assert.equal(evidence.mainRequests.totals.allReported.cacheReadTokens, 170624); assert.equal(evidence.mainRequests.totals.allReported.cacheWriteTokens, 0); assert.equal(evidence.mainRequests.totals.allReported.totalTokens, 230146);
  assert.equal(evidence.mainRequests.totals.preMeterReported.usage.totalTokens, 106228); assert.equal(evidence.mainRequests.totals.meteredReported.usage.totalTokens, 123918);
  assert.equal(evidence.semantic.reportedUsageTotals.totalTokens, 10255); assert.equal(evidence.semantic.reportedUsageTotals.unallocatedResidualTotalMinusKnownInputOutput, 1920);
  assert.equal(evidence.combinedReportedTotals.completeFourBucketRows.totalTokens, 270897);
  const json = JSON.stringify(evidence, null, 2) + '\n';
  if (args.out) { fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true }); fs.writeFileSync(args.out, json, 'utf8'); console.log(JSON.stringify({ ok: true, schema: SCHEMA, passedChecks: checks.length, evidence: args.out, mainReported: 17, mainUnknown: 6, semantic: semReported.length + '/12 reported; 2 malformed; 5 missing', compaction: '3/4 have reported usage; 1 unknown', titleSignals: raw.titleRequests.length, rawCardEvents: rawCards.length, receipts: receipts.length, materialCopies: copies.length, totals: { mainReported: evidence.mainRequests.totals.allReported, completeMainPlusCompaction: evidence.combinedReportedTotals.completeFourBucketRows, semanticKnown: semTotals } }, null, 2)); }
  else { const expected = fs.readFileSync(args['verify-evidence'], 'utf8'); const canonical = (s) => JSON.stringify(JSON.parse(s)); assert.equal(canonical(json), canonical(expected), 'existing evidence differs from fresh replay accounting'); console.log(JSON.stringify({ ok: true, schema: SCHEMA, verifiedEvidence: args['verify-evidence'], passedChecks: checks.length, byteIdentical: json === expected }, null, 2)); }
} catch (err) {
  try { db?.close(); } catch {}
  try { if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  console.error('M5_REPLAY_ACCOUNTING_FAILED: ' + (err && err.message ? err.message : String(err))); process.exitCode = 1;
}
