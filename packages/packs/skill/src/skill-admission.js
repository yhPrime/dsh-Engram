// M7.2b1 skill admission policy (v1). Pure deterministic helpers: no I/O, no script execution,
// no network, no LLM. Embedding vectors/scores are supplied by the caller; this file only freezes policy.
import { parseSkillMarkdown } from './skill-markdown.js';

export const SKILL_ADMISSION_POLICY_VERSION = 'skill-admission-v1';
export const QUALITY_POLICY_VERSION = 'skill-quality-v1';
export const SKILL_QUALITY_POLICY_VERSION = QUALITY_POLICY_VERSION;
export const SEMANTIC_POLICY_VERSION = 'skill-semantic-v1';
export const SKILL_SEMANTIC_POLICY_VERSION = SEMANTIC_POLICY_VERSION;
export const EVIDENCE_POLICY_VERSION = 'skill-execution-evidence-v1';
export const SKILL_EVIDENCE_POLICY_VERSION = EVIDENCE_POLICY_VERSION;
export const EVIDENCE_SCHEMA = 'engram.skill-execution-evidence.v1';
export const SKILL_EXECUTION_EVIDENCE_SCHEMA = EVIDENCE_SCHEMA;

// Frozen v1 cut points from the measured shipped hash-embedding cosines (no whenToUse in the 20 fixtures):
// #11/#12=0.632500818, #16/#17=0.510738193, #18/#19=-0.024039670, highest other pair #3/#4=0.559288312.
// 0.60 separates the top known lexical near-duplicate from every non-target; 0.50 keeps #16/#17 in
// manual-review gray and flags #3/#4 as gray (review only, never auto-write). The cross-language #18/#19
// pair is not detected by this lexical hash embedding; see m72b1-impl-report2.md for the limitation.
export const SKILL_SEMANTIC_DUPLICATE_THRESHOLD = 0.60;
export const SKILL_SEMANTIC_GRAY_LOW = 0.50;
export const SKILL_SEMANTIC_GRAYBAND = SKILL_SEMANTIC_GRAY_LOW;

export const SKILL_ADMISSION_DECISIONS = Object.freeze([
  'admitted', 'rejected', 'needs-evidence', 'duplicate', 'gray-band', 'semantic-unavailable', 'disabled', 'parked',
]);

const EVIDENCE_RECORD_FIELDS = new Set([
  'schema', 'outcome', 'kind', 'recordedBy', 'occurredAt', 'sourceRef', 'independenceKey',
  'exitCode', 'sandboxed', 'artifactRefs', 'excerpt',
]);
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const PRIVATE_PATH = /(?:[a-z]:[\\/]users[\\/]|\/home\/|\/users\/|%userprofile%|(?:^|\s)~[\\/])/iu;
const SESSION_UUID = /(?:^|[^0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:$|[^0-9a-f])/iu;
const SECRET_PATTERNS = [
  /AKIA[0-9A-Z]{16}/u,
  /gh[pousr]_[A-Za-z0-9]{20,}/u,
  /sk-[A-Za-z0-9_-]{16,}/u,
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/u,
  /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/iu,
  /(?:api[_-]?key|secret|password|access[_-]?token)\s*[:=]\s*[^\s'"]{6,}/iu,
];
const ONE_OFF_BUDGET = [
  /^\s*(?:[-*]\s*)?(?:budget|this-run-only|one-off-budget)\s*[:=?]/imu,
  /^\s*#{1,6}\s*(?:budget|this-run-only|one-off-budget|一次性预算|本次预算|本轮预算)\b/imu,
  /本次(?:预算|迭代)[^\n]{0,24}(?:\d|万|元|截止|交付)/u,
  /本轮(?:版本|预算|迭代)[^\n]{0,24}(?:\d|万|元|截止|交付)/u,
];
const QUALITY_RULES = [
  'quality.whenToUse-missing', 'quality.body-too-short', 'quality.steps-missing',
  'quality.verification-missing', 'quality.private-path', 'quality.secret', 'quality.one-off-budget',
];

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function nonBlank(value) { return typeof value === 'string' && value.trim().length > 0; }
function codePoints(value) { return [...value].length; }
function entryText(entry) {
  try {
    if (!entry || typeof entry.path !== 'string') return '';
    const bytes = entry.bytes;
    if (typeof bytes === 'string') return bytes;
    if (Buffer.isBuffer(bytes) || bytes instanceof Uint8Array) return new TextDecoder('utf-8').decode(bytes);
  } catch {}
  return '';
}
function bodyFromEntries(entries) {
  if (!Array.isArray(entries)) return null;
  const document = entries.find((entry) => entry && entry.path === 'SKILL.md');
  if (!document) return null;
  const raw = entryText(document);
  try { const parsed = parseSkillMarkdown(raw); if (parsed && parsed.ok === true && typeof parsed.body === 'string') return parsed.body; }
  catch {}
  // Fallback for a plain body-only fixture: drop a closed YAML frontmatter block.
  return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
}
function qualityText(data, entries) {
  const pieces = [data?.name, data?.description, data?.whenToUse, data?.body];
  if (Array.isArray(entries)) for (const entry of entries) pieces.push(entryText(entry));
  return pieces.filter((value) => typeof value === 'string').join('\n');
}

/** Deterministic business-quality rubric; all rules are static string checks. */
export function assessSkillQuality(data, entries) {
  const reasons = [];
  const ruleStatus = new Map(QUALITY_RULES.map((rule) => [rule, 'pass']));
  const fail = (rule) => { ruleStatus.set(rule, 'fail'); if (!reasons.includes(rule)) reasons.push(rule); };
  if (!isPlainObject(data)) { for (const rule of QUALITY_RULES) fail(rule); return qualityResult(reasons, ruleStatus); }
  if (!nonBlank(data.whenToUse)) fail('quality.whenToUse-missing');
  const parsedBody = bodyFromEntries(entries);
  const body = typeof parsedBody === 'string' ? parsedBody : (typeof data.body === 'string' ? data.body : '');
  if (codePoints(body.replace(/\s+/gu, '')) < 120) fail('quality.body-too-short');
  const steps = (body.match(/^\s*(?:\d+[.)]|[-*])\s+\S/gmu) || []).length;
  const headings = (body.match(/^#{2,3}\s+\S/gmu) || []).length;
  if (steps < 2 && headings < 2) fail('quality.steps-missing');
  const verificationPresent = /(?:验证|验收|预期|检查|assert|test|verify|expected|check)/iu.test(body)
    && body.split(/\r?\n/).some((line) => /(?:验证|验收|预期|检查|assert|test|verify|expected|check)/iu.test(line) && line.replace(/[#*_<>:：\s-]/gu, '').length > 0);
  if (!verificationPresent) fail('quality.verification-missing');
  const allText = qualityText(data, entries);
  if (PRIVATE_PATH.test(allText) || SESSION_UUID.test(allText)) fail('quality.private-path');
  if (SECRET_PATTERNS.some((pattern) => pattern.test(allText))) fail('quality.secret');
  if (ONE_OFF_BUDGET.some((pattern) => pattern.test(allText))) fail('quality.one-off-budget');
  return qualityResult(reasons, ruleStatus);
}
function qualityResult(reasons, statuses) {
  return Object.freeze({
    policyVersion: QUALITY_POLICY_VERSION,
    passed: reasons.length === 0,
    reasons: Object.freeze(reasons.slice()),
    checks: Object.freeze(QUALITY_RULES.map((rule) => Object.freeze({ id: rule, status: statuses.get(rule), reasons: statuses.get(rule) === 'fail' ? [rule] : [] }))),
  });
}

/** Normalize the semantic text: NFKC lower-case with collapsed whitespace. */
export function normalizedSemanticText(value) {
  return typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim() : '';
}
/** Canonical same-topic key used for exact duplicate detection. */
export function skillCanonicalText(input) {
  return [input?.name, input?.description, input?.whenToUse, input?.body].map(normalizedSemanticText).join('\n');
}

/** Classify one caller-supplied cosine score. Non-finite/missing scores are conservative. */
export function classifySkillSemantic(score) {
  if (typeof score !== 'number' || !Number.isFinite(score)) return 'semantic-unavailable';
  if (score >= SKILL_SEMANTIC_DUPLICATE_THRESHOLD) return 'duplicate';
  if (score >= SKILL_SEMANTIC_GRAY_LOW) return 'gray-band';
  return 'below-threshold';
}

/**
 * Pure neighbor classifier. Input may be an array of {id, score} or {scores, exactId}.
 * Exact canonical identity always blocks first. Returns duplicate/gray-band/below-threshold.
 */
export function classifySemanticNeighbors(input) {
  if (input === null || input === undefined) return Object.freeze({ status: 'semantic-unavailable', reasons: ['semantic.unavailable'], existingId: null, similarity: null, related: [] });
  let scores = input;
  let exactId = null;
  if (!Array.isArray(input)) {
    if (!isPlainObject(input)) return Object.freeze({ status: 'semantic-unavailable', reasons: ['semantic.unavailable'], existingId: null, similarity: null, related: [] });
    scores = input.scores ?? input.neighbors ?? [];
    exactId = typeof input.exactId === 'string' && input.exactId.length > 0 ? input.exactId : null;
  }
  if (!Array.isArray(scores)) return Object.freeze({ status: 'semantic-unavailable', reasons: ['semantic.unavailable'], existingId: null, similarity: null, related: [] });
  if (exactId !== null) return Object.freeze({ status: 'duplicate', exact: true, reasons: ['semantic.exact-duplicate'], existingId: exactId, similarity: 1, related: Object.freeze([Object.freeze({ id: exactId, score: 1 })]) });
  const neighbors = [];
  for (const item of scores) {
    if (!isPlainObject(item) || typeof item.id !== 'string' || item.id.length === 0) continue;
    if (typeof item.score !== 'number' || !Number.isFinite(item.score)) continue;
    neighbors.push({ id: item.id, score: item.score });
  }
  neighbors.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (neighbors.length === 0) return Object.freeze({ status: 'below-threshold', exact: false, reasons: [], existingId: null, similarity: 0, related: Object.freeze([]) });
  const top = neighbors[0];
  const related = neighbors.slice(0, 5).map((item) => Object.freeze({ id: item.id, score: item.score }));
  if (top.score >= SKILL_SEMANTIC_DUPLICATE_THRESHOLD) return Object.freeze({ status: 'duplicate', exact: false, reasons: ['semantic.duplicate'], existingId: top.id, similarity: top.score, related: Object.freeze(related) });
  if (top.score >= SKILL_SEMANTIC_GRAY_LOW) return Object.freeze({ status: 'gray-band', exact: false, reasons: ['semantic.possible-duplicate'], existingId: null, similarity: top.score, related: Object.freeze(related) });
  return Object.freeze({ status: 'below-threshold', exact: false, reasons: [], existingId: null, similarity: top.score, related: Object.freeze(related) });
}

function validSourceRef(value) { return typeof value === 'string' && value.length <= 2048 && nonBlank(value) && !CONTROL_CHARS.test(value); }
function validIndependenceKey(value) { return typeof value === 'string' && value.length <= 512 && nonBlank(value) && !CONTROL_CHARS.test(value); }
function validIso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return false;
  return Number.isFinite(Date.parse(value));
}
function evidenceResult(valid, reasons) { return Object.freeze({ valid, ok: valid, passed: valid, reasons: Object.freeze([...new Set(reasons)]) }); }

/**
 * Strict metadata record validator for governance_sources(kind='skill.execution').metadata.
 * A record is valid only when it already satisfies the host-observed / explicit-user shape.
 */
export function validateExecutionEvidenceRecord(record) {
  if (!isPlainObject(record)) return evidenceResult(false, ['evidence.record-invalid']);
  const reasons = [];
  let keys;
  try { keys = Object.keys(record); } catch { return evidenceResult(false, ['evidence.record-invalid']); }
  for (const key of keys) if (!EVIDENCE_RECORD_FIELDS.has(key)) reasons.push('evidence.record-field-unknown');
  if (record.schema !== EVIDENCE_SCHEMA) reasons.push('evidence.schema-invalid');
  const kind = record.kind;
  if (kind !== 'execution' && kind !== 'user-confirmation') reasons.push('evidence.kind-invalid');
  if (record.outcome !== 'succeeded') reasons.push(record.outcome === undefined ? 'evidence.outcome-missing' : 'evidence.outcome-not-succeeded');
  if (!validIso(record.occurredAt)) reasons.push('evidence.occurred-at-invalid');
  if (!validSourceRef(record.sourceRef)) reasons.push('evidence.source-ref-invalid');
  if (!validIndependenceKey(record.independenceKey)) reasons.push('evidence.independence-key-invalid');
  if (record.excerpt !== undefined && (typeof record.excerpt !== 'string' || codePoints(record.excerpt) > 500)) reasons.push('evidence.excerpt-invalid');
  if (record.artifactRefs !== undefined && (!Array.isArray(record.artifactRefs) || record.artifactRefs.length > 64 || record.artifactRefs.some((ref) => !validSourceRef(ref)))) reasons.push('evidence.artifact-refs-invalid');
  if (record.sandboxed !== undefined && typeof record.sandboxed !== 'boolean') reasons.push('evidence.sandboxed-invalid');
  if (record.exitCode !== undefined && (!Number.isSafeInteger(record.exitCode) || record.exitCode < 0)) reasons.push('evidence.exit-code-invalid');
  if (kind === 'execution') {
    if (record.recordedBy !== 'host-tool-observer') reasons.push('evidence.recorder-not-host-observer');
    if (!Number.isSafeInteger(record.exitCode)) reasons.push('evidence.exit-code-missing');
    else if (record.exitCode !== 0) reasons.push('evidence.exit-code-nonzero');
  } else if (kind === 'user-confirmation') {
    if (record.recordedBy !== 'user') reasons.push('evidence.recorder-not-user');
    if (record.exitCode !== undefined && record.exitCode !== 0) reasons.push('evidence.exit-code-nonzero');
  } else if (record.recordedBy !== 'host-tool-observer' && record.recordedBy !== 'user') reasons.push('evidence.recorder-invalid');
  return evidenceResult(reasons.length === 0, reasons);
}

/** Deduplicate already-validated evidence records by independenceKey. */
export function independentEvidence(records) {
  const seen = new Set();
  const out = [];
  for (const record of Array.isArray(records) ? records : []) {
    const validation = validateExecutionEvidenceRecord(record);
    if (!validation.valid) continue;
    if (seen.has(record.independenceKey)) continue;
    seen.add(record.independenceKey);
    out.push(record);
  }
  return out;
}
/** Backward-compatible name for the execution-only subset. */
export function independentExecutionEvidence(records) {
  return independentEvidence(records).filter((record) => record.kind === 'execution');
}

function readSourceRecord(source) {
  if (!isPlainObject(source)) return { missing: true, record: null, reasons: ['evidence.source-invalid'] };
  if (source.missing === true) return { missing: true, record: null, reasons: ['evidence.source-not-found'] };
  if (source.questions !== undefined || source.answers !== undefined) return { missing: true, record: null, reasons: ['evidence.source-invalid'] };
  // A governance source row always has kind + metadata. A bare metadata record has schema.
  if (Object.prototype.hasOwnProperty.call(source, 'metadata') || source.kind === 'skill.execution') {
    if (source.kind !== 'skill.execution') return { missing: false, record: null, reasons: ['evidence.source-kind-invalid'] };
    let metadata = source.metadata;
    if (typeof metadata === 'string') { try { metadata = JSON.parse(metadata); } catch { return { missing: false, record: null, reasons: ['evidence.metadata-invalid-json'] }; } }
    return { missing: false, record: metadata, reasons: [] };
  }
  return { missing: false, record: source, reasons: [] };
}

/**
 * Evidence gate. Input: {sources, hasScripts}. Sources may be governance source rows or bare records.
 * Missing/malformed/model self-claims/plans are needs-evidence; explicit failed runs are rejected.
 */
export function assessSkillEvidence(input) {
  const sources = Array.isArray(input?.sources) ? input.sources : [];
  const hasScripts = input?.hasScripts === true;
  if (sources.length === 0) return Object.freeze({ passed: false, status: 'needs-evidence', reasons: Object.freeze(['evidence.none']), supportCount: 0, accepted: Object.freeze([]) });
  const accepted = [];
  const missingReasons = [];
  const rejectedReasons = [];
  const rejectedCodes = new Set(['evidence.outcome-not-succeeded', 'evidence.exit-code-nonzero']);
  for (const source of sources) {
    const read = readSourceRecord(source);
    if (read.reasons.length > 0) { for (const reason of read.reasons) missingReasons.push(reason); continue; }
    if (!isPlainObject(read.record)) { missingReasons.push('evidence.record-invalid'); continue; }
    const validation = validateExecutionEvidenceRecord(read.record);
    if (!validation.valid) {
      if (validation.reasons.some((reason) => rejectedCodes.has(reason))) rejectedReasons.push(...validation.reasons);
      else missingReasons.push(...validation.reasons);
      continue;
    }
    accepted.push(read.record);
  }
  if (rejectedReasons.length > 0 && accepted.length === 0) return Object.freeze({ passed: false, status: 'rejected', reasons: Object.freeze([...new Set(rejectedReasons)]), supportCount: 0, accepted: Object.freeze([]) });
  const distinct = independentEvidence(accepted);
  const execs = distinct.filter((record) => record.kind === 'execution');
  if (hasScripts) {
    const sandboxed = execs.filter((record) => record.sandboxed === true);
    if (sandboxed.length === 0) {
      const reasons = distinct.length > 0 ? ['evidence.script-sandbox-required'] : [...new Set(missingReasons.length > 0 ? missingReasons : ['evidence.none'])];
      return Object.freeze({ passed: false, status: 'needs-evidence', reasons: Object.freeze(reasons), supportCount: distinct.length, accepted: Object.freeze([]) });
    }
    return Object.freeze({ passed: true, status: 'passed', reasons: Object.freeze([]), supportCount: distinct.length, accepted: Object.freeze(distinct) });
  }
  if (distinct.length === 0) {
    const base = missingReasons.length > 0 ? [...new Set(missingReasons)] : ['evidence.none'];
    return Object.freeze({ passed: false, status: 'needs-evidence', reasons: Object.freeze(base), supportCount: 0, accepted: Object.freeze([]) });
  }
  return Object.freeze({ passed: true, status: 'passed', reasons: Object.freeze([]), supportCount: distinct.length, accepted: Object.freeze(distinct) });
}

/** True only when the static artifact gate passed all three checks with execution NOT_RUN and rubric passed. */
export function qualityGatePassed(gate, quality) {
  return Boolean(gate && gate.policyVersion === 'skill-gate-v1'
    && gate.checks && gate.checks.structure === 'pass' && gate.checks.resources === 'pass' && gate.checks.security === 'pass'
    && String(gate.checks.execution).toUpperCase().replace('-', '_') === 'NOT_RUN'
    && Array.isArray(gate.reasons) && gate.reasons.length === 0
    && quality && quality.passed === true);
}

/** Summarize gate1 + semantic + evidence into the admission decision. */
export function admissionVerdict({ gate, quality, semantic, evidence } = {}) {
  const reasons = [];
  if (!qualityGatePassed(gate, quality)) {
    if (!gate || gate.verdict !== 'PASS') reasons.push(...(Array.isArray(gate?.reasons) && gate.reasons.length ? gate.reasons : ['gate.not-pass']));
    if (quality && quality.passed !== true) reasons.push(...(Array.isArray(quality.reasons) && quality.reasons.length ? quality.reasons : ['quality.failed']));
    if (reasons.length === 0) reasons.push('quality.gate-not-pass');
    return Object.freeze({ admitted: false, decision: 'rejected', reasons: Object.freeze([...new Set(reasons)]), policyVersion: SKILL_ADMISSION_POLICY_VERSION });
  }
  const semanticStatus = semantic?.status ?? 'semantic-unavailable';
  if (semanticStatus === 'duplicate' || semanticStatus === 'gray-band' || semanticStatus === 'semantic-unavailable') {
    const code = semanticStatus === 'duplicate' ? 'semantic.duplicate' : semanticStatus === 'gray-band' ? 'semantic.possible-duplicate' : 'semantic.unavailable';
    return Object.freeze({ admitted: false, decision: semanticStatus, reasons: Object.freeze(Array.isArray(semantic?.reasons) && semantic.reasons.length ? semantic.reasons : [code]), policyVersion: SKILL_ADMISSION_POLICY_VERSION });
  }
  if (semanticStatus !== 'passed' && semanticStatus !== 'below-threshold') {
    return Object.freeze({ admitted: false, decision: 'semantic-unavailable', reasons: Object.freeze(['semantic.unavailable']), policyVersion: SKILL_ADMISSION_POLICY_VERSION });
  }
  if (!evidence || evidence.passed !== true) {
    const status = evidence?.status === 'rejected' ? 'rejected' : 'needs-evidence';
    return Object.freeze({ admitted: false, decision: status, reasons: Object.freeze(Array.isArray(evidence?.reasons) && evidence.reasons.length ? evidence.reasons : ['evidence.failed']), policyVersion: SKILL_ADMISSION_POLICY_VERSION });
  }
  return Object.freeze({ admitted: true, decision: 'admitted', reasons: Object.freeze([]), policyVersion: SKILL_ADMISSION_POLICY_VERSION });
}
