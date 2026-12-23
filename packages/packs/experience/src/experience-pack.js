// plan: K4b default Experience Pack.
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
]);

const DATA_FIELDS = new Set(['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence']);
const MOVE_FIELDS = new Set(['nodeId', 'expectedRevision', 'actor', 'reason']);
const EQUIVALENT_OUTCOMES = new Set(['helped', 'hurt']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }

export class ExperiencePack {
  #gate; #schemas; #graph; #governance; #switches; #store;

  constructor({ gate, schemaRegistry, graph, governance, switches, store }) {
    if (!gate || typeof gate.submit !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs writeGate');
    if (!schemaRegistry || typeof schemaRegistry.has !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs schemaRegistry');
    if (!graph || typeof graph.getNode !== 'function' || typeof graph.listNodes !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs gamGraph');
    if (!governance || typeof governance.listEvidence !== 'function' || typeof governance.listFeedback !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs governance');
    if (!switches || typeof switches.isEnabled !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs featureSwitches');
    if (!store || typeof store.transaction !== 'function') throw new ExperiencePackError('EXPERIENCE_INVALID', 'ExperiencePack needs sqliteStore');
    this.#gate = gate; this.#schemas = schemaRegistry; this.#graph = graph; this.#governance = governance;
    this.#switches = switches; this.#store = store;
  }

  #requireFeature(id) {
    if (!this.#switches.isEnabled(id)) throw new ExperiencePackError('EXPERIENCE_FEATURE_DISABLED', 'feature switch is off: ' + id, { switchId: id });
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
    return this.#governance.addEvidence({ nodeId: node.id, sourceId: c.sourceId, stance: c.stance, independenceKey: c.independenceKey, excerpt: c.excerpt, actor: c.actor, id: c.id });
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
    return this.#store.transaction(() => {
      const node = this.#experienceNode(c.nodeId);
      const feedback = this.#governance.recordFeedback({ nodeId: node.id, outcome: c.outcome, actor: c.actor, note: c.note });
      let updated = node;
      if (node.state === 'active' && c.outcome === 'hurt' && this.#switches.isEnabled('experience.lifecycle')) {
        updated = this.#transition({ nodeId: node.id, expectedRevision: node.revision, actor: c.actor ?? 'experience-pack', reason: c.reason ?? 'feedback: hurt' }, 'weakened');
      }
      return { feedback, node: updated };
    });
  }
}
