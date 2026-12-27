// M7.2c1 pure-rule experience outcome observer (no LLM, no self-rating).
// Only actual tool results / observed events produce used, outcome_observed and session_ended.
import { createHash } from 'node:crypto';

export const EXPERIENCE_OBSERVER_POLICY_VERSION = 'experience-outcome-observer-v1';
export const EXPERIENCE_OBSERVER_ACTOR = 'experience-outcome-observer';
export const EXPERIENCE_OBSERVER_SOURCE_KIND = 'auto-production.experience-observer';
export const EXPERIENCE_OBSERVER_EVENTS = Object.freeze(['used', 'outcome_observed', 'session_ended']);
export const EXPERIENCE_OBSERVER_DECISIONS = Object.freeze(['used', 'outcome_observed', 'session_ended', 'observed', 'duplicate', 'unknown', 'noop', 'disabled']);
const TOOL_USE_NAMES = new Set(['engram_read', 'engram_open', 'engram_experience', 'engram_remember', 'engram.search', 'engram.show']);
const MODEL_ROLES = new Set(['assistant', 'model']);
const MODEL_KINDS = new Set(['assistant.message', 'model.message', 'model.tool.call', 'model.self-report', 'model.claim']);
const REAL_EVIDENCE = new Set(['tool-result', 'tool.result', 'execution-result', 'task-result', 'observed-event', 'session-ended', 'correction', 'user-correction']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function hash(value) { return createHash('sha256').update(String(value)).digest('hex'); }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function clockIso(now) { try { return new Date(now()).toISOString(); } catch { return new Date().toISOString(); } }
function isModelClaim(event) {
  return MODEL_ROLES.has(event.actorRole) || MODEL_ROLES.has(event.actor) || MODEL_KINDS.has(event.kind)
    || event.modelClaimed === true || event.selfReported === true || event.sourceKind === 'model'
    || event.evidenceKind === 'model-report' || event.evidenceKind === 'model-summary';
}
function successToolResult(event) {
  if (!isPlainObject(event)) return false;
  const kind = event.kind ?? event.type;
  if (!(kind === 'tool.result' || kind === 'model.tool.result' || event.toolResult === true)) return false;
  if (event.isError === true || event.ok === false || event.status === 'error' || event.status === 'failed') return false;
  const toolName = event.toolName ?? event.tool ?? null;
  if (typeof toolName === 'string' && !TOOL_USE_NAMES.has(toolName) && !/^(engram|experience)[._-]/u.test(toolName)) return false;
  return event.actualUse === true || event.used === true || typeof toolName === 'string';
}
function realOutcomeEvidence(event) {
  if (!isPlainObject(event)) return false;
  if (event.outcome !== 'helped' && event.outcome !== 'hurt') return false;
  const evidenceKind = event.evidenceKind ?? event.resultKind ?? null;
  if (!REAL_EVIDENCE.has(evidenceKind)) return false;
  if (!text(event.sourceRef) && !text(event.sourceRefHash)) return false;
  if (event.modelClaimed === true || event.selfReported === true || isModelClaim(event)) return false;
  return event.observed === true || evidenceKind === 'tool-result' || evidenceKind === 'tool.result' || evidenceKind === 'execution-result' || evidenceKind === 'task-result' || evidenceKind === 'observed-event' || evidenceKind === 'correction' || evidenceKind === 'user-correction';
}
function resolve(value) {
  if (typeof value === 'function') { try { return value(); } catch { return undefined; } }
  return value;
}

export class ExperienceOutcomeObserver {
  #pack; #telemetry; #switches; #now;
  constructor({ pack = undefined, experiencePack = undefined, telemetry = undefined, switches = undefined, now = Date.now } = {}) {
    const resolvedNow = typeof now === 'function' ? now : Date.now;
    this.#pack = pack ?? experiencePack ?? null; this.#telemetry = telemetry ?? null; this.#switches = switches ?? null; this.#now = resolvedNow;
  }
  #enabled() {
    const switches = resolve(this.#switches);
    if (!switches || typeof switches.isEnabled !== 'function') return false;
    try { return switches.isEnabled('experience.telemetry') === true; } catch { return false; }
  }
  #packValue() { return resolve(this.#pack); }
  #telemetryValue() { return resolve(this.#telemetry); }
  #disabled() { return deepFreeze({ status: 'disabled', recorded: false, events: Object.freeze([]), reason: 'experience.telemetry', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION }); }
  #stageFor(lessonId, eventStage) {
    const pack = this.#packValue();
    if (!pack || typeof pack.get !== 'function') return (eventStage === 'active' || eventStage === 'trial') ? eventStage : null;
    try {
      const node = pack.get(lessonId);
      if (node.state === 'active') return 'active';
      if (node.state === 'candidate') {
        const switches = resolve(this.#switches);
        if (switches && switches.isEnabled('experience.trial') === true) return 'trial';
      }
    } catch { return null; }
    return null;
  }
  #event({ lessonId, sessionId, epoch, stage, event, sourceKind = EXPERIENCE_OBSERVER_SOURCE_KIND, sourceRef, evidenceHash, meta = {} }) {
    if (!text(lessonId) || !text(sessionId) || !text(String(epoch ?? '')) || stage === null) return null;
    const telemetry = this.#telemetryValue();
    if (!telemetry || typeof telemetry.append !== 'function') return null;
    const sourceRefHash = hash(sourceRef ?? (sessionId + ':' + String(epoch) + ':' + event + ':' + lessonId));
    const baseMeta = { ...meta };
    return telemetry.append({
      schemaVersion: 1, lessonId, sessionId, epoch: String(epoch), stage, event,
      occurredAt: clockIso(this.#now), sourceKind, sourceRefHash,
      evidenceHash: typeof evidenceHash === 'string' && /^[0-9a-f]{64}$/u.test(evidenceHash) ? evidenceHash : hash(String(sourceRef ?? '') + ':' + lessonId + ':' + event),
      meta: baseMeta,
    });
  }
  observe(event) {
    if (!isPlainObject(event)) throw new TypeError('experience observer event must be a plain object');
    if (!this.#enabled()) return this.#disabled();
    const kind = event.kind ?? event.type ?? null;
    if (kind === 'session.ended' || kind === 'session/end' || kind === 'session_ended' || event.sessionEnded === true) {
      return this.sessionEnded(event);
    }
    if (kind === 'outcome' || kind === 'outcome.observed' || event.outcome !== undefined) {
      return this.observeOutcome(event);
    }
    if (isModelClaim(event)) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'model-self-report-not-evidence', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    if (successToolResult(event)) return this.observeToolResult(event);
    return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'no-actual-observation', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
  }
  observeToolResult(event) {
    if (!isPlainObject(event)) throw new TypeError('experience observer tool result must be a plain object');
    if (!this.#enabled()) return this.#disabled();
    if (isModelClaim(event)) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'model-self-report-not-evidence', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    if (!successToolResult(event)) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'no-actual-tool-result', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    const lessonId = event.lessonId ?? event.nodeId ?? (isPlainObject(event.result) ? (event.result.lessonId ?? event.result.nodeId) : undefined);
    const sessionId = event.sessionId; const epoch = event.epoch ?? event.contextEpoch;
    const lessonIds = Array.isArray(event.lessonIds) ? event.lessonIds : (isPlainObject(event.result) && Array.isArray(event.result.lessonIds) ? event.result.lessonIds : [lessonId]);
    const uniqueLessonIds = [];
    for (const value of lessonIds) if (text(value) && !uniqueLessonIds.includes(value)) uniqueLessonIds.push(value);
    const events = [];
    let recorded = false;
    let sawDuplicate = false;
    for (const currentLessonId of uniqueLessonIds) {
      const stage = this.#stageFor(currentLessonId, event.stage);
      if (!text(sessionId) || stage === null) continue;
      const sourceRef = event.sourceRef ?? (String(event.eventId ?? '') + ':' + String(event.toolName ?? event.tool ?? 'tool') + ':' + currentLessonId);
      const appended = this.#event({ lessonId: currentLessonId, sessionId, epoch, stage, event: 'used', sourceKind: 'auto-production.tool-result', sourceRef, meta: { enum: 'tool-result', tier: 2 } });
      if (appended) { events.push(appended.event); if (appended.appended) recorded = true; if (appended.duplicate) sawDuplicate = true; }
    }
    if (events.length === 0) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'missing-real-reference', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    return deepFreeze({ status: sawDuplicate && !recorded ? 'duplicate' : 'observed', recorded, events: Object.freeze(events), policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
  }
  observeOutcome(event) {
    if (!isPlainObject(event)) throw new TypeError('experience observer outcome must be a plain object');
    if (!this.#enabled()) return this.#disabled();
    if (isModelClaim(event)) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'model-self-report-not-evidence', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    if (event.outcome !== 'helped' && event.outcome !== 'hurt' && event.outcome !== 'neutral') return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'unknown-outcome-not-guessed', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    if (event.outcome === 'neutral') return deepFreeze({ status: 'noop', recorded: false, events: Object.freeze([]), reason: 'neutral-or-unknown-not-negative', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    if (!realOutcomeEvidence(event)) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'outcome-needs-real-evidence', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    const lessonId = event.lessonId ?? event.nodeId;
    const sessionId = event.sessionId; const epoch = event.epoch ?? event.contextEpoch;
    const stage = this.#stageFor(lessonId, event.stage);
    if (!text(lessonId) || !text(sessionId) || stage === null) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'missing-real-reference', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    const sourceRef = event.sourceRef ?? event.sourceRefHash;
    const feedbackId = 'experience-outcome:' + hash(EXPERIENCE_OBSERVER_ACTOR + ':' + lessonId + ':' + sessionId + ':' + String(epoch) + ':' + event.outcome + ':' + sourceRef).slice(0, 40);
    const pack = this.#packValue();
    if (pack && typeof pack.recordOutcome === 'function') {
      try { pack.recordOutcome({ nodeId: lessonId, outcome: event.outcome, actor: EXPERIENCE_OBSERVER_ACTOR, note: 'observed:' + event.evidenceKind, id: feedbackId }); }
      catch (error) { if (!error || error.code !== 'GOVERNANCE_DUPLICATE') throw error; }
    }
    const appended = this.#event({ lessonId, sessionId, epoch, stage, event: 'outcome_observed', sourceKind: 'auto-production.outcome-observer', sourceRef, meta: { enum: event.outcome } });
    return deepFreeze({ status: 'observed', recorded: true, feedbackId, events: Object.freeze(appended ? [appended.event] : []), telemetry: appended, policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
  }
  sessionEnded(input) {
    if (!isPlainObject(input)) throw new TypeError('experience observer session end must be a plain object');
    if (!this.#enabled()) return this.#disabled();
    const sessionId = input.sessionId;
    if (!text(sessionId)) return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'missing-session', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    const telemetry = this.#telemetryValue();
    if (!telemetry || typeof telemetry.listEvents !== 'function') return deepFreeze({ status: 'unknown', recorded: false, events: Object.freeze([]), reason: 'telemetry-unavailable', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
    const listed = telemetry.listEvents({ sessionId });
    if (!listed || listed.disabled === true) return this.#disabled();
    const touched = new Map();
    for (const item of listed.events ?? []) {
      if (!item || item.lessonId === undefined) continue;
      if (item.stage !== 'active' && item.stage !== 'trial') continue;
      const key = item.lessonId + '\u0000' + item.stage + '\u0000' + String(item.epoch);
      if (!touched.has(key)) touched.set(key, { lessonId: item.lessonId, stage: item.stage, epoch: item.epoch, keys: [] });
      if (item.event !== 'session_ended') touched.get(key).keys.push(String(item.event));
    }
    const events = [];
    let recorded = false;
    const explicitEpoch = input.epoch ?? input.contextEpoch;
    for (const item of touched.values()) {
      const epoch = explicitEpoch ?? item.epoch;
      const evidenceHash = hash(item.keys.join(',') + ':' + sessionId);
      const appended = this.#event({ lessonId: item.lessonId, sessionId, epoch, stage: item.stage, event: 'session_ended', sourceKind: 'auto-production.session-ended', sourceRef: sessionId + ':' + String(epoch) + ':ended', evidenceHash, meta: { enum: 'session-ended' } });
      if (appended) { events.push(appended.event); if (appended.appended) recorded = true; }
    }
    return deepFreeze({ status: events.length > 0 ? 'observed' : 'noop', recorded, events: Object.freeze(events), reason: events.length > 0 ? null : 'no-touched-lessons', policyVersion: EXPERIENCE_OBSERVER_POLICY_VERSION });
  }
  handle(event) { return this.observe(event); }
}

export function createExperienceOutcomeObserver(options) { return new ExperienceOutcomeObserver(options); }
