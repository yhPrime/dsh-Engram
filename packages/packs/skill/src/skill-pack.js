// plan: K4c default Skill Pack. Self-managed skill revisions live in GAM metadata plus immutable
// content/skills/<skillId>/<revHash>/ files; draft never becomes active automatically.
import { randomUUID } from 'node:crypto';
import { SkillPackError } from './errors.js';
export { SkillPackError } from './errors.js';
import { SkillContentStore, buildManifest, revHashOf, sha256Bytes, validateSkillFile } from './skill-content.js';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }

export const SKILL_TYPE_ID = 'skill.entry';
export const SKILL_SCHEMA_VERSION = 1;
export const SKILL_TYPE_DEFINITION = deepFreeze({
  typeId: SKILL_TYPE_ID,
  schemaVersion: SKILL_SCHEMA_VERSION,
  owner: 'skill-pack',
  schema: {
    type: 'object',
    required: ['name', 'description', 'revHash', 'files'],
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 80 },
      description: { type: 'string', minLength: 1, maxLength: 500 },
      whenToUse: { type: 'string', minLength: 1, maxLength: 1000 },
      tags: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 40 }, maxItems: 16 },
      disableModelInvocation: { type: 'boolean' },
      userInvocable: { type: 'boolean' },
      revHash: { type: 'string', pattern: '^[0-9a-f]{64}$' },
      files: {
        type: 'array', minItems: 1, maxItems: 64,
        items: {
          type: 'object', required: ['path', 'sha256', 'size'], additionalProperties: false,
          properties: {
            path: { type: 'string', minLength: 1, maxLength: 200 },
            sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' },
            size: { type: 'integer', minimum: 0 },
          },
        },
      },
    },
  },
  states: ['draft', 'active', 'deprecated', 'retired'],
  initialState: 'draft',
  transitions: {
    draft: ['active', 'retired'],
    active: ['draft', 'deprecated', 'retired'],
    deprecated: ['draft', 'retired'],
    retired: ['draft'],
  },
});

export const SKILL_SWITCHES = deepFreeze([
  { id: 'skill.pack', title: 'Skill pack', owner: 'skill-pack', default: true, effect: { frontend: 'controls.skill.pack', backend: 'skill-pack.enabled' } },
  { id: 'skill.draft', title: 'Skill draft and edit', owner: 'skill-pack', default: true, dependsOn: ['skill.pack'], effect: { frontend: 'controls.skill.draft', backend: 'skill-pack.draft' } },
  { id: 'skill.activate', title: 'Skill activation', owner: 'skill-pack', default: true, dependsOn: ['skill.pack'], effect: { frontend: 'controls.skill.activate', backend: 'skill-pack.activate' } },
  { id: 'skill.lifecycle', title: 'Skill deprecate, retire and restore', owner: 'skill-pack', default: true, dependsOn: ['skill.pack'], effect: { frontend: 'controls.skill.lifecycle', backend: 'skill-pack.lifecycle' } },
]);

const CONTENT_FIELDS = new Set(['name', 'description', 'whenToUse', 'tags', 'disableModelInvocation', 'userInvocable', 'body', 'scripts']);
const COMMON_FIELDS = new Set(['actor', 'reason']);
const MOVE_FIELDS = new Set(['nodeId', 'expectedRevision', 'actor', 'reason']);
const REVIEW_FIELDS = new Set(['nodeId', 'expectedRevision', 'reviewer', 'note', 'actor', 'reason']);

function renderSkillMarkdown(c) {
  const lines = ['---', 'name: ' + JSON.stringify(c.name), 'description: ' + JSON.stringify(c.description)];
  if (c.whenToUse !== undefined) lines.push('whenToUse: ' + JSON.stringify(c.whenToUse));
  if (c.tags !== undefined) lines.push('tags: ' + JSON.stringify(c.tags));
  if (c.disableModelInvocation !== undefined) lines.push('disable-model-invocation: ' + String(c.disableModelInvocation));
  if (c.userInvocable !== undefined) lines.push('user-invocable: ' + String(c.userInvocable));
  lines.push('---', '');
  const body = c.body.endsWith('\n') ? c.body : c.body + '\n';
  return lines.join('\n') + '\n' + body;
}

export class SkillPack {
  #gate; #schemas; #graph; #governance; #switches; #store; #content;

  constructor({ gate, schemaRegistry, graph, governance, switches, store, contentFs, dataRoot }) {
    if (!gate || typeof gate.submit !== 'function') throw new SkillPackError('SKILL_INVALID', 'SkillPack needs writeGate');
    if (!schemaRegistry || typeof schemaRegistry.has !== 'function') throw new SkillPackError('SKILL_INVALID', 'SkillPack needs schemaRegistry');
    if (!graph || typeof graph.getNode !== 'function' || typeof graph.listNodes !== 'function' || typeof graph.listRevisions !== 'function') throw new SkillPackError('SKILL_INVALID', 'SkillPack needs gamGraph');
    if (!governance || typeof governance.recordReview !== 'function') throw new SkillPackError('SKILL_INVALID', 'SkillPack needs governance');
    if (!switches || typeof switches.isEnabled !== 'function') throw new SkillPackError('SKILL_INVALID', 'SkillPack needs featureSwitches');
    if (!store || typeof store.transaction !== 'function') throw new SkillPackError('SKILL_INVALID', 'SkillPack needs sqliteStore');
    const root = dataRoot ?? (contentFs && contentFs.dataRoot);
    if (typeof root !== 'string' || root.trim().length === 0) throw new SkillPackError('SKILL_INVALID', 'SkillPack needs dataRoot or contentFs');
    this.#gate = gate; this.#schemas = schemaRegistry; this.#graph = graph; this.#governance = governance;
    this.#switches = switches; this.#store = store;
    this.#content = new SkillContentStore({ dataRoot: root });
  }

  #requireFeature(id) {
    if (!this.#switches.isEnabled(id)) throw new SkillPackError('SKILL_FEATURE_DISABLED', 'feature switch is off: ' + id, { switchId: id });
  }
  #skillNode(nodeId) {
    if (!text(nodeId)) throw new SkillPackError('SKILL_INVALID', 'nodeId must be a non-empty string');
    const node = this.#graph.getNode(nodeId);
    if (!node) throw new SkillPackError('SKILL_NODE_NOT_FOUND', 'skill node not found: ' + nodeId, { nodeId });
    if (node.typeId !== SKILL_TYPE_ID || node.schemaVersion !== SKILL_SCHEMA_VERSION) throw new SkillPackError('SKILL_WRONG_TYPE', 'node is not a skill.entry@1: ' + nodeId, { nodeId });
    return node;
  }
  #assertAllowed(node, toState) {
    const allowed = SKILL_TYPE_DEFINITION.transitions[node.state] ?? [];
    if (!allowed.includes(toState)) throw new SkillPackError('SKILL_STATE_INVALID', node.state + ' -> ' + toState + ' is not allowed for skill', { from: node.state, to: toState });
  }
  #assertState(node, states, toState) {
    if (!states.includes(node.state)) throw new SkillPackError('SKILL_STATE_INVALID', node.state + ' cannot become ' + toState + ' through this operation', { from: node.state, to: toState });
    this.#assertAllowed(node, toState);
  }

  #buildVersion(c, inheritedFiles = null) {
    if (!text(c.name)) throw new SkillPackError('SKILL_INVALID', 'name must be a non-empty string');
    if (typeof c.description !== 'string' || c.description.trim().length === 0) throw new SkillPackError('SKILL_INVALID', 'description must be a non-empty string');
    if (c.whenToUse !== undefined && (typeof c.whenToUse !== 'string' || c.whenToUse.trim().length === 0)) throw new SkillPackError('SKILL_INVALID', 'whenToUse must be a non-empty string when present');
    if (c.tags !== undefined && (!Array.isArray(c.tags) || c.tags.some((tag) => typeof tag !== 'string' || tag.trim().length === 0))) throw new SkillPackError('SKILL_INVALID', 'tags must be an array of non-empty strings');
    for (const field of ['disableModelInvocation', 'userInvocable']) if (c[field] !== undefined && typeof c[field] !== 'boolean') throw new SkillPackError('SKILL_INVALID', field + ' must be a boolean');
    if (typeof c.body !== 'string' || c.body.length === 0) throw new SkillPackError('SKILL_INVALID', 'body must be a non-empty string');
    if (c.scripts !== undefined && !Array.isArray(c.scripts)) throw new SkillPackError('SKILL_INVALID', 'scripts must be an array');
    const entries = [{ path: 'SKILL.md', bytes: Buffer.from(renderSkillMarkdown(c), 'utf8') }];
    if (c.scripts === undefined && inheritedFiles !== null) {
      // Omission preserves the current revision's non-document files byte-for-byte (P0-1).
      for (const file of inheritedFiles) { validateSkillFile(file.path); entries.push({ path: file.path, bytes: file.bytes }); }
    } else {
      for (const script of c.scripts ?? []) {
        if (!isPlainObject(script) || Object.keys(script).some((key) => key !== 'path' && key !== 'content')) throw new SkillPackError('SKILL_INVALID', 'each script must be {path, content}');
        if (!text(script.path) || !script.path.startsWith('scripts/')) throw new SkillPackError('SKILL_INVALID', 'script path must start with scripts/');
        validateSkillFile(script.path);
        if (typeof script.content !== 'string') throw new SkillPackError('SKILL_INVALID', 'script content must be a string');
        entries.push({ path: script.path, bytes: Buffer.from(script.content, 'utf8') });
      }
    }
    const manifest = buildManifest(entries);
    const revHash = revHashOf(manifest);
    const data = { name: c.name, description: c.description, revHash, files: manifest };
    if (c.whenToUse !== undefined) data.whenToUse = c.whenToUse;
    if (c.tags !== undefined) data.tags = c.tags;
    if (c.disableModelInvocation !== undefined) data.disableModelInvocation = c.disableModelInvocation;
    if (c.userInvocable !== undefined) data.userInvocable = c.userInvocable;
    const issues = this.#schemas.validate(data, SKILL_TYPE_ID, SKILL_SCHEMA_VERSION);
    if (issues.length > 0) throw new SkillPackError('SKILL_INVALID', 'skill metadata failed validation', { issues });
    return { data, entries };
  }

  #verifyEntry(node, entry) {
    const bytes = this.#content.readFile(node.id, node.data.revHash, entry.path);
    if (sha256Bytes(bytes) !== entry.sha256 || bytes.length !== entry.size) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content mismatch: ' + entry.path);
    return bytes;
  }
  #verifyAll(node) { for (const entry of node.data.files) this.#verifyEntry(node, entry); }
  #preservedFiles(node) {
    return node.data.files.filter((entry) => entry.path !== 'SKILL.md').map((entry) => ({ path: entry.path, bytes: this.#verifyEntry(node, entry) }));
  }

  draft(input) {
    this.#requireFeature('skill.draft');
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'draft input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!CONTENT_FIELDS.has(key) && !COMMON_FIELDS.has(key)) throw new SkillPackError('SKILL_INVALID', 'unknown draft field: ' + key);
    const { data, entries } = this.#buildVersion(c);
    const skillId = randomUUID();
    const written = this.#content.writeVersion({ skillId, revHash: data.revHash, files: entries });
    try {
      return this.#gate.submit({ kind: 'node.create', id: skillId, typeId: SKILL_TYPE_ID, schemaVersion: SKILL_SCHEMA_VERSION, data, actor: c.actor ?? 'skill-pack', reason: c.reason ?? null });
    } catch (error) {
      if (written.created) { try { this.#content.removeVersion(skillId, data.revHash); } catch {} }
      throw error;
    }
  }

  revise(input) {
    this.#requireFeature('skill.draft');
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'revise input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!CONTENT_FIELDS.has(key) && !MOVE_FIELDS.has(key)) throw new SkillPackError('SKILL_INVALID', 'unknown revise field: ' + key);
    const current = this.#skillNode(c.nodeId);
    if (current.state === 'retired') throw new SkillPackError('SKILL_STATE_INVALID', 'retired skill must be restored before editing');
    if (current.state !== 'draft') this.#assertAllowed(current, 'draft');
    const inherited = c.scripts === undefined ? this.#preservedFiles(current) : null;
    const { data, entries } = this.#buildVersion(c, inherited);
    const written = this.#content.writeVersion({ skillId: current.id, revHash: data.revHash, files: entries });
    try {
      return this.#store.transaction(() => {
        let node = this.#gate.submit({ kind: 'node.revise', nodeId: current.id, expectedRevision: c.expectedRevision, data, actor: c.actor ?? 'skill-pack', reason: c.reason ?? null });
        if (current.state !== 'draft') node = this.#gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: node.revision, toState: 'draft', actor: c.actor ?? 'skill-pack', reason: c.reason ?? 'edited skill' });
        return node;
      });
    } catch (error) {
      if (written.created) { try { this.#content.removeVersion(current.id, data.revHash); } catch {} }
      throw error;
    }
  }

  activate(input) {
    this.#requireFeature('skill.activate');
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!REVIEW_FIELDS.has(key)) throw new SkillPackError('SKILL_INVALID', 'unknown field: ' + key);
    if (!text(c.reviewer)) throw new SkillPackError('SKILL_REVIEW_REQUIRED', 'reviewer must be a non-empty string');
    return this.#store.transaction(() => {
      const node = this.#skillNode(c.nodeId);
      this.#assertState(node, ['draft'], 'active');
      this.#verifyAll(node);
      this.#governance.recordReview({ nodeId: node.id, decision: 'approve', reviewer: c.reviewer, note: c.note });
      return this.#gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: c.expectedRevision, toState: 'active', actor: c.actor ?? 'skill-pack', reason: c.reason ?? null });
    });
  }

  #move(input, toState, states) {
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!MOVE_FIELDS.has(key)) throw new SkillPackError('SKILL_INVALID', 'unknown field: ' + key);
    const node = this.#skillNode(c.nodeId);
    this.#assertState(node, states, toState);
    return this.#gate.submit({ kind: 'node.transition', nodeId: node.id, expectedRevision: c.expectedRevision, toState, actor: c.actor ?? 'skill-pack', reason: c.reason ?? null });
  }

  deprecate(input) { this.#requireFeature('skill.lifecycle'); return this.#move(input, 'deprecated', ['active']); }
  retire(input) { this.#requireFeature('skill.lifecycle'); return this.#move(input, 'retired', ['draft', 'active', 'deprecated']); }
  restore(input) { this.#requireFeature('skill.lifecycle'); return this.#move(input, 'draft', ['retired']); }

  get(nodeId) { return this.#skillNode(nodeId); }

  list(options = {}) {
    if (!isPlainObject(options)) throw new SkillPackError('SKILL_INVALID', 'list options must be an object');
    const { state, tag, limit } = options;
    for (const [field, value] of [['state', state], ['tag', tag]]) if (value !== undefined && !text(value)) throw new SkillPackError('SKILL_INVALID', field + ' filter must be a non-empty string');
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new SkillPackError('SKILL_INVALID', 'limit must be a positive integer');
    let nodes = this.#graph.listNodes({ typeId: SKILL_TYPE_ID, state }).filter((node) => node.schemaVersion === SKILL_SCHEMA_VERSION);
    if (tag !== undefined) nodes = nodes.filter((node) => Array.isArray(node.data.tags) && node.data.tags.includes(tag));
    return limit === undefined ? nodes : nodes.slice(0, limit);
  }

  read(input) {
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'read input must be an object');
    const c = { ...input };
    const node = this.#skillNode(c.nodeId);
    const filePath = c.path ?? 'SKILL.md';
    if (typeof filePath !== 'string') throw new SkillPackError('SKILL_INVALID', 'path must be a string');
    const entry = Array.isArray(node.data.files) ? node.data.files.find((file) => file.path === filePath) : undefined;
    if (!entry) throw new SkillPackError('SKILL_FILE_NOT_FOUND', 'skill file is not in the manifest: ' + filePath);
    const bytes = this.#verifyEntry(node, entry);
    return { path: filePath, content: bytes.toString('utf8'), sha256: entry.sha256, size: entry.size, revHash: node.data.revHash };
  }

  listFiles(nodeId) {
    const node = this.#skillNode(nodeId);
    return node.data.files.map((entry) => ({ ...entry }));
  }

  history(nodeId) {
    const node = this.#skillNode(nodeId);
    return this.#graph.listRevisions(node.id).map((rev) => ({ revision: rev.revision, state: rev.state, revHash: rev.data.revHash, actor: rev.actor, reason: rev.reason, createdAt: rev.createdAt }));
  }
}
