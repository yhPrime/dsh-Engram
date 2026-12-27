// Rule Pack: rule.directive lifecycle, rule-gate-v2 and claim extraction over write-gate.
// It neither writes tables directly nor implements recall/injection; later wiring owns those ports.
import { createHash } from 'node:crypto';
import {
  ruleConfirmationDigest, ruleActivationFingerprint, readRuleActivationConfirmation,
  RULE_CONFIRMATION_KIND, RULE_CONFIRMATION_VERSION, RULE_CONFIRMATION_ACTION, RULE_RECALL_POSITIONS,
} from 'engram-contracts';
import { claimRuleCandidates, classifyRuleClaim } from './claim-extractor.js';
import { ruleOpenDraftConflict } from './rule-governance.js';
import {
  RULE_RECALL_TEXT_MAX, RULE_RECALL_SESSION_ID_MAX, ruleRecallDraftIssue, ruleRecallIssue,
  proposedRecallIssue, validRuleRecallSessionId,
} from './rule-recall.js';

export class RulePackError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'RulePackError';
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

export const RULE_TYPE_ID = 'rule.directive';
export const RULE_LEGACY_SCHEMA_VERSION = 1;
export const RULE_SCHEMA_VERSION = 2;
export const RULE_SUPPORTED_SCHEMA_VERSIONS = Object.freeze([RULE_LEGACY_SCHEMA_VERSION, RULE_SCHEMA_VERSION]);

// The @1 definition is frozen verbatim for read-only compatibility; new writes are @2 only.
export const RULE_LEGACY_TYPE_DEFINITION = deepFreeze({
  typeId: RULE_TYPE_ID,
  schemaVersion: RULE_LEGACY_SCHEMA_VERSION,
  owner: 'rule-pack',
  schema: {
    type: 'object',
    required: ['text', 'title'],
    additionalProperties: false,
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 4000, pattern: '\\S' },
      title: { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S' },
      scope: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      environment: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      conditional: { type: 'boolean' },
      validFrom: { type: 'string', pattern: ISO_INSTANT_PATTERN },
      validUntil: { type: 'string', pattern: ISO_INSTANT_PATTERN },
    },
  },
  states: ['draft', 'active', 'superseded', 'retired'],
  initialState: 'draft',
  transitions: {
    draft: ['active', 'retired'],
    active: ['superseded', 'retired'],
  },
});

// M7.2a1: @2 adds optional semantic recall (required to activate) and suggestion-only proposedRecall.
// Tier labels are never stored here; they are derived read-only from recall.positions.
export const RULE_TYPE_DEFINITION = deepFreeze({
  typeId: RULE_TYPE_ID,
  schemaVersion: RULE_SCHEMA_VERSION,
  owner: 'rule-pack',
  schema: {
    type: 'object',
    required: ['text', 'title'],
    additionalProperties: false,
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 4000, pattern: '\\S' },
      title: { type: 'string', minLength: 1, maxLength: 120, pattern: '\\S' },
      scope: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      environment: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      conditional: { type: 'boolean' },
      validFrom: { type: 'string', pattern: ISO_INSTANT_PATTERN },
      validUntil: { type: 'string', pattern: ISO_INSTANT_PATTERN },
      recall: {
        type: 'object',
        required: ['positions', 'text'],
        additionalProperties: false,
        properties: {
          positions: {
            type: 'array', minItems: 1, maxItems: RULE_RECALL_POSITIONS.length,
            items: { type: 'string', enum: [...RULE_RECALL_POSITIONS] },
          },
          text: { type: 'string', minLength: 1, maxLength: RULE_RECALL_TEXT_MAX, pattern: '\\S' },
          sessionId: { type: 'string', minLength: 1, maxLength: RULE_RECALL_SESSION_ID_MAX, pattern: '\\S' },
        },
      },
      proposedRecall: {
        type: 'object',
        required: ['positions', 'text'],
        additionalProperties: false,
        properties: {
          positions: {
            type: 'array', minItems: 1, maxItems: RULE_RECALL_POSITIONS.length,
            items: { type: 'string', enum: [...RULE_RECALL_POSITIONS] },
          },
          text: { type: 'string', minLength: 1, maxLength: RULE_RECALL_TEXT_MAX, pattern: '\\S' },
        },
      },
    },
  },
  states: ['draft', 'active', 'superseded', 'retired'],
  initialState: 'draft',
  transitions: {
    draft: ['active', 'retired'],
    active: ['superseded', 'retired'],
  },
});

export const RULE_SWITCHES = deepFreeze([
  { id: 'rule.pack', title: '规则包', owner: 'rule-pack', group: '知识处理/规则', default: true, effect: { frontend: 'controls.rule.pack', backend: 'rule-pack.enabled' } },
  { id: 'rule.capture', title: '规则采集', owner: 'rule-pack', group: '知识处理/规则', default: true, dependsOn: ['rule.pack'], effect: { frontend: 'controls.rule.capture', backend: 'rule-pack.capture' } },
  { id: 'rule.review', title: '规则复核与激活', owner: 'rule-pack', group: '知识处理/规则', default: true, dependsOn: ['rule.pack'], effect: { frontend: 'controls.rule.review', backend: 'rule-pack.review' } },
  { id: 'rule.lifecycle', title: '规则取代与归档', owner: 'rule-pack', group: '知识处理/规则', default: true, dependsOn: ['rule.pack'], effect: { frontend: 'controls.rule.lifecycle', backend: 'rule-pack.lifecycle' } },
]);

const DATA_FIELDS = new Set(['text', 'title', 'scope', 'environment', 'conditional', 'validFrom', 'validUntil', 'recall', 'proposedRecall']);
const TRANSITION_FIELDS = new Set(['nodeId', 'expectedRevision', 'actor', 'reason', 'reviewer', 'note']);
const ACTIVATE_FIELDS = new Set([...TRANSITION_FIELDS, 'confirmationDigest']);
const RETIRE_FIELDS = new Set(TRANSITION_FIELDS);
const RULE_CANDIDATE_KINDS = new Set(['rule', RULE_TYPE_ID, ...RULE_SUPPORTED_SCHEMA_VERSIONS.map((version) => `${RULE_TYPE_ID}@${version}`)]);
const CONFIRMATION_DIGEST_RE = /^[0-9a-f]{64}$/u;

export const RULE_GATE_POLICY_VERSION = 'rule-gate-v2';

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function hasOwn(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
function codePointLength(value) { return [...value].length; }

// Strict ISO-8601 instant: rejects impossible calendar dates and out-of-range offsets.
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

function validateRuleData(data) {
  if (!isPlainObject(data)) return false;
  for (const key of Object.keys(data)) if (!DATA_FIELDS.has(key)) return false;
  for (const [field, max, required] of [['text', 4000, true], ['title', 120, true], ['scope', 160, false], ['environment', 160, false]]) {
    if (!hasOwn(data, field)) {
      if (required) return false;
      continue;
    }
    if (!text(data[field])) return false;
    const length = codePointLength(data[field]);
    if (length < 1 || length > max) return false;
  }
  if (hasOwn(data, 'conditional') && typeof data.conditional !== 'boolean') return false;
  if (hasOwn(data, 'recall') && ruleRecallIssue(data.recall) !== null) return false;
  if (hasOwn(data, 'proposedRecall') && proposedRecallIssue(data.proposedRecall) !== null) return false;
  if (validityIssue(data) !== null) return false;
  return true;
}

function ruleGateResult(decision, reasons) {
  return deepFreeze({ decision, reasons: [...reasons], policyVersion: RULE_GATE_POLICY_VERSION });
}

function activationRecallError(node) {
  if (node.schemaVersion === RULE_LEGACY_SCHEMA_VERSION) {
    return new RulePackError('RULE_RECALL_REQUIRED', `rule.directive@${RULE_LEGACY_SCHEMA_VERSION} is read-only and has no recall; capture and confirm a @${RULE_SCHEMA_VERSION} draft`);
  }
  if (!isPlainObject(node.data) || !hasOwn(node.data, 'recall') || node.data.recall === undefined) {
    return new RulePackError('RULE_RECALL_REQUIRED', 'recall is required before a rule can be activated', { nodeId: node.id });
  }
  const issue = ruleRecallIssue(node.data.recall);
  return issue === null ? null : new RulePackError('RULE_RECALL_INVALID', issue, { nodeId: node.id });
}

export class RulePack {
  #gate; #schemas; #graph; #governance; #switches; #store;

  constructor({ gate, schemaRegistry, graph, governance, switches, store }) {
    if (!gate || typeof gate.submit !== 'function') throw new RulePackError('RULE_INVALID', 'RulePack needs writeGate');
    if (!schemaRegistry || typeof schemaRegistry.has !== 'function') throw new RulePackError('RULE_INVALID', 'RulePack needs schemaRegistry');
    if (!graph || typeof graph.getNode !== 'function' || typeof graph.listNodes !== 'function') throw new RulePackError('RULE_INVALID', 'RulePack needs gamGraph');
    if (!governance || typeof governance.recordReview !== 'function') throw new RulePackError('RULE_INVALID', 'RulePack needs governance');
    if (!switches || typeof switches.isEnabled !== 'function') throw new RulePackError('RULE_INVALID', 'RulePack needs featureSwitches');
    if (!store || typeof store.transaction !== 'function') throw new RulePackError('RULE_INVALID', 'RulePack needs sqliteStore');
    this.#gate = gate; this.#schemas = schemaRegistry; this.#graph = graph; this.#governance = governance;
    this.#switches = switches; this.#store = store;
  }

  #requireFeature(id) {
    if (!this.#switches.isEnabled(id)) throw new RulePackError('RULE_FEATURE_DISABLED', `feature switch is off: ${id}`, { switchId: id });
  }

  #ruleNode(nodeId) {
    if (!text(nodeId)) throw new RulePackError('RULE_INVALID', 'nodeId must be a non-empty string');
    const node = this.#graph.getNode(nodeId);
    if (!node) throw new RulePackError('RULE_NODE_NOT_FOUND', `rule node not found: ${nodeId}`, { nodeId });
    if (node.typeId !== RULE_TYPE_ID || !RULE_SUPPORTED_SCHEMA_VERSIONS.includes(node.schemaVersion)) {
      throw new RulePackError('RULE_WRONG_TYPE', `node is not supported ${RULE_TYPE_ID}@1/@2: ${nodeId}`, { nodeId, typeId: node.typeId, schemaVersion: node.schemaVersion });
    }
    return node;
  }

  #assertState(node, states, toState) {
    if (!states.includes(node.state)) throw new RulePackError('RULE_STATE_INVALID', `${node.state} cannot become ${toState} through this operation`, { from: node.state, to: toState });
    const allowed = RULE_TYPE_DEFINITION.transitions[node.state] ?? [];
    if (!allowed.includes(toState)) throw new RulePackError('RULE_STATE_INVALID', `${node.state} -> ${toState} is not allowed for a rule`, { from: node.state, to: toState });
  }

  #transition(input, toState, commandId = undefined) {
    return this.#gate.submit({
      kind: 'node.transition', ...(commandId === undefined ? {} : { commandId }), nodeId: input.nodeId,
      expectedRevision: input.expectedRevision, toState,
      actor: input.actor ?? 'rule-pack', reason: input.reason ?? null,
    });
  }

  assessGate(input) {
    const candidate = isPlainObject(input) && isPlainObject(input.candidate) ? input.candidate : input;
    if (!isPlainObject(candidate)) return ruleGateResult('reject', ['invalid-candidate']);
    if (candidate.kind !== undefined && candidate.kind !== null) {
      if (typeof candidate.kind !== 'string' || !RULE_CANDIDATE_KINDS.has(candidate.kind)) {
        return ruleGateResult('reject', ['wrong-candidate-kind']);
      }
    }
    if (candidate.typeId !== undefined && candidate.typeId !== null && candidate.typeId !== RULE_TYPE_ID) {
      return ruleGateResult('reject', ['wrong-candidate-kind']);
    }
    if (typeof candidate.operation !== 'string' || candidate.operation.trim().length === 0) {
      return ruleGateResult('reject', ['invalid-operation']);
    }
    if (!validateRuleData(candidate.data)) return ruleGateResult('reject', ['invalid-data']);
    const operation = candidate.operation.trim().toLowerCase();
    const classification = classifyRuleClaim(candidate.data);
    const conditional = classification.claimed && (classification.conditional === true || candidate.data.conditional === true);
    if (operation === 'remember') {
      if (!classification.claimed) return ruleGateResult('dormant', ['weak-user-attribution']);
      if (conditional) return ruleGateResult('dormant', ['conditional-review']);
      return ruleGateResult('draft', ['explicit-claim-rule']);
    }
    if (operation === 'correct') {
      const key = typeof candidate.canonicalKey === 'string' ? candidate.canonicalKey.trim() : '';
      const explicit = key.length > 0 && !/^auto:[0-9a-f]{64}$/.test(key);
      return explicit
        ? ruleGateResult('draft', ['explicit-correct-tool'])
        : ruleGateResult('dormant', ['missing-explicit-canonical-key']);
    }
    if (operation === 'forget') return ruleGateResult('draft', ['explicit-forget-tool']);
    const reasons = [];
    if (operation !== 'remember') reasons.push('operation-not-remember');
    if (!classification.claimed) reasons.push('weak-user-attribution');
    else if (conditional) reasons.push('conditional-review');
    if (reasons.length === 0) reasons.push('weak-user-attribution');
    return ruleGateResult('dormant', reasons);
  }

  capture(input, context) {
    this.#requireFeature('rule.capture');
    if (!isPlainObject(input)) throw new RulePackError('RULE_INVALID', 'capture input must be an object');
    input = { ...input };
    const trusted = isPlainObject(context) ? context : null;
    const hasNode = hasOwn(input, 'nodeId') || hasOwn(input, 'expectedRevision');
    if (hasNode) {
      if (!text(input.nodeId) || !Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
        throw new RulePackError('RULE_INVALID', 'draft edit requires nodeId and a positive expectedRevision');
      }
    }
    const allowDuplicateDraft = input.allowDuplicateDraft === true;
    if (hasOwn(input, 'allowDuplicateDraft') && typeof input.allowDuplicateDraft !== 'boolean') {
      throw new RulePackError('RULE_INVALID', 'allowDuplicateDraft must be boolean when present');
    }
    const data = {};
    const controlFields = new Set(['actor', 'reason', 'nodeId', 'expectedRevision', 'allowDuplicateDraft']);
    for (const key of Object.keys(input)) {
      if (controlFields.has(key)) continue;
      if (!DATA_FIELDS.has(key)) throw new RulePackError('WRITE_VALIDATION_FAILED', `data does not satisfy ${RULE_TYPE_ID}@${RULE_SCHEMA_VERSION}`, { issues: [`data.${key} is not allowed`] });
      if (input[key] !== undefined) data[key] = input[key];
    }
    if (hasNode && (!hasOwn(data, 'recall') || !hasOwn(data, 'title') || !hasOwn(data, 'text'))) {
      throw new RulePackError('RULE_INVALID', 'draft edit must include the complete title, text and recall fields');
    }
    if (hasOwn(data, 'recall')) {
      const issue = ruleRecallDraftIssue(data.recall);
      if (issue !== null) throw new RulePackError('RULE_RECALL_INVALID', issue);
      if (data.recall.positions.includes('this-session')) {
        const sessionId = trusted ? trusted.sessionId : undefined;
        if (!validRuleRecallSessionId(sessionId)) throw new RulePackError('RULE_RECALL_INVALID', 'a trusted non-blank sessionId (max 256 code points, no control characters) is required for this-session recall');
        data.recall = { ...data.recall, sessionId };
      }
      const invalidStoredRecall = ruleRecallIssue(data.recall);
      if (invalidStoredRecall !== null) throw new RulePackError('RULE_RECALL_INVALID', invalidStoredRecall);
    }
    if (hasOwn(data, 'proposedRecall')) {
      const issue = proposedRecallIssue(data.proposedRecall);
      if (issue !== null) throw new RulePackError('RULE_RECALL_INVALID', issue);
    }
    const invalidValidity = validityIssue(data);
    if (invalidValidity !== null) throw new RulePackError('RULE_INVALID', invalidValidity);
    const actor = trusted && text(trusted.actor) ? trusted.actor : (input.actor ?? 'rule-pack');
    const reason = trusted && typeof trusted.reason === 'string' && trusted.reason.trim().length > 0 ? trusted.reason : (input.reason ?? null);
    if (hasNode) {
      const node = this.#ruleNode(input.nodeId);
      if (node.schemaVersion !== RULE_SCHEMA_VERSION || node.state !== 'draft') {
        throw new RulePackError('RULE_STATE_INVALID', 'only a @2 draft can be edited through capture', { from: node.state, schemaVersion: node.schemaVersion });
      }
      if (node.revision !== input.expectedRevision) {
        throw new RulePackError('RULE_CONFIRMATION_STALE', 'draft revision no longer matches the edited revision', { reason: 'revision', current: node.revision, expected: input.expectedRevision });
      }
      return this.#gate.submit({ kind: 'node.revise', nodeId: node.id, expectedRevision: input.expectedRevision, data, actor, reason });
    }
    const openNodes = this.#graph.listNodes({ typeId: RULE_TYPE_ID });
    const duplicate = ruleOpenDraftConflict(openNodes, data);
    if (duplicate && !allowDuplicateDraft) {
      throw new RulePackError('RULE_DUPLICATE_TOPIC', 'an open draft already exists for this rule topic', { existingId: duplicate.existingId, title: duplicate.title, revision: duplicate.revision });
    }
    return this.#store.transaction(() => {
      const created = this.#gate.submit({ kind: 'node.create', typeId: RULE_TYPE_ID, schemaVersion: RULE_SCHEMA_VERSION, data, actor, reason });
      if (duplicate) {
        this.#gate.submit({ kind: 'edge.create', fromId: created.id, relation: 'duplicate-of', toId: duplicate.existingId, actor, reason });
      }
      return created;
    });
  }

  get(nodeId) { return this.#ruleNode(nodeId); }

  list(options = {}) {
    if (!isPlainObject(options)) throw new RulePackError('RULE_INVALID', 'list options must be an object');
    const { state, scope, environment, limit } = options;
    for (const [field, value] of [['state', state], ['scope', scope], ['environment', environment]]) {
      if (value !== undefined && !text(value)) throw new RulePackError('RULE_INVALID', `${field} filter must be a non-empty string`);
    }
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new RulePackError('RULE_INVALID', 'limit must be a positive integer');
    let nodes = this.#graph.listNodes({ typeId: RULE_TYPE_ID, state })
      .filter((node) => RULE_SUPPORTED_SCHEMA_VERSIONS.includes(node.schemaVersion));
    if (scope !== undefined) nodes = nodes.filter((node) => node.data.scope === scope);
    if (environment !== undefined) nodes = nodes.filter((node) => node.data.environment === environment);
    return limit === undefined ? nodes : nodes.slice(0, limit);
  }

  activate(input) {
    this.#requireFeature('rule.review');
    if (!isPlainObject(input)) throw new RulePackError('RULE_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!ACTIVATE_FIELDS.has(key)) throw new RulePackError('RULE_INVALID', `unknown field: ${key}`);
    const node = this.#ruleNode(input.nodeId);
    if (!text(input.reviewer)) throw new RulePackError('RULE_REVIEW_REQUIRED', 'reviewer must be a non-empty string');
    const suppliedDigest = input.confirmationDigest;
    if (suppliedDigest === undefined || suppliedDigest === null || typeof suppliedDigest !== 'string' || suppliedDigest.trim().length === 0) {
      throw new RulePackError('RULE_CONFIRMATION_REQUIRED', 'confirmationDigest is required for rule activation');
    }
    if (!CONFIRMATION_DIGEST_RE.test(suppliedDigest)) {
      throw new RulePackError('RULE_CONFIRMATION_INVALID', 'confirmationDigest must be 64 lowercase hex characters');
    }
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new RulePackError('RULE_INVALID', 'expectedRevision must be a positive integer');
    }
    const recallError = activationRecallError(node);
    if (recallError !== null) throw recallError;
    const actor = input.actor ?? 'rule-pack';
    const reason = input.reason ?? null;
    const note = input.note ?? null;
    let fingerprint;
    try {
      fingerprint = ruleActivationFingerprint({
        nodeId: node.id, expectedRevision: input.expectedRevision, confirmationDigest: suppliedDigest,
        reviewer: input.reviewer, note, actor, reason,
      });
    } catch {
      throw new RulePackError('RULE_INVALID', 'activation confirmation fields are invalid');
    }
    let currentDigest;
    try {
      currentDigest = ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data });
    } catch {
      throw new RulePackError('RULE_CONFIRMATION_INVALID', 'rule data cannot be hashed for confirmation');
    }
    const identity = createHash('sha256')
      .update(JSON.stringify([node.id, input.expectedRevision, suppliedDigest]), 'utf8').digest('hex');
    const reviewId = 'rule-confirm:' + identity;
    const commandId = 'rule-activate:' + identity;
    const transitionInput = { ...input, actor, reason };
    return this.#store.transaction(() => {
      const existing = this.#governance.listReviews({ nodeId: node.id }).find((item) => item.id === reviewId);
      if (existing) {
        const prior = readRuleActivationConfirmation(existing.note);
        if (existing.decision !== 'approve' || prior === null
          || existing.reviewer !== input.reviewer || prior.requestFingerprint !== fingerprint
          || prior.draftRevision !== input.expectedRevision || prior.confirmationDigest !== suppliedDigest
          || prior.confirmedVia !== actor || prior.userNote !== note || prior.policyVersion !== RULE_GATE_POLICY_VERSION) {
          throw new RulePackError('RULE_CONFIRMATION_CONFLICT', 'this draft revision and digest were confirmed with different request fields', { nodeId: node.id });
        }
        if (node.state !== 'active') throw new RulePackError('RULE_STATE_INVALID', `${node.state} cannot become active through a prior confirmation`, { from: node.state, to: 'active' });
        if (node.revision !== input.expectedRevision + 1 || currentDigest !== suppliedDigest) {
          throw new RulePackError('RULE_CONFIRMATION_CONFLICT', 'active rule no longer matches the recorded confirmation', { nodeId: node.id });
        }
        return node;
      }
      if (node.state !== 'draft') throw new RulePackError('RULE_STATE_INVALID', `${node.state} cannot become active through this operation`, { from: node.state, to: 'active' });
      if (node.revision !== input.expectedRevision) {
        throw new RulePackError('RULE_CONFIRMATION_STALE', 'rule revision no longer matches the reviewed revision', { reason: 'revision', current: node.revision, expected: input.expectedRevision });
      }
      if (currentDigest !== suppliedDigest) {
        throw new RulePackError('RULE_CONFIRMATION_STALE', 'rule content no longer matches the reviewed confirmationDigest', { reason: 'digest' });
      }
      const conflictNodeIds = [];
      if (typeof this.#graph.listEdges === 'function') {
        for (const edge of this.#graph.listEdges({})) {
          if (!edge || edge.relation !== 'conflicts-with') continue;
          const other = edge.fromId === node.id ? edge.toId : (edge.toId === node.id ? edge.fromId : null);
          if (!other || other === node.id) continue;
          const peer = this.#graph.getNode(other);
          if (peer && !['retired', 'superseded', 'rejected', 'expired'].includes(peer.state) && !conflictNodeIds.includes(other)) conflictNodeIds.push(other);
        }
      }
      if (conflictNodeIds.length > 0) {
        throw new RulePackError('RULE_CONFLICT_UNRESOLVED', 'resolve the rule conflict family before activation', { conflictNodeIds });
      }
      this.#governance.recordReview({
        id: reviewId, nodeId: node.id, decision: 'approve', reviewer: input.reviewer,
        note: JSON.stringify({
          kind: RULE_CONFIRMATION_KIND, version: RULE_CONFIRMATION_VERSION, action: RULE_CONFIRMATION_ACTION,
          draftRevision: input.expectedRevision, confirmationDigest: suppliedDigest,
          policyVersion: RULE_GATE_POLICY_VERSION, requestFingerprint: fingerprint,
          confirmedVia: actor, userNote: note,
        }),
      });
      return this.#transition(transitionInput, 'active', commandId);
    });
  }

  retire(input) {
    this.#requireFeature('rule.lifecycle');
    if (!isPlainObject(input)) throw new RulePackError('RULE_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!RETIRE_FIELDS.has(key)) throw new RulePackError('RULE_INVALID', `unknown field: ${key}`);
    const node = this.#ruleNode(input.nodeId);
    this.#assertState(node, ['draft', 'active'], 'retired');
    return this.#transition(input, 'retired');
  }

  claim(input) {
    return claimRuleCandidates(input);
  }
}