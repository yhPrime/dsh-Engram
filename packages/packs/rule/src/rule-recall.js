// M7.2a1 semantic recall validation for rule.directive@2. Pure functions: no writes, no storage.
// JSON-Schema cannot express unique positions or the this-session <-> sessionId binding; RulePack
// applies these checks in capture and again before activation.
import { RULE_RECALL_POSITIONS } from 'engram-contracts';

export const RULE_RECALL_TEXT_MAX = 800;
export const RULE_RECALL_SESSION_ID_MAX = 256;

const POSITION_SET = new Set(RULE_RECALL_POSITIONS);
const CONTROL_RE = /[\u0000-\u001F\u007F]/u;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function hasOwn(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
function codePointLength(value) { return [...value].length; }

// Trusted context ids follow the host session-id contract: non-blank, at most 256 code points, no controls.
export function validRuleRecallSessionId(value) {
  return typeof value === 'string' && value.trim().length > 0 && codePointLength(value) <= RULE_RECALL_SESSION_ID_MAX
    && !CONTROL_RE.test(value);
}

function positionsIssue(positions, label) {
  if (!Array.isArray(positions) || positions.length < 1 || positions.length > RULE_RECALL_POSITIONS.length) {
    return `${label}.positions must be a non-empty array of at most ${RULE_RECALL_POSITIONS.length} positions`;
  }
  const seen = new Set();
  for (let index = 0; index < positions.length; index += 1) {
    if (!(index in positions)) return `${label}.positions must not contain holes`;
    const position = positions[index];
    if (typeof position !== 'string' || !POSITION_SET.has(position)) return `${label}.positions contains an unknown position`;
    if (seen.has(position)) return `${label}.positions must not contain duplicates`;
    seen.add(position);
  }
  return null;
}

function textIssue(textValue, label) {
  if (typeof textValue !== 'string') return `${label}.text must be a string`;
  const length = codePointLength(textValue);
  if (length < 1 || length > RULE_RECALL_TEXT_MAX) return `${label}.text must be 1-${RULE_RECALL_TEXT_MAX} code points`;
  if (!/\S/u.test(textValue)) return `${label}.text must not be blank`;
  return null;
}

function keysIssue(value, label, allowed) {
  if (!isPlainObject(value)) return `${label} must be an object`;
  for (const key of Object.keys(value)) if (!allowed.has(key)) return `${label}.${key} is not allowed`;
  if (!hasOwn(value, 'positions')) return `${label}.positions is required`;
  if (!hasOwn(value, 'text')) return `${label}.text is required`;
  return null;
}

const DRAFT_KEYS = new Set(['positions', 'text']);
const RECALL_KEYS = new Set(['positions', 'text', 'sessionId']);

// Draft input from a caller: sessionId is never user supplied; the system adds it from trusted context.
export function ruleRecallDraftIssue(recall) {
  if (isPlainObject(recall) && hasOwn(recall, 'sessionId')) return 'recall.sessionId is system-bound and cannot be supplied by the caller';
  const shape = keysIssue(recall, 'recall', DRAFT_KEYS);
  if (shape !== null) return shape;
  return positionsIssue(recall.positions, 'recall') ?? textIssue(recall.text, 'recall');
}

// The complete stored semantic recall condition: positions/text plus the bidirectional session binding.
export function ruleRecallIssue(recall) {
  const shape = keysIssue(recall, 'recall', RECALL_KEYS);
  if (shape !== null) return shape;
  const positions = positionsIssue(recall.positions, 'recall');
  if (positions !== null) return positions;
  const text = textIssue(recall.text, 'recall');
  if (text !== null) return text;
  const needsSession = recall.positions.includes('this-session');
  const hasSession = hasOwn(recall, 'sessionId');
  if (needsSession && !hasSession) return 'recall.sessionId is required when positions includes this-session';
  if (!needsSession && hasSession) return 'recall.sessionId is only allowed when positions includes this-session';
  if (hasSession && !validRuleRecallSessionId(recall.sessionId)) return 'recall.sessionId must be a non-blank trusted session id without control characters (max 256 code points)';
  return null;
}

export function proposedRecallIssue(proposedRecall) {
  const shape = keysIssue(proposedRecall, 'proposedRecall', DRAFT_KEYS);
  if (shape !== null) return shape;
  return positionsIssue(proposedRecall.positions, 'proposedRecall') ?? textIssue(proposedRecall.text, 'proposedRecall');
}

export function validateRuleRecall(recall) { return ruleRecallIssue(recall) === null; }
export function validateProposedRecall(proposedRecall) { return proposedRecallIssue(proposedRecall) === null; }
