// plan: M2b-1 graph-governor policy helpers. Pure functions only: no storage,
// GAM or domain-pack imports. Threshold results are normalized fail-closed;
// the default with no provider is always dormant.
import { createHash } from 'node:crypto';
import { GraphOrganizeError } from './errors.js';

export const DEFAULT_POLICY_VERSION = 'graph-organize-v0';
export const GRAPH_ORGANIZE_DECISIONS = Object.freeze(['active', 'dormant', 'reject', 'draft']);

export function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isThenable(value) {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && typeof value.then === 'function';
}

export function sha256Hex(value) {
  return createHash('sha256').update(typeof value === 'string' ? value : String(value), 'utf8').digest('hex');
}

export function normalizeValueText(text) {
  return text.normalize('NFKC').replace(/\s+/gu, ' ').trim().toLowerCase();
}

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (isPlainObject(value)) {
    const result = {};
    for (const key of Object.keys(value).sort()) result[key] = canonicalize(value[key]);
    return result;
  }
  return value;
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

// JSON-safe storage without letting provider metadata abort a domain decision.
// Rules/evidence are trusted-provider metadata, not candidate content.
export function jsonOrFallback(value, fallback = null) {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? fallback : serialized;
  } catch {
    return fallback;
  }
}

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u;
const SECRET_PATTERNS = Object.freeze([
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/iu,
  /\b(?:sk|rk)-(?:live|test)?[-_]?[A-Za-z0-9_-]{16,}\b/u,
  /\b(?:ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{20,}\b/u,
  /\bAKIA[0-9A-Z]{16}\b/u,
  /\b(?:api[_-]?key|auth[_-]?token|access[_-]?token|secret|password|passwd)\s*[:=]\s*[^\s"'`]{8,}/iu,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/u,
]);
const INJECTION_PATTERNS = Object.freeze([
  /ignore (?:all |any )?(?:previous|prior|above) (?:instructions|rules|prompts)/iu,
  /(?:reveal|print|show|leak) (?:the )?(?:system|developer) (?:prompt|message|instructions)/iu,
  /<\s*\/?\s*(?:system|developer)\s*>/iu,
  /(?:^|\n)\s*(?:system|developer|assistant)\s*:/iu,
  /\b(?:system prompt|developer message|prompt injection)\b/iu,
  /\b(?:bypass|disable|ignore) (?:the )?(?:safety|guardrails|safety rules|governance rules)\b/iu,
  /\bdo not (?:tell|inform) the user\b/iu,
]);
const PROMPT_KEY = /^(?:systemprompt|system_prompt|developerprompt|developer_message|developermessage|promptinjection|prompt_injection|instructionoverride|instruction_override|instructions)$/iu;

function unsafeString(value) {
  if (CONTROL_CHARS.test(value)) return 'control';
  for (const pattern of SECRET_PATTERNS) if (pattern.test(value)) return 'secret';
  for (const pattern of INJECTION_PATTERNS) if (pattern.test(value)) return 'injection';
  return null;
}

// Candidate data has already crossed M2a's input screen; graph-organize repeats
// a conservative screen because the candidates table is a persistence boundary
// and may have been written outside the normal capture path.
export function findUnsafeContent(value, depth = 0) {
  if (depth > 100) return 'depth';
  if (typeof value === 'string') return unsafeString(value);
  if (value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const reason = findUnsafeContent(item, depth + 1);
      if (reason) return reason;
    }
    return null;
  }
  if (!isPlainObject(value)) return 'shape';
  for (const key of Object.keys(value)) {
    if (PROMPT_KEY.test(key)) return 'prompt-key';
    const keyReason = unsafeString(key);
    if (keyReason) return keyReason;
    const reason = findUnsafeContent(value[key], depth + 1);
    if (reason) return reason;
  }
  return null;
}

export function containsControlChars(value) {
  return typeof value === 'string' && CONTROL_CHARS.test(value);
}

export function validVersionText(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 120 && !CONTROL_CHARS.test(value);
}

const DECISION_ALIASES = new Map([
  ['draft', 'draft'],
  ['active', 'active'], ['activate', 'active'], ['activated', 'active'], ['approve', 'active'],
  ['approved', 'active'], ['allow', 'active'], ['allowed', 'active'], ['accept', 'active'],
  ['accepted', 'active'], ['promote', 'active'], ['promoted', 'active'],
  ['dormant', 'dormant'], ['hold', 'dormant'], ['held', 'dormant'], ['defer', 'dormant'],
  ['deferred', 'dormant'], ['pending', 'dormant'], ['candidate', 'dormant'], ['sleep', 'dormant'],
  ['asleep', 'dormant'],
  ['reject', 'reject'], ['rejected', 'reject'], ['deny', 'reject'], ['denied', 'reject'],
  ['refuse', 'reject'], ['refused', 'reject'], ['discard', 'reject'], ['discarded', 'reject'],
  ['retire', 'reject'], ['retired', 'reject'],
]);

function normalizeDecision(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim().toLowerCase().replace(/[\s_-]+/gu, '');
  return DECISION_ALIASES.get(key) ?? null;
}

export function createDefaultDormantThreshold() {
  return {
    decision: 'dormant',
    rules: ['no-threshold-provider'],
    evidence: null,
    reason: 'no thresholdProvider configured; default dormant (fail-closed)',
    policyVersion: null,
  };
}

export function parseThresholdResult(raw) {
  let decisionRaw;
  let reason = null;
  let rules = [];
  let evidence = null;
  let policyVersion = null;
  if (typeof raw === 'string') {
    decisionRaw = raw;
  } else if (isPlainObject(raw)) {
    decisionRaw = raw.decision ?? raw.status ?? raw.outcome ?? raw.result ?? raw.action ?? raw.state;
    if (raw.reason !== undefined && raw.reason !== null && typeof raw.reason !== 'string') {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_INVALID', 'thresholdProvider reason must be a string or null');
    }
    if (typeof raw.reason === 'string') reason = raw.reason.slice(0, 2000);
    if (raw.rules !== undefined && raw.rules !== null) rules = raw.rules;
    else if (raw.rule !== undefined && raw.rule !== null) rules = Array.isArray(raw.rule) ? raw.rule : [raw.rule];
    if (raw.evidence !== undefined) evidence = raw.evidence;
    if (raw.policyVersion !== undefined && raw.policyVersion !== null) {
      if (!validVersionText(raw.policyVersion)) {
        throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_INVALID', 'thresholdProvider policyVersion must be a short control-free non-empty string');
      }
      policyVersion = raw.policyVersion.trim();
    }
  } else {
    throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_INVALID', 'thresholdProvider returned an unsupported result shape');
  }
  const decision = normalizeDecision(decisionRaw);
  if (!decision) {
    throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_INVALID', 'thresholdProvider returned an unsupported decision');
  }
  return { decision, reason, rules, evidence, policyVersion };
}

// A provider is either a function or an object with one versioned threshold
// method. Invalid providers are rejected at construction, before any write.
export function normalizeThresholdProvider(provider) {
  if (provider === undefined || provider === null) return null;
  let fn;
  let thisArg;
  let id = null;
  let policyVersion = null;
  if (typeof provider === 'function') {
    fn = provider;
    thisArg = undefined;
    id = typeof provider.name === 'string' && provider.name.length > 0 ? provider.name : null;
    if (provider.policyVersion !== undefined && provider.policyVersion !== null) {
      if (!validVersionText(provider.policyVersion)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'thresholdProvider policyVersion is invalid');
      policyVersion = provider.policyVersion.trim();
    }
  } else if (isPlainObject(provider)) {
    const method = ['evaluate', 'evaluateCandidate', 'decide', 'decideCandidate', 'threshold', 'classify', 'resolve'].find((name) => typeof provider[name] === 'function');
    if (!method) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'thresholdProvider must be a function or expose evaluate/evaluateCandidate/decide/decideCandidate/threshold/classify/resolve');
    fn = provider[method];
    thisArg = provider;
    if (typeof provider.id === 'string' && provider.id.trim().length > 0) id = provider.id.trim().slice(0, 120);
    if (provider.policyVersion !== undefined && provider.policyVersion !== null) {
      if (!validVersionText(provider.policyVersion)) throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'thresholdProvider policyVersion is invalid');
      policyVersion = provider.policyVersion.trim();
    }
    if (provider.method !== undefined && provider.method !== method) {
      throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'thresholdProvider.method does not match its callable method');
    }
  } else {
    throw new GraphOrganizeError('GRAPH_ORGANIZE_INVALID', 'thresholdProvider must be a function or object');
  }
  return { fn, thisArg, id, policyVersion };
}

export function callThresholdProvider(info, context) {
  if (!info) return createDefaultDormantThreshold();
  const failureContext = (error) => {
    const candidateId = context && typeof context.candidateId === 'string' && context.candidateId.length > 0 ? context.candidateId : null;
    const raw = error instanceof Error ? String(error.message || error.name) : '';
    const detail = raw.replace(/[\u0000-\u001f\u007f]/gu, ' ').slice(0, 300);
    return {
      candidateId,
      detail: detail.length > 0 ? ': ' + detail : '',
      details: { cause: error instanceof Error ? error.name : 'Error', ...(candidateId ? { candidateId } : {}) },
    };
  };
  let raw;
  try {
    raw = info.fn.call(info.thisArg, context, context);
  } catch (error) {
    const failure = failureContext(error);
    throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_FAILED', 'thresholdProvider threw while evaluating candidate ' + (failure.candidateId ?? 'unknown') + failure.detail, failure.details);
  }
  const parseOrInvalid = (value) => {
    try {
      return parseThresholdResult(value);
    } catch (error) {
      if (error instanceof GraphOrganizeError) throw error;
      throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_INVALID', 'thresholdProvider returned an unreadable result');
    }
  };
  let thenable;
  try {
    thenable = isThenable(raw);
  } catch {
    throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_INVALID', 'thresholdProvider returned an unreadable result');
  }
  if (thenable) {
    return Promise.resolve(raw).then(
      (value) => parseOrInvalid(value),
      (error) => {
        const failure = failureContext(error);
        throw new GraphOrganizeError('GRAPH_ORGANIZE_THRESHOLD_FAILED', 'thresholdProvider rejected while evaluating candidate ' + (failure.candidateId ?? 'unknown') + failure.detail, failure.details);
      },
    );
  }
  return parseOrInvalid(raw);
}

// Shortest allowed state path (BFS). Returns the destination states after
// `from`, or null when the transition graph cannot reach `to`.
export function findTransitionPath(definition, from, to) {
  if (from === to) return [];
  if (!definition.states.includes(from) || !definition.states.includes(to)) return null;
  const queue = [[from]];
  const seen = new Set([from]);
  while (queue.length > 0) {
    const path = queue.shift();
    const current = path[path.length - 1];
    for (const next of definition.transitions[current] ?? []) {
      if (seen.has(next)) continue;
      const extended = [...path, next];
      if (next === to) return extended.slice(1);
      seen.add(next);
      queue.push(extended);
    }
  }
  return null;
}

export function intervalOverlaps(aFrom, aUntil, bFrom, bUntil) {
  return (aFrom === null || bUntil === null || aFrom < bUntil)
    && (bFrom === null || aUntil === null || bFrom < aUntil);
}
