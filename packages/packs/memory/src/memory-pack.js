// plan: K4a default Memory Pack. Domain lifecycle + review gate over write-gate; no direct SQL writes.
export class MemoryPackError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'MemoryPackError';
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

export const MEMORY_TYPE_ID = 'memory.fact';
export const MEMORY_SCHEMA_VERSION = 1;
export const MEMORY_TYPE_DEFINITION = deepFreeze({
  typeId: MEMORY_TYPE_ID,
  schemaVersion: MEMORY_SCHEMA_VERSION,
  owner: 'memory-pack',
  schema: {
    type: 'object',
    required: ['text'],
    additionalProperties: false,
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 4000 },
      title: { type: 'string', minLength: 1, maxLength: 120 },
      theme: { type: 'string', minLength: 1, maxLength: 120 },
      tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 16 },
      scope: { type: 'string', minLength: 1, maxLength: 160 },
      // M7 S5: memory stores facts and preferences only. Rule directives belong to rule-pack.
      kind: { enum: ['fact', 'preference'] },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      environment: { type: 'string', minLength: 1, maxLength: 160, pattern: '\\S' },
      validFrom: { type: 'string', pattern: ISO_INSTANT_PATTERN },
      validUntil: { type: 'string', pattern: ISO_INSTANT_PATTERN },
    },
  },
  states: ['candidate', 'active', 'contested', 'superseded', 'expired', 'retired', 'rejected'],
  initialState: 'candidate',
  transitions: {
    candidate: ['active', 'rejected', 'retired'],
    active: ['contested', 'superseded', 'expired', 'retired'],
    contested: ['active', 'superseded', 'retired'],
    superseded: ['retired'],
    expired: ['retired'],
    rejected: ['retired'],
  },
});

export const MEMORY_SWITCHES = deepFreeze([
  { id: 'memory.pack', title: '记忆包', owner: 'memory-pack', group: '知识处理/记忆', default: true, effect: { frontend: 'controls.memory.pack', backend: 'memory-pack.enabled' } },
  { id: 'memory.capture', title: '记忆采集', owner: 'memory-pack', group: '知识处理/记忆', default: true, dependsOn: ['memory.pack'], effect: { frontend: 'controls.memory.capture', backend: 'memory-pack.capture' } },
  { id: 'memory.review', title: '记忆复核与转正', owner: 'memory-pack', group: '知识处理/记忆', default: true, dependsOn: ['memory.pack'], effect: { frontend: 'controls.memory.review', backend: 'memory-pack.review' } },
  { id: 'memory.lifecycle', title: '记忆取代、过期与归档', owner: 'memory-pack', group: '知识处理/记忆', default: true, dependsOn: ['memory.pack'], effect: { frontend: 'controls.memory.lifecycle', backend: 'memory-pack.lifecycle' } },
  { id: 'memory.evidence', title: '记忆证据关联', owner: 'memory-pack', group: '知识处理/记忆', default: true, dependsOn: ['memory.pack'], effect: { frontend: 'controls.memory.evidence', backend: 'memory-pack.evidence' } },
  { id: 'memory.feedback', title: '记忆使用反馈', owner: 'memory-pack', group: '知识处理/记忆', default: true, dependsOn: ['memory.pack'], effect: { frontend: 'controls.memory.feedback', backend: 'memory-pack.feedback' } },
]);

const DATA_FIELDS = new Set(['text', 'title', 'theme', 'tags', 'scope', 'kind', 'confidence', 'environment', 'validFrom', 'validUntil']);
const TRANSITION_FIELDS = new Set(['nodeId', 'expectedRevision', 'actor', 'reason', 'reviewer', 'note', 'byNodeId']);
const BATCH_FIELDS = new Set(['items', 'reviewer', 'note', 'actor', 'reason']);
const MAX_BATCH_ITEMS = 50;
const MEMORY_CANDIDATE_KINDS = new Set(['memory', 'memory.fact', 'memory.fact@1']);
// Only an explicit preference auto-activates. Memory does not classify or activate rules.
const MEMORY_ACTIVE_KINDS = new Set(['preference']);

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

function validateMemoryData(data) {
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
  if (hasOwn(data, 'tags')) {
    if (!Array.isArray(data.tags) || data.tags.length > 16) return false;
    for (let index = 0; index < data.tags.length; index += 1) {
      const tag = data.tags[index];
      if (typeof tag !== 'string') return false;
      const length = codePointLength(tag);
      if (length < 1 || length > 40) return false;
    }
  }
  if (hasOwn(data, 'kind') && !['fact', 'preference'].includes(data.kind)) return false;
  if (hasOwn(data, 'confidence')) {
    if (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1) return false;
  }
  if (validityIssue(data) !== null) return false;
  return true;
}

const MEMORY_GATE_POLICY_VERSION = 'memory-gate-v1';

function memoryGateResult(decision, reasons) {
  return deepFreeze({ decision, reasons: [...reasons], policyVersion: MEMORY_GATE_POLICY_VERSION });
}

export class MemoryPack {
  #gate; #schemas; #graph; #governance; #switches; #store;

  constructor({ gate, schemaRegistry, graph, governance, switches, store }) {
    if (!gate || typeof gate.submit !== 'function') throw new MemoryPackError('MEMORY_INVALID', 'MemoryPack needs writeGate');
    if (!schemaRegistry || typeof schemaRegistry.has !== 'function') throw new MemoryPackError('MEMORY_INVALID', 'MemoryPack needs schemaRegistry');
    if (!graph || typeof graph.getNode !== 'function' || typeof graph.listNodes !== 'function') throw new MemoryPackError('MEMORY_INVALID', 'MemoryPack needs gamGraph');
    if (!governance || typeof governance.recordReview !== 'function' || typeof governance.addEvidence !== 'function') throw new MemoryPackError('MEMORY_INVALID', 'MemoryPack needs governance');
    if (!switches || typeof switches.isEnabled !== 'function') throw new MemoryPackError('MEMORY_INVALID', 'MemoryPack needs featureSwitches');
    if (!store || typeof store.transaction !== 'function') throw new MemoryPackError('MEMORY_INVALID', 'MemoryPack needs sqliteStore');
    this.#gate = gate; this.#schemas = schemaRegistry; this.#graph = graph; this.#governance = governance;
    this.#switches = switches; this.#store = store;
    // M2b-2 frozen-period transition shape: a read-only own property on each
    // instance, leaving the public export surface and the K4a prototype table unchanged.
    Object.defineProperties(this, {
      assessGate: {
        value: (candidate) => this.#assessGate(candidate),
        enumerable: false, writable: false, configurable: false,
      },
    });
  }

  #assessGate(input) {
    const candidate = isPlainObject(input) && isPlainObject(input.candidate) ? input.candidate : input;
    if (!isPlainObject(candidate)) return memoryGateResult('reject', ['invalid-candidate']);
    if (candidate.kind !== undefined && candidate.kind !== null) {
      if (typeof candidate.kind !== 'string' || !MEMORY_CANDIDATE_KINDS.has(candidate.kind)) {
        return memoryGateResult('reject', ['wrong-candidate-kind']);
      }
    }
    if (candidate.typeId !== undefined && candidate.typeId !== null && candidate.typeId !== MEMORY_TYPE_ID) {
      return memoryGateResult('reject', ['wrong-candidate-kind']);
    }
    if (typeof candidate.operation !== 'string' || candidate.operation.trim().length === 0) {
      return memoryGateResult('reject', ['invalid-operation']);
    }
    if (!validateMemoryData(candidate.data)) return memoryGateResult('reject', ['invalid-data']);
    // Auto-activation is opt-in. When governance.auto-activate-explicit is off, an otherwise
    // active verdict degrades to dormant (the candidate still exists and is findable).
    const verdict = (decision, reasons) => (decision === 'active' && !this.#autoActivateEnabled()
      ? memoryGateResult('dormant', [...reasons, 'auto-activate-disabled'])
      : memoryGateResult(decision, reasons));
    const operation = candidate.operation.trim().toLowerCase();
    const dataKind = candidate.data.kind;
    if (operation === 'remember' && MEMORY_ACTIVE_KINDS.has(dataKind)) {
      return verdict('active', ['explicit-remember-preference']);
    }
    if (operation === 'correct') {
      const key = typeof candidate.canonicalKey === 'string' ? candidate.canonicalKey.trim() : '';
      const explicit = key.length > 0 && !/^auto:[0-9a-f]{64}$/.test(key);
      return explicit
        ? verdict('active', ['explicit-correct-tool'])
        : memoryGateResult('dormant', ['missing-explicit-canonical-key']);
    }
    if (operation === 'forget') return verdict('active', ['explicit-forget-tool']);
    const reasons = [];
    if (operation !== 'remember') reasons.push('operation-not-remember');
    if (!MEMORY_ACTIVE_KINDS.has(dataKind)) reasons.push('weak-speculation');
    if (reasons.length === 0) reasons.push('weak-speculation');
    return memoryGateResult('dormant', reasons);
  }

  #autoActivateEnabled() {
    try { return this.#switches.isEnabled('governance.auto-activate-explicit') === true; }
    catch { return false; }
  }

  #requireFeature(id) {
    if (!this.#switches.isEnabled(id)) throw new MemoryPackError('MEMORY_FEATURE_DISABLED', `feature switch is off: ${id}`, { switchId: id });
  }

  #memoryNode(nodeId) {
    if (!text(nodeId)) throw new MemoryPackError('MEMORY_INVALID', 'nodeId must be a non-empty string');
    const node = this.#graph.getNode(nodeId);
    if (!node) throw new MemoryPackError('MEMORY_NODE_NOT_FOUND', `memory node not found: ${nodeId}`, { nodeId });
    if (node.typeId !== MEMORY_TYPE_ID || node.schemaVersion !== MEMORY_SCHEMA_VERSION) {
      throw new MemoryPackError('MEMORY_WRONG_TYPE', `node is not ${MEMORY_TYPE_ID}@${MEMORY_SCHEMA_VERSION}: ${nodeId}`, { nodeId, typeId: node.typeId, schemaVersion: node.schemaVersion });
    }
    return node;
  }

  #assertAllowed(node, toState) {
    const allowed = MEMORY_TYPE_DEFINITION.transitions[node.state] ?? [];
    if (!allowed.includes(toState)) throw new MemoryPackError('MEMORY_STATE_INVALID', `${node.state} -> ${toState} is not allowed for memory`, { from: node.state, to: toState });
  }

  #assertState(node, states, toState) {
    if (!states.includes(node.state)) throw new MemoryPackError('MEMORY_STATE_INVALID', `${node.state} cannot become ${toState} through this operation`, { from: node.state, to: toState });
    this.#assertAllowed(node, toState);
  }

  #transition(input, toState) {
    return this.#gate.submit({
      kind: 'node.transition', nodeId: input.nodeId, expectedRevision: input.expectedRevision, toState,
      actor: input.actor ?? 'memory-pack', reason: input.reason ?? null,
    });
  }

  #reviewThenTransition(input, toState, decision, states) {
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!TRANSITION_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown field: ${key}`);
    const node = this.#memoryNode(input.nodeId);
    this.#assertState(node, states, toState);
    if (!text(input.reviewer)) throw new MemoryPackError('MEMORY_REVIEW_REQUIRED', 'reviewer must be a non-empty string');
    return this.#store.transaction(() => {
      this.#governance.recordReview({ nodeId: node.id, decision, reviewer: input.reviewer, note: input.note });
      return this.#transition(input, toState);
    });
  }

  capture(input) {
    this.#requireFeature('memory.capture');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'capture input must be an object');
    input = { ...input };
    const data = {};
    for (const key of Object.keys(input)) {
      if (key === 'actor' || key === 'reason') continue;
      if (!DATA_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown capture field: ${key}`);
      if (input[key] !== undefined) data[key] = input[key];
    }
    const invalidValidity = validityIssue(data);
    if (invalidValidity !== null) throw new MemoryPackError('MEMORY_INVALID', invalidValidity);
    return this.#gate.submit({
      kind: 'node.create', typeId: MEMORY_TYPE_ID, schemaVersion: MEMORY_SCHEMA_VERSION, data,
      actor: input.actor ?? 'memory-pack', reason: input.reason ?? null,
    });
  }

  get(nodeId) { return this.#memoryNode(nodeId); }

  list(options = {}) {
    if (!isPlainObject(options)) throw new MemoryPackError('MEMORY_INVALID', 'list options must be an object');
    const { state, theme, kind, limit } = options;
    for (const [field, value] of [['state', state], ['theme', theme], ['kind', kind]]) {
      if (value !== undefined && !text(value)) throw new MemoryPackError('MEMORY_INVALID', `${field} filter must be a non-empty string`);
    }
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new MemoryPackError('MEMORY_INVALID', 'limit must be a positive integer');
    let nodes = this.#graph.listNodes({ typeId: MEMORY_TYPE_ID, state })
      .filter((node) => node.schemaVersion === MEMORY_SCHEMA_VERSION);
    if (theme !== undefined) nodes = nodes.filter((node) => node.data.theme === theme);
    if (kind !== undefined) nodes = nodes.filter((node) => node.data.kind === kind);
    return limit === undefined ? nodes : nodes.slice(0, limit);
  }

  promote(input) {
    this.#requireFeature('memory.review');
    return this.#reviewThenTransition(input, 'active', 'approve', ['candidate']);
  }

  approveBatch(input) {
    // Same permission and review/write-gate path as promote(): memory.review must be on, a
    // reviewer is required, and every approved item records a governance review then transitions
    // through write-gate in one per-item transaction. Items are isolated so one failure never
    // rolls back another; already-active entries are reported as already_processed (idempotent).
    this.#requireFeature('memory.review');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'approveBatch input must be an object');
    for (const key of Object.keys(input)) if (!BATCH_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown field: ${key}`);
    if (!text(input.reviewer)) throw new MemoryPackError('MEMORY_REVIEW_REQUIRED', 'reviewer must be a non-empty string');
    if (input.note !== undefined && typeof input.note !== 'string') throw new MemoryPackError('MEMORY_INVALID', 'note must be a string when present');
    if (!Array.isArray(input.items) || input.items.length < 1 || input.items.length > MAX_BATCH_ITEMS) {
      throw new MemoryPackError('MEMORY_INVALID', `items must be an array of 1..${MAX_BATCH_ITEMS} entries`, { max: MAX_BATCH_ITEMS, count: Array.isArray(input.items) ? input.items.length : null });
    }
    const items = [];
    const seen = new Set();
    for (const item of input.items) {
      if (!isPlainObject(item)) throw new MemoryPackError('MEMORY_INVALID', 'each item must be an object');
      for (const key of Object.keys(item)) if (key !== 'nodeId' && key !== 'expectedRevision') throw new MemoryPackError('MEMORY_INVALID', `unknown item field: ${key}`);
      if (!text(item.nodeId)) throw new MemoryPackError('MEMORY_INVALID', 'item nodeId must be a non-empty string');
      if (!Number.isSafeInteger(item.expectedRevision) || item.expectedRevision < 1) throw new MemoryPackError('MEMORY_INVALID', 'item expectedRevision must be a positive integer');
      if (seen.has(item.nodeId)) throw new MemoryPackError('MEMORY_INVALID', `duplicate item nodeId: ${item.nodeId}`);
      seen.add(item.nodeId);
      items.push({ nodeId: item.nodeId, expectedRevision: item.expectedRevision });
    }
    const results = [];
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      try {
        const node = this.#memoryNode(item.nodeId);
        if (node.state === 'active') {
          results.push({ index, nodeId: node.id, ok: true, status: 'already_processed', alreadyProcessed: true, state: node.state, revision: node.revision });
          continue;
        }
        this.#assertState(node, ['candidate'], 'active');
        const updated = this.promote({
          nodeId: item.nodeId, expectedRevision: item.expectedRevision, reviewer: input.reviewer,
          ...(input.note !== undefined ? { note: input.note } : {}),
          ...(input.actor !== undefined ? { actor: input.actor } : {}),
          ...(input.reason !== undefined ? { reason: input.reason } : {}),
        });
        results.push({ index, nodeId: node.id, ok: true, status: 'approved', state: updated.state, revision: updated.revision });
      } catch (error) {
        results.push({
          index, nodeId: item.nodeId, ok: false, status: 'failed',
          code: error && typeof error.code === 'string' ? error.code : 'MEMORY_BATCH_FAILED',
          message: error && typeof error.message === 'string' ? error.message.slice(0, 240) : 'memory batch item failed',
        });
      }
    }
    const approved = results.filter((entry) => entry.ok && entry.status === 'approved').length;
    const alreadyProcessed = results.filter((entry) => entry.ok && entry.alreadyProcessed === true).length;
    const failed = results.length - approved - alreadyProcessed;
    return {
      ok: failed === 0, partial: approved + alreadyProcessed > 0 && failed > 0, action: 'memory.approve-batch',
      reviewer: input.reviewer,
      summary: { requested: items.length, approved, alreadyProcessed, failed },
      results,
    };
  }

  reject(input) {
    this.#requireFeature('memory.review');
    return this.#reviewThenTransition(input, 'rejected', 'reject', ['candidate']);
  }

  resolveContest(input) {
    this.#requireFeature('memory.review');
    return this.#reviewThenTransition(input, 'active', 'approve', ['contested']);
  }

  contest(input) {
    this.#requireFeature('memory.review');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!TRANSITION_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown field: ${key}`);
    const node = this.#memoryNode(input.nodeId);
    this.#assertState(node, ['active'], 'contested');
    return this.#transition(input, 'contested');
  }

  supersede(input) {
    this.#requireFeature('memory.lifecycle');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!TRANSITION_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown field: ${key}`);
    if (!text(input.byNodeId)) throw new MemoryPackError('MEMORY_INVALID', 'byNodeId must be a non-empty string');
    const node = this.#memoryNode(input.nodeId);
    this.#assertState(node, ['active', 'contested'], 'superseded');
    const replacement = this.#memoryNode(input.byNodeId);
    if (replacement.id === node.id) throw new MemoryPackError('MEMORY_INVALID', 'a memory cannot supersede itself');
    return this.#store.transaction(() => {
      const transitioned = this.#transition(input, 'superseded');
      this.#gate.submit({ kind: 'edge.create', fromId: node.id, relation: 'superseded-by', toId: replacement.id, actor: input.actor ?? 'memory-pack' });
      return transitioned;
    });
  }

  expire(input) {
    this.#requireFeature('memory.lifecycle');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!TRANSITION_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown field: ${key}`);
    const node = this.#memoryNode(input.nodeId);
    this.#assertState(node, ['active'], 'expired');
    return this.#transition(input, 'expired');
  }

  retire(input) {
    this.#requireFeature('memory.lifecycle');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    for (const key of Object.keys(input)) if (!TRANSITION_FIELDS.has(key)) throw new MemoryPackError('MEMORY_INVALID', `unknown field: ${key}`);
    const node = this.#memoryNode(input.nodeId);
    this.#assertState(node, ['candidate', 'active', 'contested', 'superseded', 'expired', 'rejected'], 'retired');
    return this.#transition(input, 'retired');
  }

  attachEvidence(input) {
    this.#requireFeature('memory.evidence');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    this.#memoryNode(input.nodeId);
    return this.#governance.addEvidence({
      nodeId: input.nodeId, sourceId: input.sourceId, stance: input.stance, independenceKey: input.independenceKey,
      excerpt: input.excerpt, actor: input.actor, id: input.id,
    });
  }

  recordFeedback(input) {
    this.#requireFeature('memory.feedback');
    if (!isPlainObject(input)) throw new MemoryPackError('MEMORY_INVALID', 'input must be an object');
    input = { ...input };
    this.#memoryNode(input.nodeId);
    return this.#governance.recordFeedback({
      nodeId: input.nodeId, outcome: input.outcome, actor: input.actor, note: input.note, id: input.id,
    });
  }
}
