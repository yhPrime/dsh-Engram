// plan: M3c conservative semantic-card selection. Raw lexical/semantic channels, a bounded
// semantic-field focus channel for corroboration only, conservative admission, exact-content dedupe.
import { semanticQueryOf } from './card-renderer.js';

export const SEMANTIC_SELECTION_VERSION = 'm3c-v1';
export const RELEVANCE_QUERY_MAX_CHARS = 1024;
export const RELEVANCE_CANDIDATE_POOL = 30;
export const RELEVANCE_MAX_EXCLUDED = 30;
export const RELEVANCE_THRESHOLDS = Object.freeze({
  rejectBelow: 0.5,
  acceptDual: 2 / 3,
  acceptSingle: 0.8,
});
export const RELEVANCE_FOCUS_FIELDS = Object.freeze([
  'latestUserIntent', 'latestToolFocus', 'visibleAssistantFocus', 'currentTaskState',
  'task', 'project', 'activeFiles', 'entities',
]);
const CHANNEL_ORDER = Object.freeze(['lexical.query', 'semantic.query', 'focus.lexical']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function takeCodePoints(value, max) {
  let text = '';
  let count = 0;
  let truncated = false;
  for (const char of value) {
    if (count >= max) { truncated = true; break; }
    text += char;
    count += 1;
  }
  return { text, count, truncated };
}

function fieldText(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) {
    return value
      .filter((item) => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim())
      .join(' ');
  }
  return '';
}

export function buildSelectionQueries(snapshot) {
  const base = semanticQueryOf(snapshot);
  const primaryText = takeCodePoints(base.text, RELEVANCE_QUERY_MAX_CHARS).text;
  const primarySource = primaryText.length > 0 ? base.source : null;
  const parts = [];
  const sources = [];
  const seen = new Set();
  let used = 0;
  if (primaryText.length > 0) seen.add(base.text);
  if (snapshot && typeof snapshot === 'object') {
    for (const field of RELEVANCE_FOCUS_FIELDS) {
      if (field === primarySource) continue;
      const value = fieldText(snapshot[field]);
      if (value.length === 0 || seen.has(value)) continue;
      const gap = parts.length > 0 ? 1 : 0;
      const remaining = RELEVANCE_QUERY_MAX_CHARS - used - gap;
      if (remaining <= 0) break;
      const piece = takeCodePoints(value, remaining);
      if (piece.count === 0) break;
      if (gap > 0) used += 1;
      parts.push(piece.text);
      used += piece.count;
      sources.push(field);
      seen.add(value);
      if (piece.truncated) break;
    }
  }
  return Object.freeze({
    primary: Object.freeze({ text: primaryText, source: primarySource }),
    focus: Object.freeze({ text: parts.join(' '), sources: Object.freeze(sources) }),
  });
}

function shortText(value, max = 300) {
  if (typeof value !== 'string') return '';
  return takeCodePoints(value, max).text;
}

function errorCode(error) {
  return error && typeof error.code === 'string' && error.code.length > 0 ? error.code : 'RELEVANCE_CHANNEL_UNAVAILABLE';
}

function errorMessage(error) {
  if (error && typeof error.message === 'string') return shortText(error.message);
  try { return shortText(String(error)); } catch { return 'channel failed'; }
}

function normalizeChannelCandidates(raw, channelId, limit) {
  if (!Array.isArray(raw)) return { error: 'candidates must be an array' };
  const candidates = [];
  const seen = new Set();
  const count = Math.min(raw.length, limit);
  for (let index = 0; index < count; index += 1) {
    const item = raw[index];
    if (!isPlainObject(item) || typeof item.nodeId !== 'string' || item.nodeId.trim().length === 0) {
      return { error: 'candidate needs a non-empty nodeId' };
    }
    if (typeof item.score !== 'number' || !Number.isFinite(item.score) || item.score < -1e-9 || item.score > 1 + 1e-9) {
      return { error: 'candidate score must be a finite number in [0, 1]' };
    }
    // Cosine similarity may round a fraction of an epsilon above 1. Accept only that FP
    // tolerance and normalize it to exactly 1; malformed scores outside tolerance fail closed.
    const score = item.score > 1 ? 1 : (item.score < 0 ? 0 : item.score);
    if (seen.has(item.nodeId)) continue;
    seen.add(item.nodeId);
    candidates.push(Object.freeze({
      nodeId: item.nodeId,
      score,
      rank: index + 1,
      reason: typeof item.reason === 'string' && item.reason.length > 0 ? item.reason : channelId,
    }));
  }
  return { candidates };
}

function channelFailure(id, status, code, reason, extra = {}) {
  return {
    id, status, code: code ?? null, reason: reason ?? null, count: 0, candidates: Object.freeze([]), ...extra,
  };
}

function collectChannels(index, queries, candidatePool, searchFilters = {}) {
  const channels = [];
  const primary = { ...searchFilters, states: ['active'], limit: candidatePool };
  if (!index || typeof index.searchLexical !== 'function') {
    channels.push(channelFailure('lexical.query', 'unavailable', 'RELEVANCE_CHANNEL_UNAVAILABLE', 'searchLexical is unavailable', { querySource: queries.primary.source }));
  } else {
    try {
      const raw = index.searchLexical(queries.primary.text, primary);
      const normalized = normalizeChannelCandidates(raw, 'lexical.query', candidatePool);
      if (normalized.error) {
        channels.push(channelFailure('lexical.query', 'invalid', 'RELEVANCE_CHANNEL_INVALID', normalized.error, { querySource: queries.primary.source }));
      } else {
        channels.push({ id: 'lexical.query', status: 'ok', code: null, reason: null, count: normalized.candidates.length, candidates: normalized.candidates, querySource: queries.primary.source });
      }
    } catch (error) {
      channels.push(channelFailure('lexical.query', 'unavailable', errorCode(error), errorMessage(error), { indexPaused: true, querySource: queries.primary.source }));
    }
  }
  if (!index || typeof index.searchSemantic !== 'function') {
    channels.push(channelFailure('semantic.query', 'unavailable', 'RELEVANCE_CHANNEL_UNAVAILABLE', 'searchSemantic is unavailable', { querySource: queries.primary.source }));
  } else {
    try {
      const result = index.searchSemantic(queries.primary.text, primary);
      if (!isPlainObject(result)) {
        channels.push(channelFailure('semantic.query', 'invalid', 'RELEVANCE_CHANNEL_INVALID', 'semantic result must be an object', { querySource: queries.primary.source }));
      } else if (result.status !== 'ok') {
        const code = typeof result.code === 'string' && result.code.length > 0 ? result.code : 'SEMANTIC_UNAVAILABLE';
        const paused = !code.startsWith('EMBEDDING_');
        channels.push(channelFailure('semantic.query', 'unavailable', code, shortText(result.reason || 'semantic search is unavailable'), { indexPaused: paused, querySource: queries.primary.source }));
      } else {
        const normalized = normalizeChannelCandidates(result.candidates, 'semantic.query', candidatePool);
        if (normalized.error) {
          channels.push(channelFailure('semantic.query', 'invalid', 'RELEVANCE_CHANNEL_INVALID', normalized.error, { querySource: queries.primary.source }));
        } else {
          channels.push({ id: 'semantic.query', status: 'ok', code: null, reason: null, count: normalized.candidates.length, candidates: normalized.candidates, querySource: queries.primary.source });
        }
      }
    } catch (error) {
      channels.push(channelFailure('semantic.query', 'unavailable', errorCode(error), errorMessage(error), { indexPaused: true, querySource: queries.primary.source }));
    }
  }
  if (!queries.focus.text) {
    channels.push(channelFailure('focus.lexical', 'skipped', null, 'no-focus-fields', { sources: queries.focus.sources }));
  } else if (!index || typeof index.searchLexical !== 'function') {
    channels.push(channelFailure('focus.lexical', 'unavailable', 'RELEVANCE_CHANNEL_UNAVAILABLE', 'searchLexical is unavailable', { sources: queries.focus.sources }));
  } else {
    try {
      const raw = index.searchLexical(queries.focus.text, { ...searchFilters, states: ['active'], limit: candidatePool });
      const normalized = normalizeChannelCandidates(raw, 'focus.lexical', candidatePool);
      if (normalized.error) {
        channels.push(channelFailure('focus.lexical', 'invalid', 'RELEVANCE_CHANNEL_INVALID', normalized.error, { sources: queries.focus.sources }));
      } else {
        channels.push({ id: 'focus.lexical', status: 'ok', code: null, reason: null, count: normalized.candidates.length, candidates: normalized.candidates, sources: queries.focus.sources });
      }
    } catch (error) {
      channels.push(channelFailure('focus.lexical', 'unavailable', errorCode(error), errorMessage(error), { sources: queries.focus.sources }));
    }
  }
  return channels;
}

function channelSummary(channel) {
  const out = {
    id: channel.id,
    status: channel.status,
    count: channel.count,
    code: channel.code ?? null,
    reason: channel.reason ?? null,
  };
  if (channel.querySource !== undefined) out.querySource = channel.querySource;
  if (channel.sources !== undefined) out.sources = Object.freeze([...channel.sources]);
  return Object.freeze(out);
}

function normalizeDedupePart(value) {
  if (typeof value !== 'string') return '';
  try {
    let out = '';
    for (const char of value.normalize('NFKC').toLowerCase()) {
      // Keep technical symbols such as +, $, and #. Unicode classifies # as Po, so it is
      // explicitly exempted from punctuation deletion to keep C# distinct from C.
      if (char === '#' || !/[\s\p{P}]/u.test(char)) out += char;
    }
    return out;
  } catch { return ''; }
}

function contentKeyOf(candidate) {
  const fields = Array.isArray(candidate.dedupeFields) && candidate.dedupeFields.length > 0
    ? candidate.dedupeFields.map(normalizeDedupePart)
    : [normalizeDedupePart(candidate.text)];
  if (fields.every((field) => field.length === 0)) return 'node\u0000' + candidate.nodeId;
  return JSON.stringify([candidate.materialKind, normalizeDedupePart(candidate.scope), ...fields]);
}

function evidenceOrder(channel) {
  const index = CHANNEL_ORDER.indexOf(channel);
  return index === -1 ? CHANNEL_ORDER.length : index;
}

function compareExcluded(left, right) {
  const scoreOrder = (right.confidence ?? 0) - (left.confidence ?? 0);
  if (scoreOrder !== 0) return scoreOrder;
  return left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0;
}

export function selectSemanticCandidates({
  snapshot, index, describeCandidate, maxItems = 3,
  candidatePool = RELEVANCE_CANDIDATE_POOL, maxExcluded = RELEVANCE_MAX_EXCLUDED,
  filters = {}, materialKinds = undefined,
} = {}) {
  const allowedKinds = Array.isArray(materialKinds) && materialKinds.length > 0 ? new Set(materialKinds.filter((kind) => typeof kind === 'string' && kind.length > 0)) : null;
  const queries = buildSelectionQueries(snapshot);
  const base = {
    selectionVersion: SEMANTIC_SELECTION_VERSION,
    querySource: queries.primary.source,
    channels: Object.freeze([]),
    items: Object.freeze([]),
    excluded: Object.freeze([]),
  };
  if (queries.primary.text.length === 0) {
    return { ...base, status: 'empty', code: null, reason: 'no-query' };
  }
  const pool = Number.isSafeInteger(candidatePool) && candidatePool > 0 ? candidatePool : RELEVANCE_CANDIDATE_POOL;
  const searchFilters = {};
  if (isPlainObject(filters)) {
    for (const key of ['scope', 'environment', 'asOf']) if (filters[key] !== undefined) searchFilters[key] = filters[key];
  }
  const channels = collectChannels(index, queries, pool, searchFilters);
  const summaries = Object.freeze(channels.map(channelSummary));
  const lexicalOk = channels[0].status === 'ok';
  const semanticOk = channels[1].status === 'ok';
  const primaryCount = (lexicalOk ? 1 : 0) + (semanticOk ? 1 : 0);
  if (primaryCount === 0) {
    const paused = channels.find((channel) => channel.indexPaused === true && channel.status === 'unavailable');
    if (paused) {
      return { ...base, channels: summaries, status: 'paused', code: paused.code ?? 'INDEX_UNAVAILABLE', reason: paused.reason ?? 'index retrieval is paused' };
    }
    return { ...base, channels: summaries, status: 'unavailable', code: 'RELEVANCE_CHANNELS_UNAVAILABLE', reason: 'no primary retrieval channel is available' };
  }
  const byNode = new Map();
  for (const channel of channels) {
    if (channel.status !== 'ok') continue;
    for (const item of channel.candidates) {
      let entry = byNode.get(item.nodeId);
      if (!entry) {
        entry = { nodeId: item.nodeId, evidence: [] };
        byNode.set(item.nodeId, entry);
      }
      const evidence = {
        channel: channel.id,
        score: item.score,
        rank: item.rank,
        reason: item.reason,
      };
      if (channel.id === 'focus.lexical') evidence.sources = Object.freeze([...queries.focus.sources]);
      entry.evidence.push(Object.freeze(evidence));
    }
  }
  const acceptAt = primaryCount === 1 ? RELEVANCE_THRESHOLDS.acceptSingle : RELEVANCE_THRESHOLDS.acceptDual;
  const accepted = [];
  const excludedRaw = [];
  let hasUncertain = false;
  for (const entry of byNode.values()) {
    entry.evidence = Object.freeze(entry.evidence.slice().sort((left, right) => evidenceOrder(left.channel) - evidenceOrder(right.channel) || left.rank - right.rank));
    const evidenceAt = (channel) => entry.evidence.find((item) => item.channel === channel) ?? null;
    const lexicalEvidence = evidenceAt('lexical.query');
    const semanticEvidence = evidenceAt('semantic.query');
    const focusEvidence = evidenceAt('focus.lexical');
    let confidence;
    if (primaryCount === 2) {
      // The semantic cosine is the only comparable numeric confidence. Lexical evidence is a
      // presence/corroboration signal: if lexical is available but did not return this candidate,
      // it only earns half of the semantic score (a missing-evidence penalty, never a bonus).
      const semanticScore = semanticEvidence ? semanticEvidence.score : 0;
      confidence = semanticScore * (lexicalEvidence ? 1 : 0.5);
    } else if (semanticOk) {
      confidence = semanticEvidence ? semanticEvidence.score : 0;
    } else {
      // Lexical-only degradation: BM25-normalized raw magnitude is not comparable across
      // corpora (observed ~1e-6 here), so only a reciprocal-rank confidence is trusted. With
      // the single-channel 0.8 gate only the top lexical hit may pass; rank 2 is a 0.5 abstain.
      confidence = lexicalEvidence ? 1 / lexicalEvidence.rank : 0;
    }
    const focusScore = focusEvidence ? focusEvidence.score : 0;
    const candidate = {
      nodeId: entry.nodeId, confidence, focusScore, evidence: entry.evidence,
    };
    if (confidence < RELEVANCE_THRESHOLDS.rejectBelow) {
      excludedRaw.push({ ...candidate, reason: 'below_threshold' });
    } else if (confidence < acceptAt) {
      hasUncertain = true;
      excludedRaw.push({ ...candidate, reason: 'uncertain' });
    } else {
      accepted.push(candidate);
    }
  }
  accepted.sort((left, right) => (
    right.confidence - left.confidence
    || right.focusScore - left.focusScore
    || (left.nodeId < right.nodeId ? -1 : left.nodeId > right.nodeId ? 1 : 0)
  ));
  const described = [];
  for (const candidate of accepted) {
    let meta = null;
    try {
      meta = typeof describeCandidate === 'function' ? describeCandidate(candidate.nodeId) : null;
    } catch {
      meta = null;
    }
    if (!isPlainObject(meta) || meta.nodeId !== candidate.nodeId || typeof meta.materialKind !== 'string' || meta.materialKind.length === 0
      || typeof meta.typeId !== 'string' || meta.typeId.length === 0 || !Number.isSafeInteger(meta.revision) || meta.revision < 1) {
      excludedRaw.push({ ...candidate, reason: 'unusable' });
      continue;
    }
    if (allowedKinds !== null && !allowedKinds.has(meta.materialKind)) {
      excludedRaw.push({ ...candidate, reason: 'material_kind_filtered' });
      continue;
    }
    described.push({
      ...candidate,
      revision: meta.revision,
      typeId: meta.typeId,
      materialKind: meta.materialKind,
      scope: typeof meta.scope === 'string' ? meta.scope : '',
      text: typeof meta.text === 'string' ? meta.text : '',
      dedupeFields: Array.isArray(meta.dedupeFields) ? meta.dedupeFields.filter((field) => typeof field === 'string') : null,
    });
  }
  const clusters = new Map();
  const deduped = [];
  for (const candidate of described) {
    const key = contentKeyOf(candidate);
    const representative = clusters.get(key);
    if (representative) {
      excludedRaw.push({
        nodeId: candidate.nodeId,
        confidence: candidate.confidence,
        focusScore: candidate.focusScore,
        evidence: candidate.evidence,
        reason: 'duplicate_cluster',
        duplicateOf: representative.nodeId,
      });
      continue;
    }
    clusters.set(key, candidate);
    deduped.push(candidate);
  }
  const limit = Number.isSafeInteger(maxItems) && maxItems > 0 ? maxItems : 3;
  const selected = deduped.slice(0, limit);
  for (const candidate of deduped.slice(limit)) {
    excludedRaw.push({
      nodeId: candidate.nodeId,
      confidence: candidate.confidence,
      focusScore: candidate.focusScore,
      evidence: candidate.evidence,
      reason: 'limit_exceeded',
      ...(candidate.revision === undefined ? {} : { revision: candidate.revision }),
    });
  }
  const items = Object.freeze(selected.map((candidate) => Object.freeze({
    nodeId: candidate.nodeId,
    revision: candidate.revision,
    typeId: candidate.typeId,
    materialKind: candidate.materialKind,
    confidence: candidate.confidence,
    evidence: candidate.evidence,
  })));
  const excludedSorted = excludedRaw.slice().sort(compareExcluded);
  const excludedCap = Number.isSafeInteger(maxExcluded) && maxExcluded >= 0 ? maxExcluded : RELEVANCE_MAX_EXCLUDED;
  const excluded = Object.freeze(excludedSorted.slice(0, excludedCap).map((candidate) => Object.freeze({
    nodeId: candidate.nodeId,
    confidence: candidate.confidence,
    focusScore: candidate.focusScore,
    evidence: candidate.evidence,
    reason: candidate.reason,
    ...(candidate.duplicateOf === undefined ? {} : { duplicateOf: candidate.duplicateOf }),
    ...(candidate.revision === undefined ? {} : { revision: candidate.revision }),
  })));
  if (items.length > 0) {
    return { ...base, channels: summaries, status: 'ok', code: null, reason: null, items, excluded };
  }
  if (hasUncertain && excludedRaw.some((candidate) => candidate.reason === 'uncertain')) {
    return { ...base, channels: summaries, status: 'abstain', code: 'RELEVANCE_ABSTAIN', reason: 'uncertain', excluded };
  }
  let reason = 'no-candidates';
  if (excludedRaw.length > 0) {
    if (excludedRaw.some((candidate) => candidate.reason === 'unusable')) reason = 'no-usable-materials';
    else if (excludedRaw.some((candidate) => candidate.reason === 'below_threshold')) reason = 'below_threshold';
  }
  return { ...base, channels: summaries, status: 'empty', code: null, reason, excluded };
}
