// M7.2b2 skill.reviewBatch: pure orchestration over the existing SkillPack methods.
// No SQLite/GAM direct writes, no fs, no network: every item calls the public domain method
// inside its own transaction so one failed item never rolls back or hides another item.
export class SkillReviewBatchError extends Error {
  constructor(code, message, details) { super(message ?? code); this.name = 'SkillReviewBatchError'; this.code = code; if (details !== undefined) this.details = details; }
}
const TOP_FIELDS = new Set(['decision', 'reviewer', 'items', 'reason', 'tags', 'note']);
const DECISIONS = new Set(['activate', 'retire', 'label']);
const ITEM_KEYS = ['nodeId', 'expectedRevision', 'revHash'];
const REV_HASH = /^[0-9a-f]{64}$/;
const MAX_ITEMS = 100;
const MAX_TAGS = 16;
const MAX_TAG_LENGTH = 40;
function isPlainObject(value) { if (!value || typeof value !== 'object' || Array.isArray(value)) return false; const p = Object.getPrototypeOf(value); return p === Object.prototype || p === null; }
function invalid(message) { return new SkillReviewBatchError('COMMAND_INVALID', message); }
function validateTags(tags) {
  if (!Array.isArray(tags)) throw invalid('tags must be an array');
  if (tags.length > MAX_TAGS) throw invalid('tags must contain at most ' + MAX_TAGS + ' entries');
  for (const tag of tags) {
    if (typeof tag !== 'string' || tag.trim().length === 0) throw invalid('tags must be an array of non-empty strings');
    if ([...tag].length > MAX_TAG_LENGTH) throw invalid('each tag must be at most ' + MAX_TAG_LENGTH + ' characters');
  }
}

/** Validate and snapshot the browser input shape; every failure is COMMAND_INVALID with zero domain calls. */
export function normalizeBatchRequest(input) {
  if (!isPlainObject(input)) throw invalid('reviewBatch input must be an object');
  for (const key of Object.keys(input)) if (!TOP_FIELDS.has(key)) throw invalid('unknown field: ' + key);
  const { decision, reviewer, items, reason, tags, note } = input;
  if (typeof decision !== 'string' || !DECISIONS.has(decision)) throw invalid('decision must be activate, retire or label');
  if (typeof reviewer !== 'string' || reviewer.trim().length === 0) throw invalid('reviewer must be a non-empty string');
  if (!Array.isArray(items) || items.length < 1 || items.length > MAX_ITEMS) throw invalid('items must be an array of 1..' + MAX_ITEMS + ' entries');
  const seen = new Set(); const normalizedItems = [];
  for (const item of items) {
    if (!isPlainObject(item)) throw invalid('each item must be an object');
    const keys = Object.keys(item);
    if (keys.length !== ITEM_KEYS.length || !ITEM_KEYS.every((key) => Object.prototype.hasOwnProperty.call(item, key))) throw invalid('each item must have exactly nodeId, expectedRevision and revHash');
    const { nodeId, expectedRevision, revHash } = item;
    if (typeof nodeId !== 'string' || nodeId.trim().length === 0) throw invalid('item nodeId must be a non-empty string');
    if (seen.has(nodeId)) throw invalid('duplicate item nodeId: ' + nodeId);
    seen.add(nodeId);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw invalid('item expectedRevision must be a positive integer');
    if (typeof revHash !== 'string' || !REV_HASH.test(revHash)) throw invalid('item revHash must be 64 lowercase hex characters');
    normalizedItems.push(Object.freeze({ nodeId, expectedRevision, revHash }));
  }
  if (note !== undefined && typeof note !== 'string') throw invalid('note must be a string when present');
  if (reason !== undefined && typeof reason !== 'string') throw invalid('reason must be a string when present');
  if (tags !== undefined) validateTags(tags);
  if (decision === 'activate') {
    if (tags !== undefined) throw invalid('activate does not allow tags');
  } else if (decision === 'retire') {
    if (tags !== undefined) throw invalid('retire does not allow tags');
    if (typeof reason !== 'string' || reason.trim().length === 0) throw invalid('retire requires a non-empty reason');
  } else {
    if (tags === undefined) throw invalid('label requires tags');
  }
  const request = { decision, reviewer, items: normalizedItems };
  if (reason !== undefined) request.reason = reason;
  if (tags !== undefined) request.tags = [...tags];
  if (note !== undefined) request.note = note;
  return request;
}
function batchCodeOf(error) {
  return error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : 'SKILL_BATCH_FAILED';
}
function boundedMessage(error) {
  const message = error && typeof error.message === 'string' && error.message.length > 0 ? error.message : 'skill batch item failed';
  return message.slice(0, 240);
}
function failure(code, message) { const error = new Error(message); error.code = code; return error; }

/**
 * Run one reviewBatch request serially, in input order. Structural errors throw before any item runs;
 * each item error is isolated into its own result with the original domain code.
 */
export function runSkillReviewBatch({ skillPack, decision, reviewer, items, reason, tags, note, actor, batchReason }) {
  if (!skillPack || typeof skillPack.get !== 'function' || typeof skillPack.activate !== 'function' || typeof skillPack.retire !== 'function') throw new SkillReviewBatchError('COMMAND_INVALID', 'runSkillReviewBatch needs a SkillPack');
  const request = normalizeBatchRequest({ decision, reviewer, items, ...(reason !== undefined ? { reason } : {}), ...(tags !== undefined ? { tags } : {}), ...(note !== undefined ? { note } : {}) });
  if (typeof actor !== 'string' || actor.trim().length === 0) throw new SkillReviewBatchError('COMMAND_REVIEW_BATCH_CONTEXT_REQUIRED', 'skill.reviewBatch requires a trusted context with a non-empty actor');
  const trustedReason = typeof batchReason === 'string' && batchReason.trim().length > 0 ? batchReason : 'ui:skill.reviewBatch';
  const businessReason = typeof request.reason === 'string' && request.reason.trim().length > 0 ? request.reason : null;
  const results = [];
  for (let index = 0; index < request.items.length; index += 1) {
    const item = request.items[index];
    try {
      let node;
      try { node = skillPack.get(item.nodeId); }
      catch (error) {
        if (error && (error.code === 'SKILL_NODE_NOT_FOUND' || error.code === 'SKILL_WRONG_TYPE')) throw failure(error.code === 'SKILL_NODE_NOT_FOUND' ? 'SKILL_BATCH_NOT_FOUND' : 'SKILL_BATCH_WRONG_TYPE', boundedMessage(error));
        throw error;
      }
      if (!node || typeof node !== 'object') throw failure('SKILL_BATCH_NOT_FOUND', 'skill node not found: ' + item.nodeId);
      if (node.typeId !== 'skill.entry' || node.schemaVersion !== 1) throw failure('SKILL_BATCH_WRONG_TYPE', 'node is not a skill.entry@1: ' + item.nodeId);
      if (node.revision !== item.expectedRevision) throw failure('SKILL_BATCH_STALE_REVISION', 'skill revision is stale: ' + item.nodeId);
      if (!node.data || node.data.revHash !== item.revHash) throw failure('SKILL_BATCH_REVHASH_MISMATCH', 'skill revHash does not match: ' + item.nodeId);
      // Only retire records the user-visible business reason; activate/label keep the trusted
      // context channel reason so a browser-supplied reason can never forge audit attribution.
      const auditReason = request.decision === 'retire' ? businessReason : trustedReason;
      let updated;
      if (request.decision === 'activate') updated = skillPack.activate({ nodeId: item.nodeId, expectedRevision: item.expectedRevision, reviewer: request.reviewer, ...(request.note !== undefined ? { note: request.note } : {}), actor, reason: auditReason });
      else if (request.decision === 'retire') updated = skillPack.retire({ nodeId: item.nodeId, expectedRevision: item.expectedRevision, actor, reason: auditReason });
      else updated = skillPack.reviseTags({ nodeId: item.nodeId, expectedRevision: item.expectedRevision, tags: [...request.tags], actor, reason: auditReason });
      results.push({ index, nodeId: item.nodeId, ok: true, action: request.decision, state: updated && typeof updated === 'object' ? (updated.state ?? null) : null, revision: updated && typeof updated === 'object' ? (updated.revision ?? null) : null, revHash: updated && updated.data && typeof updated.data.revHash === 'string' ? updated.data.revHash : null, ...(request.decision === 'activate' ? { reviewer: request.reviewer } : {}) });
    } catch (error) {
      results.push({ index, nodeId: item.nodeId, ok: false, action: request.decision, code: batchCodeOf(error), message: boundedMessage(error) });
    }
  }
  const succeeded = results.filter((entry) => entry.ok === true).length;
  const failed = results.length - succeeded;
  return { ok: failed === 0, partial: succeeded > 0 && failed > 0, decision: request.decision, summary: { requested: results.length, succeeded, failed }, results };
}
