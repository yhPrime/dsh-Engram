// Rule claim extraction: pure candidate production from committed memory facts or pre-gate memory candidates.
// Nothing here writes a node or a candidate row; activation/deduplication belongs to graph-organize.
import { createHash } from 'node:crypto';

export const RULE_CLAIM_EVIDENCE = 'explicit-user-rule';
export const RULE_CLAIM_EXTRACTOR_ID = 'rule-claim-extractor';
export const RULE_CLAIM_POLICY_VERSION = 'rule-claim-v1';
export const RULE_CLAIM_MAX_TEXT = 4000;
export const RULE_CLAIM_MAX_TITLE = 120;
export const RULE_CLAIM_MAX_CONTEXT = 160;

// M7 S1 fix-3: precision-first two-level claim recognition.
// L1 auto-active needs a same-sentence user subject + strong obligation predicate with no
// assertion-level denial/report/opinion/question and no conditional framing. Strong
// attribution followed by content-level conditional framing is still a rule candidate,
// but is downgraded to L2 ("conditional": true; gate dormant/conditional-review).
// Denial/report/speculation/question yields no candidate. Conditional markers before the
// predicate are outer conditions, not conditional rule content, and also yield no candidate.
const ZH_ASSERTION_DENIALS = [
  /在我看来|依我(?:个人)?看|以我(?:个人)?看|个人认为|我个人认为|我认为|我们(?:个人)?(?:认为|觉得)|我(?:个人)?觉得/u,
  /我(?:个人)?(?:猜|猜测|猜想|推测|怀疑|估计)|据我(?:个人)?(?:了解|所知|观察)/u,
  /据(?:报道|称|传|悉|说)|听说|有(?:人|消息|报道|专家|同事|朋友|网友|媒体)(?:说|称|报道)/u,
  /(?:同事|朋友|家人|领导|老板|别人|他人)(?:说|称|认为|表示|告诉)/u,
  /(?:^|[，,；;。\s])[\u4e00-\u9fff]{1,4}(?:说|称|表示|认为|觉得)[，,：:]/u,
  /用户(?:(?:明确|公开|反复|多次|再三|一再|一直|已经|也|还|都)\s*)?(?:说|称|表示|提到|陈述|声称|透露|反映|认为|觉得)/u,
  /是否|好像|似乎|仿佛/u,
];
const EN_ASSERTION_DENIALS = [
  /\b(?:in\s+my\s+(?:opinion|view)|to\s+my\s+(?:knowledge|mind)|as\s+far\s+as\s+i\s+(?:know|can\s+tell)|from\s+what\s+i\s+can\s+tell)\b/iu,
  /\bi\s+(?:(?:really|also|honestly|personally|just|simply|actually|truly|would|might|may|could|kind\s+of|sort\s+of)\s+)*(?:think|believe|guess|wonder|suspect|suppose|assume|feel|heard|hear|was\s+told)\b/iu,
  /\bit\s+(?:(?:is|was|has\s+been|had\s+been)\s+(?:said|reported|stated?|claimed|believed|suggested|rumou?red|known|heard)|seems|appears)\b/iu,
  /\b(?:there\s+(?:are|is)\s+(?:reports?|claims?|rumou?rs?)|(?:people|they|someone|somebody|everyone|others)\s+(?:say|says|said|claim|claims|claimed|think|thinks|thought|believe|believes|believed)|rumou?r\s+has\s+it|reportedly|allegedly|supposedly|apparently|seemingly|presumably|arguably|barely|hardly|scarcely|merely|unlikely)\b/iu,
  /\b(?:the\s+user|he|she|they)\s+(?:(?:also|really|apparently|clearly|honestly|actually)\s+)?(?:believes?|believed|thinks?|thought|feels?|felt|suspects?|suspected|guesses?|guessed|assumes?|assumed|imagines?|imagined|claims?|claimed|reports?|reported|states?|stated|says?|said|asks?|asked|mentions?|mentioned|notes?|noted|admits?|admitted|wonders?|wondered|doubts?|doubted)\b/iu,
  /\b(?:a|an|one|some|my|our|his|her|their|the)\s+(?:colleague|friend|coworker|assistant|employee|source|witness|expert|report|article|website|document|person)\s+(?:says?|said|states?|stated|claims?|claimed|reports?|reported|thinks?|thought|believes?|believed|told)\b/iu,
  /\bwhether\b/iu,
];
const ZH_HISTORY = /曾经|未曾|不曾/u;
const EN_HISTORY = /\b(?:previously|formerly|in\s+the\s+past)\b/iu;
const EN_EPISTEMIC_MUST = /\b(?:the\s+user|i|we)\s+must\s+be\s+(?:pleased|happy|glad|sad|angry|upset|surprised|amazed|disappointed|satisfied|content|proud|aware|familiar|joking|kidding|excited|worried|confused|right|wrong|honest|frank|clear|mistaken)\b/iu;
const EN_IDIOMATIC_MUST = /\bi\s+must\s+(?:admit|say|confess|acknowledge|agree)\b/iu;
const ZH_QUESTION = /[?？]|(?:吗|呢|吧|么|嘛)[\s。.!！~～]*$/u;
const EN_TAG_QUESTION = /,\s*(?:right|(?:doesn['’]t|does\s+not|isn['’]t|aren['’]t|wasn['’]t|weren['’]t|won['’]t|wouldn['’]t|can['’]t|couldn['’]t|shouldn['’]t|hasn['’]t|haven['’]t|didn['’]t|don['’]t)\s+(?:he|she|it|they|we|i))\s*[.!?。！？]*\s*$/iu;
const EN_INVERTED_QUESTION = /^\s*(?:might|may|could|can|should|would|will|shall|is|are|was|were|does|do|did|has|have|had)\s+(?:the\s+user|i|we|you|he|she|they)\b/iu;
const ZH_CONDITIONALS = [
  /只要|只有|唯有|如果|假如|假使|假若|倘若|要是|若是|万一|除非|一旦|每当|凡是|的时候|若(?!干)/gu,
  /(?<![尽])(?:可能|或许|也许)/gu,
  /在[^，,。；;！!？?\n]{1,80}?(?:时|候)/gu,
  /(?<![应适相妥恰正])当(?![然前地天作中时成场初日下即])/gu,
  /才(?:会|能|可|行)/gu,
];
const EN_CONDITIONALS = [
  /\b(?:if|unless|provided(?:\s+that)?|as\s+long\s+as|so\s+long\s+as|assuming|suppose|supposing|when(?:ever)?|possible|possibly|probably|likely|perhaps|maybe|unlikely|only\s+if|in\s+case|given\s+that|granted\s+that)\b/giu,
  /^\s*with\s+(?=(?:the\s+user|i|we|my|our)\b)/giu,
];

// Chinese: a user subject followed directly (allowing only known attribution adverbs) by
// an affirmative deontic predicate. Bare "要" is deliberately absent; "要求" is present.
const ZH_ATTRIBUTION = /^[\s\u3000]*(?:(?:明确|多次|不断|一直|反复|再次|一再|再三|郑重|正式|特别|强烈|坚决|长期|一贯|向来|始终|现在|如今|也|还|都|已经|曾经|经常|一向|直接|清楚地|明确地|专门|特地|公开)[\s\u3000]*)*(要求|规定|指示|命令|强调|坚持|必须|务必|不许|不准|不允许|禁止|严禁|不得|不要(?!求)|别(?!人|的|处|样|墅)|以后每次|以后都|每次|总是|永远|一律)/u;
const ZH_CUE = /必须|务必|不许|不准|不允许|禁止|严禁|不得|不要(?!求)|(?<![特分等级类识个告性区差])别(?!人|的|处|样|墅)|以后每次|以后都|每次|总是|永远|一律|要求|规定|指示|命令/u;
const ZH_FRAMING = new Set(['强调', '坚持']);
const ZH_POSSESSIVE_GUARD = /不|没|未|别|勿|非|无|否|莫|从|曾|已|总|每|永|也|还|都|就|才|只|仅|一向|向来|始终|一直|经常|反复|多次|明确|公开|已经|曾经|直接|特别|强烈|坚决|长期|一贯|郑重|正式|现在|如今|专门|特地/u;

// English: optional attribution adverbs and perfect auxiliaries, then a deontic predicate.
// "requires" is one of those predicates only because the same sentence has a user subject.
// "specified/instructed/emphasized..." are framing verbs: they qualify only with a real
// obligation cue later in the same sentence (e.g. "has specified that output must ...").
const EN_ADVERBS = '(?:[A-Za-z]+ly|always|also|hereby|again|ever|often)';
const EN_LEAD = '(?:' + EN_ADVERBS + '\\s+)*(?:(?:has|have|had)\\s+(?:' + EN_ADVERBS + '\\s+)*)?';
const EN_DEONTIC = "(?:must|never|should\\s+always|should\\s+never|require(?:s|d)?|requiring|forbid(?:s|den|ding)?|forbade|prohibit(?:s|ed|ing)?|do\\s+not|don[’']t|does\\s+not|doesn[’']t)";
const EN_DIRECT = new RegExp('^\\s*' + EN_LEAD + '(' + EN_DEONTIC + ')\\b', 'iu');
const EN_FRAMING = new RegExp('^\\s*' + EN_LEAD + '(specif(?:y|ies|ied|ying)|instruct(?:s|ed|ing)?|demand(?:s|ed|ing)?|insist(?:s|ed|ing)?|emphasi[sz](?:e|es|ed|ing)|stress(?:es|ed|ing)?)\\b', 'iu');
const EN_CUE = /\b(?:must|never|should\s+always|should\s+never|require(?:s|d)?|requiring|forbid(?:s|den|ding)?|forbade|prohibit(?:s|ed|ing)?|do\s+not|don[’']t|does\s+not|doesn[’']t)\b/iu;
const EN_NEGATED_OBJECT = new RegExp('^\\s+(?:' + EN_ADVERBS + '\\s+)*(?:require|requires|required|requiring|forbid|forbids|forbidden|prohibit|prohibits|prohibited|specify|specifies|specified|instruct|instructed|demand|demanded|insist|insisted|emphasi[sz]e|emphasi[sz]ed|ask|asked|say|said|state|stated|mention|mentioned|report|reported|claim|claimed|want|wants|wanted|need|needs|needed|prefer|prefers|preferred|like|likes|liked|mean|means|meant)\\b', 'iu');
const EN_SUBJECT = /\b(?:the\s+user|we|i|my|our)\b/giu;

const MEMORY_NODE_TYPE_ID = 'memory.fact';
const MEMORY_NODE_SCHEMA_VERSION = 1;
const PRE_GATE_MEMORY_KINDS = new Set(['memory', 'memory.fact', 'memory.fact@1']);
const OPTIONAL_TEXT_FIELDS = ['scope', 'environment'];
const OPTIONAL_INSTANT_FIELDS = ['validFrom', 'validUntil'];

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function hasOwn(value, key) { return Object.prototype.hasOwnProperty.call(value, key); }
function nonBlank(value) { return typeof value === 'string' && value.trim().length > 0; }
function codePointLength(value) { return [...value].length; }
function sha256Hex(value) { return createHash('sha256').update(value, 'utf8').digest('hex'); }
function collapse(value) { return value.trim().replace(/\s+/gu, ' '); }

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key]);
  }
  return value;
}

function sentencesOf(value) {
  const out = [];
  let start = 0;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index];
    const boundary = char === '\n' || '。！？!?；;'.includes(char)
      || (char === '.' && (index + 1 === value.length || /\s/u.test(value[index + 1])));
    if (!boundary) continue;
    const piece = value.slice(start, index + 1).trim();
    if (piece) out.push(piece);
    start = index + 1;
  }
  const tail = value.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

function isAssertionDenied(sentence) {
  if (ZH_QUESTION.test(sentence) || EN_TAG_QUESTION.test(sentence) || EN_INVERTED_QUESTION.test(sentence)) return true;
  if (ZH_HISTORY.test(sentence) || EN_HISTORY.test(sentence)) return true;
  if (EN_EPISTEMIC_MUST.test(sentence) || EN_IDIOMATIC_MUST.test(sentence)) return true;
  return [...ZH_ASSERTION_DENIALS, ...EN_ASSERTION_DENIALS].some((pattern) => pattern.test(sentence));
}

function conditionalOccurrences(sentence) {
  const found = [];
  for (const pattern of [...ZH_CONDITIONALS, ...EN_CONDITIONALS]) {
    for (const match of sentence.matchAll(pattern)) found.push({ index: match.index, token: match[0] });
  }
  return found.sort((left, right) => left.index - right.index);
}

// Return the raw same-sentence attribution + obligation marker with its character span.
// The prefix before a conditional marker distinguishes outer conditions (rejected) from
// conditional content after a strong user obligation (L2 review candidate).
function positiveCandidate(sentence) {
  for (const subject of sentence.matchAll(/(用户|本人|我们|我)/gu)) {
    if (subject[1] === '我' && subject.index > 0 && /[自忘敌]/u.test(sentence[subject.index - 1])) continue;
    const tail = sentence.slice(subject.index + subject[1].length);
    let attributed = ZH_ATTRIBUTION.exec(tail);
    let wholePrefix = subject[1];
    // First-person Chinese possessive: "我的回答必须…"/"本人的输出必须…".
    if (!attributed && ['我', '我们', '本人'].includes(subject[1]) && tail.startsWith('的')) {
      for (let cut = 2; cut <= Math.min(17, tail.length); cut += 1) {
        if (/[\s，,。；;：:！!？?\u3000]/u.test(tail[cut - 1])) break;
        attributed = ZH_ATTRIBUTION.exec(tail.slice(cut));
        if (attributed && ZH_POSSESSIVE_GUARD.test(tail.slice(1, cut))) attributed = null;
        if (attributed) { wholePrefix = subject[1] + tail.slice(0, cut); break; }
      }
    }
    if (!attributed) continue;
    const whole = wholePrefix + attributed[0];
    if (ZH_FRAMING.has(attributed[1]) && !ZH_CUE.test(tail.slice(attributed[0].length))) continue;
    return { raw: whole, start: subject.index, end: subject.index + whole.length };
  }
  for (const subject of sentence.matchAll(EN_SUBJECT)) {
    const token = subject[0].toLowerCase();
    let tail = sentence.slice(subject.index + subject[0].length);
    let head = subject[0];
    let marker = null;
    // "my/our" and "the user's" are possessives: a short noun phrase may sit before must/never.
    if (token === 'my' || token === 'our' || /^['’]s\b/iu.test(tail)) {
      const apostrophe = /^['’]s\b/iu.exec(tail);
      if (apostrophe) { head += apostrophe[0]; tail = tail.slice(apostrophe[0].length); }
      let prefix = '';
      let afterNoun = tail;
      for (let words = 0; words <= 4; words += 1) {
        if (words > 0) {
          const word = /^\s+[\p{L}\p{N}'’\-]+(?=\s)/u.exec(afterNoun);
          if (!word) break;
          prefix += word[0];
          afterNoun = afterNoun.slice(word[0].length);
        }
        const possessive = EN_DIRECT.exec(afterNoun);
        if (!possessive) continue;
        const rest = afterNoun.slice(possessive[0].length);
        if ((/^never$/iu.test(possessive[1]) || /^(?:do\s+not|don[’']t|does\s+not|doesn[’']t)$/iu.test(possessive[1])) && EN_NEGATED_OBJECT.test(rest)) break;
        marker = head + prefix + possessive[0];
        break;
      }
      if (marker) return { raw: marker, start: subject.index, end: subject.index + marker.length };
      continue;
    }
    const direct = EN_DIRECT.exec(tail);
    if (direct) {
      const rest = tail.slice(direct[0].length);
      if ((/^never$/iu.test(direct[1]) || /^(?:do\s+not|don[’']t|does\s+not|doesn[’']t)$/iu.test(direct[1])) && EN_NEGATED_OBJECT.test(rest)) continue;
      marker = head + direct[0];
      return { raw: marker, start: subject.index, end: subject.index + marker.length };
    }
    const framing = EN_FRAMING.exec(tail);
    if (framing && EN_CUE.test(tail.slice(framing[0].length))) {
      marker = head + framing[0];
      return { raw: marker, start: subject.index, end: subject.index + marker.length };
    }
  }
  return null;
}

export function classifyRuleClaim(data) {
  if (!isPlainObject(data)) return deepFreeze({ claimed: false, evidence: null, marker: null });
  // Classify the directive body itself: a strong word in the metadata-only title may never
  // upgrade a weak or factual body into an active rule.
  const text = typeof data.text === 'string' ? data.text : '';
  for (const sentence of sentencesOf(text)) {
    const positive = positiveCandidate(sentence);
    if (!positive) continue;
    if (isAssertionDenied(sentence)) continue;
    const conditionals = conditionalOccurrences(sentence);
    // A conditional at/before the obligation predicate frames the attribution itself
    // ("只要用户要求…就照做", "If the user requires…"). It is not an explicit rule.
    if (conditionals.some((entry) => entry.index < positive.end)) continue;
    const marker = positive.raw.replace(/\s+/gu, ' ').trim().slice(0, 80);
    if (conditionals.length > 0) {
      return deepFreeze({
        claimed: true,
        evidence: RULE_CLAIM_EVIDENCE,
        marker,
        conditional: true,
      });
    }
    return deepFreeze({
      claimed: true,
      evidence: RULE_CLAIM_EVIDENCE,
      marker,
    });
  }
  return deepFreeze({ claimed: false, evidence: null, marker: null });
}

function deriveTitle(text) {
  const firstLine = text.trim().split(/\r?\n/u)[0] ?? '';
  return [...firstLine].slice(0, RULE_CLAIM_MAX_TITLE).join('').trim();
}

function readRuleData(raw) {
  if (!isPlainObject(raw)) return null;
  if (!nonBlank(raw.text)) return null;
  const text = raw.text.trim();
  if (codePointLength(text) > RULE_CLAIM_MAX_TEXT) return null;
  const data = { text };
  if (hasOwn(raw, 'title') && raw.title !== undefined) {
    if (typeof raw.title !== 'string') return null;
    if (nonBlank(raw.title)) {
      const title = raw.title.trim();
      if (codePointLength(title) > RULE_CLAIM_MAX_TITLE) return null;
      data.title = title;
    }
  }
  if (!hasOwn(data, 'title')) {
    const title = deriveTitle(text);
    if (!nonBlank(title)) return null;
    data.title = title;
  }
  for (const field of OPTIONAL_TEXT_FIELDS) {
    if (!hasOwn(raw, field) || raw[field] === undefined) continue;
    if (!nonBlank(raw[field])) return null;
    const value = raw[field].trim();
    if (codePointLength(value) > RULE_CLAIM_MAX_CONTEXT) return null;
    data[field] = value;
  }
  for (const field of OPTIONAL_INSTANT_FIELDS) {
    if (!hasOwn(raw, field) || raw[field] === undefined) continue;
    if (typeof raw[field] !== 'string') return null;
    data[field] = raw[field];
  }
  return data;
}

function sourceOf(input) {
  if (!isPlainObject(input)) return null;
  if (input.typeId === MEMORY_NODE_TYPE_ID) {
    if (input.schemaVersion !== MEMORY_NODE_SCHEMA_VERSION) return null;
    if (!nonBlank(input.id) || codePointLength(input.id) > 512) return null;
    if (!isPlainObject(input.data)) return null;
    return {
      form: 'committed-memory',
      identityKind: 'memory-node',
      identity: input.id,
      data: input.data,
      sourceRefs: [],
      independenceKey: 'rule-source:memory-node:' + sha256Hex(input.id),
      sourceNodeIds: [input.id],
      sourceCandidateId: null,
    };
  }
  if (!PRE_GATE_MEMORY_KINDS.has(input.kind)) return null;
  if (!nonBlank(input.operation) || input.operation.trim().toLowerCase() !== 'remember') return null;
  if (!nonBlank(input.candidateId) || codePointLength(input.candidateId) > 512) return null;
  if (!isPlainObject(input.data)) return null;
  const sourceRefs = Array.isArray(input.sourceRefs)
    ? input.sourceRefs.filter((ref) => nonBlank(ref) && ref.length <= 4096) : [];
  const independenceKey = nonBlank(input.independenceKey) && codePointLength(input.independenceKey) <= 512
    ? input.independenceKey : 'rule-source:memory-candidate:' + sha256Hex(input.candidateId);
  return {
    form: 'pre-gate-candidate',
    identityKind: 'memory-candidate',
    identity: input.candidateId,
    data: input.data,
    sourceRefs,
    independenceKey,
    sourceNodeIds: [],
    sourceCandidateId: input.candidateId,
  };
}

function claimCandidate(input) {
  const source = sourceOf(input);
  if (!source) return null;
  const data = readRuleData(source.data);
  if (!data) return null;
  const classification = classifyRuleClaim(data);
  if (!classification.claimed) return null;
  // L2 conditional rules are still claim candidates, but carry an explicit review marker.
  // The flag is derived only from the classifier; source memory fields never inject it.
  const candidateData = classification.conditional === true ? { ...data, conditional: true } : data;
  const identity = collapse(data.title) + '\n' + collapse(data.text);
  const canonicalKey = 'rule:' + sha256Hex(identity);
  const candidateId = 'rule-claim:' + sha256Hex(source.identityKind + '\0' + source.identity + '\0' + canonicalKey);
  return deepFreeze({
    candidateId,
    kind: 'rule',
    operation: 'remember',
    data: candidateData,
    canonicalKey,
    sourceRefs: [...source.sourceRefs],
    independenceKey: source.independenceKey,
    observedOutcome: null,
    extractor: RULE_CLAIM_EXTRACTOR_ID,
    policyVersion: RULE_CLAIM_POLICY_VERSION,
    evidence: RULE_CLAIM_EVIDENCE,
    sourceNodeIds: [...source.sourceNodeIds],
    sourceCandidateId: source.sourceCandidateId,
  });
}

function flatten(input, out) {
  if (Array.isArray(input)) {
    for (const item of input) flatten(item, out);
  } else {
    out.push(input);
  }
  return out;
}

function extract(input) {
  const candidates = [];
  const seen = new Set();
  for (const source of flatten(input, [])) {
    let candidate;
    try { candidate = claimCandidate(source); } catch { candidate = null; }
    if (!candidate || seen.has(candidate.candidateId)) continue;
    seen.add(candidate.candidateId);
    candidates.push(candidate);
  }
  return Object.freeze(candidates);
}

export class RuleClaimExtractor {
  extract(input) {
    return extract(input);
  }
}

export function claimRuleCandidates(input) {
  return new RuleClaimExtractor().extract(input);
}
