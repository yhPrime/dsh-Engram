// plan: K4b default Experience Pack.
import { assessDistillCandidate, EXPERIENCE_DISTILL_POLICY_VERSION } from './experience-distill.js';
import { experienceGrowthDecision, EXPERIENCE_GROWTH_ACTOR, EXPERIENCE_GROWTH_POLICY_VERSION } from './experience-growth.js';

export class ExperiencePackError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'ExperiencePackError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

const ISO_INSTANT_PATTERN = '^(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d{1,9}))?(Z|[+-]\\d{2}:\\d{2})$';
const ISO_INSTANT_RE = new RegExp(ISO_INSTANT_PATTERN, 'u');

export const EXPERIENCE_TYPE_ID = 'experience.lesson';
export const EXPERIENCE_SCHEMA_VERSION = 1;
export const EXPERIENCE_TYPE_DEFINITION = deepFreeze({
  typeId: EXPERIENCE_TYPE_ID,
  schemaVersion: EXPERIENCE_SCHEMA_VERSION,
  owner: 'experience-pack',
  schema: {
    type: 'object',
    required: ['text'],
    additionalProperties: false,
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 4000 },
      title: { type: 'string', minLength: 1, maxLength: 120 },
      theme: { type: 'string', minLength: 1, maxLength: 120 },
      conditions: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 16 },
      tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 16 },
      scope: { type: 'string', minLength: 1, maxLength: 160 },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      environment: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      validFrom: { type: 'string', pattern: ISO_INSTANT_PATTERN },
      validUntil: { type: 'string', pattern: ISO_INSTANT_PATTERN },
    },
  },
  states: ['candidate', 'verified', 'active', 'weakened', 'stale', 'superseded', 'retired'],
  initialState: 'candidate',
  transitions: {
    candidate: ['verified', 'retired'],
    verified: ['active', 'retired'],
    active: ['weakened', 'stale', 'superseded', 'retired'],
    weakened: ['active', 'stale', 'superseded', 'retired'],
    stale: ['active', 'retired'],
    superseded: ['retired'],
  },
});

export const EXPERIENCE_SWITCHES = deepFreeze([
  { id: 'experience.pack', title: 'Experience pack', owner: 'experience-pack', default: true, effect: { frontend: 'controls.experience.pack', backend: 'experience-pack.enabled' } },
  { id: 'experience.capture', title: 'Experience capture', owner: 'experience-pack', default: true, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.capture', backend: 'experience-pack.capture' } },
  { id: 'experience.evidence', title: 'Experience evidence links', owner: 'experience-pack', default: true, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.evidence', backend: 'experience-pack.evidence' } },
  { id: 'experience.verify', title: 'Experience verification', owner: 'experience-pack', default: true, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.verify', backend: 'experience-pack.verify' } },
  { id: 'experience.lifecycle', title: 'Experience activation and lifecycle', owner: 'experience-pack', default: true, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.lifecycle', backend: 'experience-pack.lifecycle' } },
  { id: 'experience.feedback', title: 'Experience outcome feedback', owner: 'experience-pack', default: true, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.feedback', backend: 'experience-pack.feedback' } },
  { id: 'experience.distill', title: 'Experience distill evidence producer', owner: 'experience-pack', default: false, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.distill', backend: 'experience-pack.distill' } },
  { id: 'experience.telemetry', title: 'Experience usage telemetry', owner: 'experience-pack', default: false, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.telemetry', backend: 'experience-pack.telemetry' } },
  { id: 'experience.trial', title: 'Experience candidate trial recall', owner: 'experience-pack', default: false, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.trial', backend: 'experience-pack.trial' } },
  { id: 'experience.growth', title: 'Experience automatic growth governor', owner: 'experience-pack', default: false, dependsOn: ['experience.pack'], effect: { frontend: 'controls.experience.growth', backend: 'experience-pack.growth' } },
]);

const DATA_FIELDS = new Set(['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence', 'environment', 'validFrom', 'validUntil']);
const MOVE_FIELDS = new Set(['nodeId', 'expectedRevision', 'actor', 'reason']);
const EQUIVALENT_OUTCOMES = new Set(['helped', 'hurt']);
const EXPERIENCE_CANDIDATE_KINDS = new Set(['experience', 'experience.lesson', 'experience.lesson@1']);
const TERMINAL_STATES = new Set(['superseded', 'retired', 'rejected', 'expired']);
const OUTCOMES = new Set(['helped', 'hurt', 'neutral']);
const GROWTH_DECISIONS = new Set(['verify', 'activate', 'weaken', 'hold']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function codePointLength(value) {
  return [...value].length;
}

function parseInstant(value) {
  if (typeof value !== 'string') return null;
  const match = ISO_INSTANT_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day < 1 || day > days) return null;
  let offsetMinutes = 0;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[8].slice(1, 3));
    const offsetMinute = Number(match[8].slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMinutes = (offsetHour * 60 + offsetMinute) * (match[8][0] === '+' ? 1 : -1);
  }
  const millis = Number(((match[7] ?? '') + '000').slice(0, 3));
  const local = new Date(0);
  local.setUTCFullYear(year, month - 1, day);
  local.setUTCHours(hour, minute, second, millis);
  const epoch = local.getTime() - offsetMinutes * 60000;
  if (!Number.isFinite(epoch)) return null;
  const check = new Date(epoch + offsetMinutes * 60000);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day
    || check.getUTCHours() !== hour || check.getUTCMinutes() !== minute || check.getUTCSeconds() !== second
    || check.getUTCMilliseconds() !== millis) return null;
  return epoch;
}

function validityIssue(data) {
  let from = null;
  let until = null;
  if (hasOwn(data, 'validFrom')) {
    from = parseInstant(data.validFrom);
    if (from === null) return 'validFrom must be an ISO-8601 date-time';
  }
  if (hasOwn(data, 'validUntil')) {
    until = parseInstant(data.validUntil);
    if (until === null) return 'validUntil must be an ISO-8601 date-time';
  }
  if (from !== null && until !== null && !(from < until)) return 'validFrom must be earlier than validUntil';
  return null;
}

function validateExperienceData(data) {
  if (!isPlainObject(data)) return false;
  for (const key of Object.keys(data)) if (!DATA_FIELDS.has(key)) return false;
  if (!hasOwn(data, 'text') || typeof data.text !== 'string') return false;
  const textLength = codePointLength(data.text);
  if (textLength < 1 || textLength > 4000) return false;
  for (const [field, max] of [['title', 120], ['theme', 120], ['scope', 160], ['environment', 160]]) {
    if (!hasOwn(data, field)) continue;
    if (typeof data[field] !== 'string') return false;
    const length = codePointLength(data[field]);
    if (length < 1 || length > max) return false;
  }
  if (hasOwn(data, 'environment') && !text(data.environment)) return false;
  for (const field of ['conditions', 'tags']) {
    if (!hasOwn(data, field)) continue;
    if (!Array.isArray(data[field]) || data[field].length > 16) return false;
    for (let index = 0; index < data[field].length; index += 1) {
      const item = data[field][index];
      if (typeof item !== 'string') return false;
      const length = codePointLength(item);
      if (length < 1 || length > 40) return false;
    }
  }
  if (hasOwn(data, 'confidence')) {
    if (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1) return false;
  }
  if (validityIssue(data) !== null) return false;
  return true;
}

const EXPERIENCE_GATE_POLICY_VERSION = 'experience-gate-v1';

function experienceGateResult(decision, reasons) {
  return deepFreeze({ decision, reasons: [...reasons], policyVersion: EXPERIENCE_GATE_POLICY_VERSION });
}

export class ExperiencePack {
  #gate; #schemas; #graph; #governance; #switches; #store; #telemetry; #growthBusy = false;

  constructor({ gate, schemaRegistry, graph, governance, switches, store, telemetry = undefined }) {
    if (!gate || typeof gate.submit !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs writeGate');
    if (!schemaRegistry || typeof schemaRegistry.has !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs schemaRegistry');
    if (!graph || typeof graph.getNode !== 'function' || typeof graph.listNodes !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs gamGraph');
    if (!governance || typeof governance.listEvidence !== 'function' || typeof governance.listFeedback !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs governance');
    if (!switches || typeof switches.isEnabled !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs featureSwitches');
    if (!store || typeof store.transaction !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs sqliteStore');
    this.#gate = gate; this.#schemas = schemaRegistry; this.#graph = graph; this.#governance = governance;
    this.#switches = switches; this.#store = store;
    if (telemetry !== undefined && typeof telemetry !== 'function' && (typeof telemetry !== 'object' || telemetry === null)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'telemetry must be a ledger object or resolver');
    this.#telemetry = telemetry ?? null;
    // M2b-2 frozen-period transition shape: a read-only own property on each
    // instance, leaving the public export surface and the K4b prototype table unchanged.
    Object.defineProperties(this, {
      assessGate: {
        value: (candidate) => this.#assessGate(candidate),
        enumerable: false, writable: false, configurable: false,
      },
      assessDistill: {
        value: (input, context = undefined) => this.#assessDistill(input, context),
        enumerable: false, writable: false, configurable: false,
      },
      applyGrowth: {
        value: (input) => this.#applyGrowth(input),
        enumerable: false, writable: false, configurable: false,
      },
      recordUsageTelemetry: {
        value: (input) => this.#recordUsageTelemetry(input),
        enumerable: false, writable: false, configurable: false,
      },
      lessonUsage: {
        value: (options = undefined) => this.#lessonUsage(options),
        enumerable: false, writable: false, configurable: false,
      },
    });
  }

  #assessGate(input) {
    const isContext = isPlainObject(input) && isPlainObject(input.candidate);
    const candidate = isContext ? input.candidate : input;
    const context = isPlainObject(input) ? input : {};
    if (!isPlainObject(candidate)) return experienceGateResult('reject', ['invalid-candidate']);
    if (candidate.kind !== undefined && candidate.kind !== null) {
      if (typeof candidate.kind !== 'string' || !EXPERIENCE_CANDIDATE_KINDS.has(candidate.kind)) {
        return experienceGateResult('reject', ['wrong-candidate-kind']);
      }
    }
    if (candidate.typeId !== undefined && candidate.typeId !== null && candidate.typeId !== EXPERIENCE_TYPE_ID) {
      return experienceGateResult('reject', ['wrong-candidate-kind']);
    }
    if (candidate.operation !== undefined && candidate.operation !== null
      && (typeof candidate.operation !== 'string' || candidate.operation.trim().length === 0)) {
      return experienceGateResult('reject', ['invalid-operation']);
    }
    if (!validateExperienceData(candidate.data)) return experienceGateResult('reject', ['invalid-data']);
    if (candidate.independenceKey !== undefined && candidate.independenceKey !== null
      && (typeof candidate.independenceKey !== 'string' || candidate.independenceKey.trim().length === 0)) {
      return experienceGateResult('reject', ['invalid-independence-key']);
    }
    if (candidate.observedOutcome !== undefined && candidate.observedOutcome !== null
      && !OUTCOMES.has(candidate.observedOutcome)) {
      return experienceGateResult('reject', ['invalid-observed-outcome']);
    }

    const supports = new Set();
    let hasRealOutcome = false;
    let contradiction = false;
    let invalidInput = false;
    const nodeIds = new Set();
    const addNodeId = (value) => {
      if (typeof value === 'string' && value.trim().length > 0) nodeIds.add(value);
    };
    const addOutcome = (outcome) => {
      if (outcome === 'helped' || outcome === 'hurt') hasRealOutcome = true;
      else if (outcome !== 'neutral' && outcome !== null && outcome !== undefined) invalidInput = true;
    };

    if (typeof candidate.independenceKey === 'string' && candidate.independenceKey.trim().length > 0) {
      supports.add(candidate.independenceKey);
    }
    addOutcome(candidate.observedOutcome ?? null);
    addNodeId(candidate.nodeId);
    addNodeId(context.nodeId);
    addNodeId(candidate.id);
    addNodeId(context.id);

    const owners = isContext && candidate !== context ? [context, candidate] : [context];
    const readNodePool = (list) => {
      if (list === undefined) return true;
      if (!Array.isArray(list)) return false;
      for (const entry of list) {
        if (!isPlainObject(entry)) return false;
        if (typeof entry.state === 'string' && TERMINAL_STATES.has(entry.state)) continue;
        const nodeId = entry.nodeId ?? entry.node_id ?? entry.id;
        if (typeof nodeId === 'string' && nodeId.trim().length > 0) addNodeId(nodeId);
        const entryOutcome = entry.observedOutcome ?? entry.observed_outcome;
        if (entryOutcome !== undefined && entryOutcome !== null && !OUTCOMES.has(entryOutcome)) return false;
        if (entryOutcome === 'helped' || entryOutcome === 'hurt') hasRealOutcome = true;
      }
      return true;
    };
    for (const owner of owners) {
      if (!readNodePool(owner.existing) || !readNodePool(owner.conflicts)) return experienceGateResult('reject', ['invalid-evidence-input']);
    }

    const hintLists = [];
    const addHintList = (owner, key) => {
      if (!isPlainObject(owner) || !hasOwn(owner, key) || owner[key] === undefined) return;
      hintLists.push({ key, value: owner[key] });
    };
    for (const owner of owners) {
      for (const key of ['evidence', 'supports']) addHintList(owner, key);
    }
    for (const { key, value } of hintLists) {
      if (!Array.isArray(value)) { invalidInput = true; break; }
      for (const item of value) {
        if (typeof item === 'string') {
          if (item.trim().length === 0) { invalidInput = true; break; }
          supports.add(item);
          continue;
        }
        if (!isPlainObject(item)) { invalidInput = true; break; }
        const stance = item.stance ?? 'supports';
        if (stance === 'contradicts') { contradiction = true; continue; }
        if (stance === 'context') continue;
        if (stance !== 'supports') { invalidInput = true; break; }
        const keyValue = item.independenceKey ?? item.sourceId ?? item.id;
        if (typeof keyValue !== 'string' || keyValue.trim().length === 0) { invalidInput = true; break; }
        supports.add(keyValue);
      }
      if (invalidInput) break;
    }
    const feedbackLists = [];
    const addFeedbackList = (owner, key) => {
      if (!isPlainObject(owner) || !hasOwn(owner, key) || owner[key] === undefined) return;
      feedbackLists.push({ key, value: owner[key] });
    };
    for (const owner of owners) {
      for (const key of ['feedback', 'outcomes']) addFeedbackList(owner, key);
    }
    for (const { key, value } of feedbackLists) {
      if (!Array.isArray(value)) { invalidInput = true; break; }
      for (const item of value) {
        const outcome = typeof item === 'string' ? item : (isPlainObject(item) ? item.outcome : undefined);
        if (outcome === 'helped' || outcome === 'hurt') hasRealOutcome = true;
        else if (outcome !== 'neutral') { invalidInput = true; break; }
      }
      if (invalidInput) break;
    }
    if (invalidInput) return experienceGateResult('reject', ['invalid-evidence-input']);

    let readFailed = false;
    for (const nodeId of nodeIds) {
      let evidence; let feedback;
      try {
        evidence = this.#governance.listEvidence({ nodeId });
        feedback = this.#governance.listFeedback({ nodeId });
      } catch {
        readFailed = true;
        break;
      }
      if (!Array.isArray(evidence) || !Array.isArray(feedback)) { readFailed = true; break; }
      for (const item of evidence) {
        if (!isPlainObject(item)) { readFailed = true; break; }
        if (item.stance === 'contradicts') contradiction = true;
        else if (item.stance === 'supports' && typeof item.independenceKey === 'string' && item.independenceKey.trim().length > 0) supports.add(item.independenceKey);
      }
      if (readFailed) break;
      for (const item of feedback) {
        if (isPlainObject(item) && EQUIVALENT_OUTCOMES.has(item.outcome)) hasRealOutcome = true;
      }
    }
    if (readFailed) return experienceGateResult('reject', ['evidence-unavailable']);
    if (contradiction) return experienceGateResult('reject', ['conflicting-evidence']);
    const enoughSupports = supports.size >= 2;
    if (enoughSupports && hasRealOutcome) return experienceGateResult('active', ['two-independent-supports', 'real-outcome-present']);
    const reasons = [];
    if (!enoughSupports) reasons.push('insufficient-independent-supports');
    if (!hasRealOutcome) reasons.push('insufficient-real-outcomes');
    return experienceGateResult('dormant', reasons);
  }

  #requireFeature(id) {
    if (!this.#switches.isEnabled(id)) throw new ExperiencePackError('EXPERIENCE_FEATURE_DISABLED', 'feature switch is off: ' + id, { switchId: id });
  }
  #featureEnabled(id) {
    try { return this.#switches.isEnabled(id) === true; } catch { return false; }
  }
  #telemetryLedger() {
    if (typeof this.#telemetry === 'function') {
      try { return this.#telemetry(); } catch { return null; }
    }
    return this.#telemetry;
  }
  #assessDistill(input, context = undefined) {
    if (!this.#featureEnabled('experience.distill')) {
      return deepFreeze({ decision: 'reject', reasons: ['feature-disabled'], policyVersion: EXPERIENCE_DISTILL_POLICY_VERSION, route: null, claimedOutcomeUsed: false });
    }
    const ctx = isPlainObject(context) ? { ...context } : {};
    try {
      const pool = this.list();
      const existingCandidates = Array.isArray(ctx.existingCandidates) ? ctx.existingCandidates.slice() : [];
      for (const node of pool) {
        if (!node || !node.data || typeof node.data.text !== 'string') continue;
        if (existingCandidates.some((entry) => entry && (entry.nodeId === node.id || entry.id === node.id))) continue;
        existingCandidates.push({ nodeId: node.id, state: node.state, text: node.data.text, conditions: Array.isArray(node.data.conditions) ? node.data.conditions : [], scope: node.data.scope });
      }
      if (existingCandidates.length > 0) ctx.existingCandidates = existingCandidates;
    } catch { /* an unreadable pool only weakens dedupe; it never invents a node */ }
    return assessDistillCandidate(input, ctx);
  }
  #applyGrowth(input) {
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'input must be an object');
    if (!text(input.nodeId)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'nodeId must be a non-empty string');
    if (this.#growthBusy) return deepFreeze({ decision: 'hold', reasons: ['growth-reentrant'], node: null, policyVersion: EXPERIENCE_GROWTH_POLICY_VERSION, actor: EXPERIENCE_GROWTH_ACTOR });
    const contradictions = Array.isArray(input.contradictions) ? input.contradictions : [];
    this.#growthBusy = true;
    try {
      return this.#store.transaction(() => {
        const node = this.#experienceNode(input.nodeId);
        const evidence = this.#governance.listEvidence({ nodeId: node.id });
        const feedback = this.#governance.listFeedback({ nodeId: node.id });
        const decision = experienceGrowthDecision({ lesson: node, evidence, feedback, contradictions });
        if (!GROWTH_DECISIONS.has(decision.decision)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'growth decision is invalid');
        if (decision.decision === 'hold') {
          return deepFreeze({ decision: 'hold', action: 'hold', reasons: decision.reasons, node, policyVersion: decision.policyVersion, actor: decision.actor, growth: decision });
        }
        if (!this.#featureEnabled('experience.lifecycle')) {
          return deepFreeze({ decision: 'hold', action: 'hold', reasons: ['feature-disabled:experience.lifecycle'], node, policyVersion: decision.policyVersion, actor: decision.actor, growth: decision });
        }
        if ((decision.decision === 'verify' || decision.decision === 'activate') && !this.#featureEnabled('experience.verify')) {
          return deepFreeze({ decision: 'hold', action: 'hold', reasons: ['feature-disabled:experience.verify'], node, policyVersion: decision.policyVersion, actor: decision.actor, growth: decision });
        }
        let reviewRecorded = false;
        const reviewId = decision.reviewId;
        if (reviewId !== null && typeof this.#governance.recordReview === 'function') {
          const existing = typeof this.#governance.listReviews === 'function' ? this.#governance.listReviews({ nodeId: node.id }) : [];
          if (!Array.isArray(existing) || !existing.some((item) => item && item.id === reviewId)) {
            try {
              this.#governance.recordReview({ id: reviewId, nodeId: node.id, decision: 'approve', reviewer: decision.actor, note: 'policy:' + decision.policyVersion + ' action:' + decision.action + ' supports:' + decision.independentSupports + ' outcomes:' + decision.realOutcomes });
              reviewRecorded = true;
            } catch (error) { if (!error || error.code !== 'GOVERNANCE_DUPLICATE') throw error; }
          }
        }
        let currentNode = node;
        let outcome = decision.decision;
        if (decision.decision === 'verify' && node.state === 'candidate') {
          currentNode = this.verify({ nodeId: node.id, expectedRevision: node.revision, actor: decision.actor, reason: 'experience-growth:' + decision.policyVersion + ':verify' });
          if (this.#featureEnabled('experience.lifecycle')) {
            currentNode = this.activate({ nodeId: node.id, expectedRevision: currentNode.revision, actor: decision.actor, reason: 'experience-growth:' + decision.policyVersion + ':activate' });
            outcome = 'activate';
          } else outcome = 'verify';
        } else if (decision.decision === 'activate' && node.state === 'verified') {
          currentNode = this.activate({ nodeId: node.id, expectedRevision: node.revision, actor: decision.actor, reason: 'experience-growth:' + decision.policyVersion + ':activate' });
        } else if (decision.decision === 'weaken' && node.state === 'active') {
          currentNode = this.weaken({ nodeId: node.id, expectedRevision: node.revision, actor: decision.actor, reason: 'experience-growth:' + decision.policyVersion + ':weaken' });
        }
        return deepFreeze({ decision: outcome, action: decision.action, reasons: decision.reasons, node: currentNode, previousState: node.state, reviewId, reviewRecorded, policyVersion: decision.policyVersion, actor: decision.actor, growth: decision });
      });
    } finally { this.#growthBusy = false; }
  }
  #maybeApplyGrowth(nodeId) {
    if (!this.#featureEnabled('experience.growth')) return null;
    if (this.#growthBusy) return null;
    try {
      const result = this.#applyGrowth({ nodeId });
      return result && result.decision !== 'hold' ? result : null;
    } catch { return null; }
  }
  #recordUsageTelemetry(input) {
    const ledger = this.#telemetryLedger();
    if (!this.#featureEnabled('experience.telemetry') || !ledger || typeof ledger.append !== 'function') {
      return Object.freeze({ disabled: true, reason: 'experience.telemetry', events: Object.freeze([]), appended: false, duplicate: false });
    }
    return ledger.append(input);
  }
  #lessonUsage(options = undefined) {
    const ledger = this.#telemetryLedger();
    if (!this.#featureEnabled('experience.telemetry') || !ledger || typeof ledger.listEvents !== 'function') {
      return Object.freeze({ disabled: true, reason: 'experience.telemetry', events: Object.freeze([]) });
    }
    const listed = ledger.listEvents(options);
    return listed === undefined || listed === null ? Object.freeze({ disabled: false, reason: null, events: Object.freeze([]), count: 0 }) : listed;
  }
  #experienceNode(nodeId) {
    if (!text(nodeId)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'nodeId must be a non-empty string');
    const node = this.#graph.getNode(nodeId);
    if (!node) throw new ExperiencePackError('EXPERIENCE_NODE_NOT_FOUND', 'experience node not found: ' + nodeId, { nodeId });
    if (node.typeId !== EXPERIENCE_TYPE_ID || node.schemaVersion !== EXPERIENCE_SCHEMA_VERSION) throw new ExperiencePackError('EXPERIENCE_WRONG_TYPE', 'node is not an experience.lesson@1: ' + nodeId, { nodeId });
    return node;
  }
  #assertAllowed(node, toState) {
    const allowed = EXPERIENCE_TYPE_DEFINITION.transitions[node.state] ?? [];
    if (!allowed.includes(toState)) throw new ExperiencePackError('EXPERIENCE_STATE_INVALID', node.state + ' -> ' + toState + ' is not allowed for experience', { from: node.state, to: toState });
  }
  #assertState(node, states, toState) {
    if (!states.includes(node.state)) throw new ExperiencePackError('EXPERIENCE_STATE_INVALID', node.state + ' cannot become ' + toState + ' through this operation', { from: node.state, to: toState });
    this.#assertAllowed(node, toState);
  }
  #transition(input, toState) {
    return this.#gate.submit({ kind: 'node.transition', nodeId: input.nodeId, expectedRevision: input.expectedRevision, toState, actor: input.actor ?? 'experience-pack', reason: input.reason ?? null });
  }
  #move(input, toState, states) {
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!MOVE_FIELDS.has(key)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'unknown field: ' + key);
    const node = this.#experienceNode(c.nodeId);
    this.#assertState(node, states, toState);
    return this.#transition(c, toState);
  }

  capture(input) {
    this.#requireFeature('experience.capture');
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'capture input must be an object');
    const c = { ...input };
    const data = {};
    for (const key of Object.keys(c)) {
      if (key === 'actor' || key === 'reason') continue;
      if (!DATA_FIELDS.has(key)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'unknown capture field: ' + key);
      if (c[key] !== undefined) data[key] = c[key];
    }
    const invalidValidity = validityIssue(data);
    if (invalidValidity !== null) throw new ExperiencePackError('EXPERIENCE_INVALID', invalidValidity);
    return this.#gate.submit({ kind: 'node.create', typeId: EXPERIENCE_TYPE_ID, schemaVersion: EXPERIENCE_SCHEMA_VERSION, data, actor: c.actor ?? 'experience-pack', reason: c.reason ?? null });
  }
  get(nodeId) { return this.#experienceNode(nodeId); }
  list(options = {}) {
    if (!isPlainObject(options)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'list options must be an object');
    const { state, theme, tag, limit } = options;
    for (const [field, value] of [['state', state], ['theme', theme], ['tag', tag]]) if (value !== undefined && !text(value)) throw new ExperiencePackError('EXPERIENCE_INVALID', field + ' filter must be a non-empty string');
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'limit must be a positive integer');
    let nodes = this.#graph.listNodes({ typeId: EXPERIENCE_TYPE_ID, state }).filter((node) => node.schemaVersion === EXPERIENCE_SCHEMA_VERSION);
    if (theme !== undefined) nodes = nodes.filter((node) => node.data.theme === theme);
    if (tag !== undefined) nodes = nodes.filter((node) => Array.isArray(node.data.tags) && node.data.tags.includes(tag));
    return limit === undefined ? nodes : nodes.slice(0, limit);
  }

  verify(input) {
    this.#requireFeature('experience.verify');
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!MOVE_FIELDS.has(key)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'unknown field: ' + key);
    return this.#store.transaction(() => {
      const node = this.#experienceNode(c.nodeId);
      this.#assertState(node, ['candidate'], 'verified');
      const supports = this.#governance.listEvidence({ nodeId: node.id, stance: 'supports' });
      const independent = new Set(supports.map((item) => item.independenceKey));
      if (independent.size < 2) throw new ExperiencePackError('EXPERIENCE_EVIDENCE_REQUIRED', 'experience verification needs at least two independent supporting evidence keys', { independent: independent.size });
      const outcomes = this.#governance.listFeedback({ nodeId: node.id }).filter((item) => EQUIVALENT_OUTCOMES.has(item.outcome));
      if (outcomes.length < 1) throw new ExperiencePackError('EXPERIENCE_OUTCOME_REQUIRED', 'experience verification needs at least one real helped/hurt outcome', { outcomes: 0 });
      return this.#transition(c, 'verified');
    });
  }
  activate(input) { this.#requireFeature('experience.lifecycle'); return this.#move(input, 'active', ['verified']); }
  weaken(input) { this.#requireFeature('experience.lifecycle'); return this.#move(input, 'weakened', ['active']); }
  stale(input) { this.#requireFeature('experience.lifecycle'); return this.#move(input, 'stale', ['active', 'weakened']); }
  reactivate(input) { this.#requireFeature('experience.lifecycle'); return this.#move(input, 'active', ['weakened', 'stale']); }
  supersede(input) {
    this.#requireFeature('experience.lifecycle');
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!MOVE_FIELDS.has(key) && key !== 'byNodeId') throw new ExperiencePackError('EXPERIENCE_INVALID', 'unknown field: ' + key);
    if (!text(c.byNodeId)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'byNodeId must be a non-empty string');
    return this.#store.transaction(() => {
      const node = this.#experienceNode(c.nodeId);
      this.#assertState(node, ['active', 'weakened'], 'superseded');
      const replacement = this.#experienceNode(c.byNodeId);
      if (replacement.id === node.id) throw new ExperiencePackError('EXPERIENCE_INVALID', 'an experience cannot supersede itself');
      const transitioned = this.#transition(c, 'superseded');
      this.#gate.submit({ kind: 'edge.create', fromId: node.id, relation: 'superseded-by', toId: replacement.id, actor: c.actor ?? 'experience-pack' });
      return transitioned;
    });
  }
  retire(input) { this.#requireFeature('experience.lifecycle'); return this.#move(input, 'retired', ['candidate', 'verified', 'active', 'weakened', 'stale', 'superseded']); }
  attachEvidence(input) {
    this.#requireFeature('experience.evidence');
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'input must be an object');
    const c = { ...input };
    const node = this.#experienceNode(c.nodeId);
    const evidence = this.#governance.addEvidence({ nodeId: node.id, sourceId: c.sourceId, stance: c.stance, independenceKey: c.independenceKey, excerpt: c.excerpt, actor: c.actor, id: c.id });
    this.#maybeApplyGrowth(node.id);
    return evidence;
  }
  addSource(input) {
    this.#requireFeature('experience.evidence');
    if (typeof this.#governance.addSource !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'governance source creation is unavailable');
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'addSource input must be an object');
    return this.#governance.addSource({ ...input });
  }
  recordOutcome(input) {
    this.#requireFeature('experience.feedback');
    if (!isPlainObject(input)) throw new ExperiencePackError('EXPERIENCE_INVALID', 'input must be an object');
    const c = { ...input };
    const recorded = this.#store.transaction(() => {
      const node = this.#experienceNode(c.nodeId);
      const feedback = this.#governance.recordFeedback({ nodeId: node.id, outcome: c.outcome, actor: c.actor, note: c.note, id: c.id });
      let updated = node;
      if (node.state === 'active' && c.outcome === 'hurt' && this.#switches.isEnabled('experience.lifecycle')) {
        updated = this.#transition({ nodeId: node.id, expectedRevision: node.revision, actor: c.actor ?? 'experience-pack', reason: c.reason ?? 'feedback: hurt' }, 'weakened');
      }
      return { feedback, node: updated };
    });
    const grown = this.#maybeApplyGrowth(c.nodeId);
    if (grown && grown.node) return { feedback: recorded.feedback, node: grown.node, growth: grown };
    return recorded;
  }
}
