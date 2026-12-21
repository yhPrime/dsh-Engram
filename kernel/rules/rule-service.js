// M4 rule service: orchestrates user-confirmed rule lifecycle and independent
// rule review. It never talks to a model directly: reviewer/runtime are injected.
// Only trusted host/UI adapters may hold an instance; model tools must not.
import { createHash, randomUUID } from 'node:crypto';
import { normalizeWorkspaceKey } from '../continuity/bind.js';
import {
  RULE_REVIEW_PROMPT_VERSION,
  RULE_REVIEW_CODES,
  RuleReviewError,
  buildReviewUserSnapshot,
  computeBaseRulesHash,
  computeRuleReviewInputHash,
  parseReviewOutputWithAudit,
} from './rule-review-schemas.js';
import {
  RULE_SERVICE_ERROR_CODES as CODES,
  RuleServiceError,
  isRuleServiceError,
  toRuleServiceError,
  invalid,
  forbidden,
  notFound,
} from './rule-errors.js';
import { checkRulePermanence } from './rule-permanence-guard.js';
import { getTrustedReviewSchemaAudit } from './rule-review-provider.js';

export { RULE_SERVICE_ERROR_CODES, RuleServiceError, mapRuleErrorToHttp } from './rule-errors.js';
export const RULE_SERVICE_VERSION = 'm4-rule-service-v1';
export const RULE_ACTIVATION_STATES = Object.freeze(['pending_review', 'clarify', 'conflict', 'passed_staged', 'active', 'superseded', 'withdrawn']);
export const RULE_CHOICES = Object.freeze(['supersede_old', 'exception_to_old', 'narrow_new_scope', 'edit_text', 'abandon_new', 'keep_old']);
export const RULE_ALWAYS_SCOPE_KINDS = Object.freeze(['user', 'workspace', 'project']);
const USER_CONFIRMATION_ACTIONS = new Set(['submit_initial', 'confirm_final']);

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
export function ruleTextHash(text) {
  if (typeof text !== 'string') throw invalid('rule text must be a string');
  return sha256Hex(text);
}
export function ruleVersionHash(revision, confirmedTextHash) {
  return 'v' + String(revision) + '-' + String(confirmedTextHash);
}
function plain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function cloneJson(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
}
function asArray(value, key) {
  if (Array.isArray(value)) return value;
  if (value && Array.isArray(value[key])) return value[key];
  if (value && Array.isArray(value.items)) return value.items;
  return [];
}
function parseMaybeJson(value, fallback) {
  if (typeof value !== 'string') return value ?? fallback;
  try { return JSON.parse(value); } catch { return fallback; }
}
function randomId(prefix) { return prefix + '_' + randomUUID(); }
function clockMillis(clock) {
  let value;
  try { value = clock(); } catch { value = Date.now(); }
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') { const parsed = Date.parse(value); if (Number.isFinite(parsed)) return parsed; }
  return Date.now();
}
function nowIso(clock) { return new Date(clockMillis(clock)).toISOString(); }
function requireId(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(label + ' must be a non-empty string', { field: label });
  return value.trim();
}
function requireText(value, label) {
  if (typeof value !== 'string' || value.trim() === '') throw invalid(label + ' must be a non-empty string', { field: label });
  return value;
}
function requireUser(args, { confirm = false } = {}) {
  if (!plain(args)) throw invalid('request must be an object');
  if (args.actorKind !== undefined && args.actorKind !== 'user') throw forbidden('model, reviewer, and governor actors cannot perform user rule actions');
  if (args.callerKind !== undefined && args.callerKind !== 'user') throw forbidden('only the trusted user adapter can perform this rule action');
  if (args.authority !== undefined && args.authority !== 'user') throw forbidden('rule authority cannot be self-assigned');
  const userId = requireId(args.userId, 'userId');
  if (confirm && args.confirm !== true) throw new RuleServiceError(CODES.CONFIRMATION_REQUIRED, 'explicit user confirmation is required (confirm: true)', { field: 'confirm' });
  return userId;
}

function normalizeScopeInput(raw) {
  if (!plain(raw)) throw invalid('scope must be an object {kind, key}', { field: 'scope' });
  for (const key of Object.keys(raw)) {
    if (key !== 'kind' && key !== 'key') throw invalid('scope.' + key + ' is not allowed', { field: 'scope.' + key });
  }
  if (raw.kind === 'thread') throw new RuleServiceError(CODES.RULE_SCOPE_UNSUPPORTED_FOR_RULE, 'thread-scoped rules cannot become always-on protected rules in M4', { kind: 'thread' });
  if (!RULE_ALWAYS_SCOPE_KINDS.includes(raw.kind)) throw invalid('scope.kind must be user, workspace, or project', { field: 'scope.kind' });
  if (raw.kind === 'user') return { kind: 'user', key: 'user' };
  if (typeof raw.key !== 'string' || raw.key.trim() === '') throw invalid('scope.key is required for ' + raw.kind + ' scope', { field: 'scope.key' });
  const key = normalizeWorkspaceKey(raw.key.trim());
  if (!key) throw invalid('scope.key is empty after normalization', { field: 'scope.key' });
  if (key.length > 1024) throw invalid('scope.key is too long', { field: 'scope.key' });
  return { kind: raw.kind, key };
}
function normalizeStoredScope(raw) {
  let value = raw;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { throw new RuleServiceError(CODES.STORAGE_ERROR, 'stored rule scope is not valid JSON'); }
  }
  if (!plain(value)) throw new RuleServiceError(CODES.STORAGE_ERROR, 'stored rule scope is missing');
  if (value.kind === 'user') return { kind: 'user', key: 'user' };
  if (!RULE_ALWAYS_SCOPE_KINDS.includes(value.kind)) throw new RuleServiceError(CODES.RULE_SCOPE_UNSUPPORTED_FOR_RULE, 'stored rule scope cannot be always-on: ' + String(value.kind));
  const key = normalizeWorkspaceKey(typeof value.key === 'string' ? value.key : '');
  if (!key) throw new RuleServiceError(CODES.STORAGE_ERROR, 'stored rule scope key is missing');
  return { kind: value.kind, key };
}

function ruleOf(result) {
  if (!result) return null;
  if (plain(result.rule)) return result.rule;
  if (plain(result.rule)) return result.rule;
  return plain(result) ? result : null;
}
function ruleIdOf(rule) { return rule.ruleId || rule.rule_id || rule.id; }
function ruleMemoryId(rule) { return rule.memoryId || rule.memory_id || (rule.memory && rule.memory.memoryId) || ruleIdOf(rule); }
function versionIdOf(v) { return v.versionId || v.version_id || v.id; }
function confirmedTextOf(v) { return typeof v.confirmedText === 'string' ? v.confirmedText : (v.confirmedText === null || v.confirmedText === undefined ? null : String(v.confirmedText)); }
function originalTextOf(v) { return v.originalText ?? v.original_text ?? ''; }
function confirmedHashOf(v) { return v.confirmedTextHash || v.confirmed_text_hash || null; }
function originalHashOf(v) { return v.originalTextHash || v.original_text_hash || sha256Hex(originalTextOf(v)); }
function versionNumber(v) { const n = Number(v.revision); return Number.isFinite(n) ? n : 0; }
function reviewIdOf(r) { return r.reviewId || r.review_id || r.id; }
function reviewStatusOf(r) { return r.status || r.verdict || 'error'; }
function reviewNoOf(r, index) { const n = Number(r.reviewNo ?? r.review_no); return Number.isFinite(n) ? n : index + 1; }
function findingIdOf(f) { return f.findingId || f.finding_id || f.id; }
function findingKindOf(f) {
  const direct = f.kind || f.findingKind || f.finding_kind || f.type;
  if (direct) return direct;
  const details = f.details && typeof f.details === 'object' ? f.details : {};
  if (details.kind) return details.kind;
  if (f.code === 'ambiguity' || f.code === 'conflict') return f.code;
  return f.code || null;
}
function confirmationIdOf(c) { return c.confirmationId || c.confirmation_id || c.id; }
function decisionIdOf(d) { return d.decisionId || d.decision_id || d.id; }
function pinActiveOf(p) {
  if (typeof p.active === 'boolean') return p.active;
  if (p.active === 1 || p.active === '1' || p.active === 'true') return true;
  return Boolean(p.pinnedAt || p.pinned_at || p.releasedAt === undefined || p.releasedAt === null);
}

function normalizeRuleStoreError(error) {
  const mapped = toRuleServiceError(error);
  return mapped;
}

export function createRuleService(factoryOptions = {}) {
  if (!plain(factoryOptions)) throw invalid('createRuleService options must be a pure object');
  const runtime = factoryOptions.runtime;
  const m4 = runtime && runtime.m4 ? runtime.m4 : runtime;
  if (!m4 || typeof m4 !== 'object') throw invalid('createRuleService requires an injected M4 runtime/actor (never exposed to model tools)');
  const read = m4.read;
  const store = m4.rule || m4.rules;
  if (!read || typeof read.getRule !== 'function') throw invalid('runtime.m4.read is required');
  if (!store || typeof store.createPending !== 'function') throw invalid('runtime.m4.rule is required');
  let reviewer = factoryOptions.reviewer ?? null;
  let reviewerFn = null;
  let reviewerGetMeta = null;
  function setReviewer(next) {
    reviewer = next ?? null;
    reviewerFn = null;
    reviewerGetMeta = null;
    if (typeof reviewer === 'function') {
      reviewerFn = reviewer;
      if (typeof reviewer.getLastRunMetadata === 'function') reviewerGetMeta = reviewer.getLastRunMetadata.bind(reviewer);
    } else if (reviewer && typeof reviewer.reviewRule === 'function') {
      reviewerFn = reviewer.reviewRule.bind(reviewer);
      if (typeof reviewer.getLastRunMetadata === 'function') reviewerGetMeta = reviewer.getLastRunMetadata.bind(reviewer);
    } else if (reviewer && typeof reviewer.provider?.reviewRule === 'function') {
      reviewerFn = reviewer.provider.reviewRule.bind(reviewer.provider);
      if (typeof reviewer.getLastRunMetadata === 'function') reviewerGetMeta = reviewer.getLastRunMetadata.bind(reviewer);
    } else if (reviewer !== null && reviewer !== undefined) {
      throw invalid('reviewer must be a function or an object with reviewRule(input, options)');
    }
  }
  setReviewer(reviewer);
  const clock = typeof factoryOptions.clock === 'function' ? factoryOptions.clock : Date.now;
  const policy = plain(factoryOptions.policy) ? factoryOptions.policy : {};
  const locale = typeof policy.locale === 'string' && policy.locale ? policy.locale : 'zh-CN';
  const inFlight = new Map();

  async function audit(action, fields = {}) {
    const append = m4.audit && typeof m4.audit.append === 'function' ? m4.audit.append : null;
    if (!append) return null;
    try {
      return await append.call(m4.audit, {
        actorKind: fields.actorKind || 'system',
        actorId: fields.actorId || 'dsh-engram:rule-service',
        action,
        targetKind: fields.targetKind || 'rule',
        targetId: fields.targetId || null,
        versionId: fields.versionId || null,
        requestId: fields.requestId || null,
        detail: fields.detail || {},
        at: nowIso(clock),
      });
    } catch {
      return null;
    }
  }

  async function loadRule(ruleId) {
    let raw;
    try { raw = await read.getRule(ruleId); } catch (error) { throw normalizeRuleStoreError(error); }
    const rule = ruleOf(raw);
    if (!rule) throw notFound('rule not found: ' + ruleId);
    return { rule, raw };
  }
  async function loadMemory(rule) {
    const memoryId = ruleMemoryId(rule);
    let raw;
    try { raw = await read.getMemory(memoryId); } catch (error) { throw normalizeRuleStoreError(error); }
    const memory = raw && raw.memory ? raw.memory : raw;
    return memory || { memoryId, kind: rule.kind || 'rule', state: rule.state || 'live', presence: rule.presence || 'retrieve' };
  }
  async function loadVersions(ruleId) {
    let raw;
    try { raw = await read.listRuleVersions({ ruleId }); } catch (error) { throw normalizeRuleStoreError(error); }
    const list = asArray(raw, 'versions').slice();
    list.sort((a, b) => versionNumber(a) - versionNumber(b));
    return list;
  }
  async function loadVersion(rule, versionId) {
    const versions = await loadVersions(ruleIdOf(rule));
    const target = versionId || rule.currentVersionId || rule.activeVersionId || (versions.length ? versionIdOf(versions[versions.length - 1]) : null);
    const found = versions.find((v) => versionIdOf(v) === target);
    if (!found) throw notFound('rule version not found: ' + String(target));
    return { version: found, versions };
  }
  async function loadReviews(ruleId, versionId) {
    let raw;
    try { raw = await read.listReviews({ ruleId, versionId }); } catch (error) { throw normalizeRuleStoreError(error); }
    const list = asArray(raw, 'reviews').slice();
    for (const review of list) {
      if (!Array.isArray(review.findings) && read.listFindings) {
        try {
          const f = await read.listFindings({ ruleId, versionId, reviewId: reviewIdOf(review) });
          review.findings = asArray(f, 'findings');
        } catch { review.findings = []; }
      }
      if (!Array.isArray(review.findings)) review.findings = [];
    }
    list.sort((a, b) => reviewNoOf(a, list.indexOf(a)) - reviewNoOf(b, list.indexOf(b)));
    return list;
  }
  async function loadConfirmations(ruleId, versionId) {
    let raw;
    try { raw = await read.listRuleConfirmations({ ruleId, versionId }); } catch (error) { throw normalizeRuleStoreError(error); }
    return asArray(raw, 'confirmations').slice();
  }
  async function loadPins(rule) {
    if (typeof read.listPins !== 'function') return [];
    try {
      const raw = await read.listPins({ memoryId: ruleMemoryId(rule) });
      return asArray(raw, 'pins').slice();
    } catch { return []; }
  }
  async function loadDecisions(ruleId) {
    if (typeof read.listDecisions !== 'function') return [];
    let raw;
    try { raw = await read.listDecisions({ ruleId }); } catch (error) { throw normalizeRuleStoreError(error); }
    return asArray(raw, 'decisions').slice();
  }
  async function loadActiveEntries() {
    try { return asArray(await read.listActiveRules({}), 'rules'); } catch (error) { throw normalizeRuleStoreError(error); }
  }
  // Review summary/notes/error reasons are human-readable annotations, not authority.
  // Storage keeps them as immutable hash-chained audit narrative rows (no schema change).
  async function loadNarratives(ruleId) {
    const map = new Map();
    if (typeof read.listAudit !== 'function') return map;
    try {
      const raw = await read.listAudit({ targetId: ruleId });
      const rows = asArray(raw, 'events');
      for (const row of rows) {
        if (!row || row.action !== 'rule.review.narrative') continue;
        const detail = row.detail && typeof row.detail === 'object' ? row.detail : parseMaybeJson(row.detail_json, {});
        if (detail && detail.reviewId) map.set(detail.reviewId, detail);
      }
    } catch { /* projection degrades gracefully; review row remains authoritative */ }
    return map;
  }
  function activeEntryToSnapshot(entry) {
    const ruleId = entry.ruleId || entry.rule_id;
    const confirmedText = entry.confirmedText;
    if (!ruleId || typeof confirmedText !== 'string' || confirmedText.trim() === '') throw new RuleServiceError(CODES.STORAGE_ERROR, 'active rule is missing confirmedText: ' + String(ruleId));
    const hash = sha256Hex(confirmedText);
    if (entry.confirmedTextHash && entry.confirmedTextHash !== hash) throw new RuleServiceError(CODES.STORAGE_ERROR, 'active rule confirmedTextHash mismatch: ' + ruleId);
    return {
      ruleId,
      versionHash: ruleVersionHash(entry.revision, hash),
      confirmedText,
      scope: normalizeStoredScope(entry.scope),
    };
  }
  function supersedePlanFrom(ruleId, decisions, activeEntries) {
    const activeSet = new Set(activeEntries.map((entry) => entry.ruleId || entry.rule_id));
    const chosen = new Map();
    for (const d of decisions) {
      if (d.choice !== 'supersede_old' || !d.targetRuleId) continue;
      if (d.targetRuleId === ruleId || !activeSet.has(d.targetRuleId)) continue;
      if (d.materializedVersionId) continue;
      chosen.set(d.targetRuleId, { ruleId: d.targetRuleId, decisionId: decisionIdOf(d) || null });
    }
    return Array.from(chosen.values()).sort((a, b) => (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
  }
  function effectiveRulesFrom(activeEntries, { ruleId, supersedes = [] }) {
    const excluded = new Set([ruleId, ...supersedes.map((s) => s.ruleId)]);
    return activeEntries
      .filter((entry) => !excluded.has(entry.ruleId || entry.rule_id))
      .map(activeEntryToSnapshot)
      .sort((a, b) => (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0));
  }
  function reviewedTextHashOf(version) {
    return sha256Hex(confirmedTextOf(version) !== null ? confirmedTextOf(version) : originalTextOf(version));
  }
  function latestNonError(reviews) {
    const verdicts = reviews.filter((r) => reviewStatusOf(r) !== 'error' && reviewStatusOf(r) !== 'pending');
    return verdicts.length ? verdicts[verdicts.length - 1] : null;
  }
  function latestAttempt(reviews) {
    return reviews.length ? reviews[reviews.length - 1] : null;
  }

  function evaluateGates({ rule, memory, version, confirmations, reviews, decisions, effectiveRules, baseHash, userId }) {
    const blockers = [];
    const add = (code, message, details = {}) => blockers.push({ code, message, details });
    const ruleId = ruleIdOf(rule);
    const versionId = versionIdOf(version);
    const confirmedText = confirmedTextOf(version);
    const confirmedHash = confirmedText !== null ? sha256Hex(confirmedText) : null;
    if (rule.currentVersionId !== versionId) add(CODES.VERSION_CONFLICT, 'the reviewed version is no longer the current version', { currentVersionId: rule.currentVersionId, versionId });
    if ((rule.kind || memory.kind) !== 'rule') add(CODES.INVALID_INPUT, 'only kind=rule memories can use the protected rule path');
    if (!['live', 'active'].includes(memory.state) && memory.state !== undefined) add(CODES.ACTIVATION_BLOCKED, 'memory state must be live', { state: memory.state });
    if (memory.presence !== 'retrieve' && memory.presence !== 'always') add(CODES.ACTIVATION_BLOCKED, 'memory presence must be retrieve before activation', { presence: memory.presence });
    if (rule.scope !== undefined && version.scope !== undefined) {
      try {
        if (JSON.stringify(normalizeStoredScope(rule.scope)) !== JSON.stringify(normalizeStoredScope(version.scope))) add(CODES.VERSION_CONFLICT, 'rule scope and version scope differ');
      } catch (error) { add(error.code || CODES.RULE_SCOPE_UNSUPPORTED_FOR_RULE, error.message); }
    }
    let normalizedScope = null;
    try { normalizedScope = normalizeStoredScope(version.scope); } catch (error) { add(error.code || CODES.RULE_SCOPE_UNSUPPORTED_FOR_RULE, error.message); }
    if (normalizedScope && !RULE_ALWAYS_SCOPE_KINDS.includes(normalizedScope.kind)) add(CODES.RULE_SCOPE_UNSUPPORTED_FOR_RULE, 'rule scope does not support always-on protected delivery', { scope: normalizedScope });
    if (confirmedText === null || confirmedText.trim() === '') add(CODES.HASH_MISMATCH, 'version has no non-empty user-confirmed text');
    if (confirmedText !== null && version.confirmedTextHash && version.confirmedTextHash !== confirmedHash) add(CODES.HASH_MISMATCH, 'stored confirmedTextHash does not match confirmedText');
    // Deterministic permanence gate: a model pass (or any user confirmation)
    // never makes an explicitly current-turn/one-off request an always rule.
    const permanence = confirmedText === null ? null : checkRulePermanence(confirmedText);
    if (permanence && !permanence.eligible) add(CODES.ACTIVATION_BLOCKED, 'candidate text is an explicitly time-bounded task request, not a durable rule; revise it into a permanent rule and obtain a fresh independent review', { reason: permanence.reason, policyVersion: permanence.policyVersion, markers: permanence.markers });
    let confirmation = null;
    if (confirmedHash) {
      const matches = confirmations.filter((c) => (c.versionId || c.version_id) === versionId
        && USER_CONFIRMATION_ACTIONS.has(c.action)
        && c.confirmedTextHash === confirmedHash
        && (c.confirmedBy === undefined || c.confirmedBy === null || !userId || c.confirmedBy === userId));
      confirmation = matches.length ? matches[matches.length - 1] : null;
    }
    if (confirmedHash && confirmation && confirmation.confirmedTextHash !== undefined && confirmation.confirmedTextHash !== confirmedHash) confirmation = null;
    if (!confirmation) add(CODES.CONFIRMATION_REQUIRED, 'no explicit user confirmation matches this version and confirmed text hash');
    const stateNow = rule.activationState || rule.activation_state;
    if (stateNow !== 'passed_staged') add(CODES.ACTIVATION_BLOCKED, 'rule must be passed_staged before activation (state=' + String(stateNow) + ')', { reason: 'STATE_NOT_STAGED', activationState: stateNow || null });
    const effectiveReview = latestNonError(reviews);
    let reviewPass = false;
    if (!effectiveReview) add(CODES.REVIEW_NOT_PASS, 'no completed independent review exists for this version');
    else {
      const status = reviewStatusOf(effectiveReview);
      if (status !== 'pass') add(CODES.REVIEW_NOT_PASS, 'latest rule review verdict is ' + status + '; only pass can activate', { status });
      else if (effectiveReview.findings.length > 0) add(CODES.REVIEW_NOT_PASS, 'pass review still carries findings');
      else reviewPass = true;
      if (confirmedHash && effectiveReview.reviewedTextHash && effectiveReview.reviewedTextHash !== confirmedHash) add(CODES.HASH_MISMATCH, 'review was made on a different text hash', { reviewedTextHash: effectiveReview.reviewedTextHash, confirmedTextHash: confirmedHash });
      if (confirmedHash && !effectiveReview.reviewedTextHash) add(CODES.HASH_MISMATCH, 'review is missing reviewedTextHash');
    }
    // G5: every finding from clarify/conflict reviews of this same version must have
    // an effective user decision. A decision never rewrites text or scope: choices
    // that need new wording block this version until the user confirms a new version
    // and that version passes a fresh independent review.
    let unresolved = 0;
    const decisionBlockers = [];
    for (const review of reviews) {
      const status = reviewStatusOf(review);
      if (status !== 'clarify' && status !== 'conflict') continue;
      const rid = reviewIdOf(review);
      for (const finding of review.findings) {
        const fid = findingIdOf(finding);
        const candidates = decisions.filter((d) => d.reviewId === rid && d.findingId === fid
          && (d.versionId === undefined || d.versionId === versionId));
        const resolvedOnes = candidates.filter((d) => d.resolved !== false && d.unresolved !== true);
        if (resolvedOnes.length === 0) {
          unresolved += 1;
          add(CODES.CONFLICT_UNRESOLVED, 'an ambiguity/conflict finding has no user decision', { reviewId: rid, findingId: fid });
          const pendingEdit = candidates.find((d) => d.choice === 'edit_text' && (d.resolved === false || d.unresolved === true));
          if (pendingEdit) {
            const b = { code: CODES.ACTIVATION_BLOCKED, message: 'the user chose to edit the rule; confirm the new wording and complete a fresh independent review', details: { reason: 'EDIT_REQUIRED', reviewId: rid, findingId: fid, decisionId: decisionIdOf(pendingEdit) || null, choice: 'edit_text' } };
            blockers.push(b); decisionBlockers.push(b);
          }
          continue;
        }
        const choices = Array.from(new Set(resolvedOnes.map((d) => d.choice)));
        if (choices.length !== 1) {
          const b = { code: CODES.ACTIVATION_BLOCKED, message: 'conflicting user decisions exist for the same finding', details: { reason: 'CONFLICTING_DECISIONS', reviewId: rid, findingId: fid, choices } };
          blockers.push(b); decisionBlockers.push(b);
          continue;
        }
        const decision = resolvedOnes[resolvedOnes.length - 1];
        const choice = decision.choice;
        let reason = null;
        let message = null;
        if (choice === 'supersede_old') {
          if (!decision.targetRuleId || decision.targetRuleId === ruleId) {
            reason = 'SUPERSEDE_TARGET_REQUIRED'; message = 'supersede_old requires a different active target rule';
          }
        } else if (choice === 'edit_text') {
          reason = 'EDIT_REQUIRED'; message = 'the user chose to edit the rule; confirm the new wording and complete a fresh independent review';
        } else if (choice === 'keep_old' || choice === 'abandon_new') {
          reason = 'ABANDONED_BY_DECISION'; message = 'the user chose to keep the old rule; the new rule must be withdrawn';
        } else if (choice === 'exception_to_old' || choice === 'narrow_new_scope') {
          reason = 'COORDINATED_EDIT_REQUIRED'; message = 'this choice requires a coordinated scope/old-rule edit that is not available in M4 v1; confirm new wording or supersede_old instead';
        } else {
          reason = 'UNKNOWN_DECISION'; message = 'unknown user decision choice: ' + String(choice);
        }
        if (reason) {
          const b = { code: CODES.ACTIVATION_BLOCKED, message, details: { reason, reviewId: rid, findingId: fid, decisionId: decisionIdOf(decision) || null, choice: choice ?? null } };
          blockers.push(b); decisionBlockers.push(b);
        }
      }
    }
    if (effectiveReview && reviewPass && effectiveReview.baseRulesHash !== baseHash) {
      add(CODES.REVIEW_STALE, 'active rule set changed since the review; fresh independent review is required', { reviewBaseRulesHash: effectiveReview.baseRulesHash || null, currentBaseRulesHash: baseHash });
    }
    if (effectiveReview && reviewPass && !effectiveReview.baseRulesHash) add(CODES.REVIEW_STALE, 'review is missing baseRulesHash');
    return { eligible: blockers.length === 0, blockers, confirmation, confirmationId: confirmation ? confirmationIdOf(confirmation) : null, effectiveReview, reviewId: effectiveReview ? reviewIdOf(effectiveReview) : null, reviewPass, unresolvedCount: unresolved, decisionBlockers, confirmedHash, reviewedTextHash: reviewedTextHashOf(version), baseRulesHash: baseHash, permanence };
  }

  async function evaluateForRule(ruleId, versionId, userId) {
    const { rule } = await loadRule(ruleId);
    const memory = await loadMemory(rule);
    const { version } = await loadVersion(rule, versionId || rule.currentVersionId);
    const vid = versionIdOf(version);
    const reviews = await loadReviews(ruleId, vid);
    const confirmations = await loadConfirmations(ruleId, vid);
    const decisions = await loadDecisions(ruleId);
    const activeEntries = await loadActiveEntries();
    const supersedes = supersedePlanFrom(ruleId, decisions, activeEntries);
    const effectiveRules = effectiveRulesFrom(activeEntries, { ruleId, supersedes });
    const baseHash = computeBaseRulesHash(effectiveRules);
    const gates = evaluateGates({ rule, memory, version, confirmations, reviews, decisions, effectiveRules, baseHash, userId });
    return { rule, memory, version, versionId: vid, reviews, confirmations, decisions, activeEntries, supersedes, effectiveRules, baseHash, gates };
  }

  async function recordReviewFailure({ ruleId, versionId, reviewId, error, reviewedTextHash, baseRulesHash, inputHash, startedAt, startedMs, requestId, userId }) {
    const endedMs = clockMillis(clock);
    const meta = error && error.metadata && plain(error.metadata) ? error.metadata : {};
    let code = error && typeof error.code === 'string' ? error.code : RULE_REVIEW_CODES.PROVIDER_ERROR;
    if (isRuleServiceError(error) && (code === CODES.REVIEW_STALE || code === CODES.REVIEW_SCHEMA)) code = code;
    else if (!code.startsWith('RULE_REVIEW_') && !code.startsWith('M4_')) code = RULE_REVIEW_CODES.PROVIDER_ERROR;
    const reason = (error && error.details && error.details.reason) || meta.errorReason || code;
    const statusText = code === RULE_REVIEW_CODES.TIMEOUT ? 'timeout' : code === RULE_REVIEW_CODES.ABORTED ? 'cancelled' : 'error';
    const usage = meta.usage && plain(meta.usage) ? meta.usage : { inputTokens: null, outputTokens: null, reasoningTokens: null, totalTokens: null };
    const startedAtText = meta.startedAt || startedAt;
    const finishedAtText = meta.finishedAt || new Date(endedMs).toISOString();
    const latencyMs = Number.isFinite(meta.latencyMs) ? meta.latencyMs : Math.max(0, endedMs - startedMs);
    const failureRecord = {
      reviewId,
      ruleId,
      versionId,
      reviewedTextHash: reviewedTextHash || meta.reviewedTextHash || null,
      verdict: 'error',
      status: 'error',
      summary: null,
      findings: [],
      provider: typeof meta.provider === 'string' ? meta.provider : '',
      model: typeof meta.model === 'string' ? meta.model : '',
      promptVersion: meta.promptVersion || RULE_REVIEW_PROMPT_VERSION,
      promptHash: meta.promptHash || null,
      inputHash: inputHash || meta.inputHash || null,
      baseRulesHash: baseRulesHash || meta.baseRulesHash || null,
      startedAt: startedAtText,
      finishedAt: finishedAtText,
      latencyMs,
      usage,
      errorCode: code,
      errorReason: reason,
      errorMessage: error && error.message ? String(error.message).slice(0, 1000) : code,
    };
    let recorded = null;
    try {
      if (typeof store.recordReview === 'function') recorded = await store.recordReview(failureRecord);
    } catch (recordError) {
      await audit('rule.review.failure_record_failed', { actorKind: 'reviewer', actorId: 'dsh-engram:rule-service', targetId: ruleId, versionId, requestId, detail: { errorCode: code, recordErrorCode: recordError && recordError.code ? recordError.code : null } });
    }
    // Human-readable failure reason is an immutable audit narrative, never a verdict.
    await audit('rule.review.narrative', { actorKind: 'reviewer', actorId: 'dsh-engram:rule-service', targetId: ruleId, versionId, requestId, detail: { reviewId, summary: null, notes: null, errorReason: reason, errorMessage: failureRecord.errorMessage, errorCode: code } });
    await audit('rule.review.failed', { actorKind: 'reviewer', actorId: 'dsh-engram:rule-service', targetId: ruleId, versionId, requestId, detail: { reviewId, errorCode: code, reason } });
    return { reviewId, error: { code, reason, message: failureRecord.errorMessage, status: 'error' }, recorded: Boolean(recorded) };
  }

  async function applyReviewResultInternal({ ruleId, versionId, result, reviewId, requestId, userId }) {
    let ctx;
    try { ctx = await evaluateForRule(ruleId, versionId, userId); } catch (error) { throw toRuleServiceError(error); }
    if (!ctx.version || ctx.rule.currentVersionId !== ctx.versionId) throw new RuleServiceError(CODES.REVIEW_STALE, 'rule version changed before the review result could be applied', { ruleId, versionId, currentVersionId: ctx.rule.currentVersionId });
    if (!plain(result)) throw new RuleServiceError(CODES.REVIEW_SCHEMA, 'reviewer returned no result object');
    if (result.ok !== true || result.version !== 1) throw new RuleServiceError(CODES.REVIEW_SCHEMA, 'reviewer result is not ok/version 1');
    if (result.ruleId !== undefined && result.ruleId !== null && result.ruleId !== ruleId) throw new RuleServiceError(CODES.REVIEW_STALE, 'reviewer result belongs to another rule', { resultRuleId: result.ruleId });
    if (result.versionId !== undefined && result.versionId !== null && result.versionId !== ctx.versionId) throw new RuleServiceError(CODES.REVIEW_STALE, 'reviewer result belongs to another version', { resultVersionId: result.versionId });
    if (result.promptVersion !== undefined && result.promptVersion !== RULE_REVIEW_PROMPT_VERSION) throw new RuleServiceError(CODES.REVIEW_SCHEMA, 'reviewer prompt version is not the accepted version', { promptVersion: result.promptVersion });
    const version = ctx.version;
    const input = {
      rule: {
        originalText: originalTextOf(version),
        confirmedText: confirmedTextOf(version),
        scope: normalizeStoredScope(version.scope),
        kind: 'rule',
      },
      existingEffectiveRules: ctx.effectiveRules,
      locale,
    };
    let snapshot;
    let parsed;
    let reviewAudit = { schemaVersion: 1, offsetCanonicalizationCount: 0, offsetCanonicalizations: [] };
    try {
      snapshot = buildReviewUserSnapshot(input);
      const checkedOutcome = parseReviewOutputWithAudit({
        version: result.version,
        verdict: result.verdict,
        summary: result.summary,
        ambiguities: result.ambiguities,
        conflicts: result.conflicts,
        ...(result.notes !== undefined && result.notes !== null ? { notes: result.notes } : {}),
      }, { snapshot });
      parsed = checkedOutcome.result;
    } catch (error) {
      throw new RuleServiceError(CODES.REVIEW_SCHEMA, 'reviewer result failed local schema validation: ' + (error && error.message ? error.message : 'invalid'), { reason: error && error.details && error.details.reason ? error.details.reason : 'schema' });
    }
    // The local reparse above sees already-canonical offsets from a real
    // provider, so it cannot reveal repairs that happened on the raw output.
    // Adopt the audit only through the provider's trusted-result registry and
    // only after independently matching every entry to the accepted findings.
    // A plain result.reviewSchemaAudit field from a caller is ignored.
    const trustedAudit = getTrustedReviewSchemaAudit(result);
    if (trustedAudit) {
      try {
        if (!plain(trustedAudit) || trustedAudit.schemaVersion !== 1 || !Number.isInteger(trustedAudit.offsetCanonicalizationCount) || !Array.isArray(trustedAudit.offsetCanonicalizations) || trustedAudit.offsetCanonicalizationCount !== trustedAudit.offsetCanonicalizations.length) throw new Error('malformed audit envelope');
        const seenPaths = new Set();
        for (const entry of trustedAudit.offsetCanonicalizations) {
          if (!plain(entry) || entry.kind !== 'ambiguity-offset-canonicalized') throw new Error('unknown audit entry');
          const match = /^\$\.ambiguities\[(\d+)\]$/.exec(entry.path);
          if (!match || seenPaths.has(entry.path)) throw new Error('invalid audit path');
          seenPaths.add(entry.path);
          const a = parsed.ambiguities[Number(match[1])];
          if (!a || entry.canonicalStart !== a.start || entry.canonicalEnd !== a.end || entry.snippetSha256 !== sha256Hex(a.snippet)) throw new Error('audit does not match accepted finding');
          if (!Number.isInteger(entry.originalStart) || !Number.isInteger(entry.originalEnd) || (entry.originalStart === a.start && entry.originalEnd === a.end)) throw new Error('audit is not a repair');
        }
        if (parsed.ambiguities.length !== 0 && trustedAudit.offsetCanonicalizationCount > parsed.ambiguities.length) throw new Error('audit count exceeds findings');
        reviewAudit = trustedAudit;
      } catch (error) {
        throw new RuleServiceError(CODES.REVIEW_SCHEMA, 'review schema audit failed validation', { reason: 'review-schema-audit-invalid' });
      }
    }
    const reviewedText = snapshot.rule.reviewedText;
    const expectedReviewedHash = sha256Hex(reviewedText);
    const expectedBaseHash = computeBaseRulesHash(snapshot.existingEffectiveRules);
    const expectedInputHash = computeRuleReviewInputHash(input);
    if (result.reviewedTextHash !== expectedReviewedHash) throw new RuleServiceError(CODES.REVIEW_STALE, 'reviewedTextHash does not match the current rule text', { expected: expectedReviewedHash, actual: result.reviewedTextHash ?? null });
    if (result.baseRulesHash !== expectedBaseHash) throw new RuleServiceError(CODES.REVIEW_STALE, 'baseRulesHash does not match the current effective rule set', { expected: expectedBaseHash, actual: result.baseRulesHash ?? null });
    if (result.inputHash !== expectedInputHash) throw new RuleServiceError(CODES.REVIEW_SCHEMA, 'inputHash does not match the normalized review snapshot', { expected: expectedInputHash, actual: result.inputHash ?? null });
    const byRuleId = new Map(snapshot.existingEffectiveRules.map((r) => [r.ruleId, r]));
    const now = nowIso(clock);
    const findings = [];
    // Storage shape: {findingId, code, severity, message, details}. The structured
    // finding lives in details; code/message are only the queryable projection.
    parsed.ambiguities.forEach((a) => {
      findings.push({
        findingId: randomId('rf_a'),
        code: 'ambiguity',
        severity: null,
        message: a.question || a.issue || a.snippet,
        details: {
          kind: 'ambiguity',
          snippet: a.snippet,
          start: a.start,
          end: a.end,
          startOffset: a.start,
          endOffset: a.end,
          issue: a.issue,
          interpretations: a.interpretations,
          question: a.question,
          options: a.options,
        },
      });
    });
    parsed.conflicts.forEach((c) => {
      const target = byRuleId.get(c.withRuleId);
      findings.push({
        findingId: randomId('rf_c'),
        code: 'conflict',
        severity: null,
        message: c.explanation || c.aspect || c.withRuleId,
        details: {
          kind: 'conflict',
          snippet: c.snippet,
          withRuleId: c.withRuleId,
          withRuleVersionHash: target ? target.versionHash : null,
          aspect: c.aspect,
          explanation: c.explanation,
        },
      });
    });
    const actualReviewId = reviewId || randomId('rv');
    const usage = plain(result.usage) ? {
      inputTokens: result.usage.inputTokens ?? null,
      outputTokens: result.usage.outputTokens ?? null,
      reasoningTokens: result.usage.reasoningTokens ?? null,
      totalTokens: result.usage.totalTokens ?? null,
    } : { inputTokens: null, outputTokens: null, reasoningTokens: null, totalTokens: null };
    const record = {
      reviewId: actualReviewId,
      ruleId,
      versionId: ctx.versionId,
      reviewedTextHash: expectedReviewedHash,
      verdict: parsed.verdict,
      status: parsed.verdict,
      summary: parsed.summary,
      notes: parsed.notes ?? null,
      findings,
      provider: typeof result.provider === 'string' ? result.provider : '',
      model: typeof result.model === 'string' ? result.model : '',
      route: result.route ?? null,
      promptVersion: result.promptVersion || RULE_REVIEW_PROMPT_VERSION,
      promptHash: result.promptHash ?? null,
      inputHash: expectedInputHash,
      baseRulesHash: expectedBaseHash,
      startedAt: result.startedAt || now,
      finishedAt: result.finishedAt || now,
      latencyMs: Number.isFinite(result.latencyMs) ? result.latencyMs : 0,
      usage,
      errorCode: null,
      invocationId: result.invocationId ?? null,
    };
    let stored;
    try { stored = await store.recordReview(record); } catch (error) { throw toRuleServiceError(error); }
    // v5 has no summary/notes columns by design: keep the model's human-readable
    // narrative beside the immutable verdict as hash-chained audit data. Failure to
    // append it never changes or hides the stored verdict.
    await audit('rule.review.narrative', { actorKind: 'reviewer', actorId: 'dsh-engram:rule-service', targetId: ruleId, versionId: ctx.versionId, requestId, detail: { reviewId: actualReviewId, summary: parsed.summary ?? null, notes: parsed.notes ?? null, errorReason: null, errorMessage: null } });
    await audit('rule.review.recorded', { actorKind: 'reviewer', actorId: 'dsh-engram:rule-service', targetId: ruleId, versionId: ctx.versionId, requestId, detail: { reviewId: actualReviewId, verdict: parsed.verdict, findings: findings.length, offsetCanonicalizationCount: reviewAudit.offsetCanonicalizationCount, offsetCanonicalizations: reviewAudit.offsetCanonicalizations } });
    return { reviewId: actualReviewId, verdict: parsed.verdict, review: { reviewId: actualReviewId, status: parsed.verdict, summary: parsed.summary, findings: stored && Array.isArray(stored.findings) ? stored.findings : findings }, stored };
  }

  function makeReviewInput(ctx) {
    const version = ctx.version;
    return {
      rule: {
        originalText: originalTextOf(version),
        confirmedText: confirmedTextOf(version),
        scope: normalizeStoredScope(version.scope),
        kind: 'rule',
      },
      existingEffectiveRules: ctx.effectiveRules,
      locale,
    };
  }

  async function runReview({ ruleId, versionId, requestId, userId, allowAfterFindings = false, signal = null, reason = 'manual' }) {
    const ctx = await evaluateForRule(ruleId, versionId, userId);
    const ruleState = ctx.rule.activationState;
    if (ruleState === 'withdrawn' || ruleState === 'superseded' || ruleState === 'active') throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'rule is not pending review (state=' + String(ruleState) + ')');
    const effective = latestNonError(ctx.reviews);
    const status = effective ? reviewStatusOf(effective) : null;
    if (status === 'pass') {
      // A clean model review only stages the rule. Activation is never a side
      // effect of review, retry, submit, confirm, or arbitration; it requires
      // the separate explicit user confirmation handled by confirmActivation.
      const stale = ctx.gates.blockers.some((b) => b.code === CODES.REVIEW_STALE);
      if (!stale) return { kind: 'alreadyReviewed', reviewId: reviewIdOf(effective), blockers: ctx.gates.blockers || [], effectiveReview: effective };
    }
    if (status === 'clarify' || status === 'conflict') {
      const unresolved = ctx.gates.unresolvedCount;
      const decisionBlockers = ctx.gates.decisionBlockers || [];
      if (!allowAfterFindings || unresolved > 0 || decisionBlockers.length > 0) throw new RuleServiceError(CODES.REVIEW_NOT_RETRYABLE, 'clarify/conflict findings cannot be retried away; resolve them, confirm revised text, or use the supported supersede decision', { status, unresolvedFindings: unresolved, decisionBlockers });
    }
    let input;
    let snapshot;
    try {
      input = makeReviewInput(ctx);
      snapshot = buildReviewUserSnapshot(input);
    } catch (error) {
      if (error instanceof RuleServiceError) throw error;
      throw new RuleServiceError(CODES.INVALID_INPUT, 'rule cannot be sent for review: ' + (error && error.message ? error.message : 'invalid review input'), { reason: error && error.details && error.details.reason ? error.details.reason : 'invalid-input', reviewCode: error && error.code ? error.code : null });
    }
    const reviewedText = snapshot.rule.reviewedText;
    const reviewedTextHash = sha256Hex(reviewedText);
    const baseRulesHash = computeBaseRulesHash(snapshot.existingEffectiveRules);
    const inputHash = computeRuleReviewInputHash(input);
    const reviewId = randomId('rv');
    const startedMs = clockMillis(clock);
    const startedAt = new Date(startedMs).toISOString();
    if (!reviewerFn) {
      const err = new RuleReviewError(RULE_REVIEW_CODES.ROUTE_UNAVAILABLE, 'no independent rule reviewer is configured', { reason: 'reviewer-not-configured' });
      const failure = await recordReviewFailure({ ruleId, versionId: ctx.versionId, reviewId, error: err, reviewedTextHash, baseRulesHash, inputHash, startedAt, startedMs, requestId, userId });
      return { kind: 'failed', reviewId, failure };
    }
    let result;
    try {
      result = await reviewerFn(input, { ...(signal ? { signal } : {}), ruleId, versionId: ctx.versionId, reviewId });
    } catch (error) {
      const failure = await recordReviewFailure({ ruleId, versionId: ctx.versionId, reviewId, error, reviewedTextHash, baseRulesHash, inputHash, startedAt, startedMs, requestId, userId });
      return { kind: 'failed', reviewId, failure };
    }
    let applied;
    try {
      applied = await applyReviewResultInternal({ ruleId, versionId: ctx.versionId, result, reviewId, requestId, userId });
    } catch (error) {
      const failure = await recordReviewFailure({ ruleId, versionId: ctx.versionId, reviewId, error, reviewedTextHash, baseRulesHash, inputHash, startedAt, startedMs, requestId, userId });
      return { kind: 'failed', reviewId, failure };
    }
    if (applied.verdict !== 'pass') return { kind: 'reviewed', reviewId: applied.reviewId, verdict: applied.verdict };
    return { kind: 'reviewed', reviewId: applied.reviewId, verdict: 'pass', blockers: [] };
  }

  function requestReview(args = {}) {
    let userId;
    try {
      userId = requireUser(args, { confirm: false });
    } catch (error) { return Promise.reject(error); }
    const ruleId = requireId(args.ruleId, 'ruleId');
    const versionId = requireId(args.versionId, 'versionId');
    const requestId = args.requestId ?? null;
    const key = ruleId + '|' + versionId + '|' + String(requestId || 'auto');
    if (inFlight.has(key)) return inFlight.get(key);
    const p = (async () => {
      try {
        await audit('rule.review.requested', { actorKind: 'user', actorId: userId, targetId: ruleId, versionId, requestId, detail: { reason: args.reason || 'manual' } });
        return await runReview({ ruleId, versionId, requestId, userId, allowAfterFindings: args.allowAfterFindings === true, signal: args.signal ?? null, reason: args.reason || 'manual' });
      } finally { inFlight.delete(key); }
    })();
    inFlight.set(key, p);
    return p;
  }

  async function confirmActivation(args = {}) {
    // The ONE explicit activation-confirmation path. It is a trusted host/user
    // service operation, never exposed to model tools, and it never invokes a
    // model or reviewer. Model passes only ever reach passed_staged.
    const userId = requireUser(args, { confirm: true });
    const ruleId = requireId(args.ruleId, 'ruleId');
    const expectedVersionId = requireId(args.versionId, 'versionId');
    const expectedTextHash = requireId(args.textHash, 'textHash');
    const expectedReviewId = requireId(args.reviewId, 'reviewId');
    const requestId = args.requestId ?? null;
    const ctx = await evaluateForRule(ruleId, expectedVersionId, userId);
    const state = activationStateOf(ctx.rule);
    if (ctx.rule.currentVersionId !== expectedVersionId || ctx.versionId !== expectedVersionId) {
      throw new RuleServiceError(CODES.VERSION_CONFLICT, 'activation confirmation must target the rule current version', { versionId: expectedVersionId, currentVersionId: ctx.rule.currentVersionId || null });
    }
    const confirmedText = confirmedTextOf(ctx.version);
    const confirmedHash = confirmedText === null ? null : sha256Hex(confirmedText);
    if (!confirmedHash || expectedTextHash !== confirmedHash) {
      throw new RuleServiceError(CODES.HASH_MISMATCH, 'textHash does not match the current confirmed text; refresh state before confirming', { versionId: expectedVersionId });
    }
    // Owner = the user whose explicit confirmation record covers this exact
    // version and confirmed text. A model, another user, or a stale version
    // cannot confirm activation.
    const matchingConfirmations = ctx.confirmations.filter((c) => (c.versionId || c.version_id) === expectedVersionId
      && USER_CONFIRMATION_ACTIONS.has(c.action)
      && c.confirmedTextHash === confirmedHash);
    if (matchingConfirmations.length === 0) {
      throw new RuleServiceError(CODES.CONFIRMATION_REQUIRED, 'no explicit user confirmation matches this version and confirmed text hash');
    }
    const ownerIds = new Set(matchingConfirmations.map((c) => c.confirmedBy).filter(Boolean));
    if (ownerIds.size === 0) throw new RuleServiceError(CODES.CONFIRMATION_REQUIRED, 'confirmation has no trusted user owner');
    if (!ownerIds.has(userId) || !ctx.gates.confirmation || ctx.gates.confirmation.confirmedBy !== userId) {
      throw forbidden('only the user who explicitly confirmed this rule version may confirm activation');
    }
    const effectiveReview = ctx.gates.effectiveReview;
    if (!effectiveReview || ctx.gates.reviewPass !== true) {
      throw new RuleServiceError(CODES.REVIEW_NOT_PASS, 'only a completed clean independent review pass can be confirmed for activation', { status: effectiveReview ? reviewStatusOf(effectiveReview) : null, activationState: state });
    }
    if (expectedReviewId !== ctx.gates.reviewId) {
      throw new RuleServiceError(CODES.REVIEW_STALE, 'reviewId is not the latest completed pass for this version; refresh state before confirming', { reviewId: expectedReviewId, latestReviewId: ctx.gates.reviewId || null });
    }
    if (effectiveReview.reviewedTextHash && effectiveReview.reviewedTextHash !== confirmedHash) {
      throw new RuleServiceError(CODES.HASH_MISMATCH, 'pass review does not cover the current confirmed text', { versionId: expectedVersionId });
    }
    if (state === 'active') {
      if (ctx.rule.activeVersionId !== expectedVersionId) {
        throw new RuleServiceError(CODES.VERSION_CONFLICT, 'active version differs from the confirmation target', { versionId: expectedVersionId, activeVersionId: ctx.rule.activeVersionId || null });
      }
      // Idempotent retry: identity, version, review and hash were all verified
      // above against the authoritative read. No store write and no new pin.
      const view = await getRuleView({ ruleId });
      const pin = view.activePin || null;
      return {
        ...view, activated: true, alreadyActive: true, idempotent: true, activation: null, reviewId: expectedReviewId,
        activationReceipt: { alreadyActive: true, idempotent: true, pinId: pin ? (pin.pinId || pin.pin_id || null) : null, pinSource: pin ? (pin.pinSource || pin.pin_source || null) : null, presence: view.presence || null, activationState: view.activationState },
      };
    }
    if (state === 'withdrawn' || state === 'superseded') {
      throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'rule cannot be activated from state ' + state, { activationState: state });
    }
    if (state !== 'passed_staged') {
      throw new RuleServiceError(CODES.ACTIVATION_BLOCKED, 'rule must be passed_staged before explicit activation confirmation', { reason: 'STATE_NOT_STAGED', activationState: state });
    }
    // G6: bind the confirmation to the exact review base rule set (gates
    // recompute it from current active rules and planned supersedes).
    if (effectiveReview.baseRulesHash !== ctx.baseHash) {
      throw new RuleServiceError(CODES.REVIEW_STALE, 'the effective rule set changed since the pass review; a fresh independent review is required before activation', { reason: 'BASE_RULES_HASH_STALE', reviewBaseRulesHash: effectiveReview.baseRulesHash || null, effectiveBaseRulesHash: ctx.baseHash || null });
    }
    if (!ctx.gates.eligible) {
      const first = ctx.gates.blockers[0] || { code: CODES.ACTIVATION_BLOCKED, details: {} };
      throw new RuleServiceError(first.code, first.message || 'rule is not eligible for activation', { ...(first.details || {}), blockers: ctx.gates.blockers });
    }
    const activationArgs = {
      ruleId,
      versionId: expectedVersionId,
      confirmationId: ctx.gates.confirmationId,
      reviewId: expectedReviewId,
      userId,
      requestId: requestId ?? null,
      supersedes: ctx.supersedes,
    };
    let activation;
    try {
      if (ctx.supersedes.length > 0) {
        if (typeof store.activateBatch !== 'function') throw new RuleServiceError(CODES.ATOMIC_BATCH_UNAVAILABLE, 'atomic batch activation is unavailable');
        // Supersede is applied atomically with activation; storage validates the
        // persisted user decision and never trusts caller-supplied evidence.
        const storeSupersedes = ctx.supersedes.map((s) => ({ ruleId: s.ruleId, ...(s.decisionId ? { decisionId: s.decisionId } : {}), reason: 'user supersede_old confirm' + (s.decisionId ? ':' + s.decisionId : '') }));
        activation = await store.activateBatch({ items: [{ ruleId, versionId: expectedVersionId, confirmationId: ctx.gates.confirmationId, reviewId: expectedReviewId }], supersedes: storeSupersedes, userId, requestId: requestId ?? null });
      } else {
        activation = await store.activate({ ...activationArgs });
      }
    } catch (error) { throw toRuleServiceError(error); }
    const activationRecord = activation && Array.isArray(activation.items) ? activation.items[0] : activation;
    const pin = activationRecord && activationRecord.pin ? activationRecord.pin : null;
    await audit('rule.activation.confirmed', { actorKind: 'user', actorId: userId, targetId: ruleId, versionId: expectedVersionId, requestId, detail: { reviewId: expectedReviewId, supersedes: ctx.supersedes } });
    const out = await outcomeAfter(ruleId, { versionId: expectedVersionId, activated: true, alreadyActive: false, idempotent: Boolean(activation && activation.idempotent), activation, reviewId: expectedReviewId });
    return {
      ...out,
      activationReceipt: { alreadyActive: false, idempotent: Boolean(activation && activation.idempotent), pinId: pin ? (pin.pinId || pin.pin_id || null) : null, pinSource: pin ? (pin.pinSource || pin.pin_source || null) : null, presence: out.presence || null, activationState: out.activationState },
    };
  }

  async function getRuleView({ ruleId: rawRuleId } = {}) {
    const ruleId = requireId(rawRuleId, 'ruleId');
    const { rule } = await loadRule(ruleId);
    const memory = await loadMemory(rule);
    const versions = await loadVersions(ruleId);
    const currentId = rule.currentVersionId || (versions.length ? versionIdOf(versions[versions.length - 1]) : null);
    const currentVersion = versions.find((v) => versionIdOf(v) === currentId) || versions[versions.length - 1] || null;
    if (!currentVersion) throw notFound('rule has no versions: ' + ruleId);
    const versionId = versionIdOf(currentVersion);
    const reviews = await loadReviews(ruleId, versionId);
    const confirmations = await loadConfirmations(ruleId, versionId);
    const pins = await loadPins(rule);
    const decisions = await loadDecisions(ruleId);
    const activeEntries = await loadActiveEntries();
    const supersedes = supersedePlanFrom(ruleId, decisions, activeEntries);
    const effectiveRules = effectiveRulesFrom(activeEntries, { ruleId, supersedes });
    const baseHash = computeBaseRulesHash(effectiveRules);
    const effectiveReview = latestNonError(reviews);
    const attempt = latestAttempt(reviews);
    const activeMap = new Map(activeEntries.map((entry) => [entry.ruleId || entry.rule_id, entry]));
    const activeVersionByRule = new Map();
    for (const r of versions) activeVersionByRule.set(versionIdOf(r), r);
    const targetCache = new Map();
    async function targetInfo(targetRuleId, versionHashHint) {
      if (activeMap.has(targetRuleId)) {
        const entry = activeMap.get(targetRuleId);
        const hash = entry.confirmedTextHash || sha256Hex(entry.confirmedText || '');
        const versionHash = ruleVersionHash(entry.revision, hash);
        return { id: targetRuleId, ruleId: targetRuleId, text: entry.confirmedText, versionHash, presence: 'always', active: true };
      }
      if (targetCache.has(targetRuleId)) return targetCache.get(targetRuleId);
      let info = { id: targetRuleId, ruleId: targetRuleId, text: null, versionHash: versionHashHint || null, presence: null, active: false };
      try {
        const r = ruleOf(await read.getRule(targetRuleId));
        if (r) {
          const vers = await loadVersions(targetRuleId);
          const av = vers.find((v) => versionIdOf(v) === r.activeVersionId) || vers.find((v) => versionIdOf(v) === r.currentVersionId) || null;
          if (av && confirmedTextOf(av) !== null) {
            const text = confirmedTextOf(av);
            const hash = sha256Hex(text);
            info = { id: targetRuleId, ruleId: targetRuleId, text, versionHash: ruleVersionHash(versionNumber(av), hash), presence: null, active: false };
          }
        }
      } catch { /* target may no longer exist */ }
      targetCache.set(targetRuleId, info);
      return info;
    }
    async function decorateReview(review, narratives = null) {
      if (!review) return null;
      const status = reviewStatusOf(review);
      const reviewIdentity = reviewIdOf(review);
      const narrative = (narratives && narratives.get(reviewIdentity)) || (review.narrative && typeof review.narrative === 'object' ? review.narrative : null) || {};
      const findings = Array.isArray(review.findings) ? review.findings : [];
      const ambiguities = [];
      const conflicts = [];
      for (const f of findings) {
        const kind = findingKindOf(f);
        const details = f.details && typeof f.details === 'object' && !Array.isArray(f.details) ? f.details : {};
        if (kind === 'ambiguity') {
          ambiguities.push({
            findingId: findingIdOf(f),
            kind: 'ambiguity',
            snippet: f.snippet ?? details.snippet ?? null,
            start: f.start ?? f.startOffset ?? f.start_offset ?? details.start ?? details.startOffset ?? null,
            end: f.end ?? f.endOffset ?? f.end_offset ?? details.end ?? details.endOffset ?? null,
            issue: f.issue ?? details.issue ?? null,
            interpretations: parseMaybeJson(f.interpretations ?? details.interpretations ?? f.interpretationsJson, []),
            question: f.question ?? details.question ?? f.message ?? null,
            options: parseMaybeJson(f.options ?? details.options ?? f.optionsJson, []),
          });
        } else if (kind === 'conflict') {
          const targetRuleId = f.withRuleId || f.with_rule_id || details.withRuleId || details.with_rule_id || null;
          const versionHashHint = f.withRuleVersionHash || f.with_rule_version_hash || details.withRuleVersionHash || details.with_rule_version_hash || null;
          let info = { id: targetRuleId, ruleId: targetRuleId, text: null, versionHash: versionHashHint, presence: null, active: false };
          if (targetRuleId) info = await targetInfo(targetRuleId, versionHashHint);
          conflicts.push({
            findingId: findingIdOf(f),
            kind: 'conflict',
            snippet: f.snippet ?? details.snippet ?? null,
            withRuleId: targetRuleId,
            withRuleVersionHash: info.versionHash || versionHashHint || null,
            aspect: f.aspect ?? details.aspect ?? null,
            explanation: f.explanation ?? details.explanation ?? f.message ?? null,
            targetRule: info,
          });
        }
      }
      const errorCode = review.errorCode || review.error_code || null;
      const derivedSummary = status === 'pass'
        ? 'Independent rule review passed with no findings.'
        : (status === 'clarify' || status === 'conflict')
          ? 'Independent rule review returned findings that need a user decision or text clarification.'
          : status === 'error'
            ? 'Independent rule review failed; the previous effective verdict is unchanged.'
            : 'Rule review status: ' + String(status);
      return {
        reviewId: reviewIdentity,
        ruleId: review.ruleId ?? ruleId ?? null,
        versionId: review.versionId ?? versionId ?? null,
        reviewNo: review.reviewNo ?? review.review_no ?? null,
        status,
        verdict: status === 'error' ? null : status,
        summary: review.summary ?? narrative.summary ?? derivedSummary,
        notes: review.notes ?? narrative.notes ?? null,
        ambiguities,
        conflicts,
        findings: findings.map((f) => ({ ...f, findingId: findingIdOf(f), kind: findingKindOf(f), details: f.details && typeof f.details === 'object' ? f.details : {} })),
        error: status === 'error' ? { code: errorCode || RULE_REVIEW_CODES.PROVIDER_ERROR, reason: review.errorReason || review.error_reason || narrative.errorReason || null, message: review.errorMessage || review.error_message || narrative.errorMessage || 'independent rule review failed' } : null,
        errorCode,
        reviewedTextHash: review.reviewedTextHash || review.reviewed_text_hash || null,
        baseRulesHash: review.baseRulesHash || review.base_rules_hash || null,
        inputHash: review.inputHash || review.input_hash || null,
        promptVersion: review.promptVersion || review.prompt_version || null,
        promptHash: review.promptHash || review.prompt_hash || null,
        provider: review.provider || null,
        model: review.model || null,
        route: review.route || null,
        finish: review.finish || null,
        createdAt: review.createdAt || review.created_at || null,
        startedAt: review.startedAt || review.started_at || null,
        finishedAt: review.finishedAt || review.finished_at || null,
        latencyMs: review.latencyMs ?? review.latency_ms ?? null,
        usage: parseMaybeJson(review.usage ?? review.usageJson ?? review.usage_json, null),
      };
    }
    const narratives = await loadNarratives(ruleId);
    const latestReview = await decorateReview(attempt, narratives);
    const effectiveReviewView = await decorateReview(effectiveReview, narratives);
    const gates = activationStateOf(rule) === 'active' ? { eligible: false, blockers: [], confirmationId: null, reviewId: effectiveReview ? reviewIdOf(effectiveReview) : null, unresolvedCount: 0, reviewPass: true } : evaluateGates({ rule, memory, version: currentVersion, confirmations, reviews, decisions, effectiveRules, baseHash, userId: null });
    const text = confirmedTextOf(currentVersion) !== null ? confirmedTextOf(currentVersion) : originalTextOf(currentVersion);
    const scope = normalizeStoredScope(currentVersion.scope);
    const findings = latestReview ? latestReview.findings : [];
    const decisionsView = decisions.map((d) => ({ ...d, decisionId: decisionIdOf(d) }));
    const confirmationsView = confirmations.map((c) => ({ ...c, confirmationId: confirmationIdOf(c) }));
    const activePins = pins.filter(pinActiveOf);
    let nextAction = 'none';
    const state = activationStateOf(rule);
    if (state === 'pending_review' && !effectiveReview) nextAction = 'retry_review';
    else if (state === 'clarify' || state === 'conflict') nextAction = gates.unresolvedCount > 0 ? 'arbitrate_or_confirm_final' : 'retry_review_or_confirm_final';
    else if (state === 'passed_staged') nextAction = gates.confirmation ? (gates.blockers.some((b) => b.code === CODES.REVIEW_STALE) ? 'retry_review' : 'activate') : 'submit_initial';
    else if (state === 'pending_review' && latestReview && latestReview.status === 'error') nextAction = 'retry_review';
    else if (state === 'pending_review' && effectiveReview && reviewStatusOf(effectiveReview) === 'pass') nextAction = gates.blockers.some((b) => b.code === CODES.REVIEW_STALE) ? 'retry_review' : 'activate';
    if (gates.permanence && !gates.permanence.eligible && ['pending_review', 'passed_staged'].includes(state) && effectiveReview && reviewStatusOf(effectiveReview) === 'pass') nextAction = 'revise_to_permanent_rule';
    const view = {
      ruleId,
      memoryId: ruleMemoryId(rule),
      kind: rule.kind || memory.kind || 'rule',
      versionId,
      currentVersionId: currentId,
      activeVersionId: rule.activeVersionId ?? null,
      activationState: state,
      authority: rule.authority || null,
      origin: rule.origin || null,
      presence: memory.presence || null,
      memoryState: memory.state || null,
      scope,
      originalText: originalTextOf(currentVersion),
      confirmedText: confirmedTextOf(currentVersion),
      text,
      textHash: sha256Hex(text),
      reviewedTextHash: reviewedTextHashOf(currentVersion),
      originalTextHash: originalHashOf(currentVersion),
      revision: versionNumber(currentVersion),
      createdAt: rule.createdAt || rule.created_at || currentVersion.createdAt || currentVersion.created_at || null,
      updatedAt: rule.updatedAt || rule.updated_at || null,
      activatedAt: rule.activatedAt || rule.activated_at || null,
      versions: versions.map((v) => ({
        versionId: versionIdOf(v), revision: versionNumber(v), originalText: originalTextOf(v),
        originalTextHash: originalHashOf(v), confirmedText: confirmedTextOf(v), confirmedTextHash: confirmedHashOf(v),
        scope: normalizeStoredScope(v.scope), createdVia: v.createdVia || v.created_via || null,
        supersedesVersionId: v.supersedesVersionId || v.supersedes_version_id || null,
        createdAt: v.createdAt || v.created_at || null,
      })),
      reviews: [],
      latestReview,
      effectiveReview: effectiveReviewView,
      // Compatibility aliases for UI/reviewers: a status error marks a failed attempt, not a verdict.
      review: latestReview,
      confirmations: confirmationsView,
      decisions: decisionsView,
      pins: pins.map((p) => ({ ...p, active: pinActiveOf(p) })),
      activePin: activePins.length ? { ...activePins[activePins.length - 1], active: true } : null,
      ambiguities: latestReview ? latestReview.ambiguities : [],
      conflicts: latestReview ? latestReview.conflicts : [],
      findings,
      supersedes: supersedes.map((s) => ({ ruleId: s.ruleId, decisionId: s.decisionId, targetRule: activeMap.get(s.ruleId) ? { id: s.ruleId, ruleId: s.ruleId, text: activeMap.get(s.ruleId).confirmedText, versionHash: ruleVersionHash(activeMap.get(s.ruleId).revision, sha256Hex(activeMap.get(s.ruleId).confirmedText)) } : { id: s.ruleId, ruleId: s.ruleId } })),
      effectiveBaseRulesHash: baseHash,
      activationBlockers: gates.blockers,
      permanence: gates.permanence || null,
      unresolvedFindings: gates.unresolvedCount,
      canSubmitInitial: ['pending_review', 'passed_staged'].includes(state) && Number(rule.currentVersionNo) === 1 && !gates.confirmation,
      canConfirmFinal: ['pending_review', 'clarify', 'conflict', 'passed_staged'].includes(state),
      canRetryReview: ['pending_review', 'passed_staged'].includes(state) && (!effectiveReview || (latestReview && latestReview.status === 'error') || gates.blockers.some((b) => b.code === CODES.REVIEW_STALE)),
      canWithdraw: ['pending_review', 'clarify', 'conflict', 'passed_staged', 'active'].includes(state),
      canArbitrate: ['clarify', 'conflict'].includes(state) && gates.unresolvedCount > 0,
      nextAction,
    };
    view.reviews = await Promise.all(reviews.map((review) => decorateReview(review, narratives)));
    return view;
  }
  function activationStateOf(rule) { return rule.activationState || rule.activation_state || 'pending_review'; }

  async function outcomeAfter(ruleId, extra = {}) {
    const view = await getRuleView({ ruleId });
    return { ...view, ...extra, ruleId, versionId: extra.versionId || view.versionId, reviewId: extra.reviewId ?? (view.latestReview ? view.latestReview.reviewId : null), activationState: view.activationState, presence: view.presence, activated: extra.activated !== undefined ? extra.activated : view.activationState === 'active' };
  }

  async function registerPending(args = {}) {
    if (!plain(args)) throw invalid('request must be an object');
    const text = requireText(args.text, 'text');
    const scope = normalizeScopeInput(args.scope);
    const origin = args.origin || 'user_manual';
    if (!['user_manual', 'user_dialogue', 'model_inferred'].includes(origin)) throw invalid('unsupported rule origin: ' + String(origin));
    const authority = origin === 'model_inferred' ? 'model_recorded' : 'user';
    const createdBy = typeof args.createdBy === 'string' && args.createdBy.trim() ? args.createdBy.trim() : (typeof args.userId === 'string' && args.userId.trim() ? args.userId.trim() : 'system');
    if (origin !== 'model_inferred' && createdBy === 'system') throw invalid('user rule registration requires a userId/createdBy');
    const createdVia = args.createdVia || origin;
    const requestId = args.requestId ?? null;
    let created;
    try {
      created = await store.createPending({ originalText: text, scope, origin, authority, createdBy, createdVia, sourceRefs: args.sourceRefs ?? null, requestId });
    } catch (error) { throw toRuleServiceError(error); }
    if (!plain(created)) throw new RuleServiceError(CODES.STORAGE_ERROR, 'createPending returned no result');
    const ruleId = created.ruleId || (created.rule && ruleIdOf(created.rule));
    const versionId = created.versionId || (created.version && versionIdOf(created.version));
    await audit('rule.registered', { actorKind: origin === 'model_inferred' ? 'model' : 'user', actorId: createdBy, targetId: ruleId, versionId, requestId, detail: { origin, authority, scope } });
    return { ruleId, versionId, activationState: created.activationState || 'pending_review', authority, origin, scope, version: created.version ?? null };
  }

  async function createUserRule(args = {}) {
    const userId = requireUser(args, { confirm: false });
    const text = requireText(args.text, 'text');
    const origin = args.origin === 'user_dialogue' ? 'user_dialogue' : 'user_manual';
    const requestId = args.requestId ?? null;
    const created = await registerPending({ text, scope: args.scope, origin, createdBy: userId, createdVia: origin, userId, requestId });
    const versionId = created.versionId || (await loadRule(created.ruleId)).rule.currentVersionId;
    const submitted = await submitInitial({ ruleId: created.ruleId, versionId, userId, requestId: requestId ? requestId + ':submit' : null, confirm: true });
    return { ...submitted, ruleId: created.ruleId };
  }

  async function submitInitial(args = {}) {
    const userId = requireUser(args, { confirm: true });
    const ruleId = requireId(args.ruleId, 'ruleId');
    const requestId = args.requestId ?? null;
    const { rule } = await loadRule(ruleId);
    const state = activationStateOf(rule);
    if (!['pending_review', 'passed_staged'].includes(state)) throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'initial submission applies only to an original pending rule (state=' + state + '); clarify/conflict requires final text confirmation');
    if (Number(rule.currentVersionNo) !== 1) throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'initial submission applies only to the original version; confirm final text for later versions');
    const { version } = await loadVersion(rule, args.versionId || rule.currentVersionId);
    const versionId = versionIdOf(version);
    if (versionId !== rule.currentVersionId) throw new RuleServiceError(CODES.VERSION_CONFLICT, 'submitInitial must target the current version', { versionId, currentVersionId: rule.currentVersionId });
    const originalText = originalTextOf(version);
    const textHash = originalHashOf(version);
    const confirmations = await loadConfirmations(ruleId, versionId);
    const existing = confirmations.find((c) => (c.versionId || c.version_id) === versionId && c.confirmedTextHash === textHash && USER_CONFIRMATION_ACTIONS.has(c.action));
    if (!existing) {
      try {
        await store.submitInitial({ ruleId, versionId, textHash, userId, requestId, userGesture: 'rules_submit_initial', confirm: true });
      } catch (error) { throw toRuleServiceError(error); }
      await audit('rule.submitted', { actorKind: 'user', actorId: userId, targetId: ruleId, versionId, requestId, detail: { textHash } });
    }
    const ctx = await evaluateForRule(ruleId, versionId, userId);
    const effective = latestNonError(ctx.reviews);
    if (effective) {
      const status = reviewStatusOf(effective);
      if (status === 'pass') {
        // A pass is never auto-activated, including when a previously-staged
        // rule is submitted again. Explicit confirmActivation is a separate action.
        const blockers = ctx.gates.blockers || [];
        if (blockers.some((b) => b.code === CODES.REVIEW_STALE)) {
          const rr = await requestReview({ ruleId, versionId, userId, requestId, reason: 'submit_initial_stale' });
          return outcomeAfter(ruleId, { activated: false, reviewId: rr.reviewId });
        }
        return outcomeAfter(ruleId, { activated: false, reviewId: ctx.gates.reviewId, blockers });
      }
      return outcomeAfter(ruleId, { activated: false, reviewId: reviewIdOf(effective) });
    }
    const rr = await requestReview({ ruleId, versionId, userId, requestId, reason: 'submit_initial' });
    return outcomeAfter(ruleId, { activated: false, reviewId: rr.reviewId });
  }

  async function confirmFinal(args = {}) {
    const userId = requireUser(args, { confirm: true });
    const ruleId = requireId(args.ruleId, 'ruleId');
    const requestId = args.requestId ?? null;
    const baseVersionId = requireId(args.baseVersionId || args.versionId, 'baseVersionId');
    if (typeof args.confirmedText !== 'string' || args.confirmedText.trim() === '') throw invalid('confirmedText must be a non-empty string', { field: 'confirmedText' });
    if (args.confirmedText.length > 8000) throw invalid('confirmedText exceeds maximum rule length', { field: 'confirmedText' });
    const { rule } = await loadRule(ruleId);
    const state = activationStateOf(rule);
    if (!['pending_review', 'clarify', 'conflict', 'passed_staged'].includes(state)) throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'rule cannot accept a final confirmation in state ' + state);
    if (baseVersionId !== rule.currentVersionId) throw new RuleServiceError(CODES.VERSION_CONFLICT, 'baseVersionId is not the current version; reload before confirming', { baseVersionId, currentVersionId: rule.currentVersionId });
    let res;
    try {
      res = await store.confirmFinal({ ruleId, baseVersionId, confirmedText: args.confirmedText, userId, requestId, userGesture: 'rules_confirm_final', confirm: true });
    } catch (error) { throw toRuleServiceError(error); }
    const newVersionId = res.versionId || (res.version && versionIdOf(res.version));
    await audit('rule.final_text_confirmed', { actorKind: 'user', actorId: userId, targetId: ruleId, versionId: newVersionId || null, requestId, detail: { baseVersionId, confirmedTextHash: sha256Hex(args.confirmedText) } });
    const rr = await requestReview({ ruleId, versionId: newVersionId, userId, requestId, reason: 'confirm_final_fresh_review' });
    return outcomeAfter(ruleId, { versionId: newVersionId, activated: false, reviewId: rr.reviewId });
  }

  async function retryReview(args = {}) {
    const userId = requireUser(args, { confirm: false });
    const ruleId = requireId(args.ruleId, 'ruleId');
    const requestId = args.requestId ?? null;
    const { rule } = await loadRule(ruleId);
    const state = activationStateOf(rule);
    if (!['pending_review', 'clarify', 'conflict', 'passed_staged'].includes(state)) throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'rule cannot be retried in state ' + state);
    const { version } = await loadVersion(rule, args.versionId || rule.currentVersionId);
    const versionId = versionIdOf(version);
    if (versionId !== rule.currentVersionId) throw new RuleServiceError(CODES.VERSION_CONFLICT, 'retryReview must target the current version', { versionId, currentVersionId: rule.currentVersionId });
    const ctx = await evaluateForRule(ruleId, versionId, userId);
    const effective = latestNonError(ctx.reviews);
    const status = effective ? reviewStatusOf(effective) : null;
    if (status === 'pass') {
      // Retrying review never activates a staged pass. Only an explicit
      // user confirmActivation action may do so.
      const blockers = ctx.gates.blockers || [];
      const stale = blockers.some((b) => b.code === CODES.REVIEW_STALE);
      if (!stale) return outcomeAfter(ruleId, { activated: false, reviewId: ctx.gates.reviewId, blockers });
    } else if (status === 'clarify' || status === 'conflict') {
      const decisionBlockers = ctx.gates.decisionBlockers || [];
      if (ctx.gates.unresolvedCount > 0 || decisionBlockers.length > 0) throw new RuleServiceError(CODES.REVIEW_NOT_RETRYABLE, 'clarify/conflict findings cannot be retried away; resolve them, confirm revised text, or use the supported supersede decision', { status, unresolvedFindings: ctx.gates.unresolvedCount, decisionBlockers });
    }
    const rr = await requestReview({ ruleId, versionId, userId, requestId, reason: 'retry_review', allowAfterFindings: true });
    return outcomeAfter(ruleId, { activated: false, reviewId: rr.reviewId });
  }

  async function arbitrate(args = {}) {
    const userId = requireUser(args, { confirm: true });
    const ruleId = requireId(args.ruleId, 'ruleId');
    const versionId = requireId(args.versionId, 'versionId');
    const reviewId = requireId(args.reviewId, 'reviewId');
    const findingId = requireId(args.findingId, 'findingId');
    const choice = args.choice;
    if (!RULE_CHOICES.includes(choice)) throw new RuleServiceError(CODES.INVALID_CHOICE, 'choice must be one of ' + RULE_CHOICES.join(', '), { choice });
    const requestId = args.requestId ?? null;
    const { rule } = await loadRule(ruleId);
    const state = activationStateOf(rule);
    if (!['pending_review', 'clarify', 'conflict', 'passed_staged'].includes(state)) throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'rule cannot accept arbitration in state ' + state);
    if (rule.currentVersionId !== versionId) throw new RuleServiceError(CODES.VERSION_CONFLICT, 'arbitration must target the current version', { versionId, currentVersionId: rule.currentVersionId });
    const reviews = await loadReviews(ruleId, versionId);
    const review = reviews.find((r) => reviewIdOf(r) === reviewId);
    if (!review) throw notFound('review not found: ' + reviewId);
    const reviewStatus = reviewStatusOf(review);
    if (reviewStatus !== 'clarify' && reviewStatus !== 'conflict') throw invalid('only clarify/conflict findings can be arbitrated (status=' + reviewStatus + ')');
    const finding = review.findings.find((f) => findingIdOf(f) === findingId);
    if (!finding) throw notFound('finding not found in review: ' + findingId);
    const findingKind = findingKindOf(finding);
    // Reviews are read from storage in flattened DB shape: structured conflict
    // fields (withRuleId etc.) live under finding.details; some in-memory views
    // may instead carry them on the finding itself. Accept both, never invent one.
    const findingDetails = finding.details && typeof finding.details === 'object' && !Array.isArray(finding.details) ? finding.details : {};
    const findingWithRuleId = finding.withRuleId || finding.with_rule_id || findingDetails.withRuleId || findingDetails.with_rule_id || null;
    const activeEntries = await loadActiveEntries();
    const activeSet = new Set(activeEntries.map((entry) => entry.ruleId || entry.rule_id));
    if (choice === 'exception_to_old' || choice === 'narrow_new_scope') {
      // Neither scope editions nor edits to the old rule are materializable via the
      // v1 storage contract. Recording a decision that cannot take effect would be a
      // silent bypass, so refuse explicitly instead of pretending it was applied.
      throw new RuleServiceError(CODES.INVALID_CHOICE, 'choice ' + choice + ' requires a coordinated scope/old-rule rewrite that is not available in M4 v1; use supersede_old, edit_text, keep_old, or abandon_new', { choice, findingKind });
    }
    if (choice === 'supersede_old' && findingKind !== 'conflict') {
      throw new RuleServiceError(CODES.INVALID_CHOICE, 'supersede_old only applies to a conflict finding', { choice, findingKind });
    }
    let targetRuleId = null;
    if (choice === 'supersede_old') {
      targetRuleId = args.targetRuleId ?? null;
      if (!targetRuleId && findingKind === 'conflict') targetRuleId = findingWithRuleId;
      if (!targetRuleId) throw new RuleServiceError(CODES.TARGET_REQUIRED, 'supersede_old requires targetRuleId');
      if (targetRuleId === ruleId) throw invalid('a rule cannot supersede itself');
      if (!activeSet.has(targetRuleId)) throw new RuleServiceError(CODES.TARGET_NOT_ACTIVE, 'target rule is not active: ' + targetRuleId, { targetRuleId });
      const findingTarget = findingWithRuleId;
      if (findingTarget && findingTarget !== targetRuleId) throw invalid('targetRuleId must match the conflicting rule in this finding', { withRuleId: findingTarget, targetRuleId });
    }
    const note = typeof args.note === 'string' ? args.note.slice(0, 2000) : null;
    const decisions = await loadDecisions(ruleId);
    const existing = decisions.find((d) => (d.versionId === undefined || d.versionId === versionId) && d.reviewId === reviewId && d.findingId === findingId);
    let decisionId;
    if (existing) {
      if (existing.choice !== choice) throw new RuleServiceError(CODES.VERSION_CONFLICT, 'this finding already has a different user decision', { existingDecisionId: decisionIdOf(existing), existingChoice: existing.choice });
      decisionId = decisionIdOf(existing);
    } else {
      let result;
      try {
        // Keep_old / abandon_new still get a real decision row for audit and then
        // withdraw the rule. edit_text is deliberately unresolved on this version:
        // only a user-confirmed NEW version can move the rule forward.
        const resolved = choice !== 'edit_text';
        result = await store.recordDecision({ ruleId, versionId, reviewId, findingId, choice, targetRuleId, reason: note, decidedBy: userId, resolved, requestId });
      } catch (error) { throw toRuleServiceError(error); }
      decisionId = (result && (result.decisionId || (result.decision && decisionIdOf(result.decision)))) || null;
      await audit('rule.arbitrated', { actorKind: 'user', actorId: userId, targetId: ruleId, versionId, requestId, detail: { reviewId, findingId, choice, targetRuleId, decisionId, resolved: choice !== 'edit_text' } });
    }
    if (choice === 'keep_old' || choice === 'abandon_new') {
      const withdrawn = await withdraw({ ruleId, versionId: requiresCurrentWithdrawVersion(rule), userId, requestId, reason: choice === 'keep_old' ? 'user_keep_old' : 'user_abandon_new', confirm: true });
      return { ...withdrawn, decisionId, choice };
    }
    if (choice === 'edit_text') {
      return outcomeAfter(ruleId, { versionId, decisionId, activationState: state, activated: false, requiresFinalConfirmation: true, suggestedAction: 'confirm_final' });
    }
    // supersede_old: the user's decision is not an approval. Re-run an independent
    // review against the changed effective rule set; a pass is still required, and
    // the old rule is only superseded in the same atomic activation transaction.
    const ctx = await evaluateForRule(ruleId, versionId, userId);
    const editDecisions = ctx.decisions.filter((d) => d.versionId === versionId && d.reviewId === reviewId && d.choice === 'edit_text');
    if (editDecisions.length > 0) {
      return outcomeAfter(ruleId, { versionId, decisionId, activated: false, requiresFinalConfirmation: true, suggestedAction: 'confirm_final' });
    }
    if (ctx.gates.unresolvedCount > 0) {
      return outcomeAfter(ruleId, { versionId, decisionId, activated: false, requiresMoreDecisions: true });
    }
    const decisionBlockers = (ctx.gates.decisionBlockers || []).filter((b) => !['STATE_NOT_STAGED'].includes(b.details && b.details.reason));
    if (decisionBlockers.length > 0) {
      return outcomeAfter(ruleId, { versionId, decisionId, activated: false, blockers: decisionBlockers });
    }
    const rr = await requestReview({ ruleId, versionId, userId, requestId, reason: 'after_supersede_decision', allowAfterFindings: true });
    // Even a pass after arbitration is only staged; the user must still
    // perform the separate explicit activation confirmation.
    const activated = false;
    const out = await outcomeAfter(ruleId, { versionId, decisionId, activated, reviewId: rr.reviewId });
    if (Array.isArray(rr.blockers) && rr.blockers.length > 0) return { ...out, blockers: rr.blockers };
    return out;
  }

  function requiresCurrentWithdrawVersion(rule) { return rule.activeVersionId || rule.currentVersionId; }

  async function withdraw(args = {}) {
    const userId = requireUser(args, { confirm: true });
    const ruleId = requireId(args.ruleId, 'ruleId');
    const requestId = args.requestId ?? null;
    const { rule } = await loadRule(ruleId);
    const state = activationStateOf(rule);
    if (state === 'withdrawn') {
      return outcomeAfter(ruleId, { activated: false, withdrawn: true, alreadyWithdrawn: true });
    }
    if (state === 'superseded') throw new RuleServiceError(CODES.RULE_NOT_PENDING, 'superseded rule cannot be withdrawn again');
    const versionId = args.versionId || rule.activeVersionId || rule.currentVersionId;
    const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 500) : 'user_withdraw';
    let res;
    try {
      res = await store.withdraw({ ruleId, versionId, confirmedByUser: true, userId, reason, requestId, userGesture: 'rules_withdraw_confirm', confirm: true });
    } catch (error) {
      const mapped = toRuleServiceError(error);
      if (mapped.code === 'M4_INVALID_TRANSITION' && args.fromArbitration) res = null;
      else throw mapped;
    }
    await audit('rule.withdrawn', { actorKind: 'user', actorId: userId, targetId: ruleId, versionId, requestId, detail: { reason, releasedPin: res && res.releasedPin ? true : false } });
    return outcomeAfter(ruleId, { activated: false, withdrawn: true, releasedPin: res ? res.releasedPin ?? null : null });
  }

  async function getReviewState(args = {}) {
    const view = await getRuleView({ ruleId: requireId(args.ruleId, 'ruleId') });
    return {
      ruleId: view.ruleId, versionId: view.versionId, textHash: view.textHash, activationState: view.activationState,
      presence: view.presence, scope: view.scope, text: view.text, originalText: view.originalText, confirmedText: view.confirmedText,
      review: view.latestReview, effectiveReview: view.effectiveReview, conflicts: view.conflicts, ambiguities: view.ambiguities,
      activationBlockers: view.activationBlockers, unresolvedFindings: view.unresolvedFindings, nextAction: view.nextAction,
      canSubmitInitial: view.canSubmitInitial, canRetryReview: view.canRetryReview, canWithdraw: view.canWithdraw,
    };
  }

  async function applyReviewResult(args = {}) {
    if (!plain(args)) throw invalid('request must be an object');
    const ruleId = requireId(args.ruleId, 'ruleId');
    const versionId = requireId(args.versionId, 'versionId');
    const applied = await applyReviewResultInternal({ ruleId, versionId, result: args.result, reviewId: args.reviewId || randomId('rv'), requestId: args.requestId ?? null, userId: args.userId ?? null });
    return { ok: true, ruleId, versionId, reviewId: applied.reviewId, verdict: applied.verdict, activated: false };
  }

  function whenIdle() { return Promise.all(Array.from(inFlight.values())).then(() => undefined); }
  function getInFlightCount() { return inFlight.size; }

  return {
    version: RULE_SERVICE_VERSION,
    registerPending,
    createUserRule,
    addUserRule: createUserRule,
    submitInitial,
    confirmFinal,
    confirmFinalText: confirmFinal,
    retryReview,
    requestReview: async (args = {}) => {
      const rr = await requestReview(args);
      // A review request only stages a pass; it never activates.
      return outcomeAfter(requireId(args.ruleId, 'ruleId'), { activated: false, reviewId: rr.reviewId, blockers: rr.blockers || [] });
    },
    applyReviewResult,
    // Explicit, separate user activation step. The old activateIfEligible /
    // _internal.tryActivate entry points are removed: they were the only other
    // callers of store.activate and accepted less binding evidence.
    confirmActivation,
    arbitrate,
    withdraw,
    getRuleView,
    getReviewState,
    getReviewView: getReviewState,
    setReviewer,
    whenIdle,
    getInFlightCount,
    _internal: { evaluateForRule, runReview },
  };
}

export default createRuleService;
export { createRuleService as defaultExport };
