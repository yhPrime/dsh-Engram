#!/usr/bin/env node
// M4 S3: replay the 151 historical v5 candidates through the real capture + organize pipeline.
// Writes only under _tmp/m4-replay/<runId>/; never opens a real dataRoot or production database.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createEngramRuntime } from '../packages/adapters/dsh-engram/src/index.js';

export const REPLAY_VERSION = 'm4-replay-v1';
export const REPLAY_EXTRACTOR_ID = 'm4-replay-extractor';
export const REPLAY_POLICY_VERSION = 'm4-replay-policy-v1';
export const REPLAY_GOVERNANCE_KIND = 'replay';
export const REPLAY_EVENT_KIND = 'm4.replay.legacy-candidate';
export const REPLAY_SOURCE_KIND = 'm4-replay';
export const REPLAY_DEFAULT_MANIFEST = '_tmp/m4-replay/s0b-2026-12-25T1940/historical-151.json';
export const REPLAY_DEFAULT_SNAPSHOT = '_tmp/m4-replay/s0b-2026-12-25T1940/snapshot/engram.db';
export const REPLAY_OUTPUT_ROOT = '_tmp/m4-replay';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TYPE_KIND = Object.freeze({
  'memory.fact': 'memory',
  'experience.lesson': 'experience',
  'skill.entry': 'skill',
});
const REPLAYABLE_STATE = Object.freeze({ memory: 'candidate', experience: 'candidate', skill: 'draft' });
const TERMINAL_SOURCE_STATES = new Set(['superseded', 'retired', 'rejected', 'expired', 'deleted', 'archived']);
const OUTCOMES = ['active', 'dormant', 'skipped', 'rejected', 'duplicate', 'failed'];
const SKILL_REASON = 'skill-gate-unavailable';

// The legacy classifier still labels directly attributed preference/rule wording for the replay
// report only. M7 S5: it never stores "rule" as memory data.kind; rule directives are claimed by
// rule-pack later. Project facts, status reports, engineering constraints and one-off page wishes
// (e.g. "用户希望 P7...") stay unclassified.
const ZH_PREFERENCE = /用户(?:明确|长期)?(?:偏好|更偏好|倾向|更喜欢|喜欢|反感|反对|不接受)|用户只(?:清|用|使|接|保|处|要|在|有|认|把)|用户希望[^\n]{0,120}(?:类似|同类|以后|后续|每次|通常|一般|一律|始终)/;
const ZH_RULE = /用户(?:明确|多次|长期)?[^\n。；]{0,24}?(?:要求|指示|规定|约定|强调|坚持)/;
const EN_PREFERENCE = /\bthe user\s+(?:has\s+)?(?:explicitly\s+)?(?:prefers?|preferred|likes?|dislikes?|hates?|wants?|rejects?|objects? to|tends? to)\b/i;
const EN_RULE = /\bthe user\s+(?:has\s+)?(?:explicitly\s+)?(?:requires?|required|instructed|instructs?|stated|states?|specified|specifies|demands?|insists?|asked|asks?|told|tells?)\b/i;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function sha256File(filePath) {
  return sha256Hex(fs.readFileSync(filePath));
}

function toPosix(value) {
  return value.split(path.sep).join('/');
}

function displayPath(filePath) {
  const relative = path.relative(REPO_ROOT, filePath);
  if (relative.length > 0 && !relative.startsWith('..') && !path.isAbsolute(relative)) return toPosix(relative);
  return toPosix(filePath);
}

function replayError(code, message, cause) {
  const error = new Error(message);
  error.code = code;
  if (cause !== undefined) error.cause = cause;
  return error;
}

function errorInfo(error, fallbackCode) {
  let code = fallbackCode;
  let message = 'replay item failed';
  try {
    if (error && typeof error.code === 'string' && /^[A-Z0-9_.:-]{1,100}$/.test(error.code)) code = error.code;
    if (error && typeof error.message === 'string') message = error.message;
    else if (typeof error === 'string') message = error;
  } catch { /* keep safe fallback */ }
  message = message.replace(/[\u0000-\u001f\u007f]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  return { code, message: message || 'replay item failed' };
}

function writeJson(filePath, value) {
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function writeJsonl(filePath, rows) {
  fs.writeFileSync(filePath, rows.map((row) => JSON.stringify(row)).join('\n') + (rows.length > 0 ? '\n' : ''), 'utf8');
}

function readJson(filePath, label) {
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')); }
  catch (error) { throw replayError('REPLAY_SOURCE_INVALID', `${label} is not valid JSON: ${errorInfo(error, 'parse failed').message}`); }
  return parsed;
}

function validateRunId(runId) {
  if (typeof runId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(runId) || runId.includes('..')) {
    throw replayError('REPLAY_INVALID', 'runId must be 1..64 chars of letters, digits, dot, underscore or dash');
  }
  return runId;
}

export function validateReplayManifest(manifest) {
  if (!isPlainObject(manifest) || !Array.isArray(manifest.nodes)) {
    throw replayError('REPLAY_SOURCE_INVALID', 'manifest needs a nodes array');
  }
  if (typeof manifest.snapshotSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(manifest.snapshotSha256)) {
    throw replayError('REPLAY_SOURCE_INVALID', 'manifest snapshotSha256 must be a sha256 hex digest');
  }
  const counts = { memory: 0, experience: 0, skill: 0 };
  const ids = new Set();
  const nodes = manifest.nodes.map((raw, index) => {
    if (!isPlainObject(raw)) throw replayError('REPLAY_SOURCE_INVALID', `manifest node ${index} must be an object`);
    if (typeof raw.id !== 'string' || raw.id.trim().length === 0 || raw.id.length > 512 || /[\u0000-\u001f\u007f]/u.test(raw.id)) {
      throw replayError('REPLAY_SOURCE_INVALID', `manifest node ${index} id is invalid`);
    }
    if (ids.has(raw.id)) throw replayError('REPLAY_SOURCE_INVALID', `duplicate manifest node id: ${raw.id}`);
    ids.add(raw.id);
    const kind = TYPE_KIND[raw.typeId];
    if (!kind) throw replayError('REPLAY_SOURCE_INVALID', `unsupported manifest typeId at node ${raw.id}`);
    if (raw.kind !== undefined && raw.kind !== kind) throw replayError('REPLAY_SOURCE_INVALID', `manifest kind/typeId disagree at node ${raw.id}`);
    if (typeof raw.state !== 'string' || raw.state.length === 0) throw replayError('REPLAY_SOURCE_INVALID', `manifest state is missing at node ${raw.id}`);
    if (typeof raw.createdAt !== 'string' || Number.isNaN(Date.parse(raw.createdAt))) throw replayError('REPLAY_SOURCE_INVALID', `manifest createdAt is invalid at node ${raw.id}`);
    if (!Number.isSafeInteger(raw.revision) || raw.revision < 1) throw replayError('REPLAY_SOURCE_INVALID', `manifest revision is invalid at node ${raw.id}`);
    if (typeof raw.payloadSha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(raw.payloadSha256)) throw replayError('REPLAY_SOURCE_INVALID', `manifest payloadSha256 is invalid at node ${raw.id}`);
    if (raw.rank !== undefined && raw.rank !== index + 1) throw replayError('REPLAY_SOURCE_INVALID', `manifest rank/order disagree at node ${raw.id}`);
    counts[kind] += 1;
    return { ...raw, kind, rank: raw.rank ?? index + 1 };
  });
  const declared = manifest.counts;
  if (!isPlainObject(declared) || declared.total !== nodes.length
    || ['memory', 'experience', 'skill'].some((kind) => declared[kind] !== counts[kind])) {
    throw replayError('REPLAY_SOURCE_INVALID', 'manifest counts do not match nodes');
  }
  return { nodes, counts: { ...counts, total: nodes.length }, snapshotSha256: manifest.snapshotSha256 };
}

function readSourceRows(snapshotPath, nodes) {
  let db;
  try {
    db = new DatabaseSync(snapshotPath, { readOnly: true });
    db.exec('PRAGMA query_only = ON');
    const statement = db.prepare(
      'SELECT n.id AS id, n.type_id AS typeId, n.state AS state, n.revision AS revision, n.created_at AS createdAt, '
      + 'r.data_json AS dataJson FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id = n.id AND r.revision = n.revision WHERE n.id = ?',
    );
    const rows = new Map();
    for (const node of nodes) {
      const row = statement.get(node.id);
      if (!row) throw replayError('REPLAY_SOURCE_INVALID', `source row missing for node ${node.id}`);
      if (row.typeId !== node.typeId || row.state !== node.state || row.revision !== node.revision || row.createdAt !== node.createdAt) {
        throw replayError('REPLAY_SOURCE_INVALID', `source row metadata disagrees with manifest at node ${node.id}`);
      }
      if (typeof row.dataJson !== 'string') throw replayError('REPLAY_SOURCE_INVALID', `source payload missing at node ${node.id}`);
      const dataHash = sha256Hex(row.dataJson);
      if (dataHash !== node.payloadSha256) throw replayError('REPLAY_SOURCE_INVALID', `source payload hash disagrees with manifest at node ${node.id}`);
      let payload;
      try { payload = JSON.parse(row.dataJson); }
      catch { throw replayError('REPLAY_SOURCE_INVALID', `source payload is not valid JSON at node ${node.id}`); }
      if (!isPlainObject(payload)) throw replayError('REPLAY_SOURCE_INVALID', `source payload is not an object at node ${node.id}`);
      rows.set(node.id, { payload, dataHash });
    }
    return rows;
  } catch (error) {
    if (error && error.code === 'REPLAY_SOURCE_INVALID') throw error;
    throw replayError('REPLAY_SOURCE_INVALID', `cannot read isolated source snapshot: ${errorInfo(error, 'sqlite failure').message}`);
  } finally {
    if (db) { try { db.close(); } catch { /* best effort */ } }
  }
}

export function classifyMemoryData(data) {
  const title = typeof data?.title === 'string' ? data.title : '';
  const text = typeof data?.text === 'string' ? data.text : '';
  const prose = title + '\n' + text;
  const checks = [
    ['preference', ZH_PREFERENCE, 'explicit-user-preference'],
    ['rule', ZH_RULE, 'explicit-user-rule'],
    ['preference', EN_PREFERENCE, 'explicit-user-preference'],
    ['rule', EN_RULE, 'explicit-user-rule'],
  ];
  for (const [kind, pattern, evidence] of checks) {
    const match = prose.match(pattern);
    if (match) return { kind, evidence: [evidence], marker: match[0].replace(/\s+/g, ' ').trim().slice(0, 80) };
  }
  return { kind: null, evidence: [], marker: null };
}

function planClassification(kind, data) {
  if (kind === 'memory') {
    const inferred = classifyMemoryData(data);
    return {
      kind: inferred.kind,
      evidence: inferred.evidence,
      marker: inferred.marker,
      reasonCode: inferred.kind ? `inferred-memory-${inferred.kind}` : 'no-explicit-user-preference-or-rule',
    };
  }
  if (kind === 'experience') {
    return {
      kind: null,
      evidence: ['legacy-payload-has-no-independent-support-or-outcome'],
      marker: null,
      reasonCode: 'insufficient-independent-support-and-real-outcome',
    };
  }
  return {
    kind: null,
    evidence: ['skill-gate-unavailable'],
    marker: null,
    reasonCode: SKILL_REASON,
  };
}

export function buildReplayPlan(manifest, rows) {
  const normalized = validateReplayManifest(manifest);
  const items = [];
  const inventory = [];
  const excluded = { terminal: [], other: [] };
  for (const node of normalized.nodes) {
    const row = rows.get(node.id);
    if (!row) throw replayError('REPLAY_SOURCE_INVALID', `source row missing for node ${node.id}`);
    if (TERMINAL_SOURCE_STATES.has(node.state)) {
      excluded.terminal.push({ rank: node.rank, sourceId: node.id, kind: node.kind, typeId: node.typeId, state: node.state });
      inventory.push({ rank: node.rank, sourceId: node.id, kind: node.kind, typeId: node.typeId, state: node.state, disposition: 'excluded-terminal', expectedOutcome: 'excluded', reasonCode: 'terminal-history-not-resurrected' });
      continue;
    }
    if (node.state !== REPLAYABLE_STATE[node.kind]) {
      excluded.other.push({ rank: node.rank, sourceId: node.id, kind: node.kind, typeId: node.typeId, state: node.state });
      inventory.push({ rank: node.rank, sourceId: node.id, kind: node.kind, typeId: node.typeId, state: node.state, disposition: 'excluded-state', expectedOutcome: 'excluded', reasonCode: 'state-not-replayable' });
      continue;
    }
    const data = JSON.parse(JSON.stringify(row.payload));
    const classification = planClassification(node.kind, data);
    // Memory material is only fact/preference (or kind-absent). The report may still say the
    // heuristic recognised rule wording, but that label is never persisted as data.kind. An
    // inferred rule leaves the payload without a kind, so memory-gate-v1 cannot activate it.
    if (node.kind === 'memory') {
      if (classification.kind === 'preference') data.kind = 'preference';
      else if (classification.kind === 'rule') delete data.kind;
      if (data.kind !== undefined && !['fact', 'preference'].includes(data.kind)) delete data.kind;
    }
    const expectedOutcome = node.kind === 'skill' ? 'skipped' : node.kind === 'experience' ? 'dormant' : (data.kind === 'preference' ? 'active' : 'dormant');
    const sessionId = `m4-replay-${node.id}`;
    const seq = 1;
    const candidate = {
      candidateId: `m4-replay:${node.id}`,
      kind: node.kind,
      data,
      operation: node.kind === 'skill' ? 'draft' : 'remember',
      canonicalKey: `m4-replay:${node.typeId}:${node.id}`,
      independenceKey: `m4-replay:${node.kind}:${node.id}`,
      observedOutcome: null,
    };
    const item = {
      rank: node.rank,
      sourceId: node.id,
      sourceTypeId: node.typeId,
      sourceState: node.state,
      kind: node.kind,
      originCreatedAt: node.createdAt,
      payloadSha256: row.dataHash,
      classification,
      candidate,
      sessionId,
      seq,
      eventId: `${sessionId}:${seq}`,
      payloadRef: `replay://historical-151/${node.id}`,
      expectedOutcome,
      expectedReasonCode: classification.reasonCode,
    };
    items.push(item);
    inventory.push({
      rank: item.rank, sourceId: item.sourceId, kind: item.kind, typeId: item.sourceTypeId, state: item.sourceState,
      disposition: 'replayable', originCreatedAt: item.originCreatedAt, payloadSha256: item.payloadSha256,
      classification: item.classification,
      candidate: {
        candidateId: candidate.candidateId, eventId: item.eventId, kind: candidate.kind, operation: candidate.operation,
        canonicalKey: candidate.canonicalKey, independenceKey: candidate.independenceKey,
        observedOutcome: candidate.observedOutcome, dataKind: typeof candidate.data.kind === 'string' ? candidate.data.kind : null,
        payloadKeys: Object.keys(candidate.data),
      },
      expectedOutcome: item.expectedOutcome,
    });
  }
  return { items, inventory, excluded, counts: normalized.counts };
}

export function encodeReplayEnvelope(item) {
  return JSON.stringify({ replayVersion: REPLAY_VERSION, sourceId: item.sourceId, candidate: item.candidate });
}

export const replayExtractor = Object.freeze({
  id: REPLAY_EXTRACTOR_ID,
  policyVersion: REPLAY_POLICY_VERSION,
  extract(context) {
    const raw = context?.event?.text;
    let envelope;
    try { envelope = JSON.parse(raw); }
    catch { throw replayError('REPLAY_EXTRACTOR_INPUT', 'synthetic replay event does not contain a JSON envelope'); }
    if (!isPlainObject(envelope) || envelope.replayVersion !== REPLAY_VERSION || typeof envelope.sourceId !== 'string'
      || !isPlainObject(envelope.candidate)) {
      throw replayError('REPLAY_EXTRACTOR_INPUT', 'synthetic replay event envelope is invalid');
    }
    return { items: [{ ...envelope.candidate, sourceRefs: [context.event.eventId] }] };
  },
});

function aggregateExpected(items) {
  const byKind = {
    memory: { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 },
    experience: { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 },
    skill: { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 },
  };
  const totals = { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 };
  for (const item of items) {
    const outcome = item.expectedOutcome;
    if (!byKind[item.kind] || !Object.prototype.hasOwnProperty.call(byKind[item.kind], outcome)) {
      throw replayError('REPLAY_INTERNAL', `unexpected planned outcome ${outcome} for ${item.kind}`);
    }
    byKind[item.kind].total += 1;
    byKind[item.kind][outcome] += 1;
    totals.total += 1;
    totals[outcome] += 1;
  }
  return { totals, byKind };
}

// Rule wording is retained as replay intelligence only. These rows never imply a memory
// activation and are emitted for both dry-run and execute reports so S5/next replay can audit
// material that a future rule-pack claim pass may review.
function classifiedRuleMaterials(plan) {
  return plan.items.filter((item) => item.kind === 'memory' && item.classification.kind === 'rule').map((item) => ({
    rank: item.rank,
    sourceId: item.sourceId,
    title: typeof item.candidate.data.title === 'string' ? item.candidate.data.title : null,
    inferredKind: 'rule',
    evidence: item.classification.evidence,
    marker: item.classification.marker,
    storedDataKind: typeof item.candidate.data.kind === 'string' ? item.candidate.data.kind : null,
  }));
}

function aggregateRows(rows) {
  const byKind = {
    memory: { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 },
    experience: { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 },
    skill: { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 },
  };
  const totals = { total: 0, active: 0, dormant: 0, skipped: 0, rejected: 0, duplicate: 0, failed: 0 };
  for (const row of rows) {
    if (!byKind[row.kind] || !Object.prototype.hasOwnProperty.call(byKind[row.kind], row.outcome)) {
      throw replayError('REPLAY_INTERNAL', `unexpected recorded outcome ${row.outcome} for ${row.kind}`);
    }
    byKind[row.kind].total += 1;
    byKind[row.kind][row.outcome] += 1;
    totals.total += 1;
    totals[row.outcome] += 1;
  }
  return { totals, byKind };
}

function dryRunRow(item) {
  return {
    rank: item.rank, sourceId: item.sourceId, kind: item.kind, sourceTypeId: item.sourceTypeId, sourceState: item.sourceState,
    candidateId: item.candidate.candidateId, eventId: item.eventId, classification: item.classification,
    expectedOutcome: item.expectedOutcome, expectedReasonCode: item.expectedReasonCode,
    planned: {
      candidateKind: item.candidate.kind, operation: item.candidate.operation, canonicalKey: item.candidate.canonicalKey,
      independenceKey: item.candidate.independenceKey, observedOutcome: item.candidate.observedOutcome,
      dataKind: typeof item.candidate.data.kind === 'string' ? item.candidate.data.kind : null,
    },
  };
}

function makeSummaryBase({ mode, runId, source, manifestSha256, plan }) {
  return {
    replayVersion: REPLAY_VERSION,
    mode,
    status: 'ok',
    runId,
    generatedAt: new Date().toISOString(),
    source: { ...source, manifestSha256 },
    policy: {
      extractorId: REPLAY_EXTRACTOR_ID,
      policyVersion: REPLAY_POLICY_VERSION,
      memory: 'active only when legacy payload explicitly attributes a user preference or rule; otherwise dormant; no broad inference from project facts or normative prose',
      experience: 'built-in replay never invents outcome or independent support; payload-only candidates stay dormant unless raw evidence supplies >=2 independent supports plus a real helped/hurt outcome',
      skill: 'never active; gate unavailable -> skipped (' + SKILL_REASON + '); organizer leaves skill draft in draft state',
      terminal: 'terminal source records are excluded, never resurrected',
    },
    counts: {
      manifestTotal: plan.counts.total,
      manifestByKind: plan.counts,
      replayableTotal: plan.items.length,
      excludedTerminal: plan.excluded.terminal.length,
      excludedOther: plan.excluded.other.length,
      excludedTerminalRecords: plan.excluded.terminal,
      excludedOtherRecords: plan.excluded.other,
    },
    artifacts: { inventory: 'inventory.jsonl', runReport: 'run-report.jsonl', summary: 'summary.json' },
  };
}

async function executeReplay({ runId, runDir, manifestSha256, source, plan, extractor }) {
  const dataRoot = path.join(runDir, 'dataRoot');
  const chosenExtractor = extractor ?? replayExtractor;
  let runtime = null;
  try {
    runtime = await createEngramRuntime({
      dataRoot,
      autoProductionConfig: { extractor: chosenExtractor, extractorId: REPLAY_EXTRACTOR_ID, policyVersion: REPLAY_POLICY_VERSION },
    });
    const { sqliteStore: store, autoProduction: auto, graphOrganize: organizer, governance } = runtime.services;
    if (!store || !auto || !organizer || !governance) throw replayError('REPLAY_RUNTIME_UNAVAILABLE', 'isolated runtime did not provide replay services');
    const prior = governance.listRuns({}).filter((run) => run.kind === REPLAY_GOVERNANCE_KIND).length;
    const governanceRunId = `m4-replay:${runId}:${prior + 1}`;
    const started = governance.startRun({
      id: governanceRunId,
      kind: REPLAY_GOVERNANCE_KIND,
      cursorBefore: { replayVersion: REPLAY_VERSION, runId, manifestSha256, snapshotSha256: source.snapshotSha256, targetTotal: plan.items.length },
    });
    const rows = [];
    const errors = [];
    const captureSession = async (item) => {
      const observed = auto.observe({
        eventId: item.eventId, occurredAt: item.originCreatedAt, kind: REPLAY_EVENT_KIND, actorRole: 'system',
        payloadRef: item.payloadRef, sourceKind: REPLAY_SOURCE_KIND, text: encodeReplayEnvelope(item),
      });
      if (!observed || observed.accepted !== true) throw replayError('REPLAY_CAPTURE_FAILED', 'synthetic canonical event was not accepted');
      const queued = auto.enqueueHot({ sessionId: item.sessionId, throughSeq: item.seq });
      if (!queued || queued.status !== 'ok') throw replayError('REPLAY_CAPTURE_FAILED', 'synthetic canonical event could not be queued');
      const flushed = await auto.flushHot({ sessionId: item.sessionId, limit: 1 });
      const candidateRow = store.get('SELECT candidate_id FROM engram_auto_candidates WHERE candidate_id = ?', item.candidate.candidateId);
      if (!candidateRow) {
        const first = Array.isArray(flushed?.errors) && flushed.errors[0] ? `${flushed.errors[0].code ?? 'AUTO_ERROR'}: ${flushed.errors[0].message ?? ''}` : '';
        throw replayError('REPLAY_CAPTURE_FAILED', `candidate was not captured (status=${flushed?.status}, done=${flushed?.done})${first ? '; ' + first : ''}`);
      }
      return flushed;
    };
    for (const item of plan.items) {
      try {
        await captureSession(item);
        const result = await organizer.organizeCandidate(item.candidate.candidateId);
        if (!result || typeof result.status !== 'string') throw replayError('REPLAY_ORGANIZER_FAILED', 'organizer returned no status');
        if (item.kind === 'skill' && result.status === 'active') throw replayError('REPLAY_SKILL_ACTIVATED', 'skill must never activate while skill gate is unavailable');
        const outcome = item.kind === 'skill' && (result.status === 'dormant' || result.status === 'skipped') ? 'skipped' : result.status;
        if (!OUTCOMES.includes(outcome)) throw replayError('REPLAY_ORGANIZER_FAILED', 'organizer returned an unexpected status: ' + result.status);
        const threshold = result.threshold && typeof result.threshold === 'object' ? {
          decision: result.threshold.decision ?? null,
          rules: result.threshold.rules ?? [],
          reason: result.threshold.reason ?? null,
          policyVersion: result.threshold.policyVersion ?? null,
        } : null;
        rows.push({
          rank: item.rank, sourceId: item.sourceId, kind: item.kind, sourceTypeId: item.sourceTypeId,
          candidateId: item.candidate.candidateId, eventId: item.eventId, classification: item.classification,
          outcome, reasonCode: item.kind === 'skill' ? SKILL_REASON : (result.reason ?? result.errorCode ?? null),
          organizerStatus: result.status, decision: result.decision ?? null, nodeId: result.nodeId ?? null,
          supersedes: Array.isArray(result.supersedes) ? [...result.supersedes] : [],
          alreadyOrganized: result.alreadyOrganized === true, policyVersion: result.policyVersion ?? null,
          reviewer: result.reviewer ?? null, threshold, errorCode: result.errorCode ?? null, errorMessage: result.errorMessage ?? null,
        });
      } catch (error) {
        const info = errorInfo(error, 'REPLAY_ITEM_FAILED');
        rows.push({
          rank: item.rank, sourceId: item.sourceId, kind: item.kind, sourceTypeId: item.sourceTypeId,
          candidateId: item.candidate.candidateId, eventId: item.eventId, classification: item.classification,
          outcome: 'failed', reasonCode: info.code, organizerStatus: null, decision: null, nodeId: null, supersedes: [],
          alreadyOrganized: false, policyVersion: null, reviewer: null, threshold: null,
          errorCode: info.code, errorMessage: info.message,
        });
        errors.push({ sourceId: item.sourceId, candidateId: item.candidate.candidateId, code: info.code, message: info.message });
      }
    }
    const aggregated = aggregateRows(rows);
    const alreadyOrganized = rows.filter((row) => row.alreadyOrganized).length;
    const finalStatus = errors.length === 0 ? 'succeeded' : 'failed';
    const stats = {
      replayVersion: REPLAY_VERSION,
      runId,
      total: rows.length,
      outcomes: aggregated.totals,
      byKind: aggregated.byKind,
      alreadyOrganized,
      newlyProcessed: rows.filter((row) => !row.alreadyOrganized && row.outcome !== 'failed').length,
      failed: errors.length,
    };
    const finished = governance.finishRun({
      id: governanceRunId,
      status: finalStatus,
      cursorAfter: { processed: rows.length, completed: rows.length - errors.length, failed: errors.length, alreadyOrganized },
      stats,
    });
    return { rows, errors, aggregated, alreadyOrganized, started, finished, stats };
  } finally {
    if (runtime) { try { await runtime.dispose(); } catch { /* preserve primary result/error */ } }
  }
}

export async function runReplay(options = {}) {
  if (!isPlainObject(options)) throw replayError('REPLAY_INVALID', 'runReplay options must be an object');
  const mode = options.mode ?? 'dry-run';
  if (mode !== 'dry-run' && mode !== 'execute') throw replayError('REPLAY_INVALID', 'mode must be dry-run or execute');
  const runId = validateRunId(options.runId);
  const runDir = path.resolve(options.runDir ?? path.join(REPO_ROOT, REPLAY_OUTPUT_ROOT, runId));
  const manifestPath = path.resolve(options.manifestPath ?? path.join(REPO_ROOT, REPLAY_DEFAULT_MANIFEST));
  const snapshotPath = path.resolve(options.snapshotPath ?? path.join(REPO_ROOT, REPLAY_DEFAULT_SNAPSHOT));
  if (runDir === snapshotPath || runDir === manifestPath || path.resolve(runDir, 'source', 'engram.db') === snapshotPath) {
    throw replayError('REPLAY_INVALID', 'runDir must be an isolated directory separate from the source snapshot');
  }
  if (options.extractor !== undefined && mode !== 'execute') throw replayError('REPLAY_INVALID', 'extractor injection is only used by execute mode');
  const manifest = validateReplayManifest(readJson(manifestPath, 'manifest'));
  const manifestSha256 = sha256File(manifestPath);
  const snapshotSha256 = sha256File(snapshotPath);
  if (manifest.snapshotSha256.toLowerCase() !== snapshotSha256) {
    throw replayError('REPLAY_SOURCE_INVALID', 'snapshot sha256 does not match manifest snapshotSha256');
  }
  fs.mkdirSync(runDir, { recursive: true });
  const sourceDir = path.join(runDir, 'source');
  const copyPath = path.join(sourceDir, 'engram.db');
  fs.mkdirSync(sourceDir, { recursive: true });
  if (fs.existsSync(copyPath)) {
    const existingHash = sha256File(copyPath);
    if (existingHash !== snapshotSha256) throw replayError('REPLAY_SOURCE_INVALID', 'isolated source copy differs from the current source snapshot; use a new runId');
  } else {
    fs.copyFileSync(snapshotPath, copyPath);
  }
  const copySha256 = sha256File(copyPath);
  if (copySha256 !== snapshotSha256) throw replayError('REPLAY_SOURCE_INVALID', 'isolated source copy hash mismatch');
  const source = {
    snapshotPath: displayPath(snapshotPath),
    snapshotSha256,
    snapshotBytes: fs.statSync(snapshotPath).size,
    copiedTo: 'source/engram.db',
    copiedSha256: copySha256,
    snapshotUnmodified: sha256File(snapshotPath) === snapshotSha256,
  };
  writeJson(path.join(runDir, 'source-manifest.json'), {
    ...source,
    manifestPath: displayPath(manifestPath),
    manifestSha256,
    copiedAt: new Date().toISOString(),
  });
  const rows = readSourceRows(copyPath, manifest.nodes);
  const plan = buildReplayPlan(JSON.parse(fs.readFileSync(manifestPath, 'utf8')), rows);
  writeJsonl(path.join(runDir, 'inventory.jsonl'), plan.inventory);
  const base = makeSummaryBase({ mode, runId, source, manifestSha256, plan });
  if (mode === 'dry-run') {
    writeJsonl(path.join(runDir, 'run-report.jsonl'), plan.items.map(dryRunRow));
    const expected = aggregateExpected(plan.items);
    const activeMemory = plan.items.filter((item) => item.expectedOutcome === 'active' && item.kind === 'memory').map((item) => ({
      rank: item.rank, sourceId: item.sourceId, title: typeof item.candidate.data.title === 'string' ? item.candidate.data.title : null,
      inferredKind: item.classification.kind, evidence: item.classification.evidence, marker: item.classification.marker,
    }));
    const summary = {
      ...base,
      status: 'ok',
      expected: { total: expected.totals.total, ...expected.totals, byKind: expected.byKind },
      activeMemory,
      ruleMaterials: classifiedRuleMaterials(plan),
      note: 'dry-run copies the isolated source, verifies payload hashes, inventories and plans extraction only; it never creates a runtime/dataRoot or calls organizeCandidate on real 151 data',
    };
    writeJson(path.join(runDir, 'summary.json'), summary);
    return summary;
  }
  const executed = await executeReplay({ runId, runDir, manifestSha256, source, plan, extractor: options.extractor });
  writeJsonl(path.join(runDir, 'run-report.jsonl'), executed.rows);
  const summary = {
    ...base,
    status: executed.errors.length === 0 ? 'ok' : 'failed',
    outcomes: { total: executed.aggregated.totals.total, ...executed.aggregated.totals, alreadyOrganized: executed.alreadyOrganized },
    byKind: executed.aggregated.byKind,
    ruleMaterials: classifiedRuleMaterials(plan),
    errors: executed.errors,
    governanceRun: executed.finished,
  };
  writeJson(path.join(runDir, 'summary.json'), summary);
  return summary;
}

function usage() {
  return [
    'Usage: node scripts/m4-replay.mjs --dry-run|--execute --run-id <id>',
    `Sources: ${REPLAY_DEFAULT_MANIFEST} + ${REPLAY_DEFAULT_SNAPSHOT}`,
    `Output root: ${REPLAY_OUTPUT_ROOT}/<runId>/ (source copy, inventory, report, summary, isolated dataRoot on execute)`,
  ].join('\n');
}

export function parseCliArgs(argv) {
  let mode = null;
  let runId = null;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--dry-run') { if (mode) throw replayError('REPLAY_INVALID', 'choose exactly one of --dry-run or --execute'); mode = 'dry-run'; }
    else if (arg === '--execute') { if (mode) throw replayError('REPLAY_INVALID', 'choose exactly one of --dry-run or --execute'); mode = 'execute'; }
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--run-id') {
      if (index + 1 >= argv.length) throw replayError('REPLAY_INVALID', '--run-id needs a value');
      runId = argv[++index];
    } else throw replayError('REPLAY_INVALID', 'unknown argument: ' + arg);
  }
  if (help) return { help: true };
  if (!mode) mode = 'dry-run';
  if (!runId) throw replayError('REPLAY_INVALID', '--run-id is required');
  validateRunId(runId);
  return { help: false, mode, runId };
}

async function main() {
  let args;
  try { args = parseCliArgs(process.argv.slice(2)); }
  catch (error) { process.stderr.write(errorInfo(error, 'REPLAY_INVALID').message + '\n' + usage() + '\n'); process.exitCode = 2; return; }
  if (args.help) { process.stdout.write(usage() + '\n'); return; }
  const runDir = path.join(REPO_ROOT, REPLAY_OUTPUT_ROOT, args.runId);
  try {
    const summary = await runReplay({ mode: args.mode, runId: args.runId, runDir });
    process.stdout.write(JSON.stringify({
      mode: summary.mode, status: summary.status, runId: summary.runId, runDir: displayPath(runDir),
      expected: summary.expected ?? summary.outcomes ?? null,
      governanceRun: summary.governanceRun?.id ?? null,
    }, null, 2) + '\n');
    if (summary.status !== 'ok') process.exitCode = 1;
  } catch (error) {
    process.stderr.write(JSON.stringify(errorInfo(error, 'REPLAY_FAILED')) + '\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
