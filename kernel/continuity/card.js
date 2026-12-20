// M2 continuation-card pure renderer. No DB, host, randomness or real clock.
import { createHash } from 'node:crypto';

export const CONTINUATION_SOURCE_KIND = 'engram-continuation-card';
export const CARD_SCHEMA_VERSION = 1;
export const SEMANTIC_FIELDS = Object.freeze([
  'goal', 'constraints', 'plan', 'done', 'decisions', 'deliverables', 'blockers', 'next_steps',
]);
export const CARD_BUDGETS = Object.freeze({
  fullSoft: 600, fullHard: 800, incrementalHard: 250, protectedRules: 600,
});

const FIELD_ALIASES = Object.freeze({
  goal: ['goal'],
  constraints: ['constraints'],
  plan: ['plan'],
  done: ['done'],
  decisions: ['decisions'],
  deliverables: ['deliverables'],
  blockers: ['blockers'],
  next_steps: ['next_steps', 'nextSteps'],
});

// These are observation/provenance counters, not work meaning. They never enter P.
const NON_SEMANTIC_KEYS = new Set([
  'as_of_seq', 'asOfSeq', 'as_of', 'asOf',
  'updated_at', 'updatedAt', 'created_at', 'createdAt', 'timestamp', 'ts',
  'last_seen', 'lastSeen', 'last_seen_at', 'lastSeenAt', 'last_seen_seq', 'lastSeenSeq',
  'last_heartbeat', 'lastHeartbeat', 'heartbeat', 'heartbeat_at', 'heartbeatAt',
  'verified_at', 'verifiedAt', 'checked_at', 'checkedAt', 'retrieved_at', 'retrievedAt',
  'last_used_at', 'lastUsedAt', 'first_seen_at', 'firstSeenAt', 'last_activity_at', 'lastActivityAt',
  'delivery_count', 'deliveryCount', 'delivery_state', 'deliveryState', 'delivered_at', 'deliveredAt',
  'delivery_attempts', 'deliveryAttempts', 'attempts', 'attempt_count', 'attemptCount',
  'retry_count', 'retryCount', 'retries', 'last_delivery', 'lastDelivery',
  'context_epoch', 'contextEpoch', 'compaction_generation', 'compactionGeneration',
  'last_injected_revision', 'lastInjectedRevision', 'last_injected_as_of', 'lastInjectedAsOf',
  'updated_seq', 'updatedSeq', 'last_event_seq', 'lastEventSeq',
  'mtime', 'ctime', 'mtimeMs', 'ctimeMs',
]);

const EVIDENCE_KEYS = Object.freeze(['evidence', 'evidence_refs', 'evidenceRefs', 'refs', 'evidence_ref', 'evidenceRef']);
const PRIMARY_TEXT_KEYS = Object.freeze(['text', 'statement', 'summary', 'description', 'message', 'claim', 'name', 'label', 'content', 'title', 'goal', 'decision', 'choice', 'next_step', 'action', 'step', 'path']);

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Text(text) {
  return createHash('sha256').update(String(text), 'utf8').digest('hex');
}

function sha256Canonical(value) {
  return sha256Text(canonicalJson(value));
}

function canonicalValue(value, stack) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return value;
  if (type === 'number') return Number.isFinite(value) ? (Object.is(value, -0) ? 0 : value) : null;
  if (type === 'undefined' || type === 'function' || type === 'symbol') return undefined;
  if (type === 'bigint') throw new TypeError('canonicalJson does not support bigint values');
  if (type !== 'object') throw new TypeError('canonicalJson only accepts JSON-like values');
  if (stack.has(value)) throw new TypeError('canonicalJson does not support circular structures');
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      const out = [];
      for (let i = 0; i < value.length; i += 1) {
        const item = canonicalValue(value[i], stack);
        out.push(item === undefined ? null : item);
      }
      return out;
    }
    const out = {};
    for (const key of Object.keys(value).sort(compareText)) {
      const item = canonicalValue(value[key], stack);
      if (item !== undefined) out[key] = item;
    }
    return out;
  } finally {
    stack.delete(value);
  }
}

// Stable, order-independent JSON for semantic projections, hashes and evidence.
export function canonicalJson(value) {
  const normalized = canonicalValue(value, new Set());
  return JSON.stringify(normalized === undefined ? null : normalized);
}

function normalizeSemanticValue(value, stack) {
  if (value === null) return null;
  const type = typeof value;
  if (type === 'string') return value.trim();
  if (type === 'number') return Number.isFinite(value) ? value : null;
  if (type === 'boolean') return value;
  if (type === 'bigint') return value.toString();
  if (type !== 'object') return undefined;
  if (stack.has(value)) throw new TypeError('semanticProjection does not support circular values');
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => {
        const normalized = normalizeSemanticValue(item, stack);
        return normalized === undefined ? null : normalized;
      });
    }
    const out = {};
    for (const key of Object.keys(value).sort(compareText)) {
      if (NON_SEMANTIC_KEYS.has(key)) continue;
      let normalized = normalizeSemanticValue(value[key], stack);
      // Evidence references are an unordered set; keep their textual order canonical too.
      if (normalized !== undefined && EVIDENCE_KEYS.includes(key) && Array.isArray(normalized)) {
        normalized = normalized
          .map((item) => ({ item, key: canonicalJson(item) }))
          .sort((a, b) => compareText(a.key, b.key))
          .map((entry) => entry.item);
      }
      if (normalized !== undefined) out[key] = normalized;
    }
    return out;
  } finally {
    stack.delete(value);
  }
}

function rawSemanticValue(view, field) {
  for (const key of FIELD_ALIASES[field]) {
    if (Object.prototype.hasOwnProperty.call(view, key) && view[key] !== undefined) return view[key];
  }
  return undefined;
}

function emptySemanticItem(value) {
  if (value === undefined || value === null || value === '') return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value === 'object') return Object.keys(value).length === 0;
  return false;
}

const UNORDERED_FIELDS = new Set(['constraints', 'done', 'decisions', 'deliverables', 'blockers']);

function normalizeSemanticField(field, raw) {
  if (field === 'goal') {
    if (raw === undefined || raw === null) return '';
    const normalized = normalizeSemanticValue(raw, new Set());
    return normalized === undefined || normalized === null ? '' : normalized;
  }
  if (raw === undefined || raw === null) return [];
  const input = Array.isArray(raw) ? raw : [raw];
  let items = input
    .map((item) => normalizeSemanticValue(item, new Set()))
    .filter((item) => !emptySemanticItem(item));
  if (UNORDERED_FIELDS.has(field)) {
    items = items.map((item) => ({ item, key: canonicalJson(item), index: 0 }));
    items.forEach((entry, index) => { entry.index = index; });
    items.sort((a, b) => compareText(a.key, b.key) || a.index - b.index);
    items = items.map((entry) => entry.item);
  }
  return items;
}

// Canonical projection P: only the eight work-meaning fields, no clocks/counters.
export function semanticProjection(view) {
  if (view === null || typeof view !== 'object' || Array.isArray(view)) {
    throw new TypeError('semanticProjection requires a view object');
  }
  const projection = {};
  for (const field of SEMANTIC_FIELDS) {
    projection[field] = normalizeSemanticField(field, rawSemanticValue(view, field));
  }
  return projection;
}

function diffProjections(previousProjection, nextProjection) {
  return SEMANTIC_FIELDS.filter((field) => canonicalJson(previousProjection[field]) !== canonicalJson(nextProjection[field]));
}

// Decide whether the committed work meaning changed and which card shape is required.
export function classifyChange(previousView, nextView) {
  if (nextView === null || nextView === undefined || typeof nextView !== 'object' || Array.isArray(nextView)) {
    throw new TypeError('classifyChange requires a nextView object');
  }
  if (previousView === null || previousView === undefined) {
    return { kind: 'full', changedFields: [...SEMANTIC_FIELDS], reason: 'no-previous-view' };
  }
  if (typeof previousView !== 'object' || Array.isArray(previousView)) {
    throw new TypeError('classifyChange previousView must be an object or null');
  }
  const changedFields = diffProjections(semanticProjection(previousView), semanticProjection(nextView));
  if (changedFields.length === 0) {
    return { kind: 'none', changedFields: [], reason: 'no-semantic-change' };
  }
  if (changedFields.includes('goal')) {
    return { kind: 'full', changedFields, reason: 'goal-changed' };
  }
  return { kind: 'incremental', changedFields, reason: 'semantic-fields-changed' };
}

// Deterministic preflight estimate only: CJK/fullwidth code points count ~1, others ~0.25.
// This is not a provider tokenizer and must never be reported as an actual token bill.
export function defaultPreflightTokenizer(text) {
  if (text === undefined || text === null) return 0;
  const value = String(text);
  if (value.length === 0) return 0;
  let units = 0;
  for (const char of value) {
    const cp = char.codePointAt(0);
    const wide = (cp >= 0x2e80 && cp <= 0x9fff)
      || (cp >= 0xac00 && cp <= 0xd7af)
      || (cp >= 0xf900 && cp <= 0xfaff)
      || (cp >= 0xfe30 && cp <= 0xfe4f)
      || (cp >= 0xff00 && cp <= 0xffef)
      || (cp >= 0x1f000 && cp <= 0x1faff)
      || (cp >= 0x20000 && cp <= 0x2fa1f);
    units += wide ? 1 : 0.25;
  }
  return Math.ceil(units);
}

function checkTokenizer(tokenizer) {
  if (typeof tokenizer !== 'function') throw new TypeError('tokenizer must be a function returning a non-negative integer');
}

export function tokenizerIdOf(tokenizer) {
  if (tokenizer === defaultPreflightTokenizer) return 'preflight';
  const id = tokenizer.tokenizerId ?? tokenizer.id;
  return typeof id === 'string' && id.trim() ? id.trim() : 'custom';
}

function countTokens(tokenizer, text) {
  checkTokenizer(tokenizer);
  const count = tokenizer(text);
  if (!Number.isInteger(count) || count < 0) {
    throw new TypeError('tokenizer must return a non-negative integer');
  }
  return count;
}

function pickValue(object, keys) {
  if (!object || typeof object !== 'object') return undefined;
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(object, key) && object[key] !== undefined) return object[key];
  }
  return undefined;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function viewIdentity(view) {
  const threadId = nonEmptyString(pickValue(view, ['threadId', 'thread_id']));
  const revisionId = nonEmptyString(pickValue(view, ['revisionId', 'revision_id']));
  const revisionHash = nonEmptyString(pickValue(view, ['revisionHash', 'revision_hash']));
  if (!threadId) throw new TypeError('renderContinuationCard view.threadId is required');
  if (!revisionId) throw new TypeError('renderContinuationCard view.revisionId is required');
  if (!revisionHash) throw new TypeError('renderContinuationCard view.revisionHash is required');
  const revisionNo = pickValue(view, ['revisionNo', 'revision_no']);
  const asOfSeq = pickValue(view, ['asOfSeq', 'as_of_seq']);
  const title = nonEmptyString(pickValue(view, ['title']));
  return {
    threadId, revisionId, revisionHash, title,
    revisionNo: revisionNo === undefined ? null : revisionNo,
    asOfSeq: asOfSeq === undefined ? null : asOfSeq,
  };
}

function singleLine(text) {
  return String(text).replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
}

const FIELD_LABELS = Object.freeze({
  goal: { slot: 'goal', title: '当前目标', empty: '（尚无目标）' },
  constraints: { slot: 'constraints', title: '有效约束', empty: '（当前无）' },
  plan: { slot: 'plan', title: '已接受计划', empty: '（当前无）' },
  decisions: { slot: 'decisions', title: '已决定', empty: '（当前无）' },
  deliverables: { slot: 'deliverables', title: '关键产物', empty: '（当前无）' },
  blockers: { slot: 'blockers', title: '未决 / 阻塞', empty: '（当前无）' },
  next_steps: { slot: 'next_steps', title: '下一步', empty: '（当前无）' },
});

function formatScalar(value) {
  if (value === null) return 'null';
  if (value === undefined) return '';
  if (typeof value === 'object') return formatItem(value);
  return String(value);
}

function formatValue(value) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '（无）';
    return value.map((item) => formatItem(item)).join('；');
  }
  if (value && typeof value === 'object') return formatItem(value);
  return formatScalar(value);
}

function formatItem(item) {
  if (item === null) return 'null';
  if (typeof item !== 'object') return String(item);
  if (Array.isArray(item)) return item.length ? item.map((entry) => formatItem(entry)).join('；') : '（无）';
  const keys = Object.keys(item);
  if (keys.length === 0) return '（空项）';
  let primaryKey = null;
  for (const key of PRIMARY_TEXT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(item, key) && typeof item[key] === 'string' && item[key] !== '') {
      primaryKey = key;
      break;
    }
  }
  const rest = keys.filter((key) => key !== primaryKey);
  const details = rest.map((key) => `${key}：${formatValue(item[key])}`);
  if (primaryKey === null) return details.join('；');
  return details.length ? `${item[primaryKey]}（${details.join('；')}）` : item[primaryKey];
}

function formatList(field, items) {
  if (!items.length) return FIELD_LABELS[field].empty;
  return items.map((item) => `- ${formatItem(item)}`).join('\n');
}

function evidenceRefsOf(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
  const refs = [];
  const containers = [item];
  if (item.verification && typeof item.verification === 'object' && !Array.isArray(item.verification)) {
    containers.push(item.verification);
  }
  for (const container of containers) {
    for (const key of EVIDENCE_KEYS) {
      const value = container[key];
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) refs.push(...value); else refs.push(value);
    }
  }
  return refs;
}

function statusWord(raw) {
  if (typeof raw === 'string') return raw.trim().toLowerCase();
  if (raw && typeof raw === 'object') return statusWord(raw.status ?? raw.state ?? raw.result ?? raw.verification);
  return '';
}

function nonAffirmativeDoneState(value) {
  const word = statusWord(value);
  if (word === 'claimed' || word === 'failed' || word === 'unknown') return word;
  return 'unknown';
}

// A done item may carry several verification spellings. Every present spelling must be
// explicitly affirmative; one malformed or denying alias cannot be hidden by another.
function doneVerification(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return '';
  let sawExplicitState = false;
  let sawVerification = false;
  let deniedState = '';
  for (const key of EVIDENCE_STATUS_KEYS) {
    if (!hasOwn(item, key) || item[key] === undefined) continue;
    sawExplicitState = true;
    // `status: completed` describes the work item's lifecycle; it is not a verification
    // denial. Only an explicit affirmative verification alias (e.g. verification:
    // verified) can certify it. Without that proof the item stays unverified below.
    if (key === 'status' && statusWord(item[key]) === 'completed') continue;
    if (affirmativeEvidenceStatus(item[key], NESTED_EVIDENCE_STATUS_KEYS)) { sawVerification = true; continue; }
    if (!deniedState) deniedState = nonAffirmativeDoneState(item[key]);
  }
  if (!sawExplicitState) return '';
  if (deniedState) return deniedState;
  return sawVerification ? 'verified' : '';
}

const EVIDENCE_IDENTITY_KEYS = Object.freeze([
  'id', 'refId', 'ref_id', 'evidenceId', 'evidence_id', 'evidenceRefId', 'evidence_ref_id',
  'sourceEventId', 'source_event_id',
]);
const EVIDENCE_STATUS_KEYS = Object.freeze([
  'verified', 'verification', 'verification_status', 'verificationStatus', 'verification_state', 'verificationState',
  'verify', 'status', 'state', 'result',
]);
const NESTED_EVIDENCE_STATUS_KEYS = EVIDENCE_STATUS_KEYS;

function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

// Only explicit affirmative states are accepted. Missing state is legacy-verified context;
// any explicit false/failed/claimed/unknown/malformed state is never treated as absent.
function affirmativeEvidenceStatus(value, nestedKeys, depth = 0) {
  if (value === true) return true;
  if (value === false) return false;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'verified';
  if (value && typeof value === 'object' && !Array.isArray(value) && depth < 4) {
    let sawExplicitState = false;
    for (const key of nestedKeys) {
      if (!hasOwn(value, key) || value[key] === undefined) continue;
      sawExplicitState = true;
      if (!affirmativeEvidenceStatus(value[key], NESTED_EVIDENCE_STATUS_KEYS, depth + 1)) return false;
    }
    return sawExplicitState;
  }
  return false;
}

function evidenceRefHasUsableStatus(ref) {
  for (const key of EVIDENCE_STATUS_KEYS) {
    if (!hasOwn(ref, key)) continue;
    const value = ref[key];
    if (value === undefined) continue;
    if (!affirmativeEvidenceStatus(value, NESTED_EVIDENCE_STATUS_KEYS)) return false;
  }
  return true;
}

function evidenceRefHasStableIdentity(ref) {
  return EVIDENCE_IDENTITY_KEYS.some((key) => typeof ref[key] === 'string' && ref[key].trim().length > 0);
}

function usableEvidenceRef(ref) {
  if (typeof ref === 'string') return ref.trim().length > 0;
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return false;
  if (!evidenceRefHasStableIdentity(ref)) return false;
  return evidenceRefHasUsableStatus(ref);
}

function classifyDoneItem(item) {
  const verification = doneVerification(item);
  const evidence = evidenceRefsOf(item);
  const usable = evidence.some(usableEvidenceRef);
  if (verification === 'verified' && usable) return { category: 'verified', verification, evidence };
  if (verification === 'verified') return { category: 'missing-evidence', verification, evidence };
  if (verification === 'claimed' || verification === 'failed' || verification === 'unknown') {
    return { category: verification, verification, evidence };
  }
  return { category: 'unknown', verification: verification || 'unknown', evidence };
}

function unverifiedLabel(info) {
  if (info.category === 'claimed') return 'claimed，未验证声称';
  if (info.category === 'failed') return 'failed，失败';
  if (info.category === 'missing-evidence') return 'verified 但无可用证据，不计完成';
  return `${info.verification || 'unknown'}，未知/未验证`;
}

function renderDoneSection(items) {
  const verified = items.filter((item) => classifyDoneItem(item).category === 'verified');
  if (!verified.length) return '尚无已验证完成。';
  return verified.map((item) => `- ${formatItem(item)}`).join('\n');
}

function renderUnverifiedSection(items) {
  const rows = items
    .map((item) => ({ item, info: classifyDoneItem(item) }))
    .filter((row) => row.info.category !== 'verified');
  if (!rows.length) return '（无）';
  return rows.map((row) => `- [${unverifiedLabel(row.info)}] ${formatItem(row.item)}`).join('\n');
}

function sectionsFor(projection, fields) {
  const sections = [];
  for (const field of SEMANTIC_FIELDS) {
    if (!fields.has(field)) continue;
    if (field === 'done') {
      sections.push({ slot: 'done', title: '已完成（仅 verified + 证据）', text: renderDoneSection(projection.done) });
      sections.push({ slot: 'unverified', title: '未验证声称 / 失败 / 未知（不计完成）', text: renderUnverifiedSection(projection.done) });
      continue;
    }
    const label = FIELD_LABELS[field];
    const text = field === 'goal'
      ? (projection.goal === '' ? label.empty : typeof projection.goal === 'string' ? projection.goal : formatItem(projection.goal))
      : formatList(field, projection[field]);
    sections.push({ slot: label.slot, title: label.title, text });
  }
  return sections;
}

function collectEvidence(value, found) {
  if (Array.isArray(value)) {
    for (const item of value) collectEvidence(item, found);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (EVIDENCE_KEYS.includes(key)) {
      const refs = Array.isArray(child) ? child : [child];
      for (const ref of refs) {
        if (typeof ref === 'string' && ref.trim()) found.push({ id: ref.trim() });
        else if (ref && typeof ref === 'object' && !Array.isArray(ref)) found.push(ref);
      }
    } else {
      collectEvidence(child, found);
    }
  }
}

function evidencePointers(projection) {
  const found = [];
  collectEvidence(projection, found);
  const unique = new Map();
  for (const ref of found) unique.set(canonicalJson(ref), ref);
  return [...unique.entries()].sort((a, b) => compareText(a[0], b[0])).map((entry) => entry[1]);
}

function parsePreviousCandidate(candidate) {
  if (candidate === null || candidate === undefined) return null;
  let value = candidate;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return null; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return SEMANTIC_FIELDS.some((field) => rawSemanticValue(value, field) !== undefined) ? value : null;
}

function baseRevisionInfo(baseRevision) {
  if (baseRevision === null || baseRevision === undefined) {
    return { id: null, previous: null, revisionNo: null, revisionHash: null, changedFields: undefined };
  }
  if (typeof baseRevision === 'string') {
    const id = nonEmptyString(baseRevision);
    if (!id) throw new TypeError('incremental baseRevision id must be non-empty');
    return { id, previous: null, revisionNo: null, revisionHash: null, changedFields: undefined };
  }
  if (typeof baseRevision !== 'object' || Array.isArray(baseRevision)) {
    throw new TypeError('baseRevision must be a revision id or revision descriptor');
  }
  const id = nonEmptyString(pickValue(baseRevision, ['revisionId', 'revision_id', 'id', 'baseRevisionId', 'base_revision_id']))
    || nonEmptyString(pickValue(baseRevision.revision, ['revisionId', 'revision_id', 'id']));
  const revisionNo = pickValue(baseRevision, ['revisionNo', 'revision_no']) ?? pickValue(baseRevision.revision, ['revisionNo', 'revision_no', 'no']);
  const revisionHash = nonEmptyString(pickValue(baseRevision, ['revisionHash', 'revision_hash']))
    || nonEmptyString(pickValue(baseRevision.revision, ['revisionHash', 'revision_hash', 'hash']));
  const candidates = [
    baseRevision.view, baseRevision.previousView, baseRevision.previous_view, baseRevision.snapshot?.view,
    baseRevision.projection, baseRevision.previousProjection, baseRevision.previous_projection, baseRevision.semantic,
  ];
  let previous = null;
  for (const candidate of candidates) {
    const parsed = parsePreviousCandidate(candidate);
    if (parsed) { previous = parsed; break; }
  }
  if (!previous && SEMANTIC_FIELDS.some((field) => rawSemanticValue(baseRevision, field) !== undefined)) {
    previous = baseRevision;
  }
  const changedFields = pickValue(baseRevision, ['changedFields', 'changed_fields']);
  return {
    id, previous, revisionNo: revisionNo === undefined ? null : revisionNo,
    revisionHash, changedFields,
  };
}

function resolveIncrementalFields(view, projection, base) {
  if (base.previous) {
    const changed = diffProjections(semanticProjection(base.previous), projection);
    if (!changed.length) throw new RangeError('incremental card requires a semantic change');
    if (changed.includes('goal')) throw new RangeError('goal change requires a full card');
    return new Set(changed);
  }
  let explicit = base.changedFields ?? pickValue(view, ['changedFields', 'changed_fields'])
    ?? pickValue(view.delta, ['changedFields', 'changed_fields']) ?? pickValue(view.change, ['changedFields', 'changed_fields']);
  if (explicit !== undefined) {
    if (!Array.isArray(explicit) || explicit.length === 0) throw new TypeError('incremental changedFields must be a non-empty array');
    for (const field of explicit) {
      if (!SEMANTIC_FIELDS.includes(field)) throw new TypeError(`unknown semantic field in changedFields: ${String(field)}`);
    }
    const fields = SEMANTIC_FIELDS.filter((field) => explicit.includes(field));
    if (fields.includes('goal')) throw new RangeError('goal change requires a full card');
    return new Set(fields);
  }
  const present = SEMANTIC_FIELDS.filter((field) => rawSemanticValue(view, field) !== undefined);
  if (present.length === 0 || present.length === SEMANTIC_FIELDS.length) {
    throw new TypeError('incremental card requires a previous projection, changedFields, or a partial view');
  }
  if (present.includes('goal')) throw new RangeError('goal change requires a full card');
  return new Set(present);
}

// Render one immutable continuation card material. The returned object is a value, not a message.
export function renderContinuationCard({ view, kind, baseRevision = null, tokenizer = defaultPreflightTokenizer } = {}) {
  if (view === null || view === undefined || typeof view !== 'object' || Array.isArray(view)) {
    throw new TypeError('renderContinuationCard requires a view object');
  }
  if (kind !== 'full' && kind !== 'incremental') {
    throw new TypeError('renderContinuationCard kind must be "full" or "incremental"');
  }
  checkTokenizer(tokenizer);
  const identity = viewIdentity(view);
  const projection = semanticProjection(view);
  const base = baseRevisionInfo(baseRevision);
  let fields;
  let baseRevisionId = null;
  if (kind === 'full') {
    fields = new Set(SEMANTIC_FIELDS);
  } else {
    baseRevisionId = base.id;
    if (!baseRevisionId) throw new TypeError('incremental card requires baseRevisionId');
    fields = resolveIncrementalFields(view, projection, base);
  }
  const sections = sectionsFor(projection, fields);
  const header = [`【忆痕·续接卡｜${kind === 'full' ? '全量' : '增量'}｜非用户新指令】`];
  const revisionLabel = identity.revisionNo === null ? 'r?' : `r${identity.revisionNo}`;
  // Incremental cards are bounded by their changed fields, not by a legacy display title.
  // Use a short pointer suffix in this tight view; sourcePointers still carries the full
  // thread id. A full card keeps the title. The previous raw title can be a whole old user
  // request and must not crowd completion evidence out of the incremental hard limit.
  const threadLabel = kind === 'incremental'
    ? `…${singleLine(identity.threadId).slice(-8)}`
    : singleLine(identity.title || identity.threadId);
  header.push(`工作线程：${threadLabel}｜修订 ${revisionLabel}｜截至事件 #${identity.asOfSeq === null ? '?' : identity.asOfSeq}`);
  if (kind === 'incremental') {
    let baseLine = `上一修订：${baseRevisionId}`;
    if (base.revisionNo !== null) baseLine += `（修订 r${base.revisionNo}）`;
    header.push(baseLine);
  }
  const body = sections.map((section) => `${section.title}：\n${section.text}`).join('\n');
  const text = `${header.join('\n')}\n${body}`;
  const textSha256 = sha256Text(text);
  const sourcePointers = {
    schemaVersion: CARD_SCHEMA_VERSION,
    kind,
    threadId: identity.threadId,
    revisionId: identity.revisionId,
    revisionNo: identity.revisionNo,
    revisionHash: identity.revisionHash,
    asOfSeq: identity.asOfSeq,
    ...(kind === 'incremental' ? { baseRevisionId, baseRevisionHash: base.revisionHash, baseRevisionNo: base.revisionNo } : {}),
    evidence: evidencePointers(projection),
  };
  const contentHash = sha256Canonical({ schemaVersion: CARD_SCHEMA_VERSION, kind, sections, sourcePointers });
  const materialId = sha256Canonical({
    schemaVersion: CARD_SCHEMA_VERSION,
    kind,
    threadId: identity.threadId,
    revisionId: identity.revisionId,
    revisionHash: identity.revisionHash,
    textSha256,
    ...(kind === 'incremental' ? { baseRevisionId } : {}),
  });
  const tokens = countTokens(tokenizer, text);
  const tokenizerId = tokenizerIdOf(tokenizer);
  const warnings = [];
  if (kind === 'full') {
    if (tokens > CARD_BUDGETS.fullHard) warnings.push('continuation-full-over-budget');
    else if (tokens > CARD_BUDGETS.fullSoft) warnings.push('continuation-full-over-soft-budget');
  } else if (tokens > CARD_BUDGETS.incrementalHard) {
    warnings.push('continuation-incremental-over-budget');
  }
  return {
    schemaVersion: CARD_SCHEMA_VERSION,
    kind,
    text,
    materialId,
    contentHash,
    textSha256,
    tokens,
    tokenizerId,
    sections,
    warnings,
    sourcePointers,
  };
}

function normalizeRule(rule, index) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new TypeError(`protected rule at index ${index} must be an object`);
  }
  const presence = rule.presence;
  const included = presence === undefined || presence === null || presence === 'always';
  if (!included) return null;
  if (typeof rule.id !== 'string' || !rule.id.trim()) throw new TypeError(`protected rule at index ${index} requires a non-empty string id`);
  if (typeof rule.versionHash !== 'string' || !rule.versionHash.trim()) throw new TypeError(`protected rule ${rule.id} requires a non-empty string versionHash`);
  if (typeof rule.text !== 'string') throw new TypeError(`protected rule ${rule.id} requires string text`);
  return { id: rule.id, versionHash: rule.versionHash, text: rule.text, presence: 'always' };
}

// Render the stable protected-rules slot. Selected rules are always complete (never trimmed).
export function renderProtectedRules({ rules = [], tokenizer = defaultPreflightTokenizer } = {}) {
  if (!Array.isArray(rules)) throw new TypeError('renderProtectedRules rules must be an array');
  checkTokenizer(tokenizer);
  const selected = rules
    .map((rule, index) => normalizeRule(rule, index))
    .filter((rule) => rule !== null)
    .map((rule, index) => ({ rule, index, key: canonicalJson(rule) }));
  selected.sort((a, b) => compareText(a.rule.id, b.rule.id)
    || compareText(a.rule.versionHash, b.rule.versionHash)
    || compareText(a.key, b.key)
    || a.index - b.index);
  const ordered = selected.map((entry) => entry.rule);
  const blocks = ordered.map((rule) => `【受保护规则｜id=${rule.id}｜version=${rule.versionHash}｜presence=always】\n${rule.text}`);
  const text = blocks.join('\n\n');
  const ruleRefs = ordered.map((rule) => ({ id: rule.id, versionHash: rule.versionHash }));
  const contentHash = sha256Canonical({
    schemaVersion: CARD_SCHEMA_VERSION,
    kind: 'protected-rules',
    rules: ordered.map((rule) => ({ id: rule.id, versionHash: rule.versionHash, text: rule.text })),
  });
  const materialId = sha256Canonical({ schemaVersion: CARD_SCHEMA_VERSION, kind: 'protected-rules', ruleRefs, contentHash });
  const tokens = countTokens(tokenizer, text);
  const warnings = tokens > CARD_BUDGETS.protectedRules ? ['protected-rules-over-budget'] : [];
  return { text, tokens, tokenizerId: tokenizerIdOf(tokenizer), ruleRefs, materialId, contentHash, warnings };
}
