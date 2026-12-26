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
import { SEMANTIC_CARD_VERSION, T1_HEADER, cardIdOf, makeSemanticCardPlan, renderSemanticCard } from './card-renderer.js';
import { selectSemanticCandidates } from './relevance-selection.js';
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
  Object.freeze({ id: 'retrieval.disclosure', title: 'T0-T3 disclosure gate', owner: 'disclosure-gate', default: true, effect: Object.freeze({ frontend: 'controls.retrieval.disclosure', backend: 'disclosure-gate.enabled' }) }),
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
  #tokenizer; #tokenizerId; #tokenizerProfile; #tokenizerCalibration; #recallBudget; #ledger; #queryPlannerProfile;

  constructor({ switches, graph, index, governance, contentFs, now = Date.now, secret, ttlMs = DISCLOSURE_DEFAULTS.ttlMs, t1MaxRefs = DISCLOSURE_DEFAULTS.t1MaxRefs, t1MaxChars = DISCLOSURE_DEFAULTS.t1MaxChars, t3MaxChars = DISCLOSURE_DEFAULTS.t3MaxChars, externalSkills, countTokens, tokenizerId, tokenizerProfile, recallBudget, queryPlannerProfile = QUERY_PLANNER_PROFILES.OFF }) {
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
    // M3b frozen-period transition shape: request-card/budget additions are own properties so
    // the frozen K5b prototype (six contract methods) and status() shape stay unchanged.
    Object.defineProperties(this, {
      semanticCard: { value: (context, recallFilters = undefined, calibrationInputs = undefined) => this.#semanticCard(context, recallFilters, calibrationInputs), enumerable: false, writable: false, configurable: false },
      budgetStatus: { value: (context) => this.#budgetStatus(context), enumerable: false, writable: false, configurable: false },
      bindSemanticCardMessages: { value: (cardId, messageIds) => this.#ledger.bindSemanticCardMessages(cardId, messageIds), enumerable: false, writable: false, configurable: false },
      recordSemanticCardDelivered: { value: (messageId) => this.#ledger.recordSemanticCardDelivered(messageId), enumerable: false, writable: false, configurable: false },
      recordSemanticCardAdopted: { value: (messageId) => this.#ledger.recordSemanticCardAdopted(messageId), enumerable: false, writable: false, configurable: false },
      semanticLifecycleStatus: { value: (context) => this.#semanticLifecycleStatus(context), enumerable: false, writable: false, configurable: false },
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
      ...(fields.calibration === undefined ? {} : { calibration: fields.calibration }),
    });
  }
  #describeSelectionCandidate(nodeId, filters = undefined) {
    const node = this.#graph.getNode(nodeId);
    if (!this.#usableNode(node, filters)) return null;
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
    const selection = selectSemanticCandidates({
      snapshot,
      index: this.#index,
      describeCandidate: (nodeId) => this.#describeSelectionCandidate(nodeId, describeFilters),
      maxItems: this.#t1MaxRefs,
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
        ...(filters ? { cacheKey: filters.cacheKey } : {}),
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
    const chosen = [];
    const chosenFilters = filters ?? { asOfMs: this.#now() };
    let sawUsable = false;
    let skippedObserved = 0;
    for (const item of plan.items) {
      if (chosen.length >= this.#t1MaxRefs) break;
      const node = this.#graph.getNode(item.nodeId);
      if (!node || !this.#usableNode(node, chosenFilters)) continue;
      const kind = this.#kindOf(node);
      if (!kind || kind !== item.materialKind || node.typeId !== item.typeId) continue;
      const current = { nodeId: node.id, revision: node.revision, typeId: node.typeId, materialKind: kind };
      if (chosen.some((entry) => entry.nodeId === current.nodeId && entry.revision === current.revision && entry.materialKind === current.materialKind)) continue;
      sawUsable = true;
      if (this.#ledger.isObserved(audit, current)) { skippedObserved += 1; continue; }
      chosen.push({
        ...current, node,
        ...(typeof item.confidence === 'number' ? { confidence: item.confidence } : {}),
        evidence: Array.isArray(item.evidence) ? item.evidence : [],
      });
    }
    if (chosen.length === 0) {
      if (sawUsable && skippedObserved > 0) {
        return this.#semanticResult({ ...base, ...diagnostics, status: 'suppressed', reason: 'already_observed' });
      }
      return this.#semanticResult({ ...base, ...diagnostics, status: 'empty', reason: 'no-usable-materials' });
    }
    const rendered = chosen.map((entry) => {
      const made = this.#makeRef(entry.nodeId);
      return {
        nodeId: entry.nodeId, revision: entry.revision, typeId: entry.typeId, materialKind: entry.materialKind,
        ref: made.token, expiresAt: made.expiresAt,
        ...(typeof entry.confidence === 'number' ? { confidence: entry.confidence } : {}),
        evidence: entry.evidence,
      };
    });
    const card = renderSemanticCard({ items: rendered });
    const tokens = card.content === null ? 0 : this.#countTextTokens(card.content);
    if (card.content === null || charCount(card.content) > this.#t1MaxChars) {
        return this.#semanticResult({
        ...base, ...diagnostics, status: 'suppressed', reason: 'budget_exhausted', code: 'DISCLOSURE_BUDGET_EXCEEDED', tokens,
      });
    }
    const cardId = cardIdOf(rendered);
    const charge = this.#ledger.chargeAuto(audit, { tokens, items: rendered });
    if (!charge.ok) {
      return this.#semanticResult({
        ...base, ...diagnostics, status: 'suppressed', reason: 'budget_exhausted', code: 'DISCLOSURE_BUDGET_EXCEEDED', tokens,
      });
    }
    this.#ledger.prepareSemanticCard(audit, cardId);
    return this.#semanticResult({
      ...base, ...diagnostics, status: 'ok', tier: 1, injected: true, cardId, tokens,
      refs: card.refs,
      messages: [{ role: 'user', channel: 'source', content: card.content }],
      materials: rendered,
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
  #packAllowed(kind) {
    try { return this.#switches.isEnabled(PACK_SWITCH.get(kind)); }
    catch (error) { if (error && error.code === 'SWITCH_UNKNOWN') return false; throw error; }
  }
  #usableNode(node, filters = undefined) {
    if (!node) return false;
    const kind = this.#kindOf(node);
    if (!kind || node.schemaVersion !== 1 || node.state !== 'active') return false;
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
    if (node.state !== 'active') throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'reference target is no longer active');
    if (!this.#packAllowed(this.#kindOf(node))) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'the target pack is disabled');
    if (!validAt(node, this.#now())) throw new DisclosureGateError('DISCLOSURE_REF_REVOKED', 'reference target is outside its validity window');
    return this.#kindOf(node);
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

  open(input) {
    this.#requireEnabled();
    const parsed = this.#parseRef(input);
    if (parsed.external) {
      const entry = this.#assertExternalRef(parsed);
      const metadata = this.#externalMetadata(entry);
      return Object.freeze({ tier: 2, ref: parsed.token, kind: 'skill', source: 'external', expiresAt: new Date(parsed.expiresAt).toISOString(), metadata });
    }
    const node = this.#graph.getNode(parsed.nodeId);
    if (!node) throw new DisclosureGateError('DISCLOSURE_REF_INVALID', 'reference target does not exist');
    const kind = this.#assertUsableNode(node);
    return Object.freeze({ tier: 2, ref: parsed.token, kind, expiresAt: new Date(parsed.expiresAt).toISOString(), metadata: this.#metadata(node, kind) });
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
      if (!this.#usableNode(node, filters)) continue;
      const made = this.#makeRef(node.id); const kind = this.#kindOf(node);
      results.push(Object.freeze({ ref: made.token, expiresAt: made.expiresAt, kind, metadata: this.#metadata(node, kind) }));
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
    return this.#governance.recordFeedback({ nodeId: node.id, outcome: c.outcome, note: c.note, actor: c.actor ?? 'disclosure-gate' });
  }
}
