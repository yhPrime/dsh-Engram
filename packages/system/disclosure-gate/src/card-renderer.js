// plan: M3b stable semantic-card plans and minimal T1 rendering. Pure deterministic helpers.
import { createHash } from 'node:crypto';

export const T1_HEADER = 'Engram retrieval references are available. Open one only if useful:';
export const TRIAL_T1_HEADER = 'Unverified experience candidates under observation (trial only; not active, not yet verified):';
export const SEMANTIC_CARD_VERSION = 'semantic-card-v1';
export const SEMANTIC_CARD_TEMPLATE_VERSION = 't1-refs-v1';
export const TRIAL_CARD_TEMPLATE_VERSION = 'trial-t1-refs-v1';

function canonicalValue(value, stack) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
  if (type !== 'object') return undefined;
  if (stack.has(value)) throw new TypeError('cyclic value is not canonical JSON');
  stack.add(value);
  try {
    if (Array.isArray(value)) return value.map((item) => canonicalValue(item, stack) ?? null);
    const out = {};
    for (const key of Object.keys(value).sort()) {
      const item = canonicalValue(value[key], stack);
      if (item !== undefined) out[key] = item;
    }
    return out;
  } finally {
    stack.delete(value);
  }
}

export function canonicalJson(value) {
  const normalized = canonicalValue(value, new Set());
  return JSON.stringify(normalized === undefined ? null : normalized);
}

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function semanticQueryOf(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return Object.freeze({ text: '', source: null });
  for (const field of ['queryText', 'latestUserIntent', 'latestToolFocus', 'visibleAssistantFocus', 'currentTaskState', 'task', 'project']) {
    const value = snapshot[field];
    if (typeof value === 'string' && value.trim().length > 0) return Object.freeze({ text: value.trim(), source: field });
  }
  for (const field of ['activeFiles', 'entities']) {
    const value = snapshot[field];
    if (Array.isArray(value)) {
      const joined = value.filter((item) => typeof item === 'string' && item.trim().length > 0).map((item) => item.trim()).join(' ').trim();
      if (joined.length > 0) return Object.freeze({ text: joined, source: field });
    }
  }
  return Object.freeze({ text: '', source: null });
}

function normalizeEvidence(item) {
  if (!item || typeof item !== 'object') return null;
  const evidence = {
    channel: item.channel,
    score: item.score,
    rank: item.rank,
    reason: item.reason ?? null,
  };
  if (Array.isArray(item.sources)) evidence.sources = Object.freeze([...item.sources]);
  return Object.freeze(evidence);
}

function normalizeItem(item) {
  const out = {
    nodeId: item.nodeId,
    revision: item.revision,
    typeId: item.typeId,
    materialKind: item.materialKind,
  };
  if (typeof item.confidence === 'number' && Number.isFinite(item.confidence)) out.confidence = item.confidence;
  out.evidence = Object.freeze((Array.isArray(item.evidence) ? item.evidence : []).map(normalizeEvidence).filter(Boolean));
  return Object.freeze(out);
}

function normalizeChannel(channel) {
  if (!channel || typeof channel !== 'object') return null;
  const out = {
    id: channel.id,
    status: channel.status,
    count: channel.count,
    code: channel.code ?? null,
    reason: channel.reason ?? null,
  };
  if (typeof channel.querySource === 'string') out.querySource = channel.querySource;
  if (Array.isArray(channel.sources)) out.sources = Object.freeze([...channel.sources]);
  return Object.freeze(out);
}

function normalizeExcluded(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const out = {
    nodeId: entry.nodeId,
    confidence: entry.confidence,
    focusScore: entry.focusScore,
    evidence: Object.freeze((Array.isArray(entry.evidence) ? entry.evidence : []).map(normalizeEvidence).filter(Boolean)),
    reason: entry.reason,
  };
  if (typeof entry.duplicateOf === 'string') out.duplicateOf = entry.duplicateOf;
  if (typeof entry.revision === 'number') out.revision = entry.revision;
  return Object.freeze(out);
}

export function makeSemanticCardPlan({
  snapshot, status = 'ok', querySource = null, items = [], code = null, reason = null,
  channels = [], excluded = [], selectionVersion = null,
} = {}) {
  const normalized = [];
  const seen = new Set();
  for (const raw of Array.isArray(items) ? items : []) {
    const item = normalizeItem(raw);
    const key = [item.materialKind, item.nodeId, String(item.revision)].join('\u0000');
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(item);
  }
  return Object.freeze({
    version: SEMANTIC_CARD_VERSION,
    templateVersion: SEMANTIC_CARD_TEMPLATE_VERSION,
    status,
    querySource,
    items: Object.freeze(normalized),
    ...(selectionVersion === null ? {} : { selectionVersion }),
    channels: Object.freeze((Array.isArray(channels) ? channels : []).map(normalizeChannel).filter(Boolean)),
    excluded: Object.freeze((Array.isArray(excluded) ? excluded : []).map(normalizeExcluded).filter(Boolean)),
    code: code ?? null,
    reason: reason ?? null,
  });
}

export function cardIdOf(items) {
  const keys = [...new Set((Array.isArray(items) ? items : []).map((item) => (
    [item.materialKind, item.nodeId, String(item.revision)].join('\u0000')
  )))].sort();
  return sha256Hex(canonicalJson({ version: SEMANTIC_CARD_VERSION, template: SEMANTIC_CARD_TEMPLATE_VERSION, items: keys }));
}

export function renderSemanticCard({ items = [] } = {}) {
  const refs = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item && typeof item.ref === 'string' && item.ref.length > 0) refs.push(item.ref);
  }
  if (refs.length === 0) return Object.freeze({ content: null, refs: Object.freeze([]) });
  return Object.freeze({
    content: T1_HEADER + ' ' + refs.join(' '),
    refs: Object.freeze(refs),
  });
}

export function trialCardIdOf(items) {
  const keys = [...new Set((Array.isArray(items) ? items : []).map((item) => (
    [item.materialKind, item.nodeId, String(item.revision)].join('\u0000')
  )))].sort();
  return sha256Hex(canonicalJson({ version: SEMANTIC_CARD_VERSION, template: TRIAL_CARD_TEMPLATE_VERSION, stage: 'trial', items: keys }));
}

export function renderTrialSemanticCard({ items = [] } = {}) {
  const refs = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (item && typeof item.ref === 'string' && item.ref.length > 0) refs.push(item.ref);
  }
  if (refs.length === 0) return Object.freeze({ content: null, refs: Object.freeze([]) });
  return Object.freeze({
    content: TRIAL_T1_HEADER + ' ' + refs.join(' '),
    refs: Object.freeze(refs),
  });
}
