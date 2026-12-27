// M7.2c2 pure experience distill assessor (experience-distill-v1).
// Heuristics only: no LLM, no self-rating/confidence, no writes. Accept requires transferable
// practice, conditions/boundary, explicit scope, original user/tool excerpt, and source role.
import { createHash } from 'node:crypto';

export const EXPERIENCE_DISTILL_POLICY_VERSION = 'experience-distill-v1';
export const EXPERIENCE_DISTILL_ROUTES = Object.freeze(['rule', 'memory', 'skill']);
export const EXPERIENCE_DISTILL_EMBEDDING_GRAY = 0.85;
export const EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE = 0.95;
export const EXPERIENCE_DISTILL_SOURCE_ROLES = Object.freeze(['user', 'tool']);

const DATA_FIELDS = new Set(['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence', 'environment', 'validFrom', 'validUntil']);
const KIND_ROUTES = new Map([['rule', 'rule'], ['memory', 'memory'], ['skill', 'skill']]);
const EVENT_LOG_KINDS = new Set(['event', 'event.log', 'conversation.transcript', 'transcript']);
const EVENT_LOG_LINE = /(^|\n)\s*(user|assistant|user message|assistant message|用户|助手)\s*[:：]/iu;
const EVENT_LOG_START = /^(today|yesterday|earlier|just now|this turn|in this session)\b|^(今天|昨天|刚才|刚刚|本轮|这次会话|之前我们)/iu;
const PRACTICE_MARKER = /\b(when|whenever|if|before|after|always|never|prefer|avoid|use|check|verify|ensure|remember|should|must|need to|first|then)\b|当|如果|之前|之后|先|再|避免|必须|应当|应该|不要|记得|优先|每次|不要忘记/u;
const CONDITION_MARKER = /\b(when|whenever|if|unless|in case)\b|当|如果|除非|在.{0,12}时/iu;
const SUMMARY_ROLES = new Set(['assistant', 'model', 'summary']);
const SKIP_SOURCE_KINDS = new Set(['engram-disclosure', 'engram-rule-recall', 'system', 'developer']);

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function hasOwn(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
function codePointLength(value) { return [...value].length; }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function canonicalText(value) { return value.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase(); }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function result(decision, reasons, extra = {}) {
  const sources = Array.isArray(extra.sources) ? extra.sources : [];
  return deepFreeze({
    decision, reasons: [...reasons], policyVersion: EXPERIENCE_DISTILL_POLICY_VERSION,
    route: extra.route ?? null, data: extra.data ?? null, sourceRef: extra.sourceRef ?? null,
    sourceRefs: [...(extra.sourceRefs ?? [])],
    excerpt: extra.excerpt ?? null, independenceKey: extra.independenceKey ?? null,
    canonicalText: extra.canonicalText ?? null, digest: extra.digest ?? null,
    sourceRefHash: extra.sourceRefHash ?? null, excerptHash: extra.excerptHash ?? null,
    sources,
    mergeTargetId: extra.mergeTargetId ?? null,
    sourceRole: extra.sourceRole ?? null,
    conditions: [...(extra.conditions ?? [])],
    claimedOutcomeUsed: false,
  });
}
function validDataShape(data) {
  if (!isPlainObject(data)) return 'data must be a plain object';
  if (!hasOwn(data, 'text') || !text(data.text)) return 'data.text must be a non-empty string';
  if (codePointLength(data.text.trim()) > 4000) return 'data.text is too long';
  for (const [field, max] of [['title', 120], ['theme', 120], ['scope', 160], ['environment', 160]]) {
    if (!hasOwn(data, field) || data[field] === undefined) continue;
    if (field === 'scope' && data[field] === '') continue;
    if (typeof data[field] !== 'string' || codePointLength(data[field]) < 1 || codePointLength(data[field]) > max) return 'invalid ' + field;
  }
  for (const field of ['conditions', 'tags']) {
    if (!hasOwn(data, field) || data[field] === undefined) continue;
    if (!Array.isArray(data[field]) || data[field].length > 16) return 'invalid ' + field;
    for (const item of data[field]) if (typeof item !== 'string' || codePointLength(item) < 1 || codePointLength(item) > 40) return 'invalid ' + field;
  }
  if (hasOwn(data, 'confidence') && data.confidence !== undefined) {
    if (typeof data.confidence !== 'number' || !Number.isFinite(data.confidence) || data.confidence < 0 || data.confidence > 1) return 'invalid confidence';
  }
  return null;
}
function textOfBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((block) => block && block.type === 'text' && typeof block.text === 'string').map((block) => block.text).join('\n');
}
// Only original user messages and actual tool results count as source text; assistant/model
// summaries and injected Engram notices are never evidence.
export function experienceDistillSourceTexts(batch) {
  if (!isPlainObject(batch)) return [];
  const out = [];
  if (Array.isArray(batch.events)) {
    for (const event of batch.events) {
      if (!isPlainObject(event)) continue;
      const type = event.type ?? event.kind ?? null;
      if (type === 'user/message' || type === 'user.message') {
        const src = event.data && event.data.source;
        if (src && SKIP_SOURCE_KINDS.has(src.kind)) continue;
        const value = textOfBlocks(event.data && (event.data.content ?? (event.data.message && event.data.message.content)));
        if (text(value)) out.push({ role: 'user', text: value });
      } else if (type === 'tool/result' || type === 'tool.result' || type === 'model.tool.result' || type === 'tool_result') {
        const data = event.data ?? event;
        const value = typeof data === 'string' ? data : JSON.stringify(data);
        if (text(value)) out.push({ role: 'tool', text: value });
      }
    }
  }
  if (out.length === 0 && Array.isArray(batch.messages)) {
    for (const message of batch.messages) {
      if (!isPlainObject(message)) continue;
      const role = message.role;
      if (role !== 'user' && role !== 'tool') continue;
      const value = typeof message.text === 'string' ? message.text : textOfBlocks(message.content);
      if (text(value)) out.push({ role, text: value });
    }
  }
  return out;
}

// assessDistillCandidate(item, context): item is a sleep item or {candidate:{...}}.
export function assessDistillCandidate(input, context = {}) {
  let candidate = input;
  let ctx = isPlainObject(context) ? context : {};
  if (isPlainObject(input) && isPlainObject(input.candidate)) {
    candidate = input.candidate;
    ctx = { ...input, ...ctx, candidate: undefined };
  }
  if (!isPlainObject(candidate)) return result('reject', ['invalid-candidate']);
  const data = isPlainObject(candidate.data) ? candidate.data : candidate;
  // Non-experience shapes are routed, never captured: zero nodes are written for a route.
  const shape = candidate.shape ?? candidate.route ?? candidate.kind ?? null;
  if (typeof shape === 'string' && KIND_ROUTES.has(shape)) return result('route', ['routed-to-' + KIND_ROUTES.get(shape)], { route: KIND_ROUTES.get(shape) });
  if ((typeof candidate.kind === 'string' && (candidate.kind.startsWith('rule.') || candidate.kind === 'rule.directive'))) return result('route', ['routed-to-rule'], { route: 'rule' });
  if (typeof candidate.kind === 'string' && candidate.kind.startsWith('memory.')) return result('route', ['routed-to-memory'], { route: 'memory' });
  if (typeof candidate.kind === 'string' && candidate.kind.startsWith('skill.')) return result('route', ['routed-to-skill'], { route: 'skill' });
  if (typeof candidate.kind === 'string' && !['experience', 'experience.lesson', 'experience.lesson@1'].includes(candidate.kind)) return result('reject', ['wrong-candidate-kind']);
  if (EVENT_LOG_KINDS.has(candidate.kind) || EVENT_LOG_KINDS.has(candidate.shape) || candidate.eventStream === true) return result('reject', ['event-log-not-practice']);
  // Model self-report / self-rating is never evidence.
  if (candidate.selfRated === true || candidate.selfRating === true || candidate.selfEvaluation === true || candidate.modelClaimed === true
    || candidate.evidenceKind === 'model-summary' || candidate.evidenceSource === 'model' || candidate.actor === 'model-self-report' || ctx.sourceKind === 'model') {
    return result('reject', ['model-self-report-not-evidence']);
  }
  if (hasOwn(data, 'observedOutcome') || hasOwn(data, 'outcome') || hasOwn(data, 'selfRating') || hasOwn(data, 'confidenceSource')) return result('reject', ['claimed-outcome-not-evidence']);
  const shapeRoute = (typeof data.kind === 'string' && KIND_ROUTES.has(data.kind)) ? KIND_ROUTES.get(data.kind) : (Array.isArray(data.steps) ? 'skill' : null);
  if (shapeRoute !== null) return result('route', ['routed-to-' + shapeRoute], { route: shapeRoute });
  const sourceRole = candidate.excerptRole ?? candidate.sourceRole ?? ctx.excerptRole ?? ctx.sourceRole ?? null;
  if (typeof sourceRole === 'string' && SUMMARY_ROLES.has(sourceRole.toLowerCase())) return result('reject', ['assistant-summary-not-original'], { sourceRole });
  const baseRef = candidate.sourceRef ?? ctx.sourceRef;
  const refs = [];
  for (const value of [...(Array.isArray(candidate.sourceRefs) ? candidate.sourceRefs : []), ...(Array.isArray(ctx.sourceRefs) ? ctx.sourceRefs : []), baseRef]) {
    if (text(value) && !refs.includes(value)) refs.push(value);
  }
  const sourceRef = refs.length > 0 ? refs[0] : null;
  const excerpt = candidate.excerpt ?? ctx.excerpt;
  if (!text(sourceRef) || codePointLength(sourceRef) > 512 || refs.some((refValue) => codePointLength(refValue) > 512)) return result('needs-evidence', ['missing-source-ref'], { sourceRole });
  if (!text(excerpt) || codePointLength(excerpt) > 2000) return result('needs-evidence', ['missing-excerpt'], { sourceRole });
  const sourceRefHash = sha256(sourceRef);
  const excerptHash = sha256(excerpt);
  let rawTexts = null;
  if (typeof ctx.sourceText === 'string') rawTexts = [ctx.sourceText];
  else if (Array.isArray(ctx.sourceTexts)) rawTexts = ctx.sourceTexts.filter((item) => typeof item === 'string');
  else if (Array.isArray(ctx.events)) rawTexts = experienceDistillSourceTexts({ events: ctx.events }).map((item) => item.text);
  else if (ctx.batch !== undefined) rawTexts = experienceDistillSourceTexts(ctx.batch).map((item) => item.text);
  else if (candidate.batch !== undefined) rawTexts = experienceDistillSourceTexts(candidate.batch).map((item) => item.text);
  const roleVerified = candidate.sourceRole === 'user' || candidate.sourceRole === 'tool' || candidate.excerptRole === 'user' || candidate.excerptRole === 'tool' || sourceRole === 'user' || sourceRole === 'tool';
  if (rawTexts !== null) {
    if (rawTexts.length === 0) return result('needs-evidence', ['no-original-role-source'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, sourceRole });
    if (!rawTexts.some((value) => value.includes(excerpt))) return result('needs-evidence', ['excerpt-not-in-source'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, sourceRole });
  } else if (!(candidate.excerptVerified === true || candidate.excerptSource === 'original' || ctx.excerptSource === 'original' || roleVerified)) {
    return result('needs-evidence', ['excerpt-unverified'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, sourceRole });
  }
  if (typeof data.text !== 'string' || !isPlainObject(data)) return result('reject', ['invalid-data'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  const textValue = data.text.trim();
  if (textValue.length === 0) return result('reject', ['invalid-data'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  for (const key of Object.keys(data)) if (!DATA_FIELDS.has(key)) return result('reject', ['invalid-data'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  const shapeIssue = validDataShape(data);
  if (shapeIssue !== null) return result('reject', ['invalid-data'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  if (EVENT_LOG_LINE.test(textValue) || EVENT_LOG_START.test(textValue)) return result('reject', ['event-log-not-practice'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  const conditions = Array.isArray(data.conditions) ? data.conditions.filter((item) => text(item)) : [];
  if (!PRACTICE_MARKER.test(textValue)) return result('reject', ['not-transferable-practice'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  if (!text(data.scope)) return result('needs-evidence', ['missing-scope'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  if (conditions.length === 0 && !CONDITION_MARKER.test(textValue)) return result('needs-evidence', ['missing-conditions-boundary'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash });
  const canonical = canonicalText(textValue);
  const digest = sha256(EXPERIENCE_DISTILL_POLICY_VERSION + '\u0000' + canonical);
  const sources = refs.map((refValue) => {
    const refHash = sha256(refValue);
    const key = 'source:' + refHash;
    return Object.freeze({ sourceRef: refValue, sourceRefHash: refHash, independenceKey: key, excerpt, excerptHash });
  });
  const independenceKey = sources[0].independenceKey;
  const similarity = typeof ctx.embeddingSimilarity === 'number' ? ctx.embeddingSimilarity : (typeof candidate.embeddingSimilarity === 'number' ? candidate.embeddingSimilarity : null);
  const mergeId = text(ctx.mergeTargetId) ? ctx.mergeTargetId : (text(candidate.mergeTargetId) ? candidate.mergeTargetId : null);
  const existingCandidates = Array.isArray(ctx.existingCandidates) ? ctx.existingCandidates.filter((item) => isPlainObject(item)) : [];
  let mergeTargetId = null;
  for (const existing of existingCandidates) {
    const existingId = text(existing.nodeId) ? existing.nodeId : (text(existing.id) ? existing.id : null);
    if (existingId === null || (existing.state !== undefined && existing.state !== 'candidate')) continue;
    if (typeof existing.text === 'string' && canonicalText(existing.text) === canonical) { mergeTargetId = existingId; break; }
  }
  if (mergeTargetId === null && similarity !== null && Number.isFinite(similarity) && similarity >= EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE) {
    if (mergeId !== null) mergeTargetId = mergeId;
    else if (existingCandidates.length === 1) {
      const only = existingCandidates[0];
      if (only.state === undefined || only.state === 'candidate') mergeTargetId = text(only.nodeId) ? only.nodeId : (text(only.id) ? only.id : null);
    }
  }
  if (mergeTargetId !== null) return result('merge', ['duplicate-exact-merge'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest, sources, independenceKey, mergeTargetId, conditions });
  const existingTexts = Array.isArray(ctx.existingTexts) ? ctx.existingTexts : (Array.isArray(candidate.existingTexts) ? candidate.existingTexts : []);
  for (const existing of existingTexts) {
    if (typeof existing === 'string' && canonicalText(existing) === canonical) return result('reject', ['duplicate-exact'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest, sources, independenceKey });
  }
  const existingDigests = Array.isArray(ctx.existingDigests) ? ctx.existingDigests : [];
  if (existingDigests.includes(digest)) return result('reject', ['duplicate-exact'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest, sources, independenceKey });
  if (similarity !== null && Number.isFinite(similarity)) {
    if (similarity >= EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE) return result('needs-evidence', ['duplicate-embedding-similar'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest, sources, independenceKey });
    if (similarity >= EXPERIENCE_DISTILL_EMBEDDING_GRAY) return result('needs-evidence', ['gray-band-embedding'], { sourceRef, sourceRefs: refs, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest, sources, independenceKey });
  }
  const clean = {};
  for (const key of Object.keys(data)) if (DATA_FIELDS.has(key) && data[key] !== undefined) clean[key] = data[key];
  clean.text = textValue;
  const role = sourceRole === 'user' || sourceRole === 'tool' ? sourceRole : (rawTexts !== null ? 'user' : 'original');
  return result('accept', ['transferable-practice', 'conditions-boundary', 'scope-present', 'original-excerpt'], {
    data: clean, sourceRef, sourceRefs: refs, excerpt, independenceKey, canonicalText: canonical, digest, sourceRefHash, excerptHash, sources, sourceRole: role, conditions,
  });
}
