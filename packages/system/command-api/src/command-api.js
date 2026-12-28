// plan: K7c separate write-command API for UI. It only delegates to existing domain packs and the feature-switch hub;
// it never writes SQLite/GAM directly and never re-implements review/evidence/lifecycle rules.
import { runSkillReviewBatch, normalizeBatchRequest, SkillReviewBatchError } from './skill-review-batch.js';
export class CommandApiError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'CommandApiError'; this.code = code; if (details !== undefined) this.details = details; }
}
const REQUIRED = Object.freeze(['action', 'title', 'group', 'uiSwitch', 'required']);
const ACTIONS = Object.freeze([
  Object.freeze({ action: 'memory.promote', title: 'Promote memory', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision', 'reviewer']) }),
  Object.freeze({ action: 'memory.approve-batch', title: 'Approve memories in batch', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['items', 'reviewer']) }),
  Object.freeze({ action: 'memory.reject', title: 'Reject memory', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision', 'reviewer']) }),
  Object.freeze({ action: 'memory.retire', title: 'Retire memory', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'experience.verify', title: 'Verify experience', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'experience.activate', title: 'Activate experience', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'experience.retire', title: 'Retire experience', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'experience.weaken', title: 'Weaken experience', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'experience.supersede', title: 'Supersede experience', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision', 'byNodeId']) }),
  Object.freeze({ action: 'experience.addSource', title: 'Add evidence source', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['kind']) }),
  Object.freeze({ action: 'experience.attachEvidence', title: 'Attach experience evidence', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'sourceId']) }),
  Object.freeze({ action: 'experience.recordOutcome', title: 'Record experience outcome', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'outcome']) }),
  Object.freeze({ action: 'skill.draft', title: 'Draft new skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['name', 'description', 'body']) }),
  Object.freeze({ action: 'skill.import', title: 'Import SKILL.md as draft', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['filename', 'contentBase64']) }),
  Object.freeze({ action: 'skill.activate', title: 'Activate skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['nodeId', 'expectedRevision', 'reviewer']) }),
  Object.freeze({ action: 'skill.deprecate', title: 'Deprecate skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'skill.retire', title: 'Retire skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'skill.restore', title: 'Restore skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'skill.revise', title: 'Revise skill', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'rule.activate', title: 'Activate rule', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision', 'reviewer', 'confirmationDigest']) }),
  Object.freeze({ action: 'rule.retire', title: 'Retire rule', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['nodeId', 'expectedRevision']) }),
  Object.freeze({ action: 'rule.capture', title: 'Capture rule draft', group: 'inbox', uiSwitch: 'ui.inbox', required: Object.freeze(['title', 'text', 'recall']) }),
  Object.freeze({ action: 'controls.setEnabled', title: 'Set feature switch', group: 'controls', uiSwitch: 'ui.controls', required: Object.freeze(['id', 'enabled']) }),
  Object.freeze({ action: 'controls.clearOverride', title: 'Clear feature override', group: 'controls', uiSwitch: 'ui.controls', required: Object.freeze(['id']) }),
  Object.freeze({ action: 'skill.reviewBatch', title: 'Review skills in batch', group: 'skill-manager', uiSwitch: 'ui.skill-manager', required: Object.freeze(['decision', 'items', 'reviewer']) }),
]);
const BY_ACTION = new Map(ACTIONS.map((definition) => [definition.action, definition]));
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }
function definitionCopy(d) { return Object.freeze({ action: d.action, title: d.title, group: d.group, uiSwitch: d.uiSwitch, required: Object.freeze([...d.required]) }); }
function trustedContext(context, allowSessionId = false) {
  if (context === undefined) return undefined;
  if (!isPlainObject(context)) throw new CommandApiError('COMMAND_INVALID', 'command context must be an object');
  for (const key of Object.keys(context)) {
    if (key !== 'actor' && key !== 'reason' && !(allowSessionId && key === 'sessionId')) throw new CommandApiError('COMMAND_INVALID', 'unknown command context field: ' + key);
  }
  if (typeof context.actor !== 'string' || context.actor.trim().length === 0) throw new CommandApiError('COMMAND_INVALID', 'command context actor must be a non-empty string');
  if (context.reason !== undefined && (typeof context.reason !== 'string' || context.reason.trim().length === 0)) throw new CommandApiError('COMMAND_INVALID', 'command context reason must be a non-empty string when present');
  if (allowSessionId && context.sessionId !== undefined && (typeof context.sessionId !== 'string' || context.sessionId.trim().length === 0)) throw new CommandApiError('COMMAND_INVALID', 'command context sessionId must be a non-empty string when present');
  return { actor: context.actor, ...(context.reason !== undefined ? { reason: context.reason } : {}), ...(allowSessionId && context.sessionId !== undefined ? { sessionId: context.sessionId } : {}) };
}

export class CommandApi {
  #memory; #experience; #skill; #rule; #switches;
  constructor({ memoryPack, experiencePack, skillPack, rulePack, switches }) {
    if (!memoryPack || typeof memoryPack.promote !== 'function' || typeof memoryPack.approveBatch !== 'function' || typeof memoryPack.reject !== 'function' || typeof memoryPack.retire !== 'function') throw new CommandApiError('COMMAND_INVALID', 'CommandApi needs memoryPack');
    if (!experiencePack || typeof experiencePack.verify !== 'function' || typeof experiencePack.activate !== 'function' || typeof experiencePack.retire !== 'function' || typeof experiencePack.addSource !== 'function' || typeof experiencePack.attachEvidence !== 'function' || typeof experiencePack.recordOutcome !== 'function' || typeof experiencePack.weaken !== 'function' || typeof experiencePack.supersede !== 'function') throw new CommandApiError('COMMAND_INVALID', 'CommandApi needs experiencePack');
    if (!skillPack || typeof skillPack.draft !== 'function' || typeof skillPack.importDraft !== 'function' || typeof skillPack.activate !== 'function' || typeof skillPack.deprecate !== 'function' || typeof skillPack.retire !== 'function' || typeof skillPack.restore !== 'function' || typeof skillPack.revise !== 'function') throw new CommandApiError('COMMAND_INVALID', 'CommandApi needs skillPack');
    if (!rulePack || typeof rulePack.capture !== 'function' || typeof rulePack.activate !== 'function' || typeof rulePack.retire !== 'function') throw new CommandApiError('COMMAND_INVALID', 'CommandApi needs rulePack');
    if (!switches || typeof switches.setEnabled !== 'function' || typeof switches.clearOverride !== 'function' || typeof switches.get !== 'function' || typeof switches.isEnabled !== 'function') throw new CommandApiError('COMMAND_INVALID', 'CommandApi needs featureSwitches');
    this.#memory = memoryPack; this.#experience = experiencePack; this.#skill = skillPack; this.#rule = rulePack; this.#switches = switches;
  }

  listActions() { return ACTIONS.map(definitionCopy); }

  #hasSwitch(id) {
    try { return Boolean(this.#switches.get(id)); }
    catch (error) { if (error && error.code === 'SWITCH_UNKNOWN') return false; throw error; }
  }
  #gate(definition) {
    if (this.#hasSwitch('ui.shell') && !this.#switches.isEnabled('ui.shell')) throw new CommandApiError('COMMAND_FEATURE_DISABLED', 'ui.shell is disabled', { action: definition.action, switchId: 'ui.shell' });
    if (this.#hasSwitch(definition.uiSwitch) && !this.#switches.isEnabled(definition.uiSwitch)) throw new CommandApiError('COMMAND_FEATURE_DISABLED', definition.uiSwitch + ' is disabled', { action: definition.action, switchId: definition.uiSwitch });
  }
  #delegate(definition, input, context) {
    if (definition.action === 'memory.approve-batch') return this.#memory.approveBatch(input);
    if (definition.action.startsWith('memory.')) return this.#memory[definition.action.slice(7)](input);
    if (definition.action.startsWith('experience.')) {
      const method = definition.action.slice(11);
      const supervision = method === 'retire' || method === 'weaken' || method === 'supersede';
      if (typeof this.#experience[method] !== 'function') {
        if (supervision) throw new CommandApiError('COMMAND_EXPERIENCE_UNAVAILABLE', 'experiencePack.' + method + ' is unavailable', { action: definition.action });
        return this.#experience[method](input);
      }
      if (supervision && context !== undefined) {
        const routed = { ...input, actor: context.actor, reason: context.reason ?? ('ui:' + definition.action) };
        return this.#experience[method](routed);
      }
      return this.#experience[method](input);
    }
    if (definition.action.startsWith('skill.')) {
      if (definition.action === 'skill.import') return this.#skill.importDraft(input, context);
      if (definition.action === 'skill.reviewBatch') {
        return runSkillReviewBatch({ skillPack: this.#skill, decision: input.decision, reviewer: input.reviewer, items: input.items, reason: input.reason, tags: input.tags, note: input.note, actor: context.actor, batchReason: context.reason ?? 'ui:skill.reviewBatch' });
      }
      const routed = context === undefined ? input : { ...input, actor: context.actor, reason: context.reason ?? ('ui:' + definition.action) };
      return this.#skill[definition.action.slice(6)](routed);
    }
    if (definition.action === 'rule.activate') {
      // A rule activation needs a server-issued channel actor; browser actor/reason are never trusted.
      const routed = { ...input, actor: context.actor, reason: context.reason ?? 'ui:rule.activate' };
      return this.#rule.activate(routed);
    }
    if (definition.action === 'rule.capture') {
      return this.#rule.capture(input, { ...context });
    }
    if (definition.action === 'rule.retire') {
      const routed = context === undefined ? input : { ...input, actor: context.actor, reason: context.reason ?? 'ui:rule.retire' };
      return this.#rule.retire(routed);
    }
    if (definition.action === 'controls.setEnabled') {
      for (const key of Object.keys(input)) if (key !== 'id' && key !== 'enabled') throw new CommandApiError('COMMAND_INVALID', 'unknown field: ' + key);
      if (typeof input.id !== 'string' || input.id.trim().length === 0) throw new CommandApiError('COMMAND_INVALID', 'id must be a non-empty string');
      if (typeof input.enabled !== 'boolean') throw new CommandApiError('COMMAND_INVALID', 'enabled must be boolean');
      return this.#switches.setEnabled(input.id, input.enabled);
    }
    if (definition.action === 'controls.clearOverride') {
      for (const key of Object.keys(input)) if (key !== 'id') throw new CommandApiError('COMMAND_INVALID', 'unknown field: ' + key);
      if (typeof input.id !== 'string' || input.id.trim().length === 0) throw new CommandApiError('COMMAND_INVALID', 'id must be a non-empty string');
      return this.#switches.clearOverride(input.id);
    }
    throw new CommandApiError('COMMAND_UNKNOWN', 'unknown action: ' + definition.action);
  }

  execute(action, input = {}, context = undefined) {
    if (typeof action !== 'string' || action.length === 0) throw new CommandApiError('COMMAND_UNKNOWN', 'action must be a non-empty string');
    const definition = BY_ACTION.get(action);
    if (!definition) throw new CommandApiError('COMMAND_UNKNOWN', 'unknown action: ' + action);
    this.#gate(definition);
    if (!isPlainObject(input)) throw new CommandApiError('COMMAND_INVALID', 'command input must be an object');
    let trusted;
    try {
      trusted = trustedContext(context, definition.action === 'rule.capture');
    } catch (error) {
      if (definition.action === 'experience.weaken' || definition.action === 'experience.supersede' || definition.action === 'experience.retire') {
        throw new CommandApiError('COMMAND_SUPERVISION_CONTEXT_REQUIRED', definition.action + ' requires a trusted context with a non-empty actor');
      }
      if (definition.action === 'rule.activate') {
        throw new CommandApiError('COMMAND_CONFIRMATION_CONTEXT_REQUIRED', 'rule.activate requires a trusted context with a non-empty actor');
      }
      if (definition.action === 'rule.capture') {
        throw new CommandApiError('COMMAND_CAPTURE_CONTEXT_REQUIRED', 'rule.capture requires a trusted context with a non-empty actor');
      }
      if (definition.action === 'skill.reviewBatch') {
        throw new CommandApiError('COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED', 'skill.reviewBatch requires a trusted context with a non-empty actor');
      }
      throw error;
    }
    if ((definition.action === 'experience.weaken' || definition.action === 'experience.supersede') && trusted === undefined) {
      throw new CommandApiError('COMMAND_SUPERVISION_CONTEXT_REQUIRED', definition.action + ' requires a trusted context with a non-empty actor');
    }
    const c = { ...input };
    if (definition.action.startsWith('skill.')) {
      // Channel attribution is trusted-context only; browser-provided actor/reason are discarded for skill commands.
      delete c.actor;
      if (definition.action !== 'skill.reviewBatch') delete c.reason;
    }
    if (definition.action === 'skill.import') {
      for (const key of Object.keys(c)) if (key !== 'filename' && key !== 'contentBase64') throw new CommandApiError('COMMAND_INVALID', 'unknown field: ' + key, { action });
    }
    for (const field of definition.required) if (!Object.prototype.hasOwnProperty.call(c, field) || c[field] === undefined) throw new CommandApiError('COMMAND_INVALID', 'missing required field: ' + field, { action });
    if (definition.action === 'rule.activate') {
      if (typeof c.confirmationDigest !== 'string' || c.confirmationDigest.trim().length === 0) {
        throw new CommandApiError('COMMAND_INVALID', 'confirmationDigest must be a non-empty string', { action });
      }
      if (trusted === undefined) throw new CommandApiError('COMMAND_CONFIRMATION_CONTEXT_REQUIRED', 'rule.activate requires a trusted context with a non-empty actor');
      delete c.actor; delete c.reason;
      c.actor = trusted.actor;
      c.reason = trusted.reason ?? 'ui:rule.activate';
    } else if (definition.action === 'rule.retire' && trusted !== undefined) {
      delete c.actor; delete c.reason;
      c.actor = trusted.actor;
      c.reason = trusted.reason ?? 'ui:rule.retire';
    } else if (definition.action === 'rule.capture') {
      if (trusted === undefined) throw new CommandApiError('COMMAND_CAPTURE_CONTEXT_REQUIRED', 'rule.capture requires a trusted context with a non-empty actor');
      delete c.actor; delete c.reason; delete c.sessionId;
      const forbiddenCaptureFields = new Set(['proposedRecall', 'tier', 'weight', 'stability', 'origin', 'confirmationDigest', 'recallTier', 'proposedRecallTier']);
      for (const key of Object.keys(c)) if (forbiddenCaptureFields.has(key)) throw new CommandApiError('COMMAND_INVALID', 'field is not allowed for rule.capture: ' + key, { action });
      c.actor = trusted.actor;
      c.reason = trusted.reason ?? 'ui:rule.capture';
    }
    if (definition.action === 'skill.reviewBatch') {
      if (trusted === undefined) throw new CommandApiError('COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED', 'skill.reviewBatch requires a trusted context with a non-empty actor');
      let normalized;
      try { normalized = normalizeBatchRequest(c); }
      catch (error) {
        if (error instanceof SkillReviewBatchError) throw new CommandApiError(error.code, error.message, { action });
        throw error;
      }
      return this.#delegate(definition, normalized, trusted);
    }
    return this.#delegate(definition, c, trusted);
  }
}
