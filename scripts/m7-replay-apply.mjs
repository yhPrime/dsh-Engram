#!/usr/bin/env node
// M7 S4r: apply the real-snapshot replay policy through application APIs.
// Writes ONLY to an isolated working copy under _tmp/m7/impl/s4r/work (or a throwaway preview copy).
// The real Engram directory is never opened here; the snapshot is made once by s4r/snapshot.ps1.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createEngramRuntime } from '../packages/adapters/dsh-engram/src/index.js';
import { classifyMemoryData } from './m4-replay.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const S4R_ROOT = path.join(REPO_ROOT, '_tmp', 'm7', 'impl', 's4r');
export const SNAPSHOT_DIR = path.join(S4R_ROOT, 'snapshot');
export const WORK_ROOT = path.join(S4R_ROOT, 'work');
export const DEFAULT_WORK_DIR = path.join(WORK_ROOT, 'trial');
export const REAL_DIR = path.resolve(os.homedir(), '.dsh', 'engram');
export const APPLY_VERSION = 'm7-s4r-apply-v2';
export const APPLY_ACTOR = 'm7-s4r-apply';
export const APPLY_REVIEWER = 'm7-s4r-apply-trial';
export const RETIRE_REASON = 'migrated-to-rule-pack';
export const APPLY_EXTRACTOR_ID = 'm7-s4r-apply-extractor';
export const APPLY_POLICY_VERSION = APPLY_VERSION;
export const APPLY_EVENT_KIND = 'm7.s4r-apply.memory-rule';
export const APPLY_SOURCE_KIND = 'm7-s4r-apply';
export const APPLY_GOVERNANCE_KIND = 'm7.s4r-apply-trial';
export const PREFERENCE_ATTRIBUTION_POLICY_VERSION = 'm7-s4r-pref-attribution-v1';
const TRIO = Object.freeze(['engram.db', 'engram.db-wal', 'engram.db-shm']);
const WORK_MARKER = '.s4r-work.json';
const MEMORY_TYPE_ID = 'memory.fact';
const EXPERIENCE_TYPE_ID = 'experience.lesson';
const SKILL_TYPE_ID = 'skill.entry';
const RULE_TYPE_ID = 'rule.directive';
const INDEX_TYPES = new Set([MEMORY_TYPE_ID, EXPERIENCE_TYPE_ID, SKILL_TYPE_ID, RULE_TYPE_ID]);
// Deliberately excludes background-jobs and presentation adapters: a probe showed the default
// runtime's background-jobs attach writes enabled=0 to three rows. This reduced manifest boots
// with an unchanged full logical digest (probe-min-result.json), so only our explicit actions write.
export const APPLY_MANIFEST = Object.freeze([
  'sqlite-store', 'content-fs', 'schema-registry', 'gam-graph', 'write-gate', 'governance',
  'feature-switch-hub', 'memory-pack', 'experience-pack', 'skill-pack', 'rule-pack',
  'embedding-local', 'index-engine', 'disclosure-gate', 'auto-production', 'graph-organize',
]);

export class ApplyError extends Error {
  constructor(code, message) { super(message); this.name = 'ApplyError'; this.code = code; }
}
function fail(code, message) { throw new ApplyError(code, message); }
function isPlainObject(value) { return Boolean(value) && typeof value === 'object' && !Array.isArray(value); }
function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function canonical(value, seen = new Set()) {
  if (value === null) return 'null';
  if (value === undefined) return '"__undefined__"';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  if (typeof value === 'bigint') return JSON.stringify(value.toString() + 'n');
  if (value instanceof Uint8Array) return JSON.stringify({ $blobBase64: Buffer.from(value).toString('base64') });
  if (typeof value !== 'object') return JSON.stringify(String(value));
  if (seen.has(value)) throw new Error('canonical value contains a cycle');
  seen.add(value);
  let text;
  if (Array.isArray(value)) text = '[' + value.map((item) => canonical(item, seen)).join(',') + ']';
  else text = '{' + Object.keys(value).sort().map((key) => JSON.stringify(key) + ':' + canonical(value[key], seen)).join(',') + '}';
  seen.delete(value);
  return text;
}
function posixRelative(target) { return path.relative(REPO_ROOT, target).split(path.sep).join('/'); }
function errorInfo(error) {
  const code = error && typeof error.code === 'string' && /^[A-Z0-9_.:-]{1,100}$/.test(error.code) ? error.code : 'S4R_APPLY_FAILED';
  return { code, message: String(error?.message ?? error).replace(/[\u0000-\u001f\u007f]+/gu, ' ').slice(0, 1000) };
}
function headCommit() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });
  return result.status === 0 ? result.stdout.trim() : null;
}
function fileHashes(dir) {
  return Object.fromEntries(TRIO.map((name) => {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return [name, null];
    const bytes = fs.readFileSync(file);
    return [name, { bytes: bytes.length, sha256: sha256(bytes) }];
  }));
}

// ---------------------------------------------------------------------------
// Path confinement. Reject the real profile and anything that resolves outside S4R.
// ---------------------------------------------------------------------------
function isSameOrInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function assertNotReal(target, label) {
  for (const form of [path.resolve(target), (() => { let p = path.resolve(target); while (!fs.existsSync(p)) p = path.dirname(p); return fs.realpathSync.native(p); })()]) {
    if (isSameOrInside(REAL_DIR, form) || isSameOrInside(form, REAL_DIR) && form === REAL_DIR) fail('S4R_REAL_PATH_FORBIDDEN', `${label} must never be the real Engram directory or inside it: ${target}`);
    if (path.resolve(form).toLowerCase() === REAL_DIR.toLowerCase()) fail('S4R_REAL_PATH_FORBIDDEN', `${label} must never be the real Engram directory: ${target}`);
  }
}
function confineTo(root, target, label, { allowRoot = false } = {}) {
  const rootAbs = path.resolve(root);
  const abs = path.resolve(target);
  if (!isSameOrInside(rootAbs, abs) || (!allowRoot && abs === rootAbs)) fail('S4R_PATH_OUTSIDE_AUTHORIZED_ROOT', `${label} is outside the authorized S4R root: ${target}`);
  assertNotReal(abs, label);
  fs.mkdirSync(rootAbs, { recursive: true });
  const rootReal = fs.realpathSync.native(rootAbs);
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const existingReal = fs.realpathSync.native(probe);
  if (!isSameOrInside(rootReal, existingReal)) fail('S4R_PATH_SYMLINK_ESCAPE', `${label} resolves outside the authorized S4R root: ${target}`);
  if (fs.existsSync(abs) && !isSameOrInside(rootReal, fs.realpathSync.native(abs))) fail('S4R_PATH_SYMLINK_ESCAPE', `${label} resolves outside the authorized S4R root: ${target}`);
  return abs;
}
export function validateOutPath(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) fail('S4R_INVALID_ARGUMENT', '--out must be a non-empty path under _tmp/m7/impl/s4r');
  const abs = confineTo(S4R_ROOT, path.resolve(REPO_ROOT, raw), '--out');
  if (fs.existsSync(abs)) fail('S4R_OUT_EXISTS', 'refusing to overwrite existing evidence output: ' + raw);
  return abs;
}
function validateWorkPath(raw) {
  if (typeof raw !== 'string' || raw.trim().length === 0) fail('S4R_INVALID_ARGUMENT', '--work must be a non-empty path under _tmp/m7/impl/s4r/work');
  const workRoot = confineTo(S4R_ROOT, WORK_ROOT, 'work root');
  const abs = confineTo(WORK_ROOT, path.resolve(REPO_ROOT, raw), '--work');
  if (abs === workRoot) fail('S4R_WORK_PATH_INVALID', '--work must name a child directory below work/, not work/ itself');
  if (isSameOrInside(abs, SNAPSHOT_DIR) || isSameOrInside(path.resolve(SNAPSHOT_DIR), abs)) fail('S4R_SNAPSHOT_PROTECTED', '--work may not be the snapshot or one of its ancestors');
  assertNotReal(abs, '--work');
  return abs;
}

// ---------------------------------------------------------------------------
// Snapshot-derived copies. The snapshot directory is read only here.
// ---------------------------------------------------------------------------
function copyFromSnapshot(dst) {
  if (fs.existsSync(dst)) fail('S4R_COPY_EXISTS', 'refusing to overwrite existing copy: ' + dst);
  for (const name of TRIO) if (!fs.existsSync(path.join(SNAPSHOT_DIR, name))) fail('S4R_SNAPSHOT_INCOMPLETE', 'snapshot is missing ' + name);
  fs.mkdirSync(dst, { recursive: true });
  const copied = {};
  for (const name of TRIO) {
    const from = path.join(SNAPSHOT_DIR, name);
    const to = path.join(dst, name);
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    copied[name] = { bytes: fs.statSync(to).size, sha256: sha256(fs.readFileSync(to)) };
  }
  return copied;
}
function ensureRunWork(workDir) {
  // confineTo already resolved every existing component; create only inside that real root.
  if (!fs.existsSync(workDir)) {
    const copied = copyFromSnapshot(workDir);
    fs.writeFileSync(path.join(workDir, WORK_MARKER), JSON.stringify({
      schema: 'engram.m7.s4r.work-copy.v1', createdAt: new Date().toISOString(),
      snapshotDir: posixRelative(SNAPSHOT_DIR), copiedFromSnapshot: copied,
      note: 'Isolated S4r trial copy. NEVER point --work at the real profile.',
    }, null, 2) + '\n', 'utf8');
    return { bootstrapped: true };
  }
  const marker = path.join(workDir, WORK_MARKER);
  if (!fs.existsSync(marker) || !fs.existsSync(path.join(workDir, 'engram.db'))) fail('S4R_WORK_NOT_A_COPY', 'existing --work is not a script-created S4r work copy (marker missing): ' + workDir);
  return { bootstrapped: false };
}

// ---------------------------------------------------------------------------
// Read-only state snapshots.
// ---------------------------------------------------------------------------
function withReadOnly(dbPath, fn) {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: 5000 });
  try { db.exec('PRAGMA query_only = ON'); return fn(db); }
  finally { db.close(); }
}
export function logicalState(dbPath) {
  return withReadOnly(dbPath, (db) => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name);
    const digest = crypto.createHash('sha256');
    const rowCounts = {};
    for (const name of tables) {
      const rows = db.prepare('SELECT * FROM "' + name.replaceAll('"', '""') + '"').all().map((row) => canonical(row)).sort();
      rowCounts[name] = rows.length;
      digest.update(name + '\0' + rows.length + '\0');
      for (const row of rows) digest.update(row + '\n');
      digest.update('\0');
    }
    return { logicalSha256: digest.digest('hex'), userTableCount: tables.length, rowCounts };
  });
}
function inspectState(dbPath) {
  return withReadOnly(dbPath, (db) => {
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => row.integrity_check);
    const rawNodes = db.prepare('SELECT n.id,n.type_id,n.schema_version,n.revision,n.state,n.created_at,n.updated_at,r.data_json,r.actor,r.reason FROM gam_nodes n JOIN gam_node_revisions r ON r.node_id=n.id AND r.revision=n.revision ORDER BY n.id').all();
    const nodes = rawNodes.map((row) => {
      let data; try { data = JSON.parse(row.data_json); } catch { data = null; }
      return { id: row.id, typeId: row.type_id, schemaVersion: row.schema_version, revision: row.revision, state: row.state, createdAt: row.created_at, updatedAt: row.updated_at, actor: row.actor ?? null, reason: row.reason ?? null, dataSha256: sha256(canonical(data)), title: typeof data?.title === 'string' ? data.title : (typeof data?.name === 'string' ? data.name : null), dataKind: data && Object.prototype.hasOwnProperty.call(data, 'kind') ? data.kind : null };
    });
    const byTypeState = {};
    for (const n of nodes) { const k = n.typeId + '|' + n.state; byTypeState[k] = (byTypeState[k] ?? 0) + 1; }
    const count = (table) => db.prepare('SELECT COUNT(*) AS n FROM "' + table + '"').get().n;
    const batches = db.prepare('SELECT status,COUNT(*) AS n FROM engram_auto_batches GROUP BY status ORDER BY status').all().map((row) => ({ status: row.status, n: row.n }));
    const memoryKinds = {};
    const memoryStates = {};
    for (const n of nodes.filter((x) => x.typeId === MEMORY_TYPE_ID)) {
      const k = String(n.dataKind); memoryKinds[k] = (memoryKinds[k] ?? 0) + 1;
      memoryStates[n.state] = (memoryStates[n.state] ?? 0) + 1;
    }
    const nodeDigest = crypto.createHash('sha256').update(nodes.map((n) => canonical(n)).sort().join('\n')).digest('hex');
    return {
      integrity, nodeCount: nodes.length, nodeStateSha256: nodeDigest, byTypeState, memoryKinds, memoryStates, nodes,
      governance: { reviews: count('governance_reviews'), evidence: count('governance_evidence'), sources: count('governance_sources'), runs: count('governance_runs') },
      auto: { events: count('engram_auto_events'), batches, candidates: count('engram_auto_candidates') },
      index: { docs: count('engram_index_docs'), fts: count('engram_index_fts') },
    };
  });
}
function stateSummary(state) {
  // Aggregate + per-node facts; text is never copied into the result.
  return state;
}

// ---------------------------------------------------------------------------
// Replay policy: rulePack.claim is the authority for rules; m4-replay's exported classifier is
// reused for preference/other and for showing the legacy lexical label. A claimed rule wins
// even when the old classifier returned null (one such possessive "The user's ... must" exists).
// ---------------------------------------------------------------------------
// S4r attribution ruling: a legacy preference keyword is only a candidate. Activating a
// preference requires an explicit user subject governing a preference predicate in the SAME
// sentence, with the subject at a clause boundary. This rejects nominal mentions such as
// "须明确用户偏好/规则证据" in a progress report. The legacy classifier is kept unchanged for
// diagnostics and candidate recall; it is not an authority for active state.
const PREFERENCE_SENTENCE_PUNCTUATION = new Set(['。', '！', '？', '!', '?', '；', ';']);
function preferenceSentencesOf(value) {
  const out = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    const boundary = char === '\n' || PREFERENCE_SENTENCE_PUNCTUATION.has(char)
      || (char === '.' && (index + 1 === value.length || /\s/u.test(value[index + 1])));
    if (!boundary) continue;
    const piece = value.slice(start, index + 1).trim();
    if (piece) out.push(piece);
    start = index + 1;
  }
  const tail = value.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}
function isAttributionClauseStart(sentence, index) {
  if (index === 0) return true;
  let cursor = index - 1;
  while (cursor >= 0 && /[\s\u3000]/u.test(sentence[cursor])) cursor -= 1;
  if (cursor < 0) return true;
  return /[。！？!?；;，,：:\n]/u.test(sentence[cursor]);
}
const ZH_PREFERENCE_DIRECT = /^[\s\u3000]*(?:明确|长期)?[\s\u3000]*(更偏好|偏好|更喜欢|喜欢|倾向|反感|反对|不接受)/u;
const ZH_PREFERENCE_ONLY = /^[\s\u3000]*只(?:清|用|使|接|保|处|要|在|有|认|把)/u;
const ZH_HOPE_DIRECT = /^[\s\u3000]*希望/u;
const ZH_HOPE_CONTINUATION = /类似|同类|以后|后续|每次|通常|一般|一律|始终/u;
// Precision guard for Chinese nominal compounds: "用户偏好统计/字段/占比" names a
// metric or a schema field, not an attributed preference. Likewise "偏好已纳入统计"
// reports bookkeeping about preferences. These are mentions, not user predications.
const ZH_PREFERENCE_NOMINAL_AFTER = /^(?:的|性|度|率|数|量|统计|测试|数据|记录|列表|设置|配置|字段|标签|模型|指标|分布|数量|排名|情况|相关|调研|分析|汇总|报表|报告|覆盖|命中|评分|通过率)|^已(?:经)?(?:被)?(?:纳入|计入|列入|记录|统计|汇总|显示|确认|标记)|^(?:共|共有|共计|有)\s*\d|^为(?=[\s\u3000]*[\d零一二三四五六七八九十])/u;
const EN_PREFERENCE_DIRECT = /\b(the\s+user)\s+(?:(has)\s+)?(?:(explicitly)\s+)?(prefers?|preferred|likes?|dislikes?|hates?|wants?|rejects?|objects?\s+to|tends?\s+to)\b/giu;
function preferenceAttributionOccurrences(sentence) {
  const found = [];
  for (const subject of sentence.matchAll(/用户/gu)) {
    if (!isAttributionClauseStart(sentence, subject.index)) continue;
    const tail = sentence.slice(subject.index + 2);
    let match = ZH_PREFERENCE_DIRECT.exec(tail);
    if (match) {
      if (ZH_PREFERENCE_NOMINAL_AFTER.test(tail.slice(match[0].length))) continue;
      found.push({ attributed: true, marker: ('用户' + tail.slice(0, match[0].length)).replace(/\s+/gu, ' ').trim() });
      continue;
    }
    match = ZH_PREFERENCE_ONLY.exec(tail);
    if (match) {
      found.push({ attributed: true, marker: ('用户' + tail.slice(0, match[0].length)).replace(/\s+/gu, ' ').trim() });
      continue;
    }
    const hope = ZH_HOPE_DIRECT.exec(tail);
    if (hope && ZH_HOPE_CONTINUATION.test(tail.slice(hope[0].length, 120))) {
      found.push({ attributed: true, marker: '用户希望' });
    }
  }
  for (const match of sentence.matchAll(EN_PREFERENCE_DIRECT)) {
    if (isAttributionClauseStart(sentence, match.index)) {
      found.push({ attributed: true, marker: match[0].replace(/\s+/gu, ' ').trim() });
    }
  }
  return found;
}
export function classifyPreferenceAttribution(data) {
  const legacy = classifyMemoryData(data);
  const legacyMarker = legacy.marker ?? null;
  if (legacy.kind !== 'preference') {
    return { policyVersion: PREFERENCE_ATTRIBUTION_POLICY_VERSION, candidate: false, accepted: false, reason: 'not-a-legacy-preference-candidate', marker: null, legacyMarker };
  }
  const prose = (typeof data?.title === 'string' ? data.title : '') + '\n' + (typeof data?.text === 'string' ? data.text : '');
  for (const sentence of preferenceSentencesOf(prose)) {
    const accepted = preferenceAttributionOccurrences(sentence).find((entry) => entry.attributed === true);
    if (accepted) {
      return { policyVersion: PREFERENCE_ATTRIBUTION_POLICY_VERSION, candidate: true, accepted: true, reason: 'same-sentence-user-subject-preference-marker', marker: accepted.marker, legacyMarker };
    }
  }
  return { policyVersion: PREFERENCE_ATTRIBUTION_POLICY_VERSION, candidate: true, accepted: false, reason: 'no-explicit-same-sentence-user-attributed-preference', marker: null, legacyMarker };
}

function expectedStateForRule(claim, verdict) {
  const conditional = claim.data.conditional === true;
  const reasons = Array.isArray(verdict.reasons) ? verdict.reasons : [];
  if (verdict.decision === 'active' && !conditional && reasons.length === 1 && reasons[0] === 'explicit-claim-rule') return 'L1';
  if (verdict.decision === 'dormant' && conditional && reasons.includes('conditional-review')) return 'L2';
  fail('S4R_RULE_GATE_UNSUPPORTED', 'rule gate returned an unexpected verdict for claimed material: ' + JSON.stringify({ decision: verdict.decision, reasons, conditional }));
}
function analyze(runtime) {
  const { gamGraph: graph, memoryPack: memory, experiencePack: experience, rulePack: rules } = runtime.services;
  for (const [name, value] of Object.entries({ gamGraph: graph, memoryPack: memory, experiencePack: experience, rulePack: rules })) if (!value) fail('S4R_RUNTIME_UNAVAILABLE', 'runtime missing service ' + name);
  const all = graph.listNodes({});
  const nodes = all.filter((n) => [MEMORY_TYPE_ID, EXPERIENCE_TYPE_ID, SKILL_TYPE_ID].includes(n.typeId)).sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')) || String(a.id).localeCompare(String(b.id)));
  const existingRules = all.filter((n) => n.typeId === RULE_TYPE_ID && n.schemaVersion === 1);
  const rulesByData = new Map();
  for (const r of existingRules) {
    const k = canonical(r.data); if (!rulesByData.has(k)) rulesByData.set(k, []); rulesByData.get(k).push(r);
  }
  const rows = [];
  for (const node of nodes) {
    const base = { sourceId: node.id, sourceTypeId: node.typeId, sourceSchemaVersion: node.schemaVersion, sourceState: node.state, sourceRevision: node.revision, sourceCreatedAt: node.createdAt ?? null, title: typeof node.data?.title === 'string' ? node.data.title : (typeof node.data?.name === 'string' ? node.data.name : null), textSha256: typeof node.data?.text === 'string' ? sha256(node.data.text) : null, dataKeys: Object.keys(node.data ?? {}).sort() };
    if (node.typeId === MEMORY_TYPE_ID) {
      const legacy = classifyMemoryData(node.data);
      const preferenceAttribution = classifyPreferenceAttribution(node.data);
      const claims = rules.claim(node);
      if (!Array.isArray(claims) || claims.length > 1) fail('S4R_CLAIM_MULTIPLICITY', 'unexpected rule claim multiplicity for ' + node.id);
      const baseWithCls = { ...base, legacyClassification: { kind: legacy.kind, evidence: [...(legacy.evidence ?? [])], marker: legacy.marker ?? null }, preferenceAttribution };
      if (claims.length === 1) {
        const claim = claims[0];
        if (claim.kind !== 'rule' || claim.operation !== 'remember' || claim.evidence !== 'explicit-user-rule') fail('S4R_CLAIM_SHAPE', 'unexpected claim shape for ' + node.id);
        const verdict = rules.assessGate(claim);
        const level = expectedStateForRule(claim, verdict);
        const ruleState = level === 'L1' ? 'active' : 'draft';
        const matching = rulesByData.get(canonical(claim.data)) ?? [];
        const expectedRules = existingRules.filter((r) => r.data && canonical(r.data) === canonical(claim.data));
        if (node.state === 'candidate') {
          if (expectedRules.length > 0) fail('S4R_PARTIAL_RULE_EXISTS', 'source still candidate but rule output already exists for ' + node.id);
          rows.push({ ...baseWithCls, category: level === 'L1' ? 'rule-L1' : 'rule-L2', expectedOutcome: level === 'L1' ? 'rule-L1-active' : 'rule-L2-conditional-draft', expectedTargetState: ruleState, action: { kind: 'claim-rule-and-retire-source', sourceId: node.id, expectedRevision: node.revision, level }, ruleClaim: { candidateId: claim.candidateId, canonicalKey: claim.canonicalKey, conditional: claim.data.conditional === true, evidence: claim.evidence, extractor: claim.extractor, policyVersion: claim.policyVersion, dataSha256: sha256(canonical(claim.data)), data: claim.data }, gates: { rule: { decision: verdict.decision, reasons: [...verdict.reasons], policyVersion: verdict.policyVersion } }, applied: null });
        } else if (node.state === 'retired') {
          const matches = matching.filter((r) => r.state === ruleState);
          if (matches.length !== 1) fail('S4R_RETIRED_SOURCE_WITHOUT_RULE', 'retired source has ' + matches.length + ' matching ' + ruleState + ' rule nodes (want 1): ' + node.id);
          rows.push({ ...baseWithCls, category: level === 'L1' ? 'rule-L1' : 'rule-L2', expectedOutcome: level === 'L1' ? 'rule-L1-active' : 'rule-L2-conditional-draft', expectedTargetState: ruleState, action: null, alreadyApplied: { ruleNodeId: matches[0].id, ruleState: matches[0].state, sourceState: node.state }, ruleClaim: { candidateId: claim.candidateId, canonicalKey: claim.canonicalKey, conditional: claim.data.conditional === true, evidence: claim.evidence, extractor: claim.extractor, policyVersion: claim.policyVersion, dataSha256: sha256(canonical(claim.data)), data: claim.data }, gates: { rule: { decision: verdict.decision, reasons: [...verdict.reasons], policyVersion: verdict.policyVersion } }, applied: null });
        } else fail('S4R_UNEXPECTED_SOURCE_STATE', 'rule-material source is neither candidate nor retired: ' + node.id + '/' + node.state);
      } else if (preferenceAttribution.accepted === true) {
        const enriched = { ...node.data, kind: 'preference' };
        const memoryVerdict = memory.assessGate({ kind: 'memory', operation: 'remember', data: enriched });
        if (memoryVerdict.decision !== 'active' || !memoryVerdict.reasons.includes('explicit-remember-preference')) fail('S4R_PREFERENCE_GATE_NOT_ACTIVE', 'preference was not accepted by memory gate: ' + node.id + ' ' + JSON.stringify(memoryVerdict));
        if (node.state === 'candidate') rows.push({ ...baseWithCls, category: 'preference', expectedOutcome: 'active-preference', action: { kind: 'promote-preference', sourceId: node.id, expectedRevision: node.revision }, gates: { memory: { decision: memoryVerdict.decision, reasons: [...memoryVerdict.reasons], policyVersion: memoryVerdict.policyVersion, evaluatedData: 'original text/title plus kind=preference (classification input; the original revision is promoted unchanged)' } }, applied: null });
        else if (node.state === 'active') rows.push({ ...baseWithCls, category: 'preference', expectedOutcome: 'active-preference', action: null, alreadyApplied: { state: node.state, revision: node.revision }, gates: { memory: { decision: memoryVerdict.decision, reasons: [...memoryVerdict.reasons], policyVersion: memoryVerdict.policyVersion, evaluatedData: 'original text/title plus kind=preference (classification input; the original revision is promoted unchanged)' } }, applied: null });
        else fail('S4R_UNEXPECTED_SOURCE_STATE', 'preference source is neither candidate nor active: ' + node.id + '/' + node.state);
      } else {
        const memoryVerdict = memory.assessGate({ kind: 'memory', operation: 'remember', data: node.data });
        const weakRuleVerdict = legacy.kind === 'rule' ? rules.assessGate({ kind: 'rule', operation: 'remember', data: node.data }) : null;
        if (memoryVerdict.decision === 'active') fail('S4R_DORMANT_GATE_BECAME_ACTIVE', 'non-preference memory unexpectedly active: ' + node.id + ' ' + JSON.stringify(memoryVerdict));
        if (node.state !== 'candidate') fail('S4R_UNEXPECTED_SOURCE_STATE', 'dormant memory source is not candidate: ' + node.id + '/' + node.state);
        rows.push({ ...baseWithCls, category: legacy.kind === 'rule' ? 'rule-weak' : 'memory-dormant', expectedOutcome: legacy.kind === 'rule' ? 'rule-weak-no-output' : 'dormant-memory', action: null, gates: { memory: { decision: memoryVerdict.decision, reasons: [...memoryVerdict.reasons], policyVersion: memoryVerdict.policyVersion }, ...(weakRuleVerdict ? { weakRule: { decision: weakRuleVerdict.decision, reasons: [...weakRuleVerdict.reasons], policyVersion: weakRuleVerdict.policyVersion } } : {}) }, applied: null });
      }
    } else if (node.typeId === EXPERIENCE_TYPE_ID) {
      const verdict = experience.assessGate({ kind: 'experience', operation: 'remember', nodeId: node.id, data: node.data });
      if (node.state !== 'candidate' || verdict.decision !== 'dormant') fail('S4R_EXPERIENCE_NOT_DORMANT', 'experience candidate did not assess dormant without evidence: ' + node.id + ' state=' + node.state + ' ' + JSON.stringify(verdict));
      rows.push({ ...base, category: 'experience-dormant', expectedOutcome: 'dormant-experience', action: null, gates: { experience: { decision: verdict.decision, reasons: [...verdict.reasons], policyVersion: verdict.policyVersion, schemaUnchanged: true } }, applied: null });
    } else if (node.typeId === SKILL_TYPE_ID) {
      if (node.state !== 'draft') fail('S4R_SKILL_NOT_DRAFT', 'skill entry is not draft: ' + node.id + '/' + node.state);
      rows.push({ ...base, category: 'skill-untouched', expectedOutcome: 'untouched-skill-draft', action: null, applied: null });
    }
  }
  const byCat = (category) => rows.filter((row) => row.category === category);
  const pref = byCat('preference').length;
  const l1 = byCat('rule-L1').length; const l2 = byCat('rule-L2').length; const weak = byCat('rule-weak').length;
  const memDormant = byCat('memory-dormant').length; const expDormant = byCat('experience-dormant').length; const skill = byCat('skill-untouched').length;
  const byType = { memory: rows.filter((r) => r.sourceTypeId === MEMORY_TYPE_ID).length, experience: rows.filter((r) => r.sourceTypeId === EXPERIENCE_TYPE_ID).length, skill: rows.filter((r) => r.sourceTypeId === SKILL_TYPE_ID).length };
  if (pref + l1 + l2 + weak + memDormant + expDormant + skill !== rows.length) fail('S4R_CATEGORY_ACCOUNTING', 'classification categories do not partition source nodes');
  const actionRows = rows.filter((r) => r.action);
  const expected = {
    sourceNodes: rows.length, byType,
    activePreferences: pref,
    rules: { claimed: l1 + l2, L1Active: l1, L2ConditionalDraft: l2, weakNoOutput: weak },
    dormant: { memoryOther: memDormant, experience: expDormant, ruleWeakNoOutput: weak, totalCandidate: memDormant + expDormant + weak },
    untouched: { skillDraft: skill },
    sourcePartitionSum: pref + l1 + l2 + weak + memDormant + expDormant + skill,
    projectedGraph: { beforeNodes: rows.length, ruleNodesCreated: l1 + l2, afterNodes: rows.length + l1 + l2, preferencesBecameActive: pref, sourcesRetired: l1 + l2, memoryCandidatesRemaining: memDormant + weak, experienceCandidatesRemaining: expDormant, skillDraftsRemaining: skill },
    plannedActions: { promotePreference: actionRows.filter((r) => r.action.kind === 'promote-preference').length, claimRuleAndRetireSource: actionRows.filter((r) => r.action.kind === 'claim-rule-and-retire-source').length, total: actionRows.length },
    preferenceAttributionPolicy: PREFERENCE_ATTRIBUTION_POLICY_VERSION,
    preferenceAttributionNote: 'm4-replay classifyMemoryData is reused unchanged only as a diagnostic label and preference candidate recall. A legacy preference candidate becomes active only when classifyPreferenceAttribution finds a clause-initial user subject directly governing a preference predicate in the same sentence; unattributed nominal/progress mentions stay dormant. rulePack.claim is evaluated for every memory source and is authoritative for rules; a claimed rule wins even if the legacy label was null.',
    legacyClassifierNote: 'legacy labels are reported unchanged for audit; only attributed preferences are promoted.',
    dormantNote: 'dormant is a gate verdict, not a stored state. Memory/experience candidates remain state=candidate; weak rule material produces no rule node and its memory source also remains candidate.',
  };
  return { rows, expected, sourceNodeIds: rows.map((r) => r.sourceId) };
}

function extractorFactory(getRuntime) {
  return Object.freeze({
    id: APPLY_EXTRACTOR_ID, policyVersion: APPLY_POLICY_VERSION,
    extract(context) {
      const raw = context?.event?.text;
      let envelope;
      try { envelope = JSON.parse(raw); } catch { fail('S4R_EXTRACTOR_INPUT', 'synthetic apply event does not contain a JSON envelope'); }
      if (!isPlainObject(envelope) || envelope.applyVersion !== APPLY_VERSION || typeof envelope.sourceNodeId !== 'string') fail('S4R_EXTRACTOR_INPUT', 'synthetic apply event envelope is invalid');
      const runtime = getRuntime();
      if (!runtime) fail('S4R_EXTRACTOR_NOT_READY', 'isolated apply runtime is not ready');
      const original = runtime.services.gamGraph.getNode(envelope.sourceNodeId);
      if (!original || original.typeId !== MEMORY_TYPE_ID || original.schemaVersion !== 1) fail('S4R_EXTRACTOR_INPUT', 'apply source node is unavailable or not memory.fact@1');
      const claims = runtime.services.rulePack.claim(original);
      if (!Array.isArray(claims) || claims.length !== 1) fail('S4R_EXTRACTOR_INPUT', 'apply claim must yield exactly one candidate for ' + original.id);
      const c = claims[0];
      return { items: [{ candidateId: c.candidateId, kind: c.kind, data: c.data, operation: c.operation, canonicalKey: c.canonicalKey, sourceRefs: [original.id], independenceKey: c.independenceKey, observedOutcome: null }] };
    },
  });
}

function checksFor({ mode, expected, actions, before, after, rows, appliedRows, index, rebuild, governanceStarted, modeResult }) {
  const checks = [];
  const push = (id, ok, detail) => checks.push({ id, ok: ok === true, detail });
  push('integrity-check-ok', after.integrity.length > 0 && after.integrity.every((x) => x === 'ok'), JSON.stringify(after.integrity));
  push('source-partition-sum', expected.sourcePartitionSum === expected.sourceNodes, String(expected.sourcePartitionSum) + ' = ' + expected.sourceNodes);
  if (mode === 'dry-run') {
    push('dry-run-nodes-not-mutated', before.nodeCount === after.nodeCount && before.nodeStateSha256 === after.nodeStateSha256, 'nodes=' + after.nodeCount + ' node-state-hash same=' + (before.nodeStateSha256 === after.nodeStateSha256));
    push('dry-run-no-index-rebuild', index.rebuilt === false && rebuild === null && before.index.docs === after.index.docs && before.index.fts === after.index.fts, 'docs=' + after.index.docs + ' fts=' + after.index.fts + ' rebuilt=false');
    return checks;
  }
  const activePrefs = after.nodes.filter((n) => n.typeId === MEMORY_TYPE_ID && n.state === 'active').map((n) => n.id).sort();
  const wantActive = rows.filter((r) => r.category === 'preference').map((r) => r.sourceId).sort();
  push('active-preferences-exact-set', canonical(activePrefs) === canonical(wantActive), 'actual=' + activePrefs.length + ' expected=' + wantActive.length);
  const rejectedPreferenceRows = rows.filter((r) => r.preferenceAttribution?.candidate === true && r.preferenceAttribution.accepted !== true);
  const promotedRows = rows.filter((r) => r.category === 'preference' || r.action?.kind === 'promote-preference' || r.applied?.action === 'promote-preference');
  push('unattributed-preference-candidates-never-promoted', rejectedPreferenceRows.length > 0 && rejectedPreferenceRows.every((r) => r.category === 'memory-dormant' && r.action === null && r.applied === null), 'rejected candidates=' + rejectedPreferenceRows.length + ' categories=' + canonical(rejectedPreferenceRows.map((r) => [r.title, r.category, r.preferenceAttribution.reason])));
  push('every-promoted-preference-has-same-sentence-attribution', promotedRows.length === expected.activePreferences && promotedRows.every((r) => r.preferenceAttribution?.candidate === true && r.preferenceAttribution.accepted === true && r.preferenceAttribution.marker), 'attributed/promoted=' + promotedRows.length + ' expected=' + expected.activePreferences);
  const l1Nodes = after.nodes.filter((n) => n.typeId === RULE_TYPE_ID && n.state === 'active');
  const l2Nodes = after.nodes.filter((n) => n.typeId === RULE_TYPE_ID && n.state === 'draft');
  push('rule-L1-active-count', l1Nodes.length === expected.rules.L1Active, 'actual=' + l1Nodes.length + ' expected=' + expected.rules.L1Active);
  push('rule-L2-draft-count', l2Nodes.length === expected.rules.L2ConditionalDraft, 'actual=' + l2Nodes.length + ' expected=' + expected.rules.L2ConditionalDraft);
  push('rule-weak-no-output', rows.filter((r) => r.category === 'rule-weak').every((r) => after.nodes.find((n) => n.id === r.sourceId)?.state === 'candidate') && expected.rules.weakNoOutput === rows.filter((r) => r.category === 'rule-weak').length, 'weak=' + expected.rules.weakNoOutput + ' their memory sources remain candidate');
  const wantCandidates = expected.dormant.totalCandidate;
  const memCandidates = after.nodes.filter((n) => n.typeId === MEMORY_TYPE_ID && n.state === 'candidate');
  const expCandidates = after.nodes.filter((n) => n.typeId === EXPERIENCE_TYPE_ID && n.state === 'candidate');
  push('dormant-memory-sources-remain-candidate', memCandidates.length === expected.dormant.memoryOther + expected.rules.weakNoOutput, 'actual=' + memCandidates.length + ' expected=' + (expected.dormant.memoryOther + expected.rules.weakNoOutput));
  push('dormant-experience-sources-remain-candidate', expCandidates.length === expected.dormant.experience, 'actual=' + expCandidates.length + ' expected=' + expected.dormant.experience);
  push('total-dormant-sources-remain-candidate', memCandidates.length + expCandidates.length === wantCandidates, 'actual=' + (memCandidates.length + expCandidates.length) + ' expected=' + wantCandidates);
  const skillNodes = after.nodes.filter((n) => n.typeId === SKILL_TYPE_ID);
  const beforeSkill = before.nodes.filter((n) => n.typeId === SKILL_TYPE_ID);
  push('skill-drafts-untouched', skillNodes.length === expected.untouched.skillDraft && canonical(skillNodes.map((n) => [n.id, n.state, n.revision, n.dataSha256]).sort()) === canonical(beforeSkill.map((n) => [n.id, n.state, n.revision, n.dataSha256]).sort()), 'count=' + skillNodes.length + ' state/rev/data unchanged');
  const expUnchanged = canonical(before.nodes.filter((n) => n.typeId === EXPERIENCE_TYPE_ID).map((n) => [n.id, n.state, n.revision, n.dataSha256]).sort()) === canonical(after.nodes.filter((n) => n.typeId === EXPERIENCE_TYPE_ID).map((n) => [n.id, n.state, n.revision, n.dataSha256]).sort());
  push('experience-schema-and-records-unchanged', expUnchanged, 'all ' + expected.dormant.experience + ' experience.lesson rows keep state/rev/data');
  const afterById = new Map(after.nodes.map((n) => [n.id, n]));
  for (const r of appliedRows) {
    if (!r.applied) continue;
    const src = afterById.get(r.sourceId);
    if (r.applied.action === 'promote-preference') {
      push('applied-preference:' + r.sourceId, src && src.state === 'active' && src.revision === r.sourceRevision + 1, 'state=' + src?.state + ' rev=' + src?.revision);
    } else {
      const rule = afterById.get(r.applied.ruleNodeId);
      push('applied-rule-node:' + r.sourceId, rule && rule.typeId === RULE_TYPE_ID && rule.state === r.applied.ruleState && rule.revision === r.applied.ruleRevision && rule.dataSha256 === r.ruleClaim.dataSha256, 'ruleNode=' + r.applied.ruleNodeId + ' state=' + rule?.state);
      push('retired-rule-source:' + r.sourceId, src && src.state === 'retired' && src.revision === r.sourceRevision + 1 && src.actor === APPLY_ACTOR && src.reason === RETIRE_REASON, 'state=' + src?.state + ' rev=' + src?.revision + ' actor=' + src?.actor + ' reason=' + src?.reason);
    }
  }
  // The preference dataSha equality is exact: promotion does not rewrite data.
  for (const r of appliedRows.filter((x) => x.applied?.action === 'promote-preference')) {
    const beforeNode = before.nodes.find((n) => n.id === r.sourceId); const afterNode = afterById.get(r.sourceId);
    push('promoted-preference-data-unchanged:' + r.sourceId, Boolean(beforeNode && afterNode && beforeNode.dataSha256 === afterNode.dataSha256), 'original revision payload retained');
  }
  const sourceSetSame = canonical(before.nodes.filter((n) => n.typeId !== RULE_TYPE_ID).map((n) => n.id).sort()) === canonical(after.nodes.filter((n) => n.typeId !== RULE_TYPE_ID).map((n) => n.id).sort());
  const wantsWrite = actions.length > 0;
  push('source-node-set-unchanged', sourceSetSame, 'non-rule nodes before=' + before.nodes.filter((n) => n.typeId !== RULE_TYPE_ID).length + ' after=' + after.nodes.filter((n) => n.typeId !== RULE_TYPE_ID).length);
  push('node-count-delta-matches-rule-output', wantsWrite ? after.nodeCount === before.nodeCount + expected.projectedGraph.ruleNodesCreated : after.nodeCount === before.nodeCount, 'before=' + before.nodeCount + ' after=' + after.nodeCount + ' projected rule nodes=' + expected.projectedGraph.ruleNodesCreated + ' writes=' + wantsWrite);
  push('index-docs-fts-counts-match-after-nodes', after.index.docs === after.nodeCount && after.index.fts === after.nodeCount, 'docs=' + after.index.docs + ' fts=' + after.index.fts + ' nodes=' + after.nodeCount);
  if (wantsWrite) push('index-docs-fts-counts-match-rebuild', index.rebuilt && rebuild && rebuild.indexed === after.index.docs && after.index.docs === after.index.fts, 'rebuilt=' + Boolean(index.rebuilt) + ' result=' + JSON.stringify(rebuild ?? null));
  else push('second-pass-no-rebuild', index.rebuilt === false && rebuild === null, 'already-applied copy skips index.rebuild()');
  return checks;
}

async function applyOnCopy({ mode, workDir, reviewer }) {
  let scratch = null;
  let targetDir;
  let bootstrap = null;
  if (mode === 'dry-run') {
    scratch = path.join(WORK_ROOT, '.dry-run-preview-' + process.pid + '-' + Date.now());
    scratch = confineTo(WORK_ROOT, scratch, 'dry-run scratch');
    copyFromSnapshot(scratch);
    targetDir = scratch;
    bootstrap = { kind: 'ephemeral-preview-copy', removedBeforeReturn: true };
  } else {
    fs.mkdirSync(WORK_ROOT, { recursive: true });
    bootstrap = ensureRunWork(workDir);
    targetDir = workDir;
  }
  const dbPath = path.join(targetDir, 'engram.db');
  const beforeRaw = fileHashes(targetDir);
  let result = {
    schema: 'engram.m7.s4r.apply-result.v1', applyVersion: APPLY_VERSION, mode,
    status: 'running', startedAt: new Date().toISOString(), head: headCommit(),
    policy: {
      actor: APPLY_ACTOR, retireReason: RETIRE_REASON, reviewer, classifier: 'scripts/m4-replay.mjs export classifyMemoryData (unchanged)',
      ruleAuthority: 'runtime.services.rulePack.claim on every memory.fact source; rulePack.assessGate decides L1 active vs L2 conditional draft',
      preferences: 'legacy preference is only candidate recall; classifyPreferenceAttribution requires a same-sentence clause-initial user subject + preference marker, then memoryPack.assessGate(active) -> memoryPack.promote on the original candidate (data unchanged, reviewer recorded); unattributed mentions remain dormant',
      dormant: 'no state write: memory/experience stay candidate; weak rule material emits no rule; skill drafts untouched',
      backgroundJobsAndUiMounted: false,
    },
    target: { kind: mode === 'dry-run' ? 'throwaway preview copy' : 'isolated work copy', path: posixRelative(targetDir), workMarker: mode === 'run' ? WORK_MARKER : null, bootstrap },
    snapshot: { dir: posixRelative(SNAPSHOT_DIR), files: fileHashes(SNAPSHOT_DIR) },
    manifest: [...APPLY_MANIFEST], before: { rawFiles: beforeRaw },
  };
  let runtime = null; let runtimeRef = null; let governanceRunId = null; let governanceStarted = false; let governanceFinished = false;
  let analysis; let beforeState; let beforeLogicalAlias;
  try {
    beforeLogicalAlias = logicalState(dbPath);
    beforeState = inspectState(dbPath);
    result.before.logical = beforeLogicalAlias;
    result.before.state = beforeState;
    if (beforeState.integrity.length === 0 || !beforeState.integrity.every((x) => x === 'ok')) fail('S4R_INTEGRITY_BAD', 'isolated copy integrity_check is not ok');
    const extractor = extractorFactory(() => runtimeRef);
    runtime = await createEngramRuntime({ dataRoot: targetDir, manifest: [...APPLY_MANIFEST], autoProductionConfig: { extractor, extractorId: APPLY_EXTRACTOR_ID, policyVersion: APPLY_POLICY_VERSION } });
    runtimeRef = runtime;
    const { sqliteStore: store, memoryPack: memory, rulePack: rules, autoProduction: auto, graphOrganize: organizer, gamGraph: graph, governance, indexEngine: index } = runtime.services;
    for (const [name, value] of Object.entries({ sqliteStore: store, memoryPack: memory, rulePack: rules, autoProduction: auto, graphOrganize: organizer, gamGraph: graph, governance, indexEngine: index })) if (!value) fail('S4R_RUNTIME_UNAVAILABLE', 'runtime is missing required service ' + name);
    if (path.resolve(store.location) !== path.resolve(dbPath)) fail('S4R_RUNTIME_TARGET_MISMATCH', 'runtime store does not point at the authorized isolated copy: ' + String(store.location));
    const serviceList = Object.keys(runtime.services).filter((name) => runtime.services[name] !== undefined).sort();
    result.runtime = { manifest: [...APPLY_MANIFEST], mountedServices: serviceList, storeLocation: posixRelative(path.resolve(store.location)), bootedOn: posixRelative(targetDir) };
    analysis = analyze(runtime);
    result.expected = analysis.expected;
    result.rows = analysis.rows;
    result.actions = analysis.rows.filter((r) => r.action).map((r) => ({ ...r.action, title: r.title, category: r.category, expectedOutcome: r.expectedOutcome }));
    result.applied = [];
    result.index = { rebuilt: false, rebuild: null };
    result.governanceRun = null;
    result.dryRun = mode === 'dry-run';
    result.writes = 0;
    if (mode === 'dry-run') {
      result.status = 'ok';
      result.note = 'dry-run booted the reduced runtime on a throwaway copy, read gates through application APIs and performed no apply call, no review, no event enqueue, no index rebuild';
    } else {
      const actions = analysis.rows.filter((r) => r.action);
      if (actions.length > 0) {
        governanceRunId = APPLY_GOVERNANCE_KIND + ':' + new Date().toISOString().replace(/[:.]/g, '-') + ':' + process.pid;
        governance.startRun({
          id: governanceRunId, kind: APPLY_GOVERNANCE_KIND,
          cursorBefore: { applyVersion: APPLY_VERSION, target: posixRelative(targetDir), expected: analysis.expected, beforeLogicalSha256: beforeLogicalAlias.logicalSha256, beforeNodeStateSha256: beforeState.nodeStateSha256 },
        });
        governanceStarted = true;
        result.governanceRun = { id: governanceRunId, kind: APPLY_GOVERNANCE_KIND, status: 'running' };
        for (const row of actions) {
          const current = graph.getNode(row.sourceId);
          if (!current || current.typeId !== row.sourceTypeId || current.revision !== row.sourceRevision || current.state !== 'candidate') fail('S4R_SOURCE_CHANGED', 'source changed while applying: ' + row.sourceId);
          if (row.action.kind === 'promote-preference') {
            const note = 'M7 S4r isolated snapshot trial: explicit-preference classification accepted by memory-gate-v1; trial reviewer identity, not a human production approval';
            const promoted = memory.promote({ nodeId: row.sourceId, expectedRevision: current.revision, reviewer, note });
            const afterNode = graph.getNode(row.sourceId);
            if (!promoted || afterNode.state !== 'active' || afterNode.revision !== current.revision + 1) fail('S4R_PROMOTE_READBACK', 'promote did not yield active revision+1 for ' + row.sourceId);
            if (canonical(afterNode.data) !== canonical(current.data)) fail('S4R_PROMOTE_DATA_CHANGED', 'promote unexpectedly rewrote payload for ' + row.sourceId);
            const review = governance.listReviews({ nodeId: row.sourceId }).find((entry) => entry.decision === 'approve' && entry.reviewer === reviewer);
            if (!review) fail('S4R_REVIEW_RECORD_MISSING', 'no approve review was recorded for ' + row.sourceId);
            row.applied = { action: 'promote-preference', fromState: current.state, toState: afterNode.state, fromRevision: current.revision, toRevision: afterNode.revision, dataUnchanged: true, reviewId: review.id, reviewDecision: review.decision, reviewer: review.reviewer, note };
            result.applied.push({ sourceId: row.sourceId, title: row.title, ...row.applied });
          } else if (row.action.kind === 'claim-rule-and-retire-source') {
            const claims = rules.claim(current);
            if (!Array.isArray(claims) || claims.length !== 1 || claims[0].candidateId !== row.ruleClaim.candidateId || claims[0].canonicalKey !== row.ruleClaim.canonicalKey) fail('S4R_CLAIM_CHANGED', 'rule claim changed while applying for ' + row.sourceId);
            const claim = claims[0];
            const verdict = rules.assessGate(claim);
            const level = expectedStateForRule(claim, verdict);
            if (level !== row.action.level) fail('S4R_RULE_VERDICT_CHANGED', 'rule verdict level changed for ' + row.sourceId);
            const wantRuleState = level === 'L1' ? 'active' : 'draft';
            const sessionId = APPLY_SOURCE_KIND + ':' + row.sourceId;
            const eventId = sessionId + ':1';
            const envelope = { applyVersion: APPLY_VERSION, sourceNodeId: row.sourceId, sourceRevision: current.revision, canonicalKey: claim.canonicalKey };
            const observed = auto.observe({ eventId, occurredAt: current.createdAt ?? new Date().toISOString(), kind: APPLY_EVENT_KIND, actorRole: 'system', payloadRef: row.sourceId, sourceKind: APPLY_SOURCE_KIND, text: JSON.stringify(envelope) });
            if (!observed || observed.accepted !== true) fail('S4R_EVENT_NOT_ACCEPTED', 'synthetic rule-material event was not accepted for ' + row.sourceId);
            const queued = auto.enqueueHot({ sessionId, throughSeq: 1 });
            if (!queued || queued.status !== 'ok') fail('S4R_EVENT_NOT_QUEUED', 'synthetic rule-material event was not queued for ' + row.sourceId + ': ' + JSON.stringify(queued));
            const flushed = await auto.flushHot({ sessionId, limit: 1 });
            const candidateRow = store.get('SELECT candidate_id,kind,source_refs_json,data_json FROM engram_auto_candidates WHERE candidate_id=?', claim.candidateId);
            if (!candidateRow) fail('S4R_CANDIDATE_NOT_CAPTURED', 'rule candidate was not captured for ' + row.sourceId + ': ' + JSON.stringify(flushed?.errors ?? flushed));
            if (candidateRow.kind !== 'rule' || candidateRow.source_refs_json !== JSON.stringify([row.sourceId]) || canonical(JSON.parse(candidateRow.data_json)) !== canonical(claim.data)) fail('S4R_CAPTURED_CANDIDATE_MISMATCH', 'captured candidate does not preserve claim data/provenance for ' + row.sourceId);
            const organized = await organizer.organizeCandidate(claim.candidateId);
            if (!organized || typeof organized !== 'object' || !organized.nodeId) fail('S4R_ORGANIZER_FAILED', 'organizer returned no rule node for ' + row.sourceId + ': ' + JSON.stringify(organized));
            if (level === 'L1' && (organized.status !== 'active' || organized.decision !== 'active')) fail('S4R_L1_NOT_ACTIVE', 'L1 did not become active for ' + row.sourceId + ': ' + JSON.stringify({ status: organized.status, decision: organized.decision }));
            if (level === 'L2' && (organized.status !== 'dormant' || organized.decision !== 'dormant')) fail('S4R_L2_NOT_DRAFT', 'L2 did not stay dormant for ' + row.sourceId + ': ' + JSON.stringify({ status: organized.status, decision: organized.decision }));
            const ruleNode = graph.getNode(organized.nodeId);
            if (!ruleNode || ruleNode.typeId !== RULE_TYPE_ID || ruleNode.schemaVersion !== 1 || ruleNode.state !== wantRuleState) fail('S4R_RULE_NODE_STATE', 'new rule node has wrong type/state for ' + row.sourceId + ': ' + JSON.stringify({ state: ruleNode?.state, want: wantRuleState, typeId: ruleNode?.typeId }));
            if (canonical(ruleNode.data) !== canonical(claim.data)) fail('S4R_RULE_DATA_MISMATCH', 'new rule data differs from claim data for ' + row.sourceId);
            const threshold = organized.threshold && typeof organized.threshold === 'object' ? organized.threshold : {};
            const thresholdReasons = Array.isArray(threshold.reasons) ? [...threshold.reasons] : [];
            const expectedReason = level === 'L1' ? 'explicit-claim-rule' : 'conditional-review';
            if (threshold.reason !== expectedReason && !thresholdReasons.includes(expectedReason)) fail('S4R_THRESHOLD_REASON', 'organizer threshold did not report ' + expectedReason + ' for ' + row.sourceId + ': ' + JSON.stringify(threshold));
            const evidence = governance.listEvidence({ nodeId: ruleNode.id });
            const sources = governance.listSources({});
            const linked = evidence.map((entry) => sources.find((source) => source.id === entry.sourceId)).filter(Boolean);
            const linkedUris = [...new Set(linked.map((source) => source.uri))];
            if (!linkedUris.includes(row.sourceId)) fail('S4R_PROVENANCE_MISSING', 'new rule node does not link original source ' + row.sourceId);
            const retiredResult = memory.retire({ nodeId: row.sourceId, expectedRevision: current.revision, actor: APPLY_ACTOR, reason: RETIRE_REASON });
            const afterSource = graph.getNode(row.sourceId);
            if (!retiredResult || afterSource.state !== 'retired' || afterSource.revision !== current.revision + 1 || afterSource.actor !== APPLY_ACTOR || afterSource.reason !== RETIRE_REASON) fail('S4R_SOURCE_RETIRE_READBACK', 'source retirement readback mismatch for ' + row.sourceId + ': ' + JSON.stringify({ state: afterSource?.state, revision: afterSource?.revision, actor: afterSource?.actor, reason: afterSource?.reason }));
            row.applied = { action: 'claim-rule-and-retire-source', level, ruleNodeId: ruleNode.id, ruleState: ruleNode.state, ruleRevision: ruleNode.revision, ruleDataSha256: sha256(canonical(ruleNode.data)), candidateId: claim.candidateId, canonicalKey: claim.canonicalKey, conditional: claim.data.conditional === true, evaluatorEvidence: claim.evidence, ruleGate: { decision: verdict.decision, reasons: [...verdict.reasons], policyVersion: verdict.policyVersion }, organizer: { status: organized.status, decision: organized.decision, alreadyOrganized: organized.alreadyOrganized === true, nodeId: organized.nodeId, policyVersion: organized.policyVersion ?? null, reviewer: organized.reviewer ?? null, thresholdReason: threshold.reason ?? null, thresholdReasons, thresholdPolicyVersion: threshold.policyVersion ?? null }, provenance: { evidenceIds: evidence.map((entry) => entry.id).sort(), sourceUris: linkedUris, independenceKeys: [...new Set(evidence.map((entry) => entry.independenceKey))].sort() }, sourceRetire: { fromState: current.state, toState: afterSource.state, fromRevision: current.revision, toRevision: afterSource.revision, actor: afterSource.actor, reason: afterSource.reason } };
            result.applied.push({ sourceId: row.sourceId, title: row.title, ...row.applied });
          } else fail('S4R_UNKNOWN_ACTION', 'unknown planned action ' + row.action.kind);
        }
        const rebuildResult = index.rebuild();
        if (!rebuildResult || !Number.isFinite(rebuildResult.indexed)) fail('S4R_INDEX_REBUILD_FAILED', 'indexEngine.rebuild did not return indexed count');
        result.index = { rebuilt: true, rebuild: { indexed: rebuildResult.indexed, vectors: rebuildResult.vectors } };
        result.writes = actions.length;
        result.status = 'ok';
        const finished = governance.finishRun({
          id: governanceRunId, status: 'succeeded',
          cursorAfter: { processed: actions.length, preferencesPromoted: result.applied.filter((a) => a.action === 'promote-preference').length, rulesCreated: result.applied.filter((a) => a.action === 'claim-rule-and-retire-source').length, rulesL1: analysis.expected.rules.L1Active, rulesL2: analysis.expected.rules.L2ConditionalDraft, weakNoOutput: expectedWeak(analysis), dormantRemaining: analysis.expected.dormant.totalCandidate, rebuiltDocs: rebuildResult.indexed },
          stats: { applyVersion: APPLY_VERSION, expected: analysis.expected, index: result.index.rebuild },
        });
        governanceFinished = true;
        result.governanceRun = { id: finished.id, kind: finished.kind, status: finished.status, cursorAfter: finished.cursorAfter ?? null };
      } else {
        result.status = 'ok';
        result.note = 'no pending apply action: this copy already reflects the policy. No governance run, no review, no capture, no retire, no rebuild was performed.';
      }
      result.writes = actions.length;
    }
  } catch (error) {
    result.status = 'failed';
    result.error = errorInfo(error);
    if (runtime && governanceRunId && governanceStarted && !governanceFinished) {
      try { runtime.services.governance.finishRun({ id: governanceRunId, status: 'failed', cursorAfter: { processed: result.applied?.length ?? 0 }, stats: { applyVersion: APPLY_VERSION, error: result.error.message } }); governanceFinished = true; } catch { /* preserve primary error */ }
    }
    result.failureWillBeWritten = true;
    error.result = result;
    error.applyTargetDir = targetDir;
    error.applyScratch = scratch;
    // Deferred cleanup: caller runApply's finally still needs to dispose and hash.
    error.pendingRuntime = runtime;
    throw error;
  } finally {
    if (runtime) { try { await runtime.dispose(); } catch (error) { result.disposeError = errorInfo(error); } runtimeRef = null; }
  }
  if (result.disposeError) { result.status = 'failed'; }
  const afterRaw = fileHashes(targetDir);
  const afterLogical = logicalState(dbPath);
  const afterState = inspectState(dbPath);
  result.completedAt = new Date().toISOString();
  result.after = { rawFiles: afterRaw, logical: afterLogical, state: afterState };
  result.unchanged = { logical: beforeLogicalAlias.logicalSha256 === afterLogical.logicalSha256, nodeState: result.before.state.nodeStateSha256 === afterState.nodeStateSha256, nodes: result.before.state.nodeCount === afterState.nodeCount, rawDb: beforeRaw['engram.db']?.sha256 === afterRaw['engram.db']?.sha256, rawWal: beforeRaw['engram.db-wal']?.sha256 === afterRaw['engram.db-wal']?.sha256 };
  result.changed = !result.unchanged.logical;
  if (result.status !== 'failed') {
    const checks = checksFor({ mode, expected: result.expected, actions: result.actions ?? [], before: result.before.state, after: afterState, rows: result.rows, appliedRows: result.rows.filter((r) => r.applied), index: result.index, rebuild: result.index.rebuild, governanceStarted, modeResult: result });
    if (mode === 'dry-run') {
      checks.push({ id: 'dry-run-logical-state-unchanged', ok: result.unchanged.logical && result.actions.length > 0, detail: 'logicalHash same=' + result.unchanged.logical + '; planned actions=' + result.actions.length + '; writes=' + result.writes });
    }
    if (mode === 'run' && result.actions.length === 0) {
      checks.push({ id: 'no-pending-action-zero-writes', ok: result.writes === 0 && result.unchanged.logical && result.unchanged.nodeState && result.unchanged.nodes, detail: 'logical/node-state/nodes unchanged; no governance run or rebuild' });
      checks.push({ id: 'index-docs-fts-valid-without-rebuild', ok: afterState.index.docs === afterState.nodeCount && afterState.index.fts === afterState.nodeCount, detail: 'docs=' + afterState.index.docs + ' fts=' + afterState.index.fts + ' nodes=' + afterState.nodeCount });
    }
    if (mode === 'run' && result.actions.length > 0) checks.push({ id: 'first-pass-logical-state-changed', ok: result.changed, detail: 'before=' + beforeLogicalAlias.logicalSha256 + ' after=' + afterLogical.logicalSha256 });
    result.verification = { ok: checks.every((c) => c.ok), checks };
  }
  if (scratch) {
    try { fs.rmSync(scratch, { recursive: true, force: true }); result.target.removed = !fs.existsSync(scratch); } catch (error) { result.target.removed = false; result.target.removeError = errorInfo(error); }
  }
  return result;
}
function expectedWeak(analysis) { return analysis.expected.rules.weakNoOutput; }

export async function runApply(options = {}) {
  const mode = options.mode;
  if (mode !== 'dry-run' && mode !== 'run') fail('S4R_INVALID_ARGUMENT', 'mode must be dry-run or run');
  if (typeof options.reviewer !== 'string' || options.reviewer.trim().length === 0 || options.reviewer.length > 120) fail('S4R_INVALID_ARGUMENT', 'reviewer must be a non-empty string of at most 120 chars');
  const out = validateOutPath(options.out);
  const work = mode === 'run' ? validateWorkPath(options.work ?? DEFAULT_WORK_DIR) : null;
  try {
    const result = await applyOnCopy({ mode, workDir: work, reviewer: options.reviewer });
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(result, null, 2) + '\n', 'utf8');
    if (result.status !== 'ok' || !result.verification?.ok) {
      const error = new ApplyError('S4R_VERIFICATION_FAILED', 'verification did not pass; inspect ' + posixRelative(out));
      error.written = true;
      throw error;
    }
    return result;
  } catch (error) {
    if (error && error.result && !error.written) {
      const partial = error.result;
      if (error.pendingRuntime) { try { await error.pendingRuntime.dispose(); } catch {} partial.disposeError ??= 'disposed after failure'; }
      partial.status = 'failed'; partial.error ??= errorInfo(error);
      if (!fs.existsSync(out)) { fs.mkdirSync(path.dirname(out), { recursive: true }); fs.writeFileSync(out, JSON.stringify(partial, null, 2) + '\n', 'utf8'); error.written = true; }
      if (error.applyScratch && fs.existsSync(error.applyScratch)) { try { fs.rmSync(error.applyScratch, { recursive: true, force: true }); } catch {} }
    }
    throw error;
  }
}

function usage() {
  return [
    'Usage: node scripts/m7-replay-apply.mjs --mode dry-run --out <s4r path>',
    '       node scripts/m7-replay-apply.mjs --mode run [--work <s4r/work child>] --out <s4r path> [--reviewer <name>]',
    'The only writable copy is under _tmp/m7/impl/s4r/work. The real ~/.dsh/engram path is hard-rejected.',
    'dry-run clones a throwaway preview copy; run bootstraps work/trial from snapshot only when absent, then reuses the same copy for idempotence.',
  ].join('\n');
}
export function parseCliArgs(argv) {
  let mode = null; let out = null; let work = null; let reviewer = APPLY_REVIEWER; let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--dry-run' || arg === '--run') { const m = arg === '--run' ? 'run' : 'dry-run'; if (mode && mode !== m) fail('S4R_INVALID_ARGUMENT', 'choose exactly one mode'); mode = m; }
    else if (arg === '--mode') { if (index + 1 >= argv.length) fail('S4R_INVALID_ARGUMENT', '--mode needs a value'); const m = argv[++index]; if (m !== 'dry-run' && m !== 'run') fail('S4R_INVALID_ARGUMENT', '--mode must be dry-run or run'); if (mode && mode !== m) fail('S4R_INVALID_ARGUMENT', 'choose exactly one mode'); mode = m; }
    else if (arg === '--out') { if (index + 1 >= argv.length) fail('S4R_INVALID_ARGUMENT', '--out needs a value'); out = argv[++index]; }
    else if (arg === '--work') { if (index + 1 >= argv.length) fail('S4R_INVALID_ARGUMENT', '--work needs a value'); work = argv[++index]; }
    else if (arg === '--reviewer') { if (index + 1 >= argv.length) fail('S4R_INVALID_ARGUMENT', '--reviewer needs a value'); reviewer = argv[++index]; }
    else fail('S4R_INVALID_ARGUMENT', 'unknown argument: ' + arg);
  }
  if (help) return { help: true };
  if (!mode) fail('S4R_INVALID_ARGUMENT', '--mode dry-run|run is required');
  if (!out) fail('S4R_INVALID_ARGUMENT', '--out is required (must be a new file under _tmp/m7/impl/s4r)');
  return { help: false, mode, out, work, reviewer };
}

async function main() {
  let args;
  try { args = parseCliArgs(process.argv.slice(2)); }
  catch (error) { process.stderr.write(errorInfo(error).message + '\n' + usage() + '\n'); process.exitCode = 2; return; }
  if (args.help) { process.stdout.write(usage() + '\n'); return; }
  try {
    const result = await runApply(args);
    process.stdout.write(JSON.stringify({
      mode: result.mode, status: result.status, target: result.target.path, changed: result.changed, writes: result.writes,
      expected: result.expected, unchanged: result.unchanged, index: result.index?.rebuild ?? null,
      verification: { ok: result.verification.ok, checks: result.verification.checks.length }, out: posixRelative(path.resolve(REPO_ROOT, args.out)),
    }, null, 2) + '\n');
    if (!result.verification.ok) process.exitCode = 1;
  } catch (error) {
    process.stderr.write(JSON.stringify({ error: errorInfo(error), out: error.written ? posixRelative(path.resolve(REPO_ROOT, args.out)) : null }) + '\n');
    process.exitCode = 1;
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
