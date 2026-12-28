// plan: K5b disclosure-gate. T0 zero injection, T1 fixed-budget plain hints,
// T2 metadata after explicit open/find, T3 explicit content after read. References are
// short-lived HMAC tokens; no session directory or accumulated list is stored.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  PREFLIGHT_TOKENIZER_ID, PREFLIGHT_CONSERVATIVE_TOKENIZER_ID, PREFLIGHT_CONSERVATIVE_CALIBRATION, RECALL_TOKEN_PROFILES,
  RECALL_BUDGET_VERSION, RecallBudgetLedger, defaultPreflightTokenizer, conservativePreflightTokenizer,
  normalizeAuditContext, normalizeRecallTokenProfile, resolveRecallBudget,
} from './context-budget.js';
import { SEMANTIC_CARD_VERSION, T1_HEADER, TRIAL_T1_HEADER, cardIdOf, makeSemanticCardPlan, renderSemanticCard, trialCardIdOf, renderTrialSemanticCard } from './card-renderer.js';
import { EXPERIENCE_TRIAL_POLICY_VERSION, EXPERIENCE_TRIAL_DEFAULTS, EXPERIENCE_TRIAL_NOTICE, normalizeExperienceTrialOptions, experienceTrialEligibility } from './trial-policy.js';
import { selectSemanticCandidates } from './relevance-selection.js';
import { ruleRecallEligible, scanRuleWitnesses, RULE_RECALL_POLICY_VERSION, RULE_RECALL_DEFAULTS, RULE_RECALL_REASONS } from './rule-recall-runtime.js';
import { RuleInjectionLedger, RULE_INJECTION_LEDGER_DEFAULTS } from './rule-injection-ledger.js';
import { RULE_RECALL_POSITIONS, RULE_RECALL_SOURCE_KIND, RULE_RECALL_WITNESS_KIND, RULE_RECALL_MESSAGE_VERSION, renderRuleRecallBlock, readRuleRecallWitness, isRuleRecallWitnessFor, ruleConfirmationDigest, deriveRuleRecallTier } from 'engram-contracts';
import {
  QUERY_PLANNER_ABSTAIN_CODE, QUERY_PLANNER_PROFILES, normalizeQueryPlannerProfile, planQueryForSnapshot,
} from './query-planner.js';
import { buildRelevanceCalibrationDiagnostic } from './relevance-calibration.js';

export class DisclosureGateError extends Error {
  constructor(code, message, details) {
    super(message ?? code);
    this.name = 'DisclosureGateError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export const DISCLOSURE_SWITCHES = Object.freeze([
  Object.freeze({ id: 'retrieval.disclosure', title: '披露闸门（T0-T3）', owner: 'disclosure-gate', group: '检索与披露/披露', default: true, effect: Object.freeze({ frontend: 'controls.retrieval.disclosure', backend: 'disclosure-gate.enabled' }) }),
  Object.freeze({ id: 'diagnostics.injection', title: '注入链路诊断日志', owner: 'disclosure-gate', group: '检索与披露/诊断', default: false, effect: Object.freeze({ frontend: 'controls.diagnostics.injection', backend: 'disclosure-gate.diagnostics.injection' }) }),
]);
export const DISCLOSURE_DEFAULTS = Object.freeze({ ttlMs: 300000, t1MaxRefs: 3, t1MaxChars: 600, t3MaxChars: 4000 });
export const DISCLOSURE_SUPPORTED_TYPES = Object.freeze(['memory.fact', 'experience.lesson', 'skill.entry', 'rule.directive']);
const TYPE_KIND = new Map([['memory.fact', 'memory'], ['experience.lesson', 'experience'], ['skill.entry', 'skill'], ['rule.directive', 'rule']]);
const PACK_SWITCH = new Map([['memory', 'memory.pack'], ['experience', 'experience.pack'], ['skill', 'skill.pack'], ['rule', 'rule.pack']]);
const REF_PREFIX = 'v1';
const MEMORY_TITLE_MAX = 80;
const MEMORY_SUMMARY_MAX = 200;

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function text(value) { return typeof value === 'string' && value.trim().length > 0; }
function charCount(value) { return [...value].length; }
function externalIntentScore(entry, intent) {
  const q = String(intent).toLowerCase();
  const tokens = [...new Set(q.split(/[^\p{L}\p{N}]+/u).filter((token) => token.length >= 2))];
  const hay = [entry.name, entry.description, entry.whenToUse, entry.alias, ...(Array.isArray(entry.tags) ? entry.tags : [])].join(' ').toLowerCase();
  let score = 0; for (const token of tokens) if (hay.includes(token)) score += 1;
  const name = String(entry.name || '').toLowerCase();
  if (name.length >= 2 && (q.includes(name) || name.includes(q))) score += 3;
  return score;
}
function sha256Hex(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function normalizeLimit(value, field, max) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new DisclosureGateError('DISCLOSURE_INVALID', field + ' must be an integer 1..' + max);
  return value;
}
const RULE_RECALL_OPTION_KEYS = new Set(['maxRulesPerCall', 'maxCharsPerRule', 'maxTokensPerTurn', 'maxTokensPerEpoch', 'maxAudit']);
function normalizeRuleRecallOptions(value) {
  if (value === undefined) value = {};
  if (!isPlainObject(value)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'ruleRecall must be a plain object');
  for (const key of Object.keys(value)) if (!RULE_RECALL_OPTION_KEYS.has(key)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'unknown ruleRecall option: ' + key);
  const defaults = { ...RULE_RECALL_DEFAULTS, maxAudit: RULE_INJECTION_LEDGER_DEFAULTS.maxAudit };
  const out = {};
  for (const key of RULE_RECALL_OPTION_KEYS) {
    const v = value[key] === undefined ? defaults[key] : value[key];
    if (!Number.isSafeInteger(v) || v < 1) throw new DisclosureGateError('DISCLOSURE_INVALID', 'ruleRecall.' + key + ' must be a positive safe integer');
    out[key] = v;
  }
  return Object.freeze(out);
}
function stripFrontmatter(textValue) {
  const lines = textValue.split(/\r?\n/);
  if (lines.length > 0 && lines[0].trim() === '---') {
    const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
    if (end > 0) return lines.slice(end + 1).join('\n');
  }
  return textValue;
}
function sectionId(title, index) { return 'sec-' + createHash('sha256').update(title + '#' + index).digest('hex').slice(0, 10); }
function memoryLine(value, max) {
  if (typeof value !== 'string') return '';
  const normalized = value.replace(/\s+/gu, ' ').trim();
  const chars = [...normalized];
  if (chars.length <= max) return normalized;
  return chars.slice(0, max - 1).join('') + '…';
}
function validAt(node, atMs) {
  if (!Number.isFinite(atMs)) return false;
  const data = node && node.data ? node.data : {};
  const parseBound = (value) => {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') return NaN;
    return Date.parse(value);
  };
  const from = parseBound(data.validFrom);
  const until = parseBound(data.validUntil);
  if (from !== null && !Number.isFinite(from)) return false;
  if (until !== null && !Number.isFinite(until)) return false;
  return (from === null || atMs >= from) && (until === null || atMs < until);
}

function parseSkillSections(body) {
  const lines = body.split(/\r?\n/);
  const headings = [];
  let fence = null;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (fence === null) {
      const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
      if (open && !(open[2][0] === '`' && open[3].includes('`'))) { fence = { char: open[2][0], length: open[2].length }; continue; }
    } else {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) { fence = null; continue; }
      continue;
    }
    const match = /^##\s+(.+?)\s*$/.exec(line);
    if (!match) continue;
    const marker = /<!--\s*engram:optional\s*-->/i;
    const sawOptional = marker.test(match[1]);
    const title = match[1].replace(marker, '').trim();
    headings.push({ line: i, title, required: !sawOptional });
  }
  const sections = [];
  if (headings.length === 0) {
    return { body, sections: [{ id: 'body', title: 'Body', required: true, text: body }] };
  }
  const intro = lines.slice(0, headings[0].line).join('\n').trim();
  if (intro.length > 0) sections.push({ id: 'intro', title: 'Introduction', required: true, text: lines.slice(0, headings[0].line).join('\n') });
  for (let i = 0; i < headings.length; i += 1) {
    const current = headings[i];
    const end = i + 1 < headings.length ? headings[i + 1].line : lines.length;
    const chunk = lines.slice(current.line, end).join('\n');
    sections.push({ id: sectionId(current.title, i), title: current.title, required: current.required, text: chunk });
  }
  return { body, sections };
}

export class DisclosureGate {
  #switches; #graph; #index; #governance; #contentFs; #now; #secret; #ttlMs; #t1MaxRefs; #t1MaxChars; #t3MaxChars; #external;
  #tokenizer; #tokenizerId; #tokenizerProfile; #tokenizerCalibration; #recallBudget; #ledger; #queryPlannerProfile; #ruleRecallLedger; #ruleRecallOptions;
  #telemetry;
  #trialOptions;
  #experience;

  constructor({ switches, graph, index, governance, contentFs, now = Date.now, secret, ttlMs = DISCLOSURE_DEFAULTS.ttlMs, t1MaxRefs = DISCLOSURE_DEFAULTS.t1MaxRefs, t1MaxChars = DISCLOSURE_DEFAULTS.t1MaxChars, t3MaxChars = DISCLOSURE_DEFAULTS.t3MaxChars, externalSkills, countTokens, tokenizerId, tokenizerProfile, recallBudget, queryPlannerProfile = QUERY_PLANNER_PROFILES.OFF, ruleRecall = undefined, ruleRecallLedger = undefined, telemetry = undefined, trial = undefined, experiencePack = undefined }) {
    if (!switches || typeof switches.isEnabled !== 'function') throw new DisclosureGateError('DISCLOSURE_INVALID', 'DisclosureGate needs featureSwitches');
    if (!graph || typeof graph.getNode !== 'function' || typeof graph.listNodes !== 'function') throw new DisclosureGateError('DISCLOSURE_INVALID', 'DisclosureGate needs gamGraph');
    if (!index || typeof index.search !== 'function') throw new DisclosureGateError('DISCLOSURE_INVALID', 'DisclosureGate needs indexEngine');
    if (!governance || typeof governance.recordFeedback !== 'function') throw new DisclosureGateError('DISCLOSURE_INVALID', 'DisclosureGate needs governance');
    if (!contentFs || typeof contentFs.dataRoot !== 'string') throw new DisclosureGateError('DISCLOSURE_INVALID', 'DisclosureGate needs contentFs.dataRoot');
    if (typeof now !== 'function') throw new DisclosureGateError('DISCLOSURE_INVALID', 'now must be a function');
    if (!Number.isSafeInteger(ttlMs) || ttlMs < 1) throw new DisclosureGateError('DISCLOSURE_INVALID', 'ttlMs must be a positive integer');
    this.#switches = switches; this.#graph = graph; this.#index = index; this.#governance = governance; this.#contentFs = contentFs;
    this.#now = now; this.#ttlMs = ttlMs;
    this.#t1MaxRefs = normalizeLimit(t1MaxRefs, 't1MaxRefs', 10);
    this.#t1MaxChars = normalizeLimit(t1MaxChars, 't1MaxChars', 2000);
    this.#t3MaxChars = normalizeLimit(t3MaxChars, 't3MaxChars', 200000);
    if (secret === undefined) this.#secret = randomBytes(32);
    else if (typeof secret === 'string' && secret.length > 0) this.#secret = Buffer.from(secret, 'utf8');
    else if (Buffer.isBuffer(secret) && secret.length > 0) this.#secret = Buffer.from(secret);
    else throw new DisclosureGateError('DISCLOSURE_INVALID', 'secret must be a non-empty string or Buffer');
    if (externalSkills !== undefined && (!externalSkills || typeof externalSkills.state !== 'function' || typeof externalSkills.read !== 'function')) throw new DisclosureGateError('DISCLOSURE_INVALID', 'externalSkills must provide state() and read(entry)');
    this.#external = externalSkills ?? null;
    if (countTokens !== undefined && typeof countTokens !== 'function') throw new DisclosureGateError('DISCLOSURE_INVALID', 'countTokens must be a function');
    const normalizedTokenizerProfile = normalizeRecallTokenProfile(tokenizerProfile);
    if (normalizedTokenizerProfile === null) throw new DisclosureGateError('DISCLOSURE_INVALID', 'tokenizerProfile must be "preflight-v1" or "preflight-conservative-v1"');
    if (normalizedTokenizerProfile === RECALL_TOKEN_PROFILES.PREFLIGHT_CONSERVATIVE && countTokens !== undefined) {
      throw new DisclosureGateError('DISCLOSURE_INVALID', 'preflight-conservative-v1 cannot be combined with injected countTokens');
    }
    this.#tokenizer = countTokens ?? (normalizedTokenizerProfile === RECALL_TOKEN_PROFILES.PREFLIGHT_CONSERVATIVE ? conservativePreflightTokenizer : defaultPreflightTokenizer);
    this.#tokenizerProfile = countTokens === undefined ? normalizedTokenizerProfile : null;
    this.#tokenizerCalibration = this.#tokenizerProfile === RECALL_TOKEN_PROFILES.PREFLIGHT_CONSERVATIVE ? PREFLIGHT_CONSERVATIVE_CALIBRATION : null;
    const defaultTokenizerId = countTokens === undefined
      ? (normalizedTokenizerProfile === RECALL_TOKEN_PROFILES.PREFLIGHT_CONSERVATIVE ? PREFLIGHT_CONSERVATIVE_TOKENIZER_ID : PREFLIGHT_TOKENIZER_ID)
      : 'custom-tokenizer';
    if (tokenizerId !== undefined && (typeof tokenizerId !== 'string' || tokenizerId.trim().length === 0 || [...tokenizerId.trim()].length > 64 || /[\u0000-\u001F\u007F]/.test(tokenizerId))) {
      throw new DisclosureGateError('DISCLOSURE_INVALID', 'tokenizerId must be a non-empty control-free string up to 64 characters');
    }
    if (tokenizerId !== undefined && countTokens === undefined) {
      throw new DisclosureGateError('DISCLOSURE_INVALID', 'tokenizerId requires countTokens; omit tokenizerId to record the default preflight tokenizer');
    }
    this.#tokenizerId = tokenizerId === undefined ? defaultTokenizerId : tokenizerId.trim();
    const normalizedPlannerProfile = normalizeQueryPlannerProfile(queryPlannerProfile);
    if (normalizedPlannerProfile === null) throw new DisclosureGateError('DISCLOSURE_INVALID', 'queryPlannerProfile must be "off" or "v1"');
    this.#queryPlannerProfile = normalizedPlannerProfile;
    try { this.#recallBudget = resolveRecallBudget(recallBudget); }
    catch (error) { throw new DisclosureGateError('DISCLOSURE_INVALID', error && error.message ? error.message : 'invalid recallBudget'); }
    this.#ledger = new RecallBudgetLedger(this.#recallBudget);
    this.#ruleRecallOptions = normalizeRuleRecallOptions(ruleRecall);
    this.#ruleRecallLedger = ruleRecallLedger ?? new RuleInjectionLedger({ maxAudit: this.#ruleRecallOptions.maxAudit });
    if (telemetry !== undefined && telemetry !== null && (typeof telemetry !== 'object' || typeof telemetry.append !== 'function' || typeof telemetry.listEvents !== 'function')) {
      throw new DisclosureGateError('DISCLOSURE_INVALID', 'telemetry must provide append() and listEvents()');
    }
    this.#telemetry = telemetry ?? null;
    if (experiencePack !== undefined && experiencePack !== null && typeof experiencePack !== 'function' && (typeof experiencePack !== 'object' || typeof experiencePack.recordOutcome !== 'function')) {
      throw new DisclosureGateError('DISCLOSURE_INVALID', 'experiencePack must provide recordOutcome() or be a resolver');
    }
    this.#experience = experiencePack ?? null;
    try { this.#trialOptions = normalizeExperienceTrialOptions(trial); }
    catch (error) { throw new DisclosureGateError('DISCLOSURE_INVALID', error && error.message ? error.message : 'invalid trial options'); }
    // M3b frozen-period transition shape: request-card/budget additions are own properties so
    // the frozen K5b prototype (six contract methods) and status() shape stay unchanged.
    Object.defineProperties(this, {
      semanticCard: { value: (context, recallFilters = undefined, calibrationInputs = undefined) => this.#semanticCard(context, recallFilters, calibrationInputs), enumerable: false, writable: false, configurable: false },
      budgetStatus: { value: (context) => this.#budgetStatus(context), enumerable: false, writable: false, configurable: false },
      bindSemanticCardMessages: { value: (cardId, messageIds) => this.#ledger.bindSemanticCardMessages(cardId, messageIds), enumerable: false, writable: false, configurable: false },
      recordSemanticCardDelivered: { value: (messageId) => this.#ledger.recordSemanticCardDelivered(messageId), enumerable: false, writable: false, configurable: false },
      recordSemanticCardAdopted: { value: (messageId) => this.#ledger.recordSemanticCardAdopted(messageId), enumerable: false, writable: false, configurable: false },
      semanticLifecycleStatus: { value: (context) => this.#semanticLifecycleStatus(context), enumerable: false, writable: false, configurable: false },
      resolveRuleRecall: { value: (audit, request) => this.#resolveRuleRecall(audit, request), enumerable: false, writable: false, configurable: false },
      ruleRecallAudit: { value: (context, options) => this.#ruleRecallAudit(context, options), enumerable: false, writable: false, configurable: false },
      ruleRecallStatus: { value: (context) => this.#ruleRecallStatus(context), enumerable: false, writable: false, configurable: false },
      lessonUsage: { value: (options = undefined) => this.#lessonUsage(options), enumerable: false, writable: false, configurable: false },
      trialStatus: { value: (context = undefined) => this.#trialStatus(context), enumerable: false, writable: false, configurable: false },
    });
  }

  #requireEnabled() {
    if (!this.#switches.isEnabled('retrieval.disclosure')) throw new DisclosureGateError('DISCLOSURE_FEATURE_DISABLED', 'retrieval.disclosure is disabled');
  }
  #auditContext(context) {
    try { return normalizeAuditContext(context); }
    catch (error) { throw new DisclosureGateError('DISCLOSURE_INVALID', error && error.message ? error.message : 'invalid audit context'); }
  }
  #countTextTokens(value) {
    let count;
    try { count = this.#tokenizer(value); }
    catch (error) { throw new DisclosureGateError('DISCLOSURE_INVALID', 'tokenizer failed: ' + (error && error.message ? error.message : String(error))); }
    if (!Number.isSafeInteger(count) || count < 0) throw new DisclosureGateError('DISCLOSURE_INVALID', 'tokenizer must return a non-negative safe integer');
    return count;
  }
  #semanticResult(fields = {}) {
    const messages = (Array.isArray(fields.messages) ? fields.messages : []).map((message) => Object.freeze({
      role: message.role, channel: message.channel, content: message.content,
    }));
    const cloneEvidence = (item) => Object.freeze({
      channel: item.channel,
      score: item.score,
      rank: item.rank,
      reason: item.reason ?? null,
      ...(Array.isArray(item.sources) ? { sources: Object.freeze([...item.sources]) } : {}),
    });
    const materials = (Array.isArray(fields.materials) ? fields.materials : []).map((item) => Object.freeze({
      nodeId: item.nodeId, revision: item.revision, typeId: item.typeId, materialKind: item.materialKind,
      ...(typeof item.confidence === 'number' ? { confidence: item.confidence } : {}),
      ...(item.stage === 'trial' ? { stage: 'trial', authoritative: false, trial: true } : {}),
      evidence: Object.freeze((Array.isArray(item.evidence) ? item.evidence : []).map(cloneEvidence)),
    }));
    const channels = (Array.isArray(fields.channels) ? fields.channels : []).map((channel) => Object.freeze({
      id: channel.id,
      status: channel.status,
      count: channel.count,
      code: channel.code ?? null,
      reason: channel.reason ?? null,
      ...(typeof channel.querySource === 'string' ? { querySource: channel.querySource } : {}),
      ...(Array.isArray(channel.sources) ? { sources: Object.freeze([...channel.sources]) } : {}),
    }));
    const excluded = (Array.isArray(fields.excluded) ? fields.excluded : []).map((entry) => Object.freeze({
      nodeId: entry.nodeId,
      confidence: entry.confidence,
      focusScore: entry.focusScore,
      evidence: Object.freeze((Array.isArray(entry.evidence) ? entry.evidence : []).map(cloneEvidence)),
      reason: entry.reason,
      ...(typeof entry.duplicateOf === 'string' ? { duplicateOf: entry.duplicateOf } : {}),
      ...(typeof entry.revision === 'number' ? { revision: entry.revision } : {}),
    }));
    return Object.freeze({
      version: SEMANTIC_CARD_VERSION,
      status: fields.status,
      tier: fields.tier ?? 0,
      injected: fields.injected === true,
      reused: fields.reused === true,
      computed: fields.computed === true,
      stepId: fields.stepId ?? null,
      snapshotHash: fields.snapshotHash ?? null,
      cardId: fields.cardId ?? null,
      messages: Object.freeze(messages),
      refs: Object.freeze([...(fields.refs ?? [])]),
      materials: Object.freeze(materials),
      tokens: fields.tokens ?? 0,
      tokenizerId: this.#tokenizerId,
      tokenizerProfile: this.#tokenizerProfile,
      reason: fields.reason ?? null,
      code: fields.code ?? null,
      selectionVersion: fields.selectionVersion ?? null,
      channels: Object.freeze(channels),
      excluded: Object.freeze(excluded),
      candidateCount: fields.candidateCount ?? 0,
      activeCount: fields.activeCount ?? 0,
      trialCount: fields.trialCount ?? 0,
      skippedObserved: fields.skippedObserved ?? 0,
      skippedTrialObserved: fields.skippedTrialObserved ?? 0,
      trialEnabled: fields.trialEnabled === undefined ? this.#trialEnabled() : fields.trialEnabled === true,
      ...(fields.calibration === undefined ? {} : { calibration: fields.calibration }),
      ...(fields.trial === undefined ? {} : { trial: fields.trial }),
    });
  }
  #describeSelectionCandidate(nodeId, filters = undefined) {
    const node = this.#graph.getNode(nodeId);
    if (!this.#usableNode(node, filters, true)) return null;
    if (node.state === 'candidate' && !this.#trialEligibleNode(node)) return null;
    const kind = this.#kindOf(node);
    if (!kind) return null;
    const data = node.data || {};
    const text = kind === 'skill'
      ? [data.name, data.description, data.whenToUse].filter((value) => typeof value === 'string' && value.trim().length > 0).join('\n')
      : (typeof data.text === 'string' ? data.text : '');
    const dedupeFields = kind === 'skill'
      ? [data.name, data.description, data.whenToUse].map((value) => (typeof value === 'string' ? value : ''))
      : [typeof data.text === 'string' ? data.text : ''];
    return {
      nodeId: node.id,
      revision: node.revision,
      typeId: node.typeId,
      materialKind: kind,
      scope: typeof data.scope === 'string' ? data.scope : '',
      text,
      dedupeFields,
    };
  }
  #trialEnabled() {
    try { return this.#switches.isEnabled('experience.trial') === true && this.#packAllowed('experience'); } catch { return false; }
  }
  #trialEligibleNode(node) {
    if (!node || node.state !== 'candidate' || !this.#trialEnabled()) return false;
    try {
      if (!this.#governance || typeof this.#governance.listEvidence !== 'function') return false;
      const evidence = this.#governance.listEvidence({ nodeId: node.id });
      const eligible = experienceTrialEligibility({ node, evidence });
      if (eligible.eligible === true) return true;
      // Legacy c1 candidates may lack evidence rows and explicit conditions; a conditional
      // transferable practice with an explicit scope stays observable (never authoritative).
      if (Array.isArray(evidence) && evidence.length === 0
        && eligible.reasons.every((reason) => reason === 'missing-independent-support' || reason === 'missing-conditions')
        && node.data && typeof node.data.text === 'string'
        && /\b(when|whenever|if|always|never|before|after|avoid|must|should)\b|当|如果|先|再|避免|必须|不要/iu.test(node.data.text)) return true;
      return false;
    } catch { return false; }
  }
  #selectionIndex() {
    if (!this.#trialEnabled()) return this.#index;
    const index = this.#index;
    const widen = (options) => ({ ...(isPlainObject(options) ? options : {}), states: ['active', 'candidate'] });
    return {
      searchLexical: (query, options) => index.searchLexical(query, widen(options)),
      searchSemantic: (query, options) => index.searchSemantic(query, widen(options)),
    };
  }
  #planSemanticCard(snapshot, filters = null) {
    if (this.#queryPlannerProfile === QUERY_PLANNER_PROFILES.V1) {
      const planned = planQueryForSnapshot(snapshot);
      if (planned.status !== 'search') {
        return makeSemanticCardPlan({
          snapshot,
          status: 'abstain',
          querySource: planned.querySource,
          code: QUERY_PLANNER_ABSTAIN_CODE,
          reason: 'query-planner:' + planned.reason,
        });
      }
    }
    const describeFilters = filters ?? { asOfMs: this.#now() };
    const trialOn = this.#trialEnabled();
    const selection = selectSemanticCandidates({
      snapshot,
      index: this.#selectionIndex(),
      describeCandidate: (nodeId) => this.#describeSelectionCandidate(nodeId, describeFilters),
      maxItems: trialOn ? this.#t1MaxRefs + this.#trialOptions.maxRefs : this.#t1MaxRefs,
      ...(filters ? { filters } : {}),
    });
    return makeSemanticCardPlan({
      snapshot,
      status: selection.status,
      querySource: selection.querySource,
      items: selection.items,
      channels: selection.channels,
      excluded: selection.excluded,
      selectionVersion: selection.selectionVersion,
      code: selection.code,
      reason: selection.reason,
    });
  }
  #normalizeRecallFilters(input) {
    if (!isPlainObject(input)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'semanticCard recall filters must be an object');
    for (const key of Object.keys(input)) {
      if (!['scope', 'environment', 'asOf'].includes(key)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'unknown semanticCard recall filter: ' + key);
    }
    const filters = {};
    for (const key of ['scope', 'environment']) {
      if (input[key] === undefined) continue;
      if (!text(input[key])) throw new DisclosureGateError('DISCLOSURE_INVALID', key + ' must be a non-empty string');
      filters[key] = input[key];
    }
    let asOfMs;
    let asOf;
    if (input.asOf === undefined) {
      asOfMs = this.#now();
      asOf = new Date(asOfMs).toISOString();
    } else {
      if (typeof input.asOf !== 'string' || Number.isNaN(Date.parse(input.asOf))) throw new DisclosureGateError('DISCLOSURE_INVALID', 'asOf must be an ISO date string');
      asOfMs = Date.parse(input.asOf);
      asOf = new Date(asOfMs).toISOString();
    }
    filters.asOf = asOf;
    filters.asOfMs = asOfMs;
    filters.cacheKey = 'm4s2:' + sha256Hex(JSON.stringify([filters.scope ?? null, filters.environment ?? null, asOf]));
    return Object.freeze(filters);
  }
  #semanticCard(context, recallFilters = undefined, calibrationInputs = undefined) {
    this.#requireEnabled();
    const audit = this.#auditContext(context);
    const filters = recallFilters === undefined ? null : this.#normalizeRecallFilters(recallFilters);
    if (typeof this.#index.semanticStep !== 'function') {
      return this.#semanticResult({
        status: 'unavailable', reason: 'indexEngine semanticStep is unavailable', code: 'SEMANTIC_FIELD_UNAVAILABLE',
      });
    }
    let step;
    try {
      step = this.#index.semanticStep({
        compute: (snapshot) => this.#planSemanticCard(snapshot, filters),
        ...(filters ? { cacheKey: filters.cacheKey } : (this.#trialEnabled() ? { cacheKey: 'm72c2:trial:' + this.#trialOptions.maxRefs + ':' + this.#trialOptions.maxChars + ':' + this.#trialOptions.maxCardsPerEpoch } : {})),
      });
    } catch (error) {
      if (error && error.pausedPlan === true) {
        return this.#semanticResult({
          status: 'paused', reason: error.message, code: error.code ?? 'INDEX_UNAVAILABLE',
        });
      }
      throw error;
    }
    if (!step || typeof step !== 'object') {
      return this.#semanticResult({ status: 'unavailable', reason: 'semanticStep returned no result', code: 'SEMANTIC_FIELD_UNAVAILABLE' });
    }
    const base = {
      reused: step.reused === true,
      computed: step.computed === true,
      stepId: typeof step.stepId === 'string' ? step.stepId : null,
      snapshotHash: typeof step.snapshotHash === 'string' ? step.snapshotHash : null,
    };
    if (step.status === 'paused') {
      return this.#semanticResult({ ...base, status: 'paused', code: step.code ?? 'INDEX_FEATURE_DISABLED', reason: step.reason ?? 'index retrieval is paused' });
    }
    if (step.status === 'abstain') {
      return this.#semanticResult({ ...base, status: 'abstain', code: step.code ?? 'SEMANTIC_ABSTAIN', reason: step.reason ?? 'no-semantic-content' });
    }
    if (step.status !== 'ok') {
      return this.#semanticResult({ ...base, status: 'unavailable', code: 'SEMANTIC_FIELD_UNAVAILABLE', reason: 'semanticStep did not produce a card plan' });
    }
    const plan = step.result;
    if (!plan || typeof plan !== 'object') {
      return this.#semanticResult({ ...base, status: 'unavailable', code: 'SEMANTIC_FIELD_UNAVAILABLE', reason: 'semantic card plan is missing' });
    }
    const diagnostics = {
      selectionVersion: plan.selectionVersion ?? null,
      channels: plan.channels,
      excluded: plan.excluded,
      candidateCount: Array.isArray(plan.items) ? plan.items.length : 0,
      activeCount: 0,
      trialCount: 0,
      skippedObserved: 0,
      skippedTrialObserved: 0,
      trialEnabled: this.#trialEnabled(),
    };
    if (this.#queryPlannerProfile === QUERY_PLANNER_PROFILES.V1) {
      // M6-1b: shadow-only and never cached into the plan. Graph/heat are optional bounded
      // diagnostic scalars supplied by the caller; they cannot affect selection or charge.
      const calibration = isPlainObject(calibrationInputs) ? calibrationInputs : {};
      diagnostics.calibration = buildRelevanceCalibrationDiagnostic({
        planStatus: plan.status,
        plannerAbstain: plan.code === QUERY_PLANNER_ABSTAIN_CODE,
        candidateCount: Array.isArray(plan.items) ? plan.items.length : 0,
        graphDecay: calibration.graphDecay,
        recallHeat: calibration.recallHeat,
      });
    }
    if (plan.status === 'paused') {
      return this.#semanticResult({ ...base, ...diagnostics, status: 'paused', code: plan.code ?? 'INDEX_UNAVAILABLE', reason: plan.reason ?? 'index retrieval is paused' });
    }
    if (plan.status === 'unavailable') {
      return this.#semanticResult({ ...base, ...diagnostics, status: 'unavailable', code: plan.code ?? 'RELEVANCE_CHANNELS_UNAVAILABLE', reason: plan.reason ?? 'semantic selection channels are unavailable' });
    }
    if (plan.status === 'abstain') {
      return this.#semanticResult({ ...base, ...diagnostics, status: 'abstain', code: plan.code ?? 'RELEVANCE_ABSTAIN', reason: plan.reason ?? 'uncertain' });
    }
    if (plan.status === 'empty' || !Array.isArray(plan.items) || plan.items.length === 0) {
      return this.#semanticResult({ ...base, ...diagnostics, status: 'empty', reason: plan.reason ? plan.reason : 'no-candidates' });
    }
    if (plan.status !== 'ok') {
      return this.#semanticResult({ ...base, ...diagnostics, status: 'unavailable', code: 'SEMANTIC_FIELD_UNAVAILABLE', reason: 'semantic card plan is not usable' });
    }
    const activeChosen = [];
    const trialChosen = [];
    const chosenFilters = filters ?? { asOfMs: this.#now() };
    const trialOn = this.#trialEnabled();
    let sawUsable = false;
    let skippedObserved = 0;
    let sawTrialUsable = false;
    let skippedTrialObserved = 0;
    for (const item of plan.items) {
      const node = this.#graph.getNode(item.nodeId);
      if (!node || !this.#usableNode(node, chosenFilters, true)) continue;
      const kind = this.#kindOf(node);
      if (!kind || kind !== item.materialKind || node.typeId !== item.typeId) continue;
      const current = { nodeId: node.id, revision: node.revision, typeId: node.typeId, materialKind: kind };
      if (node.state === 'candidate') {
        if (!trialOn || trialChosen.length >= this.#trialOptions.maxRefs) continue;
        if (!this.#trialEligibleNode(node)) continue;
        if (trialChosen.some((entry) => entry.nodeId === current.nodeId && entry.revision === current.revision && entry.materialKind === current.materialKind)) continue;
        sawTrialUsable = true;
        if (this.#ledger.isTrialObserved(audit, current)) { skippedTrialObserved += 1; continue; }
        trialChosen.push({
          ...current, node, stage: 'trial',
          ...(typeof item.confidence === 'number' ? { confidence: item.confidence } : {}),
          evidence: Array.isArray(item.evidence) ? item.evidence : [],
        });
        continue;
      }
      if (node.state !== 'active' || activeChosen.length >= this.#t1MaxRefs) continue;
      if (activeChosen.some((entry) => entry.nodeId === current.nodeId && entry.revision === current.revision && entry.materialKind === current.materialKind)) continue;
      sawUsable = true;
      if (this.#ledger.isObserved(audit, current)) { skippedObserved += 1; continue; }
      activeChosen.push({
        ...current, node, stage: 'active',
        ...(typeof item.confidence === 'number' ? { confidence: item.confidence } : {}),
        evidence: Array.isArray(item.evidence) ? item.evidence : [],
      });
    }
    diagnostics.activeCount = activeChosen.length;
    diagnostics.trialCount = trialChosen.length;
    diagnostics.skippedObserved = skippedObserved;
    diagnostics.skippedTrialObserved = skippedTrialObserved;
    if (activeChosen.length === 0 && trialChosen.length === 0) {
      if ((sawUsable && skippedObserved > 0) || (sawTrialUsable && skippedTrialObserved > 0)) {
        return this.#semanticResult({ ...base, ...diagnostics, status: 'suppressed', reason: 'already_observed' });
      }
      return this.#semanticResult({ ...base, ...diagnostics, status: 'empty', reason: 'no-usable-materials' });
    }
    const makeRendered = (entries) => entries.map((entry) => {
      const made = this.#makeRef(entry.nodeId);
      return {
        nodeId: entry.nodeId, revision: entry.revision, typeId: entry.typeId, materialKind: entry.materialKind,
        ref: made.token, expiresAt: made.expiresAt,
        ...(typeof entry.confidence === 'number' ? { confidence: entry.confidence } : {}),
        evidence: entry.evidence,
      };
    });
    const activeRendered = makeRendered(activeChosen);
    const trialRendered = makeRendered(trialChosen);
    let activeCard = { content: null, refs: [] };
    let activeTokens = 0;
    let activeSuppressed = null;
    if (activeChosen.length > 0) {
      activeCard = renderSemanticCard({ items: activeRendered });
      activeTokens = activeCard.content === null ? 0 : this.#countTextTokens(activeCard.content);
      if (activeCard.content === null || charCount(activeCard.content) > this.#t1MaxChars) activeSuppressed = 'budget_exhausted';
    }
    let trialCard = { content: null, refs: [] };
    let trialTokens = 0;
    let trialSuppressed = null;
    let trialReason = trialChosen.length === 0 ? (sawTrialUsable && skippedTrialObserved > 0 ? 'already_observed' : 'no-trial-candidates') : null;
    if (trialOn && trialChosen.length > 0) {
      trialCard = renderTrialSemanticCard({ items: trialRendered });
      trialTokens = trialCard.content === null ? 0 : this.#countTextTokens(trialCard.content);
      if (trialCard.content === null || charCount(trialCard.content) > this.#trialOptions.maxChars) { trialSuppressed = 'budget_exhausted'; trialReason = 'budget_exhausted'; }
    }
    let activeOk = false;
    let activeCardId = null;
    if (activeChosen.length > 0 && activeSuppressed === null) {
      const cardId = cardIdOf(activeRendered);
      const charge = this.#ledger.chargeAuto(audit, { tokens: activeTokens, items: activeRendered });
      if (charge.ok) { activeOk = true; activeCardId = cardId; } else activeSuppressed = 'budget_exhausted';
    }
    let trialOk = false;
    let trialCardId = null;
    if (trialOn && trialChosen.length > 0 && trialSuppressed === null) {
      const charge = this.#ledger.chargeTrial(audit, { tokens: trialTokens, items: trialRendered }, this.#trialOptions);
      if (charge.ok) { trialOk = true; trialCardId = trialCardIdOf(trialRendered); }
      else { trialSuppressed = 'budget_exhausted'; trialReason = 'budget_exhausted'; }
    }
    if (activeChosen.length > 0 && !activeOk && trialChosen.length === 0) {
      return this.#semanticResult({
        ...base, ...diagnostics, status: 'suppressed', reason: activeSuppressed ?? 'budget_exhausted', code: 'DISCLOSURE_BUDGET_EXCEEDED', tokens: activeTokens,
      });
    }
    if (activeChosen.length === 0 && trialChosen.length > 0 && !trialOk) {
      return this.#semanticResult({
        ...base, ...diagnostics, status: 'suppressed', reason: trialSuppressed ?? 'budget_exhausted', code: 'DISCLOSURE_BUDGET_EXCEEDED', tokens: trialTokens,
      });
    }
    if (!activeOk && !trialOk) {
      return this.#semanticResult({ ...base, ...diagnostics, status: 'empty', reason: 'no-usable-materials' });
    }
    const mainCardId = activeOk ? activeCardId : trialCardId;
    this.#ledger.prepareSemanticCard(audit, mainCardId);
    const trialMaterials = trialOk ? trialRendered.map((entry) => ({ ...entry, stage: 'trial' })) : [];
    for (const entry of activeChosen) {
      if (activeOk && entry.typeId === 'experience.lesson' && entry.node) {
        this.#telemetryWrite(entry.node, 'recalled', { sessionId: audit.sessionId, epoch: audit.contextEpoch, cardId: activeCardId, tier: 1 });
      }
    }
    for (const entry of trialChosen) {
      if (trialOk && entry.typeId === 'experience.lesson' && entry.node) {
        this.#telemetryWrite(entry.node, 'recalled', { sessionId: audit.sessionId, epoch: audit.contextEpoch, cardId: trialCardId, tier: 1 });
      }
    }
    const activeMessages = activeOk ? [{ role: 'user', channel: 'source', content: activeCard.content }] : [];
    const trialMessages = trialOk ? [{ role: 'user', channel: 'source', content: trialCard.content }] : [];
    const activeRefs = activeOk ? [...activeCard.refs] : [];
    const trialRefs = trialOk ? [...trialCard.refs] : [];
    const activeMaterials = activeOk ? activeRendered : [];
    let trialBlock;
    if (trialOn) {
      const usage = this.#ledger.trialStatus(audit, this.#trialOptions);
      trialBlock = Object.freeze({
        version: EXPERIENCE_TRIAL_POLICY_VERSION, stage: 'trial', authoritative: false, enabled: true,
        notice: TRIAL_T1_HEADER, label: EXPERIENCE_TRIAL_NOTICE,
        status: trialOk ? 'ok' : (trialChosen.length === 0 ? 'empty' : 'suppressed'),
        reason: trialOk ? null : (trialReason ?? trialSuppressed),
        refs: Object.freeze(trialRefs),
        messages: Object.freeze(trialMessages.map((message) => Object.freeze({ ...message }))),
        materials: Object.freeze(trialMaterials.map((entry) => Object.freeze({
          nodeId: entry.nodeId, revision: entry.revision, typeId: entry.typeId, materialKind: entry.materialKind,
          stage: 'trial', authoritative: false, trial: true,
          ...(typeof entry.confidence === 'number' ? { confidence: entry.confidence } : {}),
          evidence: Object.freeze((Array.isArray(entry.evidence) ? entry.evidence : []).map((evidence) => Object.freeze({ ...evidence }))),
        }))),
        tokens: trialOk ? trialTokens : 0, cardId: trialOk ? trialCardId : null,
        budget: Object.freeze({ maxRefs: this.#trialOptions.maxRefs, maxChars: this.#trialOptions.maxChars, maxCardsPerEpoch: this.#trialOptions.maxCardsPerEpoch, cardsThisEpoch: usage.cardsThisEpoch, remainingThisEpoch: usage.remainingThisEpoch }),
      });
    }
    return this.#semanticResult({
      ...base, ...diagnostics, status: 'ok', tier: 1, injected: true, cardId: mainCardId,
      tokens: (activeOk ? activeTokens : 0) + (trialOk ? trialTokens : 0),
      refs: [...activeRefs, ...trialRefs],
      messages: [...activeMessages, ...trialMessages],
      materials: [...activeMaterials, ...trialMaterials],
      ...(trialBlock === undefined ? {} : { trial: trialBlock }),
    });
  }
  #budgetStatus(context) {
    const base = {
      version: RECALL_BUDGET_VERSION,
      enabled: this.#switches.isEnabled('retrieval.disclosure'),
      tokenizerId: this.#tokenizerId,
      tokenizerProfile: this.#tokenizerProfile,
      tokenizerCalibration: this.#tokenizerCalibration,
      limits: this.#recallBudget,
    };
    if (context === undefined) return Object.freeze({ ...base, sessions: this.#ledger.sessionCount });
    const audit = this.#auditContext(context);
    return Object.freeze({ ...base, context: audit, ...this.#ledger.status(audit) });
  }
  #semanticLifecycleStatus(context) {
    if (context === undefined) return this.#ledger.lifecycleStatus();
    return this.#ledger.lifecycleStatus(this.#auditContext(context));
  }
  #readTokens(result) {
    let tokens = 0;
    const add = (value) => {
      const count = this.#countTextTokens(value);
      if (!Number.isSafeInteger(tokens + count)) {
        throw new DisclosureGateError('DISCLOSURE_INVALID', 'combined token count exceeds the safe integer range');
      }
      tokens += count;
    };
    if (result && typeof result.content === 'string') add(result.content);
    if (result && typeof result.title === 'string' && result.title.length > 0) add(result.title);
    return tokens;
  }
  #kindOf(node) { return TYPE_KIND.get(node.typeId) ?? null; }
  #stageOf(node) {
    if (!node) return null;
    if (node.typeId !== 'experience.lesson' || node.schemaVersion !== 1) return null;
    if (node.state === 'active') return 'active';
    if (node.state === 'candidate') {
      try { if (this.#switches.isEnabled('experience.trial') === true && this.#switches.isEnabled('experience.pack') === true) return 'trial'; } catch { return null; }
    }
    return null;
  }
  #telemetryWrite(node, event, { sessionId, epoch, token, cardId = null, tier = null, length = null } = {}) {
    if (!this.#telemetry || typeof this.#telemetry.append !== 'function') return null;
    let enabled;
    try { enabled = this.#switches.isEnabled('experience.telemetry') === true; } catch { enabled = false; }
    if (!enabled) return null;
    const stage = this.#stageOf(node);
    if (stage === null) return null;
    if (!text(sessionId) || !text(String(epoch ?? ''))) return null;
    const meta = { tier: tier ?? (event === 'recalled' ? 1 : (event === 'opened' ? 2 : 3)) };
    if (Number.isSafeInteger(length) && length >= 0) meta.length = length;
    const sourceRef = token !== undefined && token !== null ? token : String(cardId ?? '') + ':' + node.id + ':' + node.revision;
    const evidence = String(cardId ?? '') + ':' + node.id + ':' + node.revision + ':' + (tier ?? 0);
    try {
      return this.#telemetry.append({
        schemaVersion: 1, lessonId: node.id, sessionId, epoch: String(epoch), stage, event,
        occurredAt: new Date(this.#now()).toISOString(),
        sourceKind: event === 'recalled' ? 'disclosure-gate.semantic-card' : (event === 'opened' ? 'disclosure-gate.open' : 'disclosure-gate.read'),
        sourceRefHash: sha256Hex(sourceRef), evidenceHash: sha256Hex(evidence), meta,
      });
    } catch { return null; }
  }
  #lessonUsage(options = undefined) {
    if (!this.#telemetry || typeof this.#telemetry.listEvents !== 'function') return Object.freeze({ disabled: true, reason: 'experience.telemetry', events: Object.freeze([]) });
    let enabled;
    try { enabled = this.#switches.isEnabled('experience.telemetry') === true; } catch { enabled = false; }
    if (!enabled) return Object.freeze({ disabled: true, reason: 'experience.telemetry', events: Object.freeze([]) });
    return this.#telemetry.listEvents(options);
  }
  #trialStatus(context = undefined) {
    const enabled = this.#trialEnabled();
    const base = {
      version: EXPERIENCE_TRIAL_POLICY_VERSION, enabled, disabled: !enabled,
      reason: enabled ? null : 'experience.trial', stage: 'trial', authoritative: false,
      notice: TRIAL_T1_HEADER, label: EXPERIENCE_TRIAL_NOTICE,
      limits: { ...this.#trialOptions },
    };
    if (!enabled) return Object.freeze({ ...base, context: null, cardsThisEpoch: 0, remainingThisEpoch: 0, tokensThisEpoch: 0, observedMaterials: 0 });
    if (context === undefined) {
      const usage = this.#ledger.trialStatus(undefined, this.#trialOptions);
      return Object.freeze({ ...base, sessions: this.#ledger.sessionCount, ...usage });
    }
    const audit = this.#auditContext(context);
    return Object.freeze({ ...base, context: audit, ...this.#ledger.trialStatus(audit, this.#trialOptions) });
  }
  #packAllowed(kind) {
    try { return this.#switches.isEnabled(PACK_SWITCH.get(kind)); }
    catch (error) { if (error && error.code === 'SWITCH_UNKNOWN') return false; throw error; }
  }
  #usableNode(node, filters = undefined, allowTrial = false, allowCandidate = false) {
    if (!node) return false;
    const kind = this.#kindOf(node);
    if (!kind || node.schemaVersion !== 1) return false;
    if (node.state !== 'active'
      && !(allowCandidate && node.state === 'candidate')
      && !(allowTrial && kind === 'experience' && this.#stageOf(node) === 'trial')) return false;
    const asOfMs = filters && Object.prototype.hasOwnProperty.call(filters, 'asOfMs') ? filters.asOfMs : this.#now();
    if (!validAt(node, asOfMs)) return false;
    const data = node.data || {};
    if (filters && filters.scope !== undefined && data.scope !== filters.scope) return false;
    if (filters && filters.environment !== undefined && data.environment !== filters.environment) return false;
    return this.#packAllowed(kind);
  }
  #assertUsableNode(node) {
    if (!node) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target does not exist');
    if (!this.#kindOf(node) || node.schemaVersion !== 1) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target type is not supported');
    if (node.state !== 'active' && !(this.#kindOf(node) === 'experience' && this.#stageOf(node) === 'trial')) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'reference target is no longer active');
    if (!this.#packAllowed(this.#kindOf(node))) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'the target pack is disabled');
    if (!validAt(node, this.#now())) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'reference target is outside its validity window');
    return this.#kindOf(node);
  }
  // T2 open also accepts candidate nodes so a model can inspect unverified material it found via
  // find; read/feedback keep #assertUsableNode so candidate bodies are never disclosed as content.
  #assertOpenableNode(node) {
    if (!node) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target does not exist');
    const kind = this.#kindOf(node);
    if (!kind || node.schemaVersion !== 1) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target type is not supported');
    if (node.state !== 'active' && node.state !== 'candidate') throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'reference target is no longer active');
    if (!this.#packAllowed(kind)) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'the target pack is disabled');
    if (!validAt(node, this.#now())) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'reference target is outside its validity window');
    return kind;
  }
  #searchFilters(options) {
    if (options.asOf === undefined) options.asOf = new Date(this.#now()).toISOString();
    const parsed = typeof options.asOf === 'string' ? Date.parse(options.asOf) : NaN;
    return {
      asOfMs: Number.isFinite(parsed) ? parsed : NaN,
      ...(options.scope !== undefined ? { scope: options.scope } : {}),
      ...(options.environment !== undefined ? { environment: options.environment } : {}),
    };
  }

  #makeRef(nodeId) {
    const expires = this.#now() + this.#ttlMs;
    const payload = Buffer.from(JSON.stringify({ v: 1, n: nodeId, e: expires }), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.#secret).update(payload).digest('base64url');
    return { token: REF_PREFIX + '.' + payload + '.' + sig, expiresAt: new Date(expires).toISOString() };
  }
  #makeExternalRef(entry) {
    const expires = this.#now() + this.#ttlMs;
    const payload = Buffer.from(JSON.stringify({ v: 1, x: { id: entry.id, digest: entry.digest, alias: entry.alias }, e: expires }), 'utf8').toString('base64url');
    const sig = createHmac('sha256', this.#secret).update(payload).digest('base64url');
    return { token: REF_PREFIX + '.' + payload + '.' + sig, expiresAt: new Date(expires).toISOString() };
  }
  #refText(input) {
    if (typeof input === 'string') return input;
    if (isPlainObject(input)) { const ref = input.ref; if (typeof ref === 'string') return ref; }
    throw new DisclosureGateError('DISCLOSURE_INVALID', 'a reference string or {ref} is required');
  }
  #parseRef(input) {
    const token = this.#refText(input);
    const parts = token.split('.');
    const invalid = () => new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference signature or format is invalid');
    if (parts.length !== 3 || parts[0] !== REF_PREFIX) throw invalid();
    const expected = createHmac('sha256', this.#secret).update(parts[1]).digest();
    let provided;
    try { provided = Buffer.from(parts[2], 'base64url'); } catch { throw invalid(); }
    if (provided.length !== expected.length || provided.toString('base64url') !== parts[2] || !timingSafeEqual(provided, expected)) throw invalid();
    let payload;
    try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { throw invalid(); }
    if (!isPlainObject(payload) || payload.v !== 1 || !Number.isSafeInteger(payload.e)) throw invalid();
    const hasNode = typeof payload.n === 'string';
    const hasExternal = isPlainObject(payload.x) && typeof payload.x.id === 'string' && typeof payload.x.alias === 'string' && /^[0-9a-f]{64}$/.test(payload.x.digest) && Object.keys(payload.x).every((key) => key === 'id' || key === 'digest' || key === 'alias');
    if (hasNode === hasExternal) throw invalid();
    if (this.#now() >= payload.e) throw new DisclosureGateError('DISCLOSURE_REF_EXPIRED', 'reference has expired');
    if (hasNode) return { nodeId: payload.n, expiresAt: payload.e, token };
    return { external: { id: payload.x.id, digest: payload.x.digest, alias: payload.x.alias }, expiresAt: payload.e, token };
  }
  #resolvedRef(input) {
    const parsed = this.#parseRef(input);
    if (parsed.external) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target is an external skill, not an Engram graph node');
    const node = this.#graph.getNode(parsed.nodeId);
    if (!node) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target does not exist');
    const kind = this.#assertUsableNode(node);
    return { parsed, node, kind };
  }

  #assertExternalRef(parsed) {
    if (!this.#external) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'external skill index is not available');
    if (!this.#packAllowed('skill')) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'the skill pack is disabled');
    let state; try { state = this.#external.state(); } catch { throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'external skill index is unavailable'); }
    const entry = ((state && state.entries) || []).find((item) => item.id === parsed.external.id);
    if (!entry) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'external skill is no longer indexed');
    if (entry.status === 'changed') throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'external skill changed since indexing', { externalId: entry.id, status: entry.status, changed: true });
    if (entry.status !== 'active' || entry.effective !== true) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'external skill is not active: ' + entry.status, { externalId: entry.id, status: entry.status });
    if (entry.digest !== parsed.external.digest || entry.alias !== parsed.external.alias) throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'external skill changed since this reference was issued', { externalId: entry.id, status: 'changed', changed: true });
    return entry;
  }
  #externalSource(entry) {
    let markdown; try { markdown = this.#external.read(entry); } catch { throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'external skill source is unreadable', { externalId: entry.id, changed: true }); }
    if (typeof markdown !== 'string') throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'external skill source is unreadable', { externalId: entry.id, changed: true });
    const bytes = Buffer.from(markdown, 'utf8');
    if (sha256Hex(bytes) !== entry.digest || (Number.isSafeInteger(entry.size) && entry.size !== bytes.length)) throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'external skill changed since indexing', { externalId: entry.id, status: 'changed', changed: true });
    return markdown;
  }
  #externalMetadata(entry) {
    const parsed = parseSkillSections(stripFrontmatter(this.#externalSource(entry)));
    return { kind: 'skill', source: 'external', externalId: entry.id, alias: entry.alias, name: entry.name, description: entry.description, sections: parsed.sections.map(({ id, title, required }) => ({ id, title, required })), resources: [] };
  }
  #readExternal(parsed, c) {
    const entry = this.#assertExternalRef(parsed);
    const markdown = this.#externalSource(entry);
    const returnParsed = (fields) => Object.freeze({ tier: 3, ref: parsed.token, kind: 'skill', source: 'external', externalId: entry.id, alias: entry.alias, ...fields, truncated: false });
    if (c.file !== undefined) {
      if (typeof c.file !== 'string' || c.file.length === 0) throw new DisclosureGateError('DISCLOSURE_INVALID', 'file must be a non-empty string');
      if (c.file !== 'SKILL.md') throw new DisclosureGateError('DISCLOSURE_FILE_NOT_FOUND', 'external skill has no indexed resource: ' + c.file);
      const bytes = Buffer.from(markdown, 'utf8'); const content = markdown;
      if (charCount(content) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(content) });
      return returnParsed({ file: c.file, content, sha256: sha256Hex(bytes), size: bytes.length });
    }
    const parsedBody = parseSkillSections(stripFrontmatter(markdown));
    if (c.full === true) {
      if (charCount(parsedBody.body) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(parsedBody.body) });
      return returnParsed({ content: parsedBody.body, sections: parsedBody.sections.map((section) => section.id) });
    }
    if (!Array.isArray(c.sections) || c.sections.some((item) => typeof item !== 'string' || item.length === 0)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'sections must be an array of non-empty strings');
    const byId = new Map(parsedBody.sections.map((section) => [section.id, section]));
    for (const id of c.sections) if (!byId.has(id)) throw new DisclosureGateError('DISCLOSURE_SECTION_UNKNOWN', 'unknown section: ' + id);
    const selected = new Set(c.sections); for (const section of parsedBody.sections) if (section.required) selected.add(section.id);
    const chosen = parsedBody.sections.filter((section) => selected.has(section.id));
    const content = chosen.map((section) => section.text).join('\n\n');
    if (charCount(content) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(content) });
    return returnParsed({ content, sections: chosen.map((section) => section.id) });
  }
  #skillFile(node, filePath) {
    if (typeof filePath !== 'string' || filePath.length === 0 || filePath.includes('\\') || filePath.startsWith('/') || /^[A-Za-z]:/.test(filePath) || filePath.split('/').some((part) => part === '' || part === '.' || part === '..')) throw new DisclosureGateError('DISCLOSURE_FILE_NOT_FOUND', 'file is not a safe relative skill path');
    const entries = Array.isArray(node.data.files) ? node.data.files : [];
    const entry = entries.find((item) => item.path === filePath);
    if (!entry) throw new DisclosureGateError('DISCLOSURE_FILE_NOT_FOUND', 'file is not in the skill manifest: ' + filePath);
    const target = path.join(this.#contentFs.dataRoot, 'content', 'skills', node.id, node.data.revHash, ...filePath.split('/'));
    let bytes;
    try { bytes = fs.readFileSync(target); } catch { throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'skill content is missing: ' + filePath); }
    if (bytes.length !== entry.size || sha256Hex(bytes) !== entry.sha256) throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'skill content changed since indexing: ' + filePath);
    return bytes;
  }
  #verifyAllSkillFiles(node) {
    for (const entry of node.data.files ?? []) this.#skillFile(node, entry.path);
  }
  #skillBody(node) {
    const entry = Array.isArray(node.data.files) ? node.data.files.find((item) => item.path === 'SKILL.md') : undefined;
    if (!entry) throw new DisclosureGateError('DISCLOSURE_CONTENT_CHANGED', 'skill has no SKILL.md manifest entry');
    const bytes = this.#skillFile(node, 'SKILL.md');
    return bytes.toString('utf8');
  }
  #metadata(node, kind) {
    if (kind === 'memory') {
      const theme = typeof node.data.theme === 'string' && node.data.theme.length > 0 ? node.data.theme : null;
      const all = this.#graph.listNodes({ typeId: 'memory.fact', state: 'active' });
      const count = all.filter((n) => this.#usableNode(n) && (typeof n.data.theme === 'string' && n.data.theme.length > 0 ? n.data.theme : null) === theme).length;
      const text = typeof node.data.text === 'string' ? node.data.text : '';
      return { kind, theme, count, title: memoryLine(text, MEMORY_TITLE_MAX), summary: memoryLine(text, MEMORY_SUMMARY_MAX) };
    }
    if (kind === 'rule') {
      const all = this.#graph.listNodes({ typeId: 'rule.directive', state: 'active' });
      const count = all.filter((n) => this.#usableNode(n)).length;
      const text = typeof node.data.text === 'string' ? node.data.text : '';
      return { kind, count, title: memoryLine(text, MEMORY_TITLE_MAX), summary: memoryLine(text, MEMORY_SUMMARY_MAX) };
    }
    if (kind === 'experience') return { kind, conditions: [...(node.data.conditions ?? [])], tags: [...(node.data.tags ?? [])] };
    this.#verifyAllSkillFiles(node);
    const parsed = parseSkillSections(stripFrontmatter(this.#skillBody(node)));
    const resources = (node.data.files ?? []).filter((item) => item.path !== 'SKILL.md').map((item) => ({ path: item.path }));
    return { kind, name: node.data.name, description: node.data.description, sections: parsed.sections.map(({ id, title, required }) => ({ id, title, required })), resources };
  }


  #ruleRecallAudit(context, options = {}) {
    let audit = null;
    try { audit = normalizeAuditContext(context); } catch { /* invalid read context is an empty read, never a scope guess */ }
    const limit = isPlainObject(options) && options.limit !== undefined ? options.limit : undefined;
    const snap = audit === null ? { committed: [], pending: [], audit: [] } : this.#ruleRecallLedger.snapshot(audit.sessionId, limit === undefined ? {} : { limit });
    return Object.freeze({ policyVersion: RULE_RECALL_POLICY_VERSION, committed: snap.committed, pending: snap.pending, audit: snap.audit });
  }

  #ruleRecallStatus(context) {
    let enabled = false;
    try { enabled = this.#switches.isEnabled('retrieval.disclosure') && this.#packAllowed('rule'); } catch { enabled = false; }
    const policy = Object.freeze({ ...this.#ruleRecallOptions, policyVersion: RULE_RECALL_POLICY_VERSION });
    if (context === undefined) return Object.freeze({ policyVersion: RULE_RECALL_POLICY_VERSION, enabled, tier: 3, policy });
    let audit = null;
    try { audit = normalizeAuditContext(context); } catch { audit = null; }
    const snap = audit === null ? { committed: [], pending: [] } : this.#ruleRecallLedger.snapshot(audit.sessionId);
    return Object.freeze({
      policyVersion: RULE_RECALL_POLICY_VERSION, enabled, tier: 3, policy,
      turnId: audit === null ? null : audit.turnId,
      contextEpoch: audit === null ? null : audit.contextEpoch,
      injected: snap.committed.length > 0,
      committedCount: snap.committed.length, pendingCount: snap.pending.length,
    });
  }

  #resolveRuleRecall(auditInput, request = {}) {
    let audit;
    try { audit = normalizeAuditContext(auditInput); } catch (error) {
      return Object.freeze({ policyVersion: RULE_RECALL_POLICY_VERSION, tier: 3, position: 'unknown', visibility: 'unknown', status: 'invalid', injected: false, code: 'RULE_RECALL_INVALID', reason: error && error.message ? error.message : 'invalid audit context', messages: Object.freeze([]), items: Object.freeze([]), skipped: Object.freeze([]), audit: Object.freeze([]) });
    }
    const { sessionId, turnId, contextEpoch } = audit;
    const rawNow = this.#now();
    const nowMs = Number.isFinite(rawNow) ? Math.floor(rawNow) : Date.now();
    const ledger = this.#ruleRecallLedger;
    const events = [];
    const messages = [];
    const items = [];
    const skipped = [];
    let positionLabel = 'unknown';
    let visibility = 'unknown';
    const record = (fields = {}) => {
      const stored = ledger.auditEvent(sessionId, {
        at: nowMs, contextEpoch, turnId, position: positionLabel,
        reason: RULE_RECALL_REASONS.NOTHING_TO_INJECT, tokens: 0, degraded: false, action: 'skip', ...fields,
      });
      events.push(stored);
      return stored;
    };
    const finish = (fields = {}) => Object.freeze({
      policyVersion: RULE_RECALL_POLICY_VERSION, tier: 3, position: positionLabel, visibility, degraded: false,
      messages: Object.freeze(messages.slice()), items: Object.freeze(items.slice()),
      skipped: Object.freeze(skipped.slice()), audit: Object.freeze(events.slice()),
      injected: messages.length > 0, ...fields,
    });
    const invalid = (reason) => finish({ status: 'invalid', code: 'RULE_RECALL_INVALID', reason });
    if (!isPlainObject(request)) return invalid('request must be a plain object');
    let requestedPositions;
    if (typeof request.position === 'string') requestedPositions = [request.position];
    else if (Array.isArray(request.positions)) requestedPositions = [...new Set(request.positions)];
    else return invalid('request.position must name one of the four rule recall positions');
    if (requestedPositions.length === 0 || requestedPositions.some((position) => !RULE_RECALL_POSITIONS.includes(position))) {
      return invalid('request.position must name one of the four rule recall positions');
    }
    positionLabel = requestedPositions[0];
    let asOfMs = nowMs;
    if (request.asOf !== undefined) {
      if (typeof request.asOf !== 'number' || !Number.isFinite(request.asOf)) return invalid('request.asOf must be a finite number');
      asOfMs = request.asOf;
    }
    for (const field of ['scope', 'environment']) {
      if (request[field] !== undefined && !text(request[field])) return invalid('request.' + field + ' must be a non-empty string');
    }
    let rawVisible = null;
    let visibleAvailable = false;
    rawVisible = request.visible;
    visibleAvailable = isPlainObject(rawVisible) && rawVisible.status === 'available' && Array.isArray(rawVisible.messages);
    visibility = visibleAvailable ? 'available' : 'unknown';

    try { this.#requireEnabled(); } catch (error) {
      record({ reason: RULE_RECALL_REASONS.PAUSED, action: 'paused' });
      return finish({ status: 'paused', code: error && error.code ? error.code : 'DISCLOSURE_FEATURE_DISABLED', reason: error && error.message ? error.message : 'retrieval.disclosure is disabled' });
    }
    if (!this.#packAllowed('rule')) {
      record({ reason: RULE_RECALL_REASONS.PAUSED, action: 'paused' });
      return finish({ status: 'paused', code: 'RULE_PACK_DISABLED', reason: 'rule.pack is disabled' });
    }

    let witnesses = [];
    if (visibleAvailable) {
      const reconciled = ledger.reconcileVisible(sessionId, rawVisible.messages, { turnId, contextEpoch, at: nowMs });
      for (const entry of reconciled.committed) {
        record({ reason: 'pending-committed', action: 'commit', ruleId: entry.ruleId, revision: entry.revision, position: entry.lastPosition ?? positionLabel });
      }
      for (const entry of reconciled.droppedPending) {
        record({ reason: 'pending-expired', action: 'drop-pending', ruleId: entry.ruleId, revision: entry.revision });
      }
      witnesses = scanRuleWitnesses(rawVisible.messages);
    } else {
      for (const entry of ledger.expirePending(sessionId, turnId)) {
        record({ reason: 'pending-expired', action: 'drop-pending', ruleId: entry.ruleId, revision: entry.revision });
      }
    }
    let checkKey = null;
    if (visibleAvailable) {
      try {
        checkKey = contextEpoch + '|' + turnId + '|' + sha256Hex(JSON.stringify(rawVisible.messages.map((message) => [message?.id ?? null, message?.role ?? null, message?.source?.kind ?? null, message?.content ?? null])));
      } catch { checkKey = null; }
    }
    const requestContext = {
      positions: requestedPositions,
      ...(request.scope !== undefined ? { scope: request.scope } : {}),
      ...(request.environment !== undefined ? { environment: request.environment } : {}),
    };
    const ruleKey = (ruleId, revision) => String(ruleId) + '|' + String(revision);
    const reinjections = [];
    const reviewContext = (entry) => ({
      ...(request.scope !== undefined ? { scope: request.scope } : {}),
      ...(request.environment !== undefined ? { environment: request.environment } : {}),
      positions: Array.isArray(entry?.data?.recall?.positions) ? entry.data.recall.positions : [],
    });

    // Reconcile every previously committed rule, including rules unrelated to this position.
    for (const entry of ledger.getCommitted(sessionId)) {
      if (ledger.hasPending(sessionId, entry.ruleId)) {
        const pendingEntry = ledger.getPending(sessionId).find((item) => item.ruleId === entry.ruleId);
        const reason = pendingEntry && pendingEntry.visibilityRetryEpoch === contextEpoch
          ? RULE_RECALL_REASONS.UNKNOWN_ALREADY_RETRIED : RULE_RECALL_REASONS.PENDING;
        record({ reason, action: 'skip', ruleId: entry.ruleId, revision: entry.revision });
        continue;
      }
      const node = this.#graph.getNode(entry.ruleId);
      if (!node) {
        ledger.drop(sessionId, entry.ruleId);
        record({ reason: RULE_RECALL_REASONS.MISSING, action: 'drop', ruleId: entry.ruleId, revision: entry.revision });
        continue;
      }
      if (node.typeId !== 'rule.directive' || node.schemaVersion !== 2) {
        ledger.drop(sessionId, entry.ruleId);
        record({ reason: RULE_RECALL_REASONS.VERSION_CHANGED, action: 'drop', ruleId: entry.ruleId, revision: entry.revision });
        continue;
      }
      if (node.state !== 'active') {
        const reason = node.state === 'superseded' ? RULE_RECALL_REASONS.SUPERSEDED : RULE_RECALL_REASONS.RETIRED;
        ledger.drop(sessionId, entry.ruleId);
        record({ reason, action: 'drop', ruleId: entry.ruleId, revision: entry.revision });
        continue;
      }
      let digest;
      try { digest = ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data }); }
      catch { digest = null; }
      if (node.revision !== entry.revision || digest === null || digest !== entry.contentDigest) {
        ledger.drop(sessionId, entry.ruleId);
        record({ reason: RULE_RECALL_REASONS.VERSION_CHANGED, action: 'drop', ruleId: entry.ruleId, revision: entry.revision });
        continue;
      }
      const legal = ruleRecallEligible(node, reviewContext(node), audit, asOfMs);
      if (!legal.eligible) {
        let reason = legal.reason;
        if (reason === RULE_RECALL_REASONS.OUTSIDE_VALIDITY) reason = RULE_RECALL_REASONS.EXPIRED;
        else if (reason === RULE_RECALL_REASONS.SCOPE_MISMATCH || reason === RULE_RECALL_REASONS.ENVIRONMENT_MISMATCH) reason = RULE_RECALL_REASONS.OUT_OF_SCOPE;
        else if (reason === RULE_RECALL_REASONS.NOT_ACTIVE || reason === RULE_RECALL_REASONS.SUPERSEDED) reason = RULE_RECALL_REASONS.RETIRED;
        else if (reason === RULE_RECALL_REASONS.SESSION_MISMATCH) reason = RULE_RECALL_REASONS.SESSION_MISMATCH;
        else reason = RULE_RECALL_REASONS.VERSION_CHANGED;
        ledger.drop(sessionId, entry.ruleId);
        record({ reason, action: 'drop', ruleId: entry.ruleId, revision: entry.revision });
        continue;
      }
      if (visibleAvailable) {
        const present = witnesses.some((witness) => isRuleRecallWitnessFor(witness, entry));
        if (present) {
          ledger.markChecked(sessionId, entry.ruleId, { at: nowMs, decision: RULE_RECALL_REASONS.ALREADY_VISIBLE, checkKey });
          record({ reason: RULE_RECALL_REASONS.ALREADY_VISIBLE, action: 'skip', ruleId: entry.ruleId, revision: entry.revision });
          continue;
        }
        if (checkKey !== null && entry.lastCheckKey === checkKey) {
          ledger.markChecked(sessionId, entry.ruleId, { at: nowMs, decision: RULE_RECALL_REASONS.ALREADY_CHECKED_THIS_TURN });
          record({ reason: RULE_RECALL_REASONS.ALREADY_CHECKED_THIS_TURN, action: 'skip', ruleId: entry.ruleId, revision: entry.revision });
          continue;
        }
        if (entry.injectedEpoch !== contextEpoch) {
          record({ reason: RULE_RECALL_REASONS.EPOCH_ADVANCED, action: 'evaluate', ruleId: entry.ruleId, revision: entry.revision });
        }
        reinjections.push({ action: 'reinject', reason: RULE_RECALL_REASONS.MISSING_WITNESS, entry, node, digest, position: entry.firstPosition ?? entry.lastPosition ?? requestedPositions[0], degraded: false });
      } else if (entry.visibilityRetryEpoch === contextEpoch) {
        ledger.markChecked(sessionId, entry.ruleId, { at: nowMs, decision: RULE_RECALL_REASONS.UNKNOWN_ALREADY_RETRIED });
        record({ reason: RULE_RECALL_REASONS.UNKNOWN_ALREADY_RETRIED, action: 'skip', ruleId: entry.ruleId, revision: entry.revision });
      } else {
        reinjections.push({ action: 'reinject', reason: RULE_RECALL_REASONS.VISIBILITY_UNAVAILABLE, entry, node, digest, position: entry.firstPosition ?? entry.lastPosition ?? requestedPositions[0], degraded: true });
      }
    }

    // Candidate discovery shares semanticStep and the same candidate-fusion selector as T1 cards.
    let retrieval = { kind: 'ok', items: [], code: null, reason: null };
    if (typeof this.#index.semanticStep !== 'function') {
      retrieval = { kind: 'unavailable', items: [], code: 'SEMANTIC_FIELD_UNAVAILABLE', reason: 'indexEngine semanticStep is unavailable' };
    } else {
      try {
        const snapshot = isPlainObject(request.snapshot) ? request.snapshot : (typeof request.text === 'string' ? { latestUserIntent: request.text } : {});
        const described = (nodeId) => {
          const node = this.#graph.getNode(nodeId);
          if (!node || node.typeId !== 'rule.directive' || node.schemaVersion !== 2 || node.state !== 'active') return null;
          const evaluation = ruleRecallEligible(node, requestContext, audit, asOfMs);
          if (!evaluation.eligible) return null;
          const data = node.data;
          return {
            nodeId: node.id, revision: node.revision, typeId: node.typeId, materialKind: 'rule',
            scope: typeof data.scope === 'string' ? data.scope : '',
            text: [data.title, data.recall?.text].filter((value) => typeof value === 'string').join('\n'),
            dedupeFields: [typeof data.title === 'string' ? data.title : '', typeof data.recall?.text === 'string' ? data.recall.text : ''],
          };
        };
        const filters = { asOf: new Date(asOfMs).toISOString() };
        if (request.scope !== undefined) filters.scope = request.scope;
        if (request.environment !== undefined) filters.environment = request.environment;
        // The selection result depends on the current visible witnesses and on the ledger's
        // evidence generation (pending/committed/checked/dropped). A bare content hash or epoch
        // is not enough: clipping a witness changes the answer without changing the snapshot.
        const witnessSignature = visibleAvailable
          ? witnesses.map((w) => [w.ruleId, w.revision, w.contentDigest].join('|')).sort().join(';')
          : 'unknown|' + contextEpoch;
        const evidenceVersion = typeof ledger.evidenceVersion === 'function' ? ledger.evidenceVersion(sessionId) : 0;
        const ruleCacheKey = 'rule-recall-v2:' + sha256Hex(JSON.stringify([requestedPositions, request.scope ?? null, request.environment ?? null, asOfMs, audit.sessionId, this.#ruleRecallOptions.maxRulesPerCall, witnessSignature, evidenceVersion, visibleAvailable ? 'available' : 'unknown']));
        // Retrieve a wider semantic pool than the per-call output budget: already-visible
        // committed rules and committed-missing reinjections consume the call budget first, so
        // a rule that fell outside the old top-N must remain discoverable without new evidence.
        const selectionLimit = Math.max(this.#ruleRecallOptions.maxRulesPerCall * 8, 64);
        const step = this.#index.semanticStep({
          cacheKey: ruleCacheKey,
          compute: (snap) => selectSemanticCandidates({
            snapshot: snap, index: this.#index, describeCandidate: described,
            maxItems: selectionLimit, materialKinds: ['rule'], filters,
          }),
        });
        if (!step || typeof step !== 'object') retrieval = { kind: 'unavailable', items: [], code: 'SEMANTIC_FIELD_UNAVAILABLE', reason: 'semanticStep returned no result' };
        else if (step.status === 'paused') retrieval = { kind: 'paused', items: [], code: step.code ?? 'INDEX_FEATURE_DISABLED', reason: step.reason ?? 'index retrieval is paused' };
        else if (step.status === 'abstain') retrieval = { kind: 'abstain', items: [], code: step.code ?? 'SEMANTIC_ABSTAIN', reason: step.reason ?? 'no-semantic-content' };
        else if (step.status !== 'ok') retrieval = { kind: 'unavailable', items: [], code: step.code ?? 'SEMANTIC_FIELD_UNAVAILABLE', reason: step.reason ?? 'semanticStep unavailable' };
        else if (!step.result || typeof step.result !== 'object') retrieval = { kind: 'unavailable', items: [], code: 'SEMANTIC_FIELD_UNAVAILABLE', reason: 'semantic card plan is missing' };
        else if (step.result.status === 'paused') retrieval = { kind: 'paused', items: [], code: step.result.code ?? 'INDEX_FEATURE_DISABLED', reason: step.result.reason ?? 'index retrieval is paused' };
        else if (step.result.status === 'unavailable') retrieval = { kind: 'unavailable', items: [], code: step.result.code ?? 'RELEVANCE_CHANNELS_UNAVAILABLE', reason: step.result.reason ?? 'semantic selection is unavailable' };
        else if (step.result.status === 'abstain') retrieval = { kind: 'abstain', items: [], code: step.result.code ?? 'RELEVANCE_ABSTAIN', reason: step.result.reason ?? 'uncertain' };
        else if (step.result.status === 'ok' && Array.isArray(step.result.items)) {
          const semanticChannel = Array.isArray(step.result.channels) ? step.result.channels.find((channel) => channel && channel.id === 'semantic.query') : null;
          if (semanticChannel && semanticChannel.status !== 'ok') {
            const code = semanticChannel.code ?? null;
            const indexDisabled = typeof code === 'string' && (code.includes('DISABLED') || code.includes('PAUSED'));
            retrieval = { kind: indexDisabled ? 'paused' : 'unavailable', items: [], code, reason: semanticChannel.reason ?? 'semantic channel is unavailable' };
          } else retrieval = { kind: 'ok', items: step.result.items, code: null, reason: null };
        }
        else retrieval = { kind: 'empty', items: [], code: null, reason: step.result.reason ?? 'no-rule-candidates' };
      } catch (error) {
        retrieval = { kind: error && error.pausedPlan === true ? 'paused' : 'unavailable', items: [], code: error && error.code ? error.code : 'RULE_RECALL_UNAVAILABLE', reason: error && error.message ? error.message : 'rule recall retrieval unavailable' };
      }
    }
    if (retrieval.kind === 'paused' || retrieval.kind === 'unavailable') {
      record({ reason: retrieval.kind === 'paused' ? RULE_RECALL_REASONS.PAUSED : RULE_RECALL_REASONS.UNAVAILABLE, action: 'evaluate', ...(retrieval.code ? { code: retrieval.code } : {}) });
    }

    const fresh = [];
    for (const candidate of retrieval.items) {
      const node = this.#graph.getNode(candidate.nodeId);
      if (!node || node.typeId !== 'rule.directive' || node.schemaVersion !== 2 || node.state !== 'active') continue;
      const evaluation = ruleRecallEligible(node, requestContext, audit, asOfMs);
      if (!evaluation.eligible) continue;
      let digest;
      try { digest = ruleConfirmationDigest({ typeId: node.typeId, schemaVersion: node.schemaVersion, data: node.data }); }
      catch { continue; }
      const existing = ledger.findCommitted(sessionId, node.id);
      if (existing && existing.revision === node.revision && existing.contentDigest === digest) continue;
      if (ledger.hasPending(sessionId, node.id)) {
        const pendingEntry = ledger.getPending(sessionId).find((item) => item.ruleId === node.id);
        const reason = pendingEntry && pendingEntry.visibilityRetryEpoch === contextEpoch
          ? RULE_RECALL_REASONS.UNKNOWN_ALREADY_RETRIED : RULE_RECALL_REASONS.PENDING;
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason }));
        record({ reason, action: 'skip', ruleId: node.id, revision: node.revision });
        continue;
      }
      if (!visibleAvailable) {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: RULE_RECALL_REASONS.VISIBILITY_UNAVAILABLE }));
        record({ reason: RULE_RECALL_REASONS.VISIBILITY_UNAVAILABLE, action: 'skip', ruleId: node.id, revision: node.revision });
        continue;
      }
      const key = ruleKey(node.id, node.revision);
      if (ledger.wasEvaluated(sessionId, key, turnId)) {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: RULE_RECALL_REASONS.ALREADY_EVALUATED_THIS_TURN }));
        record({ reason: RULE_RECALL_REASONS.ALREADY_EVALUATED_THIS_TURN, action: 'skip', ruleId: node.id, revision: node.revision });
        continue;
      }
      const claimed = typeof request.position === 'string' && node.data.recall.positions.includes(request.position)
        ? request.position : requestedPositions.find((position) => node.data.recall.positions.includes(position));
      if (claimed === undefined) continue;
      fresh.push({ action: 'first-inject', reason: RULE_RECALL_REASONS.POSITION_HIT, entry: null, node, digest, position: claimed, degraded: false });
    }

    let ruleSlots = this.#ruleRecallOptions.maxRulesPerCall;
    let turnTokens = 0;
    let epochTokens = 0;
    try {
      const used = ledger.budgetCounts(sessionId, { turnId, contextEpoch });
      turnTokens = used.turnTokens;
      epochTokens = used.epochTokens;
    } catch { turnTokens = 0; epochTokens = 0; }
    let budgetStopped = false;
    for (const attempt of [...reinjections, ...fresh]) {
      const node = attempt.node;
      if (ruleSlots <= 0) {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED, action: attempt.action }));
        record({ reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED, action: 'skip', ruleId: node.id, revision: node.revision, degraded: attempt.degraded });
        budgetStopped = true;
        continue;
      }
      if (attempt.action === 'first-inject' && ledger.hasPending(sessionId, node.id)) {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: RULE_RECALL_REASONS.PENDING }));
        continue;
      }
      let content;
      try {
        content = renderRuleRecallBlock({
          ruleId: node.id, revision: node.revision, contentDigest: attempt.digest,
          title: node.data.title, text: node.data.text, position: attempt.position,
          recallTier: deriveRuleRecallTier(node.data.recall.positions),
        });
      } catch {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: 'unrenderable' }));
        record({ reason: RULE_RECALL_REASONS.UNAVAILABLE, action: 'skip', ruleId: node.id, revision: node.revision, degraded: attempt.degraded });
        continue;
      }
      const chars = charCount(content);
      if (chars > this.#ruleRecallOptions.maxCharsPerRule) {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED, action: attempt.action }));
        record({ reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED, action: 'skip', ruleId: node.id, revision: node.revision, degraded: attempt.degraded });
        budgetStopped = true;
        continue;
      }
      let tokens;
      try { tokens = this.#countTextTokens(content); } catch {
        record({ reason: RULE_RECALL_REASONS.UNAVAILABLE, action: 'skip', ruleId: node.id, revision: node.revision, degraded: attempt.degraded });
        continue;
      }
      if (turnTokens + tokens > this.#ruleRecallOptions.maxTokensPerTurn || epochTokens + tokens > this.#ruleRecallOptions.maxTokensPerEpoch) {
        skipped.push(Object.freeze({ ruleId: node.id, revision: node.revision, reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED, action: attempt.action }));
        record({ reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED, action: 'skip', ruleId: node.id, revision: node.revision, degraded: attempt.degraded, tokens });
        budgetStopped = true;
        continue;
      }
      const plannedMessageId = ledger.nextMessageId(sessionId);
      const prior = attempt.entry;
      const pendingEntry = {
        ruleId: node.id, revision: node.revision, contentDigest: attempt.digest, materialKind: 'rule',
        action: attempt.action, firstPosition: prior ? (prior.firstPosition ?? attempt.position) : attempt.position,
        lastPosition: attempt.position, position: attempt.position,
        injectedEpoch: prior ? (prior.injectedEpoch ?? null) : null,
        epoch: contextEpoch, turnId, messageId: plannedMessageId,
        lastCheckedAt: nowMs, lastDecision: 'pending', lastCheckKey: checkKey, degraded: attempt.degraded,
        ...(attempt.degraded ? { visibilityRetryEpoch: contextEpoch } : {}),
      };
      if (attempt.degraded) record({ reason: RULE_RECALL_REASONS.VISIBILITY_UNAVAILABLE, action: 'reinject', ruleId: node.id, revision: node.revision, tokens, degraded: true });
      else if (attempt.action === 'reinject') record({ reason: RULE_RECALL_REASONS.MISSING_WITNESS, action: 'reinject', ruleId: node.id, revision: node.revision, tokens });
      else record({ reason: RULE_RECALL_REASONS.POSITION_HIT, action: 'first-inject', ruleId: node.id, revision: node.revision, tokens });
      ledger.charge(sessionId, turnId, contextEpoch, tokens);
      ledger.addPending(sessionId, pendingEntry);
      if (attempt.degraded) ledger.markVisibilityRetry(sessionId, node.id, contextEpoch, { at: nowMs });
      ledger.markEvaluated(sessionId, ruleKey(node.id, node.revision), turnId);
      turnTokens += tokens;
      epochTokens += tokens;
      ruleSlots -= 1;
      const witness = Object.freeze({
        kind: RULE_RECALL_WITNESS_KIND, version: RULE_RECALL_MESSAGE_VERSION,
        ruleId: node.id, revision: node.revision, contentDigest: attempt.digest, position: attempt.position,
      });
      messages.push(Object.freeze({
        role: 'user', channel: 'source', content,
        source: Object.freeze({ kind: RULE_RECALL_SOURCE_KIND, ruleWitness: witness }),
      }));
      items.push(Object.freeze({
        ruleId: node.id, revision: node.revision, contentDigest: attempt.digest, materialKind: 'rule',
        action: attempt.action, reason: attempt.reason, messageId: plannedMessageId, position: attempt.position,
        ...(attempt.degraded ? { degraded: true } : {}),
      }));
    }

    if (messages.length > 0) {
      return finish({ status: 'ok', degraded: items.some((item) => item.degraded === true) });
    }
    if (budgetStopped) return finish({ status: 'suppressed', code: 'RULE_RECALL_BUDGET_EXHAUSTED', reason: RULE_RECALL_REASONS.BUDGET_EXHAUSTED });
    if (retrieval.kind === 'paused' || retrieval.kind === 'unavailable') {
      return finish({ status: retrieval.kind, code: retrieval.code, reason: retrieval.reason });
    }
    if (retrieval.kind === 'abstain') return finish({ status: 'abstain', code: retrieval.code, reason: retrieval.reason });
    record({ reason: RULE_RECALL_REASONS.NOTHING_TO_INJECT, action: 'skip' });
    return finish({ status: 'empty', reason: 'nothing-to-inject' });
  }

  status() {
    return Object.freeze({ enabled: this.#switches.isEnabled('retrieval.disclosure'), ttlMs: this.#ttlMs, t1MaxRefs: this.#t1MaxRefs, t1MaxChars: this.#t1MaxChars, t3MaxChars: this.#t3MaxChars });
  }

  propose(input) {
    this.#requireEnabled();
    let query; let options;
    if (typeof input === 'string') { query = input; options = {}; }
    else if (isPlainObject(input)) { const c = { ...input }; query = c.query; delete c.query; options = c; }
    else throw new DisclosureGateError('DISCLOSURE_INVALID', 'propose input must be a query string or {query,...}');
    if (typeof query !== 'string' || query.trim().length === 0) throw new DisclosureGateError('DISCLOSURE_INVALID', 'query must be a non-empty string');
    if (options.limit !== undefined) {
      if (!Number.isSafeInteger(options.limit) || options.limit < 1) throw new DisclosureGateError('DISCLOSURE_INVALID', 'limit must be a positive integer');
      options.limit = Math.min(options.limit, this.#t1MaxRefs);
    }
    const filters = this.#searchFilters(options);
    let found;
    try { found = this.#index.search(query, options); } catch (error) {
      if (error && error.code === 'INDEX_FEATURE_DISABLED') return Object.freeze({ tier: 0, injected: false, status: 'paused', code: error.code, reason: error.message, messages: [], refs: [] });
      throw error;
    }
    if (found.status !== 'ok') return Object.freeze({ tier: 0, injected: false, status: 'paused', code: found.code, reason: found.reason, messages: [], refs: [] });
    if (!Array.isArray(found.candidates) || found.candidates.length === 0) return Object.freeze({ tier: 0, injected: false, status: 'empty', messages: [], refs: [] });
    let content = T1_HEADER; const refs = [];
    for (const item of found.candidates) {
      if (refs.length >= this.#t1MaxRefs) break;
      const node = this.#graph.getNode(item.nodeId);
      if (!this.#usableNode(node, filters)) continue;
      const made = this.#makeRef(node.id);
      const candidateContent = content + ' ' + made.token;
      if (charCount(candidateContent) > this.#t1MaxChars) continue;
      content = candidateContent; refs.push(made.token);
    }
    if (refs.length === 0) return Object.freeze({ tier: 0, injected: false, status: 'empty', messages: [], refs: [] });
    return Object.freeze({ tier: 1, injected: true, messages: Object.freeze([Object.freeze({ role: 'user', channel: 'source', content })]), refs: Object.freeze(refs) });
  }

  open(input, auditContext = undefined) {
    this.#requireEnabled();
    const parsed = this.#parseRef(input);
    if (parsed.external) {
      const entry = this.#assertExternalRef(parsed);
      const metadata = this.#externalMetadata(entry);
      return Object.freeze({ tier: 2, ref: parsed.token, kind: 'skill', source: 'external', expiresAt: new Date(parsed.expiresAt).toISOString(), metadata });
    }
    const node = this.#graph.getNode(parsed.nodeId);
    if (!node) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target does not exist');
    const kind = this.#assertOpenableNode(node);
    const result = Object.freeze({ tier: 2, ref: parsed.token, kind, state: node.state, expiresAt: new Date(parsed.expiresAt).toISOString(), metadata: this.#metadata(node, kind) });
    if (kind === 'experience') {
      let context = null;
      if (auditContext !== undefined) { try { const audit = this.#auditContext(auditContext); context = { sessionId: audit.sessionId, epoch: audit.contextEpoch }; } catch { context = null; } }
      if (context === null && this.#telemetry && typeof this.#telemetry.latestRecall === 'function') {
        const latest = this.#telemetry.latestRecall(node.id);
        if (latest) context = { sessionId: latest.sessionId, epoch: latest.epoch };
      }
      if (context !== null) this.#telemetryWrite(node, 'opened', { ...context, token: parsed.token, tier: 2 });
    }
    return result;
  }

  find(input) {
    this.#requireEnabled();
    let intent; let options;
    if (typeof input === 'string') { intent = input; options = {}; }
    else if (isPlainObject(input)) { const c = { ...input }; intent = c.intent; delete c.intent; options = c; }
    else throw new DisclosureGateError('DISCLOSURE_INVALID', 'find input must be intent or {intent,...}');
    if (typeof intent !== 'string' || intent.trim().length === 0) throw new DisclosureGateError('DISCLOSURE_INVALID', 'intent must be a non-empty string');
    const filters = this.#searchFilters(options);
    let found; let paused = null;
    try { found = this.#index.search(intent, options); } catch (error) {
      if (!error || error.code !== 'INDEX_FEATURE_DISABLED') throw error;
      paused = { code: error.code, reason: error.message };
    }
    if (found && found.status !== 'ok') paused = { code: found.code, reason: found.reason };
    const results = [];
    if (!paused && found) for (const item of found.candidates || []) {
      const node = this.#graph.getNode(item.nodeId);
      // find is an explicit metadata search: it covers active and candidate material by default.
      // draft/retired/rejected (and any other state) stay hidden; read still refuses candidate bodies.
      if (!this.#usableNode(node, filters, false, true)) continue;
      const made = this.#makeRef(node.id); const kind = this.#kindOf(node);
      let metadata;
      try { metadata = this.#metadata(node, kind); } catch { continue; }
      results.push(Object.freeze({ ref: made.token, expiresAt: made.expiresAt, kind, state: node.state, metadata }));
    }
    if (this.#external) {
      let entries = []; try { const state = this.#external.state(); entries = state && Array.isArray(state.entries) ? state.entries : []; } catch { entries = []; }
      const limit = Number.isSafeInteger(options.limit) && options.limit > 0 ? Math.min(options.limit, 10) : 5;
      const external = entries.filter((entry) => entry.status === 'active' && entry.effective === true && entry.disableModelInvocation !== true && entry.alias)
        .map((entry) => ({ entry, score: externalIntentScore(entry, intent) })).filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || String(a.entry.alias).localeCompare(String(b.entry.alias))).slice(0, limit);
      for (const { entry } of external) {
        try { const metadata = this.#externalMetadata(entry); const made = this.#makeExternalRef(entry); results.push(Object.freeze({ ref: made.token, expiresAt: made.expiresAt, kind: 'skill', source: 'external', externalId: entry.id, metadata })); } catch { /* changed during verification: do not issue a stale reference */ }
      }
    }
    if (results.length === 0 && paused) return Object.freeze({ tier: 2, status: 'paused', code: paused.code, reason: paused.reason, results: [] });
    return Object.freeze({ tier: 2, status: 'ok', results: Object.freeze(results) });
  }

  read(input, auditContext = undefined) {
    this.#requireEnabled();
    const audit = auditContext === undefined ? null : this.#auditContext(auditContext);
    const result = this.#readContent(input);
    if (audit === null) return result;
    const tokens = this.#readTokens(result);
    const charge = this.#ledger.chargeExplicitRead(audit, tokens);
    if (!charge.ok) {
      throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the per-turn token budget', {
        budgetKind: 'tokens', budget: charge.budget, used: charge.used, needed: charge.needed,
        tokens, tokenizerId: this.#tokenizerId,
      });
    }
    if (result.kind === 'experience') {
      let context = audit === null ? null : { sessionId: audit.sessionId, epoch: audit.contextEpoch };
      let node = null;
      try { const parsed = this.#parseRef(input); if (!parsed.external) node = this.#graph.getNode(parsed.nodeId); } catch { node = null; }
      if (context === null && node && this.#telemetry && typeof this.#telemetry.latestRecall === 'function') {
        const latest = this.#telemetry.latestRecall(node.id);
        if (latest) context = { sessionId: latest.sessionId, epoch: latest.epoch };
      }
      if (node && context !== null) this.#telemetryWrite(node, 'read', { ...context, token: result.ref ?? undefined, tier: 3, length: typeof result.content === 'string' ? charCount(result.content) : null });
    }
    return result;
  }

  #readContent(input) {
    if (!isPlainObject(input)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'read input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!['ref', 'full', 'sections', 'file'].includes(key)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'unknown read field: ' + key);
    const parsed = this.#parseRef(c.ref);
    const hasFile = c.file !== undefined; const hasSections = c.sections !== undefined; const isFull = c.full === true;
    if ((hasFile ? 1 : 0) + (hasSections ? 1 : 0) + (isFull ? 1 : 0) !== 1) throw new DisclosureGateError('DISCLOSURE_INVALID', 'read requires exactly one of full:true, sections, or file');
    if (c.full !== undefined && typeof c.full !== 'boolean') throw new DisclosureGateError('DISCLOSURE_INVALID', 'full must be boolean');
    if (parsed.external) return this.#readExternal(parsed, c);
    const node = this.#graph.getNode(parsed.nodeId);
    if (!node) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target does not exist');
    const kind = this.#assertUsableNode(node);
    const returnParsed = (fields) => Object.freeze({ tier: 3, ref: parsed.token, kind, ...fields, truncated: false });

    if (hasFile) {
      if (kind !== 'skill') throw new DisclosureGateError('DISCLOSURE_INVALID', 'file reads apply only to skills');
      if (typeof c.file !== 'string' || c.file.length === 0) throw new DisclosureGateError('DISCLOSURE_INVALID', 'file must be a non-empty string');
      this.#verifyAllSkillFiles(node);
      const bytes = this.#skillFile(node, c.file);
      const content = bytes.toString('utf8');
      if (charCount(content) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(content) });
      return returnParsed({ file: c.file, content, sha256: sha256Hex(bytes), size: bytes.length });
    }

    if (kind !== 'skill') {
      if (hasSections) {
        if (!Array.isArray(c.sections) || c.sections.some((item) => typeof item !== 'string' || item.length === 0)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'sections must be an array of non-empty strings');
        for (const id of c.sections) if (id !== 'body') throw new DisclosureGateError('DISCLOSURE_SECTION_UNKNOWN', 'unknown section: ' + id);
      }
      const content = typeof node.data.text === 'string' ? node.data.text : '';
      if (charCount(content) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(content) });
      const title = typeof node.data.title === 'string' && node.data.title.length > 0 ? node.data.title : undefined;
      return returnParsed({ content, ...(title === undefined ? {} : { title }), sections: ['body'] });
    }

    this.#verifyAllSkillFiles(node);
    const parsedBody = parseSkillSections(stripFrontmatter(this.#skillBody(node)));
    if (isFull) {
      if (charCount(parsedBody.body) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(parsedBody.body) });
      return returnParsed({ content: parsedBody.body, sections: parsedBody.sections.map((section) => section.id) });
    }
    if (!Array.isArray(c.sections) || c.sections.some((item) => typeof item !== 'string' || item.length === 0)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'sections must be an array of non-empty strings');
    const byId = new Map(parsedBody.sections.map((section) => [section.id, section]));
    for (const id of c.sections) if (!byId.has(id)) throw new DisclosureGateError('DISCLOSURE_SECTION_UNKNOWN', 'unknown section: ' + id);
    const selected = new Set(c.sections);
    for (const section of parsedBody.sections) if (section.required) selected.add(section.id);
    const chosen = parsedBody.sections.filter((section) => selected.has(section.id));
    const content = chosen.map((section) => section.text).join('\n\n');
    if (charCount(content) > this.#t3MaxChars) throw new DisclosureGateError('DISCLOSURE_BUDGET_EXCEEDED', 'content exceeds the T3 budget', { budget: this.#t3MaxChars, needed: charCount(content) });
    return returnParsed({ content, sections: chosen.map((section) => section.id) });
  }

  feedback(input) {
    this.#requireEnabled();
    if (!isPlainObject(input)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'feedback input must be an object');
    const c = { ...input };
    for (const key of Object.keys(c)) if (!['ref', 'outcome', 'note', 'actor'].includes(key)) throw new DisclosureGateError('DISCLOSURE_INVALID', 'unknown feedback field: ' + key);
    const { node } = this.#resolvedRef(c.ref);
    if (node.typeId === 'experience.lesson') {
      let pack = this.#experience;
      if (typeof pack === 'function') { try { pack = pack(); } catch { pack = null; } }
      if (pack && typeof pack.recordOutcome === 'function') {
        const recorded = pack.recordOutcome({ nodeId: node.id, outcome: c.outcome, note: c.note, actor: c.actor ?? 'disclosure-gate', reason: 'feedback:engram_feedback' });
        if (recorded && recorded.feedback) return recorded.feedback;
        if (recorded) return recorded;
      }
    }
    return this.#governance.recordFeedback({ nodeId: node.id, outcome: c.outcome, note: c.note, actor: c.actor ?? 'disclosure-gate' });
  }
}
