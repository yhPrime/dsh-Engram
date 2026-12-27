// K12 legacy candidate adoption helpers. Pure functions only: no storage, write-gate, GAM or
// domain-pack imports. The organizer reads legacy candidate nodes, sleep provenance rows and the
// auto queue; this module computes deterministic ids, provenance refs, data validation and the
// pre-screen index used to skip content that already exists in the graph.
import { sha256Hex, normalizeValueText, isPlainObject } from './policy.js';

export const LEGACY_ADOPT_SWITCH_ID = 'graph-organize.legacy-adopt';
export const LEGACY_RETIRE_SWITCH_ID = 'graph-organize.legacy-retire-source';
export const LEGACY_ADOPT_DEFAULT_LIMIT = 200;
export const LEGACY_ADOPT_MAX_LIMIT = 200;
// Per-call cap for the optional retire-source phase: each legacyAdopt round submits at most this
// many node.transition commands so a large backlog cannot approach the background-job lease.
export const LEGACY_RETIRE_SOURCE_LIMIT = 500;
export const LEGACY_CANDIDATE_KINDS = Object.freeze(['memory.fact', 'experience.lesson']);
const LEGACY_KIND_SET = new Set(LEGACY_CANDIDATE_KINDS);
export const LEGACY_DATA_FIELDS = Object.freeze({
  'memory.fact': Object.freeze(['text', 'title', 'theme', 'tags', 'scope', 'kind', 'confidence', 'environment', 'validFrom', 'validUntil']),
  'experience.lesson': Object.freeze(['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence', 'environment', 'validFrom', 'validUntil']),
});
export const LEGACY_RETIRE_LEDGER_STATUSES = Object.freeze(['dormant', 'draft', 'duplicate']);
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/u;

export function isLegacyCandidateKind(typeId) {
  return LEGACY_KIND_SET.has(typeId);
}
export function isAutoNodeId(id) {
  return typeof id === 'string' && id.startsWith('auto:');
}
export function legacyCandidateId(nodeId) {
  return 'legacy:' + nodeId;
}
export function legacyCanonicalKey(typeId, text) {
  if (typeof text !== 'string') return null;
  const normalized = normalizeValueText(text);
  if (normalized.length === 0) return null;
  return 'legacy:' + sha256Hex(typeId + '\u0000' + normalized);
}
export function legacyRetireCommandId(nodeId) {
  return 'graph-organize:legacy-source-retire:' + nodeId;
}
export function legacyRetireReason(candidateId) {
  return 'legacy-adopted:' + candidateId;
}
export function legacyRetireEligibleStatus(status) {
  return LEGACY_RETIRE_LEDGER_STATUSES.includes(status);
}
export function gamNodeProvenanceRef(nodeId) {
  return 'gam-node:' + nodeId;
}
// Builds sleep:<source_id>:<batch_id>:<item_index> only from a real engram_sleep_items row with
// bounded, control-free parts; returns null so callers fall back to the honest gam-node ref.
export function sleepProvenanceRef(row) {
  if (!isPlainObject(row)) return null;
  const sourceId = row.source_id;
  const batchId = row.batch_id;
  const itemIndex = row.item_index;
  if (typeof sourceId !== 'string' || sourceId.trim().length === 0 || typeof batchId !== 'string' || batchId.trim().length === 0) return null;
  if (!Number.isSafeInteger(itemIndex) || itemIndex < 0) return null;
  const ref = 'sleep:' + sourceId + ':' + batchId + ':' + itemIndex;
  if (ref.length > 4096 || CONTROL_CHARS.test(ref)) return null;
  return ref;
}

function validBoundedString(value, max) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
}
function validStringArray(value, maxItems, maxLength) {
  return Array.isArray(value) && value.length >= 1 && value.length <= maxItems
    && value.every((item) => validBoundedString(item, maxLength));
}
// Local pre-check of legacy revision data against the two target schemas (the organizer still
// runs the authoritative schema validation). Invalid rows are reported and never enqueued.
export function validateLegacyData(typeId, data) {
  if (!isLegacyCandidateKind(typeId)) {
    return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_TYPE_UNSUPPORTED', message: 'legacy candidate type is not importable' };
  }
  if (!isPlainObject(data)) {
    return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data must be a JSON object' };
  }
  const allowed = LEGACY_DATA_FIELDS[typeId];
  for (const key of Object.keys(data)) {
    if (!allowed.includes(key)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data has an unknown field' };
  }
  if (!validBoundedString(data.text, 4000)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.text must be a non-empty string up to 4000 characters' };
  if (!validBoundedString(data.title, 120)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.title must be a non-empty string up to 120 characters' };
  for (const key of ['theme']) {
    if (data[key] !== undefined && !validBoundedString(data[key], 120)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.' + key + ' must be a non-empty string up to 120 characters' };
  }
  for (const key of ['scope', 'environment']) {
    if (data[key] !== undefined && !validBoundedString(data[key], 160)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.' + key + ' must be a non-empty string up to 160 characters' };
  }
  if (data.tags !== undefined && !validStringArray(data.tags, 16, 40)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.tags must be 1..16 non-empty strings up to 40 characters' };
  if (typeId === 'experience.lesson' && data.conditions !== undefined && !validStringArray(data.conditions, 16, 40)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.conditions must be 1..16 non-empty strings up to 40 characters' };
  if (typeId === 'memory.fact' && data.kind !== undefined && !['fact', 'preference'].includes(data.kind)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.kind is invalid' };
  if (data.confidence !== undefined && (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1)) return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.confidence must be a number between 0 and 1' };
  for (const key of ['validFrom', 'validUntil']) {
    if (data[key] !== undefined && typeof data[key] !== 'string') return { ok: false, code: 'GRAPH_ORGANIZE_LEGACY_DATA_INVALID', message: 'legacy candidate data.' + key + ' must be an ISO instant string' };
  }
  return { ok: true };
}

function addToIndex(map, key, node) {
  const list = map.get(key);
  if (list) list.push(node);
  else map.set(key, [node]);
}
// Full-graph index by type over every state (active/draft/retired included): exact normalized
// text and normalized title buckets. Nodes are indexed in listNodes order (created_at, id).
export function buildLegacyIndex(nodes) {
  const byType = new Map();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (!node || typeof node.id !== 'string' || !isLegacyCandidateKind(node.typeId) || !isPlainObject(node.data)) continue;
    let entry = byType.get(node.typeId);
    if (!entry) {
      entry = { byText: new Map(), byTitle: new Map() };
      byType.set(node.typeId, entry);
    }
    const text = typeof node.data.text === 'string' ? normalizeValueText(node.data.text) : '';
    const title = typeof node.data.title === 'string' ? normalizeValueText(node.data.title) : '';
    if (text.length > 0) addToIndex(entry.byText, text, node);
    if (title.length > 0) addToIndex(entry.byTitle, title, node);
  }
  return byType;
}
// Pre-screen one legacy candidate against the full-graph index. Same-type exact normalized text
// with any other node (any state, including retired) blocks import; same-type normalized title
// with different text is flagged as an overlap without blocking.
export function preScreenLegacyCandidate(index, node) {
  const entry = index.get(node.typeId);
  if (!entry || !isPlainObject(node.data)) return { blocked: null, titleOverlaps: [] };
  const text = typeof node.data.text === 'string' ? normalizeValueText(node.data.text) : '';
  const title = typeof node.data.title === 'string' ? normalizeValueText(node.data.title) : '';
  let blocked = null;
  if (text.length > 0) {
    for (const other of entry.byText.get(text) ?? []) {
      if (!other || other.id === node.id) continue;
      blocked = {
        sourceNodeId: node.id, typeId: node.typeId, reason: 'duplicate-of-' + other.state,
        duplicateOf: other.id, duplicateOfState: other.state,
      };
      break;
    }
  }
  const titleOverlaps = [];
  if (title.length > 0 && blocked === null) {
    for (const other of entry.byTitle.get(title) ?? []) {
      if (!other || other.id === node.id) continue;
      const otherText = typeof other.data.text === 'string' ? normalizeValueText(other.data.text) : '';
      if (otherText === text) continue;
      titleOverlaps.push(other.id);
    }
  }
  return { blocked, titleOverlaps };
}
