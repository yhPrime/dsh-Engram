// plan: K4c default Skill Pack. Self-managed skill revisions live in GAM metadata plus immutable
// content/skills/<skillId>/<revHash>/ files; draft never becomes active automatically.
import { randomUUID } from 'node:crypto';
import { SkillPackError } from './errors.js';
export { SkillPackError } from './errors.js';
import { SkillContentStore, buildManifest, revHashOf, sha256Bytes, validateSkillFile, skillFileRole, SKILL_TEXT_MAX_BYTES } from './skill-content.js';
import { parseSkillMarkdown } from './skill-markdown.js';
import { assessSkillGate } from './skill-gate.js';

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

export const SKILL_IMPORT_MAX_BYTES = 40 * 1024;
const IMPORT_FIELDS = new Set(['filename', 'contentBase64']);
function importDiagnostic(severity, code, message, extra = {}) { return { severity, code, message, ...extra }; }
function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) { const next = value.charCodeAt(i + 1); if (!(next >= 0xDC00 && next <= 0xDFFF)) return true; i += 1; }
    else if (code >= 0xDC00 && code <= 0xDFFF) return true;
  }
  return false;
}
const BINARY_NAME = /\.(?:png|jpe?g|gif|webp|ico|pdf|zip|gz|tar|7z|rar|exe|dll|so|dylib|wasm|mp3|mp4|wav|webm|mov|woff2?|ttf|otf)$/i;
function looksBinary(filePath, content) {
  if (BINARY_NAME.test(filePath)) return true;
  let suspicious = 0;
  for (const ch of content) { const code = ch.codePointAt(0); if (code === 0) return true; if (code < 32 && code !== 9 && code !== 10 && code !== 11 && code !== 12 && code !== 13) suspicious += 1; }
  return suspicious > Math.max(1, content.length * 0.02);
}
function importFilename(value) {
  if (typeof value !== 'string') return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 120 || !/\.md$/i.test(trimmed) || /[\\/:\u0000-\u001f\u007f]/.test(trimmed) || trimmed.includes('..') || /^[A-Za-z]:/.test(trimmed)) return { ok: false };
  return { ok: true, filename: trimmed };
}
function strictBase64(value) {
  if (typeof value !== 'string') return null;
  if (value.length % 4 !== 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return null;
  try { const bytes = Buffer.from(value, 'base64'); if (bytes.toString('base64') !== value) return null; return bytes; } catch { return null; }
}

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
  { id: 'skill.external', title: 'External skills', owner: 'skill-pack', default: true, dependsOn: ['skill.pack'], effect: { frontend: 'controls.skill.external', backend: 'skill-pack.external' } },
  { id: 'skill.external.overlay', title: 'External skill overlays', owner: 'skill-pack', default: true, dependsOn: ['skill.external'], effect: { frontend: 'controls.skill.external.overlay', backend: 'skill-pack.external.overlay' } },
  { id: 'skill.external.fork', title: 'Fork external skills', owner: 'skill-pack', default: true, dependsOn: ['skill.external', 'skill.draft'], effect: { frontend: 'controls.skill.external.fork', backend: 'skill-pack.external.fork' } },
  { id: 'skill.import', title: 'Import SKILL.md as draft', owner: 'skill-pack', default: true, dependsOn: ['skill.draft'], effect: { frontend: 'controls.skill.import', backend: 'skill-pack.import' } },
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
    // S4-1 read-only gate port. Kept as an own non-enumerable property until a later
    // versioned contract migration: the 13-method prototype/public export surface stays frozen.
    Object.defineProperties(this, {
      assessGate: {
        value: (context) => assessSkillGate(context, { typeId: SKILL_TYPE_ID, schemaVersion: SKILL_SCHEMA_VERSION, graph: this.#graph, schemas: this.#schemas, content: this.#content }),
        enumerable: false, writable: false, configurable: false,
      },
    });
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

  importDraft(input, context) {
    this.#requireFeature('skill.import');
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'import input must be an object');
    for (const key of Object.keys(input)) if (!IMPORT_FIELDS.has(key)) throw new SkillPackError('SKILL_INVALID', 'unknown import field: ' + key);
    const diagnostics = [];
    const filenameCheck = importFilename(input.filename);
    if (!filenameCheck.ok) diagnostics.push(importDiagnostic('error', 'SKILL_IMPORT_FILENAME_INVALID', 'filename must be a safe basename ending in .md (1..120 characters)', { field: 'filename' }));
    const bytes = strictBase64(input.contentBase64);
    if (bytes === null) diagnostics.push(importDiagnostic('error', 'SKILL_IMPORT_BASE64_INVALID', 'contentBase64 must be canonical base64', { field: 'contentBase64' }));
    if (bytes !== null && bytes.length > SKILL_IMPORT_MAX_BYTES) {
      throw new SkillPackError('SKILL_IMPORT_TOO_LARGE', 'SKILL.md exceeds ' + SKILL_IMPORT_MAX_BYTES + ' bytes', { diagnostics: [importDiagnostic('error', 'SKILL_IMPORT_TOO_LARGE', 'decoded content is ' + bytes.length + ' bytes; the limit is ' + SKILL_IMPORT_MAX_BYTES + ' bytes', { field: 'contentBase64' })] });
    }
    if (diagnostics.length > 0) throw new SkillPackError('SKILL_IMPORT_INVALID', 'SKILL.md import is invalid', { diagnostics });
    if (bytes.length === 0) throw new SkillPackError('SKILL_IMPORT_INVALID', 'SKILL.md is empty', { diagnostics: [importDiagnostic('error', 'SKILL_IMPORT_EMPTY_FILE', 'SKILL.md is empty', { field: 'content' })] });
    let sourceText;
    try { sourceText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new SkillPackError('SKILL_IMPORT_INVALID', 'SKILL.md is not valid UTF-8 text', { diagnostics: [importDiagnostic('error', 'SKILL_IMPORT_NOT_TEXT', 'content must be valid UTF-8 text', { field: 'contentBase64' })] }); }
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(sourceText) || hasLoneSurrogate(sourceText)) throw new SkillPackError('SKILL_IMPORT_INVALID', 'SKILL.md contains control characters or invalid text', { diagnostics: [importDiagnostic('error', 'SKILL_IMPORT_NOT_TEXT', 'content must not contain NUL, C0/C1 control characters or unpaired surrogates', { field: 'contentBase64' })] });
    const parsed = parseSkillMarkdown(sourceText);
    const combined = [...parsed.diagnostics];
    for (const unknown of parsed.unknownFields || []) combined.push(importDiagnostic('warning', 'SKILL_IMPORT_IGNORED_FIELD', 'unknown frontmatter field was ignored: ' + unknown.key, { field: unknown.key, line: unknown.line }));
    if (parsed.value && parsed.value.metadata !== undefined) combined.push(importDiagnostic('error', 'SKILL_IMPORT_UNSUPPORTED_FIELD', 'metadata cannot be stored by a self-managed skill', { field: 'metadata', ...(parsed.fieldLines && parsed.fieldLines.metadata ? { line: parsed.fieldLines.metadata } : {}) }));
    if (parsed.ok && parsed.body.trim().length === 0) combined.push(importDiagnostic('error', 'SKILL_IMPORT_BODY_REQUIRED', 'the skill document body must not be empty', { field: 'body' }));
    if (combined.some((entry) => entry.severity === 'error')) throw new SkillPackError('SKILL_IMPORT_INVALID', 'SKILL.md import is invalid', { diagnostics: combined });
    const value = parsed.value;
    const content = { name: value.name, description: value.description, body: parsed.body };
    if (value.whenToUse !== undefined) content.whenToUse = value.whenToUse;
    if (value.tags !== undefined) content.tags = value.tags;
    if (value.disableModelInvocation !== undefined) content.disableModelInvocation = value.disableModelInvocation;
    if (value.userInvocable !== undefined) content.userInvocable = value.userInvocable;
    let data; let entries;
    try { ({ data, entries } = this.#buildVersion(content)); }
    catch (error) {
      // Parser validation should catch every invalid metadata shape; keep any remaining domain SKILL_INVALID typed as a 422 import diagnostic rather than leaking it as a 500.
      if (error instanceof SkillPackError && error.code === 'SKILL_INVALID') throw new SkillPackError('SKILL_IMPORT_INVALID', 'SKILL.md import is invalid', { diagnostics: [importDiagnostic('error', 'SKILL_FIELD_INVALID', typeof error.message === 'string' && error.message.length > 0 ? error.message : 'skill metadata failed validation', { field: 'frontmatter' })] });
      throw error;
    }
    const existingNodes = this.#graph.listNodes({ typeId: SKILL_TYPE_ID }).filter((node) => node.schemaVersion === SKILL_SCHEMA_VERSION);
    const duplicate = existingNodes.find((node) => node.data && node.data.revHash === data.revHash);
    if (duplicate) throw new SkillPackError('SKILL_IMPORT_DUPLICATE', 'the same normalized skill content already exists', { existing: { id: duplicate.id, name: duplicate.data.name ?? null, state: duplicate.state, revision: duplicate.revision } });
    const sameNameIds = existingNodes.filter((node) => node.data && typeof node.data.name === 'string' && node.data.name.trim().toLowerCase() === value.name.trim().toLowerCase()).map((node) => node.id).sort();
    if (sameNameIds.length > 0) combined.push(importDiagnostic('warning', 'SKILL_IMPORT_NAME_CONFLICT', sameNameIds.length + ' existing skill(s) share this name; nothing was overwritten', { field: 'name', sameNameIds }));
    const rawSha = sha256Bytes(bytes);
    const reason = 'import:sha256:' + rawSha + ':filename=' + filenameCheck.filename;
    const skillId = randomUUID();
    const written = this.#content.writeVersion({ skillId, revHash: data.revHash, files: entries });
    try {
      const node = this.#gate.submit({ kind: 'node.create', id: skillId, typeId: SKILL_TYPE_ID, schemaVersion: SKILL_SCHEMA_VERSION, data, actor: 'skill-import', reason });
      return { node, warnings: combined.filter((entry) => entry.severity === 'warning') };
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

  readText(input) {
    if (!isPlainObject(input)) throw new SkillPackError('SKILL_INVALID', 'readText input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!['nodeId', 'path', 'maxBytes'].includes(key)) throw new SkillPackError('SKILL_INVALID', 'unknown readText field: ' + key);
    const node = this.#skillNode(c.nodeId);
    if (typeof c.path !== 'string') throw new SkillPackError('SKILL_INVALID', 'path must be a string');
    validateSkillFile(c.path);
    const filePath = c.path;
    const entry = Array.isArray(node.data.files) ? node.data.files.find((file) => file.path === filePath) : undefined;
    if (!entry) throw new SkillPackError('SKILL_FILE_NOT_FOUND', 'skill file is not in the manifest: ' + filePath);
    const limit = c.maxBytes === undefined ? SKILL_TEXT_MAX_BYTES : c.maxBytes;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > SKILL_TEXT_MAX_BYTES) throw new SkillPackError('SKILL_INVALID', 'maxBytes must be an integer 1..' + SKILL_TEXT_MAX_BYTES);
    const role = skillFileRole(filePath);
    const meta = { path: filePath, sha256: entry.sha256, size: entry.size, revHash: node.data.revHash, role };
    if (entry.size > limit) throw new SkillPackError('SKILL_FILE_TOO_LARGE', 'skill file exceeds the text preview limit: ' + filePath, { ...meta, limit });
    let bytes;
    try { bytes = this.#content.readFileBounded(node.id, node.data.revHash, filePath, limit); }
    catch (error) { if (error instanceof SkillPackError && error.details === undefined) error.details = { ...meta, limit }; throw error; }
    if (bytes.length !== entry.size || sha256Bytes(bytes) !== entry.sha256) throw new SkillPackError('SKILL_CONTENT_CORRUPT', 'skill content mismatch: ' + filePath, meta);
    let content;
    try { content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
    catch { throw new SkillPackError('SKILL_FILE_NOT_TEXT', 'skill file is not valid UTF-8 text: ' + filePath, meta); }
    if (looksBinary(filePath, content)) throw new SkillPackError('SKILL_FILE_NOT_TEXT', 'skill file is not readable as text: ' + filePath, meta);
    return { ...meta, content, encoding: 'utf-8' };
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
