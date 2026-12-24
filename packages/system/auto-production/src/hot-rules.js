// plan: M2c-2a built-in deterministic hot rules. Explicit remember/correct/forget commands in an
// inline event text become local candidates only; no model is called and ambiguous text yields
// zero candidates. The runtime still owns validation, attribution and persistence.
export const BUILTIN_HOT_RULES_EXTRACTOR_ID = 'builtin-hot-rules';
export const BUILTIN_HOT_RULES_POLICY_VERSION = 'hot-rules-v0';
const MAX_TEXT_LENGTH = 16000;
const REMEMBER = 'remember';
const CORRECT = 'correct';
const FORGET = 'forget';

function plainTarget(raw) {
  if (typeof raw !== 'string') return null;
  let text = raw.trim();
  text = text.replace(/^[\s:：,，、\-—]+/u, '').trim();
  if (text.length >= 2) {
    const first = text[0];
    const last = text[text.length - 1];
    if ((first === '“' && last === '”') || (first === '‘' && last === '’') || (first === '"' && last === '"') || (first === "'" && last === "'")) {
      text = text.slice(1, -1).trim();
    }
  }
  text = text.replace(/[。.]+$/u, '').trim();
  if (text.length === 0 || text.length > 4000) return null;
  if (!/[\p{L}\p{N}]/u.test(text)) return null;
  return text;
}

function isQuestion(text) {
  return /[?？]\s*$/u.test(text);
}

function matchCommand(source) {
  // Return the first explicit imperative from the start of the message. Anything else is
  // intentionally unparsed rather than guessed. Order is remember, correct, forget.
  let match = /^(?:please\s+|pls\s+)?remember(?=\s|[:：,，\-—]|$)(?:\s+(?:that|this))?\s*[:：,，\-—]?\s*(.+)$/isu.exec(source);
  if (match) return { operation: REMEMBER, target: plainTarget(match[1]) };
  match = /^(?:请\s*)?记住(?:\s*[:：,，、\-—]\s*|\s*)(.+)$/u.exec(source);
  if (match) {
    if (match[1].startsWith('了')) return null;
    return { operation: REMEMBER, target: plainTarget(match[1]) };
  }
  match = /^(?:please\s+)?correct(?:\s+(?:that|this|it)(?:\s+to\b\s*[:：]?\s*|\s*[:：,，\-—]\s*|\s+)|(?:\s+to\s+)|(?:\s*[:：,，\-—]\s*))(.+)$/isu.exec(source);
  if (match) return { operation: CORRECT, target: plainTarget(match[1]) };
  match = /^(?:请\s*)?(?:(?:更正|改正)\s*(?:(?:为|成)\s*[:：]?|[:：,，、\-—]\s*|\s+)|改\s*(?:(?:为|成)\s*[:：]?|[:：,，、\-—]\s*))(.+)$/u.exec(source);
  if (match) return { operation: CORRECT, target: plainTarget(match[1]) };
  match = /^(?:please\s+|pls\s+)?forget(?=\s|[:：,，\-—]|$)(?:\s+(?:about|that|this))?\s*[:：,，\-—]?\s*(.+)$/isu.exec(source);
  if (match) return { operation: FORGET, target: plainForgetTarget(match[1]) };
  // Chinese forget/forget-about requires an explicit instruction separator (whitespace or
  // punctuation) after the verb. A bare narrative such as 忘记带伞 must never become a command.
  match = /^(?:请\s*)?(?:忘记|忘掉)(?:\s*[:：,，、\-—]\s*|\s+)(.+)$/u.exec(source);
  if (match) {
    if (match[1].startsWith('了') || match[1].endsWith('了')) return null;
    return { operation: FORGET, target: plainForgetTarget(match[1]) };
  }
  return null;
}

function plainForgetTarget(raw) {
  const target = plainTarget(raw);
  if (target === null) return null;
  const weak = target.toLowerCase();
  if (['it', 'that', 'this', 'them', 'about it', 'about that', 'about this', '这个', '那个', '它', '这件事', '那件事', '这事', '那事', '吧'].includes(weak)) return null;
  return target;
}

export function extractBuiltinHotRules(context) {
  if (!context || typeof context !== 'object') return [];
  const event = context.event && typeof context.event === 'object' ? context.event : null;
  const eventId = typeof context.eventId === 'string' && context.eventId.trim().length > 0
    ? context.eventId : (event && typeof event.eventId === 'string' ? event.eventId : null);
  const rawText = typeof context.text === 'string' ? context.text : (event && typeof event.text === 'string' ? event.text : '');
  if (eventId === null || typeof rawText !== 'string') return [];
  const text = rawText.trim();
  if (text.length === 0 || text.length > MAX_TEXT_LENGTH || isQuestion(text)) return [];
  if (text.includes('<relevant-memories>') || text.includes('<available_skills>')) return [];
  const parsed = matchCommand(text);
  if (!parsed || parsed.target === null) return [];
  // `remember` / `correct` / `forget` are explicit user instructions about a durable preference;
  // the kind tag lets the read-only memory gate classify them without re-guessing the text.
  return [{
    kind: 'memory',
    operation: parsed.operation,
    data: { text: parsed.target, kind: 'preference' },
    sourceRefs: [eventId],
    extractor: BUILTIN_HOT_RULES_EXTRACTOR_ID,
    policyVersion: BUILTIN_HOT_RULES_POLICY_VERSION,
  }];
}

export const builtinHotRulesExtractor = Object.freeze({
  id: BUILTIN_HOT_RULES_EXTRACTOR_ID,
  policyVersion: BUILTIN_HOT_RULES_POLICY_VERSION,
  extractHot(context) { return extractBuiltinHotRules(context); },
  // The default extractor never calls a model. Cold extraction remains an explicit future
  // injection point, so the built-in default returns no cold candidates instead of failing.
  extract(context) { return context && context.mode === 'hot' ? extractBuiltinHotRules(context) : []; },
});
