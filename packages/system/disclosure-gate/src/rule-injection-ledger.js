// M7.2a3 in-memory per-session rule injection ledger (no DB, no rule bodies/tokens/secrets).
import { scanRuleWitnesses } from './rule-recall-runtime.js';
import { isRuleRecallWitnessFor } from 'engram-contracts';

export const RULE_INJECTION_LEDGER_DEFAULTS = Object.freeze({
  maxSessions: 128, maxEntriesPerSession: 512, maxPendingPerSession: 64,
  maxTurnsPerSession: 64, maxEvaluatedPerSession: 1024, maxAudit: 256,
});
function positive(value, fallback, field) {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError('RuleInjectionLedger ' + field + ' must be a positive safe integer');
  return value;
}
const ENTRY_FIELDS = [
  'ruleId', 'revision', 'contentDigest', 'materialKind', 'action', 'firstPosition', 'lastPosition', 'position',
  'injectedEpoch', 'visibilityRetryEpoch', 'epoch', 'turnId', 'messageId', 'lastCheckedAt', 'lastDecision',
  'lastCheckKey', 'degraded', 'committed', 'injectedMessageId', 'injectedSeq', 'committedAt',
];
function freezeClone(value) { return Object.freeze({ ...value }); }
function pickEntry(entry) {
  const out = {};
  for (const key of ENTRY_FIELDS) if (Object.prototype.hasOwnProperty.call(entry, key) && entry[key] !== undefined) out[key] = entry[key];
  return out;
}
function cleanEntry(entry) {
  const out = pickEntry(entry);
  delete out.messageId;
  delete out.epoch;
  delete out.turnId;
  delete out.tokens;
  delete out.checkKey;
  delete out.degraded;
  return out;
}

export class RuleInjectionLedger {
  constructor(options = {}) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('RuleInjectionLedger options must be an object');
    this.options = Object.freeze({
      maxSessions: positive(options.maxSessions, RULE_INJECTION_LEDGER_DEFAULTS.maxSessions, 'maxSessions'),
      maxEntriesPerSession: positive(options.maxEntriesPerSession, RULE_INJECTION_LEDGER_DEFAULTS.maxEntriesPerSession, 'maxEntriesPerSession'),
      maxPendingPerSession: positive(options.maxPendingPerSession, RULE_INJECTION_LEDGER_DEFAULTS.maxPendingPerSession, 'maxPendingPerSession'),
      maxTurnsPerSession: positive(options.maxTurnsPerSession, RULE_INJECTION_LEDGER_DEFAULTS.maxTurnsPerSession, 'maxTurnsPerSession'),
      maxEvaluatedPerSession: positive(options.maxEvaluatedPerSession, RULE_INJECTION_LEDGER_DEFAULTS.maxEvaluatedPerSession, 'maxEvaluatedPerSession'),
      maxAudit: positive(options.maxAudit, RULE_INJECTION_LEDGER_DEFAULTS.maxAudit, 'maxAudit'),
    });
    this.sessions = new Map();
  }

  #peek(sessionId) { return typeof sessionId === 'string' ? (this.sessions.get(sessionId) ?? null) : null; }
  #touch(sessionId) {
    if (typeof sessionId !== 'string' || sessionId.length === 0) throw new TypeError('RuleInjectionLedger sessionId must be a non-empty string');
    let state = this.sessions.get(sessionId);
    if (state) {
      this.sessions.delete(sessionId);
      this.sessions.set(sessionId, state);
      return state;
    }
    state = { pending: [], committed: [], turns: new Map(), evaluated: new Map(), epoch: null, epochTokens: 0, audit: [], nextAuditSeq: 1, nextMessageId: 1, evidenceVersion: 0 };
    this.sessions.set(sessionId, state);
    while (this.sessions.size > this.options.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
    return state;
  }

  evidenceVersion(sessionId) { const state = this.#peek(sessionId); return state ? state.evidenceVersion : 0; }
  #bumpEvidence(state) { state.evidenceVersion += 1; }
  nextMessageId(sessionId) {
    const state = this.#touch(sessionId);
    const id = 'rule-recall-message-' + String(state.nextMessageId);
    state.nextMessageId += 1;
    return id;
  }

  auditEvent(sessionId, event = {}) {
    const state = this.#touch(sessionId);
    const record = Object.freeze({ ...event, seq: state.nextAuditSeq });
    state.nextAuditSeq += 1;
    state.audit.push(record);
    if (state.audit.length > this.options.maxAudit) state.audit.splice(0, state.audit.length - this.options.maxAudit);
    return record;
  }

  getCommitted(sessionId) { const state = this.#peek(sessionId); return state ? state.committed.map(freezeClone) : []; }
  getPending(sessionId) { const state = this.#peek(sessionId); return state ? state.pending.map(freezeClone) : []; }
  isCommitted(sessionId, ruleId, revision, contentDigest, epoch = undefined) {
    const state = this.#peek(sessionId);
    if (!state) return false;
    return state.committed.some((entry) => entry.ruleId === ruleId && entry.revision === revision
      && entry.contentDigest === contentDigest && (epoch === undefined || entry.injectedEpoch === epoch));
  }
  findCommitted(sessionId, ruleId) {
    const state = this.#peek(sessionId);
    if (!state) return null;
    const found = state.committed.find((entry) => entry.ruleId === ruleId);
    return found ? freezeClone(found) : null;
  }
  hasPending(sessionId, ruleId, revision = undefined) {
    const state = this.#peek(sessionId);
    return state ? state.pending.some((entry) => entry.ruleId === ruleId && (revision === undefined || entry.revision === revision)) : false;
  }
  addPending(sessionId, entry) {
    if (!entry || typeof entry !== 'object' || typeof entry.ruleId !== 'string' || entry.ruleId.length === 0) throw new TypeError('pending rule entry needs ruleId');
    const state = this.#touch(sessionId);
    state.pending = state.pending.filter((item) => item.ruleId !== entry.ruleId);
    // Keep the previously committed target while a reinjection is pending. The next visible
    // reconciliation replaces it only after the pending witness is actually present.
    const pending = pickEntry(entry);
    if (typeof pending.ruleId !== 'string' || pending.ruleId.length === 0) throw new TypeError('pending rule entry needs ruleId');
    state.pending.push(pending);
    this.#bumpEvidence(state);
    while (state.pending.length > this.options.maxPendingPerSession) state.pending.shift();
    return freezeClone(pending);
  }
  commit(sessionId, ruleId, info = {}) {
    const state = this.#peek(sessionId);
    if (!state) return null;
    const index = state.pending.findIndex((entry) => entry.ruleId === ruleId);
    if (index < 0) return null;
    const pending = state.pending.splice(index, 1)[0];
    const committed = cleanEntry({
      ...pending, ...info, committed: true,
      injectedMessageId: info.messageId ?? pending.messageId ?? null,
      injectedSeq: info.seq ?? null,
      injectedEpoch: info.contextEpoch ?? info.epoch ?? pending.epoch ?? pending.injectedEpoch ?? null,
      committedAt: info.at ?? Date.now(), lastCheckedAt: info.at ?? Date.now(),
    });
    // A visible witness commit starts a fresh check generation: old unknown/checked keys must
    // never mask a later missing-witness decision for the same visible surface.
    delete committed.lastCheckKey;
    state.committed = state.committed.filter((entry) => entry.ruleId !== ruleId);
    state.committed.push(committed);
    this.#bumpEvidence(state);
    while (state.committed.length > this.options.maxEntriesPerSession) state.committed.shift();
    return freezeClone(committed);
  }
  reconcileVisible(sessionId, visibleMessages, { turnId = null, contextEpoch = null, at = Date.now() } = {}) {
    const state = this.#peek(sessionId);
    const out = { committed: [], droppedPending: [] };
    if (!state) return out;
    const witnesses = scanRuleWitnesses(visibleMessages);
    for (const pending of [...state.pending]) {
      const witness = witnesses.find((item) => isRuleRecallWitnessFor(item, pending));
      if (witness) {
        const committed = this.commit(sessionId, pending.ruleId, {
          messageId: witness.messageId, seq: witness.seq, contextEpoch, at,
        });
        if (committed) out.committed.push(committed);
      } else if (pending.turnId === undefined || turnId === null || pending.turnId !== turnId) {
        state.pending = state.pending.filter((entry) => entry.ruleId !== pending.ruleId);
        this.#bumpEvidence(state);
        out.droppedPending.push(freezeClone(pending));
      }
    }
    return out;
  }
  markVisibilityRetry(sessionId, ruleId, contextEpoch, { at = Date.now() } = {}) {
    const state = this.#peek(sessionId);
    if (!state) return null;
    const entry = state.committed.find((item) => item.ruleId === ruleId);
    if (!entry) return null;
    entry.visibilityRetryEpoch = contextEpoch;
    delete entry.lastCheckKey;
    entry.lastCheckedAt = at;
    this.#bumpEvidence(state);
    entry.lastDecision = 'visibility-unavailable';
    return freezeClone(entry);
  }
  expirePending(sessionId, turnId) {
    const state = this.#peek(sessionId);
    if (!state) return [];
    const dropped = state.pending.filter((entry) => entry.turnId === undefined || turnId === null || entry.turnId !== turnId);
    if (dropped.length > 0) { state.pending = state.pending.filter((entry) => !dropped.includes(entry)); this.#bumpEvidence(state); }
    return dropped.map(freezeClone);
  }
  markChecked(sessionId, ruleId, { at = Date.now(), decision = undefined, checkKey = undefined } = {}) {
    const state = this.#peek(sessionId);
    if (!state) return null;
    const entry = state.committed.find((item) => item.ruleId === ruleId);
    if (!entry) return null;
    entry.lastCheckedAt = at;
    if (decision !== undefined) entry.lastDecision = decision;
    if (checkKey === undefined) delete entry.lastCheckKey;
    else entry.lastCheckKey = checkKey;
    // Check marks are observations only; they do not change candidate availability and must not
    // defeat caching for an unchanged visible surface. Real evidence changes bump elsewhere.
    return freezeClone(entry);
  }
  markPendingDecision(sessionId, ruleId, { at = Date.now(), decision = undefined, checkKey = undefined } = {}) {
    const state = this.#peek(sessionId);
    if (!state) return null;
    const entry = state.pending.find((item) => item.ruleId === ruleId);
    if (!entry) return null;
    if (decision !== undefined) entry.lastDecision = decision;
    if (checkKey !== undefined) entry.lastCheckKey = checkKey;
    return freezeClone(entry);
  }
  markEvaluated(sessionId, key, turnId) {
    const state = this.#touch(sessionId);
    const mapKey = String(turnId) + '\u0000' + key;
    state.evaluated.delete(mapKey);
    state.evaluated.set(mapKey, true);
    while (state.evaluated.size > this.options.maxEvaluatedPerSession) state.evaluated.delete(state.evaluated.keys().next().value);
  }
  wasEvaluated(sessionId, key, turnId) {
    const state = this.#peek(sessionId);
    return state ? state.evaluated.has(String(turnId) + '\u0000' + key) : false;
  }
  drop(sessionId, ruleId) {
    const state = this.#peek(sessionId);
    if (!state) return [];
    const removed = [...state.committed, ...state.pending].filter((entry) => entry.ruleId === ruleId).map(freezeClone);
    state.committed = state.committed.filter((entry) => entry.ruleId !== ruleId);
    state.pending = state.pending.filter((entry) => entry.ruleId !== ruleId);
    if (removed.length > 0) this.#bumpEvidence(state);
    return removed;
  }
  budgetCounts(sessionId, { turnId = 'session-turn', contextEpoch = '0' } = {}) {
    const state = this.#peek(sessionId);
    if (!state) return Object.freeze({ turnTokens: 0, epochTokens: 0 });
    return Object.freeze({
      turnTokens: state.turns.get(String(turnId))?.tokens ?? 0,
      epochTokens: state.epoch === contextEpoch ? state.epochTokens : 0,
    });
  }
  charge(sessionId, turnId, contextEpoch, tokens) {
    if (!Number.isSafeInteger(tokens) || tokens < 0) throw new TypeError('RuleInjectionLedger tokens must be a non-negative safe integer');
    const state = this.#touch(sessionId);
    if (state.epoch !== contextEpoch) { state.epoch = contextEpoch; state.epochTokens = 0; }
    state.epochTokens += tokens;
    const key = String(turnId);
    const prior = state.turns.get(key)?.tokens ?? 0;
    state.turns.delete(key);
    state.turns.set(key, { tokens: prior + tokens });
    while (state.turns.size > this.options.maxTurnsPerSession) state.turns.delete(state.turns.keys().next().value);
    return Object.freeze({ turnTokens: prior + tokens, epochTokens: state.epochTokens });
  }
  snapshot(sessionId, { limit = undefined } = {}) {
    const state = this.#peek(sessionId);
    if (!state) return Object.freeze({ committed: Object.freeze([]), pending: Object.freeze([]), audit: Object.freeze([]) });
    let audit = state.audit;
    if (limit !== undefined) {
      if (!Number.isSafeInteger(limit) || limit < 0) throw new TypeError('RuleInjectionLedger snapshot limit must be a non-negative safe integer');
      audit = limit === 0 ? [] : audit.slice(-limit);
    }
    return Object.freeze({
      committed: Object.freeze(state.committed.map(freezeClone)),
      pending: Object.freeze(state.pending.map(freezeClone)),
      audit: Object.freeze(audit.slice()),
    });
  }
  clear(sessionId = undefined) {
    if (sessionId === undefined) { this.sessions.clear(); return true; }
    return this.sessions.delete(sessionId);
  }
  reset() { this.sessions.clear(); }
}
