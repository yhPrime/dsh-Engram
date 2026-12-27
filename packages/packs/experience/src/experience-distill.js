// M7.2c1 pure experience distill assessor (experience-distill-v1).
// Heuristics only: no LLM, no self-rating/confidence, no writes. Accept requires a transferable
// practice, an explicit scope, an original sourceRef plus excerpt that exists in the source.
import { createHash } from 'node:crypto';

export const EXPERIENCE_DISTILL_POLICY_VERSION = 'experience-distill-v1';
export const EXPERIENCE_DISTILL_ROUTES = Object.freeze(['rule', 'memory', 'skill']);
export const EXPERIENCE_DISTILL_EMBEDDING_GRAY = 0.85;
export const EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE = 0.95;

const DATA_FIELDS = new Set(['text', 'title', 'theme', 'conditions', 'tags', 'scope', 'confidence', 'environment', 'validFrom', 'validUntil']);
const KIND_ROUTES = new Map([['rule', 'rule'], ['memory', 'memory'], ['skill', 'skill']]);
const EVENT_LOG_KINDS = new Set(['event', 'event.log', 'conversation.transcript', 'transcript']);
const EVENT_LOG_LINE = /(^|\n)\s*(user|assistant|user message|assistant message|用户|助手)\s*[:：]/iu;
const EVENT_LOG_START = /^(today|yesterday|earlier|just now|this turn|in this session)\b|^(今天|昨天|刚才|刚刚|本轮|这次会话|之前我们)/iu;
const PRACTICE_MARKER = /\b(when|whenever|if|before|after|always|never|prefer|avoid|use|check|verify|ensure|remember|should|must|need to|first|then)\b|当|如果|之前|之后|先|再|避免|必须|应当|应该|不要|记得|优先|每次|不要忘记/u;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function hasOwn(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
function codePointLength(value) { return [...value].length; }
function sha256(value) { return createHash('sha256').update(value).digest('hex'); }
function canonicalText(value) { return value.replace(/\s+/gu, ' ').trim().toLowerCase(); }
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}
function result(decision, reasons, extra = {}) {
  return deepFreeze({
    decision, reasons: [...reasons], policyVersion: EXPERIENCE_DISTILL_POLICY_VERSION,
    route: extra.route ?? null, data: extra.data ?? null, sourceRef: extra.sourceRef ?? null,
    excerpt: extra.excerpt ?? null, independenceKey: extra.independenceKey ?? null,
    canonicalText: extra.canonicalText ?? null, digest: extra.digest ?? null,
    sourceRefHash: extra.sourceRefHash ?? null, excerptHash: extra.excerptHash ?? null,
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

// assessDistillCandidate(item, context): both arguments are optional-shaped; item is a sleep item
// or {candidate:{...}, sourceText, batch, existingTexts, embeddingSimilarity,...}.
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
  if (typeof candidate.kind === 'string' && candidate.kind.startsWith('rule.') || candidate.kind === 'rule.directive') return result('route', ['routed-to-rule'], { route: 'rule' });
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
  const sourceRef = candidate.sourceRef ?? ctx.sourceRef;
  const excerpt = candidate.excerpt ?? ctx.excerpt;
  if (!text(sourceRef) || codePointLength(sourceRef) > 512) return result('needs-evidence', ['missing-source-ref']);
  if (!text(excerpt) || codePointLength(excerpt) > 2000) return result('needs-evidence', ['missing-excerpt']);
  const sourceRefHash = sha256(sourceRef);
  const excerptHash = sha256(excerpt);
  // The excerpt must be literally present in the original source when the source text is available.
  let haystack = null;
  if (typeof ctx.sourceText === 'string') haystack = ctx.sourceText;
  else if (Array.isArray(ctx.sourceTexts)) haystack = ctx.sourceTexts.filter((item) => typeof item === 'string').join('\n');
  else if (ctx.batch !== undefined) { try { haystack = JSON.stringify(ctx.batch); } catch { haystack = null; } }
  else if (candidate.batch !== undefined) { try { haystack = JSON.stringify(candidate.batch); } catch { haystack = null; } }
  if (haystack !== null) {
    if (!haystack.includes(excerpt)) return result('needs-evidence', ['excerpt-not-in-source'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  } else if (!(candidate.excerptVerified === true || candidate.excerptSource === 'original' || ctx.excerptSource === 'original')) {
    return result('needs-evidence', ['excerpt-unverified'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  }
  if (typeof data.text !== 'string') return result('reject', ['invalid-data'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  const textValue = data.text.trim();
  if (textValue.length === 0) return result('reject', ['invalid-data'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  if (!isPlainObject(data)) return result('reject', ['invalid-data'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  for (const key of Object.keys(data)) if (!DATA_FIELDS.has(key)) return result('reject', ['invalid-data'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  const shapeIssue = validDataShape(data);
  if (shapeIssue !== null) return result('reject', ['invalid-data'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  if (EVENT_LOG_LINE.test(textValue) || EVENT_LOG_START.test(textValue)) return result('reject', ['event-log-not-practice'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  const conditions = Array.isArray(data.conditions) ? data.conditions.filter((item) => text(item)) : [];
  if (!PRACTICE_MARKER.test(textValue)) return result('reject', ['not-transferable-practice'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  if (!text(data.scope)) return result('needs-evidence', ['missing-scope'], { sourceRef, excerpt, sourceRefHash, excerptHash });
  const canonical = canonicalText(textValue);
  const digest = sha256(EXPERIENCE_DISTILL_POLICY_VERSION + '\u0000' + canonical);
  const existingTexts = Array.isArray(ctx.existingTexts) ? ctx.existingTexts : (Array.isArray(candidate.existingTexts) ? candidate.existingTexts : []);
  for (const existing of existingTexts) {
    if (typeof existing === 'string' && canonicalText(existing) === canonical) return result('reject', ['duplicate-exact'], { sourceRef, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest });
  }
  const existingDigests = Array.isArray(ctx.existingDigests) ? ctx.existingDigests : [];
  if (existingDigests.includes(digest)) return result('reject', ['duplicate-exact'], { sourceRef, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest });
  const similarity = typeof ctx.embeddingSimilarity === 'number' ? ctx.embeddingSimilarity : (typeof candidate.embeddingSimilarity === 'number' ? candidate.embeddingSimilarity : null);
  if (similarity !== null && Number.isFinite(similarity)) {
    if (similarity >= EXPERIENCE_DISTILL_EMBEDDING_DUPLICATE) return result('needs-evidence', ['duplicate-embedding-similar'], { sourceRef, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest });
    if (similarity >= EXPERIENCE_DISTILL_EMBEDDING_GRAY) return result('needs-evidence', ['gray-band-embedding'], { sourceRef, excerpt, sourceRefHash, excerptHash, canonicalText: canonical, digest });
  }
  let independenceKey = null;
  if (text(candidate.independenceKey)) independenceKey = candidate.independenceKey;
  else if (text(candidate.eventId)) independenceKey = 'event:' + candidate.eventId;
  else if (text(candidate.sessionId)) independenceKey = 'session:' + candidate.sessionId;
  else if (text(ctx.independenceKey)) independenceKey = ctx.independenceKey;
  else if (text(ctx.eventId)) independenceKey = 'event:' + ctx.eventId;
  else if (text(ctx.sessionId)) independenceKey = 'session:' + ctx.sessionId;
  else independenceKey = 'source:' + sourceRefHash;
  const clean = {};
  for (const key of Object.keys(data)) if (DATA_FIELDS.has(key) && data[key] !== undefined) clean[key] = data[key];
  clean.text = textValue;
  return result('accept', ['transferable-practice', 'scope-present', 'original-excerpt'], {
    data: clean, sourceRef, excerpt, independenceKey, canonicalText: canonical, digest, sourceRefHash, excerptHash,
  });
}
